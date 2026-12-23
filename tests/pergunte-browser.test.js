'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');

test('Pergunte: consentimento, envio, fonte, fechamento e histórico em desktop e celular', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    /** @type {any} */ let sent;
    await page.route('**/api/pergunte/status', route => route.fulfill({ json: {
      ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4,
    } }));
    await page.route('**/api/pergunte', route => {
      sent = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true, kind: 'expenses', from: '2026-11-01', to: '2026-11-09', total: 12500, count: 1,
        rows: [{ label: '2026-11', amount: 12500 }],
        source: { category: '<img src=x onerror=alert(1)>', href: '/transacoes?de=2026-11-01&ate=2026-11-09', type: 'transactions' },
        usage: { tokensIn: 80, tokensOut: 20, provider: 'anthropic' }, monthly: { questions: 1, limit: 100 } } });
    });
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/dashboard`);
    await page.getByRole('button', { name: 'Pergunte', exact: true }).click();
    const panel = page.locator('#pergunte-panel');
    assert.equal(await panel.isVisible(), true);
    assert.match(await panel.innerText(), /Somente leitura|apenas lê/);
    assert.equal(await panel.locator('button[type=submit]').isDisabled(), true);
    await page.locator('#pergunte-consent').check();
    await page.locator('#pergunte-question').fill('Quanto gastei com delivery?');
    await panel.locator('button[type=submit]').click();
    await panel.locator('[data-answer]').waitFor();
    assert.equal(sent.consent, true);
    assert.equal(sent.consentVersion, 4);
    assert.deepEqual(sent.history, []);
    assert.equal(sent.question, 'Quanto gastei com delivery?');
    assert.match(await panel.innerText(), /125,00/);
    assert.doesNotMatch(await panel.locator('[data-context]').innerText(), /\d{4}-\d{2}/);
    assert.ok(await panel.locator('[data-disclosure] li').count() >= 4);
    assert.doesNotMatch(await panel.innerText(), /tokens de entrada|Somente leitura ·/);
    assert.match(await panel.locator('[data-answer]').innerText(), /Nov\/26/);
    assert.equal(await panel.locator('[data-answer] img').count(), 0);
    assert.match(await panel.locator('[data-source]').getAttribute('href'), /^\/transacoes\?de=/);
    const bounds = await panel.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    await page.screenshot({ path: `/tmp/pergunte-${width}.png` });
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);
    assert.equal(await page.locator('#pergunte-open').evaluate(el => el === document.activeElement), true);
    await page.locator('#pergunte-open').click();
    assert.equal(await panel.locator('[data-answer]').count(), 1);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

const listing = { ok: true, kind: 'transactions', from: '2026-10-01', to: '2026-10-31', count: 60, shown: 3, total: 41234,
  plan: { kind: 'transactions', from: '2026-10-01', to: '2026-10-31', categoryIds: ['mercado'], payeeIds: [], accountIds: [], minAmount: null,
    maxAmount: null, text: null, flow: 'despesa', sort: 'amount', order: 'desc', limit: 3 },
  summary: { total: 41234, count: 60, rows: [{ label: '2026-10-09 Posto', amount: -15000 }] },
  narrative: 'As três maiores despesas somam R$ 412,34.',
  rows: [
    { date: '2026-10-09', payee: 'Supermercado com um nome de favorecido bem comprido para testar quebra de linha', category: 'Mercado', account: 'Cartão de crédito principal', amount: -123456, notes: 'compra do mês com observação longa sem espaços AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    { date: '2026-10-03', payee: 'Padaria', category: 'Mercado', account: 'Conta B', amount: -5000, notes: '' },
    { date: '2026-10-02', payee: '', category: '', account: 'Conta B', amount: -700, notes: '' }],
  source: { href: '/transacoes?de=2026-10-01&ate=2026-10-31', type: 'transactions', category: 'Mercado' },
  usage: { tokensIn: 300, tokensOut: 50, provider: 'anthropic' }, monthly: { questions: 1, limit: 100 } };
const clarify = { ok: true, kind: 'clarify', question: 'Qual categoria de comida você quer dizer?', plan: { kind: 'clarify' },
  options: [{ label: 'Mercado', question: 'Quanto gastei com Mercado em outubro?' }, { label: 'Delivery', question: 'Quanto gastei com Delivery em outubro?' },
    { label: 'Restaurantes e bares', question: 'Quanto gastei com Restaurantes e bares em outubro?' }],
  usage: { tokensIn: 100, tokensOut: 20, provider: 'anthropic' }, monthly: { questions: 2, limit: 100 } };
const grouped = { ok: true, kind: 'expenses', from: '2026-10-01', to: '2026-10-31', total: 61234, count: 9, groupBy: 'category',
  plan: { kind: 'expenses', from: '2026-10-01', to: '2026-10-31', categoryIds: ['mercado'], flow: 'despesa', groupBy: 'category' },
  summary: { total: 61234, count: 9, rows: [{ label: 'Mercado', amount: 61234 }] },
  rows: [{ label: 'Mercado', amount: 61234 }], source: { href: '/transacoes?de=2026-10-01&ate=2026-10-31', type: 'transactions', category: null },
  usage: { tokensIn: 300, tokensOut: 50, provider: 'anthropic' }, monthly: { questions: 3, limit: 100 } };

test('Pergunte: conversa continuada com lista de transações e opções de clarify, sem overflow e na escala de listas', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bodies = [];
    const replies = [listing, clarify, grouped];
    await page.route('**/api/pergunte/status', route => route.fulfill({ json: {
      ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
    await page.route('**/api/pergunte', route => { bodies.push(route.request().postDataJSON()); return route.fulfill({ json: replies[bodies.length - 1] }); });
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/dashboard`);
    await page.getByRole('button', { name: 'Pergunte', exact: true }).click();
    const panel = page.locator('#pergunte-panel');
    const noOverflow = async () => {
      const metrics = await panel.evaluate(el => {
        const log = /** @type {HTMLElement} */ (el.querySelector('.pergunte-messages'));
        const box = el.getBoundingClientRect();
        return { scroll: log.scrollWidth, client: log.clientWidth, left: box.left, right: box.right, page: document.documentElement.scrollWidth };
      });
      assert.ok(metrics.scroll <= metrics.client, `overflow horizontal no log @${width}`);
      assert.ok(metrics.left >= 0 && metrics.right <= width + 1 && metrics.page <= width, `painel dentro da tela @${width}`);
    };
    await panel.locator('[data-empty]').waitFor();
    await noOverflow();
    await page.screenshot({ path: `/tmp/pergunte-vazio-${width}.png` });
    await page.locator('#pergunte-consent').check();
    await page.locator('#pergunte-question').fill('quais foram as 5 maiores?');
    await panel.locator('button[type=submit]').click();
    await panel.locator('.pergunte-txns').waitFor();
    assert.equal(bodies[0].consentVersion, 4);
    assert.equal(await panel.locator('.pergunte-txns li').count(), 3);
    assert.match(await panel.innerText(), /1\.234,56/);
    assert.match(await panel.locator('.pergunte-narrative').innerText(), /412,34/);
    // valores de lista: nível 4 da escala (13px desktop, 12px telefone)
    const size = await panel.locator('.pergunte-txn-amt').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.equal(size, width <= 480 ? 12 : 13);
    const tableSize = await panel.locator('.pergunte-txn-amt').first().evaluate(el => getComputedStyle(el).fontVariantNumeric);
    assert.match(tableSize, /tabular-nums/);
    await noOverflow();
    await panel.locator('.pergunte-txns').scrollIntoViewIfNeeded();
    await panel.locator('[data-answer]').first().evaluate(el => { el.parentElement.scrollTop = 0; });
    await page.screenshot({ path: `/tmp/pergunte-lista-${width}.png` });
    await page.locator('#pergunte-question').fill('quanto gastei com comida?');
    await panel.locator('button[type=submit]').click();
    await panel.locator('[data-option]').first().waitFor();
    assert.equal(bodies[1].history.length, 1);
    assert.equal(bodies[1].history[0].question, 'quais foram as 5 maiores?');
    assert.deepEqual(bodies[1].history[0].plan, listing.plan);
    assert.deepEqual(bodies[1].history[0].summary, listing.summary);
    assert.equal(await panel.locator('[data-option]').count(), 3);
    await noOverflow();
    await page.screenshot({ path: `/tmp/pergunte-conversa-${width}.png` });
    await panel.locator('[data-option]').first().click();
    await panel.locator('.pergunte-table').waitFor();
    assert.equal(bodies[2].question, 'Quanto gastei com Mercado em outubro?');
    assert.equal(bodies[2].history.length, 1, 'turno de clarify não vira contexto');
    assert.equal(await panel.locator('[data-answer]').count(), 3);
    const cell = await panel.locator('.pergunte-table td').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.equal(cell, width <= 480 ? 12 : 13);
    await noOverflow();
    assert.deepEqual(errors, []);
    await page.close();
  }
});

const CID = '11111111-1111-4111-8111-111111111111';
const composta = { ok: true, mode: 'tools', conversationId: CID, stopReason: 'end_turn',
  narrative: 'Você gastou R$ 1.350,00 no iFood em 2026; o maior pedido foi de R$ 123,45.',
  blocks: [
    { tool: 'agregar', kind: 'expenses', from: '2026-01-01', to: '2026-11-09', total: 135000, count: 14, groupBy: 'month',
      plan: { kind: 'expenses', flow: 'despesa' },
      rows: [{ label: '2026-09', amount: 45000 }, { label: '2026-10', amount: 60000 }, { label: '2026-11', amount: 30000 }],
      source: { href: '/transacoes?de=2026-01-01&ate=2026-11-09', type: 'transactions', category: null } },
    { tool: 'buscar_transacoes', kind: 'transactions', from: '2026-01-01', to: '2026-11-09', count: 14, shown: 1, total: 135000,
      rows: [{ date: '2026-10-09', payee: 'iFood', category: 'Restaurante', account: 'Conta B', amount: -12345, notes: '' }],
      source: { href: '/transacoes?de=2026-01-01&ate=2026-11-09', type: 'transactions', category: null } }],
  toolTrace: [{ round: 1, name: 'agregar', ok: true }, { round: 1, name: 'buscar_transacoes', ok: true }],
  usage: { tokensIn: 1000, tokensOut: 100, provider: 'anthropic', rounds: 2 }, monthly: { questions: 1, limit: 100 } };
const vazia = { ok: true, mode: 'tools', conversationId: CID, blocks: [], toolTrace: [],
  usage: { tokensIn: 300, tokensOut: 10, provider: 'anthropic', rounds: 1 }, monthly: { questions: 2, limit: 100 } };

const generico = { ok: true, mode: 'tools', conversationId: CID, stopReason: 'end_turn',
  narrative: 'Seu último líquido foi R$ 7.704,77; o FGTS informado é R$ 46.567,50.',
  blocks: [{ tool: 'holerite', kind: 'generic', currency: 'BRL', titleKey: 'holerite',
    colunas: ['liquido', 'poupanca', 'credito', 'diferenca'],
    linhas: [
      { label: '2026-06 · outro', detailKey: 'upcoming', valores: [{ amount: 1250000 }, { amount: 0 }, { amount: null }, { amount: null }] },
      { label: '2026-05 · mensal', detailKey: 'ok', valores: [{ amount: 770477 }, { amount: 82320 }, { amount: 770477 }, { amount: 0 }] },
      { label: '2026-04 · mensal', detailKey: 'ok', valores: [{ amount: 765000 }, { amount: 81000 }, { amount: 765000 }, { amount: -200 }] },
      { label: '2026-03 · mensal', detailKey: 'divergent', valores: [{ amount: 750000 }, { amount: 80000 }, { amount: 740000 }, { amount: -10000 }] },
      { label: '2026-02 · mensal', detailKey: 'ok', valores: [{ amount: 750000 }, { amount: 80000 }, { amount: 750000 }, { amount: 0 }] }],
    rodape: { labelKey: 'ultimo', valores: [{ amount: 770477 }, { amount: 82320 }, { amount: null }, { amount: null }] },
    source: { href: '/holerite', type: 'page', labelKey: 'holeriteSource' } }],
  toolTrace: [{ round: 1, name: 'holerite', ok: true }],
  usage: { tokensIn: 900, tokensOut: 90, provider: 'anthropic', rounds: 2 }, monthly: { questions: 1, limit: 100 } };

test('Pergunte: bloco genérico de ferramenta nova (holerite) sem overflow e na escala de listas', async t => {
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
    await page.route('**/api/pergunte', route => route.fulfill({ json: generico }));
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/dashboard`);
    await page.getByRole('button', { name: 'Pergunte', exact: true }).click();
    const panel = page.locator('#pergunte-panel');
    await panel.locator('[data-empty]').waitFor();
    await page.locator('#pergunte-consent').check();
    await page.locator('#pergunte-question').fill('Qual foi o meu último holerite?');
    await panel.locator('button[type=submit]').click();
    await panel.locator('[data-block]').first().waitFor();
    assert.equal(await panel.locator('.pergunte-generic').count(), 1);
    assert.match(await panel.locator('.pergunte-generic-title').innerText(), /Holerites/);
    assert.match(await panel.locator('.pergunte-narrative').innerText(), /7\.704,77/);
    const level4 = width <= 480 ? 12 : 13;
    assert.equal(await panel.locator('.pergunte-generic td').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize)), level4);
    assert.ok(await panel.locator('.pergunte-generic td.val-pos').count() > 0, 'receita com val-pos');
    assert.ok(await panel.locator('.pergunte-generic td.val-out').count() > 0, 'despesa com val-out');
    const metric = await panel.evaluate(el => {
      const log = /** @type {HTMLElement} */ (el.querySelector('.pergunte-messages'));
      const box = el.getBoundingClientRect();
      return { scroll: log.scrollWidth, client: log.clientWidth, left: box.left, right: box.right, page: document.documentElement.scrollWidth };
    });
    assert.ok(metric.scroll <= metric.client, `overflow horizontal no log @${width}`);
    assert.ok(metric.left >= 0 && metric.right <= width + 1 && metric.page <= width, `painel dentro da tela @${width}`);
    assert.match(await panel.locator('[data-source]').getAttribute('href'), /^\/holerite$/);
    await panel.locator('[data-answer]').first().evaluate(el => { el.scrollIntoView({ block: 'start' }); });
    await page.screenshot({ path: `/tmp/pergunte-generico-${width}.png` });
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('Pergunte: resposta composta com ferramentas (texto + 2 blocos), conversationId e estado vazio, sem overflow', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bodies = [];
    const replies = [composta, vazia];
    await page.route('**/api/pergunte/status', route => route.fulfill({ json: {
      ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
    await page.route('**/api/pergunte', route => { bodies.push(route.request().postDataJSON()); return route.fulfill({ json: replies[bodies.length - 1] }); });
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/dashboard`);
    await page.getByRole('button', { name: 'Pergunte', exact: true }).click();
    const panel = page.locator('#pergunte-panel');
    const noOverflow = async () => {
      const m = await panel.evaluate(el => {
        const log = /** @type {HTMLElement} */ (el.querySelector('.pergunte-messages'));
        const box = el.getBoundingClientRect();
        return { scroll: log.scrollWidth, client: log.clientWidth, left: box.left, right: box.right, page: document.documentElement.scrollWidth };
      });
      assert.ok(m.scroll <= m.client, `overflow horizontal no log @${width}`);
      assert.ok(m.left >= 0 && m.right <= width + 1 && m.page <= width, `painel dentro da tela @${width}`);
    };
    await panel.locator('[data-empty]').waitFor();
    await noOverflow();
    await page.screenshot({ path: `/tmp/pergunte-ferramentas-vazio-${width}.png` });
    await page.locator('#pergunte-consent').check();
    await page.locator('#pergunte-question').fill('quanto gastei no iFood em 2026 e qual foi o maior pedido?');
    await panel.locator('button[type=submit]').click();
    await panel.locator('[data-block]').first().waitFor();
    assert.equal(bodies[0].conversationId, undefined);
    assert.match(await panel.locator('.pergunte-narrative').innerText(), /1\.350,00/);
    assert.equal(await panel.locator('[data-block]').count(), 2);
    assert.equal(await panel.locator('[data-block] .pergunte-table').count(), 1);
    assert.equal(await panel.locator('[data-block] .pergunte-txns li').count(), 1);
    assert.equal(await panel.locator('[data-block] [data-source]').count(), 2);
    const level4 = width <= 480 ? 12 : 13;
    assert.equal(await panel.locator('.pergunte-table td').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize)), level4);
    assert.equal(await panel.locator('.pergunte-txn-amt').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize)), level4);
    await noOverflow();
    await panel.locator('[data-answer]').first().evaluate(el => { el.scrollIntoView({ block: 'start' }); });
    await page.screenshot({ path: `/tmp/pergunte-ferramentas-composta-${width}.png` });
    await page.locator('#pergunte-question').fill('e em setembro?');
    await panel.locator('button[type=submit]').click();
    await panel.locator('.pergunte-empty-answer').waitFor();
    assert.equal(bodies[1].conversationId, CID);
    await noOverflow();
    await page.screenshot({ path: `/tmp/pergunte-ferramentas-sem-dados-${width}.png` });
    await panel.locator('[data-clear]').click();
    await page.locator('#pergunte-question').fill('nova');
    await panel.locator('button[type=submit]').click();
    while (bodies.length < 3) await page.waitForTimeout(50);
    assert.equal(bodies[2].conversationId, undefined, 'Limpar conversa esquece o conversationId');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('Pergunte: consentimento aceito recolhe o aviso, reabre em "Ver detalhes" e desmarcar bloqueia o envio', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    let version = 4;
    await page.route('**/api/pergunte/status', route => route.fulfill({ json: {
      ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: version,
    } }));
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/dashboard`);
    await page.getByRole('button', { name: 'Pergunte', exact: true }).click();
    const panel = page.locator('#pergunte-panel');
    const disclosure = panel.locator('[data-disclosure]');
    const box = panel.locator('.pergunte-consent');
    const summary = panel.getByRole('button', { name: /Envio autorizado nesta sessão/ });
    const submit = panel.locator('button[type=submit]');
    await disclosure.waitFor();
    await page.screenshot({ path: `/tmp/pergunte-consent-antes-${width}.png` });
    assert.equal(await summary.count(), 0);
    await page.locator('#pergunte-consent').check();
    await page.locator('#pergunte-question').fill('Quanto gastei?');
    assert.equal(await disclosure.isVisible(), false);
    assert.equal(await box.isVisible(), false);
    assert.equal(await submit.isDisabled(), false);
    assert.equal(await page.locator('#pergunte-question').evaluate(el => el === document.activeElement), true);
    await page.screenshot({ path: `/tmp/pergunte-consent-depois-${width}.png` });
    await summary.click();
    assert.equal(await disclosure.isVisible(), true);
    assert.equal(await box.isVisible(), true);
    assert.equal(await page.locator('#pergunte-consent').isChecked(), true);
    assert.equal(await summary.isVisible(), false);
    await page.locator('#pergunte-consent').uncheck();
    assert.equal(await disclosure.isVisible(), true);
    assert.equal(await submit.isDisabled(), true);
    await page.locator('#pergunte-consent').check();
    version = 5;
    await panel.locator('[data-close]').click();
    await page.locator('#pergunte-open').click();
    await disclosure.waitFor();
    assert.equal(await page.locator('#pergunte-consent').isChecked(), false);
    assert.equal(await box.isVisible(), true);
    await page.close();
  }
});
