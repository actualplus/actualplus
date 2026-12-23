'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const { createEventosRazaoStore } = require('../actual/eventos-razao-store.js');
const { instrumentarApi } = require('../actual/eventos-razao.js');

const ORCAMENTO = 'orcamento-sintetico';

function criarAmbiente() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventos-razao-api-'));
  const db = openDatabase(path.join(dir, 'a.sqlite'));
  const store = createEventosRazaoStore({ db });
  return { db, store, dir };
}

/** @param {{ update?: (...args: any[]) => any, delete?: (...args: any[]) => any,
 *   add?: (...args: any[]) => any, importar?: (...args: any[]) => any }} [impl] */
function fakeApi(impl = {}) {
  const chamadas = [];
  return {
    chamadas,
    async updateTransaction(...args) {
      chamadas.push({ metodo: 'updateTransaction', args, eventos: arguments.length });
      if (impl.update) return impl.update(...args);
      return [];
    },
    async deleteTransaction(...args) {
      chamadas.push({ metodo: 'deleteTransaction', args });
      if (impl.delete) return impl.delete(...args);
      return [];
    },
    async addTransactions(...args) {
      chamadas.push({ metodo: 'addTransactions', args });
      if (impl.add) return impl.add(...args);
      return 'ok';
    },
    async importTransactions(...args) {
      chamadas.push({ metodo: 'importTransactions', args });
      if (impl.importar) return impl.importar(...args);
      return { added: [], updated: [], errors: [] };
    },
  };
}

test('A01.1 envolve updateTransaction com intenção antes e confirmação depois', async () => {
  const { db, store } = criarAmbiente();
  /** @type {any[] | null} */
  let vistosDurante = null;
  const api = fakeApi({ update: () => { vistosDurante = store.listar({ orcamento: ORCAMENTO }).eventos; } });
  instrumentarApi(api, {
    orcamento: ORCAMENTO,
    store,
    lerAntes: () => ({ amount: 0, category: null, notes: null }),
  });

  await api.updateTransaction('tx-1', { category: 'cat-1', notes: 'editada' });

  assert.ok(vistosDurante);
  assert.equal(vistosDurante.length, 1);
  assert.equal(vistosDurante[0].estado, 'intent');
  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.entidadeId, 'tx-1');
  assert.equal(evento.operacao, 'update');
  assert.deepEqual(evento.camposAlterados, ['category', 'notes']);
  assert.deepEqual(evento.antes, { amount: 0, category: null, notes: null });
  assert.deepEqual(evento.depois, { category: 'cat-1', notes: 'editada' });
  assert.equal(evento.estado, 'committed');
  assert.ok(evento.confirmadoEm);
  db.close();
});

test('deleteTransaction guarda o antes como operação delete', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  instrumentarApi(api, {
    orcamento: ORCAMENTO,
    store,
    lerAntes: () => ({ amount: 1234, category: null, notes: null }),
  });

  await api.deleteTransaction('tx-2');
  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.operacao, 'delete');
  assert.equal(evento.entidadeId, 'tx-2');
  assert.deepEqual(evento.antes, { amount: 1234, category: null, notes: null });
  assert.equal(evento.depois, null);
  assert.equal(evento.estado, 'committed');
  db.close();
});

test('addTransactions registra um evento create por lançamento com a conta de destino', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.addTransactions('conta-1', [
    { date: '2026-06-01', amount: 0, notes: 'a' },
    { date: '2026-06-02', amount: -100, notes: 'b' },
  ]);
  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 2);
  assert.ok(eventos.every(e => e.operacao === 'create' && e.estado === 'committed'));
  assert.deepEqual(eventos.map(e => e.depois.amount), [0, -100]);
  assert.deepEqual(eventos.map(e => e.contaId), ['conta-1', 'conta-1']);
  db.close();
});

test('addTransactions liga a criação ao id devolvido e o update posterior à mesma entidade', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi({ add: () => ['tx-gerado-1', 'tx-gerado-2'] });
  const lancamentos = {
    'tx-gerado-1': { id: 'tx-gerado-1', acct: 'conta-1', amount: 0, notes: 'a' },
    'tx-gerado-2': { id: 'tx-gerado-2', acct: 'conta-1', amount: -100, notes: 'b' },
  };
  instrumentarApi(api, {
    orcamento: ORCAMENTO, store,
    lerAntes: id => (lancamentos[id] ? { ...lancamentos[id] } : null),
  });

  await api.addTransactions('conta-1', [
    { date: '2026-06-01', amount: 0, notes: 'a' },
    { date: '2026-06-02', amount: -100, notes: 'b' },
  ]);
  let eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.deepEqual(eventos.map(e => e.entidadeId), ['tx-gerado-1', 'tx-gerado-2'],
    'a criação aponta para o id gerado pelo SDK, na ordem dos itens');
  assert.ok(eventos.every(e => e.operacao === 'create' && e.estado === 'committed'));

  await api.updateTransaction('tx-gerado-2', { notes: 'editada' });
  eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.deepEqual(eventos.map(e => [e.operacao, e.entidadeId]), [
    ['create', 'tx-gerado-1'],
    ['create', 'tx-gerado-2'],
    ['update', 'tx-gerado-2'],
  ], 'o update posterior cai na mesma entidade da criação');
  db.close();
});

test('addTransactions sem ids que casem com o lote mantém a criação sem vínculo', async () => {
  const { db, store } = criarAmbiente();
  // Retorno ambíguo: um item com subtransações vira vários lançamentos, então
  // o índice não identifica mais o item e nenhum vínculo pode ser presumido.
  const api = fakeApi({ add: () => ['tx-gerado-1'] });
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.addTransactions('conta-1', [
    { date: '2026-06-01', amount: 0, notes: 'a' },
    { date: '2026-06-02', amount: -100, notes: 'b' },
  ]);

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.deepEqual(eventos.map(e => e.entidadeId), [null, null]);
  assert.ok(eventos.every(e => e.estado === 'committed'));
  db.close();
});

test('addTransactions com retorno "ok" confirma a criação sem vínculo', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi(); // SDK 26.12 devolve "ok", sem os ids criados
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.addTransactions('conta-1', [{ date: '2026-06-01', amount: -100, notes: 'b' }]);

  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.entidadeId, null);
  assert.equal(evento.estado, 'committed');
  db.close();
});

test('dryRun não grava evento nem abre cobertura', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  instrumentarApi(api, { orcamento: ORCAMENTO, store, dryRun: () => true });

  await api.updateTransaction('tx-1', { category: 'cat-1' });
  assert.equal(api.chamadas.length, 1);
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 0);
  assert.equal(store.cobertura('razao', ORCAMENTO).estado, 'unavailable');
  db.close();
});

test('A01.3 falha do SDK deixa failed e propaga o erro original', async () => {
  const { db, store } = criarAmbiente();
  const erro = new Error('falha sintética do SDK');
  const api = fakeApi({ update: () => { throw erro; } });
  instrumentarApi(api, { orcamento: ORCAMENTO, store, lerAntes: () => ({ amount: 1 }) });

  await assert.rejects(api.updateTransaction('tx-1', { category: 'cat-1' }), /falha sintética do SDK/);
  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.estado, 'failed');
  assert.equal(evento.confirmadoEm, null);
  db.close();
});

test('A01.3 falha do store não impede nem altera a mutação', async () => {
  const { db, store } = criarAmbiente();
  const quebrado = {
    registrarIntencao() { throw new Error('store fora do ar'); },
    confirmar() { throw new Error('store fora do ar'); },
    marcarFalha() { throw new Error('store fora do ar'); },
  };
  const api = fakeApi({ update: () => 'mutou' });
  instrumentarApi(api, {
    orcamento: ORCAMENTO,
    store: /** @type {any} */ (quebrado),
    lerAntes: () => ({ amount: 1 }),
  });

  assert.equal(await api.updateTransaction('tx-1', { category: 'cat-1' }), 'mutou');
  assert.equal(api.chamadas.length, 1);
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 0);
  db.close();
});

test('A01.3 falha ao confirmar depois do commit não altera o resultado da mutação', async () => {
  const { db, store } = criarAmbiente();
  const parcial = {
    registrarIntencao: store.registrarIntencao,
    confirmar() { throw new Error('falha só na confirmação'); },
    marcarFalha() { throw new Error('falha só na falha'); },
  };
  const api = fakeApi({ update: () => 'mutou' });
  instrumentarApi(api, {
    orcamento: ORCAMENTO,
    store: /** @type {any} */ (parcial),
    lerAntes: () => ({ amount: 1 }),
  });

  assert.equal(await api.updateTransaction('tx-1', { category: 'cat-1' }), 'mutou');
  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.estado, 'intent');
  db.close();
});

test('instrumentar duas vezes não duplica o evento', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  const options = { orcamento: ORCAMENTO, store, lerAntes: () => ({ amount: 1 }) };
  instrumentarApi(api, options);
  instrumentarApi(api, options);

  await api.updateTransaction('tx-1', { category: 'cat-1' });
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 1);
  db.close();
});

test('A01.2 retry com o mesmo id de operação reaproveita o evento', async () => {
  const { db, store } = criarAmbiente();
  let tentativas = 0;
  const api = fakeApi({
    update: () => {
      tentativas += 1;
      if (tentativas === 1) throw new Error('timeout na primeira chamada');
      return 'ok';
    },
  });
  // O id explícito diz "é a mesma operação": a segunda tentativa cai no evento
  // da primeira, mesmo com o "antes" inalterado.
  instrumentarApi(api, {
    orcamento: ORCAMENTO,
    store,
    operacaoId: 'operacao-com-retry',
    lerAntes: () => ({ amount: 1, category: null, notes: null }),
  });

  await assert.rejects(api.updateTransaction('tx-1', { category: 'cat-1' }), /timeout/);
  assert.equal(await api.updateTransaction('tx-1', { category: 'cat-1' }), 'ok');

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 1);
  assert.equal(eventos[0].estado, 'committed');
  assert.ok(eventos[0].confirmadoEm);
  db.close();
});

test('A01.2 retry após sucesso com o mesmo id de operação mantém um evento e o antes original', async () => {
  const { db, store } = criarAmbiente();
  let notas = 'A';
  const api = fakeApi({
    update: (_id, patch) => { notas = patch.notes; return 'ok'; },
  });
  instrumentarApi(api, {
    orcamento: ORCAMENTO,
    store,
    operacaoId: 'operacao-que-ja-aplicou',
    lerAntes: () => ({ notes: notas }),
  });

  await api.updateTransaction('tx-1', { notes: 'B' });
  // A releitura agora devolve B: a chave não pode depender do "antes".
  await api.updateTransaction('tx-1', { notes: 'B' });

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 1, 'retry da mesma operação não duplica o evento');
  assert.deepEqual(eventos[0].antes, { notes: 'A' });
  assert.deepEqual(eventos[0].depois, { notes: 'B' });
  assert.equal(eventos[0].estado, 'committed');
  db.close();
});

test('A01.2 chamadas idênticas sem id de operação são ocorrências distintas', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  instrumentarApi(api, {
    orcamento: ORCAMENTO,
    store,
    lerAntes: () => ({ amount: 1, category: null, notes: null }),
  });

  await api.updateTransaction('tx-1', { category: 'cat-1' });
  await api.updateTransaction('tx-1', { category: 'cat-1' });

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 2, 'conteúdo igual não prova retry');
  assert.ok(eventos.every(e => e.estado === 'committed'));
  assert.notEqual(eventos[0].execucaoId, eventos[1].execucaoId);
  db.close();
});

test('a mesma alteração depois de outra mudança gera evento novo', async () => {
  const { db, store } = criarAmbiente();
  let antes = { amount: 1, category: null, notes: null };
  const api = fakeApi({
    update: (_id, patch) => { antes = { ...antes, ...patch }; return 'ok'; },
  });
  instrumentarApi(api, { orcamento: ORCAMENTO, store, lerAntes: () => ({ ...antes }) });

  await api.updateTransaction('tx-1', { category: 'cat-1' });
  await api.updateTransaction('tx-1', { notes: 'editada' });
  await api.updateTransaction('tx-1', { category: 'cat-1' });

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 3);
  assert.deepEqual(eventos.map(e => e.antes.category), [null, 'cat-1', 'cat-1']);
  assert.deepEqual(eventos.map(e => e.antes.notes), [null, null, 'editada']);
  db.close();
});

test('A→B, B→A, A→B gera três eventos distintos', async () => {
  const { db, store } = criarAmbiente();
  let notas = 'A';
  const api = fakeApi({
    update: (_id, patch) => { notas = patch.notes; return 'ok'; },
  });
  instrumentarApi(api, { orcamento: ORCAMENTO, store, lerAntes: () => ({ notes: notas }) });

  await api.updateTransaction('tx-1', { notes: 'B' });
  await api.updateTransaction('tx-1', { notes: 'A' });
  await api.updateTransaction('tx-1', { notes: 'B' });

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 3, 'a terceira transição tem o mesmo conteúdo da primeira');
  assert.deepEqual(eventos.map(e => e.antes.notes), ['A', 'B', 'A']);
  assert.deepEqual(eventos.map(e => e.depois.notes), ['B', 'A', 'B']);
  assert.equal(new Set(eventos.map(e => e.execucaoId)).size, 3);
  db.close();
});

test('o mesmo item em duas contas gera dois eventos com a conta de destino', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  // O id de operação é o mesmo nas duas chamadas: só a conta muda.
  instrumentarApi(api, { orcamento: ORCAMENTO, store, operacaoId: 'mesma-operacao' });

  const item = { date: '2026-06-01', amount: -100, imported_id: 'banco:1' };
  await api.addTransactions('conta-1', [item]);
  await api.addTransactions('conta-2', [item]);

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 2);
  assert.deepEqual(eventos.map(e => e.contaId), ['conta-1', 'conta-2']);
  db.close();
});

test('lote repetido com o mesmo id de operação não duplica', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  instrumentarApi(api, { orcamento: ORCAMENTO, store, operacaoId: 'lote-com-retry' });

  const itens = [
    { date: '2026-06-01', amount: -100, imported_id: 'banco:1' },
    { date: '2026-06-02', amount: -200 },
  ];
  await api.addTransactions('conta-1', itens);
  await api.addTransactions('conta-1', itens);
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 2);
  db.close();
});

test('lote repetido sem id de operação é uma nova ocorrência', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi();
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  const itens = [
    { date: '2026-06-01', amount: -100, imported_id: 'banco:1' },
    { date: '2026-06-02', amount: -200 },
  ];
  await api.addTransactions('conta-1', itens);
  await api.addTransactions('conta-1', itens);
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 4);

  // Dois itens idênticos no MESMO lote são registros distintos.
  await api.addTransactions('conta-2', [{ amount: -1 }, { amount: -1 }]);
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 6);
  db.close();
});

test('importTransactions com fusão registra update com o depois lido do razão', async () => {
  const { db, store } = criarAmbiente();
  const existente = {
    id: 'tx-existente', acct: 'conta-1', date: 20260601, amount: -100,
    imported_id: 'banco:1', notes: 'Wallet',
  };
  const api = fakeApi({
    // Formato real do SDK 26.12: `updated` é uma lista de ids (strings).
    importar: () => ({ added: [], updated: ['tx-existente'], errors: [] }),
  });
  instrumentarApi(api, {
    orcamento: ORCAMENTO, store,
    lerAntes: id => (id === 'tx-existente' ? { ...existente } : null),
  });

  await api.importTransactions('conta-1', [
    { date: '2026-06-01', amount: -100, imported_id: 'banco:1' },
  ]);

  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.operacao, 'update');
  assert.equal(evento.entidadeId, 'tx-existente');
  assert.equal(evento.contaId, 'conta-1');
  assert.equal(evento.antesDesconhecido, true);
  assert.equal(evento.antes, null);
  assert.deepEqual(evento.depois, existente);
  assert.equal(evento.estado, 'committed');
  db.close();
});

test('importTransactions novo registra create com o depois lido do razão', async () => {
  const { db, store } = criarAmbiente();
  const criado = {
    id: 'tx-novo', acct: 'conta-2', date: 20260602, amount: -50, imported_id: 'banco:2',
  };
  const api = fakeApi({
    // Formato real do SDK 26.12: `added` é uma lista de ids (strings).
    importar: () => ({ added: ['tx-novo'], updated: [], errors: [] }),
  });
  instrumentarApi(api, {
    orcamento: ORCAMENTO, store,
    lerAntes: id => (id === 'tx-novo' ? { ...criado } : null),
  });

  await api.importTransactions('conta-2', [
    { date: '2026-06-02', amount: -50, imported_id: 'banco:2' },
  ]);

  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.operacao, 'create');
  assert.equal(evento.entidadeId, 'tx-novo');
  assert.equal(evento.antesDesconhecido, false);
  assert.equal(evento.antes, null);
  assert.deepEqual(evento.depois, criado);
  db.close();
});

test('importTransactions com resultado ilegível fica como import de desfecho desconhecido', async () => {
  const { db, store } = criarAmbiente();
  // Sem `added`/`updated` não há como saber o que a importação fez.
  const api = fakeApi({ importar: () => ({ errors: [] }) });
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.importTransactions('conta-1', [
    { date: '2026-06-01', amount: -70, financial_id: 'fin:9' },
  ]);

  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.operacao, 'import');
  assert.equal(evento.estado, 'committed');
  assert.equal(evento.contaId, 'conta-1');
  assert.deepEqual(evento.depois, { date: '2026-06-01', amount: -70, financial_id: 'fin:9' });
  db.close();
});

test('reimportação inalterada não confirma alteração', async () => {
  const { db, store } = criarAmbiente();
  // O SDK casa o item com uma linha inalterada/já conciliada e devolve listas
  // vazias: não houve mutação no razão.
  const api = fakeApi({ importar: () => ({ added: [], updated: [], errors: [] }) });
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.importTransactions('conta-1', [
    { date: '2026-06-01', amount: -70, imported_id: 'banco:9' },
  ]);

  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 0,
    'reimportar um extrato inalterado não pode fabricar alteração');
  const registrados = store.listar({ orcamento: ORCAMENTO, incluirIgnorados: true }).eventos;
  assert.equal(registrados.length, 1);
  assert.equal(registrados[0].estado, 'skipped');
  db.close();
});

test('importTransactions com ids em string casa pela ordem quando não há id de importação', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi({
    importar: () => ({ added: ['tx-a', 'tx-b'], updated: [], errors: [] }),
  });
  instrumentarApi(api, {
    orcamento: ORCAMENTO, store,
    lerAntes: id => ({ id, acct: 'conta-1', amount: id === 'tx-a' ? -10 : -20 }),
  });

  await api.importTransactions('conta-1', [
    { date: '2026-06-01', amount: -10 },
    { date: '2026-06-02', amount: -20 },
  ]);

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.deepEqual(eventos.map(e => [e.operacao, e.entidadeId]), [
    ['create', 'tx-a'],
    ['create', 'tx-b'],
  ]);
  assert.ok(eventos.every(e => e.estado === 'committed'));
  db.close();
});

test('importTransactions aceita objetos no resultado por compatibilidade e alinha pelo id de importação', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi({
    importar: () => ({
      added: [{ id: 'tx-novo', imported_id: 'banco:novo' }],
      updated: [{ id: 'tx-existente', imported_id: 'banco:antigo' }],
      errors: [],
    }),
  });
  instrumentarApi(api, {
    orcamento: ORCAMENTO, store,
    lerAntes: id => ({
      id, acct: 'conta-1', imported_id: id === 'tx-novo' ? 'banco:novo' : 'banco:antigo',
    }),
  });

  await api.importTransactions('conta-1', [
    { date: '2026-06-01', amount: -10, imported_id: 'banco:antigo' },
    { date: '2026-06-02', amount: -20, imported_id: 'banco:novo' },
  ]);

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.deepEqual(eventos.map(e => [e.operacao, e.entidadeId]), [
    ['update', 'tx-existente'],
    ['create', 'tx-novo'],
  ]);
  db.close();
});

test('falha do SDK na importação deixa failed e propaga o erro original', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi({ importar: () => { throw new Error('falha sintética do SDK'); } });
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await assert.rejects(
    api.importTransactions('conta-1', [{ date: '2026-06-01', amount: -30 }]),
    /falha sintética do SDK/,
  );
  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.operacao, 'import');
  assert.equal(evento.estado, 'failed');
  db.close();
});

test('importTransactions que resolve com errors deixa o lote failed', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi({
    importar: () => ({ added: [], updated: [], errors: [{ message: 'transação inválida' }] }),
  });
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.importTransactions('conta-1', [{ date: '2026-06-01', amount: -30 }]);
  const [evento] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(evento.estado, 'failed');
  assert.equal(evento.confirmadoEm, null);
  db.close();
});

test('importTransactions com { dryRun: true } não grava evento nem abre cobertura', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi({
    importar: () => ({ added: [{ id: 'tx-preview', imported_id: 'banco:9' }], updated: [], errors: [] }),
  });
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.importTransactions('conta-1', [
    { date: '2026-06-01', amount: -70, imported_id: 'banco:9' },
  ], { dryRun: true });

  assert.equal(api.chamadas.length, 1, 'a chamada do SDK continua acontecendo');
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 0);
  assert.equal(store.cobertura('razao', ORCAMENTO).estado, 'unavailable');
  db.close();
});

test('importTransactions com isPreview também é tratada como prévia do SDK', async () => {
  const { db, store } = criarAmbiente();
  const api = fakeApi({
    importar: () => ({ added: [], updated: [], errors: [] }),
  });
  instrumentarApi(api, { orcamento: ORCAMENTO, store });

  await api.importTransactions('conta-1', [
    { date: '2026-06-01', amount: -70, imported_id: 'banco:9' },
  ], { isPreview: true });

  assert.equal(api.chamadas.length, 1);
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 0);
  assert.equal(store.cobertura('razao', ORCAMENTO).estado, 'unavailable');
  db.close();
});

test('orcamento como função é resolvido a cada operação', async () => {
  const { db, store } = criarAmbiente();
  let orcamento = 'orcamento-a';
  const api = fakeApi();
  instrumentarApi(api, {
    orcamento: () => orcamento,
    store,
    lerAntes: () => ({ amount: 1, category: null, notes: null }),
  });

  await api.updateTransaction('tx-1', { category: 'cat-1' });
  orcamento = 'orcamento-b';
  // Mesmo lançamento, mesmo patch: só o orçamento mudou, então é outro evento.
  await api.updateTransaction('tx-1', { category: 'cat-1' });

  assert.equal(store.listar({ orcamento: 'orcamento-a' }).eventos.length, 1);
  assert.equal(store.listar({ orcamento: 'orcamento-b' }).eventos.length, 1);
  db.close();
});
