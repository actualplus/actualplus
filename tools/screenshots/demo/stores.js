'use strict';
// @ts-check
// Os arquivos que Contas, Dashboard e Projeção leem além do banco do Actual:
// favoritas, perfil Open Finance (limite do cartão e cheque especial), faturas do
// cartão, contratos das dívidas e posições de investimento. Tudo sai do livro
// (`ledger.js`) e é gravado pelas MESMAS APIs de escrita da produção, que validam
// cada documento; `build.js` chama `seedStores` antes de montar as páginas.
//
// Os números batem com o razão: o limite usado do cartão é o saldo dele (com as
// parcelas futuras), cada fatura é o saldo no fechamento e o pagamento que o livro
// fez, cada prestação é o split que o livro lançou e as posições somam o saldo da
// conta de investimento hoje. Nomes de instituição e contrato são de demonstração.

const catalog = require('./catalog.js');
const { balanceAt, FINANC } = require('./ledger.js');

/**
 * Calendário que o livro usa. As capturas passam o de `catalog.js` (relógio
 * parado em 12/06/2026); o demo vivo passa o deslocado para hoje
 * (`tools/demo/deslocamento.js`). `MONTHS` continua sendo o do livro porque os
 * ids dos lançamentos (`fatura-2026-05`) são indexados por ele.
 * @typedef {{TODAY: string, MONTHS: string[], OPENING_DATE: string,
 *   dateOf: (month: string, day: number) => string, addMonths: (month: string, delta: number) => string}} Calendar
 */
const CATALOG_CALENDAR = /** @type {Calendar} */ ({
  TODAY: catalog.TODAY, MONTHS: catalog.MONTHS, OPENING_DATE: catalog.OPENING_DATE,
  dateOf: catalog.dateOf, addMonths: catalog.addMonths,
});
const CARD_LIMIT = 1500000;
const OVERDRAFT_LIMIT = 300000;
/** Contas que a família acompanha de perto: a página Contas abre em Favoritas. */
const FAVORITES = ['aurora', 'cartao'];

/** Itens Pluggy de investimento e a conta do orçamento a que cada um se liga. */
const INVESTMENT_ITEMS = [
  { id: 'item-orbita', institutionName: 'Corretora Órbita', account: 'longo' },
  { id: 'item-aurora-invest', institutionName: 'Banco Aurora', account: 'reserva' },
];

/**
 * Contratos das duas dívidas. O financiamento é SAC de 420 meses (amortização fixa):
 * o saldo de abertura dá 386 parcelas em jun/25, e a última vence em jul/57. O
 * crédito pessoal é Price de 24 parcelas: 19 abertas em jun/25, a última em dez/26.
 */
const CONTRACTS = {
  financ: { instituicao: 'Banco Aurora', numero: 'HAB-0457-2022', amortizacao: 'SAC', indexador: 'TR',
    juros: { taxa: 0.0072, periodo: /** @type {const} */ ('mensal') }, desconto: /** @type {const} */ ('conta'), day: 10, termAtStart: 386 },
  credito: { instituicao: 'Banco Horizonte', numero: 'CP-1180-2024', amortizacao: 'PRICE', indexador: null,
    juros: { taxa: 0.0189, periodo: /** @type {const} */ ('mensal') }, desconto: /** @type {const} */ ('conta'), day: 5, termAtStart: 19 },
};

/** @param {string} acct @param {import('./ledger.js').Entry[]} entries @param {Calendar} cal */
function investmentPositions(acct, entries, cal) {
  const total = balanceAt(entries, acct, cal.TODAY);
  /** [id, tipo, subtipo, parcela do saldo, carência até] */
  const plan = acct === 'longo'
    ? [['tesouro-ipca-2035', 'FIXED_INCOME', 'TREASURY', 0.46, null],
      ['cdb-2027', 'FIXED_INCOME', 'CDB', 0.32, '2027-03-15'],
      ['tesouro-selic-2029', 'FIXED_INCOME', 'TREASURY', null, null]]
    : [['cdb-liquidez-diaria', 'FIXED_INCOME', 'CDB', 0.7, null],
      ['tesouro-selic-2028', 'FIXED_INCOME', 'TREASURY', null, null]];
  let left = total;
  return plan.map(([id, type, subtype, share, grace]) => {
    // A última posição fecha o saldo: a soma bate com o razão ao centavo.
    const netValue = share === null ? left : Math.round(total * Number(share));
    left -= netValue;
    return {
      id: `${acct}-${id}`, itemId: /** @type {any} */ (INVESTMENT_ITEMS.find(i => i.account === acct)).id,
      type: String(type), subtype: String(subtype), netValue, amountWithdrawal: netValue,
      dueDate: null, gracePeriodEnd: grace ? String(grace) : null, rate: null, quantity: null,
      updatedAt: cal.TODAY,
    };
  });
}

/** Faturas fechadas dos últimos seis meses, como a Pluggy as entrega, já pagas.
 * @param {import('./ledger.js').Entry[]} entries @param {Calendar} cal */
function cardBills(entries, cal) {
  return cal.MONTHS.slice(-6).flatMap(month => {
    const payment = entries.find(e => e.id === `fatura-${month}`);
    if (!payment) return [];
    const total = -payment.amount;
    return [{
      id: `fatura-coral-${month}`, dueDate: cal.dateOf(month, 5), closingDate: cal.dateOf(cal.addMonths(month, -1), 28),
      totalAmount: total, minimumPaymentAmount: Math.round(total * 0.15), totalInstallments: null,
      payments: [{ amount: total, date: payment.date }], paidAmount: total, remainingAmount: 0,
    }];
  });
}

/** Prestações pagas, uma por lançamento do livro, com o saldo antes e depois.
 * @param {'financ'|'credito'} loan @param {import('./ledger.js').Entry[]} entries @param {Calendar} cal */
function contractStatement(loan, entries, cal) {
  const { day, termAtStart, ...terms } = CONTRACTS[loan];
  const prestacoes = [];
  let balance = -balanceAt(entries, loan, cal.OPENING_DATE);
  for (const month of cal.MONTHS) {
    const entry = entries.find(e => e.id === `${loan}-${month}`);
    if (!entry?.split) continue;
    const amortizacao = -entry.split[0].amount;
    const charges = -entry.split[1].amount;
    const seguro = loan === 'financ' ? FINANC.insurance : null;
    const juros = charges - (seguro ?? 0);
    prestacoes.push({
      vencimento: cal.dateOf(month, day), pagamento: entry.date, saldoAnterior: balance, juros, correcao: null,
      iof: null, seguro, taxas: null, mora: null, amortizacao, amortizacaoJuros: amortizacao + juros, fgts: null,
      prestacao: -entry.amount, saldoApos: balance - amortizacao,
    });
    balance -= amortizacao;
  }
  const last = /** @type {any} */ (prestacoes.at(-1));
  return {
    contrato: { ...terms, prestacao: last.prestacao, prazoRemanescente: termAtStart - prestacoes.length,
      extratoEm: last.pagamento },
    prestacoes,
  };
}

/** Grava os stores no diretório de cache do processo.
 *
 * `accountIds` traduz os ids simbólicos do livro (`aurora`) para os ids reais
 * do orçamento; nas capturas os dois são o mesmo. Os stores são indexados pelo
 * id do Actual, então o demo vivo precisa da tradução.
 * @param {import('./ledger.js').Entry[]} entries @param {Calendar} [calendar]
 * @param {Record<string, string>} [accountIds] */
function seedStores(entries, calendar = CATALOG_CALENDAR, accountIds = {}) {
  const cal = calendar;
  /** @param {string} id */
  const idOf = id => accountIds[id] ?? id;
  /** Coleta da madrugada de hoje: perfis e posições estão frescos às 14h. */
  const COLLECTED_AT = `${cal.TODAY}T06:10:00.000Z`;
  const { setFavoriteAccount } = require('../../../lib/preferences.js');
  for (const id of FAVORITES) setFavoriteAccount(idOf(id), true);

  const { financialProfileStore } = require('../../../actual/financial-profile-store.js');
  const profile = (/** @type {string} */ id, /** @type {any} */ facts) => ({
    schemaVersion: 1, actualAccountId: id, collectedAt: COLLECTED_AT, sourceUpdatedAt: COLLECTED_AT,
    source: 'pluggy', currency: 'BRL', overdraft: null, creditCard: null, ...facts,
  });
  const cardUsed = -balanceAt(entries, 'cartao', '9999-12-31');
  financialProfileStore.recordBatch({ attemptedAt: COLLECTED_AT, failures: new Map(), successes: new Map([
    [idOf('aurora'), profile(idOf('aurora'), { kind: 'bank', overdraft: { contracted: OVERDRAFT_LIMIT, used: 0, unarranged: 0 } })],
    [idOf('cartao'), profile(idOf('cartao'), { kind: 'credit-card', creditCard: {
      totalLimit: CARD_LIMIT, availableLimit: CARD_LIMIT - cardUsed, usedLimit: cardUsed, flexible: false,
      customizedLimit: null, lines: [] } })],
  ]) });

  const { billsStore } = require('../../../actual/bills-store.js');
  billsStore.recordBatch({ attemptedAt: COLLECTED_AT, failures: new Map(),
    successes: new Map([[idOf('cartao'), cardBills(entries, cal)]]) });

  const { debtContractsStore } = require('../../../actual/contratos-divida.js');
  for (const loan of /** @type {const} */ (['financ', 'credito'])) {
    debtContractsStore.upsert(idOf(loan), contractStatement(loan, entries, cal));
  }

  const { persistDiscoveredItems } = require('../../../pluggy/items.js');
  persistDiscoveredItems(INVESTMENT_ITEMS.map(({ id, institutionName }) => ({ id, institutionName })),
    { now: new Date(COLLECTED_AT) });
  const { investmentsStore } = require('../../../actual/investments-store.js');
  investmentsStore.recordBatch({ attemptedAt: COLLECTED_AT, failures: new Map(), successes: new Map(
    INVESTMENT_ITEMS.map(item => [item.id, investmentPositions(item.account, entries, cal)])) });
}

module.exports = { seedStores, CATALOG_CALENDAR, INVESTMENT_ITEMS, CARD_LIMIT, FAVORITES };
