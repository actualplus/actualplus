'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const ACTUAL_PATH = require.resolve('../actual');
const IGNORAR = ['Wallet'];

/** @param {number} n @param {string} favorecido @param {string} payeeId */
const compras = (n, favorecido, payeeId) => Array.from({ length: n }, () => ({
  payeeId, favorecido, categoria: 'cat-super', categoriaNome: 'Supermercado',
}));

// ─── Funções puras ───────────────────────────────────────────────────────────

test('descrição junta favorecido e nota e ignora a nota genérica da carteira', () => {
  const { descricaoDaRevisao } = require('../actual/captura.js');
  const d = (/** @type {string} */ nota, favorecido = 'Mercado Exemplo') =>
    descricaoDaRevisao({ favorecido, nota, ignorarNotas: IGNORAR });
  assert.equal(d('Wallet'), 'Mercado Exemplo');
  assert.equal(d('Wallet · 11:51'), 'Mercado Exemplo');
  assert.equal(d('Wallet · Cartão X · 11:51'), 'Mercado Exemplo');
  assert.equal(d('Compras do mês'), 'Mercado Exemplo · Compras do mês');
  assert.equal(d('Mercado Exemplo'), 'Mercado Exemplo');
  assert.equal(d('Compras do mês', ''), 'Compras do mês');
  assert.equal(d('Wallet · 11:51', ''), '');
});

test('histórico do favorecido exato sugere a categoria', () => {
  const { categoriaDoHistorico } = require('../actual/captura.js');
  const achado = categoriaDoHistorico({
    favorecido: 'MERCADO EXEMPLO', payeeId: 'p-1', historico: compras(3, 'Mercado Exemplo', 'p-1'),
  });
  assert.deepEqual(achado, { categoria: 'cat-super', categoriaNome: 'Supermercado', origem: 'exato' });
});

test('favorecido truncado pelo banco: histórico do parecido sugere a categoria', () => {
  const { categoriaDoHistorico } = require('../actual/captura.js');
  const achado = categoriaDoHistorico({
    favorecido: 'Mercado Exemplo Central', historico: compras(5, 'MERCADO EXEMPLO CENTR', 'p-trunc'),
  });
  assert.equal(achado?.categoria, 'cat-super');
  assert.equal(achado?.origem, 'parecido');
});

test('dois favorecidos parecidos: ambíguo, não sugere', () => {
  const { categoriaDoHistorico } = require('../actual/captura.js');
  const historico = [...compras(3, 'MERCADO EXEMPLO CENTR', 'p-a'), ...compras(3, 'MERCADO EXEMPLO CENTRAL SUL', 'p-b')];
  assert.equal(categoriaDoHistorico({ favorecido: 'Mercado Exemplo Central', historico }), null);
});

test('prefixo curto demais não vira favorecido parecido', () => {
  const { categoriaDoHistorico } = require('../actual/captura.js');
  assert.equal(categoriaDoHistorico({ favorecido: 'Padaria Sol Nascente', historico: compras(5, 'Padaria Sol', 'p-1') }), null);
});

test('favorecido exato sem maioria não cai no parecido', () => {
  const { categoriaDoHistorico } = require('../actual/captura.js');
  const historico = [
    { payeeId: 'p-1', favorecido: 'Mercado Exemplo Central', categoria: 'cat-a' },
    { payeeId: 'p-1', favorecido: 'Mercado Exemplo Central', categoria: 'cat-b' },
    ...compras(5, 'MERCADO EXEMPLO CENTR', 'p-2'),
  ];
  assert.equal(categoriaDoHistorico({ favorecido: 'Mercado Exemplo Central', payeeId: 'p-1', historico }), null);
});

// ─── Cache de sugestões ──────────────────────────────────────────────────────

test('resposta dada só com a nota genérica não vale com a descrição nova', () => {
  const store = require('../integrations/llm/suggestion-store.js');
  const antiga = { id: 't1', amount: -5000, notes: 'Wallet · 11:51', payee: '' };
  const cache = { t1: { fp: `${antiga.amount}|${antiga.notes}`, categoria: null, confianca: 'baixa', at: '2026-11-01' } };
  assert.ok(store.lookupSuggestion(cache, antiga), 'sem favorecido a impressão digital segue a mesma');
  const nova = { ...antiga, description: 'Mercado Exemplo' };
  assert.equal(store.lookupSuggestion(cache, nova), null);
});

// ─── Revisão de não categorizados ────────────────────────────────────────────

/** @param {Record<string, any>} mockExports @param {(pagedata: any) => any} fn */
async function withMockActual(mockExports, fn) {
  const anterior = require.cache[ACTUAL_PATH];
  require.cache[ACTUAL_PATH] = /** @type {any} */ ({ id: ACTUAL_PATH, filename: ACTUAL_PATH, loaded: true, exports: mockExports });
  delete require.cache[require.resolve('../daemon/pagedata.js')];
  try { return await fn(require('../daemon/pagedata.js')); }
  finally {
    if (anterior) require.cache[ACTUAL_PATH] = anterior;
    else delete require.cache[ACTUAL_PATH];
    delete require.cache[require.resolve('../daemon/pagedata.js')];
  }
}

const CATEGORIAS = [{ id: 'cat-super', name: 'Supermercado', group: 'Alimentação' }];

/** @param {Record<string, any>[]} transacoes @param {{nomes?: Record<string, string>, historico?: any[]}} contexto */
function mockRevisao(transacoes, { nomes = {}, historico = [] } = {}) {
  return {
    getOnBudgetAccountIds: async () => new Set(['brl']),
    filterOnBudgetAccounts: (/** @type {any[]} */ contas, /** @type {Set<string>} */ ids) => contas.filter(c => ids.has(c.id)),
    fetchEditLockCodes: (/** @type {string[]} */ ids) => new Map(ids.map(id => [id, null])),
    fetchCurrentMonthUncategorized: async () => transacoes,
    fetchCategoryCatalog: async () => CATEGORIAS,
    fetchPayeeReviewContext: () => ({ nomes, historico }),
  };
}

function uncategorized(/** @type {Record<string, any>} */ extra) {
  return { id: 't1', account: 'Conta BRL', date: '2026-11-10', amount: -5000, notes: 'Wallet · 11:51', payee: '', payeeId: 'p-new', ...extra };
}

async function revisar(/** @type {ReturnType<typeof mockRevisao>} */ mock, /** @type {(req: any) => any} */ responder) {
  const config = require('../config/config.js');
  const llm = require('../integrations/llm');
  const anteriores = { contas: config.actualBudget.accounts, chave: config.llm.apiKey,
    suggest: llm.suggestCategories };
  config.actualBudget.accounts = [{ id: 'brl', name: 'Conta BRL' }];
  const recebidas = [];
  llm.suggestCategories = async (/** @type {any[]} */ txns) => {
    recebidas.push(...txns);
    return responder(txns);
  };
  config.llm.apiKey = 'chave-sintetica';
  try {
    const resultado = await withMockActual(mock, pagedata => pagedata._buildUncategorizedReview());
    return { resultado, recebidas };
  } finally {
    config.actualBudget.accounts = anteriores.contas;
    config.llm.apiKey = anteriores.chave;
    llm.suggestCategories = anteriores.suggest;
  }
}

test('revisão: favorecido truncado no histórico sugere a categoria sem chamar o modelo', async () => {
  const { resultado, recebidas } = await revisar(mockRevisao([uncategorized({})], {
    nomes: { 'p-new': 'Mercado Exemplo Central' },
    historico: compras(5, 'MERCADO EXEMPLO CENTR', 'p-trunc'),
  }), () => null);
  assert.deepEqual(resultado.suggestions, { t1: { categoryName: 'Supermercado', confidence: 'média' } });
  assert.equal(recebidas.length, 0);
  assert.equal(resultado.transactions[0].description, 'Mercado Exemplo Central');
});

test('revisão: favorecido exato no histórico tem confiança alta', async () => {
  const { resultado } = await revisar(mockRevisao([uncategorized({ payeeId: 'p-1' })], {
    nomes: { 'p-1': 'Mercado Exemplo' }, historico: compras(3, 'Mercado Exemplo', 'p-1'),
  }), () => null);
  assert.deepEqual(resultado.suggestions, { t1: { categoryName: 'Supermercado', confidence: 'alta' } });
});

test('revisão: ambíguo vai ao modelo, que recebe o favorecido e não a nota genérica', async () => {
  const historico = [...compras(3, 'MERCADO EXEMPLO CENTR', 'p-a'), ...compras(3, 'MERCADO EXEMPLO CENTRAL SUL', 'p-b')];
  const { resultado, recebidas } = await revisar(mockRevisao([uncategorized({})], {
    nomes: { 'p-new': 'Mercado Exemplo Central' }, historico,
  }), () => [{ id: 't1', categoryName: 'Supermercado', confidence: 'média' }]);
  assert.equal(recebidas.length, 1);
  assert.equal(recebidas[0].description, 'Mercado Exemplo Central');
  assert.equal(recebidas[0].favorecido, 'Mercado Exemplo Central');
  assert.deepEqual(resultado.suggestions, { t1: { categoryName: 'Supermercado', confidence: 'média' } });
});

test('revisão: sem histórico, o nome indicativo vai ao modelo junto com a nota útil', async () => {
  const { recebidas } = await revisar(mockRevisao([uncategorized({ notes: 'Compras da semana' })], {
    nomes: { 'p-new': 'Supermercado Novo' },
  }), () => null);
  assert.equal(recebidas[0].description, 'Supermercado Novo · Compras da semana');
});

test('revisão: sem favorecido resolvido, a nota segue como descrição', async () => {
  const { resultado, recebidas } = await revisar(mockRevisao([uncategorized({ payeeId: null, notes: 'Wallet · 11:51' })]),
    () => null);
  assert.equal(recebidas[0].description, 'Wallet · 11:51');
  assert.equal(resultado.transactions[0].description, 'Wallet · 11:51');
});
