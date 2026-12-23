'use strict';
// Capturas do painel do Pergunte com dívida em USD e Insights não configurado: a célula
// em dólar tem de continuar em US$ nas duas larguras, e a seção sem configuração aparece
// como tal (nunca como zero observado), sem overflow horizontal.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');

const OUT = path.join(__dirname, '..', 'qa', 'pergunte-moeda-insights', 'capturas');
const CID = '22222222-2222-4222-8222-222222222222';

const resposta = { ok: true, mode: 'tools', conversationId: CID, stopReason: 'end_turn',
  narrative: 'O cartão em dólar deve US$ 123,45. Os Insights ainda não têm a categoria de gasto livre configurada.',
  blocks: [
    { tool: 'dividas', kind: 'generic', currency: 'BRL', titleKey: 'dividas', colunas: ['saldo', 'limite', 'parcela'],
      linhas: [
        { label: 'Cartão Global (USD)', detail: 'cartao · USD',
          valores: [{ amount: -12345, currency: 'USD' }, { amount: 100000, currency: 'USD' }, { amount: null, currency: 'USD' }] },
        { label: 'Empréstimo PREVIX', detail: 'emprestimo · BRL',
          valores: [{ amount: -4500000 }, { amount: null }, { amount: 120000 }] }],
      source: { href: '/contas', type: 'page', labelKey: 'contasSource' } },
    { tool: 'insights', kind: 'generic', currency: 'BRL', titleKey: 'insights', colunas: ['valor'],
      linhas: [
        { labelKey: 'custoDoDinheiro', detailKey: 'unavailable', valores: [] },
        { labelKey: 'fimDeSemana', detailKey: 'unconfigured', valores: [] },
        { labelKey: 'diasSemGasto', detailKey: 'unconfigured', valores: [] }],
      source: { href: '/insights', type: 'page', labelKey: 'insightsPageSource' } }],
  toolTrace: [{ round: 1, name: 'dividas', ok: true }, { round: 1, name: 'insights', ok: true }],
  usage: { tokensIn: 900, tokensOut: 90, provider: 'anthropic', rounds: 2 }, monthly: { questions: 1, limit: 100 } };

test('Pergunte: célula USD em US$ e Insights sem configuração, sem overflow em 390 e 1440', async t => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/pergunte/status', route => route.fulfill({ json: {
      ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
    await page.route('**/api/pergunte', route => route.fulfill({ json: resposta }));
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/dashboard`);
    await page.getByRole('button', { name: 'Pergunte', exact: true }).click();
    const panel = page.locator('#pergunte-panel');
    await panel.locator('[data-empty]').waitFor();
    await page.locator('#pergunte-consent').check();
    await page.locator('#pergunte-question').fill('Quanto devo no cartão em dólar e como estão os Insights?');
    await panel.locator('button[type=submit]').click();
    await panel.locator('[data-block]').first().waitFor();
    await panel.locator('[data-block]').nth(1).waitFor();

    const texto = await panel.innerText();
    assert.match(texto, /US\$\s?123,45/, 'dívida em USD aparece em dólar');
    assert.doesNotMatch(texto, /R\$\s?123,45/, 'a mesma linha não pode virar reais');
    assert.match(texto, /Não configurado/);
    assert.match(texto, /Indisponível/);
    assert.doesNotMatch(texto, /0 fins de semana|0 de 0 dias/);

    const metric = await panel.evaluate(el => {
      const log = /** @type {HTMLElement} */ (el.querySelector('.pergunte-messages'));
      const box = el.getBoundingClientRect();
      return { scroll: log.scrollWidth, client: log.clientWidth, left: box.left, right: box.right, page: document.documentElement.scrollWidth };
    });
    assert.ok(metric.scroll <= metric.client + 1, `overflow horizontal no log @${width}`);
    assert.ok(metric.left >= 0 && metric.right <= width + 1 && metric.page <= width + 1, `painel dentro da tela @${width}`);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(OUT, `pergunte-usd-insights-${width}.png`) });
    await page.close();
  }
});
