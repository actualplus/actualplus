'use strict';
require('./_setup');

/**
 * Prova, contra o motor REAL do Actual (não um stub), que a compra criada pela
 * captura do Apple Pay é fundida com a importação bancária do mesmo valor.
 *
 * É o alicerce do recurso: sem a fusão, cada compra apareceria duas vezes — uma
 * pelo lançamento da captura e outra pelo sync do banco. Também prova o outro
 * lado, que motiva a checagem da chegada atrasada: quando a importação bancária
 * chega ANTES da captura, o fuzzy match não roda de novo, e as duas linhas
 * ficam. Quem grava a captura precisa procurar a linha já importada antes.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const api = require('@actual-app/api');

let dir;
let engine;
let accountId;

/** A mesma forma que `actual/captura.js` grava: despesa, não conciliada, sem
 * `imported_id`, favorecido = estabelecimento e nota com a marca Wallet. */
function walletTransaction(overrides = {}) {
  return {
    date: '2026-09-10',
    amount: -123456,
    cleared: false,
    payee_name: 'Padaria do Bairro',
    notes: 'Wallet',
    ...overrides,
  };
}

/** Importação bancária: mesmo valor, data até ±7 dias, com `imported_id`. */
function bankTransaction(overrides = {}) {
  return {
    date: '2026-09-12',
    amount: -123456,
    imported_id: 'pluggy-wallet-1',
    imported_payee: 'PADARIA DO BAIRRO',
    payee_name: 'Padaria do Bairro',
    cleared: true,
    ...overrides,
  };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-captura-fusao-'));
  engine = await api.init({ dataDir: dir });
  await engine.send('create-budget', { budgetName: 'Captura sintética', avoidUpload: true });
  accountId = await api.createAccount({ name: 'Conta sintética' });
});

after(async () => {
  // Motor local, sem rede: fechar o orçamento direto, como fazem os outros
  // testes de motor do repositório. O `shutdown()` do SDK 26.11 sincroniza
  // antes de fechar, e o serviço de agendamentos gravado por esse sync escreve
  // `metadata.json` SEM ser aguardado — a gravação caía no diretório já
  // removido e virava unhandledRejection depois do fim do hook.
  try { await engine?.send('close-budget'); } catch { /* motor de teste */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* diretório temporário */ }
});

async function rows() {
  return api.getTransactions(accountId, '2026-08-01', '2026-10-01');
}

test('captura sem imported_id e importação bancária em ±7 dias viram UMA linha', async () => {
  const [txId] = await api.addTransactions(accountId, [walletTransaction()]);
  assert.ok(txId, 'a captura precisa criar a linha');

  await api.importTransactions(accountId, [bankTransaction()]);

  const result = await rows();
  assert.equal(result.length, 1, 'duas linhas significam duas compras no extrato');
  assert.equal(result[0].amount, -123456);
  assert.equal(result[0].imported_id, 'pluggy-wallet-1', 'a linha fundida recebe o vínculo do banco');
  const payees = await api.getPayees();
  assert.equal(payees.find(p => p.id === result[0].payee)?.name, 'Padaria do Bairro',
    'o favorecido da captura sobrevive à fusão');
  assert.equal(result[0].notes, 'Wallet', 'a nota da captura sobrevive à fusão');
});

test('importação bancária primeiro e captura depois NÃO fundem — as duas linhas ficam', async () => {
  const account = await api.createAccount({ name: 'Conta sintética (atraso)' });
  await api.importTransactions(account, [bankTransaction({ imported_id: 'pluggy-wallet-2' })]);
  await api.addTransactions(account, [walletTransaction({ date: '2026-09-11' })]);

  const result = await api.getTransactions(account, '2026-08-01', '2026-10-01');
  assert.equal(result.length, 2, 'sem checagem prévia, a captura duplicaria a compra já importada');
  assert.equal(result.filter(row => row.imported_id).length, 1);
  assert.equal(result.filter(row => !row.imported_id).length, 1);
});

test('gravarNoActual devolve o UUID gravado e aplica as regras do Actual', async () => {
  const account = await api.createAccount({ name: 'Conta sintética (regras)' });
  const payee = await api.createPayee({ name: 'Loja Curta' });
  const group = await api.createCategoryGroup({ name: 'Grupo sintético' });
  const category = await api.createCategory({ name: 'Mercado sintético', group_id: group });
  const sugerida = await api.createCategory({ name: 'Sugestão sintética', group_id: group });
  await api.createRule({
    stage: 'pre',
    conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'contains', value: 'Loja Completa' }],
    actions: [
      { op: 'set', field: 'payee', value: payee },
      { op: 'set', field: 'category', value: category },
    ],
  });

  const sdk = require('../actual/sdk.js');
  const original = sdk.loadActualAPI;
  // `addTransactions` é o do motor real; só o `sync()` do gravarNoActual é
  // dispensado — o orçamento sintético não tem servidor para sincronizar.
  sdk.loadActualAPI = async () => ({ addTransactions: api.addTransactions, sync: async () => {} });
  try {
    const { gravarNoActual } = require('../daemon/captura.js');
    const compra = /** @type {import('../actual/captura.js').CompraCapturada} */ ({
      origem: 'wallet', id: null, valor: -9187, valorTexto: 'R$ 91,87',
      estabelecimento: 'Loja Completa', cartao: 'Cartão sintético', nome: 'Cliente',
      data: '2026-09-10T12:00:00-03:00', dia: '2026-09-10',
    });
    const txId = await gravarNoActual(account, compra, async () => ({ nota: 'Almoço', categoria: sugerida }));
    assert.match(txId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const result = await api.getTransactions(account, '2026-09-01', '2026-09-30');
    assert.equal(result.length, 1);
    assert.equal(result[0].id, txId, 'o id registrado precisa ser o id que o Actual gravou');
    assert.equal(result[0].payee, payee, 'a regra renomeia o favorecido da captura');
    assert.equal(result[0].category, category, 'a regra define a categoria e prevalece sobre a sugestão');
    assert.equal(result[0].notes, 'Almoço', 'a nota sugerida sobrevive à regra');
    assert.equal(result[0].imported_id, null, 'a captura continua lançamento manual');
  } finally { sdk.loadActualAPI = original; }
});

test('favorecidoPelasRegras roda rules-run do motor real sem gravar', async () => {
  const conta = await api.createAccount({ name: 'Conta sintética (regras-run)' });
  const payee = await api.createPayee({ name: 'Destino Regra' });
  await api.createRule({
    stage: 'pre',
    conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'contains', value: 'Origem Regra' }],
    actions: [{ op: 'set', field: 'payee', value: payee }],
  });
  const sdk = require('../actual/sdk.js');
  const resolvido = await sdk.favorecidoPelasRegras({
    date: 20260910, amount: -1234, imported_payee: 'Origem Regra', account: conta,
  }, engine);
  assert.equal(resolvido, payee, 'a regra define o favorecido antes de a captura ser gravada');

  const semRegra = await sdk.favorecidoPelasRegras({
    date: 20260910, amount: -1234, imported_payee: 'Outra Loja', account: conta,
  }, engine);
  assert.equal(semRegra, null, 'sem regra aplicável, o nome bruto continua valendo');

  const result = await api.getTransactions(conta, '2026-09-01', '2026-09-30');
  assert.equal(result.length, 0, 'a resolução não pode gravar lançamento');
});
