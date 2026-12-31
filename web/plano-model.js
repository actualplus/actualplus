// @ts-check
/* plano-model.js — regras puras de apresentação do Plano Consciente. */
(function (factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (globalThis).Locale;
  const quoteTexts = typeof module === 'object' && module.exports
    ? require('../locales/pt-BR/quotes.json')
    : /** @type {any} */ (globalThis).ActualLocaleResources['pt-BR'].quotes;
  const api = factory(context.fmt, context, quoteTexts);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).PlanoModel = api;
}(function factory(Fmt, context, quoteTexts) {
  'use strict';
  const t = (key, params = {}) => context.t('plano:' + key, params);
  // Termos do holerite: os mesmos da grade de Relatórios.
  const payslipTerm = key => context.t('relatorios:grade.payroll.' + key);
  const percent = value => (value < 0 ? '−' : '') + Fmt.fmtPercent(Math.abs(value) / 100, 10);

  /** @param {any} value @returns {number|null} */
  function _amountOrNull(value) {
    return Number.isFinite(value) ? value : null;
  }

  /** Mesma elegibilidade da receita conhecida usada no cálculo canônico:
   * orçado, recebido + agendado ou folha regular conciliada. `source` ausente
   * continua elegível para payloads legados; recebido sozinho não é.
   * @param {any} income @returns {boolean} */
  function _knownIncomeEligible(income) {
    const source = income?.source;
    return source == null
      || source === 'tracking-budget'
      || source === 'received-plus-schedules'
      || income?.payroll?.state === 'regular';
  }

  /** Percentual da receita com o menos tipográfico do resto do app (U+2212).
   * `Math.round` cru devolvia hífen ASCII, e o item de legenda saía com dois
   * sinais de menos diferentes: `-3% · −R$ 600,00`. Parcela que existe mas
   * arredonda para zero vira `<1%`: `0%` ao lado de um valor em reais afirma
   * que não houve movimento.
   * @param {number} amount @param {number} income @returns {string} */
  function _pctText(amount, income) {
    const rounded = Fmt.pct(Math.abs(amount), income);
    const sign = amount < 0 ? '−' : '';
    if (rounded === 0 && amount !== 0) return `${sign}<1%`;
    return sign + percent(rounded);
  }

  function attentionView(data) {
    const budgetMode = data?.budgetSemantics?.mode || 'tracking';
    if (budgetMode === 'envelope') {
      const items = Array.isArray(data?.attention) ? data.attention : [];
      const overspent = items.filter(item => item.type === 'overspent');
      const overallocated = items.filter(item => item.type === 'overallocated');
      const drawdown = items.filter(item => item.type === 'drawdown');
      return {
        hasUnplanned: false,
        // Excedido é só envelope com saldo negativo. Sobrealocação tem banner
        // próprio; somá-la aqui gerava um banner "excedido" vazio com +0.
        hasExceeded: overspent.length > 0,
        hasConfiguration: data?.budgetSemantics?.available === false,
        hasAny: overspent.length > 0 || overallocated.length > 0 || drawdown.length > 0
          || data?.budgetSemantics?.available === false,
        overspent,
        overallocated,
        drawdown,
        overlapCount: 0,
        unmatched: [],
        otherSpend: 0,
        fixedMissing: false,
        guiltFreeMissing: false,
      };
    }
    const unplanned = data?.unplanned || {};
    const uncat = unplanned.uncategorized || {};
    const classification = data?.classification || {};
    const enabled = classification.enabled || {};
    const configured = classification.configured || {};
    const unmatched = [
      ...((classification.unmatched || {}).fixed || []),
      ...((classification.unmatched || {}).guiltFree || []),
    ];
    const overlapCount = (classification.overlaps || []).length;
    const otherSpend = classification.coverage?.other || 0;
    const fixedMissing = !enabled.fixed || !configured.fixed;
    const guiltFreeMissing = !!enabled.guiltFree && !configured.guiltFree;
    const hasUnplanned = (unplanned.zeroBudget || []).length > 0
      || (uncat.count || 0) > 0
      || (unplanned.total || 0) > 0;
    const hasExceeded = (data?.overBudget?.categories || []).length > 0
      || (data?.overBudget?.total || 0) > 0;
    const hasConfiguration = fixedMissing || guiltFreeMissing
      || overlapCount > 0 || unmatched.length > 0 || otherSpend > 0;
    const coveragePct = classification.coverage?.pct;
    const configurationMinor = hasConfiguration
      && !fixedMissing && !guiltFreeMissing && overlapCount === 0
      && unmatched.length === 0 && otherSpend > 0
      && Number.isFinite(coveragePct) && coveragePct >= 95;
    return {
      hasUnplanned,
      hasExceeded,
      hasConfiguration,
      hasAny: hasUnplanned || hasExceeded || hasConfiguration,
      overlapCount,
      unmatched,
      otherSpend,
      fixedMissing,
      guiltFreeMissing,
      configurationMinor,
    };
  }

  /**
   * Resolve the denominator and language for one category without making the
   * renderer infer Envelope semantics from `spent > budgeted`.
   * @param {any} category
   * @param {'tracking'|'envelope'} [mode]
   */
  function categoryBudgetView(category, mode = 'tracking') {
    const c = category || {};
    if (mode === 'envelope') {
      const snapshotAvailable = [c.allocated, c.carriedIn, c.capacity, c.available]
        .every(Number.isFinite);
      const availableBalance = Number.isFinite(c.available) ? c.available : null;
      const capacity = Number.isFinite(c.capacity) ? c.capacity : null;
      return {
        mode,
        snapshotAvailable,
        allocated: Number.isFinite(c.allocated) ? c.allocated : null,
        carriedIn: Number.isFinite(c.carriedIn) ? c.carriedIn : null,
        capacity,
        availableBalance,
        spent: Number.isFinite(c.spent) ? c.spent : 0,
        overspentAmount: Number.isFinite(c.overspentAmount) ? c.overspentAmount : null,
        state: c.state || (availableBalance == null ? 'unavailable'
          : availableBalance < 0 ? 'overspent'
          : capacity > 0 ? 'funded' : 'empty'),
        denominator: capacity,
      };
    }
    const budgeted = Number.isFinite(c.budgeted) ? c.budgeted : 0;
    return {
      mode: 'tracking',
      snapshotAvailable: true,
      allocated: budgeted,
      carriedIn: null,
      capacity: null,
      availableBalance: null,
      spent: Number.isFinite(c.spent) ? c.spent : 0,
      overspentAmount: null,
      state: budgeted === 0 ? 'empty' : 'funded',
      denominator: budgeted,
    };
  }

  function expenseView(data) {
    const fallback = {
      fixed: data?.fixos?.spent || 0,
      guiltFree: data?.guiltFree?.spent || 0,
      categorizedOther: data?.other?.spent || 0,
      hidden: data?.hiddenExpenses || 0,
      uncategorized: data?.unplanned?.uncategorized?.total || 0,
    };
    const source = data?.expenses || fallback;
    const components = {
      fixed: source.fixed || 0,
      guiltFree: source.guiltFree || 0,
      categorizedOther: source.categorizedOther || 0,
      hidden: source.hidden || 0,
      uncategorized: source.uncategorized || 0,
      other: source.other ?? ((source.categorizedOther || 0) + (source.hidden || 0) + (source.uncategorized || 0)),
    };
    const total = source.total ?? (components.fixed + components.guiltFree + components.other);
    const budgetMode = data?.budgetSemantics?.mode || 'tracking';
    const budgeted = (data?.fixos?.budgeted || 0)
      + (data?.guiltFree?.budgeted || 0)
      + (data?.other?.budgeted || 0);
    // Pago pela conta: a despesa sem os descontos da folha, que o orçado das categorias não inclui.
    const paid = total - (data?.fixos?.payroll?.total ?? 0);
    const result = { total, paid, budgeted, components, hasAttention: attentionView(data).hasAny };
    if (budgetMode === 'envelope') {
      result.budgetMode = budgetMode;
      result.funded = envelopeUnavailable(data) ? null : ['fixos', 'guiltFree', 'other']
        .reduce((sum, zone) => sum + (data?.[zone]?.capacity || 0), 0);
    }
    return result;
  }

  // `colorKey` vive aqui, junto do resto da identidade do pilar. Antes a cor do
  // dot saía de `.pl-score-row:nth-child(2..5)` no CSS — posicional, e portanto
  // silenciosamente errada no dia em que uma linha mudasse de lugar.
  // A ordem é a da página, dos e-mails e do gráfico: primeiro os tetos de gasto
  // (Fixos, Gasto livre), depois os aportes com a Reserva ANTES de
  // Investimentos — a reserva incompleta vem antes de escalar patrimônio.
  const PILLAR_DEFS = [
    { key: 'fixed', label: Fmt.pillarLabel('fixed'), mode: 'cap', zone: 'fixos', colorKey: '--seg-fixos' },
    { key: 'guiltFree', label: Fmt.pillarLabel('guiltFree'), mode: 'cap', zone: 'guiltFree', colorKey: '--seg-guilt' },
    { key: 'savings', label: Fmt.pillarLabel('savings'), mode: 'floor', zone: 'reserva', colorKey: '--seg-res' },
    { key: 'investment', label: Fmt.pillarLabel('investment'), mode: 'floor', zone: 'investimento', colorKey: '--seg-inv' },
  ];

  const NATURE_TIPS = { consignado: 'consignadoTip', contribuicao: 'contribuicaoTip',
    saude: 'saudeTip' };

  /** Despesas descontadas no holerite, por natureza, em centavos: o que falta aos grupos do
   * orçamento para somarem Fixos. Quando as naturezas não fecham com o total, sai uma linha
   * só: nada é inventado.
   * @param {any} data @returns {{total: number, items: {key: string, label: string,
   *   amount: number, tip?: string}[]}|null} */
  function payslipExpenses(data) {
    const payroll = data?.fixos?.payroll;
    const total = payroll?.total;
    if (!Number.isFinite(total) || total === 0) return null;
    const natures = ['consignado', 'contribuicao', 'saude', 'outro']
      .map(key => ({ key, amount: payroll[key] ?? 0 })).filter(item => item.amount !== 0);
    if (natures.reduce((sum, item) => sum + item.amount, 0) !== total) {
      return { total, items: [{ key: 'payroll', label: t('payslipExpenses.title'), amount: total }] };
    }
    const items = natures.map(item => ({ ...item, label: payslipTerm(item.key),
      ...(NATURE_TIPS[item.key] ? { tip: t('payslipExpenses.' + NATURE_TIPS[item.key]) } : {}) }));
    return { total, items };
  }

  /** Detalhe de Investimentos: o descontado do salário, o aportado pela conta (fluxo líquido,
   * negativo na retirada) e a previdência extraordinária, que o pilar não mede.
   * @param {any} investment `data.investimento`
   * @returns {{items: {key: string, label: string, amountText: string,
   *   payslip?: boolean}[]}|null} */
  function _investmentParts(investment) {
    const payroll = investment?.payroll;
    const account = investment?.budgetNet;
    const outside = investment?.payrollExtraordinary ?? 0;
    if (!Number.isFinite(payroll) || !Number.isFinite(account)) return null;
    if (!(payroll > 0) && !(outside > 0)) return null;
    const item = (key, amount, payslip) => ({
      key, label: t('parts.' + key), amountText: Fmt.fmtSigned(amount), payslip,
    });
    return { items: [item('payroll', payroll, true), item('account', account, false),
      ...(outside > 0 ? [item('outside', outside, true)] : [])] };
  }

  /** Frase do empregador; com mais de um holerite somado, diz quais.
   * @param {number} employer @param {string[]|undefined} types */
  function _employerDetail(employer, types) {
    const amount = Fmt.fmtBRL(employer);
    if (!types || types.length < 2) return t('payroll.employer', { amount });
    const names = types.map(type => t('payroll.type.' + type)).join(' + ');
    return t('payroll.employerMany', { amount, types: names });
  }

  /** Linha do empregador (fora da base e dos pilares) e o aviso de base sem holerite.
   * O valor agregado aparece como linha curta; a explicação e as parcelas de
   * FGTS/contrapartida só existem quando o cálculo canônico as entregou.
   * @param {any} data @returns {{employerAmount: number|null, employerItems: any[],
   *   employerDetail: string, noSlip: string}} */
  function payrollNotes(data) {
    const employer = data?.payroll?.employer;
    const parts = data?.payroll?.employerParts;
    const employerItems = [];
    if (employer > 0 && parts && Number.isFinite(parts.fgts) && parts.fgts > 0) {
      employerItems.push({ key: 'fgts', label: t('payroll.fgts'), amountText: Fmt.fmtBRL(parts.fgts) });
    }
    if (employer > 0 && parts && Number.isFinite(parts.patrocinadora) && parts.patrocinadora > 0) {
      employerItems.push({ key: 'match', label: t('payroll.match'), amountText: Fmt.fmtBRL(parts.patrocinadora) });
    }
    const noSlip = data?.regime !== 'future' && data?.income?.payroll?.state === 'none';
    return {
      employerAmount: employer > 0 ? employer : null,
      employerItems,
      employerDetail: employer > 0 ? _employerDetail(employer, data.payroll.employerTypes) : '',
      noSlip: noSlip ? t('payroll.noSlip') : '',
    };
  }

  /** Parcelas canônicas da receita-base: orçado, recebido, agendado e o ajuste
   * da folha prevista. A tooltip do cabeçalho e as linhas do "Ver cálculo" leem
   * daqui, para não explicarem bases diferentes. Agendado zerado não vira
   * linha; orçado e recebido ausentes também não — `null` não é zero.
   * @param {any} income @param {boolean} forecast */
  function _incomeBaseParts(income, forecast) {
    const budgeted = _amountOrNull(income?.budgeted);
    const received = _amountOrNull(income?.received);
    const scheduled = _amountOrNull(income?.scheduled);
    const delta = forecast ? _amountOrNull(income?.payroll?.forecastDelta) : null;
    const parts = [];
    if (budgeted != null) parts.push({ key: 'budgeted', amount: budgeted });
    if (received != null) parts.push({ key: 'received', amount: received });
    if (scheduled != null && scheduled > 0) parts.push({ key: 'scheduled', amount: scheduled });
    if (delta != null && delta !== 0) parts.push({ key: 'forecastDelta', amount: delta });
    // O subtotal usa a presença dos campos, não o valor: agendado explicitamente
    // zero continua sendo um lado da comparação que o cálculo considerou.
    const hasSide = received != null || scheduled != null || delta != null;
    const side = (received ?? 0) + (scheduled != null && scheduled > 0 ? scheduled : 0) + (delta ?? 0);
    return { budgeted, received, scheduled, delta, parts, hasSide, side };
  }

  /** Linhas da comparação orçado × (recebido + agendado + ajuste da folha).
   * O subtotal é o lado que concorre com o orçado; a base é o maior dos dois.
   * @param {any} income
   * @param {boolean} forecast
   * @param {Function} row
   * @param {{includeReceived?: boolean, subtotal?: boolean, budgetedLabel?: string}} [opts] */
  function _projectionRows(income, forecast, row, opts = {}) {
    const { parts, side, hasSide } = _incomeBaseParts(income, forecast);
    const labels = {
      budgeted: opts.budgetedLabel || 'base.budgeted',
      received: 'base.receivedAdjusted',
      scheduled: 'base.scheduled',
      forecastDelta: 'base.forecastDelta',
    };
    const rows = parts
      .filter(part => opts.includeReceived !== false || part.key !== 'received')
      .map(part => {
        const adjustment = part.key === 'forecastDelta'
          ? row(part.key, t(labels[part.key]), part.amount, { plus: part.amount > 0 })
          : row(part.key, t(labels[part.key]), part.amount);
        if (part.key === 'forecastDelta') adjustment.tip = t('base.forecastDeltaTip');
        return adjustment;
      });
    if (opts.subtotal !== false && hasSide) {
      rows.push(row('sideSubtotal', t(forecast ? 'base.sideSubtotalForecast' : 'base.sideSubtotal'),
        side, { kind: 'subtotal' }));
    }
    return rows;
  }

  /** Do líquido creditado à base: descontos em folha e desconto de adiantamento.
   * Sem os dois campos, ou se não fecham a diferença, sai o ajuste único.
   * @param {any} payroll @param {number} gap @param {boolean} matched @param {Function} row */
  function _holdbackRows(payroll, gap, matched, row) {
    const retained = payroll.matchedRegularRetentions;
    const offset = payroll.matchedRegularCompensation;
    if (!matched || !Number.isFinite(retained) || !Number.isFinite(offset)
      || retained + offset !== gap) {
      return gap === 0 ? []
        : [{ ...row('adjustment', t('base.adjustment'), gap, { plus: gap > 0 }), payslip: true }];
    }
    return [
      { ...row('withheld', t('base.withheld'), retained, { plus: retained > 0 }),
        payslip: true, tip: t('payslip.withheldTip') },
      { ...row('advanceOffset', payslipTerm('advanceOffset'), offset, { plus: offset > 0 }),
        payslip: true, tip: t('payslip.advanceOffsetTip') },
    ].filter(item => item.amount !== 0);
  }

  /** Linhas do mês com folha regular: somam a base, que o cabeçalho já mostra; o extraordinário
   * fica fora.
   * @param {any} payroll @param {number} base @param {boolean} projected @param {Function} row */
  function _regularRows(payroll, base, projected, row) {
    // Quando o cálculo entrega o recorte conciliado (`matched*`), as linhas usam
    // SÓ os holerites que casaram com um crédito: um adiantamento não recebido
    // não pode inflar o líquido nem virar "outras receitas" negativas.
    const matched = Number.isFinite(payroll.matchedRegularNet)
      && Number.isFinite(payroll.matchedRegularBasis);
    const salaryNet = matched ? payroll.matchedRegularNet : payroll.regularNet;
    const salaryBasis = matched ? payroll.matchedRegularBasis : payroll.regularBasis;
    const gap = matched || !Number.isFinite(payroll.regularGap)
      ? salaryBasis - salaryNet : payroll.regularGap;
    const other = base - salaryBasis;
    const components = [
      row('salaryNet', t('base.salaryNet'), salaryNet),
      ..._holdbackRows(payroll, gap, matched, row),
      row('other', t(projected ? 'base.otherProjected' : 'base.other'), other, { plus: other > 0 }),
    ];
    const rows = [...components];
    const extraordinary = payroll.extraordinaryCreditedNet;
    if (extraordinary > 0) {
      rows.push({ ...row('extraordinary', t('base.extraordinaryOutside'), extraordinary,
        { kind: 'outside' }), tip: t('base.extraordinaryTip') });
    }
    return { components, rows };
  }

  /** Formação da receita-base para o controle "Como a base é formada".
   *
   * `components` é a leitura que SOMA no total quando o método é aditivo
   * (holerite regular, mediana, recebido, futuro). No mês em andamento a base é
   * o MAIOR entre orçado e recebido + agendado: as linhas viram comparação, e
   * `additive` diz isso para a tela não prometer soma.
   *
   * O ajuste da folha entra com sinal: o líquido depositado é trocado pelo
   * bruto − impostos. Bruto e impostos separados só existiriam com campos
   * próprios no cálculo; a diferença (`baseAdjustment`) é o dado canônico.
   * @param {any} data */
  function baseFormationView(data) {
    const income = data?.income || {};
    const payroll = income.payroll || {};
    const kind = income.pillarBaseKind
      ?? (income.basis === 'projected' ? 'projected' : 'received');
    // `projected` só compara orçado × recebido + agendado quando a fonte canônica
    // diz que existe algo além do recebido. Mês parcial com `received-only` não
    // tem orçado nem agendamento: chamar isso de projeção inventaria uma
    // comparação que o cálculo não fez.
    const source = income.source;
    const projection = source == null
      ? kind === 'projected'
      : source === 'tracking-budget' || source === 'received-plus-schedules';
    const base = _finiteNumber(income.pillarBase ?? income.effective);
    const future = data?.regime === 'future';
    const totalText = Fmt.fmtBRL(base);
    const row = (key, label, amount, opts = {}) => ({
      key, label, amount,
      text: opts.plus ? Fmt.fmtSigned(amount, { plus: true }) : Fmt.fmtSigned(amount),
      kind: opts.kind || 'component',
    });

    if (kind === 'median') {
      const median = _amountOrNull(income.referenceBase);
      const knownEligible = _knownIncomeEligible(income);
      const known = knownEligible ? _amountOrNull(income.effective) : null;
      // Recebido sem orçado, agendamento ou folha regular não é receita
      // conhecida no cálculo canônico. Ele não entra na comparação nem na
      // base, mas continua visível como receita excluída.
      const excluded = knownEligible
        ? null
        : _amountOrNull(income.received) ?? _amountOrNull(income.effective);
      const components = [];
      if (median != null) components.push(row('median', t('base.median', { count: income.referenceMonths ?? 6 }), median));
      if (known != null) components.push(row('known', t('base.known'), known));
      const note = excluded != null
        ? t('base.medianExcluded', { amount: Fmt.fmtBRL(excluded) }) : '';
      return {
        method: 'median', additive: false, noSlip: false, total: base, totalText,
        components, rows: components,
        note,
      };
    }

    if (future) {
      // Mês futuro compara as duas fontes possíveis: a receita orçada e o que
      // está agendado. Antes a linha do agendado sumia, e uma base de R$ 2.000
      // agendados contra orçado zero aparecia explicada por uma única linha de
      // R$ 0. A base é o MAIOR dos dois, não a soma.
      const components = _projectionRows(income, false, row, {
        includeReceived: false, subtotal: false, budgetedLabel: 'base.futureBudgeted',
      });
      return {
        method: 'future', additive: false, noSlip: false, total: base, totalText,
        components, rows: components,
        note: '',
      };
    }

    if (payroll.state === 'regular' && Number.isFinite(payroll.regularNet)
      && Number.isFinite(payroll.regularBasis)) {
      // `baseAdjustment` é o ajuste da receita agregada (já sem o extraordinário)
      // e não fecha esta conta sozinho.
      const projected = projection && kind === 'projected';
      const { components, rows } = _regularRows(payroll, base, projected, row);
      return {
        method: 'regular', additive: true, noSlip: false, total: base, totalText,
        components, rows, note: '',
      };
    }

    if (payroll.state === 'forecast' || (kind === 'projected' && projection)) {
      const forecast = payroll.state === 'forecast';
      const components = _projectionRows(income, forecast, row);
      return {
        method: forecast ? 'forecast' : 'projected',
        additive: false, noSlip: false, total: base, totalText,
        components, rows: components,
        note: '',
      };
    }

    const received = _amountOrNull(income.receivedRaw ?? income.received);
    const components = received == null ? [] : [row('received', t('base.received'), received)];
    return {
      method: 'none', additive: true, noSlip: true, total: base, totalText,
      components, rows: components,
      note: '',
    };
  }

  /** Fecho dos descontos do holerite, já com os nomes da tela.
   * @param {any} data `payslipClosing` vem de `actual/grade-folha.js`
   * @returns {{retained: number, unexplained: string|null, terms: {key: string, label: string,
   *   amount: number, amountText: string, tip?: string}[]}|null} */
  function payslipClosingView(data) {
    const closing = data?.payslipClosing;
    if (!closing) return null;
    const names = {
      fixed: t('payslip.toFixed', { pillar: Fmt.pillarLabel('fixed') }),
      investment: t('payslip.toInvestment', { pillar: Fmt.pillarLabel('investment') }),
      payrollPension: t('composition.payrollPension'),
      amortization: t('payslip.toAmortization'), unknownLoan: payslipTerm('unknownLoan'),
      pensionRecorded: t('payslip.pensionRecorded'), loanRecorded: t('payslip.loanRecorded'),
      unexplained: t('payslip.unexplained'),
    };
    const tips = { payrollPension: t('composition.tip.payrollPension'), pensionRecorded: t('payslip.pensionRecordedTip'),
      loanRecorded: t('payslip.loanRecordedTip') };
    const unexplained = closing.terms.find(term => term.key === 'unexplained');
    return {
      retained: closing.retained,
      unexplained: unexplained ? Fmt.fmtSigned(unexplained.amount) : null,
      terms: closing.terms.map(term => ({
        key: term.key, label: names[term.key], amount: term.amount,
        amountText: Fmt.fmtSigned(term.amount), tip: tips[term.key],
      })),
    };
  }

  function pillarViews(data, isCurrent) {
    const pillars = data?.pillars || {};
    // Mês futuro: o servidor avalia o ORÇADO (e o aporte agendado), e a frase e
    // o tom falam do plano — cabe ou não cabe, sem o âmbar de aproximação.
    const plan = data?.regime === 'future';
    const hasGuiltFree = data?.classification?.enabled?.guiltFree
      ?? pillars.guiltFree != null;
    return PILLAR_DEFS
      .filter(def => def.key !== 'guiltFree' || hasGuiltFree)
      .map(def => {
        // No mês futuro os tetos avaliam o orçado: sem snapshot não há o que julgar. O aporte
        // vem dos agendamentos e segue avaliado.
        const unread = plan && def.mode === 'cap' && envelopeUnavailable(data);
        const pillar = unread ? {
          ...pillars[def.key], amount: null, pct: null, ok: null, state: 'unavailable',
        } : pillars[def.key] || {
          amount: 0, pct: null, target: 0, ok: null,
          state: 'unavailable', reason: 'not_configured', partial: !!isCurrent,
        };
        const hasMargin = Number.isFinite(pillar.amount)
          && Number.isFinite(pillar.pct)
          && Number.isFinite(pillar.target)
          && Number.isFinite(data?.income?.effective)
          && data.income.effective > 0;
        // Investimentos e Reserva têm alvo ABSOLUTO quando o aporte agendado do
        // mês vence o piso percentual, e ele chega pronto do backend.
        // Reconstruí-lo a partir do `%` inteiro distorce: R$ 300 sobre R$ 20.000 arredonda para 2%, e 2% de volta são
        // R$ 400 — a tela cobraria R$ 100 a mais do que o agendamento pede.
        // `targetKind` e não `targetAmount != null`: o alvo em reais agora chega
        // nos QUATRO pilares. O que distingue os dois grupos é a unidade em que a
        // meta foi definida, e só o backend sabe disso.
        const absoluteTarget = pillar.targetKind
          ? pillar.targetKind === 'amount'
          : pillar.targetAmount != null;
        const noCommitment = Fmt.isNoCommitmentPillar(pillar, def.mode);
        // O alvo em reais vem PRONTO, dos quatro. Reconstruí-lo aqui a partir do
        // `%` inteiro dava R$ 1.360,00 onde o teto exato era R$ 1.350,00, e a
        // linha anunciava "+R$ 5,00 de margem" num pilar já reprovado.
        const targetAmount = pillar.targetAmount ?? null;
        const op = def.mode === 'floor' ? '≥' : '≤';
        // Frase do pilar: fonte única em `Fmt.pillarStatus` (lib/format-shared.js),
        // a mesma dos e-mails. Mês corrente é prospectivo; fechado, veredito.
        // A mesma base dos percentuais (`pillarBase`).
        const status = Fmt.pillarStatus(pillar, {
          mode: def.mode, isCurrent: !!isCurrent, plan,
          income: data?.income?.pillarBase ?? data?.income?.effective,
          concise: true,
        });
        const state = plan && (status.tone === 'ok' || status.tone === 'bad')
          ? (status.tone === 'ok' ? 'ok' : 'fail') : pillar.state;
        return {
          key: def.key,
          parts: def.key === 'investment' && pillar.reason !== 'not_configured' ? _investmentParts(data?.investimento) : null,
          label: def.label,
          mode: def.mode,
          colorKey: def.colorKey,
          amount: pillar.amount,
          pct: pillar.pct,
          // Mesmo menos tipográfico da coluna de valor ao lado: `${-10}%` sai
          // com hífen ASCII e a linha imprimia dois sinais diferentes.
          pctText: pillar.pct == null ? '—' : percent(Math.round(pillar.pct)),
          target: pillar.target,
          targetAmount,
          // Regra da meta pronta para leitura: `≤` para teto, `≥` para mínimo.
          // Quem manda na linha principal é a unidade em que a meta foi
          // DEFINIDA — reais no aporte agendado, percentual no teto e no
          // piso proporcionais. A outra unidade vira contexto embaixo.
          targetRule: noCommitment ? '—'
            : absoluteTarget ? `${op} ${Fmt.fmtBRL(targetAmount)}`
            : pillar.target == null ? '—' : `${op} ${percent(pillar.target)}`,
          targetRuleMoney: absoluteTarget && !noCommitment,
          // Nome da regra na própria célula (D3, revisão visual de 26/09/2026):
          // a coluna reunia `≤ 70%` e `≥ R$ 600` sob "Meta", e só o sinal dizia
          // se era limite de gasto ou objetivo de aporte. No telefone o
          // cabeçalho da tabela nem aparece — a palavra tem que vir junto.
          targetKindLabel: noCommitment || (!absoluteTarget && pillar.target == null) ? ''
            : t(def.mode === 'floor' ? 'target.label' : 'cap.label'),
          targetSub: noCommitment ? '' : absoluteTarget
            ? (hasMargin ? t('target.shareIncome', { percent: percent(pillar.target) }) : '')
            : (targetAmount == null ? '' : Fmt.fmtBRL(targetAmount)),
          ok: pillar.ok,
          state,
          reason: pillar.reason,
          partial: pillar.partial,
          noCommitment,
          statusText: unread ? t('pillar.budgetUnavailable') : status.text,
        };
      });
  }

  /** O que o pilar é; regra, valor e situação já estão na linha.
   * @param {any} pillar item de `pillarViews` */
  function pillarTip(pillar) {
    return t('pillar.' + pillar.key);
  }

  /** Leitura de uma categoria no Tracking. Só Gasto livre e Outros avisam acima de 80%: conta
   * fixa paga dentro do orçado está em dia.
   * @param {any} category @param {string} zone 'fixed' | 'guiltFree' | 'other'
   * @returns {{state: 'empty'|'abatement'|'noBudget'|'over'|'warn'|'ok', empty: boolean,
   *   spent: number, budgeted: number, excess: number, barPct: number}} */
  function categoryLineView(category, zone) {
    const { spent, denominator: budgeted } = categoryBudgetView(category, 'tracking');
    const state = spent < 0 ? 'abatement'
      : budgeted === 0 ? (spent > 0 ? 'noBudget' : 'empty')
        : spent > budgeted ? 'over'
          : zone !== 'fixed' && spent > budgeted * 0.8 ? 'warn' : 'ok';
    const barPct = state === 'noBudget' || state === 'over' ? 100
      : state === 'empty' || state === 'abatement' ? 0 : Math.min(100, spent / budgeted * 100);
    // Compra e estorno que se anulam somam zero, mas são movimento: a categoria segue à vista.
    const empty = state === 'empty' && !category.transactions?.length;
    return { state, empty, spent, budgeted,
      excess: state === 'over' ? spent - budgeted : 0, barPct };
  }

  /**
   * Envelope sem snapshot do orçamento, em qualquer regime: orçado, capacidade,
   * saldo e avisos são desconhecidos. R$ 0 no lugar deles seria falso.
   * @param {any} data payload de /api/plano
   * @returns {boolean}
   */
  function envelopeUnavailable(data) {
    return data?.budgetSemantics?.mode === 'envelope'
      && data.budgetSemantics.available === false;
  }

  /**
   * Mês futuro: o orçado por categoria, agrupado como a página agrupa o gasto.
   * Só entra o que é diferente de zero, com o sinal, e o total de cada grupo e de cada seção é a soma
   * das categorias listadas — a página não soma. No Envelope o orçado do mês é
   * a alocação dele.
   * @param {any} data payload de /api/plano
   * @returns {Array<{key: string, title: string, planned: number,
   *   groups: Array<{group: string, planned: number, categories: Array<{name: string, planned: number}>}>}>}
   */
  function plannedSections(data) {
    const mode = data?.budgetSemantics?.mode || 'tracking';
    const section = (key, title, zone) => {
      const groups = (zone?.groups || []).map(group => {
        const categories = (group.categories || [])
          .map(category => ({ name: category.name, planned: categoryBudgetView(category, mode).allocated || 0 }))
          .filter(category => category.planned !== 0)
          .sort((a, b) => b.planned - a.planned);
        return {
          group: group.group,
          planned: categories.reduce((sum, category) => sum + category.planned, 0),
          categories,
        };
      }).filter(group => group.categories.length > 0).sort((a, b) => b.planned - a.planned);
      return { key, title, planned: groups.reduce((sum, group) => sum + group.planned, 0), groups };
    };
    return [
      section('fixed', 'Fixos', data?.fixos),
      section('guiltFree', 'Gasto livre', data?.guiltFree),
      section('other', 'Outros', data?.other),
    ].filter(part => part.groups.length > 0);
  }

  // A barra é um balanço FONTES × USOS, e `kind` é o campo que diz de qual lado
  // cada parcela está. O renderer nunca infere isso do sinal: resgate e déficit
  // já foram os dois negativos e acabavam desenhados na mesma posição — à
  // esquerda do zero — significando coisas opostas.
  //
  // A ordem segue a de `HISTORY_DEFS`; a amortização entra entre Outros e Não
  // alocado porque só a composição a desenha — a Evolução não tem essa série.
  // Ela é `amortization`, não `use`: sai do caixa, mas é transferência, não
  // despesa, e por isso fica fora de `totalUsed` e do Resultado.
  const COMPOSITION_DEFS = [
    { key: 'extraordinaryIncome', label: t('extraordinaryIncome'), colorKey: '--seg-extraordinario', kind: 'source' },
    { key: 'fixed', label: Fmt.pillarLabel('fixed'), colorKey: '--seg-fixos', kind: 'use' },
    { key: 'guiltFree', label: Fmt.pillarLabel('guiltFree'), colorKey: '--seg-guilt', kind: 'use' },
    { key: 'savings', label: Fmt.pillarLabel('savings'), colorKey: '--seg-res', kind: 'use' },
    { key: 'investment', label: Fmt.pillarLabel('investment'), colorKey: '--seg-inv', kind: 'use' },
    { key: 'payrollPension', label: t('composition.payrollPension'), colorKey: '--seg-inv', kind: 'use' },
    { key: 'other', label: t('other'), colorKey: '--seg-other', kind: 'use' },
    { key: 'amortization', label: t('amortization'), colorKey: '--seg-consignado', kind: 'amortization',
      payslip: true },
    { key: 'unknownLoan', label: t('unknownLoan'), colorKey: '--seg-consignado-unknown', kind: 'unknown',
      payslip: true },
    { key: 'unallocated', label: t('unallocated'), colorKey: '--seg-free', kind: 'leftover' },
  ];

  function _finiteNumber(value) {
    return Number.isFinite(value) ? value : 0;
  }

  /** Parcelas assinadas vindas de `buildAllocationSummary`. O fallback remonta o
   * mesmo conjunto a partir de `pillars` para o payload antigo que ainda pode
   * chegar do cache do service worker depois de um deploy.
   * @param {any} data */
  function _compositionAmounts(data) {
    const parcels = data?.allocation?.parcels;
    if (parcels) {
      return {
        fixed: _finiteNumber(parcels.fixed),
        investment: _finiteNumber(parcels.investment),
        payrollPension: _finiteNumber(parcels.payrollPension),
        savings: _finiteNumber(parcels.savings),
        guiltFree: _finiteNumber(parcels.guiltFree),
        other: _finiteNumber(parcels.other),
        amortization: _finiteNumber(data?.allocation?.consignadoPrincipal),
        unknownLoan: _finiteNumber(data?.allocation?.consignadoSemComposicao),
      };
    }
    const pillars = data?.pillars || {};
    return {
      fixed: _finiteNumber(pillars.fixed?.amount),
      investment: _finiteNumber(pillars.investment?.amount),
      payrollPension: 0,
      savings: _finiteNumber(pillars.savings?.amount),
      guiltFree: _finiteNumber(pillars.guiltFree?.amount),
      other: _finiteNumber(expenseView(data).components.other),
      // Payload antigo pode não ter `parcels`, mas o principal continua no
      // mesmo lugar do resumo de alocação.
      amortization: _finiteNumber(data?.allocation?.consignadoPrincipal),
      unknownLoan: _finiteNumber(data?.allocation?.consignadoSemComposicao),
    };
  }

  // Um marco colado na ponta da faixa não diz nada: o zero em 0,007% e a
  // receita-base em 99,99% são as próprias bordas. Só vale rotular quando o eixo
  // se estica o bastante para o marco se afastar delas.
  const COMPOSITION_MARKER_MIN_PCT = 3;
  // Abaixo/acima destes pontos o rótulo gruda na borda do lado; no meio, centra.
  const COMPOSITION_ALIGN_EDGE_PCT = 20;

  /** @param {number} pct posição do marco na faixa, 0–100 */
  function _markerAlign(pct) {
    if (pct <= COMPOSITION_ALIGN_EDGE_PCT) return 'start';
    if (pct >= 100 - COMPOSITION_ALIGN_EDGE_PCT) return 'end';
    return 'center';
  }

  function compositionView(data, period = null) {
    const income = _finiteNumber(data?.allocation?.incomeBasis ?? data?.income?.effective);
    const envelope = data?.allocation?.budgetMode === 'envelope';
    const pillars = data?.pillars || {};
    const hasGuiltFree = data?.classification?.enabled?.guiltFree
      ?? pillars.guiltFree != null;
    const amounts = _compositionAmounts(data);
    // Receita extraordinária creditada (13º, PLR, abono, férias): fonte fora
    // da receita-base dos pilares. O Envelope não compõe pela receita.
    const extraordinaryIncome = envelope ? 0 : Math.max(0, _finiteNumber(
      data?.allocation?.extraordinaryIncome ?? data?.income?.payroll?.extraordinaryCreditedNet));
    const defs = COMPOSITION_DEFS.filter(def =>
      (def.key !== 'guiltFree' || hasGuiltFree)
      && (def.key !== 'payrollPension' || amounts.payrollPension > 0)
      && (def.key !== 'extraordinaryIncome' || extraordinaryIncome > 0));
    const useDefs = defs.filter(def => def.kind === 'use');
    // Uso líquido: o resgate abate, porque devolveu caixa ao mês. O principal
    // do consignado não entra aqui: ele é saída de caixa, não uso operacional.
    const amortizacao = amounts.amortization;
    // Sem composição conhecida não é amortização, mas sai do caixa igual.
    const loanOutflow = amortizacao + amounts.unknownLoan;
    const totalUsed = useDefs.reduce((total, def) => total + amounts[def.key], 0);
    // O que sobrou de caixa, e quanto disso NÃO veio da receita. Sem separar os
    // dois, um mês em que se tirou da reserva anuncia a retirada como sobra.
    // A amortização do consignado é transferência: não é despesa, mas sai do
    // caixa, então entra no desconto da sobra — nunca no Resultado.
    //
    // No Envelope não existe sobra derivada da receita: o resíduo é o To Budget
    // do snapshot, que pode ser null enquanto ele não estiver disponível. O
    // déficit também é o do snapshot, não a conta receita − usos.
    const toBudget = data?.allocation?.toBudget;
    const unallocated = envelope
      ? (Number.isFinite(toBudget) ? toBudget : null)
      : income + extraordinaryIncome - totalUsed - loanOutflow;
    // Só Reserva e Investimentos resgatam, como em `withdrawals` no servidor.
    // Outros negativo é crédito sem categoria.
    const withdrawn = Math.max(0, -amounts.savings) + Math.max(0, -amounts.investment);
    // Sem sobra da receita a afirmar: no Envelope "A orçar" não sai dela, e com
    // uma parcela de gasto negativa (reembolso líquido, crédito sem categoria) o
    // resíduo inclui um crédito que não é receita.
    const spendingCredit = [amounts.fixed, amounts.guiltFree, amounts.other].some(v => v < 0);
    const incomeShare = !envelope && !spendingCredit ? unallocated : null;
    const leftoverFromIncome = incomeShare == null ? null
      : extraordinaryIncome > 0
        ? Math.max(0, incomeShare - withdrawn - extraordinaryIncome)
        : incomeShare - withdrawn;
    const leftoverFromExtraordinary = incomeShare == null ? null
      : extraordinaryIncome > 0
        ? Math.max(0, incomeShare - withdrawn - leftoverFromIncome)
        : 0;
    const deficitAmount = envelope
      ? Math.max(0, _finiteNumber(data?.allocation?.deficit))
      : Math.max(totalUsed + loanOutflow - income - extraordinaryIncome, 0);
    // O déficit do Tracking é gasto acima da receita. No Envelope ele vem do
    // snapshot: "A orçar" negativo é sobrealocação, e pode existir com o gasto
    // bem abaixo da receita. São faltas diferentes e não compartilham desenho
    // nem texto.
    const deficitKind = deficitAmount > 0 ? (envelope ? 'allocation' : 'income') : null;
    const available = income > 0;
    const hasWithdrawal = withdrawn > 0;
    const hasExtraordinary = extraordinaryIncome > 0;
    const mode = !available ? 'unavailable'
      : (useDefs.some(def => amounts[def.key] < 0) || hasExtraordinary || deficitAmount > 0
        ? 'reconciled' : 'simple');
    // Déficit NÃO vira segmento negativo. Ele já é a parte da pilha que passa do
    // marco de 100%; desenhá-lo também à esquerda do zero pintava o mesmo rombo
    // duas vezes, e do lado que na mesma barra significa resgate.
    const rawSegments = defs
      .filter(def => (def.key !== 'unallocated' || unallocated > 0)
        && (def.key !== 'amortization' || amortizacao > 0)
        && (def.key !== 'unknownLoan' || amounts.unknownLoan > 0))
      .map(def => {
        const amount = def.key === 'unallocated' ? unallocated
          : def.key === 'extraordinaryIncome' ? extraordinaryIncome
            : amounts[def.key];
        const isSource = (def.kind === 'use' && amount < 0) || def.kind === 'source';
        // Fonte ocupa o lado negativo do eixo (à esquerda do zero), inclusive a
        // receita extraordinária, que é dinheiro positivo mas fora da base.
        const rawPct = available ? (isSource ? -Math.abs(amount) : amount) * 100 / income : null;
        return {
          ...def,
          kind: isSource ? 'source' : def.kind,
          amount,
          rawPct,
          pctText: available ? _pctText(amount, income) : '—',
          negative: rawPct != null ? rawPct < 0 : amount < 0,
        };
      });
    const rawValues = rawSegments.map(segment => _finiteNumber(segment.rawPct));
    const negativeExtent = rawValues
      .filter(value => value < 0)
      .reduce((sum, value) => sum + value, 0);
    const positiveExtent = rawValues
      .filter(value => value > 0)
      .reduce((sum, value) => sum + value, 0);
    // O eixo é a extensão real da pilha, inclusive fora do Envelope. No
    // Envelope o gasto pode ser financiado por saldo trazido e o déficit do
    // snapshot continuar zero; prender o eixo em 100% esconderia no overflow
    // da trilha a parcela que passa da receita. O déficit segue como valor
    // exibido, mas não define mais o tamanho do eixo.
    const axis = {
      min: Math.min(0, negativeExtent),
      max: Math.max(100, positiveExtent),
    };
    const span = axis.max - axis.min;
    // Eixo 0–100 é a identidade: evita ruído de ponto flutuante em percentuais
    // que a página já exibia exatos antes de o eixo poder esticar.
    const onTrack = value => (axis.min === 0 && axis.max === 100
      ? value
      : (value - axis.min) / span * 100);
    let positiveCursor = 0;
    let negativeCursor = 0;
    const segments = rawSegments.map(segment => {
      if (!available) {
        return { ...segment, startPct: 0, widthPct: 0, showLabel: false };
      }
      const rawPct = segment.rawPct;
      const isNegative = rawPct < 0;
      const startValue = isNegative
        ? (negativeCursor += rawPct)
        : positiveCursor;
      if (!isNegative) positiveCursor += rawPct;
      // Com o eixo em 0–100 o `onTrack` é a identidade; fora dele, é o que
      // mantém cada parcela e o próprio fim da pilha dentro da trilha.
      const startPct = onTrack(startValue);
      const widthPct = Math.abs(rawPct) / span * 100;
      // O limiar mede a parcela EM RELAÇÃO À RECEITA, não a fração do eixo: com
      // eixo esticado por resgate ou déficit, o span passa de 100 e o rótulo
      // sumia de segmentos que não encolheram.
      return { ...segment, startPct, widthPct, showLabel: Math.abs(rawPct) >= 8 };
    });
    // Decomposição de "Outros" para o tooltip. O Dashboard já a monta; sem ela
    // a segunda maior fatia da barra é um número sem explicação.
    const expenses = data?.allocation?.expenses || data?.expenses || {};
    return {
      available,
      income,
      period,
      mode,
      axis,
      zeroPct: onTrack(0),
      incomeMarkerPct: onTrack(100),
      // O contorno do déficit começa onde as fontes terminam (base + receita
      // extraordinária), não no marco da receita-base: o excedente coberto
      // pelo extraordinário não é rombo. Sem extraordinário, coincide com o
      // marco da receita-base, que segue referência separada no eixo.
      deficitStartPct: onTrack(available ? 100 + extraordinaryIncome * 100 / income : 100),
      showZeroMarker: mode === 'reconciled' && onTrack(0) >= COMPOSITION_MARKER_MIN_PCT,
      // Só déficit de receita estica o eixo à direita; a falta de alocação do
      // Envelope não ocupa largura na pilha.
      showIncomeMarker: deficitKind === 'income'
        && onTrack(100) <= 100 - COMPOSITION_MARKER_MIN_PCT,
      // O Envelope tem falta de alocação própria: uma régua no limite da
      // receita, sem cauda de gasto além do marco.
      showShortfallMarker: deficitKind === 'allocation',
      zeroAlign: _markerAlign(onTrack(0)),
      incomeAlign: _markerAlign(onTrack(100)),
      totalUsed,
      usesTotal: totalUsed + loanOutflow,
      amortization: amortizacao,
      extraordinaryIncome,
      payrollPensionExtraordinary: _finiteNumber(data?.allocation?.payrollPensionExtraordinary),
      unallocated,
      withdrawn,
      leftoverFromIncome,
      leftoverFromExtraordinary,
      deficitAmount,
      deficitKind,
      hasWithdrawal,
      hasExtraordinary,
      otherParts: {
        categorized: _amountOrNull(expenses.categorizedOther),
        hidden: _amountOrNull(expenses.hidden),
        uncategorized: _amountOrNull(expenses.uncategorized),
      },
      segments,
    };
  }

  /** Frase do déficit do Tracking: os usos contra o que de fato entrou.
   * @param {any} view saída de `compositionView` @returns {string} */
  function deficitKey(view) {
    return view.extraordinaryIncome > 0 ? 'composition.deficitExtraordinary' : 'composition.deficit';
  }

  const SEGMENT_TIPS = { extraordinaryIncome: 'extraordinary', amortization: 'amortization',
    payrollPension: 'payrollPension', unallocated: 'leftover', other: 'other' };

  /** Explicação de uma parcela da barra, sem repetir valores. Os pilares só dizem o nome,
   * porque a barra não tem rótulo; retirada explica o resgate.
   * @param {any} segment parcela de `compositionView` @returns {string} */
  function compositionSegmentTip(segment) {
    if (segment.kind === 'unknown') return t('composition.tip.unknownLoan');
    const key = SEGMENT_TIPS[segment.key] ?? (segment.kind === 'source' ? 'withdrawal' : null);
    return key ? t('composition.tip.' + key) : segment.label;
  }

  /** Frase sobre o que a receita-base soma neste recorte.
   * @param {{kind?: string, mode?: string, future?: boolean, income?: any}} o */
  function _headSources(o) {
    const income = o.income || {};
    if (o.mode === 'envelope') {
      return o.kind === 'received' ? 'head.tip.envelopeReceived' : 'head.tip.envelope';
    }
    if (o.future) return 'head.tip.future';
    if (income.payroll?.state === 'regular') {
      return o.kind === 'projected' && o.income.source !== 'received-only'
        ? 'head.tip.payslipProjected' : 'head.tip.payslip';
    }
    if (income.payroll?.state === 'forecast') return 'head.tip.forecast';
    const planned = o.kind === 'projected' && (income.source === 'tracking-budget'
      || income.source === 'received-plus-schedules');
    return planned ? 'head.tip.planned' : 'head.tip.account';
  }

  /** Explicação da receita-base para leigo. Com holerite é uma frase: o que entra além do
   * recebido. Não repete número, rótulo nem frase da tela.
   * @param {{kind?: string, mode?: string, future?: boolean, income?: any, base?: number|null}} o */
  function headTip(o) {
    const slip = o.income?.payroll?.state === 'regular' && !o.future && o.mode !== 'envelope'
      && o.kind !== 'median';
    const keys = [slip ? null : 'head.tip.purpose',
      o.kind === 'median' ? 'head.tip.median' : null,
      _headSources(o),
      o.base > 0 ? null : 'head.tip.noBase'];
    const forecastOut = o.income?.payroll?.state === 'forecast' && !o.future
      && o.mode !== 'envelope';
    if (forecastOut) keys.splice(3, 0, 'head.tip.extraOut');
    const envelopeSlip = o.mode === 'envelope' && !o.future && o.kind !== 'median'
      && o.income?.payroll?.state === 'regular';
    if (envelopeSlip) keys.splice(3, 0, 'head.tip.envelopeWithheld');
    return keys.filter(Boolean).map(key => t(key)).join(' ');
  }

  /** Rótulo da receita-base do mês corrente ou fechado. "Recebida" só quando a base é apenas
   * o que caiu na conta. @param {any} data */
  function headBaseLabel(data) {
    const income = data?.income || {};
    const kind = income.pillarBaseKind ?? (income.basis === 'projected' ? 'projected' : 'received');
    if (kind === 'median') return t('head.baseMedian', { count: income.referenceMonths ?? 6 });
    if (['regular', 'forecast'].includes(income.payroll?.state)) return t('head.baseIncome');
    return t(kind === 'projected' && income.source !== 'received-only'
      ? 'head.baseProjected' : 'head.baseReceived');
  }

  const HISTORY_DEFS = [
    { key: 'fixed', label: Fmt.pillarLabel('fixed') },
    { key: 'guiltFree', label: Fmt.pillarLabel('guiltFree') },
    { key: 'savings', label: Fmt.pillarLabel('savings') },
    { key: 'investment', label: Fmt.pillarLabel('investment') },
    { key: 'other', label: t('other') },
    { key: 'unallocated', label: t('unallocated') },
  ];

  /**
   * Eixo dinâmico para barra 100% empilhada com séries possivelmente negativas
   * (ex.: resgate). Sempre inclui [0,100] e arredonda pro múltiplo de `step`
   * mais próximo pra fora, nunca cortando um mês que passa de 100% da receita.
   * @param {number[][]} perMonthValues  um array de valores de série por mês
   * @param {{step?: number}} [opts]
   * @returns {{min: number, max: number}}
   */
  function stackedAxis(perMonthValues, opts = {}) {
    const step = opts.step ?? 20;
    let maxStack = 100;
    let minStack = 0;
    for (const values of perMonthValues) {
      maxStack = Math.max(maxStack, values.filter(value => value > 0).reduce((sum, value) => sum + value, 0));
      minStack = Math.min(minStack, values.filter(value => value < 0).reduce((sum, value) => sum + value, 0));
    }
    return {
      min: Math.floor(minStack / step) * step,
      max: Math.ceil(maxStack / step) * step,
    };
  }

  function historyView(big4) {
    // A janela (6 fechados + o corrente) é decidida no servidor, em
    // `PLANO_HISTORY_CLOSED_MONTHS` (daemon/pagedata.js): o gráfico desenha o
    // que o payload traz, sem recortar nem preencher.
    const history = big4?.history || [];
    const series = HISTORY_DEFS.map(def => ({
      ...def,
      values: history.map(month => month?.[def.key]?.pct ?? 0),
    }));
    const axis = stackedAxis(history.map((_, index) => series.map(item => item.values[index])));
    return { rows: history, series, axis, labels: historyAxisLabels(history) };
  }

  /** Rótulos do eixo x da Evolução nas duas densidades. Largo: "Jan/26" por
   * barra. Estreito (telefone): só o mês, com o ano numa segunda linha onde ele
   * começa — primeira barra e todo janeiro —, para o rótulo caber sem girar e a
   * virada de ano continuar legível. `*` marca o mês parcial nas duas.
   * @param {Array<{monthKey: string, partial?: boolean}>} history
   * @returns {{wide: string[], narrow: Array<string|string[]>}} */
  function historyAxisLabels(history) {
    const wide = [];
    const narrow = [];
    history.forEach((month, index) => {
      const mark = month.partial ? '*' : '';
      const abbr = Fmt.monthLabel(month.monthKey, 'abbr') + mark;
      const opensYear = index === 0 || month.monthKey.slice(5, 7) === '01';
      wide.push(Fmt.monthLabel(month.monthKey, 'short') + mark);
      narrow.push(opensYear ? [abbr, month.monthKey.slice(0, 4)] : abbr);
    });
    return { wide, narrow };
  }

  /** Old system quotes are decoded from their own catalog, never budget names. */
  function quoteText(quote) {
    const key = quote?.key ?? Object.keys(quoteTexts).find(key => quoteTexts[key] === quote?.text);
    if (key && Object.hasOwn(quoteTexts, key)) return context.t('quotes:' + key);
    return context.locale === 'pt-BR' ? quote?.text || '' : '';
  }

  /** Percentual do mês já decorrido, para comparar consumo × tempo.
   * Mês fechado é 100%; mês futuro não tem tempo decorrido (`null`); o mês
   * corrente usa o dia de hoje sobre os dias do mês. A conta é de calendário,
   * não de horas: dia 1 é o primeiro dia, e o último dia fecha 100%.
   * @param {string} month 'YYYY-MM'
   * @param {Date} [now]
   * @returns {{closed: boolean, future: boolean, percent: number, day: number, days: number}|null}
   */
  function monthProgress(month, now = new Date()) {
    if (!/^\d{4}-\d{2}$/.test(month || '')) return null;
    const [year, monthNumber] = month.split('-').map(Number);
    const days = new Date(year, monthNumber, 0).getDate();
    const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (month < currentKey) return { closed: true, future: false, percent: 100, day: days, days };
    if (month > currentKey) return null;
    const day = now.getDate();
    return {
      closed: false,
      future: false,
      percent: Math.round(Math.min(1, day / days) * 100),
      day,
      days,
    };
  }

  function responseError(data) {
    if (data?.code === 'dataFailed') return t('http.dataFailed');
    return data?.error ? t('http.technical', { detail: data.error }) : t('http.unknown');
  }

  return {
    createForLocale: locale => factory(locale.fmt, locale, quoteTexts),
    quoteText,
    percent,
    responseError,
    monthProgress,
    categoryBudgetView,
    expenseView,
    attentionView,
    pillarViews,
    payslipExpenses,
    categoryLineView,
    payrollNotes,
    payslipClosingView,
    baseFormationView,
    pillarTip,
    plannedSections,
    envelopeUnavailable,
    compositionView,
    COMPOSITION_MARKER_MIN_PCT,
    compositionSegmentTip,
    headTip,
    headBaseLabel,
    deficitKey,
    historyView,
    historyAxisLabels,
    stackedAxis,
  };
}));
