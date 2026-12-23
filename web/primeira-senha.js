/* primeira-senha.js — validação no cliente e Mostrar/Ocultar senha da tela de criação.
   O servidor continua validando tudo: aqui só se evita a ida e volta com os campos vazios. */
'use strict';
// @ts-check

(function () {
  var form = /** @type {HTMLFormElement|null} */ (document.getElementById('first-password-form'));
  var field = /** @type {HTMLInputElement|null} */ (document.getElementById('password'));
  var confirmField = /** @type {HTMLInputElement|null} */ (document.getElementById('confirm'));
  var toggle = document.getElementById('pw-toggle');
  var error = form && form.querySelector('.error');
  var locale = /** @type {any} */ (window).Locale;
  if (!form || !field || !confirmField || !toggle || !error) return;

  /** @param {string} key @param {string} dataName */
  function message(key, dataName) {
    return locale ? locale.t('auth:createPassword.' + key) : (form.dataset[dataName] || '');
  }

  /** @param {HTMLInputElement} target @param {string} key @param {string} dataName */
  function fail(target, key, dataName) {
    error.textContent = message(key, dataName);
    error.setAttribute('data-locale-text', 'auth:createPassword.' + key);
    field.removeAttribute('aria-invalid');
    confirmField.removeAttribute('aria-invalid');
    target.setAttribute('aria-invalid', 'true');
    target.focus();
  }

  function clear() {
    error.textContent = '';
    error.removeAttribute('data-locale-text');
    field.removeAttribute('aria-invalid');
    confirmField.removeAttribute('aria-invalid');
  }

  var submit = /** @type {HTMLButtonElement|null} */ (form.querySelector('button[type=submit]'));
  var saving = false;

  // Um 2º envio concorrente seria recusado pelo servidor; o botão fica bloqueado
  // até a resposta chegar. A página restaurada pelo "voltar" o libera.
  function markSaving() {
    saving = true;
    if (!submit) return;
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
  }
  window.addEventListener('pageshow', function () {
    saving = false;
    if (!submit) return;
    submit.disabled = false;
    submit.removeAttribute('aria-busy');
  });

  form.addEventListener('submit', function (e) {
    var password = field.value;
    if (password.length < 12) fail(field, 'tooShort', 'tooShort');
    else if (password !== confirmField.value) fail(confirmField, 'mismatch', 'mismatch');
    else {
      if (saving) { e.preventDefault(); return; }
      setShown(false);
      markSaving();
      return;
    }
    e.preventDefault();
  });
  field.addEventListener('input', clear);
  confirmField.addEventListener('input', clear);

  // Mostrar/Ocultar senha, no mesmo padrão do login: abre os dois campos de uma vez
  // e o envio (ou a página restaurada pelo "voltar") os devolve a `password`.
  /** @param {boolean} show */
  function setShown(show) {
    field.type = confirmField.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(show));
    toggle.setAttribute('aria-label', locale
      ? locale.t(show ? 'auth:hidePassword' : 'auth:showPassword')
      : ((show ? toggle.dataset.hide : toggle.dataset.show) || ''));
    var iconShow = toggle.querySelector('.pw-icon-show');
    var iconHide = toggle.querySelector('.pw-icon-hide');
    if (iconShow) iconShow.toggleAttribute('hidden', show);
    if (iconHide) iconHide.toggleAttribute('hidden', !show);
  }
  toggle.hidden = false;
  toggle.addEventListener('mousedown', function (e) { e.preventDefault(); });
  toggle.addEventListener('click', function () { setShown(field.type === 'password'); });
  window.addEventListener('pageshow', function () { setShown(false); });
})();
