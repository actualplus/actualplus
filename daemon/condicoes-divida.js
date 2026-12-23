'use strict';
// @ts-check
//
// Serviço HTTP das condições do contrato de empréstimo sem extrato nem Pluggy
// (`actual/condicoes-divida.js`) e da opção de separar juros nas contas COM extrato. Devolve `{status, code?, params?, body}`; quem monta a resposta
// (daemon/http.js) traduz o `code` em `contas:http.conditions.<code>`.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const {
  validateTerms, applyTerms, applySplitOption, applyExtractSplitOption, isEligible, conditionsStore,
} = require('../actual/condicoes-divida.js');
const { priceMonthlyRate } = require('../actual/correcao-divida.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const { loansStore } = require('../actual/loans-store.js');

/** @param {string} code @param {number} status @param {Record<string, any>} [params] */
const _fail = (code, status, params) => ({ status, code, params, body: { ok: false, code } });

/** Dados reais por padrão; os testes injetam os seus.
 * @param {{store?: ReturnType<typeof import('../actual/condicoes-divida.js').createConditionsStore>,
 *   contas?: () => any[], contractsDoc?: () => any, loanIds?: () => Set<string>, today?: () => string}} [deps] */
function createConditionsService({
  store = conditionsStore, contas = () => config.actualBudget.contas || [],
  contractsDoc = () => debtContractsStore.read(),
  loanIds = () => new Set(Object.values(loansStore.read().items || {}).flatMap(e => (e.loans || []).map(l => l.id))),
  today = () => dates.isoDate(),
} = {}) {
  /** Condições gravadas, uma conta ou todas. @param {string} [accountId] */
  function read(accountId) {
    const doc = store.read();
    if (accountId === undefined) return { status: 200, body: { ok: true, contas: doc.contas } };
    return { status: 200, body: { ok: true, conta: accountId, condicoes: doc.contas[accountId] ?? null } };
  }

  /** @param {any} body */
  function save(body) {
    if (!body || typeof body !== 'object' || typeof body.conta !== 'string' || !body.conta) return _fail('badBody', 400);
    const conta = contas().find(c => c.id === body.conta);
    if (!conta) return _fail('unknownAccount', 404, { id: body.conta });
    const loanLinked = !!conta.dividaId && loanIds().has(conta.dividaId);
    if (!isEligible({ conta, contract: contractsDoc().contas[conta.id], loanLinked })) return _fail('notEligible', 409);
    const { terms, errors } = validateTerms(body.condicoes);
    if (!terms) return _fail('invalid', 400, { errors: errors.join('; ') });
    const split = body.separarJuros;
    if (split !== undefined && typeof split !== 'boolean') {
      return _fail('invalid', 400, { errors: 'separarJuros precisa ser booleano' });
    }
    const next = store.update(doc =>
      applySplitOption(applyTerms(doc, conta.id, terms, today()), conta.id, split, today()));
    return { status: 200, body: { ok: true, conta: conta.id, condicoes: next.contas[conta.id] } };
  }

  /** Opção de separar juros e principal numa conta com extrato. @param {any} body */
  function saveStatementSplit(body) {
    if (typeof body?.conta !== 'string' || typeof body.separarJuros !== 'boolean') return _fail('badSplitBody', 400);
    const conta = contas().find(c => c.id === body.conta);
    if (!conta) return _fail('unknownAccount', 404, { id: body.conta });
    const contract = contractsDoc().contas[conta.id];
    if (conta.papel !== 'emprestimo' || !contract) return _fail('noStatement', 409);
    store.update(doc => applyExtractSplitOption(doc, conta.id, contract, body.separarJuros, today()));
    return { status: 200, body: { ok: true, conta: conta.id, separarJuros: body.separarJuros } };
  }

  /** Taxa mensal pela tabela Price, em reais. @param {any} body */
  function price(body) {
    const cents = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : NaN);
    const rate = priceMonthlyRate({
      financed: cents(body?.financiado), installment: cents(body?.parcela), count: body?.parcelas,
    });
    if (rate === null) return _fail('badPrice', 400);
    return { status: 200, body: { ok: true, taxaMensal: rate } };
  }

  return { read, save, saveStatementSplit, price };
}

module.exports = { createConditionsService };
