'use strict';
// @ts-check
/* global window */

/**
 * @typedef {object} BindDialogOpts
 * @property {Element|null} [opener] recebe o foco de volta quando o diálogo fecha
 * @property {() => void} [onClose] limpeza do chamador (remover do DOM, zerar estado); roda uma vez
 * @property {boolean} [closeOnBackdrop] clique fora da caixa fecha (padrão: não)
 * @property {HTMLElement|string|null} [initialFocus] elemento (ou seletor) focado ao abrir
 * @property {boolean} [preventScroll] devolve o foco sem rolar o documento (padrão: rola)
 */

/**
 * Comportamento comum dos `<dialog>` modais: foco inicial, devolução do foco ao abridor,
 * Esc e clique fora. O Esc é o nativo (evento `cancel`), exceto quando uma confirmação
 * (`.overlay` de `confirmDialog`) está aberta dentro do diálogo: o Esc é dela.
 * @param {HTMLDialogElement} dlg
 * @param {BindDialogOpts} [opts]
 * @returns {{ show: () => void, close: (opts?: { refocus?: boolean }) => void }}
 */
function bindDialog(dlg, opts = {}) {
  const { opener = null, onClose, closeOnBackdrop = false, initialFocus = null, preventScroll = false } = opts;
  let finished = false;
  let refocus = true;

  function finish() {
    if (finished) return;
    finished = true;
    if (onClose) onClose();
    if (refocus && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll });
  }

  dlg.addEventListener('close', finish);
  dlg.addEventListener('cancel', event => {
    if (dlg.querySelector('.overlay')) event.preventDefault();
  });
  if (closeOnBackdrop) {
    dlg.addEventListener('click', event => {
      if (event.target !== dlg) return;
      const box = dlg.getBoundingClientRect();
      const inside = event.clientX >= box.left && event.clientX <= box.right
        && event.clientY >= box.top && event.clientY <= box.bottom;
      if (!inside) dlg.close();
    });
  }

  return {
    show() {
      finished = false;
      refocus = true;
      dlg.showModal();
      const target = typeof initialFocus === 'string' ? dlg.querySelector(initialFocus) : initialFocus;
      if (target instanceof HTMLElement) target.focus();
    },
    /** Fecha e limpa na hora (o evento `close` do navegador chega depois e não repete).
     * @param {{ refocus?: boolean }} [closeOpts] */
    close(closeOpts = {}) {
      refocus = closeOpts.refocus !== false;
      dlg.close();
      finish();
    },
  };
}

if (typeof window !== 'undefined') {
  window.bindDialog = bindDialog;
}
