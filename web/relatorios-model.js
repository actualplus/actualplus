/* relatorios-model.js — regras puras de apresentação da página Relatórios. */
(function (root, factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (root).Locale;
  const TooltipBlocks = typeof module === 'object' && module.exports
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (root).TooltipBlocks;
  const api = factory(context, TooltipBlocks);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).RelatoriosModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(context, TooltipBlocks) {
  'use strict';
  const t = (key, params = {}) => context.t('relatorios:' + key, params);
  const f = context.fmt;
  const label = month => month && month.month
    ? f.monthLabel(month.month, 'short') : String(month?.label || '');

  /**
   * Resolve a quantidade descrita no rótulo da janela. Payload novo carrega a
   * fonte canônica do backend; cache SWR legado não carrega `windowMonths`,
   * portanto sua única afirmação honesta é a quantidade de meses recebida.
   * @param {any} payload
   * @returns {number}
   */
  function resolveWindowMonths(payload) {
    if (Number.isInteger(payload?.windowMonths) && payload.windowMonths > 0) {
      return payload.windowMonths;
    }
    return Array.isArray(payload?.meses) ? payload.meses.length : 0;
  }

  /** @param {number} count @returns {string} */
  function windowLabel(count) {
    if (count <= 0) return t('window.none');
    return t('window.label', { count });
  }

  /**
   * Concentra a interpretação do contrato mensal. Somente `hasData:false`
   * explícito cria lacuna; a ausência do campo mantém payloads legados válidos.
   * @param {any} month
   */
  function shapeMonth(month, aggregateAvailable) {
    const source = month || {};
    // Um snapshot mensal que falha não pode apagar o orçado dos demais meses;
    // o agregado só vale para o mês que não traz a própria disponibilidade.
    const budgetAvailable = source.budgetSemantics?.available ?? aggregateAvailable;
    const hasReportData = source.hasData !== false;
    if (!hasReportData) {
      return {
        ...source,
        hasReportData,
        incomeTotalReais: null,
        expenseReais: null,
        savingsRateValue: null,
        savingsRateTargetValue: null,
        incomeRecurringReais: null,
        incomeVariableReais: null,
        recurringAverageReais: null,
        budgetComparison: null,
      };
    }

    const incomeTotalReais = (source.incomeTotal ?? source.incomeEffective ?? 0) / 100;
    // A Despesa da barra é a MESMA da grade logo abaixo (`totalExpenses`).
    // Somar os aportes aqui dava dois números para "Despesa" na mesma página
    // (ex.: R$ 5.200,00 na barra, R$ 5.000,00 na grade). Aporte é
    // transferência e tem linha própria na grade.
    const expenseReais = (source.totalExpenses ?? 0) / 100;
    const fixedBudgeted = source.fixedBudgeted ?? 0;
    const guiltFreeBudgeted = source.guiltFreeBudgeted ?? 0;
    const fixedBudgetSpent = source.fixedBudgetSpent ?? source.fixedSpent ?? 0;
    const guiltFreeSpent = source.guiltFreeSpent ?? 0;
    const otherSpent = source.otherSpent ?? 0;
    const budgeted = fixedBudgeted + guiltFreeBudgeted;
    const spent = fixedBudgetSpent + guiltFreeSpent + otherSpent;

    return {
      ...source,
      label: label(source),
      hasReportData,
      incomeTotalReais,
      expenseReais,
      savingsRateValue: source.savingsRate ?? null,
      savingsRateTargetValue: typeof source.savingsRateTarget === 'number'
        ? source.savingsRateTarget : 0,
      incomeRecurringReais: (source.incomeRecurring ?? 0) / 100,
      incomeVariableReais: (source.incomeVariable ?? 0) / 100,
      recurringAverageReais: null,
      // Orçamento Envelope sem snapshot: o realizado é fato, o orçado não existe.
      // Tratá-lo como 0 pintaria o gasto inteiro como estouro.
      budgetComparison: budgetAvailable === false
        ? { budgeted: null, spent, delta: null }
        : { budgeted, spent, delta: spent - budgeted },
    };
  }

  /**
   * Interface única entre o payload HTTP e os renderers de Relatórios.
   * @param {any} payload
   */
  function buildHistoryView(payload) {
    const months = (Array.isArray(payload?.meses) ? payload.meses : [])
      .map(month => shapeMonth(month, payload?.budgetSemantics?.available));
    const windowMonths = resolveWindowMonths(payload);
    const recurringValues = months
      .map(month => month.incomeRecurringReais)
      .filter(value => value !== null);
    const recurringAverageReais = recurringValues.length
      ? recurringValues.reduce((sum, value) => sum + value, 0) / recurringValues.length
      : 0;

    return {
      windowMonths,
      windowLabel: windowLabel(windowMonths),
      months: months.map(month => ({
        ...month,
        recurringAverageReais: month.hasReportData ? recurringAverageReais : null,
      })),
    };
  }

  var TRANSFER_COLOR_TOKENS = Object.freeze({
    '📈 Investimentos': '--seg-inv',
    '🐷 Reserva': '--seg-res',
    '🔁 Empréstimos': '--seg-fixos',
    '⚠️ Transferência': '--seg-free',
  });
  var TRANSFER_FALLBACK_TOKENS = Object.freeze(['--seg-fixos', '--seg-free']);

  /** @param {string} name @returns {string} */
  function transferColorToken(name) {
    if (TRANSFER_COLOR_TOKENS[name]) return TRANSFER_COLOR_TOKENS[name];
    var hash = 0;
    for (var i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    return TRANSFER_FALLBACK_TOKENS[hash % TRANSFER_FALLBACK_TOKENS.length];
  }

  /**
   * Deriva a única leitura de transferências usada por gráfico, resumo e
   * detalhe. A página recebe valores prontos e apenas monta o DOM/Chart.js.
   * `value` é o líquido (crédito − débito) da categoria; `bothWays` diz se ela
   * teve os dois sentidos no mês, quando o líquido sozinho esconde o que entrou.
   * @param {Array<{month?:string,label:string,
   *   byCategory?:Record<string,{credit:number, debit:number}>}>} xfers
   */
  function buildTransferView(xfers) {
    var names = Array.from(new Set((xfers || []).flatMap(function (month) {
      return Object.keys(month.byCategory || {});
    }))).sort();
    var months = (xfers || []).map(function (month) {
      var byCategory = month.byCategory || {};
      var movements = names.flatMap(function (name) {
        if (!Object.hasOwn(byCategory, name)) return [];
        var flow = byCategory[name];
        if (!flow || (flow.credit === 0 && flow.debit === 0)) return [];
        return [{
          name: name,
          value: flow.credit - flow.debit,
          credit: flow.credit,
          debit: flow.debit,
          bothWays: flow.credit > 0 && flow.debit > 0,
        }];
      });
      var entry = {
        label: label(month),
        net: movements.reduce(function (sum, movement) { return sum + movement.value; }, 0),
        movements: movements,
      };
      if (month.month) entry.month = month.month;
      return entry;
    });
    return {
      months: months,
      categories: names.map(function (name) {
        return { name: name, colorToken: transferColorToken(name) };
      }),
      emptyLabels: months.filter(function (month) {
        return month.movements.length === 0;
      }).map(function (month) { return month.label; }),
    };
  }

  // ─── TOOLTIPS EM BLOCOS ───────────────────────────────────────────────────
  // Composição (o que entra), resultado (o número) e notas (o que fica fora,
  // indisponível ou é referência). O helper descarta só linha ausente: zero
  // continua e vira "R$ 0,00"; indisponível é sempre texto, nunca zero.

  /** @param {{composition?: any[], result?: any[], notes?: any[]}} o @returns {string} */
  function tip(o) {
    return TooltipBlocks.tooltipText(o);
  }

  /** @param {unknown} value @returns {number|null} */
  function _num(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  /** Mês sem dado explícito é lacuna; ausência do campo mantém payload legado. */
  function _hasData(month) {
    return month?.hasReportData !== false && month?.hasData !== false;
  }

  /** @param {any[]} months @returns {string} */
  function rangeLabel(months) {
    var labels = (months || []).map(label).filter(Boolean);
    if (!labels.length) return '';
    if (labels.length === 1) return labels[0];
    return labels[0] + '–' + labels[labels.length - 1];
  }

  /**
   * Período dos meses que entram no número, no mês curto do cabeçalho:
   * "Jan–Nov/26" (mesmo ano), "Nov/25–Out/26" (entre anos) ou "Nov/26".
   * Sem `month` (cache legado), cai nos rótulos recebidos.
   * @param {any[]} months @returns {string}
   */
  function periodLabel(months) {
    var list = months || [];
    var keys = list.map(function (month) { return month && month.month; }).filter(Boolean);
    if (keys.length) {
      return f.monthRange(keys).replace(/(^|–)([a-z])/g, function (_, sep, letter) {
        return sep + letter.toUpperCase();
      });
    }
    var labels = list.map(label).filter(Boolean);
    if (!labels.length) return '';
    return labels.length === 1 ? labels[0] : labels[0] + '–' + labels[labels.length - 1];
  }

  /** @param {any[]} values @returns {number|null} */
  function _sum(values) {
    return values.length ? values.reduce(function (sum, value) { return sum + value; }, 0) : null;
  }

  /** @param {number} available @param {number} total @returns {string|null} */
  function _coverage(available, total) {
    return available > 0 && available < total
      ? t('tip.coverage', { count: available, total: total }) : null;
  }

  /** Dinheiro em centavos, com sinal canônico. @param {number} cents */
  function _money(cents) {
    return f.fmtSigned(cents);
  }

  /** Percentual inteiro já em pontos (20 → "20%"). @param {number} value */
  function _percent(value) {
    return f.fmtPercent(value / 100, 0);
  }

  /** Razão (0.2 → "20%"). @param {number} ratio */
  function _ratioPercent(ratio) {
    return f.fmtPercent(ratio, 0);
  }

  /** Receita-base em centavos: o denominador dos percentuais. */
  function _incomeCents(month) {
    return _num(month?.incomeEffective);
  }

  /** Receita do mês inteiro em centavos; payload antigo cai na receita-base. */
  function _totalIncomeCents(month) {
    return _num(month?.incomeTotal) ?? _incomeCents(month);
  }

  /** Despesa completa em centavos: `totalExpenses` ou a versão em reais. */
  function _expenseCents(month) {
    var cents = _num(month?.totalExpenses);
    if (cents != null) return cents;
    var reais = _num(month?.expenseReais);
    return reais == null ? null : Math.round(reais * 100);
  }

  /** Taxa com a poupança do holerite do mês (holerite importado); sem holerite, null. */
  function _payrollRate(month) {
    var p = month?.savingsRateWithPayroll;
    return p && _num(p.rate) != null ? p : null;
  }

  /** Taxa de aporte exibida no mês; mês sem dado não vale zero. */
  function _savingsRate(month) {
    if (!_hasData(month)) return null;
    var value = _num(month?.savingsRateValue);
    return value == null ? _num(month?.savingsRate) : value;
  }

  /**
   * Manchete: o que a taxa média mede, o que entra e o que fica de fora, sem
   * repetir a taxa exibida nem listar as somas do período. A média com o
   * holerite entra só quando há mês com holerite.
   * @param {{windowMonths?: number, months?: any[]}} o
   */
  function historyTip(o) {
    var months = o.months || [];
    var valid = months.filter(function (month) { return _savingsRate(month) != null; });
    if (!valid.length) return t('head.tip.noMonths');
    var payrollMonths = valid.filter(_payrollRate);
    var payrollAverage = payrollMonths.length
      ? Math.round(payrollMonths.reduce(function (sum, month) { return sum + _payrollRate(month).rate; }, 0) / payrollMonths.length)
      : null;
    var parts = [
      t('head.tip.savings'),
      payrollAverage == null
        ? t('head.tip.savingsNoPayroll')
        : payrollMonths.length < valid.length
          ? t('head.tip.savingsWithPayrollPart', {
            percent: _percent(payrollAverage), count: payrollMonths.length,
          })
          : t('head.tip.savingsWithPayroll', { percent: _percent(payrollAverage) }),
      t('head.tip.savingsTarget'),
    ];
    var coverage = _coverage(valid.length, months.length);
    if (coverage) parts.push(coverage);
    return parts.join(' ');
  }

  /**
   * Caixa no fechamento: escopo medido e período; fechamento no resultado; a
   * âncora da Projeção nas notas. Último mês sem medição não é fim da janela.
   * @param {{saldos?: any[]}} o
   */
  function cashCardTip(o) {
    var saldos = o.saldos || [];
    var last = saldos.length ? saldos[saldos.length - 1] : null;
    var lastValue = last ? _num(last.saldo) : null;
    var endUnavailable = !!last && lastValue == null;
    var period = rangeLabel(saldos);
    return tip({
      composition: [
        period ? t('tip.period', { period: period }) : null,
        t('tips.cash.scope'),
      ],
      result: lastValue == null ? [] : [t('tips.cash.closing', {
        month: label(last), amount: _money(lastValue),
      })],
      notes: [
        endUnavailable ? t('tips.cash.endUnavailable') : null,
        !endUnavailable && lastValue != null ? t('tips.cash.anchor') : null,
        saldos.length ? null : t('tips.cash.noData'),
      ],
    });
  }

  /**
   * Receita × Despesa: explica o que entra e o que fica de fora, sem listar os
   * valores que o gráfico já mostra. Cobertura e indisponibilidade continuam
   * nas notas.
   * @param {{months?: any[]}} o
   */
  function receitaDespesaTip(o) {
    var all = o.months || [];
    var covered = all.filter(_hasData);
    var pairs = covered.filter(function (month) {
      return _totalIncomeCents(month) != null && _expenseCents(month) != null;
    });
    return tip({
      composition: [t('tips.rd.scope')],
      notes: [
        t('tips.rd.notes'),
        t('tips.rd.reconcile'),
        pairs.length ? null : t('tips.rd.unavailable'),
        _coverage(pairs.length, all.length),
      ],
    });
  }

  /**
   * Patrimônio: fotografia mensal e escopo na composição; patrimônio final e
   * variação no resultado. Fim nulo derruba os dois, nunca vira zero.
   * @param {{history?: Record<string, number|null>}} o
   */
  function netWorthTip(o) {
    var history = o.history || {};
    var months = Object.keys(history).sort().map(function (month) {
      return { month: month, label: f.monthLabel(month, 'short'), value: history[month] };
    });
    var first = months.length ? months[0] : null;
    var last = months.length ? months[months.length - 1] : null;
    var lastValue = last ? _num(last.value) : null;
    var firstValue = first ? _num(first.value) : null;
    var endUnavailable = !!last && lastValue == null;
    var variation = !endUnavailable && firstValue != null && lastValue != null
      ? lastValue - firstValue : null;
    var period = rangeLabel(months);
    return tip({
      composition: [
        period ? t('tip.period', { period: period }) : null,
        t('tips.nw.snapshot'),
        f.NET_WORTH_SCOPE,
        context.t('common:netWorthUsdSince'),
      ],
      result: [
        lastValue == null ? null : t('tips.nw.result', { amount: _money(lastValue) }),
        variation == null ? null : t('tips.nw.variation', { amount: _money(variation) }),
      ],
      notes: [
        endUnavailable ? t('tips.nw.endUnavailable') : null,
        months.length ? null : t('tips.nw.noData'),
      ],
    });
  }

  /**
   * Termos da taxa com o holerite. A previdência extraordinária tem linha própria, então sai dos
   * aportes exibidos; a base inclui a de todos os holerites extraordinários do mês.
   * @param {any} payroll @param {number} extra centavos
   */
  function _payrollSavingsLines(payroll, extra) {
    var patrocinadora = _num(payroll.patrocinadora) ?? 0;
    var extraBase = _num(payroll.extraordinaria) ?? 0;
    return [
      t('tips.savings.payrollContrib', { amount: _money(payroll.aportes - extra) }),
      patrocinadora > 0 ? t('tips.savings.payrollEmployer', { amount: _money(patrocinadora) }) : null,
      t('tips.savings.payrollFgts', { amount: _money(payroll.fgts) }),
      t(extraBase > 0 ? 'tips.savings.payrollBaseExtraordinary' : 'tips.savings.payrollBase',
        { amount: _money(payroll.base + patrocinadora + payroll.fgts + extraBase) }),
    ];
  }

  /**
   * Taxa de aporte: mês com dado, aportes e receita antes do percentual; a meta
   * do mês nas notas. O último mês nulo não é usado como fim da janela.
   * @param {{months?: any[]}} o
   */
  function savingsCardTip(o) {
    var all = o.months || [];
    var covered = all.filter(_hasData);
    var valid = covered.filter(function (month) { return _savingsRate(month) != null; });
    var last = valid.length ? valid[valid.length - 1] : null;
    var lastWindow = covered.length ? covered[covered.length - 1] : null;
    var income = last ? _incomeCents(last) : null;
    var contribution = _contributionCents(last);
    var rate = last ? _savingsRate(last) : null;
    var target = last ? _num(last.savingsRateTargetValue) : null;
    if (target == null && last) target = _num(last.savingsRateTarget);
    var partial = last && lastWindow && last !== lastWindow;
    var payroll = last ? _payrollRate(last) : null;
    var extra = _num(last?.previdenciaExtraordinaria) ?? 0;
    var pension = _num(last?.previdenciaEmFolha) ?? 0;
    return tip({
      composition: [
        rangeLabel(covered) ? t('tip.period', { period: rangeLabel(covered) }) : null,
        t('tips.savings.method'),
        last ? t('tips.savings.month', { month: label(last) }) : null,
        contribution == null ? null : t('tips.savings.contrib', { amount: _money(contribution) }),
        pension > 0 ? t('tips.savings.payrollPension', { amount: _money(pension) }) : null,
        extra > 0 ? t('tips.savings.extraordinary', { amount: _money(extra) }) : null,
        income == null ? null : t('tips.savings.income', { amount: _money(income) }),
      ].concat(payroll ? _payrollSavingsLines(payroll, extra) : []),
      result: (rate == null ? [] : [t('tips.savings.result', { percent: _percent(rate) })])
        .concat(payroll ? [t('tips.savings.payrollResult', { percent: _percent(payroll.rate) })] : []),
      notes: [
        target == null ? null : t('tips.savings.target', { target: _percent(target) }),
        rate == null ? t('tips.savings.unavailable') : null,
        partial ? t('tip.partialLast') : null,
        valid.length ? null : t('tips.savings.noMonths'),
      ],
    });
  }

  /**
   * Orçado × Realizado: diz o que entra em cada lado e como o mês sem
   * orçamento conta, sem repetir os valores e o Δ que a tabela já mostra.
   * @param {{months?: any[]}} o
   */
  function budgetCardTip(o) {
    var all = o.months || [];
    var covered = all.filter(_hasData);
    var rows = covered.filter(function (month) {
      var bc = month.budgetComparison;
      return bc && _num(bc.spent) != null && _num(bc.budgeted) != null;
    });
    return tip({
      composition: [
        t('tips.budget.realizedParts'),
        t('tips.budget.budgetedParts'),
      ],
      notes: [
        t('tips.budget.notes'),
        covered.some(month => month.fixedBudgetSpent != null && month.fixedBudgetSpent !== month.fixedSpent)
          ? t('tips.budget.payroll') : null,
        rows.length ? null : t('tips.budget.unavailable'),
        _coverage(rows.length, all.length),
      ],
    });
  }

  /**
   * Rigidez: mês com dado, Fixos e receita-base na composição; razão no
   * resultado; teto e último mês sem dado nas notas.
   * @param {{months?: any[], fixedRatioMax?: number|null}} o
   */
  function rigidityCardTip(o) {
    var all = o.months || [];
    var covered = all.filter(_hasData);
    var valid = covered.filter(function (month) { return _num(month.fixedRatioPct) != null; });
    var last = valid.length ? valid[valid.length - 1] : null;
    var lastWindow = covered.length ? covered[covered.length - 1] : null;
    var fixed = last ? _num(last.fixedSpent) : null;
    var income = last ? _incomeCents(last) : null;
    var rate = last ? _num(last.fixedRatioPct) : null;
    var cap = _num(o.fixedRatioMax);
    var partial = last && lastWindow && last !== lastWindow;
    return tip({
      composition: [
        rangeLabel(covered) ? t('tip.period', { period: rangeLabel(covered) }) : null,
        last ? t('tips.rigidity.month', { month: label(last) }) : null,
        fixed == null ? null : t('tips.rigidity.fixed', { amount: _money(fixed) }),
        income == null ? null : t('tips.rigidity.income', { amount: _money(income) }),
      ],
      result: rate == null ? [] : [t('tips.rigidity.result', { percent: _percent(rate) })],
      notes: [
        cap == null ? null : t('tips.rigidity.cap', { target: _percent(cap * 100) }),
        t('tips.rigidity.notes'),
        rate == null ? t('tips.rigidity.unavailable') : null,
        partial ? t('tip.partialLast') : null,
        valid.length ? null : t('tips.rigidity.noMonths'),
      ],
    });
  }

  /**
   * Receita recorrente × variável: parcelas do período na composição; total no
   * resultado; a média da janela e as lacunas nas notas.
   * @param {{months?: any[]}} o
   */
  function incomeMixTip(o) {
    var all = o.months || [];
    var covered = all.filter(_hasData);
    var rows = covered.map(function (month) {
      var recurring = _num(month.incomeRecurringReais);
      var variable = _num(month.incomeVariableReais);
      return {
        recurring: recurring == null ? _num(month.incomeRecurring) : Math.round(recurring * 100),
        variable: variable == null ? _num(month.incomeVariable) : Math.round(variable * 100),
      };
    }).filter(function (row) {
      return row.recurring != null && row.variable != null;
    });
    var recurring = _sum(rows.map(function (row) { return row.recurring; }));
    var variable = _sum(rows.map(function (row) { return row.variable; }));
    var total = recurring == null || variable == null ? null : recurring + variable;
    return tip({
      composition: [
        rangeLabel(covered) ? t('tip.period', { period: rangeLabel(covered) }) : null,
        recurring == null ? null : t('tips.mix.recurring', { amount: _money(recurring) }),
        variable == null ? null : t('tips.mix.variable', { amount: _money(variable) }),
      ],
      result: total == null ? [] : [t('tips.mix.result', { amount: _money(total) })],
      notes: [
        t('tips.mix.notes'),
        total == null ? t('tips.mix.unavailable') : null,
        _coverage(rows.length, all.length),
      ],
    });
  }

  /**
   * Transferências: entradas e saídas do período na composição; líquido no
   * resultado; a identidade de reconciliação com o Caixa nas notas.
   * @param {{xfers?: any[]}} o
   */
  function transfersCardTip(o) {
    var xfers = o.xfers || [];
    var months = xfers.map(function (month) { return { month: month.month, label: month.label }; });
    var credit = 0;
    var debit = 0;
    var movements = 0;
    xfers.forEach(function (month) {
      Object.values(month.byCategory || {}).forEach(function (flow) {
        var c = _num(flow?.credit) || 0;
        var d = _num(flow?.debit) || 0;
        credit += c;
        debit += d;
        if (c !== 0 || d !== 0) movements += 1;
      });
    });
    var net = credit - debit;
    return tip({
      composition: [
        rangeLabel(months) ? t('tip.period', { period: rangeLabel(months) }) : null,
        t('tips.xfers.scope'),
        t('tips.xfers.in', { amount: _money(credit) }),
        t('tips.xfers.out', { amount: _money(debit) }),
      ],
      result: xfers.length ? [t('tips.xfers.result', { amount: _money(net) })] : [],
      notes: [
        t('tips.xfers.notes'),
        t('tips.xfers.assets'),
        xfers.length && movements === 0 ? t('tips.xfers.noData') : null,
        xfers.length ? null : t('tips.xfers.noData'),
      ],
    });
  }

  /**
   * Concentração: janela, universo e acumulados na composição; metade e as 10
   * maiores no resultado; o método nas notas.
   * @param {{conc?: any|null}} o
   */
  function concentrationTip(o) {
    var conc = o.conc;
    if (!conc) return tip({ notes: [t('tips.conc.noData')] });
    var totalTxns = _num(conc.totalTxns);
    var totalCents = _num(conc.totalCents);
    var n50 = _num(conc.n50);
    var n50Share = _num(conc.n50Share);
    if (n50Share == null && n50 != null && totalTxns) n50Share = n50 / totalTxns;
    var top10Share = _num(conc.top10Share);
    return tip({
      composition: [
        windowLabel(conc.windowMonths || 0),
        t('tips.conc.universe'),
        totalTxns == null ? null : t('tips.conc.total', { count: totalTxns }),
        totalCents == null ? null : t('tips.conc.amount', { amount: _money(totalCents) }),
      ],
      result: [
        n50 == null || n50Share == null ? null : t('tips.conc.result', {
          count: n50, percent: _ratioPercent(n50Share),
        }),
        top10Share == null ? null : t('tips.conc.top10', { percent: _ratioPercent(top10Share) }),
      ],
      notes: [t('tips.conc.notes')],
    });
  }

  /**
   * Tendência da rigidez: amostra e método na composição; inclinação no
   * resultado; a leitura do creep nas notas.
   * @param {{tendencia?: any|null}} o
   */
  function trendTip(o) {
    var tendencia = o.tendencia;
    var onFixed = !!tendencia?.fixed;
    var trend = tendencia?.fixed || tendencia?.operational;
    var slope = _num(trend?.slopePerMonth);
    if (!tendencia || slope == null) return tip({ notes: [t('tips.trend.unavailable')] });
    return tip({
      composition: [
        t('tips.trend.sample', { count: tendencia.monthsUsed }),
        t('tips.trend.method', {
          scope: onFixed ? t('chart.trendScopeFixed') : t('chart.trendScopeSpend'),
        }),
      ],
      result: [t('tips.trend.result', { slope: f.fmtSigned(slope, { plus: true }) })],
      notes: [t('tips.trend.notes')],
    });
  }

  // ─── LINHAS DA GRADE ──────────────────────────────────────────────────────
  // Rótulos de linha são a explicação da conta, não um número: composição com
  // as parcelas, resultado com o que a linha entrega e notas com o perímetro.

  function gradeIncomeTip() {
    return tip({
      composition: [t('tips.grade.income.parts')],
      result: [t('tips.grade.income.result')],
      notes: [t('tips.grade.income.notes')],
    });
  }

  /** @param {string} labelKey da linha; as extraordinárias líquidas de tributos (`net13`,
   * `netVacation`…) dividem o texto */
  function gradeIncomeSourceTip(labelKey) {
    if (labelKey !== 'net' && labelKey.startsWith('net')) labelKey = 'netExtraordinary';
    return tip({
      composition: [t('tips.grade.' + labelKey + '.parts')],
      result: [t('tips.grade.' + labelKey + '.result')],
      notes: [t('tips.grade.' + labelKey + '.notes')],
    });
  }

  function gradeDeductionsTip() {
    return tip({
      composition: [t('tips.grade.deductions.parts')],
      result: [t('tips.grade.deductions.result')],
      notes: [t('tips.grade.deductions.notes')],
    });
  }

  function gradeTotalExpensesTip() {
    return tip({
      composition: [t('tips.grade.totalExpenses.parts')],
      result: [t('tips.grade.totalExpenses.result')],
      notes: [t('tips.grade.totalExpenses.notes')],
    });
  }

  function gradeContributionsTip() {
    return tip({
      composition: [t('tips.grade.contributions.parts')],
      result: [t('tips.grade.contributions.result')],
      notes: [t('tips.grade.contributions.notes')],
    });
  }

  /** @param {{envelope?: boolean}} [o] */
  function gradeNotAllocatedTip(o) {
    return tip({
      composition: [t('tips.grade.notAllocated.parts')],
      result: [t('tips.grade.notAllocated.result')],
      notes: [
        t('tips.grade.notAllocated.notes'),
        o?.envelope ? t('tips.grade.notAllocated.envelope') : null,
      ],
    });
  }

  /** @param {boolean} [partial] algum mês sem as partes separadas */
  function gradeOtherTransfersTip(partial) {
    return tip({
      composition: [t('tips.grade.otherTransfers.parts')],
      result: [t('tips.grade.otherTransfers.result')],
      notes: [t('tips.grade.otherTransfers.notes'),
        partial ? t('tips.grade.otherTransfers.partial') : null],
    });
  }

  function gradeCashClosingTip() {
    return tip({
      composition: [t('tips.grade.cashClosing.parts')],
      result: [t('tips.grade.cashClosing.result')],
      notes: [t('tips.grade.cashClosing.notes')],
    });
  }

  function gradeCapacityTip() {
    return tip({
      composition: [t('tips.grade.capacity.parts')],
      result: [t('tips.grade.capacity.result')],
      notes: [t('tips.grade.capacity.notes')],
    });
  }

  function gradeAllocatedTip() {
    return tip({
      composition: [t('tips.grade.allocated.parts')],
      result: [t('tips.grade.allocated.result')],
      notes: [t('tips.grade.allocated.notes')],
    });
  }

  function gradeCarryInTip() {
    return tip({
      composition: [t('tips.grade.carryIn.parts')],
      result: [t('tips.grade.carryIn.result')],
      notes: [t('tips.grade.carryIn.notes')],
    });
  }

  function gradeFinalBalanceTip() {
    return tip({
      composition: [t('tips.grade.finalBalance.parts')],
      result: [t('tips.grade.finalBalance.result')],
      notes: [t('tips.grade.finalBalance.notes')],
    });
  }

  // ─── INDICADORES DE COBERTURA E APORTES ───────────────────────────────────
  // Três leituras sobre a série de meses fechados: salário ÷ despesa média,
  // aporte médio dos últimos 6 meses e aporte líquido no ano. Aporte é o fluxo
  // LÍQUIDO das contas de Investimentos e Reserva mais a previdência regular
  // em folha fora do pilar, como na Taxa de aporte.

  var AVERAGE_WINDOW = 6;

  /** @param {number[]} values @returns {number|null} */
  function _mean(values) {
    return values.length ? Math.round(_sum(values) / values.length) : null;
  }

  /** Aporte líquido do mês em centavos; null quando indisponível. */
  function _contributionCents(month) {
    if (!_hasData(month) || month?.contributionsAvailable === false) return null;
    var invest = _num(month?.investSpent);
    var reserve = _num(month?.reservaSpent);
    var pension = _num(month?.previdenciaEmFolha);
    if (invest == null && reserve == null && pension == null) return null;
    return (invest ?? 0) + (reserve ?? 0) + (pension ?? 0);
  }

  /** Salário ÷ despesa operacional média, em centavos e razão. */
  function _salaryCoverage(months) {
    var covered = months.filter(_hasData);
    var salaries = covered.map(_incomeCents).filter(function (v) { return v != null; });
    var expenses = covered.map(function (m) { return _num(m?.totalOperational); })
      .filter(function (v) { return v != null; });
    var salary = _mean(salaries);
    var expense = _mean(expenses);
    return {
      salary: salary,
      expense: expense,
      ratio: salary != null && salary > 0 && expense != null && expense > 0 ? salary / expense : null,
      months: Math.min(salaries.length, expenses.length),
      period: rangeLabel(covered),
    };
  }

  /**
   * Indicadores derivados da série mensal fechada. Valores em centavos; `null`
   * é "indisponível" (sem salário, sem despesa, sem conta de aporte), nunca zero.
   * O ano é o do último mês fechado: em janeiro ainda mostra o ano que fechou.
   * @param {any[]} months
   */
  function buildContributionIndicators(months) {
    var series = months || [];
    var coverage = _salaryCoverage(series);
    var tail = series.slice(-AVERAGE_WINDOW);
    var tailValues = tail.map(_contributionCents).filter(function (v) { return v != null; });
    var year = series.length ? String(series[series.length - 1].month || '').slice(0, 4) : '';
    var yearMonths = year ? series.filter(function (m) {
      return String(m.month || '').slice(0, 4) === year;
    }) : [];
    var yearValues = yearMonths.map(_contributionCents).filter(function (v) { return v != null; });
    return {
      salaryRatio: coverage.ratio,
      salaryCents: coverage.salary,
      expenseCents: coverage.expense,
      salaryMonths: coverage.months,
      salaryPeriod: coverage.period,
      averageContribution: _mean(tailValues),
      averageMonths: tailValues.length,
      averagePeriod: rangeLabel(tail),
      yearContribution: _sum(yearValues),
      yearMonths: yearValues.length,
      yearExpectedMonths: yearMonths.length,
      yearPeriod: rangeLabel(yearMonths),
      yearLabel: year,
      windowMonths: series.length,
    };
  }

  /** Múltiplo com duas casas ("1,15×"); indisponível vira travessão. */
  function formatRatio(ratio) {
    return ratio == null ? '—' : f.fmtDecimal(ratio, 2) + '×';
  }

  /** @param {ReturnType<typeof buildContributionIndicators>} view */
  function salaryCoverageTip(view) {
    var available = view.salaryRatio != null;
    return tip({
      composition: [
        view.salaryPeriod ? t('tip.period', { period: view.salaryPeriod }) : null,
        t('tips.coverage.method'),
        view.salaryCents == null ? null : t('tips.coverage.salary', { amount: _money(view.salaryCents) }),
        view.expenseCents == null ? null : t('tips.coverage.expense', { amount: _money(view.expenseCents) }),
      ],
      result: available ? [t('tips.coverage.result', { ratio: formatRatio(view.salaryRatio) })] : [],
      notes: [
        available ? t('tips.coverage.reading') : t('tips.coverage.unavailable'),
        available ? _coverage(view.salaryMonths, view.windowMonths) : null,
      ],
    });
  }

  /** @param {ReturnType<typeof buildContributionIndicators>} view */
  function averageContributionTip(view) {
    var available = view.averageContribution != null;
    return tip({
      composition: [
        view.averagePeriod ? t('tip.period', { period: view.averagePeriod }) : null,
        t('tips.contrib.definition'),
      ],
      result: available
        ? [t('tips.contrib.average', { amount: _money(view.averageContribution) })] : [],
      notes: [
        t('tips.contrib.neutral'),
        available ? _coverage(view.averageMonths, Math.min(AVERAGE_WINDOW, view.windowMonths)) : t('tips.contrib.unavailable'),
      ],
    });
  }

  /** @param {ReturnType<typeof buildContributionIndicators>} view */
  function yearContributionTip(view) {
    var available = view.yearContribution != null;
    return tip({
      composition: [
        view.yearPeriod ? t('tip.period', { period: view.yearPeriod }) : null,
        t('tips.contrib.definition'),
      ],
      result: available
        ? [t('tips.contrib.year', { year: view.yearLabel, amount: _money(view.yearContribution) })] : [],
      notes: [
        t('tips.contrib.neutral'),
        available ? t('tips.contrib.yearScope') : t('tips.contrib.unavailable'),
        available ? _coverage(view.yearMonths, view.yearExpectedMonths) : null,
      ],
    });
  }

  return {
    buildContributionIndicators,
    formatRatio,
    salaryCoverageTip,
    averageContributionTip,
    yearContributionTip,
    buildHistoryView,
    buildTransferView,
    rangeLabel,
    periodLabel,
    historyTip,
    cashCardTip,
    receitaDespesaTip,
    netWorthTip,
    savingsCardTip,
    budgetCardTip,
    rigidityCardTip,
    incomeMixTip,
    transfersCardTip,
    concentrationTip,
    trendTip,
    gradeIncomeTip,
    gradeIncomeSourceTip,
    gradeDeductionsTip,
    gradeTotalExpensesTip,
    gradeContributionsTip,
    gradeNotAllocatedTip,
    gradeOtherTransfersTip,
    gradeCashClosingTip,
    gradeCapacityTip,
    gradeAllocatedTip,
    gradeCarryInTip,
    gradeFinalBalanceTip,
    createForLocale: locale => factory(locale, TooltipBlocks),
  };
}));
