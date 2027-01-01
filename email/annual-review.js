'use strict';
// @ts-check

const { createLocaleContext } = require('../lib/i18n.js');
const { fold } = require('../lib/text.js');
const { addMonths } = require('../lib/dates.js');
const { validateReading } = require('../integrations/llm/validate-reading.js');
const { createRenderers, getTheme, esc } = require('./theme.js');
const { monthName } = require('./localize.js');
const { createEmailDocument } = require('./document.js');
const { payrollSections, expenseSections, closingSections, nextNumbers } = require('./annual-review-sections.js');

const PT = createLocaleContext('pt-BR');
/** @typedef {ReturnType<typeof import('../actual/resumo-anual.js').readAnnualSummary>} AnnualSummary */
/**
 * @typedef {{heading:string, scope?:string, rows?:string[][], columns?:string[], lines?:string[],
 * intro?:string[], note?:string, html?:string, before?:string, statuses?:string[],
 * chartRows?:boolean, signedColumns?:number[], wrapAmounts?:boolean, cellColors?:(string|null)[][],
 * link?:{path:string,label:string}, boldRows?:number[], indentRows?:number[]}} AnnualSection
 */
const nbsp = text => text.replaceAll(' ', '\u00a0');
const coveredMonths = summary => summary.months.filter(item => item.result != null);

function helpers(theme, context, publicUrl = '') {
  const r = createRenderers(theme, { context, publicUrl });
  const t = (key, values = {}) => context.t(key.includes(':') ? key : 'annualReview:' + key, values);
  const amount = value => value == null ? '—' : nbsp(r.formatters.fmtPlain(value));
  const signed = value => (value > 0 ? '+' : '') + amount(value);
  const decimal = (value, places = 2) => r.formatters.fmtDecimal(value, places);
  const decimalMax = (value, places = 1) => Number(value)
    .toLocaleString(context.formatLocale || 'pt-BR', { maximumFractionDigits: places });
  const pct = (value, places = 1) => {
    if (value == null) return '—';
    const digits = decimal(Math.abs(value) * 100, places);
    const zero = /^0([.,]0+)?$/.test(digits);
    return (value < 0 && !zero ? '−' : '') + digits + '%';
  };
  const signedPct = (value, places = 0) => {
    if (value == null) return '—';
    const digits = decimal(Math.abs(value) * 100, places);
    const zero = /^0([.,]0+)?$/.test(digits);
    return (zero ? '' : value < 0 ? '−' : '+') + digits + '%';
  };
  const month = iso => iso ? monthName(context, iso.slice(5, 7), 'short') + '/' + iso.slice(0, 4) : '—';
  const name = value => {
    if (value === 'uncategorized') return t('spending:category.uncategorized');
    if (value === 'payroll_deductions') return t('executive:destino.payslip');
    return value;
  };
  const link = (key, path, values = {}) => publicUrl ? { path, label: t('links.' + key, values) } : undefined;
  return { r, t, amount, signed, decimal, decimalMax, pct, signedPct, month, name, link };
}

function resultHeading(result, t, coverage) {
  const kind = result > 0 ? 'surplus' : result < 0 ? 'deficit' : 'balanced';
  return t(coverage.startReason || coverage.endReason ? kind + 'Partial' : kind);
}

function resultCopy(summary, m) {
  const { result } = summary;
  const { t, amount } = m;
  return {
    flow: t('resultFlow', { income: amount(result.income), expense: amount(result.expense) }),
    cash: t(result.cash > 0 ? 'cashLeft' : result.cash < 0 ? 'cashMissing' : 'cashEven',
      { cash: amount(Math.abs(result.cash)) }) + (result.consignadoSemComposicao ? ' ' + t('cashUnclassified', {
      amount: amount(result.consignadoSemComposicao),
    }) : ''),
  };
}

function reportPeriod(summary, m, from = summary.coverage.from) {
  const date = iso => nbsp(m.r.formatters.formatDate(iso));
  return m.t('reportPeriod', { from: date(from ?? `${summary.year}-01-01`), to: date(summary.through) });
}

function semesterFacts(months, { t, month, amount, signed }) {
  const halves = [months.filter(row => row.month.slice(5) <= '06'), months.filter(row => row.month.slice(5) > '06')];
  const subtotal = halves.flatMap((rows, index) => rows.length ? [t(index ? 'secondHalfFact' : 'firstHalfFact', {
    from: month(rows[0].month), to: month(rows.at(-1).month), count: rows.length,
    expense: amount(rows.reduce((sum, row) => sum + row.expense, 0)),
    result: signed(rows.reduce((sum, row) => sum + row.result, 0)),
  })] : []);
  const first = months[0];
  const last = months.at(-1);
  return [...subtotal, ...(first !== last ? [t('endpointFact', {
    first: month(first.month), last: month(last.month), before: signed(first.cash), after: signed(last.cash),
  })] : [])];
}

function trendGroups(months) {
  const groups = [];
  for (const row of months) {
    const group = groups.at(-1);
    const last = group?.rows.at(-1);
    const previous = last && row.month === addMonths(last.month + '-01', 1).slice(0, 7) ? last : null;
    const result = Math.sign(row.result);
    const cash = Math.sign(row.cash);
    if (previous && result === group.result && cash === group.cash) {
      group.rows.push(row);
    } else {
      groups.push({ result, cash, rows: [row], previous });
    }
  }
  return groups;
}

function trendFacts(months, m) {
  const { t, month, signed } = m;
  const states = { '-1': 'negative', 0: 'zero', 1: 'positive' };
  const groups = trendGroups(months).flatMap(({ result, cash, rows, previous }) => {
    const first = rows[0];
    const last = rows.at(-1);
    const period = first === last ? month(first.month) : t('trendRange', { from: month(first.month), to: month(last.month) });
    const months = rows.map(row => t('trendMonth', { month: month(row.month), result: signed(row.result), cash: signed(row.cash) }));
    const change = previous ? t('trendChange', {
      from: month(previous.month), to: month(first.month),
      result: signed(first.result - previous.result), cash: signed(first.cash - previous.cash),
    }) : null;
    return [change, t('trendGroup', {
      period, resultState: t('trendResult.' + states[result]), cashState: t('trendState.' + states[cash]),
      result: signed(rows.reduce((sum, row) => sum + row.result, 0)),
      cash: signed(rows.reduce((sum, row) => sum + row.cash, 0)), months: months.join(' · '),
    })].filter(Boolean);
  });
  return [...groups, ...semesterFacts(months, m)];
}

function readingFacts(summary, m) {
  const { result, debt, expenses } = summary;
  if (result.result == null) return { overview: [], trends: [], source: '' };
  const { t, amount, signed, month } = m;
  const { flow, cash } = resultCopy(summary, m);
  const biggest = expenses.groups.reduce((max, row) => row.total > (max?.total ?? 0) ? row : max, null);
  const months = coveredMonths(summary);
  const overview = [
    t('readingResult', { result: resultHeading(result.result, t, summary.coverage), amount: signed(result.result) }),
    flow + '.', cash,
    ...(biggest ? [t('readingExpense', { name: m.name(biggest.name), amount: amount(biggest.total) })] : []),
    ...(debt.cost?.total > 0 ? [t('readingCost', { amount: amount(debt.cost.total) })] : []),
  ];
  const trends = trendFacts(months, m);
  const monthly = months.map(row => t('monthlyFact', { month: month(row.month), income: amount(row.income),
    expense: amount(row.expense), result: signed(row.result), cash: signed(row.cash) }));
  return { overview, trends, source: [...overview, reportPeriod(summary, m), ...trends, ...monthly].join('\n') };
}

/** @param {AnnualSummary} summary @param {typeof PT} [context] */
function annualReadingFacts(summary, context = PT) {
  return readingFacts(summary, helpers(getTheme(), context)).source;
}

/** @param {AnnualSummary} summary @param {ReturnType<typeof helpers>} m */
function topSections(summary, m) {
  const { r, t, signed, amount, pct, month } = m;
  const { result, payroll, health, wealth, debt, coverage } = summary;
  // Do primeiro ao último valor, inclusive reduções: o destaque é o ganho líquido do ano. Zero é mês sem a rubrica.
  const baseValues = (payroll.raises ?? []).filter(row => fold(row.component) === 'salario base')
    .flatMap(row => [row.from, row.to]).filter(value => value > 0);
  const [from] = baseValues;
  const to = baseValues.at(-1);
  const raise = to > from ? { from, to } : null;
  const { cash, flow } = resultCopy(summary, m);
  const heading = resultHeading(result.result, t, coverage);
  const serviceMonths = debt.months.map(month);
  const first = summary.months.findIndex(row => row.month === debt.months[0]);
  const last = summary.months.findIndex(row => row.month === debt.months.at(-1));
  const serviceRange = serviceMonths.length > 1 && last - first + 1 === serviceMonths.length
    ? serviceMonths[0] + ' → ' + serviceMonths.at(-1) : serviceMonths.join(' · ');
  const notes = [
    health.contributions.value == null ? null : [t('health.contributions'), pct(health.contributions.value), t('contributionContext')],
    wealth.closing == null ? null : [t(wealth.unquotedAccounts.length ? 'partialWealth' : 'executive:kpi.netWorth'),
      amount(wealth.closing), wealth.change == null ? month(wealth.closingMonth)
        : t('wealthDelta', { change: signed(wealth.change), month: month(wealth.openingMonth) })],
    health.debtService.value == null ? null : [t('health.debtService'), pct(health.debtService.value),
      serviceRange],
    debt.overdraftDays == null ? null : [t('email:overdraft.title'),
      t(debt.overdraftDays === 1 ? 'common:schedule.days_one' : 'common:schedule.days_other', { value: debt.overdraftDays }),
      coverage?.days == null ? '' : t('overdraftPeriod', { total: coverage.days })],
  ].filter(row => row !== null);
  const cards = notes.map(([label, value, sublabel]) => ({
    label, value: esc(value), sublabel: esc(sublabel || '\u00a0'), color: r.theme.accent.blue,
  }));
  const raiseLine = raise && t('raiseLine', { from: amount(raise.from), to: amount(raise.to),
    change: signed(raise.to - raise.from), pct: pct((raise.to - raise.from) / raise.from) });
  return [
    raise && { heading: t('raise'), lines: [raiseLine],
      html: `<div>${r.pill(t('raise'), 'warn', { glyph: '' })}<p style="margin:6px 0 0;color:${r.theme.text.secondary}">${esc(raiseLine)}</p></div>` },
    { heading, lines: [signed(result.result), flow, cash],
      html: r.renderHero({ eyebrow: heading, value: esc(signed(result.result)), contextHtml: esc(flow), note: cash }) },
    cards.length && { heading: '', lines: notes.map(row => row.filter(Boolean).join(' · ')),
      html: [cards.slice(0, 2), cards.slice(2)].filter(row => row.length).map(row => r.renderKpiRow(row))
        .join('<div style="height:12px"></div>') },
  ].filter(Boolean);
}

function incomeSection(summary, m) {
  const { t, amount, signed, r } = m;
  const { income, expense, aportes, consignadoPrincipal, consignadoSemComposicao, cash } = summary.result;
  const { theme } = r;
  const uses = [['expense', expense, theme.seg.guilt], ['forecast:compare.row.contributions', aportes, theme.seg.other],
    ['principal', consignadoPrincipal, theme.accent.slate], ['unclassifiedPrincipal', consignadoSemComposicao, theme.progressBg]]
    .filter(([key, value]) => key === 'expense' || value);
  const total = Math.max(income, uses.reduce((sum, [, value]) => sum + Math.max(0, value), 0));
  const segments = [...uses, ['cash', Math.max(0, cash), theme.success.accent]].filter(([, value]) => value > 0);
  const bar = total > 0 ? stackedBar(segments.map(([, value, color]) => [value / total, color])) : '';
  return { heading: t('incomeUse'), scope: amount(income), before: bar,
    rows: [...uses.map(([key, value]) => [t(key), amount(value)]),
      [t(cash < 0 ? 'missing' : 'left'), signed(cash)]], note: t('incomeUseNote') };
}

function stackedBar(segments) {
  if (!segments.length) return '';
  return '<table width="100%" cellpadding="0" cellspacing="0" role="presentation" aria-hidden="true"><tr>'
    + segments.map(([share, color]) => `<td style="background:${color};height:8px;width:${share * 100}%"></td>`).join('')
    + '</tr></table>';
}

/** @param {AnnualSummary} summary @param {ReturnType<typeof helpers>} m */
function monthSection(summary, m) {
  const { t, r, month, amount, signed } = m;
  const months = coveredMonths(summary);
  const scale = Math.max(1, ...months.flatMap(row => [row.income, row.expense]));
  const { theme } = r;
  const bars = months.map(row => {
    const bar = (value, color) => `<span style="display:inline-block;vertical-align:bottom;width:38%;height:${Math.max(0, value) / scale * 64}px;background:${color}"></span>`;
    return `<td align="center" valign="bottom">${bar(row.income, theme.accent.blue)} ${bar(row.expense, theme.seg.guilt)}</td>`;
  }).join('');
  const labels = months.map(row => `<td align="center" style="color:${theme.text.muted};font-size:10px">${esc(month(row.month).split('/')[0])}</td>`).join('');
  const before = `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" aria-hidden="true" style="table-layout:fixed"><tr style="height:64px">${bars}</tr><tr>${labels}</tr></table>`
    + r.renderLegend([{ label: t('spending:text.income'), color: theme.accent.blue }, { label: t('expense'), color: theme.seg.guilt }]);
  return { heading: t('byMonth'), scope: t('positiveMonths', { value: months.filter(row => row.result > 0).length, total: months.length }),
    columns: [t('big4:ytd.month'), t('spending:text.income'), t('expense'), t('spending:text.result'), t('cash')],
    before, signedColumns: [3, 4], wrapAmounts: true,
    rows: months.map(row => [month(row.month), amount(row.income), amount(row.expense), signed(row.result), signed(row.cash)]) };
}

/** @param {AnnualSection} section @param {ReturnType<typeof createRenderers>} r */
function tableHtml(section, r) {
  if (section.chartRows || !section.rows?.length) return '';
  if (!section.columns) return section.rows.map(([label, value]) => r.renderKvRow({ label, value: esc(value) })).join('');
  const { theme } = r;
  const header = section.columns.map((label, index) =>
    `<th scope="col" style="padding:${index ? '5px 0 5px 4px' : '5px 0'};text-align:${index ? 'right' : 'left'};color:${theme.text.muted}">${esc(label)}</th>`).join('');
  const boldRows = new Set(section.boldRows ?? []);
  const indentRows = new Set(section.indentRows ?? []);
  const body = section.rows.map((row, i) => {
    const cells = row.map((cell, j) => {
      const customColor = section.cellColors?.[i]?.[j];
      let content = esc(section.wrapAmounts && j ? cell.replaceAll('\u00a0', ' ') : cell);
      if (section.statuses && j === row.length - 1) content = r.pill(cell, section.statuses[i], { glyph: '' });
      const align = j ? 'right' : 'left';
      const pad = j ? '5px 0 5px 4px' : `5px 3px 5px ${indentRows.has(i) ? 8 : 0}px`;
      const color = customColor || (section.signedColumns?.includes(j) && cell.startsWith('−') ? theme.valNeg : theme.text.primary);
      return `<td style="padding:${pad};text-align:${align};color:${esc(color)};font-variant-numeric:tabular-nums;${j && !section.wrapAmounts ? 'white-space:nowrap;' : ''}">${content}</td>`;
    }).join('');
    return `<tr${boldRows.has(i) ? ` style="font-weight:bold;background:${theme.mutedAlt}"` : ''}>${cells}</tr>`;
  }).join('');
  return `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:11px"><tr>${header}</tr>${body}</table>`;
}

function workTripSections(trips, { t, amount, signed }) {
  if (!trips?.hasActivity) return [];
  return [{ heading: t('executive:workTrips.title'), rows: [
    [t('executive:workTrips.allowance'), amount(trips.allowance)],
    [t('executive:workTrips.reimbursement'), amount(trips.reimbursement)],
    [t('executive:workTrips.expense'), amount(trips.grossExpense)],
    [t('workTripBalance'), signed(trips.balance)],
  ] }];
}

/** @param {AnnualSection} section @param {ReturnType<typeof createRenderers>} r */
function renderSection(section, r) {
  if (section.html) return section.html;
  const paragraphs = lines => (lines ?? []).map(line =>
    `<p style="margin:0 0 6px;color:${r.theme.text.primary};font-size:14px;line-height:1.5">${esc(line)}</p>`).join('');
  const note = section.note ? `<p style="color:${r.theme.text.muted};margin:8px 0 0;font-size:12px">${esc(section.note)}</p>` : '';
  return r.sectionCard({ title: section.heading, scope: section.scope, link: section.link,
    content: paragraphs(section.intro) + (section.before ?? '') + tableHtml(section, r) + paragraphs(section.lines) + note });
}

/** @param {AnnualSection} section @param {string} publicUrl */
function textSection(section, publicUrl) {
  return { heading: section.heading, lines: [
    ...(section.scope ? [section.scope] : []),
    ...(section.intro ?? []),
    ...(section.columns ? [section.columns.join(' · ')] : []),
    ...(section.rows ?? []).map(row => row.join(' · ')), ...(section.lines ?? []),
    ...(section.note ? [section.note] : []),
    ...(section.link ? [`${section.link.label}: ${publicUrl}${section.link.path}`] : []),
  ] };
}

/**
 * @param {AnnualSummary} summary
 * @param {ReturnType<typeof getTheme>} [theme]
 * @param {{context?: typeof PT, reading?: string|null, previous?: AnnualSummary|null, publicUrl?: string}} [options]
 */
function buildAnnualReviewDocument(summary, theme = getTheme(), { context = PT, reading = null, previous = null, publicUrl = '' } = {}) {
  const m = helpers(theme, context, publicUrl);
  const { r, t, month, amount, signed } = m;
  const { year, coverage, through, result } = summary;
  const reportName = t('title');
  const title = t('subject', { year });
  const preheader = t('preheader');
  const period = coverage.endReason ? t('preview', { year, date: nbsp(r.formatters.formatDate(through)) })
    : reportPeriod(summary, m, `${year}-01-01`);
  const facts = readingFacts(summary, m);
  const checked = validateReading(reading, facts.source, { locale: context.locale });
  const narrative = checked.ok ? checked.text : facts.overview.join(' ');
  /** @type {AnnualSection[]} */
  const sections = [
    ...(coverage.startReason === 'year_started_late' ? [{ heading: t('coverage'), lines: [t('starts', { month: month(coverage.from) })] }] : []),
    ...(result.result == null ? [{ heading: t('empty'), lines: [t('emptyNote')] }] : [
      ...topSections(summary, m),
      { heading: t('reading'), scope: coverage.startReason || coverage.endReason ? reportPeriod(summary, m) : undefined,
        intro: [narrative], lines: facts.trends },
      incomeSection(summary, m), monthSection(summary, m),
    ]),
    ...payrollSections(summary, m), ...expenseSections(summary, m),
    ...workTripSections(summary.workTrips, m), ...closingSections(summary, m),
  ];
  if (result.result != null && previous?.year === year - 1 && previous.result.result != null) {
    sections.push({ heading: t('previous', { year: previous.year }), scope: reportPeriod(previous, m), rows: [
      [t('spending:text.income'), amount(previous.result.income)], [t('expense'), amount(previous.result.expense)],
      [t('spending:text.result'), signed(previous.result.result)],
    ] });
  }
  const priorities = nextNumbers(summary, m);
  if (priorities.length) sections.push({ heading: t('next', { year: year + 1 }), lines: priorities,
    link: m.link('forecast', '/forecast') });
  const reportLink = m.link('report', `/relatorios?month=${through.slice(0, 7)}`, { year });
  const note = t('footer');
  const html = r.renderEmailWrapper({ title, preheader, lang: context.locale, blocks: [
    r.renderCompactHeader({ reportName, period }),
    ...sections.map(section => renderSection(section, r)),
    r.renderLinks(reportLink ? [reportLink] : []),
    r.renderFooter({ extraNote: note }),
  ] });
  const text = [title, preheader, period,
    ...sections.map(section => textSection(section, publicUrl)).map(section => [section.heading, ...section.lines].filter(Boolean).join('\n')),
    reportLink && `${reportLink.label}: ${publicUrl}${reportLink.path}`,
    note,
  ].filter(Boolean).join('\n\n');
  return createEmailDocument({ subject: title, preheader, html, text });
}

/** @param {AnnualSummary} summary @param {typeof PT} [context] */
async function generateAnnualReviewReading(summary, context = PT) {
  const facts = annualReadingFacts(summary, context);
  if (!facts) return null;
  const { generateReading } = require('../integrations/llm/index.js');
  return (await generateReading('annual', facts, context)).reading;
}

module.exports = { buildAnnualReviewDocument, annualReadingFacts, generateAnnualReviewReading };
