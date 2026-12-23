'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _buildHead, renderChrome, render404, ICON_SPRITE, PAGES } = require('../daemon/chrome.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');
const { IOS_SPLASH } = require('../web/icons/splash-devices.js');

// ─── buildHead / iOS splash links ────────────────────────────────────────────

test('buildHead inclui apple-touch-startup-image para cada dispositivo IOS_SPLASH', () => {
  const html = _buildHead('Test');
  for (const device of IOS_SPLASH) {
    const href = `/static/icons/splash-${device.name}.png`;
    assert.ok(
      html.includes(`href="${href}"`),
      `buildHead falta startup-image href para ${device.name}`
    );
    const mediaAttr =
      `(device-width: ${device.width}px) and (device-height: ${device.height}px) and ` +
      `(-webkit-device-pixel-ratio: ${device.ratio}) and (orientation: portrait)`;
    assert.ok(
      html.includes(mediaAttr),
      `buildHead falta atributo media correto para ${device.name}`
    );
  }
});

test('buildHead consulta os dados autenticados de boot para invalidar versão antiga', () => {
  const html = _buildHead('Test');
  assert.ok(html.includes('<script src="/static/boot.js"></script>'), 'boot.js no <head>');
  const boot = require('fs').readFileSync(require('path').join(__dirname, '..', 'web', 'boot.js'), 'utf8');
  assert.ok(boot.includes("'/api/bootstrap'"));
  assert.ok(boot.includes('r.status === 401'));
  assert.ok(!boot.includes("fetch('/api/health'"));
});

test('buildHead inclui meta tags Apple obrigatórias', () => {
  const html = _buildHead('Test');
  assert.ok(html.includes('apple-mobile-web-app-capable'), 'falta apple-mobile-web-app-capable');
  assert.ok(html.includes('apple-mobile-web-app-status-bar-style'), 'falta status-bar-style');
  // `black-translucent` põe a página sob a barra de status, e o iOS 27 desfoca
  // essa faixa; o WebKit o dá por obsoleto (bug 317153). Com `default` a barra
  // de status é opaca e veste a cor da página (`theme-color`).
  assert.ok(html.includes('status-bar-style" content="default"'), 'status-bar-style deve ser default');
  assert.ok(!html.includes('black-translucent'), 'black-translucent desenha sob a barra de status');
  assert.ok(html.includes('apple-touch-icon'), 'falta apple-touch-icon');
  assert.ok(html.includes('manifest.json'), 'falta manifest');
});

test('barra de status do iOS: theme-color, manifest e topbar do telefone são a mesma cor opaca', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const css = fs.readFileSync(path.join(root, 'web/app.css'), 'utf8');
  const bg = css.match(/--bg:\s*(#[0-9a-f]{6})/i)?.[1];
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'web/manifest.json'), 'utf8'));
  const login = fs.readFileSync(path.join(root, 'web/login.html'), 'utf8');
  assert.ok(bg, '--bg não encontrado');
  assert.ok(_buildHead('T').includes(`name="theme-color" content="${bg}"`), 'theme-color do shell ≠ --bg');
  assert.ok(login.includes(`name="theme-color" content="${bg}"`), 'theme-color do login ≠ --bg');
  assert.ok(login.includes('status-bar-style" content="default"'), 'login fora do default');
  assert.equal(manifest.theme_color, bg);
  const phone = css.match(/Topbar do telefone OPACA[\s\S]*?\.db-topbar\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(phone, /background:\s*var\(--bg\)/, 'topbar do telefone precisa vestir --bg');
  assert.match(phone, /(?<!-webkit-)backdrop-filter:\s*none/, 'topbar do telefone sem desfoque próprio');
  assert.doesNotMatch(css, /--safe-top:\s*max\(/, 'piso no --safe-top deixa faixa vazia com a barra opaca');
});

// ─── Sprite de ícones compartilhado ──────────────────────────────────────────

const EXPECTED_SYMBOLS = [
  'chev-icon', 'icon-warn', 'icon-alert', 'icon-transfer', 'icon-info', 'icon-sync',
  'nav-dashboard', 'nav-contas', 'nav-plano', 'nav-relatorios', 'nav-tags', 'nav-mercado', 'nav-workflow', 'nav-rules', 'nav-holerite',
  'nav-mais', 'icon-eye-open', 'icon-eye-closed',
];

test('ICON_SPRITE define todos os símbolos esperados, sem ids duplicados', () => {
  for (const id of EXPECTED_SYMBOLS) {
    assert.ok(ICON_SPRITE.includes(`id="${id}"`), `sprite falta símbolo #${id}`);
  }
  const ids = [...ICON_SPRITE.matchAll(/<symbol id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids de símbolo duplicados no sprite');
});

test('renderChrome injeta o sprite e referencia ícones de nav via <use>', () => {
  const html = renderChrome({ ...PAGES.dashboard, pageKey: 'dashboard', content: '' });
  assert.ok(html.includes(ICON_SPRITE), 'renderChrome deve incluir ICON_SPRITE');
  assert.ok(html.includes('href="#nav-dashboard"'), 'sidebar/tabbar deve usar #nav-dashboard');
  assert.ok(html.includes('href="#icon-sync"'), 'sync-tag deve usar #icon-sync');
  // wrappers de id preservados (JS depende deles)
  assert.ok(html.includes('id="icon-eye-off"'), 'ids de wrapper do topbar preservados');
});

test('renderChrome expõe link do Actual Budget com URL escapada sem depender do health', () => {
  const html = renderChrome({
    ...PAGES.dashboard,
    pageKey: 'dashboard',
    content: '',
    actualBudgetUrl: 'https://budget.example/?a=1&b="x"',
  });
  const link = html.match(/<a id="btn-actual"[^>]*>/)?.[0];
  assert.ok(link, 'link #btn-actual ausente');
  assert.match(link, /href="https:\/\/budget\.example\/\?a=1&amp;b=&quot;x&quot;"/);
  assert.doesNotMatch(link, /\shidden(?:\s|>)/);
  // O link saiu da topbar (04/11/2026): vive no rodapé da sidebar, abaixo da nav.
  const { readContent } = require('../daemon/chrome.js');
  const sidebar = html.match(/<aside class="db-sidebar">[\s\S]*?<\/aside>/)?.[0] || '';
  assert.ok(sidebar.includes('id="btn-actual"'), 'link do Actual deve estar na sidebar');
  assert.ok(sidebar.indexOf('id="btn-actual"') > sidebar.indexOf('</nav>'), 'abaixo de .sb-nav');
  assert.match(sidebar, /id="btn-actual"[^>]*target="_blank"[^>]*rel="noopener"/);
  const topbar = html.match(/<div class="db-topbar[^>]*>[\s\S]*?<\/div>\s*<\/div>/)?.[0] || '';
  assert.ok(!topbar.includes('id="btn-actual"'), 'a topbar não tem mais o link do Actual');
  // A página Mais (telefone) recebe o mesmo endereço já renderizado.
  assert.ok(readContent('mais', 'https://budget.example/').includes('id="mais-actual" href="https://budget.example/"'),
    'página Mais sem o link do Actual');
});

test('topbar: o sino de alertas é o 1º ícone, em toda página, e o ponto do botão do Actual não existe', () => {
  for (const key of ['dashboard', 'contas', 'plano']) {
    const html = renderChrome({ ...PAGES[key], pageKey: key, content: '' });
    const right = html.match(/<div class="tb-right">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/)?.[1] ?? html.slice(html.indexOf('tb-right'));
    assert.ok(right.indexOf('id="btn-alerts"') > -1 && right.indexOf('id="btn-alerts"') < right.indexOf('id="btn-privacy"'),
      `${key}: sino antes do botão de privacidade`);
    const bell = html.match(/<button[^>]*id="btn-alerts"[^>]*>/)?.[0] ?? '';
    assert.match(bell, /aria-expanded="false"/);
    assert.match(bell, /aria-controls="alerts-panel"/);
    assert.match(bell, /aria-label="Alertas"/);
    assert.ok(html.includes('id="alerts-badge"') && html.includes('id="alerts-panel"'));
    assert.ok(!html.includes('actual-dot'), `${key}: #actual-dot saiu`);

    // Sino · olho · Dados do orçamento (botão único, sem submenu).
    const topbar = html.match(/<div class="db-topbar[^>]*>[\s\S]*?<\/div>\s*<\/div>/)?.[0] || '';
    assert.equal((topbar.match(/class="btn tb-icon-btn"/g) || []).length, 3, `${key}: três ícones na topbar`);
    const update = topbar.match(/<button[^>]*id="btn-update"[^>]*>/)?.[0] || '';
    assert.match(update, /data-action="refresh-budget"/);
    assert.match(update, /aria-label="Dados do orçamento"/);
    assert.doesNotMatch(update, /aria-haspopup|aria-expanded|aria-controls/);
    assert.doesNotMatch(topbar, /update-menu|update-anchor|role="menu"/, `${key}: submenu saiu`);
    assert.doesNotMatch(topbar, /class="tb-divider"/, `${key}: divisor saiu junto com o link`);
    const comAcao = [...topbar.matchAll(/<button[^>]*data-action="([^"]+)"[^>]*>/g)].map(m => m[1]);
    assert.deepEqual(comAcao, ['refresh-budget'], `${key}: uma única ação de dados na topbar`);
  }
});

test('buildScripts: alertas.js vem depois de dashboard-model.js e antes do router', () => {
  const html = renderChrome({ pageKey: 'dashboard', title: 'T', scripts: [], content: '' });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  assert.ok(scripts.indexOf('/static/alertas.js') > scripts.indexOf('/static/dashboard-model.js'));
  assert.ok(scripts.indexOf('/static/alertas.js') < scripts.indexOf('/static/lib/router.js'));
});

test('buildScripts: o shell não carrega mais o script do menu Atualizar', () => {
  const html = renderChrome({ pageKey: 'dashboard', title: 'T', scripts: [], content: '' });
  assert.ok(!html.includes('atualizar.js'));
});

// ─── buildScripts / SPA script order ─────────────────────────────────────────

test('buildScripts: router.js é o último script', () => {
  const html = renderChrome({
    pageKey: 'dashboard', title: 'T', scripts: [], content: '',
  });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  const last = scripts[scripts.length - 1];
  assert.equal(last, '/static/lib/router.js', 'router.js must be last');
});

test('marca da sidebar não repete a página ativa (o item ativo da navegação já diz)', () => {
  const html = renderChrome({ ...PAGES.plano, pageKey: 'plano', content: '' });
  const logo = html.match(/<div class="sb-logo">[\s\S]*?<nav class="sb-nav">/)?.[0] || '';
  assert.ok(logo, 'bloco da marca não encontrado');
  assert.doesNotMatch(logo, /<button/, 'o botão de recolher mora na divisória, fora da marca');
  assert.doesNotMatch(logo, /Plano Consciente/);
  assert.doesNotMatch(html, /sb-sub/);
});

test('Automação é página do Dia a dia, colada em Transações, e sidebar-only', () => {
  // Avaliação do sidebar de 03/10/2026: a revisão de propostas é continuação da
  // conferência dos lançamentos — Automação vem logo após Transações.
  assert.equal(PAGES.automacao.pageTitle, 'Automação de importação');
  const html = renderChrome({ ...PAGES.automacao, pageKey: 'automacao', content: '' });
  const sidebar = html.match(/<aside class="db-sidebar">[\s\S]*?<\/aside>/)?.[0] || '';
  const tabbar = html.match(/<nav class="mobile-tabbar[\s\S]*?<\/nav>/)?.[0] || '';
  assert.doesNotMatch(sidebar, /<div class="sb-sec">Sistema<\/div>\s*<a href="\/automacao"/,
    'Automação não mora mais no topo de Sistema');
  assert.match(sidebar, /href="\/transacoes"[\s\S]*?<span class="sb-label"[^>]*>Transações<\/span>[\s\S]*?<\/a>\s*<a href="\/automacao"/,
    'Automação deve vir logo após Transações, dentro de Dia a dia');
  assert.match(sidebar, /href="\/automacao"[^>]*class="sb-item active"/);
  assert.match(sidebar, /href="\/automacao"[\s\S]*?<span class="sb-label"[^>]*>Automação<\/span>/);
  assert.doesNotMatch(tabbar, /href="\/automacao"/);
});

test('sidebar agrupa por pergunta: dia a dia → planejamento → análise → sistema', () => {
  const html = renderChrome({ ...PAGES.dashboard, pageKey: 'dashboard', content: '' });
  const sidebar = html.match(/<aside class="db-sidebar">[\s\S]*?<\/aside>/)?.[0] || '';
  const groups = [...sidebar.matchAll(/<div class="sb-group">([\s\S]*?)\n\s*<\/div>/g)].map(m => ({
    sec: m[1].match(/<div class="sb-sec"[^>]*>([^<]+)<\/div>/)?.[1],
    hrefs: [...m[1].matchAll(/<a href="([^"]+)" class="sb-item/g)].map(a => a[1]),
  }));
  assert.deepEqual(groups, [
    { sec: 'Dia a dia', hrefs: ['/', '/contas', '/transacoes', '/automacao', '/holerite'] },
    { sec: 'Planejamento', hrefs: ['/plano', '/agendamentos', '/forecast'] },
    { sec: 'Análise', hrefs: ['/relatorios', '/tags', '/insights', '/mercado'] },
    { sec: 'Sistema', hrefs: ['/configuracao', '/sobre'] },
  ]);

  // Tabbar mobile (avaliação mobile de 03/10/2026): 5 abas — quatro diretas + Mais.
  const tabbar = html.match(/<nav class="mobile-tabbar[\s\S]*?<\/nav>/)?.[0] || '';
  assert.deepEqual([...tabbar.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]),
    ['/', '/contas', '/transacoes', '/plano', '/mais']);
});

test('tabbar mobile: rótulos das cinco abas, com "Dashboard" e não outro nome', () => {
  // Um conceito, um nome (09/10/2026): "Início" era outro nome para a página
  // Dashboard. "Plano" fica — encurta "Plano Consciente", não o renomeia.
  const html = renderChrome({ ...PAGES.dashboard, pageKey: 'dashboard', content: '' });
  const tabbar = html.match(/<nav class="mobile-tabbar[\s\S]*?<\/nav>/)?.[0] || '';
  const labels = [...tabbar.matchAll(/<a href="([^"]+)" class="mtab[^"]*"[^>]*>\s*<svg[\s\S]*?<span[^>]*>([^<]+)<\/span>/g)]
    .map(m => [m[1], m[2]]);
  assert.deepEqual(labels, [
    ['/', 'Dashboard'], ['/contas', 'Contas'], ['/transacoes', 'Transações'],
    ['/plano', 'Plano'], ['/mais', 'Mais'],
  ]);
  assert.doesNotMatch(html, /Início/);
});

test('aba Mais marca SEÇÃO, nunca página: aria-current="true" nos destinos dela', () => {
  // Página de destino da aba Mais: selecionada como seção, sem dizer que é a
  // página atual — a página atual é a Automação (avaliação mobile 03/10/2026).
  const htmlAuto = renderChrome({ ...PAGES.automacao, pageKey: 'automacao', content: '' });
  const tabbarAuto = htmlAuto.match(/<nav class="mobile-tabbar[\s\S]*?<\/nav>/)?.[0] || '';
  assert.match(tabbarAuto, /<a href="\/mais" class="mtab active" aria-current="true">/);
  assert.doesNotMatch(tabbarAuto, /href="\/mais"[^>]*aria-current="page"/);

  // Na própria /mais, a aba é a página atual.
  const htmlMais = renderChrome({ ...PAGES.mais, pageKey: 'mais', content: '' });
  const tabbarMais = htmlMais.match(/<nav class="mobile-tabbar[\s\S]*?<\/nav>/)?.[0] || '';
  assert.match(tabbarMais, /<a href="\/mais" class="mtab active" aria-current="page">/);

  // Em aba direta (Plano): a aba Mais repousa sem marca nenhuma.
  const htmlPlano = renderChrome({ ...PAGES.plano, pageKey: 'plano', content: '' });
  const tabbarPlano = htmlPlano.match(/<nav class="mobile-tabbar[\s\S]*?<\/nav>/)?.[0] || '';
  assert.doesNotMatch(tabbarPlano, /href="\/mais"[^>]*aria-current/);
});

test('página Mais não tem mais atalho para a captura do iPhone', () => {
  const { readContent } = require('../daemon/chrome.js');
  for (const loc of ['pt-BR', 'en']) {
    const html = localizeTemplate(readContent('mais'), createLocaleContext(loc));
    assert.doesNotMatch(html, /data-captura-shortcut|mais-shortcuts|cfg-captura-panel/);
    assert.doesNotMatch(html, /Captura do iPhone|iPhone capture|Atalhos|Shortcuts/);
    assert.doesNotMatch(html, /\{\{navigation:/);
  }
});

test('página Mais lista exatamente os destinos sem aba, na ordem e nos grupos do NAV', () => {  const { NAV, readContent } = require('../daemon/chrome.js');
  const html = localizeTemplate(readContent('mais'), createLocaleContext('pt-BR'));
  assert.doesNotMatch(html, /<!--MAIS_NAV-->/, 'marcador da navegação não foi substituído');

  // Destinos esperados: todo item do NAV com seção no sidebar e sem aba própria.
  const expected = NAV.filter(n => n.section && !n.mtab);
  assert.ok(expected.length >= 7, 'NAV perdeu os destinos da página Mais');

  const links = [...html.matchAll(/<a href="([^"]+)" class="mais-link">[\s\S]*?<use href="#([^"]+)"\/>[\s\S]*?<span class="mais-lbl"[^>]*>([^<]+)<\/span>\s*<span class="mais-sub"[^>]*>([^<]+)<\/span>/g)]
    .map(m => ({ href: m[1], icon: m[2], label: m[3], desc: m[4] }));
  assert.deepEqual(links, expected.map(n => ({ href: n.href, icon: n.icon, label: n.label, desc: n.desc })),
    'página Mais não espelha o NAV (destinos sem aba, na ordem, com ícone, rótulo e descrição)');

  // Grupos na ordem da sidebar, cada título ligado à sua seção.
  const sections = [...html.matchAll(/<section class="mais-group" aria-labelledby="([^"]+)">\s*<h2 class="sec-title" id="([^"]+)"[^>]*>([^<]+)<\/h2>/g)]
    .map(m => ({ labelledby: m[1], id: m[2], sec: m[3] }));
  assert.deepEqual(sections.map(s => s.sec), [...new Set(expected.map(n => n.section))]);
  for (const s of sections) assert.equal(s.labelledby, s.id, `grupo "${s.sec}" sem título ligado`);
  assert.deepEqual(sections.map(s => s.id),
    ['mais-sec-daily', 'mais-sec-planning', 'mais-sec-analysis', 'mais-sec-system']);

  // O link do Actual (saído da topbar) fecha a seção Sistema no telefone.
  const sistema = html.match(/<section class="mais-group" aria-labelledby="mais-sec-system">[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(sistema, /id="mais-actual"[^>]*target="_blank"[^>]*rel="noopener"/,
    'página Mais sem o link do Actual na seção Sistema');
});

test('cada área da sidebar tem descrição, e a dica do item a mostra junto do rótulo', () => {
  const { NAV } = require('../daemon/chrome.js');
  const html = renderChrome({ ...PAGES.dashboard, pageKey: 'dashboard', content: '' });
  const sidebar = html.match(/<aside class="db-sidebar">[\s\S]*?<\/aside>/)?.[0] || '';
  for (const n of NAV.filter(item => item.section)) {
    assert.ok(n.desc && n.desc.trim().length > 0, `${n.key} sem descrição`);
    // Recolhida, a sidebar só mostra o ícone: a dica precisa do rótulo; aberta,
    // repetir só o rótulo não dizia nada.
    const item = sidebar.match(new RegExp(`<a href="${n.href}" class="sb-item[^"]*"[^>]*>`))?.[0] || '';
    assert.match(item, new RegExp(`title="${n.label} — ${n.desc}"`), `${n.key}: dica sem rótulo e descrição`);
  }
});

test('sidebar distingue Automação por workflow e Configuração por ajustes', () => {
  const html = renderChrome({ ...PAGES.dashboard, pageKey: 'dashboard', content: '' });
  const automacao = html.match(/<a href="\/automacao"[\s\S]*?<\/a>/)?.[0] || '';
  const configuracao = html.match(/<a href="\/configuracao"[\s\S]*?<\/a>/)?.[0] || '';

  assert.match(automacao, /href="#nav-workflow"/);
  assert.doesNotMatch(automacao, /href="#nav-rules"/);
  assert.match(configuracao, /href="#nav-rules"/);
});

test('scripts de Automação carregam modelo e página antes de router.js', () => {
  const html = renderChrome({ ...PAGES.automacao, pageKey: 'automacao', content: '' });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(match => match[1]);
  const model = scripts.indexOf('/static/import-rules-model.js');
  const page = scripts.indexOf('/static/import-rules.js');
  const router = scripts.indexOf('/static/lib/router.js');
  assert.ok(model >= 0 && model < page && page < router);
  assert.equal(scripts.filter(src => src === '/static/import-rules-model.js').length, 1);
  assert.equal(scripts.filter(src => src === '/static/import-rules.js').length, 1);
});

test('buildScripts: dashboard.js está presente em página não-dashboard (contas)', () => {
  const html = renderChrome({
    pageKey: 'contas', title: 'T',
    scripts: PAGES.contas.scripts, content: '',
  });
  assert.ok(html.includes('/static/dashboard.js'), 'dashboard.js must load on contas page');
});

test('buildScripts: dashboard.js não duplicado na página dashboard', () => {
  const html = renderChrome({
    pageKey: 'dashboard', title: 'T',
    scripts: PAGES.dashboard.scripts, content: '',
  });
  const count = (html.match(/\/static\/dashboard\.js/g) || []).length;
  assert.equal(count, 1, 'dashboard.js must appear exactly once');
});

test('buildScripts: dashboard-model.js carrega antes de dashboard.js', () => {
  const html = renderChrome({
    pageKey: 'dashboard', title: 'T',
    scripts: PAGES.dashboard.scripts, content: '',
  });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  const modelIndex = scripts.indexOf('/static/dashboard-model.js');
  const dashboardIndex = scripts.indexOf('/static/dashboard.js');
  assert.notEqual(modelIndex, -1, 'dashboard-model.js must be emitted');
  assert.ok(modelIndex < dashboardIndex, 'dashboard-model.js must load before dashboard.js');
});

test('buildScripts: contas-model.js carrega antes de contas.js', () => {
  const html = renderChrome({
    pageKey: 'contas', title: 'T',
    scripts: PAGES.contas.scripts, content: '',
  });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  const modelIndex = scripts.indexOf('/static/contas-model.js');
  const contasIndex = scripts.indexOf('/static/contas.js');
  assert.notEqual(modelIndex, -1, 'contas-model.js must be emitted');
  assert.ok(modelIndex < contasIndex, 'contas-model.js must load before contas.js');
});

test('buildScripts: transacoes-model.js carrega antes dos consumidores de transações', () => {
  const html = renderChrome({
    pageKey: 'transacoes', title: 'T',
    scripts: PAGES.transacoes.scripts, content: '',
  });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  const modelIndex = scripts.indexOf('/static/transacoes-model.js');
  assert.notEqual(modelIndex, -1, 'transacoes-model.js must be emitted');
  for (const consumer of ['/static/contas.js', '/static/transacoes.js', '/static/dashboard.js']) {
    assert.ok(modelIndex < scripts.indexOf(consumer), `transacoes-model.js must load before ${consumer}`);
  }
});

test('buildScripts: plano-model.js carrega antes de plano.js', () => {
  const html = renderChrome({
    pageKey: 'plano', title: 'Plano Consciente',
    scripts: PAGES.plano.scripts, content: '',
  });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  assert.ok(scripts.indexOf('/static/plano-model.js') < scripts.indexOf('/static/plano.js'));
});

test('buildScripts: relatorios-model.js carrega antes de relatorios.js', () => {
  const html = renderChrome({
    pageKey: 'relatorios', title: 'Relatórios',
    scripts: PAGES.relatorios.scripts, content: '',
  });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  assert.ok(scripts.indexOf('/static/relatorios-model.js') < scripts.indexOf('/static/relatorios.js'));
  assert.ok(scripts.indexOf('/static/tags-model.js') < scripts.indexOf('/static/tags.js'));
});

test('topbar usa h1 semântico para o título da página', () => {
  const html = renderChrome({
    pageKey: 'plano', title: 'Plano Consciente', scripts: [], content: '',
  });
  assert.match(html, /<h1 class="db-page-title">Plano Consciente<\/h1>/);
  assert.doesNotMatch(html, /<span class="db-page-title">/);
});

test('buildScripts: every emitted <script src> has a matching daemon/http.js _STATIC_MAP entry', () => {
  // Regression guard: chrome.js's script list and http.js's _STATIC_MAP are
  // two hand-maintained lists that must stay in sync — a script referenced
  // by one but missing from the other 404s in production (caught once for
  // lib/confirm.js, Fase 5.6).
  const { _STATIC_MAP } = require('../daemon/http.js');
  const html = renderChrome({
    pageKey: 'dashboard', title: 'T', scripts: [], content: '',
  });
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map(m => m[1]);
  for (const src of scripts) {
    const name = src.replace(/^\/static\//, '');
    assert.ok(name in _STATIC_MAP, `${src} has no _STATIC_MAP entry in daemon/http.js`);
  }
});

test('renderChrome com bare:true omite a moldura e mantém toast/sync-bar', () => {
  const html = renderChrome({ ...PAGES.setup, pageKey: 'setup', content: '<p>wizard</p>' });
  assert.ok(html.includes('<body class="bare-body">'), 'bare não aplicou o body próprio');
  assert.equal(html.match(/<body /g).length, 1, 'mais de um <body> — a classe seria descartada pelo parser');
  assert.ok(html.includes('<div id="toast"'), 'toast sumiu (app.js lê #toast no load)');
  assert.ok(html.includes('<div id="sync-bar"'), 'sync-bar sumiu (app.js lê #sync-bar no load)');
  assert.ok(html.includes('<p>wizard</p>'));
  assert.equal(html.includes('db-sidebar'), false, 'sidebar presente na página bare');
  assert.equal(html.includes('<div class="db-topbar'), false, 'topbar presente na página bare');
  assert.equal(html.includes('mobile-tabbar'), false, 'tabbar presente na página bare');
});

test('renderChrome com bare:true carrega só as dependências do assistente', () => {
  const html = renderChrome({ ...PAGES.setup, pageKey: 'setup', content: '<p>wizard</p>' });
  const scripts = [...html.matchAll(/<script src="\/static\/([^"]+\.js)"/g)].map(m => m[1]);
  assert.deepEqual(scripts.filter(name => name !== 'boot.js'), [
    'i18next.min.js', 'i18n-shared.js', 'locale-resources.js',
    'lib/cache.js', 'lib/http.js', 'lib/confirm.js', 'lib/dialog.js',
    'text.js', 'format-shared.js', 'locale.js', 'installments-text.js', 'tooltip-blocks.js',
    'transacoes-model.js', 'bank-logos-shared.js', 'components.js', 'app.js', 'lib/page.js',
    'configuracao-model.js', 'setup-model.js', 'setup.js', 'lib/router.js',
  ]);
});

test('renderChrome com bare:true carrega o catálogo TARS como a página com moldura', () => {
  // O boot compara o modo do shell com /api/diagnostics; se a página bare não
  // carrega o asset TARS, a comparação diverge e o setup entra em laço.
  const html = renderChrome({
    ...PAGES.setup, pageKey: 'setup', content: '<p>wizard</p>',
    context: createLocaleContext('pt-BR', 'tars'),
  });
  assert.match(html, /src="\/static\/locale-tars-resources\.js"/);
});

test('render404 não duplica a tag <body>', () => {
  // Mesmo bug que a página bare tinha: buildHead já abre o <body>, e um segundo
  // <body> cru faz o parser descartar a classe do primeiro.
  const html = render404();
  assert.equal((html.match(/<body /g) || []).length, 1, 'mais de um <body> na página 404');
  assert.ok(html.includes('Página não encontrada.'), 'conteúdo da 404 sumiu');
});

test('iOS 27: faixa fixa pintada no topo do app instalado, no shell e no login', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const css = fs.readFileSync(path.join(root, 'web/app.css'), 'utf8');
  const login = fs.readFileSync(path.join(root, 'web/login.html'), 'utf8');
  const strip = '<div class="ios-status-strip" aria-hidden="true"></div>';
  assert.ok(_buildHead('T').endsWith(strip), 'shell sem a faixa logo após o <body>');
  assert.ok(login.includes(strip), 'login sem a faixa');
  const rule = css.match(/@media \(display-mode: standalone\) \{\s*\.ios-status-strip\s*\{([^}]*)\}/)?.[1] || '';
  // Critérios medidos no iPhone: fixo, a ≤4px do topo, ≥6px de altura, ≥80% da largura.
  assert.match(rule, /position:\s*fixed/);
  assert.match(rule, /inset:\s*0 0 auto/);
  const height = Number(rule.match(/height:\s*(\d+)px/)?.[1]);
  assert.ok(height >= 6, `altura ${height}px abaixo de 6px`);
  assert.match(rule, /background-color:\s*var\(--bg\)/);
  assert.match(rule, /pointer-events:\s*none/);
  assert.match(css, /\.ios-status-strip\s*\{\s*display:\s*none;?\s*\}/, 'fora do app instalado a faixa não existe');
});
