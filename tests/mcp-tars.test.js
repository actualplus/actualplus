'use strict';
// Voz do conector MCP: o overlay cobre só os momentos editoriais do quadro
// (lista de autorizados vazia, registro de acessos vazio e as confirmações
// simples de revogação e de cópia da URL). Rótulos, URL, motivos, erros e
// instruções continuam no catálogo neutro.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext, resources } = require('../lib/i18n.js');

const EDITORIAL = [
  'mcp.clients.empty',
  'mcp.log.empty',
  'mcp.clients.revoked',
  'mcp.url.copied',
];

const NEUTRAL = [
  'mcp.loading',
  'mcp.guide',
  'mcp.reason.off',
  'mcp.reason.publicUrl',
  'mcp.reason.demo',
  'mcp.url.label',
  'mcp.url.copy',
  'mcp.url.copyFailed',
  'mcp.clients.title',
  'mcp.clients.authorizedAt',
  'mcp.clients.lastUsed',
  'mcp.clients.revoke',
  'mcp.clients.revokeLabel',
  'mcp.clients.revokeConfirm',
  'mcp.log.title',
  'mcp.log.note',
  'mcp.errors.load',
  'mcp.errors.revoke',
];

const VALUES = { name: 'Claude', date: '16/11/2026', when: 'hoje' };

test('MCP connector editorial keys carry TARS voice in both languages', () => {
  for (const locale of ['en', 'pt-BR']) {
    const neutral = createLocaleContext(locale);
    const tars = createLocaleContext(locale, 'tars');
    for (const key of EDITORIAL) {
      const name = 'config:' + key;
      assert.notEqual(tars.t(name, VALUES), neutral.t(name, VALUES), `${locale}: ${key} ficou sem voz TARS`);
    }
  }
});

test('MCP connector labels, URL, reasons, errors and instructions stay neutral', () => {
  for (const locale of ['en', 'pt-BR']) {
    const neutral = createLocaleContext(locale);
    const tars = createLocaleContext(locale, 'tars');
    for (const key of NEUTRAL) {
      const name = 'config:' + key;
      assert.equal(tars.t(name, VALUES), neutral.t(name, VALUES), `${locale}: ${key} não pode receber voz TARS`);
    }
  }
});

test('MCP connector TARS overlay falls back to the neutral catalog when the mode is off', () => {
  for (const locale of ['en', 'pt-BR']) {
    const off = createLocaleContext(locale);
    for (const key of EDITORIAL) {
      const base = resources[locale].config[key].replace('{{name}}', VALUES.name);
      assert.equal(off.t('config:' + key, VALUES), base,
        `${locale}: ${key} não caiu no catálogo neutro com o modo desligado`);
    }
    assert.match(off.t('config:mcp.clients.revoked', VALUES), /Claude/);
    assert.match(createLocaleContext(locale, 'tars').t('config:mcp.clients.revoked', VALUES), /Claude/,
      `${locale}: interpolação perdida em mcp.clients.revoked`);
  }
});
