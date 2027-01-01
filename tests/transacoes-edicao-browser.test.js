'use strict';
require('./_setup');

// Transações no navegador: nomes longos de categoria, recorte de data e edição de
// categoria, favorecido e descrição no desktop.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { launchShared } = require('./_browser-pool.js');
const { assertNoDesktopSqueeze } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { expectText, openTransactionsPage } = require('./_transacoes-harness.js');

// O badge de categoria tinha teto de 16ch — largura pensada para 390px. A
// 1920px ele cortava "🚕 Transporte Urbano e Apps" (151px de texto contra
// 135px de badge) com ~700px livres na mesma linha: encurtar sem necessidade,
// que é o defeito exato. Os nomes sintéticos abaixo mantêm comprimentos
// representativos; nomes curtos não exercitariam o problema.
// 181–182px a 12px/500 (Chromium e WebKit): 3px acima do maior nome de categoria
// medido num orçamento real. É o nome que decide a largura da coluna.
const CATEGORIA_LONGA = '🎓 Cursos, livros e treinamentos';

function longCategoryPayload() {
  const nomes = [
    '🚕 Transporte Urbano e Apps',
    '🎁 Aniversário / Presentes',
    '👚 Vestuário e Acessórios',
    '📊 Serviços Financeiros',
    '🔧 Manutenção Residencial',
    CATEGORIA_LONGA,
    '🛒 Mercado',
  ];
  return {
    transactions: nomes.map((categoryName, i) => ({
      id: `long-${i}`,
      date: '2026-07-29',
      amount: -1234567,
      description: 'Pagamento de assinatura SEGURADORA EXEMPLO S.A.',
      notes: '', payeeName: 'Seguradora Exemplo', importedDescription: '',
      categoryName,
      accountName: 'Cartão Visa A',
      currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa',
    })),
  };
}

test('TRANSAÇÕES: badge de categoria não corta com espaço livre na linha (1920×1080)', async t => {
  const { browser, page } = await openTransactionsPage(longCategoryPayload(), {
    viewport: { width: 1920, height: 1080 },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length >= 5);

  await assertNoDesktopSqueeze(page, { label: 'TRANSAÇÕES @1920' });
});

// A célula de categoria quebra linha quando o nome não cabe (leitura completa),
// então coluna estreita não corta: dobra a altura da linha. Com o card entre
// 900 e 1099px a coluna tinha 160px e seis nomes reais passavam disso. A altura
// igual à da categoria curta é a prova de que o nome coube em uma linha.
test('TRANSAÇÕES desktop: o nome de categoria mais longo cabe em uma linha', async t => {
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
    const { browser, page } = await openTransactionsPage(longCategoryPayload(), { viewport });
    t.after(() => browser.close());
    await page.waitForFunction(() => document.querySelectorAll('.txn-row').length >= 5);

    const medida = await page.evaluate(() => {
      const altura = nome => {
        const linha = [...document.querySelectorAll('.trx-list .txn-row')].find(row => row.textContent.includes(nome));
        return Math.round(linha.querySelector('.txn-cat').getBoundingClientRect().height);
      };
      return {
        card: Math.round(document.querySelector('.trx-list').getBoundingClientRect().width),
        longa: altura('Cursos, livros e treinamentos'),
        curta: altura('Mercado'),
      };
    });
    assert.equal(medida.longa, medida.curta,
      `${viewport.width}px (card de ${medida.card}px): a categoria longa quebrou em mais de uma linha`);
  }
});

// ─── RECORTE DE DATA (deep link do Resumo diário e do semanal) ───────────────
// O e-mail fala de um dia ou de uma semana e o link caía no mês inteiro. Aqui o
// recorte é testado na página REAL: o que a lista mostra, o que a faixa declara
// e o que sobra quando o usuário desiste do recorte.

function rangePayloads() {
  const txn = (id, date, amount) => ({
    id, date, amount, description: 'Compra ' + id, notes: '', payeeName: 'Loja',
    importedDescription: '', categoryName: 'Alimentação', accountName: 'Conta B',
    currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa',
  });
  return {
    '2026-09': { transactions: [
      txn('antes', '2026-09-12', -1000),
      txn('inicio', '2026-09-13', -2000),
      txn('meio', '2026-09-15', -3000),
      txn('fim', '2026-09-19', -4000),
      txn('depois', '2026-09-20', -5000),
    ] },
    '2026-10': { transactions: [
      txn('outubro', '2026-10-02', -6000),
      txn('fora-da-semana', '2026-10-09', -7000),
    ] },
  };
}

test('TRANSAÇÕES: o deep link recorta a semana e a faixa declara o recorte', async t => {
  const payloads = rangePayloads();
  const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
    payloads, currentMonth: '2026-09', fixedNow: '2026-09-20T12:00:00', search: '?de=2026-09-13&ate=2026-09-19',
  });
  t.after(() => browser.close());

  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll('.txn-row')].map(row => row.textContent));
  assert.equal(ids.length, 3, `só a semana entra: ${ids.join(' | ')}`);
  assert.ok(!ids.join(' ').includes('antes'), 'a véspera do recorte fica de fora');
  assert.ok(!ids.join(' ').includes('depois'), 'o dia seguinte fica de fora');

  const faixa = page.locator('#trx-range');
  assert.equal(await faixa.isVisible(), true, 'a faixa acende com o recorte');
  await expectText(faixa, /13\/09 a 19\/09/);
  await expectText(faixa, /3 lançamentos/);

  // O recorte não muda o repouso da página: o escopo segue "No orçamento".
  assert.equal(await page.locator('#f-scope').inputValue(), 'on');
});

test('TRANSAÇÕES: "Ver o mês inteiro" devolve o mês e apaga o recorte da URL', async t => {
  const payloads = rangePayloads();
  const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
    payloads, currentMonth: '2026-09', search: '?de=2026-09-13&ate=2026-09-19',
  });
  t.after(() => browser.close());

  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 3);
  await page.locator('#trx-range-clear').click();
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 5);

  assert.equal(await page.locator('#trx-range').isHidden(), true, 'a faixa some com o recorte');
  assert.equal(await page.evaluate(() => location.search), '',
    'o link do e-mail não fica colado na barra de endereço');
});

test('TRANSAÇÕES: a semana que cruza a virada do mês traz os dois meses', async t => {
  const payloads = rangePayloads();
  const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
    payloads, currentMonth: '2026-09', search: '?de=2026-09-27&ate=2026-10-03',
  });
  t.after(() => browser.close());

  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
  const texto = await page.locator('#trx-list').textContent();
  assert.ok(texto.includes('outubro'), `o lado de outubro entra: ${texto}`);
  assert.ok(!texto.includes('fora-da-semana'), 'o que está fora da semana não entra');
});

test('TRANSAÇÕES: navegar de mês descarta o recorte — um dono por vez', async t => {
  const payloads = rangePayloads();
  const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
    payloads, currentMonth: '2026-09', search: '?de=2026-09-13&ate=2026-09-19',
  });
  t.after(() => browser.close());

  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 3);
  await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-09'));
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 5);
  assert.equal(await page.locator('#trx-range').isHidden(), true);
});

test('TRANSAÇÕES: intervalo inválido na URL abre o mês, sem tela quebrada', async t => {
  const payloads = rangePayloads();
  const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
    payloads, currentMonth: '2026-09', search: '?de=ontem&ate=2026-13-45',
  });
  t.after(() => browser.close());

  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 5);
  assert.equal(await page.locator('#trx-range').isHidden(), true, 'sem faixa, sem recorte');
});

// ─── TROCA DE CATEGORIA NO DESKTOP ───────────────────────────────────────────
// No desktop a categoria de uma linha editável vira botão: abre o catálogo num
// <select> e grava ao escolher. `editable` vem do servidor — a página
// não decide o que é split, transferência ou conta fora do orçamento.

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

function editablePayload(overrides = {}) {
  const base = {
    date: '2026-07-29', notes: '', payeeName: '', importedDescription: '', accountName: 'Conta B',
    currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa',
  };
  return {
    transactions: [
      { ...base, id: 'padaria', amount: -2500, description: 'Padaria', notes: 'Padaria',
        payeeName: 'Padaria Estrela', categoryId: 'cat-mercado',
        categoryName: '🛒 Mercado', editable: true, ...overrides.padaria },
      { ...base, id: 'pix', amount: -9000, description: 'PIX', categoryId: null, categoryName: null,
        editable: true },
      { ...base, id: 'filho', amount: -4000, description: 'Parcela', categoryId: 'cat-mercado',
        categoryName: '🛒 Mercado', editable: false },
      { ...base, id: 'xfer', amount: -5000, description: 'Para a reserva', categoryId: null,
        categoryName: null, transferAccount: 'Reserva', flowKind: 'interna', editable: false },
    ],
    reviewCounts: null,
  };
}

/**
 * Abre Transações a 1920×1080 com as rotas de catálogo e de gravação. `save`
 * decide a resposta do POST de categoria, `noteSave` a de descrição e
 * `payeeSave` a de favorecido (o padrão ecoa o que a rota devolveria); depois
 * de uma gravação o `cachedFetch` do mês devolve `afterSave` (o que o servidor
 * diria com a edição gravada).
 * @param {any} t
 * @param {{save?: {ok: boolean, error?: string, syncPending?: boolean}, saveStatus?: number, afterSave?: any,
 *   noteSave?: {ok: boolean, error?: string, notes?: string, syncPending?: boolean}, noteSaveStatus?: number,
 *   payeeSave?: {ok: boolean, error?: string, payeeId?: string, payeeName?: string}, payeeSaveStatus?: number,
 *   payload?: any}} [opts]
 */
async function openCategoryEditing(t, {
  save = { ok: true }, saveStatus = 200, afterSave, noteSave, noteSaveStatus = 200,
  payeeSave, payeeSaveStatus = 200, payload = editablePayload(),
} = {}) {
  const { browser, page } = await openTransactionsPage(payload, {
    viewport: { width: 1920, height: 1080 },
  });
  t.after(() => browser.close());
  const saves = [];
  let catalogLoads = 0;
  await page.route('**/api/categories', route => {
    catalogLoads++;
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, categories: CATEGORY_CATALOG }),
    });
  });
  await page.route('**/api/transaction-category', route => {
    saves.push(route.request().postDataJSON());
    return route.fulfill({ status: saveStatus, contentType: 'application/json', body: JSON.stringify(save) });
  });
  const noteSaves = [];
  await page.route('**/api/transaction-notes', route => {
    const body = route.request().postDataJSON();
    noteSaves.push(body);
    return route.fulfill({
      status: noteSaveStatus, contentType: 'application/json',
      body: JSON.stringify(noteSave || { ok: true, notes: body.notes }),
    });
  });
  let payeeCatalogLoads = 0;
  await page.route('**/api/payees', route => {
    payeeCatalogLoads++;
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, payees: PAYEE_CATALOG }),
    });
  });
  const payeeSaves = [];
  await page.route('**/api/transaction-payee', route => {
    const body = route.request().postDataJSON();
    payeeSaves.push(body);
    const existing = PAYEE_CATALOG.find(p => p.id === body.payeeId);
    return route.fulfill({
      status: payeeSaveStatus, contentType: 'application/json',
      body: JSON.stringify(payeeSave || (existing
        ? { ok: true, payeeId: existing.id, payeeName: existing.name }
        : { ok: true, payeeId: 'pay-new', payeeName: body.payeeName })),
    });
  });
  if (afterSave) {
    await page.evaluate(fresh => {
      const w = /** @type {any} */ (window);
      const original = w.cachedFetch;
      w.cachedFetch = async (url, opts) => (w.__toasts.length
        ? { data: { ok: true, ...fresh }, fromCache: false }
        : original(url, opts));
    }, afterSave);
  }
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 4);
  return { page, saves, noteSaves, payeeSaves,
    catalogLoads: () => catalogLoads, payeeCatalogLoads: () => payeeCatalogLoads };
}

const rowOf = (page, description) => page.locator('.txn-row', { hasText: description });

test('TRANSAÇÕES desktop: só a linha editável oferece a troca de categoria', async t => {
  const { page } = await openCategoryEditing(t);
  assert.equal(await rowOf(page, 'Padaria').locator('button.txn-cat-edit').count(), 1);
  assert.equal(await rowOf(page, 'PIX').locator('button.txn-cat-edit').count(), 1, 'sem categoria também');
  assert.equal(await rowOf(page, 'Parcela').locator('button.txn-cat-edit').count(), 0);
  assert.equal(await rowOf(page, 'Para a reserva').locator('button.txn-cat-edit').count(), 0);
  assert.equal(
    await rowOf(page, 'Padaria').locator('button.txn-cat-edit').getAttribute('aria-label'),
    'Alterar categoria: 🛒 Mercado',
  );
});

test('TRANSAÇÕES desktop: aviso de edição conjunta usa data-tooltip, não title nativo', async t => {
  const installment = {
    number: 2, total: 5, purchaseDate: '2026-07-01', totalAmount: 12500,
    billDueDate: '2026-08-10', linkedCount: 5, linkState: 'complete', transactions: [],
  };
  const { page } = await openCategoryEditing(t, {
    payload: editablePayload({ padaria: { installment } }),
  });
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-cat-edit').click();
  const select = row.locator('select.txn-cat-select');
  await select.waitFor();

  const hint = 'Editar categoria, favorecido ou descrição altera as 5 parcelas desta compra.';
  assert.equal(await select.getAttribute('data-tooltip'), hint);
  assert.equal(await select.getAttribute('title'), null, 'title nativo não abre por teclado nem no toque');
  assert.equal(await select.getAttribute('aria-description'), hint);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: hint, type: 'info' }]);
});

test('TRANSAÇÕES desktop: escolher a categoria grava, redesenha a linha e relê o mês', async t => {
  const fresh = editablePayload({
    padaria: { categoryId: 'cat-rest', categoryName: '🍽️ Restaurante' },
  });
  fresh.transactions[1].description = 'PIX relido';
  const { page, saves, catalogLoads } = await openCategoryEditing(t, { afterSave: fresh });

  await rowOf(page, 'Padaria').locator('button.txn-cat-edit').click();
  const select = rowOf(page, 'Padaria').locator('select.txn-cat-select');
  await select.waitFor();
  assert.equal(await select.inputValue(), 'cat-mercado', 'abre na categoria atual');
  assert.deepEqual(
    await select.locator('optgroup').evaluateAll(groups => groups.map(g => g.getAttribute('label'))),
    ['Gasto livre', 'Receitas'],
  );

  await select.selectOption('cat-rest');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(saves, [{ id: 'padaria', categoryId: 'cat-rest' }]);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'Categoria alterada para 🍽️ Restaurante.', type: 'ok' }]);

  const button = rowOf(page, 'Padaria').locator('button.txn-cat-edit');
  await button.waitFor();
  assert.match(await button.innerText(), /Restaurante/);
  assert.equal(await button.evaluate(el => el === document.activeElement), true, 'foco volta à linha');
  assert.equal(await page.locator('select.txn-cat-select').count(), 0);
  await rowOf(page, 'PIX relido').waitFor();

  // Segunda edição não busca o catálogo de novo.
  await rowOf(page, 'PIX relido').locator('button.txn-cat-edit').click();
  await rowOf(page, 'PIX relido').locator('select.txn-cat-select').waitFor();
  assert.equal(catalogLoads(), 1);
});

test('TRANSAÇÕES desktop: payload velho (cache) não desfaz a troca gravada', async t => {
  // Falha se a página repintar o payload anterior à gravação por cima da troca.
  const { page } = await openCategoryEditing(t, { afterSave: editablePayload() });
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-cat-edit').click();
  await row.locator('select.txn-cat-select').selectOption('cat-rest');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.match(await row.locator('button.txn-cat-edit').innerText(), /Restaurante/);
});

test('TRANSAÇÕES desktop: Esc, sair do campo e a opção vazia fecham sem gravar', async t => {
  const { page, saves } = await openCategoryEditing(t);
  const row = rowOf(page, 'Padaria');

  // O clique já abre a lista nativa: o 1º Esc fecha a lista, o 2º o editor.
  await row.locator('button.txn-cat-edit').click();
  await row.locator('select.txn-cat-select').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await row.locator('button.txn-cat-edit').waitFor();

  await row.locator('button.txn-cat-edit').click();
  await row.locator('select.txn-cat-select').waitFor();
  await page.locator('#f-search').focus();
  await row.locator('button.txn-cat-edit').waitFor();

  await row.locator('button.txn-cat-edit').click();
  await row.locator('select.txn-cat-select').selectOption('');
  await row.locator('button.txn-cat-edit').waitFor();
  assert.deepEqual(saves, []);
});

test('TRANSAÇÕES desktop: recusa do servidor avisa e devolve a categoria antiga', async t => {
  const { page, saves } = await openCategoryEditing(t, {
    saveStatus: 400, save: { ok: false, error: 'transação dividida: altere no Actual' },
  });
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-cat-edit').click();
  await row.locator('select.txn-cat-select').selectOption('cat-rest');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);

  assert.equal(saves.length, 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts), [{
    message: 'Erro ao alterar a categoria: Detalhe técnico: transação dividida: altere no Actual',
    type: 'error',
  }]);
  await row.locator('button.txn-cat-edit').waitFor();
  assert.match(await row.locator('button.txn-cat-edit').innerText(), /Mercado/);
});

// ─── FAVORECIDO E DESCRIÇÃO NO DESKTOP ───────────────────────────────────────
// O favorecido é coluna própria quando o card tem largura para ela; a descrição
// (nota do Actual) é editável nas mesmas linhas em que a categoria é.

/** Caixa de cada célula de favorecido visível: x e largura. */
function payeeBoxes(page) {
  return page.locator('.txn-payee').evaluateAll(cells => cells.map(cell => {
    const box = cell.getBoundingClientRect();
    return { x: Math.round(box.left), width: Math.round(box.width), text: cell.textContent };
  }));
}

test('TRANSAÇÕES desktop: coluna Favorecido alinhada, com traço quando não há favorecido', async t => {
  const { page } = await openCategoryEditing(t);
  const boxes = await payeeBoxes(page);
  assert.equal(boxes.length, 4);
  assert.ok(boxes.every(box => box.width > 0), 'a coluna aparece a 1920');
  assert.equal(new Set(boxes.map(box => box.x)).size, 1, 'mesma coluna em todas as linhas');
  assert.equal(new Set(boxes.map(box => box.width)).size, 1, 'mesma largura em todas as linhas');
  assert.equal(await rowOf(page, 'Padaria').locator('.txn-payee').textContent(), 'Favorecido: Padaria Estrela');
  assert.equal(await rowOf(page, 'Padaria').locator('.txn-payee').getAttribute('data-tooltip'), 'Padaria Estrela');
  assert.equal(await rowOf(page, 'PIX').locator('.txn-payee').innerText(), '—');
  // A coluna fica entre a descrição e a Conta.
  const order = await rowOf(page, 'Padaria').evaluate(row => {
    const cells = [...row.children].flatMap(cell => cell.classList.contains('txn-meta')
      ? [...cell.children] : [cell]);
    return cells.map(cell => cell.className.split(' ')[0]);
  });
  assert.deepEqual(order.slice(0, 3), ['txn-desc', 'txn-payee', 'txn-acct']);
});

test('TRANSAÇÕES desktop: rótulos das colunas alinhados com as células da linha', async t => {
  const { page } = await openCategoryEditing(t);
  const head = page.locator('.trx-colhead');
  assert.equal(await head.isVisible(), true);
  assert.equal(await head.getAttribute('aria-hidden'), 'true',
    'cada célula já se anuncia; o rótulo é só visual');
  assert.deepEqual(await head.locator('span').allInnerTexts(),
    ['DESCRIÇÃO', 'FAVORECIDO', 'CONTA', 'CATEGORIA', 'VALOR']);
  const edges = await page.evaluate(() => {
    const labels = [...document.querySelectorAll('.trx-colhead > span')];
    const cells = [...document.querySelector('.txn-row').children].flatMap(cell => cell.classList.contains('txn-meta')
      ? [...cell.children] : [cell]);
    const left = el => Math.round(el.getBoundingClientRect().left);
    const right = el => Math.round(el.getBoundingClientRect().right);
    return {
      labels: [...labels.slice(0, 3).map(left), right(labels[4])],
      cells: [...cells.slice(0, 3).map(left), right(cells[4])],
      label: left(labels[3]),
      category: cells[3].getBoundingClientRect(),
    };
  });
  assert.deepEqual(edges.labels, edges.cells, 'Descrição, Favorecido, Conta e Valor');
  // O botão de edição da categoria avança sobre o gap: o rótulo cai dentro dele.
  assert.ok(edges.label >= edges.category.left && edges.label < edges.category.right,
    JSON.stringify(edges));
});

test('TRANSAÇÕES: card estreito (800px) esconde a coluna Favorecido', async t => {
  const { browser, page } = await openTransactionsPage(editablePayload(), {
    viewport: { width: 800, height: 900 },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 4);
  const listWidth = await page.locator('#trx-list').evaluate(el => el.getBoundingClientRect().width);
  assert.ok(listWidth < 900, `card de ${listWidth}px precisa estar abaixo do degrau`);
  assert.ok((await payeeBoxes(page)).every(box => box.width === 0));
  assert.equal(await page.locator('.trx-colhead').isVisible(), false, 'rótulos só a partir de 1024px');
});

test('TRANSAÇÕES desktop: só a linha editável oferece a edição da descrição', async t => {
  const { page } = await openCategoryEditing(t);
  assert.equal(await rowOf(page, 'Padaria').locator('button.txn-desc-edit').count(), 1);
  assert.equal(await rowOf(page, 'PIX').locator('button.txn-desc-edit').count(), 1);
  assert.equal(await rowOf(page, 'Parcela').locator('button.txn-desc-edit').count(), 0, 'split');
  assert.equal(await rowOf(page, 'Para a reserva').locator('button.txn-desc-edit').count(), 0,
    'transferência');
  assert.equal(
    await rowOf(page, 'Padaria').locator('button.txn-desc-edit').getAttribute('aria-label'),
    'Alterar descrição: Padaria',
  );
});

test('TRANSAÇÕES desktop: Enter grava a descrição, redesenha a linha e devolve o foco', async t => {
  const { page, noteSaves } = await openCategoryEditing(t);
  await rowOf(page, 'Padaria').locator('button.txn-desc-edit').click();
  const input = page.locator('input.txn-desc-input');
  await input.waitFor();
  assert.equal(await input.inputValue(), 'Padaria', 'abre com a descrição atual');
  assert.equal(await input.evaluate(el => el === document.activeElement), true);

  await input.fill('  Padaria do bairro  ');
  await input.press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(noteSaves, [{ id: 'padaria', notes: 'Padaria do bairro' }]);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'Descrição alterada.', type: 'ok' }]);

  const button = rowOf(page, 'Padaria do bairro').locator('button.txn-desc-edit');
  await button.waitFor();
  assert.equal(await button.evaluate(el => el === document.activeElement), true, 'foco volta à linha');
  assert.equal(await page.locator('input.txn-desc-input').count(), 0);
});

test('TRANSAÇÕES desktop: sair do campo com o texto mudado grava, como no Actual', async t => {
  const { page, noteSaves } = await openCategoryEditing(t);
  await rowOf(page, 'PIX').locator('button.txn-desc-edit').click();
  await page.locator('input.txn-desc-input').fill('Presente de aniversário');
  await page.locator('#f-search').focus();
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(noteSaves, [{ id: 'pix', notes: 'Presente de aniversário' }]);
  await rowOf(page, 'Presente de aniversário').waitFor();
});

test('TRANSAÇÕES desktop: payload velho (cache) não desfaz a descrição gravada', async t => {
  const { page } = await openCategoryEditing(t, { afterSave: editablePayload() });
  await rowOf(page, 'Padaria').locator('button.txn-desc-edit').click();
  await page.locator('input.txn-desc-input').fill('Padaria do bairro');
  await page.locator('input.txn-desc-input').press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await page.locator('.txn-row', { hasText: 'Padaria do bairro' }).count(), 1);
});

test('TRANSAÇÕES desktop: Esc, texto igual e texto vazio não gravam a descrição', async t => {
  const { page, noteSaves } = await openCategoryEditing(t);
  const row = rowOf(page, 'Padaria');

  await row.locator('button.txn-desc-edit').click();
  await page.locator('input.txn-desc-input').fill('Outra coisa');
  await page.keyboard.press('Escape');
  await row.locator('button.txn-desc-edit').waitFor();
  assert.equal(await row.locator('.txn-desc-text').innerText(), 'Padaria', 'Esc desfaz o digitado');

  await row.locator('button.txn-desc-edit').click();
  await page.locator('input.txn-desc-input').press('Enter');
  await row.locator('button.txn-desc-edit').waitFor();

  await row.locator('button.txn-desc-edit').click();
  await page.locator('input.txn-desc-input').fill('   ');
  await page.locator('input.txn-desc-input').press('Enter');
  await row.locator('button.txn-desc-edit').waitFor();
  assert.deepEqual(noteSaves, []);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'A descrição não pode ficar vazia.', type: 'error' }]);
});

test('TRANSAÇÕES desktop: recusa do servidor avisa e devolve a descrição antiga', async t => {
  const { page, noteSaves } = await openCategoryEditing(t, {
    noteSaveStatus: 400, noteSave: { ok: false, error: 'transação dividida: altere no Actual' },
  });
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-desc-edit').click();
  await page.locator('input.txn-desc-input').fill('Padaria do bairro');
  await page.locator('input.txn-desc-input').press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);

  assert.equal(noteSaves.length, 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts), [{
    message: 'Erro ao alterar a descrição: Detalhe técnico: transação dividida: altere no Actual',
    type: 'error',
  }]);
  await row.locator('button.txn-desc-edit').waitFor();
  assert.equal(await row.locator('.txn-desc-text').innerText(), 'Padaria');
});

// ─── FAVORECIDO EDITÁVEL NO DESKTOP ─────────────────────────────────────────
// A célula de favorecido vira botão nas mesmas linhas em que categoria e
// descrição são editáveis; o campo sugere os favorecidos já cadastrados e
// aceita um nome novo, sem perder o que foi gravado enquanto o payload do mês
// ainda não confirma.

test('TRANSAÇÕES desktop: só a linha editável oferece a troca de favorecido', async t => {
  const { page } = await openCategoryEditing(t);
  assert.equal(await rowOf(page, 'Padaria').locator('button.txn-payee-edit').count(), 1);
  assert.equal(await rowOf(page, 'PIX').locator('button.txn-payee-edit').count(), 1, 'sem favorecido também');
  assert.equal(await rowOf(page, 'Parcela').locator('button.txn-payee-edit').count(), 0, 'split');
  assert.equal(await rowOf(page, 'Para a reserva').locator('button.txn-payee-edit').count(), 0,
    'transferência');
  assert.equal(
    await rowOf(page, 'Padaria').locator('button.txn-payee-edit').getAttribute('aria-label'),
    'Alterar favorecido: Padaria Estrela',
  );
  assert.equal(
    await rowOf(page, 'PIX').locator('button.txn-payee-edit').getAttribute('aria-label'),
    'Alterar favorecido: sem favorecido',
  );
});

test('TRANSAÇÕES desktop: o campo de favorecido abre com as sugestões do catálogo', async t => {
  const { page, payeeCatalogLoads } = await openCategoryEditing(t);
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-payee-edit').click();
  const input = page.locator('input.txn-payee-input');
  await input.waitFor();
  assert.equal(await input.inputValue(), 'Padaria Estrela', 'abre com o favorecido atual');
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
  assert.equal(await input.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await page.locator('.txn-payee-menu [role="option"]').allInnerTexts(),
    PAYEE_CATALOG.map(p => p.name));
  await page.keyboard.press('Escape');

  await rowOf(page, 'PIX').locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').waitFor();
  assert.equal(payeeCatalogLoads(), 1, 'o catálogo é buscado uma vez só');
});

test('TRANSAÇÕES desktop: digitar filtra as sugestões de favorecido', async t => {
  const { page } = await openCategoryEditing(t);
  await rowOf(page, 'PIX').locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').fill('sao');
  assert.deepEqual(await page.locator('.txn-payee-menu [role="option"]').allInnerTexts(),
    ['Café São João'], 'sem caixa nem acentos');
  await page.locator('input.txn-payee-input').fill('sem correspondência');
  assert.equal(await page.locator('.txn-payee-menu').isHidden(), true,
    'sem sugestões o painel fecha, mas o nome novo continua digitável');
});

test('TRANSAÇÕES desktop: Enter grava o favorecido existente e devolve o foco à linha', async t => {
  const { page, payeeSaves } = await openCategoryEditing(t);
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-payee-edit').click();
  const input = page.locator('input.txn-payee-input');
  await input.fill('cafe sao joao');
  await input.press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);

  assert.deepEqual(payeeSaves, [{ id: 'padaria', payeeId: 'pay-cafe' }],
    'nome sem caixa/acentos reaproveita o favorecido do catálogo pelo ID');
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'Favorecido alterado para Café São João.', type: 'ok' }]);

  const button = row.locator('button.txn-payee-edit');
  await button.waitFor();
  assert.match(await button.innerText(), /Café São João/);
  assert.equal(await button.evaluate(el => el === document.activeElement), true, 'foco volta à linha');
  assert.equal(await page.locator('input.txn-payee-input').count(), 0);
});

test('TRANSAÇÕES desktop: nome novo cria o favorecido e a linha mostra o nome', async t => {
  const { page, payeeSaves } = await openCategoryEditing(t);
  const row = rowOf(page, 'PIX');
  await row.locator('button.txn-payee-edit').click();
  const input = page.locator('input.txn-payee-input');
  await input.fill('  Padaria Nova  ');
  await input.press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);

  assert.deepEqual(payeeSaves, [{ id: 'pix', payeeName: 'Padaria Nova' }]);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'Favorecido alterado para Padaria Nova.', type: 'ok' }]);
  assert.match(await row.locator('button.txn-payee-edit').innerText(), /Padaria Nova/);
});

test('TRANSAÇÕES desktop: escolher uma sugestão grava sem esperar o blur', async t => {
  const { page, payeeSaves } = await openCategoryEditing(t);
  await rowOf(page, 'PIX').locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').waitFor();
  await page.locator('.txn-payee-menu button', { hasText: 'Mercado do Bairro' }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(payeeSaves, [{ id: 'pix', payeeId: 'pay-mercado' }]);
});

test('TRANSAÇÕES desktop: seta destaca a sugestão e Enter escolhe', async t => {
  const { page, payeeSaves } = await openCategoryEditing(t);
  await rowOf(page, 'PIX').locator('button.txn-payee-edit').click();
  const input = page.locator('input.txn-payee-input');
  await input.waitFor();
  await input.press('ArrowDown');
  assert.equal(await page.locator('.txn-payee-menu button.is-active').innerText(), 'Padaria Estrela');
  await input.press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(payeeSaves, [{ id: 'pix', payeeId: 'pay-padaria' }]);
});

test('TRANSAÇÕES desktop: Esc, texto igual e texto vazio não gravam o favorecido', async t => {
  const { page, payeeSaves } = await openCategoryEditing(t);
  const row = rowOf(page, 'Padaria');

  await row.locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').fill('Outra loja');
  await page.keyboard.press('Escape');
  await row.locator('button.txn-payee-edit').waitFor();
  assert.match(await row.locator('button.txn-payee-edit').innerText(), /Padaria Estrela/,
    'Esc desfaz o digitado');

  await row.locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').press('Enter');
  await row.locator('button.txn-payee-edit').waitFor();

  await row.locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').fill('   ');
  await page.locator('input.txn-payee-input').press('Enter');
  await row.locator('button.txn-payee-edit').waitFor();
  assert.deepEqual(payeeSaves, []);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'O favorecido não pode ficar vazio.', type: 'error' }]);
});

test('TRANSAÇÕES desktop: payload velho (cache) não desfaz o favorecido gravado', async t => {
  const { page } = await openCategoryEditing(t, { afterSave: editablePayload() });
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').fill('Padaria do bairro');
  await page.locator('input.txn-payee-input').press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.match(await row.locator('button.txn-payee-edit').innerText(), /Padaria do bairro/);
});

test('TRANSAÇÕES desktop: recusa do servidor avisa e devolve o favorecido antigo', async t => {
  const { page, payeeSaves } = await openCategoryEditing(t, {
    payeeSaveStatus: 400, payeeSave: { ok: false, error: 'transação dividida: altere no Actual' },
  });
  const row = rowOf(page, 'Padaria');
  await row.locator('button.txn-payee-edit').click();
  await page.locator('input.txn-payee-input').fill('Padaria do bairro');
  await page.locator('input.txn-payee-input').press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);

  assert.equal(payeeSaves.length, 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts), [{
    message: 'Erro ao alterar o favorecido: Detalhe técnico: transação dividida: altere no Actual',
    type: 'error',
  }]);
  await row.locator('button.txn-payee-edit').waitFor();
  assert.match(await row.locator('button.txn-payee-edit').innerText(), /Padaria Estrela/);
});

// O app é usado só pelo iPhone: a prova de que o telefone abre a folha (e não
// a edição inline) é no WebKit (CLAUDE.md). Sem o binário, o teste se declara
// pulado.
test('TRANSAÇÕES iPhone (WebKit 390): a linha abre a folha, sem edição inline nem coluna Favorecido', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const { browser, page } = await openTransactionsPage(editablePayload(), {
    browserType: webkit,
    viewport: IPHONE_VIEWPORT,
    contextOptions: { hasTouch: true, isMobile: true },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length === 4);
  assert.equal(await page.locator('button.txn-cat-edit').count(), 0);
  assert.equal(await page.locator('button.txn-desc-edit').count(), 0, 'nem a da descrição');
  assert.equal(await page.locator('button.txn-payee-edit').count(), 0, 'nem a do favorecido');
  assert.equal(await page.locator('[data-txn-sheet]').count(), 4, 'cada linha é um botão da folha');
  assert.equal(await rowOf(page, 'Padaria').locator('.txn-tap-cat').innerText(), '🛒 Mercado',
    'a categoria aparece na segunda linha');
  assert.ok((await payeeBoxes(page)).every(box => box.width === 0), 'sem coluna Favorecido');
  assert.equal(await page.locator('.trx-colhead').isVisible(), false, 'sem rótulos de coluna');
});

test('TRANSAÇÕES desktop: categoria gravada com sync pendente avisa como alerta', async t => {
  // Falha se a edição individual disser "alterada" como sucesso quando o servidor
  // respondeu syncPending: a alteração só existe neste aparelho até o sync passar.
  const { page } = await openCategoryEditing(t, { save: { ok: true, syncPending: true } });

  await rowOf(page, 'Padaria').locator('button.txn-cat-edit').click();
  await rowOf(page, 'Padaria').locator('select.txn-cat-select').selectOption('cat-rest');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'Categoria alterada para 🍽️ Restaurante. Sincronização pendente.', type: 'warning' }]);
});

test('TRANSAÇÕES desktop: descrição gravada com sync pendente avisa como alerta', async t => {
  const { page } = await openCategoryEditing(t, {
    noteSave: { ok: true, notes: 'Padaria nova', syncPending: true },
  });

  await rowOf(page, 'Padaria').locator('button.txn-desc-edit').click();
  const input = rowOf(page, 'Padaria').locator('input');
  await input.fill('Padaria nova');
  await input.press('Enter');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts),
    [{ message: 'Descrição alterada. Sincronização pendente.', type: 'warning' }]);
});
