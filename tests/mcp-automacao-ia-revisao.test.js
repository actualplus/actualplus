'use strict';
// @ts-check
// Regressão DB → MCP da revisão humana (AUT-04): a próxima categorização do
// lançamento encerra a janela da aplicação anterior mesmo quando ela fica
// depois de `ate`. Nenhum acesso a produção, rede ou provedor.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const { createAutomacaoTraceStore } = require('../actual/automacao-trace-store.js');
const { createEventosRazaoStore } = require('../actual/eventos-razao-store.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');

const ORCAMENTO = 'orcamento-sintetico';
const OUTRO = 'orcamento-vizinho';
const TOOL = 'automacao_ia';
const JUNHO = { de: '2026-06-01', ate: '2026-06-30' };
const JUNHO_E_JULHO = { de: '2026-06-01', ate: '2026-07-31' };

/** @returns {{dir: string, db: import('better-sqlite3').Database}} */
function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-automacao-ia-revisao-'));
  return { dir, db: openDatabase(path.join(dir, 'actualplus.sqlite')) };
}

/**
 * Execução real do trace, no banco, com uma aplicação de categoria da IA.
 * @param {any} store @param {{id: string, orcamento?: string, tx: string,
 *   inicio: string, fim?: string, categoria: string, chamadaId: string,
 *   modelo?: string, prompt?: string}} cena
 */
function aplicacao(store, { id, orcamento = ORCAMENTO, tx, inicio, fim, categoria,
  chamadaId, modelo = 'modelo-a', prompt = 'classify-categories@aaa111' }) {
  const terminadaEm = fim ?? new Date(Date.parse(inicio) + 2000).toISOString();
  const exec = store.abrirExecucao({ id, orcamento, lancamentoId: tx,
    versaoPipeline: '1.0.0', iniciadaEm: inicio, etapasEsperadas: ['categorizacao_ia'] });
  store.registrarChamadaIa({ id: chamadaId, orcamento, loteId: `lote-${id}`,
    iniciadaEm: inicio, terminadaEm, estado: 'ok', provedor: 'anthropic', modelo,
    versaoPrompt: prompt, latenciaMs: 1200, tokensEntrada: 10, tokensSaida: 5, custo: null });
  store.registrarEtapa(exec.id, { etapa: 'categorizacao_ia', estado: 'executed',
    avaliacao: 'matched', antes: { categoryId: null }, depois: { categoryId: categoria },
    proveniencia: 'ai', iaChamadaId: chamadaId, iaOrigem: 'provider',
    iaModelo: modelo, iaVersaoPrompt: prompt });
  store.encerrarExecucao(exec.id, { terminadaEm });
}

/**
 * Correção humana de categoria na trilha do razão, no banco.
 * @param {any} db @param {{chave: string, orcamento?: string, tx: string,
 *   criadoEm: string, antes: string, depois: string}} correcao
 */
function correcaoHumana(db, { chave, orcamento = ORCAMENTO, tx, criadoEm, antes, depois }) {
  const store = createEventosRazaoStore({ db });
  store.registrarIntencao({ orcamento, entidade: 'lancamento', entidadeId: tx,
    operacao: 'update', camposAlterados: ['category'], antes: { category: antes },
    depois: { category: depois }, ator: 'user', chaveIdempotencia: chave, criadoEm });
  store.confirmar(chave, criadoEm);
}

/**
 * Fontes do MCP lendo o SQLite real (trace e trilha do razão).
 * @param {any} db
 */
function fontesDoBanco(db) {
  const traco = createAutomacaoTraceStore({ db });
  const razao = createEventosRazaoStore({ db });
  return { ...fakeSources(), budgetId: () => ORCAMENTO,
    automacaoIa: async query => traco.consultarIa({ ...query, orcamentos: [ORCAMENTO] }),
    alteracoesRazao: async query =>
      razao.consultarAlteracoes({ ...query, orcamentos: [ORCAMENTO] }) };
}

/**
 * Cenário único: tx-1 recategorizado em julho com correção depois; tx-2 sem
 * recategorização (só uma recategorização no orçamento vizinho); tx-3 com
 * correção ENTRE as duas aplicações.
 * @param {any} db
 */
function cenario(db) {
  const store = createAutomacaoTraceStore({ db });
  aplicacao(store, { id: 'exec-junho-1', tx: 'tx-1', inicio: '2026-06-10T10:00:00.000Z',
    categoria: 'c-junho-1', chamadaId: 'call-junho-1' });
  aplicacao(store, { id: 'exec-julho-1', tx: 'tx-1', inicio: '2026-07-05T10:00:00.000Z',
    categoria: 'c-julho-1', chamadaId: 'call-julho-1', modelo: 'modelo-b',
    prompt: 'classify-categories@bbb222' });
  aplicacao(store, { id: 'exec-junho-2', tx: 'tx-2', inicio: '2026-06-12T10:00:00.000Z',
    categoria: 'c-junho-2', chamadaId: 'call-junho-2' });
  aplicacao(store, { id: 'exec-junho-3', tx: 'tx-3', inicio: '2026-06-14T10:00:00.000Z',
    categoria: 'c-junho-3', chamadaId: 'call-junho-3' });
  aplicacao(store, { id: 'exec-julho-3', tx: 'tx-3', inicio: '2026-07-08T10:00:00.000Z',
    categoria: 'c-julho-3', chamadaId: 'call-julho-3', modelo: 'modelo-b',
    prompt: 'classify-categories@bbb222' });
  // Mesmo lançamento e mesmo instante, mas em outro orçamento: não pode limitar.
  aplicacao(store, { id: 'exec-vizinho-2', orcamento: OUTRO, tx: 'tx-2',
    inicio: '2026-07-15T10:00:00.000Z', categoria: 'c-vizinho', chamadaId: 'call-vizinho' });
  // Evento antigo de outro lançamento: fixa o início da captura antes de junho,
  // para a ausência de evento dentro da janela ser prova e não desconhecido.
  correcaoHumana(db, { chave: 'captura-inicial', tx: 'tx-fora',
    criadoEm: '2026-05-31T23:00:00.000Z', antes: 'c-a', depois: 'c-b' });
  correcaoHumana(db, { chave: 'correcao-julho-1', tx: 'tx-1',
    criadoEm: '2026-07-10T11:00:00.000Z', antes: 'c-julho-1', depois: 'c-final-1' });
  correcaoHumana(db, { chave: 'correcao-tx-2', tx: 'tx-2',
    criadoEm: '2026-07-20T11:00:00.000Z', antes: 'c-junho-2', depois: 'c-final-2' });
  correcaoHumana(db, { chave: 'correcao-entre-3', tx: 'tx-3',
    criadoEm: '2026-06-20T11:00:00.000Z', antes: 'c-junho-3', depois: 'c-final-3' });
}

/** @param {any[]} rows @param {string} executionId */
const porExecucao = (rows, executionId) =>
  rows.find(row => row.executionId === executionId);

test('recategorização em julho encerra a revisão de junho nas duas janelas', async () => {
  const { db } = banco();
  cenario(db);
  const sources = fontesDoBanco(db);

  const junho = await runTool(sources, TOOL, JUNHO);
  assert.equal(junho.meta.de, '2026-06-01');
  assert.equal(junho.meta.ate, '2026-06-30');
  assert.equal(junho.rows.length, 3, 'só as aplicações de junho são publicadas');
  assert.deepEqual(junho.rows.map(row => row.executionId).sort(),
    ['exec-junho-1', 'exec-junho-2', 'exec-junho-3']);
  const junho1 = porExecucao(junho.rows, 'exec-junho-1');
  assert.equal(junho1.reviewed, false,
    'a correção de julho pertence à aplicação seguinte, não à de junho');
  assert.equal(junho1.corrected, false);
  assert.equal(junho1.reviewReason, null);
  assert.equal(porExecucao(junho.rows, 'exec-junho-2').reviewed, true,
    'sem recategorização posterior, a correção depois da janela revisa a aplicação');
  assert.equal(porExecucao(junho.rows, 'exec-junho-2').corrected, true);
  const junho3 = porExecucao(junho.rows, 'exec-junho-3');
  assert.equal(junho3.reviewed, true, 'evento entre as aplicações pertence à primeira');
  assert.equal(junho3.corrected, true);
  assert.equal(junho.summary.reviewedCount, 2);
  assert.equal(junho.summary.manualCorrectionCount, 2);
  assert.equal(junho.summary.unknownReviewCount, 0);
  assert.equal(junho.summary.observedCount, 3);
  assert.equal(junho.summary.callCount, 3);
  assert.equal(junho.summary.tokensIn, 30);
  assert.equal(junho.coverage.callCount, 3);
  assert.equal(junho.coverage.observedStageCount, 3);
  assert.equal(junho.coverage.windowEnd, '2026-06-30T23:59:59.999Z');
  assert.equal(junho.coverage.correctionTrail, 'ok');
  const publicado = JSON.stringify(junho);
  for (const fora of ['exec-julho-1', 'exec-julho-3', 'call-julho-1', 'call-julho-3',
    'call-vizinho']) {
    assert.equal(publicado.includes(fora), false,
      `limite posterior não pode publicar ${fora}`);
  }

  const ampliada = await runTool(sources, TOOL, JUNHO_E_JULHO);
  assert.equal(ampliada.rows.length, 5);
  const ampliada1 = porExecucao(ampliada.rows, 'exec-junho-1');
  assert.equal(ampliada1.reviewed, false,
    'a mesma execução mantém o resultado na janela ampliada');
  assert.equal(ampliada1.corrected, false);
  const julho1 = porExecucao(ampliada.rows, 'exec-julho-1');
  assert.equal(julho1.reviewed, true, 'a correção de julho pertence à aplicação de julho');
  assert.equal(julho1.corrected, true);
  const julho3 = porExecucao(ampliada.rows, 'exec-julho-3');
  assert.equal(julho3.reviewed, false, 'o evento anterior à aplicação de julho não a revisa');
  assert.equal(julho3.corrected, false);
  assert.equal(ampliada.summary.reviewedCount, 3);
  assert.equal(ampliada.summary.manualCorrectionCount, 3);
  assert.equal(ampliada.summary.callCount, 5);
  assert.equal(ampliada.summary.tokensIn, 50);
  db.close();
});

test('limite posterior não muda com filtro de modelo, grupo, lançamento ou página', async () => {
  const { db } = banco();
  cenario(db);
  const sources = fontesDoBanco(db);

  const porModelo = await runTool(sources, TOOL, { ...JUNHO, modelIds: ['modelo-a'] });
  assert.equal(porModelo.rows.length, 3);
  assert.equal(porExecucao(porModelo.rows, 'exec-junho-1').reviewed, false,
    'o modelo filtrado não perde o limite da execução de outro modelo');
  assert.equal(porModelo.summary.callCount, 3);
  assert.equal(porModelo.summary.tokensIn, 30);

  const porGrupo = await runTool(sources, TOOL, { ...JUNHO, groupBy: 'category' });
  assert.deepEqual(porGrupo.summary.groups.map(grupo => grupo.key).sort(),
    ['category:c-junho-1', 'category:c-junho-2', 'category:c-junho-3'],
  'categoria de julho não aparece nos grupos da janela curta');
  assert.equal(porExecucao(porGrupo.rows, 'exec-junho-1').reviewed, false);

  const porLancamento = await runTool(sources, TOOL, { ...JUNHO, transactionId: 'tx-1' });
  assert.equal(porLancamento.rows.length, 1);
  assert.equal(porLancamento.rows[0].reviewed, false);
  assert.equal(porLancamento.summary.callCount, 1,
    'a chamada de julho não entra no resumo do lançamento');
  assert.equal(porLancamento.summary.tokensIn, 10);
  assert.equal(JSON.stringify(porLancamento).includes('call-julho-1'), false);

  const primeira = await runTool(sources, TOOL, { ...JUNHO, limit: 1 });
  assert.equal(primeira.rows.length, 1);
  assert.ok(primeira.nextCursor, 'a página pequena continua paginando');
  assert.equal(primeira.summary.observedCount, 3, 'o resumo é da janela, não da página');
  const segunda = await runTool(sources, TOOL,
    { ...JUNHO, limit: 1, cursor: primeira.nextCursor });
  assert.equal(segunda.rows.length, 1);
  assert.notEqual(segunda.rows[0].key, primeira.rows[0].key);
  assert.equal(segunda.rows[0].startedAt.slice(0, 7), '2026-06');
  for (const row of [...primeira.rows, ...segunda.rows]) {
    assert.equal(row.startedAt.slice(0, 7), '2026-06',
      'nenhuma página publica a execução de julho');
  }
  assert.equal(JSON.stringify([primeira.rows, segunda.rows]).includes('2026-07'), false);
  db.close();
});
