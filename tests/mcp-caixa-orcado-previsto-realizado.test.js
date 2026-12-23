'use strict';
// Comparação mês a mês entre o orçado, o projetado e o realizado de caixa
// (F03.1–F03.7), com ausente ≠ zero, mês em andamento parcial e escopos
// declarados. Os valores sintéticos estão em centavos, como nos motores.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');

const TOOL = 'comparar_orcado_previsto_realizado';

/** Uma categoria de despesa e uma de aporte por mês, na forma do payload da Projeção. */
/** @param {any} [opcoes] */
function payload(opcoes = {}) {
  const { budgetMode = 'tracking', budgetCoverage = [true, true, true, false],
    months, buckets, currentMo = 202601, kpis = { saldoBase: 1000000, saldoHoje: 1000000, saldoFimAno: 0, saldo12m: 0 } } = opcoes;
  return {
    budgetMode,
    budgetCoverage,
    aporteCatIds: ['aporte'],
    currentMo,
    months: months || [
      { ym: 202601, label: 'Jan', receita: 500000, receitaOrcada: 600000, transferencias: 0,
        realizado: { receita: 200000, despesa: 100000, aportes: 20000 },
        pendente: { receita: 300000, despesa: 100000, aportes: 30000 } },
      { ym: 202602, label: 'Fev', receita: 500000, receitaOrcada: 500000, transferencias: 0 },
      { ym: 202603, label: 'Mar', receita: 0, receitaOrcada: 0, transferencias: 0 },
      { ym: 202604, label: 'Abr', receita: 700000, receitaOrcada: null, transferencias: 0 },
    ],
    buckets: buckets || [
      { key: 'fixos', groups: [{ grp: 'Casa', cats: [
        { id: 'aluguel', values: [200000, 200000, 0, 300000], valuesBgt: [250000, 200000, 0, 0] }] }] },
      { key: 'res', groups: [{ grp: 'Investimentos', cats: [
        { id: 'aporte', values: [50000, 50000, 0, 50000], valuesBgt: [60000, 50000, 0, 0] }] }] },
    ],
    kpis,
  };
}

/** Fontes com a Projeção sintética, o hoje fixo e o realizado dos meses fechados. */
function fontes({ forecast = payload(), caixa = {}, today = '2026-01-15' } = {}) {
  const chamadas = { forecast: 0, caixa: [] };
  const sources = /** @type {any} */ ({
    ...fakeSources(),
    today: () => today,
    forecast: async () => { chamadas.forecast += 1; return forecast; },
  });
  if (Object.keys(caixa).length || caixa === null) {
    sources.cashMonth = async month => {
      chamadas.caixa.push(month);
      if (caixa === null) throw new Error('falha sintética');
      if (!(month in caixa)) throw new Error(`mês sem caixa: ${month}`);
      return caixa[month];
    };
  }
  return { sources, chamadas };
}

const caixaDezembro = { receita: 90000, despesa: 40000, aportes: 10000 };
const porMes = (result, mes) => result.rows.find(row => row.mes === mes);

test('F03.1: o orçado, o projetado e o realizado convivem sem um substituir o outro', async () => {
  const { sources } = fontes({ caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2025-12', ate: '2026-03' });
  const janeiro = porMes(result, '2026-01');

  assert.deepEqual(janeiro.orcado, { receita: 6000, despesa: 2500, aportes: 600, resultado: 3500, motivo: null });
  assert.deepEqual(janeiro.previsto, { receita: 5000, despesa: 2000, aportes: 500, resultado: 3000, motivo: null });
  assert.deepEqual(janeiro.realizado, { receita: 2000, despesa: 1000, aportes: 200, resultado: 1000, motivo: null });
  assert.equal(result.fonteOrcamento, 'current_budget');
  assert.match(result.escopo.orcado, /orçamento atual|current_budget/i);
});

test('F03.2: o caixa não volta a descontar a retenção da folha — despesa é o que saiu da conta', async () => {
  const { sources } = fontes({ caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2025-12', ate: '2025-12' });
  const dezembro = porMes(result, '2025-12');

  // 900 − 400 = 500: o aporte (100) é movimento, não despesa, e não há retenção a somar.
  assert.equal(dezembro.realizado.resultado, 500);
  assert.equal(dezembro.realizado.aportes, 100);
  assert.match(result.escopo.realizado, /razão|lançamento/i);
});

test('F03.3: mês sem plano e mês fora da janela saem null com motivo, nunca zero', async () => {
  const { sources } = fontes({ caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2025-12', ate: '2026-04' });
  const passado = porMes(result, '2025-12');
  const semPlano = porMes(result, '2026-04');

  assert.equal(passado.orcado, null);
  assert.match(passado.motivos.orcado, /janela da Projeção|Projeção/i);
  assert.equal(passado.previsto, null);
  assert.match(passado.motivos.previsto, /janela da Projeção/i);
  assert.deepEqual(passado.realizado, { receita: 900, despesa: 400, aportes: 100, resultado: 500, motivo: null });

  assert.equal(semPlano.orcado, null);
  assert.match(semPlano.motivos.orcado, /sem plano|orçamento/i);
  assert.notEqual(semPlano.previsto, null, 'o projetado continua existindo no mês sem plano');
});

test('F03.3 (D5): zero explícito só sai 0 quando o mês tem orçamento cobrindo a linha', async () => {
  const { sources } = fontes({ caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2026-03', ate: '2026-03' });
  const marco = porMes(result, '2026-03');

  assert.deepEqual(marco.orcado, { receita: 0, despesa: 0, aportes: 0, resultado: 0, motivo: null });
  assert.equal(result.rows[0].orcado, marco.orcado, 'mês coberto lê zero orçado, não ausência');
});

test('F03.4: no mês em andamento o parcial separa realizado e pendente sem duplicar', async () => {
  const { sources, chamadas } = fontes({ caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2026-01', ate: '2026-01' });
  const janeiro = porMes(result, '2026-01');

  assert.equal(janeiro.regime, 'em andamento');
  assert.deepEqual(janeiro.parcial.realizado, janeiro.realizado);
  assert.deepEqual(janeiro.parcial.pendente,
    { receita: 3000, despesa: 1000, aportes: 300, resultado: 2000, motivo: null });
  assert.equal(janeiro.realizado.receita + janeiro.parcial.pendente.receita, janeiro.previsto.receita);
  assert.equal(janeiro.realizado.despesa + janeiro.parcial.pendente.despesa, janeiro.previsto.despesa);
  assert.equal(janeiro.realizado.aportes + janeiro.parcial.pendente.aportes, janeiro.previsto.aportes);
  assert.match(janeiro.parcial.motivo, /em andamento|até hoje/i);
  assert.deepEqual(chamadas.caixa, [], 'o mês em andamento usa a Projeção, não relê o caixa');
  assert.equal(chamadas.forecast, 1);
});

test('F03.5: o orçamento lido é o atual, rotulado current_budget, e não um retrato', async () => {
  const { sources } = fontes();
  const result = await runTool(sources, TOOL, { de: '2026-01', ate: '2026-01' });

  assert.equal(result.fonteOrcamento, 'current_budget');
  assert.equal(result.modoOrcamento, 'tracking');
  assert.doesNotMatch(JSON.stringify(result), /snapshot|retrato/i);
});

test('F03.6: comparável só quando os três escopos coexistem; o resto traz motivo', async () => {
  const { sources } = fontes({ caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2025-12', ate: '2026-02' });

  assert.equal(porMes(result, '2026-02').comparavel.comparavel, false);
  assert.match(porMes(result, '2026-02').comparavel.motivo, /realizado|futuro/i);
  assert.equal(porMes(result, '2026-01').comparavel.comparavel, false);
  assert.match(porMes(result, '2026-01').comparavel.motivo, /em andamento|parcial/i);
  assert.equal(porMes(result, '2025-12').comparavel.comparavel, false);
  assert.match(porMes(result, '2025-12').comparavel.motivo, /orçado|Projeção/i);
});

test('F03.6 (D10): Envelope sai parcial com motivo e sem orçado por mês', async () => {
  const envelope = payload({ budgetMode: 'envelope', budgetCoverage: [true, true, true, true] });
  const { sources } = fontes({ forecast: envelope, caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2026-01', ate: '2026-02' });

  assert.equal(result.orcadoDisponivel, false);
  assert.equal(result.comparacaoParcial, true);
  assert.match(result.comparacaoMotivo, /Envelope/i);
  for (const row of result.rows) {
    assert.equal(row.orcado, null);
    assert.match(row.motivos.orcado, /Envelope/i);
    assert.equal(row.comparavel.comparavel, false);
    assert.match(row.comparavel.motivo, /Envelope/i);
  }
});

test('F03.7: as somas ficam em centavos e só a saída converte para reais', async () => {
  const meses = [{ ym: 202601, label: 'Jan', receita: 123456, receitaOrcada: 654321, transferencias: 0,
    realizado: { receita: 111111, despesa: 22222, aportes: 3333 },
    pendente: { receita: 12345, despesa: 99999, aportes: 1111 } }];
  const buckets = [
    { key: 'fixos', groups: [{ grp: 'Casa', cats: [
      { id: 'aluguel', values: [22222], valuesBgt: [11111] }] }] },
    { key: 'res', groups: [{ grp: 'Investimentos', cats: [
      { id: 'aporte', values: [3333], valuesBgt: [2222] }] }] },
  ];
  const { sources } = fontes({ forecast: payload({ budgetCoverage: [true], months: meses, buckets }) });
  const result = await runTool(sources, TOOL, { de: '2026-01', ate: '2026-01' });
  const janeiro = result.rows[0];

  assert.equal(janeiro.previsto.receita, 1234.56);
  assert.equal(janeiro.previsto.despesa, 222.22);
  assert.equal(janeiro.previsto.aportes, 33.33);
  assert.equal(janeiro.previsto.resultado, 1012.34);
  assert.equal(janeiro.orcado.receita, 6543.21);
  assert.equal(janeiro.orcado.despesa, 111.11);
  assert.equal(janeiro.orcado.aportes, 22.22);
  assert.equal(janeiro.orcado.resultado, 6432.1);
  assert.equal(janeiro.realizado.receita, 1111.11);
  assert.equal(janeiro.realizado.resultado, 888.89);
});

test('regime distingue mês fechado, em andamento e futuro', async () => {
  const { sources } = fontes({ caixa: { '2025-12': caixaDezembro } });
  const result = await runTool(sources, TOOL, { de: '2025-12', ate: '2026-02' });

  assert.deepEqual(result.rows.map(row => row.regime), ['fechado', 'em andamento', 'futuro']);
  assert.equal(porMes(result, '2025-12').parcial, null);
  assert.equal(porMes(result, '2026-02').parcial, null);
});

test('a Projeção é lida uma vez e cada mês fechado consulta o caixa uma única vez', async () => {
  const { sources, chamadas } = fontes({
    caixa: { '2025-10': caixaDezembro, '2025-11': caixaDezembro, '2025-12': caixaDezembro },
  });
  await runTool(sources, TOOL, { de: '2025-10', ate: '2026-02' });

  assert.equal(chamadas.forecast, 1);
  assert.deepEqual(chamadas.caixa, ['2025-10', '2025-11', '2025-12']);
});

test('padrão: 12 meses a partir do mês em andamento', async () => {
  const { sources } = fontes();
  const result = await runTool(sources, TOOL, {});

  assert.equal(result.de, '2026-01');
  assert.equal(result.ate, '2026-12');
  assert.equal(result.rows.length, 12);
});

test('mês sem caixa legível sai null com motivo, sem derrubar os outros meses', async () => {
  const { sources } = fontes({ caixa: { '2025-12': caixaDezembro }, forecast: payload() });
  sources.cashMonth = async month => {
    if (month === '2025-11') throw new Error('leitura falhou');
    return caixaDezembro;
  };
  const result = await runTool(sources, TOOL, { de: '2025-11', ate: '2025-12' });

  assert.equal(porMes(result, '2025-11').realizado, null);
  assert.match(porMes(result, '2025-11').motivos.realizado, /indisponível|falhou/i);
  assert.equal(porMes(result, '2025-12').realizado.receita, 900);
});

test('janela: mais de 12 meses ou invertida é erro de entrada', async () => {
  const { sources } = fontes();
  await assert.rejects(runTool(sources, TOOL, { de: '2026-01', ate: '2027-01' }), /invalid_range/);
  await assert.rejects(runTool(sources, TOOL, { de: '2026-02', ate: '2026-01' }), /invalid_range/);
});
