'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { createLocaleContext } = require('../lib/i18n.js');

async function withServer(fn) {
  const server = /** @type {any} */ (createFakeServer(undefined, value => value, 'en'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { server.close(); }
}

test('screenshot server renders the English shell and page payload', async () => {
  const en = createLocaleContext('en');
  await withServer(async base => {
    const html = await (await fetch(base + '/')).text();
    assert.match(html, /<html lang="en">/);
    assert.match(html, new RegExp('data-locale-text="navigation:pages.contas">' + en.t('navigation:pages.contas') + '<'));
    assert.match(html, /href="\/static\/manifest\.json\?locale=en"/);
    assert.doesNotMatch(html, />Contas</);

    const payload = await (await fetch(base + '/api/page/dashboard')).json();
    assert.equal(payload.locale, 'en');
    assert.equal(payload.meta.navKey, 'dashboard');
  });
});

test('screenshot CLI exposes --locale=en and keeps pt-BR as the default', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'tools', 'screenshots', 'generate.js'), 'utf8');
  assert.match(source, /--locale=en/);
  assert.match(source, /assets', 'screenshots', 'en'/);
  assert.match(source, /site', 'assets', 'shots', 'en'/);
  assert.match(source, /createFakeServer\(fixtureSet, undefined, LOCALE\)/);
  assert.match(source, /const fixtureSet = HOLERITE_FLAG/);
});
