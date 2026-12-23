'use strict';
// Ferramenta `analise_desvios_orcamentarios`: desvios por categoria, grupo, pilar e total, reconciliados
// com o Plano, com ranking paginado. Fixtures sintéticas; valores do Plano em centavos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { fakeSources } = require('./_mcp-fixture.js');

const cat = (id, name, budgeted, realized) => ({ id, name, budgeted, spent: realized, realized });
const group = (id, name, categories) => ({ id, group: name, categories });

/** Gasto livre: Lazer (Cinema 1.000/1.500, Bar 600/400), Saúde com estorno; Outros: zero explícito e ausente. */
function planoData({ mode = 'tracking', regime = 'current', hidden = 0, income = { budgeted: 800000, received: 900000 } } = {}) {
  return {
    regime,
    income: { pillarBase: 800000, receivedRaw: income.received, received: income.received, budgeted: income.budgeted },
    budgetSemantics: { mode },
    expenses: { total: 1 },
    fixos: { budgeted: 400000, spent: 400000, groups: [group('g-casa', 'Casa', [cat('c-alu', 'Aluguel', 400000, 400000)])] },
    guiltFree: { budgeted: 180000, spent: 185000 + hidden, groups: [
      group('g-laz', 'Lazer', [cat('c-cin', 'Cinema', 100000, 150000), cat('c-bar', 'Bar', 60000, 40000)]),
      group('g-sau', 'Saúde', [cat('c-sau', 'Farmácia', 20000, -5000)])] },
    other: { budgeted: 0, spent: 5000, groups: [group('g-div', 'Diversos', [
      cat('c-zer', 'Doações', 0, 3000), { id: 'c-aus', name: 'Presentes', spent: 2000, realized: 2000 }])] },
    investimento: { budgeted: 0, spent: 50000, netFlow: 50000 }, reserva: { budgeted: 0, spent: 0 },
    explicitBudget: { income: { cents: income.budgeted } },
  };
}

const rodar = (args = {}, data = planoData(), extra = {}) =>
  runTool({ ...fakeSources(), plano: async () => data, ...extra }, 'analise_desvios_orcamentarios', { mes: '2026-06', ...args });
const linha = (result, key) => result.rows.find(row => row.chave === key);

test('orçado 1.000 e realizado 1.500: excesso 500 e 50% (AC01)', async () => {
  const cinema = linha(await rodar(), 'c-cin');
  assert.deepEqual([cinema.orcado, cinema.realizado, cinema.desvio, cinema.excesso, cinema.favoravel, cinema.desvioPct],
    [1000, 1500, 500, 500, 0, 50]);
  assert.equal(cinema.estado, 'excedido');
});

test('favorável 200 em outra categoria: excesso bruto 500, favorável bruto 200 e líquido 300 (AC02)', async () => {
  const lazer = linha(await rodar({ agrupar: 'grupo' }), 'g-laz');
  assert.deepEqual([lazer.excesso, lazer.favoravel, lazer.desvio], [500, 200, 300]);
  assert.equal(lazer.excesso - lazer.favoravel, lazer.desvio);
});

test('orçamento zero explícito não divide: percentual null e motivo (AC03)', async () => {
  const doacoes = linha(await rodar(), 'c-zer');
  assert.equal(doacoes.orcado, 0);
  assert.equal(doacoes.desvio, 30);
  assert.equal(doacoes.desvioPct, null);
  assert.ok(doacoes.motivo);
});

test('orçamento ausente não vira zero: desvio null com motivo e fora do excesso (AC04)', async () => {
  const result = await rodar();
  const presentes = linha(result, 'c-aus');
  assert.equal(presentes.orcado, null);
  assert.equal(presentes.desvio, null);
  assert.equal(presentes.excesso, null);
  assert.equal(presentes.estado, 'sem_orcamento');
  assert.equal(presentes.motivo, 'orcamento_ausente');
  assert.equal(result.contagens.semOrcamento, 2);
  assert.equal(result.cobertura.parcial, true);
});

test('categoria sem pilar aparece com motivo e agrupa em sem_pilar (AC05)', async () => {
  const result = await rodar();
  const doacoes = linha(result, 'c-zer');
  assert.equal(doacoes.pilar, null);
  assert.equal(doacoes.vinculo.motivo, 'categoria_fora_dos_pilares');
  assert.equal(linha(result, 'c-cin').pilar, 'gastoLivre');
  assert.equal(linha(result, 'c-alu').vinculo.origem, 'plano:categoria-pilar');
  const porPilar = await rodar({ agrupar: 'pilar' });
  assert.deepEqual(porPilar.rows.map(row => row.chave).sort(), ['fixos', 'gastoLivre', 'sem_pilar']);
});

test('o agrupamento reconcilia com o Plano no mesmo escopo e o residual aparece (AC06)', async () => {
  for (const agrupar of ['categoria', 'grupo', 'pilar', 'total']) {
    const { reconciliacao, totais } = await rodar({ agrupar });
    assert.deepEqual(reconciliacao.orcado, { agrupamento: 5800, plano: 5800, residual: 0 }, agrupar);
    assert.deepEqual(reconciliacao.realizado, { agrupamento: 5900, plano: 5900, residual: 0 }, agrupar);
    assert.equal(totais.realizado, 5900);
  }
  const oculta = await rodar({}, planoData({ hidden: 7000 }));
  assert.equal(oculta.reconciliacao.realizado.residual, 70);
});

test('estorno entra líquido: realizado negativo é favorável (AC10)', async () => {
  const farmacia = linha(await rodar(), 'c-sau');
  assert.deepEqual([farmacia.realizado, farmacia.desvio, farmacia.favoravel, farmacia.excesso], [-50, -250, 250, 0]);
  assert.equal(farmacia.desvioPct, -125);
});

test('ranking paginado não altera totais nem denominadores (AC11, AC21)', async () => {
  const cheio = await rodar({ limit: 100 });
  const primeira = await rodar({ limit: 1 });
  assert.equal(primeira.rows.length, 1);
  assert.ok(primeira.nextCursor);
  const segunda = await rodar({ limit: 1, cursor: primeira.nextCursor });
  assert.notEqual(segunda.rows[0].chave, primeira.rows[0].chave);
  assert.deepEqual(segunda.totais, primeira.totais);
  assert.deepEqual(primeira.totais, cheio.totais);
  assert.equal(primeira.rows[0].chave, 'c-cin');
  assert.equal(primeira.rows[0].participacaoExcessoPct, 50000 / 53000 * 100);
  assert.equal(primeira.totais.excessoBruto, 530);
  assert.equal(primeira.totais.favoravelBruto, 450);
  assert.equal(primeira.totais.liquido, 80);
});

test('cursor de outra consulta é recusado (AC21)', async () => {
  const primeira = await rodar({ limit: 1 });
  await assert.rejects(rodar({ limit: 1, agrupar: 'grupo', cursor: primeira.nextCursor }), /invalid_cursor/);
});

test('ranking de favoráveis ordena por saldo favorável', async () => {
  const result = await rodar({ ordenar: 'favoravel' });
  assert.deepEqual(result.rows.slice(0, 2).map(row => row.chave), ['c-sau', 'c-bar']);
});

test('filtros declaram o escopo e preservam totais e denominadores', async () => {
  const sem = await rodar();
  const filtrado = await rodar({ pilar: 'gastoLivre', valorMinimo: 300 });
  assert.deepEqual(filtrado.rows.map(row => row.chave), ['c-cin']);
  assert.deepEqual(filtrado.totais, sem.totais);
  assert.deepEqual(filtrado.escopo.filtros, { pilar: 'gastoLivre', valorMinimo: 300 });
  assert.equal(filtrado.rows[0].participacaoExcessoPct, 50000 / 53000 * 100);
  assert.equal(filtrado.filtrado.linhas, 1);
});

test('transferência e aporte não viram consumo: só despesas das categorias entram (AC17)', async () => {
  const { totais, escopo } = await rodar();
  assert.equal(totais.realizado, 5900);
  assert.match(escopo.perimetro, /transferências e aportes/);
});

test('moedas segregadas: BRL no escopo e USD declarado fora, sem soma (AC18)', async () => {
  const { escopo, currency } = await rodar();
  assert.equal(currency, 'BRL');
  assert.deepEqual(escopo.moedas, { incluidas: ['BRL'], excluidas: ['USD'] });
});

test('receitas têm convenção própria: receber acima do orçado é favorável, ranking separado (AC23)', async () => {
  const acima = (await rodar()).receitas;
  assert.deepEqual([acima.orcado, acima.realizado, acima.desvio, acima.favoravel, acima.desfavoravel], [8000, 9000, 1000, 1000, 0]);
  const abaixo = (await rodar({}, planoData({ income: { budgeted: 800000, received: 700000 } }))).receitas;
  assert.deepEqual([abaixo.desvio, abaixo.favoravel, abaixo.desfavoravel], [-1000, 0, 1000]);
  assert.equal(abaixo.escopo, 'total');
});

test('saída traz moeda, mês, corte, modo, escopo e cobertura; causa não é inventada (AC22)', async () => {
  const result = await rodar();
  assert.deepEqual([result.month, result.modo, result.dataCorte], ['2026-06', 'tracking', '2026-06-12']);
  assert.equal(result.escopo.moeda, 'BRL');
  assert.equal(result.cobertura.categorias, 6);
  assert.equal((await rodar({}, planoData({ mode: 'envelope' }))).modo, 'envelope');
  for (const row of result.rows) assert.equal(Object.keys(row).some(key => /causa/i.test(key)), false);
});

test('mês futuro não tem realizado: indisponível com motivo, nunca desvio zero', async () => {
  const result = await rodar({ mes: '2026-09' }, planoData({ regime: 'future' }));
  assert.equal(result.disponivel, false);
  assert.equal(result.motivo, 'mes_futuro_sem_realizado');
  assert.equal(result.totais, null);
});

test('Envelope com snapshot indisponível não cria excesso contra orçado zero', async () => {
  const data = planoData({ mode: 'envelope' });
  data.budgetSemantics = { mode: 'envelope', available: false, reason: 'snapshot_required' };
  for (const bucket of [data.fixos, data.guiltFree, data.other]) {
    for (const g of bucket.groups) for (const category of g.categories) {
      category.budgeted = 0;
      category.allocated = null;
    }
  }
  const result = await rodar({}, data);
  assert.equal(result.disponivel, false);
  assert.equal(result.motivo, 'snapshot_indisponivel');
  assert.equal(result.totais.orcado, null);
  assert.equal(result.totais.excessoBruto, null);
  assert.equal(result.contagens.excedidas, 0);
  assert.equal(result.contagens.indisponiveis, result.rows.length);
  assert.equal(result.cobertura.parcial, true);
  assert.equal(result.cobertura.motivo, 'snapshot_indisponivel');
  for (const row of result.rows) {
    assert.equal(row.orcado, null);
    assert.equal(row.desvio, null);
    assert.equal(row.excesso, null);
    assert.equal(row.favoravel, null);
    assert.equal(row.desvioPct, null);
    assert.equal(row.estado, 'indisponivel');
    assert.equal(row.motivo, 'snapshot_indisponivel');
    assert.notEqual(row.estado, 'excedido');
  }
  const cinema = linha(result, 'c-cin');
  assert.equal(cinema.realizado, 1500);
  assert.equal(linha(result, 'c-alu').excesso, null);
});

test('valorMinimo acima de todo excesso zera o filtrado sem alterar o escopo', async () => {
  const base = await rodar();
  const result = await rodar({ valorMinimo: 10000 });
  assert.equal(result.rows.length, 0);
  assert.equal(result.filtrado.linhas, 0);
  for (const field of ['orcado', 'realizado', 'desvio', 'excessoBruto', 'favoravelBruto', 'liquido', 'desvioPct']) {
    assert.equal(result.filtrado[field], null, field);
  }
  assert.deepEqual(result.totais, base.totais);
  assert.deepEqual({ ...result.escopo, filtros: base.escopo.filtros }, base.escopo);
  assert.equal(result.escopo.filtros.valorMinimo, 10000);
});

test('filtrado soma exatamente as linhas que sobrevivem aos filtros de ranking', async () => {
  const result = await rodar({ valorMinimo: 10 });
  assert.deepEqual(result.rows.map(row => row.chave).sort(), ['c-cin', 'c-zer']);
  assert.equal(result.filtrado.linhas, 2);
  assert.deepEqual(result.filtrado, {
    linhas: 2, orcado: 1000, realizado: 1530, desvio: 530, excessoBruto: 530,
    favoravelBruto: 0, liquido: 530, desvioPct: 53,
  });
  const parcial = await rodar({ pilar: 'gastoLivre', valorMinimo: 300 });
  assert.deepEqual(parcial.filtrado, {
    linhas: 1, orcado: 1000, realizado: 1500, desvio: 500, excessoBruto: 500,
    favoravelBruto: 0, liquido: 500, desvioPct: 50,
  });
});

const planoComCategorias = (categories, mode = 'envelope') => ({
  regime: 'current',
  income: { pillarBase: 0, receivedRaw: 0, received: 0, budgeted: 0 },
  budgetSemantics: { mode }, expenses: { total: 1 },
  fixos: { budgeted: categories.reduce((total, item) => total + item.budgeted, 0),
    spent: categories.reduce((total, item) => total + item.realized, 0), groups: [group('g-fix', 'Fixos', categories)] },
  guiltFree: { budgeted: 0, spent: 0, groups: [] }, other: { budgeted: 0, spent: 0, groups: [] },
  investimento: { budgeted: 0, spent: 0, netFlow: 0 }, reserva: { budgeted: 0, spent: 0 },
  explicitBudget: { income: { cents: 0 } },
});

test('orçado negativo (Envelope) entra na fórmula com o próprio sinal na linha e no total', async () => {
  const result = await rodar({}, planoComCategorias([cat('c-neg', 'Ajuste', -10000, 0)]));
  const ajuste = linha(result, 'c-neg');
  assert.deepEqual([ajuste.orcado, ajuste.realizado, ajuste.desvio], [-100, 0, 100]);
  assert.equal(ajuste.desvioPct, -100);
  assert.equal(result.totais.desvioPct, -100);
  assert.equal(ajuste.desvioPct, result.totais.desvioPct);
});

test('total misto (categoria positiva e negativa) segue a fórmula sobre as somas', async () => {
  const result = await rodar({}, planoComCategorias([
    cat('c-pos', 'Positiva', 30000, 10000), cat('c-neg', 'Negativa', -10000, 0),
  ]));
  const positiva = linha(result, 'c-pos');
  const negativa = linha(result, 'c-neg');
  assert.equal(positiva.desvioPct, -20000 / 30000 * 100);
  assert.equal(negativa.desvioPct, -100);
  assert.deepEqual([result.totais.orcado, result.totais.desvio], [200, -100]);
  assert.equal(result.totais.desvioPct, result.totais.desvio / result.totais.orcado * 100);
  assert.equal(result.totais.desvioPct, -50);
});

test('é somente leitura e o catálogo existente continua publicado', () => {
  const nova = TOOLS.find(tool => tool.name === 'analise_desvios_orcamentarios');
  assert.equal(nova.annotations.readOnlyHint, true);
  assert.ok(TOOLS.some(tool => tool.name === 'comparar_orcado_previsto_realizado'));
  assert.ok(TOOLS.some(tool => tool.name === 'plano'));
});

const projecaoAtual = {
  referencia: '2026-06-12', porCategoria: {
    'c-cin': { realizadoNoCorte: 150000, agendamentosPendentes: 10001, lancamentosFuturos: 20002,
      estimativaRestante: 30003, projetadoCanonico: 210006, motivo: null },
    'c-zer': { realizadoNoCorte: 3000, agendamentosPendentes: 0, lancamentosFuturos: 0,
      estimativaRestante: 0, projetadoCanonico: 3000, motivo: null },
    'c-aus': { realizadoNoCorte: 2000, agendamentosPendentes: 0, lancamentosFuturos: 0,
      estimativaRestante: 0, projetadoCanonico: 2000, motivo: null },
  },
  semCategoria: 4004,
};
const fontesProjecao = {
  projecaoDesvios: async () => projecaoAtual,
  orcamentosGravados: () => new Set(['c-zer']),
};

test('a projeção optativa soma componentes em centavos e mantém a ordenação e os totais da consulta', async () => {
  const opt = { incluirProjecao: true, limit: 1 };
  const base = await rodar({ limit: 1 });
  const result = await rodar(opt, planoData(), fontesProjecao);
  const { projecao: resumo, rows: [{ projecao, ...row }], ...rest } = result;
  assert.deepEqual({ ...rest, rows: [row] }, { ...base, nextCursor: result.nextCursor });
  assert.deepEqual(projecao, {
    orcado: 1000, realizadoNoCorte: 1500, agendamentosPendentes: 100.01, lancamentosFuturos: 200.02,
    estimativaRestante: 300.03, projetado: 2100.06, desvioProjetado: 1100.06,
    referencia: '2026-06-12', metodo: 'projecao_canonica', cobertura: 'completa', motivo: null,
  });
  assert.equal(resumo.cobertura, 'parcial');
  assert.equal(resumo.semCategoria, 40.04);
  const segunda = await rodar({ ...opt, cursor: result.nextCursor }, planoData(), fontesProjecao);
  const baseSegunda = await rodar({ limit: 1, cursor: base.nextCursor });
  assert.equal(segunda.rows[0].chave, baseSegunda.rows[0].chave);
  assert.deepEqual(segunda.projecao, resumo);
});

test('a projeção distingue orçamento ausente de zero e marca atribuição incompleta', async () => {
  const result = await rodar({ incluirProjecao: true }, planoData(), fontesProjecao);
  assert.equal(linha(result, 'c-aus').projecao.orcado, null);
  assert.equal(linha(result, 'c-aus').projecao.desvioProjetado, null);
  assert.equal(linha(result, 'c-zer').projecao.desvioProjetado, 30);
  assert.equal(linha(result, 'c-bar').projecao.projetado, null);
  assert.equal(linha(result, 'c-bar').projecao.motivo, 'categoria_sem_projecao');
});

test('a projeção descarta estimativa quando o realizado canônico diverge do corte do Plano', async () => {
  const fonte = { ...projecaoAtual, porCategoria: {
    'c-cin': { ...projecaoAtual.porCategoria['c-cin'], realizadoNoCorte: 140000 },
  } };
  const result = await rodar({ incluirProjecao: true }, planoData(), {
    ...fontesProjecao, projecaoDesvios: async () => fonte,
  });
  const { projecao } = linha(result, 'c-cin');
  assert.equal(projecao.estimativaRestante, null);
  assert.equal(projecao.projetado, 1800.03);
  assert.equal(projecao.desvioProjetado, 800.03);
  assert.equal(projecao.cobertura, 'parcial');
  assert.equal(projecao.motivo, 'realizado_diverge_do_plano');
});

test('a projeção não lê a fonte corrente em mês encerrado nem em agrupamento acima de categoria', async () => {
  const closed = await rodar({ incluirProjecao: true, mes: '2026-05' }, planoData({ regime: 'closed' }));
  assert.equal(linha(closed, 'c-cin').projecao.projetado, 1500);
  assert.equal(linha(closed, 'c-cin').projecao.metodo, 'realizado_mes_fechado');
  assert.equal(closed.projecao.referencia, '2026-05-31');
  const args = { agrupar: 'grupo' };
  assert.deepEqual(await rodar({ ...args, incluirProjecao: true }), await rodar(args));
});

test('fonte indisponível ou de outro dia preserva o realizado e deixa a projeção desconhecida', async () => {
  for (const projecaoDesvios of [async () => { throw new Error('indisponível'); },
    async () => ({ ...projecaoAtual, referencia: '2026-06-11' })]) {
    const result = await rodar({ incluirProjecao: true }, planoData(), { ...fontesProjecao, projecaoDesvios });
    assert.equal(linha(result, 'c-cin').realizado, 1500);
    assert.equal(linha(result, 'c-cin').projecao.projetado, null);
    assert.equal(result.projecao.cobertura, 'indisponivel');
  }
});

test('evidências optativas paginam por data e id e reconciliam o realizado líquido', async () => {
  const Database = require('better-sqlite3');
  const { fetchMonthlySpendingReport } = require('../actual/insights.js');
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
      CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
      CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0,
        isParent INTEGER DEFAULT 0, transferred_id TEXT, acct TEXT DEFAULT 'brl', description TEXT, imported_description TEXT,
        notes TEXT, sort_order INTEGER DEFAULT 0, parent_id TEXT, schedule TEXT, financial_id TEXT);
      CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
      CREATE TABLE category_mapping (id TEXT, transferId TEXT);
      CREATE TABLE payees (id TEXT, name TEXT);
      INSERT INTO category_groups (id, name) VALUES ('g', 'Despesas');
      INSERT INTO categories (id, name, cat_group) VALUES ('c', 'Cinema', 'g'), ('d', 'Bar', 'g');
      INSERT INTO category_mapping VALUES ('antiga', 'c');
      INSERT INTO accounts (id, name, offbudget, closed) VALUES
        ('brl', 'Conta', 0, 0), ('usd', 'Conta USD', 0, 0), ('fora', 'Fora', 1, 0), ('fechada', 'Fechada', 0, 1);
      INSERT INTO payees VALUES ('p', 'Favorecido sintético');
      INSERT INTO transactions (id, amount, date, category, isParent, description, schedule, financial_id)
        VALUES ('pai', -1900, 20260612, NULL, 1, 'p', 'agenda', 'importado');
      INSERT INTO transactions (id, amount, date, category, parent_id) VALUES
        ('a', -1201, 20260612, 'antiga', 'pai'), ('outra-parte', -699, 20260612, 'd', 'pai'),
        ('b', 200, 20260612, 'c', NULL), ('futuro', -101, 20260613, 'c', NULL),
        ('nulo', NULL, 20260610, 'c', NULL), ('zero', 0, 20260610, 'd', NULL);
      INSERT INTO transactions (id, amount, date, category, acct, transferred_id) VALUES
        ('usd', -101, 20260612, 'c', 'usd', NULL), ('fora', -101, 20260612, 'c', 'fora', NULL),
        ('fechada', -99, 20260611, 'c', 'fechada', NULL), ('transferencia', -101, 20260612, 'c', 'brl', 'par');
    `);
    db.pragma('query_only = ON');
    const plano = async (_mes, opcoes) => ({ ...fetchMonthlySpendingReport('2026-06', db, 0, {
      referenceDate: new Date(2026, 5, 12), includeAccounts: false, includeTransactions: false,
      payslipDoc: null, contractsDoc: null, salaryPending: false, ...opcoes,
    }), regime: 'current' });
    const extra = {
      plano,
      alteracoesRazao: ({ lancamentoId }) => ({ estado: 'ok', parcial: true,
        eventos: [{ entidadeId: 'alheio', id: 'alheio' },
          ...(lancamentoId === 'pai' ? [{ entidadeId: 'pai', id: 'evento-pai' }] : [])] }),
      automacaoTrace: ({ lancamentoId }) => lancamentoId === 'a'
        ? { estado: 'ok', execucoes: [{ transactionId: 'a', id: 'exec-a' }] }
        : { estado: 'unavailable', motivo: 'sem_historico', execucoes: [] },
    };
    const args = { categoria: 'c', incluirEvidencias: true, limiteEvidencias: 1 };
    const primeira = await rodar(args, undefined, extra);
    const { evidencias, ...padrao } = primeira;
    assert.deepEqual(padrao, await rodar({ categoria: 'c' }, undefined, extra));
    assert.equal(padrao.rows[0].realizado, 11);
    assert.deepEqual(evidencias.reconciliacao, { realizadoCentavos: 1100, somaCentavos: 1100, residualCentavos: 0 });
    assert.equal(evidencias.totalLancamentos, 4);
    const [split] = evidencias.rows;
    assert.equal(split.lancamentoId, 'a');
    assert.equal(split.contribuicaoCentavos, 1201);
    assert.equal(split.participacaoGastoPct, 1201 / 1100 * 100);
    assert.equal(split.favorecido.nome, 'Favorecido sintético');
    assert.equal(split.agendamento.lancamentoId, 'pai');
    assert.equal(split.origem, 'importado');
    assert.deepEqual(split.auditoria.referencia, { id: 'evento-pai', lancamentoId: 'pai' });
    assert.deepEqual(split.automacao.referencia, { id: 'exec-a', lancamentoId: 'a' });
    const segunda = (await rodar({ ...args, cursorEvidencias: evidencias.nextCursor }, undefined, extra)).evidencias;
    assert.equal(segunda.rows[0].lancamentoId, 'b');
    assert.equal(segunda.rows[0].contribuicaoCentavos, -200);
    assert.equal(segunda.rows[0].agendamento, null);
    assert.equal(segunda.rows[0].auditoria.referencia, null);
    assert.equal(segunda.rows[0].automacao.motivo, 'sem_historico');
    const terceira = (await rodar({ ...args, cursorEvidencias: segunda.nextCursor }, undefined, extra)).evidencias;
    assert.equal(terceira.rows[0].lancamentoId, 'fechada');
    const ultima = (await rodar({ ...args, cursorEvidencias: terceira.nextCursor }, undefined, extra)).evidencias;
    const [nulo] = ultima.rows;
    assert.equal(nulo.lancamentoId, 'nulo');
    assert.equal(nulo.contribuicaoCentavos, 0);
    assert.equal(nulo.participacaoGastoPct, 0);
    assert.equal(ultima.nextCursor, undefined);
    assert.equal(evidencias.cobertura, 'parcial');
    assert.equal(evidencias.motivo, 'valor_lancamento_indisponivel');
    assert.equal(ultima.cobertura, evidencias.cobertura);
    assert.deepEqual(ultima.reconciliacao, evidencias.reconciliacao);
    const zero = (await rodar({ categoria: 'd', incluirEvidencias: true }, undefined, extra)).evidencias;
    assert.equal(zero.rows.find(row => row.lancamentoId === 'zero').contribuicaoCentavos, 0);
    assert.equal(zero.cobertura, 'completa');
    await assert.rejects(rodar({ ...args, categoria: 'd', cursorEvidencias: evidencias.nextCursor }, undefined, extra), /invalid_cursor/);
    await assert.rejects(rodar({ ...args, cursor: evidencias.nextCursor }, undefined, extra), /invalid_cursor/);
    const excluida = await rodar({ ...args, grupo: 'outro' }, undefined, extra);
    await assert.rejects(rodar({ ...args, cursorEvidencias: evidencias.nextCursor }, undefined,
      { ...extra, budgetId: () => 'outro-orcamento' }), /invalid_cursor/);
    assert.deepEqual(excluida.evidencias.rows, []);
    assert.equal(excluida.evidencias.cobertura, 'indisponivel');
  } finally {
    db.close();
  }
});

test('evidências exigem opção explícita e categoria identificada', async () => {
  await assert.rejects(rodar({ incluirEvidencias: true }), /invalid_arguments/);
  await assert.rejects(rodar({ categoria: 'c-cin', limiteEvidencias: 1 }), /invalid_arguments/);
  await assert.rejects(rodar({ categoria: 'c-cin', incluirEvidencias: true, agrupar: 'grupo' }), /invalid_arguments/);
  const { evidencias } = await rodar({ categoria: 'c-cin', incluirEvidencias: true });
  assert.equal(evidencias.cobertura, 'indisponivel');
  assert.equal(evidencias.reconciliacao.residualCentavos, null);
});

test('evidências marcam residual e mantêm o sinal líquido no Envelope', async () => {
  const data = planoData({ mode: 'envelope' });
  data.lancamentosDoRealizado = [
    { lancamentoId: 'estorno', data: '2026-06-12', contaId: 'brl', conta: 'Conta', contribuicaoCentavos: -5001 },
  ];
  const { evidencias, rows } = await rodar({ categoria: 'c-sau', incluirEvidencias: true }, data);
  assert.equal(rows[0].realizado, -50);
  assert.equal(evidencias.cobertura, 'parcial');
  assert.equal(evidencias.motivo, 'divergencia_com_realizado');
  assert.deepEqual(evidencias.reconciliacao, { realizadoCentavos: -5000, somaCentavos: -5001, residualCentavos: 1 });
  assert.equal(evidencias.rows[0].contribuicaoCentavos, -5001);
});

const diagnosticos = (result, key) => Object.fromEntries(
  (linha(result, key).diagnosticos ?? []).map(item => [item.codigo, item]));

test('diagnósticos distinguem excesso observado, zero gravado, ausência e classificação', async () => {
  const data = planoData();
  const antes = structuredClone(data);
  const projecaoAntes = structuredClone(projecaoAtual);
  const args = { categoria: 'c-cin' };
  const result = await rodar({ ...args, incluirDiagnosticos: true }, data, fontesProjecao);
  const { diagnosticos: itens, ...cinema } = linha(result, 'c-cin');
  const base = await rodar(args, data, fontesProjecao);
  assert.deepEqual({ ...result, rows: [cinema] }, base);
  assert.ok(itens.every(item => item.condicao && item.fonte && item.natureza && item.cobertura && item.motivo && item.referencias.length));
  const { excesso_observado, compromisso_futuro, estouro_projetado } = diagnosticos(result, 'c-cin');
  assert.deepEqual([excesso_observado.valor, excesso_observado.natureza], [500, 'observada']);
  assert.ok(excesso_observado.referencias.some(ref => ref.argumentos?.incluirEvidencias === true));
  assert.deepEqual([compromisso_futuro.valor, compromisso_futuro.natureza], [300.03, 'observada']);
  assert.deepEqual([estouro_projetado.valor, estouro_projetado.natureza, estouro_projetado.cobertura], [1100.06, 'projetada', 'completa']);

  const all = await rodar({ incluirDiagnosticos: true }, data, fontesProjecao);
  const zero = diagnosticos(all, 'c-zer');
  assert.equal(zero.excesso_observado.valor, 30);
  assert.equal(zero.orcamento_ausente, undefined);
  assert.equal(zero.categoria_sem_pilar.motivo, 'categoria_fora_dos_pilares');
  const ausente = diagnosticos(all, 'c-aus');
  assert.equal(ausente.orcamento_ausente.valor, null);
  assert.equal(ausente.excesso_observado, undefined);
  assert.deepEqual(data, antes);
  assert.deepEqual(projecaoAtual, projecaoAntes);
});

test('diagnóstico sinaliza projeção parcial mesmo com subtotal acima do orçamento', async () => {
  const fonte = { ...projecaoAtual, porCategoria: {
    'c-cin': { ...projecaoAtual.porCategoria['c-cin'], realizadoNoCorte: 140000 },
  } };
  const result = await rodar({ incluirDiagnosticos: true, incluirProjecao: true }, planoData(), {
    ...fontesProjecao, projecaoDesvios: async () => fonte,
  });
  const cinema = diagnosticos(result, 'c-cin');
  assert.equal(linha(result, 'c-cin').projecao.desvioProjetado, 800.03);
  assert.equal(cinema.estouro_projetado, undefined);
  assert.equal(cinema.compromisso_futuro.valor, 300.03);
  assert.ok(linha(result, 'c-cin').diagnosticos.some(item => item.codigo === 'cobertura_insuficiente'
    && item.fonte === 'projecao' && item.cobertura === 'parcial' && item.motivo === 'realizado_diverge_do_plano'));
});

test('concentração do gasto usa as categorias do universo, inclusive fora do filtro e da página', async () => {
  const opts = { incluirDiagnosticos: true, limit: 1 };
  const completa = await rodar({ incluirDiagnosticos: true }, planoData(), fontesProjecao);
  const primeira = await rodar(opts, planoData(), fontesProjecao);
  const segunda = await rodar({ ...opts, cursor: primeira.nextCursor }, planoData(), fontesProjecao);
  const terceira = await rodar({ ...opts, cursor: segunda.nextCursor }, planoData(), fontesProjecao);
  const filtrada = await rodar({ ...opts, categoria: 'c-alu' }, planoData(), fontesProjecao);
  const esperado = diagnosticos(completa, 'c-alu').concentracao_gasto;
  assert.equal(esperado.valor, 400000 / 595000 * 100);
  assert.equal(esperado.evidencia.baseCentavos, 595000);
  assert.deepEqual(esperado.referencias[0].argumentos, { mes: '2026-06' });
  assert.deepEqual(diagnosticos(terceira, 'c-alu').concentracao_gasto, esperado);
  assert.deepEqual(diagnosticos(filtrada, 'c-alu').concentracao_gasto, esperado);
  assert.equal(diagnosticos(completa, 'c-cin').concentracao_gasto, undefined);
  await assert.rejects(rodar({ limit: 1, cursor: primeira.nextCursor }), /invalid_cursor/);
});

test('diagnóstico trata zero normalizado e orçamento indisponível sem criar excesso', async () => {
  const opts = { incluirDiagnosticos: true };
  const semRegistro = await rodar(opts, planoData(), { ...fontesProjecao, orcamentosGravados: () => new Set() });
  assert.equal(diagnosticos(semRegistro, 'c-zer').orcamento_ausente.valor, null);
  assert.equal(diagnosticos(semRegistro, 'c-zer').excesso_observado, undefined);
  const semFonte = await rodar(opts, planoData(), { ...fontesProjecao, orcamentosGravados: () => null });
  assert.equal(diagnosticos(semFonte, 'c-zer').orcamento_ausente, undefined);
  assert.ok(linha(semFonte, 'c-zer').diagnosticos.some(item => item.motivo === 'orcamento_nao_verificavel'));
  const data = { ...planoData(), budgetSemantics: { mode: 'envelope', available: false } };
  const semSnapshot = diagnosticos(await rodar(opts, data, fontesProjecao), 'c-cin');
  assert.equal(semSnapshot.orcamento_ausente, undefined);
  assert.equal(semSnapshot.excesso_observado, undefined);
  const args = { agrupar: 'grupo' };
  assert.deepEqual(await rodar({ ...args, ...opts }), await rodar(args));
});

test('em mês fechado o excesso final é observado e não volta como previsão de estouro', async () => {
  const result = await rodar({ mes: '2026-05', incluirDiagnosticos: true },
    planoData({ regime: 'closed' }), fontesProjecao);
  const cinema = diagnosticos(result, 'c-cin');
  assert.equal(cinema.excesso_observado.valor, 500);
  assert.equal(cinema.estouro_projetado, undefined);
  assert.equal(cinema.compromisso_futuro, undefined);
});

test('a lacuna de evidências solicitadas conserva o excesso apurado pelo Plano', async () => {
  const data = planoData();
  data.lancamentosDoRealizado = [
    { lancamentoId: 't1', data: '2026-06-12', contaId: 'brl', conta: 'Conta', contribuicaoCentavos: 149999 },
  ];
  const result = await rodar({ categoria: 'c-cin', incluirDiagnosticos: true, incluirEvidencias: true }, data, fontesProjecao);
  assert.equal(diagnosticos(result, 'c-cin').excesso_observado.valor, 500);
  const lacuna = linha(result, 'c-cin').diagnosticos.find(item => item.fonte === 'evidencias');
  assert.deepEqual([lacuna.codigo, lacuna.cobertura, lacuna.motivo],
    ['cobertura_insuficiente', 'parcial', 'divergencia_com_realizado']);
  assert.equal(lacuna.evidencia.residualCentavos, 1);
});

test('compromissos apontam estouro projetado antes do excesso realizado', async () => {
  const fonte = { ...projecaoAtual, porCategoria: {
    'c-bar': { realizadoNoCorte: 40000, agendamentosPendentes: 15000, lancamentosFuturos: 10000,
      estimativaRestante: 0, projetadoCanonico: 65000, motivo: null },
  } };
  const result = await rodar({ categoria: 'c-bar', incluirDiagnosticos: true }, planoData(), {
    ...fontesProjecao, projecaoDesvios: async () => fonte,
  });
  const bar = diagnosticos(result, 'c-bar');
  assert.equal(bar.excesso_observado, undefined);
  assert.equal(bar.compromisso_futuro.valor, 250);
  assert.equal(bar.estouro_projetado.valor, 50);
});

function historicoFixture({ aberto = false, lacunas = false, volume = 0 } = {}) {
  const meses = [aberto ? '2026-06' : '2026-05', ...(aberto
    ? ['2026-05', '2026-04', '2026-03', '2025-06']
    : ['2026-04', '2026-03', '2026-02', '2025-05'])];
  const dados = new Map(meses.map((mes, i) => {
    const data = planoData({ regime: aberto && i === 0 ? 'current' : 'closed', mode: lacunas && i === 4 ? 'envelope' : 'tracking' });
    data.guiltFree.groups[0].categories[0] = cat('c-cin', i ? 'Nome antigo' : 'Cinema', 100, [105, 102, -2, 109, 97][i]);
    if (lacunas && i === 2) data.guiltFree.groups[0].categories.shift();
    data.other.groups[0].categories.push(...Array.from({ length: volume }, (_, n) => cat(`extra-${n}`, `Extra ${n}`, 100, 100 + n)));
    return [mes, data];
  }));
  const leituras = [];
  const registros = [];
  const fontes = {
    plano: async mes => { leituras.push(mes); return dados.get(mes); },
    valoresOrcamentosGravados: mes => { registros.push(mes); return new Map(lacunas && mes === meses[1] ? [] : [['c-zer', 0]]); },
  };
  return { meses, dados, leituras, registros, fontes };
}

test('comparação fechada usa IDs, estornos e desvios em centavos sem alterar o Plano', async () => {
  const { meses, dados, leituras, registros, fontes } = historicoFixture();
  const antes = structuredClone(dados);
  const args = { mes: meses[0], incluirComparacaoHistorica: true };
  const result = await rodar(args, undefined, fontes);
  assert.deepEqual(leituras.sort(), [...meses].sort());
  assert.deepEqual(registros.sort(), [...meses].sort());
  assert.deepEqual(result.comparacaoHistorica.janela, { inicio: '2026-02', fim: '2026-04' });
  const ref = linha(result, 'c-cin').comparacaoHistorica;
  assert.deepEqual([ref.mesAnterior.desvio, ref.mesAnterior.diferenca, ref.anoAnterior.desvio, ref.anoAnterior.diferenca],
    [0.02, 0.03, -0.03, 0.08]);
  assert.deepEqual(ref.trimestre.amostra, ['2026-04', '2026-03', '2026-02']);
  assert.deepEqual([ref.trimestre.media, ref.trimestre.mediana, ref.trimestre.diferencaMediana], [-91 / 300, 0.02, 0.03]);
  assert.equal(linha(result, 'c-zer').comparacaoHistorica.mesAnterior.orcado, 0);
  const { comparacaoHistorica: _historico, rows, ...base } = result;
  leituras.length = 0;
  registros.length = 0;
  assert.deepEqual({ ...base, rows: rows.map(({ comparacaoHistorica: _, ...row }) => row) },
    await rodar({ mes: meses[0] }, undefined, fontes));
  assert.deepEqual(leituras, [meses[0]]);
  assert.deepEqual(registros, []);
  assert.deepEqual(dados, antes);
});

test('mês aberto publica cortes e mantém diferenças ausentes, com motivos para lacunas históricas', async () => {
  const { fontes } = historicoFixture({ aberto: true, lacunas: true });
  const result = await rodar({ incluirComparacaoHistorica: true }, undefined, fontes);
  const ref = linha(result, 'c-cin').comparacaoHistorica;
  assert.deepEqual([ref.mesAnterior.corte, ref.mesAnterior.desvio, ref.mesAnterior.diferenca, ref.mesAnterior.motivoDiferenca],
    ['2026-05-31', 0.02, null, 'dias_equivalentes_indisponiveis']);
  assert.equal(result.comparacaoHistorica.corte, '2026-06-12');
  assert.equal(ref.trimestre.meses[1].motivo, 'categoria_ausente');
  assert.equal(ref.trimestre.media, null);
  assert.equal(ref.trimestre.motivo, 'amostra_incompleta');
  assert.equal(ref.anoAnterior.motivo, 'modo_incompativel');
  assert.equal(linha(result, 'c-zer').comparacaoHistorica.mesAnterior.motivo, 'orcamento_ausente');
  assert.equal(linha(result, 'c-zer').comparacaoHistorica.mesAnterior.desvio, null);
});

test('histórico paginado mantém ordem, totais e valida o cursor antes das leituras adicionais', async () => {
  const { meses, fontes, leituras } = historicoFixture({ volume: 120 });
  const args = { mes: meses[0], limit: 100, incluirComparacaoHistorica: true };
  const primeira = await rodar(args, undefined, fontes);
  assert.equal(primeira.rows.length, 100);
  assert.equal(leituras.length, 5);
  leituras.length = 0;
  await assert.rejects(rodar({ ...args, incluirComparacaoHistorica: false, cursor: primeira.nextCursor }, undefined, fontes), /invalid_cursor/);
  assert.deepEqual(leituras, [meses[0]]);
  leituras.length = 0;
  const segunda = await rodar({ ...args, cursor: primeira.nextCursor }, undefined, fontes);
  assert.equal(leituras.length, 5);
  assert.equal(segunda.rows.length, 26);
  assert.equal(new Set([...primeira.rows, ...segunda.rows].map(row => row.id)).size, 126);
  assert.deepEqual(segunda.totais, primeira.totais);
  assert.equal(segunda.nextCursor, undefined);
});

test('histórico aplica o filtro de grupo e indica falhas de leitura e de verificação de zero', async () => {
  const { meses, dados, fontes } = historicoFixture();
  dados.get(meses[1]).guiltFree.groups[0].id = 'outro-grupo';
  dados.delete(meses[2]);
  const args = { mes: meses[0], incluirComparacaoHistorica: true };
  const filtrado = await rodar({ ...args, grupo: 'g-laz' }, undefined, fontes);
  const ref = linha(filtrado, 'c-cin').comparacaoHistorica;
  assert.equal(ref.mesAnterior.motivo, 'categoria_fora_do_escopo');
  assert.equal(ref.trimestre.meses[1].motivo, 'fonte_historica_indisponivel');

  const semRegistros = await rodar({ ...args, categoria: 'c-zer' }, undefined,
    { ...fontes, valoresOrcamentosGravados: async () => null });
  const zero = linha(semRegistros, 'c-zer').comparacaoHistorica.mesAnterior;
  assert.deepEqual([zero.orcado, zero.realizado, zero.desvio, zero.motivo], [null, 30, null, 'orcamento_nao_verificavel']);
});

test('histórico recompõe zero omitido com registro e perímetro do mês de referência', async () => {
  const { meses, dados, fontes, registros } = historicoFixture();
  for (const data of dados.values()) data.budgetSemantics = { mode: 'envelope', available: true };
  const anterior = dados.get(meses[1]);
  anterior.other.groups[0].categories = [];
  anterior.zerosOmitidosEnvelope = [{ id: 'c-zer', grupoId: 'g-div', pilar: null }];
  const args = { mes: meses[0], incluirComparacaoHistorica: true, grupo: 'g-div' };
  const ref = (result, id = 'c-zer') => linha(result, id).comparacaoHistorica.mesAnterior;
  const result = await rodar(args, undefined, fontes);
  assert.deepEqual([ref(result).orcado, ref(result).realizado, ref(result).desvio], [0, 0, 0]);
  assert.equal(registros.filter(mes => mes === meses[1]).length, 1);
  assert.equal(ref(result, 'c-aus').motivo, 'categoria_ausente');

  const semRegistro = ref(await rodar(args, undefined, { ...fontes, valoresOrcamentosGravados: () => new Map() }));
  assert.deepEqual([semRegistro.orcado, semRegistro.realizado, semRegistro.desvio, semRegistro.motivo],
    [null, 0, null, 'orcamento_ausente']);
  const semFonte = ref(await rodar(args, undefined, { ...fontes, valoresOrcamentosGravados: () => null }));
  assert.deepEqual([semFonte.orcado, semFonte.realizado, semFonte.desvio, semFonte.motivo],
    [null, 0, null, 'orcamento_nao_verificavel']);

  anterior.zerosOmitidosEnvelope[0].grupoId = 'g-antigo';
  const foraDoEscopo = ref(await rodar(args, undefined, fontes));
  assert.deepEqual([foraDoEscopo.realizado, foraDoEscopo.motivo], [null, 'categoria_fora_do_escopo']);
});

test('histórico Envelope distingue tabela indisponível, ausência de registro e zero gravado na fonte real', async t => {
  const db = new (require('better-sqlite3'))(':memory:');
  t.after(() => db.close());
  t.mock.method(require('../actual/db.js'), 'withDb', read => read(db));
  const { orcamentosGravados, valoresOrcamentosGravados } = require('../daemon/ferramentas/fontes.js').fontesExtras();
  const { meses, dados, fontes } = historicoFixture();
  for (const data of dados.values()) data.budgetSemantics = { mode: 'envelope', available: true };
  dados.get(meses[0]).other.groups[0].categories[0] = cat('c-zer', 'Doações', 1000, 3000);
  const [mes, anterior] = meses;
  const args = { mes, incluirComparacaoHistorica: true, categoria: 'c-zer' };
  const ler = async () => linha(await rodar(args, undefined, { ...fontes, valoresOrcamentosGravados }), 'c-zer')
    .comparacaoHistorica.mesAnterior;
  const valores = ({ orcado, realizado, desvio, diferenca, motivo, motivoDiferenca }) =>
    [orcado, realizado, desvio, diferenca, motivo, motivoDiferenca];

  db.exec(`
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
    INSERT INTO reflect_budgets VALUES ('legado', 202604, 'c-zer', 0);
  `);
  assert.deepEqual(valores(await ler()), [0, 30, 30, -10, null, null]);
  db.exec(`
    CREATE TABLE preferences (id TEXT, value TEXT);
    INSERT INTO preferences VALUES ('budgetType', 'envelope');
    CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
  `);
  assert.deepEqual(valores(await ler()), [null, 30, null, null, 'orcamento_ausente', 'orcamento_ausente']);
  db.exec("INSERT INTO zero_budgets VALUES ('zero', 202604, 'c-zer', 0)");
  assert.deepEqual(valores(await ler()), [0, 30, 30, -10, null, null]);

  db.exec('DROP TABLE zero_budgets');
  assert.deepEqual(orcamentosGravados(anterior, 'envelope'), new Set());
  const { explicitBudgets } = require('../actual/orcamento-explicito.js');
  const explicit = explicitBudgets({ db, mode: 'envelope', month: 202604, unavailable: false,
    rows: [{ id: 'c-zer', allocated: 0 }], ids: { fixed: ['c-zer'], guiltFree: [], investment: [], savings: [], income: [] } });
  assert.deepEqual(explicit.fixed, { cents: null, motivo: 'sem_orcamento' });
  const projecao = await rodar({ mes: anterior, categoria: 'c-zer', incluirProjecao: true }, undefined,
    { ...fontes, orcamentosGravados });
  assert.equal(linha(projecao, 'c-zer').projecao.motivo, 'orcamento_ausente');
  assert.deepEqual(valores(await ler()), [null, 30, null, null, 'orcamento_nao_verificavel', 'orcamento_nao_verificavel']);
});

for (const [omitida, realizado] of [[false, 30], [true, 0]]) {
  test(`histórico sinaliza alocação alterada após o Plano ${omitida ? 'com categoria omitida' : 'com categoria presente'}`, async t => {
    const db = new (require('better-sqlite3'))(':memory:');
    t.after(() => db.close());
    t.mock.method(require('../actual/db.js'), 'withDb', read => read(db));
    const { meses, dados, fontes } = historicoFixture();
    const [mes, anterior, segundo, terceiro] = meses;
    for (const data of dados.values()) data.budgetSemantics = { mode: 'envelope', available: true };
    if (omitida) {
      dados.get(anterior).other.groups[0].categories.shift();
      dados.get(anterior).zerosOmitidosEnvelope = [{ id: 'c-zer', grupoId: 'g-div', pilar: null }];
    }
    db.exec(`
      CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
      CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
      INSERT INTO reflect_budgets VALUES ('tracking', 202604, 'c-zer', 500);
    `);
    const inserir = db.prepare('INSERT INTO zero_budgets VALUES (?, ?, ?, 0)');
    for (const periodo of meses) inserir.run(periodo, Number(periodo.replace('-', '')), 'c-zer');
    db.exec("INSERT INTO zero_budgets VALUES ('outra-categoria', 202604, 'c-aus', 500)");
    const alterar = db.prepare('UPDATE zero_budgets SET amount = ? WHERE id = ?');
    let alterarAposPlano = false;
    const { valoresOrcamentosGravados } = require('../daemon/ferramentas/fontes.js').fontesExtras();
    const sources = {
      valoresOrcamentosGravados,
      plano: async periodo => {
        const plano = await fontes.plano(periodo);
        if (alterarAposPlano && periodo === anterior) alterar.run(500, anterior);
        return plano;
      },
    };
    const args = { mes, incluirComparacaoHistorica: true, limit: 1 };
    const primeira = await rodar(args, undefined, sources);
    assert.equal(primeira.rows[0].id, 'c-zer');
    const historico = primeira.rows[0].comparacaoHistorica;
    assert.equal(historico.mesAnterior.orcado, 0);
    assert.deepEqual(historico.trimestre.amostra, [anterior, segundo, terceiro]);

    alterarAposPlano = true;
    const divergente = await rodar(args, undefined, sources);
    const { mesAnterior, trimestre } = divergente.rows[0].comparacaoHistorica;
    assert.deepEqual(mesAnterior, {
      mes: anterior, corte: '2026-04-30', modo: 'envelope', orcado: null, realizado, desvio: null,
      motivo: 'orcamento_inconsistente', diferenca: null, motivoDiferenca: 'orcamento_inconsistente',
    });
    assert.deepEqual(trimestre.amostra, [segundo, terceiro]);
    assert.deepEqual([trimestre.meses[0].motivo, trimestre.media, trimestre.mediana, trimestre.diferencaMedia,
      trimestre.diferencaMediana], ['orcamento_inconsistente', null, null, null, null]);
    alterar.run(0, anterior);
    const segunda = await rodar({ ...args, cursor: primeira.nextCursor }, undefined, sources);
    assert.notEqual(segunda.rows[0].id, primeira.rows[0].id);
    assert.deepEqual(segunda.totais, primeira.totais);
    assert.equal(segunda.aviso.code, 'dados_alterados');
  });
}

for (const { caso, orcado, realizado } of [
  { caso: 'presente', orcado: 0, realizado: 30 },
  { caso: 'omitida', orcado: 0, realizado: 0 },
  { caso: 'com orçamento positivo', orcado: 5, realizado: 30 },
]) {
  test(`histórico detecta alocações conflitantes em categoria ${caso} nas duas ordens`, async t => {
    const db = new (require('better-sqlite3'))(':memory:');
    t.after(() => db.close());
    t.mock.method(require('../actual/db.js'), 'withDb', read => read(db));
    db.exec(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures/actual-schema.sql'), 'utf8'));
    const { valoresOrcamentosGravados } = require('../daemon/ferramentas/fontes.js').fontesExtras();
    const { meses, dados, fontes } = historicoFixture();
    const [mes, anterior, segundo, terceiro] = meses;
    for (const data of dados.values()) {
      data.budgetSemantics = { mode: 'envelope', available: true };
      data.other.groups[0].categories[0].budgeted = orcado * 100;
    }
    const referencia = dados.get(anterior);
    if (caso === 'omitida') {
      referencia.other.groups[0].categories.shift();
      referencia.zerosOmitidosEnvelope = [{ id: 'c-zer', grupoId: 'g-div', pilar: null }];
    }
    const inserir = db.prepare('INSERT INTO zero_budgets (id, month, category, amount) VALUES (?, ?, ?, ?)');
    for (const periodo of meses) {
      inserir.run(periodo, Number(periodo.replace('-', '')), 'c-zer', orcado * 100);
    }
    const args = { mes, categoria: 'c-zer', incluirComparacaoHistorica: true };
    const ler = async () => linha(await rodar(args, undefined, { ...fontes, valoresOrcamentosGravados }), 'c-zer')
      .comparacaoHistorica;
    inserir.run('duplicata', 202604, 'c-zer', orcado * 100);
    const concordante = await ler();
    assert.equal(concordante.mesAnterior.orcado, orcado);
    assert.deepEqual(concordante.trimestre.amostra, [anterior, segundo, terceiro]);

    const alterar = db.prepare('UPDATE zero_budgets SET amount = ? WHERE id = ?');
    for (const [primeiro, ultimo] of [[500, 0], [0, 500]]) {
      alterar.run(primeiro, anterior);
      alterar.run(ultimo, 'duplicata');
      const { mesAnterior, trimestre } = await ler();
      assert.deepEqual(mesAnterior, {
        mes: anterior, corte: '2026-04-30', modo: 'envelope', orcado: null, realizado, desvio: null,
        motivo: 'orcamento_inconsistente', diferenca: null, motivoDiferenca: 'orcamento_inconsistente',
      });
      assert.deepEqual(trimestre.amostra, [segundo, terceiro]);
      assert.deepEqual([trimestre.motivo, trimestre.media, trimestre.mediana, trimestre.diferencaMedia,
        trimestre.diferencaMediana], ['amostra_incompleta', null, null, null, null]);
    }
  });
}

test('histórico anterior ao Envelope conserva realizado canônico sem diferença', async () => {
  const { meses, dados, fontes } = historicoFixture();
  for (const data of dados.values()) data.budgetSemantics = { mode: 'envelope', available: true };
  const anterior = dados.get(meses[1]);
  anterior.budgetSemantics.beforeEnvelopeStart = true;
  anterior.guiltFree.groups[0].categories[0] = { ...cat('c-cin', 'Cinema', 0, -102), spent: 0 };
  const result = await rodar({ mes: meses[0], incluirComparacaoHistorica: true }, undefined, fontes);
  const { mesAnterior, trimestre } = linha(result, 'c-cin').comparacaoHistorica;
  assert.deepEqual([mesAnterior.orcado, mesAnterior.realizado, mesAnterior.desvio, mesAnterior.diferenca],
    [null, -1.02, null, null]);
  assert.equal(mesAnterior.motivoDiferenca, 'snapshot_indisponivel');
  assert.equal(trimestre.meses[0].realizado, -1.02);
  assert.equal(trimestre.media, null);
});

test('histórico pré-Envelope conserva zero omitido pelo ID e respeita o perímetro da referência', async () => {
  const { meses, dados, fontes, registros } = historicoFixture();
  for (const data of dados.values()) data.budgetSemantics = { mode: 'envelope', available: true };
  const anterior = dados.get(meses[1]);
  anterior.budgetSemantics.beforeEnvelopeStart = true;
  anterior.other.groups[0].categories = [];
  anterior.zerosOmitidosEnvelope = [{ id: 'c-zer', grupoId: 'g-antigo', pilar: 'fixos' }];
  dados.delete(meses[2]);
  dados.get(meses[4]).budgetSemantics = { mode: 'tracking', available: true };
  const args = { mes: meses[0], incluirComparacaoHistorica: true };
  const result = await rodar(args, undefined, fontes);
  const { mesAnterior, trimestre, anoAnterior } = linha(result, 'c-zer').comparacaoHistorica;
  assert.deepEqual(mesAnterior, {
    mes: meses[1], corte: '2026-04-30', modo: 'envelope', orcado: null, realizado: 0, desvio: null,
    motivo: 'snapshot_indisponivel', diferenca: null, motivoDiferenca: 'snapshot_indisponivel',
  });
  assert.ok(!registros.includes(meses[1]));
  assert.deepEqual(trimestre.amostra, [meses[3]]);
  assert.deepEqual([trimestre.meses[0].realizado, trimestre.media, trimestre.mediana,
    trimestre.diferencaMedia, trimestre.diferencaMediana, trimestre.motivo], [0, null, null, null, null, 'amostra_incompleta']);
  assert.deepEqual([trimestre.meses[1].realizado, trimestre.meses[1].motivo], [null, 'fonte_historica_indisponivel']);
  assert.deepEqual([anoAnterior.realizado, anoAnterior.motivo], [null, 'modo_incompativel']);
  assert.equal(linha(result, 'c-aus').comparacaoHistorica.mesAnterior.realizado, null);

  for (const filtro of [{ grupo: 'g-div' }, { pilar: 'sem_pilar' }]) {
    const filtrado = await rodar({ ...args, ...filtro }, undefined, fontes);
    const ref = linha(filtrado, 'c-zer').comparacaoHistorica.mesAnterior;
    assert.deepEqual([ref.realizado, ref.motivo], [null, 'categoria_fora_do_escopo']);
  }
});

test('cursor acusa mudança em referência de categoria entregue em outra página', async () => {
  const { meses, dados, fontes } = historicoFixture();
  const args = { mes: meses[0], incluirComparacaoHistorica: true, limit: 1 };
  const primeira = await rodar(args, undefined, fontes);
  assert.equal(primeira.rows[0].id, 'c-zer');
  const proxima = { ...args, cursor: primeira.nextCursor };
  assert.equal((await rodar(proxima, undefined, fontes)).aviso, undefined);
  dados.get(meses[1]).other.groups[0].categories[0].realized += 100;
  const segunda = await rodar(proxima, undefined, fontes);
  assert.notEqual(segunda.rows[0].id, primeira.rows[0].id);
  assert.equal(segunda.aviso.code, 'dados_alterados');
});

test('cursor acusa mudança só no corte do mês aberto quando o histórico está ativo', async () => {
  const { fontes } = historicoFixture({ aberto: true });
  let hoje = '2026-06-12';
  const sources = { ...fontes, today: () => hoje };
  for (const incluirComparacaoHistorica of [true, false]) {
    hoje = '2026-06-12';
    const args = { mes: '2026-06', incluirComparacaoHistorica, limit: 1 };
    const primeira = await rodar(args, undefined, sources);
    const proxima = { ...args, cursor: primeira.nextCursor };
    const antes = await rodar(proxima, undefined, sources);
    assert.equal(antes.aviso, undefined);

    hoje = '2026-06-13';
    const depois = await rodar(proxima, undefined, sources);
    assert.equal(depois.dataCorte, hoje);
    assert.deepEqual(depois.rows, antes.rows);
    assert.equal(depois.aviso?.code, incluirComparacaoHistorica ? 'dados_alterados' : undefined);
  }
});
