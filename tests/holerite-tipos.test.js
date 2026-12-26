'use strict';
// Holerite: tipo de folha (competência + tipo), migração do store, soma entre tipos, saldo do
// rodapé do consignado e API de leitura. Fixtures fictícias.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const H = require('../actual/holerite.js');
const facade = require('../actual/index.js');
const { emBanco, linha } = require('./_documentos.js');

const mensal = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const LOANS = [{ id: 'c1', rotulo: 'Consignado' }, { id: 'c2', rotulo: 'Outro consignado' }];
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'holerite-tipos-')), 'holerites.json');
const tmpStore = (filePath = tmpFile()) => H.createPayslipStore(emBanco(filePath));

/** Holerite de outro tipo da mesma competência: salário-férias com previdência e FGTS próprios. */
function outro(tipo, extra = {}) {
  return {
    ...mensal(), tipo, parcela: null,
    rubricas: [
      { codigo: '0001', descricao: 'FERIAS', referencia: '30,00', tipo: 'vencimento', valor: 300000, natureza: 'provento', saldoDevedor: null },
      { codigo: '2001', descricao: 'PREV COMPL FAMILIA', referencia: null, tipo: 'desconto', valor: 20000, natureza: 'previdencia', saldoDevedor: null },
    ],
    totalVencimentos: 300000, totalDescontos: 20000, liquido: 280000, fgtsRecolher: 24000, baseIrrfFerias: 250000,
    ...extra,
  };
}
const confirmAll = (doc, conta = 'c1') => Object.fromEntries(doc.rubricas.map(r =>
  [r.codigo, { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta } : {}) }]));
/** Documento sem as chaves dadas (como um holerite que não as traz). */
const without = (doc, ...keys) => Object.fromEntries(Object.entries(doc).filter(([k]) => !keys.includes(k)));
const save = (store, doc, choices = confirmAll(doc)) => H.applyPayslip({ doc, choices, store, loans: LOANS });

test('tipo: precisa ser um dos tipos de folha; 13º exige a parcela 1 ou 2', () => {
  assert.deepEqual(H.validatePayslip(mensal()), []);
  assert.deepEqual(H.PAYSLIP_TYPES, ['mensal', 'ferias', 'decimoTerceiro', 'adiantamento', 'plr', 'rescisao', 'outro']);
  assert.match(H.validatePayslip({ ...mensal(), tipo: 'bonus' }).join(), /tipo/);
  assert.match(H.validatePayslip({ ...mensal(), tipo: undefined }).join(), /tipo/);
  assert.match(H.validatePayslip({ ...mensal(), tipo: 'decimoTerceiro', parcela: null }).join(), /parcela/);
  assert.match(H.validatePayslip({ ...mensal(), tipo: 'decimoTerceiro', parcela: 3 }).join(), /parcela/);
  assert.deepEqual(H.validatePayslip({ ...mensal(), tipo: 'decimoTerceiro', parcela: 2 }), []);
  assert.match(H.validatePayslip({ ...mensal(), parcela: 1 }).join(), /parcela/);
});

test('holerite de férias da mesma competência não apaga o mensal', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, outro('ferias'));
  const doc = store.read();
  assert.deepEqual(Object.keys(doc.holerites).sort(), ['2026-09:ferias', '2026-09:mensal']);
  assert.equal(doc.holerites['2026-09:mensal'].liquido, 480000);
  assert.equal(doc.holerites['2026-09:ferias'].baseIrrfFerias, 250000);
});

test('reimportar substitui só o mesmo par competência + tipo, e a prévia avisa só nele', () => {
  const store = tmpStore();
  save(store, mensal());
  const previewOf = doc => H.previewPayslip({ doc, store, loans: LOANS, balanceOf: () => null });
  assert.equal(previewOf(outro('ferias')).replaces, false);
  assert.equal(previewOf(mensal()).replaces, true);
  assert.equal(previewOf(mensal()).previous.liquido, 480000);
  save(store, outro('ferias'));
  save(store, outro('ferias', { liquido: 281000, totalVencimentos: 301000, rubricas: outro('ferias').rubricas.map((r, i) => (i ? r : { ...r, valor: 301000 })) }));
  assert.equal(Object.keys(store.read().holerites).length, 2);
  assert.equal(store.read().holerites['2026-09:ferias'].liquido, 281000);
});

test('13º guarda a parcela; 1ª e 2ª parcela de competências diferentes coexistem', () => {
  const store = tmpStore();
  save(store, outro('decimoTerceiro', { competencia: '2026-11', parcela: 1 }));
  save(store, outro('decimoTerceiro', { competencia: '2026-12', parcela: 2 }));
  const { holerites } = store.read();
  assert.equal(holerites['2026-11:decimoTerceiro'].parcela, 1);
  assert.equal(holerites['2026-12:decimoTerceiro'].parcela, 2);
});

test('migração: store v1 vira v2, registros viram mensal e as naturezas confirmadas ficam', () => {
  const filePath = tmpFile();
  const legacy = without(mensal(), 'tipo', 'parcela', 'baseIrrfFerias', 'saldosRodape');
  const rubricas = legacy.rubricas.map(({ codigo, descricao, referencia, tipo, valor, natureza, saldoDevedor }) =>
    ({ codigo, descricao, referencia, tipo, valor, natureza, saldoDevedor, ...(natureza === 'consignado' ? { conta: 'c1' } : {}) }));
  fs.writeFileSync(filePath, JSON.stringify({
    schemaVersion: 1,
    naturezas: { 2001: { natureza: 'previdencia' }, 4001: { natureza: 'consignado', conta: 'c1' } },
    competencias: { '2026-09': { ...legacy, rubricas } },
  }));
  const warnings = [];
  const store = H.createPayslipStore(emBanco(filePath, { onWarning: m => warnings.push(m) }));
  const doc = store.read();
  assert.deepEqual(warnings, []);
  assert.equal(doc.schemaVersion, 2);
  assert.deepEqual(Object.keys(doc.holerites), ['2026-09:mensal']);
  assert.equal(doc.holerites['2026-09:mensal'].tipo, 'mensal');
  assert.equal(doc.holerites['2026-09:mensal'].parcela, null);
  assert.equal(doc.holerites['2026-09:mensal'].baseIrrfFerias, null);
  assert.equal(doc.naturezas[2001].natureza, 'previdencia');
  assert.equal(doc.naturezas[4001].conta, 'c1');
  assert.equal(H.payrollLoanInstallments(H.payslipsOfMonth(doc, '2026-09')).c1, 150000);
  // o próximo save grava v2 e preserva o migrado
  save(store, outro('ferias'));
  const onDisk = JSON.parse(linha(filePath));
  assert.equal(onDisk.schemaVersion, 2);
  assert.deepEqual(Object.keys(onDisk.holerites).sort(), ['2026-09:ferias', '2026-09:mensal']);
  assert.equal(onDisk.competencias, undefined);
});

test('campos para as próximas features existem no registro, null quando ausentes', () => {
  const bare = without(mensal(), 'baseIrrf', 'aliquotaIrrf', 'dependentesIrrf', 'basePrevidencia', 'baseFgts', 'baseInss', 'saldoFgts',
    'fgtsRecolher', 'disponibilidade', 'capitalSegurado', 'baseIrrfFerias', 'saldosRodape');
  const store = tmpStore();
  const record = save(store, bare);
  for (const f of ['baseIrrf', 'baseIrrfFerias', 'aliquotaIrrf', 'dependentesIrrf', 'baseInss', 'baseFgts', 'basePrevidencia',
    'saldoFgts', 'fgtsRecolher', 'capitalSegurado', 'disponibilidade']) {
    assert.ok(f in record, f);
    assert.equal(record[f], null, f);
  }
  const full = save(tmpStore(), outro('ferias'));
  assert.equal(full.baseIrrfFerias, 250000);
  assert.equal(full.dependentesIrrf, 1);
});

test('poupança na folha soma todos os tipos da competência (previdência e FGTS)', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, outro('ferias'));
  save(store, outro('decimoTerceiro', { competencia: '2026-12', disponibilidade: '2026-12-20', parcela: 2 }));
  const doc = store.read();
  assert.deepEqual(H.payrollSavingsFor(doc, '2026-09'), { previdencia: 70000, patrocinadora: 0, fgts: 96000, extraordinaryInvestment: 20000, total: 166000 });
  assert.deepEqual(H.payrollSavingsFor(doc, '2026-12'), { previdencia: 20000, patrocinadora: 0, fgts: 24000, extraordinaryInvestment: 20000, total: 44000 });
  assert.equal(H.payrollSavingsFor(doc, '2026-08'), null);
  assert.deepEqual(H.latestSummary(doc), { month: '2026-12', savings: { previdencia: 20000, patrocinadora: 0, fgts: 24000, extraordinaryInvestment: 20000, total: 44000 },
    fgtsBalance: { month: '2026-09', valor: 4500000 } });
});

test('consignado: uma prestação por mês; usa o mensal, senão a única existente', () => {
  const store = tmpStore();
  const comConsignado = tipo => outro(tipo, {
    rubricas: [...outro(tipo).rubricas, mensal().rubricas[6]], totalDescontos: 170000, liquido: 130000 });
  save(store, comConsignado('ferias'));
  assert.deepEqual(H.payrollLoanInstallments(H.payslipsOfMonth(store.read(), '2026-09')), { c1: 150000 }, 'única existente');
  save(store, mensal());
  const dobrado = H.payslipsOfMonth(store.read(), '2026-09');
  assert.equal(dobrado.length, 2);
  assert.deepEqual(H.payrollLoanInstallments(dobrado), { c1: 150000 }, 'não duplica: usa o mensal');
  assert.deepEqual(H.payrollLoanInstallments([]), {});
  assert.deepEqual(H.payrollLoanInstallments(null), {});
});

const rodape = (...itens) => itens.map(([descricao, valor]) => ({ descricao, valor }));
const comSaldo = (extra = {}) => ({ ...mensal(), rubricas: mensal().rubricas.map(r => (r.codigo === '4001' ? { ...r, saldoDevedor: null, descricao: 'EMPR CONSIGNADO BANCO ALFA' } : r)), ...extra });
const preview = (doc, choices = {}, store = tmpStore()) => H.previewPayslip({ doc, store, loans: LOANS, balanceOf: () => null, choices });
const consig = view => view.rubricas.find(r => r.codigo === '4001');

test('saldo do rodapé: casa com o consignado pela entidade e vai para a rubrica', () => {
  const view = preview(comSaldo({ saldosRodape: rodape(['SALDO EMPRESTIMO BANCO ALFA', 2500000]) }), confirmAll(mensal()));
  assert.equal(consig(view).saldoDevedor, 2500000);
  assert.equal(consig(view).needsConfirmation, false);
  assert.equal(view.record.rubricas.find(r => r.codigo === '4001').saldoDevedor, 2500000);
  assert.equal('saldosRodape' in view.record, false);
});

test('saldo do rodapé: com dois consignados, cada saldo vai para a entidade certa', () => {
  const doc = comSaldo({
    rubricas: [...comSaldo().rubricas, { codigo: '4002', descricao: 'EMPR CONSIGNADO BANCO BETA', referencia: null, tipo: 'desconto', valor: 10000, natureza: 'consignado', saldoDevedor: null }],
    totalDescontos: 430000, liquido: 470000,
    saldosRodape: rodape(['SALDO EMPRESTIMO BANCO BETA', 111100], ['SALDO EMPRESTIMO BANCO ALFA', 2500000]),
  });
  const choices = { ...confirmAll(doc), 4002: { natureza: 'consignado', conta: 'c2' } };
  const view = preview(doc, choices);
  assert.equal(consig(view).saldoDevedor, 2500000);
  assert.equal(view.rubricas.find(r => r.codigo === '4002').saldoDevedor, 111100);
  assert.equal(view.needsConfirmation, false);
});

test('saldo do rodapé: ambíguo pede a escolha na prévia e o aplicar exige', () => {
  const doc = comSaldo({ saldosRodape: rodape(['SALDO EMPRESTIMO XPTO', 700000], ['SALDO EMPRESTIMO WXYZ', 900000]) });
  const view = preview(doc, confirmAll(mensal()));
  assert.equal(consig(view).needsConfirmation, true);
  assert.equal(consig(view).saldoDevedor, null);
  assert.deepEqual(consig(view).saldoOpcoes, [{ indice: 0, descricao: 'SALDO EMPRESTIMO XPTO', valor: 700000 },
    { indice: 1, descricao: 'SALDO EMPRESTIMO WXYZ', valor: 900000 }]);
  const choices = confirmAll(mensal());
  assert.throws(() => H.applyPayslip({ doc, choices, store: tmpStore(), loans: LOANS }),
    (/** @type {any} */ err) => err.code === 'needsConfirmation' && err.codes.join() === '4001');
  choices[4001].saldoRodape = 1;
  const picked = consig(preview(doc, choices));
  assert.equal(picked.saldoDevedor, 900000);
  assert.equal(picked.saldoEscolha, 1, 'a escolha volta na prévia, com as opções, para poder ser trocada');
  assert.equal(picked.saldoOpcoes.length, 2);
  assert.equal(picked.needsConfirmation, false);
  assert.equal(save(tmpStore(), doc, choices).rubricas.find(r => r.codigo === '4001').saldoDevedor, 900000);
  choices[4001].saldoRodape = 'nenhum';
  assert.equal(save(tmpStore(), doc, choices).rubricas.find(r => r.codigo === '4001').saldoDevedor, null);
});

test('saldo do rodapé: um consignado e um saldo sem entidade reconhecível vinculam sozinhos; saldo na rubrica prevalece', () => {
  const unico = preview(comSaldo({ saldosRodape: rodape(['SALDO DEVEDOR', 321000]) }), confirmAll(mensal()));
  assert.equal(consig(unico).saldoDevedor, 321000);
  const proprio = preview(mensal(), confirmAll(mensal()));
  assert.equal(consig(proprio).saldoDevedor, 3000000);
  const ambos = preview({ ...mensal(), saldosRodape: rodape(['SALDO EMPRESTIMO BANCO ALFA', 1]) }, confirmAll(mensal()));
  assert.equal(consig(ambos).saldoDevedor, 3000000);
});

test('saldo do rodapé ligado dispara o aviso de divergência', () => {
  const view = preview(comSaldo({ saldosRodape: rodape(['SALDO EMPRESTIMO BANCO ALFA', 2500000]) }), confirmAll(mensal()));
  assert.equal(H.balanceDivergences(view.record, () => -2400000)[0].diferenca, 100000);
});

test('API de leitura: competência, ano, último mensal e totais por natureza', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, outro('ferias'));
  save(store, { ...mensal(), competencia: '2026-10' });
  save(store, outro('plr', { competencia: '2026-11' }));
  save(store, { ...mensal(), competencia: '2025-12' });
  const doc = store.read();
  assert.deepEqual(H.payslipsOfMonth(doc, '2026-09').map(p => p.tipo), ['mensal', 'ferias']);
  assert.deepEqual(H.payslipsOfMonth(doc, '2027-01'), []);
  assert.deepEqual(H.payslipsOfYear(doc, 2026).map(p => `${p.competencia}:${p.tipo}`),
    ['2026-09:mensal', '2026-09:ferias', '2026-10:mensal', '2026-11:plr']);
  assert.equal(H.payslipsOfYear(doc, '2025').length, 1);
  assert.equal(H.latestMonthly(doc).competencia, '2026-10');
  assert.equal(H.latestMonthly(tmpStore().read()), null);
  assert.deepEqual(H.natureTotals(doc, '2026-09'), {
    provento: 1200000, isento: 0, imposto: 210000, contribuicao: 10000, previdencia: 70000, saude: 0, consignado: 150000, outro: 0, compensacao: 0,
    bruto: 1200000, descontos: 440000, liquido: 760000 });
  assert.deepEqual(H.natureTotals(doc, '2027-01'), { provento: 0, isento: 0, imposto: 0, contribuicao: 0, previdencia: 0, saude: 0, consignado: 0, outro: 0,
    compensacao: 0, bruto: 0, descontos: 0, liquido: 0 });
});

test('API de leitura: está na fachada', () => {
  for (const name of ['payslipsOfMonth', 'payslipsOfYear', 'latestMonthly', 'natureTotals']) {
    assert.equal(typeof facade[name], 'function', name);
    assert.equal(facade[name], H[name]);
  }
});

// ─── férias lançadas em dois holerites: compensações, tipo férias e migração ─────────────────────

const rub = (codigo, descricao, tipo, valor, natureza = 'provento') =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });

/** Holerite de férias separado: A + B + C − IRRF, sem FGTS nem previdência (descontados só na folha mensal). */
function feriasSeparado() {
  return {
    ...mensal(), tipo: 'ferias', parcela: null, disponibilidade: '2026-09-01',
    periodoAquisitivo: { inicio: '2025-03-01', fim: '2026-02-28' }, periodoFruicao: { inicio: '2026-09-14', fim: '2026-09-28' },
    dataRetorno: '2026-09-29', fgtsRecolher: null, saldoFgts: null, baseFgts: null, baseInss: null, basePrevidencia: null, baseIrrf: null,
    baseIrrfFerias: 600000, saldosRodape: [],
    rubricas: [
      rub('9001', 'Gratif. de Férias 100%', 'vencimento', 300000), rub('9002', 'Grat férias abono', 'vencimento', 100000),
      rub('9003', 'Abono de férias 100%', 'vencimento', 200000), rub('9101', 'IRRF s/ Férias', 'desconto', 50000, 'imposto'),
    ],
    totalVencimentos: 600000, totalDescontos: 50000, liquido: 550000,
  };
}
/** Mensal da mesma competência: repete A, B, C como "reav." e os anula com descontos de mesmo valor. */
function mensalComReav() {
  return {
    ...mensal(), saldosRodape: [], fgtsRecolher: null,
    rubricas: [
      rub('0001', 'Salário', 'vencimento', 800000), rub('0010', 'Férias no mês', 'vencimento', 100000),
      rub('0101', 'Gratif. Férias 100% reav.', 'vencimento', 300000, 'outro'), rub('0102', 'Grat férias abono reav', 'vencimento', 100000, 'outro'),
      rub('0103', 'Abono de férias 100%-reav', 'vencimento', 200000, 'outro'), rub('0150', 'Prêmio Seguro de Vida', 'vencimento', 1000, 'outro'),
      rub('2001', 'Contrib. PREVIX s/ Férias', 'desconto', 15000, 'previdencia'), rub('2002', 'IRRF - Férias recálculo', 'desconto', 20000, 'imposto'),
      rub('2101', 'Desc. Gratif. Férias 100%', 'desconto', 300000, 'outro'), rub('2102', 'Abono de férias-adiantº', 'desconto', 100000, 'outro'),
      rub('2103', 'Abono de férias 100%-adia', 'desconto', 200000, 'outro'), rub('2150', 'Prêmio Seguro De Vida', 'desconto', 1000, 'outro'),
    ],
    totalVencimentos: 1501000, totalDescontos: 636000, liquido: 865000,
  };
}
const PAIRS = ['0101', '0102', '0103', '0150', '2101', '2102', '2103', '2150'];
const previewOf = (doc, store, choices = {}) => H.previewPayslip({ doc, store, loans: LOANS, balanceOf: () => null, choices });
const compensar = doc => Object.fromEntries(doc.rubricas.map(r =>
  [r.codigo, { natureza: PAIRS.includes(r.codigo) ? 'compensacao' : r.natureza }]));

test('compensacao é uma natureza válida, e os totais impressos continuam validados com ela', () => {
  assert.ok(H.NATURES.includes('compensacao'));
  const doc = mensalComReav();
  doc.rubricas = doc.rubricas.map(r => (PAIRS.includes(r.codigo) ? { ...r, natureza: 'compensacao' } : r));
  assert.deepEqual(H.validatePayslip(doc), []);
  assert.match(H.validatePayslip({ ...doc, totalDescontos: 1 }).join(), /soma dos descontos/);
});

test('prévia sugere compensacao para provento e desconto de mesmo valor com descrições relacionadas, lado a lado', () => {
  const view = previewOf(mensalComReav(), tmpStore());
  const nature = c => view.rubricas.find(r => r.codigo === c);
  for (const c of PAIRS) {
    assert.equal(nature(c).natureza, 'compensacao', c);
    assert.equal(nature(c).needsConfirmation, true, c);
  }
  for (const c of ['0001', '0010', '2001', '2002']) assert.notEqual(nature(c).natureza, 'compensacao', c);
  assert.deepEqual(view.pares.map(p => [p.vencimento.codigo, p.desconto.codigo, p.valor]).sort(),
    [['0101', '2101', 300000], ['0102', '2102', 100000], ['0103', '2103', 200000], ['0150', '2150', 1000]]);
  assert.equal(view.needsConfirmation, true);
});

test('mesmo valor sem descrição relacionada não vira par', () => {
  const doc = { ...mensalComReav(), rubricas: mensalComReav().rubricas.map(r => (r.codigo === '2150' ? { ...r, descricao: 'Mensalidade clube' } : r)) };
  const view = previewOf(doc, tmpStore());
  assert.equal(view.rubricas.find(r => r.codigo === '2150').natureza, 'outro');
  assert.equal(view.rubricas.find(r => r.codigo === '0150').natureza, 'outro');
  assert.equal(view.pares.length, 3);
});

test('aplicar exige confirmar a compensacao; confirmada vale nos meses seguintes por código', () => {
  const store = tmpStore();
  const doc = mensalComReav();
  assert.throws(() => H.applyPayslip({ doc, choices: {}, store, loans: LOANS }), (/** @type {any} */ e) => e.code === 'needsConfirmation' && PAIRS.every(c => e.codes.includes(c)));
  save(store, doc, compensar(doc));
  assert.equal(store.read().naturezas['2101'].natureza, 'compensacao');
  const next = previewOf({ ...doc, competencia: '2026-10' }, store);
  assert.equal(next.needsConfirmation, false);
  assert.equal(next.rubricas.find(r => r.codigo === '0101').natureza, 'compensacao');
});

test('o usuário pode manter "outro" explicitamente na prévia', () => {
  const doc = mensalComReav();
  const view = previewOf(doc, tmpStore(), { '0150': { natureza: 'outro' }, '2150': { natureza: 'outro' } });
  assert.equal(view.rubricas.find(r => r.codigo === '0150').natureza, 'outro');
  assert.equal(view.pares.length, 3);
});

test('migração: natureza "outro" já confirmada para códigos de par não muda sozinha; a prévia sugere compensacao e pede confirmação', () => {
  const store = tmpStore();
  const doc = mensalComReav();
  // registro antigo: tudo confirmado como "outro" nos códigos do par
  save(store, doc, Object.fromEntries(doc.rubricas.map(r => [r.codigo, { natureza: PAIRS.includes(r.codigo) ? 'outro' : r.natureza }])));
  assert.equal(store.read().naturezas['0101'].natureza, 'outro');
  assert.equal(store.read().holerites['2026-09:mensal'].rubricas.find(r => r.codigo === '0101').natureza, 'outro');
  const next = previewOf({ ...doc, competencia: '2026-10' }, store);
  assert.equal(store.read().naturezas['0101'].natureza, 'outro', 'a prévia não grava');
  assert.equal(next.rubricas.find(r => r.codigo === '0101').natureza, 'compensacao');
  assert.equal(next.rubricas.find(r => r.codigo === '0101').needsConfirmation, true);
  assert.throws(() => H.applyPayslip({ doc: { ...doc, competencia: '2026-10' }, choices: {}, store, loans: LOANS }), (/** @type {any} */ e) => e.code === 'needsConfirmation');
});

test('natureTotals: bruto e descontos sem compensacao; bruto − descontos = líquido impresso (férias + mensal)', () => {
  const store = tmpStore();
  const mensalDoc = mensalComReav();
  save(store, feriasSeparado(), { 9001: { natureza: 'provento' }, 9002: { natureza: 'provento' }, 9003: { natureza: 'provento' }, 9101: { natureza: 'imposto' } });
  save(store, mensalDoc, compensar(mensalDoc));
  const totals = H.natureTotals(store.read(), '2026-09');
  assert.equal(totals.compensacao, 2 * (300000 + 100000 + 200000 + 1000));
  assert.equal(totals.bruto, 600000 + 800000 + 100000);
  assert.equal(totals.descontos, 50000 + 15000 + 20000);
  assert.equal(totals.liquido, 550000 + 865000);
  assert.equal(totals.bruto - totals.descontos, totals.liquido);
  assert.equal(H.payrollSavings(H.payslipsOfMonth(store.read(), '2026-09')).previdencia, 15000);
});

test('holerite de férias: períodos, retorno e data de pagamento guardados; previdência e FGTS ausentes são null', () => {
  const store = tmpStore();
  const doc = feriasSeparado();
  assert.deepEqual(H.validatePayslip(doc), []);
  const record = save(store, doc, { 9001: { natureza: 'provento' }, 9002: { natureza: 'provento' }, 9003: { natureza: 'provento' }, 9101: { natureza: 'imposto' } });
  assert.deepEqual(record.periodoAquisitivo, { inicio: '2025-03-01', fim: '2026-02-28' });
  assert.deepEqual(record.periodoFruicao, { inicio: '2026-09-14', fim: '2026-09-28' });
  assert.equal(record.dataRetorno, '2026-09-29');
  assert.equal(record.disponibilidade, '2026-09-01');
  assert.equal(H.balanceDate(record), '2026-09-01');
  assert.equal(record.fgtsRecolher, null);
  assert.deepEqual(H.payrollSavings(record), { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 });
  // ausentes em qualquer tipo: null
  const mensalRecord = save(tmpStore(), mensal());
  assert.deepEqual([mensalRecord.periodoAquisitivo, mensalRecord.periodoFruicao, mensalRecord.dataRetorno], [null, null, null]);
});

test('períodos de férias malformados são recusados', () => {
  assert.match(H.validatePayslip({ ...feriasSeparado(), periodoAquisitivo: { inicio: '01/03/2025', fim: '2026-02-28' } }).join(), /periodoAquisitivo/);
  assert.match(H.validatePayslip({ ...feriasSeparado(), periodoFruicao: { inicio: '2026-09-28', fim: '2026-09-14' } }).join(), /periodoFruicao/);
  assert.match(H.validatePayslip({ ...feriasSeparado(), dataRetorno: 'amanhã' }).join(), /dataRetorno/);
});

/** Troca o hash da chave legada pelo de uma chave fictícia, só durante o teste.
 * @param {import('node:test').TestContext} t */
function injectLegacyKey(t) {
  const key = 'baseAntigaExemplo';
  const real = H.LEGACY_PENSION_BASE.sha256;
  H.LEGACY_PENSION_BASE.sha256 = createHash('sha256').update(key).digest('hex');
  t.after(() => { H.LEGACY_PENSION_BASE.sha256 = real; });
  return key;
}

test('chave legada: holerite gravado com o nome antigo é lido como basePrevidencia, sem perder o valor', t => {
  const legacy = injectLegacyKey(t);
  const old = () => ({ ...without(mensal(), 'basePrevidencia'), [legacy]: 800000 });
  const filePath = tmpFile();
  const key = `${mensal().competencia}:mensal`;
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 2, naturezas: {}, holerites: { [key]: old() } }));
  const slip = tmpStore(filePath).read().holerites[key];
  assert.equal(slip.basePrevidencia, 800000);
  assert.equal(legacy in slip, false);

  const store = tmpStore();
  save(store, old());
  assert.equal(store.read().holerites[key].basePrevidencia, 800000, 'leitura de PDF com a chave antiga');
});

test('chave legada: valor novo presente prevalece sobre o antigo', t => {
  const legacy = injectLegacyKey(t);
  const store = tmpStore();
  save(store, { ...mensal(), basePrevidencia: 700000, [legacy]: 800000 });
  assert.equal(store.read().holerites[`${mensal().competencia}:mensal`].basePrevidencia, 700000);
});

test('employerPayslipTypes lista só os holerites que somam FGTS ou contrapartida', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, outro('decimoTerceiro', { competencia: '2026-09', parcela: 2 }));
  save(store, outro('ferias', { fgtsRecolher: null }));
  assert.deepEqual(H.employerPayslipTypes(store.read(), '2026-09', []), ['mensal', 'decimoTerceiro']);
  assert.deepEqual(H.employerPayslipTypes(store.read(), '2026-08', []), []);
});
