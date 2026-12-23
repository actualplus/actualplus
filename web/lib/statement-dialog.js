'use strict';
// @ts-check
/* global window, document, bindDialog */

var _statementDialogSequence = 0;

/** @param {unknown} s @returns {string} */
function _statementEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * @typedef {object} StatementAction
 * @property {string} key valor do atributo de dados do botão (`data-stmt="read"`)
 * @property {string} label texto (já traduzido)
 * @property {boolean} [primary] estilo de ação principal; sem isso, o botão é secundário
 * @property {boolean} [hidden] nasce escondido
 * @property {string} [attrs] atributos extras fixos do código (ex.: `data-deposit-confirm disabled`)
 */

/**
 * @typedef {object} StatementDialogOpts
 * @property {string} title título (texto puro)
 * @property {string} [titleId] id do `<h2>` (padrão: gerado)
 * @property {string} [subtitle] linha abaixo do título (texto puro)
 * @property {string} bodyHtml miolo, já escapado pelo chamador
 * @property {StatementAction[]} actions botões do rodapé, na ordem
 * @property {string} [actionAttr] atributo de dados dos botões (padrão `data-stmt`)
 * @property {Element|null} [opener] recebe o foco de volta ao fechar
 * @property {(dlg: HTMLDialogElement) => void} [wire] liga os eventos antes de abrir
 */

/**
 * Diálogo modal dos fluxos "ler PDF → prévia → aplicar" (extrato de dívida, FGTS, holerite):
 * monta o `<dialog class="stmt-dlg">`, entrega ao chamador para ligar os eventos e abre.
 * Foco, Esc e devolução do foco ao abridor vêm de `bindDialog`.
 * @param {StatementDialogOpts} opts
 * @returns {HTMLDialogElement}
 */
function openStatementDialog(opts) {
  const titleId = opts.titleId || 'stmt-title-' + (++_statementDialogSequence);
  const attr = opts.actionAttr || 'data-stmt';
  const dlg = document.createElement('dialog');
  dlg.className = 'stmt-dlg';
  dlg.setAttribute('aria-labelledby', titleId);
  const buttons = opts.actions.map(action =>
    `<button type="button" class="btn ${action.primary ? 'btn--primary' : 'btn--ghost'}" ${attr}="${_statementEsc(action.key)}"`
    + `${action.hidden ? ' hidden' : ''}${action.attrs ? ' ' + action.attrs : ''}>${_statementEsc(action.label)}</button>`).join('');
  dlg.innerHTML = `<h2 id="${titleId}">${_statementEsc(opts.title)}</h2>`
    + (opts.subtitle ? `<p class="stmt-sub">${_statementEsc(opts.subtitle)}</p>` : '')
    + opts.bodyHtml
    + `<div class="stmt-actions">${buttons}</div>`;
  document.body.appendChild(dlg);
  const binding = bindDialog(dlg, { opener: opts.opener ?? null, onClose: () => dlg.remove() });
  dlg.querySelector(`[${attr}="cancel"]`)?.addEventListener('click', () => dlg.close());
  if (opts.wire) opts.wire(dlg);
  binding.show();
  return dlg;
}

/**
 * Erro de `previsualizar`/`recalcular`/`aplicar`: mensagem, linhas do validador e o JSON lido.
 * As linhas citam saldos em centavos, sem símbolo monetário: `.prv` as mascara no modo
 * privacidade. O JSON bruto some por CSS (`.stmt-json-wrap`), ligado ou não depois do render.
 * @param {{ title: string, message: string, lines: string[], json: string|null }} view
 * @param {string} readJsonLabel rótulo do `<summary>` do JSON
 * @returns {string}
 */
function statementErrorHtml(view, readJsonLabel) {
  const lines = view.lines.length
    ? `<ul>${view.lines.map(line => `<li class="prv">${_statementEsc(line)}</li>`).join('')}</ul>` : '';
  const json = view.json === null ? ''
    : `<details class="stmt-json-wrap"><summary>${_statementEsc(readJsonLabel)}</summary>`
      + `<pre class="stmt-json" tabindex="0">${_statementEsc(view.json)}</pre></details>`;
  return `<div class="stmt-error"><h3>${_statementEsc(view.title)}</h3><p>${_statementEsc(view.message)}</p>${lines}${json}</div>`;
}

if (typeof window !== 'undefined') {
  window.openStatementDialog = openStatementDialog;
  window.statementErrorHtml = statementErrorHtml;
}
