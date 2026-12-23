// @ts-check
'use strict';
require('./_setup');

/**
 * Cenários com a folha de pagamento (`web/cenario-model.js`): quitação do
 * consignado, perda de um provento, fim de um benefício e ganho recorrente.
 * A variação do bruto vira variação do líquido pela função mensal de IRRF/INSS
 * (`actual/irpf.js`, compartilhada com o navegador por `lib/irpf-monthly.js`).
 * Valores sintéticos; a conta esperada é conferida à mão.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Cenario = require('../web/cenario-model.js');

const SALARY = { id: 's-sal', kind: 'schedule', scheduleId: 's-sal', name: 'Salário', date: '2026-10-25',
  originalDueDate: '2026-10-25', amount: 480000, catId: 'sal', category: 'Salário', overdue: false };
const SALARY_NOV = { ...SALARY, date: '2026-11-25', originalDueDate: '2026-11-25' };
const RENT = { id: 's-alu', kind: 'schedule', scheduleId: 's-alu', name: 'Aluguel', date: '2026-10-20',
  originalDueDate: '2026-10-20', amount: -200000, catId: 'alu', category: 'Aluguel', overdue: false };

/** Quatro competências, uma receita de salário e um consignado de R$ 1.500,00
 * com saldo devedor de R$ 30.000,00 no holerite. */
function payload(extra = {}) {
  const months = [202610, 202611, 202612, 202701];
  const labels = ['Out', 'Nov', 'Dez', 'Jan'];
  const events = [RENT, SALARY, SALARY_NOV];
  let run = 100000;
  return {
    asOf: '2026-10-01', projecaoFim: '2026-11-30',
    kpis: { saldoHoje: 100000, saldoBase: 50000 },
    netWorthProjection: { parts: { offBudgetDelta: [0, 0, 0, 0] } },
    months: months.map((ym, i) => ({ ym, label: labels[i], receita: 480000, receitaOrcada: 480000,
      transferencias: 0 })),
    buckets: [{ key: 'fixos', groups: [{ grp: 'Casa', cats: [
      { id: 'alu', cat: 'Aluguel', values: [200000, 200000, 200000, 200000], valuesBgt: [200000, 200000, 200000, 200000],
        driven: true, floor: [0, 0, 0, 0] }] }] }],
    incomeSources: [{ id: 'sal', cat: 'Salário', grp: 'Receitas',
      values: [480000, 480000, 480000, 480000], valuesBgt: [480000, 480000, 480000, 480000] }],
    oneoffs: [], divergences: [],
    projecao: events.map(event => { run += event.amount; return { ...event, cumulative: run }; }),
    accountCash: {
      asOf: '2026-10-01', end: '2026-11-30', undatedCards: [], cardBills: [], cardCycles: [],
      salary: { id: 's-sal', name: 'Salário', date: '2026-10-25', overdue: false, originalDueDate: '2026-10-25' },
      accounts: [{ id: 'banco', name: 'Banco Sintético', tipo: 'caixa', balance: 100000, limite: 0 }],
      events: [RENT, SALARY, SALARY_NOV].map(event => ({ ...event, account: 'banco', transferAccount: null, peerId: null })),
    },
    payroll: {
      month: '2026-09', gross: 900000, net: 480000, pension: 50000, dependents: 1,
      payDay: '2026-09-30',
      earnings: [
        { codigo: '0001', descricao: 'SALARIO BASE', valor: 800000 },
        { codigo: '0002', descricao: 'ADICIONAL EXEMPLO', valor: 100000 },
      ],
      consignados: [{
        codigo: '4001', descricao: 'EMPRESTIMO CONSIGNADO', valor: 150000, conta: 'emprestimo',
        balance: 3000000, endDate: '2026-12-31',
      }],
      salary: { id: 's-sal', catId: 'sal' },
      ...extra,
    },
  };
}

const op = change => ({ id: 'op-p', type: 'payroll', name: 'Cenário da folha', ...change });
const eventOp = (target, change) => ({ id: 'op-e', type: 'event', scheduleId: target.id,
  originalDueDate: target.originalDueDate, baseDate: target.date, baseAmount: target.amount,
  name: target.name, ...change });
const catValues = (data, id) => data.incomeSources.find(c => c.id === id).values;
const sum = list => list.reduce((total, value) => total + value, 0);
/** Ocorrência do salário pela data original do agendamento. */
const salaryRow = (data, day) => data.projecao.find(row => row.id === 's-sal' && row.originalDueDate === day);

test('sem holerite não há resumo da folha e o cenário atual segue intacto', () => {
  const data = payload({});
  delete data.payroll;
  assert.equal(Cenario.payrollSummary(data), null);
  const applied = Cenario.apply(data, []);
  assert.equal(applied.data, data);
  // Uma operação de folha sem base não é aplicada e não derruba a página.
  const stale = Cenario.apply(data, [op({ kind: 'gain', amount: 100000, from: '2026-10-01' })]);
  assert.equal(stale.data, data);
  assert.equal(stale.results[0].stale, true);
});

test('resumo da folha: líquido, serviço do consignado e a razão que não desconta duas vezes', () => {
  const summary = Cenario.payrollSummary(payload());
  assert.equal(summary.month, '2026-09');
  assert.equal(summary.net, 480000);
  assert.equal(summary.debt, 150000);
  // A renda antes do consignado é o líquido mais a prestação que já saiu dele.
  assert.equal(summary.income, 630000);
  assert.equal(summary.ratio, 150000 / 630000);
  assert.deepEqual(summary.earnings.map(e => e.codigo), ['0001', '0002']);
  assert.equal(summary.consignados[0].endDate, '2026-12-31');
});

test('a Dívida na renda do mês entra inteira no resumo, e a quitação só tira a prestação da folha', () => {
  // 3.000 de serviço no total (consignado de 1.500 + 1.500 de outras dívidas),
  // sobre a mesma renda de 6.300 que já devolveu o consignado.
  const data = payload({ debtService: { monthly: 300000, income: 630000, payrollAddBack: 150000 } });
  const summary = Cenario.payrollSummary(data);
  assert.equal(summary.debt, 300000);
  assert.equal(summary.income, 630000);
  assert.equal(summary.ratio, 300000 / 630000);

  const impact = Cenario.payrollImpact(data, [op({ kind: 'payoff', codigo: '4001', from: '2026-12-31' })]);
  assert.equal(impact.after.debt, 150000, 'só a prestação da folha sai do serviço total');
  assert.equal(impact.after.net, 630000);
  assert.equal(impact.after.income, 630000, 'a renda não muda: o líquido sobe o que a prestação descontava');
  assert.equal(impact.after.ratio, 150000 / 630000);
});

test('quitação no fim previsto: a prestação sai do desconto e o líquido sobe a partir da data', () => {
  const base = payload();
  const { data, results } = Cenario.apply(base, [op({ kind: 'payoff', codigo: '4001', from: '2026-12-31' })]);
  // Antes de dezembro/26 nada muda; de dezembro em diante o líquido recebe a prestação.
  assert.deepEqual(catValues(data, 'sal'), [480000, 480000, 630000, 630000]);
  assert.deepEqual(data.months.map(m => m.receita), [480000, 480000, 630000, 630000]);
  assert.equal(results[0].netDelta, 150000);
  assert.equal(results[0].debtAfter, 0);
  assert.equal(results[0].ratioAfter, 0);
  // O salário agendado dos 60 dias não existe depois de dezembro; o mensal carrega o efeito.
  assert.equal(results[0].months, 2);
  assert.equal(base.months[2].receita, 480000, 'o payload do servidor não muda');
});

test('quitar antes: o saldo do holerite sai do caixa e a prestação some do mês da quitação', () => {
  const base = payload();
  const { data, results } = Cenario.apply(base, [op({ kind: 'payoff', codigo: '4001', from: '2026-11-15',
    payoff: true, balance: 3000000 })]);
  assert.deepEqual(catValues(data, 'sal'), [480000, 630000, 630000, 630000]);
  // A quitação é transferência, não despesa: entra em Outras transferências.
  assert.deepEqual(data.months.map(m => m.transferencias), [0, -3000000, 0, 0]);
  // Novembro é o único salário dos 60 dias depois da quitação; dezembro fica no mensal.
  assert.equal(sum(data.projecao.map(r => r.amount)), sum(base.projecao.map(r => r.amount)) - 3000000 + 150000);
  assert.equal(results[0].payoff, true);
  assert.equal(results[0].outflow, 3000000);
  // O patrimônio não cai: o caixa que sai abate a dívida.
  assert.deepEqual(data.netWorthProjection.parts.offBudgetDelta, [0, 3000000, 3000000, 3000000]);
});

test('perda de um provento: a variação do bruto vira líquido pelo IRRF/INSS do mês', () => {
  const base = payload();
  const { data, results } = Cenario.apply(base, [op({ kind: 'provento', codigo: '0002', amount: 100000,
    from: '2026-11-01' })]);
  // Bruto 9.000 → 8.000; previdência proporcional 500 → 444,44; INSS e IRRF recalculados.
  assert.equal(results[0].netDelta, -63645);
  assert.deepEqual(catValues(data, 'sal'), [480000, 416355, 416355, 416355]);
  assert.equal(results[0].debtAfter, 150000, 'o consignado não muda');
  assert.equal(results[0].ratioAfter, 150000 / (416355 + 150000));
});

test('fim de um benefício usa a mesma conversão e começa no mês da data escolhida', () => {
  const base = payload();
  const { data, results } = Cenario.apply(base, [op({ kind: 'benefit', codigo: '0002', amount: 100000,
    from: '2026-12-10' })]);
  assert.equal(results[0].netDelta, -63645);
  assert.deepEqual(catValues(data, 'sal'), [480000, 480000, 416355, 416355]);
});

test('ganho recorrente: a progressão anual entra a cada doze meses', () => {
  const data = payload();
  const months = [202610, 202611, 202612, 202701, 202710, 202711, 202712, 202801];
  data.months = months.map((ym, i) => ({ ym, label: `M${i}`, receita: 480000, receitaOrcada: 480000, transferencias: 0 }));
  data.incomeSources[0].values = months.map(() => 480000);
  data.incomeSources[0].valuesBgt = months.map(() => 480000);
  data.projecao = [];
  data.accountCash.events = [];
  const { data: view, results } = Cenario.apply(data, [op({ kind: 'gain', amount: 100000, annual: 20000,
    from: '2026-10-01' })]);
  // Bruto 9.000 → 10.000 no primeiro ano; +684,72 de líquido.
  assert.equal(results[0].netDelta, 68472);
  // Segundo ano: bruto 10.200 → +821,67 de líquido (o valor sobe com a tabela do mês).
  const values = catValues(view, 'sal');
  assert.equal(values[0], 548472);
  assert.equal(values[4], 562167, 'doze meses depois a progressão anual entra');
  assert.equal(values[7], 562167);
});

test('provento isento fica fora da base tributável do ganho', () => {
  // Holerite com R$ 8.000,00 tributáveis + R$ 1.000,00 de auxílio-creche
  // (isento): a base impressa deixa o isento de fora. O mesmo holerite sem a
  // rubrica isenta tem a MESMA base, então o ganho de R$ 1.000,00 vale o mesmo
  // nos dois.
  const comIsento = payload({
    gross: 900000, taxable: 800000,
    earnings: [
      { codigo: '0001', descricao: 'SALARIO BASE', valor: 800000 },
      { codigo: '0002', descricao: 'AUXILIO CRECHE', valor: 100000 },
    ],
  });
  const semIsento = payload({
    gross: 800000, taxable: 800000,
    earnings: [{ codigo: '0001', descricao: 'SALARIO BASE', valor: 800000 }],
  });
  const gain = op({ kind: 'gain', amount: 100000, from: '2026-11-01' });
  const delta = data => Cenario.apply(data, [gain]).results[0].netDelta;
  assert.equal(delta(comIsento), delta(semIsento));
  // Base 8.000 → 9.000: +631,42 de líquido nos dois (o isento não infla a faixa).
  assert.equal(delta(comIsento), 63142);
});

test('sem base impressa o ganho segue o bruto efetivo, como antes', () => {
  const base = payload({ taxable: null });
  const { results } = Cenario.apply(base, [op({ kind: 'gain', amount: 100000, annual: 20000,
    from: '2026-10-01' })]);
  // Bruto 9.000 → 10.000: +684,72, o mesmo resultado do holerite sem a chave.
  assert.equal(results[0].netDelta, 68472);
});

test('duas mudanças na folha compõem o bruto antes de converter e não dobram o mês', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    op({ id: 'op-1', kind: 'provento', codigo: '0002', amount: 100000, from: '2026-11-01' }),
    op({ id: 'op-2', kind: 'gain', amount: 50000, from: '2026-11-01' }),
  ]);
  // Bruto 9.000 − 1.000 + 500 = 8.500; uma única conversão.
  assert.equal(catValues(data, 'sal')[1], 480000 - 34236);
});

test('operações da folha que se anulam devolvem o salário dos 60 dias ao original', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    op({ id: 'op-1', kind: 'gain', amount: 100000, from: '2026-11-01' }),
    op({ id: 'op-2', kind: 'provento', codigo: '0002', amount: 100000, from: '2026-11-01' }),
  ]);
  // +1.000 e −1.000 no bruto: o mês e o evento dos 60 dias voltam ao servidor.
  assert.deepEqual(catValues(data, 'sal'), [480000, 480000, 480000, 480000]);
  const nov = salaryRow(data, '2026-11-25');
  assert.equal(nov.amount, 480000);
  assert.equal(nov.date, '2026-11-25');
  assert.equal(nov.scenario, undefined, 'sem ajuste, o evento não é de cenário');
});

test('salário adiado no cenário mantém a data escolhida ao receber a operação da folha', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    eventOp(SALARY, { date: '2026-11-09' }),
    op({ kind: 'gain', amount: 100000, from: '2026-10-01' }),
  ]);
  const out = salaryRow(data, '2026-10-25');
  assert.equal(out.date, '2026-11-09', 'a data escolhida pelo usuário prevalece');
  assert.equal(out.amount, 548472, 'só o valor recebe o delta de +684,72');
});

test('salário já mudado no cenário recebe só o delta da folha', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    eventOp(SALARY, { amount: 500000 }),
    op({ kind: 'gain', amount: 100000, from: '2026-10-01' }),
  ]);
  assert.equal(salaryRow(data, '2026-10-25').amount, 568472);
});

test('a edição do usuário volta quando o efeito combinado da folha zera', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    eventOp(SALARY, { amount: 500000 }),
    op({ id: 'op-1', kind: 'gain', amount: 100000, from: '2026-10-01' }),
    op({ id: 'op-2', kind: 'provento', codigo: '0002', amount: 100000, from: '2026-10-01' }),
  ]);
  // +1.000 −1.000: o valor que o usuário escolheu fica, sem o ajuste da folha.
  assert.equal(salaryRow(data, '2026-10-25').amount, 500000);
});

test('salário pulado no cenário continua pulado quando a folha muda', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    eventOp(SALARY, { skip: true }),
    op({ kind: 'gain', amount: 100000, from: '2026-10-01' }),
  ]);
  const out = salaryRow(data, '2026-10-25');
  assert.equal(out.scenario, 'skip');
  assert.equal(out.off, true);
  assert.equal(salaryRow(data, '2026-11-25').amount, 548472, 'o mês seguinte recebe o ganho');
});

test('operação iniciada depois do dia do salário não muda o pagamento anterior', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [op({ kind: 'gain', amount: 100000, from: '2026-10-30' })]);
  const out = salaryRow(data, '2026-10-25');
  assert.equal(out.amount, 480000, 'o salário de 25/10 é anterior à operação');
  assert.equal(out.scenario, undefined);
  assert.equal(salaryRow(data, '2026-11-25').amount, 548472, 'o de 25/11 já recebe o ganho');
});

test('salário pulado antes da operação não deixa delta mensal no mês', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    eventOp(SALARY, { skip: true }),
    op({ kind: 'gain', amount: 100000, from: '2026-10-01' }),
  ]);
  // Sem salário em outubro, não há ganho de outubro: sobra zero, não R$ 684,72.
  assert.equal(catValues(data, 'sal')[0], 0);
  assert.equal(data.months[0].receita, 0);
  assert.equal(salaryRow(data, '2026-10-25').off, true);
  // Novembro segue com o ganho do mês.
  assert.equal(catValues(data, 'sal')[1], 548472);
});

test('salário adiado antes da operação leva o delta ao mês da nova data', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [
    eventOp(SALARY, { date: '2026-11-09' }),
    op({ kind: 'gain', amount: 100000, from: '2026-10-01' }),
  ]);
  // Outubro perde o salário e o delta; novembro recebe os dois pagamentos de
  // R$ 4.800, cada um com o ganho de R$ 684,72.
  assert.equal(catValues(data, 'sal')[0], 0);
  assert.equal(data.months[0].receita, 0);
  assert.equal(catValues(data, 'sal')[1], 960000 + 68472 * 2);
  assert.equal(data.months[1].receita, 960000 + 68472 * 2);
  const out = salaryRow(data, '2026-10-25');
  assert.equal(out.date, '2026-11-09');
  assert.equal(out.amount, 548472);
  // Dezembro e janeiro, sem ocorrência nos 60 dias, seguem o total mensal.
  assert.deepEqual(catValues(data, 'sal').slice(2), [548472, 548472]);
});

test('editar ou pular o salário depois da operação da folha não é stale', () => {
  const base = payload();
  const moved = Cenario.apply(base, [
    op({ kind: 'gain', amount: 100000, from: '2026-10-01' }),
    eventOp(SALARY, { date: '2026-11-09' }),
  ]);
  assert.equal(moved.results[1].stale, false, 'a folha não se passa por edição explícita');
  const out = salaryRow(moved.data, '2026-10-25');
  assert.equal(out.date, '2026-11-09');
  assert.equal(out.amount, 548472, 'a data do usuário mais o delta da folha');

  const skipped = Cenario.apply(base, [
    op({ kind: 'gain', amount: 100000, from: '2026-10-01' }),
    eventOp(SALARY, { skip: true }),
  ]);
  assert.equal(skipped.results[1].stale, false);
  assert.equal(salaryRow(skipped.data, '2026-10-25').off, true);
  assert.equal(skipped.data.months[0].receita, 0);
});

/** Meses e 60 dias, sem os selos: o que a ordem das ações não pode mudar. */
const shape = data => ({
  months: data.months.map(month => month.receita),
  rows: data.projecao.map(row => `${row.id}@${row.date}:${row.amount}`),
});

test('a ordem das ações não muda os meses nem os 60 dias', () => {
  const gain = op({ kind: 'gain', amount: 100000, from: '2026-10-01' });
  const loss = op({ id: 'op-p2', kind: 'provento', codigo: '0002', amount: 100000, from: '2026-10-01' });
  const moved = eventOp(SALARY, { date: '2026-11-09' });
  const skip = eventOp(SALARY, { skip: true });
  const apply = ops => shape(Cenario.apply(payload(), ops).data);
  const batch = apply([moved, gain]);
  // evento → operação e operação → evento.
  assert.deepEqual(apply([gain, moved]), batch);
  // duas operações da folha que se anulam, nas duas ordens.
  assert.deepEqual(apply([loss, gain]), apply([gain, loss]));
  assert.equal(apply([gain, loss]).months[0], 480000);
  // pular → operação, nas duas ordens, e despular: a edição que pula sai da
  // lista (a tela guarda uma por ocorrência) e o resultado volta ao lote.
  assert.deepEqual(apply([gain, skip]), apply([skip, gain]));
  assert.equal(apply([skip, gain]).months[0], 0);
  // Despular é remover a edição de pular: outubro volta com o salário e o delta.
  assert.equal(apply([gain]).months[0], 548472);
});

test('sem operação ativa no mês o delta é zero, ainda que o holerite seja de outro ano', () => {
  // Tabelas de 2025 no holerite (sem previdência nem dependentes) e meses de
  // 2026 na projeção: a conversão usa a tabela do mês projetado nos DOIS lados.
  const base = payload({ month: '2025-09', gross: 600000, net: 478777, pension: 0, dependents: 0,
    earnings: [], consignados: [] });
  const { data } = Cenario.apply(base, [op({ kind: 'gain', amount: 100000, from: '2026-11-01' })]);
  assert.equal(catValues(data, 'sal')[0], 480000, 'outubro não tem operação ativa');
  const out = salaryRow(data, '2026-10-25');
  assert.equal(out.amount, 480000);
  assert.equal(out.scenario, undefined);
  assert.ok(catValues(data, 'sal')[1] > 480000, 'novembro recebe a operação');
});
