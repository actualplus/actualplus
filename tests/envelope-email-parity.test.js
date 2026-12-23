'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('../tools/screenshots/fixtures.js');
const { fmt } = require('../email/theme.js');
const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
const { shapeForecastForWeb } = require('../actual/forecast.js');
const { loadForecast } = require('./_forecast-page.js');
const { compareValues } = require('../scripts/email-web-parity-check.js');

function plain(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
}

function escaped(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const modeFixtures = /** @type {Array<[string, any]>} */ ([
  ['tracking', fixtures.forecast],
  ['envelope', fixtures.forecastEnvelope],
]);

for (const [mode, fixture] of modeFixtures) {
  test(`paridade e-mail × web: ${mode} usa as mesmas grandezas`, () => {
    const document = buildBudgetForecastDocument(fixture, { publicUrl: 'https://actual.example.com' });
    const web = shapeForecastForWeb(
      fixture,
      fixtures.forecastBig4Cfg,
      fixture.saldoBase,
      fixture.saldoHoje,
    );
    const firstMonth = fixture.fcMonths[0];
    // A despesa é só a operacional: aporte/resgate saem em `aportes` e só a
    // variação de caixa os desconta. E-mail e web leem a mesma decomposição.
    const expense = fixture.totExpFcHybrid[firstMonth];
    const contributions = (fixture.investSavCats || [])
      .reduce((sum, c) => sum + ((fixture.catData[c.id]?.fc?.[firstMonth]) || 0), 0);
    const received = fixture.incFcHybrid[firstMonth];
    const webMonth = web.months[0];
    const cash = webMonth.saldo - webMonth.aportes + webMonth.transferencias;
    const emailText = `${plain(document.html)} ${document.text}`;

    assert.equal(compareValues(
      { mode, month: firstMonth, expense, received, contributions,
        transfers: fixture.transferencias?.[firstMonth] ?? 0, cash },
      { mode: web.budgetMode, month: firstMonth, expense: webMonth.despesa,
        received: webMonth.receita, contributions: webMonth.aportes,
        transfers: webMonth.transferencias, cash },
    ), true);
    assert.match(emailText, new RegExp(escaped(fmt(expense).replace(/\u00a0/g, ' '))));
    // O e-mail Envelope publica financiamento (capacidade/gap), não a variação
    // de caixa; a decomposição comum continua verificada no comparador acima.
    if (mode === 'tracking') {
      assert.match(emailText, new RegExp(escaped(fmt(cash).replace(/\u00a0/g, ' '))),
        'o e-mail imprime a mesma variação de caixa da web');
    }
    if (mode === 'tracking') {
      assert.match(emailText, new RegExp(escaped(fmt(received).replace(/\u00a0/g, ' '))));
    }
    assert.equal(web.budgetMode, mode);
    if (mode === 'envelope') {
      assert.equal(web.months[0].fundedExpenses, fixture.fundedExpenses[firstMonth]);
      assert.match(emailText, /Capacidade/);
      assert.doesNotMatch(emailText, /Orçado/);
    } else {
      assert.equal(web.months[0].receitaOrcada, fixture.incFcBgt[firstMonth]);
      assert.match(emailText, /Orçado/);
    }
  });
}

// Critério de pronto: o gap que o e-mail publica é o MESMO número da linha
// "Gap de cobertura" da tela. Os dois derivam de projetado − capacidade sobre o
// conjunto operacional + aportes, não de um `fundingGap` de snapshot antigo.
test('Envelope: o gap apresentado é o mesmo na tela e no e-mail', () => {
  const fixture = fixtures.forecastEnvelope;
  const web = shapeForecastForWeb(
    fixture,
    fixtures.forecastBig4Cfg,
    fixture.saldoBase,
    fixture.saldoHoje,
  );
  const api = loadForecast();
  api.setBase('proj');
  const cen = api._scenario(web);
  const projected = cen.grade.despesaTotal[0];
  const funded = web.months[0].fundedExpenses;

  assert.equal(projected, 540500, 'operacional 350.500 + aportes 190.000');
  assert.equal(funded, 300000);
  assert.equal(projected - funded, 240500, 'o gap da tela');

  const document = buildBudgetForecastDocument(fixture, { publicUrl: 'https://actual.example.com' });
  assert.match(plain(document.text),
    /projetado R\$ 5\.405,00; capacidade R\$ 3\.000,00; gap \+R\$ 2\.405,00/,
    'o e-mail publica o mesmo projetado, capacidade e gap da tela');
});
