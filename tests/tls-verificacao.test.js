'use strict';
require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const path   = require('path');

// Nenhuma conexão do sistema aceita certificado que não valida — nem a do
// servidor do Actual, que já teve exceção para certificado autoassinado. Quem
// usa um confia nele no sistema (NODE_EXTRA_CA_CERTS), sem desligar a checagem.
const RAIZ = path.join(__dirname, '..');
const PASTAS = ['actual', 'config', 'daemon', 'email', 'integrations', 'lib', 'orchestration', 'pluggy', 'scripts'];
const PROIBIDO = /rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity/;

function arquivosDeCodigo(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...arquivosDeCodigo(full));
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

test('nenhum código de produção desliga a verificação de certificado TLS', () => {
  const achados = [];
  for (const pasta of PASTAS) {
    for (const arquivo of arquivosDeCodigo(path.join(RAIZ, pasta))) {
      fs.readFileSync(arquivo, 'utf8').split('\n').forEach((linha, i) => {
        if (PROIBIDO.test(linha)) achados.push(`${path.relative(RAIZ, arquivo)}:${i + 1}: ${linha.trim()}`);
      });
    }
  }
  for (const arquivo of ['sync.js']) {
    if (PROIBIDO.test(fs.readFileSync(path.join(RAIZ, arquivo), 'utf8'))) achados.push(arquivo);
  }
  assert.deepEqual(achados, []);
});
