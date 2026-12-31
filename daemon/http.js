// @ts-check
'use strict';
// daemon-http.js — servidor HTTP para o frontend web (dashboard + relatórios).
// Depende apenas de módulos nativos do Node.js + módulos internos do projeto.

const os = require('os');
const http   = require('http');
const crypto = require('crypto');
const zlib   = require('zlib');
const fs     = require('fs');
const path   = require('path');
const config = require('../config/config.js');
const {
  verifyPassword, createSession, validateAndRenew, destroySession, destroyAllSessions,
  parseSessionCookie, makeSessionCookie, clearSessionCookie, cleanExpiredSessions, startSessionSweeper,
} = require('./session.js');
const { out, warn, log, errMsg, loadState, wantsChannel } = require('../lib/utils.js');
const { redigirSegredos } = require('../lib/segredos.js');
const chrome = require('./chrome.js');
const journal = require('./journal.js');
const telemetry = require('./telemetry.js');
const notificationHistory = require('../lib/notification-history.js');
const { createResponseCache, etagOf, matchesEtag } = require('./response-cache.js');
const { todayISO, todayMonth, prevMonth, nextMonth } = require('../lib/format-shared.js');
const { parseLogsQuery } = journal;
const { appVersion } = require('../lib/server-build.js');
const { IOS_SPLASH } = require('../web/icons/splash-devices.js');
const {
  _currentMonth, _buildDashboardData, _buildContasData, _buildPlanoData,
  _buildMesData, _buildUncategorizedReview, _buildPayeeReview,
  _eligibleUncategorizedReviewIds, _eligiblePayeeReviewIds,
  _buildHorizonteData, _buildEvolucaoData, _buildSegurancaData, _buildAlertasData, _buildHistoricoData, _canonicalHistoricoMonth,
  _buildForecastData, _buildForecastAnoData, _buildTransacoesData,
  _buildWeekendSpendingData, _buildMoneyCostData, _buildRecurringData, _buildOutliersData,
  _buildSpendFreeDaysData, _buildDebtOrReserveData,
  _buildMonthRangeData,
  _buildMercadoData,
  _buildHoleriteData,
  _buildAgendamentosData, _liveConsentStatuses, _pluggySecretForEditor,
} = require('./pagedata.js');

function _monthParam(raw) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(raw ?? '') ? raw : _currentMonth();
}
const { tryAcquireSdk } = require('./sdk-gate.js');
const { handleFirstPassword } = require('./first-password-http.js');
const { handleMercadoLivreRequest } = require('./mercado-livre-http.js');
const { handleAmazonRequest } = require('./amazon-http.js');
const { requestLocaleContext } = require('../lib/localization.js');
const { normalizeLocale } = require('../lib/i18n.js');
const { localizeTemplate, escapeHtml } = require('../lib/localized-template.js');
const { DEMO_PASSWORD, enabled: demoEnabled } = require('../lib/demo.js');
const { handleImportRulesRequest } = require('./import-rules-http.js');
const { handlePergunteRequest } = require('./pergunte-http.js');
const { handleTagsRequest } = require('./tags-http.js');
const mcpHttp = require('./mcp-http.js');
const { handleImportIntegrityRequest } = require('./import-integrity-http.js');
const { handleCapturaRequest, handleCapturaConfig } = require('./captura-http.js');
const { publicBudgetObservability } = require('../actual/budget-observability.js');
const { releaseDaemonLock } = require('../lib/locks.js');

let _nextWake = null;
function setNextWake(date) { _nextWake = date instanceof Date ? date.toISOString() : null; }

// Último probe do servidor do Actual feito pelo daemon (um por tick). O Sobre
// mostra o tempo dele: com o Actual+ e o Actual em máquinas diferentes, é o
// atraso que todo sync paga.
/** @type {{ok: boolean, ms: number, at: string}|null} */
let _actualProbe = null;
/**
 * @param {import('../lib/netcheck').ProbeResult|null|undefined} probe
 * @param {Date} [at]
 */
function setActualProbe(probe, at = new Date()) {
  _actualProbe = probe ? { ok: probe.ok, ms: probe.ms, at: at.toISOString() } : null;
}

/**
 * Read-only readiness probe for the selected budget table. It deliberately
 * returns no balances, counts or account names: /api/health is unauthenticated.
 * `probeDb()` has already proven the SQLite file; this second check only says
 * whether the mode's table exists locally.
 * @param {boolean} dbOk
 * @returns {{budgetMode: string|null, budgetReady: boolean|null}}
 */
const BUDGET_HEALTH_TTL_MS = 5000;
/** @type {{at: number, dbOk: boolean, value: {budgetMode: string|null, budgetReady: boolean|null}|null}} */
let _budgetHealthCache = { at: 0, dbOk: false, value: null };

/**
 * `_budgetHealthUncached` com o mesmo TTL do `probeDb()`: a rota é pública e
 * não pode virar amplificador de abertura do SQLite.
 * @param {boolean} dbOk
 * @returns {{budgetMode: string|null, budgetReady: boolean|null}}
 */
function _budgetHealth(dbOk) {
  const now = Date.now();
  const c = _budgetHealthCache;
  if (c.value && c.dbOk === dbOk && now - c.at < BUDGET_HEALTH_TTL_MS) return c.value;
  const value = _budgetHealthUncached(dbOk);
  _budgetHealthCache = { at: now, dbOk, value };
  return value;
}

/**
 * @param {boolean} dbOk
 * @returns {{budgetMode: string|null, budgetReady: boolean|null}}
 */
function _budgetHealthUncached(dbOk) {
  if (!dbOk) return { budgetMode: null, budgetReady: false };
  try {
    const { withDb } = require('../actual/db.js');
    const { readBudgetMode, budgetTableForMode } = require('../actual/budget-semantics.js');
    return withDb(db => {
      const mode = readBudgetMode(db);
      const table = budgetTableForMode(mode);
      const exists = db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
      ).get(table);
      return { budgetMode: mode, budgetReady: !!exists };
    });
  } catch (error) {
    warn(`⚠️ /api/health budget probe: ${errMsg(error)}`);
    return { budgetMode: null, budgetReady: false };
  }
}

const WEB_DIR = path.join(__dirname, '..', 'web');

// Logos de banco/bandeira (PNG RGBA) — mesmos assets embutidos nos e-mails,
// servidos ao frontend em /static/banks/* e /static/cards/*.
function _bankLogoEntries() {
  /** @type {Record<string, [string, string]>} */
  const out = {};
  for (const sub of ['banks', 'cards']) {
    const dir = path.join(__dirname, '..', 'assets', sub);
    let files = [];
    try { files = fs.readdirSync(dir); } catch { /* sem assets — frontend usa fallback */ }
    for (const f of files) {
      if (f.endsWith('.png')) out[`${sub}/${f}`] = ['image/png', path.join(dir, f)];
    }
  }
  return out;
}

/** @type {Record<string, [string, string, (() => Buffer)?]>} */
const _STATIC_MAP = {
  'pergunte-model.js': ['text/javascript', path.join(WEB_DIR, 'pergunte-model.js')],
  'pergunte.js': ['text/javascript', path.join(WEB_DIR, 'pergunte.js')],
  'pergunte.css': ['text/css', path.join(WEB_DIR, 'pergunte.css')],
  'app.js':            ['text/javascript', path.join(WEB_DIR, 'app.js')],
  'components.js':     ['text/javascript', path.join(WEB_DIR, 'components.js')],
  'privacy.js':        ['text/javascript', path.join(WEB_DIR, 'privacy.js')],
  'dobras.js':         ['text/javascript', path.join(WEB_DIR, 'dobras.js')],
  'transacoes-model.js':['text/javascript', path.join(WEB_DIR, 'transacoes-model.js')],
  'app.css':           ['text/css',        path.join(WEB_DIR, 'app.css')],
  'primeira-senha.css': ['text/css', path.join(WEB_DIR, 'primeira-senha.css')],
  'login.css':         ['text/css',        path.join(WEB_DIR, 'login.css')],
  'auth.css':          ['text/css',        path.join(WEB_DIR, 'auth.css')],
  'login.js':          ['text/javascript', path.join(WEB_DIR, 'login.js')],
  'primeira-senha.js': ['text/javascript', path.join(WEB_DIR, 'primeira-senha.js')],
  'boot.js':           ['text/javascript', path.join(WEB_DIR, 'boot.js')],
  'dashboard-model.js':['text/javascript', path.join(WEB_DIR, 'dashboard-model.js')],
  'alertas.js':        ['text/javascript', path.join(WEB_DIR, 'alertas.js')],
  'dashboard.js':      ['text/javascript', path.join(WEB_DIR, 'dashboard.js')],
  'contas-model.js':   ['text/javascript', path.join(WEB_DIR, 'contas-model.js')],
  'contas.js':         ['text/javascript', path.join(WEB_DIR, 'contas.js')],
  'transacoes.js':     ['text/javascript', path.join(WEB_DIR, 'transacoes.js')],
  'plano-model.js':    ['text/javascript', path.join(WEB_DIR, 'plano-model.js')],
  'plano.js':          ['text/javascript', path.join(WEB_DIR, 'plano.js')],
  'relatorios-model.js':['text/javascript', path.join(WEB_DIR, 'relatorios-model.js')],
  'relatorios.js':     ['text/javascript', path.join(WEB_DIR, 'relatorios.js')],
  'tags-model.js':     ['text/javascript', path.join(WEB_DIR, 'tags-model.js')],
  'tags.js':           ['text/javascript', path.join(WEB_DIR, 'tags.js')],
  'insights-model.js': ['text/javascript', path.join(WEB_DIR, 'insights-model.js')],
  'insights.js':       ['text/javascript', path.join(WEB_DIR, 'insights.js')],
  'mes.js':            ['text/javascript', path.join(WEB_DIR, 'mes.js')],
  'sobre-model.js':    ['text/javascript', path.join(WEB_DIR, 'sobre-model.js')],
  'sobre.js':          ['text/javascript', path.join(WEB_DIR, 'sobre.js')],
  'forecast-model.js': ['text/javascript', path.join(WEB_DIR, 'forecast-model.js')],
  'forecast-totais-model.js': ['text/javascript', path.join(WEB_DIR, 'forecast-totais-model.js')],
  'forecast.js':       ['text/javascript', path.join(WEB_DIR, 'forecast.js')],
  'forecast-ano-model.js': ['text/javascript', path.join(WEB_DIR, 'forecast-ano-model.js')],
  'forecast-ano.js':   ['text/javascript', path.join(WEB_DIR, 'forecast-ano.js')],
  'liquidez-model.js': ['text/javascript', path.join(WEB_DIR, 'liquidez-model.js')],
  'cenario-model.js': ['text/javascript', path.join(WEB_DIR, 'cenario-model.js')],
  'cenario-alternativas.js': ['text/javascript', path.join(WEB_DIR, 'cenario-alternativas.js')],
  'cenario-comparacao-model.js': ['text/javascript', path.join(WEB_DIR, 'cenario-comparacao-model.js')],
  'cenario-comparacao.js': ['text/javascript', path.join(WEB_DIR, 'cenario-comparacao.js')],
  'cenario-exemplos.js': ['text/javascript', path.join(WEB_DIR, 'cenario-exemplos.js')],
  'mercado-livre-config-model.js': ['text/javascript', path.join(WEB_DIR, 'mercado-livre-config-model.js')],
  'mercado-livre-config.js': ['text/javascript', path.join(WEB_DIR, 'mercado-livre-config.js')],
  'amazon-config-model.js': ['text/javascript', path.join(WEB_DIR, 'amazon-config-model.js')],
  'amazon-config.js': ['text/javascript', path.join(WEB_DIR, 'amazon-config.js')],
  'compras-config.js': ['text/javascript', path.join(WEB_DIR, 'compras-config.js')],
  'captura-config-model.js': ['text/javascript', path.join(WEB_DIR, 'captura-config-model.js')],
  'captura-config.js': ['text/javascript', path.join(WEB_DIR, 'captura-config.js')],
  'mcp-config-model.js': ['text/javascript', path.join(WEB_DIR, 'mcp-config-model.js')],
  'mcp-config.js': ['text/javascript', path.join(WEB_DIR, 'mcp-config.js')],
  'configuracao-model.js': ['text/javascript', path.join(WEB_DIR, 'configuracao-model.js')],
  'configuracao.js':   ['text/javascript', path.join(WEB_DIR, 'configuracao.js')],
  'setup-model.js':    ['text/javascript', path.join(WEB_DIR, 'setup-model.js')],
  'setup.js':          ['text/javascript', path.join(WEB_DIR, 'setup.js')],
  'import-rules-model.js': ['text/javascript', path.join(WEB_DIR, 'import-rules-model.js')],
  'payee-duplicates.js': ['text/javascript', path.join(WEB_DIR, 'payee-duplicates.js')],
  'import-rules.js':   ['text/javascript', path.join(WEB_DIR, 'import-rules.js')],
  'mercado-model.js':  ['text/javascript', path.join(WEB_DIR, 'mercado-model.js')],
  'mercado.js':        ['text/javascript', path.join(WEB_DIR, 'mercado.js')],
  'agendamentos-model.js': ['text/javascript', path.join(WEB_DIR, 'agendamentos-model.js')],
  'agendamentos.js':   ['text/javascript', path.join(WEB_DIR, 'agendamentos.js')],
  'holerite-model.js': ['text/javascript', path.join(WEB_DIR, 'holerite-model.js')],
  'holerite.js':       ['text/javascript', path.join(WEB_DIR, 'holerite.js')],
  'mais.js':           ['text/javascript', path.join(WEB_DIR, 'mais.js')],
  'charts.js':         ['text/javascript', path.join(WEB_DIR, 'charts.js')],
  'format-shared.js':  ['text/javascript', path.join(__dirname, '..', 'lib', 'format-shared.js')],
  'credit-tiers.js':   ['text/javascript', path.join(__dirname, '..', 'lib', 'credit-tiers.js')],
  'text.js':           ['text/javascript', path.join(__dirname, '..', 'lib', 'text.js')],
  'i18next.min.js':    ['text/javascript', path.join(__dirname, '..', 'vendor', 'i18next.min.js')],
  'i18n-shared.js':    ['text/javascript', path.join(__dirname, '..', 'lib', 'i18n-shared.js')],
  'locale-resources.js': ['text/javascript', path.join(__dirname, '..', 'lib', 'i18n.js'),
    () => Buffer.from(require('../lib/i18n.js').browserResources())],
  'locale-tars-resources.js': ['text/javascript', path.join(__dirname, '..', 'lib', 'i18n.js'),
    () => Buffer.from(require('../lib/i18n.js').browserTarsResources())],
  'locale-auth-resources.js': ['text/javascript', path.join(__dirname, '..', 'lib', 'i18n.js'),
    () => Buffer.from(require('../lib/i18n.js').browserResources(['common', 'auth']))],
  'locale.js':         ['text/javascript', path.join(WEB_DIR, 'locale.js')],
  'installments-text.js': ['text/javascript', path.join(__dirname, '..', 'lib', 'installments-text.js')],
  'tooltip-blocks.js': ['text/javascript', path.join(__dirname, '..', 'lib', 'tooltip-blocks.js')],
  'irpf-monthly.js':  ['text/javascript', path.join(__dirname, '..', 'lib', 'irpf-monthly.js')],
  'bank-logos-shared.js': ['text/javascript', path.join(__dirname, '..', 'lib', 'bank-logos-shared.js')],
  'chart.umd.min.js':  ['text/javascript', path.join(__dirname, '..', 'vendor', 'chart.umd.min.js')],
  'lib/cache.js':      ['application/javascript', path.join(WEB_DIR, 'lib', 'cache.js')],
  'lib/http.js':       ['text/javascript',        path.join(WEB_DIR, 'lib', 'http.js')],
  'lib/alerts-refresh.js': ['text/javascript',    path.join(WEB_DIR, 'lib', 'alerts-refresh.js')],
  'lib/page.js':       ['text/javascript',        path.join(WEB_DIR, 'lib', 'page.js')],
  'lib/confirm.js':    ['text/javascript',        path.join(WEB_DIR, 'lib', 'confirm.js')],
  'lib/dialog.js':     ['text/javascript',        path.join(WEB_DIR, 'lib', 'dialog.js')],
  'lib/statement-dialog.js': ['text/javascript',  path.join(WEB_DIR, 'lib', 'statement-dialog.js')],
  'lib/schedule-skip.js': ['text/javascript',     path.join(WEB_DIR, 'lib', 'schedule-skip.js')],
  'lib/schedule-pay.js': ['text/javascript',      path.join(WEB_DIR, 'lib', 'schedule-pay.js')],
  'lib/schedule-occurrence.js': ['text/javascript', path.join(WEB_DIR, 'lib', 'schedule-occurrence.js')],
  'lib/router.js':     ['text/javascript',        path.join(WEB_DIR, 'lib', 'router.js')],
  'lib/telemetry.js':  ['text/javascript',        path.join(WEB_DIR, 'lib', 'telemetry.js')],
  'manifest.json':     ['application/manifest+json', path.join(WEB_DIR, 'manifest.json')],
  'icons/favicon.svg': ['image/svg+xml',   path.join(WEB_DIR, 'icons', 'favicon.svg')],
  'icons/logo.svg':    ['image/svg+xml',   path.join(WEB_DIR, 'icons', 'logo.svg')],
  'icons/logomark.svg':['image/svg+xml',   path.join(WEB_DIR, 'icons', 'logomark.svg')],
  'icons/icon-16.png': ['image/png',       path.join(WEB_DIR, 'icons', 'icon-16.png')],
  'icons/icon-32.png': ['image/png',       path.join(WEB_DIR, 'icons', 'icon-32.png')],
  'icons/icon-180.png':['image/png',       path.join(WEB_DIR, 'icons', 'icon-180.png')],
  'icons/icon-192.png':['image/png',       path.join(WEB_DIR, 'icons', 'icon-192.png')],
  'icons/icon-512.png':['image/png',       path.join(WEB_DIR, 'icons', 'icon-512.png')],
  'fonts/plus-jakarta-sans-400.woff2': ['font/woff2', path.join(WEB_DIR, 'fonts', 'plus-jakarta-sans-400.woff2')],
  'fonts/plus-jakarta-sans-500.woff2': ['font/woff2', path.join(WEB_DIR, 'fonts', 'plus-jakarta-sans-500.woff2')],
  'fonts/plus-jakarta-sans-600.woff2': ['font/woff2', path.join(WEB_DIR, 'fonts', 'plus-jakarta-sans-600.woff2')],
  'fonts/plus-jakarta-sans-700.woff2': ['font/woff2', path.join(WEB_DIR, 'fonts', 'plus-jakarta-sans-700.woff2')],
  'fonts/plus-jakarta-sans-800.woff2': ['font/woff2', path.join(WEB_DIR, 'fonts', 'plus-jakarta-sans-800.woff2')],
  ...Object.fromEntries(
    IOS_SPLASH.map(d => [
      `icons/splash-${d.name}.png`,
      /** @type {[string, string]} */ (['image/png', path.join(WEB_DIR, 'icons', `splash-${d.name}.png`)]),
    ])
  ),
  ..._bankLogoEntries(),
};

// ─── RATE LIMIT (in-memory, single-process) ──────────────────────────────────

const RL_MAX        = 5;
const RL_WINDOW_MS  = 5 * 60 * 1000;   // 5 min
const RL_BLOCK_MS   = 15 * 60 * 1000;  // 15 min

// Teto GLOBAL de tentativas, somando todos os clientes. Existe porque o IP pode
// mentir: com FRONTEND_TRUST_PROXY o endereço vem do X-Forwarded-For, que quem
// alcança a porta direto consegue forjar a cada tentativa. 30 senhas por 15 min
// com scrypt N=2^17 tornam força bruta inviável sem trancar o dono no uso normal.
const RL_GLOBAL_MAX       = 30;
const RL_GLOBAL_WINDOW_MS = 15 * 60 * 1000;

/**
 * Limite de tentativas de login: por cliente e global.
 * @returns {{check: (ip: string) => boolean, reset: (ip: string) => void}}
 */
function createLoginLimiter() {
  /** @type {Map<string, {count: number, windowStart: number, blockedUntil: number}>} */
  const perIp = new Map();
  const global = { count: 0, windowStart: 0 };
  return {
    check(ip) {
      const now = Date.now();
      if (now - global.windowStart > RL_GLOBAL_WINDOW_MS) {
        global.count = 0;
        global.windowStart = now;
      }
      if (global.count >= RL_GLOBAL_MAX) return false;
      let entry = perIp.get(ip);
      if (!entry) {
        entry = { count: 0, windowStart: now, blockedUntil: 0 };
        perIp.set(ip, entry);
      }
      if (now < entry.blockedUntil) return false;
      if (now - entry.windowStart > RL_WINDOW_MS) { entry.count = 0; entry.windowStart = now; }
      entry.count++;
      global.count++;
      if (entry.count > RL_MAX) { entry.blockedUntil = now + RL_BLOCK_MS; return false; }
      return true;
    },
    // Login certo: zera o cliente e devolve a tentativa ao teto global.
    reset(ip) {
      perIp.delete(ip);
      if (global.count > 0) global.count--;
    },
  };
}

const _loginLimiter = createLoginLimiter();

/** @param {string} ip @returns {boolean} */
function _checkRateLimit(ip) { return _loginLimiter.check(ip); }

/** @param {string} ip */
function _resetRateLimit(ip) { _loginLimiter.reset(ip); }

/**
 * Confere a senha contra a credencial vigente no início da verificação. Se a
 * senha mudar enquanto o scrypt roda (troca obrigatória, reset pelo CLI), a
 * credencial antiga não vale mais e o login é recusado: criar a sessão agora a
 * vincularia à senha nova, que ninguém digitou.
 * @param {string} pwd
 * @returns {Promise<boolean>}
 */
async function _verifyLoginPassword(pwd) {
  const passwordHash = config.frontend.passwordHash;
  const ok = await verifyPassword(pwd, passwordHash);
  return ok && config.frontend.passwordHash === passwordHash;
}

// ─── HELPERS ─────────────────────────────────────────────────────────────────

/**
 * Endereço do cliente. Atrás de proxy (Caddy, Tailscale serve, docker-proxy)
 * todo mundo chega com o IP do proxy, e o limite por IP viraria uma trava de
 * todos. Com FRONTEND_TRUST_PROXY=1 vale o último salto do X-Forwarded-For —
 * o que o proxy acrescentou; os anteriores quem manda é o cliente.
 * @param {http.IncomingMessage} req
 * @returns {string}
 */
function _clientIp(req) {
  if (config.frontend.trustProxy) {
    const hops = String(req.headers['x-forwarded-for'] || '').split(',').map(h => h.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

/**
 * A conexão do browser é HTTPS? Sem proxy confiável, `X-Forwarded-Proto` é
 * cabeçalho de qualquer um e não decide nada.
 * @param {http.IncomingMessage} req
 * @returns {boolean}
 */
function _isSecure(req) {
  if (/** @type {any} */ (req.socket)?.encrypted) return true;
  return config.frontend.trustProxy && req.headers['x-forwarded-proto'] === 'https';
}

const _SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defesa de CSRF para todo método que escreve. `SameSite=Lax` barra outro SITE,
 * mas não um subdomínio irmão (actual.exemplo.com → actualplus.exemplo.com é o
 * mesmo site). O browser declara a origem em `Sec-Fetch-Site`, que a página não
 * consegue forjar; sem ele (browser antigo, curl), o `Origin`, quando vem, tem
 * que ser este host.
 * @param {http.IncomingMessage} req
 * @returns {boolean}
 */
function _allowedOrigin(req) {
  if (_SAFE_METHODS.has(req.method || 'GET')) return true;
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin' || site === 'none';
  const origin = req.headers.origin;
  if (!origin) return true;
  let originHost;
  try { originHost = new URL(String(origin)).host; } catch { return false; }
  const hosts = [req.headers.host];
  if (config.frontend.trustProxy) hosts.push(String(req.headers['x-forwarded-host'] || ''));
  return hosts.includes(originHost);
}

/**
 * Corpo `application/x-www-form-urlencoded`, com o mesmo teto de tamanho e o
 * mesmo timeout do JSON.
 * @param {http.IncomingMessage} req
 * @returns {Promise<URLSearchParams>}
 */
function _readForm(req) {
  return _readBody(req).then(body => new URLSearchParams(body));
}

/**
 * Lê o corpo cru. Rejeita conexão abortada, lenta (5s) ou acima de 256 KB.
 * @param {http.IncomingMessage} req
 * @param {boolean} [drainOnOverflow] consome o resto em vez de derrubar a conexão
 * @returns {Promise<string>}
 */
function _readBody(req, drainOnOverflow = false) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */ const chunks = [];
    let bytes = 0;
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      fn();
    };
    const timeout = setTimeout(() => {
      finish(() => reject(new Error('request body timeout')));
      req.destroy();
    }, 5_000);
    if (typeof timeout.unref === 'function') timeout.unref();
    req.on('data', c => {
      if (settled) return;
      // Acumula bytes: um caractere UTF-8 pode ser cortado entre blocos, e
      // converter cada bloco para string gravaria "a��ão" no lugar de "ação".
      const chunk = Buffer.isBuffer(c) ? c : Buffer.from(c);
      chunks.push(chunk);
      bytes += chunk.length;
      if (bytes > 256 * 1024) {
        finish(() => reject(new Error('request body too large')));
        if (drainOnOverflow) req.resume(); else req.destroy();
      }
    });
    req.on('end', () => finish(() => resolve(Buffer.concat(chunks, bytes).toString('utf8'))));
    req.on('error', error => finish(() => reject(error)));
    req.on('close', () => finish(() => reject(new Error('request aborted'))));
  });
}

/**
 * Lê e parseia um corpo JSON. Retorna {} se vazio ou malformado; rejeita
 * conexões abortadas, lentas ou acima do limite.
 * @param {http.IncomingMessage} req
 * @param {boolean} strict
 * @returns {Promise<any>}
 */
async function _readJsonImpl(req, strict) {
  // The strict namespace returns a deterministic 400 for over-limit JSON;
  // legacy endpoints preserve their historical early disconnect.
  const body = await _readBody(req, strict);
  if (!body) return {};
  try { return JSON.parse(body); }
  catch (error) {
    if (strict) throw error;
    return {};
  }
}

function _readJson(req) { return _readJsonImpl(req, false); }

/**
 * Lê o corpo e só então consulta o gate de tick: um tick que começa enquanto o
 * corpo ainda chega não pode ser ultrapassado por uma escrita já autorizada.
 * Quem chama não deve usar `await` entre este retorno e a gravação.
 * @param {http.IncomingMessage} req
 * @param {() => void} respondBusy Responde 409 syncBusy no formato da rota.
 * @returns {Promise<{ busy: boolean, body?: any }>} `busy` se o tick estava em
 *   andamento (já respondido); senão o corpo, que pode ser qualquer JSON válido, inclusive null
 */
async function _readJsonUnlessTick(req, respondBusy) {
  const body = await _readJson(req);
  if (require('./daemon.js')._tickInProgress()) { respondBusy(); return { busy: true }; }
  return { busy: false, body };
}

// Only the import-rule API treats malformed JSON as a rejected request. Legacy
// endpoints intentionally retain their historical empty-object behavior.
function _readJsonStrict(req) { return _readJsonImpl(req, true); }

const _SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options':        'DENY',
  'Referrer-Policy':        'no-referrer',
    'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
    + "font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; "
    + "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

/**
 * Política da página de Configuração: o único lugar que abre o widget Pluggy Connect.
 * O SDK vem do CDN da Pluggy (script) e o widget roda num iframe de connect.pluggy.ai.
 */
const _PLUGGY_WIDGET_CSP = _SECURITY_HEADERS['Content-Security-Policy']
  .replace("script-src 'self';", "script-src 'self' https://cdn.pluggy.ai;")
  .replace("frame-ancestors 'none'", "frame-src https://connect.pluggy.ai; frame-ancestors 'none'");

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} location
 */
function _redirect(res, status, location) {
  res.writeHead(status, { ..._SECURITY_HEADERS, Location: location });
  res.end();
}

const _telemetry = telemetry.createTelemetry({ onWarning: warn });
/**
 * Início de cada pedido medido — o `Server-Timing` sai da mesma conta que a telemetria.
 * @type {WeakMap<http.ServerResponse, number>}
 */
const _startedAt = new WeakMap();
/**
 * Etapas medidas pelo montador (ex.: projeção e payload de Agendamentos), em
 * ms; o cabeçalho publica só nomes e durações, nunca dado do orçamento.
 * @type {WeakMap<http.ServerResponse, Array<[string, number]>>}
 */
const _timingParts = new WeakMap();
/**
 * Tamanho do corpo que `_json` escreveu. O `Content-Length` passado no
 * `writeHead` não volta por `getHeader`, e a telemetria gravava 0 bytes.
 * @type {WeakMap<http.ServerResponse, number>}
 */
const _bodyBytes = new WeakMap();

/**
 * Respostas guardadas das rotas de tela (`_dataRoute` com `cache: true`).
 */
const _responses = createResponseCache({
  cacheDir: config.CACHE_DIR,
  dbPath: () => {
    try { return require('../actual/db.js').findBudgetDbPath(); } catch { return null; }
  },
  today: todayISO,
  geracao: () => {
    try { return require('../lib/db.js').geracaoAtual(); } catch { return 0; }
  },
});

/**
 * Telemetria do pedido e, se ele escreveu, a geração do cache de resposta sobe:
 * edição de transação, configuração e regras mudam dado por caminhos que a
 * impressão pode não ver (o SDK grava o banco depois). O lote da telemetria
 * fica de fora — chega a cada 5 min e não muda tela nenhuma.
 * @param {http.ServerResponse} res @param {string} method @param {URL} url
 */
function _observeRequest(res, method, url) {
  _timeRequest(res, method, url);
  if (method === 'GET' || method === 'HEAD' || !url.pathname.startsWith('/api/')) return;
  // Lote da telemetria e histórico do sino (avisar, marcar como lido) chegam
  // com o app em uso e não mudam tela nenhuma.
  if (url.pathname === '/api/telemetry' || url.pathname === '/api/notificacoes/ler'
      || url.pathname === '/api/notificacoes/ui') return;
  res.on('finish', () => { if (res.statusCode < 400) _responses.bump(); });
}

/**
 * Último mês navegável de cada página com mês futuro (`maxByPage` de
 * `/api/month-range`). Sem a leitura, o recálculo fica sem mês seguinte.
 * @returns {Record<string, string>}
 */
function _monthCeilings() {
  try {
    return _buildMonthRangeData().maxByPage;
  } catch (e) {
    warn(`⚠️  /api/month-range (recálculo) erro: ${errMsg(e)}`);
    return {};
  }
}

/** Recálculo em andamento — ticks não se sobrepõem, mas um trigger pode. */
let _precomputing = false;
/** Servidor no ar: sem ele (one-shot, testes do loop) não há a quem servir o recálculo. */
let _serving = false;

/**
 * Os dados mudaram (fim de tick): a geração sobe e as rotas guardadas são
 * recalculadas em segundo plano — o mesmo conjunto que o aparelho aquece
 * (`prefetchMonths`, web/lib/page.js: mês em andamento e anterior nas rotas de
 * mês, e o seguinte nas da página que navega até ele) —, uma por vez, cedendo
 * o event loop entre elas. Rota cujos dados não mudaram desde o último cálculo
 * é acerto.
 * @returns {Promise<void>}
 */
async function dataChanged() {
  _responses.bump();
  if (_precomputing || !_serving || config.setupNeeded) return;
  _precomputing = true;
  try {
    const current = todayMonth();
    const next = nextMonth(current);
    const ceilings = _monthCeilings();
    for (const [route, entry] of Object.entries(routes)) {
      if (!entry.cached) continue;
      const pathname = route.slice('GET '.length);
      const months = [current, prevMonth(current)];
      if (entry.cached.page && ceilings[entry.cached.page] >= next) months.push(next);
      const variants = entry.cached.variants;
      for (const args of entry.cached.month ? months.map((m) => [m]) : [[], ...variants]) {
        await new Promise((resolve) => setImmediate(resolve));
        try { await entry.cached.get(pathname, args); }
        catch (e) { warn(`⚠️  ${pathname} (recálculo) erro: ${errMsg(e)}`); }
      }
    }
  } finally {
    _precomputing = false;
  }
}

/**
 * Mede o pedido de `/api/*` que serve uma tela: duração até a resposta sair e
 * bytes enviados, por rota. Só 2xx/3xx — erro não é tempo de tela.
 * @param {http.ServerResponse} res @param {string} method @param {URL} url
 */
function _timeRequest(res, method, url) {
  if (!telemetry.isTimed(method || '', url.pathname)) return;
  const t0 = performance.now();
  _startedAt.set(res, t0);
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    const key = telemetry.routeKey(url.pathname, url.searchParams);
    _telemetry.recordServer(key, performance.now() - t0, _bodyBytes.get(res) ?? 0);
  });
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {any} body
 */
function _json(res, status, body) {
  _jsonText(res, status, JSON.stringify(body));
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} data corpo JSON já serializado
 * @param {Record<string, string>} [extra] cabeçalhos a mais
 */
function _jsonText(res, status, data, extra = {}) {
  const bytes = Buffer.byteLength(data);
  _bodyBytes.set(res, bytes);
  res.writeHead(status, {
    ..._SECURITY_HEADERS,
    'Content-Type': 'application/json',
    'Content-Length': bytes,
    ..._serverTiming(res),
    ...extra,
  });
  res.end(data);
}

/**
 * O aparelho separa rede de servidor com este número (web/lib/telemetry.js).
 * As etapas extras saem depois de `app`, só com nome e duração.
 * @param {http.ServerResponse} res
 * @returns {Record<string, string>}
 */
function _serverTiming(res) {
  const t0 = _startedAt.get(res);
  const parts = [];
  if (t0 !== undefined) parts.push(`app;dur=${(performance.now() - t0).toFixed(1)}`);
  for (const [name, ms] of _timingParts.get(res) ?? []) parts.push(`${name};dur=${ms.toFixed(1)}`);
  return parts.length ? { 'Server-Timing': parts.join(', ') } : {};
}

/**
 * @param {http.ServerResponse} res
 * @param {{projectionMs?: number, payloadMs?: number}} timings
 */
function _setStageTimings(res, timings) {
  /** @param {unknown} value */
  const ms = value => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0);
  _timingParts.set(res, [
    ['projection', ms(timings.projectionMs)],
    ['payload', ms(timings.payloadMs)],
  ]);
}

/**
 * Acrescenta `?v=<versão>` a toda URL de `/static/*.css|js` do HTML.
 *
 * O `daemon/chrome.js` emite as URLs LIMPAS; o token entra só aqui, na saída.
 * Isso é fonte única de propósito: o precache do service worker
 * (`web/sw.js`, `ESSENTIAL_URLS`/`OPTIONAL_URLS`) tem que pedir exatamente esta forma, senão
 * `cacheFirst` — que resolve com `cache.match(request)`, comparando a URL
 * inteira — nunca acha a entrada pré-cacheada e rebaixa cada asset.
 * `tests/sw-precache.test.js` chama esta função para derivar o que o shell
 * pede, em vez de repetir a regex.
 *
 * @param {string} html @param {string} version @returns {string}
 */
/** @type {string|null} */
let _assetTokenCache = null;

/**
 * Token de cache dos assets: `<versão>-<hash do conteúdo>`. Os `/static/*?v=`
 * são servidos como imutáveis, então o token precisa mudar sempre que QUALQUER
 * arquivo servido muda — com ou sem bump no package.json. Ele também é o `build`
 * que o cliente compara antes de montar um parcial guardado. É calculado uma
 * vez por processo: arquivo novo só é servido depois do restart que todo deploy
 * já faz.
 * @returns {string}
 */
function _assetToken() {
  if (_assetTokenCache) return _assetTokenCache;
  _assetTokenCache = _computeAssetToken(appVersion(), _assetFiles(), fs.readFileSync);
  return _assetTokenCache;
}

/**
 * O que o token cobre: `_STATIC_MAP`, `web/sw.js`, os parciais e os catálogos.
 * @returns {Array<[string, string]>}  [nome servido, caminho no disco]
 */
function _assetFiles() {
  /** @type {Array<[string, string]>} */
  const files = Object.keys(_STATIC_MAP).sort().map(name => [name, _STATIC_MAP[name][1]]);
  files.push(['sw.js', path.join(WEB_DIR, 'sw.js')]);
  const partials = path.join(WEB_DIR, 'partials');
  for (const name of fs.readdirSync(partials).sort()) {
    files.push([`partials/${name}`, path.join(partials, name)]);
  }
  files.push(...require('../lib/i18n.js').catalogFiles());
  return files;
}

/**
 * @param {string} version
 * @param {Array<[string, string]>} files  [nome servido, caminho no disco]
 * @param {(file: string) => Buffer|string} read
 * @returns {string}
 */
function _computeAssetToken(version, files, read) {
  const hash = crypto.createHash('sha1');
  for (const [name, file] of files) {
    hash.update(name);
    try { hash.update(read(file)); } catch { hash.update('ausente'); }
  }
  return `${version}-${hash.digest('hex').slice(0, 10)}`;
}

function _bustStaticUrls(html, version) {
  return html.replace(/(\/static\/[\w./-]+\.(?:css|js))(["'])/g, `$1?v=${version}$2`);
}

/** @param {http.ServerResponse} res @param {string} html @param {number} [status] */
function _send(res, html, status = 200, extraHeaders = {}) {
  const version = appVersion();
  const busted  = _bustStaticUrls(html, _assetToken())
    .replace('__APP_VERSION__', version)
    .replace('__APP_BUILD__', _assetToken());
  const body    = Buffer.from(busted, 'utf8');
  res.writeHead(status, {
    ..._SECURITY_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    ...extraHeaders,
  });
  res.end(body);
}

/** URL do Actual para links "abrir no Actual" — publicUrl tem prioridade sobre serverURL. */
function _actualBudgetUrl() {
  const { browserUrl } = require('../web/setup-model.js');
  return browserUrl(config.actualBudget.publicUrl) || browserUrl(config.actualBudget.serverURL);
}

let _preparingFirstBudget = false;

function _prepareFirstBudget() {
  try { require('../actual/db.js').findBudgetDbPath(); return; }
  catch (e) { log(`Preparando orçamento inicial: ${errMsg(e)}`); }
  _preparingFirstBudget = true;
  require('../actual').loadActualAPI().then(() => { _responses.bump(); }).catch(e => {
    warn(`⚠️  Download inicial do orçamento: ${errMsg(e)}`);
  }).finally(() => { _preparingFirstBudget = false; });
}

/** @param {ReturnType<typeof loadState>} state */
function _syncStatus(state) {
  return {
    lastPluggyImport: state.lastPluggyImport ?? null,
    pluggyLastError: state.pluggyImportError ?? null,
    pluggyLastErrorAt: state.pluggyImportErrorAt ?? null,
    lastBudgetDownload: state.lastBudgetDownload ?? null,
    budgetDownloadLastError: state.budgetDownloadLastError ?? null,
    budgetDownloadLastErrorAt: state.budgetDownloadLastErrorAt ?? null,
  };
}

function _bootstrapData() {
  return {
    version: appVersion(),
    build: _assetToken(),
    localization: config.localization,
    sarcasmo: require('../lib/preferences.js').loadPreferences().sarcasmo,
  };
}

/** @typedef {ReturnType<typeof _pageData>} PagePayload */

/**
 * Estrutura localizada da página. Clientes que declaram `templateOnly` recebem
 * só o template e traduzem no aparelho; os demais continuam recebendo o `html`
 * — cópias antigas no cache dependem dele.
 * @param {string} key @param {ReturnType<typeof requestLocaleContext>} context @param {boolean} [templateOnly]
 */
function _pageData(key, context, templateOnly = false) {
  const p = chrome.PAGES[key];
  const template = chrome.readContent(key, _actualBudgetUrl());
  return {
    ok: true, build: _assetToken(), ...(templateOnly ? {} : { html: localizeTemplate(template, context) }), template, locale: context.locale,
    meta: { title: p.title, pageTitle: p.pageTitle ?? null, syncTag: p.syncTag, navKey: key },
  };
}

/** Representações já montadas de `/api/page/:key` (corpo serializado + ETag). */
const _PAGE_RESPONSES_MAX = 128;
/** @type {Map<string, {body: string, etag: string}>} */
const _pageResponses = new Map();

/** @param {string} key */
function _pageTemplateToken(key) {
  try {
    const st = fs.statSync(path.join(WEB_DIR, 'partials', key + '.html'));
    return `${st.mtimeMs}:${st.size}`;
  } catch { return 'ausente'; }
}

/**
 * Identidade completa de uma representação de `/api/page/:key`: página,
 * template-only, idioma/sobreposição, URL configurável, versão dos assets e
 * arquivo do template. Mudou qualquer um, a resposta é outra.
 * @param {string} key
 * @param {ReturnType<typeof requestLocaleContext>} context
 * @param {boolean} templateOnly
 */
function _pageRepresentationKey(key, context, templateOnly) {
  return JSON.stringify([
    key, templateOnly ? '1' : '0', context.locale, context.sarcasmo,
    _actualBudgetUrl(), _assetToken(), _pageTemplateToken(key),
  ]);
}

/**
 * GET /api/page/:key: estrutura localizada da página, com ETag/304. O `html`
 * continua no corpo — cópias antigas no aparelho dependem dele. A mesma
 * representação reaproveita corpo e ETag, então a revalidação não relê nem
 * traduz o template.
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {URL} url
 */
function _pageApi(req, res, url) {
  if (!_authed(req, res)) { _json(res, 401, { error: 'unauthorized' }); return; }
  try {
    const key = url.pathname.split('/')[3];
    if (!chrome.PAGES[key]) { _json(res, 404, { ok: false, error: 'not found' }); return; }
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const templateOnly = req.headers['x-page-template'] === '1';
    const cacheKey = _pageRepresentationKey(key, context, templateOnly);
    let entry = _pageResponses.get(cacheKey);
    if (!entry) {
      const body = JSON.stringify(_pageData(key, context, templateOnly));
      entry = { body, etag: etagOf(body) };
      _pageResponses.set(cacheKey, entry);
      while (_pageResponses.size > _PAGE_RESPONSES_MAX) {
        const oldest = _pageResponses.keys().next().value;
        if (oldest === undefined) break;
        _pageResponses.delete(oldest);
      }
    }
    _sendCached(req, res, { ...entry, headers: { Vary: 'X-Page-Template, Accept-Language' } });
  } catch (e) {
    warn(`⚠️  /api/page erro: ${errMsg(e)}`);
    _json(res, 500, { ok: false, error: OPERATION_ERROR });
  }
}

/** @param {http.ServerResponse} res @param {string} pageKey @param {http.IncomingMessage} req */
function _page(res, pageKey, req) {
  try {
    const p       = chrome.PAGES[pageKey];
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const content = chrome.readContent(pageKey, _actualBudgetUrl());
    _send(res, chrome.renderChrome({
      ...p,
      pageKey,
      content,
      actualBudgetUrl: _actualBudgetUrl(),
      context,
    }), 200, pageKey === 'configuracao' ? { 'Content-Security-Policy': _PLUGGY_WIDGET_CSP } : {});
  } catch {
    res.writeHead(404); res.end('Not Found');
  }
}

/**
 * Valida a sessão e, se renovada (sliding window), re-emite o cookie no
 * response via setHeader (mesclado no writeHead da rota). Retorna true se
 * autenticado.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @returns {boolean}
 */
function _authed(req, res) {
  const token = parseSessionCookie(req.headers['cookie']);
  const { valid, renewed } = validateAndRenew(token);
  if (!valid) return false;
  if (renewed) {
    res.setHeader('Set-Cookie', makeSessionCookie(token, _isSecure(req)));
  }
  return true;
}

// ─── ROUTER ──────────────────────────────────────────────────────────────────
// Builders de payload por página vivem em daemon/pagedata.js.

// ─── ASSETS ESTÁTICOS ────────────────────────────────────────────────────────

const _COMPRESSIBLE = /^(text\/|application\/(javascript|json|manifest\+json)|image\/svg)/;
/** @type {Map<string, {mtimeMs: number, body: Buffer, gzip: Buffer|null, etag: string}>} */
const _staticCache = new Map();

/**
 * Lê o arquivo uma vez por mtime e guarda a versão comprimida junto: ~730 KB de
 * JS/CSS iriam crus a cada navegação de quem abre sem o service worker.
 * @param {string} file @param {string} type @param {(() => Buffer)} [generate]
 */
function _staticEntry(file, type, generate, cacheKey = file) {
  const { mtimeMs } = fs.statSync(file);
  const cached = _staticCache.get(cacheKey);
  if (cached && cached.mtimeMs === mtimeMs) return cached;
  const body = generate ? generate() : fs.readFileSync(file);
  const entry = {
    mtimeMs,
    body,
    gzip: _COMPRESSIBLE.test(type) && body.length > 1024 ? zlib.gzipSync(body) : null,
    etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16)}"`,
  };
  _staticCache.set(cacheKey, entry);
  return entry;
}

/**
 * `/static/*`: URL com `?v=` da versão atual (é o que o HTML e o precache do
 * service worker pedem) é imutável; sem ela, revalida por ETag.
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {URL} url
 */

/**
 * Manifest localizado: `lang` e `description` vêm do catálogo; nome, ícones e
 * identidade do PWA ficam no arquivo base. `?locale=` válido vence; sem ele,
 * vale a preferência confirmada (ou o Accept-Language no primeiro acesso).
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {URL} url
 */
function _serveManifest(req, res, url) {
  const base = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'manifest.json'), 'utf8'));
  const requested = normalizeLocale(url.searchParams.get('locale'));
  const context = requested
    ? require('../lib/i18n.js').createLocaleContext(requested)
    : requestLocaleContext(config.localization, req.headers['accept-language'] || []);
  const manifest = { ...base, lang: context.locale, description: context.t('navigation:description') };
  const body = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const etag = `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16)}"`;
  const headers = {
    ..._SECURITY_HEADERS,
    'Content-Type': 'application/manifest+json',
    'Content-Language': context.locale,
    'Cache-Control': 'no-cache',
    Vary: 'Accept-Language',
    ETag: etag,
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, { ...headers, 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * Atalho pronto da captura (arquivo `.shortcut` assinado, sem token). Fica
 * fora de `/static` de propósito: é DOWNLOAD, não asset do shell — o service
 * worker não guarda cópia (`web/sw.js` ignora `/atalhos/`). Sem sessão porque
 * o arquivo não carrega segredo e o iPhone o baixa antes de ter token.
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res
 */
function _serveAtalhoCaptura(req, res) {
  let body;
  try { body = fs.readFileSync(path.join(WEB_DIR, 'atalhos', 'actualplus-captura.shortcut')); }
  catch { res.writeHead(404); res.end(); return; }
  res.writeHead(200, {
    ..._SECURITY_HEADERS,
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="Actual+ captura.shortcut"',
    'Cache-Control': 'public, max-age=300',
    'Content-Length': body.length,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function _serveStatic(req, res, url) {
  const name = url.pathname.slice('/static/'.length);
  const mapped = _STATIC_MAP[name];
  if (!mapped) { res.writeHead(404); res.end(); return; }
  // O manifest é o único asset estático que muda de conteúdo por idioma. A URL
  // pedida pelo shell carrega `?locale=`, então a identidade instalada (`id`,
  // `start_url`, `scope`) continua a mesma e o corpo é imutável por idioma.
  if (name === 'manifest.json') { _serveManifest(req, res, url); return; }
  const [type, file, generate] = mapped;
  let entry;
  try { entry = _staticEntry(file, type, generate, generate ? name : file); } catch { res.writeHead(404); res.end(); return; }
  const immutable = name.endsWith('.woff2') || url.searchParams.get('v') === _assetToken();
  const headers = {
    ..._SECURITY_HEADERS,
    'Content-Type': type,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    ETag: entry.etag,
    Vary: 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); res.end(); return; }
  const gzip = entry.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  const body = gzip && entry.gzip ? entry.gzip : entry.body;
  res.writeHead(200, {
    ...headers,
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    'Content-Length': body.length,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// ─── ROTAS ───────────────────────────────────────────────────────────────────
// Uma entrada por rota. `auth: true` responde 401 sem sessão antes de chegar ao
// handler: rota nova não tem como esquecer o gate. As páginas (`auth: false`)
// servem o shell a qualquer um e só renovam a sessão; os dados vêm de /api/*.

const DATA_ERROR = 'Não foi possível carregar os dados. O detalhe está no log do servidor.';
const OPERATION_ERROR = 'Não foi possível concluir a operação. O detalhe está no log do servidor.';
// Teto da descrição editada em Transações: folga sobre o texto mais longo que
// os bancos mandam, sem virar campo de texto livre.
const TRANSACTION_NOTES_MAX = 500;
// Teto do nome de favorecido digitado na edição da linha: o mesmo campo livre
// do Actual, sem virar depósito de texto.
const TRANSACTION_PAYEE_MAX = 100;
// Teto de lançamentos por chamada do lote de tags: uma seleção de tela cabe,
// sem transformar a rota em importador.
const TRANSACTION_TAGS_MAX = 200;

/** @param {http.ServerResponse} res @param {number} status
 * @param {ReturnType<typeof requestLocaleContext>} context @param {string} code
 * @param {Record<string, any>} [params] */
function _transactionError(res, status, context, code, params = {}) {
  _json(res, status, { ok: false, code, ...(Object.keys(params).length ? { params } : {}),
    error: context.t('transacoes:http.' + code, params) });
}


/** Erros do "Pular agendamento": status e código por motivo de recusa.
 * @type {Record<string, [number, string]>} */
const _SCHEDULE_SKIP_ERRORS = {
  SCHEDULE_OCCURRENCE_RESOLVED: [409, 'skipAlreadyResolved'],
  SCHEDULE_NOT_FOUND: [404, 'skipNotFound'],
  SCHEDULE_COMPLETED: [409, 'skipCompleted'],
  SCHEDULE_NO_NEXT_DATE: [409, 'skipNoNextDate'],
  SCHEDULE_DATE_MISMATCH: [409, 'skipDateMismatch'],
};

/** @param {http.ServerResponse} res @param {number} status
 * @param {ReturnType<typeof requestLocaleContext>} context @param {string} code */
function _scheduleSkipError(res, status, context, code) {
  _json(res, status, { ok: false, code: code.replace(/^skip(.)/, (_, c) => c.toLowerCase()),
    error: context.t('dashboard:http.' + code) });
}

/** Erros do "Pagar": status e chave em `dashboard:http.pay.*`.
 * @type {Record<string, [number, string]>} */
const _SCHEDULE_PAY_ERRORS = {
  SCHEDULE_NOT_FOUND: [404, 'notFound'],
  SCHEDULE_COMPLETED: [409, 'completed'],
  SCHEDULE_DATE_MISMATCH: [409, 'dateMismatch'],
  SCHEDULE_NO_ACCOUNT: [409, 'noAccount'],
  SCHEDULE_ACCOUNT_CLOSED: [409, 'accountClosed'],
  SCHEDULE_ALREADY_PAID: [409, 'alreadyPaid'],
  SCHEDULE_SYNC_FAILED: [503, 'syncFailed'],
  SCHEDULE_UNCONFIRMED: [502, 'unconfirmed'],
};

/** Prévia e lançamento do "Pagar": mesma validação, trava do SDK e erros.
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res
 * @param {{id?: unknown, date?: unknown}|null} input
 * @param {(actualApi: any, id: string, date: string) => Promise<any>} run */
async function _schedulePay(req, res, input, run) {
  const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
  const fail = (/** @type {number} */ status, /** @type {string} */ code) => _json(res, status,
    { ok: false, code, error: context.t('dashboard:http.pay.' + code) });
  const { id, date } = input ?? {};
  if (typeof id !== 'string' || !id || id.length > 100
    || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    fail(400, 'invalidBody');
    return;
  }
  const releaseSdk = _acquireFrontendWrite(res, context);
  if (!releaseSdk) return;
  try {
    const { dryRun, ...result } = await run(require('../actual'), id, date);
    if (dryRun) { fail(409, 'dryRun'); return; }
    _json(res, 200, { ok: true, ...result });
  } catch (e) {
    const known = _SCHEDULE_PAY_ERRORS[/** @type {{code?: string}} */ (e).code ?? ''];
    if (!known) warn(`⚠️  schedule-pay falhou: ${errMsg(e)}`);
    fail(...(known ?? /** @type {[number, string]} */ ([500, 'failed'])));
  } finally {
    releaseSdk();
  }
}

/** Erros das ações de ocorrência (Pular/Já paga/Vincular pagamento).
 * @type {Record<string, [number, string]>} */
const _SCHEDULE_OCCURRENCE_ERRORS = {
  SCHEDULE_OCCURRENCE_RESOLVED: [409, 'occurrenceAlreadyResolved'],
  SCHEDULE_NOT_FOUND: [404, 'occurrenceNotFound'],
  SCHEDULE_COMPLETED: [409, 'occurrenceCompleted'],
  SCHEDULE_NO_NEXT_DATE: [409, 'occurrenceNoNextDate'],
  SCHEDULE_DATE_MISMATCH: [409, 'occurrenceDateMismatch'],
  SCHEDULE_TRANSACTION_INVALID: [400, 'occurrenceTransactionInvalid'],
};

/** @param {http.ServerResponse} res @param {number} status
 * @param {ReturnType<typeof requestLocaleContext>} context @param {string} code @param {Record<string,string>} [params] */
function _scheduleOccurrenceError(res, status, context, code, params = {}) {
  _json(res, status, { ok: false, code: code.replace(/^occurrence(.)/, (_, c) => c.toLowerCase()),
    ...(Object.keys(params).length ? { params } : {}),
    error: context.t('agendamentos:http.' + code, params) });
}

/** Localized presentation only; status codes and write gates remain unchanged. */
function _accountError(res, status, context, code, params = {}) {
  _json(res, status, { ok: false, code, ...(Object.keys(params).length ? { params } : {}),
    error: context.t('contas:http.' + code, params) });
}

/**
 * Enfileira um gatilho sem sobrescrever o pendente: o arquivo é um slot único,
 * e escrever por cima descartaria um pedido já aceito com 200.
 * @returns {string|null} ID aceito, ou null (e responde 409) se a fila estiver ocupada
 */
function _enqueueTrigger(res, context, type, args = {}) {
  const { readTrigger, writeTrigger } = require('./trigger.js');
  if (readTrigger()) {
    _json(res, 409, { ok: false, code: 'triggerBusy', error: context.t('config:http.triggerBusy') });
    return null;
  }
  return writeTrigger(type, args);
}

let _dividaExtratoService = null;
function _dividaExtrato() {
  _dividaExtratoService ??= require('./divida-extrato.js').createDividaExtrato();
  return _dividaExtratoService;
}

let _conditionsService = null;
function _conditions() {
  _conditionsService ??= require('./condicoes-divida.js').createConditionsService();
  return _conditionsService;
}

let _fgtsExtratoService = null;
function _fgtsExtrato() {
  _fgtsExtratoService ??= require('./fgts-extrato.js').createFgtsExtrato();
  return _fgtsExtratoService;
}

let _holeriteDepositosService = null;
function _holeriteDepositos() {
  _holeriteDepositosService ??= require('./holerite-depositos.js').createHoleriteDepositos();
  return _holeriteDepositosService;
}

let _holeriteService = null;
function _holerite() {
  _holeriteService ??= require('./holerite.js').createHolerite();
  return _holeriteService;
}

/** Resposta de `daemon/divida-extrato.js` (`group` = statement), `daemon/holerite.js` (payslip)
 * e `daemon/fgts-extrato.js` (fgts): o texto do erro sai no idioma do pedido.
 * @param {http.ServerResponse} res @param {any} context
 * @param {{status: number, code?: string, params?: Record<string, any>, body: any}} result
 * @param {'statement'|'payslip'|'deposits'|'fgts'|'conditions'} [group] */
function _statementReply(res, context, result, group = 'statement') {
  if (result.body.ok) { _json(res, result.status, result.body); return; }
  _json(res, result.status, { ...result.body, error: context.t(`contas:http.${group}.` + result.code, result.params ?? {}) });
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function _isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} body
 * @returns {body is {payslip: Record<string, unknown>, naturezas: Record<string, unknown>}} */
function _validPayslipBody(body) {
  return _isPlainObject(body) && _isPlainObject(body.payslip) && _isPlainObject(body.naturezas);
}

/** Chave de `notify.*` → gatilho do daemon que envia aquele e-mail (`POST /api/email-resend`). */
const EMAIL_RESEND_TRIGGERS = Object.freeze({
  morning:  'force-morning-email',
  daily:    'force-daily-email',
  weekly:   'force-weekly-email',
  monthly:  'force-monthly-email',
  big4:     'force-big4-email',
  spending: 'force-monthly-spending',
  budget:   'force-budget-email',
  annual:   'force-annual-review-email',
});

/** 409 do reenvio: a chave traduz no aparelho; o texto, no idioma da instalação.
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {string} code */
function _resendRefusal(req, res, code) {
  const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
  const errorKey = 'sobre:http.' + code;
  _json(res, 409, { ok: false, errorKey, error: context.t(errorKey) });
}

/** Recortes de `/api/horizonte?recorte=`; cada um tem a própria entrada de cache. */
const HORIZONTE_RECORTES = new Map(/** @type {Array<[string, typeof _buildSegurancaData | typeof _buildEvolucaoData]>} */ ([
  ['seguranca', () => _buildSegurancaData()],
  ['evolucao', () => _buildEvolucaoData()],
]));

/**
 * Rota de dados de página: sessão obrigatória, `?month=` opcional, e a mensagem
 * de erro do browser é fixa — a exceção (path, SQL) vai só para o log.
 * `cache: true` guarda a resposta até os dados mudarem (daemon/response-cache.js)
 * e responde 304 a quem já tem a mesma; a rota entra também no recálculo do fim
 * do tick (`dataChanged`). Payload com `agendaIncomplete` ou `incomplete` não é
 * guardado: o pedido seguinte recalcula. Só para rota cujo resultado depende do banco, dos
 * arquivos do CACHE_DIR e da data — nunca da hora ou de quem pede.
 * `page` nomeia a página que navega para meses futuros (a chave dela em
 * `maxByPage`): o recálculo inclui o mês seguinte enquanto ela chegar lá.
 * @template {(...args: never[]) => object} Build
 * @param {Build} build
 * @param {{month?: boolean, error?: string, cache?: boolean, page?: string, errorKey?: string,
 *   params?: (url: URL) => unknown[], variants?: unknown[][],
 *   canonicalMonth?: (month: string) => string, timing?: boolean}} [opts]
 *   `params` acrescenta argumentos vindos da query (ex.: o recorte `recent=1` de
 *   Transações); eles entram na chave do cache. `canonicalMonth` normaliza o
 *   `?month=` ANTES da chave: duas entradas que descrevem a mesma janela (mês
 *   em andamento e anterior) compartilham a mesma resposta. `variants` lista os
 *   `params` que o recálculo do fim do tick cobre além do pedido sem parâmetro.
 *   `timing` passa um objeto de tempos ao montador e publica as etapas medidas
 *   no Server-Timing.
 * @returns {DataRoute & {readonly payload?: Awaited<ReturnType<Build>>}}
 */
function _dataRoute(build, {
  month = false, error = DATA_ERROR, cache = false, page, errorKey, params, variants = [],
  canonicalMonth, timing = false,
} = {}) {
  const invoke = /** @type {(...args: unknown[]) => ReturnType<Build>} */ (/** @type {unknown} */ (build));
  /** @param {string} pathname @param {unknown[]} rawArgs @param {{projectionMs?: number, payloadMs?: number}} [timings] */
  const cached = (pathname, rawArgs, timings) => {
    const args = canonicalMonth && rawArgs.length ? [canonicalMonth(/** @type {string} */ (rawArgs[0]))] : rawArgs;
    let partial = false;
    return _responses.get(`${pathname}?${args.join('&')}`, async () => {
      const data = /** @type {{agendaIncomplete?: boolean, incomplete?: boolean, unavailableBlocks?: unknown[]}} */ (
        await invoke(...args, ...(timing ? [timings ?? {}] : []))
      );
      // Agenda, bloco incompleto ou série auxiliar indisponível (falha
      // transitória): guardá-lo faria o "tentar de novo" da tela receber o
      // mesmo aviso até o cache vencer.
      partial = data.agendaIncomplete === true || data.incomplete === true
        || (Array.isArray(data.unavailableBlocks) && data.unavailableBlocks.length > 0);
      return JSON.stringify({ ok: true, ...data });
    }, { store: () => !partial });
  };
  const precompute = cache ? { month, page, variants, get: cached } : undefined;
  return { auth: true, cached: precompute, handler: async (req, res, url) => {
    const context = errorKey ? requestLocaleContext(config.localization, req.headers['accept-language'] || []) : null;
    try {
      /** @type {unknown[]} */
      const args = month ? [_monthParam(url.searchParams.get('month'))] : [];
      if (params) args.push(...params(url));
      const timings = timing ? {} : null;
      if (cache) {
        const entry = await cached(url.pathname, args, timings ?? undefined);
        if (timings) _setStageTimings(res, timings);
        _sendCached(req, res, entry);
      } else {
        const data = await invoke(...args, ...(timing ? [timings ?? {}] : []));
        if (timings) _setStageTimings(res, timings);
        _json(res, 200, { ok: true, ...data });
      }
    } catch (e) {
      warn(`⚠️  ${url.pathname} erro: ${errMsg(e)}`);
      _json(res, 500, context
      ? { ok: false, code: 'dataFailed', ...(errorKey ? { errorKey } : {}), error: context.t(errorKey || 'common:states.loadError') }
      : { ok: false, error });
    }
  } };
}

/**
 * Resposta guardada: 304 sem corpo se o aparelho já tem esta versão
 * (`If-None-Match`), senão o corpo com a ETag. `no-store` deixa o cache HTTP
 * do navegador de fora — quem guarda é o IndexedDB (web/lib/cache.js), que
 * manda a ETag à mão.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {{body: string, etag: string, headers?: Record<string, string>}} entry
 */
function _sendCached(req, res, entry) {
  const headers = { ...entry.headers, ETag: entry.etag, 'Cache-Control': 'no-store' };
  if (matchesEtag(req.headers['if-none-match'], entry.etag)) {
    _bodyBytes.set(res, 0);
    res.writeHead(304, { ..._SECURITY_HEADERS, ..._serverTiming(res), ...headers });
    res.end();
    return;
  }
  _jsonText(res, 200, entry.body, headers);
}

/**
 * Gate das escritas que o frontend faz no orçamento: recusa com 409 enquanto um
 * tick roda ou outro writer segura o SDK — o tick está lendo o que a escrita
 * mudaria no meio do caminho.
 * @param {http.ServerResponse} res
 * @returns {(() => void)|null} libera o SDK; `null` quando já respondeu 409
 */
function _acquireFrontendWrite(res, context) {
  const releaseSdk = require('./daemon.js')._tickInProgress() ? null : tryAcquireSdk();
  if (!releaseSdk) {
    if (context) _transactionError(res, 409, context, 'syncBusy');
    else _json(res, 409, { ok: false, error: 'sync em andamento, tente novamente em instantes' });
  }
  return releaseSdk;
}

/** @param {http.ServerResponse} res @param {any} error */
function _installmentEditError(res, error) {
  if (!['INSTALLMENT_LINK', 'INSTALLMENT_INPUT'].includes(error?.code)) return false;
  _json(res, error.code === 'INSTALLMENT_LINK' ? 409 : 400, { ok: false, error: error.message });
  return true;
}

/**
 * Página do app: o shell é público (o PWA precisa dele offline) e o acesso só
 * renova a sessão; os dados vêm de /api/*, que exige auth.
 * @param {string} key
 * @returns {{auth: boolean, handler: RouteHandler}}
 */
function _pageRoute(key) {
  return { auth: false, handler: (req, res) => { _authed(req, res); _page(res, key, req); } };
}

/**
 * O `llm` do formulário sobre o que está gravado, com os segredos mantidos. É o
 * mesmo rascunho usado pelo teste de conexão e pela lista de modelos: nada é
 * persistido e a chave só existe no processo do daemon.
 * @param {any} body
 * @returns {any}
 */
function _llmDraftFrom(body) {
  const saved = require('../lib/parameters.js').loadParameters().data?.llm || {};
  const draft = body?.llm && typeof body.llm === 'object' ? body.llm : {};
  const { mergeSecrets } = require('../config/config-editor.js');
  const { mergeLlmDraft } = require('../integrations/llm/providers.js');
  const out = mergeSecrets({ llm: mergeLlmDraft(saved, draft) }, { llm: saved }).llm;
  // A chave salva pertence ao destino salvo: se o rascunho aponta a baseUrl para
  // outro lugar sem digitar chave, o provedor fica sem chave (resposta "sem chave").
  const { KEEP } = require('../config/config-editor.js');
  const { defaultFor } = require('../config/config-schema.js');
  const semBarra = (/** @type {any} */ v) => String(v || '').trim().replace(/\/+$/, '');
  for (const id of ['anthropic', 'openai', 'deepseek', 'custom']) {
    const d = draft[id];
    if (!d || typeof d !== 'object' || d.baseUrl === undefined || !out[id]) continue;
    const salvaUrl = semBarra(saved[id]?.baseUrl) || (id === 'openai' ? semBarra(defaultFor('llm.openai.baseUrl')) : '');
    const explicita = typeof d.apiKey === 'string' && d.apiKey !== '' && d.apiKey !== KEEP;
    if (!explicita && semBarra(d.baseUrl) !== salvaUrl) delete out[id].apiKey;
  }
  return out;
}

/**
 * URL do rascunho fora da política de transporte do schema. O save já recusa
 * `http://` público, mas estes endpoints fazem a chamada externa ANTES de
 * persistir: sem a mesma checagem, a chave digitada sairia em claro. Só os
 * provedores que o pedido vai de fato usar entram na conta: um provedor escondido
 * no formulário não pode bloquear o seletor do que foi escolhido.
 * @param {any} llm @param {string[]} providers @param {any} context
 * @returns {{path: string, error: string}|null}
 */
function _llmTransportIssue(llm, providers, context) {
  const { allVars, getPath, validateValue } = require('../config/config-schema.js');
  const usados = new Set(providers);
  for (const spec of allVars()) {
    if (spec.path !== 'llm.openai.baseUrl' && spec.path !== 'llm.custom.baseUrl') continue;
    if (!usados.has(spec.path.split('.')[1])) continue;
    // `llm` já é o nó `llm` do parameters.json: o path do schema traz o prefixo.
    const error = validateValue(spec, getPath(llm, spec.path.replace(/^llm\./, '')), context);
    if (error) return { path: spec.path, error };
  }
  return null;
}

/**
 * Alvos do teste de conexão: o principal e, quando escolhida, a reserva — cada
 * um com a própria chave, URL, modelo e tempo limite.
 * @param {any} llm @param {string} provider
 * @returns {Array<{role: 'primary'|'backup', provider: string, cfg: any}>}
 */
function _llmProbeTargets(llm, provider) {
  const { LLM_PROVIDERS, resolveLlmProvider } = require('../config/config-schema.js');
  /** @type {Array<{role: 'primary'|'backup', provider: string}>} */
  const alvos = [{ role: 'primary', provider }];
  const reserva = String(llm?.backupProvider || '');
  if (reserva && reserva !== provider && LLM_PROVIDERS.includes(reserva)) {
    alvos.push({ role: 'backup', provider: reserva });
  }
  return alvos.map(alvo => ({ ...alvo, cfg: resolveLlmProvider(llm, alvo.provider) }));
}

/**
 * Uma prova com o motivo já traduzido. A chave fica no processo do daemon: o
 * resultado traz só provedor, modelo, motivo e latência.
 * @param {any} result @param {'primary'|'backup'} role @param {any} cfg @param {any} context
 */
function _llmProbeResult(result, role, cfg, context) {
  const { PROVIDER_NAME } = require('../integrations/llm/models.js');
  const nome = cfg.displayName || PROVIDER_NAME[result.provider] || result.provider;
  const params = {
    provider: nome, model: result.model, latencyMs: result.latencyMs,
    status: result.status, ...result.params,
  };
  const chave = result.ok ? 'config:llmProbe.ok' : `config:llmProbe.${result.code}`;
  const mensagem = context.t(chave, params);
  return { ...result, role, providerName: nome, error: mensagem, message: mensagem };
}

/**
 * Rota da API da captura usada pela Configuração. Sessão obrigatória, como
 * qualquer `/api/*`; o token do aparelho nunca passa por aqui.
 * @param {'config'|'criar-token'|'revogar-token'|'mapear-cartao'|'lancar-pendente'} acao
 * @returns {DataRoute}
 */
function _capturaConfigRoute(acao) {
  return { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    await handleCapturaConfig(acao, req, res, { readJsonStrict: _readJsonStrict, context, warn });
  } };
}

/**
 * As três consultas são independentes: uma tabela ausente pode deixar só um
 * painel vazio. A página também precisa abrir com o orçamento ilegível.
 * @param {ReturnType<typeof import('../actual/financial-profile-store.js').financialProfileStore.read>} profileDocument
 */
function _readConfigBudget(profileDocument) {
  const { withDb } = require('../actual/db.js');
  const { buildAccountInventory, pendingAccounts, suggestedPapel } = require('../actual/account-inventory.js');
  const { resolveCategories } = require('../actual/categories.js');
  const { detectNextSteps } = require('../actual/proximos-passos.js');
  const { loadPreferences } = require('../lib/utils.js');
  const empty = { pendingAccounts: [], categoryIssues: [], nextSteps: null };
  try {
    return withDb(db => {
      const result = { ...empty };
      try {
        result.pendingAccounts = pendingAccounts(buildAccountInventory(db, config.actualBudget.contas, profileDocument))
          .map(a => ({ id: a.id, name: a.name, pluggySugerido: a.pluggyLinked, papelSugerido: suggestedPapel(a.kind), kind: a.kind }));
      } catch { /* fila vazia */ }
      try {
        result.categoryIssues = resolveCategories(db, config.actualBudget).missing;
      } catch { /* avisos vazios */ }
      try {
        const items = detectNextSteps(db, config.actualBudget);
        result.nextSteps = { items, dismissed: loadPreferences().dismissedNextSteps, actualUrl: _actualBudgetUrl() };
      } catch { /* seção indisponível */ }
      return result;
    });
  } catch {
    return empty;
  }
}

/**
 * Gravação da configuração, comum ao editor completo e ao assistente.
 * Mesmo gate de apply-categorization: um tick em andamento está lendo a config
 * que este PUT reescreveria no meio do caminho.
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res
 * @param {(body: any, context: ReturnType<typeof requestLocaleContext>) =>
 *   {ok: boolean, conflict?: boolean, errors: any[], restartNeeded: string[]}} apply
 */
async function _saveConfig(req, res, apply) {
  const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
  try {
    const lido = await _readJsonUnlessTick(req, () => {
      _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('config:http.syncBusy') });
    });
    if (lido.busy) return;
    const initialSetup = config.setupNeeded;
    const resultado = apply(lido.body, context);
    if (resultado.conflict) {
      _json(res, 409, { ok: false, code: 'conflict', error: context.t('setup:save.conflict') });
      return;
    }
    if (!resultado.ok) { _json(res, 400, resultado); return; }
    log(`⚙️  Configuração salva via frontend${resultado.restartNeeded.length ? ' (exige restart)' : ''}`);
    if (initialSetup && !config.setupNeeded) _prepareFirstBudget();
    _json(res, 200, { ...resultado, locale: config.localization.locale });
  } catch (e) {
    warn(`⚠️  ${req.method} ${req.url} erro: ${errMsg(e)}`);
    _json(res, 500, { ok: false, code: 'operationFailed', error: context.t('config:http.operationFailed') });
  }
}

const _PLUGGY_CONNECT_CODES = new Set([
  'pluggyNotConfigured', 'pluggyUnavailable', 'unknownItem', 'invalidItemBody', 'itemNotFound',
  'budgetUnavailable', 'invalidLinks', 'linkConflict', 'invalidAlias',
]);

/**
 * Erro das rotas de conexão Pluggy: código estável e mensagem traduzida; o detalhe
 * (que pode citar a Pluggy) fica só no log, já sem segredo.
 * @param {http.ServerResponse} res
 * @param {ReturnType<typeof requestLocaleContext>} context
 * @param {http.IncomingMessage} req
 * @param {any} e
 */
function _pluggyConnectError(res, context, req, e) {
  const conhecido = typeof e?.code === 'string' && e.httpStatus && _PLUGGY_CONNECT_CODES.has(e.code);
  const code = conhecido ? e.code : 'operationFailed';
  const status = conhecido ? e.httpStatus : 500;
  warn(`⚠️  ${req.method} ${req.url}: ${code}${e?.cause ? ` (${redigirSegredos(errMsg(e.cause))})` : ''}`);
  const conflicts = conhecido && Array.isArray(e.conflicts) ? { conflicts: e.conflicts } : {};
  _json(res, status, { ok: false, code, ...conflicts, error: context.t(code === 'operationFailed' ? 'config:http.operationFailed' : `config:http.pluggy.${code}`) });
}

/**
 * Pede ao supervisor para religar o daemon (exit 75) devolvendo o `daemon.lock`
 * antes de sair. No container o processo é sempre o mesmo PID; sem liberar, o
 * lock da encarnação anterior pareceria vivo e o próximo daemon sairia com
 * STATUS:LOCKED em laço antes de subir.
 * @param {{releaseLock?: () => void, exit?: (code: number) => void, delayMs?: number}} [opts]
 */
function _exitForRestart({ releaseLock = releaseDaemonLock, exit = process.exit, delayMs = 150 } = {}) {
  setTimeout(() => {
    releaseLock();
    exit(75);
  }, delayMs);
}

/**
 * Acesso rápido do modo demonstração, injetado só no `/login` do demo: a senha
 * fixa fica à vista e o botão a leva ao campo sem enviar o formulário. Fora do
 * demo o servidor remove o marcador `<!--DEMO_ACCESS-->` sem deixar resíduo.
 * @param {ReturnType<typeof requestLocaleContext>} context
 * @returns {string}
 */
function _demoAccessBlock(context) {
  const senha = escapeHtml(DEMO_PASSWORD);
  return '<div class="demo-access">'
    + '<p class="demo-access-title">' + escapeHtml(context.t('demo:loginTitle')) + '</p>'
    + '<p class="demo-access-hint">' + escapeHtml(context.t('demo:loginHint')) + '</p>'
    + '<div class="demo-access-key">'
    + '<code class="demo-access-password">' + senha + '</code>'
    + '<button type="button" class="btn demo-access-fill" id="demo-fill" data-password="' + senha + '">'
    + escapeHtml(context.t('demo:loginFill')) + '</button>'
    + '</div></div>';
}

/**
 * @typedef {(req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<void>|void} RouteHandler
 * @typedef {{month: boolean, page?: string,
 *   variants: unknown[][], get: (pathname: string, args: unknown[]) => Promise<unknown>}} CachedRoute
 * @typedef {{auth: boolean, handler: RouteHandler, cached?: CachedRoute}} DataRoute
 */
/** Auditoria da importação manual; falha de registro nunca muda o resultado da atualização.
 * @param {any[]} newTransactions */
function _recordManualImport(newTransactions) {
  try {
    require('../orchestration/pipeline.js')._registrarImportacaoManual(newTransactions, 'manual');
  } catch (e) {
    warn(`⚠️  Auditoria da importação manual não registrada: ${errMsg(e)}`);
  }
}

/** Executa a atualização do orçamento sob o gate do SDK e responde `res`.
 * @param {any} res */
async function _runBudgetRefresh(res) {
  const ab = require('../actual');
  const gates = require('../lib/gates.js');
  const { refreshBudgetData } = require('./budget-refresh.js');
  try {
    const result = await refreshBudgetData({
      listPluggyAccounts: () => ab.listPluggyAccounts(),
      syncAccount: id => ab.runBankSyncForAccountId(id),
      recordImport: _recordManualImport,
      syncToServer: () => ab.syncBudget(),
      redownload: () => ab.redownloadBudget(),
    });
    if (result.downloaded) gates.markBudgetDownloadRun();
    if (result.status === 'ok' && result.imported) gates.markPluggySyncSuccess();
    if (result.status === 'partial') gates.markPluggyConnectionFailure('falha ao importar o extrato no Actual');
    if (result.status === 'syncPending') {
      gates.markPluggyConnectionFailure('gravação no servidor pendente');
      log('📥 Atualização do orçamento: gravação no servidor pendente; download não executado');
      _json(res, 502, { ok: false, code: 'syncPending' });
      return;
    }
    log('📥 Dados do orçamento atualizados via frontend HTTP');
    if (result.status === 'partial') {
      _json(res, 200, { ok: false, code: 'partial', failedAccounts: result.failedAccounts.map(a => a.name) });
      return;
    }
    _json(res, 200, { ok: true, status: 'ok' });
  } catch (e) {
    warn(`⚠️  refresh-budget falhou: ${errMsg(e)}`);
    gates.markBudgetDownloadFailure(errMsg(e));
    _json(res, 500, { ok: false, error: OPERATION_ERROR });
  }
}

async function _mergeDuplicatePayees(req, res) {
  let input;
  try { input = await _readJsonStrict(req); }
  catch { _json(res, 400, { ok: false, error: 'invalid_request' }); return; }
  const operation = () => require('../actual/payee-duplicates.js').mergeDuplicatePayees(input);
  try {
    if (input?.dryRun !== false) {
      _json(res, 200, { ok: true, ...await operation() });
      return;
    }
    const result = await _frontendWriteGate(res, operation);
    if (!result.ok) {
      _json(res, result.status, { ok: false, error: result.error });
      return;
    }
    _json(res, 200, { ok: true, ...result.value });
  } catch (error) {
    const code = error?.payeeMergeCode;
    if (code) {
      _json(res, ['invalid_request', 'preview_required'].includes(code) ? 400 : 409,
        { ok: false, error: code });
      return;
    }
    warn('⚠️  Falha ao processar a junção de favorecidos');
    _json(res, 500, { ok: false, error: 'unavailable' });
  }
}

/** @typedef {typeof ROUTES & typeof INSIGHT_ROUTES} RouteTable */
/** @satisfies {Record<string, DataRoute>} */
const ROUTES = {
  'GET /': { auth: false, handler: async (req, res) => {
    if (config.setupNeeded) {
      _redirect(res, 302, _authed(req, res) ? '/setup' : '/login');
      return;
    }
    _authed(req, res); // renova sessão se válida; shell é público, /api/* impõe auth
    _page(res, 'dashboard', req);
    return;
  } },

  'GET /login': { auth: false, handler: async (req, res) => {
    try {
      const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
      const html = localizeTemplate(fs.readFileSync(path.join(WEB_DIR, 'login.html'), 'utf8'), context)
        .replace('<!--ICON_SPRITE-->', chrome.ICON_SPRITE)
        .replace('<!--DEMO_ACCESS-->', demoEnabled() ? _demoAccessBlock(context) : '')
        .replace('<!--FIRST_ACCESS-->', config.frontend.mustChangePassword
          ? '<p>' + escapeHtml(context.t('auth:login.firstAccess')) + '</p>'
          : '')
        .replace('<!--IOS_SPLASH-->', chrome.buildSplashLinks());
      _send(res, html);
    } catch {
      res.writeHead(404); res.end('Not Found');
    }
    return;
  } },

  'POST /login': { auth: false, handler: async (req, res) => {
    const ip   = _clientIp(req);
    const form = await _readForm(req);
    const pwd  = form.get('password') || '';

    if (!_checkRateLimit(ip)) {
      _redirect(res, 302, '/login?locked=1');
      return;
    }

    const ok = await _verifyLoginPassword(pwd);
    if (!ok) {
      _redirect(res, 302, '/login?error=1');
      return;
    }

    _resetRateLimit(ip);
    const token    = createSession();
    // Login pedido pela autorização de um conector MCP: volta ao consentimento.
    const oauthReturn = config.frontend.mustChangePassword ? null : mcpHttp.oauthReturnPath(req.headers['cookie']);
    res.writeHead(302, {
      ..._SECURITY_HEADERS,
      Location: config.frontend.mustChangePassword ? '/primeira-senha' : oauthReturn || '/',
      'Set-Cookie': oauthReturn
        ? [makeSessionCookie(token, _isSecure(req)), mcpHttp.clearReturnCookie(_isSecure(req))]
        : makeSessionCookie(token, _isSecure(req)),
    });
    res.end();
    return;
  } },

  // Encerra a sessão deste aparelho e pede ao browser que apague cache e
  // armazenamento (IndexedDB com saldos, service worker). `Clear-Site-Data` só
  // vale em contexto seguro; em HTTP puro a página limpa o que pode antes.
  'POST /logout': { auth: false, handler: async (req, res) => {
    destroySession(parseSessionCookie(req.headers['cookie']));
    res.writeHead(303, {
      ..._SECURITY_HEADERS,
      Location: '/login',
      'Set-Cookie': clearSessionCookie(_isSecure(req)),
      'Clear-Site-Data': '"cache", "storage"',
    });
    res.end();
  } },

  // Aparelho perdido: derruba todas as sessões, inclusive a de quem pediu.
  // Se as inscrições push não saírem, quem pediu recebe uma sessão nova: é com
  // ela que a tela avisa e repete a revogação.
  'POST /api/sessions/revoke-all': { auth: true, handler: async (req, res) => {
    destroyAllSessions();
    mcpHttp.revokeAllMcp();
    log('🔒 Todas as sessões do frontend e os acessos MCP encerrados via frontend');
    let pushCleared = true;
    try {
      const removed = require('../integrations/webpush').clearSubscriptions();
      log(`🔒 ${removed} inscrição(ões) Web Push removida(s) na revogação`);
    } catch (e) {
      pushCleared = false;
      warn(`⚠️  revoke-all: falha ao limpar inscrições Web Push: ${errMsg(e)}`);
    }
    res.writeHead(200, {
      ..._SECURITY_HEADERS,
      'Content-Type': 'application/json',
      ...(pushCleared
        ? { 'Set-Cookie': clearSessionCookie(_isSecure(req)), 'Clear-Site-Data': '"cache", "storage"' }
        : { 'Set-Cookie': makeSessionCookie(createSession(), _isSecure(req)) }),
    });
    res.end(JSON.stringify({ ok: true, pushCleared }));
  } },

  'GET /dashboard': { auth: false, handler: async (_req, res) => {
    _redirect(res, 301, '/');
    return;
  } },

  'GET /contas': _pageRoute('contas'),

  'GET /transacoes': _pageRoute('transacoes'),

  'GET /plano': _pageRoute('plano'),

  'GET /categorias': { auth: false, handler: async (_req, res) => {
    _redirect(res, 301, '/plano');
    return;
  } },

  'GET /relatorios': _pageRoute('relatorios'),

  'GET /tags': _pageRoute('tags'),

  'GET /insights': _pageRoute('insights'),

  'GET /forecast': _pageRoute('forecast'),

  'GET /automacao': _pageRoute('automacao'),

  'GET /mercado': _pageRoute('mercado'),

  'GET /agendamentos': _pageRoute('agendamentos'),

  'GET /holerite': _pageRoute('holerite'),

  'GET /api/mercado': _dataRoute(_buildMercadoData, { cache: true, errorKey: 'mercado:http.dataFailed' }),

  'GET /api/holerite': _dataRoute(_buildHoleriteData, { errorKey: 'holerite:http.dataFailed', cache: true }),

  'GET /api/agendamentos': _dataRoute(_buildAgendamentosData, {
    errorKey: 'agendamentos:http.dataFailed', cache: true, timing: true,
  }),

  'GET /api/dashboard/preparacao': { auth: true, handler: (_req, res) => {
    _json(res, 200, { ok: true, preparing: _preparingFirstBudget });
  } },

  'GET /api/dashboard': _dataRoute(_buildDashboardData, {
    month: true, cache: true, page: 'dashboard', errorKey: 'dashboard:http.dataFailed',
  }),

  'GET /api/contas': _dataRoute(_buildContasData, { month: true, cache: true, errorKey: 'contas:http.dataFailed' }),

  // Extrato paginado da conta: a página de Contas manda só as primeiras linhas
  // e pede as seguintes aqui, na ordem do mês. Sem cache: é leitura pontual,
  // pequena (uma página) e sob demanda.
  'GET /api/contas/extrato': { auth: true, handler: async (req, res, url) => {
    const accountId = url.searchParams.get('account') || '';
    if (!accountId || accountId.length > 128) { _json(res, 400, { ok: false, error: 'pedido inválido' }); return; }
    try {
      const { fetchAccountStatementPage } = require('../actual');
      _json(res, 200, { ok: true, ...fetchAccountStatementPage(
        _monthParam(url.searchParams.get('month')), accountId,
        url.searchParams.get('cursor') || undefined, Number(url.searchParams.get('limit'))) });
    } catch (e) {
      warn(`⚠️  ${url.pathname} erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: DATA_ERROR });
    }
  } },

  'GET /api/transacoes': _dataRoute(_buildTransacoesData, {
    month: true, cache: true, page: 'transacoes', errorKey: 'transacoes:http.dataFailed',
    // O card do Dashboard pede só o recorte de "Últimas transações"; a página
    // de Transações continua recebendo o mês inteiro. A chave do cache inclui o
    // recorte para uma resposta não servir a outra.
    params: url => url.searchParams.get('recent') === '1' ? [true] : [],
  }),

  'GET /api/plano': _dataRoute(_buildPlanoData, {
    month: true, cache: true, page: 'plano', errorKey: 'plano:http.dataFailed',
  }),

  'GET /api/mes': _dataRoute(_buildMesData, {
    month: true, cache: true, page: 'dashboard', errorKey: 'mes:http.dataFailed',
  }),

  'GET /api/month-range': _dataRoute(_buildMonthRangeData, { cache: true }),

  'GET /api/alertas': _dataRoute(_buildAlertasData, { cache: true, errorKey: 'dashboard:http.alertsFailed' }),

  // Histórico do sino: leitura e escrita dentro da mesma sessão das demais
  // rotas de dados. Sem cache de resposta — o estado de leitura muda por
  // aparelho e o pedido é pequeno e sob demanda.
  'GET /api/notificacoes': { auth: true, handler: async (_req, res, url) => {
    try {
      const raw = Number(url.searchParams.get('limit'));
      const limit = Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;
      const cursor = url.searchParams.get('cursor') || null;
      _json(res, 200, { ok: true, ...notificationHistory.list({ limit, cursor }) });
    } catch (e) {
      warn(`⚠️  /api/notificacoes erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
  } },

  'POST /api/notificacoes/ler': { auth: true, handler: async (req, res) => {
    const body = await _readJson(req);
    try {
      if (body?.all === true) {
        _json(res, 200, { ok: true, ...notificationHistory.markAllRead() });
        return;
      }
      if (!Array.isArray(body?.ids)) {
        _json(res, 400, { ok: false, error: 'pedido inválido' });
        return;
      }
      const ids = body.ids.filter((/** @type {unknown} */ id) => typeof id === 'string').slice(0, 100);
      _json(res, 200, { ok: true, ...notificationHistory.markRead(ids) });
    } catch (e) {
      warn(`⚠️  /api/notificacoes/ler erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
  } },

  // Avisos rotineiros da interface (confirmação, erro ao salvar/carregar,
  // importação e diagnóstico exibido). O cliente manda só tom e texto; o
  // servidor higieniza, limita o lote e nunca aceita link ou detalhe bruto.
  'POST /api/notificacoes/ui': { auth: true, handler: async (req, res) => {
    const body = await _readJson(req);
    if (!Array.isArray(body?.events)) {
      _json(res, 400, { ok: false, error: 'pedido inválido' });
      return;
    }
    try {
      const events = body.events.slice(0, 20)
        .filter((/** @type {any} */ event) => event && typeof event === 'object')
        .map((/** @type {any} */ event) => ({ tone: event.tone, text: event.text }));
      _json(res, 200, { ok: true, ...notificationHistory.recordLocal(events) });
    } catch (e) {
      warn(`⚠️  /api/notificacoes/ui erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
  } },

  // `?recorte=seguranca` é o mesmo recorte leve exposto em /api/seguranca;
  // `?recorte=evolucao`, o histórico da página Plano. Sem o parâmetro o
  // contrato completo do Horizonte segue intacto.
  'GET /api/horizonte': _dataRoute(
    (/** @type {string} */ recorte) => (HORIZONTE_RECORTES.get(recorte) ?? _buildHorizonteData)(),
    {
      cache: true, errorKey: 'dashboard:http.horizonFailed', variants: [['evolucao']],
      params: url => {
        const recorte = url.searchParams.get('recorte') ?? '';
        return HORIZONTE_RECORTES.has(recorte) ? [recorte] : [];
      },
    }),

  // Recorte do Dashboard: só reserva e mês à frente, com cache próprio e a
  // mesma invalidação do Horizonte completo (que segue para o Plano e demais
  // consumidores).
  'GET /api/seguranca': _dataRoute(_buildSegurancaData, {
    cache: true, errorKey: 'dashboard:http.horizonFailed',
  }),

  'GET /api/relatorios/historico': _dataRoute(_buildHistoricoData, {
    month: true, cache: true, canonicalMonth: _canonicalHistoricoMonth,
    errorKey: 'relatorios:http.historyFailed',
  }),

  'GET /api/forecast': _dataRoute(_buildForecastData, { cache: true, errorKey: 'forecast:http.forecastFailed' }),

  'GET /api/forecast/ano': _dataRoute(_buildForecastAnoData, {
    cache: true, errorKey: 'forecast:http.forecastFailed',
  }),

  'GET /configuracao': _pageRoute('configuracao'),

  'GET /setup': { auth: false, handler: async (req, res) => {
    if (!_authed(req, res)) {
      _redirect(res, 302, '/login');
      return;
    }
    // /setup continua acessível com a instalação já válida: é por aqui que o
    // pós-primeira-senha chega e que o wizard recarrega depois de salvar com
    // outro idioma. O próprio wizard mostra o estado concluído (`_done`).
    _page(res, 'setup', req);
    return;
  } },

  'GET /sobre': _pageRoute('sobre'),

  // 5ª aba da barra inferior (avaliação mobile de 03/10/2026).
  'GET /mais': _pageRoute('mais'),

  'GET /sw.js': { auth: false, handler: async (_req, res) => {
    try {
      const sw = fs.readFileSync(path.join(WEB_DIR, 'sw.js'), 'utf8')
        .replace('__VERSION__', _assetToken());
      const swBuf = Buffer.from(sw, 'utf8');
      res.writeHead(200, { ..._SECURITY_HEADERS, 'Content-Type': 'application/javascript', 'Content-Length': swBuf.length, 'Cache-Control': 'no-cache' });
      res.end(swBuf);
    } catch { res.writeHead(404); res.end(); }
    return;
  } },

  // Download do Atalho pronto da captura: arquivo assinado e sem token, para o
  // iPhone instalar sem montar nada à mão. Auth é dispensada de propósito — o
  // arquivo só contém as Perguntas de Importação (URL e token), nunca segredo.
  'GET /atalhos/actualplus-captura.shortcut': { auth: false, handler: _serveAtalhoCaptura },

  // Único endpoint sem auth — mantenha-o mínimo. `version` está aqui para o
  // passo de verificação do deploy poder confirmar o que subiu num comando
  // só; não é dado sensível (o mesmo número já vai no HTML de toda página,
  // como `__APP_VERSION__`). Nada além disso entra: até 27/07/2026 este
  // endpoint devolvia estado e `abServerUrl` a quem alcançasse a porta.
  //
  // `ok` significa "consigo ler o banco do orçamento", não "o processo está de
  // pé": em 07/08/2026 o Node do servidor subiu de major, o binário nativo do
  // better-sqlite3 ficou na ABI antiga e as 15 contas ficaram ilegíveis por
  // ~40min — com bank sync morto — enquanto esta rota respondia `ok:true` e a
  // verificação de deploy dava OK. 503 no lugar de 200-com-flag para o
  // `curl -sf` do deploy quebrar sozinho, sem depender de grep.
  // O erro em si não vai no corpo: a mensagem da falha de ABI carrega o path
  // absoluto do node_modules, e esta rota não tem auth.
  //
  // Captura pelo iPhone (daemon/captura-http.js): única rota /api/* fora de
  // /api/health que NÃO usa sessão. A credencial é o Bearer do aparelho.
  // Cookie de sessão aqui não vale nada — o handler nunca o lê —, e nenhuma
  // outra rota /api/* muda por isto.
  'POST /api/captura': { auth: false, handler: (req, res, url) => handleCapturaRequest(req, res, url, {
    json: _json, readJsonStrict: _readJsonStrict, warn,
  }) },
  'GET /api/captura/config': _capturaConfigRoute('config'),
  'POST /api/captura/tokens': _capturaConfigRoute('criar-token'),
  'POST /api/captura/tokens/revoke': _capturaConfigRoute('revogar-token'),
  'POST /api/captura/cartoes': _capturaConfigRoute('mapear-cartao'),
  'POST /api/captura/pendentes/lancar': _capturaConfigRoute('lancar-pendente'),

  // Telemetria do app (daemon/telemetry.js): o aparelho manda lotes só de
  // números; tudo fora da allowlist é 400, nada dele é ecoado.
  'POST /api/telemetry': { auth: true, handler: async (req, res) => {
    let body;
    try {
      body = await _readJsonStrict(req);
    } catch (e) {
      const grande = /too large/.test(errMsg(e));
      _json(res, grande ? 413 : 400, { ok: false, error: 'lote de telemetria inválido' });
      return;
    }
    try {
      _telemetry.ingest(body);
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      _json(res, 400, { ok: false, error: 'lote de telemetria inválido' });
      return;
    }
    _json(res, 200, { ok: true });
  } },

  'GET /api/telemetry': { auth: true, handler: async (_req, res) => {
    _json(res, 200, { ok: true, retentionDays: telemetry.RETENTION_DAYS, ..._telemetry.summary() });
  } },

  // Sonda de alcance da tela de login: sem SQLite nem orçamento.
  'GET /api/ping': { auth: false, handler: async (_req, res) => {
    _json(res, 200, { ok: true });
    return;
  } },

  'GET /api/health': { auth: false, handler: async (_req, res) => {
    let db = false;
    try { db = require('../actual').probeDb(); } catch (e) { warn(`⚠️  /api/health probe: ${errMsg(e)}`); }
    const demo = require('../lib/demo.js').enabled();
    // Instalação nova ainda não tem orçamento: o HEALTHCHECK do Dockerfile exige
    // 200 e marcaria o container como quebrado durante a configuração inicial.
    if (!db && config.setupNeeded) {
      _json(res, 200, { ok: true, setupNeeded: true, db: false, ...(demo ? { demo: true } : {}) });
      return;
    }
    const budgetHealth = _budgetHealth(db);
    const sdk = require('../actual/version.js').containerSdkMismatch();
    const ok = db && !sdk;
    _json(res, ok ? 200 : 503, {
      ok, version: appVersion(), db, ...(demo ? { demo: true } : {}), ...budgetHealth,
      ...(sdk ? { error: 'sdk_version_mismatch', sdk } : {}),
    });
    return;
  } },

  // Divergências abertas dos agendamentos (o Actual avançou sem pagamento
  // registrado para uma ocorrência). Autenticado: a lista traz nomes.
  'GET /api/schedule-divergences': { auth: true, handler: async (_req, res) => {
    try {
      _json(res, 200, { ok: true, divergences: require('../actual').fetchOpenScheduleDivergences() });
    } catch (e) {
      warn(`⚠️  schedule-divergences falhou: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: 'scheduleDivergencesFailed' });
    }
  } },

  'GET /api/logs': { auth: true, handler: async (req, res, url) => {
    // Registros operacionais são por requisição: nem o service worker nem o cache HTTP guardam.
    res.setHeader('Cache-Control', 'no-store');
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const parsed = parseLogsQuery(url);
    if (!parsed.ok) { _json(res, 400, parsed); return; }
    try {
      const { secretValues } = require('../config/config-editor.js');
      const resultado = await journal.readJournal(
        { unit: journal.journalUnit(), ...parsed.value, query: parsed.value.q },
        { secrets: secretValues() },
      );
      const reasonKeys = {
        'O daemon não roda sob o systemd.': 'noSystemd',
        'journalctl não encontrado neste servidor.': 'noJournalctl',
      };
      const key = resultado.available === false ? reasonKeys[resultado.reason] : null;
      _json(res, 200, { ok: true, ...resultado,
        ...(key ? {
          reasonCode: key,
          reasonKey: 'sobre:logs.reason.' + key,
          reason: context.t('sobre:logs.reason.' + key),
        } : {}) });
    } catch (e) {
      warn(`⚠️  /api/logs erro: ${errMsg(e)}`);
      _json(res, 502, { ok: false, code: 'logsReadFailed',
        errorKey: 'sobre:logs.serverReadFailed',
        error: context.t('sobre:logs.serverReadFailed') });
    }
  } },

  'GET /api/bootstrap': { auth: true, handler: async (_req, res) => {
    _json(res, 200, _bootstrapData());
  } },

  'GET /api/diagnostics': { auth: true, handler: async (_req, res, url) => {
    const state = loadState();
    if (url.searchParams.get('view') === 'sync') {
      _json(res, 200, _syncStatus(state));
      return;
    }
    const budgetObservability = publicBudgetObservability();
    _json(res, 200, {
      ok:                     true,
      uptime:                 Math.round(process.uptime()),
      nextWake:               _nextWake,
      host:                   os.hostname(),
      actualProbe:            _actualProbe,
      ..._bootstrapData(),
      update:                 require('../lib/update-check.js').updateStatus(),
      abServerUrl:            config.actualBudget.serverURL,
      budgetName:             config.actualBudget.budgetName || null,
      abApiVersion:           state.sdkCompat?.apiVersion    ?? null,
      abServerVersion:        state.sdkCompat?.serverVersion ?? null,
      sdkCompat:              state.sdkCompat ? !state.sdkCompat.mismatch : null,
      syncWindows:            config.daemon.syncWindows,
      lightSyncWindows:       config.daemon.lightSyncWindows,
      ..._syncStatus(state),
      lastActualSync:         state.lastActualSync          ?? null,
      lastOpenFinanceExtract: state.lastOpenFinanceExtract  ?? null,
      llmFailureCount:        state.llmFailureCount         ?? 0,
      llmNextRetry:           state.llmNextRetry            ?? null,
      lastMorningBriefing:    state.lastMorningBriefing     ?? null,
      lastDailyEmail:         state.lastDailyEmail          ?? null,
      lastWeeklyEmail:        state.lastWeeklyEmail         ?? null,
      lastMonthlyEmail:       state.lastMonthlyEmail        ?? null,
      lastBig4Email:          state.lastBig4Email           ?? null,
      lastMonthlySpending:    state.lastMonthlySpendingReport ?? null,
      lastBudgetForecastEmail: state.lastBudgetForecastEmail ?? null,
      lastAnnualReviewEmail:  state.lastAnnualReviewEmail   ?? null,
      budgetMode:             budgetObservability.mode,
      budgetSnapshot:         budgetObservability.snapshot,
      budgetCounters:         budgetObservability.counters,
    });
    return;
  } },

  // Sai com 75, NÃO com 0. `scripts/actualplus.service` tem
  // `Restart=on-failure`: sair 0 encerraria o daemon de vez em vez de
  // religá-lo — a mesma armadilha que o auto-reparo do SDK documenta. A rota
  // existia desde antes do frontend e nunca tinha sido exercida, então o
  // engano nunca apareceu; a página /configuracao a usa quando um campo
  // marcado como `requiresRestart` muda.
  'POST /api/restart': { auth: true, handler: async (_req, res) => {
    _json(res, 200, { ok: true });
    out('STATUS:RESTARTING');
    // O `RestartSec=60` do unit significa ~1min de indisponibilidade, e é
    // por isso que o reload in place é o caminho normal e isto, a exceção.
    _exitForRestart();
    return;
  } },

  // ── CONFIGURAÇÃO ─────────────────────────────────────────────────────────
  // Toda a configuração do Actual+ se edita por aqui. A regra que o
  // roteamento não pode perder está em config/config-editor.js: segredo nunca
  // volta ao browser, e o formulário devolve a sentinela `keepSentinel` para
  // os campos de segredo que o usuário não tocou.
  'GET /api/config': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const localization = { ...config.localization, locale: context.locale };
    try {
      const editor = require('../config/config-editor.js').readForEditor(context);
      const { financialProfileStore } = require('../actual/financial-profile-store.js');
      const { resolveFinancialProfiles, publicFinancialProfile } = require('../actual/financial-profile.js');
      const profileDocument = financialProfileStore.read();
      const profiles = resolveFinancialProfiles({
        document: profileDocument,
        configuredAccounts: config.actualBudget.contas,
        ledgerBalances: {},
        now: new Date(),
      });
      const financialProfiles = Object.fromEntries(
        [...profiles].map(([id, profile]) => [id, publicFinancialProfile(profile)]),
      );
      const { pendingAccounts, categoryIssues, nextSteps } = _readConfigBudget(profileDocument);
      const consentHealth = _liveConsentStatuses();
      const pluggyConexoes = require('../pluggy/conectar.js').listarConexoes(consentHealth);
      const pluggySecret = _pluggySecretForEditor();
      const { identityStore } = require('../actual/identity-store.js');
      const { buildIdentityCandidatesView } = require('../actual/identity.js');
      const identityCandidates = buildIdentityCandidatesView(identityStore.read());
      const { loadPreferences } = require('../lib/utils.js');
      _json(res, 200, { ok: true, ...editor, localization, financialProfiles, pendingAccounts, consentHealth, pluggyConexoes, pluggySecret, identityCandidates, categoryIssues, nextSteps, sarcasmo: loadPreferences().sarcasmo, avisarVersaoNova: loadPreferences().avisarVersaoNova });
    } catch (e) {
      warn(`⚠️  /api/config erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, code: 'operationFailed', error: context.t('config:http.operationFailed') });
    }
    return;
  } },

  // Contas, categorias e grupos do orçamento, para o formulário oferecer
  // escolha em vez de campo livre. Falha aqui NÃO é erro: sem o orçamento
  // baixado (primeira execução, servidor fora do ar) a página precisa abrir
  // assim mesmo — é ela quem conserta a conexão.
  'GET /api/config/sources': { auth: true, handler: async (_req, res) => {
    try {
      const { fetchBudgetCatalog } = require('../actual/accounts.js');
      _json(res, 200, { ok: true, available: true, ...(await fetchBudgetCatalog()) });
    } catch (e) {
      _json(res, 200, {
        ok: true, available: false, accounts: [], categories: [], groups: [],
        error: redigirSegredos(errMsg(e)),
      });
    }
    return;
  } },

  // Modelos de LLM da conta, para o seletor da Configuração. Mesma regra de
  // /api/config/sources: sem chave salva ou com a API fora, `available: false`
  // com o motivo, nunca erro — a página abre assim mesmo.
  'GET /api/config/llm-models': { auth: true, handler: async (req, res, url) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const provider = url.searchParams.get('provider');
    const { LLM_PROVIDERS } = require('../config/config-schema.js');
    if (!/** @type {(string|null)[]} */ (LLM_PROVIDERS).includes(provider)) {
      _json(res, 400, { ok: false, code: 'invalidProvider', error: context.t('config:http.invalidProvider') });
      return;
    }
    const { listModels } = require('../integrations/llm/models.js');
    _json(res, 200, { ok: true, provider, ...(await listModels(/** @type {any} */ (provider), { context })) });
    return;
  } },

  // A mesma lista, mas com a chave/URL AINDA NÃO SALVAS do formulário: sem isto o
  // DeepSeek (e qualquer provedor sem modelo padrão) não teria como preencher o
  // seletor antes do primeiro save. Nada é persistido e a chave não volta.
  'POST /api/config/llm-models': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const provider = String(body?.provider || '');
    const { LLM_PROVIDERS } = require('../config/config-schema.js');
    if (!LLM_PROVIDERS.includes(provider)) {
      _json(res, 400, { ok: false, code: 'invalidProvider', error: context.t('config:http.invalidProvider') });
      return;
    }
    const { listModels } = require('../integrations/llm/models.js');
    const llm = _llmDraftFrom(body);
    const urlIssue = _llmTransportIssue(llm, [provider], context);
    if (urlIssue) {
      _json(res, 400, { ok: false, code: 'invalidUrl', path: urlIssue.path, error: urlIssue.error });
      return;
    }
    _json(res, 200, { ok: true, provider,
      ...(await listModels(/** @type {any} */ (provider), { context, llm })) });
    return;
  } },

  // Teste de conexão do provedor de LLM com os valores do formulário, inclusive
  // os ainda não salvos. Não persiste nada e nunca devolve a chave: o resultado
  // traz só o motivo e a latência.
  'POST /api/config/llm-test': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const provider = String(body?.provider || '');
    const { LLM_PROVIDERS } = require('../config/config-schema.js');
    if (!LLM_PROVIDERS.includes(provider)) {
      _json(res, 400, { ok: false, code: 'invalidProvider', error: context.t('config:http.invalidProvider') });
      return;
    }
    const llm = _llmDraftFrom(body);
    const targets = _llmProbeTargets(llm, provider);
    const urlIssue = _llmTransportIssue(llm, targets.map(t => t.provider), context);
    if (urlIssue) {
      _json(res, 400, { ok: false, code: 'invalidUrl', path: urlIssue.path, error: urlIssue.error });
      return;
    }
    const results = (await require('../integrations/llm/probe.js').testConnections(targets))
      .map((r, i) => _llmProbeResult(r, targets[i].role, targets[i].cfg, context));
    _json(res, 200, { ...results[0], ok: results.every(r => r.ok), results });
    return;
  } },

  'POST /api/setup/test-connection': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    // Só existe no first-run: com a config já válida, a conexão a testar é a
    // da página /configuracao — e o daemon pode estar com o SDK aberto.
    if (!config.setupNeeded) {
      _json(res, 400, { ok: false, code: 'alreadyConfigured', error: context.t('setup:probe.configured') });
      return;
    }
    if (require('./daemon.js')._tickInProgress()) {
      _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('setup:probe.syncBusy') });
      return;
    }
    try {
      const body = await _readJson(req);
      const serverUrl = String(body?.serverUrl ?? '').trim();
      // Campo em branco reaproveita o salvo, mas só para o MESMO servidor. Digitar
      // só a senha testa a senha: a chave salva não a sobrepõe.
      const sameServer = serverUrl === config.actualBudget.serverURL;
      const typedPassword = String(body?.password || '');
      const typedApiKey = String(body?.apiKey || '').trim();
      const { reusesSavedApiKey } = require('../web/setup-model.js');
      const apiKey = typedApiKey
        || (reusesSavedApiKey({ password: typedPassword }, sameServer) ? config.actualBudget.apiKey : '');
      const password = typedPassword || (sameServer && !typedApiKey ? config.actualBudget.password : '');
      const resultado = await require('./setup.js').probeConnection({
        serverUrl,
        password,
        apiKey,
        budgetId:   String(body?.budgetId ?? '').trim(),
        budgetName: String(body?.budgetName ?? '').trim(),
      }, undefined, context);
      _json(res, 200, resultado);
    } catch (e) {
      warn(`⚠️  test-connection falhou: ${errMsg(e)}`);
      // O wizard mostra o motivo (senha errada, host fora do ar): é a única
      // forma de quem instala consertar a conexão sem ler o log.
      _json(res, 500, { ok: false, code: 'providerError', error: context.t('setup:probe.providerError', { detail: errMsg(e) }) });
    }
    return;
  } },

  // Conexões Pluggy do Actual+ (widget Pluggy Connect, lista própria, vínculo de contas). O token
  // sai uma vez, sem log e sem cache; nada aqui escreve no servidor do Actual.
  'POST /api/pluggy/connect-token': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    try {
      const body = await _readJson(req);
      const accessToken = await require('../pluggy/conectar.js').emitirConnectToken(body ?? {});
      _jsonText(res, 200, JSON.stringify({ ok: true, accessToken }), { 'Cache-Control': 'no-store' });
    } catch (e) { _pluggyConnectError(res, context, req, e); }
  } },

  'POST /api/pluggy/itens': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    try {
      const lido = await _readJsonUnlessTick(req, () => _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('config:http.syncBusy') }));
      if (lido.busy) return;
      const body = lido.body ?? {};
      const chaves = Object.keys(body);
      const valido = chaves.length === 1 && chaves[0] === 'itemId';
      const resultado = await require('../pluggy/conectar.js').registrarItem(valido ? body.itemId : null, context);
      log(`🔗 Item Pluggy ${resultado.added ? 'conectado' : 'já conectado'} via frontend`);
      _json(res, 200, { ok: true, ...resultado });
    } catch (e) { _pluggyConnectError(res, context, req, e); }
  } },

  'POST /api/pluggy/itens/remover': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    try {
      const lido = await _readJsonUnlessTick(req, () => _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('config:http.syncBusy') }));
      if (lido.busy) return;
      const resultado = require('../pluggy/conectar.js').removerItem(lido.body?.itemId, context);
      log(`🔗 Item Pluggy ${resultado.removed ? 'removido da lista' : 'já fora da lista'} via frontend`);
      _json(res, 200, { ok: true, ...resultado });
    } catch (e) { _pluggyConnectError(res, context, req, e); }
  } },

  'POST /api/pluggy/itens/apelido': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    try {
      const body = await _readJson(req);
      const resultado = require('../pluggy/conectar.js').gravarApelido(body?.itemId, body?.alias);
      log(`🔗 Apelido de conexão Pluggy ${resultado.alias ? 'atualizado' : 'removido'} via frontend`);
      _json(res, 200, { ok: true, ...resultado });
    } catch (e) { _pluggyConnectError(res, context, req, e); }
  } },

  'POST /api/pluggy/vinculos/janela': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    try {
      const body = await _readJson(req);
      _json(res, 200, { ok: true, ...await require('../pluggy/conectar.js').janelaVinculo(body?.itemId) });
    } catch (e) { _pluggyConnectError(res, context, req, e); }
  } },

  'PUT /api/pluggy/vinculos': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    try {
      const lido = await _readJsonUnlessTick(req, () => _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('config:http.syncBusy') }));
      if (lido.busy) return;
      const resultado = await require('../pluggy/conectar.js').gravarVinculos(lido.body?.itemId, lido.body?.vinculos, context);
      log('🔗 Vínculos de contas Pluggy gravados via frontend');
      _json(res, 200, { ok: true, ...resultado });
    } catch (e) { _pluggyConnectError(res, context, req, e); }
  } },

  'PUT /api/config': { auth: true, handler: (req, res) => _saveConfig(req, res,
    (body, context) => require('../config/config-editor.js').applyEdit(body, context)) },

  // Leitura e gravação do assistente: só os campos que ele edita, sem os perfis
  // financeiros nem as consultas ao orçamento do GET da tela Configuração.
  'GET /api/setup/config': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const localization = { ...config.localization, locale: context.locale };
    try {
      const editor = require('../config/setup-editor.js').readForSetup(context);
      _json(res, 200, { ok: true, ...editor, localization });
    } catch (e) {
      warn(`⚠️  /api/setup/config erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, code: 'operationFailed', error: context.t('config:http.operationFailed') });
    }
  } },

  'PUT /api/setup/config': { auth: true, handler: (req, res) => _saveConfig(req, res,
    (body, context) => require('../config/setup-editor.js').applySetupEdit(body, context)) },

  // Rotas antigas de coleta/refresh via navegador foram removidas. Respondem
  // 410 com o substituto explícito de importação dos dados já coletados.
  'POST /api/force-pluggy': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    _json(res, 410, { ok: false, code: 'collectionRemoved',
      error: context.t('common:sync.collectionRemoved', { replacement: '/api/refresh-budget' }) });
    return;
  } },

  'POST /api/account-sync': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    _json(res, 410, { ok: false, code: 'collectionRemoved',
      error: context.t('common:sync.collectionRemoved', { replacement: '/api/import-account' }) });
    return;
  } },

  // Importação manual de UMA conta já ligada à Pluggy no orçamento: não pede
  // coleta nem abre navegador; só importa o que já está coletado no Actual.
  'POST /api/import-account': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.id !== 'string' || !body.id || Object.keys(body).length !== 1) {
      _accountError(res, 400, context, 'invalidSyncBody');
      return;
    }
    const conta = (config.actualBudget.contas || []).find(c => c.id === body.id && c.pluggy);
    if (!conta) {
      _accountError(res, 400, context, 'accountNotPluggy', { id: body.id });
      return;
    }
    try {
      const id = _enqueueTrigger(res, context, 'account-import', { accountId: body.id });
      if (!id) return;
      log(`🏦 Importação de extrato da conta ${body.id} enfileirada via frontend HTTP`);
      _json(res, 200, { ok: true, queued: true, id });
    } catch (e) {
      warn(`⚠️  import-account falhou: ${errMsg(e)}`);
      _accountError(res, 500, context, 'operationFailed');
    }
    return;
  } },

  'POST /api/force-sync': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    try {
      const id = _enqueueTrigger(res, context, 'force-sync');
      if (!id) return;
      log('🔁 Sync completo enfileirado via frontend HTTP');
      _json(res, 200, { ok: true, queued: true, id });
    } catch (e) {
      warn(`⚠️  force-sync falhou: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
    return;
  } },

  // Reenvio de UM e-mail pela página Sobre. O id é a chave de `notify.*` (a
  // mesma de `SobreModel.EMAILS`); o gatilho é o do `--force-*-email`, que gera
  // o e-mail de novo com os dados de agora e não carimba o envio agendado.
  // Recusa com 409 o que não sairia: SMTP ausente, canal sem e-mail, ou outro
  // gatilho na fila (o slot é único — escrever por cima descartaria o outro).
  'POST /api/email-resend': { auth: true, handler: async (req, res) => {
    const body = await _readJson(req);
    const id = body?.email;
    if (typeof id !== 'string' || !Object.hasOwn(EMAIL_RESEND_TRIGGERS, id) || Object.keys(body).length !== 1) {
      _json(res, 400, { ok: false, error: 'body inválido: {email: ' + Object.keys(EMAIL_RESEND_TRIGGERS).join('|') + '}' });
      return;
    }
    if (!config.email.smtpHost) {
      _resendRefusal(req, res, 'resendNoSmtp');
      return;
    }
    if (!wantsChannel(id, 'email')) {
      _resendRefusal(req, res, 'resendChannelOff');
      return;
    }
    try {
      const { readTrigger, writeTrigger: enqueueEmail } = require('./trigger.js');
      if (readTrigger()) {
        _resendRefusal(req, res, 'resendQueueBusy');
        return;
      }
      const triggerId = enqueueEmail(EMAIL_RESEND_TRIGGERS[id]);
      log(`📧 Reenvio do e-mail ${id} enfileirado via frontend HTTP`);
      _json(res, 200, { ok: true, queued: true, id: triggerId });
    } catch (e) {
      warn(`⚠️  email-resend falhou: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
    return;
  } },

  // ── WEB PUSH ─────────────────────────────────────────────────────────────
  // A chave pública VAPID é servida ao browser porque `pushManager.subscribe`
  // exige `applicationServerKey`; a privada nunca sai do servidor.
  'GET /api/push/config': { auth: true, handler: async (req, res, url) => {
    const { hasSubscription } = require('../integrations/webpush/store.js');
    const endpoint = url.searchParams.get('endpoint');
    _json(res, 200, {
      ok:         true,
      enabled:    require('../integrations/webpush').isConfigured(),
      publicKey:  config.webpush.publicKey,
      // O cliente compara com a subscription que o browser tem em mãos: iOS
      // pode rotacioná-la sem avisar, e aí o servidor guarda uma morta.
      subscribed: Boolean(endpoint) && hasSubscription(/** @type {string} */ (endpoint)),
    });
    return;
  } },

  'POST /api/push/subscribe': { auth: true, handler: async (req, res) => {
    const { normalizeSubscription, addSubscription } = require('../integrations/webpush/store.js');
    const body = await _readJson(req);
    // A leitura do corpo é assíncrona: a sessão pode ter sido revogada depois
    // do portão da rota. Revalida antes de gravar para a inscrição não
    // sobreviver à revogação global.
    if (!_authed(req, res)) { _json(res, 401, { error: 'unauthorized' }); return; }
    const subscription = normalizeSubscription(body);
    if (!subscription) { _json(res, 400, { ok: false, error: 'subscription inválida' }); return; }
    try {
      addSubscription(subscription);
      log(`📲 Aparelho inscrito no Web Push (${new URL(subscription.endpoint).hostname})`);
      _json(res, 200, { ok: true });
    } catch (e) {
      warn(`⚠️  push/subscribe falhou: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
    return;
  } },

  'POST /api/push/unsubscribe': { auth: true, handler: async (req, res) => {
    const { removeSubscription } = require('../integrations/webpush/store.js');
    const body = await _readJson(req);
    if (typeof body?.endpoint !== 'string' || !body.endpoint) {
      _json(res, 400, { ok: false, error: 'endpoint ausente' });
      return;
    }
    try {
      _json(res, 200, { ok: true, removed: removeSubscription(body.endpoint) });
    } catch (e) {
      warn(`⚠️  push/unsubscribe falhou: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
    return;
  } },

  // Exercita a cadeia inteira (JWT VAPID + cifra + push service real) sem
  // depender de uma importação bancária acontecer. Vai só para o aparelho que
  // pediu: a entrega em outro não diz nada sobre este.
  'POST /api/push/test': { auth: true, handler: async (req, res) => {
    const { broadcastWebPush, isConfigured } = require('../integrations/webpush');
    if (!isConfigured()) {
      _json(res, 400, { ok: false, error: 'Web Push não configurado (veja WEBPUSH_* no .env)' });
      return;
    }
    const endpoint = (await _readJson(req))?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint) {
      _json(res, 400, { ok: false, error: 'endpoint ausente' });
      return;
    }
    try {
      const result = await broadcastWebPush({
        title: '🔔 Teste do Actual+',
        body:  'Se você está lendo isto, o Web Push está funcionando.',
        path:  '/transacoes',
        tag:   'actualplus-test',
      }, { endpoint });
      _json(res, 200, { ok: true, ...result });
    } catch (e) {
      warn(`⚠️  push/test falhou: ${errMsg(e)}`);
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    }
    return;
  } },

  // Toggle, e não lista inteira: iPhone e desktop abertos ao mesmo tempo não
  // se sobrescrevem. A resposta devolve a lista nova, que o cliente adota.
  'POST /api/account-favorite': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const { setFavoriteAccount } = require('../lib/utils.js');
    const { isOpenOnBudgetAccount } = require('../actual/insights.js');
    const body = await _readJson(req);
    if (typeof body.id !== 'string' || !body.id || typeof body.favorite !== 'boolean') {
      _accountError(res, 400, context, 'invalidFavoriteBody');
      return;
    }
    try {
      const favorites = setFavoriteAccount(body.id, body.favorite, isOpenOnBudgetAccount);
      if (!favorites) { _accountError(res, 400, context, 'unknownAccount', { id: body.id }); return; }
      _json(res, 200, { ok: true, favorites });
    } catch (e) {
      warn(`⚠️  /api/account-favorite erro: ${errMsg(e)}`);
      _accountError(res, 500, context, 'operationFailed');
    }
    return;
  } },

  // Dispensa de "Próximos passos": preferência de apresentação em
  // preferences.json, não config do schema — por isso não passa pelo editor
  // completo. Sem gate de tick: o tick não escreve em preferences.json.
  'POST /api/next-step-dismiss': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const { setNextStepDismissed } = require('../lib/utils.js');
    const body = await _readJson(req);
    if (typeof body.id !== 'string' || !body.id || typeof body.dismissed !== 'boolean') {
      _json(res, 400, { ok: false, code: 'invalidDismissBody', error: context.t('config:http.invalidDismissBody') });
      return;
    }
    try {
      const dismissed = setNextStepDismissed(body.id, body.dismissed);
      if (!dismissed) { _json(res, 400, { ok: false, code: 'unknownStep', error: context.t('config:http.unknownStep', { id: body.id }) }); return; }
      _json(res, 200, { ok: true, dismissed });
    } catch (e) {
      warn(`⚠️  /api/next-step-dismiss erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, code: 'operationFailed', error: context.t('config:http.operationFailed') });
    }
    return;
  } },

  // Sarcasmo (TARS): preferência de apresentação em preferences.json. A
  // resposta devolve o valor gravado para o seletor da Configuração.
  'POST /api/sarcasm': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (body.value !== 'tars' && body.value !== 'desativado') {
      _json(res, 400, { ok: false, code: 'invalidSarcasmBody', error: context.t('config:http.invalidSarcasmBody') });
      return;
    }
    try {
      const { setSarcasm } = require('../lib/preferences.js');
      const sarcasmo = setSarcasm(body.value);
      if (!sarcasmo) {
        _json(res, 400, { ok: false, code: 'invalidSarcasmBody', error: context.t('config:http.invalidSarcasmBody') });
        return;
      }
      _json(res, 200, { ok: true, sarcasmo });
    } catch (e) {
      warn(`⚠️  /api/sarcasm erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, code: 'operationFailed', error: context.t('config:http.operationFailed') });
    }
    return;
  } },

  // Aviso de versão nova: preferência lida pelo daemon a cada consulta.
  'POST /api/update-notice': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    try {
      const avisarVersaoNova = require('../lib/preferences.js').setUpdateNotice(body.value);
      if (avisarVersaoNova === null) {
        _json(res, 400, { ok: false, code: 'invalidUpdateNoticeBody', error: context.t('config:http.invalidUpdateNoticeBody') });
        return;
      }
      _json(res, 200, { ok: true, avisarVersaoNova });
    } catch (e) {
      warn(`⚠️  /api/update-notice erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, code: 'operationFailed', error: context.t('config:http.operationFailed') });
    }
    return;
  } },

  // Confirmação de vínculo Loan↔conta emprestimo: escrita pequena e
  // dedicada (não o editor completo de Configuração), mesmo raciocínio de
  // account-favorite — mas em contas[] (schema), não em preferences.json.
  'POST /api/debt-link': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const lido = await _readJsonUnlessTick(req, () => _accountError(res, 409, context, 'syncBusy'));
    if (lido.busy) return;
    const body = lido.body ?? {};
    const dividaIdValida = body.dividaId === null || (typeof body.dividaId === 'string' && body.dividaId);
    if (typeof body.actualAccountId !== 'string' || !body.actualAccountId || !dividaIdValida) {
      _accountError(res, 400, context, 'invalidDebtBody');
      return;
    }
    if (body.dividaId !== null) {
      const { loansStore } = require('../actual/loans-store.js');
      const { isKnownLoanId } = require('../actual/loans.js');
      if (!isKnownLoanId(loansStore.read(), body.dividaId)) {
        _accountError(res, 400, context, 'unknownDebt', { id: body.dividaId });
        return;
      }
    }
    try {
      const resultado = require('../config/config-editor.js').applyDebtLink(body.actualAccountId, body.dividaId, context);
      if (!resultado.ok) { _json(res, 400, resultado); return; }
      log(`🔗 Vínculo de dívida atualizado via frontend (${body.actualAccountId})`);
      _json(res, 200, resultado);
    } catch (e) {
      warn(`⚠️  /api/debt-link erro: ${errMsg(e)}`);
      _accountError(res, 500, context, 'operationFailed');
    }
    return;
  } },

  // Vínculo investimento/reserva: mesma disciplina do debt-link, mas em
  // array — uma conta pode agregar vários itens Pluggy.
  'POST /api/investment-link': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const lido = await _readJsonUnlessTick(req, () => _accountError(res, 409, context, 'syncBusy'));
    if (lido.busy) return;
    const body = lido.body ?? {};
    const acaoValida = body.action === 'link' || body.action === 'unlink';
    if (typeof body.actualAccountId !== 'string' || !body.actualAccountId
      || typeof body.itemId !== 'string' || !body.itemId || !acaoValida
      || Object.keys(body).length !== 3) {
      _accountError(res, 400, context, 'invalidInvestmentBody');
      return;
    }
    const { resolvePluggyItems } = require('../pluggy/items.js');
    if (!resolvePluggyItems().some(item => item.id === body.itemId)) {
      _accountError(res, 400, context, 'unknownItem', { id: body.itemId });
      return;
    }
    // Pertencer ao catálogo não prova que o item TEM investimento: um item
    // de cartão/conta corrente casa por instituição e passaria. Vinculado,
    // o `investmentsCheck` seguinte o buscaria, receberia zero posição,
    // gravaria isso como sucesso e reconciliaria subtotal 0 contra um razão
    // real — divergência inventada, alerta em dois ticks, e nada apontando o
    // vínculo ruim como causa. Uma busca sob demanda, só aqui, fecha isso
    // sem alargar o escopo do tick (que segue buscando só o já vinculado).
    // A validação usa `buildInvestmentSummary` — o MESMO filtro do domínio,
    // não uma segunda cópia livre para divergir.
    if (body.action === 'link') {
      const { normalizeInvestment, buildInvestmentSummary } = require('../actual/investments.js');
      let posicoesAtivas;
      try {
        const raw = await require('../pluggy/investments.js').fetchItemInvestments(body.itemId);
        posicoesAtivas = buildInvestmentSummary(
          raw.map(r => normalizeInvestment({ raw: r, itemId: body.itemId })),
        ).positionCount;
      } catch (e) {
        // Falha fechada: uma leitura que não aconteceu não é prova de que o
        // item serve. Aceitar o vínculo "no escuro" reintroduziria o mesmo
        // alerta espúrio, agora com a origem ainda mais difícil de rastrear.
        warn(`⚠️  /api/investment-link: não foi possível verificar "${body.itemId}" (${errMsg(e)})`);
        _accountError(res, 400, context, 'itemVerificationFailed');
        return;
      }
      if (posicoesAtivas === 0) {
        _accountError(res, 400, context, 'noActiveInvestment', { id: body.itemId });
        return;
      }
    }
    if (require('./daemon.js')._tickInProgress()) {
      _accountError(res, 409, context, 'syncBusy');
      return;
    }
    try {
      const resultado = require('../config/config-editor.js').applyInvestmentLink(body.actualAccountId, body.itemId, body.action, context);
      if (!resultado.ok) { _json(res, 400, resultado); return; }
      log(`🔗 Vínculo de investimento atualizado via frontend (${body.actualAccountId})`);
      _json(res, 200, resultado);
    } catch (e) {
      warn(`⚠️  /api/investment-link erro: ${errMsg(e)}`);
      _accountError(res, 500, context, 'operationFailed');
    }
    return;
  } },

  // Confirmação: só o `id` opaco atravessa a rede. O servidor resolve o
  // dígito real a partir do store, escreve em autotransferencia.documentos
  // e remove o candidato — nunca eco de PII no corpo da resposta.
  'POST /api/identity-confirm': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const lido = await _readJsonUnlessTick(req, () => {
      _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('config:http.syncBusy') });
    });
    if (lido.busy) return;
    const body = lido.body ?? {};
    if (typeof body.id !== 'string' || !body.id || Object.keys(body).length !== 1) {
      _json(res, 400, { ok: false, code: 'invalidIdentityBody', error: context.t('config:http.invalidIdentityBody') });
      return;
    }
    const { identityStore: identityDoc } = require('../actual/identity-store.js');
    const candidate = identityDoc.read().candidates[body.id];
    if (!candidate || candidate.dismissed) {
      _json(res, 400, { ok: false, code: 'unknownCandidate', error: context.t('config:http.unknownCandidate', { id: body.id }) });
      return;
    }
    try {
      const resultado = require('../config/config-editor.js').applyIdentityDocumentConfirm(candidate.digits, context);
      if (!resultado.ok) { _json(res, 400, resultado); return; }
      identityDoc.remove(body.id);
      log('🔗 Documento de identidade confirmado via frontend');
      _json(res, 200, { ok: true });
    } catch (e) {
      warn(`⚠️  /api/identity-confirm erro: ${errMsg(e)}`);
      _json(res, 500, { ok: false, code: 'operationFailed', error: context.t('config:http.operationFailed') });
    }
    return;
  } },

  // Descarte permanente: candidato marcado não ressurge em tick futuro
  // (identityStore.mergeBatch preserva dismissed).
  'POST /api/identity-dismiss': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const lido = await _readJsonUnlessTick(req, () => {
      _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('config:http.syncBusy') });
    });
    if (lido.busy) return;
    const body = lido.body ?? {};
    if (typeof body.id !== 'string' || !body.id || Object.keys(body).length !== 1) {
      _json(res, 400, { ok: false, code: 'invalidIdentityBody', error: context.t('config:http.invalidIdentityBody') });
      return;
    }
    if (!require('../actual/identity-store.js').identityStore.dismiss(body.id)) {
      _json(res, 400, { ok: false, code: 'unknownCandidate', error: context.t('config:http.unknownCandidate', { id: body.id }) });
      return;
    }
    log('🔕 Candidato de identidade descartado via frontend');
    _json(res, 200, { ok: true });
    return;
  } },

  'GET /api/uncategorized-suggestions': _dataRoute(_buildUncategorizedReview, { errorKey: 'transacoes:http.dataFailed' }),

  'POST /api/apply-categorization': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body  = await _readJson(req);
    const items = Array.isArray(body.items)
      ? body.items
          .filter(i => i && typeof i.id === 'string' && typeof i.categoryId === 'string')
          .map(i => ({ id: i.id, categoryId: i.categoryId }))
      : [];
    if (items.length === 0) { _transactionError(res, 400, context, 'invalidItems'); return; }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const eligibleIds = await _eligibleUncategorizedReviewIds();
      const eligibleItems = items.filter(item => eligibleIds.has(item.id));
      const staleSkipped = items.length - eligibleItems.length;
      const result = eligibleItems.length > 0
        ? await require('../actual').setTransactionCategories(eligibleItems)
        : { applied: [], skipped: [] };
      log(`🏷️  Revisão manual: ${result.applied.length} categoria(s) aplicada(s) via frontend`);
      _json(res, 200, {
        ok: true,
        applied: result.applied.length,
        skipped: staleSkipped + result.skipped.length,
        ...('syncPending' in result && result.syncPending ? { syncPending: true } : {}),
        ...('syncPending' in result ? { syncPending: result.syncPending, months: result.months } : {}),
      });
    } catch (e) {
      warn(`⚠️  apply-categorization falhou: ${errMsg(e)}`);
      _transactionError(res, 500, context, 'operationFailed');
    } finally {
      releaseSdk();
    }
    return;
  } },

  // Catálogo do <select> que troca a categoria de uma linha de Transações no
  // desktop; o cliente só busca na primeira edição.
  'GET /api/categories': _dataRoute(async () => ({
    categories: await require('../actual').fetchCategoryCatalog(),
  }), { errorKey: 'transacoes:http.dataFailed' }),

  // Catálogo de favorecidos que o campo de edição da linha sugere no desktop;
  // como o de categorias, o cliente só busca na primeira edição.
  'GET /api/payees/duplicates': _dataRoute(() =>
    require('../actual/payee-duplicates.js').fetchPayeeDuplicates()),

  'POST /api/payees/merge': { auth: true, handler: _mergeDuplicatePayees },

  'GET /api/payees': _dataRoute(async () => ({
    payees: await require('../actual').fetchPayeeCatalog(),
  }), { errorKey: 'transacoes:http.dataFailed' }),

  // Troca a categoria de UMA transação de qualquer mês, escolhida na lista de
  // Transações. Diferente de apply-categorization (só sem categoria, mês em
  // andamento, em lote): a elegibilidade é `fetchEditLock`, a mesma regra
  // que decide onde a página oferece a edição, revalidada dentro do gate.
  'POST /api/transaction-category': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const valid = body && typeof body.id === 'string' && body.id
      && typeof body.categoryId === 'string' && body.categoryId
      && Object.keys(body).length === 2;
    if (!valid) {
      _transactionError(res, 400, context, 'invalidCategoryBody');
      return;
    }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const actual = require('../actual');
      const lock = actual.fetchEditLockCode(body.id);
      if (lock) { _transactionError(res, 400, context, lock); return; }
      const linked = await actual.setInstallmentField(body.id, 'category', body.categoryId);
      if (linked) { _json(res, 200, { ok: true, ...linked }); return; }
      const item = { id: body.id, categoryId: body.categoryId };
      const result = await actual.setTransactionCategories([item]);
      const skipped = result.skipped[0];
      if (skipped?.reason === 'categoria inválida') {
        _transactionError(res, 400, context, 'invalidCategory');
        return;
      }
      if (skipped) throw new Error(skipped.reason);
      log('🏷️  Categoria de 1 transação alterada via frontend');
      _json(res, 200, { ok: true, ...(result.syncPending ? { syncPending: true } : {}) });
    } catch (e) {
      warn(`⚠️  transaction-category falhou: ${errMsg(e)}`);
      if (_installmentEditError(res, e)) return;
      _transactionError(res, 500, context, 'operationFailed');
    } finally {
      releaseSdk();
    }
  } },

  // Troca a descrição (campo `notes` do Actual) de UMA transação, editada na
  // lista de Transações no desktop. Mesma elegibilidade da categoria
  // (`fetchEditLock`). O texto digitado NÃO leva hashtags: as tags vigentes no
  // servidor são reacrescentadas no fim, então editar a descrição nunca apaga
  // uma tag sem querer. Texto vazio sem nenhuma tag é recusado: o bank sync
  // preencheria a nota de novo com o texto do banco. O log não leva o texto.
  'POST /api/transaction-notes': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const notes = body && typeof body.notes === 'string' ? body.notes.trim() : '';
    const valid = body && typeof body.id === 'string' && body.id
      && notes.length <= TRANSACTION_NOTES_MAX
      && Object.keys(body).length === 2;
    if (!valid) {
      _transactionError(res, 400, context, 'invalidNotesBody', { max: TRANSACTION_NOTES_MAX });
      return;
    }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const actual = require('../actual');
      const tags = require('../actual/tags.js');
      const lock = actual.fetchEditLockCode(body.id);
      if (lock) { _transactionError(res, 400, context, lock); return; }
      const current = actual.readTransactionNotes([body.id]).get(body.id) || '';
      const finalNotes = tags.withTags(notes, tags.uniqueTags(current));
      if (!finalNotes || finalNotes.length > TRANSACTION_NOTES_MAX) {
        _transactionError(res, 400, context, 'invalidNotesBody', { max: TRANSACTION_NOTES_MAX });
        return;
      }
      const linked = await actual.setInstallmentNotes(body.id,
        memberNotes => tags.withTags(notes, tags.uniqueTags(memberNotes)));
      if (linked) {
        // A nota da parcela escolhida vem do gravador, já depois do sync: outro
        // aparelho pode ter mudado a nota desde o snapshot que montou `finalNotes`.
        const { notes: writtenByMember, ...result } = linked;
        // Gravador sem o mapa `notes` (ou sem a chave): usa a nota calculada,
        // que já é o resultado de aplicar `finalNotes` sobre a série.
        const written = writtenByMember?.[body.id] ?? finalNotes;
        _json(res, 200, { ok: true, ...result, notes: written,
          descriptionText: tags.stripTags(written), tags: tags.uniqueTags(written) });
        return;
      }
      const info = { notes: finalNotes, descriptionText: tags.stripTags(finalNotes), tags: tags.uniqueTags(finalNotes) };
      const result = await actual.setTransactionNotes(body.id, finalNotes);
      log('📝 Descrição de 1 transação alterada via frontend');
      _json(res, 200, { ok: true, ...info, ...(result?.syncPending ? { syncPending: true } : {}) });
    } catch (e) {
      warn(`⚠️  transaction-notes falhou: ${errMsg(e)}`);
      if (_installmentEditError(res, e)) return;
      _transactionError(res, 500, context, 'operationFailed');
    } finally {
      releaseSdk();
    }
  } },

  // Associa/remove uma tag nativa (hashtag da nota) em lote. O cliente manda
  // só ids + a tag; a nota vigente é relida no servidor na hora da escrita,
  // porque a lista pode estar velha em relação a outro aparelho/bank sync.
  // Parcela vinculada propaga como a descrição (`setInstallmentField`). Split,
  // transferência e conta fora do orçamento são pulados com o motivo da folha.
  'POST /api/transaction-tags': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const ids = body && Array.isArray(body.ids) ? [...new Set(body.ids)] : [];
    const hasAdd = typeof body?.add === 'string';
    const hasRemove = typeof body?.remove === 'string';
    const tags = require('../actual/tags.js');
    const tagName = hasAdd ? tags.normalizeTagName(body.add) : tags.normalizeStoredTagName(body.remove);
    const valid = body && typeof body === 'object' && !Array.isArray(body)
      && Object.keys(body).length === 2
      && ids.length > 0 && ids.length <= TRANSACTION_TAGS_MAX
      && ids.every(id => typeof id === 'string' && id && id.length <= 128)
      && hasAdd !== hasRemove && !!tagName;
    if (!valid) {
      _transactionError(res, 400, context, 'invalidTagBody', { max: TRANSACTION_TAGS_MAX });
      return;
    }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const actual = require('../actual');
      const deferLinkedSync = ids.length > 1;
      // Atualiza a cópia local antes de ler notas ou revalidar as séries do lote.
      if (deferLinkedSync && (await actual.syncBudget()).syncPending) {
        throw new Error('sincronização inicial do lote pendente');
      }
      const locks = actual.fetchEditLockCodes(ids);
      const current = actual.readTransactionNotes(ids);
      const results = [];
      const applyTag = notes => hasAdd ? tags.addTag(notes, tagName) : tags.removeTag(notes, tagName);
      let needsSync = false;
      let applied = 0, unchanged = 0, skipped = 0;
      for (const id of ids) {
        const lock = locks.has(id) ? locks.get(id) : 'missing';
        if (lock) { skipped++; results.push({ id, status: 'skipped', reason: lock }); continue; }
        const before = current.get(id) || '';
        const after = applyTag(before);
        const info = { notes: after, descriptionText: tags.stripTags(after), tags: tags.uniqueTags(after) };
        if (after === before) { unchanged++; results.push({ id, status: 'unchanged', ...info }); continue; }
        try {
          const linked = await actual.setInstallmentNotes(id, applyTag, { deferSync: deferLinkedSync });
          if (linked) {
            applied++;
            needsSync ||= deferLinkedSync && !linked.dryRun && linked.applied > 0;
            for (const [member, note] of Object.entries(linked.notes || {})) current.set(member, note);
            const written = linked.notes?.[id] ?? after;
            results.push({ id, status: 'ok', notes: written, descriptionText: tags.stripTags(written),
              tags: tags.uniqueTags(written), ids: linked.ids, months: linked.months,
              ...(linked.syncPending ? { syncPending: true } : {}) });
            continue;
          }
          const saved = await actual.setTransactionNotes(id, after, { deferSync: true });
          needsSync ||= !saved?.dryRun;
          applied++;
          results.push({ id, status: 'ok', ...info, ...(saved?.syncPending ? { syncPending: true } : {}) });
        } catch (e) {
          warn(`⚠️  transaction-tags gravou ${id} pela metade: ${errMsg(e)}`);
          skipped++;
          results.push({ id, status: 'skipped', reason: 'writeFailed' });
        }
      }
      if (applied) log(`🏷️  Tags de ${applied} transação(ões) alteradas via frontend`);
      const syncPending = (needsSync && (await actual.syncBudget()).syncPending)
        || results.some(item => 'syncPending' in item && item.syncPending);
      if (syncPending) for (const item of results) {
        if (item.status === 'ok') Object.assign(item, { syncPending: true });
      }
      _json(res, 200, { ok: true, applied, unchanged, skipped, results,
        ...(syncPending ? { syncPending: true } : {}) });
    } catch (e) {
      warn(`⚠️  transaction-tags falhou: ${errMsg(e)}`);
      _transactionError(res, 500, context, 'operationFailed');
    } finally {
      releaseSdk();
    }
  } },

  // Troca o favorecido de UMA transação, editado na lista de Transações no
  // desktop. Mesma elegibilidade da categoria e da descrição (`fetchEditLock`):
  // a transação de transferência nunca chega aqui, porque o favorecido é a conta
  // de destino. O destino também não pode ser um favorecido de transferência:
  // `resolvePayee` recusa e o Actual não cria contrapartida em outra conta.
  // Aceita um favorecido existente (`payeeId`) ou um nome (`payeeName`), que é
  // reaproveitado sem diferenciar caixa/acentos ou criado no Actual.
  'POST /api/transaction-payee': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const payeeName = body && typeof body.payeeName === 'string' ? body.payeeName.trim() : '';
    const byId = body && typeof body.payeeId === 'string' && !!body.payeeId;
    const byName = payeeName.length > 0 && payeeName.length <= TRANSACTION_PAYEE_MAX;
    const valid = body && typeof body.id === 'string' && body.id
      && Object.keys(body).length === 2 && (byId || byName);
    if (!valid) {
      _transactionError(res, 400, context, 'invalidPayeeBody', { max: TRANSACTION_PAYEE_MAX });
      return;
    }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const actual = require('../actual');
      const lock = actual.fetchEditLockCode(body.id);
      if (lock) { _transactionError(res, 400, context, lock); return; }
      let target;
      try {
        target = await actual.resolvePayee(byId ? { payeeId: body.payeeId } : { payeeName });
      } catch (e) {
        if (e?.code === 'invalidPayee' || e?.code === 'transferPayee') {
          _transactionError(res, 400, context, e.code);
          return;
        }
        throw e;
      }
      const linked = await actual.setInstallmentField(body.id, 'payee', target.payeeId);
      if (linked) {
        _json(res, 200, { ok: true, payeeId: target.payeeId, payeeName: target.payeeName, ...linked });
        return;
      }
      const saved = await actual.setTransactionPayee(body.id, target.payeeId);
      log('🙋 Favorecido de 1 transação alterado via frontend');
      _json(res, 200, { ok: true, payeeId: target.payeeId, payeeName: target.payeeName,
        ...(saved?.syncPending ? { syncPending: true } : {}) });
    } catch (e) {
      warn(`⚠️  transaction-payee falhou: ${errMsg(e)}`);
      if (_installmentEditError(res, e)) return;
      _transactionError(res, 500, context, 'operationFailed');
    } finally {
      releaseSdk();
    }
  } },

  // "Pular agendamento" do dashboard: avança o agendamento para a próxima data
  // SEM lançar a transação (o "Skip next date" do Actual). Recorrente e ainda
  // pendente; data única, concluído e data diferente do `next_date` vigente
  // (outra ocorrência que não a exibida) são recusados antes de gravar.
  'POST /api/schedule-skip': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const valid = body && typeof body.id === 'string' && body.id && body.id.length <= 100
      && typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
      && Object.keys(body).length === 2;
    if (!valid) { _scheduleSkipError(res, 400, context, 'skipInvalidBody'); return; }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const actualApi = require('../actual');
      const result = await actualApi.skipScheduleOccurrence(body.id, body.date,
        { skipNext: actualApi.skipScheduleNextDate });
      log('⏭️  Agendamento pulado via frontend');
      _json(res, 200, { ok: true, previousDate: result.previousDate ?? null, nextDate: result.nextDate ?? null,
        ...(result.syncPending ? { syncPending: true } : {}) });
    } catch (e) {
      const known = _SCHEDULE_SKIP_ERRORS[e?.code];
      if (known) { _scheduleSkipError(res, known[0], context, known[1]); return; }
      warn(`⚠️  schedule-skip falhou: ${errMsg(e)}`);
      _scheduleSkipError(res, 500, context, 'skipFailed');
    } finally {
      releaseSdk();
    }
  } },

  // "Pagar" pela Agenda: a prévia da confirmação e o lançamento com a data de hoje.
  'GET /api/schedule-pay': { auth: true, handler: (req, res, url) => _schedulePay(req, res,
    { id: url.searchParams.get('id'), date: url.searchParams.get('date') },
    (actualApi, id, date) => actualApi.previewSchedulePay(id, date)) },

  'POST /api/schedule-pay': { auth: true, handler: async (req, res) => {
    const body = await _readJson(req);
    await _schedulePay(req, res, body && Object.keys(body).length === 2 ? body : null,
      async (actualApi, id, date) => {
        const result = await actualApi.payScheduleOccurrence(id, date);
        if (!result.dryRun) log('💸 Agendamento pago via frontend');
        return result;
      });
  } },

  // Ações da ocorrência inferida (divergência): "Já paga" sem lançamento ou
  // "Vincular pagamento" a um lançamento escolhido na lista de candidatos.
  'POST /api/schedule-occurrence': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    const action = body?.action;
    const valid = body && typeof body.id === 'string' && body.id && body.id.length <= 100
      && typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
      && (action === 'paid' || (action === 'link' && typeof body.transactionId === 'string'
        && body.transactionId.length > 0 && body.transactionId.length <= 100));
    if (!valid) { _scheduleOccurrenceError(res, 400, context, 'occurrenceInvalidBody'); return; }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const result = action === 'paid'
        ? require('../actual').markScheduleOccurrencePaid(body.id, body.date)
        : await require('../actual').linkScheduleOccurrence(body.id, body.date, body.transactionId);
      log(action === 'paid' ? '✅ Ocorrência de agendamento marcada como paga' : '🔗 Pagamento vinculado à ocorrência');
      _json(res, 200, { ok: true, ...result });
    } catch (e) {
      const known = _SCHEDULE_OCCURRENCE_ERRORS[e?.code];
      if (known) { _scheduleOccurrenceError(res, known[0], context, known[1]); return; }
      warn(`⚠️  schedule-occurrence falhou: ${errMsg(e)}`);
      _scheduleOccurrenceError(res, 500, context, 'occurrenceFailed');
    } finally {
      releaseSdk();
    }
  } },

  'GET /api/schedule-payment-candidates': { auth: true, handler: async (req, res, url) => {
    res.setHeader('Cache-Control', 'no-store');
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const id = url.searchParams.get('id') || '';
    const date = url.searchParams.get('date') || '';
    if (!id || id.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      _scheduleOccurrenceError(res, 400, context, 'occurrenceDateMismatch'); return;
    }
    try {
      const candidates = require('../actual').fetchSchedulePaymentCandidates(id, date)
        .map(candidate => ({ id: candidate.id, date: candidate.date, amount: candidate.amount,
          payee: candidate.payee, currency: candidate.currency }));
      _json(res, 200, { ok: true, candidates });
    } catch (e) {
      const known = _SCHEDULE_OCCURRENCE_ERRORS[e?.code];
      if (known) { _scheduleOccurrenceError(res, known[0], context, known[1]); return; }
      warn(`⚠️  schedule-payment-candidates falhou: ${errMsg(e)}`);
      _scheduleOccurrenceError(res, 500, context, 'occurrenceFailed');
    }
  } },

  'GET /api/payee-suggestions': _dataRoute(_buildPayeeReview, { errorKey: 'transacoes:http.dataFailed' }),

  'POST /api/apply-payee': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body  = await _readJson(req);
    const items = Array.isArray(body.items)
      ? body.items
          .filter(i => i && typeof i.id === 'string' && typeof i.payeeName === 'string' && i.payeeName.trim())
          .map(i => ({ id: i.id, payeeName: i.payeeName.trim() }))
      : [];
    if (items.length === 0) { _transactionError(res, 400, context, 'invalidItems'); return; }
    const releaseSdk = _acquireFrontendWrite(res, context);
    if (!releaseSdk) return;
    try {
      const eligibleIds = await _eligiblePayeeReviewIds();
      const eligibleItems = items.filter(item => eligibleIds.has(item.id));
      const staleSkipped = items.length - eligibleItems.length;
      const result = eligibleItems.length > 0
        ? await require('../actual').applyPayeeSuggestions(eligibleItems)
        : { applied: [], skipped: [] };
      log(`🏷️  Revisão manual: ${result.applied.length} favorecido(s) aplicado(s) via frontend`);
      _json(res, 200, {
        ok: true,
        applied: result.applied.length,
        skipped: staleSkipped + result.skipped.length,
        ...('syncPending' in result && result.syncPending ? { syncPending: true } : {}),
      });
    } catch (e) {
      warn(`⚠️  apply-payee falhou: ${errMsg(e)}`);
      _transactionError(res, 500, context, 'operationFailed');
    } finally {
      releaseSdk();
    }
    return;
  } },

  // Abas abertas antes do poll por ID ainda consultam sem `id`: durante a
  // transição a resposta preserva o formato antigo (`active`/`lastResult`),
  // autenticada e sem cache. `id` inválido explícito continua sendo 400.
  'GET /api/trigger-status': { auth: true, handler: async (_req, res, url) => {
    res.setHeader('Cache-Control', 'no-store');
    const { readTrigger, readTriggerResult, TRIGGER_DONE_FILE } = require('./trigger.js');
    const id = url.searchParams.get('id');
    if (id === null) {
      const pending = readTrigger();
      if (pending) {
        _json(res, 200, { active: true, type: pending.type, requestedAt: pending.requestedAt });
        return;
      }
      let lastResult = null;
      let error;
      try {
        if (fs.existsSync(TRIGGER_DONE_FILE)) {
          lastResult = JSON.parse(fs.readFileSync(TRIGGER_DONE_FILE, 'utf-8')).result ?? null;
        }
      } catch (e) {
        error = errMsg(e);
      }
      _json(res, 200, { active: false, lastResult, ...(error ? { error } : {}) });
      return;
    }
    if (!/^[a-f0-9]{16}$/.test(id)) {
      _json(res, 400, { error: 'invalid trigger id' });
      return;
    }
    const active = readTrigger()?.id === id;
    _json(res, 200, { id, active, lastResult: active ? null : readTriggerResult(id) });
  } },

  // Atualizar a dívida pelo extrato em PDF (cartão da conta `papel: emprestimo`). O PDF vai
  // cru no corpo (`application/pdf`, até 5 MB) e só vive em memória; a conta vai na query.
  // `previsualizar` lê com o LLM e valida, sem gravar; `aplicar` recebe o JSON JÁ
  // pré-visualizado e o revalida (ver `daemon/divida-extrato.js`).
  'POST /api/divida-extrato/previsualizar': { auth: true, handler: async (req, res, url) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const upload = await _dividaExtrato().readPdfUpload(req, res);
    if (upload.error) { _statementReply(res, context, upload.error); return; }
    _statementReply(res, context, await _dividaExtrato().preview(url.searchParams.get('conta') || '', upload.pdf));
  } },

  'POST /api/divida-extrato/aplicar': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.conta !== 'string' || !body.conta || !body.statement || typeof body.statement !== 'object') {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } });
      return;
    }
    _statementReply(res, context, await _dividaExtrato().apply(body.conta, body.statement));
  } },

  // Separar juros e principal em pagamentos já feitos, pelo extrato registrado. Sem `confirmar`
  // só lista; com ele grava o que o usuário viu.
  'POST /api/divida-extrato/dividir-pagos': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    _statementReply(res, context, await _dividaExtrato().splitPaid(String(body.conta ?? ''), body.confirmar));
  } },

  // Opção de separar juros e principal numa conta com extrato; mesma trava das condições.
  'PUT /api/divisao-extrato': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const lido = await _readJsonUnlessTick(req, () => {
      _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('contas:http.syncBusy') });
    });
    if (lido.busy) return;
    const result = _conditions().saveStatementSplit(lido.body);
    if (result.body.ok) Promise.resolve(dataChanged()).catch(() => {});
    _statementReply(res, context, result, 'conditions');
  } },

  // Condições do contrato de empréstimo sem extrato nem Pluggy (taxa e/ou índice) que alimentam a
  // correção automática (ver `daemon/condicoes-divida.js`). `PUT` grava sem retroatividade e só
  // com o tick parado: ele lê e reescreve o mesmo arquivo.
  'GET /api/condicoes-divida': { auth: true, handler: async (req, res, url) => {
    _json(res, 200, _conditions().read(url.searchParams.get('conta') ?? undefined).body);
  } },

  'PUT /api/condicoes-divida': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const lido = await _readJsonUnlessTick(req, () => {
      _json(res, 409, { ok: false, code: 'syncBusy', error: context.t('contas:http.syncBusy') });
    });
    if (lido.busy) return;
    const result = _conditions().save(lido.body);
    if (result.body.ok) Promise.resolve(dataChanged()).catch(() => {});
    _statementReply(res, context, result, 'conditions');
  } },

  // Taxa mensal pela tabela Price a partir do valor financiado, da parcela e do número de parcelas.
  'POST /api/condicoes-divida/taxa-price': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    _statementReply(res, context, _conditions().price(await _readJson(req)), 'conditions');
  } },

  // Atualizar a conta off-budget FGTS pelo extrato em PDF (cartão da conta `papel: fgts`).
  // `previsualizar` lê com o LLM e valida, sem gravar; `recalcular` replaneja o JSON já lido com
  // as escolhas do usuário (abertura, saldo do app, transferências); `aplicar` recebe o JSON JÁ
  // pré-visualizado e o revalida (ver `daemon/fgts-extrato.js`).
  'POST /api/fgts-extrato/previsualizar': { auth: true, handler: async (req, res, url) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const upload = await _fgtsExtrato().readPdfUpload(req, res);
    if (upload.error) { _statementReply(res, context, upload.error, 'fgts'); return; }
    _statementReply(res, context, await _fgtsExtrato().preview(url.searchParams.get('conta') || '', upload.pdf), 'fgts');
  } },

  'POST /api/fgts-extrato/recalcular': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.conta !== 'string' || !body.conta || !body.statement || typeof body.statement !== 'object') {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'fgts');
      return;
    }
    _statementReply(res, context, await _fgtsExtrato().recalculate(body.conta, body.statement,
      { abertura: body.abertura, saldoApp: body.saldoApp, transfers: body.transfers }), 'fgts');
  } },

  'POST /api/fgts-extrato/aplicar': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.conta !== 'string' || !body.conta || typeof body.previewId !== 'string' || !body.previewId) {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'fgts');
      return;
    }
    _statementReply(res, context, await _fgtsExtrato().apply(body.conta, body.previewId), 'fgts');
  } },

  // Holerite em PDF (cartão "Holerite" da tela Contas): mesmo desenho do extrato da dívida.
  // `previsualizar` lê com o LLM e valida, sem gravar; `aplicar` leva o JSON JÁ pré-visualizado
  // e a natureza confirmada por código de rubrica, revalida e grava (ver `daemon/holerite.js`).
  'POST /api/holerite/previsualizar': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const upload = await _holerite().readPdfUpload(req, res);
    if (upload.error) { _statementReply(res, context, upload.error, 'payslip'); return; }
    _statementReply(res, context, await _holerite().preview(upload.pdf), 'payslip');
  } },

  // `recalcular` refaz a prévia com a natureza e a conta escolhidas, a partir do JSON já lido (sem LLM).
  'POST /api/holerite/recalcular': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    /** @type {unknown} */
    const body = await _readJson(req);
    if (!_validPayslipBody(body)) {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'payslip');
      return;
    }
    _statementReply(res, context, _holerite().recalculate(body.payslip, body.naturezas), 'payslip');
  } },

  'POST /api/holerite/aplicar': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    /** @type {unknown} */
    const body = await _readJson(req);
    if (!_validPayslipBody(body)) {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'payslip');
      return;
    }
    _statementReply(res, context, await _holerite().apply(body.payslip, body.naturezas), 'payslip');
  } },

  // Campos manuais do ajuste anual do IRPF (o que não vem do holerite); só números em centavos.
  'PUT /api/holerite/irpf': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    try {
      const { irpfManualStore } = require('../actual/irpf-manual.js');
      irpfManualStore.save(body.ano, body.campos);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      _json(res, 400, { ok: false, code: 'badBody', error: context.t('holerite:irpf.invalid') });
      return;
    }
    Promise.resolve(dataChanged()).catch(() => {});
    _json(res, 200, { ok: true });
  } },

  // Troca da natureza por código (reaplicada aos holerites gravados, sem LLM) e do banco → conta do crédito.
  'POST /api/holerite/natureza': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.codigo !== 'string' || typeof body.natureza !== 'string') {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'payslip');
      return;
    }
    _statementReply(res, context, _holerite().changeNature(body), 'payslip');
  } },

  'POST /api/holerite/banco': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.banco !== 'string') {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'payslip');
      return;
    }
    _statementReply(res, context, _holerite().setBank(body), 'payslip');
  } },

  // Depósitos do holerite nas contas fgts/previdencia (página Holerite): `previsualizar` planeja sem
  // gravar; `aplicar` replaneja no servidor e grava pelo processo filho com o gate do SDK
  // (ver `daemon/holerite-depositos.js`). `vinculos`: código de rubrica previdencia → id da conta.
  'POST /api/holerite/depositos/previsualizar': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.competencia !== 'string') {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'deposits');
      return;
    }
    _statementReply(res, context, await _holeriteDepositos().preview(body.competencia, body.vinculos), 'deposits');
  } },

  'POST /api/holerite/depositos/aplicar': { auth: true, handler: async (req, res) => {
    const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
    const body = await _readJson(req);
    if (typeof body.competencia !== 'string') {
      _statementReply(res, context, { status: 400, code: 'badBody', body: { ok: false, code: 'badBody' } }, 'deposits');
      return;
    }
    _statementReply(res, context, await _holeriteDepositos().apply(body.competencia, body.vinculos), 'deposits');
  } },

  // Botão único "Dados do orçamento": bank sync do Actual nas contas Pluggy
  // vinculadas, gravação no servidor e só então o download protegido.
  'POST /api/refresh-budget': { auth: true, handler: async (_req, res) => {
    const busy = { error: 'tick_in_progress', message: 'Sync em andamento. Tente novamente em alguns segundos.' };
    if (require('./daemon.js')._tickInProgress()) { _json(res, 409, busy); return; }
    const releaseSdk = tryAcquireSdk();
    if (!releaseSdk) { _json(res, 409, busy); return; }
    try {
      await _runBudgetRefresh(res);
    } finally {
      releaseSdk();
    }
  } },

  'POST /api/download-budget': { auth: true, handler: async (_req, res) => {
    const { _tickInProgress } = require('./daemon.js');
    if (_tickInProgress()) {
      _json(res, 409, { error: 'tick_in_progress', message: 'Sync em andamento. Tente novamente em alguns segundos.' });
      return;
    }
    const releaseSdk = tryAcquireSdk();
    if (!releaseSdk) {
      _json(res, 409, { error: 'tick_in_progress', message: 'Sync em andamento. Tente novamente em alguns segundos.' });
      return;
    }
    try {
      const ab = require('../actual');
      // Baixa/valida em staging e só promove depois; a cópia e o acesso ativos
      // sobrevivem a falha de rede, validação ou promoção.
      await ab.redownloadBudget();
      require('../lib/gates.js').markBudgetDownloadRun();
      log('📥 Orçamento re-baixado via frontend HTTP');
      _json(res, 200, { ok: true });
    } catch (e) {
      warn(`⚠️  download-budget falhou: ${errMsg(e)}`);
      require('../lib/gates.js').markBudgetDownloadFailure(errMsg(e));
      _json(res, 500, { ok: false, error: OPERATION_ERROR });
    } finally {
      releaseSdk();
    }
    return;
  } },
};

/** @type {Record<string, DataRoute>} */
const routes = ROUTES;
routes['GET /csp'] = routes['GET /categorias'];

// Cards da página Insights: janela móvel ancorada em hoje, sem parâmetro de
// mês. A mensagem de erro é genérica de propósito — o detalhe vai para o log,
// nunca para o browser.
const INSIGHT_ROUTES = {
  'GET /api/insights/finais-de-semana': _dataRoute(_buildWeekendSpendingData, { cache: true, errorKey: 'insights:http.weekendFailed' }),
  'GET /api/insights/custo-do-dinheiro': _dataRoute(_buildMoneyCostData, { cache: true, errorKey: 'insights:http.moneyFailed' }),
  'GET /api/insights/recorrencias': _dataRoute(_buildRecurringData, { cache: true, errorKey: 'insights:http.recurringFailed' }),
  'GET /api/insights/fora-do-padrao': _dataRoute(_buildOutliersData, { cache: true, errorKey: 'insights:http.outliersFailed' }),
  'GET /api/insights/dias-sem-gasto': _dataRoute(_buildSpendFreeDaysData, { cache: true, errorKey: 'insights:http.spendFreeFailed' }),
  'GET /api/insights/divida-ou-reserva': _dataRoute(_buildDebtOrReserveData, { cache: true, errorKey: 'insights:http.debtFailed' }),
};
Object.assign(routes, INSIGHT_ROUTES);

const _mcpHelpers = {
  authed: _authed, readForm: _readForm, readJson: _readJsonStrict, clientIp: _clientIp, isSecure: _isSecure,
  allowedOrigin: _allowedOrigin, redirect: _redirect, securityHeaders: _SECURITY_HEADERS,
  sessionToken: req => parseSessionCookie(req.headers['cookie']) || '',
  localeContext: req => requestLocaleContext(config.localization, req.headers['accept-language'] || []),
};

/**
 * URL do pedido montada sobre o `Host` recebido. Um `Host` (ou alvo) inválido
 * lança em `new URL`; como o handler é async, essa rejeição ninguém atende e a
 * conexão fica aberta sem resposta. O chamador responde 400.
 * @param {http.IncomingMessage} req
 * @returns {URL|null}
 */
function _requestUrl(req) {
  try { return new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`); }
  catch { return null; }
}

/**
 * Gate das escritas de cadastro, no mesmo desenho das edições do
 * frontend: recusa com 409 enquanto um tick ou outro writer segura o SDK.
 * @param {any} _res
 * @param {() => Promise<any>} operation
 */
async function _frontendWriteGate(_res, operation) {
  if (require('./daemon.js')._tickInProgress()) return { ok: false, status: 409, error: 'tick_in_progress' };
  const release = tryAcquireSdk();
  if (!release) return { ok: false, status: 409, error: 'sdk_busy' };
  try { return { ok: true, value: await operation() }; } finally { release(); }
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 */
async function _handle(req, res) {
  const { method } = req;
  const url = _requestUrl(req);
  if (!url) { _json(res, 400, { ok: false, error: 'pedido inválido' }); return; }
  const route = `${method} ${url.pathname}`;
  _observeRequest(res, method || '', url);

  // HSTS só em HTTPS.
  if (_isSecure(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');

  try {
    // Conector MCP: chamado por servidores de terceiros sem cookie; a autorização é o token.
    if (await mcpHttp.handleMcpPublic(req, res, url, _mcpHelpers)) return;

    if (!_allowedOrigin(req)) {
      _json(res, 403, { ok: false, error: 'origem não permitida' });
      return;
    }

    if (await handleFirstPassword(req, res, url, {
      authed: _authed, json: _json, redirect: _redirect, readForm: _readForm, send: _send,
      isSecure: _isSecure,
    })) return;
    if (await mcpHttp.handleMcpAdmin(req, res, url, _mcpHelpers)) return;
    if (await handlePergunteRequest(req, res, url, { authed: _authed, json: _json, readJson: _readJsonStrict })) return;
    if (await handleTagsRequest(req, res, url, { authed: _authed, json: _json, readJson: _readJsonStrict, withWriteGate: _frontendWriteGate })) return;
    if (await handleMercadoLivreRequest(req, res, url, { authed: _authed, json: _json, readJson: _readJsonStrict })) return;
    if (await handleAmazonRequest(req, res, url, { authed: _authed, json: _json, readJson: _readJsonStrict })) return;
    if (await handleImportRulesRequest(req, res, url, {
      authed: _authed,
      json: _json,
      readJson: _readJson,
      readJsonStrict: _readJsonStrict,
    })) return;

    if (await handleImportIntegrityRequest(req, res, url, {
      authed: _authed,
      json: _json,
      readJson: _readJsonStrict,
      withWriteGate: async (response, operation) => {
        if (require('./daemon.js')._tickInProgress()) { _json(response, 409, { ok: false, error: 'tick_in_progress' }); return; }
        const release = tryAcquireSdk();
        if (!release) { _json(response, 409, { ok: false, error: 'sdk_busy' }); return; }
        try { await operation(); } finally { release(); }
      },
    })) return;

    // Configuração inválida: páginas conhecidas exigem sessão antes do wizard.
    // /setup tem seu próprio gate logo abaixo; /configuracao (com sessão) fica
    // aberta: é o caminho para corrigir erro em campo que o assistente não edita.
    // Página inexistente continua 404 (só PAGES conhecidas redirecionam).
    if (config.setupNeeded && method === 'GET'
        && !url.pathname.startsWith('/api/')
        && !url.pathname.startsWith('/static/')
        && route !== 'GET /setup'
        && !(route === 'GET /configuracao' && _authed(req, res))
        && chrome.PAGES[url.pathname.slice(1)]) {
      _redirect(res, 302, _authed(req, res) ? '/setup' : '/login');
      return;
    }

    if (Object.hasOwn(routes, route)) {
      const { auth, handler } = routes[route];
      if (auth && !_authed(req, res)) { _json(res, 401, { error: 'unauthorized' }); return; }
      await handler(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/static/')) {
      _serveStatic(req, res, url);
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/page/')) {
      _pageApi(req, res, url);
      return;
    }

    // Navegação de browser ganha 404 com a marca; APIs e assets continuam curtos.
    if (method === 'GET' && (req.headers.accept || '').includes('text/html')) {
      _send(res, chrome.render404(requestLocaleContext(config.localization, req.headers['accept-language'] || [])), 404);
      return;
    }

    // Caminho de API desconhecido também exige sessão: a recusa é o padrão.
    if (url.pathname.startsWith('/api/') && !_authed(req, res)) {
      _json(res, 401, { error: 'unauthorized' });
      return;
    }

    res.writeHead(404); res.end('Not Found');
  } catch (e) {
    warn(`⚠️  HTTP error ${route}: ${errMsg(e)}`);
    try { _json(res, 500, { error: 'internal error' }); } catch {}
  }
}

// ─── EXPORT ──────────────────────────────────────────────────────────────────

/**
 * Inicia o servidor HTTP.
 * @param {{ port: number, host: string }} opts
 * @returns {() => Promise<void>} Função stop() para shutdown gracioso.
 */
function startHttpServer(opts) {
  const { port, host } = opts;
  const server = http.createServer(_handle);
  // Servidor novo começa sem resposta guardada.
  _responses.bump();
  _serving = true;

  // Sessões inativas nunca são removidas no acesso (só as expiradas, individualmente):
  // varre no boot e periodicamente para evitar crescimento indefinido.
  cleanExpiredSessions();
  const sessionSweeper = startSessionSweeper();

  server.listen(port, host, () => {
    log(`🌐 Frontend HTTP em http://${host}:${port}`);
    out(`STATUS:HTTP_LISTENING:${port}`);
  });

  server.on('error', e => {
    warn(`⚠️  HTTP server erro: ${errMsg(e)}`);
  });

  return function stop() {
    _serving = false;
    clearInterval(sessionSweeper);
    _telemetry.flush();
    return new Promise(resolve => server.close(() => resolve()));
  };
}

module.exports = { startHttpServer, _llmDraftFrom, setNextWake, setActualProbe, dataChanged,
  _checkRateLimit, _resetRateLimit, createLoginLimiter, _verifyLoginPassword, _clientIp, _allowedOrigin, ROUTES: routes, _monthParam, _exitForRestart, _STATIC_MAP, _bustStaticUrls, _assetToken, _assetFiles, _computeAssetToken };
