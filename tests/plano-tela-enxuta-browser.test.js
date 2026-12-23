// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness');
const { createPlanoLocalizationServer } = require('./_plano-localization-server');
const { screenPayload, LONG_NAME } = require('./_plano-tela-fixture');

const NOW = '2026-07-15T15:00:00Z';
const MONTHS = { current: '2026-07', closed: '2026-06', future: '2026-08' };

async function withPage(engine, viewport, run) {
  const browser = await engine.launch(engine === chromium ? chromiumLaunchOptions() : {});
  const { server, state } = createPlanoLocalizationServer();
  state.locale = 'pt-BR';
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const page = await browser.newPage({ viewport, timezoneId: 'America/Sao_Paulo',
      serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(new Date(NOW));
    const open = async (options, mutate) => {
      const payload = screenPayload(options);
      mutate?.(payload);
      await page.unroute('**/api/plano?*');
      await page.route('**/api/plano?*', route => route.fulfill(
        { json: { ok: true, ...payload } }));
      await page.goto(`http://127.0.0.1:${port}/plano?month=${MONTHS[options.regime ?? 'current']}`);
      await page.locator('#pl-content').waitFor({ state: 'visible' });
    };
    await run(page, open);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}

const moneyTips = page => page.locator('#pl-content [data-tooltip]').evaluateAll(nodes => nodes
  .map(node => (node.getAttribute('data-tooltip') || '').replace('De cada R$ 100', ''))
  .filter(tip => /R\$\s?[\d−-]/.test(tip)));

const toCents = text => Number(text.replace(/[^\d−-]/g, '').replace('−', '-'));

for (const [engine, width] of /** @type {const} */ ([[chromium, 1440], [chromium, 360],
  [webkit, 390]])) {
  test(`Plano enxuto ${engine.name()} ${width}px: página fechada e aberta`, async () => {
    await withPage(engine, { width, height: 900 }, async (page, open) => {
      await open({});
      assert.match(await page.locator('.pl-unexplained').innerText(), /Diferença não explicada/);
      assert.equal(await page.locator('.pl-plan-hd .pill').count(), 1);
      assert.equal(await page.locator('.pl-score-toggle').count(), 1, 'só Investimentos abre');
      assert.deepEqual(await moneyTips(page), []);

      await page.locator('.pl-score-toggle').click();
      await page.locator('.pl-base-toggle').click();
      const fixed = page.locator('.pl-cat-col--fixed');
      await fixed.locator('.sec-expand-all').click();
      await page.locator('.pl-cat-col--guiltFree .sec-expand-all').click();
      const total = toCents(await fixed.locator('.pl-cat-col-total').innerText());
      const groups = (await fixed.locator('.cat-gtotal').allInnerTexts()).map(toCents);
      assert.equal(groups.reduce((sum, value) => sum + value, 0), total);
      assert.match(await fixed.innerText(), /Despesas descontadas no holerite/);

      assert.equal(await fixed.locator('.cat-zeros .cat-row').isVisible(), false);
      assert.match(await fixed.locator('.cat-zeros summary').innerText(),
        /1 categoria sem gasto nem orçamento · mostrar/);
      await fixed.locator('.cat-zeros summary').click();
      assert.equal(await fixed.locator('.cat-zeros .cat-row').isVisible(), true);
      assert.equal(await fixed.locator('.cat-zeros .meter').count(), 0, 'zerada sem barra');
      assert.equal(await page.locator('.pl-cat-col--other').count(), 0, 'Outros zerado some');

      const name = fixed.locator('.c-name-text', { hasText: LONG_NAME });
      if (width < 768) {
        assert.equal(await name.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      }
      const over = page.locator('.pl-cat-col--guiltFree .cat-row', { hasText: 'Restaurantes' });
      assert.equal(await over.locator('.c-sub-budget').isVisible(), width >= 768);
      assert.equal(await over.locator('.c-sub-excess').isVisible(), true);
      assert.deepEqual(await moneyTips(page), []);
      await assertNoOverflow(page);
    });
  });
}

test('Plano enxuto: mês fechado e futuro, sem holerite, Envelope e vazio', async () => {
  await withPage(chromium, { width: 390, height: 844 }, async (page, open) => {
    for (const regime of /** @type {const} */ (['current', 'closed', 'future'])) {
      for (const slip of [true, false]) {
        for (const envelope of [false, true]) {
          await open({ regime, slip, envelope, fill: slip ? 'meio' : 'vazio' });
          assert.equal(await page.locator('.pl-plan-hd .pill').count(), 1,
            `${regime} holerite=${slip} envelope=${envelope}`);
          assert.deepEqual(await moneyTips(page), []);
          assert.doesNotMatch(await page.locator('#pl-content').innerText(), /\bfolha\b/i);
          await assertNoOverflow(page);
        }
      }
    }
  });
});

const OFFSET = [{ date: '2026-07-03', payee: 'Loja', amount: -20_000 },
  { date: '2026-07-09', payee: 'Loja', amount: 20_000 }];

for (const envelope of [false, true]) {
  test(`compra e estorno que se anulam não são categoria sem gasto (envelope=${envelope})`,
    async () => {
      await withPage(chromium, { width: 390, height: 844 }, async (page, open) => {
        await open({ envelope }, data => {
          for (const part of [data.fixos, data.other]) {
            const item = part.groups[0].categories.find(entry => entry.spent === 0);
            item.transactions = OFFSET;
          }
        });
        for (const key of ['fixed', 'other']) {
          const column = page.locator(`.pl-cat-col--${key}`);
          await column.locator('.sec-expand-all').click();
          assert.equal(await column.locator('.cat-zeros').count(), 0, key);
          const row = column.locator('.cat-row--toggle');
          assert.equal(await row.count(), 1, key);
          await row.click();
          assert.equal(await column.locator('.cat-txn').count(), 2, key);
        }
      });
    });
}

test('Reserva sem aporte diz isso uma só vez; a coluna de alvo mostra traço nomeado', async () => {
  await withPage(chromium, { width: 1440, height: 900 }, async (page, open) => {
    await open({});
    const row = page.locator('.pl-score-row[data-pillar="savings"]');
    const text = await row.textContent();
    assert.equal(text?.match(/aporte agendado/gi)?.length, 1);
    assert.match(await row.locator('.pl-score-status').innerText(), /Sem aporte agendado/);
    assert.equal(await row.locator('.pl-score-target [aria-hidden="true"]').textContent(), '—');
    assert.equal(await row.locator('.pl-score-target .sr-only').textContent(), 'sem alvo');
  });
});

test('decomposição de Outros com parcela indisponível não vira zero', async () => {
  await withPage(chromium, { width: 390, height: 844 }, async (page, open) => {
    await open({}, data => {
      data.allocation.parcels.other = 87_730;
      data.allocation.expenses = { categorizedOther: 60_000, hidden: null, uncategorized: 15_730 };
    });
    const summary = await page.locator('#pl-composition-summary').textContent();
    assert.match(summary ?? '', /Ocultas: indisponível/);
    assert.match(summary ?? '', /o total de Outros vem da composição/);
  });
});

const box = locator => locator.evaluate(node => {
  const { left, right, top, bottom } = node.getBoundingClientRect();
  return { left, right, top, bottom };
});

/** Quantas linhas o texto ocupa: fontes diferentes na mesma linha não contam como duas. */
const lineCount = locator => locator.evaluate(node => {
  const range = document.createRange();
  range.selectNodeContents(node);
  const centers = [...range.getClientRects()].map(rect => (rect.top + rect.bottom) / 2)
    .sort((a, b) => a - b);
  return centers.filter((center, i) => i === 0 || center - centers[i - 1] > 8).length;
});

test('Plano 1440px: título Situação alinha à direita com os valores da coluna', async () => {
  await withPage(chromium, { width: 1440, height: 900 }, async (page, open) => {
    await open({});
    const header = page.locator('.pl-score .dtable-hd [role="columnheader"]').nth(4);
    assert.equal((await header.textContent()).trim(), 'Situação');
    const rightEdge = locator => locator.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().right;
    });
    const titleRight = await rightEdge(header);
    const values = page.locator('.pl-score-row .pl-score-status .pl-cell-main');
    assert.ok(await values.count() > 0);
    for (const value of await values.all()) {
      assert.ok(Math.abs(await rightEdge(value) - titleRight) <= 1,
        'borda direita do título deve coincidir com a dos valores');
    }
  });
});

for (const width of [360, 390, 412, 440, 1440]) {
  test(`Plano ${width}px: espaços, cabeçalho das colunas e alvo sem quebra`, async () => {
    await withPage(chromium, { width, height: 900 }, async (page, open) => {
      await open({});
      await page.locator('.pl-cat-col--fixed .sec-expand-all').click();
      const row = page.locator('.pl-cat-col--fixed .cat-row', { hasText: 'Aluguel' });
      if (width >= 768) {
        const budget = await box(row.locator('.c-sub-budget'));
        const excess = await box(row.locator('.c-sub-excess'));
        assert.ok(excess.left - budget.right >= 8, `vão ${excess.left - budget.right}`);
      } else {
        for (const key of ['fixed', 'guiltFree']) {
          const column = page.locator(`.pl-cat-col--${key}`);
          const title = await box(column.locator('.pl-cat-col-title'));
          const total = await box(column.locator('.pl-cat-col-total'));
          assert.equal(await lineCount(column.locator('.pl-cat-col-title')), 1, key);
          assert.ok(total.top < title.bottom && total.bottom > title.top, `${key}: total na linha`);
        }
        const cells = page.locator('.pl-score-row[data-pillar="investment"] .pl-score-target > *');
        assert.equal(await cells.count(), 2);
        for (const cell of await cells.all()) assert.equal(await lineCount(cell), 1);
      }
      await assertNoOverflow(page);
    });
  });
}
