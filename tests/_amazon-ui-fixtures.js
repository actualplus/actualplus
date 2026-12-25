'use strict';
// Resultado sintético da consulta, no formato devolvido pelo servidor.
const values = (...rows) => rows.map(([label, cents, source, confidence = 'confirmed']) => ({ label, cents, currency: 'BRL', source, confidence }));

const FULL_RESULT = {
  orders: [
    { id: '702-1111111-2222222', detailError: null,
      date: { iso: '2025-03-05', source: 'Pedido realizado | 5 de março de 2025', confidence: 'confirmed' }, detail: { id: '702-1111111-2222222', scope: 'order',
      products: [{ asin: 'B0CUPSTAN1', title: 'Copo térmico 1,2 L', confidence: 'confirmed' }],
      values: values(['subtotal', 18201, 'Subtotal dos itens | R$ 182,01'], ['shipping', 0, 'Frete e manuseio | R$ 0,00'],
        ['promotion', -2874, 'Promoção aplicada | -R$ 28,74'], ['total', 15327, 'Total do pedido | R$ 153,27']),
      installments: { state: 'not_stated', entries: [] } } },
    { id: '702-3333333-4444444', detailError: null, date: null, detail: { id: '702-3333333-4444444', scope: 'page',
      products: [{ asin: 'B0SHOEMIZ1', title: 'Tênis de corrida', confidence: 'candidate' }],
      values: values(['total', 15990, 'Total do pedido | R$ 159,90', 'candidate']),
      installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, currency: 'BRL', source: '3 x R$ 53,30', confidence: 'candidate' }] } } },
    { id: '702-5555555-6666666', date: null, detail: null, detailError: 'AMAZON_NETWORK_ERROR' },
  ],
  coverage: { pagesRead: 2, pagesLimit: 3, detailsRead: 2, detailsLimit: 3, ordersFound: 3, stopReason: 'error',
    error: 'AMAZON_NETWORK_ERROR', complete: false, period: null },
};


/** @param {any} page @param {{state?: string, query?: any, lastSync?: {code: string, at: string}|null, renewedAt?: string|null, sessionError?: string|null, falhas?: Record<string, string>}} [options] */
async function fixture(page, { state = 'none', query = { ok: true, ...FULL_RESULT }, lastSync = null, renewedAt = null, sessionError = null, falhas = {} } = {}) {
  await page.evaluate(({ state, query, lastSync, renewedAt, sessionError, falhas }) => {
    const w = /** @type {any} */ (window);
    const original = w.fetch;
    w.__amazonCalls = [];
    w.__amazonFalhas = falhas; // '/rota' -> código devolvido com erro
    let current = state;
    w.fetch = async (url, init) => {
      const endpoint = String(url).split('/api/integrations/amazon')[1];
      if (String(url).includes('/api/integrations/mercado-livre')) {
        const body = String(url).endsWith('/settings') ? { configured: false, editable: true } : { connected: false };
        return { ok: true, json: async () => ({ ok: true, ...body }) };
      }
      if (!endpoint) return original(url, init);
      w.__amazonCalls.push({ endpoint, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null });
      const falha = w.__amazonFalhas[endpoint];
      if (falha) return { ok: false, status: 500, json: async () => ({ ok: false, error: falha }) };
      let status = 200, body = {};
      if (endpoint === '/status') body = { connected: current === 'active', state: current, ...(lastSync ? { lastSync } : {}), ...(renewedAt ? { renewedAt } : {}) };
      else if (endpoint === '/session') {
        if (sessionError) { status = 400; body = { error: sessionError }; }
        else { current = 'active'; body = { connected: true, state: 'active' }; }
      }
      else if (endpoint === '/query') {
        status = query.ok ? 200 : 409; body = query;
        if (query.error === 'AMAZON_SESSION_INVALID') current = 'invalid';
      } else if (endpoint === '/disconnect') { current = 'none'; body = { connected: false, state: 'none' }; }
      return { ok: status < 400, json: async () => ({ ok: status < 400, ...body }) };
    };
  }, { state, query, lastSync, renewedAt, sessionError, falhas });
  // Sair da aba e voltar remonta o painel, que relê o estado do dublê recém-instalado.
  await page.click('[data-aba="plano"]');
  await page.click('[data-aba="conexoes"]');
  const botao = page.locator('[data-compra="amazon"]');
  if (await botao.getAttribute('aria-expanded') !== 'true') await botao.click();
  await page.waitForFunction(() => !/** @type {HTMLInputElement} */ (document.getElementById('amz-cookie')).disabled);
}

module.exports = { FULL_RESULT, fixture };
