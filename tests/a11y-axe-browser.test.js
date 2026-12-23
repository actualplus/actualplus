'use strict';
// @ts-check
require('./_setup');

/**
 * axe-core (WCAG 2.0–2.2, níveis A e AA) sobre as páginas renderizadas, em WebKit — o motor do
 * iPhone, único aparelho do app — na tela do iPhone 14 e no desktop 1920×1080. Os guardiões à
 * mão de tests/frontend-tipografia-a11y.test.js (medida de linha, SC 1.4.12, alvo de toque)
 * medem o que o axe não mede; os dois convivem.
 *
 * O teto é zero violação: regra que o axe errar sai por SELETOR, com o motivo aqui, nunca a
 * regra inteira. `best-practice` fica de fora — é opinião do axe, não critério WCAG. O resultado
 * "incompleto" (contraste sobre pseudo-elemento, imagem de fundo ou camada sobreposta) não
 * reprova: o axe não chegou a um veredito.
 *
 * Página aberta por `browser.newContext()` + `context.newPage()`: o AxeBuilder abre uma página em
 * branco no MESMO contexto ao terminar, e o contexto implícito de `browser.newPage()` recusa.
 *
 * A mesma varredura confere, no telefone, a fonte de todo campo de texto e seletor: abaixo de
 * 16px o Safari do iOS dá zoom na página ao focar. Não é critério WCAG nem regra do axe, mas é a
 * mesma visita a cada página. O WebKit daqui não reproduz o zoom; o que se guarda é a fonte
 * computada. Campo novo: `--type-input`; seletor no meio do conteúdo: `compactSelect`.
 */
const { test, before, after } = require('node:test');
const { launchShared } = require('./_browser-pool.js');
const { gotoQuiet } = require('./_web-harness.js');
const assert = require('node:assert/strict');
const { AxeBuilder } = require('@axe-core/playwright');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');

const PAGES = [
  ['/dashboard', '#dash-content'],
  ['/relatorios', '#rel-content'],
  ['/tags', '#tags-content'],
  ['/insights', '#ins-content'],
  ['/mercado', '#mkt-content'],
  ['/agendamentos', '#ag-content'],
  ['/holerite', '#hol-content'],
  ['/transacoes', '#trx-content'],
  ['/automacao', '#ir-content'],
  ['/contas', '#cnt-content'],
  ['/plano', '#pl-content'],
  ['/forecast', '#fc-content'],
  ['/sobre', '#sb-state'],
  ['/mais', '#mais-content'],
];
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const FIXED_NOW = new Date('2026-06-12T14:00:00');
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const SCREENS = [
  { label: 'iPhone 14', viewport: IPHONE_VIEWPORT, mobile: true },
  { label: 'desktop', viewport: DESKTOP_VIEWPORT, mobile: false },
];

/** @type {import('playwright').Browser | null} */
let browser = null;
/** @type {import('http').Server} */
let server;
let base = '';

before(async () => {
  const { webkit } = require('playwright');
  try {
    browser = await launchShared(webkit, { headless: true });
  } catch {
    browser = null;
    return;
  }
  server = createFakeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  base = `http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (server.address()).port}`;
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

/** @param {import('axe-core').Result[]} violations */
function describeViolations(violations) {
  return violations.flatMap((v) => v.nodes.map((n) =>
    `  ${v.id} (${v.impact}) — ${v.help}\n    ${n.target.join(' ')}\n    ${n.failureSummary?.replace(/\n\s*/g, ' / ')}`))
    .join('\n');
}

/**
 * @param {import('playwright').BrowserContext} context
 * @param {string} route
 * @param {string} ready
 */
async function axeViolations(context, route, ready) {
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.clock.install({ time: FIXED_NOW });
  try {
    await gotoQuiet(page, base + route, { timeout: 15000 });
  } catch {
    // Página com polling: gotoQuiet segue no prazo com o que houver.
  }
  await page.waitForSelector(ready, { state: 'visible', timeout: 8000 });
  await page.waitForTimeout(800);
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const smallFields = await page.evaluate(() => [...document.querySelectorAll(
    'select, textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden])'
      + ':not([type=button]):not([type=submit]):not([type=file]):not([type=color])')]
    .filter(field => field.getClientRects().length && parseFloat(getComputedStyle(field).fontSize) < 16)
    .map(field => `${field.tagName.toLowerCase()}#${field.id || field.getAttribute('name') || field.className} `
      + `${getComputedStyle(field).fontSize}`));
  await page.close();
  return { violations, errors, smallFields };
}

for (const screen of SCREENS) {
  test(`AXE: nenhuma violação WCAG A/AA em WebKit (${screen.label})`, async (t) => {
    if (!browser) {
      t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
      return;
    }
    const context = await browser.newContext({
      viewport: screen.viewport,
      colorScheme: 'dark',
      ...(screen.mobile ? { hasTouch: true, isMobile: true, userAgent: IPHONE_UA } : {}),
    });
    t.after(() => context.close());

    /** @type {string[]} */
    const failures = [];
    for (const [route, ready] of PAGES) {
      const { violations, errors, smallFields } = await axeViolations(context, route, ready);
      if (errors.length) failures.push(`${route}: erro na página — ${errors.join(' | ')}`);
      if (violations.length) failures.push(`${route}:\n${describeViolations(violations)}`);
      if (screen.mobile && smallFields.length) {
        failures.push(`${route}: campo com fonte abaixo de 16px (o iOS dá zoom ao focar) — ${smallFields.join(', ')}`);
      }
    }
    assert.equal(failures.length, 0,
      `${screen.label} ${screen.viewport.width}×${screen.viewport.height}:\n${failures.join('\n')}`);
  });
}
