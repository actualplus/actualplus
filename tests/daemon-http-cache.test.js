'use strict';
// @ts-check
require('./_setup');

/**
 * Rotas de tela com resposta guardada (`_dataRoute` com `cache: true`): ETag,
 * 304 para quem já tem a versão, escrita pelo app e fim de tick invalidam, e
 * o fim do tick deixa as rotas recalculadas para o próximo pedido.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, req, login, dadosMudaram } = require('./_http-helpers.js');
const actual = require('../actual');
const { buildWeekendFixture } = require('../tools/screenshots/weekend-fixture.js');
const { todayMonth, prevMonth, nextMonth } = require('../lib/format-shared.js');

const ROTA = '/api/insights/finais-de-semana';

/** Servidor com o montador dos finais de semana contando chamadas. */
async function cenario(t) {
  const original = actual.fetchWeekendSpending;
  t.after(() => { actual.fetchWeekendSpending = original; });
  let calculos = 0;
  actual.fetchWeekendSpending = () => { calculos++; return buildWeekendFixture(); };
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  /** @param {string} rota @param {Record<string, string>} [headers] */
  const get = (rota, headers = {}) => req(server.port, rota, { headers: { cookie, ...headers } });
  return { server, cookie, get, calculos: () => calculos };
}

test('resposta guardada: ETag, no-store, e o segundo pedido não recalcula', async (t) => {
  const c = await cenario(t);
  const primeira = await c.get(ROTA);
  assert.equal(primeira.status, 200);
  assert.match(String(primeira.headers.etag), /^"[\w-]{16}"$/);
  assert.equal(primeira.headers['cache-control'], 'no-store');
  const segunda = await c.get(ROTA);
  assert.equal(segunda.body, primeira.body);
  assert.equal(segunda.headers.etag, primeira.headers.etag);
  assert.equal(c.calculos(), 1);
});

test('If-None-Match com a versão atual: 304 sem corpo, com ETag e Server-Timing', async (t) => {
  const c = await cenario(t);
  const etag = String((await c.get(ROTA)).headers.etag);
  const igual = await c.get(ROTA, { 'If-None-Match': etag });
  assert.equal(igual.status, 304);
  assert.equal(igual.body, '');
  assert.equal(igual.headers.etag, etag);
  assert.match(String(igual.headers['server-timing']), /^app;dur=/);
  const comSufixo = await c.get(ROTA, { 'If-None-Match': etag.replace(/"$/, '-zstd"') });
  assert.equal(comSufixo.status, 304, 'sufixo que o proxy acrescenta ao comprimir');
  const outra = await c.get(ROTA, { 'If-None-Match': '"versao-antiga"' });
  assert.equal(outra.status, 200);
  assert.equal(c.calculos(), 1);
});

test('dado novo no CACHE_DIR: recalcula; conteúdo igual mantém a ETag', async (t) => {
  const c = await cenario(t);
  const etag = String((await c.get(ROTA)).headers.etag);
  dadosMudaram();
  const depois = await c.get(ROTA, { 'If-None-Match': etag });
  assert.equal(c.calculos(), 2);
  // Mesmo dado ⇒ mesma ETag ⇒ 304: a ETag é do conteúdo, não da geração.
  assert.equal(depois.status, 304);
});

test('escrita pelo app invalida; o lote da telemetria não', async (t) => {
  const c = await cenario(t);
  await c.get(ROTA);
  const telemetria = await req(c.server.port, '/api/telemetry', {
    method: 'POST',
    headers: { cookie: c.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      device: 'iphone', client: {}, cache: {}, paint: {},
      reach: { outages: 0, outageMs: 0, maxOutageMs: 0 },
    }),
  });
  assert.equal(telemetria.status, 200);
  await c.get(ROTA);
  assert.equal(c.calculos(), 1, 'telemetria não é dado');
  // force-sync só grava o trigger.json, que a impressão ignora: quem invalida
  // aqui é a escrita pelo app.
  const escrita = await req(c.server.port, '/api/force-sync', { method: 'POST', headers: { cookie: c.cookie } });
  assert.equal(escrita.status, 200);
  await c.get(ROTA);
  assert.equal(c.calculos(), 2);
});

test('histórico de notificações: avisar e marcar como lido não invalidam', async (t) => {
  const c = await cenario(t);
  await c.get(ROTA);
  const json = { cookie: c.cookie, 'Content-Type': 'application/json' };
  const aviso = await req(c.server.port, '/api/notificacoes/ui', {
    method: 'POST', headers: json, body: JSON.stringify({ events: [{ tone: 'ok', text: 'Salvo' }] }),
  });
  assert.equal(aviso.status, 200);
  await c.get(ROTA);
  assert.equal(c.calculos(), 1, 'aviso da interface não é dado de tela');
  const lido = await req(c.server.port, '/api/notificacoes/ler', {
    method: 'POST', headers: json, body: JSON.stringify({ all: true }),
  });
  assert.equal(lido.status, 200);
  await c.get(ROTA);
  assert.equal(c.calculos(), 1, 'estado de leitura do sino não é dado de tela');
});

test('month-range: resposta guardada com ETag/304, invalidação e máximas por página preservadas', async (t) => {
  const monthsAhead = n => {
    let month = todayMonth();
    for (let step = 0; step < n; step++) month = nextMonth(month);
    return month;
  };
  const original = actual.fetchMonthRangeBounds;
  let calculos = 0;
  actual.fetchMonthRangeBounds = () => {
    calculos++;
    return { earliest: '2024-03', latest: monthsAhead(2), budgeted: monthsAhead(5) };
  };
  t.after(() => { actual.fetchMonthRangeBounds = original; });
  const c = await cenario(t);
  const primeira = await c.get('/api/month-range');
  assert.equal(primeira.status, 200);
  assert.match(String(primeira.headers.etag), /^"[\w-]{16}"$/);
  assert.equal(primeira.headers['cache-control'], 'no-store');
  const payload = JSON.parse(primeira.body);
  assert.equal(payload.min, '2024-03');
  assert.equal(payload.max, todayMonth());
  assert.deepEqual(payload.maxByPage, {
    transacoes: monthsAhead(2),
    dashboard: monthsAhead(5),
    plano: monthsAhead(5),
  });
  assert.equal(calculos, 1);

  const etag = String(primeira.headers.etag);
  const segunda = await c.get('/api/month-range?month=2025-01', { 'If-None-Match': etag });
  assert.equal(segunda.status, 304);
  assert.equal(segunda.body, '');
  assert.equal(segunda.headers.etag, etag);
  assert.equal(calculos, 1, 'revalidação não refaz o cálculo');

  dadosMudaram();
  const terceira = await c.get('/api/month-range', { 'If-None-Match': etag });
  assert.equal(terceira.status, 304, 'mesmo conteúdo ⇒ mesma ETag');
  assert.equal(calculos, 2, 'invalidação das rotas de dados recalcula');
  const body = JSON.parse(terceira.body || primeira.body);
  assert.deepEqual(body.maxByPage, payload.maxByPage);
});

test('rota sem cache segue sem ETag', async (t) => {
  const c = await cenario(t);
  const semCache = await c.get('/api/notificacoes');
  assert.notEqual(semCache.status, 304);
  assert.equal(semCache.headers.etag, undefined);
});

test('mercado: resposta guardada com ETag/304 sem reler o arquivo na revalidação', async (t) => {
  const { indicadoresStore } = require('../actual/indicadores-store.js');
  const originalRead = indicadoresStore.read;
  let reads = 0;
  indicadoresStore.read = () => { reads++; return originalRead(); };
  t.after(() => { indicadoresStore.read = originalRead; });
  const c = await cenario(t);
  const primeira = await c.get('/api/mercado');
  assert.equal(primeira.status, 200);
  assert.match(String(primeira.headers.etag), /^"[\w-]{16}"$/);
  assert.equal(primeira.headers['cache-control'], 'no-store');
  assert.equal(reads, 1);

  const etag = String(primeira.headers.etag);
  const segunda = await c.get('/api/mercado', { 'If-None-Match': etag });
  assert.equal(segunda.status, 304);
  assert.equal(segunda.body, '');
  assert.equal(segunda.headers.etag, etag);
  assert.equal(reads, 1, 'revalidação com a mesma ETag não relê o arquivo');

  // Outro arquivo do CACHE_DIR invalida a resposta guardada, mas o payload de
  // indicadores é reutilizado até o próprio arquivo (ou o dia) mudar.
  dadosMudaram();
  const terceira = await c.get('/api/mercado', { 'If-None-Match': etag });
  assert.equal(terceira.status, 304, 'mesmo conteúdo ⇒ mesma ETag ⇒ 304');
  assert.equal(reads, 1);
});

test('mercado: os indicadores mudaram, o payload é recalculado', async (t) => {
  const { indicadoresStore } = require('../actual/indicadores-store.js');
  const before = indicadoresStore.read();
  t.after(() => { indicadoresStore.write(before); });
  const c = await cenario(t);
  const primeira = await c.get('/api/mercado');
  const serie = {
    value: 13.75, prevValue: 14, refDate: '2026-10-07', prevRefDate: '2026-09-17',
    since: '2026-09-17', history: [], available: true,
  };
  indicadoresStore.write({ ...before, updatedAt: new Date().toISOString(), series: { ...before.series, selic: serie } });
  const segunda = await c.get('/api/mercado');
  assert.notEqual(segunda.headers.etag, primeira.headers.etag);
  assert.equal(JSON.parse(segunda.body).series.selic.value, 13.75);
});

test('fim do tick recalcula as rotas guardadas; o pedido seguinte já encontra pronta', async (t) => {
  // As outras rotas guardadas também são recalculadas; sem o Actual no teste,
  // o contexto do orçamento falha na hora em vez de esperar a conexão.
  const contexto = actual.loadBudgetContext;
  t.after(() => { actual.loadBudgetContext = contexto; });
  actual.loadBudgetContext = async () => { throw new Error('sem Actual no teste'); };
  const c = await cenario(t);
  await c.get(ROTA);
  assert.equal(c.calculos(), 1);
  await require('../daemon/http.js').dataChanged();
  assert.equal(c.calculos(), 2, 'recalculada no fim do tick');
  await c.get(ROTA);
  assert.equal(c.calculos(), 2, 'pedido depois do tick é acerto');
});

/**
 * Meses que o recálculo do fim do tick pediu a Transações (página com mês
 * futuro) e a Contas (sem), com o último lançamento do orçamento em `ultimo`.
 * @param {import('node:test').TestContext} t @param {string} ultimo YYYY-MM
 */
async function mesesRecalculados(t, ultimo) {
  const originais = {
    loadBudgetContext: actual.loadBudgetContext,
    fetchMonthTransactions: actual.fetchMonthTransactions,
    fetchAccountsReport: actual.fetchAccountsReport,
    fetchEarliestTxnMonth: actual.fetchEarliestTxnMonth,
    fetchLatestTxnMonth: actual.fetchLatestTxnMonth,
    readLatestBudgetMonth: actual.readLatestBudgetMonth,
  };
  t.after(() => { Object.assign(actual, originais); });
  /** @type {Set<string>} */
  const transacoes = new Set();
  /** @type {Set<string>} */
  const contas = new Set();
  // Os montadores param no primeiro acesso ao orçamento: o que se mede é o mês
  // pedido, e seguir adiante esperaria a conexão com o Actual.
  const semActual = () => { throw new Error('sem Actual no teste'); };
  actual.loadBudgetContext = async () => semActual();
  actual.fetchMonthTransactions = (month) => { transacoes.add(month); return semActual(); };
  actual.fetchAccountsReport = (month) => { contas.add(month); return semActual(); };
  actual.fetchEarliestTxnMonth = () => '2020-01';
  actual.fetchLatestTxnMonth = () => ultimo;
  actual.readLatestBudgetMonth = () => null;
  await cenario(t);
  await require('../daemon/http.js').dataChanged();
  return { transacoes: [...transacoes].sort(), contas: [...contas].sort() };
}

test('fim do tick recalcula também o mês seguinte da página que navega até ele', async (t) => {
  const atual = todayMonth();
  const meses = await mesesRecalculados(t, nextMonth(atual));
  assert.deepEqual(meses.transacoes, [prevMonth(atual), atual, nextMonth(atual)]);
  assert.deepEqual(meses.contas, [prevMonth(atual), atual], 'Contas não tem mês futuro');
});

test('fim do tick não recalcula o mês seguinte além do teto da página', async (t) => {
  const atual = todayMonth();
  const meses = await mesesRecalculados(t, atual);
  assert.deepEqual(meses.transacoes, [prevMonth(atual), atual]);
});

test('dashboard com agenda incompleta não fica guardado; o completo sim', async (t) => {
  // O servidor de teste não tem SQLite: o montador do dashboard é trocado por
  // um que falha na agenda e depois se recupera, com o http.js carregado de novo.
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  let incompleta = true;
  let calculos = 0;
  const montar = async () => { calculos++; return { agendaIncomplete: incompleta, n: calculos }; };
  require.cache[pagedataPath].exports = { ...real, _buildDashboardData: montar };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = async () => JSON.parse((await req(server.port, '/api/dashboard', { headers: { cookie } })).body);

  assert.equal((await get()).agendaIncomplete, true);
  incompleta = false;
  assert.equal((await get()).agendaIncomplete, false, 'o retry recalcula em vez de reaproveitar o aviso');
  const antes = calculos;
  await get();
  assert.equal(calculos, antes, 'o payload completo continua guardado');
});

test('saldo previsto: falha ao ler o orçado não fica guardada; a consulta seguinte o mostra', async t => {
  const originais = {
    fetchMonthlyProjection: actual.fetchMonthlyProjection,
    fetchMonthKnownEvents: actual.fetchMonthKnownEvents,
    fetchContributionCategoryIds: actual.fetchContributionCategoryIds,
    loadBudgetContext: actual.loadBudgetContext,
    fetchForecastBalance: actual.fetchForecastBalance,
  };
  t.after(() => { Object.assign(actual, originais); });
  const month = nextMonth(todayMonth());
  let falha = true;
  actual.fetchMonthlyProjection = () => ({ month, forecast: { income: 0, expense: 0, net: 0 } });
  actual.fetchMonthKnownEvents = () => [];
  actual.fetchContributionCategoryIds = () => new Set();
  actual.loadBudgetContext = async () => /** @type {any} */ ({ mode: 'envelope', snapshots: new Map([
    [month, { mode: 'envelope', month, available: !falha,
      ...(falha ? { unavailableReason: 'snapshot_api_error' } : {}) }],
  ]) });
  actual.fetchForecastBalance = ({ snapshot }) => ({ available: snapshot.available });
  const c = await cenario(t);
  const get = async () => JSON.parse((await c.get(`/api/dashboard?month=${month}`)).body);

  assert.deepEqual((await get()).forecastBalance, { available: false });
  falha = false;
  assert.deepEqual((await get()).forecastBalance, { available: true });
});

test('rota de dados não guarda resposta marcada como parcial (`incomplete`)', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  let parcial = true;
  let calculos = 0;
  const montar = async () => { calculos++; return { ...(parcial ? { incomplete: true } : {}), n: calculos }; };
  require.cache[pagedataPath].exports = { ...real, _buildMesData: montar };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = async () => JSON.parse((await req(server.port, '/api/mes?month=2026-10', { headers: { cookie } })).body);

  assert.equal((await get()).incomplete, true);
  parcial = false;
  assert.equal((await get()).incomplete, undefined, 'o retry recalcula em vez de reaproveitar a falha');
  const antes = calculos;
  await get();
  assert.equal(calculos, antes, 'a resposta completa continua guardada');
});

test('Transações distingue o recorte recente do mês inteiro na chave do cache', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  let calculos = 0;
  const montar = async (month, recent) => ({ month, recent: recent === true, n: ++calculos });
  require.cache[pagedataPath].exports = { ...real, _buildTransacoesData: montar };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = async rota => JSON.parse((await req(server.port, rota, { headers: { cookie } })).body);

  const recente = await get('/api/transacoes?month=2026-06&recent=1');
  assert.equal(recente.recent, true);
  const completo = await get('/api/transacoes?month=2026-06');
  assert.equal(completo.recent, false);
  assert.equal(recente.n, 1);
  assert.equal(completo.n, 2, 'o mês inteiro não reaproveita a resposta do recorte');
  await get('/api/transacoes?month=2026-06&recent=1');
  assert.equal(calculos, 2, 'o recorte também fica guardado');
});

test('Segurança com bloco incompleto não fica guardada; o completo sim', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  let parcial = true;
  let calculos = 0;
  const montar = async () => {
    calculos++;
    return { ...(parcial ? { incomplete: true, incompleteBlocks: ['reserve'] } : {}), reserve: null, n: calculos };
  };
  require.cache[pagedataPath].exports = { ...real, _buildHorizonteData: montar };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = async () => JSON.parse((await req(server.port, '/api/horizonte', { headers: { cookie } })).body);

  assert.equal((await get()).incomplete, true);
  parcial = false;
  assert.equal((await get()).incomplete, undefined, 'o retry recalcula em vez de reaproveitar a falha');
  const antes = calculos;
  await get();
  assert.equal(calculos, antes, 'a resposta completa continua guardada');
});

test('recorte de Segurança com bloco incompleto não fica guardado; o completo sim', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  let parcial = true;
  let calculos = 0;
  const montar = async () => {
    calculos++;
    return { ...(parcial ? { incomplete: true, incompleteBlocks: ['reserve'] } : {}), reserve: null, n: calculos };
  };
  require.cache[pagedataPath].exports = { ...real, _buildSegurancaData: montar };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = async () => JSON.parse((await req(server.port, '/api/seguranca', { headers: { cookie } })).body);

  assert.equal((await get()).incomplete, true);
  parcial = false;
  assert.equal((await get()).incomplete, undefined, 'o retry recalcula em vez de reaproveitar a falha');
  const antes = calculos;
  await get();
  assert.equal(calculos, antes, 'a resposta completa fica guardada');
});

test('recorte de Segurança do Horizonte devolve o mesmo recorte e não cruza cache nem ETag', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  const calls = { horizonte: 0, seguranca: 0 };
  const montarHorizonte = async () => {
    calls.horizonte++;
    return { big4: { marker: 'horizonte-completo' }, reserve: null, oneMonthAhead: null };
  };
  const montarSeguranca = async () => {
    calls.seguranca++;
    return { reserve: { marker: 'seguranca' }, oneMonthAhead: null };
  };
  require.cache[pagedataPath].exports = {
    ...real,
    _buildHorizonteData: montarHorizonte,
    _buildSegurancaData: montarSeguranca,
  };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  /** @param {string} rota @param {Record<string, string>} [headers] */
  const get = (rota, headers = {}) => req(server.port, rota, { headers: { cookie, ...headers } });

  const completa = await get('/api/horizonte');
  assert.equal(completa.status, 200);
  assert.match(completa.body, /"marker":"horizonte-completo"/);
  assert.equal(calls.horizonte, 1);
  assert.equal(calls.seguranca, 0);

  const alias = await get('/api/horizonte?recorte=seguranca');
  assert.equal(alias.status, 200);
  const seguranca = await get('/api/seguranca');
  assert.equal(seguranca.status, 200);
  assert.deepEqual(JSON.parse(alias.body), JSON.parse(seguranca.body),
    'o alias devolve o mesmo recorte de /api/seguranca');
  assert.match(alias.body, /"marker":"seguranca"/);
  assert.doesNotMatch(alias.body, /horizonte-completo/);
  assert.equal(calls.horizonte, 1, 'o alias não usa o builder completo');
  assert.equal(calls.seguranca, 2, '/api/seguranca tem entrada própria de cache');

  const etagCompleta = String(completa.headers.etag);
  const etagAlias = String(alias.headers.etag);
  assert.notEqual(etagAlias, etagCompleta, 'recorte e Horizonte completo têm ETags distintos');
  const aliasComEtagCompleta = await get('/api/horizonte?recorte=seguranca', { 'If-None-Match': etagCompleta });
  assert.equal(aliasComEtagCompleta.status, 200, 'ETag do Horizonte completo não vale para o recorte');
  const completaComEtagAlias = await get('/api/horizonte', { 'If-None-Match': etagAlias });
  assert.equal(completaComEtagAlias.status, 200, 'ETag do recorte não vale para o Horizonte completo');
  const aliasIgual = await get('/api/horizonte?recorte=seguranca', { 'If-None-Match': etagAlias });
  assert.equal(aliasIgual.status, 304);
  assert.equal(aliasIgual.body, '');
  assert.equal(calls.seguranca, 2, 'o alias guarda a própria resposta');
  const completaDepois = await get('/api/horizonte');
  assert.equal(completaDepois.status, 200);
  assert.equal(completaDepois.body, completa.body);
  assert.equal(calls.horizonte, 1, 'o Horizonte completo continua servido do próprio cache');
});

test('relatórios com bloco indisponível não fica guardado; o completo sim', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  let parcial = true;
  let calculos = 0;
  const montar = async () => {
    calculos++;
    return { ...(parcial ? { unavailableBlocks: ['transferencias'] } : {}), n: calculos };
  };
  require.cache[pagedataPath].exports = { ...real, _buildHistoricoData: montar };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = async () => JSON.parse((await req(server.port, '/api/relatorios/historico?month=2026-10', { headers: { cookie } })).body);

  assert.deepEqual((await get()).unavailableBlocks, ['transferencias']);
  parcial = false;
  assert.equal((await get()).unavailableBlocks, undefined,
    'o retry recalcula em vez de reaproveitar a resposta parcial');
  const antes = calculos;
  await get();
  assert.equal(calculos, antes, 'a resposta completa continua guardada');
});

test('histórico do mês em andamento e do anterior divide a mesma entrada de cache', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  let calculos = 0;
  const montar = async () => ({ n: ++calculos });
  require.cache[pagedataPath].exports = { ...real, _buildHistoricoData: montar };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = month => req(server.port, `/api/relatorios/historico?month=${month}`, { headers: { cookie } })
    .then(r => JSON.parse(r.body));

  const atual = todayMonth();
  const anterior = prevMonth(atual);
  const a = await get(atual);
  const b = await get(anterior);
  assert.equal(calculos, 1, 'as duas chaves caem no último mês fechado');
  assert.deepEqual(a, b);
});

test('recorte da Evolução tem cache próprio e é recalculado quando os dados mudam', async t => {
  const pagedataPath = require.resolve('../daemon/pagedata.js');
  const httpPath = require.resolve('../daemon/http.js');
  /** @type {Array<[string, NodeModule|undefined]>} */
  const salvos = [[pagedataPath, require.cache[pagedataPath]], [httpPath, require.cache[httpPath]]];
  const real = require(pagedataPath);
  const calls = { horizonte: 0, evolucao: 0 };
  require.cache[pagedataPath].exports = {
    ...real,
    _buildHorizonteData: async () => { calls.horizonte++; return { big4: null, reserve: 'completo' }; },
    _buildEvolucaoData: async () => { calls.evolucao++; return { big4: { marker: 'evolucao' } }; },
  };
  delete require.cache[httpPath];
  t.after(() => {
    for (const [p, mod] of salvos) { if (mod) require.cache[p] = mod; else delete require.cache[p]; }
  });
  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const get = () => req(server.port, '/api/horizonte?recorte=evolucao', { headers: { cookie } });

  const first = await get();
  assert.deepEqual(JSON.parse(first.body), { ok: true, big4: { marker: 'evolucao' } });
  await get();
  assert.deepEqual(calls, { horizonte: 0, evolucao: 1 });
  await require(httpPath).dataChanged();
  assert.equal(calls.evolucao, 2, 'o recálculo do fim do tick cobre o recorte');
  await get();
  assert.equal(calls.evolucao, 2);
});
