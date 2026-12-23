'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { comPagina, abrirAba, comSegredos, instalarPluggyStub } = require('./_configuracao-harness');

const ITEM = '11111111-2222-4333-8444-555555555555';

function comPluggy(extra = {}) {
  const p = comSegredos();
  p.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [], ...extra };
  return p;
}

const calls = page => page.evaluate(() => /** @type {any} */ (window).__pluggyCalls || []);

test('Conectar banco: sem conexões o botão aparece em destaque e a nota diz onde ficam os lançamentos e os dados complementares', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    const botao = page.locator('[data-pluggy-connect]');
    assert.equal(await botao.innerText(), 'Conectar banco');
    assert.match(await botao.getAttribute('class'), /btn--primary/);
    const nota = await page.locator('[data-pluggy-connect-note]').innerText();
    assert.match(nota, /lançamentos é configurada no Actual/);
    assert.match(nota, /dados complementares de todas as contas/);
    assert.doesNotMatch(nota, /Contas → Pluggy|cole|ID da conexão/i, 'sem passo a passo do Actual');
    assert.equal(await page.locator('[data-pluggy-missing-step]').count(), 0);
  }, { parametros: comPluggy() });
});

test('Conectar banco: com conexões o botão deixa de ser o destaque da página', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    assert.doesNotMatch(await page.locator('[data-pluggy-connect]').getAttribute('class'), /btn--primary/);
  }, { parametros: comPluggy(), consentHealth: [{ itemId: ITEM, institutionName: 'Banco', state: 'connected', products: [], expiresAt: null, revokedAt: null, sourceUpdatedAt: '2026-12-15T10:00:00.000Z' }] });
});

test('Conectar banco: sem Client ID e Secret o botão fica desligado e explica por quê', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    assert.equal(await page.locator('[data-pluggy-connect]').isDisabled(), true);
    assert.match(await page.locator('[data-pluggy-connect-note]').innerText(), /Client ID/);
  }, { parametros: comPluggy({ clientId: '', clientSecret: '' }) });
});

test('Conectar banco: abre o widget, registra o item, põe na lista e abre a janela de vínculo, sem bloco do Actual', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await instalarPluggyStub(page, { scenario: 'success', itemId: ITEM });
    await page.locator('[data-pluggy-connect]').click();
    await page.locator('[data-pluggy-link-window]').waitFor();

    const opcoes = await page.evaluate(() => {
      const o = /** @type {any} */ (window).__widgets[0];
      return { connectToken: o.connectToken, connectorIds: o.connectorIds, includeSandbox: o.includeSandbox, updateItem: o.updateItem };
    });
    assert.deepEqual(opcoes, { connectToken: 'tok-de-teste', connectorIds: [200], includeSandbox: false, updateItem: undefined });
    assert.deepEqual((await calls(page)).map(c => [c.url, c.body]), [
      ['/api/pluggy/connect-token', {}], ['/api/pluggy/itens', { itemId: ITEM }],
      ['/api/pluggy/vinculos/janela', { itemId: ITEM }],
    ]);
    assert.equal(await page.locator('.cfg-consent-row').count(), 1, 'a nova conexão entra na lista');
    const texto = await page.locator('#cfg-pluggy-panel').innerText();
    assert.doesNotMatch(texto, /Falta um passo|Contas → Pluggy|Copiar ID/);
    assert.equal(await page.locator('[data-pluggy-missing-step], [data-copy-item]').count(), 0);
  }, { parametros: comPluggy() });
});

test('Conectar banco: conectar o mesmo item de novo não duplica a linha', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    for (let i = 0; i < 2; i++) {
      await instalarPluggyStub(page, { scenario: 'success', itemId: ITEM });
      await page.locator('[data-pluggy-connect]').click();
      await page.locator('[data-pluggy-link-window]').waitFor();
      await page.locator('[data-pluggy-link-close]').click();
    }
    assert.equal(await page.locator('.cfg-consent-row').count(), 1);
  }, { parametros: comPluggy() });
});

test('Conectar banco: erro do widget, cancelamento e limite de 5 têm mensagem própria', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    const mensagem = async () => (await page.locator('[data-pluggy-message]').innerText());
    await instalarPluggyStub(page, { scenario: 'close' });
    await page.locator('[data-pluggy-connect]').click();
    await page.locator('[data-pluggy-message]:not(:empty)').waitFor();
    assert.match(await mensagem(), /cancel|fechad/i);

    await instalarPluggyStub(page, { scenario: 'error', error: { message: 'Connection limit reached: 5' } });
    await page.locator('[data-pluggy-connect]').click();
    await page.waitForFunction(() => /5 conexões/.test(document.querySelector('[data-pluggy-message]')?.textContent || ''));

    await instalarPluggyStub(page, { scenario: 'error', error: { message: 'x' } });
    await page.locator('[data-pluggy-connect]').click();
    await page.waitForFunction(() => /Não foi possível conectar/.test(document.querySelector('[data-pluggy-message]')?.textContent || ''));
    assert.equal(await page.locator('[data-pluggy-connect]').isDisabled(), false, 'dá para tentar de novo');
  }, { parametros: comPluggy() });
});

test('Conectar banco: falha ao emitir o token ou ao registrar o item mostra o erro e não abre lista falsa', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await instalarPluggyStub(page, { scenario: 'success', itemId: ITEM });
    await page.evaluate(() => { /** @type {any} */ (window).__pluggy = { token: { error: { status: 502, body: { ok: false, error: 'A Pluggy não respondeu.' } } } }; });
    await page.locator('[data-pluggy-connect]').click();
    await page.waitForFunction(() => /A Pluggy não respondeu/.test(document.querySelector('[data-pluggy-message]')?.textContent || ''));
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__widgets.length), 0);

    await page.evaluate(() => { /** @type {any} */ (window).__pluggy = { itens: { error: { status: 400, body: { ok: false, error: 'A Pluggy não encontrou esta conexão.' } } } }; });
    await page.locator('[data-pluggy-connect]').click();
    await page.waitForFunction(() => /não encontrou esta conexão/.test(document.querySelector('[data-pluggy-message]')?.textContent || ''));
    assert.equal(await page.locator('[data-pluggy-link-window]').count(), 0);
    assert.equal(await page.locator('.cfg-consent-row').count(), 0);
  }, { parametros: comPluggy() });
});

test('Renovar: autorização vencendo abre o widget em modo de atualização e mantém o link alternativo', async () => {
  const consentHealth = [{ itemId: ITEM, institutionName: 'Banco', state: 'authorization-expiring', products: [], expiresAt: null,
    revokedAt: null, sourceUpdatedAt: '2026-12-15T10:00:00.000Z', authorizationExpiresAt: '2026-12-30T00:00:00.000Z' }];
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    const linha = page.locator('.cfg-consent-row');
    assert.equal(await linha.locator('a[href="https://dashboard.pluggy.ai"]').count(), 1);
    await instalarPluggyStub(page, { scenario: 'success', itemId: ITEM });
    await linha.locator('[data-pluggy-update]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__pluggyCalls?.length === 2);
    const c = await calls(page);
    assert.deepEqual(c[0].body, { itemId: ITEM });
    const o = await page.evaluate(() => /** @type {any} */ (window).__widgets[0]);
    assert.equal(o.updateItem, ITEM);
    assert.equal(o.connectorIds, undefined, 'em atualização o item já define o conector');
  }, { parametros: comPluggy({ itemIds: [ITEM] }), consentHealth });
});

test('Renovar: aguardando você também abre o widget; login com erro segue só para o Passport', async () => {
  const base = { institutionName: 'Banco', products: [], expiresAt: null, revokedAt: null, sourceUpdatedAt: '2026-12-15T10:00:00.000Z' };
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    const w = page.locator('.cfg-consent-row', { hasText: 'Aguardando' });
    assert.equal(await w.locator('[data-pluggy-update]').count(), 1);
    assert.equal(await w.locator('a[href="https://passport.pluggy.ai"]').count(), 1);
    const l = page.locator('.cfg-consent-row', { hasText: 'Erro de login' });
    assert.equal(await l.locator('[data-pluggy-update]').count(), 0);
    assert.equal(await l.locator('a[href="https://passport.pluggy.ai"]').count(), 1);
  }, { parametros: comPluggy(), consentHealth: [{ ...base, itemId: 'w', state: 'waiting-user-input' }, { ...base, itemId: 'l', state: 'login-error' }] });
});
