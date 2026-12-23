'use strict';
// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../web/relatorios-model.js');

/** Mês fechado com valores em centavos. */
function month(key, over = {}) {
  return {
    month: key, hasData: true, incomeEffective: 600000, totalOperational: 400000,
    investSpent: 100000, reservaSpent: 50000, contributionsAvailable: true, ...over,
  };
}

/** Janela Nov/25–Out/26: 12 meses fechados cruzando o ano. */
function window12(over = (/** @type {string} */ _key) => ({})) {
  const keys = ['2025-11', '2025-12', ...Array.from({ length: 10 }, (_, i) =>
    `2026-${String(i + 1).padStart(2, '0')}`)];
  return keys.map(key => month(key, over(key)));
}

test('Salário ÷ despesa média: receita-base média ÷ despesa operacional média', () => {
  const view = Model.buildContributionIndicators(window12());
  assert.equal(view.salaryRatio, 1.5);
  assert.equal(Model.formatRatio(1.15), '1,15×');
  assert.match(Model.salaryCoverageTip(view), /Acima de 1×, o salário cobre a despesa/);
});

test('Salário ÷ despesa média: média de meses variados, não último mês', () => {
  const rows = window12(key => key === '2026-10' ? { incomeEffective: 1800000 } : {});
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.salaryCents, Math.round((11 * 600000 + 1800000) / 12));
});

test('Sem salário nos meses fechados o indicador fica indisponível, não 0×', () => {
  const view = Model.buildContributionIndicators(window12(() => ({ incomeEffective: 0 })));
  assert.equal(view.salaryRatio, null);
  assert.equal(Model.formatRatio(view.salaryRatio), '—');
  assert.match(Model.salaryCoverageTip(view), /indisponível, não é 0×/);
});

test('Sem despesa operacional a razão é indisponível, não infinita', () => {
  const view = Model.buildContributionIndicators(window12(() => ({ totalOperational: 0 })));
  assert.equal(view.salaryRatio, null);
});

test('Mês fechado sem receita entra na média do salário: 6000 e 0 com despesa 4000 dá 0,75×', () => {
  const rows = [month('2026-09', { incomeEffective: 600000 }), month('2026-10', { incomeEffective: 0 })];
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.salaryCents, 300000);
  assert.equal(view.salaryRatio, 0.75);
  assert.equal(view.salaryMonths, 2);
});

test('Mês com despesa zero entra na média de despesa', () => {
  const rows = [month('2026-09', { totalOperational: 0 }), month('2026-10', { totalOperational: 400000 })];
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.expenseCents, 200000);
  assert.equal(view.salaryRatio, 3);
});

test('Sem nenhum mês com dado a razão é "—"', () => {
  const rows = window12(() => ({ hasData: false }));
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.salaryRatio, null);
  assert.equal(Model.formatRatio(view.salaryRatio), '—');
});

test('Aporte médio: últimos 6 meses fechados, aporte líquido de investimento + reserva', () => {
  const rows = window12(key => key < '2026-05' ? { investSpent: 900000 } : {});
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.averageContribution, 150000);
  assert.equal(view.averageMonths, 6);
  assert.match(view.averagePeriod, /^mai.*26.*out.*26$/i);
});

test('Resgate abate: mês com saída líquida reduz o aporte médio e o do ano', () => {
  const rows = window12(key => key === '2026-10' ? { investSpent: -250000, reservaSpent: 0 } : {});
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.averageContribution, Math.round((5 * 150000 - 250000) / 6));
  assert.equal(view.yearContribution, 9 * 150000 - 250000);
});

test('Aporte líquido no ano soma só os meses fechados do ano do último fechamento', () => {
  const view = Model.buildContributionIndicators(window12());
  assert.equal(view.yearLabel, '2026');
  assert.equal(view.yearMonths, 10);
  assert.equal(view.yearContribution, 10 * 150000);
});

test('Em janeiro o ano é o que acabou de fechar', () => {
  const rows = [month('2025-11'), month('2025-12')];
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.yearLabel, '2025');
  assert.equal(view.yearContribution, 300000);
});

test('Sem conta de investimento ou reserva os aportes são indisponíveis, não R$ 0', () => {
  const view = Model.buildContributionIndicators(window12(() => ({
    investSpent: 0, reservaSpent: 0, contributionsAvailable: false,
  })));
  assert.equal(view.averageContribution, null);
  assert.equal(view.yearContribution, null);
  assert.match(Model.averageContributionTip(view), /indisponível, não é R\$ 0,00/);
  assert.equal(view.salaryRatio, 1.5, 'a razão do salário independe das contas de aporte');
});

test('Conta classificada sem movimento é R$ 0 de verdade', () => {
  const view = Model.buildContributionIndicators(window12(() => ({
    investSpent: 0, reservaSpent: 0,
  })));
  assert.equal(view.averageContribution, 0);
  assert.equal(view.yearContribution, 0);
});

test('Mês sem dado vira lacuna fora das médias e das somas', () => {
  const rows = window12(key => key === '2026-09' ? { hasData: false } : {});
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.averageMonths, 5);
  assert.equal(view.averageContribution, 150000);
  assert.equal(view.yearMonths, 9);
  assert.equal(view.salaryMonths, 11);
});

test('Payload legado sem contributionsAvailable segue calculando', () => {
  const rows = window12().map(row => {
    const legacy = { ...row };
    delete legacy.contributionsAvailable;
    return legacy;
  });
  assert.equal(Model.buildContributionIndicators(rows).averageContribution, 150000);
});

test('Série vazia: tudo indisponível, sem lançar', () => {
  const view = Model.buildContributionIndicators([]);
  assert.equal(view.salaryRatio, null);
  assert.equal(view.averageContribution, null);
  assert.equal(view.yearContribution, null);
});

test('Tooltips trazem a janela e a definição de aporte líquido', () => {
  const view = Model.buildContributionIndicators(window12());
  const avg = Model.averageContributionTip(view);
  assert.match(avg, /aporte menos resgate das contas de Investimentos e Reserva/);
  assert.match(avg, /neutra/);
  assert.match(avg, /período: /);
  assert.match(Model.yearContributionTip(view), /Aporte líquido em 2026/);
});

test('Aporte no ano: fevereiro sem dado soma jan+mar e avisa 2 de 3 meses', () => {
  const rows = ['2026-01', '2026-02', '2026-03'].map(key => month(key,
    key === '2026-02' ? { hasData: false } : {}));
  const view = Model.buildContributionIndicators(rows);
  assert.equal(view.yearContribution, 300000);
  assert.equal(view.yearMonths, 2);
  assert.equal(view.yearExpectedMonths, 3);
  assert.match(Model.yearContributionTip(view), /2 de 3 meses com dado/);
});

test('Aporte no ano: ano completo não traz aviso de lacuna', () => {
  const view = Model.buildContributionIndicators(window12());
  assert.doesNotMatch(Model.yearContributionTip(view), /meses com dado/);
});
