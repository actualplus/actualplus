'use strict';
// @ts-check

const { withDb, _brlAccountSql } = require('./db.js');
const { resolveAccounts, overdraftLimitsByName } = require('./accounts.js');
const { financialProfileStore } = require('./financial-profile-store.js');
const { resolveFinancialProfiles } = require('./financial-profile.js');
const config = require('../config/config.js');

// PENDÊNCIA HERDADA DO P0 (não uma correção pendente): os campos de limite
// abaixo (limiteTotal/limiteUsado/limiteLivre/liquidezDisponivel) resolvem o
// perfil financeiro ATUAL mesmo quando `asOfExclusive` é uma data histórica.
// Verificado em 2026-08-25 (P1): o único consumidor de posição histórica hoje,
// `_fetchCashOpeningBalance` (actual/historico.js), só lê `.saldoTotal`, que
// não depende de limite algum; o único leitor dos campos de limite,
// `_liveLiquidity` (daemon/pagedata.js), sempre corta em amanhã — limite de
// hoje para posição de hoje. Não há hoje uma superfície viva onde "limite de
// hoje aplicado a data velha" produza um número errado visível ao usuário. Se um
// consumidor histórico dos campos de limite for adicionado no futuro, ele
// precisa passar `financialProfiles: new Map()` explicitamente (ou um mapa
// resolvido para a data de corte, se essa capacidade for construída) — nunca
// confiar no default de `fetchFinancialPosition`, que resolve sempre o atual.
/**
 * Posição financeira em uma data de corte exclusiva, em centavos.
 *
 * @param {object} db
 * @param {number} asOfExclusive YYYYMMDD exclusivo
 * @param {Map<string, ResolvedFinancialProfile>} [financialProfiles] perfis
 *   Open Finance resolvidos por ID de conta — têm precedência sobre o limite
 *   legado por nome (`resolveAccounts().overdraftLimits`). Cartão nunca
 *   contribui para liquidez, resolvido ou legado: só `tipo === 'caixa'` entra
 *   no cheque especial.
 * @returns {{asOfExclusive:number, saldoTotal:number, caixa:number,
 *   limiteTotal:number, limiteUsado:number, limiteLivre:number,
 *   liquidezDisponivel:number,
 *   contas:Array<{id:string, name:string, balance:number, tipo:string, limite:number|null}>}}
 */
function _fetchFinancialPosition(db, asOfExclusive, financialProfiles = new Map()) {
  if (!Number.isInteger(asOfExclusive)) {
    throw new TypeError('asOfExclusive must be YYYYMMDD');
  }
  const rows = db.prepare(`
    SELECT a.id, a.name, COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t ON t.acct = a.id
      AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND t.date < ?
    WHERE a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
      AND ${_brlAccountSql('a')}
    GROUP BY a.id
  `).all(asOfExclusive);

  // Nome VIVO do orçamento, resolvido pelo id configurado: renomear a conta no
  // app do Actual não pode fazer o cartão virar "caixa" em silêncio.
  const resolvido = resolveAccounts(db);
  const cartoes = new Set(resolvido.creditCardNames);
  const emprestimos = new Set(resolvido.loanNames);
  const limites = overdraftLimitsByName(resolvido, financialProfiles);
  let saldoTotal = 0;
  let caixa = 0;
  let limiteTotal = 0;
  let limiteUsado = 0;
  const contas = [];

  for (const row of rows) {
    const tipo = cartoes.has(row.name) ? 'cartao'
      : emprestimos.has(row.name) ? 'emprestimo'
        : 'caixa';
    saldoTotal += row.balance;
    if (tipo === 'caixa') caixa += row.balance;

    // Caixa sem cheque especial configurado tem limite zero CONHECIDO;
    // `chequeEspecial: 0` é cheque especial sem limite monitorado e fica null
    // (desconhecido). Os dois casos eram null e se confundiam com zero.
    const limite = tipo === 'caixa' ? (limites.has(row.name) ? limites.get(row.name) : 0) : null;
    if (limite != null) {
      limiteTotal += limite;
      limiteUsado += Math.min(limite, Math.max(0, -row.balance));
    }
    contas.push({ id: row.id, name: row.name, balance: row.balance, tipo, limite });
  }

  const limiteLivre = Math.max(0, limiteTotal - limiteUsado);
  const liquidezDisponivel = Math.max(0, caixa + limiteTotal);
  return {
    asOfExclusive,
    saldoTotal,
    caixa,
    limiteTotal,
    limiteUsado,
    limiteLivre,
    liquidezDisponivel,
    contas,
  };
}

/**
 * Posição financeira em uma data de corte exclusiva.
 * @param {number} asOfExclusive YYYYMMDD exclusivo
 * @param {object} [db] handle SQLite pré-aberto
 * @param {Map<string, ResolvedFinancialProfile>} [financialProfiles] perfis
 *   resolvidos; quando omitido, lê e resolve o cache atual — mantém os
 *   consumidores existentes funcionando sem perder o dado real de limite.
 * @returns {ReturnType<typeof _fetchFinancialPosition>}
 */
function fetchFinancialPosition(asOfExclusive, db, financialProfiles) {
  const profiles = financialProfiles ?? resolveCurrentFinancialProfiles();
  return db
    ? _fetchFinancialPosition(db, asOfExclusive, profiles)
    : withDb(_db => _fetchFinancialPosition(_db, asOfExclusive, profiles));
}

/** Perfis Open Finance do cache atual, resolvidos por id de conta.
 * @returns {Map<string, ResolvedFinancialProfile>} */
function resolveCurrentFinancialProfiles() {
  return resolveFinancialProfiles({
    document: financialProfileStore.read(),
    configuredAccounts: config.actualBudget.contas,
    ledgerBalances: {},
    now: new Date(),
  });
}

/**
 * Saldo atual de uma conta configurada por papel, inclusive off-budget.
 * A busca usa o ID estável da configuração; o nome vivo não participa do
 * casamento, então renomear a conta no Actual não quebra o resultado.
 *
 * @param {object} db
 * @param {'investimento'|'reserva'} papel
 * @param {number} asOfExclusive YYYYMMDD exclusivo
 * @returns {number|null}
 */
function _fetchAccountBalanceByRole(db, papel, asOfExclusive) {
  if (!Number.isInteger(asOfExclusive)) {
    throw new TypeError('asOfExclusive must be YYYYMMDD');
  }
  const conta = (config.actualBudget.contas || []).find(c => c.papel === papel);
  if (!conta || !conta.id) return null;

  const row = db.prepare(`
    SELECT COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t ON t.acct = a.id
      AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND t.date < ?
    WHERE a.id = ? AND a.tombstone = 0 AND a.closed = 0
      AND ${_brlAccountSql('a')}
    GROUP BY a.id
  `).get(asOfExclusive, conta.id);
  return row && Number.isFinite(row.balance) ? row.balance : null;
}

/**
 * @param {'investimento'|'reserva'} papel
 * @param {number} asOfExclusive YYYYMMDD exclusivo
 * @param {object} [db] handle SQLite pré-aberto
 * @returns {number|null}
 */
function fetchAccountBalanceByRole(papel, asOfExclusive, db) {
  return db
    ? _fetchAccountBalanceByRole(db, papel, asOfExclusive)
    : withDb(_db => _fetchAccountBalanceByRole(_db, papel, asOfExclusive));
}

module.exports = {
  _fetchFinancialPosition, fetchFinancialPosition, resolveCurrentFinancialProfiles,
  _fetchAccountBalanceByRole, fetchAccountBalanceByRole,
};
