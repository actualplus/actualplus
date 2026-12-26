// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness');
const { createPlanoLocalizationServer } = require('./_plano-localization-server');
const { screenPayload } = require('./_plano-tela-fixture');

const NOW = '2026-07-15T15:00:00Z';

async function withPlano(payload, run, month = '2026-07') {
  const browser = await chromium.launch(chromiumLaunchOptions());
  const { server, state } = createPlanoLocalizationServer();
  state.locale = 'pt-BR';
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 },
      timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(new Date(NOW));
    await page.route('**/api/plano?*', route => route.fulfill({ json: { ok: true, ...payload } }));
    await page.goto(`http://127.0.0.1:${port}/plano?month=${month}`);
    await page.locator('#pl-content').waitFor({ state: 'visible' });
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}

/** Troca o `cachedFetch` por um controlável e refaz a visita à página. */
const revisit = page => page.evaluate(() => {
  const w = /** @type {any} */ (window);
  w.__calls = w.__calls || [];
  w.cachedFetch = (url, opts) => new Promise(resolve => {
    w.__calls.push({ url, opts, resolve });
  });
  w.Pages.plano.teardown();
  w.Pages.plano.init();
});

test('Plano: revalidação em segundo plano mantém o foco em "Ver cálculo"', async () => {
  const payload = screenPayload({});
  await withPlano(payload, async page => {
    await revisit(page);
    await page.evaluate(json => {
      const call = /** @type {any} */ (window).__calls.find(c => c.url.startsWith('/api/plano'));
      call.resolve({ data: json, fromCache: true });
    }, { ok: true, ...payload });
    await page.locator('.pl-base-toggle').click();
    await page.locator('.pl-base-toggle').focus();
    await page.evaluate(json => {
      /** @type {any} */ (window).__calls.find(c => c.url.startsWith('/api/plano')).opts.onUpdate(json);
    }, { ok: true, ...payload });
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'pl-base-toggle');
    assert.equal(await page.locator('.pl-base-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#pl-base-body').isVisible(), true);
  });
});

test('Plano: resposta e revalidação da visita anterior não alteram a Evolução', async () => {
  await withPlano(screenPayload({}), async page => {
    await revisit(page);
    await revisit(page);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const [old, current] = w.__calls.filter(c => c.url === '/api/horizonte?recorte=evolucao');
      current.resolve({ data: { ok: true, big4: { history: [] } }, fromCache: true });
      w.__old = old;
    });
    const summary = page.locator('#pl-b4h-summary');
    await page.waitForFunction(() => !!document.querySelector('#pl-b4h-summary')?.textContent);
    const before = await summary.innerHTML();
    await page.evaluate(() => {
      const old = /** @type {any} */ (window).__old;
      old.opts.onUpdate({ ok: true, big4: null });
      document.querySelector('#pl-b4h-summary').innerHTML = 'intacto';
      old.opts.onUpdate({ ok: true, big4: { history: [] } });
      old.resolve({ data: { ok: false }, fromCache: false });
    });
    await page.waitForTimeout(100);
    assert.equal(await summary.innerHTML(), 'intacto', before);
    assert.equal(await page.locator('#pl-b4h-status [data-b4h-retry]').count(), 0);
  });
});

for (const [regime, month] of /** @type {const} */ ([['current', '2026-07'],
  ['closed', '2026-06'], ['future', '2026-08']])) {
  test(`Plano: Envelope sem snapshot (${regime}) mostra indisponível, não zero`, async () => {
    const payload = screenPayload({ regime, envelope: true });
    payload.budgetSemantics = { mode: 'envelope', available: false };
    payload.incomplete = true;
    for (const part of [payload.fixos, payload.guiltFree, payload.other]) {
      part.capacity = 0;
      for (const item of part.groups.flatMap(group => group.categories)) {
        Object.assign(item, { allocated: null, carriedIn: null, capacity: null, available: null,
          state: null });
      }
    }
    await withPlano(payload, async page => {
      const notice = page.locator('.pl-envelope-unavailable');
      assert.equal(await notice.count(), 1);
      assert.equal(await notice.locator('[data-planned-retry]').count(), 1);
      const head = await page.locator('#pl-head').innerText();
      assert.doesNotMatch(head, /capacidade[^\n]*R\$\s?0,00/i);
      assert.equal(await page.locator('.pl-cat-col-budget').count(), 0);
      if (regime === 'future') {
        const fixed = page.locator('.pl-score-row[data-pillar="fixed"]');
        assert.match(await fixed.innerText(), /indisponível/);
      } else {
        assert.match(head, /capacidade indisponível/);
        assert.match(await page.locator('.pl-cat-col--fixed .pl-cat-col-total').innerText(), /\d/);
      }
    }, month);
  });
}

test('Plano: o pré-carregamento não revalida o histórico já guardado', async () => {
  await withPlano(screenPayload({}), async page => {
    const calls = await page.evaluate(async () => {
      const w = /** @type {any} */ (window);
      const seen = [];
      const real = w.cachedFetch;
      w.cachedFetch = (url, opts) => { seen.push({ url, revalidate: opts?.revalidate }); return real(url, opts); };
      await w.Pages.plano.prefetch();
      return seen.filter(call => call.url.startsWith('/api/horizonte'));
    });
    assert.deepEqual(calls, [{ url: '/api/horizonte?recorte=evolucao', revalidate: false }]);
  });
});
