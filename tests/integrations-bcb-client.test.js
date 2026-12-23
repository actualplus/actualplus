'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FIX = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'bcb', name), 'utf8'));

test('parseSgs converte dd/mm/yyyy e string decimal em numero', () => {
  const { _parseSgs } = require('../integrations/bcb/client.js');
  const points = _parseSgs(FIX('sgs-432.json'));
  assert.deepEqual(points.at(-1), { refDate: '2026-11-04', value: 13.75 });
  assert.deepEqual(points[0], { refDate: '2026-11-03', value: 13.75 });
});

test('parsePtaxPeriodo lê cada boletim com sua data', () => {
  const { _parsePtaxPeriodo } = require('../integrations/bcb/client.js');
  const points = _parsePtaxPeriodo(FIX('ptax-periodo.json'));
  assert.deepEqual(points[0], { refDate: '2026-09-01', value: 5.157 });
  assert.ok(points.length >= 2);
});

// Linhas reais do CSV por período do site de cotações do BCB (fechamentos de
// 08 e 09/10/2026): data ddmmaaaa, código, tipo, símbolo, compra, venda, paridades.
const PYG_CSV = '08102026;450;A;PYG;0,0008684;0,0008732;5739,4000;5770,7900\n'
  + '09102026;450;A;PYG;0,0008752;0,000879;5675,8700;5700,2400\n';

test('parsePtaxCsv lê a cotação de venda de cada fechamento', () => {
  const { _parsePtaxCsv } = require('../integrations/bcb/client.js');
  assert.deepEqual(_parsePtaxCsv(PYG_CSV, 'PYG'), [
    { refDate: '2026-10-08', value: 0.0008732 },
    { refDate: '2026-10-09', value: 0.000879 },
  ]);
  assert.deepEqual(_parsePtaxCsv(PYG_CSV.replace(/\n/g, '\r\n'), 'PYG').length, 2, 'fim de linha do Windows');
});

test('parsePtaxCsv lança em vez de devolver série vazia ou a moeda errada', () => {
  const { _parsePtaxCsv } = require('../integrations/bcb/client.js');
  // Sem dado, o site responde uma página HTML com status 200.
  assert.throws(() => _parsePtaxCsv('\n\n<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">\n<html>', 'ARS'), TypeError);
  assert.throws(() => _parsePtaxCsv('', 'PYG'), /sem cotação de PYG/);
  // Identificador errado no formulário devolve outra moeda, com o mesmo formato.
  assert.throws(() => _parsePtaxCsv(PYG_CSV, 'ARS'), /linha inesperada para ARS/);
  assert.throws(() => _parsePtaxCsv('09102026;450;A;PYG;0,0008752;abc;1;1', 'PYG'), /valor inválido/);
  assert.throws(() => _parsePtaxCsv(/** @type {any} */ ({ value: [] }), 'PYG'), TypeError);
});

test('fetchPtaxCurrencyPeriod pede o período no formato do formulário', async () => {
  const utils = require('../lib/utils.js');
  const original = utils.request;
  /** @type {string[]} */ const urls = [];
  utils.request = async url => { urls.push(String(url)); return { status: 200, body: PYG_CSV }; };
  try {
    delete require.cache[require.resolve('../integrations/bcb/client.js')];
    const { fetchPtaxCurrencyPeriod } = require('../integrations/bcb/client.js');
    const points = await fetchPtaxCurrencyPeriod({ code: 99, moeda: 'PYG' }, '2026-10-08', '2026-10-09');
    assert.equal(points.length, 2);
    const url = new URL(urls[0]);
    assert.equal(url.hostname, 'ptax.bcb.gov.br');
    assert.deepEqual([url.searchParams.get('ChkMoeda'), url.searchParams.get('DATAINI'), url.searchParams.get('DATAFIM')],
      ['99', '08/10/2026', '09/10/2026']);
  } finally {
    utils.request = original;
    delete require.cache[require.resolve('../integrations/bcb/client.js')];
  }
});
