// @ts-check
/* dashboard-model.js — regras puras de apresentação temporal do dashboard. */
(function (factory) {
  const isNode = typeof module === 'object' && module.exports;
  const context = isNode
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (globalThis).Locale;
  const TooltipBlocks = isNode
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (globalThis).TooltipBlocks;
  // plano-model.js carrega antes deste no shell: a decisão de atenção do Plano
  // é a MESMA que a página usa, sem uma segunda regra no sino.
  const PlanoModel = isNode
    ? require('./plano-model.js')
    : /** @type {any} */ (globalThis).PlanoModel;
  const CreditTiers = isNode
    ? require('../lib/credit-tiers.js')
    : /** @type {any} */ (globalThis).CreditTiers;
  const api = factory(context.fmt, context, TooltipBlocks, PlanoModel, CreditTiers);
  if (isNode) module.exports = api;
  else /** @type {any} */ (globalThis).DashboardModel = api;
}(function factory(Fmt, context, TooltipBlocks, PlanoModel, CreditTiers) {
  'use strict';
  const t = (key, params = {}) => context.t('dashboard:' + key, params);

  /** Faixas acionáveis: atenção, crítico e estouro contam; simbólico/unknown/ok não. */
  function overlowTier(tier) {
    return CreditTiers.tierNeedsAttention(tier);
  }

  /** Perfis com cheque especial ou limite de cartão em faixa acionável. */
  function _limitAttention(profiles, accountIds) {
    const affected = [];
    const seen = new Set();
    for (const profile of Object.values(profiles ?? {})) {
      const id = profile?.actualAccountId;
      if (!profile || !accountIds.has(id) || seen.has(id)) continue;
      const overdraftTier = profile.overdraft?.tier;
      const cardTier = profile.creditCard?.tier;
      const needsAttention = overlowTier(overdraftTier) || overlowTier(cardTier);
      if (!needsAttention) continue;
      seen.add(profile.actualAccountId);
      affected.push(profile);
    }
    return affected;
  }

  /**
   * Resume riscos de crédito em uma única ação. Cada conta entra no máximo uma
   * vez, mesmo quando cheque especial, cartão e rotativo exigem atenção ao mesmo
   * tempo. Conta ausente do snapshot não aparece no Dashboard.
   *
   * Rotativo (fatura vencida além da carência, com saldo) é sempre crítico: é o
   * crédito mais caro, e o limite folgado não o denuncia — uma fatura pode vencer
   * sem pagamento e o uso do limite não acender faixa nenhuma.
   * @param {{profiles?:Record<string,any>,accounts?:any,
   *   revolving?:Record<string,{amount:number,dueDate:string,text?:string}>,
   *   creditShortTerm?:any, creditSignals?:any}} [opts]
   */
  function creditAttentionView(opts) {
    return creditAttentionFromFacts(creditAttentionFacts(opts));
  }

  /**
   * Fatos do risco de crédito (a decisão de QUAIS contas exigem atenção), sem
   * texto: o servidor os calcula para `/api/alertas` e o cliente os escreve no
   * idioma da tela com `creditAttentionFromFacts`.
   * @param {Parameters<typeof creditAttentionView>[0]} [opts]
   * @returns {{count: number, critical: boolean, stale: boolean,
   *   signals: {billPaidOverdraft: boolean, billInstallmentInterest: boolean},
   *   revolving: Array<{name: string, usd: boolean, amount: number, dueDate: string}>}|null}
   */
  function creditAttentionFacts(opts) {
    const accounts = [
      ...(opts?.accounts?.onBudget ?? []),
      ...(opts?.accounts?.offBudget ?? []),
    ];
    const accountIds = new Set(accounts.map(account => account.id));
    const limited = _limitAttention(opts?.profiles, accountIds);
    const revolvingById = opts?.revolving ?? {};
    const revolving = accounts.filter(account => revolvingById[account.id]?.amount > 0);
    const ids = new Set([...limited.map(p => p.actualAccountId), ...revolving.map(a => a.id)]);
    const billPaidOverdraft = opts?.creditShortTerm?.pagamentoFaturaChequeEspecial?.ocorreu === true;
    const billInstallmentInterest = opts?.creditShortTerm?.sinais?.parcelamentoFatura?.ocorreu === true
      || opts?.creditSignals?.billInstallmentInterest === true;
    const count = ids.size + Number(billPaidOverdraft) + Number(billInstallmentInterest);
    if (!count) return null;
    return {
      count,
      critical: revolving.length > 0 || limited.some(profile =>
        profile.overdraft?.tier === 'estouro' || profile.creditCard?.tier === 'critico'),
      stale: limited.some(profile => profile.sourceState === 'stale'),
      signals: { billPaidOverdraft, billInstallmentInterest },
      revolving: revolving.map(account => ({
        name: account.name,
        usd: Fmt.isUSDAccount(account.name) || account.currency === 'USD',
        amount: revolvingById[account.id].amount,
        dueDate: revolvingById[account.id].dueDate,
      })),
    };
  }

  /** @param {ReturnType<typeof creditAttentionFacts>|undefined} facts
   * @returns {{count: number, text: string, tone: 'bad'|'warn', tooltip: string}|null} */
  function creditAttentionFromFacts(facts) {
    if (!facts) return null;
    // Só os motivos que dizem onde agir; valor e vencimento não estão na linha do aviso.
    // Fatos de cache antigo podem não trazer os campos.
    const reasons = (facts.revolving ?? []).map(card => {
      const money = card.usd ? Fmt.fmtUSD : Fmt.fmtBRL;
      return t('credit.namedReason', { name: card.name,
        reason: context.t('contas:attention.revolvingDetail',
          { value: money(card.amount), date: Fmt.fmtDayMonth(card.dueDate) }) });
    });
    if (facts.signals?.billPaidOverdraft) reasons.push(t('credit.billPaidOverdraft'));
    if (facts.signals?.billInstallmentInterest) reasons.push(t('credit.billInstallmentInterest'));
    return {
      count: facts.count,
      text: t('credit.attention', { count: facts.count }),
      tone: facts.critical ? 'bad' : 'warn',
      tooltip: [t('credit.attentionTip') + (facts.stale ? ' ' + t('credit.staleNote') : ''),
        ...reasons].join('\n'),
    };
  }

  /**
   * Aviso "Crédito acaba em DD/MM" da Segurança: o dia em que a soma das contas
   * bancárias passa do limite do cheque especial, com os agendamentos, os
   * lançamentos futuros e as faturas de cartão dos próximos 60 dias.
   * `creditEnd` vem de /api/horizonte e sai da regra de web/liquidez-model.js —
   * a mesma data do cabeçalho da Projeção, sem o cenário what-if. Sem data na
   * janela e sem esgotamento, não há aviso.
   * @param {{date: string|null, exhausted: boolean, disponivel: number}|null|undefined} creditEnd
   * @returns {{text: string, tooltip: string}|null}
   */
  function creditEndView(creditEnd) {
    if (!creditEnd) return null;
    if (creditEnd.exhausted) return { text: t('credit.exhausted'), tooltip: t('credit.exhaustedTip') };
    if (!creditEnd.date) return null;
    return { text: t('credit.ends', { date: Fmt.fmtDayMonth(creditEnd.date) }),
      tooltip: t('credit.endsTip') };
  }


  const RESERVE_REASON = {
    'no-link': 'reserve.reason.noLink', 'awaiting-sync': 'reserve.reason.awaitingSync',
    'partial-sync': 'reserve.reason.partialSync',
    divergent: 'reserve.reason.divergent', 'ledger-unavailable': 'reserve.reason.ledgerUnavailable',
    'unknown-liquidity': 'reserve.reason.unknownLiquidity', stale: 'reserve.reason.stale',
    unavailable: 'reserve.reason.unavailable',
  };

  /**
   * Linhas de liquidez da Reserva: valor resgatável, o que está bloqueado (e
   * até quando) e, quando não confirmada, o motivo. É a nota do tooltip e a
   * frase dos e-mails, na mesma ordem.
   * @param {{liquidity?: any}|null|undefined} reserve
   * @returns {string[]}
   */
  function _reserveLiquidityParts(reserve) {
    const liquidity = reserve?.liquidity;
    if (!liquidity || liquidity.reason === 'no-account') return [];
    const figures = [];
    if (liquidity.availableToday != null) figures.push(t('reserve.redeemableToday', { value: Fmt.fmtBRL(liquidity.availableToday) }));
    if (liquidity.locked > 0) {
      figures.push(t('reserve.locked', { value: Fmt.fmtBRL(liquidity.locked) })
        + (liquidity.lockedUntil ? t('reserve.lockedUntil', { date: Fmt.fmtDayMonth(liquidity.lockedUntil) }) : ''));
    }
    if (liquidity.unknown > 0) figures.push(t('reserve.unknownLiquidity', { value: Fmt.fmtBRL(liquidity.unknown) }));
    if (liquidity.state === 'confirmed') return figures;
    const reasonKey = RESERVE_REASON[liquidity.reason];
    return [t('reserve.unconfirmed', { reason: reasonKey ? t(reasonKey) : liquidity.reason }), ...figures];
  }

  /**
   * Quanto da Reserva dá para resgatar hoje, numa frase — a mesma no Dashboard e
   * nos e-mails. Liquidez confirmada diz o valor (e o que está bloqueado, até
   * quando); nos outros estados diz por que não está confirmada, com o que se
   * sabe. Sem conta de Reserva não há o que dizer.
   * @param {{liquidity?: any, availableMonths?: number|null}|null|undefined} reserve saída de `computeReserveHealth`
   * @returns {string}
   */
  function reserveLiquidityText(reserve) {
    return _reserveLiquidityParts(reserve).join(' · ');
  }

  /** Janela da despesa média, em linha própria; sem ela no payload, nada.
   * @param {{averageMonths?: number}} reserve */
  function _reserveWindow(reserve) {
    const months = reserve.averageMonths;
    if (!months) return '';
    return '\n' + t('safety.reserveWindow', { window: Fmt.fmtMonths(months, { trimZero: true }) });
  }

  /**
   * Linha "Reserva" da Segurança. O tooltip só explica; quando parte das posições
   * está bloqueada, diz quanto dá para resgatar e por que pode diferir do saldo.
   * Liquidez não confirmada fica na pílula ao lado.
   * @param {any} reserve saída de `computeReserveHealth`
   * @returns {{value: string, tooltip: string}}
   */
  function reserveView(reserve) {
    const figures = ['currentBalance', 'avgSpending', 'targetAmount', 'currentMonths', 'targetMonths',
      'gapAmount'];
    if (!reserve || !figures.every(key => Number.isFinite(reserve[key]))) {
      return { value: '—', tooltip: t('safety.reserveTip') + '\n' + t('safety.reserveNoData') };
    }
    const current = Fmt.fmtMonths(reserve.currentMonths);
    // A meta é mês inteiro sempre que possível: "6 meses", não "6,0 meses".
    // A casa decimal só volta quando a meta é fracionária ("4,5 meses").
    const target = Fmt.fmtMonths(reserve.targetMonths, { trimZero: true });
    const liquidity = reserve.liquidity;
    const partlyRedeemable = liquidity?.state === 'confirmed'
      && (liquidity.locked > 0 || liquidity.unknown > 0);
    const note = partlyRedeemable
      ? '\n\n' + t('safety.reserveLiquidityNote', { figures: reserveLiquidityText(reserve) }) : '';
    return {
      value: t('safety.reserveValue', { current, target }),
      tooltip: t('safety.reserveTip') + _reserveWindow(reserve) + note,
    };
  }

  /** Origem da margem como texto curto, para acompanhar o desconto. @param {string} [source] */
  function _marginOrigin(source) {
    return source ? t(`folga.marginSource.${source}`) : '';
  }

  /**
   * Composição da folga, uma linha por parcela, sem repetir a data do período.
   * A origem da margem acompanha o desconto; null e zero são estados diferentes
   * e só o zero vira linha.
   * @param {any} folga
   * @returns {string[]}
   */
  function _folgaParts(folga) {
    const c = folga.components;
    const parts = [t('folga.bankBalance', { value: Fmt.fmtSigned(c.bankBalance) })];
    if (c.commitments > 0) parts.push(t('folga.commitments', { value: Fmt.fmtBRL(c.commitments) }));
    if (c.bills > 0) parts.push(t('folga.bills', { value: Fmt.fmtBRL(c.bills) }));
    if (c.aportes > 0) parts.push(t('folga.aportes', { value: Fmt.fmtBRL(c.aportes) }));
    if (c.essentials > 0) parts.push(t('folga.essentials', { value: Fmt.fmtBRL(c.essentials) }));
    if (typeof c.margin === 'number' && Number.isFinite(c.margin)) {
      const origin = _marginOrigin(c.marginSource);
      parts.push(t(origin ? 'folga.marginWithSource' : 'folga.margin',
        { value: Fmt.fmtBRL(c.margin), origin }));
    }
    return parts;
  }

  /** Avisos curtos que só aparecem quando impedem a conta de fechar. As notas
   * de aporte, holerite e dia do salário saíram: o que fica fora está na última
   * linha.
   * @param {any} folga @returns {string[]} */
  function _folgaNotes(folga) {
    const c = folga.components;
    const notes = [];
    if (typeof c.margin !== 'number' && c.marginSource && c.marginSource !== 'manual') {
      // Automática indisponível não é margem zero nem "desligada": o método e a
      // incompletude da folga precisam aparecer.
      notes.push(t('folga.note.marginAuto', { method: _marginOrigin(c.marginSource) }));
    }
    // O insumo ausente só piora o resultado: com folga, o valor real pode ser
    // menor; com falta, a falta real pode ser maior — nunca "subestimado" nos dois.
    if (c.essentials == null) {
      notes.push(t(folga.available < 0 ? 'folga.note.essentialsShortfall' : 'folga.note.essentials'));
    }
    if (c.undatedCards > 0) {
      notes.push(t(folga.available < 0 ? 'folga.note.undatedCardsShortfall' : 'folga.note.undatedCards'));
    }
    return notes;
  }

  /** Parcelas da falta que não são contas a vencer, ou `null` sem nenhuma.
   * @param {any} components @returns {'aportes'|'margin'|'both'|null} */
  function _shortfallExtras(components) {
    const aportes = components.aportes > 0;
    const margin = components.margin > 0;
    if (aportes && margin) return 'both';
    if (aportes) return 'aportes';
    return margin ? 'margin' : null;
  }

  /**
   * Tooltip da falta: o que ela é e, se passar do cheque especial, quanto ainda
   * faltaria. Com salário, `period` traz a data limite da conta, que a tela não
   * mostra. Os avisos de conta incompleta continuam.
   * @param {any} folga @param {string} period @returns {string}
   */
  function _shortfallTip(folga, period) {
    const limit = folga.components.creditLimit;
    const beyond = limit > 0 ? -(folga.available + limit) : 0;
    const extras = _shortfallExtras(folga.components);
    // Com aporte ou margem, o excedente pode não ser de conta a vencer.
    const beyondKey = extras ? 'folga.shortfallOverCredit' : 'folga.shortfallBeyondCredit';
    return [
      t(folga.untilSalary ? 'folga.shortfallTip' : 'folga.shortfallTipNoSalary'),
      folga.untilSalary ? period : null,
      extras ? t('folga.shortfallIncludes.' + extras) : null,
      beyond > 0 ? t(beyondKey, { value: Fmt.fmtBRL(beyond) }) : null,
      ..._folgaNotes(folga),
    ].filter(Boolean).join('\n');
  }

  /**
   * Última linha: o que fica fora da conta. O salário e as receitas agendadas
   * não entram na folga; sem o valor do salário, a linha fala só de receitas
   * futuras. `''` quando não há nada fora a citar.
   * @param {any} folga @returns {string}
   */
  function _outsideLine(folga) {
    const c = folga.components;
    const hasIncome = Array.isArray(c.forecastIncomeItems)
      && c.forecastIncomeItems.length > 0 && c.forecastIncomeTotal > 0;
    if (folga.untilSalary && typeof c.paydayIncome === 'number') {
      return hasIncome
        ? t('folga.outside.salaryIncome', { value: Fmt.fmtBRL(c.paydayIncome) })
        : t('folga.outside.salary', { value: Fmt.fmtBRL(c.paydayIncome) });
    }
    return folga.untilSalary || hasIncome ? t('folga.outside.income') : '';
  }

  /**
   * Parte do mês da folga: com o salário efetivo DEPOIS do último dia do mês e
   * folga positiva, o teto diário segue o mesmo, mas a manchete mostra só o que
   * cabe até o fim do mês (`perDay` × dias de hoje ao fim do mês, hoje incluído,
   * como `daysRemaining`) e o resto fica reservado até o salário. `null` quando
   * o salário cai no mês, não há folga ou o payload não traz o dia de hoje.
   * @param {any} folga
   * @returns {{end: string, days: number, amount: number, reserved: number}|null}
   */
  function folgaMonthPart(folga) {
    if (!folga || !folga.untilSalary || !folga.asOf || !(folga.available > 0)
      || typeof folga.perDay !== 'number') return null;
    const end = folga.asOf.slice(0, 7) + '-' + String(_lastDayOfMonth(folga.asOf.slice(0, 7))).padStart(2, '0');
    if (folga.until <= end) return null;
    const days = Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(folga.asOf + 'T00:00:00Z')) / 86400000) + 1;
    const amount = folga.perDay * days;
    return { end, days, amount, reserved: folga.available - amount };
  }

  /**
   * Juízo (cor da borda) do cabeçalho. No mês corrente com manchete de caixa ele
   * segue o número exibido: `pos` com folga, `null` com zero, `neg` com falta.
   * Sem manchete de caixa (mês fechado, ou sem cota) segue o resultado.
   * @param {{isCurrentMonth: boolean, dailyBudget: any, result: number}} input
   * @returns {'pos'|'neg'|null}
   */
  function cashJudgment({ isCurrentMonth, dailyBudget, result }) {
    // Resultado indisponível não vira juízo: `null >= 0` era positivo e pintava
    // de verde um número que a tela nem tinha.
    const byResult = Number.isFinite(result) ? (result >= 0 ? 'pos' : 'neg') : null;
    if (!isCurrentMonth || !dailyBudget) return byResult;
    const shown = dailyBudget.mode === 'envelope'
      ? (dailyBudget.available === true ? dailyBudget.components?.available : undefined)
      : dailyBudget.available;
    if (typeof shown !== 'number') return dailyBudget.mode === 'envelope' ? null : byResult;
    return shown > 0 ? 'pos' : shown < 0 ? 'neg' : null;
  }

  /**
   * Manchete "Posso gastar hoje" em Tracking: a folga até o salário
   * (`computeDailyBudgetTracking`). Com folga, o teto diário; sem folga, o
   * próprio buraco — dividir um buraco por dias não diz nada. O tooltip da folga
   * traz a composição; o da falta só explica.
   * @param {any} folga
   * @returns {{label: string, value: string, valueTone?: 'neg', unit?: string, ctx: string,
   *   tooltip: string, forecastIncome: {label: string, value: string, tooltip: string}|null}|null}
   */
  function folgaView(folga) {
    if (!folga || !folga.components) return null;
    return { ..._folgaHeadline(folga), forecastIncome: _forecastIncomeView(folga) };
  }

  /**
   * Linha "a receber até o salário" do contexto: o total das receitas agendadas até
   * a véspera e, no tooltip, cada uma com data, nome e valor. Não entram na folga.
   * `null` sem receita no período (ou payload antigo).
   * @param {any} folga
   * @returns {{label: string, value: string, tooltip: string}|null}
   */
  function _forecastIncomeView(folga) {
    const c = folga.components;
    const items = Array.isArray(c.forecastIncomeItems) ? c.forecastIncomeItems : [];
    if (!items.length || !(c.forecastIncomeTotal > 0)) return null;
    return {
      label: folga.untilSalary ? t('folga.forecast.label')
        : t('folga.forecast.labelUntil', { date: Fmt.fmtDayMonth(folga.until) }),
      value: Fmt.fmtBRL(c.forecastIncomeTotal),
      tooltip: TooltipBlocks.tooltipText({
        composition: items.map(item => t('folga.forecast.line', {
          date: Fmt.fmtDayMonth(item.date), name: item.name, value: Fmt.fmtBRL(item.amount) })),
        notes: [t(folga.available < 0 ? 'folga.forecast.tipShortfall' : 'folga.forecast.tip')],
      }),
    };
  }

  /** Composição da folga (sobra ou zero), uma linha por ideia: período, parcelas,
   * resultado, teto diário, parte do mês, avisos e o que fica fora.
   * @param {any} folga @param {string} period @returns {string} */
  function _allowanceTip(folga, period) {
    const lines = [period, ..._folgaParts(folga),
      t('folga.result.allowance', { value: Fmt.fmtBRL(folga.available) })];
    const days = typeof folga.daysRemaining === 'number' && folga.daysRemaining > 0 ? folga.daysRemaining : null;
    if (folga.available > 0 && typeof folga.perDay === 'number' && days) {
      lines.push(t('folga.perDay', { count: days,
        perDay: Fmt.fmtBRL(folga.perDay), total: Fmt.fmtBRL(folga.available) }));
    }
    const month = folgaMonthPart(folga);
    if (month) {
      const end = Fmt.fmtDayMonth(month.end);
      lines.push(t('folga.monthPart', { date: end, value: Fmt.fmtBRL(month.amount) }),
        t('folga.monthReserved', { value: Fmt.fmtBRL(month.reserved) }));
    }
    lines.push(..._folgaNotes(folga), _outsideLine(folga));
    return lines.filter(Boolean).join('\n');
  }

  /** @param {any} folga */
  function _folgaHeadline(folga) {
    const until = Fmt.fmtDayMonth(folga.until);
    // Com salário, a conta vai até a véspera; sem salário, o fim da janela é o
    // próprio `until` — o fallback nunca inventa um payday.
    const cutoff = Fmt.fmtDayMonth(folga.untilSalary ? (folga.horizonEnd || folga.until) : folga.until);
    const noSalary = folga.salaryOverdue ? t('folga.noSalary.overdue') : t('folga.noSalary.none');
    const period = folga.untilSalary
      ? t('folga.period.salary', { cutoff, payday: until })
      : t('folga.period.none', { date: cutoff, reason: noSalary });
    const tooltip = folga.available < 0 ? _shortfallTip(folga, period) : _allowanceTip(folga, period);
    const month = folgaMonthPart(folga);
    const partial = folga.partial ? t('folga.partial') : '';
    if (folga.available > 0 && typeof folga.perDay === 'number') {
      return { label: t('head.available'), value: Fmt.fmtBRL(folga.perDay), unit: t('head.perDay'), tooltip,
        ctx: (month ? t('folga.ctx.monthPart', { value: Fmt.fmtBRL(month.amount), date: Fmt.fmtDayMonth(month.end) })
          : folga.untilSalary ? t('folga.ctx.untilSalary', { date: until }) : t('folga.ctx.until', { date: until, reason: noSalary })) + partial };
    }
    const ctx = (folga.untilSalary ? t('folga.ctx.salaryAt', { date: until }) : noSalary) + partial;
    // Zero não é buraco: a manchete diz que não há folga, sem rótulo de falta.
    if (folga.available === 0) {
      return { label: folga.untilSalary ? t('folga.zero.untilSalary') : t('folga.zero.until', { date: until }),
        value: Fmt.fmtSigned(0), tooltip, ctx };
    }
    // O rótulo já diz o horizonte; o contexto só acrescenta a data ou o motivo.
    return { label: folga.untilSalary ? t('folga.shortfall.untilSalary') : t('folga.shortfall.until', { date: until }),
      value: Fmt.signedValue('short', folga.available).text, valueTone: /** @type {const} */ ('neg'),
      tooltip, ctx };
  }

  /**
   * Linha de cobertura da Reserva, nas formas longa (desktop) e curta (telefone).
   * Menos de um dia de despesa vira texto legível, não "0,0 de 1 mês".
   * @param {{currentMonths: number, targetMonths: number}} reserve
   * @param {string} current @param {string} target
   * @returns {{long: string, short: string}}
   */
  function reserveCoverage(reserve, current, target) {
    const count = reserve.targetMonths;
    if (reserve.currentMonths >= reserve.targetMonths) {
      return { long: t('safety.reserveGoalMet', { target, count }), short: t('safety.reserveGoalMetShort') };
    }
    if (reserve.currentMonths * 30 < 1) {
      return { long: t('safety.reserveCoverageLessThanDay'), short: t('safety.reserveCoverageLessThanDayShort') };
    }
    return {
      long: t('safety.reserveCoverage', { current, target, count }),
      short: t('safety.reserveCoverageShort', { current, target, count }),
    };
  }

  /** Último dia do mês (YYYY-MM), em calendário UTC como `_addDays`. @param {string} month */
  function _lastDayOfMonth(month) {
    const [year, monthNumber] = month.split('-').map(Number);
    return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  }

  /**
   * Tooltip da cota diária Envelope: saldo do pool e agendamentos na composição,
   * disponível e divisão pelos dias no resultado, o que fica fora nas notas.
   * `null`/indisponível é nota, nunca zero.
   * @param {any} dailyBudget @param {string} month YYYY-MM
   * @returns {string}
   */
  function envelopeTip(dailyBudget, month) {
    const end = Fmt.fmtDayMonth(month + '-' + String(_lastDayOfMonth(month)).padStart(2, '0'));
    if (dailyBudget?.available !== true) {
      const reasons = ['envelope_pool_not_configured', 'snapshot_unavailable', 'snapshot_invalid',
        'envelope_overallocated', 'mixed_currency_on_budget', 'envelope_category_missing'];
      const reason = reasons.includes(dailyBudget?.reason)
        ? t('reasons.' + dailyBudget.reason)
        : dailyBudget?.reason ? t('http.technical', { detail: dailyBudget.reason }) : t('head.unavailableReason');
      return TooltipBlocks.tooltipText({
        composition: [t('head.envelopePeriod', { date: end })],
        result: [t('head.envelopeUnavailableResult')],
        notes: [t('head.envelopeUnavailableReason', { reason })],
      });
    }
    const components = dailyBudget.components || {};
    const available = components.available ?? 0;
    const days = dailyBudget.daysRemaining;
    const perDay = dailyBudget.perDay;
    return TooltipBlocks.tooltipText({
      composition: [
        t('head.envelopePeriod', { date: end }),
        t('head.envelopeBalance', { value: Fmt.fmtSigned(components.poolBalance ?? 0) }),
        t('head.envelopeSchedules', { value: Fmt.fmtBRL(components.pendingPoolSchedules ?? 0) }),
      ],
      result: [
        available < 0
          ? t('head.envelopeShortfall', { date: end, value: Fmt.signedValue('short', available).text })
          : t('head.envelopeAvailable', { value: Fmt.fmtSigned(available) }),
        typeof perDay === 'number' && days > 0
          ? t('head.envelopePerDay', {
            perDay: (perDay < 0 ? '−' : '') + Fmt.fmtBRL(Math.abs(perDay)),
            total: Fmt.fmtSigned(available),
            count: days,
          })
          : null,
      ],
      notes: [t('head.envelopeNote')],
    });
  }

  /**
   * Parcelas visíveis da manchete de um mês futuro, além de receita e despesa.
   * Parcela zero não aparece. Sem orçado (`available: false`) não há saldo
   * previsto e a tela avisa; bloco ausente (cache antigo) não afirma nada.
   * @param {{net: number, technical?: number}} scheduled
   * @param {{available: boolean, unscheduled?: number, budgetedIncome?: number,
   *   balance?: number}|undefined} forecast
   * @returns {{items: Array<{key: string, label: string, value: string}>, missing: boolean}}
   */
  function futureBalanceItems(scheduled, forecast) {
    const item = (/** @type {string} */ key, /** @type {number} */ cents) => ({
      key, label: t('future.' + key), value: Fmt.fmtSigned(cents, { plus: key !== 'balance' }),
    });
    const parts = [
      ['transfers', scheduled.technical || 0],
      ['unscheduled', forecast?.available ? -(forecast.unscheduled || 0) : 0],
      ['budgetedIncome', forecast?.available ? forecast.budgetedIncome || 0 : 0],
    ].filter(([, cents]) => cents !== 0);
    const items = parts.map(([key, cents]) => item(String(key), Number(cents)));
    if (forecast?.available && items.length) items.push(item('balance', forecast.balance || 0));
    return { items, missing: forecast?.available === false };
  }

  /**
   * Tooltip da manchete de um mês futuro. Com parcelas visíveis (ou sem orçado)
   * explica o que entra em cada uma, sem repetir valores; sem elas, detalha o
   * resultado agendado.
   * @param {{income: number, expense: number, net: number, technical?: number}} scheduled
   * @param {string} month YYYY-MM
   * @param {Parameters<typeof futureBalanceItems>[1]} [forecast]
   * @returns {string}
   */
  function futureTip(scheduled, month, forecast) {
    const period = t('future.period', { month: Fmt.monthLabel(month, 'long') });
    const view = futureBalanceItems(scheduled, forecast);
    if (view.items.length || view.missing) {
      return TooltipBlocks.tooltipText({
        composition: [period],
        notes: [
          t('future.note'),
          t('future.noteCash'),
          view.missing ? t('future.noteNoBudget') : t('future.noteBudget'),
          ...(forecast?.budgetedIncome ? [t('future.noteBudgetedIncome')] : []),
          t('future.noteOpening'),
        ],
      });
    }
    return TooltipBlocks.tooltipText({
      composition: [
        period,
        t('future.incomeLine', { value: Fmt.fmtSigned(scheduled.income, { plus: true }) }),
        t('future.expenseLine', { value: Fmt.fmtSigned(scheduled.expense) }),
      ],
      result: [t('future.resultLine', { value: Fmt.fmtSigned(scheduled.net, { plus: true }) })],
      notes: [t('future.note'), t('future.noteUnscheduled'), t('future.noteAportes')],
    });
  }

  /** Rótulo do Resultado do mês pelo sinal: superávit, déficit ou zero. No mês
   * em andamento o rótulo neutro diz que a conta ainda não fechou. Com o holerite
   * na conta, o rótulo diz isso.
   * @param {number} result @param {{partial?: boolean, payslip?: boolean}} [opts] */
  function monthResultLabel(result, opts) {
    const suffix = opts?.payslip ? 'Payslip' : '';
    if (opts?.partial) return t('head.resultPartialLabel' + suffix);
    if (result > 0) return t('head.resultSurplus' + suffix);
    if (result < 0) return t('head.resultDeficit' + suffix);
    return t('head.result' + suffix);
  }

  /** Rótulo de uma palavra do resultado no resumo do telefone; o contexto
   * (realizado, recebida) já está no título do card. Com o holerite na conta não
   * encurta: a palavra sozinha esconderia a diferença. No mês em andamento o
   * curto é o neutro, sem "até agora".
   * @param {number} result @param {{partial?: boolean, payslip?: boolean}} [opts] */
  function monthResultShortLabel(result, opts) {
    if (opts?.payslip) {
      return opts.partial ? t('head.resultPayslip') : monthResultLabel(result, { payslip: true });
    }
    if (opts?.partial) return t('head.resultShort');
    if (result > 0) return t('head.resultSurplusShort');
    if (result < 0) return t('head.resultDeficitShort');
    return t('head.resultShort');
  }

  /**
   * Resultado do mês (receita − despesas) para as duas superfícies: manchete do
   * Dashboard e cabeçalho do Destino.
   * @param {any} summary `allocation.monthResult`
   * @param {{partial?: boolean}} [opts] mês em andamento: rótulo "até agora"
   * @returns {{label:string,shortLabel:string,value:string,amount:string,
   *   tone:'pos'|'neg'|null}|null}
   */
  function monthResultView(summary, opts) {
    if (!summary || !Number.isFinite(summary.result)) return null;
    const labelOpts = { partial: opts?.partial === true, payslip: summary.payslipInResult === true };
    return {
      label: monthResultLabel(summary.result, labelOpts),
      shortLabel: monthResultShortLabel(summary.result, labelOpts),
      value: Fmt.fmtSigned(summary.result, { plus: true }),
      amount: Fmt.signedValue('balance', summary.result).text,
      tone: summary.result > 0 ? 'pos' : summary.result < 0 ? 'neg' : null,
    };
  }

  /** Tooltip do resultado: o que entra e o que fica de fora, sem a conta.
   * Resultado indisponível é dito, não vira zero.
   * @param {any} summary `allocation.monthResult` @returns {string} */
  function monthResultTip(summary) {
    const tip = t(summary?.payslipInResult ? 'head.resultTipPayslip' : 'head.resultTip');
    return Number.isFinite(summary?.result) ? tip : tip + '\n' + t('head.resultUnavailable');
  }

  /**
   * Tooltip de "Mês à frente": o que a cobertura mede e, sem dado, por quê.
   * @param {any} oma saída de /api/horizonte
   * @returns {string}
   */
  function oneMonthAheadTip(oma) {
    const tip = t('safety.aheadTip');
    if (oma?.hasData) return tip;
    return tip + '\n' + t(oma ? 'safety.aheadNoData' : 'safety.aheadMissing');
  }

  /**
   * Tooltip do saldo da Agenda: recorte e as duas parcelas na composição,
   * líquido no resultado; atrasados, pagos de hoje e itens recolhidos nas notas.
   * @param {{net: number, count: number, inflow: number, outflow: number, until: string|null}} totals
   * @param {{restCount?: number, future?: boolean}} [opts]
   * @returns {string}
   */
  /** Tooltip do selo de divergência na Agenda: o `next_date` vigente e a
   * ocorrência que ficou sem pagamento. @param {{nextDate?: string|null, date?: string,
   *   originalDueDate?: string}} row @returns {string} */
  function agendaDivergenceTip(row) {
    return t('agenda.divergenceTip', {
      next: Fmt.fmtDayMonth(row.nextDate || row.date || ''),
      date: Fmt.fmtDayMonth(row.originalDueDate || row.date || ''),
    });
  }

  function agendaTotalsTip(totals, opts) {    const restCount = opts?.restCount ?? 0;
    const future = opts?.future === true;
    // Mês futuro não tem atrasado nem pago hoje: a nota só existe quando o
    // recorte é do mês em andamento — citá-los lá seria falar do que não há.
    const notes = [t('agenda.noteMethod')];
    if (!future) notes.push(t('agenda.noteToday'));
    if (restCount > 0) notes.push(t('agenda.noteRest', { count: restCount }));
    return TooltipBlocks.tooltipText({
      composition: [
        t('agenda.totalCount', { count: totals.count }),
        t('agenda.inflowsLine', { value: Fmt.fmtSigned(totals.inflow, { plus: true }) }),
        t('agenda.outflowsLine', { value: Fmt.fmtSigned(totals.outflow) }),
      ],
      result: [totals.until
        ? t('agenda.totalResultUntil', { date: Fmt.fmtDayMonth(totals.until), value: Fmt.fmtSigned(totals.net, { plus: true }) })
        : t('agenda.totalResult', { value: Fmt.fmtSigned(totals.net, { plus: true }) })],
      notes,
    });
  }

  /**
   * Tooltip da linha "Até o salário": período e a contagem na composição,
   * saldo no resultado; o corte do dia do salário e o que está recolhido nas
   * notas.
   * @param {{net: number, count: number, inflow: number, outflow: number, date: string,
   *   shown: {net: number, count: number},
   *   hidden: {net: number, count: number, until: string|null}}|null} untilSalary
   * @returns {string}
   */
  function agendaSalaryTip(untilSalary) {
    if (!untilSalary) return '';
    const date = Fmt.fmtDayMonth(untilSalary.date);
    const notes = [t('salary.noteCut'), t('salary.noteSources')];
    if (untilSalary.hidden.count > 0) notes.push(t('salary.noteRest', { count: untilSalary.hidden.count }));
    return TooltipBlocks.tooltipText({
      composition: [
        t('salary.period', { date }),
        t('salary.countLine', { count: untilSalary.count }),
        t('salary.inflowsLine', { value: Fmt.fmtSigned(untilSalary.inflow, { plus: true }) }),
        t('salary.outflowsLine', { value: Fmt.fmtSigned(untilSalary.outflow) }),
      ],
      result: [untilSalary.count === 0
        ? t('salary.resultNone')
        : t('salary.resultLine', { value: Fmt.fmtSigned(untilSalary.net, { plus: true }) })],
      notes,
    });
  }

  // Ordem do bloco Pendências: o que distorce número antes do que só pede ação.
  const PENDING_ORDER = ['saldo', 'importacao', 'consentimento', 'pluggy-secret', 'divida', 'fatura', 'projecao', 'conciliacao-amazon', 'conciliacao-mercado-livre',
    'agendamento-sem-categoria', 'debito-sem-captura', 'categoria'];
  const PENDING_SOURCE_LABEL = {
    saldo: t('pending.source.saldo'), importacao: t('pending.source.importacao'), consentimento: t('pending.source.consentimento'),
    'pluggy-secret': t('pending.source.pluggy-secret'),
    divida: t('pending.source.divida'), fatura: t('pending.source.fatura'), projecao: t('pending.source.projecao'),
    'conciliacao-amazon': t('pending.source.conciliacao-amazon'),
    'conciliacao-mercado-livre': t('pending.source.conciliacao-mercado-livre'),
    'debito-sem-captura': t('pending.source.debito-sem-captura'),
    'agendamento-sem-categoria': t('pending.source.agendamento-sem-categoria'),
  };
  const PENDING_ENTRIES_SHOWN = 3;

  /** "Nome +R$ 600,00, Outro −R$ 250,00 e mais N": até 3 linhas e o resto contado.
   * @param {Array<{name: string, amount: number}>} entries */
  function _scheduleList(entries) {
    const list = entries.slice(0, PENDING_ENTRIES_SHOWN)
      .map(entry => `${entry.name} ${Fmt.fmtSigned(entry.amount, { plus: true })}`).join(', ');
    const rest = entries.length - PENDING_ENTRIES_SHOWN;
    return rest > 0 ? t('pending.agendamento.more', { list, count: rest }) : list;
  }

  /** Um título só; a direção vem do sinal de cada valor, e o tooltip explica só os casos presentes.
   * @param {{count: number, entries?: Array<{name: string, amount: number}>}} item */
  function _uncategorizedSchedulesRow(item) {
    const entries = item.entries ?? [];
    const inflow = entries.some(entry => entry.amount > 0);
    const outflow = entries.some(entry => entry.amount < 0);
    const kind = inflow && outflow ? 'both' : inflow ? 'inflow' : 'outflow';
    return { text: t('pending.agendamento.text', { count: item.count }), detail: _scheduleList(entries),
      tone: 'warn', href: '/agendamentos', tooltip: t(`pending.agendamento.tooltip.${kind}`) };
  }

  const EXPIRING_STATES = ['consent-expiring', 'authorization-expiring'];
  const PENDING_PRODUCT = {
    accounts: t('pending.product.accounts'), creditCards: t('pending.product.creditCards'),
    transactions: t('pending.product.transactions'), investments: t('pending.product.investments'), loans: t('pending.product.loans'),
  };

  /** @param {string} state @returns {string} */
  function _consentTooltipKey(state) {
    if (state.startsWith('authorization-')) return 'pending.consentimento.authorizationTooltip';
    return state === 'waiting-user-input' ? 'pending.consentimento.waitingTooltip' : 'pending.consentimento.tooltip';
  }

  /** Secret da Pluggy: vencimento próximo, vencido ou recusado pela /auth.
   * @param {any} item */
  function _pluggySecretRow(item) {
    const date = Fmt.fmtDateFull(item.date);
    const presumed = item.presumed ? t('pending.pluggySecret.presumed') : '';
    const detail = item.state === 'expiring'
      ? t(item.days === 0 ? 'pending.pluggySecret.today' : 'pending.pluggySecret.inDays', { count: item.days, date, presumed })
      : t(`pending.pluggySecret.${item.state === 'expired' ? 'expired' : item.state}`, { date, presumed });
    return { text: t('pending.pluggySecret.text'), detail, tone: item.state === 'expiring' ? 'warn' : 'bad',
      href: '/configuracao', tooltip: t(item.state === 'pluggy-client-disabled'
        ? 'pending.pluggySecret.tooltipDisabled' : 'pending.pluggySecret.tooltip') };
  }

  /** Uma linha por pendência: o que é, o impacto e onde resolver.
   * @param {any} item @param {Record<string, string>} consentLabels */
  function _pendingRow(item, consentLabels) {
    const name = item.name || t('pending.account');
    const day = item.date ? Fmt.fmtDayMonth(item.date) : null;
    switch (item.source) {
      case 'saldo': return { text: t('pending.saldo.text', { name }), amount: item.amount, detail: t('pending.checkedOn', { date: day }),
        tone: 'bad', href: '/contas',
        tooltip: t('pending.saldo.tooltip') };
      case 'importacao': return { text: t('pending.importacao.text', { name }), amount: item.amount,
        detail: t('pending.importacao.detail', { count: item.count }), tone: 'bad', href: '/contas',
        tooltip: t('pending.importacao.tooltip') };
      case 'consentimento': return { text: t('pending.consentimento.text', { name }),
        detail: item.state === 'products-stale'
          ? t('pending.consentimento.stale', { products: (item.products || []).map(product => PENDING_PRODUCT[product] || product).join(', '), date: day })
          : (consentLabels[item.state] || item.state) + (EXPIRING_STATES.includes(item.state) && day ? t('pending.consentimento.expiring', { date: day }) : ''),
        tone: item.state === 'products-stale' || EXPIRING_STATES.includes(item.state) ? 'warn' : 'bad', href: '/configuracao',
        tooltip: t(_consentTooltipKey(item.state)) };
      case 'pluggy-secret': return _pluggySecretRow(item);
      case 'divida': return { text: t('pending.divida.text', { name }),
        detail: day ? t('pending.divida.lastEntry', { date: day }) : t('pending.divida.none'), tone: 'warn', href: '/contas',
        tooltip: t('pending.divida.tooltip') };
      case 'fatura': return { text: t('pending.fatura.text', { name }), amount: -item.amount,
        detail: t('pending.fatura.detail', { estimated: item.estimated ? t('pending.fatura.estimated') : '', date: day }), tone: 'warn', href: '/contas',
        tooltip: t('pending.fatura.tooltip') };
      case 'projecao': return { text: t('pending.projecao.text', { name }), detail: t('pending.projecao.detail'),
        tone: 'warn', href: '/forecast?conta=bancos#fc-projecao',
        tooltip: t('pending.projecao.tooltip') };
      case 'conciliacao-amazon':
      case 'conciliacao-mercado-livre': return { text: t(`pending.conciliacao.${item.source.slice(12)}`, { count: item.count }),
        detail: t('pending.conciliacao.detail'), tone: 'warn',
        href: `/transacoes?conciliar=${item.source.slice(12)}`, tooltip: t('pending.conciliacao.tooltip') };
      case 'debito-sem-captura': return { text: t('pending.debito.text', { name }), detail: day,
        amount: item.amount, tone: 'warn', href: `/transacoes?mes=${item.date.slice(0, 7)}`, tooltip: t('pending.debito.tooltip') };
      case 'agendamento-sem-categoria': return _uncategorizedSchedulesRow(item);
      default: return null;
    }
  }

  /**
   * Bloco Pendências do Dashboard. `pendencias` vem de /api/horizonte
   * (`actual/pendencias.js`); "sem categoria" é a contagem do mês que o Dashboard
   * já tem. Cada pendência uma vez, na ordem de `PENDING_ORDER`; fonte que
   * falhou vira uma linha de "não conferido", nunca silêncio.
   * @param {{items: any[], unchecked: string[]}|null|undefined} pendencias
   * @param {{uncategorized?: {count: number, total: number}|null, consentLabels?: Record<string, string>,
   *   month?: string|null}} [opts]
   * @returns {{rows: Array<{id: string, text: string, detail: string, amount?: number, tone: string,
   *   href: string, tooltip: string}>, unchecked: string|null, uncheckedSources: string[]}|null} `null` sem nada a mostrar
   */
  function pendenciasView(pendencias, opts) {
    const consentLabels = opts?.consentLabels ?? {};
    const rows = [];
    for (const item of pendencias?.items ?? []) {
      const row = _pendingRow(item, consentLabels);
      if (row) rows.push({ id: item.id, source: item.source, ...row });
    }
    const uncategorized = opts?.uncategorized;
    if (uncategorized && uncategorized.count > 0) {
      // "Neste mês" é o mês da contagem, não o que a tela estava navegando.
      // O deep link explícito reabre o mês certo e a revisão de categorização
      // (que só existe no mês corrente) aparece.
      const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(opts?.month ?? '') ? opts?.month : null;
      rows.push({ id: 'categoria:mes', source: 'categoria', amount: undefined, tone: 'warn',
        href: month ? `/transacoes?mes=${month}` : '/transacoes',
        text: t('pending.uncategorized', { count: uncategorized.count }),
        detail: Fmt.fmtBRL(uncategorized.total),
        tooltip: t('pending.uncategorized.tooltip') });
    }
    rows.sort((a, b) => PENDING_ORDER.indexOf(a.source) - PENDING_ORDER.indexOf(b.source));
    const failed = (pendencias?.unchecked ?? []).map(source => PENDING_SOURCE_LABEL[source]).filter(Boolean);
    if (!rows.length && !failed.length) return null;
    return {
      rows: rows.map(({ source: _source, ...row }) => row),
      unchecked: failed.length ? t('pending.unchecked', { sources: failed.join(', ') }) : null,
      uncheckedSources: failed,
    };
  }

  /** Contagem segura vinda do servidor: ausente é zero; `null` é desconhecida. */
  const _countOrNull = value => value === undefined
    ? 0 : Number.isSafeInteger(value) && value >= 0 ? value : null;

  /** @param {any} src @returns {any} */
  function _automationFacts(src) {
    if (src === undefined) return null;
    if (src === null) return { newProposals: null, conflicts: null, integrity: null };
    return {
      newProposals: _countOrNull(src.newProposals),
      conflicts: _countOrNull(src.conflicts),
      integrity: typeof src.integrity === 'boolean' ? src.integrity : null,
    };
  }

  /** @param {any} src @returns {{blocked: number|null}|null} */
  function _configurationFacts(src) {
    if (src === undefined) return null;
    if (src === null) return { blocked: null };
    return { blocked: _countOrNull(src.blocked) };
  }

  /** Erro de sincronização só conta quando é mais novo que o último sucesso:
   * a sincronização seguinte que funciona apaga o alerta sozinha.
   * @param {any} src */
  function _syncFacts(src) {
    if (src === undefined) return null;
    if (src === null) return { failed: true, pluggy: null, budget: null };
    const newer = (/** @type {any} */ error, /** @type {any} */ errorAt, /** @type {any} */ successAt) => {
      if (typeof error !== 'string' || !error || !errorAt) return null;
      const failedAt = new Date(errorAt);
      if (Number.isNaN(failedAt.getTime())) return null;
      const success = successAt ? new Date(successAt) : null;
      if (success && !Number.isNaN(success.getTime()) && failedAt.getTime() < success.getTime()) return null;
      return String(errorAt);
    };
    return {
      failed: false,
      pluggy: newer(src.pluggyLastError, src.pluggyLastErrorAt, src.lastPluggyImport),
      budget: newer(src.budgetDownloadLastError, src.budgetDownloadLastErrorAt, src.lastBudgetDownload),
    };
  }

  /** @param {any} items @returns {number} */
  const _sumAmounts = items => (items ?? []).reduce((sum, item) =>
    sum + (Number.isFinite(item?.amount) ? Math.abs(item.amount) : 0), 0);

  /**
   * Resumo do bloco Ajustar do Plano, sempre do mês corrente. A decisão de
   * atenção é a de `PlanoModel.attentionView`, a mesma que a página desenha:
   * o sino só conta e nomeia, sem recriar a regra.
   * @param {any} src
   */
  function _planFacts(src) {
    if (src === undefined) return null;
    if (src === null) return { failed: true };
    const attention = PlanoModel.attentionView(src);
    if (src?.budgetSemantics?.mode === 'envelope') {
      return {
        failed: false,
        exceeded: { count: attention.overspent.length, amount: _sumAmounts(attention.overspent) },
        unplanned: { count: 0, amount: 0 },
        overallocated: { count: attention.overallocated.length, amount: _sumAmounts(attention.overallocated) },
        drawdown: { count: attention.drawdown.length, amount: _sumAmounts(attention.drawdown) },
        configuration: attention.hasConfiguration,
      };
    }
    const unplanned = src?.unplanned ?? {};
    const over = src?.overBudget ?? {};
    // Categoria sem orçamento é uma linha por categoria; transação sem categoria
    // é uma linha por transação. Somar as duas dava "3 lançamentos" para 10
    // compras numa categoria sem orçamento. O sino já lista as sem categoria em
    // Pendências, então aqui só entram as categorias.
    const zeroBudget = Array.isArray(unplanned.zeroBudget) ? unplanned.zeroBudget : [];
    const zeroBudgetAmount = zeroBudget.reduce((sum, item) =>
      sum + (Number.isFinite(item?.spent) ? Math.abs(item.spent) : 0), 0);
    return {
      failed: false,
      exceeded: {
        count: attention.hasExceeded ? (over.categories ?? []).length : 0,
        amount: Number.isFinite(over.total) ? over.total : 0,
      },
      unplanned: {
        count: zeroBudget.length,
        amount: zeroBudgetAmount,
      },
      overallocated: { count: 0, amount: 0 },
      drawdown: { count: 0, amount: 0 },
      configuration: attention.hasConfiguration && !attention.configurationMinor,
    };
  }

  /** @param {string|null} iso @returns {string} */
  function _syncWhen(iso) {
    if (!iso) return '';
    return t('alerts.syncWhen', { date: Fmt.fmtDayMonth(iso), time: Fmt.fmtCollected(iso) });
  }

  /** Agendamentos atrasados em relação a HOJE: quantidade e soma assinada
   * (centavos). `null` na entrada = a leitura falhou (vira "não conferido");
   * ausente = a fonte não foi pedida.
   * @param {Array<{amount: number}>|null|undefined} rows
   * @returns {{count: number, amount: number, failed: boolean}|null} */
  function _overdueFacts(rows) {
    if (rows === undefined) return null;
    if (rows === null) return { count: 0, amount: 0, failed: true };
    let amount = 0;
    for (const row of rows) amount += Number.isFinite(row.amount) ? row.amount : 0;
    return { count: rows.length, amount, failed: false };
  }

  /**
   * Tudo que o sino precisa, em fatos: o que `/api/alertas` devolve. Roda no
   * servidor (a decisão) e nos testes; o texto sai em `alertasView`.
   * @param {{creditEnd?: any, profiles?: any, revolving?: any, accounts?: any, creditShortTerm?: any, creditSignals?: any,
   *   pendencias?: any, uncategorized?: {count: number, total: number}|null, month?: string|null,
   *   automation?: any, configuration?: any, sync?: any, plan?: any,
   *   overdue?: Array<{amount: number}>|null}} src
   */
  function alertasFacts(src) {
    const end = src?.creditEnd;
    return {
      overdue: _overdueFacts(src?.overdue),
      creditEnd: end && (end.exhausted || end.date)
        ? { date: end.date ?? null, exhausted: !!end.exhausted, disponivel: end.disponivel } : null,
      credit: creditAttentionFacts({ profiles: src?.profiles, revolving: src?.revolving, accounts: src?.accounts,
        creditShortTerm: src?.creditShortTerm, creditSignals: src?.creditSignals }),
      pendencias: src?.pendencias ?? null,
      uncategorized: src?.uncategorized ?? null,
      month: src?.month ?? null,
      automation: _automationFacts(src?.automation),
      configuration: _configurationFacts(src?.configuration),
      sync: _syncFacts(src?.sync),
      plan: _planFacts(src?.plan),
      creditoCurtoPrazo: creditoCurtoPrazoView(src?.creditShortTerm),
    };
  }

  /**
   * O painel do sino: linhas agrupáveis por tom (críticos antes, ordem de
   * origem dentro de cada grupo), contagens e o badge. Sempre o retrato de HOJE.
   * @param {ReturnType<typeof alertasFacts>|null|undefined} facts
   * @param {{consentLabels?: Record<string, string>}} [opts]
   */
  function alertasView(facts, opts) {
    /** @type {Array<{id: string, kind: string, tone: 'bad'|'warn', text: string,
     *   detail?: string, amount?: number, amountCls?: string, href: string,
   *   tooltip: string, action?: string}>} */
    const rows = [];
    /** @type {string[]} */
    const failedSources = [];
    const month = facts?.month || Fmt.todayMonth();
    const planHref = '/plano?month=' + month;
    const planAction = t('alerts.viewPlan');

    const configuration = facts?.configuration;
    if (configuration) {
      if (configuration.blocked === null) failedSources.push(t('alerts.source.configuration'));
      else if (configuration.blocked > 0) rows.push({ id: 'configuracao:pausada', kind: 'configuration', tone: 'bad',
        href: '/configuracao', text: t('alerts.configurationBlocked', { count: configuration.blocked }),
        tooltip: t('alerts.configurationBlockedTip'),
        action: t('alerts.openConfiguration') });
    }

    const sync = facts?.sync;
    if (sync) {
      if (sync.failed) failedSources.push(t('alerts.source.sync'));
      else {
        if (sync.pluggy) rows.push({ id: 'sync:pluggy', kind: 'sync', tone: 'bad', href: '/sobre',
          text: t('alerts.syncStatement'), detail: _syncWhen(sync.pluggy),
          tooltip: t('alerts.syncStatementTip') });
        if (sync.budget) rows.push({ id: 'sync:budget', kind: 'sync', tone: 'bad', href: '/sobre',
          text: t('alerts.syncBudget'), detail: _syncWhen(sync.budget),
          tooltip: t('alerts.syncBudgetTip') });
      }
    }

    const automation = facts?.automation;
    if (automation) {
      if (automation.integrity === null) failedSources.push(t('alerts.source.integrity'));
      else if (automation.integrity) rows.push({ id: 'automacao:integridade', kind: 'automation', tone: 'bad',
        href: '/automacao#ir-tab-integrity', text: t('alerts.automationIntegrity'),
        tooltip: t('alerts.automationIntegrityTip'), action: t('alerts.openAutomation') });
      if (automation.newProposals === null || automation.conflicts === null) {
        failedSources.push(t('alerts.source.automation'));
      } else {
        if (automation.conflicts > 0) rows.push({ id: 'automacao:conflitos', kind: 'automation', tone: 'bad',
          href: '/automacao#ir-tab-conflicts', text: t('alerts.automationConflicts', { count: automation.conflicts }),
          tooltip: t('alerts.automationConflictsTip'), action: t('alerts.openAutomation') });
        if (automation.newProposals > 0) rows.push({ id: 'automacao:propostas', kind: 'automation', tone: 'warn',
          href: '/automacao#ir-tab-proposals', text: t('alerts.automationNew', { count: automation.newProposals }),
          tooltip: t('alerts.automationNewTip'), action: t('alerts.openAutomation') });
      }
    }

    const plan = facts?.plan;
    if (plan) {
      if (plan.failed) failedSources.push(t('alerts.source.plan'));
      else {
        if (plan.exceeded.count > 0) rows.push({ id: 'plano:excedido', kind: 'plan', tone: 'bad', href: planHref,
          text: t('alerts.planExceeded', { count: plan.exceeded.count }),
          detail: plan.exceeded.amount > 0 ? t('alerts.amountDetail', { value: Fmt.fmtBRL(plan.exceeded.amount) }) : '',
          tooltip: t('alerts.planExceededTip'), action: planAction });
        if (plan.overallocated.count > 0) rows.push({ id: 'plano:sobrealocado', kind: 'plan', tone: 'bad', href: planHref,
          text: t('alerts.planOverallocated', { count: plan.overallocated.count }),
          detail: plan.overallocated.amount > 0 ? t('alerts.amountDetail', { value: Fmt.fmtBRL(plan.overallocated.amount) }) : '',
          tooltip: t('alerts.planOverallocatedTip'), action: planAction });
        if (plan.unplanned.count > 0) rows.push({ id: 'plano:nao-planejado', kind: 'plan', tone: 'warn', href: planHref,
          text: t('alerts.planZeroBudget', { count: plan.unplanned.count }),
          detail: plan.unplanned.amount > 0 ? t('alerts.amountDetail', { value: Fmt.fmtBRL(plan.unplanned.amount) }) : '',
          tooltip: t('alerts.planZeroBudgetTip'), action: planAction });
        if (plan.drawdown.count > 0) rows.push({ id: 'plano:saque', kind: 'plan', tone: 'warn', href: planHref,
          text: t('alerts.planDrawdown', { count: plan.drawdown.count }),
          detail: plan.drawdown.amount > 0 ? t('alerts.amountDetail', { value: Fmt.fmtBRL(plan.drawdown.amount) }) : '',
          tooltip: t('alerts.planDrawdownTip'), action: planAction });
        if (plan.configuration) rows.push({ id: 'plano:configuracao', kind: 'plan', tone: 'warn', href: planHref,
          text: t('alerts.planConfiguration'), tooltip: t('alerts.planConfigurationTip'), action: planAction });
      }
    }

    const overdue = facts?.overdue;
    if (overdue?.failed) failedSources.push(t('alerts.source.schedules'));
    else if (overdue && overdue.count > 0) {
      rows.push({ id: 'agenda:atrasados', kind: 'schedule', tone: 'bad',
        href: '/?mes=' + month + '#dash-upcoming',
        text: t('alerts.overdueSchedules', { count: overdue.count }),
        amount: overdue.amount, amountCls: Fmt.signedValue('flow', overdue.amount).cls,
        tooltip: t('alerts.overdueSchedulesTip'), action: t('alerts.viewSchedules') });
    }

    const ending = creditEndView(facts?.creditEnd);
    if (ending) rows.push({ id: 'credito:fim', kind: 'credit-end', tone: 'warn', href: '/forecast?conta=bancos#fc-projecao',
      text: ending.text, tooltip: ending.tooltip, action: t('alerts.viewProjection') });
    const credit = creditAttentionFromFacts(facts?.credit);
    if (credit) rows.push({ id: 'credito:atencao', kind: 'credit', tone: credit.tone, href: '/contas',
      text: credit.text, tooltip: credit.tooltip, action: t('alerts.viewAccounts') });
    const pending = pendenciasView(facts?.pendencias, {
      uncategorized: facts?.uncategorized, consentLabels: opts?.consentLabels, month: facts?.month,
    });
    for (const r of pending?.rows ?? []) rows.push({ kind: 'pending', ...r, tone: r.tone === 'bad' ? 'bad' : 'warn' });
    const items = [...rows.filter(r => r.tone === 'bad'), ...rows.filter(r => r.tone !== 'bad')];
    const critical = rows.filter(r => r.tone === 'bad').length;
    const total = rows.length;
    const uncheckedSources = [...failedSources, ...(pending?.uncheckedSources ?? [])];
    return {
      items, total, critical, warnings: total - critical,
      unchecked: uncheckedSources.length ? t('pending.unchecked', { sources: uncheckedSources.join(', ') }) : null,
      badge: total ? { label: total > 99 ? '99+' : String(total), tone: critical ? 'bad' : 'warn' } : null,
    };
  }

  /** O número do ícone do app (Badging API): só as linhas CRÍTICAS do sino. Uma
   * regra para o app aberto e para o push com o app fechado.
   * @param {ReturnType<typeof alertasFacts>|null|undefined} facts @returns {number} */
  function alertBadgeCount(facts) {
    return alertasView(facts).critical;
  }

  /** YYYY-MM-DD + `days`, em aritmética de calendário UTC: a data de entrada
   * já é local, e somar em UTC não desloca o dia por fuso.
   * @param {string} iso @param {number} days @returns {string} */
  function _addDays(iso, days) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  /** Último dia do mês de `iso` (YYYY-MM-DD), em calendário UTC como `_addDays`.
   * @param {string} iso @returns {string} */
  function _monthEnd(iso) {
    const d = new Date(iso.slice(0, 7) + '-01T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + 1, 0);
    return d.toISOString().slice(0, 10);
  }

  /** Último dia do mês corrente (a partir de hoje, YYYY-MM-DD local), inclusive.
   * É o teto de "Próximos" na Agenda do Dashboard: a semana que vira o mês não
   * leva ocorrências do mês seguinte para a lista, o expansor nem os totais.
   * @param {string} todayIso @returns {string} */
  function agendaMonthEnd(todayIso) {
    return _monthEnd(todayIso);
  }

  /**
   * Corta a agenda "a vencer" no horizonte de `days` dias a partir de hoje,
   * inclusive. Recorta a LISTA, nunca um total de caixa: o que fica além do
   * horizonte continua na página, atrás de um expansor que carrega a contagem
   * e o saldo líquido desses lançamentos (PLAN.md D3/D4).
   *
   * A lista do mês em andamento termina no fim do mês. Quando o horizonte chega
   * lá, o corte passa a ser o fim do mês e o rótulo diz isso. Lista que já
   * passa do fim do mês (não deveria acontecer: o chamador filtra) mantém os
   * `days` dias.
   * @param {Array<{date: string, amount: number}>} upcoming
   * @param {string} todayIso YYYY-MM-DD local
   * @param {number} days
   * @returns {{near: any[], rest: any[], until: string, nearLabel: string,
   *   restUntil: string|null, restTotal: number}}
   */
  function agendaHorizon(upcoming, todayIso, days) {
    const monthEnd = _monthEnd(todayIso);
    const toMonthEnd = _addDays(todayIso, days) >= monthEnd
      && (upcoming || []).every(item => item.date <= monthEnd);
    const until = toMonthEnd ? monthEnd : _addDays(todayIso, days);
    const nearLabel = toMonthEnd ? t('agenda.throughMonthEnd') : t('agenda.nextDays', { count: days });
    const near = [];
    const rest = [];
    let restTotal = 0;
    let restUntil = null;
    for (const item of upcoming || []) {
      if (item.date <= until) { near.push(item); continue; }
      rest.push(item);
      restTotal += item.amount;
      if (restUntil === null || item.date > restUntil) restUntil = item.date;
    }
    return { near, rest, until, nearLabel, restUntil, restTotal };
  }

  /**
   * Ordem da seção "Hoje" da Agenda: o que já foi pago vem primeiro, e dentro
   * de cada bloco (pagos, pendentes) o crédito vem antes do débito. Ordenação
   * estável, sem mutar a lista recebida.
   * @template {{amount?: number, status?: string}} T
   * @param {T[]|null|undefined} today
   * @returns {T[]}
   */
  function agendaTodayOrder(today) {
    const rank = row => (row?.status === 'paid' ? 0 : 2) + ((row?.amount ?? 0) >= 0 ? 0 : 1);
    return [...(today || [])].sort((a, b) => rank(a) - rank(b));
  }

  /**
   * Soma o que ainda está agendado no card: atrasados, hoje (só os pendentes) e
   * o resto do mês, incluindo o que fica atrás do expansor. Item pago de hoje já
   * aconteceu — não é mais agendado. Valores em centavos, sinal preservado:
   * `inflow` soma os créditos, `outflow` os débitos (negativo), e os dois fecham
   * em `net`. `until` é a data do último lançamento somado — o horizonte que o
   * card lista de fato (domingo da semana, no máximo o fim do mês corrente).
   * @param {Array<{amount?: number, date?: string}>} [overdue]
   * @param {Array<{amount?: number, date?: string, status?: string}>} [today]
   * @param {Array<{amount?: number, date?: string}>} [upcoming]
   * @returns {{net: number, count: number, inflow: number, outflow: number, until: string|null}}
   */
  function agendaTotals(overdue, today, upcoming) {
    return _sumSchedules([
      { rows: overdue },
      { rows: today, skipPaid: true },
      { rows: upcoming },
    ]);
  }

  /**
   * Soma assinada de listas da Agenda, em centavos. `skipPaid` tira o que já foi
   * pago (só faz sentido em "Hoje"); valor que não é número finito fica fora.
   * @param {Array<{rows?: Array<{amount?: number, date?: string, status?: string}>,
   *   skipPaid?: boolean}>} lists
   * @returns {{net: number, count: number, inflow: number, outflow: number, until: string|null}}
   */
  function _sumSchedules(lists) {
    let inflow = 0;
    let outflow = 0;
    let count = 0;
    /** @type {string|null} */
    let until = null;
    for (const list of lists) {
      for (const row of list.rows || []) {
        if (list.skipPaid && row?.status === 'paid') continue;
        if (typeof row?.amount !== 'number' || !Number.isFinite(row.amount)) continue;
        if (row.amount > 0) inflow += row.amount;
        else outflow += row.amount;
        count += 1;
        if (row.date && (until === null || row.date > until)) until = row.date;
      }
    }
    return { net: inflow + outflow, count, inflow, outflow, until };
  }

  /**
   * Saldo do que a Agenda pede ANTES de o salário cair: atrasados, hoje ainda
   * não pago e os próximos com vencimento antes do dia do salário. O que vence
   * no próprio dia fica fora (o salário cobre), e o salário também, pelo `id`.
   * Sem salário pendente no mês (`salary` null: já caiu, ou não há agendamento
   * na categoria de salário) não há linha. Salário atrasado vem datado de hoje,
   * então sobram só os atrasados.
   *
   * O corte do salário atravessa o expansor quando o salário vence depois do
   * horizonte da lista (`agendaHorizon(...).until`): `shown` é o que a lista
   * mostra aberta e `hidden` o que está em "mostrar os outros", com `until` = a
   * data do último somado. `shown.net + hidden.net === net` por construção — a
   * tela imprime as duas partes para a linha não parecer parcela do total.
   * @param {Array<{id?: string, amount?: number, date?: string}>} overdue
   * @param {Array<{id?: string, amount?: number, date?: string, status?: string}>} today
   * @param {Array<{id?: string, amount?: number, date?: string}>} upcoming
   * @param {{id: string, date: string, payday?: string}|null|undefined} salary `payday` é o dia
   *   efetivo do crédito (dia útil), o mesmo corte da folga; sem ele, a data da agenda
   * @param {{todayIso: string, horizonUntil: string}} at hoje (YYYY-MM-DD local) e o
   *   último dia que a lista mostra sem abrir o expansor
   * @returns {{net: number, count: number, inflow: number, outflow: number, date: string,
   *   shown: {net: number, count: number},
   *   hidden: {net: number, count: number, until: string|null}}|null}
   */
  function agendaUntilSalary(overdue, today, upcoming, salary, at) {
    if (!salary?.date) return null;
    /** @param {{id?: string}} row */
    const notSalary = row => row?.id !== salary.id;
    const cutoff = salary.payday || salary.date;
    const before = (upcoming || []).filter(row => notSalary(row) && !!row?.date && row.date < cutoff);
    const shown = _sumSchedules([
      { rows: (overdue || []).filter(notSalary) },
      { rows: at.todayIso < cutoff ? (today || []).filter(notSalary) : [], skipPaid: true },
      { rows: before.filter(row => /** @type {string} */ (row.date) <= at.horizonUntil) },
    ]);
    const hidden = _sumSchedules([
      { rows: before.filter(row => /** @type {string} */ (row.date) > at.horizonUntil) },
    ]);
    return {
      net: shown.net + hidden.net,
      count: shown.count + hidden.count,
      inflow: shown.inflow + hidden.inflow,
      outflow: shown.outflow + hidden.outflow,
      date: salary.date,
      shown: { net: shown.net, count: shown.count },
      hidden: { net: hidden.net, count: hidden.count, until: hidden.until },
    };
  }

  /** Rótulo de grupo do fluxo do dinheiro: as mesmas palavras do Destino. */
  function _moneyGroupLabel(row) {
    if (row.groupKind === 'other') return context.t('mes:destination.other');
    if (row.uncategorized || row.groupKind === 'uncategorized') return context.t('mes:destination.uncategorized');
    return row.group || context.t('mes:destination.other');
  }

  /** Linhas do banco mais o abatimento, por grupo, da despesa que a folha já conta: rosca e
   * fluxo somam as mesmas linhas. Grupo que o fluxo juntou em "Outros" abate de lá.
   * @param {{groupId?: string|null, group?: string|null, groupKind?: string, value: number}[]} spending
   * @param {{groupId: string, amount: number}[]|undefined} offsets */
  function payrollNetSpending(spending, offsets) {
    return spending.concat((offsets ?? []).map(({ groupId, amount }) => {
      const row = spending.find(item => item.groupId === groupId);
      return row ? { ...row, value: -amount } : { group: null, groupKind: 'other', value: -amount };
    }));
  }

  /**
   * Fontes de receita por categoria, a partir de `expenseFlow.income`
   * (`[{source, account, value, salary?}]`, uma linha por categoria|conta).
   * Soma as contas da mesma categoria e ordena por valor; as 4 maiores ficam
   * com fatia própria e o resto entra em "Outras receitas" — que também absorve
   * uma categoria real com esse nome, como o "Outros" dos destinos. A categoria
   * de salário (`salary: true`, vinda da configuração "O que é salário?") tem
   * fatia garantida, mesmo fora das 4 maiores, para o salário aparecer BRUTO.
   *
   * FECHAMENTO: a receita do mês (`monthResult.income`) pode ser maior que a
   * soma das categorias porque o ajuste da folha (bruto − líquido) é somado a
   * ela e não tem linha em `flow.income`. Com salário identificável, a diferença
   * soma ao nó do salário (o valor passa a ser o bruto, como no holerite). Sem
   * salário no mês, vira uma fonte própria com rótulo de RECEITA ("Salário
   * (descontos da folha)"), nunca "Descontos da folha" — desconto não é fonte.
   * Diferença negativa (categoria de receita com estorno maior que a entrada)
   * abate primeiro "Outras receitas" e depois as menores fontes: valor
   * negativo/zero nunca vira fonte. Sem nenhuma categoria positiva, o total
   * recebe o rótulo antigo "Receitas do mês" e o desenho cai nas duas colunas.
   * @param {any} flow `expenseFlow` de /api/mes
   * @param {number} income receita do mês (`monthResult.income`)
   * @returns {Array<{key: string, label: string, value: number, kind: string}>}
   */
  function _moneyIncomeSources(flow, income) {
    const otherLabel = context.t('mes:moneyflow.otherIncome');
    /** @type {Map<string, {key: string, label: string, value: number, kind: string, salary: boolean}>} */
    const bySource = new Map();
    for (const row of flow.income || []) {
      if (!Number.isFinite(row?.value)) continue;
      const label = row.source || row.group || context.t('mes:destination.uncategorized');
      const key = 'income:' + label;
      const entry = bySource.get(key) || { key, label, value: 0, kind: 'income', salary: false };
      entry.value += row.value;
      if (row.salary) entry.salary = true;
      bySource.set(key, entry);
    }
    const ranked = [...bySource.values()].filter(row => row.value > 0).sort((a, b) => b.value - a.value);
    if (!ranked.length) {
      return [{ key: 'income', label: context.t('mes:moneyflow.income'), value: income, kind: 'income' }];
    }
    const explicitOther = ranked.filter(row => row.label === otherLabel);
    const normal = ranked.filter(row => row.label !== otherLabel);
    const salary = normal.find(row => row.salary) || null;
    // O salário identificável ocupa uma das fatias próprias; as outras seguem a
    // ordem de valor, de modo que a contagem de fatias não muda.
    /** @type {Array<{key: string, label: string, value: number, kind: string, salary?: boolean}>} */
    const sources = salary
      ? [salary, ...normal.filter(row => row !== salary).slice(0, 3)]
      : normal.slice(0, 4);
    const rest = normal.filter(row => !sources.includes(row)).concat(explicitOther);
    if (rest.length) {
      sources.push({ key: 'income:other', label: otherLabel, kind: 'income',
        value: rest.reduce((sum, row) => sum + row.value, 0) });
    }
    const missing = income - sources.reduce((sum, row) => sum + row.value, 0);
    if (missing > 0 && salary) {
      salary.value += missing;
    } else if (missing > 0) {
      sources.push({ key: 'income:payroll', label: context.t('mes:moneyflow.salaryWithDeductions'),
        value: missing, kind: 'payroll' });
    } else if (missing < 0) {
      _trimIncomeSources(sources, -missing);
    }
    return sources;
  }

  /**
   * Estorno de receita (categoria com saldo negativo) já reduziu a receita do
   * mês; para o Sankey não abrir, abate primeiro "Outras receitas" e depois as
   * menores fontes, descartando as que zerarem.
   * @param {Array<{key: string, label: string, value: number, kind: string}>} sources
   * @param {number} excess
   */
  function _trimIncomeSources(sources, excess) {
    const other = sources.find(row => row.key === 'income:other');
    if (other) {
      const taken = Math.min(other.value, excess);
      other.value -= taken;
      excess -= taken;
    }
    for (const row of [...sources].sort((a, b) => a.value - b.value)) {
      if (!(excess > 0)) break;
      if (row.key === 'income:other') continue;
      const taken = Math.min(row.value, excess);
      row.value -= taken;
      excess -= taken;
    }
    for (let i = sources.length - 1; i >= 0; i--) {
      if (!(sources[i].value > 0)) sources.splice(i, 1);
    }
  }

  /**
   * Modelo do Sankey "Fluxo do dinheiro": receita do mês → grupos de despesa,
   * aportes (Investimento e Reserva) e o saldo não gasto. Os grupos vêm da
   * MESMA base do card "Despesas por grupo" (linhas líquidas de reembolso,
   * transferências fora), agregados por identidade — duas linhas do mesmo grupo
   * não viram dois fluxos. "Outros" agrega do 6º grupo em diante e também
   * absorve um grupo que já se chame "Outros", para não haver duas fatias com o
   * mesmo nome.
   *
   * As FONTES de receita vêm de `flow.income` agregado por categoria (ver
   * `_moneyIncomeSources`): até 4 fatias + "Outras receitas", com o salário
   * identificável sempre visível (bruto). Estornos, resgates e o déficit
   * continuam como fontes próprias.
   *
   * Os aportes entram UMA vez, pela alocação do mês (`parcels`); sem alocação,
   * `monthResult.aportes` vira um único fluxo "Aportes e reserva".
   *
   * Conserva dinheiro: FONTES (categorias de receita, ajuste da folha, estornos
   * de grupos com saldo negativo, resgate líquido que excede os aportes, déficit
   * "saiu do saldo") = DESTINOS (grupos de saldo positivo, aportes líquidos,
   * principal do consignado, consignado sem composição, caixa não gasto). O caixa é o de
   * `_monthResultSummary`, não uma subtração solta.
   *
   * @param {any} flow `expenseFlow` de /api/mes
   * @param {{monthResult?: any, allocation?: any}} [opts]
   * @returns {{income: number, inflow: number, deficit: number, unspent: number, cash: number,
   *   refunds: number, withdrawal: number,
   *   incomeSources: Array<{key: string, label: string, value: number, kind: string}>,
   *   sources: Array<{key: string, label: string, value: number, kind: string}>,
   *   groups: Array<{key: string, label: string, value: number}>,
   *   contributions: Array<{key: string, label: string, value: number, note?: string}>}|null}
   */
  function moneyFlowView(flow, opts = {}) {
    if (!flow) return null;
    const monthResult = opts.monthResult || null;
    const income = Number.isFinite(monthResult?.income) ? monthResult.income
      : Number.isFinite(flow.totals?.income) ? flow.totals.income : 0;
    if (!(income > 0)) return null;

    const otherLabel = context.t('mes:destination.other');
    /** @type {Map<string, {key: string, label: string, value: number}>} */
    const byGroup = new Map();
    for (const row of payrollNetSpending(flow.spending || [], monthResult?.expenseOffsets)) {
      if (row?.groupKind === 'transfer') continue;
      if (!Number.isFinite(row?.value)) continue;
      const label = _moneyGroupLabel(row);
      const key = JSON.stringify([row.groupKind || 'name', row.group ?? null]);
      const entry = byGroup.get(key) || { key, label, value: 0 };
      entry.value += row.value;
      byGroup.set(key, entry);
    }
    // Estorno em outra conta abate o grupo: só depois de somar com sinal se sabe
    // o saldo do grupo. Saldo líquido positivo é destino; negativo não se
    // desenha como destino, mas o dinheiro que devolveu entra como FONTE.
    let refunds = 0;
    let netRows = 0;
    for (const [key, entry] of byGroup) {
      netRows += entry.value;
      if (!(entry.value > 0)) {
        if (entry.value < 0) refunds -= entry.value;
        byGroup.delete(key);
      }
    }
    // A folha completa a base do resultado no Destino; o mesmo ajuste entra no
    // fluxo, com o mesmo nome, em vez de sumir da receita.
    const payrollDelta = Number.isFinite(monthResult?.expense) ? Math.max(0, monthResult.expense - netRows) : 0;
    if (payrollDelta > 0) {
      byGroup.set('["payroll"]', { key: '["payroll"]', label: monthResult?.payroll ? context.t('mes:destination.payrollDeductions') : otherLabel,
        value: payrollDelta });
    }

    const all = [...byGroup.values()].sort((a, b) => b.value - a.value);
    const explicitOther = all.filter(row => row.label === otherLabel);
    const normal = all.filter(row => row.label !== otherLabel);
    const groups = normal.slice(0, 5);
    const rest = normal.slice(5).concat(explicitOther);
    if (rest.length) {
      groups.push({
        key: 'other', label: otherLabel,
        value: rest.reduce((sum, row) => sum + row.value, 0),
      });
    }

    // Aportes LÍQUIDOS, como em `_monthResultSummary`: a alocação reparte
    // investimento e reserva; se ela não fechar com o líquido do resultado (ou
    // faltar), um único fluxo "Aportes e reserva" carrega o líquido.
    const parcels = opts.allocation?.parcels;
    const investment = parcels && Number.isFinite(parcels.investment) ? parcels.investment : 0;
    const savings = parcels && Number.isFinite(parcels.savings) ? parcels.savings : 0;
    const resultNet = Number.isFinite(monthResult?.aportes) ? monthResult.aportes : null;
    const split = parcels && (resultNet === null || resultNet === investment + savings);
    const net = split ? investment + savings : (resultNet ?? 0);
    /** @type {Array<{key: string, label: string, value: number, note?: string}>} */
    const contributions = [];
    if (split) {
      if (investment > 0) contributions.push({ key: 'investment', label: context.t('mes:moneyflow.investment'), value: investment });
      if (savings > 0) contributions.push({ key: 'savings', label: context.t('mes:moneyflow.savings'), value: savings });
    }
    // Resgate abate primeiro os aportes positivos; o que sobrar é fonte.
    let withdrawal = split ? (investment < 0 ? -investment : 0) + (savings < 0 ? -savings : 0) : Math.max(0, -net);
    if (!split && net > 0) contributions.push({ key: 'aportes', label: context.t('mes:moneyflow.contributions'), value: net });
    for (const row of [...contributions].sort((a, b) => b.value - a.value)) {
      const taken = Math.min(row.value, withdrawal);
      row.value -= taken;
      withdrawal -= taken;
    }
    const kept = contributions.filter(row => row.value > 0);
    // O principal do consignado sai do caixa como amortização, fora da despesa.
    const principal = Number.isFinite(monthResult?.consignadoPrincipal) ? monthResult.consignadoPrincipal : 0;
    if (principal > 0) kept.push({ key: 'consignado', label: context.t('mes:moneyflow.consignado'), value: principal });
    // Sem extrato nem correção, a prestação não é amortização: destino próprio, explicado.
    const unknownLoan = Number.isFinite(monthResult?.consignadoSemComposicao) ? monthResult.consignadoSemComposicao : 0;
    if (unknownLoan > 0) {
      kept.push({ key: 'consignadoUnknown', label: context.t('mes:moneyflow.consignadoUnknown'), value: unknownLoan,
        note: context.t('mes:moneyflow.consignadoUnknownNote') });
    }

    // Caixa: a MESMA conta de `_monthResultSummary` (receita − despesa líquida −
    // aportes líquidos − principal). Positivo é destino "não gasto"; negativo é
    // fonte "saiu do saldo". Fontes e destinos fecham por construção.
    const expense = netRows + payrollDelta;
    const cash = income - expense - net - Math.max(0, principal) - Math.max(0, unknownLoan);
    const unspent = Math.max(0, cash);
    const deficit = Math.max(0, -cash);
    const incomeSources = _moneyIncomeSources(flow, income);
    /** @type {Array<{key: string, label: string, value: number, kind: string}>} */
    const sources = [...incomeSources];
    if (refunds > 0) sources.push({ key: 'refunds', label: context.t('mes:moneyflow.refunds'), value: refunds, kind: 'refunds' });
    if (withdrawal > 0) sources.push({ key: 'withdrawals', label: context.t('mes:moneyflow.withdrawals'), value: withdrawal, kind: 'withdrawals' });
    if (deficit > 0) sources.push({ key: 'deficit', label: context.t('mes:moneyflow.deficitSource'), value: deficit, kind: 'deficit' });
    return {
      income,
      inflow: sources.reduce((sum, row) => sum + row.value, 0),
      deficit,
      unspent,
      cash,
      refunds,
      withdrawal,
      incomeSources,
      sources,
      groups,
      contributions: kept,
    };
  }

  /**
   * Resumo do Crédito de curto prazo para o Dashboard: só o modelo, sem card.
   * Avalia as faixas já calculadas (fonte única) e os sinais do mês; devolve
   * requerAtencao e a frase curta do motivo mais grave.
   * @param {any} block
   */
  function creditoCurtoPrazoView(block) {
    if (!block || typeof block !== 'object') return null;
    const reasons = [];
    const add = (tier, text) => {
      if (CreditTiers.tierNeedsAttention(tier)) reasons.push({ tier, text });
    };
    const odTotal = block.chequeEspecial?.total;
    if (odTotal) {
      const tier = odTotal.faixa || 'unknown';
      if (CreditTiers.tierNeedsAttention(tier)) {
        const days = odTotal.diasNegativo?.valor;
        const peak = odTotal.picoUso?.valor;
        add(tier, context.t('dashboard:creditShortTerm.overdraft', {
          days: days == null ? '—' : days,
          peak: peak == null ? '—' : Fmt.fmtPercent(peak),
        }));
      }
    }
    for (const card of block.cartao?.cartoes || []) {
      add(card.faixaUso, context.t('dashboard:creditShortTerm.card', {
        name: card.nome || '—',
        value: card.usoNoFechamento?.valor == null ? '—' : Fmt.fmtPercent(card.usoNoFechamento.valor),
      }));
      add(card.faixaFatura, context.t('dashboard:creditShortTerm.billIncome', {
        name: card.nome || '—',
        value: card.faturaSobreReceita?.valor == null ? '—' : Fmt.fmtPercent(card.faturaSobreReceita.valor),
      }));
    }
    const totalCard = block.cartao?.total;
    if (totalCard) {
      const tierUso = totalCard.faixaUso || 'unknown';
      if (CreditTiers.tierNeedsAttention(tierUso)) {
        add(tierUso, context.t('dashboard:creditShortTerm.cardTotal', {
          value: totalCard.usoNoFechamento?.valor == null ? '—' : Fmt.fmtPercent(totalCard.usoNoFechamento.valor),
        }));
      }
      const tierFatura = totalCard.faixaFatura || 'unknown';
      if (CreditTiers.tierNeedsAttention(tierFatura)) {
        add(tierFatura, context.t('dashboard:creditShortTerm.billIncomeTotal', {
          value: totalCard.faturaSobreReceita?.valor == null ? '—' : Fmt.fmtPercent(totalCard.faturaSobreReceita.valor),
        }));
      }
    }
    if (block.pagamentoFaturaChequeEspecial?.ocorreu === true) {
      add('atencao', context.t('dashboard:creditShortTerm.billPaidOverdraft'));
    }
    if (block.sinais?.parcelamentoFatura?.ocorreu === true) {
      add('atencao', context.t('dashboard:creditShortTerm.billInstallment'));
    }
    const combo = block.usoCombinado;
    if (combo) {
      add(combo.faixa, context.t('dashboard:creditShortTerm.combined', {
        value: combo.pico?.valor == null ? '—' : Fmt.fmtPercent(combo.pico.valor),
      }));
    }
    const rank = { estouro: 4, critico: 3, atencao: 2 };
    reasons.sort((a, b) => (rank[b.tier] || 0) - (rank[a.tier] || 0));
    return {
      requerAtencao: reasons.length > 0,
      motivo: reasons.length ? reasons[0].text : null,
      faixa: reasons.length ? reasons[0].tier : null,
      mes: block.mes || null,
      parcial: block.parcial === true,
    };
  }

  function responseError(data) {
    if (data?.code === 'dataFailed') return t('http.dataFailed');
    return data?.error ? t('http.technical', { detail: data.error }) : t('http.unknown');
  }

  /** Últimas transações do mês em andamento: todas as de hoje e, se forem menos
   * de `minimum`, as de dias anteriores do mês exibido (da mais recente para a
   * mais antiga) até totalizar `minimum`. Datas futuras ficam fora; a ordem
   * original se mantém dentro do mesmo dia.
   * @param {any[]} transactions @param {string} month @param {string} today
   * @param {number} [minimum] */
  function recentTransactions(transactions, month, today, minimum = 5) {
    const eligible = (transactions || [])
      .filter(row => typeof row.date === 'string' && row.date.startsWith(month) && row.date <= today)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const todayCount = eligible.filter(row => row.date === today).length;
    return eligible.slice(0, Math.max(todayCount, minimum));
  }

  return {
    createForLocale: locale => factory(locale.fmt, locale, TooltipBlocks, PlanoModel, CreditTiers), responseError,
    pendenciasView, folgaView, folgaMonthPart, cashJudgment, reserveLiquidityText, reserveView, reserveCoverage,
    creditAttentionView, creditAttentionFacts, creditAttentionFromFacts, creditoCurtoPrazoView, alertasFacts, alertasView, alertBadgeCount, creditEndView, agendaHorizon, agendaMonthEnd, agendaTotals,
    agendaTodayOrder, agendaUntilSalary, envelopeTip, futureBalanceItems, futureTip, oneMonthAheadTip,
    agendaTotalsTip, agendaSalaryTip, agendaDivergenceTip, monthResultLabel, monthResultShortLabel,
    monthResultView, monthResultTip,
    moneyFlowView, payrollNetSpending, recentTransactions,
  };
}));
