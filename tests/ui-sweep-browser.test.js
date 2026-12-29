'use strict';
// @ts-check
require('./_setup');

/**
 * Varredura de todas as páginas registradas (`PAGES`, daemon/chrome.js) com
 * dados cheios, extremos, vazios e com erro, de 320 a 1920px e nos dois
 * idiomas. Confere invariantes gerais de layout, foco, rótulo e tradução: página
 * nova entra sozinha. `SWEEP_PAGES=a,b` restringe a rodada ao depurar.
 */
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { test } = require('node:test');
const { webkit } = require('playwright');
const { PAGES } = require('../daemon/chrome.js');
const { launchShared } = require('./_browser-pool.js');
const { gotoQuiet } = require('./_web-harness.js');
const server = require('./_ui-sweep-server.js');
const dom = require('./_ui-sweep-dom.js');
const i18n = require('./_ui-sweep-i18n.js');
const keyboard = require('./_ui-sweep-keyboard.js');
const { known, flaky } = require('./_ui-sweep-known.js');

const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/** Cada perfil é uma visita por página; as larguras vão na mesma visita. */
const PROFILES = [
  { locale: 'pt-BR', scenario: 'long', widths: [390, 320, 440, 500, 768, 1024], touch: true,
    interact: 'activate' },
  { locale: 'pt-BR', scenario: 'full', widths: [1024, 1199, 1280, 1920], touch: false,
    interact: 'refresh' },
  { locale: 'en', scenario: 'extreme', widths: [390, 1280, 1024, 320], touch: false,
    interact: null },
  { locale: 'pt-BR', scenario: 'extreme', widths: [901, 390, 768, 1440, 1920], touch: false,
    interact: null },
  { locale: 'en', scenario: 'empty', widths: [390, 1280], touch: false, interact: null },
  { locale: 'en', scenario: 'error', widths: [390], touch: false, interact: null },
];

/** Contagens anteriores à trava, sem forma singular própria. A lista só diminui. */
const KNOWN_COUNTS = new Set([
  '.agendamentos.average.label', '.agendamentos.average.tip.payments', '.contas.updated.day',
  '.contas.updated.days', '.contas.updated.minutes', '.dashboard.pending.entrada.more',
  '.mes.moneyflow.aria', '.notifications.errors.crashStorm.body', '.pergunte.both',
  '.pergunte.expenses', '.pergunte.genericTruncated', '.pergunte.income',
  '.period.importIntegrity.more', '.plano.base.median', '.relatorios.chart.concentrationLead',
  '.relatorios.chart.concentrationSub', '.relatorios.tips.conc.result',
  '.relatorios.tips.trend.sample', '.setup.multiple.investment', '.setup.multiple.savings',
  '.sobre.rel.minutes', '.tags.errors.partial', '.tags.errors.pending',
  '.transacoes.charts.group.others', '.transacoes.filters.tagsActive',
  '.transacoes.tags.bulk.warningAdd', '.transacoes.tags.bulk.warningRemove',
]);

const IGNORED_ERRORS = /ResizeObserver loop|due to access control checks/;
const viewport = (/** @type {number} */ width) => ({ width, height: width < 769 ? 844 : 1080 });

/** @param {import('playwright').Page} page */
function settle(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await /** @type {any} */ (window).__sweep.stable();
  });
}

/** Todas as invariantes de tela parada na largura atual. */
async function scan(page, profile, width, { vocabulary, origin }) {
  const data = [...origin.texts, server.longName, server.longToken];
  const options = {
    scenario: profile.scenario, touch: profile.touch, initial: width === profile.widths[0],
  };
  return [
    ...await page.evaluate(dom.structureIssues, options),
    ...await page.evaluate(dom.textIssues, options),
    ...await page.evaluate(dom.semanticIssues),
    ...await page.evaluate(dom.alignmentIssues),
    ...await page.evaluate(i18n.languageIssues, i18n.withoutData(vocabulary, data)),
    ...await page.evaluate(dom.reachIssues, options),
  ];
}

/** Abre cada bloco recolhido que abre no fluxo; painel flutuante fica fechado. */
async function openBlocks(page) {
  await page.evaluate(() => {
    for (const details of document.querySelectorAll('#page-content details:not([open])')) {
      const block = /** @type {HTMLDetailsElement} */ (details);
      block.querySelector('summary')?.click();
      const floats = [...block.children].some(child => child.tagName !== 'SUMMARY'
        && ['absolute', 'fixed'].includes(getComputedStyle(child).position));
      if (floats) block.open = false;
    }
  });
  await settle(page);
}

/** Altera o primeiro campo de texto: barra de salvar e avisos só aparecem assim. */
async function dirtyForm(page) {
  const field = page.locator('#page-content :is(input[type=text], input[type=number], '
    + 'input:not([type]), textarea):visible:enabled').first();
  if (!await field.count()) return false;
  const numeric = await field.getAttribute('type') === 'number';
  await field.fill(numeric ? '7' : 'x', { timeout: 500 });
  await settle(page);
  return true;
}

async function visit(page, key, run) {
  const { profile, origin, add } = run;
  const [first, ...others] = profile.widths;
  const load = async () => {
    await page.setViewportSize(viewport(first));
    await gotoQuiet(page, origin.origin + '/' + key, { timeout: 6000, quietMs: 100 });
    await settle(page);
  };
  await load();
  if (await page.locator('#page-content').count() !== 1) {
    add(key, first, ['documento da rota não montou']);
    return;
  }
  add(key, first, await scan(page, profile, first, run));
  await openBlocks(page);
  add(key, first, await scan(page, profile, first, run));
  for (const width of others) {
    await page.setViewportSize(viewport(width));
    await settle(page);
    add(key, width, await scan(page, profile, width, run));
  }
  await load();
  if (await dirtyForm(page)) add(key, first, await page.evaluate(dom.reachIssues, { touch: false }));
  if (!profile.interact) return;
  await load();
  if (profile.interact === 'refresh') {
    add(key, first, await keyboard.refreshIssues(page, origin));
    return;
  }
  add(key, first, await keyboard.activationIssues(page, load));
  await load();
  add(key, first, await keyboard.filterIssues(page));
  await load();
  add(key, first, await keyboard.navigationIssues(page));
}

async function sweep(t, browser, profile, issues) {
  const origin = await server.startSweepServer(t, profile.locale, profile.scenario);
  const context = await browser.newContext({
    viewport: viewport(profile.widths[0]), locale: profile.locale, colorScheme: 'dark',
    reducedMotion: 'reduce',
    ...(profile.touch ? { hasTouch: true, isMobile: true, userAgent: iphone } : {}),
  });
  try {
    await context.addInitScript(dom.installHelpers);
    if (process.env.SWEEP_PAGES) await context.addInitScript(() => { Object.assign(window, { __sweepDebug: true }); });
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    await page.clock.setFixedTime(server.now);
    let current = '';
    const add = (key, width, found) => {
      for (const issue of found) {
        const line = '/' + key + ' | ' + issue;
        if (!issues.has(line)) issues.set(line, profile.scenario + ' ' + profile.locale + ' ' + width);
      }
    };
    page.on('pageerror', error => {
      if (!IGNORED_ERRORS.test(error.message) && profile.scenario !== 'error') {
        add(current, profile.widths[0], ['erro JavaScript | ' + error.message]);
      }
    });
    const vocabulary = i18n.foreignVocabulary(profile.locale);
    const only = process.env.SWEEP_PAGES?.split(',');
    for (const key of Object.keys(PAGES).filter(name => !only || only.includes(name))) {
      current = key;
      try {
        await visit(page, key, { profile, origin, vocabulary, add });
      } catch (error) {
        add(key, profile.widths[0], ['a varredura não terminou | ' + String(error).split('\n')[0]]);
      }
    }
  } finally {
    await context.close();
  }
}

const MISSING_DEPS = /Executable doesn't exist|Host system is missing dependencies|Missing system dependencies|Missing libraries:|cannot open shared object file|error while loading shared libraries/i;

/** @param {unknown} error */
function webkitUnavailable(error) {
  if (!existsSync(webkit.executablePath())) return true;
  return error instanceof Error && MISSING_DEPS.test(error.message);
}

test('varredura de interface das páginas registradas', { timeout: 170000 }, async t => {
  let browser;
  try {
    browser = await launchShared(webkit, { headless: true });
  } catch (error) {
    if (process.env.CI !== undefined || !webkitUnavailable(error)) throw error;
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  t.after(() => browser.close());
  /** @type {Map<string, string>} */
  const issues = new Map();
  await Promise.all(PROFILES.map(profile => sweep(t, browser, profile, issues)));
  const keyOf = (/** @type {string} */ line) => line.split(' | ').slice(0, 3).join(' | ');
  const fresh = [...issues].filter(([line]) => !known.has(keyOf(line)) && !flaky.has(keyOf(line)));
  assert.ok(!fresh.length, fresh.map(([line, where]) => line + '  [' + where + ']').sort().join('\n'));
  if (process.env.SWEEP_PAGES) return;
  const seen = new Set([...issues.keys()].map(keyOf));
  const stale = [...known].filter(key => !seen.has(key));
  assert.deepEqual(stale, [], 'exceção que já não ocorre: apague de _ui-sweep-known.js');
});

test('catálogos: toda contagem tem as formas de singular e plural', () => {
  const issues = i18n.catalogIssues();
  const fresh = issues.filter(issue => !KNOWN_COUNTS.has(issue.split(' | ')[1]));
  assert.deepEqual(fresh, [], 'crie as chaves _one e _other');
  const found = new Set(issues.map(issue => issue.split(' | ')[1]));
  assert.deepEqual([...KNOWN_COUNTS].filter(key => !found.has(key)), [], 'apague de KNOWN_COUNTS');
});
