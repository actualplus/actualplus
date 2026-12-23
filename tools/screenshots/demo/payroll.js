'use strict';
// @ts-check
// Holerites dela (persona em `ledger.js`): a página Holerite os lê pelo store real
// e confere o líquido contra o crédito do salário no Banco Aurora — o mesmo
// valor que o livro lança. Rubricas genéricas, nenhum CPF, matrícula ou CNPJ.

const { addMonths, businessDay } = require('./catalog.js');

const BANK = '999';
const SALARY_ACCOUNT = 'aurora';
/** Competências importadas: jun/25–mai/26. */
const FIRST_SLIP = '2025-06';
const LAST_SLIP = '2026-05';
const VACATION_MONTH = '2026-04';
const DEPENDENT_DEDUCTION = 18959;

/** Base e teto do INSS por ano (centavos). @param {string} month */
function _year(month) {
  return month >= '2026-01'
    ? { base: 970000, role: 59000, inssCap: 98807 }
    : { base: 924000, role: 56000, inssCap: 95162 };
}

/** IRRF mensal pela tabela progressiva (faixa de 27,5%). @param {number} taxable */
function _irrf(taxable) {
  return Math.max(0, Math.round(taxable * 0.275 - 90873));
}

/** Data em que a competência é paga: dia 5 do mês seguinte, recuado do fim de semana. @param {string} month */
function payDate(month) {
  return businessDay(`${addMonths(month, 1)}-05`);
}

/** @param {string} codigo @param {string} descricao @param {'vencimento'|'desconto'} tipo
 * @param {number} valor @param {string} natureza @param {string|null} [referencia] */
function _rubric(codigo, descricao, tipo, valor, natureza, referencia = null) {
  return { codigo, descricao, referencia, tipo, valor, natureza, saldoDevedor: null };
}

/** @param {Record<string, any>} fields @returns {Record<string, any>} */
function _payslip(fields) {
  const gross = fields.rubricas.filter(r => r.tipo === 'vencimento').reduce((s, r) => s + r.valor, 0);
  const deductions = fields.rubricas.filter(r => r.tipo === 'desconto').reduce((s, r) => s + r.valor, 0);
  return {
    parcela: null, totalVencimentos: gross, totalDescontos: deductions, liquido: gross - deductions,
    baseIrrf: null, baseIrrfFerias: null, aliquotaIrrf: null, dependentesIrrf: 1,
    saldoFgts: null, fgtsRecolher: null, basePrevidencia: null, baseFgts: null, baseInss: null,
    capitalSegurado: null, saldoEmprestimoPrevidencia: null,
    periodoAquisitivo: null, periodoFruicao: null, dataRetorno: null, bancoCredito: BANK,
    ...fields,
  };
}

/** Holerite mensal da competência. @param {string} month @returns {Record<string, any>} */
function monthlySlip(month) {
  const { base, role, inssCap } = _year(month);
  const gross = base + role;
  const irrf = _irrf(gross - inssCap - DEPENDENT_DEDUCTION);
  return _payslip({
    competencia: month, tipo: 'mensal', disponibilidade: payDate(month),
    rubricas: [
      _rubric('0001', 'SALARIO BASE', 'vencimento', base, 'provento', '30,00'),
      _rubric('0002', 'GRATIFICACAO DE FUNCAO', 'vencimento', role, 'provento'),
      _rubric('1001', 'INSS', 'desconto', inssCap, 'imposto', '14,00'),
      _rubric('1002', 'IRRF', 'desconto', irrf, 'imposto', '27,50'),
    ],
    fgtsRecolher: Math.round(gross * 0.08), baseFgts: gross, baseInss: gross,
  });
}

/** 13º em duas parcelas: a 1ª sem desconto (novembro), a 2ª com INSS e IRRF (dezembro).
 * @returns {Array<Record<string, any>>} */
function thirteenthSlips() {
  const { base, role, inssCap } = _year('2025-12');
  const gross = base + role;
  const half = Math.round(gross / 2);
  const irrf = _irrf(gross - inssCap - DEPENDENT_DEDUCTION);
  const first = _payslip({
    competencia: '2025-11', tipo: 'decimoTerceiro', parcela: 1, disponibilidade: '2025-11-28',
    rubricas: [_rubric('0301', '13 SALARIO - ADIANTAMENTO', 'vencimento', half, 'provento')],
    fgtsRecolher: Math.round(half * 0.08), baseFgts: half,
  });
  const second = _payslip({
    competencia: '2025-12', tipo: 'decimoTerceiro', parcela: 2, disponibilidade: '2025-12-19',
    rubricas: [
      _rubric('0302', '13 SALARIO - INTEGRAL', 'vencimento', gross, 'provento'),
      _rubric('1003', 'INSS 13 SALARIO', 'desconto', inssCap, 'imposto'),
      _rubric('1004', 'IRRF 13 SALARIO', 'desconto', irrf, 'imposto'),
      _rubric('1005', 'ADIANTAMENTO 13 SALARIO', 'desconto', half, 'compensacao'),
    ],
    fgtsRecolher: Math.round(half * 0.08), baseFgts: half,
  });
  return [first, second];
}

/** Terço constitucional das férias de abril, pago no início do gozo. @returns {Record<string, any>} */
function vacationSlip() {
  const { base, role } = _year(VACATION_MONTH);
  const third = Math.round((base + role) / 3);
  return _payslip({
    competencia: VACATION_MONTH, tipo: 'ferias', disponibilidade: '2026-04-01',
    periodoFruicao: { inicio: '2026-04-06', fim: '2026-04-25' },
    rubricas: [
      _rubric('0401', '1/3 CONSTITUCIONAL DE FERIAS', 'vencimento', third, 'provento'),
      _rubric('1006', 'IRRF FERIAS', 'desconto', Math.round(third * 0.275), 'imposto', '27,50'),
    ],
  });
}

/** Todos os holerites importados, do mais antigo ao mais novo. @returns {Array<Record<string, any>>} */
function payslips() {
  const slips = [];
  for (let month = FIRST_SLIP; month <= LAST_SLIP; month = addMonths(month, 1)) slips.push(monthlySlip(month));
  return [...slips, ...thirteenthSlips(), vacationSlip()]
    .sort((a, b) => a.disponibilidade.localeCompare(b.disponibilidade));
}

/** Documento do store de holerites (`actual/holerite.js`), com o saldo do FGTS impresso.
 * @param {(iso: string) => number} fgtsBalanceAt saldo da conta FGTS no fim do dia */
function payslipDocument(fgtsBalanceAt) {
  /** @type {Record<string, any>} */
  const holerites = {};
  for (const slip of payslips()) {
    holerites[`${slip.competencia}:${slip.tipo}`] = { ...slip, saldoFgts: slip.tipo === 'mensal' ? fgtsBalanceAt(slip.disponibilidade) : null };
  }
  return { schemaVersion: 2, naturezas: {}, holerites, bancos: { [BANK]: { conta: SALARY_ACCOUNT } } };
}

module.exports = { payslips, payslipDocument, monthlySlip, payDate, SALARY_ACCOUNT };
