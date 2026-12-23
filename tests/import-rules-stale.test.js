'use strict';
require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectPreCandidates } = require('../actual/import-rules/detect-pre.js');
const { evaluateCandidates, retireUnmaterializable } = require('../actual/import-rules/evaluate.js');
const { createProposalStore } = require('../actual/import-rules/store.js');
const { materializeProposalRule } = require('../actual/import-rules/index.js');

function txn(id, overrides = {}) {
  return {
    id, date: 20260821, amount: -1000, account_id: 'a-on', account_name: 'Conta corrente',
    offbudget: 0, closed: 0, payee_id: 'p-energia', payee_name: 'Companhia de Energia',
    imported_payee: '', notes: '', category_id: null, category_name: null, category_group: null,
    is_income: 0, group_hidden: 0, category_hidden: 0, schedule_id: null, transferred_id: null,
    is_parent: 0, eligible: true,
    ...overrides,
  };
}

function snapshot(transactions) {
  return {
    transactions,
    payees: [{ id: 'p-energia', name: 'Companhia de Energia', tombstone: false }],
    categories: [], rules: [], schedules: [],
  };
}

// Três PIX de conta corrente vêm antes, na ordem do snapshot, dos dois lançamentos de cartão
// de onde o detector tira o predicado `BMB*ENERGIA`.
function energiaSnapshot() {
  return snapshot([
    ...['pix-1', 'pix-2', 'pix-3'].map((id, index) => txn(id, {
      date: 20260810 + index, notes: 'PIX ENVIADO   Companhia Energia S A',
    })),
    txn('card-1', { date: 20260801, account_id: 'a-card', account_name: 'Cartão', notes: 'BMB*ENERGIA' }),
    txn('card-2', { date: 20260802, account_id: 'a-card', account_name: 'Cartão', notes: 'BMB*ENERGIA' }),
  ]);
}

function proposalOf(evaluated) {
  return { ...evaluated, evidence: evaluated.evidence };
}

test('a evidência da proposta PRE sempre inclui a transação âncora do predicado', () => {
  // Falha se as três primeiras evidências positivas empurrarem a âncora para fora e a proposta não materializar.
  const data = energiaSnapshot();
  const [candidate] = detectPreCandidates(data);
  const [evaluated] = evaluateCandidates([candidate], data);

  assert.equal(evaluated.status, 'new');
  assert.ok(evaluated.evidence.some(item => item.transactionId === candidate.predicateRef.transactionId));
  assert.equal(evaluated.evidence.length, 3);
  const rule = materializeProposalRule(data, proposalOf(evaluated));
  assert.equal(rule.conditions.find(condition => condition.field === 'notes').value, 'energia');
});

function unmaterializableSnapshot() {
  const data = energiaSnapshot();
  const [candidate] = detectPreCandidates(data);
  data.transactions.find(row => row.id === candidate.predicateRef.transactionId).eligible = false;
  return { data, candidate };
}

test('proposta PRE que não materializa sai da fila como obsoleta', () => {
  // Falha se uma proposta `new` sem âncora reconstruível continuar contando como nova.
  const { data, candidate } = unmaterializableSnapshot();
  const evaluated = evaluateCandidates([candidate], data);
  assert.equal(evaluated[0].status, 'new');

  retireUnmaterializable(evaluated, data);

  assert.equal(evaluated[0].status, 'obsolete');
});

test('proposta PRE materializável continua nova após a triagem', () => {
  // Falha se a triagem aposentar propostas que materializam normalmente.
  const data = energiaSnapshot();
  const evaluated = evaluateCandidates(detectPreCandidates(data), data);

  retireUnmaterializable(evaluated, data);

  assert.deepEqual(evaluated.map(item => item.status), ['new']);
});

test('contagem de status não inclui a proposta que não materializa', (t) => {
  // Falha se o sino e a fila contarem como nova uma proposta que a página não consegue listar.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-stale-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true });
  });
  const { data, candidate } = unmaterializableSnapshot();
  const evaluated = evaluateCandidates([candidate], data);
  retireUnmaterializable(evaluated, data);
  const run = store.beginRun({ source: 'manual', force: false }, 'a'.repeat(64), 5);

  store.mergeCandidates(run.id, evaluated);

  const counts = store.getStatus().proposalCountsByConfidence;
  assert.equal(counts.new, undefined);
});
