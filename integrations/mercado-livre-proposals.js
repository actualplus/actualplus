// @ts-check
'use strict';
const { operate } = require('./mercado-livre-store');

const INSTALLMENT_ROUNDING_CENTS = 1;
const PROPOSAL = "(group_key = ? OR (group_key = '' AND order_id = ?))";

/** Prefixo das tabelas da fonte a partir do código de erro da integração. @param {string} errorCode */
const prefixoDaFonte = errorCode => (errorCode === 'AMAZON_STORAGE_ERROR' ? 'amazon_' : 'meli_');

/**
 * Enxerga `proposals`/`proposal_state` como as tabelas prefixadas daquela
 * fonte. Assim as consultas continuam legíveis e o banco é o mesmo
 * (`actualplus.sqlite`); nenhum `connection.sqlite` é aberto.
 * @param {any} db @param {string} prefixo
 */
function comPrefixo(db, prefixo) {
  const trocar = (/** @type {string} */ sql) => sql
    .replace(/\bproposals\b/g, `${prefixo}proposals`)
    .replace(/\bproposal_state\b/g, `${prefixo}proposal_state`);
  return {
    prepare: (/** @type {string} */ sql) => db.prepare(trocar(sql)),
    exec: (/** @type {string} */ sql) => db.exec(trocar(sql)),
    transaction: (/** @type {any} */ fn) => db.transaction(fn),
    pragma: (/** @type {string} */ sql, options) => db.pragma(sql, options),
    name: db.name,
  };
}

/** @typedef {{orderId: string, transactionId: string, slot: string, suggested: boolean, orderTitle: string,
 * description: string, orderDate: string, expectedCents: number, installments?: number, method?: string, refund?: boolean,
 * txDate: string, txAmountCents: number, txLabel: string, accountName: string, txSignedCents?: number, accountId?: string, groupOrders?: string[],
 * groupKey?: string}} ProposalRow */

/** Propostas de atualização de lançamentos, nas tabelas `<fonte>_proposals` do
 * banco único. Sem segredos: só ids, títulos e centavos.
 * Cada fonte (Mercado Livre, Amazon) usa o seu prefixo.
 * @param {string} dir CACHE_DIR da instalação (ou diretório isolado de teste)
 * @param {string} [errorCode] código de falha do banco */
function createProposalStore(dir, errorCode = 'MELI_STORAGE_ERROR') {
  const prefixo = prefixoDaFonte(errorCode);
  /** @template T @param {(db: any) => T} operation @param {any} [fallback] @returns {T} */
  const run = (operation, fallback = undefined) => operate(dir, false, errorCode, db => operation(comPrefixo(db, prefixo))) ?? fallback;
  return {
    pending: () => run(db => db.prepare(`SELECT * FROM proposals WHERE state = 'pendente'
      ORDER BY order_date, group_key, order_id, slot, transaction_id`).all().map(toRow), []),
    pendingForOrder: orderId => run(db => db.prepare(`SELECT * FROM proposals
      WHERE state = 'pendente' AND order_id = ? ORDER BY slot, transaction_id`).all(orderId).map(toRow), []),
    pendingForProposal: id => run(db => db.prepare(`SELECT * FROM proposals
      WHERE state = 'pendente' AND ${PROPOSAL} ORDER BY order_date, order_id, slot, transaction_id`)
      .all(id, id).map(toRow), []),
    appliedForProposal: id => run(db => db.prepare(`SELECT * FROM proposals
      WHERE state = 'aplicada' AND ${PROPOSAL} ORDER BY order_id, slot, transaction_id`)
      .all(id, id).map(toRow), []),
    /** Linhas já aplicadas (pedido e lançamento), para reconhecer conclusões gravadas por outra chave de pedido. */
    appliedRows: () => run(db => db.prepare(`SELECT order_id, transaction_id, tx_date, tx_amount_cents FROM proposals
      WHERE state = 'aplicada'`).all().map((/** @type {any} */ row) => ({ orderId: row.order_id,
      transactionId: row.transaction_id, txDate: row.tx_date, txAmountCents: row.tx_amount_cents })), []),
    /** Exclusões de todas as fontes usam somente o mapeamento histórico gravado, nunca a ordem atual da API. */
    exclusions: () => run(db => {
      const resolved = new Set();
      const applied = new Set();
      const completed = new Set();
      const appliedSlots = new Set();
      for (const row of db.prepare(
        `SELECT order_id, transaction_id, slot, state, installments, expected_cents, tx_amount_cents
         FROM proposals WHERE state != 'pendente'`).all()) {
        resolved.add(`${row.order_id}:${row.slot}:${row.transaction_id}`);
        if (row.state !== 'aplicada') continue;
        applied.add(row.transaction_id);
        appliedSlots.add(`${row.order_id}:${row.slot}:${row.transaction_id}`);
        for (const slot of completedSlots(row)) completed.add(`${row.order_id}:${slot}`);
      }
      return { resolved, applied, completed, appliedSlots };
    }, { resolved: new Set(), applied: new Set(), completed: new Set(), appliedSlots: new Set() }),
    appliedElsewhere: (orderId, ids) => run(db => ids.filter(id => db.prepare(
      `SELECT 1 FROM proposals WHERE state = 'aplicada' AND transaction_id = ? AND NOT ${PROPOSAL}`)
      .get(id, orderId, orderId)), []),
    discardOrders: orderIds => run(db => db.transaction(() => {
      const pending = db.prepare("SELECT * FROM proposals WHERE state = 'pendente'").all();
      const dropped = affectedProposals(pending, new Set(orderIds));
      for (const id of dropped) discardProposal(db, id);
    })()),
    save: (/** @type {Array<{orderId: string, rows: ProposalRow[], groupOrders?: string[], groupKey?: string}>} */ orders) => run(db => db.transaction(() => {
      for (const { orderId, rows, groupOrders, groupKey } of orders) {
        replaceProposal(db, orderId, rows, groupOrders, groupKey);
      }
    })()),
    discardForTransactions: (/** @type {string[]} */ ids) => run(db => db.transaction(() => {
      for (const id of ids) db.prepare("UPDATE proposals SET state = 'descartada' WHERE state = 'pendente' AND transaction_id = ?").run(id);
    })()),
    markApplied: (orderId, assignments) => run(db => db.transaction(() => resolveRows(db, String(orderId), assignments))()),
    dismiss: orderId => run(db => discardProposal(db, String(orderId))),
    readCursor: () => run(db => {
      const row = db.prepare("SELECT value FROM proposal_state WHERE key = 'cursor'").get();
      return row ? JSON.parse(row.value) : {};
    }, {}),
    writeCursor: cursor => run(db => db.prepare(`INSERT INTO proposal_state(key, value) VALUES ('cursor', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(cursor))),
    /** Compras parceladas ainda abertas, guardadas em `proposal_state` (sem tabela nova): só id, data e último mês. */
    readOpenInstallments: () => run(db => {
      const row = db.prepare("SELECT value FROM proposal_state WHERE key = 'open_installments'").get();
      if (!row) return [];
      try {
        const parsed = JSON.parse(row.value);
        return Array.isArray(parsed) ? parsed.filter(validOpenInstallment) : [];
      } catch { return []; }
    }, []),
    writeOpenInstallments: list => run(db => db.prepare(`INSERT INTO proposal_state(key, value)
      VALUES ('open_installments', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(list))),
    /** Compras encerradas por cancelamento/estorno, para a recuperação legada não reabri-las até o fim do prazo. */
    readClosedInstallments: () => run(db => {
      const row = db.prepare("SELECT value FROM proposal_state WHERE key = 'closed_installments'").get();
      if (!row) return [];
      try {
        const parsed = JSON.parse(row.value);
        return Array.isArray(parsed) ? parsed.filter(validOpenInstallment) : [];
      } catch { return []; }
    }, []),
    writeClosedInstallments: list => run(db => db.prepare(`INSERT INTO proposal_state(key, value)
      VALUES ('closed_installments', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(list))),
    /** Linhas de pagamentos parcelados existentes, para recuperar compras parciais anteriores a este estado. */
    installmentOrders: () => run(db => db.prepare(`SELECT order_id, order_date, installments, slot, state
      FROM proposals WHERE installments > 1 AND state != 'descartada' ORDER BY order_id, slot`).all()
      .map((/** @type {any} */ row) => ({
        orderId: row.order_id, orderDate: row.order_date, installments: row.installments, slot: row.slot })), []),
  };
}

/** @param {any} entry @returns {boolean} */
function validOpenInstallment(entry) {
  return Boolean(entry) && typeof entry.id === 'string' && typeof entry.date === 'string'
    && /^\d{4}-\d{2}$/.test(entry.untilMonth ?? '');
}

/** Salva uma proposta com seu conjunto explícito de vagas reais. Remove atomicamente qualquer proposta pendente
 * que dispute uma dessas vagas, nas duas direções: o grupo tira as individuais dos membros e a individual tira
 * o grupo inteiro que a cobria. As linhas já aplicadas ou descartadas não mudam.
 * @param {any} db @param {string} orderId @param {ProposalRow[]} rows @param {string[]} [memberOrders] @param {string} [groupKey] */
function replaceProposal(db, orderId, rows, memberOrders, groupKey) {
  const key = groupKey || rows[0]?.groupKey || '';
  const members = new Set([orderId, ...(memberOrders ?? []), ...rows.map(row => row.orderId)]);
  const slots = new Set(rows.map(row => `${row.orderId}:${row.slot}`));
  const pending = db.prepare("SELECT * FROM proposals WHERE state = 'pendente'").all();
  const removedGroups = groupsToDrop(pending, key, members, slots);
  const remove = db.prepare('DELETE FROM proposals WHERE state = ? AND order_id = ? AND slot = ? AND transaction_id = ?');
  for (const row of pending) {
    if (row.group_key ? removedGroups.has(row.group_key) : members.has(row.order_id) || slots.has(`${row.order_id}:${row.slot}`)) {
      remove.run('pendente', row.order_id, row.slot, row.transaction_id);
    }
  }
  const insert = db.prepare(`INSERT INTO proposals(order_id, transaction_id, slot, state, suggested,
    order_title, description, order_date, expected_cents, tx_date, tx_amount_cents, tx_label, account_name, installments, method, refund, group_orders, group_key, tx_signed_cents, account_id)
    VALUES (?, ?, ?, 'pendente', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const row of rows) {
    insert.run(row.orderId ?? orderId, row.transactionId, row.slot, row.suggested ? 1 : 0, row.orderTitle, row.description,
      row.orderDate, row.expectedCents, row.txDate, row.txAmountCents, row.txLabel, row.accountName ?? '', row.installments ?? 0,
      row.method ?? '', row.refund ? 1 : 0, groupOrders(row, memberOrders), key, row.txSignedCents ?? 0, row.accountId ?? '');
  }
}

/** Grupos que precisam sair por inteiro quando uma das suas vagas é substituída.
 * @param {any[]} pending @param {string} key @param {Set<string>} members @param {Set<string>} slots @returns {Set<string>} */
function groupsToDrop(pending, key, members, slots) {
  const dropped = new Set();
  for (const row of pending) {
    if (!row.group_key) continue;
    if (row.group_key === key || members.has(row.order_id) || slots.has(`${row.order_id}:${row.slot}`)
        || parseGroupOrders(row.group_orders).some(member => members.has(member))) dropped.add(row.group_key);
  }
  return dropped;
}

/** @param {{groupOrders?: string[], orderId: string}} row @param {string[]} [memberOrders] @returns {string} */
function groupOrders(row, memberOrders) {
  const members = Array.isArray(row.groupOrders) && row.groupOrders.length ? row.groupOrders : memberOrders;
  return Array.isArray(members) && members.length ? JSON.stringify(members) : '';
}

/** @param {string} value @returns {string[]} */
function parseGroupOrders(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : [];
  } catch { return []; }
}

/** Vagas concluídas por uma proposta aplicada. Débito do valor total de um pedido parcelado (pagamento integral)
 * conclui todas as parcelas do pagamento; débito de uma parcela conclui só a sua vaga (`pagamento.parcela`).
 * @param {{slot: string, installments: number, expected_cents: number, tx_amount_cents: number}} row @returns {string[]} */
function completedSlots(row) {
  const [payment] = row.slot.split('.');
  const paidInFull = row.installments > 1 && Math.abs(row.tx_amount_cents - row.expected_cents) > INSTALLMENT_ROUNDING_CENTS;
  if (!paidInFull) return [row.slot];
  return Array.from({ length: row.installments }, (_, number) => `${payment}.${number + 1}`);
}

/** Cada escolha (vaga + lançamento) vira aplicada; as outras opções da mesma vaga e, nas demais propostas,
 * o mesmo lançamento ficam descartados. Só as vagas efetivamente escolhidas mudam.
 * @param {any} db @param {string} proposalId @param {Array<{transactionId: string, slot: string, orderId?: string}>} assignments */
function resolveRows(db, proposalId, assignments) {
  const chosen = new Map();
  for (const { transactionId, slot, orderId } of assignments) {
    const rowOrder = orderId ?? proposalId;
    const row = db.prepare(`SELECT * FROM proposals WHERE state = 'pendente' AND ${PROPOSAL}
      AND order_id = ? AND slot = ? AND transaction_id = ?`).get(proposalId, proposalId, rowOrder, slot, transactionId);
    if (!row) continue;
    db.prepare(`UPDATE proposals SET state = 'aplicada' WHERE state = 'pendente' AND ${PROPOSAL}
      AND order_id = ? AND slot = ? AND transaction_id = ?`).run(proposalId, proposalId, rowOrder, slot, transactionId);
    chosen.set(`${rowOrder}:${slot}`, rowOrder);
  }
  for (const slotKey of chosen.keys()) {
    const [rowOrder, slot] = splitSlotKey(slotKey);
    db.prepare(`UPDATE proposals SET state = 'descartada' WHERE state = 'pendente' AND ${PROPOSAL}
      AND order_id = ? AND slot = ?`).run(proposalId, proposalId, rowOrder, slot);
  }
  const ids = new Set(assignments.map(item => item.transactionId));
  for (const id of ids) {
    db.prepare("UPDATE proposals SET state = 'descartada' WHERE state = 'pendente' AND transaction_id = ?").run(id);
  }
}

/** @param {string} value @returns {[string, string]} */
function splitSlotKey(value) {
  const at = value.lastIndexOf(':');
  return [value.slice(0, at), value.slice(at + 1)];
}

/** Uma proposta inteira (grupo ou pedido) sai: usado no descarte coordenado e em pedido inelegível.
 * @param {any} db @param {string} proposalId @returns {number} */
function discardProposal(db, proposalId) {
  return db.prepare(`UPDATE proposals SET state = 'descartada' WHERE state = 'pendente' AND ${PROPOSAL}`)
    .run(proposalId, proposalId).changes;
}

/** Propostas afetadas por pedidos inelegíveis: o grupo inteiro sai se um membro sair.
 * @param {any[]} pending @param {Set<string>} orderIds @returns {string[]} */
function affectedProposals(pending, orderIds) {
  const affected = new Set();
  for (const row of pending) {
    const members = [row.order_id, ...parseGroupOrders(row.group_orders)];
    if (members.some(member => orderIds.has(member))) affected.add(row.group_key || row.order_id);
  }
  return [...affected];
}

/** @param {any} row @returns {ProposalRow} */
function toRow(row) {
  return { orderId: row.order_id, transactionId: row.transaction_id, slot: row.slot, suggested: row.suggested === 1,
    orderTitle: row.order_title, description: row.description, orderDate: row.order_date,
    expectedCents: row.expected_cents, txDate: row.tx_date, txAmountCents: row.tx_amount_cents, txLabel: row.tx_label,
    accountName: row.account_name, installments: row.installments ?? 0,
    method: row.method ?? '', refund: row.refund === 1, groupOrders: parseGroupOrders(row.group_orders),
    groupKey: row.group_key ?? '', txSignedCents: row.tx_signed_cents ?? 0, accountId: row.account_id ?? '' };
}

module.exports = { createProposalStore };
