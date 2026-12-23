'use strict';
// Holerite em PDF: validador aritmético, natureza por código de rubrica, armazenamento por
// competência (sem dado pessoal), poupança na folha e divergência de saldo do consignado.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../actual/holerite.js');
const { computeSavingsRate, computeSavingsRateWithPayroll } = require('../actual/insights.js');
const { emBanco, linha } = require('./_documentos.js');

const doc = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const LOANS = [{ id: 'c1', rotulo: 'Consignado' }];
const tmpStore = () => H.createPayslipStore(emBanco(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'holerite-')), 'holerites.json')));

test('validador: holerite que fecha não tem erro', () => {
  assert.deepEqual(H.validatePayslip(doc()), []);
});

test('validador: soma dos vencimentos diferente do total é recusada, em centavos', () => {
  const d = doc(); d.totalVencimentos += 1; d.liquido += 1;
  const errors = H.validatePayslip(d);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /vencimentos/);
});

test('validador: soma dos descontos diferente do total é recusada', () => {
  const d = doc(); d.totalDescontos -= 1; d.liquido += 1;
  const errors = H.validatePayslip(d);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /descontos/);
});

test('validador: vencimentos − descontos diferente do líquido é recusado', () => {
  const d = doc(); d.liquido += 1;
  const errors = H.validatePayslip(d);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /líquido/);
});

test('validador: documento que não é holerite (resposta vazia) é recusado', () => {
  const empty = { competencia: '', rubricas: [], totalVencimentos: 0, totalDescontos: 0, liquido: 0 };
  assert.ok(H.validatePayslip(empty).length > 0);
  assert.ok(H.validatePayslip(null).length > 0);
});

test('validador: competência, centavos inteiros, tipo e natureza', () => {
  const d = doc();
  d.competencia = '09/2026';
  d.rubricas[0].valor = 8000.5;
  d.rubricas[1].tipo = 'outro';
  d.rubricas[2].natureza = 'inventada';
  const text = H.validatePayslip(d).join('\n');
  assert.match(text, /competência/);
  assert.match(text, /0001/);
  assert.match(text, /0002/);
  assert.match(text, /1001/);
});

test('natureza: rubrica sem confirmação pede confirmação e usa a sugestão', () => {
  const view = H.resolveNatures(doc(), {});
  assert.equal(view.length, 7);
  assert.ok(view.every(r => r.needsConfirmation));
  assert.equal(view.find(r => r.codigo === '2001').natureza, 'previdencia');
});

test('natureza: a escolha confirmada por código vale nos meses seguintes e vence a sugestão', () => {
  const d = doc();
  d.rubricas[4].natureza = 'outro'; // o LLM mudou de ideia neste mês
  const view = H.resolveNatures(d, { 2001: { natureza: 'previdencia' } });
  const prev = view.find(r => r.codigo === '2001');
  assert.equal(prev.natureza, 'previdencia');
  assert.equal(prev.needsConfirmation, false);
  assert.equal(view.filter(r => r.needsConfirmation).length, 6);
});

test('apply: recusa enquanto houver rubrica sem natureza confirmada', () => {
  assert.throws(() => H.applyPayslip({ doc: doc(), choices: {}, store: tmpStore(), loans: LOANS }),
    (/** @type {any} */ err) => err.code === 'needsConfirmation' && err.codes.length === 7);
});

test('apply: consignado exige conta de dívida com desconto em folha', () => {
  const choices = Object.fromEntries(doc().rubricas.map(r => [r.codigo, { natureza: r.natureza }]));
  assert.throws(() => H.applyPayslip({ doc: doc(), choices, store: tmpStore(), loans: LOANS }),
    (/** @type {any} */ err) => err.code === 'needsConfirmation' && err.codes.join() === '4001');
  choices[4001].conta = 'outra';
  assert.throws(() => H.applyPayslip({ doc: doc(), choices, store: tmpStore(), loans: LOANS }),
    (/** @type {any} */ err) => err.code === 'needsConfirmation');
});

function confirmAll(store) {
  const choices = Object.fromEntries(doc().rubricas.map(r => [r.codigo, { natureza: r.natureza }]));
  choices[4001].conta = 'c1';
  return H.applyPayslip({ doc: doc(), choices, store, loans: LOANS });
}

test('apply: grava a competência e as naturezas por código; o mês seguinte já vem confirmado', () => {
  const store = tmpStore();
  confirmAll(store);
  const saved = store.read();
  assert.equal(saved.holerites['2026-09:mensal'].liquido, 480000);
  assert.equal(saved.naturezas[2001].natureza, 'previdencia');
  assert.equal(saved.naturezas[4001].conta, 'c1');
  const next = doc(); next.competencia = '2026-10';
  const preview = H.previewPayslip({ doc: next, store, loans: LOANS, balanceOf: () => null });
  assert.equal(preview.needsConfirmation, false);
  assert.equal(preview.replaces, false);
});

test('prévia não grava; reimportar a mesma competência substitui e avisa', () => {
  const store = tmpStore();
  const first = H.previewPayslip({ doc: doc(), store, loans: LOANS, balanceOf: () => null });
  assert.equal(first.replaces, false);
  assert.deepEqual(store.read().holerites, {});
  confirmAll(store);
  const again = H.previewPayslip({ doc: doc(), store, loans: LOANS, balanceOf: () => null });
  assert.equal(again.replaces, true);
  confirmAll(store);
  assert.deepEqual(Object.keys(store.read().holerites), ['2026-09:mensal']);
});

test('armazenamento: só números e rótulos, no banco, sem dado pessoal', () => {
  const store = tmpStore();
  const d = doc();
  Object.assign(d, { nome: 'Fulano Exemplo', matricula: '123', cpf: '000.000.000-00', conta: '1-9', cargo: 'X' });
  const choices = Object.fromEntries(d.rubricas.map(r => [r.codigo, { natureza: r.natureza, conta: r.natureza === 'consignado' ? 'c1' : undefined }]));
  H.applyPayslip({ doc: d, choices, store, loans: LOANS });
  const raw = linha(store.filePath);
  for (const forbidden of ['Fulano', 'matricula', '123"', 'cpf', 'cargo']) assert.equal(raw.includes(forbidden), false, forbidden);
  assert.equal(fs.existsSync(store.filePath), false, 'a gravação vai ao banco');
});

test('poupança na folha = previdência + FGTS a recolher; mês sem holerite = null', () => {
  const store = tmpStore();
  const record = confirmAll(store);
  assert.deepEqual(H.payrollSavings(record), { previdencia: 50000, patrocinadora: 0, fgts: 72000, total: 122000 });
  assert.equal(H.payrollSavings(null), null);
  assert.equal(H.payrollSavingsFor(store.read(), '2026-08'), null);
  assert.equal(H.payrollSavingsFor(store.read(), '2026-09').total, 122000);
});

test('poupança na folha: contrapartida da patrocinadora entra como parcela separada e no total', () => {
  const contas = [{ id: 'p1', rotulo: 'Previdência', papel: 'previdencia', contrapartida: 1, contrapartidaTeto: null }];
  const store = tmpStore();
  const choices = Object.fromEntries(doc().rubricas.map(r => [r.codigo, { natureza: r.natureza }]));
  choices[2001].conta = 'p1';
  choices[4001].conta = 'c1';
  const record = H.applyPayslip({ doc: doc(), choices, store, loans: LOANS });
  assert.deepEqual(H.payrollSavings(record, { contas }),
    { previdencia: 50000, patrocinadora: 50000, fgts: 72000, total: 172000 });
  assert.equal(H.payrollSavingsFor(store.read(), '2026-09', contas).total, 172000);
  assert.equal(H.latestSummary(store.read(), contas).savings.patrocinadora, 50000);
  assert.equal(H.historySummary(store.read(), contas)[0].savings.patrocinadora, 50000);
  // sem contrapartida configurada, o objeto é o de antes com a parcela zerada
  assert.equal(H.payrollSavings(record, { contas: [] }).patrocinadora, 0);
  assert.equal(H.payrollSavings(record, { contas: [] }).total, 122000);
});

test('contrapartida com teto na poupança: limitada ao teto mensal', () => {
  const contas = [{ id: 'p1', rotulo: 'Previdência', papel: 'previdencia', contrapartida: 1, contrapartidaTeto: 30000 }];
  const store = tmpStore();
  const choices = Object.fromEntries(doc().rubricas.map(r => [r.codigo, { natureza: r.natureza }]));
  choices[2001].conta = 'p1';
  choices[4001].conta = 'c1';
  const record = H.applyPayslip({ doc: doc(), choices, store, loans: LOANS });
  assert.deepEqual([H.payrollSavings(record, { contas }).patrocinadora, H.payrollSavings(record, { contas }).total],
    [30000, 152000]);
});

test('taxa com a folha: (aportes + empregador) / (receita efetiva + empregador); a previdência do participante não entra de novo', () => {
  const report = { income: { effective: 1000000 }, investimento: { spent: 100000 }, reserva: { spent: 50000 } };
  assert.equal(computeSavingsRate(report), 15);
  const withPayroll = computeSavingsRateWithPayroll(report, { previdencia: 50000, fgts: 72000, total: 122000 });
  assert.deepEqual(withPayroll, { rate: 21, aportes: 150000, patrocinadora: 0, fgts: 72000, employer: 72000,
    extraordinaria: 0, base: 1000000 });
  assert.equal(computeSavingsRateWithPayroll(report, null), null);
  assert.equal(computeSavingsRateWithPayroll({ income: { effective: 0 } }, { previdencia: 1, fgts: 0, total: 1 }), null);
});

test('consignado do holerite por conta', () => {
  const record = confirmAll(tmpStore());
  assert.deepEqual(H.payrollLoanInstallments(record), { c1: 150000 });
  assert.deepEqual(H.payrollLoanInstallments(null), {});
});

test('divergência de saldo: holerite ≠ saldo da conta no Actual traz a diferença e a data', () => {
  const record = confirmAll(tmpStore());
  // conta no Actual: razão negativo (dívida)
  const diverge = H.balanceDivergences(record, () => -2900000);
  assert.deepEqual(diverge, [{ conta: 'c1', codigo: '4001', informado: 3000000, actual: 2900000, diferenca: 100000, data: '2026-09-30' }]);
  const asked = [];
  H.balanceDivergences(record, (conta, data) => { asked.push([conta, data]); return -3000000; });
  assert.deepEqual(asked, [['c1', '2026-09-30']], 'o saldo do Actual é lido na data do holerite');
  const semData = { ...record, disponibilidade: null };
  assert.equal(H.balanceDivergences(semData, () => -1)[0].data, '2026-09-30', 'sem disponibilidade: fim da competência');
  assert.deepEqual(H.balanceDivergences(record, () => -3000000), []);
  assert.deepEqual(H.balanceDivergences(record, () => null), []);
});

test('resumo da tela: último holerite importado e sua poupança; sem holerite, null', () => {
  assert.equal(H.latestSummary(tmpStore().read()), null);
  const store = tmpStore();
  confirmAll(store);
  assert.deepEqual(H.latestSummary(store.read()), { month: '2026-09', savings: { previdencia: 50000, patrocinadora: 0, fgts: 72000, extraordinaryInvestment: 0, total: 122000 },
    fgtsBalance: { month: '2026-09', valor: 4500000 } });
});

test('histórico da página: todas as competências, da mais recente para a mais antiga', () => {
  assert.deepEqual(H.historySummary(tmpStore().read()), []);
  const store = tmpStore();
  confirmAll(store);
  const next = { ...doc(), competencia: '2026-10' };
  H.applyPayslip({ doc: next, store, loans: LOANS,
    choices: Object.fromEntries(next.rubricas.map(r => [r.codigo, { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }])) });
  const history = H.historySummary(store.read());
  assert.deepEqual(history.map(h => `${h.month}:${h.type}`), ['2026-10:mensal', '2026-09:mensal']);
  assert.deepEqual(history[0].savings, { previdencia: 50000, patrocinadora: 0, fgts: 72000, total: 122000 });
  assert.equal(history[0].net, store.read().holerites['2026-10:mensal'].liquido);
  assert.equal(history[0].parcel, null);
});
