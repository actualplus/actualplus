/* insights-model.js — regras puras de apresentação da página Insights. */
(function (root, factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (root).Locale;
  const baseFmt = typeof module === 'object' && module.exports
    ? require('../lib/format-shared.js') : /** @type {any} */ (root).Fmt;
  const api = factory(baseFmt, context);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).InsightsModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(baseFmt, context) {
  'use strict';

  const Fmt = context.fmt || baseFmt;
  const t = (key, params = {}) => context.t('insights:' + key, params);

  /** @param {string} ym */
  function _monthAbbr(ym) {
    const label = Fmt.monthLabel(ym, 'abbr');
    return context.locale === 'pt-BR' ? label.toLowerCase() : label;
  }

  /** Rótulo compacto do eixo e do seletor de fim de semana. O intervalo por
   * extenso ("06/11 a 08/11") é o `fullLabel`; aqui o espaço é escasso:
   * "17–19/04" no mesmo mês, "17/04–19/05" no mesmo ano e as duas datas
   * completas na virada de ano (ano de quatro dígitos).
   * @param {string} start @param {string} end */
  function weekendLabel(start, end) {
    const [year, month, day] = start.split('-');
    const [endYear, endMonth, endDay] = end.split('-');
    const first = day;
    const last = endDay;
    const sameMonth = month === endMonth && year === endYear;
    const sameYear = year === endYear;
    if (context.locale === 'en') {
      const a = _monthAbbr(start.slice(0, 7));
      const b = _monthAbbr(end.slice(0, 7));
      if (sameMonth) return `${a} ${first}–${last}`;
      if (sameYear) return `${a} ${first}–${b} ${last}`;
      return `${a} ${first}, ${year}–${b} ${last}, ${endYear}`;
    }
    if (sameMonth) return `${first}–${last}/${month}`;
    if (sameYear) return `${first}/${month}–${last}/${endMonth}`;
    return `${first}/${month}/${year}–${last}/${endMonth}/${endYear}`;
  }

  /** Rótulo do eixo no gráfico estreito: o dia da sexta sempre, o mês só na
   * primeira barra e quando muda. Em 390px cada barra tem ~32px e o intervalo
   * `17–19` ocupa a fatia inteira, colando no vizinho; o intervalo completo
   * segue no tooltip e no seletor do detalhe.
   * @param {{start: string, end: string}[]} weekends @returns {string[][]} */
  function weekendAxisParts(weekends) {
    return weekends.map((weekend, index) => {
      const month = weekend.start.slice(5, 7);
      const previous = index > 0 ? weekends[index - 1].start.slice(5, 7) : null;
      const day = String(Number(weekend.start.slice(8, 10)));
      return previous === month ? [day] : [day, _monthAbbr(weekend.start.slice(0, 7))];
    });
  }

  /** Data de referência: dd/mm, com o ano de quatro dígitos só quando difere
   * do ano corrente. @param {string} iso */
  function fullDate(iso) {
    return Fmt.fmtDayMonth(iso);
  }

  /** Intervalo de uma janela ou fim de semana, no formato único. @param {string} from @param {string} to */
  function dateRange(from, to) {
    return Fmt.fmtDateRange(from, to);
  }

  /** Data curta de lista (a mesma regra de ano). @param {string} iso */
  function shortDate(iso) {
    return Fmt.fmtDayMonth(iso);
  }

  /** @param {string} id @param {string} [fallback] */
  function _componentLabel(id, fallback = '') {
    try { return t('money.components.' + id); } catch { return fallback || id; }
  }

  /** Descrição de uma prestação, do dado estruturado ao texto do idioma.
   * O servidor manda `competencia` (AAAA-MM) e `origem`; o texto não é dado.
   * @param {string} competencia @param {string} origem @param {string|null} [account] */
  function installmentLabel(competencia, origem, account) {
    const [year, month] = competencia.split('-');
    const source = origem === 'anterior'
      ? t('money.installmentSource.previous') : t('money.installmentSource.statement');
    return t('money.installment', { month: `${month}/${year}`, source })
      + (account ? ' · ' + account : '');
  }

  /** @param {any} row */
  function statementDescription(row) {
    if (!row.competencia || !row.origem) return row.description;
    return installmentLabel(row.competencia, row.origem);
  }

  /** Lançamentos do custo agrupados pelo mês civil da data, do mais recente ao
   * mais antigo. Dentro do mês a data é curta: o ano já está no grupo.
   * @param {any[]} transactions @param {Map<string, string>} labels */
  function moneyCostMonths(transactions, labels) {
    /** @type {Map<string, any[]>} */
    const byMonth = new Map();
    for (const t of transactions) {
      const key = t.date.slice(0, 7);
      if (!byMonth.has(key)) byMonth.set(key, []);
      byMonth.get(key).push(t);
    }
    return [...byMonth.keys()].sort().reverse().map(key => {
      const rows = byMonth.get(key) || [];
      return {
        key, label: Fmt.monthLabel(key, 'short'),
        countLabel: t('table.month.entries', { count: rows.length }),
        totalLabel: Fmt.fmtBRL(rows.reduce((sum, t) => sum + t.amount, 0)),
        transactions: rows.map(t => ({
          id: t.id, dateLabel: Fmt.fmtDayMonth(t.date, { omitYear: true }),
          description: statementDescription(t),
          detail: (labels.get(t.component) || _componentLabel(t.component)) + ' · ' + t.account,
          amountLabel: Fmt.fmtBRL(t.amount),
        })),
      };
    });
  }

  /** Card "Custo do dinheiro": o backend soma e classifica; aqui só se escreve.
   * A ressalva de cobertura soma prestações pagas sem juros registrados e contas
   * sem contrato/juros separados — cada uma com a sua frase.
   * @param {any} payload */
  function buildMoneyCostView(payload) {
    const labels = new Map((payload.components || []).map(c => [c.id, _componentLabel(c.id, c.label)]));
    const details = payload.installmentsWithoutCostDetails || [];
    // Dado estruturado novo; o texto antigo continua servindo de reserva para
    // payload guardado antes desta correção.
    const installments = details.length
      ? details.map(item => installmentLabel(item.competencia, item.origem, item.account))
      : payload.installmentsWithoutCost || [];
    const loans = payload.loansWithoutSplit || [];
    const note = [
      installments.length ? t('money.installmentsNote', { installments: installments.join(', ') }) : null,
      loans.length ? t('money.loansNote', { loans: loans.join(', ') }) : null,
    ].filter(Boolean).join(' ');
    return {
      totalLabel: Fmt.fmtBRL(payload.total),
      empty: !payload.total,
      windowLabel: dateRange(payload.windowStart, payload.asOf),
      components: (payload.components || []).map(c => ({
        id: c.id, label: _componentLabel(c.id, c.label), totalLabel: Fmt.fmtBRL(c.total), zero: !c.total,
      })),
      count: (payload.transactions || []).length,
      months: moneyCostMonths(payload.transactions || [], labels),
      missingNote: note || null,
      coverageLabel: installments.length + loans.length
        ? t('money.coverage', { count: installments.length + loans.length }) : null,
      nextRefreshAt: payload.nextRefreshAt,
    };
  }

  /** Card "Pagamentos recorrentes" (o mesmo nome do e-mail Executivo). Etiquetas acompanham a descrição: `nova` e
   * `reajuste ±x%` (com de/para/quando no tooltip).
   * @param {any} payload */
  function buildRecurringView(payload) {
    const row = s => {
      const tags = [];
      if (s.isNew) tags.push({ kind: 'new', text: t('recurring.tagNew'), tooltip: t('recurring.tipNew', { date: fullDate(s.since) }) });
      if (s.change) {
        tags.push({
          kind: s.change.ratio > 0 ? 'up' : 'down',
          text: t('recurring.adjustment', {
            sign: s.change.ratio > 0 ? '+' : '−',
            percent: Fmt.fmtPercent(Math.abs(s.change.ratio)),
          }),
          tooltip: t('recurring.change', {
            from: Fmt.fmtBRL(s.change.from), to: Fmt.fmtBRL(s.change.to), since: fullDate(s.change.since),
          }),
        });
      }
      return {
        key: s.key, description: s.description, amountLabel: Fmt.fmtBRL(s.amount), tags,
        detail: [s.category, s.account].filter(Boolean).join(' · '),
        sinceLabel: t('recurring.since', { month: Fmt.monthLabel(s.since.slice(0, 7), 'short') }),
        lastLabel: t('recurring.last', { date: fullDate(s.lastDate) }),
      };
    };
    const active = payload.active || [];
    const stopped = payload.stopped || [];
    return {
      monthlyTotalLabel: Fmt.fmtBRL(payload.monthlyTotal),
      countLabel: t('recurring.count', { count: active.length }),
      active: active.map(row), stopped: stopped.map(row),
      empty: !active.length && !stopped.length,
      nextRefreshAt: payload.nextRefreshAt,
    };
  }

  /** Coluna (0 ou 1) de cada card, para as duas colunas terminarem o mais perto
   * possível. Entre divisões parecidas (até `tolerance` px) vence a que muda menos
   * cards da coluna do assunto (`home`).
   * @param {number[]} heights @param {number[]} home
   * @param {number} gap @param {number} [tolerance] @returns {number[]} */
  function balanceColumns(heights, home, gap, tolerance = 80) {
    const plans = Array.from({ length: 2 ** heights.length }, (_, mask) => {
      const columns = heights.map((_height, i) => (mask >> i) & 1);
      const ends = [0, 1].map(column => heights.reduce(
        (sum, height, i) => (columns[i] === column ? sum + height + gap : sum), 0));
      const moved = columns.filter((column, i) => column !== home[i]).length;
      return { columns, uneven: Math.abs(ends[0] - ends[1]), moved };
    });
    const best = Math.min(...plans.map(plan => plan.uneven));
    return plans.filter(plan => plan.uneven <= best + tolerance)
      .sort((a, b) => a.moved - b.moved || a.uneven - b.uneven)[0].columns;
  }

  /** Card "Compras fora do padrão": as cinco de maior excesso e o resto recolhido.
   * @param {any} payload */
  function buildOutliersView(payload) {
    const items = (payload.items || []).map(item => ({
      id: item.id, dateLabel: shortDate(item.date), description: item.description,
      detail: item.category + ' · ' + item.account, amountLabel: Fmt.fmtBRL(item.amount),
      tags: [{ kind: 'up',
        text: t('outliers.tag', { multiple: Fmt.fmtMultiple(item.ratio), category: item.category }),
        tooltip: t('outliers.tip', { median: Fmt.fmtBRL(item.median) }) }],
    }));
    return {
      countLabel: t('outliers.count', { count: items.length }),
      windowLabel: dateRange(payload.windowStart, payload.asOf),
      top: items.slice(0, 5), rest: items.slice(5), empty: !items.length,
      fixedNote: payload.fixedConfigured ? null : t('outliers.fixedNote'),
      nextRefreshAt: payload.nextRefreshAt,
    };
  }

  /** Card "Dias sem gasto livre": contagens e sequências, sem juízo de cor.
   * @param {any} payload */
  function buildSpendFreeView(payload) {
    const days = n => t('spendfree.days', { count: n });
    const longest = payload.longest || { days: 0 };
    return {
      configured: !!payload.configured,
      hasCategoryIssues: !!payload.categoryIssues?.length,
      leadLabel: t('spendfree.lead', { free: payload.last30.free, days: payload.last30.days }),
      contextLabel: t('spendfree.context', { date: fullDate(payload.lastDay) }),
      rows: [
        { label: t('spendfree.last90', { count: payload.last90.days }),
          value: t('spendfree.ratio', { free: payload.last90.free, days: payload.last90.days }) },
        { label: t('spendfree.longest', { count: payload.last90.days }),
          value: longest.days ? days(longest.days) : t('spendfree.none'),
          tooltip: longest.days ? dateRange(longest.start, longest.end) : '' },
        { label: t('spendfree.current'), value: days(payload.current),
          tooltip: payload.lastSpend ? t('spendfree.lastSpend', { date: fullDate(payload.lastSpend) }) : '' },
      ],
      nextRefreshAt: payload.nextRefreshAt,
    };
  }

  /** Projeção para DOM e canvas; o backend é a fonte dos totais e da janela.
   * @param {any} payload @param {string|null} [selectedStart] */
  function buildWeekendView(payload, selectedStart = null) {
    const axisParts = weekendAxisParts(payload.weekends || []);
    const dayLabels = [t('weekend.days.0'), t('weekend.days.1'), t('weekend.days.2')];
    const weekends = (payload.weekends || []).map((weekend, index) => ({
      ...weekend,
      label: weekendLabel(weekend.start, weekend.end),
      axisParts: axisParts[index],
      fullLabel: dateRange(weekend.start, weekend.end),
      valueReais: weekend.total / 100,
      totalLabel: Fmt.fmtBRL(weekend.total),
      status: weekend.complete ? t('weekend.statusComplete') : t('weekend.statusOngoing'),
      days: weekend.days.map((day, index) => ({
        ...day, label: dayLabels[index],
        dateLabel: Fmt.fmtDayMonth(day.date),
        pending: day.date > payload.asOf,
        totalLabel: Fmt.fmtBRL(day.total),
      })),
      categories: weekend.categories.map(category => ({
        ...category, totalLabel: Fmt.fmtBRL(category.total),
      })),
      transactions: weekend.transactions.map(transaction => ({
        ...transaction, dateLabel: Fmt.fmtDayMonth(transaction.date),
        amountLabel: Fmt.fmtBRL(transaction.amount),
      })),
    }));
    const selected = weekends.find(weekend => weekend.start === selectedStart)
      || weekends.filter(weekend => weekend.complete).at(-1) || weekends.at(-1);
    return {
      weekends, selected,
      configured: payload.configured,
      hasCategoryIssues: !!payload.categoryIssues?.length,
      averageReais: payload.average / 100,
      averageLabel: Fmt.fmtBRL(payload.average),
      subtitle: t('weekend.subtitle', { count: payload.completeCount }),
      windowLabel: weekends.length ? dateRange(weekends[0].start, weekends.at(-1).end) : '',
      asOfLabel: fullDate(payload.asOf),
      nextRefreshAt: payload.nextRefreshAt,
    };
  }

  // ─── Dívida ou Reserva ──────────────────────────────────────────────────────

  /** Razão anual → mensal equivalente. @param {number} annual */
  function monthlyRate(annual) {
    return Math.pow(1 + annual, 1 / 12) - 1;
  }

  /**
   * Divisão de um valor pela escada, na ordem: dentro do passo, item a item;
   * passo de Reserva até o teto dele. "Não antecipar" nunca recebe.
   * @param {any[]} steps @param {number} amount centavos
   * @returns {{steps: Map<string, number>, items: Map<string, number>, reserve: number, left: number}}
   */
  function allocateLadder(steps, amount) {
    const byStep = new Map();
    const byItem = new Map();
    let left = Math.max(0, amount);
    let reserve = 0;
    for (const step of steps) {
      let given = 0;
      if (step.id === 'nao-antecipar') { byStep.set(step.id, 0); continue; }
      if (step.items.length) {
        for (const item of step.items) {
          const part = Math.min(left, item.amount);
          byItem.set(item.id, part);
          left -= part;
          given += part;
        }
      } else {
        given = Math.min(left, step.cap);
        left -= given;
        reserve += given;
      }
      byStep.set(step.id, given);
    }
    return { steps: byStep, items: byItem, reserve, left };
  }

  /** Divisão "só por juro": a ordem de `ranking`, que o servidor já entrega.
   * @param {any[]} ranking @param {number} amount @returns {Map<string, number>} */
  function allocateByRate(ranking, amount) {
    const out = new Map();
    let left = Math.max(0, amount);
    for (const item of ranking) {
      const part = Math.min(left, item.amount);
      out.set(item.id, part);
      left -= part;
    }
    return out;
  }

  /** Juros que deixam de sair por mês: só onde a taxa é conhecida.
   * @param {any[]} items @param {Map<string, number>} alloc */
  function avoidedInterest(items, alloc) {
    return items.reduce((sum, item) => sum + (item.annualRate === null ? 0
      : (alloc.get(item.id) || 0) * monthlyRate(item.annualRate)), 0);
  }

  /** @param {number} value razão @returns {string} */
  function rateLabel(value) {
    return Fmt.fmtPercent(value, 1);
  }

  /** @param {number} annual */
  function _annual(annual) {
    return Fmt.fmtPercent(annual, 1) + '\u00a0' + t('rate.perYear');
  }

  /** @param {number} annual */
  function _monthly(annual) {
    return Fmt.fmtPercent(annual, 1) + '\u00a0' + t('rate.perMonth');
  }

  /** "1,6 mês" · "6 meses". @param {number} balance @param {number} month */
  function monthsLabel(balance, month) {
    const months = month > 0 ? balance / month : 0;
    const value = context.number(months, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const singular = context.locale === 'en' ? months === 1 : months < 2;
    return t(singular ? 'debt.monthsOne' : 'debt.monthsMany', { value });
  }

  /** Competência no meio da frase: "Ago/26" (o mesmo mês curto dos eixos).
   * @param {string|null|undefined} iso */
  function competence(iso) {
    if (!iso) return t('debt.competenceMissing');
    return t('debt.competence', { month: Fmt.monthLabel(iso.slice(0, 7), 'short') });
  }

  /** Linha de taxa de uma dívida, com a fonte. @param {any} item */
  function debtRateText(item) {
    if (item.kind === 'rotativo') {
      const due = t('debt.rate.overdue', { date: Fmt.fmtDayMonth(item.dueDate) });
      if (item.annualRate === null) return due + ' · ' + t('debt.rate.unknownBank');
      return t('debt.rate.revolvingMarket', {
        due, monthly: _monthly(monthlyRate(item.annualRate)), annual: _annual(item.annualRate),
        competence: competence(item.rateRefDate),
      });
    }
    if (item.annualRate === null) {
      return item.kind === 'chequeEspecial'
        ? t('debt.rate.noMeasurement')
        : t('debt.rate.unknownContract');
    }
    if (item.rateSource === 'medido') {
      const rate = t('debt.rate.measured', {
        monthly: _monthly(monthlyRate(item.annualRate)), annual: _annual(item.annualRate),
      });
      const months = (item.rateMonths || []).map((/** @type {string} */ month) => Fmt.monthLabel(month, 'short'));
      return months.length ? rate + t('debt.rate.measuredMonths', { months: months.join(', ') }) : rate;
    }
    return t('debt.rate.source', {
      cet: item.rateSource === 'pluggy' ? t('debt.rate.cet') : '',
      rate: _annual(item.annualRate),
      source: t(item.rateSource === 'pluggy' ? 'debt.rate.openFinance'
        : item.rateSource === 'condicoes' ? 'debt.rate.conditions' : 'debt.rate.statement'),
    });
  }

  /** @param {any} item @param {boolean} [withInstallment] */
  function debtItemView(item, withInstallment = true) {
    const prefix = item.kind === 'chequeEspecial' ? t('debt.item.overdraft')
      : item.kind === 'rotativo' ? t('debt.item.revolving') : '';
    return {
      name: prefix + item.name,
      amountLabel: Fmt.fmtBRL(item.amount),
      rateTooltip: item.rateSource === 'medido' ? t('debt.rate.measuredTooltip') : null,
      detail: debtRateText(item)
        + (withInstallment && item.installment
          ? t('debt.item.payoffFrees', { amount: Fmt.fmtBRL(item.installment) }) : ''),
    };
  }

  /** Campo opcional do passo; catálogo sem a chave vira texto vazio.
   * @param {string} key */
  function optional(key, fallback = '') {
    try { return t(key); } catch { return fallback; }
  }

  /** @param {string} id */
  function stepText(id) {
    const key = 'debt.steps.' + id + '.';
    return {
      title: optional(key + 'title', id),
      done: optional(key + 'done'),
      full: optional(key + 'full'),
      note: optional(key + 'note'),
      empty: optional(key + 'empty'),
      exception: optional(key + 'exception'),
      exceptionText: optional(key + 'exceptionText'),
    };
  }

  /** Barra da Reserva: o que já existe e o que a simulação acrescenta.
   * @param {number} before @param {number} after @param {number} target */
  function reserveMeter(before, after, target) {
    const base = Math.min(before, target);
    return {
      basePct: target > 0 ? base / target * 100 : 0,
      addPct: target > 0 ? (Math.min(after, target) - base) / target * 100 : 0,
      label: t('debt.reserve.label', { amount: Fmt.fmtBRL(Math.min(after, target)), target: Fmt.fmtBRL(target) }),
    };
  }

  /** Estado à direita do título. @param {any} step @param {number} given @param {boolean} simulating @param {boolean} first */
  function stepStatus(step, given, simulating, first) {
    const text = stepText(step.id);
    if (step.id === 'nao-antecipar') return { label: '', kind: null };
    if (step.cap === 0) return { label: text.done || '', kind: 'feito' };
    if (simulating && given > 0) {
      return { label: t('debt.status.receives', {
        amount: Fmt.fmtBRL(given), full: given >= step.cap ? t('debt.status.full', { text: text.full }) : '',
      }), kind: 'recebe' };
    }
    if (simulating) return { label: t('debt.status.doesNotReach'), kind: 'nada' };
    return first ? { label: t('debt.status.now'), kind: 'agora' } : { label: '', kind: null };
  }

  /** "1 mês" · "6 meses". @param {number} count */
  function monthCount(count) {
    return t('debt.monthCount', { count });
  }

  /** @param {any} payload @param {any} step @param {{before: number, after: number}} reserve */
  function reserveMeta(payload, step, reserve) {
    const target = step.reserveTarget;
    const window = monthCount(payload.averageMonths || 3);
    const label = step.id !== 'reserva-minima' ? t('debt.reserve.monthsOfExpense', { months: payload.reserve.targetMonths, window })
      : payload.reserve.minimumBasis === 'fixos' ? t('debt.reserve.fixedAverage') : t('debt.reserve.oneMonth', { window });
    const missing = Math.max(0, target - reserve.after);
    return t('debt.reserve.meta', {
      amount: Fmt.fmtBRL(Math.min(reserve.after, target)), target: Fmt.fmtBRL(target), label,
      missing: missing > 0 ? t('debt.reserve.missing', { amount: Fmt.fmtBRL(missing) }) : '',
    });
  }

  /** Parcelada que subiu para o passo 1 por passar do teto de dívida cara. @param {any} item */
  function isCostlyLoan(item) {
    return item.kind === 'emprestimo' || item.kind === 'consignado';
  }

  /** @param {any} payload @param {any} step */
  function stepNote(payload, step) {
    if (step.id === 'rotativo' && step.items.some(isCostlyLoan)) {
      return t('debt.note.costly', {
        rate: rateLabel(payload.costlyThreshold), perYear: t('rate.perYear'),
      });
    }
    if (step.id === 'nao-antecipar' && payload.reserveYield) {
      return t('debt.note.yield', {
        rate: rateLabel(payload.reserveYield.netAnnual), perYear: t('rate.perYear'),
      });
    }
    return stepText(step.id).note;
  }

  /**
   * Escada para o DOM. `alloc` vem de `allocateLadder` quando a simulação está
   * aberta com valor; sem ela, a escada é a de hoje.
   * @param {any} payload @param {ReturnType<typeof allocateLadder>|null} alloc
   */
  function debtLadderSteps(payload, alloc) {
    const simulating = alloc !== null;
    const firstOpen = payload.steps.find(step => step.cap > 0);
    let running = payload.reserve ? payload.reserve.balance : 0;
    let number = 0;
    return payload.steps.map(step => {
      const given = simulating ? alloc.steps.get(step.id) || 0 : 0;
      const status = stepStatus(step, given, simulating, step === firstOpen);
      const isReserve = !step.items.length && step.id !== 'nao-antecipar' && step.id !== 'rotativo';
      const reserve = { before: running, after: running + (isReserve ? given : 0) };
      if (isReserve) running = reserve.after;
      const text = stepText(step.id);
      const title = step.id === 'reserva-completa'
        ? t('debt.fullReserveTitle', { title: text.title, months: monthCount(payload.reserve.targetMonths) })
        : step.id === 'rotativo' && step.items.some(isCostlyLoan) ? t('debt.costlyTitle') : text.title;
      const costlyText = payload.costlyThreshold
        ? t('debt.costlySuffix', { rate: rateLabel(payload.costlyThreshold), perYear: t('rate.perYear') }) : '';
      return {
        id: step.id,
        num: step.id === 'nao-antecipar' ? null : ++number,
        title,
        status,
        muted: step.id === 'nao-antecipar' || (simulating && status.kind === 'nada'),
        items: step.items.map(item => {
          const view = debtItemView(item, step.id !== 'nao-antecipar');
          return step.id === 'rotativo' && isCostlyLoan(item) ? { ...view, detail: view.detail + costlyText } : view;
        }),
        meter: isReserve ? reserveMeter(reserve.before, reserve.after, step.reserveTarget) : null,
        meta: isReserve ? reserveMeta(payload, step, reserve)
          : step.id === 'rotativo' && !step.items.length ? text.empty : '',
        note: simulating && status.kind === 'nada' ? '' : stepNote(payload, step),
        exception: payload.reserve && text.exception
          ? { title: text.exception, text: text.exceptionText } : null,
      };
    });
  }

  /** Barras de custo anual na ordem "só por juro"; a linha é o rendimento da Reserva.
   * @param {any} payload */
  function debtRateBars(payload) {
    const known = payload.ranking.filter(item => item.annualRate !== null);
    const max = Math.max(0, ...known.map(item => item.annualRate),
      payload.reserveYield ? payload.reserveYield.netAnnual : 0);
    const bars = payload.ranking.map(item => ({
      name: debtItemView(item).name,
      kindLabel: item.kind === 'chequeEspecial' || item.kind === 'rotativo'
        ? t('debt.bars.kindRevolving') : t('debt.bars.kindInstallment'),
      rateLabel: item.annualRate === null ? t('debt.bars.noRate') : rateLabel(item.annualRate),
      widthPct: item.annualRate === null || !max ? 0 : item.annualRate / max * 100,
    }));
    return {
      bars,
      yieldPct: payload.reserveYield && max ? payload.reserveYield.netAnnual / max * 100 : null,
      yieldLabel: payload.reserveYield
        ? t('debt.bars.yield', { rate: _annual(payload.reserveYield.netAnnual) }) : null,
      ariaLabel: t('debt.bars.aria', {
        items: bars.map(bar => t('debt.bars.item', { name: bar.name, rate: bar.rateLabel })).join(', '),
        yield: payload.reserveYield
          ? t('debt.bars.ariaYield', { rate: rateLabel(payload.reserveYield.netAnnual) }) : '',
      }),
    };
  }

  /** @param {string} label @param {number} rec @param {number} pure */
  function compareRow(label, rec, pure) {
    return { label, rec: rec ? Fmt.fmtBRL(rec) : '—', pure: pure ? Fmt.fmtBRL(pure) : '—',
      differs: Math.round(rec) !== Math.round(pure) };
  }

  /** @param {any} payload @param {ReturnType<typeof allocateLadder>} alloc
   * @param {{rec: number, pure: number}} saved @param {Map<string, number>} pure */
  function debtVerdict(payload, alloc, saved, pure) {
    const diff = Math.round(saved.pure - saved.rec);
    // `avoidedInterest` conta a taxa desconhecida como zero. Quando ela recebe
    // valor em qualquer das ordens, a diferença de juros não está toda medida.
    const unknown = payload.ranking.some(item => item.annualRate === null
      && ((alloc.items.get(item.id) || 0) > 0 || (pure.get(item.id) || 0) > 0));
    const caveat = unknown ? t('debt.verdict.unknownRate') : '';
    if (alloc.reserve > 0) {
      const after = payload.reserve.balance + alloc.reserve;
      return t('debt.verdict.reserve', {
        reserve: Fmt.fmtBRL(alloc.reserve),
        whenSaves: diff > 0 ? t('debt.verdict.saves', { amount: Fmt.fmtBRL(diff) }) : t('debt.verdict.instead'),
        months: monthsLabel(after, payload.reserve.month),
      }) + caveat;
    }
    if (diff > 0) {
      return t('debt.verdict.avoids', { amount: Fmt.fmtBRL(diff) }) + caveat;
    }
    if (diff < 0) {
      return t('debt.verdict.more', { amount: Fmt.fmtBRL(-diff) }) + caveat;
    }
    // Mesma estimativa de juros não é mesma distribuição: o valor pode ir para
    // dívidas diferentes e, com taxa desconhecida, o trecho fica fora da conta.
    const moved = payload.ranking.some(item =>
      (alloc.items.get(item.id) || 0) !== (pure.get(item.id) || 0));
    if (!moved && !unknown) return t('debt.verdict.same');
    return t('debt.verdict.sameEstimate') + (moved ? t('debt.verdict.differs') : '') + caveat;
  }

  /** Simulação aberta com valor: resumo, barras e a comparação com a ordem só por juro.
   * @param {any} payload @param {number} amount @param {ReturnType<typeof allocateLadder>} alloc */
  function debtSimulation(payload, amount, alloc) {
    const debts = payload.ranking;
    const pure = allocateByRate(debts, amount);
    const saved = { rec: avoidedInterest(debts, alloc.items), pure: avoidedInterest(debts, pure) };
    const freed = debts.filter(item => item.installment && (alloc.items.get(item.id) || 0) >= item.amount)
      .reduce((sum, item) => sum + item.installment, 0);
    const reserve = payload.reserve;
    const pureLeft = Math.max(0, amount - [...pure.values()].reduce((s, v) => s + v, 0));
    const rows = debts.map(item => compareRow(debtItemView(item).name, alloc.items.get(item.id) || 0, pure.get(item.id) || 0));
    if (reserve) rows.push(compareRow(t('debt.sim.reserve'), alloc.reserve, 0));
    if (alloc.left || pureLeft) rows.push(compareRow(t('debt.sim.noDestination'), alloc.left, pureLeft));
    return {
      caption: t('debt.sim.caption', { amount: Fmt.fmtBRL(amount) }),
      savedLabel: t('debt.sim.saved', { amount: '≈ ' + Fmt.fmtBRL(Math.round(saved.rec)) }),
      freedLabel: freed ? t('debt.sim.freed', { amount: Fmt.fmtBRL(freed) }) : t('debt.sim.freedNone'),
      reserveLabel: reserve ? t('debt.sim.reserveValue', {
        amount: Fmt.fmtBRL(reserve.balance + alloc.reserve),
        months: monthsLabel(reserve.balance + alloc.reserve, reserve.month),
      }) : null,
      leftLabel: alloc.left ? Fmt.fmtBRL(alloc.left) : null,
      rows,
      totals: [
        { label: t('debt.sim.interestSaved'), rec: '≈ ' + Fmt.fmtBRL(Math.round(saved.rec)),
          pure: '≈ ' + Fmt.fmtBRL(Math.round(saved.pure)) },
      ].concat(reserve ? [{ label: t('debt.sim.reserveAfter'),
        rec: monthsLabel(reserve.balance + alloc.reserve, reserve.month),
        pure: monthsLabel(reserve.balance, reserve.month) }] : []),
      verdict: debtVerdict(payload, alloc, saved, pure),
      // O que a simulação manda para empréstimos: a Projeção mostra o efeito dia a dia.
      impact: debts.filter(item => (item.kind === 'emprestimo' || item.kind === 'consignado')
        && (alloc.items.get(item.id) || 0) > 0).map(item => ({ debtId: item.id, amount: alloc.items.get(item.id) })),
      ...debtRateBars(payload),
    };
  }

  // ─── Dívida ou Reserva · "Como é calculado" ─────────────────────────────────

  /** @param {number} annual @returns {string} */
  function monthlyRateLabel(annual) {
    return Fmt.fmtPercent(monthlyRate(annual), 2) + '\u00a0' + t('rate.perMonth');
  }

  /** @param {any} payload */
  function methodOrder(payload) {
    const reserve = payload.reserve;
    const months = payload.averageMonths || 3;
    const minimum = !reserve ? null : reserve.minimumBasis === 'fixos'
      ? t('debt.method.order.minimumFixed', { months, amount: Fmt.fmtBRL(reserve.minimum) })
      : t('debt.method.order.minimumOneMonth', { window: monthCount(months), amount: Fmt.fmtBRL(reserve.minimum) });
    const items = [t('debt.method.order.revolving')];
    if (reserve) items.push(t('debt.method.order.minimumReserve', { minimum }));
    items.push(t('debt.method.order.loans'));
    if (reserve) {
      items.push(t('debt.method.order.fullReserve', {
        months: reserve.targetMonths, window: monthCount(months), amount: Fmt.fmtBRL(reserve.target),
      }));
    }
    items.push(t(reserve ? 'debt.method.order.payroll' : 'debt.method.order.payrollNoReserve'));
    items.push(t('debt.method.order.never'));
    return { title: t('debt.method.order.title'), paragraphs: [t('debt.method.order.intro')], items, ordered: true };
  }

  /** @param {any} payload */
  function methodThreshold(payload) {
    const title = t('debt.method.threshold.title');
    const rule = (payload.reserve ? '' : t('debt.method.threshold.ruleNoReserve')) + t('debt.method.threshold.rule');
    if (!payload.emergencyRate || !payload.costlyThreshold) {
      return { title, paragraphs: [rule,
        t(payload.reserve ? 'debt.method.threshold.noRate' : 'debt.method.threshold.noRateNoReserve')] };
    }
    const net = payload.reserveYield ? payload.reserveYield.netAnnual : 0;
    const gain = Math.round(100000 * (monthlyRate(payload.costlyThreshold) - monthlyRate(net)));
    return { title, paragraphs: [
      rule,
      t('debt.method.threshold.rate', {
        emergency: monthlyRateLabel(payload.emergencyRate),
        net: monthlyRateLabel(net),
        costly: monthlyRateLabel(payload.costlyThreshold),
        annual: Fmt.fmtPercent(payload.costlyThreshold, 1),
      }),
      t('debt.method.threshold.gain', { amount: Fmt.fmtBRL(gain) }),
      t('debt.method.threshold.conservative'),
    ] };
  }

  /** @param {any} payload */
  function methodSources(payload) {
    const items = [
      t('debt.method.sources.overdraft', { months: payload.rateWindowMonths || 3 }),
      t('debt.method.sources.loan'),
      t('debt.method.sources.revolving'),
    ];
    if (payload.reserveYield) {
      items.push(t('debt.method.sources.yield', {
        date: Fmt.fmtDateFull(payload.reserveYield.refDate),
        cdi: _annual(payload.reserveYield.cdiAnnual),
        tax: Fmt.fmtPercent(payload.incomeTax ?? 0.15, 1),
        net: _annual(payload.reserveYield.netAnnual),
      }));
    } else {
      items.push(t('debt.method.sources.noYield'));
    }
    items.push(t('debt.method.sources.compound'));
    return { title: t('debt.method.sources.title'), paragraphs: [], items, ordered: false };
  }

  /** @returns {{title: string, paragraphs: string[]}} */
  function methodSimulation() {
    return { title: t('debt.method.simulation.title'), paragraphs: [
      t('debt.method.simulation.first'), t('debt.method.simulation.second'),
    ] };
  }

  /** "Como é calculado" do card Dívida ou Reserva, por seção. @param {any} payload */
  function buildDebtReserveMethod(payload) {
    return [methodOrder(payload), methodThreshold(payload), methodSources(payload), methodSimulation()]
      .map(section => ({ items: [], ordered: false, ...section }));
  }

  /** Valor digitado (reais inteiros) → centavos. A parte decimal é descartada
   * no separador do idioma (vírgula em pt, ponto em en) e o separador de milhar
   * do outro idioma não vira dígito: `1.234,56` e `1,234.56` valem R$ 1.234,00.
   * Valor negativo não é antecipação e vira zero. @param {string} text */
  function parseSimAmount(text) {
    const raw = String(text || '').trim();
    if (raw.startsWith('-')) return 0;
    const decimal = context.locale === 'en' ? '.' : ',';
    const digits = raw.split(decimal)[0].replace(/\D/g, '').slice(0, 9);
    return digits ? Number(digits) * 100 : 0;
  }

  /** Card "Dívida ou Reserva". `sim` é o estado da simulação no navegador.
   * @param {any} payload @param {{open: boolean, amount: number}} [sim] */
  function buildDebtReserveView(payload, sim) {
    const state = sim || { open: false, amount: 0 };
    const simulating = state.open && state.amount > 0;
    const alloc = simulating ? allocateLadder(payload.steps, state.amount) : null;
    const hasDebt = payload.ranking.length > 0;
    return {
      empty: !hasDebt && (!payload.reserve || payload.steps.every(step => step.cap === 0)),
      reserveMissing: !payload.reserve,
      steps: debtLadderSteps(payload, alloc),
      simulating,
      amountText: state.amount ? context.number(state.amount / 100) : '',
      chips: [100000, 500000, 1000000, 3000000].map(value => ({
        value, label: 'R$ ' + context.number(value / 100), selected: value === state.amount,
      })),
      sim: simulating && alloc ? debtSimulation(payload, state.amount, alloc) : null,
      nextRefreshAt: payload.nextRefreshAt,
    };
  }

  return {
    buildWeekendView, weekendAxisParts, buildMoneyCostView, buildRecurringView, buildOutliersView, buildSpendFreeView,
    balanceColumns,
    buildDebtReserveView, buildDebtReserveMethod, allocateLadder, allocateByRate, parseSimAmount, monthlyRate,
    createForLocale: localeContext => factory(localeContext.fmt || baseFmt.createForLocale(localeContext), localeContext),
  };
}));
