'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveInstallation, requestLocaleContext, configuredLocale } = require('../lib/localization.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');
const { validateParameters } = require('../config/config-schema.js');
const { readForEditor, applyEdit } = require('../config/config-editor.js');
const { loadParameters, saveParameters } = require('../lib/parameters.js');
const config = require('../config/config.js');
const setup = require('./_setup');

/** @type {import('../lib/parameters.js').LoadResult} */
const missing = { data: null, problem: 'missing', error: 'missing' };
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-localization-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('empty volume has a durable first-access marker; language detection never writes parameters', t => {
  const dir = temporary(t);
  const initial = resolveInstallation(missing, dir, false);
  assert.deepEqual(initial, { locale: 'pt-BR', firstAccess: true });
  assert.equal(requestLocaleContext(initial, 'en-US').locale, 'en');
  assert.equal(requestLocaleContext(initial, 'pt-PT').locale, 'pt-BR');
  fs.writeFileSync(path.join(dir, 'frontend-credentials.json'), '{}');
  assert.deepEqual(resolveInstallation(missing, dir, false), initial, 'credentials created later do not consume first access');
  assert.equal(fs.existsSync(path.join(dir, 'parameters.json')), false);
  assert.equal(fs.statSync(path.join(dir, 'actualplus.sqlite')).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(dir, 'installation.json')), false, 'o registro mora no banco');
});

test('a missing file with prior installation evidence or legacy password is recovery', t => {
  for (const evidence of ['state.json', 'frontend-credentials.json', 'preferences.json']) {
    const dir = temporary(t);
    fs.writeFileSync(path.join(dir, evidence), '{}');
    const result = resolveInstallation(missing, dir, false);
    assert.deepEqual(result, { locale: 'pt-BR', firstAccess: false });
    assert.equal(requestLocaleContext(result, 'en').locale, 'pt-BR');
  }
  assert.equal(resolveInstallation(missing, temporary(t), true).firstAccess, false);
});

test('invalid, unreadable or corrupt installation metadata never count as first access', t => {
  for (const problem of /** @type {const} */ (['invalid', 'unreadable'])) {
    const dir = temporary(t);
    resolveInstallation(missing, dir, false);
    assert.equal(resolveInstallation({ ...missing, problem }, dir, false).firstAccess, false);
    assert.equal(resolveInstallation(missing, dir, false).firstAccess, false);
  }
  for (const marker of ['{bad', 'null', '{}', '{"version":1,"locale":"fr","firstAccess":true}']) {
    const dir = temporary(t);
    fs.writeFileSync(path.join(dir, 'installation.json'), marker);
    assert.deepEqual(resolveInstallation(missing, dir, false), { locale: 'pt-BR', firstAccess: false });
    const configured = { data: { localization: { locale: 'en' } }, problem: null, error: null };
    assert.equal(resolveInstallation(configured, dir, false).locale, 'en');
  }
});

test('existing parameters without language stay Portuguese; explicit language survives file loss and restart', t => {
  const dir = temporary(t);
  const loaded = { data: {}, problem: null, error: null };
  assert.deepEqual(resolveInstallation(loaded, dir, false), { locale: 'pt-BR', firstAccess: false });
  loaded.data = { localization: { locale: 'en' } };
  assert.equal(resolveInstallation(loaded, dir, false).locale, 'en');
  const recovered = resolveInstallation({ ...missing, problem: 'invalid' }, dir, false);
  assert.deepEqual(recovered, { locale: 'en', firstAccess: false });
  assert.equal(requestLocaleContext(recovered, 'pt-BR').locale, 'en');
  assert.deepEqual(resolveInstallation(missing, dir, false), recovered);
});

test('language save is canonical, retains financial values and changes live config only on success', () => {
  setup.writeParameters();
  const editable = readForEditor();
  const before = loadParameters().data;
  assert.equal(applyEdit({ ...editable.values, localization: { locale: 'en' } }).ok, true);
  assert.equal(config.localization.locale, 'en');
  const after = loadParameters().data;
  delete after.localization;
  assert.deepEqual(after, before);
  const english = fs.readFileSync(config.parametersFile(), 'utf8');
  assert.equal(applyEdit({ ...readForEditor().values, localization: { locale: 'fr' } }).ok, false);
  assert.equal(config.localization.locale, 'en');
  assert.equal(fs.readFileSync(config.parametersFile(), 'utf8'), english);
  config.reloadParameters();
  assert.equal(config.localization.locale, 'en');
  assert.equal(applyEdit({ ...readForEditor().values, localization: { locale: 'pt_BR' } }).ok, true);
  assert.equal(config.localization.locale, 'pt-BR');
  assert.equal(loadParameters().data.localization.locale, 'pt-BR');
  assert.equal(JSON.parse(fs.readFileSync(config.parametersFile(), 'utf8')).localization.locale, 'pt-BR');
});

test('configured languages have a closed domain, with pt_BR as the compatibility spelling', () => {
  for (const locale of ['en', 'pt-BR', 'pt_BR']) {
    assert.equal(validateParameters({ ...setup.baseParameters(), localization: { locale } }).length, 0);
    assert.ok(configuredLocale(locale));
  }
  for (const locale of ['en-US', 'pt', 'fr', 42]) {
    assert.ok(validateParameters({ ...setup.baseParameters(), localization: { locale } }).some(e => e.path === 'localization.locale'));
    assert.equal(configuredLocale(locale), null);
  }
  saveParameters({ localization: { locale: 'pt_BR' } });
  assert.equal(loadParameters().data.localization.locale, 'pt-BR');
});

test('authentication templates have no unresolved keys, escape interpolation once and keep form contracts', () => {
  for (const locale of ['en', 'pt-BR']) {
    const context = createLocaleContext(locale);
    for (const file of ['login.html', 'primeira-senha.html']) {
      const html = localizeTemplate(fs.readFileSync(path.join(__dirname, '../web', file), 'utf8'), context);
      assert.match(html, new RegExp('<html lang="' + locale + '">'));
      assert.doesNotMatch(html, /\{\{|<script>|<script\s+(?!src=)/);
      assert.match(html, /name="password"/);
    }
    assert.equal(localizeTemplate('{{auth:login.firstAccess}}', context, { password: '<b>&"' }),
      context.t('auth:login.firstAccess', { password: '&lt;b&gt;&amp;&quot;' }));
  }
});
