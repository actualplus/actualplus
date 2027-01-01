'use strict';
require('./_setup');

// Dashboard no navegador: superfície dos cards, "Este mês", troca de mês, 320px e o
// resumo do fluxo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const { DEMO_NOW, semNbsp, chromiumLaunchOptions } = require('./_web-harness.js');
const { todayMonth, todayISO, prevMonth } = require('../lib/format-shared.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { _loadDashboard } = require('./_dashboard-harness.js');
const { erroInterrompido } = require('./_rota-interrompida.js');

test('DASHBOARD: Segurança compacta mantém valores tabulares e superfície única', async t => {
  for (const width of [1440, 390]) {
    const page = await _loadDashboard(t, { width, height: 900 });
    await page.locator('.dash-safety-card').waitFor({ state: 'attached' });
    const styles = await page.evaluate(() => ({
      numerics: Array.from(document.querySelectorAll('.dash-safety-value, .dash-safety-amount, .dash-sum-meta'))
        .map(el => getComputedStyle(el).fontVariantNumeric),
      reserveBg: getComputedStyle(document.querySelector('.dash-safety-reserve')).backgroundColor,
      cardBg: getComputedStyle(document.querySelector('.dash-safety-card')).backgroundColor,
    }));
    assert.ok(styles.numerics.every(v => v.includes('tabular-nums')), 'valores monetários alinham por dígito');
    assert.equal(styles.reserveBg, 'rgba(0, 0, 0, 0)', 'a Reserva não cria um segundo quadro dentro do card');
    assert.notEqual(styles.cardBg, 'rgba(0, 0, 0, 0)', 'o card mantém a superfície do produto');
    await page.close();
  }
});

test('DASHBOARD: o vão entre cards é o gap da grade, sem margem própria somando a ele', async t => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const page = await _loadDashboard(t, viewport);
    const telefone = viewport.width < 760;
    // Telefone: Despesas e Fluxo são o card único `#dash-hub`.
    for (const sel of ['#dash-upcoming .card', '#dash-today .card',
      '#dash-mes-resumo > .card', '#dash-mes-destino > .card', telefone ? '#dash-hub-tabs' : '#dash-mes-timeline > .card']) {
      await page.locator(sel).first().waitFor();
    }
    await page.locator('#dash-horizonte .card').first().waitFor({ state: 'attached' });
    const medidas = await page.evaluate(width => {
      const gap = parseFloat(getComputedStyle(/** @type {Element} */ (document.getElementById('dash-content'))).rowGap);
      const caixa = sel => /** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect();
      // Telefone: um só vão entre os cards na ordem ação primeiro. Desktop:
      // Resumo | Segurança → Despesas | Fluxo → listas.
      const pares = width < 760
        ? [['#dash-mes-resumo > .card', '#dash-hub'],
          ['#dash-hub', '#dash-today .card'],
          ['#dash-today .card', '#dash-upcoming .card']]
        : [['#dash-mes-resumo > .card', '#dash-mes-destino > .card'],
          ['#dash-horizonte .card', '#dash-mes-timeline > .card'],
          ['.dash-split', '#dash-today .card'],
          ['#dash-today .card', '#dash-upcoming .card']];
      return {
        gap,
        vaos: pares.map(([a, b]) => ({ par: `${a} → ${b}`, vao: +(caixa(b).top - caixa(a).bottom).toFixed(1) })),
      };
    }, viewport.width);
    for (const { par, vao } of medidas.vaos) {
      assert.equal(vao, medidas.gap,
        `${viewport.width}px: ${par} tem ${vao}px de vão, e o gap da grade é ${medidas.gap}px — `
        + 'alguma margem de card voltou a somar ao gap');
    }
  }
});

test('DASHBOARD: os cards têm a mesma borda interna de texto', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 });
  await assert.doesNotReject(page.locator('#dash-upcoming .upc-hd').waitFor());
  await assert.doesNotReject(page.locator('#dash-hub-tabs').waitFor());
  const bordas = await page.evaluate(() => {
    const esq = sel => {
      const el = document.querySelector(sel);
      return el ? +el.getBoundingClientRect().left.toFixed(1) : null;
    };
    return {
      resumo:       esq('#dash-mes-resumo .dash-card-hd .rpt-title'),
      agendamentos: esq('#dash-upcoming .upc-hd'),
      cardUnico:    esq('#dash-hub-tabs'),
    };
  });
  const valores = Object.values(bordas).filter(v => v !== null);
  assert.equal(valores.length, 3, `esperava as 3 bordas medidas, veio ${JSON.stringify(bordas)}`);
  assert.equal(new Set(valores).size, 1,
    `os cards do Dashboard começam o texto em x diferentes: ${JSON.stringify(bordas)}`);
});

test('DASHBOARD: cards internos do hub ficam planos e o conteúdo respira 16px no telefone', async t => {
  const VISTAS = {
    expenses: { painel: '#dash-mes-destino > .card', conteudo: ['.destino-donut-layout', '.destino-bridge'] },
    flow:     { painel: '#dash-mes-timeline > .card', conteudo: ['.tl-balances', '.tl-legend'] },
    calendar: { painel: '#dash-mes-calendario > .card', conteudo: ['.rcal-legend', '.rcal'] },
  };
  for (const width of [390, 360]) {
    const page = await _loadDashboard(t, { width, height: 844 });
    for (const [vista, cfg] of Object.entries(VISTAS)) {
      await page.locator(`.dash-hub-tab[data-hub-view="${vista}"]`).click();
      await page.locator(cfg.painel).waitFor({ state: 'visible' });
      const m = await page.evaluate(({ painel: psel, conteudo }) => {
        const hub = /** @type {HTMLElement} */ (document.querySelector('#dash-hub'));
        const cs = getComputedStyle(hub);
        const h = hub.getBoundingClientRect();
        // Borda interna do card único: o respiro é medido contra ela, não
        // contra o padding, para o número ser o que se vê na tela.
        const dentro = {
          left: h.left + parseFloat(cs.borderLeftWidth),
          right: h.right - parseFloat(cs.borderRightWidth),
          top: h.top + parseFloat(cs.borderTopWidth),
          bottom: h.bottom - parseFloat(cs.borderBottomWidth),
        };
        const painel = /** @type {HTMLElement} */ (document.querySelector(psel));
        const pcs = getComputedStyle(painel);
        const abas = /** @type {HTMLElement} */ (document.querySelector('#dash-hub-tabs')).getBoundingClientRect();
        return {
          fundo: pcs.backgroundColor,
          sombra: pcs.boxShadow,
          abas: {
            esq: +(abas.left - dentro.left).toFixed(1),
            dir: +(dentro.right - abas.right).toFixed(1),
            topo: +(abas.top - dentro.top).toFixed(1),
          },
          conteudo: conteudo.map(sel => {
            const el = painel.querySelector(sel);
            if (!el) return { sel, ausente: true, esq: null, dir: null, baixo: null };
            const r = el.getBoundingClientRect();
            return {
              sel,
              esq: +(r.left - dentro.left).toFixed(1),
              dir: +(dentro.right - r.right).toFixed(1),
              baixo: +(dentro.bottom - r.bottom).toFixed(1),
            };
          }),
        };
      }, cfg);
      assert.equal(m.fundo, 'rgba(0, 0, 0, 0)',
        `${width}px ${vista}: o card interno voltou a pintar fundo (painel dentro do card)`);
      assert.equal(m.sombra, 'none', `${width}px ${vista}: o card interno voltou a projetar sombra`);
      assert.ok(m.abas.esq >= 16 && m.abas.dir >= 16 && m.abas.topo >= 16,
        `${width}px ${vista}: seletor de abas a ${JSON.stringify(m.abas)} da borda do card`);
      for (const item of m.conteudo) {
        assert.ok(!item.ausente, `${width}px ${vista}: ${item.sel} não foi encontrado`);
        for (const [lado, v] of [['esquerda', item.esq], ['direita', item.dir], ['baixo', item.baixo]]) {
          assert.ok(/** @type {number} */ (v) >= 16,
            `${width}px ${vista}: ${item.sel} a ${v}px da borda ${lado} (mínimo 16)`);
        }
      }
    }
    await page.close();
  }
});

// A folga é um número só; o tooltip da manchete é onde a conta fica dizível:
// cada parcela que saiu do saldo bancário e, em uma linha, o que não entra.
test('DASHBOARD: o tooltip da manchete decompõe a folga e diz o que não entra', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(async () => {
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  /** @param {(payload: any) => void} mutate */
  const tipCom = async mutate => {
    const payload = /** @type {any} */ (structuredClone(buildDashboardFixturePayload(
      fixtures.dashboard, fixtures.dashboardExtras, { isCurrentMonth: true, currentMonth: DEMO_NOW.slice(0, 7) })));
    mutate(payload);
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.clock.setFixedTime(DEMO_NOW);
    await page.route('**/api/dashboard?*', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(payload),
    }));
    await page.goto(`http://127.0.0.1:${port}/dashboard`);
    const val = page.locator('.phead-val[data-tooltip]');
    await val.first().waitFor();
    const tip = semNbsp(await val.first().getAttribute('data-tooltip'));
    await context.close();
    return tip;
  };
  const base = await tipCom(() => {});
  const linhasBase = semNbsp(base).split('\n');
  assert.equal(linhasBase[0], 'Até 19/06 · salário em 20/06');
  assert.ok(linhasBase.includes('Saldo bancário R$ 4.560,70'));
  assert.ok(linhasBase.includes('− Agendamentos R$ 1.800,00'));
  assert.ok(linhasBase.includes('− Essenciais estimados R$ 600,00'));
  assert.ok(linhasBase.includes('Folga R$ 2.160,70'));
  assert.ok(linhasBase.includes('Teto diário: R$ 270,08 (R$ 2.160,70 ÷ 8 dias)'));
  assert.equal(linhasBase.at(-1), 'Fora da conta: receitas futuras');
  assert.ok(!base.includes('\n\n'), 'tooltip compacto, sem blocos em branco');
  // Parcela zerada não imprime linha morta; a que existe aparece com o valor.
  assert.doesNotMatch(base, /Faturas de cartão|Aportes|Margem de segurança|Base:/);
  const cheio = await tipCom(p => Object.assign(p.dailyBudget.components,
    { bills: 30000, aportes: 20000, margin: 15000, essentials: null, undatedCards: 1 }));
  const linhas = semNbsp(cheio).split('\n');
  assert.ok(linhas.includes('− Faturas de cartão R$ 300,00'));
  assert.ok(linhas.includes('− Aportes R$ 200,00'));
  assert.ok(linhas.includes('− Margem de segurança: R$ 150,00'));
  assert.ok(linhas.includes('Essenciais sem agendamento não projetados; a folga real pode ser menor'));
  assert.ok(linhas.includes('Cartão sem data de fatura fora da conta; a folga real pode ser menor'));
  assert.doesNotMatch(cheio, /não definida|− −R\$/);
});

// ─── "Este mês" no Dashboard (blocos migrados de Relatórios · web/mes.js) ─────

test('DASHBOARD: "Este mês" renderiza fluxo, calendário e destino', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: todayMonth(),
  }));

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  t.after(async () => {
    await page.context().close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.route('**/api/mes?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);

  await page.locator('#dash-content').waitFor({ state: 'visible' });

  // Os três blocos de "Este mês".
  await page.locator('#dash-mes-destino .destino-leg').first().waitFor();
  assert.equal(await page.locator('#dash-mes-timeline canvas#tl-canvas').count(), 1,
    'o canvas do Fluxo existe e é único');
  // Calendário é a segunda aba do card de Fluxo: montado, mas só visível ao alternar.
  await page.locator('#dash-mes-calendario .tl-title').getByText('Calendário', { exact: true }).waitFor({ state: 'attached' });

  // Os três blocos do mês deixaram de estar hidden; o wrapper também contém
  // Segurança e por isso nunca é escondido como um todo.
  for (const id of ['dash-mes-destino', 'dash-mes-timeline', 'dash-mes-calendario']) {
    assert.equal(await page.locator(`#${id}`).getAttribute('hidden'), null);
  }
});

// Mobile: ação primeiro — Resumo · Últimas transações ·
// Agendamentos · Despesas por grupo · Fluxo · Segurança. A ordem visual sai
// das áreas da grade de coluna única (web/app.css); o DOM não muda e a
// tabulação continua na ordem do markup.
test('DASHBOARD mobile (390px): ordem visual é Resumo (com Segurança) · card Despesas | Fluxo · Transações · Agenda', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: todayMonth(),
  }));

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(async () => {
    await page.context().close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.route('**/api/mes?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-mes-destino .destino-leg').first().waitFor();

  const domOrder = await page.locator('#dash-content > *, #mes-views > *').evaluateAll(elements =>
    elements.map(element => element.id).filter(Boolean));
  const expected = ['dash-split', 'dash-today', 'dash-upcoming'];
  assert.deepEqual(domOrder.filter(id => expected.includes(id)), expected,
    'a ordem do DOM permanece estável (é a ordem de tabulação)');
  assert.equal(await page.locator('#dash-split > :first-child').getAttribute('id'), 'dash-mes-resumo',
    'o Resumo é o primeiro bloco do split (Resumo · Segurança · Despesas · Fluxo na tabulação)');

  const topOf = async id => {
    const box = await page.locator(id).boundingBox();
    assert.ok(box, `${id} sem bounding box`);
    return /** @type {{y:number}} */ (box).y;
  };
  const y = {
    cabecalho:   await topOf('#dash-head'),
    resumo:      await topOf('#dash-mes-resumo'),
    hoje:        await topOf('#dash-today'),
    upcoming:    await topOf('#dash-upcoming'),
    destino:     await topOf('#dash-mes-destino'),
  };
  assert.ok(y.cabecalho < y.resumo, 'o Resumo abre o corpo, logo abaixo do cabeçalho');
  assert.equal(await page.locator('#dash-alertas').count(), 0, 'o card de Alertas saiu: o sino da topbar o substituiu');
  assert.ok(y.resumo < y.destino, 'o resumo vem antes da rosca');
  assert.ok(y.destino < y.hoje, 'o card integrado vem antes das Últimas transações');
  assert.ok(y.hoje < y.upcoming, 'Últimas transações vêm antes dos Agendamentos');
  assert.equal(await page.locator('#dash-horizonte').isVisible(), false,
    'a Segurança não é mais um card próprio no telefone');
});

// A ordem visual muda só no telefone e respeita os recortes de mês: no passado
// ficam resumo, lançamentos, rosca e Fluxo; no futuro, Fluxo e agenda. No
// desktop Resumo | Segurança ficam na linha de cima e Despesas | Fluxo embaixo.
test('DASHBOARD: ordem ação primeiro no telefone em mês atual, passado e futuro; desktop intacto', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: '2026-07',
  }));
  const futuroPayload = { ok: true, regime: 'future',
    scheduled: { income: 900000, expense: 17500, technical: 0, net: 882500 }, upcoming: [] };
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(async () => {
    await page.context().close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  await page.clock.setFixedTime('2026-07-11T12:00:00');
  await page.route('**/api/dashboard?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(mes === '2026-08' ? futuroPayload : { ...payload, isCurrentMonth: !mes || mes === '2026-07' }),
    });
  });
  await page.route('**/api/mes?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  const topOf = async id => page.locator(id).evaluate(el => el.getBoundingClientRect().top);
  const bottomOf = async id => page.locator(id).evaluate(el => el.getBoundingClientRect().bottom);

  // No telefone as setas ‹ › dão lugar ao swipe; o handler é o mesmo botão.
  const navegar = id => page.evaluate(id => /** @type {HTMLElement} */ (document.getElementById(id)).click(), id);

  await page.locator('#dash-mes-destino .destino-leg').first().waitFor();
  assert.ok(await topOf('#dash-mes-destino') < await topOf('#dash-today'), 'atual: rosca antes de hoje');
  assert.ok(await topOf('#dash-mes-destino') < await topOf('#dash-upcoming'), 'atual: Agendamentos fecham a página');

  await navegar('dash-btn-prev');
  await page.locator('#dash-content[data-scope="past"]').waitFor();
  await page.locator('#dash-horizonte').waitFor({ state: 'hidden' });
  await page.locator('#dash-mes-destino .destino-leg').first().waitFor();
  const passado = {
    resumo:   await topOf('#dash-mes-resumo'),
    hoje:     await topOf('#dash-today'),
    destino:  await topOf('#dash-mes-destino'),
  };
  assert.ok(passado.resumo < passado.destino, 'passado: resumo antes da rosca');
  assert.ok(passado.destino < passado.hoje, 'passado: rosca antes dos lançamentos do mês');
  for (const id of ['#dash-upcoming', '#dash-horizonte']) {
    assert.equal(await page.locator(id).isVisible(), false, `${id} some no mês passado`);
  }

  await navegar('dash-btn-today');
  await page.locator('#dash-content[data-scope="current"]').waitFor();
  await page.waitForFunction(() => {
    const next = /** @type {HTMLButtonElement|null} */ (document.querySelector('#dash-btn-next'));
    return !!next && !next.disabled;
  });
  await navegar('dash-btn-next');
  await page.locator('#dash-content[data-scope="future"]').waitFor();
  await page.locator('#dash-mes-timeline canvas').waitFor();
  const futuro = { fluxo: await topOf('#dash-mes-timeline'), agenda: await topOf('#dash-upcoming') };
  assert.ok(futuro.fluxo < futuro.agenda, 'futuro: Fluxo antes dos Agendamentos');
  for (const id of ['#dash-mes-destino', '#dash-horizonte']) {
    assert.equal(await page.locator(id).isVisible(), false, `${id} some no mês futuro`);
  }

  // Controle: ≥ 760px de conteúdo volta a grade do desktop — Despesas e Fluxo
  // na mesma linha, Resumo | Segurança acima delas.
  await navegar('dash-btn-today');
  await page.locator('#dash-content[data-scope="current"]').waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => {
    const split = document.querySelector('.dash-split');
    return split && getComputedStyle(split).display !== 'contents';
  });
  const desktop = {
    destino:  await topOf('#dash-mes-destino'),
    fluxo:    await topOf('#dash-mes-timeline'),
    seguranca: await topOf('#dash-horizonte'),
    resumo:   await topOf('#dash-mes-resumo'),
    resumoFim: await bottomOf('#dash-mes-resumo'),
    segurancaFim: await bottomOf('#dash-horizonte'),
    destinoFim:  await bottomOf('#dash-mes-destino'),
    fluxoFim:    await bottomOf('#dash-mes-timeline'),
  };
  assert.ok(Math.abs(desktop.destino - desktop.fluxo) < 2, 'desktop: Despesas e Fluxo na mesma linha');
  assert.ok(Math.abs(desktop.resumo - desktop.seguranca) < 2, 'desktop: Resumo e Segurança na mesma linha');
  assert.ok(Math.abs(desktop.resumoFim - desktop.segurancaFim) < 2, 'desktop: Resumo e Segurança com a mesma altura');
  assert.ok(desktop.resumoFim <= Math.min(desktop.destino, desktop.fluxo) + 1,
    'desktop: Resumo | Segurança acima de Despesas | Fluxo');
});

// Achado de revisão automatizada no PR: sem esconder ANTES do fetch do mês
// novo, uma resposta lenta (ou que falha) deixava a análise do mês anterior
// visível sob o cabeçalho do mês corrente.
test('DASHBOARD: troca de mês esconde "Este mês" do mês anterior antes de mostrar o do mês novo', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const payloadFor = mes => buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: mes === todayMonth(), currentMonth: todayMonth(),
  });

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  t.after(async () => {
    await page.context().close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  await page.route('**/api/dashboard?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payloadFor(mes)) });
  });

  /** @type {(() => void) | null} */
  let liberarSegundaChamada = null;
  // Segura TODA chamada do mês anterior, em qualquer ordem: o prefetch de
  // vizinhos pode buscá-lo antes do clique, e a segunda chamada nem sempre é a
  // que o teste espera. As do mês corrente seguem normais.
  const mesAnterior = prevMonth(todayMonth());
  /** @type {any[]} */
  const seguradas = [];
  await page.route('**/api/mes?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    if (mes === mesAnterior) {
      seguradas.push(route);
      liberarSegundaChamada = () => {
        for (const pendente of seguradas.splice(0)) {
          pendente.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios) });
        }
      };
      return;
    }
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios) });
  });

  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-mes-destino .destino-leg').first().waitFor();
  for (const id of ['dash-mes-destino', 'dash-mes-timeline', 'dash-mes-calendario']) {
    assert.equal(await page.locator(`#${id}`).getAttribute('hidden'), null);
  }

  await page.click('#dash-btn-prev');
  await assert.doesNotReject(page.waitForFunction(() =>
    ['dash-mes-destino', 'dash-mes-timeline', 'dash-mes-calendario']
      .every(id => document.getElementById(id)?.hidden === true), null, { timeout: 3000 }),
  'a análise do mês anterior continuou visível enquanto a do mês novo ainda carregava');

  assert.ok(liberarSegundaChamada, 'a segunda chamada de /api/mes deveria ter sido segurada');
  liberarSegundaChamada();
  await page.waitForFunction(() =>
    ['dash-mes-destino', 'dash-mes-timeline', 'dash-mes-calendario']
      .every(id => document.getElementById(id)?.hidden === false));
  await page.locator('#dash-mes-destino .destino-leg').first().waitFor();
});

test('DASHBOARD: agenda mostra o ícone do aporte; categoria técnica (category: null) fica sem ícone', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: todayMonth(),
  }));
  // Backend (_buildAgenda) já decide: do grupo Xfers só o aporte chega com categoria.
  payload.todaySchedules = [
    { id: 'apt', name: 'Aporte Reserva', date: '2026-07-02', amount: -90000, status: 'pending', category: '🐷 Reserva' },
    { id: 'cap', name: 'Capital do empréstimo', date: '2026-07-02', amount: -50000, status: 'pending', category: null },
    { id: 'luz', name: 'Conta de luz', date: '2026-07-02', amount: -15000, status: 'pending', category: '💡 Energia' },
  ];
  payload.overdueSchedules = [];

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  t.after(async () => {
    await page.context().close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);

  const aporteRow  = page.locator('#dash-upcoming .sched-row', { hasText: 'Aporte Reserva' });
  const capitalRow = page.locator('#dash-upcoming .sched-row', { hasText: 'Capital do empréstimo' });
  const luzRow     = page.locator('#dash-upcoming .sched-row', { hasText: 'Conta de luz' });
  await aporteRow.waitFor();
  assert.match(await aporteRow.locator('.sched-ico').innerText(), /🐷/,
    'aporte configurado exibe o emoji da categoria');
  assert.equal(await aporteRow.locator('.sched-ico').getAttribute('data-tooltip'), '🐷 Reserva');
  assert.equal((await capitalRow.locator('.sched-ico').innerText()).trim(), '',
    'categoria técnica não pode exibir ícone');
  assert.match(await luzRow.locator('.sched-ico').innerText(), /💡/,
    'categoria comum continua com o emoji');
});

// Ordem de carregamento = ordem de exibição: no instante em que #dash-content
// deixa de estar hidden, os três blocos do TOPO (Destino/Fluxo/Calendário) já
// estão montados. Sem o reveal esperar o /api/mes (em voo desde o init), o topo
// era pintado depois de Últimas/Agendamentos e "pipocava" por cima.
test('DASHBOARD: o topo já está montado no instante do reveal (sem pop-in)', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const payload = buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: '2026-07',
  });

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(async () => {
    await page.context().close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  // O /api/mes responde na hora: o reveal deve esperá-lo e pintar tudo junto.
  await page.route('**/api/mes?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios),
  }));

  // O MutationObserver dispara no fim do task que revelou o conteúdo — depois
  // do MesView.render síncrono do mesmo task, mas antes de qualquer fetch que
  // só chegaria num task futuro. É o instante do reveal.
  await page.addInitScript(() => {
    /** @type {any} */ (window).__revealSnapshot = null;
    new MutationObserver(() => {
      const content = document.getElementById('dash-content');
      if (!content || content.hidden || /** @type {any} */ (window).__revealSnapshot) return;
      const montado = id => {
        const el = document.getElementById(id);
        return !!(el && !el.hidden && el.children.length > 0);
      };
      /** @type {any} */ (window).__revealSnapshot = {
        destino: montado('dash-mes-destino'),
        timeline: montado('dash-mes-timeline'),
        calendario: montado('dash-mes-calendario'),
      };
    }).observe(document, { attributes: true, subtree: true, attributeFilter: ['hidden'] });
  });

  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-mes-destino .card').first().waitFor();
  const snap = await page.evaluate(() => /** @type {any} */ (window).__revealSnapshot);
  assert.deepEqual(snap, { destino: true, timeline: true, calendario: true },
    'algum bloco do topo só apareceu depois do reveal');
});

test('DASHBOARD 320px: valores, nomes longos e legenda do grupo sobrevivem ao espaçamento de texto', async t => {
  const page = await _loadDashboard(t, { width: 320, height: 740 }, payload => {
    payload.todaySchedules = [{ id: 'long', name: 'Condomínio Residencial Parque das Árvores', date: todayISO(), amount: -128900, status: 'paid', accountName: 'Conta Corrente', accountType: 'checking' }];
    payload.recentTxns = [{ date: todayISO(), description: 'Pagamento Condomínio Residencial Parque das Árvores', amount: -128900, accountName: 'Conta Corrente', categoryName: '🏠 Moradia' }];
  });
  await page.locator('.destino-seg').first().waitFor();
  const name = await page.locator('#dash-upcoming .sched-name-text').first().boundingBox();
  assert.ok(name.width > 60, 'no card ultraestreito o nome mantém largura legível');
  await page.addStyleTag({ content: '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}' });
  const clipped = await page.locator('.destino-hd-val,#dash-head .phead-val').evaluateAll(elements => elements.filter(e => e.scrollWidth > e.clientWidth).map(e => e.className));
  assert.deepEqual(clipped, [], 'nenhum dígito financeiro é cortado');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const rows = await page.locator('.destino-leg-lbl').evaluateAll(elements => elements.map(e => e.getBoundingClientRect().width));
  assert.ok(rows.length > 0 && rows.every(width => width > 40), 'o nome do grupo mantém largura legível');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

test('DASHBOARD: a aba e o gráfico se chamam Saldo; o Sankey continua Fluxo do dinheiro', async t => {
  for (const width of [360, 390, 1440]) {
    const page = await _loadDashboard(t, { width, height: width === 1440 ? 1000 : 844 });
    if (width < 760) await page.locator('.dash-hub-tab[data-hub-view="flow"]').click();
    await page.locator('#dash-mes-timeline .tl-title').waitFor({ state: 'attached' });
    // O Sankey vive no card de Despesas (alternador Grupos | Fluxo); o próprio
    // desenho só existe depois do /api/mes, o mesmo instante do antigo card.
    await page.waitForFunction(() => !!document.querySelector('#dash-mes-destino .mf-svg'));
    const rotulos = await page.evaluate(() => {
      const texto = sel => document.querySelector(sel)?.textContent?.trim() || '';
      const abas = [...document.querySelectorAll('.dash-hub-tab')];
      return {
        aba: texto('.dash-hub-tab[data-hub-view="flow"]'),
        grafico: texto('#dash-mes-timeline .tl-title'),
        calendario: texto('#dash-mes-calendario .tl-title'),
        sankey: texto('#dash-mes-destino .dash-dest-title--flow'),
        topos: abas.map(aba => Math.round(aba.getBoundingClientRect().top)),
        visiveis: abas.filter(aba => /** @type {HTMLElement} */ (aba).offsetParent !== null).length,
      };
    });
    assert.equal(rotulos.aba, 'Saldo', `${width}px: aba do card`);
    assert.equal(rotulos.grafico, 'Saldo', `${width}px: título do gráfico de saldo`);
    assert.equal(rotulos.calendario, 'Calendário', `${width}px: o card do calendário não herdou o título do saldo`);
    assert.equal(rotulos.sankey, 'Fluxo do dinheiro', `${width}px: o Sankey mantém o nome`);
    assert.notEqual(rotulos.aba, rotulos.sankey, `${width}px: aba e Sankey com o mesmo nome`);
    assert.notEqual(rotulos.grafico, rotulos.sankey, `${width}px: gráfico e Sankey com o mesmo nome`);
    if (width === 360) {
      assert.ok(rotulos.visiveis > 0, '360px: a barra de abas está à vista');
      assert.equal(new Set(rotulos.topos).size, 1, `360px: a barra de abas quebrou linha (${rotulos.topos.join(', ')})`);
    }
    await page.close();
  }
});

test('DASHBOARD: o Fluxo não tem popover de resultado a 390 e a 1440', async t => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 1000 }]) {
    const page = await _loadDashboard(t, viewport);
    await page.locator('#dash-mes-timeline .tl-title').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.tl-fcast-toggle, .tl-fcast, #tl-flow-summary').count(), 0, viewport.width + 'px');
  }
});

// WebKit, o motor do iPhone, na largura de referência (390px): receita e
// despesa dividem uma linha e o resultado ocupa a linha de baixo inteira
// (proposta da rosca) — nunca três indicadores empilhados, que dobravam o topo
// da página. O saldo da Agenda continua na mesma linha do rótulo.
test('DASHBOARD: no WebKit a 390px resumo numa linha de três colunas e saldo da Agenda numa', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(webkit, { headless: true });
  const context = await browser.newContext({
    viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true,
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(DEMO_NOW);
  let fechando = false;
  t.after(async () => {
    fechando = true;
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  // Saldo do tamanho dos de produção (−R$ 6.xxx,xx): o da fixture cabe com folga
  // e deixaria passar o valor empurrado para a linha de baixo.
  await page.route('**/api/dashboard?*', async route => {
    try {
      const body = await (await route.fetch()).json();
      body.overdueSchedules = [...(body.overdueSchedules || []),
        { id: 's-grande', name: 'Condomínio', date: '2026-01-05', amount: -517641, status: 'overdue' }];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    } catch (erro) {
      if (fechando && erroInterrompido(erro)) return;
      throw erro;
    }
  });
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('.destino-hd-cell').first().waitFor();
  await page.locator('#dash-head .phead-val').waitFor();
  const tops = await page.evaluate(() => ({
    month: document.querySelector('#dash-head .phead-month')?.getBoundingClientRect().bottom,
    head: document.querySelector('#dash-head .phead-r')?.getBoundingClientRect().top,
    cells: [...document.querySelectorAll('.destino-hd-cell')].map(c => Math.round(c.getBoundingClientRect().top)),
  }));
  assert.ok(tops.head !== undefined && tops.month !== undefined && tops.head < tops.month,
    `a manchete desceu para baixo do mês: ${JSON.stringify(tops)}`);
  assert.equal(new Set(tops.cells).size, 1, `indicadores fora da linha única do telefone: ${tops.cells}`);
  const cells = await page.locator('.destino-hd-cell').evaluateAll(els => els.map(el => {
    const box = el.getBoundingClientRect();
    const val = /** @type {Element} */ (el.querySelector('.destino-hd-val')).getBoundingClientRect();
    const lbl = /** @type {Element} */ (el.querySelector('.destino-hd-lbl')).getBoundingClientRect();
    return { width: Math.round(box.width), right: Math.round(box.right), valRight: Math.round(val.right),
      valTop: Math.round(val.top), lblBottom: Math.round(lbl.bottom) };
  }));
  assert.ok(cells.every(c => c.width === cells[0].width), `três colunas iguais: ${JSON.stringify(cells)}`);
  assert.ok(cells.every(c => c.valRight <= c.right), `valor dentro da própria coluna: ${JSON.stringify(cells)}`);
  assert.ok(cells.every(c => c.valTop >= c.lblBottom - 1), `rótulo acima do valor: ${JSON.stringify(cells)}`);
  const total = await page.locator('.sched-total').evaluate(el => {
    const lbl = /** @type {Element} */ (el.querySelector('.sched-total-lbl')).getBoundingClientRect();
    const val = /** @type {Element} */ (el.querySelector('.sched-total-val')).getBoundingClientRect();
    return { lblBottom: lbl.bottom, valTop: val.top };
  });
  assert.ok(total.valTop < total.lblBottom, 'o saldo dos agendamentos desceu para uma linha sozinho');
});

// O /api/mes de um mês que já não é o exibido pode chegar DEPOIS do payload do
// mês atual e antes do reveal. Sem guarda de geração, ele sobrescrevia o
// payload e o reveal escondia Destino/Fluxo/Calendário mesmo com os dados do
// mês atual já carregados.
test('DASHBOARD: /api/mes atrasado de outro mês não apaga os blocos do mês atual', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const payloadFor = mes => buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: mes === '2026-07', currentMonth: '2026-07',
  });

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(async () => {
    await page.context().close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  // Sem IndexedDB o cachedFetch sempre vai à rede — o teste controla a ordem
  // exata das respostas em vez de depender do que já está guardado.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { configurable: true, get: () => undefined });
  });
  await page.clock.setFixedTime('2026-07-11T12:00:00');

  await page.route('**/api/dashboard?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payloadFor(mes)) });
  });

  /** @type {(() => void)[]} */ const june = [];
  /** @type {(() => void)[]} */ const july = [];
  let initialJulyDone = false;
  await page.route('**/api/mes?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    if (mes === '2026-07' && !initialJulyDone) {
      initialJulyDone = true;
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios) });
      return;
    }
    const release = () => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(fixtures.relatorios),
    });
    (mes === '2026-06' ? june : july).push(release);
  });

  /** @type {import('playwright').Route|null} */
  let chartRoute = null;
  await page.route('**/static/chart.umd.min.js*', route => { chartRoute = route; });

  await page.goto(`http://127.0.0.1:${port}/dashboard`, { waitUntil: 'domcontentloaded' });
  // O teto do timer libera o conteúdo sem o Chart.js; o mês segue escondido.
  await page.locator('#dash-content').waitFor({ state: 'visible' });

  await page.locator('#dash-btn-prev').click();
  await page.waitForFunction(() => /junho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.locator('#dash-btn-next').click();
  await page.waitForFunction(() => /julho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  assert.ok(june.length > 0, 'o /api/mes de junho deveria ter sido pedido');
  assert.ok(july.length > 0, 'o /api/mes de julho (volta) deveria ter sido pedido');

  // Julho chega primeiro, junho (já obsoleto) depois, e só então o Chart.js:
  // é a ordem que fazia o stale overwrite esconder os blocos de julho.
  july.splice(0).forEach(release => release());
  await page.waitForTimeout(50);
  june.splice(0).forEach(release => release());
  await page.waitForTimeout(50);
  assert.ok(chartRoute, 'o Chart.js deveria estar segurado pelo teste');
  await /** @type {import('playwright').Route} */ (chartRoute).fulfill({
    path: require.resolve('../vendor/chart.umd.min.js'), contentType: 'text/javascript',
  });

  await page.waitForFunction(() =>
    ['dash-mes-destino', 'dash-mes-timeline', 'dash-mes-calendario']
      .every(id => document.getElementById(id)?.hidden === false), null, { timeout: 5000 });
});
