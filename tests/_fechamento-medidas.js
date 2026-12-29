'use strict';
const assert = require('node:assert/strict');
const { sum } = require('./_fechamento-superficies.js');

const DASH = 'GET /api/dashboard';
const MES = 'GET /api/mes';
const PLANO = 'GET /api/plano';
const HIST = 'GET /api/relatorios/historico';
const CONTAS = 'GET /api/contas';
const PROJ = 'GET /api/forecast';
const TX = 'GET /api/transacoes';
const EVOLUCAO = 'GET /api/horizonte';
const AGENDA = 'GET /api/agendamentos';

const centavos = reais => reais == null ? null : Math.round(reais * 100);
const values = Object.values;

function measures({ routes, mcp, email, month, current }) {
  const dash = routes[DASH].allocation;
  const plan = routes[PLANO];
  const composition = plan.allocation;
  const mes = routes[MES];
  const historico = routes[HIST];
  const series = historico.grade;
  const index = series.months.findIndex(row => row.month === month);
  const grade = series.months[index];
  const evolution = routes[EVOLUCAO]?.big4?.history.find(row => row.monthKey === month);
  const forecast = routes[PROJ];
  const realized = current ? forecast.months[0].realizado : null;
  const allocations = plan.budgetSemantics;
  const envelope = allocations.mode === 'envelope';
  const result = dash.monthResult;
  const periods = mcp.previsao_saldo.decomposicao.projetado.meses;
  const base = require('../web/plano-model.js').baseFormationView(plan);
  const closed = !current;
  const accounts = routes[CONTAS].accounts;
  const reserve = routes[EVOLUCAO]?.reserve;
  const balance = accounts.onBudget.filter(row => !row.name.includes('(USD)'));
  const visiblePlanAmount = kind => centavos(mcp.plano.pilares[kind].valor);
  const mcpComposition = mcp.plano.composicao;
  const { printedCents } = require('../tools/auditoria-valores.js');

  // Cada linha compara a mesma unidade, corte temporal e perímetro.
  // A chave da coluna é o ponto de leitura usado no diagnóstico.
  return {
    'receita bancária': {
      'Plano líquido': plan.income.receivedRaw,
      'Mês Destino': mes.expenseFlow.totals.income,
      'Mês calendário realizado': sum(mes.timeline.days, day => day.actual.income),
      'MCP resumo': centavos(mcp.resumo_mes.totals.income),
      ...(closed ? { 'E-mail': printedCents(email.spending.text, 'Receita recebida') } : {}),
      ...(current ? { 'Projeção realizado': realized.receita } : {}),
    },
    'receita para resultado': {
      'Dashboard': result.income,
      'Plano': plan.income.resultReceived,
      'Plano composição': composition.monthResult.income,
      ...(closed ? { 'Grade': grade.receita,
        'Grade fontes': sum(series.incomeSources, row => row.values[index]) } : {}),
      ...(closed && !envelope
        ? { 'Plano base + extraordinária': composition.incomeBasis + composition.extraordinaryIncome } : {}),
    },
    'despesa operacional líquida': {
      'Dashboard': result.expense,
      'Plano': plan.expenses.total,
      'Plano soma dos pilares': plan.expenses.fixed + plan.expenses.guiltFree + plan.expenses.other,
      'Plano soma de outras': plan.expenses.fixed + plan.expenses.guiltFree
        + plan.expenses.categorizedOther + plan.expenses.hidden + plan.expenses.uncategorized,
      'Mês calendário realizado': sum(mes.timeline.days, day => day.actual.expense),
      'Mês Destino': mes.expenseFlow.totals.expense,
      ...(closed ? { 'E-mail': printedCents(email.spending.text, envelope ? 'Despesa total' : 'Realizado') } : {}),
      ...(closed ? { 'Grade': grade.despesa, 'Grade grupos': sum(series.buckets.filter(row =>
        ['fixos', 'guilt', 'outros'].includes(row.key)), row => row.values[index]) }
        : { 'Projeção realizado': realized.despesa }),
    },
    ...(closed ? {
      'transferências líquidas': {
        'Relatórios': sum(values(historico.xfers.find(row => row.month === month).byCategory),
          part => part.credit - part.debit),
        'Mês calendário': sum(mes.timeline.days, day => day.actual.technical),
      },
    } : {}),
    'resultado realizado': {
      'Dashboard': result.result,
      'Plano': composition.monthResult.result,
      'Resultado pelos componentes': result.income - result.expense,
      ...(closed ? { 'Grade': grade.receita - grade.despesa } : {}),
    },
    'aportes líquidos': {
      'Dashboard': result.aportes,
      'Plano': composition.parcels.investment + composition.parcels.savings,
      'MCP pilares': visiblePlanAmount('investimentos') + visiblePlanAmount('reserva'),
      ...(closed ? { 'Grade': grade.aportes } : { 'Projeção realizado': realized.aportes }),
    },
    'receita-base': {
      'MCP': centavos(mcp.plano.receitaBase.valor),
      'Plano cabeçalho': base.total,
      ...(base.additive ? { 'Plano soma das linhas': sum(base.rows.filter(row => row.kind === 'component'), row => row.amount) } : {}),
      ...(closed ? { 'Dashboard': dash.incomeBasis } : {}),
    },
    ...(closed && !envelope ? {
      'não alocado': {
        'Dashboard': dash.unallocated, 'Plano': composition.unallocated, 'Grade': grade.saldo,
        'MCP': centavos(mcpComposition.naoAlocado),
        'Soma dos movimentos': grade.receita - grade.despesa - grade.aportes,
        ...(evolution ? { 'Evolução': evolution.unallocated.amount } : {}),
      },
    } : {}),
    ...(envelope ? {
      'alocado líquido': {
        'Dashboard': routes[DASH].budgetSemantics.allocated,
        'Plano': allocations.allocated,
        'SDK soma de grupos': email.allocated,
      },
      'a orçar': {
        'Dashboard': dash.toBudget, 'Plano': allocations.toBudget,
        'MCP': centavos(mcpComposition.aOrcar),
      ...(closed ? { 'E-mail': printedCents(email.spending.text, 'A orçar') } : {}),
        ...(current ? { 'Projeção': forecast.months[0].toBudget } : {}),
      },
    } : {
      'margem projetada': {
        'Projeção': sum(forecast.months.slice(forecast.inicioTotais), row => row.saldo),
        'MCP': sum(periods.slice(forecast.inicioTotais),
          row => centavos(row.receita) - centavos(row.despesa)),
        'E-mail': printedCents(email.forecast.text, 'Margem projetada'),
      },
    }),
    ...(current && reserve ? {
      'despesa média dos meses fechados': {
        'Evolução': reserve.avgSpending,
        'Relatórios': Math.round(sum(series.months.slice(-reserve.averageMonths), row => row.despesa)
          / reserve.averageMonths),
        'Dashboard Segurança': routes['GET /api/seguranca'].reserve.avgSpending,
        'Insights': routes['GET /api/insights/divida-ou-reserva'].reserve.month,
      },
    } : {}),
    'saldo inicial projetado': {
      'Projeção': forecast.kpis.saldoBase,
      'MCP': centavos(periods[0].abertura),
      'Realizado abertura': current ? mes.timeline.saldoInicial : email.monthOpening,
    },
    ...(current ? {
      'saldo BRL on-budget': {
        'Contas': sum(balance, row => row.balance),
        'MCP': sum(mcp.listar_contas.rows.filter(row => !row.offBudget && !row.closed && row.currency === 'BRL'),
          row => centavos(row.balance)),
        'Projeção': forecast.kpis.saldoHoje,
      },
    } : {}),
  };
}

function checkMeasures(table) {
  for (const [measure, readings] of Object.entries(table)) {
    assert.ok(values(readings).length >= 2, measure);
    for (const [surface, value] of Object.entries(readings)) {
      assert.ok(Number.isSafeInteger(value), `${measure} ausente ou fora de centavos em ${surface}: ${value}`);
      assert.equal(value, values(readings)[0], `${measure}: ${JSON.stringify(readings)}`);
    }
  }
}

function checkProjection({ routes, mcp }) {
  let opening = routes[PROJ].kpis.saldoBase;
  const months = routes[PROJ].months;
  const mcpMonths = mcp.previsao_saldo.decomposicao.projetado.meses;
  assert.equal(months.length, mcpMonths.length);
  for (const [index, row] of months.entries()) {
    const { receita, despesa, saldo, aportes, transferencias, acumulado, realizado, pendente } = row;
    const context = `projeção ${row.ym}`;
    assert.equal(saldo, receita - despesa, context);
    assert.equal(transferencias, sum(row.transferenciasItens, item => item.amount), context);
    assert.equal(acumulado, opening + saldo - aportes + transferencias, context);
    assert.equal(centavos(mcpMonths[index].abertura), opening, context);
    assert.equal(centavos(mcpMonths[index].fechamento), acumulado, context);
    assert.equal(mcpMonths[index].residual, 0, context);
    if (realizado && pendente) {
      for (const field of ['receita', 'despesa', 'aportes']) {
        assert.equal(row[field], realizado[field] + pendente[field], `${context} ${field}`);
      }
    }
    opening = acumulado;
  }
}

module.exports = { AGENDA, CONTAS, DASH, EVOLUCAO, HIST, MES, PLANO, PROJ, TX, centavos, checkMeasures, checkProjection, measures };
