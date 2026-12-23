'use strict';
require('./_setup');

// Transações no telefone: a linha inteira abre uma folha inferior com o resumo
// da transação e, nas linhas que o servidor permite editar, categoria,
// favorecido e descrição. A gravação é a mesma da edição inline do desktop.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { openTransactionsPage } = require('./_transacoes-harness.js');

const CATEGORY_CATALOG = [
  { id: 'cat-mercado', name: '🛒 Mercado', group: 'Gasto livre' },
  { id: 'cat-rest', name: '🍽️ Restaurante', group: 'Gasto livre' },
  { id: 'cat-salario', name: '💼 Salário', group: 'Receitas' },
];

const PAYEE_CATALOG = [
  { id: 'pay-padaria', name: 'Padaria Estrela' },
  { id: 'pay-cafe', name: 'Café São João' },
  { id: 'pay-mercado', name: 'Mercado do Bairro' },
];

const INSTALLMENT = {
  number: 2, total: 5, purchaseDate: '2026-07-01', totalAmount: 12500,
  billDueDate: '2026-08-10', linkedCount: 5, linkState: 'complete', transactions: [],
};

function base(overrides = {}) {
  return {
    date: '2026-07-29', notes: '', payeeName: '', importedDescription: '',
    accountName: 'Conta B', currency: 'BRL', offBudget: false,
    transferAccount: null, flowKind: 'despesa', editable: true,
    ...overrides,
  };
}

function sheetPayload() {
  return {
    transactions: [
      base({ id: 'padaria', amount: -2500, description: 'Padaria', notes: 'Padaria',
        payeeName: 'Padaria Estrela', categoryId: 'cat-mercado', categoryName: '🛒 Mercado' }),
      base({ id: 'pix', amount: -9000, description: 'PIX', categoryId: null, categoryName: null }),
      base({ id: 'parcela', amount: -4000, description: 'Parcela', categoryId: 'cat-mercado',
        categoryName: '🛒 Mercado', editable: false }),
      base({ id: 'xfer', amount: -5000, description: 'Para a reserva', categoryId: null,
        categoryName: null, transferAccount: 'Reserva', flowKind: 'interna', editable: false }),
      base({ id: 'off', amount: -70000, description: 'Custódia', categoryName: 'Investimentos',
        accountName: 'Corretora', offBudget: true, flowKind: 'fora', editable: false }),
      base({ id: 'parcelada', amount: -3000, description: 'Compra parcelada',
        payeeName: 'Loja Parcelada', categoryId: 'cat-mercado', categoryName: '🛒 Mercado',
        installment: INSTALLMENT }),
    ],
    reviewCounts: null,
  };
}

const rowOf = (page, description) => page.locator('.txn-row', { hasText: description }).first();
const rowButton = (page, description) => rowOf(page, description).locator('[data-txn-sheet]');

/**
 * @param {any} t
 * @param {{browserType?: any, viewport?: {width: number, height: number}, contextOptions?: object,
 *   payload?: any, payloads?: Record<string, any>, afterSave?: any}} [options]
 */
async function openSheetPage(t, options = {}) {
  const { browser, page } = await openTransactionsPage(options.payload || sheetPayload(), {
    ...options,
    viewport: options.viewport || { width: 390, height: 844 },
    browserType: options.browserType,
    contextOptions: options.contextOptions,
  });
  t.after(() => browser.close());
  const saves = { category: [], payee: [], notes: [] };
  await page.route('**/api/categories', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, categories: CATEGORY_CATALOG }),
  }));
  await page.route('**/api/payees', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, payees: PAYEE_CATALOG }),
  }));
  await page.route('**/api/transaction-category', route => {
    const body = route.request().postDataJSON();
    saves.category.push(body);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/transaction-payee', route => {
    const body = route.request().postDataJSON();
    saves.payee.push(body);
    const existing = PAYEE_CATALOG.find(p => p.id === body.payeeId);
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(existing
        ? { ok: true, payeeId: existing.id, payeeName: existing.name }
        : { ok: true, payeeId: 'pay-new', payeeName: body.payeeName }),
    });
  });
  await page.route('**/api/transaction-notes', route => {
    const body = route.request().postDataJSON();
    saves.notes.push(body);
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, notes: body.notes }),
    });
  });
  if (options.afterSave) {
    await page.evaluate(fresh => {
      const w = /** @type {any} */ (window);
      const original = w.cachedFetch;
      w.cachedFetch = async (url, opts) => (w.__toasts.length
        ? { data: { ok: true, ...fresh }, fromCache: false }
        : original(url, opts));
    }, options.afterSave);
  }
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
  // O escopo inicial "No orçamento" esconde a linha fora do orçamento; o teste
  // precisa das seis linhas para cobrir todos os motivos de bloqueio.
  await page.evaluate(() => {
    const scope = /** @type {HTMLSelectElement} */ (document.getElementById('f-scope'));
    scope.value = 'all';
    scope.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(count => document.querySelectorAll('.txn-row').length === count,
    (options.payload || sheetPayload()).transactions.length);
  return { browser, page, saves };
}

async function openEditableSheet(page, description = 'Padaria') {
  await rowButton(page, description).click();
  const sheet = page.locator('dialog.txn-sheet[open]');
  await sheet.waitFor();
  await waitSheetSettled(page);
  return sheet;
}

/** A folha entra deslizando; medir/clicar antes do fim da animação usa a caixa
 * ainda deslocada para baixo (inclusive fora da viewport). */
async function waitSheetSettled(page) {
  await page.waitForFunction(() => {
    const dialog = document.querySelector('dialog.txn-sheet[open]');
    return !!dialog && getComputedStyle(dialog).transform === 'none'
      && !dialog.getAnimations().some(animation => animation.playState === 'running');
  });
}

test('TRANSAÇÕES telefone: a linha vira botão de duas linhas e abre a folha', async t => {
  const { page } = await openSheetPage(t);
  const button = rowButton(page, 'Padaria Estrela');
  assert.equal(await button.getAttribute('aria-haspopup'), 'dialog');
  const layout = await rowOf(page, 'Padaria Estrela').evaluate(row => {
    const buttonBox = row.querySelector('[data-txn-sheet]').getBoundingClientRect();
    const top = row.querySelector('.txn-tap-top').getBoundingClientRect();
    const sub = row.querySelector('.txn-tap-sub').getBoundingClientRect();
    return {
      height: Math.round(buttonBox.height),
      twoLines: Math.round(sub.top) >= Math.round(top.bottom) - 1,
      sub: row.querySelector('.txn-tap-sub').textContent,
      top: row.querySelector('.txn-tap-top').textContent,
    };
  });
  assert.ok(layout.height >= 56, `alvo de toque de ${layout.height}px`);
  assert.equal(layout.twoLines, true, 'favorecido e categoria/conta precisam ficar em linhas distintas');
  assert.match(layout.top, /Padaria Estrela/);
  assert.match(layout.top, /R\$/);
  assert.match(layout.sub, /Mercado/);
  assert.match(layout.sub, /Conta B/);

  const sheet = await openEditableSheet(page);
  assert.equal(await sheet.locator('#txn-sheet-title').innerText(), 'Padaria Estrela');
  assert.match(await sheet.locator('.txn-sheet-sub').innerText(), /29 jul 2026/);
  assert.match(await sheet.locator('.txn-sheet-sub').innerText(), /Conta B/);
  assert.match(await sheet.locator('.txn-sheet-val').innerText(), /R\$\s25,00/);
  assert.ok((await sheet.locator('.txn-sheet-val').getAttribute('class')).includes('val-out'));
  assert.equal(await sheet.locator('.txn-sheet-category').count(), 1);
  assert.equal(await sheet.locator('.txn-sheet-payee-input').inputValue(), 'Padaria Estrela');
  assert.equal(await sheet.locator('.txn-sheet-description').inputValue(), 'Padaria');
});

test('TRANSAÇÕES telefone: salvar grava só os campos alterados e atualiza a linha', async t => {
  const { page, saves } = await openSheetPage(t);
  const sheet = await openEditableSheet(page);

  await sheet.locator('.txn-sheet-category').selectOption('cat-rest');
  assert.equal(await sheet.locator('.txn-sheet-changed').isHidden(), false, 'selo "• alterado" aparece');
  await sheet.locator('.txn-sheet-payee-input').fill('Café São João');
  await sheet.locator('.txn-sheet-description').fill('Padaria do bairro');
  await sheet.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length >= 2);

  assert.deepEqual(saves.category, [{ id: 'padaria', categoryId: 'cat-rest' }]);
  assert.deepEqual(saves.payee, [{ id: 'padaria', payeeId: 'pay-cafe' }]);
  assert.deepEqual(saves.notes, [{ id: 'padaria', notes: 'Padaria do bairro' }]);
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('.txn-row')].find(el => el.textContent.includes('Café São João'));
    return !!row && /Restaurante/.test(row.textContent);
  }, null, { timeout: 5000 });
  const reopened = await openEditableSheet(page, 'Café São João');
  assert.equal(await reopened.locator('.txn-sheet-description').inputValue(), 'Padaria do bairro',
    'a descrição gravada aparece na folha');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  assert.equal(await rowButton(page, 'Café São João').evaluate(el => el === document.activeElement), true,
    'o foco volta para a linha');
});

test('TRANSAÇÕES telefone: sem mudança, salvar só fecha; um campo grava uma rota', async t => {
  const { page, saves } = await openSheetPage(t);
  let sheet = await openEditableSheet(page);
  await sheet.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  assert.deepEqual(saves, { category: [], payee: [], notes: [] });

  sheet = await openEditableSheet(page);
  await sheet.locator('.txn-sheet-description').fill('Padaria nova');
  await sheet.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(saves.category, []);
  assert.deepEqual(saves.payee, []);
  assert.deepEqual(saves.notes, [{ id: 'padaria', notes: 'Padaria nova' }]);
});

test('TRANSAÇÕES telefone: linha não editável abre só o resumo, com o motivo', async t => {
  const { page } = await openSheetPage(t);
  /** @type {Array<[string, string, RegExp]>} */
  const readonlyCases = [
    ['Para a reserva', 'transfer', /transferência/i],
    ['Custódia', 'offbudget', /fora do orçamento/i],
    ['Parcela', 'split', /dividida/i],
  ];
  for (const [description, reason, text] of readonlyCases) {
    await rowButton(page, description).click();
    const sheet = page.locator('dialog.txn-sheet[open]');
    await sheet.waitFor();
    assert.equal(await sheet.locator(`[data-sheet-reason="${reason}"]`).count(), 1, description);
    assert.match(await sheet.locator('.txn-sheet-notice').innerText(), text);
    assert.equal(await sheet.locator('.txn-sheet-category').count(), 0);
    assert.equal(await sheet.locator('.txn-sheet-payee-input').count(), 0);
    assert.equal(await sheet.locator('.txn-sheet-description').count(), 0);
    assert.equal(await sheet.locator('[data-sheet-save]').count(), 0);
    assert.ok(await sheet.locator('.txn-sheet-facts').locator('li').count() >= 4);
    await sheet.locator('[data-sheet-close]').click();
    await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  }
});

test('TRANSAÇÕES telefone: Esc, fundo escurecido e arrastar a alça fecham devolvendo o foco', async t => {
  const { page } = await openSheetPage(t);
  const opener = rowButton(page, 'Padaria Estrela');

  await opener.click();
  await page.locator('dialog.txn-sheet[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  assert.equal(await opener.evaluate(el => el === document.activeElement), true, 'Esc devolve o foco');

  await opener.click();
  const sheet = page.locator('dialog.txn-sheet[open]');
  await sheet.waitFor();
  await page.mouse.click(4, 4);
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  assert.equal(await opener.evaluate(el => el === document.activeElement), true, 'fundo devolve o foco');

  await opener.click();
  await sheet.waitFor();
  await waitSheetSettled(page);
  const handle = await sheet.locator('[data-sheet-handle]').boundingBox();
  assert.ok(handle && handle.height >= 44, 'alça com alvo de toque de 44px');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 140, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  assert.equal(await opener.evaluate(el => el === document.activeElement), true, 'arrastar devolve o foco');
});

test('TRANSAÇÕES telefone: foco fica preso na folha', async t => {
  const { page } = await openSheetPage(t);
  await openEditableSheet(page);
  for (let presses = 0; presses < 30; presses++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => {
      const sheet = document.querySelector('dialog.txn-sheet[open]');
      return !!sheet && sheet.contains(document.activeElement);
    });
    assert.equal(inside, true, `Tab ${presses + 1} escapou da folha`);
  }
});

test('TRANSAÇÕES telefone: sugestões de favorecido no lugar, com destaque e criar', async t => {
  const { page } = await openSheetPage(t);
  const sheet = await openEditableSheet(page);
  const input = sheet.locator('.txn-sheet-payee-input');
  await input.focus();
  const options = sheet.locator('.txn-sheet-suggest [role="option"]');
  await page.waitForFunction(expected => {
    const items = [...document.querySelectorAll('.txn-sheet-suggest [role="option"]')];
    return items.length === expected.length && items.every((item, index) => item.textContent === expected[index]);
  }, PAYEE_CATALOG.map(p => p.name));
  assert.deepEqual(await options.allTextContents(), PAYEE_CATALOG.map(p => p.name));
  const heights = await options.evaluateAll(items => items.map(el => Math.round(el.getBoundingClientRect().height)));
  assert.ok(heights.every(height => height >= 44), `itens de ${heights.join(', ')}px`);

  await input.fill('sao');
  assert.deepEqual(await options.allTextContents(), ['Café São João', 'Criar “sao”']);
  assert.equal(await sheet.locator('.txn-sheet-suggest mark').innerText(), 'São');

  await input.fill('Loja Nova');
  const create = sheet.locator('.txn-sheet-suggest [data-payee-create]');
  assert.equal(await create.innerText(), 'Criar “Loja Nova”');
  await create.click();
  assert.equal(await input.inputValue(), 'Loja Nova');
  assert.equal(await sheet.locator('.txn-sheet-suggest').isHidden(), true);

  await input.focus();
  assert.equal(await sheet.locator('.txn-sheet-payee-clear').isVisible(), true);
  await sheet.locator('.txn-sheet-payee-clear').click();
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
});

test('TRANSAÇÕES telefone: aviso de parcela aparece acima dos campos', async t => {
  const { page } = await openSheetPage(t);
  await rowButton(page, 'Loja Parcelada').click();
  const hint = page.locator('dialog.txn-sheet[open] .txn-sheet-hint');
  await hint.waitFor();
  assert.match(await hint.innerText(), /altera as 5 parcelas/i);
  const boxes = await page.evaluate(() => {
    const hint = document.querySelector('dialog.txn-sheet[open] .txn-sheet-hint').getBoundingClientRect();
    const field = document.querySelector('dialog.txn-sheet[open] .txn-sheet-field').getBoundingClientRect();
    return { hintBottom: hint.bottom, fieldTop: field.top };
  });
  assert.ok(boxes.hintBottom <= boxes.fieldTop + 1, 'o aviso fica acima dos campos');
});

test('TRANSAÇÕES desktop (1440): sem folha e com a edição inline intacta', async t => {
  const { page } = await openSheetPage(t, { viewport: { width: 1440, height: 900 } });
  assert.equal(await page.locator('[data-txn-sheet]').count(), 0);
  assert.equal(await page.locator('dialog.txn-sheet').count(), 0);
  assert.ok(await rowOf(page, 'Padaria').locator('button.txn-cat-edit').count() === 1);
  assert.ok(await rowOf(page, 'Padaria').locator('button.txn-payee-edit').count() === 1);
  assert.ok(await rowOf(page, 'Padaria').locator('button.txn-desc-edit').count() === 1);
  await rowOf(page, 'Padaria').locator('button.txn-cat-edit').click();
  await rowOf(page, 'Padaria').locator('select.txn-cat-select').waitFor();
});

test('TRANSAÇÕES iPhone 14 (WebKit): folha, campos e toque no tamanho do iOS', async t => {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const payload = sheetPayload();
  for (let i = 0; i < 24; i++) {
    payload.transactions.push(base({ id: `extra-${i}`, date: '2026-07-15', amount: -1000 - i,
      description: `Compra ${i}`, payeeName: `Loja ${i}`, categoryName: '🛒 Mercado' }));
  }
  const { page } = await openSheetPage(t, {
    browserType: webkit,
    viewport: IPHONE_VIEWPORT,
    contextOptions: { hasTouch: true, isMobile: true },
    payload,
  });

  const scrollBefore = await page.evaluate(() => {
    const scroller = document.getElementById('db-scroll');
    scroller.scrollTop = 180;
    return scroller.scrollTop;
  });
  await openEditableSheet(page);
  const metrics = await page.evaluate(() => {
    const sheet = document.querySelector('dialog.txn-sheet[open]');
    const box = sheet.getBoundingClientRect();
    const scroller = document.getElementById('db-scroll');
    const style = getComputedStyle(sheet);
    const field = selector => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
    const height = selector => Math.round(document.querySelector(selector).getBoundingClientRect().height);
    return {
      bottom: Math.round(box.bottom),
      top: Math.round(box.top),
      maxHeight: style.maxHeight,
      bodyOverflow: getComputedStyle(document.querySelector('.txn-sheet-body')).overflowY,
      overscroll: getComputedStyle(document.querySelector('.txn-sheet-body')).overscrollBehavior,
      scrollerOverflow: getComputedStyle(scroller).overflow,
      fonts: [field('.txn-sheet-category'), field('.txn-sheet-payee-input'), field('.txn-sheet-description')],
      saveHeight: height('[data-sheet-save]'),
      cancelHeight: height('[data-sheet-cancel]'),
      closeHeight: 0,
      footerPad: parseFloat(getComputedStyle(document.querySelector('.txn-sheet-ft')).paddingBottom),
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });
  assert.equal(metrics.bottom, metrics.viewport.h, 'a folha fica presa na base');
  assert.ok(metrics.top >= Math.round(metrics.viewport.h * 0.08), `folha ocupa ${metrics.top}px do topo`);
  assert.ok(metrics.fonts.every(size => size >= 16), `campos com ${metrics.fonts.join('/')}px`);
  assert.ok(metrics.saveHeight >= 44 && metrics.cancelHeight >= 44, 'ações com 44px ou mais');
  assert.ok(metrics.footerPad >= 12, 'rodapé respeita a safe area');
  assert.equal(metrics.bodyOverflow, 'auto');
  assert.equal(metrics.overscroll, 'contain');
  assert.equal(metrics.scrollerOverflow, 'hidden', 'a rolagem do fundo fica travada');

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  const scrollAfter = await page.evaluate(() => document.getElementById('db-scroll').scrollTop);
  assert.equal(scrollAfter, scrollBefore, 'fechar não pula a posição da lista');

  await rowButton(page, 'Custódia').click();
  const closeHeight = await page.locator('dialog.txn-sheet[open] [data-sheet-close]')
    .evaluate(el => Math.round(el.getBoundingClientRect().height));
  assert.ok(closeHeight >= 44, `Fechar com ${closeHeight}px`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));

  // No WebKit, o fluxo completo: editar e gravar pelas mesmas rotas.
  await rowButton(page, 'Padaria Estrela').click();
  const edit = page.locator('dialog.txn-sheet[open]');
  await edit.waitFor();
  await edit.locator('.txn-sheet-category').selectOption('cat-rest');
  await edit.locator('.txn-sheet-payee-input').fill('Café São João');
  await edit.locator('.txn-sheet-description').fill('Padaria da esquina');
  await edit.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length >= 2);
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('.txn-row')].find(el => el.textContent.includes('Café São João'));
    return !!row && /Restaurante/.test(row.textContent);
  });
});

test('TRANSAÇÕES iPhone (WebKit): teclado/visualViewport mantém campo, sugestões e rodapé visíveis', async t => {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const { page } = await openSheetPage(t, {
    browserType: webkit,
    viewport: IPHONE_VIEWPORT,
    contextOptions: { hasTouch: true, isMobile: true },
  });
  const sheet = await openEditableSheet(page);
  const input = sheet.locator('.txn-sheet-payee-input');
  await input.focus();

  const fake = await page.evaluate(() => {
    const vv = window.visualViewport;
    if (!vv) return false;
    try {
      Object.defineProperty(vv, 'height', { configurable: true, get: () => 400 });
      Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event('resize'));
      return true;
    } catch {
      return false;
    }
  });
  if (!fake) {
    t.skip('visualViewport não permite simular o teclado neste WebKit');
    return;
  }
  await page.waitForFunction(() => parseFloat(
    /** @type {HTMLElement} */ (document.querySelector('dialog.txn-sheet[open]'))
      .style.getPropertyValue('--txn-sheet-kb')) >= 400);
  await page.waitForFunction(() => {
    const input = document.querySelector('.txn-sheet-payee-input').getBoundingClientRect();
    const save = document.querySelector('[data-sheet-save]').getBoundingClientRect();
    return input.bottom <= 400 && save.bottom <= 400;
  });
  const boxes = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    return {
      kb: /** @type {HTMLElement} */ (document.querySelector('dialog.txn-sheet[open]'))
        .style.getPropertyValue('--txn-sheet-kb'),
      inputBottom: rect('.txn-sheet-payee-input').bottom,
      saveBottom: rect('[data-sheet-save]').bottom,
      suggestBottom: /** @type {HTMLElement} */ (document.querySelector('.txn-sheet-suggest')).hidden
        ? 0 : rect('.txn-sheet-suggest').bottom,
    };
  });
  assert.ok(parseFloat(boxes.kb) >= 400, `teclado de ${boxes.kb}`);
  assert.ok(boxes.inputBottom <= 400, `campo em foco em ${boxes.inputBottom}px`);
  assert.ok(boxes.saveBottom <= 400, `Salvar em ${boxes.saveBottom}px`);
  assert.ok(boxes.suggestBottom <= 400, `sugestões em ${boxes.suggestBottom}px`);
});

test('TRANSAÇÕES telefone: cor do valor segue a regra única (receita, despesa, transferência)', async t => {
  const payload = {
    transactions: [
      base({ id: 'receita', amount: 100000, description: 'Salário', payeeName: 'Empresa',
        categoryName: '💼 Salário', flowKind: 'receita' }),
      base({ id: 'despesa', amount: -2500, description: 'Padaria', payeeName: 'Padaria Estrela',
        categoryName: '🛒 Mercado' }),
      base({ id: 'xfer', amount: -5000, description: 'Para a reserva', payeeName: '',
        transferAccount: 'Reserva', flowKind: 'interna', editable: false }),
    ],
  };
  const { page } = await openSheetPage(t, { payload });
  const classes = {};
  for (const name of ['Empresa', 'Padaria Estrela', 'Para a reserva']) {
    await rowButton(page, name).click();
    const value = page.locator('dialog.txn-sheet[open] .txn-sheet-val');
    await value.waitFor();
    classes[name] = await value.getAttribute('class');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  }
  assert.match(classes.Empresa, /val-pos/);
  assert.match(classes['Padaria Estrela'], /val-out/);
  assert.doesNotMatch(classes['Para a reserva'], /val-(pos|out|neg)/, 'transferência sem cor');
});

test('TRANSAÇÕES telefone: erro de gravação mantém a folha aberta com a mensagem', async t => {
  const { page } = await openSheetPage(t);
  const sheet = await openEditableSheet(page);
  await page.route('**/api/transaction-category', route => route.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: 'transação dividida: altere no Actual' }),
  }));
  await sheet.locator('.txn-sheet-category').selectOption('cat-rest');
  await sheet.locator('[data-sheet-save]').click();
  const error = sheet.locator('.txn-sheet-error');
  await error.waitFor();
  assert.match(await error.innerText(), /Não foi possível salvar/);
  assert.equal(await sheet.isVisible(), true, 'a folha continua aberta');
  assert.equal(await sheet.locator('[data-sheet-save]').isEnabled(), true, 'Salvar volta a funcionar');
  assert.equal(await sheet.locator('.txn-sheet-category').inputValue(), 'cat-rest', 'a escolha não se perde');
});

test('TRANSAÇÕES telefone: gravação em curso não fecha a folha de outra transação', async t => {
  const { page } = await openSheetPage(t);
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise(resolve => { release = () => resolve(undefined); });
  await page.route('**/api/transaction-category', async route => {
    await gate;
    return route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }),
    });
  });

  const first = await openEditableSheet(page);
  await first.locator('.txn-sheet-category').selectOption('cat-rest');
  await first.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => /** @type {HTMLDialogElement|null} */ (
    document.querySelector('dialog.txn-sheet[open]'))?.getAttribute('aria-busy') === 'true');

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));

  const second = await openEditableSheet(page, 'PIX');
  await second.locator('.txn-sheet-description').fill('Digitando na segunda');
  release();
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length >= 1);

  assert.equal(await second.isVisible(), true, 'a gravação antiga não fecha a folha nova');
  assert.equal(await second.locator('.txn-sheet-description').inputValue(), 'Digitando na segunda',
    'o texto digitado na folha nova continua lá');
});

test('TRANSAÇÕES telefone: gravação pendente trava os campos e o fechamento por toque', async t => {
  const { page } = await openSheetPage(t);
  /** @type {() => void} */
  let fail = () => {};
  const gate = new Promise(resolve => { fail = () => resolve(undefined); });
  await page.route('**/api/transaction-category', async route => {
    await gate;
    return route.fulfill({
      status: 400, contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: 'categoria recusada' }),
    });
  });

  const sheet = await openEditableSheet(page);
  await page.waitForFunction(() => !!document.querySelector('.txn-sheet-category option[value="cat-rest"]'));
  await sheet.locator('.txn-sheet-category').selectOption('cat-rest');
  await sheet.locator('.txn-sheet-payee-input').fill('Café São João');
  await sheet.locator('.txn-sheet-description').fill('Padaria da esquina');
  await sheet.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => /** @type {HTMLDialogElement|null} */ (
    document.querySelector('dialog.txn-sheet[open]'))?.getAttribute('aria-busy') === 'true');

  const locked = await page.evaluate(() => {
    const dialog = /** @type {HTMLDialogElement} */ (document.querySelector('dialog.txn-sheet[open]'));
    /** @param {string} selector */
    const disabled = selector => [...dialog.querySelectorAll(selector)]
      .map(element => /** @type {HTMLInputElement|HTMLSelectElement|HTMLButtonElement} */ (element).disabled);
    return {
      category: disabled('.txn-sheet-category'),
      payee: disabled('.txn-sheet-payee-input'),
      description: disabled('.txn-sheet-description'),
      clear: disabled('[data-sheet-payee-clear]'),
      suggestions: disabled('.txn-sheet-suggest button'),
      save: disabled('[data-sheet-save]'),
      cancel: disabled('[data-sheet-cancel]'),
    };
  });
  for (const [field, states] of Object.entries(locked)) {
    assert.ok(states.length > 0, `${field} existe na folha`);
    assert.ok(states.every(Boolean), `${field} desabilitado durante a gravação`);
  }

  // Com a gravação em voo, nem o fundo nem a alça podem descartar o que está na tela.
  await page.mouse.click(4, 4);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 80)));
  assert.equal(await sheet.isVisible(), true, 'toque no fundo espera a gravação');
  const handle = await sheet.locator('[data-sheet-handle]').boundingBox();
  assert.ok(handle, 'alça da folha visível');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 140, { steps: 6 });
  await page.mouse.up();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 80)));
  assert.equal(await sheet.isVisible(), true, 'arrastar a alça espera a gravação');

  fail();
  await sheet.locator('.txn-sheet-error').waitFor();
  const unlocked = await page.evaluate(() => {
    const dialog = /** @type {HTMLDialogElement} */ (document.querySelector('dialog.txn-sheet[open]'));
    /** @param {string} selector */
    const enabled = selector => [...dialog.querySelectorAll(selector)]
      .every(element => !/** @type {HTMLInputElement|HTMLSelectElement|HTMLButtonElement} */ (element).disabled);
    return {
      category: enabled('.txn-sheet-category'),
      payee: enabled('.txn-sheet-payee-input'),
      description: enabled('.txn-sheet-description'),
      clear: enabled('[data-sheet-payee-clear]'),
      suggestions: enabled('.txn-sheet-suggest button'),
      categoryValue: /** @type {HTMLSelectElement} */ (dialog.querySelector('.txn-sheet-category')).value,
      payeeValue: /** @type {HTMLInputElement} */ (dialog.querySelector('.txn-sheet-payee-input')).value,
      descriptionValue: /** @type {HTMLInputElement} */ (dialog.querySelector('.txn-sheet-description')).value,
    };
  });
  for (const field of ['category', 'payee', 'description', 'clear', 'suggestions']) {
    assert.equal(unlocked[field], true, `${field} reabilitado depois do erro`);
  }
  assert.equal(unlocked.categoryValue, 'cat-rest', 'a categoria escolhida continua');
  assert.equal(unlocked.payeeValue, 'Café São João', 'o favorecido digitado continua');
  assert.equal(unlocked.descriptionValue, 'Padaria da esquina', 'a descrição digitada continua');
});

test('TRANSAÇÕES telefone: resposta de folha desmontada não contamina a montagem nova', async t => {
  const { page } = await openSheetPage(t);
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise(resolve => { release = () => resolve(undefined); });
  await page.route('**/api/transaction-category', async route => {
    await gate;
    return route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }),
    });
  });

  const sheet = await openEditableSheet(page);
  await sheet.locator('.txn-sheet-category').selectOption('cat-rest');
  await sheet.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => /** @type {HTMLDialogElement|null} */ (
    document.querySelector('dialog.txn-sheet[open]'))?.getAttribute('aria-busy') === 'true');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));

  // Sai de Transações e volta com a gravação da folha ainda em voo.
  await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    w.Pages.transacoes.teardown();
    await w.Pages.transacoes.init(document.body);
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.txn-row')]
    .some(row => row.textContent.includes('Padaria Estrela')));
  const before = await page.evaluate(() => ({
    loads: /** @type {any} */ (window).__transactionLoads,
    toasts: /** @type {any} */ (window).__toasts.length,
  }));

  release();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));

  assert.deepEqual(await page.evaluate(() => ({
    loads: /** @type {any} */ (window).__transactionLoads,
    toasts: /** @type {any} */ (window).__toasts.length,
  })), before, 'a resposta antiga não recarrega nem avisa na montagem nova');
  const reopened = await openEditableSheet(page, 'Padaria Estrela');
  assert.equal(await reopened.locator('.txn-sheet-category').inputValue(), 'cat-mercado',
    'a montagem nova não recebe o override da gravação antiga');
});

test('TRANSAÇÕES telefone: parcela recarrega todos os meses afetados, inclusive em sucesso parcial', async t => {
  const payloads = {
    '2026-05': sheetPayload(), '2026-06': sheetPayload(),
    '2026-07': sheetPayload(), '2026-08': sheetPayload(),
  };
  const { page } = await openSheetPage(t, { payloads });
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__sheetMonths = [];
    const original = w.cachedFetch;
    w.cachedFetch = async (url, opts) => {
      const month = new URL(url, location.origin).searchParams.get('month');
      if (month) w.__sheetMonths.push(month);
      return original(url, opts);
    };
  });
  await page.route('**/api/transaction-category', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      ok: true, ids: ['parcela-2', 'parcela-3', 'parcela-4'],
      months: ['2026-05', '2026-06', '2026-07', '2026-08'],
    }),
  }));
  await page.route('**/api/transaction-payee', route => route.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: 'favorecido recusado' }),
  }));

  const sheet = await openEditableSheet(page, 'Loja Parcelada');
  await page.evaluate(() => { /** @type {any} */ (window).__sheetMonths = []; });
  await sheet.locator('.txn-sheet-category').selectOption('cat-rest');
  await sheet.locator('.txn-sheet-payee-input').fill('Café São João');
  await sheet.locator('[data-sheet-save]').click();
  await sheet.locator('.txn-sheet-error').waitFor();

  const months = await page.evaluate(() => /** @type {any} */ (window).__sheetMonths);
  for (const month of ['2026-05', '2026-06', '2026-08']) {
    assert.ok(months.includes(month), `mês afetado ${month} recarregado (pedidos: ${months.join(', ')})`);
  }
});

test('TRANSAÇÕES telefone: sucesso parcial atualiza a base da folha por campo gravado', async t => {
  const { page, saves } = await openSheetPage(t);
  await page.route('**/api/transaction-payee', route => route.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: 'favorecido recusado' }),
  }));

  const sheet = await openEditableSheet(page);
  await sheet.locator('.txn-sheet-category').selectOption('cat-rest');
  await sheet.locator('.txn-sheet-payee-input').fill('Café São João');
  await sheet.locator('[data-sheet-save]').click();
  await sheet.locator('.txn-sheet-error').waitFor();
  assert.deepEqual(saves.category, [{ id: 'padaria', categoryId: 'cat-rest' }]);

  await sheet.locator('.txn-sheet-category').selectOption('cat-mercado');
  await sheet.locator('.txn-sheet-payee-input').fill('Padaria Estrela');
  await sheet.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));

  assert.deepEqual(saves.category, [
    { id: 'padaria', categoryId: 'cat-rest' },
    { id: 'padaria', categoryId: 'cat-mercado' },
  ], 'voltar à categoria original grava a reversão');
});

test('TRANSAÇÕES telefone: categoria oculta continua selecionada e não bloqueia outros campos', async t => {
  const payload = {
    transactions: [
      base({ id: 'oculta', amount: -1500, description: 'Compra oculta',
        payeeName: 'Loja Oculta', categoryId: 'cat-hidden', categoryName: 'Categoria Oculta' }),
    ],
  };
  const { page, saves } = await openSheetPage(t, { payload });
  const sheet = await openEditableSheet(page, 'Loja Oculta');
  await page.waitForFunction(() => !!document.querySelector('.txn-sheet-category option[value="cat-rest"]'));
  assert.equal(await sheet.locator('.txn-sheet-category').inputValue(), 'cat-hidden',
    'a categoria atual, fora do catálogo, continua selecionada');
  assert.equal(await sheet.locator('.txn-sheet-category option:checked').innerText(), 'Categoria Oculta');

  await sheet.locator('.txn-sheet-description').fill('Compra ainda oculta');
  await sheet.locator('[data-sheet-save]').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(saves.notes, [{ id: 'oculta', notes: 'Compra ainda oculta' }],
    'editar só a descrição não exige escolher outra categoria');

  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));
  const reopened = await openEditableSheet(page, 'Loja Oculta');
  await page.waitForFunction(() => !!document.querySelector('.txn-sheet-category option[value="cat-rest"]'));
  assert.equal(await reopened.locator('.txn-sheet-category').inputValue(), 'cat-hidden',
    'o catálogo em cache também preserva a categoria oculta');
});
