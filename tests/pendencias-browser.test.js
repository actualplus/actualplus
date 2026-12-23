'use strict';
// @ts-check
require('./_setup');

/**
 * Pendências no painel do sino da topbar, no shell real (servidor falso + CSS),
 * em WebKit nas duas resoluções de referência.
 *
 * O que este arquivo trava: cada pendência aparece uma vez, com os críticos
 * antes dos avisos e a ordem de origem dentro de cada grupo, e leva à tela onde
 * se resolve; fonte que falhou aparece como não conferida; nada vaza da largura;
 * valor some no modo privacidade; axe sem violação; sem pendência o painel
 * mostra o estado vazio e o sino fica sem badge.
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
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');
const fixtures = require('../tools/screenshots/fixtures.js');

const SCREENS = [
  { label: 'iPhone 14', viewport: IPHONE_VIEWPORT, mobile: true },
  { label: 'desktop', viewport: DESKTOP_VIEWPORT, mobile: false },
];
const NOW = new Date('2026-06-12T14:00:00');
const MANY = {
  unchecked: ['saldo'],
  items: [
    { source: 'fatura', id: 'fatura:c1:2026-06-22', name: 'Cartão Exemplo', amount: 90000, date: '2026-06-22', estimated: true },
    { source: 'projecao', id: 'projecao:c2', name: 'Cartão Sem Fatura' },
    { source: 'divida', id: 'divida:d1', name: 'Empréstimo Exemplo', date: '2026-04-20', days: 53 },
    { source: 'consentimento', id: 'consentimento:i1', name: 'Banco Exemplo', state: 'consent-expiring', date: '2026-06-20' },
    { source: 'consentimento', id: 'consentimento:i2', name: 'Banco Dois', state: 'login-error', date: null },
    { source: 'importacao', id: 'importacao:c1', name: 'Cartão Exemplo', count: 2, amount: -18000 },
    { source: 'conciliacao-amazon', id: 'conciliacao:amazon', name: 'amazon', count: 3 },
    { source: 'conciliacao-mercado-livre', id: 'conciliacao:mercado-livre', name: 'mercado-livre', count: 2 },
  ],
};
const withPendencias = pendencias => ({ ...fixtures, horizonte: { ...fixtures.horizonte, pendencias } });
// Sem pendência nenhuma: nem do servidor, nem "sem categoria" do mês.
const NONE = {
  ...withPendencias({ items: [], unchecked: [] }),
  dashboard: { ...fixtures.dashboard, unplanned: { ...fixtures.dashboard.unplanned, uncategorized: { count: 0, total: 0 } } },
};

/** @param {import('node:test').TestContext} t @param {any} fixtureSet @param {typeof SCREENS[number]} screen */
async function openDashboard(t, fixtureSet, screen) {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const server = createFakeServer(fixtureSet);
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: screen.viewport, hasTouch: screen.mobile, isMobile: screen.mobile });
  t.after(() => context.close());
  const page = await context.newPage();
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: NOW });
  await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('#dash-upcoming .card').waitFor({ state: 'visible', timeout: 15000 });
  // O painel nasce vazio; o cabeçalho "Alertas" só aparece com a leitura de /api/alertas.
  await page.locator('#alerts-panel .al-hd').waitFor({ state: 'attached', timeout: 15000 });
  return { page, errors };
}

/** Espera a transição de abertura do painel acabar: axe e medidas feitos com a
 * opacidade no meio do caminho leem cor misturada e geometria em movimento.
 * @param {import('playwright').Locator} panel */
const assentado = panel => panel.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => null))));

for (const screen of SCREENS) {
  test(`Pendências no sino: críticos antes dos avisos, cada uma uma vez e com destino (${screen.label})`, async t => {
    const opened = await openDashboard(t, withPendencias(MANY), screen);
    if (!opened) return;
    const { page, errors } = opened;
    const panel = page.locator('#alerts-panel');
    assert.equal(await page.locator('#alerts-badge').innerText(), '9');
    await page.locator('#btn-alerts').click();
    await panel.locator('.al-row').first().waitFor({ state: 'visible' });
    await assentado(panel);
    const rows = panel.locator('.al-row');
    assert.deepEqual((await rows.locator('.al-main').allTextContents()).map(text => text.replace(/\u00a0/g, ' ')), [
      'Cartão Exemplo · fatura duplicada',
      'Banco Dois · Open Finance',
      'Banco Exemplo · Open Finance',
      'Empréstimo Exemplo · dívida parada',
      'Cartão Exemplo · fatura a pagar',
      'Cartão Sem Fatura · cartão sem fatura',
      '3 compras da Amazon para conciliar',
      '2 compras do Mercado Livre para conciliar',
      '3 lançamentos sem categoria neste mês',
    ]);
    assert.deepEqual(await panel.locator('.al-grp-title').allTextContents(), ['Críticos', 'Avisos']);
    assert.deepEqual(await rows.evaluateAll(list => list.map(a => a.getAttribute('href'))), [
      '/contas', '/configuracao', '/configuracao', '/contas', '/contas',
      '/forecast?conta=bancos#fc-projecao', '/transacoes?conciliar=amazon', '/transacoes?conciliar=mercado-livre',
      '/transacoes?mes=2026-06',
    ]);
    assert.equal(await panel.locator('.al-unchecked').innerText(), 'Não conferido agora: guarda de saldo');
    assert.match(await rows.nth(2).locator('.al-sub').innerText(), /^Expirando em 20\/06$/);

    const fits = await rows.evaluateAll(list => list.every(row => {
      const box = /** @type {HTMLElement} */ (row.closest('.alerts-panel')).getBoundingClientRect();
      const own = row.getBoundingClientRect();
      return own.left >= box.left && own.right <= box.right;
    }));
    assert.equal(fits, true, 'nenhuma linha passa do painel');
    if (screen.mobile) {
      const heights = await rows.evaluateAll(list => list.map(row => row.getBoundingClientRect().height));
      assert.ok(heights.every(height => height >= 48), 'linhas de 48 px no telefone');
    }

    // Tocar no botão de privacidade é tocar fora do sino: o painel fecha e reabre.
    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => document.body.classList.contains('privacy-mode'));
    await panel.waitFor({ state: 'hidden' });
    await page.locator('#btn-alerts').click();
    await panel.waitFor({ state: 'visible' });
    assert.doesNotMatch((await panel.innerText()).replace(/\u00a0/g, ' '), /R\$ ?\d/, 'valor à vista no modo privacidade');
    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => !document.body.classList.contains('privacy-mode'));
    await page.locator('#btn-alerts').click();
    await panel.waitFor({ state: 'visible' });
    await assentado(panel);

    const axe = await new AxeBuilder({ page }).include('#alerts-panel')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    assert.deepEqual(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' | ')}`), []);

    await rows.nth(5).click();
    await page.locator('#fc-cash-view').waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await page.locator('#fc-cash-view').inputValue(), 'bancos');
    assert.equal(await page.locator('#btn-alerts').getAttribute('aria-expanded'), 'false', 'seguir um link fecha o painel');
    assert.deepEqual(errors, []);
  });
}

// O caminho do JS sem pendência nenhuma, uma vez só.
test('Pendências no sino: sem nenhuma, o estado vazio e o sino sem badge (iPhone 14)', async t => {
  const opened = await openDashboard(t, NONE, SCREENS[0]);
  if (!opened) return;
  const { page, errors } = opened;
  assert.equal(await page.locator('#alerts-badge').isHidden(), true);
  await page.locator('#btn-alerts').click();
  assert.equal(await page.locator('#alerts-panel .al-empty').innerText(), 'Nada pendente');
  assert.equal(await page.locator('#alerts-panel .al-row').count(), 0);
  assert.deepEqual(errors, []);
});
