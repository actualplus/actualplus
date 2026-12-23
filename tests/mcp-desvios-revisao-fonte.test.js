'use strict';
// Fonte de produção do primeiro registro do mês, sobre um banco de orçamento real: lê só o orçamento
// da sessão e não grava nada. Configurado por nome, o registro antigo sem id só vale comprovado.
const { baseParameters, writeParameters } = require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desvios-revisao-fonte-'));
process.env.AB_DATA_DIR = dataDir;

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { fontesExtras } = require('../daemon/ferramentas/fontes.js');
const { compararComRegistro, revisarOrcamento } = require('../daemon/mcp-desvios-revisao.js');
const { emittedForecastStore } = require('../actual/projecao-emitida-store.js');
const { recordEmittedForecast } = require('../actual/projecao-emitida.js');
const { getDb, runReadOnlyDomain } = require('../lib/db.js');

/** @param {string} folder @param {string} budgetName @param {string} groupId */
function budgetFolder(folder, budgetName, groupId) {
  const dir = path.join(dataDir, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ budgetName, groupId }));
  return dir;
}

/** O banco inicial do pacote do Actual, de onde todo orçamento novo nasce. */
const bancoInicial = new Database(
  path.join(path.dirname(require.resolve('@actual-app/api')), 'default-db.sqlite'), { readonly: true });
const PADRAO = bancoInicial.prepare('SELECT id FROM categories ORDER BY id').all().map(row => row.id);
bancoInicial.close();

const bancoCasa = path.join(budgetFolder('casa', 'Casa', 'grupo-casa'), 'db.sqlite');
const db = new Database(bancoCasa);
db.exec('CREATE TABLE categories (id TEXT PRIMARY KEY, tombstone INTEGER)');
const insert = db.prepare('INSERT INTO categories VALUES (?, ?)');
for (const [id, tombstone] of [['c1', 0], ['apagada', 1], ...PADRAO.map(id => [id, 0])]) {
  insert.run(id, tombstone);
}
db.close();
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const configurar = actual => writeParameters({ actual: { ...baseParameters().actual, ...actual } });
const porNome = (budgetName = 'Casa') => configurar({ budgetId: '', budgetName });
const limpar = () => getDb().prepare('DELETE FROM documentos WHERE nome = ?').run('projecoes-emitidas');
beforeEach(() => {
  porNome();
  limpar();
});

const category = id => ({ id, kind: /** @type {const} */ ('expense'), values: [100], budget: [5000], source: [''] });
const record = (budgetId, ids = ['c1', '__forecast_unallocated__'], emittedAt = '2026-06-01T12:00:00.000Z') => ({
  budgetId, month: '2026-06', emittedAt, asOf: emittedAt.slice(0, 10), origin: /** @type {const} */ ('opening'),
  appVersion: '1.0.0', formatVersion: 1, budgetMode: 'tracking', months: [202606],
  categories: ids.map(category), events: [] });
const absent = budgetId => ({ budgetId, month: '2026-06', emittedAt: '2026-06-01T08:00:00.000Z', asOf: '2026-06-01',
  origin: /** @type {const} */ ('opening'), appVersion: '1.0.0', formatVersion: 1, absent: 'leitura falhou' });
const marca = () => getDb().prepare('SELECT atualizado_em, conteudo FROM documentos WHERE nome = ?')
  .get('projecoes-emitidas');
const ler = () => runReadOnlyDomain(async () => fontesExtras().primeiroRegistroDoMes('2026-06'));
const semProva = { estado: 'unavailable', motivo: 'registro_sem_prova' };
const lido = registro => ({ estado: 'ok', registro });

test('com budgetId, só a chave dele vale: outro orçamento e registro sem id ficam de fora', async () => {
  writeParameters();
  emittedForecastStore.record(record('outro-orcamento'));
  emittedForecastStore.record(record(''));
  assert.deepEqual(await ler(), lido(null));
  emittedForecastStore.record(record('test-budget-id'));
  const antes = marca();
  assert.deepEqual(await ler(), lido(record('test-budget-id')));
  assert.deepEqual(marca(), antes);
});

test('por nome, o registro sem id comprovado é comparável e a leitura não grava', async () => {
  emittedForecastStore.record(record(''));
  const antes = marca();
  const { estado, registro } = await ler();
  assert.equal(estado, 'ok');
  const rows = [{ chave: 'c1', id: 'c1', orcado: 7000, realizado: 6000, desvio: -1000, estado: 'ok' }];
  const comparacao = compararComRegistro({ registro, mes: '2026-06', modo: 'tracking', rows });
  assert.equal(comparacao.disponivel, true);
  assert.equal(comparacao.linhas.get('c1').revisao, 2000);
  assert.deepEqual(marca(), antes);
});

test('categoria excluída depois do registro ainda prova o orçamento', async () => {
  emittedForecastStore.record(record('', ['c1', 'apagada']));
  assert.deepEqual(await ler(), lido(record('', ['c1', 'apagada'])));
});

test('registro sem id de outro orçamento, ou sem categoria própria, não é comparado', async () => {
  for (const ids of [['c1', 'de-outro'], ['__forecast_unallocated__'], []]) {
    limpar();
    emittedForecastStore.record(record('', ids));
    assert.deepEqual(await ler(), semProva, ids.join());
  }
});

test('por nome, o registro gravado com o nome não é lido', async () => {
  emittedForecastStore.record(record('Casa'));
  assert.deepEqual(await ler(), lido(null));
  emittedForecastStore.record(record(''));
  assert.deepEqual(await ler(), lido(record('')));
});

test('grupo e sem id comprovado: vale o de emissão mais antiga', async () => {
  const antigo = record('', ['c1'], '2026-06-01T12:00:00.000Z');
  const peloGrupo = record('grupo-casa', ['c1'], '2026-06-15T12:00:00.000Z');
  emittedForecastStore.record(peloGrupo);
  emittedForecastStore.record(antigo);
  assert.deepEqual(await ler(), lido(antigo));
  limpar();
  const depois = record('', ['c1'], '2026-06-20T12:00:00.000Z');
  emittedForecastStore.record(depois);
  emittedForecastStore.record(peloGrupo);
  assert.deepEqual(await ler(), lido(peloGrupo));
});

test('só categorias padrão não provam o orçamento; com uma própria, provam', async () => {
  emittedForecastStore.record(record('', PADRAO));
  assert.deepEqual(await ler(), semProva);
  assert.equal((await capturar()).status, 'recorded');
  assert.equal((await ler()).registro.budgetId, 'grupo-casa');
  limpar();
  emittedForecastStore.record(record('', [...PADRAO, 'c1']));
  assert.deepEqual(await ler(), lido(record('', [...PADRAO, 'c1'])));
});

test('a lista de categorias padrão é a do banco inicial do pacote instalado', () => {
  const { CATEGORIAS_PADRAO } = require('../actual/projecao-emitida-orcamento.js');
  assert.deepEqual([...CATEGORIAS_PADRAO].sort(), PADRAO);
});

test('ausência gravada sem id cede lugar à projeção válida e, sozinha, não tem prova', async () => {
  emittedForecastStore.record(absent(''));
  assert.deepEqual(await ler(), semProva);
  emittedForecastStore.record(absent('grupo-casa'));
  assert.deepEqual(await ler(), lido(absent('grupo-casa')));
  emittedForecastStore.record(record('grupo-casa'));
  assert.deepEqual(await ler(), lido(record('grupo-casa')));
});

test('mesmo nome em dois grupos: indisponível por ambiguidade', async () => {
  const outra = budgetFolder('zz-casa', 'Casa', 'grupo-outro');
  try {
    emittedForecastStore.record(record(''));
    assert.deepEqual(await ler(), { estado: 'unavailable', motivo: 'orcamento_ambiguo' });
  } finally { fs.rmSync(outra, { recursive: true, force: true }); }
});

/** Captura do mês com a projeção substituída na fachada; o resto é a fonte real.
 * @param {string} [day] */
async function capturar(day = '2026-06-10') {
  const actualPath = require.resolve('../actual');
  const previous = require.cache[actualPath];
  const exports = { fetchKnownCashEvents: () => [], fetchBudgetForecastData: () => ({
    fcMonths: [202606], budgetMode: 'tracking', budgetedMoSet: new Set([202606]),
    budgeted: { c1: { 202606: 9000 } }, expCats: [{ id: 'c1' }], catData: { c1: { fc: { 202606: 1 } } } }) };
  require.cache[actualPath] = /** @type {any} */ ({ id: actualPath, filename: actualPath, loaded: true, exports });
  try {
    return await recordEmittedForecast({ now: new Date(`${day}T12:00:00.000Z`), appVersion: '1.0.0',
      actualBudget: require('../config/config.js').actualBudget });
  } finally {
    if (previous) require.cache[actualPath] = previous;
    else delete require.cache[actualPath];
  }
}
const chaves = () => Object.keys(emittedForecastStore.read().forecasts).sort();

test('gravação nova por nome usa o grupo e o budgetId do mesmo orçamento acha o registro', async () => {
  assert.equal((await capturar()).status, 'recorded');
  assert.deepEqual(chaves(), ['grupo-casa:2026-06']);
  const porNomeLido = await ler();
  assert.equal(porNomeLido.registro.budgetId, 'grupo-casa');
  configurar({ budgetId: 'grupo-casa', budgetName: 'Casa' });
  assert.deepEqual(await ler(), porNomeLido);
  assert.equal((await capturar()).status, 'kept');
});

test('orçamento recriado com o mesmo nome não herda o registro e ganha o próprio', async () => {
  await capturar();
  budgetFolder('casa', 'Casa', 'grupo-novo');
  try {
    assert.deepEqual(await ler(), lido(null));
    assert.equal((await capturar()).status, 'recorded');
    assert.deepEqual(chaves(), ['grupo-casa:2026-06', 'grupo-novo:2026-06']);
    assert.equal((await ler()).registro.budgetId, 'grupo-novo');
  } finally { budgetFolder('casa', 'Casa', 'grupo-casa'); }
});

test('grupo não resolvido: a captura não grava e avisa com o motivo', async () => {
  porNome('Sem cópia local');
  const result = await capturar();
  assert.equal(result.status, 'unresolved');
  assert.match(result.reason, /grupo/);
  assert.deepEqual(chaves(), []);
  assert.deepEqual(await ler(), lido(null));
  assert.match(await avisosDaFase(), /não registrada: .*grupo/);
});

/** Roda com o banco do orçamento ilegível. @param {() => Promise<void>} run */
async function comBancoIlegivel(run) {
  const original = fs.readFileSync(bancoCasa);
  fs.writeFileSync(bancoCasa, 'isto não é um banco');
  try { await run(); } finally { fs.writeFileSync(bancoCasa, original); }
}

test('banco ilegível: a captura registra a ausência e a consulta fica sem a fonte', async () => {
  emittedForecastStore.record(record(''));
  await comBancoIlegivel(async () => {
    const result = await capturar();
    assert.equal(result.status, 'absent');
    assert.match(result.reason, /database/);
    assert.deepEqual(chaves(), [':2026-06', 'grupo-casa:2026-06']);
    const consulta = await runReadOnlyDomain(async () => revisarOrcamento(
      fontesExtras(), { mes: '2026-06', modo: 'tracking' }, []));
    assert.equal(consulta.resumo.motivo, 'fonte_indisponivel');
  });
  assert.equal((await ler()).registro.budgetId, '');
});

test('banco ilegível sem grupo resolvido: avisa sem gravar nem lançar', async () => {
  porNome('Sem cópia local');
  emittedForecastStore.record(record(''));
  await comBancoIlegivel(async () => {
    const result = await capturar();
    assert.equal(result.status, 'unresolved');
    assert.deepEqual(chaves(), [':2026-06']);
  });
});

test('budgetId com espaços nas pontas acha o registro gravado com o texto cru', async () => {
  configurar({ budgetId: ' grupo-casa ' });
  emittedForecastStore.record(record(' grupo-casa '));
  assert.deepEqual(await ler(), lido(record(' grupo-casa ')));
  assert.equal((await capturar()).status, 'kept');
  limpar();
  assert.equal((await capturar()).status, 'recorded');
  assert.deepEqual(chaves(), ['grupo-casa:2026-06']);
  assert.equal((await ler()).registro.budgetId, 'grupo-casa');
});

test('mês com registro sem id comprovado não é regravado nem duplicado', async () => {
  emittedForecastStore.record(record(''));
  const antes = marca();
  assert.equal((await capturar()).status, 'kept');
  assert.deepEqual(marca(), antes);
});

test('registro sem id não comprovado ou ausência não seguram a captura do mês', async () => {
  for (const anterior of [record('', ['de-outro']), absent('')]) {
    limpar();
    emittedForecastStore.record(anterior);
    assert.equal((await capturar()).status, 'recorded');
    assert.deepEqual(chaves(), [':2026-06', 'grupo-casa:2026-06']);
    assert.equal((await ler()).registro.budgetId, 'grupo-casa');
  }
});

test('com budgetId, a captura grava na chave dele mesmo havendo registro sem id', async () => {
  writeParameters();
  emittedForecastStore.record(record(''));
  assert.equal((await capturar()).status, 'recorded');
  assert.deepEqual(chaves(), [':2026-06', 'test-budget-id:2026-06']);
});

/** O que a fase da janela escreve em stderr. */
async function avisosDaFase() {
  const pipeline = require('../orchestration/pipeline.js');
  const warned = [];
  const original = process.stderr.write;
  process.stderr.write = /** @type {any} */ (chunk => { warned.push(String(chunk)); return true; });
  try {
    pipeline.setFlags({ DRY_RUN: false });
    await pipeline.PHASES.find(phase => phase.name === 'forecastSnapshot').fn({});
  } finally {
    process.stderr.write = original;
  }
  return warned.join('');
}

test('nome ambíguo: a fase da janela não grava e avisa', async () => {
  const outra = budgetFolder('zz-casa', 'Casa', 'grupo-outro');
  try {
    assert.match(await avisosDaFase(), /não registrada: .*mais de um orçamento/);
  } finally { fs.rmSync(outra, { recursive: true, force: true }); }
  assert.deepEqual(emittedForecastStore.read().forecasts, {});
});
