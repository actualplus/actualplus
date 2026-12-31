'use strict';
// @ts-check
const { log }                                               = require('../lib/utils.js');
const { getTheme, createRenderers, balanceTotals, destinoTextLines, overdraftChangeLines, esc, FS, FW, LH, isPillarUnavailable, fmtReserveCoverage, createFormatters } = require('./theme.js');
const { send }                                             = require('./transport.js');
const { createEmailDocument, renderTextDocument }           = require('./document.js');
const { fmtPercent, pillarLabel, countPillarsOnTrack } = require('../lib/format-shared.js');
const { reserveLiquidityText } = require('../web/dashboard-model.js');
const { makeT, monthName, monthNameLower } = require('./localize.js');
const { resolveEmailContext } = require('./period.js');
const Indicadores = require('./indicadores.js');

// ─── RELATÓRIO EXECUTIVO MENSAL ──────────────────────────────────────────────

/** Resgate da Reserva só vira Prioridade acima desta fração da despesa média
 * mensal; abaixo dela fica só no bloco da Reserva. */
const RESERVE_WITHDRAWAL_PRIORITY_SHARE = 0.05;

/** Sem despesa média conhecida não há piso: o resgate continua Prioridade.
 * @param {number} net centavos, negativo no resgate
 * @param {number|null|undefined} avgSpending centavos */
function _isRelevantReserveWithdrawal(net, avgSpending) {
  if (!(net < 0)) return false;
  const average = Number(avgSpending);
  return !(average > 0) || -Number(net) > average * RESERVE_WITHDRAWAL_PRIORITY_SHARE;
}

const EXECUTIVE_PREHEADER = 'Resultado, aportes, patrimônio e reserva.';
const NO_EXECUTIVE_PRIORITIES = 'Nenhuma prioridade crítica neste fechamento.';

function _execHelpers(context) {
  const f = createFormatters(context);
  return {
    context,
    t: makeT(context, 'executive'),
    f,
    fmt: f.fmt,
    fmtPlain: f.fmtPlain,
    fmtPercent: f.fmtPercent,
    month: index => monthName(context, index),
    monthLower: index => monthNameLower(context, index),
    pillar: key => context?.t('common:pillars.' + key) ?? pillarLabel(key),
  };
}

function _executiveSubject(data, m) {
  const monthName = m.monthLower(data.month);
  return m.t('subject', 'Executivo mensal — {{month}}/{{year}}{{retroactive}}', {
    month: monthName, year: data.year,
    retroactive: data.retroactive ? m.t('subject.retroactive', ' (retroativo)') : '',
  });
}

// Pilares numa linha só. O dono dos pilares é o e-mail Plano Consciente, que
// sai na mesma manhã com cartões, histórico e aderência; repetir aqui a grade
// de quatro cartões era o mesmo percentual duas vezes (três, com o Orçado vs
// Realizado). A linha diz quantos ficaram em dia e quais não, e aponta para lá.
/** @param {any} big4 @param {any} m @returns {string|null} */
function _pillarSummary(big4, m) {
  if (!big4) return null;
  const present = /** @type {Array<[string, any]>} */ ([
    ['fixed', big4.fixed], ['guiltFree', big4.guiltFree], ['savings', big4.savings], ['investment', big4.investment],
  ]).filter(([, item]) => item);
  const { ok, total, off } = countPillarsOnTrack(big4);
  // Pilar sem medição é declarado, nunca some da conta calado.
  const unmeasured = present.filter(([, item]) => isPillarUnavailable(item)).map(([key]) => m.pillar(key));
  const tail = unmeasured.length > 0
    ? m.t('pillars.unmeasuredTail', ' · sem medição: {{names}}', { names: unmeasured.join(', ') })
    : '';
  if (total === 0) {
    return unmeasured.length > 0
      ? m.t('pillars.noneMeasured', 'Pilares sem medição: {{names}}.', { names: unmeasured.join(', ') })
      : null;
  }
  return m.t('pillars.summary', '{{ok}}/{{total}} pilares em dia{{off}}{{tail}}.', {
    ok, total, tail,
    off: off.length > 0 ? m.t('pillars.off', ' — fora: {{names}}', { names: off.map(m.pillar).join(', ') }) : '',
  });
}

function _buildExecPillarsHtml(r, t, big4, monthCap, m) {
  const summary = _pillarSummary(big4, m);
  if (!summary) return '';
  const monthStr = big4.prevMonth
    ? (() => { const [y, mo] = big4.prevMonth.split('-').map(Number); return m.month(mo) + ' ' + y; })()
    : monthCap;
  return r.sectionCard({
    title: m.t('sections.plan', 'Plano Consciente'),
    scope: monthStr,
    content: `<p style="margin:0;font-size:${FS.body}px;line-height:${LH.normal};color:${t.text.primary}">${esc(summary)}</p>`,
    link: { path: '/plano', label: m.t('links.plan', 'Abrir Plano Consciente') },
  });
}

// Fluxo de conta (aportes/resgates/líquido) como lista .kv-row — total com
// borda superior e valor com cor semântica, sem tint de fundo. `link` (opcional)
// vai para o dashboard — F3 aponta para /plano (pilares Investimentos/Reserva).
function _buildExecFlowBlockHtml(r, t, title, flow, link, m) {
  const bal = flow.balance ?? 0;
  const note = flow.extraordinary > 0
    ? `<p style="margin:10px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${esc(_payrollContributionLines({ extraordinary: flow.extraordinary }, m)[0])}</p>`
    : '';
  const content = `
    ${r.renderKvRow({ label: m.t('flow.grossIn', 'Aportes brutos'), value: m.fmt(flow.grossIn) })}
    ${flow.payroll > 0 ? r.renderKvRow({ label: m.t('flow.payslip', 'Aporte pelo holerite'), value: m.fmt(flow.payroll) }) : ''}
    ${r.renderKvRow({ label: m.t('flow.out', 'Resgates'), value: flow.grossOut > 0 ? r.signedAmount(-flow.grossOut, { transfer: true }) : m.fmt(0), variant: undefined })}
    ${r.renderKvRow({ label: m.t('flow.net', 'Aporte líquido do mês'), value: r.signedAmount(flow.net, { transfer: true }), variant: 'net' })}
    ${bal > 0 ? r.renderKvRow({ label: m.t('flow.cash', 'Caixa no fechamento'), value: m.fmt(bal), bold: true }) : ''}
    ${note}
  `;
  return r.sectionCard({ title, content, link });
}

// Saldos resumidos — mesmo padrão de morning.js/period.js (onBudgetTotal +
// cardsTotal, contas USD excluídas, link para /contas); substitui
// renderBalancesSection + renderLoanSection (F3 também descarta empréstimos
// do resumo, mesmo precedente já aplicado a daily/weekly).
function _execBalancesSummaryHtml(r, data, m) {
  const totals = balanceTotals(data.accountBalances);
  if (!totals) return '';
  return r.renderBalancesSummary({
    title: m.t('sections.balances', 'Saldos'),
    onBudgetTotal: totals.onBudgetTotal,
    cardsTotal: totals.cardsTotal,
    cardLines: totals.cardLines,
  });
}

// Bullets de "Prioridades" — severidade substitui o glifo de emoji antigo
// (🚨=bad, ⚠️/ℹ️=warn) como codificação visual.
//
// Conquistas NÃO entram aqui. Elas eram bullets `ok` empurrados no fim desta
// mesma lista, e o teto de 3 prioridades as escondia por acidente de posição.
// Quando o teto saiu (v2.91.0) apareceram sob o título "Prioridades" —
// "Plano Consciente completo", "Poupança ≥ 15%" —, que é o oposto do que a palavra diz.
// Seção própria, em _buildExecAchievements.
// O cheque especial NÃO entra: é da Agenda do dia, que sai na mesma manhã, e
// do alerta por push. A Leitura do mês ainda o recebe nos fatos.
function _buildExecAlerts(t, data, saldo, m) {
  const bullets = [];
  const push = (severity, text, html = text) => bullets.push({ severity, html, text });
  if (saldo < 0) push('warn', m.t('alerts.negative', 'Mês fechou no negativo: {{amount}}', { amount: m.fmt(saldo) }));
  if (data.fixedRatio) {
    const fpct = Math.round(data.fixedRatio.ratio * 100), ftarget = data.fixedRatio.targetPct ?? 50;
    // "média 3m" é obrigatório no rótulo: o card de Fixos do Plano Consciente, logo
    // abaixo, mostra a razão DO MÊS. Sem nomear a janela o leitor vê dois
    // números para "fixos sobre receita" (114% e 155% em julho/2026) sem nada
    // dizendo que são grandezas diferentes — o inverso da duplicação.
    if (fpct > ftarget + 10) push('bad', m.t('alerts.fixedCritical', 'Razão fixos/receita (média 3m) em {{pct}}% — crítico (alvo ≤ {{target}}%)', { pct: fpct, target: ftarget }));
    else if (fpct > ftarget) push('warn', m.t('alerts.fixedAbove', 'Razão fixos/receita (média 3m) em {{pct}}% — acima do alvo configurado (≤ {{target}}%)', { pct: fpct, target: ftarget }));
  }
  if (data.reserveHealth && !data.reserveHealth.complete) {
    // Sem "(falta R$ X)": o gap é do e-mail Plano Consciente (seção Reserva).
    // A prioridade carrega a magnitude (meses) e a DECISÃO — foco antes de
    // escalar Investimentos —, que é o que ela acrescenta. Saldo que já cobre o
    // alvo pede outra coisa: confirmar que dá para resgatar.
    const cobertura = fmtReserveCoverage(data.reserveHealth.currentMonths, data.reserveHealth.targetMonths, m.context);
    push('warn', data.reserveHealth.coveredByBalance
      ? m.t('alerts.reserveCoveredByBalance', 'Reserva de emergência em {{coverage}} de despesa, com {{liquidity}} — confirme antes de escalar Investimentos', {
        coverage: cobertura,
        liquidity: reserveLiquidityText(data.reserveHealth) || m.t('alerts.liquidityUnconfirmed', 'liquidez não confirmada'),
      })
      : m.t('alerts.reserve', 'Reserva de emergência em {{coverage}} de despesa — foco aqui antes de escalar Investimentos', {
        coverage: cobertura,
      }));
  }
  if (data.investimentos?.net < 0)
    push('warn', m.t('alerts.investmentWithdrawal', 'Investimentos: resgate líquido de {{amount}} — capital de crescimento consumido no mês', { amount: m.fmt(-data.investimentos.net) }));
  if (_isRelevantReserveWithdrawal(data.economias?.net, data.avgSpending) && data.economias.balance > 0)
    push('warn', m.t('alerts.savingsWithdrawal', 'Reserva: {{amount}} resgatado no mês — confirme se foi emergência ou uso já agendado', { amount: m.fmt(-data.economias.net) }));
  if (data.economias?.balance <= 0)
    push('warn', m.t('alerts.savingsZero', 'Reserva zerada — sem reserva de emergência'));
  if (data.categorizacao.rate < 90)
    push('warn', m.t('alerts.uncategorized', '{{count}} transações sem categoria ({{rate}}% categorizado)', {
      count: data.categorizacao.total - data.categorizacao.categorized, rate: data.categorizacao.rate,
    }));
  return bullets;
}

// Conquistas do mês (data.achievements, de detectAchievements). Severidade `ok`
// em todas — a seção inteira é positiva, e o verde do marcador é o que a
// distingue da lista de prioridades logo acima.
/** `YYYY-MM` → "Dez/26"/"Dec/26" no idioma do contexto. Texto livre (payload
 * antigo) passa intacto. @param {string} ym @param {any} context */
function _monthKeyShort(ym, context) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  if (!match) return String(ym || '');
  return monthName(context, Number(match[2]), 'short') + '/' + match[1].slice(2);
}

const ACHIEVEMENT_TYPES = new Set(['no_overrun', 'reserve_complete', 'record_aporte', 'aporte_up']);

/** Rótulos de conquista vêm neutros de `detectAchievements` (type + params);
 * payload antigo só com `label` continua imprimindo o texto recebido.
 * @param {any} data @param {any} m */
function _buildExecAchievements(data, m) {
  return (data.achievements || []).map(a => {
    if (!ACHIEVEMENT_TYPES.has(a.type) || !a.params) {
      return { severity: 'ok', html: esc(a.label), text: a.label };
    }
    const values = { ...a.params };
    if (values.amount != null) values.amount = m.fmt(values.amount);
    const text = m.t('achievements.' + a.type, a.label, values);
    return { severity: 'ok', html: esc(text), text };
  });
}

// Pagamentos recorrentes. A receita por fonte não mora aqui: o Orçado vs
// Realizado, da mesma manhã, mostra cada fonte com o orçado ao lado.
function _recurringHtml(r, t, data, m) {
  let subsHtml = '';
  const active = data.recurring?.active || [];
  if (active.length > 0) {
    const table = r.renderDataTable({
      columns: [
        { label: m.t('recurring.payee', 'Favorecido') },
        { label: m.t('recurring.since', 'Desde'), align: 'right', width: 84 },
        { label: m.t('recurring.monthly', 'Valor mensal'), align: 'right', width: 92 },
      ],
      rows: active.slice(0, 5).map(s => [
        { html: esc(s.description) + (s.change
          ? `<br><span style="color:${t.text.muted};font-size:${FS.caption}px">${esc(_recurringChange(s.change, m))}</span>` : '') },
        { html: `<span style="color:${t.text.muted}">${esc(_monthKeyShort(s.since.slice(0, 7), m.context))}</span>` },
        { html: `<span style="font-weight:${FW.bold};color:${t.text.primary}">${m.fmt(s.amount)}</span>` },
      ]),
    });
    subsHtml = r.sectionCard({
      title: m.t('recurring.title', 'Pagamentos recorrentes'),
      scope: m.t('recurring.scope', '{{count}} · {{amount}}/mês', { count: active.length, amount: m.fmt(data.recurring.monthlyTotal) }),
      content: table,
    });
  }

  return subsHtml;
}

// "Metas": as metas de patrimônio (% de um valor-alvo configurado). A Reserva
// em MESES é do e-mail Plano Consciente, que sai na mesma manhã com o gap em
// reais; aqui ela fica só como Prioridade, quando incompleta.
function _extractExecProgressBars(t, data, m) {
  const bars = [];
  for (const [kind, gp] of Object.entries({ investment: data.goalProgress, savings: data.savingsGoalProgress })) {
    if (!gp) continue;
    bars.push({
      label:  kind === 'savings'
        ? m.t('goals.reserveLabel', 'Reserva · meta de saldo definida por você — {{name}}', { name: gp.name })
        : m.t('goals.label', 'Patrimônio-alvo — {{name}}', { name: gp.name }),
      detail: `${gp.pct}%`,
      pct:    Math.max(2, Math.min(100, gp.pct)),
      color:  t.accent.blue,
    });
  }
  return bars;
}

// Hero "Resultado do mês" — a manchete do e-mail; o KPI row logo abaixo é o
// detalhamento. Tom = sinal do saldo, sem valueColor explícito (mesma convenção
// de daily/weekly: o rail já carrega a semântica, o texto do valor fica na cor
// default do hero).
//
// O contexto mantém a receita de propósito, e isto NÃO é a duplicação que a
// lei combate: ele é a DECOMPOSIÇÃO ARITMÉTICA da própria manchete — receita
// menos despesa é o resultado impresso acima. Tirá-la deixaria o leitor sem
// conseguir derivar o número do topo, que é o oposto do objetivo. A mesma
// exceção do web: a manchete pode carregar o resumo do que ela própria soma.
function _execHeroHtml(r, data, saldo, showCashDrain, m) {
  const opTotal = data.despesas.operationalTotal;
  const cashDrain = data.despesas.cashDrain ?? opTotal;
  const payslip = _payslipLine(data, m);
  const contextHtml = m.t('hero.context', 'Receita {{income}} · Despesas {{expenses}}{{cashDrain}}', {
    income: m.fmtPlain(data.receita.total), expenses: m.fmtPlain(opTotal),
    cashDrain: showCashDrain ? m.t('hero.cashDrain', ' · saída de caixa do mês {{amount}}', { amount: m.fmtPlain(cashDrain) }) : '',
  }) + (payslip ? `<br>${esc(payslip)}` : '');
  return r.renderHero({
    eyebrow: saldo >= 0 ? m.t('hero.result', 'Superávit do mês') : m.t('hero.deficit', 'Déficit do mês'),
    value:   `${saldo >= 0 ? '+' : '−'}${m.fmt(saldo)}`,
    contextHtml,
  });
}

/** Quanto da receita e da despesa veio do holerite; vazio quando ele não mexeu em nenhuma.
 * @param {any} data @param {any} m @returns {string} */
function _payslipLine(data, m) {
  const { receita = 0, despesa = 0 } = data.holerite || {};
  if (!receita && !despesa) return '';
  return m.t('payslip.line', 'Do holerite: {{income}} na receita e {{expenses}} na despesa.', {
    income: m.fmtPlain(receita), expenses: m.fmtPlain(despesa),
  });
}

/** Grupos do Destino, com os descontos do holerite em linha própria: o total fecha com a despesa.
 * @param {any} data @param {any} m */
function _destination(data, m) {
  const groups = data.despesas.byGroup || [];
  const buckets = data.despesas.buckets || {};
  const total = data.holerite?.despesa ?? 0;
  if (!total) return { groups, buckets };
  const name = m.t('destino.payslip', 'Descontos do holerite');
  return { groups: [...groups, { name, total, own: true }], buckets: { ...buckets, [name]: 'fixed' } };
}

/** @param {any} trips @param {any} m */
function _workTripRows(trips, m) {
  return [
    { label: m.t('workTrips.allowance', 'Diárias recebidas'), value: m.fmtPlain(trips.allowance) },
    { label: m.t('workTrips.reimbursement', 'Reembolso de transporte'), value: m.fmtPlain(trips.reimbursement) },
    { label: m.t('workTrips.expense', 'Gasto nas viagens (bruto)'), value: m.fmtPlain(trips.grossExpense) },
    { label: trips.balance < 0 ? m.t('workTrips.deficit', 'Saiu do seu bolso') : m.t('workTrips.surplus', 'Sobrou para você'),
      value: m.fmtPlain(Math.abs(trips.balance)), variant: 'net' },
    { label: m.t('workTrips.yearToDate', 'No ano até aqui'), value: m.fmtPlain(trips.yearToDate) },
  ];
}

/** @param {any} r @param {any} trips @param {any} m */
function _workTripsHtml(r, trips, m) {
  if (!trips) return '';
  return r.sectionCard({
    title: m.t('workTrips.title', 'Viagens a trabalho'),
    content: _workTripRows(trips, m).map(row => r.renderKvRow(row)).join(''),
  });
}

/** Aporte pelo holerite e previdência extraordinária do bloco Investimentos, em frases.
 * @param {any} flow @param {any} m @returns {string[]} */
function _payrollContributionLines(flow, m) {
  const lines = [];
  if (flow.payroll > 0) lines.push(m.t('flow.payslipText', 'Do aporte em Investimentos, {{amount}} pelo holerite.', { amount: m.fmtPlain(flow.payroll) }));
  if (flow.extraordinary > 0) lines.push(m.t('flow.extraordinaryText', 'Fora do aporte líquido e da taxa: {{amount}} de previdência do 13º, férias ou PLR.', { amount: m.fmtPlain(flow.extraordinary) }));
  return lines;
}

/** A saída de caixa só aparece no topo quando difere da despesa de forma relevante. A
 * comparação é com a despesa que passou pelas contas, sem os descontos do holerite.
 * @param {any} data @returns {boolean} */
function _showCashDrain(data) {
  const opTotal = data.despesas.operationalTotal - (data.holerite?.despesa ?? 0);
  const cashDrainDelta = (data.despesas.cashDrain ?? opTotal) - opTotal;
  return Math.abs(cashDrainDelta) >= 10000 && Math.abs(cashDrainDelta) >= opTotal * 0.01;
}

function _netWorthComparison(netWorth, m, html = false) {
  const change = _netWorthDelta(netWorth, m, html) ?? m.t('kpi.noHistory', 'sem histórico para comparar');
  return netWorth?.entrants ? m.t('kpi.netWorthEntrants',
    '{{change}}. A variação desconta os saldos iniciais de novos ativos. Dívidas novas partem de zero', { change }) : change;
}

function _netWorthDelta(netWorth, m, html) {
  if (netWorth?.delta == null) return null;
  const sign = netWorth.delta > 0 ? '+' : netWorth.delta < 0 ? '−' : '';
  const month = _monthKeyShort(netWorth.prevMonth, m.context);
  const params = { sign, amount: m.fmt(netWorth.delta), month: html ? esc(month) : month };
  if (netWorth.pct == null) return m.t('kpi.netWorthDeltaAmount', '{{sign}}{{amount}} (vs {{month}})', params);
  return m.t('kpi.netWorthDelta', '{{sign}}{{amount}} ({{pctSign}}{{pct}}% vs {{month}})', {
    ...params, pctSign: netWorth.pct === 0 ? '' : sign, pct: netWorth.pct,
  });
}

/**
 * KPIs do topo do Executivo: taxa de aporte e patrimônio. Extraído para a
 * função principal caber no teto de 100 linhas.
 * @param {any} r @param {any} t @param {any} m @param {number|null} savingsRate
 * @param {number|null} savingsTarget @param {any} netWorth
 */
function _execKpisHtml(r, t, m, savingsRate, savingsTarget, netWorth) {
  return r.renderKpiRow([
    {
      label: m.t('kpi.savings', 'Taxa de aporte'),
      // Menos tipográfico, como todo o resto do e-mail: com receita menor que
      // a despesa o valor fica negativo (−167% em julho/2026) e o hífen ASCII
      // do Number destoava dos "−R$" ao lado.
      value: savingsRate === null ? '—' : `${String(savingsRate).replace('-', '−')}%`,
      color: t.accent.blue,
      sublabel: savingsRate === null ? m.t('kpi.noIncome', 'sem receita no mês')
        : m.t('kpi.savingsHint', 'aportes / receita-base · alvo {{target}}', { target: savingsTarget == null ? '—' : `${savingsTarget}%` }),
    },
    {
      label: m.t('kpi.netWorth', 'Patrimônio'),
      value: netWorth?.current != null ? `${netWorth.current < 0 ? '−' : ''}${m.fmt(netWorth.current)}` : '—',
      color: t.purpleL,
      sublabel: netWorth?.unquoted
        ? m.t('kpi.netWorthUnquoted', 'Há conta em dólar sem cotação. Variação em reais: {{change}}', {
          change: _netWorthComparison(netWorth, m, true),
        })
        : _netWorthComparison(netWorth, m, true),
    },
  ]);
}

function buildExecutiveEmailHtml(data, theme, { publicUrl = '', context = null } = {}) {
  const r = createRenderers(theme, { publicUrl, context });
  const t = theme;
  const m = _execHelpers(context);

  const opTotal        = data.despesas.operationalTotal;
  const showCashDrain  = _showCashDrain(data);
  const saldo          = data.receita.total - opTotal;
  // Poupança = aportes / receita efetiva (actual/insights.js), calculada em
  // fetchExecutiveReportData. Era `saldo / receita.total` aqui — a sobra do mês,
  // que o hero logo acima já estampa em reais. Dois números com o mesmo nome.
  const savingsRate    = data.savingsRate ?? null;
  // O alvo vem do mesmo relatório mensal que calculou savingsRate. Não leia
  // `budgeted` de config: no Envelope esse campo não é uma meta universal de
  // despesa e, no caminho anterior, ainda resultava em "alvo null%".
  const savingsTarget  = data.savingsRateTarget ?? null;
  const monthCap       = m.month(data.month);

  const hero = _execHeroHtml(r, data, saldo, showCashDrain, m);

  const netWorth = data.netWorth;
  const kpis = _execKpisHtml(r, t, m, savingsRate, savingsTarget, netWorth);

  const bullets            = _buildExecAlerts(t, data, saldo, m);
  const NO_PRIORITIES = m.t('priorities.none', NO_EXECUTIVE_PRIORITIES);
  const priorityBullets     = bullets.length > 0
    ? bullets
    : [{ severity: 'ok', html: NO_PRIORITIES, text: NO_PRIORITIES }];
  // Conquistas logo depois de Prioridades: o par "o que precisa de ação" /
  // "o que já está bom" é a leitura do mês. `role: 'info'` porque protagonista
  // é uma só, e é a de cima.
  const achievementsHtml   = r.renderPriorityList(_buildExecAchievements(data, m), {
    title: m.t('sections.achievements', 'Conquistas do mês'),
    role:  'info',
  });
  const pillarsHtml        = _buildExecPillarsHtml(r, t, data.big4, monthCap, m);
  const progressBars       = _extractExecProgressBars(t, data, m);
  const subsHtml           = _recurringHtml(r, t, data, m);

  const balancesSummaryHtml = _execBalancesSummaryHtml(r, data, m);
  const invHtml              = data.investimentos ? _buildExecFlowBlockHtml(r, t, m.t('flow.investments', 'Investimentos — crescimento'), data.investimentos, undefined, m) : '';
  const hasEconomiasActivity = data.economias && (data.economias.grossIn > 0 || data.economias.grossOut > 0 || data.economias.balance > 0);
  const economiasHtml        = hasEconomiasActivity
    ? _buildExecFlowBlockHtml(r, t, m.t('flow.savings', 'Reserva de emergência'), data.economias, undefined, m)
    : '';
  const destinationHtml = r.renderDestinoSection({
    ..._destination(data, m), periodPhrase: m.t('destino.period', 'no mês'),
  });
  const ctaHtml = r.renderLinks([{ path: '/relatorios', label: m.t('links.monthly', 'Abrir fechamento mensal') }]);

  const body = [
    r.renderCompactHeader({
      reportName: m.t('reportName', 'Executivo mensal'),
      period: `${monthCap} ${data.year}${data.retroactive ? m.t('period.retroactive', ' · retroativo') : ''}`,
    }),
    r.renderRaiseBadge(data.raise),
    hero,
    kpis,
    r.renderReading(m.t('reading.title', READING_TITLE), data.reading),
    r.renderWhatMatters(priorityBullets),
    achievementsHtml,
    pillarsHtml,
    r.renderProgressBars(m.t('sections.goals', 'Patrimônio-alvo'), progressBars),
    destinationHtml,
    _workTripsHtml(r, data.workTrips, m),
    balancesSummaryHtml,
    economiasHtml,
    invHtml,
    subsHtml,
    // Os quatro sempre (sem o filtro de mudança do diário), no vocabulário do namespace `period`.
    Indicadores.mercadoHtml(r, t, data, makeT(context, 'period'), { context, scope: 'monthly' }),
    ctaHtml,
    r.renderFooter(data.retroactive
      ? m.t('footer.retroactive', 'Relatório retroativo. Patrimônio inclui imóvel e financiamento.')
      : m.t('footer.netWorth', 'Patrimônio inclui imóvel e financiamento.')),
  ];

  return r.renderEmailWrapper({
    title: _executiveSubject(data, m),
    preheader: m.t('preheader', EXECUTIVE_PREHEADER),
    blocks: body,
    lang: context?.locale || 'pt-BR',
  });
}

function _goalsTextLines(data, m) {
  const lines = [];
  const investment = data.goalProgress;
  const savings = data.savingsGoalProgress;
  for (const goal of [investment, savings]) {
    if (!goal) continue;
    const name = goal === savings
      ? m.t('goals.reserveLabel', 'Reserva · meta de saldo definida por você — {{name}}', { name: goal.name })
      : goal.name;
    lines.push(m.t('text.goalLine', '{{name}}: {{pct}}% — {{current}} de {{target}}.', {
      name, pct: goal.pct, current: m.fmt(goal.current), target: m.fmt(goal.target),
    }));
  }
  return lines.length > 0 ? lines : [m.t('text.noGoals', 'Sem metas configuradas para este fechamento.')];
}

function _wealthTextLines(data, m) {
  const lines = [];
  if (data.netWorth?.current != null) lines.push(m.t('text.netWorth', 'Patrimônio: {{amount}}.', {
    amount: `${data.netWorth.current < 0 ? '−' : ''}${m.fmt(data.netWorth.current)}`,
  }));
  if (data.netWorth?.unquoted) lines.push(m.t('text.netWorthUnquoted',
    'Patrimônio: há conta em dólar sem cotação.'));
  lines.push(m.t('text.netWorthChange', 'Variação do patrimônio: {{change}}.', {
    change: _netWorthComparison(data.netWorth, m),
  }));
  if (data.economias) lines.push(m.t('text.savings', 'Reserva: saldo {{balance}}, aporte líquido do mês {{net}}.', {
    balance: m.fmt(data.economias.balance),
    net: `${data.economias.net < 0 ? '−' : '+'}${m.fmt(Math.abs(data.economias.net))}`,
  }));
  if (data.investimentos) lines.push(m.t('text.investments', 'Investimentos: saldo {{balance}}, aporte líquido do mês {{net}}.', {
    balance: m.fmt(data.investimentos.balance),
    net: `${data.investimentos.net < 0 ? '−' : '+'}${m.fmt(Math.abs(data.investimentos.net))}`,
  }), ..._payrollContributionLines(data.investimentos, m));
  return lines;
}

/** `reajuste de R$ 120,00 para R$ 133,80 (+11,5%)`. @param {{from: number, to: number, ratio: number}} change @param {any} m */
function _recurringChange(change, m) {
  return m.t('recurring.change', 'reajuste de {{from}} para {{to}} ({{sign}}{{ratio}})', {
    from: m.fmt(change.from), to: m.fmt(change.to),
    sign: change.ratio > 0 ? '+' : '−',
    ratio: (m.fmtPercent || fmtPercent)(Math.abs(change.ratio)),
  });
}

function _recurringTextLines(recurring, m) {
  const active = recurring?.active || [];
  if (active.length === 0) return [m.t('recurring.empty', 'Sem pagamentos recorrentes identificados.')];
  return active.slice(0, 5)
    .map(s => m.t('recurring.line', '{{description}}: {{amount}}/mês{{change}}.', {
      description: s.description, amount: m.fmt(s.amount),
      change: s.change ? m.t('recurring.lineChange', ', {{change}}', { change: _recurringChange(s.change, m) }) : '',
    }));
}

/**
 * Seções da versão texto, sem título nem links. Fonte única da versão texto do
 * e-mail e dos fatos da Leitura do mês (`executiveReadingFacts`).
 * @param {any} data @param {any} theme
 * @returns {Array<{heading: string, lines: string[]}>}
 */
function _executiveTextSections(data, theme, m = _execHelpers(null), includeWorkTrips = false) {
  const opTotal = data.despesas.operationalTotal;
  const saldo = data.receita.total - opTotal;
  const savingsRate = data.savingsRate ?? null;
  const priorities = _buildExecAlerts(theme, data, saldo, m);
  const achievements = _buildExecAchievements(data, m);
  return [
    { heading: m.t('text.result', 'Resultado'), lines: [
      m.t('text.monthResult', '{{kind}} do mês: {{sign}}{{amount}}.', {
        kind: saldo >= 0 ? m.t('text.surplus', 'Superávit') : m.t('text.deficit', 'Déficit'),
        sign: saldo >= 0 ? '+' : '−', amount: m.fmt(Math.abs(saldo)),
      }),
      m.t('text.income', 'Receita: {{amount}}.', { amount: m.fmtPlain(data.receita.total) }),
      m.t('text.expenses', 'Despesas: {{amount}}.', { amount: m.fmtPlain(opTotal) }),
      ...(_payslipLine(data, m) ? [_payslipLine(data, m)] : []),
      savingsRate === null ? m.t('text.savingsNoIncome', 'Taxa de aporte: sem receita no mês.')
        : m.t('text.savingsRate', 'Taxa de aporte: {{rate}}% da receita-base (Investimentos e Reserva, sem o 13º).', { rate: savingsRate }),
    ] },
    { heading: m.t('sections.priorities', 'Prioridades'), lines: priorities.length > 0 ? priorities.map(priority => priority.text) : [m.t('priorities.none', NO_EXECUTIVE_PRIORITIES)] },
    // Mesmo par de seções do HTML, na mesma ordem — some junto quando não há
    // conquista, como a seção visual.
    ...(achievements.length > 0
      ? [{ heading: m.t('sections.achievements', 'Conquistas do mês'), lines: achievements.map(a => a.text) }]
      : []),
    { heading: m.t('sections.plan', 'Plano Consciente'), lines: [_pillarSummary(data.big4, m) ?? m.t('text.noPlan', 'Sem leitura do Plano Consciente para este fechamento.')] },
    { heading: m.t('sections.goals', 'Patrimônio-alvo'), lines: _goalsTextLines(data, m) },
    { heading: m.t('sections.destination', 'Destino da despesa'), lines: destinoTextLines(_destination(data, m).groups, m.t('destino.period', 'no mês'), m.context) },
    ...(includeWorkTrips && data.workTrips ? [{
      heading: m.t('workTrips.title', 'Viagens a trabalho'),
      lines: _workTripRows(data.workTrips, m).map(row => `${row.label}: ${row.value}`),
    }] : []),
    { heading: m.t('sections.wealth', 'Patrimônio e reserva'), lines: _wealthTextLines(data, m) },
    { heading: m.t('sections.recurring', 'Recorrentes'), lines: _recurringTextLines(data.recurring, m) },
    ..._mercadoTextSection(data, m),
  ];
}

/** @param {any} data @param {any} m */
function _mercadoTextSection(data, m) {
  const lines = Indicadores.mercadoTextLines(data, { context: m.context, scope: 'monthly' });
  return lines.length > 0 ? [{ heading: makeT(m.context, 'period')('mercado.title', 'Indicadores'), lines }] : [];
}

const READING_TITLE = 'Leitura do mês';

/** Fatos adicionais da receita por fonte e da saída de caixa. */
function _htmlOnlyLines(data, m) {
  const lines = [];
  for (const source of (data.receita.sources || []).filter(s => s.total > 0)) {
    lines.push(m.t('facts.incomeSource', 'Receita de {{name}}: {{amount}}.', { name: source.name, amount: m.fmt(source.total) }));
  }
  const opTotal = data.despesas.operationalTotal;
  if (_showCashDrain(data)) lines.push(m.t('facts.cashDrain', 'Saída de caixa do mês: {{amount}}.', { amount: m.fmtPlain(data.despesas.cashDrain ?? opTotal) }));
  return lines;
}

/**
 * Fatos da Leitura do mês: as seções que a versão texto do e-mail imprime, mais
 * o que só o HTML mostra e a mudança do cheque especial no mês (o estado é da
 * Agenda do dia). Valores já formatados — o LLM copia, não calcula.
 * @param {any} data  `fetchExecutiveReportData` + extras do pipeline
 * @param {any} [theme]
 * @returns {string}
 */
function executiveReadingFacts(data, theme = getTheme(), context = null) {
  const m = _execHelpers(context);
  const monthCap = m.month(data.month);
  const extra = _htmlOnlyLines(data, m);
  const overdraft = overdraftChangeLines(data.overdraftInUse, data.overdraftAtStart, context);
  const sections = [
    { heading: m.t('facts.month', 'Mês'), lines: [m.t('facts.monthLine', '{{month}} {{year}} (fechado)', { month: monthCap, year: data.year })] },
    ..._executiveTextSections(data, theme, m),
    ...(extra.length > 0 ? [{ heading: m.t('facts.complement', 'Complemento'), lines: extra }] : []),
    ...(overdraft.length > 0 ? [{ heading: m.t('facts.overdraft', 'Cheque especial (mudança no mês)'), lines: overdraft }] : []),
  ];
  return sections.map(section => `${section.heading}:\n${section.lines.map(line => `- ${line}`).join('\n')}`)
    .join('\n\n');
}

function buildExecutiveEmailDocument(data, theme, { publicUrl = '', context = null } = {}) {
  const m = _execHelpers(context);
  const subject = _executiveSubject(data, m);
  const links = publicUrl
    ? [{ label: m.t('links.monthly', 'Abrir fechamento mensal'), url: `${publicUrl}/relatorios` }]
    : [];
  const sections = _executiveTextSections(data, theme, m, true);
  // Mesma posição do HTML: logo depois do resultado, antes das prioridades.
  if (data.reading) sections.splice(1, 0, { heading: m.t('reading.title', READING_TITLE), lines: [data.reading] });
  if (links.length === 0) sections.push({ heading: m.t('text.links', 'Links'), lines: [m.t('text.noLinks', 'Nenhum link configurado.')] });
  const preheader = m.t('preheader', EXECUTIVE_PREHEADER);
  const text = renderTextDocument({
    title: subject,
    preheader,
    sections,
    links,
  });
  return createEmailDocument({
    subject,
    preheader,
    html: buildExecutiveEmailHtml(data, theme, { publicUrl, context }),
    text,
  });
}

async function sendExecutiveReport(emailConfig, data, context = null) {
  const resolved = resolveEmailContext(context);
  log('\n📧 Gerando relatório executivo...');
  const document = buildExecutiveEmailDocument(data, getTheme(), { publicUrl: emailConfig.publicUrl, context: resolved });
  await send(emailConfig, document);
}

module.exports = { buildExecutiveEmailHtml, buildExecutiveEmailDocument, sendExecutiveReport, executiveReadingFacts };
