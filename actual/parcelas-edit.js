'use strict';
// @ts-check
const { resolveInstallmentEdit, installmentError } = require('./parcelas.js');

/** Revalida a série na cópia que o SDK realmente escreverá.
 * @param {any} ab @param {any} expected @param {string} id */
async function revalidateInstallments(ab, expected, id) {
  const accountId = expected.members[0].accountId;
  const account = (await ab.getAccounts()).find(item => item.id === accountId);
  if (!account || account.closed || account.offbudget) {
    throw installmentError('locked');
  }
  const transactions = await ab.getTransactions(accountId, '0001-01-01', '9999-12-31');
  const rows = transactions.flatMap(transaction => [transaction, ...(transaction.subtransactions || [])])
    .map(row => ({ ...row, accountId: row.account, isParent: row.is_parent, isChild: row.is_child,
      transferred_id: row.transfer_id, offbudget: account.offbudget, closed: account.closed }));
  const current = resolveInstallmentEdit(rows, id, expected.context);
  const ids = group => group?.members.map(row => row.id).sort().join(',');
  if (!current || ids(current) !== ids(expected)) {
    throw installmentError('changed');
  }
  return current;
}

/** Um único lote CRDT: falha antes/durante a aplicação não deixa um prefixo salvo.
 * @param {any} ab @param {any} engine @param {Array<{id:string}>} updated
 * @param {string[]} months @param {boolean} dryRun @param {boolean} [deferSync] */
async function _sendInstallmentUpdate(ab, engine, updated, months, dryRun, deferSync = false) {
  const result = { ids: updated.map(item => item.id), months, applied: updated.length, dryRun, syncPending: false };
  if (dryRun || updated.length === 0) return result;
  await engine.send('transactions-batch-update', { updated, runTransfers: false, learnCategories: false, detectOrphanPayees: false });
  // O commit local já terminou. Falha de rede não deve fazer a UI afirmar rollback.
  if (!deferSync) {
    try { await ab.sync(); } catch { result.syncPending = true; }
  }
  return result;
}

/** Um único lote CRDT: falha antes/durante a aplicação não deixa um prefixo salvo.
 * @param {any} ab @param {any} engine @param {any} expected
 * @param {string} id @param {'notes'|'category'|'payee'} field @param {string} value
 * @param {{dryRun?:boolean}} [options] */
async function writeInstallmentField(ab, engine, expected, id, field, value, { dryRun = false } = {}) {
  // `notes` aceita vazio: remover a última tag de uma parcela deixa a nota em
  // branco, como na edição da transação avulsa. Categoria e favorecido não.
  if (!['notes', 'category', 'payee'].includes(field) || typeof value !== 'string'
    || (field !== 'notes' && !value.trim())) {
    throw installmentError('invalidValue', 'INSTALLMENT_INPUT');
  }
  if (!engine || typeof engine.send !== 'function') throw new Error('Actual batch mutation is unavailable');
  // Sincronizar ANTES da revalidação evita editar uma série removida em outro aparelho.
  if (!dryRun) await ab.sync();
  const current = await revalidateInstallments(ab, expected, id);
  if (field === 'category') {
    const groups = await ab.getCategoryGroups();
    if (!groups.some(group => !group.hidden && (group.categories || []).some(category => !category.hidden && category.id === value))) {
      throw installmentError('invalidCategory', 'INSTALLMENT_INPUT');
    }
  }
  if (field === 'payee') {
    const payees = await ab.getPayees();
    if (!payees.some(payee => payee.id === value && payee.name)) {
      throw installmentError('invalidPayee', 'INSTALLMENT_INPUT');
    }
  }
  const updated = current.members.map(member => ({ id: member.id, [field]: value }));
  return _sendInstallmentUpdate(ab, engine, updated,
    [...new Set(current.members.map(member => member.date.slice(0, 7)))], dryRun);
}

/** Aplica a MESMA operação de nota a cada membro, partindo da nota ATUAL de cada
 * um: a série pode ter notas e tags diferentes (a identidade vem da importação).
 * Só os membros cuja nota muda entram no lote. Devolve também a nota FINAL de
 * cada membro (inclusive os inalterados): a resposta da rota precisa refletir o
 * que foi gravado depois do sync, não o snapshot lido antes dele.
 * @param {any} ab @param {any} engine @param {any} expected
 * @param {string} id @param {(notes: string) => string} apply
 * @param {{dryRun?:boolean, deferSync?:boolean}} [options] */
async function writeInstallmentNotes(ab, engine, expected, id, apply, { dryRun = false, deferSync = false } = {}) {
  if (typeof apply !== 'function') throw installmentError('invalidValue', 'INSTALLMENT_INPUT');
  if (!engine || typeof engine.send !== 'function') throw new Error('Actual batch mutation is unavailable');
  // Em lotes, revalida a cópia local antes de escrever. A rota sincroniza ao final.
  if (!dryRun && !deferSync) await ab.sync();
  const current = await revalidateInstallments(ab, expected, id);
  const final = current.members.map(member => ({ id: member.id, date: member.date,
    before: member.notes || '', after: apply(member.notes || '') }));
  const changed = final.filter(member => member.after !== member.before);
  const result = await _sendInstallmentUpdate(ab, engine,
    changed.map(member => ({ id: member.id, notes: member.after })),
    [...new Set(changed.map(member => member.date.slice(0, 7)))], dryRun, deferSync);
  return { ...result, notes: Object.fromEntries(final.map(member => [member.id, member.after])) };
}

module.exports = { revalidateInstallments, writeInstallmentField, writeInstallmentNotes };
