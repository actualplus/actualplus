'use strict';
// Bibliotecas vendorizadas (sem CDN): versão e hash declarados em
// vendor/VERSIONS.json. Arquivo trocado sem atualizar a lista — ou lista que
// promete uma versão que o arquivo não é — reprova aqui.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VENDOR = path.join(__dirname, '..', 'vendor');
const VERSIONS = JSON.parse(fs.readFileSync(path.join(VENDOR, 'VERSIONS.json'), 'utf8'));

test('todo arquivo de vendor/ está declarado, com o hash do conteúdo', () => {
  const arquivos = fs.readdirSync(VENDOR).filter(f => f !== 'VERSIONS.json').sort();
  assert.deepEqual(arquivos, Object.keys(VERSIONS).sort());
  for (const [arquivo, meta] of Object.entries(VERSIONS)) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(VENDOR, arquivo))).digest('hex');
    assert.equal(hash, meta.sha256, arquivo);
  }
});

test('o cabeçalho de cada arquivo confirma a versão declarada', () => {
  for (const [arquivo, meta] of Object.entries(VERSIONS)) {
    const cabecalho = fs.readFileSync(path.join(VENDOR, arquivo), 'utf8').slice(0, 300);
    assert.match(cabecalho, new RegExp(`v${meta.version.replace(/\./g, '\\.')}\\b`), arquivo);
  }
});
