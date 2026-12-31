// @ts-check
'use strict';
require('./_setup');

/**
 * Cenário what-if da página de Projeção. O toggle de categoria na grade deve
 * reger a página inteira — hero, glass row, gráfico de saldo acumulado e grade
 * lendo a mesma série. Antes só a grade reagia e a página exibia dois saldos
 * diferentes para o mesmo cenário.
 *
 * Carrega web/forecast.js num vm com o IIFE reaberto (mesma técnica de
 * tests/relatorios-rendering.test.js) para exercitar a aritmética de verdade,
 * não a presença de strings no fonte.
 */
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadForecast, loadForecastFromContext, pageContext } = require('./_forecast-page.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const sourcePath = path.join(__dirname, '..', 'web', 'forecast.js');

// Arrays criados dentro do vm são de outro realm — deepStrictEqual compara
// protótipos e falharia mesmo com os mesmos valores.
const arr = (x) => Array.from(x);
const obj = (x) => Object.assign({}, x);

// What-if e forma da série são independentes da base. Estes testes fixam 'proj'
// explicitamente; o padrão do módulo é 'orc' — travado em teste próprio no fim.
function loadProj() {
  const api = loadForecast();
  api.setBase('proj');
  return api;
}

// Duas categorias num bucket só; receita fixa. Números redondos para o cálculo
// ficar conferível a olho.
function makeData() {
  const months = [
    { ym: 202608, label: 'Ago', receita: 10000, despesa: 3000, saldo: 7000, acumulado: 2000, saldoOrcado: null },
    { ym: 202612, label: 'Dez', receita: 10000, despesa: 3000, saldo: 7000, acumulado: 9000, saldoOrcado: null },
    { ym: 202701, label: 'Jan', receita: 10000, despesa: 3000, saldo: 7000, acumulado: 16000, saldoOrcado: null },
  ];
  return {
    fcLabel: 'Ago/26–Jan/27',
    months,
    cumulative: months.map(m => m.acumulado),
    buckets: [{
      key: 'outros',
      groups: [{
        grp: 'Lazer',
        cats: [
          { id: 'viagem', cat: '✈️ Viagem', values: [2000, 2000, 2000] },
          { id: 'cinema', cat: '🎭 Cinema', values: [1000, 1000, 1000] },
        ],
      }],
    }],
    kpis: {
      saldoBase: -5000, saldoHoje: -5000,
      saldoFimAno: 9000, saldo12m: 16000,
      receitaTotal: 30000, despesaTotal: 9000,
    },
  };
}

// Receita 10.000/mês. Fixos 4.000 (40%, teto 50% → ok), G.Livre 2.500 (25%,
// teto 20% → estoura), Invest. 1.000 (10%, piso 5% → ok), Reserva 200 (2%,
// piso 5% → falha), Outros 300 (3%) → Livre 20%.
function makeDataBig4() {
  const months = [
    { ym: 202608, label: 'Ago', receita: 10000, despesa: 8000, saldo: 2000, acumulado: 2000, saldoOrcado: null },
  ];
  const cat = (id, v) => ({ id, cat: id, values: [v] });
  const bucket = (key, cats) => ({ key, groups: [{ grp: key, cats }] });
  return {
    fcLabel: 'Ago/26',
    months,
    cumulative: [2000],
    buckets: [
      bucket('fixos', [cat('aluguel', 3000), cat('luz', 1000)]),
      bucket('guilt', [cat('restaurante', 2500)]),
      bucket('inv', [cat('etf', 1000)]),
      bucket('res', [cat('tesouro', 200)]),
      bucket('outros', [cat('diversos', 300)]),
    ],
    kpis: { saldoBase: 0, saldoHoje: 0, saldoFimAno: 2000, saldo12m: 2000, receitaTotal: 10000, despesaTotal: 8000 },
    big4Forecast: {
      pillars: [
        { key: 'fixed', label: 'Fixos', target: 50, mode: 'cap' },
        { key: 'guiltFree', label: 'G.Livre', target: 20, mode: 'cap' },
        { key: 'investment', label: 'Investimentos', target: 5, mode: 'floor' },
        { key: 'savings', label: 'Reserva', target: 5, mode: 'floor' },
        { key: 'outros', label: 'Outros', target: null, mode: 'free' },
        { key: 'livre', label: 'Livre', target: null, mode: 'free' },
      ],
      months: [{
        ym: 202608, label: 'Ago', inc: 10000,
        fixed: { pct: 40, amt: 4000, ok: true, target: 50 },
        guiltFree: { pct: 25, amt: 2500, ok: false, target: 20 },
        investment: { pct: 10, amt: 1000, ok: true, target: 5 },
        savings: { pct: 2, amt: 200, ok: false, target: 5 },
        outros: { pct: 3, amt: 300 },
        livre: 20,
      }],
    },
  };
}

test('sem categoria desligada o cenário devolve exatamente o payload do servidor', () => {
  const api = loadProj();
  const data = makeData();
  const cen = api._scenario(data);

  assert.equal(cen.ativo, false);
  assert.deepEqual(arr(cen.cumulative), arr(data.cumulative));
  assert.equal(cen.saldoFimAno, data.kpis.saldoFimAno);
  assert.equal(cen.saldo12m, data.kpis.saldo12m);
  assert.equal(cen.despesaTotal, data.kpis.despesaTotal);
  assert.equal(cen.months, data.months, 'não recalcula à toa');
});

test('categoria desligada recalcula acumulado, hero e despesa total juntos', () => {
  const api = loadProj();
  const data = makeData();
  api.disable(['viagem']);
  const cen = api._scenario(data);

  assert.equal(cen.ativo, true);
  // Despesa cai 2000/mês → saldo do mês sobe 2000, acumulado ancora em saldoBase.
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [1000, 1000, 1000]);
  assert.deepEqual(arr(cen.months.map(m => m.saldo)), [9000, 9000, 9000]);
  assert.deepEqual(arr(cen.cumulative), [4000, 13000, 22000]);
  assert.equal(cen.despesaTotal, 3000, 'soma dos meses sem a categoria desligada');
  assert.equal(cen.saldo12m, 22000, 'último ponto da série');
});

test('o what-if soma as Transferências no acumulado, e elas não mudam com o toggle', () => {
  const api = loadProj();
  const data = makeData();
  // Empréstimo de 50.000 recebido em agosto e capital de 1.000 em janeiro.
  const transf = [50000, 0, -1000];
  data.months.forEach((m, i) => { m.transferencias = transf[i]; });
  api.disable(['viagem']);
  const cen = api._scenario(data);

  // saldo 9000/mês a partir de −5000, mais as transferências de cada mês.
  assert.deepEqual(arr(cen.cumulative), [54000, 63000, 71000]);
  assert.deepEqual(arr(cen.months.map(m => m.transferencias)), transf);
});

test('Envelope what-if recompõe projeção, mas mantém capacidade financiada intacta', () => {
  const api = loadProj();
  const data = makeData();
  data.budgetMode = 'envelope';
  data.fundingDivMonths = [202608];
  data.fundingDivergences = [
    { id: 'viagem', cat: 'Viagem', grp: 'Lazer', forecastTotal: 2000, fundingTotal: 1000, gap: 1000 },
    { id: 'cinema', cat: 'Cinema', grp: 'Lazer', forecastTotal: 1000, fundingTotal: 1000, gap: 0 },
  ];
  data.fundingDivTotals = { forecast: 3000, funded: 2000, gap: 1000 };

  const full = api._scenario(data);
  api.disable(['viagem']);
  const scenario = api._scenario(data);

  assert.equal(full.envelope, true);
  assert.equal(scenario.funding.totals.funded, full.funding.totals.funded,
    'capacidade persistida não muda com o cenário');
  assert.equal(scenario.funding.totals.forecast, 1000,
    'forecast removido só do lado comportamental no mês corrente');
  assert.equal(scenario.funding.totals.gap, -1000,
    'gap é recomposto contra a mesma capacidade');
});

test('saldoFimAno do cenário aponta para dezembro, não para o fim da série', () => {
  const api = loadProj();
  const data = makeData();
  api.disable(['viagem']);
  const cen = api._scenario(data);

  // months = [Ago/26, Dez/26, Jan/27] → dezembro é o índice 1, não o último.
  assert.equal(cen.saldoFimAno, 13000);
  assert.notEqual(cen.saldoFimAno, cen.saldo12m, 'janela cruza o ano');
});

test('sem dezembro na janela, saldoFimAno cai no fim da série', () => {
  const api = loadProj();
  const data = makeData();
  data.months = data.months.filter(m => m.ym !== 202612);
  data.buckets[0].groups[0].cats.forEach(c => { c.values = c.values.slice(0, 2); });
  api.disable(['viagem']);
  const cen = api._scenario(data);

  assert.equal(cen.saldoFimAno, cen.saldo12m);
});

test('desligar todas as categorias zera a despesa, sem quebrar a série', () => {
  const api = loadProj();
  const data = makeData();
  api.disable(['viagem', 'cinema']);
  const cen = api._scenario(data);

  assert.equal(cen.despesaTotal, 0);
  assert.deepEqual(arr(cen.cumulative), [5000, 15000, 25000], 'saldoBase + receita cheia');
});

test('cenário ativo sem meses de projeção não recalcula nada', () => {
  const api = loadProj();
  const data = makeData();
  data.months = [];
  data.cumulative = [];
  api.disable(['viagem']);
  const cen = api._scenario(data);

  assert.equal(cen.ativo, false, 'sem meses não há cenário a exibir');
  assert.deepEqual(arr(cen.cumulative), []);
});

test('sem cenário o Big-4 é o payload do servidor, sem recálculo', () => {
  const api = loadProj();
  const data = makeDataBig4();
  const cen = api._scenario(data);
  assert.equal(cen.big4, data.big4Forecast, 'mesma referência');
});

test('desligar categoria de valor zero reproduz o Big-4 do servidor', () => {
  // Invariante da fórmula: recalcular no cliente com o cenário ativo, mas sem
  // alterar nenhum valor, tem que dar exatamente o que o servidor derivou.
  const api = loadProj();
  const data = makeDataBig4();
  data.buckets[0].groups[0].cats.push({ id: 'zerada', cat: 'Zerada', values: [0] });
  api.disable(['zerada']);
  const m = api._scenario(data).big4.months[0];
  const esperado = data.big4Forecast.months[0];

  for (const k of ['fixed', 'guiltFree', 'investment', 'savings']) {
    assert.equal(m[k].pct, esperado[k].pct, k + '.pct');
    assert.equal(m[k].amt, esperado[k].amt, k + '.amt');
    assert.equal(m[k].ok, esperado[k].ok, k + '.ok');
    assert.equal(m[k].target, esperado[k].target, k + '.target');
  }
  assert.equal(m.outros.pct, esperado.outros.pct);
  assert.equal(m.livre, esperado.livre);
  assert.equal(m.inc, esperado.inc);
});

test('desligar uma categoria muda o pilar dela e devolve o resto para Livre', () => {
  const api = loadProj();
  const data = makeDataBig4();
  api.disable(['restaurante']); // G.Livre 2.500 → 0
  const m = api._scenario(data).big4.months[0];

  assert.equal(m.guiltFree.pct, 0);
  assert.equal(m.guiltFree.amt, 0);
  assert.equal(m.guiltFree.ok, true, '0% passa a caber no teto de 20%');
  assert.equal(m.fixed.pct, 40, 'pilar não tocado não muda');
  assert.equal(m.livre, 45, '20% de folga + os 25% que saíram');
});

test('pilar de piso (Reserva) continua falhando quando a categoria sai', () => {
  const api = loadProj();
  const data = makeDataBig4();
  api.disable(['tesouro']); // Reserva 200 → 0, piso de 5%
  const m = api._scenario(data).big4.months[0];

  assert.equal(m.savings.pct, 0);
  assert.equal(m.savings.ok, false, 'piso não é atingido com 0');
  assert.equal(m.investment.ok, true, 'piso de investimento segue atendido');
});

test('mês sem receita zera todo pilar, inclusive Livre', () => {
  // Espelha a regra do servidor: 100% livre inverteria o sinal do pior mês.
  const api = loadProj();
  const data = makeDataBig4();
  data.months[0].receita = 0;
  api.disable(['diversos']);
  const m = api._scenario(data).big4.months[0];

  assert.equal(m.livre, 0);
  assert.equal(m.fixed.pct, 0);
  assert.equal(m.fixed.ok, false);
});

test('payload sem big4Forecast não quebra o cenário', () => {
  const api = loadProj();
  const data = makeData();
  api.disable(['viagem']);
  const cen = api._scenario(data);
  assert.equal(cen.big4, undefined);
  assert.equal(cen.ativo, true, 'o resto do cenário segue funcionando');
});

// ─── BASE DA PROJEÇÃO: PROJETADO × ORÇADO ────────────────────────────────────

// Mesma forma de makeData, com a série orçada em metade do projetado e receita
// orçada 20% abaixo — para os dois modos serem distinguíveis a olho.
function makeDataBase() {
  const d = makeData();
  d.months.forEach(m => { m.receitaOrcada = 8000; });
  d.budgetCoverage = [true, true, true];
  d.mesesOrcados = 3;
  const cats = d.buckets[0].groups[0].cats;
  cats[0].valuesBgt = [1000, 1000, 1000]; // viagem: projeta 2000, orça 1000
  cats[1].valuesBgt = [500, 500, 500];    // cinema: projeta 1000, orça 500
  return d;
}

test('base orçada troca receita e despesa, mantendo a mesma âncora', () => {
  const api = loadProj();
  const data = makeDataBase();
  api.setBase('orc');
  const cen = api._scenario(data);

  assert.equal(cen.orc, true);
  assert.deepEqual(arr(cen.months.map(m => m.receita)), [8000, 8000, 8000]);
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [1500, 1500, 1500]);
  // saldo 6500/mês, ancorado no mesmo saldoBase de -5000.
  assert.deepEqual(arr(cen.cumulative), [1500, 8000, 14500]);
  assert.equal(cen.receitaTotal, 24000);
  assert.equal(cen.despesaTotal, 4500);
});

test('base orçada compõe com o what-if', () => {
  const api = loadProj();
  const data = makeDataBase();
  api.setBase('orc');
  api.disable(['viagem']); // tira 1000/mês do orçado, não os 2000 do projetado
  const cen = api._scenario(data);

  assert.equal(cen.ativo, true, 'cenário what-if segue sinalizado');
  assert.equal(cen.orc, true);
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [500, 500, 500]);
});

test('a linha de referência da grade mostra sempre a outra base', () => {
  const api = loadProj();
  const data = makeDataBase();

  api.setBase('proj');
  const proj = api._scenario(data);
  assert.equal(proj.months, data.months, 'projetado sem what-if não recalcula');

  api.setBase('orc');
  const orc = api._scenario(data);
  // No modo orçado, a referência é o saldo PROJETADO do servidor.
  assert.deepEqual(arr(orc.months.map(m => m.saldoOrcado)), [7000, 7000, 7000]);
});

test('mês sem orçamento preserva receita, despesa e saldo nulos', () => {
  const api = loadProj();
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null; // mês sem nenhuma linha de orçamento
  data.buckets[0].groups[0].cats[0].valuesBgt = [1000, null, 1200];
  data.buckets[0].groups[0].cats[1].valuesBgt = [500, null, 600];
  api.setBase('orc');
  const cen = api._scenario(data);

  assert.equal(cen.months[1].receita, null);
  assert.equal(cen.months[1].despesa, null);
  assert.equal(cen.months[1].saldo, null);
  assert.deepEqual(arr(cen.cumulative), [1500, null, null],
    'a lacuna envenena o acumulado mesmo com o terceiro mês coberto');
  assert.equal(cen.grade.bucketVals.outros[1], null,
    'what-if não preenche o bucket descoberto');
});

test('payload antigo sem budgetCoverage abre Projetado e não inventa Orçado', () => {
  // Cliente novo lendo cache de service worker de uma versão anterior.
  const api = loadForecast();
  const data = makeDataBase();
  delete data.budgetCoverage;
  api._resolveBase(data);
  const cen = api._scenario(data);

  assert.equal(cen.orc, false);
  assert.equal(cen.months, data.months, 'compatibilidade preserva o Projetado do cache');
});

test('Big-4 na base orçada usa a receita orçada como denominador', () => {
  const api = loadProj();
  const data = makeDataBig4();
  data.budgetCoverage = [true];
  data.months[0].receitaOrcada = 5000; // metade da receita projetada
  data.buckets.forEach(b => b.groups[0].cats.forEach(c => { c.valuesBgt = c.values.slice(); }));
  api.setBase('orc');
  const m = api._scenario(data).big4.months[0];

  assert.equal(m.inc, 5000);
  assert.equal(m.fixed.pct, 80, '4.000 sobre 5.000, não sobre 10.000');
  assert.equal(m.fixed.ok, false, '80% estoura o teto de 50%');
});

test('cobertura completa abre a página em Orçado', () => {
  const api = loadForecast(); // sem setBase — o padrão do módulo
  const data = makeDataBase();
  api._resolveBase(data);
  const cen = api._scenario(data);

  assert.equal(cen.orc, true, 'abre em orçado, não em projetado');
  assert.deepEqual(arr(cen.months.map(m => m.receita)), [8000, 8000, 8000]);
});

test('sem nenhum mês orçado a base cai para Projetado', () => {
  // O seletor fica escondido nesse caso — abrir em orçado mostraria uma série de
  // zeros sem oferecer como sair dela.
  const api = loadForecast();
  const data = makeData(); // sem mesesOrcados
  api._resolveBase(data);
  const cen = api._scenario(data);

  assert.equal(cen.orc, false);
  assert.equal(cen.months, data.months, 'volta ao caminho sem recálculo');
});

test('cobertura completa de 12 meses abre em Orçado', () => {
  const api = loadForecast();
  const data = makeDataBase();
  data.budgetCoverage = Array(12).fill(true);
  data.months = Array.from({ length: 12 }, (_, i) => ({
    ym: 202601 + i, label: String(i + 1), receita: 10000, despesa: 3000,
    saldo: 7000, acumulado: 2000 + i * 7000, receitaOrcada: 8000, saldoOrcado: 6500,
  }));
  data.cumulative = data.months.map((m) => m.acumulado);
  data.buckets[0].groups[0].cats[0].values = Array(12).fill(2000);
  data.buckets[0].groups[0].cats[0].valuesBgt = Array(12).fill(1000);
  data.buckets[0].groups[0].cats[1].values = Array(12).fill(1000);
  data.buckets[0].groups[0].cats[1].valuesBgt = Array(12).fill(500);

  api._resolveBase(data);

  assert.equal(api._scenario(data).orc, true);
});

test('cobertura parcial abre Projetado, mas Orçado segue selecionável', () => {
  const api = loadForecast();
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.mesesOrcados = 2;
  api._resolveBase(data);

  assert.equal(api._scenario(data).orc, false, 'a abertura honesta é Projetado');
  api.setBase('orc');
  assert.equal(api._scenario(data).orc, true, 'com cobertura explícita, o usuário pode comparar Orçado');
});

test('cobertura ausente abre Projetado e não oferece série orçada', () => {
  const api = loadForecast();
  const data = makeDataBase();
  data.budgetCoverage = [false, false, false];
  data.mesesOrcados = 0;

  api._resolveBase(data);

  assert.equal(api._scenario(data).orc, false);
});

test('a primeira carga da montagem resolve a base', () => {
  const api = loadForecast();
  const data = makeDataBase();

  api._resolveBaseOnce(data);

  assert.equal(api._scenario(data).orc, true, 'cobertura completa abre em Orçado');
});

test('revalidação promove para Orçado enquanto o usuário não escolheu a base', () => {
  // Cache stale do service worker não traz cobertura; a revalidação em
  // background a completa. Sem escolha do seletor, a base não pode ficar
  // presa em Projetado pelo primeiro payload.
  const api = loadForecast();
  const stale = makeDataBase();
  stale.budgetCoverage = [false, false, false];
  api._resolveBaseOnce(stale);
  assert.equal(api._scenario(stale).orc, false, 'cache sem cobertura abre Projetado');

  const fresh = makeDataBase();
  api._resolveBaseOnce(fresh);

  assert.equal(api._scenario(fresh).orc, true, 'cobertura completa promove para Orçado');
});

test('revalidação em background preserva a base escolhida pelo usuário', () => {
  // Stale-while-revalidate e pull-to-refresh chamam _renderAll de novo; a
  // escolha de Orçado/Projetado do seletor não pode ser desfeita em silêncio.
  const api = loadForecast();
  const data = makeDataBase();
  api._resolveBaseOnce(data);
  api.setBase('proj');

  api._resolveBaseOnce(data); // revalidação com o mesmo payload

  assert.equal(api._scenario(data).orc, false, 'Projetado escolhido não volta para Orçado');
});

test('escolha do usuário vale mesmo quando a revalidação traz cobertura completa', () => {
  // Mesmo caminho, com a escolha feita sobre um payload stale: a promoção
  // automática só existe enquanto o seletor não foi tocado.
  const api = loadForecast();
  const stale = makeDataBase();
  stale.budgetCoverage = [false, false, false];
  api._resolveBaseOnce(stale);
  api.setBase('proj');

  api._resolveBaseOnce(makeDataBase());

  assert.equal(api._scenario(stale).orc, false, 'a escolha do usuário prevalece sobre a promoção');
});

test('revalidação cai para Projetado quando a nova base não é oferecida', () => {
  const api = loadForecast();
  const data = makeDataBase();
  api._resolveBaseOnce(data);
  api.setBase('orc');

  const envelope = makeDataBase();
  envelope.budgetMode = 'envelope';
  api._resolveBaseOnce(envelope);

  assert.equal(api._scenario(envelope).orc, false, 'Envelope não tem série orçada');

  api._resolveBaseOnce(data);
  api.setBase('orc');
  const semOrcamento = makeDataBase();
  semOrcamento.budgetCoverage = [false, false, false];
  semOrcamento.mesesOrcados = 0;
  api._resolveBaseOnce(semOrcamento);

  assert.equal(api._scenario(semOrcamento).orc, false,
    'sem nenhum mês orçado o seletor some, mas o Orçado não pode ficar preso na tela');
});

test('seletor parcial informa somente quantos meses estão definidos', () => {
  const api = loadForecast();
  const tabs = [
    { base: 'proj', setAttribute() {}, getAttribute(name) { return name === 'data-base' ? this.base : null; } },
    { base: 'orc', setAttribute() {}, getAttribute(name) { return name === 'data-base' ? this.base : null; } },
  ];
  const note = { textContent: '' };
  const base = {
    hidden: true,
    querySelectorAll: () => tabs,
    querySelector: (sel) => sel === '#fc-base-note' ? note : null,
  };
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.mesesOrcados = 2;
  api.setRenderRefs({ base });

  api._renderBaseSelector(data);

  assert.equal(base.hidden, false, 'alguma cobertura explícita mantém Orçado selecionável');
  assert.equal(note.textContent, '2 de 3 meses com orçamento definido.');
});

test('hero de Orçado parcial é incompleto, sem valor nem julgamento', () => {
  const api = loadForecast();
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null;
  data.buckets[0].groups[0].cats[0].valuesBgt = [1000, null, 1000];
  data.buckets[0].groups[0].cats[1].valuesBgt = [500, null, 500];
  api.setBase('orc');
  api.setRenderRefs({ head: {}, period: { textContent: '' } });

  api._renderHead(data, api._scenario(data));

  const model = api.headCalls.at(-1);
  assert.equal(model.label, 'orçamento incompleto');
  assert.equal(model.value, '—');
  assert.equal(model.judgment, null);
});

test('o cabeçalho diz o mês final da janela que o payload traz, não "12 meses" fixo', () => {
  const api = loadForecast();
  const data = makeData();
  api.setBase('proj');
  api.setRenderRefs({ head: {}, period: { textContent: '' } });

  api._renderHead(data, api._scenario(data));
  assert.equal(api.headCalls.at(-1).label, 'Caixa projetado no fim de Jan/27');

  data.months = data.months.slice(0, 1);
  data.cumulative = data.cumulative.slice(0, 1);
  api._renderHead(data, api._scenario(data));
  assert.equal(api.headCalls.at(-1).label, 'Caixa projetado no fim de Ago/26');
});

test('Caixa orçado no fim do período: rótulo com a data e tooltip sem repetir o saldo final', () => {
  const api = loadForecast();
  const data = makeDataBase();
  api.setBase('orc');
  api.setRenderRefs({ head: {}, period: { textContent: '' } });

  api._renderHead(data, api._scenario(data));
  const model = api.headCalls.at(-1);
  const tip = model.tooltip.replace(/\u00a0/g, ' ');
  assert.equal(model.label, 'Caixa orçado no fim de Jan/27');
  assert.match(tip, /^Quanto haverá nas contas do orçamento no fim do período se receitas e despesas seguirem o orçado\./);
  assert.match(tip, /Parte do fechamento do mês anterior \(−R\$ 50,00\), não do saldo de hoje\./);
  assert.match(tip, /Transferências agendadas, como pagamento de empréstimo, entram\./);
  assert.ok(!model.tooltip.includes(model.value), 'o tooltip não repete o saldo final exibido');
});

test('runway orçado distingue horizonte incompleto de liquidez indisponível', () => {
  const api = loadForecast();
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null;
  data.buckets[0].groups[0].cats[0].valuesBgt = [1000, null, 1000];
  data.buckets[0].groups[0].cats[1].valuesBgt = [500, null, 500];
  data.liquidez = { caixa: 10000, folgaCredito: 0, disponivel: 10000 };
  api.setBase('orc');
  api.setRenderRefs({ head: {}, period: { textContent: '' } });

  const cen = api._scenario(data);
  assert.equal(cen.liquidityUnavailable, false,
    'saldoHoje e liquidez válidos não podem virar indisponibilidade de liquidez');
  assert.equal(cen.budgetHorizonIncomplete, true);
  assert.equal(cen.runway.month, null, 'não há cruzamento antes da primeira lacuna');
  assert.equal(cen.runway.budgetHorizonIncomplete, true);
  assert.equal(cen.runway.horizonThrough.month.ym, 202608);

  api._renderHead(data, cen);
  const model = api.headCalls.at(-1);
  assert.match(model.ctxHtml, /horizonte incompleto após Ago\/26/);
  assert.doesNotMatch(model.ctxHtml, /liquidez indisponível/);
  assert.equal(model.value, '—');
  assert.equal(model.judgment, null);
});

/** Monta a grade da Projeção num host falso e devolve o HTML. */
function renderGradeHtml(api, data) {
  const grade = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
  api.setRenderRefs({
    grade, canvasAcum: {}, cardAcum: { hidden: true }, canvasRd: {}, cardRd: { hidden: true },
  });
  api._renderGrade(data, api._scenario(data));
  return grade.innerHTML;
}

test('grade: linha Outras transferências entre Não alocado e Caixa, e o Caixa a soma', () => {
  const api = loadProj();
  const data = makeData();
  data.months.forEach((m, i) => { m.transferencias = [50000, 0, -1000][i]; });
  data.months.forEach((m, i) => { m.acumulado = [52000, 59000, 65000][i]; });
  data.cumulative = data.months.map(m => m.acumulado);
  const html = renderGradeHtml(api, data);

  const naoAlocado = html.indexOf('>Não alocado<');
  const transf = html.indexOf('>Outras transferências<');
  const caixa = html.indexOf('>Caixa no fechamento<');
  assert.ok(naoAlocado > 0 && naoAlocado < transf && transf < caixa, 'ordem das linhas');
  assert.match(html.slice(caixa), /^>Caixa no fechamento<\/div><div [^>]*data-tooltip="\+R\$\s520,00"/,
    'Caixa de agosto = −5.000 + 7.000 + 50.000');
});

test('grade: gasto sobre o Total de despesas, aporte sobre a receita', () => {
  const api = loadProj();
  const data = makeData();
  data.buckets.push({ key: 'res', groups: [{ grp: 'Reserva',
    cats: [{ id: 'res', cat: 'Reserva', values: [1000, 1000, 1000] }] }] });
  const html = renderGradeHtml(api, data);
  // Outros 3.000 de 3.000 de despesa; Reserva 1.000 de 10.000 de receita.
  assert.match(html, /data-tooltip="[^"]*R\$\s30,00[^"]*100% da despesa de Ago(?:\/26)?"/);
  assert.match(html, /data-tooltip="[^"]*R\$\s10,00[^"]*10% da receita de Ago(?:\/26)? · saldo no fechamento: /,
    'Reserva: 10% da receita, com o saldo da conta ao lado');
});

test('grade e gráficos recebem null nas lacunas sem formatá-lo como dinheiro', () => {
  const api = loadForecast();
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null;
  data.buckets[0].groups[0].cats[0].valuesBgt = [1000, null, 1000];
  data.buckets[0].groups[0].cats[1].valuesBgt = [500, null, 500];
  api.setBase('orc');
  const grade = {
    innerHTML: '',
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  api.setRenderRefs({
    grade,
    canvasAcum: {}, cardAcum: { hidden: true },
    canvasRd: {}, cardRd: { hidden: true },
  });
  const cen = api._scenario(data);

  assert.doesNotThrow(() => api._renderGrade(data, cen));
  assert.match(grade.innerHTML, />—<\/div>/, 'lacuna da grade é travessão');
  api._renderChartAcum(data, cen);
  api._renderChartRd(data, cen);
  const acum = api.chartConfigs.at(-2);
  const rd = api.chartConfigs.at(-1);
  assert.deepEqual(arr(acum.data.datasets[0].data), [15, null, null]);
  assert.deepEqual(arr(rd.data.datasets[0].data), [80, null, 80]);
  assert.deepEqual(arr(rd.data.datasets[1].data), [15, null, 15]);
  assert.equal(acum.options.plugins.tooltip.callbacks.label({ raw: null, dataIndex: 1 }), '—');
  assert.equal(rd.options.plugins.tooltip.callbacks.label({ dataset: { label: 'Receita' }, raw: null }),
    'Receita: —');
});

test('Big-4 orçado usa null no mês descoberto, inclusive no Chart.js', () => {
  const api = loadForecast();
  const data = makeDataBig4();
  data.budgetCoverage = [false];
  data.months[0].receitaOrcada = null;
  data.buckets.forEach((b) => b.groups[0].cats.forEach((c) => { c.valuesBgt = [null]; }));
  api.setBase('orc');
  api.setRenderRefs({ canvasB4: {}, cardB4: { hidden: true } });

  const big4 = api._scenario(data).big4;
  assert.equal(big4.months[0].fixed, null);
  assert.equal(big4.months[0].livre, null);
  api._renderChartB4(big4);
  const config = api.chartConfigs.at(-1);
  assert.equal(config.data.datasets[0].data[0], null);
  assert.equal(config.data.datasets.at(-1).data[0], null);
});

test('catValues é o único acesso à série de uma categoria', () => {
  // Regressão real: a linha de categoria da grade lia `c.values` cru enquanto
  // bucket e grupo vinham de T.bucketVals/T.grpVals, então com "Orçado"
  // selecionado os totais mudavam e as categorias continuavam em "projetado".
  const semComentarios = file => fs.readFileSync(file, 'utf8')
    .split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n');
  const modelo = semComentarios(path.join(__dirname, '..', 'web', 'forecast-totais-model.js'));
  assert.equal([...semComentarios(sourcePath).matchAll(/\.values\b/g)].length, 0,
    'leitura de `.values` na página — use Totais.catValues, senão a base ativa é ignorada');
  assert.equal([...modelo.matchAll(/\.values\b/g)].length, 1,
    'leitura de `.values` fora de catValues — use o acessor');
  assert.match(modelo, /function catValues\([\s\S]*?return c\.values;/,
    'a única leitura tem que ser a do acessor');
});

test('a âncora do cenário é saldoBase — o mesmo do servidor, não saldoHoje', () => {
  const api = loadProj();
  const data = makeData();
  data.kpis.saldoHoje = -99999; // saldo vivo diferente da âncora
  api.disable(['cinema']);
  const cen = api._scenario(data);

  // despesa 2000/mês, receita 10000 → saldo 8000; acumulado parte de -5000.
  assert.equal(cen.cumulative[0], -5000 + 8000);
});

// ─── ESTADO INICIAL DOS BUCKETS ──────────────────────────────────────────────

test('Investimentos, Reserva e Outros iniciam colapsados', () => {
  const api = loadForecast();
  const buckets = ['fixos', 'guilt', 'inv', 'res', 'outros'].map(key => ({ key }));

  assert.deepEqual(obj(api._bucketsAbertosInicial(buckets)), { fixos: true, guilt: true });
});

test('bucket ausente do payload não vira chave fantasma', () => {
  const api = loadForecast();
  // Sem investSavCats, o servidor nem emite os buckets inv/res.
  assert.deepEqual(obj(api._bucketsAbertosInicial([{ key: 'fixos' }, { key: 'outros' }])),
    { fixos: true });
});

test('lista de colapsados cobre exatamente os três buckets pedidos', () => {
  const api = loadForecast();
  assert.deepEqual(Array.from(api.FC_BUCKETS_COLAPSADOS).sort(), ['inv', 'outros', 'res']);
});

test('payload sem buckets não quebra o estado inicial', () => {
  const api = loadForecast();
  assert.deepEqual(obj(api._bucketsAbertosInicial(undefined)), {});
  assert.deepEqual(obj(api._bucketsAbertosInicial([])), {});
});

// ─── O CENÁRIO REGE A PÁGINA INTEIRA ─────────────────────────────────────────
// Seis blocos seguiam mostrando a projeção cheia ao lado de números que já
// respeitavam o toggle. Cada teste abaixo cobre um deles, e o par de cada um é
// a invariante do no-op: desligar uma categoria de valor zero tem que reproduzir
// EXATAMENTE o que o servidor mandou — se as duas pontas divergem, a página
// passa a mostrar dois números para o mesmo assunto sem ninguém perceber.

function comSigma(d) {
  d.kpis.sigmaMes = 500;                                   // √(300² + 400²)
  d.kpis.sigmaByCat = { viagem: 300, cinema: 400 };
  return d;
}

test('banda de incerteza encolhe quando a categoria sai da projeção', () => {
  const api = loadProj();
  const data = comSigma(makeData());

  assert.equal(api._scenario(data).banda[0], 500, 'sem cenário, o sigma do servidor');
  api.disable(['viagem']);
  assert.equal(api._scenario(data).banda[0], 400, 'sobra só a dispersão de cinema');
  api.disable(['viagem', 'cinema']);
  assert.equal(api._scenario(data).banda, null, 'sem categoria não há dúvida a desenhar');
});

test('banda composta no horizonte segue √k a partir do sigma do cenário', () => {
  const api = loadProj();
  const data = comSigma(makeData());
  api.disable(['viagem']);
  const banda = api._scenario(data).banda;

  assert.deepEqual(arr(banda), [400, Math.round(400 * Math.sqrt(2)), Math.round(400 * Math.sqrt(3))]);
});

test('payload sem sigmaByCat cai no sigma cheio, sem inventar banda', () => {
  // Cache de service worker de uma versão anterior.
  const api = loadProj();
  const data = makeData();
  data.kpis.sigmaMes = 500;
  api.disable(['viagem']);

  assert.equal(api._scenario(data).banda[0], 500, 'largura de antes, não um número novo');
});

// Patrimônio = caixa + off-budget. O fixture precisa ser AUTOCONSISTENTE: a
// grade recalcula `cumulative` a partir dos buckets, então acrescentar um bucket
// de aporte sem mexer em `months` deixaria o "servidor" do fixture brigando com
// a própria aritmética do cliente — e o teste mediria o desencontro, não a regra.
//
// Projetado: despesa 4.500/mês (viagem 2.000 + cinema 1.000 + etf 1.000 +
// tesouro 500), receita 10.000 → saldo 5.500, acumulado de −5.000: 500, 6.000,
// 11.500. Âncora off-budget 100.000, drift 300/mês.
function comPatrimonio(d) {
  d.buckets[0].groups[0].cats[0].valuesBgt = [1000, 1000, 1000];  // viagem
  d.buckets[0].groups[0].cats[1].valuesBgt = [500, 500, 500];     // cinema
  d.buckets.push({ key: 'inv', groups: [{ grp: 'Xfers', cats: [
    { id: 'etf', cat: '📈 ETF', values: [1000, 1000, 1000], valuesBgt: [500, 500, 500] },
    { id: 'tesouro', cat: '🐷 Tesouro', values: [500, 500, 500], valuesBgt: [100, 100, 100] },
  ] }] });
  let run = -5000;
  d.months.forEach((m) => {
    m.despesa = 4500; m.saldo = 5500; run += 5500; m.acumulado = run;
  });
  d.cumulative = d.months.map((m) => m.acumulado);
  d.budgetCoverage = [true, true, true];
  d.kpis.saldoFimAno = d.cumulative[1];
  d.kpis.saldo12m = d.cumulative[2];
  d.aporteCatIds = ['etf', 'tesouro'];
  d.netWorthProjection = {
    labels: ['Jul/26', 'Ago/26', 'Dez/26', 'Jan/27'],
    // −5.000 + 100.000 = 95.000; depois cumulative + 100.000 + 300·k + Σ aportes.
    serie: [95000, 102300, 109600, 116900],
    parts: {
      anchorCash: -5000, anchorOffBudget: 100000, drift: 300,
      aporteCatIds: ['etf', 'tesouro'], budgetCoverage: [true, true, true],
    },
  };
  return d;
}

// Aporte é identidade de categoria, não do balde: uma tarifa num grupo chamado
// "Investimentos" cai no balde `inv`, mas continua despesa operacional — o
// servidor só trata como aporte as categorias configuradas (`aporteCatIds`).
test('categoria que não é de aporte no balde inv segue como despesa operacional', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  data.aporteCatIds = ['etf', 'tesouro'];
  data.buckets[1].groups[0].cats.push({ id: 'tarifa', cat: 'Tarifa', values: [100, 100, 100] });
  api.disable(['cinema']);
  const grade = api._scenario(data).grade;
  assert.deepEqual(arr(grade.despesa), [2100, 2100, 2100], 'viagem 2.000 + tarifa 100');
  assert.deepEqual(arr(grade.aportes), [1500, 1500, 1500], 'só etf e tesouro são aporte');
});

// `arr`: a série volta do `vm`, e deepStrictEqual compara protótipos.
const serieOf = (nw) => (nw ? arr(nw.serie) : null);
const SERIE_BASE = [95000, 102300, 109600, 116900];

test('sem categoria desligada a projeção de patrimônio é a série do servidor', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  assert.equal(api._scenario(data).netWorth, data.netWorthProjection, 'mesma referência');
});

// Quando a recomposição de fato roda, ela tem que reproduzir o servidor centavo
// a centavo — senão a página mostra dois patrimônios para o mesmo mês.
test('desligar categoria de aporte zero reproduz a série do servidor', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  data.buckets[1].groups[0].cats.push({ id: 'zerado', cat: 'Zerado', values: [0, 0, 0] });
  api.disable(['zerado']);
  assert.deepEqual(serieOf(api._scenario(data).netWorth), SERIE_BASE);
});

// O INVARIANTE central, e o motivo de o termo de aporte existir. Desligar um
// aporte sobe o caixa (a Projeção o lança como despesa) e tira o mesmo valor do
// lado do ativo: patrimônio não se mexe. Sem a devolução, esta curva subiria
// R$ 1.500/mês — o app diria que parar de poupar enriquece.
test('aporte é movimento, não perda — desligá-lo não move o patrimônio', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  api.disable(['etf', 'tesouro']);
  const cen = api._scenario(data);
  assert.deepEqual(arr(cen.cumulative), [2000, 9000, 16000], 'o CAIXA sobe, e muito');
  assert.deepEqual(serieOf(cen.netWorth), SERIE_BASE, 'o patrimônio, não');
});

test('desligar aporte parcial também não move o patrimônio', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  api.disable(['etf']);
  assert.deepEqual(serieOf(api._scenario(data).netWorth), SERIE_BASE);
});

// A contraprova: desligar uma DESPESA de verdade tem que mover a curva, senão o
// teste acima estaria passando por a curva ser insensível a tudo.
test('desligar despesa comum sobe o patrimônio — o dinheiro fica', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  api.disable(['viagem']);   // 2.000/mês que deixam de sair
  assert.deepEqual(serieOf(api._scenario(data).netWorth),
    [95000, 104300, 113600, 122900]);
});

test('o drift não muda com o cenário — what-if mexe em aporte, não em juros', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  api.disable(['etf']);
  const p = api._scenario(data).netWorth.parts;
  assert.equal(p.drift, 300, 'o banco não para de amortizar por causa de um toggle');
  assert.equal(p.anchorOffBudget, 100000);
});

// Sem `parts` (payload de um service worker antigo) a recomposição é impossível.
// Devolver a série publicada mostraria a projeção CHEIA ao lado de números que
// já respeitam o toggle — um cenário e meio na mesma tela, que é justamente o
// que a regra do what-if existe para impedir. O card some, e isso é honesto.
test('payload de patrimônio sem `parts` não inventa série sob cenário', () => {
  const api = loadProj();
  const data = comPatrimonio(makeData());
  delete data.netWorthProjection.parts;
  api.disable(['etf']);
  assert.equal(api._scenario(data).netWorth, null);
});

test('payload sem patrimônio não quebra o cenário', () => {
  const api = loadProj();
  const data = makeData();
  api.disable(['viagem']);
  assert.equal(api._scenario(data).netWorth, null);
});

// Orçado: despesa 2.100/mês (viagem 1.000 + cinema 500 + etf 500 + tesouro 100),
// saldo 7.900, acumulado de −5.000: 2.900, 10.800, 18.700; aporte 600/mês.
test('patrimônio troca os aportes pela base ativa sem mudar a âncora nem o drift', () => {
  const api = loadForecast();
  const data = comPatrimonio(makeData());
  api.setBase('orc');
  data.months.forEach((m) => { m.receitaOrcada = 10000; });
  const cen = api._scenario(data);
  assert.deepEqual(serieOf(cen.netWorth), [95000, 103800, 112600, 121400]);
  assert.equal(cen.netWorth.parts.anchorCash, -5000, 'a âncora é a mesma nas duas bases');
});

test('what-if na base Orçado remove o aporte orçado, e só ele', () => {
  const api = loadForecast();
  const data = comPatrimonio(makeData());
  api.setBase('orc');
  data.months.forEach((m) => { m.receitaOrcada = 10000; });
  api.disable(['etf']);
  // Sai 500/mês do orçado: o caixa sobe 500·k e o aporte devolvido cai 500·k.
  assert.deepEqual(serieOf(api._scenario(data).netWorth), [95000, 103800, 112600, 121400]);
});

// A lacuna é lida do PRÓPRIO acumulado, não de `budgetCoverage`: as duas séries
// têm que parar no mesmo mês, e um segundo critério é um segundo lugar para
// divergirem.
test('patrimônio Orçado termina na primeira lacuna, sem compor meses posteriores', () => {
  const api = loadForecast();
  const data = comPatrimonio(makeData());
  api.setBase('orc');
  data.months[0].receitaOrcada = 10000;
  data.budgetCoverage = [true, false, false];   // months[1] e [2] descobertos
  const serie = serieOf(api._scenario(data).netWorth);
  assert.equal(serie.length, 4);
  assert.equal(serie[0], 95000, 'a âncora é medida, e não depende de orçamento');
  assert.deepEqual(serie.slice(2), [null, null]);
});

function comDivergencias(d) {
  // 22 categorias: as 20 maiores entram na tabela, `viagem` é a 3ª.
  d.divergences = [
    { id: 'viagem', cat: '✈️ Viagem', grp: 'Lazer', fcTotal: 3000, bgtTotal: 1000, delta: 2000, isDriven: false },
    { id: 'cinema', cat: '🎭 Cinema', grp: 'Lazer', fcTotal: 1500, bgtTotal: 200, delta: 1300, isDriven: false },
  ].concat(Array.from({ length: 20 }, (_, i) => ({
    id: `outra-${i}`, cat: `Outra ${i}`, grp: 'Casa',
    fcTotal: 100 - i, bgtTotal: 0, delta: 100 - i, isDriven: false,
  })));
  d.divTotals = {
    fcExp: d.divergences.reduce((s, x) => s + x.fcTotal, 0),
    bgtExp: d.divergences.reduce((s, x) => s + x.bgtTotal, 0),
    fcInc: 30000, bgtInc: 24000,
  };
  return d;
}

test('sem cenário as divergências são o top 20 do servidor, com o total dele', () => {
  const api = loadProj();
  const data = comDivergencias(makeData());
  const { rows, totals } = api._scenario(data).diverg;

  assert.equal(rows.length, 20, 'o corte do top 20 é do cliente');
  assert.equal(rows[0].id, 'viagem', 'ordenado por |Δ|');
  assert.equal(totals.fcExp, data.divTotals.fcExp, 'total reproduz o do servidor');
  assert.equal(totals.bgtExp, data.divTotals.bgtExp);
});

test('categoria desligada sai da lista e do total das divergências', () => {
  const api = loadProj();
  const data = comDivergencias(makeData());
  api.disable(['viagem']);
  const { rows, totals } = api._scenario(data).diverg;

  assert.equal(rows.find(r => r.id === 'viagem'), undefined, 'fora da lista');
  assert.equal(rows[0].id, 'cinema', 'o segundo maior assume o topo');
  assert.equal(totals.fcExp, data.divTotals.fcExp - 3000, 'total desconta a categoria');
  assert.equal(totals.bgtExp, data.divTotals.bgtExp - 1000);
});

test('a 21ª maior sobe para a vaga aberta pela categoria desligada', () => {
  // O corte do top 20 tem que acontecer DEPOIS do filtro — cortar antes deixaria
  // a tabela com 19 linhas e a vaga vazia.
  const api = loadProj();
  const data = comDivergencias(makeData());
  api.disable(['viagem']);
  const { rows } = api._scenario(data).diverg;

  assert.equal(rows.length, 20, 'a tabela continua cheia');
  assert.equal(rows[19].id, 'outra-18', 'a 21ª da lista original entrou');
});

test('desligar categoria fora do top 20 ainda corrige o total', () => {
  // O caso que obriga o payload a mandar a lista inteira: sem os totais das
  // categorias não exibidas, esta linha ficaria errada sem nada denunciando.
  const api = loadProj();
  const data = comDivergencias(makeData());
  api.disable(['outra-19']); // a menor de todas, fora da tabela
  const { rows, totals } = api._scenario(data).diverg;

  assert.equal(rows.length, 20);
  assert.equal(totals.fcExp, data.divTotals.fcExp - 81, 'total reflete quem saiu');
});

test('payload antigo sem id nas divergências mantém o total do servidor', () => {
  // Cache de service worker anterior: só o top 20, sem id. Recompor o total a
  // partir de 20 linhas daria um número menor que o real.
  const api = loadProj();
  const data = comDivergencias(makeData());
  data.divergences = data.divergences.slice(0, 20).map(({ id: _id, ...d }) => d);
  api.disable(['viagem']);
  const { rows, totals } = api._scenario(data).diverg;

  assert.equal(rows.length, 20);
  assert.equal(totals.fcExp, data.divTotals.fcExp, 'total do servidor, intocado');
});

function comAvulsos(d) {
  d.oneoffs = [
    { name: 'IPVA', months: ['Ago'], amt: -800, catId: 'viagem', category: '✈️ Viagem' },
    { name: '13º', months: ['Dez'], amt: 5000, catId: null, category: null },
  ];
  return d;
}

test('avulso de categoria desligada é marcado, não removido', () => {
  const api = loadProj();
  const data = comAvulsos(makeData());

  assert.deepEqual(arr(api._scenario(data).oneoffs.map(o => o.off)), [false, false]);
  api.disable(['viagem']);
  assert.deepEqual(arr(api._scenario(data).oneoffs.map(o => o.off)), [true, false],
    'a linha continua na lista, só sinalizada');
});

test('avulso sem categoria nunca é marcado como fora do cenário', () => {
  const api = loadProj();
  const data = comAvulsos(makeData());
  api.disable(['viagem', 'cinema']);

  assert.equal(api._scenario(data).oneoffs[1].off, false);
});

function comProjecao60(d) {
  d.projecao = [
    { date: '2026-08-10', name: 'Aluguel', catId: 'viagem', category: '✈️ Viagem', group: 'Lazer', amount: -1000, cumulative: 4000 },
    { date: '2026-08-15', name: 'Salário', catId: null, category: null, group: null, amount: 10000, cumulative: 14000 },
    { date: '2026-08-20', name: 'Cinema', catId: 'cinema', category: '🎭 Cinema', group: 'Lazer', amount: -500, cumulative: 13500 },
  ];
  return d;
}

test('sem cenário o acumulado de 60 dias é idêntico ao do servidor', () => {
  // A âncora é recuperada da 1ª linha (cumulative − amount); se essa conta
  // estiver errada, a coluna inteira desanda.
  const api = loadProj();
  const data = comProjecao60(makeData());

  assert.deepEqual(arr(api._scenario(data).projecao.map(p => p.cumulative)), [4000, 14000, 13500]);
});

test('linha de categoria desligada não entra no acumulado de 60 dias', () => {
  const api = loadProj();
  const data = comProjecao60(makeData());
  api.disable(['viagem']);
  const linhas = api._scenario(data).projecao;

  assert.deepEqual(arr(linhas.map(p => p.off)), [true, false, false]);
  // Âncora 5.000; o débito de 1.000 fica fora, então o acumulado nunca cai.
  assert.deepEqual(arr(linhas.map(p => p.cumulative)), [5000, 15000, 14500]);
  assert.equal(linhas[0].amount, -1000, 'o valor da linha continua visível');
});

test('projeção de 60 dias vazia não quebra o cenário', () => {
  const api = loadProj();
  const data = makeData();
  api.disable(['viagem']);
  assert.deepEqual(arr(api._scenario(data).projecao), []);
});

// ─── LINHA DE REFERÊNCIA DA GRADE (a outra base) ─────────────────────────────

test('a linha de referência segue o cenário, não a projeção cheia', () => {
  const api = loadProj();
  const data = makeDataBase();
  api.setBase('orc');
  api.disable(['viagem']);
  const cen = api._scenario(data);

  // Referência = base projetada sem viagem: 10.000 − 1.000 = 9.000.
  assert.deepEqual(arr(cen.months.map(m => m.saldoOrcado)), [9000, 9000, 9000]);
});

test('mês sem orçamento não ganha referência orçada por causa do cenário', () => {
  const api = loadProj();
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null;
  api.setBase('proj');       // referência = orçado
  api.disable(['viagem']);
  const cen = api._scenario(data);

  assert.equal(cen.months[1].saldoOrcado, null, '"—" continua sendo "—"');
  assert.equal(cen.months[0].saldoOrcado, 8000 - 500, 'receita orçada menos cinema');
});

// ─── TOOLTIP DO BUCKET: O QUE SAIU ───────────────────────────────────────────

test('o valor excluído por bucket é somado à parte, por mês', () => {
  // O percentual do tooltip é inteiro e a maioria das categorias não o move —
  // é este número que dá o sinal de que o toggle foi ouvido.
  const api = loadProj();
  const data = makeData();
  api.disable(['viagem']);
  const T = api._scenario(data).grade;

  assert.deepEqual(arr(T.bucketOff.outros), [2000, 2000, 2000]);
  assert.deepEqual(arr(T.bucketVals.outros), [1000, 1000, 1000], 'os totais só somam as ligadas');
});

test('sem cenário não há valor excluído a anunciar', () => {
  const api = loadProj();
  const T = api._scenario(makeData()).grade;
  assert.deepEqual(arr(T.bucketOff.outros), [0, 0, 0]);
});

// ─── RESERVA ACUMULADA ──────────────────────────────────────────────────────

test('Reserva acumulada parte do saldo atual e ignora o aporte do mês corrente', () => {
  const api = loadProj();
  assert.equal(typeof api._reservaAcumulada, 'function');
  assert.deepEqual(
    arr(api._reservaAcumulada(2200000, [60000, 70000, 80000], 3)),
    [2200000, 2270000, 2350000],
  );
});

test('Reserva acumulada propaga saldo ou orçamento indisponível como lacuna', () => {
  const api = loadProj();
  assert.deepEqual(arr(api._reservaAcumulada(null, [60000, 70000, 80000], 3)),
    [null, null, null]);
  assert.deepEqual(arr(api._reservaAcumulada(2200000, [60000, 70000, null], 3)),
    [2200000, 2270000, null]);
});

test('Reserva acumulada acompanha a base ativa e categorias fora do cenário', () => {
  const api = loadProj();
  const data = makeDataBig4();
  data.months = [
    { ym: 202608, label: 'Ago', receita: 10000, despesa: 8000, saldo: 2000,
      receitaOrcada: 9000, saldoOrcado: 1000, acumulado: 2000 },
    { ym: 202609, label: 'Set', receita: 10000, despesa: 8000, saldo: 2000,
      receitaOrcada: 9000, saldoOrcado: 1000, acumulado: 4000 },
    { ym: 202610, label: 'Out', receita: 10000, despesa: 8000, saldo: 2000,
      receitaOrcada: null, saldoOrcado: null, acumulado: 6000 },
  ];
  data.cumulative = [2000, 4000, 6000];
  data.budgetCoverage = [true, true, false];
  data.kpis.reservaHoje = 2200000;
  data.buckets.forEach((bucket) => bucket.groups.forEach((group) => group.cats.forEach((cat) => {
    const value = cat.values[0];
    cat.values = [value, value, value];
    cat.valuesBgt = [value / 2, value / 2, null];
  })));

  let cen = api._scenario(data);
  assert.deepEqual(arr(cen.reservaAcumulada), [2200000, 2200200, 2200400]);

  api.setBase('orc');
  cen = api._scenario(data);
  assert.deepEqual(arr(cen.reservaAcumulada), [2200000, 2200100, null]);

  api.setBase('proj');
  api.disable(['tesouro']);
  cen = api._scenario(data);
  assert.deepEqual(arr(cen.reservaAcumulada), [2200000, 2200000, 2200000]);
});

test('Reserva acumulada sem bucket respeita a cobertura da base Orçado', () => {
  const api = loadProj();
  const data = makeDataBig4();
  data.months = [
    { ym: 202608, label: 'Ago', receita: 10000, despesa: 8000, saldo: 2000,
      receitaOrcada: 9000, saldoOrcado: 1000, acumulado: 2000 },
    { ym: 202609, label: 'Set', receita: 10000, despesa: 8000, saldo: 2000,
      receitaOrcada: 9000, saldoOrcado: 1000, acumulado: 4000 },
    { ym: 202610, label: 'Out', receita: 10000, despesa: 8000, saldo: 2000,
      receitaOrcada: null, saldoOrcado: null, acumulado: 6000 },
  ];
  data.cumulative = [2000, 4000, 6000];
  data.budgetCoverage = [true, true, false];
  data.kpis.reservaHoje = 2200000;
  data.buckets = data.buckets.filter(bucket => bucket.key !== 'res');
  data.buckets.forEach(bucket => bucket.groups.forEach(group => group.cats.forEach(cat => {
    cat.values = [0, 0, 0];
    cat.valuesBgt = [0, 0, null];
  })));

  api.setBase('orc');
  assert.deepEqual(arr(api._scenario(data).reservaAcumulada), [2200000, 2200000, null]);
});

// ─── RUNWAY NO CLIENTE ───────────────────────────────────────────────────────

function comLiquidez(d, disponivel) {
  d.liquidez = { caixa: disponivel, folgaCredito: 0, disponivel };
  // Mesma folga na leitura por conta, quando o teste já montou a janela diária.
  if (d.accountCash) d.accountCash.accounts[0].balance = disponivel;
  return d;
}

// A janela diária do runway é a leitura por conta: uma conta bancária só, com o
// saldo igual à liquidez de `comLiquidez` e sem limite — a folga é a mesma, e os
// eventos são as linhas da tabela, todos nessa conta.
function comJanelaDiaria(d, rows = []) {
  d.asOf = '2026-08-08';
  d.projecaoFim = '2026-10-07';
  d.projecaoIndisponivel = false;
  d.projecao = rows;
  d.accountCash = {
    asOf: d.asOf, end: d.projecaoFim,
    accounts: [{ id: 'conta', name: 'Conta', tipo: 'caixa', balance: d.liquidez ? d.liquidez.disponivel : 0, limite: 0 }],
    events: rows.map((row, i) => ({ id: `e${i}`, account: 'conta', ...row })),
    cardBills: [], undatedCards: [], salary: null,
  };
  return d;
}

test('runway aplica débito antes do salário no mesmo dia e detecta o primeiro cruzamento', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000), [
    { date: '2026-08-10', name: 'Salário', amount: 10000, cumulative: 15000 },
    { date: '2026-08-10', name: 'Aluguel', amount: -5000, cumulative: 10000 },
  ]);
  data.kpis.saldoHoje = 5000; // piso 1.000; débito leva a zero antes do salário

  const runway = api._scenario(data).runway;
  assert.equal(runway.source, 'daily');
  assert.equal(runway.date, '2026-08-10');
  assert.equal(runway.month, null);
  assert.equal(runway.piso, 1000);
  assert.equal(runway.fundo, 0);
  assert.equal(runway.folgaNoFundo, -1000);
  assert.equal(runway.precisionReduced, false);
});

test('sem cruzamento diário, runway começa no mês que contém o fim dos 60 dias', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000));
  data.kpis.saldoHoje = 5000; // piso 1.000
  data.months = [
    { ym: 202608, label: 'Ago', acumulado: 0 },
    { ym: 202609, label: 'Set', acumulado: 500 },
    { ym: 202610, label: 'Out', acumulado: 750 },
    { ym: 202611, label: 'Nov', acumulado: 2000 },
  ];
  data.cumulative = data.months.map(m => m.acumulado);

  const runway = api._scenario(data).runway;
  assert.equal(runway.source, 'monthly');
  assert.equal(runway.date, null);
  assert.equal(runway.month.ym, 202610,
    'agosto/setembro pertencem ao horizonte diário e não são reavaliados');
  assert.equal(runway.precisionReduced, false);
});

test('falha diária usa todos os fechamentos mensais e marca precisão reduzida', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000));
  data.kpis.saldoHoje = 5000; // piso 1.000
  data.projecaoIndisponivel = true;
  data.accountCash = null; // a leitura por conta falhou: sem janela diária
  data.months = [
    { ym: 202608, label: 'Ago', acumulado: 500 },
    { ym: 202609, label: 'Set', acumulado: 2000 },
  ];
  data.cumulative = data.months.map(m => m.acumulado);

  const runway = api._scenario(data).runway;
  assert.equal(runway.source, 'monthly');
  assert.equal(runway.month.ym, 202608);
  assert.equal(runway.precisionReduced, true);
});

test('runway mensal preserva cruzamento no prefixo numérico antes de uma lacuna posterior', () => {
  const api = loadProj();
  const data = comLiquidez(makeData(), 4000);
  data.kpis.saldoHoje = 5000; // piso 1.000
  data.projecaoIndisponivel = true;
  data.months = [
    { ym: 202608, label: 'Ago', acumulado: 500 },
    { ym: 202609, label: 'Set', acumulado: null },
    { ym: 202610, label: 'Out', acumulado: -9000 },
  ];
  data.cumulative = data.months.map(month => month.acumulado);

  const runway = api._scenario(data).runway;
  assert.equal(runway.source, 'monthly');
  assert.equal(runway.month.ym, 202608,
    'um null posterior não pode apagar o cruzamento financeiro já conhecido');
  assert.equal(runway.precisionReduced, true);
});

test('runway para na primeira lacuna e não usa um cruzamento numérico depois dela', () => {
  const api = loadProj();
  const data = comLiquidez(makeData(), 4000);
  data.kpis.saldoHoje = 5000; // piso 1.000
  data.projecaoIndisponivel = true;
  data.months = [
    { ym: 202608, label: 'Ago', acumulado: 2500 },
    { ym: 202609, label: 'Set', acumulado: null },
    { ym: 202610, label: 'Out', acumulado: 500 },
  ];
  data.cumulative = data.months.map(month => month.acumulado);

  const cen = api._scenario(data);
  assert.equal(cen.runway.month, null, 'Out está além da primeira lacuna e é indeterminado');
  assert.equal(cen.runway.budgetHorizonIncomplete, true);
  assert.equal(cen.runway.horizonThrough.month.ym, 202608);
});

test('âncora mensal indisponível não participa do runway depois da janela diária', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000));
  data.kpis.saldoHoje = 5000;
  data.kpis.saldoBase = null;
  data.months = [{ ym: 202610, label: 'Out', acumulado: 500 }];
  data.cumulative = [500];

  assert.equal(api._scenario(data).runway, null,
    'o fechamento ancorado em zero após falha não pode anunciar estouro');
});

test('payload antigo conserva runway mensal e o alias de liquidez antigo', () => {
  const api = loadProj();
  const data = comLiquidez(makeData(), 6000); // hoje −5.000, piso −11.000
  data.kpis.saldoHoje = -5000;

  const runway = api._scenario(data).runway;
  assert.equal(runway.piso, -11000);
  assert.equal(runway.date, null);
  assert.equal(runway.month, null);
  assert.equal(runway.precisionReduced, true,
    'sem datas do servidor o browser não inventa um corte local');
});

test('payload antigo ainda anuncia cruzamento mensal com precisão reduzida', () => {
  const api = loadProj();
  const data = comLiquidez(makeData(), 4000);
  data.kpis.saldoHoje = 5000;
  data.months = [{ ym: 202608, label: 'Ago', acumulado: 500 }];
  data.cumulative = [500];
  api.setRenderRefs({ head: {}, period: { textContent: '' } });

  const runway = api._scenario(data).runway;
  assert.equal(runway.month.ym, 202608);
  assert.equal(runway.precisionReduced, true);
  api._renderHead(data, api._scenario(data));
  assert.match(api.headCalls.at(-1).ctxHtml, /crédito acaba em Ago\/26 · precisão mensal/);
});

test('sem dado de liquidez o runway é nulo — o card cai no fundo do caixa', () => {
  const api = loadProj();
  const cen = api._scenario(makeData());
  assert.equal(cen.runway, null);
});

test('runway exige saldoHoje: sem a âncora não há queda a medir', () => {
  const api = loadProj();
  const data = comLiquidez(makeData(), 6000);
  data.kpis.saldoHoje = null;
  assert.equal(api._scenario(data).runway, null);
});

test('runway diário usa as linhas recomputadas do cenário what-if', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000), [
    { date: '2026-08-10', name: 'Viagem', catId: 'viagem', amount: -5000, cumulative: 0 },
    { date: '2026-08-15', name: 'Salário', catId: null, amount: 10000, cumulative: 10000 },
  ]);
  data.kpis.saldoHoje = 5000; // piso 1.000

  assert.equal(api._scenario(data).runway.date, '2026-08-10');
  api.disable(['viagem']);
  const runway = api._scenario(data).runway;
  assert.equal(runway.date, null, 'a despesa desligada não cruza o piso');
  assert.equal(runway.month, null);
  assert.equal(runway.fundo, 5000, 'o fundo é recomposto a partir da âncora diária');
});

test('runway diário parte de saldoHoje mesmo quando o cumulative sugere outra âncora', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000), [
    // `cumulative - amount` sugere 10.000, mas o snapshot canônico é 5.000.
    // Piso = 1.000; aplicar o débito ao saldoHoje leva a zero e cruza o piso.
    { date: '2026-08-10', name: 'Aluguel', amount: -5000, cumulative: 5000 },
  ]);
  data.kpis.saldoHoje = 5000;

  const runway = api._scenario(data).runway;
  assert.equal(runway.source, 'daily');
  assert.equal(runway.date, '2026-08-10');
  assert.equal(runway.month, null);
  assert.equal(runway.piso, 1000);
  assert.equal(runway.fundo, 0);
  assert.equal(runway.folgaNoFundo, -1000);
  assert.equal(runway.precisionReduced, false);
});

test('hero preserva estouro diário definitivo mesmo com Orçado parcial', () => {
  const api = loadForecast();
  const data = makeDataBase();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null;
  data.buckets[0].groups[0].cats[0].valuesBgt = [1000, null, 1000];
  data.buckets[0].groups[0].cats[1].valuesBgt = [500, null, 500];
  comJanelaDiaria(comLiquidez(data, 4000), [
    { date: '2026-08-10', name: 'Aluguel', amount: -5000, cumulative: 0 },
  ]);
  data.kpis.saldoHoje = 5000;
  api.setBase('orc');
  api.setRenderRefs({ head: {}, period: { textContent: '' } });

  const cen = api._scenario(data);
  assert.equal(cen.runway.source, 'daily');
  api._renderHead(data, cen);

  const model = api.headCalls.at(-1);
  assert.equal(model.label, 'orçamento incompleto');
  assert.equal(model.value, '—');
  assert.equal(model.judgment, 'neg');
  assert.match(model.ctxHtml, /crédito acaba em 10\/08/);
});

test('cabeçalho diz quando o crédito acaba, esgotado ou não acaba — com o caixa de hoje', () => {
  const api = loadProj();
  // Caixa de hoje −2.000 (dívida de cartão incluída), folga de 3.000 até o piso.
  const data = comJanelaDiaria(comLiquidez(makeData(), 3000), [
    { date: '2026-08-09', name: 'Luz', amount: -1000, cumulative: -3000 },
    { date: '2026-08-12', name: 'Condomínio', amount: -2500, cumulative: -5500 },
  ]);
  data.kpis.saldoHoje = -2000;
  api.setRenderRefs({ head: {}, period: { textContent: '' } });
  api._renderHead(data, api._scenario(data));
  const ctx = () => api.headCalls.at(-1).ctxHtml.replace(/\u00A0/g, ' ');
  // O sinal do caixa está no número: "caixa já está negativo" não volta.
  assert.match(ctx(), /^crédito acaba em 12\/08 · caixa hoje <b>[^<]+<\/b>$/);

  // Sem folga hoje: caixa + cheque especial já zerados.
  comLiquidez(data, 0);
  api._renderHead(data, api._scenario(data));
  assert.match(ctx(), /^crédito esgotado · caixa hoje /);

  // Folga que cobre a janela inteira.
  comLiquidez(data, 100000);
  api._renderHead(data, api._scenario(data));
  assert.match(ctx(), /^crédito não acaba no período · caixa hoje /);
  assert.doesNotMatch(ctx(), /caixa já está negativo|caixa acaba|em BRL|liquidez preservada/);
});

test('hero anuncia o runway diário e a indisponibilidade em frases explícitas', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000), [
    { date: '2026-08-10', name: 'Aluguel', amount: -5000, cumulative: 0 },
  ]);
  data.kpis.saldoHoje = 5000;
  api.setRenderRefs({ head: {}, period: { textContent: '' } });
  api._renderHead(data, api._scenario(data));
  assert.match(api.headCalls.at(-1).ctxHtml, /crédito acaba em 10\/08/);

  data.kpis.saldoHoje = null;
  data.liquidez = null;
  api._renderHead(data, api._scenario(data));
  assert.match(api.headCalls.at(-1).ctxHtml, /liquidez indisponível/);
});

test('hero marca precisão mensal somente no fallback diário', () => {
  const api = loadProj();
  const data = comJanelaDiaria(comLiquidez(makeData(), 4000));
  data.kpis.saldoHoje = 5000;
  data.projecaoIndisponivel = true;
  data.accountCash = null; // a leitura por conta falhou: sem janela diária
  data.months = [{ ym: 202608, label: 'Ago', acumulado: 500 }];
  data.cumulative = [500];
  api.setRenderRefs({ head: {}, period: { textContent: '' } });

  api._renderHead(data, api._scenario(data));

  assert.match(api.headCalls.at(-1).ctxHtml, /crédito acaba em Ago\/26 · precisão mensal/);
});

test('erro da projeção diária rende erro local; lista vazia continua sendo estado vazio', () => {
  const api = loadProj();
  const card = { innerHTML: '' };
  api.setRenderRefs({ projecao: card });

  api._renderProjecao([], true);
  assert.match(card.innerHTML, /data-history-state="error"/);
  assert.match(card.innerHTML, /Não foi possível carregar/);
  assert.doesNotMatch(card.innerHTML, /Sem agendamentos/);

  api._renderProjecao([], false);
  assert.match(card.innerHTML, /Sem agendamentos nos próximos 60 dias/);
  assert.doesNotMatch(card.innerHTML, /data-history-state="error"/);
});

// Saldo bancário por conta nos 60 dias (T2). A visão entra no cenário: bloco
// que lê do payload cru fica para trás quando uma categoria sai do what-if.
function comContas(data) {
  data.accountCash = {
    asOf: '2026-08-10', end: '2026-10-09',
    accounts: [{ id: 'a', name: 'Conta A', tipo: 'caixa', balance: 5000, limite: 2000 },
      { id: 'card', name: 'Cartão', tipo: 'cartao', balance: -3000, limite: null }],
    events: [
      { id: 'v', kind: 'schedule', name: 'Viagem', date: '2026-08-12', amount: -6000, account: 'a', catId: 'viagem', category: '✈️ Viagem' },
      { id: 's', kind: 'schedule', name: 'Salário', date: '2026-08-25', amount: 9000, account: 'a', catId: null, category: 'Salário' },
    ],
    cardBills: [{ cardId: 'card', name: 'Cartão', date: '2026-08-20', amount: 3000, estimated: true, cycle: 'open' }],
    undatedCards: [],
    salary: { id: 's', name: 'Salário', date: '2026-08-25', overdue: false, originalDueDate: '2026-08-25' },
  };
  return data;
}

test('visão por conta entra no cenário: categoria desligada sai do saldo da conta e da soma', () => {
  const api = loadProj();
  const data = comContas(makeData());
  let contas = api._scenario(data).contas;
  assert.equal(contas.accounts[0].own.minimum, -1000);
  assert.equal(contas.bank.own.minimum, -4000);

  api.disable(['viagem']);
  contas = api._scenario(data).contas;
  assert.equal(contas.accounts[0].own.minimum, 5000);
  assert.equal(contas.accounts[0].own.points[0].off, true);
  assert.equal(contas.bank.own.minimum, 2000);
  // O payload não muda: o cenário é uma leitura.
  assert.equal(data.accountCash.events[0].off, undefined);
});

test('visão por conta: sem a leitura não há seletor; leitura falha é aviso, nunca conta vazia', () => {
  const api = loadProj();
  const card = { innerHTML: '' };
  api.setRenderRefs({ projecao: card });
  const data = makeData();
  api._renderProjecao([], false, api._cashContext(data, api._scenario(data)));
  assert.doesNotMatch(card.innerHTML, /fc-cash-view/);
  // Sem seletor, a nota não aponta para uma visão que a página não oferece.
  assert.match(card.innerHTML, /Sem agendamentos nos próximos 60 dias/);
  assert.doesNotMatch(card.innerHTML, /aparece na visão Saldo bancário/);

  data.accountCash = null;
  api._renderProjecao([], false, api._cashContext(data, api._scenario(data)));
  assert.match(card.innerHTML, /Saldo bancário por conta indisponível/);
  assert.match(card.innerHTML, /Sem agendamentos nos próximos 60 dias/);
  assert.doesNotMatch(card.innerHTML, /aparece na visão Saldo bancário/);
});

test('visão por conta: a conta diz quando fica negativa, o limite e a fatura sem pagador; a soma leva a fatura', () => {
  const api = loadProj();
  const card = { innerHTML: '' };
  api.setRenderRefs({ projecao: card });
  const data = comContas(makeData());
  const render = () => api._renderProjecao([], false, api._cashContext(data, api._scenario(data)));

  api.setCashView('a');
  render();
  assert.match(card.innerHTML, /<option value="a" selected>Conta A<\/option>/);
  assert.match(card.innerHTML.replace(/<[^>]*>/g, ''), /Fica negativo em 12\/08, com Viagem\. Menor saldo: -1000 em 12\/08\./);
  assert.match(card.innerHTML, /Limite do cheque especial, fora do saldo: R\$ 2000\./);
  assert.match(card.innerHTML, /Sem conta pagadora, fora desta conta: Fatura Cartão · 20\/08 · R\$ 3000 \(estimada\)/);
  assert.match(card.innerHTML, /Próximo salário em 25\/08\./);
  assert.match(card.innerHTML, /a receita entra antes da despesa/);
  assert.doesNotMatch(card.innerHTML, /fc-estimate-badge/, 'a fatura não é linha da conta');

  api.setCashView('bancos');
  render();
  assert.match(card.innerHTML, /Menor saldo: -4000 em 20\/08\./);
  assert.match(card.innerHTML, /Fatura Cartão<\/span>.*fc-estimate-badge/s);
  assert.match(card.innerHTML, /Em vermelho: crédito esgotado\./);
  assert.match(card.innerHTML, /crédito esgotado: R\$ 2000 além do limite/);
  assert.doesNotMatch(card.innerHTML, /Sem conta pagadora/);

  // Conta que não existe mais (link antigo) volta à visão padrão.
  api.setCashView('apagada');
  render();
  assert.match(card.innerHTML, /<option value="bancos" selected>/);
  assert.match(card.innerHTML, /Menor saldo: -4000 em 20\/08\./);
});

test('visão por conta: a seção abre em Saldo bancário; a de caixa fica por último e diz o que soma', () => {
  const api = loadProj();
  const card = { innerHTML: '' };
  api.setRenderRefs({ projecao: card });
  const data = comContas(makeData());
  const render = () => api._renderProjecao([], false, api._cashContext(data, api._scenario(data)));

  render();
  assert.match(card.innerHTML, /Saldo nos próximos 60 dias/);
  assert.match(card.innerHTML, /<option value="bancos" selected>Saldo bancário · sem cartões<\/option>/);
  assert.deepEqual([...card.innerHTML.matchAll(/<option value="([^"]*)"/g)].map(m => m[1]), ['bancos', 'a', 'caixa']);
  assert.match(card.innerHTML, /a receita entra antes da despesa/);
  assert.match(card.innerHTML, /Em vermelho: crédito esgotado\./);
  assert.match(card.innerHTML, /o saldo bancário a cada agendamento, lançamento futuro e fatura de cartão/);
  assert.doesNotMatch(card.innerHTML, /aparece na visão Saldo bancário/);

  api.setCashView('caixa');
  render();
  assert.match(card.innerHTML, /<option value="caixa" selected>Caixa · com cartões<\/option>/);
  assert.match(card.innerHTML, /Soma as contas do orçamento, com cartões: a compra no cartão entra no dia da compra/);
  assert.match(card.innerHTML, /O dia em que o limite do cheque especial é ultrapassado aparece na visão Saldo bancário\./);
  assert.match(card.innerHTML, /o caixa a cada agendamento e lançamento futuro/);
  assert.doesNotMatch(card.innerHTML, /Em vermelho/);
  assert.match(card.innerHTML, /Sem agendamentos nos próximos 60 dias/);

  api.setCashView('a');
  render();
  assert.match(card.innerHTML, /o saldo desta conta a cada agendamento e lançamento futuro/);
});

test('agenda de 60 dias: crédito primeiro no dia, com acumulado na ordem exibida', () => {
  const api = loadProj();
  const card = { innerHTML: '' };
  api.setRenderRefs({ projecao: card });
  const data = comContas(makeData());
  data.accountCash.events = [
    { id: 'd', name: 'Débito', date: '2026-08-12', amount: -6000, account: 'a' },
    { id: 'c', name: 'Crédito', date: '2026-08-12', amount: 9000, account: 'a' },
    { id: 'next', name: 'Próximo dia', date: '2026-08-13', amount: 1000, account: 'a' },
  ];
  data.accountCash.cardBills = [];
  const cen = api._scenario(data);
  const original = JSON.stringify(cen.contas);

  for (const view of ['bancos', 'a']) {
    api.setCashView(view);
    api._renderProjecao([], false, api._cashContext(data, cen));
    const names = [...card.innerHTML.matchAll(/class="txn-desc-text trunc">([^<]+)/g)].map(m => m[1]);
    assert.deepEqual(names, ['Crédito', 'Débito', 'Próximo dia']);
    const balances = [...card.innerHTML.matchAll(/class="num prv val-(?:pos|neg)">([^<]+)/g)]
      .map(m => m[1]).filter((_, i) => i % 2 === 1);
    assert.deepEqual(balances, ['+R$ 14000', '+R$ 8000', '+R$ 9000']);
  }
  assert.equal(JSON.stringify(cen.contas), original, 'a exibição preserva o cálculo dos alertas');
});

test('visão por conta: conta sem movimento mantém o seletor e o estado da conta', () => {
  const api = loadProj();
  const card = { innerHTML: '' };
  api.setRenderRefs({ projecao: card });
  const data = comContas(makeData());
  data.accountCash.accounts.push({ id: 'b', name: 'Conta B', tipo: 'caixa', balance: -700, limite: 500 });
  api.setCashView('b');
  api._renderProjecao([], false, api._cashContext(data, api._scenario(data)));
  assert.match(card.innerHTML, /fc-cash-view/);
  assert.match(card.innerHTML.replace(/<[^>]*>/g, ''), /Saldo já negativo hoje\. Menor saldo: -700 hoje\./);
  assert.match(card.innerHTML, /Limite do cheque especial, fora do saldo: R\$ 500, já ultrapassado hoje\./);
  assert.match(card.innerHTML, /Nenhum agendamento ou lançamento futuro nesta conta/);
});

// ─── Operações do cenário (T6): a página inteira segue a vista do modelo ─────
// O modelo (web/cenario-model.js) tem os próprios testes; aqui o que se trava é
// a página: as séries mensais recompostas, o juízo dos 60 dias e o texto.

const cut = { id: 'op1', type: 'category', catId: 'cinema', name: 'Cinema', mode: 'amount', value: -400,
  fromYm: 202608, toYm: 202612 };

test('sem operação a vista do cenário é o próprio payload, e o cenário não fica ativo', () => {
  const api = loadProj();
  const data = makeData();
  assert.equal(api._cenarioView(data), data);
  assert.equal(api._scenario(api._cenarioView(data)).ativo, false);
});

test('operação recalcula despesa, saldo e acumulado mesmo sem categoria desligada', () => {
  const api = loadProj();
  api.setOps([cut]);
  const cen = api._scenario(api._cenarioView(makeData()));
  assert.equal(cen.ativo, true);
  // Cinema cai 400 em agosto e dezembro; janeiro fica como estava.
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [2600, 2600, 3000]);
  assert.deepEqual(arr(cen.cumulative), [2400, 9800, 16800]);
  assert.equal(cen.despesaTotal, 8200);
  assert.equal(cen.saldo12m, 16800);
});

test('operação e categoria desligada compõem: o corte numa categoria desligada não conta', () => {
  const api = loadProj();
  api.setOps([cut]);
  api.disable(['cinema']);
  const cen = api._scenario(api._cenarioView(makeData()));
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [2000, 2000, 2000]);
  assert.equal(api.results()[0].noEffect, true);
  assert.deepEqual(arr(api._opNotes(api.results()[0], cen)), ['sem efeito: a categoria está fora do cenário']);
});

test('compra parcelada entra na despesa do mês de cada parcela e nos 60 dias', () => {
  const api = loadProj();
  const data = Object.assign(makeData(), {
    asOf: '2026-08-10', projecaoFim: '2026-10-09',
    projecao: [{ id: 's1', kind: 'schedule', date: '2026-08-20', originalDueDate: '2026-08-20', name: 'Luz',
      amount: -300, cumulative: -5300, catId: 'cinema' }],
  });
  api.setOps([{ id: 'op2', type: 'extra', name: 'Sofá', total: 1000, direction: 'out', date: '2026-08-15',
    accountId: null, catId: 'viagem', count: 3 }]);
  const cen = api._scenario(api._cenarioView(data));
  // 334 em agosto; setembro e outubro não estão na janela mensal desta fixture.
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [3334, 3000, 3000]);
  assert.deepEqual(arr(cen.projecao.map(p => [p.name, p.amount, p.cumulative])),
    [['Sofá (1/3)', -334, -5334], ['Luz', -300, -5634], ['Sofá (2/3)', -333, -5967]]);
  assert.equal(api.results()[0].beyondMonths, true);
  assert.match(api._opText(api.results()[0], data), /^Sofá: R\$ 1000 em 3×, a primeira em 15\/08$/);
  assert.deepEqual(arr(api._opNotes(api.results()[0], cen)),
    ['1 parcela fica depois dos 60 dias', 'parte fica depois do último mês da projeção']);
});

test('agendamento que "não acontece" sai do acumulado dos 60 dias e continua na lista', () => {
  const api = loadProj();
  const data = Object.assign(makeData(), {
    asOf: '2026-08-10', projecaoFim: '2026-10-09',
    projecao: [
      { id: 's1', kind: 'schedule', date: '2026-08-20', originalDueDate: '2026-08-20', name: 'Luz',
        amount: -300, cumulative: -5300, catId: 'cinema' },
      { id: 's2', kind: 'schedule', date: '2026-08-25', originalDueDate: '2026-08-25', name: 'Curso',
        amount: -500, cumulative: -5800, catId: 'viagem' },
    ],
  });
  api.setOps([{ id: 'op3', type: 'event', scheduleId: 's1', originalDueDate: '2026-08-20', baseDate: '2026-08-20',
    baseAmount: -300, name: 'Luz', skip: true }]);
  const cen = api._scenario(api._cenarioView(data));
  assert.deepEqual(arr(cen.projecao.map(p => [p.name, p.off, p.cumulative])),
    [['Luz', true, -5000], ['Curso', false, -5500]]);
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [2700, 3000, 3000]);
  assert.equal(api._opText(api.results()[0], data), 'Luz de 20/08: não acontece');
});

test('operação cujo alvo mudou fica para rever e a página volta a ser a do servidor', () => {
  const api = loadProj();
  const data = Object.assign(makeData(), { projecao: [] });
  api.setOps([{ id: 'op4', type: 'event', scheduleId: 'sumiu', originalDueDate: '2026-08-20',
    baseDate: '2026-08-20', baseAmount: -300, name: 'Luz', skip: true }]);
  const cen = api._scenario(api._cenarioView(data));
  assert.deepEqual(arr(cen.months.map(m => m.despesa)), [3000, 3000, 3000]);
  assert.match(api._opNotes(api.results()[0], cen)[0], /^rever: /);
  assert.equal(cen.ativo, false, 'nada aplicado: a página não se diz em cenário');
});

test('a comparação reaproveita o que o render já calculou para a alternativa ativa', t => {
  const context = pageContext();
  const api = loadForecastFromContext(context);
  const model = context.window.CenarioModel;
  api.setAlternatives([[], []]);
  const apply = t.mock.method(model, 'compare');
  const data = makeData();
  const computed = { view: data, results: [], cen: { marca: 'do render' } };
  const columns = api._comparisonColumns(data, computed);
  assert.equal(columns.length, 3, 'situação atual, A e B');
  assert.equal(columns[2].cen, computed.cen, 'a ativa é a do render');
  assert.equal(apply.mock.calls[0].arguments[1].length, 1, 'só as outras são recalculadas');
});
