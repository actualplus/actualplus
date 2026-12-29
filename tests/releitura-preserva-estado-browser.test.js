'use strict';
// @ts-check
/* global window, document */
require('./_setup');

/**
 * Releitura em segundo plano (sincronização, volta da conexão): o dado novo
 * aparece, o que a pessoa abriu ou digitou fica, e o que sumiu não volta.
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const h = require('./_robustez.js');

/** @param {import('node:test').TestContext} t @param {string} key */
async function abre(t, key) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const origin = (await h.server.startSweepServer(t, 'pt-BR', 'full')).origin;
  const s = await h.openSweep(browser, origin);
  await h.load(s, key);
  return s;
}

/** Relê como depois de uma sincronização, com as respostas reescritas por `rewrite`. */
async function rele(s, path, rewrite) {
  s.plan.act = asked => (asked === path ? rewrite : null);
  await s.page.evaluate(() => /** @type {any} */ (window).refreshCurrentPage());
  await h.settle(s);
  await s.page.clock.fastForward(1500);
  await h.settle(s);
}

test('Transações: a busca fica e filtra o dado novo', async t => {
  const s = await abre(t, 'transacoes');
  const row = s.page.locator('#trx-list .txn-desc').first();
  const termo = 'releitura';
  await s.page.fill('#f-search', termo);
  await h.settle(s);
  assert.equal(await row.count(), 0, 'o termo não existe antes da releitura');
  await rele(s, '/api/transacoes', body => ({ ...body,
    transactions: body.transactions.map((tx, i) => (i ? tx : { ...tx, payee: termo, payeeName: termo,
      notes: termo })) }));
  assert.equal(await s.page.inputValue('#f-search'), termo);
  assert.equal(await row.count(), 1);
  assert.deepEqual(s.errors, []);
});

test('Transações no telefone: a folha aberta fica, e sai com o lançamento apagado', async t => {
  const s = await abre(t, 'transacoes');
  await s.page.setViewportSize({ width: 390, height: 844 });
  await s.page.locator('#trx-list [data-txn-sheet]').first().click();
  const sheet = s.page.locator('dialog[open]');
  await sheet.waitFor();
  const titulo = (await sheet.innerText()).split('\n')[0];
  await rele(s, '/api/transacoes', body => ({ ...body, releitura: 1 }));
  assert.equal((await sheet.innerText()).split('\n')[0], titulo);
  await rele(s, '/api/transacoes', body => ({ ...body, transactions: [] }));
  assert.equal(await sheet.count(), 0);
  assert.deepEqual(s.errors, []);
});

test('Dashboard: a parcela aberta continua aberta e some com o lançamento', async t => {
  const s = await abre(t, 'dashboard');
  const abertas = s.page.locator('details.txn-installment[open]');
  const parcela = s.page.locator('details.txn-installment:visible').first();
  await parcela.locator('summary').click();
  const chave = await parcela.getAttribute('data-keep');
  assert.ok(chave, 'a parcela tem identidade estável');
  await rele(s, '/api/dashboard', body => ({ ...body, releitura: 1 }));
  assert.equal(await abertas.getAttribute('data-keep'), chave);
  const semParcela = body => JSON.parse(JSON.stringify(body,
    (key, value) => (key === 'installment' ? null : value)));
  s.plan.act = path => (['/api/dashboard', '/api/transacoes'].includes(path) ? semParcela : null);
  await s.page.evaluate(() => /** @type {any} */ (window).refreshCurrentPage());
  await h.settle(s);
  await s.page.clock.fastForward(1500);
  await h.settle(s);
  assert.equal(await s.page.locator(`details[data-keep="${chave}"]`).count(), 0);
  assert.deepEqual(s.errors, []);
});

test('Insights: simulador aberto, valor digitado e foco sobrevivem', async t => {
  const s = await abre(t, 'insights');
  await s.page.click('details[data-dr-sim] > summary');
  await s.page.fill('#ins-dr-valor', '1234');
  await rele(s, '/api/insights/divida-ou-reserva', body => ({ ...body, releitura: 1 }));
  assert.equal(await s.page.locator('details[data-dr-sim]').getAttribute('open'), '');
  assert.equal(await s.page.inputValue('#ins-dr-valor'), '1234');
  assert.equal(await s.page.evaluate(() => document.activeElement?.id), 'ins-dr-valor');
  assert.deepEqual(s.errors, []);
});

test('Setup: sem mexer, a releitura traz o dado novo; mexido, fica o digitado', async t => {
  const s = await abre(t, 'setup');
  const comUrl = url => body => ({ ...body,
    values: { ...body.values, actual: { ...body.values?.actual, serverUrl: url } } });
  await rele(s, '/api/setup/config', comUrl('http://novo.exemplo'));
  assert.equal(await s.page.inputValue('#setup-f-serverUrl'), 'http://novo.exemplo');
  await s.page.fill('#setup-f-serverUrl', 'http://digitado.exemplo');
  await rele(s, '/api/setup/config', comUrl('http://outro.exemplo'));
  assert.equal(await s.page.inputValue('#setup-f-serverUrl'), 'http://digitado.exemplo');
  assert.deepEqual(s.errors, []);
});

/** Relê segurando a resposta de `path`, roda `digita` com ela em voo e só então a solta. */
async function releSegurando(s, path, rewrite, digita) {
  s.plan.act = asked => (asked === path ? 'hold' : null);
  await s.page.evaluate(() => { void /** @type {any} */ (window).refreshCurrentPage(); });
  await h.settle(s);
  assert.equal(s.held.length, 1, `a releitura de ${path} está em voo`);
  await digita();
  s.plan.act = () => null;
  await s.held.shift().go(rewrite);
  await h.settle(s);
}

test('Setup: o digitado com a releitura em voo não é apagado', async t => {
  const s = await abre(t, 'setup');
  await releSegurando(s, '/api/setup/config',
    body => ({ ...body, values: { ...body.values, actual: { serverUrl: 'http://novo.exemplo' } } }),
    () => s.page.fill('#setup-f-serverUrl', 'http://digitado.exemplo'));
  assert.equal(await s.page.inputValue('#setup-f-serverUrl'), 'http://digitado.exemplo');
  assert.deepEqual(s.errors, []);
});

test('Automação: a busca continua à mão e o texto fica com a releitura em voo', async t => {
  const s = await abre(t, 'automacao');
  await releSegurando(s, '/api/import-rules/proposals/queue', null, async () => {
    await s.page.fill('#ir-query', 'mercado', { timeout: 1000 });
  });
  assert.equal(await s.page.inputValue('#ir-query'), 'mercado');
  assert.equal(await s.page.evaluate(() => document.activeElement?.id), 'ir-query');
  assert.deepEqual(s.errors, []);
});

test('Transações: o favorecido digitado na revisão fica com a releitura em voo', async t => {
  const s = await abre(t, 'transacoes');
  const pendente = { id: 'sem-favorecido', date: '2026-03-10', amount: -1000,
    description: 'Compra', accountName: 'Cartão' };
  const revisao = body => ({ ...body, ok: true, transactions: [pendente], suggestions: {} });
  const comPendencia = body => ({ ...body, reviewCounts: { category: 0, payee: 1 } });
  s.plan.act = path => (path === '/api/transacoes' ? comPendencia
    : path === '/api/payee-suggestions' ? revisao : null);
  await s.page.evaluate(() => /** @type {any} */ (window).refreshCurrentPage());
  await h.settle(s);
  const campo = s.page.locator('#trx-payee .uncat-payee-input');
  await s.page.locator('#trx-payee [aria-expanded="false"]').click();
  await campo.fill('Antes');
  s.plan.act = path => (path === '/api/transacoes' ? comPendencia
    : path === '/api/payee-suggestions' ? 'hold' : null);
  await s.page.evaluate(() => { void /** @type {any} */ (window).refreshCurrentPage(); });
  await h.settle(s);
  await s.page.clock.fastForward(1500);
  await h.settle(s);
  assert.equal(s.held.length, 1, 'a revisão está em voo');
  await campo.fill('Antes e durante', { timeout: 1000 });
  await s.held.shift().go(revisao);
  await h.settle(s);
  assert.equal(await campo.inputValue(), 'Antes e durante');
  assert.equal(await campo.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(s.errors, []);
});

test('página sem releitura própria não é remontada com texto não aplicado', async t => {
  const s = await abre(t, 'mais');
  await s.page.evaluate(() => {
    Object.assign(window, { refreshMountedPage: () => null });
    document.getElementById('page-content')?.insertAdjacentHTML('beforeend', '<textarea id="nota"></textarea>');
  });
  await s.page.fill('#nota', 'rascunho');
  await s.page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
  await rele(s, '/api/nada', null);
  assert.equal(await s.page.inputValue('#nota'), 'rascunho');
  await s.page.fill('#nota', '');
  await s.page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
  await rele(s, '/api/nada', null);
  // Sem rascunho, remonta: a troca de documento é assíncrona.
  await s.page.locator('#nota').waitFor({ state: 'detached' });
  assert.deepEqual(s.errors, []);
});
