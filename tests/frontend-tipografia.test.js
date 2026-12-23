// @ts-check
'use strict';
require('./_setup');

/**
 * Guardião de tipografia — uma família só (Plus Jakarta Sans), em toda
 * superfície. Cada asserção corresponde a um vazamento real encontrado por
 * auditoria (medido com Playwright sobre o markup real, não inferido do
 * CSS) e corrigido junto com este arquivo:
 *
 *   1. Controles de formulário (button/input/select/textarea) caíam em
 *      Arial — 9 cópias ad hoc do reset de fonte em web/app.css, e ainda
 *      assim 11 controles sem nenhuma. Fix: reset único
 *      `button,input,optgroup,select,textarea{font:inherit}`.
 *   2. Canvas (Chart.js) sem cauda de fallback resolvia para SERIF quando a
 *      face ainda não tinha carregado — medido via ctx.measureText, idêntico
 *      a `serif`. Fix: Charts.fontFamily/chartFont() passam a usar a stack
 *      completa (Fmt.FONT_STACK), e Charts.ensureChartJs() espera
 *      document.fonts.load() antes de resolver.
 *   3. email/theme.js só declarava font-family no <body> — o motor Word do
 *      Outlook não herda isso para dentro de <table>, caindo em Times New
 *      Roman. Fix: regra `td,th,div,p,span,a,li` no <style> do head.
 *
 * Segue o padrão de tests/_web-harness.js: carrega CSS/markup/módulos reais,
 * nunca um stub — um stub de fontFamily passaria verde sobre uma
 * implementação divergente da real, que foi exatamente como as 9 cópias
 * sobreviveram até agora.
 *
 * As checagens estáticas (CSS, JS e e-mail, sem navegador) ficam em
 * frontend-tipografia-css.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { compactSelect } = require('../web/components.js');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const SITE = path.join(ROOT, 'site');

const appCss = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
const siteCss = fs.readFileSync(path.join(SITE, 'site.css'), 'utf8');

/** Extrai o innerHTML de <body>...</body> de um documento HTML completo. */
function bodyInner(html) {
  const m = html.match(/<body[^>]*>([\s\S]*)<\/body>/);
  if (!m) throw new Error('sem <body> no HTML fornecido');
  return m[1];
}

/**
 * Controles que só existem depois de montados por JS (month-nav, month
 * picker, diálogo de confirmação, revisão de categoria/payee, toggles de
 * Relatórios) — os 7 partials estáticos não contêm esse markup. Reproduz a
 * classe + os filhos mínimos de que cada um depende para o próprio CSS
 * declarar font-size (ex.: .destino-seg só herda tamanho do
 * filho, não do próprio botão).
 */
const JS_RENDERED_CONTROLS_HTML = `
<section data-page="js-rendered">
  <button class="btn btn--primary">Aplicar</button>
  <button class="btn btn--ghost">Expandir tudo</button>
  <button class="month-label">agosto 2026</button>
  <button class="btn month-btn">&rsaquo;</button>
  <button class="btn mp-cell">jan</button>
  <button class="btn mp-year-btn">&lsaquo;</button>
  <button class="collapse-banner-hdr">banner</button>
  <button class="destino-seg"><span class="destino-seg-lbl">x</span></button>
  <button class="fc-scenario-clear">Limpar cenário</button>
  <button class="grade-lbl grade-c-lbl grade-cat-tog">categoria</button>
  <button class="btn btn--danger btn--solid">Excluir</button>
  <select class="uncat-select"><option>x</option></select>
  <input class="uncat-payee-input" value="x">
  <textarea>x</textarea>
</section>`;

/** Monta uma página com app.css + os 7 partials + login + controles via JS. */
function buildAppFixtureHtml() {
  const pages = ['dashboard', 'contas', 'transacoes', 'plano', 'relatorios', 'forecast', 'sobre'];
  const partials = pages.map(p =>
    `<section data-page="${p}">${fs.readFileSync(path.join(WEB, 'partials', `${p}.html`), 'utf8')}</section>`,
  ).join('\n');
  const loginCss = fs.readFileSync(path.join(WEB, 'login.css'), 'utf8');
  const loginHtml = fs.readFileSync(path.join(WEB, 'login.html'), 'utf8');
  const loginBody = `<section data-page="login">${bodyInner(loginHtml)}</section>`;
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">` +
    `<style>${appCss}\n${loginCss}</style></head>` +
    `<body class="db-body">${partials}\n${loginBody}\n${JS_RENDERED_CONTROLS_HTML}</body></html>`;
}

/** Monta a página do site institucional com site.css real. */
function buildSiteFixtureHtml() {
  const indexHtml = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  return indexHtml.replace(/<link[^>]*site\.css[^>]*>/, `<style>${siteCss}</style>`);
}

// ─── APP WEB: todo controle herda a fonte da marca ─────────────────────────

test('app: todo button/input/select/textarea das 7 páginas + login herda a fonte do body', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(buildAppFixtureHtml(), { waitUntil: 'domcontentloaded' });

  const result = await page.evaluate(() => {
    const brand = getComputedStyle(document.body).fontFamily;
    const offenders = [];
    document.querySelectorAll('section[data-page] button, section[data-page] input, ' +
      'section[data-page] select, section[data-page] textarea').forEach(el => {
      const ff = getComputedStyle(el).fontFamily;
      if (ff !== brand) {
        const page = el.closest('[data-page]')?.getAttribute('data-page');
        offenders.push(`${page}: ${el.tagName.toLowerCase()}.${String(el.className).trim()} → ${ff}`);
      }
    });
    return { brand, offenders };
  });

  assert.deepEqual(result.offenders, [],
    `controle(s) fora da fonte da marca (${result.brand}):\n` + result.offenders.join('\n'));
});

test('app: .mp-year-btn declara font-size próprio (único controle sem texto de outra fonte)', async t => {
  // O reset font:inherit também traz o font-size do body (--type-body).
  // .mp-year-btn é uma caixa de 24×24 com o glifo ‹/› direto (sem filho que
  // declare tamanho) — sem font-size explícito, o chevron ficaria grande
  // demais para a caixa. Fixa var(--type-control). Ver web/app.css.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(buildAppFixtureHtml(), { waitUntil: 'domcontentloaded' });
  const fontSize = await page.evaluate(() => {
    const el = document.querySelector('.mp-year-btn');
    return el ? getComputedStyle(el).fontSize : null;
  });
  const expected = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--type-control').trim());
  const expectedPx = await page.evaluate(size => {
    const probe = document.createElement('div');
    probe.style.fontSize = size;
    document.body.appendChild(probe);
    const px = getComputedStyle(probe).fontSize;
    probe.remove();
    return px;
  }, expected);
  assert.equal(fontSize, expectedPx, '.mp-year-btn deveria fixar font-size:var(--type-control), não herdar --type-body do body');
});

// ─── SITE INSTITUCIONAL: mesma regra ───────────────────────────────────────

test('site: todo button/input/select/textarea herda a fonte do body', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(buildSiteFixtureHtml(), { waitUntil: 'domcontentloaded' });

  const result = await page.evaluate(() => {
    const brand = getComputedStyle(document.body).fontFamily;
    const offenders = [];
    document.querySelectorAll('button, input, select, textarea').forEach(el => {
      const ff = getComputedStyle(el).fontFamily;
      if (ff !== brand) {
        offenders.push(`${el.tagName.toLowerCase()}.${String(el.className).trim()} → ${ff}`);
      }
    });
    return { brand, offenders };
  });

  assert.deepEqual(result.offenders, [],
    `controle(s) fora da fonte da marca (${result.brand}):\n` + result.offenders.join('\n'));
});

// ─── CANVAS: Chart.js/D3 nunca caem para serif ─────────────────────────────

test('Charts.fontFamily/chartFont() usam a stack completa, nunca a família bare', async t => {
  const formatShared = fs.readFileSync(path.join(ROOT, 'lib', 'format-shared.js'), 'utf8');
  const chartsJs = fs.readFileSync(path.join(WEB, 'charts.js'), 'utf8');
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<!DOCTYPE html><html><head></head><body><canvas id="c"></canvas></body></html>');
  await page.addScriptTag({ content: formatShared });
  await page.addScriptTag({ content: chartsJs });

  const r = await page.evaluate(() => {
    const ctx = /** @type {HTMLCanvasElement} */ (document.getElementById('c')).getContext('2d');
    const probe = f => { ctx.font = f; return ctx.measureText('R$ 1.234,56 jan').width; };
    return {
      fontFamily: /** @type {any} */ (window).Charts.fontFamily,
      chartFontFamily: /** @type {any} */ (window).Charts.chartFont().family,
      fmtStack: /** @type {any} */ (window).Fmt.FONT_STACK,
      widthWithStack: probe('11px ' + /** @type {any} */ (window).Charts.fontFamily),
      widthSerif: probe('11px serif'),
    };
  });

  assert.equal(r.fontFamily, r.fmtStack, 'Charts.fontFamily deveria ser exatamente Fmt.FONT_STACK');
  assert.equal(r.chartFontFamily, r.fmtStack, 'Charts.chartFont().family deveria ser exatamente Fmt.FONT_STACK');
  assert.notEqual(r.widthWithStack, r.widthSerif,
    'canvas com a face indisponível caiu em serif — a stack precisa de cauda de fallback sans');
});

test('Charts.ensureChartJs() espera document.fonts.load() dos pesos 400/600/700 antes de resolver', async t => {
  const formatShared = fs.readFileSync(path.join(ROOT, 'lib', 'format-shared.js'), 'utf8');
  const chartsJs = fs.readFileSync(path.join(WEB, 'charts.js'), 'utf8');
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<!DOCTYPE html><html><head></head><body></body></html>');
  await page.addScriptTag({ content: formatShared });
  await page.evaluate(() => {
    /** @type {any} */ (window).Chart = { defaults: { font: {}, plugins: { tooltip: {} }, interaction: {} } };
    /** @type {any} */ (window).__loadedFonts = [];
    document.fonts.load = spec => {
      /** @type {any} */ (window).__loadedFonts.push(spec);
      return Promise.resolve([]);
    };
  });
  await page.addScriptTag({ content: chartsJs });
  const loaded = await page.evaluate(async () => {
    await /** @type {any} */ (window).Charts.ensureChartJs();
    return /** @type {any} */ (window).__loadedFonts;
  });
  const weights = loaded.map(spec => Number.parseInt(spec, 10)).sort((a, b) => a - b);
  assert.deepEqual(weights, [400, 600, 700]);
  assert.ok(loaded.every(spec => spec.includes("'Plus Jakarta Sans'")),
    'document.fonts.load deve pedir o nome bare da face — a stack com fallback não resolve @font-face');
});

test('app: contrato semântico mantém corpo e inputs legíveis no mobile', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const expected = { 1440: ['14px', '12px', '14px'], 390: ['13px', '11px', '16px'] };
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.setContent(`<style>${appCss}</style><div class="alloc-item-val">R$ 1.000,00</div>
      <div class="glist-val">4,2 meses</div><div class="txn-val">R$ 100,00</div>
      <div class="dtable-row"><span class="num">R$ 1.000,00</span></div>
      <div class="grade-cat-row"><span class="grade-td">1.000</span></div>
      <div class="cfg-label">Conta</div><div class="alloc-item-lbl">Reserva</div>
      <div class="glist-lbl">Reserva</div><div class="sched-date">12/06</div>
      <div class="cfg-note">Informação auxiliar</div>
      <div class="txn-row"><span class="txn-desc">Descrição longa<span class="trx-acct">Conta</span></span><span class="txn-cat">Categoria</span><span class="txn-val">R$ 1.234,56</span></div>
      <input class="trx-search" value="buscar">`);
    const sizes = await page.evaluate(() => {
      const read = selectors => selectors.map(selector => getComputedStyle(document.querySelector(selector)).fontSize);
      return {
        body: read(['.txn-row', '.txn-val']),
        secondary: read(['.txn-cat', '.trx-acct']),
        input: read(['.trx-search']),
      };
    });
    const [body, secondary, input] = expected[width];
    assert.deepEqual(sizes.body, [body, body], `${width}px: conteúdo operacional e valores`);
    assert.deepEqual(sizes.secondary, [secondary, secondary], `${width}px: badges e metadados`);
    assert.deepEqual(sizes.input, [input], `${width}px: campo de busca`);
    await page.close();
  }
});

test('campos: Automação e login preservam edição em retrato, paisagem e desktop', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const automation = fs.readFileSync(path.join(WEB, 'partials', 'automacao.html'), 'utf8');
  const login = fs.readFileSync(path.join(WEB, 'login.html'), 'utf8');
  const loginCss = fs.readFileSync(path.join(WEB, 'login.css'), 'utf8');
  for (const { width, height, hasTouch, expected } of [
    { width: 390, height: 844, hasTouch: true, expected: '16px' },
    { width: 844, height: 390, hasTouch: true, expected: '16px' },
    { width: 1440, height: 900, hasTouch: false, expected: '14px' },
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch });
    // Os dois últimos são o select compacto dentro de um rótulo de fonte pequena
    // (a Visão dos 60 dias da Projeção, que herdava 11px e dava zoom no iPhone) e
    // o select que troca a categoria de uma transação.
    await page.setContent(`<style>${appCss}</style>${automation}
      <input class="cfg-input"><input class="trx-search">
      <label class="fc-prj-view"><span>Visão</span>${compactSelect('<select class="sel"><option>Caixa</option></select>', 'Caixa')}</label>
      <select class="sel txn-cat-select"><option>Categoria</option></select>`);
    const sizes = await page.locator('.ir-field input, .ir-field select, .cfg-input, .trx-search, select.sel')
      .evaluateAll(fields => fields.map(field => getComputedStyle(field).fontSize));
    assert.ok(sizes.length >= 10, 'markup deve incluir os seis filtros reais, configuração/busca e os dois selects');
    assert.ok(sizes.every(size => size === expected), `${width}px: ${sizes.join(', ')}`);
    // No select compacto o que se lê tem o tamanho do conteúdo, não o do campo;
    // o select nativo fica por cima, invisível, cobrindo a caixa inteira.
    const compact = await page.locator('.sel-wrap').evaluate(wrap => {
      const select = wrap.querySelector('select');
      const [box, inner] = [wrap.getBoundingClientRect(), select.getBoundingClientRect()];
      return { text: getComputedStyle(wrap.querySelector('.sel-text')).fontSize, opacity: getComputedStyle(select).opacity,
        covers: inner.width >= box.width - 2 && inner.height >= box.height - 2 };
    });
    assert.deepEqual(compact, { text: hasTouch && width < 481 ? '13px' : '14px', opacity: '0', covers: true },
      `${width}px: select compacto`);
    await page.setContent(`<style>${appCss}\n${loginCss}</style>${bodyInner(login)}`);
    assert.equal(await page.locator('input[type="password"]').evaluate(field => getComputedStyle(field).fontSize),
      '16px', `${width}px: senha deve manter 16px`);
    await page.close();
  }
});

test('filtro em repouso recua para --text2; ação pendente e filtro aplicado ficam em --text', async t => {
  // O peso do controle no telefone é 16px/400 e não pode encolher (auto-zoom do
  // Safari, travado pelo teste acima), então a hierarquia sai da COR: filtro
  // que não filtra nada recua. Ação pendente (`— escolher —`, `Vincular a…`)
  // abre no mesmo `value=""` e NÃO pode recuar — esconderia trabalho a fazer.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const transacoes = fs.readFileSync(path.join(WEB, 'partials', 'transacoes.html'), 'utf8');
  const automacao = fs.readFileSync(path.join(WEB, 'partials', 'automacao.html'), 'utf8');
  // Markup copiado dos emissores reais: web/transacoes.js:445 e web/contas.js:249.
  const acoes = `<section id="acoes">
    <select class="uncat-select sel"><option value="">— escolher —</option><option value="c1">🛒 Mercado</option></select>
    <select class="sel" data-debt-select><option value="">Vincular a…</option><option value="d1">Empréstimo A</option></select>
  </section>`;
  await page.setContent(`<style>${appCss}</style>${transacoes}${automacao}${acoes}`,
    { waitUntil: 'domcontentloaded' });

  const medido = await page.evaluate(() => {
    const resolve = token => {
      const probe = document.createElement('span');
      probe.style.color = `var(${token})`;
      document.body.appendChild(probe);
      const rgb = getComputedStyle(probe).color;
      probe.remove();
      return rgb;
    };
    const cor = selector => getComputedStyle(document.querySelector(selector)).color;
    const filtros = ['#f-acct', '#f-cat', '#ir-kind', '#ir-confidence',
      '#ir-account', '#ir-category', '#ir-payee'];
    const repouso = filtros.map(selector => [selector, cor(selector)]);
    // O escopo nasce em "No orçamento" — filtro aplicado de fábrica, então
    // começa em --text; só "Todos os escopos" recua.
    const scope = /** @type {HTMLSelectElement} */ (document.querySelector('#f-scope'));
    const escopoPadrao = cor('#f-scope');
    scope.value = 'all';
    const escopoRepouso = cor('#f-scope');
    // Filtro aplicado: transacoes.js repopula o <select> com as contas vivas e
    // seleciona a escolhida — o combo tem de reacender sozinho.
    const acct = /** @type {HTMLSelectElement} */ (document.querySelector('#f-acct'));
    acct.insertAdjacentHTML('beforeend', '<option value="Cartão Visa A">Cartão Visa A</option>');
    acct.value = 'Cartão Visa A';
    return {
      text: resolve('--text'),
      text2: resolve('--text2'),
      repouso,
      escopoPadrao,
      escopoRepouso,
      aplicado: cor('#f-acct'),
      acoes: ['.uncat-select', '[data-debt-select]'].map(selector => [selector, cor(selector)]),
    };
  });

  assert.notEqual(medido.text, medido.text2, '--text e --text2 deveriam diferir');
  assert.deepEqual(medido.repouso.filter(([, rgb]) => rgb !== medido.text2), [],
    `filtro em repouso fora de --text2 (${medido.text2})`);
  assert.equal(medido.escopoPadrao, medido.text,
    'escopo "No orçamento" é filtro aplicado de fábrica e começa em --text');
  assert.equal(medido.escopoRepouso, medido.text2,
    '"Todos os escopos" é o repouso do escopo');
  assert.equal(medido.aplicado, medido.text,
    'filtro com opção escolhida deveria voltar a --text');
  assert.deepEqual(medido.acoes.filter(([, rgb]) => rgb !== medido.text), [],
    `ação pendente recuou junto com os filtros (deveria ficar em ${medido.text})`);
});

test('app: tokens semânticos expõem a escala prevista', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.setContent(`<style>${appCss}</style>`);
    const tokens = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return ['--type-body', '--type-secondary', '--type-badge', '--type-input', '--type-page', '--type-balance']
        .map(name => [name, root.getPropertyValue(name).trim()]);
    });
    const expected = width === 390
      ? [['--type-body', '.8125rem'], ['--type-secondary', '.6875rem'], ['--type-badge', '.6875rem'], ['--type-input', '1rem'], ['--type-page', '1rem'], ['--type-balance', '1.375rem']]
      : [['--type-body', '.875rem'], ['--type-secondary', '.75rem'], ['--type-badge', '.75rem'], ['--type-input', '.875rem'], ['--type-page', '1.5rem'], ['--type-balance', '1.75rem']];
    assert.deepEqual(tokens, expected, `${width}px: tokens semânticos`);
    await page.close();
  }
});

test('app: nenhum destaque tipográfico mobile passa do valor do cabeçalho (nível 1 da escala, 22px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  await page.setContent(`<style>${appCss}</style>
    <div class="phead-month">Setembro 2026</div>
    <div class="phead-val">R$ 43.547,59</div>
    <h1 class="db-page-title">Dashboard</h1>`);
  const sizes = await page.evaluate(() => [
    '.phead-month', '.phead-val', '.db-page-title'
  ].map(selector => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)));
  assert.ok(Math.max(...sizes) <= 22, `destaques mobile devem ficar em até 22px: ${sizes.join(', ')}`);
  assert.equal(sizes[1], 22, 'o valor do cabeçalho é o nível 1 da escala de valores');
  await page.close();
});
