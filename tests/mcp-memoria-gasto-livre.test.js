'use strict';
// Memória de cálculo do Gasto Livre (`plano`) e da liquidez até o salário (`livre_ate_salario`):
// componentes assinados que fecham em centavos e estados independentes. Fixtures sintéticas.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { evaluatePillar } = require('../actual/plano.js');
const { fakeSources } = require('./_mcp-fixture.js');

const cat = (id, name, budgeted, realized) => ({ id, name, budgeted, spent: realized, realized });

/**
 * Gasto livre: orçado 1.000, realizado 1.500, receita-base 8.000, teto 20% (1.600). Valores em centavos.
 * @param {{base?: number, spent?: number, budgeted?: number, ratio?: number, guiltFreeEnabled?: boolean, explicit?: any, groups?: any[]}} [options]
 */
function planoData({ base = 800000, spent = 150000, budgeted = 100000, ratio = 0.2, guiltFreeEnabled = true, explicit, groups } = {}) {
  const guiltFree = guiltFreeEnabled
    ? evaluatePillar({ amount: spent, income: base, targetRatio: ratio, mode: 'cap', configured: true }) : null;
  const fixed = evaluatePillar({ amount: 300000, income: base, targetRatio: 0.5, mode: 'cap', configured: true });
  return {
    regime: 'current',
    income: { pillarBase: base, pillarBaseKind: 'median', source: 'received-plus-schedules', referenceMonths: 6, referenceBase: base,
      receivedRaw: base, received: base, scheduled: 0, budgeted: 0, effective: base },
    budgetSemantics: { mode: 'tracking' },
    expenses: { total: spent + 300000 },
    fixos: { budgeted: 400000, spent: 300000, groups: [{ group: 'Casa', categories: [cat('c-alu', 'Aluguel', 400000, 300000)] }] },
    guiltFree: { budgeted, spent, groups: groups ?? [{ group: 'Lazer', categories: [
      cat('c-cin', 'Cinema', 60000, 100000), cat('c-bar', 'Bar', 40000, spent - 100000)] }] },
    other: { spent: 7000, groups: [{ group: 'Diversos', categories: [cat('c-div', 'Diversos', 0, 7000)] }] },
    investimento: { budgeted: 0, spent: 0 }, reserva: { budgeted: 0, spent: 0 },
    pillars: { fixed, guiltFree: guiltFree ?? undefined, investment: { amount: 0, state: 'unavailable', reason: 'not_configured' },
      savings: { amount: 0, state: 'unavailable', reason: 'not_configured' } },
    fixedRatioMax: 0.5, guiltFreeRatioMax: ratio,
    explicitBudget: explicit ?? { fixed: { cents: 400000 }, guiltFree: { cents: budgeted }, investment: { cents: null, motivo: 'sem_orcamento' },
      savings: { cents: null, motivo: 'sem_orcamento' }, income: { cents: null, motivo: 'sem_orcamento' } },
    allocation: { budgetMode: 'tracking', parcels: { fixed: 300000, guiltFree: spent, other: 7000, investment: 0, savings: 0 },
      withdrawals: { total: 0 }, signedUses: 0, unallocated: 0, deficit: 0, consignadoPrincipal: 0, toBudget: null },
  };
}

const planoDe = (data, mes = '2026-06') => runTool({ ...fakeSources(), plano: async () => data }, 'plano', { mes });

test('plano: orçado, realizado, teto, saldo orçamentário e margem estratégica fecham em centavos', async () => {
  const { memoria } = await planoDe(planoData());
  const livre = memoria.pilares.gastoLivre;
  assert.equal(livre.orcado.valor, 1000);
  assert.equal(livre.realizado, 1500);
  assert.equal(livre.receitaBase, 8000);
  assert.equal(livre.tetoEstrategico.valor, 1600);
  assert.equal(livre.saldoOrcamentario.valor, -500);
  assert.equal(livre.margemEstrategica.valor, 100);
  assert.equal(livre.saldoOrcamentario.valor, livre.orcado.valor - livre.realizado);
  assert.equal(livre.margemEstrategica.valor, livre.tetoEstrategico.valor - livre.realizado);
  assert.equal(memoria.dataCorte, '2026-06-12');
});

test('plano: estados de orçamento e estratégia são independentes e cada um traz motivo', async () => {
  const { estados } = (await planoDe(planoData())).memoria.pilares.gastoLivre;
  assert.deepEqual(estados.orcamento, { estado: 'excedido', motivo: 'realizado_acima_do_orcado' });
  assert.equal(estados.estrategia.estado, 'warn');
  assert.equal(estados.estrategia.motivo, 'proximo_do_teto');
});

test('plano: 19,52% aparece preciso e não vira 20% na decisão; 20,4% arredonda igual mas reprova', async () => {
  const dentro = (await planoDe(planoData({ spent: 156160 }))).memoria.pilares.gastoLivre;
  assert.equal(dentro.pctPreciso, 19.52);
  assert.equal(dentro.estados.estrategia.estado, 'warn');
  assert.equal((await planoDe(planoData({ spent: 156160 }))).pilares.gastoLivre.pct, 20);
  const acima = await planoDe(planoData({ spent: 163200 }));
  assert.equal(acima.pilares.gastoLivre.pct, 20);
  assert.equal(acima.memoria.pilares.gastoLivre.pctPreciso, 20.4);
  assert.equal(acima.memoria.pilares.gastoLivre.estados.estrategia.estado, 'fail');
  assert.equal(acima.memoria.pilares.gastoLivre.margemEstrategica.valor, -32);
});

test('plano: limiares em percentual e em valor', async () => {
  const { limiares } = (await planoDe(planoData())).memoria.pilares.gastoLivre;
  assert.deepEqual(limiares, { atencaoPct: 16, tetoPct: 20, atencaoValor: 1280, tetoValor: 1600 });
});

test('plano: categorias com ID canônico somam o pilar, com residual zero', async () => {
  const livre = (await planoDe(planoData())).memoria.pilares.gastoLivre;
  assert.deepEqual(livre.categorias.map(item => item.id), ['c-cin', 'c-bar']);
  assert.deepEqual(livre.categorias.map(item => item.saldoOrcamentario), [-400, -100]);
  assert.deepEqual(livre.reconciliacao, { realizado: { categorias: 1500, pilar: 1500, residual: 0 },
    orcado: { categorias: 1000, pilar: 1000, residual: 0 } });
});

test('plano: categoria que o pilar não explica fica no residual, não é escondida', async () => {
  const groups = [{ group: 'Lazer', categories: [cat('c-cin', 'Cinema', 60000, 100000)] }];
  const livre = (await planoDe(planoData({ groups }))).memoria.pilares.gastoLivre;
  assert.equal(livre.reconciliacao.realizado.residual, 500);
});

test('plano: categoria sem pilar configurado aparece como sem pilar, fora das somas dos pilares', async () => {
  const { memoria } = await planoDe(planoData());
  assert.deepEqual(memoria.categoriasSemPilar.map(item => [item.id, item.pilar, item.realizado]), [['c-div', null, 70]]);
});

test('plano: receita-base zero não vira percentual nem teto 0', async () => {
  const livre = (await planoDe(planoData({ base: 0 }))).memoria.pilares.gastoLivre;
  assert.equal(livre.pctPreciso, null);
  assert.equal(livre.tetoEstrategico.valor, null);
  assert.equal(livre.tetoEstrategico.motivo, 'sem_receita_base');
  assert.equal(livre.margemEstrategica.valor, null);
  assert.equal(livre.estados.estrategia.estado, 'unavailable');
  assert.equal(livre.estados.estrategia.motivo, 'sem_receita_base');
});

test('plano: teto ausente (pilar sem categorias configuradas) não inventa margem', async () => {
  const { memoria } = await planoDe(planoData({ guiltFreeEnabled: false }));
  const livre = memoria.pilares.gastoLivre;
  assert.equal(livre.tetoEstrategico.valor, null);
  assert.equal(livre.margemEstrategica.valor, null);
  assert.equal(livre.estados.estrategia.estado, 'unavailable');
});

test('plano: pilar indisponível por configuração de categorias (com targetAmount numérico) não expõe margem', async () => {
  for (const reason of ['categories_not_configured', 'categories_not_found']) {
    const data = planoData();
    data.pillars.guiltFree = evaluatePillar({ amount: 0, income: 800000, targetRatio: 0.2, mode: 'cap', configured: false, unavailableReason: reason });
    assert.equal(typeof data.pillars.guiltFree.targetAmount, 'number');
    const livre = (await planoDe(data)).memoria.pilares.gastoLivre;
    assert.deepEqual([livre.tetoEstrategico.valor, livre.tetoEstrategico.motivo], [null, reason === 'categories_not_found' ? 'categorias_nao_encontradas' : 'categorias_nao_configuradas']);
    assert.equal(livre.margemEstrategica.valor, null);
    assert.equal(livre.limiares, null);
    assert.deepEqual([livre.estados.estrategia.estado, livre.estados.estrategia.motivo], ['unavailable', livre.tetoEstrategico.motivo]);
  }
});

test('plano: orçamento não gravado dá saldo null com motivo; zero gravado dá saldo', async () => {
  const sem = await planoDe(planoData({ explicit: { guiltFree: { cents: null, motivo: 'sem_orcamento' }, fixed: { cents: null, motivo: 'sem_orcamento' } } }));
  const livre = sem.memoria.pilares.gastoLivre;
  assert.equal(livre.saldoOrcamentario.valor, null);
  assert.equal(livre.saldoOrcamentario.motivo, 'sem_orcamento');
  assert.equal(livre.estados.orcamento.estado, 'unavailable');
  const zero = await planoDe(planoData({ explicit: { guiltFree: { cents: 0 }, fixed: { cents: 0 } } }));
  assert.equal(zero.memoria.pilares.gastoLivre.saldoOrcamentario.valor, -1500);
});

test('plano: mês sem plano calculado não tem memória', async () => {
  const result = await planoDe({ regime: 'closed', income: {}, expenses: null, pillars: {}, allocation: null });
  assert.equal(result.memoria, null);
});

test('plano: campos antigos seguem como estavam (contrato retrocompatível)', async () => {
  const result = await planoDe(planoData());
  assert.deepEqual(Object.keys(result).filter(key => key !== 'memoria').sort(),
    ['blocos', 'budgetMode', 'composicao', 'currency', 'disponivel', 'month', 'pilares', 'receitaBase', 'regime']);
  const { orcamentoExplicito, alvo, ...livre } = result.pilares.gastoLivre;
  assert.deepEqual(livre, { tipoAlvo: 'teto', valor: 1500, pct: 19, alvoPct: 20, alvoValor: 1600, estado: 'warn', motivo: null });
  assert.deepEqual(orcamentoExplicito, { valor: 1000, natureza: 'budgeted' });
  assert.equal(alvo, null);
  assert.deepEqual(result.blocos.gastoLivre, { orcado: 1000, realizado: 1500 });
});

// ─── livre_ate_salario ────────────────────────────────────────────────────────

/** Livre até o salário -2.000: saldo 1.000 − agendados 1.500 − faturas 500 − essenciais 800 − margem 200. */
function folga(overrides = {}, components = {}) {
  return { mode: 'tracking', untilSalary: true, asOf: '2026-06-12', available: -200000, perDay: null, until: '2026-06-25',
    salaryDate: '2026-06-25', payday: '2026-06-25', horizonEnd: '2026-06-24', partial: false, salaryCredited: false,
    components: { bankBalance: 100000, commitments: 150000, bills: 50000, aportes: 0, essentials: 80000, margin: 20000,
      marginSource: 'manual', undatedCards: 0, ...components }, ...overrides };
}
const livreDe = budget => runTool({ ...fakeSources(), allowance: async () => budget }, 'livre_ate_salario', {});
const porCodigo = result => Object.fromEntries(result.componentes.itens.map(item => [item.codigo, item]));

test('livre_ate_salario: componentes assinados somam o resultado, com residual zero', async () => {
  const result = await livreDe(folga());
  const { componentes } = result;
  assert.equal(componentes.resultado, -2000);
  assert.equal(componentes.soma, -2000);
  assert.equal(componentes.residual, 0);
  assert.equal(componentes.moeda, 'BRL');
  const itens = porCodigo(result);
  assert.deepEqual([itens['saldo-bancario'].valor, itens.agendados.valor, itens.faturas.valor, itens.essenciais.valor, itens.margem.valor],
    [1000, -1500, -500, -800, -200]);
  assert.equal(componentes.cobertura, 'completa');
});

test('livre_ate_salario: cada componente traz código, valor, moeda, natureza, fonte, corte, inclusão e motivo', async () => {
  const { componentes } = await livreDe(folga());
  for (const item of componentes.itens) {
    assert.deepEqual(Object.keys(item).sort(), ['codigo', 'corte', 'fonte', 'incluido', 'moeda', 'motivo', 'natureza', 'valor']);
    assert.equal(item.moeda, 'BRL');
    assert.equal(item.corte, item.codigo === 'saldo-bancario' ? '2026-06-12' : '2026-06-24');
  }
});

test('livre_ate_salario: calendário com salário nominal, crédito esperado, ajuste e último dia coberto', async () => {
  const { componentes } = await livreDe(folga({ salaryDate: '2026-06-28', payday: '2026-06-26', until: '2026-06-26', horizonEnd: '2026-06-25' }));
  assert.deepEqual(componentes.calendario, { salarioNominal: '2026-06-28', creditoEsperado: '2026-06-26',
    ajusteCalendario: 'antecipado-dia-util', ultimoDiaCoberto: '2026-06-25' });
  assert.equal((await livreDe(folga())).componentes.calendario.ajusteCalendario, 'nenhum');
});

test('livre_ate_salario: essenciais ausentes não viram zero; cobertura fica parcial', async () => {
  const result = await livreDe(folga({ available: -120000, partial: true }, { essentials: null }));
  const essenciais = porCodigo(result).essenciais;
  assert.deepEqual([essenciais.valor, essenciais.natureza, essenciais.incluido, essenciais.motivo], [null, 'unavailable', false, 'estimativa_indisponivel']);
  assert.equal(result.componentes.cobertura, 'parcial');
  assert.equal(result.componentes.residual, 0);
  assert.deepEqual(result.partialReasons, ['essentials']);
});

test('livre_ate_salario: margem automática indisponível é parcial; manual não definida é exclusão declarada', async () => {
  const auto = await livreDe(folga({ available: -180000, partial: true }, { margin: null, marginSource: 'media' }));
  assert.equal(porCodigo(auto).margem.natureza, 'unavailable');
  assert.equal(auto.componentes.cobertura, 'parcial');
  const manual = await livreDe(folga({ available: -180000 }, { margin: null }));
  assert.deepEqual([porCodigo(manual).margem.valor, porCodigo(manual).margem.incluido, porCodigo(manual).margem.motivo],
    [null, false, 'margem_nao_definida']);
  assert.equal(manual.componentes.cobertura, 'completa');
});

test('livre_ate_salario: fatura sem data vira componente indisponível e a cobertura é parcial', async () => {
  const result = await livreDe(folga({ partial: true }, { undatedCards: 2 }));
  const fatura = porCodigo(result)['faturas-sem-data'];
  assert.deepEqual([fatura.valor, fatura.incluido, fatura.motivo], [null, false, 'fatura_sem_data_de_vencimento']);
  assert.equal(result.componentes.cobertura, 'parcial');
});

test('livre_ate_salario: diferença entre o resultado e os componentes aparece no residual', async () => {
  const { componentes } = await livreDe(folga({ available: -199000 }));
  assert.equal(componentes.residual, 10);
});

test('livre_ate_salario: liquidez negativa é explícita; margem estratégica positiva não é dinheiro disponível', async () => {
  const { estados } = await livreDe(folga());
  assert.deepEqual(estados.liquidez, { estado: 'negativa', motivo: 'livre_ate_salario_abaixo_de_zero' });
  const positiva = (await livreDe(folga({ available: 50000 }, { bankBalance: 350000 }))).estados.liquidez;
  assert.equal(positiva.estado, 'positiva');
});

test('livre_ate_salario: campos antigos seguem como estavam (contrato retrocompatível)', async () => {
  const result = await livreDe(folga({ available: 150000, perDay: 7500 }, { bankBalance: 450000 }));
  const { componentes: _componentes, estados: _estados, ...antigos } = result;
  assert.deepEqual(antigos, { currency: 'BRL', from: '2026-06-01', to: '2026-06-12', total: 1500, perDay: 75, until: '2026-06-25',
    partial: false, partialReasons: [] });
});

test('livre_ate_salario: sem horizonte de salário segue indisponível, sem memória inventada', async () => {
  const result = await livreDe({ mode: 'tracking', untilSalary: false, available: 1, asOf: '2026-06-12' });
  assert.equal(result.unavailable, true);
  assert.equal(result.componentes, undefined);
});

test('plano: mês futuro reconcilia contra o realizado exposto do pilar e deixa o residual visível', async () => {
  const data = planoData({ spent: 0, budgeted: 100000 });
  data.regime = 'future';
  data.pillars.guiltFree = evaluatePillar({ amount: 100000, income: 800000, targetRatio: 0.2, mode: 'cap', configured: true });
  data.guiltFree.groups = [{ group: 'Lazer', categories: [cat('c-cin', 'Cinema', 100000, 0)] }];
  const livre = (await planoDe(data)).memoria.pilares.gastoLivre;
  assert.equal(livre.realizado, 1000);
  assert.deepEqual(livre.reconciliacao.realizado, { categorias: 0, pilar: 1000, residual: 1000,
    base: 'orcado_projetado', motivo: 'mes_futuro_realizado_do_pilar_e_o_orcado' });
});

test('plano: pilar de piso usa motivos de mínimo, não de teto', async () => {
  const motivo = async amount => {
    const data = planoData();
    data.pillars.investment = evaluatePillar({ amount, income: 800000, targetRatio: 0.1, mode: 'floor', configured: true });
    return (await planoDe(data)).memoria.pilares.investimentos.estados.estrategia;
  };
  assert.deepEqual(await motivo(10000), { estado: 'fail', motivo: 'abaixo_do_minimo' });
  assert.deepEqual(await motivo(70000), { estado: 'warn', motivo: 'proximo_do_minimo' });
  assert.deepEqual(await motivo(80000), { estado: 'ok', motivo: 'minimo_atingido' });
});

// ─── narração do Pergunte ─────────────────────────────────────────────────────

/** Caminhos folha numéricos da saída, com o último segmento como chave. */
function folhas(value, path = '', out = []) {
  if (Array.isArray(value)) value.forEach(item => folhas(item, path, out));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => folhas(v, path ? `${path}.${k}` : k, out));
  else if (typeof value === 'number') out.push({ path, value });
  return out;
}

const NAO_DINHEIRO = /(^|\.)(tetoPct|atencaoPct|pctPreciso)$/;

test('pergunte: todo campo em reais da memória do plano vira texto formatado nos fatos; percentuais ficam números', async () => {
  const { fatosReais } = require('../daemon/pergunte-blocos.js');
  const { checkedNarrative } = require('../daemon/pergunte-facts.js');
  const resultado = await planoDe(planoData());
  const fatos = fatosReais(resultado.memoria, 'plano', 'memoria', 'BRL', 'memoria');
  const antes = folhas(resultado.memoria);
  const depois = folhas(fatos);
  assert.ok(antes.some(({ path }) => path.endsWith('limiares.atencaoValor')));
  for (const { path } of depois) assert.match(path, NAO_DINHEIRO, `campo numérico sem formatação: ${path}`);
  assert.equal(fatos.pilares.gastoLivre.limiares.atencaoValor, 'R$ 1.280,00');
  assert.equal(fatos.pilares.gastoLivre.limiares.tetoValor, 'R$ 1.600,00');
  assert.equal(fatos.pilares.gastoLivre.reconciliacao.realizado.residual, 'R$ 0,00');
  assert.equal(typeof fatos.pilares.gastoLivre.limiares.atencaoPct, 'number');
  const texto = 'Com base de R$ 8.000,00 e teto de 20%, a atenção começa em R$ 1.280,00.';
  assert.equal(checkedNarrative(texto, { dados: fatos }, 'Por que o gasto livre está em atenção?'), texto);
});

test('pergunte: componentes do livre_ate_salario entram todos formatados nos fatos', async () => {
  const { narrationFacts } = require('../daemon/pergunte-facts.js');
  const { allowanceMemory } = require('../daemon/mcp-livre-memoria.js');
  const memoria = allowanceMemory({ available: -200000, until: '2026-11-30', horizonEnd: '2026-11-30', asOf: '2026-11-09',
    components: { bankBalance: 100000, commitments: 300000, bills: 0, aportes: 0, essentials: 0, margin: 0, marginSource: 'manual', undatedCards: 0 } });
  const fatos = narrationFacts({ componentes: memoria.componentes });
  for (const { path } of folhas(fatos)) assert.fail(`campo numérico sem formatação: ${path}`);
  assert.equal(fatos.componentes.soma, '-R$ 2.000,00');
});
