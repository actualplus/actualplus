'use strict';
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');

// O carregador da VM (com os módulos reais de formatação e markup) mora em
// tests/_relatorios-harness.js desde que o teste de layout do Orçado vs
// Realizado passou a precisar do mesmo markup de produção. Os blocos do mês
// corrente (fluxo, calendário, destino, agenda) saíram para o
// Dashboard — ver tests/mes-rendering.test.js.
const { loadRelatorios } = require('./_relatorios-harness.js');
const { semNbsp } = require('./_web-harness.js');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

test('renderGrade: homônimos têm dobras próprias e nome único reaproveita a chave anterior', () => {
  const { api, host } = loadRelatorios();
  api.setElements({ host });
  const grupo = (id, group) => ({ id, group, categories: [{ name: 'Despesa', spent: 100 }] });
  const render = groups => {
    api.renderGrade(buildHistoricalGrade([{ month: '2026-07', label: 'jul/26',
      report: { other: { groups, spent: groups.length * 100 } } }]), [], []);
    return host.innerHTML;
  };
  const html = render([grupo('g1', 'Avulsos'), grupo('g2', 'Avulsos'), grupo('g3', 'Extras')]);
  assert.match(html, /data-dobra="relatorios\.grade\.grupo::outros::id:g1"/);
  assert.match(html, /data-dobra="relatorios\.grade\.grupo::outros::id:g2"/);
  assert.doesNotMatch(html, /data-dobra-legado="relatorios\.grade\.outros::Avulsos"/);
  assert.match(html, /data-dobra-legado="relatorios\.grade\.outros::Extras"/);
  assert.match(render([grupo('g1', 'Renomeado')]), /data-dobra="relatorios\.grade\.grupo::outros::id:g1"/);
});

test('renderHead: manchete é a taxa de aporte média dos meses fechados', () => {
  const { api, pheadCalls } = loadRelatorios();
  api.setElements({ hosts: { head: { innerHTML: '' } }, canvas: null, host: { innerHTML: '' } });

  api.renderHead([
    { month: '2026-01', label: 'Jan/26', savingsRate: 10, savingsRateTarget: 20 },
    { month: '2026-02', label: 'Fev/26', savingsRate: null, savingsRateTarget: 20 },
    { month: '2026-03', label: 'Mar/26', savingsRate: 30, savingsRateTarget: 20 },
  ]);
  let model = pheadCalls.at(-1);
  assert.equal(model.label, 'taxa de aporte média · Jan–Mar/26');
  assert.equal(model.value, '20%');
  assert.equal(model.judgment, 'pos', '20% ≥ meta de 20%');
  assert.match(model.tooltip, /2 de 3 meses com dado; lacunas ficam fora da soma/);
  // A janela é a faixa "Histórico · N meses fechados" e a meta é a linha do
  // gráfico Taxa de aporte: o cabeçalho não repete nenhuma das duas.
  assert.doesNotMatch(model.ctxHtml.replace(/<[^>]*>/g, ''), /meses|meta/);

  // Média com média dos mesmos meses: (10 + 30)/2 = 20% contra (0 + 40)/2 = 20%.
  // Com a meta só do último mês (40%), os dois meses seriam julgados fora.
  api.renderHead([
    { month: '2026-01', label: 'Jan/26', savingsRate: 10, savingsRateTarget: 0 },
    { month: '2026-02', label: 'Fev/26', savingsRate: 30, savingsRateTarget: 40 },
  ]);
  assert.equal(pheadCalls.at(-1).judgment, 'pos');
  const headTip = pheadCalls.at(-1).tooltip;
  assert.match(headTip, /^Parte da receita-base que foi para investimentos e reserva/);
  assert.match(headTip, /A referência comum é guardar 20%\.$/);
  assert.doesNotMatch(headTip, /taxa média:|alvo médio:|Ramit|investimentos no período|reserva no período|receita-base no período|R\$/);

  api.renderHead([{ month: '2026-01', label: 'Jan/26', savingsRate: 5, savingsRateTarget: 20 }]);
  model = pheadCalls.at(-1);
  assert.equal(model.label, 'taxa de aporte média · Jan/26');
  assert.equal(model.value, '5%');
  assert.equal(model.judgment, 'neg');

  api.renderHead([{ month: '2026-01', label: 'Jan/26', savingsRate: null }]);
  model = pheadCalls.at(-1);
  assert.equal(model.label, 'taxa de aporte média');
  assert.equal(model.value, '—');
  assert.equal(model.judgment, null);
});

test('renderHead: ao lado da taxa, Ficou em caixa somado nos mesmos meses da média', () => {
  const { api, pheadCalls } = loadRelatorios();
  api.setElements({ hosts: { head: { innerHTML: '' } }, canvas: null, host: { innerHTML: '' } });

  api.renderHead([
    { month: '2026-01', savingsRate: 10, leftInCash: -300000 },
    { month: '2026-02', savingsRate: null, leftInCash: 999900 },
    { month: '2026-03', savingsRate: 30, leftInCash: 100000 },
  ]);
  const ctx = semNbsp(pheadCalls.at(-1).ctxHtml);
  assert.match(ctx, /Ficou em caixa no período/);
  assert.match(ctx, /class="prv">−R\$ 2\.000,00</, 'mês fora da média fica fora da soma');
  assert.match(ctx, /data-tooltip="[^"]+"/);
});

test('renderHead: Ficou em caixa de mês sem valor fica indisponível, nunca zero', () => {
  const { api, pheadCalls } = loadRelatorios();
  api.setElements({ hosts: { head: { innerHTML: '' } }, canvas: null, host: { innerHTML: '' } });

  api.renderHead([
    { month: '2026-01', savingsRate: 10, leftInCash: 100000 },
    { month: '2026-02', savingsRate: 30, leftInCash: null },
  ]);
  const ctx = semNbsp(pheadCalls.at(-1).ctxHtml);
  assert.match(ctx, /Ficou em caixa no período[\s\S]*indisponível/);
  assert.doesNotMatch(ctx, /R\$/);
});

test('renderHead mostra o período dos meses fechados que entram na média (Jan–Nov/26)', () => {
  const { api, pheadCalls } = loadRelatorios();
  api.setElements({ hosts: { head: { innerHTML: '' } }, canvas: null, host: { innerHTML: '' } });
  const meses = Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, '0')}`,
    label: '',
    savingsRateTarget: 20,
    savingsRate: i < 11 ? 10 + i : null,
  }));
  api.renderHead(meses);
  const model = pheadCalls.at(-1);
  assert.equal(model.label, 'taxa de aporte média · Jan–Nov/26');
  assert.equal(model.value, '15%');
});

test('gráficos preservam lacunas de dados e não fixam a rigidez em 100%', () => {
  const { api, charts } = loadRelatorios();
  const meses = [
    { month: '2026-01', label: 'jan.', savingsRate: null, fixedRatioPct: null, investSpent: 0, reservaSpent: 0 },
    { month: '2026-02', label: 'fev.', savingsRate: 125, fixedRatioPct: 115, investSpent: 10000, reservaSpent: 0 },
  ];

  api.renderTaxaPoupanca(meses);
  api.renderRigidez(meses, 0.7);

  const savings = charts[0].config;
  const rigidity = charts[1].config;
  assert.deepEqual(savings.data.datasets[0].data, [null, 125]);
  assert.equal(savings.options.plugins.tooltip.callbacks.label({ datasetIndex: 0, raw: null }), 'Sem dados');
  assert.deepEqual(rigidity.data.datasets[0].data, [null, 115]);
  assert.equal(rigidity.options.plugins.tooltip.callbacks.label({ datasetIndex: 0, raw: null }), 'Sem dados');
  assert.equal(Object.hasOwn(rigidity.options.scales.y, 'max'), false);
  assert.ok(rigidity.options.scales.y.suggestedMax >= 125);
});

test('rigidez rotula o limite de fixos como teto, não meta', () => {
  // Fixos é TETO (acompanha a receita), não meta — "Meta" é só taxa de
  // poupança/reserva em meses (regra pós-v2.110.0). A legenda e o rótulo da
  // linha de referência carregam o mesmo limite; um "Meta" aqui é erro de
  // categoria.
  const { api } = loadRelatorios();
  const rig = { innerHTML: '' };
  api.setElements({ canvas: {}, hosts: { rigidez: rig } });
  api.renderRigidez([{ month: '2026-02', label: 'fev.', fixedRatioPct: 40 }], 0.7);
  assert.match(rig.innerHTML, /Teto: ≤70% em Fixos/);
  assert.ok(!/Meta/.test(rig.innerHTML),
    'o card de rigidez voltou a rotular o teto de fixos como "Meta"');
});

test('resumo do Patrimônio preserva o sinal negativo', () => {
  const { api } = loadRelatorios();
  const hosts = { patrimonio: { innerHTML: '' } };
  api.setElements({ canvas: {}, host: hosts.patrimonio, hosts });

  api.renderPatrimonio({ '2026-02': -10000 });

  // "Fev/26" capitalizado: é o que o app sempre imprimiu (MONTH_PT real). O
  // esperado minúsculo era artefato do MONTH_PT stubado deste harness.
  assert.match(semNbsp(hosts.patrimonio.innerHTML), /Patrimônio: Fev\/26 −R\$ 100,00\./);
});

test('Patrimônio omite o rótulo de fim de linha quando o último mês está nulo', () => {
  // endLabelPlugin chama getPixelForValue(null) → NaN → rótulo não desenhado.
  // O forecast já tinha o guarda; aqui o plugins fica vazio sem último valor.
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, hosts: { patrimonio: host } });

  api.renderPatrimonio({ '2026-02': 100000, '2026-03': null });
  assert.equal(charts[0].config.plugins.length, 0,
    'endLabelPlugin deve ser omitido com último valor nulo');

  api.renderPatrimonio({ '2026-02': 100000, '2026-03': 125000 });
  assert.equal(charts[1].config.plugins.length, 1,
    'endLabelPlugin presente com último valor válido');
});

test('Patrimônio longe do zero é linha pura; cruzando o zero, mantém a área', () => {
  // T8 da revisão de design: com o eixo truncado, a área exagerava +1,5% como
  // subida íngreme. A série do Patrimônio vem em centavos.
  const { api, charts } = loadRelatorios();
  api.setElements({ canvas: {}, hosts: { patrimonio: { innerHTML: '' } } });

  api.renderPatrimonio({ '2026-02': 87400000, '2026-03': 88800000 });
  assert.equal(charts[0].config.data.datasets[0].fill, false);

  api.renderPatrimonio({ '2026-02': -50000, '2026-03': 80000 });
  assert.equal(charts[1].config.data.datasets[0].fill.target, 'origin');
});

// Horizonte longo: nota de projeção a 10 anos no slot .rpt-chips do card
// Patrimônio, só quando o payload traz `horizonteLongo`.
test('renderPatrimonio: horizonteLongo acrescenta a nota de projeção de 10 anos', () => {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, hosts: { patrimonio: host } });
  const hist = { '2026-02': 10000000, '2026-03': 12000000 };

  api.renderPatrimonio(hist);
  assert.doesNotMatch(host.innerHTML, /rpt-note|Projeção 10 anos/);

  api.renderPatrimonio(hist, {
    years: 10, monthlyAporteCents: 100000, realReturn: 0.05,
    endValueCents: 30000000, bandLowCents: 24000000, bandHighCents: 38000000,
  });
  assert.match(host.innerHTML, /rpt-note/);
  assert.match(semNbsp(host.innerHTML), /aportar todo mês R\$ 1\.000 \(a meta[^)]*\) e tiver 5% de retorno real/);
  assert.match(semNbsp(host.innerHTML), /chega a ~R\$ 300 mil em 10 anos/);
  assert.match(host.innerHTML, /não é promessa/);
});

test('cada canvas do histórico recebe resumo textual com valores e lacunas', () => {
  const { api } = loadRelatorios();
  const hosts = {
    patrimonio: { innerHTML: '' },
    receitaDespesa: { innerHTML: '' },
    receitaMix: { innerHTML: '' },
    rigidez: { innerHTML: '' },
    saldoAcumulado: { innerHTML: '' },
    taxaPoupanca: { innerHTML: '' },
    xfers: { innerHTML: '' },
  };
  api.setElements({ canvas: {}, host: hosts.taxaPoupanca, hosts });
  const meses = [
    { month: '2026-02', label: 'Fev/26', savingsRate: 114, savingsRateTarget: 5, fixedRatioPct: 114, investSpent: 10000, reservaSpent: 5000, incomeRecurring: 500000, incomeVariable: 0, incomeEffective: 500000, totalExpenses: 300000 },
    { label: '<Mar/26>', savingsRate: 44, savingsRateTarget: 3, fixedRatioPct: null, investSpent: 20000, reservaSpent: 0, incomeRecurring: 400000, incomeVariable: 100000, incomeEffective: 500000, totalExpenses: 300000 },
  ];

  api.renderSaldoAcumulado([
    { month: '2026-02', label: 'Fev/26', saldo: 250000 },
    { month: '2026-03', label: '<Mar/26>', saldo: -30000 },
  ]);
  api.renderReceitaDespesa(meses);
  api.renderPatrimonio({ '2026-02': 100000, '2026-03': 125000 });
  api.renderTaxaPoupanca(meses);
  api.renderRigidez(meses, 0.7);
  api.renderReceitaMix(meses);
  api.renderXfers([
    { label: 'Fev/26', byCategory: { '📈 Investimentos': { credit: 0, debit: 10000 } } },
    { label: 'Mar/26', byCategory: {} },
  ]);

  Object.values(hosts).forEach((host) => {
    assert.match(host.innerHTML, /<canvas[\s\S]*?<p class="sr-only chart-summary">[\s\S]*?<\/p>/,
      'canvas sem resumo textual adjacente');
  });
  assert.match(hosts.rigidez.innerHTML, /Índice de rigidez orçamentária: Fev\/26 114%; &lt;Mar\/26&gt; sem dados\./);
  // A meta entra no resumo textual porque varia de mês a mês — sem ela o leitor
  // de tela ouve o número e não sabe contra o que compará-lo.
  assert.match(hosts.taxaPoupanca.innerHTML, /Taxa de aporte mensal: Fev\/26 114% \(alvo 5%\); &lt;Mar\/26&gt; 44% \(alvo 3%\)\./);
});

// Os dois cards novos NÃO fecham entre si, e a página precisa dizer por quê.
// O saldo pode andar muito menos do que o líquido das barras, porque há fluxos
// técnicos — um empréstimo entrando e um pagamento grande. Ambos os cards estão
// certos: empréstimo vive no grupo técnico de transferência, então move o caixa
// sem ser receita. O que faltava era o ponteiro entre eles, porque a explicação
// já estava na mesma página, três cards abaixo.
test('Caixa no fechamento e Receita × Despesa apontam para as Transferências', () => {
  const { api } = loadRelatorios();
  const hosts = { saldoAcumulado: { innerHTML: '' }, receitaDespesa: { innerHTML: '' } };
  api.setElements({ canvas: {}, host: hosts.saldoAcumulado, hosts });

  api.renderSaldoAcumulado([{ month: '2026-02', label: 'Fev/26', saldo: 250000 }]);
  api.renderReceitaDespesa([{
    month: '2026-02', label: 'Fev/26', incomeEffective: 500000, totalExpenses: 300000,
    investSpent: 0, reservaSpent: 0,
  }]);

  for (const [nome, host] of Object.entries(hosts)) {
    // Casa contra o TÍTULO do catálogo, não contra a string literal: renomear o
    // card de destino tem que quebrar aqui, senão a referência vira um ponteiro
    // para um card que não existe mais.
    assert.match(host.innerHTML, new RegExp(api.RPT.xfers.title, 'i'),
      `${nome} não aponta para o card "${api.RPT.xfers.title}", que é onde mora a `
      + 'explicação da diferença entre os dois');
  }
});

// Tendência de gasto: entra como linha extra na legenda do card Rigidez quando
// o payload traz `tendencia`. Sem ela, o card fica exatamente como antes.
test('renderRigidez: tendencia acrescenta a linha de creep dos fixos na legenda', () => {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { rigidez: host } });
  const meses = [
    { month: '2026-01', label: 'Jan/26', fixedRatioPct: 40 },
    { month: '2026-02', label: 'Fev/26', fixedRatioPct: 44 },
  ];

  api.renderRigidez(meses, 0.7);
  assert.doesNotMatch(host.innerHTML, /Tendência dos fixos/);

  api.renderRigidez(meses, 0.7, {
    monthsUsed: 18,
    fixed: { slopePerMonth: 24000, pctVsFirst: 0.12 },
    operational: { slopePerMonth: 30000, pctVsFirst: 0.05 },
  });
  assert.match(host.innerHTML, /Tendência dos fixos/);
  assert.match(host.innerHTML, /\+12% em 18 meses/);

  // pctVsFirst null (reta parte de zero) → sem linha, sem quebrar
  api.renderRigidez(meses, 0.7, { monthsUsed: 8, fixed: null, operational: { slopePerMonth: 0, pctVsFirst: null } });
  assert.doesNotMatch(host.innerHTML, /Tendência d/);
});

// Concentração de gastos: card de leitura (markup, sem canvas). O texto visível
// é o conteúdo acessível — não há canvas exigindo resumo sr-only. Sem dado
// (janela curta), cai no estado vazio, não em zeros.
test('renderConcentracao: imprime agregados, expansor das maiores e degrada para vazio', () => {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { concentracao: host } });

  api.renderConcentracao({
    windowMonths: 12, totalTxns: 412, n50: 23, n50Share: 23 / 412, top10Share: 0.34,
    largest: [
      { date: '2026-02-14', description: 'Concessionária', amount: -1234500 },
      { date: '2026-01-03', description: 'Padaria <x>', amount: -99000 },
    ],
  });
  assert.match(host.innerHTML, /10 maiores<\/b> transações somam <b>34%<\/b> do que você gastou em 12 meses/);
  assert.match(host.innerHTML, /Metade desse gasto está em <b>23<\/b> transações — 6% das 412/);
  assert.match(host.innerHTML, /<details class="glist-more" data-dobra="relatorios\.maiores-lancamentos">/);
  assert.match(host.innerHTML, /Ver as 10 maiores/);
  assert.match(host.innerHTML, /class="conc-tx-date">14\/02</);
  assert.match(host.innerHTML, /class="conc-tx-desc">Concessionária</);
  assert.match(host.innerHTML, /val-out">−R\$\s*12\.345,00</);
  assert.match(host.innerHTML, /Padaria &lt;x&gt;/, 'descrição não foi escapada');
  assert.doesNotMatch(host.innerHTML, /<canvas/);

  // Payload antigo (sem `largest`): mantém os agregados, sem expansor, sem erro.
  api.renderConcentracao({
    windowMonths: 12, totalTxns: 412, n50: 23, n50Share: 23 / 412, top10Share: 0.34,
  });
  assert.match(host.innerHTML, /10 maiores/);
  assert.doesNotMatch(host.innerHTML, /glist-more/);

  api.renderConcentracao(null);
  assert.match(host.innerHTML, /Sem histórico suficiente/);
  assert.doesNotMatch(host.innerHTML, /0%|<canvas/);
});

test('série indisponível mostra estado próprio, distinto de período vazio', () => {
  const { api } = loadRelatorios();
  const hosts = {
    saldoAcumulado: { innerHTML: '' }, xfers: { innerHTML: '' },
    concentracao: { innerHTML: '' }, grade: { innerHTML: '' },
  };
  api.setElements({ canvas: {}, host: hosts.saldoAcumulado, hosts });

  api.renderSaldoAcumulado([], true);
  assert.match(hosts.saldoAcumulado.innerHTML, /indisponíve/i);
  assert.doesNotMatch(hosts.saldoAcumulado.innerHTML, /Sem dados neste período/,
    'falha não pode ser vendida como período legítimo sem dado');

  api.renderXfers([], true);
  assert.match(hosts.xfers.innerHTML, /indisponíve/i);
  assert.doesNotMatch(hosts.xfers.innerHTML, /Sem dados neste período/);

  api.renderConcentracao(null, true);
  assert.match(hosts.concentracao.innerHTML, /indisponíve/i);
  assert.doesNotMatch(hosts.concentracao.innerHTML, /Sem histórico suficiente/);

  api.renderGrade({
    label: 'jul/26',
    months: [{ month: '2026-07', label: 'jul/26', receita: 1000, despesa: 500,
      aportes: 0, destinado: 500, saldo: 500, saldoOrcado: null }],
    incomeSources: [], buckets: [],
  }, [], [], ['saldos', 'reservaSaldos']);
  assert.match(hosts.grade.innerHTML, /indisponíve/i,
    'as linhas de saldo medido precisam avisar que a ausência não é zero');
});

// A despesa da barra é a COMPLETA (`totalExpenses`, com oculto e
// não-categorizado) e é a MESMA da linha "Despesa" da grade. Até a v2.199.2 a
// barra somava os aportes e a mesma página mostrava dois números para "Despesa".
// Aporte e resgate são
// transferência (`actual/fluxo.js`, PLAN.md de 2026-09-15, DV6) e não movem a
// barra em nenhum sentido.
test('Receita × Despesa: despesa é totalExpenses, igual à grade; aporte e resgate ficam fora', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { receitaDespesa: host } });

  api.renderReceitaDespesa([
    {
      month: '2026-02', label: 'Fev/26',
      incomeEffective: 500000,
      totalOperational: 250000,   // não deve ser lido
      totalExpenses: 300000,      // = operacional + 50000 de oculto/não-categorizado
      investSpent: 40000,         // aporte
      reservaSpent: 10000,
    },
    {
      month: '2026-03', label: 'Mar/26',
      incomeEffective: 500000,
      totalExpenses: 300000,
      investSpent: -482940,       // resgate
      reservaSpent: 0,
    },
  ]);

  const [receita, despesa] = charts[charts.length - 1].config.data.datasets;
  assert.deepEqual(receita.data, [5000, 5000]);
  assert.deepEqual(despesa.data, [3000, 3000],
    'a barra tem que ser totalExpenses: aporte não soma, resgate não abate, '
    + 'totalOperational esconderia 500 de gasto real');
});

// Mês anterior ao orçamento (`hasData:false`) é lacuna, não R$ 0: zero
// afirmaria um mês inteiro sem gasto. Ausência do campo (payload antigo em cache)
// continua valendo como dado.
test('Receita × Despesa: mês sem dado vira lacuna, não zero', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { receitaDespesa: host } });

  api.renderReceitaDespesa([
    { month: '2025-09', label: 'Set/25', hasData: false, incomeEffective: 0, totalExpenses: 0 },
    { month: '2025-10', label: 'Out/25', incomeEffective: 100000, totalExpenses: 50000 },
  ]);

  const [receita, despesa] = charts[charts.length - 1].config.data.datasets;
  assert.deepEqual(receita.data, [null, 1000], 'mês pré-orçamento é lacuna na receita');
  assert.deepEqual(despesa.data, [null, 500],
    'sem o gap, set/25 desenharia uma barra de R$ 0 como se nada tivesse sido gasto');
});

test('Receita recorrente × variável: média ignora mês sem dado', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { receitaMix: host } });

  api.renderReceitaMix([
    { month: '2025-09', label: 'Set/25', hasData: false, incomeRecurring: 0, incomeVariable: 0 },
    { month: '2025-10', label: 'Out/25', incomeRecurring: 100000, incomeVariable: 0 },
    { month: '2025-11', label: 'Nov/25', incomeRecurring: 200000, incomeVariable: 0 },
  ]);

  const [recorrente, , media] = charts[charts.length - 1].config.data.datasets;
  assert.equal(recorrente.data[0], null, 'mês sem dado é lacuna');
  assert.deepEqual(media.data, [null, 1500, 1500],
    'a média recorrente é (1000+2000)/2 = 1500; incluir o mês sem dado daria 1000');
});

test('Taxa de aporte: meta e taxa do mês sem dado são lacuna', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { taxaPoupanca: host } });

  api.renderTaxaPoupanca([
    { month: '2025-09', label: 'Set/25', hasData: false, savingsRate: null, savingsRateTarget: null },
    { month: '2025-10', label: 'Out/25', savingsRate: 12, savingsRateTarget: 20 },
  ]);

  const [taxa, meta] = charts[charts.length - 1].config.data.datasets;
  assert.deepEqual(taxa.data, [null, 12]);
  assert.deepEqual(meta.data, [null, 20], 'a meta não pode virar uma reta em 0% no mês sem dado');
});

test('Receita × Despesa: mês sem os campos novos vira zero, não NaN', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { receitaDespesa: host } });

  api.renderReceitaDespesa([{ month: '2026-02', label: 'Fev/26' }]);

  const [receita, despesa] = charts[charts.length - 1].config.data.datasets;
  assert.deepEqual(receita.data, [0]);
  assert.deepEqual(despesa.data, [0], 'undefined somado vira NaN e o Chart.js desenha nada, sem erro');
});

// O saldo é medido, não acumulado: um mês negativo tem que continuar negativo na
// série, senão a linha nunca cruza o zero e o cruzamento perde o significado.
test('Caixa no fechamento: preserva o sinal e veste a cor do ÚLTIMO ponto', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { saldoAcumulado: host } });

  api.renderSaldoAcumulado([
    { month: '2026-02', label: 'Fev/26', saldo: 250000 },
    { month: '2026-03', label: 'Mar/26', saldo: -30000 },
  ]);

  const dataset = charts[charts.length - 1].config.data.datasets[0];
  assert.deepEqual(dataset.data, [2500, -300], 'Math.abs em saldo apagaria o descoberto');
  assert.equal(dataset.borderColor, '#a00', 'a linha fecha na cor do último valor, que é negativo');
});

test('Caixa no fechamento: série vazia mantém o card com o título, sem gráfico', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { saldoAcumulado: host } });
  const antes = charts.length;

  api.renderSaldoAcumulado([]);

  assert.equal(charts.length, antes, 'não pode construir Chart sem série');
  assert.match(host.innerHTML, /Caixa no fechamento/,
    'card sem título some da grade e a seção perde uma célula sem explicação');
});

// A marca de virada de ano existe porque a janela de 12 meses fechados sempre
// cruza Dez→Jan.
test('os dois gráficos novos marcam a virada de ano a partir do mês, não do rótulo', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { saldoAcumulado: host } });

  api.renderSaldoAcumulado([
    { month: '2025-12', label: 'Dez/25', saldo: 1000 },
    { month: '2026-01', label: 'Jan/26', saldo: 2000 },
  ]);

  const plugin = charts[charts.length - 1].config.plugins.find(p => p.id === 'yearBoundary');
  assert.deepEqual(plugin.years, [2025, 2026]);
});

test('Orçado vs Realizado: três colunas de dinheiro, com o Δ inteiro na tela', () => {
  // Quatro colunas de dinheiro mediam 370px e a área útil a 390px é 313px, então
  // o Δ — a CONCLUSÃO da tabela — saía cortado no meio do valor (`+R$ 3`).
  // Trocar 1fr por max-content (v2.77.0) mexeu na declaração e não na largura.
  // `Recebido` é receita, outro assunto num quadro cujo Δ é realizado − orçado:
  // sem ela sobram três colunas de dinheiro, que cabem com o Δ em coluna própria.
  const { api, host } = loadRelatorios();
  api.renderOrcadoRealizado([
    { label: 'Fev/26', fixedBudgeted: 3120000, guiltFreeBudgeted: 0,
      fixedSpent: 3585416, guiltFreeSpent: 0, otherSpent: 0 },
    { label: 'Mar/26', fixedBudgeted: 5200000, guiltFreeBudgeted: 0,
      fixedSpent: 5070279, guiltFreeSpent: 0, otherSpent: 0 },
  ]);

  const html = host.innerHTML;
  assert.ok(!/class="tscroll"/.test(html),
    'voltou a rolar horizontalmente — com 4 colunas a tabela cabe em 313px');

  const cols = html.match(/--cols:([^;"]*)/);
  assert.ok(cols, '--cols não declarado');
  assert.equal((cols[1].match(/px/g) || []).length >= 1, true);
  assert.match(cols[1], /repeat\(3,/, 'a grade deixou de ter 3 colunas de dinheiro');

  // Δ em coluna própria: magnitude sem "+"/"−" (convenção da tela, coberta pelo
  // teste de navegador) e cor do significado (acima vermelho, abaixo verde).
  // Reais inteiros, como a grade mês a mês; os centavos e o sentido em palavra
  // ficam no tooltip e no aria-label — a célula é focável para o leitor de tela
  // ouvir "acima/abaixo do orçado".
  assert.match(semNbsp(html), /<span class="num prv val-neg" tabindex="0" aria-label="R\$ 4\.654,16 acima do orçado" data-tooltip="R\$ 4\.654,16 acima do orçado">4\.654<\/span>/,
    'Δ de estouro sem o valor acessível ou fora da ordem de Tab');
  assert.match(semNbsp(html), /<span class="num prv val-pos" tabindex="0" aria-label="R\$ 1\.297,21 abaixo do orçado" data-tooltip="R\$ 1\.297,21 abaixo do orçado">1\.297<\/span>/,
    'Δ de folga sem o valor acessível ou fora da ordem de Tab');
  assert.match(html, /dtable-note[^>]*>Δ = realizado − orçado, sem sinal/, 'legenda do sentido do Δ');
  assert.match(html, /<span>Mês · R\$<\/span>/, 'a unidade saiu do cabeçalho');

  // Quatro células por linha: Mês, Orçado, Realizado, Δ.
  const primeiraLinha = html.match(/<div class="dtable-row">[\s\S]*?<\/div>/);
  assert.equal((primeiraLinha[0].match(/<span/g) || []).length, 4,
    'a linha deixou de ter exatamente 4 células');
});

test('RELATÓRIOS/GRADE: linhas de aporte saem assinadas e o resgate é negativo', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'jun/26–jul/26',
    months: [
      { month: '2026-06', label: 'jun/26', receita: 2500000, despesa: 1400000,
        aportes: 130000, destinado: 1530000, saldo: 970000, saldoOrcado: 900000 },
      { month: '2026-07', label: 'jul/26', receita: 2500000, despesa: 1400000,
        aportes: -80000, destinado: 1320000, saldo: 1180000, saldoOrcado: null },
    ],
    incomeSources: [{ cat: 'Salário', values: [2400000, 2400000] }],
    buckets: [
      { key: 'fixos', values: [900000, 900000], groups: [
        { grp: '🏠 Moradia', values: [900000, 900000],
          cats: [{ cat: 'Aluguel', values: [900000, 900000] }] }] },
      { key: 'res', values: [30000, -80000], groups: [] },
    ],
  }, [
    { month: '2026-06', label: 'jun/26', saldo: 1830000 },
    { month: '2026-07', label: 'jul/26', saldo: -120000 },
  ], [
    { month: '2026-06', label: 'jun/26', saldo: 640000 },
    { month: '2026-07', label: 'jul/26', saldo: 560000 },
  ]);

  assert.match(host.innerHTML, /val-neg[^>]*data-tooltip="−R\$ 800,00"/,
    'resgate tem que sair negativo — magnitude o faria parecer aporte');
  assert.match(semNbsp(host.innerHTML), /· saldo no fechamento: R\$ 5\.600,00"/,
    'o saldo da Reserva está no tooltip do mês');
  assert.doesNotMatch(host.innerHTML, /Reserva acumulada/, 'o saldo não tem mais linha própria');
  assert.match(host.innerHTML, /val-neg[^>]*data-tooltip="−R\$\u00A01\.200,00"/,
    'saldo acumulado negativo mantém o sinal');
});

test('RELATÓRIOS/GRADE: Outras transferências entre Saldo após aportes e Caixa, e o Caixa fecha', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'jun/26–jul/26',
    months: [
      { month: '2026-06', label: 'jun/26', receita: 2500000, despesa: 1400000,
        aportes: 130000, destinado: 1530000, saldo: 970000, saldoOrcado: null,
        transferencias: null },
      { month: '2026-07', label: 'jul/26', receita: 2500000, despesa: 1400000,
        aportes: 130000, destinado: 1530000, saldo: 970000, saldoOrcado: null,
        transferencias: -2920000 },
    ],
    incomeSources: [], buckets: [],
  }, [
    { month: '2026-06', label: 'jun/26', saldo: 1830000 },
    { month: '2026-07', label: 'jul/26', saldo: -120000 },
  ], []);

  const html = semNbsp(host.innerHTML);
  const naoAlocado = html.indexOf('>Saldo após aportes<');
  const transf = html.indexOf('>Outras transferências<');
  const caixa = html.indexOf('>Caixa no fechamento<');
  assert.ok(naoAlocado > 0 && naoAlocado < transf && transf < caixa, 'ordem das linhas');
  // 18.300 + 9.700 − 29.200 = −1.200: a linha fecha com o Caixa de julho.
  const linha = html.slice(transf, caixa);
  assert.match(linha, /<div class="grade-td prv" role="cell">—<\/div>/, 'junho sem medição sai em travessão');
  assert.match(linha, /val-neg[^>]*data-tooltip="−R\$ 29\.200,00"/, 'julho assinado');
  assert.match(html, /data-tooltip="[^"]*Saldo após aportes \+ Outras transferências[^"]*">Caixa no fechamento</,
    'o tooltip do Caixa diz com o que ele fecha');
});

test('RELATÓRIOS/GRADE: mês com relatório indisponível sai em travessão, sem zero nem transferência inventada', () => {
  const { api, host } = loadRelatorios();
  // Caixa medido (a linha Caixa no fechamento tem valor), mas o relatório do
  // mês falhou: todos os totais derivados dele são desconhecidos. A tela não
  // pode converter null em R$ 0,00 nem lançar a variação do caixa inteira em
  // Outras transferências.
  api.renderGrade({
    label: 'jun/26–jul/26',
    months: [
      { month: '2026-06', label: 'jun/26', receita: null, despesa: null,
        aportes: null, destinado: null, saldo: null, saldoOrcado: null,
        transferencias: null },
      { month: '2026-07', label: 'jul/26', receita: 2500000, despesa: 1400000,
        aportes: 130000, destinado: 1530000, saldo: 970000, saldoOrcado: null,
        transferencias: 0 },
    ],
    incomeSources: [{ cat: 'Salário', values: [null, 2400000] }],
    buckets: [
      { key: 'fixos', values: [null, 900000], groups: [
        { grp: '🏠 Moradia', values: [null, 900000],
          cats: [{ cat: 'Aluguel', values: [null, 900000] }] }] },
    ],
  }, [
    { month: '2026-06', label: 'jun/26', saldo: 1830000 },
    { month: '2026-07', label: 'jul/26', saldo: 1780000 },
  ], []);

  const html = semNbsp(host.innerHTML);
  assert.ok(html.indexOf('>Caixa no fechamento<') > 0);
  const despesa = html.slice(html.indexOf('>Total de despesas<'), html.indexOf('>Aportes líquidos<'));
  const transf = html.slice(html.indexOf('>Outras transferências<'), html.indexOf('>Caixa no fechamento<'));
  assert.match(despesa, /<div class="grade-td prv[^"]*"[^>]*>—<\/div>/,
    'despesa desconhecida é travessão, não "R$ 0,00"');
  assert.match(transf, /<div class="grade-td prv[^"]*"[^>]*>—<\/div>/,
    'sem relatório, o resíduo de transferências também é desconhecido');
  assert.doesNotMatch(transf, /R\$ 500,00/,
    'a variação de caixa não pode ser reclassificada como transferência inventada');
  assert.match(html, /data-tooltip="[^"]*Saldo após aportes \+ Outras transferências[^"]*">Caixa no fechamento</,
    'a linha de caixa continua apresentando a medição disponível');
});

test('RELATÓRIOS/GRADE: coluna Média é a média dos meses com dado de cada linha', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'jun/26–jul/26',
    months: [
      { month: '2026-06', label: 'jun/26', receita: 2500000, despesa: 1400000,
        aportes: 130000, destinado: 1530000, saldo: 970000, saldoOrcado: 900000 },
      { month: '2026-07', label: 'jul/26', receita: 2500000, despesa: 1400000,
        aportes: -80000, destinado: 1320000, saldo: 1180000, saldoOrcado: null },
    ],
    incomeSources: [{ cat: 'Salário', values: [2400000, 2400000] }],
    buckets: [
      { key: 'fixos', values: [900000, 900000], groups: [
        { grp: '🏠 Moradia', values: [900000, 900000],
          cats: [{ cat: 'Aluguel', values: [900000, 900000] }] }] },
      { key: 'res', values: [30000, -80000], groups: [] },
    ],
  }, [
    { month: '2026-06', label: 'jun/26', saldo: 1830000 },
    { month: '2026-07', label: 'jul/26', saldo: -120000 },
  ], [
    { month: '2026-06', label: 'jun/26', saldo: 640000 },
    { month: '2026-07', label: 'jul/26', saldo: 560000 },
  ]);

  const html = semNbsp(host.innerHTML);
  assert.match(html, /<div class="grade-th grade-col-avg" role="columnheader">Média<\/div>/, 'header ganha a coluna');
  assert.match(html, /data-tooltip="média de 2 meses: R\$ 25\.000,00"/, 'média da Receita');
  assert.match(html, /val-neg[^>]*data-tooltip="média de 2 meses: −R\$ 250,00"/,
    'média da Reserva é o resgate líquido, assinada');
  assert.match(html, /data-tooltip="média de 2 meses: R\$ 8\.550,00"/,
    'média do Caixa no fechamento (1830000 + -120000) / 2');
  assert.match(html, /data-tooltip="média de 2 meses: R\$ 10\.750,00"/,
    'média do Saldo após aportes');
  assert.doesNotMatch(html, /média de 1 mês/);
});

test('RELATÓRIOS/GRADE: o orçado mora no tooltip do Saldo após aportes, e mês sem orçamento diz isso', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'jun/26–jul/26',
    months: [
      { month: '2026-06', label: 'jun/26', receita: 2500000, despesa: 1400000,
        aportes: 130000, destinado: 1530000, saldo: 970000, saldoOrcado: -50000 },
      { month: '2026-07', label: 'jul/26', receita: 100, despesa: 50,
        aportes: 0, destinado: 50, saldo: 50, saldoOrcado: null },
    ],
    incomeSources: [], buckets: [],
  }, [], []);
  const html = semNbsp(host.innerHTML);
  const linha = html.slice(html.indexOf('>Saldo após aportes<'), html.indexOf('>Outras transferências<'));
  assert.match(linha, /data-tooltip="[^"]*\+R\$ 9\.700,00[^"]*orçado: −R\$ 500,00"/,
    'referência negativa mantém o sinal');
  assert.match(linha, /data-tooltip="[^"]*\+R\$ 0,50[^"]*sem orçamento no mês"/,
    'sem orçamento não vira "orçado: R$ 0"');
  assert.doesNotMatch(html, /Saldo após aportes orçado/, 'a referência não tem mais linha própria');
});

test('RELATÓRIOS/GRADE: Envelope troca saldo orçado por capacidade financiada', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    budgetMode: 'envelope',
    label: 'jun/26–jul/26',
    months: [{ month: '2026-07', label: 'jul/26', receita: 100, despesa: 50,
      aportes: 0, destinado: 50, saldo: 50,
      fundingAllocated: 80, fundingCarryIn: 20, fundingCapacity: 100, fundingBalance: 50 }],
    incomeSources: [], buckets: [],
  }, [], []);
  const html = host.innerHTML;
  // Alocado + Saldo trazido = Capacidade: as parcelas moram dentro dela.
  const capacidade = html.slice(html.indexOf('data-grp="capacidade"'), html.indexOf('>Saldo final<'));
  assert.match(capacidade, /<span class="trunc">Capacidade<\/span>/);
  assert.match(capacidade, />Alocado</);
  assert.match(capacidade, />Saldo trazido</);
  assert.match(html, /Saldo final/);
  assert.doesNotMatch(html, /Saldo após aportes orçado/);
  assert.doesNotMatch(html, /sem orçamento no mês/, 'Envelope não tem orçado de Tracking');
  assert.match(html, /quanto o Envelope carregou/);
});

test('RELATÓRIOS/GRADE: sem meses com dado mostra empty state, não tabela vazia', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({ label: '', months: [], incomeSources: [], buckets: [] }, [], []);
  assert.match(host.innerHTML, /Sem meses fechados neste período\./);
  assert.doesNotMatch(host.innerHTML, /class="grade"/);
});

test('RELATÓRIOS/GRADE: chips de alocação medem a fatia da receita no período', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'jul/26',
    months: [{ month: '2026-07', label: 'jul/26', receita: 1000000, despesa: 500000,
               aportes: 100000, destinado: 600000, saldo: 400000, saldoOrcado: null }],
    incomeSources: [],
    buckets: [{ key: 'fixos', values: [500000], groups: [] }],
  }, [], []);
  assert.match(host.innerHTML, /grade-alloc-item--fixos[\s\S]*?<strong>50%<\/strong>/);
});

/** Um mês com os cinco pilares e Outros, para os testes de ordem e percentual. */
function gradeCincoPartes() {
  const b = (key, v) => ({ key, values: [v], groups: [] });
  return {
    label: 'jul/26',
    months: [{ month: '2026-07', label: 'jul/26', receita: 1000000, despesa: 800000,
               aportes: 100000, destinado: 900000, saldo: 100000, saldoOrcado: null }],
    incomeSources: [],
    buckets: [b('fixos', 400000), b('guilt', 300000), b('res', 40000), b('inv', 60000),
      b('outros', 100000)],
  };
}

test('RELATÓRIOS/GRADE: Reserva antes de Investimentos, no grupo Aportes e nos selos', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade(gradeCincoPartes(), [], []);
  const html = semNbsp(host.innerHTML);
  const pos = label => html.indexOf('>' + label + '</div>');
  assert.ok(pos('Reserva') > 0 && pos('Reserva') < pos('Investimentos'), 'linha de pilar');
  assert.ok(html.indexOf('grade-alloc-item--res') < html.indexOf('grade-alloc-item--inv'), 'selo');
});

test('RELATÓRIOS/GRADE: rótulos dizem o que a linha soma', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade(gradeCincoPartes(), [], []);
  const html = semNbsp(host.innerHTML);
  assert.match(html, /Categoria \/ indicador · R\$/);
  assert.match(html, /Aportes líquidos/);
  assert.doesNotMatch(html, /Aportes para o futuro|Construção de patrimônio|Saldo orçado/);
});

test('RELATÓRIOS/GRADE: o fecho não repete conta de linha vizinha', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade(gradeCincoPartes(), [], []);
  const html = semNbsp(host.innerHTML);
  const ordem = ['>Total de despesas<', '<span class="trunc">Aportes líquidos</span>',
    '>Reserva<', '>Investimentos<', '>Saldo após aportes<', '>Outras transferências<',
    '>Caixa no fechamento<'].map(l => html.indexOf(l));
  assert.ok(ordem.every((p, i) => p > 0 && (i === 0 || p > ordem[i - 1])), 'ordem: ' + ordem);
  // Total destinado = despesas + aportes; a seção repetia o rótulo do grupo; o
  // orçado foi para o tooltip do Saldo após aportes.
  assert.doesNotMatch(html, /Total destinado|Aportes e resgates|Saldo após aportes orçado/);
  assert.match(html, /<div class="grade-row grade-row--bold grade-row--total" role="row"><div class="grade-lbl" role="rowheader"[^>]*>Saldo após aportes</,
    'o destaque do fecho é o Saldo após aportes');
  assert.doesNotMatch(html, /Reserva acumulada/, 'o saldo da Reserva mora no tooltip da Reserva');
  assert.doesNotMatch(html.slice(html.indexOf('>Caixa no fechamento<')), /class="grade-lbl/,
    'Caixa no fechamento é a última linha');
});

test('RELATÓRIOS/GRADE: saldo da Reserva no tooltip — negativo com sinal, ausente indisponível', () => {
  const { api, host } = loadRelatorios();
  const grade = gradeCincoPartes();
  grade.months.push({ month: '2026-08', label: 'ago/26', receita: 1000000, despesa: 800000,
    aportes: 100000, destinado: 900000, saldo: 100000, saldoOrcado: null });
  grade.buckets.forEach(b => b.values.push(b.values[0]));
  api.renderGrade(grade, [], [{ month: '2026-07', label: 'jul/26', saldo: -50000 }]);
  const html = semNbsp(host.innerHTML);
  assert.match(html, /data-tooltip="[^"]*R\$ 400,00[^"]*4% da receita de jul\/26 · saldo no fechamento: −R\$ 500,00"/);
  assert.match(html, /data-tooltip="[^"]*R\$ 400,00[^"]*4% da receita de ago\/26 · saldo no fechamento: indisponível"/,
    'mês sem medição não vira R$ 0');
  assert.doesNotMatch(html, /Investimentos[^"]*saldo no fechamento/, 'só a Reserva leva o saldo');
});

test('RELATÓRIOS/GRADE: pilar de aporte sem categoria não tem chevron; com categoria, abre direto nelas', () => {
  const { api, host } = loadRelatorios();
  const grade = gradeCincoPartes();
  grade.buckets.find(b => b.key === 'inv').groups = [
    { grp: '🔄 Xfers', values: [60000], cats: [
      { cat: 'Tesouro', values: [40000] }, { cat: 'Ações', values: [20000] }] },
  ];
  api.renderGrade(grade, [], []);
  const html = semNbsp(host.innerHTML);
  assert.doesNotMatch(html, /<span class="trunc">Reserva<\/span>/, 'Reserva sem categoria abriria nada');
  assert.match(html, /<div class="grade-row grade-sub grade-pillar grade-pillar--res" role="row"><div class="grade-lbl grade-g-lbl" role="rowheader">Reserva</);
  const inv = html.slice(html.indexOf('<div class="grade-subgrp" role="presentation" data-grp="inv"'));
  assert.match(inv, /^<div class="grade-subgrp" role="presentation" data-grp="inv" data-dobra-container><div class="grade-row grade-sub grade-pillar grade-pillar--inv" role="row">/);
  assert.match(inv, /grade-lbl--gtoggle[^>]*><button[^>]*><svg[^>]*>.*?<\/svg><span class="trunc">Investimentos<\/span><\/button>/);
  assert.ok(inv.indexOf('>Tesouro<') > 0 && inv.indexOf('>Ações<') > 0, 'categorias dentro do pilar');
  assert.doesNotMatch(html, /Xfers/, 'o grupo técnico do Actual não vira linha');
  assert.ok(html.indexOf('data-grp="aportes"') < html.indexOf('data-grp="inv"'), 'pilar dentro de Aportes');
});

test('RELATÓRIOS/GRADE: gasto sobre o Total de despesas, aporte sobre a receita', () => {
  const { api, host } = loadRelatorios();
  const grade = gradeCincoPartes();
  grade.buckets.find(b => b.key === 'fixos').groups = [
    { grp: 'Moradia', values: [400000], cats: [{ cat: 'Aluguel', values: [400000] }] },
  ];
  api.renderGrade(grade, [], []);
  const html = semNbsp(host.innerHTML);
  assert.match(html, /data-tooltip="[^"]*R\$ 4\.000,00[^"]*50% da despesa de jul\/26"/, 'Fixos: 4000/8000');
  assert.match(html, /data-tooltip="[^"]*R\$ 400,00[^"]*4% da receita de jul\/26 · /, 'Reserva: 400/10000');
});

test('RELATÓRIOS/GRADE: os seis selos são uma partição da receita', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade(gradeCincoPartes(), [], []);
  const shares = [...host.innerHTML.matchAll(/grade-alloc-item--(\w+)"[\s\S]*?<strong>(-?\d+)%<\/strong>/g)]
    .map(m => ({ key: m[1], share: Number(m[2]) }));
  assert.deepEqual(shares.map(s => s.key), ['fixos', 'guilt', 'res', 'inv', 'outros', 'livre']);
  assert.equal(shares.reduce((sum, s) => sum + s.share, 0), 100);
  assert.match(host.innerHTML, /Saldo após aportes <strong>10%<\/strong>/);
});

test('renderXfers: uma série líquida por mês, barra neutra e sem empilhamento', () => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { xfers: host } });

  api.renderXfers([
    { month: '2026-01', label: 'Jan/26',
      byCategory: { '📈 Investimentos': { credit: 0, debit: 120000 }, '🐷 Reserva': { credit: 0, debit: 64000 } } },
    { month: '2026-02', label: 'Fev/26',
      byCategory: { '🔁 Empréstimos': { credit: 600000, debit: 100000 } } },
  ]);

  const config = charts[charts.length - 1].config;
  assert.equal(config.type, 'bar');
  assert.equal(config.data.datasets.length, 1, 'a categoria não é mais um dataset');
  assert.deepEqual(config.data.datasets[0].data, [-1840, 5000],
    'cada mês é o líquido crédito − débito de byCategory (centavos → reais)');
  assert.equal(config.data.datasets[0].backgroundColor, '#00a',
    'cor neutra única (chartColors().blue no harness)');
  assert.equal(config.options.scales.x.stacked, undefined,
    'o empilhamento do telefone some com uma série só');
  assert.equal(config.options.scales.y.stacked, undefined);
});

test('renderXfers: detalhe lista a composição por mês e nota os meses sem movimento', () => {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { xfers: host } });

  api.renderXfers([
    { month: '2026-01', label: 'Jan/26',
      byCategory: { '📈 Investimentos': { credit: 0, debit: 120000 }, '🐷 Reserva': { credit: 0, debit: 64000 } } },
    { month: '2026-02', label: 'Fev/26',
      byCategory: { '📈 Investimentos': { credit: 0, debit: 0 } } },
  ]);

  const html = semNbsp(host.innerHTML);
  assert.match(html, /Ver composição por mês/);
  assert.match(html, /transf-detail-row/, 'cada mês com movimento vira linha');
  assert.match(html, /📈 Investimentos/);
  assert.match(html, /R\$ 1\.200,00/, 'valor assinado da categoria');
  assert.doesNotMatch(html, /transf-detail-parts/,
    'categoria de um sentido só: as partes repetiriam o líquido');
  assert.match(html, /Sem movimento em Fev\/26/);
});

test('renderXfers: categoria com os dois sentidos mostra as partes no detalhe e no resumo', () => {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { xfers: host } });

  api.renderXfers([
    { month: '2026-07', label: 'Jul/26',
      byCategory: { '🔁 Empréstimos': { credit: 5000000, debit: 3000000 } } },
  ]);

  const html = semNbsp(host.innerHTML);
  const detail = html.slice(html.indexOf('transf-detail'));
  assert.match(detail, /\+R\$ 20\.000,00/, 'o líquido continua à frente');
  assert.match(detail,
    /class="transf-detail-parts"[^>]*>[\s\S]*?\+R\$ 50\.000,00[\s\S]*?[−-]R\$ 30\.000,00/,
    'as duas partes assinadas numa linha secundária');
  assert.match(html, /chart-summary">[^<]*\+R\$ 50\.000,00 e [−-]R\$ 30\.000,00/,
    'o resumo acessível carrega as mesmas partes');
});

test('renderXfers: sem nenhum mês com movimento, não abre detalhe', () => {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { xfers: host } });

  api.renderXfers([
    { month: '2026-01', label: 'Jan/26', byCategory: { '📈 Investimentos': { credit: 0, debit: 0 } } },
  ]);

  assert.doesNotMatch(host.innerHTML, /Ver composição por mês/);
});

test('cards do histórico levam tooltip em blocos (composição, resultado e notas)', () => {
  const { api } = loadRelatorios();
  const hosts = {
    saldoAcumulado: { innerHTML: '' },
    receitaDespesa: { innerHTML: '' },
    patrimonio: { innerHTML: '' },
    taxaPoupanca: { innerHTML: '' },
    orcadoRealizado: { innerHTML: '' },
    rigidez: { innerHTML: '' },
    receitaMix: { innerHTML: '' },
    xfers: { innerHTML: '' },
    concentracao: { innerHTML: '' },
  };
  api.setElements({ canvas: {}, host: hosts.saldoAcumulado, hosts });
  const meses = [
    { month: '2026-06', label: 'Jun/26', incomeEffective: 1000000, totalExpenses: 800000,
      investSpent: 50000, reservaSpent: 50000, incomeRecurring: 900000, incomeVariable: 100000,
      savingsRate: 10, savingsRateTarget: 20, fixedRatioPct: 40,
      fixedSpent: 400000, fixedBudgeted: 350000, guiltFreeSpent: 300000,
      guiltFreeBudgeted: 320000, otherSpent: 100000 },
    { month: '2026-07', label: 'Jul/26', incomeEffective: 1100000, totalExpenses: 900000,
      investSpent: 60000, reservaSpent: 40000, incomeRecurring: 1000000, incomeVariable: 100000,
      savingsRate: 9, savingsRateTarget: 20, fixedRatioPct: 41,
      fixedSpent: 450000, fixedBudgeted: 360000, guiltFreeSpent: 350000,
      guiltFreeBudgeted: 330000, otherSpent: 100000 },
  ];

  api.renderSaldoAcumulado([
    { month: '2026-06', label: 'Jun/26', saldo: 250000 },
    { month: '2026-07', label: 'Jul/26', saldo: 300000 },
  ]);
  api.renderReceitaDespesa(meses);
  api.renderPatrimonio({ '2026-06': 10000000, '2026-07': 12500000 });
  api.renderTaxaPoupanca(meses);
  api.renderOrcadoRealizado(meses);
  api.renderRigidez(meses, 0.7);
  api.renderReceitaMix(meses);
  api.renderXfers([
    { month: '2026-06', label: 'Jun/26', byCategory: {
      '🐷 Reserva': { credit: 0, debit: 10000 },
    } },
    { month: '2026-07', label: 'Jul/26', byCategory: {} },
  ]);
  api.renderConcentracao({
    windowMonths: 2, totalTxns: 40, totalCents: 8000000,
    n50: 5, n50Share: 5 / 40, top10Share: 0.3,
  });

  for (const [name, host] of Object.entries(hosts)) {
    const found = host.innerHTML.match(/class="rpt-title" data-tooltip="([^"]*)"/);
    assert.ok(found, `${name} sem tooltip no título`);
    assert.ok(found[1].split('\n\n').length >= 2, `${name} com tooltip de um bloco só`);
    assert.doesNotMatch(found[1], /R\$ NaN/, `${name} com valor inválido no tooltip`);
  }
});

test('renderOrcadoRealizado: orçado indisponível mostra "—" em orçado e Δ e preserva o realizado', () => {
  const { api, host } = loadRelatorios();
  api.renderOrcadoRealizado([
    { label: 'Set/25', fixedBudgeted: 0, guiltFreeBudgeted: 0,
      fixedSpent: 300000, guiltFreeSpent: 0, otherSpent: 0 },
  ], { mode: 'envelope', available: false });

  const html = semNbsp(host.innerHTML);
  assert.ok(!/val-neg|val-pos/.test(html), 'Δ indisponível não pode virar estouro');
  assert.match(html, /<span class="num prv">—<\/span>/, 'orçado e Δ em travessão');
  assert.match(html, /data-tooltip="R\$ 3\.000,00">3\.000<\/span>/, 'realizado preservado');
});

test('RELATÓRIOS/GRADE: categorias seguem os reais exibidos mês a mês', () => {
  const { api, host } = loadRelatorios();
  const base = gradeCincoPartes();
  base.incomeSources = [
    { cat: 'Receita de centavos', values: [4, -49] },
    { cat: 'Receita compensada', values: [50, -50] },
  ];
  Object.assign(base.buckets.find(b => b.key === 'outros'), { values: [49, null], groups: [
    { grp: 'Grupo sem valor exibido', values: [49, null], cats: [{ cat: 'Despesa de centavos', values: [49, null] }] },
  ] });
  base.buckets.find(b => b.key === 'fixos').groups = [
    { grp: 'Grupo com valor', values: [100, -100], cats: [{ cat: 'Despesa compensada', values: [100, -100] }] },
  ];
  base.months.push({ ...base.months[0], month: '2026-08', label: 'ago/26' });
  api.renderGrade(base, [], []);
  assert.match(host.innerHTML, /Receita compensada/);
  assert.match(host.innerHTML, /Despesa compensada/);
  assert.doesNotMatch(host.innerHTML, /Receita de centavos|Despesa de centavos|Grupo sem valor exibido/);
});

test('RELATÓRIOS/GRADE: Acumulado soma o período em centavos; mensais e Média ficam iguais', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'jun/26–jul/26',
    months: [
      { month: '2026-06', label: 'jun/26', receita: 2500000, despesa: 1400000,
        aportes: 130000, destinado: 1530000, saldo: 970000, saldoOrcado: 900000 },
      { month: '2026-07', label: 'jul/26', receita: 2500000, despesa: 1400000,
        aportes: -80000, destinado: 1320000, saldo: 1180000, saldoOrcado: null },
    ],
    incomeSources: [{ cat: 'Salário', values: [2400000, 2400000] }],
    buckets: [
      { key: 'fixos', values: [900000, 900000], groups: [
        { grp: '🏠 Moradia', values: [900000, 900000],
          cats: [{ cat: 'Aluguel', values: [900000, 900000] }] }] },
    ],
  }, [
    { month: '2026-06', label: 'jun/26', saldo: 1830000 },
    { month: '2026-07', label: 'jul/26', saldo: -120000 },
  ], []);

  const html = semNbsp(host.innerHTML);
  const receita = html.slice(html.indexOf('>Receita<'), html.indexOf('>Despesas do dia a dia<'));
  // Mensais idênticos aos de antes; Acumulado = 25.000 + 25.000 = 50.000.
  assert.match(receita, />25\.000<\/div>[\s\S]*?>25\.000<\/div>/);
  assert.match(receita, /data-tooltip="soma de 2 meses: R\$ 50\.000,00">50\.000<\/div>/);
  assert.match(receita, /data-tooltip="média de 2 meses: R\$ 25\.000,00">25\.000<\/div>/);

  const saldo = html.slice(html.indexOf('>Saldo após aportes<'), html.indexOf('>Outras transferências<'));
  assert.match(saldo, /data-tooltip="soma de 2 meses: \+R\$ 21\.500,00">\+21\.500<\/div>/);

  // Caixa no fechamento é saldo: Acumulado em travessão com o porquê; Média
  // continua a mesma de antes (soma dos saldos dos meses / 2).
  const caixa = html.slice(html.indexOf('>Caixa no fechamento<'));
  const celulas = [...caixa.matchAll(/<div class="grade-td[^"]*"[^>]*>.*?<\/div>/g)].map(m => m[0]);
  assert.equal(celulas.length, 4);
  assert.match(celulas[2], />—<\/div>/);
  assert.match(celulas[2], /data-tooltip="Somar saldos mês a mês contaria o mesmo dinheiro mais de uma vez\."/);
  assert.match(celulas[3], /data-tooltip="média de 2 meses: R\$ 8\.550,00"/);
});

test('RELATÓRIOS/GRADE: lacuna no meio e no fim fica fora do Acumulado e o tooltip diz os meses que entraram', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'mai/26–jul/26',
    months: [
      { month: '2026-05', label: 'mai/26', receita: 100000, despesa: 40000,
        aportes: 0, destinado: 40000, saldo: 60000, saldoOrcado: null },
      { month: '2026-06', label: 'jun/26', receita: null, despesa: null,
        aportes: null, destinado: null, saldo: null, saldoOrcado: null },
      { month: '2026-07', label: 'jul/26', receita: 300000, despesa: 80000,
        aportes: 0, destinado: 80000, saldo: 220000, saldoOrcado: null },
    ],
    incomeSources: [], buckets: [],
  }, [], []);
  const html = semNbsp(host.innerHTML);
  const receita = html.slice(html.indexOf('>Receita<'), html.indexOf('>Despesas do dia a dia<'));
  assert.match(receita, />1\.000<\/div><div class="grade-td prv[^"]*" role="cell"[^>]*>—<\/div><div class="grade-td prv[^"]*" role="cell"[^>]*>3\.000<\/div>/,
    'células mensais preservam a lacuna');
  assert.match(receita, /data-tooltip="soma de 2 meses: R\$ 4\.000,00">4\.000<\/div>/);
  assert.match(receita, /data-tooltip="média de 2 meses: R\$ 2\.000,00">2\.000<\/div>/);
});

test('RELATÓRIOS/GRADE: Envelope deixa Capacidade, Saldo trazido e Saldo final sem Acumulado; Alocado soma', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    budgetMode: 'envelope',
    label: 'jun/26–jul/26',
    months: [
      { month: '2026-06', label: 'jun/26', receita: 100, despesa: 50, aportes: 0, destinado: 50,
        saldo: 50, fundingAllocated: 80, fundingCarryIn: 20, fundingCapacity: 100, fundingBalance: 50 },
      { month: '2026-07', label: 'jul/26', receita: 100, despesa: 50, aportes: 0, destinado: 50,
        saldo: 50, fundingAllocated: 30, fundingCarryIn: 70, fundingCapacity: 100, fundingBalance: 80 },
    ],
    incomeSources: [], buckets: [],
  }, [], []);
  const html = semNbsp(host.innerHTML);
  /** Linha a partir do rótulo até a próxima linha. @param {string} rotulo */
  const linha = rotulo => {
    const i = html.indexOf('>' + rotulo + '<');
    assert.ok(i >= 0, rotulo + ' ausente');
    const j = html.indexOf('<div class="grade-row', i + 1);
    return html.slice(i, j < 0 ? undefined : j);
  };
  const celulas = trecho => [...trecho.matchAll(/<div class="grade-td[^"]*"[^>]*>.*?<\/div>/g)].map(m => m[0]);
  for (const rotulo of ['Capacidade', 'Saldo trazido', 'Saldo final']) {
    const cells = celulas(linha(rotulo));
    assert.equal(cells.length, 4, rotulo + ': 2 meses + Acumulado + Média');
    assert.match(cells[2], />—<\/div>/, rotulo + ' sem Acumulado');
    assert.match(cells[2], /data-tooltip="Somar saldos mês a mês contaria o mesmo dinheiro mais de uma vez\."/);
  }
  assert.match(linha('Alocado'), /data-tooltip="soma de 2 meses: R\$ 1,10">1<\/div>/);

});

test('RELATÓRIOS/GRADE: partes do holerite sem média também ficam sem Acumulado', () => {
  const { api, host } = loadRelatorios();
  api.renderGrade({
    label: 'jul/26',
    months: [{ month: '2026-07', label: 'jul/26', receita: 2000000, despesa: 1000000,
      aportes: 0, destinado: 1000000, saldo: 1000000, saldoOrcado: 1000000,
      transferencias: -10000 }],
    incomeSources: [],
    buckets: [],
    transfers: [{ cat: 'Amortização do consignado', values: [-10000], origin: 'payroll', noAverage: true }],
  }, [], []);
  const html = semNbsp(host.innerHTML);
  const idx = html.indexOf('>Amortização do consignado ');
  const inicio = html.lastIndexOf('<div class="grade-row', idx);
  const fim = html.indexOf('<div class="grade-row', idx + 1);
  const linha = html.slice(inicio, fim < 0 ? undefined : fim);
  const cells = [...linha.matchAll(/<div class="grade-td[^"]*"[^>]*>.*?<\/div>/g)].map(m => m[0]);
  assert.equal(cells.length, 3, '1 mês + Acumulado + Média');
  assert.match(cells[1], />—<\/div>/);
  assert.doesNotMatch(cells[1], /data-tooltip/);
  assert.match(cells[2], />—<\/div>/);
  assert.doesNotMatch(cells[2], /data-tooltip/);
});
