'use strict';
// @ts-check
// MCP `automacao_ia` (AUT-04): diagnóstico observado da categorização por IA.
// Separa chamadas reais, hits de cache e etapas por lançamento; publica cobertura
// explícita, tokens zero × ausentes, custo por moeda/fonte e taxa só sobre revisão
// humana comprovada. Sem escrita, rede, provedor ou recategorização.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const MODULO = require('../daemon/ferramentas/modulos/92-automacao-ia.js');

const TOOL = 'automacao_ia';
const ORCAMENTO = 'orcamento-sintetico';
const JUNHO = { de: '2026-06-01', ate: '2026-06-30' };
const INICIO_IA = '2026-06-01T00:00:00.000Z';

/** @param {Partial<any>} [over] */
function chamada(over = {}) {
  return {
    chamadaId: 'call-1', loteId: 'lote-1', iniciadaEm: '2026-06-10T10:00:00.000Z',
    terminadaEm: '2026-06-10T10:00:01.200Z', provedor: 'anthropic', modelo: 'claude-a',
    versaoPrompt: 'classify-categories@aaa111', estado: 'ok', motivo: null,
    latenciaMs: 1200, tokensEntrada: 100, tokensSaida: 20, custo: null, ...over,
  };
}

/** @param {Partial<any>} [over] */
function etapa(over = {}) {
  return {
    sequence: 1, stage: 'categorizacao_ia', status: 'executed', ruleId: null,
    ruleRevision: null, evaluation: 'matched', before: { categoryId: null },
    after: { categoryId: 'c-food' }, reasonCodes: [], latencyMs: null, evidenceRef: null,
    provenance: 'ai', iaChamadaId: 'call-1', iaOrigem: 'provider', iaModelo: 'claude-a',
    iaVersaoPrompt: 'classify-categories@aaa111', ...over,
  };
}

/**
 * @param {{id?: string, executionId?: string, tx?: string, transactionId?: string,
 *   startedAt?: string, finishedAt?: string|null, status?: string, steps?: any[],
 *   amountCents?: number, currency?: string}} [over]
 */
function execucao(over = {}) {
  const base = {
    executionId: 'exec-1', transactionId: 'tx-1', trigger: 'tick',
    startedAt: '2026-06-10T10:00:00.000Z', finishedAt: '2026-06-10T10:00:02.000Z',
    pipelineVersion: '1.0.0', status: 'ok',
    expectedSteps: ['categorizacao_ia'], observedSteps: ['categorizacao_ia'], missingSteps: [],
    amountCents: -1000, currency: 'BRL', steps: [etapa()], ...over,
  };
  if (over.id && !over.executionId) base.executionId = over.id;
  if (over.tx && !over.transactionId) base.transactionId = over.tx;
  return { ...base, observedSteps: [...new Set(base.steps.map(step => step.stage))] };
}

/** @param {Partial<any>} [over] */
function evento(over = {}) {
  const base = {
    id: 'ev-1', entidade: 'lancamento', entidadeId: 'tx-1', operacao: 'update',
    camposAlterados: ['category'], antes: { category: null }, depois: { category: 'c-new' },
    antesDesconhecido: false, ator: 'user', proveniencia: null, execucaoId: null,
    chaveIdempotencia: 'k-1', estado: 'committed', criadoEm: '2026-06-10T11:00:00.000Z',
    confirmadoEm: '2026-06-10T11:00:00.000Z', seq: 1, ...over,
  };
  if (over.tx && !over.entidadeId) base.entidadeId = over.tx;
  return base;
}

/**
 * Fontes sintéticas no formato publicado pela fonte real.
 * @param {{execucoes?: any[], chamadas?: any[], eventos?: any[], estado?: string,
 *   motivo?: string, inicioIa?: string|null, inicioCaptura?: string,
 *   retencaoInicio?: string|null, parcial?: boolean,
 *   proximasCategorizacoes?: any[]}} [over]
 */
function fontes(over = {}) {
  const {
    execucoes = [], chamadas = [], eventos = [], estado = 'ok', motivo,
    inicioIa = INICIO_IA, inicioCaptura = INICIO_IA,
    retencaoInicio = null, parcial = false, proximasCategorizacoes = [],
  } = over;
  return {
    ...fakeSources(),
    budgetId: () => ORCAMENTO,
    automacaoIa: async query => {
      if (estado !== 'ok') return { estado, motivo, inicioIa, execucoes: [], chamadas: [] };
      const execucoesDaConsulta = execucoes.filter(item => (!query.de || item.startedAt >= query.de)
        && (!query.ate || item.startedAt <= query.ate)
        && (!query.transactionId || item.transactionId === query.transactionId));
      const chamadasDaJanela = chamadas.filter(item => (!query.de || item.iniciadaEm >= query.de)
        && (!query.ate || item.iniciadaEm <= query.ate));
      const idsDaJanela = new Set(chamadasDaJanela.map(item => item.chamadaId));
      const referenciadas = new Set();
      for (const exec of execucoesDaConsulta) {
        for (const step of exec.steps ?? []) {
          if (step.iaChamadaId) referenciadas.add(step.iaChamadaId);
        }
      }
      // Como o store: chamada referenciada que existe no histórico, mas fora da
      // janela, é publicada só para distinguir vínculo de chamada ausente.
      const foraDaJanela = chamadas.filter(item => referenciadas.has(item.chamadaId)
        && !idsDaJanela.has(item.chamadaId))
        .map(item => ({ chamadaId: item.chamadaId, iniciadaEm: item.iniciadaEm }));
      return {
        estado: 'ok', inicioIa,
        execucoes: execucoesDaConsulta,
        chamadas: chamadasDaJanela,
        chamadasForaDaJanela: foraDaJanela,
        proximasCategorizacoes: proximasCategorizacoes.filter(item =>
          (!query.transactionId || item.lancamentoId === query.transactionId)),
      };
    },
    alteracoesRazao: async query => {
      if (query.ator !== 'user') return { estado: 'ok', inicioCaptura,
        retencaoInicio, parcial: false, eventos: [] };
      return { estado: 'ok', inicioCaptura, retencaoInicio, parcial,
        eventos: eventos.filter(item => (!query.desde || item.criadoEm >= query.desde)
          && (!query.estados || query.estados.includes(item.estado))) };
    },
  };
}

/** @param {any} sources @param {any} [args] */
const ask = (sources, args = JUNHO) => runTool(sources, TOOL, args);

test('módulo publicado: filtros, agrupamentos e detalhe paginado', () => {
  assert.deepEqual(MODULO.definicoes.map(tool => tool.name), [TOOL]);
  const tool = MODULO.definicoes[0];
  assert.deepEqual(tool.inputSchema.required, ['de', 'ate']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),
    ['ate', 'cursor', 'de', 'groupBy', 'limit', 'modelIds', 'promptVersions',
      'transactionId']);
  assert.deepEqual(tool.inputSchema.properties.groupBy.enum,
    ['model', 'promptVersion', 'category', 'day']);
  assert.equal(tool.inputSchema.additionalProperties, false);
});

test('cache histórico: chamada ausente é partial; chamada conhecida fora da janela é vínculo legítimo', async () => {
  const cache = chamadaId => etapa({ sequence: 2, status: 'skipped',
    evaluation: 'not_matched', before: { categoryId: null }, after: null,
    iaChamadaId: chamadaId, iaOrigem: 'cache', iaModelo: 'gpt-old',
    iaVersaoPrompt: 'classify-categories@old' });

  const ausente = await ask(fontes({
    execucoes: [execucao({ steps: [cache('call-expurgada')] })],
  }));
  assert.equal(ausente.rows[0].linkState, 'missing');
  assert.equal(ausente.rows[0].coverageState, 'partial');
  assert.equal(ausente.rows[0].coverageReason, 'chamada_ausente');
  assert.equal(ausente.summary.groups[0].coverageState, 'partial');
  assert.equal(ausente.summary.groups[0].coverageReason, 'chamada_ausente');
  assert.equal(ausente.coverage.state, 'partial');
  assert.equal(ausente.coverage.reason, 'chamada_ausente');
  assert.equal(ausente.coverage.referencedCallCount, 1);
  assert.equal(ausente.coverage.missingCallCount, 1);
  assert.equal(ausente.coverage.callsOutsideWindow, 0);
  assert.equal(ausente.summary.callCount, 0);
  assert.equal(ausente.summary.linkedCallCount, 1);

  const fora = await ask(fontes({
    chamadas: [chamada({ chamadaId: 'call-hist',
      iniciadaEm: '2026-05-20T10:00:00.000Z', terminadaEm: '2026-05-20T10:00:01.000Z' })],
    execucoes: [execucao({ steps: [cache('call-hist')] })],
  }));
  assert.equal(fora.rows[0].linkState, 'outside_window');
  assert.equal(fora.rows[0].coverageState, 'complete');
  assert.equal(fora.coverage.state, 'complete');
  assert.equal(fora.coverage.referencedCallCount, 1);
  assert.equal(fora.coverage.callsOutsideWindow, 1);
  assert.equal(fora.coverage.missingCallCount, 0);
  assert.equal(fora.summary.callCount, 0, 'chamada antiga não vira chamada nova da janela');
  assert.equal(fora.summary.tokensIn, null, 'consumo da chamada antiga não é somado de novo');
  assert.equal(fora.summary.groups[0].tokensIn, null);
  assert.equal(fora.summary.groups[0].coverageState, 'complete');
});

test('grupos por modelo/prompt somam chamada da tela uma vez, com ou sem hit posterior', async () => {
  const tela = chamada({ chamadaId: 'call-tela', modelo: 'claude-tela',
    versaoPrompt: 'classify-categories@tela', tokensEntrada: 100, tokensSaida: 20,
    latenciaMs: 800, custo: { valor: 0.02, moeda: 'BRL', fonte: 'provedor' } });
  const cache = () => etapa({ sequence: 2, status: 'skipped', evaluation: 'not_matched',
    before: { categoryId: null }, after: null, iaChamadaId: 'call-tela',
    iaOrigem: 'cache', iaModelo: 'claude-tela',
    iaVersaoPrompt: 'classify-categories@tela' });

  const semHit = await ask(fontes({ chamadas: [tela] }));
  assert.equal(semHit.summary.callCount, 1);
  assert.equal(semHit.summary.tokensIn, 100);
  assert.equal(semHit.summary.latency.p50, 800);
  const grupoSemHit = semHit.summary.groups.find(group => group.modelId === 'claude-tela');
  assert.ok(grupoSemHit, 'chamada da tela sem etapa cria o grupo do modelo');
  assert.equal(grupoSemHit.callCount, 1);
  assert.equal(grupoSemHit.observedCount, 0);
  assert.equal(grupoSemHit.tokensIn, 100);
  assert.equal(grupoSemHit.latency.p50, 800);
  assert.deepEqual(grupoSemHit.costByCurrency,
    [{ currency: 'BRL', amount: 0.02, source: 'provedor', callCount: 1 }]);
  assert.deepEqual(semHit.summary.costByCurrency, grupoSemHit.costByCurrency,
    'grupo e resumo publicam o mesmo custo da chamada observada');

  const comHit = await ask(fontes({
    chamadas: [tela],
    execucoes: [execucao({ id: 'exec-cache', steps: [cache()] })],
  }));
  const grupoComHit = comHit.summary.groups.find(group => group.modelId === 'claude-tela');
  assert.equal(comHit.summary.callCount, 1);
  assert.equal(comHit.summary.linkedCallCount, 1);
  assert.equal(comHit.summary.tokensIn, 100, 'o hit de cache não duplica o consumo');
  assert.deepEqual(comHit.summary.costByCurrency, grupoComHit.costByCurrency);
  assert.equal(grupoComHit.callCount, 1);
  assert.equal(grupoComHit.cacheHitCount, 1);
  assert.equal(grupoComHit.tokensIn, 100);
  assert.equal(grupoComHit.latency.p50, 800);
  assert.equal(grupoComHit.tokenCoverage.calls, 1);
  assert.equal(grupoComHit.coverageState, 'complete');
  const porPrompt = await ask(fontes({
    chamadas: [tela],
    execucoes: [execucao({ id: 'exec-cache', steps: [cache()] })],
  }), { ...JUNHO, groupBy: 'promptVersion' });
  const grupoPrompt = porPrompt.summary.groups.find(group =>
    group.promptVersion === 'classify-categories@tela');
  assert.equal(grupoPrompt.callCount, 1);
  assert.equal(grupoPrompt.tokensIn, 100);

  const doisHits = await ask(fontes({
    chamadas: [tela],
    execucoes: [
      execucao({ id: 'exec-1', tx: 'tx-1', steps: [cache()] }),
      execucao({ id: 'exec-2', tx: 'tx-2', startedAt: '2026-06-10T10:05:00.000Z',
        steps: [cache()] }),
    ],
  }));
  assert.equal(doisHits.summary.callCount, 1);
  assert.equal(doisHits.summary.cacheHitCount, 2);
  assert.equal(doisHits.summary.tokensIn, 100, 'dois hits somam a mesma chamada uma vez');
  assert.equal(doisHits.summary.groups.length, 1);
  assert.equal(doisHits.summary.groups[0].callCount, 1);
  assert.equal(doisHits.summary.groups[0].tokensIn, 100);
  assert.deepEqual(doisHits.summary.costByCurrency,
    [{ currency: 'BRL', amount: 0.02, source: 'provedor', callCount: 1 }],
    'dois hits não duplicam custo');
  assert.deepEqual(doisHits.summary.groups[0].costByCurrency,
    doisHits.summary.costByCurrency);

  const filtrado = await ask(fontes({ chamadas: [tela] }), { ...JUNHO, modelIds: ['outro'] });
  assert.equal(filtrado.summary.callCount, 0);
  assert.deepEqual(filtrado.summary.groups, [], 'filtro de modelo continua valendo');
  const porLancamento = await ask(fontes({ chamadas: [tela] }),
    { ...JUNHO, transactionId: 'tx-sem-etapa' });
  assert.equal(porLancamento.summary.callCount, 0,
    'chamada sem vínculo de provedor não infla a consulta por lançamento');
});

test('grupo por modelo/prompt reflete chamada falha sem etapa e mantém válida completa', async () => {
  const falha = chamada({ chamadaId: 'call-falha', modelo: 'claude-falha',
    versaoPrompt: 'classify-categories@falha', estado: 'failed', motivo: 'HTTP_401',
    tokensEntrada: null, tokensSaida: null, custo: null });
  const valida = chamada({ chamadaId: 'call-valida', modelo: 'claude-valida',
    versaoPrompt: 'classify-categories@valida' });
  for (const groupBy of ['model', 'promptVersion']) {
    const comFalha = await ask(fontes({ chamadas: [falha] }), { ...JUNHO, groupBy });
    assert.equal(comFalha.summary.callCount, 1);
    assert.equal(comFalha.summary.observedCount, 0);
    assert.equal(comFalha.summary.groups.length, 1);
    const grupoFalha = comFalha.summary.groups[0];
    assert.equal(grupoFalha.observedCount, 0);
    assert.equal(grupoFalha.callCount, 1);
    assert.equal(grupoFalha.coverageState, 'partial');
    assert.equal(grupoFalha.coverageReason, 'chamadas_incompletas_na_janela');

    const semFalha = await ask(fontes({ chamadas: [valida] }), { ...JUNHO, groupBy });
    assert.equal(semFalha.summary.callCount, 1);
    assert.equal(semFalha.summary.groups.length, 1);
    const grupoValido = semFalha.summary.groups[0];
    assert.equal(grupoValido.observedCount, 0);
    assert.equal(grupoValido.callCount, 1);
    assert.equal(grupoValido.coverageState, 'complete');
    assert.equal(grupoValido.coverageReason, null);
  }
});

test('grupo misto soma chamadas distintas uma vez e alinha cobertura ao resumo', async () => {
  const ok = chamada({ chamadaId: 'call-ok', modelo: 'claude-misto',
    versaoPrompt: 'classify-categories@misto', tokensEntrada: 100, tokensSaida: 20 });
  const falha = chamada({ chamadaId: 'call-falha', modelo: 'claude-misto',
    versaoPrompt: 'classify-categories@misto',
    iniciadaEm: '2026-06-10T10:05:00.000Z', estado: 'failed', motivo: 'HTTP_401',
    tokensEntrada: null, tokensSaida: null, custo: null });
  const exec = execucao({ steps: [etapa({ iaChamadaId: 'call-ok',
    iaModelo: 'claude-misto', iaVersaoPrompt: 'classify-categories@misto' })] });
  for (const groupBy of ['model', 'promptVersion']) {
    const out = await ask(fontes({ chamadas: [ok, falha], execucoes: [exec] }),
      { ...JUNHO, groupBy });
    assert.equal(out.summary.observedCount, 1);
    assert.equal(out.summary.callCount, 2, 'cada chamada distinta entra uma vez no resumo');
    assert.equal(out.summary.linkedCallCount, 1);
    assert.equal(out.summary.tokensIn, 100);
    assert.equal(out.summary.tokensOut, 20);
    assert.equal(out.summary.groups.length, 1);
    const grupo = out.summary.groups[0];
    assert.equal(grupo.observedCount, 1);
    assert.equal(grupo.callCount, 2, 'cada chamada distinta entra uma vez no grupo');
    assert.equal(grupo.linkedCallCount, 1);
    assert.equal(grupo.tokensIn, 100);
    assert.equal(grupo.tokensOut, 20);
    assert.equal(grupo.coverageState, 'partial');
    assert.equal(grupo.coverageReason, 'chamadas_incompletas_na_janela');
    assert.equal(out.coverage.state, 'partial');
    assert.equal(out.coverage.reason, 'chamadas_incompletas_na_janela');
  }
});

test('filtro de modelo mantém o grupo e o uso apenas da chamada que casa', async () => {
  const chamadas = [chamada({ chamadaId: 'call-a', modelo: 'claude-a' }),
    chamada({ chamadaId: 'call-b', modelo: 'gpt-b', versaoPrompt: 'classify-categories@bbb',
      iniciadaEm: '2026-06-11T10:00:00.000Z' })];
  const out = await ask(fontes({ chamadas }), { ...JUNHO, modelIds: ['gpt-b'] });
  assert.deepEqual(out.summary.groups.map(group => group.modelId), ['gpt-b']);
  assert.equal(out.summary.callCount, 1);
  assert.equal(out.summary.tokensIn, 100);
  assert.equal(out.coverage.callCount, 1);
});

test('lote de duas transações conta uma chamada e o uso uma vez; cache fica separado', async () => {
  const fontesIa = fontes({
    chamadas: [chamada()],
    execucoes: [
      execucao({ id: 'exec-1', tx: 'tx-1', steps: [etapa({ sequence: 1 })] }),
      execucao({ id: 'exec-2', tx: 'tx-2', startedAt: '2026-06-10T10:00:10.000Z',
        steps: [etapa({ sequence: 1 })] }),
      execucao({ id: 'exec-3', tx: 'tx-3', startedAt: '2026-06-11T10:00:00.000Z',
        steps: [etapa({ sequence: 1, status: 'skipped', evaluation: 'not_matched',
          before: { categoryId: null }, after: null, iaChamadaId: 'call-antiga',
          iaOrigem: 'cache', iaModelo: 'gpt-old', iaVersaoPrompt: 'classify-categories@old' })] }),
    ],
  });
  const out = await ask(fontesIa);
  assert.equal(out.summary.callCount, 1, 'uma chamada para o lote');
  assert.equal(out.summary.observedCount, 3);
  assert.equal(out.summary.transactionCount, 3);
  assert.equal(out.summary.cacheHitCount, 1);
  assert.equal(out.summary.appliedCount, 2);
  assert.equal(out.summary.skippedCount, 1);
  assert.equal(out.summary.tokensIn, 100);
  assert.equal(out.summary.tokensOut, 20);
  assert.equal(out.summary.groups.length, 2, 'um grupo por modelo observado');
  const modeloA = out.summary.groups.find(group => group.modelId === 'claude-a');
  assert.equal(modeloA.callCount, 1);
  assert.equal(modeloA.observedCount, 2);
  assert.equal(out.rows.length, 3);
  assert.equal(out.rows.filter(row => row.origem === 'cache').length, 1);
  assert.equal(JSON.stringify(out).includes('LOJA'), false);
});

test('tokens zero informado ficam zero; uso ausente fica null e a cobertura é parcial', async () => {
  const fontesIa = fontes({
    chamadas: [
      chamada({ chamadaId: 'call-zero', modelo: 'modelo-zero', tokensEntrada: 0, tokensSaida: 0 }),
      chamada({ chamadaId: 'call-nulo', modelo: 'modelo-nulo', iniciadaEm: '2026-06-11T10:00:00.000Z',
        tokensEntrada: null, tokensSaida: null }),
    ],
    execucoes: [
      execucao({ id: 'exec-z', tx: 'tx-z', steps: [etapa({ iaChamadaId: 'call-zero', iaModelo: 'modelo-zero' })] }),
      execucao({ id: 'exec-n', tx: 'tx-n', startedAt: '2026-06-11T10:00:00.000Z',
        steps: [etapa({ iaChamadaId: 'call-nulo', iaModelo: 'modelo-nulo' })] }),
    ],
  });
  const out = await ask(fontesIa);
  const zero = out.summary.groups.find(group => group.modelId === 'modelo-zero');
  const nulo = out.summary.groups.find(group => group.modelId === 'modelo-nulo');
  assert.equal(zero.tokensIn, 0);
  assert.equal(zero.tokensOut, 0);
  assert.equal(nulo.tokensIn, null);
  assert.equal(nulo.tokensOut, null);
  assert.equal(nulo.tokenCoverage.state, 'unavailable');
  assert.equal(nulo.tokenCoverage.reason, 'tokens_nao_informados');
  assert.equal(out.summary.tokensIn, 0, 'a soma preserva o zero informado');
  assert.equal(out.summary.tokenCoverage.state, 'partial');
  assert.equal(out.summary.tokenCoverage.reportedCalls, 1);
  assert.equal(out.summary.tokenCoverage.calls, 2);
});

test('cobertura de tokens só é completa com entrada e saída em cada chamada', async () => {
  /** @param {{chamadaId: string, modelo: string, iniciadaEm?: string,
   *   tokensEntrada: number|null, tokensSaida: number|null}} item */
  const cenario = item => fontes({
    chamadas: [chamada(item)],
    execucoes: [execucao({ id: `exec-${item.chamadaId}`, tx: `tx-${item.chamadaId}`,
      steps: [etapa({ iaChamadaId: item.chamadaId, iaModelo: item.modelo })] })],
  });

  // Entrada e saída ausentes de forma cruzada: cada soma tem observação, mas
  // nenhuma chamada foi observada por inteiro.
  const cruzado = await ask(fontes({
    chamadas: [
      chamada({ chamadaId: 'call-in', modelo: 'modelo-in', tokensEntrada: 100, tokensSaida: null }),
      chamada({ chamadaId: 'call-out', modelo: 'modelo-out', tokensEntrada: null,
        tokensSaida: 20, iniciadaEm: '2026-06-10T11:00:00.000Z',
        terminadaEm: '2026-06-10T11:00:01.000Z' }),
    ],
    execucoes: [
      execucao({ id: 'exec-in', tx: 'tx-in', steps: [
        etapa({ iaChamadaId: 'call-in', iaModelo: 'modelo-in' })] }),
      execucao({ id: 'exec-out', tx: 'tx-out', startedAt: '2026-06-10T11:00:00.000Z',
        steps: [etapa({ iaChamadaId: 'call-out', iaModelo: 'modelo-out' })] }),
    ],
  }));
  assert.equal(cruzado.summary.tokensIn, 100);
  assert.equal(cruzado.summary.tokensOut, 20);
  assert.equal(cruzado.summary.tokenCoverage.state, 'partial',
    'somas incompletas não parecem totalmente observadas');
  assert.equal(cruzado.summary.tokenCoverage.reason, 'tokens_parciais');
  assert.equal(cruzado.summary.tokenCoverage.reportedCalls, 2);
  assert.equal(cruzado.summary.tokenCoverage.input.state, 'partial');
  assert.equal(cruzado.summary.tokenCoverage.input.reportedCalls, 1);
  assert.equal(cruzado.summary.tokenCoverage.output.state, 'partial');
  assert.equal(cruzado.summary.tokenCoverage.output.reportedCalls, 1);

  // Entrada e saída informadas com zero explícito: completo, zero preservado.
  const zeros = await ask(cenario({ chamadaId: 'call-zero', modelo: 'modelo-zero',
    tokensEntrada: 0, tokensSaida: 0 }));
  assert.equal(zeros.summary.tokensIn, 0);
  assert.equal(zeros.summary.tokensOut, 0);
  assert.equal(zeros.summary.tokenCoverage.state, 'complete');
  assert.equal(zeros.summary.tokenCoverage.reason, null);
  assert.equal(zeros.summary.tokenCoverage.input.state, 'complete');
  assert.equal(zeros.summary.tokenCoverage.output.state, 'complete');

  // Só um lado informado: o outro continua null e a cobertura é parcial.
  const soEntrada = await ask(cenario({ chamadaId: 'call-entrada', modelo: 'modelo-entrada',
    tokensEntrada: 50, tokensSaida: null }));
  assert.equal(soEntrada.summary.tokensIn, 50);
  assert.equal(soEntrada.summary.tokensOut, null);
  assert.equal(soEntrada.summary.tokenCoverage.state, 'partial');
  assert.equal(soEntrada.summary.tokenCoverage.input.state, 'complete');
  assert.equal(soEntrada.summary.tokenCoverage.output.state, 'unavailable');
  assert.equal(soEntrada.summary.tokenCoverage.output.reason, 'tokens_saida_nao_informados');

  // Nada informado: nenhuma soma vira zero e a cobertura é indisponível.
  const nada = await ask(cenario({ chamadaId: 'call-nada', modelo: 'modelo-nada',
    tokensEntrada: null, tokensSaida: null }));
  assert.equal(nada.summary.tokensIn, null);
  assert.equal(nada.summary.tokensOut, null);
  assert.equal(nada.summary.tokenCoverage.state, 'unavailable');
  assert.equal(nada.summary.tokenCoverage.reason, 'tokens_nao_informados');
  assert.equal(nada.summary.tokenCoverage.input.state, 'unavailable');
  assert.equal(nada.summary.tokenCoverage.output.state, 'unavailable');
});

test('lote compartilhado entre categorias não repete uso no grupo e o resumo conta uma vez', async () => {
  const fontesIa = fontes({
    chamadas: [chamada({ custo: { valor: 1, moeda: 'BRL', fonte: 'provedor' } })],
    execucoes: [
      execucao({ id: 'exec-1', tx: 'tx-1', steps: [etapa({ after: { categoryId: 'c-food' } })] }),
      execucao({ id: 'exec-2', tx: 'tx-2', startedAt: '2026-06-10T10:00:10.000Z',
        steps: [etapa({ after: { categoryId: 'c-home' } })] }),
    ],
  });
  const out = await ask(fontesIa, { ...JUNHO, groupBy: 'category' });
  assert.equal(out.summary.tokensIn, 100);
  assert.deepEqual(out.summary.costByCurrency,
    [{ currency: 'BRL', amount: 1, source: 'provedor', callCount: 1 }]);
  for (const group of out.summary.groups) {
    assert.equal(group.tokensIn, null);
    assert.equal(group.tokenCoverage.reason, 'lote_compartilhado');
    assert.equal(group.latency, null);
    assert.equal(group.latencyReason, 'lote_compartilhado');
    assert.deepEqual(group.costByCurrency, []);
    assert.equal(group.costCoverage.reason, 'lote_compartilhado');
  }
});

test('agrupa por modelo, versão do prompt, categoria e dia', async () => {
  const fontesIa = fontes({
    chamadas: [chamada(), chamada({ chamadaId: 'call-2', modelo: 'gpt-b',
      versaoPrompt: 'classify-categories@bbb222', iniciadaEm: '2026-06-11T10:00:00.000Z' })],
    execucoes: [
      execucao({ id: 'exec-1', tx: 'tx-1', steps: [etapa()] }),
      execucao({ id: 'exec-2', tx: 'tx-2', startedAt: '2026-06-11T10:00:00.000Z',
        steps: [etapa({ iaChamadaId: 'call-2', iaModelo: 'gpt-b',
          iaVersaoPrompt: 'classify-categories@bbb222', after: { categoryId: 'c-home' } })] }),
    ],
  });
  const porModelo = await ask(fontesIa);
  assert.deepEqual(porModelo.summary.groups.map(group => group.modelId).sort(),
    ['claude-a', 'gpt-b']);
  const porPrompt = await ask(fontesIa, { ...JUNHO, groupBy: 'promptVersion' });
  assert.deepEqual(porPrompt.summary.groups.map(group => group.promptVersion).sort(),
    ['classify-categories@aaa111', 'classify-categories@bbb222']);
  const porCategoria = await ask(fontesIa, { ...JUNHO, groupBy: 'category' });
  assert.deepEqual(porCategoria.summary.groups.map(group => group.categoryId).sort(),
    ['c-food', 'c-home']);
  const porDia = await ask(fontesIa, { ...JUNHO, groupBy: 'day' });
  assert.deepEqual(porDia.summary.groups.map(group => group.day).sort(),
    ['2026-06-10', '2026-06-11']);
});

test('modelIds, promptVersions e transactionId filtram sem perder a chamada do lote', async () => {
  const fontesIa = fontes({
    chamadas: [chamada(), chamada({ chamadaId: 'call-2', modelo: 'gpt-b',
      versaoPrompt: 'classify-categories@bbb222', iniciadaEm: '2026-06-11T10:00:00.000Z' })],
    execucoes: [
      execucao({ id: 'exec-1', tx: 'tx-1', steps: [etapa()] }),
      execucao({ id: 'exec-2', tx: 'tx-2', startedAt: '2026-06-11T10:00:00.000Z',
        steps: [etapa({ iaChamadaId: 'call-2', iaModelo: 'gpt-b',
          iaVersaoPrompt: 'classify-categories@bbb222' })] }),
    ],
  });
  const porModelo = await ask(fontesIa, { ...JUNHO, modelIds: ['gpt-b'] });
  assert.equal(porModelo.summary.observedCount, 1);
  assert.equal(porModelo.summary.callCount, 1);
  assert.equal(porModelo.summary.tokensIn, 100);
  const porPrompt = await ask(fontesIa, { ...JUNHO, promptVersions: ['classify-categories@aaa111'] });
  assert.equal(porPrompt.summary.observedCount, 1);
  const uma = await ask(fontesIa, { ...JUNHO, transactionId: 'tx-2' });
  assert.deepEqual(uma.rows.map(row => row.transactionId), ['tx-2']);
  assert.equal(uma.summary.callCount, 1);
});

test('taxa de correção só sobre revisão humana posterior; nota não comprova categoria', async () => {
  const execucoes = ['a', 'b', 'c'].map(letra => execucao({
    id: `exec-${letra}`, tx: `tx-${letra}`,
    startedAt: `2026-06-1${'abc'.indexOf(letra)}T10:00:00.000Z`,
    steps: [etapa({ iaChamadaId: 'call-1' })],
  }));
  const eventos = [
    evento({ id: 'ev-a', tx: 'tx-a', criadoEm: '2026-06-10T11:00:00.000Z' }),
    evento({ id: 'ev-b', tx: 'tx-b', criadoEm: '2026-06-11T11:00:00.000Z',
      camposAlterados: ['notes'], antes: { notes: null }, depois: { notes: 'x' } }),
  ];
  const out = await ask(fontes({ chamadas: [chamada()], execucoes, eventos }));
  assert.equal(out.summary.reviewedCount, 1, 'edição de nota não comprova revisão de categoria');
  assert.equal(out.summary.manualCorrectionCount, 1);
  assert.equal(out.summary.reviewedObservedCount, 1);
  assert.equal(out.summary.unknownReviewCount, 0);
  assert.equal(out.summary.correctionRate, 1);
  assert.equal(out.summary.rateReason, null);
  const nota = out.rows.find(row => row.transactionId === 'tx-b');
  assert.equal(nota.reviewed, false, 'nota sozinha é ausência de evento de categoria');
  assert.equal(nota.corrected, false);

  const semTrilha = await ask({ ...fontes({ chamadas: [chamada()], execucoes,
    eventos }), alteracoesRazao: async () => ({ estado: 'unavailable', motivo: 'fonte_indisponivel', eventos: [] }) });
  assert.equal(semTrilha.summary.reviewedCount, null);
  assert.equal(semTrilha.summary.manualCorrectionCount, null);
  assert.equal(semTrilha.summary.reviewedObservedCount, null);
  assert.equal(semTrilha.summary.unknownReviewCount, null);
  assert.equal(semTrilha.summary.correctionRate, null);
  assert.equal(semTrilha.summary.rateReason, 'revisao_nao_observada');
});

test('janela inteiramente anterior à cobertura deixa a revisão nula, nunca false', async () => {
  const fontesIa = fontes({
    inicioCaptura: '2026-07-01T00:00:00.000Z',
    parcial: true,
    chamadas: [chamada()],
    execucoes: [execucao({ steps: [etapa()] })],
    eventos: [],
  });
  const out = await ask(fontesIa);
  const [linha] = out.rows;
  assert.equal(linha.reviewed, null, 'fora da cobertura não prova ausência de revisão');
  assert.equal(linha.corrected, null);
  assert.equal(linha.reviewReason, 'revisao_fora_da_cobertura');
  assert.equal(out.summary.reviewedCount, null, 'total exato desconhecido não vira zero');
  assert.equal(out.summary.manualCorrectionCount, null);
  assert.equal(out.summary.reviewedObservedCount, 0, 'o observado continua publicado');
  assert.equal(out.summary.unknownReviewCount, 1);
  assert.equal(out.summary.correctionRate, null);
  assert.equal(out.summary.rateReason, 'sem_revisao');
  assert.equal(out.coverage.reviewCoverage.state, 'partial');
  assert.equal(out.coverage.reviewCoverage.observed, 0);
  assert.equal(out.coverage.reviewCoverage.unknown, 1);
});

test('janela mista publica observados e desconhecidos, com nulos nos totais exatos', async () => {
  const fontesIa = fontes({
    inicioCaptura: '2026-07-01T00:00:00.000Z',
    parcial: true,
    chamadas: [chamada({ iniciadaEm: '2026-06-10T10:00:00.000Z' })],
    execucoes: [
      execucao({ id: 'exec-antes', tx: 'tx-antes', finishedAt: '2026-06-10T10:00:02.000Z',
        steps: [etapa()] }),
      execucao({ id: 'exec-no-piso', tx: 'tx-piso', startedAt: '2026-07-01T00:00:00.000Z',
        finishedAt: '2026-07-01T00:00:02.000Z', steps: [etapa()] }),
      execucao({ id: 'exec-depois', tx: 'tx-depois', startedAt: '2026-07-02T10:00:00.000Z',
        finishedAt: '2026-07-02T10:00:02.000Z', steps: [etapa()] }),
      execucao({ id: 'exec-prova', tx: 'tx-prova', finishedAt: '2026-06-12T10:00:02.000Z',
        steps: [etapa()] }),
    ],
    eventos: [
      evento({ id: 'ev-depois', tx: 'tx-depois', criadoEm: '2026-07-02T11:00:00.000Z' }),
      evento({ id: 'ev-prova', tx: 'tx-prova', criadoEm: '2026-06-12T11:00:00.000Z' }),
    ],
  });
  const out = await ask(fontesIa, { de: '2026-06-01', ate: '2026-07-31' });
  const porTx = new Map(out.rows.map(row => [row.transactionId, row]));
  assert.equal(porTx.get('tx-antes').reviewed, null);
  assert.equal(porTx.get('tx-antes').reviewReason, 'revisao_fora_da_cobertura');
  assert.equal(porTx.get('tx-piso').reviewed, false, 'execução no piso já é observável');
  assert.equal(porTx.get('tx-piso').reviewReason, null);
  assert.equal(porTx.get('tx-depois').reviewed, true);
  assert.equal(porTx.get('tx-depois').corrected, true);
  assert.equal(porTx.get('tx-prova').reviewed, true,
    'mudança comprovada sobrevive à janela parcial');
  assert.equal(out.summary.reviewedCount, null, 'o total exato fica nulo com desconhecido');
  assert.equal(out.summary.manualCorrectionCount, null);
  assert.equal(out.summary.reviewedObservedCount, 2);
  assert.equal(out.summary.manualCorrectionObservedCount, 2);
  assert.equal(out.summary.unknownReviewCount, 1);
  assert.equal(out.summary.correctionRate, 1, 'a taxa usa só os casos comprovados');
  assert.equal(out.summary.rateReason, null);
  assert.equal(out.coverage.reviewCoverage.state, 'partial');
  assert.equal(out.coverage.reviewCoverage.observed, 3);
  assert.equal(out.coverage.reviewCoverage.unknown, 1);
});

test('evento depois da próxima categorização não revisa a aplicação anterior', async () => {
  const out = await ask(fontes({
    chamadas: [chamada()],
    execucoes: [
      execucao({ id: 'exec-1', tx: 'tx-1', startedAt: '2026-06-10T10:00:00.000Z',
        finishedAt: '2026-06-10T10:00:02.000Z', steps: [etapa()] }),
      execucao({ id: 'exec-2', tx: 'tx-1', startedAt: '2026-06-10T11:00:00.000Z',
        finishedAt: '2026-06-10T11:00:02.000Z', status: 'partial',
        steps: [etapa({ sequence: 2, status: 'skipped', evaluation: 'not_matched',
          before: { categoryId: 'c-food' }, after: null }) ] }),
    ],
    eventos: [evento({ id: 'ev-tarde', tx: 'tx-1', criadoEm: '2026-06-10T11:30:00.000Z' })],
  }));
  const primeira = out.rows.find(row => row.executionId === 'exec-1');
  assert.equal(primeira.reviewed, false, 'o limite é a próxima categorização do lançamento');
  assert.equal(primeira.corrected, false);
  assert.equal(out.summary.reviewedCount, 0);
  assert.equal(out.summary.unknownReviewCount, 0);
});

test('limite posterior à janela encerra a revisão sem virar observação publicada', async () => {
  const base = fontes({
    chamadas: [chamada()],
    execucoes: [execucao({ startedAt: '2026-06-10T10:00:00.000Z',
      finishedAt: '2026-06-10T10:00:02.000Z', steps: [etapa()] })],
    eventos: [evento({ criadoEm: '2026-07-10T11:00:00.000Z' })],
  });
  const comLimite = { ...base, automacaoIa: async query => ({ ...await base.automacaoIa(query),
    proximasCategorizacoes: [{ lancamentoId: 'tx-1',
      iniciadaEm: '2026-07-05T10:00:00.000Z' }] }) };
  const out = await ask(comLimite);
  assert.equal(out.rows[0].reviewed, false,
    'a recategorização de julho encerra a revisão de junho mesmo fora da janela');
  assert.equal(out.rows[0].corrected, false);
  assert.equal(out.summary.observedCount, 1, 'o limite não vira observação');
  assert.equal(out.summary.callCount, 1, 'o limite não vira chamada');
  assert.equal(out.summary.tokensIn, 100, 'o limite não entra no uso');
  assert.equal(out.summary.groups.length, 1, 'o limite não vira grupo');
  assert.equal(out.coverage.observedStageCount, 1);
  assert.equal(JSON.stringify(out).includes('2026-07-05'), false);

  const filtrado = await ask({ ...comLimite },
    { ...JUNHO, modelIds: ['claude-a'], groupBy: 'day' });
  assert.equal(filtrado.rows[0].reviewed, false, 'o filtro não perde o limite posterior');

  const semLimite = await ask(base);
  assert.equal(semLimite.rows[0].reviewed, true,
    'fonte antiga sem o campo mantém o limite só pelas observações da janela');
});

test('evento de categoria sem antes/depois conhecido não comprova revisão', async () => {
  const out = await ask(fontes({
    chamadas: [chamada()],
    execucoes: [execucao({ steps: [etapa()] })],
    eventos: [evento({ antesDesconhecido: true, antes: null })],
  }));
  assert.equal(out.rows[0].reviewed, false,
    'sem antes/depois conhecido não há evidência de revisão de categoria');
  assert.equal(out.summary.reviewedCount, 0);
  assert.equal(out.summary.unknownReviewCount, 0);
});

test('custos separados por moeda e fonte; chamada sem custo informado não vira zero', async () => {
  const fontesIa = fontes({
    chamadas: [
      chamada({ chamadaId: 'call-brl', custo: { valor: 1.5, moeda: 'BRL', fonte: 'provedor' } }),
      chamada({ chamadaId: 'call-usd', moeda: 'USD', iniciadaEm: '2026-06-11T10:00:00.000Z',
        custo: { valor: 2, moeda: 'USD', fonte: 'provedor' } }),
      chamada({ chamadaId: 'call-sem', iniciadaEm: '2026-06-12T10:00:00.000Z', custo: null }),
    ],
    execucoes: ['brl', 'usd', 'sem'].map((nome, i) => execucao({
      id: `exec-${nome}`, tx: `tx-${nome}`, startedAt: `2026-06-1${i}T10:00:00.000Z`,
      steps: [etapa({ iaChamadaId: `call-${nome}`, iaModelo: 'claude-a' })],
    })),
  });
  const out = await ask(fontesIa);
  assert.deepEqual(out.summary.costByCurrency, [
    { currency: 'BRL', amount: 1.5, source: 'provedor', callCount: 1 },
    { currency: 'USD', amount: 2, source: 'provedor', callCount: 1 },
  ]);
  assert.equal(out.summary.costCoverage.state, 'partial');
  assert.equal(out.summary.costCoverage.callsWithCost, 2);
  assert.equal(out.summary.costCoverage.calls, 3);
  const sem = out.summary.groups.find(group => group.callCount === 3);
  assert.equal(sem.costCoverage.reason, 'custo_parcial');
});

test('percentis publicam amostra e método; sem latência não há número', async () => {
  const latencias = [100, 200, 300, 400];
  const fontesIa = fontes({
    chamadas: latencias.map((latenciaMs, index) => chamada({
      chamadaId: `call-${index}`, iniciadaEm: `2026-06-1${index}T10:00:00.000Z`, latenciaMs,
    })),
    execucoes: latencias.map((_, index) => execucao({
      id: `exec-${index}`, tx: `tx-${index}`, startedAt: `2026-06-1${index}T10:00:00.000Z`,
      steps: [etapa({ iaChamadaId: `call-${index}` })],
    })),
  });
  const out = await ask(fontesIa);
  assert.deepEqual(out.summary.latency, { p50: 200, p90: 400, p95: 400,
    sample: 4, method: 'nearest_rank' });
  const semLatencia = await ask(fontes({
    chamadas: [chamada({ latenciaMs: null })],
    execucoes: [execucao({ steps: [etapa()] })],
  }));
  assert.equal(semLatencia.summary.latency, null);
  assert.equal(semLatencia.summary.latencyReason, 'latencia_nao_observada');
});

test('cobertura explícita: janela anterior à captura, metadados legados e fonte vazia', async () => {
  const fontesIa = fontes({
    inicioIa: '2026-06-10T10:00:00.000Z',
    chamadas: [chamada()],
    execucoes: [execucao({ steps: [etapa()] })],
  });
  const parcial = await ask(fontesIa);
  assert.equal(parcial.coverage.state, 'partial');
  assert.equal(parcial.coverage.reason, 'janela_anterior_ao_inicio_da_captura');
  assert.equal(parcial.coverage.captureStart, '2026-06-10T10:00:00.000Z');

  const legado = await ask(fontes({
    chamadas: [],
    execucoes: [execucao({ steps: [etapa({ iaChamadaId: null, iaOrigem: null,
      iaModelo: null, iaVersaoPrompt: null })] })],
  }));
  assert.equal(legado.coverage.state, 'partial');
  assert.equal(legado.coverage.reason, 'metadados_ia_incompletos');
  assert.equal(legado.summary.callCount, 0);
  assert.equal(legado.summary.cacheHitCount, 0);
  assert.equal(legado.summary.tokensIn, null);

  const vazio = await ask(fontes({ inicioIa: null }));
  assert.equal(vazio.coverage.state, 'empty');
  assert.equal(vazio.coverage.reason, 'sem_evidencia_ia');
  assert.equal(vazio.summary.correctionRate, null);

  const indisponivel = await ask(fontes({ estado: 'unavailable', motivo: 'orcamento_ambiguo' }));
  assert.equal(indisponivel.coverage.state, 'unavailable');
  assert.equal(indisponivel.coverage.reason, 'orcamento_ambiguo');
  assert.deepEqual(indisponivel.rows, []);
});

test('paginação estável e presa ao escopo, filtros e agrupamento', async () => {
  const chamadas = Array.from({ length: 3 }, (_, index) => chamada({
    chamadaId: `call-${index}`, iniciadaEm: `2026-06-1${index}T10:00:00.000Z` }));
  const execucoes = Array.from({ length: 3 }, (_, index) => execucao({
    id: `exec-${index}`, tx: `tx-${index}`, startedAt: `2026-06-1${index}T10:00:00.000Z`,
    steps: [etapa({ iaChamadaId: `call-${index}` })] }));
  const sources = fontes({ chamadas, execucoes });
  const primeira = await ask(sources, { ...JUNHO, limit: 1 });
  assert.equal(primeira.rows.length, 1);
  assert.ok(primeira.nextCursor);
  const segunda = await ask(sources, { ...JUNHO, limit: 1, cursor: primeira.nextCursor });
  assert.equal(segunda.rows.length, 1);
  assert.notEqual(segunda.rows[0].key, primeira.rows[0].key);
  await assert.rejects(ask(sources, { ...JUNHO, limit: 1, modelIds: ['outro'],
    cursor: primeira.nextCursor }), /invalid_cursor/);
  await assert.rejects(ask(sources, { ...JUNHO, groupBy: 'day', limit: 1,
    cursor: primeira.nextCursor }), /invalid_cursor/);
  await assert.rejects(ask(sources, { ...JUNHO, cursor: 'lixo' }), /invalid_cursor/);
});

test('argumentos inválidos são erro de ferramenta', async () => {
  const sources = fontes();
  await assert.rejects(ask(sources, {}), /de é obrigatório/);
  await assert.rejects(ask(sources, { de: '2026-06-05', ate: '2026-06-04' }), /anterior/);
  await assert.rejects(ask(sources, { ...JUNHO, groupBy: 'regra' }), /groupBy deve/);
  await assert.rejects(ask(sources, { ...JUNHO, limit: 0 }), /limit/);
  await assert.rejects(ask(sources, { ...JUNHO, limit: 51 }), /limit/);
});

test('a consulta não escreve, não chama rede, provedor nem recategoriza', async () => {
  const originalHttp = http.request;
  const originalHttps = https.request;
  const originalFetch = global.fetch;
  let rede = 0;
  // @ts-ignore
  http.request = () => { rede += 1; throw new Error('rede proibida'); };
  // @ts-ignore
  https.request = () => { rede += 1; throw new Error('rede proibida'); };
  // @ts-ignore
  global.fetch = async () => { rede += 1; throw new Error('rede proibida'); };
  const llm = require('../integrations/llm');
  const originalRequest = llm.llmRequest;
  const originalSuggest = llm.suggestCategories;
  let provedor = 0;
  llm.llmRequest = () => { provedor += 1; throw new Error('provedor proibido'); };
  llm.suggestCategories = () => { provedor += 1; throw new Error('provedor proibido'); };
  try {
    const sources = fontes({
      chamadas: [chamada()],
      execucoes: [execucao({ steps: [etapa()] })],
    });
    const escritas = [];
    for (const nome of ['write', 'save', 'apply', 'applyCategorizations', 'updateTransaction',
      'sync', 'recategorizar', 'reexecutar']) {
      sources[nome] = () => { escritas.push(nome); throw new Error('escrita proibida'); };
    }
    const out = await ask(sources);
    assert.equal(out.summary.callCount, 1);
    assert.equal(rede, 0);
    assert.equal(provedor, 0);
    assert.deepEqual(escritas, []);
  } finally {
    http.request = originalHttp;
    https.request = originalHttps;
    global.fetch = originalFetch;
    llm.llmRequest = originalRequest;
    llm.suggestCategories = originalSuggest;
  }
});
