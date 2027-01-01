'use strict';
require('./_setup');

// Dashboard no navegador: Segurança (crédito, cheque especial, dívida, Reserva e
// Mês à frente) e a ordem das seções na grade.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const { semNbsp, chromiumLaunchOptions } = require('./_web-harness.js');
const { todayMonth } = require('../lib/format-shared.js');
const { _loadDashboard, alertasPayload, abrirSino } = require('./_dashboard-harness.js');

test('SINO: avisa quando o crédito acaba, uma vez, com o destino e o tooltip de hoje', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 }, undefined, {
    now: '2026-10-01T12:00:00',
    alertas: alertasPayload({ creditEnd: { date: '2026-10-12', exhausted: false, disponivel: 240030 } }),
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  await abrirSino(page);
  const alertas = page.locator('#alerts-panel .al-row');
  const aviso = alertas.filter({ hasText: 'Crédito acaba em 12/10' }).first();
  assert.equal(await page.locator('#alerts-panel').getByText(/Crédito acaba em/).count(), 1,
    'o aviso aparece uma única vez');
  assert.match(semNbsp(await aviso.innerText()), /Ver projeção/);
  // Leva à visão de saldo bancário dos 60 dias, onde a linha além do limite está marcada.
  assert.equal(await aviso.getAttribute('href'), '/forecast?conta=bancos#fc-projecao');
  assert.match(await aviso.getAttribute('class'), /al-row--warn/);
  assert.match(await aviso.getAttribute('data-tooltip') || '', /^Data em que o saldo e o cheque especial acabam/);
  assert.equal(await page.locator('#dash-horizonte .dash-safety-alert').count(), 0,
    'o aviso não mora no card de Segurança');
});

test('SINO (390 e 1440): crédito esgotado no cenário que cruza o limite, sem estouro de largura', async t => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await _loadDashboard(t, viewport, undefined, {
      alertas: alertasPayload({ creditEnd: { date: null, exhausted: true, disponivel: 0,
        creditoEsgotadoHoje: true, creditoEsgotaNaJanela: false, primeiraDataEsgotamento: null,
        limiteConsiderado: 240000, motivo: null, cobertura: 'completa' } }),
    });
    await abrirSino(page);
    const aviso = page.locator('#alerts-panel .al-row').filter({ hasText: 'Crédito esgotado' }).first();
    await aviso.waitFor({ state: 'visible' });
    assert.match(semNbsp(await aviso.innerText()), /Crédito esgotado/, `${viewport.width}px`);
    assert.match(semNbsp(await aviso.getAttribute('data-tooltip') || ''), /zerados hoje/,
      `${viewport.width}px: o tooltip explica o esgotamento`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth
      - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `${viewport.width}px sem rolagem horizontal (${overflow}px)`);
  }
});

test('SINO: sem data na janela, sem aviso de crédito acabando', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 }, undefined, {
    alertas: alertasPayload({ creditEnd: { date: null, exhausted: false, disponivel: 999999 } }),
  });
  await page.locator('#alerts-panel .al-hd').waitFor({ state: 'attached' });
  assert.doesNotMatch(await page.locator('#alerts-panel').innerText(), /Crédito acaba|Crédito esgotado/);
  assert.equal(await page.locator('#alerts-panel .al-row').count(), 0);
});

/** Caixas das seções do Dashboard depois que "Este mês" chegou, por nome curto
 * (`timeline`, `horizonte`, `txns`, `calendario`, `destino`, `upcoming`).
 * @param {any} page */
async function _caixasDaGrade(page) {
  await page.locator('#dash-mes:not([hidden]) #tl-canvas').waitFor();
  return page.evaluate(() => Object.fromEntries(
    ['dash-mes-timeline', 'dash-horizonte', 'dash-mes-resumo', 'dash-split',
      'dash-mes-destino', 'dash-today', 'dash-upcoming'].map(id => {
      const r = /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect();
      return [id.replace(/^dash-(mes-)?/, ''),
        { x: r.left, y: r.top, w: r.width, right: r.right, bottom: r.bottom }];
    })));
}

// Limites acionáveis viram uma única chamada para Contas. O Dashboard informa
// quantas contas exigem revisão; instituição, percentual e linha de crédito têm
// casa própria em Contas.

test('Dashboard resume cheque especial resolvido e sinaliza origem stale', async t => {
  const page = await _loadDashboard(t, { width: 1280, height: 900 }, undefined, { alertas: alertasPayload({
    accounts: { onBudget: [{ id: 'cef', name: 'Conta Corrente A', balance: -870000 }], offBudget: [] },
    profiles: {
      cef: {
        actualAccountId: 'cef', kind: 'bank', currency: 'BRL', sourceState: 'stale',
        sourceUpdatedAt: '2026-08-22T10:00:00.000Z', creditCard: null,
        overdraft: { contracted: 1000000, used: 870000, available: 130000,
          unarranged: 0, pct: 870000 / 1000000, tier: 'critico',
          usageEstimated: false, origin: 'pluggy-stale' },
      },
    },
  }) });
  await abrirSino(page);
  const alert = page.locator('#alerts-panel .al-row');
  await alert.waitFor({ state: 'visible' });
  assert.match((await alert.innerText()).replace(/\s+/g, ' ').trim(), /^!\s*Crédito exige atenção · 1 conta\s*Ver contas$/);
  assert.equal(await alert.getAttribute('href'), '/contas');
  assert.match(await alert.getAttribute('data-tooltip') || '', /dados desatualizados/);
  assert.doesNotMatch(await alert.innerText(), /Conta Corrente A|87%/);
  await alert.click();
  await page.waitForURL('**/contas');
  assert.match(page.url(), /\/contas$/);
});

test('Dashboard consolida cartão crítico e omite cartão normal ou flexível', async t => {
  const card = (id, totalLimit, availableLimit, usedLimit, flexible, pct, tier) => ({
    actualAccountId: id, kind: 'credit-card', currency: 'BRL', sourceState: 'current',
    sourceUpdatedAt: '2026-08-24T10:00:00.000Z', overdraft: null,
    creditCard: { totalLimit, availableLimit, usedLimit, flexible,
      customizedLimit: null, lines: [], pct, tier },
  });
  const page = await _loadDashboard(t, { width: 1280, height: 900 }, undefined, { alertas: alertasPayload({
    accounts: {
      onBudget: [
        { id: 'visa', name: 'Visa', balance: -950000 },
        { id: 'normal', name: 'Normal', balance: -400000 },
        { id: 'flex', name: 'Flex', balance: -100000 },
      ], offBudget: [],
    },
    profiles: {
      visa: card('visa', 1000000, 50000, 950000, false, 0.95, 'critico'),
      normal: card('normal', 1000000, 600000, 400000, false, 0.4, 'normal'),
      flex: card('flex', null, 600000, null, true, null, null),
    },
  }) });
  await abrirSino(page);
  const alert = page.locator('#alerts-panel .al-row');
  await alert.waitFor({ state: 'visible' });
  assert.match(await alert.innerText(), /Crédito exige atenção · 1 conta/);
  assert.doesNotMatch(await alert.innerText(), /Visa|Normal|Flex|95%/);
});

// Dívida na renda saiu SOMENTE da exibição do dashboard: o modelo e o payload
// continuam existindo para as outras telas (testes do dashboard-model guardam
// o cálculo).
test('DASHBOARD: Dívida na renda e Patrimônio não são exibidos, mas os dados continuam no payload', async t => {
  const page = await _loadDashboard(t, { width: 1280, height: 900 });
  await page.locator('.dash-safety-card').waitFor();
  const seg = semNbsp(await page.locator('.dash-safety-card').innerText());
  assert.doesNotMatch(seg, /Dívida na renda/);
  assert.doesNotMatch(seg, /Patrimônio/);
  assert.equal(await page.locator('.dash-safety-card .glist-row').count(), 0,
    'o card compacto não usa mais a lista de quatro métricas');
  assert.match(seg, /Reserva/);
  assert.match(seg, /Mês à frente/);
});



// Rotativo acende o alerta mesmo com o limite folgado, e sempre como crítico:
// a fatura do Cartão Visa A venceu em 04/09/2026 com R$ 7.777,00 sem pagar e o
// uso do limite não chega a nenhuma faixa de alerta neste cenário sintético.
test('Sino: fatura atrasada não paga acende o alerta de crédito como crítico', async t => {
  const page = await _loadDashboard(t, { width: 1280, height: 900 }, undefined, {
    now: '2026-09-05T12:00:00',
    alertas: alertasPayload({
      accounts: { onBudget: [{ id: 'visa', name: 'Cartão Visa A', balance: -1620625 }], offBudget: [] },
      profiles: {},
      revolving: { visa: { amount: 777700, dueDate: '2026-09-04' } },
    }),
  });
  assert.match(await page.locator('#alerts-badge').getAttribute('class') || '', /alerts-badge--bad/);
  await abrirSino(page);
  const alert = page.locator('#alerts-panel .al-row');
  await alert.waitFor({ state: 'visible' });
  assert.match((await alert.innerText()).replace(/\s+/g, ' ').trim(), /^!\s*Crédito exige atenção · 1 conta\s*Ver contas$/);
  assert.match(await alert.getAttribute('class') || '', /al-row--bad/);
  const tip = semNbsp(await alert.getAttribute('data-tooltip') || '');
  assert.match(tip, /Cartão Visa A: R\$ 7\.777,00 de fatura atrasada em 04\/09 sem pagar \(rotativo\)/);
});

test('DASHBOARD mobile (390px): ordem é Resumo (com Segurança) · card Despesas | Fluxo · Transações · Agenda', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 });
  const topOf = async id => {
    const box = await page.locator(id).boundingBox();
    assert.ok(box, `${id} sem bounding box`);
    return /** @type {{y:number}} */ (box).y;
  };
  const ids = ['#dash-mes-resumo', '#dash-mes-destino', '#dash-today', '#dash-upcoming'];
  const ys = [];
  for (const id of ids) ys.push(await topOf(id));
  for (let i = 1; i < ids.length; i++) {
    assert.ok(ys[i - 1] < ys[i], `${ids[i - 1]} deveria vir antes de ${ids[i]} no mobile`);
  }
  assert.equal(await page.locator('#dash-txns').count(), 0);
  assert.equal(await page.locator('#dash-horizonte').isVisible(), false, 'Segurança não é card próprio no telefone');
});

/** Mesma linha (topo alinhado) e B à direita de A. @param {any} a @param {any} b */
const _ladoALado = (a, b) => Math.abs(a.y - b.y) < 2 && b.x >= a.right - 1;

/** Alturas (px inteiros) das caixas de cada seletor. @param {any} page @param {string[]} sels */
const _alturas = (page, sels) => page.evaluate(ss => ss.map(s =>
  Math.round(/** @type {Element} */ (document.querySelector(s)).getBoundingClientRect().height)), sels);

test('DASHBOARD desktop (1440px): Resumo | Segurança · Despesas | Fluxo · Transações · Agenda em largura total', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 });
  const c = await _caixasDaGrade(page);
  // Resumo | Segurança abrem a grade nas mesmas colunas de Despesas (~1,2fr) |
  // Fluxo (~1fr), que ficam na linha seguinte.
  assert.ok(_ladoALado(c.resumo, c.horizonte), 'Resumo | Segurança lado a lado');
  assert.ok(c.timeline.y > c.resumo.bottom - 1, 'o Fluxo vem abaixo do resumo');
  assert.ok(_ladoALado(c.destino, c.timeline), 'Despesas | Fluxo lado a lado');
  const razao = c.destino.w / c.timeline.w;
  assert.ok(razao > 1.05 && razao < 1.4, `Despesas ocupa ~1,2/2,2 da linha (${razao.toFixed(2)})`);
  assert.ok(Math.abs(c.resumo.x - c.destino.x) < 2 && Math.abs(c.resumo.right - c.destino.right) < 2,
    'Resumo alinha com Despesas');
  assert.ok(Math.abs(c.horizonte.x - c.timeline.x) < 2 && Math.abs(c.horizonte.right - c.timeline.right) < 2,
    'Segurança alinha com o Fluxo');
  assert.ok(Math.abs(c.resumo.bottom - c.horizonte.bottom) < 2, 'Resumo e Segurança com a mesma altura');
  // Mesma altura: Despesas e Fluxo se esticam à mais alta.
  const estilo = await page.evaluate(() => ({
    hero: getComputedStyle(/** @type {Element} */ (document.querySelector('.dash-split'))).alignItems,
    fluxo: getComputedStyle(/** @type {Element} */ (document.getElementById('dash-mes-timeline'))).alignSelf,
  }));
  assert.equal(estilo.hero, 'stretch', 'as colunas do hero têm a mesma altura');
  assert.ok(Math.abs(c.destino.bottom - c.timeline.bottom) < 2, 'Despesas e Fluxo terminam na mesma linha');
  void estilo.fluxo;
  // Transações e Agenda em linhas próprias, na largura da grade.
  assert.ok(c.today.y >= Math.max(c.split.bottom, c.timeline.bottom) - 1, 'Transações vem depois do hero');
  assert.ok(c.upcoming.y > c.today.bottom - 1, 'Agendamentos vem depois das Transações');
  for (const caixa of [c.today, c.upcoming]) {
    assert.ok(Math.abs(caixa.x - c.split.x) < 2 && Math.abs(caixa.right - c.split.right) < 2,
      'lista em largura total da grade');
  }
});

// A sidebar colapsa de 220 para 52px: a MESMA janela dá duas larguras de
// conteúdo. O degrau da grade inteira é `@container`, então segue o conteúdo;
// as duas situações renderizam a mesma grade.
test('DASHBOARD 1120px: grade inteira com sidebar aberta e recolhida', async t => {
  for (const opts of [{}, { sidebarCollapsed: true }]) {
    const page = await _loadDashboard(t, { width: 1120, height: 900 }, undefined, opts);
    const c = await _caixasDaGrade(page);
    assert.ok(_ladoALado(c.destino, c.timeline),
      `sidebar ${opts.sidebarCollapsed ? 'recolhida' : 'aberta'}: Despesas e Fluxo mantêm a grade`);
    assert.ok(Math.abs(c.upcoming.x - c.split.x) < 2,
      `sidebar ${opts.sidebarCollapsed ? 'recolhida' : 'aberta'}: agenda em largura total`);
    await page.close();
  }
});

// Quatro linhas: Reserva, Mês à frente, Dívida na renda e Patrimônio. O Fôlego
// saiu em v2.197.0 — era patrimônio líquido (descontava empréstimo e parcela
// futura de cartão) e ficava preso em "0,0 meses · exposto".
test('DASHBOARD: Segurança tem duas métricas compactas e cabe no orçamento de altura', async t => {
  {
    const viewport = { width: 1440, height: 900 };
    const page = await _loadDashboard(t, viewport);
    await page.locator('.dash-safety-card .dash-safety-ahead').waitFor({ state: 'visible' });
    const card = page.locator('.dash-safety-card');
    const text = await card.innerText();
    assert.match(text, /SEGURANÇA/i);
    assert.doesNotMatch(text, /Fôlego|exposto|sem margem/);
    assert.match(text, /Reserva/);
    assert.match(text, /Mês à frente/);
    assert.doesNotMatch(text, /Patrimônio/);
    assert.doesNotMatch(text, /Dívida na renda/);
    assert.doesNotMatch(text, /Saldo em contas|Cartões|Constância|Suficiente/);
    assert.equal(await card.locator('.dash-safety-reserve').count(), 1);
    assert.equal(await card.locator('.dash-safety-ahead').count(), 1);
    assert.equal(await card.locator('.dash-safety-link').getAttribute('href'), '/plano');
    const altura = await card.evaluate(el => {
      const ultimo = /** @type {HTMLElement} */ (el.lastElementChild);
      return Math.round(ultimo.getBoundingClientRect().bottom - el.getBoundingClientRect().top
        + parseFloat(getComputedStyle(el).paddingBottom));
    });
    const limit = 360;
    assert.ok(altura <= limit, `${viewport.width}px: Segurança mede ${altura}px, acima de ${limit}px`);
    await page.close();
  }
  // Telefone: as mesmas duas métricas vivem no card do Resumo, atrás do seletor.
  const page = await _loadDashboard(t, { width: 390, height: 844 });
  await page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]').click();
  const pane = page.locator('#dash-mes-resumo .dash-sum-safety');
  const text = await pane.innerText();
  assert.match(text, /Reserva/);
  assert.match(text, /Mês à frente/);
  assert.match(await page.locator('#dash-mes-resumo .dash-sum-title').textContent(), /segurança/i);
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-title a').count(), 0,
    'o título "Segurança" é texto para leitor de tela, sem link focável recortado');
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-title').getAttribute('aria-hidden'), null,
    'o texto continua no nome acessível do painel');
});

// A Reserva explica o próprio cálculo no ícone: saldo da reserva de emergência
// sobre o gasto médio, contra a meta em meses — sem citar o Fôlego que saiu.
test('DASHBOARD: Reserva mostra progresso e explica numerador, denominador e meta no ícone', async t => {
  const page = await _loadDashboard(t, { width: 1280, height: 900 });
  const reserva = page.locator('.dash-safety-reserve');
  await assert.doesNotReject(reserva.waitFor(), 'sem a métrica Reserva no card, este teste não prova nada');
  assert.match(semNbsp(await reserva.locator('.dash-safety-value').innerText()), /R\$ 22\.000,00/);
  assert.equal(await reserva.locator('.dash-sum-months .dash-sum-seg').count(), 6,
    'a barra segmentada substituiu a barra contínua');
  assert.equal(await reserva.locator('.dash-safety-meter').count(), 0);
  assert.equal(await reserva.locator('.dash-safety-meta').count(), 0);
  assert.match(semNbsp(await reserva.locator('.dash-sum-meta').innerText()), /cobre 4,2 de 6 meses/);

  const reservaTip = semNbsp(await reserva.locator('.rpt-info').getAttribute('data-tooltip') || '');
  assert.match(reservaTip, /^Dinheiro guardado para imprevistos/);
  assert.doesNotMatch(reservaTip, /5\.230,00|alvo/, 'sem a conta nem o que já está visível');
  assert.doesNotMatch(reservaTip, /Fôlego/);
});

// ─── Mês à frente (one month ahead) — métrica de Segurança ──────────────────

async function _loadDashboardOma(t, oneMonthAhead, viewport = { width: 1280, height: 900 }) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: todayMonth(),
  }));
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.route('**/api/seguranca', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...fixtures.horizonte, oneMonthAhead }),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await assert.doesNotReject(page.locator('#dash-horizonte .card').first().waitFor({ state: 'attached' }));
  return page;
}

// A métrica nasce no PRIMEIRO render (com "—" e tooltip 'indisponível') e só
// ganha o estado real quando /api/horizonte responde. waitFor na linha não
// espera esse estado — CI lento leria o render intermediário. Este helper
// espera o tooltip pós-apply da linha "Mês à frente" especificamente.
const AHEAD_TIP = 'Compara o dinheiro que havia no começo do mês com o que o mês custa. Entram as '
  + 'despesas já feitas e agendadas; ficam de fora a receita do mês e o gasto não agendado.';

async function _waitOmaTooltip(page, esperado) {
  await assert.doesNotReject(page.waitForFunction(frase => {
    const item = document.querySelector('#dash-horizonte .dash-safety-ahead');
    const tip = item?.querySelector('.rpt-info')?.getAttribute('data-tooltip');
    return !!tip && tip.includes(frase);
  }, esperado));
}

test('DASHBOARD: Mês à frente atingido mostra pill verde no resumo compacto', async t => {
  const page = await _loadDashboardOma(t, {
    coveragePct: 1.14, openingBalance: 2000000, projectedExpenses: 1750000, shortfall: 0,
    achieved: true, hasData: true,
    currentMonthLabel: 'julho de 2026',
  });
  await _waitOmaTooltip(page, 'dinheiro que havia no começo do mês');
  const oma = page.locator('#dash-horizonte .dash-safety-ahead');
  assert.match(await oma.innerHTML(), /dash-safety-ahead-value pos/);
  assert.match(await oma.innerHTML(), /1 mês à frente/);
  const tip = semNbsp(await oma.locator('.rpt-info').getAttribute('data-tooltip') || '');
  assert.equal(tip, AHEAD_TIP, 'só explica: sem valor, percentual nem mês');
  const text = await page.locator('#dash-horizonte').innerText();
  assert.match(text, /Reserva/);
  assert.doesNotMatch(text, /Cartões|Constância|Suficiente/);
});

test('DASHBOARD: cobertura parcial mostra pill âmbar com o que falta (mobile 390px)', async t => {
  const page = await _loadDashboardOma(t, {
    coveragePct: 0.125, openingBalance: 1750000, projectedExpenses: 14000000, shortfall: 12250000,
    achieved: false, hasData: true,
    currentMonthLabel: 'julho de 2026',
  }, { width: 390, height: 844 });
  await _waitOmaTooltip(page, 'dinheiro que havia no começo do mês');
  await page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]').click();
  const oma = page.locator('#dash-mes-resumo .dash-sum-ahead');
  assert.match(await oma.innerHTML(), /dash-sum-val neg/);
  assert.equal((await oma.locator('.dash-sum-kicker').innerText()).trim(), 'Contas do mês sem o dinheiro do dia 1º');
  assert.equal(await oma.locator('.dash-sum-sep').count(), 0, 'sem ponto separador');
  assert.equal(semNbsp(await oma.locator('.dash-sum-val').innerText()).replace(/\s+/g, ' ').trim(), 'Contas do mês sem o dinheiro do dia 1º R$ 122.500,00',
    '"Contas do mês sem o dinheiro do dia 1º" fica na linha do valor, antes do número');
  assert.equal(await oma.locator('.dash-sum-lbl .dash-sum-kicker').count(), 0, 'a linha do rótulo fica só com o nome');
  const box = await oma.locator('.dash-sum-val').boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390, `valor estourou 390px: ${JSON.stringify(box)}`);
});

test('DASHBOARD: caixa inicial ZERO é dado — pill âmbar com o mês inteiro faltando', async t => {
  const page = await _loadDashboardOma(t, {
    coveragePct: 0, openingBalance: 0, projectedExpenses: 1750000, shortfall: 1750000,
    achieved: false, hasData: true,
    currentMonthLabel: 'julho de 2026',
  });
  await _waitOmaTooltip(page, 'dinheiro que havia no começo do mês');
  const oma = page.locator('#dash-horizonte .dash-safety-ahead');
  assert.match(await oma.innerHTML(), /dash-safety-ahead-value neg/);
  assert.match(await oma.innerHTML(), /dash-safety-kicker">Contas do mês sem o dinheiro do dia 1º</);
  assert.match(semNbsp(await oma.locator('.dash-safety-amount').innerText()), /R\$ 17\.500,00/);
  const tip = semNbsp(await oma.locator('.rpt-info').getAttribute('data-tooltip') || '');
  assert.equal(tip, AHEAD_TIP);
});

test('DASHBOARD: caixa inicial NEGATIVO imprime o sinal no tooltip e soma o buraco ao que falta', async t => {
  const page = await _loadDashboardOma(t, {
    coveragePct: -2610102 / 4007073, openingBalance: -2610102, projectedExpenses: 4007073,
    shortfall: 6617175, achieved: false, hasData: true,
    currentMonthLabel: 'agosto de 2026',
  });
  await _waitOmaTooltip(page, 'dinheiro que havia no começo do mês');
  const oma = page.locator('#dash-horizonte .dash-safety-ahead');
  assert.match(await oma.innerHTML(), /dash-safety-kicker">Contas do mês sem o dinheiro do dia 1º</);
  assert.match(semNbsp(await oma.locator('.dash-safety-amount').innerText()), /R\$ 66\.171,75/);
  const tip = semNbsp(await oma.locator('.rpt-info').getAttribute('data-tooltip') || '');
  assert.equal(tip, AHEAD_TIP, 'sem a conta no tooltip');
});

test('DASHBOARD: sem despesa realizada nem agendada, o tooltip explica e não há pill', async t => {
  const page = await _loadDashboardOma(t, {
    coveragePct: null, openingBalance: 2000000, projectedExpenses: 0, shortfall: 0,
    achieved: false, hasData: false,
    currentMonthLabel: 'julho de 2026',
  });
  await _waitOmaTooltip(page, 'dinheiro que havia no começo do mês');
  const oma = page.locator('#dash-horizonte .dash-safety-ahead');
  const html = await oma.innerHTML();
  assert.doesNotMatch(html, /dash-safety-ahead-value (neg|pos)/);
  assert.match(html, /—/);
  const tip = await oma.locator('.rpt-info').getAttribute('data-tooltip');
  assert.equal(tip, AHEAD_TIP + '\nsem despesa realizada nem agendada neste mês');
});

test('DASHBOARD: payload sem oneMonthAhead degrada para "—" com tooltip indisponível', async t => {
  const page = await _loadDashboardOma(t, undefined);
  await _waitOmaTooltip(page, 'Sem dados de cobertura');
  const oma = page.locator('#dash-horizonte .dash-safety-ahead');
  const html = await oma.innerHTML();
  assert.doesNotMatch(html, /dash-safety-ahead-value (neg|pos)/);
  assert.match(html, /—/);
  const tip = await oma.locator('.rpt-info').getAttribute('data-tooltip');
  assert.equal(tip, AHEAD_TIP + '\nSem dados de cobertura para este mês');
});

// Cada linha de Segurança com pergunta e cálculo próprios carrega o ⓘ no
// rótulo — Reserva, "Mês à frente" e "Dívida na renda" (ver "Reserva explica..." acima).
test('DASHBOARD: Mês à frente reúne pergunta e cálculo no próprio ícone', async t => {
  const page = await _loadDashboard(t, { width: 1280, height: 900 });
  const icon = page.locator('#dash-horizonte .dash-safety-ahead .rpt-info').first();
  await assert.doesNotReject(icon.waitFor(), 'ícone ausente em "Mês à frente"');
  assert.match(await icon.getAttribute('data-tooltip') || '', /^Compara o dinheiro que havia no começo do mês/);
  assert.equal(await icon.getAttribute('aria-label'), 'Sobre mês à frente');

  assert.equal(await page.locator('#dash-horizonte .dash-safety-amount[data-tooltip]').count(), 0,
    'valores não duplicam o alvo de tooltip');
  assert.equal(await page.locator('#dash-horizonte .rpt-info').count(), 2,
    'Reserva e Mês à frente têm ícone próprio');
});

// O CARREGAMENTO do Dashboard não busca o mês anterior: o resumo de Segurança é
// uma fotografia atual, enquanto a tendência patrimonial tem casa em Relatórios.
// Depois do desenho, dois aquecimentos buscam o anterior de propósito, cada um
// num setTimeout de 1 s (`warmCache` em web/lib/router.js e `_warmNeighbors` em
// web/lib/page.js). O relógio da página fica parado, então eles não disparam e
// só o carregamento entra na conta, por mais que o desenho demore.
test('DASHBOARD: falha parcial da Segurança mostra erro com tentar de novo', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: todayMonth(),
  }));
  let parcial = true;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.route('**/api/seguranca', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(parcial
      ? { ok: true, incomplete: true, incompleteBlocks: ['reserve'],
        reserve: null, oneMonthAhead: fixtures.horizonte.oneMonthAhead }
      : { ok: true, ...fixtures.horizonte }),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  const erro = page.locator('#dash-horizonte .dash-safety-reserve [data-retry]');
  await assert.doesNotReject(erro.waitFor(), 'o bloco nulo por falha não pode ficar em "—" silencioso');
  assert.match(semNbsp(await page.locator('#dash-horizonte .dash-safety-reserve').innerText()),
    /Não foi possível carregar a Segurança\./);
  assert.match(semNbsp(await erro.innerText()), /Tentar novamente/);

  parcial = false;
  await erro.click();
  await page.waitForFunction(() => {
    const value = document.querySelector('#dash-horizonte .dash-safety-reserve .dash-safety-value');
    return !!value && !value.querySelector('[data-retry]') && /R\$/.test(value.textContent || '');
  });
  assert.match(semNbsp(await page.locator('#dash-horizonte .dash-safety-reserve').innerText()), /R\$/);
  assert.equal(await page.locator('#dash-horizonte .dash-safety-reserve [data-retry]').count(), 0);
});

test('RESUMO 390: falha da Reserva mostra erro na aba Segurança e mantém o Resumo', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 900 }, undefined, {
    horizonte: { ok: true, ...fixtures.horizonte, incomplete: true,
      incompleteBlocks: ['reserve'], reserve: null },
  });
  assert.equal(await page.locator('.dash-sum-tab').count(), 2,
    'o Resumo continua no card, com o seletor Mês | Segurança');
  await page.locator('.dash-sum-tab[data-sum-view="safety"]').click();
  const erro = page.locator('.dash-sum-safety [data-safety-error="reserve"] [data-retry]');
  await assert.doesNotReject(erro.waitFor(), 'o bloco nulo por falha não pode ficar em "—" silencioso');
  assert.match(semNbsp(await page.locator('.dash-sum-safety').innerText()),
    /Não foi possível carregar a Segurança\./);
  assert.match(semNbsp(await erro.innerText()), /Tentar novamente/);
});

test('DASHBOARD: resumo de Segurança não faz fetch do mês anterior', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const curMonth = todayMonth();
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: curMonth,
  }));

  const months = [];
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/api/dashboard?*', route => {
    months.push(new URL(route.request().url()).searchParams.get('month'));
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
  });
  await page.clock.install();
  await page.clock.pauseAt(Date.now());
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  // Os fetches do carregamento saem juntos, antes da resposta que desenha o card.
  await assert.doesNotReject(page.locator('#dash-horizonte .card').first().waitFor());

  assert.ok(months.length >= 1, 'o dashboard fez ao menos um fetch');
  assert.ok(months.every(m => m === curMonth),
    `fetch do mês anterior voltou: ${JSON.stringify(months)}`);
  assert.equal(await page.locator('#dash-horizonte canvas').count(), 0,
    'a tendência patrimonial tem casa em Relatórios, não no Dashboard');
});

// "Tentar novamente" usa `{ once: true }`: se a nova leitura falhar, o botão
// consumido precisa ser remontado — senão a Segurança fica inerte até recarregar.
test('DASHBOARD: retry da Segurança que falha mantém o erro com botão funcional', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: todayMonth(),
  }));
  // O roteiro é por fase, não por número de chamadas: o aquecimento de cache
  // (warmCache/prefetch) pode pedir /api/seguranca em paralelo sem participar
  // do fluxo de retry da tela.
  /** @type {'parcial'|'rede'|'dados'|'ok'} */
  let fase = 'parcial';
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.route('**/api/seguranca', route => {
    if (fase === 'rede') return route.abort('failed');
    if (fase === 'dados') {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'dataFailed' }),
      });
    }
    if (fase === 'ok') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...fixtures.horizonte }) });
    }
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, incomplete: true, incompleteBlocks: ['reserve'],
        reserve: null, oneMonthAhead: fixtures.horizonte.oneMonthAhead }),
    });
  });
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  const bloco = page.locator('#dash-horizonte .dash-safety-reserve');
  const retry = bloco.locator('[data-retry]');
  await retry.waitFor();
  // Falha de rede: o botão consumido dá lugar a um novo, com o mesmo erro.
  fase = 'rede';
  const primeiro = await retry.elementHandle();
  await retry.click();
  await page.waitForFunction(el => el && !el.isConnected, primeiro);
  await retry.waitFor();
  assert.match(semNbsp(await bloco.innerText()), /Não foi possível carregar a Segurança\./);
  // Resposta ok:false: idem.
  fase = 'dados';
  const segundo = await retry.elementHandle();
  await retry.click();
  await page.waitForFunction(el => el && !el.isConnected, segundo);
  await retry.waitFor();
  assert.match(semNbsp(await bloco.innerText()), /Não foi possível carregar a Segurança\./);
  // A leitura seguinte funciona e desfaz o erro.
  fase = 'ok';
  await retry.click();
  await page.waitForFunction(() => {
    const value = document.querySelector('#dash-horizonte .dash-safety-reserve .dash-safety-value');
    return !!value && !value.querySelector('[data-retry]') && /R\$/.test(value.textContent || '');
  });
  assert.equal(await retry.count(), 0);
});

test('RESUMO 390: retry da Segurança que falha mantém o erro com botão funcional', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: todayMonth(),
  }));
  // Fase em vez de contador: o prefetch do aquecimento pode ler /api/seguranca
  // em paralelo e não pode deslocar as respostas do retry.
  /** @type {'parcial'|'rede'|'ok'} */
  let fase = 'parcial';
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.route('**/api/seguranca', route => {
    if (fase === 'rede') return route.abort('failed');
    if (fase === 'ok') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...fixtures.horizonte }) });
    }
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, incomplete: true, incompleteBlocks: ['reserve'],
        reserve: null, oneMonthAhead: fixtures.horizonte.oneMonthAhead }),
    });
  });
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('.dash-sum-tab[data-sum-view="safety"]').click();
  const bloco = page.locator('.dash-sum-safety [data-safety-error="reserve"]');
  const retry = bloco.locator('[data-retry]');
  await retry.waitFor();
  fase = 'rede';
  const primeiro = await retry.elementHandle();
  await retry.click();
  await page.waitForFunction(el => el && !el.isConnected, primeiro);
  await retry.waitFor();
  assert.match(semNbsp(await bloco.innerText()), /Não foi possível carregar a Segurança\./);
  fase = 'ok';
  await retry.click();
  await page.waitForFunction(() => {
    const value = document.querySelector('.dash-sum-safety .dash-sum-res .dash-sum-val');
    return !!value && !value.querySelector('[data-retry]') && /R\$/.test(value.textContent || '');
  });
});
