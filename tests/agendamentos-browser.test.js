'use strict';
// @ts-check
require('./_setup');

/**
 * Página Agendamentos no shell real (servidor falso + CSS), em WebKit nas duas
 * resoluções de referência. A fixture passa pelo módulo real
 * (tools/screenshots/agendamentos-fixture.js).
 *
 * O que este arquivo trava: o custo mensal da manchete é a soma dos pilares, a
 * soma das periodicidades e a linha "Custo mensal" do card; o filtro troca a
 * lista; o que fica fora do custo mostra "fora"; a ficha abre na linha (toque e
 * teclado) com regra, datas movidas pelo fim de semana e o aviso de valor
 * desatualizado; nada vaza da largura; axe sem violação com a ficha aberta.
 *
 * **Mobile roda em WebKit** (o app é usado só pelo iPhone). Sem o binário, o
 * caso se declara pulado em vez de falhar.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { AxeBuilder } = require('@axe-core/playwright');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { DEMO_NOW, assertNoOverflow } = require('./_web-harness.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { buildAgendamentosFixture } = require('../tools/screenshots/agendamentos-fixture.js');
const { erroInterrompido } = require('./_rota-interrompida.js');
const { abrirResumo } = require('./_agendamentos-resumo.js');

const SCREENS = [
  { label: 'iPhone 14', viewport: IPHONE_VIEWPORT, mobile: true },
  { label: 'desktop', viewport: DESKTOP_VIEWPORT, mobile: false },
];

/** "R$ 13.036,78" → 1303678 @param {string} text */
const cents = text => Number(text.replace(/[^\d,]/g, '').replace(',', ''));

/** @param {import('node:test').TestContext} t */
async function openBrowser(t) {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(webkit, { headless: true });
  let fechando = false;
  t.after(async () => {
    fechando = true;
    await Promise.all(browser.contexts().map(async context => {
      for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
      await context.close().catch(() => undefined);
    }));
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  return { browser, port: /** @type {any} */ (server.address()).port, fechando: () => fechando };
}

/** @param {{browser: import('playwright').Browser, port: number, fechando: () => boolean}} env @param {typeof SCREENS[number]} screen @param {((data: any) => any)|null} [reshape] */
async function openPage(env, screen, reshape = null) {
  const context = await env.browser.newContext({ viewport: screen.viewport, hasTouch: screen.mobile, isMobile: screen.mobile });
  const page = await context.newPage();
  await page.clock.setFixedTime(DEMO_NOW);
  if (reshape) {
    await page.route('**/api/agendamentos', async route => {
      try {
        const response = await route.fetch();
        await route.fulfill({ response, json: reshape(await response.json()) });
      } catch (erro) {
        if (env.fechando() && erroInterrompido(erro)) return;
        throw erro;
      }
    });
  }
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${env.port}/agendamentos`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ag-content').waitFor({ state: 'visible', timeout: 15000 });
  await abrirResumo(page);
  return { page, errors };
}

/**
 * axe sobre `#ag-content` com a página em repouso. O `.phead.reveal` sobe a
 * opacidade do cabeçalho de 0 a 1 em 320 ms, e o axe mede o contraste com a
 * opacidade daquele instante: no WebKit lento do CI ele pegava o fade no meio e
 * acusava mês, rótulo e valor da manchete. Animação infinita não tem fim a esperar.
 * @param {import('playwright').Page} page
 */
async function axeEmRepouso(page) {
  // Teto de 2 s: um relógio de animação parado não pode segurar o teste até o
  // timeout do job; nesse caso o axe acusa, como antes.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations()
      .filter(a => Number.isFinite(Number(a.effect && a.effect.getComputedTiming().endTime)))
      .map(a => a.finished.catch(() => undefined))),
    new Promise(resolve => setTimeout(resolve, 2000)),
  ]));
  return new AxeBuilder({ page }).include('#ag-content')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
}

for (const screen of SCREENS) {
  test(`agendamentos (${screen.label}): escolher mês, filtrar, atualizar, limpar e sair`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const { page, errors } = await openPage(env, screen);
    const data = buildAgendamentosFixture();
    const november = data.months.find(m => m.month === '2026-11');
    const chosenIds = new Set(november.occurrences.map(o => o.id));
    const ids = direction => data.items.filter(i => chosenIds.has(i.id) && i.direction === direction).map(i => i.id).sort();
    const renderedIds = async () => (await page.locator('.ag-row').evaluateAll(rows => rows.map(r => r.getAttribute('data-id')))).sort();
    const bar = page.locator('[data-month="2026-11"]');
    const currentBar = page.locator('.ag-month.is-now .ag-month-track > span');
    const currentLabel = page.locator('.ag-month.is-now .ag-month-label');
    const currentLabelWeight = await currentLabel.evaluate(el => getComputedStyle(el).fontWeight);
    assert.equal(await currentBar.evaluate(el => getComputedStyle(el).opacity), '1');
    if (screen.mobile) await bar.locator('.ag-month-label').tap();
    else await bar.click();
    assert.equal(await bar.getAttribute('aria-pressed'), 'true');
    assert.equal(await currentBar.evaluate(el => getComputedStyle(el).opacity), '0.45');
    assert.deepEqual(await page.locator('.ag-month').evaluateAll(buttons => buttons
      .filter(b => getComputedStyle(b.querySelector('.ag-month-track > span')).opacity === '1')
      .map(b => b.getAttribute('data-month'))), ['2026-11'], 'só a barra escolhida tem destaque');
    assert.equal(await currentLabel.evaluate(el => getComputedStyle(el).fontWeight), currentLabelWeight);
    assert.equal(await page.locator('#ag-section-title').textContent(), 'Agendamentos em novembro');
    assert.deepEqual(await renderedIds(), ids('out'));
    assert.equal(await page.locator('.ag-done').count(), 0);
    assert.match(await page.locator('.ag-hd-sum').first().innerText(), /em nov/);
    assert.equal((await page.locator('.ag-hd-sum .prv').allInnerTexts()).reduce((sum, value) => sum + cents(value), 0), november.total);
    assert.match(await page.locator('.ag-spark-cap').innerText(), /novembro/);
    assert.equal(cents(await page.locator('#ag-head .phead-val').innerText()), data.monthlyCost);
    const dates = screen.mobile ? '.ag-meta' : '.ag-month-dates';
    assert.match(await page.locator(`.ag-row[data-id="diarista"] ${dates}`).innerText(), /6, 13, 20, 27/);
    if (!screen.mobile) assert.match(await page.locator('.ag-tab .dtable-hd').first().textContent(), /Em nov/);
    await page.locator('#ag-filter [data-filter="in"]').click();
    assert.deepEqual(await renderedIds(), ids('in'));
    assert.match(await page.locator('#ag-filter [data-filter="in"]').innerText(), new RegExp(String(ids('in').length)));
    await page.evaluate(() => /** @type {any} */ (window).refreshVisiblePage());
    assert.equal(await bar.getAttribute('aria-pressed'), 'true', 'atualização mantém o mês');
    assert.deepEqual(await renderedIds(), ids('in'));
    if (screen.mobile) await bar.tap(); else await bar.click();
    assert.equal(await bar.getAttribute('aria-pressed'), 'false');
    assert.equal(await currentBar.evaluate(el => getComputedStyle(el).opacity), '1', 'limpar restaura o destaque do mês atual');
    assert.equal(await page.locator('#ag-section-title').textContent(), 'Agendamentos');
    assert.equal(await page.locator('.ag-row').count(), 5, 'limpar preserva Entradas');
    await bar.click();
    await page.locator('#ag-month-clear').click();
    assert.equal(await bar.getAttribute('aria-pressed'), 'false');
    assert.equal(await currentBar.evaluate(el => getComputedStyle(el).opacity), '1');
    assert.equal(await bar.evaluate(el => el === document.activeElement), true);
    // Tab entra na barra, Enter e Espaço ativam o botão nativo; o foco sobrevive.
    // No macOS o WebKit segue o padrão do sistema ("Tab destaca cada item"
    // desligado): Tab pula <button> e só Alt+Tab percorre todos os controles.
    await page.locator('[data-month="2026-10"]').focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
    assert.equal(await bar.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Enter');
    assert.equal(await bar.getAttribute('aria-pressed'), 'true');
    assert.equal(await bar.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Space');
    assert.equal(await bar.getAttribute('aria-pressed'), 'false');
    await page.locator('#ag-filter [data-filter="out"]').click();
    await page.locator('[data-month="2026-06"]').click();
    assert.equal(await currentBar.evaluate(el => getComputedStyle(el).opacity), '1', 'mês atual também pode ser escolhido');
    assert.match(await page.locator('.ag-spark-cap').innerText(), /pago.*pendente/);
    assert.match(await page.locator(`.ag-row[data-id="aluguel"] ${dates}`).innerText(), /5\s*pago/);
    const summary = page.locator('.ag-row[data-id="condominio"] > summary');
    if (screen.mobile) await summary.tap(); else await summary.click();
    const axe = await axeEmRepouso(page);
    assert.deepEqual(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(' | ')}`), []);
    await assertNoOverflow(page, { label: `mês e ficha ${screen.label}` });
    if (screen.mobile) {
      const boxes = await page.locator('.ag-month').evaluateAll(buttons => buttons.map(b => {
        const r = b.getBoundingClientRect(); return { x: r.x, w: r.width, h: r.height };
      }));
      assert.ok(boxes.every(b => b.h >= 24));
      assert.ok(boxes.slice(1).every((b, i) => b.x - boxes[i].x >= 24), 'alvo pequeno tem passo de 24px');
    }
    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.ag-month')].every(b => b.getAttribute('aria-label').includes('Valor oculto')));
    await bar.click();
    await page.waitForFunction(() => [...document.querySelectorAll('.ag-spark-cap .prv')].every(el => !/\d/.test(el.textContent)));
    assert.match(await bar.getAttribute('aria-label'), /Valor oculto/);
    // Navegação SPA realmente chama teardown; voltar limpa a escolha.
    await page.locator('a[href="/mercado"]').first().evaluate(el => /** @type {HTMLElement} */ (el).click());
    await page.locator('#mkt-content').waitFor({ state: 'visible' });
    await page.locator('a[href="/agendamentos"]').first().evaluate(el => /** @type {HTMLElement} */ (el).click());
    await page.locator('#ag-content').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.ag-month[aria-pressed="true"]').count(), 0);
    assert.deepEqual(errors, []);
  });

  test(`agendamentos (${screen.label}): mês sem saída mostra estado vazio`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const context = await env.browser.newContext({ viewport: screen.viewport, hasTouch: screen.mobile, isMobile: screen.mobile });
    const page = await context.newPage();
    await page.clock.setFixedTime(DEMO_NOW);
    const data = buildAgendamentosFixture();
    const chosen = data.months.find(m => m.month === '2026-11');
    const incomeIds = new Set(data.items.filter(i => i.direction === 'in').map(i => i.id));
    chosen.occurrences = chosen.occurrences.filter(o => incomeIds.has(o.id));
    chosen.total = chosen.paid = chosen.pending = 0;
    await page.route('**/api/agendamentos', route => route.fulfill({ json: data }));
    await page.goto(`http://127.0.0.1:${env.port}/agendamentos`);
    await page.locator('#ag-content').waitFor({ state: 'visible' });
    await abrirResumo(page);
    await page.locator('[data-month="2026-11"]').click();
    assert.equal(await page.locator('.ag-row').count(), 0);
    assert.match(await page.locator('#ag-groups').innerText(), /Nenhuma saída agendada em novembro\./);
    await page.locator('#ag-filter [data-filter="in"]').click();
    assert.equal(await page.locator('.ag-row').count(), 3);
  });

  test(`agendamentos (${screen.label}): manchete, card de custo e lista fecham o mesmo número`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const { page, errors } = await openPage(env, screen);

    const head = cents(await page.locator('#ag-head .phead-val').innerText());
    assert.equal(head, 1303678);
    const pillarRows = page.locator('#ag-cost .ag-cost > div:first-child .glist-row');
    assert.deepEqual((await pillarRows.allInnerTexts()).map(text => text.split('\n')[0].replace(/\s+\d.*$/, '').trim()),
      ['Fixos', 'Gasto livre', 'Reserva', 'Investimentos', 'Outros']);
    const pillarSum = (await page.locator('#ag-cost .ag-cost > div:first-child .glist-val').allInnerTexts())
      .reduce((sum, text) => sum + cents(text), 0);
    assert.equal(pillarSum, head, 'pilares somam a manchete');
    const freqVals = await page.locator('#ag-cost .ag-cost > div:nth-child(2) .glist-row:not(.ag-total) .glist-val').allInnerTexts();
    assert.equal(freqVals.reduce((sum, text) => sum + cents(text), 0), head, 'periodicidades somam a manchete');
    assert.equal(cents(await page.locator('#ag-cost .ag-total .glist-val').innerText()), head);
    assert.equal(await page.locator('#ag-cost .ag-spark > button').count(), 12);
    assert.equal(await page.locator('#ag-cost .ag-note').count(), 3, 'termina no mês, não mexe no caixa e de uma vez');

    assert.match(await page.locator('#ag-filter [aria-pressed="true"]').innerText(), /^Saídas\s*36$/);
    assert.equal(await page.locator('.ag-row').count(), 36);
    await page.locator('#ag-filter [data-filter="in"]').click();
    assert.equal(await page.locator('.ag-row').count(), 5);
    assert.match(await page.locator('.ag-row').first().innerText(), /\+R\$/);
    await page.locator('#ag-filter [data-filter="all"]').click();
    assert.equal(await page.locator('.ag-row').count(), 41);
    await page.locator('#ag-filter [data-filter="out"]').click();

    const body = await page.locator('body').innerText();
    assert.ok(!/NaN|undefined/.test(body), 'imprimiu NaN/undefined');
    assert.match(await page.locator('.ag-row[data-id="geladeira"]').innerText(), /termina em 25\/06/);
    assert.match(await page.locator('.ag-row[data-id="fatura"]').innerText(), /fora do custo/);
    assert.match(await page.locator('.ag-row[data-id="aporte-extra"]').innerText(), /sem valor/);
    assert.equal(await page.locator('#ag-cost .ag-cost .ag-bar > span').count(), 5, 'pilar zerado não desenha fatia');
    if (!screen.mobile) {
      assert.equal((await page.locator('.ag-row[data-id="geladeira"] > summary .ag-pm-none').innerText()).trim(), 'fora');
      const fora = page.locator('.ag-row[data-id="geladeira"] > summary .ag-pm-none');
      const foraTip = await fora.getAttribute('data-tooltip') || '';
      assert.ok(foraTip.length > 10, 'o "fora" precisa de tooltip explicando o motivo');
      assert.equal(await fora.getAttribute('aria-label'), foraTip,
        'o leitor de tela ouve a mesma explicação do tooltip');
      const approx = page.locator('.ag-row[data-id="energia"] .ag-approx');
      assert.equal(await approx.innerText(), '≈');
      assert.match(await approx.getAttribute('data-tooltip') || '', /Valor aproximado/);
      assert.match(await approx.getAttribute('aria-label') || '', /Valor aproximado/);
      assert.match(await page.locator('.ag-row[data-id="energia"] > summary .ag-next').innerText(), /10\/06\s*2 dias/);
    } else {
      const box = await page.locator('.ag-row[data-id="musica"] > summary').boundingBox();
      assert.ok(box && box.height >= 44, 'linha com alvo de toque de 44px');
      // Logo real (imagem) na linha de metadados: 16px e sem encostar no texto.
      const logos = await page.evaluate(() => [...document.querySelectorAll('.ag-meta img')].map(img => {
        const r = img.getBoundingClientRect();
        const next = img.closest('.acct-logo')?.nextElementSibling?.getBoundingClientRect();
        return { w: r.width, gap: next ? next.left - r.right : 99 };
      }));
      assert.ok(logos.length > 0, 'a fixture tem conta com logo de banco');
      assert.ok(logos.every(l => l.w <= 16 && l.gap >= 4), JSON.stringify(logos.slice(0, 3)));
    }
    await assertNoOverflow(page, { label: `agendamentos ${screen.label}` });
    assert.deepEqual(errors, []);
  });

  test(`agendamentos (${screen.label}): a ficha abre na linha com regra, datas e aviso`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const { page, errors } = await openPage(env, screen);

    const summary = page.locator('.ag-row[data-id="condominio"] > summary');
    if (screen.mobile) await summary.tap();
    else {
      await summary.focus();
      await page.keyboard.press('Enter');
    }
    const ficha = page.locator('.ag-row[data-id="condominio"] .ag-ficha');
    await ficha.waitFor({ state: 'visible' });
    const text = await ficha.innerText();
    assert.match(text, /Todo mês, no dia 15\. Quando a data cai em fim de semana ou feriado bancário, vai para o dia útil seguinte\./);
    assert.match(text, /17\/08\s*segunda · 15\/08 é sábado/);
    assert.match(text, /Os 3 últimos pagamentos vieram acima do agendado/);
    assert.equal(await ficha.locator('.ag-pay .dtable-row').count(), 4);
    await assertNoOverflow(page, { label: `ficha ${screen.label}` });

    const axe = await axeEmRepouso(page);
    assert.deepEqual(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), []);
    assert.deepEqual(errors, []);
  });

  test(`agendamentos (${screen.label}): lista longa pagina por grupo, filtro volta à página 1`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const size = screen.mobile ? 20 : 50;
    const { page, errors } = await openPage(env, screen, data => {
      const monthly = data.items.filter(i => i.recurrence.kind === 'monthly' && i.recurrence.interval === 1 && i.direction === 'out');
      const extra = Array.from({ length: 5 * size / 2 }, (_, n) => ({ ...monthly[0], id: `extra-${n}`, name: `Extra ${n}` }));
      return { ...data, items: [...data.items, ...extra] };
    });

    const bar = page.locator('.ag-pagination');
    assert.equal(await bar.count(), 1, 'só o grupo longo ganha controles');
    const total = Number(await page.locator('.ag-group', { has: bar }).locator('.pill').first().innerText());
    const visible = () => page.locator('.ag-group', { has: bar }).locator('.ag-row').count();
    assert.ok(total > 2 * size);
    assert.equal(await visible(), size, 'só as linhas da página são montadas');
    assert.equal(await page.locator('.ag-row .ag-ficha').count(), 0, 'fichas só sob demanda');
    assert.equal(await bar.locator('.ag-page-status').innerText(), `1–${size} de ${total}`);
    assert.equal(await bar.locator('[data-ag-page="-1"]').isDisabled(), true);

    const first = page.locator('.ag-row[data-id="extra-0"] > summary');
    await first.click();
    await bar.locator('[data-ag-page="1"]').click();
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${size + 1}–${2 * size} de ${total}`);
    assert.equal(await page.locator('.ag-row[data-id="extra-0"]').count(), 0, 'linha de outra página não existe no DOM');
    await bar.locator('[data-ag-page="-1"]').click();
    assert.equal(await page.locator('.ag-row[data-id="extra-0"]').evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), true, 'ficha aberta sobrevive');
    assert.equal(await page.locator('.ag-row[data-id="extra-0"] .ag-ficha').count(), 1);

    while (!(await bar.locator('[data-ag-page="1"]').isDisabled())) await bar.locator('[data-ag-page="1"]').click();
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${Math.floor((total - 1) / size) * size + 1}–${total} de ${total}`);
    assert.equal(await visible(), total - Math.floor((total - 1) / size) * size);
    await assertNoOverflow(page, { label: `paginação ${screen.label}` });
    const axe = await axeEmRepouso(page);
    assert.deepEqual(axe.violations.map(v => v.id), []);

    await page.locator('#ag-filter [data-filter="all"]').click();
    assert.match(await page.locator('.ag-pagination .ag-page-status').first().innerText(), new RegExp(`^1–${size} de `));
    assert.deepEqual(errors, []);
  });
  test(`agendamentos (${screen.label}): cadastro só com concluídos mostra o bloco de concluídos`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const context = await env.browser.newContext({ viewport: screen.viewport, hasTouch: screen.mobile, isMobile: screen.mobile });
    const page = await context.newPage();
    await page.clock.setFixedTime(DEMO_NOW);
    const data = buildAgendamentosFixture();
    const completed = data.completed.length;
    data.items = [];
    await page.route('**/api/agendamentos', route => route.fulfill({ json: data }));
    await page.goto(`http://127.0.0.1:${env.port}/agendamentos`);
    await page.locator('#ag-content').waitFor({ state: 'visible' });

    assert.ok(completed > 0, 'a fixture precisa ter concluídos');
    assert.equal(await page.locator('.ag-row').count(), 0);
    assert.equal(await page.locator('#ag-cost').isVisible(), false,
      'sem agendamento ativo o card de custo (só zeros) não ocupa a tela');
    assert.equal(await page.locator('.sec-title[data-locale="agendamentos:cost.title"]').isVisible(), false,
      'o título da seção de custo sai junto');
    assert.match(await page.locator('#ag-groups').innerText(), /Nenhum agendamento ativo no Actual\./);
    assert.equal(await page.locator('.ag-done').count(), 1, 'sem grupos ativos o bloco de concluídos continua acessível');
    assert.match(await page.locator('.ag-done').innerText(), new RegExp(`Concluídos · ${completed}`));

    await page.locator('#ag-filter [data-filter="all"]').click();
    assert.equal(await page.locator('.ag-done').count(), 1, 'e continua em Todos');
  });

  test(`agendamentos (${screen.label}): trocar o filtro mantém o foco no botão escolhido`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const { page, errors } = await openPage(env, screen);

    const target = page.locator('#ag-filter [data-filter="in"]');
    await target.focus();
    await page.evaluate(() => {
      /** @type {any} */ (window).__filterButton = document.querySelector('#ag-filter [data-filter="in"]');
    });
    await page.keyboard.press('Enter');

    assert.equal(await target.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__filterButton === document.activeElement), true,
      'o foco permanece no filtro escolhido');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__filterButton.isConnected), true,
      'o botão focado não é recriado');
    assert.deepEqual(errors, []);
  });

  test(`agendamentos (${screen.label}): concluídos montam ao abrir, paginam e sobrevivem ao filtro`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const size = screen.mobile ? 20 : 50;
    const total = 2 * size + 5;
    const data = buildAgendamentosFixture();
    const base = data.completed[0];
    data.completed = Array.from({ length: total }, (_, n) => ({ ...base, id: `done-${n}`, name: `Concluído ${n}` }));
    const { page, errors } = await openPage(env, screen, () => data);

    const done = page.locator('.ag-done');
    assert.equal(await done.count(), 1);
    assert.equal(await done.locator('.glist-row').count(), 0, 'fechado não monta as linhas');
    if (screen.mobile) await done.locator('summary').tap(); else await done.locator('summary').click();
    await page.waitForFunction(() => document.querySelectorAll('.ag-done .glist-row').length === (window.innerWidth < 768 ? 20 : 50));
    const bar = done.locator('.ag-pagination');
    assert.equal(await bar.locator('.ag-page-status').innerText(), `1–${size} de ${total}`);
    await done.evaluate(el => { /** @type {HTMLElement} */ (el).dataset.keep = '1'; });
    await bar.locator('[data-ag-page="1"]').click();
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${size + 1}–${2 * size} de ${total}`);

    await page.locator('#ag-filter [data-filter="in"]').click();
    assert.equal(await done.count(), 1, 'a seção não é recriada ao filtrar ativos');
    assert.equal(await done.evaluate(el => /** @type {HTMLElement} */ (el).dataset.keep), '1');
    assert.equal(await done.getAttribute('open'), '', 'continua aberta');
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${size + 1}–${2 * size} de ${total}`, 'mantém a página');
    assert.equal(await done.locator('.glist-row').count(), size);

    await bar.locator('[data-ag-page="1"]').click();
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${2 * size + 1}–${total} de ${total}`,
      'Próximo depois do filtro avança da 2ª para a 3ª página');
    assert.equal(await done.locator('.glist-row').count(), 5);
    await page.locator('#ag-filter [data-filter="all"]').click();
    await bar.locator('[data-ag-page="-1"]').click();
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${size + 1}–${2 * size} de ${total}`);
    await bar.locator('[data-ag-page="1"]').click();

    if (screen.mobile) await done.locator('summary').tap(); else await done.locator('summary').click();
    if (screen.mobile) await done.locator('summary').tap(); else await done.locator('summary').click();
    await page.waitForFunction(() => document.querySelectorAll('.ag-done .glist-row').length === 5);
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${2 * size + 1}–${total} de ${total}`,
      'fechar e reabrir conserva a página dos concluídos');
    assert.deepEqual(errors, []);
  });

  test(`agendamentos (${screen.label}): paginação dos concluídos transfere o foco ao desabilitar o botão`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const size = screen.mobile ? 20 : 50;
    const total = 2 * size + 5;
    const data = buildAgendamentosFixture();
    const base = data.completed[0];
    data.completed = Array.from({ length: total }, (_, n) => ({ ...base, id: `done-${n}`, name: `Concluído ${n}` }));
    const { page, errors } = await openPage(env, screen, () => data);

    const done = page.locator('.ag-done');
    if (screen.mobile) await done.locator('summary').tap(); else await done.locator('summary').click();
    await page.waitForFunction(() => document.querySelectorAll('.ag-done .glist-row').length === (window.innerWidth < 768 ? 20 : 50));
    const bar = done.locator('.ag-pagination');
    const previous = bar.locator('[data-ag-page="-1"]');
    const next = bar.locator('[data-ag-page="1"]');

    await next.click();
    await next.focus();
    await page.keyboard.press('Enter');
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${2 * size + 1}–${total} de ${total}`);
    assert.equal(await next.isDisabled(), true);
    assert.equal(await previous.evaluate(el => el === document.activeElement), true,
      'foco vai para Anterior ao chegar à última página');

    await page.keyboard.press('Enter');
    assert.equal(await bar.locator('.ag-page-status').innerText(), `${size + 1}–${2 * size} de ${total}`);
    await page.keyboard.press('Enter');
    assert.equal(await bar.locator('.ag-page-status').innerText(), `1–${size} de ${total}`);
    assert.equal(await previous.isDisabled(), true);
    assert.equal(await next.evaluate(el => el === document.activeElement), true,
      'foco vai para Próximo ao voltar à primeira página');
    assert.deepEqual(errors, []);
  });

  test(`agendamentos (${screen.label}): refresh que encolhe o grupo reconcilia a página`, async t => {
    const env = await openBrowser(t);
    if (!env) return;
    const size = screen.mobile ? 20 : 50;
    let extras = 5 * size / 2;
    const { page, errors } = await openPage(env, screen, data => {
      const monthly = data.items.filter(i => i.recurrence.kind === 'monthly' && i.recurrence.interval === 1 && i.direction === 'out');
      const extra = Array.from({ length: extras }, (_, n) => ({ ...monthly[0], id: `extra-${n}`, name: `Extra ${n}` }));
      return { ...data, items: [...data.items, ...extra] };
    });

    const bar = page.locator('.ag-pagination');
    const status = () => bar.locator('.ag-page-status').innerText();
    const total = Number(await page.locator('.ag-group', { has: bar }).locator('.pill').first().innerText());
    assert.ok(total > 2 * size, 'três páginas antes do refresh');
    while (!(await bar.locator('[data-ag-page="1"]').isDisabled())) await bar.locator('[data-ag-page="1"]').click();

    const removed = 3 * size / 2;
    extras -= removed;
    await page.evaluate(() => /** @type {any} */ (window).Pages.agendamentos.init(document.body));
    await page.waitForFunction(expected => document.querySelector('.ag-pagination .ag-page-status')?.textContent?.endsWith(` de ${expected}`), total - removed);
    assert.match(await status(), new RegExp(`^${size + 1}–`), 'página presa na última das duas');

    await bar.locator('[data-ag-page="-1"]').click();
    assert.match(await status(), new RegExp(`^1–${size} de `), 'Anterior age no primeiro clique');
    await bar.locator('[data-ag-page="1"]').click();
    assert.match(await status(), new RegExp(`^${size + 1}–`));
    assert.deepEqual(errors, []);
  });
}
