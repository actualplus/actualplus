'use strict';
// `analise_desvios_orcamentarios` com `incluirHistorico`: as mudanças observadas do orçamento, lidas
// pela fonte real sobre o banco do app e um orçamento sintético. Captura em centavos, saída em reais.
const { baseParameters, writeParameters } = require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desvios-historico-'));
process.env.AB_DATA_DIR = dataDir;

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fontesExtras } = require('../daemon/ferramentas/fontes.js');
const { capturarHistorico } = require('../actual/orcamento-historico.js');
const { getDb, closeDb, closeReadOnlyDb } = require('../lib/db.js');
const { fakeSources } = require('./_mcp-fixture.js');

const FERRAMENTA = 'analise_desvios_orcamentarios';
const MES = '2026-06';

/** @param {string} folder @param {string} budgetName @param {string} groupId */
function budgetFolder(folder, budgetName, groupId) {
  const dir = path.join(dataDir, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ budgetName, groupId }));
  return dir;
}

const orcamento = new Database(path.join(budgetFolder('casa', 'Casa', 'grupo-casa'), 'db.sqlite'));
orcamento.exec(`CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE reflect_budgets (id TEXT PRIMARY KEY, month INTEGER, category TEXT, amount INTEGER);
  CREATE TABLE zero_budgets (id TEXT PRIMARY KEY, month INTEGER, category TEXT, amount INTEGER);
  CREATE TABLE categories (id TEXT PRIMARY KEY, is_income INTEGER, hidden INTEGER, tombstone INTEGER)`);
const categoria = orcamento.prepare('INSERT INTO categories VALUES (?, ?, 0, ?)');
for (const [id, receita, apagada] of [['c1', 0, 0], ['c2', 0, 0], ['apagada', 0, 1], ['oculta', 0, 0],
  ['salario', 1, 0]]) categoria.run(id, receita, apagada);
after(() => { orcamento.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const configurar = actual => writeParameters({ actual: { ...baseParameters().actual, ...actual } });
const porId = () => configurar({ budgetId: 'grupo-casa', budgetName: '' });
const porNome = (budgetName = 'Casa') => configurar({ budgetId: '', budgetName });

beforeEach(() => {
  porId();
  getDb().exec('DELETE FROM orcamento_revisoes; DELETE FROM orcamento_revisoes_series');
  orcamento.exec(`DELETE FROM reflect_budgets; DELETE FROM zero_budgets; DELETE FROM preferences;
    INSERT INTO preferences VALUES ('budgetType', 'tracking')`);
});

/** @param {Record<string, number|null>} valores @param {string} [tabela] */
function orcar(valores, tabela = 'reflect_budgets') {
  const grava = orcamento.prepare(`INSERT OR REPLACE INTO ${tabela} VALUES (?, 202606, ?, ?)`);
  for (const [id, valor] of Object.entries(valores)) grava.run(`202606-${id}`, id, valor);
}

/** Uma observação do orçamento, como a do ciclo do app. @param {string} quando */
function capturar(quando = '2026-06-01T12:00:00.000Z', chave = 'grupo-casa') {
  const result = capturarHistorico({ agora: new Date(quando), orcamento: chave, db: orcamento });
  assert.equal(result.status, 'recorded');
}

const cat = (id, budgeted, realized = 1000) => ({ id, name: id,
  ...(budgeted === null ? {} : { budgeted }), spent: realized, realized });
const plano = (categories, mode = 'tracking') => ({ regime: 'current', expenses: { total: 1 },
  budgetSemantics: { mode }, other: { budgeted: 0, spent: 0,
    groups: [{ id: 'g1', group: 'Grupo', categories }] } });

const fontes = (data, extra = {}) => ({ ...fakeSources(), plano: async () => data,
  historicoDoOrcamento: fontesExtras().historicoDoOrcamento, ...extra });
const rodar = (categories = [cat('c1', 5000)], args = {}, mode) => runTool(
  fontes(plano(categories, mode)), FERRAMENTA, { mes: MES, incluirHistorico: true, ...args });
const historico = (result, id = 'c1') => result.rows.find(row => row.chave === id).historicoOrcamento;

test('configurado só por budgetId: primeiro, último e revisões em reais', async () => {
  orcar({ c1: 100010 });
  capturar('2026-06-01T12:00:00.000Z');
  orcar({ c1: 120030 });
  capturar('2026-06-05T09:30:00.000Z');
  const result = await rodar([cat('c1', 120030)]);
  assert.deepEqual(historico(result), {
    primeiroValor: 1000.1, valorRegistrado: 1200.3, orcadoAtual: 1200.3, mudancas: 1,
    revisoes: [{ observadoEm: '2026-06-05T09:30:00.000Z', valorAnterior: 1000.1,
      valorNovo: 1200.3, diferenca: 200.2, motivoDiferenca: null }],
    revisoesOmitidas: 0, motivo: null, motivoDivergencia: null });
  const bloco = result.historicoOrcamento;
  assert.deepEqual([bloco.disponivel, bloco.motivo, bloco.inicioCaptura, bloco.modo],
    [true, null, '2026-06-01T12:00:00.000Z', 'tracking']);
  assert.deepEqual([bloco.contagens.comMudanca, bloco.contagens.comparaveis], [1, 1]);
  assert.equal(bloco.somaDasDiferencas, 200.2);
  assert.deepEqual(bloco.cobertura, { parcial: false, motivo: null, motivos: [] });
});

test('configurado só por nome: a série é a do grupo resolvido', async () => {
  porNome();
  orcar({ c1: 5000 });
  capturar();
  assert.equal(historico(await rodar()).valorRegistrado, 50);
});

/** @type {[string, () => (string|void), string][]} */
const INDISPONIVEIS = [
  ['nome ambíguo', () => { porNome(); return budgetFolder('zz', 'Casa', 'grupo-outro'); },
    'orcamento_ambiguo'],
  ['grupo não resolvido', () => { porNome('Sem cópia local'); }, 'orcamento_nao_resolvido'],
  ['sem captura', () => {}, 'sem_captura'],
];
for (const [caso, preparar, motivo] of INDISPONIVEIS) {
  test(`${caso}: indisponível com motivo próprio e sem zero`, async () => {
    const pasta = preparar();
    try {
      const result = await rodar();
      const bloco = result.historicoOrcamento;
      assert.deepEqual([bloco.disponivel, bloco.motivo, bloco.contagens, bloco.somaDasDiferencas],
        [false, motivo, null, null]);
      assert.deepEqual(historico(result), { primeiroValor: null, valorRegistrado: null,
        orcadoAtual: 50, mudancas: null, revisoes: [], revisoesOmitidas: null, motivo,
        motivoDivergencia: null });
    } finally { if (pasta) fs.rmSync(pasta, { recursive: true, force: true }); }
  });
}

test('captura iniciada no meio do mês: cobertura parcial', async () => {
  orcar({ c1: 5000 });
  capturar('2026-06-10T12:00:00.000Z');
  const { cobertura } = (await rodar()).historicoOrcamento;
  assert.deepEqual(cobertura, { parcial: true, motivo: 'captura_apos_inicio_do_mes',
    motivos: ['captura_apos_inicio_do_mes'] });
});

test('o dia da captura é o do fuso do app: 2 de junho em UTC ainda é dia 1', async () => {
  orcar({ c1: 5000 });
  capturar('2026-06-02T01:00:00.000Z');
  assert.equal((await rodar()).historicoOrcamento.cobertura.parcial, false);
});

test('valor alterado e desfeito: duas mudanças e diferença líquida zero', async () => {
  for (const [i, valor] of [5000, 9000, 5000].entries()) {
    const dia = `0${i + 1}`;
    orcar({ c1: valor });
    capturar(`2026-06-${dia}T12:00:00.000Z`);
  }
  const result = await rodar();
  assert.equal(historico(result).mudancas, 2);
  assert.deepEqual(historico(result).revisoes.map(r => r.diferenca), [40, -40]);
  assert.equal(result.historicoOrcamento.somaDasDiferencas, 0);
});

test('null é ausência e 0 é zero: null → 0 não é mudança; a diferença a partir de null é null', async () => {
  orcar({ c1: null, c2: null });
  capturar('2026-06-01T12:00:00.000Z');
  orcar({ c1: 0, c2: 700 });
  capturar('2026-06-02T12:00:00.000Z');
  const result = await rodar([cat('c1', 0), cat('c2', 700)]);
  const zero = historico(result);
  assert.deepEqual([zero.primeiroValor, zero.valorRegistrado, zero.mudancas, zero.revisoes],
    [null, 0, 0, []]);
  assert.deepEqual(historico(result, 'c2').revisoes, [{ observadoEm: '2026-06-02T12:00:00.000Z',
    valorAnterior: null, valorNovo: 7, diferenca: null, motivoDiferenca: 'valor_ausente' }]);
  assert.equal(result.historicoOrcamento.somaDasDiferencas, null);
  assert.equal(result.historicoOrcamento.contagens.semComparacao, 2);
  assert.equal(result.historicoOrcamento.cobertura.motivo, 'categorias_sem_comparacao');
});

test('mais de 10 revisões: as 10 mais recentes e as omitidas contadas', async () => {
  for (let i = 0; i <= 12; i++) {
    orcar({ c1: 1000 + i * 100 });
    capturar(`2026-06-01T12:${String(i).padStart(2, '0')}:00.000Z`);
  }
  const linha = historico(await rodar([cat('c1', 2200)]));
  assert.deepEqual([linha.mudancas, linha.revisoes.length, linha.revisoesOmitidas], [12, 10, 2]);
  assert.deepEqual([linha.revisoes[0].valorNovo, linha.revisoes[9].valorNovo], [13, 22]);
  assert.equal(linha.primeiroValor, 10);
});

test('registrado diferente do orçado atual: informa os dois e o motivo', async () => {
  orcar({ c1: 5000 });
  capturar();
  const result = await rodar([cat('c1', 8000)]);
  const linha = historico(result);
  assert.deepEqual([linha.valorRegistrado, linha.orcadoAtual, linha.motivoDivergencia],
    [50, 80, 'valor_registrado_difere_do_atual']);
  assert.equal(result.historicoOrcamento.contagens.divergentes, 1);
});

test('categoria excluída, oculta e de receita ficam fora das linhas e das somas', async () => {
  orcar({ c1: 5000, apagada: 100, oculta: 200, salario: 900000 });
  capturar('2026-06-01T12:00:00.000Z');
  orcar({ apagada: 300, oculta: 400, salario: 950000 });
  capturar('2026-06-02T12:00:00.000Z');
  const { contagens, somaDasDiferencas, cobertura } = (await rodar()).historicoOrcamento;
  assert.deepEqual([contagens.categorias, contagens.excluidas, contagens.foraDasLinhas,
    contagens.comMudanca], [1, 1, 1, 0]);
  assert.equal(somaDasDiferencas, 0);
  assert.equal(cobertura.motivo, 'categorias_fora_das_linhas');
});

test('categoria sem registro no mês: desconhecida, não zero mudanças', async () => {
  orcar({ c1: 5000 });
  capturar();
  const result = await rodar([cat('c1', 5000), cat('c2', null)]);
  const linha = historico(result, 'c2');
  assert.deepEqual([linha.mudancas, linha.motivo], [null, 'sem_registro_da_categoria']);
  assert.equal(result.historicoOrcamento.contagens.semRegistro, 1);
});

test('mês sem registro na série: motivo próprio', async () => {
  orcar({ c1: 5000 });
  capturar();
  const result = await runTool(fontes(plano([cat('c1', 5000)])), FERRAMENTA,
    { mes: '2026-05', incluirHistorico: true });
  assert.equal(result.historicoOrcamento.motivo, 'mes_sem_registro');
});

test('troca de modo: a série do outro modo não é misturada', async () => {
  orcar({ c1: 5000 });
  capturar();
  const result = await rodar([cat('c1', 5000)], {}, 'envelope');
  assert.equal(result.historicoOrcamento.motivo, 'sem_captura');
  assert.equal(historico(result).valorRegistrado, null);
});

test('paginação com a opção: resumo do universo e cursor do próprio escopo', async () => {
  orcar({ c1: 5000, c2: 7000 });
  capturar();
  const linhas = [cat('c1', 5000, 9000), cat('c2', 7000, 100)];
  const primeira = await rodar(linhas, { limit: 1 });
  const segunda = await rodar(linhas, { limit: 1, cursor: primeira.nextCursor });
  assert.deepEqual([...primeira.rows, ...segunda.rows].map(row => row.chave), ['c1', 'c2']);
  assert.equal(segunda.historicoOrcamento.contagens.categorias, 2);
  await assert.rejects(runTool(fontes(plano(linhas)), FERRAMENTA,
    { mes: MES, limit: 1, cursor: primeira.nextCursor }), /invalid_cursor/);
  orcar({ c2: 7100 });
  capturar('2026-06-03T12:00:00.000Z');
  const depois = await rodar(linhas, { limit: 1, cursor: primeira.nextCursor });
  assert.equal(depois.aviso.code, 'dados_alterados');
});

test('sem a opção a resposta é a de antes e a fonte nem é lida', async () => {
  let leituras = 0;
  const sources = fontes(plano([cat('c1', 5000)]),
    { historicoDoOrcamento: () => { leituras++; throw new Error('x'); } });
  const sem = await runTool(sources, FERRAMENTA, { mes: MES });
  const falso = await runTool(sources, FERRAMENTA, { mes: MES, incluirHistorico: false });
  const grupo = await runTool(sources, FERRAMENTA,
    { mes: MES, agrupar: 'grupo', incluirHistorico: true });
  assert.deepEqual(falso, sem);
  assert.equal('historicoOrcamento' in grupo, false);
  assert.equal(leituras, 0);
  const com = await runTool(sources, FERRAMENTA, { mes: MES, incluirHistorico: true });
  assert.equal(com.historicoOrcamento.motivo, 'fonte_indisponivel');
  const { historicoOrcamento: _bloco, rows, ...resto } = com;
  const { rows: originais, ...original } = sem;
  assert.deepEqual(resto, original);
  assert.deepEqual(rows.map(({ historicoOrcamento: _linha, ...row }) => row), originais);
});

test('categoria que surge depois do início da captura começa ausente', async () => {
  orcar({ c1: 5000 });
  capturar('2026-06-01T12:00:00.000Z');
  orcar({ c2: 700 });
  capturar('2026-06-04T12:00:00.000Z');
  const linha = historico(await rodar([cat('c1', 5000), cat('c2', 700)]), 'c2');
  assert.deepEqual([linha.primeiroValor, linha.valorRegistrado, linha.mudancas], [null, 7, 1]);
  assert.equal(linha.revisoes[0].valorAnterior, null);
});

test('sem o banco do app a consulta declara o motivo e não o cria', async () => {
  const banco = path.join(process.env.ACTUALPLUS_CACHE_DIR, 'actualplus.sqlite');
  closeDb();
  closeReadOnlyDb();
  fs.renameSync(banco, `${banco}.fora`);
  try {
    assert.equal((await rodar()).historicoOrcamento.motivo, 'banco_indisponivel');
    assert.equal(fs.existsSync(banco), false);
  } finally { fs.renameSync(`${banco}.fora`, banco); }
});

test('a consulta não captura nem grava; banco sem a tabela vira motivo', async () => {
  orcar({ c1: 5000 });
  const contar = () => getDb().prepare('SELECT COUNT(*) AS n FROM orcamento_revisoes').get().n;
  await rodar();
  assert.equal(contar(), 0);
  getDb().exec('DROP TABLE orcamento_revisoes; DROP TABLE orcamento_revisoes_series');
  assert.equal((await rodar()).historicoOrcamento.motivo, 'historico_sem_tabela');
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'orcamento_revisoes%'")
    .get().n, 0);
});
