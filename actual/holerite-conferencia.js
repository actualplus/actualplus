'use strict';
// @ts-check
//
// Conferência do líquido: o líquido de cada holerite contra o crédito de salário no extrato.
// `mensal`: crédito em categoria de `categorias.receitaRecorrente`; outros tipos: data de
// disponibilidade e valor, em qualquer categoria. O banco impresso no holerite escolhe a conta
// (mapeamento por banco em `PayslipDocument.bancos`), porque o usuário pode trocar de banco no ano.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');

const DEFAULT_TOLERANCE_CENTS = config.limits.payslipNetToleranceCents;
const DEFAULT_WINDOW_DAYS = config.limits.payslipNetWindowDays;
const ALERT_LOOKBACK_DAYS = 60;

/** @typedef {{id: string, date: string, amount: number, accountId: string|null, categoryId: string|null}} Credit */
/** @typedef {Credit & {parentId?: string}} CreditRow */
/** @typedef {'ok'|'divergent'|'missing'|'pending'|'upcoming'|'noDate'} CreditStatus */

/** @param {string} a @param {string} b dias de a até b */
const daysBetween = (a, b) => dates.daysBetween(a, b);

/** Créditos candidatos: janela de ±dias, conta do banco (se mapeada) e, no mensal, categoria de salário.
 * @param {import('./holerite.js').Payslip} payslip @param {CreditRow[]} credits
 * @param {{salaryCategoryIds: Set<string>, banks: Record<string, {conta: string}>, windowDays: number}} rules */
function candidatesFor(payslip, credits, { salaryCategoryIds, banks, windowDays }) {
  const date = /** @type {string} */ (payslip.disponibilidade);
  const account = payslip.bancoCredito ? banks[payslip.bancoCredito]?.conta : undefined;
  const eligible = credits.filter(c => Math.abs(daysBetween(date, c.date)) <= windowDays
    && (!account || c.accountId === account)
    && (payslip.tipo !== 'mensal' || (c.categoryId != null && salaryCategoryIds.has(c.categoryId))));
  /** @type {Map<string, Credit>} */
  const grouped = new Map();
  for (const { parentId, ...credit } of eligible) {
    const id = parentId || credit.id;
    const previous = grouped.get(id);
    if (previous) previous.amount += credit.amount;
    else grouped.set(id, { ...credit, id });
  }
  return [...grouped.values()].filter(credit => credit.amount > 0);
}

/** Estado de um holerite sem crédito casado, pelo dia de hoje. @param {string} date @param {string} today @param {number} windowDays
 * @returns {CreditStatus} */
function absentStatus(date, today, windowDays) {
  const elapsed = daysBetween(date, today);
  if (elapsed < 0) return 'upcoming';
  return elapsed > windowDays ? 'missing' : 'pending';
}

/** @typedef {{index: number, credit: Credit, amountGap: number, dateGap: number}} AttributionPair */
/** @typedef {{to: number, rev: number, cap: number, cost: number}} FlowEdge */

/** Aresta de capacidade 1 e custo por unidade, com a reversa para o fluxo residual.
 * @param {FlowEdge[][]} graph @param {number} from @param {number} to @param {number} cost */
function addFlowEdge(graph, from, to, cost) {
  graph[from].push({ to, rev: graph[to].length, cap: 1, cost });
  graph[to].push({ to: from, rev: graph[from].length - 1, cap: 0, cost: -cost });
}

/** Caminho de custo mínimo da origem ao destino no grafo residual (Bellman-Ford com fila), ou null.
 * @param {FlowEdge[][]} graph @param {number} source @param {number} sink
 * @returns {{node: number, edge: number}[]|null} */
function cheapestPath(graph, source, sink) {
  const dist = graph.map(() => Number.POSITIVE_INFINITY);
  const via = graph.map(() => ({ from: -1, edge: -1 }));
  const queued = graph.map(() => false);
  const queue = [source];
  dist[source] = 0;
  queued[source] = true;
  while (queue.length) {
    const node = /** @type {number} */ (queue.shift());
    queued[node] = false;
    graph[node].forEach((edge, index) => {
      const next = dist[node] + edge.cost;
      if (edge.cap <= 0 || next >= dist[edge.to]) return;
      dist[edge.to] = next;
      via[edge.to] = { from: node, edge: index };
      if (queued[edge.to]) return;
      queued[edge.to] = true;
      queue.push(edge.to);
    });
  }
  if (!Number.isFinite(dist[sink])) return null;
  const path = [];
  for (let node = sink; via[node].from >= 0; node = via[node].from) {
    path.unshift({ node: via[node].from, edge: via[node].edge });
  }
  return path;
}

/** Empurra uma unidade pelo caminho aumentante. @param {FlowEdge[][]} graph
 * @param {{node: number, edge: number}[]} path */
function augment(graph, path) {
  for (const step of path) {
    const edge = graph[step.node][step.edge];
    edge.cap -= 1;
    graph[edge.to][edge.rev].cap += 1;
  }
}

/** Todos os pares holerite–crédito permitidos, com as diferenças de valor e de data.
 * @param {import('./holerite.js').Payslip[]} payslips @param {CreditRow[]} credits
 * @param {{salaryCategoryIds: Set<string>, banks: Record<string, {conta: string}>, windowDays: number}} rules
 * @returns {AttributionPair[]} */
function attributionPairs(payslips, credits, rules) {
  /** @type {AttributionPair[]} */
  const pairs = [];
  payslips.forEach((payslip, index) => {
    const date = payslip.disponibilidade;
    if (!date) return;
    for (const credit of candidatesFor(payslip, credits, rules)) {
      pairs.push({ index, credit, amountGap: Math.abs(credit.amount - payslip.liquido),
        dateGap: Math.abs(daysBetween(date, credit.date)) });
    }
  });
  return pairs;
}

/** Crédito casado com cada holerite: cada crédito satisfaz no máximo um holerite. Maximiza quantos
 * holerites casam e, entre as atribuições máximas, minimiza a soma das diferenças de valor e depois
 * a das datas — um casamento localmente mais próximo não pode deixar outro holerite sem crédito.
 * Empates saem na ordem de holerite e de id do crédito. `payslips` na ordem de saída; o índice do
 * mapa é a posição nessa lista.
 * @param {import('./holerite.js').Payslip[]} payslips @param {CreditRow[]} credits
 * @param {{salaryCategoryIds: Set<string>, banks: Record<string, {conta: string}>, windowDays: number}} rules
 * @returns {Map<number, Credit>} */
function assignCredits(payslips, credits, rules) {
  const pairs = attributionPairs(payslips, credits, rules);
  /** @type {Map<number, Credit>} */
  const assigned = new Map();
  if (!pairs.length) return assigned;
  const creditIds = [...new Set(pairs.map(p => p.credit.id))].sort();
  const creditNode = new Map(creditIds.map((id, i) => [id, 1 + payslips.length + i]));
  const sink = 1 + payslips.length + creditIds.length;
  /** @type {FlowEdge[][]} */
  const graph = Array.from({ length: sink + 1 }, () => []);
  payslips.forEach((_, index) => addFlowEdge(graph, 0, 1 + index, 0));
  creditIds.forEach(id => addFlowEdge(graph, /** @type {number} */ (creditNode.get(id)), sink, 0));
  const maxDateGap = pairs.reduce((max, pair) => Math.max(max, pair.dateGap), 0);
  const maxMatches = Math.min(payslips.length, creditIds.length);
  const scale = maxDateGap * maxMatches + 1;
  /** @type {Map<string, {from: number, index: number}>} */
  const edgeOf = new Map();
  pairs.sort((a, b) => a.index - b.index || a.credit.id.localeCompare(b.credit.id));
  for (const pair of pairs) {
    const from = 1 + pair.index;
    edgeOf.set(`${pair.index}:${pair.credit.id}`, { from, index: graph[from].length });
    addFlowEdge(graph, from, /** @type {number} */ (creditNode.get(pair.credit.id)),
      pair.amountGap * scale + pair.dateGap);
  }
  for (let path = cheapestPath(graph, 0, sink); path; path = cheapestPath(graph, 0, sink)) augment(graph, path);
  for (const pair of pairs) {
    const edge = edgeOf.get(`${pair.index}:${pair.credit.id}`);
    if (edge && graph[edge.from][edge.index].cap === 0) assigned.set(pair.index, pair.credit);
  }
  return assigned;
}

/**
 * Confere o líquido de cada holerite com o crédito no extrato; do mais recente para o mais antigo.
 * `ok`: dentro da tolerância; `divergent`: crédito achado com outro valor (o mais próximo); `missing`:
 * nenhum crédito e a janela já fechou; `pending`: ainda dentro da janela; `upcoming`: antes da
 * disponibilidade; `noDate`: holerite sem data de disponibilidade. Cada crédito confere um holerite.
 * @param {{payslips: import('./holerite.js').Payslip[], credits: CreditRow[], salaryCategoryIds: Set<string>,
 *   banks: Record<string, {conta: string}>, today: string, toleranceCents?: number, windowDays?: number}} input */
function checkNetCredits({ payslips, credits, salaryCategoryIds, banks, today, toleranceCents = DEFAULT_TOLERANCE_CENTS, windowDays = DEFAULT_WINDOW_DAYS }) {
  const sorted = payslips.slice().sort((a, b) => b.competencia.localeCompare(a.competencia));
  const assigned = assignCredits(sorted, credits, { salaryCategoryIds, banks, windowDays });
  return sorted
    .map((p, index) => {
      const base = { key: `${p.competencia}:${p.tipo}`, month: p.competencia, tipo: p.tipo, parcela: p.parcela,
        expected: p.liquido, date: p.disponibilidade, banco: p.bancoCredito };
      if (!p.disponibilidade) return { ...base, status: /** @type {CreditStatus} */ ('noDate'), credit: null, difference: null };
      const found = assigned.get(index);
      if (!found) return { ...base, status: absentStatus(p.disponibilidade, today, windowDays), credit: null, difference: null };
      const difference = found.amount - p.liquido;
      return { ...base, status: /** @type {CreditStatus} */ (Math.abs(difference) <= toleranceCents ? 'ok' : 'divergent'), credit: found, difference };
    });
}

/** Alertas acionáveis: divergência ou crédito ausente, de holerite recente (os antigos não realertam).
 * `key` identifica o episódio (competência, tipo, estado e valor creditado) para não duplicar alerta já
 * emitido. @param {{items: ReturnType<typeof checkNetCredits>, today: string, lookbackDays?: number}} input */
function payslipCreditAlerts({ items, today, lookbackDays = ALERT_LOOKBACK_DAYS }) {
  const alerts = items
    .filter(i => (i.status === 'divergent' || i.status === 'missing') && i.date && daysBetween(i.date, today) <= lookbackDays)
    .map(i => ({ ...i, key: `${i.key}:${i.status}:${i.credit ? i.credit.amount : 'none'}` }));
  return { alerts };
}

/** Créditos do extrato entre duas datas ISO (receitas e transferências recebidas; sem os pais de
 * split). Os filhos trazem `parentId` para `candidatesFor()` somar o crédito individual sem
 * duplicar o valor do pai. @param {import('better-sqlite3').Database} db @param {string} from
 * @param {string} to @returns {CreditRow[]} */
function fetchCredits(db, from, to) {
  const toInt = (/** @type {string} */ iso) => Number(iso.replaceAll('-', ''));
  return db.prepare(`SELECT id, date, amount, acct AS accountId, category AS categoryId,
      NULLIF(parent_id, '') AS parentId FROM transactions
    WHERE tombstone = 0 AND amount > 0 AND (isParent IS NULL OR isParent = 0) AND date >= ? AND date <= ?`)
    .all(toInt(from), toInt(to)).map(row =>
      ({ ...creditFromRow(row), parentId: row.parentId ?? undefined }));
}

/** @param {any} row @returns {Credit} */
function creditFromRow(row) {
  return { id: row.id, date: dates.isoDate(dates.parseAbDate(row.date)), amount: row.amount,
    accountId: row.accountId ?? null, categoryId: row.categoryId ?? null };
}

/** Conferência no perímetro operacional do caixa realizado, com corte `to` exclusivo.
 * @param {{doc: import('./holerite.js').PayslipDocument, db: import('better-sqlite3').Database,
 *   from: string, to: string, today: string, openAccountsOnly: boolean}} input */
function checkRealizedPayslipCredits({ doc, db, from, to, today, openAccountsOnly }) {
  const { flowPerimeterSql } = require('./fluxo.js');
  const { joins, where } = flowPerimeterSql(db, { openAccountsOnly });
  const { investment, savings } = require('./aportes.js').resolveAporteCategoryIds(db);
  const toInt = (/** @type {string} */ iso) => Number(iso.replaceAll('-', ''));
  const credits = db.prepare(`SELECT t.id, t.date, t.amount, t.acct AS accountId, c.id AS categoryId,
      NULLIF(t.parent_id, '') AS parentId
    FROM transactions t ${joins}
    WHERE ${where} AND t.date >= ? AND t.date < ?
      AND (CASE WHEN NULLIF(t.parent_id, '') IS NULL THEN t.amount > 0 ELSE g.is_income = 1 END)
      AND COALESCE(t.starting_balance_flag, 0) = 0 AND c.id IS NOT ? AND c.id IS NOT ?`)
    .all(toInt(from), toInt(to), investment ?? '', savings ?? '').map(row =>
      ({ ...creditFromRow(row), parentId: row.parentId ?? undefined }));
  const salaryCategoryIds = require('./budget.js').resolveSalaryCategoryIds(db);
  return checkNetCredits({ payslips: Object.values(doc.holerites), credits, salaryCategoryIds, banks: doc.bancos, today });
}

/** Conferência completa contra o extrato do Actual: créditos na janela de cada disponibilidade, categorias de
 * salário (`categorias.receitaRecorrente`) e o mapeamento banco → conta do documento.
 * @param {{doc: import('./holerite.js').PayslipDocument, db: import('better-sqlite3').Database, today: string}} input */
function checkPayslipCredits({ doc, db, today }) {
  const payslips = Object.values(doc.holerites);
  const days = payslips.flatMap(p => (p.disponibilidade ? [p.disponibilidade] : [])).sort();
  if (!days.length) return checkNetCredits({ payslips, credits: [], salaryCategoryIds: new Set(), banks: doc.bancos, today });
  const credits = fetchCredits(db, dates.addDays(days[0], -DEFAULT_WINDOW_DAYS), dates.addDays(days[days.length - 1], DEFAULT_WINDOW_DAYS));
  const salaryCategoryIds = require('./budget.js').resolveSalaryCategoryIds(db);
  return checkNetCredits({ payslips, credits, salaryCategoryIds, banks: doc.bancos, today });
}

module.exports = { checkNetCredits, checkPayslipCredits, checkRealizedPayslipCredits, payslipCreditAlerts,
  fetchCredits, candidatesFor, assignCredits, attributionPairs, DEFAULT_TOLERANCE_CENTS, DEFAULT_WINDOW_DAYS };
