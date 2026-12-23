'use strict';
// @ts-check
require('./_setup');

/**
 * Rodapé da sidebar no iPad: o link "Abrir Actual Budget" (#btn-actual) fica
 * inteiro e tocável acima do indicador de início do iPadOS.
 *
 * O cenário real é o app instalado (standalone, `viewport-fit=cover`), onde a
 * faixa do indicador de início está DENTRO da viewport. Aqui o inset é simulado
 * sobrescrevendo os tokens de área segura (WebKit headless não emula
 * `display-mode: standalone`); o veredito final é no aparelho.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { _loadDashboard, alertasPayload } = require('./_dashboard-harness.js');

const INSET = 20; // área segura real do iPad Pro 11, em px CSS
const ESPACO = 12; // respiro mínimo do rodapé no desktop (--space-3)
const FOLGA_MAXIMA = 24; // distância máxima entre o link e a borda da viewport
const SEM_ALERTAS = alertasPayload({});
const CSS = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.css'), 'utf8');

/** Bloco CSS a partir da posição do seletor (contando chaves aninhadas).
 * @param {string} css @param {number} inicio @returns {string} */
function blocoDe(css, inicio) {
  const abre = css.indexOf('{', inicio);
  let profundidade = 0;
  for (let i = abre; i < css.length; i++) {
    if (css[i] === '{') profundidade++;
    else if (css[i] === '}' && --profundidade === 0) return css.slice(inicio, i + 1);
  }
  throw new Error('bloco CSS sem fechamento');
}

test('CSS: a shell tem 100dvh como fallback do 100vh só a partir de 768px', () => {
  const alvo = CSS.indexOf('height: 100dvh');
  assert.ok(alvo >= 0, 'height: 100dvh sumiu de app.css');
  const inicio = CSS.lastIndexOf('@supports (-webkit-touch-callout: none)', alvo);
  assert.ok(inicio >= 0, 'o 100dvh saiu do bloco @supports do WebKit');
  const bloco = blocoDe(CSS, inicio);
  const vh = bloco.indexOf('height: 100vh');
  const dvh = bloco.indexOf('height: 100dvh');
  assert.ok(vh >= 0, 'sem o fallback height: 100vh no bloco do WebKit');
  assert.ok(dvh > vh, 'height: 100dvh precisa vir depois do 100vh');
  assert.ok(bloco.slice(vh, dvh).includes('@media (min-width: 768px)'),
    'o 100dvh precisa ficar no corte ≥768px — o celular (≤768px) não muda');
  // Nenhuma outra regra de altura troca vh por dvh: a mudança é só do shell.
  assert.equal((CSS.match(/(?<![-\w])height:\s*100dvh/g) || []).length, 1,
    'height: 100dvh apareceu fora do bloco do iPad');
});

/** @param {import('node:test').TestContext} t */
async function webkitDisponivel(t) {
  try {
    await (await launchShared(webkit, { headless: true })).close();
    return true;
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return false;
  }
}

const IPAD = [
  { width: 1210, height: 834 }, // Pro 11 deitado
  { width: 834, height: 1210 }, // Pro 11 em pé
];

/** Mede o rodapé e o link numa página já montada.
 * @param {import('playwright').Page} page */
async function medir(page) {
  return page.evaluate(() => {
    const link = /** @type {HTMLElement} */ (document.getElementById('btn-actual'));
    const foot = /** @type {HTMLElement} */ (document.querySelector('.sb-foot'));
    const r = link.getBoundingClientRect();
    const f = foot.getBoundingClientRect();
    return {
      link: { top: r.top, bottom: r.bottom, height: r.height },
      paddingBottom: Number.parseFloat(getComputedStyle(foot).paddingBottom),
      footBottom: f.bottom,
      bodyBottom: document.body.getBoundingClientRect().bottom,
      vh: window.innerHeight,
    };
  });
}

for (const viewport of IPAD) {
  for (const recolhida of [false, true]) {
    const estado = recolhida ? 'recolhida' : 'expandida';
    test(`SIDEBAR ${estado} em ${viewport.width}×${viewport.height}: link no fim da página, logo acima do indicador`, async t => {
      if (!(await webkitDisponivel(t))) return;
      const page = await _loadDashboard(t, viewport, undefined, {
        alertas: SEM_ALERTAS, engine: webkit, sidebarCollapsed: recolhida,
      });
      // Simula o app instalado (no headless env() vale 0): a área segura real é
      // 20px, mas `--safe-bottom-pad` carrega o piso de 28px do standalone.
      await page.addStyleTag({
        content: `:root { --safe-bottom: ${INSET}px; --safe-bottom-pad: 28px; }`,
      });

      const m = await medir(page);

      assert.ok(m.link.top >= 0, `link começa acima da viewport (top ${m.link.top})`);
      assert.ok(m.link.bottom <= m.vh,
        `link termina fora da viewport (bottom ${m.link.bottom} > ${m.vh})`);
      const folga = m.vh - m.link.bottom;
      assert.ok(folga <= FOLGA_MAXIMA,
        `sobra faixa vazia sob o link (folga ${folga}px > ${FOLGA_MAXIMA}px)`);
      assert.ok(m.link.height >= 44, `alvo de toque com ${m.link.height}px (mínimo 44)`);
      assert.ok(Math.abs(m.paddingBottom - INSET) <= 0.5,
        `rodapé deve usar a área segura real (padding-bottom ${m.paddingBottom}px, esperado ${INSET})`);
      assert.ok(m.bodyBottom <= m.vh, `a shell passa da viewport (${m.bodyBottom} > ${m.vh})`);
      assert.ok(m.footBottom <= m.vh, 'o rodapé da sidebar passa da viewport');
    });
  }
}

for (const recolhida of [false, true]) {
  const estado = recolhida ? 'recolhida' : 'expandida';
  test(`SIDEBAR ${estado} no desktop: rodapé mantém o respiro de 12px`, async t => {
    if (!(await webkitDisponivel(t))) return;
    const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
      alertas: SEM_ALERTAS, engine: webkit, sidebarCollapsed: recolhida,
    });

    const m = await medir(page);

    assert.ok(m.link.bottom <= m.vh, 'link termina fora da viewport');
    assert.ok(Math.abs(m.paddingBottom - ESPACO) <= 0.5,
      `rodapé deve manter ${ESPACO}px sem área segura (padding-bottom ${m.paddingBottom}px)`);
    assert.ok(Math.abs(m.vh - m.link.bottom - ESPACO) <= 0.5,
      `link deve ficar a ${ESPACO}px da borda (folga ${m.vh - m.link.bottom}px)`);
    assert.ok(m.link.height >= 44, `alvo de toque com ${m.link.height}px (mínimo 44)`);
  });
}
