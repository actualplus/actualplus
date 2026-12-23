'use strict';
// @ts-check
// AUT-01: trace das automações aplicadas a um lançamento. Store, produtor
// tolerante, revisão congelada, isolamento entre orçamentos e retenção fiscal.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const {
  createAutomacaoTraceStore, GATILHOS, ETAPAS, ESTADOS_ETAPA, AVALIACOES,
} = require('../actual/automacao-trace-store.js');
const { criarTraceAutomacao, registrarAutomacoesDaImportacao, registrarAutomacoesDaIA } =
  require('../actual/automacao-trace.js');

const ORCAMENTO = 'orcamento-sintetico';
const OUTRO = 'outro-orcamento';
const TX = 'tx-1';

function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automacao-trace-'));
  return { dir, db: openDatabase(path.join(dir, 'actualplus.sqlite')) };
}

function store(db, inicio = '2026-06-12T10:00:00.000Z') {
  let n = 0;
  return createAutomacaoTraceStore({
    db,
    agora: () => new Date(Date.parse(inicio) + (n++) * 1000).toISOString(),
    id: () => `exec-${n++}`,
  });
}

function etapa(over = {}) {
  return {
    etapa: 'categorizacao_ia', estado: 'executed', avaliacao: 'matched',
    antes: { categoryId: null }, depois: { categoryId: 'c-food' },
    motivos: [], proveniencia: 'ai', ...over,
  };
}

test('constantes publicadas: gatilhos, etapas, estados e avaliações', () => {
  assert.deepEqual([...GATILHOS], ['tick', 'manual', 'conta', 'extrato', 'reprocessamento']);
  assert.deepEqual([...ETAPAS], ['importacao', 'regra_gerenciada', 'categorizacao_ia']);
  assert.deepEqual([...ESTADOS_ETAPA], ['executed', 'skipped', 'failed', 'unavailable']);
  assert.deepEqual([...AVALIACOES], ['matched', 'not_matched', 'inconclusive', 'not_applicable']);
});

test('abre execução, registra etapas e devolve a última execução com estado final', () => {
  const { db } = banco();
  const s = store(db);
  const exec = s.abrirExecucao({
    orcamento: ORCAMENTO, lancamentoId: TX, gatilho: 'tick', versaoPipeline: '1.0.0',
    estadoEntrada: { categoryId: null, amount: -1500 }, execucaoColetaId: 'coleta-1',
  });
  assert.equal(exec.id, 'exec-1');
  assert.equal(exec.estado, 'running');
  s.registrarEtapa({ execucaoId: exec.id, ...etapa({ sequencia: 1 }) });
  s.registrarEtapa(exec.id, etapa({ sequencia: 2, etapa: 'regra_gerenciada', estado: 'unavailable',
    avaliacao: 'inconclusive', antes: null, depois: null, motivos: ['avaliacao_nativa_nao_expoe_regra'],
    proveniencia: 'actual_native' }));
  const fechada = s.encerrarExecucao(exec.id, {
    estadoFinal: { categoryId: 'c-food', amount: -1500 }, terminadaEm: '2026-06-12T10:00:05.000Z',
  });
  assert.equal(fechada.estado, 'partial', 'etapa esperada sem observação deixa a execução partial');

  const leitura = s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX });
  assert.equal(leitura.estado, 'ok');
  assert.equal(leitura.execucoes.length, 1);
  const [primeira] = leitura.execucoes;
  assert.equal(primeira.executionId, exec.id);
  assert.equal(primeira.transactionId, TX);
  assert.equal(primeira.trigger, 'tick');
  assert.equal(primeira.pipelineVersion, '1.0.0');
  assert.deepEqual(primeira.inputState, { categoryId: null, amount: -1500 });
  assert.deepEqual(primeira.finalState, { categoryId: 'c-food', amount: -1500 });
  assert.deepEqual(primeira.observedSteps, ['categorizacao_ia', 'regra_gerenciada']);
  assert.deepEqual(primeira.missingSteps, ['importacao']);
  assert.equal(primeira.execucaoColetaId, 'coleta-1');
  assert.deepEqual(primeira.steps.map(step => step.sequence), [1, 2]);
  assert.deepEqual(primeira.steps[0], {
    sequence: 1, stage: 'categorizacao_ia', status: 'executed', ruleId: null,
    ruleRevision: null, evaluation: 'matched', before: { categoryId: null },
    after: { categoryId: 'c-food' }, reasonCodes: [], latencyMs: null,
    evidenceRef: null, provenance: 'ai',
  });
  assert.equal(primeira.steps[1].status, 'unavailable');
  assert.equal(primeira.steps[1].evaluation, 'inconclusive');
  db.close();
});

test('antes/depois guardam só os campos alterados; ausente e null continuam distintos', () => {
  const { db } = banco();
  const s = store(db);
  const exec = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0' });
  s.registrarEtapa(exec.id, etapa({ antes: { categoryId: null, notes: 'a', payeeId: 'p1' },
    depois: { categoryId: 'c-food', notes: 'a', payeeId: null } }));
  const [lida] = s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX }).execucoes;
  // A leitura publica `before`/`after` (nomes do contrato), já filtrados.
  assert.deepEqual(lida.steps[0].before, { categoryId: null, payeeId: 'p1' });
  assert.deepEqual(lida.steps[0].after, { categoryId: 'c-food', payeeId: null });
  db.close();
});

test('U01.1: duas regras no mesmo campo aparecem e a vencedora é a última transição observada', () => {
  const { db } = banco();
  const s = store(db);
  const exec = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0',
    etapasEsperadas: ['regra_gerenciada'] });
  s.registrarEtapa(exec.id, etapa({ sequencia: 1, etapa: 'regra_gerenciada', regraId: 'r1',
    regraRevisao: 'rev-1', proveniencia: 'rule',
    antes: { categoryId: null }, depois: { categoryId: 'c-a' } }));
  s.registrarEtapa(exec.id, etapa({ sequencia: 2, etapa: 'regra_gerenciada', regraId: 'r2',
    regraRevisao: 'rev-2', proveniencia: 'rule',
    antes: { categoryId: 'c-a' }, depois: { categoryId: 'c-b' } }));
  s.encerrarExecucao(exec.id, { estadoFinal: { categoryId: 'c-b' } });
  const [lida] = s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX }).execucoes;
  assert.deepEqual(lida.steps.map(step => [step.ruleId, step.evaluation, step.winner]),
    [['r1', 'matched', false], ['r2', 'matched', true]]);
  assert.equal(lida.winnerRuleId, 'r2');
  db.close();
});

test('U01.2: revisão da regra fica congelada na execução; mudança posterior não reescreve o passado', () => {
  const { db } = banco();
  const s = store(db);
  const antiga = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0',
    etapasEsperadas: ['regra_gerenciada'] });
  s.registrarEtapa(antiga.id, etapa({ etapa: 'regra_gerenciada', regraId: 'r1', regraRevisao: 'rev-antiga',
    proveniencia: 'rule', antes: { categoryId: null }, depois: { categoryId: 'c-a' } }));
  s.encerrarExecucao(antiga.id, { estadoFinal: { categoryId: 'c-a' } });
  const nova = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0',
    etapasEsperadas: ['regra_gerenciada'] });
  s.registrarEtapa(nova.id, etapa({ etapa: 'regra_gerenciada', regraId: 'r1', regraRevisao: 'rev-nova',
    proveniencia: 'rule', antes: { categoryId: null }, depois: { categoryId: 'c-b' } }));
  s.encerrarExecucao(nova.id, { estadoFinal: { categoryId: 'c-b' } });
  const historico = s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX,
    incluirHistorico: true, limite: 10 }).execucoes;
  assert.equal(historico.length, 2);
  assert.equal(historico[0].executionId, nova.id);
  assert.equal(historico[0].steps[0].ruleRevision, 'rev-nova');
  assert.equal(historico[1].executionId, antiga.id);
  assert.equal(historico[1].steps[0].ruleRevision, 'rev-antiga');
  db.close();
});

test('U01.3: IA pulada registra motivo observado; U01.4 falha registra etapa e estado real', () => {
  const { db } = banco();
  const s = store(db);
  const pulada = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0',
    etapasEsperadas: ['categorizacao_ia'] });
  s.registrarEtapa(pulada.id, etapa({ estado: 'skipped', avaliacao: 'not_matched',
    antes: { categoryId: null }, depois: null, motivos: ['confianca_abaixo_do_minimo'] }));
  s.encerrarExecucao(pulada.id, { estadoFinal: { categoryId: null } });
  const falha = s.abrirExecucao({ orcamento: OUTRO, lancamentoId: TX, versaoPipeline: '1.0.0',
    etapasEsperadas: ['categorizacao_ia'] });
  s.registrarEtapa(falha.id, etapa({ estado: 'failed', avaliacao: 'inconclusive',
    antes: { categoryId: null }, depois: null, motivos: ['erro_ao_gravar'] }));
  s.encerrarExecucao(falha.id, { estadoFinal: { categoryId: null } });

  const [lida] = s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX }).execucoes;
  assert.equal(lida.steps[0].status, 'skipped');
  assert.deepEqual(lida.steps[0].reasonCodes, ['confianca_abaixo_do_minimo']);
  assert.equal(lida.steps[0].before.categoryId, null);
  const [falhou] = s.consultarTrace({ orcamentos: [OUTRO], lancamentoId: TX }).execucoes;
  assert.equal(falhou.status, 'failed');
  assert.equal(falhou.steps[0].status, 'failed');
  assert.deepEqual(falhou.finalState, { categoryId: null });
  db.close();
});

test('U01.5: sem histórico devolve unavailable, nunca vazio silencioso', () => {
  const { db } = banco();
  const s = store(db);
  assert.deepEqual(s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX }),
    { estado: 'unavailable', motivo: 'sem_historico', execucoes: [] });
  db.close();
});

test('execuções concorrentes têm ids distintos e a leitura ordena pela mais recente', () => {
  const { db } = banco();
  const s = createAutomacaoTraceStore({ db,
    agora: (() => { const datas = ['2026-06-12T10:00:00.000Z', '2026-06-12T10:00:01.000Z']; let i = 0;
      return () => datas[i++] ?? '2026-06-12T10:00:02.000Z'; })(),
    id: (() => { let i = 0; return () => `exec-concorrente-${++i}`; })() });
  const a = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0' });
  const b = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0' });
  assert.notEqual(a.id, b.id);
  const leitura = s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX, incluirHistorico: true });
  assert.deepEqual(leitura.execucoes.map(item => item.executionId), [b.id, a.id]);
  db.close();
});

test('isolamento entre orçamentos: trace de um não aparece no outro', () => {
  const { db } = banco();
  const s = store(db);
  const exec = s.abrirExecucao({ orcamento: OUTRO, lancamentoId: TX, versaoPipeline: '1.0.0' });
  s.registrarEtapa(exec.id, etapa());
  s.encerrarExecucao(exec.id, { estadoFinal: { categoryId: 'c-food' } });
  assert.equal(s.consultarTrace({ orcamentos: [ORCAMENTO], lancamentoId: TX }).estado, 'unavailable');
  assert.equal(s.consultarTrace({ orcamentos: [OUTRO], lancamentoId: TX }).estado, 'ok');
  db.close();
});

test('produtor tolerante: falha de registro não derruba a importação e devolve cobertura parcial', () => {
  const { db } = banco();
  const avisos = [];
  const trace = criarTraceAutomacao({ db, avisar: mensagem => avisos.push(mensagem),
    orcamento: ORCAMENTO, gatilho: 'tick' });
  assert.ok(trace);
  const execId = trace.abrir({ lancamentoId: TX, versaoPipeline: '1.0.0',
    estadoEntrada: { categoryId: null } });
  assert.equal(typeof execId, 'string');
  // Registro inválido é engolido: o pipeline segue.
  assert.equal(trace.registrar(TX, { etapa: 'etapa-inexistente' }), null);
  assert.ok(avisos.length >= 1);
  trace.encerrarTodos({ estadoFinal: { categoryId: null } });
  const leitura = trace.consultar({ lancamentoId: TX });
  assert.equal(leitura.estado, 'ok');
  db.close();
});

test('store do trace quebrado não interrompe a importação', () => {
  const avisos = [];
  const falha = () => { throw new Error('SQLITE_ERROR: no such table: automacao_execucoes'); };
  const trace = criarTraceAutomacao({
    store: { abrirExecucao: falha, registrarEtapa: falha, atualizarEstadoFinal: falha,
      encerrarExecucao: falha },
    avisar: mensagem => avisos.push(mensagem), orcamento: ORCAMENTO, gatilho: 'tick',
  });
  const transacoes = [{ id: TX, account: 'Banco Aurora', date: '2026-06-12', amount: -1500,
    notes: 'PADARIA', categoryId: null }];
  assert.doesNotThrow(() => registrarAutomacoesDaImportacao(trace, transacoes,
    { versaoPipeline: '1.0.0' }));
  assert.equal(transacoes.length, 1, 'a importação segue com as transações recebidas');
  assert.ok(avisos.length >= 1, 'a falha do registro vira aviso, não exceção');
  assert.match(avisos[0], /Trace das automações indisponível/);
});

test('produtor da importação: regra nativa fica unavailable/inconclusive, nunca atribuída', () => {
  const { db } = banco();
  const trace = criarTraceAutomacao({ db, orcamento: ORCAMENTO, gatilho: 'tick' });
  registrarAutomacoesDaImportacao(trace, [{
    id: TX, account: 'Banco Aurora', accountId: 'a1', date: '2026-06-12', amount: -1500,
    notes: 'PADARIA', categoryId: 'c-food', payeeId: 'p2', importedPayee: 'PADARIA LTDA',
  }], { versaoPipeline: '1.0.0' });
  trace.encerrarTodos();
  const [lida] = trace.consultar({ lancamentoId: TX }).execucoes;
  assert.deepEqual(lida.steps.map(step => [step.stage, step.status, step.evaluation]),
    [['importacao', 'executed', 'not_applicable'],
      ['regra_gerenciada', 'unavailable', 'inconclusive'],
      ['categorizacao_ia', 'skipped', 'not_applicable']]);
  assert.deepEqual(lida.steps[1].reasonCodes, ['avaliacao_nativa_nao_expoe_regra']);
  assert.equal(lida.steps[1].ruleId, null, 'resultado final nunca vira atribuição de regra');
  assert.deepEqual(lida.missingSteps, []);
  db.close();
});

test('produtor da IA: aplicada e pulada usam o estado real observado', () => {
  const { db } = banco();
  const trace = criarTraceAutomacao({ db, orcamento: ORCAMENTO, gatilho: 'tick' });
  const transacoes = [
    { id: 'tx-a', account: 'Banco Aurora', accountId: 'a1', date: '2026-06-12', amount: -1000,
      categoryId: null, payeeId: 'p1', notes: 'MERCADO' },
    { id: 'tx-b', account: 'Banco Aurora', accountId: 'a1', date: '2026-06-12', amount: -2000,
      categoryId: null, payeeId: 'p2', notes: 'PADARIA' },
  ];
  registrarAutomacoesDaIA(trace, {
    transacoes, versaoPipeline: '1.0.0',
    resultado: { applied: [{ id: 'tx-a', categoryId: 'c-food', description: 'MERCADO' }],
      skipped: [{ id: 'tx-b', reason: 'confiança abaixo do mínimo' }] },
  });
  trace.encerrarTodos();
  const a = trace.consultar({ lancamentoId: 'tx-a' }).execucoes[0];
  assert.deepEqual(a.steps.map(step => [step.stage, step.status, step.evaluation]),
    [['categorizacao_ia', 'executed', 'matched']]);
  assert.deepEqual(a.steps[0].after, { categoryId: 'c-food' });
  assert.deepEqual(a.finalState, { accountId: 'a1', amount: -1000, categoryId: 'c-food',
    date: '2026-06-12', notes: 'MERCADO', payeeId: 'p1' });
  const b = trace.consultar({ lancamentoId: 'tx-b' }).execucoes[0];
  assert.deepEqual(b.steps.map(step => [step.status, step.evaluation, step.reasonCodes]),
    [['skipped', 'not_matched', ['confianca_abaixo_do_minimo']]]);
  db.close();
});

test('produtor da IA: desligada preserva o estado final completo da importação', () => {
  const { db } = banco();
  const trace = criarTraceAutomacao({ db, orcamento: ORCAMENTO, gatilho: 'tick' });
  registrarAutomacoesDaImportacao(trace, [{
    id: TX, account: 'Banco Aurora', accountId: 'a1', date: '2026-06-12', amount: -1500,
    notes: 'PADARIA', categoryId: 'c-food', cleared: true, transferId: 'tr-1',
    importedPayee: 'PADARIA LTDA', payeeId: 'p2',
  }], { versaoPipeline: '1.0.0' });
  // A etapa de IA recebe a projeção reduzida de extractUncategorized.
  registrarAutomacoesDaIA(trace, {
    transacoes: [{ id: TX, account: 'Banco Aurora', date: '2026-06-12', amount: -1500,
      notes: 'PADARIA', payee: 'PADARIA LTDA', payeeId: 'p2' }],
    versaoPipeline: '1.0.0', motivoPulado: 'llm_nao_configurado',
  });
  trace.encerrarTodos();
  const [lida] = trace.consultar({ lancamentoId: TX }).execucoes;
  assert.deepEqual(lida.finalState, {
    accountId: 'a1', amount: -1500, categoryId: 'c-food', cleared: true,
    date: '2026-06-12', importedPayee: 'PADARIA LTDA', notes: 'PADARIA',
    payeeId: 'p2', transferId: 'tr-1',
  });
  db.close();
});

test('produtor da IA: categoria aplicada muda só categoryId no estado final', () => {
  const { db } = banco();
  const trace = criarTraceAutomacao({ db, orcamento: ORCAMENTO, gatilho: 'tick' });
  registrarAutomacoesDaImportacao(trace, [{
    id: TX, account: 'Banco Aurora', accountId: 'a1', date: '2026-06-12', amount: -1000,
    notes: 'MERCADO', categoryId: null, cleared: false, transferId: null,
    importedPayee: 'MERCADO LTDA', payeeId: 'p1',
  }], { versaoPipeline: '1.0.0' });
  registrarAutomacoesDaIA(trace, {
    transacoes: [{ id: TX, account: 'Banco Aurora', date: '2026-06-12', amount: -1000,
      notes: 'MERCADO', payee: 'MERCADO LTDA', payeeId: 'p1' }],
    versaoPipeline: '1.0.0',
    resultado: { applied: [{ id: TX, categoryId: 'c-food', description: 'MERCADO' }], skipped: [] },
  });
  trace.encerrarTodos();
  const [lida] = trace.consultar({ lancamentoId: TX }).execucoes;
  assert.deepEqual(lida.finalState, {
    accountId: 'a1', amount: -1000, categoryId: 'c-food', cleared: false,
    date: '2026-06-12', importedPayee: 'MERCADO LTDA', notes: 'MERCADO',
    payeeId: 'p1', transferId: null,
  });
  db.close();
});

test('erro de gravação na categorização registra etapa failed e execução failed', () => {
  const { db } = banco();
  const trace = criarTraceAutomacao({ db, orcamento: ORCAMENTO, gatilho: 'tick' });
  registrarAutomacoesDaIA(trace, {
    transacoes: [{ id: TX, account: 'Banco Aurora', accountId: 'a1', date: '2026-06-12',
      amount: -1000, categoryId: null, notes: 'MERCADO' }],
    versaoPipeline: '1.0.0',
    resultado: { applied: [], skipped: [{ id: TX, reason: 'erro ao gravar: boom',
      erroGravacao: true }] },
  });
  trace.encerrarTodos();
  const [lida] = trace.consultar({ lancamentoId: TX }).execucoes;
  assert.equal(lida.status, 'failed');
  assert.deepEqual(lida.steps.map(step => [step.stage, step.status, step.evaluation]),
    [['categorizacao_ia', 'failed', 'inconclusive']]);
  assert.deepEqual(lida.steps[0].reasonCodes, ['erro_ao_gravar']);
  db.close();
});

test('retenção fiscal também expurga execuções e etapas antigas do trace', () => {
  const { db } = banco();
  const s = store(db);
  const antiga = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0',
    iniciadaEm: '2026-01-10T10:00:00.000Z' });
  s.registrarEtapa(antiga.id, etapa());
  s.encerrarExecucao(antiga.id, { estadoFinal: { categoryId: 'c-food' } });
  const nova = s.abrirExecucao({ orcamento: ORCAMENTO, lancamentoId: TX, versaoPipeline: '1.0.0',
    iniciadaEm: '2027-02-01T10:00:00.000Z' });
  s.registrarEtapa(nova.id, etapa());
  s.encerrarExecucao(nova.id, { estadoFinal: { categoryId: 'c-food' } });
  const { expurgarAuditoria } = require('../actual/retencao-auditoria.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automacao-trace-backup-'));
  fs.mkdirSync(path.join(dir, 'backups', '2033-01-01'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'backups', '2033-01-01', 'actualplus.sqlite'), 'sintético');
  const resultado = expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z',
    dia: '2033-01-01' });
  assert.equal(resultado.executado, true);
  assert.deepEqual(db.prepare('SELECT id FROM automacao_execucoes').all(), [{ id: nova.id }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM automacao_etapas').get().n, 1);
  db.close();
});
