'use strict';
// @ts-check
// Tela de revisão de categorias → provedor sintético → chamada persistida e
// cache → execução posterior → consulta MCP. A chamada real da tela usa a mesma
// identidade que o cache guarda (o `chamadaId` do produtor); um pedido só de
// cache, ou que falha antes do POST, não grava chamada; a tela não cria
// aplicação, revisão nem execução; e histórico com vínculo sem chamada deixa a
// cobertura parcial sem reconstruir o chamado.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withLlm, reply } = require('./_llm-harness.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { getDb, openDatabase } = require('../lib/db.js');
const { createAutomacaoTraceStore } = require('../actual/automacao-trace-store.js');
const { criarTraceAutomacao, registrarAutomacoesDaIA } =
  require('../actual/automacao-trace.js');

const ACTUAL_PATH = require.resolve('../actual');
const GROUPS = [{ name: 'Casa', is_income: false, hidden: false,
  categories: [{ name: '🛒 Mercado' }] }];
const CATEGORIAS = [{ id: 'cat-mercado', name: '🛒 Mercado', group: 'Casa' }];
const TXN = { id: 't1', account: 'Conta BRL', date: '2026-12-10', amount: -5000,
  notes: 'LOJA A', payee: '', payeeId: null };
const MENSAGEM = JSON.stringify({ itens: [{ n: 1, categoria: '🛒 Mercado',
  confianca: 'alta' }] });

/** @param {number} [deslocamento] */
const dia = (deslocamento = 0) => new Date(Date.now() + deslocamento)
  .toISOString().slice(0, 10);
const janela = () => ({ de: dia(), ate: dia() });

/** @returns {{db: import('better-sqlite3').Database, dir: string}} */
function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revisao-categorias-automacao-'));
  return { dir, db: openDatabase(path.join(dir, 'actualplus.sqlite')) };
}

/**
 * @param {Record<string, any>} mockExports
 * @param {(pagedata: any) => Promise<any>} fn
 */
async function withMockActual(mockExports, fn) {
  const prev = require.cache[ACTUAL_PATH];
  require.cache[ACTUAL_PATH] = /** @type {any} */ ({ id: ACTUAL_PATH, filename: ACTUAL_PATH,
    loaded: true, exports: mockExports });
  delete require.cache[require.resolve('../daemon/pagedata.js')];
  try {
    return await fn(require('../daemon/pagedata.js'));
  } finally {
    if (prev) require.cache[ACTUAL_PATH] = prev;
    else delete require.cache[ACTUAL_PATH];
    delete require.cache[require.resolve('../daemon/pagedata.js')];
  }
}

/** @param {any[]} transacoes */
function mockRevisao(transacoes) {
  return {
    getOnBudgetAccountIds: async () => new Set(['brl']),
    filterOnBudgetAccounts: (/** @type {any[]} */ contas,
      /** @type {Set<string>} */ ids) => contas.filter(conta => ids.has(conta.id)),
    fetchEditLockCodes: (/** @type {string[]} */ ids) =>
      new Map(ids.map(id => [id, null])),
    fetchCurrentMonthUncategorized: async () => transacoes,
    fetchCategoryCatalog: async () => CATEGORIAS,
    fetchPayeeReviewContext: () => ({ nomes: {}, historico: [] }),
  };
}

/**
 * Roda a tela de revisão com a config de conta/orçamento do teste.
 * @param {any[]} transacoes @param {string} orcamento
 */
async function revisar(transacoes, orcamento) {
  const config = require('../config/config.js');
  const anteriores = { contas: config.actualBudget.accounts,
    orcamento: config.actualBudget.budgetId };
  config.actualBudget.accounts = [{ id: 'brl', name: 'Conta BRL' }];
  config.actualBudget.budgetId = orcamento;
  try {
    return await withMockActual(mockRevisao(transacoes),
      pagedata => pagedata._buildUncategorizedReview());
  } finally {
    config.actualBudget.accounts = anteriores.contas;
    config.actualBudget.budgetId = anteriores.orcamento;
  }
}

/** Fontes do MCP lendo o mesmo store que o produtor gravou. */
function fontesDoStore(store, orcamento) {
  return { ...fakeSources(), budgetId: () => orcamento,
    automacaoIa: async (/** @type {any} */ query) =>
      store.consultarIa({ ...query, orcamentos: [orcamento] }),
    alteracoesRazao: async () => ({ estado: 'unavailable', motivo: 'fonte_indisponivel',
      eventos: [] }) };
}

/** Execuções do lançamento (a tela não deve criar nenhuma). */
function execucoesDoStore(store, orcamento, lancamentoId = 't1') {
  return store.consultarTrace({ orcamentos: [orcamento], lancamentoId });
}

/**
 * Captura anterior ao dia consultado: sem isso a primeira execução observada é
 * "hoje", e a janela de hoje começaria antes do início da captura por definição
 * do teste, não por dado.
 * @param {import('better-sqlite3').Database} db @param {string} orcamento
 */
function capturaAnterior(db, orcamento) {
  const ontem = new Date(Date.now() - 86400000).toISOString();
  const store = createAutomacaoTraceStore({ db, agora: () => ontem,
    id: () => `antiga-${orcamento}` });
  const trace = criarTraceAutomacao({ store, orcamento, avisar: () => {} });
  registrarAutomacoesDaIA(trace, { transacoes: [{ ...TXN }],
    versaoPipeline: 'pipeline-anterior', resultado: { applied: [], skipped: [] } });
  trace.encerrarTodos();
}

test('revisão grava a chamada real uma vez; cache posterior não duplica uso', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(MENSAGEM) },
    async (llm, sent) => {
      const orcamento = 'revisao-orcamento-1';
      const db = getDb();
      capturaAnterior(db, orcamento);
      const store = createAutomacaoTraceStore({ db });
      const revisao = await revisar([{ ...TXN }], orcamento);
      assert.deepEqual(revisao.suggestions, { t1: { categoryName: '🛒 Mercado',
        confidence: 'alta' } });
      assert.equal(sent.length, 1, 'a tela fez uma única chamada ao provedor');

      const chamadas = store.consultarIa({ orcamentos: [orcamento],
        de: `${dia()}T00:00:00.000Z`, ate: `${dia()}T23:59:59.999Z` }).chamadas;
      assert.equal(chamadas.length, 1, 'a chamada da revisão é persistida');
      const [chamada] = chamadas;
      assert.equal(chamada.estado, 'ok');
      assert.equal(chamada.tokensEntrada, 900);
      assert.equal(chamada.tokensSaida, 80);
      assert.equal(chamada.modelo, 'claude-opus-5-5');
      assert.deepEqual(execucoesDoStore(store, orcamento).execucoes
        .filter((/** @type {any} */ execucao) =>
          execucao.pipelineVersion !== 'pipeline-anterior'), [],
      'a tela não abre execução, aplicação nem revisão fictícia');

      // Outro orçamento não vê a chamada: o escopo é o do produtor.
      assert.deepEqual(store.consultarIa({ orcamentos: ['outro-orcamento'],
        de: `${dia()}T00:00:00.000Z`, ate: `${dia()}T23:59:59.999Z` }).chamadas, []);

      // Pedido só de cache: nenhuma chamada nova, nenhum POST.
      const denovo = await revisar([{ ...TXN }], orcamento);
      assert.deepEqual(denovo.suggestions, revisao.suggestions);
      assert.equal(sent.length, 1, 'o hit de cache não vai ao provedor');
      assert.equal(store.consultarIa({ orcamentos: [orcamento],
        de: `${dia()}T00:00:00.000Z`, ate: `${dia()}T23:59:59.999Z` }).chamadas.length, 1,
      'o hit de cache não grava uma segunda chamada');

      // Execução posterior do pipeline: só reaproveita o cache e se liga à
      // mesma chamada, sem repetir tokens, custo ou latência.
      /** @type {any} */ let observacao = null;
      const pendente = [{ ...TXN, favorecido: '', description: 'LOJA A' }];
      const sugestoes = await llm.suggestCategories(pendente, null,
        { onObservacao: (/** @type {any} */ value) => { observacao = value; } });
      assert.equal(sent.length, 1, 'a execução posterior responde do cache');
      assert.equal(observacao.chamada, null);
      assert.equal(observacao.origens.t1.origem, 'cache');
      assert.equal(observacao.origens.t1.chamadaId, chamada.chamadaId);
      assert.ok(sugestoes.length > 0);

      const trace = criarTraceAutomacao({ orcamento });
      registrarAutomacoesDaIA(trace, { transacoes: pendente,
        versaoPipeline: 'pipeline-teste', observacao,
        resultado: { applied: sugestoes.map((/** @type {any} */ item) =>
          ({ id: item.id, categoryId: 'c-food' })), skipped: [] } });
      trace.encerrarTodos();

      const consulta = await runTool(fontesDoStore(store, orcamento), 'automacao_ia',
        janela());
      assert.equal(consulta.summary.callCount, 1, 'uma única chamada no resumo');
      assert.equal(consulta.summary.tokensIn, 900, 'o uso não é duplicado por etapa');
      assert.equal(consulta.summary.tokensOut, 80);
      assert.equal(consulta.summary.cacheHitCount, 1);
      assert.equal(consulta.summary.appliedCount, 1);
      assert.equal(consulta.rows.length, 1);
      assert.equal(consulta.rows[0].callId, chamada.chamadaId);
      assert.equal(consulta.rows[0].origem, 'cache');
      assert.equal(consulta.coverage.state, 'complete');
    });
});

test('revisão não grava chamada quando o backoff falha antes da rede', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(MENSAGEM),
    backoff: { down: new Set(['anthropic']) } }, async (llm, sent) => {
    const orcamento = 'revisao-orcamento-backoff';
    const store = createAutomacaoTraceStore();
    const revisao = await revisar([{ ...TXN }], orcamento);
    assert.deepEqual(revisao.suggestions, {});
    assert.equal(sent.length, 0, 'o backoff total não chega ao provedor');
    assert.deepEqual(store.consultarIa({ orcamentos: [orcamento],
      de: `${dia()}T00:00:00.000Z`, ate: `${dia()}T23:59:59.999Z` }).chamadas, [],
    'sem POST não há chamada persistida');
  });
});

test('vínculo histórico sem chamada deixa a cobertura parcial, sem reconstruir', async () => {
  const { db } = banco();
  const orcamento = 'revisao-orcamento-historico';
  capturaAnterior(db, orcamento);
  const inicio = `${dia()}T10:00:00.000Z`;
  const store = createAutomacaoTraceStore({ db, agora: () => inicio,
    id: (() => { let n = 0; return () => `exec-${n++}`; })() });
  const trace = criarTraceAutomacao({ store, orcamento, gatilho: 'tick',
    agora: () => inicio, avisar: () => {} });
  // Etapa de uma versão anterior: aponta para a chamada que nunca foi gravada.
  registrarAutomacoesDaIA(trace, { transacoes: [{ ...TXN }], versaoPipeline: 'pipeline-antigo',
    resultado: { applied: [{ id: 't1', categoryId: 'c-food' }], skipped: [] },
    observacao: { chamada: null, origens: { t1: { origem: 'provider',
      chamadaId: 'chamada-nunca-gravada', modelo: 'claude-opus-5-5',
      versaoPrompt: 'classify-categories@abc' } } } });
  trace.encerrarTodos();

  const consulta = await runTool(fontesDoStore(store, orcamento), 'automacao_ia',
    janela());
  assert.equal(consulta.summary.callCount, 0, 'a chamada não é reconstruída');
  assert.equal(consulta.summary.tokensIn, null);
  assert.equal(consulta.coverage.state, 'partial');
  assert.equal(consulta.coverage.reason, 'chamada_ausente');
  assert.equal(consulta.rows[0].coverageState, 'partial');
  assert.equal(consulta.rows[0].coverageReason, 'chamada_ausente');
  assert.equal(consulta.rows[0].callId, 'chamada-nunca-gravada');
  db.close();
});

test('revisão com HTTP 401 sem etapa deixa grupos por modelo e prompt parciais', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => ({ status: 401, body: {} }) },
    async (llm, sent) => {
      const orcamento = 'revisao-orcamento-401';
      const db = getDb();
      capturaAnterior(db, orcamento);
      const store = createAutomacaoTraceStore({ db });
      const revisao = await revisar([{ ...TXN }], orcamento);
      assert.deepEqual(revisao.suggestions, {});
      assert.equal(sent.length, 1, 'a tela tentou uma única chamada ao provedor');

      const chamadas = store.consultarIa({ orcamentos: [orcamento],
        de: `${dia()}T00:00:00.000Z`, ate: `${dia()}T23:59:59.999Z` }).chamadas;
      assert.equal(chamadas.length, 1, 'a falha da revisão é persistida como chamada');
      assert.equal(chamadas[0].estado, 'failed');
      assert.equal(chamadas[0].motivo, 'HTTP_401');

      for (const groupBy of ['model', 'promptVersion']) {
        const consulta = await runTool(fontesDoStore(store, orcamento), 'automacao_ia',
          { ...janela(), groupBy });
        assert.equal(consulta.rows.length, 0, 'a tela não cria etapa de aplicação');
        assert.equal(consulta.summary.observedCount, 0);
        assert.equal(consulta.summary.callCount, 1);
        assert.equal(consulta.summary.groups.length, 1);
        const grupo = consulta.summary.groups[0];
        assert.equal(grupo.observedCount, 0);
        assert.equal(grupo.callCount, 1);
        assert.equal(grupo.coverageState, 'partial');
        assert.equal(grupo.coverageReason, 'chamadas_incompletas_na_janela');
      }
    });
});
