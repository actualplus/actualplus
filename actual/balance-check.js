'use strict';
// @ts-check
/**
 * balance-check.js — o razão do Actual bate com o saldo que o banco reporta?
 *
 * Um fixture sintético mostrou que o `matchTransactions` do
 * `@actual-app/api` pode fundir um lançamento novo dentro de um **filho de
 * split** de mesmo valor, pelo fallback difuso
 * (`date ± 7 dias AND amount = ? AND account = ?`). Duas transações podem virar
 * uma linha só. A fusão é muda — o merge preserva o payee existente e
 * só reescreve a data com `sync-update-dates` ligado, que aqui é `false` —, e o
 * único vestígio foi um `financial_id` estrangeiro aparecendo numa linha criada
 * anteriormente.
 *
 * Não há como desligar o fuzzy match pelo Actual, e corrigir o SDK é upstream —
 * o `npm ci` do próximo deploy reverteria, pelo mesmo motivo que faz o
 * auto-reparo do SDK ser temporário por construção. **A defesa que nos cabe é
 * detectar, não impedir.**
 *
 * Daí a escolha de comparar SALDO, e não o sintoma. Dava para escrever um
 * detector do padrão exato (`financial_id` chegando depois em linha com
 * `is_child = 1`). Mas o padrão exato é uma das formas do bug, e o
 * `fuzzyDataset` aceita muitas outras — linha manual comum, linha já importada,
 * transferência. **O saldo é o invariante**: qualquer dinheiro que suma ou
 * duplique aparece nele, seja qual for o mecanismo.
 *
 * Recorte, e o motivo de cada corte:
 *
 * - **`BANK` e `CREDIT`, cada um com a sua soma.** O `balance` de cartão na
 *   Pluggy é o saldo DEVEDOR inteiro, com o sinal invertido: inclui as parcelas
 *   futuras, que o razão data no vencimento. Por isso o cartão compara o razão
 *   INTEIRO, sem o corte de hoje, contra `−balance`. O devedor não tem teto —
 *   `total − disponível` pararia no limite. Cartão ficou fora por um tempo porque
 *   uma medição antiga mostrava a Pluggy abaixo do razão; aquilo era o artefato de
 *   abertura de fatura, contado duas vezes.
 * - **Só `account_sync_source = 'pluggyai'`.** SimpleFIN não passa pela API da
 *   Pluggy (e o `account_id` dessas contas nem é UUID — vem prefixado com
 *   `ACT-`); conta sem sync não tem contraparte nenhuma.
 * - **Conta corrente soma com `date <= hoje`.** Lançamento futuro é legítimo e
 *   não está no saldo do banco.
 * - **`isParent = 0`.** Senão o pai do split conta em dobro com os filhos — e
 *   split é justamente onde este bug nasceu.
 *
 * - **Conta com `extratoDiaUtil` fica adiada na janela de atraso.** Há banco
 *   que move o saldo no fim de semana e só publica a transação no dia útil; a
 *   diferença é esperada até lá (`dates.isOpenFinanceLagDay`). Ela continua
 *   medida e logada, mas fora de `drifts`, do `ok` e do fingerprint.
 *
 * A guarda não conserta nada. Como `accounts-check.js`, ela só torna o silêncio
 * audível.
 */
const { withDb } = require('./db.js');
const { mergeLinks } = require('./pluggy-links.js');
const dates = require('../lib/dates.js');
const { formatAmount } = require('../lib/utils.js');

/**
 * @typedef {object} PluggyLinkedAccount
 * @property {string} id        id da conta no Actual
 * @property {string} name      nome VIVO no orçamento
 * @property {string} pluggyId  `accounts.account_id` = UUID da conta na Pluggy
 */

/**
 * @typedef {object} BalanceDrift
 * @property {string} id        id da conta no Actual
 * @property {string} name
 * @property {string} pluggyId
 * @property {'BANK'|'CREDIT'} kind
 * @property {number} ledger    soma do razão, em centavos (sinal preservado)
 * @property {number} bank      saldo do banco no sinal do razão, em centavos
 * @property {number} diff      `ledger - bank`; positivo = falta despesa no razão
 * @property {string|null} [currency]
 * @property {string|null} [externalAsOf]
 */

/**
 * Fotografia de uma conta comparada, inclusive quando os dois lados batem.
 * `drifts` continua sendo só o que alerta; `rows` é o último retrato comparável
 * para a conciliação entre fontes.
 * @typedef {object} BalanceSnapshotRow
 * @property {string} id
 * @property {string} name
 * @property {string} pluggyId
 * @property {'BANK'|'CREDIT'} kind
 * @property {number} ledger
 * @property {number} bank
 * @property {number} diff
 * @property {string|null} currency
 * @property {string|null} externalAsOf
 * @property {boolean} deferred
 */

/**
 * @typedef {object} BalanceDriftCheck
 * @property {boolean} ok          nenhuma divergência
 * @property {boolean} available   a checagem conseguiu ler o orçamento
 * @property {number} compared     quantas contas foram efetivamente comparadas
 * @property {BalanceDrift[]} drifts
 * @property {BalanceDrift[]} deferred  diferença de conta adiada: logada, nunca alertada
 * @property {{id: string, name: string, pluggyId: string}[]} unmatched
 * @property {BalanceSnapshotRow[]} rows  fotografia de todas as contas comparadas
 * @property {string|null} fingerprint  identidade do conjunto de divergências
 */

/** Contas abertas do orçamento: base do perímetro das que têm contraparte na Pluggy. */
const OPEN_ACCOUNTS_SQL = `
  SELECT id, name, account_sync_source AS syncSource, account_id AS pluggyAccountId
  FROM accounts
  WHERE tombstone = 0 AND closed = 0
`;

/** Vínculos gravados no Actual+ (`pluggy.vinculos`). @returns {Record<string, string>} */
function _configuredVinculos() {
  return require('../config/config.js').pluggy?.vinculos ?? {};
}

/**
 * Perímetro único das contas que têm contraparte na Pluggy: o vínculo do Actual+
 * primeiro, o do Actual como reserva.
 * @param {import('better-sqlite3').Database} db
 * @param {Record<string, string>} vinculos
 * @returns {PluggyLinkedAccount[]}
 */
function _listPluggyAccounts(db, vinculos) {
  const links = mergeLinks(db.prepare(OPEN_ACCOUNTS_SQL).all(), vinculos);
  return links.map(({ id, name, pluggyId }) => ({ id, name, pluggyId }));
}

/**
 * Contas do orçamento sincronizadas pela Pluggy, com o id da contraparte.
 *
 * Existe separado de `checkBalanceDrift` porque a ordem obriga: é preciso saber
 * QUAIS contas perguntar antes de bater na API. Duas leituras curtas por tick, e
 * nenhum cache — cache de identidade de conta é exatamente o que voltaria a
 * errar depois de uma renomeação, a lição de `actual/accounts.js`.
 *
 * @param {import('better-sqlite3').Database} [db] handle já aberto
 * @param {Record<string, string>} [vinculos] `pluggy.vinculos`; padrão: a configuração
 * @returns {PluggyLinkedAccount[]}
 */
function listPluggyAccounts(db, vinculos = _configuredVinculos()) {
  return db ? _listPluggyAccounts(db, vinculos) : withDb(handle => _listPluggyAccounts(handle, vinculos));
}

/**
 * Contas cujo saldo não é comparável agora: marcadas com `extratoDiaUtil` e
 * dentro da janela de atraso do Open Finance. Por ID, nunca pelo nome do banco.
 * @param {Array<{id: string, extratoDiaUtil?: boolean}>|undefined} contas
 * @param {Date} [now]
 * @returns {Set<string>}
 */
function deferredBalanceAccounts(contas, now = new Date()) {
  if (!dates.isOpenFinanceLagDay(now)) return new Set();
  return new Set((contas || []).filter(c => c.extratoDiaUtil).map(c => c.id));
}

/**
 * Os dois números comparáveis de uma conta, já no sinal do razão. Conta corrente:
 * razão até hoje × `balance`. Cartão: razão inteiro × `−balance` (ver o
 * cabeçalho). Outro tipo não tem contraparte comparável e devolve `null`.
 *
 * A API devolve reais em float; o razão guarda centavos inteiros. Arredondar
 * aqui, uma vez, evita que `-15284.66 * 100` (que dá -1528465.9999…) vire
 * divergência de um centavo.
 *
 * @param {{ledgerToday: number, ledgerAll: number}} linha
 * @param {PluggyAccountSnapshot} banco
 * @returns {{kind: 'BANK'|'CREDIT', ledger: number, bank: number,
 *   currency: string|null, externalAsOf: string|null}|null}
 */
function _comparableFigures(linha, banco) {
  const centavos = Math.round(banco.balance * 100);
  const currency = typeof banco.currencyCode === 'string' && banco.currencyCode
    ? banco.currencyCode : null;
  const externalAsOf = typeof banco.updatedAt === 'string' && banco.updatedAt
    ? banco.updatedAt : null;
  if (banco.type === 'BANK') {
    return { kind: 'BANK', ledger: linha.ledgerToday, bank: centavos, currency, externalAsOf };
  }
  if (banco.type === 'CREDIT') {
    return { kind: 'CREDIT', ledger: linha.ledgerAll, bank: -centavos, currency, externalAsOf };
  }
  return null;
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {Map<string, PluggyAccountSnapshot>} bankBalances
 * @param {number} todayInt YYYYMMDD
 * @param {Set<string>} deferredIds
 * @param {Record<string, string>} vinculos
 * @returns {BalanceDriftCheck}
 */
function _check(db, bankBalances, todayInt, deferredIds, vinculos) {
  const pluggyIdPorConta = new Map(_listPluggyAccounts(db, vinculos).map(l => [l.id, l.pluggyId]));
  const somas = db.prepare(`
    SELECT a.id, a.name,
           COALESCE(SUM(CASE WHEN t.date <= ? THEN t.amount END), 0) AS ledgerToday,
           COALESCE(SUM(t.amount), 0) AS ledgerAll
    FROM accounts a
    LEFT JOIN transactions t ON t.acct = a.id
      AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
    WHERE a.tombstone = 0 AND a.closed = 0
    GROUP BY a.id
    ORDER BY a.name
  `).all(todayInt);
  const linhas = somas.filter(l => pluggyIdPorConta.has(l.id))
    .map(l => ({ ...l, pluggyId: pluggyIdPorConta.get(l.id) }));

  /** @type {BalanceDrift[]} */
  const drifts = [];
  /** @type {BalanceDrift[]} */
  const deferred = [];
  /** @type {{id: string, name: string, pluggyId: string}[]} */
  const unmatched = [];
  /** @type {BalanceSnapshotRow[]} */
  const rows = [];
  let compared = 0;

  for (const linha of linhas) {
    const banco = bankBalances.get(linha.pluggyId);
    if (!banco) {
      unmatched.push({ id: linha.id, name: linha.name, pluggyId: linha.pluggyId });
      continue;
    }
    const figures = _comparableFigures(linha, banco);
    if (!figures) continue;
    const diff = figures.ledger - figures.bank;
    const deferredRow = deferredIds.has(linha.id);
    rows.push({ id: linha.id, name: linha.name, pluggyId: linha.pluggyId, ...figures, diff,
      deferred: deferredRow });
    const drift = { id: linha.id, name: linha.name, pluggyId: linha.pluggyId,
      kind: figures.kind, ledger: figures.ledger, bank: figures.bank, diff };
    if (deferredRow) {
      if (diff !== 0) deferred.push(drift);
      continue;
    }
    compared++;
    if (diff !== 0) drifts.push(drift);
  }

  const ok = drifts.length === 0;
  return {
    ok,
    available: true,
    compared,
    drifts,
    deferred,
    unmatched,
    rows,
    // Conta + centavos da diferença, ancorado no ID (nunca no nome, que muda
    // sem avisar). Ordenado para que a ordem em que o SQLite devolveu as linhas
    // não produza dois fingerprints para a mesma divergência.
    fingerprint: ok ? null
      : drifts.map(d => `${d.id}:${d.diff}`).sort().join('|'),
  };
}

/**
 * Compara a soma do razão com o saldo que o banco reporta, conta a conta.
 *
 * Os saldos do banco entram **injetados** — é o que deixa o teste exercitar
 * divergências sem rede, pelo mesmo motivo do `ab` injetável de
 * `checkAccountConfig`.
 *
 * Falha ao abrir o banco devolve `available:false` em vez de estourar: derrubar
 * o tick por causa de uma verificação de higiene trocaria um número errado por
 * nenhum número.
 *
 * @param {Map<string, PluggyAccountSnapshot>} bankBalances chaveado pelo id da Pluggy
 * @param {object} [opts]
 * @param {Set<string>} [opts.deferred] ids do Actual adiados (`deferredBalanceAccounts`)
 * @param {import('better-sqlite3').Database} [opts.db] handle já aberto
 * @param {number} [opts.todayInt] YYYYMMDD — injetável para teste
 * @param {Record<string, string>} [opts.vinculos] `pluggy.vinculos`; padrão: a configuração
 * @returns {BalanceDriftCheck}
 */
function checkBalanceDrift(bankBalances, opts = {}) {
  const { deferred = new Set(), db, todayInt = dates.abDateInt(), vinculos = _configuredVinculos() } = opts;
  /** @type {BalanceDriftCheck} */
  const indisponivel = {
    ok: true, available: false, compared: 0, drifts: [], deferred: [], unmatched: [],
    rows: [], fingerprint: null,
  };
  try {
    return db
      ? _check(db, bankBalances, todayInt, deferred, vinculos)
      : withDb(handle => _check(handle, bankBalances, todayInt, deferred, vinculos));
  } catch {
    return indisponivel;
  }
}

/**
 * Linhas de log/alerta legíveis. Vive aqui e não no pipeline porque o texto
 * nomeia o modo de falha — é conhecimento de domínio, não orquestração.
 *
 * O sinal do `diff` é lido em voz alta: `ledger > bank` significa que o razão
 * está mais rico que o banco, ou seja, **falta despesa** no Actual — que foi
 * exatamente o caso do PIX absorvido.
 *
 * @param {BalanceDriftCheck} check
 * @returns {string[]}
 */
function describeBalanceDrift(check) {
  return check.drifts.map(_driftLine);
}

/**
 * As mesmas linhas para as contas adiadas — só para o log.
 * @param {BalanceDriftCheck} check
 * @returns {string[]}
 */
function describeDeferredDrift(check) {
  return check.deferred.map(_driftLine);
}

/** @param {BalanceDrift} d @returns {string} */
function _driftLine(d) {
  const valor = formatAmount(Math.abs(d.diff));
  if (d.kind === 'CREDIT') {
    const sentido = d.diff > 0
      ? `falta despesa ou há crédito a mais de ${valor} no Actual`
      : `há ${valor} de despesa a mais no Actual`;
    return `${d.name}: razão ${formatAmount(d.ledger)} × devedor do cartão`
      + ` ${formatAmount(-d.bank)} — ${sentido}`;
  }
  const sentido = d.diff > 0
    ? `falta ${valor} de despesa no Actual`
    : `há ${valor} de despesa a mais no Actual`;
  return `${d.name}: razão ${formatAmount(d.ledger)} × banco ${formatAmount(d.bank)}`
    + ` — ${sentido}`;
}

module.exports = {
  listPluggyAccounts, deferredBalanceAccounts, checkBalanceDrift, describeBalanceDrift,
  describeDeferredDrift,
};
