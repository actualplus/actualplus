// @ts-check
'use strict';
const { createFakeServer } = require('../tools/screenshots/generate');
const fixtures = require('../tools/screenshots/fixtures');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture');
const chrome = require('../daemon/chrome');
const { createLocaleContext } = require('../lib/i18n');
const { localizeTemplate } = require('../lib/localized-template');
const { todayISO } = require('../lib/format-shared');
const externalName = 'Conta <Banco> & {{unchanged}}';

/**
 * Servidor do Dashboard de localização. `now` fixa o "hoje" do fixture para
 * que o recorte da Agenda (semana até domingo, nunca além do fim do mês) não
 * dependa da data em que a suíte roda.
 * @param {{now?: string}} [opts]
 */
function createDashboardLocalizationServer({ now = todayISO() } = {}) {
  const hoje = now.slice(0, 10);
  const mes = hoje.slice(0, 7);
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras,
    { isCurrentMonth: true, currentMonth: mes }));
  payload.spending.accounts.onBudget[0].name = externalName;
  payload.revolvingCards = { [payload.spending.accounts.onBudget[0].id]: {
    amount: 123456, dueDate: '2026-10-05', text: 'frase antiga em português' } };
  const iso = day => mes + '-' + String(day).padStart(2, '0');
  payload.todaySchedules = [{ id: 'paid', name: 'Pago <original>', date: hoje, amount: -90000, status: 'paid' }];
  payload.overdueSchedules = [{ id: 'overdue', name: externalName, date: iso(1), amount: -30000, daysLate: 2 }];
  // Próximos e salário no mês corrente: o card Agendamentos não lista o mês
  // seguinte, e a localização das linhas continua coberta.
  payload.upcoming = [{ id: 'later', name: 'Item <original> & {{value}}', date: iso(25), amount: -12345 },
    { id: 'salary', name: 'Salário <original>', date: iso(28), amount: 300000 }];
  payload.salary = { id: 'salary', date: iso(28) };
  const horizonte = structuredClone(fixtures.horizonte);
  horizonte.oneMonthAhead = { achieved: false, hasData: true, openingBalance: -123456, projectedExpenses: 246912,
    coveragePct: -0.5, shortfall: 370368, currentMonth: mes, currentMonthLabel: 'mês antigo em português' };
  const server = createFakeServer();
  const fallback = server.listeners('request')[0]; server.removeAllListeners('request');
  const state = { locale: 'en', fail: false, payload, horizonte };
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const context = createLocaleContext(state.locale);
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body));
    };
    if (url.pathname === '/api/bootstrap' || url.pathname === '/api/diagnostics') return json({ ok: true, localization: { locale: state.locale, firstAccess: false } });
    if (url.pathname === '/api/month-range') return json({ ok: true, min: '2025-01', max: mes });
    if (url.pathname === '/api/dashboard') {
      if (state.fail) return json({ ok: false, code: 'dataFailed', error: 'legacy error' }, 500);
      const month = url.searchParams.get('month');
      return json({ ...state.payload, ...(month && month < mes ? {
        spending: { ...state.payload.spending, allocation: { ...state.payload.spending.allocation, mode: 'actual' } },
        isCurrentMonth: false, salary: null, dailyBudget: null, revolvingCards: {}, upcoming: [], todaySchedules: [], overdueSchedules: [], recentTxns: [],
      } : {}) });
    }
    if (url.pathname === '/api/horizonte') return json({ ok: true, ...state.horizonte });
    if (url.pathname === '/api/seguranca') return json({ ok: true, currentMonth: mes,
      reserve: state.horizonte.reserve, oneMonthAhead: state.horizonte.oneMonthAhead,
      ...(state.horizonte.incomplete ? { incomplete: true, incompleteBlocks: state.horizonte.incompleteBlocks } : {}) });
    if (url.pathname === '/dashboard') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(chrome.renderChrome({ ...chrome.PAGES.dashboard, pageKey: 'dashboard',
        content: chrome.readContent('dashboard'), context }).replace('__APP_VERSION__', require('../package.json').version));
    }
    if (url.pathname === '/api/page/dashboard') {
      const template = chrome.readContent('dashboard');
      return json({ ok: true, template, html: localizeTemplate(template, context), locale: context.locale,
        meta: { title: chrome.PAGES.dashboard.title, navKey: 'dashboard' } });
    }
    fallback(req, res);
  });
  return { server, state };
}
module.exports = { createDashboardLocalizationServer, externalName };
