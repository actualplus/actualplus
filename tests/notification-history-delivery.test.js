'use strict';
require('./_setup');

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('../config/config.js');
const historyPath = require.resolve('../lib/notification-history.js');
const pipelinePath = require.resolve('../orchestration/pipeline.js');
const notifyPath = require.resolve('../integrations/notify.js');
const webpushPath = require.resolve('../integrations/webpush');
const utilsPath = require.resolve('../lib/utils.js');
const pagedataPath = require.resolve('../daemon/pagedata.js');
const { alertasFacts } = require('../web/dashboard-model.js');

const { openDatabase, getDb } = require('../lib/db.js');

/** Histórico real num banco temporário: o contrato testado é o de produção. */
function tempHistory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sino-pipeline-'));
  const filePath = path.join(dir, 'notificacoes.json');
  const db = openDatabase(path.join(dir, 'historico.sqlite'));
  return require('../lib/notification-history.js').createNotificationHistory({ db, filePath, onWarning: () => {} });
}

function limparHistoricoGlobal() {
  const db = getDb();
  db.prepare('DELETE FROM notificacoes').run();
  db.prepare("DELETE FROM importacoes_legado WHERE nome = 'notificacoes'").run();
  fs.rmSync(require('../lib/notification-history.js').filePath, { force: true });
}

beforeEach(limparHistoricoGlobal);

const cacheEntry = (pathName, exports) => ({ id: pathName, filename: pathName, loaded: true, exports });

/** @param {{ctx: any, webpush?: any, history: any, state?: object, pushoverAccepted?: boolean}} opts */
async function run({ ctx, webpush = {}, history, state = {}, pushoverAccepted = true }) {
  /** @type {Record<string, any>} */
  const cache = require.cache;
  const previous = {
    pipeline: require.cache[pipelinePath], notify: require.cache[notifyPath],
    webpush: require.cache[webpushPath], utils: require.cache[utilsPath],
    pagedata: require.cache[pagedataPath], history: require.cache[historyPath],
  };
  const originalWebpush = { ...config.webpush };
  const originalPushover = { ...config.pushover };
  const notify = require('../integrations/notify.js');
  const utils = require('../lib/utils.js');
  const realHistory = require('../lib/notification-history.js');

  /** @type {any[]} */ const pushovers = [];
  const broadcastsReal = [];

  cache[notifyPath] = /** @type {any} */ (cacheEntry(notifyPath, {
    ...notify,
    sendPushover: async (title, body, opts) => {
      pushovers.push({ title, body, ...opts });
      return pushoverAccepted
        ? { accepted: true, status: 200, reason: 'ok' }
        : { accepted: false, status: 200, reason: 'api' };
    },
  }));
  cache[webpushPath] = /** @type {any} */ (cacheEntry(webpushPath, {
    isConfigured: () => webpush !== null,
    broadcastWebPush: async payload => {
      broadcastsReal.push(payload);
      const sent = webpush?.sentByTag?.[payload.tag] ?? webpush?.sent ?? 1;
      return { sent, failed: sent > 0 ? 0 : 1, pruned: 0 };
    },
  }));
  let saved = { ...state };
  cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    loadState: () => saved,
    saveState: patch => { saved = { ...saved, ...patch }; },
  }));
  cache[pagedataPath] = /** @type {any} */ (cacheEntry(pagedataPath, {
    _buildAlertasData: async () => alertasFacts({ overdue: ctx.overdueSchedules ?? [] }),
  }));
  cache[historyPath] = /** @type {any} */ (cacheEntry(historyPath, {
    ...realHistory,
    record: input => history.record(input),
    reconcile: conditions => history.reconcile(conditions),
  }));
  delete require.cache[pipelinePath];

  Object.assign(config.webpush, { enable: true, detail: 'full', ...webpush });
  Object.assign(config.pushover, { user: 'u', token: 't' });
  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false, ANY_EMAIL_FLAG: false });
    await pipeline.doNotifications({ warnings: [], ...ctx });
    return { pipeline, broadcasts: broadcastsReal, pushovers, saved };
  } finally {
    Object.assign(config.webpush, originalWebpush);
    Object.assign(config.pushover, originalPushover);
    for (const [pathName, entry] of /** @type {[string, any][]} */ ([
      [pipelinePath, previous.pipeline], [notifyPath, previous.notify],
      [webpushPath, previous.webpush], [utilsPath, previous.utils],
      [pagedataPath, previous.pagedata], [historyPath, previous.history],
    ])) {
      if (entry) cache[pathName] = /** @type {any} */ (entry);
      else delete cache[pathName];
    }
    delete require.cache[pipelinePath];
  }
}

const ctxBase = () => ({
  overdueSchedules: [{ id: 's1', name: 'Aluguel', daysLate: 3, amount: -250000 }],
  overdraftAccounts: [], negativeAccounts: [], atypicalTxns: [],
  onBudgetBalances: {}, offBudgetBalances: {}, daySummary: null,
  scheduleInfo: null, netWorthHistory: [],
});

test('push entregue registra o alerta no histórico, sem duplicar no tick seguinte', async () => {
  const history = tempHistory();
  const first = await run({ ctx: ctxBase(), history });
  assert.equal(first.broadcasts.length, 1);

  let items = history.list({}).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].key, 'alert:type:overdue');
  assert.deepEqual(items[0].channels, ['push']);
  assert.equal(items[0].title, 'Conta atrasada');
  assert.equal(items[0].href, '/');

  await run({ ctx: ctxBase(), history });
  items = history.list({}).items;
  assert.equal(items.length, 1, 'alerta persistente não vira linha nova a cada tick');
});

test('fallback no Pushover também registra o tipo que não foi por Web Push', async () => {
  const history = tempHistory();
  await run({
    ctx: { ...ctxBase(), negativeAccounts: [{ name: 'Conta Corrente A', balance: -50000 }] },
    webpush: { sentByTag: { 'actualplus-alert-overdue': 0, 'actualplus-alert-negative': 1 } },
    history,
  });
  const items = history.list({}).items;
  assert.deepEqual(items.map(item => item.key).sort(),
    ['alert:type:negative', 'alert:type:overdue']);
  for (const item of items) assert.ok(item.channels.includes('push'));
});

test('Pushover rejeitado não registra o canal e deixa o tipo pendente para o próximo tick', async () => {
  const history = tempHistory();
  const ctx = { ...ctxBase(), negativeAccounts: [{ name: 'Conta Corrente A', balance: -50000 }] };
  const webpush = { sentByTag: { 'actualplus-alert-overdue': 0, 'actualplus-alert-negative': 1 } };
  const first = await run({ ctx, webpush, pushoverAccepted: false, history });

  assert.equal(first.pushovers.length, 1, 'o fallback foi tentado');
  let items = history.list({}).items;
  assert.deepEqual(items.map(item => item.key), ['alert:type:negative'],
    'só o tipo confirmado pelo Web Push entra no histórico');
  assert.deepEqual(items[0].channels, ['push']);

  // O fingerprint não avançou para o tipo rejeitado: o tick seguinte reenvia.
  const second = await run({ ctx, webpush, state: first.saved, history });
  assert.equal(second.pushovers.length, 1);
  items = history.list({}).items;
  assert.deepEqual(items.map(item => item.key).sort(),
    ['alert:type:negative', 'alert:type:overdue']);
  for (const item of items) assert.ok(item.channels.includes('push'));
});

test('sem Web Push e com Pushover rejeitado, nenhum canal é registrado', async () => {
  const history = tempHistory();
  const first = await run({ ctx: ctxBase(), webpush: null, pushoverAccepted: false, history });
  assert.equal(first.pushovers.length, 1);
  assert.equal(history.list({}).items.length, 0,
    'entrega não confirmada não pode aparecer como push');

  const second = await run({ ctx: ctxBase(), webpush: null, state: first.saved, history });
  assert.equal(second.pushovers.length, 1, 'o alerta pendente é tentado de novo');
  const items = history.list({}).items;
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].channels, ['push']);
});

test('e-mail de relatório registra a publicação no dia e deduplica reenvio', async () => {
  const history = tempHistory();
  const { pipeline } = await run({ ctx: ctxBase(), history });
  pipeline._recordReportEmail('daily', { date: '2026-11-22' });
  pipeline._recordReportEmail('daily', { date: '2026-11-22' });
  pipeline._recordReportEmail('daily', { date: '2026-11-23' });

  const reports = history.list({}).items.filter(item => item.kind === 'report');
  assert.equal(reports.length, 2, 'reenvio do mesmo dia atualiza; o dia seguinte é outro evento');
  assert.equal(reports[0].channels[0], 'email');
  assert.match(reports[0].title, /Resumo diário/);
  assert.equal(reports[0].href, '/');
});

test('todos os relatórios publicados têm chave, título e destino internos', async () => {
  const history = tempHistory();
  const { pipeline } = await run({ ctx: ctxBase(), history });
  for (const id of ['morning', 'daily', 'weekly', 'monthly', 'big4', 'spending', 'budget', 'annual']) {
    pipeline._recordReportEmail(id, { date: '2026-11-22' });
  }
  const items = history.list({}).items.filter(item => item.kind === 'report');
  assert.equal(items.length, 8);
  assert.deepEqual(items.map(item => item.key).sort(), [
    'report:annual:2026-11-22', 'report:big4:2026-11-22', 'report:budget:2026-11-22', 'report:daily:2026-11-22',
    'report:monthly:2026-11-22', 'report:morning:2026-11-22', 'report:spending:2026-11-22',
    'report:weekly:2026-11-22',
  ]);
  for (const item of items) {
    assert.equal(item.kind, 'report');
    assert.match(item.href, /^\//);
    assert.ok(item.title.length > 0);
  }
});

test('retrato ativo alimenta o histórico e a resolução preserva o registro', () => {
  const pagedata = require('../daemon/pagedata.js');
  const history = require('../lib/notification-history.js');
  limparHistoricoGlobal();

  pagedata._recordActiveAlerts(alertasFacts({
    overdue: [{ amount: -1000 }], configuration: { blocked: 1 },
  }));
  let items = history.list({}).items;
  assert.deepEqual(items.map(item => item.key).sort(),
    ['alert:row:configuracao:pausada', 'alert:type:overdue']);
  for (const item of items) {
    assert.deepEqual(item.channels, ['bell']);
    assert.equal(item.resolvedAt, null);
  }
  assert.equal(items.find(item => item.key === 'alert:type:overdue').href, '/?mes=' + require('../lib/format-shared.js').todayMonth() + '#dash-upcoming');
  assert.equal(items.find(item => item.key === 'alert:row:configuracao:pausada').href, '/configuracao');

  pagedata._recordActiveAlerts(alertasFacts({ overdue: [], configuration: { blocked: 0 } }));
  items = history.list({}).items;
  assert.equal(items.length, 2, 'resolvidos continuam no histórico');
  assert.ok(items.every(item => item.resolvedAt), 'condição sumiu: resolvidos');
});

test('fonte que falhou (não conferida) não resolve os alertas ativos', () => {
  const pagedata = require('../daemon/pagedata.js');
  const history = require('../lib/notification-history.js');
  limparHistoricoGlobal();

  pagedata._recordActiveAlerts(alertasFacts({ overdue: [{ amount: -1000 }] }));
  pagedata._recordActiveAlerts(alertasFacts({ overdue: null }));
  const items = history.list({}).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].resolvedAt, null);
  assert.match(items[0].title, /agendamentos? atrasados?/);
});

test('push de várias contas do mesmo tipo registra uma linha por conta', async () => {
  const history = tempHistory();
  await run({
    ctx: {
      ...ctxBase(),
      overdueSchedules: [],
      staleDebts: [
        { id: 'financiamento', rotulo: 'Dívida Imóvel', lastEntryDate: '2026-10-01', daysSince: 40 },
        { id: 'credora', rotulo: 'CREDORA', lastEntryDate: null, daysSince: null },
      ],
      alertChecks: { 'stale-debt': true },
    },
    history,
  });
  let items = history.list({}).items;
  assert.deepEqual(items.map(item => item.key).sort(),
    ['alert:row:divida:credora', 'alert:row:divida:financiamento']);
  for (const item of items) assert.ok(item.channels.includes('push'));

  // O retrato do sino das mesmas contas une os canais na mesma linha.
  history.recordActive([
    { key: 'alert:row:divida:credora', kind: 'alert', tone: 'warn', title: 'CREDORA · dívida parada' },
    { key: 'alert:row:divida:financiamento', kind: 'alert', tone: 'warn', title: 'Dívida Imóvel · dívida parada' },
  ], { unchecked: false });
  items = history.list({}).items;
  assert.equal(items.length, 2, 'push e sino não duplicam a mesma conta');
  for (const item of items) assert.deepEqual(item.channels.sort(), ['bell', 'push']);
  assert.ok(items.find(item => item.key === 'alert:row:divida:credora').title.includes('CREDORA'));
});

test('condição de push conferida resolve; fonte não conferida mantém aberto', async () => {
  const history = tempHistory();
  const comCheque = {
    ...ctxBase(),
    overdueSchedules: [],
    overdraftAccounts: [{ name: 'Banco', balance: -5000, limit: 4000, pct: 1.25, tier: 'critico' }],
    alertChecks: { overdue: true, overdraft: true },
  };
  await run({ ctx: comCheque, history });
  let item = history.list({}).items.find(i => i.key === 'alert:type:overdraft');
  assert.ok(item, 'push do cheque especial registrado');
  assert.equal(item.resolvedAt, null);

  // A fonte não foi conferida: o alerta não pode ser resolvido por ausência.
  await run({ ctx: { ...ctxBase(), overdueSchedules: [] }, history });
  item = history.list({}).items.find(i => i.key === 'alert:type:overdraft');
  assert.equal(item.resolvedAt, null);

  // Fonte conferida e condição ausente: resolve.
  await run({
    ctx: { ...ctxBase(), overdueSchedules: [], alertChecks: { overdue: true, overdraft: true } },
    history,
  });
  item = history.list({}).items.find(i => i.key === 'alert:type:overdraft');
  assert.ok(item.resolvedAt);

  // Reaparece: nova ocorrência, não lida.
  await run({ ctx: comCheque, history });
  const ocorrencias = history.list({}).items.filter(i => i.key === 'alert:type:overdraft');
  assert.equal(ocorrencias.length, 2);
  assert.equal(ocorrencias[0].resolvedAt, null);
  assert.equal(ocorrencias[0].readAt, null);
  assert.ok(ocorrencias[1].resolvedAt);
});

test('falha no histórico não impede o push nem derruba o tick', async () => {
  const quebrado = { record: () => { throw new Error('disco cheio'); } };
  const result = await run({ ctx: ctxBase(), history: quebrado });
  assert.equal(result.broadcasts.length, 1, 'o push saiu mesmo sem histórico');
  assert.equal(result.pushovers.length, 0);
});

test('fatura paga no cheque especial entrega cada episódio uma vez, mesmo após leitura indisponível', async () => {
  const { monthKey } = require('../lib/dates.js');
  const month = monthKey(new Date());
  const history = tempHistory();
  const first = { id: 'tx-1', contaId: 'bank', data: month + '-01' };
  const second = { ...first, id: 'tx-2', data: month + '-02' };
  const read = (billPaidOverdraft, state, checked = true) => run({ history, state,
    ctx: { ...ctxBase(), overdueSchedules: [], billPaidOverdraft,
      alertChecks: { 'bill-overdraft': checked } },
  });
  const initial = await read([first], {});
  assert.equal(initial.broadcasts.length, 1);
  assert.match(initial.broadcasts[0].body, new RegExp(first.data));
  const unread = await read([], initial.saved, false);
  assert.equal(unread.broadcasts.length, 0);
  assert.equal(history.list({}).items[0].resolvedAt, null);
  const next = await read([first, second], unread.saved);
  assert.equal(next.broadcasts.length, 1);
  assert.match(next.broadcasts[0].body, new RegExp(second.data));
  assert.doesNotMatch(next.broadcasts[0].body, new RegExp(first.data));
  assert.equal((await read([second, first], next.saved)).broadcasts.length, 0);
  assert.equal(history.list({}).items.length, 2);

  await read([], next.saved);
  assert.ok(history.list({}).items.every(item => item.resolvedAt));
});

test('na virada do mês, entrega pagamento sincronizado em atraso sem repetir o anterior', async () => {
  const { monthKey, addMonths } = require('../lib/dates.js');
  const now = new Date();
  const month = monthKey(now);
  const previousMonth = addMonths(month + '-01', -1).slice(0, 7);
  const { _markCreditSignals } = /** @type {any} */ (require('../orchestration/pipeline.js'));
  const { buildAlertFingerprint } = require('../lib/state.js');
  const delivered = { id: 'entregue', contaId: 'bank', data: previousMonth + '-27' };
  const late = { ...delivered, id: 'atrasado', data: previousMonth + '-28' };
  const ctx = { ...ctxBase(), overdueSchedules: [], billPaidOverdraft: [] };
  _markCreditSignals(ctx, key => ({
    pagamentoFaturaChequeEspecial: key === previousMonth
      ? { ocorreu: true, ocorrencias: [delivered, late] } : { ocorreu: false },
  }), now);
  assert.deepEqual(ctx.billPaidOverdraft, [delivered, late]);
  const history = tempHistory();
  const initial = await run({ ctx, history,
    state: { alertFingerprint: buildAlertFingerprint({ ...ctx, billPaidOverdraft: [delivered] }) },
  });
  assert.equal(initial.broadcasts.length, 1);
  assert.match(initial.broadcasts[0].body, new RegExp(late.data));
  assert.doesNotMatch(initial.broadcasts[0].body, new RegExp(delivered.data));
  assert.equal((await run({ ctx, history, state: initial.saved })).broadcasts.length, 0);
});
