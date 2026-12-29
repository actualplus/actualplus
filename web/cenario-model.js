/* cenario-model.js — operações do cenário da Projeção: mudar um agendamento,
 * ajustar uma categoria estimada e acrescentar uma compra ou entrada. Traduz
 * cada operação nas duas escalas da página — os eventos dos 60 dias e os
 * valores mensais por categoria — sem tocar no payload do servidor. */
// @ts-check
(function (root, factory) {
  // A conta mensal de IRRF/INSS é a MESMA do servidor (`actual/irpf.js`), num
  // módulo UMD: no Node vem pelo require, no navegador pelo global carregado
  // antes deste arquivo.
  const monthly = typeof module === 'object' && module.exports
    ? require('../lib/irpf-monthly.js')
    : /** @type {any} */ (root).IrpfMonthly;
  const fmt = typeof module === 'object' && module.exports
    ? require('../lib/format-shared.js')
    : /** @type {any} */ (root).Fmt;
  const api = factory(monthly, fmt);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).CenarioModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function (IrpfMonthly, Fmt) {
  'use strict';

  const addMonths = Fmt.addMonths;

  /** Buckets de aporte: movimento, não gasto — fora de "ajustar" e "acrescentar". */
  const CONTRIBUTION_BUCKETS = ['inv', 'res'];

  /** Identidade de uma ocorrência: o agendamento e a data em que ela vencia.
   * @param {{id: string, originalDueDate?: string|null, date: string}} event */
  function eventKey(event) {
    return `${event.id}@${event.originalDueDate || event.date}`;
  }

  /** A ocorrência com outro valor: no agendamento dividido cada parte leva a sua
   * proporção, e a última fecha os centavos.
   * @param {any} row @param {number} amount */
  function _withAmount(row, amount) {
    if (!row.parts || amount === row.amount) return { ...row, amount };
    let left = amount;
    const parts = row.parts.map((/** @type {any} */ part, /** @type {number} */ i) => {
      const share = i === row.parts.length - 1 ? left : _scaled(part.amount, row.amount, amount);
      left -= share;
      return { ...part, amount: share };
    });
    return { ...row, amount, parts };
  }

  /** `value` na proporção em que a ocorrência passou de `from` para `to`. Sem
   * mudança, ou com total zero (sem proporção), fica como está.
   * @param {number} value @param {number} from @param {number} to */
  function _scaled(value, from, to) {
    if (to === from) return value;
    if (value === from) return to;
    return from ? Math.round(value * to / from) : value;
  }

  /** Acréscimo da folha: no agendamento dividido fica na categoria da linha, sem
   * mexer nas outras partes. @param {any} row @param {number} delta */
  function _withDelta(row, delta) {
    const amount = row.amount + delta;
    if (!row.parts) return { ...row, amount };
    return { ...row, amount, parts: row.parts.concat({ catId: row.catId, amount: delta }) };
  }

  /** Uma linha por ocorrência nos eventos por conta. O agendamento dividido chega
   * em várias (a do pai e uma por perna interna): vale a do pai, ou a primeira.
   * @param {any[]} events @returns {Map<string, any>} */
  function _occurrences(events) {
    const found = new Map();
    for (const event of events) {
      const key = eventKey(event);
      if (!found.has(key) || (event.parts && !found.get(key).parts)) found.set(key, event);
    }
    return found;
  }

  /** Categoria em que a parte conta no mensal. A que o servidor classificou como transferência
   * vai para as transferências, mesmo com categoria de despesa. @param {any} part */
  function _monthlyCategory(part) {
    return part.classe === 'transferencia' ? null : part.catId;
  }

  /** Linha sob categorias desligadas. A dividida perde só as partes delas e sai
   * (`off`) quando não sobra nenhuma.
   * @param {any} row @param {Set<string>} disabled */
  function withoutCategories(row, disabled) {
    const isOff = (/** @type {any} */ fact) => Boolean(fact.catId && disabled.has(fact.catId));
    if (!row.parts) return { ...row, off: Boolean(row.off || isOff(row)) };
    const kept = row.parts.filter((/** @type {any} */ part) => !isOff(part));
    if (row.off || !kept.length) return { ...row, off: true };
    if (kept.length === row.parts.length) return { ...row, off: false };
    return { ...row, off: false, amount: kept.reduce((/** @type {number} */ sum, /** @type {any} */ part) => sum + part.amount, 0) };
  }

  /** @param {string} iso `AAAA-MM-DD` @returns {number} `AAAAMM` */
  function ymOf(iso) {
    return Number(iso.slice(0, 4)) * 100 + Number(iso.slice(5, 7));
  }

  /**
   * Parcelas de uma compra: o piso de total ÷ n em cada uma e os centavos que
   * sobram um a um nas primeiras — a soma é sempre o total.
   * @param {number} total centavos, positivo @param {number} count
   * @param {string} firstDate data da primeira cobrança
   * @returns {Array<{date: string, amount: number}>}
   */
  function installments(total, count, firstDate) {
    const base = Math.floor(total / count);
    const extra = total - base * count;
    return Array.from({ length: count }, (_, index) => ({
      date: addMonths(firstDate, index), amount: base + (index < extra ? 1 : 0),
    }));
  }

  /** Valor digitado ("1.234,56", "1234,5", "300") em centavos; `null` se não
   * for um valor positivo. @param {string} text @returns {number|null} */
  function parseAmount(text) {
    const clean = String(text || '').trim().replace(/^R\$\s*/, '');
    // "1.234" e "1.234,56" são milhar com ponto; "1234.56" e "1234,5" são decimais.
    const grouped = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(clean);
    if (!grouped && !/^\d+([.,]\d{1,2})?$/.test(clean)) return null;
    const normalized = (grouped ? clean.replace(/\./g, '') : clean).replace(',', '.');
    const cents = Math.round(Number(normalized) * 100);
    return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
  }

  /** Centavos no formato de um campo de valor ("2000,00"). @param {number} cents */
  function amountText(cents) {
    const whole = Math.abs(cents);
    return `${Math.floor(whole / 100)},${String(whole % 100).padStart(2, '0')}`;
  }

  // ─── Folha de pagamento ─────────────────────────────────────────────────────

  /** Payload da folha do `/api/forecast`; `null` sem holerite. @param {any} data */
  function payrollOf(data) {
    const payroll = data && data.payroll;
    return payroll && payroll.month && Number.isFinite(payroll.gross) && Number.isFinite(payroll.net)
      ? payroll : null;
  }

  /** @param {number} ym @returns {string} AAAA-MM */
  function _monthOfYm(ym) {
    return `${String(Math.floor(ym / 100)).padStart(4, '0')}-${String(ym % 100).padStart(2, '0')}`;
  }

  /** Razão dívida ÷ renda, `null` sem renda. @param {number} debt @param {number} income */
  function _ratio(debt, income) {
    return income > 0 ? debt / income : null;
  }

  /** Soma das prestações de consignado do último mensal. @param {any} payroll */
  function _payrollDebt(payroll) {
    return (payroll.consignados || []).reduce((sum, /** @type {any} */ item) => sum + (item.valor || 0), 0);
  }

  /**
   * O que o painel mostra sem operação: líquido, serviço do consignado e a
   * razão "Dívida na renda". O denominador é o líquido MAIS a prestação que já
   * saiu dele — comparar a parcela com um líquido que já a descontou contaria
   * duas vezes.
   * @param {any} data @returns {null|{month: string, gross: number, net: number, pension: number,
   *   dependents: number, earnings: any[], consignados: any[], salary: any, debt: number,
   *   income: number, ratio: number|null}}
   */
  function payrollSummary(data) {
    const payroll = payrollOf(data);
    if (!payroll) return null;
    // Com a leitura do mês, "Dívida na renda" é o indicador inteiro (todas as
    // dívidas); sem ela, o resumo fica no serviço da folha, e diz isso pela conta.
    const service = payroll.debtService;
    const debt = service && Number.isFinite(service.monthly) ? service.monthly : _payrollDebt(payroll);
    const income = service && Number.isFinite(service.income)
      ? service.income : payroll.net + _payrollDebt(payroll);
    return { month: payroll.month, gross: payroll.gross, net: payroll.net,
      pension: payroll.pension || 0, dependents: payroll.dependents || 0,
      earnings: payroll.earnings || [], consignados: payroll.consignados || [],
      salary: payroll.salary || null, debt, income, ratio: _ratio(debt, income) };
  }

  /** Base tributável do holerite: a impressa, reconstruída pelo servidor, ou o
   * bruto efetivo quando o holerite não traz base (comportamento anterior).
   * @param {any} payroll @returns {number} */
  function _taxableOf(payroll) {
    return Number.isFinite(payroll.taxable) ? payroll.taxable : payroll.gross;
  }

  /** Líquido depois do IRRF/INSS para uma base tributável, com a previdência
   * proporcional à base (a contribuição do holerite acompanha o salário).
   * @param {any} payroll @param {number} taxable @param {string} month AAAA-MM
   * @returns {number|null} */
  function _netFor(payroll, taxable, month) {
    if (!IrpfMonthly) return null;
    return IrpfMonthly.monthlyFor({
      month, taxable, original: _taxableOf(payroll),
      // Só a previdência que o holerite abate reduz a base do IRRF; a de fora só sai do líquido.
      pension: payroll.pension || 0, pensionOutside: payroll.pensionOutside || 0,
      dependents: payroll.dependents || 0,
      // Saúde abatida no holerite: fixa, não acompanha o ganho nem a previdência proporcional.
      healthDeducted: payroll.healthDeducted || 0,
    }).net;
  }

  /** Diferença em meses entre duas competências `AAAAMM`. @param {number} fromYm @param {number} ym */
  function _monthDistance(fromYm, ym) {
    return (Math.floor(ym / 100) - Math.floor(fromYm / 100)) * 12 + (ym % 100 - fromYm % 100);
  }

  /** A rubrica de provento escolhida, ou null. @param {any} payroll @param {string} codigo */
  function _earningOf(payroll, codigo) {
    return (payroll.earnings || []).find((/** @type {any} */ item) => item.codigo === codigo) || null;
  }

  /** O consignado escolhido, ou null. @param {any} payroll @param {string} codigo */
  function _consignadoOf(payroll, codigo) {
    return (payroll.consignados || []).find((/** @type {any} */ item) => item.codigo === codigo) || null;
  }

  /** Variação da base tributável e prestações retiradas por uma operação na
   * competência, ou `null` antes da data de início. @param {any} payroll
   * @param {any} op @param {number} ym */
  function _payrollAt(payroll, op, ym) {
    const fromYm = ymOf(op.from);
    if (ym < fromYm) return null;
    if (op.kind === 'payoff') {
      const item = _consignadoOf(payroll, op.codigo);
      return { delta: 0, removed: item ? (op.installment ?? item.valor) : 0 };
    }
    if (op.kind === 'provento' || op.kind === 'benefit') {
      return { delta: -(op.amount || 0), removed: 0 };
    }
    if (op.kind === 'gain') {
      // Progressão anual: a cada doze meses o ganho sobe pelo valor informado.
      const step = Math.max(0, Math.floor(_monthDistance(fromYm, ym) / 12));
      return { delta: (op.amount || 0) + step * (op.annual || 0), removed: 0 };
    }
    return null;
  }

  /** Variação do líquido por causa das operações da folha na competência: a
   * conversão da base tributável mais as prestações que deixam de ser
   * descontadas. O delta da operação entra na base tributável; o provento isento
   * fica de fora dela quando o holerite traz a base impressa. Os dois lados usam
   * a tabela do MÊS PROJETADO: a do holerite é de outra competência e faria um
   * mês sem operação já nascer ajustado. Com `date`, só entram as operações que
   * já começaram naquele dia — pagamento não recebe o que começa depois dele.
   * @param {any} payroll @param {any[]} ops @param {number} ym @param {string|null} [date] */
  function _payrollDelta(payroll, ops, ym, date = null) {
    const month = _monthOfYm(ym);
    const start = _taxableOf(payroll);
    const base = _netFor(payroll, start, month);
    if (base == null) return 0;
    let taxable = start, removed = 0;
    for (const op of ops) {
      if (date && op.from > date) continue;
      const at = _payrollAt(payroll, op, ym);
      if (!at) continue;
      taxable += at.delta;
      removed += at.removed;
    }
    const after = _netFor(payroll, taxable, month);
    return after == null ? 0 : after - base + removed;
  }

  /** Prestações retiradas pelas operações na competência. @param {any} payroll @param {any[]} ops @param {number} ym */
  function _payrollRemoved(payroll, ops, ym) {
    return ops.reduce((sum, op) => {
      const at = _payrollAt(payroll, op, ym);
      return sum + (at ? at.removed : 0);
    }, 0);
  }

  /**
   * Efeito do conjunto de operações da folha: líquido mensal, serviço do
   * consignado e "Dívida na renda", antes e depois, na primeira competência em
   * que alguma mudança vale.
   * @param {any} data @param {any[]} ops
   */
  function payrollImpact(data, ops) {
    const payroll = payrollOf(data);
    const summary = payrollSummary(data);
    if (!payroll || !summary) return null;
    const list = (ops || []).filter(op => op.type === 'payroll');
    const from = list.map(op => op.from).filter(Boolean).sort()[0] || `${payroll.month}-01`;
    const ym = ymOf(from);
    const net = payroll.net + _payrollDelta(payroll, list, ym);
    const removed = _payrollRemoved(payroll, list, ym);
    const debt = Math.max(0, summary.debt - removed);
    // A renda do indicador já devolve o consignado; quando ele sai, o líquido
    // sobe o mesmo tanto e a renda não muda. Perda e ganho movem a renda.
    const income = summary.income + (net - summary.net) - removed;
    return {
      from,
      base: { net: summary.net, debt: summary.debt, income: summary.income, ratio: summary.ratio },
      after: { net, debt, income, ratio: _ratio(debt, income) },
      deltaNet: net - summary.net,
      deltaDebt: debt - summary.debt,
    };
  }

  /** Categoria de receita que o cenário ajusta: a do salário, quando o payload
   * a identifica, ou a maior fonte de receita. @param {ReturnType<typeof _context>} ctx
   * @param {any} payroll */
  function _payrollCategory(ctx, payroll) {
    const own = payroll.salary && payroll.salary.catId;
    if (own && ctx.income.has(own)) return own;
    let best = null;
    for (const source of ctx.data.incomeSources || []) {
      if (!ctx.income.has(source.id)) continue;
      if (!best || (source.values?.[0] || 0) > (best.values?.[0] || 0)) best = source;
    }
    return best ? best.id : own || null;
  }

  /** Ocorrências do salário nos 60 dias, uma por chave: a mesma ocorrência
   * aparece no perímetro da projeção e no caixa da conta.
   * @param {ReturnType<typeof _context>} ctx @param {any} payroll @returns {Map<string, any>} */
  function _salaryOccurrences(ctx, payroll) {
    /** @type {Map<string, any>} */
    const found = new Map();
    const id = payroll.salary && payroll.salary.id;
    if (!id) return found;
    for (const map of [ctx.perimeter, ctx.byAccount]) {
      for (const event of map.values()) {
        if (event.id !== id && event.scheduleId !== id) continue;
        const key = eventKey(event);
        if (!found.has(key)) found.set(key, event);
      }
    }
    return found;
  }

  /** Data efetiva da ocorrência: a edição explícita do usuário prevalece sobre
   * a data do servidor. @param {any} event @param {any} change */
  function _effectiveDate(event, change) {
    return change && change.date ? change.date : event.date;
  }

  /** O delta da folha que a ocorrência recebe NA DATA EFETIVA: uma operação que
   * começa depois do pagamento não alcança o que já caiu antes. Pulada, zero.
   * @param {ReturnType<typeof _context>} ctx @param {any} payroll @param {any} event */
  function _salaryDelta(ctx, payroll, event) {
    const change = ctx.changes.get(eventKey(event));
    if (change && change.skip) return 0;
    const date = _effectiveDate(event, change);
    const index = ctx.monthIndex.get(ymOf(date));
    if (index === undefined) return 0;
    return _payrollDelta(payroll, ctx.payrollOps, ctx.months[index].ym, date);
  }

  /**
   * O delta mensal da folha, alocado pelas ocorrências EFETIVAS do salário: o
   * mês com ocorrência nos 60 dias é representado por ela, então a pulada não
   * deixa delta e a adiada leva o delta ao mês da nova data. Meses sem
   * ocorrência na janela (dezembro em diante) seguem o total do mês.
   * @param {ReturnType<typeof _context>} ctx @param {any} payroll @returns {number[]} */
  function _payrollAllocation(ctx, payroll) {
    const next = ctx.months.map(month => _payrollDelta(payroll, ctx.payrollOps, month.ym));
    const occurrences = [..._salaryOccurrences(ctx, payroll).values()];
    if (!occurrences.length) return next;
    const owned = new Set();
    for (const event of occurrences) {
      const index = ctx.monthIndex.get(ymOf(event.date));
      if (index !== undefined) owned.add(index);
    }
    for (const index of owned) next[index] = 0;
    for (const event of occurrences) {
      const change = ctx.changes.get(eventKey(event));
      if (change && change.skip) continue;
      const index = ctx.monthIndex.get(ymOf(_effectiveDate(event, change)));
      if (index === undefined) continue;
      next[index] += _salaryDelta(ctx, payroll, event);
    }
    return next;
  }

  /** Recalcula o efeito combinado das operações da folha no mensal. O efeito da
   * folha NÃO entra em `ctx.changes` — só a edição explícita do usuário mora
   * ali; o salário dos 60 dias é composto na vista, a cada recálculo.
   * @param {ReturnType<typeof _context>} ctx */
  function _syncPayroll(ctx) {
    const payroll = payrollOf(ctx.data);
    if (!payroll || !ctx.payrollOps.length) return;
    const catId = _payrollCategory(ctx, payroll);
    const next = _payrollAllocation(ctx, payroll);
    ctx.months.forEach((_month, i) => {
      const diff = next[i] - ctx.payrollDelta[i];
      if (!diff) return;
      if (catId) {
        ctx.add(ctx.projected, catId, i, diff);
        ctx.add(ctx.budgeted, catId, i, diff);
      } else ctx.transfers[i] += diff;
    });
    ctx.payrollDelta = next;
  }

  /** @param {ReturnType<typeof _context>} ctx @param {any} op @param {any} result */
  function _applyPayroll(ctx, op, result) {
    const payroll = payrollOf(ctx.data);
    if (!payroll || !IrpfMonthly || !/^\d{4}-\d{2}-\d{2}$/.test(String(op.from))) {
      return { ...result, stale: true };
    }
    if (op.kind === 'payoff') {
      if (!_consignadoOf(payroll, op.codigo)) return { ...result, stale: true };
      if (op.payoff && !(op.balance > 0)) return { ...result, stale: true };
    } else if (op.kind === 'provento' || op.kind === 'benefit') {
      if (!_earningOf(payroll, op.codigo) || !(op.amount > 0)) return { ...result, stale: true };
    } else if (op.kind === 'gain') {
      if (!(op.amount > 0)) return { ...result, stale: true };
    } else return { ...result, stale: true };

    ctx.payrollOps.push(op);
    _syncPayroll(ctx);
    const fromYm = ymOf(op.from);
    const index = ctx.monthIndex.get(fromYm);
    const ym = index === undefined ? fromYm : ctx.months[index].ym;
    // O efeito da operação isolada: o que já valia antes não entra na linha.
    const without = ctx.payrollOps.filter(candidate => candidate !== op);
    const netDelta = _payrollDelta(payroll, ctx.payrollOps, ym) - _payrollDelta(payroll, without, ym);
    const removed = _payrollRemoved(payroll, ctx.payrollOps, ym);
    const summary = payrollSummary(ctx.data);
    const debtAfter = Math.max(0, summary.debt - removed);
    const netAfter = payroll.net + _payrollDelta(payroll, ctx.payrollOps, ym);
    const incomeAfter = summary.income + (netAfter - summary.net) - removed;
    Object.assign(result, {
      kind: op.kind, from: op.from, months: ctx.months.filter(month => month.ym >= fromYm).length,
      netBefore: payroll.net + _payrollDelta(payroll, without, ym), netAfter, netDelta,
      debtBefore: summary.debt, debtAfter,
      ratioBefore: summary.ratio, ratioAfter: _ratio(debtAfter, incomeAfter),
      payoff: Boolean(op.payoff), outflow: op.payoff ? op.balance : 0,
    });
    const lastYm = ctx.months.length ? ctx.months[ctx.months.length - 1].ym : 0;
    if (index === undefined && fromYm > lastYm) result.beyondMonths = true;
    // Sem o agendamento do salário, os 60 dias não recebem a variação; o mensal recebe.
    result.noSalaryEvent = Boolean(payroll.salary?.id) && ![...ctx.perimeter.values()]
      .some(event => event.id === payroll.salary.id || event.scheduleId === payroll.salary.id);

    // Quitar antes: o saldo devedor do holerite sai do caixa na data. É
    // transferência para fora do orçamento, nunca despesa; a dívida cai junto.
    // A data pode estar nos 60 dias e antes do primeiro mês da grade: o caixa
    // registra a saída de qualquer forma.
    if (op.payoff && op.balance > 0) {
      if (index !== undefined) ctx.debtPaid.push({ index, amount: op.balance });
      ctx.place(null, op.from, -op.balance);
      if (op.from <= ctx.windowEnd) {
        const row = { id: op.id, kind: 'scenario', scheduleId: null,
          name: `Quitação · ${op.name || 'consignado'}`, date: op.from, originalDueDate: op.from,
          amount: -op.balance, catId: null, category: null, group: null, overdue: false, scenario: 'extra' };
        ctx.extraRows.push({ ...row, cumulative: 0 });
        ctx.extraEvents.push({ ...row, account: null, transferAccount: null, peerId: null,
          sourceOffbudget: false, sourceClosed: false, sourceMissing: false });
      } else result.outsideWindow = true;
    }
    return result;
  }

  /** Saldo, em centavos, pequeno demais para virar uma parcela: é arredondamento. */
  const ROUNDING_LEFTOVER = 50;

  /** Prestações mês a mês até a dívida zerar: juros sobre o saldo, e a prestação
   * fixa (PRICE) ou a amortização fixa (SAC). `null` se a prestação não cobre os juros.
   * @param {number} balance @param {number} rate taxa mensal, razão
   * @param {{payment?: number, amortization?: number}} fixed
   * @returns {{payments: number[], interest: number}|null} */
  function _debtSchedule(balance, rate, fixed) {
    const payments = [];
    let left = balance, interest = 0;
    while (left > 0 && payments.length < 720) {
      const due = Math.round(left * rate);
      let amortization = fixed.amortization != null ? Math.min(fixed.amortization, left)
        : Math.min(/** @type {number} */ (fixed.payment) - due, left);
      if (amortization <= 0) return null;
      // Resto de arredondamento (centavos) fecha nesta parcela, não numa parcela a mais.
      if (left - amortization <= ROUNDING_LEFTOVER) amortization = left;
      payments.push(amortization + due);
      interest += due;
      left -= amortization;
    }
    return left > 0 ? null : { payments, interest };
  }

  /** Prestação PRICE de `balance` em `count` meses. @param {number} balance @param {number} rate @param {number} count */
  function _pricePayment(balance, rate, count) {
    return Math.round(rate === 0 ? balance / count : balance * rate / (1 - Math.pow(1 + rate, -count)));
  }

  /** A prestação fixa (PRICE) ou a amortização fixa (SAC) que o contrato implica
   * hoje; `null` sem sistema, taxa e prazo.
   * @param {{balance: number, system: string|null, monthlyRate: number|null, remaining: number|null}} debt */
  function _contractTerms(debt) {
    const { balance, system, monthlyRate: rate, remaining: count } = debt;
    if ((system !== 'PRICE' && system !== 'SAC') || rate == null || !(rate >= 0) || !count || count < 1) return null;
    return system === 'PRICE' ? { payment: _pricePayment(balance, rate, count) }
      : { amortization: Math.round(balance / count) };
  }

  /**
   * A dívida depois de `paid` prestações pagas pelo contrato: o saldo e o prazo
   * que sobram na data de um pagamento que vem depois delas. Sem contrato
   * completo devolve a própria dívida.
   * @template {{balance: number, system: string|null, monthlyRate: number|null, remaining: number|null}} T
   * @param {T} debt @param {number} paid @returns {T}
   */
  function debtAfter(debt, paid) {
    const fixed = _contractTerms(debt);
    if (!fixed || !paid) return debt;
    const rate = /** @type {number} */ (debt.monthlyRate);
    let left = debt.balance;
    for (let k = 0; k < paid && left > 0; k++) {
      const due = Math.round(left * rate);
      left -= 'amortization' in fixed ? Math.min(fixed.amortization, left) : Math.min(fixed.payment - due, left);
    }
    return { ...debt, balance: Math.max(0, left), remaining: Math.max(0, /** @type {number} */ (debt.remaining) - paid) };
  }

  /**
   * O que uma amortização faz com as prestações de uma dívida PRICE ou SAC, pela
   * taxa e pelo prazo do contrato e SEM correção monetária — é estimativa, e o
   * número do credor prevalece (`typed`, a nova prestação informada por ele).
   * Reduzir o prazo mantém a prestação; reduzir a prestação mantém o prazo.
   * `null` quando o contrato não traz sistema, taxa e prazo, ou o valor cobre o saldo.
   * @param {{balance: number, system: string|null, monthlyRate: number|null, remaining: number|null}} debt
   * @param {number} amount centavos @param {'term'|'installment'} effect @param {number|null} [typed]
   * @returns {{base: number[], next: number[], interestSaved: number, typed: boolean}|null}
   */
  function debtPlan(debt, amount, effect, typed = null) {
    const { balance, monthlyRate: rate, remaining: count } = debt;
    const fixed = _contractTerms(debt);
    if (!fixed || rate == null || !count) return null;
    const left = balance - amount;
    if (!(amount > 0) || left <= 0) return null;
    const price = debt.system === 'PRICE';
    const changed = effect === 'term' ? fixed
      : price ? { payment: typed ?? _pricePayment(left, rate, count) }
        : { amortization: typed != null ? typed - Math.round(left * rate) : Math.round(left / count) };
    const base = _debtSchedule(balance, rate, fixed);
    const next = _debtSchedule(left, rate, changed);
    if (!base || !next) return null;
    return { base: base.payments, next: next.payments, interestSaved: base.interest - next.interest,
      typed: effect === 'installment' && typed != null };
  }

  /** Categorias da grade, com o bucket de cada uma. @param {any} data */
  function gridCategories(data) {
    const out = [];
    for (const bucket of data.buckets || []) {
      for (const group of bucket.groups || []) {
        for (const cat of group.cats || []) out.push({ bucket: bucket.key, group: group.grp, cat });
      }
    }
    return out;
  }

  /** Categorias que "ajustar" aceita: estimadas, fora dos aportes. @param {any} data */
  function adjustableCategories(data) {
    return gridCategories(data)
      .filter(entry => !entry.cat.driven && !CONTRIBUTION_BUCKETS.includes(entry.bucket))
      .map(entry => ({ id: entry.cat.id, name: entry.cat.cat, group: entry.group }));
  }

  /** Categorias de despesa que uma compra pode levar. @param {any} data */
  function expenseCategories(data) {
    return gridCategories(data)
      .filter(entry => !CONTRIBUTION_BUCKETS.includes(entry.bucket))
      .map(entry => ({ id: entry.cat.id, name: entry.cat.cat, group: entry.group }));
  }

  /** Ocorrências de agendamento que "mudar" aceita. Lançamento futuro já está
   * no razão e fica fora. @param {any} data */
  function schedulableEvents(data) {
    const seen = new Set();
    const rows = (data.projecao || []).concat([..._occurrences((data.accountCash && data.accountCash.events) || []).values()]);
    return rows.filter(row => {
      if (row.kind !== 'schedule' || seen.has(eventKey(row))) return false;
      seen.add(eventKey(row));
      return true;
    }).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  }

  /** O que as operações leem do payload e onde acumulam o efeito: diferença
   * mensal por categoria no sinal da grade (positivo = mais), nas duas bases, e
   * as transferências. @param {any} data @param {Set<string>} off */
  function _context(data, off) {
    const months = data.months || [];
    const zeros = () => months.map(() => 0);
    const cash = data.accountCash || null;
    const ctx = {
      data, off, months, cash,
      monthIndex: new Map(months.map((/** @type {any} */ month, /** @type {number} */ i) => [month.ym, i])),
      expense: new Map(gridCategories(data).map(entry => [entry.cat.id, entry])),
      income: new Map((data.incomeSources || []).map((/** @type {any} */ source) => [source.id, source])),
      projected: new Map(), budgeted: new Map(), transfers: zeros(),
      windowEnd: data.projecaoFim || (cash && cash.end) || '9999-12-31',
      perimeter: new Map((data.projecao || []).map((/** @type {any} */ row) => [eventKey(row), row])),
      byAccount: _occurrences((cash && cash.events) || []),
      accounts: new Map(((cash && cash.accounts) || []).map((/** @type {any} */ account) => [account.id, account])),
      cardBills: ((cash && cash.cardBills) || []).map((/** @type {any} */ bill) => ({ ...bill })),
      changes: new Map(), extraRows: /** @type {any[]} */ ([]), extraEvents: /** @type {any[]} */ ([]),
      extraOneoffs: /** @type {any[]} */ ([]), debtPaid: /** @type {Array<{index: number, amount: number}>} */ ([]),
      payrollOps: /** @type {any[]} */ ([]), payrollDelta: zeros(),
      /** @param {Map<string, number[]>} map @param {string} id @param {number} i @param {number} value */
      add(map, id, i, value) {
        if (!map.has(id)) map.set(id, zeros());
        /** @type {number[]} */ (map.get(id))[i] += value;
      },
      /** Efeito de caixa (`amount`, negativo = saída) no mês de `iso`. Evento de
       * categoria fora da grade vai para as transferências, como no servidor.
       * @param {string|null} catId @param {string} iso @param {number} amount
       * @returns {boolean} `false` se o mês está depois do horizonte */
      place(catId, iso, amount) {
        const i = ctx.monthIndex.get(ymOf(iso));
        if (i === undefined) return false;
        if (catId && ctx.expense.has(catId)) {
          ctx.add(ctx.projected, catId, i, -amount); ctx.add(ctx.budgeted, catId, i, -amount);
        } else if (catId && ctx.income.has(catId)) {
          ctx.add(ctx.projected, catId, i, amount); ctx.add(ctx.budgeted, catId, i, amount);
        } else ctx.transfers[i] += amount;
        return true;
      },
    };
    return ctx;
  }

  /** Mudar um agendamento: valor, data ou "não acontece".
   * @param {ReturnType<typeof _context>} ctx @param {any} op @param {any} result */
  function _applyEvent(ctx, op, result) {
    const key = `${op.scheduleId}@${op.originalDueDate}`;
    const target = ctx.perimeter.get(key) || ctx.byAccount.get(key);
    if (!target || target.kind !== 'schedule' || target.date !== op.baseDate || target.amount !== op.baseAmount
      || ctx.changes.has(key)) {
      return { ...result, stale: true };
    }
    const date = op.skip ? target.date : op.date || target.date;
    const amount = op.skip ? 0 : op.amount ?? target.amount;
    result.noEffect = Boolean(target.catId && ctx.off.has(target.catId));
    result.outsideWindow = !op.skip && date > ctx.windowEnd;
    ctx.changes.set(key, { date, amount, skip: Boolean(op.skip), out: result.outsideWindow });
    // Transferência entre contas do orçamento não está no caixa: só muda de dia
    // na visão por conta, sem efeito mensal.
    if (ctx.perimeter.has(key)) {
      for (const part of target.parts || [target]) ctx.place(_monthlyCategory(part), target.date, -part.amount);
      const changed = _withAmount(target, amount);
      for (const part of op.skip ? [] : changed.parts || [changed]) {
        if (!ctx.place(_monthlyCategory(part), date, part.amount)) result.beyondMonths = true;
      }
    }
    // Compra agendada no cartão já está na fatura do ciclo dela (o servidor a
    // soma): sai de lá e entra na fatura do ciclo da nova data, pelo novo valor.
    const card = ctx.accounts.get((ctx.byAccount.get(key) || {}).account);
    if (card && card.tipo === 'cartao' && target.amount < 0) {
      _billCharge(ctx, card, target.date, target.amount);
      const billed = op.skip || amount >= 0 ? 'billed' : _billCharge(ctx, card, date, -amount);
      if (billed === 'undated') result.billUndated = true;
      if (billed === 'outside') result.billOutside = true;
    }
    // A edição do salário muda onde o delta da folha é alocado; com a operação
    // já aplicada, o mensal é reconciliado na mesma hora (a ordem não importa).
    if (ctx.payrollOps.length) _syncPayroll(ctx);
    return result;
  }

  /** Ajustar uma categoria estimada num intervalo de meses. A diminuição para
   * no que já é fato (no orçado, em zero); o aumento não tem teto.
   * @param {ReturnType<typeof _context>} ctx @param {any} op @param {any} result */
  function _applyCategory(ctx, op, result) {
    const entry = ctx.expense.get(op.catId);
    if (!entry || entry.cat.driven || CONTRIBUTION_BUCKETS.includes(entry.bucket)) return { ...result, stale: true };
    // O pedido sai do valor da base; o limite, do valor JÁ com as mudanças
    // anteriores do cenário — dois cortes no mesmo mês não passam juntos do piso.
    const delta = (/** @type {number} */ base, /** @type {number} */ floor, /** @type {number} */ before) => {
      const want = op.mode === 'percent' ? Math.round(base * op.value / 100) : op.value;
      return { want, got: want < 0 ? Math.max(want, Math.min(0, floor - (base + before))) : want };
    };
    const already = (/** @type {Map<string, number[]>} */ map, /** @type {number} */ i) =>
      (map.has(op.catId) ? /** @type {number[]} */ (map.get(op.catId))[i] : 0);
    Object.assign(result, { noEffect: ctx.off.has(op.catId), requested: 0, applied: 0, appliedBudget: 0, months: 0 });
    ctx.months.forEach((/** @type {any} */ month, /** @type {number} */ i) => {
      if (month.ym < op.fromYm || month.ym > op.toYm) return;
      result.months++;
      const own = delta(entry.cat.values[i] || 0, entry.cat.floor ? entry.cat.floor[i] : 0, already(ctx.projected, i));
      result.requested += own.want;
      result.applied += own.got;
      ctx.add(ctx.projected, op.catId, i, own.got);
      const plan = entry.cat.valuesBgt ? entry.cat.valuesBgt[i] : null;
      if (plan == null) return;
      const planned = delta(plan, 0, already(ctx.budgeted, i));
      result.appliedBudget += planned.got;
      ctx.add(ctx.budgeted, op.catId, i, planned.got);
    });
    return result;
  }

  /**
   * A compra fica no cartão; o banco vê a fatura do ciclo em que ela cai. Soma
   * (ou tira, com `amount` negativo) o valor na fatura desse ciclo; fatura que
   * zera sai da lista, como no servidor.
   * @param {ReturnType<typeof _context>} ctx @param {any} account cartão
   * @param {string} date @param {number} amount centavos, positivo = mais fatura
   * @returns {'billed'|'undated'|'outside'} sem data de fatura conhecida, ou
   *   ciclo que vence depois da janela
   */
  function _billCharge(ctx, account, date, amount) {
    const cycles = ((ctx.cash && ctx.cash.cardCycles) || []).filter((/** @type {any} */ c) => c.cardId === account.id);
    if (!cycles.length) return 'undated';
    const cycle = cycles.find((/** @type {any} */ c) => date > c.from && date <= c.to);
    if (!cycle) return 'outside';
    const index = ctx.cardBills.findIndex((/** @type {any} */ b) =>
      b.cardId === account.id && b.date === cycle.date && b.cycle === 'open');
    if (index < 0) {
      if (amount > 0) {
        ctx.cardBills.push({ cardId: account.id, name: account.name, date: cycle.date, amount,
          estimated: true, cycle: 'open',
          detail: { state: 'open', start: cycle.start, end: cycle.to, scenario: amount } });
      }
    } else if (ctx.cardBills[index].amount + amount > 0) {
      const bill = ctx.cardBills[index];
      bill.amount += amount;
      // Cópia: o `detail` é o do payload do servidor, que o cenário não altera.
      if (bill.detail) bill.detail = { ...bill.detail, scenario: (bill.detail.scenario || 0) + amount };
    } else ctx.cardBills.splice(index, 1);
    return 'billed';
  }

  /** Acrescentar uma compra ou entrada, à vista ou parcelada.
   * @param {ReturnType<typeof _context>} ctx @param {any} op @param {any} result */
  function _applyExtra(ctx, op, result) {
    const account = op.accountId ? ctx.accounts.get(op.accountId) : null;
    const category = op.direction === 'in' ? ctx.income.get(op.catId) : (ctx.expense.get(op.catId) || {}).cat;
    if ((op.accountId && !account) || !category) return { ...result, stale: true };
    const sign = op.direction === 'in' ? 1 : -1;
    Object.assign(result, { noEffect: ctx.off.has(op.catId), outsideWindow: 0,
      parcels: installments(op.total, op.count, op.date) });
    /** @type {number[]} */
    const hit = [];
    result.parcels.forEach((/** @type {{date: string, amount: number}} */ parcel, /** @type {number} */ k) => {
      const amount = sign * parcel.amount;
      if (ctx.place(op.catId, parcel.date, amount)) hit.push(/** @type {number} */ (ctx.monthIndex.get(ymOf(parcel.date))));
      else result.beyondMonths = true;
      if (parcel.date > ctx.windowEnd) { result.outsideWindow++; return; }
      const row = { id: `${op.id}:${k}`, kind: 'scenario', scheduleId: null,
        name: op.count > 1 ? `${op.name} (${k + 1}/${op.count})` : op.name, date: parcel.date,
        originalDueDate: parcel.date, amount, catId: op.catId, category: category.cat, group: null,
        overdue: false, scenario: 'extra' };
      ctx.extraRows.push({ ...row, cumulative: 0 });
      ctx.extraEvents.push({ ...row, account: op.accountId || null, transferAccount: null, peerId: null,
        sourceOffbudget: false, sourceClosed: false, sourceMissing: false });
      if (!account || account.tipo !== 'cartao') return;
      const billed = _billCharge(ctx, account, parcel.date, parcel.amount);
      if (billed === 'undated') result.billUndated = true;
      if (billed === 'outside') result.billOutside = true;
    });
    if (hit.length) {
      ctx.extraOneoffs.push({ name: op.name, months: hit.map(i => ctx.months[i].label),
        amt: sign * result.parcels[0].amount, catId: op.catId, category: category.cat, scenario: true });
    }
    return result;
  }

  /** Datas de vencimento das próximas prestações: as ocorrências conhecidas e,
   * depois delas, mês a mês até o fim do horizonte.
   * @param {ReturnType<typeof _context>} ctx @param {Array<any>} occurrences */
  function _dueDates(ctx, occurrences) {
    const dates = occurrences.map(event => event.date);
    const lastMonth = ctx.months.length ? ctx.months[ctx.months.length - 1].ym : 0;
    const anchor = dates[dates.length - 1];
    for (let step = 1; step <= 120; step++) {
      const date = addMonths(anchor, step);
      if (ymOf(date) > lastMonth) break;
      dates.push(date);
    }
    return dates;
  }

  /** Ocorrências conhecidas do agendamento da prestação, em ordem de data.
   * @param {ReturnType<typeof _context>} ctx @param {string|null} scheduleId */
  function _debtOccurrences(ctx, scheduleId) {
    // Transferência entre contas do orçamento não está no caixa consolidado: o
    // agendamento que não aparece lá é procurado na leitura por conta.
    // A prestação que já virou lançamento futuro sai da agenda e vem como
    // `future-transaction` com o ID do agendamento: conta como prestação igual.
    const of = (/** @type {Map<string, any>} */ map) => [...map.values()].filter(event =>
      (event.kind === 'schedule' ? event.id : event.scheduleId) === scheduleId);
    const found = of(ctx.perimeter);
    return (found.length ? found : of(ctx.byAccount)).sort((a, b) => a.date.localeCompare(b.date));
  }

  /** Prestações depois do pagamento: a que cai nos 60 dias muda de valor ou não
   * acontece; as demais só mudam o mês da categoria. A diferença vem do plano
   * (base − nova), aplicada ao valor agendado, que pode levar seguro e taxas.
   * @param {ReturnType<typeof _context>} ctx @param {any} debt @param {any} op
   * @param {ReturnType<typeof debtPlan>} plan `null` na quitação
   * @returns {boolean} `false` sem ocorrência do agendamento depois do pagamento */
  function _debtInstallments(ctx, debt, op, plan) {
    const occurrences = _debtOccurrences(ctx, debt.scheduleId).filter(event => event.date > op.date);
    if (!occurrences.length) return false;
    const last = occurrences[occurrences.length - 1];
    // Só o que está no caixa consolidado tem efeito mensal; a transferência
    // interna muda apenas o saldo de cada conta.
    const monthly = ctx.perimeter.has(eventKey(last));
    _dueDates(ctx, occurrences).forEach((date, k) => {
      const occurrence = occurrences[k] || null;
      // Lançamento futuro já está no razão: ocupa a vez dele no plano e fica como está.
      if (occurrence && occurrence.kind !== 'schedule') return;
      const scheduled = -(occurrence || last).amount;
      if (plan && k >= plan.base.length) return;
      const paid = plan ? plan.next[k] || 0 : 0;
      const saved = paid === 0 ? scheduled : plan ? plan.base[k] - paid : 0;
      if (!saved) return;
      // Prestação que o usuário já mudou no cenário fica como ele deixou, no dia E
      // no mês: aplicar a diferença só ao mês faria a grade discordar dos 60 dias.
      if (occurrence && ctx.changes.has(eventKey(occurrence))) return;
      // A parcela pode ser dividida: cada parte volta ao próprio destino, como na
      // edição explícita do evento — juros na categoria de despesa, principal nas
      // transferências — em vez do total numa categoria só.
      if (monthly) {
        const template = occurrence || last;
        const changed = _withAmount(template, template.amount + saved);
        const before = template.parts || [template];
        for (const [index, part] of (changed.parts || [changed]).entries()) {
          ctx.place(_monthlyCategory(part), date, part.amount - before[index].amount);
        }
      }
      if (!occurrence) return;
      ctx.changes.set(eventKey(occurrence), paid === 0 ? { skip: true }
        : { date: occurrence.date, amount: occurrence.amount + saved, skip: false, out: false });
    });
    return true;
  }

  /** Amortizar ou quitar uma dívida: o desembolso é transferência para fora do
   * orçamento, nunca despesa; as prestações só mudam com o agendamento delas
   * identificado e o contrato completo — senão o cenário é parcial, e diz por quê.
   * @param {ReturnType<typeof _context>} ctx @param {any} op @param {any} result */
  function _applyDebt(ctx, op, result) {
    const debt = (ctx.data.debts || []).find((/** @type {any} */ candidate) => candidate.id === op.debtId);
    const account = op.accountId ? ctx.accounts.get(op.accountId) : null;
    if (!debt || (op.accountId && !account)) return { ...result, stale: true };
    const payoff = op.effect === 'payoff';
    // Cotação que vence antes do pagamento não vale: nada é aplicado.
    if (payoff && op.validUntil && op.validUntil < op.date) return { ...result, expired: true };
    // O agendamento da prestação: o que o app identificou ou, sem isso, o que o usuário apontou.
    const scheduleId = debt.scheduleId || op.scheduleId || null;
    // O plano parte da dívida NA DATA do pagamento: as prestações que vencem
    // antes dele já reduziram o saldo e o prazo.
    const known = scheduleId ? _debtOccurrences(ctx, scheduleId) : [];
    const before = known.length ? _dueDates(ctx, known).filter(date => date <= op.date).length : 0;
    // Prestação anterior ao pagamento que o cenário já tirou, adiou ou mudou de
    // valor não foi paga como o contrato manda: sem como modelar o saldo depois
    // dela, o plano não é calculado e o cenário fica só com o desembolso.
    const edited = !payoff && known.some(event => {
      const change = ctx.changes.get(eventKey(event));
      return Boolean(change) && (event.date <= op.date || (change.date && change.date <= op.date));
    });
    const plan = payoff || edited ? null
      : debtPlan(debtAfter(debt, before), op.amount, op.effect, op.installment ?? null);
    Object.assign(result, { indexed: Boolean(debt.indexed), plan,
      partial: debt.payroll ? 'payroll' : !scheduleId ? 'no-schedule' : edited ? 'edited-before'
        : !payoff && !plan ? 'not-computable' : null });
    // Dívida em conta DO orçamento: pagar é transferência interna — o caixa e o
    // patrimônio não mudam, só o saldo da conta que paga.
    const internal = debt.offBudget === false;
    const index = ctx.monthIndex.get(ymOf(op.date));
    if (internal) result.internal = true;
    else if (index === undefined) result.beyondMonths = true;
    // Quitar zera a dívida INTEIRA, seja qual for a cotação: a diferença entre o
    // saldo e o valor pago é ganho ou perda de patrimônio, não dívida que sobra.
    else ctx.debtPaid.push({ index, amount: payoff ? debt.balance : op.amount });
    if (!internal) ctx.place(null, op.date, -op.amount);
    if (op.date <= ctx.windowEnd) {
      const row = { id: op.id, kind: 'scenario', scheduleId: null,
        name: `${payoff ? 'Quitação' : 'Amortização'} · ${debt.name}`, date: op.date, originalDueDate: op.date,
        amount: -op.amount, catId: null, category: null, group: null, overdue: false, scenario: 'extra' };
      if (!internal) ctx.extraRows.push({ ...row, cumulative: 0 });
      ctx.extraEvents.push({ ...row, account: op.accountId || null, transferAccount: internal ? debt.id : null,
        peerId: null, sourceOffbudget: false, sourceClosed: false, sourceMissing: false });
    } else result.outsideWindow = true;
    if (!result.partial && !_debtInstallments(ctx, { ...debt, scheduleId }, op, plan)) result.partial = 'no-occurrence';
    return result;
  }

  /** O payload com o efeito acumulado em `ctx`. @param {ReturnType<typeof _context>} ctx */
  function _view(ctx) {
    const { data, cash } = ctx;
    const payroll = payrollOf(data);
    const salaryId = payroll && payroll.salary && payroll.salary.id;
    /** Evento da base com a mudança do cenário. Quem não acontece ou sai da
     * janela continua na lista, marcado, sem mexer no saldo. O efeito da folha
     * é derivado aqui, sobre a ocorrência efetiva: original ⊕ edição explícita
     * ⊕ delta na data efetiva. A mudança vale para a ocorrência: cada perna do
     * agendamento dividido mantém o seu valor, ou a sua proporção dele; o delta
     * da folha entra só na linha principal.
     * @param {any} event @param {boolean} [leg] perna além da linha principal */
    const moved = (event, leg = false) => {
      const key = eventKey(event);
      const change = ctx.changes.get(key);
      let row = event;
      if (change) {
        if (change.skip) row = { ...event, off: true, scenario: 'skip' };
        else if (change.out) row = { ...event, off: true, scenario: 'out', movedTo: change.date };
        else row = { ..._withAmount(event, _scaled(event.amount,
          (ctx.perimeter.get(key) || ctx.byAccount.get(key)).amount, change.amount)),
          date: change.date, scenario: 'changed',
          baseDate: event.date, baseAmount: event.amount,
          overdue: change.date === event.date ? event.overdue : false };
      }
      if (!payroll || row.off || leg || !ctx.payrollOps.length) return row;
      if (!salaryId || (event.id !== salaryId && event.scheduleId !== salaryId)) return row;
      const delta = _salaryDelta(ctx, payroll, event);
      if (!delta) return row;
      return { ..._withDelta(row, delta), scenario: row.scenario || 'changed',
        baseDate: row.baseDate || event.date, baseAmount: row.baseAmount ?? event.amount };
    };
    /** @param {any} cat `values`/`valuesBgt` com a diferença do cenário */
    const withDelta = cat => {
      const own = ctx.projected.get(cat.id), plan = ctx.budgeted.get(cat.id);
      if (!own && !plan) return cat;
      return { ...cat,
        values: own ? cat.values.map((/** @type {number} */ v, /** @type {number} */ i) => v + own[i]) : cat.values,
        valuesBgt: plan && cat.valuesBgt
          ? cat.valuesBgt.map((/** @type {number|null} */ v, /** @type {number} */ i) => (v == null ? null : v + plan[i]))
          : cat.valuesBgt };
    };
    const incomeDelta = (/** @type {Map<string, number[]>} */ map, /** @type {number} */ i) =>
      [...ctx.income.keys()].reduce((sum, id) => sum + (map.has(id) ? /** @type {number[]} */ (map.get(id))[i] : 0), 0);
    const view = {
      ...data,
      scenarioOps: true,
      months: ctx.months.map((/** @type {any} */ month, /** @type {number} */ i) => ({
        ...month,
        receita: month.receita + incomeDelta(ctx.projected, i),
        receitaOrcada: month.receitaOrcada == null ? month.receitaOrcada
          : month.receitaOrcada + incomeDelta(ctx.budgeted, i),
        transferencias: (month.transferencias || 0) + ctx.transfers[i],
      })),
      buckets: (data.buckets || []).map((/** @type {any} */ bucket) => ({ ...bucket,
        groups: bucket.groups.map((/** @type {any} */ group) => ({ ...group, cats: group.cats.map(withDelta) })) })),
      incomeSources: (data.incomeSources || []).map(withDelta),
      oneoffs: (data.oneoffs || []).concat(ctx.extraOneoffs),
      divergences: _divergences(data, ctx.projected),
      projecao: _rows(data, (data.projecao || []).map((/** @type {any} */ row) => moved(row)).concat(ctx.extraRows)),
    };
    // Dívida paga com caixa: o patrimônio não muda no pagamento — o que sai do
    // caixa sai da dívida, do mês do pagamento em diante.
    const worth = data.netWorthProjection;
    if (ctx.debtPaid.length && worth && worth.parts) {
      view.netWorthProjection = { ...worth, parts: { ...worth.parts, offBudgetDelta: ctx.months.map(
        (/** @type {any} */ _month, /** @type {number} */ i) =>
          ctx.debtPaid.reduce((sum, paid) => sum + (paid.index <= i ? paid.amount : 0), 0)) } };
    }
    if (cash) {
      // O salário que o cenário adiou ou tirou muda também a nota "Próximo salário".
      const change = cash.salary && ctx.changes.get(`${cash.salary.id}@${cash.salary.originalDueDate}`);
      const salary = !change ? cash.salary : change.skip || change.out ? null
        : { ...cash.salary, date: change.date, overdue: change.date === cash.salary.date && cash.salary.overdue };
      view.accountCash = { ...cash, salary, events: cash.events.map((/** @type {any} */ event) =>
        moved(event, ctx.byAccount.get(eventKey(event)) !== event)).concat(ctx.extraEvents),
        cardBills: ctx.cardBills };
    }
    return view;
  }

  /**
   * Aplica as operações e devolve uma VISTA do payload — mesmas chaves, com as
   * séries mensais, os eventos dos 60 dias, as faturas, os avulsos e as
   * divergências do cenário — mais o resultado de cada operação. Sem operação
   * devolve o próprio payload.
   *
   * Operação cujo alvo sumiu ou mudou desde que foi criada fica `stale` e não é
   * aplicada: a base mudou, e quem decide de novo é o usuário.
   * @param {any} data payload de `/api/forecast` @param {Array<any>} ops
   * @param {Set<string>} [off] categorias fora do cenário
   * @returns {{data: any, results: Array<any>}}
   */
  function apply(data, ops, off = new Set()) {
    if (!ops || !ops.length) return { data, results: [] };
    const ctx = _context(data, off);
    const run = (/** @type {any} */ op) => {
      const result = { op, stale: false, noEffect: false, beyondMonths: false };
      if (op.type === 'event') return _applyEvent(ctx, op, result);
      if (op.type === 'category') return _applyCategory(ctx, op, result);
      if (op.type === 'debt') return _applyDebt(ctx, op, result);
      if (op.type === 'payroll') return _applyPayroll(ctx, op, result);
      return _applyExtra(ctx, op, result);
    };
    // As dívidas por último, seja qual for a ordem em que foram criadas: o plano
    // delas precisa enxergar toda prestação que o usuário mudou à mão.
    /** @type {any[]} */
    const results = ops.map(() => null);
    ops.forEach((op, i) => { if (op.type !== 'debt') results[i] = run(op); });
    ops.forEach((op, i) => { if (op.type === 'debt') results[i] = run(op); });
    // Nada aplicado (tudo para rever): a página é a do servidor, e o painel lista o que ficou.
    if (results.every(result => result.stale || result.expired)) return { data, results };
    return { data: _view(ctx), results };
  }

  /**
   * Compara até três alternativas independentes no mesmo recorte do payload.
   * Cada vista segue `apply`, com os resultados das suas operações na ordem de
   * entrada. A lista devolvida mantém a ordem e os IDs fornecidos pelo chamador.
   * `baseline` é o próprio payload, referência comum para deltas e cobertura
   * conforme os campos disponíveis (plano orçado, saldo inicial e leitura por
   * conta). Trate a base e as vistas como somente leitura: compartilham dados.
   * @param {any} data payload de `/api/forecast`
   * @param {Array<{id: string, ops: any[]}>} alternatives
   * @param {Set<string>} [off] categorias fora do cenário, comuns às alternativas
   */
  function compare(data, alternatives, off) {
    if (alternatives.length > 3) throw new RangeError('A comparação aceita até três alternativas');
    return {
      baseline: data,
      alternatives: alternatives.map(({ id, ops }) => ({ id, ...apply(data, ops, off) })),
    };
  }

  /** Linhas dos 60 dias reordenadas (receita antes da despesa no mesmo dia) com
   * o acumulado refeito a partir da âncora do servidor. Toda linha conta aqui,
   * como no payload: quem tira a linha desligada é o cenário da página.
   * @param {any} data @param {Array<any>} rows */
  function _rows(data, rows) {
    const base = data.projecao || [];
    const opening = base.length ? base[0].cumulative - base[0].amount : (data.kpis || {}).saldoHoje;
    if (!Number.isFinite(opening)) return base;
    let run = opening;
    return rows.slice()
      .sort((a, b) => a.date.localeCompare(b.date) || (a.amount < 0 ? 1 : 0) - (b.amount < 0 ? 1 : 0))
      .map(row => { run += row.amount; return { ...row, cumulative: run }; });
  }

  /** Divergências projetado × orçado com o projetado do cenário, nos mesmos
   * meses que o servidor comparou: os que têm orçamento, ou todos sem nenhum.
   * @param {any} data @param {Map<string, number[]>} projected */
  function _divergences(data, projected) {
    const coverage = data.budgetCoverage || [];
    const some = coverage.some(Boolean);
    return (data.divergences || []).map((/** @type {any} */ row) => {
      const own = projected.get(row.id);
      if (!own) return row;
      // Payload antigo não traz `divMonths`: vale a regra da cobertura.
      const compared = data.divMonths && data.divMonths.length ? new Set(data.divMonths) : null;
      const counts = (/** @type {number} */ i) => (compared
        ? compared.has(data.months[i].ym) : !some || coverage[i]);
      const delta = own.reduce((sum, value, i) => sum + (counts(i) ? value : 0), 0);
      return { ...row, fcTotal: row.fcTotal + delta, delta: row.delta + delta };
    });
  }

  return { apply, compare, installments, eventKey, withoutCategories, adjustableCategories, expenseCategories, schedulableEvents,
    parseAmount, amountText, debtPlan, debtAfter, payrollOf, payrollSummary, payrollImpact,
    /** Dívidas e valores que outra página pede para abrir no painel do cenário —
     * em memória, nunca na URL. @type {Array<{debtId: string, amount: number}>|null} */
    handoff: null };
}));
