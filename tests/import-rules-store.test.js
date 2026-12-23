'use strict';
require('./_setup');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createProposalStore, projectRegularTemplate } = require('../actual/import-rules/store.js');
const { ON_BUDGET, CATEGORY_EMPTY } = require('../actual/import-rules/domain.js');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function makeStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-store-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

function runFor(store) {
  const job = store.claimAnalysisJob() || store.enqueueAnalysis({ source: 'test', force: true });
  return store.beginRun(job, hash('snapshot'), 3);
}

function tableCount(store, table) {
  const db = new Database(store.dbPath, { readonly: true });
  try { return db.prepare(`SELECT COUNT(*) AS count FROM regras_${table}`).get().count; }
  finally { db.close(); }
}

function setJobCreatedAt(store, id, createdAt) {
  const db = new Database(store.dbPath);
  try { db.prepare('UPDATE regras_analysis_jobs SET created_at = ? WHERE id = ?').run(createdAt, id); }
  finally { db.close(); }
}

// Decisão humana pelo mesmo caminho do HTTP, sem restringir o status de origem.
function decide(store, proposalId, status, reason = null) {
  return store.setProposalDecisions({
    proposalIds: [proposalId], status, reason,
    expectedStatuses: ['new', 'approved', 'applied', 'rejected', 'conflict', 'obsolete'],
  })[0];
}

function preCandidate(overrides = {}) {
  const predicate = overrides.predicate || 'DL*IFOOD';
  const targetId = overrides.targetId || 'p-ifood';
  return {
    kind: 'pre',
    origin: 'detector',
    rule: {
      stage: 'pre', conditionsOp: 'and',
      conditions: [ON_BUDGET, { field: 'imported_payee', op: 'is', value: predicate }],
      actions: [{ field: 'payee', op: 'set', value: targetId }],
    },
    predicateRef: { transactionId: 't1', field: 'imported_payee', extractor: 'exact', valueHash: hash('DL*IFOOD') },
    metrics: { occurrences: 3, consistency: overrides.consistency ?? 0.95, recentOccurrences: 1 },
    conflicts: [],
    dependencyHash: hash('dependency'),
    evidenceSignature: overrides.evidenceSignature || hash('evidence-v1'),
    evidence: [{ transactionId: 't1', role: 'positive', transactionHash: hash('transaction-1') }],
    ...overrides,
  };
}

test('status agrega propostas por estado e confiança no mesmo snapshot', t => {
  const store = makeStore(t);
  const run = runFor(store);
  const candidate = (label, confidence, status = 'new') => preCandidate({
    predicate: `DL*${label}`, targetId: `p-${label.toLowerCase()}`, confidence, status,
    predicateRef: { transactionId: `t-${label}`, field: 'imported_payee', extractor: 'exact', valueHash: hash(`DL*${label}`) },
    evidence: [{ transactionId: `t-${label}`, role: 'positive', transactionHash: hash(`transaction-${label}`) }],
    dependencyHash: hash(`dependency-${label}`), evidenceSignature: hash(`evidence-${label}`),
  });
  store.mergeCandidates(run.id, [
    candidate('ALTA', 'high'), candidate('MEDIA', 'medium'), candidate('BAIXA', 'low'), candidate('CONFLITO', 'low', 'conflict'),
  ]);

  const status = store.getStatus();
  assert.deepEqual(status.proposalCounts, { conflict: 1, new: 3 });
  assert.deepEqual(status.proposalCountsByConfidence, {
    conflict: { low: 1 }, new: { high: 1, low: 1, medium: 1 },
  });
});

test('decisão em lote é transacional e exige todos os estados esperados', t => {
  const store = makeStore(t);
  const run = runFor(store);
  const second = preCandidate({
    predicate: 'DL*UBER', targetId: 'p-uber',
    predicateRef: { transactionId: 't2', field: 'imported_payee', extractor: 'exact', valueHash: hash('DL*UBER') },
    evidence: [{ transactionId: 't2', role: 'positive', transactionHash: hash('transaction-2') }],
    dependencyHash: hash('dependency-two'), evidenceSignature: hash('evidence-two'),
  });
  store.mergeCandidates(run.id, [preCandidate(), second]);
  const ids = store.listProposals().map(proposal => proposal.id);

  assert.throws(() => store.setProposalDecisions({
    proposalIds: [ids[0], 'missing-proposal'], status: 'approved', expectedStatuses: ['new'],
  }), error => /** @type {any} */ (error).code === 'PROPOSAL_NOT_FOUND');
  assert.deepEqual(store.listProposals().map(proposal => proposal.status), ['new', 'new']);

  const approved = store.setProposalDecisions({ proposalIds: ids, status: 'approved', expectedStatuses: ['new'] });
  assert.deepEqual(approved.map(proposal => proposal.status), ['approved', 'approved']);
  assert.throws(() => store.setProposalDecisions({
    proposalIds: ids, status: 'rejected', expectedStatuses: ['new'],
  }), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.deepEqual(store.listProposals().map(proposal => proposal.status), ['approved', 'approved']);
});

test('restaura aprovação transitória em lote somente se a identidade não mudou', t => {
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate(), preCandidate({
    predicate: 'DL*UBER', targetId: 'p-uber',
    predicateRef: { transactionId: 't2', field: 'imported_payee', extractor: 'exact', valueHash: hash('DL*UBER') },
    evidence: [{ transactionId: 't2', role: 'positive', transactionHash: hash('transaction-2') }],
    dependencyHash: hash('dependency-two'), evidenceSignature: hash('evidence-two'),
  })]);
  const proposals = store.listProposals();
  const approved = store.setProposalDecisions({
    proposalIds: proposals.map(proposal => proposal.id), status: 'approved', expectedStatuses: ['new'],
  });
  const expected = approved.map(proposal => ({
    id: proposal.id, version: proposal.version, dependencyHash: proposal.dependencyHash,
    semanticKey: proposal.semanticKey, decidedAt: proposal.decidedAt,
  }));

  const restored = store.restoreProposalDecisions({
    proposalIds: approved.map(proposal => proposal.id), expectedProposals: expected,
  });

  assert.deepEqual(restored.map(proposal => proposal.status), ['new', 'new']);
  assert.deepEqual(store.listProposals().map(proposal => [proposal.status, proposal.decidedAt, proposal.decisionReason]), [
    ['new', null, null], ['new', null, null],
  ]);
});

test('restauração rejeita snapshot sem decidedAt em vez de tratá-lo como wildcard', t => {
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate()]);
  const proposal = store.listProposals()[0];
  const approved = store.setProposalDecisions({
    proposalIds: [proposal.id], status: 'approved', expectedStatuses: ['new'],
  })[0];
  const { decidedAt, ...withoutDecidedAt } = {
    id: approved.id, version: approved.version, dependencyHash: approved.dependencyHash,
    semanticKey: approved.semanticKey, decidedAt: approved.decidedAt,
  };
  assert.ok(decidedAt);

  assert.throws(() => store.restoreProposalDecisions({
    proposalIds: [approved.id], expectedProposals: [withoutDecidedAt],
  }), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(store.getProposal(approved.id).status, 'approved');
});

test('restauração compara decidedAt explicitamente, inclusive null', t => {
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate()]);
  const proposal = store.listProposals()[0];
  const approved = store.setProposalDecisions({
    proposalIds: [proposal.id], status: 'approved', expectedStatuses: ['new'],
  })[0];
  const identity = {
    id: approved.id, version: approved.version, dependencyHash: approved.dependencyHash,
    semanticKey: approved.semanticKey,
  };

  for (const decidedAt of [null, '2026-01-01T00:00:00.000Z']) {
    assert.throws(() => store.restoreProposalDecisions({
      proposalIds: [approved.id], expectedProposals: [{ ...identity, decidedAt }],
    }), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
    assert.equal(store.getProposal(approved.id).status, 'approved');
  }
});

test('restauração condicional não aplica prefixo quando outra alteração venceu', t => {
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate(), preCandidate({
    predicate: 'DL*UBER', targetId: 'p-uber',
    predicateRef: { transactionId: 't2', field: 'imported_payee', extractor: 'exact', valueHash: hash('DL*UBER') },
    evidence: [{ transactionId: 't2', role: 'positive', transactionHash: hash('transaction-2') }],
    dependencyHash: hash('dependency-two'), evidenceSignature: hash('evidence-two'),
  })]);
  const proposals = store.listProposals();
  const approved = store.setProposalDecisions({
    proposalIds: proposals.map(proposal => proposal.id), status: 'approved', expectedStatuses: ['new'],
  });
  const expected = approved.map(proposal => ({
    id: proposal.id, version: proposal.version, dependencyHash: proposal.dependencyHash,
    semanticKey: proposal.semanticKey, decidedAt: proposal.decidedAt,
  }));
  const db = new Database(store.dbPath);
  db.prepare("UPDATE regras_proposals SET status = 'rejected', decided_at = ? WHERE id = ?")
    .run(new Date().toISOString(), approved[1].id);
  db.close();

  assert.throws(() => store.restoreProposalDecisions({
    proposalIds: approved.map(proposal => proposal.id), expectedProposals: expected,
  }), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.deepEqual(store.listProposals().map(proposal => proposal.status), ['approved', 'rejected']);
});

for (const [extractor, rawText] of [['normalizedNotes', 'nota-a'], ['bankCharge', 'cobranca de juros']]) {
  test(`sugestão de ${extractor} persiste só IDs/hashes e é listável por tipo`, t => {
    // Falha se o texto da nota vazar para o sidecar ou se o novo tipo não rondar o contrato v1.
    const store = makeStore(t);
    const run = runFor(store);
    const valueHash = hash(rawText);
    store.mergeCandidates(run.id, [{
      kind: 'payee', origin: 'payee', status: 'new', confidence: 'low',
      ruleTemplate: { type: 'payeeSuggestion', field: 'notes', op: 'is', targetPayeeId: null, valueHash },
      predicateRef: { transactionId: 't1', field: 'notes', extractor, valueHash },
      semanticKey: hash('payee-semantic'), dependencyHash: hash('payee-dependency'),
      evidenceSignature: hash('payee-evidence'),
      metrics: { occurrences: 3, consistency: 1, recentOccurrences: 3, positiveCount: 3, distribution: [{ targetId: 'new-payee', count: 3 }] },
      conflicts: [], evidence: [{ transactionId: 't1', role: 'positive', transactionHash: hash('txn-1') }],
    }]);

    const [stored] = store.listProposals({ kind: 'payee' });
    assert.equal(stored.kind, 'payee');
    assert.equal(stored.origin, 'payee');
    assert.equal(stored.confidence, 'low');
    assert.deepEqual(stored.ruleTemplate, { type: 'payeeSuggestion', field: 'notes', op: 'is', targetPayeeId: null, valueHash });
    assert.deepEqual(stored.predicateRef, { transactionId: 't1', field: 'notes', extractor, valueHash });
    const db = new Database(store.dbPath, { readonly: true });
    try {
      const bytes = [store.dbPath, `${store.dbPath}-wal`].filter(file => fs.existsSync(file))
        .map(file => fs.readFileSync(file));
      assert.equal(bytes.some(item => item.includes(Buffer.from(rawText))), false);
    } finally { db.close(); }
  });
}

test('candidato de favorecido vazio recusa texto solto no template e referência divergente', t => {
  // Falha se uma forma livre ou um hash que não casa com a condição puder ser gravado.
  const store = makeStore(t);
  const run = runFor(store);
  const base = {
    kind: 'payee', origin: 'payee', status: 'new', confidence: 'low',
    ruleTemplate: { type: 'payeeSuggestion', field: 'notes', op: 'is', targetPayeeId: null, valueHash: hash('nota-a') },
    predicateRef: { transactionId: 't1', field: 'notes', extractor: 'normalizedNotes', valueHash: hash('nota-a') },
    semanticKey: hash('payee-semantic'), dependencyHash: hash('payee-dependency'),
    evidenceSignature: hash('payee-evidence'), metrics: {}, conflicts: [], evidence: [],
  };
  assert.throws(() => store.mergeCandidates(run.id, [{ ...base, ruleTemplate: { ...base.ruleTemplate, name: 'Nota A' } }]));
  assert.throws(() => store.mergeCandidates(run.id, [{ ...base, predicateRef: { ...base.predicateRef, valueHash: hash('outra') } }]));
  assert.deepEqual(store.listProposals(), []);
});



test('fila deduplica análise pendente e recupera job interrompido', t => {
  const store = makeStore(t);
  const first = store.enqueueAnalysis({ source: 'manual', force: true });
  const second = store.enqueueAnalysis({ source: 'manual', force: true });
  assert.equal(second.id, first.id);
  assert.equal(store.claimAnalysisJob().id, first.id);
  store.recoverInterruptedJobs();
  assert.equal(store.claimAnalysisJob().id, first.id);
});

test('recovery termina runs interrompidos e reabre um único retry', t => {
  const store = makeStore(t);
  const job = store.enqueueAnalysis({ source: 'daily', force: false });
  const running = store.claimAnalysisJob();
  store.beginRun(running, hash('interrupted-snapshot'), 1);

  assert.equal(store.recoverInterruptedJobs(), 1);
  assert.equal(store.getStatus().job.status, 'pending');
  assert.equal(store.getStatus().lastRun.status, 'interrupted');
  assert.match(store.getStatus().lastRun.error, /restart/i);

  const retried = store.claimAnalysisJob();
  assert.equal(retried.id, job.id);
  store.beginRun(retried, hash('retry-snapshot'), 1);
  const db = new Database(store.dbPath, { readonly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM regras_analysis_runs WHERE status = 'running'").get().count, 1);
  } finally { db.close(); }
});

test('manual promove daily pending para force sem trocar o job ID', t => {
  const store = makeStore(t);
  const daily = store.enqueueAnalysis({ source: 'daily', force: false });
  const manual = store.enqueueAnalysis({ source: 'manual', force: true });

  assert.equal(manual.id, daily.id);
  assert.equal(manual.source, 'manual');
  assert.equal(manual.force, true);
  assert.equal(manual.status, 'pending');
});

test('novo manual após recovery consome rerun_requested do retry promovido', t => {
  const store = makeStore(t);
  const daily = store.enqueueAnalysis({ source: 'daily', force: false });
  store.claimAnalysisJob();
  store.enqueueAnalysis({ source: 'manual', force: true });
  assert.equal(store.recoverInterruptedJobs(), 1);

  const retry = store.getStatus().job;
  assert.equal(retry.id, daily.id);
  assert.equal(retry.rerunRequested, true);
  const promoted = store.enqueueAnalysis({ source: 'manual', force: true });
  assert.equal(promoted.id, daily.id);
  assert.equal(promoted.source, 'manual');
  assert.equal(promoted.force, true);
  assert.equal(promoted.rerunRequested, false);

  const claimed = store.claimAnalysisJob();
  assert.equal(claimed.id, promoted.id);
  const run = store.beginRun(claimed, hash('promoted-retry'), 0);
  store.completeRun(run.id, { status: 'completed' });
  assert.equal(store.hasPendingAnalysisJob(), false);
  const db = new Database(store.dbPath, { readonly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM regras_analysis_jobs').get().count, 1); }
  finally { db.close(); }
});

test('manual durante run cria sucessor forçado apenas após término', t => {
  const store = makeStore(t);
  const daily = store.enqueueAnalysis({ source: 'daily', force: false });
  const running = store.claimAnalysisJob();
  const manual = store.enqueueAnalysis({ source: 'manual', force: true });
  assert.equal(manual.id, daily.id);
  assert.equal(manual.status, 'running');
  assert.equal(manual.rerunRequested, true);

  const run = store.beginRun(running, hash('daily-snapshot'), 0);
  store.completeRun(run.id, { status: 'completed' });
  const successor = store.claimAnalysisJob();
  assert.notEqual(successor.id, daily.id);
  assert.equal(successor.source, 'manual');
  assert.equal(successor.force, true);
});

test('manual durante run que falha preserva sucessor forçado', t => {
  const store = makeStore(t);
  store.enqueueAnalysis({ source: 'daily', force: false });
  const running = store.claimAnalysisJob();
  store.enqueueAnalysis({ source: 'manual', force: true });
  const run = store.beginRun(running, hash('failing-daily-snapshot'), 0);

  store.completeRun(run.id, { status: 'failed', error: 'snapshot caiu' });
  const successor = store.claimAnalysisJob();

  assert.equal(successor.source, 'manual');
  assert.equal(successor.force, true);
});

test('falha antes de criar run também materializa sucessor manual solicitado', t => {
  const store = makeStore(t);
  store.enqueueAnalysis({ source: 'daily', force: false });
  const running = store.claimAnalysisJob();
  store.enqueueAnalysis({ source: 'manual', force: true });

  store.failAnalysisJob(running.id, 'API indisponível');
  const successor = store.claimAnalysisJob();

  assert.equal(successor.source, 'manual');
  assert.equal(successor.force, true);
});

test('conclusão repetida não materializa o sucessor manual duas vezes', t => {
  const store = makeStore(t);
  store.enqueueAnalysis({ source: 'daily', force: false });
  const running = store.claimAnalysisJob();
  store.enqueueAnalysis({ source: 'manual', force: true });
  const run = store.beginRun(running, hash('idempotent-finish'), 0);

  store.completeRun(run.id, { status: 'completed' });
  assert.doesNotThrow(() => store.completeRun(run.id, { status: 'completed' }));
  const db = new Database(store.dbPath, { readonly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM regras_analysis_jobs WHERE source = 'manual'").get().count, 1);
  } finally { db.close(); }
});

test('completeRun preserva terminal completed contra chamada tardia failed', t => {
  const store = makeStore(t);
  const running = store.enqueueAnalysis({ source: 'manual', force: true });
  store.claimAnalysisJob();
  const run = store.beginRun(running, hash('monotonic-completed'), 0);
  const completed = store.completeRun(run.id, { status: 'completed' });
  const repeated = store.completeRun(run.id, { status: 'failed', error: 'tarde demais' });

  assert.deepEqual(repeated, completed);
  assert.equal(store.getStatus().job.status, 'completed');
  assert.equal(store.getStatus().job.error, null);
  assert.equal(store.recoverInterruptedJobs(), 0);
  assert.deepEqual(store.getStatus().lastRun, completed);
});

test('completeRun preserva failed e unchanged contra transições concorrentes tardias', t => {
  const store = makeStore(t);
  const failedJob = store.enqueueAnalysis({ source: 'manual', force: true });
  store.claimAnalysisJob();
  const failedRun = store.beginRun(failedJob, hash('monotonic-failed'), 0);
  const failed = store.completeRun(failedRun.id, { status: 'failed', error: 'causa original' });
  assert.deepEqual(store.completeRun(failedRun.id, { status: 'completed' }), failed);

  const unchangedJob = store.enqueueAnalysis({ source: 'daily', force: false });
  store.claimAnalysisJob();
  const unchangedRun = store.beginRun(unchangedJob, hash('monotonic-unchanged'), 0);
  const unchanged = store.completeRun(unchangedRun.id, { status: 'unchanged' });
  assert.deepEqual(store.completeRun(unchangedRun.id, { status: 'failed', error: 'concorrente' }), unchanged);
});

test('completeRun rejeita outcomes internos sem tocar run ou job', t => {
  const store = makeStore(t);
  const job = store.enqueueAnalysis({ source: 'manual', force: true });
  const running = store.claimAnalysisJob();
  const run = store.beginRun(running, hash('internal-outcome'), 1);
  const before = store.getStatus();

  assert.throws(() => store.completeRun(run.id, { status: 'running' }), /outcome/i);
  assert.throws(() => store.completeRun(run.id, { status: 'interrupted', error: 'público' }), /outcome/i);
  assert.deepEqual(store.getStatus(), before);
  assert.equal(store.getStatus().job.id, job.id);
  assert.equal(store.getStatus().job.status, 'running');
  assert.equal(store.getStatus().lastRun.status, 'running');

  assert.equal(store.recoverInterruptedJobs(), 1);
  assert.equal(store.getStatus().job.status, 'pending');
  assert.equal(store.getStatus().lastRun.status, 'interrupted');
});

test('restart preserva intenção manual e encerra todos os runs legados', t => {
  const store = makeStore(t);
  const daily = store.enqueueAnalysis({ source: 'daily', force: false });
  const running = store.claimAnalysisJob();
  store.beginRun(running, hash('first-run'), 1);
  store.enqueueAnalysis({ source: 'manual', force: true });
  const db = new Database(store.dbPath);
  try {
    db.prepare(`INSERT INTO regras_analysis_runs(id, job_id, source, force, status, snapshot_hash, transaction_count, started_at)
      VALUES (?, ?, 'daily', 0, 'running', ?, 0, ?)`).run('legacy-running-run', daily.id, hash('legacy-run'), new Date().toISOString());
  } finally { db.close(); }

  assert.equal(store.recoverInterruptedJobs(), 1);
  const retry = store.claimAnalysisJob();
  assert.equal(retry.id, daily.id);
  assert.equal(retry.rerunRequested, true);
  const retryRun = store.beginRun(retry, hash('after-restart'), 2);
  store.completeRun(retryRun.id, { status: 'completed' });
  const successor = store.claimAnalysisJob();
  assert.equal(successor.source, 'manual');
  assert.equal(successor.force, true);
  const verify = new Database(store.dbPath, { readonly: true });
  try {
    assert.equal(verify.prepare("SELECT COUNT(*) AS count FROM regras_analysis_runs WHERE status = 'interrupted'").get().count, 2);
  } finally { verify.close(); }
});

test('falha atômica conclui somente job running e é idempotente', t => {
  const store = makeStore(t);
  const queued = store.enqueueAnalysis({ source: 'manual', force: true });
  const running = store.claimAnalysisJob();
  assert.equal(running.id, queued.id);

  const failed = store.failAnalysisJob(running.id, 'snapshot indisponível');
  const repeated = store.failAnalysisJob(running.id, 'erro posterior');

  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'snapshot indisponível');
  assert.deepEqual(repeated, failed);
});

test('falha tardia nunca rebaixa job completed', t => {
  const store = makeStore(t);
  const job = store.enqueueAnalysis({ source: 'manual', force: true });
  store.claimAnalysisJob();
  const run = store.beginRun(job, hash('completed-snapshot'), 0);
  store.completeRun(run.id, { status: 'completed' });

  const result = store.failAnalysisJob(job.id, 'erro depois da conclusão');

  assert.equal(result.status, 'completed');
  assert.equal(result.error, null);
});

test('consulta jobs por source em janela [início, fim) e conta falhas', t => {
  const start = '2026-08-21T03:00:00.000Z';
  const end = '2026-08-22T03:00:00.000Z';

  const atStart = makeStore(t);
  const failed = atStart.enqueueAnalysis({ source: 'daily', force: false });
  atStart.claimAnalysisJob();
  atStart.failAnalysisJob(failed.id, 'falha esperada');
  setJobCreatedAt(atStart, failed.id, start);
  assert.equal(atStart.hasAnalysisJobInWindow('daily', start, end), true);
  assert.equal(atStart.hasAnalysisJobInWindow('manual', start, end), false);

  const atEnd = makeStore(t);
  const excluded = atEnd.enqueueAnalysis({ source: 'daily', force: false });
  setJobCreatedAt(atEnd, excluded.id, end);
  assert.equal(atEnd.hasAnalysisJobInWindow('daily', start, end), false);
});

test('consulta temporal valida source, ISO canônico e ordem da janela', t => {
  const store = makeStore(t);
  const start = '2026-08-21T03:00:00.000Z';
  const end = '2026-08-22T03:00:00.000Z';

  assert.throws(() => store.hasAnalysisJobInWindow('merchant-name', start, end), /source/i);
  assert.throws(() => store.hasAnalysisJobInWindow('daily', '2026-08-21', end), /ISO/i);
  assert.throws(() => store.hasAnalysisJobInWindow('daily', end, start), /window/i);
});

test('consulta pending não depende do latest quando timestamps empatam', t => {
  const store = makeStore(t);
  const completed = store.enqueueAnalysis({ source: 'manual', force: true });
  store.claimAnalysisJob();
  const run = store.beginRun(completed, hash('completed-before-pending'), 0);
  store.completeRun(run.id, { status: 'completed' });
  const pending = store.enqueueAnalysis({ source: 'daily', force: false });
  const tiedAt = '2026-08-21T12:00:00.000Z';
  setJobCreatedAt(store, completed.id, tiedAt);
  setJobCreatedAt(store, pending.id, tiedAt);

  assert.equal(store.hasPendingAnalysisJob(), true);
});

test('enfileiramento diário consulta a janela e insere na mesma transação', t => {
  const store = makeStore(t);
  const start = '2026-08-21T03:00:00.000Z';
  const end = '2026-08-22T03:00:00.000Z';

  const first = store.enqueueAnalysisInWindow(
    { source: 'daily', force: false }, start, end,
  );
  const second = store.enqueueAnalysisInWindow(
    { source: 'daily', force: false }, start, end,
  );

  assert.equal(first.source, 'daily');
  assert.equal(second, null);
});

test('decisão rejeitada permanece quando o candidato não muda materialmente', t => {
  const store = makeStore(t);
  const firstRun = runFor(store);
  store.mergeCandidates(firstRun.id, [preCandidate()]);
  const proposal = store.listProposals()[0];
  assert.equal(proposal.status, 'new');
  decide(store, proposal.id, 'rejected', 'não quero');

  const secondRun = runFor(store);
  store.mergeCandidates(secondRun.id, [preCandidate({ evidenceSignature: hash('evidence-v2'), consistency: 0.99 })]);
  assert.equal(store.getProposal(proposal.id).status, 'rejected');
});

test('evidência mais forte reabre proposta rejeitada como nova', t => {
  const store = makeStore(t);
  const firstRun = runFor(store);
  store.mergeCandidates(firstRun.id, [preCandidate({ consistency: 0.80 })]);
  const proposal = store.listProposals()[0];
  decide(store, proposal.id, 'rejected');

  const secondRun = runFor(store);
  store.mergeCandidates(secondRun.id, [preCandidate({ consistency: 0.95, evidenceSignature: hash('evidence-v2') })]);
  const reopened = store.getProposal(proposal.id);
  assert.equal(reopened.status, 'new');
  assert.equal(reopened.version, 2);
  assert.equal(reopened.decidedAt, null);
});

test('rejeição continua quando a evidência enfraquece', t => {
  // Fails if a drop in confidence or consistency resurfaces what the user already refused.
  const store = makeStore(t);
  store.mergeCandidates(runFor(store).id, [preCandidate({ confidence: 'high', consistency: 0.95 })]);
  const proposal = store.listProposals()[0];
  decide(store, proposal.id, 'rejected');

  store.mergeCandidates(runFor(store).id, [preCandidate({ confidence: 'medium', consistency: 0.75, evidenceSignature: hash('evidence-v2') })]);
  assert.equal(store.getProposal(proposal.id).status, 'rejected');
});

test('rejeitada reaberta assume o status da avaliação, não "nova" às cegas', t => {
  // Fails if a reopened proposal that is now blocked shows up as applicable.
  const store = makeStore(t);
  store.mergeCandidates(runFor(store).id, [preCandidate({ confidence: 'medium' })]);
  const proposal = store.listProposals()[0];
  decide(store, proposal.id, 'rejected');

  store.mergeCandidates(runFor(store).id, [preCandidate({
    confidence: 'high', status: 'conflict',
    conflicts: [{ code: 'overlap', entityId: 'rule-x', blocking: true, dependencyHash: hash('rule-x') }],
  })]);
  assert.equal(store.getProposal(proposal.id).status, 'conflict');
});

function markApplied(store, proposalId) {
  const db = new Database(store.dbPath);
  try { db.prepare("UPDATE regras_proposals SET status = 'applied' WHERE id = ?").run(proposalId); }
  finally { db.close(); }
}

test('proposta aplicada cuja regra não cobre mais o candidato vira conflito de drift', t => {
  // Fails while a rule created by an application can be deleted or edited in Actual unnoticed.
  const store = makeStore(t);
  store.mergeCandidates(runFor(store).id, [preCandidate()]);
  const proposal = store.listProposals()[0];
  markApplied(store, proposal.id);

  store.mergeCandidates(runFor(store).id, [preCandidate({ status: 'obsolete', coverage: 'covered' })]);
  assert.equal(store.getProposal(proposal.id).status, 'applied');

  store.mergeCandidates(runFor(store).id, [preCandidate()]);
  const drifted = store.getProposal(proposal.id);
  assert.equal(drifted.status, 'conflict');
  assert.ok(drifted.conflicts.some(conflict => conflict.code === 'drift' && conflict.blocking));
});

test('rollback rejeita as propostas da aplicação revertida', t => {
  // Fails while a rolled-back proposal stays "applied" with no rule behind it.
  const store = makeStore(t);
  store.mergeCandidates(runFor(store).id, [preCandidate(), preCandidate({ predicate: 'DL*OUTRA', targetId: 'p-outra' })]);
  const [first, second] = store.listProposals().sort((left, right) => left.id.localeCompare(right.id));
  const identity = proposal => ({ id: proposal.id, version: proposal.version, dependencyHash: proposal.dependencyHash, semanticKey: proposal.semanticKey });
  for (const proposal of [first, second]) decide(store, proposal.id, 'approved');
  const application = store.createApplication({ proposalIds: [first.id, second.id] });
  store.finalizeApplication(application.id, [first, second].map(identity));
  // Outra aplicação concluída ainda mantém a regra da segunda proposta.
  const db = new Database(store.dbPath);
  try {
    db.prepare(`INSERT INTO regras_applications(id, status, proposal_ids_json, started_at) VALUES ('later', 'completed', ?, ?)`)
      .run(JSON.stringify([second.id]), '2026-09-26T12:00:00.000Z');
  } finally { db.close(); }

  const rollback = store.createApplication({ proposalIds: [first.id, second.id] });
  store.finalizeRollback(application.id, rollback.id);
  assert.equal(store.getProposal(first.id).status, 'rejected');
  assert.equal(store.getProposal(first.id).decisionReason, 'Aplicação revertida');
  assert.equal(store.getProposal(second.id).status, 'applied');
});

test('proposta ativa ausente da análise mais recente torna-se obsoleta', t => {
  const store = makeStore(t);
  const firstRun = runFor(store);
  store.mergeCandidates(firstRun.id, [preCandidate()]);
  const proposal = store.listProposals()[0];

  const secondRun = runFor(store);
  store.mergeCandidates(secondRun.id, []);
  assert.equal(store.getProposal(proposal.id).status, 'obsolete');
});

test('cobertura nova encerra proposta aprovada antes de qualquer aplicação', t => {
  // Fails if an interrupted approval can survive a fresh covered/obsolete evaluation.
  const store = makeStore(t);
  const firstRun = runFor(store);
  store.mergeCandidates(firstRun.id, [preCandidate()]);
  const proposal = store.listProposals()[0];
  decide(store, proposal.id, 'approved');

  const secondRun = runFor(store);
  store.mergeCandidates(secondRun.id, [preCandidate({
    status: 'obsolete', dependencyHash: hash('covered-dependency'),
    conflicts: [{ code: 'managed_rule', entityId: 'legacy-rule', blocking: false, dependencyHash: hash('legacy-rule') }],
  })]);
  const covered = store.getProposal(proposal.id);
  assert.equal(covered.status, 'obsolete');
  assert.equal(covered.decidedAt, null);
  assert.equal(covered.decisionReason, null);
});

test('candidato PRE armazena somente template sem texto e referências hasheadas', t => {
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate()]);
  const proposal = store.listProposals()[0];
  const rawFile = fs.readFileSync(store.dbPath);
  assert.equal(rawFile.includes(Buffer.from('DL*IFOOD')), false);
  assert.equal(proposal.ruleTemplate.conditions[1].value, null);
  assert.deepEqual(proposal.predicateRef, {
    transactionId: 't1', field: 'imported_payee', extractor: 'exact', valueHash: hash('DL*IFOOD'),
  });
});

test('rejeita texto arbitrário aninhado em métricas e conflitos', t => {
  const store = makeStore(t);
  const run = runFor(store);
  assert.throws(() => store.mergeCandidates(run.id, [preCandidate({
    metrics: { occurrences: 3, consistency: 0.95, recentOccurrences: 1, nested: { detail: 'DL*IFOOD' } },
  })]), /métricas|metrics/i);
  assert.throws(() => store.mergeCandidates(run.id, [preCandidate({
    conflicts: [{ code: 'overlap', detail: 'DL*IFOOD' }],
  })]), /conflitos|conflicts/i);
  assert.deepEqual(store.listProposals(), []);
});

test('rejeita hashes que não são SHA-256 em referências e evidências de proposta', t => {
  const store = makeStore(t);
  const run = runFor(store);
  assert.throws(() => store.mergeCandidates(run.id, [preCandidate({
    predicateRef: { transactionId: 't1', field: 'imported_payee', extractor: 'exact', valueHash: 'DL*IFOOD' },
  })]), /SHA-256/);
  assert.throws(() => store.mergeCandidates(run.id, [preCandidate({
    evidence: [{ transactionId: 't1', role: 'positive', transactionHash: 'DL*IFOOD' }],
  })]), /SHA-256/);
});

test('rejeita REGULAR com condição textual em vez de persistir forma livre', t => {
  const store = makeStore(t);
  const run = runFor(store);
  const candidate = {
    kind: 'regular', origin: 'detector',
    rule: {
      stage: null, conditionsOp: 'and',
      conditions: [ON_BUDGET, { field: 'category', op: 'is', value: null }, { field: 'payee', op: 'is', value: 'p1' },
        { field: 'notes', op: 'contains', value: 'DL*IFOOD' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }],
    },
    metrics: { occurrences: 3, consistency: 1, recentOccurrences: 1 }, conflicts: [],
    dependencyHash: hash('dependency'), evidenceSignature: hash('evidence'), evidence: [], confidence: 'high',
  };
  assert.throws(() => store.mergeCandidates(run.id, [candidate]), /REGULAR/);
  assert.deepEqual(store.listProposals(), []);
});

test('PRE projeta todos os valores de predicados textuais para null', t => {
  const store = makeStore(t);
  const run = runFor(store);
  const candidate = preCandidate({
    rule: {
      stage: 'pre', conditionsOp: 'and',
      conditions: [ON_BUDGET, { field: 'notes', op: 'contains', value: 'DL*IFOOD' },
        { field: 'imported_payee', op: 'is', value: 'IFOOD *123' }],
      actions: [{ field: 'payee', op: 'set', value: 'p-ifood' }],
    },
    predicateRef: { transactionId: 't1', field: 'notes', extractor: 'merchantToken', valueHash: hash('IFOOD') },
  });
  store.mergeCandidates(run.id, [candidate]);
  const values = store.listProposals()[0].ruleTemplate.conditions
    .filter(condition => ['notes', 'imported_payee'].includes(condition.field)).map(condition => condition.value);
  assert.deepEqual(values, [null, null]);
});

test('contrato v1 de métricas aceita agregado documentado e rejeita extensão desconhecida', t => {
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate({
    metrics: {
      occurrences: 3, consistency: 0.95, recentOccurrences: 1, onBudgetMatches: 3,
      offBudgetExposure: 0, hasScheduleImpact: false, distribution: [{ targetId: 'c1', count: 3 }],
    },
    conflicts: [{ code: 'overlap', entityId: 'rule-1', count: 1, blocking: true, dependencyHash: hash('overlap') }],
  })]);
  const proposal = store.listProposals()[0];
  assert.deepEqual(proposal.metrics, {
    occurrences: 3, consistency: 0.95, recentOccurrences: 1, onBudgetMatches: 3,
    offBudgetExposure: 0, hasScheduleImpact: false, distribution: [{ targetId: 'c1', count: 3 }],
  });
  assert.deepEqual(proposal.conflicts, [{
    code: 'overlap', entityId: 'rule-1', count: 1, blocking: true, dependencyHash: hash('overlap'),
  }]);
  assert.throws(() => store.mergeCandidates(run.id, [preCandidate({
    metrics: { occurrences: 3, consistency: 0.95, recentOccurrences: 1, futureAggregate: 1 },
  })]), /metrics/i);
});

test('adoção de regra administrada atualiza hash sem trocar o ID do Actual', t => {
  const store = makeStore(t);
  const semanticKey = hash('rule-key');
  store.adoptManagedRules([{ semanticKey, actualRuleId: 'actual-1', kind: 'regular', semanticHash: hash('rule-v1'), source: 'initial' }]);
  store.adoptManagedRules([{ semanticKey, actualRuleId: 'actual-1', kind: 'regular', semanticHash: hash('rule-v2'), source: 'initial' }]);
  assert.deepEqual(store.listManagedRules(), [{
    semanticKey, actualRuleId: 'actual-1', kind: 'regular', semanticHash: hash('rule-v2'), source: 'initial',
    adoptedAt: store.listManagedRules()[0].adoptedAt, lastSeenAt: store.listManagedRules()[0].lastSeenAt, rule: null,
  }]);
});

test('formato da regra administrada guarda só IDs e não é sobrescrito pelo preenchimento', t => {
  // Falha se texto do banco, de notes ou de `contains` chegar ao SQLite, ou se o preenchimento trocar um formato já guardado.
  const store = makeStore(t);
  const rule = {
    id: 'actual-1', stage: 'pre', conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'account', op: 'is', value: 'account-1' },
      { field: 'imported_payee', op: 'contains', value: 'DL*IFOOD' },
      { field: 'notes', op: 'is', value: 'compra sensível' },
      { field: 'payee', op: 'contains', value: 'IFOOD' },
      { field: 'payee', op: 'is', value: null },
    ], actions: [{ field: 'payee', op: 'set', value: 'payee-ifood' }],
  };
  store.adoptManagedRules([{ semanticKey: hash('k1'), actualRuleId: 'actual-1', kind: 'pre', semanticHash: hash('h1'), source: 'initial', rule }]);
  store.adoptManagedRules([{ semanticKey: hash('k2'), actualRuleId: 'actual-2', kind: 'pre', semanticHash: hash('h2'), source: 'initial' }]);
  const shape = {
    stage: 'pre', conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'account', op: 'is', value: 'account-1' },
      { field: 'imported_payee', op: 'contains', value: null },
      { field: 'notes', op: 'is', value: null },
      { field: 'payee', op: 'contains', value: null },
      { field: 'payee', op: 'is', value: null },
    ], actions: [{ field: 'payee', op: 'set', value: 'payee-ifood' }],
  };
  const other = { ...rule, actions: [{ field: 'payee', op: 'set', value: 'payee-other' }] };
  assert.equal(store.recordManagedRuleShapes([{ actualRuleId: 'actual-1', rule: other }, { actualRuleId: 'actual-2', rule: other }]), 1);
  const byId = new Map(store.listManagedRules().map(item => [item.actualRuleId, item.rule]));
  assert.deepEqual(byId.get('actual-1'), shape);
  assert.equal(byId.get('actual-2').actions[0].value, 'payee-other');
  const files = [store.dbPath, `${store.dbPath}-wal`].filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file));
  for (const text of ['DL*IFOOD', 'compra sensível', 'IFOOD']) {
    assert.equal(files.some(bytes => bytes.includes(Buffer.from(text))), false, text);
  }
  assert.throws(() => store.recordManagedRuleShapes([{ actualRuleId: 'actual-2', rule: { stage: 'pre' } }]), /shape/);
});

test('rejeita hashes inválidos sem persistir runs, regras administradas ou backups', t => {
  const store = makeStore(t);
  assert.throws(() => store.beginRun({ source: 'test', force: true }, 'DL*IFOOD', 1), /SHA-256/);
  assert.equal(tableCount(store, 'analysis_runs'), 0);
  assert.throws(() => store.adoptManagedRules([{
    semanticKey: hash('rule-key'), actualRuleId: 'actual-1', kind: 'regular', semanticHash: 'DL*IFOOD', source: 'initial',
  }]), /SHA-256/);
  assert.equal(tableCount(store, 'managed_rules'), 0);
  assert.throws(() => store.createApplication({ proposalIds: ['proposal-1'], backupSha256: 'DL*IFOOD' }), /SHA-256/);
  assert.equal(tableCount(store, 'applications'), 0);

  const application = store.createApplication({ proposalIds: ['proposal-1'], backupSha256: hash('backup-v1') });
  assert.throws(() => store.updateApplication(application.id, { backupSha256: 'not-a-hash' }), /SHA-256/);
  assert.equal(store.getApplication(application.id).backupSha256, hash('backup-v1'));
});

test('rejeita origin/status/proposalIds injetados sem gravar texto financeiro', t => {
  const store = makeStore(t);
  const run = runFor(store);
  assert.throws(() => store.mergeCandidates(run.id, [preCandidate({ origin: 'DL*IFOOD' })]), /origin/i);
  assert.throws(() => store.mergeCandidates(run.id, [preCandidate({ status: 'DL*IFOOD' })]), /status/i);
  assert.throws(() => store.createApplication({ proposalIds: [{ id: 'DL*IFOOD' }] }), /proposal IDs/i);
  assert.throws(() => store.createApplication({ proposalIds: ['DL*IFOOD'] }), /proposal IDs/i);
  assert.equal(tableCount(store, 'proposals'), 0);
  assert.equal(tableCount(store, 'proposal_evidence'), 0);
  assert.equal(tableCount(store, 'applications'), 0);
  assert.equal(fs.readFileSync(store.dbPath).includes(Buffer.from('DL*IFOOD')), false);
});

test('drift diagnóstico v1 persiste sem regra viva, texto ou evidência e rejeita campos extras', t => {
  const store = makeStore(t);
  const run = runFor(store);
  const expected = hash('expected');
  const current = hash('current');
  const drift = {
    kind: 'pre', origin: 'drift', status: 'conflict', confidence: 'low', semanticKey: hash('drift-key'),
    ruleTemplate: {
      type: 'managedRuleDrift', actualRuleId: 'actual-1', managedKind: 'pre',
      expectedSemanticHash: expected, currentSemanticHash: current, structuralState: 'valid',
    },
    predicateRef: { transactionId: null, field: 'rule', extractor: 'literal', valueHash: current },
    metrics: { occurrences: 0, consistency: 0, recentOccurrences: 0, onBudgetMatches: 0, offBudgetExposure: 0,
      positiveCount: 0, contradictoryCount: 0, scheduleMatches: 0, hasScheduleImpact: false, hasBlockingConflict: true },
    conflicts: [{ code: 'drift', entityId: 'actual-1', blocking: true, dependencyHash: hash('drift-conflict') }],
    evidence: [], dependencyHash: hash('drift-dependency'), evidenceSignature: hash('drift-evidence'),
  };
  store.mergeCandidates(run.id, [drift]);
  const stored = store.listProposals()[0];
  assert.equal(stored.status, 'conflict');
  assert.deepEqual(stored.ruleTemplate, drift.ruleTemplate);
  assert.deepEqual(stored.predicateRef, drift.predicateRef);
  assert.deepEqual(stored.evidence, []);
  assert.throws(() => store.mergeCandidates(run.id, [{ ...drift, semanticKey: hash('drift-extra'), ruleTemplate: { ...drift.ruleTemplate, conditions: ['nota privada'] } }]), /drift/i);
  assert.equal(fs.readFileSync(store.dbPath).includes(Buffer.from('nota privada')), false);
});

test('rejeita transactionCount não inteiro sem criar analysis run nem gravar texto', t => {
  const store = makeStore(t);
  for (const value of ['DL*IFOOD', NaN, Infinity, -1, 1.5]) {
    assert.throws(() => store.beginRun({ source: 'test', force: true }, hash('snapshot'), /** @type {any} */ (value)), /transaction count/i);
  }
  assert.equal(tableCount(store, 'analysis_runs'), 0);
  assert.equal(fs.readFileSync(store.dbPath).includes(Buffer.from('DL*IFOOD')), false);
});

test('updateApplication mantém undefined e limpa explicitamente os campos anuláveis', t => {
  const store = makeStore(t);
  const application = store.createApplication({
    proposalIds: ['proposal-1'], backupPath: '/var/backups/one.sqlite', manifestPath: '/var/manifests/one.json',
    backupSha256: hash('backup'),
  });
  const first = store.updateApplication(application.id, { error: 'worker stopped' });
  const unchanged = store.updateApplication(application.id, {});
  assert.equal(unchanged.backupPath, first.backupPath);
  assert.equal(unchanged.manifestPath, first.manifestPath);
  assert.equal(unchanged.error, 'worker stopped');
  const cleared = store.updateApplication(application.id, { backupPath: null, manifestPath: null, error: null });
  assert.equal(cleared.backupPath, null);
  assert.equal(cleared.manifestPath, null);
  assert.equal(cleared.error, null);
  assert.equal(cleared.backupSha256, hash('backup'));
});

test('listApplications pagina o histórico mais recente sem perder campos de auditoria', t => {
  const store = makeStore(t);
  const first = store.createApplication({
    proposalIds: ['proposal-one'], backupSha256: hash('backup-one'), manifestPath: '/private/manifest-one.json',
  });
  store.updateApplication(first.id, { status: 'completed' });
  const second = store.createApplication({ proposalIds: ['proposal-two'], backupSha256: hash('backup-two') });
  store.updateApplication(second.id, { status: 'failed', error: 'failed safely' });
  const db = new Database(store.dbPath);
  db.prepare('UPDATE regras_applications SET started_at = ? WHERE id = ?').run('2026-08-21T10:00:00.000Z', first.id);
  db.prepare('UPDATE regras_applications SET started_at = ? WHERE id = ?').run('2026-08-21T11:00:00.000Z', second.id);
  db.close();

  assert.deepEqual(store.listApplications({ limit: 1, offset: 0 }), [{
    ...store.getApplication(second.id),
  }]);
  assert.deepEqual(store.listApplications({ limit: 1, offset: 1 }), [{
    ...store.getApplication(first.id),
  }]);
});

function expectedProposal(proposal) {
  return {
    id: proposal.id, version: proposal.version, dependencyHash: proposal.dependencyHash, semanticKey: proposal.semanticKey,
  };
}

test('finalizeApplication conclui aplicação e propostas aprovadas atomicamente', t => {
  // Fails if successful application and proposal closure can split across transactions.
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate({ targetId: 'p-one' }), preCandidate({ targetId: 'p-two' })]);
  const proposals = store.listProposals();
  for (const proposal of proposals) decide(store, proposal.id, 'approved');
  const application = store.createApplication({ proposalIds: proposals.map(proposal => proposal.id) });

  const completed = store.finalizeApplication(application.id, proposals.map(expectedProposal));

  assert.equal(completed.status, 'completed');
  assert.deepEqual(proposals.map(proposal => store.getProposal(proposal.id).status), ['applied', 'applied']);
});

test('finalizeApplication recusa versão/dependência alterada sem transição parcial', t => {
  // Fails if approval-time identity is not rechecked inside the final transaction.
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate({ targetId: 'p-one' }), preCandidate({ targetId: 'p-two' })]);
  const proposals = store.listProposals();
  for (const proposal of proposals) decide(store, proposal.id, 'approved');
  const application = store.createApplication({ proposalIds: proposals.map(proposal => proposal.id) });
  const db = new Database(store.dbPath);
  db.prepare('UPDATE regras_proposals SET version = version + 1, dependency_hash = ? WHERE id = ?').run(hash('changed'), proposals[1].id);
  db.close();

  assert.throws(() => store.finalizeApplication(application.id, proposals.map(expectedProposal)), error =>
    /** @type {any} */ (error).code === 'PROPOSAL_STALE' && /changed|version|dependency/i.test(/** @type {any} */ (error).message));
  assert.deepEqual(proposals.map(proposal => store.getProposal(proposal.id).status), ['approved', 'approved']);
  assert.equal(store.getApplication(application.id).status, 'running');
});

test('finalizeApplication reverte propostas se a atualização da aplicação falhar', t => {
  // Fails if a late DB error can commit applied proposals without the application.
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate()]);
  const proposal = store.listProposals()[0];
  decide(store, proposal.id, 'approved');
  const application = store.createApplication({ proposalIds: [proposal.id] });
  const db = new Database(store.dbPath);
  db.exec(`CREATE TRIGGER fail_application_finalize BEFORE UPDATE OF status ON regras_applications
    WHEN NEW.status = 'completed' BEGIN SELECT RAISE(ABORT, 'injected finalize failure'); END;`);
  db.close();

  assert.throws(() => store.finalizeApplication(application.id, [expectedProposal(proposal)]), /injected finalize failure/i);
  assert.equal(store.getProposal(proposal.id).status, 'approved');
  assert.equal(store.getApplication(application.id).status, 'running');
});

test('gate operacional bloqueia aplicações concorrentes e rollback_failed', t => {
  // Fails if two processes can begin Actual mutations concurrently through the sidecar.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-gate-'));
  const dbPath = path.join(dir, 'learning.sqlite');
  const first = createProposalStore({ dbPath });
  const second = createProposalStore({ dbPath });
  t.after(() => { first.close(); second.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const active = first.createApplication({ proposalIds: ['proposal-one'] });
  for (const status of ['pending', 'running', 'rolling_back', 'rollback_failed']) {
    first.updateApplication(active.id, { status });
    assert.throws(() => second.createApplication({ proposalIds: ['proposal-two'] }), /operation|application.*active|unresolved/i, status);
  }
  first.updateApplication(active.id, { status: 'rollback_failed' });
  assert.throws(() => second.createApplication({ proposalIds: ['proposal-two'] }), error => {
    const conflict = /** @type {any} */ (error);
    return conflict.code === 'APPLICATION_CONFLICT'
      && conflict.details?.applicationId === active.id
      && conflict.details?.applicationStatus === 'rollback_failed';
  });
  first.updateApplication(active.id, { status: 'failed' });
  const completed = second.createApplication({ proposalIds: ['proposal-two'] });
  second.updateApplication(completed.id, { status: 'completed' });
  const rolledBack = first.createApplication({ proposalIds: ['proposal-three'] });
  first.updateApplication(rolledBack.id, { status: 'rolled_back' });
  assert.equal(second.createApplication({ proposalIds: ['proposal-four'] }).status, 'running');
});

test('finalizeRollback conclui fonte e auditoria juntas ou nenhuma', t => {
  // Fails if manual rollback can leave source and rollback application statuses split.
  const store = makeStore(t);
  const source = store.createApplication({ proposalIds: ['proposal-one'] });
  store.updateApplication(source.id, { status: 'completed' });
  const rollback = store.createApplication({ proposalIds: ['proposal-one'] });
  const completed = store.finalizeRollback(source.id, rollback.id);
  assert.equal(completed.source.status, 'rolled_back');
  assert.equal(completed.rollback.status, 'completed');
});

test('finalizeRollback reverte ambas as transições se a segunda atualização falhar', t => {
  // Fails if a late rollback-audit DB failure leaves the source falsely marked rolled_back.
  const store = makeStore(t);
  const source = store.createApplication({ proposalIds: ['proposal-one'] });
  store.updateApplication(source.id, { status: 'completed' });
  const rollback = store.createApplication({ proposalIds: ['proposal-one'] });
  const db = new Database(store.dbPath);
  db.exec(`CREATE TRIGGER fail_rollback_finalize BEFORE UPDATE OF status ON regras_applications
    WHEN OLD.id = '${rollback.id}' AND NEW.status = 'completed' BEGIN SELECT RAISE(ABORT, 'injected rollback finalize failure'); END;`);
  db.close();

  assert.throws(() => store.finalizeRollback(source.id, rollback.id), /injected rollback finalize failure/i);
  assert.equal(store.getApplication(source.id).status, 'completed');
  assert.equal(store.getApplication(rollback.id).status, 'running');
});

test('finalizeRollback recusa auditoria que não referencia a mesma seleção', t => {
  // Fails if an unrelated rollback record can finalize a completed source application.
  const store = makeStore(t);
  const source = store.createApplication({ proposalIds: ['proposal-one'] });
  store.updateApplication(source.id, { status: 'completed' });
  const rollback = store.createApplication({ proposalIds: ['proposal-other'] });
  assert.throws(() => store.finalizeRollback(source.id, rollback.id), /proposal|selection|source/i);
  assert.equal(store.getApplication(source.id).status, 'completed');
  assert.equal(store.getApplication(rollback.id).status, 'running');
});

test('rejeita coerção de force antes de escrever jobs ou runs', t => {
  const store = makeStore(t);
  assert.throws(() => store.enqueueAnalysis(/** @type {any} */ ({ source: 'manual', force: 'true' })), /force/i);
  assert.equal(tableCount(store, 'analysis_jobs'), 0);
  assert.throws(() => store.beginRun({ source: 'test', force: 1 }, hash('snapshot'), 0), /force/i);
  assert.equal(tableCount(store, 'analysis_runs'), 0);
});


test('origem da IA: a última gravação da mesma transação vence', t => {
  // Fails if a second AI write for a transaction duplicates the row or keeps the stale category.
  const store = makeStore(t);
  store.recordAiCategorizations([
    { transactionId: 'tx-1', categoryId: 'c-food' },
    { transactionId: 'tx-2', categoryId: 'c-travel' },
  ]);
  store.recordAiCategorizations([{ transactionId: 'tx-1', categoryId: 'c-home' }]);
  assert.deepEqual(new Map(store.aiCategoriesByTransaction()), new Map([['tx-1', 'c-home'], ['tx-2', 'c-travel']]));
  assert.equal(tableCount(store, 'ai_categorizations'), 2);
});

test('origem da IA grava só IDs e recusa o lote inteiro com um item inválido', t => {
  // Fails if imported text reaches the sidecar or a partial batch is written.
  const store = makeStore(t);
  assert.throws(() => store.recordAiCategorizations([
    { transactionId: 'tx-1', categoryId: 'c-food' },
    { transactionId: 'DL*IFOOD SAO PAULO', categoryId: 'c-food' },
  ]), /transaction ID/);
  assert.equal(tableCount(store, 'ai_categorizations'), 0);
  assert.equal(store.recordAiCategorizations([]), 0);
});

test('contrato de métricas aceita a contagem de positivas da IA', t => {
  // Fails if the AI vote count is dropped or rejected on its way to SQLite.
  const store = makeStore(t);
  const run = runFor(store);
  store.mergeCandidates(run.id, [preCandidate({
    metrics: { occurrences: 3, consistency: 1, recentOccurrences: 1, positiveCount: 3, aiPositiveCount: 2 },
  })]);
  assert.equal(store.listProposals()[0].metrics.aiPositiveCount, 2);
});

test('fachada registra só o que a IA gravou de fato, nunca em dry-run', t => {
  // Fails if a dry-run or an empty batch writes AI provenance, or if applied items lose their IDs.
  const { recordAiCategorizations } = require('../actual/import-rules/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-ai-'));
  const dbPath = path.join(dir, 'learning.sqlite');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const applied = [{ id: 'tx-1', categoryId: 'c-food', description: 'LOJA', categoryName: 'Comida' }];

  assert.equal(recordAiCategorizations({ applied, dryRun: true }, { dbPath }), 0);
  assert.equal(fs.existsSync(dbPath), false);
  assert.equal(recordAiCategorizations({ applied: [], dryRun: false }, { dbPath }), 0);
  assert.equal(recordAiCategorizations({ applied, dryRun: false }, { dbPath }), 1);

  const store = createProposalStore({ dbPath });
  try { assert.deepEqual([...store.aiCategoriesByTransaction()], [['tx-1', 'c-food']]); }
  finally { store.close(); }
});

function regularTemplate(predicates) {
  return {
    stage: null, conditionsOp: 'and', conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, ...predicates],
    actions: [{ field: 'category', op: 'set', value: 'c-x' }],
  };
}

test('REGULAR aceita descrição só junto do favorecido e rejeita as demais formas', () => {
  const notesRef = { transactionId: 't1', field: 'notes', extractor: 'exact', valueHash: hash('Loja Central') };
  const payee = { field: 'payee', op: 'is', value: 'p-one' };
  const notes = { field: 'notes', op: 'is', value: null };

  const projected = projectRegularTemplate(regularTemplate([notes, payee]), notesRef);
  assert.deepEqual(projected.template.conditions.slice(2), [payee, notes]);
  assert.throws(() => projectRegularTemplate(regularTemplate([notes]), notesRef), /REGULAR condition/);
  assert.throws(() => projectRegularTemplate(regularTemplate([payee, notes]), undefined), /REGULAR predicate reference/);
  assert.throws(() => projectRegularTemplate(regularTemplate([payee, { ...notes, op: 'contains' }]), notesRef), /Invalid REGULAR/);
  assert.throws(() => projectRegularTemplate(regularTemplate([payee, payee]), notesRef), /REGULAR condition/);
  assert.deepEqual(projectRegularTemplate(regularTemplate([payee])).template.conditions.slice(2), [payee]);
});

test('leitura da fila inclui toda confiança, com ordenação estável e referências de âncora', t => {
  const store = makeStore(t);
  const run = runFor(store);
  const confidences = ['high', 'medium', 'low'];
  store.mergeCandidates(run.id, confidences.flatMap(confidence => Array.from({ length: 170 }, (_, index) =>
    preCandidate({ confidence, targetId: `p-${confidence}-${index}` }))));
  const db = new Database(store.dbPath);
  try {
    db.prepare("UPDATE regras_proposals SET last_seen_at = '2026-02-02' WHERE rowid % 2 = 0").run();
    db.prepare("UPDATE regras_proposals SET last_seen_at = '2026-02-01' WHERE rowid % 2 = 1").run();
    db.prepare("UPDATE regras_proposals SET status = 'rejected' WHERE rowid = 1").run();
  } finally {
    db.close();
  }

  const { proposals, status } = store.readProposalQueue();
  assert.equal(proposals.length, 509);
  assert.deepEqual(status.proposalCounts, { new: 509, rejected: 1 });
  assert.deepEqual(status.proposalCountsByConfidence.new, { high: 169, medium: 170, low: 170 });
  assert.deepEqual(proposals.map(row => row.id), confidences.flatMap(confidence =>
    store.listProposals({ status: 'new', confidence, limit: 200 }).map(row => row.id)));
  for (const row of proposals) {
    assert.equal(row.hasSamples, true);
    assert.deepEqual(row.evidence, store.getProposal(row.id).evidence);
  }
});
