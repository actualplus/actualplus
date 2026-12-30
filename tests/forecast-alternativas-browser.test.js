'use strict';
require('./_setup');

// Projeção no navegador: o painel monta até três alternativas independentes e a
// página inteira mostra o resultado da ativa.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast, snapshot, toggle } = require('./_forecast-harness.js');

const panel = page => page.locator('#fc-scenario');
const tab = (page, letter) => panel(page).locator(`[data-alt="${letter}"]`);

async function open(t, opts, viewport) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage(viewport ? { viewport } : {});
  await renderForecast(page, opts);
  return page;
}

async function addPurchase(page, name, total) {
  if (await panel(page).isHidden()) await page.locator('#fc-cen-open').click();
  await panel(page).locator('[data-cen-form="extra"]').click();
  const form = panel(page).locator('form[data-cen-type="extra"]');
  await form.locator('[name="name"]').fill(name);
  await form.locator('[name="total"]').fill(total);
  // Dentro da janela mensal da fixture, para mexer também nos gráficos.
  await form.locator('[name="date"]').fill('2026-07-15');
  await form.locator('button[type="submit"]').click();
}

const pressed = page => panel(page).locator('[data-alt][aria-pressed="true"]').getAttribute('data-alt');
const focused = (page, attr) => page.evaluate(name => document.activeElement?.getAttribute(name), attr);

test('PROJEÇÃO: vazio convida a montar alternativas e a primeira mudança cria a A', async t => {
  const page = await open(t);
  await page.locator('#fc-cen-open').click();
  assert.match(await panel(page).innerText(), /Monte até três alternativas e compare com a situação atual/);
  assert.equal(await panel(page).locator('[data-alt], [data-alt-new]').count(), 0);
  await addPurchase(page, 'Sofá', '100');
  assert.equal(await pressed(page), 'a');
  assert.match(await panel(page).locator('.fc-cen-title').innerText(), /^Alternativa A$/);
  assert.equal(await panel(page).getByRole('group', { name: 'Alternativas de cenário' }).count(), 1);
});

test('PROJEÇÃO: a página mostra a ativa e cada alternativa parte da situação atual', async t => {
  const page = await open(t);
  const base = await snapshot(page);
  await addPurchase(page, 'Sofá', '100');
  const onlyA = await snapshot(page);
  assert.notEqual(onlyA.acumulado, base.acumulado);

  await panel(page).locator('[data-alt-new]').click();
  assert.equal(await pressed(page), 'b');
  assert.equal((await snapshot(page)).acumulado, base.acumulado, 'B vazia é a situação atual');
  assert.match(await panel(page).innerText(), /Nenhuma mudança nesta alternativa/);
  await addPurchase(page, 'Mesa', '200');
  assert.doesNotMatch(await panel(page).innerText(), /Sofá/);

  await tab(page, 'a').click();
  assert.equal((await snapshot(page)).acumulado, onlyA.acumulado);
  assert.equal(await focused(page, 'data-alt'), 'a', 'o foco fica no seletor');
});

test('PROJEÇÃO: três é o limite, com o motivo, e excluir a ativa leva o foco ao Desfazer', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  await panel(page).locator('[data-alt-duplicate]').click();
  assert.match(await panel(page).innerText(), /Sofá/, 'duplicar copia as mudanças');
  await panel(page).locator('[data-alt-new]').click();

  for (const selector of ['[data-alt-new]', '[data-alt-duplicate]']) {
    const button = panel(page).locator(selector);
    assert.equal(await button.getAttribute('aria-disabled'), 'true');
    assert.match(await button.getAttribute('data-tooltip'), /três alternativas/);
    await button.click({ force: true });
  }
  assert.equal(await panel(page).locator('[data-alt]').count(), 3);

  await tab(page, 'b').click();
  await panel(page).locator('[data-alt-remove]').click();
  assert.deepEqual(await panel(page).locator('[data-alt]').allInnerTexts(), ['A', 'C']);
  assert.equal(await pressed(page), 'c');
  assert.equal(await focused(page, 'data-cen-undo'), '');

  await panel(page).locator('[data-alt-remove]').click();
  await panel(page).locator('[data-alt-remove]').click();
  assert.match(await panel(page).innerText(), /Monte até três alternativas/);
  assert.equal(await focused(page, 'data-cen-undo'), '', 'sem alternativa, o foco segue no Desfazer');
});

test('PROJEÇÃO: renomear escapa o texto, limita o tamanho e Esc cancela', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  const rename = panel(page).locator('[data-alt-rename]');
  const input = panel(page).locator('[name="altName"]');

  await rename.click();
  assert.equal(await input.getAttribute('maxlength'), '40');
  await input.fill('<img src=x onerror="window.__x=1">');
  await input.press('Enter');
  assert.equal(await panel(page).locator('.fc-cen-title').innerText(), '<img src=x onerror="window.__x=1">');
  assert.equal(await panel(page).locator('img').count(), 0);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__x), undefined);
  assert.equal(await focused(page, 'data-alt-rename'), '');

  await rename.click();
  await input.fill('descartado');
  await input.press('Escape');
  assert.equal(await input.count(), 0);
  assert.doesNotMatch(await panel(page).innerText(), /descartado/);
  assert.equal(await focused(page, 'data-alt-rename'), '');
});

test('PROJEÇÃO: categorias desligadas são comuns e Limpar esvazia só a ativa', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  assert.doesNotMatch(await panel(page).innerText(), /valem para todas as alternativas/);
  await panel(page).locator('[data-alt-new]').click();
  await addPurchase(page, 'Mesa', '200');
  await toggle(page, 'cinema');
  assert.match(await panel(page).innerText(), /valem para todas as alternativas/);

  await page.locator('#fc-scenario-clear').click();
  assert.doesNotMatch(await panel(page).innerText(), /Mesa/);
  assert.match(await panel(page).innerText(), /Cinema/, 'a categoria segue desligada');
  assert.equal(await page.locator('#fc-scenario-clear').count(), 0);
  await tab(page, 'a').click();
  assert.match(await panel(page).innerText(), /Sofá/);
});

const openButton = page => page.locator('#fc-cen-open');

async function assertCollapsesAndReopens(page) {
  await openButton(page).click();
  assert.equal(await panel(page).isHidden(), true, 'Simular cenário recolhe o painel');
  assert.equal(await openButton(page).getAttribute('aria-expanded'), 'false');
  await openButton(page).click();
  assert.equal(await panel(page).isVisible(), true, 'e abre de novo');
  assert.equal(await openButton(page).getAttribute('aria-expanded'), 'true');
}

test('PROJEÇÃO: limpar a única alternativa deixa o painel recolher', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  await page.locator('#fc-scenario-clear').click();
  await assertCollapsesAndReopens(page);
});

test('PROJEÇÃO: remover a última mudança pelo × deixa o painel recolher', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  await panel(page).locator('[data-cen-remove]').click();
  await assertCollapsesAndReopens(page);
});

test('PROJEÇÃO: ao voltar à página, a alternativa vazia não força o painel', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  await page.locator('#fc-scenario-clear').click();
  await openButton(page).click();
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.Pages.forecast.teardown();
    const root = document.getElementById('root');
    const fresh = /** @type {HTMLElement} */ (root.cloneNode(true));
    fresh.querySelector('#fc-scenario').innerHTML = '';
    // Marca como aberto para só passar depois que a página redesenhar o painel.
    fresh.querySelector('#fc-scenario').removeAttribute('hidden');
    fresh.querySelector('#fc-cen-open').setAttribute('aria-expanded', 'true');
    root.replaceWith(fresh);
    w.Pages.forecast.init(fresh);
  });
  await panel(page).waitFor({ state: 'hidden' });
  assert.equal(await openButton(page).getAttribute('aria-expanded'), 'false');
  await openButton(page).click();
  assert.equal(await pressed(page), 'a', 'a alternativa vazia continua lá');
});

test('PROJEÇÃO: o botão de limpar diz se esvazia o cenário ou só a alternativa', async t => {
  for (const width of [390, 1440]) {
    const page = await open(t, { realCss: true, localize: true }, { width, height: 900 });
    const clear = page.locator('#fc-scenario-clear');
    await addPurchase(page, 'Sofá', '100');
    assert.equal(await clear.innerText(), 'Limpar cenário');
    await panel(page).locator('[data-alt-duplicate]').click();
    assert.equal(await clear.innerText(), 'Limpar alternativa');
    const box = await clear.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width, `${width}px: botão fora da tela`);
    await panel(page).locator('[data-alt-remove]').click();
    assert.equal(await clear.innerText(), 'Limpar cenário');
  }
});

test('PROJEÇÃO: recarregar volta ao vazio', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  await page.reload();
  await renderForecast(page);
  await page.locator('#fc-cen-open').click();
  assert.equal(await panel(page).locator('[data-alt]').count(), 0);
});

test('PROJEÇÃO: o painel com três alternativas não cria rolagem lateral', async t => {
  for (const width of [360, 390, 412, 440, 1440]) {
    const page = await open(t, { realCss: true, localize: true }, { width, height: 900 });
    await addPurchase(page, 'Sofá', '100');
    await panel(page).locator('[data-alt-duplicate]').click();
    await panel(page).locator('[data-alt-new]').click();
    await tab(page, 'a').click();
    await panel(page).locator('[data-alt-rename]').click();
    const sizes = await panel(page).evaluate(el => ({ inner: el.clientWidth, content: el.scrollWidth,
      doc: document.documentElement.scrollWidth, view: window.innerWidth }));
    assert.ok(sizes.content <= sizes.inner, `${width}px: painel ${sizes.content} > ${sizes.inner}`);
    assert.ok(sizes.doc <= sizes.view, `${width}px: página ${sizes.doc} > ${sizes.view}`);
  }
});

test('PROJEÇÃO: dívida enviada por Insights entra na alternativa ativa', async t => {
  const page = await open(t, { mutate: data => {
    data.debts = [{ id: 'divida', name: 'Financiamento sintético', balance: 5000000, scheduleId: null }];
  } });
  await addPurchase(page, 'Sofá', '100');
  await panel(page).locator('[data-alt-new]').click();
  // Nova montagem da página, como ao chegar de Insights pelo roteador.
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.Pages.forecast.teardown();
    const root = document.getElementById('root');
    const fresh = /** @type {HTMLElement} */ (root.cloneNode(true));
    fresh.querySelector('#fc-scenario').innerHTML = '';
    root.replaceWith(fresh);
    w.CenarioModel.handoff = [{ debtId: 'divida', amount: 100000 }];
    w.Pages.forecast.init(fresh);
  });
  const form = panel(page).locator('form[data-cen-type="debt"]');
  await form.locator('button[type="submit"]').click();
  assert.equal(await pressed(page), 'b');
  assert.match(await panel(page).innerText(), /Financiamento sintético/);
  await tab(page, 'a').click();
  assert.doesNotMatch(await panel(page).locator('.fc-cen-body').innerText(), /Financiamento/);
});

test('PROJEÇÃO: redesenhar a página não apaga o nome que está sendo digitado', async t => {
  const page = await open(t);
  await addPurchase(page, 'Sofá', '100');
  await panel(page).locator('[data-alt-rename]').click();
  await panel(page).locator('[name="altName"]').fill('Viagem');
  await toggle(page, 'cinema');
  assert.equal(await panel(page).locator('[name="altName"]').inputValue(), 'Viagem');
});

async function startDraft(page, name) {
  await panel(page).locator('[data-cen-form="extra"]').click();
  const form = panel(page).locator('form[data-cen-type="extra"]');
  await form.locator('[name="name"]').fill(name);
  await form.locator('[name="total"]').fill('100');
  await form.locator('[name="date"]').fill('2026-07-15');
  return form;
}

const WIDTHS = [390, 1440];

test('PROJEÇÃO: o rascunho começado em A é salvo em A, com aviso ao trocar', async t => {
  for (const width of WIDTHS) {
    const page = await open(t, { realCss: true, localize: true }, { width, height: 900 });
    await addPurchase(page, 'Sofá', '100');
    await panel(page).locator('[data-alt-new]').click();
    await tab(page, 'a').click();
    const form = await startDraft(page, 'Mesa');
    const note = form.locator('.fc-cen-draft');
    assert.equal(await note.isHidden(), true);

    await tab(page, 'b').click();
    assert.equal(await form.locator('[name="name"]').inputValue(), 'Mesa', 'o digitado fica');
    assert.equal(await note.innerText(), 'Rascunho da Alternativa A: salvar grava nela.');
    await form.locator('button[type="submit"]').click();
    assert.equal(await pressed(page), 'a');
    assert.match(await panel(page).innerText(), /Mesa/);
    await tab(page, 'b').click();
    assert.doesNotMatch(await panel(page).innerText(), /Mesa/);
  }
});

test('PROJEÇÃO: remover a alternativa do rascunho avisa onde ele será salvo', async t => {
  const page = await open(t, { localize: true });
  await addPurchase(page, 'Sofá', '100');
  await panel(page).locator('[data-alt-new]').click();
  const form = await startDraft(page, 'Mesa');
  await panel(page).locator('[data-alt-remove]').click();
  assert.equal(await form.locator('.fc-cen-draft').innerText(),
    'A alternativa deste rascunho foi removida. Salvar grava na Alternativa A.');
});

test('PROJEÇÃO: o botão some enquanto há simulação aplicada', async t => {
  for (const width of WIDTHS) {
    const page = await open(t, { realCss: true, localize: true }, { width, height: 900 });
    assert.equal(await openButton(page).isVisible(), true);
    await addPurchase(page, 'Sofá', '100');
    assert.equal(await openButton(page).isHidden(), true);
    assert.equal(await panel(page).isVisible(), true);
  }
});

test('PROJEÇÃO: remover a alternativa e limpar podem ser desfeitos', async t => {
  for (const width of WIDTHS) {
    const page = await open(t, { realCss: true, localize: true }, { width, height: 900 });
    await addPurchase(page, 'Sofá', '100');
    const applied = await snapshot(page);
    const undo = panel(page).locator('[data-cen-undo]');

    await page.locator('#fc-scenario-clear').click();
    assert.equal(await undo.evaluate(el => el === document.activeElement), true);
    await undo.click();
    assert.equal((await snapshot(page)).acumulado, applied.acumulado);
    assert.equal(await focused(page, 'data-alt'), 'a');

    await panel(page).locator('[data-alt-remove]').click();
    assert.equal(await undo.evaluate(el => el === document.activeElement), true);
    await undo.click();
    assert.equal(await pressed(page), 'a');
    assert.match(await panel(page).innerText(), /Sofá/);
    assert.equal(await undo.count(), 0);
  }
});

test('PROJEÇÃO: o resumo dos gráficos volta a ter os valores ao desligar a privacidade', async t => {
  const page = await open(t, { localize: true });
  await page.addScriptTag({ path: require('node:path').join(__dirname, '..', 'web', 'privacy.js') });
  const setPrivacy = on => page.evaluate(value => (/** @type {any} */ (window)).Privacy.setEnabled(value), on);
  const summary = () => page.locator('#fc-summary-acum').textContent();
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.init());
  await setPrivacy(true);
  await addPurchase(page, 'Sofá', '100');
  assert.match(await summary(), /•/);
  await setPrivacy(false);
  assert.doesNotMatch(await summary(), /•/);
  assert.match(await summary(), /R\$\s?-?\d/);
});
