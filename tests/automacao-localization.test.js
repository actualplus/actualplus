// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/import-rules-model');

function proposal(overrides = {}) {
  return {
    id: 'p1', kind: 'regular', confidence: 'high', status: 'new',
    presentation: {
      conditions: [
        { field: 'account', op: 'onBudget' },
        { field: 'payee', op: 'is', label: 'Stream Play' },
      ],
      actions: [{ field: 'category', label: 'Assinaturas' }],
    },
    ...overrides,
  };
}

test('Automação: regra, condições e ações em inglês', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  assert.equal(en.describeRule(proposal()),
    'When payee is “Stream Play” and the account is in the budget, set category to “Assinaturas”.');
  assert.equal(pt.describeRule(proposal()),
    'Quando favorecido for “Stream Play” e a conta estiver no orçamento, definir categoria como “Assinaturas”.');
  assert.equal(en.kindLabel('pre'), 'Payee');
  assert.equal(en.kindLabel('regular'), 'Category');
  assert.equal(pt.kindLabel('pre'), 'Favorecido');
  assert.equal(en.kindLabel('unknown'), 'Rule');
  assert.equal(model.describeRule(proposal()), 'Quando favorecido for “Stream Play” e a conta estiver no orçamento, definir categoria como “Assinaturas”.');
});

test('Automação: junção, deriva e conflitos no idioma', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const consolidation = {
    presentation: { consolidation: {
      after: { actions: [{ field: 'category', label: 'Assinaturas' }], conditions: [] },
      removed: [{ actions: [{ field: 'category', label: 'Assinaturas' }], conditions: [], reason: 'covered' }],
    } },
    kind: 'regular', confidence: 'high', status: 'conflict',
  };
  const enLines = en.detailLines(consolidation);
  assert.deepEqual(enLines.map(line => line.label), ['Keep', 'Remove', 'When applied']);
  assert.match(enLines[1].text, /The one that remains already does this\./);
  assert.match(enLines[2].text, /the remaining rule receives the alternatives/);
  assert.equal(pt.detailLines(consolidation)[0].label, 'Fica');

  const drift = {
    presentation: { drift: { managedKind: 'pre', structuralState: 'missing', before: null } },
    kind: 'pre', confidence: 'low', status: 'conflict',
  };
  assert.equal(en.describeRule(drift), 'Payee rule deleted in Actual.');
  assert.equal(pt.describeRule(drift), 'Regra de favorecido apagada no Actual.');
  assert.deepEqual(en.detailLines(drift).map(line => line.label), ['Was', 'What to do']);

  assert.equal(en.conflictText({ code: 'overlap' }), 'another Actual rule acts on the same transactions');
  assert.equal(en.conflictText({ code: 'schedule', entityId: 's1', relatedEntityId: 'c1' },
    { s1: 'Rent', c1: 'Housing' }),
  'a schedule for this payee uses another category (“Rent”). Schedule category: “Housing”. Review that schedule in Actual before approving the proposal.');
  assert.equal(pt.conflictText({ code: 'managed_rule' }), 'uma regra equivalente já existe');
});

test('Automação: resumo, fila, evidência e integridade no idioma', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  assert.equal(en.selectionSummary([{ kind: 'pre' }, { kind: 'regular' }, { kind: 'regular' }]).text,
    '2 category rules and 1 payee rule');
  assert.equal(pt.selectionSummary([{ kind: 'pre' }]).text, '1 regra de favorecido');
  assert.equal(en.selectionSummary([]).text, 'No rules');
  assert.equal(en.applicationChanges({ ruleCounts: { pre: 1, regular: 2 } }), '2 category rules and 1 payee rule created');
  assert.equal(en.applicationChanges({}), 'No rules recorded.');
  assert.equal(pt.applicationChanges({ ruleCounts: { updated: 2 } }), '2 regras editadas');

  const status = en.formatStatus({ proposalCounts: { new: 4, conflict: 1 },
    job: { status: 'running' }, lastSuccessfulRun: { startedAt: '2026-10-19T10:00:00Z', completedAt: '2026-10-19T10:00:01.500Z', transactionCount: 12 } });
  assert.equal(status.jobLabel, 'Analysis in progress');
  assert.equal(status.duration, '1.5 s');
  assert.equal(status.transactions, 12);
  assert.equal(pt.formatStatus({ job: {} }).jobLabel, 'Nenhuma análise em andamento');

  assert.equal(en.evidenceExplanation(proposal({ kind: 'pre',
    presentation: { conditions: [], actions: [{ field: 'payee', label: 'Stream Play' }] } }),
  { payee: 'Other payee' }, 'positive'),
  'Current payee: “Other payee”. Matches the proposed destination: “Stream Play”.');
  assert.equal(pt.evidenceExplanation(proposal(), { category: '' }, 'contradictory'),
    'Categoria atual indisponível. Consulte a transação no Actual para conferir.');

  assert.deepEqual(en.cardArtifactNotes([{ label: 'Invoice', accountName: 'Card', reimportDeleted: true }]), [
    'Delete the statement lines listed above in Actual.',
    'First, disable reimport of deleted transactions in: Card — otherwise the next sync recreates the lines.',
  ]);
});

test('Automação: exportação sem contexto continua em pt-BR', () => {
  assert.equal(model.kindLabel('pre'), 'Favorecido');
  assert.equal(model.conflictText({ code: 'overlap' }), 'outra regra do Actual age sobre as mesmas transações');
});
