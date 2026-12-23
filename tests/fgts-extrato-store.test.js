'use strict';
// Registro da emissão do último extrato do FGTS conciliado (por conta): o extrato sem
// movimentação não deixa lançamento no razão, então a data vive neste store — que entra
// no snapshot diário como os outros JSON. Fixtures fictícias.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SCHEMA_VERSION, DEFAULT_FILE, createFgtsExtratoStore } = require('../actual/fgts-extrato-store.js');
const { emBanco, linha, esvaziar } = require('./_documentos.js');

test('emissão por conta: lê, grava no banco e ignora legado inválido', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgts-extrato-store-'));
  const filePath = path.join(dir, 'fgts-extrato.json');
  const warnings = [];
  const store = createFgtsExtratoStore(emBanco(filePath, { onWarning: m => warnings.push(m) }));

  assert.equal(DEFAULT_FILE.endsWith('fgts-extrato.json'), true);
  assert.equal(store.emissionOf('fg'), null);
  store.record('fg', '2026-10-20');
  store.record('fg', '2026-09-30');
  assert.equal(store.emissionOf('fg'), '2026-10-20', 'extrato anterior não volta a data para trás');
  assert.equal(store.emissionOf('outra'), null);
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
  assert.deepEqual(JSON.parse(linha(filePath)), {
    schemaVersion: SCHEMA_VERSION, contas: { fg: { extratoEm: '2026-10-20' } },
  });

  assert.throws(() => store.record('fg', '20/10/2026'), /AAAA-MM-DD/);
  esvaziar(filePath);
  fs.writeFileSync(filePath, '{quebrado');
  assert.deepEqual(store.read(), { schemaVersion: SCHEMA_VERSION, contas: {} });
  assert.equal(warnings.length, 1);
});
