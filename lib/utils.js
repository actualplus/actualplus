'use strict';
// @ts-check
// Utilitários compartilhados: HTTP, formatação, output e classificação de contas.
// Sem dependências internas ao projeto — base de todos os outros módulos.
// Estado persistente → lib/state.js · gates temporais → lib/gates.js · locks → lib/locks.js

const https  = require('https');
const http   = require('http');
const timers = require('node:timers');
const config = require('../config/config.js');
const dates  = require('./dates.js');
const { isReadOnlyDomain } = require('./escopo-leitura.js');
const { isUSDAccount, accountCurrency, formatBRL, usdToBRL } = require('./format-shared.js');
const { isOverdraftInUse } = require('./alert-types.js');

// ─── SUPRESSÃO DO CONSOLE ────────────────────────────────────────────────────
// O SDK do Actual Budget emite logs via console.*. Suprimimos durante chamadas
// ao SDK e restauramos depois para não poluir o stderr estruturado.
const _console = {
  log:   console.log,
  warn:  console.warn,
  info:  console.info,
  debug: console.debug,
};

function suppressConsole(verbose = false) {
  if (!verbose) {
    console.log   = () => {};
    console.warn  = () => {};
    console.info  = () => {};
    console.debug = () => {};
  }
}

function restoreConsole() {
  console.log   = _console.log;
  console.warn  = _console.warn;
  console.info  = _console.info;
  console.debug = _console.debug;
}

// ─── FUNÇÕES DE SAÍDA ────────────────────────────────────────────────────────
// out()  → stdout estruturado (lido pelo agendador/cron)
// log()  → stderr, progresso legível
// warn() → stderr, erros e alertas
const outputLines = [];

// Sob o systemd, stdout/stderr são um stream do journal e o journald marca as
// duas saídas com a mesma prioridade. O prefixo `<N>` (sd-daemon) é consumido e
// removido por ele e vira PRIORITY — sem isso o nível não existe no journal.
// Terminal, pipe e arquivo recebem o texto intacto.
const PRIO_AVISO = '<4>';
const PRIO_DADOS = '<7>';

/**
 * Diz se `fd` é o stream do journal, pelo `JOURNAL_STREAM` (`dev:ino`) que o
 * systemd injeta. Qualquer dúvida (sem env, formato torto, fstat falhando) é "não".
 * @param {number} fd
 * @param {NodeJS.ProcessEnv} env
 * @param {(fd: number) => {dev: number|bigint, ino: number|bigint}} fstat
 * @returns {boolean}
 */
function isJournalFd(fd, env, fstat) {
  const m = /^(\d+):(\d+)$/.exec(env.JOURNAL_STREAM || '');
  if (!m) return false;
  try {
    const st = fstat(fd);
    return String(st.dev) === m[1] && String(st.ino) === m[2];
  } catch { return false; }
}

/**
 * Prefixa cada linha de `msg` (uma stack tem várias) com a prioridade.
 * @param {string} msg
 * @param {string} prefix
 * @returns {string}
 */
function withJournalPrefix(msg, prefix) {
  return String(msg).split('\n').map(l => prefix + l).join('\n');
}

/** @type {Map<number, boolean>} */
const _journalFdCache = new Map();
function _onJournal(fd) {
  let v = _journalFdCache.get(fd);
  if (v === undefined) {
    v = isJournalFd(fd, process.env, require('fs').fstatSync);
    _journalFdCache.set(fd, v);
  }
  return v;
}

function _write(stream, fd, msg, prefix) {
  const text = prefix && _onJournal(fd) ? withJournalPrefix(msg, prefix) : String(msg);
  stream.write(text + '\n');
}

function out(msg)  { outputLines.push(msg); _write(process.stdout, 1, msg, PRIO_DADOS); }
// Na consulta somente leitura o aviso para no contexto: o que segue os dois-pontos é o erro,
// que pode citar credencial, URL ou conteúdo lido.
function warn(msg) {
  const text = isReadOnlyDomain() ? String(msg).split(':', 1)[0] : msg;
  _write(process.stderr, 2, text, PRIO_AVISO);
}
function log(msg)  { _write(process.stderr, 2, msg, ''); }

// Extrai a melhor descrição disponível de um valor thrown.
// O SDK do Actual Budget às vezes lança Error sem .message — tentamos
// .message, String(e), e a primeira linha do stack como fallbacks.
function errMsg(e) {
  if (typeof e === 'string' && e) return e;
  if (!(e instanceof Error)) return String(e) || '(unknown error)';
  if (e.message) return e.message;
  const s = String(e);
  if (s && s !== '[object Object]' && s !== 'Error') return s;
  const line = e.stack?.split('\n')[1]?.trim();
  return line || '(Error without message)';
}

// ─── FORMATAÇÃO ──────────────────────────────────────────────────────────────
// Actual Budget não tem suporte nativo a multi-currency: armazena todo valor
// como número. Tratamos contas cujo nome termina em " USD" (ou "(USD)") como
// dólares para efeito de exibição e EXCLUÍMOS dos totais em BRL (somar moedas
// diferentes não tem significado).
//
// `isUSDAccount`/`accountCurrency` são REEXPORTADOS de lib/format-shared.js, que
// é a fonte única da regra — o browser lê a mesma função via `window.Fmt`. Não
// reimplemente aqui. A única outra encarnação legítima é a cláusula SQL de
// actual/db.js (`_brlAccountSql`), que roda dentro do SQLite.


// Patrimônio TOTAL em BRL — soma um mapa nome→centavos; imóvel e financiamento
// entram. Contas USD só entram com `ptax` (BRL por US$ válido): convertidas e com
// o sinal do saldo. Sem cotação ficam de fora, como sempre (nunca NaN nem soma
// parcial silenciosa). Usado para "Patrimônio" (on+off budget, total bruto,
// igual ao textbook net worth).
function totalNetWorthBRL(balancesByName, ptax = null) {
  const entries = Object.entries(balancesByName || {}).filter(([, bal]) => bal !== null && bal !== undefined);
  const brl = entries.filter(([name]) => !isUSDAccount(name)).reduce((sum, [, bal]) => sum + bal, 0);
  const usd = entries.filter(([name]) => isUSDAccount(name));
  if (!usd.length) return brl;
  const converted = usdToBRL(usd.reduce((sum, [, bal]) => sum + bal, 0), ptax);
  return brl + (converted ?? 0);
}

// Lê uma entrada de netWorthHistory como TOTAL (soma geral, sem filtro de
// liquidez). Formato legado (número puro) retorna como está — degradado.
// Formato novo ({balances}) soma os saldos BRL; a parte em dólar viaja à parte
// (`usd: {balance, ptax}`, gravada a partir de nov/2026) e entra convertida.
// Entradas antigas não têm `usd` e seguem como foram fechadas.
function historicalTotalNetWorth(entry) {
  if (entry === null || entry === undefined) return null;
  if (typeof entry === 'number') return entry;
  const brl = totalNetWorthBRL(entry.balances);
  return brl + (usdToBRL(entry.usd?.balance, entry.usd?.ptax) ?? 0);
}

// Faixas de crédito de curto prazo: fonte única em lib/credit-tiers.js.
const { overdraftTier, OVERDRAFT_TIER_ORDER, tierNeedsAttention } = require('./credit-tiers.js');

/** @typedef {{name: string, kind: 'entrou'|'saiu'|'piorou'|'melhorou',
 *   balance: number, from: string|null, to: string|null}} OverdraftChange */

/**
 * O que mudou no cheque especial entre o início de um período e agora, por
 * conta: entrou em uso, saiu do uso ou trocou de faixa do limite. Saldo que
 * variou dentro da mesma faixa não é mudança — a conta principal oscila toda
 * semana com o uso normal. Conta sem limite (`unknown`) só entra e sai.
 * @param {Array<{name: string, balance: number, tier: string}>} current  em uso agora
 * @param {Array<{name: string, balance: number, tier: string}>} atStart  em uso no início do período
 * @returns {OverdraftChange[]}
 */
function overdraftChanges(current, atStart) {
  const before = new Map((atStart || []).map(account => [account.name, account]));
  /** @type {OverdraftChange[]} */
  const changes = [];
  for (const account of current || []) {
    const prev = before.get(account.name);
    before.delete(account.name);
    if (!prev) {
      changes.push({ name: account.name, kind: 'entrou', balance: account.balance, from: null, to: account.tier });
      continue;
    }
    const from = OVERDRAFT_TIER_ORDER.indexOf(prev.tier);
    const to = OVERDRAFT_TIER_ORDER.indexOf(account.tier);
    if (from < 0 || to < 0 || from === to) continue;
    changes.push({
      name: account.name, kind: to > from ? 'piorou' : 'melhorou', balance: account.balance,
      from: prev.tier, to: account.tier,
    });
  }
  for (const prev of before.values()) {
    changes.push({ name: prev.name, kind: 'saiu', balance: 0, from: prev.tier, to: null });
  }
  return changes;
}

// F8 (revisão 18/08/2026): terceira implementação independente de dinheiro do
// repositório. A formatação pt-BR (a parte com risco real de divergir — vírgula
// decimal, separador de milhar) agora vem de format-shared; o resto continua
// aqui de propósito. `sep: ' '` é espaço ASCII, nunca NBSP — isto alimenta o
// journal e linhas de máquina (NET_WORTH:/RESERVE:), e NBSP em log é veneno
// para grep no journalctl. O sinal continua hífen ASCII (não U+2212 de
// fmtSigned) pelo mesmo motivo, e por isso não delega a fmtSigned/fmtBRL.
function formatAmount(cents, currency = 'BRL') {
  const val = cents / 100;
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (currency === 'USD') {
    const str = abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return sign + '$' + str;
  }
  return sign + formatBRL(abs, { sep: ' ' });
}

function todayStr() {
  return dates.isoDate();
}

// Detecta se um grupo (pelo nome) é um grupo de transferência interna.
function isTransferGroup(name) {
  // Sem `|| ['xfer']`: `[]` é TRUTHY, então o fallback nunca disparava — ele
  // parecia proteger contra a lista vazia e não protegia nada. Quem garante o
  // default agora é a projeção da config, a partir do schema.
  const patterns = config.actualBudget.transferGroupPatterns;
  const lower = (name || '').toLowerCase();
  return patterns.some(p => lower.includes(p));
}

/**
 * Diagnóstico dos padrões de grupo técnico (`categorias.transferencia`).
 * A lista vazia é desligamento INTENCIONAL (o schema projeta `['xfer']` quando a
 * chave está ausente); por isso ela não vira fallback silencioso. Já um padrão
 * configurado que não casa com nenhum grupo vivo indica renomeação — o grupo
 * deixaria de ser reconhecido como técnico sem ninguém notar.
 * @param {string[]} groupNames nomes vivos de `category_groups`
 * @param {string[]} [patterns] padrões já normalizados em minúsculas
 * @returns {{configured: string[], disabled: boolean, matched: boolean,
 *   issue: 'disabled'|'unmatched'|null}}
 */
function transferGroupConfigStatus(groupNames, patterns = config.actualBudget.transferGroupPatterns) {
  const configured = (Array.isArray(patterns) ? patterns : [])
    .filter(p => typeof p === 'string' && p.trim());
  if (configured.length === 0) {
    return { configured, disabled: true, matched: false, issue: 'disabled' };
  }
  const matched = (groupNames || []).some(name => {
    const lower = String(name || '').toLowerCase();
    return configured.some(p => lower.includes(p));
  });
  return { configured, disabled: false, matched, issue: matched ? null : 'unmatched' };
}

/**
 * Categoria que a linha de um agendamento exibe. O grupo de transferência é
 * técnico e fica sem categoria, menos o aporte configurado (Reserva e
 * Investimentos moram nele): é a única categoria do grupo que diz para onde o
 * dinheiro vai. Vale para o que está AGENDADO — o lançamento realizado é
 * transferência e mostra a contraparte.
 * @param {{category?: string|null, group?: string|null, catId?: string|null,
 *   categoryId?: string|null}} row
 * @param {Set<string>} contributionIds IDs das categorias de aporte
 * @returns {string|null}
 */
function scheduleDisplayCategory(row, contributionIds) {
  if (!row.category) return null;
  if (isTransferGroup(row.group) && !contributionIds.has(row.catId ?? row.categoryId ?? '')) return null;
  return row.category;
}

// ─── CLIENTE HTTP ────────────────────────────────────────────────────────────
// Retry automático para erros transientes de rede (ECONNRESET, ETIMEDOUT…).

let _httpRetries = 0;
function getHttpRetryCount() { return _httpRetries; }

// `options.timeoutMs` é interna (default 30s): tempo de inatividade do socket
// antes de abortar. O erro do timeout leva code ETIMEDOUT de propósito — é a
// mesma classe de falha que o TCP produz, e merece o mesmo retry com backoff.
function _requestOnce(url, options = {}, body = null) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const { deadline } = options;
  return new Promise((resolve, reject) => {
    const restante = deadline == null ? null : deadline - Date.now();
    if (restante != null && restante <= 0) {
      reject(Object.assign(new Error('HTTP request timeout'), { code: 'ETIMEDOUT' }));
      return;
    }
    const parsed = new URL(url);
    const lib    = parsed.protocol === 'https:' ? https : http;
    const opts   = {
      hostname:           parsed.hostname,
      port:               parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path:               parsed.pathname + parsed.search,
      method:             options.method || 'GET',
      headers:            options.headers || {},
    };
    // Buffer passa cru. Sem esta ramificação ele cairia no JSON.stringify e
    // viraria {"type":"Buffer","data":[…]} — corpo binário (payload cifrado de
    // Web Push) chegaria corrompido no destino, com HTTP 201 de sucesso.
    const payload = body === null || body === undefined
      ? null
      : (Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));
    if (payload) {
      opts.headers['Content-Type']   = opts.headers['Content-Type'] || 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }
    // `req.setTimeout` mede INATIVIDADE: chunks contínuos mantêm o socket vivo e
    // estouram o `deadline`. O timer absoluto vem de `node:timers` para seguir o
    // relógio real (os testes só aceleram o backoff), e é limpo ao concluir.
    let prazo = null;
    const concluir = (fn, valor) => {
      if (prazo) { timers.clearTimeout(prazo); prazo = null; }
      fn(valor);
    };
    const req = lib.request(opts, (res) => {
      let data = '';
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 10_000_000) {
          res.destroy();
          concluir(reject, new Error('Response too large'));
          return;
        }
        data += chunk;
      });
      // Close prematuro no meio do body (reset do peer, proxy caindo) emite
      // 'error' no response — sem listener vira uncaughtException no daemon.
      res.on('error', e => concluir(reject, e));
      res.on('end', () => {
        const headers = res.headers;
        try { concluir(resolve, { status: res.statusCode, headers, body: JSON.parse(data) }); }
        catch { concluir(resolve, { status: res.statusCode, headers, body: data }); }
      });
    });
    if (restante != null) {
      prazo = timers.setTimeout(() => {
        req.destroy(Object.assign(new Error('HTTP request timeout'), { code: 'ETIMEDOUT' }));
      }, restante);
    }
    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error('HTTP request timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', e => concluir(reject, e));
    if (payload) req.write(payload);
    req.end();
  });
}

// Códigos de erro que indicam rede indisponível/instável, não defeito de código.
// Uma queda de fibra produz EAI_AGAIN/ENOTFOUND em massa; o SDK do Actual
// devolve a mesma condição como a mensagem 'Authentication failed: network-failure'.
const TRANSIENT_NET_CODES = new Set([
  'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN',
]);

/**
 * Falha causada por indisponibilidade de rede (transitória) e não por bug.
 * @param {unknown} e
 * @returns {boolean}
 */
function isTransientNetworkError(e) {
  if (!e) return false;
  const code = /** @type {any} */ (e).code;
  if (typeof code === 'string' && TRANSIENT_NET_CODES.has(code)) return true;
  const msg = errMsg(e);
  return TRANSIENT_NET_CODES.has(msg) ||
    msg.includes('network-failure') ||
    [...TRANSIENT_NET_CODES].some(c => msg.includes(c));
}

// `options.noRetry`: nenhuma nova tentativa, para consulta interativa em que a
// espera do backoff é pior que a falha (a tela mostra o erro e o usuário tenta
// de novo). `options.noRetryTimeout`: ETIMEDOUT não é repetido. Para chamadas
// lentas e caras (leitura de PDF), em que repetir um timeout multiplica a espera
// de quem aguarda a resposta; ECONNRESET, ENOTFOUND etc. seguem com as novas
// tentativas.
//
// `options.deadline` (ms desde a época): prazo ABSOLUTO da chamada inteira. Cada
// tentativa usa min(timeoutMs, restante), a espera entre tentativas só ocorre se
// couber no restante e, sem saldo, devolve-se o último erro. Sem `deadline`, nada muda.
async function request(url, options = {}, body = null, _retries = 2) {
  const { deadline } = options;
  const retries = options.noRetry ? 0 : _retries;
  const opts = deadline == null ? options
    : { ...options, timeoutMs: Math.max(1, Math.min(options.timeoutMs ?? 30_000, deadline - Date.now())) };
  try { return await _requestOnce(url, opts, body); }
  catch (e) {
    if (retries > 0 && TRANSIENT_NET_CODES.has(e.code) && !(options.noRetryTimeout && e.code === 'ETIMEDOUT')) {
      const delay = (3 - retries) * 2000;
      if (deadline != null && delay >= deadline - Date.now()) throw e;
      log(`  ⏳ ${e.code} em ${new URL(url).hostname} — retry em ${delay / 1000}s...`);
      await new Promise(r => setTimeout(r, delay));
      _httpRetries += 1;
      return request(url, options, body, retries - 1);
    }
    throw e;
  }
}

// ─── CLASSIFICAÇÃO DE CONTAS NEGATIVAS ──────────────────────────────────────
// Separa contas com saldo negativo em quatro grupos: cheque especial dentro do
// limite (overdraftAccounts), fatura de cartão (creditCardAccounts), empréstimo
// em amortização (loanAccounts) e estouro real (negativeAccounts — só saldo
// abaixo de zero; inclui overdrafts ≥ 100% do limite). Cartão e empréstimo têm saldo negativo esperado
// por design (dívida do ciclo / principal devedor) — nunca contam como estouro.
//
// `financialProfiles` (Open Finance, por ID de conta) tem PRECEDÊNCIA sobre a
// configuração legada por nome (`overdraftAccounts`/`overdraftLimits`), e o
// nome exibido segue sendo o do saldo recebido (nunca o do perfil) — uma conta
// renomeada no Actual não perde a classificação automática.
//
// Uma conta só entra no grupo overdraft quando o perfil resolvido carrega um
// limite CONTRATADO (`overdraft.contracted != null`), e não quando ele apenas
// existe: `resolveFinancialProfile` devolve `overdraft` não-nulo assim que há
// QUALQUER fonte de limite (fato do banco ou `chequeEspecial` configurado), e o
// banco pode reportar uso ou excesso sem contratado. Empréstimo negativo sem
// essa guarda cairia em overdraftAccounts com tier 'unknown' em vez de
// loanAccounts.
function classifyNegativeAccounts(onBudgetBalances, offBudgetBalances, financialProfiles = new Map()) {
  const overdraftSet    = new Set(config.actualBudget.overdraftAccounts);
  const overdraftLimits = config.actualBudget.overdraftLimits || {};
  const creditCardSet   = new Set(config.actualBudget.creditCardAccounts);
  const loanSet         = new Set(config.actualBudget.loanAccounts);

  const allNegative = Object.entries({ ...onBudgetBalances, ...offBudgetBalances })
    .filter(([, a]) => a.balance !== null && a.balance < 0)
    .map(([id, a]) => {
      const resolved      = financialProfiles.get(id);
      const legacyLimit    = overdraftLimits[a.name] ?? null;
      const legacyTier     = overdraftTier(a.balance, legacyLimit);
      const isOverdraft = resolved?.overdraft?.contracted != null || overdraftSet.has(a.name);
      return {
        classified: {
          ...a,
          id,
          limit: resolved?.overdraft?.contracted ?? legacyLimit ?? null,
          used: resolved?.overdraft?.used ?? Math.max(0, -a.balance),
          pct: resolved?.overdraft?.pct ?? legacyTier.pct,
          tier: resolved?.overdraft?.tier ?? legacyTier.tier,
          origin: resolved?.overdraft?.origin ?? (legacyLimit != null ? 'legacy-fallback' : 'unavailable'),
          sourceState: resolved?.sourceState ?? 'unavailable',
          usageLast30d: resolved?.overdraft?.usageLast30d ?? null,
        },
        isOverdraft,
      };
    });

  // Conta positiva hoje, mas com uso histórico nos últimos 30 dias em faixa
  // acionável (atenção+), também entra no cheque especial: a faixa vem do
  // perfil resolvido pela fonte única, não da foto do momento.
  const entries = { ...onBudgetBalances, ...offBudgetBalances };
  const positiveOverdraft = Object.entries(entries)
    .filter(([, a]) => a.balance !== null && a.balance >= 0)
    .map(([id, a]) => {
      const resolved = financialProfiles.get(id);
      const od = resolved?.overdraft;
      if (!od || od.contracted == null || !tierNeedsAttention(od.tier)) return null;
      return {
        classified: {
          ...a, id,
          limit: od.contracted,
          used: od.used ?? null,
          pct: od.pct,
          tier: od.tier,
          origin: od.origin ?? 'unknown',
          sourceState: resolved?.sourceState ?? 'unavailable',
          usageLast30d: od.usageLast30d ?? null,
        },
        isOverdraft: true,
      };
    })
    .filter(Boolean);
  const overdraftAll = [...allNegative.filter(a => a.isOverdraft), ...positiveOverdraft].map(a => a.classified);
  const overdraftAccounts  = overdraftAll.filter(a => a.tier !== 'estouro');
  // A faixa de 30 dias não faz negativa a conta que hoje não está: quem alimenta
  // "Saldo negativo" é o saldo do livro.
  const overdraftExceeded  = overdraftAll.filter(a => a.tier === 'estouro' && isOverdraftInUse(a));
  const creditCardAccounts = allNegative
    .filter(a => !a.isOverdraft && creditCardSet.has(a.classified.name)).map(a => a.classified);
  const loanAccounts       = allNegative
    .filter(a => !a.isOverdraft && !creditCardSet.has(a.classified.name) && loanSet.has(a.classified.name))
    .map(a => a.classified);
  const negativeAccounts   = [
    ...allNegative
      .filter(a => !a.isOverdraft && !creditCardSet.has(a.classified.name) && !loanSet.has(a.classified.name))
      .map(a => a.classified),
    ...overdraftExceeded,
  ];

  return { overdraftAccounts, creditCardAccounts, loanAccounts, negativeAccounts };
}

// ─── EXPORTAÇÃO ──────────────────────────────────────────────────────────────
// Define exports ANTES dos requires para resolver importações circulares.
// state.js e gates.js importam deste módulo e precisam dos exports prontos.
// Após carregar os sub-módulos, estendemos com seus exports (re-export).

/**
 * Reais (número vindo de API) em centavos inteiros. Só aceita número finito cujo
 * resultado é inteiro seguro; o que não for isso é ausente.
 *   - padrão: valor inválido devolve `null`. Negativo também devolve `null`,
 *     a não ser com `negative: true` (saldo, ajuste).
 *   - `strict: true`: `null`/`undefined` continuam `null` (campo opcional), mas
 *     qualquer outro valor inválido ou negativo LANÇA `Error(strict)`; serve a
 *     quem trata a resposta do provedor como contrato (ex.: `MELI_UPSTREAM_INVALID`).
 *     Aceita o texto do erro em `strict` (`true` usa 'INVALID_AMOUNT').
 * @param {unknown} value
 * @param {{negative?: boolean, strict?: boolean|string}} [options]
 * @returns {number|null}
 */
function toCents(value, { negative = false, strict = false } = {}) {
  if (strict && (value === null || value === undefined)) return null;
  const rounded = typeof value === 'number' && Number.isFinite(value) && (negative || value >= 0)
    ? Math.round(value * 100) : NaN;
  if (Number.isSafeInteger(rounded)) return rounded;
  if (strict) throw new Error(typeof strict === 'string' ? strict : 'INVALID_AMOUNT');
  return null;
}

const _mod = module.exports = {
  suppressConsole, restoreConsole,
  outputLines, out, log, warn, errMsg, isJournalFd, withJournalPrefix,
  formatAmount, toCents, isUSDAccount, totalNetWorthBRL, historicalTotalNetWorth,
  accountCurrency, overdraftTier, overdraftChanges, todayStr, isTransferGroup,
  transferGroupConfigStatus,
  scheduleDisplayCategory,
  request, getHttpRetryCount, isTransientNetworkError,
  classifyNegativeAccounts,
};

// Sub-módulos (extraídos deste arquivo no refactor code-quality-test-coverage).
// Ordem importa: locks não tem deps circulares; state depende de utils (já em _mod);
// gates depende de state.
const stateMod = require('./state.js');
const gatesMod = require('./gates.js');
const locksMod = require('./locks.js');
const netMod   = require('./netcheck.js');
const prefsMod = require('./preferences.js');

// Re-exporta tudo para backward compatibility — consumidores existentes continuam
// importando de lib/utils.js sem alterações.
Object.assign(_mod, stateMod, gatesMod, locksMod, netMod, prefsMod);
