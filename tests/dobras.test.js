'use strict';
require('./_setup');

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: key => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: key => { delete data[key]; },
  };
}

function freshDobras(storage) {
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  delete require.cache[require.resolve('../web/dobras.js')];
  return require('../web/dobras.js');
}

beforeEach(() => {
  delete globalThis.localStorage;
});

test('sem escolha salva get devolve undefined', () => {
  const Dobras = freshDobras(fakeStorage());
  assert.equal(Dobras.get('contas.fgts'), undefined);
});

test('set grava uma única entrada JSON e get lê de volta', () => {
  const storage = fakeStorage();
  const Dobras = freshDobras(storage);
  Dobras.set('contas.fgts', true);
  Dobras.set('contas.dividas', false);
  assert.deepEqual(Object.keys(storage.data), [Dobras.STORE_KEY]);
  assert.deepEqual(JSON.parse(storage.data[Dobras.STORE_KEY]), { 'contas.fgts': true, 'contas.dividas': false });
  assert.equal(freshDobras(storage).get('contas.fgts'), true);
});

test('storage que lança vale só a sessão, sem exceção', () => {
  const quebrado = {
    getItem() { throw new Error('bloqueado'); },
    setItem() { throw new Error('cheio'); },
    removeItem() { throw new Error('bloqueado'); },
  };
  const Dobras = freshDobras(quebrado);
  assert.equal(Dobras.get('a.b'), undefined);
  Dobras.set('a.b', true);
  assert.equal(Dobras.get('a.b'), true);
});

test('sem localStorage nenhum vale só a sessão', () => {
  const Dobras = freshDobras(undefined);
  Dobras.set('a.b', false);
  assert.equal(Dobras.get('a.b'), false);
});

test('JSON inválido ou de tipo errado é ignorado', () => {
  for (const lixo of ['{quebrado', '[1,2]', '"texto"', 'null']) {
    const Dobras = freshDobras(fakeStorage({ 'actualplus.dobras': lixo }));
    assert.equal(Dobras.get('a.b'), undefined, lixo);
    Dobras.set('a.b', true);
    assert.equal(Dobras.get('a.b'), true, lixo);
  }
});

test('valor que não é booleano é ignorado', () => {
  const Dobras = freshDobras(fakeStorage({ 'actualplus.dobras': '{"a.b":"sim"}' }));
  assert.equal(Dobras.get('a.b'), undefined);
});

test('migrate copia a chave antiga com prefixo, sem sobrescrever escolha nova, e a remove', () => {
  const storage = fakeStorage({ 'antiga': '{"irpf":true,"history":false,"adjust":true}' });
  const Dobras = freshDobras(storage);
  Dobras.set('holerite.adjust', false);
  Dobras.migrate('antiga', 'holerite');
  assert.equal(Dobras.get('holerite.irpf'), true);
  assert.equal(Dobras.get('holerite.history'), false);
  assert.equal(Dobras.get('holerite.adjust'), false);
  assert.equal(storage.getItem('antiga'), null);
});

test('migrate sem chave antiga ou com JSON inválido não faz nada', () => {
  const storage = fakeStorage({ 'ruim': '{x' });
  const Dobras = freshDobras(storage);
  Dobras.migrate('ausente', 'holerite');
  Dobras.migrate('ruim', 'holerite');
  assert.equal(storage.getItem(Dobras.STORE_KEY), null);
});

test('restore lê a chave legada até haver escolha na chave atual', t => {
  const Dobras = freshDobras(fakeStorage());
  class Element {
    attrs = new Map([['data-dobra', 'grupo.id'], ['data-dobra-legado', 'grupo.nome']]);
    getAttribute(name) { return this.attrs.get(name) ?? null; }
    hasAttribute(name) { return this.attrs.has(name); }
    setAttribute(name, value) { this.attrs.set(name, value); }
    querySelector() { return null; }
    closest() { return null; }
  }
  const previous = { Element: globalThis.Element, HTMLDetailsElement: globalThis.HTMLDetailsElement };
  Object.assign(globalThis, { Element, HTMLDetailsElement: class {} });
  t.after(() => Object.assign(globalThis, previous));
  const el = new Element();
  const root = /** @type {ParentNode} */ (/** @type {unknown} */ ({ querySelectorAll: () => [el] }));
  Dobras.set('grupo.nome', true);
  Dobras.restore(root);
  assert.equal(el.getAttribute('aria-expanded'), 'true');
  assert.equal(Dobras.get('grupo.id'), undefined);
  Dobras.set('grupo.id', false);
  Dobras.restore(root);
  assert.equal(el.getAttribute('aria-expanded'), 'false');
});
