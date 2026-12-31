'use strict';
// @ts-check

const { esc } = require('./theme.js');
const { fold } = require('../lib/text.js');

function payrollSections({ payroll, result, months }, m) {
  const { t, amount, signed, pct, month, r } = m;
  const { start, finish, raises, realGain, bridge, receivedByType } = payroll;
  const changes = (raises ?? []).map(row => [month(row.month) + ' · ' + row.component,
    amount(row.from), amount(row.to), signed(row.to - row.from)]);
  const salary = start ? [t('fixedPayLine', { from: amount(start.gross), to: amount(finish.gross),
    start: month(start.month), end: month(finish.month) })] : [];
  if (realGain.value != null) salary.push(t('realGainLine', { gain: pct(realGain.value),
    ipca: pct(realGain.ipcaRate), ipcaMonth: month(realGain.ipcaMonth), start: month(realGain.from), end: month(realGain.to) }));
  const payment = type => t(type === 'taxRefund' ? 'taxRefund' : 'holerite:payslip.types.' + type);
  const paymentTotal = receivedByType?.reduce((sum, row) => sum + row.amount, 0);
  const calibrated = result.unclassifiedIncome === 0 && result.regularIncome != null;
  const observed = months.filter(row => row.result != null).length;
  const hasBridge = bridge.destinations && (bridge.gross || bridge.cash || Object.values(bridge.destinations).some(Boolean));
  return [
    (salary.length || changes.length) && { heading: t('payroll'), intro: salary,
      columns: changes.length ? [t('change'), t('pergunte:block.columns.antes'), t('pergunte:block.columns.depois'), t('agendamentos:detail.perMonth')] : null, rows: changes },
    hasBridge && { heading: t(bridge.gross > 0 ? 'raiseUse' : 'fixedPayChange'), scope: `${month(bridge.from)} → ${month(bridge.to)}`, rows: [
      [t('grossChange'), signed(bridge.gross)],
      ...Object.entries(bridge.destinations).map(([key, value]) => [t('deduction.' + key), signed(-value)]),
      [t('netChange'), signed(bridge.cash)],
    ], note: bridge.creditAdjustment ? t('bridgeNote', { amount: signed(-bridge.creditAdjustment) }) : '' },
    receivedByType && { heading: t('payrollReceived'), scope: amount(paymentTotal), rows: receivedByType.map(row => [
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

function expenseSections({ expenses, months, year }, m) {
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
      link: m.link('categories', `/relatorios?month=${year}-12#rel-grade`) },
  ].filter(section => section.rows.length);
}

function budgetSections({ budget }, m) {
  const { t, amount, signed, name } = m;
  const { income, expense } = budget;
  const compared = [income, expense].filter(row => row.actual != null);
  if (!compared.length) return [];
  const excess = row => row.actual - row.comparisonLimit;
  const columns = [t('budgetItem'), t('relatorios:chart.budgeted'), t('relatorios:chart.realized'), t('pergunte:block.columns.diferenca')];
  const row = (label, item) => [label, amount(item.budgeted), amount(item.actual), signed(excess(item))];
  const overruns = expense.groups.flatMap(group => group.categories).filter(item => excess(item) > 0)
    .sort((a, b) => excess(b) - excess(a)).slice(0, 5);
  return [
    { heading: t('budget'), scope: expense.monthsWithin == null ? '' : t('withinMonths', {
      value: expense.monthsWithin, total: expense.monthsCompared,
    }), columns, rows: [
      ...(income.actual == null ? [] : [row(t('spending:text.income'), income)]),
      ...(expense.actual == null ? [] : [row(t('expense'), expense)]),
    ], note: t('budgetNote') },
    ...[ [income, 'budgetIncomeGroups'], [expense, 'budgetExpenseGroups'] ].flatMap(([item, key]) => {
      const groupRows = item.groups.filter(group => (group.budgeted ?? 0) !== 0 || (group.actual ?? 0) !== 0)
        .map(group => row(name(group.name), group));
      return groupRows.length ? [{ heading: t(key), columns, rows: groupRows }] : [];
    }),
    ...(overruns.length ? [{ heading: t('overruns'), columns, rows: overruns.map(item => row(name(item.name), item)) }] : []),
  ];
}

function healthSection(health, m) {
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
  return { heading: t('healthTitle'), scope: t('healthCount', {
    value: indicators.filter(([, item]) => item.status === 'within').length, total: indicators.length,
  }), columns: [t('period:mercado.indicator'), t('period:mercado.value'), t('common:states.reference'), t('morning:table.situation')], rows, note: t('referenceNote'),
  statuses: indicators.map(([key, item]) => item.status === 'within' || (key === 'contributions' && item.status === 'above')
    ? 'ok' : item.status === 'unavailable' ? 'mute' : 'warn') };
}

function wealthSection(wealth, m) {
  const { t, amount, signed, month } = m;
  const rows = [
    ...(wealth.closing == null ? [] : [[t(wealth.unquotedAccounts.length ? 'partialWealth' : 'executive:kpi.netWorth'), amount(wealth.closing)]]),
    ...wealth.classes.filter(row => row.change != null).map(row => [t('wealthClass.' + row.classification), signed(row.change)]),
    ...(wealth.transfersToExcluded ? [[t('wealthTransfers'), signed(wealth.transfersToExcluded)]] : []),
    ...(wealth.change == null ? [] : [[t('period:mercado.change'), signed(wealth.change)]]),
  ];
  const warnings = wealth.unquotedAccounts.map(name => t('unquoted', { name }));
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
    result.result > 0 && t('winResult', { amount: amount(result.result) }),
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
    healthSection(health, m), wealthSection(wealth, m), transferSection(transfers, m),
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
