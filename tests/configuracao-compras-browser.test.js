'use strict';
require('./_setup');

// Conexões reúne Mercado Livre e Amazon num cartão só, com formulário recolhido por serviço.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { comPagina, abrirAba, comSegredos } = require('./_configuracao-harness.js');

const BASE = 'http://actual.test/configuracao';
const CONECTADOS = {
  meli: { settings: { configured: true, clientId: '123', secretConfigured: true }, status: { connected: true } },
  amazon: { status: { connected: true, state: 'active' } },
};
const card = page => page.locator('[data-q="compras"]');
const botao = (page, id) => page.locator(`[data-compra="${id}"]`);
const estado = (page, id) => page.locator(`[data-compra-estado="${id}"]`);
const abaAtiva = page => page.locator('#cfg-tabs [aria-pressed="true"]').getAttribute('data-aba');
const habilitado = (page, id) => page.waitForFunction(sel => {
  const el = /** @type {HTMLInputElement|null} */ (document.querySelector(sel));
  return Boolean(el && !el.disabled);
}, id);
async function abrirPainel(page, id) {
  await abrirAba(page, 'Conexões');
  await botao(page, id).click();
  await habilitado(page, id === 'amazon' ? '#amz-cookie' : '#meli-id');
}
const sairBloqueado = page => page.evaluate(() => {
  const ev = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
});

test('não há aba Integrações; Conexões tem o cartão com as duas linhas recolhidas', () => comPagina(async page => {
  assert.equal(await page.locator('[data-aba="integracoes"]').count(), 0);
  assert.doesNotMatch(await page.textContent('#cfg-tabs'), /Integrações/);
  await abrirAba(page, 'Conexões');
  assert.equal(await card(page).locator('h2').textContent(), 'De onde vêm os detalhes das compras?');
  assert.match(await card(page).textContent(), /Mercado Livre/);
  assert.match(await card(page).textContent(), /Amazon \(experimental\)/);
  for (const id of ['meli', 'amazon']) {
    assert.equal(await botao(page, id).getAttribute('aria-expanded'), 'false');
    assert.equal(await botao(page, id).textContent(), 'Configurar');
  }
  assert.equal((await estado(page, 'meli').textContent()).trim(), 'Não configurado');
  assert.equal((await estado(page, 'amazon').textContent()).trim(), 'Sem sessão');
  assert.equal(await page.locator('#meli-id').isVisible(), false);
  assert.equal(await page.locator('#amz-cookie').isVisible(), false);
}));

test('o estado de cada linha é o do servidor: conectado oferece Editar', () => comPagina(async page => {
  await abrirAba(page, 'Conexões');
  await page.waitForFunction(() => /Conectado/.test(document.querySelector('[data-compra-estado="meli"]').textContent));
  assert.equal((await estado(page, 'amazon').textContent()).trim(), 'Conectado');
  for (const id of ['meli', 'amazon']) {
    assert.equal(await botao(page, id).textContent(), 'Editar');
    assert.equal(await estado(page, id).locator('.sdot--ok').count(), 1);
  }
}, { compras: CONECTADOS }));

test('sessão expirada, coleta com erro e aplicativo sem conexão pedem atenção', () => comPagina(async page => {
  await abrirAba(page, 'Conexões');
  await page.waitForFunction(() => /expirada/.test(document.querySelector('[data-compra-estado="amazon"]').textContent));
  assert.equal((await estado(page, 'meli').textContent()).trim(), 'Aplicativo salvo, sem conexão');
  for (const id of ['meli', 'amazon']) assert.equal(await estado(page, id).locator('.sdot--warn').count(), 1);
}, { compras: { meli: { settings: { configured: true } }, amazon: { status: { state: 'invalid' } } } }));

test('consulta que falha não vira "não configurado"', () => comPagina(async page => {
  await abrirAba(page, 'Conexões');
  for (const id of ['meli', 'amazon']) {
    await page.waitForFunction(sel => /Não foi possível consultar/.test(document.querySelector(sel).textContent),
      `[data-compra-estado="${id}"]`);
    assert.equal(await botao(page, id).textContent(), 'Editar');
  }
}, { compras: { meli: { error: 'MELI_STORAGE_ERROR' }, amazon: { error: 'AMAZON_STORAGE_ERROR' } } }));

test('botões anunciam expandido; recolher devolve o foco; um painel não fecha nem limpa o outro', () => comPagina(async page => {
  await abrirPainel(page, 'meli');
  assert.equal(await botao(page, 'meli').getAttribute('aria-expanded'), 'true');
  assert.equal(await botao(page, 'meli').textContent(), 'Fechar');
  const painel = await botao(page, 'meli').getAttribute('aria-controls');
  assert.equal(await page.locator(`#${painel} #meli-id`).count(), 1);
  await page.fill('#meli-secret', 'segredo-digitado');
  await abrirPainel(page, 'amazon');
  await page.fill('#amz-cookie', 'session-id=COOKIE-DIGITADO');
  assert.equal(await page.locator('#meli-id').isVisible(), true);
  assert.equal(await page.inputValue('#meli-secret'), 'segredo-digitado');
  await botao(page, 'meli').click();
  assert.equal(await botao(page, 'meli').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-compra')), 'meli');
  assert.equal(await page.locator('#meli-id').isVisible(), false);
  assert.equal(await page.inputValue('#amz-cookie'), 'session-id=COOKIE-DIGITADO');
  await botao(page, 'meli').click();
  assert.equal(await page.inputValue('#meli-secret'), 'segredo-digitado');
  const html = await page.content();
  assert.ok(!html.includes('segredo-digitado') && !html.includes('COOKIE-DIGITADO'));
  assert.ok(!(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href])))
    .includes('DIGITADO'));
}, { url: BASE }));

test('rascunho sobrevive a editar outro cartão e a trocar de aba, e segura a saída', () => comPagina(async page => {
  await abrirAba(page, 'Conexões');
  assert.equal(await sairBloqueado(page), false);
  await abrirPainel(page, 'meli');
  await page.fill('#meli-secret', 'segredo-digitado');
  await abrirPainel(page, 'amazon');
  await page.fill('#amz-cookie', 'session-id=COOKIE-DIGITADO');
  await botao(page, 'amazon').click();
  assert.equal(await sairBloqueado(page), true);
  await page.click('[data-editar="actual"]');
  assert.equal(await page.inputValue('#meli-secret'), 'segredo-digitado');
  assert.equal(await page.inputValue('#amz-cookie'), 'session-id=COOKIE-DIGITADO');
  assert.equal(await botao(page, 'meli').getAttribute('aria-expanded'), 'true');
  assert.equal(await botao(page, 'amazon').getAttribute('aria-expanded'), 'false');
  await abrirAba(page, 'Plano');
  assert.equal(await sairBloqueado(page), true);
  await abrirAba(page, 'Conexões');
  assert.equal(await page.inputValue('#meli-secret'), 'segredo-digitado');
  assert.equal(await page.inputValue('#amz-cookie'), 'session-id=COOKIE-DIGITADO');
}));

for (const url of [`${BASE}#integracoes`, `${BASE}?aba=integracoes`, `${BASE}?tab=integracoes`]) {
  test(`link antigo ${url.slice(BASE.length)} abre Conexões ao carregar`, () => comPagina(async page => {
    assert.equal(await abaAtiva(page), 'conexoes');
    assert.equal(await botao(page, 'meli').getAttribute('aria-expanded'), 'false');
  }, { url }));
}

for (const destino of ['#integracoes', '?aba=integracoes#x', '?tab=integracoes#x']) {
  test(`trocar o hash para ${destino} abre Conexões`, () => comPagina(async page => {
    await page.evaluate(destino => {
      if (destino.startsWith('?')) history.replaceState(null, '', destino.split('#')[0]);
      location.hash = destino.split('#')[1];
    }, destino);
    await page.waitForFunction(() => document.querySelector('#cfg-tabs [aria-pressed="true"]')
      .getAttribute('data-aba') === 'conexoes');
  }, { url: BASE }));
}

const RETORNOS = [
  { caso: 'sucesso', query: '?meli=ok', mensagem: /Mercado Livre conectado/ },
  { caso: 'erro', query: '?meli_error=MELI_CONFIG_INVALID', mensagem: /Confira o código do aplicativo/ },
];
for (const { caso, query, mensagem } of RETORNOS) {
  test(`retorno do login com ${caso} abre o painel com a mensagem à vista`, () => comPagina(async page => {
    await page.waitForFunction(() => document.getElementById('meli-feedback')?.textContent.length > 0);
    assert.equal(await abaAtiva(page), 'conexoes');
    assert.equal(await botao(page, 'meli').getAttribute('aria-expanded'), 'true');
    assert.equal(await botao(page, 'amazon').getAttribute('aria-expanded'), 'false');
    assert.match(await page.textContent('#meli-feedback'), mensagem);
    await page.waitForFunction(() => {
      const box = document.getElementById('meli-feedback').getBoundingClientRect();
      return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
    });
    assert.doesNotMatch(await page.evaluate(() => location.search), /meli/);
  }, { url: `${BASE}${query}#conexoes`, compras: CONECTADOS }, { width: 390, height: 640 }));
}

test('retorno com sucesso não afirma conexão que o servidor não confirma', () => comPagina(async page => {
  await page.waitForFunction(() => /Aplicativo salvo/.test(document.querySelector('[data-compra-estado="meli"]').textContent));
  assert.equal((await page.textContent('#meli-feedback')).trim(), '');
}, { url: `${BASE}?meli=ok#conexoes`, compras: { meli: { settings: { configured: true } } } }));

test('no computador, Conexões tem duas colunas sem buraco e a ordem de teclado é a visual', () => comPagina(async page => {
  await abrirAba(page, 'Conexões');
  const colunas = () => page.$$eval('.cfg-coluna', cols => cols.map(col => [...col.children].map(el => el.getAttribute('data-q'))));
  assert.deepEqual(await colunas(), [['actual', 'compras', 'llm'], ['pluggy', 'coingecko']]);
  const vaos = await page.$$eval('.cfg-coluna', cols => cols.flatMap(col => {
    const caixas = [...col.children].map(el => el.getBoundingClientRect());
    return caixas.slice(1).map((c, i) => Math.round(c.top - caixas[i].bottom));
  }));
  assert.ok(vaos.every(v => v === 16), `vãos entre cartões: ${vaos}`);
  const sobra = await page.$$eval('.cfg-coluna > .cfg-conn[data-q="actual"]', ([el]) =>
    el.getBoundingClientRect().bottom - el.lastElementChild.getBoundingClientRect().bottom);
  assert.ok(sobra < 24, `vazio de ${sobra}px no pé do cartão`);
  await abrirPainel(page, 'meli');
  await page.fill('#meli-secret', 'segredo-digitado');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => !document.querySelector('.cfg-coluna'));
  assert.deepEqual(await page.$$eval('.cfg-cards > [data-q]', els => els.map(el => el.getAttribute('data-q'))),
    ['actual', 'pluggy', 'compras', 'llm', 'coingecko']);
  assert.equal(await page.inputValue('#meli-secret'), 'segredo-digitado');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => document.querySelectorAll('.cfg-coluna').length === 2);
  assert.equal(await page.inputValue('#meli-secret'), 'segredo-digitado');
}, { parametros: comSegredos(), compras: CONECTADOS }));
