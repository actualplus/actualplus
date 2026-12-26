// @ts-check
'use strict';
require('./_setup');

/**
 * Regression test for the visual design system padronization.
 * Verifies that:
 *   1. Legacy CSS classes were removed (no regression reintroducing them)
 *   2. New base components (.card, .alert, .sec-title, .sec-hd-row, .pill--*) are defined
 *   3. Design tokens (--space-*, --radius-card, --shadow-*, --hover-bg, ...) are present
 *   4. @keyframes spin is absent (dead .spinner class + keyframes removed;
 *      pull-to-refresh's own @keyframes ptr-spin is the only spinner now)
 *   5. Each new base component has at least one consumer in JS/HTML (not dead CSS)
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');

test('relatórios não usam rótulos financeiros ambíguos ou rigidez fixa', () => {
  const relatoriosJs = fs.readFileSync(path.join(WEB, 'relatorios.js'), 'utf8');
  assert.ok(!/max:\s*100/.test(relatoriosJs), 'rigidez ainda fixa o teto em 100%');
  assert.ok(!/\bPoupança\b/.test(relatoriosJs.match(/function _renderDestinoHeader[\s\S]*?\n\}/)?.[0] || ''),
    'o resultado operacional ainda está rotulado apenas como Poupança');
  assert.ok(!relatoriosJs.includes('todo cálculo de despesa/Big-4'),
    'fluxos técnicos ainda afirmam que investimentos e reserva não alimentam indicadores patrimoniais');
});

test('dashboard model is precached for offline navigation', () => {
  const sw = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
  assert.ok(
    sw.includes("'/static/dashboard-model.js?v=' + VERSION"),
    'service worker must precache dashboard-model.js',
  );
});

test('contas model is precached for offline navigation', () => {
  const sw = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
  assert.ok(
    sw.includes("'/static/contas-model.js?v=' + VERSION"),
    'service worker must precache contas-model.js',
  );
});

test('transacoes model is precached for offline navigation', () => {
  const sw = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
  assert.ok(
    sw.includes("'/static/transacoes-model.js?v=' + VERSION"),
    'service worker must precache transacoes-model.js',
  );
});

test('páginas de transações usam o badge compartilhado, não uma cópia própria', () => {
  // Contrato mais forte que "chama transferLabel": nenhuma página monta o badge
  // à mão. O SVG de transferência era copy-paste literal em três arquivos.
  for (const file of ['transacoes.js', 'contas.js']) {
    const source = fs.readFileSync(path.join(WEB, file), 'utf8');
    assert.match(source, /txnCategoryBadge\(|txnRowHtml\(/, `${file} não usa o badge compartilhado`);
    assert.ok(!source.includes('icon-transfer'),
      `${file} voltou a montar o badge de transferência à mão — use txnCategoryBadge`);
  }
  const dashboardSource = fs.readFileSync(path.join(WEB, 'dashboard.js'), 'utf8');
  assert.doesNotMatch(dashboardSource, /txnRowHtml\(|icon-transfer/,
    'o dashboard não monta mais linhas de transação desde que Últimas saiu');
  const components = fs.readFileSync(path.join(WEB, 'components.js'), 'utf8');
  assert.match(components, /TrxModel\.transferLabel\(t, context\)/,
    'components.js deve obter o rótulo do modelo compartilhado no contexto do render');
});

test('Plano Consciente usa modelo canônico e o precacheia para navegação offline', () => {
  const sw = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
  const plano = fs.readFileSync(path.join(WEB, 'plano.js'), 'utf8');
  assert.ok(sw.includes("'/static/plano-model.js?v=' + VERSION"));
  assert.ok(plano.includes('window.PlanoModel'));
  assert.ok(!plano.includes('function _pillarStates'));
  assert.ok(!plano.includes("label: 'Livre'"));
  // A lista acompanha o desenho: a manchete deixou de ser o total de despesas
  // (que virou contexto de uma linha no cabeçalho) e o título da seção deixou de
  // repetir o nome do produto. O que o guarda protege é que a página siga
  // RENDERIZANDO os blocos canônicos a partir do modelo, não que a copy nunca mude.
  const context = require('../lib/i18n').createLocaleContext('pt-BR');
  const model = require('../web/plano-model').createForLocale(context);
  assert.equal(context.t('plano:head.baseReceived'), 'receita-base recebida');
  assert.equal(context.t('plano:month.title'), 'Plano do mês');
  const composition = model.compositionView({ income: { effective: 1000 }, expenses: { other: 100 } });
  assert.equal(composition.segments.find(s => s.key === 'other').label, 'Outros');
  assert.equal(composition.segments.find(s => s.key === 'unallocated').label, 'Não alocado');
});

test('Plano Consciente usa botões nativos nos banners e alvos de toque de 44px', () => {
  const plano = fs.readFileSync(path.join(WEB, 'plano.js'), 'utf8');
  assert.match(plano, /<button[^>]*class="collapse-banner-hdr"/);
  assert.ok(!plano.includes('class="collapse-banner-hdr" role="button"'));
  assert.ok(!plano.includes('class="collapse-banner-title" data-tooltip='));
  assert.ok(plano.includes('prepareTooltipTargets(plContent)'));
  const bannerBody = ruleBodyFor(css, 'collapse-banner-hdr');
  const monthBody = ruleBodyFor(css, 'month-label');
  assert.ok(bannerBody && /min-height:\s*44px/.test(bannerBody));
  assert.ok(monthBody && /min-height:\s*44px/.test(monthBody));
});

test('tooltip é limitado horizontal e verticalmente à viewport', () => {
  const appJs = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  assert.ok(appJs.includes('maxLeft'));
  assert.ok(appJs.includes('maxTop'));
  assert.match(appJs, /Math\.max\(8,\s*Math\.min\(maxLeft,\s*left\)\)/);
  assert.match(appJs, /Math\.max\(8,\s*Math\.min\(maxTop,\s*top\)\)/);
});

test('tooltip preserva leitura por toque e encerra o scrub ao soltar', () => {
  const appJs = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  assert.match(appJs, /addEventListener\(['"]touchend['"],\s*function\s*\(\)\s*\{\s*if\s*\(scrubRoot\)\s*ctl\.hideTouch\(\)/);
  assert.match(appJs, /tip\.style\.transition\s*=\s*['"]none['"]/);
  assert.match(appJs, /matchMedia\(['"]\(hover:\s*none\)['"]\)\.matches/);
  assert.match(appJs, /addEventListener\(['"]mousemove['"],\s*onMouseMove/);
  assert.match(appJs, /target\.matches\(['"]:focus-visible['"]\)/);
});

test('dashboard renders the canonical complete allocation contract', () => {
  const dashboard = fs.readFileSync(path.join(WEB, 'dashboard.js'), 'utf8');
  assert.ok(!dashboard.includes('_monthResultProjection'), 'projeção financeira parcial ainda existe');
  assert.ok(!dashboard.includes('allocSplit'), 'frontend ainda consome allocSplit');
  for (const key of [
    // Rótulos do cabeçalho: a manchete alterna entre cota diária (caixa
    // positivo), buraco de caixa (negativo) e resultado (mês fechado). A
    // Alocação da receita (Outras despesas/Não alocado/retirada de) saiu do
    // Dashboard na fase 3 (PLAN.md) — fundida em "Para onde foi o dinheiro"
    // (web/mes.js), que não tem contrato de rótulo equivalente.
    'head.available',
    'head.shortfall',
    'head.result',
  ]) {
    assert.ok(dashboard.includes("tr('" + key + "'"), `dashboard não cobre o rótulo financeiro "${key}"`);
  }
});

test('dashboard possui título principal e regiões nomeadas', () => {
  const template = fs.readFileSync(path.join(WEB, 'partials', 'dashboard.html'), 'utf8');
  const { localizeTemplate } = require('../lib/localized-template');
  const { createLocaleContext } = require('../lib/i18n');
  for (const locale of ['en', 'pt-BR']) {
    const html = localizeTemplate(template, createLocaleContext(locale));
    assert.match(html, /<h1[^>]*id="dashboard-title"[^>]*class="sr-only"[^>]*>Dashboard<\/h1>/);
    assert.match(html, /<header[^>]*id="dash-head"[^>]*aria-labelledby="dashboard-title"/);
    assert.ok(html.includes(locale === 'en' ? 'aria-label="Financial overview"' : 'aria-label="Visão financeira"'));
  }
});

test('dashboard usa headings semânticos nos cards dinâmicos', () => {
  const dashboard = fs.readFileSync(path.join(WEB, 'dashboard.js'), 'utf8');
  assert.ok(dashboard.includes('cardHeading(tr('), 'títulos de card usam cardHeading (h2.rpt-title)');
  for (const cls of ['upc-hd']) {
    assert.ok(dashboard.includes(`<h2 class="${cls}`), `heading h2 ausente para .${cls}`);
    const body = ruleBodyFor(css, cls);
    assert.ok(body && /margin(?:-top)?:\s*[^;]+/.test(body), `.${cls} não neutraliza a margem nativa do h2`);
  }
});

test('tooltip implementa foco, Escape e semântica ARIA', () => {
  const appJs = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  assert.match(appJs, /role.*tooltip/);
  assert.match(appJs, /focusin/);
  assert.match(appJs, /focusout/);
  assert.match(appJs, /Escape/);
  assert.match(appJs, /aria-describedby/);
  assert.match(appJs, /prepareTooltipTargets/);
});

/** @param {string} cssText @returns {Set<string>} */
function classesDefinedIn(cssText) {
  const set = new Set();
  for (const m of cssText.matchAll(/\.([a-zA-Z][\w-]*)/g)) set.add(m[1]);
  return set;
}

/**
 * Body of the first CSS rule whose selector list contains `.cls` (exact match).
 * @param {string} cssText @param {string} cls @returns {string|null}
 */
function ruleBodyFor(cssText, cls) {
  // Comentários fora ANTES da busca: `[^{}]*` atravessa texto livre, então um
  // comentário que apenas CITA `.num` era lido como início do seletor e o
  // teste passava a inspecionar o corpo da regra seguinte. O mesmo defeito já
  // tinha sido corrigido à mão no guarda de `.sec-title`; aqui ele morre na
  // origem, para todo call site.
  const re = new RegExp('\\.' + cls + '(?![\\w-])[^{}]*\\{([^}]*)\\}');
  const m = cssText.replace(/\/\*[\s\S]*?\*\//g, '').match(re);
  return m ? m[1] : null;
}

/**
 * Bodies of every CSS rule whose selector is exactly `selector` (e.g.
 * '.toast.ok'), alone or heading a selector list, literal match — covers selectors that legitimately repeat
 * across multiple rule blocks (e.g. a base rule plus an @media override).
 * @param {string} cssText @param {string} selector @returns {string[]}
 */
function allRuleBodiesFor(cssText, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped + '\\s*(?:,[^{}]*)?\\{([^}]*)\\}', 'g');
  return Array.from(cssText.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(re), (m) => m[1]);
}

/** @returns {string[]} concatenated text of all web/*.js + web/partials/*.html */
function frontendSourceText() {
  /** @type {string[]} */
  const chunks = [];
  for (const ent of fs.readdirSync(WEB, { withFileTypes: true })) {
    if (ent.isFile() && ent.name.endsWith('.js')) {
      chunks.push(fs.readFileSync(path.join(WEB, ent.name), 'utf8'));
    }
  }
  const partials = path.join(WEB, 'partials');
  for (const ent of fs.readdirSync(partials, { withFileTypes: true })) {
    if (ent.isFile() && ent.name.endsWith('.html')) {
      chunks.push(fs.readFileSync(path.join(partials, ent.name), 'utf8'));
    }
  }
  return chunks;
}

test('legacy CSS classes are absent from app.css', () => {
  const legacy = [
    'section', 'section-title', 'section-desc', 'section-body', 'section-header',
    'sidebar-group', 'sidebar-item', 'sidebar-item-badge', 'db-skel-wrap',
    'pill-g', 'pill-a', 'pill-m', 'b4-ok', 'b4-fail', 'b4-warn', 'b4-zero',
    // `.chip` saiu daqui: o nome foi reaproveitado pelo chip unificado (ver o teste de selos e chips).
    // Fase 2 (2.5): dead CSS from the removed .env-editor page. .overlay(-card)
    // and .cfg-section* are kept — no later phase claims them yet. Fase 3.1
    // resolved .cfg-test-btn/-result, .cfg-sec-header-actions, .chip-add-btn,
    // .field-reset-btn, .field-reveal-*, and .btn-danger/-link/-logout/-refresh:
    // all deleted outright (zero real consumers) — see T10 below. Fase 3.2
    // resolved .badge-required/-secret/-optional the same way (zero real
    // consumers) — see T12 below.
    'content', 'field', 'field-grid-2', 'field-hint', 'field-label',
    'field-msg', 'field-input-wrap', 'field-ok-icon',
    'toggle-wrap', 'toggle', 'toggle-label',
    'notif-matrix', 'notif-name', 'notif-when', 'mobile-save-bar',
    'cfg-sidebar', 'cfg-sb-search', 'cfg-sb-search-icon', 'cfg-sb-search-input',
    'cfg-sb-nav', 'cfg-sb-nav-group', 'cfg-sb-nav-item', 'cfg-sb-nav-dot',
    'cfg-sb-nav-badge', 'cfg-sb-actions', 'cfg-content', 'cfg-highlight',
    'is-valid', 'is-invalid', 'is-warning',
    'percent-input-wrap', 'percent-suffix', 'brl-input-wrap', 'brl-prefix',
    'chip-select', 'chip-label', 'chip-rm', 'chip-add-wrap',
    'chip-add-input', 'chip-limit-input', 'chip-offline-hint',
    'acct-pairs-editor', 'acct-pairs-table', 'acct-pair-unknown',
    'acct-pair-name', 'acct-pair-missing', 'acct-editor-offline',
    'acct-editor-offline-msg', 'bank-icons-editor', 'bank-icons-table',
    'bank-icon-name', 'bank-icon-input',
    'adv-subsection', 'adv-sub-body', 'adv-sub-title',
    // Follow-up cleanup: CSS orphaned by the Chart.js migration (PRs #361/362)
    // — Patrimônio Líquido/Taxa de Poupança/Tendência/Rigidez/Fluxo diário
    // now render via <canvas>. .tl-card/-hd/-title/-summary/-fcast*/-legend/
    // -leg* are NOT listed here — that frame/legend markup is still used.
    'nw-rows', 'nw-row', 'nw-month', 'nw-bar-wrap', 'nw-bar', 'nw-val', 'nw-delta',
    'sr-wrap', 'sr-ref', 'sr-cols', 'sr-col', 'sr-pct', 'sr-bar-w', 'sr-bar',
    'sr-ok', 'sr-warn', 'sr-low', 'sr-lbl',
    'tend-chart', 'tend-col', 'tend-stack', 'tend-fixed', 'tend-gf', 'tend-other',
    'tend-total', 'tend-lbl',
    'rig-rows', 'rig-row', 'rig-month', 'rig-bar-w', 'rig-ref', 'rig-bar',
    'rig-ok', 'rig-warn', 'rig-crit', 'rig-pct',
    'tl-chart', 'tl-zero', 'tl-col', 'tl-half', 'tl-top', 'tl-bot', 'tl-up',
    'tl-dn', 'tl-today', 'tl-up-fcast', 'tl-dn-fcast', 'tl-col-fcast', 'tl-axis',
    'sync-tag', 'layout',
    // Pull-to-refresh spinner polish: generic .spinner had zero consumers
    // (every page uses skeleton loaders) — removed with its @keyframes spin.
    'spinner',
  ];
  for (const c of legacy) {
    const re = new RegExp('\\.' + c + '(?![\\w-])');
    assert.ok(!re.test(css), 'legacy .' + c + ' still defined in app.css');
  }
  assert.ok(!/#sections(?![\w-])/.test(css), 'legacy #sections still defined in app.css');
  assert.ok(!/#cfg-sections(?![\w-])/.test(css), 'legacy #cfg-sections still defined in app.css');
});

test('base design-system components are defined', () => {
  const defined = classesDefinedIn(css);
  for (const c of [
    'card', 'card--flush', 'alert', 'alert--bad',
    'sec-title', 'sec-hd-row', 'pill--ok', 'pill--warn', 'pill--bad', 'pill--mute',
  ]) {
    assert.ok(defined.has(c), '.' + c + ' not defined in app.css');
  }
});

test('design tokens are defined', () => {
  for (const t of [
    '--space-4', '--radius-card', '--shadow-card', '--shadow-overlay',
    '--hover-bg', '--active-bg', '--card-pad',
  ]) {
    assert.ok(css.includes(t), t + ' not defined in app.css');
  }
});

test('toda var() usada em app.css é definida ali ou setada inline por JS', () => {
  // Uma var(--*) sem definição é inválida em computed-value time: a
  // propriedade cai em herança em silêncio (I8: --card-bord/--txt-muted/
  // --lh-tight apagaram borda, cor e line-height sem nenhum erro).
  // As variáveis da allowlist são setadas por JS (style inline ou
  // setProperty), nunca por folha de estilo — cada uma tem call site:
  //   --cols/--cols-sm/--cols-lg  .dtable inline (forecast/relatorios/plano)
  //   --stick/--stick-lg          .tscroll inline
  //   --sw                        hachura de fonte, inline no segmento
  //   --meter-pct                 contas.js (cheque especial)
  //   --offline-banner-h          app.js (setProperty, banner offline)
  //   --pl-pillar-color           plano.js (scorecard)
  //   --cells                     .acct-limit-grid inline (contas.js) — o
  //                               número de colunas vem da contagem de células,
  //                               porque só o markup sabe quantas o card tem
  //   --spark-l/-w/-dx/-dy        mercado.js — faixa e ponto de cada leitura
  //                               da sparkline (coordenada do modelo)
  //   --windows                   sobre.js (setProperty) — colunas da faixa de
  //                               janelas do dia, uma por DAEMON_SYNC_WINDOWS
  //   --tag-color                 transacoes.js inline — cor cadastrada do chip
  const inlineSet = new Set([
    '--cols', '--cols-sm', '--cols-lg', '--stick', '--stick-lg',
    '--sw', '--meter-pct', '--offline-banner-h', '--pl-pillar-color', '--cells',
    '--spark-l', '--spark-w', '--spark-dx', '--spark-dy', '--windows', '--tag-color',
  ]);
  const used = new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]));
  const defined = new Set([...css.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map(m => m[1]));
  for (const v of used) {
    assert.ok(defined.has(v) || inlineSet.has(v),
      'var(' + v + ') usada em app.css mas nunca definida (nem setada inline por JS)');
  }
});

test('swatch da legenda da timeline espelha a cor do mark do gráfico', () => {
  // O dot é o swatch da série — veste a cor do mark, não a cor-base do
  // estado. A divergência original: dot em --green/--red (escuros) × mark em
  // --green-l/--red-h (chartColors, web/charts.js). Teste de um arquivo só
  // pegava a metade da divergência.
  const chartsJs = fs.readFileSync(path.join(WEB, 'charts.js'), 'utf8');
  const greenMark = /green:\s*cssVar\('(--[\w-]+)'\)/.exec(chartsJs)?.[1];
  const redMark = /red:\s*cssVar\('(--[\w-]+)'\)/.exec(chartsJs)?.[1];
  assert.ok(greenMark && redMark, 'chartColors() sem tokens green/red reconhecíveis');
  const inc = /\.tl-leg-inc\s*{[^}]*}/.exec(css)?.[0] || '';
  const exp = /\.tl-leg-exp\s*{[^}]*}/.exec(css)?.[0] || '';
  assert.ok(inc.includes(greenMark),
    '.tl-leg-inc (' + inc + ') não veste o token do mark verde (' + greenMark + ')');
  assert.ok(exp.includes(redMark),
    '.tl-leg-exp (' + exp + ') não veste o token do mark vermelho (' + redMark + ')');
});

test('@keyframes spin is absent (dead .spinner class removed)', () => {
  const count = (css.match(/@keyframes spin\b/g) || []).length;
  assert.equal(count, 0, '@keyframes spin defined ' + count + ' times, expected 0');
});

test('each new base component has at least one consumer in JS/HTML', () => {
  const chunks = frontendSourceText();
  // class names that should appear in some frontend source file (as a class attr value)
  const components = [
    'card', 'card--flush', 'alert--bad',
    'sec-title', 'sec-hd-row', 'pill--ok', 'pill--warn', 'pill--bad', 'pill--mute',
  ];
  for (const cls of components) {
    const hasConsumer = chunks.some(txt => txt.includes(cls));
    assert.ok(hasConsumer, '.' + cls + ' is defined but has no consumer in web/*.js or web/partials/*.html');
  }
});

test('cabeçalho de página é compartilhado — definido em app.css, produzido só por app.js', () => {
  // Substituiu o hero/glassrow no redesign de 2026-08. `mountPageHead` é o
  // único produtor dessas classes — nenhuma página as emite manualmente.
  const defined = classesDefinedIn(css);
  for (const c of [
    'phead', 'phead-top',
    'phead-month', 'phead-r', 'phead-lbl', 'phead-val', 'phead-ctx',
  ]) {
    assert.ok(defined.has(c), '.' + c + ' not defined in app.css');
  }
  const appJsChunks = frontendSourceText().filter(txt =>
    txt.includes('function renderHeadline(') || txt.includes('function mountPageHead('));
  assert.ok(appJsChunks.length > 0, 'renderHeadline/mountPageHead not found in app.js');
  assert.ok(!/\.dash-(shell|hero|glass)(?![\w-])/.test(css), 'legacy .dash-shell/.dash-hero/.dash-glass still defined in app.css');
});

test('T7 — todo partial de página traz o cabeçalho canônico, sem prefixo de página nas classes', () => {
  // O markup é fixo no partial (mountPageHead escreve dentro dele), então cada
  // página precisa dos três slots. Prefixo de página só no id, nunca na classe.
  // Sem exceção: página sem número para manchete (Configuração, Automação) usa
  // o encaixe do Mercado — título no .phead-month, ações no .phead-r--acoes.
  // O header com classe extra também conta: `class="phead ir-head"` deixou a
  // Automação fora deste guardião, com um cabeçalho que destoava das demais.
  const dir = path.join(WEB, 'partials');
  for (const name of fs.readdirSync(dir)) {
    const html = fs.readFileSync(path.join(dir, name), 'utf8');
    if (!/<header[^>]*class="phead[" ]/.test(html)) continue;
    assert.match(html, /<header[^>]*class="phead"/, `${name}: o header é só .phead, sem classe de página`);
    assert.match(html, /class="phead-ctx"/, `${name}: .phead-ctx ausente`);
    assert.match(html, /class="phead-top"/, `${name}: .phead-top ausente`);
    assert.match(html, /class="phead-r[" ]/, `${name}: .phead-r ausente (mountPageHead escreve aqui)`);
    assert.match(html, /class="phead-month[" ]/, `${name}: .phead-month ausente (mês ou título da página)`);
    assert.ok(!/(cat-|csp-|rel-|fc-|trx-|cnt-|dash-|pl-)phead/.test(html),
      `${name}: classe de cabeçalho com prefixo de página`);
  }
});

test('T20 — .phead-ctx quebra linha (não trunca dados financeiros)', () => {
  // Regressão herdada do .hero-decompose: #392 pôs white-space:nowrap+ellipsis
  // ali, escondendo valores em telas estreitas. O contexto do cabeçalho é UMA
  // linha por disciplina de design, nunca por clipping — o que não couber tem
  // seção dona e deve ser movido, não cortado.
  const m = css.match(/\.phead-ctx\s*\{([^}]*)\}/);
  assert.ok(m, '.phead-ctx rule not found in app.css');
  assert.ok(!/white-space\s*:\s*nowrap/.test(m[1]),
    '.phead-ctx não pode ter white-space:nowrap — esconderia valores em telas estreitas');
  assert.ok(!/text-overflow\s*:\s*ellipsis/.test(m[1]),
    '.phead-ctx não pode truncar: número escondido não parece escondido');
});

test('T1 — report value classes use tabular-nums', () => {
  // Every class that renders digits must align in columns (proportional font →
  // variable-width digits otherwise). Guards against D1 regression.
  const valueSelectors = [
    'val-pos', 'val-neg',
  ];
  for (const cls of valueSelectors) {
    const body = ruleBodyFor(css, cls);
    assert.ok(body !== null, '.' + cls + ' rule not found in app.css');
    assert.ok(
      /font-variant-numeric:\s*tabular-nums/.test(body),
      '.' + cls + ' renders digits but lacks font-variant-numeric: tabular-nums',
    );
  }
});

test('T5 — no ad-hoc 6/7/9/11px border-radius (use --radius-* tokens)', () => {
  // Radii must come from the token scale, not magic px values. Guards D10.
  const adhoc = css.match(/border-radius:\s*(?:6|7|9|11)px/g) || [];
  assert.equal(
    adhoc.length, 0,
    'ad-hoc border-radius found (use --radius-* tokens): ' + adhoc.join(', '),
  );
});

test('eyebrow + value tokens are defined', () => {
  for (const t of [
    '--radius-control', '--eyebrow-fs', '--eyebrow-fw', '--eyebrow-ls',
    '--eyebrow-color', '--val-pos', '--val-neg',
  ]) {
    assert.ok(css.includes(t), t + ' not defined in app.css');
  }
});

test('T2 — no duplicate helpers in page scripts', () => {
  // After Fase 2, dashboard/relatorios/contas/plano must NOT redefine
  // helpers that live in app.js. Guards D2 regression.
  const pageScripts = ['dashboard.js', 'relatorios.js', 'contas.js', 'plano.js'];
  const noRedeclare = {
    'MONTH_PT': /(?:^|[\s;])const\s+MONTH_PT\s*=/,
    'todayMonth': /(?:^|[\s;])function\s+todayMonth\s*\(/,
    'prevMonth': /(?:^|[\s;])function\s+prevMonth\s*\(/,
    'nextMonth': /(?:^|[\s;])function\s+nextMonth\s*\(/,
    'fmtBRL': /(?:^|[\s;])function\s+fmtBRL\s*\(/,
    'renderNav': /(?:^|[\s;])function\s+renderNav\s*\(/,
  };
  for (const file of pageScripts) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    for (const [helper, re] of Object.entries(noRedeclare)) {
      assert.ok(
        !re.test(src),
        `${file} still redeclares ${helper} (should come from app.js)`,
      );
    }
  }
});

test('T3 — mountMonthNav defined in app.js, each partial has one *-nav-mount', () => {
  // mountMonthNav must exist in app.js (single source of truth for month nav).
  // Each page partial must have exactly one *-nav-mount element.
  const appJs = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  assert.ok(
    /function\s+mountMonthNav\s*\(/.test(appJs),
    'mountMonthNav not defined in app.js',
  );

  const partialsDir = path.join(WEB, 'partials');
  const navPages = ['dashboard.html', 'relatorios.html', 'contas.html', 'plano.html'];
  for (const file of navPages) {
    const html = fs.readFileSync(path.join(partialsDir, file), 'utf8');
    const mounts = html.match(/id="[^"]*-nav-mount"/g) || [];
    assert.equal(
      mounts.length, 1,
      `${file} has ${mounts.length} *-nav-mount elements, expected exactly 1`,
    );
  }
});

test('T4 — no duplicate banner CSS (collapse-banner base used)', () => {
  // After Fase 3, .unplanned-* and .exceeded-* must be replaced by the
  // .collapse-banner base. Guards D5 regression.
  const legacyBanners = ['unplanned-banner', 'exceeded-banner', 'unplanned-hdr', 'exceeded-hdr'];
  for (const c of legacyBanners) {
    const re = new RegExp('\\\\.' + c + '(?![\\\\w-])');
    assert.ok(!re.test(css), 'legacy .' + c + ' still defined (use .collapse-banner)');
  }
  // collapse-banner must exist
  assert.ok(css.includes('.collapse-banner'), '.collapse-banner not defined');
  // O estado mora no ícone, não no fundo da faixa (revisão de design 09/2026,
  // fase 3): o banner tingido por tom voltaria a empilhar três faixas coloridas.
  for (const tone of ['bad', 'warn', 'action']) {
    assert.ok(css.includes('.banner-icon--' + tone), '.banner-icon--' + tone + ' modifier missing');
  }
  assert.ok(!/\.collapse-banner--(bad|warn)(?![\w-])/.test(css), 'banner tingido por tom voltou');
});

test('T4b — sched-row exists, upc-row gone', () => {
  // After Fase 3, .upc-row renamed to .sched-row for Agendamentos only.
  // .txn-row used for transacoes in both Contas and Dashboard.
  assert.ok(css.includes('.sched-row'), '.sched-row not defined');
  const upcRowRe = /\.upc-row(?!\w)/;
  assert.ok(!upcRowRe.test(css), '.upc-row still defined (renamed to .sched-row)');
});

test('T4c — single chevron class', () => {
  // After Fase 3, multiple chev classes consolidated into .chev.
  // Old classes should be gone.
  const legacyChevs = ['unplanned-chev', 'exceeded-chev', 'acct-chev'];
  for (const c of legacyChevs) {
    const re = new RegExp('\\\\.' + c + '(?![\\\\w-])');
    assert.ok(!re.test(css), 'legacy .' + c + ' still defined (use .chev)');
  }
  assert.ok(css.includes('.chev'), '.chev not defined');
});

test('T10 — single .btn base + modifiers replaces legacy button classes (Fase 3.1)', () => {
  // Fase 3.1 replaced ~15 parallel button rules with one .btn base (cursor/
  // border/background reset + disabled state) plus a small set of modifiers
  // (.btn--primary, .btn--ghost) and context classes (.month-btn, .tb-icon-btn,
  // .sb-handle) that now pair with .btn instead of repeating it. Dead
  // classes with zero real consumers were deleted outright, not migrated.
  const deadButtonClasses = [
    'btn-primary', 'btn-danger', 'btn-link', 'btn-refresh', 'btn-logout',
    'logout-icon', 'logout-label',
    'cfg-test-btn', 'cfg-test-result', 'cfg-sec-header-actions',
    'field-reset-btn', 'field-reveal-btn', 'field-reveal-wrap', 'chip-add-btn',
  ];
  for (const c of deadButtonClasses) {
    const re = new RegExp('\\.' + c + '(?![\\w-])');
    assert.ok(!re.test(css), 'legacy .' + c + ' still defined in app.css');
  }
  // .btn-ghost (single dash) must be gone; .btn--ghost (double dash, the new
  // modifier) must remain — the negative lookahead above already tells them
  // apart, this just double-checks the substring itself.
  assert.ok(!css.includes('.btn-ghost'), 'legacy .btn-ghost still referenced in app.css');

  const defined = classesDefinedIn(css);
  for (const c of ['btn', 'btn--primary', 'btn--ghost']) {
    assert.ok(defined.has(c), '.' + c + ' not defined in app.css');
  }

  const chunks = frontendSourceText();
  for (const cls of ['btn--primary', 'btn--ghost']) {
    assert.ok(
      chunks.some(txt => txt.includes(cls)),
      '.' + cls + ' is defined but has no consumer in web/*.js or web/partials/*.html',
    );
  }

  const loginHtml = fs.readFileSync(path.join(WEB, 'login.html'), 'utf8');
  assert.ok(
    /class="btn btn--primary"/.test(loginHtml),
    'login submit button missing class="btn btn--primary"',
  );
});

test('T11 — single --disabled-opacity token, no scattered hardcoded values', () => {
  // Fase 3.3 replaced four scattered disabled-opacity values (.28/.35/.45/.5)
  // with one token, applied via the shared .btn base.
  assert.ok(css.includes('--disabled-opacity'), '--disabled-opacity token not defined in app.css');

  const disabledBlocks = css.match(/:disabled\s*\{[^}]*\}/g) || [];
  assert.ok(disabledBlocks.length > 0, 'no :disabled rules found in app.css (expected .btn)');
  for (const block of disabledBlocks) {
    if (/opacity:/.test(block)) {
      assert.ok(
        /var\(--disabled-opacity\)/.test(block),
        'a :disabled rule sets opacity without var(--disabled-opacity): ' + block,
      );
    }
  }
});

test('T12 — no hex/rgba color literals in pill/badge/toast rules (Fase 3.2)', () => {
  // Fase 3.2 unified pill/badge and toast colors onto semantic tokens defined
  // once in :root, instead of each
  // component rule hand-copying rgba/hex literals. Scoped to exactly the
  // rule blocks this task touches, per an explicit user decision — NOT a
  // sweep of the whole file (glass panels, banners, gradients, sidebar
  // watermark etc. are unrelated and stay as-is). Button rules (.btn/
  // .btn--primary/.btn--ghost, Fase 3.1/3.3) are intentionally excluded —
  // that's Task 1's territory; note .btn--primary still has a residual
  // `color: #fff` literal it left untokenized (see task-2-report.md).
  const literalRe = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/;

  const simpleSelectors = [
    'pill--ok', 'pill--warn', 'pill--bad', 'pill--mute',
    'pill--action', 'pill--sm', 'chip',
  ];
  for (const cls of simpleSelectors) {
    const body = ruleBodyFor(css, cls);
    assert.ok(body !== null, '.' + cls + ' rule not found in app.css');
    assert.ok(
      !literalRe.test(body),
      '.' + cls + ' has a hardcoded color literal (use a token): ' + body.trim(),
    );
  }

  // .kpi-pill and .cat-gpill are excluded from simpleSelectors above and
  // checked separately with the selector-anchored helper: a code comment
  // near the .btn rule ("...same way .kpi-pill/.cat-gpill pair with
  // .pill--*...") textually mentions both class names before their real
  // rules appear in the file, so ruleBodyFor's non-anchored first-match
  // regex would grab that comment's trailing text (and greedily capture
  // .btn's body) instead of the actual .kpi-pill/.cat-gpill rule.
  for (const sel of ['.kpi-pill', '.cat-gpill']) {
    const bodies = allRuleBodiesFor(css, sel);
    assert.equal(
      bodies.length, 1,
      sel + ' expected exactly one rule body, found ' + bodies.length,
    );
    for (const body of bodies) {
      assert.ok(
        !literalRe.test(body),
        sel + ' has a hardcoded color literal (use a token): ' + body.trim(),
      );
    }
  }

  // Compound selectors (chained classes / @media-scoped overrides) need every
  // occurrence checked, not just the first match.
  // `.toast.ok`/`.toast.error` were retired by the neutral-toast redesign
  // (2026-07-10, user decision — toast no longer color-codes success/error,
  // the message text carries that information): the JS still applies those
  // classes, but `.toast` alone now owns all the styling via --toast-* tokens.
  const compoundSelectors = [
    '.toast',
  ];
  for (const sel of compoundSelectors) {
    const bodies = allRuleBodiesFor(css, sel);
    assert.ok(bodies.length > 0, sel + ' rule not found in app.css');
    for (const body of bodies) {
      assert.ok(
        !literalRe.test(body),
        sel + ' has a hardcoded color literal (use a token): ' + body.trim(),
      );
    }
  }

  // Dead pill/badge classes (zero real consumers, confirmed by direct
  // investigation) must stay deleted, not reappear via a future edit.
  const deadPillBadgeClasses = [
    'cat-gpill--warn', 'cat-gpill--bad', 'sobre-pill-s',
    // O hero do Sobre e suas pílulas saíram com a página por pergunta.
    'sobre-pill', 'sobre-pill-v', 'sobre-pill-u', 'sobre-hero', 'sobre-dot-pulse',
    'badge-required', 'badge-secret', 'badge-optional',
  ];
  for (const c of deadPillBadgeClasses) {
    const re = new RegExp('\\.' + c + '(?![\\w-])');
    assert.ok(!re.test(css), 'legacy .' + c + ' still defined in app.css');
  }
});

test('T5a — login uses design tokens (radius-control, accent-ring)', () => {
  // D9: login.css must use --radius-control and --accent-ring instead of hardcoded values.
  const loginCss = fs.readFileSync(path.join(__dirname, '..', 'web', 'login.css'), 'utf8');
  assert.ok(loginCss.includes('--radius-control'), 'login.css missing --radius-control');
  assert.ok(loginCss.includes('--accent-ring'), 'login.css missing --accent-ring');
  // No hardcoded border-radius values
  assert.ok(!loginCss.includes('border-radius: 6px'), 'login.css has hardcoded border-radius: 6px');
  assert.ok(!loginCss.includes('border-radius: 12px'), 'login.css has hardcoded border-radius: 12px');
  // PWA iOS: 100dvh quebra no cold start com viewport-fit=cover (regra no
  // CLAUDE.md); o login é a tela que o PWA abre com sessão expirada.
  assert.ok(!/min-height:\s*100dvh/.test(loginCss), 'login.css uses 100dvh (breaks iOS cold start)');
});

test('iOS: viewport permite ampliação e gesto fica restrito ao scroll do app', () => {
  const chrome = fs.readFileSync(path.join(__dirname, '..', 'daemon', 'chrome.js'), 'utf8');
  const login = fs.readFileSync(path.join(__dirname, '..', 'web', 'login.html'), 'utf8');
  assert.doesNotMatch(chrome, /maximum-scale\s*=|user-scalable\s*=/,
    'buildHead ainda bloqueia ampliação nativa');
  assert.doesNotMatch(login, /maximum-scale\s*=|user-scalable\s*=/,
    'login ainda bloqueia ampliação nativa');
  assert.doesNotMatch(css, /html\s*\{[^}]*touch-action:\s*none/s,
    'html não deve bloquear pinch/pan globalmente');
  assert.doesNotMatch(css, /body\s*\{[^}]*touch-action:\s*none/s,
    'body não deve bloquear pinch/pan globalmente');
  const scroll = ruleBodyFor(css, 'db-scroll');
  assert.match(scroll || '', /touch-action:\s*pan-y\s+pinch-zoom\s*;/,
    'db-scroll deve permitir pan vertical e ampliação por pinça');
});

test('T5b — account expansion uses a native sibling button', () => {
  const contasJs = fs.readFileSync(path.join(__dirname, '..', 'web', 'contas.js'), 'utf8');
  const row = contasJs.match(/<div class="acct-row[^"]*" data-account-id[^>]*>/);
  assert.ok(row);
  assert.ok(!row[0].includes('role="button"'));
  const toggle = contasJs.match(/<button type="button" class="acct-toggle"[^>]*>/);
  assert.ok(toggle);
  assert.ok(toggle[0].includes('aria-expanded'));
  assert.ok(toggle[0].includes('aria-controls'));
});

test('T5d — .popover class exists', () => {
  // D8: generic .popover must exist (generalized from .tl-fcast-tip).
  assert.ok(css.includes('.popover'), '.popover not defined');
});

test('sobre hero no longer uses hardcoded dark-only colors', () => {
  // These were hardcoded and broke light theme; they should be gone after Task 6.
  for (const hex of ['#0d1626', '#0f1a2e', '#eef4ff']) {
    assert.ok(!css.includes(hex), 'sobre hero hardcoded ' + hex + ' still present in app.css');
  }
});

test('T6 — .db-scroll reserves scrollbar gutter (no horizontal shift on nav)', () => {
  // Guards the SPA nav "tremor": without this, the OS scrollbar appearing/
  // disappearing between pages shifts the centered .db-inner horizontally.
  const body = ruleBodyFor(css, 'db-scroll');
  assert.ok(body !== null, '.db-scroll rule not found in app.css');
  assert.ok(
    /scrollbar-gutter:\s*stable/.test(body),
    '.db-scroll missing scrollbar-gutter: stable',
  );
});

test('T7 — .db-inner has a min-height floor (no collapse before content paints)', () => {
  // Without a floor, the skeleton (short) collapses .db-inner's height, then
  // real content re-expands it right after the view transition — a vertical
  // jump. A min-height keeps the container from shrinking below one viewport.
  const body = ruleBodyFor(css, 'db-inner');
  assert.ok(body !== null, '.db-inner rule not found in app.css');
  assert.ok(
    /min-height:\s*100%/.test(body),
    '.db-inner missing a min-height floor',
  );
});

test('T8 — SPA view-transition is a pure cross-fade (no translateY slide)', () => {
  // The translateY slide added visible vertical motion on every nav, compounding
  // the jank from layout shift. Cross-fade only.
  const vtBlock = css.match(/@keyframes vt-fade-(?:out|in)\s*\{[^}]*\}/g) || [];
  assert.ok(vtBlock.length === 2, 'expected vt-fade-out and vt-fade-in keyframes');
  for (const block of vtBlock) {
    assert.ok(!/translateY/.test(block), 'view-transition keyframe still uses translateY: ' + block);
  }
});

test('T9 — legacy design tokens absent (Fase 2: single canonical grammar)', () => {
  // Fase 2.1 collapsed the duplicate dashboard/config token grammars
  // (--bord/--border, --card/--surface2, --nav-bg/--surface, --muted2/--dim,
  // --blue*/--accent*, --red-l/--red-h) into one canonical set. Guards against
  // the legacy names reappearing in app.css, login.css, or web/*.js.
  const legacyTokens = [
    'bord', 'bord2', 'bord3', 'card', 'nav-bg', 'muted2',
    'blue', 'blue-l', 'blue-bg', 'blue-bord', 'red-l',
  ];
  const loginCss = fs.readFileSync(path.join(WEB, 'login.css'), 'utf8');
  const jsChunks = [];
  for (const ent of fs.readdirSync(WEB, { withFileTypes: true })) {
    if (ent.isFile() && ent.name.endsWith('.js')) {
      jsChunks.push(fs.readFileSync(path.join(WEB, ent.name), 'utf8'));
    }
  }
  for (const t of legacyTokens) {
    const re = new RegExp('var\\(--' + t + '[,)]');
    assert.ok(!re.test(css), 'legacy token var(--' + t + ') still used in app.css');
    assert.ok(!re.test(loginCss), 'legacy token var(--' + t + ') still used in login.css');
    for (const js of jsChunks) {
      assert.ok(!re.test(js), 'legacy token var(--' + t + ') still used in a web/*.js file');
    }
  }
});

test('T13b — box-shadow nunca é só uma variável de COR (o anel sumia calado)', () => {
  // `--accent-ring` é uma cor. `box-shadow: var(--accent-ring)` é valor inválido:
  // o navegador descarta a declaração, e o foco ficava sem anel em 15 regras
  // (select.sel, .chip-tog, .viewtab…) com o T13 verde, porque ele só confere
  // que `box-shadow:` existe. A forma certa é `0 0 0 3px var(--accent-ring)`.
  const cor = /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|color-mix\()/i;
  for (const nome of ['app.css', 'login.css']) {
    const css = fs.readFileSync(path.join(WEB, nome), 'utf8');
    const tokens = new Map([...css.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/gi)].map(m => [m[1], m[2].trim()]));
    for (const m of css.matchAll(/box-shadow:\s*var\((--[a-z0-9-]+)\)\s*[;}]/gi)) {
      const valor = tokens.get(m[1]) || '';
      assert.ok(!cor.test(valor), `${nome}: box-shadow: var(${m[1]}) — ${m[1]} é a cor "${valor}", não uma sombra`);
    }
  }
});

test('T13 — every outline:none has a focus-visible ring (Fase 4.1: keyboard a11y)', () => {
  // Fase 4.1: every outline:none must be paired with a box-shadow focus ring.
  // This guards against removing the ring and leaving a bare outline: none.
  const files = [
    { name: 'app.css', path: path.join(WEB, 'app.css') },
    { name: 'login.css', path: path.join(WEB, 'login.css') },
  ];

  let foundCount = 0;

  for (const file of files) {
    const cssText = fs.readFileSync(file.path, 'utf8');

    // Extract all rule blocks: selector { body }
    const ruleBlocks = cssText.match(/[^{}]*\{[^}]*\}/g) || [];

    for (const block of ruleBlocks) {
      // Check if this block contains outline: none (allow spacing, optional !important)
      if (/outline:\s*none\s*(!important)?/i.test(block)) {
        foundCount++;
        // This block must also have box-shadow
        assert.ok(
          /box-shadow:/.test(block),
          `${file.name}: outline:none rule missing box-shadow:\n${block.trim()}`,
        );
      }
    }
  }

  assert.ok(
    foundCount > 0,
    'No outline:none rules found (test regression — expected at least one)',
  );
});

test('T15 — higiene: CSS órfão removido, page scripts em IIFE, pct único, sem Clearbit, sem hex pré-refresh', () => {
  // a) CSS órfão do sidebar footer nunca renderizado e dos indicadores de
  //    tendência legados do dashboard: precisam continuar apagados.
  //
  //    Esta lista já incluiu `cfg-section`, `cfg-sec-header`, `cfg-sec-title`,
  //    `cfg-sec-desc` e `cfg-sec-body`, órfãos desde que a página de
  //    configuração foi removida em 21/06/2026 (769fd36) junto com o
  //    `GET/PUT /api/config`. A página VOLTOU — agora servida do
  //    `parameters.json` em vez de um editor de `.env` — e esses nomes estão em
  //    uso de novo em web/configuracao.js. Saíram daqui de propósito; a guarda
  //    contra órfão de verdade continua nos demais.
  const orphans = [
    'sb-footer', 'sb-status-pill', 'sb-dot', 'sb-status-text', 'sb-status-sub',
    'dash-kpi-trend', 'dash-kpi-trend-up', 'dash-kpi-trend-down', 'dash-kpi-trend-flat',
  ];
  for (const c of orphans) {
    const re = new RegExp('\\.' + c + '(?![\\w-])');
    assert.ok(!re.test(css), 'orphan .' + c + ' still defined in app.css');
  }

  // b) Clearbit logos were dead code: the CSP (img-src 'self' data:) always
  //    blocked them, so the SVG fallback was the only real path. No external
  //    logo host may reappear anywhere in frontend sources.
  for (const txt of frontendSourceText()) {
    assert.ok(!txt.includes('logo.clearbit.com'), 'logo.clearbit.com reference found in web sources');
  }

  // c) Every page script is an IIFE — nothing leaks into the global scope
  //    besides the window.Pages registration.
  const pageScripts = ['dashboard.js', 'contas.js', 'plano.js', 'relatorios.js', 'sobre.js', 'forecast.js'];
  // Leading block/line comments and a 'use strict' directive may appear in
  // either order before the IIFE opens — only what follows must be gated.
  const iifeStart = /^(?:\s*\/\*[\s\S]*?\*\/|\s*\/\/[^\n]*|\s*'use strict';)*\s*\(function\s*\(\s*\)\s*\{/;
  for (const file of pageScripts) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    assert.ok(iifeStart.test(src), file + ' is not wrapped in an IIFE');
  }

  // d) pct() has exactly one definition (app.js, integer semantics). A page
  //    script needing decimals must define its own differently-named helper
  //    (pctPrecise), never shadow the global name.
  for (const file of pageScripts) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    assert.ok(!/function\s+pct\s*\(/.test(src), file + ' redefines pct() (shadow of the app.js global)');
  }

  // e) The brand marks are outlined SVG assets (web/icons/generate-logos.js).
  //    They must carry no live <text> and no embedded @font-face — a regression
  //    there brings back the ~190 KB font payload and the FOUT the switch
  //    removed. The "+" colour lives in the path fill, so app.css no longer
  //    defines .sb-wm-plus or the --nav-logo-* tokens.
  for (const name of ['logo.svg', 'logomark.svg', 'favicon.svg']) {
    const svg = fs.readFileSync(path.join(WEB, 'icons', name), 'utf8');
    assert.ok(!/<text[\s>]/.test(svg), name + ' carries a live <text> element');
    assert.ok(!/@font-face/.test(svg), name + ' embeds a @font-face');
    assert.ok(svg.length < 8192, name + ' is ' + svg.length + ' B — a font may be embedded');
  }
  // f) App icons (apple-touch + manifest) are full-bleed and fully opaque: a
  //    transparent pixel shows up on the iOS home screen as a light rim around
  //    the icon. PNG without an alpha channel and without tRNS cannot carry one.
  const master = fs.readFileSync(path.join(WEB, 'icons', 'icon-master.svg'), 'utf8');
  assert.match(master, /<rect width="512" height="512" fill=/, 'icon-master.svg ground must cover the full square');
  assert.ok(!/\srx=/.test(master), 'icon-master.svg has rx — the OS masks the icon, the PNG must not');
  for (const size of [180, 192, 512]) {
    const png = fs.readFileSync(path.join(WEB, 'icons', `icon-${size}.png`));
    const colorType = png[25];
    assert.ok(colorType === 0 || colorType === 2, `icon-${size}.png has an alpha channel (color type ${colorType})`);
    assert.ok(!png.includes(Buffer.from('tRNS')), `icon-${size}.png carries a tRNS transparency chunk`);
  }
  assert.ok(ruleBodyFor(css, 'sb-wm-plus') === null,
    '.sb-wm-plus rule lingers in app.css — the brand "+" is an SVG path now');
  assert.ok(!/--nav-logo-/.test(css),
    '--nav-logo-* token lingers in app.css — brand colour lives in the SVG');
});

test('T16 — daily budget: skeleton do cabeçalho sem height inline, dashboard.js usa fmtBRL/sinal/tooltip', () => {
  // O skeleton precisa acompanhar a altura real do cabeçalho — height fixo
  // inline não escala, então mora na classe .skel-head. Com o hero fora, a
  // altura é constante e a escada de breakpoints 380/900 deixou de existir.
  const dashboardHtml = fs.readFileSync(path.join(WEB, 'partials', 'dashboard.html'), 'utf8');
  assert.ok(!/id="dash-loading"[\s\S]*?style="height:\d+px/.test(dashboardHtml),
    'dash-loading ainda tem height inline no skeleton (deveria usar .skel-head)');
  assert.ok(dashboardHtml.includes('skel-head'), 'dash-loading não usa a classe .skel-head');

  const skelHeadBody = ruleBodyFor(css, 'skel-head');
  assert.ok(skelHeadBody !== null, '.skel-head não definida em app.css');

  const dashboardJs = fs.readFileSync(path.join(WEB, 'dashboard.js'), 'utf8');
  assert.ok(/function _cashHeadline/.test(dashboardJs), 'dashboard.js não define _cashHeadline');
  assert.ok(/DashboardModel\.folgaView/.test(dashboardJs), 'a manchete de Tracking sai de DashboardModel.folgaView');
  assert.ok(/data-tooltip/.test(dashboardJs), 'dashboard.js não usa data-tooltip para o breakdown do orçamento diário');
});

test('T17 — Fase C horizonte Big-4: plano.js lê cores só via Charts.cssVar, tabela e canvas com aria-label presentes', () => {
  const planoJs = fs.readFileSync(path.join(WEB, 'plano.js'), 'utf8');
  // As cores dos segmentos do gráfico e do sparkline devem vir de tokens via
  // Charts.cssVar, nunca hex/rgba cru (dataviz: cor computável, nunca chutada).
  const chartSection = planoJs.slice(planoJs.indexOf('renderBig4History'));
  const hexLiteralRe = /backgroundColor:\s*['"]#[0-9a-fA-F]/;
  assert.ok(!hexLiteralRe.test(chartSection), 'plano.js tem cor hex crua no dataset do gráfico (use Charts.cssVar)');
  assert.ok(/Charts\.cssVar\(['"]--seg-/.test(planoJs), 'plano.js não lê os tokens --seg-* via Charts.cssVar');
  assert.ok(/function renderBig4History/.test(planoJs), 'plano.js não define renderBig4History');
  // A tabela visível abaixo do canvas foi removida (repetia o gráfico linha a
  // linha, com a coluna Fixos em `—` em todo mês). O dado precisa continuar
  // existindo para leitor de tela: o `aria-label` do canvas descreve o gráfico,
  // não os valores — quem carrega os valores é o resumo sr-only.
  assert.ok(/chartSummary\(/.test(planoJs),
    'plano.js não emite resumo sr-only do histórico Big-4 — sem ele o dado do '
    + 'gráfico não existe para leitor de tela');

  const planoHtml = fs.readFileSync(path.join(WEB, 'partials', 'plano.html'), 'utf8');
  assert.ok(/<canvas[^>]*id="b4h-canvas"[^>]*aria-label=/.test(planoHtml), 'canvas b4h-canvas sem aria-label');
  assert.ok(/id="pl-b4h-summary"/.test(planoHtml), 'plano.html perdeu o ponto de montagem do resumo');
  assert.ok(!/id="pl-b4h-table"/.test(planoHtml), 'a tabela do histórico Big-4 voltou');
});

test('T18 — Destino da despesa: legenda de links em mes.js, sem d3 no frontend', () => {
  const chartsJs = fs.readFileSync(path.join(WEB, 'charts.js'), 'utf8');
  assert.ok(!/function ensureD3/.test(chartsJs), 'charts.js ainda define ensureD3 (d3 removido do frontend)');
  assert.ok(!/ensureD3/.test(chartsJs), 'charts.js ainda referencia ensureD3');

  // Os blocos do mês (fluxo, calendário, destino) saíram de
  // relatorios.js para mes.js quando o Dashboard virou a página do mês.
  const mesJs = fs.readFileSync(path.join(WEB, 'mes.js'), 'utf8');
  assert.ok(!/https?:\/\/[^"']*d3[^"']*\.js/i.test(mesJs), 'mes.js referencia CDN externo de d3');
  assert.ok(!/Charts\.ensureD3/.test(mesJs), 'mes.js ainda chama Charts.ensureD3()');
  assert.ok(!/window\.d3/.test(mesJs), 'mes.js ainda referencia window.d3');
  assert.ok(/function renderDestino/.test(mesJs), 'mes.js não define renderDestino');
  assert.ok(/totals\.income/.test(mesJs), 'mes.js não usa totals.income (bug: header deve mostrar receita real)');
  assert.ok(/destino-bar/.test(mesJs), 'mes.js não renderiza .destino-bar');
  assert.ok(/destino-hd/.test(mesJs), 'mes.js não renderiza .destino-hd (header receita/despesa/poupança)');
  assert.ok(!/destino-drill|destino-expand|<details/.test(mesJs), 'o cartão do Destino não tem drill, expansor nem <details> (altura fixa)');
  assert.ok(/<nav class="destino-bar"/.test(mesJs), 'destino-bar deve ser uma navegação de links para as Transações');
  assert.ok(/summary:|chartSummary\(/.test(mesJs), 'mes.js não produz equivalentes textuais para os canvases');
  const componentsJs = fs.readFileSync(path.join(WEB, 'components.js'), 'utf8');
  assert.ok(/function chartSummary/.test(componentsJs), 'components.js perdeu chartSummary');
  const { api: mesApi, host: mesHost } = require('./_mes-harness').loadMes();
  mesApi.renderDestino(null);
  assert.ok(/Despesas por grupo/.test(mesHost.innerHTML), 'Destino usa o título canônico em pt-BR');
  assert.ok(/--dest-/.test(mesJs), 'mes.js não usa a paleta de grupos --dest-*');
  // A rosca e o Sankey são UM card com o alternador Grupos | Fluxo. O card
  // largo do fim da página não existe mais.
  assert.ok(/mf-plot--labels/.test(mesJs), 'mes.js não renderiza os rótulos diretos do Sankey');
  assert.ok(/dash-dest-toggle/.test(mesJs), 'o botão ⇄ Grupos | Fluxo não vive no card do Destino');
  const dashboardHtml = fs.readFileSync(path.join(WEB, 'partials', 'dashboard.html'), 'utf8');
  assert.ok(!/dash-mes-moneyflow/.test(dashboardHtml), 'o card largo antigo do Fluxo voltou ao partial');

  // relatorios.js só tem o histórico agora — nenhum resquício dos blocos do mês.
  const relatoriosJs = fs.readFileSync(path.join(WEB, 'relatorios.js'), 'utf8');
  assert.ok(!/function renderDestino|function renderAgenda|function renderPreditivo|function renderTimeline/.test(relatoriosJs),
    'relatorios.js ainda define um renderer do mês corrente — deveria ter migrado para mes.js');

  const swJs = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
  assert.ok(!swJs.includes('d3.min.js'), 'sw.js ainda precacheia d3.min.js');
  assert.ok(!swJs.includes('d3-sankey.min.js'), 'sw.js ainda precacheia d3-sankey.min.js');
  assert.ok(/mes\.js\?v=/.test(swJs), 'sw.js não precacheia mes.js');

  const httpJs = fs.readFileSync(path.join(__dirname, '..', 'daemon', 'http.js'), 'utf8');
  assert.ok(!/'d3\.min\.js'/.test(httpJs), '_STATIC_MAP ainda tem entrada para d3.min.js');
  assert.ok(!/'d3-sankey\.min\.js'/.test(httpJs), '_STATIC_MAP ainda tem entrada para d3-sankey.min.js');
  assert.ok(/'mes\.js':/.test(httpJs), '_STATIC_MAP não tem entrada para mes.js');
});

test('T19 — Agenda no Dashboard: renderUpcoming com atrasados/hoje/próximos até domingo, tabbar mobile com 5 abas', () => {
  const forecastJs = fs.readFileSync(path.join(WEB, 'forecast.js'), 'utf8');
  assert.ok(/emptyState\(/.test(forecastJs), 'forecast.js não usa emptyState para estados vazios');
  assert.ok(/createPageLoader\(/.test(forecastJs),
    'forecast.js perdeu o ciclo de vida compartilhado (estado de erro acionável)');
  assert.ok(/function _renderProjecao/.test(forecastJs), 'forecast.js não define _renderProjecao (Saldo nos próximos 60 dias)');

  // A Agenda deixou de existir em Relatórios: vive no Dashboard, alimentada por
  // _buildAgenda (PLAN.md fase 1).
  const relatoriosJs = fs.readFileSync(path.join(WEB, 'relatorios.js'), 'utf8');
  assert.ok(!/function renderAgenda/.test(relatoriosJs), 'relatorios.js ainda define renderAgenda');

  const dashboardJs = fs.readFileSync(path.join(WEB, 'dashboard.js'), 'utf8');
  assert.ok(/function renderUpcoming/.test(dashboardJs), 'dashboard.js não define renderUpcoming (a Agenda)');
  // O corte da Agenda é o domingo da semana (inclusive), não mais um limite
  // fixo de três próximos: `agendaHorizon` separa o aberto do expansor.
  assert.ok(/tr\('agenda\.overdue'\)/.test(dashboardJs) && /tr\('agenda\.today'\)/.test(dashboardJs)
    && /tr\('agenda\.upcoming'\)/.test(dashboardJs),
    'renderUpcoming não separa atrasados/hoje/próximos pelo rótulo do modelo');
  assert.ok(/DM\.agendaHorizon\(/.test(dashboardJs),
    'renderUpcoming não usa o horizonte até domingo');
  assert.ok(!/AGENDA_UPCOMING_LIMIT/.test(dashboardJs),
    'o limite fixo de três próximos voltou ao dashboard');
  assert.ok(!/dash-agenda-col|dash-agenda-grid--split/.test(dashboardJs),
    'a agenda voltou a montar a grade de duas colunas');
  const { createLocaleContext } = require('../lib/i18n');
  const model = require('../web/dashboard-model');
  for (const locale of ['en', 'pt-BR']) {
    const view = model.createForLocale(createLocaleContext(locale));
    assert.equal(view.agendaHorizon([], '2026-10-01', 7).nearLabel, locale === 'en' ? 'Next 7 days' : 'Próximos 7 dias');
    assert.equal(view.agendaHorizon([], '2026-10-30', 7).nearLabel, locale === 'en' ? 'Upcoming through month end' : 'Próximos até o fim do mês');
  }
  assert.ok(/listMoreHtml\(/.test(dashboardJs), 'as pendências ainda usam o expansor compartilhado');
  assert.ok(!/agendaScope/.test(dashboardJs),
    'agendaScope só escolhia o rótulo da 3ª seção, que agora é fixo — não deveria voltar');
  assert.ok(!/relatorios#agenda/.test(dashboardJs),
    'dashboard.js ainda linka para /relatorios#agenda — a Agenda vive aqui agora');
  assert.ok(!/próximos 10 dias|Próximos 10 dias/.test(dashboardJs),
    'dashboard.js ainda expõe copy legada de 10 dias');

  // Uma 6ª aba quebraria a legibilidade da barra (avaliação de navegação mobile
  // de 03/10/2026): quatro abas diretas + Mais, com o rótulo respirando a 12px.
  // O resto vive na página /mais.
  const chromeJs = fs.readFileSync(path.join(__dirname, '..', 'daemon', 'chrome.js'), 'utf8');
  const navMatch = chromeJs.match(/const NAV = \[([\s\S]*?)\n\];/);
  assert.ok(navMatch, 'NAV array não encontrado em daemon/chrome.js');
  const mtabTrueCount = (navMatch[1].match(/mtab:\s*true/g) || []).length;
  assert.equal(mtabTrueCount, 5, `tabbar mobile tem ${mtabTrueCount} itens, esperado 5`);
});

test('T14 — shared state/feedback helpers exist and page scripts use them (Fase 5)', () => {
  // Fase 5 extracted mountErrorState/emptyState/withPending to app.js and
  // confirmDialog to lib/confirm.js, replacing hand-duplicated retry markup,
  // silently-hidden empty sections, and location.reload() in page scripts.
  const appJs = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  for (const helper of ['mountErrorState', 'withPending']) {
    assert.ok(
      new RegExp('function\\s+' + helper + '\\s*\\(').test(appJs),
      helper + ' not defined in app.js',
    );
  }
  // emptyState/offlineEmptyState são markup puro e migraram para components.js
  // (testáveis em node:test sem browser); app.js só os reexpõe.
  const componentsSrc = fs.readFileSync(path.join(WEB, 'components.js'), 'utf8');
  for (const helper of ['emptyState', 'offlineEmptyState']) {
    assert.ok(new RegExp('function\\s+' + helper + '\\s*\\(').test(componentsSrc),
      helper + ' not defined in components.js');
    assert.ok(appJs.includes('ActualUI.' + helper), helper + ' não é reexportado por app.js');
  }

  const confirmJs = fs.readFileSync(path.join(WEB, 'lib', 'confirm.js'), 'utf8');
  assert.ok(
    /function\s+confirmDialog\s*\(/.test(confirmJs),
    'confirmDialog not defined in web/lib/confirm.js',
  );
  assert.ok(confirmJs.includes('bodyContainer.textContent = body'),
    'confirmDialog deve inserir strings do corpo como texto');
  assert.ok(confirmJs.includes('bodyContainer.appendChild(body)'),
    'confirmDialog deve aceitar conteúdo DOM explícito');
  assert.ok(!/\+\s*body\s*\+/.test(confirmJs.match(/card\.innerHTML\s*=[\s\S]*?;\n\n\s*overlay\.appendChild/)?.[0] || ''),
    'confirmDialog não deve interpolar body em card.innerHTML');

  // O caminho de erro de carga não é mais escrito por página: todas passam por
  // createPageLoader (web/lib/page.js), que sempre monta o estado acionável.
  // É garantia mais forte que "cada arquivo chama mountErrorState" — antes, as
  // seis cópias já tinham divergido entre si.
  const pageJs = fs.readFileSync(path.join(WEB, 'lib', 'page.js'), 'utf8');
  assert.ok(pageJs.includes('mountErrorState('),
    'lib/page.js não monta estado de erro acionável');
  assert.ok(pageJs.includes('offlineEmptyState('),
    'lib/page.js não trata offline-sem-cache');

  const pagesWithErrorState = ['dashboard.js', 'plano.js', 'relatorios.js', 'contas.js', 'transacoes.js', 'forecast.js'];
  for (const file of pagesWithErrorState) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    assert.ok(
      src.includes('createPageLoader('),
      file + ' não usa createPageLoader — o caminho de erro/offline voltou a ser copiado',
    );
    assert.ok(
      !/location\.reload\(\)/.test(src),
      file + ' still calls location.reload() (should refresh in place instead)',
    );
    assert.ok(
      !/json\.status === 401/.test(src),
      file + ' voltou a checar json.status === 401 — é código morto: cache.js já intercepta o 401',
    );
  }
});

test('T21 — .dtable canônico definido, com consumidor real (F1: forecast.js prj)', () => {
  const defined = classesDefinedIn(css);
  for (const c of [
    'dtable-hd', 'dtable-row', 'num', 'trunc', 'tscroll', 'cell-mut', 'cell-drop', 'empty',
  ]) {
    assert.ok(defined.has(c), '.' + c + ' not defined in app.css');
  }
  assert.ok(css.includes('--th-ls'), '--th-ls token not defined in app.css');
  const hdMatch = css.match(/\.dtable-hd\s*>\s*\*\s*\{([^}]*)\}/);
  assert.ok(hdMatch, '.dtable-hd > * rule not found in app.css');
  assert.ok(/var\(--th-ls\)/.test(hdMatch[1]), '.dtable-hd > * does not reference var(--th-ls)');

  const chunks = frontendSourceText();
  for (const cls of ['dtable-hd', 'dtable-row', 'num', 'trunc', 'cell-mut', 'empty']) {
    const hasConsumer = chunks.some(txt => txt.includes(cls));
    assert.ok(hasConsumer, '.' + cls + ' is defined but has no consumer in web/*.js or web/partials/*.html');
  }
});

test('T23 — utilitários .num/.trunc/.tscroll com os corpos exigidos', () => {
  const numBody = ruleBodyFor(css, 'num');
  assert.ok(numBody !== null, '.num rule not found in app.css');
  assert.ok(/text-align:\s*right/.test(numBody), '.num lacks text-align:right');
  assert.ok(/font-variant-numeric:\s*tabular-nums/.test(numBody), '.num lacks tabular-nums');

  const truncBody = ruleBodyFor(css, 'trunc');
  assert.ok(truncBody !== null, '.trunc rule not found in app.css');
  assert.ok(/min-width:\s*0/.test(truncBody), '.trunc lacks min-width:0');
  assert.ok(/text-overflow:\s*ellipsis/.test(truncBody), '.trunc lacks text-overflow:ellipsis');

  const tscrollBody = ruleBodyFor(css, 'tscroll');
  assert.ok(tscrollBody !== null, '.tscroll rule not found in app.css');
  assert.ok(/overflow-x:\s*auto/.test(tscrollBody), '.tscroll lacks overflow-x:auto');
});

test('T23b — .dtable tem column-gap decente (coluna de Data não encosta na Descrição)', () => {
  // A Data mede ~34px; com o gap antigo de --space-1-5 (6px) ela colava na
  // Descrição na Agenda do mês e na Projeção de caixa. O padrão passa a ser
  // --space-3 (12px), o mesmo respiro do scorecard do Plano (.pl-score).
  // Estático: o defeito nasce na regra-base. O outro lado (overflow) é coberto
  // pelos guardiões renderizados de relatorios-browser / forecast-browser.
  const rowBody = ruleBodyFor(css, 'dtable-row');
  assert.ok(rowBody !== null, '.dtable-row rule not found in app.css');
  assert.ok(/column-gap:\s*var\(--space-3\)/.test(rowBody),
    '.dtable-hd/.dtable-row perderam o column-gap de --space-3 — Data volta a encostar na Descrição');

  // Overrides de gap apertado só valem em componentes densos declarados:
  // .rpt-budget-table (Orçado × Realizado, 4 colunas de dinheiro a 390px) e
  // .pl-score (scorecard do Plano, que reduz para 8px em container estreito).
  const gapOverrides = Array.from(
    css.matchAll(/([^{};]*\.dtable[^{}]*)\{([^}]*column-gap[^}]*)\}/g),
    (m) => ({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] }),
  ).filter(r => /column-gap:\s*(var\(--space-(0-5|1|1-5)\)|[0-7]px)/.test(r.body));
  const bad = gapOverrides.filter(r => !/rpt-budget-table|pl-score/.test(r.sel));
  assert.deepEqual(bad.map(r => r.sel), [],
    'override de column-gap apertado no .dtable fora de .rpt-budget-table / .pl-score');
});

test('T22 — classes legadas ausentes (F1–F5 consolidado: prj-*, ovr-*, b4h-*, subs-*, fc-oo-*, fc-dv-*, grade-scroll, rpt-empty, trx-empty, dash-horiz-row, collapse-banner-row, tl-fcast-row)', () => {
  const legacyPrefixes = ['prj-', 'ovr-', 'b4h-', 'subs-', 'fc-oo-', 'fc-dv-'];
  const sources = [css, ...frontendSourceText()];
  for (const prefix of legacyPrefixes) {
    const re = new RegExp('\\.' + prefix + '[\\w-]*');
    for (const txt of sources) {
      assert.ok(!re.test(txt), '.' + prefix + '* legado ainda presente em web/');
    }
  }
  const legacyExact = [
    'grade-scroll', 'rpt-empty', 'trx-empty', 'dash-horiz-row', 'collapse-banner-row', 'tl-fcast-row',
  ];
  for (const cls of legacyExact) {
    const re = new RegExp('\\.' + cls + '(?![\\w-])');
    for (const txt of sources) {
      assert.ok(!re.test(txt), '.' + cls + ' legado ainda presente em web/');
    }
  }
});

test('T24a — headers de colunas monetárias com class="num" em relatorios.js', () => {
  const relatoriosJs = fs.readFileSync(path.join(WEB, 'relatorios.js'), 'utf8');
  // `Recebido` saiu do card: é receita, outro assunto num quadro cujo Δ é
  // realizado − orçado. Com três colunas de dinheiro a tabela cabe em 313px.
  for (const key of ['chart.budgeted', 'chart.realized', 'chart.delta']) {
    const re = new RegExp('<span class="num">\' \\+ tx\\(\'' + key + '\'\\)');
    assert.ok(re.test(relatoriosJs), 'relatorios.js: header ' + key + ' não tem class="num"');
  }
  assert.ok(!/<span class="num">Recebido<\/span>/.test(relatoriosJs),
    'relatorios.js: a coluna Recebido voltou ao Orçado vs Realizado — são 4 colunas '
    + 'de dinheiro em 313px e o Δ volta a ser cortado');
});

test('T24b — headers de colunas monetárias com class="num" em forecast.js', () => {
  const forecastJs = fs.readFileSync(path.join(WEB, 'forecast.js'), 'utf8');
  for (const key of ['proj.amount', 'diverg.projection', 'diverg.budgeted', 'diverg.delta']) {
    const re = new RegExp('<span class="num">\' \\+ tx\\(\'' + key + '\'\\)');
    assert.ok(re.test(forecastJs), 'forecast.js: header ' + key + ' não tem class="num"');
  }
});

test('T26 — descrição de transação nunca é interpolada sem esc()', () => {
  // `description` vem do banco e da importação bancária — não é confiável.
  // A linha agora é montada por components.js; o escape mora lá, num lugar só.
  for (const file of ['contas.js', 'dashboard.js', 'transacoes.js']) {
    const source = fs.readFileSync(path.join(WEB, file), 'utf8');
    assert.ok(!source.includes('${desc}'), `${file} interpola \${desc} sem esc() (injeção HTML)`);
  }
  const components = fs.readFileSync(path.join(WEB, 'components.js'), 'utf8');
  assert.match(components, /esc\(txnDescription\(t\)\)/,
    'components.js deveria escapar a descrição da transação');
});

test('T29 — .txn-cat trunca (max-width + overflow:hidden)', () => {
  const body = ruleBodyFor(css, 'txn-cat');
  assert.ok(body !== null, '.txn-cat rule not found in app.css');
  assert.ok(/max-width/.test(body), '.txn-cat lacks max-width');
  assert.ok(/overflow:\s*hidden/.test(body), '.txn-cat lacks overflow:hidden');
});

test('T45 — toda linha de tabela/lista realça sob o ponteiro com --hover-bg', () => {
  assert.match(css,
    /\.txn-row:hover,\s*\.dtable-row:hover,\s*\.sched-row:hover,\s*\.glist-row:hover\s*\{\s*background:\s*var\(--hover-bg\)/,
    'o realce de linha deve ser um único bloco para todas as tabelas/listas');
  // A coluna fixa do .tscroll veste fundo próprio (--surface2); sem esta regra o
  // realce pararia nela e a 1ª célula ficaria de fora do hover.
  assert.match(css,
    /\.tscroll \.dtable-row:hover > :first-child\s*\{\s*background:\s*var\(--hover-bg\)/,
    'a coluna fixa não acompanha o realce da linha');
});

test('T28 — a agenda de 5 colunas acompanha a .txn-row--account nos estados compacto e largo', () => {
  const SCHED_COLS = '34px minmax(0,1fr) 28px 22px 100px';
  const SCHED_COLS_WIDE = '34px minmax(0,1fr) minmax(140px,156px) 224px 110px';

  // Base: a agenda já nasce com a quinta coluna da Conta (Data · Agendamento ·
  // Conta · Ícone · Valor).
  const schedDefault = css.match(/\.sched-row[^{}]*\{[^}]*grid-template-columns:\s*var\(--cols,\s*([^;}]+)\)/);
  assert.ok(schedDefault, 'default do .sched-row não encontrado em app.css');
  assert.equal(schedDefault[1].trim(), SCHED_COLS, 'default do .sched-row mudou — atualize SCHED_COLS');

  // O @container no card (a sidebar colapsa 220→52px, então a largura que manda
  // é a do card) rege os dois numa regra só: agenda e `.txn-row--account`
  // dividem a template, então não há como divergirem em silêncio.
  const upcBodies = allRuleBodiesFor(css, '.upc-card');
  assert.ok(upcBodies.some(b => /container-type:\s*inline-size/.test(b)),
    '.upc-card precisa de container-type:inline-size para o @container da coluna de categoria');
  assert.match(css, /\.upc-card\s+\.ico-txt\s*\{\s*display:\s*none;?\s*\}/,
    '.ico-txt precisa estar oculto por padrão no escopo .upc-card (mobile = só o ícone)');

  const mediumBlock = atContainerBlock(css, '520px', '.upc-card');
  assert.ok(mediumBlock, '@container (min-width: 520px) ausente em app.css');
  const medium = mediumBlock.match(/\.upc-card \.txn-row--account[^{}]*\{\s*grid-template-columns:\s*([^;}]+)/);
  assert.ok(medium, 'a agenda e .txn-row--account precisam dividir o estado compacto (520px)');
  assert.equal(medium[1].trim(), SCHED_COLS, 'estado compacto da Conta/agenda mudou — atualize SCHED_COLS');
  assert.match(mediumBlock, /\.upc-card\s+\.ico-txt\s*\{\s*display:\s*inline;?\s*\}/,
    '.ico-txt precisa aparecer no @container (descrição/ícone)');

  const wideBlock = atContainerBlock(css, '680px', '.upc-card');
  assert.ok(wideBlock, '@container (min-width: 680px) ausente em app.css');
  const wide = wideBlock.match(/\.upc-card \.txn-row--account[^{}]*\{\s*grid-template-columns:\s*([^;}]+)/);
  assert.ok(wide, 'a agenda e .txn-row--account precisam dividir o estado largo (680px)');
  assert.equal(wide[1].trim(), SCHED_COLS_WIDE, 'estado largo da Conta/agenda mudou — atualize SCHED_COLS_WIDE');
});

test('T30 — Últimas transações tem cinco colunas e revela o nome da conta só no card largo', () => {
  assert.match(css,
    /\.upc-card\s+\.txn-row--account[^{}]*\{[^}]*grid-template-columns:\s*34px\s+minmax\(0,1fr\)\s+28px\s+22px\s+100px/,
    'estado estreito deve manter Data · Descrição · logo da Conta · Categoria · Valor');
  const mediumBlock = atContainerBlock(css, '520px', '.upc-card');
  assert.ok(mediumBlock, '@container (min-width: 520px) ausente em app.css');
  assert.match(mediumBlock,
    /\.upc-card \.txn-row--account[^{}]*\{\s*grid-template-columns:\s*34px minmax\(0,1fr\) 28px 22px 100px/,
    'estado intermediário deve preservar Conta e Categoria compactas');
  const wideBlock = atContainerBlock(css, '680px', '.upc-card');
  assert.ok(wideBlock, '@container (min-width: 680px) ausente em app.css');
  assert.match(wideBlock,
    /\.upc-card \.txn-row--account[^{}]*\{\s*grid-template-columns:\s*34px minmax\(0,1fr\) minmax\(140px,156px\) 224px 110px/,
    'estado largo deve reservar uma coluna textual para a Conta');
  assert.match(css, /\.txn-acct-name\s*\{[^}]*display:\s*none/,
    'nome da conta precisa ficar oculto no card estreito');
  assert.match(wideBlock, /\.upc-card\s+\.txn-acct-name\s*\{\s*display:\s*block/,
    'nome da conta precisa aparecer no card largo');
  assert.match(css, /\.acct-logo--sm[^}]*width:\s*24px[^}]*height:\s*24px/,
    'logo da conta na tabela precisa usar o tamanho compacto');
});

/** Corpo do bloco @container com o min-width dado, por correspondência de chaves.
 * Há mais de um bloco com o mesmo min-width (ex.: 680px no Dashboard e no
 * extrato de Transações), então `needle` seleciona o bloco cujo corpo contém o
 * seletor pedido; sem ele, devolve o primeiro.
 * @param {string} cssText
 * @param {string} minWidth
 * @param {string} [needle]
 * @returns {string|null} */
function atContainerBlock(cssText, minWidth, needle) {
  let from = 0;
  while (from <= cssText.length) {
    const head = cssText.indexOf(`@container (min-width: ${minWidth})`, from);
    if (head < 0) return null;
    const open = cssText.indexOf('{', head);
    if (open < 0) return null;
    let depth = 0;
    for (let i = open; i < cssText.length; i++) {
      if (cssText[i] === '{') depth++;
      else if (cssText[i] === '}') {
        depth--;
        if (depth === 0) {
          const body = cssText.slice(open + 1, i);
          if (!needle || body.includes(needle)) return body;
          from = i + 1;
          break;
        }
      }
    }
  }
  return null;
}

test('T28b — .kv-row definida com justify-content:space-between e consumida em web/*.js', () => {
  const body = ruleBodyFor(css, 'kv-row');
  assert.ok(body !== null, '.kv-row rule not found in app.css');
  assert.ok(/justify-content:\s*space-between/.test(body), '.kv-row lacks justify-content:space-between');

  const chunks = frontendSourceText();
  const hasConsumer = chunks.some(txt => txt.includes('kv-row'));
  assert.ok(hasConsumer, '.kv-row is defined but has no consumer in web/*.js or web/partials/*.html');
});

test('T30 — empty state único: .rpt-empty/.trx-empty ausentes, emptyState() usado em toda página com estado vazio', () => {
  assert.ok(!/\.rpt-empty(?![\w-])/.test(css), '.rpt-empty legado ainda presente em app.css');
  assert.ok(!/\.trx-empty(?![\w-])/.test(css), '.trx-empty legado ainda presente em app.css');

  for (const file of ['relatorios.js', 'transacoes.js', 'plano.js']) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    assert.ok(!/\brpt-empty\b/.test(src), file + ' ainda referencia rpt-empty');
    assert.ok(!/\btrx-empty\b/.test(src), file + ' ainda referencia trx-empty');
    // chartCardEmpty embute emptyState — o card mantém o título no lugar para
    // a seção não sumir da grade quando falta dado.
    assert.ok(/emptyState\(|chartCardEmpty\(/.test(src),
      file + ' não usa emptyState()/chartCardEmpty() para estado vazio');
  }

  const fnMatch = fs.readFileSync(path.join(WEB, 'components.js'), 'utf8')
    .match(/function emptyState\(msg(?:, options)?\)\s*\{([^}]*)\}/);
  assert.ok(fnMatch, 'emptyState(msg[, options]) not found in components.js');
  assert.ok(!/font-size\s*:/.test(fnMatch[1]), 'emptyState() body has an inline font-size (style leaks into JS)');
});

test('T31 — ratchet de breakpoints: @media usa os limites do design aprovado', () => {
  // 380 e 900 existiam só para a escada de altura do .skel-hero e saíram com o
  // hero. 480 comprime tabela, 768 muda layout.
  //
  // 767/768/1023 são EXIGÊNCIA da spec do Plano Consciente (§5
  // Responsividade), que define três arranjos do scorecard: seis colunas no
  // desktop, cinco no tablet com o valor sob o percentual, e três faixas por
  // pilar abaixo de 768 — "não há tabela rolável".
  //
  // Este ratchet já foi "consertado" uma vez contra essa spec: eu reescrevi o
  // scorecard como tabela rolável para fechar o ratchet em {480,768}, e o
  // resultado foi meia tabela escondida atrás de um gesto no telefone, um
  // defeito reportado de campo, e duas rodadas de investigação. O design
  // aprovado vem antes do guarda. Se este teste falhar apontando para o
  // scorecard do Plano, a resposta é o teste ceder, não o layout.
  const allowedMax = new Set(['480', '767', '768', '1023']);
  const allowedMin = new Set(['768', '1024']);

  for (const m of css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g)) {
    assert.ok(allowedMax.has(m[1]), '@media (max-width: ' + m[1] + 'px) fora do ratchet aprovado');
  }
  for (const m of css.matchAll(/@media\s*\(min-width:\s*(\d+)px\)/g)) {
    assert.ok(allowedMin.has(m[1]), '@media (min-width: ' + m[1] + 'px) fora do ratchet aprovado');
  }

});

test('T37 — scorecard compacto: o grid cabe na largura em que é escolhido', () => {
  // O arranjo compacto do scorecard deixou de ser escolhido por faixa de
  // VIEWPORT e passou a ser escolhido pela largura do CARD (`container-type`
  // em `.pl-plan`). O motivo está no CLAUDE.md e vale aqui: a sidebar colapsa
  // de 220px para 52px, então a mesma janela de 1023px dá 741px de card com
  // ela aberta e 908px fechada — o breakpoint de viewport acertava numa e
  // errava na outra, e o arranjo compacto ficou valendo num card de 908px com
  // 189px de folga numa célula de texto.
  //
  // Com a @container o guarda fica mais forte: o footprint mínimo do grid tem
  // que caber na PRÓPRIA largura que dispara a regra, em vez de numa conta de
  // sidebar feita à mão — que já tinha envelhecido uma vez (o #908 precisou
  // devolver 8px de `Atual` para o total voltar a caber nos 486px).
  //
  // Comentários fora antes de procurar: a versão anterior casava o marcador
  // dentro de um COMENTÁRIO que citava a media query removida, e passava verde
  // medindo o bloco errado.
  const semComentario = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const marker = '@container (max-width:';
  const start = semComentario.indexOf(marker);
  assert.ok(start !== -1, marker + ' ausente de app.css');
  const limiar = Number(semComentario
    .slice(start + marker.length, semComentario.indexOf(')', start))
    .replace('px', ''));
  assert.ok(Number.isFinite(limiar), 'limiar da @container precisa ser px literal');

  const open = semComentario.indexOf('{', start);
  let depth = 0;
  let blockEnd = -1;
  for (let i = open; i < semComentario.length; i++) {
    if (semComentario[i] === '{') depth++;
    else if (semComentario[i] === '}') { depth--; if (depth === 0) { blockEnd = i; break; } }
  }
  assert.ok(blockEnd !== -1, 'chaves desbalanceadas no bloco compacto');
  const block = semComentario.slice(open + 1, blockEnd);

  const gridRule = block.match(/\.pl-score[^{}]*\{([^}]*)\}/);
  assert.ok(gridRule, 'regra de grid do scorecard ausente do bloco compacto');
  const body = gridRule[1];

  const mins = Array.from(body.matchAll(/minmax\(\s*(\d+)px/g), (m) => Number(m[1]));
  assert.ok(mins.length === 5, 'o arranjo compacto tem cinco colunas; achei ' + mins.length);
  const gap = Number((body.match(/column-gap:\s*(\d+)px/) || [])[1]);
  const pad = Number((body.match(/padding-inline:\s*(\d+)px/) || [])[1]);
  assert.ok(Number.isFinite(gap) && Number.isFinite(pad),
    'column-gap/padding-inline precisam ser px literais para o guarda medir');

  const total = mins.reduce((a, b) => a + b, 0) + (mins.length - 1) * gap + 2 * pad;
  assert.ok(total <= limiar,
    'o grid compacto pede ' + total + 'px, mas vale até ' + limiar + 'px de card; '
    + 'Meta/Situação voltariam a ser cortados sem scrollbar');
});

test('T32 — .tscroll traz coluna fixa e snap, e todo call site declara --stick', () => {
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  const tscrollBody = ruleBodyFor(css, 'tscroll');
  assert.ok(tscrollBody !== null, '.tscroll rule not found in app.css');
  assert.ok(/scroll-snap-type:\s*x\s+mandatory/.test(tscrollBody),
    '.tscroll sem scroll-snap-type — o scroll pousa no meio de um valor');
  assert.ok(/scroll-padding-left:\s*var\(--stick/.test(tscrollBody),
    '.tscroll sem scroll-padding-left:var(--stick) — a coluna pousa sob a coluna fixa');

  const stickyRule = css.slice(css.indexOf('.tscroll .dtable-hd'));
  assert.ok(/position:\s*sticky/.test(stickyRule.slice(0, 300)),
    'a 1ª coluna do .tscroll não é sticky — o rótulo da linha sai da tela ao rolar');

  // Todo `class="tscroll"` no fonte declara --stick logo em seguida: sem isso o
  // scroll-padding fica 0 e o snap pousa a coluna por baixo da coluna fixa.
  // Varre web/ inteiro em vez de uma lista fixa: quando uma tabela deixa de
  // rolar (Orçado vs Realizado passou a caber com 4 colunas), a lista fixa
  // falhava por "perdi o alvo" em vez de simplesmente não ter alvo ali.
  let total = 0;
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    for (const uso of src.match(/class="tscroll"[^>]*/g) || []) {
      total += 1;
      assert.match(uso, /--stick:\s*\d+px/, `${file}: .tscroll sem --stick — ${uso}`);
    }
  }
  assert.ok(total > 0, 'nenhum .tscroll em web/ — o CSS acima virou código morto');
});

// `minmax(620px, 1fr)` dentro de `repeat(auto-fit, ...)` parece responsivo e
// não é: o primeiro argumento de minmax é um mínimo DURO, então a coluna nunca
// desce de 620px. Foi assim que o par Calendário+Agenda de Relatórios saiu a
// 390px com 620px de largura numa área útil de 347px — e como `.db-scroll` tem
// `overflow-x:hidden`, o excedente era CORTADO sem scrollbar: a Agenda perdia a
// coluna de Valor inteira e o Calendário perdia três dias da semana. A forma
// correta é `minmax(min(620px, 100%), 1fr)`, que deixa o piso ceder.
test('T33 — auto-fit/auto-fill não usa piso fixo em minmax (usa min(Npx, 100%))', () => {
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  const infratores = [];
  for (const m of css.matchAll(/repeat\(\s*auto-(?:fit|fill)\s*,\s*minmax\(([^,]+),/g)) {
    const piso = m[1].trim();
    if (/^\d+(\.\d+)?(px|rem|em)$/.test(piso)) infratores.push(m[0]);
  }
  assert.deepEqual(infratores, [],
    'piso fixo em repeat(auto-fit, minmax(...)): a coluna não encolhe abaixo dele e o '
    + 'conteúdo é cortado por .db-scroll (overflow-x:hidden) no mobile. '
    + 'Use minmax(min(<N>px, 100%), 1fr).');
});

// `#fc-chart-b4 .rpt-title { text-transform: none }` viveu meses no app.css sem
// comentário e sem teste: era o ÚNICO card do sistema com título em caixa de
// frase, entre 21 em caixa alta. Ninguém percebeu porque nada media isso —
// título de card não tem asserção de estilo em lugar nenhum. Aqui tem.
test('T34 — nenhum card isenta seu título da caixa alta', () => {
  // Comentários saem ANTES da varredura: o "seletor" aqui é o texto entre `}` e
  // `{`, então um comentário que apenas CITA `.sec-title` era lido como parte do
  // seletor da regra seguinte, e qualquer `text-transform` dela virava infração
  // — a regra podia nem falar de título.
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const infratores = [];
  for (const m of css.matchAll(/([^{}]*\.(?:rpt-title|tl-title|alloc-title|upc-hd|sec-title)[^{}]*)\{([^}]*)\}/g)) {
    const seletor = m[1].trim().replace(/\s+/g, ' ');
    const decl = /text-transform\s*:\s*([a-z-]+)/.exec(m[2]);
    if (decl && decl[1] !== 'uppercase') infratores.push(`${seletor} → text-transform:${decl[1]}`);
  }
  assert.deepEqual(infratores, [],
    'card isentando o próprio título da caixa alta: o estilo de título é único no app '
    + '(uppercase/10px/700/0.8px) e exceção por card quebra o padrão sem ninguém ver.');
});

// O nome da página aparecia no topbar SEMPRE, ao lado de uma `.tb-brand`
// escondida no desktop — enquanto o `.sb-item.active` da sidebar já respondia
// "onde estou" com fundo, cor de acento, semibold e ícone colorido. É a mesma
// duplicação que a lei do `.phead` proíbe entre topo e seção, aplicada à
// navegação. O elemento só trabalha com a sidebar colapsada, onde `.sb-label`
// some e sobra o ícone.
test('T35 — .db-page-title só aparece com a sidebar colapsada', () => {
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');

  const base = ruleBodyFor(css, 'db-page-title');
  assert.ok(base !== null, '.db-page-title não encontrada em app.css');
  assert.match(base, /display:\s*none/,
    '.db-page-title visível por padrão duplica o item ativo da sidebar');

  assert.match(css, /\.sidebar-collapsed\s+\.db-page-title\s*\{[^}]*display:\s*block/,
    'sem a regra de sidebar colapsada o nome da página some justamente onde a '
    + 'nav vira só ícone e ninguém mais diz onde você está');

  // A classe vem do localStorage no <html> antes de qualquer medida de
  // viewport: um desktop estreitado chega no mobile com ela ligada.
  const mobile = css.slice(css.indexOf('@media (max-width: 768px)'));
  assert.match(mobile, /\.sidebar-collapsed\s+\.db-page-title\s*\{[^}]*display:\s*none/,
    'no mobile não há sidebar — o título não pode reaparecer por causa de uma '
    + 'classe herdada do desktop');
});

// Layout de "Este mês" DEPOIS da migração para o Dashboard: os blocos são
// itens da grade da página em todas as larguras, empilhados no mobile na
// ordem do desktop (sem carrossel desde 2026-09-12). O layout anterior
// (.rel-mes / .rel-mes-grid em Relatórios) foi removido inteiro.
test('T36 — "Este mês" no Dashboard: blocos na grade da página em todas as larguras, sem carrossel', () => {
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  const html = fs.readFileSync(path.join(WEB, 'partials', 'dashboard.html'), 'utf8');

  // O layout anterior (relatorios.html · .rel-mes / .rel-mes-grid) morreu com a
  // migração — nem classe nem markup podem sobreviver sem uso.
  for (const morta of ['rel-mes', 'rel-mes-grid', 'rel-pair-grid', 'rel-row-top', 'rel-mes-col']) {
    assert.ok(!css.includes(morta), `.${morta} ficou no CSS sem call site`);
  }
  const relatoriosHtml = fs.readFileSync(path.join(WEB, 'partials', 'relatorios.html'), 'utf8');
  assert.ok(!/rel-destino|rel-timeline|rel-calendario|rel-agenda|rel-preditivo/.test(relatoriosHtml),
    'relatorios.html ainda tem contêineres do mês corrente');

  // Sem carrossel: `#dash-mes`/`.mes-views` somem da árvore de caixas
  // (`display:contents`) em todas as larguras e cada bloco vira item da grade
  // da página (PLAN.md — posições travadas em tests/dashboard-browser.test.js).
  // scroll-snap, faixa deslizável e pager não podem voltar.
  assert.match(css, /#dash-mes,\s*\.mes-views\s*\{\s*display:\s*contents/,
    '.mes-views não entrega os blocos à grade da página');
  assert.ok(!/\.mes-views\s*\{[^}]*scroll-snap-type/.test(css),
    'scroll-snap do carrossel voltou ao CSS');
  assert.ok(!/\.mes-views\s*\{[^}]*overflow-x:\s*auto/.test(css),
    'faixa deslizável do carrossel voltou ao CSS');
  assert.ok(!css.includes('.mes-pager') && !css.includes('.mes-dot'),
    'CSS do pager do carrossel voltou sem call site');
  assert.ok(!/\.mes-view\s*\{[^}]*flex:\s*0\s*0\s*100%/.test(css),
    'slide de 100% do carrossel voltou ao CSS');

  // A seção e os três blocos vêm do partial real (sem pager).
  const mesStart = html.indexOf('<section id="dash-mes"');
  const sec = html.slice(mesStart, html.indexOf('<section id="dash-upcoming"', mesStart));
  for (const id of ['mes-views', 'dash-mes-destino', 'dash-horizonte', 'dash-mes-timeline', 'dash-mes-calendario']) {
    assert.ok(sec.includes(`id="${id}"`), `#${id} sumiu da seção "Este mês" do Dashboard`);
  }
  for (const morto of ['mes-dots', 'mes-count', 'mes-pager']) {
    assert.ok(!html.includes(morto), `pager do carrossel voltou ao partial (${morto})`);
  }
  // A análise preditiva saiu do Dashboard na revisão 3 (segue por Pushover):
  // nem a seção no partial nem as classes .pred-* no CSS podem sobreviver.
  assert.ok(!html.includes('id="dash-alertas"'), 'o card de Alertas voltou ao Dashboard: o sino da topbar o substituiu');
  assert.ok(!html.includes('id="dash-txns"'), 'Últimas transações voltou ao partial do Dashboard');
  assert.ok(!/\b\.pred-/.test(css), 'classes .pred-* voltaram ao app.css sem call site');
});

test('T38 — canvas de Projeção carregam aria-label E aria-describedby no partial', () => {
  // Dataviz: todo canvas com role="img" precisa de aria-label. O _syncChartA11y
  // (web/forecast.js) sobrescreve o aria-label no render, mas o partial é o
  // contrato inicial/fallback — e é dele que o teste de browser lê o par. Sem o
  // aria-label estático, o canvas nasce sem descrição até o primeiro render.
  const forecastHtml = fs.readFileSync(path.join(WEB, 'partials', 'forecast.html'), 'utf8');
  for (const id of ['fc-canvas-acum', 'fc-canvas-nw', 'fc-canvas-rd', 'fc-canvas-b4']) {
    assert.ok(new RegExp(`<canvas[^>]*id="${id}"[^>]*aria-label=`).test(forecastHtml),
      `canvas ${id} sem aria-label estático`);
    assert.ok(new RegExp(`<canvas[^>]*id="${id}"[^>]*aria-describedby=`).test(forecastHtml),
      `canvas ${id} sem aria-describedby (ponto de montagem do resumo sr-only)`);
  }
});

test('T39 — nenhuma página emite title= nativo (tooltip é data-tooltip)', () => {
  // title= nativo não responde a toque no mobile e o PWA o ignora; a regra de
  // dataviz manda data-tooltip (floating com tap). O fix do I9/M16 apagou os
  // últimos em configuracao.js (labels das checkboxes de conta).
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    assert.ok(!/title=/.test(src), `${file} emite title= nativo — use data-tooltip`);
  }
});

test('T40 — todo <select> traz a classe .sel, e select.sel declara appearance', () => {
  // F2 (revisão 18/08/2026, P1): nenhum <select> declarava `appearance`, e o
  // Safari iOS pinta o controle nativo BRANCO por cima do fundo escuro do app
  // — 1,14:1 de contraste na Configuração, 2,92:1 em Transações. `.sel` é a
  // classe canônica única; a asserção que teria pegado os dois é dupla: a
  // regra existe e declara appearance, E todo <select> do app a carrega.
  assert.match(css, /select\.sel\s*\{[^}]*appearance:\s*none/,
    'select.sel não declara appearance: none — o controle volta a pintar branco no Safari iOS');

  // O Safari do iOS dá zoom ao focar campo com fonte abaixo de 16px, e `<select>`
  // entra na regra. Sem tamanho próprio o select herda o do contêiner: a Visão
  // dos 60 dias da Projeção ficava com 11px. O tamanho mora na classe canônica
  // (`--type-input` vale 16px em tela de toque), e variante nenhuma o troca.
  assert.match(css, /select\.sel\s*\{[^}]*font-size:\s*var\(--type-input\)/,
    'select.sel não declara font-size: var(--type-input) — o iOS dá zoom ao abrir o seletor');
  for (const rule of css.matchAll(/select\.sel\.[\w-]+[^{}]*\{([^}]*)\}/g)) {
    const size = rule[1].match(/font-size:\s*([^;}]+)/);
    if (size) assert.equal(size[1].trim(), 'var(--type-input)', `variante de select.sel troca a fonte: ${rule[0].slice(0, 60)}`);
  }

  const chunks = frontendSourceText();
  const selectRe = /<select\b[^>]*class="([^"]*)"/g;
  for (const chunk of chunks) {
    for (const m of chunk.matchAll(selectRe)) {
      const classes = m[1].split(/\s+/);
      assert.ok(classes.includes('sel'),
        `<select class="${m[1]}"> sem a classe .sel`);
    }
  }
});

test('T42 — ratchet de espaçamento: literais px fora da escala de 2px não podem SUBIR', () => {
  // F7 (revisão 18/08/2026, P10): 173 de 290 literais em margin/padding/gap
  // estavam fora de uma escala de base 4px — 10px (×38) e 6px (×37) sozinhos
  // já superavam vários tokens. A escala virou base 2px até 16px (2,4,6,8,
  // 10,12,14,16), base 4px dali pra cima (20,24,28,32); a maioria dos
  // literais migrou para var(--space-*) nesta mesma fase.
  //
  // Ratchet, não proibição: uma minoria real (5,1,3,7,9,11,13px, mais um
  // punhado de valores de layout específico como 22/30/34/36/60/80/110px)
  // fica de fora de propósito — "revisar caso a caso" é decisão de design
  // por família, não uma migração mecânica. O teto abaixo é a contagem
  // MEDIDA no momento em que este ratchet nasceu; baixe o número junto de
  // cada conversão futura, nunca suba-o para fazer o teste passar. Duas
  // exceções documentadas ficam de propósito acima da escala:
  // `.pl-score` no tablet (column-gap: 8px — T37 mede o footprint somando
  // px literais em texto puro, var() não é lido por regex) e `.pill`
  // (padding em rem, fora do escopo desta varredura de px).
  const CEILING = 69;
  const SCALE = new Set([2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32]);
  const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const propRe = /(?<![\w-])(margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left|inline|block))?|gap|row-gap|column-gap)\s*:\s*([^;{}]+);/g;

  const offScale = [];
  for (const m of cssNoComment.matchAll(propRe)) {
    const [, prop, value] = m;
    for (const numMatch of value.matchAll(/(-?\d+(?:\.\d+)?)px/g)) {
      const n = Number(numMatch[1]);
      if (!SCALE.has(Math.abs(n))) offScale.push(`${prop}: ${numMatch[0]}`);
    }
  }

  assert.ok(offScale.length <= CEILING,
    `${offScale.length} literais px fora da escala de 2px (teto: ${CEILING}) — ` +
    'baixe o CEILING deste teste junto da conversão, não suba-o.\n' +
    offScale.slice(0, 10).join('\n'));
});

test('T43 — superfície de vidro veste um token --glass-*, nunca o literal', () => {
  // A `.mobile-tabbar` escrevia `rgba(12,17,32,.06)` à mão — 12× mais
  // transparente que o token, e o único lugar do app que não o usava. Sobre o
  // fundo escuro habitual passava; sobre o botão primário sólido de Transações
  // o azul atravessava a barra e os seis rótulos da navegação ficavam
  // ilegíveis. Achado na revisão de design de 09/2026.
  //
  // A isenção é de DECLARAÇÃO de token (`--glass-*`), não do `--glass-bg`
  // específico: a barra flutuante tem alpha próprio (`--glass-bg-bar`), porque
  // o alpha do vidro comum não é o que a torna legível — quem faz isso é o
  // `brightness()` do backdrop-filter. O que o guarda proíbe é o literal em
  // CALL SITE, que foi onde o bug morou.
  const decl = css.match(/--glass-bg:\s*([^;]+);/);
  assert.ok(decl, '--glass-bg não está declarado');

  const literais = [];
  css.split('\n').forEach((line, i) => {
    if (!/rgba\(\s*12\s*,\s*17\s*,\s*32\s*,/.test(line)) return;
    if (/^\s*--glass-[\w-]*\s*:/.test(line)) return;   // declaração de token de vidro
    literais.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(literais, [],
    'literal da cor de vidro fora da declaração de um token --glass-* — use var():\n'
    + literais.join('\n'));
});

test('T43b — a barra flutuante limita a luminância do backdrop', () => {
  // Sem o `brightness()`, nenhum alpha resolve: sobre o botão primário de
  // Transações o rótulo inativo (`--nav-txt`, 11px) precisaria de alpha .81
  // para chegar aos 4.5:1 do AA, o que é opaco na prática — e o .72 que já
  // esteve aqui entregava 3.87:1 tendo gastado todo o vidro. Este guarda
  // existe para que um ajuste futuro de alpha não devolva a barra ao estado
  // em que a legibilidade dependia de nada claro passar por baixo.
  const bloco = css.match(/\.mobile-tabbar \{[^}]*position:\s*fixed[^}]*\}/);
  assert.ok(bloco, 'bloco fixo da .mobile-tabbar não encontrado');
  assert.match(bloco[0], /backdrop-filter:[^;]*brightness\(/,
    '.mobile-tabbar sem brightness() no backdrop-filter');
  assert.match(bloco[0], /background:\s*var\(--glass-bg-bar\)/,
    '.mobile-tabbar não veste --glass-bg-bar');
});

test('T43c — a barra flutuante: repouso da cor da página, colisão com AA', () => {
  // Duas leis, e é preciso as DUAS. A v2.170.0 subiu o alpha para .72 e passou
  // no repouso enquanto reprovava na colisão (3.87:1 sobre o botão primário); a
  // v2.171.15 pôs `brightness(.30)` e passou na colisão enquanto reprovava no
  // repouso — `brightness()` é multiplicativo e escurece também o fundo escuro
  // da própria página, então a barra media rgb(6,9,18) contra uma página de
  // rgb(15,20,32) e se lia como PRETA. Cada conserto quebrou o requisito que o
  // outro protegia, e nenhum teste viu, porque nenhum media os dois.
  //
  // O modelo aqui (blur sobre região uniforme é identidade; `saturate` e
  // `brightness` em sRGB; composição alpha) foi conferido duas vezes contra
  // render real do Chromium, com erro de 1/255. O ponto cego é justamente o
  // backdrop NÃO uniforme: texto branco atrás entra pelo blur e derruba a
  // colisão em ~0.3, que é a folga com que o valor foi escolhido.
  const num = (re, err) => { const m = css.match(re); assert.ok(m, err); return m; };
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const sat = ([r, g, b], s) => [
    (0.213 + 0.787 * s) * r + (0.715 - 0.715 * s) * g + (0.072 - 0.072 * s) * b,
    (0.213 - 0.213 * s) * r + (0.715 + 0.285 * s) * g + (0.072 - 0.072 * s) * b,
    (0.213 - 0.213 * s) * r + (0.715 - 0.715 * s) * g + (0.072 + 0.928 * s) * b,
  ].map(v => Math.min(255, Math.max(0, v)));
  const lum = c => {
    const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
  };
  const contraste = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  const bar = num(/--glass-bg-bar:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/,
    '--glass-bg-bar não está declarado como rgba()');
  const tinta = [Number(bar[1]), Number(bar[2]), Number(bar[3])];
  const alpha = Number(bar[4]);
  const bloco = num(/\.mobile-tabbar \{[^}]*position:\s*fixed[^}]*\}/,
    'bloco fixo da .mobile-tabbar não encontrado')[0];
  // Filtro ausente é IDENTIDADE, não erro de parse: sem isso, um desenho que
  // largasse o `brightness()` estouraria aqui com TypeError em vez de reprovar
  // com a mensagem que explica o quê.
  const fator = (re, padrao) => { const m = re.exec(bloco); return m ? Number(m[1]) : padrao; };
  const s = fator(/saturate\(([\d.]+)%\)/, 100) / 100;
  const b = fator(/brightness\(([\d.]+)\)/, 1);

  const superficie = backdrop => {
    const atras = sat(backdrop, s).map(v => Math.min(255, v * b));
    return tinta.map((c, i) => alpha * c + (1 - alpha) * atras[i]);
  };

  // 1. REPOUSO: sobre o fundo da página, a barra não pode virar um degrau
  // escuro. Medido: o desenho bom fica em .895 da luminância da página, o que
  // se lia como preto ficava em .393.
  const pagina = hex(num(/--bg:\s*(#[0-9a-f]{6})/i, '--bg não declarado')[1]);
  const repouso = lum(superficie(pagina)) / lum(pagina);
  assert.ok(repouso >= 0.70,
    `a barra em repouso tem ${repouso.toFixed(3)} da luminância da página — abaixo de .70 ela `
    + 'deixa de ler como vidro e vira uma pílula preta');

  // 2. COLISÃO: sobre o botão primário, o rótulo inativo mantém o AA.
  const acc = hex(num(/--accent:\s*(#[0-9a-f]{6})/i, '--accent não declarado')[1]);
  const rotulo = hex(num(/--nav-txt:\s*(#[0-9a-f]{6})/i, '--nav-txt não declarado')[1]);
  const colisao = contraste(rotulo, superficie(acc));
  assert.ok(colisao >= 4.5,
    `rótulo inativo sobre o botão primário mede ${colisao.toFixed(2)}:1 — abaixo do AA de 4.5:1`);
});

test('T44 — rótulo de seção em caixa alta veste a família eyebrow, nunca a escala de seção', () => {
  // `.sec-label` ("ESTE MÊS", "ATRASADOS", "HOJE", "HISTÓRICO · 6 MESES") e
  // `.sec-title` são o mesmo papel: rótulo de seção em caixa alta. Em 6e83deca
  // uma migração de tokens trocou o `--fs-xs` do `.sec-label` por
  // `--type-section` (hoje `--type-control-lg`) — o nome sugeria "section", mas
  // `--fs-xs` corresponde a `--type-secondary`. Resultado: 18px no desktop contra os 12px de todo
  // eyebrow do app, o rótulo virando o maior texto de várias seções.
  //
  // A asserção é de PARIDADE, não de literal: o que não pode é os dois papéis
  // idênticos divergirem de tamanho. Trocar a família inteira segue permitido,
  // desde que os dois troquem juntos.
  // `ruleBodyFor` devolve a PRIMEIRA regra que casa, que pode ser um override
  // de margem sem `font-size` (`.dash-safety-hd .sec-title`). Usá-lo aqui
  // fazia a comparação virar `undefined === undefined` e o teste passar sobre
  // o defeito. Pega-se a regra que DECLARA o tamanho.
  const corpoComFonte = (cls) => {
    const corpos = allRuleBodiesFor(css, `.${cls}`).filter(b => /font-size:/.test(b));
    assert.equal(corpos.length, 1,
      `esperava exatamente 1 regra .${cls} declarando font-size, achei ${corpos.length}`);
    return corpos[0];
  };
  const label = corpoComFonte('sec-label');
  const title = corpoComFonte('sec-title');

  const fontSizeDe = body => (body.match(/font-size:\s*([^;]+);/) || [])[1]?.trim();
  assert.ok(fontSizeDe(label), 'não consegui ler o font-size de .sec-label');
  assert.equal(fontSizeDe(label), fontSizeDe(title),
    `.sec-label usa ${fontSizeDe(label)} e .sec-title usa ${fontSizeDe(title)} — `
    + 'mesmo papel, tamanhos diferentes');

  assert.doesNotMatch(label, /font-size:\s*var\(--type-control-lg\)/,
    '.sec-label não pode vestir --type-control-lg: é rótulo de seção, não controle de topo');
});

// ─── Fase 1 da revisão de design (23/09/2026): controles nativos e tinta ────
// Sem `color-scheme: dark`, o iOS pinta de branco todo controle nativo que o CSS
// não redesenha — o select do final de semana em Insights saiu branco com o
// texto quase invisível, e o checkbox da Automação era um quadrado branco.

/** Funções puras de contraste do módulo real (web/charts.js), sem DOM. */
function _inkHelpers() {
  const vm = require('node:vm');
  /** @type {any} */
  const ctx = { window: {}, document: {} };
  vm.runInNewContext(fs.readFileSync(path.join(WEB, 'charts.js'), 'utf8'), ctx);
  return ctx.window.Charts;
}

/** @param {string} name */
function _token(name) {
  const m = css.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\b`));
  assert.ok(m, `${name} precisa ser hex de 6 dígitos no :root (o contraste é calculado sobre ele)`);
  return /** @type {RegExpMatchArray} */ (m)[1];
}

test('T46 — o documento declara color-scheme dark', () => {
  const html = css.match(/\nhtml \{[^}]*\}/)?.[0] || '';
  assert.match(html, /color-scheme:\s*dark/, 'html precisa declarar color-scheme: dark');
});

test('T47 — todo <select> do app usa o select canônico (.sel)', () => {
  const files = [
    ...fs.readdirSync(WEB).filter(f => f.endsWith('.js')).map(f => path.join(WEB, f)),
    ...fs.readdirSync(path.join(WEB, 'partials')).map(f => path.join(WEB, 'partials', f)),
  ];
  const semSel = [];
  for (const file of files) {
    // Linha a linha, pulando comentário: o texto "um <select> de categorias"
    // em comentário de transacoes.js não é markup.
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (/^\s*(\/\/|\*)/.test(line)) continue;
      for (const [tag] of line.matchAll(/<select\b[^>]*>/g)) {
        if (!/class="[^"]*\bsel\b/.test(tag)) semSel.push(`${path.basename(file)}: ${tag}`);
      }
    }
  }
  assert.deepEqual(semSel, [], 'select sem .sel sai branco no iOS');
});

test('T48 — checkbox visível veste o checkbox canônico (sem aparência nativa)', () => {
  const rule = css.match(/\.cfg-check input\[type="checkbox"\],\s*\.ir-select input\[type="checkbox"\] \{[^}]*\}/)?.[0] || '';
  assert.match(rule, /appearance:\s*none/, 'a seleção de propostas usa o mesmo checkbox da Configuração');
  assert.ok(!/accent-color/.test(css.match(/\.ir-select input \{[^}]*\}/)?.[0] || ''),
    'a regra nativa antiga da Automação não pode voltar');
});

test('T49 — tinta do botão primário passa 4,5:1 sobre --accent, --accent-h e --red', () => {
  const Charts = _inkHelpers();
  const fgDecl = css.match(/--btn-primary-fg:\s*([^;]+);/)?.[1].trim() || '';
  const fg = fgDecl === 'var(--bg)' ? _token('--bg') : fgDecl;
  for (const bgName of ['--accent', '--accent-h', '--red']) {
    const ratio = Charts.contrast(fg, _token(bgName));
    assert.ok(ratio >= 4.5, `--btn-primary-fg sobre ${bgName}: ${ratio.toFixed(2)}:1`);
  }
});

// T3 da revisão de design de 09/2026: o --text2 era MAIS escuro e mais saturado
// que o --muted, e o nível "secundário" lia como azul de link. Os hovers do app
// (muted → text2) já supunham a ordem certa; aqui ela fica presa.
test('T50 — escada de texto: --text > --text2 > --muted, e o secundário não satura mais que o terciário', () => {
  const Charts = _inkHelpers();
  const bg = _token('--surface2');
  const [text, text2, muted] = ['--text', '--text2', '--muted'].map(_token);
  const cText = Charts.contrast(text, bg);
  const cText2 = Charts.contrast(text2, bg);
  const cMuted = Charts.contrast(muted, bg);
  assert.ok(cText > cText2 && cText2 > cMuted,
    `contraste fora da escada: text ${cText.toFixed(2)} · text2 ${cText2.toFixed(2)} · muted ${cMuted.toFixed(2)}`);
  const sat = (hex) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2;
    return max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  };
  assert.ok(sat(text2) <= sat(muted), `--text2 mais saturado que --muted: ${sat(text2).toFixed(2)} × ${sat(muted).toFixed(2)}`);
});

test('estado ativo de abas e da paleta de busca segue aria-selected; linhas de agendamento usam aria-pressed (sem aria-current)', () => {
  assert.ok(/\.ir-tab\[aria-selected="true"\]\s*\{[^}]*border-color/.test(css), '.ir-tab ativa sem aria-selected="true"');
  assert.ok(/\.cfg-pal-opt\[aria-selected="true"\]\s*\{[^}]*box-shadow/.test(css), '.cfg-pal-opt selecionada sem aria-selected="true"');
  assert.ok(/\.sched-select\[aria-pressed="true"\]/.test(css), 'linha selecionada sem aria-pressed="true"');
  assert.ok(!/aria-current/.test(css), 'aria-current não é mais usado no CSS');
});

test('selos, chips e botão de perigo: um componente por papel, sem definição repetida', () => {
  const orfas = ['b4-badge', 'confirm-btn--danger', 'sobre-tl-badge', 'meli-order-badge', 'cfg-chip',
    'txn-installment-chip'];
  for (const cls of orfas) {
    assert.ok(!new RegExp('\\.' + cls + '(?![\\w-])').test(css), '.' + cls + ' voltou ao app.css');
  }
  assert.equal(css.match(/^\.btn--danger \{/gm)?.length, 1, '.btn--danger definido mais de uma vez');
  assert.equal(css.match(/^\.chip \{/gm)?.length, 1, '.chip definido mais de uma vez');
  assert.equal(css.match(/^\.pill \{/gm)?.length, 1, '.pill definido mais de uma vez');
  assert.equal(css.match(/^\.fc-estimate-badge\b/gm)?.length, 1, '.fc-estimate-badge redefinido');
});
