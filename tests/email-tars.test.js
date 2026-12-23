'use strict';
// @ts-check
// Sarcasmo nos e-mails: a preferência vale no envio, os overlays cobrem só a
// voz editorial do corpo e, desligada, a saída continua idêntica à de hoje.
// Assunto e título do documento continuam neutros nos dois modos.
require('./_setup');

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createLocaleContext, resources, tarsResources } = require('../lib/i18n.js');
const { setSarcasm } = require('../lib/preferences.js');
const { emailLocaleContext } = require('../email/context.js');
const { resolveEmailContext } = require('../email/period.js');
const { getTheme } = require('../email/theme.js');
const morning = require('../email/morning.js');
const period = require('../email/period.js');
const executive = require('../email/executive.js');
const big4 = require('../email/big4.js');
const spending = require('../email/monthly-spending.js');
const forecast = require('../email/budget-forecast.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { forget } = require('./_documentos');

const PUBLIC_URL = 'https://ex.test';
const EMAIL_NAMESPACES = Object.freeze([
  'email', 'emailForecast', 'executive', 'morning', 'period', 'spending',
]);

afterEach(() => {
  setSarcasm('desativado');
  forget('preferences');
});

/** Os sete documentos com o contexto dado. @param {any} context */
function documents(context) {
  const theme = getTheme();
  return {
    morning: morning.buildMorningBriefingDocument(fixtures.morning, theme, { publicUrl: PUBLIC_URL, context }),
    daily: period.buildPeriodEmailDocument({
      data: fixtures.daily, theme, variant: 'daily', publicUrl: PUBLIC_URL, context,
    }),
    weekly: period.buildPeriodEmailDocument({
      data: fixtures.weekly, theme, variant: 'weekly', publicUrl: PUBLIC_URL, context,
    }),
    executive: executive.buildExecutiveEmailDocument(fixtures.executive, theme, { publicUrl: PUBLIC_URL, context }),
    big4: big4.buildBig4ReportDocument(fixtures.big4, null, theme, { publicUrl: PUBLIC_URL, context }),
    spending: spending.buildMonthlySpendingDocument(fixtures.dashboard, { publicUrl: PUBLIC_URL, context }),
    forecast: forecast.buildBudgetForecastDocument(fixtures.forecast, { publicUrl: PUBLIC_URL, context }),
  };
}

/** @param {Record<string, any>} object @param {string} [prefix] @returns {Record<string, string>} */
function messages(object, prefix = '') {
  /** @type {Record<string, string>} */
  const result = {};
  for (const [key, value] of Object.entries(object)) {
    const name = prefix ? prefix + '.' + key : key;
    if (typeof value === 'string') result[name] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(result, messages(value, name));
  }
  return result;
}

/** @param {string} text */
function parameters(text) {
  return [...new Set([...text.matchAll(/{{\s*([a-zA-Z][\w]*)\s*}}/g)].map(match => match[1]))].sort();
}

/** @param {string} html */
function htmlTitle(html) {
  const match = html.match(/<title>([\s\S]*?)<\/title>/);
  assert.ok(match, 'documento sem título no HTML');
  return match[1];
}

test('contexto dos e-mails lê a preferência no momento do envio, sem cache', () => {
  setSarcasm('desativado');
  assert.equal(emailLocaleContext().sarcasmo, 'desativado');
  assert.equal(resolveEmailContext().sarcasmo, 'desativado');

  // Trocar a preferência vale no próximo contexto, sem reiniciar nada.
  setSarcasm('tars');
  assert.equal(emailLocaleContext().sarcasmo, 'tars');
  assert.equal(resolveEmailContext().sarcasmo, 'tars');

  // A prévia e o QA podem pedir um modo explícito sem tocar no arquivo.
  assert.equal(emailLocaleContext('desativado').sarcasmo, 'desativado');
  assert.equal(emailLocaleContext('tars').sarcasmo, 'tars');
});

test('sarcasmo desativado mantém HTML, texto e assunto byte a byte como hoje', (t) => {
  const base = createLocaleContext('pt-BR');
  const off = emailLocaleContext('desativado');
  assert.equal(off.locale, base.locale);
  // Citação é sorteada e o rodapé carrega a hora: fixar os dois isola o que
  // este teste mede (o texto do e-mail, não o relógio).
  const random = Math.random;
  const fixed = new Date('2026-06-06T12:00:00Z').getTime();
  t.mock.timers.enable({ apis: ['Date'], now: fixed });
  Math.random = () => 0;
  try {
    for (const [name, document] of Object.entries(documents(off))) {
      const reference = documents(base)[name];
      assert.equal(document.subject, reference.subject, name + ': assunto mudou');
      assert.equal(document.html, reference.html, name + ': HTML mudou');
      assert.equal(document.text, reference.text, name + ': texto mudou');
    }
  } finally {
    Math.random = random;
  }
});

test('sarcasmo tars preserva assunto e título do e-mail nos dois idiomas', () => {
  const bodyMarkers = {
    'pt-BR': /Por onde o dinheiro passou/,
    en: /Where the money has been/,
  };
  for (const locale of ['pt-BR', 'en']) {
    const neutral = documents(createLocaleContext(locale));
    const tars = documents(createLocaleContext(locale, 'tars'));
    for (const [name, document] of Object.entries(tars)) {
      const subject = neutral[name].subject;
      assert.equal(document.subject, subject, `${locale}/${name}: assunto mudou`);
      assert.equal(htmlTitle(document.html), htmlTitle(neutral[name].html), `${locale}/${name}: título do HTML mudou`);
      assert.ok(document.text.startsWith(subject + '\n\n'), `${locale}/${name}: título do texto mudou`);
    }
    assert.match(tars.weekly.html, bodyMarkers[locale], `${locale}: o corpo perdeu a voz TARS`);
  }
});

test('overlays novos existem nos dois idiomas e só sobrepõem chaves da base', () => {
  for (const locale of ['en', 'pt-BR']) {
    for (const namespace of EMAIL_NAMESPACES) {
      const overlay = messages(tarsResources[locale]?.[namespace] || {});
      assert.ok(Object.keys(overlay).length > 0, `${locale}-tars/${namespace}.json está vazio`);
      assert.equal(
        Object.keys(overlay).some(key => key === 'subject' || key.startsWith('subject.')),
        false,
        `${locale}-tars/${namespace}: assunto não pode ser sobreposto`,
      );
      const base = messages(resources[locale][namespace]);
      for (const [key, text] of Object.entries(overlay)) {
        assert.ok(Object.hasOwn(base, key), `${locale}-tars/${namespace}: chave sem original: ${key}`);
        assert.notEqual(text, base[key], `${locale}-tars/${namespace}: ${key} repete o texto original`);
        assert.deepEqual(parameters(text), parameters(base[key]), `${locale}-tars/${namespace}: placeholders diferentes em ${key}`);
      }
      assert.equal(
        fs.existsSync(path.join(__dirname, '..', 'locales', locale + '-tars', namespace + '.json')),
        true,
        `${locale}-tars/${namespace}.json não existe`,
      );
    }
  }
});

test('a piada não sobrepõe alerta, risco nem ação que o leitor precisa ver', () => {
  const critical = [
    'email:overdraft.interest',
    'email:dataNotice.pluggyStale',
    'morning:priority.freeNegative',
    'morning:priority.noAllowanceUntilSalary',
    'executive:alerts.reserve',
    'executive:alerts.savingsZero',
    'spending:alerts.negativeEnvelope',
    'big4:reserve.gap',
    'big4:reserve.ready',
    'big4:reserve.textReady',
    'email:generatedBy',
    'period:reading.dailyAllowance',
    'emailForecast:priority.deficit',
    'emailForecast:priority.overallocated',
  ];
  const values = {
    amount: 'R$\u00a0100,00', date: '01/06', name: 'Conta', reason: 'x', balance: '−R$\u00a010,00',
    coverage: '3/6 meses', months: '3 meses', total: 'R$\u00a0100,00', pct: '10',
  };
  for (const locale of ['en', 'pt-BR']) {
    const base = createLocaleContext(locale);
    const tars = createLocaleContext(locale, 'tars');
    for (const key of critical) {
      assert.equal(tars.t(key, values), base.t(key, values), `${locale}: ${key} recebeu piada`);
    }
  }
});
