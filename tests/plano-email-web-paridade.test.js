'use strict';
// @ts-check
require('./_setup');
// =============================================================
//  GUARDIÃO — o mesmo mês não pode ter dois vereditos
// =============================================================
//
// O e-mail mensal e a página Plano mostravam o mesmo pilar, do mesmo mês, com
// respostas diferentes. Duas causas, ambas medidas antes do conserto:
//
//   B1. `email/monthly-spending.js` julgava comparando percentuais JÁ
//       ARREDONDADOS (`pct <= targetPct`); `evaluatePillar` compara razões. Com
//       teto de 70% — TODA a faixa [70,0% ; 70,5%) saía
//       ✅ no e-mail e ❌ na tela. Desde 25/09/2026 esse e-mail não emite
//       veredito de pilar (é do e-mail Plano Consciente), e o teste guarda isso.
//
//   B2. `web/plano-model.js` reconstruía o alvo em reais a partir do percentual
//       arredondado. Com `fixedRatioMax = 0.675` e receita de R$ 20.000, o teto
//       exato é R$ 13.500,00 e o reconstruído era R$ 13.600,00: a linha
//       anunciava "+R$ 50,00 de margem" num pilar já reprovado.
//
// As duas fixtures abaixo são exatamente esses dois casos. Reverter o conserto
// derruba este arquivo.

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { evaluatePillar } = require('../actual/plano.js');
const { buildMonthlySpendingHtml, buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { pillarViews } = require('../web/plano-model.js');

const RECEITA = 2000000;   // R$ 20.000,00

/**
 * Relatório mínimo no formato REAL de `fetchMonthlySpendingReport`: `pillars`
 * vem de `evaluatePillar`, como em produção. Fixture com pilar escrito à mão foi
 * o que deixou os testes verdes sobre o contrato velho.
 * @param {{fixedSpent:number, fixedRatio:number}} input
 */
function relatorio({ fixedSpent, fixedRatio }) {
  const fixed = evaluatePillar({
    amount: fixedSpent, income: RECEITA, targetRatio: fixedRatio, mode: 'cap',
  });
  const guiltFree = evaluatePillar({
    amount: 100000, income: RECEITA, targetRatio: 0.20, mode: 'cap',
  });
  const investment = evaluatePillar({
    amount: 30000, income: RECEITA, targetAmount: 30000, mode: 'floor',
  });
  const savings = evaluatePillar({
    amount: 20000, income: RECEITA, targetAmount: 20000, mode: 'floor',
  });
  return {
    month: '2026-05',
    income: { budgeted: RECEITA, received: RECEITA, effective: RECEITA, basis: 'received',
      partial: false, categories: [] },
    fixos:     { budgeted: fixedSpent, spent: fixedSpent, groups: [] },
    guiltFree: { budgeted: 100000, spent: 100000, groups: [] },
    other:     { budgeted: 0, spent: 0, groups: [] },
    expenses: { fixed: fixedSpent, guiltFree: 100000, categorizedOther: 0, hidden: 0,
      uncategorized: 0, other: 0, total: fixedSpent + 100000 },
    accounts: { onBudget: [{ name: 'Conta', balance: 100000 }], offBudget: [] },
    unplanned: { total: 0, zeroBudget: [], uncategorized: { count: 0, total: 0 } },
    overBudget: { total: 0, categories: [] },
    classification: {
      enabled: { fixed: true, guiltFree: true },
      configured: { fixed: true, guiltFree: true },
      overlaps: [], unmatched: { fixed: [], guiltFree: [] },
      coverage: { classified: fixedSpent + 100000, other: 0, pct: 100 },
    },
    pillars: { fixed, guiltFree, investment, savings },
    investimento: { available: true, contributed: 30000, withdrawn: 0, netContribution: 30000, otherFlow: 0 },
    reserva:      { available: true, contributed: 20000, withdrawn: 0, netContribution: 20000, otherFlow: 0 },
    fixedRatioMax: fixedRatio,
    guiltFreeRatioMax: 0.20,
  };
}

/** @param {any} data */
function fixedNaPagina(data) {
  return pillarViews(data, false).find(view => view.key === 'fixed');
}

test('B1: o Orçado vs Realizado não emite veredito de pilar — não há o que discordar da página', () => {
  // O veredito do pilar saiu deste e-mail (é do e-mail Plano Consciente, que o
  // lê do mesmo `evaluatePillar`). Aqui a faixa [70,0% ; 70,5%) que antes saía
  // ✅ no e-mail e ❌ na página não imprime veredito nenhum.
  for (const gasto of [1400000, 1405000, 1408000, 1410000]) {
    const data = relatorio({ fixedSpent: gasto, fixedRatio: 0.70 });
    const html = buildMonthlySpendingHtml(data);
    const texto = buildMonthlySpendingDocument(data).text;
    assert.doesNotMatch(texto, /em dia|fora do teto/, `gasto ${gasto}: texto sem veredito`);
    assert.doesNotMatch(html, /\d+(,\d)?% (&gt;|>|≤) \d+%/, `gasto ${gasto}: HTML sem comparação de percentual`);
  }
});

test('B2: com razão não-redonda, o teto em reais é o mesmo nas duas superfícies', () => {
  // 0,675 × R$ 20.000 = R$ 13.500,00. O percentual arredonda para 68, e 68% de
  // R$ 20.000 são R$ 13.600,00 — a margem de R$ 50,00 que a página inventava.
  const data = relatorio({ fixedSpent: 1355000, fixedRatio: 0.675 });
  const fixed = fixedNaPagina(data);

  assert.equal(data.pillars.fixed.targetAmount, 1350000, 'o alvo sai da razão exata');
  assert.equal(fixed.targetAmount, 1350000, 'a página usa o alvo do backend');
  assert.equal(fixed.ok, false);
  // Reconstruir o alvo do % arredondado dava targetAmount 1.360.000 e a Situação
  // diria "R$ 50,00 abaixo" num pilar reprovado. Com o alvo exato, ela mostra o
  // estouro na forma concisa da página.
  assert.match(fixed.statusText, /^R\$\s*50,00 acima$/,
    'pilar reprovado mostra o estouro, nunca uma margem positiva inventada');

  // E o e-mail imprime o MESMO teto em reais (o card de Envelope mostra o alvo).
  const envelope = { ...data, budgetSemantics: { mode: 'envelope', available: true,
    toBudget: 0, allocated: 0, referenceKind: 'funding', reconciliation: true, warnings: [] } };
  assert.match(buildMonthlySpendingDocument(envelope).text, /Fixos:[^\n]*R\$\s*13\.500,00/);
});

test('o alvo em reais viaja nos QUATRO pilares, com a unidade em que foi definido', () => {
  const data = relatorio({ fixedSpent: 1000000, fixedRatio: 0.70 });
  assert.deepEqual(
    ['fixed', 'guiltFree', 'investment', 'savings'].map(key =>
      [key, data.pillars[key].targetKind, data.pillars[key].targetAmount]),
    [
      ['fixed', 'ratio', 1400000],
      ['guiltFree', 'ratio', 400000],
      ['investment', 'amount', 30000],
      ['savings', 'amount', 20000],
    ],
  );
});

test('e-mail Orçado vs Realizado lista os pilares na ordem da página', () => {
  const data = relatorio({ fixedSpent: 1000000, fixedRatio: 0.70 });
  const texto = buildMonthlySpendingDocument(data).text;
  const pagina = pillarViews(data, false).map(view => view.label);
  const email = [...texto.matchAll(/^(Fixos|Gasto livre|Reserva|Investimentos):/gm)].map(m => m[1]);
  assert.deepEqual(pagina, ['Fixos', 'Gasto livre', 'Reserva', 'Investimentos']);
  assert.deepEqual(email.slice(0, 4), pagina);
});
