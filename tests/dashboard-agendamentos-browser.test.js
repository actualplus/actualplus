'use strict';
require('./_setup');

// Dashboard no navegador: Últimas transações, Agendamentos, Até o salário e o mês
// passado.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const { semNbsp, chromiumLaunchOptions } = require('./_web-harness.js');
const { todayMonth, todayISO } = require('../lib/format-shared.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { ehMesCorrente, _loadDashboard } = require('./_dashboard-harness.js');
const { installmentFixture } = require('../tools/screenshots/installments-fixture.js');

test('DASHBOARD: o recentTxns legado não é mais renderizado', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    payload.recentTxns = Array.from({ length: 15 }, (_, i) => ({
      date: '2026-07-28', description: `Compra ${i + 1}`, amount: -1000 - i, categoryName: null, accountName: 'Conta',
    }));
  });
  await page.locator('#dash-upcoming .dash-agenda-card').waitFor();
  assert.equal(await page.locator('#dash-txns').count(), 0);
  assert.doesNotMatch(await page.locator('#dash-content').innerText(), /Compra 1/);
});


test('DASHBOARD: Agendamentos mostra até domingo e mantém atrasados e hoje', async t => {
  const plusDays = (iso, amount) => {
    const date = new Date(iso + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  };
  const today = '2026-07-11'; // sábado; a semana termina em 12/07 (domingo)
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await _loadDashboard(t, viewport, payload => {
      payload.overdueSchedules = Array.from({ length: 4 }, (_, i) => ({
        id: `late-${i}`, name: `Atrasado ${i + 1}`, date: plusDays(today, -4 + i),
        amount: -1000, daysLate: 4 - i,
      }));
      payload.todaySchedules = Array.from({ length: 3 }, (_, i) => ({
        id: `today-${i}`, name: `Hoje ${i + 1}`, date: today,
        amount: -2000, status: 'pending',
      }));
      payload.upcoming = Array.from({ length: 8 }, (_, i) => ({
        id: `next-${i}`, name: `Próximo ${i + 1}`, date: plusDays(today, i + 1), amount: -3000,
      }));
    }, { now: `${today}T10:00:00` });
    const rows = page.locator('#dash-upcoming .sched-row:visible');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 8,
      `${viewport.width}px: 4 atrasados + 3 de hoje + 1 próximo até domingo`);
    const grupos = await page.locator('#dash-upcoming .glist-sec').allTextContents();
    assert.deepEqual(grupos.map(texto => texto.replace(/\s*\(\d+\)$/, '')),
      ['Atrasados', 'Hoje', 'Próximos'], `${viewport.width}px: grupos presentes`);
    assert.equal(grupos[0], 'Atrasados (4)', 'só Atrasados anuncia a contagem total da lista');
    for (const name of ['Atrasado 4', 'Hoje 3', 'Próximo 1']) {
      assert.equal(await page.locator('#dash-upcoming .sched-row:visible').filter({ hasText: name }).count(), 1,
        `${viewport.width}px: ${name} deveria estar visível`);
    }
    assert.equal(await page.locator('#dash-upcoming .sched-row:visible').filter({ hasText: 'Próximo 2' }).count(), 0);
    assert.equal(await page.locator('#dash-upcoming .sched-row').count(), 15, 'todas estão acessíveis no card');
    assert.equal(await page.locator('#dash-upcoming .dash-agenda-col').count(), 0,
      'a agenda não tem mais duas colunas');
    assert.equal(await page.locator('#dash-upcoming .dash-agenda-grid--split').count(), 0,
      'a agenda não tem mais a divisória central');
    const summary = page.locator('#dash-upcoming .glist-more summary');
    await summary.focus();
    await page.keyboard.press('Enter');
    assert.equal(await rows.count(), 15, 'expansão revela todos os próximos depois de domingo');
    assert.equal(await page.locator('#dash-upcoming .sched-row:visible').filter({ hasText: 'Próximo 8' }).count(), 1);
    await page.keyboard.press('Enter');
    assert.equal(await rows.count(), 8, 'recolher restaura a visão da semana');
    assert.equal(await page.locator('#dash-upcoming a.upc-link').getAttribute('href'), '/agendamentos');
  }
});

test('DASHBOARD: Agendamentos para no último dia do mês quando a semana vira o mês', async t => {
  const today = '2026-07-30'; // quinta; domingo é 02/08, depois do fim do mês
  const plusDays = (iso, amount) => {
    const date = new Date(iso + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  };
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await _loadDashboard(t, viewport, payload => {
      payload.overdueSchedules = Array.from({ length: 4 }, (_, i) => ({
        id: `late-${i}`, name: `Atrasado ${i + 1}`, date: plusDays(today, -4 + i),
        amount: -1000, daysLate: 4 - i,
      }));
      payload.todaySchedules = Array.from({ length: 3 }, (_, i) => ({
        id: `today-${i}`, name: `Hoje ${i + 1}`, date: today, amount: -2000, status: 'pending',
      }));
      payload.upcoming = [
        { id: 'jul-31a', name: 'Fim do mês A', date: '2026-07-31', amount: -3000 },
        { id: 'jul-31b', name: 'Fim do mês B', date: '2026-07-31', amount: -4000 },
        { id: 'jul-31c', name: 'Fim do mês C', date: '2026-07-31', amount: -5000 },
        { id: 'aug-1', name: 'Sábado', date: '2026-08-01', amount: -6000 },
        { id: 'aug-2', name: 'Domingo', date: '2026-08-02', amount: -7000 },
      ];
    }, { now: `${today}T10:00:00` });
    const rows = page.locator('#dash-upcoming .sched-row:visible');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 10,
      `${viewport.width}px: 4 atrasados + 3 de hoje + os 3 do último dia do mês`);
    for (const name of ['Fim do mês A', 'Fim do mês B', 'Fim do mês C']) {
      assert.equal(await rows.filter({ hasText: name }).count(), 1,
        `${viewport.width}px: ${name} deveria estar visível`);
    }
    for (const name of ['Sábado', 'Domingo']) {
      assert.equal(await page.locator('#dash-upcoming .sched-row').filter({ hasText: name }).count(), 0,
        `${viewport.width}px: ${name} (mês seguinte) não entra na lista nem no expansor`);
    }
    assert.equal(await page.locator('#dash-upcoming .sched-row').count(), 10,
      `${viewport.width}px: o mês seguinte não fica escondido no expansor`);
    assert.equal(await page.locator('#dash-upcoming .glist-more').count(), 0,
      `${viewport.width}px: sem sobra do mês seguinte, sem expansor`);

    const total = page.locator('#dash-upcoming .sched-total');
    assert.equal(semNbsp(await total.locator('.sched-total-val').innerText()), '−R$ 220,00',
      `${viewport.width}px: total soma atrasados, hoje e o último dia do mês, não o mês seguinte`);
    assert.equal(await total.locator('.sched-total-lbl').innerText(), 'Saldo dos agendamentos até 31/07');
    const tooltip = semNbsp(await total.locator('.sched-total-lbl .rpt-info').getAttribute('data-tooltip'));
    assert.match(tooltip, /Recorte: 10 lançamentos listados/,
      `${viewport.width}px: o recorte do total não conta o mês seguinte`);
    assert.match(tooltip, /A pagar\s+−R\$\s+220,00/,
      `${viewport.width}px: o mês seguinte não entra no total`);
  }
});

test('DASHBOARD: Agendamentos fica vazio quando só há ocorrências do mês seguinte', async t => {
  const today = '2026-07-30'; // quinta; a semana vira o mês no domingo 02/08
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await _loadDashboard(t, viewport, payload => {
      payload.overdueSchedules = [];
      payload.todaySchedules = [];
      payload.upcoming = [
        { id: 'aug-1', name: 'Sábado', date: '2026-08-01', amount: -6000 },
        { id: 'aug-2', name: 'Domingo', date: '2026-08-02', amount: -7000 },
      ];
    }, { now: `${today}T10:00:00` });
    await page.locator('#dash-upcoming .dash-agenda-card').waitFor();
    const card = page.locator('#dash-upcoming .dash-agenda-card');
    assert.match(semNbsp(await card.innerText()), /Sem agendamentos pendentes/,
      `${viewport.width}px: sem próximos do mês, o card fica no estado vazio`);
    assert.equal(await page.locator('#dash-upcoming .sched-row').count(), 0,
      `${viewport.width}px: nenhuma linha do mês seguinte`);
    assert.equal(await page.locator('#dash-upcoming .glist-more').count(), 0,
      `${viewport.width}px: sem expansor para o mês seguinte`);
    assert.equal(await page.locator('#dash-upcoming .sched-total').count(), 0,
      `${viewport.width}px: sem total do mês seguinte`);
  }
});

// O corte é o domingo da semana, não o fim do mês: no sábado 25/07, a semana
// termina em 26/07 e o que vence depois disso já nasce recolhido.
test('DASHBOARD: Agendamentos no fim do mês mantém o grupo Próximos recolhido', async t => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await _loadDashboard(t, viewport, payload => {
      payload.overdueSchedules = [];
      payload.todaySchedules = [];
      payload.upcoming = [
        { id: 'a', name: 'Aluguel', date: '2026-07-28', amount: -180000 },
        { id: 'b', name: 'Internet', date: '2026-07-31', amount: -9990 },
      ];
    }, { now: '2026-07-25T10:00:00' });
    await page.locator('#dash-upcoming .dash-agenda-card').waitFor();
    assert.deepEqual(await page.locator('#dash-upcoming .glist-sec').allTextContents(),
      ['Próximos'], `${viewport.width}px: rótulo do grupo`);
    assert.equal(await page.locator('#dash-upcoming .sched-row:visible').count(), 0,
      'nada vence até domingo');
    assert.equal(await page.locator('#dash-upcoming .glist-more').count(), 1,
      'o restante fica no expansor');
  }
});

test('DASHBOARD: Saldo dos agendamentos soma o mês inteiro, separa entradas e saídas e ignora os pagos de hoje', async t => {
  const plusDays = (iso, amount) => {
    const date = new Date(iso + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  };
  const today = '2026-07-11'; // sábado no meio do mês: os 12 dias seguintes ainda são de julho
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    payload.overdueSchedules = [
      { id: 'late-1', name: 'Atrasado 1', date: plusDays(today, -2), amount: -1000, daysLate: 2 },
    ];
    payload.todaySchedules = [
      { id: 'today-paid', name: 'Pago hoje', date: today, amount: -2000, status: 'paid' },
      { id: 'today-pending', name: 'Pendente hoje', date: today, amount: -500, status: 'pending' },
    ];
    payload.upcoming = [
      { id: 'near-1', name: 'Próximo 1', date: plusDays(today, 2), amount: 3000 },
      { id: 'after-1', name: 'Depois 1', date: plusDays(today, 12), amount: -10000 },
    ];
  }, { now: `${today}T10:00:00` });

  const total = page.locator('#dash-upcoming .sched-total');
  await total.waitFor();
  assert.equal(await total.count(), 1, 'a linha de total existe');
  // −1000 (atrasado) − 500 (hoje pendente) − 10000 (depois) + 3000 = −8500.
  // O pago de hoje (−2000) fica de fora.
  assert.equal(semNbsp(await total.locator('.sched-total-val').innerText()), '−R$ 85,00');
  // O horizonte do rótulo é o último lançamento somado — o "Depois", a 12 dias.
  const [, mm, dd] = plusDays(today, 12).split('-');
  assert.equal(await total.locator('.sched-total-lbl').innerText(), `Saldo dos agendamentos até ${dd}/${mm}`);
  assert.equal(await total.locator('.sched-total-parts').count(), 0,
    'entradas e saídas não repetem na linha do saldo');
  const tooltip = semNbsp(await total.locator('.sched-total-lbl .rpt-info').getAttribute('data-tooltip'));
  assert.match(tooltip, /A receber\s+\+R\$\s+30,00/, 'o tooltip traz o a receber');
  assert.match(tooltip, /A pagar\s+−R\$\s+115,00/, 'o tooltip traz o a pagar');
  assert.equal(await page.locator('#dash-upcoming .sched-row').count(), 4,
    'atrasado + pendente de hoje + dois próximos');
  assert.match(tooltip, /Recorte: 4 lançamentos listados/);
});

test('DASHBOARD: Saldo dos agendamentos com um só lançamento e sem expansor tem uma régua', async t => {
  // Cenário fixo (sábado 11/07, domingo 12/07): com o relógio real num sábado
  // que fecha o mês, o domingo caía no mês seguinte e a agenda não listava o
  // lançamento. O recorte "próximos" vai até o domingo da semana fixa.
  const today = '2026-07-11';
  const daysUntilSunday = (7 - new Date(today + 'T00:00:00Z').getUTCDay()) % 7;
  const plusDays = (iso, amount) => {
    const date = new Date(iso + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  };
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    payload.overdueSchedules = [];
    payload.todaySchedules = [];
    payload.upcoming = [
      { id: 'near-1', name: 'Próximo 1', date: plusDays(today, daysUntilSunday), amount: -3000 },
    ];
  }, { now: `${today}T10:00:00` });

  const total = page.locator('#dash-upcoming .sched-total');
  await total.waitFor();
  assert.equal(await page.locator('#dash-upcoming .glist-more').count(), 0, 'sem expansor Depois');
  assert.match(await total.locator('.sched-total-lbl .rpt-info').getAttribute('data-tooltip'),
    /Recorte: 1 lançamento listado/, 'singular correto');
  assert.doesNotMatch(await total.locator('.sched-total-lbl .rpt-info').getAttribute('data-tooltip'),
    /mostrar os outros/, 'sem expansor, o tooltip não fala dele');
  const tip = semNbsp(await total.locator('.sched-total-lbl .rpt-info').getAttribute('data-tooltip'));
  assert.match(tip, /A pagar\s+−R\$\s+30,00/, 'só saída: o valor fica no tooltip');
  assert.equal(await total.locator('.sched-total-parts').count(), 0,
    'a linha do saldo não repete entradas e saídas');
  const bordas = await page.evaluate(() => {
    const rows = document.querySelectorAll('#dash-upcoming .sched-row');
    const last = rows[rows.length - 1];
    const footer = document.querySelector('#dash-upcoming .dash-agenda-footer');
    return {
      ultima: getComputedStyle(last).borderBottomWidth,
      footer: getComputedStyle(footer).borderTopWidth,
    };
  });
  assert.equal(bordas.ultima, '0px', 'a última linha cede o fio para o rodapé');
  assert.equal(bordas.footer, '1px', 'o rodapé carrega a única régua');
});

// "Até o salário": saldo do que vence antes do dia do salário, entre a lista e
// o expansor. Sem salário pendente no mês (`salary: null`) a linha não existe.
function _salaryPayload(payload, today) {
  payload.overdueSchedules = [
    { id: 'late-1', name: 'Atrasado 1', date: '2026-07-08', amount: -1000, daysLate: 3 },
  ];
  payload.todaySchedules = [
    { id: 'today-paid', name: 'Pago hoje', date: today, amount: -2000, status: 'paid' },
    { id: 'today-pending', name: 'Pendente hoje', date: today, amount: -500, status: 'pending' },
  ];
  payload.upcoming = [
    { id: 'near-1', name: 'Reembolso', date: '2026-07-13', amount: 3000 },
    { id: 'near-2', name: 'Condomínio', date: '2026-07-19', amount: -40000 },
    { id: 'sal', name: 'Salário', date: '2026-07-20', amount: 900000 },
    { id: 'same-day', name: 'Escola', date: '2026-07-20', amount: -70000 },
  ];
  payload.salary = { id: 'sal', name: 'Salário', date: '2026-07-20', overdue: false };
}

test('DASHBOARD: Até o salário soma o que vence antes do salário e fica antes do expansor', async t => {
  const today = '2026-07-11';
  const page = await _loadDashboard(t, { width: 1440, height: 900 },
    payload => _salaryPayload(payload, today), { now: `${today}T10:00:00` });
  const line = page.locator('#dash-upcoming .sched-salary');
  await line.waitFor();
  // −1000 (atrasado) − 500 (hoje pendente) + 3000 − 40000; o dia 20 fica fora.
  assert.equal(semNbsp(await line.locator('.sched-salary-val').innerText()), '−R$ 385,00');
  assert.equal(await line.locator('.sched-salary-lbl').innerText(), 'Até o salário · 20/07');
  assert.match(await line.locator('.rpt-info').getAttribute('data-tooltip'),
    /Período: até o salário em 20\/07/);
  assert.equal(await line.locator('.sched-salary-parts').count(), 1,
    'o que vence antes do salário mas depois de domingo aparece nos outros');
  assert.match(await line.locator('.sched-salary-parts').innerText(), /nos outros até 19\/07/);
  const order = await page.evaluate(() => [...document.querySelectorAll('#dash-upcoming .dash-agenda-footer > *')]
    .map(el => el.className.split(' ')[0]));
  assert.deepEqual(order, ['sched-salary', 'sched-total'],
    'a linha do salário vem antes do saldo no rodapé');
});

test('DASHBOARD: o corte de domingo também separa o que vence antes do salário; sem salário pendente, some', async t => {
  const today = '2026-07-11';
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    _salaryPayload(payload, today);
    payload.upcoming = payload.upcoming.filter(row => row.date < '2026-07-19');
  }, { now: `${today}T10:00:00` });
  await page.locator('#dash-upcoming .sched-salary').waitFor();
  assert.equal(await page.locator('#dash-upcoming .glist-more').count(), 1);
  assert.equal(await page.locator('#dash-upcoming .dash-agenda-footer .sched-salary').count(), 1);
  assert.equal(await page.locator('#dash-upcoming .dash-agenda-footer .sched-total').count(), 1);
  assert.equal(await page.locator('#dash-upcoming .sched-salary-parts').count(), 1,
    'o reembolso de 13/07 fica depois de domingo');

  const semSalario = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    _salaryPayload(payload, today);
    payload.salary = null;
  }, { now: `${today}T10:00:00` });
  await semSalario.locator('#dash-upcoming .sched-total').waitFor();
  assert.equal(await semSalario.locator('#dash-upcoming .sched-salary').count(), 0,
    'salário já caiu: sem linha');
});

test('DASHBOARD: no WebKit a 390px Até o salário cabe no card', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const today = '2026-07-11';
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: '2026-07',
  }));
  _salaryPayload(payload, today);
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.clock.setFixedTime(`${today}T10:00:00`);
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  const line = page.locator('#dash-upcoming .sched-salary');
  await line.waitFor();
  const m = await line.evaluate(el => {
    const card = /** @type {HTMLElement} */ (el.closest('.card')).getBoundingClientRect();
    const val = /** @type {HTMLElement} */ (el.querySelector('.sched-salary-val')).getBoundingClientRect();
    const lbl = /** @type {HTMLElement} */ (el.querySelector('.sched-salary-lbl')).getBoundingClientRect();
    return { cardRight: card.right, valRight: val.right, sameLine: Math.abs(val.top - lbl.top) < 8,
      scroll: el.scrollWidth - el.clientWidth };
  });
  assert.ok(m.valRight <= m.cardRight, 'o valor não vaza do card');
  assert.ok(m.sameLine, 'rótulo e valor na mesma linha a 390px');
  assert.equal(m.scroll, 0, 'sem estouro horizontal');
});

test('DASHBOARD: sem agendamento pendente o total não é emitido', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    const today = todayISO();
    payload.overdueSchedules = [];
    payload.upcoming = [];
    payload.todaySchedules = [
      { id: 'today-paid', name: 'Pago hoje', date: today, amount: -2000, status: 'paid' },
    ];
  });
  await page.locator('#dash-upcoming .dash-agenda-card').waitFor();
  assert.match(semNbsp(await page.locator('#dash-upcoming').innerText()), /Sem agendamentos pendentes/);
  assert.equal(await page.locator('#dash-upcoming .sched-row').count(), 0, 'pago não aparece');
  assert.equal(await page.locator('#dash-upcoming .sched-total').count(), 0,
    'tudo pago: nada pendente, sem total');
});

// Segurança lê /api/horizonte, que é sempre o retrato de HOJE — reserva e
// "mês à frente" não têm versão daquele mês. Fora do mês corrente o
// quadro inteiro sai da página, em vez de anunciar o número de hoje sob o
// cabeçalho de um mês fechado. Com os retratos de hoje fora, a grade troca de
// forma (`data-scope="past"`): resumo, lançamentos do mês, rosca e Fluxo — em
// qualquer largura.
test('DASHBOARD: mês passado esconde Segurança e Agendamentos — resumo, Fluxo e rosca abrem a página', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/dashboard?*', route => {
    const corrente = ehMesCorrente(route.request().url());
    const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
      isCurrentMonth: corrente,
      currentMonth: todayMonth(),
    }));
    // O backend já zera as âncoras de hoje fora do mês corrente (pagedata.js).
    if (!corrente) {
      payload.upcoming = []; payload.recentTxns = [];
      payload.overdueSchedules = []; payload.todaySchedules = [];
    }
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
  });
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await assert.doesNotReject(page.locator('.dash-safety-card').waitFor());

  await page.click('#dash-btn-prev');
  await assert.doesNotReject(page.locator('.dash-safety-card').waitFor({ state: 'detached' }));
  for (const id of ['#dash-horizonte', '#dash-upcoming']) {
    assert.equal(await page.locator(id).isVisible(), false, `${id} deveria sumir no mês passado`);
  }
  assert.equal(await page.locator('#dash-content').getAttribute('data-scope'), 'past');
  await page.locator('#dash-mes:not([hidden]) #tl-canvas').waitFor();
  const caixas = await page.evaluate(() => Object.fromEntries(
    ['dash-content', 'dash-mes-resumo', 'dash-mes-timeline', 'dash-mes-destino'].map(id => {
      const r = /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect();
      return [id, { x: r.left, y: r.top, w: r.width, bottom: r.bottom }];
    })));
  assert.ok(Math.abs(caixas['dash-mes-resumo'].w - caixas['dash-content'].w) < 2,
    `resumo em largura cheia no mês passado (${caixas['dash-mes-resumo'].w} × ${caixas['dash-content'].w})`);
  assert.ok(Math.abs(caixas['dash-mes-timeline'].y - caixas['dash-mes-destino'].y) < 2
    && caixas['dash-mes-timeline'].x > caixas['dash-mes-destino'].x, 'Despesas | Fluxo lado a lado');
  assert.ok(caixas['dash-mes-resumo'].y < caixas['dash-mes-timeline'].y, 'o resumo fica no topo');

  await page.setViewportSize({ width: 390, height: 844 });
  const ordemMobile = await page.evaluate(() =>
    ['dash-mes-resumo', 'dash-mes-destino', 'dash-today']
      .map(id => /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect().top));
  assert.ok(ordemMobile[0] < ordemMobile[1] && ordemMobile[1] < ordemMobile[2],
    `mobile empilha Resumo · card Despesas | Fluxo · Lançamentos no mês passado (${ordemMobile.join(' · ')})`);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Voltar para hoje traz o quadro de volta.
  await page.click('#dash-btn-today');
  await assert.doesNotReject(page.locator('.dash-safety-card').waitFor());
  assert.equal(await page.locator('#dash-horizonte').isVisible(), true);
});

test('DASHBOARD mobile (390px): descrição do agendamento não quebra no meio da palavra', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, payload => {
    payload.overdueSchedules = [];
    payload.upcoming = [];
    payload.todaySchedules = [
      { id: 's-seguro', name: 'Seguro Veicular', date: todayISO(), amount: -12000, status: 'pending',
        accountName: 'Conta Corrente', accountType: 'checking', category: '🚗 Carro' },
      { id: 's-pgfn', name: 'Renegociação PGFN', date: todayISO(), amount: -50000, status: 'pending' },
    ];
  });
  const linhas = page.locator('#dash-upcoming .sched-row');
  await linhas.first().waitFor();
  for (const nome of ['Seguro Veicular', 'Renegociação PGFN']) {
    const row = linhas.filter({ hasText: nome });
    const quebras = await row.locator('.sched-name-text').evaluate(el => {
      const node = el.firstChild;
      const texto = node.textContent || '';
      const range = document.createRange();
      const out = [];
      let topoAnterior = null;
      for (let i = 0; i < texto.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        if (topoAnterior !== null && Math.abs(r.top - topoAnterior) > 2
          && texto[i - 1] !== ' ' && texto[i] !== ' ') out.push(texto.slice(0, i + 1));
        topoAnterior = r.top;
      }
      return out;
    });
    assert.deepEqual(quebras, [], `${nome}: quebrou no meio da palavra`);
  }
  const seguro = linhas.filter({ hasText: 'Seguro Veicular' });
  // Telefone: conta e categoria acompanham a descrição, só com os dois ícones.
  assert.equal(await seguro.locator('.sched-meta .txn-acct-name').isVisible(), false);
  assert.equal(await seguro.locator('.sched-meta .txn-acct').getAttribute('data-tooltip'), 'Conta Corrente');
  assert.equal(await seguro.locator('.sched-meta .ico-txt').isVisible(), false);
  assert.doesNotMatch(await seguro.locator('.sched-meta').innerText(), /Conta Corrente|Carro/);
  assert.equal(await seguro.locator('.sched-ico').getAttribute('data-tooltip'), '🚗 Carro');
  const valor = await seguro.locator('.sched-val').boundingBox();
  const titulo = await seguro.locator('.sched-name').boundingBox();
  assert.ok(valor.x > titulo.x, 'valor em coluna própria, à direita do título');
});

// WebKit, o motor do iPhone. A 390px a linha volta ao formato compacto — logo e
// emoji sozinhos, sem a segunda faixa textual — e o nome divide a coluna com
// data/conta/categoria. Como o selo de estado ocupa parte da faixa, o nome
// trunca com reticências numa linha em vez de partir a palavra ao meio. O teste
// guarda a PROPRIEDADE — `hyphens: manual`, `white-space: nowrap` e
// `text-overflow: ellipsis` —, que é o que impede "Seguro Veicular"/
// "Renegociação PGFN" de virarem sílabas com hífen. Sem o binário do WebKit o
// teste se declara pulado.
test('DASHBOARD: no WebKit a 390px o nome do agendamento não hifeniza no meio da palavra', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: '2026-07',
  }));
  payload.overdueSchedules = [];
  payload.upcoming = [];
  payload.todaySchedules = [
    { id: 's-1', name: 'Renegociação PGFN', date: '2026-07-25', amount: 60000, status: 'pending' },
  ];
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true,
  });
  const page = await context.newPage();
  await page.clock.setFixedTime('2026-07-25T10:00:00');
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  const name = page.locator('#dash-upcoming .sched-name-text').first();
  await name.waitFor();
  const m = await name.evaluate(el => {
    const cs = /** @type {any} */ (getComputedStyle(el));
    return {
      hyphens: cs.hyphens || cs.webkitHyphens,
      wrap: cs.overflowWrap || cs.wordWrap,
      whiteSpace: cs.whiteSpace,
      textOverflow: cs.textOverflow,
    };
  });
  assert.equal(m.hyphens, 'manual', 'nome com hifenização automática quebra no meio da palavra');
  assert.equal(m.whiteSpace, 'nowrap', 'o nome ocupa uma linha só no formato compacto');
  assert.equal(m.textOverflow, 'ellipsis', 'o excesso vira reticências, nunca uma quebra no meio da palavra');
  assert.equal(m.wrap, 'normal', 'a quebra por palavra fica desligada para não partir o nome');
});

// A compra parcelada já lançada é a mesma linha de Transações: leva o chip de
// parcela nas duas listas do Dashboard, abre os detalhes por toque ou teclado e,
// como a linha não edita, o painel não promete alterar as outras parcelas.
test('DASHBOARD: chip de parcela nas Últimas transações e nos Agendamentos', async t => {
  // Semana fixa de segunda a domingo: o relógio controlado tira a dependência
  // do dia real em que a suíte roda. Nos dias em que +2/+3 já passam do domingo,
  // os lançamentos são puxados para o último dia visível da Agenda para não
  // caírem no expansor recolhido — o corte de sábado/domingo e o fim do mês têm
  // testes próprios logo acima.
  const week = ['2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09',
    '2026-07-10', '2026-07-11', '2026-07-12'];
  const viewports = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
  const cases = week.flatMap(today => viewports.map(viewport => ({ today, viewport })));
  const plusDays = (iso, amount) => {
    const date = new Date(iso + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  };
  const installment = installmentFixture(2);
  for (const { today, viewport } of cases) {
    const daysUntilSunday = (7 - new Date(today + 'T00:00:00Z').getUTCDay()) % 7;
    const dayInAgenda = days => plusDays(today, Math.min(days, daysUntilSunday));
    const mobile = viewport.width < 500;
    const page = await _loadDashboard(t, viewport, payload => {
      payload.overdueSchedules = [];
      payload.todaySchedules = [];
      payload.upcoming = [
        { id: 'parcela', kind: 'future-transaction', name: 'Compra parcelada', date: dayInAgenda(2),
          amount: -17500, accountName: 'Cartão Ouro', accountType: 'creditCard', installment },
        { id: 'comum', name: 'Aluguel', date: dayInAgenda(3), amount: -180000 },
      ];
    }, { now: `${today}T10:00:00`, touch: mobile, transactions: [
      { id: 't-parcela', date: today, description: 'Compra parcelada', amount: -17500, accountName: 'Cartão Ouro', installment },
      { id: 't-comum', date: today, description: 'Café', amount: -1200, accountName: 'Conta B' },
    ] });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    const recent = page.locator('#dash-today .dash-today-row');
    const agenda = page.locator('#dash-upcoming .sched-row');
    await recent.first().waitFor();
    await agenda.first().waitFor();

    const recentParcela = recent.filter({ hasText: 'Compra parcelada' });
    const recentComum = recent.filter({ hasText: 'Café' });
    const agendaParcela = agenda.filter({ hasText: 'Compra parcelada' });
    const agendaComum = agenda.filter({ hasText: 'Aluguel' });
    assert.equal(await recentParcela.locator('.txn-installment-chip').innerText(), '2/3',
      `${viewport.width}px: Últimas transações mostra a parcela`);
    assert.equal(await recentComum.locator('.txn-installment').count(), 0,
      `${viewport.width}px: lançamento comum não ganha chip`);
    assert.equal(await agendaParcela.locator('.txn-installment-chip').innerText(), '2/3',
      `${viewport.width}px: Agendamentos mostra a parcela`);
    assert.equal(await agendaComum.locator('.txn-installment').count(), 0,
      `${viewport.width}px: agendamento comum não ganha chip`);

    // Toque no telefone, teclado no desktop: o painel dos detalhes abre nas duas listas.
    for (const row of [recentParcela, agendaParcela]) {
      const summary = row.locator('.txn-installment > summary');
      const hit = await summary.boundingBox();
      assert.ok(hit && hit.width >= 44 && hit.height >= 44,
        `${viewport.width}px: chip com alvo de toque de 44px`);
      if (mobile) await summary.tap();
      else { await summary.focus(); await page.keyboard.press('Enter'); }
      const panel = row.locator('.txn-installment-panel');
      await panel.waitFor({ state: 'visible' });
      assert.match(await panel.innerText(), /Parcela 2 de 3/);
      assert.doesNotMatch(await panel.innerText(), /altera as/,
        `${viewport.width}px: a linha do Dashboard não promete edição conjunta`);
      await summary.click();
      await panel.waitFor({ state: 'hidden' });
    }

    const overflow = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth - innerWidth,
      rows: [...document.querySelectorAll('#dash-today .dash-today-row, #dash-upcoming .sched-row')]
        .map(row => row.scrollWidth - row.clientWidth),
    }));
    assert.ok(overflow.document <= 1, `${viewport.width}px: página sem rolagem horizontal`);
    assert.ok(overflow.rows.every(extra => extra <= 1),
      `${viewport.width}px: chip não estoura a linha: ${JSON.stringify(overflow.rows)}`);
    if (process.env.DASHBOARD_QA_DIR) {
      await page.locator('#dash-today').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.DASHBOARD_QA_DIR}/dashboard-parcela-${viewport.width}.png`, fullPage: true });
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// O chip de parcela é a última coluna da célula da descrição/nome, como em
// Transações: borda direita fixa entre as linhas com chip e nenhuma coluna
// (data, texto, conta, categoria, valor) muda de lugar por causa do chip.
test('DASHBOARD: chip de parcela alinhado à direita da descrição nas duas listas', async t => {
  const today = '2026-07-06'; // segunda: a semana inteira cabe na Agenda
  const plusDays = (iso, amount) => {
    const date = new Date(iso + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  };
  const installment = installmentFixture(2);
  const names = ['Compra parcelada', 'Notebook parcelado em travessão bem comprido', 'Fone'];
  const despesas = [
    { description: 'Compra parcelada', accountName: 'Cartão Ouro', categoryName: '💻 Tecnologia', installment },
    { description: 'Café', accountName: 'Conta B', categoryName: '🍽️ Restaurantes' },
    { description: 'Notebook parcelado em travessão bem comprido', accountName: 'Cartão Ouro', categoryName: '💻 Tecnologia', installment },
    { description: 'Padaria', accountName: 'Conta B', categoryName: '🛒 Mercado' },
    { description: 'Fone', accountName: 'Cartão Ouro', categoryName: '💻 Tecnologia', installment },
  ];
  const transactions = despesas.map((row, i) => ({
    id: `alinhamento-${i}`, date: today, amount: -(i + 1) * 1234, currency: 'BRL', ...row,
  }));
  const upcoming = [
    { id: 'parcela-1', kind: 'future-transaction', name: names[0], date: plusDays(today, 1),
      amount: -17500, accountName: 'Cartão Ouro', accountType: 'creditCard', categoryName: '💻 Tecnologia', installment },
    { id: 'comum-1', name: 'Aluguel', date: plusDays(today, 1), amount: -180000,
      accountName: 'Conta B', categoryName: '🏠 Moradia' },
    { id: 'parcela-2', kind: 'future-transaction', name: names[1], date: plusDays(today, 2),
      amount: -88000, accountName: 'Cartão Ouro', accountType: 'creditCard', categoryName: '💻 Tecnologia', installment },
    { id: 'comum-2', name: 'Internet', date: plusDays(today, 2), amount: -12000,
      accountName: 'Conta B', categoryName: '🏠 Moradia' },
    { id: 'parcela-3', kind: 'future-transaction', name: names[2], date: plusDays(today, 3),
      amount: -32000, accountName: 'Cartão Ouro', accountType: 'creditCard', categoryName: '💻 Tecnologia', installment },
  ];
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const page = await _loadDashboard(t, viewport, payload => {
      payload.overdueSchedules = [];
      payload.todaySchedules = [];
      payload.upcoming = upcoming;
    }, { now: `${today}T10:00:00`, touch: viewport.width < 500, transactions });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#dash-today .dash-today-row').first().waitFor();
    await page.locator('#dash-upcoming .sched-row').first().waitFor();

    const lists = await page.evaluate(() => {
      const box = el => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, width: r.width };
      };
      const describe = (selector, todayList) => [...document.querySelectorAll(selector)].map(row => {
        const text = row.querySelector(todayList ? '.dash-today-text' : ':is(.sched-name-text, .sched-select)');
        const container = row.querySelector(todayList ? '.dash-today-description' : '.sched-name');
        const chip = row.querySelector('.txn-installment');
        return {
          name: text && text.textContent.trim(),
          hasChip: !!chip,
          date: box(row.querySelector(todayList ? '.dash-today-date' : '.sched-date')),
          text: box(text),
          account: box(row.querySelector(todayList ? '.dash-today-meta .txn-acct' : '.sched-meta .txn-acct, .sched-acct')),
          category: box(row.querySelector(todayList ? '.dash-today-category' : '.sched-ico')),
          meta: box(row.querySelector(todayList ? '.dash-today-meta' : '.sched-meta')),
          amount: box(row.querySelector(todayList ? ':scope > .prv' : '.sched-val')),
          container: box(container),
          chip: box(chip && chip.querySelector('summary')),
        };
      });
      return {
        today: describe('#dash-today .dash-today-row', true),
        agenda: describe('#dash-upcoming .sched-row', false),
        overflow: [...document.querySelectorAll('#dash-today .dash-today-row, #dash-upcoming .sched-row')]
          .map(row => row.scrollWidth - row.clientWidth),
        documentOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    });

    for (const [list, rows] of Object.entries({ today: lists.today, agenda: lists.agenda })) {
      const chips = rows.filter(row => row.hasChip);
      assert.equal(chips.length, 3, `${viewport.width}px ${list}: três linhas com chip`);
      const reference = rows[0];
      // A borda direita do chip é a mesma em todas as linhas: coluna fixa no fim
      // da célula da descrição/nome, não uma margem automática disputada com
      // selos e botões vizinhos.
      for (const row of chips) {
        assert.ok(Math.abs(row.chip.right - chips[0].chip.right) <= 1,
          `${viewport.width}px ${list}: chip fora da coluna (${row.name}: ${row.chip.right} / ${chips[0].chip.right})`);
        assert.ok(Math.abs(row.chip.right - row.container.right) <= 1,
          `${viewport.width}px ${list}: chip não encosta na direita da descrição (${row.name})`);
        assert.ok(row.text.right <= row.chip.x + 1,
          `${viewport.width}px ${list}: o texto invade a coluna do chip (${row.name})`);
        assert.ok(Math.abs(row.chip.y - row.container.y) <= 1,
          `${viewport.width}px ${list}: chip não compartilha o topo da descrição (${row.name})`);
      }
      // Linhas com e sem chip mantêm data, texto, conta, categoria e valor nas
      // mesmas colunas.
      for (const row of rows) {
        for (const slot of ['date', 'text']) {
          assert.ok(Math.abs(row[slot].x - reference[slot].x) <= 1,
            `${viewport.width}px ${list}: ${slot} deslocado por causa do chip (${row.name})`);
        }
        assert.ok(Math.abs(row.amount.right - reference.amount.right) <= 1,
          `${viewport.width}px ${list}: valor fora da coluna (${row.name})`);
        if (viewport.width >= 500) {
          for (const slot of ['account', 'category']) {
            assert.ok(Math.abs(row[slot].x - reference[slot].x) <= 1,
              `${viewport.width}px ${list}: ${slot} deslocado por causa do chip (${row.name})`);
          }
        } else if (row.meta.width > 0) {
          assert.ok(Math.abs(row.meta.x - reference.meta.x) <= 1,
            `${viewport.width}px ${list}: ícones deslocados por causa do chip (${row.name})`);
        }
      }
    }
    assert.ok(lists.overflow.every(extra => extra <= 1),
      `${viewport.width}px: nenhuma linha estoura: ${JSON.stringify(lists.overflow)}`);
    assert.ok(lists.documentOverflow <= 1, `${viewport.width}px: página sem rolagem horizontal`);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
