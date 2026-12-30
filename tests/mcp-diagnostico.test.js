'use strict';
// Diagnóstico de lançamentos no MCP: pendências com lista, campos de identificação, origem e
// conciliação, sugestão de categoria (e o motivo de não haver), favorecidos parecidos e o
// limite de 12 meses do período.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { similarPayees } = require('../daemon/mcp-diagnostico.js');
const { diagnosticarCategoria } = require('../actual/captura.js');
const { fakeSources, TODAY } = require('./_mcp-fixture.js');

const tx = (id, over = {}) => ({ id, date: '2026-06-05', amount: -5000, notes: '', payeeName: 'Supermercado Alfa', payeeId: 'p-alfa',
  accountName: 'Cartão', accountId: 'a1', categoryId: 'c1', categoryName: 'Mercado', groupName: 'Casa', flowKind: 'despesa',
  transferAccount: null, offBudget: 0, importedId: null, scheduleId: null, cleared: true, reconciled: false, ...over });

/** Livro de junho com histórico do favorecido e dois lançamentos sem categoria. */
function ledger(rows) {
  return { ...fakeSources(), transactions: async month => (month === '2026-06' ? rows : []),
    payees: () => [{ id: 'p-alfa', name: 'Supermercado Alfa' }, { id: 'p-trunc', name: 'SUPERMERCADO ALF' }, { id: 'p-novo', name: 'Loja Nova' }] };
}

test('buscar_transacoes: id, payeeId, origem e conciliação em cada linha', async () => {
  const sources = { ...ledger([
    tx('t-banco', { importedId: 'fitid-1', cleared: true, reconciled: true }),
    tx('t-agenda', { scheduleId: 's1', date: '2026-06-04' }),
    tx('t-carteira', { cleared: false, date: '2026-06-03' }),
    tx('t-manual', { date: '2026-06-02' }),
  ]), captureIds: async () => ['t-carteira'] };
  const { rows } = await runTool(sources, 'buscar_transacoes', { sort: 'date' });
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.deepEqual(Object.keys(byId).sort(), ['t-agenda', 't-banco', 't-carteira', 't-manual']);
  assert.deepEqual(['t-banco', 't-agenda', 't-carteira', 't-manual'].map(id => byId[id].origin), ['importacao', 'agendamento', 'captura', 'manual']);
  assert.equal(byId['t-banco'].payeeId, 'p-alfa');
  assert.equal(byId['t-banco'].accountId, 'a1');
  assert.deepEqual([byId['t-banco'].cleared, byId['t-banco'].reconciled], [true, true]);
  assert.deepEqual([byId['t-carteira'].cleared, byId['t-carteira'].reconciled], [false, false]);
  assert.equal(byId['t-banco'].suggestion, undefined);
});

test('sugestão de categoria pelo histórico do favorecido, com a fonte', async () => {
  const sources = ledger([tx('h1'), tx('h2'), tx('h3', { categoryId: 'c9', categoryName: 'Outra' }),
    tx('novo', { categoryId: null, categoryName: null, date: '2026-06-10' })]);
  const row = (await runTool(sources, 'buscar_transacoes', { from: '2026-06-10', to: '2026-06-10' })).rows[0];
  assert.equal(row.id, 'novo');
  assert.deepEqual([row.suggestion.categoryId, row.suggestion.category, row.suggestion.source], ['c1', 'Mercado', 'historico-do-favorecido']);
  assert.deepEqual(row.suggestion.history, { transactions: 3, categorized: 3 });
});

test('sem sugestão: o motivo vem no lançamento (favorecido sem histórico, sem maioria, sem favorecido)', async () => {
  /** @type {Array<[string, any[]]>} */
  const cases = [
    ['sem-historico', [tx('n', { categoryId: null, payeeId: 'p-novo', payeeName: 'Loja Nova' })]],
    ['sem-categoria-no-historico', [tx('n', { categoryId: null }), tx('h', { categoryId: null })]],
    ['ocorrencias-insuficientes', [tx('n', { categoryId: null }), tx('h')]],
    ['sem-maioria', [tx('n', { categoryId: null }), tx('h1'), tx('h2'), tx('h3', { categoryId: 'c9' }), tx('h4', { categoryId: 'c9' }), tx('h5', { categoryId: 'c7' })]],
    ['sem-favorecido', [tx('n', { categoryId: null, payeeId: null, payeeName: '' })]],
  ];
  for (const [reason, rows] of cases) {
    const result = await runTool(ledger(rows), 'buscar_transacoes', { from: '2026-06-01', to: TODAY, sort: 'amount' });
    const row = result.rows.find(item => item.id === 'n');
    assert.equal(row.suggestion.categoryId, null, reason);
    assert.equal(row.suggestion.reason, reason);
    assert.ok(row.suggestion.message, reason);
  }
});

test('histórico ilegível: sugestão indisponível, nunca "sem histórico"', async () => {
  let calls = 0;
  const sources = { ...ledger([tx('n', { categoryId: null })]), transactions: async month => {
    if (month !== '2026-06' && ++calls) throw new Error('falha');
    return [tx('n', { categoryId: null })];
  } };
  const row = (await runTool(sources, 'buscar_transacoes', { from: '2026-06-01', to: TODAY })).rows[0];
  assert.equal(row.suggestion.reason, 'historico-indisponivel');
  assert.ok(calls > 0);
});

test('diagnosticarCategoria é a regra da captura: 60% e ao menos 2 ocorrências', () => {
  const hist = (...categorias) => categorias.map(categoria => ({ favorecido: 'Loja', categoria, categoriaNome: categoria }));
  assert.equal(diagnosticarCategoria({ favorecido: 'Loja', historico: hist('a', 'a', 'b') }).categoria, 'a');
  assert.equal(diagnosticarCategoria({ favorecido: 'Loja', historico: hist('a', 'b') }).motivo, 'ocorrencias-insuficientes');
  assert.equal(diagnosticarCategoria({ favorecido: 'Loja', historico: hist('a', 'a', 'b', 'b', 'c') }).motivo, 'sem-maioria');
  assert.equal(diagnosticarCategoria({ favorecido: 'Loja', historico: [] }).motivo, 'sem-historico');
});

test('favorecidos parecidos: mesmo nome sem caixa/acentos e prefixo truncado pelo banco', () => {
  const map = similarPayees([{ id: '1', name: 'Supermercado Álfa' }, { id: '2', name: 'SUPERMERCADO ALFA' },
    { id: '3', name: 'SUPERMERCADO ALF' }, { id: '4', name: 'Padaria' }, { id: '5', name: 'Pad' }, { id: '6', name: 'Padaria Central' }]);
  assert.deepEqual(map.get('1').map(item => [item.id, item.reason]), [['2', 'mesmo-nome'], ['3', 'prefixo']]);
  assert.equal(map.get('3').find(item => item.id === '1').reason, 'prefixo');
  assert.equal(map.get('4'), undefined, 'nome curto ou de palavra diferente não é parecido');
  assert.equal(map.get('5'), undefined);
});

test('listar_favorecidos e a linha do lançamento trazem os favorecidos parecidos', async () => {
  const sources = ledger([tx('t1')]);
  const list = await runTool(sources, 'listar_favorecidos', { busca: 'alfa' });
  assert.deepEqual(list.rows.find(row => row.id === 'p-alfa').similar, [{ id: 'p-trunc', name: 'SUPERMERCADO ALF', reason: 'prefixo' }]);
  const { rows } = await runTool(sources, 'buscar_transacoes', {});
  assert.deepEqual(rows[0].similarPayees.map(item => item.id), ['p-trunc']);
});

test('pendências: lista os lançamentos sem categoria com ID, favorecido e sugestão, paginada', async () => {
  const pendentes = Array.from({ length: 250 }, (_, index) => ({ id: `u${index}`, account: 'Cartão', date: '2026-06-10', amount: -100 - index,
    payee: 'supermercado alfa', payeeId: index === 0 ? 'p-alfa' : null }));
  const sources = { ...ledger([tx('h1'), tx('h2')]), uncategorized: async () => pendentes };
  const first = await runTool(sources, 'pendencias', {});
  assert.equal(first.semCategoria.count, 250);
  assert.equal(first.semCategoria.rows.length, 200);
  assert.deepEqual(Object.keys(first.semCategoria.rows[0]), ['id', 'date', 'account', 'amount', 'payee', 'payeeId', 'suggestion']);
  assert.deepEqual([first.semCategoria.rows[0].payee, first.semCategoria.rows[0].amount], ['Supermercado Alfa', -1]);
  assert.equal(first.semCategoria.rows[0].suggestion.categoryId, 'c1');
  assert.equal(first.semCategoria.rows[1].suggestion.categoryId, 'c1');
  assert.ok(first.nextCursor);
  const second = await runTool(sources, 'pendencias', { cursor: first.nextCursor });
  assert.equal(second.semCategoria.rows.length, 50);
  assert.equal(second.semCategoria.rows[0].id, 'u200');
  assert.equal(second.nextCursor, undefined);
  await assert.rejects(runTool(sources, 'pendencias', { cursor: 'ruim' }), /invalid_cursor/);
});

test('pendências: fonte que falha continua indisponível', async () => {
  const sources = { ...fakeSources(), uncategorized: async () => { throw new Error('x'); } };
  const result = await runTool(sources, 'pendencias', {});
  assert.equal(result.semCategoria, null);
  assert.deepEqual(result.indisponiveis, ['semCategoria']);
});

test('período de 12 meses exatos é aceito; 12 meses e um dia, não', async () => {
  const sources = fakeSources();
  const ok = await runTool(sources, 'buscar_transacoes', { from: '2025-06-13', to: TODAY });
  assert.equal(ok.from, '2025-06-13');
  await runTool(sources, 'buscar_transacoes', { from: '2025-06-13', to: '2026-06-12' });
  await assert.rejects(runTool(sources, 'buscar_transacoes', { from: '2025-06-12', to: TODAY }), /invalid_range/);
  await assert.rejects(runTool(sources, 'agregar', { from: '2025-06-12', to: TODAY }), /invalid_range/);
  // início em 29/02: os 12 meses terminam em 28/02 do ano seguinte
  const leap = { ...fakeSources(), today: () => '2029-03-01' };
  await runTool(leap, 'buscar_transacoes', { from: '2028-02-29', to: '2029-02-28' });
  await assert.rejects(runTool(leap, 'buscar_transacoes', { from: '2028-02-29', to: '2029-03-01' }), /invalid_range/);
});

test('descrições e esquemas anunciam os campos novos, tudo somente leitura', () => {
  const tool = name => TOOLS.find(item => item.name === name);
  assert.match(tool('buscar_transacoes').description, /origin.*cleared.*reconciled.*similarPayees.*suggestion/s);
  assert.match(tool('listar_favorecidos').description, /similar/);
  assert.match(tool('pendencias').description, /rows paginadas.*suggestion/s);
  assert.ok(tool('pendencias').inputSchema.properties.cursor);
  assert.ok(tool('pendencias').outputSchema.properties.nextCursor);
  for (const item of TOOLS) assert.equal(item.annotations.readOnlyHint, true);
});

/** Livro por mês, para o histórico cruzar vários meses. */
function byMonth(rows) {
  return { ...fakeSources(), transactions: async month => rows.filter(row => row.date.startsWith(month)),
    payees: () => [{ id: 'p-alfa', name: 'Supermercado Alfa' }] };
}
const pendente = { id: 'u1', account: 'Cartão', date: '2026-06-12', amount: -100, payee: 'Supermercado Alfa', payeeId: 'p-alfa' };

test('sugestão: lançamento futuro não vira histórico', async () => {
  const futuros = [tx('f1', { date: '2026-06-25' }), tx('f2', { date: '2026-06-25' })];
  const sources = { ...byMonth(futuros), uncategorized: async () => [pendente] };
  const result = await runTool(sources, 'pendencias', {});
  assert.equal(result.semCategoria.rows[0].suggestion.reason, 'sem-historico');
});

test('sugestão: lançamento de 11 meses e meio atrás entra no histórico; o de mais de um ano, não', async () => {
  const dentro = [tx('h1', { date: '2025-06-30' }), tx('h2', { date: '2025-06-20' })];
  const sources = { ...byMonth(dentro), uncategorized: async () => [pendente] };
  assert.equal((await runTool(sources, 'pendencias', {})).semCategoria.rows[0].suggestion.categoryId, 'c1');
  const fora = [tx('h3', { date: '2025-06-11' }), tx('h4', { date: '2025-06-10' })];
  const old = { ...byMonth(fora), uncategorized: async () => [pendente] };
  assert.equal((await runTool(old, 'pendencias', {})).semCategoria.rows[0].suggestion.reason, 'sem-historico');
});

test('pendências: catálogo indisponível não derruba transferências nem Open Finance', async () => {
  const sources = { ...byMonth([]), uncategorized: async () => [pendente], payees: async () => { throw new Error('x'); },
    unlinkedTransfers: async () => true, unlinkedTransferList: async () => [] };
  const result = await runTool(sources, 'pendencias', {});
  assert.equal(result.semCategoria.rows[0].payee, 'Supermercado Alfa');
  assert.equal(result.transferenciasNaoVinculadas, true);
  assert.ok(Array.isArray(result.openFinance));
  assert.deepEqual(result.indisponiveis, ['favorecidos']);
});

test('pendências: lista vazia não consulta o catálogo', async () => {
  let calls = 0;
  const sources = { ...fakeSources(), uncategorized: async () => [], payees: async () => { calls++; throw new Error('x'); } };
  const result = await runTool(sources, 'pendencias', {});
  assert.equal(calls, 0);
  assert.equal(result.semCategoria.count, 0);
});

const wallet = (over = {}) => tx('w', { categoryId: null, categoryName: null, payeeId: 'p-trunc', payeeName: 'SUPERMERCADO ALF',
  notes: 'Wallet · 12:30', ...over });
const suggestionOf = async rows => (await runTool(ledger(rows), 'buscar_transacoes', { from: '2026-06-01', to: TODAY, sort: 'amount' }))
  .rows.find(row => row.id === 'w').suggestion;

test('sugestão: favorecido exato tem prioridade sobre o parecido', async () => {
  const rows = [wallet(), tx('e1', { payeeId: 'p-trunc', payeeName: 'SUPERMERCADO ALF', categoryId: 'c2', categoryName: 'Feira' }),
    tx('e2', { payeeId: 'p-trunc', payeeName: 'SUPERMERCADO ALF', categoryId: 'c2', categoryName: 'Feira' }), tx('p1'), tx('p2')];
  const suggestion = await suggestionOf(rows);
  assert.deepEqual([suggestion.categoryId, suggestion.source], ['c2', 'historico-do-favorecido']);
});

test('sugestão: um único favorecido parecido sugere a categoria dele, com o nome', async () => {
  const suggestion = await suggestionOf([wallet(), tx('p1'), tx('p2'), tx('p3')]);
  assert.deepEqual([suggestion.categoryId, suggestion.category, suggestion.source, suggestion.similarPayee],
    ['c1', 'Mercado', 'favorecido-parecido', 'Supermercado Alfa']);
});

test('sugestão: dois favorecidos parecidos distintos não sugerem nada', async () => {
  const centro = { payeeId: 'p-centro', payeeName: 'Supermercado Alfa Centro' };
  const suggestion = await suggestionOf([wallet(), tx('p1'), tx('p2'), tx('c1', centro), tx('c2', centro)]);
  assert.equal(suggestion.categoryId, null);
  assert.equal(suggestion.reason, 'favorecido-parecido-ambiguo');
  assert.ok(suggestion.message);
});

test('sugestão: parecido sem maioria clara fica sem sugestão, com motivo próprio', async () => {
  const suggestion = await suggestionOf([wallet(), tx('p1'), tx('p2', { categoryId: 'c9', categoryName: 'Outra' })]);
  assert.equal(suggestion.categoryId, null);
  assert.equal(suggestion.reason, 'favorecido-parecido-sem-maioria');
});

test('sugestão: sem exato nem parecido continua "sem-historico"', async () => {
  const suggestion = await suggestionOf([wallet({ payeeId: 'p-novo', payeeName: 'Loja Nova' }), tx('p1'), tx('p2')]);
  assert.equal(suggestion.reason, 'sem-historico');
});

test('paridade: o MCP sugere a mesma categoria que a revisão para a mesma linha', async () => {
  const { categoriaDoHistorico } = require('../actual/captura.js');
  const cenarios = [
    [wallet(), tx('p1'), tx('p2'), tx('p3')],
    [wallet(), tx('p1'), tx('p2', { categoryId: 'c9', categoryName: 'Outra' })],
    [wallet(), tx('p1'), tx('p2'), tx('c1', { payeeId: 'p-centro', payeeName: 'Supermercado Alfa Centro' }),
      tx('c2', { payeeId: 'p-centro', payeeName: 'Supermercado Alfa Centro' })],
    [wallet({ payeeId: 'p-novo', payeeName: 'Loja Nova' }), tx('p1'), tx('p2')],
  ];
  for (const rows of cenarios) {
    const historico = rows.filter(row => row.categoryId).map(row => ({ payeeId: row.payeeId, favorecido: row.payeeName,
      categoria: row.categoryId, categoriaNome: row.categoryName }));
    const linha = rows.find(row => row.id === 'w');
    const revisao = categoriaDoHistorico({ favorecido: linha.payeeName, payeeId: linha.payeeId, historico });
    const mcp = await suggestionOf(rows);
    assert.equal(mcp.categoryId, revisao ? revisao.categoria : null);
  }
});

test('origem: lançamento da captura casado com o banco (imported_id preenchido) segue "importacao"', async () => {
  const sources = { ...ledger([tx('t-casado', { importedId: 'fitid-9', notes: 'Wallet · 12:30' })]), captureIds: async () => ['t-casado'] };
  const { rows } = await runTool(sources, 'buscar_transacoes', { from: '2026-06-01', to: TODAY });
  assert.equal(rows[0].origin, 'importacao');
});

test('buscar_transacoes: payeeId nulo sai com payee null, payeeMissing true e nota preservada', async () => {
  const sources = ledger([
    tx('sem', { payeeId: null, payeeName: '', description: 'ADEGA GAMA BEBIDAS & TAB', notes: 'ADEGA GAMA BEBIDAS & TAB' }),
    tx('com', { payeeId: 'p-alfa', payeeName: 'Supermercado Alfa', description: 'qualquer', notes: 'nota' }),
  ]);
  const { rows } = await runTool(sources, 'buscar_transacoes', { from: '2026-06-01', to: TODAY, sort: 'date' });
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId.sem.payee, null);
  assert.equal(byId.sem.payeeMissing, true);
  assert.equal(byId.sem.notes, 'ADEGA GAMA BEBIDAS & TAB');
  assert.equal(byId.com.payee, 'Supermercado Alfa');
  assert.notEqual(byId.com.payeeMissing, true);
});

test('buscar_transacoes: semFavorecido traz só linhas sem favorecido e pagina até o fim', async () => {
  const rows = [
    ...Array.from({ length: 45 }, (_, i) => tx(`sem-${String(i).padStart(2, '0')}`, {
      date: `2026-06-${String((i % 12) + 1).padStart(2, '0')}`, payeeId: null, payeeName: '',
      description: `NOTA ${i}`, notes: `NOTA ${i}` })),
    ...Array.from({ length: 8 }, (_, i) => tx(`com-${i}`, { payeeId: 'p-alfa' })),
    tx('transf', { payeeId: null, payeeName: '', flowKind: 'transferencia', transferAccount: 'Reserva',
      description: 'transf', notes: 'transf' }),
  ];
  const sources = ledger(rows);
  const seen = [];
  let cursor;
  let pages = 0;
  do {
    const page = await runTool(sources, 'buscar_transacoes', { from: '2026-06-01', to: TODAY, semFavorecido: true,
      incluir: ['transferencias'], limit: 20, sort: 'date', ...(cursor ? { cursor } : {}) });
    assert.equal(page.count, 45);
    assert.equal(page.total, 45 * 50);
    assert.ok(page.rows.every(row => row.payee === null && row.payeeMissing === true));
    seen.push(...page.rows.map(row => row.id));
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 3);
  assert.equal(seen.length, 45);
  assert.equal(new Set(seen).size, 45);
  assert.ok(seen.every(id => id.startsWith('sem-')));
  assert.ok(!seen.includes('transf'));
});

test('buscar_transacoes: semFavorecido e payeeMissing documentados', () => {
  const tool = TOOLS.find(item => item.name === 'buscar_transacoes');
  assert.equal(tool.inputSchema.properties.semFavorecido.type, 'boolean');
  assert.match(tool.description, /payeeMissing/);
  assert.match(tool.description, /semFavorecido/);
});

test('pendências: agendamentos sem categoria preenchidos, vazios e indisponíveis', async () => {
  const event = (id, amount, over = {}) => ({ id, name: `Agendamento ${id}`, date: '2027-05-10', amount,
    isIncome: null, transfer: false, ...over });
  const asked = [];
  const sources = { ...fakeSources(), scheduleOccurrences: async to => { asked.push(to);
    return [event('a', -150000), event('b', 60000, { date: '2027-04-01' }), event('c', -100, { transfer: true })]; } };
  const filled = await runTool(sources, 'pendencias', {});
  assert.deepEqual(filled.agendamentosSemCategoria, { count: 2, truncated: false, rows: [
    { id: 'b', name: 'Agendamento b', amount: 600, nextDate: '2027-04-01' },
    { id: 'a', name: 'Agendamento a', amount: -1500, nextDate: '2027-05-10' }] });
  assert.equal(asked[0], `${Number(sources.today().slice(0, 4)) + 1}${sources.today().slice(4)}`);
  const empty = await runTool({ ...fakeSources(), scheduleOccurrences: async () => [] }, 'pendencias', {});
  assert.deepEqual(empty.agendamentosSemCategoria, { count: 0, truncated: false, rows: [] });
  const failed = await runTool({ ...fakeSources(),
    scheduleOccurrences: async () => { throw new Error('x'); } }, 'pendencias', {});
  assert.equal(failed.agendamentosSemCategoria, null);
  assert.deepEqual(failed.indisponiveis, ['agendamentosSemCategoria']);
  assert.ok(TOOLS.find(item => item.name === 'pendencias').outputSchema.properties.agendamentosSemCategoria);
});
