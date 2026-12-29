/* login.js — mensagens da tela de senha. */
'use strict';
// @ts-check

(function () {
  var params = new URLSearchParams(window.location.search);
  var erro = document.getElementById('error-msg');
  var locale = /** @type {any} */ (window).Locale;
  /** @param {string} key @param {string|undefined} fallback */
  function message(key, fallback) { return locale ? locale.t('auth:' + key) : (fallback || ''); }
  if (erro && params.get('error') === '1') {
    erro.textContent = message('login.incorrect', erro.dataset.incorrect);
    erro.hidden = false;
  }
  if (erro && params.get('locked') === '1') {
    erro.textContent = message('login.locked', erro.dataset.locked);
    erro.hidden = false;
  }

  // Mostrar/Ocultar senha. O texto aberto só vive no próprio campo: nada é
  // guardado nem logado, e o envio volta o campo a `password` antes de sair —
  // gerenciador de senha e a página restaurada pelo "voltar" nunca o veem aberto.
  var field = /** @type {HTMLInputElement|null} */ (document.getElementById('password'));
  var toggle = document.getElementById('pw-toggle');
  var form = document.getElementById('login-form');
  /** @param {boolean} show */
  function setShown(show) {
    if (!field || !toggle) return;
    field.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(show));
    toggle.setAttribute('aria-label', locale
      ? locale.t(show ? 'auth:hidePassword' : 'auth:showPassword')
      : ((show ? toggle.dataset.hide : toggle.dataset.show) || ''));
    var iconShow = toggle.querySelector('.pw-icon-show');
    var iconHide = toggle.querySelector('.pw-icon-hide');
    if (iconShow) iconShow.toggleAttribute('hidden', show);
    if (iconHide) iconHide.toggleAttribute('hidden', !show);
  }
  if (field && toggle) {
    toggle.hidden = false;
    // Com o ponteiro, o foco fica no campo (quem clica está digitando); pelo
    // teclado, fica no botão, que é onde a pessoa está.
    toggle.addEventListener('mousedown', function (e) { e.preventDefault(); });
    toggle.addEventListener('click', function () { setShown(field.type === 'password'); });
    if (form) form.addEventListener('submit', function () { setShown(false); });
    window.addEventListener('pageshow', function () { setShown(false); });
  }

  // Acesso do demo: o bloco só existe no login da demonstração e o botão apenas
  // leva a senha fixa ao campo — o envio continua sendo o "Entrar". `type=button`
  // e sem chamada de submit garantem que nada sai antes da pessoa decidir.
  var demoFill = document.getElementById('demo-fill');
  if (demoFill && field) {
    demoFill.addEventListener('mousedown', function (e) { e.preventDefault(); });
    demoFill.addEventListener('click', function () {
      field.value = demoFill.getAttribute('data-password') || '';
      field.focus();
    });
  }

  // Alcance do servidor: só uma resposta dele prova — `navigator.onLine` diz
  // `true` em Wi-Fi sem a VPN. Mesma regra de web/app.js (que esta tela não carrega).
  var offline = document.getElementById('offline-msg');
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  var retry;
  var probing = false;
  // Uma sondagem por vez: `online`, `offline`, `visibilitychange` e o retry de
  // 15 s podem coincidir, e cada uma abre uma requisição ao servidor.
  function probe() {
    if (!offline || probing) return;
    var msg = offline;
    probing = true;
    clearTimeout(retry);
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 6000);
    // ap-lint-disable-next-line leitura-direta -- página de login não carrega lib/http.js; o pedido tem prazo próprio
    fetch('/api/ping', { cache: 'no-store', signal: ctrl.signal })
      .then(function () { msg.hidden = true; }, function () {
        msg.hidden = false;
        if (document.visibilityState === 'visible') retry = setTimeout(probe, 15000);
      })
      .finally(function () { clearTimeout(timer); probing = false; });
  }
  window.addEventListener('online', probe);
  window.addEventListener('offline', probe);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') probe();
  });
  probe();
})();
