'use strict';
// @ts-check
// MCP `automacao_simular` (AUT-03): ensaio de uma alteração nas regras de
// automação sobre uma janela histórica, comparando o resultado FINAL do conjunto
// atual (baseline) com o alterado (candidato). Cobre U03.1–U03.9 e os extras do
// contrato: nada é gravado, nenhuma IA é chamada e o resultado truncado/parcial
// nunca é rotulado como total.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { invalidateBudgetDbPathCache } = require('../actual/db.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { fontesExtras } = require('../daemon/ferramentas/fontes.js');
const MODULO = require('../daemon/ferramentas/modulos/93-automacao-simular.js');

const SCHEMA_REAL = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');

/** Banco do orçamento em arquivo temporário; devolve o caminho e o limpador. */
function bancoDoOrcamento() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-automacao-contas-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(SCHEMA_REAL);
  return { dbPath, dir, db };
}

/** Aponta a leitura direta para o banco sintético e restaura ao fim. @param {any} t */
function isolarOrcamento(t, dbPath) {
  const origDirect = config.actualBudget.directDbPath;
  config.actualBudget.directDbPath = dbPath;
  invalidateBudgetDbPathCache();
  t.after(() => {
    config.actualBudget.directDbPath = origDirect;
    invalidateBudgetDbPathCache();
  });
}

const TOOL = 'automacao_simular';
const JANELA = { de: '2026-06-01', ate: '2026-06-30' };
const ORCAMENTO = 'orcamento-sintetico';

const TRANSACOES_BASE = [
  { id: 't1', date: '2026-06-10', amount: -150000, notes: 'compra', payeeName: 'Padaria',
    payeeId: 'p1', importedDescription: 'DL*PADARIA 123', accountId: 'a1', accountName: 'Banco Aurora',
    categoryId: null, categoryName: null, currency: 'BRL', offBudget: 0, transferId: null, cleared: 0 },
  { id: 't2', date: '2026-06-11', amount: -2500, notes: 'cafe', payeeName: 'Padaria',
    payeeId: 'p1', importedDescription: 'DL*PADARIA 123', accountId: 'a3', accountName: 'Conta USD',
    categoryId: 'c0', categoryName: 'Antiga', currency: 'USD', offBudget: 0, transferId: null, cleared: 0 },
  { id: 't3', date: '2026-06-12', amount: -9900, notes: 'mercado', payeeName: 'Mercado Central',
    payeeId: 'p2', importedDescription: 'MERCADO CENTRAL', accountId: 'a1', accountName: 'Banco Aurora',
    categoryId: null, categoryName: null, currency: 'BRL', offBudget: 0, transferId: null, cleared: 0 },
];

const CONTAS = [
  { id: 'a1', name: 'Banco Aurora', offBudget: false, currency: 'BRL' },
  { id: 'a2', name: 'Imóvel Exemplo', offBudget: true, currency: 'BRL' },
  { id: 'a3', name: 'Conta USD', offBudget: false, currency: 'USD' },
];
const FAVORECIDOS = [{ id: 'p1', name: 'Padaria' }, { id: 'p2', name: 'Mercado Central' }];
const CATEGORIAS = [
  { id: 'c0', name: 'Antiga' }, { id: 'c1', name: 'Mercado' },
  { id: 'c2', name: 'Padaria' }, { id: 'c3', name: 'Casa' }, { id: 'c9', name: 'Nova' },
];

const regraCategoria = (value = 'c1', id = 'r1') => ({ id, stage: null, conditionsOp: 'and',
  conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
  actions: [{ field: 'category', op: 'set', value }] });
const regraPorFavorecido = (value = 'c1', id = 'r2') => ({ id, stage: null, conditionsOp: 'and',
  conditions: [{ field: 'payee', op: 'is', value: 'p1' }],
  actions: [{ field: 'category', op: 'set', value }] });

/** Cobertura de um conjunto sem regra de agendamento: as demais são o conjunto inteiro. */
function semAgendamento(eligibleCount, supportedCount, supportedRate) {
  const contagem = { eligibleCount, supportedCount,
    inconclusiveCount: eligibleCount - supportedCount, supportedRate };
  return { ...contagem, scheduleCount: 0, nonSchedule: contagem };
}

/** Execução do trace com o estado de entrada observado na importação. */
function execucao(transactionId, inputState, over = {}) {
  return { executionId: `exec-${transactionId}`, transactionId, trigger: 'tick',
    startedAt: over.startedAt ?? '2026-06-10T10:00:00.000Z', finishedAt: '2026-06-10T10:00:01.000Z',
    pipelineVersion: '1.0.0', status: 'ok', expectedSteps: [], observedSteps: [],
    missingSteps: [], inputState, finalState: null, steps: [], ...over };
}

/**
 * Fontes sintéticas. `automacaoMetricas` devolve as execuções filtradas como o
 * store real; `automacaoContas`, `payees` e `categories` são os catálogos.
 * @param {any} [over]
 */
function fontes({ regras = [regraCategoria()], transacoes = TRANSACOES_BASE, execucoes = [],
  estadoTrace = 'ok', motivoTrace, contas = CONTAS, favorecidos = FAVORECIDOS,
  categorias = CATEGORIAS, chamadas = [] } = {}) {
  const base = fakeSources();
  const rows = structuredClone(transacoes);
  return { ...base,
    budgetId: () => ORCAMENTO,
    transactions: async month => rows.filter(row => row.date.startsWith(month)),
    rules: async () => structuredClone(regras),
    payees: async () => structuredClone(favorecidos),
    categories: async () => structuredClone(categorias),
    automacaoContas: async () => structuredClone(contas),
    automacaoMetricas: async query => {
      chamadas.push(['automacaoMetricas', query]);
      if (estadoTrace !== 'ok') return { estado: estadoTrace, motivo: motivoTrace, inicioTrace: null, execucoes: [] };
      return { estado: 'ok', inicioTrace: '2026-05-01T00:00:00.000Z',
        execucoes: execucoes.filter(item => (!query.de || item.startedAt >= query.de)
          && (!query.ate || item.startedAt <= query.ate)) };
    },
    salvarRegra: () => { chamadas.push(['salvarRegra']); throw new Error('escrita proibida'); },
    updateTransaction: () => { chamadas.push(['updateTransaction']); throw new Error('escrita proibida'); },
    insert: () => { chamadas.push(['insert']); throw new Error('escrita proibida'); },
    deleteRule: () => { chamadas.push(['deleteRule']); throw new Error('escrita proibida'); },
    applyRules: () => { chamadas.push(['applyRules']); throw new Error('escrita proibida'); },
    classify: () => { chamadas.push(['classify']); throw new Error('IA não deveria ser chamada'); },
    narrate: () => { chamadas.push(['narrate']); throw new Error('IA não deveria ser chamada'); },
    toolLoop: () => { chamadas.push(['toolLoop']); throw new Error('IA não deveria ser chamada'); },
    provider: () => { chamadas.push(['provider']); throw new Error('IA não deveria ser chamada'); } };
}

const ask = (sources, args) => runTool(sources, TOOL, { ...JANELA, inputMode: 'current_state', ...args });

test('módulo publicado em 93- com o contrato de ensaio somente leitura', () => {
  assert.deepEqual(MODULO.definicoes.map(tool => tool.name), [TOOL]);
  const tool = MODULO.definicoes[0];
  assert.deepEqual(tool.inputSchema.required.sort(), ['ate', 'candidate', 'de']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),
    ['accountIds', 'ate', 'candidate', 'cursor', 'de', 'inputMode', 'maxTransactions',
      'sampleLimit', 'transactionIds']);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.properties.candidate.properties.operation.enum,
    ['add', 'replace', 'disable']);
  assert.deepEqual(tool.inputSchema.properties.inputMode.enum, ['original_snapshot', 'current_state']);
});

test('U03.1: baseline e candidato dão categorias diferentes sem alterar os dados', async () => {
  const regras = [regraCategoria('c1')];
  const fonte = fontes({ regras });
  const antes = crypto.createHash('sha256').update(JSON.stringify(regras)).digest('hex');
  const out = await ask(fonte, { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.equal(out.dryRun, true);
  assert.equal(out.eligibleCount, 3);
  assert.equal(out.processedCount, 3);
  assert.equal(out.changedCount, 2);
  assert.equal(out.matchCount, 2);
  assert.notEqual(out.baselineFingerprint, out.candidateFingerprint);
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.baselineState.categoryId, 'c1');
  assert.equal(t1.candidateState.categoryId, 'c2');
  assert.deepEqual(t1.changedFields, ['categoryId']);
  const t3 = out.examples.find(item => item.transactionId === 't3');
  assert.equal(t3.baselineState.categoryId, null);
  assert.equal(t3.candidateState.categoryId, null);
  assert.equal(crypto.createHash('sha256').update(JSON.stringify(regras)).digest('hex'), antes);
});

test('U03.2: regra posterior sobrescreve a candidata e o resultado final não muda', async () => {
  const regras = [regraCategoria('c1', 'r1'), regraPorFavorecido('c1', 'r2')];
  const out = await ask(fontes({ regras }), { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c3' }] } } });
  assert.equal(out.changedCount, 0);
  assert.equal(out.matchCount, 2);
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.deepEqual(t1.changedFields, []);
  assert.deepEqual(t1.overrides.map(item => [item.field, item.previousRuleId, item.byRuleId]),
    [['categoryId', 'r1', 'r2']]);
  assert.ok(out.potentialConflicts.some(item => item.simulated === true
    && item.transactionId === 't1' && item.field === 'categoryId'));
});

test('U03.3: condição sobre favorecido alterado por regra anterior respeita a ordem real', async () => {
  const pre = { id: 'r-pre', stage: 'pre', conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'contains', value: 'loja' }],
    actions: [{ field: 'payee', op: 'set', value: 'p2' }] };
  const transacoes = [structuredClone(TRANSACOES_BASE[0]),
    { ...structuredClone(TRANSACOES_BASE[1]), id: 't9', payeeId: 'p1', payeeName: 'Padaria',
      importedDescription: 'LOJA MODELO', categoryId: null, currency: 'BRL', accountId: 'a1' }];
  const out = await ask(fontes({ regras: [pre], transacoes }), { transactionIds: ['t9'],
    candidate: { operation: 'add', definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: 'p2' }],
      actions: [{ field: 'category', op: 'set', value: 'c9' }] } } });
  const t9 = out.examples.find(item => item.transactionId === 't9');
  assert.equal(t9.candidateState.payeeId, 'p2');
  assert.equal(t9.candidateState.categoryId, 'c9');
  assert.equal(t9.baselineState.categoryId, null);
  assert.deepEqual(t9.changedFields, ['categoryId']);
});

test('U03.4: operador inválido é rejeitado na entrada', async () => {
  await assert.rejects(ask(fontes({}), { candidate: { operation: 'add',
    definition: { conditionsOp: 'and', conditions: [{ field: 'payee', op: 'isNot', value: 'p1' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } }),
  (/** @type {any} */ error) => error.toolError === true && /invalid_arguments/.test(error.message));
  await assert.rejects(ask(fontes({}), { candidate: { operation: 'disable', ruleId: 'inexistente' } }),
    (/** @type {any} */ error) => error.toolError === true && /invalid_arguments/.test(error.message));
});

test('U03.5: entrada histórica indisponível sinaliza limitação sem dizer que é total', async () => {
  const out = await ask(fontes({ estadoTrace: 'unavailable', motivoTrace: 'sem_historico' }),
    { inputMode: 'original_snapshot', candidate: { operation: 'add', definition: { conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'contains', value: 'compra' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.equal(out.inputMode, 'original_snapshot');
  assert.equal(out.meta.status, 'partial');
  assert.equal(out.meta.complete, false);
  assert.ok(out.meta.statusReasons.includes('historical_input_unavailable'));
  assert.equal(out.meta.inputModeCounts.currentState, 3);
  assert.equal(out.meta.inputModeCounts.originalSnapshot, 0);
  assert.ok(out.examples.every(item => item.reasonCodes.includes('historical_input_current_fallback')));
  assert.equal(out.meta.trace.state, 'unavailable');
  assert.equal(out.meta.trace.reason, 'sem_historico');
  assert.deepEqual(out.meta.coverage.transactions.byInputMode, {
    originalSnapshot: { completeCount: 0, partialCount: 0 },
    currentState: { completeCount: 3, partialCount: 0 },
  });
});

test('U03.5b: snapshot histórico parcial usa o original quando existe e declara o restante', async () => {
  const snap = { accountId: 'a1', amount: -150000, categoryId: null, cleared: 0,
    date: '2026-06-10', importedPayee: 'DL*PADARIA 123', notes: 'compra', payeeId: 'p1', transferId: null };
  const transacoes = [structuredClone(TRANSACOES_BASE[0]),
    { ...structuredClone(TRANSACOES_BASE[1]), categoryId: 'c1' }];
  const out = await ask(fontes({ transacoes, execucoes: [execucao('t1', snap)] }),
    { inputMode: 'original_snapshot', candidate: { operation: 'replace', ruleId: 'r1', definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.equal(out.meta.status, 'partial');
  assert.ok(out.meta.statusReasons.includes('historical_input_partial'));
  assert.equal(out.meta.inputModeCounts.originalSnapshot, 1);
  assert.equal(out.meta.inputModeCounts.currentState, 1);
  assert.deepEqual(out.meta.coverage.transactions.byInputMode, {
    originalSnapshot: { completeCount: 1, partialCount: 0 },
    currentState: { completeCount: 1, partialCount: 0 },
  });
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.baselineState.categoryId, 'c1');
  assert.ok(t1.reasonCodes.includes('historical_input_original'));
  const t2 = out.examples.find(item => item.transactionId === 't2');
  assert.ok(t2.reasonCodes.includes('historical_input_current_fallback'));
});

test('U03.6: nenhuma chamada de IA, nem do provedor', async () => {
  const chamadas = [];
  const out = await ask(fontes({ chamadas }), { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.equal(out.dryRun, true);
  assert.deepEqual(chamadas.filter(([nome]) => ['classify', 'narrate', 'toolLoop', 'provider'].includes(nome)), []);
});

test('U03.7: execução repetida sobre o mesmo estado é determinística', async () => {
  const args = { candidate: { operation: 'replace', ruleId: 'r1', definition: { stage: null,
    conditionsOp: 'and', conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
    actions: [{ field: 'category', op: 'set', value: 'c2' }] } } };
  const primeira = await ask(fontes({}), args);
  const segunda = await ask(fontes({}), args);
  assert.deepEqual(segunda, primeira);
  assert.equal(segunda.baselineFingerprint, primeira.baselineFingerprint);
  assert.equal(segunda.candidateFingerprint, primeira.candidateFingerprint);
});

test('U03.8: hashes do razão, da configuração e das regras ficam idênticos antes e depois', async () => {
  const regras = [regraCategoria('c1')];
  const razao = [{ id: 'ev-1', campo: 'category', depois: 'c0' }];
  const configuracao = { orcamento: ORCAMENTO, moeda: 'BRL' };
  const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const antes = { razao: hash(razao), config: hash(configuracao), regras: hash(regras) };
  const chamadas = [];
  const fonte = fontes({ regras: structuredClone(regras), chamadas });
  Object.freeze(regras);
  const out = await ask(fonte, { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.equal(out.dryRun, true);
  assert.deepEqual({ razao: hash(razao), config: hash(configuracao), regras: hash(regras) }, antes);
  assert.deepEqual(chamadas.filter(([nome]) => ['salvarRegra', 'updateTransaction', 'insert',
    'deleteRule', 'applyRules'].includes(nome)), []);
});

test('U03.9: resultado truncado não é rotulado como total e o cursor continua', async () => {
  const args = { maxTransactions: 1, sampleLimit: 1, candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } };
  const fonte = fontes({});
  const primeira = await ask(fonte, args);
  assert.equal(primeira.eligibleCount, 3);
  assert.equal(primeira.processedCount, 1);
  assert.equal(primeira.truncated, true);
  assert.equal(primeira.meta.complete, false);
  assert.ok(primeira.nextCursor);
  assert.equal(primeira.meta.status, 'partial');
  assert.ok(primeira.meta.statusReasons.includes('truncated'));
  const segunda = await ask(fonte, { ...args, cursor: primeira.nextCursor });
  const terceira = await ask(fonte, { ...args, cursor: segunda.nextCursor });
  assert.equal(segunda.processedCount, 1);
  assert.equal(terceira.processedCount, 1);
  assert.equal(terceira.truncated, false);
  assert.equal(terceira.nextCursor, undefined);
  assert.equal(primeira.processedCount + segunda.processedCount + terceira.processedCount, 3);
  for (const page of [primeira, segunda, terceira]) {
    const coverage = page.meta.coverage.transactions;
    assert.equal(coverage.scope, 'processed_page');
    assert.equal(coverage.processedCount, 1);
    assert.equal(coverage.eligibleCount, 3);
    assert.equal(coverage.truncated, page.truncated);
    assert.equal(coverage.completeRate, 1);
  }
});

test('disable de regra existente remove o efeito e de inexistente é rejeitado', async () => {
  const out = await ask(fontes({}), { candidate: { operation: 'disable', ruleId: 'r1' } });
  assert.equal(out.changedCount, 2);
  assert.equal(out.examples.find(item => item.transactionId === 't1').candidateState.categoryId, null);
  await assert.rejects(ask(fontes({}), { candidate: { operation: 'disable', ruleId: 'sem-regra' } }),
    (/** @type {any} */ error) => error.toolError === true && /invalid_arguments/.test(error.message));
});

test('relação de categorias, volume por moeda e possíveis conflitos vêm simulados', async () => {
  const out = await ask(fontes({}), { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  const transicao = out.categoryTransitions.find(item => item.fromCategoryId === 'c1'
    && item.toCategoryId === 'c2');
  assert.equal(transicao.count, 2);
  assert.deepEqual(transicao.volumeByCurrency, [
    { currency: 'BRL', transactionCount: 1, volume: 1500 },
    { currency: 'USD', transactionCount: 1, volume: 25 },
  ]);
  assert.equal(out.volumeByCurrency.find(item => item.currency === 'USD').volume, 25);
  assert.deepEqual(out.impactByField, { categoryId: 2 });
  assert.equal(out.resolvedUncategorizedCount, 0);
  assert.equal(out.newlyUncategorizedCount, 0);
  assert.ok(out.regressionCandidates.every(item => item.simulated === true));
  assert.ok(out.regressionCandidates.every(item => item.reasonCodes.includes('not_a_correctness_verdict')));
  assert.ok(out.potentialConflicts.every(item => item.simulated === true));
});

test('categoria que fica sem categoria entra em newlyUncategorized e não afirma acerto', async () => {
  const out = await ask(fontes({}), { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: null }] } } });
  assert.equal(out.newlyUncategorizedCount, 2);
  assert.equal(out.resolvedUncategorizedCount, 0);
  assert.ok(out.examples.every(item => item.reasonCodes.includes('not_a_correctness_verdict')));
});

test('categoria proposta para lançamento sem categoria entra em resolvedUncategorized', async () => {
  const transacoes = [{ ...structuredClone(TRANSACOES_BASE[0]), categoryId: null }];
  const out = await ask(fontes({ regras: [], transacoes }), { candidate: { operation: 'add',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.equal(out.resolvedUncategorizedCount, 1);
  assert.equal(out.newlyUncategorizedCount, 0);
});

test('snapshot original é a base mesmo quando o estado atual já está categorizado', async () => {
  const snap = { accountId: 'a1', amount: -150000, categoryId: null, cleared: 0,
    date: '2026-06-10', importedPayee: 'DL*PADARIA 123', notes: 'compra', payeeId: 'p1', transferId: null };
  const transacoes = [{ ...structuredClone(TRANSACOES_BASE[0]), categoryId: 'c1' }];
  const regraNula = { id: 'r-nula', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'category', op: 'is', value: null }],
    actions: [{ field: 'category', op: 'set', value: 'c5' }] };
  const out = await ask(fontes({ regras: [regraNula], transacoes, execucoes: [execucao('t1', snap)] }),
    { inputMode: 'original_snapshot', candidate: { operation: 'replace', ruleId: 'r-nula',
      definition: { stage: null, conditionsOp: 'and',
        conditions: [{ field: 'category', op: 'is', value: null }],
        actions: [{ field: 'category', op: 'set', value: 'c6' }] } } });
  assert.equal(out.meta.status, 'complete');
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.baselineState.categoryId, 'c5');
  assert.equal(t1.candidateState.categoryId, 'c6');
  assert.deepEqual(t1.changedFields, ['categoryId']);
});

test('candidato com matches é recusado na entrada com motivo', async () => {
  for (const value of ['^compra', '(a|aa)+$']) {
    await assert.rejects(ask(fontes({}), { candidate: { operation: 'add',
      definition: { conditionsOp: 'and',
        conditions: [{ field: 'notes', op: 'matches', value }],
        actions: [{ field: 'category', op: 'set', value: 'c1' }] } } }),
    (/** @type {any} */ error) => error.toolError === true && /invalid_arguments/.test(error.message)
      && /regex_condition_not_supported/.test(error.message));
  }
  await assert.rejects(ask(fontes({}), { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'matches', value: '^compra' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }] } } }),
  (/** @type {any} */ error) => error.toolError === true && /invalid_arguments/.test(error.message)
    && /regex_condition_not_supported/.test(error.message));
});

test('regra existente com matches fica inconclusiva sem executar a expressão', async () => {
  const regraRegex = { id: 'r-regex', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'matches', value: '(a|aa)+$' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] };
  const transacoes = [{ ...structuredClone(TRANSACOES_BASE[0]), notes: `${'a'.repeat(60)}!` }];
  const inicio = Date.now();
  const out = await ask(fontes({ regras: [regraRegex], transacoes }), {
    candidate: { operation: 'replace', ruleId: 'r-regex', definition: { stage: null,
      conditionsOp: 'and', conditions: [{ field: 'notes', op: 'contains', value: 'compra' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  const decorrido = Date.now() - inicio;
  assert.ok(decorrido < 1000, `ensaio gastou ${decorrido} ms`);
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.partial, true);
  assert.ok(t1.reasonCodes.includes('partial_result'));
  assert.equal(t1.baselineState.categoryId, null);
  assert.equal(out.meta.status, 'partial');
  assert.ok(out.meta.statusReasons.includes('inconclusive_rules'));
  const inconclusivas = out.meta.ruleSets.inconclusiveBaseline;
  assert.ok(inconclusivas.some(item => item.ruleId === 'r-regex'
    && item.reasonCodes.includes('regex_condition_not_supported')));
});

test('regra existente com operador fora do subconjunto fica inconclusiva e o ensaio partial', async () => {
  const regraPayee = { id: 'r-payee', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'contains', value: 'padaria' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] };
  const transacoes = [structuredClone(TRANSACOES_BASE[0])];
  const out = await ask(fontes({ regras: [regraPayee], transacoes }), {
    candidate: { operation: 'add', definition: { conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'contains', value: 'inexistente' }],
      actions: [{ field: 'category', op: 'set', value: 'c9' }] } } });
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.baselineState.categoryId, null);
  assert.equal(t1.candidateState.categoryId, null);
  assert.equal(t1.partial, true);
  assert.ok(t1.reasonCodes.includes('partial_result'));
  assert.equal(out.meta.status, 'partial');
  assert.equal(out.meta.complete, false);
  assert.ok(out.meta.statusReasons.includes('inconclusive_rules'));
  assert.ok(out.meta.ruleSets.inconclusiveBaseline.some(item => item.ruleId === 'r-payee'
    && item.reasonCodes.includes('unsupported_condition_operator')));
});

test('candidata que reafirma a categoria atual ainda conflita com a regra posterior', async () => {
  const post = { id: 'r-post', stage: 'post', conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'contains', value: 'compra' }],
    actions: [{ field: 'category', op: 'set', value: 'c2' }] };
  const transacoes = [{ ...structuredClone(TRANSACOES_BASE[0]), categoryId: 'c1' }];
  const out = await ask(fontes({ regras: [post], transacoes }), {
    inputMode: 'current_state',
    candidate: { operation: 'add', definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'contains', value: 'compra' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }] } } });
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(out.matchCount, 1);
  assert.equal(out.changedCount, 0);
  assert.equal(t1.baselineState.categoryId, 'c2');
  assert.equal(t1.candidateState.categoryId, 'c2');
  assert.deepEqual(t1.changedFields, []);
  assert.ok(out.potentialConflicts.some(item => item.transactionId === 't1'
    && item.field === 'categoryId' && item.candidateRuleId === 'regra-candidata'
    && item.byRuleId === 'r-post' && item.previousValue === 'c1' && item.value === 'c2'));
});

test('override entre duas regras existentes não entra nos conflitos da proposta', async () => {
  const regras = [regraCategoria('c1', 'r1'), regraPorFavorecido('c3', 'r2')];
  const out = await ask(fontes({ regras }), { candidate: { operation: 'add',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'contains', value: 'inexistente' }],
      actions: [{ field: 'category', op: 'set', value: 'c9' }] } } });
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.baselineState.categoryId, 'c3');
  assert.deepEqual(t1.overrides, []);
  assert.deepEqual(out.potentialConflicts, []);
  assert.equal(out.changedCount, 0);
});

test('quantias publicadas saem em reais decimais; centavos ficam só na avaliação', async () => {
  const out = await ask(fontes({}), { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.amount, -1500);
  assert.equal(t1.baselineState.amount, -1500);
  assert.equal(t1.candidateState.amount, -1500);
  const t2 = out.examples.find(item => item.transactionId === 't2');
  assert.equal(t2.amount, -25);
  assert.equal(t2.baselineState.amount, -25);
  // Os totais já eram em reais e não mudam com a conversão da projeção.
  assert.equal(out.volumeByCurrency.find(item => item.currency === 'BRL').volume, 1500);
  assert.equal(out.volumeByCurrency.find(item => item.currency === 'USD').volume, 25);
});

test('falha do catálogo de contas torna o ensaio partial com motivo, sem silêncio', async () => {
  const fontesQuebradas = { ...fontes({}),
    automacaoContas: async () => { throw new Error('leitura do orçamento falhou'); } };
  const out = await ask(fontesQuebradas, { candidate: { operation: 'replace', ruleId: 'r1',
    definition: { stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.equal(out.meta.status, 'partial');
  assert.equal(out.meta.complete, false);
  assert.ok(out.meta.statusReasons.includes('contas_indisponiveis'));
});

test('o catálogo do orçamento inclui conta fechada e sem lançamento na janela', async t => {
  const { dbPath, dir, db } = bancoDoOrcamento();
  const inserir = db.prepare(
    'INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, ?)');
  inserir.run('a1', 'Banco Aurora', 0, 0, 1);
  inserir.run('a9', 'Conta Encerrada', 0, 1, 2);
  db.close();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  isolarOrcamento(t, dbPath);
  const catalogo = await fontesExtras().automacaoContas();
  assert.deepEqual(catalogo.find(conta => conta.id === 'a9'),
    { id: 'a9', name: 'Conta Encerrada', offBudget: false, closed: true, currency: 'BRL' });
});

test('snapshot apontando para conta fechada fora dos lançamentos resolve pelo catálogo', async t => {
  const { dbPath, dir, db } = bancoDoOrcamento();
  const inserir = db.prepare(
    'INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, ?)');
  inserir.run('a1', 'Banco Aurora', 0, 0, 1);
  inserir.run('a9', 'Conta Encerrada', 0, 1, 2);
  db.close();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  isolarOrcamento(t, dbPath);
  const catalogo = await fontesExtras().automacaoContas();
  const regraConta = { id: 'r-conta', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'account', op: 'onBudget', value: '' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] };
  const snap = { accountId: 'a9', amount: -150000, date: '2026-06-10', categoryId: null };
  const out = await ask({ ...fontes({ regras: [regraConta],
    transacoes: [structuredClone(TRANSACOES_BASE[0])], execucoes: [execucao('t1', snap)] }),
  automacaoContas: async () => catalogo }, {
    inputMode: 'original_snapshot', candidate: { operation: 'add',
      definition: { conditionsOp: 'and',
        conditions: [{ field: 'account', op: 'is', value: 'a1' }],
        actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  assert.deepEqual(out.meta.coverage.transactions.byInputMode, {
    originalSnapshot: { completeCount: 1, partialCount: 0 },
    currentState: { completeCount: 0, partialCount: 0 },
  });
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.baselineState.categoryId, 'c1');
  assert.equal(t1.partial, false);
  assert.equal(out.meta.status, 'complete');
});

test('snapshot sem conta deixa a condição sobre conta inconclusiva e meta não complete', async () => {
  const regraConta = { id: 'r-conta', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'account', op: 'is', value: 'a1' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] };
  const snap = { amount: -150000, date: '2026-06-10', categoryId: null };
  const out = await ask(fontes({ regras: [regraConta],
    transacoes: [structuredClone(TRANSACOES_BASE[0])], execucoes: [execucao('t1', snap)] }), {
    inputMode: 'original_snapshot', candidate: { operation: 'add',
      definition: { conditionsOp: 'and',
        conditions: [{ field: 'amount', op: 'is', value: 1 }],
        actions: [{ field: 'category', op: 'set', value: 'c2' }] } } });
  const t1 = out.examples.find(item => item.transactionId === 't1');
  assert.equal(t1.baselineState.categoryId, null);
  assert.equal(t1.partial, true);
  assert.ok(t1.reasonCodes.includes('partial_result'));
  assert.equal(out.matchCount, 0);
  assert.notEqual(out.meta.status, 'complete');
  assert.equal(out.meta.status, 'partial');
  assert.ok(out.meta.statusReasons.includes('inconclusive_rules'));
  assert.equal(out.meta.trace.state, 'ok');
  assert.equal(out.meta.coverage.rules.baseline.supportedRate, 1);
  assert.equal(out.meta.coverage.transactions.byInputMode.originalSnapshot.partialCount, 1);
});

test('sem orçamento legível a fonte do catálogo falha em vez de fingir lista vazia', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-automacao-sem-banco-'));
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = dir;
  isolarOrcamento(t, path.join(dir, 'nao-existe', 'db.sqlite'));
  t.after(() => {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.throws(() => fontesExtras().automacaoContas(), /db\.sqlite não encontrado/);
});

test('orçamento de tempo é conferido a cada lançamento e o cursor retoma sem perder linha', async () => {
  const modelo = structuredClone(TRANSACOES_BASE[0]);
  const transacoes = Array.from({ length: 150 }, (_, indice) =>
    ({ ...structuredClone(modelo), id: `t${indice + 1}`, date: '2026-06-10' }));
  let tick = 0;
  const now = () => (tick += 1000);
  const exec = MODULO.createExecutor({ now });
  const candidato = { operation: 'add', definition: { conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'contains', value: 'compra' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] } };
  const executar = extra => exec(fontes({ regras: [], transacoes }),
    { ...JANELA, inputMode: 'current_state', maxTransactions: 200, candidate: candidato, ...extra });
  const primeira = await executar({});
  assert.equal(primeira.processedCount, 100);
  assert.equal(primeira.changedCount, 100);
  assert.equal(primeira.truncated, true);
  assert.ok(primeira.nextCursor);
  assert.ok(primeira.meta.statusReasons.includes('time_budget'));
  assert.equal(primeira.meta.coverage.transactions.completeCount, 100);
  const segunda = await executar({ cursor: primeira.nextCursor });
  assert.equal(segunda.processedCount, 50);
  assert.equal(segunda.changedCount, 50);
  assert.equal(segunda.meta.coverage.transactions.completeCount, 50);
  assert.equal(segunda.truncated, false);
  assert.equal(segunda.nextCursor, undefined);
});

test('cobertura usa denominadores independentes e conta cada regra inconclusiva uma vez', async () => {
  const unsupported = { ...regraCategoria('c1', 'unsupported'),
    actions: [{ field: 'cleared', op: 'set', value: true }] };
  const multiple = { ...regraCategoria('c1', 'multiple'),
    actions: [{ field: 'cleared', op: 'set', value: true }, { op: 'append-notes', value: 'x' }] };
  const regras = [...Array.from({ length: 8 }, (_, i) => regraCategoria('c1', `r${i}`)),
    unsupported, multiple];
  const out = await ask(fontes({ regras }), { sampleLimit: 1,
    candidate: { operation: 'disable', ruleId: 'multiple' } });
  assert.equal(out.meta.ruleSets.inconclusiveBaseline.find(rule => rule.ruleId === 'multiple').reasonCodes.length, 2);
  assert.deepEqual(out.meta.coverage.rules, {
    baseline: semAgendamento(10, 8, 0.8),
    candidate: semAgendamento(9, 8, 8 / 9),
  });
  assert.equal(out.examples.length, 1);
  assert.deepEqual(out.meta.coverage.transactions, {
    scope: 'processed_page', eligibleCount: 3, processedCount: 3, completeCount: 1, partialCount: 2,
    completeRate: 1 / 3, truncated: false, byInputMode: {
      originalSnapshot: { completeCount: 0, partialCount: 0 },
      currentState: { completeCount: 1, partialCount: 2 },
    },
  });
});

test('cobertura com zero regras ou lançamentos elegíveis tem razão nula', async () => {
  const out = await ask(fontes({ transacoes: [] }), { candidate: { operation: 'disable', ruleId: 'r1' } });
  assert.deepEqual(out.meta.coverage.rules.candidate,
    semAgendamento(0, 0, null));
  assert.equal(out.meta.coverage.transactions.completeRate, null);
  assert.equal(out.meta.coverage.transactions.processedCount, 0);
});

test('texto vazio casa, mas a candidata sobrescrita deixa o mesmo estado final', async () => {
  const post = { ...regraPorFavorecido('c1', 'post'), stage: 'post' };
  const transacoes = [{ ...TRANSACOES_BASE[0], notes: null }];
  const out = await ask(fontes({ regras: [post], transacoes }), {
    candidate: { operation: 'add', definition: {
      conditions: [{ field: 'notes', op: 'is', value: '' }, { field: 'account', op: 'onBudget', value: null }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }],
    } },
  });
  assert.equal(out.matchCount, 1);
  assert.equal(out.changedCount, 0);
  assert.equal(out.potentialConflicts[0].byRuleId, 'post');
  assert.equal(out.meta.coverage.transactions.completeCount, 1);
  assert.equal(out.engineVersion, 'actual-26.12.0/sim-v3');
});

test('cursor anterior ainda continua ensaio sem as condições ampliadas', async () => {
  const { createPager } = require('../daemon/ferramentas/cursor.js');
  const paginate = createPager({ secret: Buffer.alloc(32, 7), now: () => 100 });
  const candidate = { operation: 'disable', ruleId: 'r1' };
  const filters = { ...JANELA, accountIds: [], transactionIds: [], candidate, inputMode: 'current_state',
    maxTransactions: 1, sampleLimit: 25 };
  const rows = TRANSACOES_BASE.map((row, i) => ({ key: String(i).padStart(8, '0'), rows: [row] }));
  const previous = paginate({ rows, order: [['key', 'asc']], size: 1,
    scope: { contract: TOOL, budgetId: ORCAMENTO, filters } });
  const run = MODULO.createExecutor({ paginate });
  const args = { ...JANELA, candidate, inputMode: 'current_state',
    maxTransactions: 1 };
  const resumed = { ...args, cursor: previous.nextCursor };
  const out = await run(fontes({}), resumed);
  assert.equal(out.examples[0].transactionId, 't2');
  assert.equal(out.engineVersion, 'actual-26.12.0/sim-v2');
  const affected = { ...regraCategoria(), conditions: [{ field: 'notes', op: 'is', value: '' }] };
  const source = fontes({ regras: [affected] });
  await assert.rejects(run(source, resumed), /outros filtros/);
  const first = await run(source, args);
  const second = await run(source, { ...args, cursor: first.nextCursor });
  assert.equal(second.examples[0].transactionId, 't2');
  assert.equal(first.baselineFingerprint, second.baselineFingerprint);
  assert.equal(out.candidateFingerprint, second.candidateFingerprint);

  const onBudget = { ...regraCategoria('c1', 'orcar'),
    conditions: [{ field: 'account', op: 'onBudget', value: '' }] };
  const troca = { ...regraCategoria(), stage: 'pre',
    actions: [{ field: 'account', op: 'set', value: 'a2' }] };
  const comTroca = fontes({ regras: [onBudget, troca] });
  await assert.rejects(run(comTroca, resumed), /outros filtros/);
  const pagina = await run(comTroca, args);
  assert.equal(pagina.engineVersion, 'actual-26.12.0/sim-v3');
  assert.equal(pagina.examples[0].baselineState.categoryId, 'c1');
  assert.equal(pagina.examples[0].baselineState.accountId, 'a2');
  const proxima = await run(comTroca, { ...args, cursor: pagina.nextCursor });
  assert.equal(proxima.examples[0].transactionId, 't2');
  assert.equal(proxima.engineVersion, pagina.engineVersion);
  assert.equal(proxima.baselineFingerprint, pagina.baselineFingerprint);
  assert.equal(proxima.candidateFingerprint, pagina.candidateFingerprint);

  const trocaPosterior = { ...troca, stage: 'post' };
  const semDependencia = await run(fontes({ regras: [trocaPosterior, onBudget] }), resumed);
  assert.equal(semDependencia.engineVersion, 'actual-26.12.0/sim-v2');
  assert.equal(semDependencia.examples[0].transactionId, 't2');
  assert.equal(semDependencia.candidateFingerprint, pagina.candidateFingerprint);

  const substituicao = { ...args, candidate: { operation: 'replace', ruleId: troca.id,
    definition: { conditions: onBudget.conditions, actions: onBudget.actions } } };
  const conjuntosIndependentes = await run(fontes({ regras: [troca] }), substituicao);
  assert.equal(conjuntosIndependentes.engineVersion, 'actual-26.12.0/sim-v2');
});

/** Executor com cursor emitido antes das condições ampliadas, sobre o conjunto dado. */
function retomadaLegada() {
  const { createPager } = require('../daemon/ferramentas/cursor.js');
  const paginate = createPager({ secret: Buffer.alloc(32, 7), now: () => 100 });
  const candidate = { operation: 'disable', ruleId: 'orcar' };
  const args = { ...JANELA, candidate, inputMode: 'current_state', maxTransactions: 1 };
  const filters = { ...JANELA, accountIds: [], transactionIds: [], candidate,
    inputMode: 'current_state', maxTransactions: 1, sampleLimit: 25 };
  const rows = TRANSACOES_BASE.map((row, i) => ({ key: String(i).padStart(8, '0'), rows: [row] }));
  const previous = paginate({ rows, order: [['key', 'asc']], size: 1,
    scope: { contract: TOOL, budgetId: ORCAMENTO, filters } });
  return { run: MODULO.createExecutor({ paginate }), args,
    resumed: { ...args, cursor: previous.nextCursor } };
}

const orcar = { ...regraCategoria('c1', 'orcar'),
  conditions: [{ field: 'account', op: 'onBudget', value: '' }] };
const trocaPre = (conditionsOp, conditions) => ({ id: 'troca', stage: 'pre', conditionsOp,
  conditions, actions: [{ field: 'account', op: 'set', value: 'a2' }] });
const regex = { field: 'notes', op: 'matches', value: '^compra' };
const contemCompra = { field: 'notes', op: 'contains', value: 'compra' };

test('cursor anterior continua quando nenhuma regra pode trocar a conta', async () => {
  const { run, resumed } = retomadaLegada();
  const casos = [trocaPre('and', [regex]), trocaPre('and', [contemCompra, regex]),
    trocaPre('or', [regex, regex]), trocaPre('and', [])];
  for (const troca of casos) {
    const out = await run(fontes({ regras: [troca, orcar] }), resumed);
    assert.equal(out.engineVersion, 'actual-26.12.0/sim-v2', JSON.stringify(troca));
    assert.equal(out.examples[0].transactionId, 't2');
  }
});

test('OR com ramo verdadeiro troca a conta, rejeita o cursor anterior e retoma em sim-v3', async () => {
  const { run, args, resumed } = retomadaLegada();
  const source = fontes({ regras: [trocaPre('or', [regex, contemCompra]), orcar] });
  await assert.rejects(run(source, resumed), /outros filtros/);
  const first = await run(source, args);
  assert.equal(first.engineVersion, 'actual-26.12.0/sim-v3');
  assert.equal(first.examples[0].baselineState.accountId, 'a2');
  assert.equal(first.examples[0].baselineState.categoryId, 'c1');
  const second = await run(source, { ...args, cursor: first.nextCursor });
  assert.equal(second.engineVersion, first.engineVersion);
  assert.equal(second.examples[0].transactionId, 't2');
});

test('regra existente sem condições é suportada e não torna o lançamento parcial', async () => {
  const vazia = { ...regraCategoria('c9', 'vazia'), conditions: [] };
  const out = await ask(fontes({ regras: [vazia, regraCategoria()] }), {
    candidate: { operation: 'add', definition: {
      conditions: [{ field: 'payee', op: 'is', value: 'p2' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }],
    } },
  });
  assert.deepEqual(out.meta.coverage.rules, {
    baseline: semAgendamento(2, 2, 1),
    candidate: semAgendamento(3, 3, 1),
  });
  assert.equal(out.meta.coverage.transactions.completeCount, 3);
  assert.equal(out.meta.coverage.transactions.partialCount, 0);
  assert.equal(out.meta.status, 'complete');
  assert.equal(out.examples[0].candidateState.categoryId, 'c1');
  assert.equal(out.examples[2].candidateState.categoryId, 'c2');
});

test('ausência da fonte histórica é declarada mesmo com comparação completa pelo fallback', async () => {
  const out = await ask({ ...fontes({}), automacaoMetricas: undefined }, {
    inputMode: 'original_snapshot', candidate: { operation: 'disable', ruleId: 'r1' },
  });
  assert.equal(out.meta.trace.state, 'unavailable');
  assert.equal(out.meta.trace.reason, 'fonte_indisponivel');
  assert.equal(out.meta.status, 'partial');
  assert.equal(out.meta.coverage.transactions.completeCount, out.processedCount);
  assert.equal(out.meta.coverage.transactions.partialCount, 0);
});

const regraAgendamento = (id, value = 'p1') => ({ id, stage: null, conditionsOp: 'and',
  conditions: [{ field: 'payee', op: 'is', value }],
  actions: [{ op: 'link-schedule', value: 'agenda-1' }] });

test('cobertura conta agendamentos à parte sem torná-los suportados', async () => {
  const regras = [regraCategoria('c1', 'comum'), regraAgendamento('s1'), regraAgendamento('s2', 'p9'),
    { ...regraCategoria('c1', 'outra'), actions: [{ field: 'cleared', op: 'set', value: true }] }];
  const out = await ask(fontes({ regras }), { candidate: { operation: 'disable', ruleId: 'outra' } });
  assert.deepEqual(out.meta.coverage.rules.baseline, {
    eligibleCount: 4, supportedCount: 1, inconclusiveCount: 3, supportedRate: 0.25, scheduleCount: 2,
    nonSchedule: { eligibleCount: 2, supportedCount: 1, inconclusiveCount: 1, supportedRate: 0.5 },
  });
  assert.deepEqual(out.meta.coverage.rules.candidate.nonSchedule,
    { eligibleCount: 1, supportedCount: 1, inconclusiveCount: 0, supportedRate: 1 });
  assert.equal(out.meta.coverage.transactions.partialCount, 2);
});

test('conjunto só com agendamentos tem a taxa das demais nula', async () => {
  const out = await ask(fontes({ regras: [regraAgendamento('s1'), regraAgendamento('s2')] }),
    { candidate: { operation: 'disable', ruleId: 's2' } });
  assert.deepEqual(out.meta.coverage.rules.candidate, {
    eligibleCount: 1, supportedCount: 0, inconclusiveCount: 1, supportedRate: 0, scheduleCount: 1,
    nonSchedule: { eligibleCount: 0, supportedCount: 0, inconclusiveCount: 0, supportedRate: null },
  });
});

test('cursor antigo é recusado só no conjunto com condição ampliada, e nada é gravado', async () => {
  const ampliadas = [
    { field: 'imported_payee', op: 'oneOf', value: ['dl*padaria 123'] },
    { field: 'amount', op: 'gt', value: 100, options: { outflow: true } },
  ];
  for (const condition of ampliadas) {
    const { run, args, resumed } = retomadaLegada();
    const intacto = await run(fontes({ regras: [orcar] }), resumed);
    assert.equal(intacto.engineVersion, 'actual-26.12.0/sim-v2');
    const regras = [{ ...regraCategoria('c1', 'orcar'), conditions: [condition] },
      { ...regraCategoria('c9', 'vazia'), conditions: [{ field: 'notes', op: 'is', value: '' }] }];
    const source = fontes({ regras });
    const antes = structuredClone(regras);
    await assert.rejects(run(source, resumed), /outros filtros/);
    // Baseline ampliado e candidato só em sim-v3: vale a versão mais nova dos dois.
    const first = await run(source, args);
    assert.equal(first.engineVersion, 'actual-26.12.0/sim-v4', condition.field);
    assert.equal(first.examples[0].baselineState.categoryId, 'c1');
    const second = await run(source, { ...args, cursor: first.nextCursor });
    assert.equal(second.examples[0].transactionId, 't2');
    assert.deepEqual(regras, antes);
  }
});
