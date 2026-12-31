'use strict';
// @ts-check
//
// Dívida ou Reserva — para onde vai o próximo real livre.
//
// A regra-base é o maior juro primeiro, com duas exceções que só a taxa erraria:
//
// 1. Crédito rotativo (cheque especial em uso, cartão em rotativo) vem antes de
//    tudo, inclusive sem taxa conhecida: é o crédito mais caro e pagar reabre o
//    limite — o dinheiro continua ao alcance. Entra junto a parcelada cuja taxa
//    mensal passa da MÉDIA entre a do cheque especial e a do rendimento da
//    Reserva (`costlyThreshold`). Sem imprevisto, quitar ganha taxa − rendimento;
//    com imprevisto, guardar ganha cheque especial − taxa (sem Reserva, o dinheiro
//    sairia do cheque especial). Com chance p de precisar do dinheiro, quitar vale
//    quando taxa ≥ (1 − p)·rendimento + p·cheque especial; a média é p = 1/2 —
//    conservadora, porque ninguém precisa da Reserva em metade dos meses.
// 2. Reserva de 1 mês de Fixos antes de antecipar parcela mais barata que o
//    cheque especial: parcela antecipada não volta, e sem esse mês o próximo
//    imprevisto cai no cheque especial, que custa mais do que ela.
// 3. Empréstimos parcelados, do maior custo anual ao menor; sem taxa no fim.
// 4. Reserva completa (`plano.reserveTargetMonths`).
// 5. Consignado (`desconto: folha` no extrato) depois da Reserva: a prestação
//    sai do salário; se o emprego acabar, é a Reserva que paga.
//
// Dívida com custo anual CONHECIDO abaixo do que a Reserva rende (CDI depois do
// IR) vai para "Não antecipar": antecipá-la troca dinheiro que rende mais por
// dívida que custa menos.
//
// Fato, não estimativa: a taxa vem do extrato registrado, do CET da Pluggy, das
// condições cadastradas no app (empréstimo sem extrato e sem Pluggy) ou — no
// cheque especial — dos juros que o banco cobrou na conta, medidos. O rotativo
// do cartão, que a Pluggy não informa, usa a média do mercado publicada pelo BC
// (SGS 25477), rotulada como média (`rateSource: 'mercado'`). Sem fonte, a taxa é
// `null` e a tela diz isso. A divisão de um valor simulado é do
// navegador (`web/insights-model.js`); aqui só sai a escada.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb } = require('./db.js');
const { fetchFinancialPosition } = require('./position.js');
const { readPluggyCostRows } = require('./custo-dinheiro.js');
const { buildDebtSection } = require('./dividas-cartoes.js');
const { debtContractsStore } = require('./contratos-divida.js');
const { loansStore } = require('./loans-store.js');
const { billsStore } = require('./bills-store.js');
const { revolvingCards } = require('./bills.js');
const { indicadoresStore } = require('./indicadores-store.js');
const { conditionsStore } = require('./condicoes-divida.js');
const { readIndicators } = require('./indicadores.js');

/** IR da Reserva na comparação: a alíquota de aplicação acima de 720 dias. */
const RESERVE_INCOME_TAX = 0.15;
/** Janela da taxa medida do cheque especial: três meses de uso completos. */
const RATE_WINDOW_MONTHS = 3;
/** Uso médio mínimo (centavos) para a razão juros ÷ uso não ser ruído. */
const MIN_AVERAGE_USED = 10000;

/** @param {number} monthly @returns {number} */
function annualFromMonthly(monthly) {
  return (1 + monthly) ** 12 - 1;
}

/** @param {number} annual @returns {number} */
function monthlyFromAnnual(annual) {
  return (1 + annual) ** (1 / 12) - 1;
}

/**
 * Custo anual a partir do qual quitar vale mais do que guardar mesmo que o dinheiro
 * fizesse falta em metade dos meses: a média das taxas MENSAIS do cheque especial e
 * do rendimento da Reserva (sem rendimento conhecido, zero). Sem taxa medida do
 * cheque especial, `null`.
 * @param {number|null} emergencyRate @param {number|null} netYield
 * @returns {number|null}
 */
function costlyThreshold(emergencyRate, netYield) {
  if (emergencyRate === null) return null;
  const middle = (monthlyFromAnnual(emergencyRate) + monthlyFromAnnual(netYield ?? 0)) / 2;
  return annualFromMonthly(middle);
}

/** @typedef {{jurosConta: number, iof: number}} OverdraftCharges */

/**
 * Taxa mensal ponderada pelo uso: soma das cobranças ÷ soma dos saldos
 * médios dos meses comparáveis. O saldo ao fim de cada dia inclui seus deltas.
 * @param {{opening: number, deltas: Map<string, number>, months: Date[], charges: Map<string, OverdraftCharges>}} input
 * @returns {{monthly: number|null, rateMonths: string[]}}
 */
function measuredOverdraftRate({ opening, deltas, months, charges }) {
  const expectsIof = months.some(month => (charges.get(dates.monthKey(month))?.iof ?? 0) > 0);
  let balance = opening;
  let totalUsed = 0;
  let totalCharges = 0;
  const rateMonths = [];
  for (const month of months) {
    const key = dates.monthKey(month);
    const days = dates.endOfMonth(month).getDate();
    let used = 0;
    for (let day = 1; day <= days; day++) {
      balance += deltas.get(key + '-' + String(day).padStart(2, '0')) || 0;
      used += Math.max(0, -balance);
    }
    const charge = charges.get(key);
    if (!charge || charge.jurosConta <= 0 || (expectsIof && charge.iof <= 0) || used <= 0) continue;
    totalUsed += used / days;
    totalCharges += charge.jurosConta + charge.iof;
    rateMonths.push(key);
  }
  if (!rateMonths.length || totalUsed / rateMonths.length < MIN_AVERAGE_USED) {
    return { monthly: null, rateMonths: [] };
  }
  return { monthly: totalCharges / totalUsed, rateMonths };
}

/**
 * @typedef {{id: string, name: string, kind: 'chequeEspecial'|'rotativo'|'emprestimo'|'consignado',
 *   amount: number, annualRate: number|null,
 *   rateSource: 'medido'|'extrato'|'pluggy'|'condicoes'|'mercado'|null,
 *   installment: number|null, dueDate?: string, rateRefDate?: string|null, rateMonths?: string[]}} DebtItem
 * @typedef {{balance: number, minimum: number, minimumBasis: 'fixos'|'despesa', month: number,
 *   target: number, targetMonths: number}} ReserveInput
 * @typedef {{id: 'rotativo'|'reserva-minima'|'parceladas'|'reserva-completa'|'consignado'|'nao-antecipar',
 *   cap: number, items: DebtItem[], reserveFrom?: number, reserveTarget?: number}} LadderStep
 */

/** Custo anual desc; desconhecido por último. @param {DebtItem} a @param {DebtItem} b */
function _byRateDesc(a, b) {
  if (a.annualRate === null) return b.annualRate === null ? a.name.localeCompare(b.name) : 1;
  if (b.annualRate === null) return -1;
  return b.annualRate - a.annualRate;
}

/** @param {DebtItem[]} items */
function _sum(items) {
  return items.reduce((total, item) => total + item.amount, 0);
}

/**
 * Núcleo puro: dívidas, Reserva e rendimento → escada e ordem "só por juro".
 * `emergencyRate` é a menor taxa anual medida do cheque especial: o custo de ser
 * pego sem Reserva. `null` (sem medição) mantém a Reserva de 1 mês antes de toda
 * parcelada — o card não inventa teto. O teto de "dívida cara" sai de
 * `costlyThreshold` e volta no resultado, para a tela citá-lo.
 * @param {{
 *   overdrafts: DebtItem[], revolving: DebtItem[], loans: Array<DebtItem & {payroll: boolean}>,
 *   reserve: ReserveInput|null,
 *   reserveYield: {cdiAnnual: number, netAnnual: number, refDate: string|null}|null,
 *   emergencyRate?: number|null,
 * }} input
 * @returns {{steps: LadderStep[], ranking: DebtItem[], costlyThreshold: number|null}}
 */
function buildDestinationLadder({ overdrafts, revolving, loans, reserve, reserveYield, emergencyRate = null }) {
  const threshold = costlyThreshold(emergencyRate, reserveYield?.netAnnual ?? null);
  const cheaper = (/** @type {DebtItem} */ loan) => reserveYield !== null && loan.annualRate !== null
    && loan.annualRate < reserveYield.netAnnual;
  const asCostly = (/** @type {DebtItem} */ loan) => threshold !== null && loan.annualRate !== null
    && loan.annualRate >= threshold;
  const strip = (/** @type {DebtItem & {payroll?: boolean}} */ loan) => {
    const { payroll: _payroll, ...item } = loan;
    return item;
  };
  const costly = loans.filter(asCostly).map(strip).sort(_byRateDesc);
  const rest = loans.filter(l => !asCostly(l));
  // Crédito rotativo por custo (o cartão à média do mercado costuma passar o cheque
  // especial); a parcelada cara vem depois, porque pagar o rotativo reabre limite.
  const rotating = [...overdrafts, ...revolving].sort(_byRateDesc).concat(costly);
  const installments = rest.filter(l => !l.payroll && !cheaper(l)).map(strip).sort(_byRateDesc);
  const payroll = rest.filter(l => l.payroll && !cheaper(l)).map(strip).sort(_byRateDesc);
  const notAhead = rest.filter(cheaper).map(strip).sort(_byRateDesc);

  /** @type {LadderStep[]} */
  const steps = [{ id: 'rotativo', cap: _sum(rotating), items: rotating }];
  if (reserve) {
    steps.push({ id: 'reserva-minima', cap: Math.max(0, reserve.minimum - reserve.balance), items: [],
      reserveFrom: reserve.balance, reserveTarget: reserve.minimum });
  }
  if (installments.length) steps.push({ id: 'parceladas', cap: _sum(installments), items: installments });
  // Alvo que não passa do primeiro mês: a Reserva completa é a própria Reserva de 1 mês.
  if (reserve && reserve.target > reserve.minimum) {
    const from = Math.max(reserve.balance, reserve.minimum);
    steps.push({ id: 'reserva-completa', cap: Math.max(0, reserve.target - from), items: [],
      reserveFrom: reserve.balance, reserveTarget: reserve.target });
  }
  if (payroll.length) steps.push({ id: 'consignado', cap: _sum(payroll), items: payroll });
  if (notAhead.length) steps.push({ id: 'nao-antecipar', cap: 0, items: notAhead });

  // "Só juro": toda dívida por custo anual, sem Reserva e sem exceção. O
  // rotativo sem taxa fica à frente (é o mais caro do mercado); a parcelada sem
  // taxa, no fim.
  const rotatingOnly = [...overdrafts, ...revolving];
  const known = [...rotatingOnly, ...loans.map(strip)].filter(item => item.annualRate !== null).sort(_byRateDesc);
  const ranking = [
    ...rotatingOnly.filter(item => item.annualRate === null),
    ...known,
    ...loans.map(strip).filter(item => item.annualRate === null),
  ];
  return { steps, ranking, costlyThreshold: threshold };
}

/**
 * Juros e IOF da mesma conta podem cair em dias distintos do mês de cobrança.
 * A competência de uso é o mês civil anterior ao lançamento.
 * @param {ReturnType<typeof readPluggyCostRows>} rows
 */
function _chargesByUseMonth(rows) {
  /** @type {Map<string, Map<string, OverdraftCharges>>} */
  const accounts = new Map();
  for (const row of rows) {
    if (row.component !== 'jurosConta' && row.component !== 'iof') continue;
    const month = dates.monthKey(dates.monthsAgo(dates.parseAbDate(row.date), 1));
    const charges = accounts.get(row.accountId) ?? new Map();
    const charge = charges.get(month) ?? { jurosConta: 0, iof: 0 };
    charge[row.component] += row.amount;
    charges.set(month, charge);
    accounts.set(row.accountId, charges);
  }
  return accounts;
}

/**
 * Cheque especial: as contas em uso hoje viram dívida; a taxa é medida em toda
 * conta com limite, e a menor delas é o custo de ser pego sem Reserva.
 * @param {import('better-sqlite3').Database} db @param {Date} now
 * @returns {{items: DebtItem[], emergencyRate: number|null}}
 */
function _overdrafts(db, now) {
  const tomorrow = dates.abDateInt(dates.parseIso(dates.addDays(dates.isoDate(now), 1)));
  const withLimit = fetchFinancialPosition(tomorrow, db).contas
    .filter(conta => conta.tipo === 'caixa' && conta.limite !== null);
  if (!withLimit.length) return { items: [], emergencyRate: null };
  const months = Array.from({ length: RATE_WINDOW_MONTHS },
    (_, i) => dates.monthsAgo(now, RATE_WINDOW_MONTHS - i));
  const startInt = dates.abDateInt(months[0]);
  const lastUseDay = dates.abDateInt(new Date(now.getFullYear(), now.getMonth(), 0));
  const costRows = readPluggyCostRows(db, {
    startInt: dates.abDateInt(dates.monthsAgo(now, RATE_WINDOW_MONTHS - 1)),
    endInt: dates.abDateInt(now),
  });
  const accountCharges = _chargesByUseMonth(costRows);
  const openingStmt = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date < ?`);
  const deltaStmt = db.prepare(`SELECT date, SUM(amount) AS delta FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date >= ? AND date <= ?
    GROUP BY date`);
  const measured = withLimit.map(conta => {
    const opening = /** @type {{balance: number}} */ (openingStmt.get(conta.id, startInt)).balance;
    const deltas = new Map(deltaStmt.all(conta.id, startInt, lastUseDay)
      .map(row => [dates.isoDate(dates.parseAbDate(row.date)), row.delta]));
    const charges = accountCharges.get(conta.id) ?? new Map();
    const { monthly, rateMonths } = measuredOverdraftRate({ opening, deltas, months, charges });
    return {
      id: conta.id, name: conta.name, kind: /** @type {const} */ ('chequeEspecial'), amount: -conta.balance,
      annualRate: monthly === null ? null : annualFromMonthly(monthly),
      rateSource: monthly === null ? null : /** @type {const} */ ('medido'), installment: null, rateMonths,
    };
  });
  const rates = measured.map(item => item.annualRate).filter(rate => rate !== null);
  return {
    items: measured.filter(item => item.amount > 0),
    emergencyRate: rates.length ? Math.min(.../** @type {number[]} */ (rates)) : null,
  };
}

/** Média mensal do rotativo PF do BC (pontos percentuais no cache) → razão anual.
 * @returns {{annualRate: number, refDate: string|null}|null} */
function _marketRevolvingRate() {
  const serie = indicadoresStore.read().series?.rotativo;
  if (!serie?.available || typeof serie.value !== 'number') return null;
  return { annualRate: annualFromMonthly(serie.value / 100), refDate: serie.refDate };
}

/** @param {Date} now @returns {DebtItem[]} */
function _revolving(now) {
  const doc = billsStore.read();
  const bills = new Map(Object.entries(doc.accounts || {}).map(([id, entry]) => [id, entry.bills || []]));
  const cartoes = (config.actualBudget.contas || []).filter(c => c.papel === 'cartao' && c.pluggy);
  const market = _marketRevolvingRate();
  return revolvingCards(bills, cartoes, now).map(card => ({
    id: card.id, name: card.name, kind: /** @type {const} */ ('rotativo'), amount: card.amount,
    annualRate: market?.annualRate ?? null, rateSource: market ? /** @type {const} */ ('mercado') : null,
    rateRefDate: market?.refDate ?? null, installment: null, dueDate: card.dueDate,
  }));
}

/**
 * Cartões de dívida (`buildDebtSection`) das contas `papel: emprestimo` com saldo devedor hoje.
 * @param {import('better-sqlite3').Database} db @param {Date} now
 */
function _loanCards(db, now) {
  const contas = config.actualBudget.contas || [];
  const ids = contas.filter(c => c.papel === 'emprestimo').map(c => c.id);
  if (!ids.length) return [];
  const today = dates.isoDate(now);
  const placeholders = ids.map(() => '?').join(',');
  const accounts = db.prepare(`
    SELECT a.id, a.name, COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t ON t.acct = a.id AND t.tombstone = 0
      AND COALESCE(t.isParent, 0) = 0 AND t.date <= ?
    WHERE a.tombstone = 0 AND a.closed = 0 AND a.id IN (${placeholders})
    GROUP BY a.id
  `).all(dates.abDateInt(now), ...ids);
  const ledgerAt = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date <= ?`);
  const movements = db.prepare(`
    SELECT date, amount FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date > ? AND date <= ?`);
  const asInt = (/** @type {string} */ iso) => Number(iso.replace(/-/g, ''));
  const { cards } = buildDebtSection({
    contas, accounts, freshnessById: {}, today,
    conditionsDoc: conditionsStore.read(), indicatorsDoc: readIndicators(),
    ledgerAt: (id, date) => /** @type {{balance: number}} */ (ledgerAt.get(id, asInt(date))).balance,
    movementsBetween: (id, from, to) => movements.all(id, asInt(from), asInt(to))
      .map(row => ({ date: dates.isoDate(dates.parseAbDate(row.date)), amount: row.amount })),
    loansDoc: loansStore.read(), contractsDoc: debtContractsStore.read(),
  });
  return cards.filter(card => card.balance < 0);
}

/**
 * Custo anual do empréstimo e a fonte: extrato registrado > CET da Pluggy >
 * condições cadastradas. Sem nenhuma das três, a taxa fica desconhecida.
 * @param {any} card
 * @returns {{annualRate: number|null, rateSource: 'extrato'|'pluggy'|'condicoes'|null}}
 */
function _loanRate(card) {
  const fromStatement = card.effectiveAnnualCost ?? null;
  const fromPluggy = card.bank?.cet ?? null;
  const fromConditions = card.conditions?.annualCost ?? null;
  if (fromStatement !== null) return { annualRate: fromStatement, rateSource: 'extrato' };
  if (fromPluggy !== null) return { annualRate: fromPluggy, rateSource: 'pluggy' };
  if (fromConditions !== null) return { annualRate: fromConditions, rateSource: 'condicoes' };
  return { annualRate: null, rateSource: null };
}

/**
 * Empréstimos e financiamentos (`papel: emprestimo`) com saldo devedor hoje.
 * @param {import('better-sqlite3').Database} db @param {Date} now
 * @returns {Array<DebtItem & {payroll: boolean}>}
 */
function _loans(db, now) {
  return _loanCards(db, now).map(card => {
    const payroll = card.contract?.desconto === 'folha';
    return {
      id: card.accountId, name: card.name, kind: payroll ? 'consignado' : 'emprestimo',
      amount: -card.balance,
      ..._loanRate(card),
      installment: card.contract?.prestacao ?? null,
      payroll,
    };
  });
}

/** Dias para trás em que se procura a última prestação paga de uma dívida. */
const INSTALLMENT_LOOKBACK_DAYS = 62;

/**
 * Agendamento que paga a prestação de uma dívida: o da última parcela cujo
 * Capital foi transferido para a conta dela (o split de empréstimo). Sem
 * parcela vinculada a agendamento, `null` — o app não adivinha pelo nome.
 * @param {import('better-sqlite3').Database} db @param {string} accountId @param {Date} now
 * @returns {string|null}
 */
function _installmentSchedule(db, accountId, now) {
  const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - INSTALLMENT_LOOKBACK_DAYS);
  const row = db.prepare(`
    SELECT COALESCE(p.schedule, k.schedule) AS schedule
    FROM transactions p
    JOIN transactions k ON k.parent_id = p.id AND k.tombstone = 0
    JOIN transactions cap ON cap.id = k.transferred_id AND cap.tombstone = 0
    WHERE p.isParent = 1 AND p.tombstone = 0 AND p.amount < 0
      AND p.date >= ? AND p.date <= ? AND cap.acct = ?
    ORDER BY p.date DESC LIMIT 1`).get(dates.abDateInt(since), dates.abDateInt(now), accountId);
  return row?.schedule || null;
}

/**
 * As dívidas abertas no formato que o cenário da Projeção lê (amortizar,
 * quitar): saldo devedor do razão, sistema, taxa mensal, prestação e prazo do
 * contrato registrado, e o agendamento da prestação. Campo que o contrato não
 * traz fica `null` — é o que deixa o cenário parcial. O número do contrato não sai daqui.
 * @param {Date} [now]
 */
function fetchScenarioDebts(now = new Date()) {
  return withDb(db => _loanCards(db, now).map(card => {
    const terms = card.contract;
    const account = db.prepare('SELECT offbudget FROM accounts WHERE id = ?').get(card.accountId);
    const rate = terms?.juros ?? null;
    return {
      id: card.accountId, name: card.name, balance: -card.balance,
      system: terms?.amortizacao ?? null,
      monthlyRate: !rate ? null : rate.periodo === 'anual' ? monthlyFromAnnual(rate.taxa) : rate.taxa,
      installment: terms?.prestacao ?? null, remaining: terms?.prazoRemanescente ?? null,
      indexed: Boolean(terms?.indexador), payroll: terms?.desconto === 'folha',
      // Em conta do orçamento, pagar a dívida é transferência interna: o caixa não muda.
      offBudget: Boolean(account?.offbudget),
      scheduleId: _installmentSchedule(db, card.accountId, now),
    };
  }));
}

/** CDI anual do cache de indicadores (pontos percentuais) → razão, e depois do IR.
 * @returns {{cdiAnnual: number, netAnnual: number, refDate: string|null}|null} */
function _reserveYield() {
  const cdi = indicadoresStore.read().series?.cdi;
  if (!cdi?.available || typeof cdi.value !== 'number') return null;
  const cdiAnnual = cdi.value / 100;
  return { cdiAnnual, netAnnual: cdiAnnual * (1 - RESERVE_INCOME_TAX), refDate: cdi.refDate };
}

/**
 * Média mensal dos Fixos nos meses fechados — o número do Plano Consciente
 * (`fixos.spent` do relatório mensal), as despesas essenciais.
 * @param {Date} now @returns {number}
 */
function _averageFixed(now) {
  const { fetchMonthlySpendingReport } = require('./insights.js');
  const months = config.limits.avgSpendingMonths;
  return withDb(db => {
    let total = 0;
    for (let back = 1; back <= months; back++) {
      const month = dates.monthKey(new Date(now.getFullYear(), now.getMonth() - back, 1));
      total += fetchMonthlySpendingReport(month, db, 0, { includeAccounts: false, includeTransactions: false, referenceDate: now }).fixos?.spent || 0;
    }
    return Math.round(total / months);
  });
}

/**
 * Reserva de hoje. O alvo completo é o da Segurança do Dashboard (despesa média);
 * o primeiro mês é de Fixos — sem Fixos, cai na despesa média.
 * @param {Date} now @returns {Promise<ReserveInput|null>}
 */
async function _reserve(now) {
  const { computeReserveHealth, fetchAvgMonthlySpending } = require('./insights.js');
  const { aporteAccountNames } = require('./accounts.js');
  const savingsAccountName = aporteAccountNames().savingsName;
  if (!savingsAccountName) return null;
  const health = await computeReserveHealth({
    savingsAccountName,
    avgSpending: fetchAvgMonthlySpending(config.limits.avgSpendingMonths),
    reserveTargetMonths: config.actualBudget.reserveTargetMonths,
  });
  if (!health) return null;
  const month = Math.round(health.avgSpending);
  const fixed = _averageFixed(now);
  return {
    balance: health.currentBalance, month,
    minimum: fixed > 0 ? fixed : month, minimumBasis: fixed > 0 ? 'fixos' : 'despesa',
    target: health.targetAmount, targetMonths: health.targetMonths,
  };
}

/** @param {Date} [now] */
async function fetchDebtOrReserve(now = new Date()) {
  const window = dates.rollingWindow(now, 1);
  const reserve = await _reserve(now);
  const reserveYield = config.actualBudget.savingsAccountName ? _reserveYield() : null;
  const { overdraft, loans } = withDb(db => ({ overdraft: _overdrafts(db, now), loans: _loans(db, now) }));
  const revolving = _revolving(now);
  const { emergencyRate } = overdraft;
  return {
    asOf: window.asOf, nextRefreshAt: window.nextRefreshAt,
    reserve, reserveYield, emergencyRate, incomeTax: RESERVE_INCOME_TAX,
    ...(!config.actualBudget.savingsAccountName ? { reserveNotConfigured: true } : {}),
    averageMonths: config.limits.avgSpendingMonths, rateWindowMonths: RATE_WINDOW_MONTHS,
    ...buildDestinationLadder({ overdrafts: overdraft.items, revolving, loans, reserve, reserveYield, emergencyRate }),
  };
}

/**
 * Destino da parte "Reserva ou dívida cara" da renda extraordinária: o primeiro degrau da escada
 * com algo a cobrir. Crédito rotativo ou parcelada cara à frente da Reserva → `debt`; do contrário
 * (Reserva ainda por completar, consignado, nada a quitar) → `reserve`.
 * @param {Array<{id: string, cap: number}>} steps @returns {'debt'|'reserve'}
 */
function extraordinaryDestination(steps) {
  const next = (steps || []).find(step => step.cap > 0);
  return next && (next.id === 'rotativo' || next.id === 'parceladas') ? 'debt' : 'reserve';
}

module.exports = {
  extraordinaryDestination,
  fetchDebtOrReserve, buildDestinationLadder, measuredOverdraftRate, annualFromMonthly, costlyThreshold,
  fetchScenarioDebts,
  _loans, _loanRate, _averageFixed, _overdrafts,
  RESERVE_INCOME_TAX, RATE_WINDOW_MONTHS,
};
