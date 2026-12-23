// @ts-check
'use strict';
const { createDashboardLocalizationServer } = require('./_dashboard-localization-server');
const { buildAgendamentosFixture } = require('../tools/screenshots/agendamentos-fixture');
const chrome = require('../daemon/chrome');
const { createLocaleContext } = require('../lib/i18n');
const { localizeTemplate } = require('../lib/localized-template');
const externalName = 'Mensais <original> & {{keep}}';
function createAgendamentosLocalizationServer() {
  const fixture = createDashboardLocalizationServer();
  const payload = buildAgendamentosFixture(new Date('2026-06-12T14:00:00'));
  const item = payload.items.find(i => i.id === 'condominio');
  item.name = externalName; item.account.name = 'Conta <original> & {{value}}';
  const usd = structuredClone(item);
  Object.assign(usd, { id: 'usd-synthetic', name: 'Mensais em USD', account: { id: 'usd-account', name: 'Conta USD <original>', type: 'checking' },
    inCost: false, countsMonthly: false, outsideReason: 'conta-em-dolar', amount: 123456 });
  usd.detail.payments = [{ date: '2026-05-15', amount: -130000 }, { date: '2026-04-15', amount: -131000 }, { date: '2026-03-16', amount: -132000 }];
  usd.detail.stale = require('../actual/agendamentos').staleAmount(usd.amount, usd.detail.payments);
  payload.items.push(usd);
  payload.months.find(m => m.month === '2026-11').occurrences.push({ id: usd.id, date: '2026-11-15', status: 'upcoming', daysLate: null });
  const fallback = fixture.server.listeners('request')[0]; fixture.server.removeAllListeners('request');
  const state = { fail: false, empty: false, emptyMonth: false, payload };
  fixture.server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const context = createLocaleContext(fixture.state.locale);
    const json = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/agendamentos') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(chrome.renderChrome({ ...chrome.PAGES.agendamentos, pageKey: 'agendamentos', content: chrome.readContent('agendamentos'), context })
        .replace('__APP_VERSION__', require('../package.json').version));
    }
    if (url.pathname === '/api/page/agendamentos') {
      const template = chrome.readContent('agendamentos');
      return json({ ok: true, template, html: localizeTemplate(template, context), locale: context.locale,
        meta: { title: chrome.PAGES.agendamentos.title, navKey: 'agendamentos' } });
    }
    if (url.pathname === '/api/agendamentos') {
      if (state.fail) return json({ ok: false, code: 'dataFailed', error: 'legacy failure' }, 500);
      const data = structuredClone(state.payload);
      if (state.empty) Object.assign(data, { monthlyCost: 0, monthlyIncome: 0, byPillar: {}, items: [], completed: [],
        months: data.months.map(m => ({ ...m, total: 0, paid: 0, pending: 0, occurrences: [] })) });
      if (state.emptyMonth) data.months.find(m => m.month === '2026-11').occurrences = [];
      return json(data);
    }
    fallback(req, res);
  });
  return { ...fixture, schedulesState: state };
}
module.exports = { createAgendamentosLocalizationServer, externalName };
