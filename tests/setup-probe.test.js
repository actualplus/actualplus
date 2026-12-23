// tests/setup-probe.test.js
'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('node:fs');

const { probeConnection, PROBE_DIR, _withTimeout, PROBE_TIMEOUT_MS } = require('../daemon/setup.js');

/** API falsa que grava as chamadas. `fail` derruba o método indicado. */
function fakeApi({ fail = null, budgets = [], accounts = [], groups = [] } = {}) {
  const calls = [];
  return {
    calls,
    async init()   { calls.push('init');   if (fail === 'init')   throw new Error('init falhou'); },
    async getBudgets() { calls.push('getBudgets'); if (fail === 'getBudgets') throw new Error('getBudgets falhou'); return budgets; },
    async downloadBudget(id) { calls.push(['downloadBudget', id]); if (fail === 'downloadBudget') throw new Error('downloadBudget falhou'); },
    async getAccounts() { calls.push('getAccounts'); return accounts; },
    async getCategoryGroups() { calls.push('getCategoryGroups'); return groups; },
    async shutdown() { calls.push('shutdown'); },
  };
}

test('probe localiza erros próprios com códigos estáveis e identifica detalhe técnico do SDK', async () => {
  for (const locale of ['en', 'pt-BR']) {
    const context = require('../lib/i18n.js').createLocaleContext(locale);
    assert.deepEqual(await probeConnection({}, fakeApi(), context), {
      ok: false, code: 'required', error: context.t('setup:probe.required'),
    });
    const missing = await probeConnection({ serverUrl: 'https://demo.local', password: 'synthetic', budgetName: 'Casa' }, fakeApi(), context);
    assert.equal(missing.code, 'budgetMissing');
    assert.equal(missing.error, context.t('setup:probe.budgetMissing', { budget: 'Casa', names: context.t('setup:probe.none') }));
    const failed = await probeConnection({ serverUrl: 'https://demo.local', password: 'synthetic' }, fakeApi({ fail: 'init' }), context);
    assert.equal(failed.code, 'providerError');
    assert.equal(failed.error, context.t('setup:probe.providerError', { detail: 'init falhou' }));
  }
});

test('sem serverUrl ou senha devolve erro sem tocar na API', async () => {
  const api = fakeApi();
  const r = await probeConnection({ serverUrl: '', password: 'x', budgetId: 'b1' }, api);
  assert.equal(r.ok, false);
  assert.equal(api.calls.length, 0);
});

test('URL fora da política do schema é recusada antes de o SDK receber a senha', async () => {
  const context = require('../lib/i18n.js').createLocaleContext('pt-BR');
  const api = fakeApi();
  for (const serverUrl of ['http://example.com', 'http://8.8.8.8:5006']) {
    const r = await probeConnection({ serverUrl, password: 'synthetic' }, api, context);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'invalidUrl');
    assert.equal(r.error, context.t('config:validation.connectionUrl'));
  }
  assert.deepEqual(api.calls, [], 'o SDK não pode ser inicializado com http:// público');

  // A mesma política aceita https e http só na rede local/interna.
  for (const serverUrl of ['https://demo.local', 'http://actual:5006', 'http://10.0.0.5:5006', 'http://localhost:5006']) {
    const r = await probeConnection({ serverUrl, password: 'synthetic' }, fakeApi(), context);
    assert.equal(r.ok, true, serverUrl);
  }
});

test('host e senha descobrem orçamentos sem baixar ou expor metadados internos', async () => {
  const api = fakeApi({ budgets: [
    { name: 'Casa', groupId: 'g-casa', token: 'segredo' },
    { name: 'Trabalho', groupId: 'g-trabalho' },
    { name: 'Arquivo local sem sincronização' },
  ] });
  const r = await probeConnection({ serverUrl: 'https://t.local', password: 'x' }, api);
  assert.deepEqual(r, { ok: true, budgets: [{ id: 'g-casa', name: 'Casa' }, { id: 'g-trabalho', name: 'Trabalho' }] });
  assert.deepEqual(api.calls, ['init', 'getBudgets', 'shutdown']);
});

test('instalação nova: o dataDir existe quando o SDK lista os orçamentos', async () => {
  // O getBudgets() do SDK lê o dataDir (scandir) antes de consultar o servidor;
  // numa instalação nova a pasta de probe ainda não existe.
  fs.rmSync(PROBE_DIR, { recursive: true, force: true });
  let dataDir = '';
  const api = {
    async init(opts) { dataDir = opts.dataDir; },
    async getBudgets() { fs.readdirSync(dataDir); return [{ name: 'Casa', groupId: 'g-casa' }]; },
    async shutdown() {},
  };
  const r = await probeConnection({ serverUrl: 'https://t.local', password: 'x' }, api);
  assert.deepEqual(r, { ok: true, budgets: [{ id: 'g-casa', name: 'Casa' }] });
  assert.equal(fs.existsSync(PROBE_DIR), false, 'dataDir de probe não foi limpo');
});

test('servidor sem orçamento retorna lista vazia para orientar o primeiro uso', async () => {
  assert.deepEqual(await probeConnection({ serverUrl: 'https://t.local', password: 'x' }, fakeApi()), { ok: true, budgets: [] });
});

test('com budgetId explícito baixa o orçamento e devolve o catálogo mapeado', async () => {
  const api = fakeApi({
    accounts: [{ id: 'a1', name: 'Conta Corrente A', offbudget: false }],
    groups: [{ id: 'g1', name: 'Fixos', is_income: false, categories: [{ id: 'c1', name: 'Aluguel' }] }],
  });
  fs.mkdirSync(PROBE_DIR, { recursive: true });
  const r = await probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetId: 'b1' }, api);
  assert.equal(r.ok, true);
  assert.deepEqual(api.calls.filter(c => Array.isArray(c)), [['downloadBudget', 'b1']]);
  assert.deepEqual(r.catalog.accounts, [{ id: 'a1', name: 'Conta Corrente A', offbudget: false }]);
  assert.deepEqual(r.catalog.categories, [{ id: 'c1', name: 'Aluguel', group: 'Fixos' }]);
  assert.deepEqual(r.catalog.groups, [{ id: 'g1', name: 'Fixos', isIncome: false }]);
  assert.ok(api.calls.includes('shutdown'), 'shutdown não foi chamado');
  assert.equal(fs.existsSync(PROBE_DIR), false, 'dataDir de probe não foi limpo');
});

test('com budgetName resolve pelo getBudgets', async () => {
  const api = fakeApi({ budgets: [{ name: 'Casa', groupId: 'g-casa' }] });
  const r = await probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetName: 'Casa' }, api);
  assert.equal(r.ok, true);
  assert.deepEqual(api.calls.filter(c => Array.isArray(c)), [['downloadBudget', 'g-casa']]);
});

test('budgetName sem match devolve erro com os nomes disponíveis', async () => {
  const api = fakeApi({ budgets: [{ name: 'Outro', groupId: 'g-outro' }] });
  const r = await probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetName: 'Casa' }, api);
  assert.equal(r.ok, false);
  assert.match(String(r.error), /não encontrado/);
  assert.ok(api.calls.includes('shutdown'));
});

test('falha no init devolve erro e ainda limpa o dataDir', async () => {
  const api = fakeApi({ fail: 'init' });
  fs.mkdirSync(PROBE_DIR, { recursive: true });
  const r = await probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetId: 'b1' }, api);
  assert.equal(r.ok, false);
  assert.match(String(r.error), /init falhou/);
  assert.ok(api.calls.includes('shutdown'));
  assert.equal(fs.existsSync(PROBE_DIR), false);
});

test('falha após o init também limpa o dataDir', async () => {
  const api = fakeApi({ fail: 'downloadBudget' });
  fs.mkdirSync(PROBE_DIR, { recursive: true });
  const r = await probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetId: 'b1' }, api);
  assert.equal(r.ok, false);
  assert.match(String(r.error), /downloadBudget falhou/);
  assert.ok(api.calls.includes('shutdown'));
  assert.equal(fs.existsSync(PROBE_DIR), false);
});

test('_withTimeout rejeita com mensagem acionável quando a API pendura', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = _withTimeout(new Promise(() => {}));
  t.mock.timers.tick(PROBE_TIMEOUT_MS + 1);
  await assert.rejects(p, /Tempo esgotado/);
});

test('probe concorrente é recusado — double-click não pode corromper o dataDir', async () => {
  let libera = /** @type {() => void} */ (() => {});
  const porteiro = new Promise(resolve => { libera = () => resolve(); });
  const api = {
    calls: [],
    async init() { this.calls.push('init'); await porteiro; },
    async getBudgets() { return []; },
    async downloadBudget() {},
    async getAccounts() { return []; },
    async getCategoryGroups() { return []; },
    async shutdown() { this.calls.push('shutdown'); },
  };
  const primeiro = probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetId: 'b' }, api);
  const segundo  = await probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetId: 'b' }, api);
  assert.equal(segundo.ok, false);
  assert.match(String(segundo.error), /em andamento/);
  libera();
  const r = await primeiro;
  assert.equal(r.ok, true);
});

test('timeout: init abandonado mantém o lock e o dataDir até assentar', async (t) => {
  let assenta = /** @type {() => void} */ (() => {});
  const init = new Promise(resolve => { assenta = () => resolve(undefined); });
  const api = {
    calls: /** @type {string[]} */ ([]),
    async init() { this.calls.push('init'); await init; },
    async shutdown() { this.calls.push('shutdown'); },
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const params = { serverUrl: 'https://t.local', password: 'x', budgetId: 'b' };
  const primeiro = probeConnection(params, api);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(PROBE_TIMEOUT_MS + 1);
  const r = await primeiro;
  assert.equal(r.code, 'timeout');
  assert.equal(fs.existsSync(PROBE_DIR), true, 'dataDir apagado com init pendente');
  assert.equal((await probeConnection(params, fakeApi())).code, 'busy');
  assenta();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(PROBE_DIR), false, 'dataDir não foi limpo após assentar');
  assert.ok(api.calls.includes('shutdown'));
  assert.equal((await probeConnection(params, fakeApi())).ok, true);
});

/** Deixa as microtarefas e os setImmediate pendentes rodarem. */
async function drena() {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
}

test('timeout: o gate de SDK do daemon fica preso até a chamada abandonada assentar', async (t) => {
  const { tryAcquireSdk, withSdkGate } = require('../daemon/sdk-gate.js');
  let assenta = /** @type {() => void} */ (() => {});
  const init = new Promise(resolve => { assenta = () => resolve(undefined); });
  const api = {
    calls: /** @type {string[]} */ ([]),
    async init() { this.calls.push('init'); await init; },
    async shutdown() { this.calls.push('shutdown'); },
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const primeiro = probeConnection({ serverUrl: 'https://t.local', password: 'x', budgetId: 'b' }, api);
  await drena();
  t.mock.timers.tick(PROBE_TIMEOUT_MS + 1);
  assert.equal((await primeiro).code, 'timeout');

  // Configuração salva: o daemon volta a pedir o SDK, mas o probe ainda o segura.
  assert.equal(tryAcquireSdk(), null, 'gate livre com o probe abandonado ainda pendente');
  const daemonTick = withSdkGate(async () => { api.calls.push('daemon-usa-sdk'); });
  await drena();
  assert.deepEqual(api.calls, ['init'], 'daemon usou o SDK antes do probe assentar');

  assenta();
  await daemonTick;
  assert.deepEqual(api.calls, ['init', 'shutdown', 'daemon-usa-sdk'],
    'shutdown do probe deve vir antes do uso do SDK pelo daemon');
});

test('timeout: chamada que nunca assenta é encerrada no limite e libera o gate', async (t) => {
  const { tryAcquireSdk } = require('../daemon/sdk-gate.js');
  const api = {
    calls: /** @type {string[]} */ ([]),
    init() { this.calls.push('init'); return new Promise(() => {}); },
    async shutdown() { this.calls.push('shutdown'); },
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const params = { serverUrl: 'https://t.local', password: 'x', budgetId: 'b' };
  const primeiro = probeConnection(params, api);
  await drena();
  t.mock.timers.tick(PROBE_TIMEOUT_MS + 1);
  assert.equal((await primeiro).code, 'timeout');
  assert.equal(tryAcquireSdk(), null);

  t.mock.timers.tick(PROBE_TIMEOUT_MS * 3);
  await drena();
  assert.deepEqual(api.calls, ['init', 'shutdown']);
  const livre = tryAcquireSdk();
  assert.ok(livre, 'gate continua preso após o limite');
  livre();
  assert.equal((await probeConnection(params, fakeApi())).ok, true);
});

const KEY = 'actual_' + 'B'.repeat(43);

/** API falsa que guarda o argumento do init. */
function initRecorder(error) {
  const api = fakeApi();
  api.initArgs = [];
  api.init = async (args) => { api.initArgs.push(args); if (error) throw error; };
  return api;
}

test('probe com chave de API autentica por sessionToken, sem senha', async () => {
  const api = initRecorder();
  const r = await probeConnection({ serverUrl: 'https://demo.local', apiKey: KEY }, api);
  assert.equal(r.ok, true);
  assert.equal(api.initArgs[0].sessionToken, KEY);
  assert.equal('password' in api.initArgs[0], false);
});

test('probe só com senha continua autenticando por password', async () => {
  const api = initRecorder();
  const r = await probeConnection({ serverUrl: 'https://demo.local', password: 'synthetic' }, api);
  assert.equal(r.ok, true);
  assert.equal(api.initArgs[0].password, 'synthetic');
  assert.equal('sessionToken' in api.initArgs[0], false);
});

test('chave recusada devolve apiKeyRejected localizado, sem usar a senha e sem vazar a chave', async () => {
  for (const locale of ['en', 'pt-BR']) {
    const context = require('../lib/i18n.js').createLocaleContext(locale);
    const recusado = Object.assign(new Error(`invalid or expired session token ${KEY}`), { reason: 'token-expired' });
    const api = initRecorder(recusado);
    const r = await probeConnection(
      { serverUrl: 'https://demo.local', apiKey: KEY, password: 'synthetic' }, api, context);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'apiKeyRejected');
    assert.equal(r.error, context.t('setup:probe.apiKeyRejected'));
    assert.equal(api.initArgs.length, 1, 'não pode tentar a senha depois da chave');
    assert.equal(JSON.stringify(r).includes(KEY), false);
  }
});

test('erro genérico do SDK com chave configurada não vaza a chave', async () => {
  const api = initRecorder(new Error(`falha com ${KEY}`));
  const r = await probeConnection({ serverUrl: 'https://demo.local', apiKey: KEY }, api);
  assert.equal(r.code, 'providerError');
  assert.equal(JSON.stringify(r).includes(KEY), false);
});
