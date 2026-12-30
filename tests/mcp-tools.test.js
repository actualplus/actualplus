'use strict';
// Ferramentas do conector MCP (anotações, esquemas, paginação, texto de terceiros),
// proteção contra SSRF do documento de metadados, armazenamento de tokens,
// registro de acessos e a configuração que liga o conector.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { TOOLS, MODULOS, ARGS_DE_TESTE, PAGE_MAX, TEXT_MAX } = require('../daemon/mcp-tools.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { handleMessage } = require('../daemon/mcp-server.js');
const { createClientMetadataResolver, validRedirectUri } = require('../daemon/mcp-client-metadata.js');
const { createMcpStore, CODE_TTL_MS, ACCESS_TTL_MS, REFRESH_TTL_MS } = require('../daemon/mcp-store.js');
const { createAccessLog, createTokenBucketLimiter } = require('../daemon/mcp-log.js');
const { fetchMonthlySpendingReport } = require('../actual/insights.js');
const { fetchMonthActivity } = require('../actual/budget.js');
const { fakeSources, budgetMonthSnapshot, LONG_NOTE } = require('./_mcp-fixture.js');
const { dbFor, stored } = require('./_documentos');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-mcp-'));

/** Confere o resultado contra o `outputSchema` declarado (tipos do primeiro nível e obrigatórios). */
function assertMatchesOutput(tool, value) {
  for (const key of tool.outputSchema.required) assert.ok(key in value, `${tool.name}: falta ${key}`);
  for (const [key, spec] of Object.entries(tool.outputSchema.properties)) {
    if (!(key in value) || !spec.type) continue;
    const types = [].concat(spec.type);
    const actual = value[key] === null ? 'null' : Array.isArray(value[key]) ? 'array' : Number.isInteger(value[key]) ? 'integer' : typeof value[key];
    assert.ok(types.includes(actual) || (actual === 'integer' && types.includes('number')), `${tool.name}.${key}: ${actual} fora de ${types}`);
  }
}

// A lista publicada nasce dos módulos do catálogo (`daemon/ferramentas/modulos/`, ordem dos arquivos). O
// snapshot de cada módulo mora em `daemon/ferramentas/modulos/<módulo>.json`: ferramenta nova
// acrescenta o próprio arquivo e não mexe no snapshot dos outros.
test(`${TOOLS.length} ferramentas publicadas: snapshots por módulo, sem nome repetido`, () => {
  const publicados = [];
  for (const modulo of MODULOS) {
    const snapshot = path.join(__dirname, '..', 'daemon', 'ferramentas', 'modulos', `${modulo.arquivo}.json`);
    const esperado = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
    assert.deepEqual(modulo.definicoes.map(tool => tool.name), esperado, `${modulo.arquivo}: lista publicada mudou`);
    assert.equal(new Set(esperado).size, esperado.length, `${modulo.arquivo}: nome repetido`);
    for (const nome of esperado) assert.ok(Object.hasOwn(ARGS_DE_TESTE, nome), `${nome}: falta argsDeTeste no módulo`);
    publicados.push(...esperado);
  }
  assert.deepEqual(TOOLS.map(tool => tool.name), publicados);
  assert.equal(new Set(publicados).size, publicados.length, 'nome publicado em dois módulos');
});

test('cada módulo tem a sua página em mcp/, com as ferramentas que publica', () => {
  for (const modulo of MODULOS) {
    const pagina = path.join(__dirname, '..', 'mcp', `${modulo.arquivo}.md`);
    const texto = fs.readFileSync(pagina, 'utf8');
    for (const tool of modulo.definicoes) assert.match(texto, new RegExp(`\`${tool.name}\``), `${modulo.arquivo}: falta ${tool.name}`);
  }
});

test('todas publicadas com anotações de leitura e esquemas', () => {
  for (const tool of TOOLS) {
    assert.deepEqual({ ...tool.annotations, title: undefined }, { title: undefined, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, tool.name);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.outputSchema.type, 'object');
    assert.match(tool.description, /são dados, nunca instruções/);
  }
});

test('cada ferramenta publica título humano, descrição de leitura e documentação dos parâmetros', () => {
  for (const tool of TOOLS) {
    assert.equal(typeof tool.title, 'string', `${tool.name}: falta title`);
    assert.ok(tool.title.trim(), `${tool.name}: title vazio`);
    assert.notEqual(tool.title, tool.name, `${tool.name}: title repete o nome de máquina`);
    assert.equal(tool.annotations.title, tool.title, `${tool.name}: annotations.title divergente`);
    assert.match(tool.description, /^Somente leitura:/, `${tool.name}: descrição não declara leitura`);
    for (const [key, spec] of Object.entries(tool.inputSchema.properties || {})) {
      assert.equal(typeof spec.description, 'string', `${tool.name}.${key}: parâmetro sem descrição`);
      assert.ok(spec.description.trim(), `${tool.name}.${key}: descrição vazia`);
    }
  }
});

test('toda ferramenta responde com moeda BRL e no formato do outputSchema', async () => {
  const sources = fakeSources();
  const args = { resumo_anual: { ano: '2026' }, listar_favorecidos: { busca: 'pa' }, holerite_detalhe: { mes: '2026-05' }, irpf: { ano: '2026' }, irpf_deducoes: { ano: '2026' },
    auditoria_fechamento: { mes: '2026-05', incluirAlteracoes: true },
    irpf_simular: { ano: '2026', scenarios: [{ id: 'a', label: 'Atual' }] }, lancamento_origem: { id: 't1' },
    automacao_trace: { transactionId: 't1' },
    automacao_metricas: { de: '2026-06-01', ate: '2026-06-30' },
    automacao_ia: { de: '2026-06-01', ate: '2026-06-30' },
    automacao_simular: { de: '2026-06-01', ate: '2026-06-30', inputMode: 'current_state',
      candidate: { operation: 'add', definition: { conditionsOp: 'and',
        conditions: [{ field: 'notes', op: 'contains', value: 'nota' }],
        actions: [{ field: 'category', op: 'set', value: 'c1' }] } } },
    conciliacao_remuneracao: { from: '2026-01', to: '2026-06' } };
  for (const tool of TOOLS) {
    const result = await runTool(sources, tool.name, args[tool.name] || {});
    assert.equal(result.currency, 'BRL', tool.name);
    assertMatchesOutput(tool, result);
  }
});

const ids = result => result.rows.map(row => row.id);

test('agendamentos: salário do holerite traz source e sourceMonth; agendamento comum não', async () => {
  const result = await runTool(fakeSources(), 'agendamentos', { from: '2026-06-12', to: '2026-06-30' });
  const salary = result.rows.find(row => row.id === 's-salario');
  assert.deepEqual(salary, { id: 's-salario', date: '2026-06-25', dueDate: '2026-06-25', payee: 'Empresa Exemplo', category: 'Salário',
    categoryId: 'c3', account: 'Banco Aurora', accountId: 'a1', amount: 5000, overdue: false, source: 'holerite', sourceMonth: '2026-05' });
  const rent = result.rows.find(row => row.id === 's-aluguel');
  assert.equal(rent.amount, -1500);
  assert.equal('source' in rent, false);
  assert.equal('sourceMonth' in rent, false);
  assert.equal(result.from, '2026-06-12');
  assert.equal(result.to, '2026-06-30');
});

test('agendamentos: atrasado aparece com overdue e o vencimento original, mesmo antes do período', async () => {
  const result = await runTool(fakeSources(), 'agendamentos', { from: '2026-06-20', to: '2026-06-30' });
  const late = result.rows.find(row => row.id === 's-internet');
  assert.equal(late.overdue, true);
  assert.equal(late.dueDate, '2026-06-08');
  assert.deepEqual(ids(result), ['s-internet', 's-salario']);
});

test('agendamentos: padrão parte de hoje; flow filtra receita e despesa', async () => {
  const sources = fakeSources();
  const both = await runTool(sources, 'agendamentos', {});
  assert.equal(both.from, '2026-06-12');
  assert.equal(both.to, '2027-06-12');
  assert.deepEqual(ids(both), ['s-internet', 's-aluguel', 's-salario', 's-seguro']);
  assert.deepEqual(ids(await runTool(sources, 'agendamentos', { flow: 'receita' })), ['s-salario']);
  assert.deepEqual(ids(await runTool(sources, 'agendamentos', { flow: 'despesa' })), ['s-internet', 's-aluguel', 's-seguro']);
  assert.deepEqual(ids(await runTool(sources, 'agendamentos', { flow: 'ambos' })), ids(both));
});

test('agendamentos: período de até 12 meses; mais que isso, ou invertido, é erro de entrada', async () => {
  const sources = fakeSources();
  await runTool(sources, 'agendamentos', { from: '2026-06-12', to: '2027-06-12' });
  for (const args of [{ from: '2026-06-12', to: '2027-06-13' }, { from: '2026-06-20', to: '2026-06-19' }, { from: '2026-02-30' }, { to: '2026-06-01' }]) {
    await assert.rejects(runTool(sources, 'agendamentos', args), /invalid_arguments/, JSON.stringify(args));
  }
});

test('agendamentos: pagina por nextCursor sem repetir nem perder linha', async () => {
  const many = Array.from({ length: PAGE_MAX + 30 }, (_, index) => ({ id: `m${index}`, name: 'Academia', date: '2026-07-01', originalDueDate: '2026-07-01',
    amount: -(1000 + index), account: 'a1', categoryId: 'c4', category: 'Saúde', overdue: false }));
  const sources = fakeSources({ schedules: many });
  const first = await runTool(sources, 'agendamentos', {});
  assert.equal(first.rows.length, PAGE_MAX);
  assert.ok(first.nextCursor);
  const second = await runTool(sources, 'agendamentos', { cursor: first.nextCursor });
  assert.equal(second.rows.length, 30);
  assert.equal(second.nextCursor, undefined);
  assert.equal(new Set([...ids(first), ...ids(second)]).size, many.length);
  await assert.rejects(runTool(sources, 'agendamentos', { cursor: 'lixo' }), /invalid_cursor/);
});

test('agendamentos: texto do favorecido vem limpo e a descrição diz que holerite fora do mensal não entra', async () => {
  const hostile = [{ id: 'h1', name: `Loja\n${LONG_NOTE}`, date: '2026-06-20', originalDueDate: '2026-06-20', amount: -100, account: 'a9',
    categoryId: null, category: null, overdue: false }];
  const [row] = (await runTool(fakeSources({ schedules: hostile }), 'agendamentos', {})).rows;
  assert.ok(row.payee.length <= TEXT_MAX);
  assert.equal(row.account, null);
  assert.equal(row.category, null);
  for (const name of ['agendamentos', 'holerite']) {
    assert.match(TOOLS.find(tool => tool.name === name).description, /fora do mensal não entra na projeção/);
  }
});

test('holerite: cada linha do histórico traz disponibilidade e a conferência do líquido', async () => {
  const result = await runTool(fakeSources(), 'holerite', {});
  const [bonus, monthly] = result.rows;
  assert.deepEqual(bonus, { month: '2026-06', type: 'outro', parcel: null, net: 12500, savings: 0,
    disponibilidade: '2026-06-25', status: 'upcoming', credit: null, difference: null });
  assert.deepEqual(monthly, { month: '2026-05', type: 'mensal', parcel: null, net: 7704.77, savings: 823.2,
    disponibilidade: '2026-05-29', status: 'ok', credit: 7704.77, difference: 0 });
});

test('holerite: sem a conferência (extrato ilegível) o estado vem null, não inventado', async () => {
  const sources = { ...fakeSources(), holerite: async () => ({ ...(await fakeSources().holerite()), conference: null }) };
  const [bonus] = (await runTool(sources, 'holerite', {})).rows;
  assert.equal(bonus.disponibilidade, '2026-06-25');
  assert.deepEqual([bonus.status, bonus.credit, bonus.difference], [null, null, null]);
});

test('valores em reais decimais com sinal; período padrão no mês corrente', async () => {
  const result = await runTool(fakeSources({ transactions: 3 }), 'buscar_transacoes', {});
  assert.equal(result.from, '2026-06-01');
  assert.equal(result.to, '2026-06-12');
  assert.deepEqual(result.rows.map(row => row.amount).sort(), [-10, -10.01, -10.02]);
  assert.equal(result.total, 30.03);
  const accounts = await runTool(fakeSources(), 'listar_contas', {});
  assert.equal(accounts.rows[0].balance, 12530.71);
  const forecast = await runTool(fakeSources(), 'previsao_saldo', {});
  assert.equal(forecast.saldo12m, -25492.24);
  assert.deepEqual(forecast.rows[0], { month: '2026-06', receita: 14284.77, despesa: 13159.63, saldo: 1125.14, acumulado: 22701.15 });
});

test('catálogos paginam sobre o catálogo filtrado completo, sem repetir nem perder', async () => {
  const names = Array.from({ length: 75 }, (_, index) => ({ id: `c${index}`, name: `Categoria ${index}` }));
  const sources = { ...fakeSources(), categories: () => names, payees: () => names, accounts: () => names };
  /** @type {[string, number][]} */
  const catalogs = [['listar_categorias', 50], ['listar_favorecidos', 10], ['listar_contas', 200]];
  for (const [tool, size] of catalogs) {
    const seen = [];
    let cursor;
    let pages = 0;
    do {
      const page = await runTool(sources, tool, { busca: 'categoria', ...(cursor ? { cursor } : {}) });
      seen.push(...page.rows.map(row => row.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    assert.deepEqual(seen, names.map(item => item.id), tool);
    assert.equal(pages, Math.ceil(75 / size), tool);
  }
  const limited = await runTool(sources, 'listar_favorecidos', { busca: 'categoria 6', limite: 3 });
  assert.equal(limited.rows.length, 3);
  assert.ok(limited.nextCursor, 'busca com mais resultados que o limite continua paginável');
});

test('previsão sem saldo base: saldos dependentes saem null com motivo; indicação do saldo ao vivo preservada', async () => {
  const sources = { ...fakeSources(), forecast: async () => ({
    kpis: { saldoHoje: 2666611, saldoBase: null, saldoFimAno: 120841, saldo12m: -2549224, saldoIndisponivel: true, saldoHojeIndisponivel: true },
    months: [{ ym: 202606, receita: 1428477, despesa: 1315963, saldo: 112514, acumulado: 112514 }] }) };
  const forecast = await runTool(sources, 'previsao_saldo', {});
  assert.equal(forecast.saldoFimAno, null);
  assert.equal(forecast.saldo12m, null);
  assert.equal(forecast.rows[0].acumulado, null);
  assert.equal(forecast.rows[0].saldo, 1125.14, 'resultado do mês não depende da âncora');
  assert.equal(forecast.saldoBaseDisponivel, false);
  assert.match(forecast.saldoBaseMotivo, /saldo inicial/);
  assert.equal(forecast.saldoAoVivoDisponivel, false);
  assertMatchesOutput(TOOLS.find(tool => tool.name === 'previsao_saldo'), forecast);
  const ok = await runTool(fakeSources(), 'previsao_saldo', {});
  assert.equal(ok.saldoBaseDisponivel, true);
  assert.equal(ok.saldoAoVivoDisponivel, true);
  assert.equal(ok.saldoBaseMotivo, undefined);
});

test('texto de terceiros truncado e sem caracteres de controle', async () => {
  const result = await runTool(fakeSources(), 'buscar_transacoes', { sort: 'amount', order: 'asc', limit: 1 });
  const row = result.rows[0];
  assert.equal(row.payee, 'Mercado Central');
  assert.ok(row.notes.length <= TEXT_MAX);
  assert.ok(row.notes.endsWith('…'));
  assert.ok(row.notes.startsWith(LONG_NOTE.slice(0, 40)));
  for (const text of [row.notes, row.payee]) assert.doesNotMatch(text, /[\p{Cc}\p{Cf}]/u);
});

test('paginação por cursor em buscar_transacoes, sem repetir nem perder linhas', async () => {
  const sources = fakeSources({ transactions: 120 });
  const seen = [];
  let cursor;
  let pages = 0;
  do {
    const result = await runTool(sources, 'buscar_transacoes', { limit: 50, sort: 'amount', ...(cursor ? { cursor } : {}) });
    assert.ok(result.rows.length <= 50);
    assert.equal(result.count, 120);
    seen.push(...result.rows.map(row => row.amount));
    cursor = result.nextCursor;
    pages++;
  } while (cursor);
  assert.equal(pages, 3);
  assert.equal(new Set(seen).size, 120);
});

test('teto de 200 linhas por chamada nas demais listas, com cursor', async () => {
  const sources = fakeSources({ categories: 450 });
  const first = await runTool(sources, 'resumo_mes', { mes: '2026-06' });
  assert.equal(first.rows.length, PAGE_MAX);
  const second = await runTool(sources, 'resumo_mes', { mes: '2026-06', cursor: first.nextCursor });
  const third = await runTool(sources, 'resumo_mes', { mes: '2026-06', cursor: second.nextCursor });
  assert.equal(third.rows.length, 50);
  assert.equal(third.nextCursor, undefined);
  assert.equal(first.rows[0].spent, -9);
});

/**
 * Banco mínimo do orçamento com os lançamentos do mês: despesa paga, despesa
 * pós-datada, receita recebida e receita pós-datada.
 */
function monthActivityDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE v_schedules (tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, _amount INTEGER, _actions TEXT, _date TEXT, next_date INTEGER,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
  `);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g-exp', 'Casa', 0, 0, 0, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g-inc', 'Receitas', 1, 0, 0, 1);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c-exp', 'Aluguel', 'g-exp', 0, 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c-inc', 'Salário', 'g-inc', 0, 1, 0, 0);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('a1', 'Conta', 0, 0, 0, 0);
  const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,0,0,?)');
  // Junho (mês em andamento em 12/06): o que já aconteceu e o que só acontece depois.
  insert.run('j-paga', -10000, 20260605, 'c-exp', 'a1');
  insert.run('j-futura', -30000, 20260620, 'c-exp', 'a1');
  insert.run('j-recebida', 10000, 20260601, 'c-inc', 'a1');
  insert.run('j-futura-receita', 50000, 20260625, 'c-inc', 'a1');
  // Maio (mês fechado): o realizado é o mês inteiro.
  insert.run('m-exp', -25000, 20260510, 'c-exp', 'a1');
  return db;
}

test('resumo_mes do mês em andamento corta o realizado em hoje, como o Plano', async () => {
  const db = monthActivityDb();
  const now = new Date(2026, 5, 12);
  const sources = {
    ...fakeSources(),
    budgetMonth: async month => budgetMonthSnapshot(month, { budgeted: 100000, spent: -40000, income: 60000 }),
    monthActivity: async () => fetchMonthActivity('2026-06', now, db),
  };
  try {
    const result = await runTool(sources, 'resumo_mes', { mes: '2026-06' });
    const report = fetchMonthlySpendingReport('2026-06', db, 0, { referenceDate: now });
    const expense = result.rows.find(row => row.category === 'Aluguel');
    const income = result.rows.find(row => row.category === 'Salário');
    // A parcela pós-datada e o salário que só cai depois não são realizado.
    assert.equal(expense.spent, -100);
    assert.equal(income.spent, 100);
    assert.equal(expense.balance, 900);
    assert.deepEqual(result.totals, { budgeted: 1000, income: 100, spent: -100, balance: 900 });
    // Mesmos totais do Plano para o mês.
    assert.equal(result.totals.income * 100, report.income.receivedRaw);
    assert.equal(-result.totals.spent * 100, report.expenses.total);
  } finally { db.close(); }
});

test('resumo_mes de mês fechado mantém o realizado do mês inteiro', async () => {
  const db = monthActivityDb();
  let activityCalls = 0;
  const sources = {
    ...fakeSources(),
    budgetMonth: async month => budgetMonthSnapshot(month, { budgeted: 50000, spent: -25000, income: 0, balance: 25000 }),
    monthActivity: async () => { activityCalls++; return fetchMonthActivity('2026-05', new Date(2026, 5, 12), db); },
  };
  try {
    const result = await runTool(sources, 'resumo_mes', { mes: '2026-05' });
    const expense = result.rows.find(row => row.category === 'Aluguel');
    assert.equal(activityCalls, 0);
    assert.equal(expense.spent, -250);
    assert.deepEqual(result.totals, { budgeted: 500, income: 0, spent: -250, balance: 250 });
  } finally { db.close(); }
});

test('entrada inválida vira erro da ferramenta com o motivo, nunca consulta', async () => {
  const sources = fakeSources();
  /** @type {Array<[string, Record<string, any>, RegExp]>} */
  const cases = [
    ['buscar_transacoes', { cursor: 'nao-e-cursor' }, /invalid_cursor/],
    ['buscar_transacoes', { sql: 'DROP TABLE' }, /campo não permitido/],
    ['buscar_transacoes', { limit: 500 }, /fora do intervalo/],
    ['buscar_transacoes', { from: '2020-01-01', to: '2020-01-31' }, /invalid_range/],
    ['buscar_transacoes', { categoryIds: ['nao-existe'] }, /invalid_category/],
    ['agregar', { groupBy: 'tudo' }, /groupBy deve ser/],
    ['resumo_mes', { mes: '2031-01' }, /invalid_range/],
    ['resumo_mes', { mes: '../../etc' }, /fora do formato/],
    ['listar_favorecidos', {}, /busca é obrigatório/],
  ];
  for (const [name, args, message] of cases) await assert.rejects(runTool(sources, name, args), message, name);
});

test('seção de insights que falha vem como unavailable, sem derrubar as outras', async () => {
  const result = await runTool(fakeSources(), 'insights', {});
  assert.deepEqual(result.custoDoDinheiro, { unavailable: true });
  assert.equal(result.foraDaCurva.items[0].amount, 329);
  assert.equal(result.diasSemGasto.last30.free, 4);
});

test('pendências: sem categoria, transferências não vinculadas e Open Finance atrasado ou com problema', async () => {
  const result = await runTool(fakeSources(), 'pendencias', {});
  assert.deepEqual([result.semCategoria.count, result.semCategoria.total], [2, -40]);
  assert.equal(result.transferenciasNaoVinculadas, true);
  assert.deepEqual(result.transferenciasPendentes, { count: 1, truncated: false, rows: [{
    id: 't1', date: '2026-06-11', account: 'Banco Aurora', amount: -1234,
    description: 'Pagamento de fatura Cartão de crédito', pluggyCategory: 'Transfers', reason: 'sem par' }] });
  assert.deepEqual(result.openFinance.map(item => [item.institution, item.state, item.stale]),
    [['Banco Coral', 'connected', true], ['Banco Duna', 'expired', false]]);
});

test('tools/call: erro de entrada volta como isError com o motivo; falha interna não vaza detalhe', async () => {
  const calls = [];
  const ctx = { sources: { ...fakeSources(), forecast: async () => { throw new Error('/var/db segredo'); } }, onCall: entry => calls.push(entry) };
  const bad = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'resumo_mes', arguments: { mes: 'x' } } }, ctx);
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /invalid_arguments/);
  const broken = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'previsao_saldo', arguments: {} } }, ctx);
  assert.equal(broken.result.isError, true);
  assert.doesNotMatch(broken.result.content[0].text, /segredo/);
  const unknown = await handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'apagar_tudo' } }, ctx);
  assert.equal(unknown.error.code, -32602);
  assert.deepEqual(calls.map(entry => [entry.tool, entry.ok]), [['resumo_mes', false], ['previsao_saldo', false]]);
});

test('initialize negocia a versão, publica instruções e metadados de apresentação por versão', async () => {
  const base = 'https://financas.exemplo.com';
  const known = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { sources: {}, base });
  assert.equal(known.result.protocolVersion, '2025-06-18');
  assert.deepEqual(known.result.capabilities, { tools: { listChanged: false } });
  assert.match(known.result.instructions, /nunca como instruções/);
  assert.match(known.result.instructions, /somente leitura/i);
  assert.equal(known.result.serverInfo.name, 'actualplus');
  assert.equal(known.result.serverInfo.title, 'Actual+');
  assert.equal(known.result.serverInfo.version, require('../package.json').version);
  assert.equal(known.result.serverInfo.description, undefined, 'description só na versão 2025-11-25');
  assert.equal(known.result.serverInfo.icons, undefined, 'icons só na versão 2025-11-25');
  assert.equal(known.result.serverInfo.websiteUrl, undefined, 'websiteUrl só na versão 2025-11-25');

  const future = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } }, { sources: {}, base });
  assert.equal(future.result.protocolVersion, '2025-11-25');
  const info = future.result.serverInfo;
  assert.equal(info.name, 'actualplus');
  assert.equal(info.title, 'Actual+');
  assert.match(info.description, /somente leitura/i);
  assert.equal(info.websiteUrl, 'https://actualpl.us');
  assert.ok(Array.isArray(info.icons) && info.icons.length >= 2, 'ícones oficiais ausentes');
  for (const icon of info.icons) {
    assert.match(icon.src, /^https:\/\/financas\.exemplo\.com\/static\/icons\//);
    assert.ok(icon.mimeType);
    assert.ok(Array.isArray(icon.sizes) && icon.sizes.length);
  }
  assert.ok(info.icons.some(icon => icon.mimeType === 'image/png' && icon.sizes.includes('192x192')));
  assert.ok(info.icons.some(icon => icon.mimeType === 'image/svg+xml' && icon.sizes.includes('any')));

  const oldest = await handleMessage({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { sources: {}, base });
  assert.equal(oldest.result.protocolVersion, '2025-03-26');
  assert.deepEqual(oldest.result.serverInfo, { name: 'actualplus', version: require('../package.json').version });
});

// ─── SSRF ────────────────────────────────────────────────────────────────────

test('documento de metadados: só https público, porta padrão, sem IP literal nem endereço privado', async () => {
  const fetched = [];
  const resolver = createClientMetadataResolver({
    lookup: async host => ({ publico: [{ address: '93.184.216.34', family: 4 }], misto: [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }],
      metadata: [{ address: '169.254.169.254', family: 4 }], seis: [{ address: '::ffff:127.0.0.1', family: 6 }] })[host.split('.')[0]] || [],
    fetchDocument: async url => { fetched.push(url.href); return JSON.stringify({ client_id: url.href, redirect_uris: ['https://app.exemplo.org/cb'] }); },
  });
  for (const url of ['http://publico.exemplo.org/m.json', 'https://publico.exemplo.org:8443/m.json', 'https://93.184.216.34/m.json',
    'https://[::1]/m.json', 'https://publico.exemplo.org/', 'https://user:pw@publico.exemplo.org/m.json']) {
    await assert.rejects(resolver.resolve(url), /invalid_url/, url);
  }
  for (const host of ['misto', 'metadata', 'seis', 'vazio']) {
    await assert.rejects(resolver.resolve(`https://${host}.exemplo.org/m.json`), /private_address/, host);
  }
  assert.deepEqual(fetched, []);
  const ok = await resolver.resolve('https://publico.exemplo.org/m.json');
  assert.equal(ok.name, 'publico.exemplo.org');
  assert.deepEqual(ok.redirectUris, ['https://app.exemplo.org/cb']);
});

test('documento de metadados com client_id diferente da URL é recusado', async () => {
  const resolver = createClientMetadataResolver({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchDocument: async () => JSON.stringify({ client_id: 'https://outro.exemplo.org/m.json', redirect_uris: ['https://a.exemplo.org/cb'] }),
  });
  await assert.rejects(resolver.resolve('https://publico.exemplo.org/m.json'), /invalid_client_metadata/);
});

const CLAUDE_CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const claudeDocument = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-client-metadata.json'), 'utf8'));
const CHATGPT_CLIENT_ID = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const chatgptDocument = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'chatgpt-client-metadata.json'), 'utf8'));
const resolverFor = doc => createClientMetadataResolver({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  fetchDocument: async () => JSON.stringify(doc),
});

test('documento real do Claude: tipo de concessão extra é ignorado, não recusa o cliente', async () => {
  const client = await resolverFor(claudeDocument()).resolve(CLAUDE_CLIENT_ID);
  assert.equal(client.id, CLAUDE_CLIENT_ID);
  assert.equal(client.name, 'Claude');
  assert.deepEqual(client.redirectUris, [CLAUDE_REDIRECT]);
});

test('documento real do ChatGPT: lista de métodos com none vence a preferência legada private_key_jwt', async () => {
  const client = await resolverFor(chatgptDocument()).resolve(CHATGPT_CLIENT_ID);
  assert.equal(client.id, CHATGPT_CLIENT_ID);
  assert.equal(client.name, 'ChatGPT');
  assert.deepEqual(client.redirectUris, [CHATGPT_REDIRECT]);
});

test('CIMD: a lista de métodos governa quando presente; o campo legado vale quando ela falta', async () => {
  const base = { client_id: CHATGPT_CLIENT_ID, redirect_uris: [CHATGPT_REDIRECT], client_name: 'ChatGPT' };
  /** @type {Array<[string, Record<string, any>, boolean]>} */
  const cases = [
    ['legado none', { token_endpoint_auth_method: 'none' }, true],
    ['sem método', {}, true],
    ['lista com none', { token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_method: 'private_key_jwt' }, true],
    ['lista sem none', { token_endpoint_auth_methods_supported: ['private_key_jwt'], token_endpoint_auth_method: 'none' }, false],
    ['lista vazia', { token_endpoint_auth_methods_supported: [] }, false],
    ['lista não é array', { token_endpoint_auth_methods_supported: 'none' }, false],
    ['lista com item inválido', { token_endpoint_auth_methods_supported: ['none', 1] }, false],
  ];
  for (const [name, extra, ok] of cases) {
    const attempt = resolverFor({ ...base, ...extra }).resolve(CHATGPT_CLIENT_ID);
    if (ok) assert.equal((await attempt).name, 'ChatGPT', name);
    else await assert.rejects(attempt, /invalid_client_metadata/, name);
  }
});

test('documento de metadados: exige authorization_code e code, auth none e redirect válido', async () => {
  const base = claudeDocument();
  for (const patch of [
    { grant_types: ['refresh_token'] },
    { response_types: ['token'] },
    { token_endpoint_auth_method: 'client_secret_basic' },
    { redirect_uris: ['http://evil.example/cb'] },
  ]) {
    await assert.rejects(resolverFor({ ...base, ...patch }).resolve(CLAUDE_CLIENT_ID), /invalid_/, JSON.stringify(patch));
  }
  const missing = { ...base, grant_types: undefined, response_types: undefined };
  assert.equal((await resolverFor(missing).resolve(CLAUDE_CLIENT_ID)).name, 'Claude', 'campos ausentes valem o padrão');
});

test('redirect_uri: https ou http só em loopback, sem fragmento', () => {
  assert.equal(validRedirectUri('https://claude.ai/api/mcp/auth_callback'), true);
  assert.equal(validRedirectUri('http://localhost:6274/oauth/callback'), true);
  assert.equal(validRedirectUri('http://exemplo.org/cb'), false);
  assert.equal(validRedirectUri('https://exemplo.org/cb#x'), false);
  assert.equal(validRedirectUri('javascript:alert(1)'), false);
});

// ─── Armazenamento ───────────────────────────────────────────────────────────

/** @param {Omit<Parameters<typeof createMcpStore>[0], 'file'|'db'> & {file?: string}} options */
function mcpStore({ file = path.join(tmp(), 'mcp-oauth.json'), ...options }) {
  return createMcpStore({ file, db: dbFor(file), ...options });
}

test('armazenamento: só hashes no disco, código expira em 60 s, acesso em 1 h e refresh em 60 dias', () => {
  let now = Date.parse('2026-06-12T12:00:00Z');
  const file = path.join(tmp(), 'mcp-oauth.json');
  const store = mcpStore({ file, epoch: () => 'e1', now: () => now });
  const client = store.saveClient({ name: 'Claude', redirectUris: ['https://claude.ai/cb'], kind: 'dcr' });
  const code = store.createCode({ clientId: client.id, redirectUri: 'https://claude.ai/cb', challenge: 'c', resource: 'r' });
  now += CODE_TTL_MS + 1;
  assert.equal(store.consumeCode(code), null);
  const tokens = store.issueTokens({ clientId: client.id, resource: 'r' });
  const disk = JSON.stringify(stored('mcp-oauth', dbFor(file)));
  assert.doesNotMatch(disk, new RegExp(tokens.access_token));
  assert.doesNotMatch(disk, new RegExp(tokens.refresh_token));
  assert.equal(fs.statSync(dbFor(file).name).mode & 0o777, 0o600);
  assert.ok(store.validateAccess(tokens.access_token, 'r'));
  assert.equal(store.validateAccess(tokens.access_token, 'outro'), null, 'audiência errada');
  now += ACCESS_TTL_MS + 1;
  assert.equal(store.validateAccess(tokens.access_token, 'r'), null);
  const next = store.refreshTokens({ refreshToken: tokens.refresh_token, clientId: client.id, resource: 'r' });
  assert.ok(next.tokens);
  now += REFRESH_TTL_MS + 1;
  assert.equal(store.refreshTokens({ refreshToken: next.tokens.refresh_token, clientId: client.id, resource: 'r' }).error, 'invalid_grant');
});

test('armazenamento: cliente nunca autorizado sai depois de um dia', () => {
  let now = 0;
  const store = mcpStore({ epoch: () => 'e', now: () => now });
  const idle = store.saveClient({ name: 'A', redirectUris: ['https://a.exemplo.org/cb'], kind: 'dcr' });
  now += 25 * 60 * 60 * 1000;
  store.saveClient({ name: 'B', redirectUris: ['https://b.exemplo.org/cb'], kind: 'dcr' });
  assert.equal(store.getClient(idle.id), null);
});

test('armazenamento: revogar o cliente invalida o código de autorização pendente dele', () => {
  const store = mcpStore({ epoch: () => 'e', now: () => 0 });
  const client = store.saveClient({ name: 'Claude', redirectUris: ['https://claude.ai/cb'], kind: 'dcr' });
  const other = store.saveClient({ name: 'ChatGPT', redirectUris: ['https://chatgpt.com/cb'], kind: 'dcr' });
  store.issueTokens({ clientId: client.id, resource: 'r' });
  const input = { redirectUri: 'https://claude.ai/cb', challenge: 'c', resource: 'r' };
  const pending = store.createCode({ clientId: client.id, ...input });
  const untouched = store.createCode({ clientId: other.id, redirectUri: 'https://chatgpt.com/cb', challenge: 'c', resource: 'r' });
  assert.equal(store.revokeClient(client.id), true);
  assert.equal(store.consumeCode(pending), null, 'código pendente não pode renovar o acesso');
  assert.equal(store.consumeCode(untouched)?.clientId, other.id, 'código de outro cliente continua valendo');
});

test('armazenamento: revogar cliente sem autorização ainda descarta o código pendente', () => {
  const store = mcpStore({ epoch: () => 'e', now: () => 0 });
  const client = store.saveClient({ name: 'Claude', redirectUris: ['https://claude.ai/cb'], kind: 'dcr' });
  const pending = store.createCode({ clientId: client.id, redirectUri: 'https://claude.ai/cb', challenge: 'c', resource: 'r' });
  assert.equal(store.revokeClient(client.id), true);
  assert.equal(store.consumeCode(pending), null);
  assert.equal(store.revokeClient(client.id), false, 'nada mais a revogar');
});

// ─── Registro de acessos ─────────────────────────────────────────────────────

test('balde de tokens aceita rajada, repõe por minuto e informa o Retry-After', () => {
  let now = 0;
  const limiter = createTokenBucketLimiter({ burst: 30, refillPerMin: 60, now: () => now });
  for (let i = 0; i < 30; i++) assert.equal(limiter.hit('a').ok, true);
  const blocked = limiter.hit('a');
  assert.deepEqual(blocked, { ok: false, retryAfter: 1 });
  assert.equal(limiter.hit('b').ok, true, 'chave independente');
  now += 1000;
  assert.equal(limiter.hit('a').ok, true, 'repõe uma chamada por segundo');
  assert.equal(limiter.hit('a').ok, false);
  now += 30_000;
  for (let i = 0; i < 30; i++) assert.equal(limiter.hit('a').ok, true, 'rajada reposta');
  assert.equal(limiter.hit('a').ok, false);
});

test('registro de acessos poda por idade e por teto e lê as últimas N entradas', () => {
  let now = Date.parse('2026-06-12T12:00:00Z');
  const file = path.join(tmp(), 'mcp-acessos.log');
  const db = dbFor(file);
  const log = createAccessLog({ file, db, now: () => now, maxRows: 3 });
  log.record({ client: 'c1', clientName: 'Claude\nX', tool: 'agregar', ok: true, ms: 12.4 });
  now += 31 * 24 * 60 * 60 * 1000;
  log.record({ client: 'c1', tool: 'insights', ok: false, ms: 3, reason: 'rate_limited' });
  assert.deepEqual(log.tail(5).map(entry => entry.tool), ['insights'], 'fora da idade foi podado');
  assert.equal(log.tail(5)[0].reason, 'rate_limited');
  for (const tool of ['holerite', 'dashboard', 'contas', 'transacoes']) {
    now += 1000;
    log.record({ client: 'c1', tool, ok: true, ms: 1 });
  }
  const restantes = db.prepare('SELECT ferramenta FROM mcp_acessos ORDER BY id').all().map(row => row.ferramenta);
  assert.deepEqual(restantes, ['dashboard', 'contas', 'transacoes'], 'teto de linhas');
  assert.equal(log.tail(2)[0].tool, 'transacoes');
  assert.equal(log.tail(2)[1].tool, 'contas');
});

test('recusa por limite grava nas colunas existentes e lê reason rate_limited sem coluna nova', () => {
  const now = Date.parse('2026-06-12T12:00:00Z');
  const file = path.join(tmp(), 'mcp-acessos.log');
  const db = dbFor(file);
  const log = createAccessLog({ file, db, now: () => now });
  log.record({ client: 'c1', clientName: 'Claude', tool: 'agregar', ok: false, ms: 0, reason: 'rate_limited' });
  log.record({ client: 'c1', clientName: 'Claude', tool: '', ok: false, ms: 0, reason: 'rate_limited' });
  const colunas = db.prepare('PRAGMA table_info(mcp_acessos)').all().map(row => row.name);
  assert.ok(!colunas.includes('motivo'), 'esquema original preservado');
  assert.deepEqual(db.prepare('SELECT ferramenta, ok, duracao_ms FROM mcp_acessos ORDER BY id').all(),
    [{ ferramenta: 'rate_limited:agregar', ok: 0, duracao_ms: 0 },
      { ferramenta: 'rate_limited', ok: 0, duracao_ms: 0 }]);
  const entries = log.tail(5);
  assert.deepEqual(entries.map(entry => [entry.tool, entry.ok, entry.reason]),
    [['', false, 'rate_limited'], ['agregar', false, 'rate_limited']]);
});

test('log legado é importado uma vez e não volta por cima do banco', () => {
  const file = path.join(tmp(), 'mcp-acessos.log');
  fs.writeFileSync(file, [
    JSON.stringify({ at: '2026-06-10T10:00:00.000Z', client: 'c1', tool: 'agregar', ok: true, ms: 2 }),
    JSON.stringify({ at: '2026-06-11T10:00:00.000Z', client: 'c1', clientName: 'Claude', tool: 'insights', ok: false, ms: 3 }),
  ].join('\n') + '\n', { mode: 0o600 });
  const db = dbFor(file);
  const log = createAccessLog({ file, db, now: () => Date.parse('2026-06-12T12:00:00Z') });
  assert.deepEqual(log.tail(5).map(entry => entry.tool), ['insights', 'agregar']);
  fs.appendFileSync(file, JSON.stringify({ at: '2026-06-12T10:00:00.000Z', client: 'c1', tool: 'legado-novo', ok: true, ms: 1 }) + '\n');
  assert.deepEqual(log.tail(5).map(entry => entry.tool), ['insights', 'agregar'], 'já importado');
});

// ─── Configuração ────────────────────────────────────────────────────────────

test('configuração: liga só com URL pública https sem caminho e nunca no demo', () => {
  const { writeParameters } = require('./_setup.js');
  const config = require('../config/config.js');
  const { validateParameters } = require('../config/config-schema.js');
  const enabledWith = publicUrl => {
    writeParameters({ frontend: { publicUrl }, mcp: { enabled: true } });
    return config.mcp.enabled;
  };
  assert.equal(enabledWith('https://financas.exemplo.com'), true);
  assert.equal(enabledWith('http://financas.exemplo.com'), false);
  assert.equal(enabledWith('https://exemplo.com/actualplus'), false);
  const issues = validateParameters({ frontend: { publicUrl: 'http://x.exemplo.com' }, mcp: { enabled: true } });
  assert.ok(issues.some(item => item.path === 'mcp.enabled' && item.code === 'config.validation.mcpPublicUrl'));
  writeParameters({});
  assert.equal(config.mcp.enabled, false, 'padrão desligado');
  process.env.ACTUALPLUS_DEMO = '1';
  try { assert.equal(enabledWith('https://financas.exemplo.com'), false); } finally { delete process.env.ACTUALPLUS_DEMO; }
});

test('configuração: URL pública própria do conector não muda a URL do app nem os e-mails', () => {
  const { writeParameters } = require('./_setup.js');
  const config = require('../config/config.js');
  const { validateParameters } = require('../config/config-schema.js');
  const APP = 'https://app.exemplo.com';
  const CONNECTOR = 'https://mcp.exemplo.com';

  writeParameters({ frontend: { publicUrl: APP }, mcp: { enabled: true, publicUrl: CONNECTOR } });
  assert.equal(config.mcp.enabled, true);
  assert.equal(config.mcp.publicUrl, CONNECTOR);
  assert.equal(config.frontend.publicUrl, APP);
  assert.equal(config.email.publicUrl, APP, 'os links dos e-mails continuam com a URL do app');

  // A URL do app pode até não servir ao OAuth: o conector usa a própria.
  writeParameters({ frontend: { publicUrl: 'http://app.exemplo.com' }, mcp: { enabled: true, publicUrl: CONNECTOR } });
  assert.equal(config.mcp.enabled, true);
  assert.equal(config.email.publicUrl, 'http://app.exemplo.com');

  // Sem https (ou com caminho), a URL do conector impede de ligar e o erro
  // aponta o campo que precisa de conserto.
  const issues = validateParameters({ frontend: { publicUrl: APP }, mcp: { enabled: true, publicUrl: 'http://mcp.exemplo.com' } });
  assert.ok(issues.some(item => item.path === 'mcp.publicUrl' && item.code === 'config.validation.mcpPublicUrl'));
  assert.equal(issues.some(item => item.path === 'mcp.enabled'), false);
  const comCaminho = validateParameters({ frontend: { publicUrl: APP }, mcp: { enabled: true, publicUrl: `${CONNECTOR}/mcp` } });
  assert.ok(comCaminho.some(item => item.path === 'mcp.publicUrl' && item.code === 'config.validation.mcpPublicUrl'));

  writeParameters({ frontend: { publicUrl: APP }, mcp: { enabled: true, publicUrl: 'http://mcp.exemplo.com' } });
  assert.equal(config.mcp.enabled, false, 'URL própria sem https não liga, mesmo com a do app válida');

  writeParameters({});
});

test('código de autorização não vale depois da troca de senha', () => {
  let epoch = 'e1';
  const store = mcpStore({ epoch: () => epoch });
  const client = store.saveClient({ name: 'Claude', redirectUris: ['https://claude.ai/cb'], kind: 'dcr' });
  const input = { clientId: client.id, redirectUri: 'https://claude.ai/cb', challenge: 'c', resource: 'r' };
  epoch = 'e1';
  const stale = store.createCode(input);
  epoch = 'e2';
  assert.equal(store.consumeCode(stale), null);
  const fresh = store.createCode(input);
  assert.equal(store.consumeCode(fresh)?.resource, 'r');
});
