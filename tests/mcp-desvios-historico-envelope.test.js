'use strict';
// `incluirHistorico` com o Plano real em Envelope: o relatório mensal de `actual/insights.js` sobre
// um snapshot normalizado como o do SDK, e a série lida do banco do app.
const { baseParameters, writeParameters } = require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desvios-envelope-'));
process.env.AB_DATA_DIR = dataDir;

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fontesExtras } = require('../daemon/ferramentas/fontes.js');
const { capturarHistorico } = require('../actual/orcamento-historico.js');
const { fetchMonthlySpendingReport } = require('../actual/insights.js');
const { normalizeBudgetMonth, unavailableBudgetMonth } = require('../actual/budget-semantics.js');
const { getDb } = require('../lib/db.js');
const { fakeSources } = require('./_mcp-fixture.js');

const FERRAMENTA = 'analise_desvios_orcamentarios';
const MES = '2026-06';

const orcamento = new Database(':memory:');
orcamento.exec(`CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE reflect_budgets (id TEXT PRIMARY KEY, month INTEGER, category TEXT, amount INTEGER);
  CREATE TABLE zero_budgets (id TEXT PRIMARY KEY, month INTEGER, category TEXT, amount INTEGER)`);
// O cadastro é lido do orçamento configurado; a série, do banco do app.
const pasta = path.join(dataDir, 'casa');
fs.mkdirSync(pasta, { recursive: true });
fs.writeFileSync(path.join(pasta, 'metadata.json'),
  JSON.stringify({ budgetName: 'Casa', groupId: 'grupo-casa' }));
const cadastro = new Database(path.join(pasta, 'db.sqlite'));
cadastro.exec('CREATE TABLE categories (id TEXT, is_income INTEGER, tombstone INTEGER)');
after(() => {
  orcamento.close();
  cadastro.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  writeParameters({ actual: { ...baseParameters().actual, budgetId: 'grupo-casa', budgetName: '' } });
  getDb().exec('DELETE FROM orcamento_revisoes; DELETE FROM orcamento_revisoes_series');
  cadastro.exec('DELETE FROM categories');
  orcamento.exec(`DELETE FROM reflect_budgets; DELETE FROM zero_budgets; DELETE FROM preferences`);
  modo('envelope');
});

function modo(tipo) {
  orcamento.prepare("INSERT OR REPLACE INTO preferences VALUES ('budgetType', ?)").run(tipo);
}

/** Grava os valores (centavos) e observa o orçamento, como o ciclo do app. */
function observar(valores, dia = 1, tabela = 'zero_budgets') {
  const grava = orcamento.prepare(`INSERT OR REPLACE INTO ${tabela} VALUES (?, 202606, ?, ?)`);
  for (const [id, valor] of Object.entries(valores)) grava.run(`202606-${id}`, id, valor);
  const result = capturarHistorico({ agora: new Date(`2026-06-0${dia}T12:00:00.000Z`),
    orcamento: 'grupo-casa', db: orcamento });
  assert.equal(result.status, 'recorded');
}

function cadastrar(id, { receita = 0, excluida = 0 } = {}) {
  cadastro.prepare('INSERT INTO categories VALUES (?, ?, ?)').run(id, receita, excluida);
}

/** O SQLite do orçamento que o relatório do Plano lê. @param {{id: string, hidden?: number}[]} cats */
function bancoDoPlano(cats, tipo) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
    CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE v_schedules (tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, _amount INTEGER, _actions TEXT, _date TEXT, next_date INTEGER,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
    INSERT INTO category_groups (id, name, is_income) VALUES ('g', 'Casa', 0);
  `);
  db.prepare("INSERT INTO preferences VALUES ('budgetType', ?)").run(tipo);
  for (const { id, hidden = 0 } of cats) {
    db.prepare('INSERT INTO categories (id, name, cat_group, hidden) VALUES (?, ?, ?, ?)')
      .run(id, id, 'g', hidden);
  }
  return db;
}

/** Resposta do SDK para o mês, sem gasto. @param {Record<string, number>} alocado em centavos */
function snapshotDoSdk(alocado, ocultas, saldos) {
  const categories = Object.entries(alocado).map(([id, budgeted]) => ({ id, name: id, group_id: 'g',
    is_income: false, hidden: ocultas.includes(id), budgeted, spent: 0,
    balance: budgeted + (saldos[id] ?? 0), carryover: false }));
  const total = categories.reduce((soma, c) => soma + c.budgeted, 0);
  const saldo = categories.reduce((soma, c) => soma + c.balance, 0);
  return { month: MES, incomeAvailable: 0, lastMonthOverspent: 0, forNextMonth: 0,
    totalBudgeted: -total, toBudget: 0, fromLastMonth: 0, totalIncome: 0, totalSpent: 0,
    totalBalance: saldo, categoryGroups: [{ id: 'g', name: 'Casa', is_income: false, hidden: false,
      budgeted: total, spent: 0, balance: saldo, categories }] };
}

/**
 * As fontes com o Plano real.
 * @param {Record<string, number>} alocado em centavos
 * @param {{ocultas?: string[], saldos?: Record<string, number>, inicio?: string, tipo?: string,
 *   semSnapshot?: boolean}} [opcoes]
 */
function fontes(alocado, { ocultas = [], saldos = {}, inicio = '', tipo = 'envelope',
  semSnapshot = false } = {}) {
  const snapshot = semSnapshot ? unavailableBudgetMonth(MES, tipo, 'sdk_indisponivel')
    : tipo === 'envelope'
      ? normalizeBudgetMonth(snapshotDoSdk(alocado, ocultas, saldos), tipo, { month: MES, envelopeStart: inicio })
      : null;
  const plano = async (mes, { incluirZerosOmitidos = false } = {}) => {
    const db = bancoDoPlano(Object.keys(alocado)
      .map(id => ({ id, hidden: ocultas.includes(id) ? 1 : 0 })), tipo);
    if (tipo === 'tracking') {
      for (const [id, valor] of Object.entries(alocado)) {
        db.prepare('INSERT INTO reflect_budgets VALUES (?, 202606, ?, ?)').run(id, id, valor);
      }
    }
    try {
      return fetchMonthlySpendingReport(mes, db, 0, { budgetSnapshot: snapshot, incluirZerosOmitidos,
        includeAccounts: false, referenceDate: new Date(2026, 5, 12) });
    } finally { db.close(); }
  };
  return { ...fakeSources(), plano, historicoDoOrcamento: fontesExtras().historicoDoOrcamento };
}

const rodar = (alocado, opcoes, args = {}) => runTool(fontes(alocado, opcoes), FERRAMENTA,
  { mes: MES, incluirHistorico: true, ...args });

test('500 movidos de B para A: a soma é zero e B, sem linha, aparece no resumo', async () => {
  observar({ A: 50000, B: 50000 });
  observar({ A: 100000, B: 0 }, 2);
  const result = await rodar({ A: 100000, B: 0 });
  assert.deepEqual(result.rows.map(row => row.chave), ['A']);
  const bloco = result.historicoOrcamento;
  assert.equal(bloco.somaDasDiferencas, 0);
  assert.deepEqual([bloco.contagens.categorias, bloco.contagens.comMudanca,
    bloco.contagens.comparaveis, bloco.contagens.foraDasLinhas], [2, 2, 2, 0]);
  assert.deepEqual(bloco.mudaramSemLinha,
    [{ categoriaId: 'B', primeiroValor: 500, valorRegistrado: 0, mudancas: 1 }]);
  assert.equal(bloco.mudaramSemLinhaOmitidas, 0);
  assert.equal(bloco.cobertura.parcial, false);
});

test('a lista das que mudaram sem linha para em 20 e conta as demais', async () => {
  const ids = Array.from({ length: 21 }, (_, i) => `z${String(i).padStart(2, '0')}`);
  observar(Object.fromEntries(ids.map(id => [id, 100])));
  const zeradas = Object.fromEntries(ids.map(id => [id, 0]));
  observar(zeradas, 2);
  const bloco = (await rodar(zeradas)).historicoOrcamento;
  assert.deepEqual([bloco.mudaramSemLinha.length, bloco.mudaramSemLinhaOmitidas,
    bloco.somaDasDiferencas], [20, 1, -21]);
});

test('categoria oculta que mudou fica fora da soma e é contada à parte', async () => {
  cadastrar('oculta');
  observar({ A: 50000, oculta: 10000 });
  observar({ A: 60000, oculta: 30000 }, 2);
  const bloco = (await rodar({ A: 60000, oculta: 30000 }, { ocultas: ['oculta'] })).historicoOrcamento;
  assert.equal(bloco.somaDasDiferencas, 100);
  assert.deepEqual([bloco.contagens.foraDasLinhas, bloco.contagens.foraDasLinhasComMudanca,
    bloco.contagens.foraDasLinhasSemComparacao], [1, 1, 0]);
  assert.equal(bloco.somaDasDiferencasForaDasLinhas, 200);
  assert.deepEqual(bloco.mudaramSemLinha, []);
});

test('fora das linhas sem mudança: diferença desconhecida não vira zero', async () => {
  cadastrar('oculta');
  observar({ A: 50000, oculta: 10000 });
  const bloco = (await rodar({ A: 50000, oculta: 10000 }, { ocultas: ['oculta'] })).historicoOrcamento;
  assert.deepEqual([bloco.contagens.foraDasLinhas, bloco.contagens.foraDasLinhasComMudanca,
    bloco.somaDasDiferencasForaDasLinhas], [1, 0, null]);
});

test('mês anterior ao início do Envelope: histórico indisponível, sem divergência', async () => {
  observar({ A: 1000, B: 2500 });
  const result = await rodar({ A: 1000, B: 2500 }, { inicio: '2026-07' });
  const bloco = result.historicoOrcamento;
  assert.deepEqual([bloco.disponivel, bloco.motivo, bloco.contagens, bloco.somaDasDiferencas,
    bloco.mudaramSemLinha], [false, 'mes_anterior_ao_envelope', null, null, null]);
  for (const row of result.rows) {
    assert.deepEqual([row.historicoOrcamento.valorRegistrado, row.historicoOrcamento.motivo,
      row.historicoOrcamento.motivoDivergencia], [null, 'mes_anterior_ao_envelope', null]);
  }
});

test('o próprio mês de início do Envelope tem histórico', async () => {
  observar({ A: 1000 });
  const bloco = (await rodar({ A: 1000 }, { inicio: MES })).historicoOrcamento;
  assert.deepEqual([bloco.disponivel, bloco.contagens.divergentes], [true, 0]);
});

test('registrado null contra 0 do Plano não é divergência de valor, com ou sem linha', async () => {
  observar({ A: null, B: 500 });
  const omitida = (await rodar({ A: 0, B: 500 })).historicoOrcamento;
  assert.deepEqual([omitida.contagens.categorias, omitida.contagens.divergentes], [2, 0]);
  // Saldo trazido mantém a linha de A no Plano, com 0 alocado.
  const result = await rodar({ A: 0, B: 500 }, { saldos: { A: 100 } });
  const linha = result.rows.find(row => row.chave === 'A').historicoOrcamento;
  assert.deepEqual([linha.valorRegistrado, linha.orcadoAtual, linha.motivoDivergencia],
    [null, 0, 'registrado_ausente_no_plano_zero']);
  assert.equal(result.historicoOrcamento.contagens.divergentes, 0);
});

test('orçado indisponível sai de divergentes e tem contagem própria', async () => {
  observar({ A: 5000 });
  const result = await rodar({ A: 5000 }, { semSnapshot: true });
  assert.equal(result.rows[0].historicoOrcamento.motivoDivergencia, 'orcado_atual_indisponivel');
  const { contagens } = result.historicoOrcamento;
  assert.deepEqual([contagens.divergentes, contagens.orcadoAtualIndisponivel], [0, 1]);
});

test('excluidas conta só despesa excluída com valor diferente de zero', async () => {
  cadastrar('so-zero', { excluida: 1 });
  cadastrar('nula', { excluida: 1 });
  cadastrar('receita', { receita: 1, excluida: 1 });
  cadastrar('com-valor', { excluida: 1 });
  observar({ A: 500, 'so-zero': 0, nula: null, receita: 900, 'com-valor': 100 });
  observar({ 'com-valor': 0 }, 2);
  assert.equal((await rodar({ A: 500 })).historicoOrcamento.contagens.excluidas, 1);
});

test('Tracking: a opção só acrescenta os campos do histórico', async () => {
  modo('tracking');
  observar({ A: 500, B: 0 }, 1, 'reflect_budgets');
  const sources = fontes({ A: 500, B: 0 }, { tipo: 'tracking' });
  const sem = await runTool(sources, FERRAMENTA, { mes: MES });
  const com = await runTool(sources, FERRAMENTA, { mes: MES, incluirHistorico: true });
  const { historicoOrcamento, rows, ...resto } = com;
  const { rows: originais, ...original } = sem;
  assert.deepEqual(resto, original);
  assert.deepEqual(rows.map(({ historicoOrcamento: _linha, ...row }) => row), originais);
  assert.deepEqual([historicoOrcamento.contagens.categorias, historicoOrcamento.mudaramSemLinha,
    historicoOrcamento.contagens.divergentes], [2, [], 0]);
});
