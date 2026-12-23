'use strict';
// @ts-check
// Monta o dataset público das capturas: semeia o livro (`ledger.js`) num banco
// com o schema real do Actual e chama, com o relógio em 12/06/2026, as MESMAS
// funções que o daemon usa para responder cada página e montar cada e-mail. A
// saída (JSON no stdout) é o que o servidor falso do gerador serve.
//
// Roda em processo próprio (`public-fixtures.js` o chama): o ambiente de teste, a
// configuração, o relógio e o banco são do processo e não vazam para quem o usa.

require('../../../tests/_setup.js');

const path = require('node:path');
const { writeParameters } = require('../../../tests/_setup.js');
const { TODAY, ACCOUNTS, PILLARS, monthRange } = require('./catalog.js');
const { INVESTMENT_ITEMS } = require('./stores.js');

const FIXED_NOW = new Date('2026-06-12T14:00:00');

writeParameters({
  contas: ACCOUNTS.map(([id, rotulo, , papel, , limite]) => ({
    id, rotulo, papel, ...(limite ? { chequeEspecial: limite } : {}),
    investimentoItemIds: INVESTMENT_ITEMS.filter(item => item.account === id).map(item => item.id),
  })),
  categorias: {
    investimento: 'Investimentos', reserva: 'Economias',
    fixos: PILLARS.fixos, gastoLivre: PILLARS.gastoLivre,
    receitaRecorrente: ['💼 Salário'], transferencia: ['xfer'], envelopeDiario: [], dividas: ['💳 Crédito pessoal'],
  },
  plano: {
    fixedRatioMax: 0.70, guiltFreeRatioMax: 0.20, reserveTargetMonths: 6,
    investmentTarget: 0, savingsTarget: 0, investmentRatioMin: 0.05, savingsRatioMin: 0.03,
  },
});

// Relógio do processo: `Date.now()` e `new Date()` sem argumento param no
// instante pedido; com argumento, a data é a de sempre.
const RealDate = Date;
let clock = FIXED_NOW.getTime();
class FixedDate extends RealDate {
  /** @param {any[]} args */
  constructor(...args) {
    if (args.length) super(.../** @type {[any]} */ (args));
    else super(clock);
  }
  static now() { return clock; }
}
global.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (FixedDate));
/** @param {Date} when @param {() => any} fn */
async function at(when, fn) {
  const saved = clock;
  clock = when.getTime();
  try { return await fn(); } finally { clock = saved; }
}

const { budgetApi } = require('./budget-api.js');
require('../../../actual/sdk.js').loadActualAPI = async () => budgetApi();

const config = require('../../../config/config.js');
const { buildLedger, balanceAt } = require('./ledger.js');
const { seedDatabase } = require('./seed.js');
const { payslipDocument } = require('./payroll.js');

const dbPath = path.join(/** @type {string} */ (process.env.ACTUALPLUS_CACHE_DIR), 'demo.sqlite');
/** Banco fechado de maio: os e-mails mensais saem no dia 1º, quando o mês
 * seguinte ainda não começou. Ler o banco de hoje daria patrimônio e reserva de
 * junho num relatório de maio; o snapshot mantém o fechamento honesto. */
const closedDbPath = path.join(/** @type {string} */ (process.env.ACTUALPLUS_CACHE_DIR), 'demo-2026-05.sqlite');
const entries = buildLedger();
seedDatabase(dbPath, entries);
seedDatabase(closedDbPath, entries.filter(entry => entry.date <= '2026-05-31'));
config.actualBudget.directDbPath = dbPath;
require('./stores.js').seedStores(entries);
require('../../../lib/state.js').saveState({ netWorthHistory: netWorthHistory() });

/**
 * Importa os holerites e monta a página Holerite. Fica por último de propósito:
 * o store é de UMA pessoa, e a previsão de salário do app substitui o total das
 * ocorrências da categoria pelo líquido desse único holerite. Com os dois
 * salários da casa na mesma categoria, importar antes das projeções colapsaria
 * a renda da casa na folha dela. Os agendamentos já trazem o líquido dela, então
 * as demais páginas e e-mails não perdem nada; a conferência da página Holerite
 * continua lendo o crédito real do extrato.
 */
async function holeriteRoute() {
  require('../../../actual/holerite.js').payslipStore.write(
    payslipDocument(iso => balanceAt(entries, 'fgts', iso)));
  const P = require('../../../daemon/pagedata.js');
  return { '': { ok: true, ...await P._buildHoleriteData() } };
}

const { invalidateBudgetDbPathCache } = require('../../../actual/db.js');

/**
 * Executa `fn` lendo outro banco do livro (o fechamento de maio) e devolve a
 * leitura ao banco de hoje, mesmo em erro.
 * @template T @param {string} database @param {() => T} fn @returns {T}
 */
function useBudgetDatabase(database, fn) {
  const previous = config.actualBudget.directDbPath;
  config.actualBudget.directDbPath = database;
  invalidateBudgetDbPathCache();
  const restore = () => { config.actualBudget.directDbPath = previous; invalidateBudgetDbPathCache(); };
  try {
    const result = fn();
    if (result && typeof (/** @type {any} */ (result).then) === 'function') {
      return /** @type {any} */ (result).finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

/** Fechamento de cada mês: saldos por conta, como `buildMonthlyReport` grava no dia 1. */
function netWorthHistory() {
  /** @type {Record<string, {balances: Record<string, number>}>} */
  const out = {};
  for (const month of monthRange('2025-06', TODAY.slice(0, 7))) {
    const last = month === TODAY.slice(0, 7) ? TODAY : `${month}-31`;
    out[month] = { balances: Object.fromEntries(ACCOUNTS.map(([id, name]) => [name, balanceAt(entries, String(id), last)])) };
  }
  return out;
}

module.exports = { at, FIXED_NOW, closedDbPath, useBudgetDatabase };

if (require.main === module) {
  require('./routes.js').buildDataset({ at, closedDbPath, useBudgetDatabase, holeriteRoute })
    .then(dataset => process.stdout.write(JSON.stringify(dataset)))
    .catch(error => {
      process.stderr.write(`dataset das capturas: ${error.stack || error}\n`);
      process.exitCode = 1;
    });
}
