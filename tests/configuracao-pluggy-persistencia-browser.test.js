'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  comPagina, abrirAba, abrirConexao, abrirMaisOpcoes, comSegredos, instalarPluggyStub,
} = require('./_configuracao-harness');
const { applyEdit, removePluggyItem } = require('../config/config-editor.js');
const { resolvePluggyItems } = require('../pluggy/items.js');

const ITEM = '11111111-2222-4333-8444-555555555555';
const OUTRO = '66666666-7777-4888-8999-000000000000';

function opts(pluggy, extra = {}) {
  const parametros = comSegredos();
  parametros.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [OUTRO], ...pluggy };
  return { parametros, ...extra };
}

const conexao = (itemId, ...contas) => ({
  itemId, institutionName: 'Banco', institutions: [], state: null,
  accounts: contas.map(id => ({ id, name: 'Conta', type: 'BANK', institution: 'Banco' })),
});

async function conectar(page, itemId = ITEM) {
  await instalarPluggyStub(page, { scenario: 'success', itemId });
  await page.locator('[data-pluggy-connect]').click();
  await page.locator('[data-pluggy-link-window]').waitFor();
}

async function editarClientId(page) {
  await abrirConexao(page, 'pluggy');
  await page.locator('[data-path="pluggy.clientId"]').fill('cid-editado');
}

async function salvar(page) {
  await page.locator('#cfg-save').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
  return page.evaluate(() => /** @type {any} */ (window).__puts[0]);
}

test('item conectado continua na lista ao salvar outro campo', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await conectar(page);
    await page.locator('[data-pluggy-link-close]').click();
    await editarClientId(page);
    const doc = await salvar(page);
    assert.deepEqual(doc.pluggy.itemIds, [OUTRO, ITEM]);
    assert.equal(doc.pluggy.clientId, 'cid-editado');
  }, opts());
});

test('conectar preserva edição não salva, inclusive na própria lista de itens', async () => {
  const manual = '99999999-7777-4888-8999-000000000000';
  await comPagina(async page => {
    await editarClientId(page);
    await abrirMaisOpcoes(page, 'pluggy.itemIds');
    await page.locator('[data-path="pluggy.itemIds"]').fill(`${OUTRO}\n${manual}`);
    await conectar(page);
    await page.locator('[data-pluggy-link-close]').click();
    const doc = await salvar(page);
    assert.deepEqual(doc.pluggy.itemIds, [OUTRO, manual, ITEM]);
    assert.equal(doc.pluggy.clientId, 'cid-editado');
  }, opts());
});

test('vínculos confirmados na janela continuam ao salvar outro campo', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await conectar(page);
    await page.locator('[data-pluggy-link-save]').click();
    await page.locator('[data-pluggy-link-window]').waitFor({ state: 'detached' });
    await editarClientId(page);
    const doc = await salvar(page);
    assert.deepEqual(doc.pluggy.vinculos, { a1: 'id-cef' });
    assert.deepEqual(doc.pluggy.itemIds, [OUTRO, ITEM]);
  }, opts());
});

test('item removido da lista e seus vínculos não voltam ao salvar', async () => {
  await comPagina(async page => {
    await editarClientId(page);
    await page.locator(`[data-pluggy-remove="${ITEM}"]`).click();
    await page.waitForFunction(id => !document.querySelector(`[data-pluggy-remove="${id}"]`), ITEM);
    const doc = await salvar(page);
    assert.deepEqual(doc.pluggy.itemIds, [OUTRO]);
    assert.deepEqual(doc.pluggy.vinculos, { p2: 'id-eco' });
    assert.equal(doc.pluggy.clientId, 'cid-editado');
  }, opts({ itemIds: [ITEM, OUTRO], vinculos: { p1: 'id-cef', p2: 'id-eco' } },
    { pluggyConexoes: [conexao(ITEM, 'p1'), conexao(OUTRO, 'p2')] }));
});

function optsInvestimento() {
  // Com data do secret: sem ela, abrir o cartão já acusa alteração pendente.
  const base = opts({ itemIds: [ITEM, OUTRO], clientSecretCriadoEm: '2026-01-01' },
    { pluggyConexoes: [conexao(ITEM, 'p1'), conexao(OUTRO, 'p2')] });
  base.parametros.contas.find(c => c.id === 'id-inv').investimentoItemIds = [ITEM, OUTRO];
  return base;
}

async function remover(page) {
  await abrirConexao(page, 'pluggy');
  await page.locator(`[data-pluggy-remove="${ITEM}"]`).click();
  await page.waitForFunction(id => !document.querySelector(`[data-pluggy-remove="${id}"]`), ITEM);
}

test('item removido não volta pelas contas ao salvar outro campo', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas');
    const cef = page.locator('[data-conta-origin-id="id-cef"]');
    if (await cef.getAttribute('open') === null) await cef.locator('summary').click();
    await cef.locator('[data-conta-field="chequeEspecial"]').fill('1234,00');
    await abrirAba(page, 'Conexões');
    // O daemon grava a remoção no arquivo antes de responder; o dublê só devolve o payload.
    assert.equal(removePluggyItem(ITEM, ['p1']).ok, true);
    await remover(page);
    await editarClientId(page);
    const doc = await salvar(page);

    const conta = id => doc.contas.find(c => c.id === id);
    assert.deepEqual(conta('id-inv').investimentoItemIds, [OUTRO]);
    assert.equal(conta('id-cef').chequeEspecial, 123400);
    assert.equal(doc.pluggy.clientId, 'cid-editado');

    assert.deepEqual(applyEdit(doc).errors, []);
    assert.deepEqual(resolvePluggyItems({ state: {} }).map(item => item.id), [OUTRO]);
  }, optsInvestimento());
});

test('só remover item ligado a investimento não acusa alteração pendente', async () => {
  await comPagina(async page => {
    await remover(page);
    assert.equal(await page.locator('#cfg-save').isVisible(), false);
  }, optsInvestimento());
});

test('só conectar não acusa alteração pendente', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await conectar(page);
    await page.locator('[data-pluggy-link-close]').click();
    assert.equal(await page.locator('#cfg-save').isVisible(), false);
  }, opts());
});
