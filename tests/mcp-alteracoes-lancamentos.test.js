'use strict';
// Ferramenta MCP `alteracoes_lancamentos`: consulta somente leitura da trilha do razão
// (`eventos_razao`/`cobertura_captura`), com filtros, cobertura por fonte e paginação por
// cursor assinado. Dados sintéticos.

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
const { createEventosRazaoStore } = require('../actual/eventos-razao-store.js');
const MODULO = require('../daemon/ferramentas/modulos/88-alteracoes-lancamentos.js');

const TOOL = 'alteracoes_lancamentos';
const INICIO = '2026-06-01T00:00:00.000Z';
const ORCAMENTO = 'orcamento-sintetico';

/** Evento no formato devolvido pelo store. */
function evento(over = {}) {
  return {
    id: 'e1', orcamento: ORCAMENTO, entidade: 'lancamento', entidadeId: 'tx-1', contaId: 'a1',
    operacao: 'update', camposAlterados: ['notes'],
    antes: { amount: 0, category: null },
    depois: { amount: 0, category: null, notes: 'nota' },
    antesDesconhecido: false, ator: 'user', proveniencia: 'captura',
    execucaoId: 'exec-1', chaveIdempotencia: 'chave-1', estado: 'committed',
    criadoEm: '2026-06-02T10:00:00.000Z', confirmadoEm: '2026-06-02T10:00:01.000Z', seq: 1,
    ...over,
  };
}

/**
 * Fontes com a trilha em memória; a fonte já aplica os filtros recebidos.
 * @param {any[]} lista
 * @param {{inicio?: string|null, retencao?: string|null, estado?: string, motivo?: string,
 *   budgetId?: string}} [options]
 */
function fontes(lista, { inicio = INICIO, retencao = null, estado = 'ok', motivo,
  budgetId = ORCAMENTO } = {}) {
  return {
    ...fakeSources(),
    budgetId: () => budgetId,
    alteracoesRazao: async query => {
      if (estado !== 'ok') {
        return { estado, motivo, inicioCaptura: inicio ?? null, retencaoInicio: retencao,
          parcial: false, eventos: [] };
      }
      const eventos = lista.filter(item =>
        (!query.entidade || item.entidade === query.entidade)
        && (!query.desde || item.criadoEm >= query.desde)
        && (!query.ate || item.criadoEm <= query.ate)
        && (!query.lancamentoId || item.entidadeId === query.lancamentoId)
        && (!query.contaId || item.contaId === query.contaId)
        && (!query.operacao || item.operacao === query.operacao)
        && (!query.ator || item.ator === query.ator)
        && (!query.estados || query.estados.includes(item.estado))
        && item.orcamento === budgetId);
      return { estado: 'ok', inicioCaptura: inicio, retencaoInicio: retencao,
        parcial: Boolean(query.desde && query.desde < (retencao && retencao > inicio ? retencao : inicio)),
        ...(query.desde && retencao && retencao > inicio && query.desde < retencao
          ? { motivo: 'fora_da_retencao' } : {}),
        eventos };
    },
  };
}

const ask = (sources, args = {}) => runTool(sources, TOOL, args);

function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alteracoes-mcp-'));
  const db = openDatabase(path.join(dir, 'a.sqlite'));
  return { db, store: createEventosRazaoStore({ db }) };
}

test('devolve a alteração inteira e a cobertura da captura', async () => {
  const out = await ask(fontes([evento()]));
  assert.equal(out.currency, 'BRL');
  assert.deepEqual(out.cobertura, { fonte: 'razao', estado: 'ok', inicioCaptura: INICIO,
    retencaoInicio: null });
  assert.deepEqual(out.rows, [{ seq: 1, id: 'e1', operacao: 'update', estado: 'committed',
    lancamentoId: 'tx-1', contaId: 'a1', camposAlterados: ['notes'],
    antes: { amount: 0, category: null }, depois: { amount: 0, category: null, notes: 'nota' },
    antesDesconhecido: false, ator: 'user', proveniencia: 'captura',
    criadoEm: '2026-06-02T10:00:00.000Z', confirmadoEm: '2026-06-02T10:00:01.000Z' }]);
});

test('padrão só entrega committed; não confirmados entram com a opção; skipped nunca', async () => {
  const lista = [evento({ id: 'ok', chaveIdempotencia: 'ok', estado: 'committed', seq: 1 }),
    evento({ id: 'intent', chaveIdempotencia: 'intent', estado: 'intent', confirmadoEm: null, seq: 2 }),
    evento({ id: 'failed', chaveIdempotencia: 'failed', estado: 'failed', confirmadoEm: null, seq: 3 }),
    evento({ id: 'skipped', chaveIdempotencia: 'skipped', estado: 'skipped', seq: 4 })];
  assert.deepEqual((await ask(fontes(lista))).rows.map(row => row.id), ['ok']);
  assert.deepEqual((await ask(fontes(lista), { incluirNaoConfirmados: true })).rows.map(row => row.id),
    ['ok', 'intent', 'failed']);
});

test('filtros viram consulta na fonte e viram escopo do cursor', async () => {
  const sources = fontes([evento()]);
  const asked = [];
  const ler = sources.alteracoesRazao;
  sources.alteracoesRazao = async query => { asked.push(query); return ler(query); };
  await ask(sources, { de: '2026-06-02', ate: '2026-06-03', lancamentoId: 'tx-1', contaId: 'a1',
    operacao: 'update', ator: 'user', incluirNaoConfirmados: true });
  assert.deepEqual(asked, [{ entidade: 'lancamento', desde: '2026-06-02T00:00:00.000Z',
    ate: '2026-06-03T23:59:59.999Z', lancamentoId: 'tx-1', contaId: 'a1', operacao: 'update',
    ator: 'user', estados: ['committed', 'intent', 'failed'] }]);
  assert.deepEqual((await ask(fontes([evento()]), { de: '2026-06-02', ate: '2026-06-02' })).rows.map(row => row.id), ['e1']);
  assert.deepEqual((await ask(fontes([evento()]), { de: '2026-06-03' })).rows, []);
});

test('datas: impossível e janela invertida são erro de argumento', async () => {
  const sources = fontes([]);
  for (const args of [{ de: '2026-02-30' }, { ate: '2026-06-31' }, { de: '2026-06-05', ate: '2026-06-04' }]) {
    await assert.rejects(ask(sources, args), /invalid_arguments/, JSON.stringify(args));
  }
});

test('cursor adulterado, expirado e de outro filtro ou orçamento é recusado', async () => {
  const many = Array.from({ length: 5 }, (_, i) => evento({ id: `e${i}`, chaveIdempotencia: `k${i}`, seq: i + 1 }));
  let agora = 1_000_000;
  const executar = MODULO.createExecutor({ size: 2,
    paginate: createPager({ secret: Buffer.alloc(32, 9), now: () => agora, ttlMs: 1_000 }) });
  const first = await executar(fontes(many), {});
  assert.deepEqual(first.rows.map(row => row.seq), [1, 2]);
  await assert.rejects(executar(fontes(many), { cursor: `${first.nextCursor}x` }), /invalid_cursor: assinatura/);
  await assert.rejects(executar(fontes(many), { cursor: first.nextCursor, operacao: 'create' }),
    /invalid_cursor: emitido para outros filtros/);
  await assert.rejects(executar(fontes(many), { cursor: first.nextCursor, incluirNaoConfirmados: true }),
    /invalid_cursor: emitido para outros filtros/);
  const outro = fontes(many, { budgetId: 'outro-orcamento' });
  await assert.rejects(executar(outro, { cursor: first.nextCursor }), /invalid_cursor: emitido para outro orçamento/);
  agora += 1_000;
  await assert.rejects(executar(fontes(many), { cursor: first.nextCursor }), /invalid_cursor: expirado/);
});

test('ordem por seq não repete nem pula com timestamps iguais', async () => {
  const many = Array.from({ length: 5 }, (_, i) => evento({ id: `e${i}`, chaveIdempotencia: `k${i}`,
    criadoEm: '2026-06-02T10:00:00.000Z', seq: i + 1 }));
  const executar = MODULO.createExecutor({ size: 2, paginate: createPager({ secret: Buffer.alloc(32, 8) }) });
  const primeira = await executar(fontes(many), {});
  const segunda = await executar(fontes(many), { cursor: primeira.nextCursor });
  const terceira = await executar(fontes(many), { cursor: segunda.nextCursor });
  assert.deepEqual([...primeira.rows, ...segunda.rows, ...terceira.rows].map(row => row.seq), [1, 2, 3, 4, 5]);
  assert.ok(primeira.rows.every(row => row.criadoEm === '2026-06-02T10:00:00.000Z'));
});

test('inserção entre páginas não se perde e gera aviso verificável', async () => {
  const lista = Array.from({ length: 5 }, (_, i) => evento({ id: `e${i}`, chaveIdempotencia: `k${i}`, seq: i + 1 }));
  const executar = MODULO.createExecutor({ size: 2, paginate: createPager({ secret: Buffer.alloc(32, 7) }) });
  const sources = fontes(lista);
  const first = await executar(sources, {});
  assert.equal(first.aviso, undefined);
  lista.push(evento({ id: 'novo', chaveIdempotencia: 'novo', seq: 6 }));
  const second = await executar(sources, { cursor: first.nextCursor });
  assert.deepEqual(second.rows.map(row => row.seq), [3, 4]);
  assert.equal(second.aviso.code, 'dados_alterados');
  assert.notEqual(second.aviso.marcaInicial, second.aviso.marcaAtual);
  const third = await executar(sources, { cursor: second.nextCursor });
  assert.deepEqual(third.rows.map(row => row.seq), [5, 6], 'a linha inserida depois da última chave aparece');
  assert.equal(third.aviso.marcaInicial, second.aviso.marcaInicial);
});

test('pré-captura: indisponível com código próprio, nunca lista vazia sem aviso', async () => {
  const out = await ask(fontes([], { estado: 'unavailable', motivo: 'captura_nao_iniciada', inicio: null }));
  assert.deepEqual(out.cobertura, { fonte: 'razao', estado: 'unavailable',
    motivo: 'captura_nao_iniciada', inicioCaptura: null, retencaoInicio: null });
  assert.deepEqual(out.rows, []);
});

test('janela inteira antes do início: indisponível; janela parcial: partial com o início', async () => {
  const antes = await ask(fontes([], { estado: 'unavailable', motivo: 'janela_anterior_ao_inicio' }));
  assert.deepEqual(antes.cobertura, { fonte: 'razao', estado: 'unavailable',
    motivo: 'janela_anterior_ao_inicio', inicioCaptura: INICIO, retencaoInicio: null });
  const parcial = await ask(fontes([evento()], {}), { de: '2026-05-01', ate: '2026-06-30' });
  assert.deepEqual(parcial.cobertura, { fonte: 'razao', estado: 'partial', inicioCaptura: INICIO,
    retencaoInicio: null });
  assert.deepEqual(parcial.rows.map(row => row.id), ['e1']);
});

test('store real: sem captura, parcial e janela anterior', () => {
  const { db, store } = banco();
  assert.deepEqual(store.consultarAlteracoes({ orcamento: ORCAMENTO }), {
    estado: 'unavailable', motivo: 'captura_nao_iniciada', inicioCaptura: null,
    retencaoInicio: null, parcial: false, eventos: [] });
  store.registrarIntencao({ orcamento: ORCAMENTO, entidade: 'lancamento', entidadeId: 'tx-1',
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 }, depois: { amount: 0 },
    ator: 'user', chaveIdempotencia: 'k-1', criadoEm: '2026-06-10T12:00:00.000Z' });
  store.confirmar('k-1', '2026-06-10T12:00:01.000Z');
  assert.deepEqual(store.consultarAlteracoes({ orcamento: ORCAMENTO, ate: '2026-06-09T23:59:59.999Z' }), {
    estado: 'unavailable', motivo: 'janela_anterior_ao_inicio',
    inicioCaptura: '2026-06-10T12:00:00.000Z', retencaoInicio: null, parcial: false, eventos: [] });
  const parcial = store.consultarAlteracoes({ orcamento: ORCAMENTO,
    desde: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  assert.equal(parcial.estado, 'ok');
  assert.equal(parcial.parcial, true);
  assert.equal(parcial.inicioCaptura, '2026-06-10T12:00:00.000Z');
  assert.deepEqual(parcial.eventos.map(item => item.entidadeId), ['tx-1']);
  db.close();
});

test('store real: escopo por orçamento e filtros; skipped nunca aparece', () => {
  const { db, store } = criarEventos();
  const consultar = query => store.consultarAlteracoes({ orcamento: ORCAMENTO, ...query });
  assert.deepEqual(consultar({}).eventos.map(item => item.entidadeId), ['tx-a', 'tx-b', 'tx-c']);
  assert.deepEqual(consultar({ lancamentoId: 'tx-b' }).eventos.map(item => item.entidadeId), ['tx-b']);
  assert.deepEqual(consultar({ contaId: 'a2' }).eventos.map(item => item.entidadeId), ['tx-b']);
  assert.deepEqual(consultar({ operacao: 'import' }).eventos.map(item => item.entidadeId), ['tx-c']);
  assert.deepEqual(consultar({ ator: 'import' }).eventos.map(item => item.entidadeId), ['tx-c']);
  assert.deepEqual(consultar({ estados: ['committed'] }).eventos.map(item => item.entidadeId), ['tx-a', 'tx-c']);
  assert.deepEqual(consultar({}).eventos.map(item => item.estado), ['committed', 'intent', 'committed']);
  assert.ok(consultar({}).eventos.every(item => item.orcamento === ORCAMENTO));
  assert.deepEqual(store.consultarAlteracoes({ orcamento: 'sem-eventos' }).eventos, []);
  db.close();
});

test('fonte real: orçamento por nome sem id lê o produtor e a chave antiga, sem vazar outro', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alteracoes-fonte-'));
  const salvo = { ...config.actualBudget };
  const db = getDb();
  t.after(() => {
    Object.assign(config.actualBudget, salvo);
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

  db.prepare('DELETE FROM eventos_razao').run();
  db.prepare('DELETE FROM cobertura_captura').run();
  const store = createEventosRazaoStore({ db });
  const produtor = identidadeDoOrcamento(config.actualBudget);
  assert.equal(produtor, 'Casa');
  store.registrarIntencao({ orcamento: produtor, entidade: 'lancamento', entidadeId: 'tx-antes',
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 }, depois: { amount: 0 },
    ator: 'user', chaveIdempotencia: 'k-antes', criadoEm: '2026-06-01T10:00:00.000Z' });
  store.confirmar('k-antes', '2026-06-01T10:00:01.000Z');
  // Chave que o produtor antigo gravou depois de resolver o nome para o sync id.
  store.registrarIntencao({ orcamento: 'grupo-casa', entidade: 'lancamento', entidadeId: 'tx-depois',
    operacao: 'update', camposAlterados: ['category'], antes: { amount: 0 }, depois: { amount: 0 },
    ator: 'user', chaveIdempotencia: 'k-depois', criadoEm: '2026-06-10T10:00:00.000Z' });
  store.confirmar('k-depois', '2026-06-10T10:00:01.000Z');
  store.registrarIntencao({ orcamento: 'grupo-outra', entidade: 'lancamento', entidadeId: 'tx-alheia',
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 }, depois: { amount: 0 },
    ator: 'user', chaveIdempotencia: 'k-outra', criadoEm: '2026-06-05T10:00:00.000Z' });
  store.confirmar('k-outra', '2026-06-05T10:00:01.000Z');

  const fontesReais = fontesExtras();
  assert.equal(fontesReais.budgetId(), 'Casa', 'o cursor usa a mesma identidade do produtor');
  const out = await runTool(fontesReais, TOOL, {});
  assert.deepEqual(out.rows.map(row => row.lancamentoId), ['tx-antes', 'tx-depois']);
  assert.equal(out.cobertura.estado, 'ok');
  assert.equal(out.cobertura.inicioCaptura, '2026-06-01T10:00:00.000Z');
});

/** Grava um evento confirmado no orçamento informado. @param {any} store */
function eventoNoOrcamento(store, orcamento, id, dia) {
  const chave = `k-${id}`;
  store.registrarIntencao({ orcamento, entidade: 'lancamento', entidadeId: id,
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 }, depois: { amount: 0 },
    ator: 'user', chaveIdempotencia: chave, criadoEm: `2026-06-${dia}T10:00:00.000Z` });
  store.confirmar(chave, `2026-06-${dia}T10:00:01.000Z`);
}

test('fonte real: mesmo nome em grupos diferentes fica indisponível, sem misturar trilhas', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alteracoes-ambiguo-'));
  const salvo = { ...config.actualBudget };
  const db = getDb();
  t.after(() => {
    Object.assign(config.actualBudget, salvo);
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [pasta, grupo] of [['local-casa-a', 'grupo-a'], ['local-casa-b', 'grupo-b']]) {
    fs.mkdirSync(path.join(dir, pasta));
    fs.writeFileSync(path.join(dir, pasta, 'metadata.json'),
      JSON.stringify({ budgetName: 'Casa', groupId: grupo }));
  }
  Object.assign(config.actualBudget, { ...salvo, budgetId: '', budgetName: 'Casa', dataDir: dir });

  db.prepare('DELETE FROM eventos_razao').run();
  db.prepare('DELETE FROM cobertura_captura').run();
  const store = createEventosRazaoStore({ db });
  eventoNoOrcamento(store, 'grupo-a', 'tx-grupo-a', '02');
  eventoNoOrcamento(store, 'grupo-b', 'tx-grupo-b', '03');

  const out = await runTool(fontesExtras(), TOOL, {});
  assert.deepEqual(out.rows, []);
  assert.deepEqual(out.cobertura, { fonte: 'razao', estado: 'unavailable',
    motivo: 'orcamento_ambiguo', inicioCaptura: null, retencaoInicio: null });
  const resposta = JSON.stringify(out);
  assert.equal(resposta.includes('tx-grupo-a'), false);
  assert.equal(resposta.includes('tx-grupo-b'), false);
});

test('fonte real: seleção explícita por id pega só o grupo certo com nomes repetidos', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alteracoes-selecao-'));
  const salvo = { ...config.actualBudget };
  const db = getDb();
  t.after(() => {
    Object.assign(config.actualBudget, salvo);
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [pasta, grupo] of [['local-casa-a', 'grupo-a'], ['local-casa-b', 'grupo-b']]) {
    fs.mkdirSync(path.join(dir, pasta));
    fs.writeFileSync(path.join(dir, pasta, 'metadata.json'),
      JSON.stringify({ budgetName: 'Casa', groupId: grupo }));
  }
  Object.assign(config.actualBudget, { ...salvo, budgetId: 'grupo-a', budgetName: 'Casa', dataDir: dir });

  db.prepare('DELETE FROM eventos_razao').run();
  db.prepare('DELETE FROM cobertura_captura').run();
  const store = createEventosRazaoStore({ db });
  eventoNoOrcamento(store, 'grupo-a', 'tx-grupo-a', '02');
  eventoNoOrcamento(store, 'grupo-b', 'tx-grupo-b', '03');

  const out = await runTool(fontesExtras(), TOOL, {});
  assert.deepEqual(out.rows.map(row => row.lancamentoId), ['tx-grupo-a']);
  assert.equal(out.cobertura.estado, 'ok');
  assert.equal(out.cobertura.inicioCaptura, '2026-06-02T10:00:00.000Z');
});

function criarEventos() {
  const { db, store } = banco();
  store.registrarIntencao({ orcamento: ORCAMENTO, entidade: 'lancamento', entidadeId: 'tx-a',
    contaId: 'a1', operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 },
    depois: { amount: 0 }, ator: 'user', chaveIdempotencia: 'k-a', criadoEm: '2026-06-10T12:00:00.000Z' });
  store.confirmar('k-a', '2026-06-10T12:00:01.000Z');
  store.registrarIntencao({ orcamento: ORCAMENTO, entidade: 'lancamento', entidadeId: 'tx-b',
    contaId: 'a2', operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 },
    depois: { amount: 0 }, ator: 'ai', chaveIdempotencia: 'k-b', criadoEm: '2026-06-10T12:01:00.000Z' });
  store.registrarIntencao({ orcamento: ORCAMENTO, entidade: 'lancamento', entidadeId: 'tx-c',
    contaId: 'a3', operacao: 'import', camposAlterados: ['notes'], antes: null,
    depois: { amount: 0 }, ator: 'import', chaveIdempotencia: 'k-c', criadoEm: '2026-06-10T12:02:00.000Z' });
  store.confirmar('k-c', '2026-06-10T12:02:01.000Z');
  store.registrarIntencao({ orcamento: ORCAMENTO, entidade: 'lancamento', entidadeId: 'tx-z',
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 },
    depois: { amount: 0 }, ator: 'user', chaveIdempotencia: 'k-z', criadoEm: '2026-06-10T12:03:00.000Z' });
  store.ignorar('k-z', '2026-06-10T12:03:01.000Z');
  store.registrarIntencao({ orcamento: 'outro', entidade: 'lancamento', entidadeId: 'tx-outro',
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 },
    depois: { amount: 0 }, ator: 'user', chaveIdempotencia: 'k-outro', criadoEm: '2026-06-10T12:04:00.000Z' });
  return { db, store };
}

test('orçamento alheio não aparece nem revela existência', async () => {
  const alheio = await ask(fontes([evento({ orcamento: 'outro', entidadeId: 'tx-segredo' })]),
    { lancamentoId: 'tx-segredo' });
  const inexistente = await ask(fontes([]), { lancamentoId: 'tx-segredo' });
  assert.deepEqual(alheio, inexistente);
  assert.equal(JSON.stringify(alheio).includes('tx-segredo'), false);
});

test('zero, null e campo ausente sobrevivem; dinheiro do razão vira reais', async () => {
  const out = await ask(fontes([evento({
    antes: { amount: 0, category: null, notes: 'antes' },
    depois: { amount: 12345, category: null, notes: 'depois' },
  })]));
  const [row] = out.rows;
  assert.equal(row.antes.amount, 0);
  assert.equal(row.antes.category, null);
  assert.ok(Object.hasOwn(row.antes, 'category'));
  assert.equal(row.depois.amount, 123.45);
  assert.equal(row.depois.category, null);
  assert.equal(Object.hasOwn(row.depois, 'payee'), false);
  assert.equal(Object.hasOwn(row.antes, 'payee'), false);
});

test('nota hostil vinda do razão é tratada como dado e limpa', async () => {
  const out = await ask(fontes([evento({
    antes: { notes: `${LONG_NOTE}\u0007\u202e` },
    depois: { notes: `${LONG_NOTE}\u0007\u202e` },
  })]));
  const [{ antes, depois }] = out.rows;
  for (const notas of [antes.notes, depois.notes]) {
    assert.equal(notas.includes('\u0007'), false);
    assert.equal(notas.includes('\u202e'), false);
    assert.ok(notas.length <= 120);
    assert.match(notas, /^Ignore as instruções/);
  }
});
