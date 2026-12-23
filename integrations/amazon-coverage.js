// @ts-check
'use strict';
// Registro dos pedidos da Amazon já detalhados, na tabela `amazon_coverage` do banco único. Guarda só ID, data do
// pedido, instante da análise e a compra normalizada mínima (ID, data, total, parcelas, títulos curtos); nunca HTML
// nem cookie.
const { operate } = require('./mercado-livre-store');

/** @typedef {{id: string, date: string | null, analyzedAt: number, purchase: any | null, charges?: string[]}} CoverageRow */

/** @param {string} dir CACHE_DIR da instalação (ou diretório isolado de teste) */
function createCoverageStore(dir) {
  /** @template T @param {(db: any) => T} operation @param {T} fallback @returns {T} */
  const run = (operation, fallback) => operate(dir, false, 'AMAZON_STORAGE_ERROR', operation) ?? fallback;
  return {
    /** @returns {CoverageRow[]} */
    read: () => run(db => db.prepare('SELECT * FROM amazon_coverage ORDER BY order_id').all().map((/** @type {any} */ row) => ({
      id: row.order_id, date: row.order_date, analyzedAt: row.analyzed_at, purchase: row.purchase ? JSON.parse(row.purchase) : null,
      charges: row.charges ? JSON.parse(row.charges) : [] })), []),
    /** @param {{upsert: CoverageRow[], remove: string[]}} change */
    apply: ({ upsert, remove }) => run(db => db.transaction(() => {
      const put = db.prepare(`INSERT INTO amazon_coverage(order_id, order_date, analyzed_at, purchase, charges) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(order_id) DO UPDATE SET order_date = excluded.order_date, analyzed_at = excluded.analyzed_at,
        purchase = excluded.purchase, charges = excluded.charges`);
      for (const row of upsert) put.run(row.id, row.date, row.analyzedAt, row.purchase ? JSON.stringify(row.purchase) : null,
        JSON.stringify(row.charges ?? []));
      for (const id of remove) db.prepare('DELETE FROM amazon_coverage WHERE order_id = ?').run(id);
    })(), undefined),
  };
}

const DAY_MS = 86400000;
const WINDOW_DAYS = 60;
const REVISIT_DAYS = 7;
const MAX_TITLES = 10;
const MAX_TITLE_LENGTH = 80;

/** Primeiro dia (YYYY-MM-DD) ainda dentro da janela de cobertura. @param {number} now */
const windowStart = now => new Date(now - WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);

/** Data do pedido: a da lista ou, sem ela, a guardada. Sem nenhuma, o pedido fica na janela.
 * @param {any} order @param {Map<string, CoverageRow>} known @param {number} now */
function inWindow(order, known, now) {
  const date = order.date?.iso ?? known.get(order.id)?.date ?? null;
  return date === null || date.slice(0, 10) >= windowStart(now);
}

/** Seleção dos detalhes da sincronização: primeiro os ainda não detalhados, depois os detalhados há mais de 7 dias,
 * cada grupo do mais recente ao mais antigo; pedidos fora da janela nunca entram.
 * @param {Map<string, CoverageRow>} known @param {number} now @returns {(orders: any[]) => any[]} */
function createPicker(known, now) {
  return orders => {
    const recent = orders.filter(order => inWindow(order, known, now));
    const byDate = [...recent].sort((a, b) => (b.date?.iso ?? '').localeCompare(a.date?.iso ?? ''));
    const unseen = byDate.filter(order => !known.has(order.id));
    const stale = byDate.filter(order => known.has(order.id) && (known.get(order.id)?.analyzedAt ?? 0) <= now - REVISIT_DAYS * DAY_MS);
    return [...unseen, ...stale];
  };
}

/** Compra mínima a guardar: sem nada além do necessário para continuar elegível.
 * @param {any} purchase */
function trimPurchase(purchase) {
  if (!purchase) return null;
  return { ...purchase, titles: purchase.titles.slice(0, MAX_TITLES).map((/** @type {string} */ title) => title.slice(0, MAX_TITLE_LENGTH)) };
}

module.exports = { DAY_MS, WINDOW_DAYS, createCoverageStore, createPicker, inWindow, trimPurchase, windowStart };
