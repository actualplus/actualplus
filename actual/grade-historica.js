'use strict';
// @ts-check
/**
 * grade-historica.js — pivô do realizado para a grade "Realizado mês a mês" da
 * página Relatórios.
 *
 * **A fonte é `fetchMonthlySpendingReport`, e essa é a decisão central.** É o
 * MESMO relatório que `fetchHistorico` já consome para montar os oito cards da
 * seção Histórico — que hoje descarta o nível de categoria em `_summarizeMonth`.
 * Ler daqui faz a grade reconciliar por construção com Rigidez, Taxa de
 * poupança e Orçado vs Realizado ao lado dela: não há teste de paridade a
 * escrever porque não há segunda fonte.
 *
 * A alternativa recusada era `histActual` + `_bucketOf` (actual/forecast.js),
 * que espelharia literalmente a classificação da Projeção — mas num perímetro
 * OUTRO (`SAFE_TXN` + `_brlAccountSql` + exclusão de Xfers com exceção nomeada,
 * contra o `bucketById` de `resolveClassification`). A grade mostraria "Custos
 * Fixos" divergindo do card Rigidez logo abaixo, sem nada na tela dizendo qual
 * vale.
 *
 * Função PURA: recebe os relatórios já buscados. Quem abre o banco é
 * `fetchHistoricoCompleto` (actual/historico.js).
 */

const { sortByLabel } = require('../web/transacoes-model.js');
const {
  receitaDoMes, fontesDaFolha, gruposDeDescontos, investimentoDoMes, linhaDeInvestimentos,
  partesDeTransferencias,
} = require('./grade-folha.js');

/** Ordem canônica dos buckets Ramit — espelha FC_BUCKET_ORDER de forecast.js. */
const BUCKET_ORDER = ['fixos', 'guilt', 'res', 'inv', 'outros'];

/** @typedef {{cat: string, values: Array<number|null>}} GradeCategory */
/** @typedef {Map<string, {grp: string, categories: Map<string, GradeCategory>}>} GradeGroups */

/** Rótulos podem mudar ou se repetir. Snapshots sem ID conservam o agrupamento por nome.
 * @param {GradeGroups} groups @param {{id?: string, group: string}} group */
function _expenseGroup(groups, group) {
  const groupKey = group.id ? 'id:' + group.id : 'name:' + group.group;
  let found = groups.get(groupKey);
  if (!found) {
    found = { grp: group.group, categories: new Map() };
    groups.set(groupKey, found);
  }
  found.grp = group.group;
  return found.categories;
}

/** @param {Map<string, GradeCategory>} categories
 * @param {{id?: string, name: string}} category @param {number} length */
function _expenseCells(categories, category, length) {
  const categoryKey = category.id ? 'id:' + category.id : 'name:' + category.name;
  let row = categories.get(categoryKey);
  if (!row) {
    row = { cat: category.name, values: Array.from({ length }, () => null) };
    categories.set(categoryKey, row);
  }
  row.cat = category.name;
  return row.values;
}

/** Junta as folhas à identidade de Outros na janela inteira, inclusive quando
 * o grupo não veio em algum mês. Entre homônimos, prioriza a menor chave.
 * @param {GradeGroups} groups
 * @param {(pick: (report: any) => number) => Array<number|null>} serie */
function _comOutros(groups, serie) {
  // ap-lint-disable-next-line por-nome -- "Outros" é nome reservado do grupo sintético, sem id; acha o grupo real para receber as linhas sintéticas
  const real = [...groups.keys()].filter(key => groups.get(key)?.grp === 'Outros').sort()[0];
  const group = groups.get(real) ?? { grp: 'Outros', categories: new Map() };
  groups.set(real ?? 'synthetic:outros', group);
  // As folhas completam expenses.total e têm chaves reservadas mesmo quando
  // uma categoria do orçamento tem o mesmo nome.
  group.categories.set('synthetic:hidden', { cat: 'Gasto oculto',
    values: serie(r => r.hiddenExpenses || 0) });
  group.categories.set('synthetic:uncategorized', { cat: 'Sem categoria',
    values: serie(r => r.expenses?.uncategorized ?? r.unplanned?.uncategorized?.total ?? 0) });
}

/**
 * Um bucket de despesa: grupos → categorias com alguma célula diferente de zero,
 * e as somas por coluna. A grade é lista de consulta (onde está a conta de
 * luz?): grupos e categorias saem em ordem alfabética, não na de chegada do
 * relatório (que é por gasto e muda de mês para mês).
 * @param {string} key @param {GradeGroups} mapa
 * @param {(series: Array<Array<number|null>>) => Array<number|null>} somaSeries
 */
function _bucketDespesa(key, mapa, somaSeries) {
  const groups = sortByLabel([...mapa].map(([groupKey, { grp, categories }]) => {
    const catList = sortByLabel([...categories.values()]
      .map(({ cat, values }) => ({ cat, origin: 'transaction', values }))
      .filter(c => c.values.some(v => v != null && v !== 0)), c => c.cat);
    return { key: groupKey, grp, origin: 'transaction', values: somaSeries(catList.map(c => c.values)), cats: catList };
  }).filter(g => g.cats.length > 0), g => g.grp);
  return { key, origin: 'transaction', values: somaSeries(groups.map(g => g.values)), groups };
}

/** Fixos com o grupo dos descontos da folha, que o relatório já soma no total.
 * @param {any} bucket @param {(pick: (report: any) => number) => Array<number|null>} serie
 * @param {(series: Array<Array<number|null>>) => Array<number|null>} somaSeries */
function _comDescontos(bucket, serie, somaSeries) {
  if (bucket.key !== 'fixos') return bucket;
  const groups = [...bucket.groups, ...gruposDeDescontos(serie)];
  return { ...bucket, groups, values: somaSeries(groups.map(g => g.values)) };
}

/**
 * Um mês tem dado? Relatório ausente é falha de busca; relatório todo zerado é
 * mês anterior ao início do orçamento. Os dois viram `—`, nunca `0`: zero
 * afirmaria "não gastou nada", e a diferença entre as duas coisas é o que
 * "até onde houver dado" pede.
 *
 * A variação de caixa MEDIDA também é dado: um mês só com empréstimo,
 * amortização ou outra transferência não tem receita nem despesa, mas o caixa
 * mudou e a linha Outras transferências precisa desse mês. Sem medição
 * (`cashChange` null) ou com variação zero, o relatório decide sozinho.
 *
 * Cada sinal é testado INDEPENDENTE, nunca somado. Uma soma deixa fluxos
 * opostos se cancelarem: um aporte de R$500 e um resgate de R$500 no mesmo
 * mês somam zero e apagariam as duas células reais; o mesmo vale para
 * `expenses.total`, que soma `fixos.spent`/`guiltFree.spent`/`other.spent` —
 * e cada um pode ser negativo num mês de reembolso líquido (regra de sinal
 * deste módulo). `_temOrcamento`, logo abaixo, já testava cada campo com OR
 * separado; esta função só precisava seguir a mesma forma.
 * @param {any} report
 * @param {number|null} [cashChange] variação medida do caixa no mês, centavos
 * @returns {boolean}
 */
function _temDado(report, cashChange) {
  if (typeof cashChange === 'number' && cashChange !== 0) return true;
  if (!report) return false;
  const sinais = [
    report.income?.effective,
    receitaDoMes(report),
    report.income?.budgeted,
    report.fixos?.spent,
    report.fixos?.budgeted,
    report.guiltFree?.spent,
    report.guiltFree?.budgeted,
    report.other?.spent,
    report.other?.budgeted,
    report.hiddenExpenses,
    report.expenses?.uncategorized,
    report.unplanned?.uncategorized?.total,
    investimentoDoMes(report),
    report.investimento?.budgeted,
    report.reserva?.spent,
    report.reserva?.budgeted,
  ];
  if (sinais.some(v => (v || 0) !== 0)) return true;
  // No Envelope, uma competência pode ter apenas capacidade alocada/carregada
  // (sem gasto ainda). Isso é dado real do snapshot, não um mês zerado. Só
  // usamos esses campos quando o snapshot está disponível: mês sem snapshot
  // continua indisponível e nunca vira zero por inferência.
  if (_isEnvelopeReport(report) && report.budgetSemantics.available === true) {
    return ['fixos', 'guiltFree', 'other'].some(key =>
      ['allocated', 'carriedIn', 'capacity', 'available'].some(field =>
        (report[key]?.[field] || 0) !== 0));
  }
  return false;
}

/**
 * Cobertura de orçamento do mês. Todos os `budgeted` zerados não é "orçou
 * zero": é "não orçou". Mesma armadilha que `budgetCoverage` fecha em
 * `shapeForecastForWeb`.
 *
 * **É um conceito de Tracking, e só dele.** Em Envelope `budgeted` é a alocação
 * do mês, e a receita não tem alocação nenhuma (`allocated` é `null`): a conta
 * `receita orçada − despesa orçada` compararia zero contra a soma das
 * alocações e sairia fortemente negativa, como se o mês tivesse sido planejado
 * no vermelho. A verdade do Envelope viaja nas linhas de financiamento
 * (`_envelopeTotal`), que têm o próprio tratamento de ausência.
 * @param {any} report
 * @returns {boolean}
 */
function _temOrcamento(report) {
  if (!report || _isEnvelopeReport(report)) return false;
  return (report.income?.budgeted || 0) !== 0
    || (report.fixos?.budgeted || 0) !== 0
    || (report.guiltFree?.budgeted || 0) !== 0
    || (report.other?.budgeted || 0) !== 0
    || (report.investimento?.budgeted || 0) !== 0
    || (report.reserva?.budgeted || 0) !== 0;
}

/**
 * Preenche `null` com `0` nos meses VIVOS E COM RELATÓRIO de uma série. Mês
 * sem dado (`!vivo[i]`) ou com o relatório ausente (`report` null) continua
 * `null` — não há o que preencher, e a segunda condição é a que impede um mês
 * só de caixa medido de afirmar "categoria sem movimento". Categoria (ou fonte
 * de receita) ausente num mês LIDO é um zero real: ela existe, só não teve
 * movimento naquele mês, e `null` ali mentiria "não havia dado ainda".
 *
 * Extraída depois que as duas cópias quase-idênticas dessa lógica (fontes de
 * receita e células de despesa) divergiram: a de receita fazia o backfill, a
 * de despesa não — e uma categoria presente num mês e ausente no seguinte
 * saía como `null` (em vez de `0`) num mês que tinha dado de sobra.
 * @param {Array<number|null>} values @param {boolean[]} lido
 */
function _backfillLive(values, lido) {
  for (let i = 0; i < values.length; i++) {
    if (values[i] == null && lido[i]) values[i] = 0;
  }
}

/** @param {any} report @returns {boolean} */
function _isEnvelopeReport(report) {
  return report?.budgetSemantics?.mode === 'envelope';
}

/**
 * Aggregate the funding fields already normalized by insights.js. A missing
 * snapshot stays null; zero is valid only after an available snapshot was
 * read. The grade consumes the same snapshot semantics as the cards beside it.
 * @param {any} report
 * @param {'allocated'|'carriedIn'|'capacity'|'available'} field
 * @returns {number|null}
 */
function _envelopeTotal(report, field) {
  if (!_isEnvelopeReport(report) || report.budgetSemantics.available !== true) return null;
  return ['fixos', 'guiltFree', 'other'].reduce(
    (sum, key) => sum + (report[key]?.[field] ?? 0), 0,
  );
}

/**
 * Linhas de fechamento de fluxo de UM mês da grade (Receita, totais, Não
 * alocado, Outras transferências e, no Envelope, o financiamento). Mês sem dado
 * ou sem relatório sai com todo campo `null`: a variação de caixa medida
 * mantém o mês na série, mas NADA derivado do relatório é conhecido — zerar
 * receita/despesa e jogar o caixa inteiro em Outras transferências inventaria
 * valores que o relatório não entregou.
 * @param {{month: string, label: string, report: any, cashChange?: number|null}} m
 * @param {boolean} vivo @param {boolean} envelope
 */
function _fluxoDoMes(m, vivo, envelope) {
  if (!vivo || !m.report) {
    return { month: m.month, label: m.label, receita: null, despesa: null,
             aportes: null, destinado: null, saldo: null, saldoOrcado: null,
             transferencias: null,
             ...(envelope ? { fundingAllocated: null, fundingCarryIn: null,
               fundingCapacity: null, fundingBalance: null } : {}) };
  }
  const r = m.report;
  const receita = receitaDoMes(r);
  const despesa = r.expenses?.total || 0;
  const aportes = investimentoDoMes(r) + (r.reserva?.spent || 0);
  const destinado = despesa + aportes;
  const orcadoDespesa = (r.fixos?.budgeted || 0) + (r.guiltFree?.budgeted || 0)
    + (r.other?.budgeted || 0) + (r.investimento?.budgeted || 0)
    + (r.reserva?.budgeted || 0);
  const saldo = receita - destinado;
  const fluxo = {
    month: m.month,
    label: m.label,
    receita,
    despesa,
    aportes,
    destinado,
    saldo,
    // Resíduo do caixa medido: empréstimo, amortização e o que mais mudou o
    // saldo sem ser receita, despesa nem aporte. Sem medição, `null`.
    transferencias: m.cashChange == null ? null : m.cashChange - saldo,
    saldoOrcado: _temOrcamento(r) ? (r.income?.budgeted || 0) - orcadoDespesa : null,
  };
  if (envelope) Object.assign(fluxo, {
    fundingAllocated: _envelopeTotal(r, 'allocated'),
    fundingCarryIn: _envelopeTotal(r, 'carriedIn'),
    fundingCapacity: _envelopeTotal(r, 'capacity'),
    fundingBalance: _envelopeTotal(r, 'available'),
  });
  return fluxo;
}

/**
 * Constrói a grade a partir dos relatórios mensais.
 * @param {Array<{month: string, label: string, report: any, cashChange?: number|null}>} monthReports
 *   `cashChange`: variação do caixa no mês (centavos), no perímetro da linha
 *   Caixa no fechamento — dela sai a linha Outras transferências.
 * @returns {object}
 */
function buildHistoricalGrade(monthReports) {
  const meses = monthReports || [];
  const n = meses.length;
  const vivo = meses.map(m => _temDado(m.report, m.cashChange));
  // Mês vivo só por caixa medido continua na série, mas o relatório não foi
  // lido: suas células são desconhecidas (`null`), nunca zero. É a diferença
  // entre "não havia dado ainda" e "não deu para ler o dado deste mês".
  const lido = meses.map((m, i) => vivo[i] && !!m.report);
  const modes = meses.map(m => m.report?.budgetSemantics?.mode).filter(Boolean);
  // Um histórico legado pode ser combinado com um contexto novo durante uma
  // troca de modo. Só exibimos as colunas Envelope quando TODOS os relatórios
  // semanticamente marcados pertencem ao Envelope; assim Tracking preservado
  // não é reinterpretado como financiamento por uma única célula.
  const envelope = modes.length > 0 && modes.every(mode => mode === 'envelope');

  /** Série por mês, com `null` em mês sem dado ou sem relatório lido.
   * @param {(report: any) => number} pick @returns {Array<number|null>} */
  const serie = (pick) => meses.map((m, i) => (lido[i] ? pick(m.report) : null));

  // ── Receita e suas fontes ──────────────────────────────────────────────────
  // A fonte ausente num mês COM dado vale 0 (a categoria existe, não recebeu),
  // não null — null é reservado para "não havia orçamento ainda".
  // Por id: homônimas em grupos diferentes são categorias diferentes.
  const porCategoria = new Map();
  const fonte = (id, cat) => {
    if (!porCategoria.has(id)) {
      porCategoria.set(id, { cat, values: Array.from({ length: n }, () => null) });
    }
    return porCategoria.get(id);
  };
  meses.forEach((m, i) => {
    if (!vivo[i] || !m.report) return;
    for (const c of m.report.income?.categories || []) {
      fonte(c.id ?? c.name, c.name).values[i] = c.received || 0;
    }
  });
  const folha = fontesDaFolha(serie);
  // O crédito absorvido por uma linha do holerite sai da categoria em que entrou.
  for (const [id, { cat, values: absorvido }] of folha.absorvidos) {
    const linha = fonte(id, cat);
    linha.values = absorvido.map((v, i) => v == null
      ? linha.values[i] : (linha.values[i] ?? 0) - v);
  }
  for (const { values } of porCategoria.values()) _backfillLive(values, lido);
  const incomeSources = [...sortByLabel([...porCategoria.values()]
    .map(({ cat, values }) => ({ cat, origin: 'transaction', values }))
    .filter(s => s.values.some(v => v != null && v !== 0)), s => s.cat), ...folha.fontes];

  // ── Buckets de despesa operacional ─────────────────────────────────────────
  /** @type {Record<string, GradeGroups>} */
  const porBucket = { fixos: new Map(), guilt: new Map(), outros: new Map() };
  const zonaDe = { fixos: 'fixos', guilt: 'guiltFree', outros: 'other' };

  meses.forEach((m, i) => {
    if (!vivo[i] || !m.report) return;
    for (const key of ['fixos', 'guilt', 'outros']) {
      const zona = m.report[zonaDe[key]] || {};
      for (const g of zona.groups || []) {
        const categories = _expenseGroup(porBucket[key], g);
        for (const c of g.categories || []) {
          _expenseCells(categories, c, n)[i] = c.realized ?? c.spent ?? 0;
        }
      }
    }
  });
  _comOutros(porBucket.outros, serie);

  // Mesmo backfill das fontes de receita: categoria que não aparece no
  // relatório de um mês vivo (bgt=0 e spent=0 naquele mês — rotina para
  // categoria pouco usada) precisa virar 0 ali, não ficar `null`.
  for (const mapa of Object.values(porBucket)) {
    for (const { categories } of mapa.values()) {
      for (const { values } of categories.values()) _backfillLive(values, lido);
    }
  }

  /** Soma alinhada por coluna, preservando `null`.
   * @param {Array<Array<number|null>>} series @returns {Array<number|null>} */
  const somaSeries = (series) => meses.map((_, i) => {
    if (!lido[i]) return null;
    return series.reduce((s, arr) => s + (arr[i] || 0), 0);
  });

  const bucketsDespesa = ['fixos', 'guilt', 'outros']
    .map(key => _comDescontos(_bucketDespesa(key, porBucket[key], somaSeries), serie, somaSeries));

  // ── Investimentos e Reserva ────────────────────────────────────────────────
  // Nesta fonte são FLUXO DE CONTA (`netContribution`), não categoria — e é o
  // número que o Big-4, o Plano e a folga diária já usam. Sem grupos por
  // categoria (exigiria a segunda fonte que este módulo recusa): Investimentos
  // só separa o aporte lançado do descontado na folha.
  const bucketsAporte = [
    linhaDeInvestimentos(serie),
    { key: 'res', origin: 'transaction', values: serie(r => r.reserva?.spent || 0), groups: [] },
  ];

  const buckets = BUCKET_ORDER
    .map(key => bucketsDespesa.concat(bucketsAporte).find(b => b.key === key))
    .filter(b => b && (b.groups?.length || b.cats?.length || b.values.some(v => v != null && v !== 0)));

  // ── Linhas de fechamento de fluxo ──────────────────────────────────────────
  const months = meses.map((m, i) => _fluxoDoMes(m, vivo[i], envelope));

  const label = n === 0 ? ''
    : n === 1 ? meses[0].label
      : `${meses[0].label}–${meses[n - 1].label}`;

  const transfers = partesDeTransferencias(serie, months.map(m => m.transferencias));

  return {
    label, months, incomeSources, buckets,
    ...(transfers ? { transfers } : {}),
    ...(envelope ? { budgetMode: 'envelope' } : {}),
  };
}

module.exports = { buildHistoricalGrade, BUCKET_ORDER, temDadoReport: _temDado };
