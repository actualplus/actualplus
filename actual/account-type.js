'use strict';
// @ts-check
// Tipo e classe de conta: a regra que a tela Contas usa (`_getAccountType` em pagedata.js,
// agora só um apelido para cá) e o conector MCP precisam da mesma. O papel configurado por ID
// manda; o rótulo é o fallback de quem não tem papel. Nada aqui lê o orçamento.

const config = require('../config/config.js');

/** @typedef {'checking'|'creditCard'|'loan'|'investment'|'savings'|'asset'} AccountType */
/** @typedef {'asset'|'liability'} AccountClass */

/** @type {AccountType[]} */
const ACCOUNT_TYPES = ['checking', 'creditCard', 'loan', 'investment', 'savings', 'asset'];

/**
 * Tipo da conta pelo papel configurado (ID primeiro, rótulo depois) e, sem papel,
 * pela convenção dos nomes configurados. O comportamento é o de sempre: papel de
 * patrimônio/FGTS/previdência é `asset`; cartão, empréstimo, investimento e reserva
 * só usam o papel quando a conta tem ID (o rótulo antigo continua valendo como antes).
 * @param {string} name @param {string|null} [id]
 * @param {any} [actualBudget] configuração; por padrão a carregada no processo
 * @returns {AccountType}
 */
function accountType(name, id = null, actualBudget = config.actualBudget) {
  const ab = actualBudget || {};
  const n = String(name || '').toLowerCase();
  const contas = ab.contas || [];
  const configured = (id ? contas.find((/** @type {any} */ c) => c.id === id) : null)
    ?? contas.find((/** @type {any} */ c) => String(c.rotulo || '').toLowerCase() === n);
  const role = configured?.papel;
  if (role === 'patrimonio' || role === 'fgts' || role === 'previdencia') return 'asset';
  /** @type {Record<string, AccountType>} */
  const byRole = { cartao: 'creditCard', emprestimo: 'loan', investimento: 'investment', reserva: 'savings' };
  const mapped = role ? byRole[role] : undefined;
  if (id && mapped) return mapped;
  if ((ab.creditCardAccounts || []).some((/** @type {string} */ c) => c.toLowerCase() === n)) return 'creditCard';
  if ((ab.loanAccounts || []).some((/** @type {string} */ l) => l.toLowerCase() === n)) return 'loan';
  if ((ab.investmentAccountName || '').toLowerCase() === n) return 'investment';
  if ((ab.savingsAccountName || '').toLowerCase() === n) return 'savings';
  return 'checking';
}

/**
 * Classe contábil: passivo pelo tipo (cartão e empréstimo) e, em conta corrente,
 * pelo saldo negativo. O resto é ativo — inclusive investimento, reserva e bens.
 * @param {AccountType} type @param {number|null|undefined} [balance] centavos
 * @returns {AccountClass}
 */
function accountClass(type, balance = null) {
  if (type === 'creditCard' || type === 'loan') return 'liability';
  if (type === 'checking' && typeof balance === 'number' && Number.isFinite(balance) && balance < 0) return 'liability';
  return 'asset';
}

module.exports = { ACCOUNT_TYPES, accountType, accountClass };
