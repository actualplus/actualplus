'use strict';

// Fixtures deliberately use the object shape returned by
// @actual-app/api#getBudgetMonth (26.8.1). Expense activity is negative in
// Actual's spreadsheet and is exposed by the API as a negative `spent` value.

const month = '2026-08';

const categoryGroups = [
  {
    id: 'g-income', name: 'Receitas', is_income: true, hidden: false,
    categories: [{ id: 'c-salary', name: 'Salário', is_income: true, hidden: false }],
  },
  {
    id: 'g-home', name: 'Moradia', is_income: false, hidden: false,
    categories: [
      { id: 'c-rent', name: 'Aluguel', is_income: false, hidden: false },
      { id: 'c-food', name: 'Mercado', is_income: false, hidden: false },
    ],
  },
  {
    id: 'g-hidden', name: 'Oculto', is_income: false, hidden: true,
    categories: [{ id: 'c-hidden', name: 'Categoria oculta', is_income: false, hidden: true }],
  },
];

function cloneGroups() {
  return categoryGroups.map(group => ({
    ...group,
    categories: group.categories.map(category => ({ ...category })),
  }));
}

function baseValues(mode) {
  const tracking = mode === 'tracking';
  const categories = {
    'c-salary': { budgeted: 2500000, received: 600000, balance: 1900000, carryover: false },
    'c-rent': { budgeted: 100000, spent: -400000, balance: 200000, carryover: true },
    'c-food': { budgeted: 1100000, spent: -500000, balance: 600000, carryover: false },
    'c-hidden': { budgeted: 0, spent: 0, balance: 0, carryover: false },
  };
  const groups = cloneGroups().map(group => {
    const income = group.is_income;
    const rows = group.categories.map(category => categories[category.id]);
    if (income) {
      return {
        ...group,
        ...(tracking ? { budgeted: 2500000, received: 600000, balance: 1900000 } : { received: 600000 }),
        categories: group.categories.map(category => tracking
          ? { ...category, ...categories[category.id] }
          : { ...category, received: categories[category.id].received }),
      };
    }
    return {
      ...group,
      budgeted: rows.reduce((sum, row) => sum + row.budgeted, 0),
      spent: rows.reduce((sum, row) => sum + row.spent, 0),
      balance: rows.reduce((sum, row) => sum + row.balance, 0),
      categories: group.categories.map(category => ({ ...category, ...categories[category.id] })),
    };
  });

  return tracking
    ? {
      month,
      totalBudgeted: 1200000,
      totalBudgetIncome: 2500000,
      totalIncome: 600000,
      totalSpent: -900000,
      totalBalance: 300000,
      realSaved: 1436718,
      categoryGroups: groups,
    }
    : {
      month,
      incomeAvailable: 600000,
      lastMonthOverspent: -10000,
      forNextMonth: 0,
      totalBudgeted: -1200000,
      toBudget: 0,
      fromLastMonth: 500000,
      totalIncome: 600000,
      totalSpent: -900000,
      totalBalance: 800000,
      categoryGroups: groups,
    };
}

function trackingBudgetMonth() {
  return baseValues('tracking');
}

function envelopeBudgetMonth() {
  return baseValues('envelope');
}

module.exports = {
  month,
  categoryGroups,
  trackingBudgetMonth,
  envelopeBudgetMonth,
};
