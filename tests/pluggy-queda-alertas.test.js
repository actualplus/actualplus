'use strict';
require('./_setup');

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const pipelinePath = require.resolve('../orchestration/pipeline.js');
const notifyPath = require.resolve('../integrations/notify.js');
const utilsPath = require.resolve('../lib/utils.js');
const extractPath = require.resolve('../pluggy/extract.js');

const cacheEntry = (pathName, exports) => ({ id: pathName, filename: pathName, loaded: true, exports });

const baseCycle = {
  warnings: [], abFailed: [], pluggyFailed: [], missedReports: [],
  prevFingerprint: { abFailed: [], pluggyFailed: [] },
  currFingerprint: { abFailed: [], pluggyFailed: [] },
  bankSync: {
    attempted: true,
    accounts: { c1: { status: 'ok' } },
    checkedAccountNames: ['Conta Corrente B'],
    pluggyAccountNames: ['Conta Corrente B'],
  },
};

/**
 * Sequência de ciclos sobre o mesmo estado persistido, com relógio injetado e o
 * envio de alerta capturado. O contrato testado é o de `doErrorNotifications`.
 */
function setup() {
  /** @type {Record<string, any>} */
  const cache = require.cache;
  const previous = {
    pipeline: cache[pipelinePath], notify: cache[notifyPath], utils: cache[utilsPath],
    extract: cache[extractPath],
  };
  const notify = require('../integrations/notify.js');
  const utils = require('../lib/utils.js');
  const alerts = [];
  let channelsDown = false;
  let saved = {};
  cache[notifyPath] = cacheEntry(notifyPath, {
    ...notify,
    sendErrorAlert: async (title, body) => {
      if (channelsDown) return false;
      alerts.push({ title, body });
      return true;
    },
  });
  cache[utilsPath] = cacheEntry(utilsPath, {
    ...utils,
    loadState: () => saved,
    saveState: patch => { saved = { ...saved, ...patch }; },
  });
  let extraction = { ok: true, extracted: [], skipped: [], failed: [], failures: [] };
  cache[extractPath] = cacheEntry(extractPath, {
    ...require('../pluggy/extract.js'),
    runOpenFinanceExtract: async () => {
      if (extraction instanceof Error) throw extraction;
      return extraction;
    },
  });
  delete cache[pipelinePath];
  const originalPushover = { ...config.pushover };
  const originalPluggy = { ...config.pluggy };
  Object.assign(config.pushover, { user: 'u', token: 't' });
  Object.assign(config.pluggy, { clientId: 'id', clientSecret: 'secret' });
  const pipeline = require('../orchestration/pipeline.js');
  pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false });

  return {
    alerts,
    get state() { return saved; },
    setChannelsDown(down) { channelsDown = down; },
    seed(patch) { saved = { ...saved, ...patch }; },
    /** Ciclo completo: extração Open Finance (resultado dado) e depois os avisos. */
    async extractTick(at, result, ctx = {}) {
      extraction = result;
      const cycle = { ...baseCycle, ...ctx };
      mock.timers.reset();
      mock.timers.enable({ apis: ['Date'], now: at });
      await pipeline.doOpenFinanceExtract(cycle);
      await pipeline.doErrorNotifications(cycle);
    },
    /** @param {Date} at @param {object} ctx */
    async tick(at, ctx) {
      mock.timers.reset();
      mock.timers.enable({ apis: ['Date'], now: at });
      await pipeline.doErrorNotifications({ ...baseCycle, ...ctx });
    },
    restore() {
      mock.timers.reset();
      Object.assign(config.pushover, originalPushover);
      Object.assign(config.pluggy, originalPluggy);
      for (const [pathName, entry] of /** @type {[string, any][]} */ ([
        [pipelinePath, previous.pipeline], [notifyPath, previous.notify], [utilsPath, previous.utils],
        [extractPath, previous.extract],
      ])) {
        if (entry) cache[pathName] = entry;
        else delete cache[pathName];
      }
    },
  };
}

const accountsDown = (...names) => ({
  abFailed: names.map(name => ({ name, error: 'HTTP 504', pluggy: true })),
  bankSync: {
    attempted: true, accounts: {}, checkedAccountNames: [], pluggyAccountNames: names,
  },
});
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute);

test('sábado: queda curta não gera push nem aviso de recuperação', async () => {
  const h = setup();
  try {
    await h.tick(at(28, 10), accountsDown('Conta B', 'Conta Corrente A'));
    await h.tick(at(28, 12), accountsDown('Conta B'));
    await h.tick(at(28, 14), {});
    assert.deepEqual(h.alerts, []);
    assert.equal(h.state.pluggyOutage, null);
  } finally { h.restore(); }
});

test('sábado: queda de 6 h gera um aviso, sem reenviar quando a lista muda, e uma recuperação', async () => {
  const h = setup();
  try {
    await h.tick(at(28, 8), accountsDown('Conta B'));
    await h.tick(at(28, 13), accountsDown('Conta B'));
    assert.equal(h.alerts.length, 0);
    await h.tick(at(28, 14, 5), accountsDown('Conta B'));
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].title, /Pluggy fora do ar — 1 conexão/);
    assert.match(h.alerts[0].body, /Conta B/);

    await h.tick(at(28, 16), accountsDown('Conta B', 'Conta Corrente A'));
    await h.tick(at(28, 18), accountsDown('Conta Corrente A'));
    assert.equal(h.alerts.length, 1, 'mudança na lista de conexões não reenvia');

    await h.tick(at(28, 20), {});
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].title, /Pluggy normalizada/);
    assert.match(h.alerts[1].body, /12h/);
    assert.equal(h.state.pluggyOutage, null);

    await h.tick(at(28, 22), {});
    assert.equal(h.alerts.length, 2, 'recuperação avisa uma vez só');
  } finally { h.restore(); }
});

test('dia útil: avisa na primeira falha e não repete no ciclo seguinte', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), accountsDown('Conta B'));
    assert.equal(h.alerts.length, 1);
    await h.tick(at(30, 9), accountsDown('Conta B', 'Conta Corrente A'));
    assert.equal(h.alerts.length, 1);
    await h.tick(at(30, 13), accountsDown());
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].body, /6h/);
  } finally { h.restore(); }
});

test('consentimento/autorização real avisa na hora no sábado, uma vez por episódio, e rearma ao resolver', async () => {
  const h = setup();
  const expired = new Map([['i-nu', { itemId: 'i-nu', institutionName: 'Nubank', state: 'authorization-expired' }]]);
  const healthy = new Map([['i-nu', { itemId: 'i-nu', institutionName: 'Nubank', state: 'connected' }]]);
  try {
    await h.tick(at(28, 9), { consentHealth: expired });
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].title, /autorização necessária: Nubank/);
    assert.equal(h.state.pluggyOutage, null);
    assert.ok(h.state.consentAuthAlerted['i-nu'], 'episódio marcado: o próximo ciclo não repete');

    await h.tick(at(28, 11), { consentHealth: expired });
    assert.equal(h.alerts.length, 1, 'o mesmo episódio avisa uma vez só');

    await h.tick(at(28, 12), { consentHealth: healthy });
    assert.deepEqual(h.state.consentAuthAlerted, {}, 'recuperar rearma o aviso');

    await h.tick(at(28, 13), { consentHealth: expired });
    assert.equal(h.alerts.length, 2, 'novo episódio avisa de novo');
  } finally { h.restore(); }
});

test('consentimento: falha dos dois canais repete no ciclo seguinte e entregue não duplica', async () => {
  const h = setup();
  const expired = new Map([['i-nu', { itemId: 'i-nu', institutionName: 'Nubank', state: 'authorization-expired' }]]);
  try {
    h.setChannelsDown(true);
    await h.tick(at(28, 9), { consentHealth: expired });
    assert.equal(h.alerts.length, 0);
    assert.equal(h.state.consentAuthAlerted?.['i-nu'], undefined, 'sem entrega, sem marca');

    h.setChannelsDown(false);
    await h.tick(at(28, 11), { consentHealth: expired });
    assert.equal(h.alerts.length, 1, 'canais voltaram: o aviso sai');
    assert.ok(h.state.consentAuthAlerted['i-nu']);

    await h.tick(at(28, 13), { consentHealth: expired });
    assert.equal(h.alerts.length, 1, 'mesmo episódio não duplica');
  } finally { h.restore(); }
});

test('consentimento: conexão saudável limpa a marca mesmo se o aviso de outra conexão falha', async () => {
  const h = setup();
  const states = (nu, cef) => new Map([
    ['i-nu', { itemId: 'i-nu', institutionName: 'Nubank', state: nu }],
    ['i-cef', { itemId: 'i-cef', institutionName: 'CEF', state: cef }],
  ]);
  try {
    h.seed({ consentAuthAlerted: { 'i-nu': 'authorization-expired' } });
    h.setChannelsDown(true);
    await h.tick(at(28, 9), { consentHealth: states('connected', 'login-error') });
    assert.deepEqual(h.state.consentAuthAlerted, {}, 'recuperação limpa; CEF ainda sem marca');
    h.setChannelsDown(false);
    await h.tick(at(28, 11), { consentHealth: states('connected', 'login-error') });
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].title, /CEF/);
  } finally { h.restore(); }
});

test('consentimento: sem observação da conexão a marca fica e não há recuperação falsa', async () => {
  const h = setup();
  const expired = new Map([['i-nu', { itemId: 'i-nu', institutionName: 'Nubank', state: 'authorization-expired' }]]);
  try {
    await h.tick(at(28, 9), { consentHealth: expired });
    assert.equal(h.alerts.length, 1);
    await h.tick(at(28, 11), { consentHealth: new Map() });
    await h.tick(at(28, 12), {});
    assert.ok(h.state.consentAuthAlerted['i-nu'], 'API indisponível não limpa a marca');
    await h.tick(at(28, 13), { consentHealth: expired });
    assert.equal(h.alerts.length, 1, 'não rearmou');
  } finally { h.restore(); }
});

test('conta que não é Pluggy segue imediata e não entra na queda', async () => {
  const h = setup();
  try {
    await h.tick(at(28, 9), { abFailed: [{ name: 'Conta SimpleFIN', error: 'timeout' }] });
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].title, /Bank sync/);
    await h.tick(at(28, 11), { abFailed: [{ name: 'Conta SimpleFIN', error: 'timeout' }] });
    assert.equal(h.alerts.length, 1);
    assert.equal(h.state.pluggyOutage, null);
  } finally { h.restore(); }
});

test('falha de conta Pluggy e de Open Finance entram na mesma queda', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), {
      abFailed: [{ name: 'Conta Corrente B', error: 'x', pluggy: true }],
      openFinanceFailures: ['Conta B 10/2026'],
    });
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].body, /Conta B 10\/2026/);
    assert.doesNotMatch(h.alerts[0].body, /[0-9a-f]{8}-[0-9a-f]{4}/);
    await h.tick(at(30, 9), { openFinanceFailures: ['Conta B 09/2026'] });
    assert.equal(h.alerts.length, 1);
  } finally { h.restore(); }
});

test('ciclo sem bank sync não conta as contas Pluggy como recuperadas', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), { abFailed: [{ name: 'Conta Corrente B', error: 'x', pluggy: true }] });
    assert.equal(h.alerts.length, 1);
    await h.tick(at(30, 8), { bankSync: { attempted: false, accounts: {} } });
    assert.equal(h.alerts.length, 1, 'sem evidência de recuperação');
    assert.ok(h.state.pluggyOutage);
    await h.tick(at(30, 9), {});
    assert.equal(h.alerts.length, 2);
  } finally { h.restore(); }
});

const authDown = {
  ok: false, extracted: [], skipped: [], failed: [], error: 'Pluggy /auth → 504', apiOutage: true,
};
const authRejected = { ...authDown, error: 'Pluggy /auth → 401', apiOutage: false };
const noItems = { ok: true, extracted: [], skipped: [], failed: [] };
const noCredentials = { ok: false, extracted: [], skipped: [], failed: [], error: 'credenciais ausentes' };
const extractedClean = { ok: true, extracted: ['a/2026-10'], skipped: [], failed: [], failures: [] };

test('Open Finance: /auth 504 sem falha anterior abre a queda como "Open Finance"', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), authDown);
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].body, /Open Finance/);
    assert.deepEqual(h.state.pluggyOutage.failures.openFinance,
      [{ key: 'Open Finance', label: 'Open Finance', confirmedAt: at(30, 7).toISOString() }]);
  } finally { h.restore(); }
});

for (const [nome, resultado] of [
  ['/auth com erro de API', authDown],
  ['/auth rejeitado (4xx)', authRejected],
  ['nenhum item encontrado', noItems],
  ['credenciais ausentes', noCredentials],
]) {
  test(`Open Finance: falha anterior + ${nome} não recupera nem avisa recuperação`, async () => {
    const h = setup();
    try {
      await h.tick(at(30, 7), { openFinanceFailures: ['Conta B 10/2026'] });
      assert.equal(h.alerts.length, 1);
      await h.extractTick(at(30, 9), resultado);
      assert.equal(h.alerts.length, 1, 'sem aviso de recuperação');
      assert.ok(h.state.pluggyOutage, 'queda segue aberta');
    } finally { h.restore(); }
  });
}

test('Open Finance: extração completa sem falhas recupera uma vez', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), authDown);
    assert.equal(h.alerts.length, 1);
    await h.extractTick(at(30, 9), extractedClean);
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].title, /Pluggy normalizada/);
    assert.equal(h.state.pluggyOutage, null);
    await h.extractTick(at(30, 11), extractedClean);
    assert.equal(h.alerts.length, 2, 'recuperação avisa uma vez só');
  } finally { h.restore(); }
});

// ─── Recuperação por conexão: só o que foi conferido sai do estado ───────────

const connectionA = { key: 'item-a', bank: 'Banco A', month: '2026-10' };
const connectionB = { key: 'item-b', bank: 'Banco B', month: '2026-10' };
const extraction = (failures, checked, known = ['item-a', 'item-b']) =>
  ({ ok: failures.length === 0, extracted: [], skipped: [], failed: [], failures, checked, known });

test('Open Finance: item 504 e outro ok não recupera nem avisa; o item ok recupera uma vez', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), extraction([connectionA, connectionB], []));
    assert.equal(h.alerts.length, 1);
    await h.extractTick(at(30, 9), extraction([connectionB], ['item-a']));
    assert.equal(h.alerts.length, 1, 'a conexão B segue sem conferência');
    assert.deepEqual(
      h.state.pluggyOutage.failures.openFinance, [{ key: 'item-b', label: 'Banco B 10/2026', confirmedAt: at(30, 9).toISOString() }]);
    await h.extractTick(at(30, 11), extraction([], ['item-a', 'item-b']));
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].title, /Pluggy normalizada/);
    assert.equal(h.state.pluggyOutage, null);
    await h.extractTick(at(30, 13), extraction([], ['item-a', 'item-b']));
    assert.equal(h.alerts.length, 2, 'recuperação avisa uma vez só');
  } finally { h.restore(); }
});

test('Open Finance: conexão com /items 504 e meses completos preserva a falha anterior', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), extraction([connectionB], ['item-a']));
    await h.extractTick(at(30, 9), extraction([], ['item-a']));
    assert.equal(h.alerts.length, 1);
    assert.ok(h.state.pluggyOutage, 'B não foi consultada: a queda segue');
  } finally { h.restore(); }
});

test('Open Finance: meses completos + 504 sem falha anterior não abre queda', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), extraction([], ['item-a']));
    assert.deepEqual(h.alerts, []);
    assert.equal(h.state.pluggyOutage, null);
  } finally { h.restore(); }
});

test('Open Finance: todas as consultas falham, nada se recupera', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), extraction([connectionA], []));
    await h.extractTick(at(30, 9), extraction([], []));
    assert.equal(h.alerts.length, 1);
    assert.ok(h.state.pluggyOutage);
  } finally { h.restore(); }
});

test('Open Finance: conexão removida da configuração sai do estado', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), extraction([connectionB], ['item-a']));
    assert.equal(h.alerts.length, 1);
    await h.extractTick(at(30, 9), extraction([], ['item-a'], ['item-a']));
    assert.equal(h.alerts.length, 2);
    assert.equal(h.state.pluggyOutage, null);
  } finally { h.restore(); }
});

test('Open Finance: /auth 504 soma "Open Finance" sem apagar as falhas das conexões', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), extraction([connectionB], ['item-a']));
    await h.extractTick(at(30, 9), authDown);
    const labels = h.state.pluggyOutage.failures.openFinance.map(entry => entry.label);
    assert.deepEqual(labels, ['Banco B 10/2026', 'Open Finance']);
    await h.extractTick(at(30, 11), extraction([connectionB], ['item-a']));
    const after = h.state.pluggyOutage.failures.openFinance.map(entry => entry.label);
    assert.deepEqual(after, ['Banco B 10/2026'], '/auth voltou: só a falha de B segue');
  } finally { h.restore(); }
});

test('Open Finance: extração que lança exceção não recupera', async () => {
  const h = setup();
  try {
    await h.extractTick(at(30, 7), extraction([connectionB], ['item-a']));
    await h.extractTick(at(30, 9), new Error('disco cheio'));
    assert.equal(h.alerts.length, 1);
    assert.ok(h.state.pluggyOutage);
  } finally { h.restore(); }
});

const accountsCycle = (checked, failed = []) => ({
  abFailed: failed.map(name => ({ name, error: 'x', pluggy: true })),
  bankSync: {
    attempted: true,
    accounts: { c1: { status: 'ok' } },
    checkedAccountNames: checked,
    pluggyAccountNames: ['Conta Corrente B', 'Conta Corrente A'],
  },
});

test('contas: importação parcial só recupera a conta percorrida com sucesso', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), accountsCycle([], ['Conta Corrente B', 'Conta Corrente A']));
    assert.equal(h.alerts.length, 1);
    await h.tick(at(30, 9), accountsCycle(['Conta Corrente A']));
    assert.equal(h.alerts.length, 1, 'Conta Nu não foi percorrida');
    assert.deepEqual(h.state.pluggyOutage.failures.accounts, [{ key: 'Conta Corrente B', label: 'Conta Corrente B', confirmedAt: at(30, 7).toISOString() }]);
    await h.tick(at(30, 11), accountsCycle(['Conta Corrente A', 'Conta Corrente B']));
    assert.equal(h.alerts.length, 2);
    assert.equal(h.state.pluggyOutage, null);
  } finally { h.restore(); }
});

test('contas: conta que saiu do orçamento deixa o estado', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), accountsCycle([], ['Conta Corrente B']));
    await h.tick(at(30, 9), {
      ...accountsCycle(['Conta Corrente A']),
      bankSync: { ...accountsCycle(['Conta Corrente A']).bankSync, pluggyAccountNames: ['Conta Corrente A'] },
    });
    assert.equal(h.state.pluggyOutage, null);
  } finally { h.restore(); }
});

// ─── Estado gravado antes da chave da conexão ────────────────────────────────

const legacyOutage = {
  startedAt: at(30, 7).toISOString(), notified: true, notifiedAt: at(30, 7).toISOString(),
  failures: { sync: ['Banco A'], accounts: ['Conta Corrente B'], openFinance: ['Banco B 10/2026'] },
};

test('estado no formato antigo: lê sem quebrar, sem aviso falso, e recupera uma vez', async () => {
  const h = setup();
  try {
    h.seed({ pluggyOutage: legacyOutage });
    await h.tick(at(30, 9), accountsCycle(['Conta Corrente B', 'Conta Corrente A']));
    assert.deepEqual(h.alerts, [], 'sem aviso novo');
    assert.equal(h.state.pluggyOutage.failures.sync, undefined);
    assert.deepEqual(h.state.pluggyOutage.failures.accounts, []);
    assert.deepEqual(h.state.pluggyOutage.failures.openFinance,
      [{ key: null, label: 'Banco B 10/2026', confirmedAt: at(30, 7).toISOString() }], 'Open Finance ainda não foi conferido');

    await h.extractTick(at(30, 11), extraction([], ['item-a'], ['item-a', 'item-b']));
    assert.equal(h.alerts.length, 0, 'item-b não foi conferido');
    await h.extractTick(at(30, 13), extraction([], ['item-a', 'item-b']));
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].title, /Pluggy normalizada/);
    assert.equal(h.state.pluggyOutage, null);
  } finally { h.restore(); }
});

// ─── Validade por entrada e inventário ───────────────────────────────────────

const DAY_MS = 24 * 60 * 60_000;
const accountsOnly = (failed, { known, checked = [] }) => ({
  abFailed: failed.map(name => ({ name, error: 'x', pluggy: true })),
  bankSync: { attempted: true, accounts: {}, checkedAccountNames: checked, pluggyAccountNames: known },
});
const skippedCycle = { bankSync: undefined, pluggySyncCoverage: undefined };

test('inventário lido e vazio: última conta removida encerra a queda com recuperação', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), accountsOnly(['Conta Corrente B'], { known: ['Conta Corrente B'] }));
    assert.equal(h.alerts.length, 1);
    await h.tick(at(30, 9), accountsOnly([], { known: [] }));
    assert.equal(h.state.pluggyOutage, null);
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].title, /Pluggy normalizada/);
  } finally { h.restore(); }
});

test('inventário não lido: a falha de conta fica no estado', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), accountsOnly(['Conta Corrente B'], { known: ['Conta Corrente B'] }));
    await h.tick(at(30, 9), { ...skippedCycle, abFailed: [] });
    assert.equal(h.state.pluggyOutage.failures.accounts.length, 1);
    assert.equal(h.alerts.length, 1);
  } finally { h.restore(); }
});

test('entrada vencida sem reconfirmação sai em silêncio e a queda posterior é nova', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), accountsDown('Conta Corrente B'));
    assert.equal(h.alerts.length, 1);
    await h.tick(new Date(at(30, 7).getTime() + DAY_MS - 60_000), skippedCycle);
    assert.equal(h.state.pluggyOutage.failures.accounts.length, 1, 'ainda dentro das 24 h');
    await h.tick(new Date(at(30, 7).getTime() + DAY_MS), skippedCycle);
    assert.equal(h.state.pluggyOutage, null);
    assert.equal(h.alerts.length, 1, 'sem aviso de recuperação');

    await h.tick(new Date(at(30, 7).getTime() + DAY_MS + 3_600_000), accountsDown('Conta Corrente A'));
    assert.equal(h.alerts.length, 2, 'queda nova avisa pela regra vigente');
    assert.match(h.alerts[1].body, /Conta Corrente A/);
  } finally { h.restore(); }
});

test('entrada reconfirmada por observação nova não vence', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), accountsDown('Conta Corrente B'));
    await h.tick(new Date(at(30, 7).getTime() + DAY_MS - 3_600_000), accountsDown('Conta Corrente B'));
    await h.tick(new Date(at(30, 7).getTime() + DAY_MS + 3_600_000), skippedCycle);
    assert.equal(h.state.pluggyOutage.failures.accounts.length, 1);
    assert.equal(h.alerts.length, 1);
  } finally { h.restore(); }
});

test('uma entrada vence enquanto outra é recuperada no mesmo ciclo: sem aviso de recuperação', async () => {
  const h = setup();
  try {
    await h.tick(at(30, 7), {
      ...accountsDown('Conta Corrente B'),
      openFinanceFailures: ['Conta B 10/2026'],
    });
    assert.equal(h.alerts.length, 1);
    const later = new Date(at(30, 7).getTime() + DAY_MS - 3_600_000);
    await h.tick(later, accountsOnly([], { known: ['Conta Corrente B'], checked: ['Conta Corrente B'] }));
    assert.equal(h.alerts.length, 1);
    assert.equal(h.state.pluggyOutage.failures.openFinance.length, 1, 'Open Finance segue confirmado');
    const expiry = new Date(at(30, 7).getTime() + DAY_MS + 60_000);
    await h.tick(expiry, skippedCycle);
    assert.equal(h.state.pluggyOutage, null);
    assert.equal(h.alerts.length, 1, 'a entrada de Open Finance venceu sem aviso de recuperação');
  } finally { h.restore(); }
});

test('estado sem data de reconfirmação usa o início da queda e não avisa', async () => {
  const h = setup();
  try {
    h.seed({ pluggyOutage: legacyOutage });
    await h.tick(new Date(at(30, 7).getTime() + DAY_MS + 60_000), skippedCycle);
    assert.deepEqual(h.alerts, []);
    assert.equal(h.state.pluggyOutage, null);

    h.seed({ pluggyOutage: legacyOutage });
    await h.tick(new Date(at(30, 7).getTime() + 3_600_000), skippedCycle);
    assert.deepEqual(h.alerts, []);
    assert.equal(h.state.pluggyOutage.failures.accounts[0].confirmedAt, at(30, 7).toISOString());
  } finally { h.restore(); }
});
