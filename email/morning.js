'use strict';
// @ts-check
const { log }                                      = require('../lib/utils.js');
const { getTheme, createRenderers, balanceTotals, cardTextLines, esc } = require('./theme.js');
const { createEmailDocument, renderTextDocument }  = require('./document.js');
const { send }                                     = require('./transport.js');
const { agendaTodayOrder }                         = require('../web/dashboard-model.js');
const { overdraftInUseAccounts }                   = require('../lib/alert-types.js');

// ─── AGENDA DO DIA (primeiro sync do dia) ────────────────────────────────────
// Estrutura de `data`:
//   { date, schedules: [{name, amount, paid}], onBudgetBalances: [{name,balance}],
//     favoriteBalances: [{id,name,balance,isCreditCard}],
//     overdraftInUse: [{name,balance,tier,pct,limit}], creditCardInUse: [{name,balance}],
//     dailyBudget: saída de `fetchDailyBudgetTracking` (folga até o salário) ou do Envelope | null,
//     budgetMode: 'tracking'|'envelope',
//     overBudget: { total, categories: [{name, group, budgeted, excess}] },
//     predictiveAlerts: [{category, groupName, kind, overrun, spent, budgeted,
//                         projectedMonthEnd, projectedOverrun, realizedOverrun, pctUsed}] }
// `overBudget` é o conjunto SEM piso do relatório (mesmo do Plano); `predictiveAlerts`
// é a lista com piso de ruído, usada só para `emRitmo`/`subFinanciado`. `kind` é
// 'estourado' | 'overspent' | 'emRitmo' | 'subOrcado' | 'subFinanciado' e `overrun` é o
// número que importa para ele (ver computePredictiveAlerts em actual/insights.js).

/** @param {ReturnType<typeof import('./theme.js').createRenderers>} r */
function _morningHelpers(context, r) {
  return {
    context,
    t: (key, legacy, values) => context ? context.t('morning:' + key, values)
      : (values ? String(legacy).replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values[name] ?? '')) : legacy),
    fmt: r.formatters.fmt,
    fmtAcct: r.formatters.fmtAcct,
    formatDate: r.formatters.formatDate,
    dateShort: r.formatters.dateShort,
    isoDayMonth: r.formatters.isoDayMonth,
    overdueDate: r.formatters.overdueDate,
    locale: context?.locale || 'pt-BR',
  };
}

function _buildSchedulesTableHtml(r, t, schedules, m) {
  if (schedules.length === 0) return r.emptyState(m.t('table.empty', 'Sem agendamentos hoje.'));
  return r.renderDataTable({
    columns: [
      { label: m.t('table.schedule', 'Agendamento') },
      { label: m.t('table.value', 'Valor'), align: 'right', width: 92 },
      { label: m.t('table.status', 'Status'), align: 'right', width: 80 },
    ],
    rows: schedules.map(s => {
      const isDebit = s.amount < 0;
      // Vence hoje = meio-termo (âmbar); a receber é informação, não conquista
      // (nada aconteceu ainda); pago/recebido = de-emphasis com ✓.
      const status = s.paid
        ? r.pill(isDebit ? m.t('status.paid', 'Pago') : m.t('status.received', 'Recebido'), 'mute', { glyph: '✓' })
        : isDebit ? r.pill(m.t('status.dueToday', 'Vence hoje'), 'warn')
          : r.pill(m.t('status.receivable', 'A receber'), 'info');
      const amt = s.paid
        ? `<span style="color:${t.text.muted};white-space:nowrap">${isDebit ? '−' : '+'}${m.fmt(s.amount)}</span>`
        : r.signedAmount(s.amount, { transfer: s.transfer });
      return [s.name, { html: amt }, { html: status }];
    }),
  });
}

function _buildOverdueTableHtml(r, t, overdue, m) {
  if (overdue.length === 0) return '';
  return r.renderDataTable({
    columns: [
      { label: m.t('table.schedule', 'Agendamento') },
      { label: m.t('table.value', 'Valor'), align: 'right', width: 92 },
      { label: m.t('table.dueDate', 'Vencimento'), width: 72 },
      { label: m.t('table.situation', 'Situação'), align: 'right', width: 96 },
    ],
    rows: overdue.map(s => {
      const dueDateFmt = m.overdueDate(s.adjustedDate ?? s.dueDate);
      const daysLabel  = m.context ? m.t('daysLate', '{{count}} dias', { count: s.daysLate })
    : (s.daysLate === 1 ? '1 dia' : `${s.daysLate} dias`);
      return [
        s.name,
        { html: r.signedAmount(s.amount, { transfer: s.transfer }) },
        dueDateFmt,
        { html: r.pill(m.t('daysLatePill', '{{days}} de atraso', { days: daysLabel }), 'bad') },
      ];
    }),
    // Em 390px, a data absoluta é informação secundária: dias de atraso
    // preserva a urgência e evita que quatro colunas forcem overflow.
    mobileColumns: [0, 1, 3],
  });
}

// Prioridades antecipam riscos que ainda podem ser evitados. Atrasos e cheque
// especial têm blocos de detalhe próprios abaixo e não entram aqui, para que o
// mesmo alerta não seja anunciado duas vezes no e-mail.
//
// O contrato acima ("que ainda podem ser evitados") é o que decide o que cada
// `kind` de alerta preditivo vira aqui — e foi ele que o matinal de 10/08/2026
// quebrou, listando 13 bullets dos quais 9 eram fatos consumados:
//
//   emRitmo    bullet próprio. É o conjunto ainda evitável — a razão da seção.
//   estourado  UMA linha de resumo com a soma. Já aconteceu; não cabe numa
//              agenda do dia item por item, mas sumir seria esconder o buraco.
//              O detalhe mora no card "Análise Preditiva do Mês" (/relatorios),
//              para onde a seção passa a linkar — resumir COM destino é
//              triagem, resumir sem destino é o suspense que o #705 proibiu.
//   subOrcado  nada. "Orçado R$1.000 para quem gasta R$2.200/mês" é problema de
//              orçamento mensal, não item de hoje.
// A folga Envelope falha por motivos que se consertam em lugares diferentes;
// o e-mail diz qual, nunca o código interno.
const FOLGA_UNAVAILABLE = {
  envelope_pool_not_configured: 'escolha as categorias da folga diária na Configuração',
  envelope_category_missing: 'uma categoria da folga diária não existe mais; corrija na Configuração',
  envelope_overallocated: 'A orçar está negativo',
  mixed_currency_on_budget: 'há conta em dólar no orçamento',
};

// Envelope sem cobertura NÃO é curto por construção como `emRitmo`: todo
// envelope subfinanciado entra. Os maiores vão item a item; o resto vira uma
// linha com o total e o link do Plano — resumo COM destino, não o suspense que
// o #705 proibiu.
const UNCOVERED_SHOWN = 3;

/** @param {any} data */
function _uncoveredSplit(data) {
  const isEnvelope = data.budgetMode === 'envelope' || data.budgetSemantics?.mode === 'envelope';
  const uncovered = isEnvelope
    ? (data.predictiveAlerts ?? []).filter(alert => alert.kind === 'subFinanciado')
      .sort((left, right) => right.overrun - left.overrun)
    : [];
  return { shown: uncovered.slice(0, UNCOVERED_SHOWN), hidden: uncovered.slice(UNCOVERED_SHOWN) };
}

/** @param {any} alert @param {boolean} isEnvelope * @param {ReturnType<typeof _morningHelpers>} m */
function _alertBullet(alert, isEnvelope, m) {
  const usage = alert.pctUsed == null ? m.t('priority.noCapacity', 'sem capacidade')
    : m.t('priority.used', '{{pct}}% usado', { pct: Math.round(alert.pctUsed * 100) });
  const tail = isEnvelope
    ? m.t('priority.envelopeDetail', '{{category}} {{state}}: {{usage}}, projeção −{{amount}} de saldo.', {
      category: alert.category,
      state: alert.kind === 'subFinanciado'
        ? m.t('priority.envelopeState.uncovered', 'sem cobertura')
        : m.t('priority.envelopeState.overrun', 'no ritmo de estourar'),
      usage, amount: m.fmt(alert.overrun),
    })
    : m.t('priority.trackingDetail', '{{category}} no ritmo de estourar: {{usage}}, projeção +{{amount}}.', {
      category: alert.category, usage, amount: m.fmt(alert.overrun),
    });
  return { severity: 'warn', html: esc(tail), text: tail };
}

function _buildPriorityBullets(data, m) {
  const bullets = [];
  const isEnvelope = data.budgetMode === 'envelope' || data.budgetSemantics?.mode === 'envelope';

  if (data.dailyBudget?.mode === 'envelope' && data.dailyBudget.available !== true) {
    const reason = FOLGA_UNAVAILABLE[data.dailyBudget.reason]
      ? m.t('priority.folga.' + data.dailyBudget.reason, FOLGA_UNAVAILABLE[data.dailyBudget.reason])
      : m.t('priority.folgaUnknown', 'o orçamento do mês não pôde ser lido');
    const text = m.t('priority.folgaUnavailable', 'Folga diária indisponível: {{reason}}.', { reason });
    bullets.push({ severity: 'warn', html: esc(text), text });
  } else if (data.dailyBudget?.mode === 'envelope' && data.dailyBudget.perDay < 0) {
    const text = m.t('priority.freeNegative', 'Gasto livre negativo hoje: −{{amount}}.', {
      amount: m.fmt(Math.abs(data.dailyBudget.perDay)),
    });
    bullets.push({ severity: 'bad', html: esc(text), text });
  } else if (data.dailyBudget && data.dailyBudget.mode !== 'envelope' && data.dailyBudget.available < 0) {
    // Folga até o salário (Tracking): sem folga, o número é o que falta.
    const folga = data.dailyBudget;
    const text = folga.untilSalary
      ? m.t('priority.noAllowanceUntilSalary', 'Sem folga até o salário ({{date}}): faltam {{amount}}, sem contar receita a receber nem cheque especial.', {
        date: m.dateShort(folga.until), amount: m.fmt(-folga.available),
      })
      : m.t('priority.noAllowanceUntil', 'Sem folga até {{date}}: faltam {{amount}}, sem contar receita a receber nem cheque especial.', {
        date: m.dateShort(folga.until), amount: m.fmt(-folga.available),
      });
    bullets.push({ severity: 'bad', html: esc(text), text });
  }

  for (const alert of (data.predictiveAlerts ?? []).filter(item => item.kind === 'emRitmo'))
    bullets.push(_alertBullet(alert, isEnvelope, m));
  const { shown, hidden } = _uncoveredSplit(data);
  for (const alert of shown) bullets.push(_alertBullet(alert, true, m));
  if (hidden.length > 0) {
    const total = hidden.reduce((sum, alert) => sum + alert.overrun, 0);
    const text = m.context
      ? m.t('priority.hiddenEnvelopes', 'e mais {{count}} envelopes sem cobertura: −{{amount}} de saldo projetado.', {
        count: hidden.length, amount: m.fmt(total),
      })
      : `e mais ${hidden.length} ${hidden.length === 1 ? 'envelope' : 'envelopes'} sem cobertura: −${m.fmt(total)} de saldo projetado.`;
    bullets.push({ severity: 'warn', html: text, text });
  }

  // O conjunto "acima do orçado / envelopes negativos" do mês vem do relatório
  // (`overBudget`), o MESMO que o banner "Despesas excedidas" do Plano mostra.
  // NÃO sai de `predictiveAlerts`: aquela lista passa pelos pisos de ruído de
  // `computePredictiveAlerts` (R$50 e 15% do orçado).
  // Um resumo matinal chegou a anunciar menos categorias e um total menor que o
  // do Plano, porque um estouro pequeno sumia no piso e o resumo mentia por omissão.
  const excess = data.overBudget ?? { total: 0, categories: [] };
  const burst  = excess.categories ?? [];
  if (burst.length > 0) {
    const total = Number.isFinite(excess.total)
      ? excess.total
      : burst.reduce((sum, c) => sum + c.excess, 0);
    const text  = m.context
      ? (isEnvelope
        ? m.t('priority.burstEnvelope', '{{count}} envelopes já ficaram negativos: −{{total}} no total.', { count: burst.length, total: m.fmt(total) })
        : m.t('priority.burstTracking', '{{count}} categorias já estouraram o orçamento: +{{total}} no total.', { count: burst.length, total: m.fmt(total) }))
      : (isEnvelope
        ? `${burst.length} ${burst.length === 1 ? 'envelope já ficou negativo' : 'envelopes já ficaram negativos'}: −${m.fmt(total)} no total.`
        : `${burst.length} ${burst.length === 1 ? 'categoria já estourou' : 'categorias já estouraram'} o orçamento: +${m.fmt(total)} no total.`);
    bullets.push({ severity: 'bad', html: text, text });
  }

  return bullets;
}

/** Fatura no vencimento nominal e, quando distinto, no prazo útil de pagamento. */
function _dueBillLines(data, m) {
  return (data.closedBillCards || [])
    .filter(b => b.amount > 0 && (b.due === data.date || b.payBy === data.date))
    .map(b => m.t('dueBills.line', '{{name}}: {{estimate}}{{amount}} ({{estimated}}até {{date}})', {
      name: b.name,
      estimate: b.estimated ? '~' : '',
      amount: m.fmt(b.amount),
      estimated: b.estimated ? m.t('dueBills.estimated', 'estimada, ') : '',
      date: m.isoDayMonth(b.payBy),
    }));
}

function _dueBillsHtml(data, r, m) {
  const lines = _dueBillLines(data, m);
  return lines.length ? r.sectionCard({ title: m.t('dueBills.title', 'Fatura fechada a pagar'), attn: 'warn',
    content: lines.map(line => `<p>${esc(line)}</p>`).join(''),
    link: { path: '/contas', label: m.t('dueBills.link', 'Ver faturas em Contas') } }) : '';
}

function _buildMorningBriefingModel(data, m) {
  const dateObj  = new Date(data.date + 'T12:00:00');
  const dayName  = dateObj.toLocaleDateString(m.locale === 'en' ? 'en-US' : 'pt-BR', { weekday: 'long' });
  const dateBR   = m.formatDate(data.date);
  const dateShort = m.dateShort(data.date);

  // A ordem da seção "Hoje" do Dashboard: receita recebida, pagamento feito,
  // receita a receber, pagamento pendente. A regra é uma só (`agendaTodayOrder`);
  // aqui o agendamento chega com `paid` em vez de `status`.
  /** @type {Array<{name: string, amount: number, paid: boolean, status: string}>} */
  const today          = (data.schedules || []).map(s => ({ ...s, status: s.paid ? 'paid' : 'pending' }));
  const schedules      = agendaTodayOrder(today);
  const pendingDebits  = schedules.filter(s => !s.paid && s.amount < 0);
  const pendingCredits = schedules.filter(s => !s.paid && s.amount > 0);
  const totalPending   = pendingDebits.reduce((s, sc) => s + Math.abs(sc.amount), 0);
  const totalIncoming  = pendingCredits.reduce((s, sc) => s + sc.amount, 0);

  const overdue = data.overdueSchedules || [];

  // Severidade da seção "Atrasados": só escala para vermelho com um
  // PAGAMENTO atrasado há mais de 7 dias. `fetchOverdueSchedules()` não filtra
  // por sinal, então "atrasado" também pode ser receita a receber — dinheiro
  // que não chegou merece âmbar, não a cor de emergência reservada a uma
  // pendência do próprio usuário.
  //
  // Essa régua já existia duas vezes e divergia: aqui, sobre `overduePayable`,
  // para colorir o hero; e no builder, sobre TODOS os atrasados, para colorir a
  // seção. Com o hero sem chrome (ver renderHero), sobra uma só — a mais
  // criteriosa.
  const overduePayable = overdue.filter(s => s.amount < 0);
  const maxPayableDaysLate = overduePayable.length > 0 ? Math.max(...overduePayable.map(s => s.daysLate)) : 0;

  // Saldos: "Contas" sem cartão e "Cartões" na própria linha — `balanceTotals`
  // é a soma única dos e-mails (email/theme.js).
  const totals = balanceTotals(data.accountBalances);
  const onBudgetTotal = totals ? totals.onBudgetTotal : 0;
  const cardsTotal = totals ? totals.cardsTotal : undefined;
  const cardLines = totals ? totals.cardLines : undefined;
  const dayCap = dayName.charAt(0).toUpperCase() + dayName.slice(1);
  const priorityBullets = _buildPriorityBullets(data, m);
  // O link só existe quando existe o resumo que ele promete detalhar — e tem que
  // levar a uma tela que MOSTRE esse detalhe. Até 11/09/2026 ele apontava para
  // /relatorios, onde vivia o quadro "Análise preditiva"; o rearranjo daquele dia
  // tirou o quadro de todas as páginas (sobrou só o alerta de Pushover) e o link
  // ficou prometendo uma tela que não existe mais. Quem mostra categoria estourada
  // do mês é o Plano, por grupo e por categoria.
  const isEnvelope = data.budgetMode === 'envelope' || data.budgetSemantics?.mode === 'envelope';
  const hasBurst = (data.overBudget?.categories ?? []).length > 0;
  const priorityLink = hasBurst
    ? { path: '/plano', label: isEnvelope
      ? m.t('priority.link.envelopes', 'Ver envelopes negativos')
      : m.t('priority.link.categories', 'Ver categorias acima do orçado') }
    : _uncoveredSplit(data).hidden.length > 0
      ? { path: '/plano', label: m.t('priority.link.plan', 'Ver envelopes no Plano') } : undefined;
  const scheduleCount = schedules.length;
  const overdueCount = overdue.length;
  const contextHtml = [
    m.t('context.receivable', '+{{amount}} a receber hoje', { amount: m.fmt(totalIncoming) }),
    m.context ? m.t('context.schedules', '{{count}} agendamentos', { count: scheduleCount })
      : `${scheduleCount} ${scheduleCount === 1 ? 'agendamento' : 'agendamentos'}`,
    m.context ? m.t('context.overdue', '{{count}} atrasados', { count: overdueCount })
      : `${overdueCount} ${overdueCount === 1 ? 'atrasado' : 'atrasados'}`,
  ].join(' · ');

  const favorites = data.favoriteBalances || [];

  return {
    dateBR, dateShort, dayCap, schedules, overdue, totalPending, totalIncoming,
    maxPayableDaysLate, priorityBullets, priorityLink, scheduleCount, overdueCount,
    contextHtml, onBudgetTotal, cardsTotal, cardLines, favorites,
    hasBalances: totals !== null,
    hasFavorites: favorites.length > 0,
  };
}

function _buildMorningPreheader(priorityCount, scheduleCount, m) {
  if (!m.context) {
    return `${priorityCount} ${priorityCount === 1 ? 'prioridade' : 'prioridades'} e `
      + `${scheduleCount} ${scheduleCount === 1 ? 'agendamento' : 'agendamentos'} para hoje.`;
  }
  return m.t('preheader', '{{priorities}} e {{schedules}} para hoje.', {
    priorities: m.t('context.priorities', '{{count}} prioridades', { count: priorityCount }),
    schedules: m.t('context.schedules', '{{count}} agendamentos', { count: scheduleCount }),
  });
}

/** @typedef {{ publicUrl?: string, preheader?: string, context?: ReturnType<typeof import('../lib/i18n.js').createLocaleContext> }} MorningHtmlOptions */

function buildMorningBriefingHtml(data, theme, /** @type {MorningHtmlOptions} */ { publicUrl = '', preheader, context } = {}) {
  const r = createRenderers(theme, { publicUrl, context });
  const m = _morningHelpers(context, r);
  const model = _buildMorningBriefingModel(data, m);
  const schedulesHtml = _buildSchedulesTableHtml(r, theme, model.schedules, m);
  const overdueHtml = _buildOverdueTableHtml(r, theme, model.overdue, m);
  /** @type {'warn'|'danger'} */
  const overdueAttn = model.maxPayableDaysLate > 7 ? 'danger' : 'warn';
  // Um destino, um link: com favoritas e saldos, "Ver saldos e contas" saía duas
  // vezes seguidas. Fica no bloco de baixo (Saldos); sem saldos, nas favoritas.
  const favoritesHtml = model.hasFavorites
    ? r.sectionCard({
        title: m.t('sections.favorites', 'Contas favoritas'),
        content: r.renderFavoriteBalances(model.favorites),
        link: model.hasBalances ? undefined : { path: '/contas', label: m.t('links.balances', 'Ver saldos e contas') },
      })
    : '';
  const balancesSummaryHtml = model.hasBalances
    ? r.renderBalancesSummary({
        title: m.t('sections.balances', 'Saldos'),
        onBudgetTotal: model.onBudgetTotal,
        cardsTotal: model.cardsTotal,
        cardLines: model.cardLines,
        link: { path: '/contas', label: m.t('links.balances', 'Ver saldos e contas') },
      })
    : '';

  const body = [
    r.renderCompactHeader({ reportName: m.t('reportName', 'Agenda do dia'), period: `${model.dayCap} · ${model.dateBR}` }),
    r.renderDataNotice(data.dataNotice),
    r.renderHero({ eyebrow: m.t('hero.eyebrow', 'A pagar hoje'), value: m.fmt(model.totalPending),
      contextHtml: model.contextHtml, note: m.t('hero.note', 'Só os agendamentos de hoje que ainda não foram pagos. Atrasados e faturas de cartão aparecem em blocos próprios e ficam fora deste valor.') }),
    r.renderPriorityList(model.priorityBullets, { link: model.priorityLink }),
    model.overdue.length > 0
      ? r.sectionCard({ title: m.t('sections.overdue', 'Atrasados'), content: overdueHtml, attn: overdueAttn })
      : '',
    r.sectionCard({
      title: m.t('sections.schedules', 'Agendamentos de hoje'),
      content: schedulesHtml,
      link: { path: '/agendamentos', label: m.t('links.agenda', 'Ver agenda completa') },
    }),
    _dueBillsHtml(data, r, m),
    r.renderOverdraftAlert(data.overdraftInUse),
    favoritesHtml,
    balancesSummaryHtml,
    r.renderFooter(),
  ];

  return r.renderEmailWrapper({
    title: m.t('subject', 'Agenda do dia — {{date}}', { date: model.dateShort }),
    preheader: preheader || _buildMorningPreheader(model.priorityBullets.length, model.scheduleCount, m),
    blocks: body,
    lang: context?.locale || 'pt-BR',
  });
}

function _signedAmount(amount, m) {
  return `${amount < 0 ? '−' : '+'}${m.fmt(Math.abs(amount))}`;
}

function _overdraftTextLines(accounts, m) {
  return overdraftInUseAccounts(accounts).map(account =>
    m.t('overdraftLine', 'Cheque especial em uso em {{name}} — saldo −{{amount}}.', {
      name: account.name,
      amount: m.fmtAcct(Math.abs(account.balance), account.name),
    }),
  );
}

function _favoriteTextLines(favorites, m) {
  return favorites.map(a =>
    `${a.name}: ${a.balance < 0 ? '−' : '+'}${m.fmtAcct(Math.abs(a.balance), a.name)}`,
  );
}

/**
 * @param {any} data @param {any} theme
 * @param {{ publicUrl?: string, context?: ReturnType<typeof import('../lib/i18n.js').createLocaleContext> }} [options]
 */
function buildMorningBriefingDocument(data, theme, { publicUrl = '', context } = {}) {
  const r = createRenderers(theme, { publicUrl, context });
  const m = _morningHelpers(context, r);
  const model = _buildMorningBriefingModel(data, m);
  const subject = m.t('subject', 'Agenda do dia — {{date}}', { date: model.dateShort });
  const preheader = _buildMorningPreheader(model.priorityBullets.length, model.scheduleCount, m);
  const scheduleLines = [
    ...model.overdue.map(schedule => m.t('text.overdueLine', 'Atrasado — {{name}}: {{signed}} ({{days}} de atraso)', {
      name: schedule.name,
      signed: _signedAmount(schedule.amount, m),
      days: m.context ? m.t('daysLate', '{{count}} dias', { count: schedule.daysLate })
        : (schedule.daysLate === 1 ? '1 dia' : `${schedule.daysLate} dias`),
    })),
    ...model.schedules.map(schedule => `${schedule.name}: ${_signedAmount(schedule.amount, m)} (${m.t(schedule.paid ? 'text.status.paid' : schedule.amount < 0 ? 'text.status.pending' : 'text.status.receivable', schedule.paid ? 'pago' : schedule.amount < 0 ? 'pendente' : 'a receber')})`),
  ];
  const balanceLines = model.hasBalances
    ? [
        `${m.context ? m.context.t('email:accounts') : 'Contas'}: ${_signedAmount(model.onBudgetTotal, m)}`,
        ...(model.cardLines ? cardTextLines(model.cardLines, m.context)
          : model.cardsTotal === undefined ? []
            : [`${m.context ? m.context.t('email:cards') : 'Cartões'}: ${_signedAmount(model.cardsTotal, m)}`]),
      ]
    : [];
  const favoriteLines = model.hasFavorites ? _favoriteTextLines(model.favorites, m) : [];
  const dueLines = _dueBillLines(data, m);
  const links = publicUrl
    ? [
        { label: m.t('links.agenda', 'Ver agenda completa'), url: `${publicUrl}/agendamentos` },
        ...(dueLines.length ? [{ label: m.t('dueBills.link', 'Ver faturas em Contas'), url: `${publicUrl}/contas` }] : []),
        ...(model.priorityLink ? [{ label: model.priorityLink.label, url: `${publicUrl}${model.priorityLink.path}` }] : []),
        ...(model.hasFavorites || model.hasBalances ? [{ label: m.t('links.balances', 'Ver saldos e contas'), url: `${publicUrl}/contas` }] : []),
      ]
    : [];
  const overdraftLines = _overdraftTextLines(data.overdraftInUse, m);
  const text = renderTextDocument({
    title: subject,
    preheader,
    sections: [
      { heading: m.t('text.overview', 'Visão geral'), lines: [
        m.t('text.payToday', 'A pagar hoje: {{amount}}', { amount: m.fmt(model.totalPending) }),
        m.t('text.receiveToday', 'A receber hoje: {{amount}}', { amount: m.fmt(model.totalIncoming) }),
        m.context ? m.t('text.schedulesToday', '{{count}} agendamentos para hoje', { count: model.scheduleCount })
          : `${model.scheduleCount} ${model.scheduleCount === 1 ? 'agendamento' : 'agendamentos'} para hoje`,
        m.context ? m.t('text.overdueCount', '{{count}} atrasados', { count: model.overdueCount })
          : `${model.overdueCount} ${model.overdueCount === 1 ? 'atrasado' : 'atrasados'}`,
      ] },
      { heading: m.t('text.priorities', 'Prioridades'), lines: model.priorityBullets.map(bullet => bullet.text) },
      ...(overdraftLines.length > 0 ? [{ heading: m.t('text.overdraft', 'Cheque especial'), lines: overdraftLines }] : []),
      { heading: m.t('text.schedules', 'Agendamentos'), lines: scheduleLines },
      ...(dueLines.length ? [{ heading: m.t('dueBills.title', 'Fatura fechada a pagar'), lines: dueLines }] : []),
      ...(favoriteLines.length > 0 ? [{ heading: m.t('text.favorites', 'Contas favoritas'), lines: favoriteLines }] : []),
      { heading: m.t('text.balances', 'Saldos'), lines: balanceLines },
    ],
    links,
  });

  return createEmailDocument({
    subject,
    preheader,
    html: buildMorningBriefingHtml(data, theme, { publicUrl, preheader, context }),
    text,
  });
}

async function sendMorningBriefing(emailConfig, data, context) {
  const theme = getTheme();
  log('\n📧 Gerando agenda do dia...');
  await send(emailConfig, buildMorningBriefingDocument(data, theme, { publicUrl: emailConfig.publicUrl, context }));
}

module.exports = { buildMorningBriefingHtml, buildMorningBriefingDocument, sendMorningBriefing };
