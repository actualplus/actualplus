'use strict';
// @ts-check
// Leituras e anotações compartilhadas entre as ferramentas MCP `buscar_transacoes` e
// `pendencias`: origem refinada, sugestão de categoria pelo histórico do favorecido e
// favorecidos parecidos. As fontes de dados são as mesmas do Pergunte e das telas.

const D = require('./mcp-diagnostico.js');

/** Leitura de mês memorizada: a listagem e o histórico da sugestão compartilham as mesmas leituras. */
function withMonthCache(sources) {
  /** @type {Map<string, Promise<any>>} */
  const months = new Map();
  const transactions = month => { if (!months.has(month)) months.set(month, Promise.resolve(sources.transactions(month))); return months.get(month); };
  return { ...sources, transactions };
}

/** IDs dos lançamentos gravados pela captura de carteira; sem a fonte (ou com falha), nenhum. */
async function capturedIds(sources) {
  try { return sources.captureIds ? new Set(await sources.captureIds()) : null; } catch { return null; }
}

/** Histórico de 12 meses por favorecido; `null` se a leitura falhar (a sugestão vira "indisponível"). */
async function readHistory(sources, today) {
  try { return D.indexHistory((await Promise.all(D.historyMonths(today).map(month => sources.transactions(month)))).flat(), today); } catch { return null; }
}

/** Origem refinada, sugestão de categoria (só sem categoria) e favorecidos parecidos em cada linha. */
async function annotateRows(sources, catalogs, rows) {
  const today = sources.today();
  const captured = await capturedIds(sources);
  const similar = D.similarPayees(catalogs.payees);
  const history = rows.some(row => !row.categoryId) ? await readHistory(sources, today) : null;
  return rows.map(row => ({ ...row, origin: D.refineOrigin(row.origin, row.id, captured),
    ...(row.categoryId ? {} : { suggestion: history ? D.suggestCategory({ ...row, payeeName: row.payee }, history) : D.unavailableSuggestion() }),
    similarPayees: (row.payeeId && similar.get(row.payeeId)) || [] }));
}

/** Nomes dos favorecidos da página; sem lista (ou com falha), `null` e o nome da própria linha vale. */
async function payeeNames(sources, rows) {
  if (!rows.some(row => row.payeeId)) return new Map();
  try { return new Map((await sources.payees()).map(item => [item.id, item.name])); } catch { return null; }
}

module.exports = { withMonthCache, capturedIds, readHistory, annotateRows, payeeNames };
