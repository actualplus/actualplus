// @ts-check
'use strict';

/* UMD — regras puras da página Agendamentos (Node e browser). Sem DOM. Os
   números chegam prontos de /api/agendamentos (actual/agendamentos.js); aqui
   moram só agrupamento, ordem e texto. A página monta o DOM com o que sai daqui. */
(function (root, factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (root).Locale;
  const TooltipBlocks = typeof module === 'object' && module.exports
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (root).TooltipBlocks;
  const api = factory(context.fmt, context, TooltipBlocks);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).AgendamentosModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(Fmt, context, TooltipBlocks) {
  const t = (key, params = {}) => context.t('agendamentos:' + key, params);
  const shortMonth = month => Fmt.monthLabel(month, 'short', { lower: true });
  /** Pilares na ordem única do app, nas cores de sempre. */
  const PILLARS = [
    { key: 'fixed', label: Fmt.pillarLabel('fixed'), color: 'var(--seg-fixos)' },
    { key: 'guiltFree', label: Fmt.pillarLabel('guiltFree'), color: 'var(--seg-guilt)' },
    { key: 'savings', label: Fmt.pillarLabel('savings'), color: 'var(--seg-res)' },
    { key: 'investment', label: Fmt.pillarLabel('investment'), color: 'var(--seg-inv)' },
    { key: 'other', label: t('pillar.other'), color: 'var(--seg-other)' },
  ];

  const WEEKDAY = Array.from({ length: 7 }, (_, day) => t('weekday.' + day));
  const MONTH_NAME = Array.from({ length: 12 }, (_, index) => Fmt.monthLabel('2000-' + String(index + 1).padStart(2, '0'), 'month', { lower: true }));
  const NAMED_MONTHS = /** @type {Record<number, string>} */ ({ 2: t('group.everyTwo'), 3: t('group.quarterly'), 6: t('group.halfYearly') });

  const OUTSIDE = /** @type {Record<string, string>} */ ({
    'sem-conta': t('outside.sem-conta'),
    'conta-fora-do-orcamento': t('outside.conta-fora-do-orcamento'),
    'conta-fechada': t('outside.conta-fechada'),
    'conta-em-dolar': t('outside.conta-em-dolar'),
    'transferencia-entre-contas': t('outside.transferencia-entre-contas'),
    'categoria-tecnica': t('outside.categoria-tecnica'),
  });

  /**
   * Grupo de periodicidade da lista.
   * @param {{kind: string, interval: number}} r
   * @returns {string}
   */
  function groupKey(r) {
    if (r.kind === 'once') return 'once';
    if (r.kind === 'weekly' || r.kind === 'daily') return 'weekly';
    if (r.kind === 'yearly' || (r.kind === 'monthly' && r.interval % 12 === 0)) return 'yearly';
    if (r.kind === 'monthly' && r.interval > 1) return 'months-' + r.interval;
    return 'monthly';
  }

  /** @param {string} key @returns {number} */
  function _groupRank(key) {
    const fixed = ['monthly', 'weekly'];
    if (fixed.includes(key)) return fixed.indexOf(key);
    if (key.startsWith('months-')) return 10 + Number(key.slice(7));
    return key === 'yearly' ? 100 : 200;
  }

  /** @param {string} key @param {boolean} [hasDaily] @returns {string} */
  function groupLabel(key, hasDaily) {
    if (key === 'monthly') return t('group.monthly');
    if (key === 'weekly') return t(hasDaily ? 'group.dailyWeekly' : 'group.weekly');
    if (key === 'yearly') return t('group.yearly');
    if (key === 'once') return t('group.once');
    const n = Number(key.slice(7));
    return NAMED_MONTHS[n] || t('group.everyMonths', { count: n });
  }

  /**
   * Como o valor vira "por mês", em texto curto (vazio no mensal).
   * @param {{perYear: number}} r
   * @returns {string}
   */
  function conversionText(r) {
    if (!r.perYear || r.perYear === 12) return '';
    if (r.perYear > 12) return `× ${Number(r.perYear.toFixed(2)).toLocaleString(context.formatLocale)} ÷ 12`;
    return `÷ ${Number((12 / r.perYear).toFixed(2)).toLocaleString(context.formatLocale)}`;
  }

  /** Memória de cálculo do "por mês", para o tooltip. @param {string} conversion */
  const conversionTip = conversion => tip({ composition: [t('conversion.tip', { conversion })] });

  /** Mensal de intervalo 1 cujo "por mês" é o próprio valor; o dividido difere.
   * @param {any} item @returns {boolean} */
  const perMonthSame = item => !!item.countsMonthly && item.recurrence.kind === 'monthly'
    && item.recurrence.interval === 1 && item.perMonth === item.amount;

  /** A coluna "Por mês" só repete a "Valor": mensais em que nenhum contado difere. O que
   * fica fora do custo diz isso no selo da linha.
   * @param {{key: string, items: any[]}} group @returns {boolean} */
  const perMonthRedundant = group => group.key === 'monthly'
    && group.items.every(item => !item.countsMonthly || perMonthSame(item));

  /** @param {number} day @returns {string} */
  const _dayText = day => (day < 0 ? t('repeat.lastDay') : t('repeat.day', { day }));

  /**
   * Quando repete, em poucas palavras (coluna Repete).
   * @param {{kind: string, interval: number, day: number, weekday: number|null, month: number}} r
   * @returns {string}
   */
  function repeatText(r) {
    const n = r.interval;
    if (r.kind === 'once') return t('repeat.once');
    if (r.kind === 'daily') return n === 1 ? t('repeat.daily') : t('repeat.days', { count: n });
    if (r.kind === 'weekly') return n === 1 ? t('repeat.weekly' + (r.weekday ?? 0))
      : t('repeat.weeks', { count: n, weekday: WEEKDAY[r.weekday ?? 0] });
    if (r.kind === 'yearly') return t('repeat.yearDate', { day: r.day, month: MONTH_NAME[r.month - 1].slice(0, 3) })
      + (n > 1 ? t('repeat.years', { count: n }) : '');
    if (n === 1) return r.day < 0 ? t('repeat.monthlyLast') : t('repeat.monthlyDay', { day: r.day });
    return t('repeat.monthsDay', { months: 12 % n === 0 ? _monthsOfYear(r.month, n) : t('repeat.months', { count: n }), day: _dayText(r.day) });
  }

  /** Meses do ano em que cai uma regra "a cada N meses" (N divide 12): "abr e out".
   * @param {number} startMonth 1–12 @param {number} n @returns {string} */
  function _monthsOfYear(startMonth, n) {
    const months = [];
    for (let m = ((startMonth - 1) % n); m < 12; m += n) months.push(MONTH_NAME[m].slice(0, 3));
    return months.length <= 3 ? new Intl.ListFormat(context.formatLocale, { type: 'conjunction' }).format(months) : t('repeat.months', { count: n });
  }

  /** @param {string} iso @returns {string} */
  function nextText(iso) {
    return Fmt.fmtDayHeader(iso);
  }

  /**
   * Término em poucas palavras ("até jun/27"), ou vazio.
   * @param {{lastDate: string|null}} r
   * @param {boolean} endsThisMonth
   * @returns {string}
   */
  function endText(r, endsThisMonth) {
    if (!r.lastDate) return '';
    if (endsThisMonth) return t('end.thisMonth', { date: Fmt.fmtDayMonth(r.lastDate) });
    return t('end.until', { month: shortMonth(r.lastDate.slice(0, 7)) });
  }

  /** @param {{kind: string, interval: number, day: number, weekday: number|null, month: number}} r @returns {string} */
  function _whenSentence(r) {
    const n = r.interval;
    if (r.kind === 'daily') return n === 1 ? t('rule.daily') : t('rule.days', { count: n });
    if (r.kind === 'weekly') return n === 1 ? t('rule.weekly' + (r.weekday ?? 0)) : t('rule.weeks', { count: n, weekday: WEEKDAY[r.weekday ?? 0] });
    if (r.kind === 'yearly') return t(n === 1 ? 'rule.yearly' : 'rule.years', { count: n, day: r.day, month: MONTH_NAME[r.month - 1] });
    return t(n === 1 ? (r.day < 0 ? 'rule.monthLast' : 'rule.monthDay') : (r.day < 0 ? 'rule.monthsLast' : 'rule.monthsDay'), { count: n, day: r.day });
  }

  /**
   * A regra por extenso, para a ficha.
   * @param {any} item
   * @returns {string}
   */
  function ruleText(item) {
    const r = item.recurrence;
    const parts = [r.kind === 'once' ? t('rule.once', { date: listDate(item.next?.dueDate ?? '') }) : _whenSentence(r)];
    if (r.weekend) parts.push(t(r.weekend === 'before' ? 'rule.before' : 'rule.after'));
    if (item.approx) parts.push(t('rule.approx', { value: formatItemAmount(item, item.amount) }));
    if (r.lastDate) parts.push(t('rule.last', { date: listDate(r.lastDate) }));
    return parts.join(' ');
  }

  /**
   * Aviso de valor desatualizado.
   * @param {{direction: 'up'|'down', average: number, ratio: number}|null} stale
   * @returns {string}
   */
  function staleText(stale, currency = 'BRL') {
    if (!stale) return '';
    const sign = stale.direction === 'up' ? '+' : '−';
    return t(stale.direction === 'up' ? 'stale.up' : 'stale.down', {
      average: (currency === 'USD' ? Fmt.fmtUSD : Fmt.fmtBRL)(stale.average), percent: sign + Fmt.fmtPercent(Math.abs(stale.ratio)) });
  }

  /** @param {string|null} reason @returns {string} */
  const outsideText = reason => (reason ? OUTSIDE[reason] || t('outside.unknown') : '');

  /** O que da linha entra nas somas de custo: no agendamento dividido, sem a perna entre contas
   * do orçamento; `amount` continua o valor pago. @param {any} item @returns {number} */
  const costAmount = item => item.costAmount ?? item.amount;

  /** Por que a linha não entra no custo mensal. @param {any} item @returns {string} */
  function excludedText(item) {
    if (!item.inCost) return t('excluded.outside', { reason: outsideText(item.outsideReason) });
    if (item.perMonth === null) return t('excluded.once');
    if (item.endsThisMonth) return t('excluded.ending');
    return '';
  }

  /** @param {{composition?: any[], result?: any[], notes?: any[]}} o @returns {string} */
  function tip(o) {
    return TooltipBlocks.tooltipText(o);
  }

  /**
   * Valor de cada regra por mês: valor base e conversão na composição, valor
   * mensal no resultado e a aproximação nas notas. Regra fora do custo cai no
   * tooltip de exclusão.
   * @param {any} item
   * @returns {string}
   */
  function perMonthTip(item) {
    if (!item.countsMonthly) return excludedTip(item);
    const conversion = conversionText(item.recurrence);
    return tip({
      composition: [
        t('perMonth.tip.base', { amount: formatItemAmount(item, costAmount(item)) }),
        conversion ? t('perMonth.tip.conversion', { conversion }) : t('perMonth.tip.monthly'),
      ],
      result: [t('perMonth.tip.result', { amount: formatItemAmount(item, item.perMonth) })],
      notes: [item.approx ? t('amount.approx') : null],
    });
  }

  /**
   * O que fica fora do custo mensal: recorte e valor não contabilizado na
   * composição, o motivo nas notas. Valor zero não vira "R$ 0,00".
   * @param {any} item
   * @returns {string}
   */
  function excludedTip(item) {
    const scope = !item.inCost ? t('excluded.tip.outside')
      : item.perMonth === null ? t('excluded.tip.once')
        : item.endsThisMonth ? t('excluded.tip.ending') : t('excluded.tip.scope');
    const notCounted = item.perMonth === null ? costAmount(item) : item.perMonth;
    return tip({
      composition: [
        scope,
        notCounted === 0 ? t('excluded.tip.noValue')
          : t('excluded.tip.value', { amount: formatItemAmount(item, notCounted) }),
      ],
      notes: [excludedText(item)],
    });
  }

  /** @param {any} item @returns {Array<{pillar: string, share: number}>} */
  const _shares = item => item.pillarShares || [{ pillar: item.pillar, share: 1 }];

  /** Saídas com custo no pilar (o dividido entra em cada um); sem pilar, todos os itens.
   * @param {any[]} items @param {string|null} [pillar] */
  function pillarItems(items, pillar) {
    if (!pillar) return items;
    return items.filter(item => item.direction === 'out'
      && _shares(item).some(s => s.pillar === pillar && s.share !== 0));
  }

  /** Parte de `cents` que cabe ao pilar, com o arredondamento de `_totals` no servidor
   * (o último leva o resto); sem pilar, o valor cheio.
   * @param {any} item @param {number} cents @param {string|null} [pillar] @returns {number} */
  function pillarAmount(item, cents, pillar) {
    if (!pillar) return cents;
    const shares = _shares(item);
    let left = cents;
    let total = 0;
    shares.forEach((s, index) => {
      const value = index === shares.length - 1 ? left : Math.round(cents * s.share);
      left -= value;
      if (s.pillar === pillar) total += value;
    });
    return total;
  }

  /**
   * Itens do filtro, agrupados por periodicidade, cada grupo na ordem da próxima data.
   * Com pilar, o total do grupo soma só a parte dele; as linhas seguem com o valor cheio.
   * @param {any[]} items
   * @param {'out'|'in'|'all'} filter
   * @param {string|null} [pillar]
   */
  function groups(items, filter, pillar) {
    const chosen = pillarItems(items, pillar)
      .filter(item => filter === 'all' || item.direction === filter);
    /** @type {Map<string, any[]>} */
    const byKey = new Map();
    for (const item of chosen) {
      const key = groupKey(item.recurrence);
      if (!byKey.has(key)) byKey.set(key, []);
      /** @type {any[]} */ (byKey.get(key)).push(item);
    }
    return [...byKey.entries()].sort((a, b) => _groupRank(a[0]) - _groupRank(b[0])).map(([key, list]) => ({
      key,
      label: groupLabel(key, list.some(item => item.recurrence.kind === 'daily')),
      conversion: key === 'once' || key === 'monthly' ? '' : conversionText(list[0].recurrence),
      items: list,
      perMonth: list.filter(item => item.countsMonthly)
        .reduce((sum, item) => sum + pillarAmount(item, item.perMonth, pillar), 0),
    }));
  }

  /**
   * Custo por pilar, na ordem do app, só os pilares com valor. O tooltip diz
   * só o nome do pilar e, quando há saídas fora do custo, que elas não entram
   * no denominador — valor, total e fatia já estão visíveis na lista.
   * @param {{monthlyCost: number, byPillar: Record<string, {total: number, count: number}>, items?: any[]}} data
   */
  function pillarRows(data) {
    const base = Number.isFinite(data.monthlyCost) ? data.monthlyCost : 0;
    const outsideCount = (data.items || []).filter(item => item.direction === 'out' && item.countsMonthly === false).length;
    return PILLARS.filter(p => data.byPillar[p.key]).map(p => {
      const total = data.byPillar[p.key].total;
      const share = base ? total / base : 0;
      return { ...p, total, count: data.byPillar[p.key].count, share, shareText: Fmt.fmtPercent(share, 0),
        tooltip: tip({
          composition: [p.label],
          notes: [outsideCount ? t('pillar.tip.outside', { count: outsideCount }) : null],
        }) };
    });
  }

  /**
   * Custo por periodicidade (saídas que entram no custo), mais as que ficam fora
   * da soma: o de uma vez e o que termina no mês.
   * @param {any[]} items
   */
  function frequencyRows(items) {
    const out = items.filter(item => item.direction === 'out' && item.inCost);
    const rows = groups(out.filter(item => item.countsMonthly), 'out')
      .map(group => ({ key: group.key, label: group.label, conversion: group.conversion,
        count: group.items.length, total: group.perMonth }));
    const outside = items.filter(item => item.direction === 'out' && !item.inCost);
    /** @type {Record<string, number>} */
    const byCurrency = {};
    for (const item of outside) {
      const currency = itemCurrency(item);
      byCurrency[currency] = (byCurrency[currency] || 0) + item.amount;
    }
    const once = out.filter(item => item.recurrence.kind === 'once');
    const ending = out.filter(item => item.endsThisMonth && item.recurrence.kind !== 'once');
    const sum = (/** @type {any[]} */ list) => list.reduce((total, item) => total + costAmount(item), 0);
    return { rows, once: { count: once.length, total: sum(once) }, ending: { count: ending.length, total: sum(ending) },
      outside: { count: outside.length, total: sum(outside), byCurrency } };
  }

  /**
   * Barras dos 12 meses: altura relativa ao maior, rótulos e tooltip.
   * @param {Array<{month: string, total: number, paid: number, pending: number}>} months
   */
  function monthBars(months, selected = null) {
    const max = Math.max(1, ...months.map(m => m.total));
    const peak = months.reduce((a, b) => (b.total > a.total ? b : a), months[0]);
    return months.map((m, i) => {
      const composition = [
        t('months.tip.month', { month: Fmt.monthLabel(m.month, 'short') }),
        t('months.tip.paid', { amount: Fmt.fmtBRL(m.paid) }),
        t('months.tip.pending', { amount: Fmt.fmtBRL(m.pending) }),
      ];
      const result = [t('months.tip.result', { amount: Fmt.fmtBRL(m.total) })];
      return { month: m.month, total: m.total, paid: m.paid, pending: m.pending, selected: m.month === selected,
        heightPct: `${(m.total / max * 100).toFixed(1)}%`, current: i === 0, peak: m === peak,
        label: Fmt.monthLabel(m.month, 'abbr'), tooltip: tip({ composition, result }),
        ariaLabel: composition.concat(result).join('. ') };
    });
  }

  /** Filtros da lista, na ordem dos botões. */
  const FILTERS = [
    { key: 'out', label: t('filter.out') },
    { key: 'in', label: t('filter.in') },
    { key: 'all', label: t('filter.all') },
  ];

  /** @param {any[]} items @param {string|null} [pillar] @returns {Record<string, number>} */
  function filterCounts(items, pillar) {
    const chosen = pillarItems(items, pillar);
    const out = chosen.filter(item => item.direction === 'out').length;
    return { out, in: chosen.length - out, all: chosen.length };
  }

  /** Ocorrências na data agendada, inclusive entradas e itens fora do custo.
   * @param {any[]} items @param {any[]} months @param {string} month
   */
  function monthItems(items, months, month) {
    const datesById = new Map();
    for (const occurrence of months.find(m => m.month === month)?.occurrences || []) {
      if (!datesById.has(occurrence.id)) datesById.set(occurrence.id, []);
      datesById.get(occurrence.id).push(occurrence);
    }
    return items.filter(item => datesById.has(item.id)).map(item => ({ ...item,
      monthDates: datesById.get(item.id).slice().sort((a, b) => a.date.localeCompare(b.date)),
    })).sort((a, b) => a.monthDates[0].date.localeCompare(b.monthDates[0].date) || a.name.localeCompare(b.name, 'pt-BR'));
  }

  /** Agendado do item no mês: o valor de custo vezes as ocorrências não puladas. @param {any} item */
  const _monthCost = item => costAmount(item)
    * item.monthDates.filter(occurrence => occurrence.status !== 'skipped').length;

  /** @param {any[]} items @param {any[]} months @param {string} month
   * @param {'out'|'in'|'all'} filter @param {string|null} [pillar] */
  function monthGroups(items, months, month, filter, pillar) {
    return groups(monthItems(items, months, month), filter, pillar).map(group => {
      const sum = direction => group.items.filter(item => item.inCost && item.direction === direction)
        .reduce((total, item) => total + pillarAmount(item, _monthCost(item), pillar), 0);
      return { ...group, monthTotal: sum(filter === 'in' ? 'in' : 'out'), monthIncome: sum('in') };
    });
  }

  /** @param {any[]} items @param {any[]} months @param {string} month @param {string|null} [pillar] */
  const monthFilterCounts = (items, months, month, pillar) =>
    filterCounts(monthItems(items, months, month), pillar);
  /** @param {string} month */
  const monthTitle = month => t('months.title', { month: MONTH_NAME[Number(month.slice(5, 7)) - 1] });
  /** @param {string} month */
  const monthColumnLabel = (month, inline = false) => t(inline ? 'months.columnInline' : 'months.column', { month: Fmt.monthLabel(month, 'abbr', { lower: true }) });
  /** @param {any[]} occurrences */
  function monthDatesText(occurrences) {
    return occurrences.map(d => {
      const status = d.status === 'paid' ? t('date.paid') : d.status === 'skipped' ? t('date.skipped')
        : d.status === 'today' ? t('date.today')
          : d.status === 'overdue' ? t('date.overdue', { count: d.daysLate }) : '';
      return Number(d.date.slice(8, 10)) + status;
    }).join(', ');
  }

  /** Nome do pilar (ou "Entrada"). @param {string} key @returns {string} */
  function pillarLabel(key) {
    if (key === 'income') return t('pillar.income');
    const pillar = PILLARS.find(p => p.key === key);
    return pillar ? pillar.label : key;
  }

  /** Dia da semana por extenso. @param {string} iso @returns {string} */
  function dayName(iso) {
    return WEEKDAY[new Date(iso.slice(0, 10) + 'T12:00:00').getDay()];
  }

  /** Data de lista: dd/mm, com ano de quatro dígitos só fora do ano corrente.
   * @param {string} iso @returns {string} */
  const listDate = iso => Fmt.fmtDayMonth(iso);

  /** Vencimento a mostrar: o do dia útil. `dueDate` segue identificando a ocorrência nas ações;
   * a ocorrência mensal já traz a data ajustada em `date`.
   * @param {{dueDate?: string, adjustedDate?: string, date?: string}} occurrence @returns {string} */
  const dueShown = occurrence => occurrence.adjustedDate || occurrence.dueDate || occurrence.date || '';

  /** Dia da semana da próxima data; quando o fim de semana ou feriado a moveu, diz de onde.
   * @param {{date: string, nominal: string|null, holiday?: boolean}} d @returns {string} */
  function dateNote(d) {
    const day = dayName(d.date);
    if (!d.nominal) return day;
    return t('date.moved', { weekday: day, date: Fmt.fmtDayMonth(d.nominal),
      nominalWeekday: d.holiday ? t('date.holiday') : dayName(d.nominal) });
  }

  /**
   * Pagamentos vinculados prontos para a tabela da ficha: data, valor pago e a
   * diferença para o valor agendado (selo de reajuste para cima ou para baixo).
   * @param {{amount: number, detail: {payments: Array<{date: string, amount: number}>}}} item
   */
  function paymentRows(item) {
    return item.detail.payments.map(payment => {
      const paid = Math.abs(payment.amount);
      const diff = paid - item.amount;
      const kind = diff > 0 ? 'up' : diff < 0 ? 'down' : '';
      const text = diff === 0 ? t('payment.same') : `${diff > 0 ? '+' : '−'}${formatItemAmount(item, diff)}`;
      return { date: listDate(payment.date), paid, diff: text, kind };
    });
  }

  /**
   * Valor médio pago na ficha: média do valor absoluto dos pagamentos vinculados
   * listados na tabela (mesma base de `paymentRows`), com a diferença para o valor
   * agendado no padrão da tabela. Só com 2+ pagamentos; senão `null`. O aviso de
   * valor desatualizado (`stale`) usa só os últimos pagamentos e exige que todos
   * estejam do mesmo lado; esta média cobre todos os listados.
   * @param {{amount: number, detail: {payments: Array<{date: string, amount: number}>}}} item
   * @returns {{count: number, average: number, label: string, text: string, diff: string, kind: ''|'up'|'down', tooltip: string}|null}
   */
  function averagePaid(item) {
    const payments = item.detail.payments;
    if (payments.length < 2) return null;
    const count = payments.length;
    const average = Math.round(payments.reduce((sum, payment) => sum + Math.abs(payment.amount), 0) / count);
    const diff = average - item.amount;
    const kind = diff > 0 ? 'up' : diff < 0 ? 'down' : '';
    const dates = payments.map(payment => payment.date).sort();
    return {
      count, average, kind,
      label: t('average.label', { count }),
      text: formatItemAmount(item, average),
      diff: diff === 0 ? t('payment.same') : `${diff > 0 ? '+' : '−'}${formatItemAmount(item, Math.abs(diff))}`,
      tooltip: tip({
        composition: [
          t('average.tip.payments', { count, from: Fmt.fmtDateFull(dates[0]), to: Fmt.fmtDateFull(dates[count - 1]) }),
          t('average.tip.absolute'),
        ],
        result: [t('average.tip.result', { amount: formatItemAmount(item, average) }),
          t('average.tip.scheduled', { amount: formatItemAmount(item, item.amount) })],
      }),
    };
  }

  /**
   * "Pular" a próxima ocorrência: agendamento ativo (a lista nunca traz concluídos)
   * com próxima ocorrência pendente e recorrente. Data única o Actual recusa.
   * @param {any} item @returns {{id: string, name: string, date: string}|null}
   */
  function skipTarget(item) {
    const next = item?.next;
    if (!next || next.status === 'paid' || !next.dueDate || item.recurrence?.kind === 'once') return null;
    return { id: item.id, name: item.name || '', date: next.dueDate };
  }

  /** Concluído: periodicidade e último pagamento. @param {any} item @returns {string} */
  function completedText(item) {
    const last = item.lastPayment ? t('completed.last', { date: listDate(item.lastPayment) }) : t('completed.noPayment');
    return `${repeatText(item.recurrence)} · ${last}`;
  }

  /** Nome acessível da barra de pilares. @param {any[]} rows @returns {string} */
  function pillarSummary(rows) {
    return t('pillar.summary', { parts: rows.map(p => `${p.label} ${Fmt.fmtBRL(p.total)}`).join(', ') });
  }

  /**
   * O que fica fora da soma, dito embaixo dela.
   * @param {{once: {count: number, total: number}, ending: {count: number, total: number},
   *   outside: {count: number, total: number, byCurrency?: Record<string, number>}}} freq
   * @returns {string[]}
   */
  function costNotes(freq) {
    const notes = [];
    for (const key of ['ending', 'outside', 'once']) {
      if (!freq[key].count) continue;
      const amounts = key === 'outside' && freq.outside.byCurrency
        ? Object.entries(freq.outside.byCurrency).sort(([a], [b]) => a.localeCompare(b))
        : [['BRL', freq[key].total]];
      const value = amounts.map(([currency, amount]) => (currency === 'USD' ? Fmt.fmtUSD : Fmt.fmtBRL)(amount)).join(' · ');
      notes.push(t('cost.' + key, { count: freq[key].count, value }));
    }
    return notes;
  }

  /**
   * Legenda das barras dos 12 meses.
   * @param {ReturnType<typeof monthBars>} bars
   */
  function monthsCaption(bars, selected = null) {
    const current = bars.find(bar => bar.month === selected) || bars[0];
    const peak = bars.find(bar => bar.peak) || current;
    const aria = t('months.summary', { parts: bars.map(bar => `${Fmt.monthLabel(bar.month, 'short')} ${Fmt.fmtBRL(bar.total)}`).join(', ') });
    // O pico só aparece quando não é o próprio mês em andamento.
    return {
      current: current.total, currentLabel: MONTH_NAME[Number(current.month.slice(5, 7)) - 1],
      peak: peak.total,
      peakLabel: selected || peak === current ? '' : shortMonth(peak.month), aria,
      paid: current.paid, pending: current.pending,
    };
  }

  /** Valor do topo da escala das barras; vazio quando não há o que medir.
   * @param {Array<{total: number}>} bars @returns {string} */
  function monthScale(bars) {
    const max = Math.max(0, ...bars.map(bar => bar.total));
    return max > 0 ? Fmt.fmtBRLCompact(max) : '';
  }

  /** Saídas que a aba conta e o custo mensal não, por motivo (os três se excluem).
   * @param {any[]} items @returns {string} */
  function _leftOut(items) {
    const out = items.filter(item => item.direction === 'out' && !item.countsMonthly);
    const inCost = out.filter(item => item.inCost);
    const once = inCost.filter(item => item.recurrence.kind === 'once').length;
    const counts = [['once', once], ['ending', inCost.length - once], ['outside', out.length - inCost.length]];
    const parts = counts.filter(([, count]) => count)
      .map(([key, count]) => t('headline.excluded.' + key, { count }));
    if (!parts.length) return '';
    const list = new Intl.ListFormat(context.formatLocale, { type: 'conjunction' }).format(parts);
    return t('headline.excluded.list', { list });
  }

  /**
   * Manchete: rótulo, contexto e o tooltip que explica o perímetro do custo
   * mensal, sem repetir as linhas por periodicidade nem o total logo abaixo.
   * @param {{asOf: string, items: any[], monthlyCost?: number}} data
   */
  function headline(data) {
    const month = MONTH_NAME[Number(data.asOf.slice(5, 7)) - 1];
    const items = data.items || [];
    const zeroCount = items.filter(item => item.direction === 'out' && item.countsMonthly && item.amount === 0).length;
    const scope = [t('headline.tip.scope')];
    if (zeroCount > 0) scope.push(t('headline.tip.zero', { count: zeroCount }));
    return {
      label: t('headline.label'),
      count: items.filter(item => item.direction === 'out' && item.countsMonthly).length,
      context: t('headline.context', { month }),
      excluded: _leftOut(items),
      tooltip: tip({
        composition: [scope.join(' ')],
      }),
    };
  }

  /** Preserve currency facts without conversion; USD schedules stay outside BRL totals. */
  function itemCurrency(item) {
    return item?.account?.currency === 'USD' || item?.outsideReason === 'conta-em-dolar'
      || Fmt.isUSDAccount(item?.account?.name || '') ? 'USD' : 'BRL';
  }

  function formatItemAmount(item, cents) {
    return (itemCurrency(item) === 'USD' ? Fmt.fmtUSD : Fmt.fmtBRL)(cents);
  }

  function emptyText(filter, month, pillar) {
    const name = month ? MONTH_NAME[Number(month.slice(5, 7)) - 1] : '';
    if (pillar) {
      return t(month ? 'empty.monthPillar' : 'empty.pillar',
        { month: name, pillar: pillarLabel(pillar) });
    }
    return t(month ? 'empty.month.' + filter : 'empty.' + filter, { month: name });
  }

  function responseError(data) {
    if (data?.code === 'dataFailed') return t('http.dataFailed');
    return data?.error ? t('http.technical', { detail: data.error }) : t('http.unknown');
  }

  /** Tooltip do selo de divergência: para onde o Actual avançou e qual
   * ocorrência ficou sem pagamento. @param {{nextDate?: string|null}} item
   * @param {{dueDate?: string, adjustedDate?: string, date?: string}} occurrence @returns {string} */
  function divergenceTip(item, occurrence) {
    return t('divergence.tooltip', {
      next: Fmt.fmtDayMonth(item.nextDate || ''),
      date: Fmt.fmtDayMonth(dueShown(occurrence)),
    });
  }

  function divergenceLabel() {
    return t('divergence.badge');
  }

  const PAGE_SIZE = 20;
  const DESKTOP_PAGE_SIZE = 50;

  /** Página de uma lista longa; `null` quando cabe numa só (sem controles).
   * @param {number} count @param {number} page índice pedido, preso ao intervalo válido
   * @param {number} [size] linhas por página */
  function pager(count, page, size = PAGE_SIZE) {
    if (count <= size) return null;
    const last = Math.ceil(count / size) - 1;
    const current = Math.min(Math.max(page, 0), last);
    const from = current * size + 1;
    const to = Math.min((current + 1) * size, count);
    return { page: current, last, from, to, status: t('table.pageStatus', { from, to, count }) };
  }

  return {
    createForLocale: locale => factory(locale.fmt, locale, TooltipBlocks), PAGE_SIZE, DESKTOP_PAGE_SIZE, pager, emptyText,
    conversionTip, perMonthSame, perMonthRedundant, monthScale, responseError, itemCurrency, formatItemAmount,
    PILLARS, groupKey, groupLabel, conversionText, repeatText, nextText, endText, ruleText,
    staleText, outsideText, excludedText, perMonthTip, excludedTip, groups, pillarRows, frequencyRows, monthBars,
    FILTERS, filterCounts,
    pillarLabel, dayName, listDate, dueShown, dateNote, paymentRows, averagePaid, skipTarget, completedText, pillarSummary, costNotes, monthsCaption, headline,
    divergenceTip, divergenceLabel,
    pillarItems, monthGroups, monthFilterCounts, monthTitle, monthColumnLabel, monthDatesText,
  };
}));
