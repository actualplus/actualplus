'use strict';
require('./_setup');

const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { join } = require('node:path');
const { webkit } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

const names = [
  ['Café Estação Central', 'CAFÉ ESTACAO CENTR', 'Café Estação Central e Padaria Artesanal Ltda. '.repeat(5)],
  ['Pedal da Praça', 'PEDAL DA PRACA'],
  ['Horta da Vila Mercado Natural', 'HORTA DA VILA MERC'],
];
const groups = names.map((group, index) => ({
  keepId: index + '-0',
  reasons: [index === 1 ? 'mesmo-nome' : 'prefixo'],
  payees: group.map((name, position) => ({
    id: index + '-' + position, name, transactionCount: [12345, 38, 4][position], ruleCount: 2 - position,
  })),
}));
const token = 'a'.repeat(64);
const axeTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
let browser;
let base;
const server = createFakeServer();

before(async () => {
  browser = await launchShared(webkit);
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
});
after(() => server.close());

/** @param {import('playwright').Page} page */
async function assertAccessible(page) {
  const { violations } = await new AxeBuilder({ page }).include('#ir-duplicates').withTags(axeTags).analyze();
  assert.deepEqual(violations.map(item => [item.id, item.nodes.map(node => node.target)]), []);
}

/** @param {import('playwright').Page} page @param {number} initialCount */
async function mockApi(page, initialCount) {
  let visible = groups.slice(0, initialCount);
  const posts = [];
  await page.route('**/api/payees/duplicates', route => route.fulfill({ json: { ok: true, groups: visible } }));
  await page.route('**/api/payees/merge', route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    const group = visible.find(item => item.payees.some(payee => payee.id === body.targetId));
    const payees = group.payees.map(payee => ({ ...payee, transactionCount: 57 }));
    if (!body.dryRun) visible = visible.filter(item => item !== group);
    return route.fulfill({ json: { ok: true, ...body, preview: token, payees, syncPending: !body.dryRun } });
  });
  return posts;
}

test('WebKit: abre a aba, prévia usa dados da API, cancelar devolve foco e confirmar atualiza o estado vazio', async t => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  const page = await context.newPage();
  const posts = await mockApi(page, 1);
  await page.goto(base + '/automacao');
  await page.getByRole('tab', { name: 'Favorecidos duplicados' }).click();
  const group = page.locator('.dup-group');
  const long = group.getByRole('rowheader', { name: names[0][2].trim() });
  assert.equal(await long.getAttribute('data-tooltip'), names[0][2]);
  assert.equal(await long.getAttribute('tabindex'), '0');
  assert.match(await long.getAttribute('aria-describedby') || '', /\bjs-tooltip\b/);
  await long.tap();
  await page.waitForFunction(name => {
    const tip = document.getElementById('js-tooltip');
    return !!tip && tip.classList.contains('visible') && tip.textContent === name;
  }, names[0][2]);
  await page.keyboard.press('Escape');
  const opener = group.getByRole('button', { name: 'Juntar favorecidos' });
  await group.getByLabel('Nome que fica').selectOption('0-1');
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Juntar favorecidos?' });
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Mover para CAFÉ ESTACAO CENTR/);
  assert.match(await dialog.locator('li').first().innerText(), /Café Estação Central\s+Lançamentos: 57 · Regras: 2/);
  assert.equal(await dialog.locator('li').count(), 2);
  assert.equal(await dialog.getByRole('button', { name: 'Cancelar' }).evaluate(node => node.matches(':focus')), true);
  await assertAccessible(page);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.matches('[data-dup-group]'));
  assert.deepEqual(posts, [{ targetId: '0-1', mergeIds: ['0-0', '0-2'], dryRun: true }]);
  await opener.click();
  await dialog.getByRole('button', { name: 'Confirmar junção' }).click();
  await page.getByText('Nenhum grupo de favorecidos duplicados encontrado.').waitFor();
  assert.match(await page.locator('#dup-result').innerText(), /Favorecidos reunidos em CAFÉ ESTACAO CENTR\. A sincronização está pendente/);
  assert.deepEqual(posts.at(-1), { targetId: '0-1', mergeIds: ['0-0', '0-2'], dryRun: false, preview: token });
});

for (const width of [360, 390, 412, 440, 1440]) {
  for (const [state, groupCount] of [['vazio', 0], ['meio', 1], ['cheio', 3]]) {
    test(`WebKit: ${state} a ${width}px`, async t => {
      const context = await browser.newContext({
        viewport: { width, height: width < 500 ? 844 : 1000 }, colorScheme: 'dark',
        isMobile: width < 500, hasTouch: width < 500,
      });
      t.after(() => context.close());
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await mockApi(page, Number(groupCount));
      await page.goto(base + '/automacao#ir-tab-duplicates');
      const list = page.locator('#dup-groups');
      const expected = groupCount ? list.getByRole('table').last() : list.getByText(/Nenhum grupo/);
      await expected.waitFor();
      assert.equal(await list.getByRole('table').count(), groupCount);
      assert.equal(await list.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      if (groupCount) {
        const long = list.getByRole('rowheader', { name: names[0][2].trim() });
        assert.equal(await long.evaluate(node => getComputedStyle(node).textOverflow === 'ellipsis'
          && node.scrollWidth > node.clientWidth), true);
        assert.equal(await long.getAttribute('data-tooltip'), names[0][2]);
        assert.equal(await long.getAttribute('tabindex'), '0');
        assert.match(await long.getAttribute('aria-describedby') || '', /\bjs-tooltip\b/);
        for (const cell of await list.getByRole('cell').all()) {
          assert.equal(await cell.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
        }
        if (width < 500) {
          for (const select of await list.getByRole('combobox').all()) {
            assert.ok(await select.evaluate(node => parseFloat(getComputedStyle(node).fontSize) >= 16));
          }
        }
      }
      await assertAccessible(page);
      assert.deepEqual(errors, []);
      const output = process.env.PAYEE_DUPLICATES_SCREENSHOTS;
      if (output) await page.screenshot({ path: join(output, `${width}-${state}.png`) });
    });
  }
}
