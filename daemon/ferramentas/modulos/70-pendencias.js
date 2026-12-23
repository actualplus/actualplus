'use strict';
// @ts-check
// Ferramenta MCP `pendencias`: o que precisa de atenção no orçamento (lançamentos sem
// categoria, compras no débito sem captura, transferências não vinculadas e problemas de Open Finance).

const C = require('../comum.js');
const D = require('../../mcp-diagnostico.js');
const { withMonthCache, readHistory, payeeNames } = require('../../mcp-anotacao.js');

const definicoes = [
  { name: 'pendencias', title: 'Pendências do orçamento', description: 'O que precisa de atenção: lançamentos sem categoria no mês (semCategoria: count e total de todos; rows paginadas com id, data, conta, valor, favorecido, payeeId e suggestion, a categoria sugerida pelo histórico (favorecido exato ou um único parecido) ou o motivo de não haver), transferências entre contas próprias não vinculadas (transferenciasNaoVinculadas: sim/não; transferenciasPendentes: count e até 20 rows, as mais recentes, com id, data, conta, valor, descrição, categoria da Pluggy e o motivo: sem par, ambíguo, conexão não identificada ou par achado aguardando vínculo), compras no débito sem favorecido e sem captura nos últimos 30 dias (debitosSemCaptura: count e até 20 rows), e contas do Open Finance com conexão com problema ou sincronização atrasada (mais de 3 dias). Fonte que falhou vem null e listada em indisponiveis.',
    inputSchema: { type: 'object', properties: { cursor: C.CURSOR }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ nextCursor: { type: 'string' }, semCategoria: { type: ['object', 'null'] }, transferenciasNaoVinculadas: { type: ['boolean', 'null'] }, transferenciasPendentes: { type: ['object', 'null'] }, openFinance: { type: ['array', 'null'] }, debitosSemCaptura: { type: ['object', 'null'] }, indisponiveis: { type: 'array', items: { type: 'string' } } }) },
];

/** Lançamentos sem categoria do mês: contagem e total de todos, linhas só da página (com sugestão). `section: null` se a lista falhar. */
async function uncategorizedSection(sources, offset) {
  let all;
  try { all = await sources.uncategorized(); } catch { return { section: null, degraded: [] }; }
  try {
    const total = all.every(row => Number.isFinite(row.amount)) ? C.reais(all.reduce((sum, row) => sum + row.amount, 0)) : null;
    const paged = C.page(all, offset);
    const names = await payeeNames(sources, paged.rows);
    const history = paged.rows.length ? await readHistory(withMonthCache(sources), sources.today()) : null;
    const rows = paged.rows.map(row => {
      const payee = (row.payeeId && names?.get(row.payeeId)) || row.payee || '';
      return { id: row.id ?? null, date: row.date ?? null, account: row.account ?? null, amount: C.reais(row.amount), payee, payeeId: row.payeeId ?? null,
        suggestion: history ? D.suggestCategory({ ...row, payeeName: payee }, history) : D.unavailableSuggestion() };
    });
    return { section: { count: all.length, total, rows }, nextCursor: paged.nextCursor, degraded: names === null ? ['favorecidos'] : [] };
  } catch (error) {
    if (error.toolError) throw error;
    return { section: null, degraded: [] };
  }
}

/** Transferências sem vínculo, as `LIST_MAX` mais recentes; `count` é o total. `null` se a leitura falhar. */
async function unlinkedTransfersSection(sources) {
  try {
    const all = await sources.unlinkedTransferList();
    return { count: all.length, truncated: all.length > C.LIST_MAX,
      rows: all.slice(0, C.LIST_MAX).map(item => ({ id: item.id, date: item.date, account: item.account,
        amount: C.reais(item.amount), description: item.description ?? null,
        pluggyCategory: item.pluggyCategory ?? null, reason: item.reason })) };
  } catch { return null; }
}

/** Compras no débito sem captura, limitadas às mais recentes. */
async function uncapturedDebitsSection(sources, today) {
  try {
    const all = await sources.uncapturedDebits(today);
    return { count: all.length, truncated: all.length > C.LIST_MAX,
      rows: all.slice(0, C.LIST_MAX).map(item => ({ id: item.id, accountId: item.accountId,
        account: item.accountName, date: item.date, amount: C.reais(item.amount) })) };
  } catch { return null; }
}

async function pending(sources, args = {}) {
  const today = sources.today();
  const now = Date.parse(`${today}T12:00:00Z`);
  const { section: semCategoria, nextCursor, degraded } = await uncategorizedSection(sources, C.decodeCursor(args.cursor));
  let transferenciasNaoVinculadas = null;
  try { transferenciasNaoVinculadas = !!(await sources.unlinkedTransfers()); } catch { transferenciasNaoVinculadas = null; }
  const transferenciasPendentes = await unlinkedTransfersSection(sources);
  const openFinance = await C.section(sources.consents, statuses => statuses.map(status => {
    const updated = Date.parse(status.sourceUpdatedAt || '');
    const stale = !Number.isFinite(updated) || now - updated > C.STALE_SYNC_MS;
    return { institution: status.institutionName, state: status.state, updatedAt: status.sourceUpdatedAt || null,
      expiresAt: status.expiresAt || null, authorizationExpiresAt: status.authorizationExpiresAt || null,
      produtosDesatualizados: status.staleProducts ?? [], stale };
  }).filter(item => item.state !== 'connected' || item.stale || item.produtosDesatualizados.length));
  const finance = Array.isArray(openFinance) ? openFinance : null;
  const debitosSemCaptura = await uncapturedDebitsSection(sources, today);
  const indisponiveis = [semCategoria === null && 'semCategoria', ...degraded, transferenciasNaoVinculadas === null && 'transferenciasNaoVinculadas', transferenciasPendentes === null && 'transferenciasPendentes', finance === null && 'openFinance', debitosSemCaptura === null && 'debitosSemCaptura'].filter(Boolean);
  return { semCategoria, transferenciasNaoVinculadas, transferenciasPendentes, openFinance: finance, debitosSemCaptura, indisponiveis, ...(nextCursor ? { nextCursor } : {}) };
}

module.exports = { definicoes, executores: { pendencias: pending }, argsDeTeste: { pendencias: {} } };
