// @ts-check
// Modelo da seção "Captura pelo iPhone": monta o HTML a partir do estado que a
// API devolve. Testável sem browser (mesmo padrão do AmazonConfigModel).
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
  else globalThis.CapturaConfigModel = api;
})(function (locale) {
  'use strict';
  const t = (key, values) => locale.t('config:captura.' + key, values);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const h = (key, values) => escape(t(key, values));
  /** URL do arquivo assinado servido pelo daemon (`daemon/http.js`); o link do
   * iCloud nas configurações continua como alternativa. */
  const ATALHO_DOWNLOAD = '/atalhos/actualplus-captura.shortcut';

  /** Valores altos ficam compactos no espaço do celular; o tooltip traz o
   * valor exato. Abaixo de R$ 100 mil o compacto só perderia precisão à toa. */
  const COMPACTO_A_PARTIR_DE = 10000000;
  function money(cents) {
    const absoluto = Math.abs(Number(cents) || 0);
    const exato = locale.fmt.fmtBRL(absoluto);
    if (absoluto < COMPACTO_A_PARTIR_DE) return { texto: exato, exato: null };
    return { texto: locale.fmt.fmtBRLCompact(absoluto), exato };
  }

  function amountHtml(cents) {
    const valor = money(cents);
    return valor.exato
      ? `<span class="cfg-captura-money" data-tooltip="${escape(t('moneyExact', { value: valor.exato }))}">${escape(valor.texto)}</span>`
      : `<span class="cfg-captura-money">${escape(valor.texto)}</span>`;
  }

  function dateTime(iso) {
    if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
    return locale.fmt.fmtDateTime(iso);
  }

  function dayLabel(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
    return locale.fmt.fmtDayMonth(iso);
  }

  function motivo(motivoId) {
    return t('reasons.' + motivoId);
  }

  function tokensHtml(tokens) {
    if (!tokens.length) return `<p class="cfg-note">${h('tokens.empty')}</p>`;
    return `<ul class="cfg-captura-list">${tokens.map(token => `<li class="cfg-captura-row" data-token="${escape(token.id)}">
      <div class="cfg-captura-main"><strong>${escape(token.label)}</strong>
        <span class="cfg-note">${escape(t('tokens.createdAt', { date: dateTime(token.createdAt) }))} · ${escape(token.lastUsedAt
          ? t('tokens.lastUsed', { date: dateTime(token.lastUsedAt) }) : t('tokens.neverUsed'))}</span></div>
      <button type="button" class="btn btn--ghost" data-captura="revoke" data-token-id="${escape(token.id)}"
        data-token-label="${escape(token.label)}">${h('tokens.revoke')}</button>
    </li>`).join('')}</ul>`;
  }

  function createdTokenHtml(token) {
    if (!token) return '';
    return `<div class="cfg-captura-new" role="status" aria-live="polite">
      <strong>${h('tokens.created', { label: token.label })}</strong>
      <p class="cfg-note">${h('tokens.createdHint')}</p>
      <div class="cfg-captura-token"><input class="cfg-input" id="cfg-captura-token" type="text" readonly
        value="${escape(token.token)}" spellcheck="false" aria-label="${h('tokens.created', { label: token.label })}">
        <button type="button" class="btn" data-captura="copy">${h('tokens.copy')}</button></div>
      <button type="button" class="btn btn--ghost" data-captura="dismiss-token">${escape(locale.t('config:actions.close'))}</button>
    </div>`;
  }

  function cardsHtml(cartoes) {
    if (!cartoes.length) return `<p class="cfg-note">${h('cards.empty')}</p>`;
    return `<ul class="cfg-captura-list">${cartoes.map(cartao => `<li class="cfg-captura-row">
      <div class="cfg-captura-main"><strong>${escape(cartao.cartao)}</strong>
        <span class="cfg-note">${escape(cartao.contaNome)}</span></div>
      <button type="button" class="btn btn--ghost" data-captura="remove-card" data-card-name="${escape(cartao.cartao)}">${h('cards.remove')}</button>
    </li>`).join('')}</ul>`;
  }

  function accountsOptions(contas, selected = '') {
    return `<option value="">${h('cards.choose')}</option>` + contas.map(conta =>
      `<option value="${escape(conta.id)}"${conta.id === selected ? ' selected' : ''}>${escape(conta.rotulo)}</option>`).join('');
  }

  function cardFormHtml(contas) {
    return `<div class="cfg-captura-form">
      <label class="cfg-label" for="cfg-captura-card">${h('cards.card')}</label>
      <input class="cfg-input" id="cfg-captura-card" data-captura-card type="text" maxlength="80" placeholder="Cartão Principal">
      <label class="cfg-label" for="cfg-captura-account">${h('cards.account')}</label>
      <select class="cfg-input sel" id="cfg-captura-account" data-captura-account>${accountsOptions(contas)}</select>
      <button type="button" class="btn" data-captura="map">${h('cards.save')}</button>
    </div>`;
  }

  function pendenteHtml(pendente, contas) {
    const dia = dayLabel(pendente.dia);
    return `<li class="cfg-captura-row cfg-captura-pending" data-pending-id="${escape(pendente.id)}">
      <div class="cfg-captura-main">
        <strong>${escape(pendente.estabelecimento)}</strong>
        <span class="cfg-note">${escape(pendente.cartao)}${pendente.nome ? ' · ' + escape(pendente.nome) : ''}</span>
        <span class="cfg-captura-values">${amountHtml(pendente.valor)}
          <span class="cfg-note">${escape(dia ? t('pending.date', { date: dia }) : t('pending.noDate'))}
          · ${escape(t('pending.receivedAt', { date: dateTime(pendente.recebidoEm) }))}</span></span>
        <span class="cfg-note">${escape(t('pending.reason', { reason: motivo(pendente.motivo) }))}</span>
      </div>
      <div class="cfg-captura-actions">
        <select class="cfg-input sel" data-pending-account aria-label="${h('cards.account')}">${accountsOptions(contas)}</select>
        <button type="button" class="btn btn--primary" data-captura="launch">${h('pending.launch')}</button>
      </div>
    </li>`;
  }

  function pendingHtml(pendentes, contas) {
    if (!pendentes.length) return `<p class="cfg-note">${h('pending.empty')}</p>`;
    return `<ul class="cfg-captura-list">${pendentes.map(pendente => pendenteHtml(pendente, contas)).join('')}</ul>`;
  }

  const CAMPOS = ['origem', 'valor', 'estabelecimento', 'cartao', 'nome', 'data'];

  /** Download do Atalho pronto: sem token no arquivo, só as Perguntas de
   * Importação (URL e token) que o Atalhos faz ao instalar. */
  function downloadHtml() {
    return `<div class="cfg-captura-install">
      <a class="btn btn--primary" href="${escape(ATALHO_DOWNLOAD)}" download>${h('download.button')}</a>
      <p class="cfg-note">${h('download.hint')}</p>
    </div>`;
  }

  function fieldsHtml() {
    const linhas = CAMPOS.map(campo => `<div class="cfg-captura-field">
      <dt><code>${escape(campo)}</code></dt>
      <dd><span class="cfg-captura-var">${h('guide.' + campo + '.variable')}</span>
        <span class="cfg-note">${h('guide.' + campo + '.note')}</span></dd>
    </div>`).join('');
    return `<div class="cfg-captura-guide">
      <h4 class="cfg-captura-h">${h('guide.title')}</h4>
      <p class="cfg-note">${h('guide.intro')}</p>
      <dl class="cfg-captura-fields">${linhas}</dl>
    </div>`;
  }

  /** Linha de código copiável: o texto visível é o mesmo que o botão copia. */
  function copyRowHtml(labelKey, value, id) {
    return `<div class="cfg-captura-copy">
      <span class="cfg-label">${h('guide.' + labelKey)}</span>
      <code class="cfg-captura-url" id="${escape(id)}">${escape(value)}</code>
      <button type="button" class="btn btn--ghost" data-captura="copy-value" data-copy-target="#${escape(id)}">${h('guide.copy')}</button>
    </div>`;
  }

  function installHtml(atalhoUrl) {
    if (!atalhoUrl) return '';
    return `<div class="cfg-captura-install">
      <a class="btn btn--primary" href="${escape(atalhoUrl)}" target="_blank" rel="noopener">${h('install.button')}</a>
      <p class="cfg-note">${h('install.hint')}</p>
    </div>`;
  }

  function instructionsHtml(url, atalhoUrl) {
    const passos = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(n => `<li>${escape(t('steps.' + n))}</li>`).join('');
    return `<details class="cfg-captura-steps" data-dobra="configuracao.atalho-passos" data-dobra-padrao="fechado"><summary>${h('steps.title')}</summary>
      ${installHtml(atalhoUrl)}
      <ol class="cfg-meli-steps">${passos}</ol>
      ${fieldsHtml()}
      ${copyRowHtml('url', url, 'cfg-captura-url')}
      ${copyRowHtml('header', t('guide.headerValue'), 'cfg-captura-header')}
      <p class="cfg-note">${h('steps.offlineTitle')}: ${h('steps.offline')}</p>
      <p class="cfg-note">${h('limitations.title')}: ${h('limitations.body')}</p>
    </details>`;
  }

  /** @param {{tokens: any[], cartoes: any[], pendentes: any[], contas: any[], atalhoUrl?: string}} estado */
  function panelHtml(estado, novoToken, url) {
    return `<p class="cfg-note cfg-captura-intro">${h('intro')}</p>
      ${downloadHtml()}
      ${instructionsHtml(url, estado.atalhoUrl)}
      <h3 class="cfg-captura-h">${h('tokens.title')}</h3>
      <p class="cfg-note">${h('tokens.hint')}</p>
      ${createdTokenHtml(novoToken)}
      <div class="cfg-captura-form">
        <label class="cfg-label" for="cfg-captura-label">${h('tokens.label')}</label>
        <input class="cfg-input" id="cfg-captura-label" data-token-label type="text" maxlength="60" placeholder="${h('tokens.placeholder')}">
        <button type="button" class="btn btn--primary" data-captura="create-token">${h('tokens.create')}</button>
      </div>
      ${tokensHtml(estado.tokens)}
      <h3 class="cfg-captura-h">${h('cards.title')}</h3>
      <p class="cfg-note">${h('cards.hint')}</p>
      ${cardsHtml(estado.cartoes)}
      ${cardFormHtml(estado.contas)}
      <h3 class="cfg-captura-h">${h('pending.title')}</h3>
      <p class="cfg-note">${h('pending.hint')}</p>
      ${pendingHtml(estado.pendentes, estado.contas)}`;
  }

  const KNOWN = ['load', 'createToken', 'revoke', 'mapping', 'classify', 'unknown'];
  function errorMessage(code) {
    const chave = KNOWN.includes(code) ? code : 'unknown';
    return t('errors.' + chave);
  }

  return { money, amountHtml, tokensHtml, createdTokenHtml, cardsHtml, cardFormHtml, pendingHtml,
    pendenteHtml, instructionsHtml, fieldsHtml, installHtml, downloadHtml, copyRowHtml, panelHtml, errorMessage, motivo, dateTime, dayLabel };
});
