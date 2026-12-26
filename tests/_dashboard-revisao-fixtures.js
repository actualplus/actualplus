'use strict';
// Cenário cheio e fictício do Dashboard: parcelas, agenda com atraso e expansor,
// documento em descrição de Pix, grupos com e sem emoji e reembolso maior que o gasto.
const { installmentFixture } = require('../tools/screenshots/installments-fixture.js');

const TODAY = '2026-06-12';
const INSTALLMENT = installmentFixture(2);
const PIX = 'Pix enviado 12345678900 para 12345678000100';

const TRANSACTIONS = [
  { description: 'Compra parcelada', installment: INSTALLMENT, accountName: 'AMEX', categoryName: '💻 Tecnologia' },
  { description: PIX, accountName: 'Nubank', categoryName: '🛒 Mercado' },
  { description: 'Notebook parcelado em travessão bem comprido', installment: INSTALLMENT, accountName: 'AMEX', categoryName: '💻 Tecnologia' },
  { description: '', payeeName: '123.456.789-00', accountName: 'Nubank', categoryName: '🛒 Mercado' },
  { description: 'Fone', installment: INSTALLMENT, accountName: 'AMEX', categoryName: '💻 Tecnologia' },
  { description: 'Padaria', accountName: 'Nubank', categoryName: '🛒 Mercado' },
].map((row, i) => ({ id: `rv-${i}`, date: TODAY, amount: -(i + 1) * 123456, currency: 'BRL', ...row }));

const item = (id, name, date, extra = {}) => ({ id, name, date, amount: -123456,
  accountName: 'Nubank', categoryName: '🏠 Moradia', ...extra });

function payload(data) {
  Object.assign(data.spending.allocation.monthResult, { expense: DESPESA + HOLERITE, payroll: true });
  data.overdueSchedules = [item('luz', 'Energia elétrica', '2026-06-01', { daysLate: 11 })];
  data.todaySchedules = [];
  data.upcoming = [item('aluguel', 'Aluguel', '2026-06-13')].concat(
    [27, 28, 29, 30].map(day => item(`p${day}`, `Assinatura ${day}`, `2026-06-${day}`)));
}

/** Grupos com e sem emoji e dois líquidos negativos; o saldo parte do negativo. */
const GRUPOS = [['🏠 Moradia', 420000], ['Assinaturas e serviços', 98000], ['🛒 Mercado', 180000],
  ['🚗 Transporte', 60000], ['Lazer', 30000], ['🩺 Saúde', -46505]];
const SEM_CATEGORIA = { group: 'Sem categoria', groupKind: 'uncategorized', value: -3100 };
const DESPESA = GRUPOS.reduce((sum, [, value]) => sum + Number(value), SEM_CATEGORIA.value);
const HOLERITE = 250000;

function mesPayload(data) {
  const flow = data.expenseFlow;
  if (!flow) return data;
  flow.spending = GRUPOS.map(([group, value]) => ({ group, value })).concat(SEM_CATEGORIA);
  flow.totals.expense = DESPESA;
  data.timeline.saldoInicial = -1000000;
  return data;
}

async function abrirExpansores(page) {
  for (const summary of await page.locator('#dash-content details.glist-more:not([open]) > summary').all()) {
    await summary.click();
  }
}

/** Troca o /api/mes do servidor falso pelo cenário e recarrega a página. */
async function servirMes(page) {
  await page.route('**/api/mes?*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: mesPayload(await response.json()) });
  });
  await page.reload();
}

const cheio = {
  payload,
  opts: width => ({ now: `${TODAY}T10:00:00`, touch: width < 500, transactions: TRANSACTIONS }),
  async pronto(page) {
    await servirMes(page);
    await page.waitForFunction(() => document.querySelectorAll('#dash-today .dash-today-row').length >= 5
      && document.querySelectorAll('#dash-upcoming .sched-row').length >= 2);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
  },
};

module.exports = { TODAY, PIX, TRANSACTIONS, cheio, mesPayload, abrirExpansores };
