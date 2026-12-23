'use strict';

function snapshot(scenario = 'cheio', today = '2026-07-30') {
  const empty = scenario === 'vazio';
  const full = scenario === 'cheio';
  const amount = empty ? 0 : full ? 156160 : 95000;
  const base = empty ? 0 : 800000;
  const data = {
    regime: 'current', expenses: {}, guiltFreeRatioMax: 0.2,
    income: { pillarBase: base, effective: base, pillarBaseKind: 'received', available: !empty,
      source: 'received-only', receivedRaw: empty ? 0 : 730000, received: base,
      payroll: empty ? null : { state: 'regular', matchedRegularBasis: base, matchedRegularNet: 730000,
        regularBasis: base, regularNet: 730000, baseAdjustment: 70000,
        matchedRegularRetentions: 50000, matchedRegularCompensation: 20000, extraordinaryCreditedNet: 0 } },
    pillars: { guiltFree: { amount, target: 20, pct: full ? 20 : 12, targetAmount: empty ? null : 160000,
      state: empty ? 'unavailable' : full ? 'warn' : 'ok', reason: empty ? 'no_income' : undefined } },
    explicitBudget: { guiltFree: empty ? { cents: null, motivo: 'sem_orcamento' } : { cents: 100000 } },
    guiltFree: { spent: amount, budgeted: empty ? 0 : 100000,
      groups: [{ group: 'Lazer', spent: amount, budgeted: empty ? 0 : 100000, categories: [
        { id: 'lazer', name: 'Passeios', spent: full ? 16160 : 0, budgeted: 0 },
        { id: 'refeicoes', name: 'Refeições', spent: full ? 140000 : amount, budgeted: empty ? 0 : 100000 },
      ] }] },
  };
  const available = full ? -200000 : empty ? 0 : 120000;
  const budget = { available, untilSalary: true, asOf: today, until: '2026-08-05', horizonEnd: '2026-08-04',
    components: { bankBalance: available + 320000, commitments: 150000, bills: 100000,
      aportes: 20000, essentials: 40000, margin: 10000 } };
  return { data, budget, today, month: today.slice(0, 7) };
}
module.exports = { snapshot };
