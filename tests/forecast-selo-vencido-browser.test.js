'use strict';
require('./_setup');

// Selo de vencido da projeção de 60 dias: usa o componente `.pill--bad`, não uma regra própria.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast } = require('./_forecast-harness.js');

const SAIDA = path.join(__dirname, '..', 'qa', 'selos-botoes', 'depois');
const SELO = '#fc-projecao .fc-overdue-badge';

const corDe = (page, variavel) => page.evaluate(v => {
  const probe = document.createElement('span');
  probe.style.color = `var(${v})`;
  document.body.appendChild(probe);
  const cor = getComputedStyle(probe).color;
  probe.remove();
  return cor;
}, variavel);

for (const largura of [390, 1440]) {
  test(`PROJEÇÃO 60 DIAS: selo de vencido tem o estilo de pill--bad a ${largura}px`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: largura, height: 1000 } });
    await renderForecast(page, { realCss: true });

    const selo = page.locator(SELO).first();
    assert.equal(await selo.count(), 1, 'a linha vencida mostra o selo');
    const classes = await selo.getAttribute('class');
    assert.match(classes, /\bpill\b.*\bpill--sm\b.*\bpill--bad\b/);

    const estilo = await selo.evaluate(el => {
      const s = getComputedStyle(el);
      return { cor: s.color, fundo: s.backgroundColor, borda: s.borderTopWidth, recuo: s.paddingLeft,
        encolhe: s.flexShrink };
    });
    assert.equal(estilo.cor, await corDe(page, '--red-txt'));
    assert.equal(estilo.fundo, await corDe(page, '--red-bg'));
    assert.equal(estilo.borda, '1px');
    assert.notEqual(estilo.recuo, '0px');
    assert.equal(estilo.encolhe, '0', 'o selo não encolhe');

    fs.mkdirSync(SAIDA, { recursive: true });
    await selo.locator('xpath=..').screenshot({ path: path.join(SAIDA, `forecast-${largura}-selo_vencido.png`) });
  });
}
