'use strict';
// @ts-check
// Captura da categorização por IA (AUT-04): chamada real (lote) gravada uma vez,
// etapa por lançamento ligada à chamada e retenção junto do trace.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const {
  createAutomacaoTraceStore, expurgarAutomacaoNoBanco,
} = require('../actual/automacao-trace-store.js');
const { criarTraceAutomacao, registrarAutomacoesDaIA } =
  require('../actual/automacao-trace.js');

const ORCAMENTO = 'orcamento-sintetico';

function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automacao-ia-store-'));
  return { dir, db: openDatabase(path.join(dir, 'actualplus.sqlite')) };
}

/** @param {import('better-sqlite3').Database} db @param {string} [inicio] */
function storeDe(db, inicio = '2026-06-10T10:00:00.000Z') {
  let n = 0;
  return createAutomacaoTraceStore({
    db,
    agora: () => new Date(Date.parse(inicio) + n++ * 1000).toISOString(),
    id: () => `exec-${n++}`,
  });
}

/** @param {Partial<any>} [over] */
function chamada(over = {}) {
  return {
    orcamento: ORCAMENTO,
    loteId: 'lote-1',
    iniciadaEm: '2026-06-10T10:00:00.000Z',
    terminadaEm: '2026-06-10T10:00:01.200Z',
    estado: 'ok',
    provedor: 'anthropic',
    modelo: 'claude-sintetico',
    versaoPrompt: 'classify-categories@abc123',
    latenciaMs: 1200,
    tokensEntrada: 100,
    tokensSaida: 20,
    custo: null,
    ...over,
  };
}

/** @param {Partial<any>} [over] */
function etapa(over = {}) {
  return {
    etapa: 'categorizacao_ia',
    estado: 'executed',
    avaliacao: 'matched',
    antes: { categoryId: null },
    depois: { categoryId: 'c-food' },
    motivos: [],
    proveniencia: 'ai',
    iaChamadaId: 'chamada-1',
    iaOrigem: 'provider',
    iaModelo: 'claude-sintetico',
    iaVersaoPrompt: 'classify-categories@abc123',
    ...over,
  };
}

test('chamada real é gravada uma vez e cada etapa aponta para ela', () => {
  const { db } = banco();
  const store = storeDe(db);
  const exec = store.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: 'tx-1',
    versaoPipeline: '1.0.0', etapasEsperadas: ['categorizacao_ia'] });
  const gravada = store.registrarChamadaIa({ ...chamada(), id: 'chamada-1' });
  assert.equal(gravada.chamadaId, 'chamada-1');
  assert.equal(gravada.tokensEntrada, 100);
  assert.equal(gravada.tokensSaida, 20);
  assert.equal(gravada.custo, null);
  store.registrarEtapa(exec.id, etapa({ iaChamadaId: 'chamada-1' }));
  store.encerrarExecucao(exec.id);
  const leitura = store.consultarIa({ orcamentos: [ORCAMENTO],
    de: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  assert.equal(leitura.estado, 'ok');
  assert.equal(leitura.chamadas.length, 1);
  assert.equal(leitura.chamadas[0].modelo, 'claude-sintetico');
  assert.equal(leitura.execucoes.length, 1);
  const step = leitura.execucoes[0].steps.find(item => item.stage === 'categorizacao_ia');
  assert.equal(step.iaChamadaId, 'chamada-1');
  assert.equal(step.iaOrigem, 'provider');
  assert.equal(step.iaModelo, 'claude-sintetico');
  assert.equal(step.iaVersaoPrompt, 'classify-categories@abc123');
  assert.equal(leitura.inicioIa, '2026-06-10T10:00:00.000Z');
  db.close();
});

test('tokens explicitamente zero ficam zero; ausentes ficam null', () => {
  const { db } = banco();
  const store = storeDe(db);
  store.registrarChamadaIa({ ...chamada(), id: 'zero', tokensEntrada: 0, tokensSaida: 0 });
  store.registrarChamadaIa({ ...chamada(), id: 'ausente', tokensEntrada: null,
    tokensSaida: null });
  const leitura = store.consultarIa({ orcamentos: [ORCAMENTO],
    de: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  const zero = leitura.chamadas.find(item => item.chamadaId === 'zero');
  const ausente = leitura.chamadas.find(item => item.chamadaId === 'ausente');
  assert.equal(zero.tokensEntrada, 0);
  assert.equal(zero.tokensSaida, 0);
  assert.equal(ausente.tokensEntrada, null);
  assert.equal(ausente.tokensSaida, null);
  db.close();
});

test('expurgo da retenção remove chamadas junto do trace', () => {
  const { db } = banco();
  const store = storeDe(db);
  store.registrarChamadaIa({ ...chamada(), id: 'antiga' });
  const restante = store.registrarChamadaIa({ ...chamada(), id: 'nova',
    iniciadaEm: '2026-07-10T10:00:00.000Z' });
  const apagado = expurgarAutomacaoNoBanco(db, '2026-07-01T00:00:00.000Z');
  assert.equal(apagado.chamadas, 1);
  const leitura = store.consultarIa({ orcamentos: [ORCAMENTO],
    de: '2026-01-01T00:00:00.000Z', ate: '2026-12-31T23:59:59.999Z' });
  assert.deepEqual(leitura.chamadas.map(item => item.chamadaId), [restante.chamadaId]);
  db.close();
});

test('produtor registra a chamada uma vez e liga cache e provedor a cada lançamento', () => {
  const { db } = banco();
  const trace = criarTraceAutomacao({ db, orcamento: ORCAMENTO,
    agora: (() => { let n = 0; return () => `2026-06-10T10:00:0${n++}.000Z`; })(),
    id: (() => { let n = 0; return () => `id-${n++}`; })() });
  const transacoes = [
    { id: 'tx-1', amount: -1000, categoryId: null },
    { id: 'tx-2', amount: -2000, categoryId: null },
    { id: 'tx-3', amount: -3000, categoryId: 'c-old' },
  ];
  trace.garantir({ lancamentoId: 'tx-1' });
  trace.garantir({ lancamentoId: 'tx-2' });
  trace.garantir({ lancamentoId: 'tx-3' });
  registrarAutomacoesDaIA(trace, {
    transacoes,
    versaoPipeline: '1.0.0',
    resultado: {
      applied: [{ id: 'tx-1', categoryId: 'c-food', categoryName: 'Comida' }],
      skipped: [{ id: 'tx-3', reason: 'confiança abaixo do mínimo' }],
    },
    observacao: {
      chamada: { ...chamada(), id: 'chamada-batch' },
      origens: {
        'tx-1': { origem: 'provider', chamadaId: 'chamada-batch',
          modelo: 'claude-sintetico', versaoPrompt: 'classify-categories@abc123' },
        'tx-2': { origem: 'cache', chamadaId: 'chamada-antiga',
          modelo: 'gpt-sintetico', versaoPrompt: 'classify-categories@velho' },
        'tx-3': { origem: 'provider', chamadaId: 'chamada-batch',
          modelo: 'claude-sintetico', versaoPrompt: 'classify-categories@abc123' },
      },
    },
  });
  const leitura = storeDe(db).consultarIa({ orcamentos: [ORCAMENTO],
    de: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  assert.equal(leitura.chamadas.length, 1, 'uso do lote não é duplicado por lançamento');
  const porTx = new Map(leitura.execucoes.map(exec => [exec.transactionId, exec]));
  const etapa1 = porTx.get('tx-1').steps.find(step => step.stage === 'categorizacao_ia');
  const etapa2 = porTx.get('tx-2').steps.find(step => step.stage === 'categorizacao_ia');
  const etapa3 = porTx.get('tx-3').steps.find(step => step.stage === 'categorizacao_ia');
  assert.equal(etapa1.iaOrigem, 'provider');
  assert.equal(etapa1.iaChamadaId, 'chamada-batch');
  assert.equal(etapa2.iaOrigem, 'cache');
  assert.equal(etapa2.iaModelo, 'gpt-sintetico');
  assert.equal(etapa3.iaOrigem, 'provider');
  assert.equal(etapa3.status, 'skipped');
  db.close();
});

test('observação de chamada falha é registrada sem texto do erro', () => {
  const { db } = banco();
  const store = storeDe(db);
  const gravada = store.registrarChamadaIa({ ...chamada(),
    id: 'falha', estado: 'failed', motivo: 'ERRO_DE_REDE', modelo: null,
    tokensEntrada: null, tokensSaida: null, latenciaMs: null });
  assert.equal(gravada.estado, 'failed');
  assert.equal(gravada.motivo, 'ERRO_DE_REDE');
  assert.equal(JSON.stringify(gravada).includes('segredo'), false);
  db.close();
});

test('consultarIa é somente leitura: nenhum INSERT/UPDATE/DELETE no banco', () => {
  const { db } = banco();
  const store = storeDe(db);
  store.registrarChamadaIa({ ...chamada(), id: 'somente-leitura' });
  const escritas = [];
  const original = db.prepare.bind(db);
  db.prepare = sql => {
    if (/^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(sql)) escritas.push(sql);
    return original(sql);
  };
  try {
    store.consultarIa({ orcamentos: [ORCAMENTO], de: '2026-06-01T00:00:00.000Z',
      ate: '2026-06-30T23:59:59.999Z' });
  } finally { db.prepare = original; }
  assert.deepEqual(escritas, []);
  db.close();
});

test('identidade do produtor: chamadaId vira a chave; id explícito do store continua valendo', () => {
  const { db } = banco();
  const store = storeDe(db);
  const gravada = store.registrarChamadaIa({ ...chamada(), chamadaId: 'call-prod' });
  assert.equal(gravada.chamadaId, 'call-prod', 'o produtor emite chamadaId, não id');
  const repetida = store.registrarChamadaIa({ ...chamada(), chamadaId: 'call-prod',
    tokensEntrada: 999, tokensSaida: 999 });
  assert.equal(repetida.chamadaId, 'call-prod');
  assert.equal(repetida.tokensEntrada, 100, 'a mesma chamada não é regravada com uso novo');
  const doStore = store.registrarChamadaIa({ ...chamada(), id: 'legado', chamadaId: 'outro' });
  assert.equal(doStore.chamadaId, 'legado', 'usos do store que informam id são preservados');
  const leitura = store.consultarIa({ orcamentos: [ORCAMENTO],
    de: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  assert.deepEqual(leitura.chamadas.map(item => item.chamadaId).sort(), ['call-prod', 'legado']);
  db.close();
});

test('origem ausente não descarta a etapa: estado, motivo, proveniência e vínculo ficam', () => {
  const { db } = banco();
  const store = storeDe(db);
  const exec = store.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: 'tx-1',
    versaoPipeline: '1.0.0', etapasEsperadas: ['categorizacao_ia'] });
  const etapaGravada = store.registrarEtapa(exec.id, etapa({ estado: 'skipped',
    avaliacao: 'inconclusive', depois: undefined, motivos: ['sem_resposta_do_provedor'],
    iaOrigem: 'none' }));
  assert.equal(etapaGravada.status, 'skipped');
  assert.equal(etapaGravada.evaluation, 'inconclusive');
  assert.deepEqual(etapaGravada.reasonCodes, ['sem_resposta_do_provedor']);
  assert.equal(etapaGravada.provenance, 'ai');
  assert.equal(etapaGravada.iaChamadaId, 'chamada-1');
  assert.equal(etapaGravada.iaOrigem, undefined, 'origem ausente não é publicada');
  const fechada = store.encerrarExecucao(exec.id);
  assert.deepEqual(fechada.missingSteps, [], 'a etapa observada não vira etapa faltante');
  assert.equal(fechada.steps.length, 1, 'a etapa sem resposta continua no trace');
  db.close();
});

test('valores fora do vocabulário sanitizado são recusados ou limpos', () => {
  const { db } = banco();
  const store = storeDe(db);
  const gravada = store.registrarChamadaIa({ ...chamada(),
    id: 'limpa', modelo: `modelo\u0000 com controle ${'x'.repeat(300)}` });
  assert.equal(gravada.modelo.includes('\u0000'), false);
  assert.ok(gravada.modelo.length <= 120);
  assert.throws(() => store.registrarChamadaIa({ ...chamada(), id: 'ruim',
    tokensEntrada: -1 }), /tokens/i);
  assert.throws(() => store.registrarChamadaIa({ ...chamada(), id: 'ruim',
    estado: 'talvez' }), /estado/i);
  db.close();
});

/**
 * Execução com uma etapa de categorização por IA e, opcionalmente, a chamada.
 * @param {any} store @param {{id:string, orcamento?:string, lancamentoId:string,
 *   iniciadaEm:string, chamadaId?:string}} execucao
 */
function registrarCategorizacao(store, { id, orcamento = ORCAMENTO, lancamentoId,
  iniciadaEm, chamadaId = null }) {
  const exec = store.abrirExecucao({ id, orcamento, lancamentoId,
    versaoPipeline: '1.0.0', iniciadaEm, etapasEsperadas: ['categorizacao_ia'] });
  if (chamadaId) {
    store.registrarChamadaIa({ ...chamada(), id: chamadaId, orcamento,
      iniciadaEm });
  }
  store.registrarEtapa(exec.id, etapa({ iaChamadaId: chamadaId }));
  store.encerrarExecucao(exec.id, { terminadaEm: iniciadaEm });
}

test('consultarIa publica chamada referenciada fora da janela sem somá-la nem confundir com ausente', () => {
  const { db } = banco();
  const store = storeDe(db);
  store.registrarChamadaIa({ ...chamada(), id: 'call-mai',
    iniciadaEm: '2026-05-20T10:00:00.000Z', terminadaEm: '2026-05-20T10:00:01.000Z' });
  store.registrarChamadaIa({ ...chamada(), id: 'call-outro', orcamento: 'outro',
    iniciadaEm: '2026-05-20T10:00:00.000Z', terminadaEm: '2026-05-20T10:00:01.000Z' });
  const exec = store.abrirExecucao({ id: 'exec-jun', orcamento: ORCAMENTO,
    lancamentoId: 'tx-1', versaoPipeline: '1.0.0',
    iniciadaEm: '2026-06-10T10:00:00.000Z', etapasEsperadas: ['categorizacao_ia'] });
  store.registrarEtapa(exec.id, etapa({ iaChamadaId: 'call-mai', iaOrigem: 'cache' }));
  store.registrarEtapa(exec.id, etapa({ sequence: 2, iaChamadaId: 'call-outro',
    iaOrigem: 'cache' }));
  store.encerrarExecucao(exec.id, { terminadaEm: '2026-06-10T10:00:01.000Z' });
  const consulta = { orcamentos: [ORCAMENTO], de: '2026-06-01T00:00:00.000Z',
    ate: '2026-06-30T23:59:59.999Z' };
  const junho = store.consultarIa(consulta);
  assert.deepEqual(junho.chamadas, [], 'a chamada antiga não entra no uso da janela');
  assert.deepEqual(junho.chamadasForaDaJanela, [{ chamadaId: 'call-mai',
    iniciadaEm: '2026-05-20T10:00:00.000Z' }],
  'o vínculo histórico é distinguido de chamada ausente');
  // Depois do expurgo a linha some: o identificador referenciado volta a ser
  // apenas ausente, porque não há mais evidência de que existiu.
  expurgarAutomacaoNoBanco(db, '2026-06-01T00:00:00.000Z');
  assert.deepEqual(store.consultarIa(consulta).chamadasForaDaJanela, []);
  db.close();
});

test('próxima categorização depois de ate vira só limite, sem ampliar o universo', () => {
  const { db } = banco();
  const store = storeDe(db);
  registrarCategorizacao(store, { id: 'exec-jun', lancamentoId: 'tx-1',
    iniciadaEm: '2026-06-10T10:00:00.000Z', chamadaId: 'call-jun' });
  registrarCategorizacao(store, { id: 'exec-jul', lancamentoId: 'tx-1',
    iniciadaEm: '2026-07-05T10:00:00.000Z', chamadaId: 'call-jul' });
  registrarCategorizacao(store, { id: 'exec-sem-recat', lancamentoId: 'tx-2',
    iniciadaEm: '2026-06-12T10:00:00.000Z', chamadaId: 'call-jun-2' });
  registrarCategorizacao(store, { id: 'exec-outro-orcamento', orcamento: 'outro',
    lancamentoId: 'tx-2', iniciadaEm: '2026-07-20T10:00:00.000Z', chamadaId: 'call-b' });

  const junho = store.consultarIa({ orcamentos: [ORCAMENTO],
    de: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  assert.deepEqual(junho.execucoes.map(exec => exec.executionId), ['exec-jun', 'exec-sem-recat']);
  assert.deepEqual(junho.chamadas.map(call => call.chamadaId), ['call-jun', 'call-jun-2']);
  assert.deepEqual(junho.proximasCategorizacoes, [{ lancamentoId: 'tx-1',
    iniciadaEm: '2026-07-05T10:00:00.000Z' }],
  'só o lançamento com recategorização posterior, no orçamento consultado');

  const porLancamento = store.consultarIa({ orcamentos: [ORCAMENTO], transactionId: 'tx-1',
    de: '2026-06-01T00:00:00.000Z', ate: '2026-06-30T23:59:59.999Z' });
  assert.equal(porLancamento.execucoes.length, 1);
  assert.deepEqual(porLancamento.proximasCategorizacoes, [{ lancamentoId: 'tx-1',
    iniciadaEm: '2026-07-05T10:00:00.000Z' }],
  'o filtro de lançamento não esconde o próprio limite');

  const ampliada = store.consultarIa({ orcamentos: [ORCAMENTO],
    de: '2026-06-01T00:00:00.000Z', ate: '2026-07-31T23:59:59.999Z' });
  assert.equal(ampliada.execucoes.length, 3);
  assert.deepEqual(ampliada.proximasCategorizacoes, [],
    'a recategorização dentro da janela já é observação, não limite');
  db.close();
});

