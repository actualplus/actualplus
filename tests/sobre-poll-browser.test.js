'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, loadWebScripts, installSharedFormatters } = require('./_web-harness.js');

const SOBRE_HTML = fs.readFileSync(
  path.join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');

// Ponta a ponta no Chromium: o poll real desenha a faixa de estado e os cliques,
// o Esc e o clique fora operam a página montada. O poll, o teardown e as linhas
// de e-mail são testados sem navegador em sobre-poll.test.js.
// O primeiro /api/diagnostics fica sob gate até o teste soltá-lo; os demais
// respondem na hora.
async function mountSobrePoll(browser, diagExtra = {}, { boot = false } = {}) {
  // Abaixo de 1024px a seção de registros não monta e não chama /api/logs.
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  await page.clock.install({ time: new Date('2026-08-01T12:00:00-03:00') });
  const shell = '<head><meta name="app-version" content="2.135.5"></head>'
    + `<body>${SOBRE_HTML}</body>`;
  if (boot) {
    // O endereço importa: o boot só compartilha o diagnóstico na entrada /sobre.
    await page.route('http://sobre.test/sobre', route => route.fulfill({
      contentType: 'text/html', body: shell,
    }));
    await page.goto('http://sobre.test/sobre');
  } else {
    await page.setContent(shell);
  }
  await page.evaluate((extra) => {
    /** @type {any} */ (window).__calls = [];
    let gate = null;
    let gated = false;
    /** @type {any} */ (window).__releaseDiagnostics = () => { if (gate) { gate(); gate = null; } };
    const DIAG = {
      ok: true, version: '2.135.5', uptime: 3600,
      abServerUrl: 'http://localhost:5006', syncWindows: [7, 13, 19, 22],
      ...extra,
    };
    /** @type {any} */ (window).initPullToRefresh = () => {};
    window.fetch = async (url) => {
      const u = String(url);
      /** @type {any} */ (window).__calls.push(u);
      if (u === '/api/diagnostics' && !gated) {
        gated = true;
        gate = await new Promise(resolve => { gate = resolve; });
      }
      return /** @type {any} */ ({ ok: true, status: 200, json: async () => DIAG });
    };
  }, diagExtra);
  await installSharedFormatters(page);
  await loadWebScripts(page, boot
    ? ['boot.js', 'sobre-model.js', 'sobre.js']
    : ['sobre-model.js', 'sobre.js']);
  return page;
}

// A faixa de estado responde "está funcionando?" antes de qualquer detalhe; o
// chip de um serviço que mora nos Detalhes técnicos abre a vista certa.
test('Sobre: faixa de estado, chip que leva aos Detalhes e menu ⋯', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await mountSobrePoll(browser, {
      lastPluggyImport: '2026-08-01T11:00:00-03:00',
      llmFailureCount: 2, llmNextRetry: '2026-08-01T13:00:00-03:00',
    });
    await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
    await page.evaluate(() => { /** @type {any} */ (window).__releaseDiagnostics(); });
    await page.locator('#sb-state:not([hidden])').waitFor();

    const msg = await page.locator('.state-strip-msg').textContent();
    assert.match(msg || '', /^1 item precisa de atenção\./, 'Pluggy de 1h atrás está em dia');
    assert.match(msg || '', /IA: em backoff/);
    assert.equal(await page.locator('#sb-state .state-strip-dot.sdot--bad').count(), 1);
    assert.equal(await page.locator('#sb-home').isVisible(), true);

    await page.click('.svc-chip[data-target="sb-llm"]');
    assert.equal(await page.locator('#sb-adv').isVisible(), true, 'IA mora nos Detalhes técnicos');
    assert.equal(await page.locator('#sb-home').isVisible(), false);
    await page.click('#sb-back');
    assert.equal(await page.locator('#sb-home').isVisible(), true);

    await page.click('#sb-more');
    assert.equal(await page.locator('#sb-menu').isVisible(), true);
    assert.equal(await page.locator('#sb-more').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#sb-menu').isVisible(), false);
    await page.click('#sb-more');
    await page.click('#sb-q-hoje');
    assert.equal(await page.locator('#sb-menu').isVisible(), false, 'clique fora fecha o menu');
    await page.close();
  } finally {
    await browser.close();
  }
});

// Abrir os Detalhes pelo teclado escondia o item de menu que tinha o foco e
// deixava o foco no vazio: o scrollIntoView rola, não muda o foco.
test('Sobre: abrir os Detalhes pelo teclado leva o foco ao conteúdo', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await mountSobrePoll(browser);
    await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
    await page.evaluate(() => { /** @type {any} */ (window).__releaseDiagnostics(); });
    await page.locator('#sb-state:not([hidden])').waitFor();

    await page.locator('#sb-more').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');

    assert.equal(await page.locator('#sb-adv').isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id),
      'sb-back', 'o foco vai para o primeiro controle da vista aberta');
    await page.close();
  } finally {
    await browser.close();
  }
});

// O chip é o atalho para a linha do serviço. Recriar os botões a cada poll
// devolvia o foco ao body no meio da navegação por teclado.
test('Sobre: poll atualiza os chips sem derrubar o foco do teclado', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await mountSobrePoll(browser, {
      lastPluggyImport: '2026-08-01T11:00:00-03:00',
    });
    await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
    await page.evaluate(() => { /** @type {any} */ (window).__releaseDiagnostics(); });
    await page.locator('#sb-state:not([hidden])').waitFor();

    await page.evaluate(() => {
      const chip = /** @type {HTMLElement} */ (document.querySelector('.svc-chip[data-target="sb-pluggy"]'));
      /** @type {any} */ (window).__focusChip = chip;
      chip.focus();
    });
    assert.equal(await page.evaluate(() => document.activeElement === /** @type {any} */ (window).__focusChip), true);

    await page.clock.runFor(30000);
    await page.waitForFunction(() =>
      /** @type {any} */ (window).__calls.filter((/** @type {string} */ u) => u === '/api/diagnostics').length === 2);

    assert.equal(await page.evaluate(() => document.activeElement === /** @type {any} */ (window).__focusChip), true,
      'o mesmo botão continua focado depois do poll');
    assert.equal(await page.locator('#sb-state .svc-chip').count(), 5, 'sem botões duplicados');
    await page.close();
  } finally {
    await browser.close();
  }
});

// Entrar direto em /sobre não pode pedir o mesmo diagnóstico duas vezes: o
// boot.js já o busca para conferir idioma e versão.
test('Sobre: a primeira renderização reusa o diagnóstico pedido pelo boot', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await mountSobrePoll(browser, {}, { boot: true });
    await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
    await page.evaluate(() => { /** @type {any} */ (window).__releaseDiagnostics(); });
    await page.waitForFunction(() => document.querySelectorAll('#sb-state .svc-chip').length === 5);

    const diagCalls = await page.evaluate(() =>
      /** @type {any} */ (window).__calls.filter((/** @type {string} */ u) => u === '/api/diagnostics').length);
    assert.equal(diagCalls, 1, 'o boot e a página compartilham a requisicao em voo');
    assert.match(await page.locator('#sb-h-version').textContent() || '', /v2\.135\.5/);
    await page.close();
  } finally {
    await browser.close();
  }
});
test('Sobre: data exata do status vem por data-tooltip em alvo focável, sem title nativo', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await mountSobrePoll(browser, {
      lastPluggyImport: '2026-07-30T09:15:00-03:00',
      lastOpenFinanceExtract: '2026-06-10T10:00:00-03:00',
    });
    // Mesmo contrato de app.js: alvo de tooltip vira focável depois de renderizar.
    await page.evaluate(() => {
      /** @type {any} */ (window).prepareTooltipTargets = (/** @type {ParentNode} */ root) => {
        root.querySelectorAll('[data-tooltip]').forEach(el => { if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0'); });
      };
    });
    await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
    await page.evaluate(() => { /** @type {any} */ (window).__releaseDiagnostics(); });
    await page.locator('#sb-state:not([hidden])').waitFor();

    for (const id of ['sb-pluggy', 'sb-openfinance']) {
      const el = page.locator('#' + id);
      assert.equal(await el.getAttribute('title'), null, id + ': sem title nativo');
      const tip = await el.getAttribute('data-tooltip');
      assert.ok(tip && tip.length > 0, id + ': data exata em data-tooltip');
      assert.equal(await el.getAttribute('tabindex'), '0', id + ': alvo focável');
      // O Open Finance mora nos Detalhes técnicos (oculto na vista inicial): só o Pluggy foca aqui.
      if (id === 'sb-pluggy') {
        await el.focus();
        assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), id);
      }
    }
    assert.match(await page.locator('#sb-openfinance').getAttribute('data-tooltip') || '', /2026|junho/i);
    assert.equal(await page.locator('#sb-wake').getAttribute('title'), null);
    await page.close();
  } finally {
    await browser.close();
  }
});

test('Sobre: sondagem igual não refaz a agenda; com mudança, refaz', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await mountSobrePoll(browser);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__escopos = [];
      w.prepareTooltipTargets = (/** @type {any} */ root) => w.__escopos.push(root?.id || 'document');
      w.Pages.sobre.init(document.body);
      w.__releaseDiagnostics();
    });
    await page.locator('#sb-timeline .sobre-tl-item').first().waitFor({ state: 'attached' });
    await page.evaluate(() => {
      for (const sel of ['#sb-timeline .sobre-tl-item', '#sb-hours .sobre-hour']) {
        /** @type {any} */ (document.querySelector(sel)).__marca = true;
      }
    });
    const marcados = () => page.evaluate(() => ['#sb-timeline .sobre-tl-item', '#sb-hours .sobre-hour']
      .map(sel => Boolean(/** @type {any} */ (document.querySelector(sel)).__marca)));
    const leituras = () => page.evaluate(() => /** @type {any} */ (window).__escopos.length);

    await page.clock.runFor(31_000);
    assert.ok(await leituras() >= 2, 'a segunda sondagem chegou à tela');
    assert.deepEqual(await marcados(), [true, true]);
    assert.deepEqual([...new Set(await page.evaluate(() => /** @type {any} */ (window).__escopos))],
      ['sb-scroll'], 'tooltips preparados só dentro da página');

    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const real = w.fetch;
      w.fetch = async (/** @type {string} */ u) => {
        const res = await real(u);
        return { ...res, json: async () => ({ ...await res.json(), syncWindows: [8, 20] }) };
      };
    });
    await page.clock.runFor(31_000);
    assert.deepEqual(await marcados(), [false, false]);
    assert.match(await page.locator('#sb-timeline').textContent() || '', /20h/);
  } finally {
    await browser.close();
  }
});
