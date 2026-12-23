// @ts-check
'use strict';
// Padrão do produto: todo número que pode ser lido de mais de um jeito leva
// tooltip dizendo o que soma e o que fica de fora (CONTRIBUTING.md, "Tooltips").
// No mês, os dois números ambíguos são o do Calendário (Caixa do dia) e as
// barras do Fluxo (Resultado do dia). Aqui se prova, na página real, que o card
// e a linha do dia dizem qual dos dois é.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createMesLocalizationServer } = require('./_mes-localization-server');

const semNbsp = text => String(text || '').replace(/\u00a0/g, ' ');

test('DASHBOARD/mês: Fluxo e Calendário dizem no tooltip o que o número inclui', async t => {
  const fixture = createMesLocalizationServer();
  fixture.state.locale = 'pt-BR';
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(async () => {
    await browser.close();
    await new Promise(resolve => fixture.server.close(() => resolve(undefined)));
  });

  const page = await browser.newPage();
  await page.goto(base + '/dashboard');
  const flow = page.locator('#dash-mes-timeline');
  const calendar = page.locator('#dash-mes-calendario');
  await flow.locator('#tl-canvas').waitFor();
  // O Calendário é a segunda aba do Fluxo: montado, só visível ao alternar.
  await calendar.locator('.rcal-c[data-tooltip]').first().waitFor({ state: 'attached' });

  // Fluxo: as barras e o "Resultado do dia" são resultado; a linha de Saldo é caixa.
  const flowTip = semNbsp(await flow.locator('.tl-title [data-tooltip]').first().getAttribute('data-tooltip'));
  assert.match(flowTip, /Barras: resultado do dia \(receita − despesa\), sem empréstimos ou aportes/);
  assert.match(flowTip, /linha de Saldo soma os lançamentos das contas abertas do orçamento/);
  const legendTip = semNbsp(await flow.locator('.tl-legend .tl-leg[data-tooltip]').getAttribute('data-tooltip'));
  assert.match(legendTip, /Dois pontos por dia: verde é a receita e vermelho é a despesa/,
    'a legenda de dois pontos do Resultado do dia precisa se explicar');

  // Calendário: o número da célula é caixa do dia, não resultado.
  const calTip = semNbsp(await calendar.locator('.tl-title [data-tooltip]').first().getAttribute('data-tooltip'));
  assert.match(calTip, /Caixa do dia: todos os lançamentos das contas abertas do orçamento/);
  assert.match(calTip, /incluindo empréstimos e aportes/);
  assert.match(calTip, /Transferências internas na mesma data somam zero; em datas diferentes, cada ponta afeta seu dia/);
  assert.match(calTip, /Não é o Resultado/);

  // Linha do dia no Fluxo: o rótulo diz que é resultado, e a transferência diz o que é.
  const lines = (await page.evaluate(() => {
    const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('tl-canvas'));
    return chart.options.plugins.tooltip.callbacks.label({ dataIndex: 0 });
  })).map(semNbsp);
  assert.ok(lines.some(line => /^Resultado do dia\s+[+−]R\$/.test(line)), lines.join(' | '));
  assert.ok(!lines.some(line => /Líquido do dia/.test(line)), lines.join(' | '));
  assert.ok(lines.includes('Transferências (empréstimos, aportes, resgates e movimentos internos)  −R$ 300,00'), lines.join(' | '));

  // Tooltip do dia no Calendário: a mesma linha nomeia as naturezas.
  const dayTip = semNbsp(await calendar.locator('.rcal-c[data-tooltip]').first().getAttribute('data-tooltip'));
  assert.match(dayTip, /Transferências \(empréstimos, aportes, resgates e movimentos internos\) −R\$ 300,00/);
});
