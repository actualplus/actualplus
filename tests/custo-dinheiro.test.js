'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { readMoneyCost } = require('../actual/custo-dinheiro.js');
const Fmt = require('../lib/format-shared.js');

const NOW = new Date('2026-09-14T12:00:00');

/** Payload no formato REAL do bank sync (fixture sintético, 14/09/2026): `paymentData.*`
 * achatado com chave pontuada, `transactionAmount` aninhado. Documento zerado.
 * @param {string} category @param {string} description @param {number} reais */
function payload(category, description, reais) {
  return JSON.stringify({
    description, descriptionRaw: description, currencyCode: 'BRL', category,
    status: 'POSTED', type: 'DEBIT', operationType: 'OUTROS', order: 0, booked: true,
    date: '2026-09-01', payeeName: '', notes: description,
    transactionAmount: { amount: reais, currency: 'BRL' }, cleared: true, amount: reais,
    imported_payee: '', 'paymentData.payer.documentNumber.type': 'CPF',
    'paymentData.payer.documentNumber.value': '00000000000', 'paymentData.paymentMethod': 'OTHER',
  });
}

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT,
      description TEXT, notes TEXT, imported_description TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, parent_id TEXT, transferred_id TEXT,
      raw_synced_data TEXT, financial_id TEXT);
    INSERT INTO accounts (id, name, offbudget, tombstone) VALUES
      ('cef', 'Conta Corrente A', 0, 0), ('mp', 'Conta Digital', 0, 0), ('wise', 'Wise USD', 0, 0),
      ('invest', 'Investimentos', 1, 0), ('closed', 'Banco antigo', 0, 1),
      ('loan', 'Empréstimo A (renomeado)', 1, 0), ('credora', 'Empréstimo B', 1, 0),
      ('wallet', 'Carteira', 0, 0), ('gone', 'Conta apagada', 1, 1);
  `);
  const insert = db.prepare(`INSERT INTO transactions (id, date, amount, acct, description, notes,
    imported_description, tombstone, isParent, isChild, parent_id, transferred_id, raw_synced_data, financial_id)
    VALUES (@id, @date, @amount, @acct, @description, @notes, @imported_description, @tombstone,
    @isParent, @isChild, @parent_id, @transferred_id, @raw_synced_data, @financial_id)`);
  const add = row => insert.run({ date: 20260901, amount: -10000, acct: 'cef', description: null,
    notes: null, imported_description: null, tombstone: 0, isParent: 0, isChild: 0, parent_id: null,
    transferred_id: null, raw_synced_data: null, financial_id: null, ...row });

  /** Parcela em split: pai + Capital (transferência para `target`) + Juros. */
  const installment = ({ id, date = 20260828, capital = -50000, interest = -15000, target = 'loan',
    capitals = 1, interestRaw = null }) => {
    add({ id, date, amount: capital * capitals + interest, acct: 'mp', isParent: 1 });
    for (let i = 0; i < capitals; i++) {
      add({ id: `${id}-cap${i}`, date, amount: capital, acct: 'mp', isChild: 1, parent_id: id,
        transferred_id: `${id}-in${i}`, notes: 'Capital' });
      add({ id: `${id}-in${i}`, date, amount: -capital, acct: target, transferred_id: `${id}-cap${i}` });
    }
    add({ id: `${id}-juros`, date, amount: interest, acct: 'mp', isChild: 1, parent_id: id,
      notes: 'Juros', raw_synced_data: interestRaw });
  };
  const ab = { contas: [
    { id: 'loan', papel: 'emprestimo' }, { id: 'credora', papel: 'emprestimo' },
    { id: 'gone', papel: 'emprestimo' }, { id: 'cef', papel: 'corrente' },
  ] };
  return { db, add, installment, ab };
}

/** @param {ReturnType<typeof readMoneyCost>} result */
const byComponent = result => Object.fromEntries(result.components.map(c => [c.id, c.total]));

test('categoria da Pluggy entra por igualdade exata; Taxes e prefixo não entram', t => {
  const { db, add, ab } = fixture(t);
  add({ id: 'juros', amount: -82000, raw_synced_data: payload('Interests charged', 'COBRANCA DE JUROS', -820.00) });
  add({ id: 'mora', amount: -4200, raw_synced_data: payload('Late payment and overdraft costs', 'DEB JUROS DE MORA', -42.00) });
  add({ id: 'iof', amount: -9800, raw_synced_data: payload('Tax on financial operations', 'DEBITO DE IOF', -98.00) });
  add({ id: 'tarifa', amount: -2995, raw_synced_data: payload('Account fees', 'TARIFA PACOTE', -29.95) });
  add({ id: 'tarifa-atm', amount: -370,
    raw_synced_data: payload('Wire transfer fees and ATM fees', 'TARIFA SAQUE TERMINAL', -3.70) });
  add({ id: 'iptu', amount: -320000, raw_synced_data: payload('Taxes', 'PGTO TRIBUTO', -3200.00) });
  add({ id: 'prefixo', amount: -1000, raw_synced_data: payload('Interests charged - reversal', 'X', -10) });
  add({ id: 'sem-categoria', amount: -1000, raw_synced_data: payload('', 'Interests charged', -10) });
  add({ id: 'corrompido', amount: -1000, raw_synced_data: '{"category":"Interests charged"' });
  add({ id: 'manual', amount: -1000, notes: 'COBRANCA DE JUROS' });

  const result = readMoneyCost(db, NOW, ab);
  assert.deepEqual(byComponent(result),
    { jurosConta: 86200, jurosEmprestimo: 0, correcao: 0, iof: 9800, seguros: 0, tarifas: 2995 + 370 });
  assert.deepEqual(result.transactions.map(r => r.id).sort(), ['iof', 'juros', 'mora', 'tarifa', 'tarifa-atm']);
  assert.equal(result.total, 86200 + 9800 + 2995 + 370);
});

test('juros de empréstimo saem da estrutura do split, só para conta papel emprestimo por ID', t => {
  const { db, installment, ab } = fixture(t);
  installment({ id: 'parcela' });
  installment({ id: 'carteira', target: 'wallet', interest: -80000 });
  // 29/06/2026 em fixture sintético: um pagamento quitou três parcelas — três Capitais no
  // mesmo split. Um JOIN sem DISTINCT contava cada Juros três vezes.
  installment({ id: 'tres', date: 20260629, capitals: 3, interest: -46863 });

  const result = readMoneyCost(db, NOW, ab);
  assert.equal(byComponent(result).jurosEmprestimo, 15000 + 46863);
  assert.deepEqual(result.transactions.map(r => r.id).sort(), ['parcela-juros', 'tres-juros']);
  assert.equal(result.transactions[0].description, 'Juros');
  assert.deepEqual(result.loansWithoutSplit, ['Empréstimo B'],
    'conta de empréstimo sem juros separado é declarada; conta apagada não aparece');
});

test('Juros com payload da Pluggy conta uma vez, como juros de empréstimo', t => {
  const { db, installment, ab } = fixture(t);
  installment({ id: 'dup', interestRaw: payload('Interests charged', 'JUROS PARCELA', -150.00) });
  const result = readMoneyCost(db, NOW, ab);
  assert.equal(result.transactions.length, 1);
  assert.deepEqual(byComponent(result),
    { jurosConta: 0, jurosEmprestimo: 15000, correcao: 0, iof: 0, seguros: 0, tarifas: 0 });
});

test('perímetro: só saída em conta BRL viva do orçamento, sem pai de split nem apagada', t => {
  const { db, add, ab } = fixture(t);
  const raw = payload('Interests charged', 'COBRANCA DE JUROS', -100);
  add({ id: 'ok', raw_synced_data: raw });
  for (const [id, props] of Object.entries({
    usd: { acct: 'wise' }, offbudget: { acct: 'invest' }, contaApagada: { acct: 'closed' },
    apagada: { tombstone: 1 }, pai: { isParent: 1 }, estorno: { amount: 10000 },
    transferencia: { transferred_id: 'x' },
  })) add({ id, raw_synced_data: raw, ...props });
  assert.deepEqual(readMoneyCost(db, NOW, ab).transactions.map(r => r.id), ['ok']);
});

test('janela de 365 dias termina hoje; futuro e o 366º dia ficam fora', t => {
  const { db, add, ab } = fixture(t);
  const raw = payload('Tax on financial operations', 'DEBITO DE IOF', -1);
  add({ id: 'hoje', date: 20260914, amount: -100, raw_synced_data: raw });
  add({ id: 'primeiro-dia', date: 20250915, amount: -100, raw_synced_data: raw });
  add({ id: 'dia-366', date: 20250914, amount: -100, raw_synced_data: raw });
  add({ id: 'amanha', date: 20260915, amount: -100, raw_synced_data: raw });
  const result = readMoneyCost(db, NOW, ab);
  assert.deepEqual(result.transactions.map(r => r.id), ['hoje', 'primeiro-dia']);
  assert.equal(result.windowStart, '2025-09-15');
  assert.equal(result.asOf, '2026-09-14');
  assert.ok(Date.parse(result.nextRefreshAt) > NOW.getTime());
});

test('sem conta de empréstimo configurada e sem lançamento: zero honesto, nada inventado', t => {
  const { db } = fixture(t);
  const result = readMoneyCost(db, NOW, { contas: [] });
  assert.equal(result.total, 0);
  assert.deepEqual(result.transactions, []);
  assert.deepEqual(result.loansWithoutSplit, []);
  assert.deepEqual(result.components.map(c => c.label),
    ['Juros de cheque especial e atraso', 'Juros de empréstimo', 'Correção monetária de empréstimo', 'IOF',
      'Seguro e taxas de empréstimo', 'Tarifas']);
});

// Regra C: a CREDORA é consignado — o salário chega líquido e nenhum lançamento traz os
// encargos; eles vêm do extrato.
const fs = require('node:fs');
const path = require('node:path');
const contract = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'contratos', name), 'utf8'));

/** Prestação mínima para um contrato montado no teste; o que importa é o campo lido pela regra. */
const installment = (vencimento, pagamento, fields) => ({
  vencimento, pagamento, saldoAnterior: null, juros: null, correcao: null, iof: null,
  seguro: null, taxas: null, mora: null, amortizacao: null, amortizacaoJuros: null,
  fgts: null, prestacao: 0, saldoApos: null, ...fields,
});
/** @param {string} numero @param {ReturnType<typeof installment>[]} prestacoes */
const contractDoc = (numero, prestacoes) => ({
  schemaVersion: 1,
  contas: { credora: {
    contrato: {
      instituicao: 'Banco', numero, amortizacao: 'SAC', indexador: null, juros: null,
      prestacao: null, prazoRemanescente: null, desconto: /** @type {'conta'} */ ('conta'),
      extratoEm: '2026-09-16',
    },
    prestacoes,
  } },
});

test('extrato: encargos das prestações pagas entram por componente; a vencer e sem juros não', t => {
  const { db, ab } = fixture(t);
  const docs = { schemaVersion: 1, contas: {
    credora: contract('credora-exemplo.json'), loan: contract('banco-exemplo.json'),
  } };
  const result = readMoneyCost(db, NOW, ab, docs);
  assert.deepEqual(byComponent(result), {
    jurosConta: 0, jurosEmprestimo: 1600000, correcao: 900000, iof: 300000, seguros: 150000, tarifas: 0,
  });
  assert.equal(result.total, 2950000);
  assert.deepEqual(result.transactions.map(r => r.id).sort(), [
    'extrato:credora:CONTRATO-TESTE-CREDORA:2026-08-25:correcao',
    'extrato:credora:CONTRATO-TESTE-CREDORA:2026-08-25:iof',
    'extrato:credora:CONTRATO-TESTE-CREDORA:2026-08-25:juros',
    'extrato:credora:CONTRATO-TESTE-CREDORA:2026-08-25:taxas',
  ]);
  assert.equal(result.transactions[0].account, 'Empréstimo B');
  assert.equal(result.transactions[0].date, '2026-08-25');
  assert.equal(result.transactions[0].competencia, '2026-08', 'competência estruturada para o modelo traduzir');
  assert.equal(result.transactions[0].origem, 'extrato');
  assert.equal(result.transactions[0].description, 'Prestação 08/2026 · extrato');
  assert.deepEqual(result.installmentsWithoutCostDetails[0], {
    competencia: '2025-10', origem: 'extrato', account: 'Empréstimo A (renomeado)',
  });
  // O banco de exemplo não traz juros por prestação paga: cada prestação paga é avisada.
  assert.deepEqual(result.loansWithoutSplit, []);
  assert.equal(result.installmentsWithoutCost.length, 12);
  assert.equal(result.installmentsWithoutCost[0],
    'Prestação 10/2025 · extrato · Empréstimo A (renomeado)');
});

test('extrato: prestação sem juros não conta, nem a amortização do razão vira encargo', t => {
  const { db, add } = fixture(t);
  const ab = { contas: [{ id: 'credora', papel: 'emprestimo' }] };
  // O pagamento do contrato aparece no razão da conta da dívida no mês do pagamento,
  // mas não é lido: sem juros registrados, a prestação fica fora e é avisada.
  add({ id: 'amort', acct: 'credora', date: 20260810, amount: 40000, notes: 'Pagamento' });
  const docs = contractDoc('CONTRATO-SEM-JUROS', [
    installment('2026-08-25', '2026-08-25', {
      seguro: 10000, taxas: 2000, mora: 500, prestacao: 100000,
    }),
  ]);
  const result = readMoneyCost(db, NOW, ab, docs);
  assert.equal(result.total, 0, 'prestação sem juros registrados não é estimada');
  assert.deepEqual(result.transactions, []);
  assert.deepEqual(result.installmentsWithoutCost,
    ['Prestação 08/2026 · extrato · Empréstimo B']);
  assert.deepEqual(result.loansWithoutSplit, []);
});

test('extrato: aviso de cobertura é por prestação — só as pagas sem juros registrados', t => {
  const { db, add, ab } = fixture(t);
  add({ id: 'amort-misto', acct: 'credora', date: 20260810, amount: 40000, notes: 'Pagamento' });
  const docs = contractDoc('CONTRATO-MISTO', [
    installment('2026-08-05', '2026-08-05', {
      juros: 100000, seguro: 20000, taxas: 3000, amortizacao: 50000, prestacao: 173000,
    }),
    installment('2026-08-25', '2026-08-25', {
      seguro: 10000, taxas: 2000, mora: 500, prestacao: 100000,
    }),
  ]);
  const result = readMoneyCost(db, NOW, ab, docs);
  const totals = byComponent(result);
  assert.equal(totals.jurosEmprestimo, 100000, 'prestação com juros segue como hoje');
  assert.equal(totals.seguros, 23000, 'seguro e taxas só da prestação com juros');
  assert.equal(totals.jurosConta, 0, 'mora da prestação sem juros não é derivada');
  assert.equal(result.total, 123000);
  assert.deepEqual(result.transactions.map(r => r.id).sort(), [
    'extrato:credora:CONTRATO-MISTO:2026-08-05:juros',
    'extrato:credora:CONTRATO-MISTO:2026-08-05:seguro',
    'extrato:credora:CONTRATO-MISTO:2026-08-05:taxas',
  ]);
  assert.deepEqual(result.installmentsWithoutCost,
    ['Prestação 08/2026 · extrato · Empréstimo B'], 'só a prestação sem juros é avisada');
});

test('extrato: prestações do contrato anterior da conta entram na janela, com descrição própria', t => {
  const { db, ab } = fixture(t);
  const credora = { ...contract('credora-exemplo.json'), anteriores: [contract('credora-anterior-exemplo.json')] };
  const result = readMoneyCost(db, NOW, ab, { schemaVersion: 1, contas: { credora } });
  // Agosto do atual + maio, junho e julho do anterior.
  assert.deepEqual(byComponent(result), {
    jurosConta: 0, jurosEmprestimo: 5470000, correcao: 2100000, iof: 1020000, seguros: 570000, tarifas: 0,
  });
  assert.equal(result.total, 9160000);
  const julho = result.transactions.find(r => r.id === 'extrato:credora:CONTRATO-TESTE-CREDORA-ANTERIOR:2026-07-25:juros');
  assert.equal(julho?.description, 'Prestação 07/2026 · contrato anterior');
  assert.equal(julho?.competencia, '2026-07');
  assert.equal(julho?.origem, 'anterior');
  assert.equal(julho?.amount, 1280000);
});

test('extrato: conta cujos juros já vêm do split não conta de novo', t => {
  const { db, installment, ab } = fixture(t);
  installment({ id: 'parcela', target: 'credora' });
  const docs = { schemaVersion: 1, contas: { credora: contract('credora-exemplo.json') } };
  const result = readMoneyCost(db, NOW, ab, docs);
  assert.equal(result.total, 15000);
  assert.ok(result.transactions.every(r => !r.id.startsWith('extrato:')));
});

test('extrato: split em uma competência exclui só a prestação daquele mês', t => {
  const { db, installment: split, ab } = fixture(t);
  // Agosto da conta loan já tem os juros no split; julho não tem split e precisa
  // continuar entrando pelo extrato — a conta não pode ser excluída inteira.
  split({ id: 'parcela-ago', date: 20260828, target: 'loan' });
  const docs = { schemaVersion: 1, contas: { loan: {
    contrato: { instituicao: 'Banco', numero: 'CONTRATO-PARCIAL', amortizacao: 'SAC', indexador: null,
      juros: null, prestacao: null, prazoRemanescente: null, desconto: /** @type {'conta'} */ ('conta'),
      extratoEm: '2026-09-16' },
    prestacoes: [
      installment('2026-08-25', '2026-08-25', { juros: 100000, seguro: 20000, prestacao: 120000 }),
      installment('2026-07-25', '2026-07-25', { juros: 70000, prestacao: 70000 }),
      installment('2026-09-10', '2026-09-10', { seguro: 5000, prestacao: 5000 }),
    ],
  } } };
  const result = readMoneyCost(db, NOW, ab, docs);
  assert.equal(byComponent(result).jurosEmprestimo, 15000 + 70000,
    'agosto vem do split; julho, sem split, continua vindo do extrato');
  assert.deepEqual(result.transactions.map(r => r.id).sort(),
    ['extrato:loan:CONTRATO-PARCIAL:2026-07-25:juros', 'parcela-ago-juros']);
  assert.deepEqual(result.installmentsWithoutCost,
    ['Prestação 09/2026 · extrato · Empréstimo A (renomeado)'],
    'a prestação de setembro, sem juros e sem split, continua avisada');
  assert.deepEqual(result.installmentsWithoutCostDetails,
    [{ competencia: '2026-09', origem: 'extrato', account: 'Empréstimo A (renomeado)' }]);
  assert.deepEqual(result.loansWithoutSplit, ['Empréstimo B'],
    'a conta loan tem contrato; a credora, sem contrato e sem split, continua declarada');
});

test('view do card: lançamentos por mês, detalhe com componente e conta, nota e vazio honesto', () => {
  const { buildMoneyCostView } = require('../web/insights-model.js');
  const { buildMoneyCostFixture } = require('../tools/screenshots/money-cost-fixture.js');
  const payload = buildMoneyCostFixture(new Date('2026-01-10T12:00:00'));
  const view = buildMoneyCostView(payload);
  assert.equal(view.windowLabel, '11/01/2025 a 10/01/2026');
  assert.equal(view.count, payload.transactions.length);
  assert.equal(view.months[0].label, 'Dez/25', 'o mês mais recente primeiro');
  assert.equal(view.months[0].transactions[0].dateLabel, '30/12', 'o ano já está no mês');
  assert.equal(view.months[0].transactions[0].detail, 'Juros de cheque especial e atraso · Conta Corrente A');
  assert.deepEqual(view.months.map(m => [m.label, m.countLabel]), [
    ['Dez/25', '7 lançamentos'], ['Nov/25', '2 lançamentos'], ['Out/25', '1 lançamento'],
    ['Jul/25', '1 lançamento'], ['Jun/25', '1 lançamento'],
  ], 'mês sem lançamento não aparece');
  assert.equal(view.months[0].totalLabel, Fmt.fmtBRL(3151800));
  const monthSum = view.months.reduce((sum, m) => sum + m.transactions.length, 0);
  assert.equal(monthSum, view.count, 'todo lançamento cai em exatamente um mês');
  assert.equal(view.missingNote,
    'Prestação paga sem juros registrados fica fora: Prestação 01/2026 · extrato · Dívida Imóvel.');
  assert.equal(view.coverageLabel, 'custo identificado · 1 lançamento fora',
    'D5: o total não pode ler como custo completo quando algo ficou fora');
  assert.equal(view.empty, false);
  assert.deepEqual(view.components.map(c => c.zero), [false, false, false, false, false, false]);

  const empty = buildMoneyCostView({ asOf: '2026-09-14', windowStart: '2025-09-15', total: 0,
    components: [{ id: 'iof', label: 'IOF', total: 0 }], transactions: [],
    loansWithoutSplit: [], installmentsWithoutCost: [] });
  assert.equal(empty.empty, true);
  assert.equal(empty.missingNote, null);
  assert.equal(empty.coverageLabel, null, 'sem exclusão, sem ressalva');
  assert.equal(empty.components[0].zero, true);
});

test('view do card: meses do mais recente ao mais antigo mesmo com o payload fora de ordem', () => {
  const { buildMoneyCostView } = require('../web/insights-model.js');
  const row = (id, date, amount) => ({ id, date, description: 'Juros', account: 'Conta Corrente A', component: 'iof', amount });
  const view = buildMoneyCostView({ asOf: '2026-01-10', windowStart: '2025-01-11', total: 600,
    components: [{ id: 'iof', label: 'IOF', total: 600 }], loansWithoutSplit: [],
    transactions: [row('a', '2025-12-31', 100), row('b', '2026-01-02', 200), row('c', '2025-12-01', 300)] });
  assert.deepEqual(view.months.map(m => m.key), ['2026-01', '2025-12'], 'a virada do ano não embaralha');
  assert.deepEqual(view.months[1].transactions.map(t => t.id), ['a', 'c']);
  assert.equal(view.months[1].totalLabel, Fmt.fmtBRL(400));
});

test('correção automática lançada no razão da dívida entra como juros de empréstimo', t => {
  const { db, add, ab } = fixture(t);
  add({ id: 'corr1', date: 20260807, amount: -2000, acct: 'credora', financial_id: 'correcao:credora:2026-08-07',
    notes: 'Correção: 2% a.m. sobre R$ 1.000,00, 07/07–07/08' });
  add({ id: 'corr2', date: 20260907, amount: -2040, acct: 'credora', financial_id: 'correcao:credora:2026-09-07' });
  add({ id: 'antiga', date: 20250907, amount: -9999, acct: 'credora', financial_id: 'correcao:credora:2025-09-07' });
  add({ id: 'apagada', date: 20260907, amount: -5000, acct: 'credora', tombstone: 1, financial_id: 'correcao:credora:2026-09-07' });
  add({ id: 'manual', date: 20260907, amount: -7000, acct: 'credora', notes: 'ajuste manual' });
  add({ id: 'outra-conta', date: 20260907, amount: -3000, acct: 'wallet', financial_id: 'correcao:wallet:2026-09-07' });

  const result = readMoneyCost(db, NOW, ab, { schemaVersion: 1, contas: {} });
  assert.equal(byComponent(result).jurosEmprestimo, 2000 + 2040);
  assert.deepEqual(result.transactions.map(r => r.id).sort(), ['corr1', 'corr2']);
  assert.deepEqual(result.loansWithoutSplit, ['Empréstimo A (renomeado)'],
    'conta com correção lançada deixa de ser "sem juros separado"');
});
