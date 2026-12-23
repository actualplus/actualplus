/* liquidez-model.js — saldo bancário dos próximos dias e quando o crédito acaba:
 * as regras únicas do cabeçalho e dos 60 dias da Projeção, da linha da Segurança
 * e do card Agendamentos no Dashboard. */
// @ts-check
(function (factory) {
  const Fmt = typeof module === 'object' && module.exports
    ? require('../lib/format-shared.js')
    : /** @type {any} */ (globalThis).Fmt;
  const TooltipBlocks = typeof module === 'object' && module.exports
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (globalThis).TooltipBlocks;
  const api = factory(Fmt, TooltipBlocks);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).LiquidezModel = api;
}(function (Fmt, TooltipBlocks) {
  'use strict';

  /**
   * Caminha a janela INTEIRA a partir de `opening`, na ordem do pior momento do
   * dia: despesa antes da receita — de propósito, e diferente da ordem que a
   * agenda de 60 dias exibe (receita primeiro). Os eventos são copiados antes de
   * ordenar; o array de quem chama não muda. O primeiro dia abaixo do piso e o menor
   * saldo são fatos diferentes: o saldo pode voltar a subir e cair mais fundo
   * depois. Saldo que já começa abaixo do piso é `negativeNow`, e nenhum evento
   * futuro leva a culpa (`firstDeficit` fica `null`).
   *
   * Linha `off` (fora do cenário what-if) e linha `late` (receita atrasada, que
   * não se presume recebida) continuam na lista, sem mexer no saldo.
   * @param {Array<any>} events @param {number} opening centavos
   * @param {number} [floor] piso, em centavos
   * @returns {{opening: number, closing: number, minimum: number, minimumEvent: any,
   *   negativeNow: boolean, firstDeficit: {date: string, balance: number, event: any}|null,
   *   points: Array<any>}|null} `null` sem saldo ou valor legível
   */
  function trajectory(events, opening, floor = 0) {
    if (!Number.isFinite(opening) || !Number.isFinite(floor)) return null;
    if (events.some(row => !Number.isFinite(row.amount))) return null;
    const rows = events.slice().sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount);
    let balance = opening, minimum = opening, minimumEvent = null, firstDeficit = null;
    const negativeNow = opening < floor;
    const points = rows.map(row => {
      if (row.off || row.late) return { ...row, cumulative: balance };
      balance += row.amount;
      if (balance < minimum) { minimum = balance; minimumEvent = row; }
      if (!negativeNow && !firstDeficit && balance < floor) {
        firstDeficit = { date: row.date, balance, event: row };
      }
      return { ...row, cumulative: balance };
    });
    return { opening, closing: balance, minimum, minimumEvent, negativeNow, firstDeficit, points };
  }

  /** Primeira linha que deixa o saldo no piso ou abaixo dele. A fronteira é
   * inclusiva: com o piso no limite do cheque especial, saldo exatamente no
   * limite já é "sem crédito".
   * @param {{points: Array<any>}} walked saída de `trajectory` @param {number} floor */
  function firstBelow(walked, floor) {
    return walked.points.find(row => !row.off && !row.late && row.cumulative <= floor) || null;
  }

  /** Agenda com créditos primeiro e acumulado refeito, sem mudar os alertas.
   * @param {Array<any>} points linhas com acumulado da trajetória original */
  function agendaPoints(points) {
    if (!points.length) return [];
    const first = points[0];
    let balance = first.cumulative - (first.off || first.late ? 0 : first.amount);
    return points.slice().sort((a, b) => a.date.localeCompare(b.date)
      || (a.amount < 0 ? 1 : 0) - (b.amount < 0 ? 1 : 0)).map(row => {
      if (!row.off && !row.late) balance += row.amount;
      return { ...row, cumulative: balance };
    });
  }

  /** Evento sem conta que o pague: origem ausente ou fora das contas lidas. */
  function _noPayer(event, knownIds) {
    if (!event.account || event.sourceMissing) return true;
    return !knownIds.has(event.account) && !event.sourceOffbudget && !event.sourceClosed;
  }

  /**
   * Fatura que nenhum pagamento agendado cobre vira necessidade SEM conta
   * pagadora: o app não escolhe de qual conta ela sai. Pagamento até o prazo da
   * fatura a substitui (nunca soma); o que sobrar dele vale para a seguinte.
   * @param {Array<any>} cardBills @param {Array<{cardId: string, date: string, left: number}>} payments
   */
  function _billNeeds(cardBills, payments) {
    const needs = [];
    for (const bill of cardBills.slice().sort((a, b) => a.date.localeCompare(b.date))) {
      let remaining = bill.amount;
      for (const payment of payments) {
        if (payment.cardId !== bill.cardId || payment.date > bill.date) continue;
        const used = Math.min(payment.left, remaining);
        payment.left -= used;
        remaining -= used;
      }
      if (remaining > 0) {
        needs.push({ id: `fatura:${bill.cardId}:${bill.date}`, kind: 'card-bill', date: bill.date,
          amount: -remaining, name: bill.name, cardId: bill.cardId, account: null,
          estimated: Boolean(bill.estimated), cycle: bill.cycle,
          detail: bill.detail || null, covered: bill.amount - remaining });
      }
    }
    return needs;
  }

  /** Uma parte em uma linha: quantidade, rótulo e valor. Parte sem item não vira linha.
   * @param {{count: number, amount: number}|undefined} part
   * @param {string} one @param {string} many @returns {string[]} */
  function _partLine(part, one, many) {
    if (!part || !part.count) return [];
    return [`${part.count} ${part.count === 1 ? one : many}: ${Fmt.fmtBRL(part.amount)}`];
  }

  /** Crédito do ciclo abate o valor: a linha mostra o sinal de menos.
   * @param {{count: number, amount: number}|undefined} part
   * @param {string} [one] @param {string} [many] @returns {string[]} */
  function _creditLine(part, one = 'crédito no ciclo', many = 'créditos no ciclo') {
    if (!part || !part.count) return [];
    return [`${part.count} ${part.count === 1 ? one : many}: −${Fmt.fmtBRL(part.amount)}`];
  }

  /**
   * A conta de uma fatura estimada, em três blocos, para o tooltip do selo
   * `estimada`: ciclo e parcelas na composição; fatura líquida e restante no
   * resultado; maior item, publicação pendente e cobertura nas notas. As
   * parcelas somam o valor da fatura (`detail`, de `upcomingCardBills`). Payload
   * sem `detail` (cópia guardada no aparelho antes desta leitura existir) fica
   * com a frase geral e uma nota — nunca com valor zero inventado.
   * @param {{detail?: any, covered?: number, amount?: number}} row linha de fatura de `accountCash`
   * @param {ReturnType<typeof import('../lib/i18n.js').createLocaleContext>|null} [context]
   * @returns {string}
   */
  function estimatedBillText(row, context = null) {
    return context ? _localizedEstimatedBillText(row, context) : _defaultEstimatedBillText(row);
  }

  /** O maior item só informa quando há mais de um.
   * @param {any} detail @returns {number} */
  function _billItemCount(detail) {
    return [detail.posted, detail.future, detail.scheduled]
      .reduce((sum, part) => sum + (part ? part.count : 0), 0);
  }

  /** Fatura líquida (total) e restante, a partir da linha da projeção.
   * @param {{amount?: number, covered?: number}} row
   * @returns {{total: number|null, remaining: number|null}} */
  function _billAmounts(row) {
    if (!Number.isFinite(row.amount)) return { total: null, remaining: null };
    const remaining = -row.amount;
    return { total: remaining + (row.covered || 0), remaining };
  }

  /** @param {{detail?: any, covered?: number, amount?: number}} row @returns {string} */
  function _defaultEstimatedBillText(row) {
    const detail = row.detail;
    if (!detail || !detail.start) {
      return TooltipBlocks.tooltipText({
        composition: ['ciclo ainda aberto: compras já lançadas e agendamentos no cartão até o fechamento'],
        notes: ['detalhamento indisponível neste aparelho; o valor não entra como zero'],
      });
    }
    const cycle = `Ciclo de ${Fmt.fmtDateRange(detail.start, detail.end)}`;
    const composition = detail.state === 'closed'
      ? [`${cycle}, fechado`,
        ..._partLine(detail.purchases, 'compra do ciclo', 'compras do ciclo'),
        ..._creditLine(detail.credits),
        ...(detail.carriedPayment ? [`Pago a mais na fatura anterior: −${Fmt.fmtBRL(detail.carriedPayment.amount)}`] : []),
        ...(detail.payments > 0 ? [`Pagamentos depois do fechamento: −${Fmt.fmtBRL(detail.payments)}`] : [])]
      : [`${cycle}, ainda aberto`,
        ..._partLine(detail.posted, 'compra até hoje', 'compras até hoje'),
        ..._creditLine(detail.credits),
        ..._creditLine(detail.futureCredits, 'crédito futuro', 'créditos futuros'),
        ...(detail.carriedCredit && detail.carriedCredit.amount > 0
          ? [`Crédito do saldo do cartão: −${Fmt.fmtBRL(detail.carriedCredit.amount)}`] : []),
        ..._partLine(detail.future, 'lançamento futuro', 'lançamentos futuros'),
        ..._partLine(detail.scheduled, 'agendamento no cartão', 'agendamentos no cartão')];
    const notes = [];
    if (detail.state === 'closed') notes.push('O banco ainda não publicou a fatura.');
    if (_billItemCount(detail) >= 2 && detail.largest && detail.largest.name) {
      notes.push(`Maior: ${detail.largest.name}, ${Fmt.fmtBRL(detail.largest.amount)}`);
    }
    if (detail.scenario) notes.push(`Cenário: ${Fmt.fmtSigned(detail.scenario, { plus: true })}`);
    if (row.covered > 0) notes.push(`Pagamento agendado cobre ${Fmt.fmtBRL(row.covered)}`);
    return _billTip(composition, _billAmounts(row), notes);
  }

  /** Resultado da fatura + nota de indisponível quando falta o valor.
   * @param {string[]} composition
   * @param {{total: number|null, remaining: number|null}} amounts
   * @param {string[]} notes
   * @param {(key: string, values?: Record<string, any>) => string} [tr]
   * @param {{fmtBRL: (value: number) => string}} [money] formatador do idioma do shell
   * @returns {string} */
  function _billTip(composition, amounts, notes, tr = null, money = Fmt) {
    const txt = tr || ((key, values = {}) => ({
      total: `Fatura estimada: ${values.amount}`,
      remaining: `Restante a pagar: ${values.amount}`,
      unavailable: 'valor da fatura indisponível neste aparelho',
    })[key]);
    const result = [];
    if (amounts.total != null) result.push(txt('total', { amount: money.fmtBRL(amounts.total) }));
    if (amounts.remaining != null) result.push(txt('remaining', { amount: money.fmtBRL(amounts.remaining) }));
    if (amounts.total == null) notes.push(txt('unavailable'));
    return TooltipBlocks.tooltipText({ composition, result, notes });
  }

  /** A mesma conta do selo `estimada`, no contexto do idioma do shell.
   * @param {{detail?: any, covered?: number, amount?: number}} row
   * @param {ReturnType<typeof import('../lib/i18n.js').createLocaleContext>} context
   * @returns {string} */
  function _localizedEstimatedBillText(row, context) {
    const f = context.fmt;
    /** @param {string} key @param {Record<string, any>} [values] */
    const tr = (key, values) => (context.tSafe || context.t)('forecast:cash.estimatedDetail.' + key, values);
    const detail = row.detail;
    if (!detail || !detail.start) {
      return TooltipBlocks.tooltipText({
        composition: [tr('openUnknown')],
        notes: [tr('detailUnavailable')],
      });
    }
    const cycle = tr('cycle', { range: f.fmtDateRange(detail.start, detail.end) });
    /** @param {{count: number, amount: number}|undefined} part @param {string} key */
    const partLine = (part, key) => (part && part.count
      ? [`${tr(key, { count: part.count })}: ${f.fmtBRL(part.amount)}`] : []);
    const creditLine = detail.credits && detail.credits.count
      ? [`${tr('credit', { count: detail.credits.count })}: −${f.fmtBRL(detail.credits.amount)}`] : [];
    const futureCreditLine = detail.futureCredits && detail.futureCredits.count
      ? [`${tr('creditFuture', { count: detail.futureCredits.count })}: −${f.fmtBRL(detail.futureCredits.amount)}`] : [];
    const carriedCreditLine = detail.carriedCredit && detail.carriedCredit.amount > 0
      ? [tr('carriedCredit', { amount: f.fmtBRL(detail.carriedCredit.amount) })] : [];
    const composition = detail.state === 'closed'
      ? [tr('cycleClosed', { cycle }),
        ...partLine(detail.purchases, 'purchase'),
        ...creditLine,
        ...futureCreditLine,
        ...(detail.carriedPayment ? [tr('carriedPayment', { amount: f.fmtBRL(detail.carriedPayment.amount) })] : []),
        ...(detail.payments > 0 ? [tr('payments', { amount: f.fmtBRL(detail.payments) })] : [])]
      : [tr('cycleOpen', { cycle }),
        ...partLine(detail.posted, 'posted'),
        ...creditLine,
        ...futureCreditLine,
        ...carriedCreditLine,
        ...partLine(detail.future, 'future'),
        ...partLine(detail.scheduled, 'scheduled')];
    const notes = [];
    if (detail.state === 'closed') notes.push(tr('pending'));
    if (_billItemCount(detail) >= 2 && detail.largest && detail.largest.name) {
      notes.push(tr('largest', { name: detail.largest.name, amount: f.fmtBRL(detail.largest.amount) }));
    }
    if (detail.scenario) notes.push(tr('scenario', { amount: f.fmtSigned(detail.scenario, { plus: true }) }));
    if (row.covered > 0) notes.push(tr('covered', { amount: f.fmtBRL(row.covered) }));
    return _billTip(composition, _billAmounts(row), notes, tr, f);
  }

  /**
   * Saldo bancário dos próximos dias: cada conta bancária e a soma delas, com os
   * mesmos eventos da timeline ANTES do filtro de perímetro (a transferência
   * entre contas aparece nas duas pontas e some na soma).
   *
   * Compra fica no cartão; o que mexe no banco é o pagamento da fatura. Limite
   * de cheque especial não é saldo: fica ao lado, em `limite`.
   * @param {{accounts: Array<any>, events: Array<any>, cardBills?: Array<any>,
   *   undatedCards?: Array<any>, asOf: string, end: string}} input
   * @returns {{asOf: string, end: string, bank: {opening: number, limite: number,
   *   limiteConhecido: boolean, own: any},
   *   accounts: Array<any>, unassigned: Array<any>, undatedCards: Array<any>, partial: boolean}}
   */
  function accountCash({ accounts, events, cardBills = [], undatedCards = [], asOf, end }) {
    const bank = accounts.filter(account => account.tipo === 'caixa');
    const bankIds = new Set(bank.map(account => account.id));
    const cardIds = new Set(accounts.filter(account => account.tipo === 'cartao').map(account => account.id));
    const knownIds = new Set(accounts.map(account => account.id));
    const eventIds = new Set(events.map(event => event.id));
    const byAccount = new Map(bank.map(account => [account.id, []]));
    const pooled = [], unassigned = [], payments = [];
    const dateById = new Map(events.map(event => [event.id, event.date]));
    for (const raw of events) {
      if (raw.date < asOf || raw.date > end) continue;
      const fromBank = bankIds.has(raw.account);
      // Lançamento futuro já tem as duas pernas no razão; o agendamento só tem
      // a de origem, e a de destino nasce aqui.
      const intoBank = bankIds.has(raw.transferAccount) && !eventIds.has(raw.peerId);
      const internal = fromBank && bankIds.has(raw.transferAccount);
      const event = raw.overdue && raw.amount > 0 && !internal ? { ...raw, late: true } : raw;
      const arrival = intoBank ? { ...raw, account: raw.transferAccount, amount: -raw.amount,
        kind: 'transfer-in', late: Boolean(raw.overdue) && !fromBank } : null;
      if (fromBank) byAccount.get(raw.account).push(event);
      if (arrival) byAccount.get(arrival.account).push(arrival);
      const orphan = !fromBank && _noPayer(raw, knownIds);
      if (orphan) unassigned.push(event);
      // Só movimento da MESMA data se compensa: com as pernas em datas
      // distintas, o dinheiro some do saldo entre o débito e o crédito.
      const sameDay = internal && (!eventIds.has(raw.peerId) || dateById.get(raw.peerId) === raw.date);
      if (!internal || !sameDay) {
        if (fromBank || orphan) pooled.push(event);
        else if (arrival) pooled.push(arrival);
      }
      if (!raw.off && raw.amount < 0 && cardIds.has(raw.transferAccount)) {
        payments.push({ cardId: raw.transferAccount, date: raw.date, left: -raw.amount });
      }
    }
    const needs = _billNeeds(cardBills.filter(bill => bill.date >= asOf && bill.date <= end), payments);
    // Saldo ausente não é zero: uma conta ilegível deixa a soma sem trajetória.
    const opening = bank.every(account => Number.isFinite(account.balance))
      ? bank.reduce((sum, account) => sum + account.balance, 0) : NaN;
    // Limite sem leitura também não é zero: qualquer conta bancária sem limite
    // conhecido deixa o total sem veredito (`creditEnd` explica o motivo).
    const limiteConhecido = bank.length > 0 && bank.every(account => Number.isFinite(account.limite));
    return {
      asOf, end,
      bank: { opening, limite: bank.reduce((sum, account) => sum + (account.limite || 0), 0),
        limiteConhecido, own: trajectory(pooled.concat(needs), opening) },
      accounts: bank.map(account => ({ ...account, own: trajectory(byAccount.get(account.id), account.balance) })),
      unassigned: unassigned.concat(needs),
      undatedCards,
      // Por conta não há veredito enquanto algo não tem pagador; na soma, só
      // falta o que não tem data.
      partial: unassigned.length + needs.length + undatedCards.length > 0,
    };
  }

  /**
   * Até onde vai "até o salário": o dia do próximo salário, inclusive. Salário
   * atrasado não vira horizonte nem dinheiro recebido, e sem salário na janela
   * vale a janela inteira. Uma regra para o resumo do card Agendamentos e para
   * a folga até o salário.
   * @param {{salary?: {date: string, overdue: boolean}|null, end: string}} input
   * @returns {{until: string, untilSalary: boolean, salaryOverdue: boolean}}
   */
  function salaryHorizon(input) {
    const salary = input.salary || null;
    const untilSalary = Boolean(salary && !salary.overdue);
    return { until: untilSalary ? salary.date : input.end, untilSalary,
      salaryOverdue: Boolean(salary && salary.overdue) };
  }

  /**
   * Resumo do saldo bancário até o próximo salário, para o card Agendamentos do
   * Dashboard. O horizonte inclui o DIA do salário, com a despesa antes do
   * crédito; salário atrasado não vira horizonte nem dinheiro recebido, e sem
   * salário na janela vale a janela inteira.
   * @param {any} input payload `accountCash` (`null` = leitura indisponível)
   * @returns {{until: string, untilSalary: boolean, salaryOverdue: boolean, minimum: number,
   *   minimumDate: string, negativeNow: boolean, firstDeficit: string|null,
   *   account: {id: string, name: string, date: string}|null, partial: boolean}|null}
   */
  function cashOutlook(input) {
    if (!input) return null;
    const salary = input.salary || null;
    const { until, untilSalary } = salaryHorizon(input);
    const view = accountCash({ ...input, end: until });
    const own = view.bank.own;
    if (!own) return null;
    const short = own.firstDeficit || own.negativeNow ? null : view.accounts
      .filter(account => account.own && !account.own.negativeNow && account.own.firstDeficit)
      .sort((a, b) => a.own.firstDeficit.date.localeCompare(b.own.firstDeficit.date))[0];
    return {
      until, untilSalary, salaryOverdue: Boolean(salary && salary.overdue),
      minimum: own.minimum,
      minimumDate: own.minimumEvent ? own.minimumEvent.date : input.asOf,
      negativeNow: own.negativeNow,
      firstDeficit: own.firstDeficit ? own.firstDeficit.date : null,
      account: short ? { id: short.id, name: short.name, date: short.own.firstDeficit.date } : null,
      partial: view.undatedCards.length > 0,
    };
  }

  /**
   * Quando o crédito acaba: o primeiro dia em que a soma das contas bancárias
   * fica no limite do cheque especial ou abaixo dele, na trajetória de
   * `accountCash` — a que leva a fatura do cartão como saída de banco. Uma
   * regra para o cabeçalho da Projeção, o aviso da Segurança e a linha marcada
   * nos 60 dias. A fronteira é a mesma dos dois lados: `<=` (no limite já não
   * há crédito).
   *
   * Os campos explícitos separam os dois fatos que o nome antigo misturava:
   * `creditoEsgotadoHoje` é a posição de hoje e `creditoEsgotaNaJanela` é a
   * data futura; `date`/`exhausted` continuam como aliases de compatibilidade.
   * Sem limite conhecido não há juízo: os campos de veredito saem `null`, com
   * `motivo` e `cobertura: 'indisponivel'` — nunca zero nem falso.
   * `null` sem a leitura por conta (sem trajetória não há juízo).
   * @param {{opening: number, limite: number, limiteConhecido?: boolean, own: any}|null|undefined} bank
   *   `accountCash(...).bank`
   * @returns {{date: string|null, exhausted: boolean|null, disponivel: number|null,
   *   creditoEsgotadoHoje: boolean|null, creditoEsgotaNaJanela: boolean|null,
   *   primeiraDataEsgotamento: string|null, limiteConsiderado: number|null,
   *   motivo: string|null, cobertura: 'completa'|'indisponivel'}|null}
   */
  function creditEnd(bank) {
    if (!bank || !bank.own) return null;
    const limite = bank.limiteConhecido === false || !Number.isFinite(bank.limite) ? null : bank.limite;
    if (limite == null) {
      return { date: null, exhausted: false, disponivel: null,
        creditoEsgotadoHoje: null, creditoEsgotaNaJanela: null, primeiraDataEsgotamento: null,
        limiteConsiderado: null, motivo: 'limite do cheque especial não informado', cobertura: 'indisponivel' };
    }
    const disponivel = Math.max(0, bank.opening + limite);
    if (bank.opening + limite <= 0) {
      return { date: null, exhausted: true, disponivel,
        creditoEsgotadoHoje: true, creditoEsgotaNaJanela: false, primeiraDataEsgotamento: null,
        limiteConsiderado: limite, motivo: null, cobertura: 'completa' };
    }
    const crossing = firstBelow(bank.own, -limite);
    const date = crossing ? crossing.date : null;
    return { date, exhausted: false, disponivel,
      creditoEsgotadoHoje: false, creditoEsgotaNaJanela: Boolean(crossing),
      primeiraDataEsgotamento: date, limiteConsiderado: limite, motivo: null, cobertura: 'completa' };
  }

  return { creditEnd, trajectory, firstBelow, agendaPoints, accountCash, cashOutlook, salaryHorizon, estimatedBillText };
}));
