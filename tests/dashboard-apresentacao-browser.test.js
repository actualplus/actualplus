'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard } = require('./_dashboard-harness');

// Apresentação do painel inicial: data com ano, tooltips das transações que
// chegam depois do reveal, nome padrão traduzido, tooltip do total e histórico
// montado sob demanda.

const NOW = '2026-07-11T12:00:00';
const SIZES = [{ width: 360, height: 900 }, { width: 390, height: 900 }, { width: 1440, height: 900 }];

/** @param {number} n @param {string} date */
const manyRows = (n, date) => Array.from({ length: n }, (_, i) => ({
  id: `h${i}`, date, description: `Compra ${i + 1}`, accountName: 'Conta B', categoryName: '🛒 Mercado', amount: -1000 - i,
}));

/** O seletor de mês some no telefone; o link `?mes=` abre o mês passado.
 * @param {import('playwright').Page} page @param {string} month */
async function abrirMes(page, month) {
  await page.goto(new URL('/dashboard?mes=' + month, page.url()).href);
  await page.waitForFunction(() => document.querySelector('#dash-content')?.getAttribute('data-scope') === 'past');
}

for (const viewport of SIZES) {
  test(`últimas transações de outro ano: data dd/MM, ano no data-tooltip e sem transbordo (${viewport.width}px)`, async t => {
    const page = await _loadDashboard(t, viewport, () => {}, {
      now: '2026-01-10T12:00:00',
      transactionsByMonth: { '2025-12': manyRows(3, '2025-12-20'), '2026-01': manyRows(3, '2026-01-09') },
    });
    const card = page.locator('#dash-today');
    await card.locator('.dash-today-row').first().waitFor();
    await abrirMes(page, '2025-12');
    await card.locator('.dash-today-row').first().waitFor();
    const date = card.locator('.dash-today-date').first();
    assert.equal(await date.innerText(), '20/12');
    assert.equal(await date.getAttribute('data-tooltip'), '20/12/2025');
    const overflow = await page.evaluate(() => [...document.querySelectorAll('#dash-today .dash-today-row')].map(row => {
      const date = row.querySelector('.dash-today-date');
      const text = row.querySelector('.dash-today-text');
      const d = date.getBoundingClientRect();
      const x = text.getBoundingClientRect();
      return { spill: date.scrollWidth - date.clientWidth, over: d.right - x.left };
    }));
    for (const row of overflow) {
      assert.ok(row.spill <= 0, `a data não estoura a própria coluna (${row.spill}px)`);
      assert.ok(row.over <= 0.5, `a data não invade a descrição (${row.over}px)`);
    }
    if (process.env.DASHBOARD_QA_DIR) {
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.DASHBOARD_QA_DIR}/ultimas-outro-ano-${viewport.width}.png`, fullPage: true });
    }
  });
}

test('agenda do mês futuro: data de outro ano em dd/MM, ano no data-tooltip e sem transbordo', async t => {
  const futureMonth = '2027-01';
  const futureRows = [
    { id: 'f1', date: '2027-01-05', name: 'Financiamento Habitação', amount: -250000, status: 'pending',
      category: '🏠 Moradia', accountName: 'Conta B', accountType: 'checking' },
    { id: 'f2', date: '2027-01-20', name: 'Seguro Veicular', amount: -50000, status: 'pending',
      category: '🚗 Carro', accountName: 'Conta B', accountType: 'checking' },
  ];
  for (const width of [360, 390, 1440]) {
    const page = await _loadDashboard(t, { width, height: 900 }, () => {}, {
      now: '2026-12-30T12:00:00-03:00', transactions: [],
    });
    await page.route('**/api/dashboard?*', route => {
      const month = new URL(route.request().url()).searchParams.get('month');
      if (month !== futureMonth) return route.fallback();
      return route.fulfill({ json: {
        ok: true, regime: 'future', isCurrentMonth: false,
        scheduled: { income: 0, expense: -300000, net: -300000 },
        upcoming: futureRows, todaySchedules: [], overdueSchedules: [],
      } });
    });
    await page.goto(new URL('/dashboard?mes=' + futureMonth, page.url()).href);
    const rows = page.locator('#dash-upcoming .sched-row');
    await rows.first().waitFor();
    const first = rows.first().locator('.sched-date');
    assert.equal(await first.innerText(), '05/01');
    assert.equal(await first.getAttribute('data-tooltip'), '05/01/2027');
    const overflow = await page.evaluate(() => [...document.querySelectorAll('#dash-upcoming .sched-row')].map(row => {
      const date = row.querySelector('.sched-date');
      const name = row.querySelector('.sched-name');
      const d = date.getBoundingClientRect();
      const n = name.getBoundingClientRect();
      return { spill: date.scrollWidth - date.clientWidth, over: d.right - n.left,
        text: date.textContent, tooltip: date.getAttribute('data-tooltip') };
    }));
    for (const row of overflow) {
      assert.ok(row.spill <= 0, `${width}px: a data não estoura a própria coluna (${row.spill}px)`);
      assert.ok(row.over <= 0.5, `${width}px: a data não invade a descrição (${row.over}px)`);
      assert.match(row.text, /^\d{2}\/\d{2}$/);
      assert.match(row.tooltip, /^\d{2}\/\d{2}\/2027$/);
    }
    if (process.env.DASHBOARD_QA_DIR) {
      await page.locator('#dash-upcoming').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.DASHBOARD_QA_DIR}/agenda-outro-ano-${width}.png`, fullPage: true });
    }
    await page.close();
  }
});

test('tooltips das transações carregadas depois do reveal ganham foco por Tab', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, () => {}, {
    now: NOW, transactions: manyRows(3, '2026-07-11'), transactionsDelayMs: 1500,
  });
  await page.locator('#dash-content').waitFor({ state: 'visible' });
  const row = page.locator('#dash-today .dash-today-text').first();
  await row.waitFor();
  assert.equal(await row.getAttribute('tabindex'), '0', 'alvo de tooltip focável pelo teclado');
});

test('lançamento futuro sem descrição leva o nome padrão no idioma da tela', async t => {
  for (const [locale, expected] of [['pt-BR', 'Lançamento futuro'], ['en', 'Future entry']]) {
    const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
      payload.overdueSchedules = [];
      payload.todaySchedules = [];
      payload.upcoming = [{ id: 'cartao', name: '', date: '2026-07-12', amount: -5000, kind: 'future-transaction' }];
    }, { now: NOW, transactions: [], locale });
    const name = page.locator('#dash-upcoming .sched-name-text').first();
    await name.waitFor();
    assert.equal(await name.innerText(), expected, locale);
    await page.close();
  }
});

test('tooltip do total da agenda conta os lançamentos de "mostrar mais"', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    payload.overdueSchedules = [];
    payload.todaySchedules = [];
    payload.upcoming = ['Aluguel', 'Internet', 'Luz', 'Escola', 'Seguro'].map((name, i) => ({
      id: `s${i + 1}`, name, date: i < 3 ? `2026-07-1${3 + i}` : `2026-07-2${i}`, amount: -1000 * (i + 1),
    }));
  }, { now: NOW, transactions: [] });
  const more = page.locator('#dash-upcoming details.glist-more');
  await more.waitFor();
  const hidden = Number((await more.locator('summary').innerText()).match(/\d+/)[0]);
  assert.ok(hidden > 0);
  const tip = await page.locator('#dash-upcoming .sched-total .rpt-info').getAttribute('data-tooltip');
  assert.match(tip, new RegExp(`inclui ${hidden} itens de “mostrar os outros”`), `a nota do tooltip cita os ${hidden} escondidos: ${tip}`);
});

test('histórico: as linhas do expansor só entram no DOM ao abrir', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 900 }, () => {}, {
    now: NOW, transactionsByMonth: { '2026-06': manyRows(30, '2026-06-20'), '2026-07': manyRows(3, '2026-07-10') },
  });
  await page.locator('#dash-today .dash-today-row').first().waitFor();
  await abrirMes(page, '2026-06');
  const card = page.locator('#dash-today');
  await card.locator('details.glist-more').waitFor();
  assert.equal(await card.locator('.dash-today-row').count(), 8, 'fechado: só as oito linhas visíveis no DOM');
  await card.locator('details.glist-more summary').click();
  await page.waitForFunction(() => document.querySelectorAll('#dash-today .dash-today-row').length === 30);
  assert.equal(await card.locator('details.glist-more .dash-today-text').first().getAttribute('tabindex'), '0');
  await card.locator('details.glist-more summary').click();
  await card.locator('details.glist-more summary').click();
  assert.equal(await card.locator('.dash-today-row').count(), 30, 'reabrir não duplica linhas');
});
