// @ts-check
'use strict';
// Tooltips de Relatórios: composição, resultado e notas em blocos separados.
// Os produtores puros moram em web/relatorios-model.js; a página passa os fatos
// já calculados, e nenhum valor ausente vira zero.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/relatorios-model');
const { buildHistoricalGrade } = require('../actual/grade-historica');

const pt = model.createForLocale(createLocaleContext('pt-BR'));
const en = model.createForLocale(createLocaleContext('en'));

/** Blocos visíveis, sem NBSP, para comparar texto. */
const blocks = text => text.replace(/\u00a0/g, ' ').split('\n\n');
const flat = text => text.replace(/\u00a0/g, ' ');

function mes(over = {}) {
  return {
    month: '2026-07', label: 'Jul/26', hasData: true,
    incomeEffective: 1000000, totalExpenses: 800000,
    investSpent: 50000, reservaSpent: 50000,
    incomeRecurring: 900000, incomeVariable: 100000,
    fixedSpent: 400000, fixedBudgeted: 350000,
    guiltFreeSpent: 300000, guiltFreeBudgeted: 320000,
    otherSpent: 100000,
    savingsRate: 10, savingsRateTarget: 20,
    fixedRatioPct: 40,
    ...over,
  };
}

test('período do cabeçalho: um mês, mesmo ano e virada de ano', () => {
  assert.equal(pt.periodLabel([{ month: '2026-11' }]), 'Nov/26');
  assert.equal(pt.periodLabel([{ month: '2026-01' }, { month: '2026-11' }]), 'Jan–Nov/26');
  assert.equal(pt.periodLabel([{ month: '2025-11' }, { month: '2026-02' }]), 'Nov/25–Fev/26');
  assert.equal(pt.periodLabel([{ label: 'Mai/26' }]), 'Mai/26');
});

test('manchete: explica a média sem repetir a taxa nem listar as somas', () => {
  const tip = pt.historyTip({
    windowMonths: 2,
    months: [
      mes({ month: '2026-06', label: 'Jun/26', savingsRate: 0, savingsRateWithPayroll: { ...withPayroll, rate: 20 } }),
      mes({ month: '2026-07', label: 'Jul/26', savingsRate: 10, savingsRateWithPayroll: { ...withPayroll, rate: 24 } }),
    ],
  });
  const text = flat(tip);
  assert.equal(text,
    'Parte da receita-base que foi para investimentos e reserva, na média dos meses fechados. '
    + 'Inclui a previdência descontada do salário, do 13º e de outros pagamentos extras. '
    + 'Não conta o que a empresa deposita na previdência nem o FGTS; com eles, a média é 22%. '
    + 'A referência comum é guardar 20%.');
  assert.doesNotMatch(text, /taxa média|alvo médio|Ramit|Histórico|R\$|investimentos no período|reserva no período|receita-base no período|Jun\/26–Jul\/26/i);
});

test('manchete: sem holerite no período não inventa a média com holerite; mês sem dado fica fora', () => {
  const tip = pt.historyTip({
    windowMonths: 3,
    months: [
      mes({ month: '2026-05', label: 'Mai/26', hasData: false, savingsRate: 100, savingsRateWithPayroll: { rate: 50 } }),
      mes({ month: '2026-06', label: 'Jun/26', savingsRate: 0, savingsRateWithPayroll: null }),
      mes({ month: '2026-07', label: 'Jul/26', savingsRate: 0, savingsRateWithPayroll: null }),
    ],
  });
  const text = flat(tip);
  assert.match(text, /^Parte da receita-base/);
  assert.match(text, /Não conta o que a empresa deposita na previdência nem o FGTS\. A referência comum é guardar 20%\. 2 de 3 meses com dado; lacunas ficam fora da soma$/);
  assert.doesNotMatch(text, /com eles, a média|50%|100%|R\$/);
});

test('manchete: lacuna no período mantém o texto e avisa a cobertura em pt-BR e en', () => {
  const months = [
    mes({ month: '2026-01', label: 'Jan/26', savingsRate: 10 }),
    mes({ month: '2026-02', label: 'Fev/26', savingsRate: null }),
    mes({ month: '2026-03', label: 'Mar/26', savingsRate: 30 }),
  ];
  const ptText = flat(pt.historyTip({ windowMonths: 3, months }));
  assert.match(ptText, /^Parte da receita-base/);
  assert.match(ptText, /A referência comum é guardar 20%\. 2 de 3 meses com dado; lacunas ficam fora da soma$/);
  assert.doesNotMatch(ptText, /com eles, a média/);

  const enText = flat(en.historyTip({ windowMonths: 3, months }));
  assert.match(enText, /^The share of base income/);
  assert.match(enText, /The common reference is to save 20%\. 2 of 3 months with data; gaps stay out of the sum$/);
  assert.doesNotMatch(enText, /with them, the average/);
});

test('caixa: escopo e fechamento na composição; âncora nas notas', () => {
  const tip = pt.cashCardTip({
    saldos: [
      { month: '2026-06', label: 'Jun/26', saldo: 250000 },
      { month: '2026-07', label: 'Jul/26', saldo: 0 },
    ],
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Jun\/26–Jul\/26/);
  assert.match(composition, /contas no orçamento em reais/);
  assert.match(result, /Fechamento em Jul\/26: R\$ 0,00/);
  assert.match(notes, /âncora da Projeção/);
});

test('caixa: último mês sem medição não é fim da janela nem vira zero', () => {
  const tip = pt.cashCardTip({
    saldos: [
      { month: '2026-06', label: 'Jun/26', saldo: 250000 },
      { month: '2026-07', label: 'Jul/26', saldo: null },
    ],
  });
  const [composition, notes] = blocks(tip);
  assert.match(composition, /Caixa medido/);
  assert.match(notes, /O último mês da janela está sem medição/);
  assert.doesNotMatch(flat(tip), /fechamento em/);
  assert.doesNotMatch(flat(tip), /R\$ 0,00/);
});

test('receita × despesa: o que é e o que entra ou sai, sem listar valores nem repetir período', () => {
  const tip = pt.receitaDespesaTip({
    months: [
      mes({ month: '2026-06', label: 'Jun/26', hasData: false, incomeEffective: 0, totalExpenses: 0 }),
      mes({ month: '2026-07', label: 'Jul/26', incomeEffective: 1000000, totalExpenses: 800000 }),
    ],
  });
  const text = flat(tip);
  assert.match(text, /^O que entrou e o que saiu em cada mês fechado\./);
  assert.match(text, /A receita inclui os descontos do holerite, que não passam pela conta\./);
  assert.match(text, /as despesas descontadas no holerite/);
  assert.match(text, /aporte e resgate são transferência e não entram na despesa/);
  assert.match(text, /as Transferências reconciliam a diferença/);
  assert.match(text, /1 de 2 meses com dado/);
  assert.doesNotMatch(text, /Receita do mês|Receita do período|R\$|Despesa total:|Aportes \(|Resultado do período|Jun\/26–Jul\/26/);
  assert.match(flat(pt.receitaDespesaTip({ months: [mes({ hasData: false })] })), /Receita ou despesa do período indisponível/);
});

test('patrimônio: fotografia e escopo na composição; fim e variação no resultado', () => {
  const tip = pt.netWorthTip({
    history: { '2026-06': 10000000, '2026-07': 12500000 },
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Jun\/26–Jul\/26/);
  assert.match(composition, /Fotografia mensal/);
  assert.match(composition, /contas, investimentos, previdência, FGTS e imóvel, menos cartões e financiamentos/);
  assert.match(composition, /Contas em dólar só entram quando há cotação oficial \(PTAX\)\./);
  assert.match(result, /Patrimônio no fim da janela: R\$ 125\.000,00/);
  assert.match(result, /Variação no período: R\$ 25\.000,00/);
  assert.equal(notes, undefined, 'sem ressalva, o terceiro bloco não aparece');
});

test('patrimônio: último mês sem fotografia derruba resultado e variação', () => {
  const tip = pt.netWorthTip({
    history: { '2026-06': 10000000, '2026-07': null },
  });
  const [composition, notes] = blocks(tip);
  assert.match(composition, /Fotografia mensal/);
  assert.match(notes, /O último mês da janela está sem fotografia/);
  assert.doesNotMatch(flat(tip), /patrimônio no fim da janela/);
  assert.doesNotMatch(flat(tip), /R\$ 0,00/);
});

test('taxa de aporte: mês, aportes e receita antes do percentual', () => {
  const tip = pt.savingsCardTip({
    months: [
      mes({ month: '2026-06', label: 'Jun/26', savingsRate: 10, investSpent: 50000, reservaSpent: 50000, incomeEffective: 1000000 }),
      mes({ month: '2026-07', label: 'Jul/26', savingsRate: null }),
    ],
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Mês com dado mais recente: Jun\/26/);
  assert.match(composition, /Aportes do mês: R\$ 1\.000,00/);
  assert.match(composition, /Receita-base do mês: R\$ 10\.000,00/);
  assert.match(result, /Taxa de aporte do mês: 10%/);
  assert.match(notes, /Alvo do mês: 20%/);
  assert.match(notes, /o último mês da janela está sem dado/);
  assert.doesNotMatch(flat(tip), /Jul\/26.*R\$ 0,00/);
});

test('orçado × realizado: o que entra em cada lado e o mês sem orçamento, sem listar valores', () => {
  const tip = pt.budgetCardTip({ months: buildHistory({
    meses: [
      mes({ month: '2026-06', label: 'Jun/26' }),
      mes({ month: '2026-07', label: 'Jul/26', hasData: false }),
    ],
  }) });
  const text = flat(tip);
  assert.match(text, /Realizado: Fixos \+ Gasto livre \+ Outros\./);
  assert.match(text, /Orçado: Fixos \+ Gasto livre\./);
  assert.match(text, /Mês sem orçamento entra com orçado R\$ 0,00 e seu gasto conta no Δ/);
  assert.match(text, /1 de 2 meses com dado/);
  assert.doesNotMatch(text, /Realizado · Fixos:|Orçado · Fixos:|Realizado no período|Orçado no período|Δ do período|R\$ 4\.000,00|R\$ 3\.500,00|R\$ 1\.300,00|Jun\/26–Jul\/26/);
});

test('orçado × realizado: mês com gasto e sem orçamento conta no Δ, não fica de fora', () => {
  // A regra real de shapeMonth(): mês com dado sempre entra; sem alocação, o
  // orçado é R$ 0,00 e o gasto soma no Δ. A nota dizia o contrário.
  const months = buildHistory({
    meses: [
      mes({ month: '2026-06', label: 'Jun/26',
        fixedSpent: 0, guiltFreeSpent: 0, otherSpent: 0,
        fixedBudgeted: 0, guiltFreeBudgeted: 0 }),
      mes({ month: '2026-07', label: 'Jul/26',
        fixedSpent: 0, guiltFreeSpent: 0, otherSpent: 100000,
        fixedBudgeted: 0, guiltFreeBudgeted: 0 }),
    ],
  });
  const notes = flat(pt.budgetCardTip({ months }));
  assert.match(notes, /Mês sem orçamento entra com orçado R\$ 0,00/);
  assert.doesNotMatch(notes, /ficam fora|exclu/i,
    'a nota não pode afirmar que o mês sem orçamento fica de fora');
  assert.doesNotMatch(notes, /\+R\$ 1\.000,00|Realizado · Fixos|Δ do período/);

  const enTips = flat(en.budgetCardTip({ months }));
  assert.match(enTips, /A month without a budget enters with budgeted R\$ 0\.00/);
  assert.doesNotMatch(enTips, /stay out|excluded/i);
});

test('orçado × realizado: sem abertura por recorte, o tooltip não cita composição por recorte', () => {
  // A abertura por recorte (Fixos/Gasto livre/Outros) é o subconjunto com os
  // recortes; o Δ soma os meses com dado — inclusive o que não tem a abertura.
  // Sem a composição por recorte no tooltip, a nota antiga perdeu o sentido e
  // não deve reaparecer.
  const months = [
    {
      month: '2026-06', label: 'Jun/26', hasData: true,
      budgetComparison: { budgeted: 100000, spent: 150000, delta: 50000 },
      fixedSpent: 100000, guiltFreeSpent: 50000, otherSpent: 0,
      fixedBudgeted: 100000, guiltFreeBudgeted: 0,
    },
    {
      month: '2026-07', label: 'Jul/26', hasData: true,
      budgetComparison: { budgeted: 0, spent: 100000, delta: 100000 },
    },
  ];
  const text = flat(pt.budgetCardTip({ months }));
  assert.match(text, /^Realizado: Fixos \+ Gasto livre \+ Outros\./);
  assert.match(text, /Orçado: Fixos \+ Gasto livre\./);
  assert.match(text, /Mês sem orçamento entra com orçado R\$ 0,00/);
  assert.doesNotMatch(text, /recorte|composição/i);
  assert.doesNotMatch(text, /Orçado · Fixos:|Realizado · Fixos:|\+R\$ 1\.500,00/);

  const enText = flat(en.budgetCardTip({ months }));
  assert.match(enText, /^Actual: Fixed \+ Guilt-free \+ Other\./);
  assert.doesNotMatch(enText, /breakdown|composition|\bcut\b/i);
});

test('orçado × realizado: sem mês com dado, a nota fala de dado, não de orçamento', () => {
  const months = buildHistory({ meses: [mes({ month: '2026-07', label: 'Jul/26', hasData: false })] });
  const notes = flat(pt.budgetCardTip({ months }));
  assert.match(notes, /Sem meses com dado para comparar/);
  assert.doesNotMatch(notes, /orçamento comparável/);
});

test('orçado × realizado: explica a folha só se algum mês do período tem ajuste de folha', () => {
  const withoutPayroll = mes({ fixedBudgetSpent: 400000 });
  const legacy = mes();
  for (const locale of ['pt-BR', 'en']) {
    for (const tone of /** @type {const} */ (['desativado', 'tars'])) {
      const context = createLocaleContext(locale, tone);
      const localized = model.createForLocale(context);
      const note = context.t('relatorios:tips.budget.payroll');
      assert.match(note, locale === 'pt-BR' ? /descontos do holerite/ : /Payslip deductions/);
      for (const fixedBudgetSpent of [250000, 420000]) {
        const { months } = localized.buildHistoryView({ meses: [withoutPayroll, mes({ fixedBudgetSpent }), legacy] });
        assert.ok(localized.budgetCardTip({ months }).includes(note));
      }
      const { months } = localized.buildHistoryView({ meses: [withoutPayroll, legacy] });
      assert.ok(!localized.budgetCardTip({ months }).includes(note));
      assert.ok(!localized.budgetCardTip({ months: [] }).includes(note));
    }
  }
});

test('rigidez: Fixos e receita-base antes da razão; último mês sem dado é nota', () => {
  const tip = pt.rigidityCardTip({
    months: [
      mes({ month: '2026-06', label: 'Jun/26', fixedRatioPct: 40, fixedSpent: 400000, incomeEffective: 1000000 }),
      mes({ month: '2026-07', label: 'Jul/26', fixedRatioPct: null }),
    ],
    fixedRatioMax: 0.7,
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Mês com dado mais recente: Jun\/26/);
  assert.match(composition, /Fixos do mês: R\$ 4\.000,00/);
  assert.match(composition, /Receita-base do mês: R\$ 10\.000,00/);
  assert.match(result, /Rigidez do mês \(Fixos ÷ receita-base\): 40%/);
  assert.match(notes, /Teto de Fixos: 70%/);
  assert.match(notes, /o último mês da janela está sem dado/);
  assert.doesNotMatch(flat(tip), /Jul\/26.*R\$ 0,00/);
});

test('mix de receita: recorrente e variável antes do total; lacuna fica fora', () => {
  const tip = pt.incomeMixTip({
    months: [
      mes({ month: '2026-06', label: 'Jun/26', hasData: false }),
      mes({ month: '2026-07', label: 'Jul/26', incomeRecurring: 900000, incomeVariable: 100000 }),
    ],
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Recorrente no período: R\$ 9\.000,00/);
  assert.match(composition, /Variável no período: R\$ 1\.000,00/);
  assert.match(result, /Total no período: R\$ 10\.000,00/);
  assert.match(notes, /média recorrente/);
  assert.match(notes, /1 de 2 meses com dado/);
});

test('transferências: entradas e saídas antes do líquido; reconciliação com o Caixa nas notas', () => {
  const tip = pt.transfersCardTip({
    xfers: [
      { month: '2026-06', label: 'Jun/26', byCategory: {
        '🐷 Reserva': { credit: 0, debit: 10000 },
        '🔁 Empréstimos': { credit: 50000, debit: 20000 },
      } },
      { month: '2026-07', label: 'Jul/26', byCategory: {} },
    ],
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Jun\/26–Jul\/26/);
  assert.match(composition, /O que entrou no período: R\$ 500,00/);
  assert.match(composition, /O que saiu no período: R\$ 300,00/);
  assert.match(result, /Diferença no período \(o que entrou − o que saiu\): R\$ 200,00/);
  assert.match(notes, /ΔCaixa = \(Receita − Despesa\) \+ líquido das Transferências/);
  assert.match(notes, /indicadores patrimoniais/);
});

test('concentração: janela, universo e acumulados; metade e 10 maiores no resultado', () => {
  const tip = pt.concentrationTip({
    conc: {
      windowMonths: 12, totalTxns: 412, totalCents: 80000000,
      n50: 23, n50Share: 23 / 412, top10Share: 0.34,
    },
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Histórico · 12 meses fechados/);
  assert.match(composition, /despesa operacional/);
  assert.match(composition, /Transações no universo: 412/);
  assert.match(composition, /Gasto acumulado: R\$ 800\.000,00/);
  assert.match(result, /Metade do gasto em 23 transações \(6% do total\)/);
  assert.match(result, /As 10 maiores somam 34% do gasto/);
  assert.match(notes, /Leitura de forma/);
});

test('concentração: sem janela suficiente é nota, não zeros', () => {
  const tip = pt.concentrationTip({ conc: null });
  assert.equal(blocks(tip).length, 1);
  assert.match(flat(tip), /Sem janela ou transações suficientes/);
  assert.doesNotMatch(flat(tip), /R\$ 0,00/);
});

test('tendência da rigidez: amostra e método na composição; inclinação no resultado; interpretação nas notas', () => {
  const tip = pt.trendTip({
    tendencia: {
      monthsUsed: 18,
      fixed: { slopePerMonth: 24000, pctVsFirst: 0.12 },
      operational: { slopePerMonth: 30000, pctVsFirst: 0.05 },
    },
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Amostra: 18 meses com dado/);
  assert.match(composition, /mínimos quadrados sobre os Fixos/);
  assert.match(result, /Inclinação: ≈ \+R\$ 240,00\/mês/);
  assert.match(notes, /raramente volta a descer/);
});

test('não alocado: mês com transações e sem orçamento mantém o valor real; só a referência cai', () => {
  // `_fluxoDoMes()` calcula `saldo = receita − destinado` para todo mês vivo e
  // `renderGrade()` mostra esse valor; `saldoOrcado` é o único que depende de
  // orçamento comparável. A nota não pode dizer que o Não alocado fica
  // indisponível.
  const report = {
    income: { effective: 250000, budgeted: 0, received: 250000, categories: [] },
    fixos: { budgeted: 0, spent: 92000, groups: [] },
    guiltFree: { budgeted: 0, spent: 41000, groups: [] },
    other: { budgeted: 0, spent: 5000, groups: [] },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0, count: 0 } },
    expenses: { total: 138000 },
    investimento: { spent: 10000, budgeted: 0 },
    reserva: { spent: 3000, budgeted: 0 },
  };
  const grade = buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report }]);
  assert.equal(grade.months[0].saldo, 250000 - (138000 + 13000));
  assert.equal(grade.months[0].saldoOrcado, null);

  const notes = blocks(pt.gradeNotAllocatedTip({ envelope: false }))[2];
  assert.match(notes, /O valor real aparece/);
  assert.match(notes, /referência orçada/);
  assert.doesNotMatch(notes, /mês sem orçamento comparável fica indisponível/,
    'o valor real está disponível; só a referência orçada fica sem par');

  const envelopeNotes = blocks(pt.gradeNotAllocatedTip({ envelope: true }))[2];
  assert.match(envelopeNotes, /referência orçada/);
  assert.match(envelopeNotes, /valor real nunca fica em R\$ 0,00/,
    'a ressalva do Envelope não retira o valor real do Não alocado');
});

test('grade: linhas de total, aportes, não alocado, transferências, caixa e capacidade em três blocos', () => {
  const tips = [
    pt.gradeIncomeTip(),
    pt.gradeTotalExpensesTip(),
    pt.gradeContributionsTip(),
    pt.gradeNotAllocatedTip({ envelope: false }),
    pt.gradeOtherTransfersTip(),
    pt.gradeCashClosingTip(),
    pt.gradeCapacityTip(),
    pt.gradeAllocatedTip(),
    pt.gradeCarryInTip(),
    pt.gradeFinalBalanceTip(),
  ];
  for (const tip of tips) assert.equal(blocks(tip).length, 3, 'composição, resultado e notas');
  assert.match(blocks(pt.gradeTotalExpensesTip())[0], /Fixos \+ Gasto livre \+ Outros/);
  assert.match(blocks(pt.gradeTotalExpensesTip())[2], /gasto oculto e não categorizado/);
  assert.match(blocks(pt.gradeContributionsTip())[0], /aportes menos resgates/);
  assert.match(blocks(pt.gradeContributionsTip())[2], /Resgate entra negativo/);
  assert.match(blocks(pt.gradeNotAllocatedTip({ envelope: false }))[2], /nunca fica em R\$ 0,00/);
  assert.match(blocks(pt.gradeNotAllocatedTip({ envelope: true }))[2], /No Envelope/);
  assert.match(blocks(pt.gradeOtherTransfersTip())[0], /Caixa do mês − caixa do mês anterior − Saldo após aportes/);
  assert.match(blocks(pt.gradeCashClosingTip())[1], /Saldo após aportes \+ Outras transferências/);
  assert.match(blocks(pt.gradeCapacityTip())[0], /Alocado \+ saldo trazido/);
});

test('inglês: mesmos textos e vocabulário do idioma', () => {
  const tip = en.receitaDespesaTip({
    months: [mes({ month: '2026-07', label: 'Jul/26', incomeEffective: 1000000, totalExpenses: 800000 })],
  });
  const text = flat(tip);
  assert.match(text, /^What came in and what went out in each closed month\./);
  assert.match(text, /hidden and uncategorized/);
  assert.match(text, /Transfers explain the difference/);
  assert.doesNotMatch(text, /Income for the month|Total expenses:|Contributions|Result for the period|R\$/);

  const head = flat(en.historyTip({
    windowMonths: 1,
    months: [mes({ month: '2026-07', label: 'Jul/26', savingsRate: 10, savingsRateTarget: 20, savingsRateWithPayroll: { rate: 24 } })],
  }));
  assert.match(head, /^The share of base income/);
  assert.match(head, /with them, the average is 24%\./);
  assert.match(head, /The common reference is to save 20%\.$/);
  assert.doesNotMatch(head, /average rate:|average target:|History|R\$|Ramit/);

  const partial = flat(en.historyTip({
    windowMonths: 3,
    months: [
      mes({ month: '2026-05', label: 'May/26', savingsRate: 10 }),
      mes({ month: '2026-06', label: 'Jun/26', savingsRateWithPayroll: { ...withPayroll, rate: 20 } }),
      mes({ month: '2026-07', label: 'Jul/26', savingsRateWithPayroll: { ...withPayroll, rate: 24 } }),
    ],
  }));
  assert.match(partial, /with them, the average is 22%, only in the 2 months with payroll\./);

  const single = flat(en.historyTip({
    windowMonths: 2,
    months: [
      mes({ month: '2026-06', label: 'Jun/26', savingsRateWithPayroll: { ...withPayroll, rate: 24 } }),
      mes({ month: '2026-07', label: 'Jul/26', savingsRate: 10 }),
    ],
  }));
  assert.match(single, /with them, the average is 24%, only in the month with payroll\./);
});

/** O mesmo caminho da página: o payload passa por buildHistoryView antes dos tips. */
function buildHistory(payload) {
  return model.buildHistoryView(payload).months;
}

const withPayroll = { rate: 24, aportes: 100000, fgts: 72000, base: 1000000 };

test('taxa de aporte com o holerite: aportes, FGTS e base na composição; taxa no resultado', () => {
  const tip = pt.savingsCardTip({ months: [mes({ month: '2026-07', savingsRate: 10, savingsRateWithPayroll: withPayroll })] });
  const [composition, result] = blocks(tip);
  assert.match(composition, /Aportes \(com o holerite\): R\$ 1\.000,00/);
  assert.doesNotMatch(composition, /previdência complementar/);
  assert.match(composition, /FGTS a recolher: R\$ 720,00/);
  assert.match(composition, /Base \(receita-base \+ holerite\): R\$ 10\.720,00/);
  assert.match(result, /Taxa de aporte do mês: 10%/);
  assert.match(result, /Taxa de aporte com o holerite: 24%/);
  assert.match(flat(en.savingsCardTip({ months: [mes({ savingsRateWithPayroll: withPayroll })] })), /Contribution rate with payroll: 24%/);
  assert.match(flat(en.savingsCardTip({ months: [mes({ savingsRateWithPayroll: withPayroll })] })), /Base \(base income \+ payroll\): R\$ 10,720\.00/);
});

test('sem holerite do mês, o card não lista termos do holerite e a manchete não inventa taxa com holerite', () => {
  const cardTip = flat(pt.savingsCardTip({ months: [mes({ month: '2026-07', savingsRate: 10, savingsRateWithPayroll: null })] }));
  assert.doesNotMatch(cardTip, /folha|holerite|FGTS/);
  const headTip = flat(pt.historyTip({ months: [mes()] }));
  assert.match(headTip, /Não conta o que a empresa deposita na previdência nem o FGTS\./);
  assert.doesNotMatch(headTip, /com eles|folha|R\$/);
});

test('manchete: a média com o holerite usa só os meses que têm holerite e avisa a cobertura', () => {
  const tip = pt.historyTip({ windowMonths: 2, months: [
    mes({ month: '2026-06', label: 'Jun/26', savingsRateWithPayroll: { ...withPayroll, rate: 20 } }),
    mes({ month: '2026-07', label: 'Jul/26', savingsRateWithPayroll: { ...withPayroll, rate: 24 } }),
    mes({ month: '2026-05', label: 'Mai/26' }),
  ] });
  assert.match(flat(tip), /com eles, a média é 22%, só nos 2 meses com holerite\./);
  assert.doesNotMatch(flat(tip), /\(2\)/);

  const single = pt.historyTip({ windowMonths: 2, months: [
    mes({ month: '2026-06', label: 'Jun/26', savingsRateWithPayroll: { ...withPayroll, rate: 24 } }),
    mes({ month: '2026-07', label: 'Jul/26', savingsRate: 10 }),
  ] });
  assert.match(flat(single), /com eles, a média é 24%, só no mês com holerite\./);
  assert.doesNotMatch(flat(single), /só nos/);
});
