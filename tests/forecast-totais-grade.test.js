'use strict';
require('./_setup');

// Totais que a grade da Projeção mostra, por base, com categoria desligada e com
// cenário: os números da página, lidos do que ela entrega para desenhar.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadForecastFromContext, pageContext } = require('./_forecast-page.js');
const { payload, CORTE_CINEMA } = require('./_forecast-totais-payload.js');

/** Renderiza a grade na base pedida e devolve o cenário e as linhas por rótulo. */
function grade({ base, off = [], ops = [], data = payload() }) {
  const context = pageContext();
  let rows = /** @type {Array<{label: string, cells: number[], children?: Array<{label: string}>}>} */ ([]);
  context.gradeTable = received => { rows = received.rows; return ''; };
  context.gradeAllocHtml = () => '';
  const page = loadForecastFromContext(context);
  const host = { innerHTML: '' };
  page.setRenderRefs({ grade: host });
  page.setBase(base);
  page.disable(off);
  page.setOps(ops);
  const view = page._cenarioView(data);
  const cen = page._scenario(view);
  page._renderGrade(view, cen);
  const label = key => context.Locale.t(`forecast:grade.${key}`);
  const cells = key => {
    const row = rows.find(r => r.label === label(key));
    return row ? Array.from(row.cells) : null;
  };
  return {
    totais: {
      saldoFimAno: cen.saldoFimAno, saldo12m: cen.saldo12m, result12m: cen.result12m,
      despesaTotal: cen.despesaTotal, receitaTotal: cen.receitaTotal,
    },
    linhas: {
      receita: cells('income'), despesas: cells('totalExpenses'), aportes: cells('contributions'),
      naoAlocado: cells('notAllocated'), caixa: cells('cashClosing'),
    },
    cells,
    rows,
    html: host.innerHTML,
    monthTotals: [cen.grade.receita, cen.grade.despesa, cen.grade.saldo, cen.grade.acumulado],
  };
}

/** @type {Array<[string, any, any]>} */
const CASOS = [
  ['Projetado', { base: 'proj' }, {
    totais: [1300000, 1980000, 1950000, 1250000, 3200000],
    receita: [1000000, 1000000, 1200000], despesas: [410000, 410000, 430000],
    naoAlocado: [500000, 500000, 680000], caixa: [1000000, 1300000, 1980000],
  }],
  ['Orçado', { base: 'orc' }, {
    totais: [1100000, 1500000, 1470000, 1230000, 2700000],
    receita: [900000, 900000, 900000], despesas: [410000, 410000, 410000],
    naoAlocado: [400000, 400000, 400000], caixa: [900000, 1100000, 1500000],
  }],
  ['Projetado com categoria desligada', { base: 'proj', off: ['cinema'] }, {
    totais: [1510000, 2310000, 2280000, 920000, 3200000],
    receita: [1000000, 1000000, 1200000], despesas: [310000, 300000, 310000],
    naoAlocado: [600000, 610000, 800000], caixa: [1100000, 1510000, 2310000],
  }],
  ['Orçado com categoria desligada', { base: 'orc', off: ['cinema'] }, {
    totais: [1260000, 1740000, 1710000, 990000, 2700000],
    receita: [900000, 900000, 900000], despesas: [330000, 330000, 330000],
    naoAlocado: [480000, 480000, 480000], caixa: [980000, 1260000, 1740000],
  }],
  ['Projetado com cenário', { base: 'proj', ops: [CORTE_CINEMA] }, {
    totais: [1330000, 2040000, 2010000, 1190000, 3200000],
    receita: [1000000, 1000000, 1200000], despesas: [410000, 380000, 400000],
    naoAlocado: [500000, 530000, 710000], caixa: [1000000, 1330000, 2040000],
  }],
  ['Orçado com cenário', { base: 'orc', ops: [CORTE_CINEMA] }, {
    totais: [1130000, 1560000, 1530000, 1170000, 2700000],
    receita: [900000, 900000, 900000], despesas: [410000, 380000, 380000],
    naoAlocado: [400000, 430000, 430000], caixa: [900000, 1130000, 1560000],
  }],
];

for (const [nome, estado, esperado] of CASOS) {
  test(`grade da Projeção: ${nome}`, () => {
    const { totais, linhas } = grade(estado);
    assert.deepEqual(Object.values(totais), esperado.totais);
    assert.deepEqual(linhas, {
      receita: esperado.receita, despesas: esperado.despesas,
      aportes: [90000, 90000, 90000],
      naoAlocado: esperado.naoAlocado, caixa: esperado.caixa,
    });
  });
}

test('grade da Projeção: mês sem orçamento fica lacuna no Orçado', () => {
  const data = payload();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null;
  const { totais, linhas } = grade({ base: 'orc', data });
  assert.deepEqual(Object.values(totais), [null, null, null, null, null]);
  assert.deepEqual(linhas, {
    receita: [900000, null, 900000], despesas: [410000, null, 410000],
    aportes: [90000, null, 90000], naoAlocado: [400000, null, 400000],
    caixa: [900000, null, null],
  });
});

test('grade da Projeção: no Envelope o gap é despesa projetada menos capacidade', () => {
  const data = payload();
  data.budgetMode = 'envelope';
  data.months.forEach((month, i) => { month.fundedExpenses = [400000, null, 500000][i]; });
  const { cells } = grade({ base: 'proj', data });
  assert.deepEqual(cells('projected'), [500000, 500000, 520000]);
  assert.deepEqual(cells('gap'), [100000, null, 20000]);
});

test('grade da Projeção: centavos ocultos continuam na despesa, no resultado e no caixa mês a mês', () => {
  const data = payload();
  data.buckets[0].groups.push({ grp: 'Grupo de centavos', cats: [
    { id: 'centavos', cat: 'Centavos', values: [4, -4, 49], valuesBgt: [-49, 4, 0] },
  ] });
  const cases = /** @type {Array<[string, number[]]>} */ ([['proj', [4, -4, 49]], ['orc', [-49, 4, 0]]]);
  for (const [base, centavos] of cases) {
    const anterior = grade({ base }).monthTotals;
    const { monthTotals, rows, html } = grade({ base, data });
    const [receita, despesa, resultado, caixa] = anterior;
    let acumulado = 0;
    assert.deepEqual(monthTotals, [
      receita, despesa.map((v, i) => v + centavos[i]), resultado.map((v, i) => v - centavos[i]),
      caixa.map((v, i) => { acumulado += centavos[i]; return v - acumulado; }),
    ]);
    assert.equal(rows.some(row => row.children?.some(group => group.label === 'Grupo de centavos')), false);
    assert.match(html, /1 categoria sem valor no período<\/summary><ul><li>Centavos<\/li>/);
  }
});

test('grade da Projeção: todos os detalhes visíveis dispensam a nota', () => {
  assert.doesNotMatch(grade({ base: 'proj' }).html, /fc-grade-hidden/);
});
