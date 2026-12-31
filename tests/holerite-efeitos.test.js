'use strict';
// Efeito de cada rubrica da folha nas visões de caixa, econômica e patrimonial. Dados sintéticos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { effectsOfMonth, fgtsProven } = require('../actual/holerite-efeitos.js');
const { buildPayrollMonth } = require('../actual/plano.js');

const MONTH = '2026-04';
const CONTAS = [{ id: 'prev', papel: 'previdencia', contrapartida: 0.5, contrapartidaTeto: null }];

const rubrica = (codigo, tipo, natureza, valor, extra = {}) => ({ codigo, descricao: `Rubrica ${codigo}`,
  referencia: null, tipo, natureza, valor, saldoDevedor: null, ...extra });

const RUBRICAS = [
  rubrica('10', 'vencimento', 'provento', 1000000),
  rubrica('20', 'desconto', 'imposto', 100000, { descricao: 'INSS' }),
  rubrica('21', 'desconto', 'imposto', 150000, { descricao: 'IRRF' }),
  rubrica('30', 'desconto', 'previdencia', 50000),
  rubrica('40', 'desconto', 'consignado', 80000, { conta: 'emp' }),
  rubrica('50', 'desconto', 'saude', 20000),
];

/** Folha que fecha: o líquido sai das próprias rubricas. */
function folha(tipo = 'mensal', rubricas = RUBRICAS, extra = {}) {
  const soma = lado => rubricas.filter(r => r.tipo === lado).reduce((s, r) => s + r.valor, 0);
  return { competencia: MONTH, tipo, parcela: null, disponibilidade: `${MONTH}-30`, rubricas,
    totalVencimentos: soma('vencimento'), totalDescontos: soma('desconto'),
    liquido: soma('vencimento') - soma('desconto'), fgtsRecolher: 80000, ...extra };
}

const parcela = (juros, extra = {}) => ({ numero: 1, vencimento: `${MONTH}-30`, pagamento: null, juros,
  correcao: 0, iof: 0, seguro: 1000, taxas: 0, mora: 0, ...extra });
const contratos = prestacoes => /** @type {any} */ ({ schemaVersion: 1, contas: { emp: { contrato: { numero: '1' }, prestacoes } } });

const mes = (extra = {}) => ({ aportes: [], investmentAccountId: 'prev', ...extra });
const evidencia = (extra = {}) => ({ contas: CONTAS, contractsDoc: null, months: { [MONTH]: mes() },
  fgtsStatement: {}, ...extra });

function efeitos(slips, evidence = evidencia(), naturezas = {}) {
  const map = effectsOfMonth({ payslips: slips, month: MONTH, naturezas, evidence });
  return slips.map(slip => map.get(slip));
}
const um = (evidence, slip = folha()) => efeitos([slip], evidence)[0];
const item = (out, codigo) => out.rubricas.find(r => r.rubrica === codigo);

test('imposto é despesa econômica, separado em INSS e IRRF; a renda econômica é líquida deles', () => {
  const out = um();
  assert.deepEqual(['20', '21'].map(c => [item(out, c).economic, item(out, c).tributo, item(out, c).wealth]),
    [['economicExpense', 'inss', 0], ['economicExpense', 'irrf', 0]]);
  assert.equal(item(out, '10').economic, 'economicIncome');
  assert.equal(out.ponte.rendaEconomica, 750000);
});

test('F02.2: retenção já está fora do líquido, não é novo débito; líquido + retenções fecha o bruto', () => {
  const out = um();
  for (const codigo of ['20', '21', '30', '40', '50']) assert.equal(item(out, codigo).cash, 'retido', codigo);
  assert.equal(item(out, '10').cash, 'noLiquido');
  assert.deepEqual(out.ponte, { bruto: 1000000, liquido: 600000, impostos: 250000, retencoes: 150000,
    compensacao: 0, rendaEconomica: 750000, rendaEconomicaReconhecida: 750000, residual: 0 });
});

test('ponte: compensação fica à parte e o que não fecha aparece no residual', () => {
  const slip = folha('mensal', [rubrica('10', 'vencimento', 'provento', 500000),
    rubrica('11', 'vencimento', 'compensacao', 10000), rubrica('60', 'desconto', 'compensacao', 40000)]);
  const out = um(evidencia(), { ...slip, liquido: slip.liquido - 100 });
  assert.deepEqual([out.ponte.bruto, out.ponte.retencoes, out.ponte.compensacao, out.ponte.residual],
    [500000, 0, 30000, 100]);
  assert.deepEqual([item(out, '60').economic, item(out, '60').cash], ['neutro', 'retido']);
});

test('restituição de IRRF paga como vencimento reduz o imposto, não é receita', () => {
  const out = um(evidencia(), folha('mensal', [rubrica('15', 'vencimento', 'provento', 1000,
    { descricao: 'Rest. IRRF Retido' })]));
  assert.deepEqual([item(out, '15').economic, item(out, '15').tributo, item(out, '15').estorno],
    ['economicExpense', 'irrf', true]);
});

test('previdência é savingsContribution e patrimônio', () => {
  const out = um();
  assert.deepEqual([item(out, '30').economic, item(out, '30').wealth, item(out, '30').natureza],
    ['savingsContribution', 50000, 'observed']);
  assert.equal(item(out, '30').reconhecidoEm, undefined);
});

test('F02.4: consignado sem extrato do contrato tem composição desconhecida, não 100% principal', () => {
  const out = um();
  assert.deepEqual([item(out, '40').composicao, item(out, '40').wealth, item(out, '40').economic],
    ['desconhecida', null, 'debtService']);
  assert.equal(out.wealthBridge.principalConsignado, 0);
  assert.equal(out.wealthBridge.composicaoDesconhecida, 80000);
  const semJuros = um(evidencia({ contractsDoc: contratos([parcela(null)]) }));
  assert.equal(item(semJuros, '40').composicao, 'desconhecida');
});

test('consignado com extrato separa principal e juros, com os mesmos encargos do Plano', () => {
  const contractsDoc = contratos([parcela(29000)]);
  const out = um(evidencia({ contractsDoc }));
  assert.deepEqual(item(out, '40').composicao,
    { principal: 50000, juros: 29000, outrosEncargos: 1000, fonte: 'extrato_do_contrato' });
  assert.equal(item(out, '40').wealth, 50000);
  const plano = buildPayrollMonth({ payslips: [folha()], month: MONTH, contractsDoc }).fixed;
  assert.deepEqual([plano.consignado, plano.consignadoPrincipal], [30000, 50000]);
});

test('os encargos da parcela valem uma vez por conta no mês, mesmo em duas rubricas e duas folhas', () => {
  const duas = [rubrica('40', 'desconto', 'consignado', 20000, { conta: 'emp' }),
    rubrica('41', 'desconto', 'consignado', 15000, { conta: 'emp' })];
  const slips = [folha('ferias', [rubrica('42', 'desconto', 'consignado', 10000, { conta: 'emp' })]),
    folha('mensal', duas)];
  const [ferias, mensal] = efeitos(slips, evidencia({ contractsDoc: contratos([parcela(29000)]) }));
  const juros = o => o.rubricas.filter(r => r.composicao).map(r => r.composicao.juros + r.composicao.outrosEncargos);
  assert.deepEqual(juros(mensal), [20000, 10000]);
  assert.deepEqual(juros(ferias), [0]);
});

test('F02.3: aporte já lançado é marcado e não conta de novo no patrimônio', () => {
  const out = um(evidencia({ months: { [MONTH]: mes({ aportes: [50000] }) } }));
  assert.equal(item(out, '30').reconhecidoEm, 'aporteLancado');
  assert.equal(out.wealthBridge.previdencia, 50000);
  assert.equal(out.wealthBridge.jaReconhecido, 50000);
  assert.equal(out.wealthBridge.aReconhecer, out.wealthBridge.total - 50000);
});

test('F02.3: um aporte só reconhece uma rubrica; o total lançado junto reconhece todas', () => {
  const slip = folha('mensal', [rubrica('30', 'desconto', 'previdencia', 50000),
    rubrica('31', 'desconto', 'previdencia', 50000)]);
  const marcas = aportes => um(evidencia({ months: { [MONTH]: mes({ aportes }) } }), slip)
    .rubricas.filter(r => r.tipo === 'desconto').map(r => r.reconhecidoEm ?? null);
  assert.deepEqual(marcas([50000]), ['aporteLancado', null]);
  assert.deepEqual(marcas([100000]), ['aporteLancado', 'aporteLancado']);
});

test('F02.3: aporte em outra conta não é o mesmo dinheiro; folha extra usa só o que sobrou', () => {
  const outra = um(evidencia({ months: { [MONTH]: mes({ aportes: [50000], investmentAccountId: 'x' }) } }));
  assert.equal(item(outra, '30').reconhecidoEm, undefined);
  const slips = [folha('plr', [rubrica('32', 'desconto', 'previdencia', 50000)]), folha()];
  const [plr, mensal] = efeitos(slips, evidencia({ months: { [MONTH]: mes({ aportes: [50000] }) } }));
  assert.equal(item(mensal, '30').reconhecidoEm, 'aporteLancado');
  assert.equal(item(plr, '32').reconhecidoEm, undefined);
});

test('F02.3: consignado já orçado é marcado como reconhecido', () => {
  const out = um(evidencia({ contractsDoc: contratos([parcela(29000)]),
    months: { [MONTH]: mes({ loanPayments: [{ accountId: 'emp', date: 20260430, amount: 80000, expenseCategory: null }] }) } }));
  assert.equal(item(out, '40').reconhecidoEm, 'consignadoOrcado');
  assert.equal(out.wealthBridge.jaReconhecido, 50000);
});

test('sem leitura do orçamento o reconhecimento é desconhecido, nunca zero', () => {
  const out = um(evidencia({ months: null, fgtsStatement: null }));
  assert.equal(out.reconhecimentoDisponivel, false);
  assert.deepEqual([out.wealthBridge.jaReconhecido, out.wealthBridge.aReconhecer], [null, null]);
  assert.equal(um().reconhecimentoDisponivel, true);
});

test('F02.5: FGTS e contrapartida ficam fora do caixa e só entram no patrimônio', () => {
  const out = um();
  for (const [codigo, valor] of [['fgts', 80000], ['patronal', 25000]]) {
    const linha = item(out, codigo);
    assert.deepEqual([linha.tipo, linha.valor, linha.cash, linha.economic, linha.wealth],
      ['empregador', valor, 'fora', null, valor], String(codigo));
  }
  assert.equal(out.ponte.liquido, 600000);
  assert.equal(out.ponte.bruto, 1000000);
});

test('D4: contrapartida por percentual e FGTS sem extrato saem estimated', () => {
  const out = um();
  assert.deepEqual([item(out, 'patronal').natureza, item(out, 'fgts').natureza], ['estimated', 'estimated']);
  assert.equal(out.wealthBridge.natureza, 'estimated');
  const comExtrato = um(evidencia({ fgtsStatement: { [MONTH]: 80000 } }));
  assert.deepEqual([item(comExtrato, 'patronal').natureza, item(comExtrato, 'fgts').natureza],
    ['estimated', 'observed']);
  assert.equal(item(um(evidencia({ fgtsStatement: { [MONTH]: 70000 } })), 'fgts').natureza, 'estimated');
});

test('D8: previdência e FGTS de folha não regular entram em savingsContribution com o tipo', () => {
  const out = um(evidencia(), folha('decimoTerceiro'));
  assert.equal(out.tipoFolha, 'decimoTerceiro');
  assert.deepEqual(out.savingsContribution, { total: 155000, previdencia: 50000, patronal: 25000,
    fgts: 80000, tipoFolha: 'decimoTerceiro', natureza: 'estimated' });
});

test('fgtsProven: só competência com linha do extrato, somando também o lançado pelo holerite', () => {
  const linha = (importedId, amount) => ({ importedId, amount });
  assert.deepEqual(fgtsProven([
    linha('fgts-extrato:linha:2026-06-01:2026-05-07:deposito:2026-04:70000:1|holerite:2026-04:mensal:fgts', 70000),
    linha('holerite:2026-04:ferias:fgts', 10000),
    linha('holerite:2026-03:mensal:fgts', 80000),
    linha(null, 5),
  ]), { '2026-04': 80000 });
});
