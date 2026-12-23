'use strict';
require('./_setup');

const test = require('node:test');
const assert = require('node:assert/strict');

const client = require('../integrations/bcb/client.js');
const { SERIES } = require('../integrations/bcb/series.js');
const { indicadoresStore, emptyDocument } = require('../actual/indicadores-store.js');
const { buildAlertFingerprint, alertTypesChanged } = require('../lib/state.js');
const { doIndicadores } = require('../orchestration/pipeline.js');

/** @param {number} days @returns {string} YYYY-MM-DD */
function daysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

/** 24 leituras mensais (o INPC precisa de 12 para o acumulado). */
function monthly(value) {
  return Array.from({ length: 24 }, (_, i) => ({ refDate: daysAgo(30 * (24 - i)), value }));
}

/** A Selic trocou há 2 dias e repete a leitura desde então. */
const SELIC_RAW = [
  { refDate: daysAgo(40), value: 14 },
  { refDate: daysAgo(2), value: 13.75 },
  { refDate: daysAgo(1), value: 13.75 },
];

/** Tira a busca do cooldown de 1h, como a passagem entre janelas faz. */
function expireCooldown() {
  const doc = indicadoresStore.read();
  indicadoresStore.write({ ...doc, lastAttemptAt: new Date(Date.now() - 2 * 3600e3).toISOString() });
}

// Regressão: o SGS falha uma série quase todo dia, e a
// busca seguinte a uma parcial era tratada como "primeira execução" — lista
// vazia, fingerprint zerado, e o MESMO evento da Selic reenviado no tick depois.
test('doIndicadores: busca parcial intercalada não reenvia o mesmo evento da Selic', async t => {
  const { fetchSgsSeries, fetchPtaxPeriod, fetchPtaxCurrencyPeriod } = client;
  t.after(() => Object.assign(client, { fetchSgsSeries, fetchPtaxPeriod, fetchPtaxCurrencyPeriod }));
  const coingecko = require('../integrations/coingecko/client.js');
  const { fetchPrices, fetchDailyHistory } = coingecko;
  t.after(() => Object.assign(coingecko, { fetchPrices, fetchDailyHistory }));
  coingecko.fetchPrices = async ids => Object.fromEntries(
    ids.map(id => [id, { value: 100, change24h: 1, readAt: new Date().toISOString() }]));
  coingecko.fetchDailyHistory = async () => [{ refDate: daysAgo(40), value: 90 }];
  client.fetchPtaxCurrencyPeriod = async () => [{ refDate: daysAgo(2), value: 0.00087 }, { refDate: daysAgo(1), value: 0.00088 }];
  let failTr = false;
  client.fetchPtaxPeriod = async () => [{ refDate: daysAgo(2), value: 5.2 }, { refDate: daysAgo(1), value: 5.21 }];
  client.fetchSgsSeries = async code => {
    if (code === SERIES.selic.code) return SELIC_RAW;
    if (code === SERIES.tr.code && failTr) throw new Error('BCB respondeu 502');
    return monthly(0.3);
  };

  let fp = null;
  let sends = 0;
  for (const partial of [false, true, false, true, false, true]) {
    failTr = partial;
    /** @type {any} */ const ctx = {};
    await doIndicadores(ctx);
    assert.equal(indicadoresStore.read().lastAttemptState, partial ? 'partial' : 'success');
    const next = buildAlertFingerprint(ctx);
    if (alertTypesChanged(fp, next).includes('mercado')) sends++;
    fp = next;
    expireCooldown();
  }
  assert.deepEqual(fp.macroAlerts, ['selic:13.75']);
  assert.equal(sends, 1);
});

/**
 * Fontes falsas para a fase inteira. `calls()` conta as idas à rede.
 * @param {import('node:test').TestContext} t
 */
function stubSources(t) {
  const coingecko = require('../integrations/coingecko/client.js');
  const original = {
    client: { fetchSgsSeries: client.fetchSgsSeries, fetchPtaxPeriod: client.fetchPtaxPeriod, fetchPtaxCurrencyPeriod: client.fetchPtaxCurrencyPeriod },
    coingecko: { fetchPrices: coingecko.fetchPrices, fetchDailyHistory: coingecko.fetchDailyHistory },
  };
  t.after(() => { Object.assign(client, original.client); Object.assign(coingecko, original.coingecko); });
  let calls = 0;
  const ptax = [{ refDate: daysAgo(2), value: 5.2 }, { refDate: daysAgo(1), value: 5.21 }];
  // O euro é série diária: devolver a mesma base mensal das demais faria a
  // leitura nascer vencida (correto pelo `staleAfter`, mas não é o cenário do
  // teste, que quer a série nova disponível depois da busca).
  client.fetchSgsSeries = async code => {
    calls++;
    if (code === SERIES.selic.code) return SELIC_RAW;
    if (code === SERIES.euro.code) return ptax;
    return monthly(0.3);
  };
  client.fetchPtaxPeriod = async () => { calls++; return ptax; };
  client.fetchPtaxCurrencyPeriod = async () => { calls++; return ptax; };
  coingecko.fetchPrices = async ids => {
    calls++;
    return Object.fromEntries(ids.map(id => [id, { value: 100, change24h: 1, readAt: new Date().toISOString() }]));
  };
  coingecko.fetchDailyHistory = async () => { calls++; return [{ refDate: daysAgo(40), value: 90 }]; };
  return { calls: () => calls, reset: () => { calls = 0; } };
}

/** Série como `_afterFailure` grava quando a primeira busca falha. */
const NEVER_READ = { value: null, refDate: null, prevValue: null, prevRefDate: null, history: [], available: false };

// Regressão de 13/10/2026: o deploy que acrescentou séries ao catálogo subiu
// minutos depois de uma busca, e a espera de 1h pulou a fase — as séries novas
// ficaram vazias até a janela completa seguinte.
test('doIndicadores: tentativa recente com série do catálogo ausente busca mesmo assim', async t => {
  const sources = stubSources(t);
  indicadoresStore.write(emptyDocument());
  await doIndicadores({});
  const doc = indicadoresStore.read();
  const { euro: _euro, btc: _btc, ...older } = doc.series;
  indicadoresStore.write({ ...doc, series: older });
  sources.reset();

  await doIndicadores({});

  const after = indicadoresStore.read();
  assert.ok(sources.calls() > 0, 'a espera de 1h pulou a fase com o catálogo incompleto');
  assert.equal(after.series.euro.available, true);
  assert.equal(after.series.btc.value, 100);
});

test('doIndicadores: tentativa recente com o catálogo completo não vai à rede', async t => {
  const sources = stubSources(t);
  indicadoresStore.write(emptyDocument());
  await doIndicadores({});
  sources.reset();

  await doIndicadores({});

  assert.equal(sources.calls(), 0);
});

// A espera existe contra retry: série que falhou na primeira busca está no
// documento, sem valor, e não pode virar uma busca a cada tick.
test('doIndicadores: série presente sem valor respeita a espera de 1h', async t => {
  const sources = stubSources(t);
  indicadoresStore.write(emptyDocument());
  await doIndicadores({});
  const doc = indicadoresStore.read();
  indicadoresStore.write({ ...doc, series: { ...doc.series, euro: NEVER_READ } });
  sources.reset();

  await doIndicadores({});

  assert.equal(sources.calls(), 0);
  assert.equal(indicadoresStore.read().series.euro.value, null);
});
