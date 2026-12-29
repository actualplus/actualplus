'use strict';
// @ts-check
// Data de outro ano em coluna de largura fixa: a célula mostra "dd/MM", o ano
// vai no tooltip, e o texto não estoura a coluna nem invade o vizinho.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, installLocale, installSharedFormatters } = require('./_web-harness.js');
const { renderForecast } = require('./_forecast-harness.js');

const HOJE = new Date('2026-12-29T12:00:00');
const WIDTHS = [390, 1440];
const DATAS = ['2025-09-30', '2026-12-30', '2027-12-10'];
const ESPERADO = [
  { texto: '30/09', tip: '30/09/2025' },
  { texto: '30/12', tip: null },
  { texto: '10/12', tip: '10/12/2027' },
];

/** @param {import('node:test').TestContext} t @param {number} width */
async function abrir(t, width) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, locale: 'pt-BR' });
  await page.clock.setFixedTime(HOJE);
  return page;
}

/** Texto, tooltip e folga de cada célula visível.
 * @param {import('playwright').Page} page @param {string} selector */
function medir(page, selector) {
  return page.$$eval(selector, cells => cells.filter(cell => cell.getClientRects().length).map(cell => {
    const range = document.createRange();
    range.selectNodeContents(cell.firstChild || cell);
    const text = range.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    const next = cell.nextElementSibling?.getBoundingClientRect();
    const mesmaFaixa = next && next.top < box.bottom && next.bottom > box.top;
    return {
      texto: cell.firstChild?.textContent, tip: cell.getAttribute('data-tooltip'),
      cabe: text.right <= box.right + 0.5, livre: !mesmaFaixa || text.right <= next.left + 0.5,
    };
  }));
}

/** @param {Awaited<ReturnType<typeof medir>>} cells @param {string} rotulo */
function conferir(cells, rotulo) {
  assert.deepEqual(cells.map(({ texto, tip }) => ({ texto, tip })), ESPERADO, rotulo);
  assert.deepEqual(cells.filter(cell => !cell.cabe || !cell.livre), [], `${rotulo}: data sobreposta`);
}

for (const width of WIDTHS) {
  test(`Projeção em ${width}px: datas de outro ano não invadem o texto ao lado`, async t => {
    const page = await abrir(t, width);
    await renderForecast(page, { realCss: true, localize: true,
      parcelas: { months: 1, perMonth: DATAS.length },
      mutate: data => {
        const datas = ['2025-09-30', '2026-12-30', '2027-12-10'];
        data.futureInstallments.months[0].items.forEach((item, i) => { item.date = datas[i]; });
        data.projecao = datas.map((date, i) => ({ date, name: `Evento ${i + 1}`, catId: null,
          category: null, group: null, amount: -1000, cumulative: 100000 - i * 1000 }));
      } });
    await page.locator('#fc-inst-table details.fc-inst-month > summary').click();
    conferir(await medir(page, '.fc-inst-items li > span:first-child'), 'Parcelas futuras');
    const prj = await medir(page, '#fc-prj-table .dtable-row > span:first-child');
    // No telefone a coluna Data some: o cabeçalho do dia, de largura livre, leva o ano.
    if (width >= 768) conferir(prj, 'Saldo nos próximos 60 dias');
    else assert.match(await page.locator('#fc-prj-table .fc-prj-day').last().innerText(), /10\/12\/2027/);
  });

  test(`Extrato de conta em ${width}px: data de outro ano cabe na coluna`, async t => {
    const page = await abrir(t, width);
    await page.setContent('<div class="acct-card"><div class="txn-list" id="lista" aria-hidden="false"></div></div>');
    await addAppCss(page);
    await installSharedFormatters(page);
    await page.evaluate(datas => {
      const w = /** @type {any} */ (window);
      document.getElementById('lista').innerHTML = datas.map(date => w.ActualUI.txnRowHtml(
        { date, payee: 'Loja de demonstração', amount: -1000 }, { fmt: w.fmtBRL })).join('');
    }, DATAS);
    conferir(await medir(page, '.txn-date'), 'extrato');
  });
}

test('Extrato de conta em inglês: a data curta mais larga cabe na coluna', async t => {
  const page = await abrir(t, 390);
  await page.setContent('<div class="acct-card"><div class="txn-list" id="lista" aria-hidden="false"></div></div>');
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, 'en');
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    document.getElementById('lista').innerHTML = w.ActualUI.createForLocale(w.Locale).txnRowHtml(
      { date: '2026-09-30', payee: 'Demo store', amount: -1000 }, { fmt: w.fmtBRL });
  });
  const cells = await medir(page, '.txn-date');
  assert.deepEqual(cells.map(({ texto, cabe }) => ({ texto, cabe })), [{ texto: 'Sep 30', cabe: true }]);
});
