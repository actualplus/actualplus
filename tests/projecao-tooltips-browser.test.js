// @ts-check
'use strict';
// A fiação dos tooltips em blocos na página real: os produtores puros têm
// testes em tests/projecao-tooltips.test.js; aqui se prova que a Projeção usa
// o helper nos títulos, na manchete, no selo estimado e no selo de cenário.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness');
const { renderForecast } = require('./_forecast-harness');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
const HOJE = '2026-07-11T12:00:00-03:00';

const semNbsp = text => String(text || '').replace(/\u00a0/g, ' ');
const blocks = text => semNbsp(text).split('\n\n');

test('PROJEÇÃO: manchete, títulos e 60 dias usam composição, resultado e notas', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);

  const head = blocks(await page.locator('#fc-head .phead-val').getAttribute('data-tooltip'));
  assert.match(head[0], /Quanto haverá nas contas do orçamento no fim do período/);
  assert.match(head[0], /Parte do fechamento do mês anterior \(R\$/);
  assert.match(head[0], /Transferências agendadas, como pagamento de empréstimo, entram\./);
  assert.equal(head.length, 1, 'o saldo final não é repetido em bloco próprio');

  const caixa = semNbsp(await page.locator('#fc-chart-acum .rpt-title').getAttribute('data-tooltip'));
  assert.match(caixa, /fechamento inicial/);
  assert.match(caixa, /resultado do período/);
  assert.match(caixa, /faixa de dispersão/);

  const alocacao = semNbsp(await page.locator('#fc-chart-b4 .rpt-title').getAttribute('data-tooltip'));
  assert.match(alocacao, /receita do período/);
  assert.match(alocacao, /Histórico/);

  const patrimonio = semNbsp(await page.locator('#fc-chart-nw .rpt-title').getAttribute('data-tooltip'));
  assert.match(patrimonio, /contas fora do orçamento/);
  assert.match(patrimonio, /amortização/);

  const projecao = semNbsp(await page.locator('#fc-projecao .rpt-title').getAttribute('data-tooltip'));
  assert.match(projecao, /visão:/);
  assert.match(projecao, /saldo inicial: R\$/);
  assert.match(projecao, /saldo após cada evento/);
  assert.match(projecao, /duas vezes/);

  const info = semNbsp(await page.locator('#fc-projecao .rpt-info').getAttribute('data-tooltip'));
  assert.match(info, /Nathalia Arcuri/);
  assert.match(info, /60 dias/);
});

test('PROJEÇÃO: selo estimado e selo de cenário abrem em blocos', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.setFixedTime(HOJE);
  await renderForecast(page, {
    mutate: data => {
      data.projecao[0].scenario = 'changed';
      data.projecao[0].baseDate = '2026-07-01';
      data.projecao[0].baseAmount = -150000;
      data.projecao[0].amount = -180000;
      data.projecao[1].estimated = true;
      data.projecao[1].amount = -45000;
      data.projecao[1].covered = 0;
      data.projecao[1].detail = {
        state: 'open', start: '2026-06-30', end: '2026-07-29',
        posted: { count: 1, amount: 40000 }, future: { count: 1, amount: 5000 },
        scheduled: { count: 0, amount: 0 }, largest: { name: 'Loja', amount: 40000 },
      };
    },
  });

  const cenario = semNbsp(await page.locator('.fc-estimate-badge', { hasText: 'cenário' })
    .first().getAttribute('data-tooltip'));
  assert.match(cenario, /no Actual: 01\/07/);
  assert.match(cenario, /na projeção: 05\/07/);
  assert.match(cenario, /efeito no saldo: −R\$/);

  const estimada = semNbsp(await page.locator('.fc-estimate-badge', { hasText: 'estimada' })
    .first().getAttribute('data-tooltip'));
  assert.match(estimada, /Ciclo de 30\/06 a 29\/07, ainda aberto/);
  assert.match(estimada, /Fatura estimada: R\$/);
  assert.match(estimada, /Restante a pagar: R\$/);
  assert.match(estimada, /Maior: Loja/);
});

test('PROJEÇÃO: a célula de transferências diz do que é feita, nas duas bases, sem cor', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.setFixedTime(HOJE);
  await renderForecast(page, {
    mutate: data => {
      data.months[0].transferencias = -300000;
      data.months[0].transferenciasItens = [
        { date: '2026-07-25', label: 'Empréstimo Fictício', amount: -300000, scheduled: true },
      ];
    },
  });

  const cell = page.locator('#fc-grade .grade-row', { hasText: 'Outras transferências' })
    .locator('.grade-td').first();
  for (const base of ['orc', 'proj']) {
    await page.locator(`#fc-base [data-base="${base}"]`).click();
    assert.match(semNbsp(await cell.getAttribute('data-tooltip')),
      /25\/07 · Empréstimo Fictício: −R\$ 3\.000,00 \(agendado\)/);
    assert.equal(await cell.getAttribute('class'), 'grade-td prv');
  }
});
