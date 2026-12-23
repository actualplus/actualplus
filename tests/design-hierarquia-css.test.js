'use strict';
require('./_setup');

// T7 estático: o chevron do <summary> no app.css contra o sprite do chrome.
// Os T7 renderizados ficam em design-hierarquia-browser.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('T7 · o chevron do <summary> é o mesmo traçado do chev-icon do sprite', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web/app.css'), 'utf8');
  const chrome = fs.readFileSync(path.join(ROOT, 'daemon/chrome.js'), 'utf8');
  const symbol = /<symbol id="chev-icon"[^>]*>\s*<path d="([^"]+)"/.exec(chrome);
  assert.ok(symbol, 'chev-icon sumiu do sprite');
  const before_ = /summary::before\s*\{([^}]*)\}/.exec(css);
  assert.ok(before_, 'summary::before sumiu do app.css');
  const paths = [...before_[1].matchAll(/path d='([^']+)'/g)].map((m) => m[1]);
  assert.equal(paths.length, 2, 'mask e -webkit-mask carregam o traçado');
  for (const d of paths) assert.equal(d, symbol[1], 'o chevron do summary divergiu do chev-icon');
  // O WebKit atual já esconde o triângulo com `list-style: none`; o Safari mais
  // antigo só com o pseudo-elemento próprio, que nenhum motor headless daqui
  // renderiza — por isso a regra é guardada pelo texto.
  assert.match(css, /summary::-webkit-details-marker\s*\{\s*display:\s*none;?\s*\}/);
});
