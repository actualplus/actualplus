// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const chrome = require('../daemon/chrome.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');
const { _bustStaticUrls } = require('../daemon/http.js');

const TOKEN = 'offline-i18n-fixture';
const sources = {
  configuracao: '<section class="db-scroll"><h2>{{config:page.title}}</h2><p>{{config:search.placeholder}}</p><a href="/setup">{{navigation:pages.setup}}</a></section>',
  setup: '<section class="db-scroll"><h1>{{navigation:pages.setup}}</h1><p>{{language.label}}</p><a href="/configuracao">{{navigation:pages.configuracao}}</a></section>',
};

// Somente shell/router/cache reais estão sob teste aqui. Os controllers das
// páginas ficam no harness próprio de Configuração/setup, com GET/PUT reais.
function createLocalizationOfflineServer() {
  const server = createFakeServer();
  const fallback = server.listeners('request')[0];
  server.removeAllListeners('request');
  const state = { locale: 'pt-BR', firstAccess: false, offline: false, diagnosticsDelay: 0 };
  const requests = [];
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push(url.pathname + url.search);
    if (url.pathname === '/test/state') {
      const body = [];
      req.on('data', chunk => body.push(chunk));
      req.on('end', () => {
        Object.assign(state, JSON.parse(Buffer.concat(body).toString() || '{}'));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(state));
      });
      return;
    }
    if (state.offline) { req.socket.destroy(); return; }
    if (url.pathname === '/sw.js') {
      res.setHeader('Content-Type', 'application/javascript');
      res.end(fs.readFileSync(path.join(__dirname, '..', 'web', 'sw.js'), 'utf8').replace('__VERSION__', TOKEN));
      return;
    }
    if (url.pathname === '/api/bootstrap' || url.pathname === '/api/diagnostics') {
      res.setHeader('Content-Type', 'application/json');
      const payload = JSON.stringify({ ok: true, localization: { locale: state.locale, firstAccess: state.firstAccess } });
      setTimeout(() => res.end(payload), state.diagnosticsDelay);
      return;
    }
    if (url.pathname === '/static/configuracao.js' || url.pathname === '/static/setup.js') {
      const key = url.pathname.includes('configuracao') ? 'configuracao' : 'setup';
      res.setHeader('Content-Type', 'application/javascript');
      res.end(`window.Pages = window.Pages || {}; window.Pages.${key} = { init: function () {}, teardown: function () {} };`);
      return;
    }
    if (url.pathname === '/static/manifest.json') {
      const locale = url.searchParams.get('locale') === 'en' ? 'en' : 'pt-BR';
      const context = createLocaleContext(locale);
      const manifest = {
        ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'web', 'manifest.json'), 'utf8')),
        lang: locale, description: context.t('navigation:description'),
      };
      res.setHeader('Content-Type', 'application/manifest+json');
      res.end(JSON.stringify(manifest));
      return;
    }
    if (url.pathname === '/login' || url.pathname === '/primeira-senha') {
      const file = url.pathname.slice(1) + '.html';
      const context = createLocaleContext(state.locale);
      const html = localizeTemplate(fs.readFileSync(path.join(__dirname, '..', 'web', file), 'utf8'), context)
        .replace('<!--ICON_SPRITE-->', chrome.ICON_SPRITE)
        .replace('<!--FIRST_ACCESS-->', '')
        .replace(/<!--IOS_SPLASH-->/g, '')
        .replace('<!--ERROR-->', '');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(_bustStaticUrls(html, TOKEN));
      return;
    }
    const key = url.pathname.startsWith('/api/page/') ? url.pathname.split('/')[3] : url.pathname.slice(1);
    if (sources[key]) {
      const context = createLocaleContext(state.locale);
      const p = chrome.PAGES[key];
      if (url.pathname.startsWith('/api/')) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, html: localizeTemplate(sources[key], context), template: sources[key], locale: context.locale,
          meta: { title: p.title, pageTitle: p.pageTitle, navKey: key, syncTag: false } }));
      } else {
        const html = chrome.renderChrome({ ...p, pageKey: key, content: sources[key], context });
        res.setHeader('Content-Type', 'text/html');
        res.end(_bustStaticUrls(html, TOKEN).replace('__APP_VERSION__', require('../package.json').version));
      }
      return;
    }
    fallback(req, res);
  });
  return { server, state, requests, TOKEN };
}

module.exports = { createLocalizationOfflineServer };
