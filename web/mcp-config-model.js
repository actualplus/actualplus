// @ts-check
// Modelo do quadro "Assistentes externos (MCP)" da Configuração: monta o HTML a
// partir do que a API de gestão devolve. Testável sem browser (mesmo padrão do
// CapturaConfigModel).
(function (factory) {
  const node = typeof module === 'object' && module.exports;
  /** @param {any} context */
  const build = context => {
    const api = factory(context);
    api.createForLocale = build;
    return api;
  };
  const api = build(node ? require('../lib/i18n').createLocaleContext('pt-BR') : globalThis.Locale);
  if (node) module.exports = api;
  else globalThis.McpConfigModel = api;
})(function (locale) {
  'use strict';
  const t = (key, values) => locale.t('config:mcp.' + key, values);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const h = (key, values) => escape(t(key, values));
  const GUIDE_URL = 'https://github.com/actualplus/actualplus/blob/main/MCP.md';
  const REASONS = ['off', 'publicUrl', 'demo'];
  /** @type {[Intl.RelativeTimeFormatUnit, number][]} */
  const UNITS = [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000]];

  /** "há 2 horas", "há 3 dias"; abaixo de um minuto, "agora". @param {string} iso @param {number} now */
  function relative(iso, now) {
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return '—';
    const elapsed = Math.max(0, now - at);
    const format = new Intl.RelativeTimeFormat(locale.formatLocale, { numeric: 'auto' });
    for (const [unit, size] of UNITS) {
      if (elapsed >= size) return format.format(-Math.floor(elapsed / size), unit);
    }
    return format.format(0, 'minute');
  }

  /** @param {string} iso */
  function day(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat(locale.formatLocale, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
  }

  /** @param {string} iso */
  function dateTime(iso) {
    return Number.isFinite(Date.parse(iso)) ? locale.fmt.fmtDateTime(iso) : '—';
  }

  /** @param {number} ms */
  function duration(ms) {
    if (ms < 1000) return t('log.ms', { value: ms });
    return t('log.seconds', { value: new Intl.NumberFormat(locale.formatLocale, { maximumFractionDigits: 1 }).format(ms / 1000) });
  }

  /** @param {{enabled: boolean, resource: string|null, reason: string|null}} status */
  function statusHtml(status) {
    const guide = `<a class="cfg-mcp-guide" href="${GUIDE_URL}" target="_blank" rel="noopener noreferrer">${h('guide')}</a>`;
    if (!status.enabled) {
      const reason = REASONS.includes(String(status.reason)) ? status.reason : 'off';
      return `<div class="cfg-mcp-status"><p class="cfg-mcp-state"><span class="sdot sdot--off" aria-hidden="true"></span>
        <strong>${h('status.off')}</strong></p><p class="cfg-note" data-mcp-reason="${escape(reason)}">${h('reason.' + reason)}</p>${guide}</div>`;
    }
    return `<div class="cfg-mcp-status"><p class="cfg-mcp-state"><span class="sdot sdot--ok" aria-hidden="true"></span>
      <strong>${h('status.on')}</strong></p>
      <div class="cfg-mcp-url"><span class="cfg-label">${h('url.label')}</span>
        <code class="cfg-mcp-url-value" id="cfg-mcp-url">${escape(status.resource)}</code>
        <button type="button" class="btn btn--ghost" data-mcp="copy" data-copy-target="#cfg-mcp-url">${h('url.copy')}</button></div>${guide}</div>`;
  }

  /** @param {any} client @param {number} now */
  function clientHtml(client, now) {
    return `<li class="cfg-mcp-row" data-client-id="${escape(client.clientId)}">
      <div class="cfg-mcp-main"><strong>${escape(client.name)}</strong>
        <span class="cfg-note">${escape(t('clients.authorizedAt', { date: day(client.authorizedAt) }))}
        · ${escape(t('clients.lastUsed', { when: relative(client.lastUsedAt, now) }))}</span></div>
      <button type="button" class="btn btn--ghost btn--danger" data-mcp="revoke" data-client-id="${escape(client.clientId)}"
        data-client-name="${escape(client.name)}" aria-label="${escape(t('clients.revokeLabel', { name: client.name }))}">${h('clients.revoke')}</button></li>`;
  }

  /** @param {any[]} clients @param {number} now */
  function clientsHtml(clients, now) {
    const body = clients.length
      ? `<ul class="cfg-mcp-list">${clients.map(client => clientHtml(client, now)).join('')}</ul>`
      : `<p class="cfg-note">${h('clients.empty')}</p>`;
    return `<h3 class="cfg-mcp-h">${h('clients.title')}</h3>${body}`;
  }

  /** @param {any} entry */
  function logRowHtml(entry) {
    const result = entry.ok ? `<span class="mcp-log-ok">${h('log.ok')}</span>` : `<span class="mcp-log-error">${h('log.error')}</span>`;
    return `<tr><td>${escape(dateTime(entry.at))}</td><td class="cfg-mcp-wrap">${escape(entry.clientName || entry.client)}</td>
      <td>${escape(entry.tool)}</td><td>${result}</td><td class="cfg-mcp-num">${escape(duration(entry.ms))}</td></tr>`;
  }

  /** @param {any[]} entries */
  function logHtml(entries) {
    if (!entries.length) return `<p class="cfg-note">${h('log.empty')}</p>`;
    return `<div class="cfg-mcp-log-scroll"><table class="cfg-mcp-log"><thead><tr><th scope="col">${h('log.when')}</th>
      <th scope="col">${h('log.client')}</th><th scope="col">${h('log.tool')}</th><th scope="col">${h('log.result')}</th>
      <th scope="col">${h('log.duration')}</th></tr></thead><tbody>${entries.map(logRowHtml).join('')}</tbody></table></div>
      <p class="cfg-note">${h('log.note')}</p>`;
  }

  /** @param {{status: any, clients: any[], entries: any[]}} state @param {number} now */
  function panelHtml(state, now) {
    return `${statusHtml(state.status)}${state.status.enabled || state.clients.length ? clientsHtml(state.clients, now) : ''}
      <details class="cfg-mcp-log-box" data-mcp-log data-dobra="configuracao.mcp-registro" data-dobra-padrao="fechado">
        <summary>${h('log.title')}</summary>${logHtml(state.entries)}</details>`;
  }

  /** @param {string} key */
  const errorMessage = key => t('errors.' + key);

  return { statusHtml, clientsHtml, logHtml, panelHtml, errorMessage, relative };
});
