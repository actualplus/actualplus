'use strict';
// Holerite: edição da natureza por código (reaplicada aos holerites gravados), sugestão estrita de
// `compensacao` e mapeamento banco → conta. Fixtures fictícias.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../actual/holerite.js');
const { emBanco, linha, trocarLinha } = require('./_documentos.js');

const mensal = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const LOANS = [{ id: 'c1', rotulo: 'Consignado' }];
const tmpStore = () => H.createPayslipStore(emBanco(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'holerite-nat-')), 'holerites.json')));
const rub = (codigo, descricao, tipo, valor, natureza = 'provento') =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });
const confirmAll = doc => Object.fromEntries(doc.rubricas.map(r =>
  [r.codigo, { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }]));
const save = (store, doc) => H.applyPayslip({ doc, choices: confirmAll(doc), store, loans: LOANS });
const preview = (doc, store = tmpStore(), choices = {}) =>
  H.previewPayslip({ doc, store, loans: LOANS, balanceOf: () => null, choices });

/** Férias no mês: só provento (salário dos dias de férias), sem desconto de mesmo valor. */
const feriasNoMes = () => ({
  ...mensal(), competencia: '2026-07', saldosRodape: [],
  rubricas: [
    rub('0001', 'SALARIO BASE', 'vencimento', 600000),
    rub('0100', 'Férias no mês', 'vencimento', 200000, 'compensacao'),
    rub('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto'),
  ],
  totalVencimentos: 800000, totalDescontos: 90000, liquido: 710000,
});

test('sugestão: rubrica sem par de mesmo valor nunca é sugerida como compensacao', () => {
  const view = preview(feriasNoMes());
  const ferias = view.rubricas.find(r => r.codigo === '0100');
  assert.notEqual(ferias.natureza, 'compensacao');
  assert.equal(ferias.natureza, 'provento');
  assert.equal(ferias.needsConfirmation, true);
  assert.deepEqual(view.pares, []);
});

test('sugestão: desconto sugerido como compensacao sem par vira outro', () => {
  const doc = feriasNoMes();
  doc.rubricas[2] = rub('1001', 'ADIANT FERIAS', 'desconto', 90000, 'compensacao');
  const view = preview(doc);
  assert.equal(view.rubricas.find(r => r.codigo === '1001').natureza, 'outro');
});

test('sugestão: par de mesmo valor e descrições relacionadas segue sugerido', () => {
  const doc = feriasNoMes();
  doc.rubricas = [
    rub('0001', 'SALARIO BASE', 'vencimento', 600000),
    rub('0100', 'Férias reav. mês anterior', 'vencimento', 200000),
    rub('1100', 'Desc. férias mês anterior', 'desconto', 200000, 'outro'),
  ];
  doc.totalVencimentos = 800000; doc.totalDescontos = 200000; doc.liquido = 600000;
  const view = preview(doc);
  assert.equal(view.rubricas.find(r => r.codigo === '0100').natureza, 'compensacao');
  assert.equal(view.rubricas.find(r => r.codigo === '1100').natureza, 'compensacao');
  assert.equal(view.pares.length, 1);
});

test('sugestão: escolha explícita do usuário por compensacao continua valendo', () => {
  const view = preview(feriasNoMes(), tmpStore(), { '0100': { natureza: 'compensacao' } });
  assert.equal(view.rubricas.find(r => r.codigo === '0100').natureza, 'compensacao');
});

test('lista por código: código, descrição mais recente e natureza confirmada', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, { ...mensal(), competencia: '2026-10', rubricas: mensal().rubricas.map(r =>
    (r.codigo === '0002' ? { ...r, descricao: 'ADICIONAL TEMPO' } : r)) });
  const list = H.confirmedNatures(store.read());
  const adicional = list.find(i => i.codigo === '0002');
  assert.deepEqual({ ...adicional }, { codigo: '0002', descricao: 'ADICIONAL TEMPO', natureza: 'provento', conta: null, holerites: 2, par: null });
  assert.deepEqual(list.map(i => i.codigo), ['0001', '0002', '1001', '1002', '2001', '3001', '4001']);
  assert.equal(list.find(i => i.codigo === '4001').conta, 'c1');
});

test('lista por código: compensacao mostra o par lado a lado', () => {
  const store = tmpStore();
  const doc = feriasNoMes();
  doc.rubricas = [
    rub('0001', 'SALARIO BASE', 'vencimento', 600000),
    rub('0100', 'Férias reav. mês anterior', 'vencimento', 200000, 'compensacao'),
    rub('1100', 'Desc. férias mês anterior', 'desconto', 200000, 'compensacao'),
  ];
  doc.totalVencimentos = 800000; doc.totalDescontos = 200000; doc.liquido = 600000;
  save(store, doc);
  const list = H.confirmedNatures(store.read());
  assert.deepEqual(list.find(i => i.codigo === '0100').par, { codigo: '1100', descricao: 'Desc. férias mês anterior' });
  assert.deepEqual(list.find(i => i.codigo === '1100').par, { codigo: '0100', descricao: 'Férias reav. mês anterior' });
});

test('trocar natureza: vale para o código e é reaplicada aos holerites já gravados', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, { ...mensal(), competencia: '2026-10' });
  assert.equal(H.payrollSavingsFor(store.read(), '2026-09').previdencia, 50000);
  const result = H.updateNature({ store, codigo: '3001', natureza: 'previdencia', loans: LOANS });
  assert.equal(result.holerites, 2);
  const doc = store.read();
  assert.equal(doc.naturezas['3001'].natureza, 'previdencia');
  for (const month of ['2026-09', '2026-10']) {
    assert.equal(doc.holerites[`${month}:mensal`].rubricas.find(r => r.codigo === '3001').natureza, 'previdencia');
    assert.equal(H.payrollSavingsFor(doc, month).previdencia, 60000, 'poupança recalculada');
  }
});

test('trocar natureza: consignado exige conta elegível', () => {
  const store = tmpStore();
  save(store, mensal());
  assert.throws(() => H.updateNature({ store, codigo: '3001', natureza: 'consignado', loans: LOANS }),
    error => error instanceof H.PayslipError && error.code === 'invalid');
  assert.throws(() => H.updateNature({ store, codigo: '3001', natureza: 'consignado', conta: 'xx', loans: LOANS }),
    H.PayslipError);
  H.updateNature({ store, codigo: '3001', natureza: 'consignado', conta: 'c1', loans: LOANS });
  assert.equal(store.read().holerites['2026-09:mensal'].rubricas.find(r => r.codigo === '3001').conta, 'c1');
});

test('trocar natureza: código desconhecido ou natureza inválida é recusado e nada é gravado', () => {
  const store = tmpStore();
  save(store, mensal());
  const before = linha(store.filePath);
  assert.throws(() => H.updateNature({ store, codigo: '9999', natureza: 'outro', loans: LOANS }), H.PayslipError);
  assert.throws(() => H.updateNature({ store, codigo: '3001', natureza: 'banana', loans: LOANS }), H.PayslipError);
  assert.equal(linha(store.filePath), before);
});

test('trocar natureza: sair de consignado limpa a conta vinculada', () => {
  const store = tmpStore();
  save(store, mensal());
  H.updateNature({ store, codigo: '4001', natureza: 'outro', loans: LOANS });
  const rubrica = store.read().holerites['2026-09:mensal'].rubricas.find(r => r.codigo === '4001');
  assert.equal(rubrica.natureza, 'outro');
  assert.equal('conta' in rubrica, false);
  assert.equal('conta' in store.read().naturezas['4001'], false);
});

test('banco → conta: vale por banco e sobrevive a novas gravações de holerite', () => {
  const store = tmpStore();
  save(store, { ...mensal(), bancoCredito: '033' });
  H.setBankAccount({ store, banco: '033', conta: 'acc-a' });
  H.setBankAccount({ store, banco: '104', conta: 'acc-b' });
  save(store, { ...mensal(), competencia: '2026-10', bancoCredito: '104' });
  assert.deepEqual(store.read().bancos, { '033': { conta: 'acc-a' }, '104': { conta: 'acc-b' } });
  H.setBankAccount({ store, banco: '033', conta: null });
  assert.deepEqual(store.read().bancos, { '104': { conta: 'acc-b' } });
});

test('banco → conta: código que não tem 3 dígitos é recusado', () => {
  assert.throws(() => H.setBankAccount({ store: tmpStore(), banco: 'abc', conta: 'x' }), H.PayslipError);
});

test('documento sem o campo bancos (gravado antes) continua legível', () => {
  const store = tmpStore();
  save(store, mensal());
  const raw = JSON.parse(linha(store.filePath));
  delete raw.bancos;
  trocarLinha(store.filePath, raw);
  assert.deepEqual(store.read().bancos, {});
  assert.equal(Object.keys(store.read().holerites).length, 1);
});

test('sugestão: auxílio-creche e reembolso são sugeridos como isento; "tributável" e escolha confirmada não', () => {
  const doc = feriasNoMes();
  doc.rubricas = [
    rub('0001', 'SALARIO BASE', 'vencimento', 600000),
    rub('0200', 'Auxilio Creche', 'vencimento', 100000),
    rub('0201', 'Reembolso Plano Saude', 'vencimento', 20000),
    rub('0202', 'Reemb Plano Tributavel', 'vencimento', 5000),
    rub('0203', 'Auxilio Babá', 'vencimento', 3000),
    rub('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto'),
  ];
  doc.totalVencimentos = 728000; doc.totalDescontos = 90000; doc.liquido = 638000;
  const nature = (view, code) => view.rubricas.find(r => r.codigo === code).natureza;
  const view = preview(doc);
  assert.deepEqual(['0001', '0200', '0201', '0202', '0203'].map(c => nature(view, c)),
    ['provento', 'isento', 'isento', 'provento', 'isento']);
  const chosen = preview(doc, tmpStore(), { '0200': { natureza: 'provento' } });
  assert.equal(nature(chosen, '0200'), 'provento');
});

/** Grava no banco um documento "antigo": creche como provento, confirmado antes da regra do isento. */
function legacyStore(extraChoice = {}) {
  const store = tmpStore();
  const doc = feriasNoMes();
  doc.rubricas = [
    rub('0001', 'SALARIO BASE', 'vencimento', 600000),
    rub('0200', 'Auxilio Creche', 'vencimento', 100000),
    rub('0202', 'Reemb Plano Tributavel', 'vencimento', 5000),
    rub('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto'),
  ];
  doc.totalVencimentos = 705000; doc.totalDescontos = 90000; doc.liquido = 615000;
  save(store, doc);
  // simula o gravado pelo parser: tudo provento, sem marca de escolha do usuário
  const raw = JSON.parse(linha(store.filePath));
  for (const c of Object.values(raw.naturezas)) delete c.manual;
  Object.assign(raw.naturezas['0200'], { natureza: 'provento' }, extraChoice);
  for (const p of Object.values(raw.holerites)) for (const r of p.rubricas) if (r.codigo === '0200') r.natureza = 'provento';
  trocarLinha(store.filePath, raw);
  return store;
}
const natureOf = (store, code) => Object.values(store.read().holerites)[0].rubricas.find(r => r.codigo === code).natureza;

test('holerite já gravado: auxílio-creche provento vira isento na leitura, sem gravar; "tributável" não muda', () => {
  const store = legacyStore();
  const before = linha(store.filePath);
  assert.equal(natureOf(store, '0200'), 'isento');
  assert.equal(natureOf(store, '0202'), 'provento');
  assert.equal(store.read().naturezas['0200'].natureza, 'isento');
  assert.equal(linha(store.filePath), before);
});

test('holerite já gravado: escolha explícita do usuário (provento) prevalece', () => {
  const store = legacyStore();
  H.updateNature({ store, codigo: '0200', natureza: 'provento', loans: LOANS });
  assert.equal(natureOf(store, '0200'), 'provento');
  // reler/regravar não reverte a escolha
  H.updateNature({ store, codigo: '0001', natureza: 'provento', loans: LOANS });
  assert.equal(natureOf(store, '0200'), 'provento');
});

test('sugestão: participação em plano de saúde/odontológico é sugerida como saude; escolha confirmada prevalece', () => {
  const doc = feriasNoMes();
  doc.rubricas = [
    rub('0001', 'SALARIO BASE', 'vencimento', 600000),
    rub('2465', 'Partic Odontologico', 'desconto', 562, 'outro'),
    rub('2466', 'Copart Plano de Saude', 'desconto', 1000, 'outro'),
    rub('2467', 'Particular Refeicao', 'desconto', 300, 'outro'),
    rub('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto'),
  ];
  doc.totalVencimentos = 600000; doc.totalDescontos = 91862; doc.liquido = 508138;
  const nature = (view, code) => view.rubricas.find(r => r.codigo === code).natureza;
  const view = preview(doc);
  assert.deepEqual(['2465', '2466', '2467'].map(c => nature(view, c)), ['saude', 'saude', 'outro']);
  assert.equal(view.rubricas.find(r => r.codigo === '2465').needsConfirmation, true);
  const chosen = preview(doc, tmpStore(), { '2465': { natureza: 'outro' } });
  assert.equal(nature(chosen, '2465'), 'outro');
});

/** Grava um documento "antigo": participação odontológica como outro, antes da natureza `saude` existir. */
function legacyHealthStore() {
  const store = tmpStore();
  const doc = feriasNoMes();
  doc.rubricas = [
    rub('0001', 'SALARIO BASE', 'vencimento', 600000),
    rub('2465', 'Partic Odontologico', 'desconto', 562, 'outro'),
    rub('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto'),
  ];
  doc.totalVencimentos = 600000; doc.totalDescontos = 90562; doc.liquido = 509438;
  save(store, doc);
  // simula o gravado pelo parser: desconto como outro, sem marca de escolha do usuário
  const raw = JSON.parse(linha(store.filePath));
  for (const c of Object.values(raw.naturezas)) delete c.manual;
  Object.assign(raw.naturezas['2465'], { natureza: 'outro' });
  for (const p of Object.values(raw.holerites)) for (const r of p.rubricas) if (r.codigo === '2465') r.natureza = 'outro';
  trocarLinha(store.filePath, raw);
  return store;
}

test('holerite já gravado: participação em plano de saúde vira saude na leitura, sem gravar', () => {
  const store = legacyHealthStore();
  const before = linha(store.filePath);
  assert.equal(natureOf(store, '2465'), 'saude');
  assert.equal(store.read().naturezas['2465'].natureza, 'saude');
  assert.equal(linha(store.filePath), before);
});

test('holerite já gravado: escolha explícita do usuário (outra natureza) prevalece sobre saude', () => {
  const store = legacyHealthStore();
  H.updateNature({ store, codigo: '2465', natureza: 'contribuicao', loans: LOANS });
  assert.equal(natureOf(store, '2465'), 'contribuicao');
  // reler/regravar não reverte a escolha
  H.updateNature({ store, codigo: '0001', natureza: 'provento', loans: LOANS });
  assert.equal(natureOf(store, '2465'), 'contribuicao');
});

test('importação: provento escolhido sobre a sugestão de isento fica como escolha do usuário', () => {
  const store = tmpStore();
  const doc = feriasNoMes();
  doc.rubricas = [rub('0001', 'SALARIO BASE', 'vencimento', 600000), rub('0200', 'Auxilio Creche', 'vencimento', 100000),
    rub('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto')];
  doc.totalVencimentos = 700000; doc.totalDescontos = 90000; doc.liquido = 610000;
  H.applyPayslip({ doc, choices: { ...confirmAll(doc), '0200': { natureza: 'provento' } }, store, loans: LOANS });
  assert.equal(natureOf(store, '0200'), 'provento');
});
