'use strict';
// @ts-check
/**
 * _web-harness.js — bootstrap comum dos testes de página que rodam no Chromium.
 *
 * Antes, cada teste de browser reescrevia à mão `fmtBRL`, `fmtSigned`,
 * `liveNetWorth`, `prevMonth`… — cópias de teste das mesmas regras que o app
 * duplicava, e que portanto podiam passar verdes sobre uma implementação
 * divergente da real. Aqui injetamos o MÓDULO REAL (`lib/format-shared.js`) e
 * reexpomos ao escopo global exatamente como `web/app.js` faz em produção.
 * Só o que depende de DOM/rede continua sendo stub.
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { SHARED_SCRIPTS, FMT_GLOBALS, UI_GLOBALS, exposeSharedGlobals } = require('./_shared-scripts.js');

const ROOT = path.join(__dirname, '..');
// Referência local do servidor falso e da fixture de Agendamentos.
const DEMO_NOW = '2026-06-12T14:00:00';

/** Mesmo bootstrap de locale do shell, sem stubs de tradução/parsing.
 * @param {import('playwright').Page} page @param {string} [locale] */
async function installLocale(page, locale = 'pt-BR') {
  await page.evaluate(value => { document.documentElement.lang = value; }, locale);
  await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'i18next.min.js') });
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'i18n-shared.js') });
  await page.addScriptTag({ content: require('../lib/i18n.js').browserResources() });
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'locale.js') });
}

// Duas diferenças do Chromium no Linux que mudam a MEDIDA da mesma tela, sem
// tocar no CSS:
// - barra de rolagem overlay também no Linux: a clássica ocupa ~15px e, com o
//   `scrollbar-gutter: stable` do `.db-scroll`, encolhe o conteúdo. No macOS
//   (overlay, como no celular) ela não ocupa nada. Sem o flag, 390px de viewport
//   dão 347px de card no Linux e 362px no macOS — o limiar `@container dash`
//   (361.98px) cai num nível diferente e os testes medem outra tela.
// - hinting desligado: o FreeType arredonda o avanço de cada glifo e o texto
//   fica alguns px mais largo que o CoreText do macOS; num rótulo que quebra por
//   4px, isso vira uma linha a mais. O app carrega a própria fonte; o que difere
//   é só a rasterização, não a fonte.
const CHROMIUM_TEST_ARGS = ['--enable-features=OverlayScrollbar', '--font-render-hinting=none'];

/** Chromium do Playwright quando baixado; senão o do sistema. */
function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true, args: CHROMIUM_TEST_ARGS };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(candidate => fs.existsSync(candidate));
  return system
    ? { headless: true, executablePath: system, args: CHROMIUM_TEST_ARGS }
    : { headless: true, args: CHROMIUM_TEST_ARGS };
}

/**
 * `goto` que espera a rede ficar QUIETA: `load` e depois `quietMs` sem nenhuma
 * requisição em voo. É a garantia do `networkidle` (os fetches da página
 * terminaram) com janela curta — o do Playwright espera 500ms fixos de rede
 * parada a cada navegação. Página com polling contínuo não trava: no prazo,
 * segue com o que houver, como o `catch` em volta do `networkidle` fazia.
 * @param {import('playwright').Page} page @param {string} url
 * @param {{timeout?: number, quietMs?: number}} [options]
 */
async function gotoQuiet(page, url, { timeout = 25000, quietMs = 200 } = {}) {
  let inflight = 0;
  let last = Date.now();
  const started = () => { inflight++; };
  const ended = () => { inflight = Math.max(0, inflight - 1); last = Date.now(); };
  page.on('request', started);
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  const deadline = Date.now() + timeout;
  try {
    await page.goto(url, { waitUntil: 'load', timeout }).catch(() => {});
    while (Date.now() < deadline && (inflight > 0 || Date.now() - last < quietMs)) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  } finally {
    page.off('request', started);
    page.off('requestfinished', ended);
    page.off('requestfailed', ended);
  }
}

/**
 * `web/app.css` com as `@font-face` apontando para os woff2 REAIS, embutidos.
 *
 * O CSS de produção pede `/static/fonts/*.woff2`, que numa página montada por
 * `setContent` (about:blank) não resolve: o texto caía na fonte substituta do
 * SISTEMA, e cada máquina tem uma. Teste de "cabe/não cabe" passava na máquina
 * local e reprovava no Ubuntu do CI por 3–15px — medindo uma fonte que o app
 * nunca desenha. Embutir o arquivo faz a medida ser da Plus Jakarta Sans em
 * qualquer lugar.
 * @returns {string}
 */
let _appCss = null;
function appCssWithFonts() {
  if (_appCss) return _appCss;
  const css = fs.readFileSync(path.join(ROOT, 'web', 'app.css'), 'utf8');
  _appCss = css.replace(/url\('\/static\/fonts\/([\w.-]+\.woff2)'\)/g, (_, file) => {
    const b64 = fs.readFileSync(path.join(ROOT, 'web', 'fonts', file)).toString('base64');
    return `url(data:font/woff2;base64,${b64})`;
  });
  if (_appCss.includes('/static/fonts/')) throw new Error('app.css: @font-face fora do padrão url(\'/static/fonts/…\')');
  return _appCss;
}

/**
 * Aplica o CSS de produção (com a fonte real) e só volta depois que os pesos
 * usados pelo app carregaram — medir antes disso é medir a fonte substituta.
 * @param {import('playwright').Page} page
 */
async function addAppCss(page) {
  await page.addStyleTag({ content: appCssWithFonts() });
  await page.evaluate(async () => {
    const family = getComputedStyle(document.documentElement).getPropertyValue('--font').split(',')[0].trim();
    if (!family) throw new Error('--font ausente do :root de app.css');
    await Promise.all(['400', '500', '600', '700', '800']
      .map(weight => document.fonts.load(`${weight} 16px ${family}`)));
    await document.fonts.ready;
  });
}

/**
 * Injeta lib/format-shared.js e reexpõe suas funções como globais, no mesmo
 * contrato que web/app.js estabelece para os scripts de página.
 * @param {import('playwright').Page} page
 */
async function installSharedFormatters(page) {
  for (const file of SHARED_SCRIPTS) await page.addScriptTag({ path: path.join(ROOT, file) });
  await page.evaluate(exposeSharedGlobals, { fmt: FMT_GLOBALS, ui: UI_GLOBALS });
  // O shell de produção sempre publica `Locale`; sem ele os modelos localizados
  // não montam. Testes antigos que só queriam os formatadores ganham o mesmo
  // bootstrap pt-BR, sem precisar repetir a locale em cada arquivo.
  if (!(await page.evaluate(() => Boolean(/** @type {any} */ (window).Locale)))) {
    await installLocale(page, 'pt-BR');
  }
}

/**
 * Stubs de apresentação/infra que não são o objeto do teste. Mantidos mínimos
 * de propósito: tudo que for regra de domínio deve vir do código real.
 * @param {import('playwright').Page} page
 */
async function installDomStubs(page) {
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.Pages = {};
    // Registra o mês corrente para os testes que navegam por direção — em
    // produção quem faz isso é o estado interno do month-nav.
    w.setViewMonth = month => { w.__trxCurrentMonth = month; };
    // Sem mês lembrado por padrão; os testes que dependem dele definem o próprio.
    w.getViewMonth = () => null;
    w.mountMonthNav = () => ({ render() {}, destroy() {} });
    w.initMonthSwipe = () => {};
    w.initPullToRefresh = () => {};
    w.initTooltip = () => {};
    w.mountErrorState = (element, message) => { element.textContent = message; };
    w.serverReachable = () => true;
    w.showToast = () => {};
    w.pill = () => '';
    w.prepareTooltipTargets = root => {
      root.querySelectorAll('[data-tooltip]').forEach(element => {
        if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '0');
      });
    };
  });
  // page.js (ciclo de vida real: guarda de geração, loading/erro/offline,
  // reveal) depois dos stubs, porque é ele quem os consome em tempo de chamada.
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'lib', 'page.js') });
  await installCollapsibles(page);
  await installPageHead(page);
}

/**
 * `renderHeadline`/`mountPageHead` vivem em web/app.js, que o harness não
 * carrega inteiro. Aqui vale a mesma regra dos colapsáveis: extrair o TRECHO
 * REAL em vez de escrever um stub. O antecessor deste bloco ERA um stub de
 * `mountHero`, e um stub que aceita qualquer coisa deixa passar página que
 * monta o cabeçalho errado — foi assim que as cópias divergiram antes.
 * Depende de `esc` e `fitMoney`, que o trecho não traz; os dois entram como
 * mínimos aqui (o `esc` real vem de components.js quando a página o carrega).
 * @param {import('playwright').Page} page
 */
async function installPageHead(page) {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const start = appJs.indexOf('function renderHeadline(');
  const end = appJs.indexOf('// ─── FLOATING TOOLTIP');
  if (start < 0 || end < 0) throw new Error('bloco do cabeçalho não encontrado em web/app.js');
  await page.evaluate(source => {
    const w = /** @type {any} */ (window);
    if (typeof w.esc !== 'function') {
      w.esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    if (typeof w.fitMoney !== 'function') w.fitMoney = () => {};
    // eslint-disable-next-line no-eval
    (0, eval)('const esc = window.esc, fitMoney = window.fitMoney;\n' + source
      + '\nwindow.renderHeadline = renderHeadline;'
      + '\nwindow.mountPageHead = mountPageHead;');
  }, appJs.slice(start, end));
}

/**
 * `initCollapsibles`/`setCollapsibleOpen`/`initScrollShadow` são widgets de DOM
 * e vivem em web/app.js, que o harness não carrega inteiro (ele registra
 * listeners globais e toca em elementos do shell). Em vez de reescrevê-los como
 * stub — o erro que deixou as cópias divergirem —, extraímos o TRECHO REAL do
 * fonte e o avaliamos na página. Função nova que precise ir junto tem que ficar
 * ENTRE `setCollapsibleOpen` e o marcador `// ─── MONTH NAVIGATION`.
 * @param {import('playwright').Page} page
 */
async function installCollapsibles(page) {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const textHelper = appJs.slice(appJs.indexOf('function _uiText('), appJs.indexOf('// ─── DOM REFS'));
  const start = appJs.indexOf('function setCollapsibleOpen(');
  const end = appJs.indexOf('// ─── MONTH NAVIGATION');
  if (start < 0 || end < 0) throw new Error('bloco de colapsáveis não encontrado em web/app.js');
  await page.evaluate(source => {
    // eslint-disable-next-line no-eval
    (0, eval)(source + '\nwindow.initCollapsibles = initCollapsibles;'
      + '\nwindow.setCollapsibleOpen = setCollapsibleOpen;'
      + '\nwindow.initScrollShadow = initScrollShadow;');
  }, textHelper + appJs.slice(start, end));
}

/**
 * `initTopbarScrollToTop` é um widget de shell (IIFE auto-iniciada) em
 * web/app.js, que o harness não carrega inteiro. Mesma regra dos colapsáveis:
 * extrai o TRECHO REAL e o avalia na página — nunca um stub. Como é IIFE, roda
 * na hora da avaliação, então o teste precisa montar o markup do shell ANTES de
 * chamar isto. Função nova que precise ir junto fica ENTRE o marcador
 * `// ─── TOPBAR SCROLL TO TOP` e `// ─── TAB BAR`.
 * @param {import('playwright').Page} page
 */
async function installTopbarScroll(page) {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const start = appJs.indexOf('// ─── TOPBAR SCROLL TO TOP');
  const end = appJs.indexOf('// ─── TAB BAR', start);
  if (start < 0 || end < 0) throw new Error('bloco de scroll-to-top da topbar não encontrado em web/app.js');
  await page.evaluate(source => {
    // eslint-disable-next-line no-eval
    (0, eval)(source);
  }, appJs.slice(start, end));
}

/**
 * O month-nav e o gesto de arrastar REAIS (`mountMonthNav`, `initMonthSwipe`) no lugar do stub
 * de `installDomStubs`, para as páginas que dependem do componente para navegar. Mesmo critério
 * dos colapsáveis: trecho de web/app.js avaliado na página, nunca uma cópia. Chamar depois de
 * `installDomStubs` e `installSharedFormatters`.
 * @param {import('playwright').Page} page
 */
async function installMonthNav(page) {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const navStart = appJs.indexOf('// ─── MONTH NAVIGATION');
  const navEnd = appJs.indexOf('/** @type {{ msg: string', navStart);
  const swipeStart = appJs.indexOf('function initMonthSwipe(');
  const swipeEnd = appJs.indexOf('// ─── TOPBAR SCROLL TO TOP', swipeStart);
  if ([navStart, navEnd, swipeStart, swipeEnd].some(index => index < 0)) {
    throw new Error('blocos de navegação de mês não encontrados em web/app.js');
  }
  await page.evaluate(source => {
    // eslint-disable-next-line no-eval
    (0, eval)(`const { esc } = window;
      const Fmt = window.Locale.fmt;
      const { MONTH_PT, todayMonth, prevMonth, nextMonth, monthLabel, monthNavCeiling } = Fmt;
      ${source}
      window.mountMonthNav = mountMonthNav;
      window.initMonthSwipe = initMonthSwipe;`);
  }, appJs.slice(navStart, navEnd) + appJs.slice(swipeStart, swipeEnd));
}

/** @param {import('playwright').Page} page @param {string[]} files nomes em web/ */
async function loadWebScripts(page, files) {
  if (!(await page.evaluate(() => 'Dobras' in window))) {
    await page.addScriptTag({ path: path.join(ROOT, 'web', 'dobras.js') });
  }
  // As páginas chamam apiFetch/apiJson (web/lib/http.js), carregado antes delas no chrome.
  if (!files.includes('lib/http.js') && !(await page.evaluate(() => typeof (/** @type {any} */ (window)).apiFetch === 'function'))) {
    await page.addScriptTag({ path: path.join(ROOT, 'web', 'lib', 'http.js') });
  }
  // Diálogos compartilhados (web/lib/dialog.js, statement-dialog.js), carregados antes das páginas no chrome.
  for (const file of ['lib/dialog.js', 'lib/statement-dialog.js']) {
    const name = file === 'lib/dialog.js' ? 'bindDialog' : 'openStatementDialog';
    if (files.includes(file) || await page.evaluate(n => typeof (/** @type {any} */ (window))[n] === 'function', name)) continue;
    await page.addScriptTag({ path: path.join(ROOT, 'web', file) });
  }
  for (const file of files) {
    await page.addScriptTag({ path: path.join(ROOT, 'web', file) });
  }
}

/** Roda NO BROWSER: para cada linha de grid, compara a largura do track que cada
 * célula recebeu com a que ela pediria solta (`max-content`).
 *
 * O clone é medido DENTRO da própria linha — fonte e letter-spacing são
 * herdados (`.dtable-row` vira --type-body/13px a 480px, `.txn-row` é --type-body contra os
 * 16px do body) e um clone pendurado no `body` mede tudo com a fonte errada.
 * `position:absolute` o mantém fora do fluxo, então ele não vira item de grade.
 *
 * Cada linha é seu próprio grid container (não há subgrid), então tracks `auto`
 * são dimensionados por linha: a folga precisa ser lida dentro da mesma linha,
 * nunca contra os tracks de uma linha vizinha. */
const _MEASURE_SQUEEZE = () => {
  const naturalWidth = (el) => {
    const clone = el.cloneNode(true);
    clone.style.cssText += ';position:absolute;left:-99999px;top:0;visibility:hidden;'
      + 'width:max-content;max-width:none;overflow:visible;text-overflow:clip;white-space:nowrap;';
    el.parentElement.appendChild(clone);
    // Mesmo arredondamento do track (Math.round dos dois lados): com `ceil` aqui
    // e `round` lá, uma coluna `auto` de 86,4px vira 86 no track e 87 no
    // natural — um déficit de 1px que só existe no arredondamento.
    const w = Math.round(clone.getBoundingClientRect().width);
    clone.remove();
    return w;
  };
  const achados = [];
  for (const row of document.querySelectorAll('.dtable-row, .txn-row, .sched-row')) {
    if (!row.getClientRects().length) continue;   // painel colapsado
    const tracks = getComputedStyle(row).gridTemplateColumns
      .split(' ').map(t => Math.round(parseFloat(t)));
    const naturais = [...row.children].map(naturalWidth);
    const rowWidth = Math.round(row.getBoundingClientRect().width);
    const sobra = tracks.reduce((sum, t, i) => sum + Math.max(t - (naturais[i] ?? 0), 0), 0)
      + Math.max(rowWidth - tracks.reduce((sum, t) => sum + Math.max(t, 0), 0), 0);
    [...row.children].forEach((cell, i) => {
      const width = tracks[i];
      if (width === undefined || Number.isNaN(width)) return;
      // O badge de categoria (.txn-cat) e o ícone (.sched-ico) têm `max-width`
      // próprio e elipse POR DESIGN — são chips de metadado, não o
      // identificador da linha. Numa coluna de largura fixa (que existe para o
      // badge não "dançar" linha a linha), um nome de 40 caracteres truncar é o
      // comportamento pretendido, não a distribuição errada que este guardião
      // caça (descrição espremida com folga na linha).
      if (cell.classList.contains('txn-cat') || cell.classList.contains('sched-ico')) return;
      const slack = width - naturais[i];
      // 1px de tolerância para subpixel: os déficits reais deste defeito eram de
      // 12 a 102px, então a folga não esconde nada que importe.
      if (slack >= -1) return;
      achados.push({
        col: i,
        width,
        natural: naturais[i],
        slack,
        sobra: Math.round(sobra),
        isNum: cell.classList.contains('num') || cell.classList.contains('txn-val'),
        texto: (cell.textContent || '').trim().slice(0, 40),
        secao: (row.closest('section, .card')
          ?.querySelector('h2, h3, .sec-title, .rpt-hd')?.textContent || '').trim().slice(0, 50),
      });
    });
  }
  return achados;
};

/**
 * Falha quando uma coluna aperta o conteúdo tendo espaço livre na mesma linha.
 *
 * As larguras de coluna deste projeto nasceram dimensionadas para 390px e por
 * muito tempo não tiveram degrau para cima: a 1920px o track `1fr` da descrição
 * engolia até 810px enquanto a Categoria ao lado cortava 102px e as colunas de
 * dinheiro transbordavam sobre a vizinha (`.num` não tem `overflow:hidden`, então
 * valor apertado não corta — vaza). É o par de defeitos que o `--cols-lg`
 * corrigiu, e este teste é o que impede os dois de voltarem.
 *
 * Duas regras, nesta ordem:
 *   1. dinheiro NUNCA aperta, com ou sem folga — é a lei do projeto
 *      ("Números nunca truncam; texto sempre pode truncar");
 *   2. texto só pode truncar quando a linha realmente não tem espaço. Abaixo de
 *      `SOBRA_RELEVANTE` truncar é necessidade; acima, é escolha — e a escolha
 *      errada é justamente o defeito.
 *
 * @param {import('playwright').Page} page
 * @param {{label?: string}} [opts]
 */
async function assertNoDesktopSqueeze(page, opts) {
  const assert = require('node:assert');
  const SOBRA_RELEVANTE = 150;
  const achados = await page.evaluate(_MEASURE_SQUEEZE);
  const onde = opts && opts.label ? `${opts.label}: ` : '';

  const dinheiro = achados.filter(a => a.isNum);
  assert.deepEqual(dinheiro.map(a => `${a.secao || 'linha'} col${a.col} `
    + `${a.width}px para ${a.natural}px « ${a.texto} »`), [],
  `${onde}coluna de dinheiro apertada — .num não tem overflow:hidden, então o valor `
    + 'não corta, vaza por cima da célula vizinha');

  const texto = achados.filter(a => !a.isNum && a.sobra >= SOBRA_RELEVANTE);
  assert.deepEqual(texto.map(a => `${a.secao || 'linha'} col${a.col} `
    + `${a.width}px para ${a.natural}px, sobra ${a.sobra}px na linha « ${a.texto} »`), [],
  `${onde}texto truncado com ≥${SOBRA_RELEVANTE}px livres na mesma linha — `
    + 'a largura existe, só não foi distribuída (é para isso que serve --cols-lg)');
}

/** Roda NO BROWSER: acha célula (ou linha) cujo conteúdo não cabe na própria
 * caixa E que não tem como contê-lo.
 *
 * `scrollWidth > clientWidth` diz que o conteúdo excede a caixa; `overflow-x`
 * diz o que acontece com o excesso. Com `hidden` (é o que `.trunc` faz) ele
 * corta com reticências — comportamento legal quando a linha não tem folga.
 * Com `visible` ele é PINTADO por cima da célula vizinha, ou cortado pela borda
 * do card sem scrollbar nenhuma avisando. É esse segundo caso que a lei do
 * projeto proíbe, e é o que esta medição procura.
 *
 * Mede a caixa, não o track, de propósito: `.grade-row` é `display:contents`
 * e não tem caixa nenhuma — foi por isso que a grade escapou de
 * `_MEASURE_SQUEEZE`, que começa descartando linha sem client rect. Aqui quem é
 * medido é a célula, que tem caixa nos dois desenhos.
 *
 * A LINHA também entra: quando os tracks somam mais que a caixa (o `--cols-lg`
 * do Orçado vs Realizado pedia 390px numa linha de 331px), quem transborda é o
 * grid inteiro, e nenhuma célula isolada acusa. */
const _MEASURE_OVERFLOW = () => {
  const CAIXAS = [
    '.dtable-hd', '.dtable-row', '.txn-row', '.sched-row',
    '.dtable-hd > *', '.dtable-row > *', '.txn-row > *', '.sched-row > *',
    '.grade-lbl', '.grade-td', '.grade-th',
  ];
  const achados = [];
  for (const el of document.querySelectorAll(CAIXAS.join(', '))) {
    if (!el.getClientRects().length) continue;          // colapsado ou escondido
    const excesso = el.scrollWidth - el.clientWidth;
    if (excesso <= 1) continue;                          // 1px de tolerância subpixel
    if (getComputedStyle(el).overflowX !== 'visible') continue;  // contido: corta
    achados.push({
      excesso,
      caixa: el.clientWidth,
      conteudo: el.scrollWidth,
      isNum: el.classList.contains('num') || el.classList.contains('txn-val'),
      classe: el.className,
      texto: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40),
      secao: (el.closest('section, .card')
        ?.querySelector('h2, h3, .sec-title, .rpt-hd, .sec-label')?.textContent
        || el.closest('.card')?.id || '').trim().slice(0, 44),
    });
  }
  return achados;
};

/**
 * Falha quando conteúdo transborda uma caixa que não sabe contê-lo.
 *
 * Complementa `assertNoDesktopSqueeze`, que pergunta outra coisa ("a largura
 * existe e não foi distribuída?") e só a 1920px. Este pergunta a lei dura, em
 * qualquer largura: nada pode ser pintado por cima do vizinho nem cortado pela
 * borda do card. Os dois defeitos que ele nasceu para travar:
 *
 *   1. `.grade-lbl` com `nowrap` sem `overflow` num track de 140px fixo —
 *      "🚕 Transporte Urbano e Apps" pede 194px e vazava sobre a primeira
 *      coluna de valores, em TODAS as larguras;
 *   2. o `--cols-lg` do Orçado vs Realizado, cujo mínimo (390px) não cabia na
 *      caixa de 331px que o card recebe a 1024px — a mesma media query que liga
 *      o template largo é a que parte `.rel-charts-grid` em duas colunas. A
 *      coluna Mês colapsava a 0px e o Δ saía cortado como `+R$ 1.5`.
 *
 * @param {import('playwright').Page} page
 * @param {{label?: string}} [opts]
 */
async function assertNoOverflow(page, opts) {
  const assert = require('node:assert');
  const achados = await page.evaluate(_MEASURE_OVERFLOW);
  const onde = opts && opts.label ? `${opts.label}: ` : '';

  assert.deepEqual(achados.map(a => `${a.secao || 'linha'} ${a.isNum ? '[dinheiro] ' : ''}`
    + `${a.caixa}px para ${a.conteudo}px (+${a.excesso}) « ${a.texto} »`), [],
  `${onde}conteúdo transborda caixa sem overflow:hidden — o excesso é pintado por `
    + 'cima da célula vizinha ou cortado pela borda do card, sem scrollbar avisando');
}

/**
 * Remove NBSP de uma string, para comparar texto renderizado sem depender do
 * separador exato do formatador de dinheiro. F3.1 (revisão 18/08/2026, P4)
 * trocou o separador default de formatBRL/formatBRLCompact de espaço comum
 * para NBSP — a mudança certa é normalizar a ASSERÇÃO, nunca reverter o NBSP
 * no código para um teste específico passar. Duas formas, uma função: o
 * caractere cru (U+00A0) sobrevive em textContent/atributos, mas
 * `.innerHTML()` do Playwright serializa o mesmo caractere como a entidade
 * `&nbsp;` — sem tratar as duas, metade dos call sites continuaria quebrada.
 * @param {string} s @returns {string} */
function semNbsp(s) {
  return String(s).replace(/&nbsp;/g, ' ').replace(/ /g, ' ');
}

module.exports = {
  ROOT,
  DEMO_NOW,
  installLocale,
  addAppCss,
  installCollapsibles,
  installTopbarScroll,
  chromiumLaunchOptions,
  gotoQuiet,
  installSharedFormatters,
  installDomStubs,
  installMonthNav,
  loadWebScripts,
  assertNoDesktopSqueeze,
  assertNoOverflow,
  semNbsp,
};
