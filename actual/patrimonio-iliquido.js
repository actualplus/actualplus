'use strict';
// @ts-check
//
// Contas ilíquidas do patrimônio: `patrimonio`, `fgts` e `previdencia`. Todas já entram na soma do
// patrimônio (a soma é de todas as contas configuradas, dentro e fora do orçamento) e ficam fora da
// reserva (`papel: reserva`) e do caixa do "posso gastar" (só contas dentro do orçamento); este módulo
// só descreve cada uma para o tooltip: papel, saldo, último lançamento e a defasagem do saldo.
//
// O "SALDO FGTS" do holerite é o total de depósitos desde a admissão e não desconta saques; o capital
// segurado também não é patrimônio. Os dois viajam como referência (`payrollReference`), nunca somados.

const { statementFreshness } = require('./holerite-depositos.js');
const { latestMonthly } = require('./holerite.js');

const ILLIQUID_ROLES = ['patrimonio', 'fgts', 'previdencia'];
const WITH_STATEMENT = ['fgts', 'previdencia'];

/**
 * @param {{accounts: Array<{id: string, name: string, balance: number|null}>, contas: Array<{id: string, rotulo: string, papel?: string}>,
 *   ledgerOf: (accountId: string) => import('./holerite-depositos.js').LedgerRow[], today: string,
 *   statementEmissionOf?: (accountId: string) => string|null}} input
 */
function illiquidAccounts({ accounts, contas, ledgerOf, today, statementEmissionOf = () => null }) {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const out = [];
  for (const conta of contas.filter(c => ILLIQUID_ROLES.includes(/** @type {string} */ (c.papel)))) {
    const account = byId.get(conta.id);
    if (!account) continue;
    const base = { id: conta.id, papel: /** @type {string} */ (conta.papel), name: account.name, balance: account.balance };
    try {
      const ledger = ledgerOf(conta.id);
      const fresh = statementFreshness(ledger, today, statementEmissionOf(conta.id));
      out.push(WITH_STATEMENT.includes(base.papel) ? { ...base, ...fresh }
        : { ...base, lastEntry: fresh.lastEntry, lastStatement: null, stale: false });
    } catch {
      out.push({ ...base, lastEntry: null, lastStatement: null, stale: null });
    }
  }
  return out;
}

/** Saldo FGTS (depósitos acumulados) e capital segurado do último holerite `mensal`.
 * @param {import('./holerite.js').PayslipDocument} doc */
function payrollReference(doc) {
  const monthly = latestMonthly(doc);
  const pick = (/** @type {number|null|undefined} */ valor) => (monthly && valor != null ? { month: monthly.competencia, valor } : null);
  return { fgtsAccumulated: pick(monthly?.saldoFgts), insuredCapital: pick(monthly?.capitalSegurado) };
}

module.exports = { ILLIQUID_ROLES, illiquidAccounts, payrollReference };
