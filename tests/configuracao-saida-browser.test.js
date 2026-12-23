'use strict';
require('./_setup');

/**
 * Configuração: consultas de modelos fora de ordem, teardown limpo e guarda de
 * saída com alterações não salvas (canLeave + beforeunload).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { comPagina, abrirConexao } = require('./_configuracao-harness.js');

/** Intercepta /api/config/llm-models: cada chamada fica pendente até o teste soltar.
 * @param {import('playwright').Page} page */
async function interceptaModelos(page) {
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    const orig = w.fetch;
    w.__pend = [];
    w.fetch = (/** @type {any} */ u, /** @type {any} */ i) => {
      if (!String(u).includes('/api/config/llm-models')) return orig(u, i);
      return new Promise(res => w.__pend.push({ provider: JSON.parse(i.body).provider,
        solta: (/** @type {any} */ data) => res({ ok: true, status: 200, json: async () => data }) }));
    };
  });
}

test('resposta da chave anterior chegando depois não sobrescreve a da atual', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() => document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await interceptaModelos(page);
    const campo = page.locator('[data-path="llm.anthropic.apiKey"]');
    await campo.fill('sk-primeira');
    await page.waitForFunction(() => /** @type {any} */ (window).__pend.length >= 1);
    const n1 = await page.evaluate(() => /** @type {any} */ (window).__pend.length);
    await campo.fill('sk-segunda');
    await page.waitForFunction(n => /** @type {any} */ (window).__pend.length > n, n1);
    await page.evaluate(n => {
      const pend = /** @type {any} */ (window).__pend;
      const lista = (/** @type {string} */ id) => ({ ok: true, available: true, models: [{ id, label: id }] });
      for (const p of pend.slice(n)) p.solta(lista('modelo-atual'));
      for (const p of pend.slice(0, n)) p.solta(lista('modelo-velho'));
    }, n1);
    await page.waitForFunction(() => document.querySelector('[data-path="llm.anthropic.model"] option[value^="modelo-"]'));
    await page.waitForTimeout(100);
    assert.equal(await page.locator('[data-path="llm.anthropic.model"] option[value="modelo-velho"]').count(), 0);
    assert.equal(await page.locator('[data-path="llm.anthropic.model"] option[value="modelo-atual"]').count(), 1);
  });
});

test('teardown cancela o debounce e invalida consulta pendente, sem erro de página', async () => {
  await comPagina(async page => {
    const erros = [];
    page.on('pageerror', e => erros.push(e.message));
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() => document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await interceptaModelos(page);
    // debounce pendente
    await page.locator('[data-path="llm.anthropic.apiKey"]').fill('sk-x');
    await page.evaluate(() => /** @type {any} */ (window).Pages.configuracao.teardown());
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__pend.length), 0, 'debounce disparou após o teardown');
    assert.deepEqual(erros, []);
  });
  await comPagina(async page => {
    const erros = [];
    page.on('pageerror', e => erros.push(e.message));
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() => document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await interceptaModelos(page);
    await page.locator('[data-path="llm.anthropic.apiKey"]').fill('sk-y');
    await page.waitForFunction(() => /** @type {any} */ (window).__pend.length >= 1);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.Pages.configuracao.teardown();
      for (const p of w.__pend) p.solta({ ok: true, available: true, models: [] });
    });
    await page.waitForTimeout(200);
    assert.deepEqual(erros, []);
  });
});

test('canLeave pergunta por confirmDialog só com alterações não salvas; beforeunload some no teardown', async () => {
  await comPagina(async page => {
    /** @type {string[]} */ const nativos = [];
    page.on('dialog', dialog => { nativos.push(dialog.type()); void dialog.dismiss(); });
    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = false; });
    const pode = () => page.evaluate(async () => await /** @type {any} */ (window).Pages.configuracao.canLeave());
    const perguntas = () => page.evaluate(() => /** @type {any} */ (window).__confirmBodies.length);
    const bloqueia = () => page.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    assert.equal(await pode(), true);
    assert.equal(await perguntas(), 0, 'sem edição não pergunta');
    assert.equal(await bloqueia(), false);

    await abrirConexao(page, 'llm');
    await page.locator('[data-path="llm.anthropic.apiKey"]').fill('sk-nova');
    assert.equal(await pode(), false, 'recusou: fica na página');
    assert.match(await page.evaluate(() => /** @type {any} */ (window).__confirmBodies[0].text), /não salvas|unsaved/i);
    assert.equal(await bloqueia(), true);
    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = true; });
    assert.equal(await pode(), true, 'confirmou: pode sair');
    assert.deepEqual(nativos, [], 'nenhum window.confirm nativo');

    await page.evaluate(() => /** @type {any} */ (window).Pages.configuracao.teardown());
    assert.equal(await bloqueia(), false, 'beforeunload removido no teardown');
  });
});
