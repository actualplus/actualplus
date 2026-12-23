// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness');
const { createMesLocalizationServer } = require('./_mes-localization-server');
const { DESKTOP_VIEWPORT, IPHONE_VIEWPORT } = require('../tools/screenshots/viewports');

const MENSAGEM = { en: "Couldn't load this month's sections.", 'pt-BR': 'Não foi possível carregar os blocos do mês.' };
const RETRY = { en: 'Try again', 'pt-BR': 'Tentar novamente' };

/** @param {(ctx: {base: string, fixture: any, browser: import('playwright').Browser}) => Promise<void>} body */
async function withFixture(body) {
  const fixture = createMesLocalizationServer();
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port;
  const browser = await chromium.launch(chromiumLaunchOptions());
  try { await body({ base, fixture, browser }); } finally {
    await browser.close();
    await new Promise(resolve => fixture.server.close(() => resolve(undefined)));
  }
}

for (const locale of /** @type {const} */ (['pt-BR', 'en'])) {
  for (const [modo, ajuste] of /** @type {Array<[string, (mes: any) => void]>} */ ([
    ['ok:false', mes => { mes.fail = true; }],
    ['resposta parcial', mes => { mes.partial = true; }],
  ])) {
    test(`Mês mostra erro localizado com "Tentar novamente" e se recupera (${modo}, ${locale})`, async () => {
      await withFixture(async ({ base, fixture, browser }) => {
        fixture.state.locale = locale;
        ajuste(fixture.mesState);
        for (const viewport of [DESKTOP_VIEWPORT, IPHONE_VIEWPORT]) {
          const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
          try {
            const page = await context.newPage(); page.setDefaultTimeout(10000);
            const errors = []; page.on('pageerror', error => errors.push(error.message));
            await page.goto(base + '/dashboard');
            await page.locator('#dash-content').waitFor({ state: 'visible' });
            const erro = page.locator('#dash-mes-erro');
            await erro.waitFor({ state: 'visible' });
            assert.ok((await erro.textContent()).includes(MENSAGEM[locale]));
            assert.equal(await page.locator('#dash-mes-timeline .tl-card').count(), 0, 'sem timeline não há gráfico');
            // O resto do dashboard segue de pé.
            assert.equal(await page.locator('#dash-error').isHidden(), true);
            assert.equal(await page.locator('#dash-head').isVisible(), true);

            fixture.mesState.fail = false; fixture.mesState.partial = false;
            await erro.getByRole('button', { name: RETRY[locale] }).click();
            await page.locator('#dash-mes-destino .destino-seg').first().waitFor();
            await erro.waitFor({ state: 'hidden' });
            await page.locator('#dash-mes-timeline .tl-card').first().waitFor({ state: 'attached' });
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
          ajuste(fixture.mesState);
        }
      });
    });
  }
}

test('Mês sem falha não mostra o estado de erro', async () => {
  await withFixture(async ({ base, fixture, browser }) => {
    fixture.state.locale = 'pt-BR';
    const page = await browser.newPage({ viewport: DESKTOP_VIEWPORT }); page.setDefaultTimeout(10000);
    await page.goto(base + '/dashboard');
    await page.locator('#dash-mes-destino .destino-seg').first().waitFor();
    assert.equal(await page.locator('#dash-mes-erro').isHidden(), true);
    assert.equal(await page.locator('#dash-mes-erro').textContent(), '');
  });
});

test('Erro do mês que chegou antes do /api/dashboard continua visível após o reveal', async () => {
  await withFixture(async ({ base, fixture, browser }) => {
    fixture.state.locale = 'pt-BR';
    fixture.mesState.fail = true;
    const page = await browser.newPage({ viewport: DESKTOP_VIEWPORT }); page.setDefaultTimeout(10000);
    /** @type {Array<() => void>} */ const liberar = [];
    await page.route('**/api/dashboard*', route => { liberar.push(() => route.continue()); });
    const mesFalhou = page.waitForResponse(res => res.url().includes('/api/mes') && res.status() === 500);
    await page.goto(base + '/dashboard');
    await mesFalhou;
    await page.waitForFunction(() => !document.getElementById('dash-mes-erro')?.hidden);
    for (const fn of liberar) fn();
    await page.locator('#dash-content').waitFor({ state: 'visible' });
    await page.waitForTimeout(500);
    const erro = page.locator('#dash-mes-erro');
    assert.equal(await erro.isVisible(), true);
    assert.ok((await erro.textContent()).includes(MENSAGEM['pt-BR']));
    assert.equal(await erro.getByRole('button', { name: RETRY['pt-BR'] }).count(), 1);
  });
});

test('Falha atrasada de um mês anterior não mostra erro no mês atual', async () => {
  await withFixture(async ({ base, fixture, browser }) => {
    fixture.state.locale = 'pt-BR';
    const page = await browser.newPage({ viewport: DESKTOP_VIEWPORT }); page.setDefaultTimeout(10000);
    await page.goto(base + '/dashboard');
    await page.locator('#dash-mes-destino .destino-seg').first().waitFor();
    /** @type {Array<() => void>} */ const atrasadas = [];
    await page.route('**/api/mes*', route => {
      if (atrasadas.length === 0) atrasadas.push(() => route.abort('failed'));
      else route.continue();
    });
    await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('dash-btn-prev')).click());
    while (atrasadas.length === 0) await page.waitForTimeout(50);
    await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('dash-btn-next')).click());
    await page.locator('#dash-mes-destino .destino-seg').first().waitFor();
    for (const fn of atrasadas) fn();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#dash-mes-erro').isHidden(), true);
  });
});

test('Sem Chart.js só somem os blocos do gráfico: resumo, calendário e abas continuam', async () => {
  await withFixture(async ({ base, fixture, browser }) => {
    fixture.state.locale = 'pt-BR';
    const page = await browser.newPage({ viewport: IPHONE_VIEWPORT }); page.setDefaultTimeout(10000);
    await page.route('**/static/chart.umd.min.js*', route => route.abort());
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/dashboard');
    await page.locator('#dash-content').waitFor({ state: 'visible' });
    await page.locator('#dash-mes-calendario .rcal').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#dash-mes-timeline').isHidden(), true, 'a linha do tempo é gráfico');
    assert.equal(await page.locator('#dash-mes-destino').isHidden(), true, 'o destino é gráfico');
    assert.equal(await page.locator('#dash-hub-tabs').isHidden(), false);
    assert.equal(await page.locator('#dash-hub-tabs [data-hub-view="flow"]').count(), 0, 'sem aba de gráfico');
    assert.equal(await page.locator('#dash-hub-tabs [data-hub-view="expenses"]').count(), 0, 'Despesas é gráfico');
    assert.equal(await page.locator('#dash-hub').getAttribute('data-hub'), 'calendar');
    assert.equal(
      await page.locator('#dash-hub-tabs [data-hub-view="calendar"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#dash-mes-calendario').isVisible(), true, 'o Calendário aparece');
    assert.equal(await page.locator('#dash-mes-resumo').isHidden(), false, 'o Resumo é revelado');
    assert.ok((await page.locator('#dash-mes-resumo').innerText()).trim().length > 0, 'o Resumo tem conteúdo');
    assert.deepEqual(errors, []);
  });
});

test('Sem Chart.js no desktop o Calendário fica visível', async () => {
  await withFixture(async ({ base, fixture, browser }) => {
    fixture.state.locale = 'pt-BR';
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    await page.route('**/static/chart.umd.min.js*', route => route.abort());
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/dashboard');
    await page.locator('#dash-mes-calendario .rcal').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#dash-mes-calendario').isVisible(), true, 'o Calendário aparece');
    assert.equal(await page.locator('#dash-mes-calendario.mes-view--off').count(), 0);
    assert.deepEqual(errors, []);
  });
});
