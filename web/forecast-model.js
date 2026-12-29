// @ts-check
'use strict';

/* UMD — rótulos de tempo e textos derivados da página Projeção. Sem DOM. Os
   números e os fatos chegam prontos de /api/forecast; aqui mora só a
   apresentação que precisa do idioma (meses, janela, capacidade). */
(function (root, factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (root).Locale;
  const TooltipBlocks = typeof module === 'object' && module.exports
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (root).TooltipBlocks;
  const api = factory(context, TooltipBlocks);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).ForecastModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(context, TooltipBlocks) {
  const t = (key, params = {}) => context.t('forecast:' + key, params);
  const f = context.fmt;

  /** @param {number} ym @returns {string} */
  function _month(ym) {
    return Math.floor(ym / 100) + '-' + String(ym % 100).padStart(2, '0');
  }

  /** A série cruza o ano? O ano entra no rótulo para os dois lados não
   * falarem vocabulários diferentes na mesma página. @param {number[]} yms */
  function crossesYear(yms) {
    if (!yms || yms.length === 0) return false;
    return Math.floor(yms[0] / 100) !== Math.floor(yms[yms.length - 1] / 100);
  }

  /** "Ago/26" — mês com ano, usado em texto corrido e na âncora.
   * @param {number} ym @returns {string} */
  function monthWithYear(ym) {
    return context.fmt.monthLabel(_month(ym), 'short');
  }

  /** Eixo/coluna: "Ago/26" quando a janela cruza o ano; senão "Ago".
   * @param {number[]} yms @returns {string[]} */
  function seriesLabels(yms) {
    const style = crossesYear(yms) ? 'short' : 'abbr';
    return (yms || []).map(ym => context.fmt.monthLabel(_month(ym), style));
  }

  /** Faixa da janela, sempre no mês curto dos eixos: "Jul/26–Dez/26" ou
   * "Jul/26–Jun/27". O ano de quatro dígitos aparecia uma vez só e fazia o
   * mesmo cabeçalho usar dois formatos de mês.
   * @param {number[]} yms @returns {string} */
  function rangeLabel(yms) {
    if (!yms || yms.length === 0) return '';
    const first = yms[0], last = yms[yms.length - 1];
    if (first === last) return monthWithYear(first);
    return monthWithYear(first) + '–' + monthWithYear(last);
  }

  /** "em 6 meses" / "in 6 months". @param {number} count @returns {string} */
  function windowPhrase(count) {
    return t('window.inMonths', { count });
  }

  /** @param {string|null} reason @param {string} label @returns {string} */
  function fundingReason(reason, label) {
    if (reason === 'future_funding_not_defined') return t('funding.future', { label });
    if (reason === 'envelope_overallocated') return t('funding.overallocated');
    if (reason === 'not_live_forecast' || reason === 'outside_funding_reference_month') return t('funding.notLive');
    if (reason === 'snapshot_invalid') return t('funding.invalid');
    if (reason === 'snapshot_unavailable' || reason === 'snapshot_missing' || reason === 'missing') {
      return t('funding.missing', { label });
    }
    return t('funding.unavailable', { label });
  }

  /** @param {number} count @returns {string} */
  function scenarioCount(count) {
    return count === 1 ? t('whatIf.one') : t('whatIf.other', { count });
  }

  /**
   * Fim do horizonte a partir do fato neutro (`{ date }` ou `{ month: ym }`).
   * @param {{date?: string|null, month?: number|{ym:number}|null}|null} horizon
   * @returns {string}
   */
  function horizonThrough(horizon) {
    if (!horizon) return '';
    if (horizon.month) return monthWithYear(typeof horizon.month === 'number' ? horizon.month : horizon.month.ym);
    if (horizon.date) return context.fmt.fmtDayMonth(horizon.date);
    return '';
  }

  /**
   * Meses de um avulso, na mesma régua das colunas da grade.
   * @param {number[]} occ @param {number[]} allYms @returns {string}
   */
  function oneoffMonths(occ, allYms) {
    const labels = seriesLabels(allYms);
    const index = new Map((allYms || []).map((ym, i) => [ym, labels[i]]));
    return (occ || []).map(ym => index.get(ym) || monthWithYear(ym)).join(', ');
  }

  // ─── TOOLTIPS EM BLOCOS ───────────────────────────────────────────────────
  // Composição (o que entra), resultado (o número) e notas (o que fica fora,
  // indisponível ou é hipótese). O helper descarta só linha ausente: zero
  // continua e vira "R$ 0,00"; indisponível é sempre texto, nunca zero.

  /** @param {{composition?: any[], result?: any[], notes?: any[]}} o @returns {string} */
  function tip(o) {
    return TooltipBlocks.tooltipText(o);
  }

  /** Texto da base ativa, o mesmo do cabeçalho. @param {boolean} orc */
  function baseText(orc) {
    return t(orc ? 'head.baseOrc' : 'head.baseProj');
  }

  /** @param {number} value @returns {string} */
  function _money(value) {
    return f.fmtSigned(value);
  }

  /**
   * Manchete: o que o caixa no fim do período mede, de onde parte e o que
   * entra; sem repetir o saldo final. Sem a âncora, diz que o número não é um
   * saldo; orçamento incompleto fica nas notas.
   * @param {{orc: boolean, base: string, anchor: number|null,
   *   semAncora: boolean, incomplete: boolean}} o
   */
  function headTip(o) {
    const lines = [];
    if (!o.semAncora) {
      lines.push(t(o.orc ? 'head.tip.cashOrc' : 'head.tip.cashProj'));
      if (o.anchor != null) lines.push(t('head.tip.anchorDiff', { amount: _money(o.anchor) }));
      lines.push(t('head.tip.scheduledTransfers'));
    }
    return tip({
      composition: lines,
      notes: [
        o.semAncora ? t('head.noBalanceTooltip', { base: o.base }) : null,
        o.incomplete ? t('head.tip.incomplete') : null,
      ],
    });
  }

  /** O período somado e, quando é o caso, o aviso de que o mês em curso fica fora.
   * @param {{period: string, currentOut?: boolean}} o */
  function _periodLines(o) {
    return [t('titles.tip.period', { period: o.period }),
      o.currentOut ? t('titles.tip.currentOut') : null];
  }

  /**
   * Caixa projetado/orçado: fechamento inicial, receita, despesa operacional,
   * aportes e demais transferências; resultado do período e caixa final; faixa
   * de dispersão nas notas, com a leitura certa para cada base. Aporte e
   * transferência aparecem aqui porque só eles reconciliam o caixa — não são
   * despesa nem entram no resultado.
   * @param {{orc: boolean, period: string, base?: string, opening: number|null, income: number|null,
   *   expense: number|null, result: number|null, closing: number|null,
   *   contributions?: number|null, transfers?: number|null,
   *   band: number|null, incomplete: boolean, anchorUnavailable?: boolean,
   *   openingMonth?: string|null, currentOut?: boolean}} o
   */
  function cashCardTip(o) {
    const kind = o.orc ? 'Orc' : 'Proj';
    return tip({
      composition: [
        ..._periodLines(o),
        o.base ? t('head.tip.base', { base: o.base }) : null,
        o.opening == null ? null : t(o.openingMonth ? 'titles.tip.openingAfter' : 'titles.tip.opening',
          { amount: _money(o.opening), month: o.openingMonth }),
        o.income == null ? null : t('titles.tip.income' + kind, { amount: _money(o.income) }),
        o.expense == null ? null : t('titles.tip.expense' + kind, { amount: _money(o.expense) }),
        o.contributions == null ? null
          : t(o.contributions < 0 ? 'titles.tip.contributionsIn' : 'titles.tip.contributions',
            { amount: _money(Math.abs(o.contributions)) }),
        o.transfers == null ? null
          : t('titles.tip.transfers', { amount: _money(o.transfers) }),
      ],
      result: [
        o.result == null ? null : t('titles.tip.result', { amount: _money(o.result) }),
        o.closing == null ? null : t('titles.tip.closing', { amount: _money(o.closing) }),
      ],
      notes: [
        o.anchorUnavailable ? t('titles.tip.cashAnchorUnavailable') : null,
        o.band == null ? null : t('titles.tip.band', { amount: f.fmtBRL(o.band) }),
        t(o.orc ? 'titles.tip.bandOrc' : 'titles.tip.bandProj'),
        o.incomplete ? t('titles.tip.incomplete') : null,
      ],
    });
  }

  /**
   * Receita × Despesa: recorte da base e os totais; a diferença no resultado e,
   * no projetado, a divergência em relação ao Dashboard nas notas.
   * @param {{orc: boolean, period: string, income: number|null, expense: number|null,
   *   currentOut?: boolean}} o
   */
  function rdCardTip(o) {
    const hasTotals = Number.isFinite(o.income) && Number.isFinite(o.expense);
    return tip({
      composition: [
        ..._periodLines(o),
        t(o.orc ? 'titles.tip.rdCompositionOrc' : 'titles.tip.rdCompositionProj'),
      ],
      result: hasTotals ? [
        t('titles.tip.rdIncome', { amount: _money(o.income) }),
        t('titles.tip.rdExpense', { amount: _money(o.expense) }),
        t('titles.tip.rdResult', { amount: _money(o.income - o.expense) }),
      ] : [],
      notes: [
        // O orçado não tem ressalva: a decomposição operacional já é a regra
        // declarada do card, e repeti-la fazia o tooltip orçado duplicar a
        // ressalva do Dashboard.
        hasTotals && !o.orc ? t('titles.tip.rdTransfers') : null,
        hasTotals ? null : t('titles.tip.rdUnavailable'),
        o.orc ? null : t('titles.tip.rdDashboard'),
      ],
    });
  }

  /**
   * Alocação: denominador (receita do período) e parcelas por pilar ANTES dos
   * percentuais; o percentual agregado no resultado e a referência ao Histórico
   * nas notas.
   * @param {{period: string, base?: string, income: number|null,
   *   parts: Array<{label: string, amount: number|null}>, free: number|null,
   *   incomplete?: boolean, currentOut?: boolean}} o
   */
  function allocCardTip(o) {
    const parts = o.parts || [];
    const amounts = parts.map(part => part.amount);
    const hasParts = amounts.every(amount => Number.isFinite(amount));
    const allocated = hasParts ? amounts.reduce((sum, amount) => sum + amount, 0) : null;
    const hasIncome = Number.isFinite(o.income) && o.income > 0;
    return tip({
      composition: [
        ..._periodLines(o),
        o.base ? t('head.tip.base', { base: o.base }) : null,
        o.income == null ? null : t('titles.tip.allocIncome', { amount: f.fmtBRL(o.income) }),
      ].concat(parts.map(part => (Number.isFinite(part.amount)
        ? t('titles.tip.allocPart', { label: part.label, amount: f.fmtBRL(part.amount) })
        : t('titles.tip.allocPartUnavailable', { label: part.label })))),
      result: [
        hasIncome && allocated != null
          ? t('titles.tip.allocResult', { percent: f.fmtPercent(allocated / o.income) }) : null,
        o.free == null ? null : t('titles.tip.allocFree', {
          amount: f.fmtBRL(o.free),
          percent: hasIncome ? f.fmtPercent(o.free / o.income) : t('titles.tip.allocFreeUnavailable'),
        }),
      ],
      notes: [
        o.incomplete ? t('titles.tip.allocIncomplete') : null,
        t('titles.tip.allocHistory'),
      ],
    });
  }

  /**
   * Patrimônio: caixa e contas fora do orçamento (líquidas de dívidas) na
   * composição; patrimônio final e variação no resultado; escopo e o viés do
   * empréstimo sem amortização nas notas.
   * @param {{period: string, base?: string, cash: number|null, offBudget: number|null,
   *   result: number|null, variation: number|null, endUnavailable?: boolean,
   *   currentOut?: boolean}} o
   */
  function nwCardTip(o) {
    return tip({
      composition: [
        ..._periodLines(o),
        o.base ? t('head.tip.base', { base: o.base }) : null,
        o.cash == null ? null : t('titles.tip.nwCash', { amount: _money(o.cash) }),
        o.offBudget == null ? null : t('titles.tip.nwOffBudget', { amount: _money(o.offBudget) }),
      ],
      result: [
        o.result == null ? null : t('titles.tip.nwResult', { amount: _money(o.result) }),
        o.variation == null ? null : t('titles.tip.nwVariation', { amount: _money(o.variation) }),
      ],
      notes: [
        o.endUnavailable ? t('titles.tip.nwEndUnavailable') : null,
        t('titles.tip.nwStart'), context.fmt.NET_WORTH_SCOPE, t('titles.tip.nwNote'),
      ],
    });
  }

  /**
   * 60 dias: visão, saldo inicial e eventos; o que a coluna acumula no
   * resultado; a dupla contagem das transações futuras nas notas.
   * @param {{view: string, subject: string, events: string, anchor: number|null}} o
   */
  function projecaoCardTip(o) {
    return tip({
      composition: [
        t('proj.tip.view', { view: o.view }),
        o.anchor == null ? null : t('proj.tip.anchor', { amount: _money(o.anchor) }),
        t('proj.tip.events', { subject: o.subject, events: o.events }),
      ],
      result: [t('proj.tip.result')],
      notes: [t('proj.tip.note')],
    });
  }

  /** Ícone de referência do planejamento: fonte e justificativa, ambas notas. */
  function projecaoInfoTip() {
    return tip({
      notes: [t('proj.reference'), t('proj.rationale')],
    });
  }

  /**
   * Alteração de cenário: original e alterado, com data e origem; efeito no
   * saldo no resultado (zero é efeito, não ausência).
   * @param {{fromDate: string, fromAmount: number, toDate: string, toAmount: number}} o
   */
  function scenarioChangedTip(o) {
    return tip({
      composition: [
        t('cash.changed.from', { date: f.fmtDayMonth(o.fromDate), amount: f.fmtBRL(o.fromAmount) }),
        t('cash.changed.to', { date: f.fmtDayMonth(o.toDate), amount: f.fmtBRL(o.toAmount) }),
      ],
      result: [t('cash.changed.result', { amount: _money(o.toAmount - o.fromAmount) })],
    });
  }

  /**
   * Capacidade por categoria no Envelope: saldo trazido e alocado antes da
   * capacidade; mês sem snapshot fica em nota, nunca em zero.
   * @param {{month: string, capacity: number|null, carried?: number|null,
   *   allocated?: number|null, reason?: string|null}} o
   */
  function fundingCellTip(o) {
    if (o.capacity == null) return reasonTip(o.reason);
    return tip({
      composition: [
        t('grade.tip.month', { month: o.month }),
        o.carried == null ? null : t('grade.tip.carried', { amount: _money(o.carried) }),
        o.allocated == null ? null : t('grade.tip.allocated', { amount: _money(o.allocated) }),
      ],
      result: [t('grade.tip.capacity', { amount: _money(o.capacity) })],
    });
  }

  /** @param {string|null|undefined} reason @returns {string} */
  function reasonTip(reason) {
    return tip({ notes: [reason || t('grade.tip.unavailable')] });
  }

  /** Linha Capacidade: o que a coluna mede e o que a ausência significa. */
  function capacityRowTip() {
    return tip({
      composition: [t('grade.tip.capacityRowComposition')],
      result: [t('grade.tip.capacityRowResult')],
      notes: [t('grade.tip.capacityRowNote')],
    });
  }

  /** Linha A orçar: a conta e a leitura do negativo. */
  function toBudgetRowTip() {
    return tip({
      composition: [t('grade.tip.toBudgetComposition')],
      result: [t('grade.tip.toBudgetResult')],
      notes: [t('grade.tip.toBudgetNote')],
    });
  }

  /** Linha Gap de cobertura: a conta e o mês sem capacidade. */
  function gapRowTip() {
    return tip({
      composition: [t('grade.tip.gapComposition')],
      result: [t('grade.tip.gapResult')],
      notes: [t('grade.tip.gapNote')],
    });
  }

  /** @param {{month: string, capacity: number|null, reason?: string|null}} o */
  function capacityCellTip(o) {
    if (o.capacity == null) return reasonTip(o.reason);
    return tip({
      composition: [t('grade.tip.month', { month: o.month })],
      result: [t('grade.tip.capacityCell', { amount: _money(o.capacity) })],
    });
  }

  /** @param {{month: string, amount: number|null, reason?: string|null}} o */
  function toBudgetCellTip(o) {
    if (o.amount == null) return reasonTip(o.reason);
    return tip({
      composition: [t('grade.tip.month', { month: o.month })],
      result: [t('grade.tip.toBudgetCell', { amount: _money(o.amount) })],
    });
  }

  /** @param {{month: string, amount: number|null, reason?: string|null}} o */
  function gapCellTip(o) {
    if (o.amount == null) return reasonTip(o.reason);
    return tip({
      composition: [t('grade.tip.month', { month: o.month })],
      result: [t('grade.tip.gapCell', { amount: _money(o.amount) })],
    });
  }

  /** Acima disto o tooltip das transferências agrupa por conta. */
  const TRANSFER_ITEM_LIMIT = 8;

  /** @typedef {{date: string, label: string|null, amount: number, scheduled: boolean}} TransferItem */

  /** @param {TransferItem} item @param {number} [count] com contagem, é um grupo */
  function _transferLine(item, count) {
    const params = {
      date: f.fmtDayMonth(item.date), label: item.label || t('grade.tip.transferUnnamed'),
      amount: f.fmtSigned(item.amount, { plus: true }),
      status: t(item.scheduled ? 'grade.tip.transferScheduled' : 'grade.tip.transferRealized'),
    };
    return count == null ? t('grade.tip.transferItem', params)
      : t('grade.tip.transferGroup', { ...params, count });
  }

  /** @param {TransferItem[]} items em ordem de data */
  function _transferLines(items) {
    if (items.length <= TRANSFER_ITEM_LIMIT) return items.map(item => _transferLine(item));
    const groups = new Map();
    for (const item of items) {
      const key = JSON.stringify([item.label, item.scheduled]);
      const group = groups.get(key) || { ...item, amount: 0, count: 0 };
      group.amount += item.amount;
      group.count += 1;
      groups.set(key, group);
    }
    return [...groups.values()].map(group => _transferLine(group, group.count));
  }

  /**
   * Do que é feita a célula de Transferências de um mês. A diferença entre o
   * total e os itens (cenário, ajuste de saldo) ganha linha própria.
   * @param {{month: string, total: number, items?: TransferItem[]}} o
   * @returns {string|null} `null` sem nada a explicar
   */
  function transfersCellTip(o) {
    const items = o.items || [];
    const rest = o.total - items.reduce((sum, item) => sum + item.amount, 0);
    if (!items.length && !rest) return null;
    return tip({
      composition: [
        t('grade.tip.month', { month: o.month }),
        ..._transferLines(items),
        rest ? t('grade.tip.transferRest', { amount: f.fmtSigned(rest, { plus: true }) }) : null,
      ],
      result: [t('grade.tip.transferTotal', { amount: f.fmtSigned(o.total, { plus: true }) })],
    });
  }

  return {
    monthWithYear,
    seriesLabels,
    rangeLabel,
    windowPhrase,
    fundingReason,
    scenarioCount,
    horizonThrough,
    oneoffMonths,
    baseText,
    headTip,
    cashCardTip,
    rdCardTip,
    allocCardTip,
    nwCardTip,
    projecaoCardTip,
    projecaoInfoTip,
    scenarioChangedTip,
    fundingCellTip,
    reasonTip,
    capacityRowTip,
    toBudgetRowTip,
    gapRowTip,
    capacityCellTip,
    toBudgetCellTip,
    gapCellTip,
    transfersCellTip,
    createForLocale: locale => factory(locale, TooltipBlocks),
  };
}));
