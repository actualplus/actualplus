'use strict';
require('./_setup');

// Cartão da Pluggy em /configuracao: vencimento do secret ao lado das credenciais.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertNoOverflow } = require('./_web-harness.js');
const { comSegredos, comPagina, abrirConexao } = require('./_configuracao-harness.js');

function comPluggy() {
  const p = comSegredos();
  p.pluggy = { clientId: 'client-id-exemplo', clientSecret: 'segredo-exemplo', clientSecretCriadoEm: '2026-12-01' };
  return p;
}
function comPluggySemData(data) {
  const p = comSegredos();
  p.pluggy = { clientId: 'client-id-exemplo', clientSecret: 'segredo-exemplo' };
  if (data === 'nulo') p.pluggy.clientSecretCriadoEm = null;
  return p;
}
const SECRET = { state: 'expiring', daysLeft: 9, expiresOn: '2027-05-30', presumido: false };

for (const width of [390, 1440]) {
  test(`secret da Pluggy a vencer: "vence em" com tooltip, sem overflow a ${width}px`, async () => {
    await comPagina(async (page) => {
      await abrirConexao(page, 'pluggy');
      const linha = page.locator('.cfg-secret-expiry');
      assert.equal(await linha.count(), 1);
      assert.match(await linha.innerText(), /Secret da Pluggy\s+vence em 30\/05\/2027/);
      const alvo = linha.locator('.cfg-secret-when');
      assert.match(await alvo.getAttribute('data-tooltip'), /180 dias/);
      assert.equal(await alvo.getAttribute('tabindex'), '0');
      assert.equal(await page.locator('.cfg-secret-expiry--warn').count(), 1);
      await assertNoOverflow(page);
    }, { parametros: comPluggy(), pluggySecret: SECRET }, { width, height: 900 });
  });
}

test('Pluggy com secret sem data não acusa alteração ao abrir; digitar data acusa uma', async () => {
  for (const data of ['ausente', 'nulo']) {
    await comPagina(async (page) => {
      await abrirConexao(page, 'pluggy');
      assert.equal(await page.locator('#cfg-actions').isVisible(), false,
        `cartão abriu com alteração pendente (${data})`);
      await page.locator('[data-path="pluggy.clientSecretCriadoEm"]').fill('2026-12-15');
      assert.equal(await page.locator('#cfg-actions').isVisible(), true);
      assert.match(await page.locator('#cfg-actions-info').innerText(), /1 alteração não salva/);
    }, { parametros: comPluggySemData(data) });
  }
});

test('trocar o secret no cartão acusa alteração pendente', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'pluggy');
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);
    await page.locator('[data-path="pluggy.clientSecret"]').fill('segredo-novo');
    assert.equal(await page.locator('#cfg-actions').isVisible(), true);
    assert.match(await page.locator('#cfg-actions-info').innerText(), /1 alteração não salva/);
  }, { parametros: comPluggySemData('ausente') });
});

test('vencimento presumido é dito na tela; sem credenciais não há linha', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'pluggy');
    assert.match(await page.locator('.cfg-secret-when').innerText(), /vence em 24\/11\/2027 \(presumido\)/);
    assert.match(await page.locator('.cfg-secret-when').getAttribute('data-tooltip'), /presumido/i);
  }, { parametros: comPluggy(), pluggySecret: { state: 'ok', daysLeft: 300, expiresOn: '2027-11-24', presumido: true } });
  await comPagina(async (page) => {
    await abrirConexao(page, 'pluggy');
    assert.equal(await page.locator('.cfg-secret-expiry').count(), 0);
  }, { pluggySecret: null });
});
