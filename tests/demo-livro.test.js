'use strict';
// Livro do demo vivo: os módulos das capturas deslocados para hoje e os
// parâmetros que o semeador grava. Nada aqui toca no servidor do Actual.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.ACTUALPLUS_TEST = '1';
process.env.ACTUALPLUS_CACHE_DIR = path.join(require('node:os').tmpdir(), `demo-livro-${process.pid}`);

const { buildBook, shiftPayslips, netWorthHistory, payeeNames } = require('../tools/demo/livro.js');
const { demoParameters, schemaDefaults } = require('../tools/demo/parametros.js');
const { validateParameters } = require('../config/config-schema.js');
const catalog = require('../tools/screenshots/demo/catalog.js');

const BOOK = buildBook('2026-11-15');

test('o livro cobre 12 meses fechados e o mês corrente, sem lançamento futuro', () => {
  assert.equal(BOOK.plan.asOf, '2026-11-12');
  assert.ok(BOOK.entries.length > 900, `poucos lançamentos: ${BOOK.entries.length}`);
  assert.ok(BOOK.entries.every(e => e.date <= BOOK.plan.asOf));
  const months = new Set(BOOK.entries.map(e => e.date.slice(0, 7)));
  // 12 meses fechados, o mês corrente e o mês do saldo de abertura.
  assert.equal(months.size, 14, '12 meses fechados + o mês corrente + a abertura');
  assert.ok(months.has('2026-11'), 'mês corrente ausente');
  assert.equal(BOOK.entries.at(-1).date.slice(0, 7), '2026-11');
});

test('os valores são os mesmos das capturas: só as datas mudam', () => {
  const anchor = buildBook('2026-06-12');
  assert.equal(BOOK.entries.length, anchor.entries.length);
  const total = list => list.reduce((s, e) => s + e.amount, 0);
  assert.equal(total(BOOK.entries), total(anchor.entries));
  // Os ids continuam os da âncora — o semeador só traduz conta/categoria.
  assert.deepEqual(BOOK.entries.map(e => e.id).sort(), anchor.entries.map(e => e.id).sort());
});

test('âncora no mês corrente não muda nada', () => {
  const same = buildBook('2026-06-12');
  assert.equal(same.plan.delta, 0);
  assert.deepEqual(same.entries.slice(0, 3).map(e => e.date), buildBook('2026-06-12').entries.slice(0, 3).map(e => e.date));
  assert.ok(same.entries.every(e => e.date <= '2026-06-12'));
});

test('salário e fatura continuam em dia útil e a fatura fecha no dia 28', () => {
  const salarios = BOOK.entries.filter(e => e.category === 'c_salario');
  assert.ok(salarios.length > 10);
  for (const e of salarios) {
    const weekday = new Date(`${e.date}T12:00:00Z`).getUTCDay();
    assert.ok(![0, 6].includes(weekday), `salário em fim de semana: ${e.date}`);
  }
  const faturas = BOOK.entries.filter(e => e.id.startsWith('fatura-'));
  assert.ok(faturas.length >= 10);
  for (const e of faturas) {
    const day = Number(e.date.slice(8));
    assert.ok(day <= 7, `fatura fora do começo do mês: ${e.date}`);
  }
});

test('agendamentos, orçamento e holerites deslocam junto', () => {
  assert.equal(BOOK.schedules.length, 34);
  // Dia útil recuado para a sexta pode cair no fim do mês anterior, como o
  // `businessDay` do livro faz com salário no dia 1º.
  assert.ok(BOOK.schedules.every(s => s.rule.start >= '2025-10-31'));
  assert.equal(BOOK.schedules.find(s => s.id === 'credito').rule.endDate, '2027-05-31');
  assert.equal(BOOK.schedules.find(s => s.id === 'financ').rule.endDate, '2057-12-10');
  assert.equal(Object.keys(BOOK.budgets)[0], '2025-11');
  assert.equal(Object.keys(BOOK.budgets).at(-1), '2027-05');
  const slip = BOOK.payslips.holerites['2026-10:mensal'];
  assert.ok(slip, 'holerite da competência deslocada');
  assert.equal(slip.disponibilidade, '2026-11-05');
  assert.equal(slip.saldoFgts > 0, true);
});

test('o deslocamento dos holerites não altera os valores das rubricas', () => {
  const doc = {
    schemaVersion: 2, naturezas: {}, bancos: { 999: { conta: 'aurora' } },
    holerites: {
      '2026-05:mensal': {
        competencia: '2026-05', tipo: 'mensal', disponibilidade: '2026-06-05',
        liquido: 770477, rubricas: [{ codigo: '0001', valor: 915000, tipo: 'vencimento' }],
        periodoFruicao: null, saldoFgts: 100,
      },
    },
  };
  const shifted = shiftPayslips(doc, 5);
  const out = shifted.holerites['2026-10:mensal'];
  assert.equal(out.disponibilidade, '2026-11-05');
  assert.equal(out.liquido, 770477);
  assert.deepEqual(out.rubricas, doc.holerites['2026-05:mensal'].rubricas);
});

test('histórico de patrimônio cobre os meses do livro, com as contas do catálogo', () => {
  const months = Object.keys(BOOK.netWorthHistory);
  assert.equal(months[0], '2025-11');
  assert.equal(months.at(-1), '2026-11');
  const names = Object.keys(BOOK.netWorthHistory['2026-11'].balances);
  assert.deepEqual(names, catalog.ACCOUNTS.map(a => String(a[1])));
  assert.ok(BOOK.netWorthHistory['2026-11'].balances['Apartamento'] > 0);
});

test('favorecidos do livro saem ordenados e sem repetição', () => {
  const names = payeeNames(BOOK.entries, BOOK.schedules);
  assert.deepEqual(names, [...new Set(names)].sort());
  assert.ok(names.includes('Padaria Central'));
  assert.ok(names.includes('Colégio Horizonte'));
});

test('os parâmetros do demo passam na validação e nascem sem integração externa', () => {
  const accountIds = Object.fromEntries(catalog.ACCOUNTS.map(([id]) => [String(id), `real-${id}`]));
  const parameters = demoParameters({
    serverUrl: 'http://actual:5006', password: 'actualplus',
    budgetId: 'grupo-do-demo', budgetName: 'Demonstração', accountIds,
  });
  assert.deepEqual(validateParameters(parameters), []);
  assert.equal(parameters.actual.serverUrl, 'http://actual:5006');
  assert.equal(parameters.actual.budgetId, 'grupo-do-demo');
  assert.deepEqual(parameters.contas.map(c => c.id), catalog.ACCOUNTS.map(([id]) => `real-${id}`));
  assert.equal(parameters.llm.anthropic.apiKey, '');
  assert.equal(parameters.email.smtpHost, '');
  assert.equal(parameters.pluggy.clientId, '');
  assert.equal(parameters.webpush.enable, false);
  assert.deepEqual(parameters.daemon.syncWindows, [7, 13, 19, 22]);
  assert.deepEqual(parameters.daemon.lightSyncWindows, []);
  assert.equal(parameters.localization.locale, 'pt-BR');
});

test('os defaults do schema cobrem o arquivo inteiro', () => {
  const defaults = schemaDefaults();
  // O JSON do demo não pode depender de nenhuma variável além das do compose;
  // `contas` é lista sem default de linha e o semeador a preenche com os ids
  // reais do orçamento.
  for (const path of ['actual', 'categorias', 'plano', 'daemon', 'frontend', 'llm', 'email', 'pluggy', 'webpush']) {
    assert.ok(path in defaults, `default ausente: ${path}`);
  }
  assert.ok(!('contas' in defaults));
});

test('netWorthHistory fecha o mês corrente no dia do livro', () => {
  const entries = [];
  const history = netWorthHistory(entries, BOOK.plan);
  assert.deepEqual(Object.keys(history).at(-1), '2026-11');
  assert.equal(history['2026-11'].balances['Banco Aurora'], 0);
});
