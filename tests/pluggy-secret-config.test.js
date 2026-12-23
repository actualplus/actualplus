'use strict';
const setup = require('./_setup');
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { loadParameters } = require('../lib/parameters.js');
const { readForEditor, applyEdit } = require('../config/config-editor.js');

test.afterEach(() => { mock.timers.reset(); setup.writeParameters(); });

function salvar(mexer) {
  const editor = readForEditor();
  const enviado = JSON.parse(JSON.stringify(editor.values));
  enviado.actual.password = editor.keepSentinel;
  enviado.pluggy ??= {};
  enviado.pluggy.clientSecret = editor.keepSentinel;
  mexer(enviado.pluggy, editor.keepSentinel);
  const result = applyEdit(enviado);
  return { result, pluggy: loadParameters().data.pluggy };
}

test('salvar um secret novo preenche a data de geração com hoje', () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 10) });
  const { result, pluggy } = salvar(p => { p.clientId = 'id'; p.clientSecret = 'segredo-novo'; });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(pluggy.clientSecretCriadoEm, '2026-12-15');
});

test('secret novo com a data em branco no formulário recebe a data de hoje', () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 10) });
  const { result, pluggy } = salvar(p => {
    p.clientId = 'id';
    p.clientSecret = 'segredo-novo';
    p.clientSecretCriadoEm = '';
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(pluggy.clientSecretCriadoEm, '2026-12-15');
});

test('a data digitada vence a automática; secret mantido não mexe na data', () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 10) });
  salvar(p => { p.clientId = 'id'; p.clientSecret = 'segredo-a'; p.clientSecretCriadoEm = '2026-11-30'; });
  assert.equal(loadParameters().data.pluggy.clientSecretCriadoEm, '2026-11-30');
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date(2027, 0, 20, 10) });
  const { pluggy } = salvar(p => { p.clientId = 'id'; p.clientSecretCriadoEm = '2026-11-30'; });
  assert.equal(pluggy.clientSecretCriadoEm, '2026-11-30');
  assert.equal(pluggy.clientSecret, 'segredo-a');
});

test('trocar o secret sem mexer na data renova a data; apagar o secret limpa a data', () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 10) });
  salvar(p => { p.clientId = 'id'; p.clientSecret = 'segredo-a'; p.clientSecretCriadoEm = '2026-06-01'; });
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date(2027, 0, 20, 10) });
  const trocado = salvar(p => { p.clientSecret = 'segredo-b'; p.clientSecretCriadoEm = '2026-06-01'; });
  assert.equal(trocado.pluggy.clientSecretCriadoEm, '2027-01-20');
  const apagado = salvar((p) => { p.clientSecret = ''; p.clientSecretCriadoEm = '2027-01-20'; });
  assert.equal(apagado.pluggy.clientSecretCriadoEm ?? '', '');
});

test('data inválida é recusada com mensagem', () => {
  const { result } = salvar(p => { p.clientSecret = 'x'; p.clientSecretCriadoEm = '15/12/2026'; });
  assert.equal(result.ok, false);
  assert.match(result.errors.find(e => e.path === 'pluggy.clientSecretCriadoEm').message, /AAAA-MM-DD/);
});
