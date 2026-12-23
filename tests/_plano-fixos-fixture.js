'use strict';

function fixedReport() {
  return {
    fixos: {
      groups: [{ group: 'Moradia', categories: [{ name: 'Aluguel', spent: 100_000, budgeted: 110_000 }] }],
      spent: 125_000,
      budgetSpent: 101_000,
      payroll: { total: 23_500, consignadoSemComposicao: 9_000 },
      payrollCoverage: { cut: '2026-05-31', reason: null, skippedCount: 0 },
    },
    pillars: { fixed: { amount: 125_000 } },
    explicitBudget: { fixed: { cents: 110_000 } },
  };
}

module.exports = { fixedReport };
