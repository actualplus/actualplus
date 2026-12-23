'use strict';
// @ts-check
// MCP `automacao_metricas` (AUT-02): métricas de execução REAL das automações
// por regra, etapa e revisão, a partir do trace observado (AUT-01). Cobre
// U02.1–U02.6 e os extras do contrato, sem replay e sem escrita.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { openDatabase, getDb, closeDb } = require('../lib/db.js');
const { createAutomacaoTraceStore } = require('../actual/automacao-trace-store.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fontesExtras } = require('../daemon/ferramentas/fontes.js');
const { fakeSources } = require('./_mcp-fixture.js');
const MODULO = require('../daemon/ferramentas/modulos/94-automacao-metricas.js');

const TOOL = 'automacao_metricas';
const ORCAMENTO = 'orcamento-sintetico';
const JUNHO = { de: '2026-06-01', ate: '2026-06-30' };
const INICIO_TRACE = '2026-06-01T00:00:00.000Z';

/** Etapa do trace no formato publicado pelo store, com só o que a métrica lê. */
function etapa({ sequence = 1, stage = 'regra_gerenciada', status = 'executed', ruleId = 'r1',
  ruleRevision = 'rev-1', evaluation = 'matched', before = null, after = null,
  provenance = 'rule' } = {}) {
  return { sequence, stage, status, ruleId, ruleRevision, evaluation, before, after,
    reasonCodes: [], latencyMs: null, evidenceRef: null, provenance };
}

/** Execução observada; `amountCents`/`currency` vêm do enriquecimento da fonte. */
function execucao({ id = 'exec-1', tx = 'tx-1', startedAt = '2026-06-10T10:00:00.000Z',
  status = 'ok', amountCents = -150000, currency = 'BRL', steps = [] } = {}) {
  return { executionId: id, transactionId: tx, trigger: 'tick', startedAt,
    finishedAt: startedAt.replace(/T(\d{2}):(\d{2}):(\d{2})/, (_m, h, m, s) => `T${h}:${m}:${s}`),
    pipelineVersion: '1.0.0', status, expectedSteps: ['importacao', 'regra_gerenciada', 'categorizacao_ia'],
    observedSteps: [...new Set(steps.map(step => step.stage))], missingSteps: [],
    amountCents, currency, steps };
}

/** Evento da trilha do razão como `sources.alteracoesRazao` devolve. */
/** @param {any} [opcoes] */
function evento({ id = 'ev-1', tx = 'tx-1', criadoEm = '2026-06-10T11:00:00.000Z',
  camposAlterados = ['category'], antes = { category: null }, depois = { category: 'c1' },
  ator = 'user', estado = 'committed', operacao = 'update' } = {}) {
  return { id, entidade: 'lancamento', entidadeId: tx, operacao, camposAlterados,
    antes, depois, antesDesconhecido: false, ator, proveniencia: null, execucaoId: null,
    chaveIdempotencia: `k-${id}`, estado, criadoEm, confirmadoEm: criadoEm, seq: 1 };
}

/** Fontes sintéticas: trace em memória, catálogo de regras e trilha do razão. */
/** @param {any} [opcoes] */
function fontes({ execucoes = [], eventos = [], regras = [], gerenciadas = [],
  estado = 'ok', motivo, inicioTrace = INICIO_TRACE,
  inicioCaptura = INICIO_TRACE, retencaoInicio = null, parcial = false, motivoCorrecao } = {}) {
  return { ...fakeSources(),
    budgetId: () => ORCAMENTO,
    automacaoMetricas: async query => {
      if (estado !== 'ok') return { estado, motivo, inicioTrace, execucoes: [] };
      return { estado: 'ok', inicioTrace,
        execucoes: execucoes.filter(item => (!query.de || item.startedAt >= query.de)
          && (!query.ate || item.startedAt <= query.ate)) };
    },
    alteracoesRazao: async query => {
      if (query.ator !== 'user') return { estado: 'ok', inicioCaptura,
        retencaoInicio, parcial: false, eventos: [] };
      return { estado: 'ok', inicioCaptura, retencaoInicio, parcial,
        ...(parcial && motivoCorrecao ? { motivo: motivoCorrecao } : {}),
        eventos: eventos.filter(item => (!query.desde || item.criadoEm >= query.desde)
          && (!query.estados || query.estados.includes(item.estado))) };
    },
    rules: async () => regras,
    managedRules: async () => gerenciadas };
}

const ask = (sources, args = JUNHO) => runTool(sources, TOOL, args);
const regra = id => ({ id, stage: null, conditionsOp: 'and',
  conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
  actions: [{ field: 'category', op: 'set', value: 'c1' }] });
const gerenciada = id => ({ actualRuleId: id, adoptedAt: '2026-05-01T00:00:00.000Z' });

test('módulo publicado: nome, contrato e leitura', () => {
  assert.deepEqual(MODULO.definicoes.map(tool => tool.name), [TOOL]);
  const tool = MODULO.definicoes[0];
  assert.deepEqual(tool.inputSchema.required, ['de', 'ate']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),
    ['ate', 'cursor', 'de', 'groupBy', 'includeInactive', 'limit', 'ruleIds']);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.properties.groupBy.enum, ['rule', 'stage', 'revision']);
});

test('U02.1: 10 avaliações, 4 matches, 3 aplicações e 1 no-op dão 40% e 75%', async () => {
  /** @type {Array<[string, any]>} */
  const avaliacoes = [
    ['matched', { categoryId: 'c1' }], ['matched', { categoryId: 'c1' }],
    ['matched', { categoryId: 'c1' }], ['matched', null],
    ...Array.from({ length: 6 }, () => /** @type {[string, any]} */ (['not_matched', null])),
  ];
  const execucoes = avaliacoes.map(([evaluation, after], index) => execucao({
    id: `exec-${index}`, tx: `tx-${index}`, startedAt: `2026-06-1${index % 10}T10:00:00.000Z`,
    steps: [etapa({ evaluation, before: after ? { categoryId: null } : null, after })],
  }));
  const out = await ask(fontes({ execucoes, regras: [regra('r1')], gerenciadas: [gerenciada('r1')] }));
  const row = out.rows.find(item => item.ruleId === 'r1');
  assert.equal(row.evaluationCount, 10);
  assert.equal(row.matchCount, 4);
  assert.equal(row.appliedCount, 3);
  assert.equal(row.noOpCount, 1);
  assert.equal(row.matchRate, 0.4);
  assert.equal(row.applicationRate, 0.75);
  assert.equal(row.distinctTransactionCount, 10);
  assert.equal(row.lastEvaluatedAt, '2026-06-19T10:00:00.000Z');
  assert.equal(out.summary.matchRate, 0.4);
  assert.equal(out.summary.applicationRate, 0.75);
});

test('U02.2: override só quando uma etapa posterior altera o mesmo campo', async () => {
  const execucoes = [
    execucao({ id: 'exec-a', tx: 'tx-a', steps: [
      etapa({ sequence: 1, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
      etapa({ sequence: 2, stage: 'categorizacao_ia', ruleId: null, ruleRevision: null,
        provenance: 'ai', before: { categoryId: 'c1' }, after: { categoryId: 'c2' } }),
    ] }),
    execucao({ id: 'exec-b', tx: 'tx-b', steps: [
      etapa({ sequence: 1, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
      etapa({ sequence: 2, ruleId: 'r2', before: { notes: null }, after: { notes: 'editada' } }),
    ] }),
    execucao({ id: 'exec-c', tx: 'tx-c', steps: [
      etapa({ sequence: 1, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
      etapa({ sequence: 2, ruleId: 'r2', before: { categoryId: 'c1' }, after: { categoryId: 'c1' } }),
    ] }),
  ];
  const out = await ask(fontes({ execucoes, regras: [regra('r1'), regra('r2')],
    gerenciadas: [gerenciada('r1'), gerenciada('r2')] }));
  const r1 = out.rows.find(item => item.ruleId === 'r1');
  const r2 = out.rows.find(item => item.ruleId === 'r2');
  assert.equal(r1.overrideCount, 1);
  assert.equal(r2.overrideCount, 0);
  assert.equal(out.summary.overrideCount, 1);
});

test('U02.3: taxa de correção só sobre revisão humana observada depois da execução', async () => {
  const execucoes = ['a', 'b', 'c', 'd'].map(letra => execucao({ id: `exec-${letra}`, tx: `tx-${letra}`,
    steps: [etapa({ before: { categoryId: null }, after: { categoryId: 'c1' } })] }));
  const eventos = [
    evento({ id: 'ev-a', tx: 'tx-a', criadoEm: '2026-06-10T11:00:00.000Z' }),
    evento({ id: 'ev-b', tx: 'tx-b', criadoEm: '2026-06-10T09:00:00.000Z' }),
    evento({ id: 'ev-d', tx: 'tx-d', criadoEm: '2026-06-10T11:00:00.000Z', camposAlterados: ['notes'],
      antes: { notes: null }, depois: { notes: 'editada' } }),
  ];
  const out = await ask(fontes({ execucoes, eventos, regras: [regra('r1')],
    gerenciadas: [gerenciada('r1')] }));
  const row = out.rows.find(item => item.ruleId === 'r1');
  assert.equal(row.reviewedCount, 2);
  assert.equal(row.manualCorrectionCount, 1);
  assert.equal(row.correctionRate, 0.5);
  assert.equal(out.summary.reviewedCount, 2);
  assert.equal(out.summary.manualCorrectionCount, 1);
});

test('trilha do razão parcial: execução antes do piso sai do denominador da correção', async () => {
  const execucoes = [
    execucao({ id: 'exec-antiga', tx: 'tx-antiga', startedAt: '2026-06-10T10:00:00.000Z',
      steps: [etapa({ before: { categoryId: null }, after: { categoryId: 'c1' } })] }),
    execucao({ id: 'exec-recente', tx: 'tx-recente', startedAt: '2026-06-20T10:00:00.000Z',
      steps: [etapa({ before: { categoryId: null }, after: { categoryId: 'c1' } })] }),
  ];
  const eventos = [
    // Evento posterior ao piso não prova que as correções anteriores à retenção
    // existiram: a execução inteira fica fora da taxa, mesmo tendo revisão.
    evento({ id: 'ev-antiga', tx: 'tx-antiga', criadoEm: '2026-06-20T11:00:00.000Z',
      camposAlterados: ['notes'], antes: { notes: null }, depois: { notes: 'editada' } }),
    evento({ id: 'ev-recente', tx: 'tx-recente', criadoEm: '2026-06-20T11:00:00.000Z' }),
  ];
  const out = await ask(fontes({ execucoes, eventos, regras: [regra('r1')],
    gerenciadas: [gerenciada('r1')], inicioCaptura: '2026-06-01T00:00:00.000Z',
    retencaoInicio: '2026-06-15T00:00:00.000Z', parcial: true,
    motivoCorrecao: 'fora_da_retencao' }));
  const row = out.rows.find(item => item.ruleId === 'r1');
  assert.equal(row.reviewedCount, 1);
  assert.equal(row.manualCorrectionCount, 1);
  assert.equal(row.correctionRate, 1);
  assert.equal(out.summary.reviewedCount, 1);
  assert.equal(out.summary.manualCorrectionCount, 1);
  assert.equal(out.summary.correctionRate, 1);
  assert.equal(out.meta.coverage.corrections, 'partial');
  assert.equal(out.meta.coverage.correctionsReason, 'fora_da_retencao');
});

test('U02.4: regra sem cobertura histórica é not_observed, nunca never_used', async () => {
  const fontesBase = { regras: [regra('r-sem')], gerenciadas: [gerenciada('r-sem')] };
  const antes = await ask(fontes({ ...fontesBase, inicioTrace: '2026-06-10T12:00:00.000Z' }));
  assert.equal(antes.rows.find(item => item.ruleId === 'r-sem').coverageState, 'not_observed');
  assert.equal(antes.rows.find(item => item.ruleId === 'r-sem').coverageReason,
    'janela_anterior_ao_primeiro_trace');
  const depois = await ask(fontes({ ...fontesBase, inicioTrace: '2026-05-01T00:00:00.000Z' }));
  assert.equal(depois.rows.find(item => item.ruleId === 'r-sem').coverageState, 'never_used');
});

test('regra adotada sem etapa própria e com marcador nativo fica unavailable', async () => {
  const execucoes = [execucao({ id: 'exec-nativa', tx: 'tx-nativa', steps: [
    etapa({ sequence: 1, stage: 'importacao', ruleId: null, ruleRevision: null,
      evaluation: 'not_applicable', provenance: 'import', after: { categoryId: 'c1' } }),
    etapa({ sequence: 2, stage: 'regra_gerenciada', ruleId: null, ruleRevision: null,
      status: 'unavailable', evaluation: 'inconclusive', provenance: 'actual_native' }),
  ] })];
  const out = await ask(fontes({ execucoes, inicioTrace: '2026-05-01T00:00:00.000Z',
    regras: [regra('r-adotada')], gerenciadas: [gerenciada('r-adotada')] }));
  const row = out.rows.find(item => item.ruleId === 'r-adotada');
  assert.equal(row.coverageState, 'unavailable');
  assert.equal(row.coverageReason, 'regra_nativa_sem_hook');
});

test('marcador anônimo da etapa de regras fica unavailable e não vira avaliação', async () => {
  const execucoes = [execucao({ id: 'exec-nativa', tx: 'tx-nativa', steps: [
    etapa({ stage: 'regra_gerenciada', ruleId: null, ruleRevision: null,
      status: 'unavailable', evaluation: 'inconclusive', provenance: 'actual_native' }),
  ] })];
  const sources = fontes({ execucoes, inicioTrace: '2026-05-01T00:00:00.000Z' });
  const porRegra = await ask(sources);
  const grupo = porRegra.rows.find(row => row.key === 'stage:regra_gerenciada');
  assert.equal(grupo.coverageState, 'unavailable');
  assert.equal(grupo.evaluationCount, 0);
  assert.equal(grupo.matchCount, 0);
  assert.equal(grupo.matchRate, null);
  assert.equal(grupo.rateReasons.matchRate, 'sem_avaliacao');
  assert.equal(porRegra.summary.evaluationCount, 0);
  assert.equal(porRegra.summary.matchCount, 0);
  assert.equal(porRegra.summary.matchRate, null);
  const porEtapa = await ask(sources, { ...JUNHO, groupBy: 'stage' });
  const etapaRegra = porEtapa.rows.find(row => row.stage === 'regra_gerenciada');
  assert.equal(etapaRegra.coverageState, 'unavailable');
  assert.equal(etapaRegra.evaluationCount, 0);
  assert.equal(etapaRegra.matchRate, null);
});

test('U02.5: múltiplas moedas ficam separadas no volume', async () => {
  const execucoes = [
    execucao({ id: 'exec-brl', tx: 'tx-brl', amountCents: -10000, currency: 'BRL',
      steps: [etapa({ before: { categoryId: null }, after: { categoryId: 'c1' } })] }),
    execucao({ id: 'exec-usd', tx: 'tx-usd', amountCents: -2000, currency: 'USD',
      steps: [etapa({ before: { categoryId: null }, after: { categoryId: 'c1' } })] }),
  ];
  const out = await ask(fontes({ execucoes, regras: [regra('r1')], gerenciadas: [gerenciada('r1')] }));
  const row = out.rows.find(item => item.ruleId === 'r1');
  assert.deepEqual(row.volumeByCurrency, [
    { currency: 'BRL', transactionCount: 1, volume: 100 },
    { currency: 'USD', transactionCount: 1, volume: 20 },
  ]);
  assert.deepEqual(out.summary.volumeByCurrency.map(item => item.currency), ['BRL', 'USD']);
});

test('U02.6: regra apagada continua listada pela revisão histórica do trace', async () => {
  const execucoes = [execucao({ steps: [etapa({ ruleId: 'r-apagada', ruleRevision: 'rev-9',
    before: { categoryId: null }, after: { categoryId: 'c1' } })] })];
  const sources = fontes({ execucoes, regras: [], gerenciadas: [] });
  const porRevisao = await ask(sources, { ...JUNHO, groupBy: 'revision' });
  const row = porRevisao.rows.find(item => item.ruleId === 'r-apagada');
  assert.equal(row.ruleRevision, 'rev-9');
  assert.equal(row.appliedCount, 1);
  const porRegra = await ask(sources);
  assert.equal(porRegra.rows.find(item => item.ruleId === 'r-apagada').key, 'rule:r-apagada');
});

test('denominador zero vira taxa null com motivo, nunca 0 ou 100%', async () => {
  const out = await ask(fontes({ regras: [regra('r-sem')], gerenciadas: [gerenciada('r-sem')] }));
  const row = out.rows.find(item => item.ruleId === 'r-sem');
  assert.equal(row.matchRate, null);
  assert.equal(row.applicationRate, null);
  assert.equal(row.correctionRate, null);
  assert.deepEqual(row.rateReasons, {
    matchRate: 'sem_avaliacao', applicationRate: 'sem_match', correctionRate: 'sem_revisao',
  });
  assert.equal(row.manualCorrectionCount, 0);
});

test('lançamento em duas regras não duplica volume no resumo', async () => {
  const execucoes = [execucao({ id: 'exec-1', tx: 'tx-1', amountCents: -10000, steps: [
    etapa({ sequence: 1, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
    etapa({ sequence: 2, ruleId: 'r2', before: { notes: null }, after: { notes: 'x' } }),
  ] })];
  const out = await ask(fontes({ execucoes, regras: [regra('r1'), regra('r2')],
    gerenciadas: [gerenciada('r1'), gerenciada('r2')] }));
  assert.equal(out.summary.distinctTransactionCount, 1);
  assert.deepEqual(out.summary.volumeByCurrency,
    [{ currency: 'BRL', transactionCount: 1, volume: 100 }]);
  assert.match(out.summary.note, /não soma.*regras|não soma volumes/i);
});

test('conflito só é publicado quando as ações observadas divergem no mesmo campo', async () => {
  const execucoes = [
    execucao({ id: 'exec-conflito', tx: 'tx-1', steps: [
      etapa({ sequence: 1, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
      etapa({ sequence: 2, ruleId: 'r2', before: { categoryId: 'c1' }, after: { categoryId: 'c2' } }),
    ] }),
    execucao({ id: 'exec-igual', tx: 'tx-2', steps: [
      etapa({ sequence: 1, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
      etapa({ sequence: 2, ruleId: 'r2', before: { categoryId: null }, after: { categoryId: 'c1' } }),
    ] }),
  ];
  const out = await ask(fontes({ execucoes, regras: [regra('r1'), regra('r2')],
    gerenciadas: [gerenciada('r1'), gerenciada('r2')] }));
  assert.equal(out.potentialConflicts.length, 1);
  assert.equal(out.potentialConflicts[0].state, 'confirmed');
  assert.equal(out.potentialConflicts[0].field, 'categoryId');
  assert.deepEqual(out.potentialConflicts[0].ruleIds, ['r1', 'r2']);
  assert.deepEqual(out.potentialRedundancies, { state: 'not_implemented', rows: [] });
});

test('ruleIds restringe os conflitos às regras pedidas sem cortar as atribuições do conflito', async () => {
  const execucoes = [execucao({ id: 'exec-conflito', tx: 'tx-1', steps: [
    etapa({ sequence: 1, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
    etapa({ sequence: 2, ruleId: 'r2', before: { categoryId: 'c1' }, after: { categoryId: 'c2' } }),
  ] })];
  const sources = fontes({ execucoes, regras: [regra('r1'), regra('r2'), regra('x')],
    gerenciadas: [gerenciada('r1'), gerenciada('r2'), gerenciada('x')] });
  const semRelacao = await ask(sources, { ...JUNHO, ruleIds: ['x'] });
  assert.deepEqual(semRelacao.potentialConflicts, []);
  const comR1 = await ask(sources, { ...JUNHO, ruleIds: ['r1'] });
  assert.equal(comR1.potentialConflicts.length, 1);
  assert.deepEqual(comR1.potentialConflicts[0].ruleIds, ['r1', 'r2']);
  assert.equal(comR1.potentialConflicts[0].assignments.length, 2);
  const semFiltro = await ask(sources);
  assert.equal(semFiltro.potentialConflicts.length, 1);
});

test('agrupamento por etapa, filtro de regra, inativos e cursor assinado', async () => {
  const execucoes = [execucao({ steps: [
    etapa({ sequence: 1, stage: 'importacao', ruleId: null, ruleRevision: null,
      evaluation: 'not_applicable', provenance: 'import', before: { categoryId: null },
      after: { categoryId: null, amount: -1500 } }),
    etapa({ sequence: 2, ruleId: 'r1', before: { categoryId: null }, after: { categoryId: 'c1' } }),
    etapa({ sequence: 3, stage: 'categorizacao_ia', ruleId: null, ruleRevision: null,
      provenance: 'ai', before: { categoryId: 'c1' }, after: { categoryId: 'c2' } }),
  ] })];
  const sources = fontes({ execucoes, regras: [regra('r1'), regra('r2')],
    gerenciadas: [gerenciada('r1'), gerenciada('r2')] });
  const etapas = await ask(sources, { ...JUNHO, groupBy: 'stage' });
  assert.deepEqual(etapas.rows.map(row => row.stage).sort(),
    ['categorizacao_ia', 'importacao', 'regra_gerenciada']);
  const filtrado = await ask(sources, { ...JUNHO, ruleIds: ['r1'] });
  assert.deepEqual(filtrado.rows.map(row => row.ruleId), ['r1']);
  const semInativos = await ask(sources, { ...JUNHO, includeInactive: false });
  assert.equal(semInativos.rows.some(row => row.ruleId === 'r2'), false);
  const primeira = await ask(sources, { ...JUNHO, limit: 1 });
  assert.equal(primeira.rows.length, 1);
  assert.ok(primeira.nextCursor);
  const segunda = await ask(sources, { ...JUNHO, limit: 1, cursor: primeira.nextCursor });
  assert.equal(segunda.rows.length, 1);
  assert.notEqual(segunda.rows[0].key, primeira.rows[0].key);
  await assert.rejects(ask(sources, { ...JUNHO, limit: 1, cursor: 'lixo' }), /invalid_cursor/);
});

test('ruleIds filtra as etapas antes de agrupar por stage e revision', async () => {
  const execucoes = [execucao({ id: 'exec-r1-r2', steps: [
    etapa({ sequence: 1, stage: 'importacao', ruleId: null, ruleRevision: null,
      evaluation: 'not_applicable', provenance: 'import', before: null,
      after: { amount: -150000 } }),
    etapa({ sequence: 2, ruleId: 'r1', ruleRevision: 'rev-1',
      before: { categoryId: null }, after: { categoryId: 'c1' } }),
    etapa({ sequence: 3, ruleId: 'r2', ruleRevision: 'rev-2',
      before: { categoryId: 'c1' }, after: { categoryId: 'c2' } }),
  ] })];
  const sources = fontes({ execucoes, regras: [regra('r1'), regra('r2')],
    gerenciadas: [gerenciada('r1'), gerenciada('r2')] });
  const r1 = await ask(sources, { ...JUNHO, groupBy: 'stage', ruleIds: ['r1'] });
  const etapaR1 = r1.rows.find(row => row.stage === 'regra_gerenciada');
  assert.equal(etapaR1.evaluationCount, 1);
  assert.equal(etapaR1.matchCount, 1);
  assert.equal(etapaR1.appliedCount, 1);
  assert.equal(r1.summary.evaluationCount, 1);
  const r2 = await ask(sources, { ...JUNHO, groupBy: 'stage', ruleIds: ['r2'] });
  const etapaR2 = r2.rows.find(row => row.stage === 'regra_gerenciada');
  assert.equal(etapaR2.ruleId, 'r2');
  assert.equal(etapaR2.evaluationCount, 1);
  assert.equal(etapaR2.appliedCount, 1);
  assert.equal(r2.summary.evaluationCount, 1);
  const revisaoR1 = await ask(sources, { ...JUNHO, groupBy: 'revision', ruleIds: ['r1'] });
  assert.deepEqual(revisaoR1.rows.map(row => row.ruleId), ['r1']);
  assert.equal(revisaoR1.summary.evaluationCount, 1);
});

test('importação sem categoria seguida de IA categorizando não vira conflito', async () => {
  const execucoes = [execucao({ id: 'exec-ia', tx: 'tx-ia', steps: [
    etapa({ sequence: 1, stage: 'importacao', ruleId: null, ruleRevision: null,
      evaluation: 'not_applicable', provenance: 'import', before: null,
      after: { categoryId: null, amount: -150000 } }),
    etapa({ sequence: 2, stage: 'categorizacao_ia', ruleId: null, ruleRevision: null,
      evaluation: 'matched', provenance: 'ai', before: { categoryId: null },
      after: { categoryId: 'c1' } }),
  ] })];
  const out = await ask(fontes({ execucoes }));
  assert.deepEqual(out.potentialConflicts, []);
});

test('duas regras atribuindo categorias diferentes confirmam um conflito', async () => {
  const execucoes = [execucao({ id: 'exec-r1-r2', steps: [
    etapa({ sequence: 1, stage: 'importacao', ruleId: null, ruleRevision: null,
      evaluation: 'not_applicable', provenance: 'import', before: null,
      after: { categoryId: null, amount: -150000 } }),
    etapa({ sequence: 2, ruleId: 'r1', before: { categoryId: null },
      after: { categoryId: 'c1' } }),
    etapa({ sequence: 3, ruleId: 'r2', ruleRevision: 'rev-2', before: { categoryId: 'c1' },
      after: { categoryId: 'c2' } }),
  ] })];
  const out = await ask(fontes({ execucoes, regras: [regra('r1'), regra('r2')],
    gerenciadas: [gerenciada('r1'), gerenciada('r2')] }));
  assert.equal(out.potentialConflicts.length, 1);
  assert.equal(out.potentialConflicts[0].state, 'confirmed');
  assert.equal(out.potentialConflicts[0].field, 'categoryId');
  assert.deepEqual(out.potentialConflicts[0].ruleIds, ['r1', 'r2']);
  assert.equal(out.potentialConflicts[0].assignments.length, 2);
});

test('meta.coverage publica o início do trace e as execuções parciais/falhas', async () => {
  const execucoes = [
    execucao({ id: 'exec-parcial', status: 'partial' }),
    execucao({ id: 'exec-falha', status: 'failed' }),
  ];
  const out = await ask(fontes({ execucoes, inicioTrace: '2026-06-05T12:00:00.000Z' }));
  assert.equal(out.meta.coverage.traceStart, '2026-06-05T12:00:00.000Z');
  assert.equal(out.meta.coverage.partialExecutions, 1);
  assert.equal(out.meta.coverage.failedExecutions, 1);
  assert.equal(out.meta.coverage.state, 'partial');
  assert.equal(out.meta.source, 'observed');
  assert.equal(out.meta.replay, false);
  assert.equal(out.meta.coverage.corrections, 'ok');
});

test('fonte indisponível não vira zero: contagens null e cobertura unavailable', async () => {
  const out = await ask(fontes({ estado: 'unavailable', motivo: 'orcamento_ambiguo',
    regras: [regra('r1')], gerenciadas: [gerenciada('r1')] }));
  const row = out.rows.find(item => item.ruleId === 'r1');
  assert.equal(row.coverageState, 'unavailable');
  assert.equal(row.evaluationCount, null);
  assert.equal(row.matchRate, null);
  assert.equal(out.meta.coverage.state, 'unavailable');
});

test('consulta é somente leitura e não abre rede', async () => {
  const original = global.fetch;
  let tentou = false;
  global.fetch = async () => { tentou = true; throw new Error('rede proibida'); };
  try {
    const execucoes = [execucao({ steps: [etapa({ before: { categoryId: null },
      after: { categoryId: 'c1' } })] })];
    const out = await ask(fontes({ execucoes, regras: [regra('r1')],
      gerenciadas: [gerenciada('r1')] }));
    assert.equal(out.rows[0].appliedCount, 1);
    assert.equal(tentou, false);
  } finally { global.fetch = original; }
});

test('store: consultarMetricas lê só a janela e o orçamento, com o primeiro trace', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-automacao-metricas-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const store = createAutomacaoTraceStore({ db, agora: () => '2026-06-10T10:00:00.000Z',
    id: () => `exec-${Math.random().toString(16).slice(2)}` });
  const criar = (orcamento, lancamentoId, iniciadaEm) => {
    const exec = store.abrirExecucao({ orcamento, lancamentoId, iniciadaEm,
      versaoPipeline: '1.0.0' });
    store.registrarEtapa(exec.executionId, { etapa: 'regra_gerenciada', estado: 'executed',
      avaliacao: 'matched', regraId: 'r1', regraRevisao: 'rev-1',
      antes: { categoryId: null }, depois: { categoryId: 'c1' } });
    store.encerrarExecucao(exec.executionId, { estadoFinal: { categoryId: 'c1' } });
    return exec.executionId;
  };
  criar(ORCAMENTO, 'tx-antes', '2026-05-10T10:00:00.000Z');
  criar(ORCAMENTO, 'tx-janela', '2026-06-10T10:00:00.000Z');
  criar('outro', 'tx-fora', '2026-06-10T10:00:00.000Z');
  const antes = db.prepare('SELECT COUNT(*) AS n FROM automacao_etapas').get().n;
  const leitura = store.consultarMetricas({ orcamentos: [ORCAMENTO],
    de: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  assert.equal(leitura.estado, 'ok');
  assert.equal(leitura.inicioTrace, '2026-05-10T10:00:00.000Z');
  assert.deepEqual(leitura.execucoes.map(item => item.transactionId), ['tx-janela']);
  assert.equal(leitura.execucoes[0].steps[0].ruleId, 'r1');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM automacao_etapas').get().n, antes,
    'a consulta não grava etapa');
});

test('fonte de produção lê a janela do banco local e enriquece valor e moeda', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-automacao-metricas-prod-'));
  const salvo = { ...config.actualBudget };
  const db = getDb();
  t.after(() => {
    Object.assign(config.actualBudget, salvo);
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const pasta = path.join(dir, 'local-casa');
  fs.mkdirSync(pasta);
  const budgetDb = new Database(path.join(pasta, 'db.sqlite'));
  budgetDb.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  budgetDb.exec(`INSERT INTO accounts (id, name, offbudget) VALUES ('a1', 'Conta Exemplo', 0);
    INSERT INTO transactions (id, acct, date, amount) VALUES ('tx-1', 'a1', 20260610, -150000);`);
  budgetDb.close();
  Object.assign(config.actualBudget, { ...salvo, budgetId: 'Casa', budgetName: 'Casa',
    dataDir: dir, directDbPath: '' });

  db.prepare('DELETE FROM automacao_etapas').run();
  db.prepare('DELETE FROM automacao_execucoes').run();
  const store = createAutomacaoTraceStore({ db, agora: () => '2026-06-10T10:00:00.000Z' });
  const exec = store.abrirExecucao({ orcamento: 'Casa', lancamentoId: 'tx-1',
    versaoPipeline: '1.0.0', estadoEntrada: { categoryId: null } });
  store.registrarEtapa(exec.executionId, { etapa: 'regra_gerenciada', estado: 'executed',
    avaliacao: 'matched', regraId: 'r1', regraRevisao: 'rev-1',
    antes: { categoryId: null }, depois: { categoryId: 'c1' } });
  store.encerrarExecucao(exec.executionId, { estadoFinal: { categoryId: 'c1' } });

  const out = await runTool(fontesExtras(), TOOL, JUNHO);
  const row = out.rows.find(item => item.ruleId === 'r1');
  assert.equal(row.appliedCount, 1);
  assert.deepEqual(row.volumeByCurrency, [{ currency: 'BRL', transactionCount: 1, volume: 1500 }]);
});
