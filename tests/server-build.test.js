'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { serverBuild, appVersion } = require('../lib/server-build.js');
const { shouldNotifyServerVersionUpdate, markServerVersionNotified } = require('../lib/gates.js');

test('versão + hash dos assets identifica instalações sem marcador de deploy', () => {
  assert.equal(serverBuild('1.0.0-abc', () => { throw new Error('ENOENT'); }), '1.0.0-abc');
  assert.equal(serverBuild('1.0.0-abc', () => 'inválido'), '1.0.0-abc');
});

test('mudança de hash sem bump e mudança só de commit identificam novas publicações', () => {
  const revision = 'a'.repeat(40);
  const first = serverBuild('1.0.0-abc', () => `${revision}\n`);
  assert.equal(first, `1.0.0-abc:${revision}`);
  assert.notEqual(serverBuild('1.0.0-def', () => revision), first);
  assert.notEqual(serverBuild('1.0.0-abc', () => 'b'.repeat(40)), first);
  assert.equal(serverBuild('1.0.0-abc', () => revision), first);
});

test('gate compara versão + hash + commit e permite rollback sem bump', () => {
  const first = serverBuild('1.0.0-abc', () => 'a'.repeat(40));
  const next = serverBuild('1.0.0-abc', () => 'b'.repeat(40));
  markServerVersionNotified('1.0.0', first);
  assert.equal(shouldNotifyServerVersionUpdate('1.0.0', first), false);
  assert.equal(shouldNotifyServerVersionUpdate('1.0.0', next), true);
  markServerVersionNotified('1.0.0', next);
  assert.equal(shouldNotifyServerVersionUpdate('1.0.0', first), true);
});

test('appVersion: lê a versão publicada do marcador, com ou sem sufixo e com quebra de linha', () => {
  assert.equal(appVersion(() => '2026.12.23'), '2026.12.23');
  assert.equal(appVersion(() => '2026.12.23.1\n'), '2026.12.23.1');
  assert.equal(appVersion(() => '  2026.12.23.2  \r\n'), '2026.12.23.2');
});

test('appVersion: marcador ausente ou inválido cai para a versão do pacote', () => {
  const pacote = require('../package.json').version;
  assert.equal(appVersion(() => { throw new Error('ENOENT'); }), pacote);
  for (const invalido of ['v2026.12.23', 'texto', '', '  \n', '2026.12.23.1.2', '2026.1.23']) {
    assert.equal(appVersion(() => invalido), pacote, `deveria rejeitar ${JSON.stringify(invalido)}`);
  }
});

test('appVersion: leitor injetado não usa nem altera o valor guardado do processo', () => {
  const pacote = require('../package.json').version;
  assert.equal(appVersion(), pacote);
  assert.equal(appVersion(() => '2026.12.23'), '2026.12.23');
  assert.equal(appVersion(), pacote);
});
