'use strict';
// Página /holerite: gráfico de cascata por rubrica no topo do mês selecionado (seletor de mês e de tipo,
// tooltip, cores iguais às do raio-x, celular sem rolagem horizontal). Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs, installMonthNav, loadWebScripts } = require('./_web-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

const R = (codigo, descricao, tipo, block, valor, extra = {}) =>
  ({ codigo, descricao, referencia: null, tipo, natureza: block, block, valor, ...extra });
const section = (tipo, rubricas, net, over = {}) => ({
  tipo, parcela: null, gross: 0, net, grossItems: [], grossChanges: [], changes: [], rubricas,
  blocks: [{ key: 'imposto', value: 612000, pct: 0.2, items: [], changes: [] }], ...over,
});
const OCTOBER = () => section('mensal', [
  R('0001', 'Salário base', 'vencimento', 'provento', 2200000, { referencia: '30,00' }),
  R('0310', 'Gratificação de função', 'vencimento', 'provento', 480000),
  R('0610', 'Hora extra 50%', 'vencimento', 'provento', 12000),
  R('0620', 'Adicional noturno', 'vencimento', 'provento', 8000),
  R('MC20', 'Reav. adiantamento', 'vencimento', 'compensacao', 150000),
  R('2010', 'IRRF', 'desconto', 'imposto', 612000, { referencia: '27,5' }),
  R('2600', 'Previdência complementar', 'desconto', 'previdencia', 242400),
  R('3100', 'Empréstimo consignado', 'desconto', 'consignado', 315000),
  R('MC22', 'Adiantamento de férias', 'desconto', 'compensacao', 150000),
], 1838600);
const PLR = () => section('plr', [
  R('0900', 'Participação nos resultados', 'vencimento', 'provento', 1000000),
  R('1900', 'IRRF s/ PR', 'desconto', 'imposto', 150000),
], 850000);
const SEPTEMBER = () => section('mensal', [
  R('0001', 'Salário base', 'vencimento', 'provento', 2000000),
  R('2010', 'IRRF', 'desconto', 'imposto', 500000),
], 1500000);
// Descontos passam do bruto: o acumulado fica negativo e só a compensação o traz de volta.
const NEGATIVE = () => section('mensal', [
  R('0001', 'Salário base', 'vencimento', 'provento', 100000),
  R('MC30', 'Crédito de compensação', 'vencimento', 'compensacao', 100000),
  R('2010', 'IRRF', 'desconto', 'imposto', 150000),
], 50000);

const PAGE_DATA = () => ({
  ok: true,
  latest: { month: '2026-10', savings: { previdencia: 242400, fgts: 72000, total: 314400 }, fgtsBalance: null },
  history: [
    { month: '2026-10', type: 'mensal', parcel: null, net: 1838600, savings: { previdencia: 242400, fgts: 72000, total: 314400 } },
    { month: '2026-09', type: 'mensal', parcel: null, net: 1500000, savings: { previdencia: 240000, fgts: 70000, total: 310000 } },
  ],
  months: ['2026-10', '2026-09'],
  xray: {
    '2026-10': { month: '2026-10', previousMonth: '2026-09', types: ['mensal', 'plr'], sections: [OCTOBER(), PLR()] },
    '2026-09': { month: '2026-09', previousMonth: null, types: ['mensal'], sections: [SEPTEMBER()] },
  },
});

async function renderHolerite(page, data = PAGE_DATA(), locale = 'pt-BR') {
  const content = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'), createLocaleContext(locale));
  await page.setContent(content);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, locale);
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async () => ({ data: payload, fromCache: false });
  }, data);
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

const text = async locator => (await locator.innerText()).replace(/\u00a0/g, ' ');
const rowKeys = page => page.locator('[data-rubric-row]').evaluateAll(rows => rows.map(r => /** @type {HTMLElement} */ (r).dataset.rubricRow));

test('HOLERITE rubricas: gráfico no topo, acima das seções recolhidas, com bruto, descontos e líquido', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);

  const section = page.locator('#hol-rubrics-section');
  assert.equal(await section.isVisible(), true);
  const top = await section.boundingBox();
  const history = await page.locator('#hol-history-section').boundingBox();
  const latest = await page.locator('#hol-head').boundingBox();
  assert.ok(top.y >= latest.y && top.y < history.y, 'gráfico abaixo do cabeçalho e acima das seções recolhidas');
  assert.deepEqual(await rowKeys(page), ['0001', '0310', 'others-earning', 'gross', '2010', '2600', '3100', 'deductions', 'compensation', 'net']);
  const chart = page.locator('[data-rubrics-chart] [aria-label^="Gráfico"]');
  assert.match((await chart.getAttribute('aria-label')).replace(/\u00a0/g, ' '), /Bruto R\$ 27\.000,00, descontos R\$ 11\.694,00, líquido R\$ 18\.386,00/);
  assert.match(await text(page.locator('[data-rubric-row="net"]')), /Líquido\s*R\$ 18\.386,00/);
  assert.match(await text(page.locator('[data-rubric-row="others-earning"]')), /Outros vencimentos \(2 itens\)/);
  assert.match(await page.locator('[data-rubric-row="2010"] [role="img"]').getAttribute('aria-label'), /IRRF.*20,0%|IRRF.*do bruto/);
});

test('HOLERITE rubricas: mesma cor por natureza no gráfico e no raio-x', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);
  const color = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);
  const bar = page.locator('[data-rubric-row="2010"] .hol-wf-bar');
  const barColor = await color(bar);
  await page.getByRole('button', { name: 'Detalhe do salário' }).click();
  const segment = page.locator('[data-xray-section="mensal"] [data-xray-segment="imposto"]');
  assert.equal(barColor, await color(segment));
  const expected = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--red-h)';
    document.body.append(probe);
    return getComputedStyle(probe).color;
  });
  assert.equal(barColor, expected, 'imposto usa --red-h');
});

test('HOLERITE rubricas: tooltip da barra com código, referência, valor, % do bruto e natureza', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);
  const track = page.locator('[data-rubric-row="2010"] .hol-wf-track');
  const tip = (await track.getAttribute('data-tooltip')).replace(/\u00a0/g, ' ');
  assert.match(tip, /2010 · IRRF/);
  assert.match(tip, /Referência: 27,5/);
  assert.match(tip, /−R\$ 6\.120,00 · 22,7% do bruto/);
  assert.match(tip, /Natureza: Impostos/);
  await track.hover();
  await page.waitForFunction(() => /IRRF/.test(document.querySelector('.tooltip, #tooltip, [role="tooltip"]')?.textContent || document.body.textContent));
  const comp = (await page.locator('[data-rubric-row="compensation"] .hol-wf-track').getAttribute('data-tooltip')).replace(/\u00a0/g, ' ');
  assert.match(comp, /MC20 Reav\. adiantamento: R\$ 1\.500,00[\s\S]*MC22 Adiantamento de férias: −R\$ 1\.500,00/);
});

test('HOLERITE rubricas: troca de competência e de tipo no cabeçalho atualiza o gráfico', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);
  assert.equal(await page.locator('[data-head-type]').count(), 2, 'dois holerites no mês: abas de tipo');
  await page.locator('[data-head-type="plr"]').click();
  assert.deepEqual(await rowKeys(page), ['0900', 'gross', '1900', 'deductions', 'net']);
  assert.match(await text(page.locator('[data-rubric-row="net"]')), /R\$ 8\.500,00/);

  await page.locator('#hol-btn-prev').click();
  assert.deepEqual(await rowKeys(page), ['0001', 'gross', '2010', 'deductions', 'net']);
  assert.equal(await page.locator('[data-head-type]').count(), 0, 'um só holerite: sem abas');
  assert.equal(await page.locator('[data-rubrics-month]').count(), 0, 'a cascata não tem seletor próprio');
  assert.equal(await page.locator('[data-rubrics-type]').count(), 0);
});

test('HOLERITE rubricas: em inglês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, PAGE_DATA(), 'en');
  assert.match(await text(page.locator('#hol-rubrics-section')), /from gross to net[\s\S]*other earnings \(2 items\)[\s\S]*offsets \(net zero\)/i);
});

test('HOLERITE rubricas: no celular (WebKit) a página não rola na horizontal e os valores continuam visíveis', async t => {
  let browser;
  try { browser = await launchShared(webkit, { headless: true }); } catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderHolerite(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(overflow, 0);
  const net = await page.locator('[data-rubric-row="net"] .hol-wf-value').boundingBox();
  assert.ok(net.x >= 0 && net.x + net.width <= 390, 'valor do líquido dentro da tela');
  const track = await page.locator('[data-rubric-row="0001"] .hol-wf-track').boundingBox();
  assert.ok(track.width >= 100, `a barra mantém largura útil (${track.width}px)`);
});

const NEGATIVE_PAGE_DATA = () => {
  const data = /** @type {any} */ (PAGE_DATA());
  data.latest = { month: '2026-10', savings: { previdencia: 0, fgts: 0, total: 0 }, fgtsBalance: null };
  data.history = [{ month: '2026-10', type: 'mensal', parcel: null, net: 50000, savings: { previdencia: 0, fgts: 0, total: 0 } }];
  data.months = ['2026-10'];
  data.xray = { '2026-10': { month: '2026-10', previousMonth: null, types: ['mensal'], sections: [NEGATIVE()] } };
  return data;
};

/** Nenhuma barra pode sair da trilha nem cobrir a coluna de rótulos. @param {any} t @param {any} engine @param {string} name */
async function assertBarsInsideTracks(t, engine, name) {
  let browser;
  try { browser = await launchShared(engine, engine === chromium ? chromiumLaunchOptions() : { headless: true }); }
  catch { t.skip(`${name} indisponível`); return; }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderHolerite(page, NEGATIVE_PAGE_DATA());
  const escapes = await page.evaluate(() => {
    /** @type {string[]} */ const out = [];
    document.querySelectorAll('.hol-wf-track').forEach(track => {
      const box = track.getBoundingClientRect();
      track.querySelectorAll('.hol-wf-bar').forEach(bar => {
        const b = bar.getBoundingClientRect();
        if (b.left < box.left - 0.5 || b.right > box.right + 0.5) {
          out.push(`${track.parentElement?.getAttribute('data-rubric-row')}: ${b.left}–${b.right} fora de ${box.left}–${box.right}`);
        }
      });
    });
    return out;
  });
  assert.deepEqual(escapes, [], `${name}: barra fora da trilha`);
  const rows = page.locator('.hol-wf-track');
  const axes = page.locator('.hol-wf-axis');
  assert.equal(await axes.count(), await rows.count(), `${name}: linha do zero em toda trilha`);
  const zero = await page.locator('[data-rubric-row="net"] .hol-wf-axis').boundingBox();
  const track = await page.locator('[data-rubric-row="net"] .hol-wf-track').boundingBox();
  assert.ok(zero.x > track.x && zero.x < track.x + track.width, `${name}: linha do zero dentro da trilha`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(overflow, 0, `${name}: sem rolagem horizontal`);
}

test('HOLERITE rubricas: saldo negativo mantém as barras dentro da trilha (Chromium)', async t => {
  await assertBarsInsideTracks(t, chromium, 'Chromium');
});

test('HOLERITE rubricas: saldo negativo mantém as barras dentro da trilha (WebKit)', async t => {
  await assertBarsInsideTracks(t, webkit, 'WebKit');
});
