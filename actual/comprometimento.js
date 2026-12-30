'use strict';
// @ts-check
//
// Dívida na renda — quanto da receita mensal já sai para parcelas e juros.
//
// Conceito do Banco Central (série SGS 29034, RNDBF): pagamentos esperados do
// serviço da dívida ÷ renda mensal. Conferido antes de virar código (PLAN.md, B.2), e a conferência
// derrubou a primeira ideia — somar o fluxo realizado de 3 meses:
//
// - um mês com refinanciamento e amortização
//   extraordinária. Pagamento voluntário não é serviço e distorce a média.
// - a mesma dívida aparece de três formas: débito com agendamento ligado
//   (renegociação, financiamento), split com Capital transferido para a conta de
//   empréstimo (Empréstimo A) e juros de conta sem agendamento nenhum.
//
// Daí as quatro regras, cada uma para uma forma:
//
// A. Agendamento MENSAL ativo cuja categoria está em `categorias.dividas` vale o
//    último pagamento LIGADO a ele (até LOOKBACK_DAYS); sem pagamento ligado, o
//    valor do agendamento. O pagamento corrige o valor velho do agendamento
//    (ex.: agendado R$ 1.000, pago R$ 1.300,00) e o que não é ligado —
//    a amortização extraordinária — nunca entra.
// B. Empréstimo por split entra pela ESTRUTURA: o pai mais recente cujo filho é
//    transferência para conta `papel: emprestimo`, por ID. Não conta de novo o
//    split ligado a um agendamento que a regra A já somou.
// C. Juros de conta (cheque especial, atraso) pelas categorias exatas da Pluggy
//    no último mês fechado — o mesmo leitor do Custo do dinheiro.
// D. Denominador: MEDIANA da receita recebida nos 3 últimos meses fechados. Um
//    mês fora da curva (muito acima dos outros dois) não puxa.
//
// E. Consignado (D3): contrato registrado pelo extrato com desconto em
//    FOLHA (`actual/contratos-divida.js`), conta `papel: emprestimo` por ID. Vale a
//    última prestação paga até LOOKBACK_DAYS, e ela é somada de volta à receita: o
//    salário chega líquido dela, e só no numerador a razão compararia a parcela
//    com uma renda que já a descontou.
//    Com HOLERITE da competência (mês corrente) trazendo rubrica `consignado` vinculada à
//    conta, a prestação do mês vem dele (fonte "holerite"); sem holerite, vale o caminho acima.
//
// Fora, e declarado: consignado sem extrato registrado, agendamento de dívida que
// não é mensal e parcela sem agendamento nem split.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb, _parseScheduleAmount } = require('./db.js');
const { scheduleParts } = require('./schedule-split.js');
const { resolveCategories } = require('./categories.js');
const { readPluggyCostRows } = require('./custo-dinheiro.js');
const { debtContractsStore } = require('./contratos-divida.js');
const { payslipStore, payrollLoanInstallments, payslipsOfMonth } = require('./holerite.js');
const { _recurrenceEndDateInt } = require('./cash-events.js');
const { flowAccountSql, monthWindow, sumCashExpensesForTransactions } = require('./fluxo.js');
const { aporteCategoryIds } = require('./classificacao.js');

/** Pagamento ligado mais velho que isto não descreve mais a parcela de hoje. */
const LOOKBACK_DAYS = 62;
const INCOME_MONTHS = 3;

/** Referência nacional, só dívida bancária. Atualizar à mão, com a fonte. */
const BCB_REFERENCE = Object.freeze({ ratio: 0.2885, month: '2026-06', series: 29034 });

/** @typedef {{window: ReturnType<typeof monthWindow>, accountIds: Set<string>,
 *   payments: Map<string, number>}} CashReconciliation */

/** @param {string|null} raw */
function _isMonthly(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('{')) return false;
  try {
    const rule = JSON.parse(raw);
    return rule?.frequency === 'monthly' && (rule.interval ?? 1) === 1;
  } catch {
    return false;
  }
}

/** @param {string|null} raw @returns {any} */
function _rule(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** Início conhecido da regra, sem usar `next_date`: um pagamento já lançado
 * avança `next_date` para o mês seguinte e não pode apagar a parcela deste mês.
 * @param {any} rule @returns {number|null} */
function _ruleStartInt(rule) {
  if (typeof rule?.start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rule.start)) return null;
  return dates.abDateInt(dates.parseIso(rule.start));
}

/** @param {number[]} values */
function _median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Regra A — agendamentos de dívida, restritos ao mês corrente.
 *
 * A última parcela vale no mês em que vence, inclusive depois do dia do
 * encerramento e com `completed` já avançado; no mês seguinte ela não entra.
 * Um pagamento atrasado lançado no mês corrente sustenta esse mês, mas não
 * reativa a regra depois. Regra que começa no futuro não entra antes da hora.
 * @param {import('better-sqlite3').Database} db
 * @param {Set<string>} debtNames @param {number} sinceInt @param {number} todayInt
 * @param {Date} now @param {CashReconciliation|null} cash
 */
function _scheduleItems(db, debtNames, sinceInt, todayInt, now, cash) {
  const monthStartInt = dates.abDateInt(dates.startOfMonth(now));
  const monthEndInt = dates.abDateInt(
    new Date(now.getFullYear(), now.getMonth() + 1, 0));
  const categoryById = new Map(db.prepare(`
    SELECT c.id, c.name, g.name AS groupName
    FROM categories c JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0`).all().map(row => [row.id, row]));
  const linkedPayments = db.prepare(`
    SELECT id, amount, acct FROM transactions t
    WHERE t.schedule = ? AND t.tombstone = 0 AND (t.isChild IS NULL OR t.isChild = 0)
      AND t.amount < 0 AND t.date >= ? AND t.date <= ?
    ORDER BY t.date DESC`);
  const items = [];
  const notMonthly = [];
  const scheduleIds = new Set();
  const blockedSplitIds = new Set();
  const rows = db.prepare(`SELECT id, name, completed, _amount, _actions, _date
    FROM v_schedules WHERE tombstone = 0`).all();
  for (const row of rows) {
    // Parcela dividida (principal + juros) é uma prestação só: basta uma parte ser de dívida.
    const isDebt = scheduleParts(row._actions, _parseScheduleAmount(row._amount)).some(part => {
      const category = categoryById.get(part.categoryId || '');
      return category && (debtNames.has(category.name) || debtNames.has(category.groupName));
    });
    if (!isDebt) continue;
    if (!_isMonthly(row._date)) {
      if (!row.completed) notMonthly.push(row.name);
      continue;
    }
    const rule = _rule(row._date);
    const startInt = _ruleStartInt(rule);
    const endInt = _recurrenceEndDateInt(rule);
    const current = linkedPayments.get(row.id, monthStartInt, monthEndInt);
    const startsLater = startInt !== null && startInt > monthEndInt;
    const endedBefore = endInt !== null && endInt < monthStartInt && !current;
    if (startsLater || endedBefore || (row.completed && !current)) {
      // O split do mesmo agendamento não pode reintroduzir a dívida que a
      // vigência da regra acabou de excluir.
      if (row.completed || startInt !== null || endInt !== null) blockedSplitIds.add(row.id);
      continue;
    }
    const paid = linkedPayments.get(row.id, sinceInt, todayInt);
    const amount = paid ? -paid.amount : -_parseScheduleAmount(row._amount);
    if (!(amount > 0)) continue;
    scheduleIds.add(row.id);
    if (cash) {
      for (const payment of linkedPayments.all(row.id, cash.window.from, todayInt)) {
        if (cash.accountIds.has(payment.acct)) cash.payments.set(payment.id, -payment.amount);
      }
    }
    // Sem ocorrência futura: a recorrência termina neste mês (inclusive quando
    // a última parcela atrasada é paga agora) ou o agendamento já foi concluído.
    const ultimaParcela = (endInt !== null && endInt <= monthEndInt)
      || (row.completed === 1 && endInt === null);
    items.push({
      label: row.name, amount, source: paid ? 'pagamento' : 'agendamento',
      ...(ultimaParcela ? { ultimaParcela: /** @type {const} */ (true) } : {}),
    });
  }
  return { items, notMonthly, scheduleIds, blockedSplitIds };
}

/** O contrato foi quitado no mês `month` (AAAA-MM)?
 *
 * `prestacoes` é o histórico do extrato importado, não o cronograma completo:
 * a última prestação REGISTRADA cair no mês não prova que a dívida acaba ali —
 * o extrato pode terminar em setembro deixando saldo devedor em aberto.
 * Só a quitação explícita — prestação do mês com `saldoApos` zerado ou negativo —
 * marca a última parcela. O schema de `contratos-divida` não traz vencimento
 * final, só `prazoRemanescente` (contagem, não data), então não há outra evidência
 * contratual para usar. Sem evidência, a dívida segue no compromisso recorrente.
 * @param {import('./contratos-divida.js').DebtAccountRecord|undefined} record
 * @param {string} month */
function _contractEndsInMonth(record, month) {
  return (record?.prestacoes ?? []).some(p =>
    typeof p?.vencimento === 'string' && p.vencimento.slice(0, 7) === month
    && typeof p?.saldoApos === 'number' && p.saldoApos <= 0);
}

/**
 * Regra B — empréstimo por split, pela transferência do Capital.
 * @param {import('better-sqlite3').Database} db
 * @param {{id: string, rotulo: string}[]} loans @param {Set<string>} scheduleIds
 * @param {Set<string>} blockedSplitIds @param {number} sinceInt @param {number} todayInt
 * @param {import('./contratos-divida.js').DebtContractsDocument} contractsDoc
 * @param {string} month
 * @param {CashReconciliation|null} cash
 */
function _splitLoanItems(db, loans, scheduleIds, blockedSplitIds, sinceInt, todayInt, contractsDoc, month, cash) {
  if (!loans.length) return [];
  const splitPayments = db.prepare(`
    SELECT DISTINCT p.id, p.date, p.amount, p.schedule, p.acct
    FROM transactions p
    JOIN transactions k ON k.parent_id = p.id AND k.tombstone = 0
    JOIN transactions cap ON cap.id = k.transferred_id AND cap.tombstone = 0
    WHERE p.isParent = 1 AND p.tombstone = 0 AND p.amount < 0
      AND p.date >= ? AND p.date <= ? AND cap.acct = ?
    ORDER BY p.date DESC`);
  const liveName = db.prepare('SELECT name FROM accounts WHERE id = ? AND tombstone = 0');
  const items = [];
  for (const loan of loans) {
    if (cash) {
      for (const payment of splitPayments.all(cash.window.from, todayInt, loan.id)) {
        if (cash.accountIds.has(payment.acct)
            && !scheduleIds.has(payment.schedule) && !blockedSplitIds.has(payment.schedule)) {
          cash.payments.set(payment.id, -payment.amount);
        }
      }
    }
    const parent = splitPayments.get(sinceInt, todayInt, loan.id);
    if (!parent || scheduleIds.has(parent.schedule) || blockedSplitIds.has(parent.schedule)) continue;
    const label = liveName.get(loan.id)?.name || loan.rotulo;
    const last = _contractEndsInMonth(contractsDoc.contas[loan.id], month);
    items.push({
      label, amount: -parent.amount, source: 'split',
      ...(last ? { ultimaParcela: /** @type {const} */ (true) } : {}),
    });
  }
  return items;
}

/** Serviço pago no mês até hoje, com juros avulsos e sem retenções em folha.
 * @param {import('better-sqlite3').Database} db
 * @param {number} todayInt @param {CashReconciliation} cash */
function _cashDebtBreakdown(db, todayInt, { window, payments }) {
  const aporteCatIds = aporteCategoryIds(db);
  const interest = readPluggyCostRows(db, { startInt: window.from, endInt: todayInt })
    .filter(row => row.component === 'jurosConta' && !payments.has(row.id) && !payments.has(row.parentId));
  const ids = new Set([...payments.keys(), ...interest.map(row => row.id)]);
  const debtInCashExpense = sumCashExpensesForTransactions(db, { ...window, aporteCatIds }, ids);
  const debtForCash = [...payments.values(), ...interest.map(row => row.amount)]
    .reduce((sum, amount) => sum + amount, 0);
  const debtOutsideCashExpense = debtForCash - debtInCashExpense;
  return { debtInCashExpense, debtOutsideCashExpense };
}

/**
 * Regra E — consignado pelo extrato.
 * @param {import('better-sqlite3').Database} db
 * @param {{id: string, rotulo: string}[]} loans
 * @param {import('./contratos-divida.js').DebtContractsDocument} contractsDoc
 * @param {string} since @param {string} today YYYY-MM-DD
 * @param {import('./holerite.js').PayslipDocument} payslipDoc
 */
function _payrollItems(db, loans, contractsDoc, since, today, payslipDoc) {
  const liveName = db.prepare('SELECT name FROM accounts WHERE id = ? AND tombstone = 0');
  const fromPayslip = payrollLoanInstallments(payslipDoc ? payslipsOfMonth(payslipDoc, today.slice(0, 7)) : []);
  const items = [];
  for (const loan of loans) {
    const contract = contractsDoc.contas[loan.id];
    const last = _contractEndsInMonth(contract, today.slice(0, 7))
      ? { ultimaParcela: /** @type {const} */ (true) } : {};
    // Rubrica vinculada vale mesmo com zero (sem fallback); só a ausência da rubrica cai no extrato.
    if (loan.id in fromPayslip) {
      if (fromPayslip[loan.id] > 0) {
        const label = liveName.get(loan.id)?.name || loan.rotulo;
        items.push({ label, amount: fromPayslip[loan.id], source: /** @type {const} */ ('holerite'), ...last });
      }
      continue;
    }
    if (!contract || contract.contrato.desconto !== 'folha') continue;
    const paid = contract.prestacoes
      .filter(p => p.pagamento !== null && p.pagamento >= since && p.pagamento <= today)
      .sort((a, b) => String(b.pagamento).localeCompare(String(a.pagamento)))[0];
    if (!paid) continue;
    const label = liveName.get(loan.id)?.name || loan.rotulo;
    items.push({ label, amount: paid.prestacao, source: /** @type {const} */ ('folha'), ...last });
  }
  return items;
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{now?: Date, ab?: any, incomeOf?: (month: string) => number,
 *   contractsDoc?: import('./contratos-divida.js').DebtContractsDocument,
 *   payslipDoc?: import('./holerite.js').PayslipDocument, reconcileCash?: boolean}} [options]
 *   `incomeOf` devolve a receita RECEBIDA do mês em centavos.
 * @returns {{ratio: number|null, ratioRecorrente: number|null, debtMonthly: number, incomeMonthly: number,
 *   incomeMonths: {month: string, received: number}[],
 *   items: {label: string, amount: number,
 *     source: 'pagamento'|'agendamento'|'split'|'juros'|'folha'|'holerite',
 *     ultimaParcela?: true}[],
 *   payrollAddBack: number, notMonthly: string[], month: string, interestMonth: string,
 *   reference: typeof BCB_REFERENCE, debtInCashExpense?: number, debtOutsideCashExpense?: number} | null}
 *   `null` sem categoria de dívida configurada — a linha não existe.
 */
function readDebtService(db, {
  now = new Date(), ab = config.actualBudget, incomeOf = _receivedIncome(db),
  contractsDoc = debtContractsStore.read(), payslipDoc = payslipStore.read(), reconcileCash = false,
} = {}) {
  if (!Array.isArray(ab.debtCategories) || ab.debtCategories.length === 0) return null;
  const debtNames = new Set(resolveCategories(db, ab).debtNames);
  const todayInt = dates.abDateInt(now);
  const since = dates.addDays(dates.isoDate(now), -LOOKBACK_DAYS);
  const sinceInt = dates.abDateInt(dates.parseIso(since));

  const month = dates.monthKey(now);
  /** @type {CashReconciliation|null} */
  const cash = reconcileCash ? {
    window: monthWindow(month, now),
    accountIds: new Set(db.prepare(`SELECT a.id FROM accounts a
      WHERE ${flowAccountSql('a', { openAccountsOnly: true })}`).all().map(row => row.id)),
    payments: new Map(),
  } : null;
  const schedules = _scheduleItems(db, debtNames, sinceInt, todayInt, now, cash);
  const loans = (ab.contas || []).filter(/** @param {any} c */ c => c.papel === 'emprestimo');
  const lastClosed = dates.monthsAgo(now, 1);
  const interest = readPluggyCostRows(db, {
    startInt: dates.abDateInt(dates.startOfMonth(lastClosed)),
    endInt: dates.abDateInt(new Date(lastClosed.getFullYear(), lastClosed.getMonth() + 1, 0)),
  }).filter(row => row.component === 'jurosConta')
    .reduce((sum, row) => sum + row.amount, 0);

  const payroll = _payrollItems(db, loans, contractsDoc, since, dates.isoDate(now), payslipDoc);
  const payrollAddBack = payroll.reduce((sum, item) => sum + item.amount, 0);
  /** @type {{label: string, amount: number, source: string, ultimaParcela?: true}[]} */
  const installments = [
    ...schedules.items,
    ..._splitLoanItems(db, loans, schedules.scheduleIds, schedules.blockedSplitIds,
      sinceInt, todayInt, contractsDoc, month, cash),
    ...payroll,
  ];
  const items = [
    ...installments,
    ...(interest > 0
      ? [{ label: 'Juros de conta', amount: interest, source: /** @type {const} */ ('juros') }]
      : []),
  ];
  const incomeMonths = [];
  for (let back = INCOME_MONTHS; back >= 1; back--) {
    const month = dates.monthKey(dates.monthsAgo(now, back));
    incomeMonths.push({ month, received: incomeOf(month) });
  }
  const receivedMedian = _median(incomeMonths.map(m => m.received));
  const incomeMonthly = receivedMedian > 0 ? receivedMedian + payrollAddBack : receivedMedian;
  const debtMonthly = items.reduce((sum, item) => sum + item.amount, 0);
  const debtRecurring = debtMonthly
    - installments.reduce((sum, item) => sum + (item.ultimaParcela ? item.amount : 0), 0);
  return {
    ratio: receivedMedian > 0 ? debtMonthly / incomeMonthly : null,
    ratioRecorrente: receivedMedian > 0 ? debtRecurring / incomeMonthly : null,
    debtMonthly, incomeMonthly, incomeMonths, payrollAddBack,
    items: /** @type {any} */ (items),
    notMonthly: schedules.notMonthly,
    month, interestMonth: dates.monthKey(lastClosed),
    reference: BCB_REFERENCE,
    ...(cash ? _cashDebtBreakdown(db, todayInt, cash) : {}),
  };
}

/** Receita recebida do mês pelo MESMO relatório que o Dashboard e o Big 4 leem.
 * @param {import('better-sqlite3').Database} db @param {{payslipDoc?: any}} [options] @returns {(month: string) => number} */
function _receivedIncome(db, options = {}) {
  return month => {
    const { fetchMonthlySpendingReport } = require('./insights.js');
    const report = fetchMonthlySpendingReport(month, db, 0, { includeAccounts: false, ...options });
    // Entradas do banco: `payrollAddBack` já devolve o que a folha desconta, e a base ajustada
    // (`income.received`) o conteria de novo.
    return report?.income?.receivedRaw ?? 0;
  };
}

function fetchDebtService() {
  return withDb(db => readDebtService(db));
}

/**
 * Serviço da dívida de um mês como se ele fosse o mês corrente: a mediana usa os três meses
 * fechados imediatamente anteriores e a folha é a do mês. Mês em andamento usa hoje.
 * @param {import('better-sqlite3').Database} db
 * @param {string} month YYYY-MM
 * @param {NonNullable<Parameters<typeof readDebtService>[1]> & {today?: Date}} [options]
 */
function readDebtServiceForMonth(db, month, { today = new Date(), ...options } = {}) {
  const [year, number] = month.split('-').map(Number);
  const now = month === dates.monthKey(today) ? today : new Date(year, number, 0);
  return readDebtService(db, { ...options, now });
}

/**
 * @param {string} month YYYY-MM
 * @param {(month: string) => number} [incomeOf]
 * @param {{today?: Date}} [options]
 */
function fetchDebtServiceForMonth(month, incomeOf, { today } = {}) {
  return withDb(db => readDebtServiceForMonth(db, month, { today, incomeOf, reconcileCash: true }));
}

module.exports = { fetchDebtService, fetchDebtServiceForMonth, readDebtServiceForMonth, readDebtService,
  _receivedIncome, BCB_REFERENCE, LOOKBACK_DAYS };
