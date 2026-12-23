'use strict';
require('./_setup');

// Tags nativas nas Transações: chips abaixo da descrição, filtro por tag,
// associação em lote e campo de tags da folha do telefone.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage, createDeferred } = require('./_transacoes-harness.js');

const TAG_CATALOG = [
  { id: 'tag-viagem', tag: 'viagem', color: '#3d7dc4', description: null, hidden: false },
  { id: 'tag-trabalho', tag: 'trabalho', color: '#a05a2c', description: null, hidden: false },
];

function base(overrides = {}) {
  return {
    date: '2026-07-29', notes: '', payeeName: '', importedDescription: '',
    accountName: 'Conta B', currency: 'BRL', offBudget: false,
    transferAccount: null, flowKind: 'despesa', editable: true,
    ...overrides,
  };
}

function tagsPayload() {
  return {
    transactions: [
      base({ id: 'a', amount: -2500, payeeName: 'Padaria', categoryName: 'Alimentação',
        notes: 'café #viagem #trabalho', description: 'café #viagem #trabalho',
        descriptionText: 'café', tags: ['viagem', 'trabalho'] }),
      base({ id: 'b', amount: -9000, payeeName: 'Mercado', categoryName: 'Mercado',
        notes: 'mercado #viagem', description: 'mercado #viagem',
        descriptionText: 'mercado', tags: ['viagem'] }),
      base({ id: 'c', amount: -1200, payeeName: 'Cinema', categoryName: 'Lazer',
        notes: 'cinema', description: 'cinema', descriptionText: 'cinema', tags: [] }),
    ],
    reviewCounts: null,
  };
}

async function openPage(t, options = {}) {
  const { browser, page } = await openTransactionsPage(options.payload || tagsPayload(), {
    ...options,
    tagCatalog: options.tagCatalog || TAG_CATALOG,
    viewport: options.viewport || { width: 1440, height: 900 },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 3);
  return { browser, page };
}

test('chips: descrição sem hashtags no desktop e chips no telefone', async t => {
  const desktop = await openPage(t);
  const rowA = desktop.page.locator('.txn-row', { hasText: 'café' }).first();
  assert.equal(await rowA.locator('.txn-desc-text').first().innerText(), 'café',
    'a hashtag não vaza para a descrição');
  const chips = rowA.locator('.txn-tag');
  assert.equal(await chips.count(), 2);
  assert.equal(await chips.first().innerText(), '#viagem');
  assert.equal(await chips.first().getAttribute('class'), 'txn-tag', 'tag cadastrada tem borda sólida');

  const phone = await openPage(t, { viewport: { width: 390, height: 844 } });
  const phoneA = phone.page.locator('.txn-row', { hasText: 'Padaria' }).first();
  assert.equal(await phoneA.locator('.txn-tag').count(), 2);
  assert.equal(await phoneA.locator('.txn-tag').first().innerText(), '#viagem');
});

test('tag só na nota: borda tracejada quando não está no catálogo', async t => {
  const { page } = await openPage(t, { tagCatalog: [TAG_CATALOG[0]] });
  const loose = page.locator('.txn-row', { hasText: 'café' }).first()
    .locator('.txn-tag', { hasText: '#trabalho' });
  assert.match(await loose.getAttribute('class'), /txn-tag--loose/);
});

test('filtro por tag: qualquer/todas/nenhuma e com/sem tag combinam com o painel', async t => {
  const { page } = await openPage(t);
  await page.locator('#f-tags').click();
  await page.locator('#f-tags-options input[value="viagem"]').check();
  assert.equal(await page.locator('.txn-row').count(), 2);
  await page.locator('#f-tags-options input[value="trabalho"]').check();
  await page.selectOption('#f-tag-mode', 'all');
  assert.equal(await page.locator('.txn-row').count(), 1, 'todas as tags: só o café tem as duas');
  await page.selectOption('#f-tag-mode', 'none');
  assert.equal(await page.locator('.txn-row').count(), 1, 'nenhuma: só o cinema não tem nenhuma das duas');
  await page.locator('#f-tag-mode').selectOption('any');
  await page.locator('#f-tags-options input[value="viagem"]').uncheck();
  await page.locator('#f-tags-options input[value="trabalho"]').uncheck();
  await page.selectOption('#f-tag-presence', 'without');
  assert.equal(await page.locator('.txn-row').count(), 1, 'sem tag: só o cinema');
  assert.equal(await page.locator('#f-tags-badge').isVisible(), false);
});

test('filtro por tag: sair e voltar zera a seleção e devolve a lista inteira', async t => {
  const { page } = await openPage(t);
  // HTML remontado como o router faz: o partial volta ao estado de fábrica e o
  // init roda de novo. É o snapshot que o teste reaplica na volta.
  const freshHtml = await page.evaluate(() => document.body.innerHTML);
  await page.locator('#f-tags').click();
  await page.locator('#f-tags-options input[value="viagem"]').check();
  await page.locator('#f-tags-options input[value="trabalho"]').check();
  await page.selectOption('#f-tag-mode', 'none');
  assert.equal(await page.locator('.txn-row').count(), 1, 'nenhuma das duas: só o cinema');
  assert.equal(await page.locator('#f-tags-badge').isVisible(), true, 'o botão anuncia a seleção');

  await page.evaluate(async html => {
    const w = /** @type {any} */ (window);
    w.Pages.transacoes.teardown();
    document.body.innerHTML = html;
    await w.Pages.transacoes.init(document.body);
  }, freshHtml);
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 3);

  assert.equal(await page.locator('#f-tag-mode').inputValue(), 'any', 'modo volta ao padrão');
  assert.equal(await page.locator('#f-tag-presence').inputValue(), 'any', 'presença volta ao padrão');
  assert.equal(await page.locator('#f-tags-badge').isVisible(), false, 'o botão volta sem seleção');
  assert.equal(await page.locator('.txn-row').count(), 3, 'a lista não fica presa ao filtro antigo');
});

test('lote: seleciona visíveis, avisa quantos já têm e aplica a tag pela rota', async t => {
  const { page } = await openPage(t);
  const posts = [];
  await page.route('**/api/transaction-tags', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    const results = body.ids.map(id => ({
      id,
      status: id === 'a' ? 'unchanged' : 'ok',
      notes: id === 'a' ? 'café #viagem #trabalho' : 'mercado #viagem #trabalho',
      descriptionText: id === 'a' ? 'café' : 'mercado',
      tags: id === 'a' ? ['viagem', 'trabalho'] : ['viagem', 'trabalho'],
    }));
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 1, skipped: 0, results }),
    });
  });
  await page.locator('#trx-select-toggle').click();
  await page.locator('[data-select-id="a"]').check();
  await page.locator('[data-select-id="b"]').check();
  assert.equal(await page.locator('#trx-bulk-count').innerText(), '2 selecionadas');
  await page.locator('[data-bulk-action="add"]').click();
  await page.locator('#trx-bulk-pop [data-tag-name="trabalho"]').click();
  assert.match(await page.locator('.trx-bulk-warning').innerText(),
    /Vai a 2 lançamentos; 1 já têm a tag e ficam iguais/);
  assert.equal(await page.locator('[data-bulk-apply]').innerText(), 'Aplicar a 2');
  await page.locator('[data-bulk-apply]').click();
  await page.waitForFunction(() => document.getElementById('trx-bulk').hidden);
  assert.deepEqual(posts, [{ ids: ['a', 'b'], add: 'trabalho' }]);
  assert.equal(await page.locator('#trx-bulk').isVisible(), false);
});

test('lote: "Criar #x" cadastra a tag e depois aplica aos selecionados', async t => {
  const { page } = await openPage(t);
  const created = [];
  const applied = [];
  await page.route('**/api/tags', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    created.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, tag: { id: 'tag-nova', tag: 'nova', color: null, created: true } }),
    });
  });
  await page.route('**/api/transaction-tags', route => {
    const body = route.request().postDataJSON();
    applied.push(body);
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0, results: [{
        id: 'c', status: 'ok', notes: 'cinema #nova', descriptionText: 'cinema', tags: ['nova'],
      }] }),
    });
  });
  await page.locator('#trx-select-toggle').click();
  await page.locator('[data-select-id="c"]').check();
  await page.locator('[data-bulk-action="add"]').click();
  await page.locator('#trx-bulk-search').fill('nova');
  await page.locator('[data-bulk-create="nova"]').click();
  await page.locator('[data-bulk-apply]').click();
  await page.waitForFunction(() => document.getElementById('trx-bulk').hidden);
  assert.deepEqual(created, [{ tag: 'nova' }]);
  assert.deepEqual(applied, [{ ids: ['c'], add: 'nova' }]);
});

test('folha do telefone: campo de Tags remove e adiciona, mostra "Salva como" e grava', async t => {
  const { page } = await openPage(t, { viewport: { width: 390, height: 844 } });
  const saves = { notes: [], tags: [] };
  await page.route('**/api/transaction-notes', async route => {
    const body = route.request().postDataJSON();
    saves.notes.push(body);
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, notes: 'mercado #viagem', descriptionText: 'mercado', tags: ['viagem'] }),
    });
  });
  await page.route('**/api/transaction-tags', async route => {
    const body = route.request().postDataJSON();
    saves.tags.push(body);
    const afterRemove = { notes: 'mercado', descriptionText: 'mercado', tags: [] };
    const afterAdd = { notes: 'mercado #trabalho', descriptionText: 'mercado', tags: ['trabalho'] };
    const info = body.remove ? afterRemove : afterAdd;
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0,
        results: [{ id: body.ids[0], status: 'ok', ...info }] }),
    });
  });
  await page.locator('[data-txn-sheet="b"]').click();
  const sheet = page.locator('dialog.txn-sheet[open]');
  await sheet.waitFor();
  await page.waitForFunction(() => document.querySelector('#txn-sheet-tags .txn-tag'));
  assert.match(await page.locator('#txn-sheet-tag-preview').innerText(), /Salva como: mercado #viagem/);
  await page.locator('[data-sheet-tag-remove="viagem"]').click();
  assert.match(await page.locator('#txn-sheet-tag-preview').innerText(), /Salva como: mercado$/);
  await page.locator('[data-sheet-tag-add]').click();
  await page.locator('#txn-sheet-tag-search').fill('trabalho');
  await page.locator('#txn-sheet-tag-picker [data-tag-name="trabalho"]').click();
  assert.match(await page.locator('#txn-sheet-tag-preview').innerText(), /Salva como: mercado #trabalho/);
  await page.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  assert.deepEqual(saves.tags, [
    { ids: ['b'], remove: 'viagem' },
    { ids: ['b'], add: 'trabalho' },
  ]);
  assert.equal(saves.notes.length, 0, 'descrição não mudou, não regrava');
});

test('folha do telefone: editar tag em parcela vinculada recarrega os outros meses afetados', async t => {
  const { page } = await openPage(t, { viewport: { width: 390, height: 844 } });
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__tagMonths = [];
    const original = w.cachedFetch;
    w.cachedFetch = async (url, opts) => {
      const month = new URL(url, location.origin).searchParams.get('month');
      if (month) w.__tagMonths.push(month);
      return original(url, opts);
    };
  });
  await page.route('**/api/transaction-tags', route => {
    const body = route.request().postDataJSON();
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0, results: [{
        id: body.ids[0], status: 'ok', notes: 'mercado', descriptionText: 'mercado', tags: [],
        ids: ['b', 'b-2026-08'], months: ['2026-07', '2026-08'],
      }] }),
    });
  });
  await page.locator('[data-txn-sheet="b"]').click();
  const sheet = page.locator('dialog.txn-sheet[open]');
  await sheet.waitFor();
  await page.waitForFunction(() => document.querySelector('#txn-sheet-tags .txn-tag'));
  await page.locator('[data-sheet-tag-remove="viagem"]').click();
  await page.evaluate(() => { /** @type {any} */ (window).__tagMonths = []; });
  await page.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  const months = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    for (let i = 0; i < 50 && !w.__tagMonths.includes('2026-08'); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return w.__tagMonths;
  });
  assert.ok(months.includes('2026-08'),
    `mês da parcela vinculada recarregado (pedidos: ${months.join(', ')})`);
});

test('desktop: editar a descrição sem hashtags e as tags continuam na linha', async t => {
  const { page } = await openPage(t);
  const posts = [];
  await page.route('**/api/transaction-notes', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        ok: true, notes: `${body.notes} #viagem #trabalho`,
        descriptionText: body.notes, tags: ['viagem', 'trabalho'],
      }),
    });
  });
  const row = page.locator('.txn-row', { hasText: 'café' }).first();
  await row.locator('.txn-desc-edit').click();
  const input = page.locator('.txn-desc-input');
  assert.equal(await input.inputValue(), 'café', 'o campo não mostra as hashtags');
  await input.fill('padaria');
  await input.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.txn-desc-text')]
    .some(element => element.textContent === 'padaria'));
  assert.deepEqual(posts, [{ id: 'a', notes: 'padaria' }]);
  const refreshed = page.locator('.txn-row', { hasText: 'padaria' }).first();
  assert.equal(await refreshed.locator('.txn-tag').count(), 2);
});

test('folha do telefone: falha parcial mantém o conjunto pedido para a nova tentativa', async t => {
  const { page } = await openPage(t, { viewport: { width: 390, height: 844 } });
  const posts = [];
  let failedOnce = false;
  await page.route('**/api/transaction-tags', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    if (body.add === 'trabalho' && !failedOnce) {
      failedOnce = true;
      return route.fulfill({
        status: 500, contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'operationFailed' }),
      });
    }
    const tags = body.add === 'trabalho' ? ['viagem', 'trabalho'] : ['viagem'];
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0, results: [{
        id: 'c', status: 'ok', descriptionText: 'cinema', tags,
        notes: ['cinema', ...tags.map(tag => `#${tag}`)].join(' '),
      }] }),
    });
  });
  await page.locator('[data-txn-sheet="c"]').click();
  await page.locator('dialog.txn-sheet[open]').waitFor();
  for (const tag of ['viagem', 'trabalho']) {
    await page.locator('[data-sheet-tag-add]').click();
    await page.locator('#txn-sheet-tag-search').fill(tag);
    await page.locator(`#txn-sheet-tag-picker [data-tag-name="${tag}"]`).click();
  }
  await page.locator('[data-sheet-save]').click();
  const error = page.locator('dialog.txn-sheet[open] .txn-sheet-error');
  await error.waitFor();
  assert.equal(await error.isVisible(), true, 'a falha parcial é avisada');
  await page.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  assert.deepEqual(posts.map(body => body.add), ['viagem', 'trabalho', 'trabalho'],
    'a nova tentativa repete a tag que falhou, mesmo depois do resultado intermediário');
});

test('folha do telefone: descrição apagada com tag nova grava as tags antes da nota', async t => {
  const { page } = await openPage(t, { viewport: { width: 390, height: 844 } });
  const posts = [];
  let serverNotes = 'cinema';
  const tagsOf = notes => [...String(notes).matchAll(/(?<!#)#([^#\s]+)/g)].map(match => match[1]);
  await page.route('**/api/transaction-tags', async route => {
    const body = route.request().postDataJSON();
    posts.push(['tags', body]);
    serverNotes = `${serverNotes} #${body.add}`;
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0, results: [{
        id: 'c', status: 'ok', notes: serverNotes, descriptionText: 'cinema', tags: tagsOf(serverNotes),
      }] }),
    });
  });
  await page.route('**/api/transaction-notes', async route => {
    const body = route.request().postDataJSON();
    posts.push(['notes', body]);
    const tags = tagsOf(serverNotes);
    if (!body.notes && !tags.length) {
      return route.fulfill({
        status: 400, contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'invalidNotesBody' }),
      });
    }
    serverNotes = [body.notes, ...tags.map(tag => `#${tag}`)].filter(Boolean).join(' ');
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, notes: serverNotes, descriptionText: body.notes, tags: tagsOf(serverNotes) }),
    });
  });
  await page.locator('[data-txn-sheet="c"]').click();
  await page.locator('dialog.txn-sheet[open]').waitFor();
  await page.locator('dialog.txn-sheet[open] .txn-sheet-description').fill('');
  await page.locator('[data-sheet-tag-add]').click();
  await page.locator('#txn-sheet-tag-search').fill('viagem');
  await page.locator('#txn-sheet-tag-picker [data-tag-name="viagem"]').click();
  await page.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'), null, { timeout: 4000 });
  assert.deepEqual(posts.map(([kind]) => kind), ['tags', 'notes'],
    'a tag entra na nota antes de a descrição vazia ser gravada');
  assert.equal(serverNotes, '#viagem');
});

test('desktop: clicar nos chips abre o editor e associa sem sair da lista', async t => {
  const { page } = await openPage(t);
  const posts = [];
  await page.route('**/api/transaction-tags', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0, results: [{
        id: 'c', status: 'ok', notes: 'cinema #viagem', descriptionText: 'cinema', tags: ['viagem'],
      }] }),
    });
  });
  const rowC = page.locator('.txn-row', { hasText: 'cinema' }).first();
  assert.equal(await rowC.locator('.txn-tag').count(), 0);
  await rowC.locator('[data-tag-edit]').click();
  await page.locator('.txn-tag-pop .txn-tag-search').fill('viagem');
  await page.locator('.txn-tag-pop [data-tag-name="viagem"]').click();
  const chip = page.locator('.txn-row', { hasText: 'cinema' }).first().locator('.txn-tag');
  await chip.waitFor();
  assert.deepEqual(posts, [{ ids: ['c'], add: 'viagem' }]);
  assert.equal(await chip.innerText(), '#viagem');
});

test('chip: a nota da parcela editada não é copiada para as outras parcelas da série', async t => {
  const { page } = await openPage(t);
  await page.route('**/api/transaction-tags', async route => {
    const body = route.request().postDataJSON();
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0, results: [{
        id: body.ids[0], status: 'ok', notes: 'cinema #viagem', descriptionText: 'cinema',
        tags: ['viagem'], ids: ['c', 'a'], months: ['2026-07'],
      }] }),
    });
  });
  const rowA = page.locator('.txn-row', { hasText: 'café' }).first();
  await page.locator('.txn-row', { hasText: 'cinema' }).first().locator('[data-tag-edit]').click();
  await page.locator('.txn-tag-pop .txn-tag-search').fill('viagem');
  await page.locator('.txn-tag-pop [data-tag-name="viagem"]').click();
  await page.locator('.txn-row', { hasText: 'cinema' }).first().locator('.txn-tag', { hasText: '#viagem' }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await rowA.locator('.txn-desc-text').first().innerText(), 'café',
    'a outra parcela mantém a própria descrição');
  assert.deepEqual(await rowA.locator('.txn-tag-name').allInnerTexts(), ['#viagem', '#trabalho'],
    'a outra parcela mantém as próprias tags');
});

/** Sair e voltar de Transações: o `init` seguinte incrementa a geração do mount. */
async function remount(page) {
  await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    w.Pages.transacoes.teardown();
    await w.Pages.transacoes.init(document.body);
  });
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 3);
  await page.waitForFunction(() => document.querySelectorAll('.txn-tag').length > 0);
}

test('chips: a bolinha usa a cor cadastrada da tag', async t => {
  const { page } = await openPage(t);
  // O catálogo chega depois da primeira pintura da lista; a bolinha repinta.
  await page.waitForFunction(() => {
    const dot = document.querySelector('.txn-row .txn-tag .txn-tag-dot');
    return !!dot && getComputedStyle(dot).backgroundColor === 'rgb(61, 125, 196)';
  }, null, { timeout: 5000 });
  const rowA = page.locator('.txn-row', { hasText: 'café' }).first();
  const dotColor = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);
  assert.equal(await dotColor(rowA.locator('.txn-tag', { hasText: '#viagem' }).locator('.txn-tag-dot')),
    'rgb(61, 125, 196)', 'viagem usa a cor do catálogo');
  assert.equal(await dotColor(rowA.locator('.txn-tag', { hasText: '#trabalho' }).locator('.txn-tag-dot')),
    'rgb(160, 90, 44)', 'trabalho usa a cor do catálogo');
});

test('desktop: limpar a descrição mantendo as tags grava a nota só com as tags', async t => {
  const { page } = await openPage(t);
  const posts = [];
  await page.route('**/api/transaction-notes', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, notes: '#viagem #trabalho', descriptionText: '', tags: ['viagem', 'trabalho'] }),
    });
  });
  const row = page.locator('.txn-row', { hasText: 'café' }).first();
  await row.locator('.txn-desc-edit').click();
  const input = page.locator('.txn-desc-input');
  await input.fill('');
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.txn-desc-input').length === 0);
  assert.deepEqual(posts, [{ id: 'a', notes: '' }],
    'a descrição vazia é aceita porque as tags mantêm a nota não vazia');
  const refreshed = page.locator('.txn-row', { hasText: 'Padaria' }).first();
  assert.equal(await refreshed.locator('.txn-tag').count(), 2, 'as tags continuam na linha');
  assert.equal(await refreshed.locator('.txn-desc-text').first().innerText(), 'Padaria',
    'sem descrição, a linha usa o favorecido como nome principal');
});

test('lote: resposta de um mount anterior não atualiza a página remontada', async t => {
  const { page } = await openPage(t);
  const started = createDeferred();
  const pending = createDeferred();
  await page.route('**/api/transaction-tags', async route => {
    const body = route.request().postDataJSON();
    started.resolve();
    await pending.promise;
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: body.ids.length, unchanged: 0, skipped: 0,
        results: body.ids.map(id => ({ id, status: 'ok', notes: 'x #viagem', descriptionText: 'x', tags: ['viagem'] })) }),
    });
  });
  await page.locator('#trx-select-toggle').click();
  await page.locator('[data-select-id="a"]').check();
  await page.locator('[data-select-id="b"]').check();
  await page.locator('[data-bulk-action="add"]').click();
  await page.locator('#trx-bulk-pop [data-tag-name="viagem"]').click();
  await page.locator('[data-bulk-apply]').click();
  await started.promise;
  await remount(page);

  const descricao = locator => locator.locator('.txn-desc-text').first().innerText();
  const rowA = page.locator('.txn-row', { hasText: 'Padaria' }).first();
  const rowB = page.locator('.txn-row', { hasText: 'Mercado' }).first();
  assert.equal(await descricao(rowA), 'café');
  assert.equal(await descricao(rowB), 'mercado');

  pending.resolve();
  await page.waitForTimeout(250);
  assert.equal(await descricao(page.locator('.txn-row', { hasText: 'Padaria' }).first()), 'café',
    'o resultado do mount anterior não entra nos overrides da página nova');
  assert.equal(await descricao(page.locator('.txn-row', { hasText: 'Mercado' }).first()), 'mercado',
    'o resultado do mount anterior não entra nos overrides da página nova');
});

test('chip: resposta de um mount anterior não reaplica a tag na página remontada', async t => {
  const { page } = await openPage(t);
  const started = createDeferred();
  const pending = createDeferred();
  await page.route('**/api/transaction-tags', async route => {
    started.resolve();
    await pending.promise;
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, applied: 1, unchanged: 0, skipped: 0, results: [{
        id: 'c', status: 'ok', notes: 'cinema #viagem', descriptionText: 'cinema', tags: ['viagem'],
      }] }),
    });
  });
  const rowC = page.locator('.txn-row', { hasText: 'cinema' }).first();
  await rowC.locator('[data-tag-edit]').click();
  await page.locator('.txn-tag-pop .txn-tag-search').fill('viagem');
  await page.locator('.txn-tag-pop [data-tag-name="viagem"]').click();
  await started.promise;
  await remount(page);

  pending.resolve();
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.txn-row', { hasText: 'cinema' }).first().locator('.txn-tag').count(), 0,
    'o resultado do mount anterior não pinta a tag na página nova');
});

test('filtro de tags mantém foco ao alternar pelo teclado e distingue cadastro', async t => {
  const { page } = await openPage(t, {
    tagCatalog: [TAG_CATALOG[0], { ...TAG_CATALOG[1], registered: false },
      { tag: 'observada-em-outro-mes', registered: false }],
  });
  await page.locator('.txn-tag:not(.txn-tag--loose)', { hasText: '#viagem' }).first().waitFor();
  assert.match(await page.locator('.txn-tag', { hasText: '#trabalho' }).getAttribute('class'), /txn-tag--loose/);
  await page.locator('#f-tags').click();
  assert.equal(await page.locator('#f-tags-options input[value="observada-em-outro-mes"]').count(), 0);
  const checkbox = page.locator('#f-tags-options input[value="viagem"]');
  await checkbox.press('Space');
  assert.equal(await checkbox.evaluate(el => el instanceof HTMLInputElement && el.checked && el === document.activeElement), true);
  await checkbox.press('Space');
  assert.equal(await checkbox.evaluate(el => el instanceof HTMLInputElement && !el.checked && el === document.activeElement), true);
  await page.keyboard.press('Escape');
  await page.locator('#trx-select-toggle').click();
  await page.locator('[data-select-id="c"]').check();
  await page.locator('[data-bulk-action="add"]').click();
  const search = page.locator('#trx-bulk-search');
  await search.fill('trabalho');
  assert.equal(await page.locator('[data-bulk-create="trabalho"]').isVisible(), true);
  await search.fill('viagem');
  assert.equal(await page.locator('[data-bulk-create="viagem"]').count(), 0);
});
