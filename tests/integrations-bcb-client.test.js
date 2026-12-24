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

// Respostas gravadas do serviço PTAX_Site e da PTAX do dólar (08 e 09/10/2026).
const PYG = () => FIX('ptax-moeda-pyg.json');
const USD = () => FIX('ptax-dolar-moedas.json');

/** Cliente carregado com a rede trocada pelas respostas gravadas. */
async function withBcb({ moeda = PYG(), dolar = USD() }, fn) {
  const utils = require('../lib/utils.js');
  const original = utils.request;
  /** @type {string[]} */ const urls = [];
  utils.request = async url => {
    urls.push(String(url));
    return { status: 200, body: String(url).includes('CotacaoDolarPeriodo') ? dolar : moeda };
  };
  try {
    delete require.cache[require.resolve('../integrations/bcb/client.js')];
    return await fn(require('../integrations/bcb/client.js'), urls);
  } finally {
    utils.request = original;
    delete require.cache[require.resolve('../integrations/bcb/client.js')];
  }
}

const fetchPyg = client => client.fetchPtaxCurrencyPeriod({ code: 450, moeda: 'PYG' }, '2026-10-08', '2026-10-09');

test('moeda por paridade reproduz os fechamentos de venda antigos (erro relativo < 1e-4)', async () => {
  await withBcb({}, async client => {
    const points = await fetchPyg(client);
    assert.deepEqual(points.map(p => p.refDate), ['2026-10-08', '2026-10-09']);
    // Cotações de venda publicadas pelo formulário antigo do BCB.
    [0.0008732, 0.000879].forEach((old, i) => {
      assert.ok(Math.abs(points[i].value / old - 1) < 1e-4, `${points[i].value} x ${old}`);
    });
  });
});

test('fetchPtaxCurrencyPeriod pede a moeda pelo código e o dólar do mesmo período', async () => {
  await withBcb({}, async (client, urls) => {
    await fetchPyg(client);
    const moeda = urls.find(url => url.includes('CotacaoPeridoMoeda'));
    assert.match(String(moeda), /PTAX_Site.*inicioPeriodo='10-08-2026',fimPeriodo='10-09-2026',codigoMoeda=450\)/);
    assert.ok(urls.some(url => url.includes('CotacaoDolarPeriodo') && url.includes("'10-09-2026'")));
  });
});

test('casa o dólar pela data, não pela posição', async () => {
  const dolar = USD();
  dolar.value.reverse();
  const invertido = await withBcb({ dolar }, fetchPyg);
  assert.deepEqual(invertido, await withBcb({}, fetchPyg));
});

test('lança em vez de devolver série vazia, parcial ou de outra moeda', async () => {
  const rejects = (responses, pattern) => assert.rejects(() => withBcb(responses, fetchPyg), pattern);
  await rejects({ moeda: FIX('ptax-moeda-vazia.json') }, /sem cotação de PYG/);
  await rejects({ moeda: FIX('ptax-moeda-ars.json') }, /linha inesperada para PYG/);
  await rejects({ moeda: '<html>aviso</html>' }, /resposta inesperada/);
  await rejects({ dolar: { value: [] } }, /sem PTAX do dólar em 2026-10-08/);
  await rejects({ dolar: { value: USD().value.slice(0, 1) } }, /sem PTAX do dólar em 2026-10-09/);
  for (const patch of [{ paridadeCompra: null }, { paridadeCompra: 0 }, { tipoMoeda: 'B' }, { dataCotacao: '08/10/2026' }]) {
    const moeda = PYG();
    Object.assign(moeda.value[0], patch);
    await rejects({ moeda }, /linha inesperada para PYG/);
  }
});
