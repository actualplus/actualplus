'use strict';
// @ts-check
//
// Segunda fonte da composição do consignado da folha, depois do extrato do contrato: os juros que a
// correção automática lançou na dívida, quando a conta separa juros e principal (`separarJuros`
// das condições; o padrão é o de `actual/condicoes-divida.js`). Só leitura.

const { splitEnabled, extractSplitOption } = require('./condicoes-divida.js');
const { IMPORTED_PREFIX } = require('./correcao-divida-lancamento.js');

/** @param {import('./condicoes-divida.js').ConditionsDocument} doc @param {any} contractsDoc
 * @param {string} accountId */
function _separates(doc, contractsDoc, accountId) {
  const contract = contractsDoc?.contas?.[accountId];
  if (contract) return extractSplitOption(doc, accountId, contract).enabled;
  const record = doc.contas[accountId];
  return record ? splitEnabled(record) : false;
}

/**
 * Juros lançados pela correção no período, por conta de dívida. Conta sem lançamento positivo ou
 * sem a separação fica de fora: para ela não há composição conhecida.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number}} window datas AAAAMMDD, `to` exclusivo
 * @param {{conditionsDoc: import('./condicoes-divida.js').ConditionsDocument|null, contractsDoc?: any}} docs
 * @returns {Map<string, number>} centavos
 */
function correctionChargesByAccount(db, { from, to }, { conditionsDoc, contractsDoc = null }) {
  if (!conditionsDoc) return new Map();
  const rows = /** @type {{acct: string, charges: number}[]} */ (db.prepare(`
    SELECT acct, -SUM(amount) AS charges FROM transactions
    WHERE tombstone = 0 AND financial_id LIKE ? AND date >= ? AND date < ?
    GROUP BY acct
  `).all(`${IMPORTED_PREFIX}:%`, from, to));
  return new Map(rows.filter(row => row.charges > 0 && _separates(conditionsDoc, contractsDoc, row.acct))
    .map(row => [row.acct, row.charges]));
}

module.exports = { correctionChargesByAccount };
