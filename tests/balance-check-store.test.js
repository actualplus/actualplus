'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBalanceCheckStore } = require('../actual/balance-check-store');
const { openDatabase } = require('../lib/db.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'balance-check-store-'));
/** Cada nome é um cenário: banco e JSON legado próprios. */
const store = (name, options = {}) => createBalanceCheckStore({
  filePath: path.join(tmp, name), db: openDatabase(path.join(tmp, `${name}.sqlite`)), ...options,
});
const drift = (id, diff) => ({ id, name: `Conta ${id}`, pluggyId: `p-${id}`, kind: /** @type {'BANK'} */ ('BANK'),
  ledger: 1000 + diff, bank: 1000, diff });
const check = drifts => ({ available: true, compared: 3, drifts,
  fingerprint: drifts.length ? drifts.map(d => `${d.id}:${d.diff}`).sort().join('|') : null });
const at = iso => new Date(`${iso}T12:00:00-03:00`);

test('sem arquivo a guarda nunca concluiu: null, não documento vazio', () => {
  assert.equal(store('ausente.json').read(), null);
});

test('a mesma divergência em checagens seguidas sobe a sequência; outra recomeça; bater zera', () => {
  const s = store('seq.json');
  s.record(check([drift('a', -500)]), at('2026-10-10'));
  assert.equal(s.read().streak, 1);
  s.record(check([drift('a', -500)]), at('2026-10-11'));
  assert.equal(s.read().streak, 2);
  // Mesma conta, outros centavos: é outra divergência.
  s.record(check([drift('a', -700)]), at('2026-10-12'));
  assert.equal(s.read().streak, 1);
  s.record(check([]), at('2026-10-13'));
  const doc = s.read();
  assert.deepEqual([doc.streak, doc.fingerprint, doc.drifts.length, doc.compared], [0, null, 0, 3]);
  s.record(check([drift('a', -700)]), at('2026-10-14'));
  assert.equal(s.read().streak, 1, 'depois de bater, a divergência que volta recomeça do um');
});

test('grava só o que a tela lê; coleta incompleta não é gravada', () => {
  const s = store('forma.json');
  s.record(check([drift('a', -500)]), at('2026-10-10'));
  assert.deepEqual(s.read().drifts, [{ id: 'a', name: 'Conta a', kind: 'BANK', ledger: 500, bank: 1000, diff: -500 }]);
  assert.throws(() => s.record({ ...check([]), available: false }, at('2026-10-11')), /complete check/);
  assert.equal(s.read().checkedAt, at('2026-10-10').toISOString(), 'o resultado anterior fica');
});

test('a fotografia por conta acompanha o último resultado comparável', () => {
  const s = store('foto.json');
  const rows = /** @type {any[]} */ ([
    { id: 'a', name: 'Conta a', pluggyId: 'p-a', kind: 'BANK', currency: 'BRL',
      ledger: 500, bank: 1000, diff: -500, deferred: false, externalAsOf: null },
    { id: 'b', name: 'Conta b', pluggyId: 'p-b', kind: 'BANK', currency: 'BRL',
      ledger: 2000, bank: 2000, diff: 0, deferred: false, externalAsOf: null },
  ]);
  s.record({ ...check([]), rows }, at('2026-10-10'));
  assert.deepEqual(s.read().rows, rows);
  assert.equal(s.read().drifts.length, 0, 'a lista de divergências continua só com o que alerta');
});

test('documento antigo (v1) é lido e migrado sem perder as divergências', () => {
  const filePath = path.join(tmp, 'v1-antigo.json');
  const antigo = { schemaVersion: 1, checkedAt: at('2026-10-10').toISOString(), compared: 1,
    fingerprint: 'a:-500', streak: 1,
    drifts: [{ id: 'a', name: 'Conta a', kind: 'BANK', ledger: 500, bank: 1000, diff: -500 }] };
  fs.writeFileSync(filePath, JSON.stringify(antigo));
  const s = createBalanceCheckStore({ filePath,
    db: openDatabase(path.join(tmp, 'v1-antigo.sqlite')) });
  const doc = s.read();
  assert.equal(doc.schemaVersion, 2);
  assert.deepEqual(doc.drifts, antigo.drifts);
  assert.equal(doc.rows.length, 1);
  assert.equal(doc.rows[0].id, 'a');
  assert.equal(doc.rows[0].deferred, false);
});

test('arquivo corrompido ou de outra forma é tratado como ausente, com aviso', () => {
  const avisos = [];
  const filePath = path.join(tmp, 'ruim.json');
  const s = store('ruim.json', { onWarning: m => avisos.push(m) });
  fs.writeFileSync(filePath, '{"schemaVersion":1,"drifts":"x"}');
  assert.equal(s.read(), null);
  fs.writeFileSync(filePath, 'não é json');
  assert.equal(s.read(), null);
  assert.equal(avisos.length, 2);
});
