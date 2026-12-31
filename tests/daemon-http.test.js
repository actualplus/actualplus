'use strict';
const { writeParameters } = require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

// Diretório temporário isolado para .env e sessions
const TMP = path.join(os.tmpdir(), `http-test-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

// A config vem do parameters.json, e o diretório acabou de mudar — sem
// reescrever aqui, o require de config.js logo abaixo não acharia o arquivo e
// subiria em modo setupNeeded, com serverURL vazio.
writeParameters();

const { createLoginLimiter, _monthParam, _STATIC_MAP, _verifyLoginPassword } = require('../daemon/http.js');
const {
  _currentMonth, _quoteOfDay, _canonicalHistoricoMonth,
  _buildHistoricoData, _buildDashboardData, _getAccountType,
} = require('../daemon/pagedata.js');
const { IOS_SPLASH } = require('../web/icons/splash-devices.js');

const { startTestServer, login, req, reqBuffer } = require('./_http-helpers.js');
const actual = require('../actual');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

async function withActual(overrides, fn) {
  const previous = {};
  for (const [name, value] of Object.entries(overrides)) {
    previous[name] = actual[name];
    actual[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(previous)) actual[name] = value;
  }
}

// ─── _checkRateLimit ─────────────────────────────────────────────────────────

test('limite de login: primeiras 5 tentativas passam', () => {
  const limiter = createLoginLimiter();
  for (let i = 0; i < 5; i++) assert.equal(limiter.check('1.2.3.4'), true);
});

test('limite de login: 6ª tentativa falha (bloqueado)', () => {
  const limiter = createLoginLimiter();
  for (let i = 0; i < 5; i++) limiter.check('9.9.9.9');
  assert.equal(limiter.check('9.9.9.9'), false);
});

test('limite de login: reset libera IP bloqueado', () => {
  const limiter = createLoginLimiter();
  for (let i = 0; i < 6; i++) limiter.check('5.5.5.5');
  assert.equal(limiter.check('5.5.5.5'), false);
  limiter.reset('5.5.5.5');
  assert.equal(limiter.check('5.5.5.5'), true);
});

// ─── _currentMonth ───────────────────────────────────────────────────────

test('_currentMonth retorna YYYY-MM do mês atual', () => {
  const m = _currentMonth();
  assert.match(m, /^\d{4}-\d{2}$/);
  const [y, mo] = m.split('-').map(Number);
  assert.ok(y >= 2024, `year ${y} parece errado`);
  assert.ok(mo >= 1 && mo <= 12, `mês ${mo} fora do intervalo`);
});

test('_monthParam aceita apenas meses reais de 01 a 12', () => {
  assert.equal(_monthParam('2026-01'), '2026-01');
  assert.equal(_monthParam('2026-12'), '2026-12');
  assert.equal(_monthParam('2026-00'), _currentMonth());
  assert.equal(_monthParam('2026-13'), _currentMonth());
  assert.equal(_monthParam('invalido'), _currentMonth());
});

// ─── _quoteOfDay ─────────────────────────────────────────────────────────────

test('_quoteOfDay: retorna {key, author} não-vazios', () => {
  const q = _quoteOfDay('2026-12-26');
  assert.ok(q.key.length > 0, 'quote key should be non-empty');
  assert.ok(q.author.length > 0, 'quote author should be non-empty');
});

// ─── _STATIC_MAP / iOS splashes ──────────────────────────────────────────────

test('_STATIC_MAP tem entrada para cada dispositivo em IOS_SPLASH', () => {
  for (const device of IOS_SPLASH) {
    const key = `icons/splash-${device.name}.png`;
    assert.ok(key in _STATIC_MAP, `_STATIC_MAP falta entrada para ${key}`);
    const entry = _STATIC_MAP[key];
    assert.equal(entry[0], 'image/png', `MIME incorreto para ${key}`);
    assert.ok(entry[1].endsWith(`splash-${device.name}.png`), `path incorreto para ${key}`);
  }
});

test('_STATIC_MAP expõe o modelo de apresentação de transações', () => {
  assert.ok('transacoes-model.js' in _STATIC_MAP);
});

// ─── Servidor HTTP real ──────────────────────────────────────────────────────

// Forma EXATA de propósito: até 27/07/2026 este endpoint (o único sem auth)
// devolvia o diagnóstico inteiro — uptime, estado, `abServerUrl` — a quem
// alcançasse a porta. O deepEqual é o ratchet que impede qualquer campo de
// voltar sorrateiramente. `version` é a única exceção deliberada: sem ela a
// verificação de deploy não tem como confirmar o que subiu (o campo já é
// público no HTML de toda página, via `__APP_VERSION__`).
test('GET /api/health responde 200 sem auth, só com ok, version e db', async () => {
  const { port, stop } = await startTestServer();
  try {
    await withActual({ probeDb: () => true }, async () => {
      const r = await req(port, '/api/health');
      assert.equal(r.status, 200);
      const body = JSON.parse(r.body);
      assert.equal(body.ok, true);
      assert.deepEqual(body, {
        ok: true, version: require('../package.json').version, db: true,
        budgetMode: null, budgetReady: false,
      });
      assert.equal('abServerUrl' in body, false);
      assert.equal('uptime' in body, false);
    });
  } finally { await stop(); }
});

// O incidente de 07/08/2026: o Node do servidor subiu de major, o binário nativo
// do better-sqlite3 ficou na ABI antiga e TODA leitura SQLite passou a falhar —
// bank sync incluso, porque o downloadBudget do SDK abre o mesmo addon. O health
// respondeu `ok:true` os ~40min inteiros e o passo de verificação do deploy deu
// OK sobre uma produção morta. Daí o probe: `ok` só é true se o processo
// consegue abrir o banco do orçamento.
test('GET /api/health responde 503 quando o banco não abre', async () => {
  const { port, stop } = await startTestServer();
  try {
    await withActual({ probeDb: () => false }, async () => {
      const r = await req(port, '/api/health');
      assert.equal(r.status, 503);
      const body = JSON.parse(r.body);
      assert.deepEqual(body, {
        ok: false, version: require('../package.json').version, db: false,
        budgetMode: null, budgetReady: false,
      });
    });
  } finally { await stop(); }
});

// Rota sem auth: a mensagem real da falha de ABI carrega o path absoluto do
// node_modules. `db:false` já diz tudo que o operador precisa.
test('GET /api/health não vaza caminho de arquivo no corpo do erro', async () => {
  const { port, stop } = await startTestServer();
  try {
    await withActual({
      probeDb: () => { throw new Error("Module did not self-register: '/opt/actualplus/node_modules/x.node'."); },
    }, async () => {
      const r = await req(port, '/api/health');
      assert.equal(r.status, 503);
      assert.equal(r.body.includes('node_modules'), false, r.body);
      assert.equal(r.body.includes('/root/'), false, r.body);
      assert.deepEqual(JSON.parse(r.body), {
        ok: false, version: require('../package.json').version, db: false,
        budgetMode: null, budgetReady: false,
      });
    });
  } finally { await stop(); }
});

test('GET /api/diagnostics exige autenticação', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/diagnostics');
    assert.equal(r.status, 401);
    assert.deepEqual(JSON.parse(r.body), { error: 'unauthorized' });
  } finally { await stop(); }
});

test('todas as rotas /api/import-rules exigem autenticação, inclusive desconhecidas', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const [path, method] of [
      ['/api/import-rules/status', 'GET'],
      ['/api/import-rules/analyze', 'POST'],
      ['/api/import-rules/proposals/details?ids=nope', 'GET'],
      ['/api/import-rules/nope', 'GET'],
    ]) {
      const r = await req(port, path, { method });
      assert.equal(r.status, 401, path);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'unauthorized' });
    }
  } finally { await stop(); }
});

test('POST /api/import-rules/analyze rejeita JSON malformado e acima do limite', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const malformed = await req(port, '/api/import-rules/analyze', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{',
    });
    assert.equal(malformed.status, 400);
    const oversized = await req(port, '/api/import-rules/analyze', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ ignored: 'x'.repeat(256 * 1024) }),
    });
    assert.equal(oversized.status, 400);
  } finally { await stop(); }
});

test('POST /api/import-rules/analyze autenticado atravessa sessão, parser e handler', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const response = await req(port, '/api/import-rules/analyze', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 202);
    const payload = JSON.parse(response.body);
    assert.equal(payload.ok, true);
    assert.equal(payload.job.status, 'pending');
    assert.equal(typeof payload.job.id, 'string');
  } finally { await stop(); }
});

test('GET / serve o dashboard sem auth (shell público; /api/* impõe auth)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/');
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

test('POST /login com senha errada redireciona para /login?error=1', async () => {
  const { port, stop } = await startTestServer();
  try {
    const body = 'password=senhaerrada';
    const r = await req(port, '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) },
      body,
    });
    assert.equal(r.status, 302);
    assert.ok(r.headers.location?.includes('error=1'));
  } finally { await stop(); }
});

test('POST /login com senha correta retorna cookie de sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    const body = 'password=testpass';
    const r = await req(port, '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) },
      body,
    });
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, '/');
    const cookie = /** @type {string|undefined} */ (r.headers['set-cookie']);
    assert.ok(cookie, 'Sem Set-Cookie');
    const cookieStr = Array.isArray(cookie) ? cookie[0] : cookie;
    assert.ok(cookieStr.includes('session='));
    assert.ok(cookieStr.includes('HttpOnly'));
  } finally { await stop(); }
});

test('login recusa quando a senha muda durante a verificação', async () => {
  const cfg = require('../config/config.js');
  const { hashPassword } = require('../daemon/session.js');
  const anterior = cfg.frontend.passwordHash;
  try {
    const antiga = await hashPassword('testpass');
    const nova = await hashPassword('outra-senha-valida');
    cfg.frontend.passwordHash = antiga;
    // A troca ocorre enquanto o scrypt da credencial antiga ainda roda.
    const pendente = _verifyLoginPassword('testpass');
    cfg.frontend.passwordHash = nova;
    assert.equal(await pendente, false, 'a credencial verificada deixou de valer');
    assert.equal(await _verifyLoginPassword('outra-senha-valida'), true);
  } finally {
    cfg.frontend.passwordHash = anterior;
  }
});

test('GET /api/diagnostics autenticado retorna detalhes operacionais', async () => {
  const { port, stop } = await startTestServer();
  try {
    const body = 'password=testpass';
    const login = await req(port, '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) },
      body,
    });
    const token = _extractToken(login.headers['set-cookie']);
    assert.ok(token);
    // O nome do orçamento identifica qual arquivo o daemon carregou — é o que a
    // troca Tracking → Envelope precisa conferir. O Sync ID nunca sai: é
    // `secret: true` no schema.
    const cfg = require('../config/config.js');
    const prevName = cfg.actualBudget.budgetName;
    cfg.actualBudget.budgetName = 'Finanças Envelope 2027';
    let data;
    try {
      const r = await req(port, '/api/diagnostics', { headers: { Cookie: `session=${token}` } });
      assert.equal(r.status, 200);
      data = JSON.parse(r.body);
    } finally { cfg.actualBudget.budgetName = prevName; }
    assert.equal(data.ok, true);
    assert.equal(typeof data.version, 'string');
    assert.equal(data.abServerUrl, 'https://test.invalid');
    assert.equal(data.budgetName, 'Finanças Envelope 2027');
    assert.equal('budgetId' in data, false);
    assert.equal('lastBudgetForecastEmail' in data, true,
      'o Sobre lê o carimbo do e-mail de Orçamento e projeção daqui');
    assert.ok(['tracking', 'envelope', null].includes(data.budgetMode));
    assert.equal(typeof data.budgetSnapshot, 'object');
    assert.equal(typeof data.budgetCounters, 'object');
    assert.equal(typeof data.budgetCounters.loads, 'number');
    assert.equal(typeof data.budgetCounters.dailyBudgetUnavailable, 'object');
  } finally { await stop(); }
});

test('GET /api/diagnostics diz qual máquina respondeu e o último probe do Actual', async () => {
  const { setActualProbe } = require('../daemon/http.js');
  const { port, stop } = await startTestServer();
  try {
    const body = 'password=testpass';
    const login = await req(port, '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) },
      body,
    });
    const cookie = `session=${_extractToken(login.headers['set-cookie'])}`;
    const diag = async () => JSON.parse((await req(port, '/api/diagnostics', { headers: { Cookie: cookie } })).body);

    setActualProbe(null);
    let data = await diag();
    assert.equal(data.host, require('os').hostname());
    assert.equal(data.actualProbe, null, 'antes do primeiro ciclo não há medida');

    const at = new Date('2026-09-30T18:10:00Z');
    setActualProbe({ name: 'actual', ok: true, ms: 912, error: undefined }, at);
    data = await diag();
    assert.deepEqual(data.actualProbe, { ok: true, ms: 912, at: at.toISOString() });
  } finally { setActualProbe(null); await stop(); }
});

// ─── sliding session: Set-Cookie na renovação ───────────────────────────────

/** Extrai o token do header Set-Cookie (string "session=<tok>; HttpOnly; ..."). */
function _extractToken(setCookie) {
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!raw) return undefined;
  const match = /session=([^;]+)/.exec(raw);
  return match ? match[1] : undefined;
}

test('GET / authed sem renovação não envia Set-Cookie', async () => {
  const { port, stop } = await startTestServer();
  try {
    const body = 'password=testpass';
    const login = await req(port, '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) },
      body,
    });
    const cookie = _extractToken(login.headers['set-cookie']);
    assert.ok(cookie, 'login deve setar cookie');

    // Sessão recém-criada: dentro do throttle (24h) → não renova → sem Set-Cookie
    const r = await req(port, '/', { headers: { Cookie: `session=${cookie}` } });
    assert.equal(r.status, 200);
    assert.equal(r.headers['set-cookie'], undefined, 'não deve renovar cookie dentro do throttle');
  } finally { await stop(); }
});

test('GET / authed com sessão velha renova e envia Set-Cookie', async () => {
  const { port, stop } = await startTestServer();
  const { getDb } = require('../lib/db.js');
  try {
    const body = 'password=testpass';
    const login = await req(port, '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) },
      body,
    });
    const token = _extractToken(login.headers['set-cookie']);
    assert.ok(token, 'login deve setar cookie');

    // Envelhece lastRenewedAt 25h para forçar renovação na próxima chamada
    const { sessionKey } = require('../daemon/session.js');
    const db = getDb();
    const key = sessionKey(token);
    assert.ok(db.prepare('SELECT 1 FROM sessoes WHERE chave = ?').get(key), 'sessão deve estar na tabela');
    db.prepare('UPDATE sessoes SET renovada_em = ? WHERE chave = ?')
      .run(Date.now() - 25 * 60 * 60 * 1000, key);

    const r = await req(port, '/', { headers: { Cookie: `session=${token}` } });
    assert.equal(r.status, 200);
    const sc = r.headers['set-cookie'];
    assert.ok(sc, 'deve enviar Set-Cookie na renovação');
    const scStr = Array.isArray(sc) ? sc[0] : sc;
    assert.match(scStr, /Max-Age=86400/, 'Max-Age = 1 dia (sessionDays=1 no helper)');
    assert.match(scStr, /Expires=/, 'deve incluir Expires');
    assert.ok(scStr.includes('HttpOnly'));
  } finally { await stop(); }
});

test('GET /static/app.css retorna CSS', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/static/app.css');
    assert.equal(r.status, 200);
    assert.ok(r.headers['content-type']?.includes('text/css'));
  } finally { await stop(); }
});

test('GET /static/contas-model.js entrega o modelo financeiro da página', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/static/contas-model.js');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /javascript/);
    assert.ok(r.body.includes('accountFinancialSummary'));
  } finally { await stop(); }
});

test('GET /atalhos/actualplus-captura.shortcut baixa o Atalho pronto sem sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await reqBuffer(port, '/atalhos/actualplus-captura.shortcut');
    const esperado = fs.readFileSync(path.join(__dirname, '..', 'web', 'atalhos', 'actualplus-captura.shortcut'));
    assert.equal(r.status, 200, 'o download não pode exigir sessão');
    assert.equal(r.headers['content-type'], 'application/octet-stream');
    assert.equal(r.headers['content-disposition'], 'attachment; filename="Actual+ captura.shortcut"');
    assert.match(String(r.headers['cache-control']), /max-age=300/, 'cache curto');
    assert.equal(r.headers['set-cookie'], undefined, 'rota sem sessão não emite cookie');
    assert.equal(r.headers['content-length'], String(esperado.length));
    assert.deepEqual(r.body, esperado, 'arquivo assinado entregue byte a byte');
  } finally { await stop(); }
});

test('GET /static/inexistente retorna 404', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/static/nao-existe.js');
    assert.equal(r.status, 404);
  } finally { await stop(); }
});

test('GET /static/d3.min.js retorna 404 (Fase D — d3 removido do frontend)', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const file of ['d3.min.js', 'd3-sankey.min.js']) {
      const r = await req(port, '/static/' + file);
      assert.equal(r.status, 404, file + ' ainda é servido (deveria ter sido removido)');
    }
  } finally { await stop(); }
});

test('_STATIC_MAP NÃO tem entradas para d3 (Fase D — removido do frontend)', () => {
  assert.ok(!('d3.min.js' in _STATIC_MAP), '_STATIC_MAP ainda tem d3.min.js');
  assert.ok(!('d3-sankey.min.js' in _STATIC_MAP), '_STATIC_MAP ainda tem d3-sankey.min.js');
});

test('_STATIC_MAP serve logos de banco/bandeira e o módulo compartilhado', () => {
  assert.ok('bank-logos-shared.js' in _STATIC_MAP, '_STATIC_MAP falta bank-logos-shared.js');
  for (const key of ['banks/santander.png', 'banks/mercadopago.png', 'cards/visa.png', 'cards/mastercard.png', 'cards/elo.png']) {
    assert.ok(key in _STATIC_MAP, `_STATIC_MAP falta ${key}`);
    assert.equal(_STATIC_MAP[key][0], 'image/png', `${key} com content-type errado`);
  }
});

test('_STATIC_MAP serve o modelo puro do Plano Consciente', () => {
  assert.deepEqual(_STATIC_MAP['plano-model.js'][0], 'text/javascript');
});

test('GET /static/lib/cache.js retorna JavaScript', async () => {
  const { port, stop } = await startTestServer();
  try {
    var r = await req(port, '/static/lib/cache.js');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /javascript/);
    assert.ok(r.body.includes('cachedFetch'));
  } finally { await stop(); }
});

// ─── GET /dashboard + GET /api/dashboard ─────────────────────────────────────

test('GET /api/dashboard sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/dashboard');
    assert.equal(r.status, 401);
    const body = JSON.parse(r.body);
    assert.ok('error' in body);
  } finally { await stop(); }
});

test('GET /api/dashboard com sessão válida retorna 200 ou 500', async () => {
  // Sem SQLite real em testes → 500 é aceitável. O que importa: não retorna 401.
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/dashboard', { headers: { cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    const body = JSON.parse(r.body);
    assert.ok('ok' in body);
  } finally { await stop(); }
});

test('GET /dashboard redireciona permanentemente para /', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/dashboard');
    assert.equal(r.status, 301);
    assert.equal(r.headers.location, '/');
  } finally { await stop(); }
});

test('GET / com sessão válida retorna o dashboard', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/', { headers: { cookie } });
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

test('GET /dashboard com sessão válida redireciona para /', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/dashboard', { headers: { cookie } });
    assert.equal(r.status, 301);
    assert.equal(r.headers['location'], '/');
  } finally { await stop(); }
});

test('GET /api/dashboard?month=2026-01 com sessão válida retorna 200 ou 500', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/dashboard?month=2026-01', { headers: { cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    const body = JSON.parse(r.body);
    assert.ok('ok' in body);
  } finally { await stop(); }
});

test('GET /api/dashboard com sessão válida inclui campo upcoming', async () => {
  // upcoming may be [] (no real DB) but the key must exist when response is 200
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/dashboard', { headers: { cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    if (r.status === 200) {
      const body = JSON.parse(r.body);
      assert.ok(Array.isArray(body.upcoming), 'upcoming deve ser array');
    }
  } finally { await stop(); }
});

test('GET /api/dashboard?month=invalido com sessão válida cai no mês corrente (200 ou 500)', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/dashboard?month=invalido', { headers: { cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    const body = JSON.parse(r.body);
    assert.ok('ok' in body);
  } finally { await stop(); }
});

// ─── GET /api/page/:key ───────────────────────────────────────────────────────

test('GET /api/page/:key retorna 401 sem auth', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/page/dashboard');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/page/:key retorna 404 para key inválida', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/page/naoexiste', { headers: { Cookie: cookie } });
    assert.equal(r.status, 404);
  } finally { await stop(); }
});

test('GET /api/page/:key retorna html+meta para key válida (dashboard)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/page/dashboard', { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.ok, true);
    assert.equal(typeof body.html, 'string');
    assert.ok(body.html.length > 0);
    assert.equal(body.meta.navKey, 'dashboard');
    assert.equal(typeof body.meta.title, 'string');
    assert.equal(typeof body.meta.syncTag, 'boolean');
  } finally { await stop(); }
});

test('GET /api/page/:key traz o build do shell, que cobre os parciais', async () => {
  const { _assetToken, _assetFiles } = require('../daemon/http.js');
  const served = _assetFiles().map(([name]) => name);
  assert.ok(served.includes('partials/sobre.html') && served.includes('partials/dashboard.html'),
    'mudança só no parcial precisa trocar o build');
  const { port, stop } = await startTestServer();
  try {
    const Cookie = await login(port);
    const r = await req(port, '/api/page/sobre', { headers: { Cookie } });
    assert.equal(JSON.parse(r.body).build, _assetToken());
    const shell = await req(port, '/sobre', { headers: { Cookie } });
    assert.ok(shell.body.includes(`<meta name="app-build" content="${_assetToken()}">`));
  } finally { await stop(); }
});

test('GET /api/page/:key responde ETag e 304 sem corpo para quem já tem a versão', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const primeira = await req(port, '/api/page/dashboard', { headers: { Cookie: cookie } });
    assert.equal(primeira.status, 200);
    const etag = String(primeira.headers.etag);
    assert.match(etag, /^"[\w-]{16}"$/);
    assert.equal(typeof JSON.parse(primeira.body).html, 'string',
      'o campo html continua na resposta: cópias antigas no aparelho dependem dele');

    const segunda = await req(port, '/api/page/dashboard', {
      headers: { Cookie: cookie, 'If-None-Match': etag },
    });
    assert.equal(segunda.status, 304);
    assert.equal(segunda.body, '');
    assert.equal(segunda.headers.etag, etag);
  } finally { await stop(); }
});

test('GET /api/page/:key responde 304 sem reler/renderizar a mesma representação e separa template-only', async () => {
  const chrome = require('../daemon/chrome.js');
  const config = require('../config/config.js');
  const originalRead = chrome.readContent;
  const originalUrl = config.actualBudget.publicUrl;
  let leituras = 0;
  chrome.readContent = (...args) => { leituras++; return originalRead(...args); };
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const get = (headers = {}) => req(port, '/api/page/mais', { headers: { Cookie: cookie, ...headers } });

    const legado = await get();
    assert.equal(legado.status, 200);
    assert.equal(leituras, 1);
    assert.equal(typeof JSON.parse(legado.body).html, 'string');
    assert.equal(legado.headers.vary, 'X-Page-Template, Accept-Language');
    const etagLegado = String(legado.headers.etag);

    const cacheado = await get({ 'If-None-Match': etagLegado });
    assert.equal(cacheado.status, 304);
    assert.equal(cacheado.body, '');
    assert.equal(cacheado.headers.etag, etagLegado);
    assert.equal(cacheado.headers.vary, 'X-Page-Template, Accept-Language');
    assert.equal(leituras, 1, '304 não pode reler o template nem religar a tradução');

    const template = await get({ 'X-Page-Template': '1' });
    assert.equal(template.status, 200);
    assert.equal(leituras, 2);
    const payload = JSON.parse(template.body);
    assert.equal(typeof payload.template, 'string');
    assert.equal(payload.html, undefined);
    assert.notEqual(template.headers.etag, etagLegado);
    const etagTemplate = String(template.headers.etag);
    const templateCache = await get({ 'X-Page-Template': '1', 'If-None-Match': etagTemplate });
    assert.equal(templateCache.status, 304);
    assert.equal(leituras, 2);

    config.actualBudget.publicUrl = 'https://orcamento.exemplo/novo';
    const trocado = await get({ 'If-None-Match': etagLegado });
    assert.equal(trocado.status, 200, 'URL configurável diferente é outra representação');
    assert.match(JSON.parse(trocado.body).html, /https:\/\/orcamento\.exemplo\/novo/);
    assert.equal(leituras, 3);

    const semSessao = await req(port, '/api/page/mais');
    assert.equal(semSessao.status, 401);
  } finally {
    chrome.readContent = originalRead;
    config.actualBudget.publicUrl = originalUrl;
    await stop();
  }
});

// ─── GET /holerite ────────────────────────────────────────────────────────────

test('GET /holerite sem auth retorna 200 (shell público) e traz a página própria no menu', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/holerite');
    assert.equal(r.status, 200);
    assert.match(r.body, /id="hol-content"/);
    assert.match(r.body, /href="\/holerite"[^>]*class="sb-item/);
    assert.match(r.body, /src="\/static\/holerite\.js/);
  } finally { await stop(); }
});

test('GET /api/holerite exige sessão e devolve último + histórico', async () => {
  const { port, stop } = await startTestServer();
  try {
    assert.equal((await req(port, '/api/holerite')).status, 401);
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const token = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/holerite', { headers: { Cookie: cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    if (r.status === 200) {
      const body = JSON.parse(r.body);
      assert.equal(body.ok, true);
      assert.ok('latest' in body);
      assert.ok(Array.isArray(body.history));
    }
  } finally { await stop(); }
});

test('POST /api/holerite/recalcular e /aplicar tratam corpo nulo ou inválido com 400 localizado', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const post = (/** @type {string} */ route, /** @type {string} */ raw, /** @type {string} */ lang) => req(port, route, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'accept-language': lang },
      body: raw,
    });
    for (const route of ['/api/holerite/recalcular', '/api/holerite/aplicar']) {
      for (const raw of ['null', '[]', '"texto"', '{"payslip":null,"naturezas":{}}']) {
        const pt = await post(route, raw, 'pt-BR');
        assert.equal(pt.status, 400, `${route} ${raw}`);
        const body = JSON.parse(pt.body);
        assert.equal(body.ok, false);
        assert.equal(body.code, 'badBody');
        assert.match(body.error, /body inválido: \{payslip: object, naturezas: object\}/);
      }
      const withHeader = await post(route, 'null', 'en');
      assert.equal(withHeader.status, 400, `${route} com Accept-Language`);
      const body = JSON.parse(withHeader.body);
      assert.equal(body.code, 'badBody');
      assert.match(body.error, /body inválido: \{payslip: object, naturezas: object\}/);
    }
  } finally { await stop(); }
});

test('POST /api/holerite/natureza e /banco exigem sessão e corpo válido', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const route of ['/api/holerite/natureza', '/api/holerite/banco']) {
      assert.equal((await req(port, route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401, route);
    }
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const cookie = makeSessionCookie(createSession());
    const post = (/** @type {string} */ route, /** @type {object=} */ body) => req(port, route, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post('/api/holerite/natureza', { codigo: 1 })).status, 400);
    assert.equal((await post('/api/holerite/banco', {})).status, 400);
    const unknown = await post('/api/holerite/natureza', { codigo: '9999', natureza: 'outro' });
    assert.equal(unknown.status, 422);
    assert.equal(JSON.parse(unknown.body).ok, false);
  } finally { await stop(); }
});

// ─── GET /sobre ───────────────────────────────────────────────────────────────

test('GET /sobre sem auth retorna 200 (shell público; /api/* impõe auth)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/sobre');
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

test('GET /sobre com sessão válida retorna 200', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/sobre', { headers: { cookie } });
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

// ─── POST /api/download-budget ────────────────────────────────────────────────

test('POST /api/download-budget sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/download-budget', { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/download-budget usa o re-download transacional e libera o gate', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const events = [];
  await withActual({
    redownloadBudget: async () => { events.push('redownload'); },
  }, async () => {
    const { port, stop } = await startTestServer();
    try {
      const token  = createSession();
      const cookie = makeSessionCookie(token);
      const r = await req(port, '/api/download-budget', {
        method: 'POST',
        headers: { cookie },
      });
      assert.equal(r.status, 200);
      assert.deepEqual(JSON.parse(r.body), { ok: true });
      assert.deepEqual(events, ['redownload']);
      const release = tryAcquireSdk();
      assert.equal(typeof release, 'function');
      release();
    } finally { await stop(); }
  });
});

test('POST /api/download-budget grava o horário do download no state', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const state = require('../lib/state.js');
  state.saveState({
    lastBudgetDownload: null, budgetDownloadLastError: 'falha antiga',
    budgetDownloadLastErrorAt: '2026-11-03T22:10:00.000Z',
  });
  await withActual({
    redownloadBudget: async () => {},
  }, async () => {
    const { port, stop } = await startTestServer();
    try {
      const cookie = makeSessionCookie(createSession());
      const r = await req(port, '/api/download-budget', { method: 'POST', headers: { cookie } });
      assert.equal(r.status, 200);
    } finally { await stop(); }
  });

  const st = state.loadState();
  assert.ok(Date.now() - new Date(st.lastBudgetDownload).getTime() < 10_000, 'horário da conclusão');
  assert.equal(st.budgetDownloadLastError, null, 'sucesso limpa a falha anterior');
  assert.equal(st.budgetDownloadLastErrorAt, null);
});

test('POST /api/download-budget: falha grava a mensagem e o horário da tentativa', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const state = require('../lib/state.js');
  const ultimoSucesso = '2026-11-04T12:40:00.000Z';
  state.saveState({ lastBudgetDownload: ultimoSucesso, budgetDownloadLastError: null, budgetDownloadLastErrorAt: null });
  await withActual({
    redownloadBudget: async () => { throw new Error('servidor fora'); },
  }, async () => {
    const { port, stop } = await startTestServer();
    try {
      const cookie = makeSessionCookie(createSession());
      const r = await req(port, '/api/download-budget', { method: 'POST', headers: { cookie } });
      assert.equal(r.status, 500);
    } finally { await stop(); }
  });

  const st = state.loadState();
  assert.equal(st.lastBudgetDownload, ultimoSucesso, 'a falha não apaga o último sucesso');
  assert.equal(st.budgetDownloadLastError, 'servidor fora');
  assert.ok(Date.now() - new Date(st.budgetDownloadLastErrorAt).getTime() < 10_000, 'horário da tentativa');
});

// ─── POST /api/refresh-budget (botão único "Dados do orçamento") ─────────────

/** @param {(events: string[]) => Record<string, any>} overrides */
async function postRefresh(overrides) {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const events = [];
  const base = {
    listPluggyAccounts: () => [{ id: 'a1', name: 'Conta 1' }],
    runBankSyncForAccountId: async id => { events.push('bank:' + id); return { failed: [], newTransactions: [] }; },
    syncBudget: async () => { events.push('server-sync'); return { dryRun: false, syncPending: false }; },
    redownloadBudget: async () => { events.push('download'); },
  };
  /** @type {{status: number, body: any}} */
  let response = { status: 0, body: null };
  await withActual({ ...base, ...overrides(events) }, async () => {
    const { port, stop } = await startTestServer();
    try {
      const cookie = makeSessionCookie(createSession());
      const r = await req(port, '/api/refresh-budget', { method: 'POST', headers: { cookie } });
      response = { status: r.status, body: JSON.parse(r.body) };
    } finally { await stop(); }
  });
  return { ...response, events };
}

test('POST /api/refresh-budget sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/refresh-budget', { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/refresh-budget: bank sync, sync ao servidor e download, nessa ordem; grava os dois horários', async () => {
  const state = require('../lib/state.js');
  state.saveState({ lastPluggyImport: null, lastBudgetDownload: null, pluggyImportError: 'antiga' });
  const r = await postRefresh(() => ({}));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, status: 'ok' });
  assert.deepEqual(r.events, ['bank:a1', 'server-sync', 'download']);
  const st = state.loadState();
  assert.ok(st.lastPluggyImport, 'importação comprovada grava o horário de importação');
  assert.ok(st.lastBudgetDownload);
  assert.equal(st.pluggyImportError, null);
  const release = tryAcquireSdk();
  assert.equal(typeof release, 'function', 'libera o gate');
  release();
});

test('POST /api/refresh-budget sem conta Pluggy só baixa e não toca o horário de importação', async () => {
  const state = require('../lib/state.js');
  state.saveState({ lastPluggyImport: '2026-11-04T12:40:00.000Z' });
  const r = await postRefresh(() => ({ listPluggyAccounts: () => [] }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.events, ['download']);
  assert.equal(state.loadState().lastPluggyImport, '2026-11-04T12:40:00.000Z');
});

test('POST /api/refresh-budget com gravação pendente não baixa e responde erro identificável', async () => {
  const r = await postRefresh(() => ({ syncBudget: async () => ({ dryRun: false, syncPending: true }) }));
  assert.equal(r.status, 502);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.code, 'syncPending');
  assert.ok(!r.events.includes('download'));
});

test('POST /api/refresh-budget com falha de conta baixa, nomeia a conta e não grava horário de importação', async () => {
  const state = require('../lib/state.js');
  state.saveState({ lastPluggyImport: '2026-11-04T12:40:00.000Z' });
  const r = await postRefresh(events => ({
    runBankSyncForAccountId: async id => { events.push('bank:' + id); return { failed: [{ name: 'Conta 1' }] }; },
  }));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.code, 'partial');
  assert.deepEqual(r.body.failedAccounts, ['Conta 1']);
  assert.ok(r.events.includes('download'));
  const st = state.loadState();
  assert.equal(st.lastPluggyImport, '2026-11-04T12:40:00.000Z');
  assert.ok(st.pluggyImportError);
});

test('POST /api/refresh-budget audita uma vez as transações importadas, mesmo em êxito parcial', async () => {
  const pipeline = require('../orchestration/pipeline.js');
  const original = pipeline._registrarImportacaoManual;
  const chamadas = [];
  pipeline._registrarImportacaoManual = (txs, gatilho) => { chamadas.push({ n: txs.length, gatilho }); };
  try {
    const r = await postRefresh(events => ({
      runBankSyncForAccountId: async id => {
        events.push('bank:' + id);
        return { failed: [{ name: 'Conta 1' }], newTransactions: [{ id: 't1' }, { id: 't2' }] };
      },
    }));
    assert.equal(r.body.code, 'partial');
    assert.deepEqual(chamadas, [{ n: 2, gatilho: 'manual' }]);
  } finally { pipeline._registrarImportacaoManual = original; }
});

test('POST /api/refresh-budget responde 409 enquanto o gate do SDK está ocupado', async () => {
  const release = tryAcquireSdk();
  try {
    const r = await postRefresh(() => ({}));
    assert.equal(r.status, 409);
    assert.deepEqual(r.events, []);
  } finally { release(); }
});

test('POST /api/refresh-budget com falha no download registra a falha e responde 500', async () => {
  const state = require('../lib/state.js');
  const r = await postRefresh(() => ({ redownloadBudget: async () => { throw new Error('servidor fora'); } }));
  assert.equal(r.status, 500);
  assert.equal(r.body.ok, false);
  assert.equal(state.loadState().budgetDownloadLastError, 'servidor fora');
});

// ─── GET /api/diagnostics: horários de Sobre e do sino ────────────────────────

test('GET /api/diagnostics?view=sync publica os horários e as falhas das duas fontes', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const state = require('../lib/state.js');
  state.saveState({
    lastPluggyImport: '2026-11-04T12:40:00.000Z',
    pluggyImportError: 'pluggy fora',
    pluggyImportErrorAt: '2026-11-04T12:41:00.000Z',
    lastBudgetDownload: '2026-11-03T22:10:00.000Z',
    budgetDownloadLastError: 'servidor fora',
    budgetDownloadLastErrorAt: '2026-11-04T12:42:00.000Z',
  });

  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/diagnostics?view=sync', { headers: { cookie } });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.equal(data.uptime, undefined);
    assert.equal(data.lastPluggyImport, '2026-11-04T12:40:00.000Z');
    assert.equal(data.pluggyLastError, 'pluggy fora');
    assert.equal(data.pluggyLastErrorAt, '2026-11-04T12:41:00.000Z');
    assert.equal(data.lastBudgetDownload, '2026-11-03T22:10:00.000Z');
    assert.equal(data.budgetDownloadLastError, 'servidor fora');
    assert.equal(data.budgetDownloadLastErrorAt, '2026-11-04T12:42:00.000Z');
  } finally { await stop(); }
});

test('GET /api/diagnostics devolve null para horários e falhas ainda não registrados', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const state = require('../lib/state.js');
  state.saveState({
    lastPluggyImport: null, pluggyImportError: null, pluggyImportErrorAt: null,
    lastBudgetDownload: null, budgetDownloadLastError: null, budgetDownloadLastErrorAt: null,
  });

  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/diagnostics', { headers: { cookie } });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    for (const key of ['lastPluggyImport', 'pluggyLastError', 'pluggyLastErrorAt',
      'lastBudgetDownload', 'budgetDownloadLastError', 'budgetDownloadLastErrorAt']) {
      assert.equal(data[key], null, `${key} precisa existir como null`);
    }
  } finally { await stop(); }
});

// ─── POST /api/force-pluggy (removida) ───────────────────────────────────────

test('POST /api/force-pluggy sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/force-pluggy', { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/force-pluggy com sessão válida responde 410 explícito e não enfileira coleta', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, clearTrigger } = require('../daemon/trigger.js');
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/force-pluggy', {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(r.status, 410);
    const body = JSON.parse(r.body);
    assert.equal(body.ok, false);
    assert.equal(body.code, 'collectionRemoved');
    assert.match(body.error, /refresh-budget/);
    assert.equal(readTrigger(), null);
  } finally { await stop(); }
});

test('segundo pedido HTTP com gatilho pendente recebe 409 e o primeiro permanece', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, clearTrigger } = require('../daemon/trigger.js');
  writeParameters({
    contas: [{ id: 'abc123', rotulo: 'Test Account', papel: 'corrente', pluggy: true }],
  });
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    const cookie = makeSessionCookie(createSession());
    const post = (/** @type {string} */ route, /** @type {object=} */ body) => req(port, route, {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal((await post('/api/force-sync')).status, 200);
    const primeiro = readTrigger();
    /** @type {Array<[string, object?]>} */
    const segundos = [['/api/force-sync'], ['/api/import-account', { id: 'abc123' }]];
    for (const [route, body] of segundos) {
      const r = await post(route, body);
      assert.equal(r.status, 409, route);
      const json = JSON.parse(r.body);
      assert.equal(json.code, 'triggerBusy');
      assert.ok(json.error && !json.error.includes('triggerBusy'));
    }
    assert.deepEqual(readTrigger(), primeiro);
    clearTrigger();
  } finally { await stop(); writeParameters(); }
});

// ─── POST /api/account-sync (removida) e /api/import-account ─────────────────

test('POST /api/import-account sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/import-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'abc123' }),
    });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/account-sync removida responde 410 explícito', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/account-sync', { method: 'POST', headers: { cookie: makeSessionCookie(createSession()), 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'abc123' }) });
    assert.equal(r.status, 410);
    assert.equal(JSON.parse(r.body).code, 'collectionRemoved');
  } finally { await stop(); }
});

test('POST /api/import-account enfileira trigger account-import para conta Pluggy configurada', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, clearTrigger } = require('../daemon/trigger.js');
  writeParameters({
    contas: [
      { id: 'abc123', rotulo: 'Test Account', papel: 'corrente', pluggy: true },
      { id: 'inv001', rotulo: 'Investimentos', papel: 'investimento' },
      { id: 'eco001', rotulo: 'Economias',     papel: 'reserva' },
    ],
  });
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/import-account', {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'abc123' }),
    });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).queued, true);
    const trig = readTrigger();
    assert.equal(trig.type, 'account-import');
    assert.deepEqual(trig.args, { accountId: 'abc123' });
    clearTrigger();
  } finally { await stop(); writeParameters(); }
});

test('POST /api/import-account recusa conta não marcada como Pluggy', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  writeParameters(); // base: nenhuma conta com pluggy:true
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/import-account', {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'abc123' }),
    });
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.body).error, /não é conta Pluggy configurada/);
  } finally { await stop(); }
});

test('POST /api/import-account recusa id desconhecido e campo extra', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  writeParameters({
    contas: [{ id: 'abc123', rotulo: 'Test Account', papel: 'corrente', pluggy: true },
             { id: 'inv001', rotulo: 'Investimentos', papel: 'investimento' },
             { id: 'eco001', rotulo: 'Economias', papel: 'reserva' }],
  });
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const desconhecida = await req(port, '/api/import-account', {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'nao-existe' }),
    });
    assert.equal(desconhecida.status, 400);
    const extra = await req(port, '/api/import-account', {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'abc123', foo: 1 }),
    });
    assert.equal(extra.status, 400);
    assert.match(JSON.parse(extra.body).error, /body inválido/);
  } finally { await stop(); writeParameters(); }
});

// ─── POST /api/email-resend ──────────────────────────────────────────────────

/** @param {object} [notify] */
function writeEmailParameters(notify = {}) {
  const { baseParameters } = require('./_setup');
  const base = baseParameters();
  writeParameters({
    email: { ...base.email, smtpHost: 'smtp.example.com' },
    notify: { ...base.notify, ...notify },
  });
}

/** @param {number} port @param {string} cookie @param {object} body */
function postEmailResend(port, cookie, body) {
  return req(port, '/api/email-resend', {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST /api/email-resend sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/email-resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'daily' }),
    });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/email-resend enfileira o gatilho de cada e-mail', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, clearTrigger } = require('../daemon/trigger.js');
  writeEmailParameters();
  const { port, stop } = await startTestServer();
  const esperado = {
    morning: 'force-morning-email', daily: 'force-daily-email', weekly: 'force-weekly-email',
    monthly: 'force-monthly-email', big4: 'force-big4-email', spending: 'force-monthly-spending',
    budget: 'force-budget-email', annual: 'force-annual-review-email',
  };
  try {
    const cookie = makeSessionCookie(createSession());
    for (const [email, tipo] of Object.entries(esperado)) {
      clearTrigger();
      const r = await postEmailResend(port, cookie, { email });
      assert.equal(r.status, 200, email);
      const pending = readTrigger();
      assert.deepEqual(JSON.parse(r.body), { ok: true, queued: true, id: pending?.id });
      assert.equal(pending?.type, tipo, email);
    }
    clearTrigger();
  } finally { await stop(); writeParameters(); }
});

test('POST /api/email-resend recusa id desconhecido, tipo errado e campo extra', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, clearTrigger } = require('../daemon/trigger.js');
  writeEmailParameters();
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    const cookie = makeSessionCookie(createSession());
    for (const body of [{ email: 'errors' }, { email: 'toString' }, { email: 1 }, {}, { email: 'daily', foo: 1 }]) {
      const r = await postEmailResend(port, cookie, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(JSON.parse(r.body).error, /body inválido/);
    }
    assert.equal(readTrigger(), null, 'pedido recusado não enfileira nada');
  } finally { await stop(); writeParameters(); }
});

test('POST /api/email-resend com corpo que não é objeto responde 400', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    for (const body of [null, [], 'daily', 1]) {
      const r = await postEmailResend(port, cookie, /** @type {any} */ (body));
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  } finally { await stop(); }
});

test('recusas do reenvio saem com errorKey e no idioma da instalação', async () => {
  const config = require('../config/config.js');
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { writeTrigger, clearTrigger } = require('../daemon/trigger.js');
  const original = { ...config.localization };
  const { port, stop } = await startTestServer();
  const casos = [
    ['resendNoSmtp', () => writeParameters(), /não está configurado/, /not set up/],
    ['resendChannelOff', () => writeEmailParameters({ daily: 'off' }),
      /desligado em Configuração/, /turned off in Settings/],
    ['resendQueueBusy', () => { writeEmailParameters(); writeTrigger('import-pluggy'); },
      /outra ação ainda está na fila/, /another action is still queued/],
  ];
  try {
    const cookie = makeSessionCookie(createSession());
    for (const [chave, preparar, pt, en] of /** @type {any[]} */ (casos)) {
      for (const [locale, texto] of [['pt-BR', pt], ['en', en]]) {
        clearTrigger();
        preparar();
        Object.assign(config.localization, { firstAccess: false, locale });
        const r = await postEmailResend(port, cookie, { email: 'daily' });
        const body = JSON.parse(r.body);
        assert.equal(r.status, 409, chave);
        assert.equal(body.errorKey, 'sobre:http.' + chave);
        assert.match(body.error, texto, locale);
      }
    }
  } finally {
    clearTrigger();
    Object.assign(config.localization, original);
    await stop();
    writeParameters();
  }
});

test('POST /api/email-resend sem SMTP responde 409 e não enfileira', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, clearTrigger } = require('../daemon/trigger.js');
  writeParameters(); // base: smtpHost vazio
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    const r = await postEmailResend(port, makeSessionCookie(createSession()), { email: 'daily' });
    assert.equal(r.status, 409);
    assert.match(JSON.parse(r.body).error, /envio de e-mail não está configurado/);
    assert.equal(readTrigger(), null);
  } finally { await stop(); }
});

test('POST /api/email-resend com o canal do e-mail desligado responde 409', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, clearTrigger } = require('../daemon/trigger.js');
  writeEmailParameters({ weekly: 'off' });
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    const r = await postEmailResend(port, makeSessionCookie(createSession()), { email: 'weekly' });
    assert.equal(r.status, 409);
    assert.match(JSON.parse(r.body).error, /desligado em Configuração › Notificações/);
    assert.equal(readTrigger(), null);
  } finally { await stop(); writeParameters(); }
});

test('POST /api/email-resend com gatilho pendente responde 409 e preserva o pendente', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { readTrigger, writeTrigger, clearTrigger } = require('../daemon/trigger.js');
  writeEmailParameters();
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    writeTrigger('import-pluggy');
    const r = await postEmailResend(port, makeSessionCookie(createSession()), { email: 'daily' });
    assert.equal(r.status, 409);
    assert.match(JSON.parse(r.body).error, /outra ação ainda está na fila/);
    assert.equal(readTrigger()?.type, 'import-pluggy');
    clearTrigger();
  } finally { await stop(); writeParameters(); }
});

// ─── Revisão manual de categorização ─────────────────────────────────────────

test('GET /api/uncategorized-suggestions sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/uncategorized-suggestions');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/apply-categorization sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/apply-categorization', { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/apply-categorization com items vazio retorna 400', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/apply-categorization', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).ok, false);
  } finally { await stop(); }
});

// ─── Revisão manual de beneficiário (payee) ──────────────────────────────────

test('GET /api/payee-suggestions sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/payee-suggestions');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/apply-payee sem auth retorna 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/apply-payee', { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/apply-payee com items vazio retorna 400', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/apply-payee', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).ok, false);
  } finally { await stop(); }
});

test('POST /api/apply-payee filtra items com payeeName vazio → 400', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/apply-payee', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ id: 't1', payeeName: '   ' }] }),
    });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).ok, false);
  } finally { await stop(); }
});

// ─── New page routes — shell público (dados via /api/* seguem exigindo auth) ──

test('GET /contas sem auth retorna 200 (shell público; /api/* impõe auth)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/contas');
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

test('GET /plano sem auth retorna 200 (shell público; /api/* impõe auth)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/plano');
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

test('GET /relatorios sem auth retorna 200 (shell público; /api/* impõe auth)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/relatorios');
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

test('GET /tags sem auth retorna 200 (shell público; /api/* impõe auth)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/tags');
    assert.equal(r.status, 200);
  } finally { await stop(); }
});

test('GET /api/tags e /api/tags/resumo retornam 401 sem autenticação', async () => {
  const { port, stop } = await startTestServer();
  try {
    assert.equal((await req(port, '/api/tags')).status, 401);
    assert.equal((await req(port, '/api/tags/resumo?tag=viagem')).status, 401);
  } finally { await stop(); }
});

test('GET /categorias e GET /csp redirecionam 301 para /plano', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const path of ['/categorias', '/csp']) {
      const r = await req(port, path);
      assert.equal(r.status, 301);
      assert.equal(r.headers.location, '/plano');
    }
  } finally { await stop(); }
});

test('GET /api/contas retorna 401 sem auth', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/contas');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/contas/extrato exige auth e entrega a página pedida (parâmetros saneados)', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    assert.equal((await req(port, '/api/contas/extrato?account=a1')).status, 401);
    const calls = [];
    await withActual({
      fetchAccountStatementPage: (...args) => { calls.push(args); return { month: args[0], accountId: args[1], revision: 'r1', nextCursor: 'c2', transactions: [{ id: 'x' }] }; },
    }, async () => {
      const cookie = makeSessionCookie(createSession());
      const ok = await req(port, '/api/contas/extrato?month=2026-05&account=a1&cursor=abc&limit=20', { headers: { cookie } });
      assert.equal(ok.status, 200);
      const body = JSON.parse(ok.body);
      assert.equal(body.ok, true);
      assert.equal(body.revision, 'r1');
      assert.equal(body.nextCursor, 'c2');
      assert.deepEqual(calls[0].slice(0, 4), ['2026-05', 'a1', 'abc', 20]);
      const bad = await req(port, '/api/contas/extrato?month=2026-05', { headers: { cookie } });
      assert.equal(bad.status, 400, 'sem conta: pedido inválido');
    });
  } finally { await stop(); }
});

test('GET /api/plano retorna 401 sem auth', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/plano');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/mes retorna 401 sem auth', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/mes');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/mes não repete a projeção nem expõe budgetSemantics', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const projection = {
    total: { income: 0, expense: 20000, net: -20000 },
    byDay: new Map([[8, { income: 0, expense: 20000 }]]),
  };
  await withActual({
    fetchDailyTimeline: () => ({ days: [], projection }),
    fetchExpenseFlowForMonth: () => null,
    fetchMonthSummary: () => null,
  }, async () => {
    const { port, stop } = await startTestServer();
    try {
      const cookie = makeSessionCookie(createSession());
      const response = await req(port, '/api/mes?month=' + _currentMonth(), { headers: { cookie } });
      assert.equal(response.status, 200);
      const body = JSON.parse(response.body);
      assert.equal('projecaoMes' in body, false);
      assert.equal('budgetSemantics' in body, false);
      assert.equal('projection' in body.timeline, false);
      assert.equal(body.incomplete, undefined);
    } finally {
      await stop();
    }
  });
});

test('GET /api/relatorios/historico retorna 401 sem autenticação', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/relatorios/historico');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/relatorios/historico autenticado propaga mês real e usa atual em texto/00/13', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const calls = [];
  await withActual({
    fetchHistoricoCompleto: (...args) => {
      calls.push(['historico', ...args]);
      return { meses: [], grade: { label: '', months: [], incomeSources: [], buckets: [] } };
    },
    fetchXfersFlowHistory: (...args) => { calls.push(['xfers', ...args]); return []; },
    fetchCashBalanceHistory: () => [],
    fetchReservaBalanceHistory: () => [],
    computeSpendConcentration: () => null,
    computeSpendTrend: () => null,
    fetchTodaySchedules: async () => [],
    fetchOverdueSchedules: async () => [],
    fetchPendingMonthSchedules: () => [],
    fetchScheduleCategories: () => ({}),
  }, async () => {
    const { port, stop } = await startTestServer();
    try {
      const cookie = makeSessionCookie(createSession());
      const valid = await req(port, '/api/relatorios/historico?month=2026-04', { headers: { cookie } });
      const invalid = await req(port, '/api/relatorios/historico?month=invalido', { headers: { cookie } });
      const zero = await req(port, '/api/relatorios/historico?month=2026-00', { headers: { cookie } });
      const thirteen = await req(port, '/api/relatorios/historico?month=2026-13', { headers: { cookie } });
      assert.equal(valid.status, 200);
      assert.equal(invalid.status, 200);
      assert.equal(zero.status, 200);
      assert.equal(thirteen.status, 200);
      // Os três inválidos caem no último mês fechado: mesma chave canônica,
      // mesma resposta, calculada uma vez.
      const fechado = _canonicalHistoricoMonth(_currentMonth());
      assert.deepEqual(calls, [
        ['historico', 12, '2026-04'],
        ['xfers', 12, '2026-04'],
        ['historico', 12, fechado],
        ['xfers', 12, fechado],
      ]);
      assert.equal(zero.body, invalid.body);
      assert.equal(thirteen.body, invalid.body);
    } finally { await stop(); }
  });
});

test('GET /api/horizonte retorna 401 sem autenticação', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/horizonte');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/horizonte com sessão válida retorna 200 ou 500', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/horizonte', { headers: { cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    const body = JSON.parse(r.body);
    assert.ok('ok' in body);
  } finally { await stop(); }
});

test('GET /api/alertas retorna 401 sem autenticação', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/alertas');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/alertas com sessão válida entrega os fatos do sino ou erro 500', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/alertas', { headers: { cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    const body = JSON.parse(r.body);
    assert.ok('ok' in body);
    if (r.status === 200) for (const key of ['creditEnd', 'credit', 'pendencias', 'uncategorized']) assert.ok(key in body, key);
  } finally { await stop(); }
});

// ─── GET /api/month-range ───────────────────────────────────────────────────

test('GET /api/month-range retorna 401 sem autenticação', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/month-range');
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('GET /api/month-range com sessão válida retorna 200 ou 500', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/month-range', { headers: { cookie } });
    assert.ok([200, 500].includes(r.status), `status inesperado: ${r.status}`);
    const body = JSON.parse(r.body);
    assert.ok('ok' in body);
    if (body.ok) {
      assert.match(body.min, /^\d{4}-\d{2}$/);
      assert.match(body.max, /^\d{4}-\d{2}$/);
    }
  } finally { await stop(); }
});

// ─── Service Worker ─────────────────────────────────────────────────────────
test('GET /sw.js retorna JavaScript com MIME correto', async () => {
  const { port, stop } = await startTestServer();
  try {
    var r = await req(port, '/sw.js');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /javascript/);
    assert.ok(r.body.includes('self.addEventListener'), 'SW file has expected content');
  } finally { await stop(); }
});

test('GET /sw.js injeta o token de assets (versão + hash) no CACHE_NAME', async () => {
  const { port, stop } = await startTestServer();
  try {
    const token = require('../daemon/http.js')._assetToken();
    assert.ok(token.startsWith(require('../package.json').version + '-'), token);
    var r = await req(port, '/sw.js');
    assert.equal(r.status, 200);
    assert.ok(r.body.includes(`actualplus-${token}`), `CACHE_NAME deve conter ${token}`);
    assert.ok(!r.body.includes('__VERSION__'), 'placeholder __VERSION__ não deve aparecer no output');
  } finally { await stop(); }
});

test('GET /sw.js NÃO precacheia d3 (Fase D — d3 removido do frontend)', async () => {
  const { port, stop } = await startTestServer();
  try {
    var r = await req(port, '/sw.js');
    assert.equal(r.status, 200);
    assert.ok(!r.body.includes('d3.min.js'), 'sw.js ainda precacheia d3.min.js');
    assert.ok(!r.body.includes('d3-sankey.min.js'), 'sw.js ainda precacheia d3-sankey.min.js');
  } finally { await stop(); }
});

test('GET /login injeta os splash links iOS a partir de IOS_SPLASH (fonte única)', async () => {
  // login.html não pode hardcodar a lista (divergia de splash-devices.js);
  // o servidor injeta via <!--IOS_SPLASH--> como já faz com <!--ICON_SPRITE-->.
  const loginHtml = fs.readFileSync(path.join(__dirname, '..', 'web', 'login.html'), 'utf8');
  assert.ok(loginHtml.includes('<!--IOS_SPLASH-->'), 'login.html sem placeholder <!--IOS_SPLASH-->');
  assert.ok(!loginHtml.includes('apple-touch-startup-image'), 'login.html ainda hardcoda splash links');

  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/login');
    assert.equal(r.status, 200);
    const count = (r.body.match(/apple-touch-startup-image/g) || []).length;
    assert.equal(count, IOS_SPLASH.length, `esperava ${IOS_SPLASH.length} splash links, achou ${count}`);
    for (const d of IOS_SPLASH) {
      assert.ok(r.body.includes(`splash-${d.name}.png`), `falta splash-${d.name}.png no /login servido`);
      assert.ok(r.body.includes(`device-width: ${d.width}px`), `falta media query do device ${d.name}`);
    }
    assert.ok(!r.body.includes('<!--IOS_SPLASH-->'), 'placeholder <!--IOS_SPLASH--> não foi substituído');
  } finally { await stop(); }
});

// ─── Perfil financeiro Open Finance — privacidade no HTTP ────────────────────

// Adversarial: mesmo se um bug futuro fizer `financialProfileStore.read()`
// devolver um documento corrompido (fora do schema que `financial-profile-
// store.js` valida na escrita/leitura), a única linha de defesa real para o
// HTTP é `publicFinancialProfile` — sua allowlist explícita de campos. Este
// teste substitui `read()` para simular exatamente esse cenário: um
// `pluggyAccountId` e três strings sensíveis presos ao perfil bruto. Se
// qualquer rota um dia passar a serializar o documento cru em vez de projetar
// pela allowlist, é aqui que quebra.
test('nenhuma rota autenticada vaza UUID Pluggy ou PII do perfil financeiro', async () => {
  const { financialProfileStore } = require('../actual/financial-profile-store.js');
  const originalRead = financialProfileStore.read;
  financialProfileStore.read = () => ({
    schemaVersion: 1,
    accounts: {
      abc123: {
        profile: {
          schemaVersion: 1,
          actualAccountId: 'abc123',
          pluggyAccountId: 'pluggy-secret-uuid',
          collectedAt: new Date().toISOString(),
          sourceUpdatedAt: new Date().toISOString(),
          source: 'pluggy',
          kind: 'bank',
          currency: 'BRL',
          owner: 'Nome Completo do Titular',
          taxNumber: '00000000000',
          cardNumber: '4111111111111111',
          overdraft: { contracted: 1000000, used: 500000, unarranged: 0 },
          creditCard: null,
        },
        lastAttemptAt: new Date().toISOString(),
        lastAttemptState: 'success',
      },
    },
  });

  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());

    for (const route of ['/api/dashboard', '/api/contas', '/api/config']) {
      const response = await req(port, route, { headers: { cookie } });
      assert.equal(response.body.includes('pluggy-secret-uuid'), false, route);
      assert.equal(response.body.includes('00000000000'), false, route);
      assert.equal(response.body.includes('4111111111111111'), false, route);
    }

    // Não-vacuidade: /api/config não depende de SQLite (ledgerBalances vem
    // vazio ali), então este é o caso em que o teste acima realmente exercita
    // a serialização do perfil, e não só a ausência de erro.
    const config = await req(port, '/api/config', { headers: { cookie } });
    assert.equal(config.status, 200);
    const body = JSON.parse(config.body);
    assert.equal(body.financialProfiles.abc123.overdraft.contracted, 1000000);
    assert.equal('pluggyAccountId' in body.financialProfiles.abc123, false);
  } finally {
    financialProfileStore.read = originalRead;
    await stop();
  }
});

test('GET /api/config inclui identityCandidates, view mascarada', async () => {
  const { identityStore } = require('../actual/identity-store.js');
  const { candidateId } = require('../actual/identity.js');
  const original = identityStore.read;
  const id = candidateId('22222222222');
  identityStore.read = () => ({
    schemaVersion: 1,
    candidates: {
      [id]: {
        digits: '22222222222', documentType: 'CPF', institutionNames: ['CEF'], itemIds: ['item-1'],
        firstSeenAt: '2026-08-25T00:00:00.000Z', lastSeenAt: '2026-08-25T00:00:00.000Z',
        dismissed: false, dismissedAt: null,
      },
    },
    items: {},
  });
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/config', { headers: { cookie } });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.deepEqual(body.identityCandidates, [{ id, documentType: 'CPF', masked: '•••••••••22', institutionNames: ['CEF'] }]);
    assert.equal(r.body.includes('22222222222'), false);
  } finally { identityStore.read = original; await stop(); }
});

test('POST /api/identity-confirm: id desconhecido recusa com 400', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/identity-confirm', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'inexistente' }),
    });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).ok, false);
  } finally { await stop(); }
});

test('POST /api/identity-confirm: campo extra no corpo é recusado', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/identity-confirm', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'abc', digits: '22222222222' }),
    });
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

test('POST /api/identity-confirm: id válido escreve em autotransferencia.documentos e some do GET /api/config', async () => {
  writeParameters();
  const { identityStore } = require('../actual/identity-store.js');
  const { candidateId } = require('../actual/identity.js');
  const { loadParameters } = require('../lib/parameters.js');
  const id = candidateId('22222222222');
  identityStore.mergeBatch({
    attemptedAt: new Date().toISOString(),
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  const { port, stop } = await startTestServer();
  try {
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/identity-confirm', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ id }),
    });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
    assert.deepEqual(loadParameters().data.autotransferencia.documentos, ['22222222222']);
    const config = await req(port, '/api/config', { headers: { cookie } });
    assert.deepEqual(JSON.parse(config.body).identityCandidates, []);
  } finally { identityStore.remove(id); await stop(); }
});

test('POST /api/identity-dismiss: id válido remove da lista e não ressurge', async () => {
  const { identityStore } = require('../actual/identity-store.js');
  const { candidateId } = require('../actual/identity.js');
  const id = candidateId('22222222222');
  identityStore.mergeBatch({
    attemptedAt: new Date().toISOString(),
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  const { port, stop } = await startTestServer();
  try {
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/identity-dismiss', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ id }),
    });
    assert.equal(r.status, 200);
    const config = await req(port, '/api/config', { headers: { cookie } });
    assert.deepEqual(JSON.parse(config.body).identityCandidates, []);
  } finally { identityStore.remove(id); await stop(); }
});

// Mesma técnica adversarial da anterior, para os dois caches novos do P1
// (consentHealthStore/billsStore): simula um `.read()` corrompido/futuro que
// devolve um campo estranho preso ao documento — sem passar por
// `normalizeConsentStatus`/`normalizeBill`, que são as allowlists reais.
test('nenhuma rota autenticada vaza UUID Pluggy ou CPF dos caches de consentimento/fatura', async () => {
  const { consentHealthStore } = require('../actual/consent-health-store.js');
  const { billsStore } = require('../actual/bills-store.js');
  const { loansStore } = require('../actual/loans-store.js');
  const { identityStore } = require('../actual/identity-store.js');
  const originalConsentRead = consentHealthStore.read;
  const originalBillsRead = billsStore.read;
  const originalLoansRead = loansStore.read;
  const originalIdentityRead = identityStore.read;
  consentHealthStore.read = () => ({
    schemaVersion: 1,
    items: {
      'item-1': {
        status: {
          itemId: 'item-1', institutionName: 'CEF', state: 'connected',
          products: ['ACCOUNTS'], expiresAt: null, revokedAt: null,
          sourceUpdatedAt: new Date().toISOString(),
          pluggyAccountUuid: 'uuid-pluggy-secreto', ownerTaxNumber: '00000000000',
        },
        lastAttemptAt: new Date().toISOString(), lastAttemptState: 'success',
      },
    },
  });
  billsStore.read = () => ({
    schemaVersion: 1,
    accounts: {
      visa: {
        bills: [{
          id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10',
          totalAmount: 20678, minimumPaymentAmount: 4000, totalInstallments: 1,
          payments: [], paidAmount: 0, remainingAmount: 20678,
          pluggyAccountId: 'uuid-pluggy-secreto', cardNumber: '4111111111111111',
        }],
        lastAttemptAt: new Date().toISOString(), lastAttemptState: 'success',
      },
    },
  });
  loansStore.read = () => ({
    schemaVersion: 1,
    items: {
      'item-1': {
        loans: [{
          id: 'IPOC-1', itemId: 'item-1', institutionName: 'CEF', type: 'FINANCING',
          originalAmount: 2500000000, outstandingBalance: 1800000000, cet: 12.5, interestRate: 0.89,
          termMonths: 360, installmentsPaid: 24, installmentsRemaining: 336, installmentsOverdue: 0,
          contractDate: '2024-01-15', dueDate: '2026-09-10',
          ownerTaxNumber: '00000000000',
        }],
        lastAttemptAt: new Date().toISOString(), lastAttemptState: 'success',
      },
    },
  });
  identityStore.read = () => ({
    schemaVersion: 1,
    candidates: {
      'cand-1': {
        digits: '66666666666', documentType: 'CPF', institutionNames: ['CEF'], itemIds: ['item-1'],
        firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(),
        dismissed: false, dismissedAt: null,
      },
    },
    items: {},
  });

  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    for (const route of ['/api/dashboard', '/api/contas', '/api/config']) {
      const response = await req(port, route, { headers: { cookie } });
      assert.equal(response.body.includes('uuid-pluggy-secreto'), false, route);
      assert.equal(response.body.includes('00000000000'), false, route);
      assert.equal(response.body.includes('4111111111111111'), false, route);
      assert.equal(response.body.includes('66666666666'), false, route);
    }
  } finally {
    consentHealthStore.read = originalConsentRead;
    billsStore.read = originalBillsRead;
    loansStore.read = originalLoansRead;
    identityStore.read = originalIdentityRead;
    await stop();
  }
});

test('CSP header inclui worker-src', async () => {
  const { port, stop } = await startTestServer();
  try {
    var r = await req(port, '/login');
    assert.equal(r.status, 200);
    assert.ok(r.headers['content-security-policy'].includes("worker-src 'self'"));
  } finally { await stop(); }
});

// ─── _getAccountType ──────────────────────────────────────────────────────────

test('_getAccountType: creditCard match (case-insensitive)', () => {
  const cfg = require('../config/config').actualBudget;
  const origCC = cfg.creditCardAccounts;
  cfg.creditCardAccounts = ['Conta B Fatura'];
  assert.equal(_getAccountType('conta b fatura'), 'creditCard');
  cfg.creditCardAccounts = origCC;
});

test('_getAccountType: loan match', () => {
  const cfg = require('../config/config').actualBudget;
  const origLoan = cfg.loanAccounts;
  cfg.loanAccounts = ['Financiamento Exemplo'];
  assert.equal(_getAccountType('Financiamento Exemplo'), 'loan');
  cfg.loanAccounts = origLoan;
});

test('_getAccountType: investment match', () => {
  const cfg = require('../config/config').actualBudget;
  const origInv = cfg.investmentAccountName;
  cfg.investmentAccountName = 'Investimentos';
  assert.equal(_getAccountType('Investimentos'), 'investment');
  cfg.investmentAccountName = origInv;
});

test('_getAccountType: savings match', () => {
  const cfg = require('../config/config').actualBudget;
  const origSav = cfg.savingsAccountName;
  cfg.savingsAccountName = 'Economias';
  assert.equal(_getAccountType('Economias'), 'savings');
  cfg.savingsAccountName = origSav;
});

test('_getAccountType: defaults to checking for unknown name', () => {
  assert.equal(_getAccountType('Conta Corrente XYZ'), 'checking');
});

test('bootstrap autenticado só expõe versão, build e preferências da casca', async () => {
  const { port, stop } = await startTestServer();
  try {
    assert.equal((await req(port, '/api/bootstrap')).status, 401);
    const Cookie = await login(port);
    const get = route => req(port, route, { headers: { Cookie } });
    const r = await get('/api/bootstrap');
    assert.equal(r.status, 200);
    const { version, build, localization, sarcasmo } = JSON.parse((await get('/api/diagnostics')).body);
    assert.deepEqual(JSON.parse(r.body), { version, build, localization, sarcasmo });
  } finally { await stop(); }
});

test('partial para cliente que renderiza template omite o HTML redundante', async () => {
  const { port, stop } = await startTestServer();
  try {
    const Cookie = await login(port);
    const r = await req(port, '/api/page/configuracao', { headers: { Cookie, 'X-Page-Template': '1' } });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(typeof body.template, 'string');
    assert.equal(body.html, undefined);
  } finally { await stop(); }
});

test('poll por ID encontra o próprio resultado mesmo após outro gatilho concluir', async () => {
  const { clearTrigger, markTriggerDone } = require('../daemon/trigger.js');
  const { port, stop } = await startTestServer();
  try {
    clearTrigger();
    const cookie = await login(port);
    const post = () => req(port, '/api/force-sync', { method: 'POST', headers: { cookie } });
    const poll = async id => JSON.parse((await req(port, '/api/trigger-status?id=' + id, { headers: { cookie } })).body);
    const first = JSON.parse((await post()).body).id;
    assert.match(first, /^[a-f0-9]{16}$/);
    assert.equal((await poll(first)).active, true);
    markTriggerDone(first, { status: 'ok', durationMs: 1 });
    const second = JSON.parse((await post()).body).id;
    assert.notEqual(first, second);
    assert.equal((await poll(first)).lastResult.status, 'ok');
    markTriggerDone(second, { status: 'error', durationMs: 2 });
    assert.equal((await poll(first)).lastResult.status, 'ok');
    assert.equal((await poll(second)).lastResult.status, 'error');
    assert.equal((await poll('ffffffffffffffff')).lastResult, null);
    assert.equal((await req(port, '/api/trigger-status?id=curto', { headers: { cookie } })).status, 400);
    assert.equal((await req(port, '/api/trigger-status?id=', { headers: { cookie } })).status, 400);
  } finally { clearTrigger(); await stop(); }
});

test('poll legado sem id preserva o contrato antigo durante a transição', async () => {
  const { clearTrigger, markTriggerDone, TRIGGER_DONE_FILE } = require('../daemon/trigger.js');
  const { port, stop } = await startTestServer();
  const removeDone = () => { try { fs.unlinkSync(TRIGGER_DONE_FILE); } catch {} };
  try {
    clearTrigger();
    removeDone();
    const cookie = await login(port);
    const legacy = () => req(port, '/api/trigger-status', { headers: { cookie } });
    const accepted = await req(port, '/api/force-sync', { method: 'POST', headers: { cookie } });
    const id = JSON.parse(accepted.body).id;
    const pending = await legacy();
    assert.equal(pending.status, 200);
    assert.equal(pending.headers['cache-control'], 'no-store');
    const pendingBody = JSON.parse(pending.body);
    assert.equal(pendingBody.active, true);
    assert.equal(pendingBody.type, 'force-sync');
    assert.equal(typeof pendingBody.requestedAt, 'string');
    assert.equal(pendingBody.lastResult, undefined);
    markTriggerDone(id, { status: 'ok', durationMs: 1 });
    const done = await legacy();
    assert.equal(done.status, 200);
    assert.equal(done.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(done.body), { active: false, lastResult: { status: 'ok', durationMs: 1 } });
    assert.equal((await req(port, '/api/trigger-status')).status, 401, 'sem id continua exigindo autenticação');
  } finally { clearTrigger(); removeDone(); await stop(); }
});
