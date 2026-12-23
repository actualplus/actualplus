'use strict';
require('./_setup');

/**
 * Guardião — o card da frase (Ramit/Morgan) ocupa a largura da coluna e o
 * texto não é capado numa medida estreita.
 *
 * Histórico: a Faixa A/F3 pôs `max-width: var(--measure)` no `.pl-quote-text`
 * (medida de leitura ~75 caracteres). Num card full-width isso deixava metade
 * do quadro vazio à direita e forçava quebra de linha com folga de sobra. Uma
 * tentativa de encolher o card (`width: fit-content`) foi rejeitada — o card
 * tem de ser full-width. Decisão: sem teto de medida no texto; a largura
 * natural da frase (~100 caracteres) já a segura em 1–2 linhas.
 *
 * Mede o card real servido pelo shell a 1440px.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { gotoQuiet } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(c => fs.existsSync(c));
  return system ? { headless: true, executablePath: system } : { headless: true };
}

test('PLANO: o card da frase ocupa a coluna inteira e o texto não é capado', async (t) => {
  const server = createFakeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await gotoQuiet(page, `http://127.0.0.1:${port}/plano`, { timeout: 20000 });
  await page.locator('#pl-content').waitFor({ state: 'visible', timeout: 12000 });
  await page.waitForTimeout(400);

  const m = await page.evaluate(() => {
    const card = document.querySelector('.pl-quote');
    const text = document.querySelector('.pl-quote-text');
    if (!card || !text) return null;
    const rc = card.getBoundingClientRect();
    const rp = card.parentElement.getBoundingClientRect();
    return {
      cardW: Math.round(rc.width),
      colW: Math.round(rp.width),
      fillGap: Math.round(rp.width - rc.width),
      textMaxWidth: getComputedStyle(text).maxWidth,
    };
  });
  assert.ok(m, '.pl-quote / .pl-quote-text não renderizaram');

  assert.ok(m.fillGap <= 4,
    `o card da frase (${m.cardW}px) não preenche a coluna (${m.colW}px) — `
    + 'ele deve ser full-width, sem `width: fit-content`');
  assert.equal(m.textMaxWidth, 'none',
    `.pl-quote-text tem max-width "${m.textMaxWidth}" — a frase de destaque não é capada `
    + 'numa medida de leitura estreita (decisão do usuário, exceção ao F3)');
});
