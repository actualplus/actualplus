'use strict';
require('./_setup');

/**
 * A fase `balanceCheck` do pipeline, com os gates REAIS.
 *
 * `tests/balance-check.test.js` prova a matemática da guarda e o gate isolado.
 * Este arquivo prova a costura — que é onde mora o erro sutil: ler o estado
 * ANTES de gravar a observação nova. Invertida, a primeira aparição da
 * divergência já contaria como a segunda, a regra dos dois ticks morreria em
 * silêncio e a guarda voltaria a ser geradora de falso positivo. Nenhum teste
 * unitário vê uma chamada que acontece na ordem errada.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const state = require('../lib/state.js');
const { financialProfileStore } = require('../actual/financial-profile-store.js');

const linkedCef = { id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' };
const linkedCard = { id: 'card', name: 'Visa', pluggyId: 'p-card' };
const bankSnapshot = {
  id: 'p-cef', balance: -500, type: 'BANK', subtype: 'CHECKING_ACCOUNT',
  currencyCode: 'BRL', updatedAt: new Date().toISOString(),
  bankData: {
    overdraftContractedLimit: 10000,
    overdraftUsedLimit: 500,
    unarrangedOverdraftAmount: 0,
  },
  creditData: null,
};
const cardSnapshot = {
  id: 'p-card', balance: 3500, type: 'CREDIT', subtype: 'CREDIT_CARD',
  currencyCode: 'BRL', updatedAt: new Date().toISOString(), bankData: null,
  creditData: {
    creditLimit: 10000,
    availableCreditLimit: 6500,
    isLimitFlexible: false,
  },
};
const healthySnapshots = new Map([['p-cef', bankSnapshot], ['p-card', cardSnapshot]]);
const cachedCefProfile = {
  schemaVersion: 1, actualAccountId: 'cef', pluggyAccountId: 'p-cef',
  collectedAt: new Date().toISOString(), sourceUpdatedAt: new Date().toISOString(),
  source: 'pluggy', kind: 'bank', currency: 'BRL',
  overdraft: { contracted: 1000000, used: 50000, unarranged: 0 }, creditCard: null,
};

function semearStoreComPerfil(id, profile) {
  financialProfileStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([[id, profile]]), failures: new Map(),
  });
}

const PIPELINE = require.resolve('../orchestration/pipeline.js');
const ACTUAL   = require.resolve('../actual');
const BALANCES = require.resolve('../pluggy/balances.js');
const NOTIFY   = require.resolve('../integrations/notify.js');

const cacheEntry = (filename, exports) =>
  ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });

/**
 * Roda a fase com a rede e o orçamento simulados, mas com `lib/gates.js` e
 * `lib/state.js` de verdade — o cache de teste já aponta para um tmpdir por
 * processo, então carimbar estado aqui não toca no state.json real.
 *
 * @param {object} opts
 * @param {any} opts.check         o que checkBalanceDrift devolve
 * @param {boolean} [opts.dryRun]
 * @param {Error} [opts.apiError]  falha da Pluggy
 * @param {Map<string, PluggyAccountSnapshot>} [opts.snapshots]
 * @param {Map<string, 'not-found'|'unavailable'>} [opts.failures]
 * @param {Array<{id:string,name:string,pluggyId:string}>} [opts.linkedAccounts]
 * @param {boolean} [opts.credentials]
 * @param {string[]} [opts.extratoDiaUtil] ids marcados com `extratoDiaUtil`
 */
async function rodarFase(opts) {
  const {
    check, dryRun = false, apiError, snapshots = new Map(), failures = new Map(),
    linkedAccounts = [linkedCef], credentials = true, extratoDiaUtil = [],
  } = opts;
  const actual = require('../actual');
  const notify = require('../integrations/notify.js');
  const config = require('../config/config.js');
  const salvos = new Map([[ACTUAL, require.cache[ACTUAL]], [NOTIFY, require.cache[NOTIFY]],
    [BALANCES, require.cache[BALANCES]], [PIPELINE, require.cache[PIPELINE]]]);
  const credenciais = { id: config.pluggy.clientId, secret: config.pluggy.clientSecret };
  const configuredAccounts = config.actualBudget.contas;
  const alertas = [];
  const avisos = [];
  let fetchCalls = 0;
  let persistCalls = 0;
  let pedidos = null;
  let recebido = null;
  let opcoes = null;
  const stderrWrite = process.stderr.write;

  require.cache[ACTUAL] = /** @type {any} */ (cacheEntry(ACTUAL, {
    ...actual,
    listPluggyAccounts: () => linkedAccounts,
    checkBalanceDrift: (value, opts) => { recebido = value; opcoes = opts; return check; },
    financialProfileStore: {
      ...actual.financialProfileStore,
      recordBatch: batch => {
        persistCalls++;
        actual.financialProfileStore.recordBatch(batch);
      },
    },
  }));
  require.cache[BALANCES] = /** @type {any} */ (cacheEntry(BALANCES, {
    fetchPluggyAccounts: async (ids) => {
      fetchCalls++;
      if (apiError) throw apiError;
      pedidos = ids;
      return { accounts: snapshots, failures };
    },
  }));
  require.cache[NOTIFY] = /** @type {any} */ (cacheEntry(NOTIFY, {
    ...notify,
    sendErrorAlert: async (titulo, corpo) => { alertas.push({ titulo, corpo }); },
  }));
  delete require.cache[PIPELINE];
  config.pluggy.clientId = credentials ? 'test-id' : '';
  config.pluggy.clientSecret = credentials ? 'test-secret' : '';
  config.actualBudget.contas = linkedAccounts.map(account => ({
    id: account.id, rotulo: account.name, papel: account.id === 'card' ? 'cartao' : 'corrente',
    chequeEspecial: null, extratoDiaUtil: extratoDiaUtil.includes(account.id),
  }));
  process.stderr.write = /** @type {any} */ ((chunk) => { avisos.push(String(chunk)); return true; });

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: dryRun, NO_NOTIFY: false, DAEMON: false });
    const fase = pipeline.PHASES.find(p => p.name === 'balanceCheck');
    assert.ok(fase);
    const ctx = { warnings: [] };
    await fase.fn(ctx);
    return {
      ctx, alertas, avisos: avisos.join(''), pedidos, fetchCalls, persistCalls, recebido, opcoes,
      fase,
    };
  } finally {
    process.stderr.write = stderrWrite;
    config.pluggy.clientId = credenciais.id;
    config.pluggy.clientSecret = credenciais.secret;
    config.actualBudget.contas = configuredAccounts;
    for (const [arquivo, entrada] of salvos) {
      if (entrada) require.cache[arquivo] = entrada;
      else delete require.cache[arquivo];
    }
  }
}

const COM_DRIFT = {
  ok: false, available: true, compared: 1, unmatched: [], deferred: [], fingerprint: 'cef:10000',
  drifts: [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef', ledger: -1498466, bank: -1508466, diff: 10000 }],
};
const SEM_DRIFT = {
  ok: true, available: true, compared: 4, drifts: [], deferred: [], unmatched: [], fingerprint: null,
};
const CEF_ADIADA = {
  ok: true, available: true, compared: 0, drifts: [], unmatched: [], fingerprint: null,
  deferred: [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef', ledger: -250000, bank: -262500, diff: 12500 }],
};

test.beforeEach(() => {
  esquecerDocumentos('financial-profiles');
});

test('uma única coleta alimenta saldo e perfil financeiro', async () => {
  const snapshots = new Map([['p-cef', bankSnapshot]]);
  const result = await rodarFase({ check: SEM_DRIFT, snapshots });
  assert.equal(result.fetchCalls, 1);
  assert.equal(result.persistCalls, 1, 'o tick persiste todo o lote uma única vez');
  assert.deepEqual(result.pedidos, ['p-cef']);
  assert.equal(result.recebido, snapshots, 'balance drift recebe exatamente o Map compartilhado');
  assert.equal(result.ctx.financialProfiles.get('cef').overdraft.contracted, 1000000);
  assert.equal(result.ctx.balanceDrift.compared, 4);
  assert.deepEqual(result.fase.provides, ['balanceDrift', 'financialProfiles']);
  assert.equal('pluggyAccountId' in result.ctx.financialProfiles.get('cef'), false);
});

test('duas contas geram uma única chamada em lote, nunca uma por conta', async () => {
  const result = await rodarFase({
    check: SEM_DRIFT, snapshots: healthySnapshots, linkedAccounts: [linkedCef, linkedCard],
  });
  assert.equal(result.fetchCalls, 1, 'uma única chamada em lote por tick, nunca uma por conta');
  assert.deepEqual(result.pedidos, ['p-cef', 'p-card']);
  assert.equal(new Set(result.pedidos).size, result.pedidos.length, 'nenhum id pedido em duplicidade');
});

test('coleta com timestamps diferentes não muda alerta nem gates de balance drift', async () => {
  // Recência (`collectedAt`/`sourceUpdatedAt`/`lastAttemptAt`) muda a cada
  // coleta por construção; provar que essa variação nunca vaza para o gate de
  // alerta é o que garante que a fase não confunde "perfil mais novo" com
  // "saldo divergente".
  const snapshotsAt = (updatedAt) => new Map([
    ['p-cef', { ...bankSnapshot, updatedAt }],
    ['p-card', { ...cardSnapshot, updatedAt }],
  ]);
  state.saveState({ lastBalanceDriftSeen: null, lastBalanceDriftAlert: null });

  const first = await rodarFase({
    check: SEM_DRIFT, snapshots: snapshotsAt(new Date(Date.now() - 5 * 60 * 1000).toISOString()),
    linkedAccounts: [linkedCef, linkedCard],
  });
  const second = await rodarFase({
    check: SEM_DRIFT, snapshots: snapshotsAt(new Date().toISOString()),
    linkedAccounts: [linkedCef, linkedCard],
  });

  assert.deepEqual(first.alertas, []);
  assert.deepEqual(second.alertas, []);
  assert.equal(state.loadState().lastBalanceDriftAlert ?? null, null);
  assert.equal(state.loadState().lastBalanceDriftSeen ?? null, null);

  assert.equal(first.ctx.financialProfiles.get('cef').sourceState, 'current');
  assert.equal(second.ctx.financialProfiles.get('cef').sourceState, 'current');
  assert.notEqual(
    first.ctx.financialProfiles.get('cef').sourceUpdatedAt,
    second.ctx.financialProfiles.get('cef').sourceUpdatedAt,
    'a recência realmente mudou entre as duas coletas',
  );
  assert.equal(
    second.ctx.financialProfiles.get('cef').overdraft.contracted,
    first.ctx.financialProfiles.get('cef').overdraft.contracted,
    'valores financeiros continuam iguais — só a recência mudou',
  );
});

test('falha parcial preserva perfis, mas não confere saldo com snapshot incompleto', async () => {
  semearStoreComPerfil('cef', cachedCefProfile);
  state.saveState({
    lastBalanceDriftSeen: 'cef:10000',
    lastBalanceDriftAlert: 'cef:10000',
  });
  const result = await rodarFase({
    check: SEM_DRIFT,
    snapshots: new Map([['p-card', cardSnapshot]]),
    failures: new Map([['p-cef', 'unavailable']]),
    linkedAccounts: [linkedCef, linkedCard],
  });
  assert.equal(result.ctx.financialProfiles.get('cef').sourceState, 'stale');
  assert.equal(result.ctx.financialProfiles.get('cef').overdraft.contracted, 1000000);
  assert.equal(result.ctx.financialProfiles.get('card').sourceState, 'current');
  assert.equal(result.persistCalls, 1);
  assert.equal(financialProfileStore.read().accounts.cef.profile.overdraft.contracted, 1000000);
  assert.equal(result.ctx.balanceDrift.available, false);
  assert.equal(result.recebido, null, 'não calcula fingerprint com coleção incompleta');
  assert.equal(state.loadState().lastBalanceDriftSeen, 'cef:10000');
  assert.equal(state.loadState().lastBalanceDriftAlert, 'cef:10000');
  assert.match(result.avisos, /Conta Corrente A.*unavailable/);
  assert.doesNotMatch(result.avisos, /p-cef/);
});

test('failures unavailable sem rejection preserva gates do balance drift', async () => {
  semearStoreComPerfil('cef', cachedCefProfile);
  state.saveState({
    lastBalanceDriftSeen: 'cef:10000',
    lastBalanceDriftAlert: 'cef:10000',
  });

  const result = await rodarFase({
    check: SEM_DRIFT,
    snapshots: new Map(),
    failures: new Map([['p-cef', 'unavailable']]),
  });

  assert.equal(result.fetchCalls, 1);
  assert.equal(result.persistCalls, 1);
  assert.equal(result.ctx.financialProfiles.get('cef').sourceState, 'stale');
  assert.equal(result.ctx.balanceDrift.available, false);
  assert.equal(result.recebido, null, 'indisponibilidade não vira conferência vazia bem-sucedida');
  assert.equal(state.loadState().lastBalanceDriftSeen, 'cef:10000');
  assert.equal(state.loadState().lastBalanceDriftAlert, 'cef:10000');
});

test('falha global da autenticação preserva cache e não derruba a fase', async () => {
  semearStoreComPerfil('cef', cachedCefProfile);
  const result = await rodarFase({
    check: SEM_DRIFT,
    apiError: new Error('auth-token-secreto p-cef'),
  });
  assert.equal(result.ctx.balanceDrift.available, false);
  assert.equal(result.ctx.financialProfiles.get('cef').sourceState, 'stale');
  assert.equal(result.persistCalls, 1);
  assert.equal(financialProfileStore.read().accounts.cef.profile.overdraft.contracted, 1000000);
  assert.deepEqual(result.alertas, []);
  assert.doesNotMatch(result.avisos, /auth-token-secreto|p-cef/);
});

test('falha global de auth loga a classe do erro, não só "Pluggy indisponível"', async () => {
  const result = await rodarFase({
    check: SEM_DRIFT,
    apiError: new Error('PLUGGY_CLIENT_ID/PLUGGY_CLIENT_SECRET ausentes no .env.'),
  });
  assert.match(result.avisos, /classe: auth/);
});

test('dry-run resolve dados frescos em memória sem gravar os perfis', async () => {
  const before = financialProfileStore.read();
  const result = await rodarFase({
    check: SEM_DRIFT, snapshots: healthySnapshots, dryRun: true,
    linkedAccounts: [linkedCef, linkedCard],
  });
  assert.equal(result.ctx.financialProfiles.get('cef').sourceState, 'current');
  assert.equal(result.ctx.financialProfiles.get('card').creditCard.totalLimit, 1000000);
  assert.equal(result.persistCalls, 0);
  assert.deepEqual(financialProfileStore.read(), before);
});

test('sem credenciais ainda resolve o último perfil válido do cache', async () => {
  semearStoreComPerfil('cef', cachedCefProfile);
  const result = await rodarFase({ check: SEM_DRIFT, credentials: false });
  assert.equal(result.fetchCalls, 0);
  assert.equal(result.ctx.financialProfiles.get('cef').sourceState, 'current');
  assert.equal(result.ctx.financialProfiles.get('cef').overdraft.contracted, 1000000);
});

test('a divergência só alerta no SEGUNDO tick completo em que aparece', async () => {
  state.saveState({ lastBalanceDriftSeen: null, lastBalanceDriftAlert: null });

  const primeiro = await rodarFase({ check: COM_DRIFT });
  assert.deepEqual(primeiro.alertas, [], 'a primeira aparição pode ser a janela entre dois syncs');
  assert.equal(state.loadState().lastBalanceDriftSeen, 'cef:10000',
    'mas a observação precisa ficar registrada, senão nunca há segunda vez');
  assert.equal(state.loadState().lastBalanceDriftAlert ?? null, null);

  const segundo = await rodarFase({ check: COM_DRIFT });
  assert.equal(segundo.alertas.length, 1, 'confirmada, alerta');
  assert.match(segundo.alertas[0].corpo, /falta R\$ 100,00 de despesa no Actual/);
  assert.equal(state.loadState().lastBalanceDriftAlert, 'cef:10000');

  const terceiro = await rodarFase({ check: COM_DRIFT });
  assert.deepEqual(terceiro.alertas, [], 'a mesma divergência não alerta de novo');
});

test('voltar a bater limpa as duas marcas', async () => {
  state.saveState({ lastBalanceDriftSeen: 'cef:10000', lastBalanceDriftAlert: 'cef:10000' });
  const r = await rodarFase({ check: SEM_DRIFT });
  assert.deepEqual(r.alertas, []);
  assert.equal(state.loadState().lastBalanceDriftSeen, null);
  assert.equal(state.loadState().lastBalanceDriftAlert, null);
  assert.equal(r.ctx.balanceDrift.ok, true);
});

test('Pluggy fora do ar não alerta nem carimba estado', async () => {
  // Higiene não pode custar o tick, e uma API indisponível não é prova de
  // divergência: carimbar aqui apagaria a observação legítima do tick anterior.
  state.saveState({ lastBalanceDriftSeen: 'cef:10000', lastBalanceDriftAlert: null });
  const r = await rodarFase({ check: COM_DRIFT, apiError: new Error('ETIMEDOUT') });
  assert.deepEqual(r.alertas, []);
  assert.equal(state.loadState().lastBalanceDriftSeen, 'cef:10000', 'estado intocado');
  assert.equal(r.ctx.balanceDrift.available, false);
});

test('dry-run não escreve estado nem alerta', async () => {
  state.saveState({ lastBalanceDriftSeen: 'cef:10000', lastBalanceDriftAlert: null });
  const r = await rodarFase({ check: COM_DRIFT, dryRun: true });
  assert.deepEqual(r.alertas, []);
  assert.equal(state.loadState().lastBalanceDriftSeen, 'cef:10000');
  assert.equal(state.loadState().lastBalanceDriftAlert ?? null, null);
});

test('a fase pergunta à Pluggy pelos ids das contas, não por item', async () => {
  // Uma lista de itens envelhece a cada reconexão (a extinta `pluggy.itemIds`
  // apontava para itens aposentados). Uma guarda ancorada em item checaria item
  // morto e passaria verde para sempre; a âncora é `accounts.account_id`, que É o id da conta na Pluggy.
  state.saveState({ lastBalanceDriftSeen: null, lastBalanceDriftAlert: null });
  const r = await rodarFase({ check: SEM_DRIFT });
  assert.deepEqual(r.pedidos, ['p-cef']);
});

test('extrato só em dia útil: no sábado a conta marcada vai adiada para a guarda', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 8, 26, 22) });
  const r = await rodarFase({ check: SEM_DRIFT, extratoDiaUtil: ['cef'] });
  assert.deepEqual([...r.opcoes.deferred], ['cef']);
});

test('extrato só em dia útil: na terça a mesma conta volta a ser conferida', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 8, 29, 7, 5) });
  const r = await rodarFase({ check: SEM_DRIFT, extratoDiaUtil: ['cef'] });
  assert.deepEqual([...r.opcoes.deferred], []);
});

test('conta adiada divergente: não alerta e não apaga a memória dos gates', async () => {
  // Divergência da Conta Corrente A já alertada na sexta. Se o "ok" do sábado limpasse as
  // marcas, a mesma diferença constante realertaria no dia útil seguinte.
  state.saveState({ lastBalanceDriftSeen: 'cef:12500', lastBalanceDriftAlert: 'cef:12500' });
  const r = await rodarFase({ check: CEF_ADIADA });
  assert.deepEqual(r.alertas, []);
  assert.equal(state.loadState().lastBalanceDriftSeen, 'cef:12500');
  assert.equal(state.loadState().lastBalanceDriftAlert, 'cef:12500');
});

// Último resultado comparável da guarda, para as pendências do Dashboard
// (`actual/balance-check-store.js`). Só a coleta completa grava; dry-run e
// Pluggy fora deixam o documento como estava.
const { balanceCheckStore } = require('../actual');
const { fromBalanceCheck } = require('../actual/pendencias.js');
const { getDb } = require('../lib/db.js');
const { esquecerDocumentos } = require('./_documentos.js');
const esquecerGuarda = () => getDb().prepare("DELETE FROM documentos WHERE nome = 'balance-check'").run();
const DRIFT_REAL = { ...COM_DRIFT, drifts: [{ ...COM_DRIFT.drifts[0], kind: 'BANK' }] };

test('o resultado da guarda fica gravado, e só a divergência repetida vira pendência', async () => {
  esquecerGuarda();
  state.saveState({ lastBalanceDriftSeen: null, lastBalanceDriftAlert: null });

  await rodarFase({ check: DRIFT_REAL });
  let doc = balanceCheckStore.read();
  assert.deepEqual([doc.streak, doc.fingerprint, doc.compared], [1, 'cef:10000', 1]);
  assert.deepEqual(doc.drifts, [{ id: 'cef', name: 'Conta Corrente A', kind: 'BANK', ledger: -1498466, bank: -1508466, diff: 10000 }]);
  assert.deepEqual(fromBalanceCheck(doc, new Date()), [], 'primeira aparição: ainda não é pendência');

  await rodarFase({ check: DRIFT_REAL });
  doc = balanceCheckStore.read();
  assert.equal(doc.streak, 2);
  assert.deepEqual(fromBalanceCheck(doc, new Date()).map(item => [item.id, item.amount]), [['saldo:cef', 10000]]);

  await rodarFase({ check: SEM_DRIFT });
  doc = balanceCheckStore.read();
  assert.deepEqual([doc.streak, doc.drifts.length, doc.compared], [0, 0, 4], 'voltou a bater: a pendência some sozinha');
});

test('Pluggy fora e dry-run não mexem no resultado gravado da guarda', async () => {
  esquecerGuarda();
  await rodarFase({ check: DRIFT_REAL });
  const antes = balanceCheckStore.read();

  await rodarFase({ check: SEM_DRIFT, apiError: new Error('ETIMEDOUT') });
  assert.deepEqual(balanceCheckStore.read(), antes, 'API fora não é prova de que o saldo bateu');
  await rodarFase({ check: SEM_DRIFT, dryRun: true });
  assert.deepEqual(balanceCheckStore.read(), antes, 'dry-run não escreve');
});
