// @ts-check
'use strict';

const fs   = require('fs');
const path = require('path');
const { IOS_SPLASH } = require('../web/icons/splash-devices.js');
const { createLocaleContext } = require('../lib/i18n.js');

const WEB_DIR = path.join(__dirname, '..', 'web');

/** @typedef {'Dia a dia'|'Planejamento'|'Análise'|'Sistema'} NavSection */
/** @typedef {{ key:string, href:string, label:string, tabbarLabel?:string, desc?:string, section?:NavSection, mtab:boolean, mtabOnly?:boolean, icon:string }} NavItem */

/** @param {string} value */
const escapeAttr = value => String(value)
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

/** Wrapper <svg> que referencia um símbolo do sprite. @param {string} id @param {number} size */
const useIcon = (id, size) => `<svg width="${size}" height="${size}" fill="none" aria-hidden="true"><use href="#${id}"/></svg>`;

/**
 * Ordem dos grupos da sidebar: hoje → o que vem → o que passou → sistema.
 * A tabbar mobile (`mtab:true`) não é mais um espelho do NAV inteiro: são as
 * quatro abas diretas + a aba Mais, na ordem em que aparecem aqui. Itens sem
 * `section` (aba Mais) não entram na sidebar — no desktop ela é redundante.
 * `desc` é a descrição única de cada área: dica do item na sidebar e linha de
 * apoio na página Mais, que nasce do NAV (buildMaisNav) em vez de copiá-lo.
 * @type {NavSection[]}
 */
const NAV_SECTIONS = ['Dia a dia', 'Planejamento', 'Análise', 'Sistema'];
const SECTION_KEYS = { 'Dia a dia': 'daily', Planejamento: 'planning', 'Análise': 'analysis', Sistema: 'system' };

/** @param {NavItem} item @param {ReturnType<typeof createLocaleContext>} context */
function navLabel(item, context) {
  return context.t(navLabelKey(item));
}

function navLabelKey(item) {
  return 'navigation:' + (item.key === 'automacao' ? 'labels.' : 'pages.') + item.key;
}

/** @type {NavItem[]} */
const NAV = [
  {
    // Um nome só desde 09/10/2026: "Dashboard" também no tabbar. O rótulo curto
    // "Início" era outro nome para a mesma página — "Plano" encurta "Plano
    // Consciente", "Início" não encurtava nada —, e "Dashboard" cabe na aba.
    key: 'dashboard', href: '/', label: 'Dashboard', section: 'Dia a dia', mtab: true, icon: 'nav-dashboard',
    desc: 'A folga diária, o fluxo e o calendário do mês',
  },
  {
    key: 'contas', href: '/contas', label: 'Contas', section: 'Dia a dia', mtab: true, icon: 'nav-contas',
    desc: 'Saldos, faturas, limites, dívidas e investimentos',
  },
  {
    key: 'transacoes', href: '/transacoes', label: 'Transações', section: 'Dia a dia', mtab: true, icon: 'nav-transacoes',
    desc: 'O extrato do mês e o que falta categorizar',
  },
  {
    // Dia a dia desde 03/10/2026 (avaliação do sidebar): a revisão de propostas
    // é continuação da conferência dos lançamentos — colada em Transações, não
    // em Sistema. Sidebar e página Mais; o tabbar mobile não tem aba própria.
    key: 'automacao', href: '/automacao', label: 'Automação', section: 'Dia a dia', mtab: false, icon: 'nav-workflow',
    desc: 'Propostas de regra, conflitos e integridade das importações',
  },
  {
    // Holerite é assunto próprio (página /holerite): salário, descontos e o
    // histórico de importações. Fecha o Dia a dia (é a leitura da renda que
    // entra em Contas); sem aba no telefone — entra pela página Mais e pelo
    // aviso de saldo nas dívidas de Contas.
    key: 'holerite', href: '/holerite', label: 'Holerite', section: 'Dia a dia', mtab: false, icon: 'nav-holerite',
    desc: 'Salário, descontos e histórico dos holerites',
  },
  {
    // Fusão de Categorias + Plano de Gastos (CSP) — "Plano Consciente" no
    // sidebar/título; label curto "Plano" no tabbar mobile (labels ≤10 chars).
    key: 'plano', href: '/plano', label: 'Plano Consciente', tabbarLabel: 'Plano', section: 'Planejamento', mtab: true, icon: 'nav-plano',
    desc: 'Os quatro pilares contra seus tetos e alvos',
  },
  {
    // Agendamentos (08/10/2026): o conhecido vem antes do estimado — a Projeção
    // parte dele. Sem aba própria no telefone: entra pela página Mais e pelo
    // "Ver todos" do card Agendamentos do Dashboard.
    key: 'agendamentos', href: '/agendamentos', label: 'Agendamentos', section: 'Planejamento', mtab: false, icon: 'nav-agendamentos',
    desc: 'Tudo o que está agendado no Actual e quanto custa por mês',
  },
  {
    // Sem aba própria desde 03/10/2026: a barra inferior tem 5 abas e a
    // Projeção vive na página Mais (sidebar no desktop, Mais no mobile).
    // A descrição diz meses (a manchete é "em N meses") e as duas bases do
    // seletor da página: Orçado, o padrão quando o orçamento cobre a janela, e
    // Projetado (agendamento + mediana histórica das categorias sem agendamento).
    key: 'forecast', href: '/forecast', label: 'Projeção', section: 'Planejamento', mtab: false, icon: 'nav-forecast',
    desc: 'O caixa dos próximos meses, pelo orçado ou pelo projetado',
  },
  {
    key: 'relatorios', href: '/relatorios', label: 'Relatórios', section: 'Análise', mtab: false, icon: 'nav-relatorios',
    desc: 'Os meses fechados, mês a mês',
  },
  {
    // Tags é o catálogo das hashtags das notas e o custo líquido de cada uma;
    // fica em Análise, ao lado de Relatórios. Sem aba própria no telefone.
    key: 'tags', href: '/tags', label: 'Tags', section: 'Análise', mtab: false, icon: 'nav-tags',
    desc: 'As hashtags das notas, com o custo líquido e o cadastro',
  },
  {
    // Sem aba própria: acessível pela sidebar e por Mais no mobile.
    key: 'insights', href: '/insights', label: 'Insights', section: 'Análise', mtab: false, icon: 'nav-insights',
    desc: 'Compras fora do padrão, Pagamentos recorrentes e o custo do dinheiro',
  },
  {
    key: 'mercado', href: '/mercado', label: 'Mercado', section: 'Análise', mtab: false, icon: 'nav-mercado',
    desc: 'Indicadores do Brasil, ao lado do dado que eles afetam',
  },
  {
    // A descrição nomeia as três abas da página, não "Contas": a página Contas
    // é outra área.
    key: 'configuracao', href: '/configuracao', label: 'Configuração', section: 'Sistema', mtab: false, icon: 'nav-rules',
    desc: 'Meu dinheiro, notificações e conexões',
  },
  {
    // "Sobre" reaproveita o ícone de informação (mesmo conceito/forma).
    key: 'sobre', href: '/sobre', label: 'Sobre', section: 'Sistema', mtab: false, icon: 'icon-info',
    desc: 'Estado do serviço, e-mails saídos e detalhes técnicos',
  },
  {
    // Aba Mais (mtabOnly): a 5ª aba da barra inferior abre a página /mais com
    // os destinos que não têm aba própria. Sem `section` — a sidebar do
    // desktop já lista tudo, e a página Mais é redundante lá.
    key: 'mais', href: '/mais', label: 'Mais', mtab: true, mtabOnly: true, icon: 'nav-mais',
  },
];

/** @type {Record<string, { title:string, pageTitle:string|null, syncTag:boolean, scripts:string[], bare?:boolean }>} */
const PAGES = {
  dashboard:  { title: 'Actual+ — Dashboard',    pageTitle: 'Dashboard',    syncTag: true,  scripts: []                        },
  contas:     { title: 'Actual+ — Contas',       pageTitle: 'Contas',       syncTag: false, scripts: []                        },
  transacoes: { title: 'Actual+ — Transações',   pageTitle: 'Transações',   syncTag: false, scripts: []                        },
  plano:      { title: 'Actual+ — Plano Consciente', pageTitle: 'Plano Consciente', syncTag: false, scripts: []            },
  relatorios: { title: 'Actual+ — Relatórios',   pageTitle: 'Relatórios',   syncTag: false, scripts: []                        },
  tags:       { title: 'Actual+ — Tags',         pageTitle: 'Tags',         syncTag: false, scripts: []                        },
  insights:   { title: 'Actual+ — Insights',     pageTitle: 'Insights',     syncTag: false, scripts: []                        },
  mercado:    { title: 'Actual+ — Mercado',      pageTitle: 'Mercado',      syncTag: false, scripts: []                        },
  agendamentos: { title: 'Actual+ — Agendamentos', pageTitle: 'Agendamentos', syncTag: false, scripts: []              },
  holerite:   { title: 'Actual+ — Holerite',    pageTitle: 'Holerite',    syncTag: false, scripts: []                        },
  forecast:   { title: 'Actual+ — Projeção',    pageTitle: 'Projeção',    syncTag: false, scripts: []                        },
  automacao:  { title: 'Actual+ — Automação de importação', pageTitle: 'Automação de importação', syncTag: false, scripts: [] },
  sobre:      { title: 'Actual+ — Sobre',        pageTitle: 'Sobre', syncTag: false, scripts: []                        },
  mais:       { title: 'Actual+ — Mais',        pageTitle: 'Mais',  syncTag: false, scripts: []                        },
  configuracao: { title: 'Actual+ — Configuração', pageTitle: 'Configuração', syncTag: false, scripts: []                 },
  setup: { title: 'Actual+ — Configuração inicial', pageTitle: null, syncTag: false, scripts: [], bare: true },
};

/**
 * Tags <link rel="apple-touch-startup-image"> por dispositivo iOS.
 * Fonte única: web/icons/splash-devices.js. Usado no shell (buildHead) e
 * injetado no login.html servido (placeholder <!--IOS_SPLASH-->).
 * @returns {string}
 */
function buildSplashLinks() {
  return IOS_SPLASH.map(d =>
    `<link rel="apple-touch-startup-image" ` +
    `media="(device-width: ${d.width}px) and (device-height: ${d.height}px) and ` +
    `(-webkit-device-pixel-ratio: ${d.ratio}) and (orientation: portrait)" ` +
    `href="/static/icons/splash-${d.name}.png">`
  ).join('\n');
}

/**
 * @param {string} title
 * @param {string} [bodyClass]
 * @returns {string}
 */
function buildHead(title, bodyClass = 'db-body', context = createLocaleContext('pt-BR')) {
  return `<!DOCTYPE html>
<html lang="${context.locale}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="theme-color" content="#0f1420">
<meta name="description" data-locale-content="navigation:description" content="${escapeAttr(context.t('navigation:description'))}">
<link rel="icon" href="/static/icons/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/static/icons/icon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/static/icons/icon-180.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Actual+">
<link rel="manifest" href="/static/manifest.json?locale=${context.locale}">
${buildSplashLinks()}
<title>${escapeAttr(title)}</title>
<meta name="app-version" content="__APP_VERSION__">
<meta name="app-build" content="__APP_BUILD__">
<script src="/static/boot.js"></script>
<link rel="preload" href="/static/fonts/plus-jakarta-sans-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/static/fonts/plus-jakarta-sans-600.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/static/fonts/plus-jakarta-sans-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/app.css">
<link rel="stylesheet" href="/static/pergunte.css">
</head>
<body class="${bodyClass}"><div class="ios-status-strip" aria-hidden="true"></div>`;
}

/**
 * @param {string} pageKey
 * @param {string} actualBudgetUrl destino do link do Actual no rodapé
 * @param {ReturnType<typeof createLocaleContext>} context
 * @returns {string}
 */
function buildSidebar(pageKey, actualBudgetUrl, context) {

  /** @param {NavItem} n */
  const navItem = n => {
    // aria-current="page" no item ativo, igual à tabbar e ao router: uma carga
    // completa ficava sem a marca que a navegação SPA escrevia depois.
    const active = n.key === pageKey;
    const cls = active ? ' active' : '';
    const aria = active ? ' aria-current="page"' : '';
    return `    <a href="${n.href}" class="sb-item${cls}"${aria} title="${escapeAttr(context.t('navigation:navTitles.' + n.key))}" data-locale-title="navigation:navTitles.${n.key}">
      <span class="sb-icon">
        ${useIcon(n.icon, 15)}
      </span>
      <span class="sb-label" data-locale-text="${navLabelKey(n)}">${escapeAttr(navLabel(n, context))}</span>
    </a>`;
  };

  return `
<!-- ── SIDEBAR ──────────────────────────────────────────────────────────── -->
<aside class="db-sidebar">
  <div class="sb-logo">
    <img class="sb-logomark" src="/static/icons/logomark.svg" alt="" aria-hidden="true" width="34" height="34">
    <div class="sb-logo-text">
      <img class="sb-logo-wm" src="/static/icons/logo.svg" alt="Actual+" width="84" height="18">
    </div>
  </div>

  <nav class="sb-nav">
${NAV_SECTIONS.map(sec => `    <div class="sb-group">
    <div class="sb-sec" data-locale-text="navigation:sections.${SECTION_KEYS[sec]}">${escapeAttr(context.t('navigation:sections.' + SECTION_KEYS[sec]))}</div>
${NAV.filter(n => n.section === sec).map(navItem).join('\n')}
    </div>`).join('\n')}
  </nav>

  <div class="sb-foot">
    ${actualBudgetUrl ? `<a id="btn-actual" href="${escapeAttr(actualBudgetUrl)}" class="sb-actual" data-locale-title="navigation:openActual" title="${escapeAttr(context.t('navigation:openActual'))}" data-locale-aria-label="navigation:openActual" aria-label="${escapeAttr(context.t('navigation:openActual'))}" target="_blank" rel="noopener">
      <span class="sb-icon">
        <svg width="15" height="15" viewBox="0 0 15 15" fill="none" aria-hidden="true">
          <path d="M9 2h4v4M7.5 7.5 13 2M6 3H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
      <span class="sb-label" data-locale-text="navigation:openActual">${escapeAttr(context.t('navigation:openActual'))}</span>
    </a>` : ''}
  </div>
</aside>
<button type="button" id="btn-sidebar-toggle" class="btn sb-handle" data-locale-title="navigation:collapseSidebar" title="${escapeAttr(context.t('navigation:collapseSidebar'))}" data-locale-aria-label="navigation:collapseSidebar" aria-label="${escapeAttr(context.t('navigation:collapseSidebar'))}">
  <svg width="14" height="14" viewBox="0 0 15 15" fill="none" aria-hidden="true">
    <path d="M9 3L4 7.5 9 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
</button>`;
}

/** @returns {string} */
function buildMainOpen() {
  return `
<!-- ── MAIN ──────────────────────────────────────────────────────────────── -->
<main class="db-main">

  <!-- topbar -->`;
}

/**
 * @param {string|null|undefined} pageTitle
 * @param {boolean} syncTag
 * @param {ReturnType<typeof createLocaleContext>} context
 * @returns {string}
 */
function buildTopbar(pageTitle, syncTag, context) {
  const pageTitleHtml = pageTitle
    ? `\n    <h1 class="db-page-title">${escapeAttr(pageTitle)}</h1>`
    : '';

  return `
  <div class="db-topbar glass--bar">
    <a href="/sobre" class="tb-brand" data-locale-aria-label="navigation:about" aria-label="${escapeAttr(context.t('navigation:about'))}"><img class="tb-brand-wm" src="/static/icons/logo.svg" alt="" aria-hidden="true" width="84" height="18"></a>${pageTitleHtml}
    <div class="tb-right">
      <div class="popover-anchor alerts-anchor" id="alerts-anchor">
        <button type="button" id="btn-alerts" class="btn tb-icon-btn" aria-expanded="false" aria-controls="alerts-panel" aria-haspopup="dialog" data-locale-aria-label="navigation:alerts.bell" aria-label="${escapeAttr(context.t('navigation:alerts.bell'))}">
          <svg width="15" height="15" viewBox="0 0 15 15" fill="none" aria-hidden="true"><path d="M3.5 10.5V7a4 4 0 0 1 8 0v3.5l1 1.5h-10l1-1.5ZM6 13.2a1.6 1.6 0 0 0 3 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span class="alerts-badge num" id="alerts-badge" hidden></span>
        </button>
        <div class="alerts-scrim" id="alerts-scrim" aria-hidden="true"></div>
        <section id="alerts-panel" class="alerts-panel" role="dialog" aria-modal="false" data-locale-aria-label="navigation:alerts.bell" aria-label="${escapeAttr(context.t('navigation:alerts.bell'))}" tabindex="-1"></section>
      </div>
      <button type="button" id="btn-privacy" class="btn tb-icon-btn" data-locale-title="navigation:hideValues" title="${escapeAttr(context.t('navigation:hideValues'))}" data-locale-aria-label="navigation:hideValues" aria-label="${escapeAttr(context.t('navigation:hideValues'))}">
        <svg id="icon-eye" width="15" height="15" fill="none" aria-hidden="true"><use href="#icon-eye-open"/></svg>
        <svg id="icon-eye-off" width="15" height="15" fill="none" aria-hidden="true" hidden><use href="#icon-eye-closed"/></svg>
      </button>
      <button type="button" id="btn-update" class="btn tb-icon-btn" data-action="refresh-budget" data-locale-title="navigation:refreshBudget.tooltip" title="${escapeAttr(context.t('navigation:refreshBudget.tooltip'))}" data-locale-aria-label="navigation:refreshBudget.label" aria-label="${escapeAttr(context.t('navigation:refreshBudget.label'))}">
        <svg width="15" height="15" fill="none" aria-hidden="true"><use href="#icon-sync"/></svg>
      </button>
    </div>
  </div>`;
}

/** @returns {string} */
function buildMainClose() {
  return '\n</main>\n';
}

/**
 * A aba Mais representa uma SEÇÃO da navegação, não uma página exata: nas
 * páginas dela (Agendamentos, Projeção, Relatórios, Insights, Mercado, Automação,
 * Configuração, Sobre) a aba vai selecionada (`active`) com
 * `aria-current="true"` — nunca "page", que só vale na própria /mais e nas
 * quatro abas diretas. A semântica comunica seção e página, não só página.
 * @param {string} pageKey
 * @returns {string}
 */
function buildTabbar(pageKey, context) {
  const items = NAV.filter(n => n.mtab);
  const directKeys = new Set(items.filter(n => !n.mtabOnly).map(n => n.key));
  const inMaisSection = !directKeys.has(pageKey);

  const links = items.map(n => {
    const exact   = n.key === pageKey;
    const section = !!n.mtabOnly && inMaisSection;
    const cls     = exact || section ? ' active' : '';
    const aria    = exact
      ? ' aria-current="page"'
      : section ? ' aria-current="true"' : '';
    return `  <a href="${n.href}" class="mtab${cls}"${aria}>
    ${useIcon(n.icon, 18)}
    <span data-locale-text="${n.tabbarLabel ? 'navigation:tabs.' + n.key : navLabelKey(n)}">${escapeAttr(n.tabbarLabel ? context.t('navigation:tabs.' + n.key) : navLabel(n, context))}</span>
  </a>`;
  });

  return `
<!-- ── MOBILE BOTTOM TAB BAR ────────────────────────────────────────────── -->
<nav class="mobile-tabbar glass--bar" data-locale-aria-label="navigation:mainNavigation" aria-label="${escapeAttr(context.t('navigation:mainNavigation'))}">
${links.join('\n')}
</nav>`;
}

/** @param {string[]} scripts */
function scriptTags(scripts) {
  return '\n' + scripts.map(s => `<script src="${s}"></script>`).join('\n');
}

/** @param {boolean} tars catálogos de sobreposição só entram no modo ligado */
function localeScripts(tars) {
  return [
    '/static/i18next.min.js',
    '/static/i18n-shared.js',
    '/static/locale-resources.js',
    ...(tars ? ['/static/locale-tars-resources.js'] : []),
  ];
}

/**
 * Página standalone (assistente): só o que ele usa. As demais telas chegam
 * quando o app principal abre, numa carga completa.
 * @param {boolean} tars
 */
function buildBareScripts(tars) {
  return scriptTags([
    ...localeScripts(tars),
    '/static/lib/cache.js',
    '/static/lib/http.js',
    '/static/lib/confirm.js',
    '/static/lib/dialog.js',
    // components.js e app.js resolvem estes globais já no load.
    '/static/text.js',
    '/static/format-shared.js',
    '/static/locale.js',
    '/static/installments-text.js',
    '/static/tooltip-blocks.js',
    '/static/transacoes-model.js',
    '/static/bank-logos-shared.js',
    '/static/components.js',
    '/static/app.js',
    '/static/lib/page.js',
    '/static/configuracao-model.js',
    '/static/setup-model.js',
    '/static/setup.js',
    '/static/lib/router.js',
  ]);
}

/**
 * @param {string[]} list
 * @param {boolean} [tars]
 * @returns {string}
 */
function buildScripts(list, tars = false) {
  // dashboard.js is always loaded on every page so SPA nav to /dashboard
  // works regardless of which page the user started on.
  // router.js must come last: Pages registry must be populated before initRouter() runs.
  const scripts = [
    ...localeScripts(tars),
    '/static/lib/cache.js',
    // Antes das páginas: fetch com sessão vencida (401 → /login) e erro padronizado.
    '/static/lib/http.js',
    // Antes das páginas: toda escrita em /api avisa o sino (web/lib/alerts-refresh.js).
    '/static/lib/alerts-refresh.js',
    '/static/lib/confirm.js',
    '/static/lib/dialog.js',
    '/static/lib/statement-dialog.js',
    '/static/lib/schedule-skip.js',
    '/static/lib/schedule-pay.js',
    '/static/lib/schedule-occurrence.js',
    // Ordem obrigatória: app.js resolve `window.Fmt` e `window.ActualUI` já no
    // load (são `const`), e components.js resolve Fmt + TransacoesModel +
    // BankLogos no dele.
    // Fonte única primeiro, quem reexporta depois.
    '/static/text.js',
    '/static/format-shared.js',
    '/static/credit-tiers.js',
    '/static/locale.js',
    '/static/installments-text.js',
    '/static/tooltip-blocks.js',
    '/static/transacoes-model.js',
    '/static/bank-logos-shared.js',
    '/static/components.js',
    '/static/privacy.js',
    '/static/dobras.js',
    '/static/app.js',
    '/static/pergunte-model.js',
    '/static/pergunte.js',
    // telemetry.js depois de app.js: ouve o `app:server` e lê `serverReachable`.
    '/static/lib/telemetry.js',
    // page.js depois de app.js: usa mountMonthNav/initMonthSwipe/cachedFetch.
    '/static/lib/page.js',
    '/static/charts.js',
    '/static/contas-model.js',
    '/static/contas.js',
    '/static/transacoes.js',
    '/static/plano-model.js',
    '/static/plano.js',
    '/static/relatorios-model.js',
    '/static/relatorios.js',
    '/static/tags-model.js',
    '/static/tags.js',
    '/static/insights-model.js',
    '/static/insights.js',
    '/static/mercado-model.js',
    '/static/mercado.js',
    '/static/agendamentos-model.js',
    '/static/agendamentos.js',
    '/static/holerite-model.js',
    '/static/holerite.js',
    '/static/mais.js',
    '/static/sobre-model.js',
    '/static/sobre.js',
    // irpf-monthly.js antes do cenário: a folha converte bruto em líquido no navegador.
    '/static/irpf-monthly.js',
    // liquidez-model.js antes do consumidor: forecast.js lê window.LiquidezModel.
    '/static/liquidez-model.js',
    '/static/cenario-model.js',
    '/static/cenario-alternativas.js',
    '/static/cenario-comparacao-model.js',
    '/static/cenario-comparacao.js', '/static/cenario-exemplos.js',
    '/static/forecast-model.js',
    '/static/forecast-totais-model.js', '/static/forecast-ano-model.js',
    '/static/forecast-ano.js', '/static/forecast.js',
    '/static/mercado-livre-config-model.js',
    '/static/mercado-livre-config.js',
    '/static/amazon-config-model.js',
    '/static/amazon-config.js',
    '/static/compras-config.js',
    '/static/captura-config-model.js',
    '/static/captura-config.js',
    '/static/mcp-config-model.js',
    '/static/mcp-config.js',
    '/static/configuracao-model.js',
    '/static/configuracao.js',
    '/static/setup-model.js',
    '/static/setup.js',
    '/static/import-rules-model.js',
    '/static/payee-duplicates.js',
    '/static/import-rules.js',
    ...list,
    // dashboard-model.js antes dos dois consumidores: mes.js (Atenção) e
    // dashboard.js leem window.DashboardModel. mes.js antes de dashboard.js: o
    // Dashboard delega os blocos do mês a window.MesView.
    '/static/dashboard-model.js',
    // alertas.js lê window.DashboardModel; app.js o inicia no load da página.
    '/static/alertas.js',
    '/static/mes.js',
    '/static/dashboard.js',
    '/static/lib/router.js',
  ].filter((s, i, a) => a.indexOf(s) === i); // deduplicate
  return scriptTags(scripts);
}

// ── Sprite de ícones compartilhado (fonte única) ────────────────────────────
// Cada conceito = um único símbolo, referenciado via <use href="#id">. Usado
// pelo shell (buildFoot) e injetado também no login.html. Convenção de cor:
// stroke/fill = currentColor, então a cor vem do contexto via CSS.
//
// Linguagem de ícones (forma = significado):
//   chev-icon      = expandir/recolher
//   icon-warn      = acima do orçado / excedido / atenção
//   icon-alert     = imprevisto / sem orçamento
//   icon-transfer  = transferência entre contas
//   icon-cart/tag/person = revisões de Transações (compras, categoria, favorecido)
//   icon-info      = informação / tooltip (também o item de nav "Sobre")
//   icon-sync      = sincronização
//   nav-*          = ícones de navegação (sidebar + tabbar)
//   icon-eye-*     = alternância de privacidade (mostrar/ocultar)
//   star-icon      = conta favorita (contorno = não marcada, preenchida = marcada)
const ICON_SPRITE = `<svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true">
  <symbol id="chev-icon" viewBox="0 0 12 12">
    <path d="M4.5 3 7.5 6l-3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </symbol>
  <!-- Sem atributo fill: é a herança de \`fill\` (CSS em .acct-star) que decide
       contorno × preenchido, e presentation attribute venceria a herança. -->
  <symbol id="star-icon" viewBox="0 0 24 24">
    <path d="M12 3.6l2.58 5.23 5.77.84-4.17 4.07.98 5.75L12 16.77l-5.16 2.72.98-5.75L3.65 9.67l5.77-.84L12 3.6Z"
          stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-warn" viewBox="0 0 14 14">
    <path d="M7 2L12.5 12H1.5L7 2Z" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linejoin="round"/>
    <path d="M7 6v3M7 10.5v.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-alert" viewBox="0 0 14 14">
    <circle cx="7" cy="7" r="5.3" stroke="currentColor" stroke-width="1.5" fill="none"/>
    <path d="M3.3 3.3l7.4 7.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-transfer" viewBox="0 0 24 24">
    <g stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M7 3l-4 4 4 4"/><path d="M3 7h14"/><path d="M17 21l4-4-4-4"/><path d="M21 17H7"/>
    </g>
  </symbol>
  <symbol id="icon-cart" viewBox="0 0 16 16">
    <g stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M1.5 2.5h2l1.6 7.2h6.6l1.3-5H4.2"/><circle cx="6" cy="13" r="1"/><circle cx="11" cy="13" r="1"/>
    </g>
  </symbol>
  <symbol id="icon-tag" viewBox="0 0 16 16">
    <g stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M2 2.5h5.6l6.4 6.4-5 5-6.4-6.4V2.5Z"/><circle cx="5" cy="5.5" r=".6"/>
    </g>
  </symbol>
  <symbol id="icon-person" viewBox="0 0 16 16">
    <g stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <circle cx="8" cy="5.2" r="2.7"/><path d="M2.7 14c.4-2.8 2.6-4.3 5.3-4.3s4.9 1.5 5.3 4.3"/>
    </g>
  </symbol>
  <symbol id="icon-info" viewBox="0 0 15 15">
    <circle cx="7.5" cy="7.5" r="6" stroke="currentColor" stroke-width="1.4" fill="none"/>
    <path d="M7.5 6.5v5M7.5 4.5v.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-config" viewBox="0 0 15 15">
    <circle cx="7.5" cy="7.5" r="2.4" stroke="currentColor" stroke-width="1.4" fill="none"/>
    <path d="M7.5 1v1.8M7.5 12.2V14M14 7.5h-1.8M2.8 7.5H1M12.1 2.9l-1.3 1.3M4.2 10.8l-1.3 1.3M12.1 12.1l-1.3-1.3M4.2 4.2L2.9 2.9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/>
  </symbol>
  <symbol id="icon-sync" viewBox="0 0 15 15">
    <path d="M13 7.5A5.5 5.5 0 1 1 9.06 2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/>
    <path d="M9 1l.5 2.5L11 2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </symbol>
  <symbol id="nav-dashboard" viewBox="0 0 15 15">
    <rect x="1" y="1" width="5.5" height="5.5" rx="1.5" fill="currentColor"/>
    <rect x="8.5" y="1" width="5.5" height="5.5" rx="1.5" fill="currentColor" opacity=".5"/>
    <rect x="1" y="8.5" width="5.5" height="5.5" rx="1.5" fill="currentColor" opacity=".5"/>
    <rect x="8.5" y="8.5" width="5.5" height="5.5" rx="1.5" fill="currentColor" opacity=".5"/>
  </symbol>
  <symbol id="nav-contas" viewBox="0 0 15 15">
    <rect x="1" y="4" width="13" height="9" rx="1.5" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <path d="M1 7h13" stroke="currentColor" stroke-width="1.3"/>
    <path d="M9.5 10h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </symbol>
  <symbol id="nav-transacoes" viewBox="0 0 15 15">
    <path d="M4.5 2.5v10M4.5 12.5 2.2 10.2M4.5 12.5l2.3-2.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <path d="M10.5 12.5v-10M10.5 2.5 8.2 4.8M10.5 2.5l2.3 2.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </symbol>
  <symbol id="nav-relatorios" viewBox="0 0 15 15">
    <path d="M2 13.5V9.5M5.5 13.5V6M9 13.5V3M12.5 13.5V8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M1 13.5h13" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </symbol>
  <!-- Tags = a hashtag: dois traços cruzados, o sinal que a nota carrega. -->
  <symbol id="nav-tags" viewBox="0 0 15 15">
    <path d="M5.2 1.8 3.3 13.2M10 1.8 8.1 13.2M1.6 5.2h11.2M1 9.6h11.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </symbol>
  <symbol id="nav-plano" viewBox="0 0 15 15">
    <circle cx="7.5" cy="7.5" r="6" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <path d="m10 5-1.5 3.5-4 1.5 1.5-3.5L10 5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" fill="none"/>
  </symbol>
  <!-- Agendamentos = data que se repete: calendário (argolas no topo, que o
       separam do cartão de Contas) com uma seta de repetição aberta dentro do
       quadro, que não se confunde com o sincronizar da barra superior. -->
  <symbol id="nav-agendamentos" viewBox="0 0 15 15">
    <rect x="1.5" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <path d="M4.5 1.2v2.6M10.5 1.2v2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
    <path d="M10.1 9.1a2.6 2.6 0 1 1-1.05-2.42" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" fill="none"/>
    <path d="M9.2 5.55l.05 1.4-1.35.25" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </symbol>
  <!-- Vínculo de um lançamento com agendamento (Transações): o calendário sem a seta de
       repetição; o tique marca o que já foi pago. -->
  <symbol id="nav-sched-paid" viewBox="0 0 15 15">
    <rect x="1.5" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <path d="M4.5 1.2v2.6M10.5 1.2v2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
    <path d="M4.8 8.8l1.9 1.9 3.6-3.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </symbol>
  <symbol id="nav-sched-due" viewBox="0 0 15 15">
    <rect x="1.5" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <path d="M4.5 1.2v2.6M10.5 1.2v2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </symbol>
  <!-- Holerite = o documento de pagamento: linhas de rubrica (não
       é o cartão de Contas nem a seta de repetição de Agendamentos). -->
  <symbol id="nav-holerite" viewBox="0 0 15 15">
    <path d="M3.5 1.5h8v12l-2-1.2-2 1.2-2-1.2-2 1.2V1.5Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" fill="none"/>
    <path d="M5.5 4.5h4M5.5 7h4M5.5 9.5h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </symbol>
  <symbol id="nav-forecast" viewBox="0 0 15 15">
    <path d="M2 11.5L5.5 7l3 2.5 4.5-6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <path d="M10 5h3v3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </symbol>
  <symbol id="nav-insights" viewBox="0 0 15 15">
    <path d="M7.5 1.5a4 4 0 0 0-2.4 7.2c.32.26.52.64.57 1.04l.12.96h3.42l.12-.96c.05-.4.25-.78.57-1.04A4 4 0 0 0 7.5 1.5Z" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linejoin="round"/>
    <path d="M6 12.2h3M6.6 13.6h1.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </symbol>
  <!-- Mercado = indicadores oficiais: 8 das 10 leituras são percentuais
       (Selic, CDI, juros, poupança, IPCA, INPC, TR); o símbolo é a taxa. -->
  <symbol id="nav-mercado" viewBox="0 0 15 15">
    <circle cx="4.6" cy="4.6" r="1.9" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <circle cx="10.4" cy="10.4" r="1.9" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <path d="M11.4 3.6 3.6 11.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </symbol>
  <symbol id="nav-workflow" viewBox="0 0 15 15">
    <circle cx="3" cy="7.5" r="1.45" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <circle cx="12" cy="3" r="1.45" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <circle cx="12" cy="12" r="1.45" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <path d="M4.5 7.5h1.25C8.25 7.5 8.5 3 10.5 3M5.75 7.5C8.25 7.5 8.5 12 10.5 12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/>
  </symbol>
  <symbol id="nav-rules" viewBox="0 0 15 15">
    <path d="M3 2.5h9M3 7.5h9M3 12.5h9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
    <circle cx="5" cy="2.5" r="1.35" fill="var(--surface2, #111827)" stroke="currentColor" stroke-width="1.2"/>
    <circle cx="10" cy="7.5" r="1.35" fill="var(--surface2, #111827)" stroke="currentColor" stroke-width="1.2"/>
    <circle cx="6.5" cy="12.5" r="1.35" fill="var(--surface2, #111827)" stroke="currentColor" stroke-width="1.2"/>
  </symbol>
  <!-- Mais = os destinos além das quatro abas diretas: reticências, o convite
       para abrir o resto da navegação. -->
  <symbol id="nav-mais" viewBox="0 0 15 15">
    <circle cx="2.9" cy="7.5" r="1.5" fill="currentColor"/>
    <circle cx="7.5" cy="7.5" r="1.5" fill="currentColor"/>
    <circle cx="12.1" cy="7.5" r="1.5" fill="currentColor"/>
  </symbol>
  <symbol id="icon-eye-open" viewBox="0 0 15 15">
    <path d="M7.5 3C4.5 3 1.5 6 1.5 7.5S4.5 12 7.5 12 13.5 9 13.5 7.5 10.5 3 7.5 3Z" stroke="currentColor" stroke-width="1.3" fill="none"/>
    <circle cx="7.5" cy="7.5" r="1.75" stroke="currentColor" stroke-width="1.3" fill="none"/>
  </symbol>
  <symbol id="icon-eye-closed" viewBox="0 0 15 15">
    <path d="M2 2l11 11M7.5 3C5 3 2.5 5.5 1.5 7.5c.4.7 1 1.5 1.8 2.2M5.3 11.2C6 11.6 6.7 12 7.5 12c3 0 5.5-2.5 6-4.5a8 8 0 0 0-1.3-2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <path d="M5.8 5.8a2.5 2.5 0 0 0 3.4 3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/>
  </symbol>
</svg>`;

/** @returns {string} */
function buildFoot() {
  return `
<!-- SVG sprite for shared icons -->
${ICON_SPRITE}
</body>
</html>
`;
}

/** Páginas que hospedam integrações externas (desligadas na demonstração). */
const DEMO_UNAVAILABLE_PAGES = new Set(['configuracao']);

/**
 * Faixa da demonstração no topo de toda tela: discreta, uma linha, sem ação.
 * @param {ReturnType<typeof createLocaleContext>} context
 */
function buildDemoBanner(context) {
  const { escapeHtml } = require('../lib/localized-template.js');
  return `
  <div class="demo-banner" role="status">
    <span class="demo-dot" aria-hidden="true"></span>
    <span data-locale-text="demo:banner">${escapeHtml(context.t('demo:banner'))}</span>
  </div>`;
}

/**
 * Aviso curto onde ficariam as funções externas: no lugar do erro de uma chave
 * ausente, a explicação de que a demonstração não as tem.
 * @param {ReturnType<typeof createLocaleContext>} context
 */
function buildDemoNotice(context) {
  const { escapeHtml } = require('../lib/localized-template.js');
  return `
  <div class="demo-notice" role="note">
    <p class="demo-notice-title" data-locale-text="demo:noticeTitle">${escapeHtml(context.t('demo:noticeTitle'))}</p>
    <p class="demo-notice-body" data-locale-text="demo:noticeBody">${escapeHtml(context.t('demo:noticeBody'))}</p>
  </div>`;
}

/**
 * @param {{ pageKey:string, title:string, pageTitle?:string|null, syncTag?:boolean, bare?:boolean, scripts:string[], content:string, actualBudgetUrl?:string, context?:ReturnType<typeof createLocaleContext> }} o
 * @returns {string}
 */
function renderChrome(o) {
  const { pageKey, title, syncTag = false, bare = false, scripts, content, actualBudgetUrl = '#' } = o;
  const context = o.context || createLocaleContext('pt-BR');
  const { localizeTemplate, escapeHtml } = require('../lib/localized-template.js');
  // Fonte inerte e escapada: somente as chaves do repositório são traduzidas no bootstrap.
  const pageSource = content.includes('{{')
    ? '<template id="locale-page-source">' + escapeHtml(content) + '</template>' : '';
  const localizedContent = localizeTemplate(content, context) + pageSource;
  const rawPageTitle = o.pageTitle === undefined ? (PAGES[pageKey]?.pageTitle ?? null) : o.pageTitle;
  const pageTitle = rawPageTitle && rawPageTitle === PAGES[pageKey]?.pageTitle
    ? context.t('navigation:pages.' + pageKey) : rawPageTitle;
  const documentTitle = o.context && title === PAGES[pageKey]?.title
    ? 'Actual+ — ' + context.t('navigation:pages.' + pageKey) : title;

  // Página standalone (wizard de setup): sem sidebar/topbar/tabbar — o NAV
  // inteiro redirecionaria de volta ao próprio setup enquanto setupNeeded.
  // #toast e #sync-bar ficam: app.js lê os dois no load do módulo.
  if (bare) {
    return (
      buildHead(documentTitle, 'bare-body', context) +
      '\n  <div id="sync-bar" class="sync-bar" hidden></div>' +
      '\n  <div id="toast" class="toast" role="status" aria-live="polite" aria-atomic="true" hidden></div>' +
      '\n  <div id="page-content">' + localizedContent + '\n  </div>' +
      buildBareScripts(context.sarcasmo === 'tars') +
      buildFoot()
    );
  }

  const isDemo = require('../lib/demo.js').enabled();
  return (
    buildHead(documentTitle, 'db-body', context) +
    buildSidebar(pageKey, actualBudgetUrl, context) +
    buildMainOpen() +
    buildTopbar(pageTitle, syncTag, context) +
    (isDemo ? buildDemoBanner(context) : '') +
    '\n  <div id="sync-bar" class="sync-bar" hidden></div>' +
    '\n  <div id="toast" class="toast" role="status" aria-live="polite" aria-atomic="true" hidden></div>' +
    (isDemo && DEMO_UNAVAILABLE_PAGES.has(pageKey) ? buildDemoNotice(context) : '') +
    '\n  <div id="page-content">' + localizedContent + '\n  </div>' +
    buildMainClose() +
    buildTabbar(pageKey, context) +
    buildScripts(scripts, context.sarcasmo === 'tars') +
    buildFoot()
  );
}

/**
 * Navegação da página Mais: os destinos do NAV sem aba própria, nos grupos e na
 * ordem da sidebar, com a mesma descrição da dica dela. Gerada aqui para que a
 * página não seja uma segunda lista de rótulos, ícones e endereços.
 * @param {string} actualBudgetUrl destino do link do Actual na seção Sistema
 * @returns {string}
 */
function buildMaisNav(actualBudgetUrl = '#') {
  /** @param {string} sec */
  const slug = sec => SECTION_KEYS[sec];

  /** @param {NavItem} n */
  const link = n => `            <a href="${n.href}" class="mais-link">
              <span class="mais-ico">${useIcon(n.icon, 18)}</span>
              <span class="mais-txt">
                <span class="mais-lbl" data-locale-text="${navLabelKey(n)}">{{${navLabelKey(n)}}}</span>
                <span class="mais-sub" data-locale-text="navigation:descriptions.${n.key}">{{navigation:descriptions.${n.key}}}</span>
              </span>
            </a>`;

  // O link do Actual não é destino do NAV (sai para outro app), mas no telefone
  // a página Mais é o único lugar onde ele cabe: entra no fim da seção Sistema.
  const actualLink = actualBudgetUrl ? `            <a id="mais-actual" href="${escapeAttr(actualBudgetUrl)}" class="mais-link mais-link--actual" target="_blank" rel="noopener" data-locale-aria-label="navigation:openActual" aria-label="{{navigation:openActual}}">
              <span class="mais-ico"><svg width="18" height="18" viewBox="0 0 15 15" fill="none" aria-hidden="true">
                <path d="M9 2h4v4M7.5 7.5 13 2M6 3H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
              </svg></span>
              <span class="mais-txt">
                <span class="mais-lbl" data-locale-text="navigation:openActual">{{navigation:openActual}}</span>
                <span class="mais-sub" data-locale-text="navigation:openActualHint">{{navigation:openActualHint}}</span>
              </span>
            </a>` : '';

  const groups = NAV_SECTIONS
    .map(sec => ({ sec, items: NAV.filter(n => n.section === sec && !n.mtab) }))
    .filter(g => g.items.length);

  return `        <nav class="mais-nav" data-locale-aria-label="navigation:otherAreas" aria-label="{{navigation:otherAreas}}">
${groups.map(({ sec, items }) => `          <section class="mais-group" aria-labelledby="mais-sec-${slug(sec)}">
            <h2 class="sec-title" id="mais-sec-${slug(sec)}" data-locale-text="navigation:sections.${slug(sec)}">{{navigation:sections.${slug(sec)}}}</h2>
${items.map(link).join('\n')}${slug(sec) === 'system' ? '\n' + actualLink : ''}
          </section>`).join('\n\n')}
        </nav>`;
}

/**
 * @param {string} pageKey
 * @param {string} actualBudgetUrl destino do link do Actual na página Mais
 * @returns {string}
 */
function readContent(pageKey, actualBudgetUrl = '#') {
  const html = fs.readFileSync(path.join(WEB_DIR, 'partials', pageKey + '.html'), 'utf8');
  return pageKey === 'mais' ? html.replace('<!--MAIS_NAV-->', buildMaisNav(actualBudgetUrl)) : html;
}

/**
 * Página 404 com a marca — servida pelo catch-all de navegação do daemon
 * (rotas de API/assets continuam com o 404 curto).
 * @returns {string}
 */
function render404(context = createLocaleContext('pt-BR')) {
  return buildHead(context.t('navigation:notFoundTitle'), 'db-body', context) + `
<main style="min-height:100vh;display:grid;place-items:center;text-align:center;padding:24px">
  <div>
    <img src="/static/icons/logo.svg" alt="Actual+" width="140" height="30" style="margin-bottom:16px">

    <h1 style="font-size:var(--fs-3xl);font-weight:var(--fw-extrabold);letter-spacing:-.015em;margin:0 0 8px">${escapeAttr(context.t('navigation:notFoundHeading'))}</h1>
    <p style="color:var(--text2);margin:0 0 20px">${escapeAttr(context.t('navigation:notFoundBody'))}</p>
    <a href="/" style="color:var(--accent-h);text-decoration:none;border-bottom:1px solid var(--accent-bord);padding-bottom:2px">${escapeAttr(context.t('navigation:backDashboard'))}</a>
  </div>
</main>
</body>
</html>`;
}

module.exports = { renderChrome, readContent, render404, PAGES, NAV, ICON_SPRITE, buildSplashLinks, DEMO_UNAVAILABLE_PAGES, buildDemoBanner, buildDemoNotice, _buildHead: buildHead };
