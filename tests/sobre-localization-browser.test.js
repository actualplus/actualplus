// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const {
  ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, loadWebScripts,
} = require('./_web-harness.js');

/** @param {import('playwright').Page} page @param {'en'|'pt-BR'} locale */
async function renderSobre(page, locale) {
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'sobre.html'), 'utf8');
  const { createLocaleContext } = require('../lib/i18n.js');
  const { localizeTemplate } = require('../lib/localized-template.js');
  await page.setContent(`<body>${localizeTemplate(partial, createLocaleContext(locale))}</body>`);
  await addAppCss(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
  await installLocale(page, locale);
  await installSharedFormatters(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    for (const name of ['fmtDateFull', 'fmtLatency']) w[name] = w.Locale.fmt[name];
    w.initPullToRefresh = () => {};
    w.telemetryDevice = () => 'desktop';
    const now = new Date();
    const ago = ms => new Date(now.getTime() - ms).toISOString();
    // `sobre-model.js` compara com o mês LOCAL (`getFullYear`/`getMonth`);
    // o mês da fixture tem que sair do relógio local, não do UTC.
    const localMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const diag = {
      ok: true, version: '2.135.5', uptime: 3600, host: 'cloud',
      abServerUrl: 'http://localhost:5006', actualProbe: { ok: true, ms: 912, at: ago(10 * 60000) },
      syncWindows: [7, 13, 19, 22], lightSyncWindows: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18],
      lastPluggyImport: ago(2 * 3600000), lastOpenFinanceExtract: localMonth,
      nextWake: new Date(now.getTime() + 2 * 3600000 + 5 * 60000).toISOString(),
      llmFailureCount: 0, budgetName: 'Casa', budgetMode: 'envelope',
    };
    for (const field of ['lastMorningBriefing', 'lastDailyEmail', 'lastWeeklyEmail', 'lastMonthlyEmail',
      'lastBig4Email', 'lastMonthlySpending', 'lastBudgetForecastEmail']) diag[field] = ago(3600000);
    w.fetch = async url => {
      const u = String(url);
      const body = u === '/api/diagnostics' ? diag
        : u === '/api/telemetry' ? {
          server: [{ route: '/api/dashboard', p50Ms: 120 }], days: [{}, {}],
          devices: { desktop: {
            routes: [{ route: '/api/dashboard', p50Ms: 180, cacheHitPct: 40, n: 3 }],
            net: { p50Ms: 90, p95Ms: 150 }, newConnPct: 25, protocols: { h2: 3 },
            probe: { n: 2, newConnPct: 50, connect: { p50Ms: 60 } },
            paint: { cache: { p50Ms: 80, p95Ms: 110 }, net: { p50Ms: 200, p95Ms: 260 } },
            reach: { outages: 0, outageMs: 0, maxOutageMs: 0 },
          } },
        }
          : u.startsWith('/api/logs') ? { ok: true, available: true, hasMore: false,
            entries: [{ day: '2026-08-01', time: '14:02', level: 'erro', message: 'sync failed' }] }
            : { ok: true };
      return /** @type {any} */ ({ ok: true, status: 200, json: async () => body, text: async () => '{}' });
    };
  });
  // `_formatNextWakeShort` mora em app.js; o harness não carrega o arquivo
  // inteiro, então extrai só o trecho real para provar o idioma do valor.
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const wakeStart = appJs.indexOf('function _formatNextWakeShort(');
  const wakeEnd = appJs.indexOf('\n}\n', wakeStart);
  await page.evaluate(source => { (0, eval)(source); }, appJs.slice(wakeStart, wakeEnd + 3));
  await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
  await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
  // A faixa de estado prova o primeiro render; a latência só vem ao abrir os
  // Detalhes técnicos, o que cada teste faz quando precisa dela.
  await page.waitForFunction(() => document.getElementById('sb-state')?.hidden === false);
}

test('SOBRE: inglês traduz estado, agenda, e-mails e detalhes técnicos', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await renderSobre(page, 'en');
  assert.equal((await page.locator('.phead-month').innerText()).trim(), 'About');
  assert.match(await page.locator('#sb-state').innerText(), /Connections and routines up to date\./);
  const chips = await page.locator('#sb-state .svc-chip').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(chips, ['Actual', 'Pluggy', 'Emails', 'AI', 'Open Finance']);
  assert.match(await page.locator('#sb-home').textContent(), /What runs today\?/);
  assert.match(await page.locator('#sb-home').textContent(), /Did the emails go out\?/);
  assert.match(await page.locator('#sb-home').textContent(), /On this device/);
  assert.match(await page.locator('#sb-home').textContent(), /Last statement import/);
  const emails = await page.locator('#sb-email-rows .sobre-label').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(emails, ['Daily agenda', 'Daily summary', 'Weekly summary', 'Monthly executive',
    'Conscious Spending Plan', 'Budgeted vs actual', 'Budget and projection', 'Annual review']);
  assert.match(await page.locator('#sb-light').innerText(), /^Quick updates: 8h–18h/);
  assert.match(await page.locator('#sb-wake').innerText(), /^in 2h 5min$/);
  assert.match(await page.locator('#sb-wake').getAttribute('data-tooltip'), /^\d\d:\d\d$/);
  assert.equal(await page.locator('#sb-home #sb-server').count(), 0, 'latência do Actual saiu do Início');
  assert.equal(await page.locator('#sb-home #sb-light').count(), 0, 'nota técnica saiu do Início');

  await page.locator('#sb-more').click();
  assert.equal((await page.locator('#sb-menu').innerText()).trim().split('\n')[0], 'Technical details');
  await page.locator('[data-menu="detalhes"]').click();
  await page.locator('#sb-adv').waitFor({ state: 'visible' });
  await page.locator('#sb-logs-list .sb-logs-row').first().waitFor({ timeout: 15000 });
  assert.match(await page.locator('#sb-adv').textContent(), /Full schedule/);
  assert.match(await page.locator('#sb-adv').textContent(), /Services and versions/);
  assert.match(await page.locator('#sb-server').innerText(), /^912 ms at \d\d:\d\d$/);
  assert.match(await page.locator('#sb-adv').textContent(), /Actual server/);
  // A nota da sincronização leve aparece uma vez só: curta na agenda, completa no tooltip.
  assert.equal(await page.locator('#sb-timeline .sobre-tl-note').count(), 0);
  assert.match(await page.locator('#sb-light').innerText(), /^Quick updates: 8h–18h$/);
  assert.match(await page.locator('#sb-light').getAttribute('data-tooltip'), /At the configured times/);
  assert.match(await page.locator('#sb-adv').textContent(), /Performance/);
  assert.match(await page.locator('#sb-adv').textContent(), /System logs/i);
  assert.match(await page.locator('#sb-perf-facts').innerText(), /Network, round trip \(median\)/);
  assert.match(await page.locator('#sb-logs-bar').innerText(), /Warnings/);
  assert.match(await page.locator('#sb-logs-bar').innerText(), /Updates every 5 s/);
  assert.match(await page.locator('#sb-logs-bar').innerText(), /Pause/);
  assert.match(await page.locator('#sb-logs-list').innerText(), /error/);
  assert.doesNotMatch(await page.locator('#sb-logs-list').innerText(), /\berro\b/);
  assert.doesNotMatch(await page.locator('body').innerText(),
    /Conexões e rotinas em dia|O que roda hoje|Os e-mails saíram|Detalhes técnicos|Registros do sistema|Atualiza a cada/i);
  assert.doesNotMatch(await page.locator('body').innerText(), /\{\{/);
});

test('SOBRE: pt-BR mantém os rótulos de hoje', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderSobre(page, 'pt-BR');
  assert.equal((await page.locator('.phead-month').innerText()).trim(), 'Sobre');
  assert.match(await page.locator('#sb-state').innerText(), /Conexões e rotinas em dia\./);
  const chips = await page.locator('#sb-state .svc-chip').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(chips, ['Actual', 'Pluggy', 'E-mails', 'IA', 'Open Finance']);
  assert.match(await page.locator('#sb-home').textContent(), /O que roda hoje\?/);
  assert.match(await page.locator('#sb-home').textContent(), /Os e-mails saíram\?/);
  const emails = await page.locator('#sb-email-rows .sobre-label').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(emails, ['Agenda do dia', 'Resumo diário', 'Resumo semanal', 'Executivo mensal',
    'Plano Consciente', 'Orçado vs Realizado', 'Orçamento e projeção', 'Revisão anual']);
  assert.match(await page.locator('#sb-light').innerText(), /^Atualizações rápidas: 8h–18h/);
  assert.doesNotMatch(await page.locator('body').innerText(), /\{\{/);
});

test('SOBRE: inglês no WebKit do iPhone mantém rótulos e não transborda', async t => {
  try { await (await webkit.launch({ headless: true })).close(); }
  catch { t.skip('WebKit indisponível'); return; }
  const browser = await webkit.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await renderSobre(page, 'en');
  assert.equal((await page.locator('.phead-month').innerText()).trim(), 'About');
  assert.match(await page.locator('#sb-state').innerText(), /Connections and routines up to date\./);
});

test('SOBRE: títulos-pergunta usam o papel interno canônico (.rpt-title)', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await renderSobre(page, 'pt-BR');
  const estilo = await page.locator('#sb-home .sobre-q-title').first().evaluate(el => {
    const s = getComputedStyle(el);
    return {
      fontSize: s.fontSize, fontWeight: s.fontWeight, letterSpacing: s.letterSpacing,
      textTransform: s.textTransform, color: s.color,
      after: getComputedStyle(el, '::after').content,
      family: s.fontFamily,
    };
  });
  assert.equal(estilo.fontSize, '12px');
  assert.equal(estilo.fontWeight, '600');
  assert.equal(estilo.letterSpacing, '0.96px');
  assert.equal(estilo.textTransform, 'uppercase');
  assert.equal(estilo.after, 'none', 'título interno não leva o filete do .sec-title');
  assert.match(estilo.family, /Plus Jakarta Sans/);
});
