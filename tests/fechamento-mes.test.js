'use strict';
// Fotografia do mês fechado: quando captura, o que grava, o que nunca regrava e o expurgo.

const F = require('./_fechamento-fixture.js');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { planejarCaptura, capturarFechamento, impressaoDigital } =
  require('../actual/fechamento-mes.js');
const { lerFotografia } = require('../actual/fechamento-mes-leitura.js');
const { fetchMonthActivity } = require('../actual/budget.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { expurgarAuditoria } = require('../actual/retencao-auditoria.js');
const pipeline = require('../orchestration/pipeline.js');

const DIA_10 = new Date('2026-06-10T15:00:00.000Z');

/** Mês com despesa dividida, receita, reembolso, sem categoria, transferências, USD e fora. */
function mesCompleto(db) {
  F.lancar(db, 'pai', -15000, { isParent: 1, category: null });
  F.lancar(db, 'filho-1', -10000, { isChild: 1, parent_id: 'pai' });
  F.lancar(db, 'filho-2', -5000, { isChild: 1, parent_id: 'pai', category: 'lazer' });
  F.lancar(db, 'salario', 500000, { category: 'salario' });
  F.lancar(db, 'reembolso', 2000);
  F.lancar(db, 'sem-categoria', -700, { category: null });
  F.lancar(db, 'transf-a', -90000, { category: null, transferred_id: 'transf-b' });
  F.lancar(db, 'transf-b', 90000, { acct: 'poupanca', category: null, transferred_id: 'transf-a' });
  F.lancar(db, 'grupo-interno', -333, { category: 'interno' });
  F.lancar(db, 'em-dolar', -444, { acct: 'dolar' });
  F.lancar(db, 'fora', -555, { acct: 'fora' });
  F.lancar(db, 'junho', -999, { date: 20260601 });
}

const capturar = (orcamento, store, extra = {}) => capturarFechamento({ agora: DIA_10,
  orcamento: F.ORCAMENTO, store, ler: mes => lerFotografia(orcamento, mes), ...extra });

test('dia 9 não captura, dia 10 é regular, dia 11 é tardia, no fuso do app', () => {
  assert.equal(planejarCaptura(new Date('2026-06-09T12:00:00.000Z')), null);
  // 01:00 UTC do dia 10 ainda é dia 9 em Brasília.
  assert.equal(planejarCaptura(new Date('2026-06-10T01:00:00.000Z')), null);
  assert.deepEqual(planejarCaptura(DIA_10), { mes: '2026-05', origem: 'regular' });
  assert.deepEqual(planejarCaptura(new Date('2026-06-11T12:00:00.000Z')),
    { mes: '2026-05', origem: 'tardia' });
});

test('virada de ano fotografa dezembro', () => {
  assert.deepEqual(planejarCaptura(new Date('2027-01-10T12:00:00.000Z')),
    { mes: '2026-12', origem: 'regular' });
});

test('grava cabeçalho e linhas sem favorecido, nota nem descrição', () => {
  const orcamento = F.orcamento();
  const { db, store } = F.bancoActualPlus();
  mesCompleto(orcamento);
  assert.deepEqual(capturar(orcamento, store), { status: 'recorded', mes: '2026-05' });
  const { cabecalho, linhas } = store.consultar(F.ORCAMENTO, '2026-05');
  assert.equal(cabecalho.origem, 'regular');
  assert.equal(cabecalho.capturadoEm, DIA_10.toISOString());
  assert.equal(cabecalho.dataCorte, '2026-05-31');
  const { configuracao } = store.consultar(F.ORCAMENTO, '2026-05');
  assert.equal(cabecalho.versaoFormato, 2);
  assert.equal(cabecalho.impressao, impressaoDigital(linhas, configuracao));
  assert.deepEqual(linhas.map(linha => linha.id).sort(),
    ['filho-1', 'filho-2', 'reembolso', 'salario', 'sem-categoria']);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM fechamentos_mes_linhas').all()),
    /sigilos/);
});

test('a configuração das categorias entra na fotografia só com ids e indicadores', () => {
  const orcamento = F.orcamento();
  const { store } = F.bancoActualPlus();
  orcamento.prepare('INSERT INTO category_mapping VALUES (?, ?)').run('antiga', 'lazer');
  capturar(orcamento, store);
  const config = (id, categoriaId, grupoId, receita = 0, transferencia = 0) =>
    ({ id, categoriaId, grupoId, receita, transferencia });
  assert.deepEqual(store.consultar(F.ORCAMENTO, '2026-05').configuracao, [
    config('antiga', 'lazer', 'gastos'), config('interno', 'interno', 'xfers', 0, 1),
    config('lazer', 'lazer', 'gastos'), config('mercado', 'mercado', 'gastos'),
    config('salario', 'salario', 'receitas', 1),
  ]);
});

test('totais da fotografia iguais aos de resumo_mes para o mesmo mês', async () => {
  const orcamento = F.orcamento();
  const { store } = F.bancoActualPlus();
  mesCompleto(orcamento);
  capturar(orcamento, store);
  const sources = { ...fakeSources(), today: () => '2026-05-31',
    budgetMonth: async () => ({ budgetMode: 'tracking', categoryGroups: [], totalSpent: 0,
      totalIncome: 0, totalBudgeted: 0, totalBalance: 0 }),
    monthActivity: async mes => fetchMonthActivity(mes, new Date(2026, 4, 31), orcamento) };
  const resumo = await runTool(sources, 'resumo_mes', { mes: '2026-05' });
  const { cabecalho } = store.consultar(F.ORCAMENTO, '2026-05');
  assert.equal(cabecalho.receita / 100, resumo.totals.income);
  assert.equal(cabecalho.despesa / 100, -resumo.totals.spent);
  assert.equal(cabecalho.despesa, 13700);
});

test('repetição não regrava nem relê o razão', () => {
  const orcamento = F.orcamento();
  const { store } = F.bancoActualPlus();
  F.lancar(orcamento, 'a', -10000);
  capturar(orcamento, store);
  F.editar(orcamento, 'a', { amount: -12000 });
  const outra = capturarFechamento({ agora: new Date('2026-06-20T12:00:00.000Z'),
    orcamento: F.ORCAMENTO, store, ler: () => assert.fail('mês gravado não relê o razão') });
  assert.deepEqual(outra, { status: 'kept', mes: '2026-05' });
  assert.equal(store.consultar(F.ORCAMENTO, '2026-05').cabecalho.despesa, 10000);
});

test('leitura que falha não grava nada e o ciclo seguinte tenta de novo', () => {
  const orcamento = F.orcamento();
  const { store } = F.bancoActualPlus();
  const falha = capturar(orcamento, store, { ler: () => { throw new Error('banco ocupado'); } });
  assert.deepEqual(falha, { status: 'failed', mes: '2026-05', motivo: 'banco ocupado' });
  assert.equal(store.consultar(F.ORCAMENTO, '2026-05'), null);
  assert.equal(capturar(orcamento, store).status, 'recorded');
});

test('mês sem lançamentos é fotografia válida', () => {
  const orcamento = F.orcamento();
  const { store } = F.bancoActualPlus();
  assert.equal(capturar(orcamento, store).status, 'recorded');
  const { cabecalho, linhas } = store.consultar(F.ORCAMENTO, '2026-05');
  assert.deepEqual([cabecalho.receita, cabecalho.despesa, linhas.length], [0, 0, 0]);
});

test('falha no meio não deixa fotografia parcial', () => {
  const orcamento = F.orcamento();
  const { db, store } = F.bancoActualPlus();
  F.lancar(orcamento, 'a', -10000);
  const { linhas, configuracao } = lerFotografia(orcamento, '2026-05');
  const repetida = { linhas, configuracao: [...configuracao, ...configuracao] };
  assert.throws(() => capturar(orcamento, store, { ler: () => repetida }));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fechamentos_mes').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fechamentos_mes_linhas').get().n, 0);
});

test('dois orçamentos não se misturam', () => {
  const orcamento = F.orcamento();
  const { store } = F.bancoActualPlus();
  F.lancar(orcamento, 'a', -10000);
  capturar(orcamento, store);
  assert.equal(store.consultar('outro-orcamento', '2026-05'), null);
  F.editar(orcamento, 'a', { amount: -500 });
  capturar(orcamento, store, { orcamento: 'outro-orcamento' });
  assert.equal(store.consultar(F.ORCAMENTO, '2026-05').linhas[0].valor, -10000);
  assert.equal(store.consultar('outro-orcamento', '2026-05').linhas[0].valor, -500);
});

test('impressão digital independe da ordem e muda com a configuração', () => {
  const orcamento = F.orcamento();
  mesCompleto(orcamento);
  const { linhas, configuracao } = lerFotografia(orcamento, '2026-05');
  const impressao = impressaoDigital(linhas, configuracao);
  assert.equal(impressaoDigital([...linhas].reverse(), [...configuracao].reverse()), impressao);
  assert.notEqual(impressaoDigital(linhas, configuracao.slice(1)), impressao);
});

test('expurgo fiscal remove cabeçalho e linhas juntos, só depois do prazo', () => {
  const orcamento = F.orcamento();
  const { dir, db, store } = F.bancoActualPlus();
  F.lancar(orcamento, 'a', -10000);
  capturar(orcamento, store);
  const expurgar = dia => {
    const pasta = path.join(dir, 'backups', dia);
    fs.mkdirSync(pasta, { recursive: true });
    fs.writeFileSync(path.join(pasta, 'actualplus.sqlite'), 'snapshot sintético');
    return expurgarAuditoria({ db, cacheDir: dir, dia, agora: new Date(`${dia}T12:00:00Z`) });
  };
  const contar = tabela => db.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get().n;
  assert.equal(expurgar('2032-12-31').expurgados.fechamentos, 0);
  assert.equal(contar('fechamentos_mes_linhas'), 1);
  assert.equal(contar('fechamentos_mes_categorias'), 4);
  assert.equal(expurgar('2033-01-01').expurgados.fechamentos, 1);
  assert.deepEqual(['fechamentos_mes', 'fechamentos_mes_linhas', 'fechamentos_mes_categorias']
    .map(contar), [0, 0, 0]);
});

test('a fase roda depois da coleta, fora do tick leve', () => {
  const nomes = pipeline.PHASES.map(phase => phase.name);
  assert.ok(nomes.indexOf('fechamentoMes') > nomes.indexOf('bankSync'));
  assert.deepEqual(pipeline.PHASES.find(phase => phase.name === 'fechamentoMes').requires,
    ['bankSync']);
  assert.ok(!pipeline.LIGHT_PHASES.some(phase => phase.name === 'fechamentoMes'));
});

/** Roda a fase com a captura observada, sem tocar em orçamento real. */
async function rodarFase(t, ctx, flags = {}) {
  const fechamento = require('../actual/fechamento-mes.js');
  const chamadas = t.mock.method(fechamento, 'capturarFechamentoDoApp', () => (
    { status: 'kept', mes: '2026-05' }));
  pipeline.setFlags({ DRY_RUN: false, ...flags });
  await pipeline.PHASES.find(phase => phase.name === 'fechamentoMes').fn(
    { warnings: [], ...ctx });
  pipeline.setFlags({ DRY_RUN: false });
  return chamadas.mock.callCount();
}

test('a fase só captura com a coleta concluída e fora do DRY_RUN', async t => {
  const concluida = { bankSync: { importCompleted: true } };
  assert.equal(await rodarFase(t, concluida), 1);
  t.mock.restoreAll();
  assert.equal(await rodarFase(t, concluida, { DRY_RUN: true }), 0);
  t.mock.restoreAll();
  assert.equal(await rodarFase(t, { bankSync: { importCompleted: false } }), 0);
  t.mock.restoreAll();
  assert.equal(await rodarFase(t, { bankSync: {} }), 0);
});
