'use strict';
// Aceite dos indicadores financeiros publicados mês a mês com fórmula, numerador,
// denominador e escopo declarados. Fixtures sintéticas; nenhum dado pessoal.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fatosReais, blocoGenerico } = require('../daemon/pergunte-blocos.js');
const { fetchAporteFlow } = require('../actual/fluxo.js');

const HOJE = '2026-06-12';

/** Plano sintético de um mês: os mesmos campos que `_buildPlanoData` entrega. */
function plano(month, {
  effective, pillarBase, resultReceived, expenses, fixos, aporte, employer = null,
  pillarBaseKind = 'received', basis = 'received', regime = 'closed',
}) {
  return {
    month, regime,
    income: { effective, pillarBase, pillarBaseKind, basis, source: 'received-only',
      resultReceived, receivedRaw: resultReceived },
    expenses: { total: expenses },
    fixos: { spent: fixos },
    investimento: { netFlow: aporte },
    reserva: { netFlow: 0 },
    payroll: employer ? { employerParts: { patrocinadora: employer[0], fgts: employer[1] }, employer: employer[0] + employer[1], investment: 99999 } : null,
  };
}

/** Fontes sintéticas do mês; `contas` alimenta `patrimonio` e a variação mensal. */
function fontes(overrides = {}) {
  const planos = {
    '2026-04': plano('2026-04', { effective: 1000000, pillarBase: 800000, resultReceived: 1000000,
      expenses: 600000, fixos: 400000, aporte: 200000, employer: [50000, 30000] }),
    '2026-05': plano('2026-05', { effective: 0, pillarBase: 0, resultReceived: 0,
      expenses: 100000, fixos: 50000, aporte: 10000, employer: [5000, 5000] }),
    '2026-06': plano('2026-06', { effective: 500000, pillarBase: 400000, resultReceived: 500000,
      expenses: 300000, fixos: 200000, aporte: 50000, employer: [10000, 10000],
      pillarBaseKind: 'projected', basis: 'received-plus-schedules', regime: 'current' }),
  };
  const caixas = {
    '2026-04': { receita: 1000000, despesa: 600000, aportes: 200000, aportesDisponivel: true, motivo: null },
    '2026-05': { receita: 0, despesa: 100000, aportes: 10000, aportesDisponivel: true, motivo: null },
    '2026-06': { receita: 500000, despesa: 300000, aportes: 50000, aportesDisponivel: true, motivo: null },
  };
  const dividas = {
    '2026-04': { debtMonthly: 100000, debtOutsideCashExpense: 100000, incomeMonthly: 900000, ratio: 100000 / 900000 },
    '2026-05': { debtMonthly: 50000, debtOutsideCashExpense: 50000, incomeMonthly: 0, ratio: null },
    '2026-06': { debtMonthly: 80000, debtOutsideCashExpense: 80000, incomeMonthly: 1000000, ratio: 0.08 },
  };
  return {
    today: () => HOJE,
    plano: async month => planos[month] ?? { month, regime: 'future', income: { receivedRaw: 0, resultReceived: 0 }, expenses: null },
    cashMonth: async month => caixas[month] ?? null,
    debtService: async month => dividas[month] ?? null,
    contas: async () => ({ month: '2026-06',
      accounts: { onBudget: [{ id: 'a1', name: 'Banco Aurora', balance: 1500000 }], offBudget: [] },
      ptax: null,
      netWorthHistory: { '2026-05': 1400000, '2026-04': 1200000, '2026-03': 1100000 } }),
    ...overrides,
  };
}

const arredondar = value => Math.round(value * 1e6) / 1e6;

async function rodar(args = {}, overrides = {}) {
  return runTool(fontes(overrides), 'indicadores_financeiros', args);
}

const mes = (r, chave) => r.rows.find(row => row.mes === chave);

test('denominador zero não vira percentual; valor null com motivo e numerador publicado', async () => {
  const r = await rodar({ de: '2026-05', ate: '2026-05' });
  const indicadores = mes(r, '2026-05').indicadores;

  for (const chave of ['taxaDeAportes', 'pesoDosFixos', 'servicoDaDividaNaRenda']) {
    assert.equal(indicadores[chave].valor, null, chave);
    assert.equal(indicadores[chave].denominador, 0, chave);
    assert.match(indicadores[chave].motivo, /denominador/, chave);
    assert.equal(indicadores[chave].numerador > 0, true, `${chave}: numerador continua publicado`);
  }
  assert.equal(indicadores.taxaDeAportes.numerador, 100);
  assert.equal(indicadores.pesoDosFixos.numerador, 500);
});

test('retenção da folha já está no aporte e não é um segundo desembolso', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-04' });
  const indicadores = mes(r, '2026-04').indicadores;

  assert.equal(indicadores.taxaDeAportes.numerador, 2000);
  assert.equal(indicadores.poupancaEconomica.numerador, 2800);
  assert.equal(indicadores.poupancaEconomica.numerador - indicadores.taxaDeAportes.numerador, 800,
    'só a patrocinadora e o FGTS entram; a previdência do participante não é somada de novo');
  assert.equal(indicadores.poupancaEconomica.denominador, 10800);
  assert.equal(indicadores.poupancaEconomica.valor, arredondar(2800 / 10800));
});

for (const { campo, conta, motivo } of [
  { campo: 'investimento', conta: { id: 'usd', name: 'Investimentos USD' }, motivo: 'unsupported_currency' },
  { campo: 'reserva', conta: null, motivo: 'account_missing' },
]) {
  test(`aportes indisponíveis deixam as duas taxas nulas (${motivo})`, async () => {
    const lerPlano = fontes().plano;
    const fluxo = fetchAporteFlow(null, conta, { from: 20260401, to: 20260501 });
    const r = await rodar({ de: '2026-04', ate: '2026-04' }, {
      plano: async month => ({ ...await lerPlano(month), reserva: { available: true, netFlow: 50000 },
        [campo]: { available: fluxo.available, reason: fluxo.reason, netFlow: fluxo.netContribution } }),
    });
    const indicadores = mes(r, '2026-04').indicadores;
    for (const chave of ['taxaDeAportes', 'poupancaEconomica']) {
      assert.equal(indicadores[chave].valor, null, chave);
      assert.equal(indicadores[chave].numerador, null, chave);
      assert.equal(indicadores[chave].motivo, motivo, chave);
    }
  });
}

test('agregado de folha zerado sem holerite não produz poupança econômica', async () => {
  const lerPlano = fontes().plano;
  const r = await rodar({ de: '2026-04', ate: '2026-04' }, {
    plano: async month => ({ ...await lerPlano(month), payroll: { employerParts: null, employer: 0 } }),
  });
  const { poupancaEconomica, taxaDeAportes } = r.rows[0].indicadores;
  assert.equal(taxaDeAportes.valor, 0.2);
  assert.equal(poupancaEconomica.valor, null);
  assert.equal(poupancaEconomica.numerador, null);
  assert.equal(poupancaEconomica.denominador, null);
  assert.match(poupancaEconomica.motivo, /sem holerite do mês/);
});

test('holerite com contribuição da patrocinadora e FGTS zerados produz poupança econômica', async () => {
  const lerPlano = fontes().plano;
  const r = await rodar({ de: '2026-04', ate: '2026-04' }, {
    plano: async month => ({
      ...await lerPlano(month), payroll: { employerParts: { patrocinadora: 0, fgts: 0 }, employer: 0 },
    }),
  });
  const { poupancaEconomica } = r.rows[0].indicadores;
  assert.equal(poupancaEconomica.valor, 0.2);
  assert.equal(poupancaEconomica.motivo, null);
});

test('parcela já na despesa de caixa entra uma vez no fluxo livre', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-04' }, {
    cashMonth: async () => ({ receita: 1000000, despesa: 700000 }),
    debtService: async () => ({ debtMonthly: 100000, debtOutsideCashExpense: 0, incomeMonthly: 900000 }),
  });
  const { fluxoLivreDeCaixa, servicoDaDividaNaRenda } = r.rows[0].indicadores;
  assert.equal(fluxoLivreDeCaixa.valor, 3000);
  assert.match(fluxoLivreDeCaixa.formula, /fora da despesa de caixa e da folha/);
  assert.equal(servicoDaDividaNaRenda.numerador, 1000);
});

test('principal não é consumo; o fluxo livre desconta o serviço da dívida uma vez', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-04' });
  const indicadores = mes(r, '2026-04').indicadores;

  assert.equal(indicadores.capacidadeAntesDeAportes.valor, 4000, 'receita recebida − despesa operacional');
  assert.equal(indicadores.capacidadeAntesDeAportes.numerador, 4000);
  assert.equal(indicadores.capacidadeAntesDeAportes.denominador, null);
  assert.equal(indicadores.fluxoLivreDeCaixa.valor, 3000, '10000 − 6000 − 1000 de serviço');
  assert.equal(indicadores.fluxoLivreDeCaixa.numerador, 3000);
  assert.equal(indicadores.fluxoLivreDeCaixa.denominador, null);
  assert.match(indicadores.fluxoLivreDeCaixa.formula, /principal \+ juros/);
});

test('cada indicador usa o próprio escopo, sem numerador de um e denominador de outro', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-04' });
  const indicadores = mes(r, '2026-04').indicadores;

  assert.equal(indicadores.taxaDeAportes.denominador, 10000, 'receita efetiva');
  assert.equal(indicadores.poupancaEconomica.denominador, 10800, 'receita efetiva + folha');
  assert.equal(indicadores.pesoDosFixos.denominador, 8000, 'receita-base dos pilares');
  assert.equal(indicadores.servicoDaDividaNaRenda.denominador, 9000, 'mediana de 3 meses + folha');

  for (const chave of ['taxaDeAportes', 'poupancaEconomica', 'pesoDosFixos', 'servicoDaDividaNaRenda']) {
    const item = indicadores[chave];
    assert.equal(item.valor, arredondar(item.numerador / item.denominador), chave);
    assert.equal(item.motivo, null, chave);
    assert.equal(item.unidade, 'razao', chave);
    assert.ok(item.formula && item.escopo, chave);
  }
  assert.notEqual(indicadores.taxaDeAportes.escopo, indicadores.pesoDosFixos.escopo);
  assert.notEqual(indicadores.taxaDeAportes.escopo, indicadores.servicoDaDividaNaRenda.escopo);
});

test('janela: até 12 meses fechados mais o mês em andamento, marcado parcial', async () => {
  const padrao = await rodar();
  assert.equal(padrao.rows.length, 12);
  assert.equal(padrao.rows[0].mes, '2025-07');
  assert.equal(padrao.rows.at(-1).mes, '2026-06');
  assert.equal(padrao.rows.at(-1).regime, 'em andamento');
  assert.equal(padrao.rows.at(-1).parcial, true);
  assert.equal(padrao.rows.slice(0, -1).every(row => row.regime === 'fechado' && row.parcial === false), true);

  const longa = await rodar({ de: '2025-06', ate: '2026-06' });
  assert.equal(longa.rows.length, 13, '12 fechados + o corrente');

  for (const args of [{ de: '2025-05', ate: '2026-06' }, { de: '2026-06', ate: '2026-07' },
    { de: '2026-06', ate: '2026-05' }]) {
    await assert.rejects(rodar(args), /invalid_range/, JSON.stringify(args));
  }
});

test('sem fonte, o indicador é null com motivo; nunca zero nem estimativa escondida', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-04' }, {
    debtService: async () => null,
    contas: async () => { throw new Error('falha sintética'); },
  });
  const indicadores = mes(r, '2026-04').indicadores;

  assert.equal(indicadores.servicoDaDividaNaRenda.valor, null);
  assert.match(indicadores.servicoDaDividaNaRenda.motivo, /dívida/);
  assert.equal(indicadores.fluxoLivreDeCaixa.valor, null);
  assert.match(indicadores.fluxoLivreDeCaixa.motivo, /dívida/);
  assert.equal(indicadores.variacaoPatrimonial.valor, null);
  assert.match(indicadores.variacaoPatrimonial.motivo, /patrimônio/);
  assert.equal(indicadores.variacaoPatrimonial.componentes.valorizacao, null);
  assert.equal(indicadores.variacaoPatrimonial.componentes.cambio, null);
  assert.match(indicadores.variacaoPatrimonial.componentes.motivo, /sem fonte/);
});

test('variação patrimonial: snapshots mensais e valorização/câmbio separados, sem estimar', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-06' });
  const abril = mes(r, '2026-04').indicadores.variacaoPatrimonial;
  const maio = mes(r, '2026-05').indicadores.variacaoPatrimonial;
  const junho = mes(r, '2026-06').indicadores.variacaoPatrimonial;

  assert.equal(abril.valor, 1000, '12.000 − 11.000');
  assert.equal(maio.valor, 2000, '14.000 − 12.000');
  assert.equal(junho.valor, 1000, 'patrimônio de hoje − snapshot anterior, mês em andamento');
  assert.equal(junho.natureza, 'measured');
  for (const item of [abril, maio, junho]) {
    assert.equal(item.componentes.valorizacao, null);
    assert.equal(item.componentes.cambio, null);
    assert.match(item.componentes.motivo, /sem fonte/);
  }
});

test('cada célula declara valor, numerador, denominador, fórmula, escopo e natureza', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-04' });
  const indicadores = mes(r, '2026-04').indicadores;
  assert.deepEqual(Object.keys(indicadores), ['capacidadeAntesDeAportes', 'capacidadeDeCaixa', 'capacidadeEconomica',
    'taxaDeAportes', 'poupancaEconomica', 'pesoDosFixos', 'servicoDaDividaNaRenda', 'variacaoPatrimonial',
    'fluxoLivreDeCaixa', 'creditoCurtoPrazo']);
  for (const [chave, item] of Object.entries(indicadores)) {
    if (chave === 'creditoCurtoPrazo') continue;
    assert.equal(typeof item.formula, 'string', chave);
    assert.equal(typeof item.escopo, 'string', chave);
    assert.ok(['measured', 'estimated'].includes(item.natureza), chave);
    assert.ok(['reais', 'razao'].includes(item.unidade), chave);
    assert.ok('numerador' in item && 'denominador' in item && 'valor' in item, chave);
  }
});

test('fatos do Pergunte: reais e percentual formatados; null de valorização e câmbio continua null', async () => {
  const r = await rodar({ de: '2026-04', ate: '2026-04' });
  const fatos = fatosReais(r, 'indicadores_financeiros');
  const indicadores = fatos.rows[0].indicadores;
  const taxa = indicadores.taxaDeAportes;

  assert.equal(taxa.valor, '20%');
  assert.equal(taxa.numerador, 'R$ 2.000,00');
  assert.equal(taxa.denominador, 'R$ 10.000,00');
  assert.equal(indicadores.capacidadeAntesDeAportes.valor, 'R$ 4.000,00');
  assert.equal(indicadores.variacaoPatrimonial.componentes.valorizacao, null);
  assert.equal(indicadores.variacaoPatrimonial.componentes.cambio, null);

  const bloco = blocoGenerico('indicadores_financeiros', r);
  assert.ok(bloco.linhas.some(linha => linha.valores[0]?.percent === 0.2), 'razão vira célula percentual no bloco');
});
