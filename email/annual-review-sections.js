'use strict';
// @ts-check

const { esc } = require('./theme.js');
const { fold } = require('../lib/text.js');
const { addMonths } = require('../lib/dates.js');

/** Motivos reconhecidos por seção: qualquer outro vira texto genérico, nunca a chave nem o valor bruto. */
const KNOWN_REASONS = Object.freeze({
  budgetReason: new Set(['no_budget', 'budget_unavailable', 'not_applicable']),
  debtReason: new Set(['no_positive_denominator', 'no_income_with_missing_history']),
  salaryReason: new Set(['vacation', 'no_monthly_payslip', 'variable_pay', 'no_base_salary', 'incomplete_fixed_pay']),
  creditReason: new Set(['temporary_payroll_unseparated', 'shared_payroll_tax', 'unmatched_payroll_credit', 'no_salary_comparison']),
  wealthReason: new Set(['no_prior_history', 'no_comparable_accounts']),
});

function reasonText(kind, reason, m) {
  return m.t(KNOWN_REASONS[kind].has(reason) ? kind + '.' + reason : kind + 'Unknown');
}

function unavailableMonths(rows, kind, m) {
  const groups = new Map();
  for (const { month, reason } of rows) {
    if (!reason) continue;
    if (!groups.has(reason)) groups.set(reason, []);
    groups.get(reason).push(m.month(month));
  }
  return [...groups].map(([reason, months]) => m.t('missingMonths', {
    months: months.join(', '), reason: reasonText(kind, reason, m),
  }));
}

function payrollBridgeSection(bridge, m) {
  const { t, month, signed } = m;
  const exclusions = unavailableMonths(bridge.excludedMonths ?? [], 'creditReason', m);
  const scope = bridge.from && bridge.to && bridge.from !== bridge.to ? `${month(bridge.from)} → ${month(bridge.to)}` : undefined;
  if (bridge.reason) {
    if (bridge.reason === 'no_salary_comparison' && !exclusions.length) return null;
    const reason = bridge.reason === 'temporary_payroll_unseparated' ? 'no_salary_comparison' : bridge.reason;
    return { heading: t('payrollBridge'), scope, intro: [...exclusions, t('bridgeUnavailable', {
      reason: reasonText('creditReason', reason, m),
    })] };
  }
  if (!exclusions.length && !(bridge.gross || bridge.cash || Object.values(bridge.destinations).some(Boolean))) return null;
  return { heading: t(bridge.gross > 0 ? 'raiseUse' : 'fixedPayChange'), scope, intro: exclusions, rows: [
    [t('grossChange'), signed(bridge.gross)],
    ...Object.entries(bridge.destinations).map(([key, value]) => [t('deduction.' + key), signed(-value)]),
    [t('netChange'), signed(bridge.cash)],
  ], note: bridge.creditAdjustment ? t('bridgeNote', { amount: signed(-bridge.creditAdjustment) }) : '' };
}

function payrollSections({ payroll, result, months, coverage, through }, m) {
  const { t, amount, signed, pct, month, r } = m;
  const { start, finish, raises, realGain, bridge, receivedByType } = payroll;
  const changes = (raises ?? []).map(row => [month(row.month) + ' · ' + row.component,
    amount(row.from), amount(row.to), signed(row.to - row.from)]);
  const salary = start ? [t('fixedPayLine', { from: amount(start.gross), to: amount(finish.gross),
    start: month(start.month), end: month(finish.month) })] : [];
  if (start && start.month === finish.month) salary[0] = t('singleSalary', { amount: amount(start.gross), month: month(start.month) });
  if (payroll.reason !== 'no_payslip') salary.push(...unavailableMonths(payroll.salaryMonths, 'salaryReason', m));
  if (realGain.reason === 'ipca_window_mismatch') salary.push(t('ipcaMismatch', {
    from: month(realGain.from), to: month(realGain.to), rate: pct(realGain.ipcaRate),
    previous: month(addMonths(realGain.ipcaMonth + '-01', -12)),
    ipcaMonth: month(realGain.ipcaMonth),
  }));
  if (realGain.reason === 'no_ipca') salary.push(t('ipcaUnavailable', { month: month(realGain.to) }));
  if (realGain.reason === 'no_salary_comparison' && payroll.reason !== 'no_payslip') salary.push(t('salaryComparisonUnavailable'));
  if (realGain.value != null) salary.push(t('realGainLine', { gain: pct(realGain.value),
    ipca: pct(realGain.ipcaRate), ipcaMonth: month(realGain.ipcaMonth), start: month(realGain.from), end: month(realGain.to) }));
  const payment = type => t(type === 'taxRefund' ? 'taxRefund' : 'holerite:payslip.types.' + type);
  const paymentTotal = receivedByType?.reduce((sum, row) => sum + row.amount, 0);
  const calibrated = result.unclassifiedIncome === 0 && result.regularIncome != null;
  const observed = months.filter(row => row.result != null).length;
  return [
    (salary.length || changes.length) && { heading: t('payroll'), intro: salary,
      columns: changes.length ? [t('change'), t('pergunte:block.columns.antes'), t('pergunte:block.columns.depois'), t('agendamentos:detail.perMonth')] : null, rows: changes },
    payrollBridgeSection(bridge, m),
    !receivedByType && payroll.receivedReason === 'unmatched_payroll_credit' && {
      heading: t('payrollReceived'), lines: [t('payrollCreditUnavailable')],
    },
    receivedByType && { heading: t('payrollReceived'), scope: amount(paymentTotal), intro: [t('payrollCreditScope', {
      from: r.formatters.formatDate(coverage.from), to: r.formatters.formatDate(through),
    })], rows: receivedByType.map(row => [
      payment(row.type), amount(row.amount),
    ]), before: r.categoryBars(receivedByType.map(row => ({
      label: payment(row.type), valueHtml: esc(amount(row.amount)),
      pct: paymentTotal > 0 ? row.amount / paymentTotal * 100 : 0, color: r.theme.tealL,
    }))), chartRows: true, note: calibrated && observed ? t('regularIncomeNote', {
      income: amount(Math.round(result.regularIncome / observed)), expense: amount(Math.round(result.expense / observed)),
    }) : '' },
  ].filter(Boolean);
}

const MIN_CATEGORY_VARIATION = 100_000;

/** Compara médias mensais: os semestres podem ter números diferentes de meses observados. */
function variation(row, halfMonths, m) {
  const { signed, signedPct, r } = m;
  if (Math.abs(row.total) < MIN_CATEGORY_VARIATION) return { text: '—', color: r.theme.text.muted };
  if (row.difference == null) return { text: '—', color: r.theme.text.muted };
  if (row.firstHalf === 0) return { text: row.secondHalf === 0 ? '—' : signed(row.difference),
    color: row.secondHalf === 0 ? r.theme.text.muted : null };
  // Multiplicação cruzada: mantém os centavos inteiros e o limite de 25% exato.
  const first = row.firstHalf * halfMonths.second;
  const ratio = (row.secondHalf * halfMonths.first - first) / Math.abs(first);
  const color = ratio > 0.25 ? r.theme.warning.text : ratio < -0.25 ? r.theme.success.text : null;
  return { text: signedPct(ratio, 0), color };
}

function expenseSections({ expenses, months, through }, m) {
  if (expenses.total == null) return [];
  const { t, name, amount, pct, r } = m;
  const groups = expenses.groups.slice().sort((a, b) => b.total - a.total);
  const observedMonths = months.filter(row => row.result != null);
  const observed = observedMonths.length;
  const first = observedMonths.filter(row => row.month.slice(5) <= '06').length;
  const halfMonths = { first, second: observed - first };
  const ranked = groups.filter(row => row.total !== 0);
  const colors = [r.theme.seg.fixos, r.theme.seg.guilt, r.theme.seg.other, r.theme.tealL, r.theme.seg.free, r.theme.accent.slate];
  const destination = ranked.map(row => [name(row.name), amount(row.total), pct(expenses.total > 0 ? row.total / expenses.total : null, 0)]);
  const detail = (row, text) => [name(row.name), text, amount(row.monthlyAverage), amount(row.total)];
  const rows = [];
  const cellColors = [];
  const boldRows = [];
  const indentRows = [];
  const add = (row, style = {}) => {
    const { text, color } = variation(row, halfMonths, m);
    const index = rows.length;
    rows.push(detail(row, text));
    cellColors.push([null, color, null, null]);
    if (style.bold) boldRows.push(index);
    if (style.indent) indentRows.push(index);
  };
  for (const group of groups) {
    const children = group.categories.filter(row => row.total !== 0).sort((a, b) => b.total - a.total);
    if (group.total === 0) {
      for (const child of children) add(child);
      continue;
    }
    const merged = children.length === 1 && fold(name(group.name)) === fold(name(children[0].name));
    add(group, { bold: true });
    if (!merged) for (const child of children) add(child, { indent: true });
  }
  const totalIndex = rows.length;
  rows.push([t('pergunte:total'), '—', amount(Math.round(expenses.total / observed)), amount(expenses.total)]);
  cellColors.push([null, r.theme.text.muted, null, null]);
  boldRows.push(totalIndex);
  return [
    { heading: t('expenseUse'), scope: amount(expenses.total), rows: destination, chartRows: true,
      before: r.categoryBars(ranked.map((row, index) => ({
        label: name(row.name), valueHtml: esc(destination[index].slice(1).join(' · ')),
        pct: expenses.total > 0 ? row.total / expenses.total * 100 : 0, color: colors[index % colors.length],
      }))) },
    { heading: t('categories'), columns: [t('transacoes:columns.category'), t('halves'), t('agendamentos:detail.perMonth'), t('yearly')],
      rows, cellColors, boldRows, indentRows, note: [t('halvesNote'), t('categoriesNote')].join(' '),
      link: m.link('categories', `/relatorios?month=${through.slice(0, 7)}#rel-grade`) },
  ].filter(section => section.rows.length);
}

function budgetScope(item, kind, annual, m) {
  const { t, amount, signed } = m;
  const label = t(kind === 'income' ? 'spending:text.income' : 'expense');
  const coverage = t('budgetCoverage', { label, count: item.monthsCompared });
  const score = item.monthsWithin == null ? '' : ' ' + t(kind === 'income' ? 'incomeScore' : 'withinMonths',
    { value: item.monthsWithin, total: item.monthsCompared });
  const lines = [coverage + score, ...unavailableMonths(item.months, 'budgetReason', m)];
  if (item.actual == null || annual == null) return lines;

  const difference = annual - item.actual;
  lines.push(t(kind === 'income' ? 'incomeReconciliation' : 'expenseReconciliation',
    { annual: amount(annual), actual: amount(item.actual), difference: signed(difference) }));
  const { uncompared = 0, payrollDeductions = 0, payrollIncomeAdjustment = 0 } = item.exclusions ?? {};
  if (uncompared) lines.push(t('budgetUncompared', { amount: signed(uncompared) }));
  if (payrollDeductions) lines.push(t('budgetPayroll', { amount: signed(payrollDeductions) }));
  if (payrollIncomeAdjustment) lines.push(t('budgetPayrollIncome', { amount: signed(payrollIncomeAdjustment) }));
  const unexplained = difference - uncompared - payrollDeductions - payrollIncomeAdjustment;
  if (unexplained) lines.push(t('budgetUnexplained', { amount: signed(unexplained) }));
  return lines;
}

function budgetSections({ budget, result }, m) {
  const { t, amount, signed, name } = m;
  const { income, expense } = budget;
  const compared = [income, expense].filter(row => row.actual != null);
  if (!compared.length) return [];
  const coverage = [...budgetScope(income, 'income', result.income, m), ...budgetScope(expense, 'expense', result.expense, m)];
  const excess = row => row.actual - row.comparisonLimit;
  const columns = [t('budgetItem'), t('relatorios:chart.budgeted'), t('relatorios:chart.realized'), t('pergunte:block.columns.diferenca')];
  const row = (label, item) => [label, amount(item.budgeted), amount(item.actual), signed(excess(item))];
  const overruns = expense.groups.flatMap(group => group.categories).filter(item => excess(item) > 0)
    .sort((a, b) => excess(b) - excess(a)).slice(0, 5);
  return [
    { heading: t('budget'), columns, rows: [
      ...(income.actual == null ? [] : [row(t('spending:text.income'), income)]),
      ...(expense.actual == null ? [] : [row(t('expense'), expense)]),
    ], lines: coverage, note: t('budgetNote') },
    ...[ [income, 'budgetIncomeGroups'], [expense, 'budgetExpenseGroups'] ].flatMap(([item, key]) => {
      const groupRows = item.groups.filter(group => (group.budgeted ?? 0) !== 0 || (group.actual ?? 0) !== 0)
        .map(group => row(name(group.name), group));
      return groupRows.length ? [{ heading: t(key), columns, rows: groupRows }] : [];
    }),
    ...(overruns.length ? [{ heading: t('overruns'), columns, rows: overruns.map(item => row(name(item.name), item)) }] : []),
  ];
}

function healthSection(health, debt, m) {
  const { t, pct, decimalMax } = m;
  const indicators = Object.entries(health);
  if (!indicators.some(([, item]) => item.value != null)) return null;
  const reserveMonths = value => t(Math.abs(value - 1) < 1e-9 ? 'common:months_one' : 'common:months_other',
    { value: decimalMax(value) });
  const rows = indicators.map(([key, item]) => {
    const format = key === 'reserve' ? reserveMonths : value => pct(value, 1);
    const formatReference = key === 'reserve' ? decimalMax : value => pct(value, 0);
    const formatMax = key === 'reserve' ? reserveMonths : value => pct(value, 0);
    const { min, max } = item.reference;
    const reference = min == null ? t('upTo', { max: formatMax(max) }) : t('range', {
      min: formatReference(min), max: formatMax(max),
    });
    return [t('health.' + key), item.value == null ? '—' : format(item.value), reference, t('status.' + item.status)];
  });
  const excluded = debt.byMonth.filter(row => row.reason === 'no_positive_denominator').map(row => ({
    ...row, reason: row.incomeMonths.some(item => !item.observed) ? 'no_income_with_missing_history' : row.reason,
  }));
  const lines = debt.byMonth.length && debt.reason === 'no_debt_configuration'
    ? [t('debtUnconfigured')] : unavailableMonths(excluded, 'debtReason', m);
  if (health.debtService.months.length && excluded.length) lines.unshift(t('debtCoverage', {
    count: health.debtService.months.length, total: debt.byMonth.length,
  }));
  return { heading: t('healthTitle'), scope: t('healthCount', {
    value: indicators.filter(([, item]) => item.status === 'within').length, total: indicators.length,
  }), columns: [t('period:mercado.indicator'), t('period:mercado.value'), t('common:states.reference'), t('morning:table.situation')], rows, lines, note: t('referenceNote'),
  statuses: indicators.map(([key, item]) => item.status === 'within' || (key === 'contributions' && item.status === 'above')
    ? 'ok' : item.status === 'unavailable' ? 'mute' : 'warn') };
}

function wealthSection(wealth, through, m) {
  const { t, amount, signed, month } = m;
  const rows = [
    ...(wealth.closing == null ? [] : [[t(wealth.unquotedAccounts.length ? 'partialWealth' : 'executive:kpi.netWorth'), amount(wealth.closing)]]),
    ...wealth.classes.filter(row => row.change != null).map(row => [t('wealthClass.' + row.classification), signed(row.change)]),
    ...(wealth.transfersToExcluded ? [[t('wealthTransfers'), signed(wealth.transfersToExcluded)]] : []),
    ...(wealth.change == null ? [] : [[t('period:mercado.change'), signed(wealth.change)]]),
  ];
  const warnings = wealth.unquotedAccounts.map(name => t('unquoted', { name }));
  if (wealth.change != null && wealth.openingMonth?.slice(0, 4) === through.slice(0, 4)) {
    warnings.push(t('wealthPartialWindow', { opening: month(wealth.openingMonth), closing: month(wealth.closingMonth) }));
  } else if (wealth.closing != null && wealth.change == null) {
    warnings.push(reasonText('wealthReason', wealth.reason, m));
  }
  if (wealth.closingMonth && wealth.closingMonth < through.slice(0, 7) && rows.length) {
    warnings.push(t('wealthClosedMonths', { month: month(through) }));
  }
  if (wealth.excludedAccounts?.length) warnings.push(t('wealthExcluded', { names: wealth.excludedAccounts.join(', ') }));
  return rows.length || warnings.length ? { heading: t('wealthTitle'), scope: wealth.openingMonth
    ? `${month(wealth.openingMonth)} → ${month(wealth.closingMonth)}` : month(wealth.closingMonth), rows, lines: warnings } : null;
}

function transferSection(transfers, m) {
  const { t, amount } = m;
  const { loans, contributions, other } = transfers;
  if (!loans || !contributions || !other) return null;
  const items = { loanIn: loans.in, loanOut: loans.out, withdrawal: contributions.in, contributionOut: contributions.out,
    pension: contributions.payroll, pensionExtra: contributions.payrollExtraordinary, principal: loans.payrollPrincipal,
    unclassifiedPrincipal: loans.payrollUnclassified, otherIn: other.in, otherOut: other.out };
  const values = Object.entries(items).filter(([, value]) => value);
  return values.length ? { heading: t('relatorios:cards.xfers.title'), scope: t('outsideResult'),
    rows: values.map(([key, value]) => [t('transfer.' + key), amount(value)]) } : null;
}

function closingSections(summary, m) {
  const { t, amount, pct } = m;
  const { debt, payroll, result, health, wealth, transfers } = summary;
  const cost = debt.cost;
  const wins = [
    result.result > 0 && t(summary.coverage.startReason || summary.coverage.endReason ? 'winResultPartial' : 'winResult',
      { amount: amount(result.result) }),
    payroll.realGain.value > 0 && t('winPay', { value: pct(payroll.realGain.value) }),
    health.contributions.value != null && health.contributions.value >= health.contributions.reference.min
      && t('winContributions', { value: pct(health.contributions.value) }),
  ].filter(Boolean);
  return [
    ...budgetSections(summary, m),
    cost?.total > 0 && { heading: t('debtCost'), scope: amount(cost.total), intro: [t('dailyCost', { amount: amount(cost.dailyAverage) })],
      rows: cost.byNature.filter(row => row.total).map(row => [t('insights:money.components.' + row.id), amount(row.total)]),
      link: m.link('debt', '/contas#cnt-debts'),
      note: t(cost.loansWithoutSplit?.length || cost.installmentsWithoutCost?.length ? 'costIncomplete' : 'costNote') },
    healthSection(health, debt, m), wealthSection(wealth, summary.through, m), transferSection(transfers, m),
    wins.length && { heading: t('wins'), lines: wins },
  ].filter(Boolean);
}

function nextNumbers({ debt, health, result, wealth, months }, m) {
  const { t, amount } = m;
  // O resumo não traz taxas contratuais; a ordem conhecida põe cheque especial e atraso
  // (jurosConta) antes de empréstimo (jurosEmprestimo), qualquer que seja o valor em reais.
  const credit = ['jurosConta', 'jurosEmprestimo']
    .map(id => debt.cost?.byNature.find(row => row.id === id && row.total > 0)).find(Boolean);
  const covered = months.filter(row => row.result != null).length;
  const gap = result.unclassifiedIncome === 0 && result.regularIncome != null ? result.expense - result.regularIncome : null;
  const { reserve } = health;
  const target = reserve.value != null && reserve.value < 1 ? 1 : reserve.reference.min;
  const reserveGap = reserve.value != null && reserve.status === 'below'
    ? Math.round(target * reserve.denominator - reserve.numerator) : null;
  return [
    credit && wealth.debt !== 0 && t('priorityCredit', { name: t('insights:money.components.' + credit.id), amount: amount(credit.total) }),
    covered && gap != null && gap > 0 && t('priorityIncome', { amount: amount(Math.round(gap / covered)) }),
    reserveGap != null && reserveGap > 0 && t(target === 1 ? 'priorityFirstMonth' : 'priorityReserve', { amount: amount(reserveGap), target }),
  ].filter(Boolean);
}

module.exports = { payrollSections, expenseSections, closingSections, nextNumbers };
