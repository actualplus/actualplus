'use strict';
// @ts-check
// Respostas de cada rota das páginas, montadas pelos MESMOS construtores que o
// daemon usa (`daemon/pagedata.js`), sobre o banco semeado. Mapa
// `rota → mês (ou '') → payload`; '' é a resposta sem `?month=`.

const P = require('../../../daemon/pagedata.js');
const { monthRange } = require('./catalog.js');

/** Meses que as capturas e a navegação de mês alcançam. */
const NAV_MONTHS = ['2026-05', '2026-06', '2026-07', '2026-08'];
const CURRENT = '2026-06';

/** @param {(month: string) => Promise<any>|any} build @param {string[]} months */
async function _byMonth(build, months) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const month of months) out[month] = { ok: true, ...await build(month) };
  out[''] = out[CURRENT];
  return out;
}

/** @param {() => Promise<any>|any} build */
async function _single(build) {
  return { '': { ok: true, ...await build() } };
}

/** Contas sem o número dos contratos: ele identifica o contrato e nunca sai do store
 * para imagem pública (`actual/dividas-cartoes.js`). O resto do contrato fica.
 * @param {string} month */
async function _contas(month) {
  const page = await P._buildContasData(month);
  const cards = page.debts.cards.map((/** @type {any} */ card) => {
    if (!card.contract) return card;
    const { numero: _numero, ...contract } = card.contract;
    return { ...card, contract };
  });
  return { ...page, debts: { ...page.debts, cards } };
}

/** Rotas das páginas web. */
async function pageRoutes() {
  return {
    '/api/dashboard': await _byMonth(P._buildDashboardData, NAV_MONTHS),
    '/api/plano': await _byMonth(P._buildPlanoData, NAV_MONTHS),
    '/api/mes': await _byMonth(P._buildMesData, NAV_MONTHS),
    '/api/contas': await _byMonth(_contas, ['2026-05', CURRENT]),
    '/api/transacoes': await _byMonth(P._buildTransacoesData, monthRange('2025-06', '2026-08')),
    '/api/relatorios/historico': await _single(() => P._buildHistoricoData(CURRENT)),
    '/api/horizonte': await _single(P._buildHorizonteData),
    '/api/seguranca': await _single(P._buildSegurancaData),
    '/api/alertas': await _single(P._buildAlertasData),
    '/api/forecast': await _single(P._buildForecastData),
    '/api/agendamentos': await _single(P._buildAgendamentosData),
    '/api/month-range': await _single(P._buildMonthRangeData),
    '/api/uncategorized-suggestions': await _single(P._buildUncategorizedReview),
    '/api/payee-suggestions': await _single(P._buildPayeeReview),
    '/api/categories': await _single(async () => ({ categories: await require('../../../actual').fetchCategoryCatalog() })),
    '/api/insights/finais-de-semana': await _single(P._buildWeekendSpendingData),
    '/api/insights/custo-do-dinheiro': await _single(P._buildMoneyCostData),
    '/api/insights/recorrencias': await _single(P._buildRecurringData),
    '/api/insights/fora-do-padrao': await _single(P._buildOutliersData),
    '/api/insights/dias-sem-gasto': await _single(P._buildSpendFreeDaysData),
    '/api/insights/divida-ou-reserva': await _single(P._buildDebtOrReserveData),
  };
}

/** @param {{at: (when: Date, fn: () => any) => Promise<any>, closedDbPath: string,
 *   useBudgetDatabase: (database: string, fn: () => any) => any,
 *   holeriteRoute: () => Promise<Record<string, any>>}} clock */
async function buildDataset({ at, closedDbPath, useBudgetDatabase, holeriteRoute }) {
  const routes = await pageRoutes();
  const emails = await require('./emails.js').emailData(at, { closedDbPath, useBudgetDatabase });
  // Última rota: importar o holerite muda a previsão de salário (ver `build.js`).
  routes['/api/holerite'] = await holeriteRoute();
  return { routes, ...emails };
}

module.exports = { buildDataset, pageRoutes };
