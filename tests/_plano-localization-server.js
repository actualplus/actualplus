// @ts-check
'use strict';
const { createDashboardLocalizationServer } = require('./_dashboard-localization-server');
const fixtures = require('../tools/screenshots/fixtures');
const chrome = require('../daemon/chrome');
const { createLocaleContext } = require('../lib/i18n');
const { localizeTemplate } = require('../lib/localized-template');
const externalName = 'Outros <original> & {{keep}}';
/** @param {{now?: string}} [opts] `now` (YYYY-MM-DD) fixa o mês do fixture. */
function createPlanoLocalizationServer(opts = {}) {
  const fixture = createDashboardLocalizationServer(opts);
  const fallback = fixture.server.listeners('request')[0]; fixture.server.removeAllListeners('request');
  const state = { fail: false, empty: false, envelope: false, legacy: false, payload: structuredClone(fixtures.plano) };
  state.payload.fixos.groups[0].group = externalName;
  state.payload.fixos.groups[0].categories[0].name = 'Categoria <original> & {{keep}}';
  state.payload.fixos.groups[0].categories[0].transactions = [{ date: '2026-10-01', amount: -12345, payee: 'Favorecido <original> & {{keep}}' }];
  fixture.server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const context = createLocaleContext(fixture.state.locale);
    const json = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/plano') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(chrome.renderChrome({ ...chrome.PAGES.plano, pageKey: 'plano', content: chrome.readContent('plano'), context })
        .replace('__APP_VERSION__', require('../package.json').version));
    }
    if (url.pathname === '/api/page/plano') {
      const template = chrome.readContent('plano');
      return json({ ok: true, template, html: localizeTemplate(template, context), locale: context.locale,
        meta: { title: chrome.PAGES.plano.title, navKey: 'plano' } });
    }
    if (url.pathname === '/api/plano') {
      if (state.fail) return json({ ok: false, code: 'dataFailed', error: 'old Portuguese error' }, 500);
      const data = state.empty ? { income: {}, pillars: {}, fixos: { groups: [] }, other: {} } : structuredClone(state.payload);
      if (state.envelope) {
        data.budgetSemantics = { mode: 'envelope', available: true };
        data.attention = [{ type: 'overspent' }];
        for (const zone of ['fixos', 'guiltFree', 'other']) for (const group of data[zone]?.groups || []) for (const cat of group.categories || []) {
          Object.assign(cat, { allocated: 10000, carriedIn: 30000, capacity: 40000, available: 40000 - cat.spent,
            state: cat.spent > 40000 ? 'overspent' : cat.spent > 10000 ? 'drawdown' : 'funded' });
        }
      }
      data.quote = state.legacy ? fixtures.plano.quote : { key: 'housel.gettingAndStayingRich', author: 'Morgan Housel', ref: 'https://www.morganhousel.com/' };
      return json({ ok: true, ...data });
    }
    fallback(req, res);
  });
  return { ...fixture, planoState: state };
}
module.exports = { createPlanoLocalizationServer, externalName };
