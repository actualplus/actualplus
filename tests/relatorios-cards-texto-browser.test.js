'use strict';
require('./_setup');

/**
 * RELATÓRIOS · par de cards de texto (Indicadores | Concentração de gastos).
 *
 * Na grade de 2 colunas os dois cards só de texto ficam na MESMA linha (a
 * última) e os gráficos formam pares entre si; nenhum card de texto divide a
 * linha com um gráfico. O HTML da grade vem de `web/partials/relatorios.html`
 * e o miolo dos dois cards, dos renderers reais — nada é cópia.
 */
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness.js');
const { loadRelatorios } = require('./_relatorios-harness.js');

const ORDEM = [
  'rel-saldo-acumulado', 'rel-receita-despesa', 'rel-orcado-realizado', 'rel-patrimonio',
  'rel-taxa-poupanca', 'rel-rigidez', 'rel-receita-mix', 'rel-xfers',
  'rel-indicadores', 'rel-concentracao',
];

const partial = fs.readFileSync(path.join(__dirname, '..', 'web', 'partials', 'relatorios.html'), 'utf8');
const gridHtml = partial.match(/<div class="rel-charts-grid">[\s\S]*?\n        <\/div>\n/)[0]
  .replace(/\{\{[^}]*\}\}/g, 'x');

function mes(key) {
  return { month: key, hasData: true, incomeEffective: 1234567, totalOperational: 987654,
    investSpent: 100000, reservaSpent: 50000, contributionsAvailable: true };
}
const MESES = Array.from({ length: 12 }, (_, i) => mes(`2026-${String(i + 1).padStart(2, '0')}`));
const CONC = {
  windowMonths: 12, totalTxns: 412, n50: 23, n50Share: 23 / 412, top10Share: 0.34,
  largest: Array.from({ length: 10 }, (_, i) => ({
    date: '2026-02-14', description: 'Lançamento grande ' + i, amount: -1234500 - i })),
};

function miolo(render, arg) {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { indicadores: host, concentracao: host } });
  api[render](arg);
  return host.innerHTML;
}

/** @param {any} page @param {{semConcentracao?: boolean}} [opts] */
async function montar(page, { semConcentracao = false } = {}) {
  await page.setContent(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
    <main class="db-main"><div class="db-scroll"><div class="db-inner">${gridHtml}</div></div></main></body></html>`);
  await addAppCss(page);
  await page.evaluate(({ ind, conc, orc, semConc }) => {
    document.getElementById('rel-indicadores').innerHTML = ind;
    if (!semConc) document.getElementById('rel-concentracao').innerHTML = conc;
    document.getElementById('rel-orcado-realizado').innerHTML = orc;
  }, {
    ind: miolo('renderIndicadores', MESES), conc: miolo('renderConcentracao', CONC),
    orc: '<div class="card"><p>Orçado × realizado</p><div style="height:200px"></div></div>',
    semConc: semConcentracao,
  });
}

const posicoes = page => page.evaluate(ids => Object.fromEntries(ids.map(id => {
  const r = document.getElementById(id).getBoundingClientRect();
  return [id, { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }];
})), ORDEM);

test('RELATÓRIOS · a ordem dos cards no HTML é a combinada', () => {
  const ids = [...gridHtml.matchAll(/<div id="(rel-[a-z-]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids, ORDEM);
});

test('RELATÓRIOS · 1440: Indicadores e Concentração dividem a linha; gráficos pareiam entre si', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await montar(page);
  if (process.env.CAPTURAS) await page.screenshot({ path: process.env.CAPTURAS + '/1440.png', fullPage: true });
  const p = await posicoes(page);
  assert.equal(p['rel-indicadores'].top, p['rel-concentracao'].top, 'mesmo top');
  assert.ok(p['rel-indicadores'].left < p['rel-concentracao'].left, 'colunas diferentes');
  for (let i = 0; i < ORDEM.length; i += 2) {
    const [a, b] = [p[ORDEM[i]], p[ORDEM[i + 1]]];
    assert.equal(a.top, b.top, `${ORDEM[i]} e ${ORDEM[i + 1]} na mesma linha`);
    assert.ok(a.left < b.left);
  }
  // Nenhum card de texto na linha de um gráfico.
  const textos = new Set(['rel-indicadores', 'rel-concentracao']);
  for (const id of ORDEM.filter(i => !textos.has(i))) {
    for (const t2 of textos) assert.notEqual(p[id].top, p[t2].top, `${id} ao lado de ${t2}`);
  }

  // Mesma altura na linha; com a lista aberta, Indicadores segue no topo.
  const antes = await page.evaluate(() => document.querySelector('#rel-indicadores .rel-stat-val').getBoundingClientRect().top
    - document.getElementById('rel-indicadores').getBoundingClientRect().top);
  await page.$eval('#rel-concentracao .glist-more', el => { /** @type {HTMLDetailsElement} */ (el).open = true; });
  const q = await posicoes(page);
  assert.equal(q['rel-indicadores'].height, q['rel-concentracao'].height, 'mesma altura da linha');
  assert.ok(q['rel-concentracao'].height > p['rel-concentracao'].height, 'a lista alongou o card');
  const depois = await page.evaluate(() => document.querySelector('#rel-indicadores .rel-stat-val').getBoundingClientRect().top
    - document.getElementById('rel-indicadores').getBoundingClientRect().top);
  assert.equal(depois, antes, 'números de Indicadores não se movem com a lista aberta');
  if (process.env.CAPTURAS) await page.screenshot({ path: process.env.CAPTURAS + '/1440-lista-aberta.png', fullPage: true });
  await assertNoOverflow(page, { label: 'Relatórios @1440' });
  await page.close();
});

test('RELATÓRIOS · 1440: sem a Concentração, Indicadores ocupa a linha inteira', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await montar(page, { semConcentracao: true });
  const p = await posicoes(page);
  const largura = p['rel-saldo-acumulado'].width + (p['rel-receita-despesa'].left - p['rel-saldo-acumulado'].left - p['rel-saldo-acumulado'].width) + p['rel-receita-despesa'].width;
  assert.ok(Math.abs(p['rel-indicadores'].width - largura) <= 1, 'largura inteira');
  await page.close();
});

test('RELATÓRIOS · 390: uma coluna, na ordem nova', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  await montar(page);
  const p = await posicoes(page);
  const lefts = new Set(ORDEM.map(id => p[id].left));
  assert.equal(lefts.size, 1, 'todos na mesma coluna');
  const tops = ORDEM.map(id => p[id].top);
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b), 'ordem vertical = ordem nova');
  assert.equal(new Set(tops).size, ORDEM.length);
  if (process.env.CAPTURAS) await page.screenshot({ path: process.env.CAPTURAS + '/390.png', fullPage: true });
  await assertNoOverflow(page, { label: 'Relatórios @390' });
  await page.close();
});
