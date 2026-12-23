'use strict';
require('./_setup');

// Título do painel do sino, título do Resumo do Dashboard e o resumo
// enxuto do telefone.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { _loadDashboard, alertasPayload, abrirSino } = require('./_dashboard-harness.js');
const { semNbsp } = require('./_web-harness.js');
const { todayMonth, prevMonth, monthLabel } = require('../lib/format-shared.js');

const withCredit = async horizonte => ({
  ...horizonte,
  creditEnd: { date: '2026-07-20', exhausted: false, disponivel: 240030 },
});

async function baseHorizonte(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  return withCredit(await (await fetch(`http://127.0.0.1:${port}/api/horizonte`)).json());
}

const load = async (t, width, opts = {}) => _loadDashboard(t, { width, height: 900 }, undefined,
  { horizonte: await baseHorizonte(t), ...opts });

test('SINO: o painel tem o título "Alertas", as pílulas por severidade e o horário da leitura', async t => {
  const page = await load(t, 1440, { alertas: alertasPayload({
    creditEnd: { date: '2026-07-20', exhausted: false, disponivel: 240030 },
    pendencias: { unchecked: [], items: [{ source: 'saldo', id: 'saldo:a', name: 'Conta Exemplo', amount: -1500, date: '2026-07-10' }] },
    uncategorized: { count: 2, total: 1000 },
  }) });
  await abrirSino(page);
  const panel = page.locator('#alerts-panel');
  assert.equal(await panel.locator('h2.al-title').textContent(), 'Alertas');
  assert.equal(await panel.locator('.al-sev--bad').innerText(), '1');
  assert.equal(await panel.locator('.al-sev--warn').innerText(), '2');
  assert.match(await panel.locator('.al-time').innerText(), /^hoje, \d{2}:\d{2}$/);
  assert.equal(await page.getByText('Atenção', { exact: true }).count(), 0, 'o card "Atenção" saiu do Dashboard');
  assert.equal(await page.locator('#dash-alertas').count(), 0);
});

test('DASHBOARD: resumo mostra "Resumo" e o nome acessível acompanha a navegação de mês', async t => {
  const page = await load(t, 1440);
  const card = page.locator('#dash-mes-resumo .dash-summary');
  await card.waitFor();
  const title = card.locator('h2.dash-summary-title');
  const mes = todayMonth();
  assert.equal(await title.textContent(), 'Resumo', 'o mês visível fica só no cabeçalho da página');
  assert.equal(await title.getAttribute('aria-label'), `Resumo de ${monthLabel(mes, 'name')}`);
  const filete = await title.evaluate(el => getComputedStyle(el, '::after').content);
  assert.ok(['none', 'normal'].includes(filete));

  await page.locator('button[aria-label="Mês anterior"]').first().click();
  const anterior = `Resumo de ${monthLabel(prevMonth(mes), 'name')}`;
  await page.waitForFunction(label => document.querySelector('#dash-mes-resumo .dash-summary-title')
    ?.getAttribute('aria-label') === label, anterior);
  assert.equal(await title.getAttribute('aria-label'), anterior);
  assert.equal(await title.textContent(), 'Resumo');
});

test('DASHBOARD: desktop mantém rótulos longos e o resultado fica sem sinal', async t => {
  const page = await load(t, 1440);
  const cells = page.locator('#dash-mes-resumo .destino-hd-cell');
  await cells.nth(2).waitFor();
  assert.equal(await page.locator('#dash-mes-resumo .destino-hd-lbl-full').first().isVisible(), true);
  assert.equal(await page.locator('#dash-mes-resumo .destino-hd-lbl-short').first().isVisible(), false);
  const valor = semNbsp(await cells.nth(2).locator('.destino-hd-val').innerText());
  assert.match(valor, /^R\$ [\d.]+,\d{2}$/, `resultado sem + nem −: ${valor}`);
  assert.equal(await cells.nth(2).locator('.destino-hd-val').getAttribute('class').then(c => /\b(pos|neg)\b/.test(c)), true);
});

// Abaixo de 362px de contêiner o valor do Resumo desce para 13px, mas as três
// colunas continuam numa linha — inclusive com a barra de rolagem clássica de
// 15px, que deixa o contêiner em ~317px a 360px de janela.
test('DASHBOARD: resumo a 360px (contêiner < 362) fica em 13px, três colunas numa linha, mesmo com barra de rolagem clássica', async t => {
  const page = await load(t, 360);
  await page.addStyleTag({ content: '*::-webkit-scrollbar { width: 15px; height: 15px; }' });
  const header = page.locator('#dash-mes-resumo .destino-hd');
  await header.waitFor();
  // WebKit no macOS usa barra sobreposta e ignora ::-webkit-scrollbar: fixa o
  // contêiner no que a barra clássica de 15px deixaria (317px de 360).
  await page.evaluate(() => {
    const inner = /** @type {HTMLElement} */ (document.querySelector('.dash-inner'));
    if (inner.clientWidth > 320) inner.style.width = '317px';
  });
  await page.waitForFunction(() => document.querySelector('.dash-inner').clientWidth <= 320);
  // Cinco dígitos nas três colunas é o caso que aperta.
  await header.evaluate(el => {
    el.querySelectorAll('.destino-hd-val').forEach(v => { v.textContent = 'R$ 11.850,00'; });
  });
  const m = await header.evaluate(el => {
    const vals = [...el.querySelectorAll('.destino-hd-val')].map(v => { const r = document.createRange(); r.selectNodeContents(v); const b = r.getBoundingClientRect(); return [b.left, b.right]; });
    const cells = [...el.querySelectorAll('.destino-hd-cell')].map(c => c.getBoundingClientRect());
    return {
      columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
      tops: [...el.querySelectorAll('.destino-hd-cell')].map(c => Math.round(c.getBoundingClientRect().top)),
      fontSize: getComputedStyle(/** @type {HTMLElement} */ (el.querySelector('.destino-hd-val'))).fontSize,
      vals, cells,
    };
  });
  assert.equal(m.columns, 3);
  assert.equal(new Set(m.tops).size, 1, 'os três valores na mesma linha');
  assert.equal(m.fontSize, '13px');
  assert.ok(m.vals[0][1] <= m.vals[1][0] && m.vals[1][1] <= m.vals[2][0], 'valores não se tocam');
  m.vals.forEach((v, i) => assert.ok(v[0] >= m.cells[i].left - 0.5 && v[1] <= m.cells[i].right + 0.5, 'dígitos dentro da coluna'));
});

// Telefone (barra sobreposta): o contêiner mede a janela menos 28px. A 390px são
// 362px — o limite do nível 3 (15px); a 360px são 332px e o valor cai para 13px.
for (const width of [360, 390]) {
  test(`DASHBOARD: resumo no telefone (${width}px) em uma linha de três colunas, sem corte`, async t => {
    const page = await load(t, width, { touch: true });
    const header = page.locator('#dash-mes-resumo .destino-hd');
    await header.waitFor();
    await header.evaluate(el => {
      el.querySelectorAll('.destino-hd-val').forEach(v => { v.textContent = 'R$ 11.850,00'; });
    });
    const m = await header.evaluate(el => {
      const cells = [...el.querySelectorAll('.destino-hd-cell')];
      const vals = cells.map(c => /** @type {HTMLElement} */ (c.querySelector('.destino-hd-val')));
      return {
        container: /** @type {HTMLElement} */ (document.querySelector('.dash-inner')).clientWidth,
        columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
        tops: cells.map(c => Math.round(c.getBoundingClientRect().top)),
        fontSize: getComputedStyle(vals[0]).fontSize,
        cortado: vals.some(v => v.scrollWidth > v.clientWidth),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    assert.equal(m.columns, 3);
    assert.equal(new Set(m.tops).size, 1, 'os três valores na mesma linha');
    assert.equal(m.fontSize, width >= 390 ? '15px' : '13px');
    if (width >= 390) assert.ok(m.container >= 362, `contêiner ${m.container}px`);
    assert.equal(m.cortado, false, 'nenhum valor cortado');
    assert.equal(m.overflow, false, 'sem rolagem horizontal');
  });
}

/** Como o servidor no mês corrente: o fluxo vem marcado como parcial. */
async function mesEmAndamento(page) {
  await page.route('**/api/mes?*', async route => {
    const json = await (await route.fetch()).json();
    if (json.expenseFlow) json.expenseFlow.partial = true;
    await route.fulfill({ json });
  });
  await page.reload();
}

const ROTULOS = {
  curtos: { holerite: false, receita: /^Receita$/, despesa: /^Despesa$/,
    resultado: /^Resultado$/ },
  'com o holerite': { holerite: true, receita: /^Receita com o holerite$/, despesa: /^Despesa com o holerite$/,
    resultado: /^Resultado com o holerite( até agora)?$/ },
};

for (const [width, nome] of /** @type {const} */ ([[360, 'com o holerite'], [390, 'com o holerite'],
  [412, 'curtos'], [412, 'com o holerite'], [440, 'curtos'], [440, 'com o holerite']])) {
  const rotulos = ROTULOS[nome];
  test(`DASHBOARD: resumo no telefone (${width}px) em uma linha de três colunas, rótulos ${nome}`, async t => {
    /** @type {import('playwright').Page|undefined} */ let page;
    t.after(async () => { if (page) await page.unrouteAll({ behavior: 'ignoreErrors' }); });
    page = await _loadDashboard(t, { width, height: 900 }, payload => {
      payload.spending.allocation.monthResult.payslipInResult = rotulos.holerite;
    }, { horizonte: await baseHorizonte(t) });
    await mesEmAndamento(page);
    const header = page.locator('#dash-mes-resumo .destino-hd');
    await header.waitFor();
    const m = await header.evaluate(el => {
      const cells = [...el.querySelectorAll('.destino-hd-cell')];
      const boxes = cells.map(c => c.getBoundingClientRect());
      const vals = cells.map(c => /** @type {Element} */ (c.querySelector('.destino-hd-val')));
      return {
        columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
        tops: boxes.map(b => Math.round(b.top)),
        labels: cells.map(c => /** @type {HTMLElement} */ (c.querySelector('.destino-hd-lbl')).innerText),
        // Quebra só entre palavras, em até duas linhas, sem corte.
        labelBoxes: cells.map(c => {
          const l = /** @type {HTMLElement} */ (c.querySelector('.destino-hd-lbl'));
          const r = document.createRange(); r.selectNodeContents(l);
          return { lines: new Set([...r.getClientRects()].map(b => Math.round(b.top))).size,
            clipped: l.scrollWidth > l.clientWidth + 1 };
        }),
        valueBoxes: vals.map(v => { const r = document.createRange(); r.selectNodeContents(v); const b = r.getBoundingClientRect(); return [b.left, b.right]; }),
        borders: cells.map(c => getComputedStyle(c).borderLeftWidth + getComputedStyle(c).borderTopWidth),
        fontSize: getComputedStyle(vals[0]).fontSize,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    assert.equal(m.columns, 3);
    assert.equal(new Set(m.tops).size, 1, 'os três valores na mesma linha');
    assert.match(m.labels[0], rotulos.receita);
    assert.match(m.labels[1], rotulos.despesa);
    assert.match(m.labels[2], rotulos.resultado);
    assert.ok(m.labelBoxes.every(b => b.lines <= 2 && !b.clipped), `rótulos: ${JSON.stringify(m.labelBoxes)}`);
    assert.ok(m.borders.every(b => b === '0px0px'), 'sem divisórias');
    assert.ok(m.valueBoxes[0][1] <= m.valueBoxes[1][0] && m.valueBoxes[1][1] <= m.valueBoxes[2][0], 'valores não se tocam');
    assert.equal(m.overflow, false, 'sem rolagem horizontal');
  });
}
