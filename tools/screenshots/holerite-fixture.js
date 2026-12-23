'use strict';
// @ts-check

// Payload sintético de GET /api/holerite para as capturas da página Holerite.
// Nenhum nome, empregador, fonte pagadora, CPF/CNPJ, matrícula ou valor real: só competência, rubricas
// genéricas e valores inventados em centavos. O documento sai das mesmas funções que o servidor usa
// (raio-x, histórico, resumo), então a tela recebe exatamente o formato de produção.
//
// Calendário: a competência M é paga no quinto dia do mês seguinte (recuado para o dia útil anterior se cair
// no fim de semana). O volume de dados escolhe o dia do mês e quantas competências já foram importadas:
//   poucos — início do mês, antes do pagamento: 2 holerites, líquido ainda por chegar;
//   alguns — meio do mês: 6 holerites, líquido conferido;
//   muitos — dia do pagamento: 12 holerites, líquido conferido com o crédito do dia.

const { salaryXray } = require('../../actual/holerite-raio-x.js');
const core = require('../../actual/holerite.js');

/** Cenários: `now` é o dia do mês em que a tela é aberta; `months`, quantos holerites já foram importados. */
const VOLUMES = {
  poucos: { now: '2026-06-02', months: 2 },
  alguns: { now: '2026-06-12', months: 6 },
  muitos: { now: '2026-06-05', months: 12 },
};

const BANK = '999';
const ACCOUNT = { id: 'conta-salario', name: 'Banco Aurora' };

/** @param {string} month AAAA-MM @param {number} delta */
function addMonths(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Data de pagamento da competência: dia 5 do mês seguinte, recuado de sábado/domingo. @param {string} month */
function payDate(month) {
  const [y, m] = addMonths(month, 1).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 5));
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Horas extras só em alguns meses, para a variação por rubrica aparecer no raio-x. @type {Record<string, number>} */
const OVERTIME = { '2025-09': 21000, '2026-01': 35000, '2026-04': 28000 };

/** @param {string} month AAAA-MM @returns {import('../../actual/holerite.js').Payslip} */
function buildPayslip(month) {
  const raised = month >= '2026-01';
  const base = raised ? 800000 : 760000;
  const role = raised ? 100000 : 90000;
  const overtime = OVERTIME[month] ?? 0;
  const gross = base + role + overtime;
  const inss = raised ? 90000 : 88000;
  const irrf = (raised ? 120000 : 100000) + Math.round(overtime * 0.275);
  const pension = Math.round(base * 0.0625);
  const loan = 150000;
  const dues = 10000;
  /** @type {import('../../actual/holerite.js').Rubric[]} */
  const rubricas = [
    { codigo: '0001', descricao: 'SALARIO BASE', referencia: '30,00', tipo: 'vencimento', valor: base, natureza: 'provento', saldoDevedor: null },
    { codigo: '0002', descricao: 'ADICIONAL DE FUNCAO', referencia: null, tipo: 'vencimento', valor: role, natureza: 'provento', saldoDevedor: null },
    ...(overtime ? [{ codigo: '0003', descricao: 'HORAS EXTRAS 50%', referencia: '10,00', tipo: /** @type {const} */ ('vencimento'), valor: overtime, natureza: 'provento', saldoDevedor: null }] : []),
    { codigo: '1001', descricao: 'INSS', referencia: '14,00', tipo: 'desconto', valor: inss, natureza: 'imposto', saldoDevedor: null },
    { codigo: '1002', descricao: 'IRRF', referencia: '27,50', tipo: 'desconto', valor: irrf, natureza: 'imposto', saldoDevedor: null },
    { codigo: '2001', descricao: 'PREVIDENCIA COMPLEMENTAR', referencia: null, tipo: 'desconto', valor: pension, natureza: 'previdencia', saldoDevedor: null },
    { codigo: '4001', descricao: 'EMPRESTIMO CONSIGNADO', referencia: null, tipo: 'desconto', valor: loan, natureza: 'consignado', saldoDevedor: null },
    { codigo: '3001', descricao: 'CONTRIBUICAO ASSOCIATIVA', referencia: null, tipo: 'desconto', valor: dues, natureza: 'contribuicao', saldoDevedor: null },
  ];
  const deductions = inss + irrf + pension + loan + dues;
  return {
    competencia: month, tipo: 'mensal', parcela: null, rubricas,
    totalVencimentos: gross, totalDescontos: deductions, liquido: gross - deductions,
    baseIrrf: null, baseIrrfFerias: null, aliquotaIrrf: null, dependentesIrrf: null,
    saldoFgts: null, fgtsRecolher: Math.round(gross * 0.08), basePrevidencia: null, baseFgts: gross, baseInss: gross,
    disponibilidade: null, capitalSegurado: null, saldoEmprestimoPrevidencia: null,
    periodoAquisitivo: null, periodoFruicao: null, dataRetorno: null, bancoCredito: BANK,
  };
}

/**
 * Payload completo da página Holerite no cenário escolhido.
 * @param {'poucos'|'alguns'|'muitos'} [volume]
 */
function buildHoleriteFixture(volume = 'muitos') {
  const scenario = VOLUMES[volume];
  if (!scenario) throw new Error(`volume de holerite desconhecido: ${volume}`);
  const latestMonth = '2026-05';
  const months = Array.from({ length: scenario.months }, (_, i) => addMonths(latestMonth, -i));
  const FGTS_NOW = 3500000;
  /** @type {import('../../actual/holerite.js').PayslipDocument} */
  const doc = {
    schemaVersion: 1,
    naturezas: {
      '3001': { natureza: 'contribuicao' },
      '4001': { natureza: 'consignado' },
      '2001': { natureza: 'previdencia' },
    },
    holerites: {}, bancos: { [BANK]: { conta: ACCOUNT.id } },
  };
  let balance = FGTS_NOW;
  for (const month of months) { // do mais novo ao mais antigo: o saldo do FGTS recua o depósito do mês seguinte
    const payslip = buildPayslip(month);
    payslip.saldoFgts = balance;
    balance -= payslip.fgtsRecolher ?? 0;
    doc.holerites[`${month}:mensal`] = payslip;
  }
  const slips = months.map(m => doc.holerites[`${m}:mensal`]);
  const items = slips.map(p => {
    const date = payDate(p.competencia);
    const paid = scenario.now >= date;
    return {
      key: `${p.competencia}:mensal`, month: p.competencia, tipo: 'mensal', parcela: null, expected: p.liquido, date, banco: BANK,
      status: paid ? 'ok' : 'upcoming',
      credit: paid ? { id: `credito-${p.competencia}`, accountId: ACCOUNT.id, amount: p.liquido } : null,
      difference: paid ? 0 : null,
    };
  });
  return {
    latest: core.latestSummary(doc, []),
    history: core.historySummary(doc, []),
    months,
    xray: Object.fromEntries(months.map(month => [month, salaryXray(doc, month)])),
    natures: core.confirmedNatures(doc),
    loans: [],
    banks: [{ banco: BANK, conta: ACCOUNT.id }],
    depositTargets: false,
    conference: { items },
    accounts: [ACCOUNT],
    irpf: null,
  };
}

module.exports = { buildHoleriteFixture, VOLUMES, payDate };
