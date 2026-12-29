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

const FORECAST_PREHEADER = 'Margem esperada, riscos e ajustes recomendados.';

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

/** A margem soma os meses dos totais (sem o mês em curso), com o período deles. */
function _margin(data, months, m) {
  const start = data.inicioTotais || 0;
  const period = data.totalLabel || data.fcLabel;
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

function _groupRecommendations(data, m = _forecastHelpers(null)) {
  return data.expGrps.map(({ grp }) => {
    const historical = data.histMonths.map(
      month => data.grpHistActual[grp]?.[month] || 0,
    );
    const historicalBudgets = data.histMonths.map(
      month => data.grpHistBgt[grp]?.[month] || 0,
    );
    const currentBudget = Math.round(
      historicalBudgets.reduce((sum, value) => sum + value, 0) / data.nMonths,
    );
    const suggestion = Math.ceil(_median(historical) / 5000) * 5000;
    return {
      group: grp,
      currentBudget,
      suggestion,
      adjustment: suggestion - currentBudget,
    };
  }).sort((left, right) =>
    Math.abs(right.adjustment) - Math.abs(left.adjustment)
    || (m.context?.compare ?? ((a, b) => a.localeCompare(b, 'pt-BR')))(left.group, right.group),
  ).slice(0, 3);
}

function _topDivergences(data) {
  return [...data.divergences]
    .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))
    .slice(0, 5);
}

function _topFundingDivergences(data) {
  return [...(data.fundingDivergences || [])]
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

function _recommendationsHtml(t, r, recommendations, m) {
  if (recommendations.length === 0) {
    return r.sectionCard({
      title: m.t('recommendations.title', 'Recomendações por grupo'),
      content: r.emptyState(m.t('recommendations.empty', 'Sem histórico suficiente para recomendar ajustes.')),
    });
  }
  const rows = recommendations.map((recommendation, index) => {
    const adjustment = recommendation.adjustment;
    // Ajuste é ação sugerida: badge com seta (a direção) e palavra, não texto
    // âmbar solto — cor sozinha não pode ser o canal.
    const status = adjustment > 0
      ? r.pill(m.t('recommendations.raise', 'Elevar {{amount}}', { amount: m.fmt(adjustment) }), 'warn', { glyph: '↑' })
      : adjustment < 0
        ? r.pill(m.t('recommendations.reduce', 'Reduzir {{amount}}', { amount: m.fmt(Math.abs(adjustment)) }), 'ok', { glyph: '↓' })
        : r.pill(m.t('recommendations.keep', 'Manter referência atual'), 'mute');
    return `<div data-recommendation="${index + 1}" style="padding:${index === 0 ? '0' : '12px 0 0'}">
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
        <td style="${WRAP}font-size:${FS.small}px;color:${t.text.secondary};font-weight:${FW.bold}">${esc(recommendation.group)}</td>
        <td style="font-size:${FS.small}px;color:${t.text.primary};font-weight:${FW.bold};text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap">${m.fmt(recommendation.suggestion)}</td>
      </tr></table>
      <p style="margin:6px 0 10px">${status}</p>
    </div>`;
  }).join('');
  return r.sectionCard({
    title: m.t('recommendations.title', 'Recomendações por grupo'),
    content: `${rows}<p style="margin:4px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${m.t('recommendations.note', 'Referência baseada na mediana histórica, arredondada em R$ 50.')}</p>`,
  });
}

function _projectionHtml(t, r, months, envelope = false, m = _forecastHelpers(null)) {
  if (envelope) {
    return r.sectionCard({
      title: m.t('projection.envelopeTitle', 'Próximos meses · capacidade'),
      content: r.renderDataTable({
        columns: [
          { label: m.t('projection.month', 'Mês') },
          { label: m.t('projection.projected', 'Projetado'), align: 'right', width: 104 },
          { label: m.t('projection.capacity', 'Capacidade'), align: 'right', width: 104 },
          { label: m.t('projection.gap', 'Gap'), align: 'right', width: 104 },
        ],
        rows: months.slice(0, 3).map(month => [
          month.label,
          { html: `<span style="color:${t.valNeg};white-space:nowrap">${m.fmt(month.projected)}</span>` },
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
        { label: m.t('projection.month', 'Mês') },
        { label: m.t('projection.income', 'Receita'), align: 'right', width: 96 },
        { label: m.t('projection.expense', 'Despesa'), align: 'right', width: 96 },
        { label: m.t('projection.result', 'Resultado'), align: 'right', width: 96 },
        { label: m.t('projection.cashVariation', 'Variação de caixa'), align: 'right', width: 112 },
      ],
      rows: months.slice(0, 3).map(month => [
        month.label,
        { html: `<span style="color:${t.valPos};white-space:nowrap">${m.fmt(month.income)}</span>` },
        { html: `<span style="color:${t.valNeg};white-space:nowrap">${m.fmt(month.expense)}</span>` },
        {
          html: `<span style="color:${month.balance >= 0 ? t.valPos : t.valNeg};font-weight:${FW.bold};white-space:nowrap">${_signedHtml(month.balance, m)}</span>`,
        },
        {
          html: `<span style="color:${month.cashVariation >= 0 ? t.valPos : t.valNeg};white-space:nowrap">${_signedHtml(month.cashVariation, m)}</span>`,
        },
      ]),
      note: m.t('projection.note', 'Cenário híbrido: agendamento quando existe, mediana histórica no restante.'),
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
        { label: m.t('oneoffs.schedule', 'Agendamento') },
        { label: m.t('oneoffs.months', 'Meses') },
        { label: m.t('oneoffs.amount', 'Valor'), align: 'right', width: 104 },
        { label: m.t('oneoffs.category', 'Categoria') },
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
            html: `<span style="color:${oneoff.amt >= 0 ? t.valPos : t.valNeg};font-weight:${FW.bold};white-space:nowrap">${_signedHtml(oneoff.amt, m)}</span>`,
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

function _divergencesHtml(t, r, data, divergences, m) {
  if (_isEnvelope(data)) {
    return r.sectionCard({
      title: m.t('divergence.fundingTitle', 'Maiores gaps de cobertura do mês'),
      scope: data.fundingDivergLabel,
      content: _divergenceSummaryHtml(t, data, m) + r.renderDataTable({
        columns: [
          { label: m.t('divergence.category', 'Categoria') },
          { label: m.t('divergence.group', 'Grupo') },
          { label: m.t('projection.projected', 'Projetado'), align: 'right', width: 96 },
          { label: m.t('projection.capacity', 'Capacidade'), align: 'right', width: 96 },
          { label: m.t('projection.gap', 'Gap'), align: 'right', width: 96 },
        ],
        rows: divergences.map(divergence => [
          { html: `${esc(divergence.cat)}${divergence.isDriven ? ` <span style="color:${t.text.muted}">${m.t('divergence.scheduled', '(agendado)')}</span>` : ''}` },
          divergence.grp,
          { html: `<span style="white-space:nowrap">${m.fmt(divergence.forecastTotal)}</span>` },
          { html: `<span style="white-space:nowrap">${m.fmt(divergence.fundingTotal)}</span>` },
          { html: `<span style="color:${divergence.gap > 0 ? t.valNeg : divergence.gap < 0 ? t.valPos : t.text.muted};font-weight:${FW.bold};white-space:nowrap">${_signedHtml(divergence.gap, m)}</span>` },
        ]),
        note: m.t('divergence.fundingNote', 'Comparação restrita ao mês em andamento. Gap positivo indica despesa projetada sem capacidade correspondente.'),
        mobileColumns: [0, 4],
      }),
    });
  }
  return r.sectionCard({
    title: m.t('divergence.title', 'Maiores divergências'),
    scope: data.divergLabel,
    content: _divergenceSummaryHtml(t, data, m) + r.renderDataTable({
      columns: [
        { label: m.t('divergence.category', 'Categoria') },
        { label: m.t('divergence.group', 'Grupo') },
        { label: m.t('divergence.projection', 'Projeção'), align: 'right', width: 96 },
        { label: m.t('divergence.budgeted', 'Orçado'), align: 'right', width: 96 },
        { label: m.t('divergence.delta', 'Δ'), align: 'right', width: 96 },
      ],
      rows: divergences.map(divergence => [
        {
          html: `${esc(divergence.cat)}${divergence.isDriven
            ? ` <span style="color:${t.text.muted}">${m.t('divergence.scheduled', '(agendado)')}</span>`
            : ''}`,
        },
        divergence.grp,
        { html: `<span style="white-space:nowrap">${m.fmt(divergence.fcTotal)}</span>` },
        { html: `<span style="white-space:nowrap">${m.fmt(divergence.bgtTotal)}</span>` },
        {
          html: `<span style="color:${divergence.delta > 0 ? t.valNeg : divergence.delta < 0 ? t.valPos : t.text.muted};font-weight:${FW.bold};white-space:nowrap">${_signedHtml(divergence.delta, m)}</span>`,
        },
      ]),
      note: m.t('divergence.deltaNote', 'Δ positivo indica projeção acima do orçado.'),
      mobileColumns: [0, 4],
    }),
  });
}

function _envelopeTransitionHtml(t, r, data, m) {
  const plan = data.inactiveTrackingPlan;
  if (!plan) return null;
  return r.sectionCard({
    title: m.t('transition.title', 'Transição para Envelope'),
    content: `<p style="margin:0;font-size:${FS.caption}px;line-height:1.55;color:${t.text.secondary}">${m.context
      ? m.t('transition.body', '{{title}} Há {{months}} meses entre {{first}} e {{last}}. Esses valores não financiam o Envelope e permanecem disponíveis para rollback.', {
        title: `<strong style="color:${t.warning.text}">${m.t('transition.preserved', 'Plano Tracking preservado, mas inativo.')}</strong>`,
        months: plan.months, count: plan.months, first: esc(plan.firstMonth), last: esc(plan.lastMonth),
      })
      : `<strong style="color:${t.warning.text}">Plano Tracking preservado, mas inativo.</strong> Há ${plan.months} ${plan.months === 1 ? 'mês' : 'meses'} entre ${esc(plan.firstMonth)} e ${esc(plan.lastMonth)}. Esses valores não financiam o Envelope e permanecem disponíveis para rollback.`}</p>`,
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
    ? m.t('subject.envelope', 'Envelope e projeção — {{period}}', { period: data.fcLabel.toLowerCase() })
    : m.t('subject.tracking', 'Orçamento e projeção — {{period}}', { period: data.fcLabel.toLowerCase() });
  const forecastMonths = _forecastMonths(data, m);
  const margin = _margin(data, forecastMonths, m);
  const projectedMargin = margin.value;
  const historicalMargin = data.avgInc - data.totalAvgExp;
  const recommendations = envelope ? [] : _groupRecommendations(data, m);
  const priorities = _priorityItems(data, projectedMargin, m);
  const divergences = envelope ? _topFundingDivergences(data) : _topDivergences(data);
  const fundingMonth = forecastMonths.find(month => month.forecastMonth === data.fundingReferenceMonth) || null;
  const fundingPct = fundingMonth?.funded != null && fundingMonth.expense > 0
    ? Math.round(fundingMonth.funded / fundingMonth.expense * 100)
    : null;

  const blocks = [
    r.renderCompactHeader({ reportName: envelope ? m.t('header.envelope', 'Envelope e projeção') : m.t('header.tracking', 'Orçamento e projeção'), period: data.fcLabel }),
    r.renderHero({
      eyebrow: envelope ? m.t('hero.envelope', 'Margem projetada · Envelope') : m.t('hero.tracking', 'Margem projetada'),
      value: _signedHtml(projectedMargin, m),
      contextHtml: `${esc(margin.context)} · ${envelope ? m.t('hero.envelopeContext', 'projeção comportamental; capacidade separada') : m.t('hero.trackingContext', 'cenário híbrido')}`,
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
    ...(envelope ? [] : [_recommendationsHtml(t, r, recommendations, m)]),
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

function _recommendationTextLines(recommendations, m) {
  if (recommendations.length === 0) {
    return [m.t('recommendations.empty', 'Sem histórico suficiente para recomendar ajustes.')];
  }
  return recommendations.map(recommendation => {
    const action = recommendation.adjustment > 0
      ? m.t('recommendations.raiseText', 'elevar em {{amount}}', { amount: _plainAmount(recommendation.adjustment, m) })
      : recommendation.adjustment < 0
        ? m.t('recommendations.reduceText', 'reduzir em {{amount}}', { amount: _plainAmount(Math.abs(recommendation.adjustment), m) })
        : m.t('recommendations.keepText', 'manter a referência atual');
    return m.t('recommendations.text', '{{group}}: sugestão {{suggestion}}; {{action}}.', {
      group: recommendation.group, suggestion: _plainAmount(recommendation.suggestion, m), action,
    });
  });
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
  const recommendations = envelope ? [] : _groupRecommendations(data, m);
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
          scenario: envelope ? m.t('text.envelope', 'Envelope') : m.t('text.hybrid', 'cenário híbrido'),
          period: margin.context,
        }),
        m.t('text.historicalMargin', 'Margem média histórica: {{amount}}.', { amount: _signedText(data.avgInc - data.totalAvgExp, m) }),
      ],
    },
    ...(priorities.length > 0 ? [{ heading: m.t('text.priorities', 'Prioridades'), lines: priorities.map(priority => priority.text) }] : []),
    ...(envelope ? [] : [{ heading: m.t('text.recommendations', 'Recomendações'), lines: _recommendationTextLines(recommendations, m) }]),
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
      ...(envelope ? _fundingTextLines(divergences, m) : _divergenceTextLines(divergences, m)),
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
