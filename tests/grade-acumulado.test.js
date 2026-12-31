'use strict';
require('./_setup');

// Acumulado e Média da grade mês a mês da Projeção: uma regra só no componente
// comum, aplicada com a janela dos 12 meses seguintes ao mês em curso.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadForecastFromContext, pageContext } = require('./_forecast-page.js');
const { payload, CORTE_CINEMA } = require('./_forecast-totais-payload.js');

const semNbsp = s => String(s).replace(/\u00a0/g, ' ');

/** Renderiza a grade de verdade (sem stub de gradeTable) e devolve o HTML. */
function renderGrade({ base = 'proj', off = [], ops = [], data = payload() } = {}) {
  const context = pageContext();
  const page = loadForecastFromContext(context);
  const host = { innerHTML: '' };
  page.setRenderRefs({ grade: host });
  page.setBase(base);
  page.disable(off);
  page.setOps(ops);
  const view = page._cenarioView(data);
  const cen = page._scenario(view);
  page._renderGrade(view, cen);
  return { html: host.innerHTML, cen, context };
}

/** Cabeçalhos de coluna com a nota opcional da segunda linha. @param {string} html */
function headers(html) {
  return [...html.matchAll(/<div class="grade-th(?: [^"]*)?" role="columnheader">([\s\S]*?)<\/div>/g)].map(m => {
    const [label, rest] = m[1].split('<span class="grade-th-note">');
    const note = rest ? rest.replace(/<\/span>$/, '') : null;
    return { label: label.trim(), note };
  });
}

/** Células de uma linha pelo rótulo. @param {string} html @param {string} label */
function row(html, label) {
  const marker = '>' + label + '<';
  const idx = html.indexOf(marker);
  assert.ok(idx >= 0, 'linha ausente: ' + label);
  const start = html.lastIndexOf('<div class="grade-row', idx);
  const next = html.indexOf('<div class="grade-row', idx + marker.length);
  const slice = html.slice(start, next < 0 ? undefined : next);
  return [...slice.matchAll(/<div class="([^"]*)" role="cell"(?: data-tooltip="([^"]*)")?>([^<]*)<\/div>/g)]
    .map(m => ({ cls: m[1], tip: m[2] == null ? null : semNbsp(m[2]), text: m[3] }));
}

function lastCells(html, label) {
  const cells = row(html, label);
  assert.ok(cells.length >= 2, label + ': linha sem Acumulado/Média');
  return { months: cells.slice(0, -2), total: cells[cells.length - 2], avg: cells[cells.length - 1] };
}

/** Payload sintético de 13 meses (mês em curso + 12 seguintes). */
function payload13() {
  const yms = Array.from({ length: 13 }, (_, i) => {
    const y = 2026 + Math.floor((10 + i) / 12);
    const m = ((10 + i) % 12) + 1;
    return y * 100 + m;
  });
  const despesa = [100000, ...Array(12).fill(200000)];
  const zeros = Array(13).fill(0);
  const month = (i) => ({
    ym: yms[i], label: String(yms[i]), receita: 0, receitaOrcada: 0, transferencias: 0,
  });
  return {
    budgetCoverage: Array(13).fill(true),
    aporteCatIds: [],
    inicioTotais: 1,
    months: yms.map((_, i) => month(i)),
    incomeSources: [],
    buckets: [
      { key: 'fixos', groups: [{ grp: 'Moradia', cats: [
        { id: 'aluguel', cat: 'Aluguel', values: despesa, valuesBgt: despesa.slice() },
      ] }] },
      { key: 'guilt', groups: [] },
      { key: 'res', groups: [] },
      { key: 'inv', groups: [] },
      { key: 'outros', groups: [] },
    ],
    cumulative: zeros,
    kpis: { saldoBase: 0, saldoHoje: 0, saldoFimAno: 0, saldo12m: 0,
      result12m: 0, despesaTotal: 0, receitaTotal: 0 },
  };
}

test('PROJEÇÃO/GRADE: Acumulado e Média somam os 12 meses seguintes, não o mês em curso', () => {
  const { html } = renderGrade({ data: payload13() });
  const cab = headers(html);
  assert.deepEqual(cab.slice(-2).map(c => c.label), ['Acumulado', 'Média']);
  assert.equal(cab[cab.length - 2].note, '12 meses seguintes');
  assert.equal(cab[cab.length - 2].note, cab[cab.length - 1].note);

  const despesa = lastCells(html, 'Total de despesas');
  assert.equal(despesa.months.length, 13, 'colunas mensais preservadas');
  assert.equal(despesa.months[0].text, '1.000', 'mês em curso continua na grade');
  assert.equal(despesa.total.text, '24.000');
  assert.equal(despesa.total.tip, 'soma de 12 meses: R$ 24.000,00');
  assert.equal(despesa.avg.text, '2.000');
  assert.equal(despesa.avg.tip, 'média de 12 meses: R$ 2.000,00');
  assert.doesNotMatch(html, />25\.000<|soma de 13 meses/);
});

test('PROJEÇÃO/GRADE: payload antigo sem inicioTotais soma todos os meses e não promete janela', () => {
  const { html } = renderGrade({ data: payload() });
  const cab = headers(html);
  assert.equal(cab[cab.length - 2].label, 'Acumulado');
  assert.equal(cab[cab.length - 2].note, null);
  assert.equal(cab[cab.length - 1].note, null);
  const receita = lastCells(html, 'Receita');
  assert.equal(receita.total.tip, 'soma de 3 meses: R$ 32.000,00');
  assert.equal(receita.avg.tip, 'média de 3 meses: R$ 10.666,67');
});

test('PROJEÇÃO/GRADE: lacuna no meio e no fim no Orçado fica fora da soma e do divisor', () => {
  const data = payload13();
  data.budgetCoverage[6] = false;
  data.budgetCoverage[12] = false;
  data.buckets[0].groups[0].cats[0].valuesBgt[6] = null;
  data.buckets[0].groups[0].cats[0].valuesBgt[12] = null;
  const { html } = renderGrade({ base: 'orc', data });
  const despesa = lastCells(html, 'Total de despesas');
  assert.equal(despesa.months[6].text, '—', 'lacuna no meio');
  assert.equal(despesa.months[12].text, '—', 'lacuna no fim');
  assert.equal(despesa.total.tip, 'soma de 10 meses: R$ 20.000,00');
  assert.equal(despesa.avg.tip, 'média de 10 meses: R$ 2.000,00');
});

test('PROJEÇÃO/GRADE: linha de saldo mostra travessão no Acumulado e Média segue normal', () => {
  const { html } = renderGrade({ data: payload() });
  const caixa = lastCells(html, 'Caixa no fechamento');
  assert.equal(caixa.total.text, '—');
  assert.match(caixa.total.tip, /Somar saldos mês a mês contaria o mesmo dinheiro mais de uma vez/);
  assert.match(caixa.avg.tip, /^média de 3 meses:/);
});

test('PROJEÇÃO/GRADE: Envelope também deixa Capacidade, A orçar e Gap sem Acumulado', () => {
  const data = payload();
  data.budgetMode = 'envelope';
  data.months.forEach((month, i) => {
    month.fundedExpenses = [300000, 400000, null][i];
    month.toBudget = [50000, -10000, null][i];
    month.fundingReason = i === 2 ? 'future_funding_not_defined' : null;
  });
  data.kpis.saldoBase = 500000;
  const { html } = renderGrade({ data });
  for (const label of ['Capacidade', 'A orçar', 'Gap de cobertura', 'Caixa no fechamento']) {
    const linha = lastCells(html, label);
    assert.equal(linha.total.text, '—', label + ': saldo não soma');
    assert.match(linha.total.tip, /Somar saldos mês a mês/, label);
  }
  // Projetado é fluxo: soma normalmente.
  const projetado = lastCells(html, 'Projetado');
  assert.notEqual(projetado.total.text, '—');
  assert.match(projetado.total.tip, /^soma de 3 meses:/);
});

test('PROJEÇÃO/GRADE: Acumulado acompanha categoria desligada e cenário', () => {
  const ligado = lastCells(renderGrade({ data: payload() }).html, 'Total de despesas');
  assert.equal(ligado.total.tip, 'soma de 3 meses: R$ 12.500,00');

  const desligado = lastCells(renderGrade({ data: payload(), off: ['cinema'] }).html, 'Total de despesas');
  assert.equal(desligado.total.tip, 'soma de 3 meses: R$ 9.200,00');
  assert.equal(desligado.avg.tip, 'média de 3 meses: R$ 3.066,67');

  const cenario = lastCells(renderGrade({ data: payload(), ops: [CORTE_CINEMA] }).html, 'Total de despesas');
  assert.equal(cenario.total.tip, 'soma de 3 meses: R$ 11.900,00');
  assert.equal(cenario.avg.tip, 'média de 3 meses: R$ 3.966,67');
});

test('PROJEÇÃO/GRADE: receita − despesa − aportes = não alocado também no Acumulado, em centavos', () => {
  const data = payload();
  data.buckets[0].groups.push({ grp: 'Centavos', cats: [
    { id: 'centavos', cat: 'Centavos', values: [4, -4, 49], valuesBgt: [4, -4, 49] },
  ] });
  const { html } = renderGrade({ data });
  const receita = lastCells(html, 'Receita').total;
  const despesa = lastCells(html, 'Total de despesas').total;
  const aportes = lastCells(html, 'Aportes líquidos').total;
  const naoAlocado = lastCells(html, 'Não alocado').total;
  assert.equal(despesa.tip, 'soma de 3 meses: R$ 12.500,49');
  assert.equal(naoAlocado.tip, 'soma de 3 meses: +R$ 16.799,51');
  // Os centavos batem: R$ 32.000,00 − R$ 12.500,49 − R$ 2.700,00 = R$ 16.799,51.
  assert.equal(receita.tip, 'soma de 3 meses: R$ 32.000,00');
  assert.equal(aportes.tip, 'soma de 3 meses: +R$ 2.700,00');
  assert.ok(naoAlocado.text.startsWith('+'));
});

test('PROJEÇÃO/GRADE: grupo e categorias somam o mesmo Acumulado, com grupo recolhido', () => {
  // O fixture traz Fixos com um grupo e categorias; recolhido ou aberto, o
  // componente usa a mesma regra de soma para a linha do bucket e para os filhos.
  const { html } = renderGrade({ data: payload() });
  const fixos = lastCells(html, 'Fixos');
  const grupo = lastCells(html, 'grupo fixos');
  const aluguel = lastCells(html, 'aluguel');
  assert.equal(fixos.total.tip, 'soma de 3 meses: R$ 9.000,00');
  assert.equal(grupo.total.tip, fixos.total.tip);
  assert.equal(aluguel.total.tip, fixos.total.tip);
  assert.deepEqual([fixos.total.tip, grupo.total.tip, aluguel.total.tip],
    Array(3).fill(fixos.total.tip));
});
