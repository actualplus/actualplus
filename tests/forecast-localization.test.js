// @ts-check
'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/forecast-model');
const LiquidezModel = require('../web/liquidez-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

test('Projeção: toda chave estimatedDetail usada no modelo existe nos dois idiomas', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'liquidez-model.js'), 'utf8');
  const keys = [...new Set([...source.matchAll(/\btr\('([A-Za-z0-9_]+)'/g)].map(match => match[1]))];
  assert.ok(keys.length > 0, 'nenhuma chave estimatedDetail encontrada no modelo');
  assert.ok(keys.includes('payments'), 'a chave payments precisa continuar coberta');
  // Valores de amostra para cada interpolação usada nas chaves: a checagem é de
  // existência (inclusive plurais), não do texto.
  const values = { count: 2, amount: 'R$ 1,00', start: '2026-08-01', end: '2026-08-31', range: '2026-08-01 a 2026-08-31',
    name: 'Loja', cycle: 'ciclo', date: '2026-08-31', value: 'R$ 1,00' };
  for (const locale of ['en', 'pt-BR']) {
    const context = createLocaleContext(locale);
    for (const key of keys) {
      assert.doesNotThrow(() => context.t('forecast:cash.estimatedDetail.' + key, values),
        `${locale} não tem forecast:cash.estimatedDetail.${key}`);
    }
  }
});

test('Projeção: fatura fechada com pagamentos explica o abatimento nos dois idiomas', () => {
  const row = {
    detail: {
      state: 'closed', start: '2026-08-01', end: '2026-08-31',
      purchases: { count: 2, amount: 200000 }, credits: { count: 0, amount: 0 }, payments: 25000,
    },
    covered: 0,
    amount: -175000,
  };
  const pt = LiquidezModel.estimatedBillText(row, createLocaleContext('pt-BR')).replace(/\u00a0/g, ' ');
  assert.match(pt, /Pagamentos depois do fechamento: −R\$ 250,00/);
  assert.doesNotMatch(pt, /Missing translation|forecast:cash\.estimatedDetail/);

  const en = LiquidezModel.estimatedBillText(row, createLocaleContext('en')).replace(/\u00a0/g, ' ');
  assert.match(en, /Payments after closing: −R\$ 250\.00/);
  assert.doesNotMatch(en, /Missing translation|forecast:cash\.estimatedDetail/);
});

test('Projeção: tooltip da fatura estimada segue o idioma e os separadores', () => {
  const row = {
    detail: {
      start: '2026-08-01', end: '2026-08-31', state: 'open',
      posted: { count: 2, amount: 123456 }, future: { count: 1, amount: 5000 },
      credits: { count: 1, amount: 10000 },
      scheduled: { count: 0, amount: 0 }, largest: { name: 'Loja', amount: 100000 },
      carriedCredit: { amount: 5000 },
    },
    covered: 2500,
    amount: -123456,
  };
  const enText = LiquidezModel.estimatedBillText(row, createLocaleContext('en')).replace(/\u00a0/g, ' ');
  assert.match(enText, /Cycle from Aug 1 to Aug 31/);
  assert.match(enText, /R\$ 1,234\.56/);
  // O total e o restante usam o MESMO formatador das parcelas: em inglês o
  // separador é vírgula de milhar e ponto decimal.
  assert.match(enText, /Estimated bill: R\$ 1,259\.56/);
  assert.match(enText, /Remaining to pay: R\$ 1,234\.56/);
  assert.doesNotMatch(enText, /1\.259,56|1\.234,56/);
  assert.match(enText, /2 purchases through today/);
  assert.match(enText, /1 credit in the cycle: −R\$ 100\.00/);
  assert.match(enText, /Card balance credit: −R\$ 50\.00/);
  assert.match(enText, /Largest: Loja, R\$ 1,000\.00/);
  assert.match(enText, /Scheduled payment covers R\$ 25\.00/);
  assert.doesNotMatch(enText, /Ciclo|compras|Pagamento/);

  const ptText = LiquidezModel.estimatedBillText(row, createLocaleContext('pt-BR')).replace(/\u00a0/g, ' ');
  assert.match(ptText, /Ciclo de 01\/08 a 31\/08/);
  assert.match(ptText, /R\$ 1\.234,56/);
  assert.match(ptText, /2 compras até hoje/);
  assert.match(ptText, /1 crédito no ciclo: −R\$ 100,00/);
  assert.match(ptText, /Crédito do saldo do cartão: −R\$ 50,00/);
});

test('Projeção: meses, faixa e janela seguem o idioma sem mudar o fato', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  assert.deepEqual(en.seriesLabels([202611, 202701]), ['Nov/26', 'Jan/27']);
  assert.deepEqual(pt.seriesLabels([202611, 202701]), ['Nov/26', 'Jan/27']);
  assert.deepEqual(en.seriesLabels([202608, 202609]), ['Aug', 'Sep']);
  assert.deepEqual(pt.seriesLabels([202608, 202609]), ['Ago', 'Set']);
  assert.equal(en.rangeLabel([202607, 202612]), 'Jul/26–Dec/26');
  assert.equal(pt.rangeLabel([202607, 202612]), 'Jul/26–Dez/26');
  assert.equal(en.rangeLabel([202607, 202706]), 'Jul/26–Jun/27');
  assert.equal(pt.rangeLabel([202607, 202706]), 'Jul/26–Jun/27');
  assert.equal(en.windowPhrase(1), 'in 1 month');
  assert.equal(en.windowPhrase(6), 'in 6 months');
  assert.equal(pt.windowPhrase(1), 'em 1 mês');
  assert.equal(pt.windowPhrase(6), 'em 6 meses');
  assert.equal(en.horizonThrough({ month: 202608 }), 'Aug/26');
  assert.equal(pt.horizonThrough({ month: 202608 }), 'Ago/26');
  assert.equal(en.horizonThrough({ date: '2026-08-15' }), 'Aug 15');
  assert.equal(pt.horizonThrough({ date: '2026-08-15' }), '15/08');
  assert.equal(en.oneoffMonths([202608, 202612], [202608, 202612]), 'Aug, Dec');
  assert.equal(pt.oneoffMonths([202608, 202612], [202608, 202612]), 'Ago, Dez');
});

test('Projeção: capacidade, cenário e contexto padrão pt-BR', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  assert.equal(en.fundingReason('future_funding_not_defined', 'Aug/26'),
    'Aug/26 capacity is set month by month in the Envelope');
  assert.equal(pt.fundingReason('future_funding_not_defined', 'Ago/26'),
    'capacidade de Ago/26 é definida mês a mês no Envelope');
  assert.equal(en.fundingReason('envelope_overallocated', ''),
    'capacity unavailable: To budget is negative in the month in progress');
  assert.equal(en.fundingReason('outside_funding_reference_month', 'Aug/26'),
    'capacity unavailable outside the current projection');
  assert.equal(en.fundingReason('mixed_currency_on_budget', 'Aug/26'),
    'capacity unavailable in Aug/26');
  assert.equal(en.rangeLabel([202607]), 'Jul/26');
  assert.equal(pt.rangeLabel([202607]), 'Jul/26');
  assert.equal(en.scenarioCount(1), '1 category off');
  assert.equal(en.scenarioCount(3), '3 categories off');
  assert.equal(pt.scenarioCount(1), '1 categoria desligada');
  assert.equal(pt.scenarioCount(3), '3 categorias desligadas');
  // Exportação sem contexto continua pt-BR, como os modelos das outras páginas.
  assert.equal(model.windowPhrase(2), 'em 2 meses');
  assert.deepEqual(model.seriesLabels([202611, 202701]), ['Nov/26', 'Jan/27']);
});
