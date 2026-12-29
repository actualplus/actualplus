'use strict';
// @ts-check
/* global document */
require('./_setup');

/** Leitura que falha termina em aviso com nova tentativa, e a tentativa traz o conteúdo. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const h = require('./_robustez.js');

const CASOS = [
  { page: 'configuracao', route: '/api/config', box: '#cfg-error', content: '#cfg-content' },
  { page: 'configuracao', route: '/api/config/sources', box: '#cfg-sources-warn', content: '#cfg-content' },
  { page: 'setup', route: '/api/setup/config', box: '#setup-error', content: '#setup-content' },
  { page: 'sobre', route: '/api/diagnostics', box: '#sb-diag-status', content: '#sb-state' },
];

test('aviso com nova tentativa, nas duas larguras', { timeout: 120000 }, async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const origin = (await h.server.startSweepServer(t, 'pt-BR', 'full')).origin;
  for (const { page, route, box, content } of CASOS) {
    for (const width of [390, 1440]) {
      await t.test(`${route} em ${width}px`, async () => {
        const s = await h.openSweep(browser, origin);
        await s.page.setViewportSize({ width, height: 900 });
        s.plan.act = requested => (requested === route ? 500 : null);
        await h.load(s, page);
        const retry = s.page.locator(`${box} [data-retry]`);
        await retry.waitFor();
        const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `estoura ${overflow}px`);
        const cut = await retry.evaluate(button => {
          const label = document.createRange();
          label.selectNodeContents(button);
          const text = label.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return Math.max(box.top - text.top, text.bottom - box.bottom);
        });
        assert.ok(cut <= 0, `rótulo passa ${cut}px da altura do botão`);
        if (process.env.CAPTURAS) {
          await s.page.screenshot({ path: path.join(process.env.CAPTURAS, `${page}-${route.split('/').pop()}-${width}.png`) });
        }
        s.plan.act = () => null;
        await retry.click();
        await h.settle(s);
        await s.page.locator(box).waitFor({ state: 'hidden' });
        await s.page.locator(content).waitFor();
        assert.deepEqual(s.errors, []);
        await s.context.close();
      });
    }
  }
});

test('fetchWithTimeout: o prazo segue valendo depois dos cabeçalhos', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  const [fn] = source.match(/^async function fetchWithTimeout\([\s\S]*?\n}\n/m) || [];
  /** @type {AbortSignal|undefined} */
  let signal;
  const fetch = async (/** @type {string} */ _url, /** @type {RequestInit} */ init) => {
    signal = init.signal || undefined;
    return {};
  };
  const run = vm.runInNewContext(`(${fn})`, { fetch, AbortController, setTimeout, clearTimeout });
  await run('/api/x', {}, 5000);
  t.mock.timers.tick(5000);
  assert.equal(signal?.aborted, true);
});

test('Sobre: a mesma falha repetida mantém o foco no botão de repetir', { timeout: 60000 }, async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const origin = (await h.server.startSweepServer(t, 'pt-BR', 'full')).origin;
  const s = await h.openSweep(browser, origin);
  await s.page.clock.install();
  /** @type {500|'invalid'} */
  let falha = 500;
  s.plan.act = requested => (requested === '/api/diagnostics' ? falha : null);
  await h.load(s, 'sobre');
  const retry = s.page.locator('#sb-diag-status [data-retry]');
  await retry.focus();
  const original = await retry.elementHandle();
  const sondagem = async () => {
    const lida = s.page.waitForResponse(r => r.url().endsWith('/api/diagnostics'));
    await s.page.clock.fastForward(31000);
    await lida;
    await h.settle(s);
  };

  await sondagem();
  await sondagem();
  assert.equal(await original.evaluate(el => el === document.activeElement), true);

  falha = 'invalid';
  await sondagem();
  assert.match(await s.page.locator('#sb-diag-status').innerText(), /erro ao mostrar os dados/);
  await s.context.close();
});
