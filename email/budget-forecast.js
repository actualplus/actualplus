'use strict';
// @ts-check
// Email: Análise de Orçamento & Forecast Mensal
// Enviado no dia 1 do mês via pipeline (ou sob demanda via --force-budget-email).
// Dados vindos de fetchBudgetForecastData() em actual/forecast.js.

const { getTheme, createRenderers, createFormatters, FS, FW, LH, WRAP, fmt, esc } = require('./theme.js');
const { createEmailDocument, renderTextDocument }     = require('./document.js');
const { send }                                         = require('./transport.js');
const { makeT, monthName } = require('./localize.js');
const { resolveEmailContext } = require('./period.js');
const { forecastMonthBreakdown } = require('../actual/forecast.js');

function _forecastHelpers(context) {
  const f = createFormatters(context);
  return {
    context,
    t: makeT(context, 'emailForecast'),
    f,
    fmt: f.fmt,
    fmtPlain: f.fmtPlain,
  };
}

/** `buildX(data, theme, opts)` novo; `buildX(data, opts)` legado dos testes. */
function _forecastArgs(themeOrOptions, maybeOptions) {
  if (themeOrOptions && themeOrOptions.body && themeOrOptions.text) {
    return { theme: themeOrOptions, options: maybeOptions || {} };
  }
  return { theme: getTheme(), options: themeOrOptions || {} };
}

const FORECAST_PREHEADER = 'Margem esperada, riscos e comparação com o gasto habitual.';

const _isEnvelope = data => data?.budgetMode === 'envelope';

const _amountOrUnavailable = (value, m = _forecastHelpers(null)) => value == null ? '—' : m.fmt(value);

const _median = (/** @type {number[]} */ values) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};

// Sinal colado ao valor, como em todo e-mail ("−R$ 1.234,56"): o espaço de
// "− R$ 1.234,56" separava o menos do número numa quebra de linha.
const _signedHtml = (/** @type {number} */ value, m = _forecastHelpers(null)) =>
  `${value >= 0 ? '+' : '−'}${m.fmt(Math.abs(value))}`;

/** Cor de um valor assinado: zero sem cor. */
const _signColor = (t, value, negative) => (value === 0 ? t.text.primary : value < 0 ? negative : t.valPos);

const _plainAmount = (/** @type {number} */ value, m = _forecastHelpers(null)) =>
  m.fmt(Math.abs(value)).replaceAll('&nbsp;', ' ').replaceAll('\u00a0', ' ');

const _signedText = (/** @type {number} */ value, m = _forecastHelpers(null)) =>
  `${value >= 0 ? '+' : '−'}${_plainAmount(value, m)}`;

function _monthLabel(data, /** @type {number} */ yearMonth, m = _forecastHelpers(null),
  withYear = data.fcCrossesYear) {
  if (m.context) {
    const month = monthName(m.context, yearMonth % 100, 'short');
    return withYear
      ? `${month}/${String(Math.floor(yearMonth / 100) % 100).padStart(2, '0')}`
      : month;
  }
  if (withYear) {
    return `${data.MONTH_ABR[yearMonth % 100]}/${String(Math.floor(yearMonth / 100) % 100).padStart(2, '0')}`;
  }
  return data.MONTH_ABR[yearMonth % 100] || String(yearMonth);
}

function _forecastContribution(data, /** @type {number} */ forecastMonth) {
  return (data.investSavCats || []).reduce(
    (sum, category) => sum + (data.catData[category.id]?.fc?.[forecastMonth] || 0),
    0,
  );
}

const PT_MONTH_ABBR = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** Rótulos de período vêm do servidor com MONTH_ABR em pt-BR; no inglês troca só
 * as abreviações, preservando formato e ano. No pt-BR devolve o texto original. */
function _localizedPeriodLabel(label, m) {
  if (m.context?.locale !== 'en') return label;
  return String(label || '').replace(/\b(Jan|Fev|Mar|Abr|Mai|Jun|Jul|Ago|Set|Out|Nov|Dez)\b/g,
    abbr => monthName(m.context, PT_MONTH_ABBR.indexOf(abbr) + 1, 'short'));
}

/** A margem soma os meses dos totais (sem o mês em curso), com o período deles. */
function _margin(data, months, m) {
  const start = data.inicioTotais || 0;
  const period = _localizedPeriodLabel(data.totalLabel || data.fcLabel, m);
  return {
    value: months.slice(start).reduce((sum, month) => sum + month.balance, 0),
    period,
    context: start
      ? m.t('hero.currentOut', '{{period}} · sem o mês em curso', { period }) : period,
  };
}

/** Meses da projeção com a MESMA decomposição da web: despesa operacional,
 *  resultado, aportes e demais transferências. Só a variação de caixa soma os
 *  dois últimos; o resultado é receita − despesa. */
function _forecastMonths(data, m = _forecastHelpers(null)) {
  return data.fcMonths.map(forecastMonth => {
    const breakdown = forecastMonthBreakdown({
      income: data.incFcHybrid[forecastMonth] || 0,
      expense: data.totExpFcHybrid[forecastMonth] || 0,
      contributions: _forecastContribution(data, forecastMonth),
      transfers: data.transferencias?.[forecastMonth] ?? 0,
    });
    const funded = data.fundedExpenses?.[forecastMonth] ?? null;
    // Envelope: Projetado, Capacidade e Gap cobrem o mesmo conjunto de
    // categorias — operacional + aportes. O gap é derivado daqui, e não de um
    // `fundingGap` de snapshot antigo, para tela e e-mail publicarem o mesmo
    // número (ver o teste de paridade).
    const projected = breakdown.expense + breakdown.contributions;
    return {
      forecastMonth,
      label: data.inicioTotais && forecastMonth === data.currentMo
        ? m.t('projection.current', '{{month}} · em curso', { month: _monthLabel(data, forecastMonth, m) })
        : _monthLabel(data, forecastMonth, m),
      income: breakdown.income,
      expense: breakdown.expense,
      contributions: breakdown.contributions,
      transfers: breakdown.transfers,
      balance: breakdown.saldo,
      cashVariation: breakdown.cashVariation,
      projected,
      funded,
      gap: funded == null ? null : projected - funded,
      fundingReason: data.fundingReason?.[forecastMonth] || null,
      toBudget: data.toBudget?.[forecastMonth] ?? null,
    };
  });
}

function _fundingUnavailableText(reason, m = _forecastHelpers(null)) {
  if (reason === 'future_funding_not_defined') return m.t('funding.monthly', 'definida mês a mês');
  if (reason === 'envelope_overallocated') return m.t('funding.overallocated', 'indisponível por sobrealocação');
  if (reason === 'not_live_forecast') return m.t('funding.notLive', 'indisponível fora da projeção corrente');
  return m.t('funding.unavailable', 'indisponível');
}

/** @param {number|null|undefined} toBudget @param {any} m @returns {string} */
function _toBudgetStatus(toBudget, m = _forecastHelpers(null)) {
  if (toBudget == null) return m.t('toBudget.unavailable', 'snapshot indisponível');
  if (toBudget < 0) return m.t('toBudget.overallocated', 'sobrealocado');
  if (toBudget === 0) return m.t('toBudget.fullyAllocated', 'integralmente alocado');
  return m.t('toBudget.noEnvelope', 'ainda sem envelope');
}

/** Mês corrente da projeção: o do orçamento comparado por grupo. */
function _budgetMonth(data) {
  return data.currentMo ?? data.fcMonths[0];
}

function _groupSpendingGaps(data, m) {
  const budgetMonth = _budgetMonth(data);
  if (data.histMonths.length === 0 || !budgetMonth) return [];
  const scheduledByGroup = new Map(Object.entries(data.grpFcSched || {}));
  return data.expGrps.map(({ grp }) => {
    const historical = data.histMonths.map(
      month => data.grpHistActual[grp]?.[month] || 0,
    );
    const currentBudget = data.grpFcBgt[grp]?.[budgetMonth] || 0;
    const scheduled = _median(data.fcMonths.map(month => scheduledByGroup.get(grp)?.[month] || 0));
    const reference = Math.max(scheduled, Math.ceil(_median(historical) / 5000) * 5000);
    return {
      group: grp,
      reference,
      gap: reference - currentBudget,
    };
  }).sort((left, right) =>
    Math.abs(right.gap) - Math.abs(left.gap)
    || (m.context?.compare ?? ((a, b) => a.localeCompare(b, 'pt-BR')))(left.group, right.group),
  ).slice(0, 3);
}

function _topDivergences(data) {
  return data.divergences.filter(divergence => divergence.delta !== 0)
    .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))
    .slice(0, 5);
}

function _topFundingDivergences(data) {
  return (data.fundingDivergences || []).filter(divergence => divergence.gap !== 0)
    .sort((left, right) => Math.abs(right.gap) - Math.abs(left.gap))
    .slice(0, 5);
}

// Prioridades sintetiza; não repete a primeira linha da seção vizinha.
//
// Antes trazia (a) a maior divergência — que é literalmente a primeira linha de
// "Divergências", logo abaixo — e (b) a recomendação de topo, que é a primeira
// linha de "Recomendações por grupo". Dois dos três itens eram eco da seção
// dona, o que a lei do `.phead` chama de bug: "antes de criar um secundário,
// procure a seção dona".
//
// O que sobra é o veredito da margem e o aviso de sobrealocação do Envelope.
// A soma de TODAS as divergências ("N categorias projetam gastar acima do
// orçado") abre a própria seção de divergências (`_divergenceSummary`): é
// informação dela — a tabela mostra só as 5 maiores —, e aqui era o topo da
// mesma lista dito duas vezes.
function _priorityItems(data, projectedMargin, m = _forecastHelpers(null)) {
  const items = [];

  if (projectedMargin < 0) {
    const text = m.t('priority.deficit', 'A janela projetada fecha com déficit de {{amount}}.', { amount: _plainAmount(projectedMargin, m) });
    items.push({
      severity: 'bad',
      html: m.context
        ? m.t('priority.deficitHtml', 'A janela projetada fecha com déficit de {{amount}}.', { amount: `<strong>${m.fmt(Math.abs(projectedMargin))}</strong>` })
        : `A janela projetada fecha com déficit de <strong>${fmt(Math.abs(projectedMargin))}</strong>.`,
      text,
    });
  }

  const envelope = _isEnvelope(data);
  if (envelope) {
    const reference = data.fundingReferenceMonth;
    const reason = reference == null ? null : data.fundingReason?.[reference];
    const toBudget = reference == null ? null : data.toBudget?.[reference];
    if (reason === 'envelope_overallocated' && toBudget != null) {
      items.push({
        severity: 'bad',
        html: m.context
          ? m.t('priority.overallocatedHtml', 'A orçar está negativo em {{amount}}; a cobertura do mês não é confiável até corrigir a sobrealocação.', { amount: `<strong>${m.fmt(Math.abs(toBudget))}</strong>` })
          : `A orçar está negativo em <strong>${fmt(Math.abs(toBudget))}</strong>; a cobertura do mês não é confiável até corrigir a sobrealocação.`,
        text: m.t('priority.overallocated', 'A orçar está negativo em {{amount}}; a cobertura do mês não é confiável até corrigir a sobrealocação.', { amount: _plainAmount(toBudget, m) }),
      });
    }
  }
  return items;
}

function _groupGapText(gap, amount, m) {
  if (gap > 0) return m.t('groupGap.below', 'Orçado {{amount}} abaixo da referência', { amount });
  if (gap < 0) return m.t('groupGap.above', 'Orçado {{amount}} acima da referência', { amount });
  return m.t('groupGap.aligned', 'Orçado em linha com a referência');
}

function _groupGapMonthLabel(data, m) {
  const month = _budgetMonth(data);
  return month ? _monthLabel(data, month, m, true) : '';
}

function _groupGapTitle(groups, month, m) {
  return groups.length === 0
    ? m.t('groupGap.title', 'Orçamento e gasto habitual por grupo')
    : m.t('groupGap.titleMonth', 'Orçamento de {{month}} e gasto habitual por grupo', { month });
}

function _groupGapsHtml(t, r, groups, projectedMargin, { month, m }) {
  const title = _groupGapTitle(groups, month, m);
  if (groups.length === 0) {
    return r.sectionCard({ title, content: r.emptyState(m.t('groupGap.empty', 'Sem histórico para comparar.')) });
  }
  const rows = groups.map(({ group, reference, gap }, index) => {
    const status = _groupGapText(gap, m.fmt(gap), m);
    const tone = gap > 0 && projectedMargin < 0 ? 'warn' : 'mute';
    return `<div data-group-gap="${index + 1}" style="padding:${index === 0 ? '0' : '12px 0 0'}">
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
        <td style="${WRAP}font-size:${FS.small}px;color:${t.text.secondary};font-weight:${FW.bold}">${esc(group)}</td>
        <td style="font-size:${FS.small}px;color:${t.text.primary};font-weight:${FW.bold};text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap">${m.fmt(reference)}</td>
      </tr></table>
      <p style="margin:6px 0 10px">${r.pill(status, tone)}</p>
    </div>`;
  }).join('');
  return r.sectionCard({
    title,
    content: `${rows}<p style="margin:4px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${_groupGapNote(month, m)}</p>`,
  });
}

function _groupGapNote(month, m) {
  return m.t('groupGap.note', 'O orçado é o de {{month}}. A referência usa o maior entre o gasto típico dos meses anteriores, arredondado para cima em múltiplos de R$ 50, e o valor típico agendado por mês. O valor típico fica no meio quando os valores são colocados em ordem.', { month });
}

function _projectionHtml(t, r, months, envelope = false, m = _forecastHelpers(null)) {
  if (envelope) {
    return r.sectionCard({
      title: m.t('projection.envelopeTitle', 'Próximos meses · capacidade'),
      content: r.renderDataTable({
        columns: [
          { label: m.t('projection.month', 'Mês'), keepWords: true },
          { label: m.t('projection.projected', 'Projetado'), align: 'right', width: 104 },
          { label: m.t('projection.capacity', 'Capacidade'), align: 'right', width: 104 },
          { label: m.t('projection.gap', 'Gap'), align: 'right', width: 104 },
        ],
        rows: months.slice(0, 3).map(month => [
          month.label,
          { html: `<span style="color:${t.valOut};white-space:nowrap">${m.fmt(month.projected)}</span>` },
          { html: `<span style="color:${month.funded == null ? t.text.muted : t.valPos};white-space:nowrap">${_amountOrUnavailable(month.funded, m)}</span>` },
          { html: `<span style="color:${month.gap == null ? t.text.muted : month.gap > 0 ? t.valNeg : t.valPos};font-weight:${FW.bold};white-space:nowrap">${month.gap == null ? '—' : _signedHtml(month.gap, m)}</span>` },
        ]),
        note: m.t('projection.envelopeNote', 'Só o mês em andamento usa a capacidade registrada no Envelope. Nos meses futuros, a capacidade é definida mês a mês e não reutiliza carry-over.'),
        mobileColumns: [0, 3],
      }),
    });
  }
  return r.sectionCard({
    title: m.t('projection.title', 'Próximos meses'),
    content: r.renderDataTable({
      columns: [
        { label: m.t('projection.month', 'Mês'), keepWords: true },
        { label: m.t('projection.income', 'Receita'), align: 'right', width: 96 },
        { label: m.t('projection.expense', 'Despesa'), align: 'right', width: 96 },
        { label: m.t('projection.result', 'Resultado'), align: 'right', width: 96 },
        { label: m.t('projection.cashVariation', 'Variação de caixa'), align: 'right', width: 112 },
      ],
      rows: months.slice(0, 3).map(month => [
        month.label,
        { html: `<span style="color:${t.valPos};white-space:nowrap">${m.fmt(month.income)}</span>` },
        { html: `<span style="color:${t.valOut};white-space:nowrap">${m.fmt(month.expense)}</span>` },
        {
          html: `<span style="color:${_signColor(t, month.balance, t.valNeg)};font-weight:${FW.bold};white-space:nowrap">${_signedHtml(month.balance, m)}</span>`,
        },
        {
          html: `<span style="color:${_signColor(t, month.cashVariation, t.valOut)};white-space:nowrap">${_signedHtml(month.cashVariation, m)}</span>`,
        },
      ]),
      note: m.t('projection.note', 'Estimativa: vale o que está agendado; onde não há agendamento, o valor do meio dos meses anteriores (mediana). Receita fora das categorias recorrentes só entra pela mediana com 9 meses de histórico e valor em 80% deles.'),
      mobileColumns: [0, 3, 4],
    }),
  });
}

function _oneoffMonthLabels(oneoff, data, m) {
  return oneoff.occ.map(month => _monthLabel(data, month, m)).join(', ');
}

function _oneoffsHtml(t, r, data, m) {
  return r.sectionCard({
    title: m.t('oneoffs.title', 'Avulsos'),
    content: r.renderDataTable({
      columns: [
        { label: m.t('oneoffs.schedule', 'Agendamento'), keepWords: true },
        { label: m.t('oneoffs.months', 'Meses'), keepWords: true },
        { label: m.t('oneoffs.amount', 'Valor'), align: 'right', width: 104 },
        { label: m.t('oneoffs.category', 'Categoria'), keepWords: true },
      ],
      rows: data.oneoffs.slice(0, 5).map(oneoff => {
        const category = data.catById[oneoff.catId];
        const categoryHtml = category
          ? esc(category.cat)
          : `<span style="color:${t.warning.text}">${m.t('oneoffs.noCategory', 'Sem categoria')}</span>`;
        return [
          oneoff.name || '?',
          _oneoffMonthLabels(oneoff, data, m),
          {
            html: `<span style="color:${_signColor(t, oneoff.amt, t.valOut)};font-weight:${FW.bold};white-space:nowrap">${_signedHtml(oneoff.amt, m)}</span>`,
          },
          { html: categoryHtml },
        ];
      }),
      mobileColumns: [0, 2],
    }),
  });
}

/** Soma de TODAS as divergências acima do orçado (ou da capacidade), que abre a
 * seção: a tabela lista só as 5 maiores. @param {any} data
 * @returns {{html: string, text: string}|null} */
function _divergenceSummary(data, m) {
  const envelope = _isEnvelope(data);
  const risks = envelope
    ? (data.fundingDivergences || []).filter(divergence => divergence.gap > 0)
    : (data.divergences || []).filter(divergence => divergence.delta > 0);
  if (risks.length === 0) return null;
  const total = risks.reduce((sum, divergence) => sum + (envelope ? divergence.gap : divergence.delta), 0);
  return {
    html: m.context
      ? m.t('divergence.summaryHtml', '{{count}} categorias projetam gastar {{basis}}: {{amount}} no total.', {
        count: risks.length, basis: envelope ? m.t('divergence.aboveCapacity', 'acima da capacidade') : m.t('divergence.aboveBudget', 'acima do orçado'),
        amount: `<strong>${_signedHtml(total, m)}</strong>`,
      })
      : `${risks.length} ${risks.length === 1 ? 'categoria projeta' : 'categorias projetam'} gastar ${envelope ? 'acima da capacidade' : 'acima do orçado'}: <strong>${_signedHtml(total, m)}</strong> no total.`,
    text: m.t('divergence.summary', '{{count}} categorias projetam gastar {{basis}}: {{amount}} no total.', {
      count: risks.length, basis: envelope ? m.t('divergence.aboveCapacity', 'acima da capacidade') : m.t('divergence.aboveBudget', 'acima do orçado'),
      amount: _signedText(total, m),
    }),
  };
}

/** @param {any} t @param {any} data @returns {string} */
function _divergenceSummaryHtml(t, data, m) {
  const summary = _divergenceSummary(data, m);
  return summary
    ? `<p style="margin:0 0 10px;font-size:${FS.body}px;line-height:${LH.normal};color:${t.text.primary}">${summary.html}</p>`
    : '';
}

function _divergenceName(t, divergence, m) {
  return { html: `${esc(divergence.cat)}${divergence.isDriven
    ? ` <span style="color:${t.text.muted}">${m.t('divergence.scheduled', '(agendado)')}</span>`
    : ''}` };
}

function _gapCell(t, value, m) {
  const color = value > 0 ? t.valNeg : value < 0 ? t.valPos : t.text.muted;
  return { html: `<span style="color:${color};font-weight:${FW.bold};white-space:nowrap">${_signedHtml(value, m)}</span>` };
}

const _plainCell = (value, m) => ({ html: `<span style="white-space:nowrap">${m.fmt(value)}</span>` });

function _divergenceRow(t, divergence, envelope, m) {
  const [projected, reference, gap] = envelope
    ? [divergence.forecastTotal, divergence.fundingTotal, divergence.gap]
    : [divergence.fcTotal, divergence.bgtTotal, divergence.delta];
  return [_divergenceName(t, divergence, m), divergence.grp, _plainCell(projected, m),
    _plainCell(reference, m), _gapCell(t, gap, m)];
}

/** Acima e abaixo da referência não dividem a mesma lista: o título e o resumo
 * falam do que está acima. */
function _splitDivergences(data, divergences) {
  const key = _isEnvelope(data) ? 'gap' : 'delta';
  return {
    above: divergences.filter(divergence => divergence[key] > 0),
    below: divergences.filter(divergence => divergence[key] < 0),
  };
}

function _belowTitle(data, m) {
  return _isEnvelope(data)
    ? esc(m.t('divergence.belowCapacity', 'Abaixo da capacidade'))
    : esc(m.t('divergence.belowBudget', 'Abaixo do orçado'));
}

function _divergenceTables(t, r, data, divergences, m) {
  const envelope = _isEnvelope(data);
  const columns = [
    { label: m.t('divergence.category', 'Categoria'), keepWords: true },
    { label: m.t('divergence.group', 'Grupo'), keepWords: true },
    { label: envelope ? m.t('projection.projected', 'Projetado') : m.t('divergence.projection', 'Projeção'), align: 'right', width: 96 },
    { label: envelope ? m.t('projection.capacity', 'Capacidade') : m.t('divergence.budgeted', 'Orçado'), align: 'right', width: 96 },
    { label: envelope ? m.t('projection.gap', 'Gap') : m.t('divergence.delta', 'Δ'), align: 'right', width: 96 },
  ];
  const note = envelope
    ? m.t('divergence.fundingNote', 'Comparação restrita ao mês em andamento. Gap positivo indica despesa projetada sem capacidade correspondente.')
    : m.t('divergence.deltaNote', 'Δ positivo indica projeção acima do orçado.');
  const table = (rows, tableNote) => r.renderDataTable({
    columns, rows: rows.map(divergence => _divergenceRow(t, divergence, envelope, m)),
    note: tableNote, mobileColumns: [0, 4],
  });
  const { above, below } = _splitDivergences(data, divergences);
  if (above.length === 0 && below.length === 0) return table([], note);
  const belowHtml = below.length > 0
    ? `<p style="margin:14px 0 6px;font-size:${FS.body}px;font-weight:${FW.bold};color:${t.text.secondary}">${_belowTitle(data, m)}</p>${table(below, '')}`
    : '';
  return `${above.length > 0 ? table(above, note) : ''}${belowHtml}`;
}

function _divergencesHtml(t, r, data, divergences, m) {
  const envelope = _isEnvelope(data);
  return r.sectionCard({
    title: envelope
      ? m.t('divergence.fundingTitle', 'Maiores gaps de cobertura do mês')
      : m.t('divergence.title', 'Maiores divergências'),
    scope: _localizedPeriodLabel(envelope ? data.fundingDivergLabel : data.divergLabel, m),
    content: _divergenceSummaryHtml(t, data, m) + _divergenceTables(t, r, data, divergences, m),
  });
}

function _envelopeTransitionHtml(t, r, data, m) {
  const plan = data.inactiveTrackingPlan;
  if (!plan) return null;
  return r.sectionCard({
    title: m.t('transition.title', 'Transição para Envelope'),
    content: `<p style="margin:0;font-size:${FS.caption}px;line-height:1.55;color:${t.text.secondary}">${m.context
      ? m.t('transition.body', '{{title}} Há {{months}} meses entre {{first}} e {{last}}. Esses valores não financiam o Envelope e continuam guardados caso você volte ao modo anterior.', {
        title: `<strong style="color:${t.warning.text}">${m.t('transition.preserved', 'Plano Tracking preservado, mas inativo.')}</strong>`,
        months: plan.months, count: plan.months, first: esc(plan.firstMonth), last: esc(plan.lastMonth),
      })
      : `<strong style="color:${t.warning.text}">Plano Tracking preservado, mas inativo.</strong> Há ${plan.months} ${plan.months === 1 ? 'mês' : 'meses'} entre ${esc(plan.firstMonth)} e ${esc(plan.lastMonth)}. Esses valores não financiam o Envelope e continuam guardados caso você volte ao modo anterior.`}</p>`,
  });
}

/**
 * Builds the HTML email for the budget analysis + forecast report.
 * @param {object} data Return value of fetchBudgetForecastData()
 * @param {{ publicUrl?: string, preheader?: string }} [opts]
 * @returns {{ html: string, subject: string }}
 */
/** Sublabel de mediana — omitido quando a mediana coincide com a média, porque
 * aí ele reimprime o valor logo acima e não informa nada. Acontecia
 * na despesa média: "R$ X · mediana R$ X".
 * @param {number} media @param {number} mediana @returns {string|undefined} */
function _medianSublabel(media, mediana, m = _forecastHelpers(null)) {
  return media === mediana ? undefined : m.t('kpi.median', 'mediana {{amount}}', { amount: m.fmt(mediana) });
}

function buildBudgetForecastHtml(data, themeOrOptions = {}, maybeOptions = {}) {
  const { theme, options } = _forecastArgs(themeOrOptions, maybeOptions);
  const { publicUrl = '', preheader = null, context = null } = options;
  const m = _forecastHelpers(context);
  const t = theme;
  const r = createRenderers(t, { publicUrl, context });
  const envelope = _isEnvelope(data);
  const subject = envelope
    ? m.t('subject.envelope', 'Envelope e projeção — {{period}}', { period: _localizedPeriodLabel(data.fcLabel, m).toLowerCase() })
    : m.t('subject.tracking', 'Orçamento e projeção — {{period}}', { period: _localizedPeriodLabel(data.fcLabel, m).toLowerCase() });
  const forecastMonths = _forecastMonths(data, m);
  const margin = _margin(data, forecastMonths, m);
  const projectedMargin = margin.value;
  const historicalMargin = data.avgInc - data.totalAvgExp;
  const groups = envelope ? [] : _groupSpendingGaps(data, m);
  const priorities = _priorityItems(data, projectedMargin, m);
  const divergences = envelope ? _topFundingDivergences(data) : _topDivergences(data);
  const fundingMonth = forecastMonths.find(month => month.forecastMonth === data.fundingReferenceMonth) || null;
  const fundingPct = fundingMonth?.funded != null && fundingMonth.expense > 0
    ? Math.round(fundingMonth.funded / fundingMonth.expense * 100)
    : null;

  const blocks = [
    r.renderCompactHeader({ reportName: envelope ? m.t('header.envelope', 'Envelope e projeção') : m.t('header.tracking', 'Orçamento e projeção'), period: _localizedPeriodLabel(data.fcLabel, m) }),
    r.renderHero({
      eyebrow: envelope ? m.t('hero.envelope', 'Margem projetada · Envelope') : m.t('hero.tracking', 'Margem projetada'),
      value: _signedHtml(projectedMargin, m),
      contextHtml: `${esc(margin.context)} · ${envelope ? m.t('hero.envelopeContext', 'estimativa pelo histórico; capacidade mostrada à parte') : m.t('hero.trackingContext', 'agendamentos e histórico')}`,
    }),
    r.renderPriorityList(priorities),
    r.renderKpiRow(envelope ? [
      {
        label: m.t('kpi.monthExpense', 'Despesa do mês'),
        value: fundingMonth ? m.fmt(fundingMonth.expense) : '—',
        color: t.accent.blue,
        sublabel: fundingMonth?.label,
      },
      {
        label: m.t('kpi.monthCoverage', 'Cobertura do mês'),
        value: fundingPct == null ? '—' : `${fundingPct}%`,
        color: t.accent.blue,
        sublabel: fundingPct == null
          ? fundingMonth ? _fundingUnavailableText(fundingMonth.fundingReason, m) : m.t('toBudget.unavailable', 'snapshot indisponível')
          : fundingMonth.label,
      },
      {
        label: m.t('kpi.toBudget', 'A orçar'),
        value: fundingMonth?.toBudget == null ? '—' : _signedHtml(fundingMonth.toBudget, m),
        color: t.accent.blue,
        sublabel: _toBudgetStatus(fundingMonth?.toBudget, m),
      },
    ] : [
      {
        label: m.t('kpi.averageIncome', 'Receita média ({{months}}m)', { months: data.nMonths }),
        value: m.fmt(data.avgInc),
        color: t.accent.blue,
        sublabel: _medianSublabel(data.avgInc, data.medInc, m),
      },
      {
        label: m.t('kpi.averageExpense', 'Despesa média ({{months}}m)', { months: data.nMonths }),
        value: m.fmt(data.totalAvgExp),
        color: t.accent.blue,
        sublabel: _medianSublabel(data.totalAvgExp, data.totalMedExp, m),
      },
      {
        label: m.t('kpi.averageMargin', 'Margem média'),
        value: _signedHtml(historicalMargin, m),
        color: t.accent.blue,
      },
    ]),
    ...(envelope && data.inactiveTrackingPlan ? [_envelopeTransitionHtml(t, r, data, m)] : []),
    ...(envelope ? [] : [_groupGapsHtml(t, r, groups, projectedMargin,
      { month: esc(_groupGapMonthLabel(data, m)), m })]),
    _projectionHtml(t, r, forecastMonths, envelope, m),
    _oneoffsHtml(t, r, data, m),
    _divergencesHtml(t, r, data, divergences, m),
    r.dashLink('/forecast', m.t('links.explore', 'Explorar projeção completa')),
    r.renderFooter(),
  ];

  return {
    html: r.renderEmailWrapper({
      title: subject,
      preheader: preheader || m.t('preheader', FORECAST_PREHEADER),
      blocks,
      lang: context?.locale || 'pt-BR',
    }),
    subject,
  };
}

function _groupGapTextLines(groups, month, m) {
  if (groups.length === 0) return [m.t('groupGap.empty', 'Sem histórico para comparar.')];
  return [...groups.map(({ group, reference, gap }) => m.t('groupGap.text', '{{group}} · referência {{reference}}. {{status}}.', {
    group, reference: _plainAmount(reference, m), status: _groupGapText(gap, _plainAmount(gap, m), m),
  })), _groupGapNote(month, m)];
}

function _oneoffTextLines(data, m) {
  const oneoffs = data.oneoffs.slice(0, 5);
  if (oneoffs.length === 0) return [m.t('oneoffs.empty', 'Sem avulsos agendados nesta janela.')];
  return oneoffs.map(oneoff => {
    const category = data.catById[oneoff.catId]?.cat || m.t('oneoffs.noCategory', 'Sem categoria');
    const months = _oneoffMonthLabels(oneoff, data, m);
    return m.t('oneoffs.text', '{{name}}: {{months}}; {{amount}}; {{category}}.', {
      name: oneoff.name || '?', months, amount: _signedText(oneoff.amt, m), category,
    });
  });
}

function _divergenceTextLines(divergences, m) {
  if (divergences.length === 0) return [m.t('divergence.empty', 'Sem divergências nesta janela.')];
  return divergences.map(divergence =>
    m.t('divergence.text', '{{category}} ({{group}}): projeção {{forecast}}; orçado {{budgeted}}; Δ {{delta}}.', {
      category: divergence.cat, group: divergence.grp, forecast: _plainAmount(divergence.fcTotal, m),
      budgeted: _plainAmount(divergence.bgtTotal, m), delta: _signedText(divergence.delta, m),
    }),
  );
}

function _fundingTextLines(divergences, m) {
  if (divergences.length === 0) return [m.t('divergence.fundingEmpty', 'Sem gaps de cobertura disponíveis no mês em andamento.')];
  return divergences.map(divergence =>
    m.t('divergence.fundingText', '{{category}} ({{group}}): projetado {{forecast}}; capacidade {{capacity}}; gap {{gap}}.', {
      category: divergence.cat, group: divergence.grp, forecast: _plainAmount(divergence.forecastTotal, m),
      capacity: _plainAmount(divergence.fundingTotal, m), gap: _signedText(divergence.gap, m),
    }),
  );
}

function _divergenceSectionLines(data, divergences, m) {
  const lines = _isEnvelope(data) ? _fundingTextLines : _divergenceTextLines;
  const { above, below } = _splitDivergences(data, divergences);
  if (above.length === 0 && below.length === 0) return lines([], m);
  return [
    ...(above.length > 0 ? lines(above, m) : []),
    ...(below.length > 0 ? [`${_belowTitle(data, m)}:`, ...lines(below, m)] : []),
  ];
}

/**
 * Builds a complete EmailDocument for the budget forecast report.
 * @param {object} data Return value of fetchBudgetForecastData()
 * @param {object} [themeOrOptions] tema novo ou opções legadas
 * @param {{ publicUrl?: string, context?: any }} [maybeOptions]
 */
function buildBudgetForecastDocument(data, themeOrOptions = {}, maybeOptions = {}) {
  const { theme, options } = _forecastArgs(themeOrOptions, maybeOptions);
  const { publicUrl = '', context = null } = options;
  const m = _forecastHelpers(context);
  const forecastMonths = _forecastMonths(data, m);
  const envelope = _isEnvelope(data);
  const margin = _margin(data, forecastMonths, m);
  const projectedMargin = margin.value;
  const groups = envelope ? [] : _groupSpendingGaps(data, m);
  const priorities = _priorityItems(data, projectedMargin, m);
  const divergences = envelope ? _topFundingDivergences(data) : _topDivergences(data);
  const preheader = m.t('preheader', FORECAST_PREHEADER);
  const { html, subject } = buildBudgetForecastHtml(data, theme, {
    publicUrl,
    preheader,
    context,
  });
  const links = publicUrl
    ? [{ label: m.t('links.explore', 'Explorar projeção completa'), url: `${publicUrl}/forecast` }]
    : [];
  const sections = [
    {
      heading: m.t('text.margin', 'Margem'),
      lines: [
        m.t('text.projectedMargin', 'Margem projetada: {{amount}} no {{scenario}} ({{period}}).', {
          amount: _signedText(projectedMargin, m),
          scenario: envelope ? m.t('text.envelope', 'Envelope') : m.t('text.hybrid', 'cenário com agendamentos e histórico'),
          period: margin.context,
        }),
        m.t('text.historicalMargin', 'Margem média histórica: {{amount}}.', { amount: _signedText(data.avgInc - data.totalAvgExp, m) }),
      ],
    },
    ...(priorities.length > 0 ? [{ heading: m.t('text.priorities', 'Prioridades'), lines: priorities.map(priority => priority.text) }] : []),
    ...(envelope ? [] : [{
      heading: _groupGapTitle(groups, _groupGapMonthLabel(data, m), m),
      lines: _groupGapTextLines(groups, _groupGapMonthLabel(data, m), m),
    }]),
    ...(envelope ? [{
      heading: m.t('text.currentCoverage', 'Cobertura do mês em andamento'),
      lines: (() => {
        const month = forecastMonths.find(item => item.forecastMonth === data.fundingReferenceMonth);
        if (!month) return [m.t('text.currentSnapshotUnavailable', 'Snapshot corrente indisponível.')];
        return [
          m.t('text.capacity', 'Capacidade: {{amount}}.', { amount: month.funded == null ? _fundingUnavailableText(month.fundingReason, m) : _plainAmount(month.funded, m) }),
          m.t('text.toBudget', 'A orçar: {{amount}} ({{status}}).', {
            amount: month.toBudget == null ? m.t('funding.unavailable', 'indisponível') : _signedText(month.toBudget, m),
            status: _toBudgetStatus(month.toBudget, m),
          }),
        ];
      })(),
    }] : []),
    ...(envelope && data.inactiveTrackingPlan ? [{
      heading: m.t('transition.title', 'Transição para Envelope'),
      lines: [m.t('transition.text', 'Plano Tracking preservado, mas inativo: {{first}} a {{last}} ({{months}} meses). Esses valores não financiam o Envelope.', {
        first: data.inactiveTrackingPlan.firstMonth, last: data.inactiveTrackingPlan.lastMonth, months: data.inactiveTrackingPlan.months,
      })],
    }] : []),
    {
      heading: m.t('projection.title', 'Próximos meses'),
      lines: forecastMonths.length > 0
        ? forecastMonths.slice(0, 3).map(month =>
          envelope
            ? m.t('text.monthEnvelope', '{{period}}: projetado {{projected}}; capacidade {{capacity}}; gap {{gap}}.', {
              period: month.label, projected: _plainAmount(month.projected, m),
              capacity: month.funded == null ? _fundingUnavailableText(month.fundingReason, m) : _plainAmount(month.funded, m),
              gap: month.gap == null ? _fundingUnavailableText(month.fundingReason, m) : _signedText(month.gap, m),
            })
            : m.t('text.monthTracking', '{{period}}: receita {{income}}; despesa {{expense}}; resultado {{result}}; variação de caixa {{cash}}.', {
              period: month.label, income: _plainAmount(month.income, m),
              expense: _plainAmount(month.expense, m), result: _signedText(month.balance, m),
              cash: _signedText(month.cashVariation, m),
            }),
        )
        : [m.t('text.noMonths', 'Sem meses de projeção nesta janela.')],
    },
    { heading: m.t('oneoffs.title', 'Avulsos'), lines: _oneoffTextLines(data, m) },
    { heading: envelope ? m.t('text.coverageGaps', 'Gaps de cobertura') : m.t('text.divergences', 'Divergências'), lines: [
      ...[_divergenceSummary(data, m)?.text].filter(Boolean),
      ..._divergenceSectionLines(data, divergences, m),
    ] },
  ];
  if (links.length === 0) {
    sections.push({ heading: m.t('text.links', 'Links'), lines: [m.t('text.noLinks', 'Nenhum link configurado.')] });
  }
  return createEmailDocument({
    subject,
    preheader,
    html,
    text: renderTextDocument({
      title: subject,
      preheader,
      sections,
      links,
    }),
  });
}

/**
 * Sends the budget forecast email.
 * @param {object} emailConfig config.email from config/config.js
 * @param {object} data Return value of fetchBudgetForecastData()
 */
async function sendBudgetForecastReport(emailConfig, data, context = null) {
  const resolved = resolveEmailContext(context);
  const document = buildBudgetForecastDocument(
    data,
    getTheme(),
    { publicUrl: emailConfig.publicUrl, context: resolved },
  );
  await send(emailConfig, document);
}

module.exports = {
  buildBudgetForecastHtml,
  buildBudgetForecastDocument,
  sendBudgetForecastReport,
};
