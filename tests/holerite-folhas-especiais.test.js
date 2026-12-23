'use strict';
// Holerite: PLR, 13º, rodapé de folha não mensal, banco do crédito, escolha duplicada do saldo do rodapé
// e consumo da API de leitura. Fixtures fictícias.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../actual/holerite.js');
const { emBanco } = require('./_documentos.js');

const mensal = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const LOANS = [{ id: 'c1', rotulo: 'Consignado' }, { id: 'c2', rotulo: 'Outro consignado' }];
const tmpStore = () => H.createPayslipStore(emBanco(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'holerite-esp-')), 'holerites.json')));
const rub = (codigo, descricao, tipo, valor, natureza = 'provento', saldoDevedor = null) =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor });
const confirmAll = doc => Object.fromEntries(doc.rubricas.map(r =>
  [r.codigo, { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }]));
const preview = (doc, choices = {}, store = tmpStore(), balanceOf = () => null) =>
  H.previewPayslip({ doc, store, loans: LOANS, balanceOf, choices });
const save = (store, doc, choices = confirmAll(doc)) => H.applyPayslip({ doc, choices, store, loans: LOANS });

/** Base sem rodapé nem totais herdados do mensal de exemplo. */
const base = extra => ({
  ...mensal(), saldosRodape: [], baseIrrf: null, baseIrrfFerias: null, basePrevidencia: null, baseFgts: null, baseInss: null,
  saldoFgts: null, fgtsRecolher: null, capitalSegurado: null, disponibilidade: null, ...extra,
});

/** PLR: título igual ao do mensal; o desconto que reduz a própria PLR abate a base do IRRF (natureza `outro`). */
const plr = extra => base({
  tipo: 'plr', parcela: null, competencia: '2026-09',
  rubricas: [
    rub('0900', 'Participação Resultados', 'vencimento', 1000000),
    rub('1900', 'IRRF s/ PR', 'desconto', 150000, 'imposto'),
    rub('1901', 'Pr Desconto Fci Menor 98%', 'desconto', 20000, 'outro'),
  ],
  totalVencimentos: 1000000, totalDescontos: 170000, liquido: 830000, ...extra,
});

/** 13º, 1ª parcela: sem descontos, mas com FGTS a recolher. */
const decimo1 = extra => base({
  tipo: 'decimoTerceiro', parcela: 1, competencia: '2026-01',
  rubricas: [rub('0950', '1ª parcela 13ºsalário 50%', 'vencimento', 500000)],
  totalVencimentos: 500000, totalDescontos: 0, liquido: 500000, fgtsRecolher: 40000, ...extra,
});

/** 13º, 2ª parcela: o desconto da 1ª parcela vem impresso com sinal negativo, mas o total o soma como positivo. */
const decimo2 = extra => base({
  tipo: 'decimoTerceiro', parcela: 2, competencia: '2026-12',
  rubricas: [
    rub('0951', '13º salário - Dezembro', 'vencimento', 1000000),
    rub('0952', 'Variável Grat. Férias 13º', 'vencimento', 200000),
    rub('1951', 'INSS s/ 13º', 'desconto', 90000, 'imposto'),
    rub('1952', 'IRRF s/ 13º', 'desconto', 120000, 'imposto'),
    rub('2951', 'Contrib. PREVIX s/ 13º Sal', 'desconto', 50000, 'previdencia'),
    rub('1953', 'Desconto 1º parc. 13º pg', 'desconto', 500000, 'compensacao'),
  ],
  totalVencimentos: 1200000, totalDescontos: 760000, liquido: 440000, fgtsRecolher: 96000, ...extra,
});

test('PLR: fecha no validador e o desconto que abate a PLR fica `outro`, nunca imposto', () => {
  assert.deepEqual(H.validatePayslip(plr()), []);
  const view = preview(plr(), {});
  const abatimento = view.rubricas.find(r => r.codigo === '1901');
  assert.equal(abatimento.natureza, 'outro');
  assert.equal(view.record.tipo, 'plr');
  assert.equal(view.pares.length, 0, 'não é par de compensação');
  assert.equal(save(tmpStore(), plr()).competencia, '2026-09');
});

test('PLR da mesma competência convive com o mensal', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, plr());
  assert.deepEqual(H.payslipsOfMonth(store.read(), '2026-09').map(p => p.tipo), ['mensal', 'plr']);
});

test('13º: 1ª parcela sem descontos fecha, e o FGTS a recolher entra na poupança', () => {
  assert.deepEqual(H.validatePayslip(decimo1()), []);
  const record = save(tmpStore(), decimo1());
  assert.equal(record.parcela, 1);
  assert.deepEqual(H.payrollSavings(record), { previdencia: 0, patrocinadora: 0, fgts: 40000, total: 40000 });
});

test('13º: 2ª parcela com o desconto da 1ª como valor absoluto fecha; é `compensacao`; previdência e FGTS somam', () => {
  assert.deepEqual(H.validatePayslip(decimo2()), []);
  const store = tmpStore();
  const record = save(store, decimo2());
  assert.equal(record.rubricas.find(r => r.codigo === '1953').natureza, 'compensacao');
  assert.deepEqual(H.payrollSavings(record), { previdencia: 50000, patrocinadora: 0, fgts: 96000, total: 146000 });
  const totals = H.natureTotals(store.read(), '2026-12');
  assert.equal(totals.compensacao, 500000);
  assert.equal(totals.descontos, 260000, 'a compensação fica fora dos descontos efetivos');
});

test('13º: valor negativo transcrito do sinal impresso é recusado (o prompt pede o absoluto)', () => {
  const negativo = decimo2({ rubricas: decimo2().rubricas.map(r => (r.codigo === '1953' ? { ...r, valor: -500000 } : r)) });
  assert.match(H.validatePayslip(negativo).join(), /1953.*valor/);
});

test('rodapé de folha não mensal: saldo 0,00 sem consignado é ignorado, sem aviso de divergência', () => {
  const doc = plr({ saldosRodape: [{ descricao: 'SALDO EMPRESTIMO BANCO ALFA', valor: 0 }] });
  const view = preview(doc, {}, tmpStore(), () => -100000);
  assert.deepEqual(view.balanceWarnings, []);
  assert.equal(view.needsConfirmation, true, 'só as rubricas novas pedem natureza');
  assert.equal(view.rubricas.some(r => r.saldoDevedor != null), false);
});

test('rodapé de folha não mensal: com consignado, 0,00 não vira "quitado" nem pede escolha do saldo', () => {
  const doc = plr({
    rubricas: [...plr().rubricas, rub('4900', 'EMPR CONSIGNADO BANCO ALFA', 'desconto', 10000, 'consignado')],
    totalDescontos: 180000, liquido: 820000, saldosRodape: [{ descricao: 'SALDO EMPRESTIMO BANCO ALFA', valor: 0 }],
  });
  const view = preview(doc, confirmAll(doc), tmpStore(), () => -100000);
  const consignado = view.rubricas.find(r => r.codigo === '4900');
  assert.equal(consignado.saldoDevedor, null);
  assert.equal(consignado.needsConfirmation, false);
  assert.deepEqual(view.balanceWarnings, []);
});

test('rodapé: saldo ausente (null) é aceito pelo validador e ignorado', () => {
  const doc = plr({ saldosRodape: [{ descricao: 'SALDO EMPRESTIMO BANCO ALFA', valor: null }] });
  assert.deepEqual(H.validatePayslip(doc), []);
  assert.deepEqual(preview(doc, {}).balanceWarnings, []);
});

test('folha não mensal: capital segurado, bases e saldos 0,00 viram null; no mensal o zero fica', () => {
  const zeros = { capitalSegurado: 0, baseIrrf: 0, baseFgts: 0, baseInss: 0, basePrevidencia: 0, saldoFgts: 0, saldoEmprestimoPrevidencia: 0 };
  const record = save(tmpStore(), plr(zeros));
  for (const f of Object.keys(zeros)) assert.equal(record[f], null, f);
  assert.equal(save(tmpStore(), { ...mensal(), baseIrrf: 0 }).baseIrrf, 0);
});

test('latestSummary: o saldo do FGTS vem só do mensal, não da PLR/13º mais recente (defasado)', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, plr({ competencia: '2026-10', saldoFgts: 1000, fgtsRecolher: 5000 }));
  const summary = H.latestSummary(store.read());
  assert.equal(summary.month, '2026-10');
  assert.deepEqual(summary.fgtsBalance, { month: '2026-09', valor: 4500000 });
  assert.equal(H.latestSummary(tmpStore().read()), null);
});

test('prévia lista o que já existe no ano da competência', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, decimo1());
  save(store, { ...mensal(), competencia: '2025-12' });
  const view = preview(plr(), {}, store);
  assert.deepEqual(view.existentesNoAno.map(p => `${p.competencia}:${p.tipo}`), ['2026-01:decimoTerceiro', '2026-09:mensal']);
  assert.equal(view.existentesNoAno[0].parcela, 1);
  assert.equal(view.existentesNoAno[1].liquido, 480000);
});

test('poupança do mês bate com os totais por natureza e inclui todos os tipos', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, plr({ rubricas: [...plr().rubricas, rub('2900', 'PREV COMPL PR', 'desconto', 30000, 'previdencia')],
    totalDescontos: 200000, liquido: 800000, fgtsRecolher: 10000 }));
  assert.deepEqual(H.payrollSavingsFor(store.read(), '2026-09'), { previdencia: 80000, patrocinadora: 0, fgts: 82000, extraordinaryInvestment: 30000, total: 162000 });
  assert.equal(H.payrollSavingsFor(store.read(), '2027-01'), null);
});

test('banco do crédito: guarda só o código de 3 dígitos; ausente vira null', () => {
  assert.equal(save(tmpStore(), plr({ bancoCredito: '033' })).bancoCredito, '033');
  assert.equal(save(tmpStore(), plr({ bancoCredito: '104' })).bancoCredito, '104');
  assert.equal(save(tmpStore(), mensal()).bancoCredito, null);
  assert.equal(save(tmpStore(), plr({ bancoCredito: null })).bancoCredito, null);
  for (const ruim of ['Conta C', '033 ag 1234 cc 5678-9', '33', 1234]) {
    assert.match(H.validatePayslip(plr({ bancoCredito: ruim })).join(), /bancoCredito/, String(ruim));
  }
  const store = tmpStore();
  save(store, plr({ bancoCredito: '033' }));
  assert.equal(store.read().holerites['2026-09:plr'].bancoCredito, '033', 'sobrevive à releitura do arquivo');
});

test('saldo do rodapé: dois consignados não podem escolher o mesmo saldo', () => {
  const doc = base({
    rubricas: [...mensal().rubricas.map(r => (r.codigo === '4001' ? { ...r, saldoDevedor: null, descricao: 'EMPR CONSIGNADO BANCO ALFA' } : r)),
      rub('4002', 'EMPR CONSIGNADO BANCO BETA', 'desconto', 10000, 'consignado')],
    totalDescontos: 430000, liquido: 470000,
    saldosRodape: [{ descricao: 'SALDO EMPRESTIMO XPTO', valor: 700000 }, { descricao: 'SALDO EMPRESTIMO WXYZ', valor: 900000 }],
  });
  const choices = { ...confirmAll(doc), 4002: { natureza: 'consignado', conta: 'c2', saldoRodape: 1 } };
  choices[4001] = { ...choices[4001], saldoRodape: 1 };
  const view = preview(doc, choices);
  const [a, b] = ['4001', '4002'].map(c => view.rubricas.find(r => r.codigo === c));
  assert.equal(a.saldoDevedor, 900000, 'a primeira escolha vale');
  assert.equal(b.saldoDevedor, null, 'a repetida não recebe o saldo inteiro');
  assert.equal(b.needsConfirmation, true);
  assert.deepEqual(b.saldoOpcoes.map(o => o.indice), [0], 'só o índice livre continua oferecido');
  assert.throws(() => H.applyPayslip({ doc, choices, store: tmpStore(), loans: LOANS }),
    (/** @type {any} */ err) => err.code === 'needsConfirmation' && err.codes.join() === '4002');
  choices[4002].saldoRodape = 0;
  const ok = preview(doc, choices);
  assert.equal(ok.rubricas.find(r => r.codigo === '4002').saldoDevedor, 700000);
  assert.equal(ok.needsConfirmation, false);
});
