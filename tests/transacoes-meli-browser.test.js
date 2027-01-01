'use strict';
require('./_setup');

// Mercado Livre na página Transações: aviso de compras pendentes, painel de
// revisão, aplicação/descarte e erros por código.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const { mixedPayload, openTransactionsPage } = require('./_transacoes-harness');
const path = require('node:path');

const pt = createLocaleContext('pt-BR');

function candidate(transactionId, suggested = false, extra = {}) {
  return { transactionId, date: '2026-10-05', amountCents: 15990, label: 'MERCADOLIVRE*COMPRA',
    accountName: 'Conta B', suggested, ...extra };
}

function proposal(orderId, overrides = {}) {
  return {
    orderId, title: 'Fone de ouvido Bluetooth', description: 'Fone de ouvido Bluetooth',
    orderDate: '2026-10-03T21:15:00.000-03:00', status: 'unico', batchEligible: true,
    slots: [{ slot: '0', expectedCents: 15990, candidates: [candidate('t1', true)] }],
    ...overrides,
  };
}

function mediumProposals() {
  return [
    proposal('ML-1'),
    proposal('ML-2', {
      title: 'Cadeira gamer ergonômica', description: 'Cadeira gamer ergonômica',
      orderDate: '2026-09-28T10:00:00.000-03:00',
      slots: [
        { slot: '0.1', expectedCents: 5000, candidates: [candidate('c1', true, { date: '2026-09-30', amountCents: 5000 })] },
        { slot: '0.2', expectedCents: 5000, candidates: [candidate('c2', true, { date: '2026-10-30', amountCents: 5000 })] },
      ],
    }),
    proposal('ML-3', {
      title: 'Teclado mecânico', description: 'Teclado mecânico',
      orderDate: '2026-10-01T08:00:00.000-03:00', status: 'ambiguo', batchEligible: false,
      slots: [{ slot: '0', expectedCents: 21990, candidates: [
        candidate('k1', false, { amountCents: 21990, date: '2026-10-01' }),
        candidate('k2', false, { amountCents: 21990, date: '2026-10-02' }),
      ] }],
    }),
  ];
}

function fullProposals() {
  const list = Array.from({ length: 15 }, (_, index) => proposal('ML-' + (index + 1), {
    title: 'Produto com título longo para testar quebra de linha e leitura ' + (index + 1),
    description: 'Produto com título longo para testar quebra de linha e leitura ' + (index + 1),
    orderDate: '2026-09-' + String(20 + index % 10).padStart(2, '0') + 'T10:00:00.000-03:00',
    ...(index === 14 ? { slots: Array.from({ length: 10 }, (_, part) => ({
      slot: '0.' + (part + 1), expectedCents: 3333,
      candidates: [candidate('p' + part, true, { date: '2026-10-' + String(part + 1).padStart(2, '0'), amountCents: 3333 })],
    })) } : {}),
  }));
  return list;
}

async function openPage(t, options = {}) {
  const session = await openTransactionsPage(mixedPayload(), {
    meliConnected: true,
    ...options,
  });
  t.after(() => session.browser.close());
  return session;
}

async function waitMeli(page, key, value) {
  await page.waitForFunction(([name, expected]) => /** @type {any} */ (window).__meliSettled[name] === expected,
    [key, value]);
}

describe('TRANSAÇÕES — conciliação do Mercado Livre', { concurrency: false }, () => {
  test('sem conexão não aparece aviso, não reserva espaço e não pede propostas', async t => {
    const { page } = await openPage(t, { meliConnected: false });
    await page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
    await waitMeli(page, 'status', 1);
    assert.equal(await page.locator('#trx-meli').innerHTML(), '');
    assert.equal(await page.locator('#trx-meli').evaluate(el => el.getBoundingClientRect().height), 0);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__meliCalls.proposals), 0);
  });

  test('conectado e sem pendências não mostra aviso nem espaço reservado', async t => {
    const { page } = await openPage(t, { meliProposals: [] });
    await page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
    await waitMeli(page, 'proposals', 1);
    assert.equal(await page.locator('#trx-meli').innerHTML(), '');
    assert.equal(await page.locator('#trx-meli').evaluate(el => el.getBoundingClientRect().height), 0);
  });

  test('link do sino (?conciliar=amazon) abre o painel depois que as propostas carregam', async t => {
    const { page } = await openPage(t, { search: '?conciliar=amazon', meliConnected: false, amazonConnected: true,
      amazonProposals: [proposal('111-1111111-1111111', { source: 'amazon' })] });
    await page.locator('.meli-panel').waitFor({ state: 'visible' });
    assert.match(await page.locator('.meli-panel').innerText(), /Fone de ouvido Bluetooth/);
  });

  test('link do sino sem proposta pendente da fonte só abre a página', async t => {
    const { page } = await openPage(t, { search: '?conciliar=amazon', meliProposals: [proposal('ML-1')] });
    await page.locator('#trx-meli-open').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.meli-panel').count(), 0);
  });

  test('aviso conta compras e o painel pré-seleciona únicas, deixa ambígua vazia e aplica a escolha', async t => {
    const initial = mediumProposals();
    const after = initial.slice(0, 2);
    const { page, meliPosts } = await openPage(t, {
      meliProposalsSequence: [{ proposals: initial }, { proposals: after }],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '3');
    assert.match(await page.locator('#trx-meli').innerText(), /Compras do Mercado Livre\s+3\b/);

    await page.locator('#trx-meli-open').click();
    assert.equal(await page.locator('.meli-order').count(), 3);
    assert.match(await page.locator('.meli-panel').innerText(), /Fone de ouvido Bluetooth/);
    assert.match(await page.locator('.meli-panel').innerText(), /Cadeira gamer ergonômica/);
    assert.match(await page.locator('.meli-panel').innerText(), /Teclado mecânico/);

    const uniqueRadios = page.locator('.meli-order[data-order-id="ML-1"] .meli-candidate input');
    assert.equal(await uniqueRadios.count(), 1);
    assert.equal(await uniqueRadios.isChecked(), true);
    assert.equal(await page.locator('.meli-order[data-order-id="ML-2"] .meli-candidate input').count(), 2);
    assert.deepEqual(await page.locator('.meli-order[data-order-id="ML-2"] .meli-candidate input')
      .evaluateAll(inputs => inputs.map(input => /** @type {HTMLInputElement} */ (input).checked)), [true, true]);
    assert.deepEqual(await page.locator('.meli-order[data-order-id="ML-3"] .meli-candidate input')
      .evaluateAll(inputs => inputs.map(input => /** @type {HTMLInputElement} */ (input).checked)), [false, false]);

    assert.equal(await page.locator('[data-meli-apply="ML-1"]').isDisabled(), false);
    assert.equal(await page.locator('[data-meli-apply="ML-2"]').isDisabled(), false);
    assert.equal(await page.locator('[data-meli-apply="ML-3"]').isDisabled(), true);
    assert.equal(await page.locator('[data-meli-apply-uniques]').innerText(), 'Conciliar 2 sem conflito');
    assert.equal(await page.locator('[data-meli-apply-uniques]').getAttribute('data-tooltip'),
      'Compras com um só débito compatível e que nenhuma outra compra disputa. As demais pedem a sua escolha.');

    await page.locator('.meli-order[data-order-id="ML-3"] .meli-candidate input').nth(1).check();
    assert.equal(await page.locator('[data-meli-apply="ML-3"]').isDisabled(), false);

    await page.locator('[data-meli-apply="ML-3"]').click();
    await waitMeli(page, 'apply', 1);
    assert.deepEqual(meliPosts.filter(post => post.path.endsWith('/apply')).map(post => post.body),
      [{ orderId: 'ML-3', transactionIds: ['k2'] }]);
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 2);
    assert.match(await page.locator('#trx-meli').innerText(), /Compras do Mercado Livre\s+2\b/);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__transactionLoads), 2);
  });

  test('disputa entre fontes: rotulada, sem pré-seleção, fora do lote e confirmada no aplicar individual', async t => {
    const disputed = proposal('ML-D', { status: 'ambiguo', batchEligible: false, slots: [{ slot: '0', expectedCents: 15990,
      candidates: [candidate('d1', false, { contested: true }), candidate('d2')] }] });
    const { page, meliPosts } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1'), disputed] }, { proposals: [proposal('ML-1')] }],
      confirmResults: [false, true],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '2');
    await page.locator('#trx-meli-open').click();
    const order = page.locator('.meli-order[data-order-id="ML-D"]');
    assert.deepEqual(await order.locator('.meli-candidate input').evaluateAll(inputs =>
      inputs.map(input => /** @type {HTMLInputElement} */ (input).checked)), [false, false]);
    assert.equal(await order.locator('.meli-candidate-flag').count(), 1);
    assert.match(await order.locator('.meli-candidate').first().innerText(), /Disputado por outra compra/);
    assert.equal(await page.locator('[data-meli-apply-uniques]').innerText(), 'Conciliar 1 sem conflito');

    await order.locator('.meli-candidate input').first().check();
    assert.match(await order.innerText(), /Escolha manual \(fora do lote\)/);
    await page.locator('[data-meli-apply="ML-D"]').click();
    assert.equal(meliPosts.length, 0, 'recusar a confirmação não grava');
    await page.locator('[data-meli-apply="ML-D"]').click();
    await waitMeli(page, 'apply', 1);
    assert.deepEqual(meliPosts.map(post => [post.path.split('/').pop(), post.body]),
      [['apply', { orderId: 'ML-D', transactionIds: ['d1'] }]]);
  });

  test('escolha manual não entra no lote e o lote usa a rota própria só com a sugestão', async t => {
    const { page, meliPosts } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1', { slots: [{ slot: '0', expectedCents: 15990,
        candidates: [candidate('t1', true), candidate('t9')] }] }), proposal('ML-2')] }, { proposals: [] }],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '2');
    await page.locator('#trx-meli-open').click();
    await page.locator('.meli-order[data-order-id="ML-1"] .meli-candidate input').nth(1).check();
    assert.equal(await page.locator('[data-meli-apply-uniques]').innerText(), 'Conciliar 1 sem conflito');
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 1);
    assert.deepEqual(meliPosts.map(post => [post.path.split('/').pop(), post.body]),
      [['apply-batch', { orderId: 'ML-2', transactionIds: ['t1'] }]]);
  });

  test('seleção automática antiga some quando a releitura traz disputa', async t => {
    const stale = proposal('ML-1', { status: 'ambiguo', batchEligible: false, slots: [{ slot: '0', expectedCents: 15990,
      candidates: [candidate('t1', false, { contested: true }), candidate('t2')] }] });
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1', { slots: [{ slot: '0', expectedCents: 15990,
        candidates: [candidate('t1', true), candidate('t2')] }] })] }, { proposals: [stale] }],
      meliApplySequence: [{ status: 409, body: { ok: false, error: 'MELI_PROPOSAL_CONFLICT' } }],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '1');
    await page.locator('#trx-meli-open').click();
    assert.equal(await page.locator('.meli-candidate input').first().isChecked(), true);
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 1);
    await waitMeli(page, 'proposals', 2);
    await page.waitForFunction(() => document.querySelector('.meli-candidate-flag'));
    assert.deepEqual(await page.locator('.meli-candidate input').evaluateAll(inputs =>
      inputs.map(input => /** @type {HTMLInputElement} */ (input).checked)), [false, false]);
    assert.equal(await page.locator('[data-meli-apply-uniques]').isDisabled(), true);
    assert.ok((await page.locator('.meli-result').innerText()).includes(pt.t('transacoes:meli.errors.MELI_PROPOSAL_CONFLICT')));
  });

  test('Esc fecha o painel e devolve o foco ao botão Revisar', async t => {
    const { page } = await openPage(t, { meliProposals: mediumProposals() });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '3');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-close]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.meli-panel').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.id === 'trx-meli-open');
  });

  test('descartar pede confirmação e só então remove a compra e atualiza o contador', async t => {
    const { page, meliPosts } = await openPage(t, {
      meliProposalsSequence: [{ proposals: mediumProposals() },
        { proposals: mediumProposals().slice(1) }],
      confirmResults: [false, true],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '3');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-dismiss="ML-1"]').click();
    assert.equal(meliPosts.filter(post => post.path.endsWith('/dismiss')).length, 0);
    assert.equal(await page.locator('.meli-order[data-order-id="ML-1"]').count(), 1);

    await page.locator('[data-meli-dismiss="ML-1"]').click();
    await waitMeli(page, 'dismiss', 1);
    assert.deepEqual(meliPosts.filter(post => post.path.endsWith('/dismiss')).map(post => post.body),
      [{ orderId: 'ML-1' }]);
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 2);
    assert.match(await page.locator('#trx-meli').innerText(), /Compras do Mercado Livre\s+2\b/);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__transactionLoads), 2);
  });

  test('aplicar únicas vai em sequência, mostra progresso e separa falha com motivo localizado', async t => {
    const initial = [proposal('ML-1'), proposal('ML-2'), proposal('ML-3')];
    const remaining = [proposal('ML-2')];
    const { page, meliPosts } = await openPage(t, {
      meliProposalsSequence: [{ proposals: initial }, { proposals: remaining }],
      meliApplySequence: [
        { ok: true, applied: ['t1'], skipped: [], dryRun: false },
        { status: 409, body: { ok: false, error: 'MELI_TRANSACTION_ALREADY_APPLIED' } },
        { ok: true, applied: ['t1'], skipped: [], dryRun: false },
      ],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '3');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 3);
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 1);

    const applyBodies = meliPosts.filter(post => post.path.endsWith('/apply-batch')).map(post => post.body);
    assert.deepEqual(applyBodies.map(body => body.orderId), ['ML-1', 'ML-2', 'ML-3']);
    const result = await page.locator('.meli-result').innerText();
    assert.match(result, /2 compras conciliadas/);
    assert.match(result, /1 compra falhou/);
    assert.ok(result.includes(pt.t('transacoes:meli.errors.MELI_TRANSACTION_ALREADY_APPLIED')), result);
    assert.doesNotMatch(result, /MELI_/);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__transactionLoads), 2);
    assert.match(await page.locator('#trx-meli').innerText(), /Compras do Mercado Livre\s+1\b/);
  });

  test('aplicar com lançamento ignorado não conta sucesso, no lote e no individual', async t => {
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1'), proposal('ML-2')] }, { proposals: [proposal('ML-1')] }],
      meliApplySequence: [
        { ok: true, applied: ['t1'], skipped: [], dryRun: false },
        { ok: true, applied: [], skipped: [{ id: 't1', reason: 'erro ao gravar' }], dryRun: false },
        { ok: true, applied: [], skipped: [{ id: 't1', reason: 'erro ao gravar' }], dryRun: false },
      ],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '2');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 2);
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 1);
    const result = await page.locator('.meli-result').innerText();
    assert.match(result, /1 compra conciliada/);
    assert.match(result, /1 compra falhou/);
    assert.ok(result.includes(pt.t('transacoes:meli.errors.MELI_NOT_APPLIED')), result);
    if (process.env.MELI_SHOT) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: process.env.MELI_SHOT });
    }

    await page.locator('[data-meli-apply="ML-1"]').click();
    await waitMeli(page, 'apply', 3);
    const toast = await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1));
    assert.equal(toast.type, 'error');
    assert.doesNotMatch(toast.message, /conciliada\.$/);
  });

  test('lote parcial com sync pendente avisa mesmo sem compra totalmente conciliada', async t => {
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1')] }, { proposals: [] }],
      meliApplySequence: [{ ok: true, applied: ['t1'], skipped: [{ id: 't2', reason: 'valor alterado' }],
        dryRun: false, syncPending: true }],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '1');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 1);
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 0);
    const toast = await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1));
    assert.equal(toast.type, 'warning');
    assert.match(toast.message, /Conciliação parcial/i);
    assert.match(toast.message, /Sincronização pendente/);
    assert.doesNotMatch(toast.message, /0 compras/);
  });

  test('lote com gravação total e sync pendente mantém a contagem de compras', async t => {
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1'), proposal('ML-2')] }, { proposals: [] }],
      meliApplySequence: [
        { ok: true, applied: ['t1'], skipped: [], dryRun: false },
        { ok: true, applied: ['t1'], skipped: [], dryRun: false, syncPending: true },
      ],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '2');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 2);
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 0);
    const toast = await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1));
    assert.equal(toast.type, 'warning');
    assert.match(toast.message, /2 compras conciliadas/);
    assert.match(toast.message, /Sincronização pendente/);
    assert.doesNotMatch(toast.message, /parcial/i);
  });

  test('lote sem escrita não avisa sincronização pendente', async t => {
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1')] }, { proposals: [proposal('ML-1')] }],
      meliApplySequence: [{ ok: true, applied: [], skipped: [{ id: 't1', reason: 'valor alterado' }], dryRun: false }],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '1');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 1);
    const warned = await page.evaluate(() => /** @type {any} */ (window).__toasts
      .some(toast => /Sincronização pendente/.test(toast.message)));
    assert.equal(warned, false);
    const result = await page.locator('.meli-result').innerText();
    assert.match(result, /1 compra falhou/);
    assert.doesNotMatch(result, /conciliada/);
  });

  test('lote cheio com resultado parcial mantém as contagens e o aviso', async t => {
    const initial = fullProposals();
    /** @type {Array<{ok: boolean, applied: string[], skipped: Array<{id: string, reason: string}>,
     *   dryRun: boolean, syncPending?: boolean}>} */
    const results = initial.map(() => ({ ok: true, applied: ['t1'],
      skipped: [{ id: 't2', reason: 'valor alterado' }], dryRun: false }));
    results[results.length - 1].syncPending = true;
    const { page } = await openPage(t, {
      viewport: { width: 1440, height: 900 },
      meliProposalsSequence: [{ proposals: initial }, { proposals: initial.slice(0, 3) }],
      meliApplySequence: results,
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '15');
    await page.locator('#trx-meli-open').click();
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 15);
    await page.locator('[data-meli-apply-uniques]').click();
    await waitMeli(page, 'apply', 15);
    await page.waitForFunction(() => document.querySelectorAll('.meli-order').length === 3);
    const toast = await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1));
    assert.equal(toast.type, 'warning');
    assert.match(toast.message, /Conciliação parcial/);
    assert.match(toast.message, /Sincronização pendente/);
    assert.doesNotMatch(toast.message, /0 compras/);
    const result = await page.locator('.meli-result').innerText();
    assert.match(result, /15 compras falharam/);
  });

  test('erro de aplicação vira mensagem própria e relê a lista, sem texto cru', async t => {
    const { page } = await openPage(t, {
      meliProposals: [proposal('ML-1')],
      meliApplySequence: [{ status: 409, body: { ok: false, error: 'MELI_TRANSACTION_ALREADY_APPLIED' } }],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '1');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-apply="ML-1"]').click();
    await waitMeli(page, 'apply', 1);
    await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads === 2);
    const toast = await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1));
    assert.equal(toast.type, 'error');
    assert.match(toast.message, /já foi conciliado com outra compra/);
    assert.doesNotMatch(toast.message, /MELI_|recusado|Detalhe técnico/);
  });

  test('@390 o painel é folha inferior de 86% da altura, os lançamentos têm alvo de 44 px e o Tab fica preso', async t => {
    const { page } = await openPage(t, { viewport: { width: 390, height: 844 }, meliProposals: fullProposals() });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '15');
    await page.locator('#trx-meli-open').click();
    const box = await page.locator('.meli-panel').evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { top: rect.top, left: rect.left, width: rect.width, height: rect.height,
        vw: innerWidth, vh: innerHeight };
    });
    assert.ok(Math.abs(box.left) < 1 && Math.abs(box.width - box.vw) < 1, JSON.stringify(box));
    assert.ok(Math.abs(box.height - box.vh * 0.86) < 1 && Math.abs(box.top + box.height - box.vh) < 1, JSON.stringify(box));

    const heights = await page.locator('.meli-candidate').evaluateAll(elements =>
      elements.map(element => element.getBoundingClientRect().height));
    assert.ok(heights.length > 0 && heights.every(height => height >= 44), JSON.stringify(heights));
    assert.equal(await page.locator('.meli-order').count(), 15);
    assert.equal(await page.locator('[data-meli-apply-uniques]').innerText(), 'Conciliar 15 sem conflito');

    for (let index = 0; index < 24; index++) {
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.meli-panel'))), true,
        'o foco não pode escapar do painel');
    }
  });
});

describe('TRANSAÇÕES — conciliação da Amazon', { concurrency: false }, () => {
  const amazonProposal = (orderId, overrides = {}) => ({
    orderId, title: 'Copo térmico 1,2 L', description: 'Copo térmico 1,2 L', orderDate: '2026-10-03', status: 'unico',
    slots: [{ slot: '0', expectedCents: 15990, candidates: [candidate('a1', true, { label: 'AMAZON BR', amountCents: 15990 })] }],
    ...overrides,
  });
  const installmentProposal = orderId => amazonProposal(orderId, {
    title: 'Tênis de corrida', description: 'Tênis de corrida',
    slots: [{ slot: '0.1', installments: 3, expectedCents: 5330, candidates: [
      candidate('i1', false, { amountCents: 5330, label: 'AMAZON BR' }),
      candidate('i2', false, { amountCents: 15990, label: 'AMAZON BR TOTAL' }),
    ] }, { slot: '0.2', installments: 3, expectedCents: 5330, candidates: [candidate('i3', true, { date: '2026-11-04', amountCents: 5330 })] }],
  });

  test('só Amazon: aviso e painel identificam a fonte, e aplicar/descartar usam as rotas da Amazon', async t => {
    const { page, meliPosts } = await openPage(t, { meliConnected: false, amazonConnected: true,
      amazonProposals: [amazonProposal('702-1111111-2222222')] });
    await page.waitForFunction(() => document.getElementById('trx-meli').textContent.includes('Amazon'));
    assert.match(await page.locator('#trx-meli').innerText(), /Compras da Amazon\s+1\b/);
    await page.locator('#trx-meli-open').click();
    assert.match(await page.locator('#meli-panel-title').innerText(), /Compras da Amazon/);
    assert.equal(await page.locator('.meli-order .meli-source').innerText(), 'Amazon');
    await page.locator('[data-meli-apply]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts?.some(toast => /conciliada/.test(toast.message)));
    assert.deepEqual(meliPosts, [{ path: '/api/integrations/amazon/proposals/apply',
      body: { orderId: '702-1111111-2222222', transactionIds: ['a1'] } }]);
  });

  test('as duas fontes juntas: rótulo por compra, título misto e descarte na rota da fonte certa', async t => {
    const { page, meliPosts } = await openPage(t, { meliConnected: true, amazonConnected: true, confirmResults: [true],
      meliProposals: [proposal('ML-1')], amazonProposals: [amazonProposal('702-1111111-2222222')] });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '2');
    assert.match(await page.locator('#trx-meli').innerText(), /Compras para conciliar\s+2\b/);
    await page.locator('#trx-meli-open').click();
    assert.match(await page.locator('#meli-panel-title').innerText(), /Compras para conciliar/);
    assert.deepEqual(await page.locator('.meli-order').evaluateAll(items => items.map(item =>
      [item.getAttribute('data-order-id'), item.querySelector('.meli-source')?.textContent])).then(rows => rows.sort()),
    [['702-1111111-2222222', 'Amazon'], ['ML-1', 'Mercado Livre']]);
    await page.locator('[data-meli-dismiss="ML-1"]').click();
    await waitMeli(page, 'dismiss', 1);
    assert.equal(meliPosts[0].path, '/api/integrations/mercado-livre/proposals/dismiss');
  });

  test('parcelado: cada parcela é uma vaga e o valor ambíguo (total × parcela) leva tooltip', async t => {
    const { page } = await openPage(t, { meliConnected: false, amazonConnected: true, amazonProposals: [installmentProposal('702-3333333-4444444')] });
    await page.waitForFunction(() => document.getElementById('trx-meli').textContent.includes('Amazon'));
    await page.locator('#trx-meli-open').click();
    assert.equal(await page.locator('.meli-slot').count(), 2);
    assert.match(await page.locator('.meli-slot-legend').first().innerText(), /Parcela 1 de 3/);
    const hints = await page.locator('.meli-candidate-value[data-tooltip]').evaluateAll(items => items.map(item => item.getAttribute('data-tooltip')));
    assert.equal(hints.length, 1);
    assert.match(hints[0].replace(/ /g, ' '), /R\$ 159,90.*R\$ 53,30.*total do pedido/);
    assert.equal(await page.locator('.meli-candidate-value[data-tooltip]').getAttribute('tabindex'), '0');
    assert.match(await page.locator('.meli-order-value').getAttribute('data-tooltip'), /Soma das parcelas/);
  });

  test('privacidade mascara e restaura descrições e rótulos da conciliação pelo teclado', async t => {
    const { page } = await openPage(t, { meliConnected: false, amazonConnected: true,
      amazonProposals: [installmentProposal('702-3333333-4444444')] });
    await page.locator('#trx-meli-open').press('Enter');
    await page.locator('.meli-panel[open]').evaluate(panel => {
      const button = document.createElement('button');
      button.id = 'btn-privacy';
      panel.prepend(button);
    });
    await page.addScriptTag({ path: path.join(__dirname, '../web/privacy.js') });
    const privacy = page.locator('#btn-privacy');
    const hint = page.locator('.meli-candidate-value[aria-description]');
    const radio = page.locator('.meli-slot input[value="i2"]');
    const originalHint = await hint.getAttribute('aria-description');
    const originalLabel = await radio.getAttribute('aria-label');
    assert.match(originalHint, /159,90.*53,30/);
    assert.match(originalLabel, /159,90/);
    await privacy.press('Enter');
    assert.match(await hint.getAttribute('aria-description'), /valor oculto/i);
    assert.match(await radio.getAttribute('aria-label'), /valor oculto/i);
    assert.doesNotMatch(await hint.getAttribute('aria-description'), /159,90|53,30/);
    assert.doesNotMatch(await radio.getAttribute('aria-label'), /159,90/);
    await privacy.press('Enter');
    assert.equal(await hint.getAttribute('aria-description'), originalHint);
    assert.equal(await radio.getAttribute('aria-label'), originalLabel);
  });

  test('reembolso: rótulo próprio, sinal de crédito e meio de pagamento', async t => {
    const refund = amazonProposal('702-9999999-0000001#reembolso', {
      title: 'Copo térmico 1,2 L', description: 'Reembolso: Copo térmico 1,2 L', refund: true,
      slots: [{ slot: '0', expectedCents: 4499, refund: true, method: 'Pix', candidates: [
        candidate('c1', true, { amountCents: 4499 })] }],
    });
    const { page } = await openPage(t, { meliConnected: false, amazonConnected: true, amazonProposals: [refund] });
    await page.waitForFunction(() => document.getElementById('trx-meli').textContent.includes('Amazon'));
    await page.locator('#trx-meli-open').click();
    const order = page.locator('.meli-order[data-refund="true"]');
    assert.equal(await order.count(), 1);
    assert.match(await order.locator('.meli-order-title').innerText(), /^Reembolso: Copo térmico/);
    assert.equal(await order.locator('.meli-order-badge').innerText(), 'Reembolso');
    assert.match(await order.locator('.meli-order-value').innerText(), /^\+R\$\s*44,99$/);
    assert.match(await order.locator('.meli-slot-method').innerText(), /^Pix$/);
    assert.equal(await order.locator('.meli-candidate-value').count(), 0, 'valor igual ao do pedido aparece só no cabeçalho');
  });

  test('compra ambígua pede a escolha do débito e explica o botão desabilitado até escolher', async t => {
    const { page } = await openPage(t, { meliProposals: mediumProposals() });
    await page.locator('#trx-meli-open').click();
    const order = page.locator('.meli-order[data-order-id="ML-3"]');
    assert.equal(await order.locator('.meli-choose').innerText(), 'Escolha qual débito é desta compra');
    const apply = order.locator('[data-meli-apply]');
    assert.equal(await apply.isDisabled(), true);
    assert.equal(await apply.getAttribute('data-tooltip'), 'Escolha o débito desta compra para conciliar');
    assert.equal(await order.locator('.meli-order-hint').isVisible(), true);
    assert.equal(await apply.innerText(), 'Conciliar');
    await order.locator('.meli-candidate').first().click();
    assert.equal(await apply.isEnabled(), true);
    assert.equal(await order.locator('.meli-choose').isHidden(), true);
    assert.equal(await order.locator('.meli-order-hint').isHidden(), true);
    assert.equal(await apply.getAttribute('data-tooltip'), null);
    assert.equal(await page.locator('.meli-order[data-order-id="ML-1"] .meli-choose').isHidden(), true);
  });

  test('Descartar diz o efeito; o botão por compra não ocupa a largura toda no desktop', async t => {
    const { page } = await openPage(t, { meliProposals: mediumProposals() });
    await page.locator('#trx-meli-open').click();
    const order = page.locator('.meli-order[data-order-id="ML-1"]');
    assert.match(await order.locator('[data-meli-dismiss]').getAttribute('data-tooltip'), /sugestão atual.*parcela futura/);
    const [button, footer] = await Promise.all([order.locator('[data-meli-apply]').boundingBox(),
      order.locator('.meli-order-actions').boundingBox()]);
    assert.ok(button.width < footer.width / 2, `botão ${button.width}px dentro de ${footer.width}px`);
  });

  test('valor igual em pedido, pagamento e débito aparece uma vez; o banner não repete "aguardando"', async t => {
    const { page } = await openPage(t, { meliProposals: [proposal('ML-1')] });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '1');
    const banner = await page.locator('#trx-meli').innerText();
    assert.doesNotMatch(banner, /aguardando conciliação/);
    assert.match(banner.replace(/\s/g, ' '), /R\$ 159,90 em parcelas a conciliar/);
    await page.locator('#trx-meli-open').click();
    const card = page.locator('.meli-order[data-order-id="ML-1"]');
    assert.equal(await card.locator('.meli-order-value').count(), 1);
    assert.equal(await card.locator('.meli-slot-value').count(), 0);
    assert.equal(await card.locator('.meli-candidate-value').count(), 0);
    assert.match((await card.innerText()).replace(/\s/g, ' '), /R\$ 159,90/);
  });

  test('indisponibilidade na primeira leitura mostra aviso desatualizado e tenta de novo', async t => {
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ status: 500, body: { ok: false, error: 'MELI_INTERNAL_ERROR' } },
        { proposals: [proposal('ML-1')] }],
    });
    await waitMeli(page, 'proposals', 1);
    assert.match(await page.locator('#trx-meli').innerText(), /desatualizada/);
    await page.locator('#trx-meli-retry').click();
    await waitMeli(page, 'proposals', 2);
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '1');
    assert.doesNotMatch(await page.locator('#trx-meli').innerText(), /desatualizada/);
  });

  test('falha ao reler mantém as compras já carregadas e não apaga o aviso', async t => {
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ proposals: fullProposals() },
        { status: 500, body: { ok: false, error: 'MELI_INTERNAL_ERROR' } }],
    });
    await waitMeli(page, 'proposals', 1);
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '15');
    await page.evaluate(() => /** @type {any} */ (window).__trxRefresh());
    await waitMeli(page, 'proposals', 2);
    await page.waitForFunction(() => /desatualizada/.test(document.querySelector('#trx-meli')?.textContent || ''));
    const banner = await page.locator('#trx-meli').innerText();
    assert.match(banner, /Compras do Mercado Livre\s+15\b/);
    assert.match(banner, /desatualizada/);
    assert.equal(await page.locator('#trx-meli-open').count(), 1);
    await page.locator('#trx-meli-open').click();
    assert.match(await page.locator('.meli-panel').innerText(), /Produto com título longo/);
    if (process.env.MELI_STALE_SHOT_DIR) {
      for (const shot of [{ name: '390', width: 390, height: 844 }, { name: '1440', width: 1440, height: 900 }]) {
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: shot.width, height: shot.height });
        await page.screenshot({ path: path.join(process.env.MELI_STALE_SHOT_DIR, `transacoes-desatualizado-${shot.name}.png`) });
      }
    }
  });

  test('conciliação com sincronização pendente mostra aviso não bloqueante', async t => {
    const { page } = await openPage(t, {
      meliProposalsSequence: [{ proposals: [proposal('ML-1')] }, { proposals: [] }],
      meliApplySequence: [{ status: 200, body: { ok: true, applied: ['t1'], skipped: [], dryRun: false, syncPending: true } }],
    });
    await page.waitForFunction(() => document.querySelector('#trx-meli .trx-rev-count')?.textContent === '1');
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-apply="ML-1"]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts?.some(toast => /Sincronização pendente/.test(toast.message)));
    const toast = await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1));
    assert.notEqual(toast.type, 'error');
    assert.match(toast.message, /conciliada/);
  });

  test('falha da Amazon não esconde as compras do Mercado Livre', async t => {
    const { page } = await openPage(t, { meliConnected: true, amazonConnected: true, meliProposals: [proposal('ML-1')],
      amazonProposalsSequence: [{ status: 500, body: { ok: false, error: 'AMAZON_INTERNAL_ERROR' } }] });
    await page.waitForFunction(() => document.getElementById('trx-meli').textContent.includes('Mercado Livre'));
    assert.match(await page.locator('#trx-meli').innerText(), /Compras do Mercado Livre\s+1\b/);
  });
});
