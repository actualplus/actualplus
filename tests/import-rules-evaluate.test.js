'use strict';
require('./_setup');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ON_BUDGET, CATEGORY_EMPTY, semanticHash } = require('../actual/import-rules/domain.js');
const { transactionHash } = require('../actual/import-rules/snapshot.js');
const { createProposalStore } = require('../actual/import-rules/store.js');
const { evaluateCandidates, evaluateManagedRuleDrift, evaluateConsolidations } = require('../actual/import-rules/evaluate.js');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function txn(id, overrides = {}) {
  return {
    id, date: 20260821, amount: -1000, account_id: 'a-on', account_name: 'Conta', offbudget: 0, closed: 0,
    payee_id: 'p-old', payee_name: 'Antigo', imported_payee: 'LOJA *123', notes: 'compra sensível',
    category_id: null, category_name: null, category_group: null, is_income: 0, group_hidden: 0,
    category_hidden: 0, schedule_id: null, transferred_id: null, is_parent: 0, eligible: true,
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  return {
    transactions: [txn('t1'), txn('t2', { date: 20260820 }), txn('t3', { date: 20260819 })],
    payees: [{ id: 'p-old', name: 'Antigo', tombstone: false }, { id: 'p-new', name: 'Novo', tombstone: false }],
    categories: [
      { id: 'c-food', name: 'Comida', hidden: false, tombstone: false, groupHidden: false, isIncome: false },
      { id: 'c-travel', name: 'Viagem', hidden: false, tombstone: false, groupHidden: false, isIncome: false },
    ],
    rules: [], schedules: [],
    ...overrides,
  };
}

// Formato real do SDK: `getSchedules()` não traz categoria; ela mora na ação da
// regra do próprio agendamento, que `getRules()` devolve junto com as demais.
function scheduleWithRule(id, { payee = 'p-old', categoryId = null, completed = false, name = 'Agendamento' } = {}) {
  const ruleId = `rule-${id}`;
  return {
    schedule: { id, name, rule: ruleId, next_date: '2026-09-10', completed, posts_transaction: false,
      payee, account: 'a-on', amount: -1000, amountOp: 'isapprox', date: '2026-09-10' },
    rule: {
      id: ruleId, stage: null, conditionsOp: 'and',
      conditions: [
        { op: 'is', field: 'payee', value: payee }, { op: 'is', field: 'account', value: 'a-on' },
        { op: 'isapprox', field: 'date', value: '2026-09-10' }, { op: 'isapprox', field: 'amount', value: -1000 },
      ],
      actions: [
        { op: 'link-schedule', value: id },
        ...(categoryId ? [{ op: 'set', field: 'category', value: categoryId }] : []),
      ],
    },
  };
}

function schedulesWithRules(...entries) {
  return { schedules: entries.map(entry => entry.schedule), rules: entries.map(entry => entry.rule) };
}

function preCandidate(targetId = 'p-old', importedPayee = 'LOJA *123') {
  const rule = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: importedPayee }],
    actions: [{ field: 'payee', op: 'set', value: targetId }],
  };
  return {
    kind: 'pre', origin: 'detector', status: 'new', rule, ruleTemplate: {
      ...rule, conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: null }],
    },
    predicateRef: { transactionId: 't1', field: 'imported_payee', extractor: 'exact', valueHash: semanticHash(importedPayee) },
    metrics: { occurrences: 3, consistency: 1, recentOccurrences: 3, distribution: [{ targetId, count: 3 }] },
    evidence: [],
  };
}

function regularCandidate(categoryId = 'c-food') {
  const rule = {
    stage: null, conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, { field: 'payee', op: 'is', value: 'p-old' }],
    actions: [{ field: 'category', op: 'set', value: categoryId }],
  };
  return {
    kind: 'regular', origin: 'detector', status: 'new', rule, ruleTemplate: structuredClone(rule),
    predicateRef: { transactionId: null, field: 'payee', extractor: 'literal', valueHash: semanticHash('p-old') },
    metrics: { occurrences: 3, consistency: 1, recentOccurrences: 3, distribution: [{ targetId: categoryId, count: 3 }] },
    evidence: [],
  };
}

function existingRegular(categoryId = 'c-food') {
  return {
    id: 'rule-existing', stage: null, conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, { field: 'payee', op: 'is', value: 'p-old' }],
    actions: [{ field: 'category', op: 'set', value: categoryId }],
  };
}

function legacyRegular(categoryId = 'c-food', overrides = {}) {
  return {
    id: 'rule-legacy', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: 'p-old' }],
    actions: [{ field: 'category', op: 'set', value: categoryId }],
    ...overrides,
  };
}

test('avaliador mede alcance protegido e exposição OFF BUDGET sem bloquear diagnóstico', () => {
  // Fails if diagnostic reach is mistaken for a protected match and blocks a guarded rule.
  const evaluated = evaluateCandidates([preCandidate()], snapshot({ transactions: [
    txn('on-1'), txn('on-2', { date: 20260820 }), txn('on-3', { date: 20260819 }),
    txn('off-1', { offbudget: 1, eligible: false }), txn('off-2', { offbudget: 1, eligible: false }),
  ] }));

  assert.equal(evaluated[0].metrics.onBudgetMatches, 3);
  assert.equal(evaluated[0].metrics.offBudgetExposure, 0);
  assert.equal(evaluated[0].unguardedOffBudgetMatches, 2);
  assert.equal(evaluated[0].status, 'new');
});

test('regra existente incompatível vira conflito no enum persistível', () => {
  // Fails if intersecting rules that write different destinations are treated as coverage.
  const [evaluated] = evaluateCandidates([regularCandidate('c-food')], snapshot({ rules: [existingRegular('c-travel')] }));
  assert.equal(evaluated.status, 'conflict');
  assert.ok(evaluated.conflicts.some(conflict => conflict.code === 'overlap' && conflict.entityId === 'rule-existing' && conflict.blocking));
});

test('regra semanticamente idêntica é marcada como cobertura obsoleta', () => {
  // Fails if an already-installed identical rule remains actionable as a new independent proposal.
  const [evaluated] = evaluateCandidates([regularCandidate()], snapshot({ rules: [existingRegular()] }));
  assert.equal(evaluated.status, 'obsolete');
  assert.equal(evaluated.coverage, 'covered');
  assert.ok(evaluated.conflicts.some(conflict => conflict.code === 'managed_rule' && conflict.blocking === false));
});

test('regra legada exata de payee para a mesma categoria cobre e encerra a proposta moderna', t => {
  // Fails if an effective pre-existing categorization rule is ignored only because it lacks managed guards.
  const [evaluated] = evaluateCandidates([regularCandidate()], snapshot({ rules: [legacyRegular()] }));
  assert.equal(evaluated.status, 'obsolete');
  assert.equal(evaluated.coverage, 'covered');
  assert.ok(evaluated.conflicts.some(conflict => conflict.code === 'managed_rule'
    && conflict.entityId === 'rule-legacy' && conflict.blocking === false));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-legacy-coverage-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const job = store.enqueueAnalysis({ source: 'test', force: true });
  const run = store.beginRun(job, hash('legacy-coverage'), 3);
  store.mergeCandidates(run.id, [evaluated]);
  assert.equal(store.listProposals()[0].status, 'obsolete');
});

test('regra legada exata de payee para categoria divergente bloqueia a proposta moderna', () => {
  // Fails if a broader legacy rule can silently fight the proposed category destination.
  const [evaluated] = evaluateCandidates([regularCandidate()], snapshot({ rules: [legacyRegular('c-travel')] }));
  assert.equal(evaluated.status, 'conflict');
  assert.equal(evaluated.coverage, undefined);
  assert.ok(evaluated.conflicts.some(conflict => conflict.code === 'overlap'
    && conflict.entityId === 'rule-legacy' && conflict.blocking));
});

test('cobertura existente não esconde outra regra divergente para o mesmo payee', () => {
  // Fails if coverage wins over a simultaneous blocking destination conflict.
  const same = legacyRegular('c-food');
  const divergent = legacyRegular('c-travel', { id: 'rule-divergent' });
  const [evaluated] = evaluateCandidates([regularCandidate()], snapshot({ rules: [same, divergent] }));
  assert.equal(evaluated.coverage, 'covered');
  assert.equal(evaluated.status, 'conflict');
  assert.ok(evaluated.conflicts.some(conflict => conflict.entityId === 'rule-divergent' && conflict.blocking));
});

test('regra legada com condição adicional não é adotada como cobertura exata', () => {
  // Fails if approximate legacy matching hides a distinct rule behind a coverage result.
  const legacy = legacyRegular('c-food', {
    conditions: [
      { field: 'payee', op: 'is', value: 'p-old' },
      { field: 'notes', op: 'contains', value: 'mercado' },
    ],
  });
  const [evaluated] = evaluateCandidates([regularCandidate()], snapshot({ rules: [legacy] }));
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.coverage, undefined);
  assert.equal(evaluated.conflicts.some(conflict => conflict.entityId === 'rule-legacy'), false);
});

test('regra legada com opção executável não é adotada como cobertura exata', () => {
  // Fails if a formula/template action is mistaken for a literal category assignment.
  const legacy = legacyRegular('c-food', {
    actions: [{ field: 'category', op: 'set', value: 'c-food', options: { template: '{{category}}' } }],
  });
  const [evaluated] = evaluateCandidates([regularCandidate()], snapshot({ rules: [legacy] }));
  assert.equal(evaluated.status, 'conflict');
  assert.equal(evaluated.coverage, undefined);
  assert.ok(evaluated.conflicts.some(conflict => conflict.entityId === 'rule-legacy' && conflict.blocking));
});

test('regra no envelope moderno com opção executável também bloqueia duplicação', () => {
  // Fails if managed-shaped rules bypass the executable-options guard used for legacy rules.
  const existing = existingRegular();
  existing.actions[0].hasOptions = true;
  const [evaluated] = evaluateCandidates([regularCandidate()], snapshot({ rules: [existing] }));
  assert.equal(evaluated.coverage, undefined);
  assert.equal(evaluated.status, 'conflict');
  assert.ok(evaluated.conflicts.some(conflict => conflict.code === 'overlap'
    && conflict.entityId === 'rule-existing' && conflict.blocking));
});

test('schedule com mesmo payee e categoria divergente gera conflito com a categoria atual', () => {
  // Fails if a category rule can be applied over a schedule that sets another category.
  const [evaluated] = evaluateCandidates([regularCandidate('c-food')], snapshot(
    schedulesWithRules(scheduleWithRule('schedule-1', { name: 'Assinatura', categoryId: 'c-travel' })),
  ));
  assert.equal(evaluated.status, 'conflict');
  assert.equal(evaluated.metrics.scheduleMatches, 1);
  assert.ok(evaluated.conflicts.some(conflict => conflict.code === 'schedule' && conflict.entityId === 'schedule-1'
    && conflict.relatedEntityId === 'c-travel' && conflict.blocking));
});

test('schedule cuja regra já define a categoria proposta não bloqueia', () => {
  // Fails if the schedule category is read from a field the SDK never returns (always null).
  const [evaluated] = evaluateCandidates([regularCandidate('c-food')], snapshot(
    schedulesWithRules(scheduleWithRule('schedule-1', { categoryId: 'c-food' })),
  ));
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.scheduleMatches, 0);
  assert.equal(evaluated.conflicts.some(conflict => conflict.code === 'schedule'), false);
});

test('schedule sem categoria ou concluído não bloqueia a categorização', () => {
  // Fails if a schedule that sets no category, or no longer posts, blocks filling an empty category.
  const [evaluated] = evaluateCandidates([regularCandidate('c-food')], snapshot(schedulesWithRules(
    scheduleWithRule('sem-categoria'),
    scheduleWithRule('concluido', { categoryId: 'c-travel', completed: true }),
  )));
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.scheduleMatches, 0);
});

function existingPre(id, condition, targetId) {
  return {
    id, stage: 'pre', conditionsOp: 'and', conditions: [{ ...ON_BUDGET }, condition],
    actions: [{ field: 'payee', op: 'set', value: targetId }],
  };
}

test('PRE em campo diferente só colide quando uma transação do histórico casa as duas', () => {
  // Fails while the shared onBudget guard alone makes every PRE collide with every other PRE.
  const unrelated = existingPre('rule-uber', { field: 'notes', op: 'contains', value: 'uber' }, 'p-new');
  const [free] = evaluateCandidates([preCandidate()], snapshot({ rules: [unrelated] }));
  assert.equal(free.status, 'new');
  assert.equal(free.conflicts.some(conflict => conflict.code === 'overlap'), false);

  const coMatched = existingPre('rule-compra', { field: 'notes', op: 'contains', value: 'compra' }, 'p-new');
  const [blocked] = evaluateCandidates([preCandidate()], snapshot({ rules: [coMatched] }));
  assert.equal(blocked.status, 'conflict');
  assert.ok(blocked.conflicts.some(conflict => conflict.code === 'overlap' && conflict.entityId === 'rule-compra' && conflict.blocking));
});

test('PRE contains × contains colide por inclusão de texto, não por existir', () => {
  // Fails if two unrelated contains predicates are treated as colliding without evidence.
  const candidate = preCandidate();
  candidate.rule.conditions[1] = { field: 'notes', op: 'contains', value: 'mercado' };
  const disjointText = existingPre('rule-farmacia', { field: 'notes', op: 'contains', value: 'farmacia' }, 'p-new');
  const [free] = evaluateCandidates([candidate], snapshot({ rules: [disjointText] }));
  assert.equal(free.conflicts.some(conflict => conflict.code === 'overlap'), false);

  const includedText = existingPre('rule-supermercado', { field: 'notes', op: 'contains', value: 'supermercado' }, 'p-new');
  const [blocked] = evaluateCandidates([candidate], snapshot({ rules: [includedText] }));
  assert.ok(blocked.conflicts.some(conflict => conflict.code === 'overlap' && conflict.entityId === 'rule-supermercado' && conflict.blocking));
});

test('PRE não oferece impacto de schedule sem relação verificável com o predicado', () => {
  // Fails while every schedule with a different payee is treated as affected.
  const [evaluated] = evaluateCandidates([preCandidate('p-new')], snapshot({
    ...schedulesWithRules(scheduleWithRule('schedule-1', { name: 'Conta fixa', categoryId: 'c-food' })),
  }));
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.hasScheduleImpact, false);
  assert.equal(evaluated.metrics.scheduleMatches, 0);
  assert.deepEqual(evaluated.scheduleImpacts, undefined);
});

test('PRE UBER não oferece Aluguel ou Academia para alinhamento de payee', () => {
  // Fails if unrelated schedule payees are still presented as PRE impacts.
  const [evaluated] = evaluateCandidates([preCandidate('p-uber', 'UBER *TRIP')], snapshot({
    payees: [
      { id: 'p-uber', name: 'Uber', tombstone: false },
      { id: 'p-rent', name: 'Aluguel', tombstone: false },
      { id: 'p-gym', name: 'Academia', tombstone: false },
    ],
    ...schedulesWithRules(
      scheduleWithRule('rent', { name: 'Aluguel', payee: 'p-rent', categoryId: 'c-food' }),
      scheduleWithRule('gym', { name: 'Academia', payee: 'p-gym', categoryId: 'c-food' }),
    ),
  }));
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.scheduleMatches, 0);
  assert.equal(evaluated.metrics.hasScheduleImpact, false);
  assert.equal(evaluated.scheduleImpacts, undefined);
});

test('destino ausente é bloqueio estruturado e transferências não ampliam o alcance', () => {
  // Fails if stale targets are applicable or transfer-like rows are included in evaluated reach.
  const [missing] = evaluateCandidates([regularCandidate('c-gone')], snapshot());
  const [transfer] = evaluateCandidates([regularCandidate()], snapshot({ transactions: [
    txn('transfer', { transferred_id: 'counterpart' }), txn('normal-1'), txn('normal-2', { date: 20260820 }),
  ] }));
  assert.ok(missing.conflicts.some(conflict => conflict.code === 'target_missing' && conflict.blocking));
  assert.equal(missing.status, 'conflict');
  assert.equal(transfer.metrics.onBudgetMatches, 2);
  assert.equal(transfer.conflicts.some(conflict => conflict.code === 'transfer'), false);
});

test('drift de regra administrada cria proposta de conflito, não atualiza a adoção', () => {
  // Fails if a manual edit to an adopted rule is silently accepted as the new managed hash.
  const current = existingRegular('c-travel');
  const managed = [{ semanticKey: semanticHash(existingRegular('c-food')), actualRuleId: 'rule-existing', kind: 'regular', semanticHash: semanticHash(existingRegular('c-food')), source: 'initial' }];
  const [drift] = evaluateManagedRuleDrift(snapshot({ rules: [current] }), managed);
  assert.equal(drift.origin, 'drift');
  assert.equal(drift.status, 'conflict');
  assert.notEqual(drift.semanticKey, managed[0].semanticKey);
  assert.ok(drift.conflicts.some(conflict => conflict.code === 'drift' && conflict.entityId === 'rule-existing' && conflict.blocking));
});

test('regra administrada recriada com o mesmo conteúdo e outro ID não é drift', () => {
  // Falha se o drift comparar só pelo ID do Actual: apagar e recriar a mesma regra virava aviso falso.
  const adopted = existingRegular();
  const managed = [{ semanticKey: semanticHash(adopted), actualRuleId: 'rule-existing', kind: 'regular', semanticHash: semanticHash(adopted), source: 'initial' }];
  const recreated = { ...existingRegular(), id: 'rule-recreated' };
  assert.deepEqual(evaluateManagedRuleDrift(snapshot({ rules: [recreated] }), managed), []);
  const changed = { ...existingRegular('c-travel'), id: 'rule-recreated' };
  const [drift] = evaluateManagedRuleDrift(snapshot({ rules: [changed] }), managed);
  assert.equal(drift.ruleTemplate.structuralState, 'missing', 'conteúdo diferente com outro ID continua apagada');
});

test('regra apagada não se diz fora do formato; só a editada para formato inválido', () => {
  // Falha se `invalid_rule` voltar a acompanhar todo drift que não seja `valid`.
  const adopted = existingRegular();
  const managed = [{ semanticKey: semanticHash(adopted), actualRuleId: 'rule-existing', kind: 'regular', semanticHash: semanticHash(adopted), source: 'initial' }];
  const [missing] = evaluateManagedRuleDrift(snapshot({ rules: [] }), managed);
  assert.equal(missing.ruleTemplate.structuralState, 'missing');
  assert.deepEqual(missing.conflicts.map(conflict => conflict.code), ['drift']);
  const invalidRule = { ...existingRegular(), conditions: [{ field: 'payee', op: 'is', value: 'p-old' }] };
  const [invalid] = evaluateManagedRuleDrift(snapshot({ rules: [invalidRule] }), managed);
  assert.equal(invalid.ruleTemplate.structuralState, 'invalid');
  assert.deepEqual(invalid.conflicts.map(conflict => conflict.code).sort(), ['drift', 'invalid_rule']);
});

test('avaliação persiste somente o template e referências hasheadas, nunca texto de importação ou notes', t => {
  // Fails if the evaluator leaks its in-memory materialized rule or schedule details into store JSON columns.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-evaluate-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const job = store.enqueueAnalysis({ source: 'test', force: true });
  const run = store.beginRun(job, hash('snapshot'), 3);
  const [evaluated] = evaluateCandidates([preCandidate()], snapshot());
  store.mergeCandidates(run.id, [evaluated]);
  const db = new Database(store.dbPath, { readonly: true });
  try {
    const row = db.prepare('SELECT rule_template_json, predicate_ref_json, metrics_json, conflicts_json FROM regras_proposals').get();
    const serialized = Object.values(row).join('');
    assert.equal(serialized.includes('LOJA *123'), false);
    assert.equal(serialized.includes('compra sensível'), false);
  } finally { db.close(); }
  assert.equal(evaluated.rule, undefined);
  assert.equal(evaluated.ruleTemplate.conditions[1].value, null);
  assert.deepEqual(evaluated.evidence, snapshot().transactions.map(row => ({
    transactionId: row.id, role: 'positive', transactionHash: transactionHash(row),
  })));
});

test('métricas e evidências PRE são refeitas da história atual, sem transferências ou votos nulos', () => {
  // Fails if detector-supplied counts, stale evidence, transfers, or no-payee rows can inflate confidence.
  const candidate = preCandidate('p-old');
  candidate.metrics = { occurrences: 999, consistency: 1, recentOccurrences: 999, distribution: [{ targetId: 'p-old', count: 999 }] };
  candidate.evidence = [{ transactionId: 'forged', role: 'positive', transactionHash: hash('forged') }];
  const [evaluated] = evaluateCandidates([candidate], snapshot({ readAt: '2026-08-21T12:00:00.000Z', transactions: [
    txn('positive', { date: 20260820, payee_id: 'p-old' }),
    txn('contradictory', { date: 20260819, payee_id: 'p-new' }),
    txn('potential', { date: 20250819, payee_id: null }),
    txn('transfer', { date: 20260821, payee_id: 'p-old', transferred_id: 'paired' }),
  ] }));
  assert.deepEqual(evaluated.metrics, {
    occurrences: 2, consistency: 0.5, recentOccurrences: 2, onBudgetMatches: 3, offBudgetExposure: 0,
    positiveCount: 1, contradictoryCount: 1, scheduleMatches: 0, hasScheduleImpact: false, hasBlockingConflict: false,
    distribution: [{ targetId: 'p-new', count: 1 }, { targetId: 'p-old', count: 1 }],
  });
  assert.equal(evaluated.potentialImpactMatches, 1);
  assert.deepEqual(evaluated.evidence.map(item => [item.transactionId, item.role]), [
    ['positive', 'positive'], ['contradictory', 'contradictory'],
  ]);
  assert.equal(evaluated.dependencyHash, semanticHash({
    rule: candidate.rule,
    matchedTransactionHashes: ['positive', 'contradictory', 'potential'].map(transactionId => transactionHash(snapshot({ transactions: [
      txn('positive', { date: 20260820, payee_id: 'p-old' }), txn('contradictory', { date: 20260819, payee_id: 'p-new' }),
      txn('potential', { date: 20250819, payee_id: null }),
    ] }).transactions.find(row => row.id === transactionId))).sort(),
    overlappingRuleHashes: [], affectedScheduleHashes: [],
  }));
});

test('REGULAR usa somente categorias rotuladas como votos e categoria vazia como impacto potencial', () => {
  // Fails if category-empty reach is incorrectly counted as a contradictory category vote.
  const [evaluated] = evaluateCandidates([regularCandidate('c-food')], snapshot({ readAt: '2026-08-21T12:00:00.000Z', transactions: [
    txn('food', { date: 20260820, payee_id: 'p-old', category_id: 'c-food' }),
    txn('travel', { date: 20260819, payee_id: 'p-old', category_id: 'c-travel' }),
    txn('empty', { date: 20260818, payee_id: 'p-old', category_id: null }),
    txn('transfer', { date: 20260821, payee_id: 'p-old', category_id: 'c-food', transferred_id: 'paired' }),
  ] }));
  assert.equal(evaluated.metrics.occurrences, 2);
  assert.equal(evaluated.metrics.consistency, 0.5);
  assert.equal(evaluated.metrics.recentOccurrences, 2);
  assert.equal(evaluated.metrics.onBudgetMatches, 3);
  assert.equal(evaluated.metrics.uncategorizedMatches, 1);
  assert.equal(evaluated.potentialImpactMatches, 1);
  assert.deepEqual(evaluated.evidence.map(item => [item.transactionId, item.role]), [
    ['food', 'positive'], ['travel', 'contradictory'],
  ]);
});

test('PRE não inclui schedules no lote de impactos e preserva o next_date observado', () => {
  // Fails if a PRE candidate can authorize a schedule mutation without a relation.
  const [evaluated] = evaluateCandidates([preCandidate('p-new')], snapshot({
    ...schedulesWithRules(scheduleWithRule('schedule-1', { name: 'Conta fixa', categoryId: 'c-food' })),
  }));
  assert.equal(evaluated.metrics.hasScheduleImpact, false);
  assert.equal(evaluated.metrics.scheduleMatches, 0);
  assert.equal(evaluated.scheduleImpacts, undefined);
});

test('drift PRE é um diagnóstico sem regra materializada, evidência ou texto persistido', t => {
  // Fails if a live manually edited PRE rule leaks raw conditions or transaction evidence through a drift proposal.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-drift-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const live = {
    id: 'rule-pre', stage: 'pre', conditionsOp: 'and', conditions: [
      { ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota privada' },
      { field: 'imported_payee', op: 'is', value: 'IMPORTAÇÃO PRIVADA' },
    ], actions: [{ field: 'payee', op: 'set', value: 'p-old' }],
  };
  const currentSnapshot = snapshot({ rules: [live], transactions: [txn('evidence', {
    payee_id: 'p-old', notes: 'nota privada', imported_payee: 'IMPORTAÇÃO PRIVADA',
  })] });
  const [drift] = evaluateManagedRuleDrift(currentSnapshot, [{
    semanticKey: hash('managed-pre'), actualRuleId: 'rule-pre', kind: 'pre', semanticHash: hash('old-rule'), source: 'initial',
  }]);
  const currentSemanticHash = semanticHash(live);
  assert.deepEqual(drift.ruleTemplate, {
    type: 'managedRuleDrift', actualRuleId: 'rule-pre', managedKind: 'pre', expectedSemanticHash: hash('old-rule'),
    currentSemanticHash, structuralState: 'valid',
  });
  assert.deepEqual(drift.predicateRef, { transactionId: null, field: 'rule', extractor: 'literal', valueHash: currentSemanticHash });
  assert.deepEqual(drift.evidence, []);
  const job = store.enqueueAnalysis({ source: 'test', force: true });
  const run = store.beginRun(job, hash('snapshot'), 1);
  store.mergeCandidates(run.id, [drift]);
  const db = new Database(store.dbPath, { readonly: true });
  try {
    const row = db.prepare('SELECT rule_template_json, predicate_ref_json, metrics_json, conflicts_json FROM regras_proposals').get();
    const serialized = Object.values(row).join('');
    assert.equal(serialized.includes('nota privada'), false);
    assert.equal(serialized.includes('IMPORTAÇÃO PRIVADA'), false);
    assert.equal(fs.readFileSync(store.dbPath).includes(Buffer.from('nota privada')), false);
    assert.equal(fs.readFileSync(store.dbPath).includes(Buffer.from('IMPORTAÇÃO PRIVADA')), false);
  } finally { db.close(); }
});

test('drift diagnóstico de regra ausente ou estágio trocado permanece persistível e sem evidência', t => {
  // Fails if deletion or a stage change silently disappears instead of producing a persistable conflict diagnostic.
  const switched = existingRegular('c-travel');
  const currentSnapshot = snapshot({ rules: [switched] });
  const drifts = evaluateManagedRuleDrift(currentSnapshot, [
    { semanticKey: hash('switched'), actualRuleId: 'rule-existing', kind: 'pre', semanticHash: hash('old-pre'), source: 'initial' },
    { semanticKey: hash('missing'), actualRuleId: 'rule-missing', kind: 'regular', semanticHash: hash('old-missing'), source: 'initial' },
  ]);
  assert.deepEqual(drifts.map(drift => [drift.ruleTemplate.actualRuleId, drift.ruleTemplate.structuralState]), [
    ['rule-existing', 'invalid'], ['rule-missing', 'missing'],
  ]);
  for (const drift of drifts) {
    assert.equal(drift.status, 'conflict');
    assert.equal(drift.origin, 'drift');
    assert.deepEqual(drift.evidence, []);
    assert.ok(drift.conflicts.some(conflict => conflict.code === 'drift' && conflict.blocking));
    const invalid = drift.ruleTemplate.structuralState === 'invalid';
    assert.equal(drift.conflicts.some(conflict => conflict.code === 'invalid_rule' && conflict.blocking), invalid);
    assert.equal('conditions' in drift.ruleTemplate, false);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-drift-structural-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const job = store.enqueueAnalysis({ source: 'test', force: true });
  const run = store.beginRun(job, hash('snapshot-structural'), 0);
  assert.doesNotThrow(() => store.mergeCandidates(run.id, drifts));
  assert.deepEqual(store.listProposals().map(proposal => [proposal.status, proposal.evidence]), [
    ['conflict', []], ['conflict', []],
  ]);
});

test('drift recebe identidade própria e nunca sobrescreve proposta fonte aplicada', t => {
  // Fails if a changed managed rule reuses the source proposal semantic key and replaces its applied payload.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-drift-identity-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const sourceKey = hash('source-proposal');
  const source = preCandidate('p-old');
  source.semanticKey = sourceKey;
  const firstJob = store.enqueueAnalysis({ source: 'test', force: true });
  const firstRun = store.beginRun(firstJob, hash('identity-first'), 1);
  store.mergeCandidates(firstRun.id, [source]);
  const sourceProposal = store.listProposals()[0];
  store.setProposalDecisions({ proposalIds: [sourceProposal.id], status: 'approved', expectedStatuses: ['new'] });
  // Application completion is intentionally not a public decision transition.
  const db = new Database(store.dbPath);
  try { db.prepare("UPDATE regras_proposals SET status = 'applied' WHERE id = ?").run(sourceProposal.id); }
  finally { db.close(); }
  const live = {
    id: 'actual-pre', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: 'texto privado' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-new' }],
  };
  store.adoptManagedRules([{ semanticKey: sourceKey, actualRuleId: 'actual-pre', kind: 'pre', semanticHash: hash('old-managed'), source: 'initial' }]);
  const firstDrift = evaluateManagedRuleDrift(snapshot({ rules: [live] }), store.listManagedRules())[0];
  assert.notEqual(firstDrift.semanticKey, sourceKey);
  const secondJob = store.enqueueAnalysis({ source: 'test', force: true });
  const secondRun = store.beginRun(secondJob, hash('identity-second'), 1);
  store.mergeCandidates(secondRun.id, [firstDrift]);
  const proposals = store.listProposals();
  const applied = proposals.find(proposal => proposal.semanticKey === sourceKey);
  const drift = proposals.find(proposal => proposal.semanticKey === firstDrift.semanticKey);
  assert.equal(applied.id, sourceProposal.id);
  assert.equal(applied.origin, 'detector');
  assert.equal(applied.status, 'applied');
  assert.deepEqual(applied.ruleTemplate, sourceProposal.ruleTemplate);
  assert.notEqual(drift.id, applied.id);
  assert.equal(drift.origin, 'drift');
  assert.equal(drift.status, 'conflict');
  assert.equal(fs.readFileSync(store.dbPath).includes(Buffer.from('texto privado')), false);

  const laterLive = { ...live, actions: [{ field: 'payee', op: 'set', value: 'p-old' }] };
  const laterDrift = evaluateManagedRuleDrift(snapshot({ rules: [laterLive] }), store.listManagedRules())[0];
  assert.notEqual(laterDrift.semanticKey, firstDrift.semanticKey);
  const thirdJob = store.enqueueAnalysis({ source: 'test', force: true });
  const thirdRun = store.beginRun(thirdJob, hash('identity-third'), 1);
  store.mergeCandidates(thirdRun.id, [laterDrift]);
  assert.ok(store.listProposals().some(proposal => proposal.semanticKey === laterDrift.semanticKey && proposal.origin === 'drift'));
});

function regularHistory(count, overrides = {}) {
  return Array.from({ length: count }, (_, index) => txn(`r${index + 1}`, {
    date: 20260821 - index, payee_id: 'p-old', category_id: 'c-food', ...overrides,
  }));
}

test('REGULAR sustentada principalmente por categorias da IA fica no máximo em confiança média', () => {
  // Fails if unreviewed AI categorizations can lift a category rule to high confidence.
  const transactions = regularHistory(7);
  const aiCategories = new Map(['r1', 'r2', 'r3', 'r4', 'r5'].map(id => [id, 'c-food']));
  const [human] = evaluateCandidates([regularCandidate()], snapshot({ readAt: '2026-08-21T12:00:00.000Z', transactions }));
  const [ai] = evaluateCandidates([regularCandidate()], snapshot({ readAt: '2026-08-21T12:00:00.000Z', transactions }), { aiCategories });

  assert.equal(human.confidence, 'high');
  assert.equal(human.metrics.aiPositiveCount, undefined);
  assert.equal(ai.confidence, 'medium');
  assert.equal(ai.metrics.aiPositiveCount, 5);
  assert.equal(ai.metrics.positiveCount, 7);
  assert.equal(ai.dependencyHash, human.dependencyHash);
});

test('metade exata das positivas vindas da IA não derruba a confiança', () => {
  // Fails if the cap triggers at half instead of "more than half".
  const aiCategories = new Map([['r1', 'c-food'], ['r2', 'c-food']]);
  const [evaluated] = evaluateCandidates([regularCandidate()],
    snapshot({ readAt: '2026-08-21T12:00:00.000Z', transactions: regularHistory(5) }), { aiCategories });
  assert.equal(evaluated.metrics.aiPositiveCount, 2);
  assert.equal(evaluated.confidence, 'high');
});

test('categoria corrigida por você depois da IA é voto seu', () => {
  // Fails if a transaction the person recategorized still counts as an AI vote.
  const transactions = regularHistory(5);
  const aiCategories = new Map([['r1', 'c-travel'], ['r2', 'c-travel'], ['r3', 'c-travel']]);
  const [evaluated] = evaluateCandidates([regularCandidate()],
    snapshot({ readAt: '2026-08-21T12:00:00.000Z', transactions }), { aiCategories });
  assert.equal(evaluated.metrics.aiPositiveCount, undefined);
  assert.equal(evaluated.confidence, 'high');
});

test('regra de favorecido não conta origem da IA', () => {
  // Fails if AI category provenance leaks into payee-rule votes.
  const aiCategories = new Map([['t1', 'c-food'], ['t2', 'c-food'], ['t3', 'c-food']]);
  const transactions = [
    txn('t1', { category_id: 'c-food' }), txn('t2', { date: 20260820, category_id: 'c-food' }),
    txn('t3', { date: 20260819, category_id: 'c-food' }), txn('t4', { date: 20260818, category_id: 'c-food' }),
    txn('t5', { date: 20260817, category_id: 'c-food' }),
  ];
  const [evaluated] = evaluateCandidates([preCandidate()], snapshot({ readAt: '2026-08-21T12:00:00.000Z', transactions }), { aiCategories });
  assert.equal(evaluated.metrics.aiPositiveCount, undefined);
  assert.equal(evaluated.confidence, 'high');
});

function notesPayeeRule(id, text, payee = 'p-old') {
  return {
    id, stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'contains', value: text }],
    actions: [{ field: 'payee', op: 'set', value: payee }],
  };
}

test('proposta que uma regra existente de mesmo destino já cobre é obsoleta, não repetida', () => {
  // Falha se a Automação voltar a propor "contém lojarides" quando "contém loja" já existe.
  const broad = { ...notesPayeeRule('rule-broad', 'LOJA'), conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'contains', value: 'loja' }] };
  const [evaluated] = evaluateCandidates([preCandidate()], snapshot({ rules: [broad] }));
  assert.equal(evaluated.status, 'obsolete');
  assert.equal(evaluated.coverage, 'covered');
  assert.ok(evaluated.conflicts.some(item => item.code === 'managed_rule' && item.entityId === 'rule-broad' && !item.blocking));
});

test('proposta cujo destino já tem regra no mesmo formato entra nela (extends, não bloqueia)', () => {
  const sibling = { ...notesPayeeRule('rule-sibling', 'x'), conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: 'OUTRA LOJA' }] };
  const [evaluated] = evaluateCandidates([preCandidate()], snapshot({ rules: [sibling] }));
  assert.equal(evaluated.status, 'new');
  assert.ok(evaluated.conflicts.some(item => item.code === 'extends' && item.entityId === 'rule-sibling' && item.blocking === false));
  const [otherDestination] = evaluateCandidates([preCandidate('p-new')], snapshot({ rules: [sibling] }));
  assert.equal(otherDestination.conflicts.some(item => item.code === 'extends'), false, 'outro destino não entra');
});

test('proposta coberta por outra nova do mesmo lote não vira regra repetida', () => {
  const broad = preCandidate('p-old', 'LOJA');
  broad.rule.conditions[1] = { field: 'imported_payee', op: 'contains', value: 'loja' };
  const narrow = preCandidate('p-old', 'LOJA *123');
  broad.semanticKey = semanticHash('broad');
  narrow.semanticKey = semanticHash('narrow');
  const results = evaluateCandidates([narrow, broad], snapshot());
  const byKey = new Map(results.map(item => [item.semanticKey, item]));
  assert.equal(byKey.get(semanticHash('narrow')).status, 'obsolete');
  assert.equal(byKey.get(semanticHash('broad')).status, 'new');
});

test('consolidação: proposta só com IDs e hashes, que o store aceita e que não leva texto', t => {
  // Falha se a proposta de juntar regras gravar o texto das alternativas no sidecar.
  const rules = [notesPayeeRule('rule-a', 'compra sensível'), notesPayeeRule('rule-b', 'LOJA *123'), notesPayeeRule('rule-c', 'compra sensível 2')];
  const [consolidation] = evaluateConsolidations(snapshot({ rules }));
  assert.equal(consolidation.origin, 'consolidation');
  assert.equal(consolidation.kind, 'pre');
  assert.equal(consolidation.confidence, 'high');
  assert.equal(consolidation.ruleTemplate.keeperRuleId, 'rule-a');
  assert.deepEqual(consolidation.ruleTemplate.removedRuleIds, ['rule-b', 'rule-c']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-consolidation-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const run = store.beginRun(store.enqueueAnalysis({ source: 'test', force: true }), hash('snapshot-consolidation'), 0);
  store.mergeCandidates(run.id, [consolidation]);
  const [stored] = store.listProposals();
  assert.equal(stored.status, 'new');
  assert.deepEqual(stored.ruleTemplate, consolidation.ruleTemplate);
  const bytes = [store.dbPath, `${store.dbPath}-wal`].filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file));
  for (const text of ['compra sensível', 'LOJA *123']) assert.equal(bytes.some(item => item.includes(Buffer.from(text))), false, text);
  assert.deepEqual(evaluateConsolidations(snapshot({ rules: [rules[0]] })), [], 'uma regra só não tem o que juntar');
});

test('regra vigiada apagada cujo trabalho outra regra faz não gera aviso', () => {
  // Falha se juntar regras (a gêmea vira alternativa de outra) fizer voltar o aviso "apagada no Actual".
  const adopted = existingRegular();
  const shape = { stage: null, conditionsOp: 'and', conditions: structuredClone(adopted.conditions), actions: structuredClone(adopted.actions) };
  const managed = [{ semanticKey: semanticHash(adopted), actualRuleId: 'rule-existing', kind: 'regular', semanticHash: semanticHash(adopted), source: 'initial', rule: shape }];
  const merged = { ...existingRegular(), id: 'rule-merged', conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, { field: 'payee', op: 'oneOf', value: ['p-new', 'p-old'] }] };
  assert.deepEqual(evaluateManagedRuleDrift(snapshot({ rules: [merged] }), managed), []);
  const withoutOld = { ...merged, conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, { field: 'payee', op: 'oneOf', value: ['p-new'] }] };
  assert.equal(evaluateManagedRuleDrift(snapshot({ rules: [withoutOld] }), managed).length, 1, 'sem quem faça o trabalho, avisa');
  const textShape = { ...managed[0], rule: { stage: 'pre', conditionsOp: 'and', conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'contains', value: null }], actions: [{ field: 'payee', op: 'set', value: 'p-old' }] } };
  const broad = { id: 'rule-broad', stage: 'pre', conditionsOp: 'and', conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'contains', value: 'a' }], actions: [{ field: 'payee', op: 'set', value: 'p-old' }] };
  assert.equal(evaluateManagedRuleDrift(snapshot({ rules: [broad] }), [textShape]).length, 1, 'formato sem o texto não prova cobertura');
});

test('notes is casa sem diferenciar caixa, como no Actual', () => {
  // Fails while `is` compares raw text: both rows below would be left out of the evidence.
  const candidate = regularCandidate('c-food');
  candidate.rule.conditions.push({ field: 'notes', op: 'is', value: 'Loja Central' });
  candidate.ruleTemplate = structuredClone(candidate.rule);
  const rows = [
    txn('n1', { notes: 'Loja Central', category_id: 'c-food' }),
    txn('n2', { notes: 'LOJA CENTRAL', category_id: 'c-food' }),
    txn('n3', { notes: 'loja central', category_id: 'c-food' }),
  ];
  const [result] = evaluateCandidates([candidate], snapshot({ transactions: rows }));

  assert.equal(result.metrics.occurrences, 3);
});

test('agendamento dividido colide quando alguma parte tem outra categoria', () => {
  const entry = scheduleWithRule('split');
  /** @type {any[]} */ (entry.rule.actions).push(
    { op: 'set-split-amount', value: -400, options: { method: 'fixed-amount', splitIndex: 1 } },
    { op: 'set', field: 'category', value: 'c-food', options: { splitIndex: 1 } },
    { op: 'set-split-amount', options: { method: 'remainder', splitIndex: 2 } },
    { op: 'set', field: 'category', value: 'c-travel', options: { splitIndex: 2 } },
  );
  const [evaluated] = evaluateCandidates([regularCandidate('c-food')], snapshot(schedulesWithRules(entry)));
  assert.ok(evaluated.conflicts.some(c => c.code === 'schedule' && c.relatedEntityId === 'c-travel' && c.blocking));
});
