'use strict';
// @ts-check
// Apresentação da Projeção: Resultado × Caixa (Tracking) e Projetado ×
// Capacidade (Envelope). As capturas ficam em qa/projecao-apresentacao/ nas
// cinco larguras de referência — 360/390/412/440 e 1440 — com pouco, algum e
// muito volume (início, meio e fim do mês). O payload é o fixture sintético:
// nenhum dado pessoal entra nas imagens.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { assertNoOverflow } = require('./_web-harness.js');
const { renderForecast } = require('./_forecast-harness.js');

const WIDTHS = [360, 390, 412, 440, 1440];
const OUT = path.join(__dirname, '..', 'qa', 'projecao-apresentacao');
const VOLUMES = /** @type {const} */ ([
  { id: 'poucos', asOf: '2026-07-02', rows: 2 },
  { id: 'alguns', asOf: '2026-07-15', rows: 12 },
  { id: 'muitos', asOf: '2026-07-30', rows: 24 },
]);

/** Evento sintético dos 60 dias; valores e nomes de demonstração. */
function eventFor(index) {
  const amount = index % 4 === 0 ? 250000 : -(1500 + index * 137);
  return {
    date: `2026-07-${String(5 + (index % 24)).padStart(2, '0')}`,
    name: `Evento sintético ${index + 1}`,
    catId: null, category: null, group: null,
    amount, cumulative: 1500000 + amount, off: index % 5 === 3, late: index % 7 === 4,
  };
}

/** @param {string} id */
function volume(id) {
  return VOLUMES.find(item => item.id === id) || VOLUMES[1];
}

/** @param {any} data @param {typeof VOLUMES[number]} kind */
function reshape(data, kind) {
  data.asOf = kind.asOf;
  data.projecao = Array.from({ length: kind.rows }, (_, index) => eventFor(index));
  if (kind.id === 'poucos') {
    data.oneoffs = data.oneoffs.slice(0, 1);
    data.divergences = data.divergences.slice(0, 2);
  }
  if (kind.id === 'muitos') {
    data.oneoffs = Array.from({ length: 12 }, (_, index) => ({
      name: `Avulso sintético ${index + 1} — parcela 12/12`,
      occ: [data.months[index % data.months.length].ym],
      months: [data.months[index % data.months.length].label],
      amt: -(10000 + index * 1000),
      catId: null, category: 'Categoria sintética de demonstração',
    }));
    data.divergences = Array.from({ length: 20 }, (_, index) => ({
      id: `sintetica-${index}`, cat: `Categoria sintética ${index + 1}`,
      grp: 'Grupo de demonstração', fcTotal: 300000 + index * 1000,
      bgtTotal: 250000, delta: 50000 + index * 1000, isDriven: false,
    }));
  }
  return data;
}

/** @param {import('node:test').TestContext} t @param {any} type @param {string} label */
async function openBrowser(t, type, label) {
  try {
    await (await launchShared(type, { headless: true })).close();
  } catch {
    t.skip(`${label} indisponível (npx playwright install ${type.name()})`);
    return null;
  }
  return launchShared(type, { headless: true });
}

/** @param {import('playwright').Browser} browser @param {string} engine */
async function capture(browser, engine) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const width of WIDTHS) {
    const mobile = width < 768;
    const page = await browser.newPage({
      viewport: { width, height: mobile ? 844 : 900 },
      hasTouch: mobile, locale: 'pt-BR', serviceWorkers: 'block',
    });
    try {
      for (const kind of VOLUMES) {
        await renderForecast(page, {
          realCss: true, localize: true,
          longNames: kind.id === 'muitos',
          mutate: data => reshape(data, kind),
        });
        await page.evaluate(() => document.fonts.ready);
        await assertNoOverflow(page, { label: `projeção ${kind.id} ${width}px ${engine}` });
        const file = path.join(OUT, `projecao-${kind.id}-${width}.jpg`);
        await page.screenshot({ path: file, fullPage: true, type: 'jpeg', quality: 72 });
        assert.ok(fs.statSync(file).size > 10000, `${file} tem conteúdo`);
      }
      // Envelope: a coluna Projetado e as linhas Capacidade/Gap precisam caber
      // nas mesmas larguras, com o mesmo conjunto de categorias do gap.
      await renderForecast(page, {
        realCss: true, localize: true,
        envelope: true,
        mutate: data => reshape(data, volume('alguns')),
      });
      await page.evaluate(() => document.fonts.ready);
      await assertNoOverflow(page, { label: `projeção envelope ${width}px ${engine}` });
      const grade = await page.locator('#fc-grade').innerText();
      assert.match(grade, /Projetado/);
      assert.match(grade, /Capacidade/);
      assert.match(grade, /Gap de cobertura/);
      const file = path.join(OUT, `projecao-envelope-${width}.jpg`);
      await page.screenshot({ path: file, fullPage: true, type: 'jpeg', quality: 72 });
      assert.ok(fs.statSync(file).size > 10000, `${file} tem conteúdo`);
    } finally {
      await page.close();
    }
  }
}

test('Projeção: apresentação em 360/390/412/440/1440 no Chromium', async t => {
  const browser = await openBrowser(t, chromium, 'Chromium');
  if (!browser) return;
  t.after(() => browser.close());
  await capture(browser, 'chromium');
});

test('Projeção: apresentação em 360/390/412/440/1440 no WebKit', async t => {
  const browser = await openBrowser(t, webkit, 'WebKit');
  if (!browser) return;
  t.after(() => browser.close());
  await capture(browser, 'webkit');
});

// A largura do tooltip não pode virar a única fonte do número: os rótulos das
// linhas que separam Resultado, Caixa e Capacidade existem no texto da grade.
test('Projeção: a grade nomeia Resultado, Caixa e Capacidade sem depender do tooltip', async t => {
  const browser = await openBrowser(t, chromium, 'Chromium');
  if (!browser) return;
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  t.after(() => page.close());

  await renderForecast(page, { realCss: true, localize: true, mutate: data => reshape(data, volume('alguns')) });
  const tracking = await page.locator('#fc-grade').innerText();
  assert.match(tracking, /Não alocado/);
  assert.match(tracking, /Outras transferências/);
  assert.match(tracking, /Caixa no fechamento/);
  assert.match(await page.locator('#fc-chart-acum .rpt-title').innerText(), /Caixa projetado/i);

  await renderForecast(page, {
    realCss: true, localize: true, envelope: true,
    mutate: data => reshape(data, volume('alguns')),
  });
  const envelope = await page.locator('#fc-grade').innerText();
  assert.match(envelope, /Projetado/);
  assert.match(envelope, /Capacidade/);
  assert.match(envelope, /Gap de cobertura/);
});
