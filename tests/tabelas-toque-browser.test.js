'use strict';
// @ts-check
require('./_setup');

/**
 * Tabelas largas legíveis e alvos de toque no shell real (servidor falso + CSS),
 * em WebKit, no iPhone (390) e no iPad Pro 11" (834 retrato, 1210 paisagem).
 *
 * Trava: a grade mês a mês (Projeção e Relatórios) mantém a 1ª coluna fixa e
 * anuncia conteúdo escondido nos dois lados; Agendamentos mostra o nome da conta
 * e esconde Repete (e "Por mês" repetido) em largura curta; nenhum botão ou link
 * visível tem área tocável menor que 32 px nas páginas tocadas.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT, IPAD_PRO_11_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { erroInterrompido } = require('./_rota-interrompida.js');

const IPAD_PAISAGEM = Object.freeze({ width: IPAD_PRO_11_VIEWPORT.height, height: IPAD_PRO_11_VIEWPORT.width });

/** @param {import('node:test').TestContext} t */
async function abrir(t) {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit)');
    return null;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(webkit, { headless: true });
  let fechando = false;
  t.after(async () => {
    fechando = true;
    await Promise.all(browser.contexts().map(async context => {
      for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
      await context.close().catch(() => undefined);
    }));
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  return { browser, port: /** @type {any} */ (server.address()).port, fechando: () => fechando };
}

/** @param {{browser: import('playwright').Browser, port: number, fechando: () => boolean}} env @param {{width:number,height:number}} viewport @param {string} rota @param {string} pronto @param {((page: import('playwright').Page) => Promise<void>)|null} [preparar] */
async function abrirPagina(env, viewport, rota, pronto, preparar = null) {
  const context = await env.browser.newContext({ viewport, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  if (preparar) await preparar(page);
  await page.goto(`http://127.0.0.1:${env.port}${rota}`, { waitUntil: 'domcontentloaded' });
  await page.locator(pronto).waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(2500);
  return page;
}

for (const [rota, pronto, grade] of [['/forecast', '#fc-content', '#fc-grade'], ['/relatorios', '#rel-content', '#rel-grade']]) {
  test(`TABELA LARGA ${rota}: 1ª coluna fixa e sombra nos dois lados quando há conteúdo escondido (390)`, async t => {
    const env = await abrir(t);
    if (!env) return;
    const page = await abrirPagina(env, IPHONE_VIEWPORT, rota, pronto);
    const r = await page.evaluate(async seletor => {
      const sc = /** @type {HTMLElement} */ (document.querySelector(`${seletor} .tscroll`));
      const espera = () => new Promise(res => requestAnimationFrame(() => setTimeout(res, 80)));
      const lbl = /** @type {HTMLElement} */ (sc.querySelector('.grade-lbl'));
      const sombraLbl = () => getComputedStyle(lbl).boxShadow;
      await espera();
      const inicio = { mais: sc.classList.contains('tscroll--more'), voltar: sc.classList.contains('tscroll--back'),
        mascara: getComputedStyle(sc).maskImage || getComputedStyle(sc).webkitMaskImage, sombra: sombraLbl() };
      const x0 = lbl.getBoundingClientRect().left;
      sc.scrollLeft = 120;
      await espera();
      const meio = { mais: sc.classList.contains('tscroll--more'), voltar: sc.classList.contains('tscroll--back'),
        sombra: sombraLbl(), fixa: getComputedStyle(lbl).position, x: lbl.getBoundingClientRect().left - x0 };
      sc.scrollLeft = sc.scrollWidth;
      await espera();
      const fim = { mais: sc.classList.contains('tscroll--more'), voltar: sc.classList.contains('tscroll--back') };
      return { inicio, meio, fim };
    }, grade);

    assert.equal(r.inicio.mais, true, 'no início há conteúdo à direita');
    assert.equal(r.inicio.voltar, false, 'no início não há nada escondido à esquerda');
    assert.notEqual(r.inicio.mascara, 'none', 'a borda direita esmaece: o corte é visível');
    assert.equal(r.meio.mais && r.meio.voltar, true, 'no meio há conteúdo dos dois lados');
    assert.equal(r.meio.fixa, 'sticky', 'a 1ª coluna é fixa');
    assert.equal(r.meio.x, 0, 'a 1ª coluna não anda com a rolagem');
    assert.notEqual(r.meio.sombra, r.inicio.sombra, 'a coluna fixa ganha sombra quando algo passou por baixo');
    assert.equal(r.fim.mais, false, 'no fim a borda direita para de esmaecer');
    assert.equal(r.fim.voltar, true);
  });
}

for (const viewport of [IPAD_PRO_11_VIEWPORT, IPAD_PAISAGEM]) {
  test(`AGENDAMENTOS (${viewport.width}×${viewport.height}): nome da conta visível, Repete e "Por mês" repetido escondidos`, async t => {
    const env = await abrir(t);
    if (!env) return;
    const page = await abrirPagina(env, viewport, '/agendamentos', '#ag-content');
    const r = await page.evaluate(() => {
      const tab = /** @type {HTMLElement} */ (/** @type {unknown} */ ([...document.querySelectorAll('.ag-tab')].find(el => el.getBoundingClientRect().width > 0)));
      const visivel = (/** @type {Element|null} */ el) => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      const hd = [...tab.querySelectorAll('.dtable-hd > span')].filter(visivel);
      const caixas = hd.map(el => el.getBoundingClientRect());
      const colados = caixas.some((c, i) => i > 0 && c.left < caixas[i - 1].right);
      const nomeConta = tab.querySelector('.ag-row .txn-acct-name');
      return {
        largura: tab.getBoundingClientRect().width,
        pmIgual: tab.classList.contains('ag-pm-same'),
        repete: visivel(tab.querySelector('.ag-rep')),
        porMes: visivel(tab.querySelector('.ag-pm-col')),
        nomeConta: nomeConta ? visivel(nomeConta) && nomeConta.getBoundingClientRect().width > 40 : null,
        colados,
        transborda: [...hd].some(el => el.scrollWidth > el.clientWidth + 1),
      };
    });
    assert.ok(r.largura >= 700 && r.largura < 1000, `largura da tabela ${r.largura} deveria cair no degrau curto`);
    assert.equal(r.repete, false, 'Repete sai em largura curta');
    assert.equal(r.colados, false, 'cabeçalhos não se sobrepõem');
    assert.notEqual(r.nomeConta, false, 'o nome da conta aparece quando há espaço');
    if (r.pmIgual) assert.equal(r.porMes, false, '"Por mês" igual a "Valor" sai');
  });
}

test('AGENDAMENTOS (834×1210): grupo todo mensal esconde o "Por mês" repetido', async t => {
  const env = await abrir(t);
  if (!env) return;
  const page = await abrirPagina(env, IPAD_PRO_11_VIEWPORT, '/agendamentos', '#ag-content', async pagina => {
    await pagina.route('**/api/agendamentos', async route => {
      try {
        const response = await route.fetch();
        const dados = await response.json();
        dados.items = dados.items.map(/** @param {any} item */ item => ({
          ...item,
          countsMonthly: true,
          inCost: true,
          perMonth: item.amount,
          recurrence: { ...item.recurrence, kind: 'monthly', interval: 1, perYear: 12 },
        }));
        await route.fulfill({ response, json: dados });
      } catch (erro) {
        if (env.fechando() && erroInterrompido(erro)) return;
        throw erro;
      }
    });
  });
  const r = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.ag-tab')]
      .filter(el => el.getBoundingClientRect().width > 0);
    const visivel = (/** @type {Element} */ el) => getComputedStyle(el).display !== 'none';
    return {
      grupos: tabs.length,
      todosIguais: tabs.every(el => el.classList.contains('ag-pm-same')),
      porMes: [...document.querySelectorAll('.ag-tab .ag-pm-col')].filter(visivel).length,
    };
  });
  assert.ok(r.grupos > 0, 'a fixture precisa de grupos ativos');
  assert.equal(r.todosIguais, true, 'todos os itens mensais marcam o grupo como "Por mês" = "Valor"');
  assert.equal(r.porMes, 0, 'em largura curta a coluna Por mês sai quando repete o Valor');
});

test('AGENDAMENTOS (1920): largura plena mantém Repete; "Por mês" só fora das mensais', async t => {
  const env = await abrir(t);
  if (!env) return;
  const context = await env.browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${env.port}/agendamentos`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ag-content').waitFor({ state: 'visible', timeout: 15000 });
  const r = await page.evaluate(() => {
    const visivel = (/** @type {string} */ selector) => {
      const el = document.querySelector(selector);
      return !!el && getComputedStyle(el).display !== 'none';
    };
    return [visivel('#ag-tab-monthly .ag-rep'), visivel('#ag-tab-monthly .ag-pm-col'),
      visivel('#ag-tab-weekly .ag-pm-col')];
  });
  assert.deepEqual(r, [true, false, true]);
});

const PAGINAS_TOQUE = [
  ['/dashboard', '#dash-content'], ['/forecast', '#fc-content'], ['/relatorios', '#rel-content'],
  ['/agendamentos', '#ag-content'], ['/plano', '#pl-content'], ['/contas', '#cnt-content'],
  ['/mercado', '#mkt-content'], ['/sobre', '#sb-state'],
];

for (const viewport of [IPHONE_VIEWPORT, IPAD_PRO_11_VIEWPORT]) {
  test(`TOQUE (${viewport.width}px): nenhum botão ou link visível com área tocável menor que 32 px`, async t => {
    const env = await abrir(t);
    if (!env) return;
    /** @type {string[]} */ const todos = [];
    for (const [rota, pronto] of PAGINAS_TOQUE) {
      const page = await abrirPagina(env, viewport, rota, pronto);
      const pequenos = await page.evaluate(() => {
        /** @param {Element} el */
        const area = el => {
          // Perto da borda da janela o ponto de prova sairia da tela.
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect();
          // Área tocável de verdade: quanto, em cada eixo, o ponto ainda resolve para o controle.
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          const acerta = (/** @type {number} */ x, /** @type {number} */ y) => {
            const alvo = document.elementFromPoint(x, y);
            return !!alvo && (alvo === el || el.contains(alvo));
          };
          const alcance = (/** @type {number} */ dx, /** @type {number} */ dy) => {
            let n = 0;
            while (n < 30 && acerta(cx + dx * (n + 1), cy + dy * (n + 1))) n++;
            return n;
          };
          return {
            w: Math.max(r.width, 2 * Math.min(alcance(1, 0), alcance(-1, 0)) + 2),
            h: Math.max(r.height, 2 * Math.min(alcance(0, 1), alcance(0, -1)) + 2),
          };
        };
        return [...document.querySelectorAll('button, a[href], [role="button"]')].flatMap(el => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          if (!r.width || !r.height || cs.visibility === 'hidden' || cs.opacity === '0' || cs.pointerEvents === 'none' || /** @type {HTMLButtonElement} */ (el).disabled) return [];
          if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return [];
          // Link no meio de uma frase é isento (WCAG 2.5.8, "inline").
          if (el.tagName === 'A' && cs.display === 'inline' && el.parentElement
            && (el.parentElement.textContent || '').trim().length > (el.textContent || '').trim().length + 3) return [];
          const { w, h } = area(el);
          return w < 32 || h < 32
            ? [`${el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]} ${Math.round(w)}×${Math.round(h)}`]
            : [];
        });
      });
      todos.push(...pequenos.map(p => `${rota} ${p}`));
      await page.context().close();
    }
    assert.deepEqual(todos, [], `@${viewport.width}: alvos pequenos`);
  });
}
