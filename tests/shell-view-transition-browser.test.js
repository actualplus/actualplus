'use strict';
require('./_setup');

// O shell (sidebar + topbar + tabbar) NÃO é remontado ao navegar: o router
// troca só `#page-content` e `_updateShell` mexe em texto e classe. Mesmo assim
// ele piscava a cada navegação, porque `::view-transition-old/new(root)` captura
// a viewport INTEIRA — elemento sem `view-transition-name` próprio entra no
// snapshot do root e é cross-fadeado junto, com DOM intacto.
//
// O tabbar já tinha sido excluído assim; sidebar e topbar ficaram para trás.
//
// O teste lê estilo COMPUTADO na página real servida pelo shell de verdade, não
// o texto do CSS: `view-transition-name` é declarado dentro de media query no
// tabbar, e um grep no arquivo não sabe em qual viewport a regra vale.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(candidate => fs.existsSync(candidate));
  return system ? { headless: true, executablePath: system } : { headless: true };
}

/** Nome de view transition computado, ou null quando o elemento não existe. */
async function vtName(page, selector) {
  return page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const name = getComputedStyle(el).viewTransitionName;
    return name && name !== 'none' ? name : '';
  }, selector);
}

async function abrir(t, viewport) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('.db-topbar').waitFor();
  return page;
}

test('SHELL: topbar é opaca (sem backdrop-filter) em 390 e 1440', async t => {
  // Combinação que causava a faixa de ruído de GPU por ~1 quadro na troca de
  // aba: `backdrop-filter` + `view-transition-name` no mesmo elemento. Sem
  // vidro, o snapshot da transição não tem textura de fundo para capturar.
  // O blur também não tinha efeito: nada passa por trás da barra.
  for (const [nome, viewport] of [
    ['telefone', { width: 390, height: 844 }],
    ['desktop', { width: 1440, height: 900 }],
  ]) {
    const page = await abrir(t, viewport);
    const estilo = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.db-topbar'));
      return {
        backdropFilter: cs.backdropFilter,
        background: cs.backgroundColor,
        viewTransitionName: cs.viewTransitionName,
      };
    });
    assert.equal(estilo.backdropFilter, 'none',
      `${nome}: topbar com backdrop-filter — o snapshot da view transition volta a pintar ruído`);
    assert.match(estilo.background, /^rgb\(/,
      `${nome}: topbar precisa de fundo sólido, veio ${estilo.background}`);
    assert.equal(estilo.viewTransitionName, 'topbar',
      `${nome}: view-transition-name da topbar foi perdido (o título volta a fantasiar)`);
  }
});

test('SHELL: sidebar e topbar saem do snapshot root no desktop', async t => {
  const page = await abrir(t, { width: 1280, height: 900 });

  const sidebar = await vtName(page, '.db-sidebar');
  const topbar  = await vtName(page, '.db-topbar');

  assert.ok(sidebar, 'sidebar sem view-transition-name — pisca junto com o conteúdo');
  assert.ok(topbar,  'topbar sem view-transition-name — pisca junto com o conteúdo');
  assert.notEqual(sidebar, topbar,
    `nome duplicado (${sidebar}): dois elementos com o mesmo nome abortam a transição inteira`);
  // O ícone de recolher fica sobre a divisória: no snapshot `root` a metade
  // dele que cobre a sidebar some atrás do grupo dela durante a transição.
  const handle = await vtName(page, '#btn-sidebar-toggle');
  assert.ok(handle, 'ícone de recolher sem view-transition-name — some pela metade ao navegar');
  assert.ok(![sidebar, topbar].includes(handle), `nome duplicado (${handle})`);
});

test('SHELL: topbar e tabbar saem do snapshot root no mobile', async t => {
  const page = await abrir(t, { width: 390, height: 844 });

  const topbar = await vtName(page, '.db-topbar');
  const tabbar = await vtName(page, '.mobile-tabbar');

  assert.ok(topbar, 'topbar mobile sem view-transition-name — pisca a cada navegação');
  // Precedente que motivou a correção: se alguém remover, a regra perde a âncora.
  assert.ok(tabbar, 'tabbar perdeu o view-transition-name que já tinha');
  assert.notEqual(topbar, tabbar, `nome duplicado (${topbar})`);
});

test('SHELL: sidebar/topbar/tabbar não cross-fadeiam o próprio snapshot ao navegar', async t => {
  // Ter `view-transition-name` tira o shell do cross-fade do `root`, mas o par
  // de snapshots old/new do PRÓPRIO grupo ainda animava sozinho — e com o
  // `mix-blend-mode: plus-lighter` do UA o "Actual+" virava fantasma e o
  // subtítulo parecia deslizar para a direita ao trocar "Dashboard" por um
  // rótulo mais largo. `animation: none` nesses pseudos mata a animação.
  const page = await abrir(t, { width: 1280, height: 900 });
  await page.locator('#dash-content').waitFor({ state: 'visible' });
  await page.waitForTimeout(400);

  const supported = await page.evaluate(() => typeof document.startViewTransition === 'function');
  if (!supported) {
    t.skip('startViewTransition indisponível neste Chromium');
    return;
  }

  await page.evaluate(() => {
    /** @type {any} */ (window).__shellAnims = null;
    const orig = document.startViewTransition.bind(document);
    document.startViewTransition = (cb) => {
      const tr = orig(cb);
      tr.ready.then(() => {
        /** @type {any} */ (window).__shellAnims = document.getAnimations()
          .map(a => (a.effect && /** @type {any} */ (a.effect).pseudoElement) || '')
          .filter(pe => /view-transition-(old|new|group)\((sidebar|sidebar-handle|topbar|tabbar)\)/.test(pe));
      }).catch(() => { /** @type {any} */ (window).__shellAnims = ['ready rejeitou']; });
      return tr;
    };
  });

  // Navegação SPA real: o router intercepta o clique e embrulha em startViewTransition.
  await page.locator('a.sb-item', { hasText: 'Plano' }).first().click();
  await page.waitForFunction(() => /** @type {any} */ (window).__shellAnims !== null, null, { timeout: 8000 });
  const shellAnims = await page.evaluate(() => /** @type {any} */ (window).__shellAnims);

  assert.deepEqual(shellAnims, [],
    'sidebar/topbar/tabbar ainda animam o próprio par de snapshots ao navegar — '
    + '"Actual+" vira fantasma e o rótulo desliza. Falta `animation: none` nos '
    + 'pseudos ::view-transition-*(sidebar|topbar|tabbar).');
});

test('SHELL: nenhum view-transition-name é usado duas vezes na mesma viewport', async t => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const page = await abrir(t, viewport);
    const nomes = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('*').forEach(el => {
        const n = getComputedStyle(el).viewTransitionName;
        if (n && n !== 'none') out.push(n);
      });
      return out;
    });
    const repetidos = nomes.filter((n, i) => nomes.indexOf(n) !== i);
    assert.deepEqual(repetidos, [],
      `nome repetido em ${viewport.width}px: ${JSON.stringify(repetidos)}`);
  }
});
