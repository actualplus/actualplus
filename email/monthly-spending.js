'use strict';
// @ts-check
const { log }                                          = require('../lib/utils.js');
const { evaluatePillar }                               = require('../actual/plano.js');
const { pillarLabel }                                  = require('../lib/format-shared.js');
const { defaultFor }                                   = require('../config/config-schema.js');
const {
  getTheme, createRenderers, createFormatters, esc, FS, FW, WRAP,
} = require('./theme.js');
const { createEmailDocument, renderTextDocument }      = require('./document.js');
const { send }                                         = require('./transport.js');
const { makeT, monthName, monthNameLower } = require('./localize.js');
const { resolveEmailContext } = require('./period.js');

function _spendingHelpers(context) {
  const f = createFormatters(context);
  return {
    context,
    t: makeT(context, 'spending'),
    f,
    fmt: f.fmt,
    fmtPlain: f.fmtPlain,
    month: index => monthName(context, index),
    monthLower: index => monthNameLower(context, index),
    pillar: key => context?.t('common:pillars.' + key) ?? pillarLabel(key),
  };
}

/** `buildX(data, theme, opts)` novo; `buildX(data, opts)` legado dos testes. */
function _spendingArgs(themeOrOptions, maybeOptions) {
  if (themeOrOptions && themeOrOptions.body && themeOrOptions.text) {
    return { theme: themeOrOptions, options: maybeOptions || {} };
  }
  return { theme: getTheme(), options: themeOrOptions || {} };
}

// ─── MONTHLY SPENDING REPORT — Orçado vs Realizado ───────────────────────────
// Envia no dia 1, sobre o mês fechado: despesas vs orçado e receita.
// Dados vindos de fetchMonthlySpendingReport() em actual/insights.js.

const SPENDING_PREHEADER = 'Onde o orçamento funcionou e onde houve desvios.';
/** No Tracking os alertas complementam "Maiores desvios": só categorias fora
 * da lista. No Envelope são os estados de capacidade.
 * @param {any} data @returns {string} */
const _alertsTitle = (data, m = _spendingHelpers(null)) => (data.budgetSemantics?.mode === 'envelope'
  ? m.t('alertsTitle.envelope', 'Alertas')
  : m.t('alertsTitle.tracking', 'Também fora do orçado'));
const ENVELOPE_PREHEADER = 'Quanta capacidade o mês teve, quanto resta e onde há envelopes negativos.';
const PRE_ENVELOPE_PREHEADER = 'Mês anterior ao Envelope: receita, despesa e pilares, sem capacidade para comparar.';
const PRE_ENVELOPE_NOTE = 'Mês anterior ao Envelope: só o realizado, sem capacidade para comparar.';

/** O mês fechado é anterior a `actual.envelopeDesde`: lido sem alocação, cada
 * categoria pareceria um envelope negativo do tamanho do próprio gasto.
 * @param {any} data */
const _isPreEnvelope = data => data.budgetSemantics?.mode === 'envelope'
  && data.budgetSemantics.beforeEnvelopeStart === true;

/** @param {any} data */
function _preheader(data, m = _spendingHelpers(null)) {
  if (_isPreEnvelope(data)) return m.t('preheader.preEnvelope', PRE_ENVELOPE_PREHEADER);
  return data.budgetSemantics?.mode === 'envelope'
    ? m.t('preheader.envelope', ENVELOPE_PREHEADER)
    : m.t('preheader.tracking', SPENDING_PREHEADER);
}

function _monthLabel(monthStr, m = _spendingHelpers(null)) {
  const [year, month] = monthStr.split('-').map(Number);
  return `${m.month(month)} ${year}`;
}

function _subject(monthStr, mode = 'tracking', m = _spendingHelpers(null)) {
  const [year, month] = monthStr.split('-').map(Number);
  return mode === 'envelope'
    ? m.t('subject.envelope', 'Capacidade e gasto — {{month}}/{{year}}', { month: m.monthLower(month), year })
    : m.t('subject.tracking', 'Orçado vs Realizado — {{month}}/{{year}}', { month: m.monthLower(month), year });
}

function _pct(num, den) {
  if (!den) return 0;
  return Math.round(num / den * 100);
}

function _signedAmount(value, m = _spendingHelpers(null)) {
  if (value > 0) return `+${m.fmt(value)}`;
  if (value < 0) return `−${m.fmt(Math.abs(value))}`;
  return m.fmt(0);
}

function _envelopeFunding(data) {
  if (data.allocation?.funding) return data.allocation.funding;
  if (data.funding) return data.funding;
  if (data.budgetSemantics?.available !== true) return {};
  const zones = [data.fixos, data.guiltFree, data.other];
  const sum = key => {
    const values = zones.map(zone => zone?.[key]).filter(Number.isFinite);
    return values.length ? values.reduce((total, value) => total + value, 0) : null;
  };
  return { allocated: sum('allocated'), carriedIn: sum('carriedIn'), capacity: sum('capacity'), available: sum('available'), spent: sum('spent'), overspentAmount: sum('overspentAmount') };
}

// ─── SEÇÃO: KPIs ─────────────────────────────────────────────────────────────

// Receita efetiva, despesa total (fixos+guilt-free) e sobra/déficit resultante
// — computado uma vez e compartilhado entre o hero e o KPI row (evita duas
// fontes de verdade para o mesmo número).
// `expenses.total` é a despesa do mês inteira — soma fixed + guiltFree +
// categorizedOther + hidden + uncategorized. É a mesma fonte que o executivo lê
// e acerta.
//
// Aqui a soma era `fixos.spent + guiltFree.spent`: dois baldes de três, com
// `other` inteiro de fora. Com FIXED_CATEGORIES e
// GUILT_FREE_CATEGORIES vazias, os dois primeiros deram zero e o e-mail
// anunciou "Despesa total: R$ 0,00 / Resultado do mês: R$ 5.000,00 / Poupança:
// 100%" num mês que fechou em déficit de R$ 8.000,00 — com o hero, o maior
// número do documento, estampando o valor de sinal invertido. E o executivo do
// mesmo mês dizia o contrário, porque lia a fonte certa.
//
// O erro não dependia da config vazia: `other` ficaria de fora em qualquer
// configuração. A config só levou o erro a 100% da despesa.
/** O que caiu na conta, não a base ajustada pela folha: é o que se compara com o orçado. */
function _bankReceived(income) {
  return income.receivedRaw ?? income.received ?? 0;
}

/** Receita do mês, a mesma do Dashboard e do Executivo: com os descontos do holerite. */
function _monthIncome(income) {
  return income.resultReceived ?? _bankReceived(income);
}

/** Descontos do holerite somados à despesa de Fixos. O orçado das categorias não os tem. */
function _payslipExpense(data) {
  return data.fixos?.payroll?.total ?? 0;
}

function _computeSpendingSummary(data) {
  const { income } = data;
  if (data.budgetSemantics?.mode === 'envelope') {
    return {
      effective: income.received ?? 0,
      totalSpent: data.expenses.total,
      monthExpense: data.expenses.total,
      fundingAvailable: _envelopeFunding(data).available ?? null,
      toBudget: data.budgetSemantics.toBudget ?? null,
    };
  }
  const effective  = income.effective ?? Math.max(income.budgeted, income.received);
  const budgeted   = (data.fixos?.budgeted ?? 0) + (data.guiltFree?.budgeted ?? 0) + (data.other?.budgeted ?? 0);
  // Sem orçado não há o que comparar: a manchete é a despesa inteira do mês.
  const totalSpent = data.expenses.total - (budgeted > 0 ? _payslipExpense(data) : 0);
  return { effective, totalSpent, budgeted, monthExpense: data.expenses.total };
}

// Manchete do Tracking: a despesa do mês contra o orçado do mês. Os descontos do
// holerite não têm orçamento: ficam fora da comparação, em linha própria, e a
// despesa do mês que ela declara é `expenses.total`, a mesma do Executivo. Gasto
// sem categoria e oculto passou pelas contas e conta contra o orçado.
function _budgetGap(summary, partial, m) {
  const { totalSpent, budgeted } = summary;
  const gap = budgeted - totalSpent;
  const pct = _pct(totalSpent, budgeted);
  if (budgeted <= 0) {
    return {
      eyebrow: m.t('gap.expense', 'Despesa do mês'), value: m.fmtPlain(totalSpent),
      context: m.t('gap.noBudget', 'sem orçamento definido no mês'),
      realized: m.t('gap.realizedNoBudget', 'Realizado: {{spent}}; sem orçamento definido no mês.', { spent: m.fmtPlain(totalSpent) }),
    };
  }
  const eyebrow = gap < 0 ? m.t('gap.above', 'Acima do orçado')
    : gap === 0 ? m.t('gap.on', 'No orçado')
      : partial ? m.t('gap.remaining', 'Restante do orçado') : m.t('gap.below', 'Abaixo do orçado');
  return {
    eyebrow,
    value: m.fmt(Math.abs(gap)),
    context: m.t('gap.context', 'Realizado {{spent}} de {{budgeted}} orçado ({{pct}}%)', {
      spent: m.fmtPlain(totalSpent), budgeted: m.fmt(budgeted), pct,
    }),
    realized: m.t('gap.realized', 'Realizado: {{spent}} de {{budgeted}} orçado ({{pct}}%).', {
      spent: m.fmtPlain(totalSpent), budgeted: m.fmt(budgeted), pct,
    }),
  };
}

/** Linha própria dos descontos do holerite, fora da comparação; vazia sem eles.
 * @param {any} data @param {any} m @returns {string} */
function _payslipOutsideLine(data, m) {
  const payslip = _payslipExpense(data);
  const { budgeted, monthExpense } = _computeSpendingSummary(data);
  if (!payslip || data.budgetSemantics?.mode === 'envelope' || !(budgeted > 0)) return '';
  return m.t('gap.payslip', 'Descontos do holerite, fora da comparação: {{amount}}. Despesa do mês: {{total}}.', {
    amount: m.fmtPlain(payslip), total: m.fmtPlain(monthExpense),
  });
}

/** Receita do mês quando o holerite a muda: o orçado acima compara o que caiu na conta.
 * @param {any} income @param {any} m @returns {string} */
function _payslipIncomeLine(income, m) {
  if (_monthIncome(income) === _bankReceived(income)) return '';
  return m.t('income.withPayslip', 'Receita do mês com o holerite: {{amount}}.', {
    amount: m.fmtPlain(_monthIncome(income)),
  });
}

// Só o Envelope tem linha de indicadores: no Tracking, receita e despesa são
// do Executivo, e o orçado × realizado é a própria manchete.
function _buildKpiRow(t, r, data, summary, m) {
  const { income } = data;
  const { totalSpent } = summary;
  if (data.budgetSemantics?.mode === 'envelope') {
    const funding = _envelopeFunding(data);
    const toBudget = data.budgetSemantics.toBudget;
    const realized = [
      { label: m.t('kpi.incomeReceived', 'Receita recebida'), value: m.fmtPlain(_bankReceived(income)), color: t.accent.blue,
        sublabel: m.t('kpi.incomeHint', 'dinheiro recebido') },
      { label: m.t('kpi.totalExpense', 'Despesa total'), value: m.fmtPlain(totalSpent), color: t.accent.blue,
        sublabel: m.t('kpi.totalExpenseHint', 'despesa realizada no mês') },
    ];
    if (_isPreEnvelope(data)) return r.renderKpiRow(realized);
    return r.renderKpiRow([
      ...realized,
      { label: m.t('kpi.envelopeBalance', 'Saldo nos envelopes'), value: funding.available == null ? '—' : m.fmtPlain(funding.available),
        color: t.accent.blue,
        sublabel: funding.capacity == null ? m.t('kpi.snapshotUnavailable', 'snapshot indisponível')
          : m.t('kpi.capacity', 'Capacidade {{capacity}} · A orçar {{toBudget}}', {
            capacity: m.fmt(funding.capacity), toBudget: _signedAmount(toBudget ?? 0, m),
          }) },
    ]);
  }
  return '';
}

// ─── SEÇÃO: RECEITA ─────────────────────────────────────────────────────────────

function _buildIncomeSection(t, r, income, m) {
  if (income.mode === 'envelope' || income.budgetMode === 'envelope') {
    const pending = income.scheduled ?? 0;
    const content = `<table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr><td style="font-size:${FS.body}px;color:${t.text.secondary}">${m.t('income.received', 'Recebida')}</td><td style="text-align:right;font-size:${FS.small}px;color:${t.text.primary}">${m.fmtPlain(_bankReceived(income))}</td></tr>
      <tr><td style="padding-top:8px;font-size:${FS.body}px;color:${t.text.secondary}">${m.t('income.pending', 'Agendada pendente')}</td><td style="padding-top:8px;text-align:right;font-size:${FS.small}px;color:${t.text.muted}">${m.fmt(pending)}</td></tr>
    </table>`;
    const note = _payslipIncomeLine(income, m);
    return r.sectionCard({ title: m.t('income.envelopeTitle', 'Receita recebida e agendada'),
      content: content + (note ? `<p style="margin:8px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${esc(note)}</p>` : '') });
  }
  if (income.categories.length === 0) {
    return r.sectionCard({
      title: m.t('income.title', 'Receita — orçado vs recebido'),
      content: r.emptyState(m.t('income.empty', 'Sem detalhamento de receita neste período.')),
    });
  }
  const sources = _incomeSources(income.categories);
  const rows = sources.visible.map(c => {
    if (!(c.budgeted > 0)) return _unbudgetedIncomeRow(t, c, m);
    const pct      = _pct(c.received, c.budgeted || c.received);
    const barColor = pct >= 95 ? t.valPos : t.warning.accent;
    // Recebido em cheio já se vê no próprio "X% recebido" à esquerda — sem
    // glifo extra à direita (de-emphasis, não redundância de glifo).
    // No mês em andamento a receita que não entrou ainda pode entrar: "a receber",
    // neutro. "faltou" é veredito e só vale depois que o mês fecha.
    const shortfall = c.received >= c.budgeted ? ''
      : income.partial
        ? `<span style="font-size:${FS.caption}px;color:${t.text.muted}">${m.t('income.toReceive', '{{amount}} a receber', { amount: m.fmt(c.budgeted - c.received) })}</span>`
        : `<span style="font-size:${FS.caption}px;color:${t.warning.text}">${m.t('income.shortfall', 'faltou {{amount}}', { amount: m.fmt(c.budgeted - c.received) })}</span>`;
    return `<div style="padding:0;margin-bottom:16px">
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:8px"><tr>
        <td style="${WRAP}font-size:${FS.body}px;color:${t.text.secondary}">${esc(c.name)}</td>
        <td style="text-align:right;font-variant-numeric:tabular-nums;font-size:${FS.small}px;color:${t.text.muted}"><strong style="color:${t.text.primary}">${m.fmt(c.received)}</strong> / ${m.fmt(c.budgeted)} ${m.t('income.budgeted', 'orçado')}</td>
      </tr></table>
      ${r.renderMeter({ pct: Math.min(100, pct), color: barColor })}
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-top:5px"><tr>
        <td style="font-size:${FS.caption}px;color:${t.text.muted}">${m.t('income.receivedPct', '{{pct}}% recebido', { pct })}</td>
        <td style="text-align:right">${shortfall}</td>
      </tr></table>
    </div>`;
  }).join('');
  const notes = [sources.count > 0 ? _restIncomeLine(sources, m) : '', _payslipIncomeLine(income, m)]
    .filter(Boolean)
    .map(note => `<p style="margin:8px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${esc(note)}</p>`)
    .join('');
  return r.sectionCard({ title: m.t('income.title', 'Receita — orçado vs recebido'), content: rows + notes });
}

/** Fontes na ordem do que importa (maior diferença contra o orçado, depois maior valor): três
 * em detalhe e o resto somado. A ordem do cadastro escondia o salário.
 * @param {any[]} categories */
function _incomeSources(categories) {
  const gap = c => Math.abs(c.received - (c.budgeted ?? 0));
  const ordered = [...categories].sort((a, b) => gap(b) - gap(a) || b.received - a.received);
  const rest = ordered.slice(3);
  return { visible: ordered.slice(0, 3), count: rest.length,
    restTotal: rest.reduce((sum, c) => sum + c.received, 0) };
}

function _restIncomeLine(sources, m) {
  return m.t('income.moreSources', sources.count === 1
    ? '+{{count}} outra fonte: {{amount}}' : '+{{count}} outras fontes: {{amount}}',
  { count: sources.count, amount: m.fmtPlain(sources.restTotal) });
}

/** Fonte sem orçado: não há percentual nem barra a calcular. */
function _unbudgetedIncomeRow(t, category, m) {
  return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:16px"><tr>
    <td style="${WRAP}font-size:${FS.body}px;color:${t.text.secondary};vertical-align:top">${esc(category.name)}</td>
    <td style="text-align:right;font-variant-numeric:tabular-nums;font-size:${FS.small}px;color:${t.text.muted}"><strong style="color:${t.text.primary}">${m.fmtPlain(category.received)}</strong> · ${esc(m.t('income.noBudget', 'sem orçamento'))}</td>
  </tr></table>`;
}

// ─── SEÇÃO: BIG 4 ─────────────────────────────────────────────────────────────

// Pilares como linhas Realizado · Orçado · Diferença. Percentual, teto e selo
// de "em dia" são do e-mail Plano Consciente, que sai na mesma manhã; aqui fica
// só o que este e-mail responde: quanto se orçou e quanto se realizou.
// `floor` (Reserva, Investimentos) tem o alvo de aporte no lugar do orçado.
function _big4Entries(data, m = _spendingHelpers(null)) {
  const { income, fixos, guiltFree, investimento = {}, reserva = {} } = data;
  const effective = income.effective ?? Math.max(income.budgeted, income.received);
  const envelope = data.budgetSemantics?.mode === 'envelope';

  // O VEREDITO vem do relatório, não daqui. Este arquivo recalculava `ok`
  // comparando percentuais JÁ ARREDONDADOS (`pct <= targetPct`), enquanto
  // `evaluatePillar` compara razões: com teto de 70%, todo gasto na faixa
  // [70,0% ; 70,5%) saía ✅ no e-mail e ❌ na página Plano, no mesmo mês e sobre
  // o mesmo número. E era recalculado DUAS vezes — aqui e dentro de
  // `_buildBig4Card`, que também não recebia o resultado.
  // O relatório real (`fetchMonthlySpendingReport`) já traz `pillars` avaliado —
  // é o veredito que a página Plano, o Big-4 e o histórico exibem, com as
  // nuances de `configured`/`unavailableReason` que este arquivo não teria como
  // reconstruir. Quando ele não vem (preview, fixture), a avaliação sai da MESMA
  // função de domínio, nunca de uma comparação escrita aqui.
  const pillars = data.pillars || {};
  const avaliar = (def) => {
    if (pillars[def.key]) return pillars[def.key];
    return evaluatePillar({
      amount: def.fallbackSpent,
      income: effective,
      targetRatio: def.targetRatio,
      targetAmount: def.floor ? (def.targetAmount ?? 0) : null,
      mode: def.floor ? 'floor' : 'cap',
    });
  };

  const fixedRatioMax     = data.fixedRatioMax     ?? defaultFor('plano.fixedRatioMax');
  const guiltFreeRatioMax = data.guiltFreeRatioMax ?? defaultFor('plano.guiltFreeRatioMax');

  return [
    { key: 'fixed',      label: m.pillar('fixed'),              seg: 'fixos', floor: false,
      fallbackSpent: fixos.spent,     trackingBudget: fixos.budgeted,     targetRatio: fixedRatioMax },
    { key: 'guiltFree',  label: m.pillar('guiltFree'),        seg: 'guilt', floor: false,
      fallbackSpent: guiltFree.spent, trackingBudget: guiltFree.budgeted, targetRatio: guiltFreeRatioMax },
    { key: 'savings',    label: m.pillar('savings'),          seg: 'res', floor: true,
      fallbackSpent: reserva.spent ?? 0,      targetAmount: reserva.budgeted ?? 0 },
    { key: 'investment', label: m.pillar('investment'),       seg: 'inv', floor: true,
      fallbackSpent: investimento.spent ?? 0, targetAmount: investimento.budgeted ?? 0 },
  ].map(def => {
    const pillar = avaliar(def);
    const spent = Number.isFinite(pillar.amount) ? pillar.amount : def.fallbackSpent;
    // Em Tracking a coluna mostra o ORÇADO do Actual; em Envelope não há orçado
    // por categoria a mostrar, então o número é o alvo — o mesmo `targetAmount`
    // que a página Plano imprime.
    const alvo = pillar.targetAmount != null ? pillar.targetAmount : 0;
    const budgeted = def.floor || envelope ? alvo : def.trackingBudget;
    return {
      label: def.label,
      seg: def.seg,
      spent,
      budgeted,
      active: spent !== 0 || budgeted !== 0,
    };
  });
}

/** Linhas do quadro dos pilares. No Tracking a manchete compara Fixos, Gasto livre e Outros:
 * Fixos sai sem os descontos do holerite (linha própria, sem orçado) e Outros entra, para a soma
 * das diferenças fechar com ela. */
function _planRows(data, m) {
  const entries = _big4Entries(data, m);
  if (data.budgetSemantics?.mode === 'envelope') return entries.filter(entry => entry.active);
  const payslip = _payslipExpense(data);
  const [fixed, guiltFree, ...floors] = entries;
  const spent = fixed.spent - payslip;
  const other = { label: m.t('category.other', 'Outros'), seg: 'free',
    spent: data.expenses?.other ?? data.other?.spent ?? 0, budgeted: data.other?.budgeted ?? 0 };
  return [
    { ...fixed, spent, active: spent !== 0 || fixed.budgeted !== 0 },
    guiltFree,
    { ...other, active: other.spent !== 0 || other.budgeted !== 0 },
    ...floors,
    { label: m.t('plan.payslip', 'Descontos do holerite'), seg: 'fixos', spent: payslip,
      budgeted: null, active: payslip !== 0 },
  ].filter(entry => entry.active);
}

function _buildBig4Section(t, r, data, m) {
  const entries = _planRows(data, m);
  if (entries.length === 0) {
    return r.sectionCard({
      title: m.t('plan.title', 'Plano Consciente'),
      content: r.emptyState(m.t('plan.empty', 'Sem dados de orçamento para os pilares.')),
    });
  }
  const envelope = data.budgetSemantics?.mode === 'envelope';
  // Mesmo desenho das linhas de "Maiores desvios": pilar e diferença em cima,
  // "realizado de orçado" embaixo. Em quatro colunas a tabela pedia 349 px de
  // conteúdo e a folha de 390 px tem 342.
  const table = entries.map(entry => `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
      <td width="4" style="background:${t.seg[entry.seg]}"></td>
      <td style="padding:10px 0 10px 12px;vertical-align:middle">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
          <td style="${WRAP}font-size:${FS.small}px;color:${t.text.secondary};vertical-align:top">${esc(entry.label)}</td>
          <td style="padding-left:8px;text-align:right;vertical-align:top;font-size:${FS.small}px;font-weight:${FW.bold};color:${t.text.primary};font-variant-numeric:tabular-nums;white-space:nowrap">${entry.budgeted == null ? m.fmtPlain(entry.spent) : _signedAmount(entry.spent - entry.budgeted, m)}</td>
        </tr><tr>
          <td></td>
          <td style="padding:2px 0 0 8px;text-align:right;vertical-align:top;font-size:${FS.caption}px;color:${t.text.muted};font-variant-numeric:tabular-nums;white-space:nowrap">${entry.budgeted == null ? esc(m.t('plan.outside', 'fora da comparação'))
    : m.t(envelope ? 'plan.spentOfTarget' : 'plan.spentOfBudgeted',
      envelope ? '{{spent}} de {{budgeted}} de alvo' : '{{spent}} de {{budgeted}} orçado',
      { spent: m.fmtPlain(entry.spent), budgeted: m.fmt(entry.budgeted) })}</td>
        </tr></table>
      </td>
    </tr></table>`).join('');
  return r.sectionCard({ title: m.t('plan.title', 'Plano Consciente'), content: table });
}

// ─── SEÇÃO: CATEGORIAS ────────────────────────────────────────────────────────

function _topCategoryDeviations(bucket, mode = 'tracking') {
  let inputOrder = 0;
  const categories = [];
  for (const group of (bucket.groups || [])) {
    for (const category of (group.categories || [])) {
      const spent = category.spent ?? 0;
      const budgeted = mode === 'envelope'
        ? (category.capacity ?? 0)
        : (category.budgeted ?? 0);
      const available = mode === 'envelope' ? category.available : null;
      if (spent === 0 && budgeted === 0 && (available == null || available === 0)) continue;
      // "Maiores desvios" é só de quem saiu do orçado; no Envelope a seção lista estados.
      if (mode !== 'envelope' && spent === budgeted) continue;
      categories.push({
        ...category,
        group: group.group,
        spent,
        budgeted,
        deviation: mode === 'envelope' ? -(available ?? 0) : spent - budgeted,
        available,
        inputOrder: inputOrder++,
      });
    }
  }
  return categories
    .sort((a, b) => Math.abs(b.deviation) - Math.abs(a.deviation) || a.inputOrder - b.inputOrder)
    .slice(0, 3);
}

// Quanto falta ou sobra, no verbo do MÊS (regra de `web/plano.js`): estouro é
// fato nos dois regimes; folga é "restantes" enquanto o mês corre e "abaixo do
// orçado" depois que ele fecha. "desvio −R$ X" era veredito em mês parcial.
function _trackingGapText(category, partial, m) {
  const gap = category.budgeted - category.spent;
  if (gap < 0) return m.t('category.above', '{{amount}} acima', { amount: m.fmt(Math.abs(gap)) });
  if (gap === 0) return m.t('category.onBudget', 'no orçado');
  return partial
    ? m.t('category.remaining', '{{amount}} restantes', { amount: m.fmt(gap) })
    : m.t('category.below', '{{amount}} abaixo do orçado', { amount: m.fmt(gap) });
}

function _envelopeStateText(category, m) {
  if (category.available < 0) return m.t('category.negativeEnvelope', 'envelope negativo {{amount}}', { amount: _signedAmount(category.available, m) });
  return category.deviation < 0
    ? m.t('category.remainingBalance', 'saldo restante {{amount}}', { amount: m.fmt(category.available) })
    : m.t('category.noBalance', 'sem saldo restante');
}

// Duas linhas por categoria: nome e estado em cima, grupo e "realizado de
// orçado" embaixo. A célula de valor tinha `width=168` + `nowrap` e três
// valores numa linha só; com R$ 10.000,00 ela passava da folha a 390 px e
// cortava o "orçado". Agora só o dinheiro não quebra — o nome quebra.
function _categoryDeviationRows(t, categories, entityColor, mode = 'tracking', partial = false, m = _spendingHelpers(null)) {
  return categories.map(category => {
    const stateColor = category.deviation > 0
      ? t.valNeg
      : category.deviation < 0 ? t.valPos : t.text.muted;
    const reference = mode === 'envelope'
      ? m.t('category.capacityReference', '{{spent}} de {{budgeted}} de capacidade', { spent: m.fmtPlain(category.spent), budgeted: m.fmtPlain(category.budgeted) })
      : m.t('category.budgetReference', '{{spent}} de {{budgeted}} orçado', { spent: m.fmtPlain(category.spent), budgeted: m.fmtPlain(category.budgeted) });
    const state = mode === 'envelope' ? _envelopeStateText(category, m) : _trackingGapText(category, partial, m);
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
      <td width="4" style="background:${entityColor}"></td>
      <td style="padding:10px 0 10px 12px;vertical-align:middle">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
          <td style="${WRAP}font-size:${FS.small}px;color:${t.text.secondary};vertical-align:top">${esc(category.name)}</td>
          <td style="padding-left:8px;text-align:right;vertical-align:top;font-size:${FS.small}px;font-weight:${FW.bold};color:${stateColor};font-variant-numeric:tabular-nums;white-space:nowrap">${state}</td>
        </tr><tr>
          <td style="${WRAP}padding-top:2px;font-size:${FS.caption}px;color:${t.text.muted};vertical-align:top">${esc(category.group)}</td>
          <td style="padding:2px 0 0 8px;text-align:right;vertical-align:top;font-size:${FS.caption}px;color:${t.text.muted};font-variant-numeric:tabular-nums;white-space:nowrap">${reference}</td>
        </tr></table>
      </td>
    </tr></table>`;
  }).join('');
}

/** Outros com o que o orçado não separa por categoria (sem categoria e categorias ocultas):
 * sem isso a soma dos desvios não fecha com a manchete. */
function _otherBucket(data, mode, m) {
  const other = data.other || {};
  if (mode === 'envelope') return other;
  const loose = [
    { name: m.t('category.uncategorized', 'Sem categoria'), spent: data.expenses?.uncategorized ?? 0, budgeted: 0 },
    { name: m.t('category.hidden', 'Categorias ocultas'), spent: data.expenses?.hidden ?? 0, budgeted: 0 },
  ].filter(category => category.spent !== 0);
  if (loose.length === 0) return other;
  const group = m.t('category.other', 'Outros');
  return { ...other, groups: [...(other.groups || []), { group, categories: loose }] };
}

/** Categorias que "Maiores desvios" mostra, por pilar — fonte única do HTML, do
 * texto e do filtro dos alertas. @param {any} data */
function _deviationBuckets(data, m = _spendingHelpers(null)) {
  const mode = data.budgetSemantics?.mode || 'tracking';
  return [
    { label: m.pillar('fixed'), bucket: data.fixos, seg: 'fixos' },
    { label: m.pillar('guiltFree'), bucket: data.guiltFree, seg: 'guilt' },
    { label: m.t('category.other', 'Outros'), bucket: _otherBucket(data, mode, m), seg: 'free' },
  ]
    .map(definition => ({ ...definition, categories: _topCategoryDeviations(definition.bucket || {}, mode) }))
    .filter(definition => definition.categories.length > 0);
}

function _buildCategoryDeviationsSection(t, r, data, m) {
  const mode = data.budgetSemantics?.mode || 'tracking';
  const buckets = _deviationBuckets(data, m).map(bucket => ({ ...bucket, color: t.seg[bucket.seg] }));
  if (buckets.length === 0) {
    return r.sectionCard({
      title: m.t('deviations.title', 'Maiores desvios'),
      content: r.emptyState(m.t('deviations.empty', 'Sem desvios de categoria neste período.')),
    });
  }
  const content = buckets.map(bucket => `<div style="margin-bottom:14px">
    <h3 style="margin:0 0 6px;font-size:${FS.body}px;color:${t.text.secondary};font-weight:${FW.bold}">${esc(bucket.label)}</h3>
    ${_categoryDeviationRows(t, bucket.categories, bucket.color, mode, data.income?.partial === true, m)}
  </div>`).join('');
  return r.sectionCard({ title: mode === 'envelope' ? m.t('deviations.envelopeTitle', 'Estados dos envelopes') : m.t('deviations.title', 'Maiores desvios'), content });
}

// ─── SEÇÃO: ALERTAS ───────────────────────────────────────────────────────────
// Severidade do bullet substitui o glifo de emoji antigo (🚨=bad, ⚠️=warn).

/** Rótulo único do link para o Plano, nas duas renderizações do mesmo e-mail.
 * @param {any} data @returns {string} */
function _planoLinkLabel(data, m = _spendingHelpers(null)) {
  return data.budgetSemantics?.mode === 'envelope' && !_isPreEnvelope(data)
    ? m.t('links.envelopes', 'Ver envelopes no Plano')
    : m.t('links.plan', 'Abrir Plano Consciente');
}

function _alertItems(data, m = _spendingHelpers(null)) {
  if (data.budgetSemantics?.mode === 'envelope') {
    if (data.budgetSemantics.available === false) {
      const detail = m.t('alerts.capacityUnavailable', 'Capacidade indisponível: {{reason}}.', {
        reason: data.budgetSemantics.reason || m.t('alerts.snapshotMissing', 'snapshot ausente'),
      });
      return [{ severity: 'warn', html: esc(detail), text: detail }];
    }
    if (_isPreEnvelope(data)) return [];
    // Mesma regra do Tracking: só o que "Estados dos envelopes" não mostra. O
    // A orçar negativo já está no Resultado.
    const shown = new Set(_deviationBuckets(data, m).flatMap(bucket => bucket.categories.map(c => `${c.group}|${c.name}`)));
    const items = (data.attention || []).filter(item =>
      item.type === 'overspent' && !shown.has(`${item.group}|${item.name}`));
    return items.map(item => {
      const detail = m.t('alerts.negativeEnvelope', 'Envelope negativo — {{name}}: {{amount}}.', { name: item.name, amount: m.fmt(item.amount) });
      return { severity: 'bad', html: esc(detail), text: detail };
    });
  }
  // Só o que "Maiores desvios" não mostra: a categoria que já está na lista,
  // com realizado e orçado, não vira alerta de novo.
  const shown = new Set(_deviationBuckets(data, m).flatMap(bucket => bucket.categories.map(c => `${c.group}|${c.name}`)));
  const alerts = [];
  const allGroups = [
    ...(data.fixos.groups || []),
    ...(data.guiltFree.groups || []),
    ...(data.other.groups || []),
  ];
  const unbudgeted = [];
  for (const g of allGroups) {
    for (const c of (g.categories || [])) {
      if (shown.has(`${g.group}|${c.name}`)) continue;
      if (c.budgeted === 0 && c.spent > 0) {
        // O alerta carrega a MAGNITUDE; a decomposição (gasto vs orçado) é da
        // seção "Maiores desvios", logo abaixo, que imprime os dois valores em
        // colunas. Reimprimi-los aqui era o mesmo número duas vezes na mesma
        // leitura — e é a seção de detalhe que perde sentido sem eles, não o
        // alerta.
        unbudgeted.push(c);
      } else if (c.budgeted > 0 && c.spent > c.budgeted * 1.5) {
        const detail = m.t('alerts.aboveBudget', '+{{pct}}% acima do orçado.', { pct: _pct(c.spent - c.budgeted, c.budgeted) });
        alerts.push({
          severity: 'warn',
          html: `<strong>${esc(c.name)}</strong> — ${detail}`,
          text: `${c.name} — ${detail}`,
        });
      }
    }
  }

  // Duas naturezas, dois tratamentos. "Estourou o orçado em 624%" é desvio de
  // gasto; "categoria sem orçamento definido" é orçamento não configurado — não
  // se conserta gastando menos, e sim abrindo o Plano. Depois que o #705 tirou
  // o teto de 3, uma lista extensa podia misturar os dois tipos linha a linha.
  //
  // O segundo tipo vira uma linha só, com destino — mesmo padrão do resumo de
  // estourados que o #711 adotou no matinal.
  if (unbudgeted.length > 0) {
    const total = unbudgeted.reduce((sum, c) => sum + c.spent, 0);
    const detail = m.t('alerts.unbudgeted', unbudgeted.length === 1
      ? '{{count}} categoria sem orçamento definido: {{total}} no total.'
      : '{{count}} categorias sem orçamento definido: {{total}} no total.', {
      count: unbudgeted.length, total: m.fmt(total),
    });
    alerts.push({ severity: 'bad', html: esc(detail), text: detail });
  }

  return alerts;
}

function _buildAlertsSection(r, data, m) {
  const alerts = _alertItems(data, m);
  if (alerts.length === 0) return '';
  // O destino das categorias sem orçamento (/plano) é o link do fim do e-mail,
  // o mesmo das versões HTML e texto; um segundo link igual aqui era repetição.
  return r.renderWhatMatters(alerts, { title: _alertsTitle(data, m) });
}

// ─── MONTAGEM COMPLETA ────────────────────────────────────────────────────────

/**
 * Builds the HTML email for the monthly spending report (Orçado vs Realizado).
 * @param {object} data  Return value of fetchMonthlySpendingReport()
 * @param {object} [themeOrOptions] tema novo ou opções legadas
 * @param {{ publicUrl?: string, preheader?: string, context?: any }} [maybeOptions]
 * @returns {string}
 */
function buildMonthlySpendingHtml(data, themeOrOptions = {}, maybeOptions = {}) {
  const { theme, options } = _spendingArgs(themeOrOptions, maybeOptions);
  const { publicUrl = '', preheader = null, context = null } = options;
  const m = _spendingHelpers(context);
  const t = theme;
  const r = createRenderers(t, { publicUrl, context });

  const monthLabel = _monthLabel(data.month, m);
  const isEnvelope = data.budgetSemantics?.mode === 'envelope';
  const header  = r.renderCompactHeader({
    reportName: isEnvelope ? m.t('reportName.envelope', 'Capacidade e gasto') : m.t('reportName.tracking', 'Orçado vs Realizado'),
    period: monthLabel,
  });
  const summary = _computeSpendingSummary(data);
  const preEnvelope = _isPreEnvelope(data);
  const gap     = isEnvelope ? null : _budgetGap(summary, data.income?.partial === true, m);
  const hero    = gap
    ? r.renderHero({ eyebrow: gap.eyebrow, value: gap.value,
      contextHtml: [gap.context, _payslipOutsideLine(data, m)].filter(Boolean).map(esc).join('<br>') })
    : preEnvelope
      ? r.renderHero({ eyebrow: m.t('gap.expense', 'Despesa do mês'), value: m.fmtPlain(summary.totalSpent), contextHtml: esc(m.t('preEnvelope.note', PRE_ENVELOPE_NOTE)) })
      : r.renderHero({
        eyebrow: m.t('hero.envelopeBalance', 'Saldo nos envelopes'),
        value: summary.fundingAvailable == null ? '—' : m.fmtPlain(summary.fundingAvailable),
      });

  const blocks = [
    header,
    hero,
    _buildKpiRow(t, r, data, summary, m),
    _buildIncomeSection(t, r, { ...data.income, budgetMode: data.budgetSemantics?.mode }, m),
    _buildBig4Section(t, r, data, m),
    preEnvelope ? '' : _buildCategoryDeviationsSection(t, r, data, m),
    _buildAlertsSection(r, data, m),
    r.dashLink('/plano', _planoLinkLabel(data, m)),
    r.renderFooter(),
  ];

  return r.renderEmailWrapper({
    title: _subject(data.month, data.budgetSemantics?.mode, m),
    preheader: isEnvelope ? _preheader(data, m) : (preheader || m.t('preheader.tracking', SPENDING_PREHEADER)),
    blocks,
    lang: context?.locale || 'pt-BR',
  });
}

function _resultTextLines(data, m) {
  const summary = _computeSpendingSummary(data);
  const unavailable = m.t('text.unavailable', 'indisponível');
  if (_isPreEnvelope(data)) {
    return [
      m.t('preEnvelope.note', PRE_ENVELOPE_NOTE),
      m.t('text.incomeReceived', 'Receita recebida: {{amount}}.', { amount: m.fmtPlain(_bankReceived(data.income)) }),
      ...[_payslipIncomeLine(data.income, m)].filter(Boolean),
      m.t('text.totalExpense', 'Despesa total: {{amount}}.', { amount: m.fmtPlain(summary.totalSpent) }),
    ];
  }
  if (data.budgetSemantics?.mode === 'envelope') {
    const funding = _envelopeFunding(data);
    return [
      m.t('text.envelopeBalance', 'Saldo nos envelopes: {{amount}}.', { amount: funding.available == null ? unavailable : m.fmtPlain(funding.available) }),
      m.t('text.incomeReceived', 'Receita recebida: {{amount}}.', { amount: m.fmtPlain(_bankReceived(data.income)) }),
      ...[_payslipIncomeLine(data.income, m)].filter(Boolean),
      m.t('text.totalExpense', 'Despesa total: {{amount}}.', { amount: m.fmtPlain(summary.totalSpent) }),
      m.t('text.capacity', 'Capacidade: {{amount}}.', { amount: funding.capacity == null ? unavailable : m.fmt(funding.capacity) }),
      m.t('text.toBudget', 'A orçar: {{amount}}.', { amount: data.budgetSemantics.toBudget == null ? unavailable : _signedAmount(data.budgetSemantics.toBudget, m) }),
    ];
  }
  const gap = _budgetGap(summary, data.income?.partial === true, m);
  return [
    `${gap.eyebrow}: ${gap.value}.`,
    gap.realized,
    _payslipOutsideLine(data, m),
  ].filter(Boolean);
}

function _big4TextLines(data, m) {
  const entries = _planRows(data, m);
  if (entries.length === 0) return [m.t('plan.empty', 'Sem dados de orçamento para os pilares.')];
  const reference = data.budgetSemantics?.mode === 'envelope' ? m.t('plan.target', 'alvo') : m.t('plan.budgeted', 'orçado');
  return entries.map(entry => entry.budgeted == null
    ? m.t('plan.textOutside', '{{label}}: {{spent}}, fora da comparação.', {
      label: entry.label, spent: m.fmtPlain(entry.spent),
    })
    : m.t('plan.textLine', '{{label}}: {{reference}} {{budgeted}}; realizado {{spent}}; diferença {{difference}}.', {
    label: entry.label, reference, budgeted: m.fmt(entry.budgeted),
    spent: m.fmtPlain(entry.spent), difference: _signedAmount(entry.spent - entry.budgeted, m),
  }));
}

/** Receita por fonte, como a seção do HTML. @param {any} income @param {any} m @returns {string[]} */
function _incomeTextLines(income, m) {
  const received = m.fmtPlain(_bankReceived(income));
  const lines = [income.budgeted > 0
    ? m.t('income.textReceived', 'Receita recebida: {{received}} de {{budgeted}} orçado.', {
      received, budgeted: m.fmt(income.budgeted),
    })
    : m.t('income.textReceivedNoBudget', 'Receita recebida: {{received}}; sem orçamento.', { received })];
  const sources = _incomeSources(income.categories || []);
  for (const category of sources.visible) {
    lines.push(category.budgeted > 0
      ? m.t('income.textSource', '{{name}}: {{received}} de {{budgeted}} orçado.', {
        name: category.name, received: m.fmt(category.received), budgeted: m.fmt(category.budgeted),
      })
      : m.t('income.textSourceNoBudget', '{{name}}: {{received}}; sem orçamento.', {
        name: category.name, received: m.fmtPlain(category.received),
      }));
  }
  if (sources.count > 0) lines.push(_restIncomeLine(sources, m));
  if (_payslipIncomeLine(income, m)) lines.push(_payslipIncomeLine(income, m));
  return lines;
}

function _deviationTextLines(data, m) {
  const mode = data.budgetSemantics?.mode || 'tracking';
  const partial = data.income?.partial === true;
  const lines = _deviationBuckets(data, m).flatMap(definition =>
    definition.categories.map(category => mode === 'envelope'
      ? m.t('category.textEnvelope', '{{pillar}} — {{name}}: gasto {{spent}}; capacidade {{budgeted}}; saldo {{balance}}.', {
        pillar: definition.label, name: category.name, spent: m.fmtPlain(category.spent),
        budgeted: m.fmtPlain(category.budgeted), balance: _signedAmount(category.available ?? 0, m),
      })
      : m.t('category.textTracking', '{{pillar}} — {{name}}: realizado {{spent}} de {{budgeted}} orçado; {{gap}}.', {
        pillar: definition.label, name: category.name, spent: m.fmtPlain(category.spent),
        budgeted: m.fmtPlain(category.budgeted), gap: _trackingGapText(category, partial, m),
      }),
    ));
  return lines.length > 0 ? lines : [m.t('deviations.empty', 'Sem desvios de categoria neste período.')];
}

function buildMonthlySpendingDocument(data, themeOrOptions = {}, maybeOptions = {}) {
  const { theme, options } = _spendingArgs(themeOrOptions, maybeOptions);
  const { publicUrl = '', context = null } = options;
  const m = _spendingHelpers(context);
  const isEnvelope = data.budgetSemantics?.mode === 'envelope';
  const subject = _subject(data.month, data.budgetSemantics?.mode, m);
  const alerts = _alertItems(data, m);
  const links = publicUrl
    ? [{ label: _planoLinkLabel(data, m), url: `${publicUrl}/plano` }]
    : [];
  const sections = [
    { heading: m.t('text.result', 'Resultado'), lines: _resultTextLines(data, m) },
    ...(isEnvelope ? [] : [{ heading: m.t('text.income', 'Receita'), lines: _incomeTextLines(data.income, m) }]),
    { heading: m.t('plan.title', 'Plano Consciente'), lines: _big4TextLines(data, m) },
    ...(_isPreEnvelope(data) ? [] : [{ heading: isEnvelope ? m.t('deviations.envelopeTitle', 'Estados dos envelopes') : m.t('deviations.title', 'Maiores desvios'), lines: _deviationTextLines(data, m) }]),
    ...(alerts.length > 0 ? [{ heading: _alertsTitle(data, m), lines: alerts.map(alert => alert.text) }] : []),
  ];
  if (links.length === 0) {
    sections.push({ heading: m.t('text.links', 'Links'), lines: [m.t('text.noLinks', 'Nenhum link configurado.')] });
  }
  const preheader = _preheader(data, m);
  return createEmailDocument({
    subject,
    preheader,
    html: buildMonthlySpendingHtml(data, theme, { publicUrl, preheader, context }),
    text: renderTextDocument({
      title: subject,
      preheader,
      sections,
      links,
    }),
  });
}

// O envio agendado usa o mês fechado e ocorre no fim do primeiro dia útil.
async function sendMonthlySpendingReport(emailConfig, data, context = null) {
  const resolved = resolveEmailContext(context);
  const m = _spendingHelpers(resolved);
  const document = buildMonthlySpendingDocument(
    data,
    getTheme(),
    { publicUrl: emailConfig.publicUrl, context: resolved },
  );
  log(m.t('log.sending', '📧 Enviando relatório "{{subject}}"...', { subject: document.subject }));
  await send(emailConfig, document);
}

module.exports = {
  buildMonthlySpendingHtml,
  buildMonthlySpendingDocument,
  sendMonthlySpendingReport,
};
