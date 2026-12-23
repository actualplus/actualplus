'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const config = require('../config/config.js');

const pipelinePath = require.resolve('../orchestration/pipeline.js');
const notifyPath   = require.resolve('../integrations/notify.js');
const webpushPath  = require.resolve('../integrations/webpush');
const utilsPath    = require.resolve('../lib/utils.js');
const pagedataPath = require.resolve('../daemon/pagedata.js');
const { alertasFacts, alertasView } = require('../web/dashboard-model.js');

const cacheEntry = (path, exports) => ({ id: path, filename: path, loaded: true, exports });

/**
 * Roda `doNotifications` com os dois transportes espionados e o estado em
 * memória, e devolve o que cada canal recebeu.
 *
 * @param {{ctx: object, webpush?: any|null, pushover?: object, state?: object, facts?: any }} opts
 */
async function run({ ctx, webpush = {}, pushover = {}, state = {}, facts = null }) {
  const previous = {
    pipeline: require.cache[pipelinePath],
    notify:   require.cache[notifyPath],
    webpush:  require.cache[webpushPath],
    utils:    require.cache[utilsPath],
    pagedata: require.cache[pagedataPath],
  };
  const originalWebpushCfg  = { ...config.webpush };
  const originalPushoverCfg = { ...config.pushover };
  const notify = require('../integrations/notify.js');
  const utils  = require('../lib/utils.js');

  /** @type {any[]} */ const pushovers  = [];
  /** @type {any[]} */ const broadcasts = [];
  /** @type {object} */ let saved = { ...state };

  require.cache[notifyPath] = /** @type {any} */ (cacheEntry(notifyPath, {
    ...notify,
    sendPushover: async (title, body, opts) => {
      pushovers.push({ title, body, ...opts });
      return { accepted: true, status: 200, reason: 'ok' };
    },
  }));
  require.cache[webpushPath] = /** @type {any} */ (cacheEntry(webpushPath, {
    isConfigured: () => webpush !== null,
    broadcastWebPush: async payload => {
      broadcasts.push(payload);
      const sent = webpush?.sentByTag?.[payload.tag] ?? webpush?.sent ?? 1;
      return { sent, failed: sent > 0 ? 0 : 1, pruned: 0 };
    },
  }));
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    loadState: () => saved,
    saveState: patch => { saved = { ...saved, ...patch }; },
  }));
  // O badge sai dos fatos do /api/alertas: aqui eles são injetados (o padrão são
  // os atrasados do ctx), e `Error` simula a leitura que falhou.
  const alertFacts = facts ?? alertasFacts({ overdue: ctx.overdueSchedules ?? [] });
  require.cache[pagedataPath] = /** @type {any} */ (cacheEntry(pagedataPath, {
    _buildAlertasData: async () => {
      if (alertFacts instanceof Error) throw alertFacts;
      return alertFacts;
    },
  }));
  delete require.cache[pipelinePath];

  Object.assign(config.webpush, { enable: true, detail: 'full', ...webpush });
  Object.assign(config.pushover, { user: 'u', token: 't', ...pushover });

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false, ANY_EMAIL_FLAG: false });
    await pipeline.doNotifications({ warnings: [], ...ctx });
    return { pushovers, broadcasts, saved };
  } finally {
    Object.assign(config.webpush, originalWebpushCfg);
    Object.assign(config.pushover, originalPushoverCfg);
    for (const [path, entry] of Object.entries({
      [pipelinePath]: previous.pipeline, [notifyPath]: previous.notify,
      [webpushPath]: previous.webpush, [utilsPath]: previous.utils,
      [pagedataPath]: previous.pagedata,
    })) {
      if (entry) require.cache[path] = /** @type {any} */ (entry);
      else delete require.cache[path];
    }
    delete require.cache[pipelinePath];
  }
}

// O fallback do alerta é o único Pushover com som próprio.
const isAlert = m => m.sound === 'siren';

/** ctx com um agendamento atrasado — alerta acionável clássico. */
const overdueCtx = () => ({
  overdueSchedules:  [{ id: 's1', name: 'Aluguel', daysLate: 3, amount: -250000 }],
  overdraftAccounts: [], negativeAccounts: [], atypicalTxns: [],
  onBudgetBalances: {}, offBudgetBalances: {}, daySummary: null,
  scheduleInfo: null, netWorthHistory: [],
});

// ─── ROTEAMENTO ──────────────────────────────────────────────────────────────

test('alerta acionável sai por Web Push, não pelo Pushover', async () => {
  const { broadcasts, pushovers } = await run({ ctx: overdueCtx() });

  assert.equal(broadcasts.length, 1);
  // Título é o rótulo do tipo, corpo é o caso — nunca a mesma frase duas vezes.
  assert.equal(broadcasts[0].title, '🔴 Conta atrasada');
  assert.match(broadcasts[0].body, /Aluguel/);
  // `overdue` aponta para o dashboard, que é onde os agendamentos de hoje
  // aparecem.
  assert.equal(broadcasts[0].path, '/');
  assert.deepEqual(pushovers.filter(isAlert), [], 'alerta não deve duplicar no Pushover');
});

test('o destino é o do tipo — é o que dá sentido a mover de canal', async () => {
  // Agora que o toque abre o app de verdade, a rota deixa de ser decorativa.
  const overdraft = await run({
    ctx: { ...overdueCtx(), overdueSchedules: [],
      overdraftAccounts: [{ name: 'Conta Corrente A', tier: 'critico', pct: 0.82, balance: -820000, used: 820000 }] },
  });
  assert.equal(overdraft.broadcasts[0].path, '/contas');

  const atypical = await run({
    ctx: { ...overdueCtx(), overdueSchedules: [],
      atypicalTxns: [{ id: 'tx-mercado', date: '2026-09-14', category: 'Mercado', group: 'g', categoryId: 'c', account: 'Banco', description: '', amount: 90000, median: 20000, ratio: 4.5 }] },
  });
  assert.equal(atypical.broadcasts[0].path, '/insights');
});

test('cada tipo tem tag própria — não colapsa com outro alerta nem com transações novas', async () => {
  const { broadcasts } = await run({
    ctx: { ...overdueCtx(),
      negativeAccounts: [{ name: 'Conta Corrente A', balance: -50000 }] },
  });
  assert.deepEqual(broadcasts.map(b => b.tag).sort(),
    ['actualplus-alert-negative', 'actualplus-alert-overdue']);
  for (const b of broadcasts) {
    assert.notEqual(b.tag, 'actualplus-new-txns');
    assert.notEqual(b.tag, 'actualplus-version');
  }
});

test('um push por tipo, cada um com seu título e destino', async () => {
  const { broadcasts } = await run({
    ctx: { ...overdueCtx(),
      negativeAccounts: [{ name: 'Conta Corrente A', balance: -50000 }] },
  });
  assert.equal(broadcasts.length, 2);
  const byTag = Object.fromEntries(broadcasts.map(b => [b.tag, b]));
  assert.equal(byTag['actualplus-alert-overdue'].title, '🔴 Conta atrasada');
  assert.equal(byTag['actualplus-alert-overdue'].path, '/');
  assert.equal(byTag['actualplus-alert-negative'].title, '🔴 Saldo negativo');
  assert.equal(byTag['actualplus-alert-negative'].path, '/contas');
});

test('o alerta leva o badge com a contagem de linhas CRÍTICAS do sino, a mesma do cliente', async () => {
  // Badging API (iOS 16.4+): o service worker escreve o número no ícone durante
  // o push, com o app fechado. Só críticos: normalmente zero e sempre acionável.
  // Os fatos são os do /api/alertas e a conta é a de `alertBadgeCount`, a mesma
  // que o sino usa no app aberto.
  const dois = await run({
    ctx: { ...overdueCtx(), overdueSchedules: [
      { id: 's1', name: 'Aluguel', daysLate: 3, amount: -250000 },
      { id: 's2', name: 'Escola', daysLate: 1, amount: -500000 },
    ] },
  });
  assert.equal(dois.broadcasts[0].badge, 1, 'atrasados são UMA linha crítica, não dois');

  const comOutroCritico = alertasFacts({
    overdue: [{ amount: -100 }],
    configuration: { blocked: 2 },
  });
  const duplo = await run({ ctx: overdueCtx(), facts: comOutroCritico });
  assert.equal(duplo.broadcasts[0].badge, alertasView(comOutroCritico).critical);
  assert.equal(duplo.broadcasts[0].badge, 2);

  // Só avisos no sino: o ícone é limpo (0 faz o service worker chamar clearAppBadge).
  const soAvisos = alertasFacts({ overdue: [], uncategorized: { count: 3, total: 4500 } });
  const semCritico = await run({
    ctx: { ...overdueCtx(), overdueSchedules: [],
      overdraftAccounts: [{ name: 'Conta Corrente A', tier: 'critico', pct: 0.82, balance: -820000, used: 820000 }] },
    facts: soAvisos,
  });
  assert.equal(alertasView(soAvisos).total, 1);
  assert.equal(semCritico.broadcasts[0].badge, 0);
});

test('sem os fatos do sino o push segue sem badge, deixando o ícone como está', async () => {
  const { broadcasts } = await run({ ctx: overdueCtx(), facts: new Error('agenda boom') });
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].badge, undefined);
});

test('sem Web Push configurado, o alerta continua indo ao Pushover', async () => {
  // Quem nunca ativou o PWA não pode parar de receber conta atrasada.
  const { broadcasts, pushovers } = await run({ ctx: overdueCtx(), webpush: null });

  assert.equal(broadcasts.length, 0);
  const alerts = pushovers.filter(isAlert);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].priority, 1);
});

test('Web Push configurado mas sem aparelho alcançável cai no Pushover', async () => {
  // Alerta é acionável demais para sumir em silêncio.
  const { broadcasts, pushovers } = await run({ ctx: overdueCtx(), webpush: { sent: 0 } });

  assert.equal(broadcasts.length, 1);
  const alerts = pushovers.filter(isAlert);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].title, '🔴 Conta atrasada');
  assert.match(alerts[0].body, /Aluguel/);
});

// ─── CREDENCIAIS ─────────────────────────────────────────────────────────────

test('sem credencial de Pushover, o alerta ainda sai por Web Push', async () => {
  const { broadcasts } = await run({ ctx: overdueCtx(), pushover: { user: '', token: '' } });
  assert.equal(broadcasts.length, 1);
});

// ─── GATE DE FINGERPRINT ─────────────────────────────────────────────────────

test('mesmo conjunto de alertas não reenvia no tick seguinte', async () => {
  const first = await run({ ctx: overdueCtx() });
  assert.equal(first.broadcasts.length, 1);

  const second = await run({ ctx: overdueCtx(), state: first.saved });
  assert.equal(second.broadcasts.length, 0, 'alerta persistente não pode virar spam');
});

test('alerta novo no conjunto dispara de novo', async () => {
  const first = await run({ ctx: overdueCtx() });
  const ctx2 = overdueCtx();
  ctx2.negativeAccounts = [{ name: 'Conta Corrente A', balance: -50000 }];

  const second = await run({ ctx: ctx2, state: first.saved });
  assert.equal(second.broadcasts.length, 1);
  assert.match(second.broadcasts[0].body, /Conta Corrente A/);
});

// O ponto de separar por tipo: um tipo novo não ressuscita os que já estavam
// presentes e não mudaram.
test('dedup por tipo: só o tipo que mudou reenvia', async () => {
  const first = await run({
    ctx: { ...overdueCtx(), negativeAccounts: [{ name: 'Conta Corrente A', balance: -50000 }] },
  });
  assert.equal(first.broadcasts.length, 2, 'as duas primeiras saem');

  // Atrasado muda (aparece outro); o saldo negativo continua idêntico.
  const ctx2 = overdueCtx();
  ctx2.overdueSchedules = [
    { id: 's1', name: 'Aluguel', daysLate: 3, amount: -250000 },
    { id: 's2', name: 'Escola', daysLate: 1, amount: -500000 },
  ];
  ctx2.negativeAccounts = [{ name: 'Conta Corrente A', balance: -50000 }];

  const second = await run({ ctx: ctx2, state: first.saved });
  assert.deepEqual(second.broadcasts.map(b => b.tag), ['actualplus-alert-overdue']);
});

test('falha parcial não consome o tipo que nenhum aparelho recebeu', async () => {
  const ctx = {
    ...overdueCtx(),
    negativeAccounts: [{ name: 'Conta Corrente A', balance: -50000 }],
  };
  const first = await run({
    ctx,
    webpush: { sentByTag: {
      'actualplus-alert-overdue': 0,
      'actualplus-alert-negative': 1,
    } },
    pushover: { user: '', token: '' },
  });
  assert.equal(first.broadcasts.length, 2);

  const retry = await run({ ctx, state: first.saved });
  assert.deepEqual(retry.broadcasts.map(b => b.tag), ['actualplus-alert-overdue'],
    'o tipo entregue fica deduplicado e o tipo recusado volta no tick seguinte');
  assert.equal(retry.broadcasts[0].badge, 1,
    'qualquer push reenviado precisa carregar o badge atual');
});

test('falha parcial cai no Pushover agregado e confirma o conjunto após o fallback', async () => {
  const ctx = {
    ...overdueCtx(),
    negativeAccounts: [{ name: 'Conta Corrente A', balance: -50000 }],
  };
  const first = await run({
    ctx,
    webpush: { sentByTag: {
      'actualplus-alert-overdue': 0,
      'actualplus-alert-negative': 1,
    } },
  });
  const alerts = first.pushovers.filter(isAlert);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].body, /Aluguel/);
  assert.match(alerts[0].body, /Conta Corrente A/);

  const retry = await run({ ctx, state: first.saved });
  assert.equal(retry.broadcasts.length, 0, 'fallback confirmado não deve realertar');
});

// Saldo e transação mudarem não gera mensagem: o aviso de transação nova é o
// Web Push da fase `webPushNewTxns`, fora do fim de tick.
test('sem alertas nenhum canal é acionado, mesmo com saldo e transações novos', async () => {
  const { broadcasts, pushovers } = await run({
    ctx: {
      overdueSchedules: [], overdraftAccounts: [], negativeAccounts: [], atypicalTxns: [],
      onBudgetBalances: { a: { name: 'Conta B', balance: 100000 } }, offBudgetBalances: {},
      daySummary: { txnCount: 3, totalSpent: -5000, totalIncome: 0, byCategory: [], topTransactions: [] },
      scheduleInfo: { schedules: [{ name: 'Aluguel', amount: -250000, paid: false }] },
      netWorthHistory: [],
    },
  });
  assert.deepEqual(broadcasts, []);
  assert.deepEqual(pushovers, []);
});

test('preferência en localiza o push e o fallback do Pushover sem mudar rota/tag', async () => {
  const previous = config.localization.locale;
  const previousUrl = config.frontend.publicUrl;
  config.localization.locale = 'en';
  config.frontend.publicUrl = 'https://actual.example.com';
  try {
    const web = await run({ ctx: overdueCtx() });
    assert.equal(web.broadcasts[0].title, '🔴 Overdue bill');
    assert.equal(web.broadcasts[0].body, 'Aluguel — R$\u00A02,500.00 · 3d');
    assert.equal(web.broadcasts[0].path, '/');
    assert.equal(web.broadcasts[0].tag, 'actualplus-alert-overdue');

    const fallback = await run({ ctx: overdueCtx(), webpush: null });
    const alert = fallback.pushovers.filter(isAlert)[0];
    assert.equal(alert.title, '🔴 Overdue bill');
    assert.equal(alert.urlTitle, 'View details');
    assert.equal(alert.url, 'https://actual.example.com/', 'o destino não muda com o idioma');
  } finally {
    config.localization.locale = previous;
    config.frontend.publicUrl = previousUrl;
  }
});

test('trocar o idioma não reenvia alerta já entregue', async () => {
  const previous = config.localization.locale;
  config.localization.locale = 'en';
  try {
    const first = await run({ ctx: overdueCtx() });
    assert.equal(first.broadcasts.length, 1);
    config.localization.locale = 'pt-BR';
    const second = await run({ ctx: overdueCtx(), state: first.saved });
    assert.equal(second.broadcasts.length, 0, 'o fingerprint não depende do texto traduzido');
  } finally {
    config.localization.locale = previous;
  }
});
