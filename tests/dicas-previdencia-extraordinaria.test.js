'use strict';
// As contas impressas nas dicas fecham com o resultado mostrado, com e sem previdência de folha
// extraordinária: aportes da Taxa de aporte divididos. Fixture sintética.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeSavingsRate } = require('../actual/insights.js');
const { _summarizeMonth } = require('../actual/historico.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createLocaleContext } = require('../lib/i18n');
const relatorios = require('../web/relatorios-model.js');
const { MONTH, report, doc, mensalComPrevidencia, plrComPrevidencia } = require('./_folha-extraordinaria.js');

const pt = createLocaleContext('pt-BR');
const rel = relatorios.createForLocale(pt);
const REL_EXTRA = /previdência do 13º, férias ou PLR[^:\n$]*:? R\$ ([\d.]+,\d\d)/i;

/** Centavos do primeiro grupo de `pattern`; falha quando o termo não aparece. */
function cents(text, pattern) {
  const found = text.replace(/\u00a0/g, ' ').match(pattern);
  assert.ok(found, `termo ausente: ${pattern} em ${text}`);
  return Math.round(Number(found[1].replace(/\./g, '').replace(',', '.')) * 100);
}

function month(previdencia) {
  const { report: r, allocation } = report({
    salaryCredit: 750_000, extraCreditAmount: 300_000 - previdencia, rent: -900_000,
    contribution: 40_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia({ previdencia })),
  });
  return { r, allocation };
}

for (const previdencia of [30_000, 0]) {
  const caso = previdencia ? 'com' : 'sem';

  test(`${caso} previdência extraordinária: a Taxa de aporte divide os termos da dica`, () => {
    const { r } = month(previdencia);
    const summary = _summarizeMonth(MONTH, r);
    const card = rel.savingsCardTip({ months: [summary] }).replace(/\u00a0/g, ' ');
    const extra = previdencia ? cents(card, REL_EXTRA) : 0;
    assert.equal(extra, previdencia);
    const income = cents(card, /Receita-base do mês: R\$ ([\d.]+,\d\d)/);
    const aportes = cents(card, /Aportes do mês: R\$ ([\d.]+,\d\d)/) + extra;
    assert.equal(Math.round(aportes / income * 100), summary.savingsRate);
    const withPayroll = summary.savingsRateWithPayroll;
    const total = cents(card, /Aportes \(com o holerite\): R\$ ([\d.]+,\d\d)/) + extra
      + (withPayroll.patrocinadora > 0 ? cents(card, /patrocinadora: R\$ ([\d.]+,\d\d)/) : 0)
      + cents(card, /FGTS[^:]*: R\$ ([\d.]+,\d\d)/);
    const base = cents(card, /Base \([^)]*\): R\$ ([\d.]+,\d\d)/);
    assert.equal(Math.round(total / base * 100), withPayroll.rate);

    const history = rel.historyTip({ windowMonths: 1, months: [summary] }).replace(/\u00a0/g, ' ');
    assert.match(history, /^Parte da receita-base/);
    assert.doesNotMatch(history, /R\$|folha/i);
    const payrollRate = history.match(/com eles, a média é (\d+)%\./);
    assert.ok(payrollRate, history);
    assert.equal(Number(payrollRate[1]), withPayroll.rate);
    if (!previdencia) assert.doesNotMatch(card, /previdência/i);
  });

  test(`${caso} previdência extraordinária: taxaDeAportes do MCP é a de Relatórios`, async () => {
    const { r } = month(previdencia);
    const sources = {
      today: () => '2026-10-15',
      plano: async chave => (chave === MONTH ? { ...r, month: chave, regime: 'closed', reserva: { ...r.reserva, available: true } }
        : { month: chave, regime: 'future', income: {}, expenses: null }),
      cashMonth: async () => null,
      debtService: async () => null,
      contas: async () => null,
    };
    const result = await runTool(sources, 'indicadores_financeiros', { de: MONTH, ate: MONTH });
    const rate = result.rows[0].indicadores.taxaDeAportes;
    assert.equal(rate.numerador * 100, 90_000 + previdencia, 'lançado + folha regular + extraordinária');
    assert.equal(Math.round(rate.valor * 100), _summarizeMonth(MONTH, r).savingsRate);
    assert.equal(Math.round(rate.valor * 100), computeSavingsRate(r));
  });
}
