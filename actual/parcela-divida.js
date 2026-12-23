'use strict';
// @ts-check
//
// Separa juros e principal no pagamento de empréstimo com extrato de contrato ou condições
// cadastradas. O pagamento é a transferência (conta do orçamento → dívida fora do orçamento). Os
// juros, limitados ao valor pago, vêm da prestação do extrato que casa com ele (juros + mora);
// sem ela, do que a correção automática lançou na dívida desde o pagamento anterior. O lado do
// orçamento vira um split com dois filhos, ambos transferência para a mesma dívida: juros em
// "Juros e encargos de crédito" e principal sem categoria. A dívida recebe o mesmo total.
//
// Só pagamento intocado: já dividido, conciliado ou categorizado (fora do grupo de
// transferência) fica como está. A divisão automática vale da ativação da opção em diante e anota
// o que já avaliou em `condicoes-divida`, então divisão desfeita pelo usuário não é refeita.
// A retroativa (`runRetroactiveSplits`) só grava o que o usuário viu e confirmou.

const crypto = require('node:crypto');
const dates = require('../lib/dates.js');
const config = require('../config/config.js');
const { isTransferGroup } = require('../lib/utils.js');
const {
  isEligible, splitEnabled, applySplitOption, extractSplitOption, applyExtractSplitOption,
  extractSplitFields, pendingPeriods, conditionsStore,
} = require('./condicoes-divida.js');
const { installmentInterest, assignInstallments } = require('./parcela-extrato.js');
const { findCategoryId, IMPORTED_PREFIX } = require('./correcao-divida-lancamento.js');

const ALL_FROM = '1900-01-01';
const ALL_TO = '9999-12-31';

/**
 * @typedef {{accountId: string, name: string, transactionId: string, date: string, paid: number,
 *   interest: number, principal: number}} Split
 * @typedef {{splits: Split[], waiting: Array<{accountId: string, date: string}>, warnings: string[]}} SplitResult
 * @typedef {{debit: any, credit: any, taken?: number}} Payment
 */

/** Juros limitados ao valor pago; o restante amortiza. Valores em centavos.
 * @param {number} paid @param {number} due */
function splitPayment(paid, due) {
  const interest = Math.min(Math.max(due, 0), paid);
  return { interest, principal: paid - interest };
}

/** Lançamentos da conta, com os filhos de split no mesmo nível.
 * @param {any} api @param {string} accountId @returns {Promise<any[]>} */
async function _ledger(api, accountId) {
  const list = await api.getTransactions(accountId, ALL_FROM, ALL_TO);
  return list.flatMap((/** @type {any} */ t) => [t, ...(t.subtransactions ?? [])]);
}

/** Pagamentos recebidos pela dívida por transferência de conta do orçamento, em ordem.
 * @param {any} ctx @param {any[]} ledger @returns {Promise<Payment[]>} */
async function _payments(ctx, ledger) {
  const payments = [];
  for (const credit of ledger) {
    if (!(credit.amount > 0) || !credit.transfer_id || credit.is_parent) continue;
    const source = ctx.accounts.get(ctx.transferAccounts.get(credit.payee));
    if (!source || source.offbudget) continue;
    if (!ctx.ledgers.has(source.id)) {
      const entries = await _ledger(ctx.api, source.id);
      ctx.ledgers.set(source.id, new Map(entries.map(t => [t.id, t])));
    }
    const debit = ctx.ledgers.get(source.id).get(credit.transfer_id);
    if (debit) payments.push({ debit, credit });
  }
  return payments.sort((a, b) => a.credit.date.localeCompare(b.credit.date)
    || a.credit.id.localeCompare(b.credit.id));
}

/** Pagamento que ninguém dividiu, conciliou nem categorizou, já ocorrido.
 * @param {any} ctx @param {Payment} payment */
function _isUntouched(ctx, { debit, credit }) {
  return !debit.is_parent && !debit.is_child && !debit.reconciled && !credit.reconciled
    && (!debit.category || ctx.transferCategories.has(debit.category))
    && debit.amount === -credit.amount && debit.date <= ctx.today;
}

/** @param {any} ctx @param {{since: string, done: string[]}} target @param {Payment} payment */
const _isNew = (ctx, target, payment) => _isUntouched(ctx, payment)
  && payment.debit.date >= target.since && !target.done.includes(payment.debit.id);

/** Prestação do extrato de cada pagamento, por id do lançamento no orçamento. O já dividido
 * conta pelo total do split, e continua ocupando a sua prestação.
 * @param {any} contract @param {Payment[]} payments */
function _installmentsFor(contract, payments) {
  const totals = new Map();
  for (const { debit, credit } of payments) {
    const id = debit.is_child ? debit.parent_id : debit.id;
    const total = totals.get(id) ?? { id, date: debit.date, paid: 0 };
    total.paid += credit.amount;
    totals.set(id, total);
  }
  return assignInstallments(contract, [...totals.values()]);
}

/** Juros lançados desde o pagamento anterior, menos o que outro pagamento do mesmo dia já levou.
 * @param {any} ctx @param {string} accountId @param {any[]} ledger @param {Payment[]} payments
 * @param {string} date */
function _interestDue(ctx, accountId, ledger, payments, date) {
  const previous = payments.reduce((last, p) => (p.credit.date < date ? p.credit.date : last), '');
  const prefix = `${IMPORTED_PREFIX}:${accountId}:`;
  const posted = ledger
    .filter(t => t.imported_id?.startsWith(prefix) && t.date > previous && t.date <= date)
    .reduce((sum, t) => sum - t.amount, 0);
  const taken = payments.filter(p => p.credit.date === date)
    .reduce((sum, p) => sum + (p.taken ?? (p.debit.category === ctx.interestId ? -p.debit.amount : 0)), 0);
  return posted - taken;
}

/**
 * Lote do motor que transforma o pagamento em split. A perna que já existe na dívida passa a ser a
 * do principal (preserva nota e vínculo de importação) e a dos juros é criada. O agendamento fica
 * só no pai, como no split feito pelo Actual.
 * @param {Payment} payment @param {{interest: number, principal: number}} parts @param {string} interestId
 */
function _splitLot({ debit, credit }, parts, interestId) {
  const [interestChild, principalChild, interestPeer] = [0, 1, 2].map(() => crypto.randomUUID());
  const child = (/** @type {Record<string, unknown>} */ fields) => ({
    account: debit.account, date: debit.date, payee: debit.payee, notes: debit.notes ?? null,
    cleared: debit.cleared, is_child: true, parent_id: debit.id, ...fields,
  });
  return {
    updated: [
      { id: debit.id, is_parent: true, payee: null, category: null, transfer_id: null },
      { id: credit.id, amount: parts.principal, transfer_id: principalChild, ...(debit.schedule ? { schedule: null } : {}) },
    ],
    added: [
      child({ id: interestChild, amount: -parts.interest, category: interestId, transfer_id: interestPeer, sort_order: -1 }),
      child({ id: principalChild, amount: -parts.principal, category: debit.category ?? null, transfer_id: credit.id, sort_order: -2 }),
      { id: interestPeer, account: credit.account, date: credit.date, amount: parts.interest, payee: credit.payee,
        notes: credit.notes ?? null, cleared: credit.cleared, transfer_id: interestChild },
    ],
  };
}

/** Anota o pagamento avaliado sobre o documento atual, sem desfazer gravação concorrente.
 * O primeiro registro do extrato herda os campos da divisão das condições, para a confirmação
 * retroativa não desfazer a escolha do usuário nem esquecer o que já foi avaliado.
 * @param {any} store @param {{accountId: string, contract?: any}} target @param {string} transactionId */
function _markDone(store, { accountId, contract }, transactionId) {
  store.update((/** @type {any} */ doc) => {
    const key = contract ? 'extratos' : 'contas';
    const record = doc[key]?.[accountId];
    if (!record && !contract) return doc;
    const base = record ?? extractSplitFields(doc, accountId);
    const separados = [...(base.separados ?? []), transactionId];
    return { ...doc, [key]: { ...doc[key], [accountId]: { ...base, separados } } };
  });
}

/** Grava a divisão (ou só a categoria, quando tudo é juro) e sincroniza.
 * @param {any} ctx @param {Payment} payment @param {{interest: number, principal: number}} parts */
async function _writeSplit(ctx, payment, parts) {
  await ctx.write(parts.principal === 0
    ? { updated: [{ id: payment.debit.id, category: ctx.interestId }] }
    : _splitLot(payment, parts, ctx.interestId));
  await ctx.api.sync();
}

/** @returns {Split} */
const _summary = (/** @type {any} */ target, /** @type {Payment} */ { debit }, /** @type {any} */ parts) => ({
  accountId: target.accountId, name: target.name, transactionId: debit.id, date: debit.date,
  paid: -debit.amount, ...parts,
});

/** Juros do pagamento: os da prestação do extrato ou, sem eles, os da correção. `null` adia a
 * avaliação: falta a correção do período, ou um extrato que cubra o pagamento.
 * @param {any} ctx @param {any} target
 * @param {{ledger: any[], payments: Payment[], installments: Map<string, any>}} data
 * @param {Payment} payment */
function _dueFor(ctx, target, { ledger, payments, installments }, { debit, credit }) {
  const installment = installments.get(debit.id);
  const informed = installment ? installmentInterest(installment) : null;
  if (informed !== null) return informed;
  const posted = _interestDue(ctx, target.accountId, ledger, payments, credit.date);
  return target.contract && posted <= 0 ? null : posted;
}

/** @param {any} ctx @param {string} accountId */
async function _accountData(ctx, accountId, contract) {
  const ledger = await _ledger(ctx.api, accountId);
  const payments = await _payments(ctx, ledger);
  return { ledger, payments, installments: contract ? _installmentsFor(contract, payments) : new Map() };
}

/** @param {any} ctx @param {any} target @param {SplitResult} result */
async function _splitAccount(ctx, target, result) {
  const data = await _accountData(ctx, target.accountId, target.contract);
  for (const payment of data.payments.filter(p => _isNew(ctx, target, p))) {
    const { debit, credit } = payment;
    if (target.record && pendingPeriods(target.record, credit.date).length) {
      result.waiting.push({ accountId: target.accountId, date: debit.date });
      continue;
    }
    const due = _dueFor(ctx, target, data, payment);
    if (due === null) continue;
    const parts = splitPayment(-debit.amount, due);
    payment.taken = parts.interest;
    if (parts.interest > 0) result.splits.push(_summary(target, payment, parts));
    if (ctx.dryRun) continue;
    if (parts.interest > 0) await _writeSplit(ctx, payment, parts);
    _markDone(ctx.store, target, debit.id);
  }
}

/** Contas com condições e a opção ligada; as anteriores à opção valem de hoje em diante.
 * @param {any} doc @param {any} input */
function _conditionTargets(doc, { today, contas, contractsDoc, loanLinked }) {
  let next = doc;
  const targets = [];
  for (const [accountId, record] of Object.entries(doc.contas)) {
    const account = contas.find((/** @type {any} */ c) => c.id === accountId);
    if (!isEligible({ conta: account, contract: contractsDoc.contas[accountId], loanLinked: !!account && loanLinked(account) })) continue;
    if (!splitEnabled(/** @type {any} */ (record))) continue;
    next = applySplitOption(next, accountId, undefined, today);
    const saved = next.contas[accountId];
    targets.push({ accountId, name: account.rotulo, record: saved, since: saved.separarDesde, done: saved.separados ?? [] });
  }
  return { doc: next, targets };
}

/** O mesmo para contas com extrato de contrato. @param {any} doc @param {any} input */
function _contractTargets(doc, { today, contas, contractsDoc }) {
  let next = doc;
  const targets = [];
  for (const account of contas) {
    const contract = contractsDoc.contas[account.id];
    if (account.papel !== 'emprestimo' || !contract) continue;
    if (!extractSplitOption(next, account.id, contract).enabled) continue;
    next = applyExtractSplitOption(next, account.id, contract, undefined, today);
    const { since, done } = extractSplitOption(next, account.id, contract);
    targets.push({ accountId: account.id, name: account.rotulo, contract, since, done });
  }
  return { doc: next, targets };
}

/** @param {any} doc @param {any} input */
function _plan(doc, input) {
  const conditions = _conditionTargets(doc, input);
  const contracts = _contractTargets(conditions.doc, input);
  return { doc: contracts.doc, targets: [...conditions.targets, ...contracts.targets] };
}

/** @param {any} input */
function _targets(input) {
  const original = input.store.read();
  let planned = _plan(original, input);
  if (!input.dryRun && planned.doc !== original) {
    input.store.update((/** @type {any} */ doc) => {
      planned = _plan(doc, input);
      return planned.doc;
    });
  }
  return planned.targets;
}

/** Dados do orçamento comuns a todas as contas, já recarregados. @param {any} api */
async function _budget(api) {
  await api.sync();
  const groups = await api.getCategoryGroups();
  return {
    accounts: new Map((await api.getAccounts()).map((/** @type {any} */ a) => [a.id, a])),
    transferAccounts: new Map((await api.getPayees()).map((/** @type {any} */ p) => [p.id, p.transfer_acct])),
    interestId: findCategoryId(groups.flatMap((/** @type {any} */ g) => g.categories ?? [])),
    transferCategories: new Set(groups.filter((/** @type {any} */ g) => isTransferGroup(g.name))
      .flatMap((/** @type {any} */ g) => (g.categories ?? []).map((/** @type {any} */ c) => c.id))),
    ledgers: new Map(),
  };
}

/** Orçamento pronto para dividir, ou o aviso do que impede.
 * @param {any} api @param {string[]} warnings */
async function _readyBudget(api, warnings) {
  let budget;
  try { budget = await _budget(api); }
  catch (e) {
    warnings.push(`orçamento não recarregado, separação adiada: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  if (!budget.interestId) {
    warnings.push('categoria "💸 Juros e encargos de crédito" não encontrada; pagamentos não separados');
    return null;
  }
  return budget;
}

/** @param {any} accounts @param {string} accountId */
const _isOpenDebt = (accounts, accountId) => {
  const debt = accounts.get(accountId);
  return Boolean(debt?.offbudget && !debt.closed);
};

/**
 * @param {{today: string, dryRun?: boolean, contas: any[], contractsDoc: any,
 *   loanLinked: (conta: any) => boolean, store: {read: () => any, update: (change: (doc: any) => any) => any}, api: any,
 *   write: (lot: {updated?: any[], added?: any[]}) => Promise<unknown>}} input
 *   `write` grava o lote sem o Actual criar ou apagar pernas por conta própria.
 * @returns {Promise<SplitResult>}
 */
async function runPaymentSplits(input) {
  const { today, dryRun = false, store, api, write } = input;
  /** @type {SplitResult} */
  const result = { splits: [], waiting: [], warnings: [] };
  const targets = _targets({ ...input, dryRun });
  if (targets.length === 0) return result;
  const budget = await _readyBudget(api, result.warnings);
  if (!budget) return result;
  const ctx = { ...budget, today, dryRun, store, api, write };
  for (const target of targets) {
    if (_isOpenDebt(budget.accounts, target.accountId)) await _splitAccount(ctx, target, result);
  }
  return result;
}

/**
 * Pagamentos já feitos que casam com prestação PAGA do extrato. Sem `confirm`, só lista; com
 * ele, divide os que o usuário viu, desde que os juros continuem os mesmos.
 * @param {{accountId: string, confirm?: Array<{transactionId: string, interest: number}>,
 *   today: string, contas: any[], contractsDoc: any, store: {read: () => any, update: (change: (doc: any) => any) => any},
 *   api: any, write: (lot: {updated?: any[], added?: any[]}) => Promise<unknown>}} input
 * @returns {Promise<SplitResult>}
 */
async function runRetroactiveSplits({ accountId, confirm, today, contas, contractsDoc, store, api, write }) {
  /** @type {SplitResult} */
  const result = { splits: [], waiting: [], warnings: [] };
  const account = contas.find(c => c.id === accountId && c.papel === 'emprestimo');
  const contract = contractsDoc.contas[accountId];
  if (!account || !contract) return result;
  const budget = await _readyBudget(api, result.warnings);
  if (!budget || !_isOpenDebt(budget.accounts, accountId)) return result;
  const ctx = { ...budget, today, store, api, write };
  const target = { accountId, name: account.rotulo, contract };
  const { payments, installments } = await _accountData(ctx, accountId, contract);
  const confirmed = confirm && new Map(confirm.map(c => [c.transactionId, c.interest]));
  for (const payment of payments.filter(p => _isUntouched(ctx, p))) {
    const installment = installments.get(payment.debit.id);
    if (!installment?.pagamento) continue;
    const parts = splitPayment(-payment.debit.amount, installmentInterest(installment) ?? 0);
    if (parts.interest === 0) continue;
    if (confirmed && confirmed.get(payment.debit.id) !== parts.interest) continue;
    result.splits.push(_summary(target, payment, parts));
    if (!confirmed) continue;
    await _writeSplit(ctx, payment, parts);
    _markDone(store, target, payment.debit.id);
  }
  return result;
}

/** Stores e vínculos reais. */
function _realInput() {
  const { debtContractsStore } = require('./contratos-divida.js');
  const { loansStore } = require('./loans-store.js');
  const loans = new Set(Object.values(loansStore.read().items || {}).flatMap(e => (e.loans || []).map(l => l.id)));
  return {
    contas: config.actualBudget.contas || [], contractsDoc: debtContractsStore.read(),
    loanLinked: (/** @type {any} */ conta) => !!conta.dividaId && loans.has(conta.dividaId),
    store: conditionsStore,
  };
}

/** Um tick com os stores e o SDK reais; só abre o SDK se alguma conta tem a opção ligada.
 * @param {{dryRun?: boolean, today?: string}} [opts] @returns {Promise<SplitResult>} */
async function runPaymentSplitsTick({ dryRun = false, today = dates.isoDate() } = {}) {
  const input = { ..._realInput(), today, dryRun };
  if (_targets({ ...input, dryRun: true }).length === 0) return { splits: [], waiting: [], warnings: [] };
  const { loadActualAPI, batchUpdateTransactions } = require('./sdk.js');
  return runPaymentSplits({ ...input, api: await loadActualAPI(), write: batchUpdateTransactions });
}

/** A retroativa com os stores reais e o SDK já carregado pelo chamador.
 * @param {{accountId: string, confirm?: Array<{transactionId: string, interest: number}>, api: any,
 *   today?: string}} opts */
function runRetroactiveSplitsWithStores({ accountId, confirm, api, today = dates.isoDate() }) {
  const { batchUpdateTransactions } = require('./sdk.js');
  return runRetroactiveSplits({ ..._realInput(), accountId, confirm, api, today, write: batchUpdateTransactions });
}

module.exports = {
  splitPayment, runPaymentSplits, runPaymentSplitsTick, runRetroactiveSplits, runRetroactiveSplitsWithStores,
};
