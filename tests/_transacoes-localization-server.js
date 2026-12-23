// @ts-check
'use strict';
const { createFakeServer } = require('../tools/screenshots/generate');
const chrome = require('../daemon/chrome');
const { createLocaleContext } = require('../lib/i18n');
const { localizeTemplate } = require('../lib/localized-template');
const { todayISO, todayMonth } = require('../lib/format-shared');

const account = 'Conta <Banco> & Família';
const category = '🛒 Mercado <Casa> & Família';
const payee = 'Padaria <Bairro> & Família';
const description = 'Compra <original> & {{actions.save}}';
const categories = [{ id: 'food', name: category, group: 'Essenciais <Casa> & Família' },
  { id: 'other', name: 'Outra categoria', group: 'Grupo original' }];

function createTransacoesLocalizationServer() {
  const server = createFakeServer();
  const fallback = server.listeners('request')[0];
  server.removeAllListeners('request');
  const state = { locale: 'en', offline: false, fail: false, rejectEdit: false, rejectReview: false,
    transactions: null, saves: [], notes: null, categoryId: 'food' };
  const base = { date: todayISO(), accountName: account, currency: 'BRL', offBudget: false,
    transferAccount: null, notes: '', payeeName: '', categoryName: null, categoryId: null, editable: false };
  const entries = () => state.transactions || [
    { ...base, id: 'edit', amount: -12345, description: state.notes || description, notes: state.notes || description,
      payeeName: payee, categoryId: state.categoryId, categoryName: categories.find(c => c.id === state.categoryId).name,
      editable: true, flowKind: 'despesa' },
    { ...base, id: 'income', amount: 500000, description: 'Receita original', categoryName: '💼 Salário', flowKind: 'receita' },
    { ...base, id: 'uncat', amount: -2000, description: 'Sem classificação original', flowKind: 'despesa' },
    { ...base, id: 'usd', amount: -1999, accountName: 'Conta (USD)', currency: 'USD', description: 'Coffee', flowKind: 'fora' },
    { ...base, id: 'off', amount: -1000, description: 'Custódia', offBudget: true, flowKind: 'fora' },
    { ...base, id: 'transfer', amount: -10000, description: 'PIX original', transferAccount: 'Reserva <Casa>', flowKind: 'interna' },
    { ...base, id: 'future', date: '2099-12-31', amount: -90000, description: 'Compra futura', flowKind: 'despesa' },
  ];
  const review = () => [{ ...base, id: 'uncat', amount: -2000, description },
    { ...base, id: 'empty', amount: -3000, description: '' }];
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (state.offline) { req.socket.destroy(); return; }
    const context = createLocaleContext(state.locale);
    const json = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const error = (code, status = 400) => json({ ok: false, code, errorKey: 'transacoes:http.' + code, error: context.t('transacoes:http.' + code) }, status);
    if (url.pathname === '/api/bootstrap' || url.pathname === '/api/diagnostics') return json({ ok: true, localization: { locale: state.locale, firstAccess: false } });
    if (url.pathname === '/api/import-rules/status') return json({ ok: true, proposalCounts: { new: 2 }, lastRun: { completedAt: '2026-10-11T12:00:00Z' } });
    if (url.pathname === '/api/month-range') return json({ ok: true, min: '2025-01', max: todayMonth() });
    if (url.pathname === '/api/transacoes') {
      if (state.fail) return error('dataFailed', 500);
      return json({ ok: true, transactions: entries(), reviewCounts: { category: 2, payee: 2 } });
    }
    if (url.pathname === '/api/uncategorized-suggestions') return json({ ok: true, transactions: review(), categories,
      suggestions: { uncat: { categoryName: category, confidence: 'alta' }, empty: { categoryName: 'Outra categoria', confidence: 'media' } } });
    if (url.pathname === '/api/payee-suggestions') return json({ ok: true, transactions: review(),
      suggestions: { uncat: { payeeName: payee, confidence: 'alta' }, empty: { payeeName: 'Outra <Pessoa>', confidence: 'baixa' } } });
    if (url.pathname === '/api/categories') return json({ ok: true, categories });
    if (req.method === 'POST' && ['/api/apply-categorization', '/api/apply-payee', '/api/transaction-category', '/api/transaction-notes'].includes(url.pathname)) {
      let raw = '';
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        const body = JSON.parse(raw); state.saves.push({ path: url.pathname, body });
        if (state.rejectEdit && url.pathname.startsWith('/api/transaction-')) return error('split');
        if (state.rejectReview && url.pathname.startsWith('/api/apply-')) return error('syncBusy', 409);
        if (body.notes) state.notes = body.notes;
        if (body.categoryId) state.categoryId = body.categoryId;
        json({ ok: true, notes: body.notes, applied: body.items?.length || 1, skipped: 0 });
      });
      return;
    }
    if (url.pathname === '/transacoes') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(chrome.renderChrome({ ...chrome.PAGES.transacoes, pageKey: 'transacoes',
        content: chrome.readContent('transacoes'), context }).replace('__APP_VERSION__', require('../package.json').version));
    }
    if (url.pathname === '/api/page/transacoes') {
      const template = chrome.readContent('transacoes');
      return json({ ok: true, template, html: localizeTemplate(template, context), locale: context.locale,
        meta: { title: chrome.PAGES.transacoes.title, navKey: 'transacoes' } });
    }
    fallback(req, res);
  });
  return { server, state };
}
module.exports = { createTransacoesLocalizationServer, account, category, payee, description };
