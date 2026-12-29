'use strict';
// @ts-check
/**
 * _page-vm-harness.js — scripts clássicos de web/ num contexto node:vm, sem
 * navegador, para testar a lógica das páginas (política de cache, poll,
 * teardown, o que a página escreve) de forma determinística.
 *
 * O que é real: os scripts de web/ e os módulos compartilhados
 * (_shared-scripts.js), carregados do fonte. O que é falso, e programável pelo
 * teste: `fetch` (rotas por função, pedidos anotados), IndexedDB (em memória),
 * `localStorage`, relógio (`t.mock.timers`, quando `now` é dado), visibilidade
 * do documento, media queries, seleção de texto, `MutationObserver` de
 * atributos, entradas de `PerformanceObserver` e um DOM mínimo endereçado por
 * id — os ids vêm do HTML da página e de todo `innerHTML` que o script escreve.
 * Não há layout nem CSS. Seletores: só os simples (`#id`, `.classe`, `[attr]`,
 * `[attr="v"]`, tag) ou uma lista deles separada por vírgula; o resto lança.
 * `querySelector`/`querySelectorAll` procuram só na árvore montada por
 * `appendChild`/`prepend`/`insertBefore` — o HTML escrito por `innerHTML` ou
 * vindo do partial é endereçável por id, não por seletor. `focus()` move o
 * `document.activeElement`. Teste que depende do resto fica no navegador.
 *
 * Eventos de elemento não propagam: o teste dispara no elemento que tem o
 * ouvinte e, quando o script lê `ev.target`, diz qual é o alvo.
 *
 * Tudo que o harness responde (fetch, IndexedDB) assenta em microtarefas, e
 * nenhum timer corre sem `tick`: `settle()` drena tudo o que está pronto.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { SHARED_SCRIPTS, FMT_GLOBALS, UI_GLOBALS, exposeSharedGlobals } = require('./_shared-scripts.js');

const ROOT = path.join(__dirname, '..');

// ─── fetch ────────────────────────────────────────────────────────────────────

/**
 * @typedef {{url: string, method: string, headers: Record<string, string>, body: string|null}} FakeRequest
 * @typedef {{status?: number, headers?: Record<string, string>, body?: unknown}} FakeReply
 * @typedef {(req: FakeRequest) => FakeReply | Promise<FakeReply>} Route
 */

/**
 * Resposta com o que os scripts de web/ leem do `Response`. O corpo sai de
 * JSON.parse a cada leitura: o teste recebe cópias, nunca o objeto da rota.
 * @param {FakeReply} reply
 */
function fakeResponse({ status = 200, headers = {}, body = null }) {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const text = body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (/** @type {string} */ name) => lower.get(name.toLowerCase()) ?? null },
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

/** `init.headers` como objeto de nomes minúsculos. @param {any} init */
function requestHeaders(init) {
  const out = /** @type {Record<string, string>} */ ({});
  for (const [k, v] of Object.entries((init && init.headers) || {})) out[k.toLowerCase()] = String(v);
  return out;
}

/** `fetch` falso: anota cada pedido e pergunta à rota do teste o que responder. */
function createFetch() {
  /** @type {FakeRequest[]} */
  const requests = [];
  /** @type {Route} */
  let route = (req) => { throw new Error(`fetch sem rota no teste: ${req.method} ${req.url}`); };
  /**
   * A rota pode demorar para sempre (servidor que pendura): só o `signal` do
   * pedido a interrompe, com `AbortError`, como no navegador.
   * @param {string} url @param {any} [init]
   */
  const fetch = (url, init) => {
    const req = {
      url: String(url), method: (init && init.method) || 'GET', headers: requestHeaders(init),
      body: init && init.body != null ? String(init.body) : null,
    };
    requests.push(req);
    const signal = init && init.signal;
    return new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (signal && signal.aborted) { abort(); return; }
      if (signal) signal.addEventListener('abort', abort, { once: true });
      // A rota roda já, na chamada (como o fetch dispara o pedido na hora).
      let reply;
      try { reply = route(req); } catch (error) { reject(error); return; }
      Promise.resolve(reply)
        .then(r => resolve(fakeResponse(r)), reject)
        .finally(() => { if (signal) signal.removeEventListener('abort', abort); });
    });
  };
  return { fetch, requests, setRoute: (/** @type {Route} */ fn) => { route = fn; } };
}

// ─── IndexedDB ────────────────────────────────────────────────────────────────

/**
 * Resolve um pedido do IndexedDB numa microtarefa, como o navegador faz numa
 * tarefa: quem chamou sempre registra `onsuccess` antes.
 * @param {any} req @param {() => any} work @param {() => void} [after]
 */
function settleRequest(req, work, after) {
  queueMicrotask(() => {
    try {
      req.result = work();
      if (req.onsuccess) req.onsuccess({ target: req });
    } catch (error) {
      req.error = error;
      if (req.onerror) req.onerror({ target: req });
    }
    if (after) after();
  });
  return req;
}

/** Object store com chave por `keyPath`; guarda clones, como o IndexedDB. */
function createStore(/** @type {string} */ keyPath) {
  /** @type {Map<unknown, any>} */
  const records = new Map();
  return {
    keyPath,
    records,
    createIndex() {},
    /** @param {any} tx */
    api(tx) {
      const done = () => { if (tx.oncomplete) tx.oncomplete(); };
      return {
        get: (/** @type {unknown} */ key) => settleRequest({}, () => structuredClone(records.get(key)), done),
        put: (/** @type {any} */ record) => settleRequest({}, () => { records.set(record[keyPath], structuredClone(record)); }, done),
        clear: () => settleRequest({}, () => { records.clear(); }, done),
        getAllKeys: () => settleRequest({}, () => [...records.keys()], done),
        delete: (/** @type {unknown} */ key) => settleRequest({}, () => { records.delete(key); }, done),
      };
    },
  };
}

/** Banco aberto: os object stores e as transações sobre eles. */
function createDatabase() {
  /** @type {Map<string, ReturnType<typeof createStore>>} */
  const stores = new Map();
  return {
    stores,
    objectStoreNames: { contains: (/** @type {string} */ name) => stores.has(name) },
    /** @param {string} name @param {{keyPath: string}} opts */
    createObjectStore(name, opts) {
      const store = createStore(opts.keyPath);
      stores.set(name, store);
      return store;
    },
    transaction() {
      /** @type {any} */
      const tx = { oncomplete: null, onerror: null };
      tx.objectStore = (/** @type {string} */ name) => {
        const store = stores.get(name);
        if (!store) throw new Error(`object store inexistente: ${name}`);
        return store.api(tx);
      };
      return tx;
    },
    close() {},
  };
}

/** `indexedDB` em memória: open (com upgrade na criação) e deleteDatabase. */
function createIndexedDB() {
  /** @type {Map<string, ReturnType<typeof createDatabase>>} */
  const databases = new Map();
  return {
    databases,
    open(/** @type {string} */ name) {
      /** @type {any} */
      const req = { onupgradeneeded: null };
      queueMicrotask(() => {
        let db = databases.get(name);
        if (!db) {
          db = createDatabase();
          databases.set(name, db);
          req.result = db;
          if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        }
        settleRequest(req, () => db);
      });
      return req;
    },
    deleteDatabase(/** @type {string} */ name) {
      return settleRequest({}, () => { databases.delete(name); });
    },
  };
}

/** `localStorage` em memória. */
function createStorage() {
  /** @type {Map<string, string>} */
  const items = new Map();
  return {
    getItem: (/** @type {string} */ k) => (items.has(k) ? /** @type {string} */ (items.get(k)) : null),
    setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => { items.set(k, String(v)); },
    removeItem: (/** @type {string} */ k) => { items.delete(k); },
    clear: () => { items.clear(); },
  };
}


// ─── DOM por id ───────────────────────────────────────────────────────────────

const OPEN_TAG = /<([a-zA-Z][\w-]*)((?:\s[^>]*)?)>/g;
const ATTR = /\s([^\s=/>]+)(?:="([^"]*)")?/g;
const SELECT_BLOCK = /<select\b((?:\s[^>]*)?)>([\s\S]*?)<\/select>/g;
const OPTION_TAG = /<option\b((?:\s[^>]*)?)>/g;
const SIMPLE_SELECTOR = /^(?:#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|([a-z][\w-]*))$/;

/** `a="1" b` como Map. @param {string} attrs */
function parseAttrs(attrs) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const [, name, value] of attrs.matchAll(ATTR)) out.set(name, value ?? '');
  return out;
}

/** `data-foo-bar` → `fooBar`, a chave do `dataset`. @param {string} name */
const datasetKey = (name) => name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/**
 * O que os elementos de uma página dividem: registrar ids de um HTML e avisar
 * os observadores de mutação.
 * @typedef {{
 *   register: (html: string) => void,
 *   adopt: (el: FakeElement) => void,
 *   notify: (el: FakeElement, attr: string) => void,
 *   focus: (el: FakeElement) => void,
 *   isConnected: (el: FakeElement) => boolean,
 * }} Dom
 */

/** Elemento mínimo: texto, HTML, classe, `hidden`, atributos, ouvintes e seletor simples. */
class FakeElement {
  /** @param {Dom} dom @param {string} tag @param {string} [attrs] */
  constructor(dom, tag, attrs = '') {
    const parsed = parseAttrs(attrs);
    this._dom = dom;
    this.tagName = tag.toUpperCase();
    this.id = parsed.get('id') || '';
    this._className = parsed.get('class') || '';
    this.hidden = parsed.has('hidden');
    this.disabled = parsed.has('disabled');
    this.value = parsed.get('value') || '';
    this.title = parsed.get('title') || '';
    /** @type {Record<string, string>} */ this.dataset = {};
    /** @type {Record<string, string>} */ this.attributes = {};
    for (const [name, value] of parsed) {
      if (name.startsWith('data-')) this.dataset[datasetKey(name)] = value;
      else if (!['id', 'class', 'hidden', 'disabled', 'value'].includes(name)) this.attributes[name] = value;
    }
    this.style = { setProperty() {}, removeProperty() {} };
    /** @type {FakeElement[]} */ this.children = [];
    /** @type {FakeElement|null} */ this.parentElement = null;
    this.offsetHeight = 0;
    this.offsetWidth = 0;
    this.scrollTop = 0;
    this._text = '';
    this._html = '';
    /** @type {Map<string, Set<(ev: any) => void>>} */ this._listeners = new Map();
    /** @type {FakeElement|null} */ this._prev = null;
  }

  get className() { return this._className; }

  set className(value) { this._className = String(value); this._dom.notify(this, 'class'); }

  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }

  set textContent(value) { this._text = String(value ?? ''); this._html = ''; this.children = []; }

  get innerHTML() { return this._html; }

  /** O HTML escrito fica como texto; os ids dele passam a existir no documento. */
  set innerHTML(value) {
    this._html = String(value ?? '');
    this._text = '';
    this.children = [];
    this._dom.register(this._html);
  }

  /** Só 'afterbegin' (HTML escrito por innerHTML fica como string). */
  insertAdjacentHTML(/** @type {string} */ pos, /** @type {string} */ html) {
    if (pos !== 'afterbegin') throw new Error('insertAdjacentHTML: só afterbegin no harness');
    this.innerHTML = String(html) + this._html;
  }

  /** Primeiro elemento do HTML escrito: `insertAdjacentHTML('afterend')` nele cola o HTML logo depois do 1º `</div>`. */
  get firstElementChild() {
    const parent = this;
    return {
      insertAdjacentHTML(/** @type {string} */ pos, /** @type {string} */ html) {
        if (pos !== 'afterend') throw new Error('insertAdjacentHTML: só afterend no harness');
        const end = parent._html.indexOf('</div>') + '</div>'.length;
        parent.innerHTML = parent._html.slice(0, end) + html + parent._html.slice(end);
      },
    };
  }

  /** Irmão anterior desligado do documento: aceita escrita, sem efeito. */
  get previousElementSibling() {
    if (!this._prev) this._prev = new FakeElement(this._dom, 'span');
    return this._prev;
  }

  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    const set = (/** @type {string[]} */ names) => { this.className = names.join(' '); };
    return {
      contains: (/** @type {string} */ n) => list().includes(n),
      add: (/** @type {string} */ n) => { if (!list().includes(n)) set([...list(), n]); },
      remove: (/** @type {string} */ n) => set(list().filter(c => c !== n)),
      toggle: (/** @type {string} */ n, /** @type {boolean} */ on = !list().includes(n)) => {
        set(on ? [...list().filter(c => c !== n), n] : list().filter(c => c !== n));
        return on;
      },
    };
  }

  /** @param {FakeElement} child */
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    this._dom.adopt(child);
    return child;
  }

  /** @param {FakeElement} child */
  prepend(child) {
    child.parentElement = this;
    this.children.unshift(child);
    this._dom.adopt(child);
  }

  /** @param {FakeElement} child @param {FakeElement|null} ref */
  insertBefore(child, ref) {
    const i = ref ? this.children.indexOf(ref) : -1;
    child.parentElement = this;
    if (i < 0) this.children.push(child);
    else this.children.splice(i, 0, child);
    this._dom.adopt(child);
    return child;
  }

  /** No documento: veio do HTML da página ou foi pendurado no body. */
  get isConnected() { return this._dom.isConnected(this); }

  /** @param {FakeElement} node */
  contains(node) { return node === this || this.children.some(c => c.contains(node)); }

  /** @param {string} name @returns {string|null} */
  getAttribute(name) {
    if (name.startsWith('data-')) return this.dataset[datasetKey(name)] ?? null;
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className;
    return this.attributes[name] ?? null;
  }

  /** @param {string} name @param {unknown} value */
  setAttribute(name, value) {
    if (name.startsWith('data-')) this.dataset[datasetKey(name)] = String(value);
    else if (name === 'class') this._className = String(value);
    else this.attributes[name] = String(value);
    this._dom.notify(this, name);
  }

  /** @param {string} name */
  hasAttribute(name) { return this.getAttribute(name) !== null; }

  /** @param {string} name */
  removeAttribute(name) {
    if (name.startsWith('data-')) delete this.dataset[datasetKey(name)];
    else delete this.attributes[name];
    this._dom.notify(this, name);
  }

  /** Um seletor simples, ou uma lista deles; o resto lança, para o teste ir ao navegador. @param {string} selector */
  matches(selector) {
    return selector.split(',').some(one => this._matchesOne(one));
  }

  /** @param {string} selector */
  _matchesOne(selector) {
    const m = selector.trim().match(SIMPLE_SELECTOR);
    if (!m) throw new Error(`seletor fora do harness: "${selector}" — o teste que depende dele fica no navegador`);
    const [, id, cls, attr, attrValue, tag] = m;
    if (id) return this.id === id;
    if (cls) return this.classList.contains(cls);
    if (attr) return attrValue === undefined ? this.hasAttribute(attr) : this.getAttribute(attr) === attrValue;
    return this.tagName === tag.toUpperCase();
  }

  /** @param {string} selector @returns {FakeElement|null} */
  closest(selector) {
    for (let el = /** @type {FakeElement|null} */ (this); el; el = el.parentElement) {
      if (el.matches(selector)) return el;
    }
    return null;
  }

  /** @param {string} type @param {(ev: any) => void} fn */
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    /** @type {Set<(ev: any) => void>} */ (this._listeners.get(type)).add(fn);
  }

  /** @param {string} type @param {(ev: any) => void} fn */
  removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }

  /**
   * Chama os ouvintes deste elemento (sem propagar). `init` completa o evento,
   * ex.: `{ target }` quando o script lê o alvo do clique.
   * @param {string} type @param {Record<string, unknown>} [init]
   */
  dispatch(type, init = {}) {
    const event = {
      type, target: this, currentTarget: this, defaultPrevented: false,
      preventDefault() { event.defaultPrevented = true; }, stopPropagation() {}, ...init,
    };
    // Cópia, como no DOM: ouvinte que se remove no meio não pula o seguinte.
    for (const fn of Array.from(this._listeners.get(type) || [])) fn.call(this, event);
    return event;
  }

  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }

  /** Descendentes montados por appendChild/prepend/insertBefore, em ordem. @param {string} selector */
  querySelectorAll(selector) {
    /** @type {FakeElement[]} */
    const found = [];
    const walk = (/** @type {FakeElement} */ el) => {
      for (const child of el.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  /** @param {string} selector */
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  scrollIntoView() {}

  focus() { this._dom.focus(this); }
}

/**
 * `MutationObserver` de atributos: avisa numa microtarefa quando a classe ou um
 * atributo observado muda por `className`, `classList` ou `setAttribute`.
 * @param {Set<any>} live observadores conectados desta página
 */
function mutationObserverClass(live) {
  return class MutationObserver {
    /** @param {(records: any[], observer: any) => void} callback */
    constructor(callback) {
      this._callback = callback;
      /** @type {{target: FakeElement, opts: any}[]} */ this._targets = [];
    }

    /** @param {FakeElement} target @param {{attributes?: boolean, attributeFilter?: string[]}} opts */
    observe(target, opts) { live.add(this); this._targets.push({ target, opts }); }

    disconnect() { live.delete(this); this._targets = []; }

    takeRecords() { return []; }

    /** @param {FakeElement} el @param {string} name */
    _notify(el, name) {
      const hit = this._targets.some(({ target, opts }) => target === el && opts.attributes
        && (!opts.attributeFilter || opts.attributeFilter.includes(name)));
      if (hit) queueMicrotask(() => this._callback([{ type: 'attributes', attributeName: name, target: el }], this));
    }
  };
}

/** Valor inicial de cada `<select>` com id: a opção `selected`, ou a primeira. @param {string} source @param {Map<string, FakeElement>} byId */
function initSelects(source, byId) {
  for (const [, attrs, body] of source.matchAll(SELECT_BLOCK)) {
    const select = byId.get(parseAttrs(attrs).get('id') || '');
    if (!select) continue;
    const options = [...body.matchAll(OPTION_TAG)].map(([, a]) => parseAttrs(a));
    const chosen = options.find(o => o.has('selected')) || options[0];
    if (chosen) select.value = chosen.get('value') || '';
  }
}

/** `document` com os elementos endereçados por id. @param {string} html */
function createDocument(html) {
  /** @type {Map<string, FakeElement>} */
  const byId = new Map();
  /** @type {Set<any>} */
  const observers = new Set();
  /** @type {Dom} */
  const dom = {
    register(source) {
      for (const [, tag, attrs] of source.matchAll(OPEN_TAG)) {
        const id = parseAttrs(attrs).get('id');
        if (id) byId.set(id, new FakeElement(dom, tag, attrs));
      }
      initSelects(source, byId);
    },
    /** Elemento criado pelo script entra no documento: o id dele passa a valer. */
    adopt(el) { if (el.id) byId.set(el.id, el); },
    notify(el, attr) { observers.forEach(o => o._notify(el, attr)); },
    focus(el) { document.activeElement = el; },
    isConnected(el) {
      if (el.id && byId.get(el.id) === el) return true;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (p === document.body || p === document.documentElement) return true;
      }
      return false;
    },
  };
  dom.register(html);
  const events = new EventTarget();
  /** @type {any} */
  let selection = { isCollapsed: true, anchorNode: null, toString: () => '' };
  /** @type {any} */
  const document = {
    visibilityState: 'visible',
    hidden: false,
    activeElement: /** @type {FakeElement|null} */ (null),
    body: new FakeElement(dom, 'body'),
    documentElement: new FakeElement(dom, 'html'),
    getElementById: (/** @type {string} */ id) => byId.get(id) || null,
    createElement: (/** @type {string} */ tag) => new FakeElement(dom, tag),
    getSelection: () => selection,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
  document.activeElement = document.body;
  return {
    document,
    MutationObserver: mutationObserverClass(observers),
    /** @param {Record<string, unknown>} sel */
    setSelection(sel) { selection = { isCollapsed: true, anchorNode: null, toString: () => '', ...sel }; },
  };
}

// ─── Media queries e medições de recurso ─────────────────────────────────────

/** `matchMedia` cujas respostas o teste muda com `setMedia`. @param {(media: string) => boolean} initial */
function createMedia(initial) {
  /** @type {Map<string, any>} */
  const lists = new Map();
  /** @param {string} media */
  const matchMedia = (media) => {
    if (!lists.has(media)) {
      const list = Object.assign(new EventTarget(), { media, matches: initial(media) });
      lists.set(media, list);
    }
    return lists.get(media);
  };
  /** A janela passou a (não) casar com `media`: avisa quem escuta `change`. @param {string} media @param {boolean} matches */
  const setMedia = (media, matches) => {
    const list = matchMedia(media);
    if (list.matches === matches) return;
    list.matches = matches;
    list.dispatchEvent(Object.assign(new Event('change'), { matches, media }));
  };
  return { matchMedia, setMedia };
}

/**
 * `PerformanceObserver` que só recebe o que o teste entrega (`resourceTiming`):
 * no Node não há rede de verdade a medir.
 */
function createPerformanceObservers() {
  /** @type {Set<{types: string[], callback: (list: any, obs: any) => void}>} */
  const live = new Set();
  class PerformanceObserver {
    /** @param {(list: any, obs: any) => void} callback */
    constructor(callback) { this._entry = { types: /** @type {string[]} */ ([]), callback }; }

    /** @param {{type?: string, entryTypes?: string[]}} opts */
    observe(opts) {
      this._entry.types = opts.entryTypes || [/** @type {string} */ (opts.type)];
      live.add(this._entry);
    }

    disconnect() { live.delete(this._entry); }
  }
  /** Entrega entradas `resource` a quem observa. @param {...any} entries */
  const resourceTiming = (...entries) => {
    for (const obs of live) {
      if (obs.types.includes('resource')) obs.callback({ getEntries: () => entries }, null);
    }
  };
  return { PerformanceObserver, resourceTiming };
}

// ─── Navegação, Cache Storage e service worker ──────────────────────────────

const ORIGIN = 'http://localhost';

/**
 * `location` da página. Trocar de endereço por `assign`, `replace`, `reload` ou
 * `href =` fica anotado em `navigations` (no Node não há página nova a
 * carregar) e muda o endereço; `pathname` pode ser escrito direto pelo teste.
 */
class FakeLocation {
  /** @param {string} path */
  constructor(path) {
    this.origin = ORIGIN;
    this._url = new URL(path, ORIGIN);
    /** @type {{type: 'assign'|'replace'|'reload', url: string}[]} */
    this.navigations = [];
  }

  get href() { return this._url.href; }

  set href(url) { this.assign(url); }

  get pathname() { return this._url.pathname; }

  set pathname(value) { this._url.pathname = value; }

  get search() { return this._url.search; }

  get hash() { return this._url.hash; }

  /** @param {string} url */
  _go(url) { this._url = new URL(String(url), this._url); }

  /** @param {string} url */
  assign(url) { this.navigations.push({ type: 'assign', url: String(url) }); this._go(url); }

  /** @param {string} url */
  replace(url) { this.navigations.push({ type: 'replace', url: String(url) }); this._go(url); }

  reload() { this.navigations.push({ type: 'reload', url: this.href }); }
}

/** `history` ligado ao `location`: pushState/replaceState mudam o endereço. @param {FakeLocation} location */
function createHistory(location) {
  return {
    state: /** @type {unknown} */ (null),
    length: 1,
    /** @param {unknown} state @param {string} _title @param {string} [url] */
    pushState(state, _title, url) {
      this.state = state;
      this.length++;
      if (url != null) location._go(url);
    },
    /** @param {unknown} state @param {string} _title @param {string} [url] */
    replaceState(state, _title, url) {
      this.state = state;
      if (url != null) location._go(url);
    },
  };
}

/**
 * Cache Storage em memória (open/match/put/delete, keys), com chave pela URL
 * absoluta. Guarda a resposta como ela foi dada; use `fakeResponse` para semear.
 */
function createCacheStorage() {
  /** @type {Map<string, Map<string, any>>} */
  const stores = new Map();
  /** @param {string|{url: string}} req */
  const key = (req) => new URL(typeof req === 'string' ? req : req.url, ORIGIN).href;
  /** @param {Map<string, any>} entries */
  const cache = (entries) => ({
    match: async (/** @type {any} */ req) => entries.get(key(req)),
    put: async (/** @type {any} */ req, /** @type {any} */ res) => { entries.set(key(req), res); },
    delete: async (/** @type {any} */ req) => entries.delete(key(req)),
    keys: async () => [...entries.keys()].map(url => ({ url })),
  });
  return {
    open: async (/** @type {string} */ name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return cache(/** @type {Map<string, any>} */ (stores.get(name)));
    },
    has: async (/** @type {string} */ name) => stores.has(name),
    delete: async (/** @type {string} */ name) => stores.delete(name),
    keys: async () => [...stores.keys()],
  };
}

/**
 * `navigator.serviceWorker` para quem pede (`serviceWorker: true`): o registro
 * resolve e os eventos (`message`, `controllerchange`) são disparados pelo teste.
 */
function createServiceWorkerContainer() {
  /** @type {{url: string, options: unknown}[]} */
  const registrations = [];
  return Object.assign(new EventTarget(), {
    controller: null,
    registrations,
    /** @param {string} url @param {unknown} [options] */
    register(url, options) {
      registrations.push({ url, options });
      return Promise.resolve({ update: () => Promise.resolve() });
    },
  });
}

// ─── Contexto ─────────────────────────────────────────────────────────────────

/**
 * Globais de navegador que o contexto ganha. Os timers passam pelo global do
 * Node NA HORA da chamada, para o `t.mock.timers` valer dentro do contexto.
 * @param {Record<string, unknown>} fakes
 */
function browserGlobals(fakes) {
  const events = new EventTarget();
  return {
    navigator: { userAgent: 'node-vm-harness', platform: 'Linux x86_64', maxTouchPoints: 0, onLine: true },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    setTimeout: (/** @type {any[]} */ ...a) => /** @type {any} */ (setTimeout)(...a),
    clearTimeout: (/** @type {any} */ id) => clearTimeout(id),
    setInterval: (/** @type {any[]} */ ...a) => /** @type {any} */ (setInterval)(...a),
    clearInterval: (/** @type {any} */ id) => clearInterval(id),
    // web/app.js não é carregado: só o texto do aviso interessa a estes testes.
    mountErrorState: (/** @type {any} */ el, /** @type {string} */ message) => { el.textContent = message; },
    requestAnimationFrame: (/** @type {(t: number) => void} */ cb) => setTimeout(() => cb(performance.now()), 16),
    cancelAnimationFrame: (/** @type {any} */ id) => clearTimeout(id),
    queueMicrotask, structuredClone, performance, console,
    AbortController, DOMException, Event, CustomEvent, EventTarget, URL, URLSearchParams,
    ...fakes,
  };
}

/**
 * Um script de web/ inteiro (caminho) ou um TRECHO dele entre dois marcadores
 * do próprio fonte — para o que mora num arquivo que não carrega inteiro no Node
 * (web/app.js). O trecho falha alto se um marcador sumir, se repetir ou se o
 * código esperado (`contains`) sair dele: o teste nunca roda código fantasma.
 * @typedef {string | {file: string, from: string, to?: string, contains: string[]}} ScriptSpec
 */

/** @param {string} src @param {string} marker @param {string} file */
function uniqueIndex(src, marker, file) {
  const i = src.indexOf(marker);
  if (i < 0) throw new Error(`marcador "${marker}" não existe mais em ${file}: o trecho testado mudou — atualize o teste`);
  if (src.indexOf(marker, i + 1) >= 0) throw new Error(`marcador "${marker}" aparece mais de uma vez em ${file}`);
  return i;
}

/** @param {ScriptSpec} spec @returns {{source: string, filename: string, lineOffset: number}} */
function scriptSource(spec) {
  const read = (/** @type {string} */ file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
  if (typeof spec === 'string') return { source: read(spec), filename: spec, lineOffset: 0 };
  const { file, from, to, contains } = spec;
  if (!contains || !contains.length) {
    throw new Error(`trecho de ${file} sem \`contains\`: diga o que o teste espera encontrar nele`);
  }
  const src = read(file);
  const start = uniqueIndex(src, from, file);
  const end = to ? uniqueIndex(src, to, file) : src.length;
  if (end <= start) throw new Error(`em ${file}, o marcador "${to}" vem antes de "${from}"`);
  const slice = src.slice(start, end);
  const missing = contains.filter(name => !slice.includes(name));
  if (missing.length) {
    throw new Error(`o trecho de ${file} entre "${from}" e "${to ?? 'o fim'}" não tem mais `
      + `${missing.join(', ')} — o código mudou de lugar; atualize os marcadores`);
  }
  return { source: slice, filename: file, lineOffset: src.slice(0, start).split('\n').length - 1 };
}

/**
 * @typedef {{
 *   scripts: ScriptSpec[],
 *   html?: string,
 *   path?: string,
 *   shared?: boolean,
 *   now?: string,
 *   globals?: Record<string, unknown>,
 *   matchMedia?: (media: string) => boolean,
 *   serviceWorker?: boolean,
 * }} PageOptions
 */

/** Testes com o relógio falso já ligado: uma segunda página no mesmo teste divide o relógio. */
const clocked = new WeakSet();

/**
 * Monta a página: contexto vm com os globais falsos, os módulos compartilhados
 * (opcional) e os `scripts` do teste, nesta ordem.
 * @param {import('node:test').TestContext} t
 * @param {PageOptions} opts `scripts`/`html`: caminhos a partir da raiz do
 *   repositório (ou trechos, ver ScriptSpec); `path`: endereço inicial da
 *   página; `now`: liga o relógio falso (setTimeout, setInterval, Date) nessa
 *   hora; `globals`: o que mais o script espera do web/app.js (stubs do teste);
 *   `matchMedia`: resposta inicial de cada media query; `serviceWorker`: dá
 *   `navigator.serviceWorker` à página
 */
function loadPage(t, opts) {
  if (opts.now && !clocked.has(t)) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: new Date(opts.now) });
    clocked.add(t);
  }
  const html = opts.html ? fs.readFileSync(path.join(ROOT, opts.html), 'utf8') : '';
  const fake = createFetch();
  const doc = createDocument(html);
  const media = createMedia(opts.matchMedia || (() => false));
  const perf = createPerformanceObservers();
  const location = new FakeLocation(opts.path || '/');
  const sandbox = /** @type {any} */ (browserGlobals({
    document: doc.document,
    fetch: fake.fetch,
    indexedDB: createIndexedDB(),
    localStorage: createStorage(),
    caches: createCacheStorage(),
    location,
    history: createHistory(location),
    matchMedia: media.matchMedia,
    MutationObserver: doc.MutationObserver,
    PerformanceObserver: perf.PerformanceObserver,
  }));
  if (opts.serviceWorker) sandbox.navigator.serviceWorker = createServiceWorkerContainer();
  if (opts.now) sandbox.Date = Date;
  Object.assign(sandbox, opts.globals);
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const run = (/** @type {ScriptSpec} */ spec) => {
    const { source, filename, lineOffset } = scriptSource(spec);
    vm.runInContext(source, sandbox, { filename, lineOffset });
  };
  if (opts.shared) {
    SHARED_SCRIPTS.forEach(run);
    exposeSharedGlobals({ fmt: FMT_GLOBALS, ui: UI_GLOBALS }, sandbox);
  }
  // O shell de produção sempre publica `Locale`; sem ele os modelos UMD
  // localizados não montam no vm. O padrão é pt-BR, como no browser antigo.
  if (!sandbox.Locale) sandbox.Locale = require('../lib/i18n.js').createLocaleContext('pt-BR');
  // Como no chrome: a camada de rede (web/lib/http.js) vem antes das páginas.
  run('web/lib/http.js');
  opts.scripts.forEach(run);
  return { ...pageApi(t, sandbox, { fake, doc, media, perf }), run };
}

/**
 * O que o teste usa da página montada.
 * @param {import('node:test').TestContext} t @param {any} sandbox
 * @param {{fake: ReturnType<typeof createFetch>, doc: ReturnType<typeof createDocument>,
 *   media: ReturnType<typeof createMedia>, perf: ReturnType<typeof createPerformanceObservers>}} parts
 */
function pageApi(t, sandbox, { fake, doc, media, perf }) {
  /** Deixa assentar tudo o que já pode andar (microtarefas), sem mexer no relógio. */
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    window: sandbox,
    document: doc.document,
    localStorage: sandbox.localStorage,
    requests: fake.requests,
    /** Responde os próximos `fetch`. @param {Route} fn */
    route: fake.setRoute,
    /** @param {string} id @returns {FakeElement} */
    el(id) {
      const found = doc.document.getElementById(id);
      if (!found) throw new Error(`elemento #${id} não existe na página`);
      return found;
    },
    settle,
    /**
     * Deixa assentar o que já pode andar (e agendar os seus timers), avança o
     * relógio falso e deixa assentar o que os timers dispararam.
     * @param {number} ms
     */
    async tick(ms) {
      await settle();
      t.mock.timers.tick(ms);
      await settle();
    },
    /** O app foi escondido ou voltou à vista (`visibilitychange`). @param {'hidden'|'visible'} state */
    setVisibility(state) {
      doc.document.visibilityState = state;
      doc.document.hidden = state === 'hidden';
      doc.document.dispatchEvent(new Event('visibilitychange'));
    },
    setMedia: media.setMedia,
    /** O aparelho ganhou ou perdeu a rede (`online`/`offline`). @param {boolean} online */
    setOnline(online) {
      sandbox.navigator.onLine = online;
      sandbox.dispatchEvent(new Event(online ? 'online' : 'offline'));
    },
    /** Trocas de endereço feitas pela página (assign, replace, reload, href =). */
    navigations: sandbox.location.navigations,
    /** Seleção de texto do documento, ex. `{ isCollapsed: false, anchorNode: el }`. */
    setSelection: doc.setSelection,
    resourceTiming: perf.resourceTiming,
  };
}

module.exports = { loadPage, fakeResponse, ORIGIN };
