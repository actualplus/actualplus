'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { comPagina, abrirAba, comSegredos } = require('./_configuracao-harness');

const ITEM = '11111111-2222-4333-8444-555555555555';
const OUTRO = '66666666-7777-4888-8999-000000000000';

function comPluggy(extra = {}) {
  const p = comSegredos();
  p.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [ITEM, OUTRO], ...extra };
  return p;
}

const calls = page => page.evaluate(() => /** @type {any} */ (window).__pluggyCalls || []);

const MULTI = [
  { id: 'p-nu', name: 'Cartão', type: 'CREDIT', institution: 'Nubank', last4: '4321', balance: -10.5, currency: 'BRL' },
  { id: 'p-inter', name: 'Conta', type: 'BANK', institution: 'Inter', last4: '5555', balance: 5, currency: 'BRL' },
];
const CONEXOES = [
  { itemId: ITEM, institutionName: 'MeuPluggy', institutions: ['Inter', 'Nubank'], accounts: MULTI, state: 'connected' },
  { itemId: OUTRO, institutionName: 'Itaú', institutions: ['Itaú'], accounts: [{ id: 'p-itau', name: 'Conta', type: 'BANK', institution: 'Itaú', last4: '1234', balance: 1, currency: 'BRL' }], state: null },
];
const SAUDE = [{ itemId: ITEM, institutionName: 'MeuPluggy', state: 'connected', products: [], expiresAt: null, revokedAt: null, sourceUpdatedAt: '2026-12-15T10:00:00.000Z' }];
const JANELA = {
  budgetAccounts: [{ id: 'b-nu', name: 'Nubank Cartão' }, { id: 'b-inter', name: 'Conta E' }, { id: 'b-x', name: 'Carteira' }],
  accounts: [
    { ...MULTI[0], suggestion: { budgetAccountId: 'b-nu', origin: 'actual' } },
    { ...MULTI[1], suggestion: { budgetAccountId: 'b-inter', origin: 'heuristic' } },
  ],
};
const opts = extra => ({ parametros: comPluggy(), pluggyConexoes: CONEXOES, consentHealth: SAUDE, pluggy: { janela: { dados: JANELA } }, ...extra });

async function abrirJanela(page, itemId = ITEM) {
  await abrirAba(page, 'Conexões');
  await page.locator(`[data-pluggy-link="${itemId}"]`).click();
  await page.locator('[data-pluggy-link-window]').waitFor();
}

test('lista própria: item com contas de vários bancos e item de um banco, com contas, estado e ações', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    const linhas = page.locator('.cfg-consent-row');
    assert.equal(await linhas.count(), 2);
    const multi = await linhas.nth(0).innerText();
    assert.match(multi, /MeuPluggy/);
    assert.match(multi, /Inter/);
    assert.match(multi, /Nubank/);
    assert.match(multi, /2 contas/);
    const um = await linhas.nth(1).innerText();
    assert.match(um, /Itaú/);
    assert.match(um, /1 conta/);
    assert.match(um, /Estado ainda não lido/);
    for (const i of [0, 1]) {
      assert.equal(await linhas.nth(i).locator('[data-pluggy-link]').count(), 1);
      assert.equal(await linhas.nth(i).locator('[data-pluggy-remove]').count(), 1);
    }
  }, opts());
});

test('janela de vínculo: lista as contas com instituição, tipo, final e saldo; sugestões vêm preenchidas', async () => {
  await comPagina(async page => {
    await abrirJanela(page);
    assert.deepEqual((await calls(page)).map(c => [c.url, c.body]), [['/api/pluggy/vinculos/janela', { itemId: ITEM }]]);
    const linhas = page.locator('[data-pluggy-link-row]');
    assert.equal(await linhas.count(), 2);
    const nu = await linhas.nth(0).innerText();
    assert.match(nu, /Nubank/);
    assert.match(nu, /Cartão/);
    assert.match(nu, /4321/);
    assert.match(nu, /10,50/);
    assert.equal(await linhas.nth(0).locator('select').inputValue(), 'b-nu');
    assert.match(nu, /já ligada no Actual/);
    assert.equal(await linhas.nth(1).locator('select').inputValue(), 'b-inter');
    assert.match(await linhas.nth(1).innerText(), /sugerida pelo nome/i);
    const opcoes = await linhas.nth(0).locator('option').allInnerTexts();
    assert.deepEqual(opcoes, ['Não vincular', 'Nubank Cartão', 'Conta E', 'Carteira']);
  }, opts());
});

test('janela de vínculo: nada é gravado até confirmar; confirmar envia todas as escolhas', async () => {
  await comPagina(async page => {
    await abrirJanela(page);
    assert.equal((await calls(page)).filter(c => c.method === 'PUT').length, 0);
    await page.locator('[data-pluggy-link-row]').nth(1).locator('select').selectOption('b-x');
    await page.locator('[data-pluggy-link-save]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__pluggyCalls.some(c => c.method === 'PUT'));
    const put = (await calls(page)).find(c => c.method === 'PUT');
    assert.equal(put.url, '/api/pluggy/vinculos');
    assert.deepEqual(put.body, { itemId: ITEM, vinculos: { 'p-nu': 'b-nu', 'p-inter': 'b-x' } });
    await page.locator('[data-pluggy-link-window]').waitFor({ state: 'detached' });
  }, opts());
});

test('janela de vínculo: "Não vincular" envia null para a conta', async () => {
  await comPagina(async page => {
    await abrirJanela(page);
    await page.locator('[data-pluggy-link-row]').nth(0).locator('select').selectOption('');
    await page.locator('[data-pluggy-link-save]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__pluggyCalls.some(c => c.method === 'PUT'));
    assert.deepEqual((await calls(page)).find(c => c.method === 'PUT').body.vinculos, { 'p-nu': null, 'p-inter': 'b-inter' });
  }, opts());
});

test('janela de vínculo: duas contas na mesma conta do orçamento avisam o conflito e bloqueiam a confirmação', async () => {
  await comPagina(async page => {
    await abrirJanela(page);
    await page.locator('[data-pluggy-link-row]').nth(1).locator('select').selectOption('b-nu');
    const aviso = await page.locator('[data-pluggy-link-window]').innerText();
    assert.match(aviso, /só pode ter uma conta Pluggy/);
    assert.equal(await page.locator('[data-pluggy-link-conflict]').count(), 2);
    assert.equal(await page.locator('[data-pluggy-link-save]').isDisabled(), true);
    await page.locator('[data-pluggy-link-row]').nth(1).locator('select').selectOption('b-inter');
    assert.equal(await page.locator('[data-pluggy-link-conflict]').count(), 0);
    assert.equal(await page.locator('[data-pluggy-link-save]').isDisabled(), false);
  }, opts());
});

test('janela de vínculo: conflito apontado pelo servidor (outro item) mostra o erro e mantém a janela aberta', async () => {
  await comPagina(async page => {
    await abrirJanela(page);
    await page.evaluate(() => { /** @type {any} */ (window).__pluggy.vinculos = { error: { status: 409, body: { ok: false, code: 'linkConflict', error: 'Uma conta do orçamento só pode ter uma conta Pluggy.' } } }; });
    await page.locator('[data-pluggy-link-save]').click();
    await page.waitForFunction(() => /só pode ter uma conta Pluggy/.test(document.querySelector('[data-pluggy-link-error]')?.textContent || ''));
    assert.equal(await page.locator('[data-pluggy-link-window]').count(), 1);
  }, opts());
});

test('janela de vínculo: sem sugestão a conta fica em "Não vincular"', async () => {
  const dados = { ...JANELA, accounts: [{ ...MULTI[0], suggestion: null }] };
  await comPagina(async page => {
    await abrirJanela(page);
    assert.equal(await page.locator('[data-pluggy-link-row] select').inputValue(), '');
  }, opts({ pluggy: { janela: { dados } } }));
});

test('janela de vínculo: erro ao ler o orçamento aparece sem abrir lista vazia', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await page.evaluate(() => { /** @type {any} */ (window).__pluggy.janela = { error: { status: 502, body: { ok: false, error: 'Não foi possível ler as contas do orçamento agora.' } } }; });
    await page.locator(`[data-pluggy-link="${ITEM}"]`).click();
    await page.waitForFunction(() => /ler as contas do orçamento/.test(document.querySelector('[data-pluggy-message]')?.textContent || ''));
    assert.equal(await page.locator('[data-pluggy-link-window]').count(), 0);
  }, opts());
});

test('remover da lista: pede confirmação, avisa que a Pluggy não é afetada e tira só a linha', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = false; });
    await page.locator(`[data-pluggy-remove="${ITEM}"]`).click();
    await page.waitForFunction(() => /** @type {any} */ (window).__confirmBodies.length === 1);
    assert.match(await page.evaluate(() => /** @type {any} */ (window).__confirmBodies[0].text), /não apaga a conexão na Pluggy/);
    assert.equal((await calls(page)).length, 0, 'recusar não chama o servidor');
    assert.equal(await page.locator('.cfg-consent-row').count(), 2);

    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = true; });
    await page.locator(`[data-pluggy-remove="${ITEM}"]`).click();
    await page.waitForFunction(() => document.querySelectorAll('.cfg-consent-row').length === 1);
    assert.deepEqual((await calls(page)).map(c => [c.url, c.body]), [['/api/pluggy/itens/remover', { itemId: ITEM }]]);
    assert.match(await page.locator('.cfg-consent-row').innerText(), /Itaú/);
  }, opts());
});


test('janela de vínculo: item só de investimentos explica e aponta para a página Contas', async () => {
  const dados = { budgetAccounts: JANELA.budgetAccounts, accounts: [], investmentsOnly: true, investmentCount: 43 };
  await comPagina(async page => {
    await abrirJanela(page);
    const janela = page.locator('[data-pluggy-link-window]');
    const texto = await janela.innerText();
    assert.match(texto, /só tem investimentos/i);
    assert.match(texto, /43 posições/);
    const contagem = janela.locator('[data-pluggy-link-positions]');
    assert.equal(await contagem.count(), 1);
    assert.match(await contagem.getAttribute('data-tooltip'), /posições de investimento/i);
    assert.equal(await janela.locator('a[href="/contas"]').count(), 1);
    assert.equal(await janela.locator('[data-pluggy-link-save]').count(), 0, 'não há conta Pluggy para vincular');
  }, opts({ pluggy: { janela: { dados } } }));
});

test('janela de vínculo: item sem contas e sem investimentos pede nova tentativa após sincronizar', async () => {
  const dados = { budgetAccounts: JANELA.budgetAccounts, accounts: [], investmentsOnly: false, investmentCount: 0 };
  await comPagina(async page => {
    await abrirJanela(page);
    const janela = page.locator('[data-pluggy-link-window]');
    const texto = await janela.innerText();
    assert.match(texto, /ainda não entregou dados/i);
    assert.match(texto, /próxima sincronização/i);
    assert.doesNotMatch(texto, /não listou contas/i, 'não é mais uma janela vazia sem explicação');
    assert.equal(await janela.locator('[data-pluggy-link-save]').count(), 0);
  }, opts({ pluggy: { janela: { dados } } }));
});

test('apelido na lista: salva, exibe no lugar do nome e aparece no título da janela de vínculo', async () => {
  const conexoes = CONEXOES.map(c => ({ ...c, accounts: c.itemId === OUTRO ? [] : c.accounts }));
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    await page.locator(`[data-pluggy-alias="${ITEM}"]`).click();
    const dialogo = page.locator('[data-pluggy-alias-window]');
    await dialogo.waitFor();
    const input = dialogo.locator('[data-pluggy-alias-input]');
    assert.equal(await input.getAttribute('maxlength'), '60');
    await input.fill('Minha corretora');
    await dialogo.locator('[data-pluggy-alias-save]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__pluggyCalls.some(c => c.url === '/api/pluggy/itens/apelido'));
    const chamada = (await calls(page)).find(c => c.url === '/api/pluggy/itens/apelido');
    assert.equal(chamada.method, 'POST');
    assert.deepEqual(chamada.body, { itemId: ITEM, alias: 'Minha corretora' });
    await page.waitForFunction(() => /Minha corretora/.test(document.querySelector('[data-pluggy-item]')?.textContent || ''));
    assert.match(await page.locator(`[data-pluggy-item="${ITEM}"]`).innerText(), /Minha corretora/);
    await page.locator(`[data-pluggy-link="${ITEM}"]`).click();
    await page.locator('[data-pluggy-link-window]').waitFor();
    assert.match(await page.locator('#cfg-link-title').innerText(), /Minha corretora/);
  }, opts({ pluggyConexoes: conexoes }));
});

test('lista de conexões: sem apelido e sem contas mostra MeuPluggy · só investimentos', async () => {
  const conexoes = [{ itemId: ITEM, institutionName: 'MeuPluggy', institutions: [], accounts: [], state: null }];
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    const texto = await page.locator(`[data-pluggy-item="${ITEM}"]`).innerText();
    assert.match(texto, /MeuPluggy · só investimentos/);
  }, opts({ pluggyConexoes: conexoes, consentHealth: [] }));
});
