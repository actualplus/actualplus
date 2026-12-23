'use strict';
require('./_setup');

// Painel lateral comum (`<dialog>` + showModal) põe a página na camada
// superior do navegador: nenhum z-index do documento vence o modal. O tooltip
// compartilhado e o toast precisam morar dentro do diálogo aberto — e voltar
// ao pai original quando ele fecha.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');

/** Compra com vaga parcelada e valor divergente: o valor leva tooltip.
 * @returns {any[]} */
function meliProposals() {
  return [{
    orderId: 'ML-TOPO-1',
    title: 'Fone de ouvido Bluetooth',
    description: 'Fone de ouvido Bluetooth',
    orderDate: '2026-06-10T10:00:00.000-03:00',
    status: 'unico',
    batchEligible: true,
    slots: [{
      slot: '0.1', expectedCents: 5000, installments: 3,
      candidates: [{
        transactionId: 't1', date: '2026-06-05', amountCents: 4000,
        label: 'MERCADOLIVRE*COMPRA', accountName: 'Conta B', suggested: true,
      }],
    }],
  }];
}

/** Duas compras: uma parcelada (leva tooltip) e uma simples para aplicar. */
function cycleProposals() {
  return [...meliProposals(), {
    orderId: 'ML-TOPO-2',
    title: 'Capa de celular',
    description: 'Capa de celular',
    orderDate: '2026-06-09T09:00:00.000-03:00',
    status: 'unico',
    batchEligible: true,
    slots: [{
      slot: '0', expectedCents: 7000,
      candidates: [{
        transactionId: 't2', date: '2026-06-08', amountCents: 7000,
        label: 'MERCADOLIVRE*CAPA', accountName: 'Conta B', suggested: true,
      }],
    }],
  }];
}

/** Abre a página real e o painel de revisão; devolve o que os testes leem.
 * As rotas de aplicar/descartar refletem a lista servida na releitura. */
async function openReviewPanel(t, viewport, proposals = meliProposals()) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(async () => {
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  await page.route('**/api/integrations/mercado-livre/status', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, connected: true }) }));
  let current = proposals.slice();
  const remove = route => {
    const body = route.request().postDataJSON();
    current = current.filter(order => String(order.orderId) !== String(body.orderId));
    return body;
  };
  await page.route('**/api/integrations/mercado-livre/proposals', route =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, proposals: current }) }));
  await page.route('**/api/integrations/mercado-livre/proposals/apply', async route => {
    const body = remove(route);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, applied: body.transactionIds || [], skipped: [], dryRun: false }) });
  });
  await page.route('**/api/integrations/mercado-livre/proposals/dismiss', async route => {
    remove(route);
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, dismissed: 1 }) });
  });
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  await page.goto(base + '/transacoes');
  await page.locator('#trx-meli-open').waitFor({ timeout: 20000 });
  await page.locator('#trx-meli-open').click();
  await page.locator('.meli-panel[open]').waitFor();
  return { page, errors };
}

/** Estado do toast compartilhado, sempre buscado pelo id no documento atual. */
function toastState(page) {
  return page.evaluate(() => {
    const el = document.getElementById('toast');
    const dialog = document.querySelector('.meli-panel[open]');
    if (!el) return null;
    const box = el.getBoundingClientRect();
    return {
      insideDialog: !!dialog && dialog.contains(el),
      parent: el.parentElement?.tagName,
      hidden: el.hidden,
      text: el.textContent,
      visible: !el.hidden && box.width > 0 && box.height > 0
        && getComputedStyle(el).visibility !== 'hidden',
      hit: (() => {
        const previous = el.style.pointerEvents;
        el.style.pointerEvents = 'auto';
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        el.style.pointerEvents = previous;
        return !!hit && (hit === el || el.contains(hit));
      })(),
    };
  });
}

const screens = [['desktop', { width: 1440, height: 900 }], ['folha inferior', { width: 390, height: 844 }]];

describe('painel lateral modal: tooltip e toast na camada superior', { concurrency: false }, () => {
  for (const [label, viewport] of screens) {
    test('tooltip e toast visíveis acima do painel e de volta ao fechar — ' + label, async t => {
      const { page, errors } = await openReviewPanel(t, viewport);

      // (a) O valor ambíguo do painel (total × parcela) abre o tooltip: ele
      // precisa aparecer DENTRO do diálogo e acima dele no teste de pintura.
      const target = page.locator('.meli-panel [data-tooltip]').first();
      await target.waitFor();
      await target.hover();
      await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));

      const tooltip = await page.evaluate(() => {
        const tip = /** @type {HTMLElement} */ (document.getElementById('js-tooltip'));
        const dialog = /** @type {HTMLDialogElement} */ (document.querySelector('.meli-panel[open]'));
        const box = tip.getBoundingClientRect();
        const cx = box.left + box.width / 2;
        const cy = box.top + box.height / 2;
        // O tooltip é atravessável (`pointer-events: none`); para consultar a
        // ordem de pintura, o hit-test do ponto medido precisa alcançá-lo.
        const previous = tip.style.pointerEvents;
        tip.style.pointerEvents = 'auto';
        const hit = document.elementFromPoint(cx, cy);
        tip.style.pointerEvents = previous;
        return {
          insideDialog: dialog.contains(tip),
          text: tip.textContent,
          inViewport: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
          hit: !!hit && (hit === tip || tip.contains(hit)),
        };
      });
      assert.equal(tooltip.insideDialog, true, 'tooltip dentro do dialog modal');
      assert.equal(tooltip.hit, true, 'elementFromPoint no centro do tooltip o alcança acima do painel');
      assert.equal(tooltip.inViewport, true, 'tooltip dentro da janela: ' + JSON.stringify(tooltip));

      // (b) O toast disparado com o painel aberto também fica acima dele.
      await page.evaluate(() => /** @type {any} */ (window).showToast('Aplicação parcial', 'ok', 60000));
      await page.waitForFunction(() => !document.getElementById('toast').hidden);
      const toast = await page.evaluate(() => {
        const el = /** @type {HTMLElement} */ (document.getElementById('toast'));
        const dialog = /** @type {HTMLDialogElement} */ (document.querySelector('.meli-panel[open]'));
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          insideDialog: dialog.contains(el),
          visible: !el.hidden && getComputedStyle(el).visibility !== 'hidden' && box.width > 0 && box.height > 0,
          announced: el.getAttribute('aria-live') === 'polite',
          hit: !!hit && (hit === el || el.contains(hit)),
        };
      });
      assert.equal(toast.insideDialog, true, 'toast dentro do dialog modal');
      assert.equal(toast.visible, true, 'toast visível com o painel aberto');
      assert.equal(toast.announced, true, 'toast anunciado por aria-live');
      assert.equal(toast.hit, true, 'elementFromPoint no centro do toast o alcança acima do painel');

      // (c) Fechar o painel devolve os dois ao pai original e eles seguem
      // funcionando na página.
      await page.locator('.meli-panel [data-meli-close]').click();
      await page.waitForFunction(() => !document.querySelector('.meli-panel'));
      const homes = await page.evaluate(() => ({
        tip: document.getElementById('js-tooltip').parentElement?.tagName,
        toast: document.getElementById('toast').parentElement?.tagName,
        dialogLeft: !!document.querySelector('dialog[open]'),
      }));
      assert.deepEqual(homes, { tip: 'MAIN', toast: 'MAIN', dialogLeft: false });

      await page.locator('#trx-head .phead-val[data-tooltip]').hover();
      await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
      assert.equal(await page.evaluate(() => document.getElementById('js-tooltip').parentElement?.tagName), 'MAIN');
      await page.evaluate(() => /** @type {any} */ (window).showToast('Pronto', 'ok', 60000));
      assert.deepEqual(await page.evaluate(() => {
        const el = /** @type {HTMLElement} */ (document.getElementById('toast'));
        return { hidden: el.hidden, parent: el.parentElement?.tagName };
      }), { hidden: false, parent: 'MAIN' });

      assert.deepEqual(errors, [], 'sem erro de runtime na página');
    });
  }

  // O redesenho do painel depois de aplicar/descartar não pode levar embora os
  // flutuantes compartilhados: eles vivem fora da área que o painel substitui.
  test('aplicar e descartar mantém toast e tooltip no diálogo durante a releitura', async t => {
    const { page, errors } = await openReviewPanel(t, { width: 1440, height: 900 }, cycleProposals());

    // (a) Aplicar remove a compra da lista; a releitura redesenha o painel.
    await page.locator('[data-meli-apply="ML-TOPO-2"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 1);
    const applied = await toastState(page);
    assert.ok(applied, 'o toast continua no documento depois da releitura');
    assert.equal(applied.insideDialog, true, 'toast segue filho do dialog modal');
    assert.equal(applied.visible, true, 'toast da aplicação continua visível: ' + JSON.stringify(applied));
    assert.match(applied.text, /Compra conciliada/);
    assert.equal(applied.hit, true, 'toast acima do painel depois do redesenho');

    // (b) O tooltip do valor ambíguo segue funcionando no painel redesenhado.
    await page.clock.runFor(3000);
    const target = page.locator('.meli-panel .meli-candidate-value[data-tooltip]').first();
    await target.hover();
    await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
    assert.equal(await page.evaluate(() => {
      const tip = document.getElementById('js-tooltip');
      const dialog = document.querySelector('.meli-panel[open]');
      return !!tip && !!dialog && dialog.contains(tip);
    }), true, 'tooltip do valor dentro do dialog depois do redesenho');

    // (c) Descartar passa pelo mesmo ciclo: confirmação, aviso e releitura.
    await page.locator('[data-meli-dismiss="ML-TOPO-1"]').click();
    await page.locator('.confirm-card [data-confirm="ok"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 0);
    const dismissed = await toastState(page);
    assert.ok(dismissed, 'o toast do descarte continua no documento depois da releitura');
    assert.equal(dismissed.insideDialog, true, 'toast do descarte segue filho do dialog modal');
    assert.equal(dismissed.visible, true, 'toast do descarte continua visível: ' + JSON.stringify(dismissed));
    assert.match(dismissed.text, /Compra descartada/);

    // (d) Fechar devolve os dois ao pai original e o toast segue funcionando
    // ao navegar para outra página.
    await page.locator('.meli-panel [data-meli-close]').click();
    await page.waitForFunction(() => !document.querySelector('.meli-panel'));
    const homes = await page.evaluate(() => ({
      tip: document.getElementById('js-tooltip')?.parentElement?.tagName,
      toast: document.getElementById('toast')?.parentElement?.tagName,
      dialogLeft: !!document.querySelector('dialog[open]'),
    }));
    assert.deepEqual(homes, { tip: 'MAIN', toast: 'MAIN', dialogLeft: false });

    await page.locator('.sb-item[href="/"]').first().click();
    await page.waitForURL(url => url.pathname === '/');
    await page.evaluate(() => /** @type {any} */ (window).showToast('Pronto', 'ok', 60000));
    const elsewhere = await toastState(page);
    assert.ok(elsewhere, 'showToast encontra o toast em outra página');
    assert.deepEqual({ hidden: elsewhere.hidden, parent: elsewhere.parent, visible: elsewhere.visible },
      { hidden: false, parent: 'MAIN', visible: true });

    assert.deepEqual(errors, [], 'sem erro de runtime na página');
  });
});
