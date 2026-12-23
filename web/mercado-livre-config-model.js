// @ts-check
(function (factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('../lib/i18n').createLocaleContext('pt-BR') : globalThis.Locale);
  if (node) module.exports = api;
  else globalThis.MercadoLivreConfigModel = api;
})(function (locale) {
  'use strict';
  const t = (key, values) => locale.t('config:meli.' + key, values);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const h = key => escape(t(key));
  const money = (value, currency = 'BRL') => value === null || value === undefined ? '—'
    : currency === 'BRL' ? locale.fmt.fmtBRL(value) : new Intl.NumberFormat(locale.formatLocale, { style: 'currency', currency }).format(value / 100);

  function field(id, label, value, type = 'text', placeholder = '') {
    return `<div class="cfg-row"><div class="cfg-row-lbl"><label class="cfg-label" for="${id}">${h(label)}</label></div>
      <div class="cfg-row-ctl"><input class="cfg-input" id="${id}" type="${type}" value="${escape(value)}"
      placeholder="${escape(placeholder)}" autocomplete="${type === 'password' ? 'new-password' : 'off'}" spellcheck="false"></div></div>`;
  }

  function callbackField(settings, ui) {
    const suggested = settings.suggestedRedirectUri || '';
    const saved = settings.redirectUri || '';
    const insecure = Boolean(suggested) && !suggested.startsWith('https://');
    const differs = Boolean(saved) && saved !== suggested;
    const unlocked = insecure || (ui.unlocked ?? differs);
    const value = ui.value ?? (saved || suggested);
    const notes = [insecure ? 'httpsNote' : '', unlocked && differs && !insecure ? 'differsNote' : '']
      .filter(Boolean).map(key => `<p class="cfg-note" id="meli-callback-note-${key}">${h(key)}</p>`).join('');
    const toggle = unlocked && !insecure ? ['use-suggested', 'useSuggested'] : ['unlock', 'change'];
    return `<div class="cfg-row"><div class="cfg-row-lbl"><label class="cfg-label" for="meli-callback">${h('callback')}</label></div>
      <div class="cfg-row-ctl"><div class="cfg-meli-url"><input class="cfg-input" id="meli-callback" type="url" value="${escape(value)}"
      ${unlocked ? '' : 'readonly'} autocomplete="off" spellcheck="false">
      <button class="btn btn--ghost" type="button" data-meli="copy">${h('copy')}</button>
      ${insecure ? '' : `<button class="btn btn--ghost" type="button" data-meli="${toggle[0]}">${h(toggle[1])}</button>`}</div>${notes}</div></div>`;
  }

  function cardHtml(settings = {}, ui = {}) {
    return `<section class="card cfg-q cfg-meli" data-q="mercado-livre"><h2 class="cfg-q-title rpt-title">Mercado Livre</h2>
      <p class="cfg-note">${h('intro')}</p>
      <details data-dobra="configuracao.mercado-livre-instrucoes"><summary>${h('setup')}</summary><ol class="cfg-meli-steps">
        <li><a href="https://developers.mercadolivre.com.br/devcenter" target="_blank" rel="noopener noreferrer">${h('register')}</a></li>
        <li>${h('permissions')}</li><li>${h('callbackHint')}</li></ol></details>
      <div class="cfg-rows">${field('meli-id', 'appId', settings.clientId || '')}
        ${field('meli-secret', 'secret', '', 'password', settings.secretConfigured ? t('secretSaved') : '')}
        ${callbackField(settings, ui)}</div>
      <p class="cfg-note">${h('secretHint')}</p><p class="cfg-note">${h('keyHint')}</p>
      <div class="cfg-meli-actions"><button class="btn btn--primary" type="button" data-meli="save" id="meli-save">${h('save')}</button>
        <button class="btn btn--ghost" type="button" data-meli="discard">${h('discard')}</button></div>
      <p id="meli-status" class="cfg-note" role="status" aria-live="polite"></p>
      <div class="cfg-meli-actions"><button class="btn btn--ghost" type="button" data-meli="connect">${h('connect')}</button>
        <button class="btn btn--ghost" type="button" data-meli="probe">${h('probe')}</button>
        <button class="btn btn--ghost btn--danger" type="button" data-meli="disconnect">${h('disconnect')}</button></div>
      <div id="meli-feedback" class="cfg-note" role="status" aria-live="polite"></div>
      <div id="meli-results"></div>
      <details data-dobra="configuracao.mercado-livre-reinicio"><summary>${h('reset')}</summary><p class="cfg-note">${h('recoveryHint')}</p>
        <button class="btn btn--ghost btn--danger" type="button" data-meli="reset">${h('reset')}</button></details></section>`;
  }

  function ordersHtml(result) {
    const orders = result.orders || [];
    return `<p class="cfg-note">${escape(t('sample', { count: orders.length, total: result.total }))}</p>
      ${orders.length ? '<ul class="cfg-meli-orders">' + orders.map(order => `<li>
        <strong>${escape((order.items || []).map(item => item.title).join(' · '))}</strong>
        <span class="cfg-note">${escape(order.date.slice(0, 10))} · ${escape(money(order.totalCents, order.currency))}</span>
        <button class="btn btn--ghost" type="button" data-meli="detail" data-order="${escape(order.id)}">${h('detail')}</button>
        <div data-detail="${escape(order.id)}"></div></li>`).join('') + '</ul>' : `<p>${h('empty')}</p>`}
      <p class="cfg-note">${h('readOnly')}</p>`;
  }

  function detailHtml(detail) {
    const payments = (detail.payments || []).map(payment => {
      const currency = payment.currency || detail.order.currency;
      return `<dl class="cfg-meli-values"><dt>${h('payment')}</dt><dd>${h(payment.status === 'approved' ? 'approved' : 'notApproved')} · ${escape(payment.method)}</dd>
        <dt>${h('paid')}</dt><dd>${escape(money(payment.totalPaidCents, currency))}</dd>
        <dt>${h('installments')}</dt><dd>${escape(payment.installments ?? '—')} × ${escape(money(payment.installmentCents, currency))}</dd>
        <dt>${h('coupon')}</dt><dd>${escape(money(payment.couponCents, currency))}</dd>
        <dt>${h('refunded')}</dt><dd>${escape(money(payment.refundedCents, currency))}</dd></dl>`;
    }).join('');
    const discounts = detail.discounts?.available ? (detail.discounts.entries || []).map(entry => {
      const key = ['coupon', 'cashback', 'discount'].includes(entry.type) ? entry.type : 'discount';
      return `<p class="cfg-note">${h(key)}: ${escape((entry.items || []).map(item => money(item.amountCents, detail.order.currency)).join(' + '))}</p>`;
    }).join('') : `<p class="cfg-note">${h('discountsUnavailable')}</p>`;
    return `${payments || `<p class="cfg-note">${h('noPayments')}</p>`}${discounts}<p class="cfg-note">${h('installmentHint')}</p>`;
  }

  function errorMessage(code) {
    const known = ['MELI_AUTH_REQUIRED', 'MELI_ACCESS_DENIED', 'MELI_RATE_LIMITED', 'MELI_STORAGE_ERROR', 'MELI_CONFIG_INVALID', 'MELI_STATE_INVALID', 'MELI_CONSENT_DENIED',
      'MELI_OFFLINE_ACCESS_REQUIRED', 'MELI_UPSTREAM_ERROR', 'MELI_UPSTREAM_INVALID', 'MELI_DISABLED', 'MELI_BUSY'];
    return t(known.includes(code) ? 'errors.' + code : 'errors.generic');
  }
  return { cardHtml, ordersHtml, detailHtml, errorMessage };
});
