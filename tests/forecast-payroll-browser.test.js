'use strict';
require('./_setup');

// Projeção no navegador: o cenário com a folha lê o holerite do payload,
// converte a variação do bruto em líquido e recompõe a página. Sem holerite, o
// painel continua exatamente como antes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');
const { renderForecast, snapshot } = require('./_forecast-harness.js');

function payroll() {
  return {
    month: '2026-05', gross: 900000, net: 480000, pension: 50000, dependents: 1, payDay: '2026-05-30',
    earnings: [
      { codigo: '0001', descricao: 'SALARIO BASE', valor: 800000 },
      { codigo: '0002', descricao: 'ADICIONAL EXEMPLO', valor: 100000 },
    ],
    consignados: [{ codigo: '4001', descricao: 'EMPRESTIMO CONSIGNADO', valor: 150000,
      conta: 'emprestimo', balance: 3000000, endDate: '2026-08-31' }],
    salary: { id: 'salary-known', catId: 'salario' },
  };
}

test('PROJEÇÃO: sem holerite o painel não oferece o cenário da folha', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);

  await page.locator('#fc-cen-open').click();
  assert.equal(await page.locator('#fc-scenario [data-cen-form="payroll"]').count(), 0);
  assert.equal(await page.locator('#fc-scenario .fc-cen-payroll').count(), 0);
});

test('PROJEÇÃO: quitação no fim previsto sobe o líquido e zera a dívida na renda', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { mutate: data => { data.payroll = payroll(); } });

  const antes = await snapshot(page);
  await page.locator('#fc-cen-open').click();
  const abrir = page.locator('#fc-scenario [data-cen-form="payroll"]');
  assert.equal(await abrir.count(), 1, 'com holerite, o cenário da folha aparece');
  await abrir.click();
  assert.equal(await page.locator('#fc-scenario form[data-cen-type="payroll"]').count(), 1);
  assert.equal(await page.locator('[data-pay="payoff"]').isVisible(), true);
  assert.equal(await page.locator('[data-pay="loss"]').isVisible(), false);
  // O fim previsto vem do contrato/holerite e já preenche a data.
  assert.equal(await page.locator('form[data-cen-type="payroll"] input[name="date"]').inputValue(), '2026-08-31');

  await page.locator('form[data-cen-type="payroll"] button[type="submit"]').click();
  const texto = semNbsp(await page.locator('#fc-scenario').innerText());
  assert.match(texto, /EMPRESTIMO CONSIGNADO: a prestação de R\$ 1\.500,00 sai do desconto a partir de 31\/08/);
  assert.match(texto, /Líquido mensal/);
  assert.match(texto, /Dívida na renda/);
  assert.match(texto, /R\$ 0,00/, 'a prestação some e a dívida na renda zera');

  const depois = await snapshot(page);
  assert.notEqual(depois.acumulado, antes.acumulado, 'a projeção mensal recebe o líquido maior');
});

test('PROJEÇÃO: quitar antes mostra o saldo do holerite e leva o desembolso aos 60 dias', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { mutate: data => { data.payroll = payroll(); } });

  await page.locator('#fc-cen-open').click();
  await page.locator('#fc-scenario [data-cen-form="payroll"]').click();
  await page.locator('form[data-cen-type="payroll"] select[name="payoffMode"]').selectOption('early');
  const textoForm = semNbsp(await page.locator('#fc-scenario').innerText());
  assert.match(textoForm, /Quitar antes com R\$ 30\.000,00/, 'o saldo vem do holerite');

  await page.locator('form[data-cen-type="payroll"] button[type="submit"]').click();
  const texto = semNbsp(await page.locator('#fc-scenario').innerText());
  assert.match(texto, /quitar antes com R\$ 30\.000,00 em/);
  assert.match(texto, /R\$ 30\.000,00 saem do caixa na quitação/);
  assert.match(semNbsp(await page.locator('#fc-projecao').innerText()), /Quitação · EMPRESTIMO CONSIGNADO/);
});

test('PROJEÇÃO: perder um provento recalcula o líquido pela tabela do mês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { mutate: data => { data.payroll = payroll(); } });

  await page.locator('#fc-cen-open').click();
  await page.locator('#fc-scenario [data-cen-form="payroll"]').click();
  await page.locator('form[data-cen-type="payroll"] select[name="kind"]').selectOption('provento');
  assert.equal(await page.locator('[data-pay="loss"]').isVisible(), true);
  await page.locator('form[data-cen-type="payroll"] select[name="rubrica"]').selectOption('0002');
  assert.equal(await page.locator('form[data-cen-type="payroll"] input[name="lost"]').inputValue(), '1000,00');
  await page.locator('form[data-cen-type="payroll"] button[type="submit"]').click();

  const texto = semNbsp(await page.locator('#fc-scenario').innerText());
  assert.match(texto, /ADICIONAL EXEMPLO: perda de R\$ 1\.000,00 a partir de/);
  // Bruto 9.000 → 8.000; previdência proporcional e IRRF/INSS recalculados.
  assert.match(texto, /líquido: −R\$ 636,45 por mês/);
});

test('PROJEÇÃO: o cenário da folha também funciona no WebKit', async t => {
  let browser;
  try {
    browser = await launchShared(webkit, { headless: true });
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { mutate: data => { data.payroll = payroll(); } });

  await page.locator('#fc-cen-open').click();
  await page.locator('#fc-scenario [data-cen-form="payroll"]').click();
  await page.locator('form[data-cen-type="payroll"] select[name="kind"]').selectOption('gain');
  await page.locator('form[data-cen-type="payroll"] input[name="gain"]').fill('500,00');
  await page.locator('form[data-cen-type="payroll"] button[type="submit"]').click();

  const texto = semNbsp(await page.locator('#fc-scenario').innerText());
  assert.match(texto, /Receita recorrente: receita de R\$ 500,00 a partir de/);
  assert.match(texto, /Líquido mensal/);
  assert.match(texto, /Dívida na renda/);
});
