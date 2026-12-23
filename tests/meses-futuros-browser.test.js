'use strict';
require('./_setup');

/**
 * Navegação para mês futuro: o seletor de mês parava no mês em andamento em
 * toda página. Agora o teto é da página — Transações vai até o último mês com
 * lançamento (parcela futura já lançada) — e o botão `›`, o gesto de arrastar e
 * a grade ano/mês leem o mesmo teto. Página sem mês futuro abre no mês em
 * andamento mesmo quando a anterior deixou um mês futuro lembrado.
 *
 * O Dashboard de um mês futuro mostra só o que já se sabe dele: a manchete, o
 * Fluxo e o Calendário (tudo agendado) e a lista, que saem dos mesmos eventos e
 * por isso fecham entre si. O Plano mostra o orçado contra o teto e o aporte
 * agendado contra o alvo, sem realizado nem veredito.
 *
 * WebKit no tamanho do iPhone (o app é usado nele), página real do servidor
 * falso de tools/screenshots, com o relógio em junho/2026: a fixture tem um
 * lançamento em julho e outro em agosto, e `/api/month-range` declara agosto
 * como teto de Transações. Sem o binário, o teste se declara pulado.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { gotoQuiet } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const fixtures = require('../tools/screenshots/' + 'fixtures.js');

let server;
let base;
let webkitAvailable = true;

before(async () => {
  // Agosto sem parcelamento conhecido: a mesma parcela da fixture, como chega
  // quando o banco não informa o número. Julho segue com o parcelamento.
  const august = fixtures.futureMonths['2026-08'];
  server = createFakeServer({ ...fixtures, futureMonths: { ...fixtures.futureMonths, '2026-08': {
    ...august, dashboard: { ...august.dashboard,
      upcoming: august.dashboard.upcoming.map(({ installment: _installment, ...event }) => event) },
  } } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    webkitAvailable = false;
  }
});

after(() => { server.close(); });

/** Arrasta o dedo na horizontal sobre o scroller da página. */
function swipe(page, fromX, toX) {
  return page.locator('#db-scroll').evaluate((target, points) => {
    /** @param {string} type @param {number} x */
    function touchEvent(type, x) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const touch = { clientX: x, clientY: 300 };
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [touch] });
      Object.defineProperty(event, 'changedTouches', { value: [touch] });
      return event;
    }
    target.dispatchEvent(touchEvent('touchstart', points.fromX));
    target.dispatchEvent(touchEvent('touchmove', points.toX));
    target.dispatchEvent(touchEvent('touchend', points.toX));
  }, { fromX, toX });
}

/** Espera o seletor mostrar o mês pedido. */
async function waitMonth(page, text) {
  await page.waitForFunction((expected) => {
    const label = document.querySelector('.month-label');
    return !!label && (label.textContent || '').includes(expected);
  }, text, { timeout: 8000 });
}

/** Abre uma página do servidor falso no relógio de junho/2026. */
async function open(page, route, ready) {
  try {
    await gotoQuiet(page, `${base}${route}`, { timeout: 20000 });
  } catch { /* o load já ocorreu; o waitForSelector abaixo é quem decide */ }
  await page.waitForSelector(ready, { state: 'visible', timeout: 15000 });
  await waitMonth(page, 'Junho 2026');
}

/** Clica o `›` direto no elemento: no telefone ele existe no DOM mas fica
 * oculto (navega-se por gesto e pela grade). */
async function clickNext(page, id) {
  await page.waitForFunction((buttonId) => {
    const button = /** @type {HTMLButtonElement|null} */ (document.getElementById(buttonId));
    return !!button && !button.disabled;
  }, id, { timeout: 8000 });
  await page.locator('#' + id).evaluate((button) => /** @type {HTMLElement} */ (button).click());
}

test('mês futuro: Transações, Dashboard e Plano navegam até o teto de cada página', async (t) => {
  if (!webkitAvailable) {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: IPHONE_VIEWPORT, colorScheme: 'dark', hasTouch: true, isMobile: true,
  });
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => {
    // O aquecimento do cache começa 1 s depois de cada página montar; quando a
    // carga completa da página seguinte chega no meio dele, o WebKit reporta
    // cada prefetch cancelado como erro de página ("access control checks").
    // A troca de página cancela esses pedidos de propósito: não é falha da
    // página. Um erro de API de verdade aparece nas asserções da própria tela.
    if (error.message.endsWith('due to access control checks.')) return;
    errors.push(error.message);
  });
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  await open(page, '/transacoes', '#trx-content');

  const next = page.locator('#trx-btn-next');
  const summary = page.locator('#f-count');

  await t.test('mês em andamento: `›` habilita quando o teto chega, total sem "futuras"', async () => {
    await page.waitForFunction(() => {
      const button = /** @type {HTMLButtonElement|null} */ (document.getElementById('trx-btn-next'));
      return !!button && !button.disabled;
    }, null, { timeout: 8000 });
    assert.doesNotMatch(await summary.innerText(), /futuras/,
      'no mês em andamento o total é do que já aconteceu');
  });

  await t.test('mês futuro: lista o lançamento e rotula o total como futuro', async () => {
    await clickNext(page, 'trx-btn-next');
    await waitMonth(page, 'Julho 2026');
    await page.waitForFunction(() => /futuras/.test(document.getElementById('f-count')?.textContent || ''),
      null, { timeout: 8000 });
    const text = await summary.innerText();
    assert.match(text, /1 transaç/);
    assert.match(text, /saídas futuras/, 'total de mês futuro não pode se passar por realizado');
    assert.equal(await page.locator('#trx-list .txn-row').count(), 1);
    const head = page.locator('#trx-head');
    assert.match(await head.innerText(), /lançamentos futuros/i, 'a manchete nomeia o que soma');
    assert.doesNotMatch(await head.getAttribute('class') || '', /phead--(pos|neg)/,
      'mês que não começou não recebe juízo de resultado');
    assert.equal(await page.locator('#trx-uncat').innerText(), '', 'revisões só existem no mês em andamento');
    assert.ok(await page.locator('#trx-btn-today').isVisible(), 'mês futuro oferece a volta para hoje');
  });

  await t.test('teto: `›` desabilita e o gesto para no último mês com lançamento', async () => {
    await swipe(page, 300, 120);
    await waitMonth(page, 'Agosto 2026');
    assert.equal(await next.isDisabled(), true, 'agosto é o teto declarado para Transações');
    await swipe(page, 300, 120);
    await page.waitForTimeout(300);
    assert.match(await page.locator('.month-label').innerText(), /Agosto 2026/,
      'arrastar além do teto não troca o mês');
  });

  await t.test('grade: mês até o teto habilitado, o seguinte não', async () => {
    await page.locator('.month-label').click();
    await page.waitForSelector('.month-picker', { state: 'visible', timeout: 5000 });
    const cells = await page.evaluate(() => Object.fromEntries(
      ['2026-06', '2026-08', '2026-09'].map((month) => {
        const cell = /** @type {HTMLButtonElement|null} */ (document.querySelector(`.mp-cell[data-month="${month}"]`));
        return [month, cell ? cell.disabled : null];
      })));
    assert.deepEqual(cells, { '2026-06': false, '2026-08': false, '2026-09': true });
    assert.equal(await page.locator('#mp-range-ate').getAttribute('max'), '2026-08-31',
      'o intervalo de datas aceita até o fim do teto');
    await page.keyboard.press('Escape');
  });

  await t.test('página sem mês futuro abre no mês em andamento', async () => {
    const months = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { lembrado: w.getViewMonth({ future: true }), outras: w.getViewMonth() };
    });
    assert.deepEqual(months, { lembrado: '2026-08', outras: '2026-06' });
  });

  await t.test('"Hoje" volta do mês futuro para o mês em andamento', async () => {
    await page.locator('#trx-btn-today').click();
    await waitMonth(page, 'Junho 2026');
    assert.equal(await next.isDisabled(), false);
  });

  // Mesma sessão, segunda página: o Dashboard de julho, que ainda não começou.
  await open(page, '/dashboard', '#dash-content');

  await t.test('Dashboard futuro: só Fluxo, Calendário e a lista do que está agendado', async () => {
    await clickNext(page, 'dash-btn-next');
    await waitMonth(page, 'Julho 2026');
    await page.waitForFunction(() => document.getElementById('dash-content')?.dataset.scope === 'future',
      null, { timeout: 8000 });
    await page.waitForSelector('#tl-canvas', { state: 'visible', timeout: 12000 });
    const visible = await page.evaluate(() => Object.fromEntries(
      ['dash-mes-timeline', 'dash-mes-calendario', 'dash-upcoming',
        'dash-mes-destino', 'dash-horizonte'].map((id) => {
        const el = document.getElementById(id);
        // A vista inativa do Fluxo/Calendário continua ocupando a área do card
        // (`visibility:hidden`, não `display:none`): `offsetParent` sozinho a
        // daria como visível.
        return [id, !!el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden'];
      })));
    assert.deepEqual(visible, {
      // O Calendário é a segunda aba do Fluxo: montado, mas só visível ao alternar.
      'dash-mes-timeline': true, 'dash-mes-calendario': false, 'dash-upcoming': true,
      'dash-mes-destino': false, 'dash-horizonte': false,
    }, 'o que é de hoje ou do realizado não aparece num mês que não começou');
  });

  await t.test('Dashboard futuro: manchete, lista e Fluxo dizem o mesmo número', async () => {
    const head = page.locator('#dash-head');
    const headText = (await head.innerText()).replace(/\s+/g, ' ');
    assert.match(headText, /resultado dos agendamentos/i);
    assert.match(headText, /\+R\$\s?8\.751,00/);
    assert.match(headText, /receita agendada R\$\s?11\.000,00 · despesa agendada R\$\s?2\.249,00/);
    assert.doesNotMatch(await head.getAttribute('class') || '', /phead--(pos|neg)/,
      'mês que não começou não recebe juízo de resultado');

    const list = page.locator('#dash-upcoming');
    assert.equal(await list.locator('.sched-row').count(), 6);
    // Parcela já lançada com parcelamento conhecido: o número dela, como em
    // Transações, no lugar do selo genérico.
    const installment = list.locator('.sched-row', { hasText: 'Compra online' });
    assert.equal(await list.locator('.txn-installment').count(), 1, 'só a parcela já lançada leva o chip');
    assert.equal(await installment.locator('.txn-installment-chip').innerText(), '2/3');
    assert.equal(await list.locator('.sched-label').count(), 0, 'com o número da parcela o selo "lançado" sai');
    assert.match((await list.locator('.sched-total-val').innerText()).replace(/\s+/g, ' '), /\+R\$\s?8\.751,00/,
      'o saldo da lista é o da manchete');
    assert.doesNotMatch(await list.locator('.sched-total').innerHTML(), /atrasad|pagos de hoje/,
      'atrasado e pago hoje não existem em mês futuro');

    // Fluxo: a linha é toda agendada, sem "hoje" e sem série de realizado.
    const legend = (await page.locator('#dash-mes-timeline .tl-legend').innerText()).replace(/\s+/g, ' ');
    assert.match(legend, /Saldo agendado/);
    assert.equal(await page.locator('#dash-mes-timeline .tl-fcast').count(), 0, 'sem popover do Fluxo');
    const cells = await page.locator('#dash-mes-calendario .rcal-c.rcal-f').count();
    assert.equal(cells, 6, 'os seis dias com evento são agendados no Calendário');
    assert.equal(await page.locator('#dash-mes-calendario .rcal-t').count(), 0, 'não há "hoje" no mês futuro');
  });

  await t.test('Dashboard futuro: o chip abre o parcelamento dentro da tela, sem prometer edição', async () => {
    const row = page.locator('#dash-upcoming .sched-row', { hasText: 'Compra online' });
    await row.locator('.txn-installment > summary').tap();
    const panel = row.locator('.txn-installment-panel');
    await panel.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await panel.innerText(), /Parcela 2 de 3/);
    assert.equal(await panel.locator('li').count(), 3, 'as três parcelas da compra');
    assert.doesNotMatch(await panel.innerText(), /alter|edit/i, 'a lista do Dashboard não edita');
    const box = await panel.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= IPHONE_VIEWPORT.width,
      `o painel cabe na largura do telefone (x=${box?.x}, largura=${box?.width})`);
    const covered = await panel.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 12);
      return !!top && !el.contains(top);
    });
    assert.equal(covered, false, 'nenhuma linha vizinha cobre o painel aberto');
    // Agendamentos é o último card da página: para baixo, o painel da última
    // linha ficaria sob a barra de abas, sem rolagem que o alcance.
    const rowBox = await row.boundingBox();
    assert.ok(box && rowBox && box.y + box.height <= rowBox.y + 1,
      `o painel abre acima da linha (fim do painel=${box && box.y + box.height}, topo da linha=${rowBox?.y})`);
    await row.locator('.txn-installment > summary').tap();
    await panel.waitFor({ state: 'hidden', timeout: 5000 });
  });

  await t.test('Dashboard: teto próprio e volta ao mês em andamento inteira', async () => {
    await swipe(page, 300, 120);
    await waitMonth(page, 'Agosto 2026');
    assert.equal(await page.locator('#dash-btn-next').isDisabled(), true, 'agosto é o teto do Dashboard na fixture');
    // Agosto chega sem o parcelamento (fixture do `before`).
    const unknown = page.locator('#dash-upcoming .sched-row', { hasText: 'Compra online' });
    assert.equal(await unknown.locator('.sched-label').innerText(), 'lançado',
      'sem parcelamento conhecido, o selo diz só que o lançamento já existe');
    assert.equal(await unknown.locator('.txn-installment').count(), 0);
    await page.locator('#dash-btn-today').click();
    await waitMonth(page, 'Junho 2026');
    await page.waitForFunction(() => document.getElementById('dash-content')?.dataset.scope === 'current',
      null, { timeout: 8000 });
    // No telefone o card Segurança vive dentro da aba do Resumo; o painel
    // montado é o sinal de que o horizonte voltou com o mês em andamento.
    await page.waitForSelector('#dash-mes-resumo .dash-sum-safety', { state: 'attached', timeout: 8000 });
    assert.equal(await page.locator('#dash-txns').count(), 0, 'Últimas transações não voltam');
    await page.locator('#dash-upcoming .dash-agenda-card').waitFor({ state: 'visible' });
    assert.match((await page.locator('#dash-head').innerText()), /posso gastar hoje/i);
  });

  // Mesma sessão, terceira página: o Plano de julho.
  await open(page, '/plano', '#pl-content');

  await t.test('Plano futuro: os pilares avaliam o orçado, sem realizado nem veredito', async () => {
    await clickNext(page, 'pl-btn-next');
    await waitMonth(page, 'Julho 2026');
    await page.waitForFunction(() => /Mês futuro/.test(document.getElementById('pl-big4-hd')?.textContent || ''),
      null, { timeout: 8000 });
    const head = (await page.locator('#pl-head').innerText()).replace(/\s+/g, ' ');
    assert.match(head, /receita-base esperada/i);
    assert.match(head, /orçado no mês R\$\s?7\.575,00/);
    assert.doesNotMatch(head, /despesas/i, 'mês futuro não tem despesa a mostrar');

    const plan = page.locator('#pl-big4');
    assert.equal(await plan.locator('[class*="pl-composition"]').count(), 0, 'a composição é do realizado');
    assert.deepEqual(await plan.locator('.dtable-hd [role="columnheader"]').allTextContents(),
      ['Pilar', 'Orçado', 'Da base', 'Teto / alvo', 'Situação']);
    const status = (await plan.locator('.pl-score-status').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
    assert.match(status[0], /^Cabe no teto, folga de R\$\s?3\.080,00$/);
    assert.match(status[1], /^Cabe no teto, folga de R\$\s?695,00$/);
    assert.deepEqual(status.slice(2), ['Agendado cobre o alvo', 'Agendado cobre o alvo']);
    assert.doesNotMatch(status.join(' '), /Excedeu|até agora|Alvo atingido|abaixo do teto/);
    assert.equal(await page.locator('#pl-alerts').innerText(), '', 'avisos de não planejado são do realizado');
  });

  await t.test('Plano futuro: categorias só com o orçado, fechando com o pilar', async () => {
    const cats = page.locator('#pl-cats');
    assert.equal(await cats.locator('.meter, .cat-txns').count(), 0, 'sem barra ou transações');
    const titles = (await cats.locator('.pl-cat-col-total').allInnerTexts()).map(text => text.replace(/\s+/g, ' '));
    assert.match(titles[0], /R\$\s?5\.320,00/, 'a seção Fixos soma o mesmo orçado da linha do pilar');
    assert.match(titles[1], /R\$\s?1\.705,00/);
    await cats.locator('.cat-hdr').first().tap();
    const rows = cats.locator('.cat-group').first().locator('.cat-row--plan');
    assert.ok(await rows.count() > 0, 'o grupo abre e lista as categorias orçadas');
    assert.match((await rows.first().innerText()).replace(/\s+/g, ' '), /R\$\s?[\d.]+,\d{2}$/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false,
      'nada vaza na largura do iPhone');
  });

  await t.test('Plano: teto próprio e volta ao mês em andamento com a composição', async () => {
    await swipe(page, 300, 120);
    await waitMonth(page, 'Agosto 2026');
    assert.equal(await page.locator('#pl-btn-next').isDisabled(), true);
    await page.locator('#pl-btn-today').click();
    await waitMonth(page, 'Junho 2026');
    await page.waitForFunction(() => /decorrido/.test(document.getElementById('pl-big4-hd')?.textContent || ''),
      null, { timeout: 8000 });
    assert.deepEqual((await page.locator('#pl-big4 .dtable-hd [role="columnheader"]').allTextContents()).slice(1, 3),
      ['Valor', 'Da base']);
    assert.ok(await page.locator('#pl-cats .meter').count() > 0, 'as categorias voltam com a barra de gasto');
    assert.ok(await page.locator('#pl-big4 [class*="pl-composition"]').count() > 0, 'a composição volta');
  });

  assert.deepEqual(errors, [], 'nenhum erro de página');
});
