'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildPayrollMonth, allocateExtraordinary, payslipCreditMonth, EXTRAORDINARY_SPLIT_DEFAULT,
  unrecordedPayrollInvestment,
  unrecordedPayrollInvestmentByGroup,
} = require('../actual/plano.js');
const { computeSavingsRateWithPayroll } = require('../actual/insights.js');

// Valores sintéticos, em centavos.
const rub = (codigo, tipo, valor, natureza, conta) => ({
  codigo, descricao: codigo, referencia: null, tipo, valor, natureza, saldoDevedor: null, ...(conta ? { conta } : {}),
});
function slip(tipo, competencia, disponibilidade, rubricas, liquido) {
  const venc = rubricas.filter(r => r.tipo === 'vencimento' && r.natureza !== 'compensacao').reduce((s, r) => s + r.valor, 0);
  const desc = rubricas.filter(r => r.tipo === 'desconto' && r.natureza !== 'compensacao').reduce((s, r) => s + r.valor, 0);
  return { competencia, tipo, parcela: null, rubricas, totalVencimentos: venc, totalDescontos: desc,
    liquido: liquido ?? venc - desc, disponibilidade };
}
const mensal = (extra = []) => slip('mensal', '2026-10', '2026-10-30', [
  rub('1', 'vencimento', 1_000_000, 'provento'),
  rub('2', 'desconto', 200_000, 'imposto'),
  rub('3', 'desconto', 100_000, 'consignado', 'emp1'),
  rub('4', 'desconto', 10_000, 'contribuicao'),
  rub('5', 'desconto', 50_000, 'previdencia'),
  rub('6', 'desconto', 7_000, 'saude'),
  rub('7', 'desconto', 3_000, 'outro'),
  rub('8', 'vencimento', 20_000, 'compensacao'),
  rub('9', 'desconto', 20_000, 'compensacao'),
  ...extra,
]);
const bonus = () => slip('plr', '2026-09', '2026-10-15', [rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto')]);

test('mês do holerite é o da disponibilidade; sem ela, a competência', () => {
  assert.equal(payslipCreditMonth({ competencia: '2026-09', disponibilidade: '2026-10-02' }), '2026-10');
  assert.equal(payslipCreditMonth({ competencia: '2026-09', disponibilidade: null }), '2026-09');
});

test('bruto − impostos do regular substitui o líquido; extraordinário sai da base', () => {
  const p = buildPayrollMonth({ payslips: [mensal(), bonus()], month: '2026-10' });
  assert.equal(p.state, 'regular');
  assert.equal(p.creditedNet, 1_000_000 - 200_000 - 100_000 - 10_000 - 50_000 - 7_000 - 3_000 + 300_000);
  assert.equal(p.regularBasis, 1_000_000 + 0 - 200_000 + 0); // compensação fora; só IRRF/INSS
  assert.equal(p.baseAdjustment, p.regularBasis - p.creditedNet);
  assert.deepEqual(p.extraordinary, [{ tipo: 'plr', competencia: '2026-09', liquido: 300_000 }]);
  assert.equal(p.extraordinaryNet, 300_000);
});

test('cada natureza vai ao pilar certo; compensação ignorada', () => {
  const p = buildPayrollMonth({ payslips: [mensal()], month: '2026-10' });
  // Sem extrato nem correção a composição é desconhecida: nada vira principal
  // nem encargo, e nada entra em Fixos.
  assert.deepEqual(p.fixed, {
    consignado: 0, contribuicao: 10_000, saude: 7_000, outro: 3_000,
    consignadoService: 100_000, consignadoPrincipal: 0, consignadoSemComposicao: 100_000, total: 20_000,
  });
  assert.equal(p.investment, 50_000);
});

test('extraordinário não soma desconto da folha aos pilares', () => {
  const p = buildPayrollMonth({ payslips: [mensal(), bonus()], month: '2026-10' });
  assert.equal(p.fixed.total, 20_000);
});

test('empregador sai só na linha própria, fora da base e dos pilares', () => {
  const employer = { patrocinadora: 40_000, fgts: 80_000, total: 120_000 + 50_000 };
  const p = buildPayrollMonth({ payslips: [mensal()], month: '2026-10', employer });
  assert.equal(p.employer, 120_000);
  assert.deepEqual(p.employerParts, { patrocinadora: 40_000, fgts: 80_000 });
  assert.equal(p.regularNet, 630_000);
  assert.equal(p.regularBasis, 800_000);
  assert.equal(p.fixed.total, 20_000);
  assert.equal(p.investment, 50_000);
});

test('empregador leva os tipos de holerite somados; sem eles, lista vazia', () => {
  const employer = { patrocinadora: 0, fgts: 80_000, types: ['mensal', 'decimoTerceiro'] };
  const p = buildPayrollMonth({ payslips: [mensal()], month: '2026-10', employer });
  assert.deepEqual(p.employerTypes, ['mensal', 'decimoTerceiro']);
  assert.deepEqual(buildPayrollMonth({ payslips: [mensal()], month: '2026-10' }).employerTypes, []);
});

test('mês sem holerite regular cai na regra atual e indica base sem holerite', () => {
  const only = buildPayrollMonth({ payslips: [bonus()], month: '2026-10' });
  assert.equal(only.state, 'none');
  assert.equal(only.baseAdjustment, 0);
  assert.equal(only.fixed.total, 0);
  assert.equal(only.investment, 0);
  assert.equal(buildPayrollMonth({ payslips: [mensal()], month: '2026-05' }).state, 'none');
});

/** Contrato com a prestação do mês separando encargos e amortização. */
function contractWith({ charges = 20_000, principal = 80_000, due = '2026-10-30' } = {}) {
  return { schemaVersion: 1, contas: { emp1: { contrato: {
    instituicao: 'Banco', numero: 'C1', amortizacao: /** @type {'SAC'} */ ('SAC'), indexador: null,
    juros: { taxa: 0.01, periodo: /** @type {'mensal'} */ ('mensal') }, prestacao: charges + principal,
    prazoRemanescente: 5, desconto: /** @type {'folha'} */ ('folha'), extratoEm: due,
  }, prestacoes: [{
    vencimento: due, pagamento: due, saldoAnterior: 500_000, juros: charges, correcao: 0,
    iof: 0, seguro: 0, taxas: 0, mora: 0, amortizacao: principal,
    amortizacaoJuros: charges + principal, fgts: null, prestacao: charges + principal,
    saldoApos: 500_000 - principal,
  }] } } };
}

test('consignado: principal é transferência e só os encargos identificados entram em Fixos', () => {
  // Achado P1: dos R$ 1.000 descontados, R$ 800 são amortização de principal e
  // R$ 200 são encargos. Só os encargos são despesa operacional.
  const p = buildPayrollMonth({ payslips: [mensal()], month: '2026-10', contractsDoc: contractWith() });
  assert.equal(p.fixed.consignadoService, 100_000);
  assert.equal(p.fixed.consignado, 20_000, 'Fixos recebe só os encargos');
  assert.equal(p.fixed.consignadoPrincipal, 80_000, 'o principal fica como transferência');
  assert.equal(p.fixed.total, 40_000, 'encargos 20.000 + contribuição 10.000 + saúde 7.000 + outro 3.000');
});

test('consignado sem encargo identificado não vira despesa operacional', () => {
  const p = buildPayrollMonth({ payslips: [mensal()], month: '2026-10' });
  assert.equal(p.fixed.consignado, 0, 'sem extrato não há encargo identificado');
  assert.equal(p.fixed.consignadoPrincipal, 0, 'nem principal comprovado');
  assert.equal(p.fixed.consignadoSemComposicao, 100_000);
  assert.equal(p.fixed.consignadoService, 100_000);
  assert.equal(p.fixed.total, 20_000);
});

const loanSplit = p => [p.fixed.consignado, p.fixed.consignadoPrincipal, p.fixed.consignadoSemComposicao,
  p.fixed.consignadoService];

test('consignado: extrato, correção e ausência de fonte classificam sem mudar o total da parcela', () => {
  const build = extra => loanSplit(buildPayrollMonth({ payslips: [mensal()], month: '2026-10', ...extra }));
  const correctionCharges = new Map([['emp1', 15_000]]);
  assert.deepEqual(build({ contractsDoc: contractWith() }), [20_000, 80_000, 0, 100_000]);
  assert.deepEqual(build({ correctionCharges }), [15_000, 85_000, 0, 100_000]);
  assert.deepEqual(build({}), [0, 0, 100_000, 100_000]);
  // Extrato manda sobre a correção; extrato sem a prestação do mês cai nela.
  assert.deepEqual(build({ contractsDoc: contractWith(), correctionCharges }), [20_000, 80_000, 0, 100_000]);
  assert.deepEqual(build({ contractsDoc: contractWith({ due: '2026-09-30' }), correctionCharges }), [15_000, 85_000, 0, 100_000]);
  // Correção maior que a prestação: limitada a ela.
  assert.deepEqual(build({ correctionCharges: new Map([['emp1', 150_000]]) }), [100_000, 0, 0, 100_000]);
});

test('consignado com lançamento categorizado no orçamento na mesma conta não soma a parte da folha', () => {
  const p = buildPayrollMonth({ payslips: [mensal()], month: '2026-10', loanPayments: [{ accountId: 'emp1', date: 20261030, amount: 100_000, expenseCategory: null }] });
  assert.equal(p.fixed.consignado, 0);
  assert.equal(p.fixed.total, 20_000);
  assert.equal(p.fixed.consignadoService, 0);
  assert.equal(p.regularLoanRecorded, 100_000);
  assert.deepEqual(p.skippedLoanAccounts, ['emp1']);
});

test('ajuste da base desconta só o líquido que entrou na receita', () => {
  // mensal: líquido 630.000; PLR: 300.000. Só o mensal foi lançado em categoria de renda.
  const p = buildPayrollMonth({ payslips: [mensal(), bonus()], month: '2026-10', incomeCredits: [630_000] });
  assert.equal(p.state, 'regular');
  assert.equal(p.baseAdjustment, p.regularBasis - 630_000);
  assert.equal(p.baseAdjustment, 170_000);
});

test('ajuste da base: crédito do extraordinário fora da receita não é descontado', () => {
  const p = buildPayrollMonth({ payslips: [mensal(), bonus()], month: '2026-10', incomeCredits: [630_000, 300_000] });
  assert.equal(p.baseAdjustment, p.regularBasis - (630_000 + 300_000));
  assert.equal(p.baseAdjustment, -130_000);
});

test('ajuste da base: holerite regular sem crédito em receita não ajusta (base sem holerite)', () => {
  const p = buildPayrollMonth({ payslips: [mensal(), bonus()], month: '2026-10', incomeCredits: [300_000] });
  assert.equal(p.state, 'none');
  assert.equal(p.baseAdjustment, 0);
});

test('ajuste da base: múltiplos mensais, só o recebido explica a folha conciliada', () => {
  // Dois holerites regulares no mês (mensal de 630.000 + adiantamento de
  // 200.000); só o mensal entrou como crédito de renda. O total dos holerites
  // continua disponível, mas a parte conciliada é o recorte que explica a base.
  const adiantamento = slip('mensal', '2026-10', '2026-10-30', [
    rub('1', 'vencimento', 300_000, 'provento'),
    rub('2', 'desconto', 100_000, 'imposto'),
  ]);
  const p = buildPayrollMonth({ payslips: [mensal(), adiantamento], month: '2026-10', incomeCredits: [630_000] });
  assert.equal(p.state, 'regular');
  assert.equal(p.regularNet, 830_000);
  assert.equal(p.regularBasis, 1_000_000);
  assert.equal(p.matchedRegularNet, 630_000);
  assert.equal(p.matchedRegularBasis, 800_000);
  assert.equal(p.baseAdjustment, p.matchedRegularBasis - 630_000);
});

test('ajuste da base: com valores iguais, o crédito casa primeiro com a folha regular', () => {
  // Dois holerites de mesmo líquido (regular e PLR); só um crédito de 630.000 na receita.
  const igual = slip('plr', '2026-09', '2026-10-15', [
    rub('1', 'vencimento', 630_000, 'provento'),
  ]);
  const p = buildPayrollMonth({ payslips: [igual, mensal()], month: '2026-10', incomeCredits: [630_000] });
  assert.equal(p.state, 'regular');
  assert.equal(p.baseAdjustment, p.regularBasis - 630_000);
});

test('aporte da previdência lançado na mesma conta não é somado de novo; aporte extra não some', () => {
  const item = (valor, conta = null) => ({ valor, conta });
  assert.equal(unrecordedPayrollInvestment([item(50_000, 'inv')], [50_000], 'inv'), 0);
  assert.equal(unrecordedPayrollInvestment([item(50_000, 'inv')], [50_000, 20_000], 'inv'), 0);
  assert.equal(unrecordedPayrollInvestment([item(50_000, 'inv')], [20_000], 'inv'), 50_000);
  assert.equal(unrecordedPayrollInvestment([item(30_000, 'inv'), item(20_000, 'inv')], [50_000], 'inv'), 0);
  assert.equal(unrecordedPayrollInvestment([item(30_000, 'inv'), item(20_000, 'inv')], [30_000], 'inv'), 20_000);
  assert.equal(unrecordedPayrollInvestment([], [50_000], 'inv'), 0);
});

test('previdência com destino distinto ou desconhecido não é suprimida por valor igual', () => {
  const item = (valor, conta = null) => ({ valor, conta });
  // Destino em outra conta: o aporte na corretora é outro dinheiro.
  assert.equal(unrecordedPayrollInvestment([item(50_000, 'pension')], [50_000], 'inv'), 50_000);
  // Sem vínculo não há como provar que o aporte é o mesmo.
  assert.equal(unrecordedPayrollInvestment([item(50_000)], [50_000], 'inv'), 50_000);
  // Destinos mistos: só a rubrica da conta comparada pode consumir o aporte.
  assert.equal(unrecordedPayrollInvestment([item(30_000, 'inv'), item(20_000, 'pension')], [50_000], 'inv'), 50_000);
  assert.equal(unrecordedPayrollInvestment([item(30_000, 'inv'), item(20_000, 'pension')], [30_000], 'inv'), 20_000);
});

test('aporte agregado por folha casa a regular e cada extraordinária sem consumir o mesmo lançamento', () => {
  const item = (valor, conta = 'inv') => ({ valor, conta });
  const regular = [item(10_000), item(20_000)];
  const extra = [item(15_000)];
  // Regular lançada como 30.000 e a extraordinária como 15.000: nada falta.
  assert.equal(unrecordedPayrollInvestment([regular, extra], [30_000, 15_000], 'inv'), 0);
  // Agregado total do mês também reconhece as duas folhas.
  assert.equal(unrecordedPayrollInvestment([regular, extra], [45_000], 'inv'), 0);
  // Itens isolados continuam suportados.
  assert.equal(unrecordedPayrollInvestment([regular, extra], [10_000, 20_000, 15_000], 'inv'), 0);
  // Nada lançado: toda a previdência das duas folhas entra.
  assert.equal(unrecordedPayrollInvestment([regular, extra], [], 'inv'), 45_000);
  // Um aporte só da regular não pode cobrir a extraordinária.
  assert.equal(unrecordedPayrollInvestment([regular, extra], [30_000], 'inv'), 15_000);
});

test('casamento global não deixa o agregado de uma folha consumir o lançamento individual de outra', () => {
  const item = (valor, conta = 'inv') => ({ valor, conta });
  const regular = [item(10_000), item(20_000)];
  const extra = [item(30_000)];
  // Os três lançamentos individuais cobrem as três rubricas. O agregado da regular (30.000) não
  // pode consumir o lançamento da extraordinária (30.000) e deixar 30.000 "não lançados".
  assert.equal(unrecordedPayrollInvestment([regular, extra], [10_000, 20_000, 30_000], 'inv'), 0);
  // Com dois lançamentos de 30.000, o agregado da regular e a rubrica da extraordinária coexistem.
  assert.equal(unrecordedPayrollInvestment([regular, extra], [30_000, 30_000], 'inv'), 0);
});

test('unrecordedPayrollInvestmentByGroup atribui o que falta a cada folha', () => {
  const item = (valor, conta = 'inv') => ({ valor, conta });
  const regular = [item(50_000, 'inv')];
  const extra = [item(30_000, 'inv')];
  assert.deepEqual(unrecordedPayrollInvestmentByGroup([regular, extra], [], 'inv'), [50_000, 30_000]);
  assert.deepEqual(unrecordedPayrollInvestmentByGroup([regular, extra], [30_000], 'inv'), [50_000, 0]);
  assert.deepEqual(unrecordedPayrollInvestmentByGroup([regular, extra], [50_000], 'inv'), [0, 30_000]);
  assert.deepEqual(unrecordedPayrollInvestmentByGroup([regular, extra], [80_000], 'inv'), [0, 0]);
  assert.deepEqual(unrecordedPayrollInvestmentByGroup([item(50_000, 'outra')], [50_000], 'inv'), [50_000]);
});

test('investmentGroups separa a folha regular agregada de cada extraordinária', () => {
  const decimo = slip('decimoTerceiro', '2026-10', '2026-10-28', [
    rub('20', 'vencimento', 400_000, 'provento'),
    rub('5', 'desconto', 30_000, 'previdencia'),
  ]);
  const p = buildPayrollMonth({ payslips: [mensal(), decimo], month: '2026-10' });
  assert.deepEqual(p.investmentGroups, [[{ valor: 50_000, conta: null }], [{ valor: 30_000, conta: null }]]);
  assert.equal(p.extraordinaryInvestment, 30_000);
});

test('investmentItems preserva a conta de destino resolvida por rubrica', () => {
  const p = buildPayrollMonth({
    payslips: [mensal()], month: '2026-10',
    pensionLinks: { 5: { natureza: 'previdencia', conta: 'pension' } },
    pensionAccounts: [{ id: 'pension', papel: 'previdencia' }],
  });
  assert.deepEqual(p.investmentItems, [{ valor: 50_000, conta: 'pension' }]);
  assert.equal(p.investment, 50_000);
  const semVinculo = buildPayrollMonth({ payslips: [mensal()], month: '2026-10' });
  assert.deepEqual(semVinculo.investmentItems, [{ valor: 50_000, conta: null }]);
});

test('taxa de poupança com a folha soma só o empregador (previdência do participante já está na base)', () => {
  const report = { income: { effective: 1_000_000 }, investimento: { spent: 100_000 }, reserva: { spent: 0 } };
  const r = computeSavingsRateWithPayroll(report, { previdencia: 50_000, patrocinadora: 40_000, fgts: 80_000 });
  assert.equal(r.rate, Math.round((100_000 + 120_000) / (1_000_000 + 120_000) * 100));
  assert.equal(r.employer, 120_000);
  assert.equal(r.previdencia, undefined);
});

const month = (m, extra, fixedSpent, freeSpent, base) => ({ month: m, extraordinary: extra, fixedSpent, guiltFreeSpent: freeSpent, base });

test('abatimento: excedente menor que o extraordinário, o resto vai para 50/30/20', () => {
  // base 1.000.000; teto fixos 70% = 700.000; teto livre 20% = 200.000
  const out = allocateExtraordinary({
    months: [month('2026-04', [{ tipo: 'ferias', liquido: 500_000 }], 800_000, 250_000, 1_000_000)],
    ceilings: { fixed: 0.7, guiltFree: 0.2 },
  });
  const [m] = out.months;
  assert.equal(m.excess, 100_000 + 50_000);
  assert.equal(m.consumed, 150_000);
  assert.equal(m.remaining, 350_000);
  assert.deepEqual(out.total, { extraordinary: 500_000, consumed: 150_000, remaining: 350_000 });
  assert.deepEqual(out.split, { reserve: 175_000, investment: 105_000, guiltFree: 70_000 });
});

test('abatimento: excedente maior que o extraordinário fica limitado a ele', () => {
  const out = allocateExtraordinary({
    months: [month('2026-04', [{ tipo: 'plr', liquido: 100_000 }], 900_000, 400_000, 1_000_000)],
    ceilings: { fixed: 0.7, guiltFree: 0.2 },
  });
  assert.equal(out.months[0].excess, 400_000);
  assert.equal(out.months[0].consumed, 100_000);
  assert.equal(out.months[0].remaining, 0);
  assert.deepEqual(out.split, { reserve: 0, investment: 0, guiltFree: 0 });
});

test('divisão customizada e destino dívida; arredondamento fecha no total', () => {
  const out = allocateExtraordinary({
    months: [month('2026-03', [{ tipo: 'plr', liquido: 100_001 }], 0, 0, 1_000_000)],
    ceilings: { fixed: 0.7, guiltFree: 0.2 },
    split: { reserve: 0.6, investment: 0.1, guiltFree: 0.3 },
    destination: 'debt',
  });
  assert.equal(out.destination, 'debt');
  assert.equal(out.split.reserve + out.split.investment + out.split.guiltFree, 100_001);
  assert.equal(out.split.reserve, 60_001);
});

test('mês sem extraordinário não entra na lista; padrão é 50/30/20', () => {
  assert.deepEqual(EXTRAORDINARY_SPLIT_DEFAULT, { reserve: 0.5, investment: 0.3, guiltFree: 0.2 });
  const out = allocateExtraordinary({ months: [month('2026-05', [], 0, 0, 1)], ceilings: { fixed: 0.7, guiltFree: 0.2 } });
  assert.deepEqual(out.months, []);
});

test('destino da metade "Reserva ou dívida cara" segue a escada Dívida × Reserva', () => {
  const { extraordinaryDestination } = require('../actual/divida-ou-reserva.js');
  assert.equal(extraordinaryDestination([{ id: 'rotativo', cap: 1000 }, { id: 'reserva-minima', cap: 5000 }]), 'debt');
  assert.equal(extraordinaryDestination([{ id: 'rotativo', cap: 0 }, { id: 'reserva-minima', cap: 5000 }, { id: 'parceladas', cap: 900 }]), 'reserve');
  assert.equal(extraordinaryDestination([{ id: 'reserva-minima', cap: 0 }, { id: 'parceladas', cap: 900 }]), 'debt');
  assert.equal(extraordinaryDestination([]), 'reserve');
});
