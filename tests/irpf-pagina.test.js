'use strict';
// Seção "Imposto de renda do ano": store dos campos manuais, dados da página, rota PUT e vista do modelo.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const { createForLocale: modelFor } = require('../web/holerite-model.js');
const { createIrpfManualStore } = require('../actual/irpf-manual.js');
const irpf = require('../actual/irpf.js');
const { startTestServer, req } = require('./_http-helpers.js');
const { emBanco, esvaziar } = require('./_documentos.js');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'irpf-')), 'irpf-manual.json');
const slip = (competencia, extra = {}) => ({
  competencia, tipo: 'mensal', parcela: null, totalVencimentos: 1000000, totalDescontos: 98809 + 150000, liquido: 751191,
  rubricas: [
    { codigo: '0001', descricao: 'SALARIO', referencia: null, tipo: 'vencimento', valor: 1000000, natureza: 'provento', saldoDevedor: null },
    { codigo: '1001', descricao: 'INSS', referencia: null, tipo: 'desconto', valor: 98809, natureza: 'imposto', saldoDevedor: null },
    { codigo: '2001', descricao: 'PREV COMPL', referencia: null, tipo: 'desconto', valor: 150000, natureza: 'previdencia', saldoDevedor: null },
  ],
  baseIrrf: null, dependentesIrrf: null, ...extra,
});
const document = () => /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: Object.fromEntries(
  Array.from({ length: 12 }, (_, i) => { const m = `2026-${String(i + 1).padStart(2, '0')}`; return [`${m}:mensal`, slip(m)]; })) });

test('store dos campos manuais: grava por ano, normaliza e recusa valor inválido', () => {
  const filePath = tmpFile();
  const store = createIrpfManualStore(emBanco(filePath));
  assert.equal(store.get(2026), null);
  store.save(2026, { outrasRendas: 100000, despesasMedicas: 5000 });
  assert.deepEqual(store.get(2026), { outrasRendas: 100000, irrfOutrasRendas: 0, despesasMedicas: 5000, educacao: [0], dependentes: null });
  store.save(2027, { educacao: [100000, 50000] });
  assert.deepEqual(store.get(2027).educacao, [100000, 50000]);
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
  assert.throws(() => store.save(2026, { educacao: -1 }), RangeError);
  assert.throws(() => store.save(2026, { educacao: [1.5] }), RangeError);
  assert.throws(() => store.save('x', {}), RangeError);
  // Dado antigo (total único) migra como despesa de instrução do titular.
  esvaziar(filePath);
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, anos: { 2025: {
    outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: 500000, dependentes: 1,
  } } }));
  assert.deepEqual(store.get(2025).educacao, [500000]);
  esvaziar(filePath);
  fs.writeFileSync(filePath, '{lixo');
  const warnings = [];
  assert.deepEqual(createIrpfManualStore(emBanco(filePath, { onWarning: m => warnings.push(m) })).read().anos, {});
  assert.equal(warnings.length, 1);
});

test('dados da página: ano do holerite mais recente com a estimativa e os campos manuais', () => {
  const H = require('../actual/holerite.js');
  const M = require('../actual/irpf-manual.js');
  const [readPayslips, readManual] = [H.payslipStore.read, M.irpfManualStore.get];
  H.payslipStore.read = () => document();
  M.irpfManualStore.get = () => ({ outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 100000, educacao: [0], dependentes: null });
  try {
    const { _buildHoleriteData } = require('../daemon/pagedata.js');
    const data = _buildHoleriteData();
    assert.equal(data.irpf.year, 2026);
    assert.equal(data.irpf.adjustment.deductions.medical, 100000);
    assert.equal(data.irpf.adjustment.months.real, 12);
  } finally { [H.payslipStore.read, M.irpfManualStore.get] = [readPayslips, readManual]; }
});

test('PUT /api/holerite/irpf: exige sessão, grava os campos e recusa valor inválido', async () => {
  const { port, stop } = await startTestServer();
  try {
    const send = (headers, body) => req(port, '/api/holerite/irpf', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await send({}, { ano: 2026, campos: {} })).status, 401);
    const { createSession, makeSessionCookie } = require('../daemon/session.js');
    const headers = { Cookie: makeSessionCookie(createSession()) };
    const bad = await send(headers, { ano: 2026, campos: { educacao: 'abc' } });
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.body).code, 'badBody');
    const ok = await send(headers, { ano: 2026, campos: { despesasMedicas: 12345 } });
    assert.equal(ok.status, 200);
    assert.equal(require('../actual/irpf-manual.js').irpfManualStore.get(2026).despesasMedicas, 12345);
  } finally { await stop(); }
});

test('modelo: vista do ajuste com previdência acima de 12% destacada e saldo a pagar', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  const adjustment = irpf.annualAdjustment({ doc: document(), year: 2026 });
  const view = Model.irpfView({ year: 2026, manual: null, adjustment });
  const text = v => v.replace(/ /g, ' ');
  assert.equal(view.title, 'Imposto de renda de 2026');
  assert.match(view.disclaimer, /Não substitui a declaração/);
  const row = key => view.rows.find(r => r.key === key);
  assert.equal(text(row('income').value), 'R$ 120.000,00');
  assert.equal(text(row('pension').value), 'R$ 14.400,00');
  assert.match(text(row('pension').note), /R\$ 3\.600,00 acima do limite de 12%/);
  assert.equal(view.balance.kind, 'owe'); // sem IRRF retido nos holerites da fixture
  assert.equal(view.balance.label, 'A pagar');
  assert.match(view.months, /12 meses com holerite, 0 projetados/);
  assert.equal(view.exclusive[0].key, 'thirteenth');
  assert.match(view.exclusive[0].text, /^Projetado/);
  assert.match(view.balance.tooltip, /Imposto devido/);
  assert.equal(Model.irpfView({ year: 2026, manual: null, adjustment: null }), null);
});

test('modelo: cálculo em blocos — rendimentos, deduções, base e imposto, retido e saldo', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  const adjustment = irpf.annualAdjustment({ doc: document(), year: 2026 });
  const view = Model.irpfView({ year: 2026, manual: null, adjustment });
  assert.deepEqual(view.blocks.map(b => b.key), ['income', 'deductions', 'tax', 'withheld', 'balance']);
  assert.deepEqual(view.blocks.map(b => b.title), ['Rendimentos tributáveis', 'Deduções', 'Base e imposto', 'Imposto retido na fonte', 'Saldo']);
  assert.deepEqual(view.blocks[1].rows.map(r => r.key), ['inss', 'pension', 'dependents', 'medical', 'education']);
  assert.equal(view.blocks[1].subtotal.key, 'deductions');
  assert.equal(view.blocks[1].subtotal.kind, 'subtotal');
  assert.deepEqual(view.blocks[2].rows.map(r => r.key).slice(0, 2), ['base', 'tax']);
  assert.ok(view.blocks[2].rows.every(r => ['base', 'tax', 'reducer'].includes(r.key)));
  assert.equal(view.blocks[2].subtotal.key, 'due');
  assert.equal(view.blocks[3].rows.map(r => r.key).join(), 'withheld');
  assert.equal(view.blocks[4].rows[0].kind, 'net');
  assert.equal(view.blocks[4].rows[0].label, view.balance.label);
  assert.equal(view.calcTitle, 'Como chegamos a esse valor');
});

test('modelo: contagem de campos preenchidos do formulário fora do holerite', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  const manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 50000, educacao: [100000, 50000, 25000], dependentes: 2 };
  const adjustment = irpf.annualAdjustment({ doc: document(), year: 2026, manual });
  const view = Model.irpfView({ year: 2026, manual, adjustment });
  assert.equal(view.form.filled, 5);
  assert.match(view.form.button, /Informar valores fora do holerite/);
  assert.match(view.form.button, /\(5 preenchidos\)/);
  const empty = Model.irpfView({ year: 2026, manual: null, adjustment: irpf.annualAdjustment({ doc: document(), year: 2026 }) });
  assert.equal(empty.form.filled, 0);
  assert.equal(empty.form.button, 'Informar valores fora do holerite');
});

test('modelo: divergência é alerta próprio e não entra na lista de observações', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  // três meses reais e o restante projetado: a nota de projeção entra nas observações
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: Object.fromEntries(
    ['2026-01', '2026-02', '2026-03'].map(m => [`${m}:mensal`, slip(m)])) });
  // base impressa no holerite de janeiro difere da conta (1.000.000 − 98.809 − 150.000)
  doc.holerites['2026-01:mensal'] = slip('2026-01', { baseIrrf: 700000 });
  const view = Model.irpfView({ year: 2026, manual: null, adjustment: irpf.annualAdjustment({ doc, year: 2026 }) });
  assert.equal(view.divergences.length, 1);
  assert.match(view.divergences[0], /base impressa/i);
  assert.ok(view.observations.some(n => n.startsWith('Projetados:')));
  assert.equal(view.observations.some(n => /base impressa/i.test(n)), false);
  assert.equal(view.observations.some(n => /diverg/i.test(n)), false);
});

test('modelo: instrução tem um campo por beneficiário (titular e dependentes)', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  const manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [100000, 200000], dependentes: 1 };
  const adjustment = irpf.annualAdjustment({ doc: document(), year: 2026, manual });
  const view = Model.irpfView({ year: 2026, manual, adjustment });
  const fields = view.form.fields.filter(f => f.name.startsWith('educacao'));
  assert.deepEqual(fields.map(f => [f.name, f.value]), [['educacaoTitular', '1000,00'], ['educacaoDependente1', '2000,00']]);
});

test('modelo: instrução sem valores salvos gera um campo por pessoa', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  const manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [0], dependentes: 2 };
  const adjustment = irpf.annualAdjustment({ doc: document(), year: 2026, manual });
  const view = Model.irpfView({ year: 2026, manual, adjustment });
  const fields = view.form.fields.filter(f => f.name.startsWith('educacao'));
  assert.deepEqual(fields.map(f => [f.name, f.value]),
    [['educacaoTitular', ''], ['educacaoDependente1', ''], ['educacaoDependente2', '']]);
});

test('modelo: instrução envia o array completo, preenchendo ausentes com zero', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  assert.deepEqual(Model.irpfFormBody({ dependentes: '2', educacaoTitular: '100,00' }),
    { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [10000, 0, 0], dependentes: 2 });
  assert.deepEqual(Model.irpfFormBody({ dependentes: '0', educacaoTitular: '100,00', educacaoDependente1: '50,00' }),
    { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [10000], dependentes: 0 });
});

test('modelo: reais digitados viram centavos e o corpo do formulário é validado', () => {
  const Model = modelFor(createLocaleContext('pt-BR'));
  assert.deepEqual(['1.234,56', '1234,5', '1,234.56', '1.234', '12', '', 'R$ 10,00', 'abc'].map(Model.parseMoney),
    [123456, 123450, 123456, 123400, 1200, 0, 1000, null]);
  assert.equal(Model.irpfFormBody({ outrasRendas: 'x' }), null);
  assert.equal(Model.irpfFormBody({ dependentes: '123' }), null);
  assert.equal(Model.irpfFormBody({ educacaoDependente1: 'x' }), null);
  assert.deepEqual(Model.irpfFormBody({ outrasRendas: '10,00', dependentes: '2', educacaoTitular: '100,00', educacaoDependente1: '50,00', educacaoDependente2: '' }),
    { outrasRendas: 1000, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [10000, 5000, 0], dependentes: 2 });
});
