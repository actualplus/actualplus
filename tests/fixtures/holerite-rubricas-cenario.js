'use strict';
// Cenário sintético das rubricas da folha em Relatórios: `vazio` não tem mês nenhum;
// `cheio` tem seis meses com salário líquido de tributos (o de julho com desconto de
// adiantamento), 13º e descontos em folha detalhados no destino.
const fixtures = require('../../tools/screenshots/fixtures.js');
const { buildHistoricalGrade } = require('../../actual/grade-historica.js');

const MONTHS = ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07'];
const LABELS = ['fev/26', 'mar/26', 'abr/26', 'mai/26', 'jun/26', 'jul/26'];

const zone = (group, name, spent) => ({ budgeted: spent, spent,
  groups: [{ group, budgeted: spent, spent, categories: [{ name, budgeted: spent, spent }] }] });

const itens = (month, list) => list
  .map(([codigo, descricao, valor]) => ({ codigo, descricao, valor, data: `${month}-28` }));

const total = list => list.reduce((s, r) => s + r.valor, 0);

/** Descontos em folha do salário, por destino. */
function descontos(month, i) {
  return {
    investment: itens(month,
      [['101', 'Previdência complementar - contribuição básica do participante', 190000]]),
    contribuicao: itens(month, [['102', 'Contribuição para associação de empregados', 130000 + i * 1000],
      ['107', 'Mensalidade sindical', 20000]]),
    saude: itens(month, [['103', 'Plano de saúde', 46000]]),
    outro: [],
    consignado: 120000,
  };
}

/** Sinal e natureza de cada rubrica que aparece na receita. */
const naReceita = r => ({ ...r, deduction: r.valor < 0,
  natureza: r.valor < 0 ? 'imposto' : 'provento' });

/** Vencimentos (+) e tributos (−) que somam `liquido`. */
const linhasDoSalario = (month, liquido) => itens(month, [
  ['001', 'Salário base', liquido + 250000 - 90000], ['002', 'Gratificação de função', 90000],
  ['201', 'IRRF', -200000], ['202', 'INSS', -50000],
]).map(naReceita);

/** 13º de junho: o desconto da 1ª parcela sai pelo sinal. */
const decimoTerceiro = month => ({ tipo: 'decimoTerceiro', pension: 30000,
  parts: [{ category: '13º, férias e bônus', amount: 150000 }],
  items: itens(month, [['003', '13º salário', 500000], ['203', 'IRRF sobre 13º', -70000],
    ['105', 'Desconto 1ª parcela 13º', -250000]]).map(r => r.codigo === '105'
    ? { ...r, deduction: true, natureza: 'outro' } : naReceita(r)) });

/** Mês sintético; o 13º de junho e o desconto de adiantamento de julho só existem neles. */
function report(month, i) {
  const folha = descontos(month, i);
  const compensation = i === 5
    ? itens(month, [['106', 'Desconto de adiantamento de férias', 20000]]) : [];
  const offset = total(compensation);
  const retained = folha.consignado
    + total([...folha.investment, ...folha.contribuicao, ...folha.saude]);
  const credit = 600000;
  const salary = { parts: [{ category: 'Salário', amount: credit }],
    items: [...linhasDoSalario(month, credit + retained + offset),
      ...compensation.map(r => ({ ...r, valor: -r.valor, deduction: true,
        natureza: 'compensacao' }))] };
  const extraordinary = i === 4 ? [decimoTerceiro(month)] : [];
  const extra = extraordinary.length ? 30000 : 0;
  const extraCredit = extraordinary.length ? 150000 : 0;
  const fixed = { consignado: 40000, contribuicao: total(folha.contribuicao), saude: 46000,
    outro: 0, total: 40000 + total(folha.contribuicao) + 46000,
    consignadoPrincipal: 80000, consignadoSemComposicao: 0 };
  const aluguel = zone('Moradia', 'Aluguel', 320000);
  return {
    income: { effective: 1000000, receivedRaw: credit + extraCredit,
      resultReceived: credit + extraCredit + retained + offset,
      categories: [{ name: 'Salário', received: credit }, { name: 'Aluguel recebido', received: 0 },
        ...(extraCredit ? [{ name: '13º, férias e bônus', received: extraCredit }] : [])],
      payroll: { state: 'regular', matchedRegularCompensation: offset, holdbacksComplete: true,
        extraordinaryCreditedInvestment: extra } },
    payrollRubrics: { salary, extraordinary, compensation, destinations: {
      ...folha, investment: [...folha.investment,
        ...(extraordinary.length ? itens(month, [['108', 'Previdência sobre 13º', 30000]]) : [])] } },
    fixos: { ...aluguel, spent: aluguel.spent + fixed.total, budgetSpent: aluguel.spent,
      payroll: fixed },
    guiltFree: zone('Lazer', 'Restaurantes', 110000),
    other: { budgeted: 0, spent: 0, groups: [] },
    expenses: { total: 430000 + fixed.total },
    investimento: { spent: 230000 + extra, payroll: 190000 + extra },
    reserva: { spent: 50000 },
  };
}

/** @param {'vazio'|'cheio'} name resposta de `/api/relatorios/historico` */
function historyPayload(name) {
  const base = fixtures.relatoriosHistorico;
  if (name === 'vazio') {
    return { ...base, meses: [], grade: buildHistoricalGrade([]), saldos: [], reservaSaldos: [] };
  }
  const grade = buildHistoricalGrade(MONTHS.map((month, i) =>
    ({ month, label: LABELS[i], report: report(month, i), cashChange: 70000 })));
  const meses = grade.months.map((m, i) => ({ ...base.meses[i % base.meses.length], month: m.month,
    label: m.label, hasData: true, incomeTotal: m.receita, totalExpenses: m.despesa }));
  const serie = saldo => MONTHS.map((month, i) => ({ month, saldo: saldo + i * 70000 }));
  return { ...base, meses, grade, saldos: serie(900000), reservaSaldos: serie(2000000) };
}

module.exports = { historyPayload };
