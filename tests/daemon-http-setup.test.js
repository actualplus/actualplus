// tests/daemon-http-setup.test.js
'use strict';
const fs   = require('fs');
const os   = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `http-setup-${process.pid}-`));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { writeParameters, baseParameters } = require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { startTestServer, req, login } = require('./_http-helpers.js');
const actual = require('../actual');

/** Config inválida: namespaces vazios ⇒ validação falha ⇒ setupNeeded. */
function configInvalida() {
  return { actual: {}, contas: [], categorias: { investimento: '', reserva: '' } };
}

/**
 * Substitui exportações da fachada `actual` durante `fn` (mesmo padrão de
 * tests/daemon-http.test.js) — aqui para o probeDb do /api/health, que não tem
 * banco real no cache dir do teste.
 * @param {Record<string, any>} overrides
 * @param {() => Promise<any>} fn
 * @returns {Promise<any>}
 */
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

function postJson(port, cookie, pathname, corpo) {
  const body = JSON.stringify(corpo);
  return req(port, pathname, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
}

test.afterEach(() => { writeParameters(); });

test('primeiro setup usa sugestão temporária, salva idioma explicitamente e mantém preferência após restart', async () => {
  const { parametersFile, baseParameters } = require('./_setup');
  const config = require('../config/config.js');
  const { createLocaleContext } = require('../lib/i18n.js');
  const model = require('../web/setup-model.js').createForLocale(createLocaleContext('en'));
  fs.rmSync(parametersFile(), { force: true });
  require('./_documentos').tamper('installation', JSON.stringify({ version: 1, locale: 'pt-BR', firstAccess: true }));
  config.reloadParameters();
  assert.equal(config.localization.firstAccess, true);
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const headers = { Cookie: cookie, 'Accept-Language': 'en-US' };
    const shell = await req(port, '/setup', { headers });
    assert.match(shell.body, /<html lang="en">/);
    assert.match(shell.body, /<h1 class="setup-title">Initial setup<\/h1>/);
    assert.match(shell.body, /<template id="locale-page-source">[\s\S]*?\{\{setup:heading\}\}[\s\S]*?<\/template>/);
    const renderedShell = shell.body.replace(/<template id="locale-page-source">[\s\S]*?<\/template>/, '');
    assert.doesNotMatch(renderedShell, /\{\{setup:/);
    const partial = JSON.parse((await req(port, '/api/page/setup', { headers })).body);
    assert.match(partial.html, /Initial setup/);
    const payload = JSON.parse((await req(port, '/api/config', { headers })).body);
    assert.deepEqual(payload.localization, { locale: 'en', firstAccess: true });
    assert.equal(fs.existsSync(parametersFile()), false, 'sugestão não grava parâmetros');
    const document = model.buildDoc(payload, model.initialState({ values: baseParameters() }), payload.keepSentinel);
    document.actual.password = 'synthetic-password';
    const body = JSON.stringify(document);
    const saved = await req(port, '/api/config', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body });
    assert.equal(saved.status, 200);
    assert.equal(JSON.parse(saved.body).locale, 'en');
    config.reloadParameters();
    assert.deepEqual(config.localization, { locale: 'en', firstAccess: false });
    const editor = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie, 'Accept-Language': 'pt-BR' } })).body);
    assert.equal(editor.values.localization.locale, 'en');
    assert.equal(editor.localization.locale, 'en', 'navegador não substitui preferência salva');
  } finally { await stop(); }
});

test('POST /api/setup/test-connection exige sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/setup/test-connection', { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('com config válida o endpoint recusa (400): a conexão já está configurada', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://t.local', password: 'x', budgetId: 'b' });
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

test('com tick em andamento devolve 409', async () => {
  writeParameters(configInvalida());
  const daemon = require('../daemon/daemon.js');
  daemon._setTickInProgress(true);
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://t.local', password: 'x', budgetId: 'b' });
    assert.equal(r.status, 409);
  } finally {
    daemon._setTickInProgress(false);
    await stop();
  }
});

test('probe ok devolve o catálogo sem gravar nada no cache dir', async () => {
  writeParameters(configInvalida());
  // O probe de verdade fala com um servidor; aqui a rota é exercitada com o
  // módulo mockado — a regra do probe é coberta em tests/setup-probe.test.js.
  const setupPath = require.resolve('../daemon/setup.js');
  const cat = { accounts: [{ id: 'a1', name: 'Conta Corrente A', offbudget: false }], categories: [], groups: [] };
  require.cache[setupPath] = /** @type {any} */ ({ id: setupPath, filename: setupPath, loaded: true,
    exports: { probeConnection: async () => ({ ok: true, catalog: cat }) } });

  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    // Snapshot DEPOIS do login: a sessão dele já está gravada no cache dir —
    // o que se prova é que a ROTA não escreve nada.
    const antes = fs.readdirSync(TMP).sort();
    const r = await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://t.local', password: 'x', budgetId: 'b' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, catalog: cat });
    assert.deepEqual(fs.readdirSync(TMP).sort(), antes, 'a rota gravou algo no cache dir');
  } finally {
    delete require.cache[setupPath];
    await stop();
  }
});

test('probe com erro devolve 200 com ok:false (o wizard mostra a mensagem)', async () => {
  writeParameters(configInvalida());
  const setupPath = require.resolve('../daemon/setup.js');
  require.cache[setupPath] = /** @type {any} */ ({ id: setupPath, filename: setupPath, loaded: true,
    exports: { probeConnection: async () => ({ ok: false, error: 'senha incorreta' }) } });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://t.local', password: 'errada', budgetId: 'b' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'senha incorreta' });
  } finally {
    delete require.cache[setupPath];
    await stop();
  }
});

// ─── Redirect de setup ───────────────────────────────────────────────────────

test('setupNeeded: visitante sem sessão é autenticado antes de acessar o wizard', async () => {
  writeParameters(configInvalida());
  const { port, stop } = await startTestServer();
  try {
    for (const pagina of ['/', '/setup', '/dashboard', '/contas', '/forecast']) {
      const r = await req(port, pagina);
      assert.equal(r.status, 302, `${pagina} respondeu ${r.status}`);
      assert.equal(r.headers.location, '/login', `${pagina} redirecionou para ${r.headers.location}`);
    }
  } finally { await stop(); }
});

test('setupNeeded: páginas redirecionam para /setup', async () => {
  writeParameters(configInvalida());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    for (const pagina of ['/', '/dashboard', '/contas', '/transacoes', '/plano', '/relatorios', '/tags', '/forecast', '/sobre']) {
      const r = await req(port, pagina, { headers: { Cookie: cookie } });
      assert.equal(r.status, 302, `${pagina} respondeu ${r.status}`);
      assert.equal(r.headers.location, '/setup', `${pagina} redirecionou para ${r.headers.location}`);
    }
  } finally { await stop(); }
});

test('setupNeeded por campo fora do assistente: sessão abre /configuracao e o PUT corrige', async () => {
  const invalido = baseParameters();
  invalido.email = { ...invalido.email, smtpPort: 'porta-invalida' };
  writeParameters(invalido);
  const { port, stop } = await startTestServer();
  try {
    const semSessao = await req(port, '/configuracao');
    assert.equal(semSessao.status, 302);
    assert.equal(semSessao.headers.location, '/login');
    const cookie = await login(port);
    const pagina = await req(port, '/configuracao', { headers: { Cookie: cookie } });
    assert.equal(pagina.status, 200);
    const corrigido = { ...invalido, email: { ...invalido.email, smtpPort: 587 } };
    const body = JSON.stringify(corrigido);
    const salvo = await req(port, '/api/config', {
      method: 'PUT',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
      body,
    });
    assert.equal(salvo.status, 200, salvo.body);
  } finally { await stop(); }
});

test('setupNeeded: /setup, /login, /api/* e /static/* NÃO redirecionam', async () => {
  writeParameters(configInvalida());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    assert.equal((await req(port, '/setup', { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await req(port, '/login')).status, 200);
    await withActual({ probeDb: () => true }, async () => {
      assert.equal((await req(port, '/api/health')).status, 200);
    });
    assert.equal((await req(port, '/static/app.js')).status, 200);
    assert.equal((await req(port, '/sw.js')).status, 200);
  } finally { await stop(); }
});

test('setupNeeded: página inexistente continua 404', async () => {
  writeParameters(configInvalida());
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/pagina-que-nao-existe', { headers: { accept: 'text/html' } });
    assert.equal(r.status, 404);
  } finally { await stop(); }
});

test('instalação configurada: /setup continua acessível e mostra o estado concluído', async () => {
  // O wizard precisa continuar servindo /setup com a config válida: é para cá
  // que o pós-primeira-senha redireciona e que a própria página recarrega ao
  // salvar com outro idioma. Quem decide o estado concluído é o `_done` do
  // cliente, não um 302 no servidor.
  writeParameters();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/setup', { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    assert.match(r.body, /id="setup-card"/);
    assert.equal((await req(port, '/configuracao', { headers: { Cookie: cookie } })).status, 200);
  } finally { await stop(); }
});

test('config válida: nenhum redirect', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/', { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.location, undefined);
    const legacy = await req(port, '/dashboard', { headers: { Cookie: cookie } });
    assert.equal(legacy.status, 301);
    assert.equal(legacy.headers.location, '/');
  } finally { await stop(); }
});

// ─── force-sync ──────────────────────────────────────────────────────────────

test('POST /api/force-sync exige sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/api/force-sync', { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/force-sync escreve o trigger que o daemon consome', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/force-sync', { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    const trigger = JSON.parse(fs.readFileSync(path.join(TMP, 'trigger.json'), 'utf8'));
    assert.deepEqual(JSON.parse(r.body), { ok: true, queued: true, id: trigger.id });
    assert.equal(trigger.type, 'force-sync');
  } finally {
    fs.rmSync(path.join(TMP, 'trigger.json'), { force: true });
    await stop();
  }
});

test('descoberta de orçamentos reaproveita senha salva somente para o mesmo servidor', async () => {
  writeParameters({ ...configInvalida(), actual: { serverUrl: 'https://t.local', password: 'senha-salva', budgetId: '' } });
  const setupPath = require.resolve('../daemon/setup.js');
  const previous = require.cache[setupPath];
  const calls = [];
  require.cache[setupPath] = /** @type {any} */ ({ id: setupPath, filename: setupPath, loaded: true,
    exports: { probeConnection: async params => { calls.push(params); return { ok: true, budgets: [{ id: 'b1', name: 'Casa' }] }; } } });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://t.local', password: '' });
    assert.deepEqual(JSON.parse(r.body), { ok: true, budgets: [{ id: 'b1', name: 'Casa' }] });
    assert.equal(calls[0].password, 'senha-salva');
    assert.equal(calls[0].budgetId, '');
    await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://outro.local', password: '' });
    assert.equal(calls[1].password, '', 'senha salva não pode ser enviada a outro servidor');
  } finally {
    if (previous) require.cache[setupPath] = previous;
    else delete require.cache[setupPath];
    await stop();
  }
});

test('descoberta de orçamentos reaproveita a chave de API salva só para o mesmo servidor e nunca a ecoa', async () => {
  const KEY = 'actual_' + 'E'.repeat(43);
  writeParameters({ ...configInvalida(), actual: { serverUrl: 'https://t.local', apiKey: KEY, budgetId: '' } });
  const setupPath = require.resolve('../daemon/setup.js');
  const previous = require.cache[setupPath];
  const calls = [];
  require.cache[setupPath] = /** @type {any} */ ({ id: setupPath, filename: setupPath, loaded: true,
    exports: { probeConnection: async params => { calls.push(params); return { ok: true, budgets: [] }; } } });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://t.local' });
    assert.equal(calls[0].apiKey, KEY);
    assert.equal(r.body.includes(KEY), false);
    await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://outro.local' });
    assert.equal(calls[1].apiKey, '', 'chave salva não pode ser enviada a outro servidor');
    await postJson(port, cookie, '/api/setup/test-connection',
      { serverUrl: 'https://t.local', apiKey: 'actual_digitada' });
    assert.equal(calls[2].apiKey, 'actual_digitada');
    await postJson(port, cookie, '/api/setup/test-connection', { serverUrl: 'https://t.local', password: 'digitada' });
    assert.equal(calls[3].apiKey, '', 'senha digitada sem chave digitada testa a senha, não a chave salva');
    assert.equal(calls[3].password, 'digitada');
  } finally {
    if (previous) require.cache[setupPath] = previous;
    else delete require.cache[setupPath];
    await stop();
  }
});

/** Testa a conexão e salva com o mesmo estado do assistente, partindo de chave guardada. */
async function testarESalvar(digitado) {
  const KEY = 'actual_' + 'F'.repeat(43);
  writeParameters({ ...configInvalida(), actual: { serverUrl: 'https://t.local', apiKey: KEY, budgetId: '' } });
  const setupPath = require.resolve('../daemon/setup.js');
  const previous = require.cache[setupPath];
  const calls = [];
  require.cache[setupPath] = /** @type {any} */ ({ id: setupPath, filename: setupPath, loaded: true,
    exports: { probeConnection: async params => { calls.push(params); return { ok: true, budgets: [] }; } } });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const model = require('../web/setup-model.js');
    const payload = JSON.parse((await req(port, '/api/setup/config', { headers: { Cookie: cookie } })).body);
    const { baseParameters, parametersFile } = require('./_setup');
    const state = { ...model.initialState(payload), investimento: 'Investimentos', reserva: 'Economias',
      budgetId: 'b1', contas: baseParameters().contas, ...digitado };
    await postJson(port, cookie, '/api/setup/test-connection',
      { serverUrl: state.serverUrl, password: state.password, apiKey: state.apiKey });
    const body = JSON.stringify({ version: payload.version,
      values: model.buildDoc(payload, state, payload.keepSentinel) });
    const saved = await req(port, '/api/setup/config', { method: 'PUT', body,
      headers: { Cookie: cookie, 'Content-Type': 'application/json' } });
    assert.equal(saved.status, 200, saved.body);
    return { KEY, probe: calls[0], actual: JSON.parse(fs.readFileSync(parametersFile(), 'utf8')).actual };
  } finally {
    if (previous) require.cache[setupPath] = previous;
    else delete require.cache[setupPath];
    await stop();
  }
}

test('chave salva e só a senha digitada: testa a senha e o salvar remove a chave', async () => {
  const { probe, actual } = await testarESalvar({ password: 'digitada' });
  assert.deepEqual([probe.apiKey, probe.password], ['', 'digitada']);
  assert.deepEqual([actual.apiKey, actual.password], ['', 'digitada']);
});

test('servidor trocado: a chave antiga não é testada nem salva', async () => {
  const { probe, actual } = await testarESalvar({ serverUrl: 'https://outro.local', password: 'digitada' });
  assert.deepEqual([probe.apiKey, probe.password], ['', 'digitada']);
  assert.deepEqual([actual.serverUrl, actual.apiKey], ['https://outro.local', '']);
});

test('mesmo servidor e campos em branco: testa e mantém a chave salva', async () => {
  const { KEY, probe, actual } = await testarESalvar({});
  assert.equal(probe.apiKey, KEY);
  assert.equal(actual.apiKey, KEY);
});
