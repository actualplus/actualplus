// @ts-check
'use strict';
const { createFakeServer } = require('../tools/screenshots/generate');
const fixtures = require('../tools/screenshots/fixtures');
const chrome = require('../daemon/chrome');
const { createLocaleContext } = require('../lib/i18n');
const { localizeTemplate } = require('../lib/localized-template');
const { todayISO } = require('../lib/format-shared');
const accountName = 'Conta <Banco> & {{unchanged}}';

/** @param {{now?: string}} [opts] `now` (YYYY-MM-DD) fixa o mês do fixture. */
function createContasLocalizationServer({ now = todayISO() } = {}) {
  const mes = now.slice(0, 7);
  const payload = structuredClone(fixtures.contas);
  payload.month = mes;
  payload.accounts.onBudget[0].name = accountName;
  payload.accounts.onBudget[0].pluggySync = true;
  payload.accounts.onBudget[0].balanceAsOf = '2026-08-10';
  payload.accounts.onBudget[0].transactionCount = 35;
  payload.accounts.onBudget[0].financialProfile = { kind: 'bank', sourceState: 'stale',
    sourceUpdatedAt: '2026-10-10T12:00:00Z', overdraft: { contracted: 200000,
      used: 50000, available: 150000, unarranged: 0, pct: 0.25, tier: 'atencao', origin: 'pluggy-current' } };
  payload.accounts.onBudget[3].importArtifacts = [{ type: 'payment-copy', date: '2026-10-10',
    amount: 234000, description: '<original> & {{external}}', reimportDeleted: true }];
  payload.revolving = { a4: { amount: 234000, dueDate: '2026-10-05' } };
  payload.favorites = ['a1', 'a5'];
  payload.scope = { source: 'AB_ACCOUNTS', omittedOpenAccounts: ['Outra <conta> & {{external}}'] };
  payload.debts.unlinked[0].state = 'suggested';
  payload.debts.unlinked[0].account = { id: 'a9', rotulo: 'Dívida <original> & {{unchanged}}' };
  payload.investments[0].candidateItems = [{ id: 'item-3', institutionName: 'Instituição <original>', suggested: true }];
  payload.investments[1].state = 'divergent'; payload.investments[1].diffCents = -12345;
  const server = createFakeServer();
  const fallback = server.listeners('request')[0]; server.removeAllListeners('request');
  const state = { locale: 'en', fail: false, reject: false, saves: [], payload };
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const context = createLocaleContext(state.locale);
    const json = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/api/bootstrap' || url.pathname === '/api/diagnostics') return json({ ok: true, localization: { locale: state.locale, firstAccess: false } });
    if (url.pathname === '/api/month-range') return json({ ok: true, min: '2025-01', max: mes });
    if (url.pathname === '/api/contas') {
      if (state.fail) return json({ ok: false, code: 'dataFailed', error: context.t('contas:http.dataFailed') }, 500);
      const month = url.searchParams.get('month');
      return json({ ok: true, ...state.payload, ...(month && month < mes ? {
        month, isCurrentMonth: false, overdraftAsOf: 'unavailable-historical', revolving: {},
        accounts: Object.fromEntries(Object.entries(state.payload.accounts).map(([key, accounts]) =>
          [key, accounts.map(a => ({ ...a, financialProfile: null, bills: null, pluggySync: false, importArtifacts: [] }))])),
        debts: { cards: [], unlinked: [] }, investments: [],
      } : {}) });
    }
    if (req.method === 'POST' && ['/api/account-favorite', '/api/debt-link', '/api/investment-link', '/api/import-account'].includes(url.pathname)) {
      let raw = ''; req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        const body = JSON.parse(raw); state.saves.push({ path: url.pathname, body });
        if (state.reject) return json({ ok: false, code: 'syncBusy', error: 'legacy message' }, 409);
        if (url.pathname === '/api/account-favorite') {
          const ids = new Set(state.payload.favorites);
          if (body.favorite) ids.add(body.id); else ids.delete(body.id);
          state.payload.favorites = [...ids];
        }
        json({ ok: true, favorites: state.payload.favorites, queued: true });
      }); return;
    }
    if (url.pathname === '/contas') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(chrome.renderChrome({ ...chrome.PAGES.contas, pageKey: 'contas',
        content: chrome.readContent('contas'), context }).replace('__APP_VERSION__', require('../package.json').version));
    }
    if (url.pathname === '/api/page/contas') {
      const template = chrome.readContent('contas');
      return json({ ok: true, template, html: localizeTemplate(template, context), locale: context.locale,
        meta: { title: chrome.PAGES.contas.title, navKey: 'contas' } });
    }
    fallback(req, res);
  });
  return { server, state };
}
module.exports = { createContasLocalizationServer, accountName };
