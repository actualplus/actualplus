'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { comPagina: withPage } = require('./_configuracao-harness');
const { fixture } = require('./_amazon-ui-fixtures');

const calls = page => page.evaluate(() => /** @type {any} */ (window).__amazonCalls);

test('sem sessão: campo secreto, consulta e desconexão desligadas; salvar limpa o campo', () => withPage(async page => {
  await fixture(page);
  assert.equal(await page.getAttribute('#amz-cookie', 'type'), 'password');
  assert.equal(await page.isEnabled('[data-amz="query"]'), false);
  assert.equal(await page.isEnabled('[data-amz="disconnect"]'), false);
  assert.equal(await page.isEnabled('[data-amz="save"]'), false);
  assert.match(await page.textContent('#amz-status'), /Nenhuma sessão/);
  await page.fill('#amz-cookie', 'session-id=SECRET-123; token=SECRET-456');
  await page.click('[data-aba="plano"]');
  await page.click('[data-aba="conexoes"]');
  await page.waitForFunction(() => !/** @type {HTMLInputElement} */ (document.getElementById('amz-cookie')).disabled);
  assert.equal(await page.inputValue('#amz-cookie'), 'session-id=SECRET-123; token=SECRET-456');
  await page.click('[data-amz="save"]');
  await page.waitForFunction(() => document.getElementById('amz-feedback').textContent.includes('Sessão salva'));
  assert.equal(await page.inputValue('#amz-cookie'), '');
  assert.equal(await page.getAttribute('#amz-cookie', 'value'), '');
  assert.ok(!(await page.content()).includes('SECRET-123'));
  assert.equal(await page.isEnabled('[data-amz="query"]'), true);
  const puts = (await calls(page)).filter(call => call.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].body.cookie, 'session-id=SECRET-123; token=SECRET-456');
  assert.equal(puts[0].body.userAgent, await page.evaluate(() => navigator.userAgent));
}));

test('colagem sem a sessão de login mostra AMAZON_SESSION_INCOMPLETE e não conecta', () => withPage(async page => {
  await fixture(page, { state: 'none', sessionError: 'AMAZON_SESSION_INCOMPLETE' });
  await page.fill('#amz-cookie', 'session-id=SEM-LOGIN');
  await page.click('[data-amz="save"]');
  await page.waitForFunction(() => /sessão de login/.test(document.getElementById('amz-feedback').textContent));
  const feedback = await page.textContent('#amz-feedback');
  assert.match(feedback, /não tem a sessão de login da Amazon/);
  assert.match(feedback, /Mantenha-me conectado/);
  assert.match(feedback, /www\.amazon\.com\.br/);
  assert.match(await page.textContent('#amz-status'), /sessão digitada/);
  assert.equal(await page.isEnabled('[data-amz="query"]'), false);
  assert.equal((await calls(page)).filter(call => call.endpoint === '/session' && call.method === 'PUT').length, 1);
  assert.ok(!(await page.content()).includes('SEM-LOGIN'));
}));

test('a dica pede o mesmo navegador do Actual+ e o "Mantenha-me conectado"', () => withPage(async page => {
  await fixture(page);
  const text = await page.textContent('.cfg-amz');
  assert.match(text, /mesmo navegador em que abre o Actual\+/i);
  assert.match(text, /Mantenha-me conectado/i);
}));

test('consulta mostra produtos, valores rotulados, parcelas explícitas e cobertura parcial', () => withPage(async page => {
  await fixture(page, { state: 'active' });
  await page.click('[data-amz="query"]');
  await page.getByText('Copo térmico 1,2 L').waitFor();
  const text = await page.textContent('#amz-results');
  assert.match(text, /153,27/);
  assert.match(text, /-R\$\s?28,74|−R\$\s?28,74/);
  assert.match(text, /3 ×.*53,30/);
  assert.match(text, /Cobertura parcial/);
  assert.match(text, /2 de 3 páginas/);
  assert.match(text, /Período.*não identificado/);
  assert.match(text, /Total geral \(valor cobrado no cartão\)/);
  assert.match(text, /Candidato/);
  assert.match(text, /Parcelas não informadas.*não prova pagamento à vista/s);
  assert.match(text, /Esta consulta não altera lançamentos/);
  assert.equal((await calls(page)).filter(call => call.endpoint !== '/status' && call.method !== 'POST').length, 0);
}));

test('lista vazia confirmada aparece como estado vazio', () => withPage(async page => {
  await fixture(page, { state: 'active', query: { ok: true, orders: [], coverage: { pagesRead: 1, pagesLimit: 3, detailsRead: 0, detailsLimit: 3, ordersFound: 0, stopReason: 'empty', complete: false, period: null } } });
  await page.click('[data-amz="query"]');
  await page.getByText('Nenhum pedido encontrado').waitFor();
}));

test('sessão inválida, verificação e rede têm mensagens distintas e certas', () => withPage(async page => {
  /** @type {[string, RegExp, RegExp][]} */
  const cases = [['AMAZON_SESSION_INVALID', /pediu login novamente/, /Sessão inválida/],
    ['AMAZON_VERIFICATION_REQUIRED', /verificação/, /Sessão conectada/],
    ['AMAZON_NETWORK_ERROR', /rede.*mantida/s, /Sessão conectada/]];
  for (const [error, message, statusText] of cases) {
    await fixture(page, { state: 'active', query: { ok: false, error } });
    await page.click('[data-amz="query"]');
    await page.waitForFunction(code => document.getElementById('amz-feedback').textContent.length > 0 && code, error);
    assert.match(await page.textContent('#amz-feedback'), message);
    assert.match(await page.textContent('#amz-status'), statusText);
    if (error !== 'AMAZON_NETWORK_ERROR') assert.doesNotMatch(await page.textContent('#amz-feedback'), /expirou/);
    assert.equal(await page.isEnabled('[data-amz="query"]'), error !== 'AMAZON_SESSION_INVALID', 'só sessão inválida pausa a coleta');
  }
}));

test('desconectar pede confirmação por confirmDialog (não pelo nativo) e volta ao estado sem sessão', () => withPage(async page => {
  await fixture(page, { state: 'active' });
  /** @type {string[]} */ const nativos = [];
  page.on('dialog', dialog => { nativos.push(dialog.type()); void dialog.dismiss(); });
  await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = false; });
  await page.click('[data-amz="disconnect"]');
  await page.waitForFunction(() => /** @type {any} */ (window).__confirmBodies.length === 1);
  assert.match(await page.evaluate(() => /** @type {any} */ (window).__confirmBodies[0].text), /Desconectar a Amazon/);
  assert.equal((await calls(page)).filter(call => call.endpoint === '/disconnect').length, 0, 'recusar não desconecta');
  await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = true; });
  await page.click('[data-amz="disconnect"]');
  await page.waitForFunction(() => /Nenhuma sessão/.test(document.getElementById('amz-status').textContent));
  assert.equal((await calls(page)).filter(call => call.endpoint === '/disconnect').length, 1);
  assert.deepEqual(nativos, [], 'nenhum window.confirm nativo');
}));

test('consulta mostra a data do pedido no cartão, ou avisa que não foi reconhecida', () => withPage(async page => {
  await fixture(page, { state: 'active' });
  await page.click('[data-amz="query"]');
  await page.getByText('Copo térmico 1,2 L').waitFor();
  const cards = await page.locator('#amz-results .cfg-meli-orders > li').allTextContents();
  assert.match(cards[0], /Pedido realizado em 05\/03\/2025/);
  assert.match(cards[0], /Origem: Pedido realizado \| 5 de março de 2025/);
  assert.match(cards[1], /Data do pedido não reconhecida/);
  assert.doesNotMatch(await page.textContent('#amz-results'), /não são extraídos.*data/i);
}, { now: '2026-03-05T12:00:00' }));

test('último erro da coleta automática fica visível, com a sessão mantida', () => withPage(async page => {
  await fixture(page, { state: 'active', lastSync: { code: 'AMAZON_VERIFICATION_REQUIRED', at: '2026-11-09T10:00:00.000Z' } });
  const note = await page.textContent('#amz-sync');
  assert.match(note, /coleta automática/i);
  assert.match(note, /verificação/i);
  assert.match(note, /sessão salva foi mantida/i);
  assert.equal(await page.isEnabled('[data-amz="query"]'), true);
}));

test('sem erro registrado, o aviso da coleta automática não aparece', () => withPage(async page => {
  await fixture(page, { state: 'active' });
  assert.equal((await page.textContent('#amz-sync')).trim(), '');
}));

test('mostra a data da renovação da sessão quando a Amazon a renovou', () => withPage(async page => {
  await fixture(page, { state: 'active', renewedAt: '2026-11-09T10:00:00.000Z' });
  assert.match(await page.textContent('#amz-sync'), /Sessão renovada em 09\/11/);
}));

test('sem renovação, o aviso de sessão renovada não aparece', () => withPage(async page => {
  await fixture(page, { state: 'active' });
  assert.doesNotMatch(await page.textContent('#amz-sync'), /renovada/);
}));

test('detalhe real: mostra a data confirmada, o total geral como valor cobrado e o total antes da promoção como informativo', () => withPage(async page => {
  const { parseOrderDetail } = require('../integrations/amazon-parse');
  const real = require('./_amazon-detail-fixture');
  const detail = parseOrderDetail(real.realDetailPage(), real.DETAIL_ID);
  const coverage = { pagesRead: 1, pagesLimit: 3, detailsRead: 1, detailsLimit: 3, ordersFound: 1, stopReason: 'no_next_page', complete: true, period: null };
  await fixture(page, { state: 'active', query: { ok: true, orders: [{ id: real.DETAIL_ID, date: null, detail, detailError: null }], coverage } });
  await page.click('[data-amz="query"]');
  await page.getByText(real.DETAIL_TITLE).waitFor();
  const text = await page.textContent('#amz-results');
  assert.match(text, /Total geral \(valor cobrado no cartão\)\s*Confirmado[^R]*R\$\s?90,00/);
  assert.match(text, /Total antes da promoção \(informativo\)\s*Confirmado[^R]*R\$\s?100,00/);
  assert.doesNotMatch(text, /Data do pedido não reconhecida|Não foi possível isolar/);
  assert.match(text, /Pedido realizado em 04\/11\s*Confirmado/);
  for (const width of process.env.AMAZON_CAPTURE_DIR ? [390, 1440] : []) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('.cfg-amz').screenshot({ path: `${process.env.AMAZON_CAPTURE_DIR}/amazon-consulta-${width}.png` });
  }
}, { now: '2026-11-05T12:00:00' }));

test('seção Amazon Brasil sem sessão e com sessão em 390 e 1440', async () => {
  const fs = require('node:fs');
  const destino = process.env.AMAZON_CAPTURE_DIR;
  if (destino) fs.mkdirSync(destino, { recursive: true });
  for (const [name, state] of [['sem-sessao', 'none'], ['com-sessao', 'active']]) {
    for (const width of [390, 1440]) {
      await withPage(async page => {
        await fixture(page, { state });
        await page.setViewportSize({ width, height: 900 });
        const box = await page.locator('.cfg-amz').boundingBox();
        assert.ok(box && box.width <= width, `${name} ${width}: cartão mais largo que a tela`);
        if (destino) await page.locator('.cfg-amz').screenshot({ path: `${destino}/amazon-sessao-${name}-${width}.jpg`, type: 'jpeg', quality: 85 });
      });
    }
  }
});

test('botões secundários têm borda, Desconectar é destrutivo e a depuração fica em Detalhes técnicos', () => withPage(async page => {
  await fixture(page, { state: 'active' });
  for (const action of ['query', 'discard']) {
    assert.match(await page.getAttribute(`[data-amz="${action}"]`, 'class'), /btn--ghost/);
    assert.notEqual(await page.$eval(`[data-amz="${action}"]`, el => getComputedStyle(el).borderTopWidth), '0px');
  }
  assert.match(await page.getAttribute('[data-amz="disconnect"]', 'class'), /btn--danger/);
  assert.equal(await page.textContent('[data-amz="query"]'), 'Consultar compras');
  await page.click('[data-amz="query"]');
  await page.getByText('Copo térmico 1,2 L').waitFor();
  const technical = page.locator('#amz-results details.cfg-amz-tech');
  assert.equal(await technical.locator('summary').innerText(), 'Detalhes técnicos');
  assert.equal(await technical.evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), false);
  assert.match(await technical.textContent(), /páginas lidas/);
  const outside = await page.locator('#amz-results').evaluate(el => {
    const copy = /** @type {HTMLElement} */ (el.cloneNode(true));
    copy.querySelector('details.cfg-amz-tech')?.remove();
    return copy.textContent;
  });
  assert.doesNotMatch(outside, /páginas lidas|Período não identificado/);
}));

const FALHA = 'Não foi possível consultar';
const BROKEN = { '/status': 'AMAZON_STORAGE_ERROR' };
const linha = async page => (await page.textContent('[data-compra-estado="amazon"]')).trim();
const fim = page => page.waitForFunction(() => !/** @type {HTMLInputElement} */ (document.getElementById('amz-cookie')).disabled);
const falhar = (page, falhas) => page.evaluate(value => { /** @type {any} */ (window).__amazonFalhas = value; }, falhas);

test('consulta falha e desconectar dá certo: a linha mostra o estado devolvido', () => withPage(async page => {
  await fixture(page, { state: 'active', falhas: BROKEN });
  assert.equal(await linha(page), FALHA);
  await page.click('[data-amz="disconnect"]');
  await fim(page);
  assert.equal(await linha(page), 'Sem sessão');
}));

test('consulta falha e salvar dá certo: a linha mostra o estado devolvido', () => withPage(async page => {
  await fixture(page, { falhas: BROKEN });
  await falhar(page, {});
  await page.fill('#amz-cookie', 'session-id=SINTETICO');
  await page.click('[data-amz="save"]');
  await fim(page);
  assert.equal(await linha(page), 'Conectado');
}));

test('consulta falha e a ação também falha: a linha segue sem confirmação', () => withPage(async page => {
  await fixture(page, { state: 'active', falhas: BROKEN });
  await falhar(page, { ...BROKEN, '/disconnect': 'AMAZON_STORAGE_ERROR' });
  await page.click('[data-amz="disconnect"]');
  await fim(page);
  assert.equal(await linha(page), FALHA);
}));

test('ação que falha mantém o estado conectado anterior', () => withPage(async page => {
  await fixture(page, { state: 'active' });
  await falhar(page, { ...BROKEN, '/disconnect': 'AMAZON_STORAGE_ERROR' });
  await page.click('[data-amz="disconnect"]');
  await fim(page);
  assert.equal(await linha(page), 'Conectado');
}));
