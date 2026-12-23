// @ts-check
'use strict';
require('./_setup');

/**
 * fitMoney — compactação bidirecional dos valores que estouram a largura do
 * cabeçalho. O teste carrega o TRECHO REAL de web/app.js (parseMoney +
 * fitMoney) num vm, com o formatBRLCompact da fonte única (lib/format-shared.js)
 * e um modelo de largura determinístico (8px por caractere). A medição
 * scrollWidth/clientWidth é o único mock — toda a lógica de parse, compactação,
 * restauração e gestão do title é a do app.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Fmt = require('../lib/format-shared.js');

/**
 * Elemento de DOM com largura determinística: 8px por caractere de textContent.
 * Modela só o que fitMoney toca — textContent, title, children,
 * scrollWidth/clientWidth e removeAttribute('title').
 */
class FakeEl {
  /** @param {string} text @param {number} clientWidth */
  constructor(text, clientWidth) {
    this.textContent = text;
    this._clientWidth = clientWidth;
    this.title = '';
    this.children = [];
  }
  /** @returns {number} */
  get scrollWidth() { return this.textContent.length * 8; }
  /** @returns {number} */
  get clientWidth() { return this._clientWidth; }
  /** @param {string} name */
  removeAttribute(name) { if (name === 'title') this.title = ''; }
}

/** Extrai e expõe o trecho real parseMoney + fitMoney de web/app.js. */
function loadFitMoney(localeContext) {
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  const start = appJs.indexOf('function parseMoney(');
  const end = appJs.indexOf('// fitMoney mede largura real do texto');
  if (start < 0 || end < 0) throw new Error('bloco do fitMoney não encontrado em web/app.js');
  /** @type {any} */
  const context = {
    window: { Fmt, Locale: localeContext ? { fmt: Fmt.createForLocale(localeContext) } : undefined },
    HTMLElement: FakeEl,
  };
  vm.runInNewContext(
    appJs.slice(start, end) + '\nglobalThis.__fitMoneyTest = { fitMoney };',
    context,
    { filename: 'web/app.js#fitMoney' },
  );
  return /** @type {{ fitMoney: Function }} */ context.__fitMoneyTest;
}

const { fitMoney } = loadFitMoney();

/** @param {string} text @param {number} clientWidth @returns {FakeEl} */
function el(text, clientWidth) { return new FakeEl(text, clientWidth); }

/** Roda fitMoney sobre um único alvo, com a largura dada. */
function runFit(target, clientWidth) {
  target._clientWidth = clientWidth;
  fitMoney({ querySelectorAll: () => [target] });
}

test('valor que estoura é compactado e guarda o cheio no title', () => {
  const target = el('R$ 11.900.000,00', 100);
  runFit(target, 100);
  assert.equal(target.textContent, 'R$\u00A011,9\u00A0mi');
  assert.equal(target.title, 'R$ 11.900.000,00');
});

test('valor compactado volta ao cheio quando passa a caber, e o title sai', () => {
  const target = el('R$ 11.900.000,00', 100);
  runFit(target, 100);
  assert.equal(target.textContent, 'R$\u00A011,9\u00A0mi');
  runFit(target, 200);
  assert.equal(target.textContent, 'R$ 11.900.000,00');
  assert.equal(target.title, '');
});

test('compacta de novo quando a largura volta a apertar', () => {
  const target = el('R$ 11.900.000,00', 200);
  runFit(target, 200);
  assert.equal(target.textContent, 'R$ 11.900.000,00');
  assert.equal(target.title, '');
  runFit(target, 100);
  assert.equal(target.textContent, 'R$\u00A011,9\u00A0mi');
  assert.equal(target.title, 'R$ 11.900.000,00');
});

test('valor que já cabe não muda e não ganha title', () => {
  const target = el('R$ 1.234,56', 500);
  runFit(target, 500);
  assert.equal(target.textContent, 'R$ 1.234,56');
  assert.equal(target.title, '');
});

test('texto que estoura mas não é dinheiro fica intacto', () => {
  const target = el('x'.repeat(20), 100);
  runFit(target, 100);
  assert.equal(target.textContent, 'x'.repeat(20));
  assert.equal(target.title, '');
});

test('rótulo antes do valor é preservado na compactação', () => {
  const target = el('meta R$ 2.000.000,00', 100);
  runFit(target, 100);
  assert.equal(target.textContent, 'meta R$\u00A02\u00A0mi');
  assert.equal(target.title, 'meta R$ 2.000.000,00');
});

test('sinal negativo sobrevive à compactação', () => {
  const target = el('−R$ 11.900.000,00', 100);
  runFit(target, 100);
  assert.equal(target.textContent, '−R$\u00A011,9\u00A0mi');
  assert.equal(target.title, '−R$ 11.900.000,00');
});

test('valor USD é compactado com o símbolo USD', () => {
  const target = el('$1,234,567.89', 100);
  runFit(target, 100);
  assert.equal(target.textContent, 'US$\u00A01,23\u00A0mi');
  assert.equal(target.title, '$1,234,567.89');
});

test('elemento com filhos (markup aninhado) não é tocado', () => {
  const target = el('R$ 11.900.000,00', 100);
  target.children = [{}];
  runFit(target, 100);
  assert.equal(target.textContent, 'R$ 11.900.000,00');
  assert.equal(target.title, '');
});

test('nó que não é HTMLElement é ignorado', () => {
  const node = {
    textContent: 'R$ 11.900.000,00', title: '', children: [],
    scrollWidth: 999, clientWidth: 100, removeAttribute() {},
  };
  fitMoney({ querySelectorAll: () => [node] });
  assert.equal(node.textContent, 'R$ 11.900.000,00');
});

test('compactação localizada conserva moeda, prefixo, sinal positivo e restaura centavos', () => {
  const { createLocaleContext } = require('../lib/i18n');
  for (const locale of ['pt-BR', 'en']) {
    const ctx = createLocaleContext(locale);
    const fmt = Fmt.createForLocale(ctx);
    const localFit = loadFitMoney(ctx).fitMoney;
    for (const currency of ['BRL', 'USD']) {
      for (const cents of [123456789, -123456789]) {
        const full = 'target ' + fmt.fmtSigned(cents, { plus: true, fmt: currency === 'USD' ? fmt.fmtUSD : fmt.fmtBRL });
        const target = el(full, 60);
        const root = { querySelectorAll: () => [target] };
        localFit(root);
        assert.equal(target.title, full);
        assert.ok(target.textContent.startsWith('target ' + (cents > 0 ? '+' : '−')));
        assert.ok(target.textContent.includes(currency === 'USD' ? 'US$' : 'R$'));
        assert.ok(target.textContent.endsWith(locale === 'en' ? 'M' : 'mi'));
        target._clientWidth = 500;
        localFit(root);
        assert.equal(target.textContent, full);
        assert.equal(target.title, '');
      }
    }
  }
});
