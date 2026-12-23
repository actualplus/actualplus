'use strict';
require('./_setup');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { computePredictiveAlerts, computeEnvelopePredictiveAlerts } = require('../actual/insights.js');

// Day 15 of a 31-day month → 48.4% through
const DAY15 = new Date(2025, 0, 15); // Jan 15 2025

function makeBudgetMonth(categories) {
  return {
    categoryGroups: [
      {
        id: 'g1', name: 'Alimentação', is_income: false, hidden: false,
        categories: categories.map(c => ({ hidden: false, ...c })),
      },
    ],
  };
}

// Os guard tests (hidden/income/xfer/dia<5) usam SEMPRE uma categoria que já
// estourou — `spent > budgeted` é a única condição que dispara sem histórico.
// Com uma categoria dentro do orçado eles passariam por vazio, provando nada.
const BURST = { budgeted: 100000, spent: -150000, balance: -50000 };

describe('computePredictiveAlerts', () => {
  // ── classificação (kind) ────────────────────────────────────────────────────

  it('classifies spent-over-budget as estourado, with the REALIZED overrun', () => {
    // R$1.500 gastos de R$1.000 orçados: o estouro é fato, não previsão.
    const bm = makeBudgetMonth([{ name: 'Restaurante', ...BURST }]);
    const alerts = computePredictiveAlerts(bm, DAY15);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'estourado');
    assert.equal(alerts[0].realizedOverrun, 50000);
    assert.equal(alerts[0].overrun, 50000);
  });

  it('classifies as emRitmo when still within budget but spending ahead of pace', () => {
    // Delivery: R$275,77 de R$300 no dia 15; esperado até aqui R$215,99 → adiantado.
    // restantes = 5-3 = 2; avgPerTx = 446,38/5 = 89,28; previsto = 275,77+178,55 = 454,32
    const bm = makeBudgetMonth([{ name: 'Delivery', budgeted: 30000, spent: -27577, balance: 2423 }]);
    const historyMap = new Map([
      ['Delivery', { avgMonthlyTotal: 44638, avgTxPerMonth: 5, currentTxCount: 3 }],
    ]);
    const alerts = computePredictiveAlerts(bm, DAY15, historyMap);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'emRitmo');
    assert.equal(alerts[0].overrun, alerts[0].projectedOverrun);
    assert.ok(alerts[0].projectedOverrun > 0);
  });

  it('classifies as subOrcado when behind pace but the budget is under the historical average', () => {
    // Apoio Familiar: R$200 de R$1.000 no dia 15 (20% usado), mas a média é
    // R$2.223/mês. Vai estourar — só que por orçamento curto, não por ritmo.
    const bm = makeBudgetMonth([{ name: 'Apoio Familiar', budgeted: 100000, spent: -20000, balance: 80000 }]);
    const historyMap = new Map([
      ['Apoio Familiar', { avgMonthlyTotal: 222333, avgTxPerMonth: 8.3, currentTxCount: 1 }],
    ]);
    const alerts = computePredictiveAlerts(bm, DAY15, historyMap);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'subOrcado');
    assert.ok(alerts[0].spent < alerts[0].budgeted, 'ainda dentro do orçado');
  });

  it('calls a single-bill category that arrived OVER budget estourado, never a forecast', () => {
    // Água: 1 tx/mês, a conta chegou R$927,75 contra R$600 orçados. Com
    // remaining = 0 a "previsão" É o realizado — chamar isso de previsão foi o
    // bug de 10/08/2026 (Água, Energia e Esportes saíram como "no ritmo de
    // estourar" com zero transações restantes).
    const bm = makeBudgetMonth([{ name: 'Água', budgeted: 60000, spent: -92775, balance: -32775 }]);
    const historyMap = new Map([
      ['Água', { avgMonthlyTotal: 40650, avgTxPerMonth: 1, currentTxCount: 1 }],
    ]);
    const alerts = computePredictiveAlerts(bm, DAY15, historyMap);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'estourado');
    assert.equal(alerts[0].remainingTxCount, 0);
    assert.equal(alerts[0].projectedOverrun, alerts[0].realizedOverrun);
  });

  it('sorts by the overrun that matters for each kind, descending', () => {
    const bm = makeBudgetMonth([
      { name: 'Pequena', budgeted: 100000, spent: -120000, balance: -20000 },  // estourado +200
      { name: 'Grande',  budgeted: 100000, spent: -190000, balance: -90000 },  // estourado +900
    ]);
    const alerts = computePredictiveAlerts(bm, DAY15);
    assert.deepEqual(alerts.map(a => a.category), ['Grande', 'Pequena']);
  });

  // ── sem histórico não há projeção ───────────────────────────────────────────

  it('does NOT project for categories without history — only the fact survives', () => {
    // Era o ramo linear: (900/15)*31 = R$1.860 → falso estouro de R$860.
    // Categoria sem histórico é categoria episódica; extrapolar é o pior lugar
    // para fazê-lo (Viagem a Trabalho, 10/08/2026: R$171,91 reais viraram
    // +R$1.582,92 projetados).
    const bm = makeBudgetMonth([{ name: 'Viagem', budgeted: 100000, spent: -90000, balance: 10000 }]);
    const alerts = computePredictiveAlerts(bm, DAY15, new Map());
    assert.equal(alerts.length, 0);
  });

  it('still reports an over-budget category without history, as a fact', () => {
    const bm = makeBudgetMonth([{ name: 'Viagem', ...BURST }]);
    const alerts = computePredictiveAlerts(bm, DAY15, new Map());
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'estourado');
    assert.equal(alerts[0].projectedMonthEnd, 150000, 'projeção = gasto, sem extrapolar');
    assert.equal(alerts[0].remainingTxCount, null);
  });

  it('does not project when history exists but has no transactions per month', () => {
    const bm = makeBudgetMonth([{ name: 'Zerada', budgeted: 100000, spent: -90000, balance: 10000 }]);
    const historyMap = new Map([
      ['Zerada', { avgMonthlyTotal: 500000, avgTxPerMonth: 0, currentTxCount: 0 }],
    ]);
    const alerts = computePredictiveAlerts(bm, DAY15, historyMap);
    assert.equal(alerts.length, 0);
  });

  // ── pisos ───────────────────────────────────────────────────────────────────

  it('drops an overrun below the R$50 absolute floor even when the ratio passes', () => {
    // R$40 sobre R$200 = 20% do orçado (passa no relativo), mas é troco.
    const bm = makeBudgetMonth([{ name: 'Troco', budgeted: 20000, spent: -24000, balance: -4000 }]);
    const alerts = computePredictiveAlerts(bm, DAY15);
    assert.equal(alerts.length, 0);
  });

  it('drops an overrun below the 15% relative floor even when it clears R$50', () => {
    // Combustível 10/08/2026: R$54,13 sobre R$500 orçados = 10,8%. Passava no
    // piso absoluto e virava bullet no e-mail ao lado de um estouro de 253%.
    const bm = makeBudgetMonth([{ name: 'Combustível', budgeted: 50000, spent: -16797, balance: 33203 }]);
    const historyMap = new Map([
      ['Combustível', { avgMonthlyTotal: 55349, avgTxPerMonth: 4.3, currentTxCount: 1 }],
    ]);
    const alerts = computePredictiveAlerts(bm, DAY15, historyMap);
    assert.equal(alerts.length, 0);
  });

  it('keeps the same overrun when the budget is small enough for it to matter', () => {
    // Mesmos centavos do teste acima, orçamento de R$60 em vez de R$500: agora
    // o estouro é 90% do orçado. Prova que o piso relativo é a razão do descarte.
    const bm = makeBudgetMonth([{ name: 'Combustível', budgeted: 6000, spent: -16797, balance: -10797 }]);
    const alerts = computePredictiveAlerts(bm, DAY15);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'estourado');
  });

  // ── guardas ─────────────────────────────────────────────────────────────────

  it('skips hidden categories', () => {
    const bm = makeBudgetMonth([{ name: 'Oculta', ...BURST, hidden: true }]);
    assert.equal(computePredictiveAlerts(bm, DAY15).length, 0);
  });

  it('skips categories with zero budget', () => {
    const bm = makeBudgetMonth([{ name: 'Sem orçamento', budgeted: 0, spent: -10000, balance: -10000 }]);
    assert.equal(computePredictiveAlerts(bm, DAY15).length, 0);
  });

  it('skips income groups', () => {
    const bm = {
      categoryGroups: [{
        id: 'g2', name: 'Receitas', is_income: true, hidden: false,
        categories: [{ name: 'Salário', ...BURST, hidden: false }],
      }],
    };
    assert.equal(computePredictiveAlerts(bm, DAY15).length, 0);
  });

  it('skips transfer groups', () => {
    const bm = {
      categoryGroups: [{
        id: 'g3', name: 'Xfers', is_income: false, hidden: false,
        categories: [{ name: 'Transferência', ...BURST, hidden: false }],
      }],
    };
    assert.equal(computePredictiveAlerts(bm, DAY15).length, 0);
  });

  it('returns empty before day 5', () => {
    const bm = makeBudgetMonth([{ name: 'Restaurante', ...BURST }]);
    assert.equal(computePredictiveAlerts(bm, new Date(2025, 0, 3)).length, 0);
  });

  it('includes groupName in alert', () => {
    const bm = makeBudgetMonth([{ name: 'iFood', ...BURST }]);
    assert.equal(computePredictiveAlerts(bm, DAY15)[0].groupName, 'Alimentação');
  });

  // ── conta única dentro do orçado (comportamento preservado) ─────────────────

  it('does not alert for single-bill category when the bill arrived within budget', () => {
    const bm = makeBudgetMonth([{ name: 'Internet', budgeted: 15000, spent: -12000, balance: 3000 }]);
    const historyMap = new Map([
      ['Internet', { avgMonthlyTotal: 12000, avgTxPerMonth: 1, currentTxCount: 1 }],
    ]);
    assert.equal(computePredictiveAlerts(bm, DAY15, historyMap).length, 0);
  });

  it('still alerts for a bimonthly bill when another one is expected this month', () => {
    // Energia: 1,5 tx/mês em média, 1 já chegou → espera mais uma.
    // restantes = 2-1 = 1; avgPerTx = 300/1,5 = 200; previsto = 180+200 = R$380
    const bm = makeBudgetMonth([{ name: 'Energia', budgeted: 30000, spent: -18000, balance: 12000 }]);
    const historyMap = new Map([
      ['Energia', { avgMonthlyTotal: 30000, avgTxPerMonth: 1.5, currentTxCount: 1 }],
    ]);
    const alerts = computePredictiveAlerts(bm, DAY15, historyMap);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].category, 'Energia');
  });
});

describe('computeEnvelopePredictiveAlerts', () => {
  function snapshot(categories, extra = {}) {
    return {
      mode: 'envelope', available: true,
      ...extra,
      groups: [{ id: 'g1', name: 'Alimentação', isIncome: false, hidden: false, categories }],
    };
  }

  it('não alerta gasto coberto por saldo trazido, mesmo acima da alocação mensal', () => {
    const alerts = computeEnvelopePredictiveAlerts(snapshot([{
      id: 'c1', name: 'Mercado', allocated: 100000, carriedIn: 500000,
      capacity: 600000, spent: 400000, balance: 200000, overspentAmount: 0,
    }]), DAY15);
    assert.deepEqual(alerts, []);
  });

  it('alerta envelope negativo pelo saldo real e mede pctUsed sobre capacidade', () => {
    const alerts = computePredictiveAlerts(snapshot([{
      id: 'c1', name: 'Restaurante', allocated: 100000, carriedIn: 0,
      capacity: 100000, spent: 150000, balance: -50000, overspentAmount: 50000,
    }]), DAY15);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'overspent');
    assert.equal(alerts[0].overrun, 50000);
    assert.equal(alerts[0].realizedOverrun, 50000);
    assert.equal(alerts[0].pctUsed, 1.5);
    assert.equal(alerts[0].allocated, 100000);
  });

  it('classifica projeção negativa com ritmo normal como subFinanciado', () => {
    const alerts = computeEnvelopePredictiveAlerts(snapshot([{
      id: 'c1', name: 'Viagem', allocated: 100000, carriedIn: 200000,
      capacity: 300000, spent: 100000, balance: 200000, overspentAmount: 0,
    }]), DAY15, new Map([
      ['Viagem', { avgMonthlyTotal: 500000, avgTxPerMonth: 2, currentTxCount: 1 }],
    ]));
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'subFinanciado');
    assert.equal(alerts[0].projectedOverrun, 50000);
    assert.equal(alerts[0].projectedEndBalance, -50000);
  });

  it('capacidade zero ainda alerta déficit real sem divisão por zero', () => {
    const alerts = computeEnvelopePredictiveAlerts(snapshot([{
      id: 'c1', name: 'Sem fundo', allocated: 0, carriedIn: 0,
      capacity: 0, spent: 6000, balance: -6000, overspentAmount: 6000,
    }]), DAY15);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].pctUsed, null);
    assert.equal(alerts[0].kind, 'overspent');
  });

  it('reembolso que devolve o envelope ao positivo remove o alerta', () => {
    const before = computeEnvelopePredictiveAlerts(snapshot([{
      id: 'c1', name: 'Mercado', allocated: 10000, carriedIn: 0,
      capacity: 10000, spent: 16000, balance: -6000,
    }]), DAY15);
    assert.equal(before[0].kind, 'overspent');

    const recovered = computeEnvelopePredictiveAlerts(snapshot([{
      id: 'c1', name: 'Mercado', allocated: 10000, carriedIn: 0,
      capacity: 10000, spent: 16000, balance: 1000,
    }]), DAY15);
    assert.deepEqual(recovered, []);
  });
});
