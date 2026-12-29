'use strict';
// @ts-check
// Caminho real produtor → trace → SQLite → MCP da categorização por IA (AUT-04):
// o `chamadaId` emitido por `suggestCategories` é a identidade persistida, a
// etapa sem resposta continua observável (estado, motivo, proveniência e vínculo
// da tentativa) e o hit de cache não inflete chamadas, uso nem custo.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const { withLlm, reply } = require('./_llm-harness.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { criarTraceAutomacao, registrarAutomacoesDaIA } =
  require('../actual/automacao-trace.js');
const { createAutomacaoTraceStore } = require('../actual/automacao-trace-store.js');

const ORCAMENTO = 'orcamento-sintetico';
const FIXO = '2026-06-10T10:00:00.000Z';
const JANELA = { de: '2026-06-01', ate: '2026-06-30' };
const GROUPS = [
  { name: 'Casa', is_income: false, hidden: false, categories: [{ name: '🛒 Mercado' }] },
];
const TXNS = [
  { id: 't1', account: 'Conta', date: '2026-09-20', amount: -1000, notes: 'LOJA A', payee: '' },
  { id: 't2', account: 'Conta', date: '2026-09-20', amount: -2000, notes: 'LOJA B', payee: '' },
];
/** @param {Array<[number, string]>} pares */
const itens = (...pares) => JSON.stringify({ itens: pares.map(([n, categoria]) => ({
  n, categoria, confianca: 'alta' })) });

/** @returns {{db: import('better-sqlite3').Database, dir: string}} */
function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-automacao-ia-produtor-'));
  return { dir, db: openDatabase(path.join(dir, 'actualplus.sqlite')) };
}

/**
 * Trace com relógio fixo e avisos capturados: qualquer etapa descartada aparece
 * como aviso, então o teste do caminho feliz falha se o produtor perder etapa.
 * @param {import('better-sqlite3').Database} db
 */
function traceDe(db, avisos = []) {
  return criarTraceAutomacao({ db, orcamento: ORCAMENTO, avisar: msg => avisos.push(msg),
    agora: () => FIXO, id: (() => { let n = 0; return () => `exec-${n++}`; })() });
}

/**
 * Relógio do teste: a observação real traz o instante da execução; fixá-lo deixa
 * a janela do MCP determinística sem tocar em identidade, modelo ou uso.
 * @param {any} observacao
 */
function comRelogioFixo(observacao) {
  if (!observacao?.chamada) return observacao;
  return { ...observacao, chamada: { ...observacao.chamada, iniciadaEm: FIXO,
    terminadaEm: '2026-06-10T10:00:01.000Z' } };
}

/** Fontes do MCP lendo o SQLite real que o trace gravou. */
function fontesDoBanco(db) {
  const store = createAutomacaoTraceStore({ db });
  return { ...fakeSources(), budgetId: () => ORCAMENTO,
    automacaoIa: async query => store.consultarIa({ ...query, orcamentos: [ORCAMENTO] }),
    automacaoTrace: async query => store.consultarTrace({ ...query, orcamentos: [ORCAMENTO] }) };
}

const ask = (sources, args = JANELA) => runTool(sources, 'automacao_ia', args);

/** @param {any[]} sugestoes @param {string} categoria */
const aplicadas = (sugestoes, categoria) => sugestoes.map(item => ({
  id: item.id, categoryId: categoria }));

test('chamadaId do produtor é a chave persistida e aparece por transactionId e por grupo', async () => {
  await withLlm({ categoryGroups: GROUPS,
    respond: () => reply(itens([1, '🛒 Mercado'], [2, '🛒 Mercado'])) }, async (llm) => {
    const { db } = banco();
    const avisos = [];
    const trace = traceDe(db, avisos);
    /** @type {any} */ let observacao = null;
    const sugestoes = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { observacao = value; } });
    assert.ok(sugestoes.length > 0);
    const chamadaId = observacao.chamada.chamadaId;
    assert.ok(chamadaId);
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      resultado: { applied: aplicadas(sugestoes, 'c-food'), skipped: [] },
      observacao: comRelogioFixo(observacao) });
    trace.encerrarTodos();
    assert.deepEqual(avisos, [], 'nenhuma etapa pode ser descartada');

    const sources = fontesDoBanco(db);
    const tudo = await ask(sources);
    assert.equal(tudo.summary.callCount, 1, 'o lote conta uma chamada');
    assert.equal(tudo.summary.tokensIn, 900);
    assert.equal(tudo.summary.observedCount, 2);
    assert.deepEqual(tudo.rows.map(row => row.callId), [chamadaId, chamadaId]);

    const porLancamento = await ask(sources, { ...JANELA, transactionId: 't1' });
    assert.equal(porLancamento.summary.callCount, 1,
      'a chamada do lote continua ligada ao lançamento filtrado');
    assert.equal(porLancamento.summary.tokensIn, 900, 'o uso observado não se perde no filtro');
    assert.equal(porLancamento.rows[0].callId, chamadaId);

    for (const groupBy of ['model', 'promptVersion', 'category']) {
      const porGrupo = await ask(sources, { ...JANELA, groupBy });
      assert.equal(porGrupo.summary.groups.length, 1, `um grupo por ${groupBy}`);
      const [grupo] = porGrupo.summary.groups;
      assert.equal(grupo.callCount, 1, `o grupo por ${groupBy} mantém a chamada`);
      assert.equal(grupo.tokensIn, 900, `o grupo por ${groupBy} mantém o uso`);
    }
    db.close();
  });
});

test('lançamento sem resposta mantém a etapa, o motivo e o vínculo da tentativa', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) },
    async (llm) => {
      const { db } = banco();
      const avisos = [];
      const trace = traceDe(db, avisos);
      /** @type {any} */ let observacao = null;
      const sugestoes = await llm.suggestCategories(TXNS, null,
        { onObservacao: value => { observacao = value; } });
      assert.equal(observacao.chamada.estado, 'partial');
      assert.equal(observacao.origens.t2.origem, 'none');
      registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
        resultado: { applied: aplicadas(sugestoes, 'c-food'), skipped: [] },
        observacao: comRelogioFixo(observacao), motivoPulado: 'sem_sugestao' });
      trace.encerrarTodos();
      assert.deepEqual(avisos, [], 'a etapa sem resposta não é descartada');

      const lida = trace.consultar({ lancamentoId: 't2' }).execucoes[0];
      const etapa = lida.steps.find(step => step.stage === 'categorizacao_ia');
      assert.equal(etapa.status, 'skipped');
      assert.equal(etapa.evaluation, 'inconclusive');
      assert.deepEqual(etapa.reasonCodes, ['sem_resposta_do_provedor']);
      assert.equal(etapa.provenance, 'ai');
      assert.equal(etapa.iaChamadaId, observacao.chamada.chamadaId,
        'a tentativa comprovada permanece ligada à chamada');
      assert.equal(etapa.iaModelo, observacao.chamada.modelo);
      assert.equal(etapa.iaOrigem, undefined, 'sem resposta não é origem observada');

      const sources = fontesDoBanco(db);
      const porLancamento = await ask(sources, { ...JANELA, transactionId: 't2' });
      const [linha] = porLancamento.rows;
      assert.equal(linha.origem, null);
      assert.equal(linha.callId, observacao.chamada.chamadaId);
      assert.equal(linha.applied, false, 'sem resposta não parece classificação aplicada');
      assert.equal(linha.skipped, true);
      assert.equal(linha.coverageState, 'partial');
      assert.equal(porLancamento.summary.callCount, 1);
      assert.equal(porLancamento.summary.tokensIn, 900, 'o uso da chamada do lote não se perde');

      const resumo = await ask(sources);
      assert.equal(resumo.coverage.state, 'partial');
      assert.equal(resumo.coverage.stagesWithoutOrigin, 1);
      db.close();
    });
});

test('falha total do provedor mantém etapa failed com motivo e chamada ligada', async () => {
  await withLlm({ categoryGroups: GROUPS,
    respond: () => ({ status: 400, body: { error: 'segredo do provedor' } }) }, async (llm) => {
    const { db } = banco();
    const avisos = [];
    const trace = traceDe(db, avisos);
    /** @type {any} */ let observacao = null;
    const out = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { observacao = value; } });
    assert.equal(out, null);
    assert.equal(observacao.chamada.estado, 'failed');
    assert.equal(observacao.chamada.motivo, 'HTTP_400');
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      motivoPulado: 'sem_sugestao', observacao: comRelogioFixo(observacao) });
    trace.encerrarTodos();
    assert.deepEqual(avisos, [], 'a etapa de falha não é descartada');

    const lida = trace.consultar({ lancamentoId: 't1' }).execucoes[0];
    assert.equal(lida.status, 'failed', 'a execução não parece bem-sucedida');
    const etapa = lida.steps.find(step => step.stage === 'categorizacao_ia');
    assert.equal(etapa.status, 'failed');
    assert.equal(etapa.evaluation, 'inconclusive');
    assert.deepEqual(etapa.reasonCodes, ['HTTP_400']);
    assert.equal(etapa.iaChamadaId, observacao.chamada.chamadaId);
    assert.equal(etapa.iaOrigem, undefined);

    const sources = fontesDoBanco(db);
    const porLancamento = await ask(sources, { ...JANELA, transactionId: 't1' });
    assert.equal(porLancamento.summary.callCount, 1);
    assert.equal(porLancamento.summary.failedCount, 1);
    assert.equal(porLancamento.summary.tokensIn, null, 'falha não vira uso zero');
    assert.equal(porLancamento.summary.tokenCoverage.reason, 'tokens_nao_informados');
    assert.equal(porLancamento.coverage.incompleteCalls, 1);
    assert.equal(porLancamento.coverage.state, 'partial');
    assert.equal(JSON.stringify(porLancamento).includes('segredo'), false);
    db.close();
  });
});

test('backoff total sem POST não grava chamada e preserva etapa e motivo', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => {
    throw new Error('não deveria haver POST em backoff');
  }, backoff: { down: new Set(['anthropic']) } }, async (llm, sent) => {
    const { db } = banco();
    const trace = traceDe(db);
    /** @type {any} */ let observacao = null;
    const out = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { observacao = value; } });
    assert.equal(out, null);
    assert.equal(sent.length, 0, 'backoff total não inicia POST');
    assert.equal(observacao.chamada, null, 'sem despacho não há chamada observada');
    assert.equal(observacao.semChamada.estado, 'failed');
    assert.equal(observacao.semChamada.motivo, 'LLM_EM_BACKOFF');
    assert.equal(observacao.origens.t1.origem, 'none');

    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      motivoPulado: 'sem_sugestao', observacao });
    trace.encerrarTodos();
    const lida = trace.consultar({ lancamentoId: 't1' }).execucoes[0];
    assert.equal(lida.status, 'failed');
    const etapa = lida.steps.find(step => step.stage === 'categorizacao_ia');
    assert.equal(etapa.status, 'failed');
    assert.deepEqual(etapa.reasonCodes, ['LLM_EM_BACKOFF']);
    assert.equal(etapa.iaChamadaId ?? null, null, 'bloqueio antes do envio não tem callId');
    assert.equal(etapa.iaModelo ?? null, null);

    const sources = fontesDoBanco(db);
    const resumo = await ask(sources);
    assert.equal(resumo.summary.callCount, 0, 'nenhuma chamada real foi criada');
    assert.equal(resumo.summary.failedCount, 2);
    assert.equal(resumo.coverage.callCount, 0);
    assert.equal(resumo.rows.every(row => row.callId === null), true);
    assert.equal(resumo.rows.every(row => row.failed), true);
    db.close();
  });
});

test('configuração inválida não cria chamada e mantém etapa e motivo', async () => {
  await withLlm({ categoryGroups: GROUPS,
    llm: { anthropic: { apiKey: '', model: 'claude-opus-5-5' } },
    respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    const { db } = banco();
    const trace = traceDe(db);
    /** @type {any} */ let observacao = null;
    const out = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { observacao = value; } });
    assert.equal(out, null);
    assert.equal(sent.length, 0, 'sem configuração válida não há POST');
    assert.equal(observacao, null, 'o gate nem abre observação de chamada');
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      motivoPulado: 'llm_nao_configurado' });
    trace.encerrarTodos();
    const lida = trace.consultar({ lancamentoId: 't1' }).execucoes[0];
    const etapa = lida.steps.find(step => step.stage === 'categorizacao_ia');
    assert.equal(etapa.status, 'skipped');
    assert.deepEqual(etapa.reasonCodes, ['llm_nao_configurado']);
    assert.equal(etapa.iaChamadaId ?? null, null);

    const resumo = await ask(fontesDoBanco(db));
    assert.equal(resumo.summary.callCount, 0);
    assert.equal(resumo.summary.skippedCount, 2);
    assert.equal(resumo.rows.every(row => row.callId === null), true);
    db.close();
  });
});

test('cadeia sem provedor compatível falha antes do POST como configuração inválida', async () => {
  await withLlm({ categoryGroups: GROUPS,
    llm: { provider: 'deepseek', deepseek: { apiKey: 'sk-reserva', model: 'modelo-texto' } },
    respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    await assert.rejects(llm.llmRequest({ task: 'extract', system: 'x', pdf: true }),
      error => /** @type {any} */ (error).code === 'CONFIGURACAO_INVALIDA');
    assert.equal(sent.length, 0, 'configuração inválida não inicia POST');
  });
});

test('HTTP 401 e timeout após o despacho contam como chamada falha', async () => {
  await withLlm({ categoryGroups: GROUPS,
    respond: () => ({ status: 401, body: { error: 'chave inválida' } }) }, async (llm) => {
    /** @type {any} */ let observacao = null;
    assert.equal(await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { observacao = value; } }), null);
    assert.equal(observacao.chamada.estado, 'failed');
    assert.equal(observacao.chamada.motivo, 'HTTP_401');
    assert.ok(observacao.chamada.chamadaId, 'HTTP após envio pertence à chamada lógica');
  });
  await withLlm({ categoryGroups: GROUPS,
    respond: () => { throw Object.assign(new Error('tempo esgotado'), { code: 'ETIMEDOUT' }); } },
  async (llm) => {
    /** @type {any} */ let observacao = null;
    assert.equal(await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { observacao = value; } }), null);
    assert.equal(observacao.chamada.estado, 'failed');
    assert.equal(observacao.chamada.motivo, 'ETIMEDOUT');
    assert.ok(observacao.chamada.chamadaId, 'timeout após envio conta a chamada');
  });
});

test('fallback bem-sucedido cobre a resposta selecionada e preserva a origem do cache', async () => {
  let primarioCaiu = false;
  await withLlm({
    categoryGroups: GROUPS,
    llm: { backupProvider: 'openai',
      openai: { apiKey: 'sk-reserva', model: 'modelo-reserva' } },
    respondUrl: url => {
      if (url.includes('api.anthropic.com')) {
        if (primarioCaiu) throw Object.assign(new Error('rede indisponível'), { code: 'ECONNRESET' });
        return reply(itens([1, '🛒 Mercado']));
      }
      return { status: 200, body: {
        choices: [{ message: { content: itens([1, '🛒 Mercado']) } }],
        usage: { prompt_tokens: 300, completion_tokens: 40 } } };
    },
  }, async (llm) => {
    const { db } = banco();
    const trace = traceDe(db);
    /** @type {any} */ let primeira = null;
    /** @type {any} */ let segunda = null;
    const soT1 = [TXNS[0]];
    const sugestoes = await llm.suggestCategories(soT1, null,
      { onObservacao: value => { primeira = value; } });
    registrarAutomacoesDaIA(trace, { transacoes: soT1, versaoPipeline: 'pipeline-teste',
      resultado: { applied: aplicadas(sugestoes, 'c-food'), skipped: [] },
      observacao: comRelogioFixo(primeira) });
    trace.encerrarTodos();

    primarioCaiu = true;
    const doFallback = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { segunda = value; } });
    assert.ok(doFallback);
    assert.equal(segunda.chamada.provedor, 'openai');
    assert.equal(segunda.chamada.modelo, 'modelo-reserva');
    assert.equal(segunda.chamada.tokensEntrada, 300,
      'o uso é o da resposta selecionada (reserva), não o da tentativa que falhou');
    assert.equal(segunda.chamada.tokensSaida, 40);
    assert.equal(segunda.origens.t1.origem, 'cache',
      'o cache continua apontando a chamada original');
    assert.equal(segunda.origens.t1.chamadaId, primeira.chamada.chamadaId);
    assert.equal(segunda.origens.t2.origem, 'provider');
    assert.equal(segunda.origens.t2.chamadaId, segunda.chamada.chamadaId);
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      resultado: { applied: aplicadas(doFallback, 'c-food'), skipped: [] },
      observacao: comRelogioFixo(segunda) });
    trace.encerrarTodos();

    const resumo = await ask(fontesDoBanco(db));
    assert.equal(resumo.summary.callCount, 2);
    assert.equal(resumo.summary.cacheHitCount, 1);
    assert.equal(resumo.summary.tokensIn, 1200);
    assert.equal(resumo.summary.tokensOut, 120);
    db.close();
  });
});

test('hit de cache reusa a chamada original sem inflar chamadas, uso ou custo', async () => {
  await withLlm({ categoryGroups: GROUPS,
    respond: () => reply(itens([1, '🛒 Mercado'], [2, '🛒 Mercado'])) }, async (llm) => {
    const { db } = banco();
    const trace = traceDe(db);
    /** @type {any} */ let primeira = null;
    /** @type {any} */ let segunda = null;
    const sugestoes = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { primeira = value; } });
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      resultado: { applied: aplicadas(sugestoes, 'c-food'), skipped: [] },
      observacao: comRelogioFixo(primeira) });
    trace.encerrarTodos();

    const doCache = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { segunda = value; } });
    assert.equal(segunda.chamada, null, 'cache não é chamada ao provedor');
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      resultado: { applied: aplicadas(doCache, 'c-food'), skipped: [] },
      observacao: segunda });
    trace.encerrarTodos();

    const sources = fontesDoBanco(db);
    const resumo = await ask(sources);
    assert.equal(resumo.summary.callCount, 1, 'o cache não cria chamada');
    assert.equal(resumo.summary.tokensIn, 900, 'o uso da chamada original não é repetido');
    assert.equal(resumo.summary.tokensOut, 80);
    assert.equal(resumo.summary.cacheHitCount, 2);
    assert.equal(resumo.summary.observedCount, 4);
    assert.deepEqual(resumo.rows.filter(row => row.origem === 'cache').map(row => row.callId),
      [primeira.chamada.chamadaId, primeira.chamada.chamadaId]);
    const cache = await ask(sources, { ...JANELA, transactionId: 't1' });
    assert.equal(cache.summary.callCount, 1, 'duas etapas do mesmo lote não duplicam a chamada');
    assert.equal(cache.summary.tokensIn, 900, 'o uso do lote não dobra com o hit de cache');
    assert.equal(cache.summary.cacheHitCount, 1);
    db.close();
  });
});

/**
 * Lote misto: `t1` veio do cache e `t2` foi enviado ao provedor, que respondeu
 * 503. Só o envio novo participou da chamada que falhou.
 * @param {(llm: any, trace: any, db: any) => Promise<void>} cenario
 */
async function comLoteMisto(cenario) {
  let falhar = false;
  await withLlm({ categoryGroups: GROUPS, respond: () => (falhar
    ? { status: 503, body: { error: 'indisponivel' } }
    : reply(itens([1, '🛒 Mercado']))) }, async (llm) => {
    const { db } = banco();
    const trace = traceDe(db);
    /** @type {any} */ let primeira = null;
    const soT1 = [TXNS[0]];
    const sugestoes = await llm.suggestCategories(soT1, null,
      { onObservacao: value => { primeira = value; } });
    registrarAutomacoesDaIA(trace, { transacoes: soT1, versaoPipeline: 'pipeline-teste',
      resultado: { applied: aplicadas(sugestoes, 'c-food'), skipped: [] },
      observacao: comRelogioFixo(primeira) });
    trace.encerrarTodos();
    falhar = true;
    await cenario(llm, trace, db);
    db.close();
  });
}

test('lote misto: cache válido preserva o próprio motivo quando o envio novo falha com 503', async () => {
  await comLoteMisto(async (llm, trace, db) => {
    /** @type {any} */ let segunda = null;
    const doCache = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { segunda = value; } });
    assert.equal(segunda.chamada.estado, 'failed');
    assert.equal(segunda.chamada.motivo, 'HTTP_503');
    assert.equal(segunda.origens.t1.origem, 'cache');
    assert.equal(segunda.origens.t2.origem, 'none');
    assert.ok(doCache, 'o cache ainda responde t1');
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      motivoPulado: 'auto_categorizacao_desligada', observacao: comRelogioFixo(segunda) });
    trace.encerrarTodos();

    const cache = trace.consultar({ lancamentoId: 't1' }).execucoes[0];
    const etapaCache = cache.steps.find(step => step.stage === 'categorizacao_ia');
    assert.equal(etapaCache.status, 'skipped', 'o cache não participou da chamada que falhou');
    assert.deepEqual(etapaCache.reasonCodes, ['auto_categorizacao_desligada']);
    assert.equal(etapaCache.iaOrigem, 'cache');
    assert.equal(etapaCache.iaChamadaId, segunda.origens.t1.chamadaId);

    const novo = trace.consultar({ lancamentoId: 't2' }).execucoes[0];
    const etapaNova = novo.steps.find(step => step.stage === 'categorizacao_ia');
    assert.equal(etapaNova.status, 'failed');
    assert.deepEqual(etapaNova.reasonCodes, ['HTTP_503']);
    assert.equal(etapaNova.iaChamadaId, segunda.chamada.chamadaId);

    const out = await ask(fontesDoBanco(db));
    assert.equal(out.summary.failedCount, 1, 'só o envio novo conta falha');
    assert.equal(out.summary.skippedCount, 1, 'o cache continua pulado');
    assert.equal(out.summary.cacheHitCount, 1);
    assert.equal(out.rows.find(row => row.transactionId === 't1' && row.origem === 'cache')
      .failed, false);
  });
});

test('lote misto com auto-categorização ligada: cache aplicado não herda a falha do envio novo', async () => {
  await comLoteMisto(async (llm, trace, db) => {
    /** @type {any} */ let segunda = null;
    const doCache = await llm.suggestCategories(TXNS, null,
      { onObservacao: value => { segunda = value; } });
    registrarAutomacoesDaIA(trace, { transacoes: TXNS, versaoPipeline: 'pipeline-teste',
      resultado: { applied: aplicadas(doCache, 'c-food'), skipped: [] },
      observacao: comRelogioFixo(segunda) });
    trace.encerrarTodos();

    const cache = trace.consultar({ lancamentoId: 't1' }).execucoes[0];
    const etapaCache = cache.steps.find(step => step.stage === 'categorizacao_ia');
    assert.equal(etapaCache.status, 'executed');
    assert.equal(etapaCache.iaOrigem, 'cache');
    const novo = trace.consultar({ lancamentoId: 't2' }).execucoes[0];
    const etapaNova = novo.steps.find(step => step.stage === 'categorizacao_ia');
    assert.equal(etapaNova.status, 'failed');
    assert.deepEqual(etapaNova.reasonCodes, ['HTTP_503']);

    const out = await ask(fontesDoBanco(db));
    assert.equal(out.summary.failedCount, 1);
    assert.equal(out.summary.appliedCount, 2, 'a aplicação do cache não vira falha');
    assert.equal(out.summary.cacheHitCount, 1);
  });
});
