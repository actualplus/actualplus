'use strict';
// `previsao_saldo` decomposta por mês e por base: abertura, itens do caixa,
// variação, fechamento e o residual que não fecha (D6), com a base em que a
// tela abre (F04.6). Os valores sintéticos estão em centavos, como no motor.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const Totais = require('../web/forecast-totais-model.js');
const { shapeForecastForWeb } = require('../actual/forecast.js');
const { fakeSources } = require('./_mcp-fixture.js');

/** Projeção crua no formato que `shapeForecastForWeb` consome (saída de
 * `_compute`), com um mês em andamento que tem realizado, pendente e residual. */
function projecaoCrua() {
  return {
    fcMonths: [202601, 202602, 202603],
    currentMo: 202601,
    fcLabel: '2026', histLabel: '2025',
    incFcH2: 1800000,
    incFcHybrid: { 202601: 500000, 202602: 600000, 202603: 700000 },
    totExpFcHybrid: { 202601: 200000, 202602: 250000, 202603: 300000 },
    incFcBgt: {}, grpFcBgt: {},
    expGrps: [{ grp: 'Casa' }],
    incCats: [{ id: 'salario', cat: 'Salário', grp: 'Receitas' }],
    expCats: [{ id: 'aluguel', cat: 'Aluguel', grp: 'Casa' }],
    investSavCats: [{ id: 'aporte', cat: 'Aporte', grp: 'Investimentos' }],
    catData: {
      salario: { fc: { 202601: 500000, 202602: 600000, 202603: 700000 }, curMoRealized: 200000, curMoPending: 300000 },
      aluguel: { fc: { 202601: 200000, 202602: 250000, 202603: 300000 }, curMoRealized: 100000, curMoPending: 100000 },
      aporte: { fc: { 202601: 50000, 202602: 50000, 202603: 50000 }, curMoRealized: 20000, curMoPending: 30000 },
    },
    catById: { salario: { cat: 'Salário' }, aluguel: { cat: 'Aluguel' }, aporte: { cat: 'Aporte' } },
    oneoffs: [], budgeted: {},
    transferencias: { 202601: 30000 },
    transferenciasItens: { 202601: [{ amount: 10000 }] },
  };
}

/** Payload da Projeção com duas bases completas e valores redondos. */
function payload({ sobre = {} } = {}) {
  return {
    budgetMode: 'tracking',
    budgetCoverage: [true, true, true],
    aporteCatIds: ['aporte'],
    currentMo: 202601,
    months: [
      { ym: 202601, label: 'Jan', receita: 5000, receitaOrcada: 5000, transferencias: 0 },
      { ym: 202602, label: 'Fev', receita: 6000, receitaOrcada: 6000, transferencias: 0 },
      { ym: 202603, label: 'Mar', receita: 7000, receitaOrcada: 7000, transferencias: 0 },
    ],
    buckets: [
      { key: 'fixos', groups: [{ grp: 'Casa', cats: [
        { id: 'aluguel', values: [2000, 2000, 2000], valuesBgt: [2000, 2000, 2000] }] }] },
      { key: 'res', groups: [{ grp: 'Investimentos', cats: [
        { id: 'aporte', values: [500, 500, 500], valuesBgt: [500, 500, 500] }] }] },
    ],
    kpis: { saldoBase: 10000, saldoHoje: 10000, saldoFimAno: 0, saldo12m: 0 },
    ...sobre,
  };
}

/** Fontes da ferramenta com a Projeção sintética. */
function fontes(forecast) {
  return { ...fakeSources(), forecast: async () => forecast };
}

const mes = (result, base, i = 0) => result.decomposicao[base].meses[i];

test('F04.1: abertura 100 + receita 50 − despesa 20 − aporte 5 = 125', async () => {
  const result = await runTool(fontes(payload()), 'previsao_saldo', {});

  assert.deepEqual(mes(result, 'projetado'), {
    mes: '2026-01',
    abertura: 100,
    receita: 50,
    despesa: 20,
    aportes: 5,
    transferencias: 0,
    variacao: 25,
    fechamento: 125,
    residual: 0,
    motivo: null,
    realizado: null,
    pendente: null,
  });
});

test('F04.6: as duas bases saem rotuladas e baseDaTela diz em qual a tela abre', async () => {
  const completo = await runTool(fontes(payload()), 'previsao_saldo', {});
  assert.equal(completo.baseDaTela, 'orc');
  assert.equal(completo.baseDaTelaRotulo, 'Orçado');
  assert.equal(completo.decomposicao.projetado.rotulo, 'Projetado');
  assert.equal(completo.decomposicao.orcado.rotulo, 'Orçado');
  assert.equal(completo.decomposicao.orcado.disponivel, true);
  assert.equal(completo.decomposicao.orcado.motivo, null);

  const parcial = payload({ sobre: { budgetCoverage: [true, false, true] } });
  parcial.months[1].receitaOrcada = null;
  const comLacuna = await runTool(fontes(parcial), 'previsao_saldo', {});
  assert.equal(comLacuna.baseDaTela, 'proj');
  assert.equal(comLacuna.baseDaTelaRotulo, 'Projetado');
  assert.equal(comLacuna.decomposicao.orcado.disponivel, true, 'um mês orçado já oferece a base');
  assert.equal(comLacuna.decomposicao.orcado.meses[1].receita, null, 'mês sem plano é lacuna, não zero');

  const semOrcado = await runTool(fontes(payload({ sobre: { budgetCoverage: [false, false, false] } })), 'previsao_saldo', {});
  assert.equal(semOrcado.baseDaTela, 'proj');
  assert.equal(semOrcado.decomposicao.orcado.disponivel, false);
  assert.equal(semOrcado.decomposicao.orcado.meses, null, 'indisponível nunca vira zero');
  assert.match(semOrcado.decomposicao.orcado.motivo, /orçamento|orçado/i);
});

test('F04.6: a decomposição reproduz `porBase` da tela nas duas bases', async () => {
  const data = payload();
  const esperado = Totais.porBase(data);
  const result = await runTool(fontes(data), 'previsao_saldo', {});
  const reais = valor => (Number.isFinite(valor) ? Math.round(valor) / 100 : null);

  for (const [base, chave] of [['projetado', 'proj'], ['orcado', 'orc']]) {
    const grade = esperado[chave].grade;
    const meses = result.decomposicao[base].meses;
    assert.deepEqual(meses.map(row => row.receita), grade.receita.map(reais), base);
    assert.deepEqual(meses.map(row => row.despesa), grade.despesa.map(reais), base);
    assert.deepEqual(meses.map(row => row.aportes), grade.aportes.map(reais), base);
    assert.deepEqual(meses.map(row => row.variacao), grade.naoAlocado
      .map((valor, i) => reais(valor + (data.months[i].transferencias || 0))), base);
    assert.deepEqual(meses.map(row => row.fechamento), grade.acumulado.map(reais), base);
  }
});

test('F04.2: no mês corrente, realizado + pendente fecha sem duplicar', async () => {
  const data = payload({
    sobre: {
      months: [
        { ym: 202601, label: 'Jan', receita: 5000, receitaOrcada: 5000, transferencias: 0,
          realizado: { receita: 2000, despesa: 1000, aportes: 200 },
          pendente: { receita: 3000, despesa: 1000, aportes: 300 } },
        { ym: 202602, label: 'Fev', receita: 6000, receitaOrcada: 6000, transferencias: 0 },
        { ym: 202603, label: 'Mar', receita: 7000, receitaOrcada: 7000, transferencias: 0 },
      ],
    },
  });
  const result = await runTool(fontes(data), 'previsao_saldo', {});
  const atual = mes(result, 'projetado');

  assert.deepEqual(atual.realizado, { receita: 20, despesa: 10, aportes: 2 });
  assert.deepEqual(atual.pendente, { receita: 30, despesa: 10, aportes: 3 });
  assert.equal(atual.realizado.receita + atual.pendente.receita, atual.receita);
  assert.equal(atual.realizado.despesa + atual.pendente.despesa, atual.despesa);
  assert.equal(atual.realizado.aportes + atual.pendente.aportes, atual.aportes);
  assert.equal(mes(result, 'projetado', 1).realizado, null);
});

test('F04.2: a projeção real identifica o mês corrente sem currentMo injetado', async () => {
  // Caminho de produção: `_compute` → `shapeForecastForWeb` → ferramenta. O
  // `currentMo` sai do payload formatado, não de um campo posto no teste.
  const shaped = shapeForecastForWeb(projecaoCrua(), null, 1000000, 1000000);
  assert.equal(shaped.currentMo, 202601, 'o payload formatado expõe o mês em andamento');

  const result = await runTool(fontes(shaped), 'previsao_saldo', {});
  const atual = mes(result, 'projetado');

  assert.deepEqual(atual.realizado, { receita: 2000, despesa: 1000, aportes: 200 });
  assert.deepEqual(atual.pendente, { receita: 3000, despesa: 1000, aportes: 300 });
  assert.equal(atual.residual, 200, 'total da transferência 300 − itens 100');
  assert.match(atual.motivo, /em andamento/, 'o residual do mês corrente tem o motivo específico');
  assert.equal(mes(result, 'projetado', 1).realizado, null, 'mês futuro continua sem realizado');
});

test('F04.4: compra no cartão e transferência entre contas não contam duas vezes', async () => {
  const data = payload({
    sobre: {
      months: [
        { ym: 202601, label: 'Jan', receita: 0, receitaOrcada: 0, transferencias: 300,
          transferenciasItens: [{ date: '2026-01-10', label: 'Entre contas', amount: 300, scheduled: false }] },
        { ym: 202602, label: 'Fev', receita: 0, receitaOrcada: 0, transferencias: 0 },
        { ym: 202603, label: 'Mar', receita: 0, receitaOrcada: 0, transferencias: 0 },
      ],
      buckets: [
        { key: 'outros', groups: [{ grp: 'Casa', cats: [
          { id: 'cartao', values: [100, 0, 0], valuesBgt: [100, 0, 0] }] }] },
      ],
    },
  });
  const result = await runTool(fontes(data), 'previsao_saldo', {});
  const atual = mes(result, 'projetado');

  assert.equal(atual.despesa, 1, 'a compra no cartão é despesa uma vez');
  assert.equal(atual.transferencias, 3, 'a transferência entre contas fica na linha própria');
  assert.equal(atual.abertura, 100);
  assert.equal(atual.fechamento, 102, '100 − 1 da compra + 3 da transferência');
  assert.equal(atual.residual, 0);
});

test('F04.5: o que não está nos itens vira residual com motivo, e o mês ainda fecha', async () => {
  const data = payload({
    sobre: {
      budgetCoverage: [false, false, false],
      months: [
        { ym: 202601, label: 'Jan', receita: 0, receitaOrcada: null, transferencias: 300,
          transferenciasItens: [{ date: '2026-01-05', label: 'Parcial', amount: 100, scheduled: false },
            { date: '2026-01-06', label: 'Parcial', amount: 100, scheduled: false }] },
        { ym: 202602, label: 'Fev', receita: 0, receitaOrcada: null, transferencias: 0 },
        { ym: 202603, label: 'Mar', receita: 0, receitaOrcada: null, transferencias: 0 },
      ],
      buckets: [],
    },
  });
  const result = await runTool(fontes(data), 'previsao_saldo', {});
  const atual = mes(result, 'projetado');

  assert.equal(atual.transferencias, 2);
  assert.equal(atual.residual, 1, 'variação 3 − itens 2 = 1');
  assert.match(atual.motivo, /transferência|classificad/i);
  assert.equal(atual.abertura + atual.variacao, atual.fechamento);
  assert.equal(result.decomposicao.orcado.disponivel, false);
});

test('F04.3: sem saldo inicial, abertura e fechamento ficam null, nunca zero', async () => {
  const data = payload({ sobre: {
    months: [
      { ym: 202601, label: 'Jan', receita: 5000, receitaOrcada: 5000, transferencias: 0 },
      { ym: 202602, label: 'Fev', receita: 6000, receitaOrcada: 6000, transferencias: 0 },
      { ym: 202603, label: 'Mar', receita: 7000, receitaOrcada: 7000, transferencias: 0 },
    ],
    kpis: { saldoHoje: 10000 },
  } });
  const result = await runTool(fontes(data), 'previsao_saldo', {});
  const atual = mes(result, 'projetado');

  assert.equal(result.saldoBaseDisponivel, false);
  assert.equal(atual.abertura, null);
  assert.equal(atual.fechamento, null);
  assert.equal(atual.receita, 50);
  assert.equal(atual.variacao, 25);
});

test('D12: a decomposição declara o perímetro de caixa e a segunda visão', async () => {
  const result = await runTool(fontes(payload()), 'previsao_saldo', {});

  assert.match(result.decomposicao.perimetro.caixa, /orçamento.*reais.*cart/i);
  assert.match(result.decomposicao.perimetro.saldoBancario, /bancário/i);
});

/** Duas bases realmente diferentes, com os totais do servidor coerentes com a
 * grade Projetada. @returns {any} */
function payloadComBasesDiferentes() {
  const data = payload();
  data.months[0].receitaOrcada = 4000;
  data.months[1].receitaOrcada = 5000;
  data.months[2].receitaOrcada = 6000;
  data.buckets[0].groups[0].cats[0].valuesBgt = [1500, 1500, 1500];
  data.kpis = { saldoBase: 10000, saldoHoje: 10000, saldoFimAno: 20500, saldo12m: 20500 };
  return data;
}

test('FR07: baseDaTela é preferência visual; os campos legados são sempre Projetado', async () => {
  const completo = await runTool(fontes(payloadComBasesDiferentes()), 'previsao_saldo', {});
  assert.equal(completo.baseDaTela, 'orc', 'cobertura completa abre no Orçado');
  assert.equal(completo.baseDaTelaRotulo, 'Orçado');
  assert.equal(completo.baseDosCamposLegados, 'proj');
  assert.equal(completo.saldoFimAno, 205, 'legado vem do servidor (Projetado)');
  assert.equal(completo.saldo12m, 205);
  assert.deepEqual(completo.saldoFimAnoPorBase.proj, { valor: 205, disponivel: true, motivo: null });
  assert.deepEqual(completo.saldoFimAnoPorBase.orc, { valor: 190, disponivel: true, motivo: null });
  assert.deepEqual(completo.saldo12mPorBase.proj, { valor: 205, disponivel: true, motivo: null });
  assert.deepEqual(completo.saldo12mPorBase.orc, { valor: 190, disponivel: true, motivo: null });

  const parcial = payloadComBasesDiferentes();
  parcial.budgetCoverage = [true, false, true];
  parcial.months[1].receitaOrcada = null;
  const comLacuna = await runTool(fontes(parcial), 'previsao_saldo', {});
  assert.equal(comLacuna.baseDaTela, 'proj', 'cobertura parcial abre no Projetado');
  assert.equal(comLacuna.saldoFimAno, 205, 'o legado não muda com a preferência da UI');
  assert.equal(comLacuna.saldoFimAnoPorBase.proj.valor, 205);
  assert.equal(comLacuna.saldoFimAnoPorBase.orc.valor, null, 'mês sem plano quebra o acumulado orçado');
  assert.equal(comLacuna.saldoFimAnoPorBase.orc.disponivel, false);
  assert.match(comLacuna.saldoFimAnoPorBase.orc.motivo, /fechamento|plano|saldo inicial/i);
});

test('FR07: base ausente sai null com motivo, nas duas séries por base', async () => {
  const semOrcado = payload({ sobre: { budgetCoverage: [false, false, false] } });
  const result = await runTool(fontes(semOrcado), 'previsao_saldo', {});
  const ausente = { valor: null, disponivel: false, motivo: 'nenhum mês da janela tem orçamento cadastrado' };
  assert.deepEqual(result.saldoFimAnoPorBase.orc, ausente);
  assert.deepEqual(result.saldo12mPorBase.orc, ausente);
  assert.equal(result.saldoFimAnoPorBase.proj.valor, 205);
});

test('FR07: simular_cenario sem operações bate com a decomposição nas duas bases', async () => {
  const data = payloadComBasesDiferentes();
  data.asOf = '2026-01-01';
  data.accountCash = {
    asOf: '2026-01-01', end: '2026-03-31', undatedCards: [], salary: null, cardBills: [],
    accounts: [{ id: 'banco', name: 'Banco', tipo: 'caixa', balance: 10000, limite: 5000 }],
    events: [],
  };
  const sources = fontes(data);
  const previsao = await runTool(sources, 'previsao_saldo', {});

  for (const base of ['projetado', 'orcado']) {
    const simulado = await runTool({ ...sources, today: () => '2026-01-02' }, 'simular_cenario', { base });
    const decomp = previsao.decomposicao[base].meses;
    assert.equal(simulado.meses.length, decomp.length);
    for (let i = 0; i < decomp.length; i += 1) {
      assert.equal(simulado.meses[i].mes, decomp[i].mes, base);
      assert.deepEqual(simulado.meses[i].antes, {
        receita: decomp[i].receita, despesa: decomp[i].despesa,
        aportes: decomp[i].aportes, fechamento: decomp[i].fechamento,
      }, `${base} ${i}`);
      assert.deepEqual(simulado.meses[i].depois, simulado.meses[i].antes);
    }
  }
});
