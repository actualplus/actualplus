'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { comPagina: withPage } = require('./_configuracao-harness');

async function fixture(page, connected = false, extra = {}, falhas = {}) {
  await page.evaluate(({ connected, extra, falhas }) => {
    const w = /** @type {any} */ (window);
    const original = w.fetch;
    w.__meliCalls = [];
    w.__meliFalhas = falhas; // 'MÉTODO /rota' -> código devolvido com erro
    let saved = { configured: connected, editable: true, clientId: connected ? '123' : '',
      redirectUri: connected ? 'https://dash.example/api/integrations/mercado-livre/callback' : '', secretConfigured: connected, ...extra };
    w.fetch = async (url, init) => {
      const endpoint = String(url).split('/api/integrations/mercado-livre')[1];
      if (!endpoint) return original(url, init);
      w.__meliCalls.push({ endpoint, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null });
      const falha = w.__meliFalhas[`${init?.method || 'GET'} ${endpoint}`];
      if (falha) return { ok: false, status: 500, json: async () => ({ ok: false, error: falha }) };
      let body;
      if (endpoint === '/settings') {
        if (init?.method === 'PUT') {
          const value = JSON.parse(init.body);
          saved = { configured: true, editable: true, clientId: value.clientId, redirectUri: value.redirectUri, secretConfigured: true, ...extra };
          if (extra.omitSuggestedOnPut) delete saved.suggestedRedirectUri;
        }
        body = saved;
      } else if (endpoint === '/status') body = { connected };
      else if (endpoint === '/probe') body = { total: 1, orders: [{ id: '987', date: '2026-10-30T08:28:20-04:00',
        currency: 'BRL', totalCents: 69900, items: [{ title: 'Bicicleta infantil' }] }] };
      else if (endpoint === '/order') body = { order: { currency: 'BRL' }, payments: [{ status: 'approved',
        currency: 'BRL', method: 'visa', totalPaidCents: 65900, installmentCents: 32950, installments: 2, couponCents: 4000, refundedCents: 0 }],
        discounts: { available: true, entries: [{ type: 'cashback', items: [{ amountCents: 330 }] }] } };
      else if (endpoint === '/reset') {
        connected = false;
        saved = { configured: false, editable: true, clientId: '', redirectUri: '', secretConfigured: false, ...extra };
        body = saved;
      } else if (endpoint === '/disconnect') { connected = false; body = { connected: false }; }
      else body = {};
      return { ok: true, json: async () => ({ ok: true, ...body }) };
    };
  }, { connected, extra, falhas });
  await page.click('[data-aba="conexoes"]');
  const botao = page.locator('[data-compra="meli"]');
  if (await botao.getAttribute('aria-expanded') !== 'true') await botao.click();
  await page.waitForFunction(() => !/** @type {HTMLInputElement} */ (document.getElementById('meli-id')).disabled);
}

test('configuração salva aplicação, limpa Secret e preserva rascunho entre abas', () => withPage(async page => {
  await fixture(page);
  await page.fill('#meli-id', '123');
  await page.fill('#meli-secret', 'private-test-secret');
  await page.fill('#meli-callback', 'https://dash.example/api/integrations/mercado-livre/callback');
  await page.click('[data-aba="plano"]');
  await page.click('[data-aba="conexoes"]');
  await page.waitForFunction(() => !/** @type {HTMLInputElement} */ (document.getElementById('meli-id')).disabled);
  assert.equal(await page.inputValue('#meli-secret'), 'private-test-secret');
  await page.click('#meli-save');
  await page.waitForFunction(() => document.getElementById('meli-feedback').textContent.includes('Aplicativo salvo'));
  assert.equal(await page.inputValue('#meli-secret'), '');
  assert.equal(await page.getAttribute('#meli-secret', 'value'), '');
  assert.equal(await page.isEnabled('[data-meli="connect"]'), true);
  const puts = await page.evaluate(() => /** @type {any} */ (window).__meliCalls.filter(call => call.method === 'PUT'));
  assert.equal(puts.length, 1);
  assert.equal(puts[0].body.clientId, '123');
}));

test('consulta exibe pagamento real e duas parcelas da bicicleta, sem alterar orçamento', () => withPage(async page => {
  await fixture(page, true);
  await page.click('[data-meli="probe"]');
  await page.getByText('Bicicleta infantil', { exact: true }).waitFor();
  await page.click('[data-meli="detail"]');
  await page.waitForFunction(() => document.querySelector('[data-detail="987"]').textContent.includes('329,50'));
  const text = await page.textContent('[data-detail="987"]');
  assert.match(text, /659,00/);
  assert.match(text, /2 ×.*329,50/);
  assert.match(text, /Cashback/);
  const writes = await page.evaluate(() => /** @type {any} */ (window).__puts);
  assert.equal(writes.length, 0);
}));

test('após salvar, o estado conectado vem do servidor e não é forçado para desconectado', () => withPage(async page => {
  await fixture(page, true);
  await page.fill('#meli-secret', 'same-app-secret');
  await page.click('#meli-save');
  await page.waitForFunction(() => document.getElementById('meli-feedback').textContent.includes('Aplicativo salvo'));
  assert.equal(await page.isEnabled('[data-meli="probe"]'), true);
  assert.equal(await page.isEnabled('[data-meli="disconnect"]'), true);
}));

const SUGGESTED = 'https://dash.example/api/integrations/mercado-livre/callback';
const OTHER = 'https://outra.example/api/integrations/mercado-livre/callback';
const isReadonly = page => page.$eval('#meli-callback', el => /** @type {HTMLInputElement} */ (el).readOnly);
const dirtyState = page => page.evaluate(() => /** @type {any} */ (window).MercadoLivreConfig.dirty());

test('URL de retorno vem bloqueada com a sugerida; Alterar libera sem marcar alteração', () => withPage(async page => {
  await fixture(page, false, { suggestedRedirectUri: SUGGESTED });
  assert.equal(await page.inputValue('#meli-callback'), SUGGESTED);
  assert.equal(await isReadonly(page), true);
  assert.equal(await page.isDisabled('#meli-callback'), false);
  await page.click('[data-meli="unlock"]');
  assert.equal(await isReadonly(page), false);
  assert.equal(await dirtyState(page), false);
  assert.equal(await page.isDisabled('[data-meli="save"]'), true);
  await page.fill('#meli-callback', OTHER);
  assert.equal(await dirtyState(page), true);
  await page.click('[data-meli="use-suggested"]');
  assert.equal(await page.inputValue('#meli-callback'), SUGGESTED);
  assert.equal(await isReadonly(page), true);
  assert.equal(await dirtyState(page), false);
}));

test('depois de salvar, a sugestão pública (diferente da origem) continua valendo', () => withPage(async page => {
  await fixture(page, false, { suggestedRedirectUri: SUGGESTED, omitSuggestedOnPut: true });
  await page.fill('#meli-id', '123');
  await page.fill('#meli-secret', 'private-test-secret');
  await page.click('#meli-save');
  await page.waitForFunction(() => document.getElementById('meli-feedback').textContent.includes('Aplicativo salvo'));
  assert.equal(await page.inputValue('#meli-callback'), SUGGESTED);
  assert.equal(await isReadonly(page), true);
  await page.click('[data-meli="unlock"]');
  await page.fill('#meli-callback', OTHER);
  await page.click('[data-meli="use-suggested"]');
  assert.equal(await page.inputValue('#meli-callback'), SUGGESTED);
  assert.equal(await isReadonly(page), true);
}));

test('depois de Recomeçar, o campo volta bloqueado com a sugestão pública e sem aviso de HTTPS', () => withPage(async page => {
  await fixture(page, true, { suggestedRedirectUri: SUGGESTED });
  await page.evaluate(() => { window.confirm = () => true; });
  await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.querySelector('[data-meli="disconnect"]')).disabled);
  await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('[data-meli="reset"]')).click());
  await page.waitForFunction(() => !/** @type {HTMLInputElement} */ (document.getElementById('meli-id')).disabled
    && /** @type {HTMLInputElement} */ (document.getElementById('meli-id')).value === '');
  assert.equal(await page.inputValue('#meli-callback'), SUGGESTED);
  assert.equal(await isReadonly(page), true);
  assert.doesNotMatch(await page.textContent('.cfg-meli'), /exige HTTPS/);
}));

test('URL salva diferente da sugerida abre liberada com nota', () => withPage(async page => {
  await fixture(page, true, { suggestedRedirectUri: OTHER.replace('outra', 'dash') , redirectUri: OTHER });
  assert.equal(await page.inputValue('#meli-callback'), OTHER);
  assert.equal(await isReadonly(page), false);
  assert.match(await page.textContent('.cfg-meli'), /difere da URL base/);
  assert.equal(await dirtyState(page), false);
}));

test('base sem HTTPS avisa e libera o campo', () => withPage(async page => {
  await fixture(page, false, { suggestedRedirectUri: 'http://10.0.0.2/api/integrations/mercado-livre/callback' });
  assert.equal(await isReadonly(page), false);
  assert.match(await page.textContent('.cfg-meli'), /exige HTTPS/);
}));

test('Copiar envia a URL de retorno para a área de transferência', () => withPage(async page => {
  await fixture(page, false, { suggestedRedirectUri: SUGGESTED });
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { w.__copied = text; } } });
  });
  await page.click('[data-meli="copy"]');
  await page.waitForFunction(() => document.getElementById('meli-feedback').textContent.includes('copiada'));
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__copied), SUGGESTED);
}));

test('botões secundários têm borda, Desconectar é destrutivo e a recuperação usa o mesmo nome do botão', () => withPage(async page => {
  await fixture(page, true);
  for (const action of ['connect', 'probe', 'discard', 'copy']) {
    assert.match(await page.getAttribute(`[data-meli="${action}"]`, 'class'), /btn--ghost/);
    assert.notEqual(await page.$eval(`[data-meli="${action}"]`, el => getComputedStyle(el).borderTopWidth), '0px');
  }
  assert.match(await page.getAttribute('[data-meli="disconnect"]', 'class'), /btn--danger/);
  assert.equal(await page.textContent('[data-meli="probe"]'), 'Consultar compras');
  assert.equal(await page.textContent('.cfg-meli details:last-of-type summary'), 'Reconfigurar conexão');
  assert.equal(await page.textContent('[data-meli="reset"]'), 'Reconfigurar conexão');
}));

test('desconectar e a nota de consulta seguem a mesma frase nas duas integrações', () => {
  const pt = require('../lib/i18n').createLocaleContext('pt-BR');
  assert.equal(pt.t('config:meli.disconnectConfirm'), 'Desconectar o Mercado Livre? Seus lançamentos não serão alterados.');
  assert.equal(pt.t('config:amazon.disconnectConfirm'), 'Desconectar a Amazon? Seus lançamentos não serão alterados.');
  const [meli, amazon] = ['meli', 'amazon'].map(key => pt.t(`config:${key}.readOnly`));
  assert.equal(meli.split('. ')[0], amazon.split('. ')[0]);
  assert.equal(pt.t('config:amazon.query'), pt.t('config:meli.probe'));
  assert.equal(pt.t('config:amazon.value.total'), 'Total geral (valor cobrado no cartão)');
});

const FALHA = 'Não foi possível consultar';
const BROKEN = { 'GET /settings': 'MELI_STORAGE_ERROR', 'GET /status': 'MELI_STORAGE_ERROR' };
const linha = async page => (await page.textContent('[data-compra-estado="meli"]')).trim();
const fim = page => page.waitForFunction(() => !/** @type {HTMLInputElement} */ (document.getElementById('meli-id')).disabled);
const falhar = (page, falhas) => page.evaluate(value => { /** @type {any} */ (window).__meliFalhas = value; }, falhas);
const clicar = async (page, acao) => {
  await page.evaluate(name => /** @type {HTMLElement} */ (document.querySelector(`[data-meli="${name}"]`)).click(), acao);
  await fim(page);
};
const preencher = async page => {
  await page.fill('#meli-id', '123');
  await page.fill('#meli-secret', 'private-test-secret');
};

test('consulta falha e Recomeçar dá certo: a linha mostra o estado devolvido', () => withPage(async page => {
  await fixture(page, false, {}, BROKEN);
  assert.equal(await linha(page), FALHA);
  await falhar(page, {});
  await clicar(page, 'reset');
  assert.equal(await linha(page), 'Não configurado');
}));

test('consulta falha e salvar dá certo: a linha mostra o estado devolvido', () => withPage(async page => {
  await fixture(page, false, {}, BROKEN);
  await falhar(page, {});
  await preencher(page);
  await clicar(page, 'save');
  assert.equal(await linha(page), 'Aplicativo salvo, sem conexão');
}));

test('consulta falha e desconectar dá certo: a linha mostra o estado devolvido', () => withPage(async page => {
  await fixture(page, true);
  await falhar(page, BROKEN);
  await page.click('[data-aba="plano"]');
  await page.click('[data-aba="conexoes"]');
  await fim(page);
  assert.equal(await linha(page), FALHA);
  await falhar(page, {});
  await clicar(page, 'disconnect');
  assert.equal(await linha(page), 'Aplicativo salvo, sem conexão');
}));

test('consulta falha e a ação também falha: a linha segue sem confirmação', () => withPage(async page => {
  await fixture(page, false, {}, BROKEN);
  for (const falhas of [{ 'POST /reset': 'MELI_STORAGE_ERROR' }, { 'PUT /settings': 'MELI_STORAGE_ERROR' },
    { 'GET /status': 'MELI_STORAGE_ERROR' }]) {
    await falhar(page, falhas);
    await preencher(page);
    await clicar(page, falhas['POST /reset'] ? 'reset' : 'save');
    assert.equal(await linha(page), FALHA, Object.keys(falhas)[0]);
  }
}));

test('ação que falha mantém o estado conectado anterior', () => withPage(async page => {
  await fixture(page, true);
  await falhar(page, { 'POST /disconnect': 'MELI_STORAGE_ERROR', 'POST /reset': 'MELI_STORAGE_ERROR' });
  for (const acao of ['disconnect', 'reset']) {
    await clicar(page, acao);
    assert.equal(await linha(page), 'Conectado', acao);
  }
}));
