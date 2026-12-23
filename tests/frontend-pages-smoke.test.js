'use strict';
// @ts-check
require('./_setup');

/**
 * Smoke de página inteira: carrega as 9 páginas no Chromium contra o fake
 * server das fixtures — o mesmo chrome/ordem de scripts da produção — e falha
 * em QUALQUER erro de JS ou estado de erro visível.
 *
 * Existe porque os testes por página stubam os globais de app.js e por isso não
 * enxergam o contrato entre os arquivos. Um refactor que remove uma variável
 * ainda usada adiante (`m is not defined`) passa por todos eles e só aparece na
 * tela. Este é o teste que pega isso.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
// Require concatenado (mesma convenção de tests/dashboard-browser.test.js): o
// caminho literal puxaria tools/screenshots/generate.js — que não é @ts-check —
// para dentro do programa do tsc, quebrando `npm run typecheck`.
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { MANAGED_ATTRS } = require('../web/privacy.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const PAGES = ['dashboard', 'contas', 'transacoes', 'plano', 'agendamentos', 'holerite', 'relatorios', 'insights', 'forecast', 'automacao', 'sobre',
  'mercado', 'mais'];

// Cada página expõe o container que só fica visível depois do primeiro render.
const CONTENT_ID = {
  dashboard: '#dash-content',
  contas: '#cnt-content',
  transacoes: '#trx-content',
  plano: '#pl-content',
  relatorios: '#rel-content',
  insights: '#ins-content',
  forecast: '#fc-content',
  automacao: '#ir-content',
  mercado: '#mkt-content',
  agendamentos: '#ag-content',
  holerite: '#hol-content',
  mais: '#mais-content',
};

/** Dinheiro visível em texto ou em atributo de tooltip/acessibilidade.
 * O canvas é coberto à parte por tests/charts-money.test.js.
 * @param {import('playwright').Page} page
 * @param {string[]} attrs
 * @returns {Promise<string|null>} */
function moneyLeak(page, attrs) {
  return page.evaluate((names) => {
    const rx = /(?:R\$|US\$)[ \u00A0]*\d/;
    if (rx.test(document.body.innerText)) return 'texto';
    const selector = names.map((name) => '[' + name + ']').join(',');
    for (const el of document.querySelectorAll(selector)) {
      for (const name of names) {
        const value = el.getAttribute(name);
        if (value && rx.test(value)) return name;
      }
    }
    return null;
  }, attrs);
}

test('todas as páginas carregam sem erro de JS e revelam conteúdo', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // closeAllConnections antes do close: o service worker registrado pelas
  // páginas mantém sockets keep-alive abertos, e `close()` sozinho espera por
  // eles — segurava o encerramento do teste por ~3 min.
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const pageKey of PAGES) {
    const page = await browser.newPage();
    /** @type {string[]} */ const errors = [];
    page.on('pageerror', error => errors.push(`${pageKey}: ${error.message}`));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(`${pageKey} (console): ${message.text()}`);
    });

    // 'domcontentloaded', não 'networkidle': o service worker e o poll de versão
    // mantêm a rede ocupada por ~25s por página. Quem define "pronto" aqui é o
    // container de conteúdo ficar visível, que é o contrato de render da página.
    await page.goto(`http://127.0.0.1:${port}/${pageKey}`, { waitUntil: 'domcontentloaded' });

    const contentSelector = CONTENT_ID[pageKey];
    if (contentSelector) {
      await page.locator(contentSelector).waitFor({ state: 'visible', timeout: 15000 });
      // A mensagem só é montada quando falha: `innerText()` num locator sem
      // match espera o timeout inteiro (30s) antes de rejeitar, e um template
      // literal no argumento de mensagem do assert é avaliado sempre — inclusive
      // no caminho feliz.
      const errorBox = page.locator('.db-error:not([hidden])');
      const errorCount = await errorBox.count();
      if (errorCount > 0) {
        assert.fail(`${pageKey} mostrou estado de erro: `
          + await errorBox.first().innerText().catch(() => '(sem texto)'));
      }
    }

    // Nenhum valor monetário pode sair como NaN/undefined — é o sintoma clássico
    // de regra de formatação quebrada ou de campo lido com o nome errado.
    const body = await page.locator('body').innerText();
    assert.ok(!/R\$\s*NaN|undefined\/undefined|\bNaN\b/.test(body),
      `${pageKey} imprimiu NaN/undefined na tela`);
    // Invariante do escopo, medido ANTES de mascarar (depois os dígitos viram
    // "•"): `.prv` é dinheiro/compacto E NADA MAIS — um `.prv` misto (dinheiro
    // + data/contagem) esconde o que não é dinheiro.
    const prvForaDoEscopo = await page.evaluate(() => {
      // Sufixos compactos: "mil/mi/bi" (valor com símbolo) e "k/K" (célula do
      // calendário, sem espaço — "−2,9k" no pt-BR e "−2.9K" no en).
      const money = /[−+\u2212]?(?:R\$|US\$)[ \u00A0]*\d[\d.,\s]*(mil|mi|bi|[kK])?/;
      const moneyG = new RegExp(money.source, 'g');
      const compact = /^[−+\u2212]?\d[\d.,\s]*(mil|mi|bi|[kK])?$/;
      for (const el of document.querySelectorAll('.prv')) {
        const txt = (el.textContent || '').trim();
        if (!txt || txt === '—') continue;
        if (compact.test(txt)) continue;
        if (!money.test(txt)) return txt.slice(0, 40);
        const rest = txt.replace(moneyG, '').trim();
        if (/\d/.test(rest) || rest.includes('%')) return txt.slice(0, 40);
      }
      return null;
    });
    assert.equal(prvForaDoEscopo, null, `${pageKey} .prv fora do escopo: ${prvForaDoEscopo}`);
    // Modo privacidade: nenhum valor monetário pode sobrar — nem no texto
    // visível, nem em data-tooltip/aria-label/title/alt. É o guardião que pega
    // o "Para onde foi o dinheiro".
    const hadMoney = !!(await moneyLeak(page, MANAGED_ATTRS));
    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => document.body.classList.contains('privacy-mode'));
    // Deixa um fetch já em voo terminar antes de medir — o observer mascara o
    // que chegar, mas a asserção precisa de uma janela estável.
    await page.waitForTimeout(150);
    const leak = await moneyLeak(page, MANAGED_ATTRS);
    assert.equal(leak, null, `${pageKey} vazou valor no modo privacidade (${leak})`);
    // Contrato do motor: com o modo ligado, NENHUM .prv guarda dígito (pega o
    // dinheiro compacto sem símbolo, ex.: "−2,9k", que o regex não vê) nem
    // percentual (.prv é só dinheiro; "%" fica visível).
    const prvBad = await page.evaluate(() => {
      for (const el of document.querySelectorAll('.prv')) {
        const txt = el.textContent || '';
        if (/\d/.test(txt)) return 'dígito: ' + txt.trim().slice(0, 40);
        if (txt.includes('%')) return 'percentual: ' + txt.trim().slice(0, 40);
      }
      return null;
    });
    assert.equal(prvBad, null, `${pageKey} .prv fora do escopo (${prvBad})`);
    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => !document.body.classList.contains('privacy-mode'));
    const leftover = await page.evaluate(
      () => document.querySelectorAll('[data-prv-masked]').length,
    );
    assert.equal(leftover, 0, `${pageKey} deixou marcas data-prv-masked no OFF`);
    if (hadMoney) {
      assert.ok(
        await moneyLeak(page, MANAGED_ATTRS),
        `${pageKey} não restaurou os valores ao desligar`,
      );
    }
    if (pageKey === 'automacao') {
      assert.ok(!/account_on_budget|como “”/.test(body),
        'automacao mostrou identificadores internos ou rótulos vazios');
      assert.match(body, /categoria estiver vazia/,
        'automacao não materializou a condição REGULAR de categoria vazia');
    }

    assert.deepEqual(errors, [], `${pageKey} registrou erros de JS`);
    await page.close();
  }
});

test('navegação SPA marca Dashboard ativo em desktop e mobile', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    await page.goto(`http://127.0.0.1:${port}/forecast`, { waitUntil: 'domcontentloaded' });
    await page.locator('#fc-content').waitFor({ state: 'visible', timeout: 15000 });

    // Projeção não tem aba própria desde 03/10/2026: a aba Mais é a seção
    // dela — selecionada, mas sem dizer que é a página atual.
    const maisTab = page.locator('a.mtab[href="/mais"]');
    assert.equal(await maisTab.getAttribute('aria-current'), 'true',
      'aba Mais sem aria-current="true" na Projeção');
    assert.ok(await maisTab.evaluate(el => el.classList.contains('active')),
      'aba Mais sem classe active na Projeção');
    assert.equal(await page.locator('a.sb-item[href="/forecast"]').getAttribute('aria-current'), 'page');

    const dashboardLink = viewport.width < 600
      ? page.locator('a.mtab[href="/"]')
      : page.locator('a.sb-item[href="/"]');
    await dashboardLink.click();
    await page.waitForURL(`http://127.0.0.1:${port}/`);
    await page.locator('#dash-content').waitFor({ state: 'visible', timeout: 15000 });

    for (const selector of ['a.sb-item[href="/"]', 'a.mtab[href="/"]']) {
      const link = page.locator(selector);
      assert.equal(await link.getAttribute('aria-current'), 'page',
        `${selector} sem aria-current em ${viewport.width}px`);
      assert.ok(await link.evaluate(element => element.classList.contains('active')),
        `${selector} sem active em ${viewport.width}px`);
    }
    // Projeção (sidebar) e a aba Mais repousam: nenhuma marca de página.
    for (const selector of ['a.sb-item[href="/forecast"]', 'a.mtab[href="/mais"]']) {
      const link = page.locator(selector);
      assert.equal(await link.getAttribute('aria-current'), null,
        `${selector} permaneceu ativo em ${viewport.width}px`);
    }
    await page.close();
  }
});

test('Projeção: erro a 390px não estoura a altura do botão e mantém a navegação inferior', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await page.goto(`http://127.0.0.1:${port}/forecast`, { waitUntil: 'domcontentloaded' });
  await page.locator('#fc-content').waitFor({ state: 'visible', timeout: 15000 });

  await page.evaluate(() => {
    const el = /** @type {HTMLElement} */ (document.querySelector('#fc-error'));
    el.hidden = false;
    /** @type {any} */ (window).mountErrorState(el,
      'Não foi possível carregar os dados. Detalhe técnico: Missing translation: forecast:cash.estimatedDetail.payments',
      () => {});
  });

  const button = page.locator('#fc-error [data-retry]');
  await button.waitFor({ state: 'visible' });
  const box = await button.evaluate(el => ({
    text: el.textContent || '',
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    height: el.getBoundingClientRect().height,
  }));
  assert.match(box.text, /Tentar novamente/);
  assert.ok(box.scrollHeight <= box.clientHeight + 1,
    `o rótulo do botão estourou a própria altura (${box.scrollHeight} > ${box.clientHeight})`);
  assert.ok(box.height >= 28, 'o botão perdeu o piso de altura');
  assert.equal(await page.locator('.mobile-tabbar').isVisible(), true, 'a navegação inferior sumiu no erro');
  assert.equal(await page.locator('a.mtab[href="/mais"]').isVisible(), true, 'a aba Mais ficou inacessível');
});
