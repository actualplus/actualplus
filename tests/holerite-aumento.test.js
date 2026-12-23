'use strict';
// Holerite: aumento do salário base entre dois holerites `mensal` (selo comemorativo). Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salaryRaise, salaryXray } = require('../actual/holerite-raio-x.js');

const rub = (codigo, descricao, valor, tipo = 'vencimento') =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza: tipo === 'vencimento' ? 'provento' : 'outro', saldoDevedor: null });
const slip = (competencia, tipo, rubricas) => ({ competencia, tipo, parcela: null, rubricas, liquido: 100000 });
const docOf = (...slips) => /** @type {any} */ ({ holerites: Object.fromEntries(slips.map(s => [`${s.competencia}:${s.tipo}`, s])) });
const base = (valor, descricao = 'SALARIO BASE', codigo = '0001', referencia = null) =>
  ({ ...rub(codigo, descricao, valor), referencia });

test('aumento: alta de exatamente 0,5% conta, com razão derivada em centavos', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000)]), slip('2026-09', 'mensal', [base(1005000)]));
  assert.deepEqual(salaryRaise(doc, '2026-09'), { from: 1000000, to: 1005000, ratio: 0.005, diff: 5000, previousMonth: '2026-08' });
});

test('aumento: reajuste de 2,89% (abaixo do limiar de recorrências) conta', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000, 'SALARIO BASE', '0001', '31,00')]),
    slip('2026-09', 'mensal', [base(1028866, 'SALARIO BASE', '0001', '30,00')]));
  assert.equal(salaryRaise(doc, '2026-09')?.diff, 28866);
});

test('aumento: 0,4% não conta (centavos da normalização, não reajuste)', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000)]), slip('2026-09', 'mensal', [base(1004000)]));
  assert.equal(salaryRaise(doc, '2026-09'), null);
});

test('aumento: um centavo abaixo de 0,5% não vira 0,5% por arredondamento', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(333300)]), slip('2026-09', 'mensal', [base(334966)]));
  assert.equal(salaryRaise(doc, '2026-09'), null);
  const exact = docOf(slip('2026-08', 'mensal', [base(333300)]), slip('2026-09', 'mensal', [base(334967)]));
  assert.equal(salaryRaise(exact, '2026-09')?.diff, 1667);
});

test('aumento: queda do salário base é null', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000)]), slip('2026-09', 'mensal', [base(900000)]));
  assert.equal(salaryRaise(doc, '2026-09'), null);
});

test('aumento: primeiro holerite é null', () => {
  const doc = docOf(slip('2026-09', 'mensal', [base(1000000)]));
  assert.equal(salaryRaise(doc, '2026-09'), null);
});

test('aumento: sem a rubrica de salário base (em um dos lados) é null', () => {
  const sem = docOf(slip('2026-08', 'mensal', [base(1000000)]), slip('2026-09', 'mensal', [rub('0002', 'GRATIFICACAO', 2000000)]));
  assert.equal(salaryRaise(sem, '2026-09'), null);
  const semAntes = docOf(slip('2026-08', 'mensal', [rub('0002', 'GRATIFICACAO', 1000000)]), slip('2026-09', 'mensal', [base(2000000)]));
  assert.equal(salaryRaise(semAntes, '2026-09'), null);
});

test('aumento: mês com mensal + abono/PLR/férias só olha o salário base do mensal', () => {
  const doc = docOf(
    slip('2026-08', 'mensal', [base(1000000)]),
    slip('2026-09', 'mensal', [base(1000000)]),
    slip('2026-09', 'plr', [base(5000000)]),
    slip('2026-09', 'outro', [rub('0009', 'ABONO', 900000)]),
    slip('2026-09', 'ferias', [base(3000000)]),
  );
  assert.equal(salaryRaise(doc, '2026-09'), null);
  const withRaise = docOf(slip('2026-08', 'mensal', [base(1000000)]), slip('2026-09', 'mensal', [base(1100000)]),
    slip('2026-09', 'outro', [rub('0009', 'ABONO', 900000)]));
  assert.equal(salaryRaise(withRaise, '2026-09')?.diff, 100000);
});

test('aumento: o mensal anterior ignora PLR/férias do mês anterior', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000)]), slip('2026-08', 'plr', [base(9000000)]),
    slip('2026-09', 'mensal', [base(1050000)]));
  assert.equal(salaryRaise(doc, '2026-09')?.from, 1000000);
});

test('aumento: descrição em caixa alta, com acento ou espaços extras é reconhecida; o código não importa', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000, 'Salário  Base', '77')]),
    slip('2026-09', 'mensal', [base(1046300, 'SALÁRIO BASE', '1001')]));
  const raise = salaryRaise(doc, '2026-09');
  assert.equal(raise?.diff, 46300);
  assert.equal(raise?.ratio, 0.0463);
});

test('aumento: descrição parecida (salário base complementar) não conta como salário base', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000, 'SALARIO BASE COMPLEMENTAR')]),
    slip('2026-09', 'mensal', [base(2000000, 'SALARIO BASE COMPLEMENTAR')]));
  assert.equal(salaryRaise(doc, '2026-09'), null);
});

test('aumento: competência anterior faltando compara com o mensal mais recente que existir', () => {
  const doc = docOf(slip('2026-06', 'mensal', [base(1000000)]), slip('2026-09', 'mensal', [base(1100000)]));
  const raise = salaryRaise(doc, '2026-09');
  assert.equal(raise?.previousMonth, '2026-06');
  assert.equal(raise?.ratio, 0.1);
});

test('aumento: mês sem holerite mensal é null, e o raio-x carrega o resultado', () => {
  const doc = docOf(slip('2026-08', 'mensal', [base(1000000)]), slip('2026-09', 'mensal', [base(1050000)]),
    slip('2026-10', 'plr', [base(5000000)]));
  assert.equal(salaryRaise(doc, '2026-10'), null);
  assert.equal(salaryXray(doc, '2026-09')?.raise?.diff, 50000);
  assert.equal(salaryXray(doc, '2026-08')?.raise, null);
});

// ─── mês pago proporcionalmente (férias, admissão, afastamento) ─────────────

const FULL = 500000;

test('aumento: férias no mês anterior não viram aumento no mês seguinte (8 de 30 dias)', () => {
  const doc = docOf(
    slip('2026-03', 'mensal', [base(FULL, 'SALARIO BASE', '0001', '31,00')]),
    slip('2026-04', 'mensal', [base(133333, 'SALARIO BASE', '0001', '8,00')]),
    slip('2026-05', 'mensal', [base(FULL, 'SALARIO BASE', '0001', '31,00')]),
  );
  assert.equal(salaryRaise(doc, '2026-05'), null);
  assert.equal(salaryRaise(doc, '2026-04'), null);
});

test('aumento: admissão no meio do mês anterior não vira aumento no mês seguinte (22 de 30 dias)', () => {
  const doc = docOf(
    slip('2026-06', 'mensal', [base(366667, 'SALARIO BASE', '0001', '22,00')]),
    slip('2026-07', 'mensal', [base(FULL, 'SALARIO BASE', '0001', '31,00')]),
  );
  assert.equal(salaryRaise(doc, '2026-07'), null);
});

test('aumento: mês cheio de 30 dias contra 31 dias, sem reajuste, não tem selo', () => {
  const doc = docOf(
    slip('2026-08', 'mensal', [base(FULL, 'SALARIO BASE', '0001', '31,00')]),
    slip('2026-09', 'mensal', [base(FULL, 'SALARIO BASE', '0001', '30,00')]),
  );
  assert.equal(salaryRaise(doc, '2026-09'), null);
});

test('aumento: alta real continua com selo e os valores exibidos são os de mês cheio', () => {
  const doc = docOf(
    slip('2026-10', 'mensal', [base(FULL, 'SALARIO BASE', '0001', '31,00')]),
    slip('2026-11', 'mensal', [base(523150, 'SALARIO BASE', '0001', '30,00')]),
  );
  assert.deepEqual(salaryRaise(doc, '2026-11'),
    { from: FULL, to: 523150, ratio: 0.0463, diff: 23150, previousMonth: '2026-10' });
});

test('aumento: o mês anterior proporcional entra no tooltip pelo valor de mês cheio', () => {
  const doc = docOf(
    slip('2026-06', 'mensal', [base(366667, 'SALARIO BASE', '0001', '22,00')]),
    slip('2026-07', 'mensal', [base(520000, 'SALARIO BASE', '0001', '31,00')]),
  );
  assert.deepEqual(salaryRaise(doc, '2026-07'),
    { from: FULL, to: 520000, ratio: 0.04, diff: 20000, previousMonth: '2026-06' });
});

test('aumento: referência que não é número de dias não é normalizada', () => {
  const doc = docOf(
    slip('2026-08', 'mensal', [base(1000000, 'SALARIO BASE', '0001', '12/84')]),
    slip('2026-09', 'mensal', [base(1030000)]),
  );
  assert.equal(salaryRaise(doc, '2026-09')?.diff, 30000);
});
