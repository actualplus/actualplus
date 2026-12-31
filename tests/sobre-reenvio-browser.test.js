'use strict';
// @ts-check
// Botão Reenviar da página Sobre: o seletor lista os e-mails, o clique
// passa pelo AppActions.emailResend REAL de web/app.js (fila + poll de
// /api/trigger-status) e o rodapé cabe no iPhone. O mesmo trecho de app.js
// carrega o sync Pluggy e o sync por conta, que passaram a dividir o helper
// `_runQueuedAction` com o reenvio.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const {
  ROOT, addAppCss, chromiumLaunchOptions, loadWebScripts, installSharedFormatters, installLocale,
} = require('./_web-harness.js');

const SOBRE_HTML = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'sobre.html'), 'utf8');

/**
 * Trecho real das ações enfileiradas de web/app.js (de `withPending` até a
 * delegação da topbar). O que o trecho usa do shell — aviso, barra de sync,
 * refresh — entra como registro; o fetch é a fronteira que o teste controla.
 */
function queuedActionsSource() {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const start = appJs.indexOf('async function withPending(');
  const end = appJs.indexOf('// Delegação: botões [data-action]');
  assert.ok(start >= 0 && end > start, 'bloco das ações enfileiradas não encontrado em web/app.js');
  return appJs.slice(start, end);
}

/**
 * Monta a página Sobre com o trecho real de app.js. `trigger` decide a resposta
 * do POST e o resultado do gatilho no poll.
 * @param {import('playwright').Page} page
 * @param {{post?: object, result?: object|null, locale?: string}} [trigger]
 */
async function mountSobre(page, trigger = {}) {
  await page.setContent(`<body>${SOBRE_HTML}</body>`);
  if (trigger.locale) {
    // O locale.js formata com format-shared: sem ele o `Locale` não nasce.
    await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
    await installLocale(page, trigger.locale);
  }
  await page.evaluate(({ source, trigger }) => {
    const w = /** @type {any} */ (window);
    w.__requests = [];
    w.__toasts = [];
    let polls = 0;
    const post = trigger.post ?? { ok: true, queued: true, id: 'pedido' };
    const result = trigger.result === undefined ? { status: 'ok', exitCode: 0 } : trigger.result;
    const reply = (/** @type {any} */ body) => ({ ok: true, status: 200, json: async () => body });
    w.initPullToRefresh = () => {};
    w.fetch = async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
      if (init.method === 'POST') {
        w.__requests.push({ url, body: init.body === undefined ? undefined : JSON.parse(init.body) });
        return reply(post);
      }
      if (url === '/api/trigger-status?id=pedido') {
        polls += 1;
        // O primeiro resultado é de outra aba e não encerra este poll.
        if (polls === 1) return reply({ id: 'outro', active: false, lastResult: { status: 'error' } });
        if (polls === 2) return reply({ id: 'pedido', active: true });
        return reply({ id: 'pedido', active: false, lastResult: result });
      }
      return reply({ ok: true, version: '1.0.0', uptime: 60, abServerUrl: 'http://localhost:5006', syncWindows: [7, 22] });
    };
    // eslint-disable-next-line no-eval
    (0, eval)([
      'let _isDownloading = false;',
      'const _uiText = (key, legacy) => legacy;',
      'const sleep = () => new Promise(r => setTimeout(r, 0));',
      'const fetchWithTimeout = (url, init) => fetch(url, init);',
      'const showToast = (msg, kind) => window.__toasts.push([kind, msg]);',
      'const _showSyncBar = () => {}, _hideSyncBar = () => {}, refreshCurrentPage = async () => {};',
      source,
    ].join('\n'));
  }, { source: queuedActionsSource(), trigger });
  await installSharedFormatters(page);
  await loadWebScripts(page, ['components.js', 'sobre-model.js', 'sobre.js']);
  await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
}

/** Clica em Reenviar e espera o botão voltar (fim do poll). @param {import('playwright').Page} page */
async function resend(page, emailId) {
  await page.selectOption('#sb-resend-email', emailId);
  await page.click('#sb-resend');
  await page.waitForFunction(() => {
    const btn = /** @type {HTMLButtonElement} */ (document.getElementById('sb-resend'));
    return !btn.disabled && /** @type {any} */ (window).__toasts.length >= 2;
  });
  return page.evaluate(() => {
    const w = /** @type {any} */ (window);
    return { requests: w.__requests, toasts: w.__toasts };
  });
}

test('o seletor lista os e-mails na ordem de SobreModel.EMAILS', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await mountSobre(page);
  const opcoes = await page.$$eval('#sb-resend-email option',
    os => os.map(o => [/** @type {HTMLOptionElement} */ (o).value, o.textContent]));
  assert.deepEqual(opcoes, [
    ['morning', 'Agenda do dia'], ['daily', 'Resumo diário'], ['weekly', 'Resumo semanal'],
    ['monthly', 'Executivo mensal'], ['big4', 'Plano Consciente'],
    ['spending', 'Orçado vs Realizado'], ['budget', 'Orçamento e projeção'], ['annual', 'Revisão anual'],
  ]);
  const linhas = await page.$$eval('#sb-emails .sobre-label', ls => ls.map(l => l.textContent));
  assert.equal(linhas.length, 8, 'as linhas de estado continuam no cartão');
});

test('Reenviar manda o e-mail escolhido e avisa o fim do envio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await mountSobre(page);
  const r = await resend(page, 'weekly');
  assert.deepEqual(r.requests, [{ url: '/api/email-resend', body: { email: 'weekly' } }]);
  assert.deepEqual(r.toasts, [
    ['ok', 'Reenviando Resumo semanal…'],
    ['ok', 'Reenvio concluído: Resumo semanal.'],
  ]);
});

test('gatilho que termina com erro vira aviso de falha, nunca de envio concluído', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await mountSobre(page, { result: { status: 'error', exitCode: 1 } });
  const r = await resend(page, 'daily');
  assert.deepEqual(r.toasts.at(-1),
    ['error', 'Reenvio falhou: Resumo diário. O detalhe está nos Registros do sistema.']);
});

test('recusa do servidor (canal desligado) aparece com o motivo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await mountSobre(page, { post: { ok: false, error: 'este e-mail está desligado em Configuração › Notificações' } });
  await page.selectOption('#sb-resend-email', 'budget');
  await page.click('#sb-resend');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length >= 1);
  const toasts = await page.evaluate(() => /** @type {any} */ (window).__toasts);
  assert.deepEqual(toasts, [['error',
    'Não foi possível reenviar Orçamento e projeção: este e-mail está desligado em Configuração › Notificações']]);
});

test('depois do teardown o botão não dispara mais nada', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await mountSobre(page);
  await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.teardown(); });
  await page.click('#sb-resend');
  await page.evaluate(() => new Promise(r => setTimeout(r, 50)));
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__requests), []);
});

test('o sync por conta segue pelo helper da fila, com {id}', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await mountSobre(page);
  const r = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    await w.AppActions.accountSync('acc-1', 'Conta Teste', null);
    return { requests: w.__requests, toasts: w.__toasts };
  });
  assert.deepEqual(r.requests, [
    { url: '/api/import-account', body: { id: 'acc-1' } },
  ]);
  assert.deepEqual(r.toasts, [
    ['ok', 'Importando extrato de Conta Teste…'],
    ['ok', 'Extrato de Conta Teste importado do que já foi coletado.'],
  ]);
});

// WebKit é o motor do iPhone (o app é usado só lá). Sem o binário, o teste se
// declara pulado em vez de falhar — CI sem WebKit não fica vermelha.
test('no iPhone (WebKit, 390px) seletor e botão cabem numa linha, na mesma altura', async t => {
  let browser;
  try { browser = await launchShared(webkit, { headless: true }); } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
  await mountSobre(page);
  await addAppCss(page);
  const m = await page.evaluate(() => {
    const card = /** @type {HTMLElement} */ (document.getElementById('sb-emails')).getBoundingClientRect();
    // A caixa à vista do seletor é o `.sel-wrap`; o select nativo fica dentro dela, invisível.
    const sel = /** @type {HTMLElement} */ (document.getElementById('sb-resend-email')).parentElement.getBoundingClientRect();
    const btn = /** @type {HTMLElement} */ (document.getElementById('sb-resend')).getBoundingClientRect();
    return {
      dentro: sel.left >= card.left && btn.right <= card.right,
      mesmaLinha: Math.abs(sel.top - btn.top) < 1,
      alturas: [Math.round(sel.height), Math.round(btn.height)],
      pagina: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    };
  });
  assert.equal(m.dentro, true, 'seletor e botão dentro do cartão');
  assert.equal(m.mesmaLinha, true, 'seletor e botão na mesma linha');
  assert.equal(m.alturas[0], m.alturas[1], `botão na altura do seletor: ${m.alturas}`);
  assert.ok(m.alturas[1] >= 40, `alvo de toque de pelo menos 40px: ${m.alturas[1]}`);
  assert.equal(m.pagina, true, 'sem rolagem horizontal da página');
});

test('recusa com errorKey vira aviso no idioma da tela', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const [locale, esperado] of [['pt-BR', /não está configurado/], ['en', /not set up/]]) {
    const page = await browser.newPage();
    await mountSobre(page, {
      locale: /** @type {string} */ (locale),
      post: { ok: false, errorKey: 'sobre:http.resendNoSmtp', error: 'texto do servidor' },
    });
    await page.selectOption('#sb-resend-email', 'weekly');
    await page.click('#sb-resend');
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length >= 1);
    const toasts = await page.evaluate(() => /** @type {any} */ (window).__toasts);
    assert.match(toasts[0][1], /** @type {RegExp} */ (esperado));
    await page.close();
  }
});
