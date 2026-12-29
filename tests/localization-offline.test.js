// @ts-check
'use strict';
const setup = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { browserResources, createLocaleContext } = require('../lib/i18n');
const { startTestServer, login, req } = require('./_http-helpers');
const ROOT = path.join(__dirname, '..');

function browserContext({ lang = 'pt-BR', cached = false, mirror = null, blocked = false, confirmed = undefined } = {}) {
  const values = new Map([['actualplus.locale', mirror]]);
  const html = { lang, hasAttribute: () => cached, classList: { add() {} } };
  const browser = vm.createContext({ document: { documentElement: html, querySelector: () => null,
    querySelectorAll: () => [], getElementById: () => null }, ActualConfirmedLocale: confirmed,
    location: { pathname: '/configuracao' }, localStorage: {
      getItem: key => { if (blocked) throw new Error('blocked'); return values.get(key); },
      setItem: (key, value) => { if (blocked) throw new Error('blocked'); values.set(key, value); },
    } });
  vm.runInContext(browserResources(), browser);
  for (const file of ['vendor/i18next.min.js', 'lib/i18n-shared.js', 'lib/format-shared.js', 'web/locale.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), browser);
  }
  return { browser, values, locale: vm.runInContext('Locale.locale', browser) };
}

test('only cached HTML consumes the mirror; fresh HTML and diagnostics keep server authority', () => {
  assert.equal(browserContext({ mirror: 'en' }).locale, 'pt-BR');
  assert.equal(browserContext({ cached: true, mirror: 'en' }).locale, 'en');
  assert.equal(browserContext({ lang: 'en', cached: true, mirror: 'pt-BR' }).locale, 'pt-BR');
  for (const mirror of [null, 'fr', 'pt_BR', 'en-US']) assert.equal(browserContext({ cached: true, mirror }).locale, 'pt-BR');
  assert.equal(browserContext({ cached: true, blocked: true, mirror: 'en' }).locale, 'pt-BR');
  assert.equal(browserContext({ confirmed: 'en', blocked: true }).locale, 'en', 'diagnostics before scripts overrides even fresh HTML');
});

test('neutral partials translate on presentation without changing cached values or interpolating external HTML again', () => {
  const { browser } = browserContext({ lang: 'en' });
  const template = '<button title="{{language.label}}">{{config:page.title}}</button>';
  browser.page = { template, html: '<button>Configuração</button>', locale: 'pt-BR', cents: 12345, ratio: 0.2 };
  const before = JSON.stringify(browser.page);
  const result = vm.runInContext('Locale.pageHtml(page)', browser);
  assert.equal(result, '<button title="Language">Settings</button>');
  assert.equal(JSON.stringify(browser.page), before);
  browser.page = { locale: 'en', html: '<p>Nome &amp; {{actions.save}}</p>' };
  assert.equal(vm.runInContext('Locale.pageHtml(page)', browser), browser.page.html);
  browser.page = { html: '<p>Configuração</p>' };
  assert.throws(() => vm.runInContext('Locale.pageHtml(page)', browser), /OFFLINE_LOCALE_MISMATCH/);
  const portuguese = browserContext();
  portuguese.browser.page = browser.page;
  assert.equal(vm.runInContext('Locale.pageHtml(page)', portuguese.browser), browser.page.html);
});

async function boot({ firstAccess = false, blocked = false, early = false, locale = 'en', sarcasmo = undefined,
  localeSarcasmo = 'desativado' } = {}) {
  const values = new Map([['actualplus.locale', 'pt-BR']]);
  const replacements = [];
  // O prazo da leitura do boot.js não precisa correr nestes testes.
  const browser = vm.createContext({ URL, AbortController, setTimeout: () => 0, document: { querySelector: () => null, documentElement: { classList: { add() {} } } },
    location: { href: 'https://test.local/configuracao?month=2026-10#field', replace: value => replacements.push(value), reload() {} },
    history: { state: null, replaceState() {} },
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: () => null, setItem: (key, value) => { if (blocked) throw new Error('blocked'); values.set(key, value); } },
    fetch: async () => ({ status: 200, json: async () => ({
      ...(sarcasmo === undefined ? {} : { sarcasmo }),
      localization: { locale, firstAccess },
    }) }),
  });
  browser.window = browser;
  if (!early) browser.Locale = { locale: 'pt-BR', sarcasmo: localeSarcasmo };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/boot.js'), 'utf8'), browser);
  await new Promise(resolve => setImmediate(resolve));
  return { browser, values, replacements };
}

test('diagnostics confirms preference, bypasses stale shell once and preserves URL; blocked storage cannot cause a reload loop', async () => {
  for (const blocked of [false, true]) {
    const result = await boot({ blocked });
    assert.equal(result.values.get('actualplus.locale'), blocked ? 'pt-BR' : 'en');
    assert.deepEqual(result.replacements, ['https://test.local/configuracao?month=2026-10&__actualplus_fresh_shell=1#field']);
  }
  const early = await boot({ early: true });
  assert.equal(early.browser.ActualConfirmedLocale, 'en');
  assert.deepEqual(early.replacements, []);
  const first = await boot({ firstAccess: true });
  assert.equal(first.values.get('actualplus.locale'), 'pt-BR');
  assert.deepEqual(first.replacements, []);
});

test('TARS desligado: rota em cache pede shell novo em vez de voltar ao modo antigo', async () => {
  // O shell cacheado de /contas inclui o asset TARS, e o bootstrap só olhava o
  // idioma. Sem conciliar o sarcasmo confirmado, a rota voltaria ao TARS.
  const stale = await boot({ locale: 'pt-BR', sarcasmo: 'desativado', localeSarcasmo: 'tars' });
  assert.deepEqual(stale.replacements, ['https://test.local/configuracao?month=2026-10&__actualplus_fresh_shell=1#field'],
    'preferência desligada precisa descartar o shell TARS em cache');
  const matching = await boot({ locale: 'pt-BR', sarcasmo: 'tars', localeSarcasmo: 'tars' });
  assert.deepEqual(matching.replacements, [], 'modo confirmado igual ao shell não recarrega à toa');
  const turningOn = await boot({ locale: 'pt-BR', sarcasmo: 'tars', localeSarcasmo: 'desativado' });
  assert.equal(turningOn.replacements.length, 1, 'shell sem o asset TARS também precisa de shell novo');
});

test('HTTP page payload supplies neutral template and locale captured from instance, and diagnostics exposes confirmed preference', async () => {
  const { port, stop } = await startTestServer();
  try {
    const Cookie = await login(port);
    for (const locale of ['en', 'pt-BR']) {
      setup.writeParameters({ localization: { locale } });
      const response = await req(port, '/api/page/configuracao', { headers: { Cookie, 'Accept-Language': locale === 'en' ? 'pt-BR' : 'en' } });
      assert.equal(response.status, 200);
      const payload = JSON.parse(response.body);
      assert.equal(payload.locale, locale);
      assert.match(payload.template, /\{\{config:page.title\}\}/);
      assert.ok(payload.html.includes(createLocaleContext(locale).t('config:page.title')));
      const diagnostics = JSON.parse((await req(port, '/api/diagnostics', { headers: { Cookie } })).body);
      assert.deepEqual(diagnostics.localization, { locale, firstAccess: false });
    }
    assert.equal((await req(port, '/api/page/configuracao')).status, 401);
  } finally { await stop(); }
});
