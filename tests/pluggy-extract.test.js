'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('node:fs');
const os       = require('node:os');
const path     = require('node:path');
const config   = require('../config/config.js');

// Mesmo padrão de tests/pluggy.test.js: patcha request() em lib/utils.js e
// busta o cache de pluggy/api.js + pluggy/extract.js pra cada um resolver
// uma api.js fresca com o mock atual (lib/utils.js nunca sai do cache — seu
// module.exports é mutado in-place).
function freshExtract(requestImpl) {
  const utils = require('../lib/utils.js');
  utils.request = requestImpl;
  delete require.cache[require.resolve('../pluggy/api.js')];
  delete require.cache[require.resolve('../pluggy/extract.js')];
  const api = require('../pluggy/api.js');
  api._resetApiKeyCache();
  return require('../pluggy/extract.js');
}

function withPluggyApiConfig(overrides) {
  Object.assign(config.pluggy, { clientId: 'test-client-id', clientSecret: 'test-client-secret', ...overrides });
}

// Resolução de nome de pasta (_resolveBankInfo). Estes casos nasceram contra a
// extração de holdings do mês corrente, removida junto com o detalhamento; a
// lógica que eles cobrem é a mesma de runOpenFinanceExtract, então migraram
// pra cá. dryRun:true em todos — sem escrever no openfinance/ real do projeto.
const MES = ['2026-05'];

test('runOpenFinanceExtract: sem credenciais retorna ok:false sem chamar a rede', async () => {
  withPluggyApiConfig({ clientId: null, clientSecret: null });
  const extract = freshExtract(async () => { throw new Error('não deveria chamar a rede'); });
  const r = await extract.runOpenFinanceExtract(['item1'], MES, { dryRun: true });
  assert.equal(r.ok, false);
  assert.deepEqual(r.extracted, []);
  assert.equal(r.error, 'credenciais ausentes');
});

test('runOpenFinanceExtract: itemIds vazio é no-op', async () => {
  withPluggyApiConfig();
  const extract = freshExtract(async () => { throw new Error('não deveria chamar a rede'); });
  const r = await extract.runOpenFinanceExtract([], MES, { dryRun: true });
  assert.deepEqual(r, { ok: true, extracted: [], skipped: [], failed: [] });
});

test('runOpenFinanceExtract: item não encontrado não vira pasta', async () => {
  withPluggyApiConfig();
  const extract = freshExtract(async (url) => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/')) return { status: 404, body: {} };
    throw new Error(`chamada inesperada: ${url}`);
  });
  const r = await extract.runOpenFinanceExtract(['item-fantasma'], MES, { dryRun: true });
  assert.deepEqual(r.extracted, []);
  assert.deepEqual(r.failed, []);
});

test('runOpenFinanceExtract: resolve nome do banco na pasta (dry-run)', async () => {
  withPluggyApiConfig();
  const extract = freshExtract(async (url) => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-abc12345')) return { status: 200, body: { id: 'item-abc12345', connector: { name: 'MeuPluggy' } } };
    if (url.includes('/accounts?itemId=')) return { status: 200, body: { results: [{ name: 'Toro Investimentos' }] } };
    throw new Error(`chamada inesperada: ${url}`);
  });
  const r = await extract.runOpenFinanceExtract(['item-abc12345'], MES, { dryRun: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.extracted, ['Toro_Investimentos/item-abc/2026-05']);
});

test('runOpenFinanceExtract: prefere conta não-crédito pro nome da pasta (ignora cartão que vem primeiro)', async () => {
  // Reproduz fixture sintético: item com cartão de crédito (AADVANTAGE) + conta
  // corrente (Banco Santander) — a API devolveu o cartão primeiro, mas o
  // nome da pasta deve vir da conta corrente, não do cartão.
  withPluggyApiConfig();
  const extract = freshExtract(async (url) => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-santander')) return { status: 200, body: { id: 'item-santander', connector: { name: 'MeuPluggy' } } };
    if (url.includes('/accounts?itemId=')) return {
      status: 200,
      body: { results: [
        { name: 'AADVANTAGE MASTERCARD BLACK', type: 'CREDIT', subtype: 'CREDIT_CARD' },
        { name: 'Banco Santander', type: 'BANK', subtype: 'CHECKING_ACCOUNT' },
      ] },
    };
    throw new Error(`chamada inesperada: ${url}`);
  });
  const r = await extract.runOpenFinanceExtract(['item-santander'], MES, { dryRun: true });
  assert.equal(r.ok, true);
  assert.match(r.extracted[0], /^Banco_Santander\/item-san/);
});

test('runOpenFinanceExtract: só cartões sem instituição confiável falha', async () => {
  withPluggyApiConfig();
  const extract = freshExtract(async (url) => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-soc')) return { status: 200, body: { id: 'item-soc', connector: { name: 'MeuPluggy' } } };
    if (url.includes('/accounts?itemId=')) return {
      status: 200,
      body: { results: [{ name: 'AMEX Platinum', type: 'CREDIT', subtype: 'CREDIT_CARD' }] },
    };
    throw new Error(`chamada inesperada: ${url}`);
  });
  const r = await extract.runOpenFinanceExtract(['item-soc'], MES, { dryRun: true });
  assert.equal(r.ok, false);
  assert.deepEqual(r.extracted, []);
  assert.deepEqual(r.failed, ['item-soc/2026-05']);
});

test('runOpenFinanceExtract: falha ao buscar accounts vai para failed sem derrubar os outros itens', async () => {
  withPluggyApiConfig();
  const extract = freshExtract(async (url) => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-bad')) return { status: 200, body: { id: 'item-bad' } };
    if (url.includes('/items/item-ok')) return { status: 200, body: { id: 'item-ok', connector: { name: 'MeuPluggy' } } };
    if (url.includes('/accounts?itemId=item-bad')) return { status: 500, body: { message: 'boom' } };
    if (url.includes('/accounts?itemId=item-ok')) return { status: 200, body: { results: [{ name: 'Banco OK' }] } };
    throw new Error(`chamada inesperada: ${url}`);
  });
  const r = await extract.runOpenFinanceExtract(['item-bad', 'item-ok'], MES, { dryRun: true });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failed, ['item-bad/2026-05']);
  assert.equal(r.extracted.length, 1);
  assert.match(r.extracted[0], /^Banco_OK\/item-ok/);
});

// ─── Item espelho só de investimentos (/accounts vazio) ─────────────────────
// O MeuPluggy cria itens sem conta (corretora só com posições em /investments).
// A lista vazia é sucesso, não "instituição indisponível": precisa render pasta
// estável pelo conector + itemId8 e marcar o mês completo com os produtos que
// existirem, sem exigir transações de conta.

/** @param {{accountsStatus?:number|Function, urlLog?:string[], connector?:any}} [options] */
function _investmentsOnlyRequest({ accountsStatus = 200, urlLog, connector = { name: 'MeuPluggy' } } = {}) {
  return async url => {
    if (urlLog) urlLog.push(url);
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-inv')) {
      return { status: 200, body: { id: 'item-inv', connector } };
    }
    if (url.includes('/accounts?itemId=item-inv')) {
      const status = typeof accountsStatus === 'function' ? accountsStatus() : accountsStatus;
      if (status !== 200) return { status, body: { message: 'erro' } };
      return { status: 200, body: { results: [] } };
    }
    if (url.includes('/identity?itemId=item-inv')) {
      return { status: 200, body: { id: 'identidade-1', name: 'Titular' } };
    }
    if (url.includes('/investments?itemId=item-inv')) {
      return {
        status: 200,
        body: { results: [
          { id: 'inv-1', name: 'Fundo A', balance: 1000, type: 'MUTUAL_FUND' },
          { id: 'inv-2', name: 'CDB B', balance: 2500, type: 'FIXED_INCOME' },
        ] },
      };
    }
    throw new Error(`chamada inesperada: ${url}`);
  };
}

test('runOpenFinanceExtract: item só de investimentos extrai, completa e mantém o diretório estável', async t => {
  const urls = [];
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos', _investmentsOnlyRequest({ urlLog: urls }));
  const item = { id: 'item-inv', institutionName: 'MeuPluggy' };

  const r1 = await extract.runOpenFinanceExtract([item], ['2026-09'], { baseDir });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.failed, []);
  assert.deepEqual(r1.failures, []);
  assert.deepEqual(r1.extracted, ['MeuPluggy/item-inv/2026-09']);

  const mes1 = path.join(baseDir, 'MeuPluggy', 'item-inv', '2026-09');
  assert.ok(fs.existsSync(path.join(mes1, '.complete')));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(mes1, 'investments.json'), 'utf8')).results.map(p => p.id),
    ['inv-1', 'inv-2']);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(mes1, 'identity.json'), 'utf8')),
    { id: 'identidade-1', name: 'Titular' });
  assert.equal(urls.some(u => u.includes('/v2/transactions')), false,
    'item sem contas não deve pedir transações de conta');

  const r2 = await extract.runOpenFinanceExtract([item], ['2026-10'], { baseDir });
  assert.deepEqual(r2.extracted, ['MeuPluggy/item-inv/2026-10']);
  assert.ok(fs.existsSync(path.join(baseDir, 'MeuPluggy', 'item-inv', '2026-10', '.complete')));
  assert.deepEqual(fs.readdirSync(baseDir).filter(n => !n.startsWith('.')), ['MeuPluggy']);
  assert.deepEqual(fs.readdirSync(path.join(baseDir, 'MeuPluggy')), ['item-inv']);
});

test('runOpenFinanceExtract: item só de investimentos com /accounts HTTP 500 continua falha', async t => {
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos-500', _investmentsOnlyRequest({ accountsStatus: 500 }));
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-inv', institutionName: 'MeuPluggy' }],
    ['2026-09', '2026-10'],
    { baseDir });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failed, ['item-inv/2026-09', 'item-inv/2026-10']);
  assert.deepEqual(r.extracted, []);
  assert.equal(r.failures.length, 2);
  assert.equal(fs.existsSync(path.join(baseDir, 'MeuPluggy')), false);
});

test('runOpenFinanceExtract: item MeuPluggy sem contas mantém MeuPluggy/<itemId8> mesmo nomeado pela instituição', async t => {
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos-toro', _investmentsOnlyRequest());
  const item = { id: 'item-inv', institutionName: 'Toro Investimentos' };

  const r = await extract.runOpenFinanceExtract([item], ['2026-09'], { baseDir });
  assert.equal(r.ok, true);
  assert.deepEqual(r.extracted, ['MeuPluggy/item-inv/2026-09']);
  assert.ok(fs.existsSync(path.join(baseDir, 'MeuPluggy', 'item-inv', '2026-09', '.complete')));
  assert.equal(fs.existsSync(path.join(baseDir, 'Toro_Investimentos')), false);
});

test('runOpenFinanceExtract: item MeuPluggy sem contas reconhecido pelo connector.id 200', async t => {
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos-id200',
    _investmentsOnlyRequest({ connector: { id: 200, name: 'Outro Nome' } }));
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-inv', institutionName: 'Toro Investimentos' }],
    ['2026-09'],
    { baseDir });
  assert.equal(r.ok, true);
  assert.deepEqual(r.extracted, ['MeuPluggy/item-inv/2026-09']);
});

test('runOpenFinanceExtract: /accounts fora do ar acha MeuPluggy/<itemId8> completo de item nomeado pela instituição', async t => {
  let accountsDown = false;
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos-toro-falha',
    _investmentsOnlyRequest({ accountsStatus: () => (accountsDown ? 504 : 200) }));
  const item = { id: 'item-inv', institutionName: 'Toro Investimentos' };

  const r1 = await extract.runOpenFinanceExtract([item], ['2026-09'], { baseDir });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.extracted, ['MeuPluggy/item-inv/2026-09']);

  accountsDown = true;
  const r2 = await extract.runOpenFinanceExtract([item], ['2026-09', '2026-10'], { baseDir });
  assert.equal(r2.ok, false);
  assert.deepEqual(r2.skipped, ['MeuPluggy/item-inv/2026-09']);
  assert.deepEqual(r2.failed, ['MeuPluggy/item-inv/2026-10']);
  assert.deepEqual(r2.failures, [{ key: 'item-inv', bank: 'Toro Investimentos', month: '2026-10' }]);
});

test('runOpenFinanceExtract: /items fora do ar acha MeuPluggy/<itemId8> completo de item nomeado pela instituição', async t => {
  let itemsDown = false;
  const baseRequest = _investmentsOnlyRequest();
  const requestImpl = async url => {
    if (itemsDown && url.includes('/items/item-inv')) return { status: 504, body: {} };
    return baseRequest(url);
  };
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos-toro-items-falha', requestImpl);
  const item = { id: 'item-inv', institutionName: 'Toro Investimentos' };

  const r1 = await extract.runOpenFinanceExtract([item], ['2026-09'], { baseDir });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.extracted, ['MeuPluggy/item-inv/2026-09']);

  itemsDown = true;
  const r2 = await extract.runOpenFinanceExtract([item], ['2026-09'], { baseDir });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.failed, []);
  assert.deepEqual(r2.failures, []);
  assert.deepEqual(r2.skipped, ['MeuPluggy/item-inv/2026-09']);
  assert.deepEqual(r2.checked, []);
});

test('runOpenFinanceExtract: item sem contas reaproveita pasta existente em vez de MeuPluggy', async t => {
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos-pasta-antiga', _investmentsOnlyRequest());
  const antigo = path.join(baseDir, 'Toro_Investimentos', 'item-inv', '2026-09');
  fs.mkdirSync(antigo, { recursive: true });
  fs.writeFileSync(path.join(antigo, '.complete'), '2026-09-30T00:00:00.000Z\n');

  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-inv', institutionName: 'Toro Investimentos' }],
    ['2026-09'],
    { baseDir });

  assert.equal(r.ok, true);
  assert.deepEqual(r.skipped, ['Toro_Investimentos/item-inv/2026-09']);
  assert.deepEqual(r.extracted, []);
  assert.equal(fs.existsSync(path.join(baseDir, 'MeuPluggy')), false);
});

test('runOpenFinanceExtract: item com contas cuja instituição mudou de nome continua na pasta antiga', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'contas-nome-mudou', _archivalRequest());
  const antigo = path.join(baseDir, 'Banco_Antigo', 'item-arc', '2026-05');
  fs.mkdirSync(antigo, { recursive: true });
  fs.writeFileSync(path.join(antigo, '.complete'), '2026-05-31T00:00:00.000Z\n');

  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-archive', institutionName: 'Banco Novo' }],
    ['2026-05', '2026-06'],
    { baseDir });

  assert.equal(r.ok, true);
  assert.deepEqual(r.skipped, ['Banco_Antigo/item-arc/2026-05']);
  assert.deepEqual(r.extracted, ['Banco_Antigo/item-arc/2026-06']);
  assert.equal(fs.existsSync(path.join(baseDir, 'Banco_Novo')), false);
  assert.ok(fs.existsSync(path.join(baseDir, 'Banco_Antigo', 'item-arc', '2026-06', '.complete')));
});

test('runOpenFinanceExtract: pasta Caixa_Economica_Federal existente continua após o nome novo do BCB', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'caixa-nome-bcb', _archivalRequest());
  const antigo = path.join(baseDir, 'Caixa_Economica_Federal', 'item-arc', '2026-05');
  fs.mkdirSync(antigo, { recursive: true });
  fs.writeFileSync(path.join(antigo, '.complete'), '2026-05-31T00:00:00.000Z\n');

  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-archive', institutionName: 'Caixa Econômica Federal' }],
    ['2026-05', '2026-06'],
    { baseDir });

  assert.equal(r.ok, true);
  assert.deepEqual(r.skipped, ['Caixa_Economica_Federal/item-arc/2026-05']);
  assert.deepEqual(r.extracted, ['Caixa_Economica_Federal/item-arc/2026-06']);
  assert.equal(fs.existsSync(path.join(baseDir, 'Caixa_Econômica_Federal')), false);
});

test('runOpenFinanceExtract: mais de uma pasta para o itemId8 mantém a regra derivada', async t => {
  const { baseDir, extract } = _archivalExtract(
    t, 'so-investimentos-ambiguo', _investmentsOnlyRequest());
  for (const nome of ['Pasta_A', 'Pasta_B']) {
    const dir = path.join(baseDir, nome, 'item-inv', '2026-09');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.complete'), '2026-09-30T00:00:00.000Z\n');
  }

  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-inv', institutionName: 'Toro Investimentos' }],
    ['2026-09'],
    { baseDir });

  assert.equal(r.ok, true);
  assert.deepEqual(r.extracted, ['MeuPluggy/item-inv/2026-09']);
  assert.deepEqual(r.skipped, []);
});

// `--force` existe pra re-buscar o que falhou, não pra reescrever história.
// `/accounts` e `/investments` da Pluggy só respondem o estado ATUAL: gravar a
// resposta de hoje na pasta de um mês passado apaga o snapshot daquele mês pra
// sempre. Regressão observada (04/08/2026): um `force-sync` reescreveu 2026-05/06/07
// dos cinco bancos com o payload de agosto.
function _archivalExtract(t, name, requestImpl) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), `actualplus-${name}-`));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  withPluggyApiConfig();
  return { baseDir, extract: freshExtract(requestImpl) };
}

function _archivalRequest(transactions = []) {
  return async url => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-archive')) {
      return { status: 200, body: { id: 'item-archive', connector: { name: 'MeuPluggy' } } };
    }
    if (url.includes('/accounts?itemId=item-archive')) {
      return { status: 200, body: { results: [{ id: 'acct-1', name: 'Banco Arquivo', type: 'BANK' }] } };
    }
    if (url.includes('/transactions?')) {
      return { status: 200, body: { results: transactions, total: transactions.length } };
    }
    if (url.includes('/identity?')) return { status: 404, body: {} };
    if (url.includes('/investments?itemId=item-archive')) {
      return { status: 200, body: { results: [{ id: 'nova-posicao', balance: 999 }] } };
    }
    throw new Error(`chamada inesperada: ${url}`);
  };
}

test('runOpenFinanceExtract com force preserva snapshot point-in-time de mês passado', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'force-preserva', _archivalRequest());
  const monthDir = path.join(baseDir, 'Banco_Arquivo', 'item-arc', '2026-05');
  fs.mkdirSync(monthDir, { recursive: true });
  const snapshotOriginal = JSON.stringify({ results: [{ id: 'acct-1', balance: 42 }] }, null, 2);
  const investOriginal   = JSON.stringify({ results: [{ id: 'posicao-de-maio', balance: 7 }] }, null, 2);
  fs.writeFileSync(path.join(monthDir, 'accounts.json'), snapshotOriginal);
  fs.writeFileSync(path.join(monthDir, 'investments.json'), investOriginal);

  await extract.runOpenFinanceExtract(
    [{ id: 'item-archive', institutionName: 'Banco Arquivo' }],
    ['2026-05'],
    { baseDir, force: true },
  );

  assert.equal(fs.readFileSync(path.join(monthDir, 'accounts.json'), 'utf8'), snapshotOriginal);
  assert.equal(fs.readFileSync(path.join(monthDir, 'investments.json'), 'utf8'), investOriginal);
});

test('runOpenFinanceExtract com force ainda re-busca transactions do mês passado', async t => {
  const { baseDir, extract } = _archivalExtract(
    t,
    'force-transactions',
    _archivalRequest([{ id: 'txn-nova', amount: 10, date: '2026-05-15T00:00:00.000Z' }]),
  );
  const monthDir = path.join(baseDir, 'Banco_Arquivo', 'item-arc', '2026-05');
  fs.mkdirSync(monthDir, { recursive: true });
  fs.writeFileSync(path.join(monthDir, 'accounts.json'), JSON.stringify({ results: [] }));
  fs.writeFileSync(path.join(monthDir, 'transactions_Banco_Arquivo.json'), '[]');

  await extract.runOpenFinanceExtract(
    [{ id: 'item-archive', institutionName: 'Banco Arquivo' }],
    ['2026-05'],
    { baseDir, force: true },
  );

  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(monthDir, 'transactions_Banco_Arquivo.json'), 'utf8')),
    [{ id: 'txn-nova', amount: 10, date: '2026-05-15T00:00:00.000Z' }],
  );
});

test('runOpenFinanceExtract grava snapshot em pasta de mês ainda inexistente', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'backfill-novo', _archivalRequest());

  await extract.runOpenFinanceExtract(
    [{ id: 'item-archive', institutionName: 'Banco Arquivo' }],
    ['2026-05'],
    { baseDir, force: true },
  );

  const monthDir = path.join(baseDir, 'Banco_Arquivo', 'item-arc', '2026-05');
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(monthDir, 'investments.json'), 'utf8')).results,
    [{ id: 'nova-posicao', balance: 999 }],
  );
});

// ─── I4: marker .complete — falha parcial re-tenta, não some em silêncio ─────
// Antes: mês com failed[] nunca era re-tentado (pasta não-vazia = pulado),
// ninguém era alertado, e identity/investments falhavam warn-only sem nem
// entrar em failed[]. Agora: marker .complete por mês completo; sem marker a
// janela seguinte re-tenta (snapshots write-once preservados).

function _markerRequest({ failTransactions = false, failInvestments = false } = {}) {
  return async url => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-marker')) {
      return { status: 200, body: { id: 'item-marker', connector: { name: 'MeuPluggy' } } };
    }
    if (url.includes('/accounts?itemId=item-marker')) {
      return { status: 200, body: { results: [{ id: 'acct-1', name: 'Banco Marker', type: 'BANK' }] } };
    }
    if (url.includes('/transactions?')) {
      if (failTransactions) return { status: 500, body: { message: 'boom' } };
      return { status: 200, body: { results: [{ id: 'txn-1', amount: 10, date: '2026-05-15T00:00:00.000Z' }], total: 1 } };
    }
    if (url.includes('/identity?')) return { status: 404, body: {} };
    if (url.includes('/investments?itemId=item-marker')) {
      if (failInvestments) return { status: 500, body: { message: 'boom' } };
      return { status: 200, body: { results: [] } };
    }
    throw new Error(`chamada inesperada: ${url}`);
  };
}

test('runOpenFinanceExtract: falha em transações falha o mês sem marker .complete', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'marker-falha', _markerRequest({ failTransactions: true }));
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-marker', institutionName: 'Banco Marker' }],
    ['2026-05'],
    { baseDir },
  );
  assert.deepEqual(r.failed, ['Banco_Marker/item-mar/2026-05']);
  assert.deepEqual(r.extracted, []);
  const monthDir = path.join(baseDir, 'Banco_Marker', 'item-mar', '2026-05');
  assert.equal(fs.existsSync(path.join(monthDir, '.complete')), false,
    'mês parcialmente falhado não pode carimbar .complete — a re-tentativa depende disso');
});

test('runOpenFinanceExtract: mês sem marker é re-tentado sem force', async t => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-marker-retry-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  withPluggyApiConfig();

  const failing = freshExtract(_markerRequest({ failTransactions: true }));
  const r1 = await failing.runOpenFinanceExtract(
    [{ id: 'item-marker', institutionName: 'Banco Marker' }], ['2026-05'], { baseDir });
  assert.equal(r1.failed.length, 1, 'primeira chamada falha');

  // API recuperada: sem force e sem marker → re-tenta, não pula
  const recovered = freshExtract(_markerRequest());
  const r2 = await recovered.runOpenFinanceExtract(
    [{ id: 'item-marker', institutionName: 'Banco Marker' }], ['2026-05'], { baseDir });
  assert.deepEqual(r2.extracted, ['Banco_Marker/item-mar/2026-05']);
  assert.deepEqual(r2.skipped, []);
  const monthDir = path.join(baseDir, 'Banco_Marker', 'item-mar', '2026-05');
  assert.ok(fs.existsSync(path.join(monthDir, '.complete')));
});

test('runOpenFinanceExtract: mês completo grava .complete e a 2ª chamada pula', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'marker-completo', _markerRequest());
  const r1 = await extract.runOpenFinanceExtract(
    [{ id: 'item-marker', institutionName: 'Banco Marker' }], ['2026-05'], { baseDir });
  assert.deepEqual(r1.extracted, ['Banco_Marker/item-mar/2026-05']);
  const monthDir = path.join(baseDir, 'Banco_Marker', 'item-mar', '2026-05');
  assert.ok(fs.existsSync(path.join(monthDir, '.complete')));

  const r2 = await extract.runOpenFinanceExtract(
    [{ id: 'item-marker', institutionName: 'Banco Marker' }], ['2026-05'], { baseDir });
  assert.deepEqual(r2.skipped, ['Banco_Marker/item-mar/2026-05']);
  assert.deepEqual(r2.extracted, []);
});

test('runOpenFinanceExtract: falha não-404 em investments falha o mês (antes era warn-only)', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'marker-invest', _markerRequest({ failInvestments: true }));
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-marker', institutionName: 'Banco Marker' }], ['2026-05'], { baseDir });
  assert.deepEqual(r.failed, ['Banco_Marker/item-mar/2026-05']);
  const monthDir = path.join(baseDir, 'Banco_Marker', 'item-mar', '2026-05');
  assert.equal(fs.existsSync(path.join(monthDir, '.complete')), false);
  assert.equal(fs.existsSync(path.join(monthDir, 'investments.json')), false,
    'snapshot não gravado — a re-tentativa re-busca');
});

// ─── M13: colisão de rótulo — duas contas com nome E subtype iguais ──────────
// Sem o sufixo, a segunda conta sobrescrevia em silêncio o transactions_*.json
// da primeira (mesmo nome, mesmo subtype, mesmo item). Caso extremo: duas
// CHECKING_ACCOUNT com o mesmo nome — só o ID da conta diferencia os arquivos.
function _collisionRequest() {
  return async url => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-caixa1234')) {
      return { status: 200, body: { id: 'item-caixa1234', connector: { name: 'CAIXA' } } };
    }
    if (url.includes('/accounts?itemId=item-caixa1234')) {
      return { status: 200, body: { results: [
        { id: 'acct-aaaa1111', name: 'CAIXA', type: 'BANK', subtype: 'CHECKING_ACCOUNT' },
        { id: 'acct-bbbb2222', name: 'CAIXA', type: 'BANK', subtype: 'CHECKING_ACCOUNT' },
      ] } };
    }
    if (url.includes('/transactions?accountId=acct-aaaa1111')) {
      return { status: 200, body: { results: [{ id: 'txn-a', amount: 10, date: '2026-05-10T00:00:00.000Z' }], total: 1 } };
    }
    if (url.includes('/transactions?accountId=acct-bbbb2222')) {
      return { status: 200, body: { results: [{ id: 'txn-b', amount: 20, date: '2026-05-11T00:00:00.000Z' }], total: 1 } };
    }
    if (url.includes('/identity?')) return { status: 404, body: {} };
    if (url.includes('/investments?itemId=item-caixa1234')) return { status: 404, body: {} };
    throw new Error(`chamada inesperada: ${url}`);
  };
}

test('runOpenFinanceExtract: colisão de rótulo sufixa a 2ª conta com o ID, sem sobrescrever a 1ª', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'colisao', _collisionRequest());
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-caixa1234', institutionName: 'CAIXA' }],
    ['2026-05'],
    { baseDir },
  );
  assert.equal(r.ok, true);
  const monthDir = path.join(baseDir, 'CAIXA', 'item-cai', '2026-05');
  const first = JSON.parse(fs.readFileSync(path.join(monthDir, 'transactions_CAIXA_CC.json'), 'utf8'));
  const second = JSON.parse(fs.readFileSync(path.join(monthDir, 'transactions_CAIXA_CC_bbbb2222.json'), 'utf8'));
  assert.deepEqual(first, [{ id: 'txn-a', amount: 10, date: '2026-05-10T00:00:00.000Z' }]);
  assert.deepEqual(second, [{ id: 'txn-b', amount: 20, date: '2026-05-11T00:00:00.000Z' }]);
});

// ─── v2 /v2/transactions: cursor, nomes de parâmetro e paradas ────────────────
//
// A v1 (`/transactions`, `page`/`pageSize`, `{results,total}`) está DEPRECADA e
// devolve 410 ENDPOINT_DEPRECATED — a virada é por CHAVE e gradual, então ela
// ainda respondia 200 nesta instalação enquanto morria em outras. O caminho foi
// aprendido do provider do Securo (securo-finance/securo, PR #277), mas cada
// detalhe abaixo veio de requisição real contra a API, e três deles quebrariam
// a migração se tivessem sido copiados de olhos fechados.

test('_extractAfter: `next` é query string RELATIVA, não URL', () => {
  // Medido em produção: `?accountId=…&after=MjAyNS0xMi0xMFQ…%3D%3D`.
  // `new URL(next)` estoura com `Invalid URL` nessa string — o `_extract_after`
  // do Securo só escapa porque `urlparse` do Python aceita query solta.
  const { _extractAfter } = require('../pluggy/extract.js');
  assert.equal(
    _extractAfter('?accountId=abc&after=MjAyNS0xMi0xMFQxNTo1MzoxNy45MjJa'),
    'MjAyNS0xMi0xMFQxNTo1MzoxNy45MjJa');
});

test('_extractAfter: aceita URL absoluta também, caso a Pluggy mude de forma', () => {
  const { _extractAfter } = require('../pluggy/extract.js');
  assert.equal(_extractAfter('https://api.pluggy.ai/v2/transactions?accountId=abc&after=cur123'), 'cur123');
});

test('_extractAfter: decodifica o cursor percent-encoded', () => {
  // O cursor vem base64 com padding `=`, que viaja como %3D dentro do `next`.
  // Sem decodificar, o valor remandado não bate e a paginação quebra.
  const { _extractAfter } = require('../pluggy/extract.js');
  assert.equal(_extractAfter('?after=YWJjZA%3D%3D'), 'YWJjZA==');
});

test('_extractAfter: valor ausente, vazio ou malformado devolve null (nunca gira)', () => {
  const { _extractAfter } = require('../pluggy/extract.js');
  for (const entrada of [null, undefined, '', '?accountId=abc', 'lixo-sem-query', 42, {}]) {
    assert.equal(_extractAfter(/** @type {any} */ (entrada)), null, `entrada: ${JSON.stringify(entrada)}`);
  }
});

/** Mock que registra cada URL chamada, para asserção sobre a requisição. */
function _spyRequest(paginas) {
  const urls = [];
  const impl = async url => {
    urls.push(url);
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-v2')) return { status: 200, body: { id: 'item-v2', connector: { name: 'MeuPluggy' } } };
    if (url.includes('/accounts?itemId=item-v2')) {
      return { status: 200, body: { results: [{ id: 'acct-1', name: 'Banco V2', type: 'BANK' }] } };
    }
    if (url.includes('/transactions?')) {
      const after = new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('after');
      const pagina = paginas.find(p => (p.after ?? null) === after);
      if (!pagina) throw new Error(`página inesperada para after=${after}`);
      return { status: 200, body: { results: pagina.results, next: pagina.next } };
    }
    if (url.includes('/identity?')) return { status: 404, body: {} };
    if (url.includes('/investments?')) return { status: 404, body: {} };
    throw new Error(`chamada inesperada: ${url}`);
  };
  return { urls, impl };
}

const _txn = (id, dia) => ({ id, amount: 1, date: `2026-05-${dia}T00:00:00.000Z` });

test('chama /v2/transactions com dateFrom/dateTo — e sem pageSize nem page', async t => {
  // Os três erros que a API devolve para quem copia a v1:
  //   pageSize → 400 `property pageSize should not exist`
  //   from/to  → 400 `property from should not exist`
  // Os nomes certos são dateFrom/dateTo, e a página é dimensionada pela Pluggy.
  const { urls, impl } = _spyRequest([{ after: null, results: [_txn('t1', '10')], next: null }]);
  const { baseDir, extract } = _archivalExtract(t, 'v2-params', impl);
  await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'], { baseDir });

  const txnUrl = urls.find(u => u.includes('transactions?'));
  assert.ok(txnUrl, 'nenhuma chamada de transações');
  assert.match(txnUrl, /\/v2\/transactions\?/, 'tem de ser a v2 — a v1 devolve 410 por chave');
  const qs = new URLSearchParams(txnUrl.slice(txnUrl.indexOf('?') + 1));
  assert.equal(qs.get('dateFrom'), '2026-05-01');
  assert.equal(qs.get('dateTo'), '2026-05-31');
  assert.equal(qs.get('pageSize'), null, 'pageSize na v2 é 400');
  assert.equal(qs.get('page'), null, 'page não existe na v2');
  assert.equal(qs.get('from'), null, 'from/to na v2 é 400');
});

test('segue o cursor por várias páginas e junta tudo', async t => {
  // A v2 não devolve `total`, que era a condição de parada da v1. Mantê-la faria
  // a busca sair depois da primeira página e truncar o arquivo SEM erro nenhum.
  const { urls, impl } = _spyRequest([
    { after: null,   results: [_txn('t1', '10')], next: '?accountId=acct-1&after=cur1' },
    { after: 'cur1', results: [_txn('t2', '11')], next: '?accountId=acct-1&after=cur2' },
    { after: 'cur2', results: [_txn('t3', '12')], next: null },
  ]);
  const { baseDir, extract } = _archivalExtract(t, 'v2-cursor', impl);
  await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'], { baseDir });

  const gravadas = JSON.parse(fs.readFileSync(
    path.join(baseDir, 'Banco_V2', 'item-v2', '2026-05', 'transactions_Banco_V2.json'), 'utf8'));
  assert.deepEqual(gravadas.map(t2 => t2.id), ['t1', 't2', 't3']);
  assert.equal(urls.filter(u => u.includes('transactions?')).length, 3);
});

const _mesDir = (baseDir, mes = '2026-05') => path.join(baseDir, 'Banco_V2', 'item-v2', mes);

async function _extraiMes(t, nome, paginas, opts = {}) {
  const { urls, impl } = _spyRequest(paginas);
  const { baseDir, extract } = _archivalExtract(t, nome, impl);
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'], { baseDir, ...opts });
  return { urls, baseDir, r, marker: fs.existsSync(path.join(_mesDir(baseDir), '.complete')) };
}

test('cursor repetido falha o mês: sem .complete, para de buscar', async t => {
  const { urls, r, marker } = await _extraiMes(t, 'v2-cursor-preso', [
    { after: null,   results: [_txn('t1', '10')], next: '?after=cur1' },
    { after: 'cur1', results: [_txn('t2', '11')], next: '?after=cur1' },
  ]);
  assert.equal(urls.filter(u => u.includes('transactions?')).length, 2);
  assert.equal(marker, false);
  assert.deepEqual(r.failed, ['Banco_V2/item-v2/2026-05']);
});

test('ciclo de cursores A→B→A falha o mês', async t => {
  const { urls, marker } = await _extraiMes(t, 'v2-ciclo', [
    { after: null, results: [_txn('t1', '10')], next: '?after=a' },
    { after: 'a',  results: [_txn('t2', '11')], next: '?after=b' },
    { after: 'b',  results: [_txn('t3', '12')], next: '?after=a' },
  ]);
  assert.equal(urls.filter(u => u.includes('transactions?')).length, 3);
  assert.equal(marker, false);
});

test('página vazia com cursor novo não gira sem limite: falha o mês', async t => {
  const paginas = [{ after: null, results: [_txn('t1', '10')], next: '?after=c0' }];
  for (let i = 0; i < 20; i++) paginas.push({ after: `c${i}`, results: [], next: `?after=c${i + 1}` });
  const { urls, marker, r } = await _extraiMes(t, 'v2-pagina-vazia', paginas);
  assert.ok(urls.filter(u => u.includes('transactions?')).length <= 6, 'limite de páginas vazias');
  assert.equal(marker, false);
  assert.equal(r.ok, false);
});

test('página vazia com cursor novo seguida de dados é aceita', async t => {
  const { marker, baseDir } = await _extraiMes(t, 'v2-vazia-depois-dados', [
    { after: null, results: [], next: '?after=c1' },
    { after: 'c1', results: [_txn('t1', '10')], next: null },
  ]);
  assert.equal(marker, true);
  const gravadas = JSON.parse(fs.readFileSync(
    path.join(_mesDir(baseDir), 'transactions_Banco_V2.json'), 'utf8'));
  assert.deepEqual(gravadas.map(x => x.id), ['t1']);
});

test('`next` não vazio sem `after` falha o mês', async t => {
  for (const next of ['?accountId=acct-1', 'lixo', 42]) {
    const { marker, r } = await _extraiMes(t, `v2-next-ruim-${String(next).length}`, [
      { after: null, results: [_txn('t1', '10')], next },
    ]);
    assert.equal(marker, false, `next=${JSON.stringify(next)}`);
    assert.equal(r.ok, false);
  }
});

test('`results` que não é array falha o mês', async t => {
  const { marker, r } = await _extraiMes(t, 'v2-results-ruim', [
    { after: null, results: { id: 't1' }, next: null },
  ]);
  assert.equal(marker, false);
  assert.equal(r.ok, false);
});

test('resposta nula (404) falha o mês sem .complete', async t => {
  const { impl } = _spyRequest([]);
  const via404 = async (/** @type {any} */ url, /** @type {any[]} */ ...resto) =>
    url.includes('/transactions?') ? { status: 404, body: {} } : /** @type {any} */ (impl)(url, ...resto);
  const { baseDir, extract } = _archivalExtract(t, 'v2-404', via404);
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'], { baseDir });
  assert.equal(fs.existsSync(path.join(_mesDir(baseDir), '.complete')), false);
  assert.equal(r.ok, false);
});

test('fim normal: `next` ausente, vazio ou nulo fecha o mês como completo', async t => {
  for (const next of [undefined, '', null]) {
    const { marker, baseDir } = await _extraiMes(t, `v2-fim-${String(next)}`, [
      { after: null, results: [_txn('t1', '10')], next },
    ]);
    assert.equal(marker, true, `next=${JSON.stringify(next)}`);
    assert.equal(fs.existsSync(path.join(_mesDir(baseDir), 'transactions_Banco_V2.json')), true);
  }
});

test('mês vazio `{results: [], next: null}` é completo', async t => {
  const { marker, r } = await _extraiMes(t, 'v2-mes-vazio', [
    { after: null, results: [], next: null },
  ]);
  assert.equal(marker, true);
  assert.equal(r.ok, true);
});

// ─── Backfill: transactionsOnly ──────────────────────────────────────────────

test('backfill não grava accounts/investments/identity num mês histórico', async t => {
  // `/accounts` e `/investments` respondem SEMPRE o estado atual. Numa pasta de
  // 2025 recém-criada não há snapshot anterior para o write-once proteger — a
  // foto de hoje entraria carimbada como a daquele mês. Arquivar não é falsificar.
  const { impl } = _spyRequest([{ after: null, results: [_txn('t1', '10')], next: null }]);
  const { baseDir, extract } = _archivalExtract(t, 'backfill-sem-snapshot', impl);
  await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'],
    { baseDir, transactionsOnly: true });

  const monthDir = path.join(baseDir, 'Banco_V2', 'item-v2', '2026-05');
  const arquivos = fs.readdirSync(monthDir).sort();
  assert.deepEqual(arquivos.filter(f => f.endsWith('.json')), ['transactions_Banco_V2.json']);
  assert.equal(fs.existsSync(path.join(monthDir, 'accounts.json')), false);
  assert.equal(fs.existsSync(path.join(monthDir, 'investments.json')), false);
  assert.equal(fs.existsSync(path.join(monthDir, 'identity.json')), false);
});

test('o marcador .complete do backfill declara o modo', async t => {
  // Sem esta linha, `.complete` numa pasta de backfill afirmaria que ela é um
  // mês inteiro capturado — e ela não tem accounts, identity nem investments.
  const { impl } = _spyRequest([{ after: null, results: [_txn('t1', '10')], next: null }]);
  const { baseDir, extract } = _archivalExtract(t, 'backfill-marker', impl);
  await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'],
    { baseDir, transactionsOnly: true });

  const marker = fs.readFileSync(
    path.join(baseDir, 'Banco_V2', 'item-v2', '2026-05', '.complete'), 'utf8');
  assert.match(marker, /mode=transactions-only/);
});

test('backfill: mês sem movimento nenhum não vira pasta', async t => {
  // Varrendo 24 meses para trás, todo mês anterior à conexão devolve zero em
  // TODAS as contas. Criar a pasta assim mesmo encheria o arquivo de dezenas de
  // diretórios com `[]` dentro, e "pasta ausente" passaria a ter dois sentidos.
  const { impl } = _spyRequest([{ after: null, results: [], next: null }]);
  const { baseDir, extract } = _archivalExtract(t, 'backfill-mes-vazio', impl);
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'],
    { baseDir, transactionsOnly: true });

  assert.equal(fs.existsSync(path.join(baseDir, 'Banco_V2', 'item-v2', '2026-05')), false);
  assert.deepEqual(r.extracted, []);
  assert.deepEqual(r.skipped, ['Banco_V2/item-v2/2026-05']);
  assert.equal(r.ok, true, 'mês sem movimento não é falha');
});

test('tick normal: mês sem movimento AINDA vira pasta com []', async t => {
  // O recorte acima vale só para o backfill. No mês recente, um `[]` é o
  // registro de que se olhou e não havia nada.
  const { impl } = _spyRequest([{ after: null, results: [], next: null }]);
  const { baseDir, extract } = _archivalExtract(t, 'tick-mes-vazio', impl);
  await extract.runOpenFinanceExtract(
    [{ id: 'item-v2', institutionName: 'Banco V2' }], ['2026-05'], { baseDir });

  const monthDir = path.join(baseDir, 'Banco_V2', 'item-v2', '2026-05');
  assert.equal(fs.existsSync(path.join(monthDir, 'accounts.json')), true);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(monthDir, 'transactions_Banco_V2.json'), 'utf8')), []);
});

// ─── /accounts fora do ar: só o mês sem `.complete` é falha ──────────────────

function _accountsDownRequest() {
  return async url => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-down')) {
      return { status: 200, body: { id: 'item-down', connector: { name: 'MeuPluggy' } } };
    }
    if (url.includes('/accounts?itemId=item-down')) return { status: 504, body: { message: 'timeout' } };
    throw new Error(`chamada inesperada: ${url}`);
  };
}

function _completeMonth(baseDir, institution, month) {
  const dir = path.join(baseDir, institution, 'item-dow', month);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.complete'), new Date().toISOString() + '\n');
}

test('/accounts 504 com o mês completo no disco: não é falha', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'accounts-504', _accountsDownRequest());
  _completeMonth(baseDir, 'Banco_Down', '2026-04');
  _completeMonth(baseDir, 'Banco_Down', '2026-05');
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-down', institutionName: 'Banco Down' }], ['2026-04', '2026-05'], { baseDir });
  assert.equal(r.ok, true);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.skipped, ['Banco_Down/item-dow/2026-04', 'Banco_Down/item-dow/2026-05']);
});

test('/accounts 504: só o mês sem .complete falha, e o aviso nomeia banco e mês', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'accounts-504-parcial', _accountsDownRequest());
  _completeMonth(baseDir, 'Banco_Down', '2026-04');
  const r = await extract.runOpenFinanceExtract(
    [{ id: 'item-down', institutionName: 'Banco Down' }], ['2026-04', '2026-05'], { baseDir });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failures, [{ key: 'item-down', bank: 'Banco Down', month: '2026-05' }]);
  assert.deepEqual(r.skipped, ['Banco_Down/item-dow/2026-04']);
});

test('/accounts 504 sem nome utilizável: acha a pasta pelo itemId no disco', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'accounts-504-disco', _accountsDownRequest());
  _completeMonth(baseDir, 'Banco_Down', '2026-05');
  const r = await extract.runOpenFinanceExtract(['item-down'], ['2026-05'], { baseDir });
  assert.equal(r.ok, true);
  assert.deepEqual(r.skipped, ['Banco_Down/item-dow/2026-05']);
});

test('/accounts 504 sem como identificar a pasta: segue como falha', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'accounts-504-sem-pasta', _accountsDownRequest());
  _completeMonth(baseDir, 'Outro_Banco', '2026-05');
  fs.renameSync(path.join(baseDir, 'Outro_Banco', 'item-dow'), path.join(baseDir, 'Outro_Banco', 'zzzzzzzz'));
  const r = await extract.runOpenFinanceExtract(['item-down'], ['2026-05'], { baseDir });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failed, ['item-down/2026-05']);
  assert.equal(r.failures.length, 1);
  assert.doesNotMatch(r.failures[0].bank, /item-down/);
});

for (const [nome, resposta, apiOutage] of [
  ['504', async () => ({ status: 504, body: {} }), true],
  ['rede', async () => { throw new Error('ECONNRESET'); }, true],
  ['401', async () => ({ status: 401, body: {} }), false],
]) {
  test(`runOpenFinanceExtract: /auth ${nome} devolve apiOutage=${apiOutage} e nenhuma falha de mês`, async () => {
    withPluggyApiConfig();
    const extract = freshExtract(resposta);
    const r = await extract.runOpenFinanceExtract(['item-abc12345'], MES, { dryRun: true });
    assert.equal(r.ok, false);
    assert.equal(r.apiOutage, apiOutage);
    assert.equal(r.failures, undefined);
  });
}

// ─── /items/{id} fora do ar: a conexão não conferida não recupera ────────────

function _twoItemsRequest(itemBStatus) {
  return async url => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-ok')) return { status: 200, body: { id: 'item-ok', connector: { name: 'MeuPluggy' } } };
    if (url.includes('/items/item-b')) {
      if (itemBStatus === 'rede') throw new Error('ECONNRESET');
      return { status: itemBStatus, body: {} };
    }
    if (url.includes('/accounts?itemId=item-ok')) {
      return { status: 200, body: { results: [{ id: 'acct-ok', name: 'Banco Ok', type: 'BANK' }] } };
    }
    if (url.includes('/transactions?')) return { status: 200, body: { results: [] } };
    if (url.includes('/identity?')) return { status: 404, body: {} };
    if (url.includes('/investments?')) return { status: 404, body: {} };
    throw new Error(`chamada inesperada: ${url}`);
  };
}

const _TWO_ITEMS = [
  { id: 'item-ok', institutionName: 'Banco Ok' },
  { id: 'item-b', institutionName: 'Banco B' },
];

for (const status of [504, 'rede']) {
  test(`/items ${status} num item e outro ok: o falho registra o mês, só o ok é conferido`, async t => {
    const { baseDir, extract } = _archivalExtract(t, 'items-falha', _twoItemsRequest(status));
    const r = await extract.runOpenFinanceExtract(_TWO_ITEMS, ['2026-05'], { baseDir });
    assert.equal(r.ok, false);
    assert.deepEqual(r.failures, [{ key: 'item-b', bank: 'Banco B', month: '2026-05' }]);
    assert.deepEqual(r.checked, ['item-ok']);
    assert.deepEqual(r.known, ['item-ok', 'item-b']);
  });
}

test('/items 504 com o mês completo no disco: sem falha nova, mas a conexão não é conferida', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'items-completo', _twoItemsRequest(504));
  const dir = path.join(baseDir, 'Banco_B', 'item-b', '2026-05');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.complete'), 'x\n');
  const r = await extract.runOpenFinanceExtract(_TWO_ITEMS, ['2026-05'], { baseDir });
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.checked, ['item-ok']);
});

test('/items 504 em item sem nome persistido: o aviso usa "Open Finance"', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'items-sem-nome', _twoItemsRequest(504));
  const r = await extract.runOpenFinanceExtract(['item-b'], ['2026-05'], { baseDir });
  assert.deepEqual(r.failures, [{ key: 'item-b', bank: 'Open Finance', month: '2026-05' }]);
  assert.deepEqual(r.checked, []);
});

test('/items 401: não é queda da API, mas a conexão também não é conferida', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'items-401', _twoItemsRequest(401));
  const r = await extract.runOpenFinanceExtract(_TWO_ITEMS, ['2026-05'], { baseDir });
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.checked, ['item-ok']);
});

test('todos os itens com /items 504: nada é conferido', async t => {
  const { baseDir, extract } = _archivalExtract(t, 'items-todos', async url => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    return { status: 504, body: {} };
  });
  const r = await extract.runOpenFinanceExtract(_TWO_ITEMS, ['2026-05'], { baseDir });
  assert.deepEqual(r.checked, []);
  assert.equal(r.failures.length, 2);
});

test('runOpenFinanceExtract: apelido gravado não muda a pasta derivada nem reextrai mês completo', async t => {
  const utils = require('../lib/utils.js');
  const { resolvePluggyItems } = require('../pluggy/items.js');
  const { baseDir, extract } = _archivalExtract(t, 'apelido-pasta', _archivalRequest());
  const anterior = utils.loadState();
  utils.saveState({
    pluggyItemsCatalog: { items: [{ id: 'item-archive', institutionName: 'Banco Arquivo' }],
      discoveredAt: '2026-12-01T00:00:00.000Z' },
    pluggyConexoes: {
      'item-archive': { institutionName: 'Banco Arquivo', alias: 'Apelido da extração',
        accounts: [], connectorId: 619, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  t.after(() => utils.saveState({
    pluggyItemsCatalog: anterior.pluggyItemsCatalog ?? null,
    pluggyConexoes: anterior.pluggyConexoes ?? {},
  }));
  withPluggyApiConfig({ itemIds: [] });
  const itens = resolvePluggyItems();
  assert.equal(itens.find(i => i.id === 'item-archive').institutionName, 'Banco Arquivo');

  const monthDir = path.join(baseDir, 'Banco_Arquivo', 'item-arc', '2026-05');
  fs.mkdirSync(monthDir, { recursive: true });
  fs.writeFileSync(path.join(monthDir, '.complete'), JSON.stringify({ backfill: false }));

  const r = await extract.runOpenFinanceExtract(itens, ['2026-05'], { baseDir });
  assert.deepEqual(r.skipped, ['Banco_Arquivo/item-arc/2026-05']);
  assert.deepEqual(r.extracted, []);
  assert.equal(fs.existsSync(path.join(baseDir, 'Apelido_da_extração')), false);
  assert.ok(fs.existsSync(path.join(monthDir, '.complete')));
});

test('runOpenFinanceExtract: nome derivado pela identidade não muda a pasta do item sem contas', async t => {
  const utils = require('../lib/utils.js');
  const { resolvePluggyItems } = require('../pluggy/items.js');
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-identidade-pasta-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const anterior = utils.loadState();
  t.after(() => utils.saveState({
    pluggyItemsCatalog: anterior.pluggyItemsCatalog ?? null,
    pluggyConexoes: anterior.pluggyConexoes ?? {},
  }));
  utils.saveState({
    pluggyItemsCatalog: { items: [{ id: 'item-inv12345', institutionName: 'MeuPluggy' }],
      discoveredAt: '2026-12-01T00:00:00.000Z' },
    pluggyConexoes: {
      'item-inv12345': { institutionName: 'MeuPluggy', accounts: [], connectorId: 200,
        bancoIdentidade: 'Toro Investimentos', updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  withPluggyApiConfig({ itemIds: [] });
  const extract = freshExtract(async url => {
    if (url.includes('/auth')) return { status: 200, body: { apiKey: 'fake-key' } };
    if (url.includes('/items/item-inv12345')) {
      return { status: 200, body: { id: 'item-inv12345', connector: { name: 'MeuPluggy' } } };
    }
    if (url.includes('/accounts?itemId=item-inv12345')) return { status: 200, body: { results: [] } };
    if (url.includes('/identity?itemId=item-inv12345')) {
      return { status: 200, body: { financialRelationships: { accounts: [{ compeCode: '352' }] } } };
    }
    if (url.includes('/investments?itemId=item-inv12345')) {
      return { status: 200, body: { results: [{ id: 'inv-1', name: 'Fundo A', balance: 1000 }] } };
    }
    throw new Error(`chamada inesperada: ${url}`);
  });
  const itens = resolvePluggyItems();
  assert.equal(itens.find(i => i.id === 'item-inv12345').institutionName, 'Toro Investimentos');

  const r = await extract.runOpenFinanceExtract(itens, ['2026-09'], { baseDir });
  assert.equal(r.ok, true);
  assert.deepEqual(r.extracted, ['MeuPluggy/item-inv/2026-09']);
  assert.equal(fs.existsSync(path.join(baseDir, 'Toro_Investimentos')), false);
  const mes = path.join(baseDir, 'MeuPluggy', 'item-inv', '2026-09');
  assert.ok(fs.existsSync(path.join(mes, '.complete')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(mes, 'investments.json'), 'utf8')).results.map(p => p.id),
    ['inv-1']);
});
