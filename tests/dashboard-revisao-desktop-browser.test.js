'use strict';
require('./_setup');

// Dashboard no desktop: parcela uma de cada vez sem cobrir valor, expansor no
// fim da lista, atraso junto do nome, chat fora da coluna Valor, legenda da
// rosca, nota de reembolso, gráfico de Saldo e documento mascarado.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard } = require('./_dashboard-harness.js');
const { cheio, abrirExpansores, TRANSACTIONS } = require('./_dashboard-revisao-fixtures.js');
const { openTransactionsPage } = require('./_transacoes-harness.js');

async function abrir(t, width) {
  const page = await _loadDashboard(t, { width, height: 900 }, cheio.payload, cheio.opts(width));
  await cheio.pronto(page);
  return page;
}

const caixas = locator => locator.evaluateAll(els => els.map(el => {
  const { left, right, top, bottom } = el.getBoundingClientRect();
  return { left, right, top, bottom };
}));

const cruza = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

for (const width of [1024, 1440]) {
  test(`parcela a ${width}px: uma aberta por vez, presa ao selo e sem cobrir valor`, async t => {
    const page = await abrir(t, width);
    const chips = page.locator('#dash-today .txn-installment > summary');
    const abertos = page.locator('#dash-content details.txn-installment[open]');
    for (const i of [0, 1, 2]) {
      await chips.nth(i).click();
      assert.equal(await abertos.count(), 1, `abrir o ${i + 1}º fecha os outros`);
      const [chip] = await caixas(chips.nth(i));
      const [panel] = await caixas(abertos.locator('.txn-installment-panel'));
      assert.ok(Math.abs(panel.right - chip.left) < 2, 'painel encostado no selo');
      assert.ok(Math.abs(panel.top - chip.top) < 2, 'painel na altura da linha');
      const colunas = await caixas(page.locator(
        '#dash-today .dash-today-category, #dash-today .dash-today-row > span:last-child'));
      assert.deepEqual(colunas.filter(c => cruza(c, panel)), [], 'categoria e valor livres');
    }
    await page.keyboard.press('Escape');
    assert.equal(await abertos.count(), 0, 'Esc fecha');
    await chips.nth(0).click();
    await page.locator('#dash-today .upc-hd').click();
    assert.equal(await abertos.count(), 0, 'clique fora fecha');
  });

  test(`agenda a ${width}px: "mostrar menos" no fim e atraso junto do nome`, async t => {
    const page = await abrir(t, width);
    await abrirExpansores(page);
    const [menos] = await caixas(page.locator('#dash-upcoming .glist-more > summary'));
    const linhas = await caixas(page.locator('#dash-upcoming .sched-row'));
    assert.ok(linhas.every(l => l.bottom <= menos.top + 1), 'o resumo vem depois da última linha');
    const late = page.locator('#dash-upcoming .sched-row', { hasText: 'Energia' });
    const [nome] = await caixas(late.locator('.sched-name-text'));
    const [selo] = await caixas(late.locator('.sched-label'));
    assert.ok(selo.left - nome.right <= 12, `selo a ${selo.left - nome.right}px do nome`);
  });

  test(`chat a ${width}px não passa sobre a coluna Valor`, async t => {
    const page = await abrir(t, width);
    const [fab] = await caixas(page.locator('.pergunte-fab'));
    const valores = await caixas(page.locator('#dash-today .dash-today-row > span:last-child'));
    assert.ok(valores.every(v => v.right <= fab.left), 'valor termina antes do botão');
  });

  test(`rosca a ${width}px: rótulos inteiros, ícone em coluna própria e nota clara`, async t => {
    const page = await abrir(t, width);
    const labels = page.locator('#dash-content .destino-leg-lbl');
    const cortados = await labels.evaluateAll(els => els.filter(el =>
      el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).length);
    assert.equal(cortados, 0);
    const inicios = await caixas(labels.locator('.destino-leg-name'));
    assert.ok(inicios.every(n => Math.abs(n.left - inicios[0].left) < 1), 'nomes alinhados');
    const nota = (await page.locator('#dash-content .destino-note').innerText()).replace(/\s/g, ' ');
    assert.match(nota, /Voltou mais do que se gastou/);
    assert.match(nota, /Saúde \(\+R\$ 465,05\)/);
    assert.doesNotMatch(nota, /abatimento|−/);
  });
}

test('descrições do Dashboard não exibem CPF nem CNPJ inteiros', async t => {
  const page = await abrir(t, 1440);
  const texto = await page.locator('#dash-today').innerText();
  assert.doesNotMatch(texto, /12345678900|12345678000100|123\.456\.789/);
  assert.match(texto, /•••\.•••\.•••-00/);
});

test('gráfico de Saldo: "hoje" fica acima da grade e o zero do eixo sai sem centavos', async t => {
  const page = await abrir(t, 1440);
  await page.waitForFunction(() => !!(/** @type {any} */ (window)).Chart?.getChart(
    document.getElementById('tl-canvas')));
  const grafico = await page.evaluate(() => {
    const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('tl-canvas'));
    const fill = chart.ctx.fillText;
    let hoje = null;
    chart.ctx.fillText = function (text, x, y) {
      if (text === 'hoje') hoje = { y, baseline: this.textBaseline };
      return fill.apply(this, arguments);
    };
    chart.draw();
    chart.ctx.fillText = fill;
    return { hoje, top: chart.chartArea.top,
      ticks: chart.scales.yCum.ticks.map(tick => String(tick.label).replace(/\s/g, ' ')) };
  });
  assert.equal(grafico.hoje.baseline, 'bottom');
  assert.ok(grafico.hoje.y <= grafico.top - 3, JSON.stringify(grafico));
  assert.ok(grafico.ticks.includes('R$ 0'), grafico.ticks.join(' | '));
  assert.ok(!grafico.ticks.some(label => label.includes('0,00')), grafico.ticks.join(' | '));
});

test('Transações a 1440px: uma parcela aberta por vez, sem cobrir categoria nem valor', async t => {
  const transactions = TRANSACTIONS.map(row => ({ notes: '', payeeName: '', importedDescription: '',
    offBudget: false, transferAccount: null, flowKind: 'despesa', ...row }));
  const { browser, page } = await openTransactionsPage({ transactions },
    { viewport: { width: 1440, height: 900 } });
  t.after(() => browser.close());
  const chips = page.locator('#trx-list .txn-installment > summary');
  const abertos = page.locator('#trx-list details.txn-installment[open]');
  for (const i of [0, 1]) {
    await chips.nth(i).click();
    assert.equal(await abertos.count(), 1);
    const [panel] = await caixas(abertos.locator('.txn-installment-panel'));
    const colunas = await caixas(page.locator('#trx-list :is(.txn-cat, .txn-val)'));
    assert.deepEqual(colunas.filter(c => cruza(c, panel)), []);
  }
  assert.doesNotMatch(await page.locator('#trx-list').innerText(), /12345678900|123\.456\.789/);
});
