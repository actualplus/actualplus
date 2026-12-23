'use strict';
// Poupança econômica total: previdência de todas as folhas creditadas entra uma vez, a base da
// razão cresce na mesma medida e a natureza estimada chega ao KPI. Fixtures sintéticas.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { buildPayrollMonth, unrecordedPayrollInvestment } = require('../actual/plano.js');
const { computeSavingsRateWithPayroll } = require('../actual/insights.js');
const { _summarizeMonth } = require('../actual/historico.js');
const { _savingsRateWithPayroll } = require('../actual/reports.js');
const { payslipStore, payrollSavingsFor } = require('../actual/holerite.js');
const { poupancaDaFolha } = require('../daemon/ferramentas/modulos/95-indicadores-financeiros.js');

const HOJE = '2026-06-12';

const rub = (codigo, tipo, valor, natureza, conta) => ({
  codigo, descricao: codigo, referencia: null, tipo, valor, natureza, saldoDevedor: null, ...(conta ? { conta } : {}),
});
const slip = (tipo, competencia, rubricas, extra = {}) => ({
  competencia, tipo, parcela: tipo === 'decimoTerceiro' ? (extra.parcela ?? 2) : null,
  disponibilidade: `${competencia}-28`, rubricas,
  totalVencimentos: rubricas.filter(r => r.tipo === 'vencimento').reduce((s, r) => s + r.valor, 0),
  totalDescontos: rubricas.filter(r => r.tipo === 'desconto').reduce((s, r) => s + r.valor, 0),
  liquido: rubricas.reduce((s, r) => s + (r.tipo === 'vencimento' ? r.valor : -r.valor), 0),
  ...extra,
});

/** Plano sintético com a composição publicada pela tela. */
function plano(month, {
  effective = 1000000, pillarBase = effective, resultReceived = effective, expenses = 0, fixos = 0,
  aporte = 0, employer = null, extraordinaryInvestment = 0, employerNature = null,
  basis = 'received', pillarBaseKind = 'received', regime = 'closed',
} = {}) {
  const parts = employer ? { patrocinadora: employer[0], fgts: employer[1] } : null;
  return {
    month, regime,
    income: { effective, pillarBase, pillarBaseKind, basis, source: 'received-only',
      resultReceived, receivedRaw: resultReceived },
    expenses: { total: expenses },
    fixos: { spent: fixos },
    investimento: { netFlow: aporte },
    reserva: { netFlow: 0 },
    payroll: parts ? {
      employerParts: parts,
      employer: parts.patrocinadora + parts.fgts,
      employerNature: employerNature ?? 'estimated',
      investment: 0,
      extraordinaryInvestment,
    } : null,
  };
}

function fontes(planos) {
  return {
    today: () => HOJE,
    plano: async month => planos[month] ?? {
      month, regime: 'future', income: { receivedRaw: 0, resultReceived: 0 }, expenses: null,
    },
    cashMonth: async month => (planos[month]
      ? { receita: planos[month].income.resultReceived, despesa: 0 } : null),
    debtService: async month => (planos[month]
      ? { debtMonthly: 0, debtOutsideCashExpense: 0, incomeMonthly: planos[month].income.effective } : null),
    contas: async () => ({ month: HOJE.slice(0, 7), accounts: { onBudget: [], offBudget: [] }, ptax: null,
      netWorthHistory: {} }),
  };
}

const rodar = (planos, args = { de: '2026-04', ate: '2026-04' }) =>
  runTool(fontes(planos), 'indicadores_financeiros', args);
const indicador = (r, chave) => r.rows[0].indicadores[chave];

test('FR02-A: previdência do 13º não desaparece; a folha inteira entra no aporte', () => {
  const mensal = slip('mensal', '2026-04', [rub('1', 'vencimento', 1000000, 'provento'),
    rub('2', 'desconto', 20000, 'imposto'), rub('3', 'desconto', 20000, 'previdencia')]);
  const decimo = slip('decimoTerceiro', '2026-04', [rub('1', 'vencimento', 600000, 'provento'),
    rub('3', 'desconto', 30000, 'previdencia')], { parcela: 2 });
  const p = buildPayrollMonth({ payslips: [mensal, decimo], month: '2026-04' });
  assert.equal(p.investment, 50000, '200 do mensal + 300 do 13º');
  assert.equal(p.regularInvestment, 20000);
  assert.equal(p.extraordinaryInvestment, 30000);
  assert.equal(p.investmentItems.length, 2);
  assert.equal(unrecordedPayrollInvestment(p.investmentItems, [], 'inv'), 50000);
});

test('FR02-B: aporte combinado 300 + patronal 200 + FGTS 80 = 580, não 780', async () => {
  const r = await rodar({ '2026-04': plano('2026-04', { aporte: 30000, employer: [20000, 8000],
    extraordinaryInvestment: 30000 }) });
  const kpi = indicador(r, 'poupancaEconomica');
  assert.equal(kpi.numerador, 580, '300 do participante (já no aporte) + 200 + 80');
  assert.notEqual(kpi.numerador, 780, 'não soma a previdência do participante outra vez');
  assert.equal(kpi.denominador, 10580, 'base 10.000 + 300 extraordinário + 200 + 80');
  assert.deepEqual(kpi.composicao.patrocinadora, 200);
  assert.deepEqual(kpi.composicao.fgts, 80);
  assert.equal(kpi.composicao.previdenciaExtraordinaria, 300);
  assert.equal(kpi.composicao.ajusteBaseExtraordinaria, 300);
});

test('FR02-C: aporte zero ainda publica a poupança do empregador', async () => {
  const r = await rodar({ '2026-04': plano('2026-04', { aporte: 0, employer: [40000, 8000] }) });
  assert.equal(indicador(r, 'poupancaEconomica').numerador, 480);
  assert.equal(indicador(r, 'poupancaEconomica').denominador, 10480);
});

test('FR02-D: resgate preserva o sinal do aporte; não vira módulo', async () => {
  const r = await rodar({ '2026-04': plano('2026-04', { aporte: -100000, employer: [0, 0] }) });
  const kpi = indicador(r, 'poupancaEconomica');
  assert.equal(kpi.numerador, -1000);
  assert.ok(kpi.valor < 0);
});

test('FR02-E: a mesma previdência lançada como aporte não conta duas vezes', () => {
  const mensal = slip('mensal', '2026-04', [rub('1', 'vencimento', 1000000, 'provento'),
    rub('2', 'desconto', 20000, 'previdencia', 'inv')]);
  const decimo = slip('decimoTerceiro', '2026-04', [rub('1', 'vencimento', 600000, 'provento'),
    rub('2', 'desconto', 30000, 'previdencia', 'inv')], { parcela: 2 });
  const p = buildPayrollMonth({ payslips: [mensal, decimo], month: '2026-04',
    pensionLinks: { 2: { natureza: 'previdencia', conta: 'inv' } },
    pensionAccounts: [{ id: 'inv', papel: 'previdencia' }] });
  assert.equal(p.investment, 50000);
  assert.equal(unrecordedPayrollInvestment(p.investmentItems, [50000], 'inv'), 0,
    'o aporte único do total reconhece as duas rubricas e não sobra nada');
});

test('FR02-F: denominador zero devolve null com motivo e mantém o numerador', async () => {
  const r = await rodar({ '2026-04': plano('2026-04', { effective: 0, pillarBase: 0, resultReceived: 0,
    aporte: 10000, employer: [0, 0] }) });
  const kpi = indicador(r, 'poupancaEconomica');
  assert.equal(kpi.valor, null);
  assert.equal(kpi.numerador, 100);
  assert.equal(kpi.denominador, 0);
  assert.match(kpi.motivo, /denominador/);
});

test('FR02-G: histórico, e-mail, Plano e MCP publicam a mesma taxa no mês com 13º', async () => {
  const mensal = slip('mensal', '2026-04', [rub('1', 'vencimento', 1000000, 'provento'),
    rub('2', 'desconto', 200000, 'imposto'), rub('3', 'desconto', 20000, 'previdencia', 'inv')],
  { fgtsRecolher: 8000 });
  const decimo = slip('decimoTerceiro', '2026-04', [rub('1', 'vencimento', 600000, 'provento'),
    rub('3', 'desconto', 30000, 'previdencia', 'inv')], { parcela: 2 });
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: {
    '2026-04:mensal': mensal, '2026-04:decimoTerceiro': decimo } });
  const report = { income: { effective: 100000 }, investimento: { spent: 50000 }, reserva: { spent: 0 } };
  const p = buildPayrollMonth({ payslips: [mensal, decimo], month: '2026-04',
    employer: payrollSavingsFor(doc, '2026-04'),
    pensionLinks: { 3: { natureza: 'previdencia', conta: 'inv' } },
    pensionAccounts: [{ id: 'inv', papel: 'previdencia' }] });
  // Plano e MCP leem o mesmo recorte de `report.payroll`.
  const planoRate = computeSavingsRateWithPayroll(report, {
    patrocinadora: p.employerParts.patrocinadora,
    fgts: p.employerParts.fgts,
    extraordinaryInvestment: p.extraordinaryInvestment,
  });
  // Histórico e e-mail leem o recorte de `report.payroll` quando ele existe; aqui, sem folha no
  // relatório, caem na leitura de `payrollSavingsFor` por competência.
  const historicoRate = _summarizeMonth('2026-04', report, new Map(), doc).savingsRateWithPayroll;
  const original = payslipStore.read;
  payslipStore.read = () => doc;
  let emailRate;
  try { emailRate = _savingsRateWithPayroll(report, '2026-04'); }
  finally { payslipStore.read = original; }

  const r = await rodar({ '2026-04': plano('2026-04', { effective: 100000, pillarBase: 100000,
    resultReceived: 100000, aporte: 50000, employer: [0, 8000],
    extraordinaryInvestment: p.extraordinaryInvestment }) });
  const mcpRate = indicador(r, 'poupancaEconomica');

  assert.equal(p.extraordinaryInvestment, 30000, 'a previdência do 13º é o ajuste extraordinário');
  assert.equal(planoRate.extraordinaria, 30000);
  assert.equal(historicoRate.extraordinaria, 30000);
  assert.equal(emailRate.extraordinaria, 30000);
  assert.equal(historicoRate.rate, planoRate.rate);
  assert.equal(emailRate.rate, planoRate.rate);
  assert.equal(Math.round(mcpRate.valor * 100), planoRate.rate);
  assert.equal(mcpRate.composicao.previdenciaExtraordinaria, 300);
});

test('FR02-H: ajuste extraordinário segue o mês de crédito nas quatro superfícies', async () => {
  const mensal = slip('mensal', '2025-11', [rub('1', 'vencimento', 1000000, 'provento'),
    rub('2', 'desconto', 200000, 'imposto'), rub('3', 'desconto', 20000, 'previdencia', 'inv')],
  { fgtsRecolher: 8000 });
  // 13º de competência novembro pago em dezembro: o ajuste pertence à taxa de dezembro.
  const decimo = slip('decimoTerceiro', '2025-11', [rub('1', 'vencimento', 600000, 'provento'),
    rub('3', 'desconto', 30000, 'previdencia', 'inv')], { parcela: 2, disponibilidade: '2025-12-15' });
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: {
    '2025-11:mensal': mensal, '2025-11:decimoTerceiro': decimo } });
  const reportOf = month => {
    const p = buildPayrollMonth({ payslips: [mensal, decimo], month,
      employer: payrollSavingsFor(doc, month),
      pensionLinks: { 3: { natureza: 'previdencia', conta: 'inv' } },
      pensionAccounts: [{ id: 'inv', papel: 'previdencia' }] });
    return {
      income: { effective: 100000 }, investimento: { spent: 50000 }, reserva: { spent: 0 },
      payroll: { employer: p.employer, employerParts: p.employerParts,
        employerNature: p.employerNature, extraordinaryInvestment: p.extraordinaryInvestment },
    };
  };
  const ratesOf = (month, report) => {
    const planoRate = computeSavingsRateWithPayroll(report, {
      patrocinadora: report.payroll.employerParts.patrocinadora,
      fgts: report.payroll.employerParts.fgts,
      extraordinaryInvestment: report.payroll.extraordinaryInvestment,
    });
    const historicoRate = _summarizeMonth(month, report, new Map(), doc).savingsRateWithPayroll;
    const original = payslipStore.read;
    payslipStore.read = () => doc;
    let emailRate;
    try { emailRate = _savingsRateWithPayroll(report, month); }
    finally { payslipStore.read = original; }
    return { planoRate, historicoRate, emailRate };
  };

  const novembro = ratesOf('2025-11', reportOf('2025-11'));
  assert.equal(payrollSavingsFor(doc, '2025-11').extraordinaryInvestment, 0,
    'a competência não recebe o ajuste que só cai em dezembro');
  assert.equal(novembro.planoRate.extraordinaria, 0);
  assert.equal(novembro.historicoRate.extraordinaria, 0);
  assert.equal(novembro.emailRate.extraordinaria, 0);

  const dezembroReport = reportOf('2025-12');
  const dezembro = ratesOf('2025-12', dezembroReport);
  const r = await rodar({ '2025-12': plano('2025-12', { effective: 100000, pillarBase: 100000,
    resultReceived: 100000, aporte: 50000, employer: [0, 0],
    extraordinaryInvestment: dezembroReport.payroll.extraordinaryInvestment }) },
  { de: '2025-12', ate: '2025-12' });
  const mcpRate = indicador(r, 'poupancaEconomica');

  assert.equal(dezembroReport.payroll.extraordinaryInvestment, 30000);
  assert.equal(payrollSavingsFor(doc, '2025-12').extraordinaryInvestment, 30000, 'mês de crédito');
  assert.equal(dezembro.planoRate.extraordinaria, 30000);
  assert.equal(dezembro.historicoRate.extraordinaria, 30000);
  assert.equal(dezembro.emailRate.extraordinaria, 30000);
  assert.equal(dezembro.historicoRate.rate, dezembro.planoRate.rate);
  assert.equal(dezembro.emailRate.rate, dezembro.planoRate.rate);
  assert.equal(Math.round(mcpRate.valor * 100), dezembro.planoRate.rate);
  assert.equal(mcpRate.composicao.previdenciaExtraordinaria, 300);
});

test('FR03-A: mês fechado com patronal e FGTS estimados publica o KPI como estimated', async () => {
  const r = await rodar({ '2026-04': plano('2026-04', { aporte: 20000, employer: [20000, 8000],
    employerNature: 'estimated' }) });
  assert.equal(indicador(r, 'poupancaEconomica').natureza, 'estimated');
  assert.equal(indicador(r, 'poupancaEconomica').composicao.natureza.patrocinadora, 'estimated');
  assert.equal(indicador(r, 'poupancaEconomica').composicao.natureza.fgts, 'estimated');
});

test('FR03-B: sem componente estimado, mês fechado continua measured', async () => {
  const r = await rodar({ '2026-04': plano('2026-04', { aporte: 20000, employer: [0, 0],
    employerNature: 'measured' }) });
  const kpi = indicador(r, 'poupancaEconomica');
  assert.equal(kpi.natureza, 'measured');
  assert.equal(kpi.composicao.natureza.previdenciaExtraordinaria, 'measured');
});

test('FR03-C: base projetada no mês em andamento continua estimated', async () => {
  const r = await rodar({ '2026-06': plano('2026-06', { regime: 'current', basis: 'projected',
    pillarBaseKind: 'projected', employer: [0, 0], employerNature: 'measured' }) },
  { de: '2026-06', ate: '2026-06' });
  assert.equal(indicador(r, 'poupancaEconomica').natureza, 'estimated');
});

test('FR03-D: os nove KPIs continuam publicados com fórmula, escopo e natureza', async () => {
  const r = await rodar({ '2026-04': plano('2026-04', { aporte: 20000, employer: [20000, 8000] }) });
  const indicadores = r.rows[0].indicadores;
  assert.deepEqual(Object.keys(indicadores), ['capacidadeAntesDeAportes', 'capacidadeDeCaixa', 'capacidadeEconomica',
    'taxaDeAportes', 'poupancaEconomica', 'pesoDosFixos', 'servicoDaDividaNaRenda', 'variacaoPatrimonial',
    'fluxoLivreDeCaixa', 'creditoCurtoPrazo']);
  for (const [chave, item] of Object.entries(indicadores)) {
    if (chave === 'creditoCurtoPrazo') continue;
    assert.equal(typeof item.formula, 'string', chave);
    assert.ok(['measured', 'estimated'].includes(item.natureza), chave);
  }
});

test('FR03-E: a taxa de poupança do Plano usa a mesma base simétrica da previdência extraordinária', () => {
  const report = { income: { effective: 1000000 }, investimento: { netFlow: 30000 }, reserva: { netFlow: 0 } };
  const r = computeSavingsRateWithPayroll(report, { patrocinadora: 20000, fgts: 8000, extraordinaryInvestment: 30000 });
  assert.equal(r.extraordinaria, 30000);
  assert.equal(r.rate, Math.round((30000 + 28000) / (1000000 + 28000 + 30000) * 100));
});

test('FR03-F: poupancaDaFolha publica total, natureza e a composição por componente', () => {
  const folha = poupancaDaFolha({ payroll: { employerParts: { patrocinadora: 20000, fgts: 8000 },
    employerNature: 'estimated', extraordinaryInvestment: 30000 } });
  assert.deepEqual(Object.keys(folha).sort(), ['componentes', 'natureza', 'total']);
  assert.equal(folha.total, 28000);
  assert.equal(folha.natureza, 'estimated');
  assert.equal(folha.componentes.patrocinadora, 200);
  assert.equal(folha.componentes.fgts, 80);
  assert.equal(folha.componentes.previdenciaExtraordinaria, 300);
  assert.deepEqual(folha.componentes.natureza,
    { patrocinadora: 'estimated', fgts: 'estimated', previdenciaExtraordinaria: 'measured' });
});
