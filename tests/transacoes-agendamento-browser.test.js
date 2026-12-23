'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage } = require('./_transacoes-harness.js');

const HOSTILE = '<img src=x onerror="window.__xss=1">';

function base(overrides) {
  return {
    date: '2026-07-10', notes: '', importedDescription: '', accountName: 'Conta B',
    currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa',
    categoryName: 'Moradia', editable: true, amount: -1000, payeeName: '',
    linkedScheduleId: null, scheduleName: null, ...overrides,
  };
}

const payload = () => ({
  transactions: [
    base({ id: 'pago', description: 'Aluguel do mês', linkedScheduleId: 's1', scheduleName: 'Aluguel' }),
    base({ id: 'hostil', description: 'Nome hostil', amount: -9000,
      linkedScheduleId: 's2', scheduleName: HOSTILE }),
    base({ id: 'futuro', date: '2099-07-20', description: 'Parcela futura',
      linkedScheduleId: 's3', scheduleName: 'Curso', editable: false }),
    base({ id: 'solto', description: 'Sem vínculo' }),
  ],
  reviewCounts: null,
});

async function open(t, width) {
  const { browser, page } = await openTransactionsPage(payload(), {
    viewport: { width, height: 844 },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 4);
  return page;
}

const rowOf = (page, text) => page.locator('.txn-row', { hasText: text });

test('TRANSAÇÕES desktop: ícone com rótulo depois da descrição, nome escapado', async t => {
  const page = await open(t, 1440);
  const paid = rowOf(page, 'Aluguel do mês').locator('.txn-desc > .txn-desc-lead > .txn-sched');
  assert.equal(await paid.getAttribute('role'), 'img');
  assert.equal(await paid.getAttribute('aria-label'), 'Quitou o agendamento Aluguel');
  assert.equal(await paid.getAttribute('data-tooltip'), 'Quitou o agendamento Aluguel');
  assert.equal(await paid.locator('use').getAttribute('href'), '#nav-sched-paid');
  const box = await paid.locator('svg').boundingBox();
  assert.equal(Math.round(box.width), 14);
  assert.equal(await rowOf(page, 'Parcela futura').locator('.txn-sched use').getAttribute('href'),
    '#nav-sched-due');
  assert.equal(await rowOf(page, 'Nome hostil').locator('.txn-sched').getAttribute('aria-label'),
    `Quitou o agendamento ${HOSTILE}`);
  assert.equal(await page.locator('.txn-row img[src="x"]').count(), 0);
  assert.equal(await rowOf(page, 'Sem vínculo').locator('.txn-sched').count(), 0);
  assert.equal(await rowOf(page, 'Sem vínculo').locator('.txn-desc-lead').count(), 0);
});

test('TRANSAÇÕES telefone: ícone depois da conta, rótulo da linha e folha com o agendamento', async t => {
  const page = await open(t, 390);
  const row = rowOf(page, 'Aluguel do mês');
  assert.equal(await row.locator('.txn-tap-sub > .txn-tap-acct + .txn-sched').count(), 1);
  const icon = row.locator('.txn-tap .txn-sched');
  assert.equal(await icon.getAttribute('aria-hidden'), 'true');
  assert.equal(await icon.getAttribute('role'), null);
  assert.equal(await icon.getAttribute('aria-label'), null);
  assert.equal(await icon.getAttribute('data-tooltip'), null);
  assert.match(await row.locator('[data-txn-sheet]').getAttribute('aria-label'),
    /Quitou o agendamento Aluguel/);
  const loose = rowOf(page, 'Sem vínculo').locator('[data-txn-sheet]');
  assert.equal(await loose.getAttribute('aria-label'), 'Abrir detalhes de Sem vínculo — −R$\u00a010,00');
  assert.equal(await rowOf(page, 'Sem vínculo').locator('.txn-sched').count(), 0);

  for (const [text, name] of [['Aluguel do mês', 'Aluguel'], ['Parcela futura', 'Curso'],
    ['Nome hostil', HOSTILE]]) {
    await rowOf(page, text).locator('[data-txn-sheet]').click();
    const link = page.locator('dialog.txn-sheet[open] a.txn-sheet-sched');
    assert.equal(await link.getAttribute('href'), '/agendamentos');
    assert.equal(await link.innerText(), name);
    assert.equal(await link.locator('use').count(), 1);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet'));
  }
  await loose.click();
  assert.equal(await page.locator('dialog.txn-sheet[open] .txn-sheet-sched').count(), 0);
});

test('TRANSAÇÕES telefone: botão da linha vinculada não ganha parada de foco no ícone', async t => {
  const page = await open(t, 390);
  const focusables = await rowOf(page, 'Aluguel do mês').locator('.txn-tap').evaluate(el =>
    [...el.querySelectorAll('a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]')]
      .filter(desc => desc.getAttribute('tabindex') !== '-1')
      .map(desc => desc.outerHTML.slice(0, 120)));
  assert.deepEqual(focusables, []);
});

test('TRANSAÇÕES desktop: edição da descrição vinculada ocupa a largura da célula', async t => {
  const page = await open(t, 1440);
  const widthOfEdit = async id => {
    await page.locator(`[data-desc-edit="${id}"]`).click();
    const input = page.locator('.txn-desc-input');
    await input.waitFor();
    const box = await input.boundingBox();
    await input.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.txn-desc-input'));
    return box.width;
  };
  const linked = await widthOfEdit('pago');
  const loose = await widthOfEdit('solto');
  assert.ok(Math.abs(linked - loose) <= 1,
    `campo vinculado com ${linked}px contra ${loose}px na linha sem vínculo`);
});
