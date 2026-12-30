// @ts-check
'use strict';
/* privacy.js — modo privacidade: esconde todo valor monetário do frontend.
 *
 * Dono único do estado (localStorage + body.privacy-mode), da detecção, da
 * máscara e da restauração. Duas vias: `.prv` (explícita, para dinheiro sem
 * símbolo — grade compacta) e o padrão monetário (R$/US$).
 */
(function (factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    /** @type {any} */ (globalThis).Privacy = api;
    if (typeof document !== 'undefined') api.init();
  }
}(function () {
  'use strict';

  /** Valor monetário BRL/USD, com sinal opcional e sufixo compacto (mil/mi/bi).
   * O dígito é obrigatório: "R$" sozinho não é dinheiro. "$" isolado só conta
   * colado ao dígito (USD de formatAmount: "-$1,234.56"), não em "$HOME". */
  var MONEY_SOURCE = '[−+-]?(?:(?:R|US)\\$[ \\u00A0]*|\\$[ \\u00A0]?(?=\\d))\\d+(?:[.,]\\d+)*(?:\\s?(?:mil|mi|bi))?';
  var MONEY_RX = new RegExp(MONEY_SOURCE);
  var MONEY_RX_G = new RegExp(MONEY_SOURCE, 'g');

  /** @param {string|null} s @returns {boolean} */
  function isMoney(s) {
    return typeof s === 'string' && MONEY_RX.test(s);
  }

  /** Troca TODO dígito por "•" (elementos `.prv`, que só carregam valores).
   * @param {string|null} s @returns {string} */
  function maskText(s) {
    return String(s).replace(/\d/g, '\u2022');
  }

  /** Troca só os dígitos DENTRO de um valor monetário (texto/atributo misto).
   * @param {string|null} s @returns {string} */
  function maskMoneyIn(s) {
    return String(s).replace(MONEY_RX_G, function (m) {
      return m.replace(/\d/g, '\u2022');
    });
  }

  /** Rótulo acessível: valor puramente monetário vira o texto de valor oculto; misto
   * preserva o texto e troca só o trecho monetário.
   * @param {string|null} s @param {string} [hiddenValue] @returns {string} */
  function maskLabel(s, hiddenValue = 'Valor oculto') {
    var text = String(s);
    if (!isMoney(text)) return text;
    var rest = text.replace(MONEY_RX_G, ' ')
      .replace(/[\s()[\]{}<>:;,.!?–—*/\\|+-]/g, '');
    return rest === '' ? hiddenValue : text.replace(MONEY_RX_G, function () { return hiddenValue; });
  }

  var PRIVACY_KEY = 'actualplus-privacy';
  var ATTRS_MASKED = 'data-prv-masked';
  var VISUAL_ATTRS = ['data-tooltip', 'title'];
  var A11Y_ATTRS = ['aria-label', 'aria-description', 'alt'];
  var MANAGED_ATTRS = VISUAL_ATTRS.concat(A11Y_ATTRS);
  var SKIP_TAGS = { INPUT: 1, TEXTAREA: 1, SELECT: 1, SCRIPT: 1, STYLE: 1 };

  /** Campo que o app preenche com dinheiro. */
  var SECRET_FIELD = 'input[data-privacy-value]';
  var SECRET_TYPE = 'data-prv-type';
  var SECRET_AUTOCOMPLETE = 'data-prv-autocomplete';

  /** @type {WeakMap<Text, string>} */ var textOriginal = new WeakMap();
  /** @type {WeakMap<Element, Record<string, {original: string, masked: string}>>} */
  var attrState = new WeakMap();
  /** @type {MutationObserver|null} */ var observer = null;

  /** @param {Element|null} el @returns {boolean} */
  function _skip(el) {
    if (!el) return true;
    if (SKIP_TAGS[el.tagName]) return true;
    if (/** @type {HTMLElement} */ (el).isContentEditable) return true;
    return !!el.closest('[data-privacy-ignore]');
  }

  /** @param {Text} node */
  function _maskTextNode(node) {
    if (textOriginal.has(node)) return;
    var value = node.nodeValue;
    if (value == null || value === '') return;
    var parent = node.parentElement;
    if (_skip(parent)) return;
    var prv = parent && parent.closest('.prv');
    if (!prv && !isMoney(value)) return;
    textOriginal.set(node, value);
    node.nodeValue = prv ? maskText(value) : maskMoneyIn(value);
    (prv || /** @type {Element} */ (parent)).setAttribute(ATTRS_MASKED, '');
  }

  /** @param {Element} el @param {string} name @param {string} original @param {string} masked */
  function _storeAttr(el, name, original, masked) {
    var map = attrState.get(el);
    if (!map) { map = {}; attrState.set(el, map); }
    map[name] = { original: original, masked: masked };
  }

  /** @param {Element} el @param {string} name */
  function _forgetAttr(el, name) {
    var map = attrState.get(el);
    if (!map) return;
    delete map[name];
    if (Object.keys(map).length === 0) attrState.delete(el);
  }

  /** Sincroniza UM atributo gerenciado com o valor que está no DOM agora.
   * - valor monetário (do app) → guarda original+masked e escreve o masked;
   * - valor igual ao nosso masked → é o eco da nossa própria escrita, ignora;
   * - valor não monetário (do app) → esquece o original, o app manda;
   * - atributo ausente → esquece (o app removeu de propósito).
   * @param {Element} el @param {string} name @param {string|null} value */
  function _syncManagedAttr(el, name, value) {
    var map = attrState.get(el);
    var rec = map ? map[name] : undefined;
    if (value == null) {
      if (rec) _forgetAttr(el, name);
      return;
    }
    if (isMoney(value)) {
      var context = /** @type {any} */ (globalThis).Locale;
      var masked = VISUAL_ATTRS.indexOf(name) >= 0 ? maskMoneyIn(value)
        : maskLabel(value, context ? context.t('common:privacy.hiddenValue') : undefined);
      _storeAttr(el, name, value, masked);
      el.setAttribute(name, masked);
      return;
    }
    // Valor sem símbolo monetário dentro de `.prv` (a leitura invertida, por
    // exemplo) continua sendo dinheiro: o texto do tooltip é mascarado pelo
    // mesmo contrato do texto do elemento.
    if (VISUAL_ATTRS.indexOf(name) >= 0 && el.closest && el.closest('.prv')) {
      if (rec && value === rec.masked) return;
      var digits = maskText(value);
      _storeAttr(el, name, value, digits);
      el.setAttribute(name, digits);
      return;
    }
    if (!rec || value !== rec.masked) _forgetAttr(el, name);
  }

  /** Mascara os atributos de dinheiro de UM elemento. Atributo que o app mudou
   * para valor não monetário (ou removeu) deixa de ser restaurado no OFF.
   * @param {Element} el */
  function _maskElementAttrs(el) {
    if (el.closest('[data-privacy-ignore]')) return;
    // Campos editáveis preservam o valor digitado, mas descrições e rótulos
    // acessíveis do controle ainda podem conter dinheiro.
    var attrs = _skip(el) ? A11Y_ATTRS : MANAGED_ATTRS;
    attrs.forEach(function (name) {
      _syncManagedAttr(el, name, el.getAttribute(name));
    });
    if (attrState.has(el)) el.setAttribute(ATTRS_MASKED, '');
  }

  /** Com o modo ligado o campo vira senha: o valor não aparece e segue o mesmo
   * no envio. `new-password` impede o navegador de preencher o campo vazio com a
   * senha salva. @param {Element} el */
  function _maskField(el) {
    if (!el.hasAttribute('data-privacy-value') || el.hasAttribute(SECRET_TYPE)) return;
    el.setAttribute(SECRET_TYPE, el.getAttribute('type') || 'text');
    el.setAttribute(SECRET_AUTOCOMPLETE, el.getAttribute('autocomplete') || 'off');
    el.setAttribute('type', 'password');
    el.setAttribute('autocomplete', 'new-password');
  }

  /** @param {Element} el */
  function _restoreField(el) {
    var type = el.getAttribute(SECRET_TYPE);
    if (type == null) return;
    el.setAttribute('type', type);
    el.setAttribute('autocomplete', el.getAttribute(SECRET_AUTOCOMPLETE) || 'off');
    el.removeAttribute(SECRET_TYPE);
    el.removeAttribute(SECRET_AUTOCOMPLETE);
  }

  /** @param {Node} root @returns {Element} */
  function _scopeOf(root) {
    return root.nodeType === 1
      ? /** @type {Element} */ (root)
      : /** @type {Element} */ (document.body);
  }

  /** @param {Node} root @param {(node: Text) => void} fn */
  function _eachTextNode(root, fn) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var node;
    // eslint-disable-next-line no-cond-assign -- padrão idiomático do TreeWalker
    while ((node = walker.nextNode())) fn(/** @type {Text} */ (node));
  }

  /** Mascara dinheiro sob `root` — texto e atributos, inclusive no próprio
   * elemento raiz.
   * @param {Node} root */
  function apply(root) {
    if (!root) return;
    _eachTextNode(root, _maskTextNode);
    if (root.nodeType === 1) {
      _maskElementAttrs(/** @type {Element} */ (root));
      _maskField(/** @type {Element} */ (root));
    }
    var selector = MANAGED_ATTRS.map(function (a) { return '[' + a + ']'; }).join(',');
    _scopeOf(root).querySelectorAll(selector).forEach(_maskElementAttrs);
    _scopeOf(root).querySelectorAll(SECRET_FIELD).forEach(_maskField);
  }

  /** Restaura os atributos de UM elemento e remove a marca de máscara.
   * @param {Element} el */
  function _restoreElement(el) {
    var map = attrState.get(el);
    if (map) {
      Object.keys(map).forEach(function (name) {
        var rec = map[name];
        if (el.getAttribute(name) === rec.masked) el.setAttribute(name, rec.original);
      });
      attrState.delete(el);
    }
    el.removeAttribute(ATTRS_MASKED);
  }

  /** Restaura texto e atributos mascarados sob `root`, inclusive o próprio
   * elemento raiz.
   * @param {Node} root */
  function clear(root) {
    if (!root) return;
    _eachTextNode(root, function (node) {
      if (!textOriginal.has(node)) return;
      node.nodeValue = /** @type {string} */ (textOriginal.get(node));
      textOriginal.delete(node);
    });
    if (root.nodeType === 1) {
      _restoreElement(/** @type {Element} */ (root));
      _restoreField(/** @type {Element} */ (root));
    }
    _scopeOf(root).querySelectorAll('[' + ATTRS_MASKED + ']').forEach(_restoreElement);
    _scopeOf(root).querySelectorAll('[' + SECRET_TYPE + ']').forEach(_restoreField);
  }

  /** Chart.js pinta ticks/tooltips no <canvas> — fora da máscara de texto. Os
   * formatadores de web/charts.js já leem body.privacy-mode; só é preciso
   * forçar o re-render. */
  function _updateChartCanvases() {
    if (typeof window === 'undefined' || !(/** @type {any} */ (window)).Chart) return;
    document.querySelectorAll('canvas').forEach(function (cv) {
      var ch = (/** @type {any} */ (window)).Chart.getChart(cv);
      if (ch) ch.update('none');
    });
  }

  /** Indica se o modo privacidade está ligado. @returns {boolean} */
  function isOn() {
    return !!(typeof document !== 'undefined' && document.body
      && document.body.classList.contains('privacy-mode'));
  }

  /** @returns {string|null} */
  function _readStored() {
    try { return localStorage.getItem(PRIVACY_KEY); } catch { return null; }
  }

  /** Liga/desliga o modo; aplica ou restaura a máscara. @param {boolean} on */
  function setEnabled(on) {
    document.body.classList.toggle('privacy-mode', on);
    if (on) apply(document.body); else clear(document.body);
    _updateChartCanvases();
    if (!on) {
      var fit = (/** @type {any} */ (window)).fitMoney;
      if (typeof fit === 'function') fit(document);
    }
    var btn = document.getElementById('btn-privacy');
    if (!btn) return;
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    var context = /** @type {any} */ (window).Locale;
    btn.title = context
      ? context.t('navigation:' + (on ? 'showValues' : 'hideValues'))
      : (on ? 'Mostrar valores' : 'Ocultar valores');
    btn.setAttribute('aria-label', btn.title);
    var iconEye = document.getElementById('icon-eye');
    var iconEyeOff = document.getElementById('icon-eye-off');
    if (iconEye) iconEye.hidden = on;
    if (iconEyeOff) iconEyeOff.hidden = !on;
  }

  /** Alterna o modo e persiste a escolha. */
  function toggle() {
    var next = !isOn();
    try { localStorage.setItem(PRIVACY_KEY, next ? '1' : '0'); } catch { /* modo privado */ }
    setEnabled(next);
  }

  /** @param {MutationRecord[]} mutations */
  function _onMutations(mutations) {
    if (!isOn()) return;
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (m.type === 'attributes') {
        if (m.target.nodeType === 1) _maskElementAttrs(/** @type {Element} */ (m.target));
        continue;
      }
      var added = m.addedNodes;
      for (var j = 0; j < added.length; j++) {
        var node = added[j];
        if (node.nodeType === 3) _maskTextNode(/** @type {Text} */ (node));
        else if (node.nodeType === 1) apply(/** @type {Element} */ (node));
      }
    }
  }

  /** Liga o observer, o botão e o estado persistido. */
  function init() {
    if (typeof document === 'undefined' || observer) return;
    var btn = document.getElementById('btn-privacy');
    if (btn) btn.addEventListener('click', toggle);
    // body inteiro: dinheiro pode chegar fora de main.db-main (toast, modal).
    var scope = document.body;
    observer = new MutationObserver(_onMutations);
    observer.observe(scope, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: MANAGED_ATTRS,
    });
    setEnabled(_readStored() === '1');
  }

  return {
    isMoney: isMoney,
    maskText: maskText,
    maskMoneyIn: maskMoneyIn,
    maskLabel: maskLabel,
    MANAGED_ATTRS: MANAGED_ATTRS,
    isOn: isOn,
    apply: apply,
    clear: clear,
    setEnabled: setEnabled,
    toggle: toggle,
    init: init,
  };
}));
