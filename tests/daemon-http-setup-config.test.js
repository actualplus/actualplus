'use strict';
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// Antes do _setup: o PUT grava de verdade no parameters.json deste diretório.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `http-setup-config-${process.pid}-`));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { writeParameters, baseParameters } = require('./_setup');

/**
 * A leitura e a gravação do assistente: só os campos que ele edita, com recusa
 * quando outra aba os mudou desde a leitura.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { startTestServer, req, login } = require('./_http-helpers.js');
const { loadParameters, saveParameters } = require('../lib/parameters.js');
const { KEEP } = require('../config/config-editor.js');
const { createLocaleContext } = require('../lib/i18n.js');

const ROTA = '/api/setup/config';

function semente() {
  const p = baseParameters();
  p.actual.password = 'senha-do-actual';
  p.actual.publicUrl = 'https://publico.example.test';
  p.pushover = { user: 'u-secreto', token: 't-secreto' };
  return p;
}

/** @param {number} port @param {string} cookie */
async function ler(port, cookie) {
  const r = await req(port, ROTA, { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  return JSON.parse(r.body);
}

/** @param {number} port @param {string} cookie @param {any} corpo @param {Record<string,string>} [headers] */
function put(port, cookie, corpo, headers = {}) {
  const body = JSON.stringify(corpo);
  return req(port, ROTA, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)), ...headers },
    body,
  });
}

/** Corpo que o assistente manda: os campos lidos, com a senha intocada. */
function corpoDe(lido) {
  const values = JSON.parse(JSON.stringify(lido.values));
  values.actual.password = lido.keepSentinel;
  return { version: lido.version, values };
}

/** @param {(ctx: {port: number, cookie: string}) => Promise<void>} fn */
async function comServidor(fn) {
  saveParameters(semente());
  require('../config/config.js').reloadParameters();
  const { port, stop } = await startTestServer();
  try {
    await fn({ port, cookie: await login(port) });
  } finally { await stop(); }
}

test.afterEach(() => writeParameters());

test('a leitura e a gravação do assistente exigem sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    assert.equal((await req(port, ROTA)).status, 401);
    assert.equal((await put(port, '', { version: 'x', values: {} })).status, 401);
  } finally { await stop(); }
});

test('GET do assistente devolve só o que a página consome, sem segredo nem consulta ao banco', async t => {
  const db = require('../actual/db.js');
  const { financialProfileStore } = require('../actual/financial-profile-store.js');
  await comServidor(async ({ port, cookie }) => {
    const banco = t.mock.method(db, 'withDb');
    const perfis = t.mock.method(financialProfileStore, 'read');
    const lido = await ler(port, cookie);

    assert.deepEqual(Object.keys(lido).sort(), ['errors', 'keepSentinel', 'localization', 'ok',
      'schema', 'secrets', 'setupNeeded', 'values', 'version']);
    assert.deepEqual(Object.keys(lido.values).sort(), ['actual', 'categorias', 'contas']);
    assert.deepEqual(Object.keys(lido.values.actual).sort(), ['budgetName', 'publicUrl', 'serverUrl']);
    assert.deepEqual(Object.keys(lido.values.categorias).sort(), ['investimento', 'reserva']);
    assert.deepEqual(lido.secrets, { 'actual.password': true, 'actual.apiKey': false });
    assert.doesNotMatch(JSON.stringify(lido), /senha-do-actual|t-secreto|u-secreto/);
    assert.equal(banco.mock.callCount(), 0, 'o assistente não consulta o SQLite');
    assert.equal(perfis.mock.callCount(), 0, 'o assistente não resolve perfis financeiros');
  });
});

test('PUT do assistente grava os campos dele e deixa o resto do arquivo como está', async () => {
  await comServidor(async ({ port, cookie }) => {
    const lido = await ler(port, cookie);
    const corpo = corpoDe(lido);
    corpo.values.actual.budgetName = 'Outro orçamento';

    // Mudança em campo que o assistente não edita, feita depois da leitura.
    const outraAba = loadParameters().data;
    outraAba.pushover.user = 'u-novo';
    corpo.values.actual.publicUrl = 'https://novo.example.test';
    saveParameters(outraAba);

    const r = await put(port, cookie, corpo);
    assert.equal(r.status, 200, r.body);
    const salvo = loadParameters().data;
    assert.equal(salvo.actual.budgetName, 'Outro orçamento');
    assert.equal(salvo.actual.password, 'senha-do-actual');
    assert.equal(salvo.actual.publicUrl, 'https://novo.example.test');
    assert.deepEqual(salvo.pushover, { user: 'u-novo', token: 't-secreto' });
  });
});

test('PUT do assistente ignora campo que não é dele, mesmo que venha no corpo', async () => {
  await comServidor(async ({ port, cookie }) => {
    const corpo = corpoDe(await ler(port, cookie));
    corpo.values.pushover = { user: 'intruso', token: 'intruso' };
    corpo.values.actual.directDbPath = '/intruso';
    corpo.values.categorias.fixos = ['intruso'];

    assert.equal((await put(port, cookie, corpo)).status, 200);
    assert.doesNotMatch(JSON.stringify(loadParameters().data), /intruso/);
  });
});

const MUDANCAS = {
  enderecoNoNavegador: p => { p.actual.publicUrl = 'https://outra.example.test'; },
  servidor: p => { p.actual.serverUrl = 'https://outro.example.test'; },
  senha: p => { p.actual.password = 'senha-trocada'; },
  orcamento: p => { p.actual.budgetName = 'Trocado'; },
  categoria: p => { p.categorias.reserva = 'Outra categoria'; },
  contas: p => { p.contas[0].rotulo = 'Rótulo trocado'; },
  idioma: p => { p.localization = { locale: 'en' }; },
};

for (const [nome, mudar] of Object.entries(MUDANCAS)) {
  test(`duas abas: ${nome} mudado depois da leitura recusa o salvamento com 409`, async () => {
    await comServidor(async ({ port, cookie }) => {
      const corpo = corpoDe(await ler(port, cookie));
      const outraAba = loadParameters().data;
      mudar(outraAba);
      saveParameters(outraAba);

      const r = await put(port, cookie, corpo);
      assert.equal(r.status, 409, r.body);
      assert.equal(JSON.parse(r.body).code, 'conflict');
      assert.deepEqual(loadParameters().data, outraAba, 'o conflito não grava nada');
    });
  });
}

test('o segundo assistente aberto sobre a mesma versão recebe 409', async () => {
  await comServidor(async ({ port, cookie }) => {
    const primeira = corpoDe(await ler(port, cookie));
    const segunda = corpoDe(await ler(port, cookie));
    primeira.values.actual.budgetName = 'Primeira';
    segunda.values.actual.budgetName = 'Segunda';

    assert.equal((await put(port, cookie, primeira)).status, 200);
    assert.equal((await put(port, cookie, segunda)).status, 409);
    assert.equal(loadParameters().data.actual.budgetName, 'Primeira');
  });
});

test('a mensagem de conflito sai no idioma do pedido', async () => {
  await comServidor(async ({ port, cookie }) => {
    const config = require('../config/config.js');
    for (const locale of ['pt-BR', 'en']) {
      const p = loadParameters().data;
      p.localization = { locale };
      saveParameters(p);
      config.reloadParameters();
      const r = await put(port, cookie, { version: 'antiga', values: {} });
      assert.equal(r.status, 409);
      const esperado = createLocaleContext(locale).t('setup:save.conflict');
      assert.notEqual(esperado, 'save.conflict');
      assert.equal(JSON.parse(r.body).error, esperado);
    }
  });
});

test('PUT do assistente inválido responde 400 com os caminhos e não grava', async () => {
  await comServidor(async ({ port, cookie }) => {
    const corpo = corpoDe(await ler(port, cookie));
    corpo.values.actual.serverUrl = 'isto não é url';
    const antes = loadParameters().data;

    const r = await put(port, cookie, corpo);
    assert.equal(r.status, 400);
    assert.ok(JSON.parse(r.body).errors.some(e => e.path === 'actual.serverUrl'));
    assert.deepEqual(loadParameters().data, antes);
  });
});

test('corpo sem objeto de valores responde 400, não 500', async () => {
  await comServidor(async ({ port, cookie }) => {
    const { version } = await ler(port, cookie);
    for (const corpo of [null, [], 'x', { version }, { version, values: [] }]) {
      assert.equal((await put(port, cookie, corpo)).status, 400, JSON.stringify(corpo));
    }
  });
});

test('PUT do assistente durante um tick responde 409 sem gravar', async t => {
  await comServidor(async ({ port, cookie }) => {
    const corpo = corpoDe(await ler(port, cookie));
    t.mock.method(require('../daemon/daemon.js'), '_tickInProgress', () => true);
    const r = await put(port, cookie, corpo);
    assert.equal(r.status, 409);
    assert.equal(JSON.parse(r.body).code, 'syncBusy');
  });
});

test('primeiro acesso sem pilares salva e sinaliza a preparação até terminar o download', async t => {
  const actual = require('../actual');
  let finishDownload = () => {};
  const download = new Promise(resolve => { finishDownload = () => resolve(undefined); });
  t.mock.method(actual, 'loadActualAPI', () => download);
  const { parametersFile } = require('./_setup');
  await comServidor(async ({ port, cookie }) => {
    fs.rmSync(parametersFile(), { force: true });
    require('../config/config.js').reloadParameters();
    const lido = await ler(port, cookie);
    assert.deepEqual(lido.values, { actual: {}, categorias: {} });
    const base = baseParameters();
    const values = { actual: { ...base.actual, password: 'nova' },
      contas: [{ id: 'checking', rotulo: 'Corrente', papel: 'corrente' },
        { id: 'card', rotulo: 'Cartão', papel: 'cartao' }] };
    const r = await put(port, cookie, { version: lido.version, values });
    assert.equal(r.status, 200, r.body);
    assert.equal(loadParameters().data.actual.password, 'nova');
    assert.notEqual(loadParameters().data.actual.password, KEEP);
    const status = async () => JSON.parse((await req(port, '/api/dashboard/preparacao', {
      headers: { Cookie: cookie },
    })).body);
    assert.equal((await status()).preparing, true);
    finishDownload();
    assert.equal((await status()).preparing, false);
  });
});

test('link para o Actual usa o endereço do navegador e some quando só há um host interno', async () => {
  await comServidor(async ({ port, cookie }) => {
    const headers = { Cookie: cookie };
    const corpo = corpoDe(await ler(port, cookie));
    corpo.values.actual.serverUrl = 'http://actual:5006';
    corpo.values.actual.publicUrl = '';
    assert.equal((await put(port, cookie, corpo)).status, 200);
    assert.doesNotMatch((await req(port, '/', { headers })).body, /id="btn-actual"/);

    const novo = corpoDe(await ler(port, cookie));
    novo.values.actual.publicUrl = 'http://localhost:5006';
    assert.equal((await put(port, cookie, novo)).status, 200);
    assert.match((await req(port, '/', { headers })).body, /id="btn-actual" href="http:\/\/localhost:5006"/);
  });
});
