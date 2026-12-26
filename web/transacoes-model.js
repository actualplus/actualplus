// @ts-check
/* transacoes-model.js — regras puras de apresentação da TRANSAÇÕES. */
(function (factory) {
  const isNode = typeof module === 'object' && module.exports;
  const Fmt = isNode
    ? require('../lib/format-shared.js')
    : /** @type {any} */ (globalThis).Fmt;
  const context = isNode
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (globalThis).Locale;
  const TooltipBlocks = isNode
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (globalThis).TooltipBlocks;
  const api = factory(Fmt, context, TooltipBlocks);
  if (isNode) module.exports = api;
  else /** @type {any} */ (globalThis).TransacoesModel = api;
}(function factory(Fmt, context, TooltipBlocks) {
  'use strict';
  const TextFold = typeof module === 'object' && module.exports
    ? require('../lib/text.js') : /** @type {any} */ (globalThis).TextFold;
  const t = (key, params = {}) => context.t('transacoes:' + key, params);

  // A moeda declarada na transação manda; sem ela, vale a regra de nome de
  // conta da fonte única (lib/format-shared.js).
  function currencyOf(transaction) {
    if (transaction?.currency === 'USD') return 'USD';
    return Fmt.accountCurrency(transaction?.accountName);
  }

  // País da moeda, para a célula de categoria de transação sem categoria. Só
  // USD tem bandeira; BRL é a moeda corrente e fica sem marcador.
  const CURRENCY_FLAG = { USD: '🇺🇸' };

  function flagForCurrency(currency) {
    return CURRENCY_FLAG[currency] || '';
  }

  // A classificação vem do backend (`flowKind`, de `actual/fluxo.js`): receita e
  // despesa entram nas entradas e saídas; transferência que cruza o orçamento,
  // interna e conta fora do orçamento não. Decidir aqui por `transferAccount`
  // contava o PIX de empréstimo lançado em Xfers como entrada.
  function isBudgetBrlFlow(transaction) {
    return transaction?.flowKind === 'receita' || transaction?.flowKind === 'despesa';
  }

  /** Perna vinculada que é de fato transferência. O pagamento de dívida
   * categorizado também tem contraparte, mas o backend o classifica `despesa`.
   * @param {{transferAccount?: string|null, flowKind?: string|null}|null|undefined} row */
  function isLinkedTransfer(row) {
    return Boolean(row?.transferAccount) && row?.flowKind !== 'despesa';
  }

  /** Transferência para a cor do valor: entre contas do perímetro, vinculada a
   * conta de fora ou do grupo Xfers. `fora` (off-budget/USD) NÃO entra.
   * `transfer` é o marcador das linhas da Agenda (aporte, resgate, empréstimo).
   * @param {{transferAccount?: string|null, flowKind?: string|null, transfer?: boolean}|null|undefined} row */
  function isTransferRow(row) {
    return row?.transfer === true || isLinkedTransfer(row) || row?.flowKind === 'interna' || row?.flowKind === 'transferencia';
  }

  /** Situação do vínculo com um agendamento: `null` sem vínculo no Actual (o que não quer
   * dizer "não pago"), `pago` até hoje e `agendado` quando o lançamento tem data futura.
   * @param {{linkedScheduleId?: string|null, date: string}} row
   * @returns {null|'pago'|'agendado'} */
  function scheduleState(row) {
    if (!row.linkedScheduleId) return null;
    return Fmt.isFutureDate(row.date) ? 'agendado' : 'pago';
  }

  /** Estado, nome e frase do indicador de agendamento de uma linha.
   * @param {any} row @param {{t: Function}} [locale]
   * @returns {null|{state: 'pago'|'agendado', name: string, label: string}} */
  function scheduleLink(row, locale = context) {
    const state = scheduleState(row);
    if (!state) return null;
    const name = row.scheduleName || locale.t('transacoes:schedule.unnamed');
    let key = row.amount > 0 ? 'income' : 'paid';
    if (isTransferRow(row)) key = 'transfer';
    if (state === 'agendado') key = 'upcoming';
    return { state, name, label: locale.t(`transacoes:schedule.${key}`, { name }) };
  }

  /** Papel de cor de UM lançamento (linha de lista), a única regra das listas:
   * transferência fica na cor padrão do texto (''), saída veste `val-out`,
   * entrada e zero `val-pos`. Saldo, líquido e desvio adverso NÃO passam por
   * aqui — são alerta e escolhem `val-neg` pelo próprio contexto.
   * @param {number} amount @param {{transfer?: boolean}} [opts]
   * @returns {''|'val-out'|'val-pos'} */
  function flowValueClass(amount, opts) {
    if (opts?.transfer) return '';
    return amount < 0 ? 'val-out' : 'val-pos';
  }

  /** Cor de um valor com SINAL que é saldo, líquido ou desvio — não um lançamento.
   * `balance` (padrão): negativo `val-neg`, zero ou positivo `val-pos`. `gap`: a
   * semântica inversa — positivo é risco (`val-neg`), negativo é folga
   * (`val-pos`) e zero fica sem cor. Lançamento de lista usa `flowValueClass`.
   * @param {number} value @param {{kind?: 'balance'|'gap'}} [opts]
   * @returns {''|'val-pos'|'val-neg'} */
  function signedValueClass(value, opts) {
    if (opts?.kind === 'gap') {
      if (value === 0) return '';
      return value > 0 ? 'val-neg' : 'val-pos';
    }
    return value >= 0 ? 'val-pos' : 'val-neg';
  }

  /** @param {{amount: number, transferAccount?: string|null, flowKind?: string|null}} row */
  function rowValueClass(row) {
    return flowValueClass(row.amount, { transfer: isTransferRow(row) });
  }

  function isTransfer(transaction) {
    return isLinkedTransfer(transaction) || transaction?.flowKind === 'transferencia';
  }

  // ─── LINHAS DO HOLERITE ────────────────────────────────────────────────────
  // Descontos feitos antes de o salário cair na conta, só para consulta. Vão à
  // parte no payload e nunca entram em total: o crédito já vem sem eles.

  /** Valor do filtro de conta: identidade, para a conta real homônima não se misturar. */
  const PAYSLIP_ACCOUNT = 'holerite:conta';

  /** @param {any} transaction */
  function isPayslipLine(transaction) {
    return transaction?.flowKind === 'holerite';
  }

  /** A lista de um payload de /api/transacoes com as linhas do holerite legíveis.
   * @param {{transactions: any[], payslipLines?: any[]}} json @returns {any[]} */
  function withPayslipLines(json) {
    if (!Array.isArray(json.payslipLines)) return json.transactions;
    return json.transactions.concat(json.payslipLines.map(line => {
      const description = line.rubric || t('payslip.line.' + (line.labelKey || 'charges'));
      return {
        ...line, description, descriptionText: description, notes: '', payeeName: '', tags: [],
        categoryName: null, groupName: t('payslip.group.' + line.groupId.split(':')[1]),
      };
    }));
  }

  /**
   * @param {any[]} transactions
   * @param {{asOf?: string}} [opts]  ISO; lançamento depois dele não entra no
   *   total (no mês corrente, o realizado termina hoje — DV7). A lista continua
   *   mostrando o futuro.
   */
  function aggregate(transactions, { asOf } = {}) {
    const source = (Array.isArray(transactions) ? transactions : [])
      .filter(transaction => !isPayslipLine(transaction));
    const eligible = source.filter(transaction => isBudgetBrlFlow(transaction)
      && (!asOf || transaction.date <= asOf));
    const incoming = eligible.filter(transaction => transaction.amount > 0);
    const outgoing = eligible.filter(transaction => transaction.amount < 0);
    // O selo de maior despesa é só de despesa: estorno de receita sai negativo, mas não é compra.
    const expenses = outgoing.filter(transaction => transaction.flowKind === 'despesa');
    const sum = items => items.reduce((total, transaction) => total + transaction.amount, 0);
    return {
      eligible,
      incoming,
      outgoing,
      totalIn: sum(incoming),
      totalOut: sum(outgoing),
      net: sum(eligible),
      largestExpense: expenses.slice().sort((a, b) => a.amount - b.amount)[0] || null,
      excludedCount: source.length - eligible.length,
    };
  }

  /**
   * Total do mês navegado. Em mês em andamento o realizado termina hoje (DV7);
   * em mês futuro nada aconteceu ainda, e o total é o dos lançamentos futuros —
   * `future` avisa quem rotula, para o número não se passar por realizado.
   * @param {any[]} transactions @param {string} month YYYY-MM
   */
  function monthAggregate(transactions, month) {
    const future = Fmt.monthRegime(month) === 'future';
    return { ...aggregate(transactions, future ? {} : { asOf: Fmt.todayISO() }), future };
  }

  // ─── TOOLTIPS EM BLOCOS ───────────────────────────────────────────────────
  // Composição (período/recorte e as parcelas), resultado (o valor e o efeito)
  // e notas (exclusões, indisponibilidade e método). O helper descarta só linha
  // ausente: zero é dado e continua; indisponível é texto, nunca zero.

  /** @param {unknown} value @returns {number|null} */
  function _amountOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  /**
   * Líquido do mês no cabeçalho: receita e despesa em linhas próprias, sem
   * repetir o período nem o resultado já visíveis. Receita e despesa saem das
   * MESMAS linhas elegíveis que formam o líquido (`aggregate.eligible`),
   * separadas por `flowKind`: abatimento em categoria de despesa abate a
   * despesa e não vira receita. As exclusões do perímetro (transferência, conta
   * fora do orçamento e moeda diferente de BRL) e o corte de hoje vão nas
   * notas — em mês em andamento o realizado termina hoje, como em
   * `monthAggregate`. Parcela ausente deixa o motivo nas notas: nunca vira zero.
   * @param {{month?: string, future?: boolean, eligible?: any[]|null,
   *   net?: number|null, asOf?: string|null}} o
   * @returns {string}
   */
  function flowScopeTip(o) {
    const eligible = Array.isArray(o.eligible) ? o.eligible : null;
    const net = _amountOrNull(o.net);
    let income = 0;
    let expense = 0;
    let split = eligible != null && net != null;
    for (const transaction of eligible || []) {
      const amount = _amountOrNull(transaction?.amount);
      if (amount == null || !isBudgetBrlFlow(transaction)) { split = false; break; }
      if (transaction.flowKind === 'receita') income += amount;
      else expense += amount;
    }
    // A composição tem de fechar exatamente o líquido exibido; se não fechar,
    // o tooltip não inventa parcelas nem transforma a diferença em zero.
    const hasTotals = split && income + expense === net;
    return TooltipBlocks.tooltipText({
      composition: [
        hasTotals ? t('tooltip.flowIncome', { amount: Fmt.fmtSigned(income, { plus: true }) }) : null,
        hasTotals ? t('tooltip.flowExpense', { amount: Fmt.fmtSigned(expense) }) : null,
      ],
      notes: [
        hasTotals ? null : t('tooltip.flowUnavailableReason'),
        t('tooltip.flowScope'),
        t('tooltip.flowPayroll'),
        o.asOf ? t('tooltip.flowAsOf', { date: Fmt.fmtDayMonth(o.asOf) }) : null,
        t('tooltip.flowFilters'),
      ],
    });
  }

  /**
   * Resumo de entradas, saídas e resultado da lista de Transações. Diferente da
   * manchete, ele segue os filtros e a busca: a composição nomeia o recorte e
   * repete o perímetro e o corte de hoje nas notas.
   *
   * Os dois totais vêm de `aggregate` e somam pelo SINAL do valor, não pela
   * natureza do fluxo: `totalIn` reúne os positivos (inclusive abatimento e
   * estorno de despesa) e `totalOut` os negativos (inclusive reversão de
   * receita). Por isso o tooltip usa os mesmos rótulos da lista, Entradas e
   * Saídas, e diz o critério; chamá-los de receita e despesa descreveria
   * errado esses lançamentos.
   * @param {{future?: boolean, income?: number|null, expense?: number|null,
   *   net?: number|null, asOf?: string|null}} o
   * @returns {string}
   */
  function listTotalsTip(o) {
    const income = _amountOrNull(o.income);
    const expense = _amountOrNull(o.expense);
    const net = _amountOrNull(o.net);
    const hasTotals = income != null && expense != null && net != null;
    const future = o.future === true;
    return TooltipBlocks.tooltipText({
      composition: [
        t('tooltip.listScope'),
        hasTotals ? t('tooltip.listInflows', { amount: Fmt.fmtSigned(income, { plus: true }) }) : null,
        hasTotals ? t('tooltip.listOutflows', { amount: Fmt.fmtSigned(expense) }) : null,
      ],
      result: [hasTotals
        ? t(future ? 'tooltip.listResultFuture' : 'tooltip.listResult', { amount: Fmt.fmtSigned(net, { plus: true }) })
        : t('tooltip.listUnavailable')],
      notes: [
        t('tooltip.flowScope'),
        t('tooltip.listSign'),
        o.asOf ? t('tooltip.flowAsOf', { date: Fmt.fmtDayMonth(o.asOf) }) : null,
        t('tooltip.listFilters'),
      ],
    });
  }

  /**
   * Total indisponível de um dia ou de uma lista filtrada: o recorte na
   * composição, o resultado sem valor e uma nota por causa de exclusão. A ordem
   * segue a do `aggregate`: o corte de hoje vem antes da classificação de fluxo.
   * @param {any[]} transactions @param {{asOf?: string|null, scope?: string}} [o]
   * @returns {string}
   */
  function noTotalTip(transactions, o = {}) {
    const source = Array.isArray(transactions)
      ? transactions.filter(row => row && !isPayslipLine(row)) : [];
    /** @type {Record<'future'|'transfer'|'offBudget'|'currency'|'other', number>} */
    const causes = { future: 0, transfer: 0, offBudget: 0, currency: 0, other: 0 };
    for (const transaction of source) {
      if (o.asOf && transaction.date > o.asOf) { causes.future += 1; continue; }
      if (transaction.offBudget) { causes.offBudget += 1; continue; }
      if (currencyOf(transaction) !== 'BRL') { causes.currency += 1; continue; }
      if (isTransfer(transaction) || transaction.flowKind === 'interna') { causes.transfer += 1; continue; }
      if (!isBudgetBrlFlow(transaction)) causes.other += 1;
    }
    const cause = (kind) => causes[kind] ? t('tooltip.noTotal.' + kind, {
      count: causes[kind], amount: context.number(causes[kind]),
    }) : null;
    return TooltipBlocks.tooltipText({
      composition: [
        o.scope ? t('tooltip.noTotalScope', { scope: o.scope }) : null,
        t('tooltip.noTotalCount', { count: context.number(source.length) }),
      ],
      result: [t('tooltip.noTotalResult')],
      notes: source.length
        ? [cause('future'), cause('transfer'), cause('offBudget'), cause('currency'), cause('other')]
        : [t('tooltip.noTotalEmpty')],
    });
  }

  function normalizeText(value) {
    return TextFold.foldKeepSpaces(value || '');
  }

  // ─── RECORTE DE DATA ───────────────────────────────────────────────────────
  // O Resumo diário fala de um dia e o semanal de uma semana; sem recorte, o
  // link dos dois caía no mês inteiro. `de`/`ate` são inclusivos e vêm da URL,
  // que é entrada de fora: tudo que não for intervalo válido devolve `null` e a
  // página abre no mês, sem erro na cara de quem clicou num e-mail antigo.

  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  // Teto de janela. Um trimestre cobre o semanal e o diário com folga; acima
  // disso o recorte deixaria de ser recorte e a página teria de buscar meses
  // demais para desenhar uma lista que ninguém lê inteira.
  const MAX_RANGE_DAYS = 92;

  /** Data ISO que EXISTE — `new Date('2026-02-31')` não lança, rola para março. */
  function _isRealDate(iso) {
    if (!ISO_DATE.test(iso)) return false;
    const date = new Date(iso + 'T12:00:00Z');
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso;
  }

  function _daysBetween(de, ate) {
    return Math.round((new Date(ate + 'T12:00:00Z').getTime()
      - new Date(de + 'T12:00:00Z').getTime()) / 86400000);
  }

  /** A regra de validade do intervalo, UMA vez: vale para a URL do e-mail e para
   * o seletor da página. Duas cópias divergiriam no dia em que o teto mudasse, e
   * o picker aceitaria o que o link recusa.
   * @param {string|null|undefined} de @param {string|null|undefined} ate
   * @returns {{ok: boolean, range?: {de: string, ate: string},
   *            reason?: 'ausente'|'data'|'ordem'|'janela'}} */
  function normalizeRange(de, ate) {
    const from = String(de || '').trim();
    const to = String(ate || from).trim();
    if (!from) return { ok: false, reason: 'ausente' };
    if (!_isRealDate(from) || !_isRealDate(to)) return { ok: false, reason: 'data' };
    const span = _daysBetween(from, to);
    if (span < 0) return { ok: false, reason: 'ordem' };
    if (span + 1 > MAX_RANGE_DAYS) return { ok: false, reason: 'janela' };
    return { ok: true, range: { de: from, ate: to } };
  }

  /** Por que o intervalo foi recusado, na língua de quem escolheu a data.
   * @param {'ausente'|'data'|'ordem'|'janela'} reason
   * @param {import('../lib/i18n-shared.js').LocaleContext} [context] @returns {string} */
  function rangeRejection(reason, context) {
    if (context) return context.t('monthPicker.errors.' + reason, { value: context.number(MAX_RANGE_DAYS) });
    if (reason === 'ordem') return 'A data final vem antes da inicial.';
    if (reason === 'janela') return `O intervalo vai até ${MAX_RANGE_DAYS} dias.`;
    if (reason === 'data') return 'Data inválida.';
    return 'Escolha a data inicial.';
  }

  /** `?de=YYYY-MM-DD[&ate=YYYY-MM-DD]` → `{de, ate}`, ou `null`.
   * @param {string} search @returns {{de: string, ate: string}|null} */
  function parseDateRange(search) {
    let params;
    try { params = new URLSearchParams(String(search || '')); } catch { return null; }
    const result = normalizeRange(params.get('de'), params.get('ate'));
    return result.ok ? result.range : null;
  }

  /** Meses YYYY-MM que o intervalo toca — dois quando a semana cruza a virada.
   * @param {{de: string, ate: string}|null} range @returns {string[]} */
  function monthsInRange(range) {
    if (!range) return [];
    const months = [];
    for (let cursor = range.de.slice(0, 7); cursor <= range.ate.slice(0, 7);) {
      months.push(cursor);
      const [year, month] = cursor.split('-').map(Number);
      cursor = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
    }
    return months;
  }

  /** O recorte em português, para a faixa de contexto: "13/09 a 19/09".
   * @param {{de: string, ate: string}|null} range @returns {string} */
  function rangeLabel(range) {
    if (!range) return '';
    return Fmt.fmtDateRange(range.de, range.ate);
  }

  // ─── GRÁFICOS DA PÁGINA ───────────────────────────────────────────────────
  // "Gasto" = a despesa líquida da fonte única (`flowKind === 'despesa'`): saída
  // menos reembolso/estorno na categoria de despesa, sem transferência, conta
  // fora do orçamento nem moeda diferente de BRL. É a mesma conta da rosca do
  // Dashboard (`actual/fluxo.js`): grupo com líquido ≤ 0 não tem barra. Valores
  // em centavos, como `amount`.

  /** Valor do filtro `?grupo=` para lançamento sem grupo (sem categoria). */
  const NO_GROUP = 'sem-grupo';

  /** @param {any} transaction @returns {string} */
  function groupKeyOf(transaction) {
    return transaction?.groupId || NO_GROUP;
  }

  /** O deep link `?grupo=` só vale se algum lançamento carregado for desse grupo.
   * @param {unknown} param @param {any[]} transactions @returns {string} */
  function validGroupParam(param, transactions) {
    const value = String(param || '').trim();
    if (!value) return '';
    return (transactions || []).some(transaction => groupKeyOf(transaction) === value) ? value : '';
  }

  /** @param {any[]|null|undefined} transactions @param {string} [asOf] */
  function _spendingRows(transactions, asOf) {
    return (Array.isArray(transactions) ? transactions : [])
      .filter(transaction => transaction?.flowKind === 'despesa' && (!asOf || transaction.date <= asOf));
  }

  /** @param {Map<string, any>} map @param {number} total */
  function _rank(map, total) {
    return [...map.values()].filter(entry => entry.value > 0).sort((a, b) => b.value - a.value)
      .map(entry => ({ ...entry, pct: total > 0 ? entry.value / total * 100 : 0 }));
  }

  /**
   * Gasto líquido por grupo de categorias, do maior ao menor.
   * @param {any[]|null|undefined} transactions @param {{asOf?: string}} [o]
   * @returns {{total: number, groups: Array<{id: string, name: string|null, value: number, pct: number}>}}
   */
  function spendingByGroup(transactions, { asOf } = {}) {
    const map = new Map();
    for (const transaction of _spendingRows(transactions, asOf)) {
      const id = groupKeyOf(transaction);
      const entry = map.get(id) || { id, name: transaction.groupName || null, value: 0 };
      entry.value -= transaction.amount;
      map.set(id, entry);
    }
    const total = [...map.values()].reduce((sum, entry) => sum + Math.max(0, entry.value), 0);
    return { total, groups: _rank(map, total) };
  }

  /**
   * Maiores favorecidos por gasto líquido. Favorecido vazio é um só ('').
   * @param {any[]|null|undefined} transactions @param {{asOf?: string, limit?: number}} [o]
   * @returns {{total: number, items: Array<{name: string, value: number, pct: number}>}}
   */
  function topPayees(transactions, { asOf, limit = 5 } = {}) {
    const map = new Map();
    for (const transaction of _spendingRows(transactions, asOf)) {
      const name = String(transaction.payeeName || '').trim();
      const entry = map.get(name) || { name, value: 0 };
      entry.value -= transaction.amount;
      map.set(name, entry);
    }
    const total = [...map.values()].reduce((sum, entry) => sum + Math.max(0, entry.value), 0);
    return { total, items: _rank(map, total).slice(0, limit) };
  }

  /**
   * Gasto acumulado dia a dia (índice 0 = dia 1). Lançamento depois de `days`
   * não entra; o dia sem gasto repete o acumulado anterior.
   * @param {any[]|null|undefined} transactions @param {number} days @returns {number[]}
   */
  function cumulativeByDay(transactions, days) {
    const perDay = Array.from({ length: Math.max(0, days) }, () => 0);
    for (const transaction of _spendingRows(transactions)) {
      const day = Number(String(transaction.date).slice(8, 10));
      if (day >= 1 && day <= perDay.length) perDay[day - 1] -= transaction.amount;
    }
    let running = 0;
    return perDay.map(value => (running += value));
  }

  /**
   * Média, dia a dia, de acumulados de meses diferentes. Mês mais curto que o
   * dia pedido conta o acumulado final dele (fevereiro vale 28 dias de gasto
   * no dia 31). Sem série, não há média.
   * @param {number[][]} series @param {number} days @returns {number[]|null}
   */
  function averageCumulative(series, days) {
    if (!series.length) return null;
    return Array.from({ length: Math.max(0, days) }, (_, index) => {
      let sum = 0;
      for (const serie of series) sum += serie.length ? serie[Math.min(index, serie.length - 1)] : 0;
      return sum / series.length;
    });
  }

  /** @param {string} month YYYY-MM */
  function _daysInMonth(month) {
    const [year, number] = month.split('-').map(Number);
    return new Date(Date.UTC(year, number, 0)).getUTCDate();
  }

  /** Os 3 meses anteriores a `month`, do mais novo ao mais velho. @param {string} month */
  function previousMonths(month, count = 3) {
    let [year, number] = month.split('-').map(Number);
    const out = [];
    for (let i = 0; i < count; i++) {
      number -= 1;
      if (number === 0) { number = 12; year -= 1; }
      out.push(`${year}-${String(number).padStart(2, '0')}`);
    }
    return out;
  }

  /**
   * Acumulado do mês exibido × média do acumulado dos meses anteriores no mesmo
   * dia. O mês corrente vai até hoje; o passado, até o fim; o futuro não tem dias.
   * Mês anterior sem NENHUM lançamento (`rawCount`, antes dos filtros, ou
   * `transactions`) é ausência de histórico, não gasto zero, e fica fora da média.
   * @param {{month: string, today: string, current: any[],
   *   history: Array<{month: string, transactions: any[], rawCount?: number}>}} o
   */
  function monthComparison({ month, today, current, history }) {
    const thisMonth = today.slice(0, 7);
    const days = month > thisMonth ? 0 : month === thisMonth ? Number(today.slice(8, 10)) : _daysInMonth(month);
    const known = (history || []).filter(entry => (entry.rawCount ?? entry.transactions.length) > 0);
    const series = known.map(entry => cumulativeByDay(entry.transactions, _daysInMonth(entry.month)));
    return {
      days,
      partial: month === thisMonth,
      current: cumulativeByDay(current, days),
      average: days ? averageCumulative(series, days) : null,
      historyCount: known.length,
    };
  }

  /** Resumo de uma linha do painel recolhido. */
  function chartsSummary({ groups, comparison, payees }) {
    const last = comparison.days - 1;
    // Favorecido vazio é ausência de cadastro, não um favorecido.
    const named = payees.items.find(item => item.name);
    return {
      topGroup: groups.groups[0] ? { name: groups.groups[0].name, pct: groups.groups[0].pct } : null,
      accumulated: last >= 0 ? comparison.current[last] : null,
      average: last >= 0 && comparison.average ? comparison.average[last] : null,
      topPayee: named ? { name: named.name, value: named.value } : null,
    };
  }

  /** Chave de comparação da tag: sem `#` inicial e sem caixa, como a fonte única. */
  function tagKey(value) {
    return String(value ?? '').replace(/^#+/, '').toLowerCase();
  }

  /** Nome digitado no campo de tag: `#` opcional, sem espaço/# interno, até 64
   * caracteres. Validação de entrada, não parser de nota. */
  function normalizeTagInput(value) {
    if (typeof value !== 'string') return null;
    const name = value.trim().replace(/^#+/, '');
    if (!name || name.length > 64 || /[#\s]/u.test(name)) return null;
    return name;
  }

  /** Filtro de tags combinado com o painel existente. A correspondência é
   * EXATA pela chave (`#viagem` não casa com `#viagem-2026`). `tagMode` decide
   * entre qualquer uma / todas / nenhuma das tags escolhidas; `tagPresence`
   * filtra a existência de qualquer tag. */
  function matchesTags(transaction, state) {
    const tags = new Set((transaction.tags || []).map(tagKey).filter(Boolean));
    if (state.tagPresence === 'with' && !tags.size) return false;
    if (state.tagPresence === 'without' && tags.size) return false;
    const selected = [...new Set((state.tags || []).map(tagKey).filter(Boolean))];
    if (!selected.length) return true;
    const hits = selected.filter(key => tags.has(key)).length;
    if (state.tagMode === 'all') return hits === selected.length;
    if (state.tagMode === 'none') return hits === 0;
    return hits > 0;
  }

  /** @param {any} transaction */
  function accountKeyOf(transaction) {
    return isPayslipLine(transaction) ? PAYSLIP_ACCOUNT : transaction.accountName;
  }

  function matchesTransaction(transaction, state, query = normalizeText(state.q).trim()) {
    if (!matchesTags(transaction, state)) return false;
    if (state.installments && !transaction.installment) return false;
    if (state.billMonth && (!transaction.installment
      || installmentLocale().billMonthOf(transaction.installment, transaction.date) !== state.billMonth)) return false;
    if (state.de && transaction.date < state.de) return false;
    if (state.ate && transaction.date > state.ate) return false;
    if (state.kind === 'in' && !(transaction.amount > 0 && !isTransfer(transaction))) return false;
    if (state.kind === 'out' && !(transaction.amount < 0 && !isTransfer(transaction))) return false;
    // Conta encerrada fica fora do perímetro de caixa: Relatórios e Dashboard não contam a transferência dela.
    if (state.kind === 'xfer' && (!isTransfer(transaction) || transaction.accountClosed)) return false;
    if (state.scope === 'on' && transaction.offBudget) return false;
    if (state.scope === 'off' && !transaction.offBudget) return false;
    if (state.acct && accountKeyOf(transaction) !== state.acct) return false;
    if (state.cat && transaction.categoryName !== state.cat) return false;
    if (state.grupo && groupKeyOf(transaction) !== state.grupo) return false;
    if (!query) return true;
    const haystack = [
      transaction.description,
      transaction.notes,
      transaction.payeeName,
      transaction.importedDescription,
      transaction.categoryName,
      transaction.accountName,
    ].map(normalizeText).join(' ');
    return haystack.includes(query);
  }

  // Repouso dos filtros que moram no painel recolhível do telefone. A página nasce
  // assim, e o selo do botão "Filtros" conta quem saiu daqui — "No orçamento" é
  // repouso, não filtro aplicado. Busca e recorte de data ficam de fora: os dois
  // continuam à vista com o painel fechado.
  const FILTER_REST = Object.freeze({
    kind: 'all', acct: '', cat: '', scope: 'on', installments: false,
    tags: Object.freeze([]), tagMode: 'any', tagPresence: 'any',
  });

  /** @param {Record<string, unknown>} state estado de filtros da página @returns {number} */
  function hiddenFilterCount(state) {
    let count = 0;
    for (const key of /** @type {const} */ (['kind', 'acct', 'cat', 'scope', 'installments', 'tagMode', 'tagPresence'])) {
      if (key === 'installments' && !state[key]) continue;
      const value = key === 'tagMode' || key === 'tagPresence' ? (state[key] || 'any') : state[key];
      if (value !== FILTER_REST[key]) count += 1;
    }
    if (Array.isArray(state.tags) && state.tags.length) count += 1;
    return count;
  }

  function reconcileFilters(state, transactions) {
    const accounts = new Set(transactions.map(accountKeyOf));
    const categories = new Set(transactions.map(transaction => transaction.categoryName).filter(Boolean));
    return {
      kind: state.kind,
      q: state.q,
      acct: state.acct && accounts.has(state.acct) ? state.acct : '',
      cat: state.cat && categories.has(state.cat) ? state.cat : '',
      scope: state.scope,
      ...(state.grupo !== undefined ? { grupo: state.grupo } : {}),
      ...(state.installments !== undefined ? { installments: state.installments } : {}),
      // Tags não se reconciliam contra a lista: a seleção pode continuar válida
      // quando uma edição remove a última ocorrência do mês, e apagá-la sozinha
      // mudaria o filtro sem o usuário pedir.
      ...(state.tags !== undefined ? { tags: Array.isArray(state.tags) ? [...state.tags] : [] } : {}),
      ...(state.tagMode !== undefined ? { tagMode: state.tagMode } : {}),
      ...(state.tagPresence !== undefined ? { tagPresence: state.tagPresence } : {}),
      // O recorte de data não se reconcilia contra a lista: ele é o que MANDA
      // buscar essa lista. Zerá-lo aqui apagaria o deep link no primeiro render.
      de: state.de || '',
      ate: state.ate || '',
    };
  }

  // Cluster inicial completo: pictograma simples ou com modificador de pele,
  // sequência ZWJ, bandeira regional e keycap. Esta é a fonte única tanto dos
  // badges de categoria quanto dos nomes de grupo no Dashboard.
  const LEADING_EMOJI = /^(?:(?:\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*?)|(?:\p{Regional_Indicator}{2})|(?:[#*0-9]\uFE0F?\u20E3))\s+/u;

  function sortLabels(labels) {
    return sortByLabel(labels, label => label);
  }

  // Itens em ordem alfabética do rótulo, sem olhar o emoji do começo ("💡 Água"
  // é A). Estável e sem mutar a lista. As grades de Relatórios e da Projeção
  // ordenam grupos e categorias por aqui.
  function sortByLabel(items, labelOf) {
    const compare = context ? context.compare : new Intl.Collator('pt-BR', { sensitivity: 'base' }).compare;
    const key = item => String(labelOf(item)).replace(LEADING_EMOJI, '');
    return items.slice().sort((a, b) => compare(key(a), key(b)));
  }

  // Fonte única do cluster de emoji inicial: o strip do sortLabels e o ícone da
  // categoria (components.js) leem do MESMO padrão, para as duas não divergirem.
  function categoryEmoji(name) {
    const match = String(name || '').match(LEADING_EMOJI);
    return match ? match[0].trim() : '';
  }

  // Complemento de categoryEmoji: o nome SEM o cluster de emoji inicial. O
  // ícone da célula do Dashboard imprime o emoji + este texto — o emoji não
  // pode repetir no texto.
  function categoryText(name) {
    return String(name || '').replace(LEADING_EMOJI, '').trim();
  }

  function transferLabel(transaction, context) {
    const counterparty = String(transaction?.transferAccount || '').trim();
    if (!counterparty) return '';
    if (context) return context.t('transaction.' + (transaction.amount > 0 ? 'from' : transaction.amount < 0 ? 'to' : 'with'), { name: counterparty });
    if (transaction.amount > 0) return `de ${counterparty}`;
    if (transaction.amount < 0) return `para ${counterparty}`;
    return `com ${counterparty}`;
  }

  /**
   * As contagens das revisões (`reviewCounts` de /api/transacoes) dizem o mesmo?
   * Só contagem conhecida é comparável: `null` (outro mês, falha ou payload
   * antigo do cache) nunca é "igual" — a página volta a perguntar.
   * @param {{category: number, payee: number}|null|undefined} a
   * @param {{category: number, payee: number}|null|undefined} b
   */
  function sameReviewCounts(a, b) {
    return Boolean(a && b) && a.category === b.category && a.payee === b.payee;
  }

  /**
   * Põe na lista o que o usuário acabou de gravar (categoria, favorecido e/ou
   * descrição) e que o payload ainda não traz — um cache vencido (o mês vizinho
   * do recorte, a revalidação da carga anterior) desfaria a edição na tela.
   * Cada campo sai de `overrides` assim que um payload o confirma; a linha sai
   * quando não sobra nenhum. A descrição exibida é a nota quando há nota
   * (`_buildMonthTransactions`), então a nota gravada a substitui.
   * @param {any[]} transactions
   * @param {Map<string, {categoryId?: string, categoryName?: string, notes?: string,
   *   descriptionText?: string, tags?: string[], payeeId?: string, payeeName?: string}>} overrides muta: perde o confirmado
   * @returns {any[]}
   */
  function applyEditOverrides(transactions, overrides) {
    if (!overrides.size) return transactions;
    return transactions.map(transaction => {
      const override = overrides.get(transaction.id);
      if (!override) return transaction;
      const pending = { ...override };
      if (pending.categoryId !== undefined && transaction.categoryId === pending.categoryId) {
        delete pending.categoryId;
        delete pending.categoryName;
      }
      // Nota e tags viajam juntas: confirmada a nota, o texto sem hashtags e os
      // chips também são os do servidor.
      if (pending.notes !== undefined && transaction.notes === pending.notes) {
        delete pending.notes;
        delete pending.descriptionText;
        delete pending.tags;
      }
      if (pending.payeeId !== undefined && transaction.payeeId === pending.payeeId) {
        delete pending.payeeId;
        delete pending.payeeName;
      }
      if (!Object.keys(pending).length) {
        overrides.delete(transaction.id);
        return transaction;
      }
      overrides.set(transaction.id, pending);
      const shown = { ...transaction, ...pending };
      if (pending.notes !== undefined) shown.description = pending.notes;
      return shown;
    });
  }

  /** Textos e formatos do parcelamento, sem depender da tradução das telas. */
  function installmentLocale() {
    const text = typeof module === 'object' && module.exports
      ? require('../lib/installments-text.js') : /** @type {any} */ (globalThis).InstallmentText;
    return {
      t: context ? (key, values) => context.t(key, values) : text.t,
      billMonthOf: text.billMonthOf,
      fmt: Fmt,
    };
  }

  function installmentView(installment, locale = installmentLocale(), currency = 'BRL') {
    if (!installment) return null;
    const t = (key, values) => locale.t('installments:' + key, values);
    const fmt = locale.fmt;
    const money = currency === 'USD' ? fmt.fmtUSD : fmt.fmtBRL;
    return {
      chip: `${installment.number ?? '?'}/${installment.total ?? '?'}`,
      label: !installment.total ? t('unknownTotalLabel') : installment.number ? t('label', { number: installment.number, total: installment.total })
        : t('unknownLabel', { total: installment.total }),
      purchaseDate: installment.purchaseDate ? t('purchaseDate', { date: fmt.fmtDayMonth(installment.purchaseDate) }) : '',
      total: installment.totalAmount ? t('purchaseTotal', { amount: money(installment.totalAmount) }) : '',
      bill: installment.billDueDate ? t('billDue', { date: fmt.fmtDayMonth(installment.billDueDate) })
        : installment.billMonth ? t('billMonth', { month: fmt.monthLabel(installment.billMonth, 'long') }) : '',
      coverage: installment.total ? t('coverage', { known: installment.linkedCount || 0, total: installment.total }) : t('unknownCoverage'),
      editHint: installment.linkState === 'complete'
        ? t('editAll', { count: installment.linkedCount }) : t('ambiguous'),
      transactions: (installment.transactions || []).map(transaction => ({
        chip: `${transaction.number}/${installment.total}`,
        date: fmt.fmtDayMonth(transaction.date), amount: fmt.fmtSigned(transaction.amount, { fmt: money }),
      })),
    };
  }

  /** Mesma ordem do servidor dentro do dia (`sort_order` e `id` decrescentes), para que duas
   * leituras do mesmo mês nunca troquem lançamentos de página. Sem `sortOrder` (cache antigo), vale a
   * ordem de chegada.
   * @param {{sortOrder?: number, id: string}} a @param {{sortOrder?: number, id: string}} b */
  function _sameDayOrder(a, b) {
    if (a.sortOrder === undefined || b.sortOrder === undefined) return 0;
    const bySort = b.sortOrder - a.sortOrder;
    if (bySort) return bySort;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  }

  /**
   * Fatia a lista (já filtrada) em páginas de `size` linhas, na ordem da tela: dias do mais
   * novo ao mais antigo. Um dia que atravessa a virada da página aparece nas duas, com as
   * linhas de cada uma; `all` traz o dia inteiro, para o total do cabeçalho não mudar.
   * @param {any[]} list @param {number} page índice base 0; fora do intervalo é ajustado
   * @param {number} size
   */
  function paginateByDay(list, page, size) {
    const byDay = new Map();
    for (const transaction of list) {
      if (!byDay.has(transaction.date)) byDay.set(transaction.date, []);
      byDay.get(transaction.date).push(transaction);
    }
    const ordered = [];
    for (const date of [...byDay.keys()].sort().reverse()) {
      ordered.push(...byDay.get(date).sort(_sameDayOrder));
    }
    const pageCount = Math.max(1, Math.ceil(ordered.length / size));
    const current = Math.min(Math.max(0, page), pageCount - 1);
    const start = current * size;
    const slice = ordered.slice(start, start + size);
    const days = [];
    for (const transaction of slice) {
      const last = days[days.length - 1];
      if (last && last.date === transaction.date) last.rows.push(transaction);
      else days.push({ date: transaction.date, all: byDay.get(transaction.date), rows: [transaction] });
    }
    return { days, page: current, pageCount, from: slice.length ? start + 1 : 0, to: start + slice.length, total: ordered.length };
  }

  // ─── CONCILIAÇÃO DO MERCADO LIVRE ─────────────────────────────────────────
  // A API entrega uma proposta por compra e, dentro dela, uma vaga por
  // pagamento/parcela. A tela só escolhe um lançamento por vaga; a pré-seleção
  // vem de `suggested`, nunca de "tem um candidato só" — um lançamento
  // disputado por dois pedidos também chega sozinho num deles.

  /** @param {any} slot */
  function _meliSlotKey(slot) {
    return String(slot?.slot ?? slot?.key ?? '');
  }

  /** @param {any} order */
  function _meliSlots(order) {
    return Array.isArray(order?.slots) ? order.slots : [];
  }

  /** @param {any} order */
  function meliInitialSelection(order) {
    /** @type {Record<string, string>} */
    const selection = {};
    for (const slot of _meliSlots(order)) {
      const suggested = (slot.candidates || []).find((/** @type {any} */ candidate) => candidate.suggested);
      if (suggested) selection[_meliSlotKey(slot)] = suggested.transactionId;
    }
    return selection;
  }

  /** Todas as vagas têm um candidato escolhido, e nenhum lançamento resolve
   * duas vagas ao mesmo tempo.
   * @param {any} order @param {Record<string, string>|undefined} selection */
  function meliOrderReady(order, selection) {
    const slots = _meliSlots(order);
    if (!slots.length) return false;
    const chosen = slots.map(slot => selection?.[_meliSlotKey(slot)] || '');
    if (chosen.some(id => !id) || new Set(chosen).size !== chosen.length) return false;
    return slots.every((slot, index) => (slot.candidates || [])
      .some((/** @type {any} */ candidate) => candidate.transactionId === chosen[index]));
  }

  /** Pedidos que o servidor marca como elegíveis ao lote (pré-seleção válida e sem disputa em todas as vagas).
   * Pedido com escolha manual fica de fora: o lote só aplica a sugestão automática.
   * @param {any[]} proposals @param {Record<string, Record<string, string>>} [manual] */
  function meliUniqueOrders(proposals, manual = {}) {
    return (Array.isArray(proposals) ? proposals : []).filter(order => order?.batchEligible === true
      && _meliSlots(order).length > 0 && Object.keys(manual[String(order.orderId)] || {}).length === 0);
  }

  /** Escolhas manuais sobrevivem a uma releitura desde que o lançamento continue candidato da mesma vaga.
   * @param {any[]} proposals @param {Record<string, Record<string, string>>|undefined} manual */
  function meliKeepManual(proposals, manual = {}) {
    /** @type {Record<string, Record<string, string>>} */
    const kept = {};
    for (const order of Array.isArray(proposals) ? proposals : []) {
      const old = manual?.[order.orderId] || {};
      /** @type {Record<string, string>} */
      const valid = {};
      for (const slot of _meliSlots(order)) {
        const key = _meliSlotKey(slot);
        if (old[key] && (slot.candidates || []).some((/** @type {any} */ candidate) => candidate.transactionId === old[key])) {
          valid[key] = old[key];
        }
      }
      if (Object.keys(valid).length) kept[order.orderId] = valid;
    }
    return kept;
  }

  /** Seleção exibida: a sugestão atual do servidor com as escolhas manuais válidas por cima. Uma seleção automática
   * nunca é conservada — se a sugestão saiu, a vaga fica sem escolha.
   * @param {any[]} proposals @param {Record<string, Record<string, string>>|undefined} manual */
  function meliReconcileSelections(proposals, manual = {}) {
    const kept = meliKeepManual(proposals, manual);
    /** @type {Record<string, Record<string, string>>} */
    const next = {};
    for (const order of Array.isArray(proposals) ? proposals : []) {
      next[order.orderId] = { ...meliInitialSelection(order), ...kept[order.orderId] };
    }
    return next;
  }

  /** A escolha inclui um lançamento reivindicado por outra vaga ou fonte.
   * @param {any} order @param {Record<string, string>|undefined} selection */
  function meliSelectionDisputed(order, selection) {
    return _meliSlots(order).some(slot => (slot.candidates || []).some((/** @type {any} */ candidate) =>
      candidate.contested === true && candidate.transactionId === selection?.[_meliSlotKey(slot)]));
  }

  /** @param {any} order @param {Record<string, string>|undefined} selection */
  function meliApplyIds(order, selection) {
    return _meliSlots(order).map(slot => selection?.[_meliSlotKey(slot)] || '').filter(Boolean);
  }

  /** @param {any} order */
  function meliOrderTotalCents(order) {
    return _meliSlots(order).reduce((total, slot) =>
      total + (Number.isFinite(slot?.expectedCents) ? slot.expectedCents : 0), 0);
  }

  /** Rótulo da vaga sem confiar em texto do servidor: a chave `pagamento.parcela`
   * já diz se é pagamento único ou parcela. O total vem do pagamento
   * (`installments`); sem ele, mostra só o número da parcela. Reembolso tem rótulo próprio.
   * @param {any[]} slots @param {any} slot */
  function meliSlotLabel(slots, slot) {
    if (slot?.refund === true) return t('meli.refund');
    const key = _meliSlotKey(slot);
    const [payment, number] = key.split('.');
    if (number) {
      const total = Number(slot?.installments);
      return total >= Number(number)
        ? t('meli.slotInstallment', { number: Number(number), total })
        : t('meli.slotInstallmentNoTotal', { number: Number(number) });
    }
    const payments = (slots || []).filter(item => !_meliSlotKey(item).includes('.'));
    const ordinal = /^\d+$/.test(payment) ? Number(payment) + 1 : null;
    return payments.length > 1 && ordinal !== null
      ? t('meli.slotPaymentNumber', { number: ordinal })
      : t('meli.slotPayment');
  }

  /** Meio de pagamento da proposta no idioma da tela. O servidor manda o meio estruturado
   * ({kind: 'pix'|'card'|'text', brand, last4}); texto antigo ("Visa final 1234", "Pix") ainda é aceito.
   * Vazio quando o servidor não informou.
   * @param {any} slot */
  function meliMethodLabel(slot) {
    let method = slot?.method;
    if (typeof method === 'string') {
      const text = method.trim();
      const card = /^(?:(.+?)\s+)?final\s+(\d{4})$/i.exec(text);
      if (/^pix$/i.test(text)) method = { kind: 'pix' };
      else if (card) method = { kind: 'card', brand: card[1], last4: card[2] };
      else return text;
    }
    if (!method || typeof method !== 'object') return '';
    if (method.kind === 'pix') return t('meli.method.pix');
    if (method.kind === 'text') return typeof method.text === 'string' ? method.text : '';
    if (method.kind !== 'card') return '';
    const last4 = typeof method.last4 === 'string' ? method.last4 : '';
    if (!last4) return typeof method.brand === 'string' ? method.brand : '';
    return method.brand ? t('meli.method.card', { brand: method.brand, last4 }) : t('meli.method.cardNoBrand', { last4 });
  }

  /** Valor com sinal de reembolso (só crédito leva "+"); o formato do dinheiro continua o do locale.
   * @param {number} cents @param {boolean} refund */
  function meliSigned(cents, refund) {
    const value = Fmt.fmtBRL(Number.isFinite(cents) ? cents : 0);
    return refund ? `+${value}` : value;
  }

  const MELI_SOURCES = ['amazon', 'mercado-livre'];
  const sourceOf = (/** @type {any} */ proposal) => (MELI_SOURCES.includes(proposal?.source) ? proposal.source : 'mercado-livre');

  /** Fontes presentes nas propostas, em ordem estável; proposta sem fonte vem do Mercado Livre.
   * @param {any[]} proposals */
  function meliSources(proposals) {
    return MELI_SOURCES.filter(source => (Array.isArray(proposals) ? proposals : []).some(item => sourceOf(item) === source));
  }

  /** Junta a leitura nova com a anterior: fonte que falhou mantém as propostas que já estavam na tela
   * e entra em `stale`; fonte desconectada ou sem propostas sai da lista.
   * @param {any[]} previous @param {Array<{source: string, proposals?: any[], failed?: boolean}>} results
   * @returns {{proposals: any[], stale: string[]}} */
  function meliMergeProposals(previous, results) {
    const proposals = [];
    const stale = [];
    for (const result of Array.isArray(results) ? results : []) {
      if (result?.failed) {
        stale.push(result.source);
        proposals.push(...(Array.isArray(previous) ? previous : []).filter(item => sourceOf(item) === result.source));
      } else {
        proposals.push(...(Array.isArray(result?.proposals) ? result.proposals : []));
      }
    }
    return { proposals, stale };
  }

  /** Link do sino (`?conciliar=<fonte>`): abre o painel só se a fonte pedida tem proposta pendente; fonte
   * desconhecida ou sem proposta é só a página.
   * @param {string|null|undefined} param @param {any[]} proposals */
  function meliAutoOpen(param, proposals) {
    return MELI_SOURCES.includes(String(param)) && meliSources(proposals).includes(String(param));
  }

  /** @param {string} source */
  function meliSourceLabel(source) {
    return t('meli.source.' + (MELI_SOURCES.includes(source) ? source : 'mercado-livre'));
  }

  /** @param {string[]} sources fontes das últimas propostas exibidas */
  function meliEmptyHint(sources) {
    const known = MELI_SOURCES.filter(source => sources.includes(source));
    const key = known.length > 1 ? 'emptyHintMixed' : known[0] === 'amazon' ? 'emptyHintAmazon'
      : known[0] ? 'emptyHint' : 'emptyHintNone';
    return t('meli.' + key);
  }

  /** @param {any[]} proposals */
  function meliPanelTitle(proposals) {
    const sources = meliSources(proposals);
    return t(sources.length > 1 ? 'meli.panelTitleMixed' : sources[0] === 'amazon' ? 'meli.panelTitleAmazon' : 'meli.panelTitle');
  }

  /** O débito não tem o valor da parcela esperada (pode ser o total do pedido cobrado de uma vez): explica
   * o número ambíguo; vazio quando o valor bate ou a vaga não é parcela.
   * @param {any} slot @param {any} candidate */
  function meliAmountHint(slot, candidate) {
    const expected = slot?.expectedCents;
    const amount = candidate?.amountCents;
    if (!(Number(slot?.installments) > 1) || !Number.isFinite(expected) || !Number.isFinite(amount)) return '';
    if (Math.abs(amount - expected) <= 1) return '';
    return t('meli.hintAmount', { installment: Fmt.fmtBRL(expected), amount: Fmt.fmtBRL(amount) });
  }

  /** O débito tem o valor esperado da vaga (tolerância de 1 centavo); só o que difere merece destaque.
   * @param {any} slot @param {any} candidate */
  function meliCandidateDiffers(slot, candidate) {
    const expected = slot?.expectedCents;
    const amount = candidate?.amountCents;
    if (!Number.isFinite(expected) || !Number.isFinite(amount)) return true;
    return Math.abs(amount - expected) > 1;
  }

  /** Com uma só vaga, o valor dela é o do pedido (já exibido no cabeçalho): mostrá-lo de novo repete o número.
   * @param {any} order @param {any} slot */
  function meliShowSlotValue(order, slot) {
    const slots = _meliSlots(order);
    return slots.length > 1 || !Number.isFinite(slot?.expectedCents) || slot.expectedCents !== meliOrderTotalCents(order);
  }

  /** Vaga com 2+ débitos candidatos e nenhum escolhido: o usuário precisa decidir.
   * @param {any} slot @param {Record<string, string>|undefined} selection */
  function meliNeedsChoice(slot, selection) {
    return (slot?.candidates || []).length > 1 && !selection?.[_meliSlotKey(slot)];
  }

  /** Subtítulo do banner: a fonte quando há mais de uma; senão o valor das parcelas ainda a conciliar.
   * @param {any[]} proposals */
  function meliBannerSub(proposals) {
    const sources = meliSources(proposals);
    const total = (Array.isArray(proposals) ? proposals : []).reduce((sum, order) =>
      sum + (order?.refund === true ? 0 : meliOrderTotalCents(order)), 0);
    if (sources.length > 1 || !(total > 0)) return sources.map(meliSourceLabel).join(' · ');
    return t('meli.bannerTotal', { amount: Fmt.fmtBRL(total) });
  }

  /** O valor do pedido é a soma das parcelas esperadas; o total na loja pode diferir.
   * @param {any} order */
  function meliOrderValueHint(order) {
    return _meliSlots(order).some(slot => Number(slot?.installments) > 1) ? t('meli.hintOrderSum') : '';
  }

  // Códigos da integração que a tela conhece. Mensagem própria sempre; o texto
  // do servidor nunca vira interface.
  const MELI_ERRORS = new Set([
    'MELI_TRANSACTION_ALREADY_APPLIED', 'MELI_PROPOSAL_NOT_FOUND', 'MELI_REQUEST_INVALID',
    'MELI_AUTH_REQUIRED', 'MELI_ACCESS_DENIED', 'MELI_RATE_LIMITED', 'MELI_STORAGE_ERROR',
    'MELI_CONFIG_INVALID', 'MELI_STATE_INVALID', 'MELI_CONSENT_DENIED', 'MELI_OFFLINE_ACCESS_REQUIRED',
    'MELI_UPSTREAM_ERROR', 'MELI_UPSTREAM_INVALID', 'MELI_DISABLED', 'MELI_BUSY',
    'MELI_PROPOSAL_CONFLICT', 'AMAZON_PROPOSAL_CONFLICT', 'MELI_NOT_APPLIED', 'MELI_PARTIAL', 'MELI_BODY_INVALID', 'MELI_INTERNAL_ERROR', 'MELI_SPLIT_UNSUPPORTED', 'sdk_busy',
    'AMAZON_TRANSACTION_ALREADY_APPLIED', 'AMAZON_PROPOSAL_NOT_FOUND', 'AMAZON_REQUEST_INVALID', 'AMAZON_SPLIT_UNSUPPORTED',
    'AMAZON_SESSION_INVALID', 'AMAZON_SESSION_REQUIRED',
    'AMAZON_STORAGE_ERROR', 'AMAZON_CONFIG_INVALID', 'AMAZON_BODY_INVALID', 'AMAZON_INTERNAL_ERROR',
  ]);

  /** Resultado de `/proposals/apply`: sucesso só com algo aplicado e nada ignorado.
   * @param {any} result @returns {'ok'|'partial'|'failed'|'dryRun'} */
  function meliApplyOutcome(result) {
    if (result?.dryRun) return 'dryRun';
    const applied = Array.isArray(result?.applied) ? result.applied.length : 0;
    const skipped = Array.isArray(result?.skipped) ? result.skipped.length : 0;
    if (!applied) return 'failed';
    return skipped ? 'partial' : 'ok';
  }

  /** @param {string} code */
  function meliError(code) {
    return t('meli.errors.' + (MELI_ERRORS.has(code) ? code : 'MELI_INTERNAL_ERROR'));
  }

  /** Own failures have stable codes; external text is never translated or parsed. */
  function responseError(data, status) {
    if (!context) return data?.error || (status ? `HTTP ${status}` : 'erro desconhecido');
    if (data?.code && HTTP_CODES.includes(data.code)) return context.t('transacoes:http.' + data.code, data.params);
    const detail = data?.error || (status ? `HTTP ${status}` : '');
    return detail ? context.t('transacoes:http.technical', { detail }) : context.t('transacoes:http.unknown');
  }

  const HTTP_CODES = ['dataFailed', 'operationFailed', 'invalidItems', 'invalidCategoryBody',
    'invalidNotesBody', 'invalidTagBody', 'invalidTagName', 'syncBusy', 'invalidCategory',
    'sessionExpired', 'missing', 'offbudget', 'split', 'transfer', 'closed'];

  return {
    createForLocale: locale => factory(Fmt.createForLocale(locale), locale, TooltipBlocks),
    flowScopeTip,
    listTotalsTip,
    noTotalTip,
    flowValueClass,
    scheduleState,
    scheduleLink,
    signedValueClass,
    rowValueClass,
    isLinkedTransfer,
    isTransferRow,
    installmentLocale,
    installmentView,
    responseError,
    applyEditOverrides,
    currencyOf,
    sameReviewCounts,
    paginateByDay,
    flagForCurrency,
    meliInitialSelection,
    meliOrderReady,
    meliUniqueOrders,
    meliReconcileSelections,
    meliKeepManual,
    meliSelectionDisputed,
    meliApplyIds,
    meliOrderTotalCents,
    meliSlotLabel,
    meliMethodLabel,
    meliSigned,
    meliSources,
    meliMergeProposals,
    meliAutoOpen,
    meliSourceLabel,
    meliPanelTitle,
    meliEmptyHint,
    meliAmountHint,
    meliCandidateDiffers,
    meliShowSlotValue,
    meliNeedsChoice,
    meliBannerSub,
    meliOrderValueHint,
    meliApplyOutcome,
    meliError,
    FILTER_REST,
    hiddenFilterCount,
    tagKey,
    normalizeTagInput,
    matchesTags,
    aggregate,
    PAYSLIP_ACCOUNT,
    isPayslipLine,
    withPayslipLines,
    monthAggregate,
    normalizeText,
    matchesTransaction,
    NO_GROUP,
    groupKeyOf,
    validGroupParam,
    spendingByGroup,
    topPayees,
    cumulativeByDay,
    averageCumulative,
    previousMonths,
    monthComparison,
    chartsSummary,
    monthsInRange,
    normalizeRange,
    parseDateRange,
    rangeRejection,
    rangeLabel,
    reconcileFilters,
    sortLabels,
    sortByLabel,
    categoryEmoji,
    categoryText,
    transferLabel,
  };
}));
