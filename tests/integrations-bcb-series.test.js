'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('SERIES cobre os indicadores mensais e acumulados com código/rotulo/fonte', () => {
  const { SERIES, SERIES_KEYS } = require('../integrations/bcb/series.js');
  assert.deepEqual(SERIES_KEYS, ['dolar', 'euro', 'guarani', 'pesoArgentino', 'selic', 'cdi', 'juros', 'rotativo', 'poupanca', 'ipca', 'ipca12', 'inpc', 'inpc12', 'tr',
    'btc', 'eth', 'xmr', 'xrp']);
  assert.equal(SERIES.rotativo.code, 25477);
  assert.equal(SERIES.rotativo.unit, 'a.m.', 'a série é a taxa mensal declarada; o card compõe ao ano');
  assert.equal(SERIES.selic.code, 432);
  assert.equal(SERIES.cdi.code, 4389);
  assert.equal(SERIES.tr.code, 226);
  assert.equal(SERIES.ipca.code, 433);
  assert.equal(SERIES.inpc.code, 188);
  assert.equal(SERIES.inpc12.tipo, 'inpc12');
  assert.equal(SERIES.dolar.tipo, 'ptax');
  assert.equal(SERIES.dolar.money, true);
  for (const k of SERIES_KEYS) {
    assert.ok(SERIES[k].label && SERIES[k].short && SERIES[k].fonte, k);
    assert.ok(typeof SERIES[k].unit === 'string', k);
    assert.ok(typeof SERIES[k].money === 'boolean', k);
    assert.ok(['sgs', 'ptax', 'ptaxMoeda', 'inpc12', 'cripto'].includes(SERIES[k].tipo), k);
  }
});

test('câmbio: euro no SGS; guarani e peso pela PTAX_Site do BCB, cotados por mil unidades', () => {
  const { SERIES, catalog } = require('../integrations/bcb/series.js');
  assert.equal(SERIES.euro.code, 21619);
  assert.deepEqual([SERIES.guarani.code, SERIES.guarani.moeda], [450, 'PYG']);
  assert.deepEqual([SERIES.pesoArgentino.code, SERIES.pesoArgentino.moeda], [706, 'ARS']);
  const byKey = Object.fromEntries(catalog().map(c => [c.key, c]));
  assert.deepEqual([byKey.guarani.lote, byKey.guarani.unit, byKey.guarani.inverso], [1000, 'por mil guaranis', 'guaranis por real']);
  assert.deepEqual([byKey.pesoArgentino.lote, byKey.pesoArgentino.inverso], [1000, 'pesos por real']);
  assert.equal('lote' in byKey.euro, false, 'euro e dólar são cotados por unidade');
  assert.equal(byKey.guarani.cadencia, 'diaria');
});

test('catalog é a fonte de apresentação do frontend e do e-mail', () => {
  const { catalog, SERIES_KEYS } = require('../integrations/bcb/series.js');
  const list = catalog();
  assert.deepEqual(list.map(c => c.key), SERIES_KEYS);
  for (const item of list) {
    assert.ok(item.label && item.short && typeof item.unit === 'string');
    assert.equal(typeof item.money, 'boolean');
  }
  assert.equal(list.find(c => c.key === 'dolar').money, true);
});

test('mapDebtIndexer só mapeia indexador conhecido', () => {
  const { mapDebtIndexer } = require('../integrations/bcb/series.js');
  assert.equal(mapDebtIndexer('TR'), 'tr');
  assert.equal(mapDebtIndexer('tr'), 'tr');
  assert.equal(mapDebtIndexer('INPC'), 'inpc');
  assert.equal(mapDebtIndexer('IGP-M'), null);
  assert.equal(mapDebtIndexer(null), null);
});

test('criptomoedas: identificador da CoinGecko, fonte declarada e cadência contínua', () => {
  const { SERIES, CRYPTO_KEYS, catalog } = require('../integrations/bcb/series.js');
  assert.deepEqual(CRYPTO_KEYS, ['btc', 'eth', 'xmr', 'xrp']);
  assert.deepEqual(CRYPTO_KEYS.map(key => SERIES[key].id), ['bitcoin', 'ethereum', 'monero', 'ripple']);
  for (const item of catalog().filter(c => CRYPTO_KEYS.includes(c.key))) {
    assert.deepEqual([item.fonte, item.cadencia, item.money], ['CoinGecko', 'continua', true], item.key);
  }
});
