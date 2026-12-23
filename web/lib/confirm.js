'use strict';
// @ts-check
/* global window, document */
var _confirmSequence = 0;

/**
 * @typedef {{ title: string, body?: string|Node, confirmLabel?: string,
 *             cancelLabel?: string, danger?: boolean }} ConfirmOpts
 */

/**
 * Show a modal confirmation dialog for heavy/irreversible actions, reusing
 * the `.overlay`/`.overlay-card` glass style (previously reserved CSS with
 * no markup consumer). Self-contained overlay: role, focus, Escape,
 * scrim-click.
 * @param {ConfirmOpts} opts
 * @returns {Promise<boolean>} resolves true if confirmed, false if cancelled
 */
function confirmDialog(opts) {
  return new Promise(function (resolve) {
    var title        = opts.title || '';
    var body         = opts.body;
    var confirmLabel = opts.confirmLabel || 'Confirmar';
    var cancelLabel  = opts.cancelLabel || 'Cancelar';
    var danger       = !!opts.danger;
    var previousFocus = /** @type {HTMLElement|null} */ (document.activeElement);

    var overlay = document.createElement('div');
    overlay.className = 'overlay';

    var card = document.createElement('div');
    card.className = 'overlay-card confirm-card';
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', title);

    card.innerHTML =
      '<p class="confirm-title">' + _esc(title) + '</p>' +
      '<div class="confirm-actions">' +
        '<button type="button" class="btn btn--ghost" data-confirm="cancel">' + _esc(cancelLabel) + '</button>' +
        '<button type="button" class="btn ' + (danger ? 'btn--danger btn--solid' : 'btn--primary') +
          '" data-confirm="ok">' + _esc(confirmLabel) + '</button>' +
      '</div>';

    var bodyContainer = null;
    if (body !== undefined && body !== null && body !== '') {
      bodyContainer = document.createElement('div');
      bodyContainer.className = 'small confirm-body';
      bodyContainer.id = 'confirm-body-' + (++_confirmSequence);
      card.setAttribute('aria-describedby', bodyContainer.id);
      if (typeof body === 'string') bodyContainer.textContent = body;
      else bodyContainer.appendChild(body);
      card.insertBefore(bodyContainer, card.querySelector('.confirm-actions'));
    }

    overlay.appendChild(card);
    // Um <dialog> modal cobre o resto da página: a confirmação entra nele para ficar acima.
    (document.querySelector('dialog[open]') || document.body).appendChild(overlay);

    var confirmBtn = /** @type {HTMLElement} */ (card.querySelector('[data-confirm="ok"]'));
    var cancelBtn  = /** @type {HTMLElement} */ (card.querySelector('[data-confirm="cancel"]'));
    (danger ? cancelBtn : confirmBtn).focus();

    var _done = false;
    function finish(result) {
      if (_done) return;
      _done = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (previousFocus && previousFocus.isConnected) previousFocus.focus();
      resolve(result);
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      if (e.key === 'Tab') {
        var controls = /** @type {HTMLElement[]} */ (Array.from(card.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')))
          .filter(function (el) { return el.tabIndex >= 0 && !el.hasAttribute('disabled') && el.getClientRects().length > 0; });
        var first = controls[0];
        var last = controls[controls.length - 1];
        if ((e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last) || !card.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    }
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) finish(false);
    });
    confirmBtn.addEventListener('click', function () { finish(true); });
    cancelBtn.addEventListener('click', function () { finish(false); });
    document.addEventListener('keydown', onKey);
  });
}

/** Minimal HTML escape (same logic as app.js `esc()`). @param {string} s @returns {string} */
function _esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

if (typeof window !== 'undefined') {
  window.confirmDialog = confirmDialog;
}
