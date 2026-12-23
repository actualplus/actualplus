'use strict';
// @ts-check
// Os grupos da folha nascem recolhidos; a escolha do usuário sobrevive à troca de
// mês e à atualização dos dados, e a seta abre pelo teclado.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { historyPayload } = require('./fixtures/holerite-rubricas-cenario.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

const GRUPOS = ['receita::payroll::net', 'receita::payroll::net13',
  'fixos::payroll::Despesas descontadas no holerite'];

test('GRADE: grupos da folha nascem recolhidos e a escolha persiste', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  await page.route('**/api/relatorios/historico*',
    route => route.fulfill({ json: historyPayload('cheio') }));
  const url = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/relatorios`;
  const cabeca = chave => page.locator(`#rel-grade [data-grp="${chave}"] > .grade-row > [data-dobra]`);
  const abrir = async () => {
    await page.goto(url);
    await page.locator('#rel-grade .grade').waitFor();
  };
  await abrir();
  const receita = page.locator('#rel-grade [data-grp="receita"] > .grade-row > [data-dobra]');
  await receita.click();
  for (const chave of GRUPOS) {
    assert.equal(await cabeca(chave).getAttribute('aria-expanded'), 'false', chave);
    assert.equal(await page.locator(`#rel-grade [data-grp="${chave}"] .grade-sub-cat`).first()
      .isVisible(), false, chave);
  }
  await cabeca(GRUPOS[0]).focus();
  await page.keyboard.press('Enter');
  assert.equal(await cabeca(GRUPOS[0]).getByRole('button').getAttribute('aria-expanded'), 'true');

  await abrir();
  assert.equal(await cabeca(GRUPOS[0]).getAttribute('aria-expanded'), 'true');
  assert.equal(await cabeca(GRUPOS[1]).getAttribute('aria-expanded'), 'false');

  // Grupo dentro de grupo: fechado o de fora, nada de dentro aparece.
  const dentro = `${GRUPOS[2]}::contribuicao`;
  const rubrica = page.locator(`#rel-grade [data-grp="${dentro}"] .grade-sub-cat`).first();
  assert.equal(await cabeca(dentro).isVisible(), false);
  await cabeca(GRUPOS[2]).click();
  assert.equal(await cabeca(dentro).isVisible(), true);
  assert.equal(await rubrica.isVisible(), false);
  await cabeca(dentro).click();
  assert.equal(await rubrica.isVisible(), true);
  await cabeca(GRUPOS[2]).click();
  assert.equal(await cabeca(dentro).isVisible(), false);
  assert.equal(await rubrica.isVisible(), false);
});
