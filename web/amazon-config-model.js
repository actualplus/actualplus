// @ts-check
(function (factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('../lib/i18n').createLocaleContext('pt-BR') : globalThis.Locale);
  if (node) module.exports = api;
  else globalThis.AmazonConfigModel = api;
})(function (locale) {
  'use strict';
  const t = (key, values) => locale.t('config:amazon.' + key, values);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const h = key => escape(t(key));
  const money = (cents, currency = 'BRL') => {
    if (cents === null || cents === undefined) return '—';
    const text = currency === 'BRL' ? locale.fmt.fmtBRL(Math.abs(cents))
      : new Intl.NumberFormat(locale.formatLocale, { style: 'currency', currency }).format(Math.abs(cents) / 100);
    return cents < 0 ? '−' + text : text;
  };
  const KNOWN_ERRORS = ['AMAZON_SESSION_REQUIRED', 'AMAZON_SESSION_INVALID', 'AMAZON_VERIFICATION_REQUIRED', 'AMAZON_CONFIG_INVALID', 'AMAZON_SESSION_INCOMPLETE',
    'AMAZON_RATE_LIMITED', 'AMAZON_NETWORK_ERROR', 'AMAZON_TIMEOUT', 'AMAZON_TOO_LARGE', 'AMAZON_UNEXPECTED_PAGE',
    'AMAZON_REDIRECT_UNKNOWN', 'AMAZON_UPSTREAM_ERROR', 'AMAZON_STORAGE_ERROR'];
  const STOPS = ['page_limit', 'deadline', 'repeated_page', 'no_new_ids', 'unrecognized_pagination', 'no_next_page', 'empty', 'error'];
  const VALUE_LABELS = ['subtotal', 'shipping', 'total_antes_promocao', 'promotion', 'total'];

  function cardHtml() {
    return `<section class="card cfg-q cfg-amz" data-q="amazon"><h2 class="cfg-q-title rpt-title">${h('title')}</h2>
      <p class="cfg-note">${h('intro')}</p>
      <details data-dobra="configuracao.amazon-instrucoes"><summary>${h('setup')}</summary><ol class="cfg-meli-steps"><li>${h('step1')}</li><li>${h('step2')}</li><li>${h('step3')}</li></ol>
        <p class="cfg-note">${h('securityHint')}</p></details>
      <div class="cfg-rows"><div class="cfg-row"><div class="cfg-row-lbl"><label class="cfg-label" for="amz-cookie">${h('cookie')}</label></div>
        <div class="cfg-row-ctl"><input class="cfg-input" id="amz-cookie" type="password" value="" autocomplete="new-password" spellcheck="false"></div></div></div>
      <p class="cfg-note">${h('browserHint')}</p>
      <p class="cfg-note">${h('keyHint')}</p>
      <div class="cfg-meli-actions"><button class="btn btn--primary" type="button" data-amz="save" id="amz-save">${h('save')}</button>
        <button class="btn btn--ghost" type="button" data-amz="discard">${h('discard')}</button></div>
      <p id="amz-status" class="cfg-note" role="status" aria-live="polite"></p>
      <p id="amz-sync" class="cfg-note" role="status" aria-live="polite"></p>
      <div class="cfg-meli-actions"><button class="btn btn--ghost" type="button" data-amz="query">${h('query')}</button>
        <button class="btn btn--ghost btn--danger" type="button" data-amz="disconnect">${h('disconnect')}</button></div>
      <div id="amz-feedback" class="cfg-note" role="status" aria-live="polite"></div>
      <div id="amz-results"></div></section>`;
  }

  function tag(confidence) {
    return `<span class="cfg-amz-tag cfg-amz-tag--${confidence === 'confirmed' ? 'ok' : 'candidate'}">${h(confidence === 'confirmed' ? 'confirmed' : 'candidate')}</span>`;
  }

  function valuesHtml(detail) {
    const rows = detail.values.filter(v => VALUE_LABELS.includes(v.label)).map(v => `<dt>${h('value.' + v.label)} ${tag(v.confidence)}</dt>
      <dd>${escape(money(v.cents, v.currency))}<br><span class="cfg-note">${escape(t('source', { text: v.source }))}</span></dd>`).join('');
    return rows ? `<dl class="cfg-meli-values">${rows}</dl>` : `<p class="cfg-note">${h('noValues')}</p>`;
  }

  function installmentsHtml(installments) {
    if (installments.state !== 'explicit') return `<p class="cfg-note">${h('noInstallments')}</p>`;
    return installments.entries.map(e => `<p class="cfg-note">${escape(e.count)} × ${escape(money(e.amountCents, e.currency))} ${tag(e.confidence)}
      <br>${escape(t('source', { text: e.source }))}</p>`).join('');
  }

  function detailHtml(detail) {
    const products = detail.products.length ? '<ul class="cfg-amz-products">' + detail.products.map(p => `<li>${escape(p.title)}
      <span class="cfg-note">${escape(p.asin)}</span> ${tag(p.confidence)}</li>`).join('') + '</ul>' : `<p class="cfg-note">${h('noProducts')}</p>`;
    const scope = detail.scope === 'order' ? '' : `<p class="cfg-note">${h('pageScope')}</p>`;
    return `${scope}${products}${valuesHtml(detail)}${installmentsHtml(detail.installments)}`;
  }

  const SYNC_CODES = ['AMAZON_SESSION_INVALID', 'AMAZON_VERIFICATION_REQUIRED', 'AMAZON_RATE_LIMITED'];

  /** Último bloqueio da coleta automática (a sessão salva não é descartada); vazio sem erro registrado. */
  function syncNoticeText(lastSync) {
    if (!lastSync || !SYNC_CODES.includes(lastSync.code)) return '';
    const day = String(lastSync.at || '').slice(0, 10);
    return t('lastSync', { date: /^\d{4}-\d{2}-\d{2}$/.test(day) ? locale.fmt.fmtDayMonth(day) : '—',
      reason: t('lastSyncReason.' + lastSync.code) });
  }

  /** Data da última renovação de cookie feita pela própria Amazon; vazio sem renovação. */
  function renewedNoticeText(renewedAt) {
    const day = String(renewedAt || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? t('renewedAt', { date: locale.fmt.fmtDayMonth(day) }) : '';
  }

  /** Data da lista; sem ela, a do detalhe (a mesma que a conciliação usa). */
  function orderDateHtml(order) {
    const date = order.date ?? order.detail?.date;
    if (!date) return `<p class="cfg-note">${h('noDate')}</p>`;
    return `<p class="cfg-note">${escape(t('orderDate', { date: locale.fmt.fmtDayMonth(date.iso) }))} ${tag(date.confidence)}
      <br>${escape(t('source', { text: date.source }))}</p>`;
  }

  function orderHtml(order) {
    const body = order.detail ? detailHtml(order.detail)
      : `<p class="cfg-note">${escape(t(order.detailError ? 'detailError' : 'detailSkipped', { reason: errorMessage(order.detailError) }))}</p>`;
    return `<li><strong>${escape(t('orderId', { id: order.id }))}</strong>${orderDateHtml(order)}${body}</li>`;
  }

  function coverageHtml(coverage) {
    const stop = STOPS.includes(coverage.stopReason) ? coverage.stopReason : 'error';
    const reason = stop === 'error' && coverage.error ? t('stop.errorWith', { reason: errorMessage(coverage.error) }) : t('stop.' + stop);
    return `<p class="cfg-note"><strong>${h(coverage.complete ? 'coverageDone' : 'coveragePartial')}</strong>
      ${escape(t('coverage', { pages: coverage.pagesRead, pagesLimit: coverage.pagesLimit, details: coverage.detailsRead,
        detailsLimit: coverage.detailsLimit, orders: coverage.ordersFound }))}
      ${h('periodUnknown')} ${escape(reason)}</p>`;
  }

  function resultsHtml(result) {
    const orders = result.orders || [];
    const list = orders.length ? `<ul class="cfg-meli-orders">${orders.map(orderHtml).join('')}</ul>` : `<p>${h('empty')}</p>`;
    const technical = `<details class="cfg-amz-tech" data-dobra="configuracao.amazon-tecnico"><summary>${h('technical')}</summary>${coverageHtml(result.coverage)}
      <p class="cfg-note">${h('currencyScale')}</p></details>`;
    return `${list}<p class="cfg-note">${h('readOnly')}</p>${technical}`;
  }

  function errorMessage(code) {
    return t(KNOWN_ERRORS.includes(code) ? 'errors.' + code : 'errors.generic');
  }

  return { cardHtml, resultsHtml, errorMessage, syncNoticeText, renewedNoticeText };
});
