// @ts-check
'use strict';
const { createFakeServer } = require('../tools/screenshots/generate');
const chrome = require('../daemon/chrome');
const { _bustStaticUrls } = require('../daemon/http');
const { createLocaleContext } = require('../lib/i18n');

const source = '<section class="db-scroll"><div class="phead">'
  + '<h1 class="phead-title">{{navigation:pages.dashboard}}</h1><div id="shared-nav-mount" class="month-group"></div></div>'
  + '<div id="shared-rows" class="card upc-card"></div><div id="shared-summary"></div>'
  + '<div class="card"><span id="shared-money" class="phead-val" style="display:block;width:180px;font-size:24px;white-space:nowrap;overflow:hidden"></span></div>'
  + '<div id="shared-groups"><button class="btn" id="shared-expand">{{actions.expandAll}}</button>'
  + '<div class="shared-group"><button class="btn shared-toggle" aria-expanded="false">{{account.name}}</button></div></div>'
  + '<div id="shared-loading" hidden>{{states.loading}}</div><div id="shared-error" hidden></div><div id="shared-content" hidden></div>'
  + '<button class="btn" id="shared-failure">{{actions.retry}}</button></section>';

// Apenas a composição da fixture é sintética: shell, scripts, widgets,
// formatadores, loader e cache são os mesmos que as páginas usam.
function sharedController() {
  const w = /** @type {any} */ (window);
  w.Pages.setup = { init(root) {
    const ctx = w.Locale;
    w.sharedRange = null;
    w.sharedMonth = '2026-09';
    const nav = w.mountMonthNav(root.querySelector('#shared-nav-mount'), { month: w.sharedMonth,
      onMonth: month => { w.sharedMonth = month; nav.render(month); },
      range: { value: () => w.sharedRange, onApply: range => { w.sharedRange = range; }, onClear: () => { w.sharedRange = null; } } });
    nav.render(w.sharedMonth);
    root.querySelector('#shared-rows').innerHTML = w.ActualUI.txnRowHtml({ date: '2099-12-31', amount: -123456,
      transferAccount: 'Outra <Conta> & Família', accountName: 'Conta <Banco> & Família' }, { showAccount: true });
    root.querySelector('#shared-summary').innerHTML = w.ActualUI.chartSummary(ctx.t('account.name'), [{ label: 'Dados <próprios>', value: null }]);
    root.querySelector('#shared-money').textContent = fmtSigned(-1190000000);
    w.fitMoney(root);
    w.initCollapsibles(root.querySelector('#shared-groups'), { toggles: [{ header: '.shared-toggle', container: '.shared-group' }],
      expandAll: { button: '#shared-expand', container: '.shared-group' } });
    const loader = w.createPageLoader({ loading: () => root.querySelector('#shared-loading'),
      error: () => root.querySelector('#shared-error'), content: () => root.querySelector('#shared-content') });
    const load = () => loader.load('/api/shared-error', { onData: () => {}, retry: load });
    root.querySelector('#shared-failure').onclick = load;
    w.sharedLoader = loader;
  }, teardown() {} };
}

function createLocalizationSharedServer() {
  const server = createFakeServer();
  const fallback = server.listeners('request')[0];
  server.removeAllListeners('request');
  const state = { locale: 'en', offline: false };
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (state.offline) { req.socket.destroy(); return; }
    if (url.pathname === '/api/bootstrap' || url.pathname === '/api/diagnostics') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, localization: { locale: state.locale, firstAccess: false } }));
    } else if (url.pathname === '/api/month-range') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, min: '2025-01', max: '2026-10' }));
    } else if (url.pathname === '/api/shared-error') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: 'provider <detail> & value' }));
    } else if (url.pathname === '/static/setup.js') {
      res.setHeader('Content-Type', 'application/javascript');
      res.end('(' + sharedController.toString() + ')();');
    } else if (url.pathname === '/setup') {
      res.setHeader('Content-Type', 'text/html');
      res.end(_bustStaticUrls(chrome.renderChrome({ ...chrome.PAGES.setup, bare: false, pageKey: 'setup',
        content: source, context: createLocaleContext(state.locale) }), 'shared-i18n-fixture')
        .replace('__APP_VERSION__', require('../package.json').version));
    } else fallback(req, res);
  });
  return { server, state };
}
module.exports = { createLocalizationSharedServer };
