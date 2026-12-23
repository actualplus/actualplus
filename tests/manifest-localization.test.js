// @ts-check
'use strict';
const setup = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestServer, req } = require('./_http-helpers.js');
const { createLocaleContext } = require('../lib/i18n.js');

const BASE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'web', 'manifest.json'), 'utf8'));

test.afterEach(() => setup.writeParameters());

test('manifest is localized without changing the installed PWA identity', async t => {
  setup.writeParameters({ localization: { locale: 'en' } });
  const { port, stop } = await startTestServer();
  t.after(stop);

  const seen = [];
  for (const locale of /** @type {Array<'en'|'pt-BR'>} */ (['en', 'pt-BR'])) {
    const context = createLocaleContext(locale);
    const response = await req(port, `/static/manifest.json?locale=${locale}`);
    assert.equal(response.status, 200);
    assert.match(String(response.headers['content-type']), /application\/manifest\+json/);
    assert.equal(response.headers['content-language'], locale);
    assert.match(String(response.headers.vary), /Accept-Language/);
    const manifest = JSON.parse(response.body);
    assert.equal(manifest.lang, locale);
    assert.equal(manifest.description, context.t('navigation:description'));
    for (const key of ['id', 'start_url', 'scope', 'name', 'short_name', 'theme_color', 'background_color', 'display', 'icons']) {
      assert.deepEqual(manifest[key], /** @type {any} */ (BASE)[key], key + ' muda a identidade instalada');
    }
    seen.push({ locale, body: response.body, etag: response.headers.etag });
  }
  assert.notEqual(seen[0].body, seen[1].body, 'os dois idiomas precisam de manifest diferente');
  assert.notEqual(seen[0].etag, seen[1].etag, 'o ETag não pode reutilizar o corpo do outro idioma');

  // A preferência da instância manda; o navegador só decide no primeiro acesso.
  const configured = await req(port, '/static/manifest.json', { headers: { 'accept-language': 'pt-BR,pt;q=0.9' } });
  assert.equal(JSON.parse(configured.body).lang, 'en');
  const invalid = await req(port, '/static/manifest.json?locale=fr');
  assert.equal(JSON.parse(invalid.body).lang, 'en', 'locale não suportado cai na preferência confirmada');
});

test('shell, login and first password point at the manifest of their own language', async t => {
  setup.writeParameters({ localization: { locale: 'en' } });
  const { port, stop } = await startTestServer();
  t.after(stop);

  const dashboard = await req(port, '/');
  assert.match(dashboard.body, /<link rel="manifest" href="\/static\/manifest\.json\?locale=en">/);
  const login = await req(port, '/login');
  assert.match(login.body, /<link rel="manifest" href="\/static\/manifest\.json\?locale=en">/);
  const first = await req(port, '/primeira-senha', { headers: { accept: 'text/html' } });
  assert.equal(first.status, 302, 'sem sessão a primeira senha volta ao login');
  const firstTemplate = fs.readFileSync(path.join(__dirname, '..', 'web', 'primeira-senha.html'), 'utf8');
  assert.match(firstTemplate, /<link rel="manifest" href="\/static\/manifest\.json\?locale=\{\{locale\}\}">/);
});
