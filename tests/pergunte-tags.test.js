'use strict';
// Tags nativas do Actual (hashtags nas notas): paridade do parser, catálogo,
// filtros e agrupamento somente leitura nas ferramentas do Pergunte/MCP.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const tags = require('../actual/tags.js');
const { listTransactions, summarizeSpending } = require('../actual/pergunte.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { mock } = require('node:test');

/** Carrega o parser oficial direto do bundle instalado (não há export público). */
function bundleTags() {
  const source = fs.readFileSync(require.resolve('@actual-app/api'), 'utf8');
  const start = source.indexOf('//#region ../loot-core/src/shared/tags.ts');
  const end = source.indexOf('//#endregion', start);
  assert.ok(start >= 0 && end > start, 'parser de tags do bundle não encontrado');
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(`${source.slice(start, end)}\nmodule.exports = { extractTagsFromText };`, sandbox);
  const host = value => Array.from(value);
  return { extractTagsFromText: note => host(sandbox.module.exports.extractTagsFromText(note)) };
}

// Casos copiados da semântica do loot-core `shared/tags.ts` (bundle da API 26.12.0).
const CASES = [
  [null, []],
  [undefined, []],
  ['', []],
  ['sem hashtag', []],
  ['#viagem', ['viagem']],
  ['#viagem #trabalho', ['viagem', 'trabalho']],
  ['#viagem #viagem', ['viagem']],
  ['##escape', []],
  ['##escape #real', ['real']],
  ['#férias-2026', ['férias-2026']],
  ['#com_underscore #com-hifen', ['com_underscore', 'com-hifen']],
  ['#tag, #tag.', ['tag,', 'tag.']],
  ['primeira linha\n#segunda', ['segunda']],
  ['#Tag #tag', ['Tag', 'tag']],
  ['#noronha-2026 #noronha-2026-extra', ['noronha-2026', 'noronha-2026-extra']],
  ['texto#nao-tag', ['nao-tag']],
];

test('parser de tags tem paridade com o bundle instalado do @actual-app/api 26.12.0', () => {
  const oficial = bundleTags();
  for (const [note, expected] of CASES) {
    assert.deepEqual(oficial.extractTagsFromText(note), expected, `bundle: ${String(note)}`);
    assert.deepEqual(tags.extractTagsFromText(note), expected, `porta: ${String(note)}`);
    assert.deepEqual(tags.extractTagsFromText(note), oficial.extractTagsFromText(note), `paridade: ${String(note)}`);
  }
});

test('parser não altera o texto e a chave de comparação ignora só o # e a caixa', () => {
  const note = 'Compra #Viagem e #férias-2026';
  const before = note;
  assert.deepEqual(tags.extractTagsFromText(note), ['Viagem', 'férias-2026']);
  assert.equal(note, before);
  assert.equal(tags.tagKey('#Viagem'), 'viagem');
  assert.equal(tags.tagKey('FÉRIAS-2026'), 'férias-2026');
  assert.equal(tags.tagKey('viagem'), 'viagem');
});

const REGISTERED = [
  { id: 'tag-viagem', tag: 'Viagem', color: '#f00', description: 'Férias', hidden: false },
  { id: 'tag-trabalho', tag: 'trabalho', color: null, description: null, hidden: false },
  { id: 'tag-oculta', tag: 'oculta', color: '#000', description: null, hidden: true },
];

test('catálogo une as tags cadastradas às observadas, sem duplicar por caixa', () => {
  const rows = [
    { notes: '#Viagem #trabalho', date: '2026-06-02' },
    { notes: '#viagem', date: '2026-06-10' },
    { notes: '#trabalho #trabalho', date: '2026-06-04' },
    { notes: 'sem tag', date: '2026-06-05' },
    { notes: '#férias-2026', date: '2026-06-06' },
  ];
  const observed = tags.observedTags(rows);
  assert.deepEqual(observed.get('viagem'), { tag: 'Viagem', transactionCount: 2, firstTransactionDate: '2026-06-02', lastTransactionDate: '2026-06-10' });
  assert.equal(observed.has(''), false, 'linha sem tag não vira tag vazia');

  const catalog = tags.tagCatalog(REGISTERED, observed);
  assert.deepEqual(catalog.map(row => [row.tag, row.id, row.registered, row.transactionCount]), [
    ['férias-2026', null, false, 1],
    ['trabalho', 'tag-trabalho', true, 2],
    ['Viagem', 'tag-viagem', true, 2],
  ]);
  const viagem = catalog.find(row => row.tag === 'Viagem');
  assert.deepEqual([viagem.color, viagem.description, viagem.hidden], ['#f00', 'Férias', false]);
});

test('catálogo respeita não cadastradas, ocultas e busca sem acento', () => {
  const observed = tags.observedTags([{ notes: '#viagem #férias-2026', date: '2026-06-02' }]);
  assert.equal(tags.tagCatalog(REGISTERED, observed, { incluirNaoCadastradas: false }).some(row => row.tag === 'férias-2026'), false);
  assert.equal(tags.tagCatalog(REGISTERED, observed).some(row => row.hidden), false);
  assert.equal(tags.tagCatalog(REGISTERED, observed, { incluirOcultas: true }).find(row => row.tag === 'oculta').transactionCount, 0);
  assert.deepEqual(tags.tagCatalog(REGISTERED, observed, { busca: 'FERIAS' }).map(row => row.tag), ['férias-2026']);
});


// ─── Fixture sintética: notas, tags cadastradas, divididas, transferências, moedas ───

const row = (id, date, amount, notes, extra = {}) => ({
  id, date, amount, notes, payeeName: 'Loja', payeeId: 'p1', categoryId: 'c1', categoryName: 'Lazer',
  accountId: 'a1', accountName: 'Conta B', flowKind: amount < 0 ? 'despesa' : 'receita', currency: 'BRL', offBudget: false,
  transferAccount: null, ...extra,
});

const TX = [
  row('t1', '2026-06-02', -20000, '#viagem #trabalho'),
  row('t2', '2026-06-03', -10000, '#viagem'),
  row('t3', '2026-06-04', -5000, 'sem tag'),
  row('t4', '2026-06-05', -3000, '#Viagem'),
  row('t5', '2026-06-06', -4000, '##escape #trabalho'),
  row('t6', '2026-06-07', -1000, '#férias-2026'),
  row('t7', '2026-06-08', -700, '#noronha-2026'),
  row('t8', '2026-06-09', -800, '#noronha-2026-extra'),
  row('t9', '2026-06-10', -900, '#viagem', { flowKind: 'transferencia', transferAccount: 'Poupança' }),
  row('t10', '2026-06-11', -1000, '#viagem', { offBudget: true }),
  row('t11', '2026-06-12', -1100, '#viagem', { currency: 'USD', accountName: 'Conta Global (USD)' }),
  row('t12', '2026-06-12', 50000, '#salario #viagem'),
  row('t13', '2026-06-13', 2000, '#viagem'),
  row('t14', '2026-06-14', -6000, '', { parentNotes: '#viagem' }),
];

const CATALOGS = {
  categories: [{ id: 'c1', name: 'Lazer' }],
  payees: [{ id: 'p1', name: 'Loja' }],
  accounts: [{ id: 'a1', name: 'Conta B' }],
};

const sources = (rows = TX) => ({
  categories: () => CATALOGS.categories,
  payees: () => CATALOGS.payees,
  accounts: () => CATALOGS.accounts,
  today: () => '2026-06-30',
  tags: async () => REGISTERED,
  transactions: async month => (month === '2026-06' ? rows : []),
});

const RANGE = { from: '2026-06-01', to: '2026-06-30' };

test('listar_tags devolve o catálogo unido, com cobertura e contagens do período', async () => {
  const out = await runTool(sources(), 'listar_tags', RANGE);
  assert.deepEqual(Object.keys(out.coverage).sort(), ['from', 'to']);
  assert.deepEqual(out.coverage, { from: '2026-06-01', to: '2026-06-30' });
  assert.equal(out.totalCount, 6);
  assert.deepEqual(out.rows.map(row => [row.tag, row.registered, row.transactionCount]), [
    ['férias-2026', false, 1], ['noronha-2026', false, 1], ['noronha-2026-extra', false, 1],
    ['salario', false, 1], ['trabalho', true, 2], ['Viagem', true, 5],
  ]);
  const viagem = out.rows.find(row => row.tag === 'Viagem');
  assert.deepEqual([viagem.id, viagem.color, viagem.description, viagem.hidden], ['tag-viagem', '#f00', 'Férias', false]);
  assert.deepEqual([viagem.firstTransactionDate, viagem.lastTransactionDate], ['2026-06-02', '2026-06-13']);
  assert.equal(out.rows.some(row => row.tag === 'oculta'), false);
  const semCadastro = out.rows.find(row => row.tag === 'férias-2026');
  assert.deepEqual([semCadastro.id, semCadastro.registered, semCadastro.hidden], [null, false, false]);
});

test('listar_tags respeita ocultas, não cadastradas, busca e paginação por cursor', async () => {
  assert.equal((await runTool(sources(), 'listar_tags', { ...RANGE, incluirOcultas: true })).rows.find(row => row.tag === 'oculta').transactionCount, 0);
  const semNaoCadastradas = await runTool(sources(), 'listar_tags', { ...RANGE, incluirNaoCadastradas: false });
  assert.deepEqual(semNaoCadastradas.rows.map(row => row.tag), ['trabalho', 'Viagem']);
  assert.equal(semNaoCadastradas.totalCount, 2);
  assert.deepEqual((await runTool(sources(), 'listar_tags', { ...RANGE, busca: 'FERIAS' })).rows.map(row => row.tag), ['férias-2026']);
  const first = await runTool(sources(), 'listar_tags', { ...RANGE, limit: 2 });
  assert.equal(first.rows.length, 2);
  assert.ok(first.nextCursor);
  const second = await runTool(sources(), 'listar_tags', { ...RANGE, limit: 2, cursor: first.nextCursor });
  assert.equal(second.rows.length, 2);
  assert.notDeepEqual(second.rows.map(row => row.tag), first.rows.map(row => row.tag));
});

test('listar_tags usa o mesmo limite de período e exclui fora do orçamento, transferências e USD', async () => {
  await assert.rejects(runTool(sources(), 'listar_tags', { from: '2024-01-01', to: '2026-06-30' }), /invalid_range/);
  await assert.rejects(runTool(sources(), 'listar_tags', { from: '2026-06-30', to: '2026-06-01' }), /invalid_range/);
  const out = await runTool(sources(), 'listar_tags', RANGE);
  assert.equal(out.rows.find(row => row.tag === 'Viagem').transactionCount, 5, 't9/t10/t11 ficam fora');
});

test('listar_tags considera lançamento sem valor para tag, contagem e datas', async () => {
  const semValor = [
    row('v1', '2026-06-02', -20000, '#viagem'),
    row('v2', '2026-06-20', null, '#viagem #nova-tag', { flowKind: 'despesa' }),
    row('v3', '2026-05-28', null, '#fora-do-periodo'),
    row('v4', '2026-06-15', -1000, '#viagem', { offBudget: true }),
    row('v5', '2026-06-18', null, '#viagem', { currency: 'USD' }),
  ];
  const out = await runTool(sources(semValor), 'listar_tags', RANGE);
  assert.equal(out.rows.some(row => row.tag === 'fora-do-periodo'), false, 'fora do período não entra');
  const viagem = out.rows.find(row => row.tag === 'Viagem');
  assert.deepEqual([viagem.transactionCount, viagem.firstTransactionDate, viagem.lastTransactionDate],
    [2, '2026-06-02', '2026-06-20'], 'v2 conta e estende a última data; v4/v5 ficam fora');
  const nova = out.rows.find(row => row.tag === 'nova-tag');
  assert.deepEqual([nova.registered, nova.transactionCount, nova.firstTransactionDate, nova.lastTransactionDate],
    [false, 1, '2026-06-20', '2026-06-20']);

  // Mesmo recorte do agregar por tag: a tag só sem valor vira grupo parcial, nunca some.
  const agg = await runTool(sources(semValor), 'agregar', { ...RANGE, groupBy: 'tag' });
  const grupo = label => agg.rows.find(item => tags.tagKey(item.label) === tags.tagKey(label));
  assert.deepEqual(grupo('viagem'), { label: 'viagem', amount: 200, partial: true, missingAmount: 1 });
  assert.deepEqual(grupo('nova-tag'), { label: 'nova-tag', amount: null, partial: true, missingAmount: 1 });
  assert.deepEqual(out.rows.filter(item => item.transactionCount > 0).map(item => tags.tagKey(item.tag)).sort(),
    agg.rows.filter(item => item.label !== '(sem tag)').map(item => tags.tagKey(item.label)).sort(),
    'catálogo e agregação veem as mesmas tags');
});

test('buscar_transacoes filtra por tag exata (nunca substring) e por qualquer/nenhuma', async () => {
  const any = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['viagem'], limit: 50 });
  assert.equal(any.count, 5);
  assert.deepEqual(any.rows.map(row => row.id), ['t13', 't12', 't4', 't2', 't1']);
  assert.deepEqual(any.rows.find(row => row.id === 't1').tags, ['viagem', 'trabalho']);
  const exata = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['noronha-2026'], limit: 50 });
  assert.deepEqual(exata.rows.map(row => row.id), ['t7']);
  assert.equal((await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['VIAGEM'], limit: 50 })).count, 5);
  const all = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['viagem', 'trabalho'], tagMatch: 'all', limit: 50 });
  assert.deepEqual(all.rows.map(row => row.id), ['t1']);
  const none = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['viagem'], tagMatch: 'none', limit: 50 });
  assert.deepEqual(none.rows.map(row => row.id).sort(), ['t14', 't3', 't5', 't6', 't7', 't8']);
});

test('buscar_transacoes filtra por presença de qualquer tag e valida combinações', async () => {
  const comTag = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', hasTags: true, limit: 50 });
  assert.deepEqual(comTag.rows.map(row => row.id).sort(), ['t1', 't12', 't13', 't2', 't4', 't5', 't6', 't7', 't8']);
  const semTag = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', hasTags: false, limit: 50 });
  assert.deepEqual(semTag.rows.map(row => row.id).sort(), ['t14', 't3']);
  assert.equal((await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', hasTags: false, tags: ['viagem'], tagMatch: 'none' })).count, 2);
  for (const args of [
    { tagMatch: 'any' },
    { tagMatch: 'all' },
    { hasTags: false, tags: ['viagem'] },
    { hasTags: false, tags: ['viagem'], tagMatch: 'any' },
    { tags: ['#'] },
    { tags: ['a b'] },
    { tags: ['viagem'], tagMatch: 'talvez' },
  ]) {
    await assert.rejects(runTool(sources(), 'buscar_transacoes', { ...RANGE, ...args }), /invalid_(filter|arguments)/, JSON.stringify(args));
  }
});

test('filtro de tag acontece antes de paginar e contar', async () => {
  const first = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['viagem'], limit: 2 });
  assert.equal(first.rows.length, 2);
  assert.equal(first.count, 5);
  assert.ok(first.nextCursor);
  const second = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['viagem'], limit: 2, cursor: first.nextCursor });
  const third = await runTool(sources(), 'buscar_transacoes', { ...RANGE, flow: 'ambos', tags: ['viagem'], limit: 2, cursor: second.nextCursor });
  assert.deepEqual([...first.rows, ...second.rows, ...third.rows].map(row => row.id), ['t13', 't12', 't4', 't2', 't1']);
});

test('agregar por tag soma cada lançamento uma vez e marca sobreposição', async () => {
  const out = await runTool(sources(), 'agregar', { ...RANGE, groupBy: 'tag' });
  assert.equal(out.total, 505);
  assert.equal(out.count, 9);
  assert.equal(out.overlappingGroups, true);
  assert.deepEqual(out.rows, [
    { label: 'viagem', amount: 330 }, { label: 'trabalho', amount: 240 }, { label: '(sem tag)', amount: 110 },
    { label: 'férias-2026', amount: 10 }, { label: 'noronha-2026-extra', amount: 8 }, { label: 'noronha-2026', amount: 7 },
  ]);
  const single = [row('u1', '2026-06-02', -20000, '#a #b')];
  const one = summarizeSpending(single, { from: '2026-06-01', to: '2026-06-30', groupBy: 'tag', flow: 'despesa' });
  assert.deepEqual(one.rows, [{ label: 'a', amount: 20000 }, { label: 'b', amount: 20000 }]);
  assert.equal(one.total, 20000, 'o total conta o lançamento uma vez');
  assert.equal(one.count, 1);
  assert.equal(one.overlappingGroups, true);
  const filtrado = await runTool(sources(), 'agregar', { ...RANGE, groupBy: 'tag', tags: ['trabalho'] });
  assert.equal(filtrado.total, 240);
  assert.equal(filtrado.count, 2);
  assert.deepEqual(filtrado.rows, [{ label: 'trabalho', amount: 240 }, { label: 'viagem', amount: 200 }]);
});

test('agregar por tag não soma moedas e mantém a convenção de exclusão do motor', async () => {
  const out = await runTool(sources(), 'agregar', { ...RANGE, groupBy: 'tag', incluir: ['usd'] });
  assert.equal(out.total, 505);
  assert.equal(out.count, 9);
  assert.deepEqual(out.byCurrency, [{ currency: 'BRL', total: 505, count: 9 }, { currency: 'USD', total: 11, count: 1 }]);
  assert.deepEqual(out.rows.filter(row => row.label === 'viagem'), [
    { label: 'viagem', amount: 330, currency: 'BRL' }, { label: 'viagem', amount: 11, currency: 'USD' },
  ]);
  const semUsd = await runTool(sources(), 'agregar', { ...RANGE, groupBy: 'tag' });
  assert.equal(semUsd.rows.some(row => row.currency), false);
});

test('dividida lê a nota da filha; a nota do pai não é herdada', () => {
  const plan = { from: '2026-06-01', to: '2026-06-30', flow: 'ambos', sort: 'date', order: 'desc', limit: 20 };
  const listed = listTransactions(TX, plan, { detailed: true });
  assert.deepEqual(listed.rows.find(row => row.id === 't14').tags, []);
});

test('regressão: chamadas antigas de buscar_transacoes e agregar não mudam total, contagem nem ordem', () => {
  const base = [
    row('t1', '2026-06-02', -20000, '#viagem #trabalho', { categoryId: 'c1', categoryName: 'Lazer', payeeId: 'p1', payeeName: 'Loja' }),
    row('t2', '2026-06-03', -10000, '#viagem', { categoryId: 'c1', categoryName: 'Lazer', payeeId: 'p1', payeeName: 'Loja' }),
    row('t3', '2026-06-04', -5000, 'sem tag', { categoryId: 'c2', categoryName: 'Mercado', payeeId: 'p2', payeeName: 'Padaria' }),
    row('t4', '2026-06-05', 50000, '#salario', { categoryId: 'c3', categoryName: 'Salário', payeeId: 'p3', payeeName: 'Empresa' }),
  ];
  const listed = listTransactions(base, { from: '2026-06-01', to: '2026-06-30', sort: 'date', order: 'desc', limit: 20, flow: 'ambos' }, { detailed: true });
  assert.equal(listed.total, 15000);
  assert.equal(listed.count, 4);
  assert.deepEqual(listed.rows.map(({ tags: _tags, ...rest }) => rest), [
    { id: 't4', date: '2026-06-05', payee: 'Empresa', category: 'Salário', account: 'Conta B', amount: 50000, notes: '#salario',
      payeeId: 'p3', accountId: 'a1', categoryId: 'c3', origin: 'manual', cleared: null, reconciled: null },
    { id: 't3', date: '2026-06-04', payee: 'Padaria', category: 'Mercado', account: 'Conta B', amount: -5000, notes: 'sem tag',
      payeeId: 'p2', accountId: 'a1', categoryId: 'c2', origin: 'manual', cleared: null, reconciled: null },
    { id: 't2', date: '2026-06-03', payee: 'Loja', category: 'Lazer', account: 'Conta B', amount: -10000, notes: '#viagem',
      payeeId: 'p1', accountId: 'a1', categoryId: 'c1', origin: 'manual', cleared: null, reconciled: null },
    { id: 't1', date: '2026-06-02', payee: 'Loja', category: 'Lazer', account: 'Conta B', amount: -20000, notes: '#viagem #trabalho',
      payeeId: 'p1', accountId: 'a1', categoryId: 'c1', origin: 'manual', cleared: null, reconciled: null },
  ]);
  const agg = summarizeSpending(base, { from: '2026-06-01', to: '2026-06-30', flow: 'ambos', groupBy: 'category' });
  assert.deepEqual(agg, { rows: [{ label: 'Salário', amount: 50000 }, { label: 'Mercado', amount: -5000 }, { label: 'Lazer', amount: -30000 }],
    total: 15000, count: 4, groupBy: 'category' });
});

test('as três ferramentas não chamam nenhuma escrita da API do Actual', async () => {
  const api = /** @type {any} */ (require('@actual-app/api'));
  const writes = ['createTag', 'updateTag', 'deleteTag', 'updateTransaction', 'sync', 'runImport', 'importTransactions', 'createTransaction'];
  /** @type {any[]} */
  const spies = writes.filter(name => typeof api[name] === 'function').map(name => mock.method(api, name, () => {
    throw new Error(`escrita proibida: ${name}`);
  }));
  try {
    await runTool(sources(), 'listar_tags', RANGE);
    await runTool(sources(), 'buscar_transacoes', { ...RANGE, tags: ['viagem'] });
    await runTool(sources(), 'agregar', { ...RANGE, groupBy: 'tag' });
  } finally {
    mock.restoreAll();
  }
  for (const spy of spies) assert.equal(spy.mock.callCount(), 0, 'nenhuma escrita pode ser chamada');
});
