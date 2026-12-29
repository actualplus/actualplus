// @ts-check
'use strict';
/* dobras.js — lembra, por aparelho, o que o usuário recolheu ou expandiu.
 *
 * Convenção: `data-dobra="<tela>.<bloco>"` em um `<details>` ou em um botão com `aria-expanded`.
 * `data-dobra-padrao="aberto|fechado"` define o estado sem escolha salva (sem o atributo vale o que o
 * HTML já traz). `data-dobra-legado` consulta a chave anterior quando a atual ainda não foi gravada.
 * Em botão, o painel vem de `aria-controls` (`data-dobra-hidden` faz o painel usar também
 * o atributo `hidden`) e `data-dobra-container`, no ancestral, marca quem leva a classe `.open`.
 * `data-dobra-forcada` (ou `forceOpen`) abre o elemento por exigência do fluxo (erro de validação,
 * navegação até um campo): vale mais que a escolha salva e não é gravada como escolha; a próxima
 * ação do usuário sobre o elemento volta a ser gravada. O estado
 * vive em uma entrada JSON do localStorage; sem storage vale só a
 * sessão. Um observador reaplica o salvo a cada elemento inserido, então re-render não perde nada.
 */
(function (factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    /** @type {any} */ (globalThis).Dobras = api;
    if (typeof document !== 'undefined') api.init();
  }
}(function () {
  'use strict';

  var STORE_KEY = 'actualplus.dobras';
  var SELECTOR = '[data-dobra]';
  var FORCED_ATTR = 'data-dobra-forcada';
  /** @type {Record<string, boolean>} */
  var memory = {};
  /** Último estado aplicado ou gravado por elemento: evita gravar o padrão como se fosse escolha. */
  var known = new WeakMap();

  /** @returns {Record<string, boolean>} */
  function readAll() {
    try {
      var saved = JSON.parse(globalThis.localStorage.getItem(STORE_KEY) || '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return Object.assign({}, saved, memory);
    } catch { /* storage indisponível ou JSON inválido: vale a sessão */ }
    return Object.assign({}, memory);
  }

  /** @param {string} key @returns {boolean|undefined} */
  function get(key) {
    var value = readAll()[key];
    return typeof value === 'boolean' ? value : undefined;
  }

  /** @param {string} key @param {boolean} open */
  function set(key, open) {
    memory[key] = open;
    try {
      globalThis.localStorage.setItem(STORE_KEY, JSON.stringify(Object.assign({}, readAll(), memory)));
    } catch { /* sem storage: só a sessão */ }
  }

  /** Copia as escolhas de uma chave antiga (objeto JSON nome→boolean) para `<prefixo>.<nome>`,
   * sem sobrescrever escolha já gravada, e apaga a chave antiga.
   * @param {string} oldKey @param {string} prefix */
  function migrate(oldKey, prefix) {
    try {
      var raw = globalThis.localStorage.getItem(oldKey);
      if (raw === null) return;
      var old = JSON.parse(raw);
      if (old && typeof old === 'object') {
        Object.keys(old).forEach(function (name) {
          if (typeof old[name] === 'boolean' && get(prefix + '.' + name) === undefined) set(prefix + '.' + name, old[name]);
        });
      }
      globalThis.localStorage.removeItem(oldKey);
    } catch { /* storage indisponível ou JSON inválido: a chave antiga é ignorada */ }
  }

  /** @param {Element} el @returns {boolean} */
  function isOpen(el) {
    if (el instanceof HTMLDetailsElement) return el.open;
    return el.getAttribute('aria-expanded') === 'true';
  }

  /** @param {Element} el @param {boolean} open */
  function apply(el, open) {
    known.set(el, open);
    if (el instanceof HTMLDetailsElement) {
      if (el.open !== open) el.open = open;
      return;
    }
    el.setAttribute('aria-expanded', String(open));
    // Botão interno que espelha o estado da célula (controle de expansão da
    // grade): o leitor de tela o encontra na navegação por botões.
    var mirror = el.querySelector('[data-expanded-mirror]');
    if (mirror) mirror.setAttribute('aria-expanded', String(open));
    var container = el.closest('[data-dobra-container]');
    if (container) container.classList.toggle('open', open);
    var panelId = el.getAttribute('aria-controls');
    var panel = panelId ? document.getElementById(panelId) : null;
    if (!panel) return;
    panel.setAttribute('aria-hidden', String(!open));
    if (el.hasAttribute('data-dobra-hidden')) /** @type {HTMLElement} */ (panel).hidden = !open;
    // O painel nasce `aria-hidden` e prepareTooltipTargets ignora esse conteúdo:
    // refaz os alvos ao abrir e limpa o `tabindex` ao fechar.
    var prepare = /** @type {any} */ (globalThis).prepareTooltipTargets;
    if (typeof prepare === 'function') prepare(panel);
  }

  /** @param {Element} el @returns {boolean} */
  function initialState(el) {
    if (el.hasAttribute(FORCED_ATTR)) return true;
    var key = el.getAttribute('data-dobra') || '';
    var legacy = el.getAttribute('data-dobra-legado');
    var saved = get(key) ?? (legacy ? get(legacy) : undefined);
    if (saved !== undefined) return saved;
    var fallback = el.getAttribute('data-dobra-padrao');
    if (fallback === 'aberto') return true;
    if (fallback === 'fechado') return false;
    return isOpen(el);
  }

  /** Aplica o estado salvo (ou o padrão) em `root` e nos descendentes marcados.
   * @param {ParentNode} root */
  function restore(root) {
    var list = Array.from(root.querySelectorAll(SELECTOR));
    if (root instanceof Element && root.matches(SELECTOR)) list.unshift(root);
    list.forEach(function (el) { apply(el, initialState(el)); });
  }

  /** Grava a escolha do usuário se o estado mudou em relação ao último aplicado.
   * @param {Element|null} el */
  function record(el) {
    var target = el && el.closest ? el.closest(SELECTOR) : null;
    if (!target) return;
    var open = isOpen(target);
    if (known.get(target) === open) return;
    known.set(target, open);
    target.removeAttribute(FORCED_ATTR);
    set(target.getAttribute('data-dobra') || '', open);
  }

  /** Abre `el` por exigência do fluxo, acima da escolha salva e sem gravá-la.
   * @param {Element|null} el */
  function forceOpen(el) {
    if (!el) return;
    el.setAttribute(FORCED_ATTR, '');
    apply(el, true);
  }

  function init() {
    restore(document);
    // `toggle` não borbulha: captura. O resto (botões) lê o estado depois das delegações da página.
    document.addEventListener('toggle', function (e) {
      if (e.target instanceof HTMLDetailsElement) record(e.target);
    }, true);
    var afterClick = function (/** @type {Event} */ e) {
      var target = /** @type {Element} */ (e.target);
      var el = target && target.closest ? target.closest('[data-dobra]:not(details)') : null;
      if (el) record(el);
    };
    document.addEventListener('click', afterClick);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') afterClick(e);
    });
    new MutationObserver(function (records) {
      records.forEach(function (r) {
        r.addedNodes.forEach(function (node) { if (node instanceof Element) restore(node); });
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  return { STORE_KEY: STORE_KEY, get: get, set: set, migrate: migrate, restore: restore, record: record, forceOpen: forceOpen,
    init: init };
}));
