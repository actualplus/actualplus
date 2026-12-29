'use strict';
// @ts-nocheck -- dublês de fetch/location do navegador num teste de Node
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'web', 'lib', 'http.js');

/** Carrega http.js com `fetch` e `location` falsos, como o navegador o faria. */
function load(fetchImpl) {
  const location = { href: '/pagina' };
  const original = { fetch: global.fetch, location: global.location };
  global.fetch = fetchImpl;
  /** @type {any} */ (global).location = location;
  delete require.cache[SRC];
  const api = require(SRC);
  return { api, location, restore() { global.fetch = original.fetch; global.location = original.location; } };
}

const resposta = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => { if (body === undefined) throw new SyntaxError('x'); return body; } });

test('apiFetch: 401 vai ao login e devolve null', async () => {
  const h = load(async () => resposta(401, { error: 'unauthorized' }));
  try {
    assert.equal(await h.api.apiFetch('/api/x'), null);
    assert.equal(h.location.href, '/login');
  } finally { h.restore(); }
});

test('apiFetch: resposta comum passa intacta e não mexe na página', async () => {
  const r = resposta(200, { ok: true });
  const h = load(async () => r);
  try {
    assert.equal(await h.api.apiFetch('/api/x'), r);
    assert.equal(h.location.href, '/pagina');
  } finally { h.restore(); }
});

test('apiJson: devolve o corpo e envia JSON só fora do GET', async () => {
  const chamadas = [];
  const h = load(async (url, init) => { chamadas.push({ url, init }); return resposta(200, { ok: true, v: 1 }); });
  try {
    assert.deepEqual(await h.api.apiJson('/api/a', { body: { x: 1 } }), { ok: true, v: 1 });
    assert.equal(chamadas[0].init.body, undefined, 'GET não leva corpo');
    await h.api.apiPost('/api/b', { x: 1 });
    assert.equal(chamadas[1].init.method, 'POST');
    assert.equal(chamadas[1].init.headers['Content-Type'], 'application/json');
    assert.equal(chamadas[1].init.body, '{"x":1}');
  } finally { h.restore(); }
});

test('apiFetch: 401 aguarda a invalidação compartilhada antes de redirecionar', async () => {
  const h = load(async () => resposta(401, { error: 'unauthorized' }));
  let liberar = () => {};
  let chamadas = 0;
  /** @type {any} */ (global).handleUnauthorized = () => {
    chamadas++;
    return new Promise(resolve => { liberar = () => { h.location.href = '/login'; resolve(null); }; });
  };
  try {
    const pendente = h.api.apiFetch('/api/x');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(chamadas, 1);
    assert.equal(h.location.href, '/pagina', 'não redireciona antes da limpeza terminar');
    liberar();
    assert.equal(await pendente, null);
    assert.equal(h.location.href, '/login');
  } finally { delete /** @type {any} */ (global).handleUnauthorized; h.restore(); }
});

test('apiFetch: falha de rede e 401 de formulário de login não disparam invalidação', async () => {
  const h = load(async () => resposta(401, { ok: false, error: 'badCredentials' }));
  let chamadas = 0;
  /** @type {any} */ (global).handleUnauthorized = () => { chamadas++; return Promise.resolve(null); };
  try {
    const form = await h.api.apiFetch('/login', { method: 'POST', body: 'password=x' });
    assert.equal(form.status, 401);
    assert.equal(chamadas, 0, 'autenticação esperada no formulário não é sessão vencida');
    assert.equal(h.location.href, '/pagina');
  } finally { delete /** @type {any} */ (global).handleUnauthorized; h.restore(); }

  const rede = load(async () => { throw new TypeError('Failed to fetch'); });
  /** @type {any} */ (global).handleUnauthorized = () => { chamadas++; return Promise.resolve(null); };
  try {
    await assert.rejects(rede.api.apiFetch('/api/x'), /Failed to fetch/);
    assert.equal(chamadas, 0, 'falha de rede não é recusa de sessão');
    assert.equal(rede.location.href, '/pagina');
  } finally { delete /** @type {any} */ (global).handleUnauthorized; rede.restore(); }
});

test('apiJson: 401 redireciona e lança AbortError (as telas ignoram em silêncio)', async () => {
  const h = load(async () => resposta(401, { error: 'unauthorized' }));
  try {
    await assert.rejects(h.api.apiJson('/api/x'), { name: 'AbortError' });
    assert.equal(h.location.href, '/login');
    h.location.href = '/pagina';
    await assert.rejects(h.api.apiPost('/api/x', {}), { name: 'AbortError' });
    assert.equal(h.location.href, '/login');
  } finally { h.restore(); }
});

test('apiJson: erro padronizado com status, code e mensagem', async () => {
  const h = load(async () => resposta(400, { ok: false, code: 'lote-vazio' }));
  try {
    await assert.rejects(h.api.apiJson('/api/x'), (/** @type {any} */ e) => {
      assert.ok(e instanceof h.api.ApiError);
      assert.equal(e.message, 'lote-vazio');
      assert.equal(e.code, 'lote-vazio');
      assert.equal(e.status, 400);
      return true;
    });
    const h2 = load(async () => resposta(500, { error: 'BOOM' }));
    try { await assert.rejects(h2.api.apiJson('/api/x'), { message: 'BOOM' }); } finally { h2.restore(); }
    const h3 = load(async () => resposta(502, undefined));
    try { await assert.rejects(h3.api.apiJson('/api/x'), { message: 'invalid-response', status: 502 }); } finally { h3.restore(); }
  } finally { h.restore(); }
});

test('apiJson: requireOk exige body.ok mesmo com HTTP 200', async () => {
  const h = load(async () => resposta(200, { ok: false, error: 'NEGADO' }));
  try {
    assert.deepEqual(await h.api.apiJson('/api/x'), { ok: false, error: 'NEGADO' });
    await assert.rejects(h.api.apiJson('/api/x', { requireOk: true }), { message: 'NEGADO' });
  } finally { h.restore(); }
});

test('apiJson: resposta obsoleta é descartada com AbortError, mesmo se ok', async () => {
  let atual = true;
  const h = load(async () => { atual = false; return resposta(200, { ok: true }); });
  try {
    await assert.rejects(h.api.apiJson('/api/x', { isCurrent: () => atual }), { name: 'AbortError' });
  } finally { h.restore(); }
});

test('apiJson: cancelamento pelo signal propaga o AbortError do fetch', async () => {
  const ctrl = new AbortController();
  const h = load((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  try {
    const p = h.api.apiJson('/api/x', { signal: ctrl.signal });
    ctrl.abort();
    await assert.rejects(p, { name: 'AbortError' });
  } finally { h.restore(); }
});

test('registro: http.js é servido, carregado antes das páginas e guardado no service worker', () => {
  const root = path.join(__dirname, '..');
  const chrome = fs.readFileSync(path.join(root, 'daemon', 'chrome.js'), 'utf8');
  assert.ok(chrome.indexOf("'/static/lib/http.js'") > chrome.indexOf("'/static/lib/cache.js'"));
  assert.ok(chrome.indexOf("'/static/lib/http.js'") < chrome.indexOf("'/static/transacoes.js'"));
  assert.match(fs.readFileSync(path.join(root, 'daemon', 'http.js'), 'utf8'), /'lib\/http\.js':/);
  assert.match(fs.readFileSync(path.join(root, 'web', 'sw.js'), 'utf8'), /\/static\/lib\/http\.js\?v=/);
});

// As telas tocadas não podem voltar a tratar o 401 por conta própria nem ficar sem tratamento.
const TELAS = ['transacoes', 'contas', 'configuracao', 'setup', 'import-rules', 'pergunte', 'alertas',
  'captura-config', 'amazon-config', 'mcp-config', 'mercado-livre-config'];
for (const tela of TELAS) {
  test(`${tela}.js usa a camada compartilhada, sem 401 copiado`, () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', `${tela}.js`), 'utf8');
    assert.match(src, /\bapi(Fetch|Json)\(/, 'não usa apiFetch/apiJson');
    assert.doesNotMatch(src, /status === 401\) \{ location\.href/, 'ainda copia o redirecionamento do 401');
  });
}

/** `fetch` cujo corpo só termina quando o sinal aborta: cabeçalhos chegam, o resto não. */
const corpoParado = chamadas => async (url, init) => {
  chamadas.push(init);
  return { status: 200, ok: true, json: () => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  }) };
};

test('apiFetch: a leitura nasce com prazo de 60 s que cobre o corpo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chamadas = [];
  const h = load(corpoParado(chamadas));
  try {
    const corpo = (await h.api.apiFetch('/api/x')).json();
    t.mock.timers.tick(59999);
    assert.equal(chamadas[0].signal.aborted, false);
    t.mock.timers.tick(1);
    await assert.rejects(corpo, { name: 'TimeoutError' });
  } finally { h.restore(); }
});

test('apiJson: corpo que não termina vira erro, não espera para sempre', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = load(corpoParado([]));
  try {
    const leitura = h.api.apiJson('/api/x');
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(60000);
    await assert.rejects(leitura, { name: 'ApiError', message: 'invalid-response' });
  } finally { h.restore(); }
});

test('apiFetch: prazo próprio e cancelamento de quem chama valem juntos', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chamadas = [];
  const h = load(corpoParado(chamadas));
  try {
    await h.api.apiFetch('/api/lenta', { timeoutMs: 180000 });
    t.mock.timers.tick(60000);
    assert.equal(chamadas[0].signal.aborted, false);
    assert.equal('timeoutMs' in chamadas[0], false);
    t.mock.timers.tick(120000);
    assert.equal(chamadas[0].signal.aborted, true);

    const quemChama = new AbortController();
    await h.api.apiFetch('/api/x', { signal: quemChama.signal });
    quemChama.abort();
    assert.equal(chamadas[1].signal.reason.name, 'AbortError');
    await h.api.apiFetch('/api/x', { signal: quemChama.signal });
    assert.equal(chamadas[2].signal.aborted, true, 'já cancelado não volta a valer');
  } finally { h.restore(); }
});

test('apiFetch: escrita não ganha prazo automático', async () => {
  const chamadas = [];
  const h = load(async (url, init) => { chamadas.push(init); return resposta(200, { ok: true }); });
  try {
    for (const method of ['POST', 'PUT', 'DELETE']) await h.api.apiFetch('/api/x', { method });
    assert.deepEqual(chamadas.map(init => init.signal), [undefined, undefined, undefined]);
  } finally { h.restore(); }
});
