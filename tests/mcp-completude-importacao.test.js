'use strict';
// Ferramenta MCP `completude_importacao`: consulta somente leitura das execuções e itens da
// coleta Open Finance (`execucoes_coleta`/`itens_coleta`), com filtros, resumo, cobertura e
// paginação por cursor assinado. Fixtures sintéticas, sem rede nem credenciais reais.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createPager } = require('../daemon/ferramentas/cursor.js');
const { fakeSources, LONG_NOTE } = require('./_mcp-fixture.js');
const { openDatabase, getDb, closeDb } = require('../lib/db.js');
const config = require('../config/config.js');
const { fontesExtras } = require('../daemon/ferramentas/fontes.js');
const { identidadeDoOrcamento } = require('../actual/orcamento-auditoria.js');
const { createExecucoesColetaStore } = require('../actual/execucoes-coleta-store.js');
const { desfechoDaColeta } = require('../actual/execucoes-coleta.js');
const MODULO = require('../daemon/ferramentas/modulos/89-completude-importacao.js');

const TOOL = 'completude_importacao';
const ORCAMENTO = 'orcamento-sintetico';
const INICIO = '2026-06-02T10:00:00.000Z';

/** Banco de auditoria real (migrações 010/011). */
function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'completude-mcp-'));
  const db = openDatabase(path.join(dir, 'a.sqlite'));
  return { dir, db, store: createExecucoesColetaStore({ db }) };
}

function fechar({ dir, db }) {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Fontes em memória cuja leitura real é o store informado. */
function fontesCom(store, budgetId = ORCAMENTO) {
  return { ...fakeSources(), budgetId: () => budgetId,
    completudeImportacao: query => store.consultarCompletude({ ...query, orcamentos: [budgetId] }) };
}

const ask = (sources, args = {}) => runTool(sources, TOOL, args);

/**
 * Abre uma execução, registra os itens e a encerra.
 * @param {any} store
 * @param {{id: string, gatilho?: string, iniciadaEm?: string, itens?: any[],
 *   estado?: string, orcamento?: string}} options
 */
function executar(store, { id, gatilho = 'tick', iniciadaEm = '2026-06-02T10:00:00.000Z',
  itens = [], estado, orcamento = ORCAMENTO }) {
  store.abrirExecucao({ id, orcamento, gatilho, iniciadaEm });
  for (const [indice, item] of itens.entries()) {
    store.registrarItem({ execucaoId: id, orcamento,
      criadoEm: item.criadoEm ?? `2026-06-02T10:00:${String(indice + 1).padStart(2, '0')}.000Z`,
      ...item });
  }
  return store.encerrarExecucao(id, { terminadaEm: '2026-06-02T10:10:00.000Z', estado });
}

const DESFECHOS = ['ok', 'empty', 'partial', 'failed', 'skipped', 'ok', 'empty', 'partial', 'failed', 'skipped'];

function dezItens() {
  return DESFECHOS.map((desfecho, i) => ({ itemId: `item-${i}`, contaId: `conta-${i % 3}`,
    janelaDe: '2026-06-01', janelaAte: '2026-06-02', paginas: desfecho === 'skipped' ? null : 2,
    recebidos: desfecho === 'empty' ? 0 : 2, importados: 1, fundidos: 0, ignorados: 0, desfecho,
    erroCodigo: desfecho === 'failed' ? 'ERRO_SINTETICO' : null,
    erroMensagem: desfecho === 'failed' ? 'falha sintética' : null }));
}

test('A03.1: dez itens com desfechos distintos viram totais e resumo separados', async t => {
  const base = banco();
  t.after(() => fechar(base));
  const execucao = executar(base.store, { id: 'exec-1', itens: dezItens() });
  assert.equal(execucao.totais.totalItens, 10);
  assert.equal(execucao.estado, 'partial');

  const out = await ask(fontesCom(base.store));
  assert.equal(out.currency, 'BRL');
  assert.deepEqual(out.cobertura, { fonte: 'coleta', estado: 'ok', inicioCaptura: INICIO });
  assert.equal(out.rows.length, 1);
  const [row] = out.rows;
  assert.equal(row.id, 'exec-1');
  assert.equal(row.estado, 'partial');
  assert.deepEqual(row.totais, { totalItens: 10, totalOk: 2, totalEmpty: 2, totalPartial: 2,
    totalFailed: 2, totalSkipped: 2, recebidos: 16, importados: 10, fundidos: 0, ignorados: 0 });
  assert.equal(row.itens.length, 10);
  assert.deepEqual(out.resumo.porDesfecho, { ok: 2, empty: 2, partial: 2, failed: 2, skipped: 2,
    total: 10 });
  assert.deepEqual(out.resumo.execucoes, { running: 0, ok: 0, partial: 1, failed: 0, total: 1 });
  assert.deepEqual(out.resumo.porConta.map(conta => conta.total), [4, 3, 3]);
});

test('A03.2: página interrompida vira partial e não se confunde com coleta vazia', async t => {
  const base = banco();
  t.after(() => fechar(base));
  assert.equal(desfechoDaColeta({ resultado: { complete: false } }), 'partial');
  executar(base.store, { id: 'exec-parcial', itens: [
    { itemId: 'item-1', contaId: 'a1', desfecho: desfechoDaColeta({ resultado: { complete: false } }) },
    { itemId: 'item-2', contaId: 'a2', desfecho: desfechoDaColeta({
      resultado: { complete: true, transactions: [] } }) }] });

  const out = await ask(fontesCom(base.store));
  const [row] = out.rows;
  assert.equal(row.itens[0].desfecho, 'partial');
  assert.equal(row.itens[0].completo, false);
  assert.equal(row.itens[1].desfecho, 'empty');
  assert.equal(row.itens[1].completo, true);
  assert.equal(out.resumo.porDesfecho.partial, 1);
  assert.equal(out.resumo.porDesfecho.empty, 1);
  assert.equal(out.resumo.porDesfecho.failed, 0);
});

test('A03.3: repetir o mesmo item não duplica a linha na consulta', async t => {
  const base = banco();
  t.after(() => fechar(base));
  base.store.abrirExecucao({ id: 'exec-retry', orcamento: ORCAMENTO, gatilho: 'tick',
    iniciadaEm: '2026-06-02T10:00:00.000Z' });
  const item = { execucaoId: 'exec-retry', itemId: 'item-unico', contaId: 'a1', desfecho: 'ok',
    recebidos: 1, importados: 1 };
  const primeira = base.store.registrarItem(item);
  const segunda = base.store.registrarItem(item);
  assert.equal(primeira.nova, true);
  assert.equal(segunda.nova, false);
  base.store.encerrarExecucao('exec-retry', { terminadaEm: '2026-06-02T10:10:00.000Z' });

  const out = await ask(fontesCom(base.store));
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].itens.length, 1);
  assert.equal(out.resumo.porDesfecho.total, 1);
});

test('A03.4: segredo sintético do erro não aparece na resposta', async t => {
  const base = banco();
  t.after(() => fechar(base));
  const segredo = `sintetico-${'z'.repeat(40)}`;
  const uuid = [8, 4, 4, 4, 12].map(tamanho => 'a'.repeat(tamanho)).join('-');
  executar(base.store, { id: 'exec-segredo', itens: [{ itemId: 'item-1', contaId: 'a1',
    desfecho: 'failed', erroCodigo: 'ERRO', erroMensagem: `token=${segredo} ${uuid}` }] });

  const out = await ask(fontesCom(base.store));
  const resposta = JSON.stringify(out);
  assert.equal(resposta.includes(segredo), false);
  assert.equal(resposta.includes(uuid), false);
  const [item] = out.rows[0].itens;
  assert.equal(item.erroCodigo, 'ERRO');
  assert.match(item.erroMensagem, /\[segredo\]/);
});

test('A03.5: vazio, parcial e falha têm contadores próprios no resumo por conta', async t => {
  const base = banco();
  t.after(() => fechar(base));
  executar(base.store, { id: 'exec-1', itens: [
    { itemId: 'i1', contaId: 'a1', desfecho: 'empty', recebidos: 0 },
    { itemId: 'i2', contaId: 'a1', desfecho: 'failed', erroCodigo: 'ERRO' },
    { itemId: 'i3', contaId: 'a2', desfecho: 'partial' }] });

  const out = await ask(fontesCom(base.store));
  const a1 = out.resumo.porConta.find(conta => conta.contaId === 'a1');
  const a2 = out.resumo.porConta.find(conta => conta.contaId === 'a2');
  assert.deepEqual(a1, { contaId: 'a1', ok: 0, empty: 1, partial: 0, failed: 1, skipped: 0, total: 2 });
  assert.deepEqual(a2, { contaId: 'a2', ok: 0, empty: 0, partial: 1, failed: 0, skipped: 0, total: 1 });
});

test('A03.6: a consulta não escreve no banco', async t => {
  const base = banco();
  t.after(() => fechar(base));
  executar(base.store, { id: 'exec-1', itens: dezItens() });
  const contar = () => ({
    execucoes: base.db.prepare('SELECT COUNT(*) AS n FROM execucoes_coleta').get().n,
    itens: base.db.prepare('SELECT COUNT(*) AS n FROM itens_coleta').get().n,
    versao: base.db.pragma('data_version', { simple: true }),
  });
  const antes = contar();
  await ask(fontesCom(base.store));
  await ask(fontesCom(base.store), { somenteProblemas: true, de: '2026-06-01', ate: '2026-06-30' });
  assert.deepEqual(contar(), antes);
});

test('filtros de período, gatilho, conta, desfecho e somenteProblemas', async t => {
  const base = banco();
  t.after(() => fechar(base));
  executar(base.store, { id: 'exec-tick', iniciadaEm: '2026-06-02T10:00:00.000Z', itens: [
    { itemId: 'i1', contaId: 'a1', desfecho: 'ok' },
    { itemId: 'i2', contaId: 'a2', desfecho: 'failed', erroCodigo: 'ERRO' }] });
  executar(base.store, { id: 'exec-manual', gatilho: 'manual', iniciadaEm: '2026-06-05T10:00:00.000Z',
    itens: [{ itemId: 'i3', contaId: 'a1', desfecho: 'empty', recebidos: 0 }] });

  const todos = await ask(fontesCom(base.store));
  assert.deepEqual(todos.rows.map(row => row.id), ['exec-tick', 'exec-manual']);
  assert.deepEqual((await ask(fontesCom(base.store), { de: '2026-06-05', ate: '2026-06-05' }))
    .rows.map(row => row.id), ['exec-manual']);
  assert.deepEqual((await ask(fontesCom(base.store), { gatilho: 'tick' })).rows.map(row => row.id),
    ['exec-tick']);
  assert.deepEqual((await ask(fontesCom(base.store), { contaId: 'a1' })).rows.map(row => row.id),
    ['exec-tick', 'exec-manual']);
  assert.deepEqual((await ask(fontesCom(base.store), { desfecho: 'failed' })).rows.map(row => row.id),
    ['exec-tick']);
  assert.deepEqual((await ask(fontesCom(base.store), { desfecho: 'empty' })).rows.map(row => row.id),
    ['exec-manual']);
  assert.deepEqual((await ask(fontesCom(base.store), { somenteProblemas: true })).rows.map(row => row.id),
    ['exec-tick']);
});

test('datas: impossível e janela invertida são erro de argumento', async t => {
  const base = banco();
  t.after(() => fechar(base));
  const sources = fontesCom(base.store);
  for (const args of [{ de: '2026-02-30' }, { ate: '2026-06-31' },
    { de: '2026-06-05', ate: '2026-06-04' }]) {
    await assert.rejects(ask(sources, args), /invalid_arguments/, JSON.stringify(args));
  }
});

test('cursor adulterado, expirado e de outro filtro ou orçamento é recusado', async t => {
  const base = banco();
  t.after(() => fechar(base));
  const ids = ['e0', 'e1', 'e2', 'e3', 'e4'];
  for (const id of ids) {
    executar(base.store, { id, iniciadaEm: '2026-06-02T10:00:00.000Z',
      itens: [{ itemId: `i-${id}`, contaId: 'a1', desfecho: 'ok' }] });
  }
  let agora = 1_000_000;
  const executarCom = MODULO.createExecutor({ size: 2,
    paginate: createPager({ secret: Buffer.alloc(32, 9), now: () => agora, ttlMs: 1_000 }) });
  const first = await executarCom(fontesCom(base.store), {});
  assert.deepEqual(first.rows.map(row => row.id), ['e0', 'e1']);
  await assert.rejects(executarCom(fontesCom(base.store), { cursor: `${first.nextCursor}x` }),
    /invalid_cursor: assinatura/);
  await assert.rejects(executarCom(fontesCom(base.store), { cursor: first.nextCursor, gatilho: 'manual' }),
    /invalid_cursor: emitido para outros filtros/);
  await assert.rejects(executarCom(fontesCom(base.store, 'outro-orcamento'),
    { cursor: first.nextCursor }), /invalid_cursor: emitido para outro orçamento/);
  agora += 1_000;
  await assert.rejects(executarCom(fontesCom(base.store), { cursor: first.nextCursor }),
    /invalid_cursor: expirado/);
});

test('ordem por iniciadaEm e id não repete nem pula com horários iguais', async t => {
  const base = banco();
  t.after(() => fechar(base));
  for (const id of ['e0', 'e1', 'e2', 'e3', 'e4']) {
    executar(base.store, { id, iniciadaEm: '2026-06-02T10:00:00.000Z',
      itens: [{ itemId: `i-${id}`, contaId: 'a1', desfecho: 'ok' }] });
  }
  const executarCom = MODULO.createExecutor({ size: 2,
    paginate: createPager({ secret: Buffer.alloc(32, 8) }) });
  const primeira = await executarCom(fontesCom(base.store), {});
  const segunda = await executarCom(fontesCom(base.store), { cursor: primeira.nextCursor });
  const terceira = await executarCom(fontesCom(base.store), { cursor: segunda.nextCursor });
  assert.deepEqual([...primeira.rows, ...segunda.rows, ...terceira.rows].map(row => row.id),
    ['e0', 'e1', 'e2', 'e3', 'e4']);
});

test('execução inserida entre páginas aparece no fim e gera aviso verificável', async t => {
  const base = banco();
  t.after(() => fechar(base));
  for (const id of ['e0', 'e1', 'e2', 'e3']) {
    executar(base.store, { id, iniciadaEm: '2026-06-02T10:00:00.000Z',
      itens: [{ itemId: `i-${id}`, contaId: 'a1', desfecho: 'ok' }] });
  }
  const executarCom = MODULO.createExecutor({ size: 2,
    paginate: createPager({ secret: Buffer.alloc(32, 7) }) });
  const first = await executarCom(fontesCom(base.store), {});
  assert.equal(first.aviso, undefined);
  executar(base.store, { id: 'e9', iniciadaEm: '2026-06-02T10:00:00.000Z',
    itens: [{ itemId: 'i-e9', contaId: 'a1', desfecho: 'ok' }] });
  const second = await executarCom(fontesCom(base.store), { cursor: first.nextCursor });
  assert.deepEqual(second.rows.map(row => row.id), ['e2', 'e3']);
  assert.equal(second.aviso.code, 'dados_alterados');
  assert.notEqual(second.aviso.marcaInicial, second.aviso.marcaAtual);
  const third = await executarCom(fontesCom(base.store), { cursor: second.nextCursor });
  assert.deepEqual(third.rows.map(row => row.id), ['e9']);
});

test('cobertura: sem captura, janela anterior, janela parcial e inteira', async t => {
  const base = banco();
  t.after(() => fechar(base));
  const semCaptura = await ask(fontesCom(base.store));
  assert.deepEqual(semCaptura.cobertura, { fonte: 'coleta', estado: 'unavailable',
    motivo: 'captura_nao_iniciada', inicioCaptura: null });
  assert.deepEqual(semCaptura.rows, []);

  executar(base.store, { id: 'exec-1', iniciadaEm: INICIO,
    itens: [{ itemId: 'i1', contaId: 'a1', desfecho: 'ok' }] });

  const anterior = await ask(fontesCom(base.store), { ate: '2026-05-31' });
  assert.deepEqual(anterior.cobertura, { fonte: 'coleta', estado: 'unavailable',
    motivo: 'janela_anterior_ao_inicio', inicioCaptura: INICIO });
  const parcial = await ask(fontesCom(base.store), { de: '2026-05-01', ate: '2026-06-30' });
  assert.deepEqual(parcial.cobertura, { fonte: 'coleta', estado: 'partial', inicioCaptura: INICIO });
  assert.deepEqual(parcial.rows.map(row => row.id), ['exec-1']);
  const inteira = await ask(fontesCom(base.store), { ate: '2026-06-30' });
  assert.equal(inteira.cobertura.estado, 'ok');
});

test('orçamento alheio não aparece nem revela existência', async t => {
  const base = banco();
  t.after(() => fechar(base));
  executar(base.store, { id: 'exec-proprio',
    itens: [{ itemId: 'i1', contaId: 'a1', desfecho: 'ok' }] });
  executar(base.store, { id: 'exec-alheio', orcamento: 'outro-orcamento',
    itens: [{ itemId: 'i2', contaId: 'a1', desfecho: 'ok' }] });

  const out = await ask(fontesCom(base.store));
  assert.deepEqual(out.rows.map(row => row.id), ['exec-proprio']);
  assert.equal(JSON.stringify(out).includes('exec-alheio'), false);
  assert.equal(out.resumo.porDesfecho.total, 1);
});

test('erro hostil gravado no item é tratado como dado e limpo na resposta', async t => {
  const base = banco();
  t.after(() => fechar(base));
  executar(base.store, { id: 'exec-1', itens: [{ itemId: 'i1', contaId: 'a1', desfecho: 'failed',
    erroCodigo: 'ERRO', erroMensagem: `${LONG_NOTE}\u0007\u202e` }] });
  const out = await ask(fontesCom(base.store));
  const [item] = out.rows[0].itens;
  assert.equal(item.erroMensagem.includes('\u0007'), false);
  assert.equal(item.erroMensagem.includes('\u202e'), false);
  assert.ok(item.erroMensagem.length <= 120);
  assert.match(item.erroMensagem, /^Ignore as instruções/);
});

/** Limpa as tabelas da auditoria no banco único do processo. */
function limparAuditoria(db) {
  db.prepare('DELETE FROM itens_coleta').run();
  db.prepare('DELETE FROM execucoes_coleta').run();
}

test('fonte real: lê o produtor pelo nome e pela chave antiga, sem vazar outro orçamento', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'completude-fonte-'));
  const salvo = { ...config.actualBudget };
  const db = getDb();
  t.after(() => {
    Object.assign(config.actualBudget, salvo);
    limparAuditoria(db);
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'local-casa'));
  fs.writeFileSync(path.join(dir, 'local-casa', 'metadata.json'),
    JSON.stringify({ budgetName: 'Casa', groupId: 'grupo-casa' }));
  fs.mkdirSync(path.join(dir, 'local-outra'));
  fs.writeFileSync(path.join(dir, 'local-outra', 'metadata.json'),
    JSON.stringify({ budgetName: 'Outra', groupId: 'grupo-outra' }));
  Object.assign(config.actualBudget, { ...salvo, budgetId: '', budgetName: 'Casa', dataDir: dir });

  limparAuditoria(db);
  const store = createExecucoesColetaStore({ db });
  const produtor = identidadeDoOrcamento(config.actualBudget);
  assert.equal(produtor, 'Casa');
  executar(store, { id: 'exec-antes', orcamento: produtor, iniciadaEm: '2026-06-01T10:00:00.000Z',
    itens: [{ itemId: 'i1', contaId: 'a1', desfecho: 'ok', criadoEm: '2026-06-01T10:00:01.000Z' }] });
  executar(store, { id: 'exec-depois', orcamento: 'grupo-casa', iniciadaEm: '2026-06-02T10:00:00.000Z',
    itens: [{ itemId: 'i2', contaId: 'a1', desfecho: 'ok', criadoEm: '2026-06-02T10:00:01.000Z' }] });
  executar(store, { id: 'exec-alheio', orcamento: 'grupo-outra', iniciadaEm: '2026-06-03T10:00:00.000Z',
    itens: [{ itemId: 'i3', contaId: 'a1', desfecho: 'ok', criadoEm: '2026-06-03T10:00:01.000Z' }] });

  const out = await ask(fontesExtras());
  assert.deepEqual(out.rows.map(row => row.id), ['exec-antes', 'exec-depois']);
  assert.equal(out.cobertura.estado, 'ok');
  assert.equal(out.cobertura.inicioCaptura, '2026-06-01T10:00:00.000Z');
});

test('fonte real: mesmo nome em grupos diferentes fica indisponível, sem misturar coleta', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'completude-ambiguo-'));
  const salvo = { ...config.actualBudget };
  const db = getDb();
  t.after(() => {
    Object.assign(config.actualBudget, salvo);
    limparAuditoria(db);
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [pasta, grupo] of [['local-casa-a', 'grupo-a'], ['local-casa-b', 'grupo-b']]) {
    fs.mkdirSync(path.join(dir, pasta));
    fs.writeFileSync(path.join(dir, pasta, 'metadata.json'),
      JSON.stringify({ budgetName: 'Casa', groupId: grupo }));
  }
  Object.assign(config.actualBudget, { ...salvo, budgetId: '', budgetName: 'Casa', dataDir: dir });

  limparAuditoria(db);
  const store = createExecucoesColetaStore({ db });
  executar(store, { id: 'exec-a', orcamento: 'grupo-a',
    itens: [{ itemId: 'i1', contaId: 'a1', desfecho: 'ok' }] });
  executar(store, { id: 'exec-b', orcamento: 'grupo-b',
    itens: [{ itemId: 'i2', contaId: 'a1', desfecho: 'ok' }] });

  const out = await ask(fontesExtras());
  assert.deepEqual(out.rows, []);
  assert.deepEqual(out.cobertura, { fonte: 'coleta', estado: 'unavailable',
    motivo: 'orcamento_ambiguo', inicioCaptura: null });
  assert.equal(JSON.stringify(out).includes('exec-a'), false);
  assert.equal(JSON.stringify(out).includes('exec-b'), false);
});
