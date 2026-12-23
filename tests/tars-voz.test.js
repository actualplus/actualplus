'use strict';
// Voz única do modo TARS: cada comentário aparece em uma só chave, os dois
// idiomas cobrem as mesmas chaves e o que não é momento editorial (aviso,
// consentimento, carregamento, nome de relatório, título de seção) cai no neutro.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext, resources, tarsResources } = require('../lib/i18n.js');
const { messages } = require('../scripts/check-locales.js');

const LOCALES = ['pt-BR', 'en'];
const VALUES = {
  name: 'Conta B', month: 'novembro', date: '30/11', from: 'R$ 10.000,00', to: 'R$ 10.463,00', percent: '4,63', diff: 'R$ 463,00',
};

/** @param {string} locale @returns {Array<[string, string, string]>} namespace, chave, texto */
function overlayEntries(locale) {
  return Object.entries(tarsResources[locale]).flatMap(([namespace, catalog]) =>
    Object.entries(messages(catalog)).map(([key, text]) =>
      /** @type {[string, string, string]} */ ([namespace, key, String(text)])));
}

/** Frases do overlay que não existem no texto neutro: o comentário acrescentado. */
function addedSentences(text, neutral) {
  return text.split(/(?<=[.…:])\s+/).map(part => part.trim()).filter(part => part && !neutral.includes(part));
}

test('os dois idiomas sobrepõem exatamente as mesmas chaves', () => {
  const keys = locale => overlayEntries(locale).map(([namespace, key]) => namespace + ':' + key).sort();
  assert.deepEqual(keys('en'), keys('pt-BR'));
});

test('nenhum comentário TARS se repete entre chaves', () => {
  for (const locale of LOCALES) {
    const seen = new Map();
    for (const [namespace, key, text] of overlayEntries(locale)) {
      const neutral = String(messages(resources[locale][namespace])[key]);
      for (const sentence of addedSentences(text, neutral)) {
        const normalized = sentence.toLowerCase().replace(/[.…]+$/, '');
        assert.equal(seen.get(normalized), undefined,
          `${locale}: "${sentence}" repete em ${namespace}:${key} e ${seen.get(normalized)}`);
        seen.set(normalized, namespace + ':' + key);
      }
    }
  }
});

test('o overlay não fala de si mesmo', () => {
  for (const locale of LOCALES) {
    for (const [namespace, key, text] of overlayEntries(locale)) {
      assert.doesNotMatch(text, /\b(TARS|robô|robot|IA|AI|máquina|machine)\b/, `${locale}: ${namespace}:${key}`);
    }
  }
});

test('aviso, consentimento, carregamento, nome de relatório e título de seção ficam neutros', () => {
  const neutralKeys = [
    'pergunte:intro', 'pergunte:loading', 'pergunte:noAnswer', 'pergunte:consentAccepted',
    'contas:syncMessages.busy', 'contas:debt.upload.appliedReloadPending',
    'executive:reportName', 'big4:reportName',
    'email:transactions.title', 'period:transactions.title', 'spending:deviations.title',
  ];
  for (const locale of LOCALES) {
    const base = createLocaleContext(locale), tars = createLocaleContext(locale, 'tars');
    for (const key of neutralKeys) {
      assert.equal(tars.t(key, VALUES), base.t(key, VALUES), `${locale}: ${key} recebeu tom`);
    }
  }
});

test('estados positivos dos e-mails executivo e de gastos ganham voz e mantêm o fato', () => {
  for (const locale of LOCALES) {
    const base = createLocaleContext(locale), tars = createLocaleContext(locale, 'tars');
    for (const key of ['executive:priorities.none', 'spending:deviations.empty']) {
      const neutral = base.t(key), voiced = tars.t(key);
      assert.notEqual(voiced, neutral, `${locale}: ${key} ficou sem voz`);
      assert.ok(voiced.startsWith(neutral), `${locale}: ${key} precisa começar pela informação neutra`);
    }
  }
});

test('o modo desligado não carrega nenhum texto do overlay', () => {
  for (const locale of LOCALES) {
    const off = createLocaleContext(locale);
    for (const [namespace, key, text] of overlayEntries(locale)) {
      assert.notEqual(off.t(namespace + ':' + key, VALUES), text.replace(/\{\{(\w+)\}\}/g, (_, n) => VALUES[n]),
        `${locale}: ${namespace}:${key} vazou para o modo desligado`);
    }
  }
});
