'use strict';
const fs   = require('fs');
const http = require('http');
const os   = require('os');
const path = require('path');

// Antes do _setup: ele resolve o CACHE_DIR e escreve o parameters.json ali, e
// este arquivo grava de verdade em disco pelo PUT.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `http-config-${process.pid}-`));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { writeParameters, baseParameters } = require('./_setup');

/**
 * As rotas de configuração, exercitadas pelo HTTP de verdade.
 *
 * `tests/config-editor.test.js` cobre a regra; aqui o que se testa é o
 * ROTEAMENTO — autenticação, código de status e o contrato do corpo. As duas
 * camadas erram de formas diferentes: uma regra correta atrás de uma rota sem
 * `_authed` continua entregando a configuração a quem alcançar a porta.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { startTestServer, req, login } = require('./_http-helpers.js');
const { loadParameters } = require('../lib/parameters.js');
const { KEEP } = require('../config/config-editor.js');
const { financialProfileStore } = require('../actual/financial-profile-store.js');
const { loansStore } = require('../actual/loans-store.js');
const { saveState } = require('../lib/utils.js');

/** Config com credenciais preenchidas, para provar que elas não saem daqui. */
function comSegredos() {
  const p = baseParameters();
  p.actual.password = 'senha-do-actual';
  p.pushover = { user: 'u-secreto', token: 't-secreto' };
  p.llm.anthropic.apiKey = 'sk-ant-secreta';
  return p;
}

/** @param {number} port @param {string} cookie @param {any} corpo */
function put(port, cookie, corpo) {
  const body = JSON.stringify(corpo);
  return req(port, '/api/config', {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
}

test.afterEach(() => {
  writeParameters();
  esquecerDocumentos('financial-profiles');
});

// ─── Autenticação ────────────────────────────────────────────────────────────

test('as rotas de configuração exigem sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const [pathname, method] of [
      ['/api/config', 'GET'], ['/api/config/sources', 'GET'], ['/api/config', 'PUT'],
      ['/api/config/llm-models?provider=anthropic', 'GET'],
      ['/api/config/llm-models', 'POST'],
      ['/api/config/llm-test', 'POST'],
    ]) {
      const r = await req(port, pathname, { method });
      assert.equal(r.status, 401, `${method} ${pathname} respondeu ${r.status} sem sessão`);
    }
  } finally { await stop(); }
});

// ─── GET ─────────────────────────────────────────────────────────────────────

test('GET devolve schema e valores, e nenhum segredo', async () => {
  writeParameters(comSegredos());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/config', { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);

    // A varredura é no CORPO CRU da resposta, não no objeto parseado: é o que
    // de fato atravessa a rede.
    for (const segredo of ['senha-do-actual', 'u-secreto', 't-secreto', 'sk-ant-secreta']) {
      assert.equal(r.body.includes(segredo), false, `"${segredo}" atravessou a rede`);
    }

    const data = JSON.parse(r.body);
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.schema) && data.schema.length > 0);
    assert.equal(data.values.actual.serverUrl, 'https://test.invalid');
    assert.equal(data.secrets['actual.password'], true);
    assert.equal(data.keepSentinel, KEEP);
  } finally { await stop(); }
});

test('GET/PUT capturam o idioma vigente, preservam segredos e só mudam após save confirmado', async () => {
  const config = require('../config/config.js');
  writeParameters({ ...comSegredos(), localization: { locale: 'en' } });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const get = async () => JSON.parse((await req(port, '/api/config', {
      headers: { Cookie: cookie, 'Accept-Language': 'pt-BR' },
    })).body);
    const english = await get();
    assert.equal(english.tabs[0].label, 'Plan');
    assert.equal(english.schema[0].question, 'How much fits in each pillar?');
    assert.equal(english.schema.flatMap(s => s.vars).find(v => v.path === 'actual.serverUrl').hasValidator, true);
    assert.equal(english.values.contas[2].rotulo, 'Economias');
    assert.equal(english.values.actual.password, undefined);
    assert.doesNotMatch(JSON.stringify(english.schema), /schema\.(?:fields|sections|tabs|choices)\./);
    const doc = { ...english.values, localization: { locale: 'pt-BR' } };
    doc.actual.password = english.keepSentinel;
    doc.actual.budgetId = english.keepSentinel;
    doc.plano.expectedRealReturn = 0.25;
    const before = fs.readFileSync(config.parametersFile(), 'utf8');
    const failed = await put(port, cookie, doc);
    assert.equal(failed.status, 400);
    const error = JSON.parse(failed.body).errors.find(e => e.path === 'plano.expectedRealReturn');
    assert.equal(error.code, 'config.validation.percentMaximum');
    assert.deepEqual(error.params, { limit: 0.2 });
    assert.equal(error.message, 'Maximum 20% (0.2 in the file).');
    assert.equal(fs.readFileSync(config.parametersFile(), 'utf8'), before);
    assert.equal(config.localization.locale, 'en');
    doc.plano.expectedRealReturn = 0;
    const saved = await put(port, cookie, doc);
    assert.equal(saved.status, 200);
    assert.equal(JSON.parse(saved.body).locale, 'pt-BR');
    const portuguese = await get();
    assert.equal(portuguese.tabs[0].label, 'Plano');
    assert.equal(loadParameters().data.actual.password, 'senha-do-actual');
    doc.localization.locale = 'en';
    doc.plano.expectedRealReturn = 0.25;
    const rejected = await put(port, cookie, doc);
    assert.equal(JSON.parse(rejected.body).errors.find(e => e.path === 'plano.expectedRealReturn').message,
      'Máximo 20% (0.2 no arquivo).');
  } finally { await stop(); }
});

test('GET /api/config preserva fato bancário comparativo por ID Actual sem UUID Pluggy', async () => {
  const p = baseParameters();
  p.contas[0] = {
    id: 'actual-cef', rotulo: 'Conta Corrente A', papel: 'corrente',
    chequeEspecialModo: 'manual', chequeEspecial: 2000000,
  };
  writeParameters(p);
  financialProfileStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['actual-cef', {
      schemaVersion: 1, actualAccountId: 'actual-cef', pluggyAccountId: 'pluggy-cef-uuid',
      collectedAt: new Date().toISOString(), sourceUpdatedAt: new Date().toISOString(),
      source: 'pluggy', kind: 'bank', currency: 'BRL',
      overdraft: { contracted: 1000000, used: 0, unarranged: 0 }, creditCard: null,
    }]]), failures: new Map(),
  });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/config', { headers: { Cookie: cookie } });
    const data = JSON.parse(r.body);
    assert.equal(data.financialProfiles['actual-cef'].overdraft.contracted, 2000000);
    assert.equal(data.financialProfiles['actual-cef'].overdraft.bankContracted, 1000000);
    assert.equal(r.body.includes('pluggy-cef-uuid'), false);
  } finally { await stop(); }
});

test('GET /api/config expõe contas pendentes sem UUID Pluggy e compartilha as leituras', async t => {
  const Database = require('better-sqlite3');
  const config   = require('../config/config.js');

  const dbDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'http-config-db-'));
  const dbPath = path.join(dbDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`CREATE TABLE accounts (
    id TEXT, name TEXT, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
    account_sync_source TEXT, account_id TEXT
  );`);
  db.prepare(`INSERT INTO accounts (id, name, tombstone, closed, account_sync_source, account_id)
    VALUES ('nova-visa', 'Nubank Visa', 0, 0, 'pluggyai', 'uuid-pluggy-secreto')`).run();
  db.close();

  const origDirect = config.actualBudget.directDbPath;
  delete require.cache[require.resolve('../actual/db.js')];
  config.actualBudget.directDbPath = dbPath;

  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const profiles = t.mock.method(financialProfileStore, 'read');
    const budget = t.mock.method(require('../actual/db.js'), 'withDb');
    const r = await req(port, '/api/config', { headers: { Cookie: cookie } });
    const data = JSON.parse(r.body);
    const pendente = data.pendingAccounts.find(a => a.id === 'nova-visa');
    assert.ok(pendente);
    assert.equal(pendente.papelSugerido, 'corrente');
    assert.equal(r.body.includes('uuid-pluggy-secreto'), false);
    assert.deepEqual([profiles.mock.callCount(), budget.mock.callCount()], [1, 1]);
  } finally {
    await stop();
    config.actualBudget.directDbPath = origDirect;
    delete require.cache[require.resolve('../actual/db.js')];
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
});

// ─── GET /api/config: nextSteps ──────────────────────────────────────────────
// Mesmo fixture de schema real usado por tests/proximos-passos.test.js — o
// classificador de aporte depende da forma de v_schedules (rules + schedules +
// schedules_next_date + schedules_json_paths), não dá para simplificar.

function _withDirectDbPath(dbPath, fn) {
  const config = require('../config/config.js');
  const orig = config.actualBudget.directDbPath;
  delete require.cache[require.resolve('../actual/db.js')];
  config.actualBudget.directDbPath = dbPath;
  return Promise.resolve().then(fn).finally(() => {
    config.actualBudget.directDbPath = orig;
    delete require.cache[require.resolve('../actual/db.js')];
  });
}

test('GET /api/config traz nextSteps {items, dismissed, actualUrl} com orçamento legível', async () => {
  const Database = require('better-sqlite3');
  const dbDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'http-config-nextsteps-'));
  const dbPath = path.join(dbDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.close();

  await _withDirectDbPath(dbPath, async () => {
    const { port, stop } = await startTestServer();
    try {
      const cookie = await login(port);
      const r = await req(port, '/api/config', { headers: { Cookie: cookie } });
      assert.equal(r.status, 200);
      const data = JSON.parse(r.body);
      assert.ok(data.nextSteps);
      assert.ok(Array.isArray(data.nextSteps.items));
      assert.ok(Array.isArray(data.nextSteps.dismissed));
      assert.equal(data.nextSteps.actualUrl, 'https://test.invalid');
    } finally {
      await stop();
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });
});

test('GET /api/config traz nextSteps null com orçamento ilegível', async () => {
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-config-nextsteps-unreadable-'));
  const dbPath = path.join(dbDir, 'nao-existe.sqlite');

  await _withDirectDbPath(dbPath, async () => {
    const { port, stop } = await startTestServer();
    try {
      const cookie = await login(port);
      const r = await req(port, '/api/config', { headers: { Cookie: cookie } });
      assert.equal(r.status, 200);
      const data = JSON.parse(r.body);
      assert.equal(data.nextSteps, null);
    } finally {
      await stop();
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });
});

test('GET /api/config/sources degrada sem orçamento em vez de estourar', async () => {
  // Primeira execução, ou servidor do Actual fora do ar: a página precisa abrir
  // assim mesmo — é ela quem conserta a conexão.
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/config/sources', { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.equal(data.ok, true);
    assert.equal(data.available, false);
    assert.deepEqual(data.accounts, []);
  } finally { await stop(); }
});

test('GET /api/config/llm-models: sem chave salva degrada com o motivo; provedor inválido é 400', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/config/llm-models?provider=anthropic', { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.deepEqual([data.ok, data.provider, data.available, data.models], [true, 'anthropic', false, []]);
    assert.match(data.error, /Salve a chave de API/);
    const bad = await req(port, '/api/config/llm-models?provider=gemini', { headers: { Cookie: cookie } });
    assert.equal(bad.status, 400);
  } finally { await stop(); }
});

test('configuration auxiliary routes return stable codes in the saved locale, even with a contrary browser language', async () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    for (const locale of ['en', 'pt-BR']) {
      writeParameters({ localization: { locale } });
      const context = createLocaleContext(locale);
      const headers = { Cookie: cookie, 'Accept-Language': locale === 'en' ? 'pt-BR' : 'en-US' };
      for (const [pathname, code] of [
        ['/api/config/llm-models?provider=invalid', 'invalidProvider'],
        ['/api/identity-confirm', 'invalidIdentityBody'],
        ['/api/identity-dismiss', 'invalidIdentityBody'],
        ['/api/next-step-dismiss', 'invalidDismissBody'],
      ]) {
        const post = pathname.includes('llm-models') ? {} : {
          method: 'POST', body: '{}', headers: { ...headers, 'Content-Type': 'application/json' },
        };
        const response = await req(port, pathname, { headers, ...post });
        assert.equal(response.status, 400);
        assert.deepEqual(JSON.parse(response.body), { ok: false, code, error: context.t('config:http.' + code) });
      }
      const response = await req(port, '/api/config/llm-models?provider=anthropic', { headers });
      const body = JSON.parse(response.body);
      assert.equal(body.code, 'saveKey');
      assert.equal(body.error, context.t('config:models.saveKey'));
    }
  } finally { await stop(); }
});

// ─── PUT ─────────────────────────────────────────────────────────────────────

test('PUT grava e o GET seguinte reflete', async () => {
  writeParameters(comSegredos());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const atual = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);

    atual.values.notify.spending = 'off';
    const r = await put(port, cookie, atual.values);
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body).restartNeeded, []);

    const depois = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    assert.equal(depois.values.notify.spending, 'off');
  } finally { await stop(); }
});

test('o ciclo GET → PUT pela rede preserva as credenciais', async () => {
  // O caminho real da página ao abrir e salvar sem digitar senha nenhuma. Se a
  // sentinela falhar aqui, o bank sync do tick seguinte quebra por senha vazia.
  writeParameters(comSegredos());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const lido = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    assert.equal(lido.values.actual.password, undefined, 'o GET não deveria trazer a senha');

    assert.equal((await put(port, cookie, lido.values)).status, 200);

    const gravado = loadParameters().data;
    assert.equal(gravado.actual.password, 'senha-do-actual');
    assert.equal(gravado.pushover.token, 't-secreto');
    assert.equal(gravado.llm.anthropic.apiKey, 'sk-ant-secreta');
  } finally { await stop(); }
});

test('a sentinela explícita também preserva', async () => {
  writeParameters(comSegredos());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const enviado = comSegredos();
    enviado.actual.password = KEEP;
    enviado.pushover.token  = KEEP;

    assert.equal((await put(port, cookie, enviado)).status, 200);
    assert.equal(loadParameters().data.actual.password, 'senha-do-actual');
    assert.equal(loadParameters().data.pushover.token, 't-secreto');
  } finally { await stop(); }
});

test('PUT aceita Customizado sem tempo limite e não grava valor inventado', async () => {
  writeParameters(comSegredos());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const lido = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    const doc = lido.values;
    doc.llm.provider = 'custom';
    doc.llm.backupProvider = '';
    doc.llm.custom = { ...doc.llm.custom, baseUrl: 'http://localhost:11434/v1', model: 'llama3' };
    delete doc.llm.custom.timeoutSec;

    const r = await put(port, cookie, doc);
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(JSON.parse(r.body).errors, []);
  } finally { await stop(); }
});

test('PUT inválido responde 400 com os caminhos, e não grava', async () => {
  writeParameters(comSegredos());
  const antes = JSON.stringify(loadParameters().data);
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const invalida = comSegredos();
    invalida.actual.serverUrl = 'nao-e-url';
    invalida.plano.fixedRatioMax = 3;

    const r = await put(port, cookie, invalida);
    assert.equal(r.status, 400);
    const caminhos = JSON.parse(r.body).errors.map(e => e.path);
    assert.ok(caminhos.includes('actual.serverUrl'));
    assert.ok(caminhos.includes('plano.fixedRatioMax'));

    assert.equal(JSON.stringify(loadParameters().data), antes, 'gravou apesar do 400');
  } finally { await stop(); }
});

test('PUT durante um tick responde 409 em vez de reescrever a config debaixo dele', async () => {
  writeParameters(comSegredos());
  const { port, stop } = await startTestServer();
  const daemon = require('../daemon/daemon.js');
  const original = daemon._tickInProgress;
  try {
    const cookie = await login(port);
    // Substituição pontual do gate, como faz o teste de tick.
    daemon._tickInProgress = () => true;

    const r = await put(port, cookie, comSegredos());
    assert.equal(r.status, 409);
    assert.match(JSON.parse(r.body).error, /Sincronização em andamento/);
  } finally {
    daemon._tickInProgress = original;   // restaura o gate real
    await stop();
  }
});

test('corpo que não é objeto responde 400, não 500', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await put(port, cookie, ['isto', 'é', 'um', 'array']);
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

// ─── POST /api/debt-link ──────────────────────────────────────────────────────

function debtLink(port, cookie, corpo) {
  const body = JSON.stringify(corpo);
  return req(port, '/api/debt-link', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
}

test.beforeEach(() => {
  writeParameters({
    contas: [...baseParameters().contas, { id: 'loan001', rotulo: 'Financiamento Exemplo', papel: 'emprestimo' }],
  });
  // Catálogo Pluggy fixo para os testes de /api/investment-link abaixo: o
  // item ativo vem do último catálogo descoberto, como em produção.
  saveState({ pluggyItemsCatalog: {
    items: [{ id: 'item-1', institutionName: 'CEF' }], discoveredAt: new Date().toISOString(),
  } });
  loansStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['item-1', [{
      id: 'IPOC-1', itemId: 'item-1', institutionName: 'CEF', type: 'FINANCING',
      originalAmount: 2500000000, outstandingBalance: 1800000000, cet: 12.5, interestRate: 0.89,
      termMonths: 360, installmentsPaid: 24, installmentsRemaining: 336, installmentsOverdue: 0,
      contractDate: '2024-01-15', dueDate: '2026-09-10',
    }]]]),
    failures: new Map(),
  });
});

test.afterEach(() => {
  writeParameters();
  fs.rmSync(loansStore.filePath, { force: true });
});

test('POST /api/debt-link sem auth devolve 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await debtLink(port, '', { actualAccountId: 'loan001', dividaId: 'IPOC-1' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/debt-link grava o vínculo', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await debtLink(port, cookie, { actualAccountId: 'loan001', dividaId: 'IPOC-1' });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
    assert.equal(loadParameters().data.contas.find(c => c.id === 'loan001').dividaId, 'IPOC-1');
  } finally { await stop(); }
});

test('POST /api/debt-link recusa dividaId desconhecido', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await debtLink(port, cookie, { actualAccountId: 'loan001', dividaId: 'IPOC-desconhecido' });
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

test('POST /api/debt-link recusa body sem actualAccountId', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await debtLink(port, cookie, { dividaId: 'IPOC-1' });
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

test('POST /api/debt-link com dividaId null desvincula sem checar loansStore', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await debtLink(port, cookie, { actualAccountId: 'loan001', dividaId: 'IPOC-1' });
    const r = await debtLink(port, cookie, { actualAccountId: 'loan001', dividaId: null });
    assert.equal(r.status, 200);
    assert.equal(loadParameters().data.contas.find(c => c.id === 'loan001').dividaId, null);
  } finally { await stop(); }
});

// ─── POST /api/investment-link ─────────────────────────────────────────────

function investmentLink(port, cookie, corpo) {
  const body = JSON.stringify(corpo);
  return req(port, '/api/investment-link', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
}

/**
 * Substitui a leitura de posições da Pluggy pelo tempo de `fn`. O handler faz
 * `require('../pluggy/investments.js').fetchItemInvestments(...)` na hora da
 * chamada, então trocar a propriedade do módulo basta — e o teste nunca sai à
 * rede, que é o que aconteceria de outro jeito, já que `link` agora verifica o
 * item antes de gravar.
 * @param {(itemId: string) => Promise<any[]>} fake @param {() => Promise<any>} fn
 */
async function withFetchItemInvestments(fake, fn) {
  const mod = require('../pluggy/investments.js');
  const original = mod.fetchItemInvestments;
  mod.fetchItemInvestments = fake;
  try { return await fn(); } finally { mod.fetchItemInvestments = original; }
}

/** Uma posição ativa no formato CRU da Pluggy (antes de normalizeInvestment). */
const POSICAO_ATIVA = { id: 'POS-1', type: 'FIXED_INCOME', balance: 5000, amountWithdrawal: 5000 };

test('POST /api/investment-link sem auth devolve 401', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await investmentLink(port, '', { actualAccountId: 'inv001', itemId: 'item-1', action: 'link' });
    assert.equal(r.status, 401);
  } finally { await stop(); }
});

test('POST /api/investment-link grava o vínculo', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await withFetchItemInvestments(async () => [POSICAO_ATIVA], () =>
      investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-1', action: 'link' }));
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
    assert.deepEqual(loadParameters().data.contas.find(c => c.id === 'inv001').investimentoItemIds, ['item-1']);
  } finally { await stop(); }
});

test('POST /api/investment-link unlink remove o vínculo', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await withFetchItemInvestments(async () => [POSICAO_ATIVA], () =>
      investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-1', action: 'link' }));
    // `unlink` NÃO verifica posição: desfazer um vínculo não pode depender de a
    // Pluggy estar de pé — e é justamente o vínculo de um item que parou de
    // responder que o usuário mais precisa conseguir desfazer.
    const r = await investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-1', action: 'unlink' });
    assert.equal(r.status, 200);
    assert.deepEqual(loadParameters().data.contas.find(c => c.id === 'inv001').investimentoItemIds, []);
  } finally { await stop(); }
});

test('POST /api/investment-link recusa item do catálogo SEM nenhuma posição ativa', async () => {
  // Item de cartão/conta corrente casa por instituição e passa na checagem de
  // catálogo. Vinculado, ele viraria um sucesso de zero posições — subtotal 0
  // contra um razão real, divergência inventada e alerta em dois ticks.
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await withFetchItemInvestments(async () => [], () =>
      investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-1', action: 'link' }));
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.body).error, /sem posição de investimento ativa/);
    assert.equal(loadParameters().data.contas.find(c => c.id === 'inv001').investimentoItemIds, undefined);
  } finally { await stop(); }
});

test('POST /api/investment-link recusa item cujas posições são todas filtradas', async () => {
  // Nem "lista vazia" nem "lista com lixo": posição TOTALMENTE resgatada
  // sobrevive na resposta como histórico, e saldo zero também. O filtro é o do
  // domínio (buildInvestmentSummary), não uma segunda cópia aqui.
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await withFetchItemInvestments(async () => [
      { id: 'POS-1', type: 'TOTAL_WITHDRAWAL', balance: 5000, amountWithdrawal: 5000 },
      { id: 'POS-2', type: 'FIXED_INCOME', balance: 0, amountWithdrawal: 0 },
    ], () => investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-1', action: 'link' }));
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.body).error, /sem posição de investimento ativa/);
  } finally { await stop(); }
});

test('POST /api/investment-link falha de rede na verificação recusa o vínculo (falha fechada)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await withFetchItemInvestments(async () => { throw new Error('ECONNRESET'); }, () =>
      investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-1', action: 'link' }));
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.body).error, /não foi possível verificar o item/);
    assert.equal(loadParameters().data.contas.find(c => c.id === 'inv001').investimentoItemIds, undefined);
  } finally { await stop(); }
});

test('POST /api/investment-link recusa actualAccountId fora de investimento/reserva', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await withFetchItemInvestments(async () => [POSICAO_ATIVA], () =>
      investmentLink(port, cookie, { actualAccountId: 'abc123', itemId: 'item-1', action: 'link' }));
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

test('POST /api/investment-link recusa itemId desconhecido no catálogo', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-desconhecido', action: 'link' });
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

test('POST /api/investment-link recusa campo extra no corpo', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await investmentLink(port, cookie, {
      actualAccountId: 'inv001', itemId: 'item-1', action: 'link', extra: 'z',
    });
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

test('POST /api/investment-link recusa action fora de link/unlink', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await investmentLink(port, cookie, { actualAccountId: 'inv001', itemId: 'item-1', action: 'apagar' });
    assert.equal(r.status, 400);
  } finally { await stop(); }
});

// ─── Item Pluggy que a descoberta não vê mais ────────────────────────────────
// Reconectar uma instituição no meu.pluggy.ai gera um itemId NOVO; o store é
// write-once-por-sucesso e não poda o anterior. Em 08/09/2026 a Toro tinha três
// entradas em `consent-health.json`, duas de itens que a API já respondia 404 —
// e a página publicava as três como "Indisponível" com botão "Reconectar".
// O guardião é AQUI e não só no unitário: a regra pura passa verde mesmo que a
// rota nunca a chame.

const { consentHealthStore } = require('../actual/consent-health-store.js');
const { esquecerDocumentos } = require('./_documentos.js');
// `lib/utils.js` e não `lib/state.js`: o barril é o que todo consumidor de
// produção usa, e requerer `state.js` direto AQUI inverte a ordem de carga —
// `pluggy/items.js` acaba pegando um `lib/utils.js` ainda incompleto e fica
// com `loadState` undefined para sempre, derrubando /api/config com 500.

/** @param {string} itemId @param {string} institutionName @returns {any} */
function statusDe(itemId, institutionName) {
  return {
    itemId, institutionName, state: 'error', products: [],
    expiresAt: null, revokedAt: null, sourceUpdatedAt: new Date().toISOString(),
  };
}

test('GET /api/config esconde consentimento de item fora do catálogo vivo', async () => {
  writeParameters(baseParameters());
  consentHealthStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([
      ['toro-velho', statusDe('toro-velho', 'Toro Investimentos')],
      ['toro-novo', statusDe('toro-novo', 'Toro Investimentos')],
      ['cef', statusDe('cef', 'Caixa Econômica Federal')],
    ]),
    failures: new Map(),
  });
  saveState({ pluggyItemsCatalog: {
    items: [{ id: 'toro-novo', institutionName: 'Toro Investimentos' },
      { id: 'cef', institutionName: 'Caixa Econômica Federal' }],
    discoveredAt: new Date().toISOString(),
  } });

  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/config', { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.deepEqual(data.consentHealth.map((/** @type {any} */ c) => c.itemId), ['toro-novo', 'cef']);
    // No corpo CRU: o item fantasma não atravessa a rede por caminho nenhum.
    assert.equal(r.body.includes('toro-velho'), false);
  } finally {
    await stop();
    esquecerDocumentos('consent-health');
  }
});

test('GET /api/config sem catálogo descoberto publica tudo que o store tem', async () => {
  writeParameters();
  consentHealthStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['toro-velho', statusDe('toro-velho', 'Toro Investimentos')]]),
    failures: new Map(),
  });
  saveState({ pluggyItemsCatalog: null });

  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/config', { headers: { Cookie: cookie } });
    const data = JSON.parse(r.body);
    assert.deepEqual(data.consentHealth.map((/** @type {any} */ c) => c.itemId), ['toro-velho']);
  } finally {
    await stop();
    esquecerDocumentos('consent-health');
  }
});

// ─── Teste de conexão do LLM e listas dos novos provedores ───────────────────

/**
 * Servidor local falso, no formato compatível com OpenAI: é o "LLM local" do
 * teste de conexão. `respond(url, body)` decide a resposta.
 * @param {(url: string, body: string) => {status: number, body: any}} respond
 */
async function stubLlm(respond) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const out = respond(String(req.url), raw);
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
  const { port } = /** @type {any} */ (server.address());
  return { baseUrl: `http://127.0.0.1:${port}/v1`, close: () => new Promise(/** @param {(v: void) => void} resolve */ resolve => { server.close(() => resolve()); }) };
}

/** @param {number} port @param {string} cookie @param {any} corpo */
function post(port, cookie, pathname, corpo) {
  const body = JSON.stringify(corpo);
  return req(port, pathname, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
}

test('POST /api/config/llm-test usa os valores ainda não salvos, sem persistir e sem devolver a chave', async () => {
  const stub = await stubLlm((url, body) => (body
    ? { status: 200, body: { choices: [{ message: { content: 'pong' } }] } }
    : { status: 200, body: { data: [{ id: 'llama3' }] } }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    writeParameters(comSegredos());
    const antes = fs.readFileSync(require('../config/config.js').parametersFile(), 'utf8');
    const r = await post(port, cookie, '/api/config/llm-test', { provider: 'custom', llm: {
      provider: 'custom',
      custom: { baseUrl: stub.baseUrl, model: 'llama3', apiKey: 'sk-local-segredo', timeoutSec: 120, format: 'openai' },
    } });
    assert.equal(r.status, 200, r.body);
    const data = JSON.parse(r.body);
    assert.equal(data.ok, true, r.body);
    assert.equal(data.provider, 'custom');
    assert.equal(data.model, 'llama3');
    assert.equal(typeof data.latencyMs, 'number');
    assert.equal(data.results.length, 1, 'sem reserva, um resultado só');
    assert.deepEqual([data.results[0].role, data.results[0].ok], ['primary', true]);
    assert.equal(r.body.includes('sk-local-segredo'), false, 'a chave voltou ao navegador');
    assert.equal(fs.readFileSync(require('../config/config.js').parametersFile(), 'utf8'), antes,
      'o teste não persiste os valores do formulário');
  } finally { await stop(); await stub.close(); }
});

test('POST /api/config/llm-test testa o principal e a reserva e devolve um resultado para cada', async () => {
  const principal = await stubLlm((url, body) => (body
    ? { status: 200, body: { choices: [{ message: { content: 'pong' } }] } }
    : { status: 200, body: { data: [{ id: 'llama3' }] } }));
  const reserva = await stubLlm(() => ({ status: 401, body: { error: { message: 'bad key' } } }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    writeParameters(comSegredos());
    const antes = fs.readFileSync(require('../config/config.js').parametersFile(), 'utf8');
    const r = await post(port, cookie, '/api/config/llm-test', { provider: 'custom', llm: {
      provider: 'custom',
      backupProvider: 'openai',
      custom: { baseUrl: principal.baseUrl, model: 'llama3', apiKey: 'sk-principal-segredo', timeoutSec: 120, format: 'openai' },
      openai: { baseUrl: reserva.baseUrl, model: 'gpt-5', apiKey: 'sk-reserva-segredo' },
    } });
    assert.equal(r.status, 200, r.body);
    const data = JSON.parse(r.body);
    assert.equal(data.results.length, 2, r.body);
    assert.deepEqual(data.results.map(x => [x.role, x.provider, x.ok, x.code]),
      [['primary', 'custom', true, undefined], ['backup', 'openai', false, 'invalidKey']]);
    assert.equal(typeof data.results[0].latencyMs, 'number');
    assert.match(data.results[1].message, /Chave inválida/i);
    assert.equal(data.ok, false, 'o conjunto não está ok enquanto a reserva falha');
    assert.equal(r.body.includes('sk-principal-segredo'), false, 'a chave principal voltou ao navegador');
    assert.equal(r.body.includes('sk-reserva-segredo'), false, 'a chave da reserva voltou ao navegador');
    assert.equal(fs.readFileSync(require('../config/config.js').parametersFile(), 'utf8'), antes,
      'o teste não persiste os valores do formulário');
  } finally { await stop(); await principal.close(); await reserva.close(); }
});

test('POST /api/config/llm-test sem reserva devolve só o resultado do principal', async () => {
  const stub = await stubLlm((url, body) => (body
    ? { status: 200, body: { choices: [{ message: { content: 'pong' } }] } }
    : { status: 200, body: { data: [{ id: 'llama3' }] } }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    writeParameters(comSegredos());
    const r = await post(port, cookie, '/api/config/llm-test', { provider: 'custom', llm: {
      provider: 'custom', backupProvider: '',
      custom: { baseUrl: stub.baseUrl, model: 'llama3', timeoutSec: 120, format: 'openai' },
    } });
    const data = JSON.parse(r.body);
    assert.equal(data.results.length, 1, r.body);
    assert.deepEqual([data.results[0].role, data.results[0].ok], ['primary', true]);
  } finally { await stop(); await stub.close(); }
});

test('POST /api/config/llm-test cai nos valores salvos quando o formulário não os manda', async () => {
  const stub = await stubLlm((url, body) => (body
    ? { status: 200, body: {} }
    : { status: 404, body: {} }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const p = comSegredos();
    p.llm.provider = 'custom';
    p.llm.custom = { baseUrl: stub.baseUrl, model: 'llama3', apiKey: '', timeoutSec: 120, format: 'openai' };
    writeParameters(p);
    const r = await post(port, cookie, '/api/config/llm-test', { provider: 'custom', llm: { provider: 'custom' } });
    const data = JSON.parse(r.body);
    assert.equal(data.ok, true, r.body);
  } finally { await stop(); await stub.close(); }
});

test('POST /api/config/llm-test: chave inválida, recusa de conexão e provedor inválido', async () => {
  const stub = await stubLlm(() => ({ status: 401, body: { error: { message: 'bad key' } } }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const campos = baseUrl => ({ provider: 'custom', llm: { provider: 'custom',
      custom: { baseUrl, model: 'llama3', apiKey: 'k', timeoutSec: 120, format: 'openai' } } });

    const semChave = JSON.parse((await post(port, cookie, '/api/config/llm-test', campos(stub.baseUrl))).body);
    assert.deepEqual([semChave.ok, semChave.code], [false, 'invalidKey']);
    assert.match(semChave.error, /Chave inválida/i);

    const recusa = JSON.parse((await post(port, cookie, '/api/config/llm-test',
      campos('http://127.0.0.1:1/v1'))).body);
    assert.deepEqual([recusa.ok, recusa.code], [false, 'refused']);
    assert.match(recusa.error, /recusou|conexão/i);

    const invalido = await post(port, cookie, '/api/config/llm-test', { provider: 'gemini', llm: {} });
    assert.equal(invalido.status, 400);
    assert.equal(JSON.parse(invalido.body).code, 'invalidProvider');
  } finally { await stop(); await stub.close(); }
});

test('POST /api/config/llm-models lista com credenciais ainda não salvas, sem persistir e sem devolver a chave', async () => {
  const stub = await stubLlm(() => ({ status: 200, body: { data: [{ id: 'llama3' }] } }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    writeParameters(comSegredos());
    const arquivo = require('../config/config.js').parametersFile();
    const antes = fs.readFileSync(arquivo, 'utf8');
    const r = await post(port, cookie, '/api/config/llm-models', { provider: 'custom', llm: {
      provider: 'custom',
      custom: { baseUrl: stub.baseUrl, model: '', apiKey: 'sk-local-segredo', timeoutSec: 120, format: 'openai' },
    } });
    assert.equal(r.status, 200, r.body);
    const data = JSON.parse(r.body);
    assert.deepEqual([data.ok, data.provider, data.available], [true, 'custom', true]);
    assert.deepEqual(data.models.map(m => m.id), ['llama3']);
    assert.equal(r.body.includes('sk-local-segredo'), false, 'a chave voltou ao navegador');
    assert.equal(fs.readFileSync(arquivo, 'utf8'), antes, 'a lista não persiste o formulário');
  } finally { await stop(); await stub.close(); }
});

test('POST /api/config/llm-models recusa provedor desconhecido', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/config/llm-models', { provider: 'gemini', llm: {} });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).code, 'invalidProvider');
  } finally { await stop(); }
});

test('GET /api/config/llm-models atende o Customizado (lista viva) e recusa provedor desconhecido', async () => {
  const stub = await stubLlm(() => ({ status: 200, body: { data: [{ id: 'llama3' }] } }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const p = comSegredos();
    p.llm.custom = { baseUrl: stub.baseUrl, model: '', apiKey: '', timeoutSec: 120, format: 'openai' };
    writeParameters(p);
    const ok = await req(port, '/api/config/llm-models?provider=custom', { headers: { Cookie: cookie } });
    assert.equal(ok.status, 200, ok.body);
    const data = JSON.parse(ok.body);
    assert.deepEqual(data.models.map(m => m.id), ['llama3']);

    const ruim = await req(port, '/api/config/llm-models?provider=gemini', { headers: { Cookie: cookie } });
    assert.equal(ruim.status, 400);
  } finally { await stop(); await stub.close(); }
});

test('rascunho do LLM recusa URL pública em http:// antes de qualquer chamada externa', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const rascunho = { provider: 'openai', llm: {
      provider: 'openai',
      openai: { baseUrl: 'http://publico.invalid/v1', model: 'gpt-5', apiKey: 'sk-segredo' },
    } };
    for (const pathname of ['/api/config/llm-test', '/api/config/llm-models']) {
      const r = await post(port, cookie, pathname, rascunho);
      assert.equal(r.status, 400, `${pathname}: ${r.body}`);
      const data = JSON.parse(r.body);
      assert.equal(data.ok, false);
      assert.equal(data.code, 'invalidUrl');
      assert.equal(data.path, 'llm.openai.baseUrl');
      assert.equal(r.body.includes('sk-segredo'), false, 'a chave voltou ao navegador');
    }
  } finally { await stop(); }
});

test('rascunho do LLM valida a URL só do provedor em uso, não a de outro provedor', async () => {
  const stub = await stubLlm((url, body) => (body
    ? { status: 200, body: { choices: [{ message: { content: 'pong' } }] } }
    : { status: 200, body: { data: [{ id: 'llama3' }] } }));
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const campos = extra => ({ provider: 'custom', llm: {
      provider: 'custom',
      openai: { baseUrl: 'http://publico.invalid/v1', model: 'gpt-5', apiKey: 'sk-nao-usada' },
      custom: { baseUrl: stub.baseUrl, model: 'llama3', apiKey: 'sk-do-custom', timeoutSec: 120, format: 'openai' },
      ...extra,
    } });
    // URL inválida de um provedor que não participa do pedido não bloqueia.
    for (const [pathname, corpo] of [
      ['/api/config/llm-models', campos({})],
      ['/api/config/llm-test', campos({ backupProvider: '' })],
    ]) {
      const r = await post(port, cookie, pathname, corpo);
      assert.equal(r.status, 200, `${pathname} bloqueou pela URL alheia: ${r.body}`);
      assert.equal(JSON.parse(r.body).ok, true, `${pathname}: ${r.body}`);
      assert.equal(r.body.includes('sk-nao-usada'), false, 'a chave do outro provedor voltou');
    }
    // A reserva escolhida usa a URL: aí a inválida continua recusada.
    const reserva = await post(port, cookie, '/api/config/llm-test',
      campos({ backupProvider: 'openai' }));
    assert.equal(reserva.status, 400, reserva.body);
    const data = JSON.parse(reserva.body);
    assert.deepEqual([data.code, data.path], ['invalidUrl', 'llm.openai.baseUrl'], reserva.body);
    // E a URL inválida do próprio provedor pedido segue recusada.
    const proprio = await post(port, cookie, '/api/config/llm-models', { provider: 'custom', llm: {
      provider: 'custom',
      custom: { baseUrl: 'ftp://publico.invalid/v1', model: 'llama3', apiKey: 'sk-x', timeoutSec: 120, format: 'openai' },
    } });
    assert.equal(proprio.status, 400, proprio.body);
    assert.deepEqual([JSON.parse(proprio.body).code, JSON.parse(proprio.body).path],
      ['invalidUrl', 'llm.custom.baseUrl']);
  } finally { await stop(); await stub.close(); }
});

test('rascunho do LLM: a chave salva não vai para uma baseUrl nova; vai na mesma URL ou com chave digitada', () => {
  const { _llmDraftFrom } = require('../daemon/http.js');
  const llm = baseParameters().llm;
  writeParameters({ llm: { ...llm,
    openai: { ...llm.openai, apiKey: 'sk-salva', baseUrl: 'https://api.exemplo.com/v1' },
    custom: { ...llm.custom, apiKey: 'sk-custom', baseUrl: 'https://meu.servidor/v1' } } });

  const novo = _llmDraftFrom({ llm: { openai: { baseUrl: 'https://outro.destino/v1' }, custom: { baseUrl: 'https://x.y/v1', apiKey: KEEP } } });
  assert.equal(novo.openai.baseUrl, 'https://outro.destino/v1');
  assert.ok(!novo.openai.apiKey, 'chave salva não pode seguir para a URL nova');
  assert.ok(!novo.custom.apiKey, 'KEEP também não conta como chave explícita');

  const mesma = _llmDraftFrom({ llm: { openai: { baseUrl: 'https://api.exemplo.com/v1/' }, custom: { baseUrl: 'https://meu.servidor/v1' } } });
  assert.equal(mesma.openai.apiKey, 'sk-salva');
  assert.equal(mesma.custom.apiKey, 'sk-custom');

  const digitada = _llmDraftFrom({ llm: { openai: { baseUrl: 'https://outro.destino/v1', apiKey: 'sk-nova' } } });
  assert.equal(digitada.openai.apiKey, 'sk-nova');

  const semUrl = _llmDraftFrom({ llm: { openai: { model: 'gpt-x' } } });
  assert.equal(semUrl.openai.apiKey, 'sk-salva');
});
