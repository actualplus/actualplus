// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const {
  ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs,
  loadWebScripts, assertNoOverflow,
} = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');

async function renderMarket(page, locale, payload = fixtures.mercado, extraKey = '', exposeUpdate = false) {
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'mercado.html'), 'utf8');
  const { createLocaleContext } = require('../lib/i18n.js');
  const { localizeTemplate } = require('../lib/localized-template.js');
  await page.setContent(`<main id="root">${localizeTemplate(partial, createLocaleContext(locale))}</main>`);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, locale);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    for (const name of ['monthLabel', 'fmtDayMonth', 'fmtDateFull', 'fmtDateTime', 'fmtPercent',
      'fmtBRL', 'fmtMultiple', 'fmtPoints']) {
      w[name] = w.Locale.fmt[name];
    }
    w.Fmt = w.Locale.fmt;
  });
  await installDomStubs(page);
  await loadWebScripts(page, ['mercado-model.js']);
  await page.evaluate(({ value, expose }) => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async (url, opts) => {
      if (expose && opts && opts.onUpdate) w.__pendingUpdate = opts.onUpdate;
      return { data: value, ok: true };
    };
  }, { value: payload, expose: exposeUpdate });
  await page.evaluate(k => {
    const w = /** @type {any} */ (window);
    if (!k) return;
    const create = w.MercadoModel.createForLocale;
    w.MercadoModel.createForLocale = (/** @type {any} */ locale) => {
      const model = create(locale);
      model.GROUPS[2].keys.push(k);
      model.SERIES_ORDER.push(k);
      return model;
    };
    // Chave fora do catálogo de textos: os textos da série `guarani` valem para ela.
    const translate = w.Locale.t;
    w.Locale = { ...w.Locale, t: (/** @type {string} */ id, /** @type {any} */ params) =>
      translate(id.replace(k, 'guarani'), params) };
  }, extraKey);
  await loadWebScripts(page, ['mercado.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.mercado.init(document.getElementById('root')));
  await page.locator('#mkt-content').waitFor({ state: 'visible', timeout: 15000 });
}

test('MERCADO: inglês localiza grupos, rótulos, fontes e aria sem perder os valores', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await renderMarket(page, 'en');
  assert.equal((await page.locator('#mkt-head .phead-month').innerText()).trim(), 'Market');
  assert.match(await page.locator('#mkt-head').innerText(), /Updated /);
  const groups = await page.locator('.mkt-group > h2').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(groups, ['Interest & credit', 'Inflation', 'Exchange rate', 'Cryptocurrencies']);
  assert.match(await page.locator('#indicador-selic').innerText(), /Selic \(target\)[\s\S]*13\.75%\s*p\.a\./);
  assert.match(await page.locator('#indicador-ipca').innerText(), /IPCA · monthly[\s\S]*0\.24%\s*monthly/);
  assert.match(await page.locator('#indicador-dolar').innerText(), /Dollar PTAX[\s\S]*R\$\s*5\.16/);
  assert.match(await page.locator('#mkt-foot').innerText(), /official sources: Central Bank of Brazil and IBGE/i);
  assert.equal(await page.locator('#mkt-scroll').getAttribute('aria-label'), 'Market indicators');
  assert.match(await page.locator('#indicador-selic .mkt-spark').getAttribute('aria-label') ?? '',
    /History for \d+ months, from .* to .*: Selic \(target\)/);
  const selicTip = await page.locator('#indicador-selic .mkt-spark-hit').last().getAttribute('data-tooltip') ?? '';
  assert.match(selicTip, /p\.a\.$/);
  assert.doesNotMatch(selicTip, /a\.a\./);
  const ipcaTip = await page.locator('#indicador-ipca .mkt-spark-hit').last().getAttribute('data-tooltip') ?? '';
  assert.match(ipcaTip, /monthly$/);
  assert.doesNotMatch(ipcaTip, /no mês/);
  assert.equal(await page.locator('#indicador-selic details.mkt-points summary').innerText(), 'View history points');
  assert.deepEqual(await page.locator('#indicador-selic details.mkt-points thead th')
    .evaluateAll(els => els.map(el => el.textContent?.trim())), ['Date', 'Value']);
  const body = await page.locator('#mkt-content').innerText();
  assert.doesNotMatch(body, /Juros e crédito|Inflação|Câmbio|Dólar PTAX|Fontes oficiais|Histórico de/);
  await assertNoOverflow(page, { label: 'Mercado en desktop' });
});

test('MERCADO: pt-BR mantém os rótulos de hoje', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderMarket(page, 'pt-BR');
  const groups = await page.locator('.mkt-group > h2').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(groups, ['Juros e crédito', 'Inflação', 'Câmbio', 'Criptomoedas']);
  assert.match(await page.locator('#indicador-ipca').innerText(), /IPCA · mensal[\s\S]*0,24%\s*no mês/);
  await assertNoOverflow(page, { label: 'Mercado pt-BR iPhone' });
});

test('MERCADO: inglês traduz o prefixo da fonte da nota do grupo', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await renderMarket(page, 'en');
  const note = await page.locator('#mkt-group-cripto .mkt-note').innerText();
  assert.match(note, /Source: CoinGecko\.$/);
  assert.doesNotMatch(note, /Fonte:/);
  assert.equal(await page.locator('#mkt-group-cripto .mkt-note a').getAttribute('href'),
    'https://www.coingecko.com/');
  const pt = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await renderMarket(pt, 'pt-BR');
  assert.match(await pt.locator('#mkt-group-cripto .mkt-note').innerText(), /Fonte: CoinGecko\.$/);
});

test('MERCADO: inverter um cartão por clique troca só esse cartão e mantém o foco', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderMarket(page, 'pt-BR');
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.mkt-tile')) /** @type {HTMLElement} */ (el).dataset.mark = 'antes';
  });
  const before = await page.locator('#indicador-guarani .mkt-val').innerText();
  await page.locator('#indicador-guarani .mkt-lbl').click();
  assert.notEqual(await page.locator('#indicador-guarani .mkt-val').innerText(), before, 'inverteu');
  assert.equal(await page.locator('#indicador-guarani').getAttribute('data-mark'), null,
    'o cartão clicado é novo');
  const kept = await page.locator('.mkt-tile[data-mark="antes"]').count();
  assert.equal(kept, await page.locator('.mkt-tile').count() - 1, 'os outros cartões são os mesmos nós');
  assert.equal(await page.locator('#indicador-guarani .mkt-spark-hit').count() > 0, true);
  // Clique no cartão: o foco vai ao botão equivalente.
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-flip')), 'guarani');
  // Clique no botão: mesmo comportamento.
  await page.locator('#indicador-guarani .mkt-flip').click();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-flip')), 'guarani');
  assert.equal(await page.locator('#indicador-guarani .mkt-val').innerText(), before);
  assert.equal(await page.locator('.mkt-tile[data-mark="antes"]').count(),
    await page.locator('.mkt-tile').count() - 1);
});

test('MERCADO: cada cartão oferece a tabela de pontos recolhível, aberta pelo teclado', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderMarket(page, 'pt-BR');
  assert.equal(await page.locator('.mkt-tile details.mkt-points').count(),
    await page.locator('.mkt-tile').count(), 'um painel de pontos por cartão');

  const tile = page.locator('#indicador-selic');
  const details = tile.locator('details.mkt-points');
  const summary = details.locator('summary');
  assert.equal(await summary.innerText(), 'Ver os pontos do histórico');
  await summary.focus();
  await page.keyboard.press('Enter');
  assert.equal(await details.evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), true,
    'a tabela é espaço/enter como qualquer <details>');

  assert.deepEqual(await details.locator('thead th').evaluateAll(els => els.map(el => el.textContent?.trim())),
    ['Data', 'Valor']);
  const hits = tile.locator('.mkt-spark-hit');
  const rows = details.locator('tbody tr');
  assert.equal(await rows.count(), await hits.count(), 'um ponto do gráfico = uma linha');
  const last = rows.last();
  const rowText = `${await last.locator('th').innerText()} · ${await last.locator('td').innerText()}`;
  assert.equal(rowText, await hits.last().getAttribute('data-tooltip'),
    'a linha diz a mesma data e o mesmo valor do tooltip');

  // O valor monetário da tabela também entra no contrato de privacidade.
  assert.equal(await page.locator('#indicador-guarani details.mkt-points tbody td .prv').count(),
    await page.locator('#indicador-guarani details.mkt-points tbody tr').count());
  await assertNoOverflow(page, { label: 'Mercado com tabela de pontos' });
});

test('MERCADO: clicar na fonte do cartão não inverte a cotação', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await renderMarket(page, 'pt-BR');
  const tile = page.locator('#indicador-guarani');
  const antes = await tile.locator('.mkt-val').innerText();
  await tile.locator('.mkt-src').click();
  assert.equal(await tile.locator('.mkt-val').innerText(), antes, 'a fonte é auditoria, não inversão');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-flip')), null,
    'o clique na fonte não move o foco para o botão de inversão');
  await tile.locator('.mkt-flip').click();
  assert.notEqual(await tile.locator('.mkt-val').innerText(), antes, 'o botão continua invertendo');
});

test('MERCADO: revalidação troca só o cartão alterado e mantém foco e tabela aberta', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const inicial = structuredClone(fixtures.mercado);
  await renderMarket(page, 'pt-BR', inicial, '', true);

  // Tabela aberta e foco no controle de inversão: os dois precisam sobreviver
  // à revalidação em segundo plano (o caminho `onUpdate` do cache).
  await page.locator('#indicador-guarani summary').click();
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.mkt-tile')) /** @type {HTMLElement} */ (el).dataset.mark = 'antes';
  });
  await page.locator('#indicador-guarani .mkt-flip').focus();

  const selic = await page.evaluateHandle(() => document.querySelector('#indicador-selic'));
  const fresh = structuredClone(inicial);
  fresh.series.guarani = {
    ...fresh.series.guarani,
    value: 0.0009,
    prevValue: 0.000879,
    history: [...fresh.series.guarani.history.slice(0, -1), { refDate: '2026-06-11', value: 0.0009 }],
  };
  await page.evaluate(data => (/** @type {any} */ (window)).__pendingUpdate(data), fresh);
  await page.waitForFunction(() => document.querySelector('#indicador-guarani .mkt-val')?.textContent?.includes('0,90'));

  assert.equal(await page.evaluate(el => el.isConnected && /** @type {HTMLElement} */ (el).dataset.mark === 'antes', selic), true,
    'o cartão que não mudou é o mesmo nó');
  assert.equal(await page.locator('#indicador-guarani').getAttribute('data-mark'), null,
    'o cartão alterado foi substituído');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-flip')), 'guarani',
    'o foco volta ao controle equivalente');
  assert.equal(await page.locator('#indicador-guarani details.mkt-points').evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), true,
    'a tabela aberta continua aberta');
});

test('MERCADO: modo privacidade mascara a cotação invertida e os tooltips nos dois sentidos', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderMarket(page, 'pt-BR');
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'privacy.js') });
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));

  // Sentido normal (reais por mil guaranis).
  await page.waitForFunction(() => !/\d/.test(document.querySelector('#indicador-guarani .mkt-val')?.textContent ?? 'x'));
  assert.match(await page.locator('#indicador-guarani .mkt-val').innerText(), /por mil guaranis$/);
  assert.doesNotMatch(await page.locator('#indicador-guarani .mkt-val').innerText(), /\d/);

  // Sentido invertido (guaranis por real): valor, tabela e tooltip.
  await page.locator('#indicador-guarani .mkt-flip').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const val = document.querySelector('#indicador-guarani .mkt-val')?.textContent ?? '';
    const tip = document.querySelector('#indicador-guarani .mkt-spark-hit:last-child')?.getAttribute('data-tooltip') ?? '';
    return /guaranis por real/.test(val) && !/\d/.test(val) && !/\d/.test(tip);
  });
  assert.match(await page.locator('#indicador-guarani .mkt-val').getAttribute('class') ?? '', /\bprv\b/);
  await page.locator('#indicador-guarani summary').click();
  assert.doesNotMatch(await page.locator('#indicador-guarani details.mkt-points tbody tr').last().locator('.prv').innerText(), /\d/);

  // Desligar restaura o valor e o tooltip (o motor de privacidade guarda o original).
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.match(await page.locator('#indicador-guarani .mkt-val').innerText(), /\d/);
  assert.match(await page.locator('#indicador-guarani .mkt-spark-hit').last().getAttribute('data-tooltip') ?? '', /\d/);

  // De volta ao sentido normal, o valor continua mascarável.
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  await page.locator('#indicador-guarani .mkt-flip').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const val = document.querySelector('#indicador-guarani .mkt-val')?.textContent ?? '';
    return /por mil guaranis/.test(val) && !/\d/.test(val);
  });
});

test('MERCADO: chave com aspas não quebra a restauração do foco', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const key = 'x"y';
  const payload = structuredClone(fixtures.mercado);
  payload.catalog.push({ ...payload.catalog.find(/** @param {any} c */ c => c.key === 'guarani'), key });
  payload.series[key] = payload.series.guarani;
  const errors = /** @type {string[]} */ ([]);
  page.on('pageerror', error => errors.push(error.message));
  await renderMarket(page, 'pt-BR', payload, key);
  await page.locator('#mkt-group-cambio .mkt-tile').last().locator('.mkt-lbl').click();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-flip')), key);
  assert.deepEqual(errors, []);
});
