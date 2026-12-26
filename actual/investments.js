'use strict';
// @ts-check
// investments.js — domínio puro (parte 1). Posição vem da entidade
// Investments da Pluggy. Filtra TOTAL_WITHDRAWAL (posição totalmente
// resgatada, sobrevive como histórico na resposta) e saldo zero/ausente —
// os dois filtros são independentes: a evidência do roadmap já viu posição
// vendida ainda listada com netValue remanescente. Nunca lê as pastas
// arquivadas de openfinance/ — só o estado ATUAL que este módulo recebe já
// buscado por pluggy/investments.js.
//
// Nomes de campo verificados contra o formato de GET /investments?itemId=:
// `balance`
// (nunca `netValue` — o fallback nunca dispara, mas é inofensivo manter),
// `amountWithdrawal`, `dueDate`, `rate`, `quantity` batem com o nome
// documentado. UMA divergência real: a data de carência vem em
// `gracePeriodDate`, não em `gracePeriodEnd`/`gracePeriod` (nenhum dos dois
// existe na resposta real) — sem a correção, toda posição com carência ativa
// caía silenciosamente em "disponível hoje" (unlockDate sempre null), o
// oposto do que a linha 92 existe para prevenir. `envelope.totalPages` ficou
// em 1 até 43 posições no mesmo item — sem evidência de paginação necessária
// (mesma decisão de pluggy/investments.js, agora confirmada, não só
// assumida).

const { withDb, _brlAccountSql } = require('./db.js');
const { _connectorMatches } = require('../pluggy/connections.js');
const dates = require('../lib/dates.js');
const { toCents } = require('../lib/utils.js');

/** @param {unknown} value @returns {number|null} */
function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** @param {unknown} value @returns {string|null} */
function isoDateOrNull(value) {
  return typeof value === 'string' && value ? value : null;
}

/**
 * @param {{raw: any, itemId: string}} input
 * @returns {InvestmentPosition}
 */
function normalizeInvestment({ raw, itemId }) {
  return {
    id: String(raw?.id || raw?.providerId || ''),
    itemId,
    type: typeof raw?.type === 'string' ? raw.type : '',
    subtype: typeof raw?.subtype === 'string' ? raw.subtype : '',
    netValue: toCents(raw?.balance ?? raw?.netValue, { negative: true }),
    amountWithdrawal: toCents(raw?.amountWithdrawal, { negative: true }),
    dueDate: isoDateOrNull(raw?.dueDate),
    gracePeriodEnd: isoDateOrNull(raw?.gracePeriodDate),
    rate: num(raw?.rate),
    quantity: num(raw?.quantity ?? raw?.number),
    updatedAt: isoDateOrNull(raw?.date ?? raw?.updatedAt),
  };
}

/**
 * Agrega posições ativas de uma ou mais contas: filtra TOTAL_WITHDRAWAL e
 * saldo zero/ausente, deduplica por id (reconexão do item não pode somar a
 * mesma posição duas vezes), soma netValue, e classifica liquidez a partir de
 * amountWithdrawal + gracePeriodEnd — nunca presume líquido nem bloqueado
 * quando o dado não vem.
 * @param {InvestmentPosition[]} positions
 * @param {string} [todayIso] YYYY-MM-DD local (mesmo dia do razão) — injetável para teste
 * @returns {InvestmentSummary}
 */
function buildInvestmentSummary(positions, todayIso = dates.isoDate()) {
  const seen = new Set();
  const active = [];
  for (const p of positions) {
    if (!p.id || seen.has(p.id)) continue;
    if (p.type === 'TOTAL_WITHDRAWAL') continue;
    if (p.netValue === null || p.netValue <= 0) continue;
    seen.add(p.id);
    active.push(p);
  }

  let subtotal = 0;
  let availableTodayCents = 0;
  let lockedCents = 0;
  let unknownLiquidityCents = 0;
  /** @type {string|null} */
  let lockedUntil = null;

  for (const p of active) {
    subtotal += /** @type {number} */ (p.netValue);
    if (p.amountWithdrawal === null) {
      unknownLiquidityCents += p.netValue;
      continue;
    }
    const unlockDate = p.gracePeriodEnd;
    if (!unlockDate || unlockDate <= todayIso) {
      availableTodayCents += p.amountWithdrawal;
    } else {
      lockedCents += p.amountWithdrawal;
      if (lockedUntil === null || unlockDate < lockedUntil) lockedUntil = unlockDate;
    }
  }

  return { subtotal, positionCount: active.length, availableTodayCents, lockedCents, lockedUntil, unknownLiquidityCents };
}

/** Diferença até este valor conta como conciliada; a tela publica o número no tooltip. */
const RECONCILE_TOLERANCE_CENTS = 500;

/**
 * Dia (Brasília) da coleta mais antiga entre os itens somados: é a idade real do subtotal. A
 * data da posição (`updatedAt`) é a referência do banco e pode ser o próximo dia útil.
 * @param {Array<{lastSuccessAt: string|null}>} entries
 * @returns {string}
 */
function _collectedDay(entries) {
  const oldest = Math.min(...entries.map(e => Date.parse(/** @type {string} */ (e.lastSuccessAt))));
  return dates.isoDateBRT(new Date(oldest));
}

/**
 * Compara o subtotal agregado com o saldo do razão. Só é chamada quando os
 * dois valores já são conhecidos — estados sem dado (`no-link`,
 * `awaiting-sync`, `ledger-unavailable`) são decididos por
 * `buildInvestmentsView` antes de chegar aqui.
 * @param {{subtotalCents: number, ledgerCents: number, toleranceCents?: number}} input
 * @returns {{status: 'reconciled'|'divergent', diffCents: number}}
 */
function reconcileInvestmentAccount({ subtotalCents, ledgerCents, toleranceCents = RECONCILE_TOLERANCE_CENTS }) {
  const diffCents = subtotalCents - ledgerCents;
  return { status: Math.abs(diffCents) <= toleranceCents ? 'reconciled' : 'divergent', diffCents };
}

/**
 * Soma do razão de UMA conta até `todayInt` inclusive — mesmo padrão de SQL
 * de `balance-check.js`, mas por ID de conta em vez de por
 * `account_sync_source` (conta de investimento raramente é bank-synced) e sem
 * filtro de `offbudget` (reserva/investimento costumam ser off-budget).
 * `null` para `db` ausente (banco ilegível — ver `buildInvestmentsViewLive`),
 * conta ausente, fechada, ou USD (moedas diferentes não são somadas — regra
 * transversal do roadmap). Conta que existe mas não tem transação até hoje é
 * `0`, não `null`: zero é dado, ausência não.
 * @param {import('better-sqlite3').Database|null} db
 * @param {string} accountId
 * @param {number} todayInt YYYYMMDD
 * @returns {number|null}
 */
function fetchAccountLedgerBalance(db, accountId, todayInt) {
  if (!db) return null;
  const row = db.prepare(`
    SELECT a.id, a.name, COALESCE(SUM(t.amount), 0) AS ledger
    FROM accounts a
    LEFT JOIN transactions t ON t.acct = a.id
      AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND t.date <= ?
    WHERE a.id = ? AND a.tombstone = 0 AND a.closed = 0 AND ${_brlAccountSql('a')}
    GROUP BY a.id
  `).get(todayInt, accountId);
  return row ? row.ledger : null;
}

/**
 * Sugere uma conta candidata para vincular um item Pluggy, por nome fuzzy da
 * instituição contra o rótulo — reaproveita o mesmo comparador de
 * do cadastro/dívidas (P2a). Zero ou 2+ candidatas devolve null —
 * melhor não sugerir do que sugerir errado.
 * @param {string|null|undefined} institutionName
 * @param {Array<{id: string, rotulo: string}>} candidateContas
 * @returns {{id: string, rotulo: string}|null}
 */
function suggestInvestmentItemLink(institutionName, candidateContas) {
  if (!institutionName) return null;
  const matches = candidateContas.filter(c => _connectorMatches(institutionName, new Set([c.rotulo])));
  return matches.length === 1 ? matches[0] : null;
}

/**
 * `ctx` agrupa o que é comum a todas as contas da mesma view — sem ele a
 * assinatura passaria de sete posicionais.
 * @param {{id:string, rotulo:string, papel:string, investimentoItemIds?:string[]}} conta
 * @param {{
 *   investmentsDoc: InvestmentsDocument,
 *   db: import('better-sqlite3').Database|null,
 *   todayInt: number,
 *   unlinkedCatalogItems: Array<{id:string, institutionName:string|null}>,
 *   suggestedAccountByItem: Map<string, string|null>,
 *   institutionByItem: Map<string, string>,
 * }} ctx
 * @returns {AccountInvestmentView}
 */
function _buildAccountView(conta, ctx) {
  const { investmentsDoc, db, todayInt, unlinkedCatalogItems, suggestedAccountByItem, institutionByItem } = ctx;
  const linkedItemIds = conta.investimentoItemIds || [];
  const candidateItems = unlinkedCatalogItems.map(item => ({
    id: item.id,
    institutionName: item.institutionName || '',
    suggested: suggestedAccountByItem.get(item.id) === conta.id,
  }));
  // Proveniência do vínculo, resolvida contra o catálogo COMPLETO: a lista de
  // não-vinculados filtrou fora exatamente estes itens. Item que sumiu do
  // catálogo (conexão aposentada) sobrevive sem nome — apagá-lo aqui esconderia
  // um vínculo que continua valendo em contas[] e que só o usuário pode desfazer.
  const linkedItems = linkedItemIds.map(id => ({ id, institutionName: institutionByItem.get(id) || '' }));
  const entries = linkedItemIds.map(id => investmentsDoc.items?.[id]);
  const collected = entries.filter(e => e && e.lastSuccessAt !== null);
  // Completude da coleta não depende do razão: vale em qualquer estado de conciliação.
  const collectionComplete = linkedItemIds.length > 0 && collected.length === linkedItemIds.length;
  const base = { accountId: conta.id, rotulo: conta.rotulo, papel: conta.papel, linkedItemIds, linkedItems, candidateItems, collectionComplete };

  if (!linkedItemIds.length) {
    return { ...base, state: 'no-link', summary: null, ledgerCents: null, diffCents: null, driftFingerprint: null };
  }

  if (!collected.length) {
    return { ...base, state: 'awaiting-sync', summary: null, ledgerCents: null, diffCents: null, driftFingerprint: null };
  }

  const todayIso = dates.isoDate(dates.parseAbDate(todayInt));
  const summary = {
    ...buildInvestmentSummary(collected.flatMap(e => e.positions || []), todayIso),
    updatedAt: _collectedDay(collected),
  };
  const ledgerCents = fetchAccountLedgerBalance(db, conta.id, todayInt);
  if (ledgerCents === null) {
    return { ...base, state: 'ledger-unavailable', summary, ledgerCents: null, diffCents: null, driftFingerprint: null };
  }

  const { status, diffCents } = reconcileInvestmentAccount({ subtotalCents: summary.subtotal, ledgerCents });
  if (!collectionComplete) {
    // Subtotal de coleta parcial não é comparável ao razão: coincidir não prova nada.
    return { ...base, state: 'partial-sync', summary, ledgerCents, diffCents, driftFingerprint: null };
  }
  return {
    ...base, state: status, summary, ledgerCents, diffCents,
    driftFingerprint: status === 'divergent' ? `${conta.id}:${diffCents}` : null,
  };
}

/**
 * View por conta para a página Contas. Só considera `papel: investimento`
 * ou `papel: reserva`; qualquer outro papel nunca entra. `catalogItems` é o
 * catálogo de itens Pluggy com investimento (default `[]` — quem chama sem
 * catálogo só perde a lista de candidatos para vínculo, a reconciliação
 * continua funcionando).
 * @param {Array<{id:string, rotulo:string, papel:string, investimentoItemIds?:string[]}>} contas
 * @param {InvestmentsDocument} investmentsDoc
 * @param {import('better-sqlite3').Database|null} db
 * @param {number} todayInt
 * @param {Array<{id:string, institutionName:string|null}>} [catalogItems]
 * @returns {AccountInvestmentView[]}
 */
function buildInvestmentsView(contas, investmentsDoc, db, todayInt, catalogItems = []) {
  const elegiveis = (contas || []).filter(c => c.papel === 'investimento' || c.papel === 'reserva');
  const linkedElsewhere = new Set(elegiveis.flatMap(c => c.investimentoItemIds || []));
  const unlinked = catalogItems.filter(item => !linkedElsewhere.has(item.id));

  // A sugestão de cada item é resolvida UMA vez, contra TODAS as contas
  // elegíveis. Resolver por conta, com uma lista de um candidato só, tornaria
  // a guarda de ambiguidade de `suggestInvestmentItemLink` inalcançável daqui:
  // um item cujo nome de instituição case com duas contas ("Investimentos
  // Toro" e "Reserva Toro") seria sugerido nas DUAS, que é exatamente a
  // sugestão dupla que a guarda existe para impedir.
  const contasCandidatas = elegiveis.map(c => ({ id: c.id, rotulo: c.rotulo }));
  const suggestedAccountByItem = new Map(unlinked.map(item =>
    [item.id, suggestInvestmentItemLink(item.institutionName, contasCandidatas)?.id ?? null]));
  const institutionByItem = new Map(catalogItems.map(item => [item.id, item.institutionName || '']));

  const ctx = { investmentsDoc, db, todayInt, unlinkedCatalogItems: unlinked, suggestedAccountByItem, institutionByItem };
  return elegiveis.map(conta => _buildAccountView(conta, ctx));
}

/**
 * Abre o banco e chama `buildInvestmentsView` — é esta função, não a pura,
 * que `orchestration/pipeline.js` e `daemon/pagedata.js` chamam (regra de
 * modularização: acesso a SQLite mora em `actual/*`, não no orquestrador nem
 * no payload da página). Banco ilegível (`npm ci` pendente, ABI quebrada,
 * arquivo removido) degrada para `db: null` em vez de derrubar o tick ou a
 * página — `fetchAccountLedgerBalance`/`_buildAccountView` já sabem tratar
 * `db` ausente como `ledger-unavailable`.
 * `withDbFn` é injetável só para teste (mesmo padrão de `todayInt` em
 * `checkBalanceDrift`); produção sempre usa o `withDb` real de `./db.js`.
 * @param {Array<{id:string, rotulo:string, papel:string, investimentoItemIds?:string[]}>} contas
 * @param {InvestmentsDocument} investmentsDoc
 * @param {number} todayInt
 * @param {Array<{id:string, institutionName:string|null}>} [catalogItems]
 * @param {(fn: (db: import('better-sqlite3').Database) => any) => any} [withDbFn]
 * @returns {AccountInvestmentView[]}
 */
function buildInvestmentsViewLive(contas, investmentsDoc, todayInt, catalogItems = [], withDbFn = withDb) {
  try {
    return withDbFn(db => buildInvestmentsView(contas, investmentsDoc, db, todayInt, catalogItems));
  } catch {
    return buildInvestmentsView(contas, investmentsDoc, null, todayInt, catalogItems);
  }
}

/** Projeção pública (allowlist) para HTTP — mesmo papel de `publicLoan`/
 * `publicBill`. Nunca inclui posição individual (nome de produto, subtipo,
 * valor por posição). `linkedItems` publica o ID do ITEM Pluggy porque é ele
 * que o botão de desvincular devolve a `POST /api/investment-link` — o mesmo
 * ID que `candidateItems` já publicava para o botão de vincular, e o mesmo que
 * a rota aceita do cliente. Não é UUID de conta Pluggy nem PII. Substituiu o
 * `linkedItemCount` anterior: contagem e lista são o mesmo fato, e manter as
 * duas deixa dois números livres para divergir.
 * @param {AccountInvestmentView} view @returns {object} */
function publicInvestmentAccountView(view) {
  return {
    accountId: view.accountId, rotulo: view.rotulo, papel: view.papel,
    linkedItems: view.linkedItems,
    state: view.state,
    collectionComplete: view.collectionComplete,
    subtotalCents: view.summary ? view.summary.subtotal : null,
    positionCount: view.summary ? view.summary.positionCount : null,
    availableTodayCents: view.summary ? view.summary.availableTodayCents : null,
    lockedCents: view.summary ? view.summary.lockedCents : null,
    lockedUntil: view.summary ? view.summary.lockedUntil : null,
    unknownLiquidityCents: view.summary ? view.summary.unknownLiquidityCents : null,
    updatedAt: view.summary ? view.summary.updatedAt : null,
    ledgerCents: view.ledgerCents,
    diffCents: view.diffCents,
    toleranceCents: RECONCILE_TOLERANCE_CENTS,
    candidateItems: view.candidateItems,
  };
}

module.exports = {
  normalizeInvestment, buildInvestmentSummary, reconcileInvestmentAccount,
  fetchAccountLedgerBalance, suggestInvestmentItemLink, buildInvestmentsView,
  buildInvestmentsViewLive, publicInvestmentAccountView,
};
