'use strict';
require('./_setup');

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const { ON_BUDGET, CATEGORY_EMPTY, semanticHash } = require('../actual/import-rules/domain.js');
const { evaluateCandidates } = require('../actual/import-rules/evaluate.js');
const { materializeProposalRule } = require('../actual/import-rules');
const { buildRulePresentation, buildPayeePresentation } = require('../actual/import-rules/presentation.js');
const { transactionHash } = require('../actual/import-rules/snapshot.js');
const { detectPayeeCandidates } = require('../actual/import-rules/detect-payee.js');
const { evaluatePayeeCandidates } = require('../actual/import-rules/evaluate-payee.js');
const { ruleMatchesRow } = require('../actual/import-rules/coverage.js');
const { describeRule } = require('../web/import-rules-model.js');

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function createActualFixture(t, transactions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-snapshot-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER, closed INTEGER, tombstone INTEGER);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER, hidden INTEGER);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, hidden INTEGER);
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT, description TEXT,
      imported_description TEXT, notes TEXT, category TEXT, schedule TEXT,
      transferred_id TEXT, isParent INTEGER, isChild INTEGER, tombstone INTEGER, raw_synced_data TEXT
    );
  `);
  const accounts = db.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)');
  accounts.run('a-on', 'Conta corrente', 0, 0, 0);
  accounts.run('a-card', 'Conta renomeada', 0, 0, 0);
  accounts.run('a-off', 'Corretora', 1, 0, 0);
  accounts.run('a-closed', 'Conta fechada', 0, 1, 0);
  db.prepare('INSERT INTO payees VALUES (?, ?)').run('p-uber', 'Uber');
  db.prepare('INSERT INTO category_groups VALUES (?, ?, ?, ?)').run('g-out', 'Saídas', 0, 0);
  db.prepare('INSERT INTO categories VALUES (?, ?, ?, ?)').run('c-transport', 'Transporte', 'g-out', 0);
  const insert = db.prepare(`INSERT INTO transactions
    (id, date, amount, acct, description, imported_description, notes, category, schedule, transferred_id, isParent, isChild, tombstone, raw_synced_data)
    VALUES (@id, @date, @amount, @accountId, @payeeId, @importedPayee, @notes, @categoryId, @scheduleId, @transferredId, @isParent, @isChild, @tombstone, @rawSyncedData)`);
  for (const item of transactions) {
    insert.run({
      date: 20260820, amount: -2590, accountId: 'a-on', payeeId: 'p-uber', importedPayee: '',
      notes: '', categoryId: 'c-transport', scheduleId: null, transferredId: null, isParent: 0, isChild: 0, tombstone: 0, rawSyncedData: null,
      ...item,
    });
  }
  db.close();

  const calls = [];
  const api = {
    async getPayees() { calls.push('getPayees'); return [{ id: 'p-uber', name: 'Uber', tombstone: false }]; },
    async getCategoryGroups() {
      calls.push('getCategoryGroups');
      return [{ id: 'g-out', name: 'Saídas', is_income: false, hidden: false, tombstone: false,
        categories: [{ id: 'c-transport', name: 'Transporte', hidden: false, tombstone: false }] }];
    },
    async getRules() {
      calls.push('getRules');
      return [{ id: 'r-1', type: 'user', options: { foo: 'ignored' }, stage: 'pre', conditionsOp: 'and',
        conditions: [{ field: 'account', op: 'onBudget', value: '' }], actions: [{ field: 'payee', op: 'set', value: 'p-uber' }] }];
    },
    async getSchedules() { calls.push('getSchedules'); return [{ id: 's-1', name: 'Uber mensal', tombstone: false }]; },
  };

  const priorPath = config.actualBudget.directDbPath;
  const priorAccounts = config.actualBudget.contas;
  config.actualBudget.directDbPath = dbPath;
  config.actualBudget.contas = [
    { id: 'a-on', rotulo: 'Conta corrente', papel: 'corrente' },
    { id: 'a-card', rotulo: 'Cartão', papel: 'cartao' },
  ];
  delete require.cache[require.resolve('../actual/import-rules/snapshot.js')];
  delete require.cache[require.resolve('../actual/db.js')];
  const snapshot = require('../actual/import-rules/snapshot.js');
  t.after(() => {
    config.actualBudget.directDbPath = priorPath;
    config.actualBudget.contas = priorAccounts;
    delete require.cache[require.resolve('../actual/import-rules/snapshot.js')];
    delete require.cache[require.resolve('../actual/db.js')];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { api, calls, ...snapshot };
}

test('apresenta a condição com o nome atual de uma conta sem transações', async t => {
  const fixture = createActualFixture(t, []);
  const snapshot = await fixture.readHistorySnapshot({ api: fixture.api });
  const [rule] = snapshot.rules;
  const presentation = buildRulePresentation(snapshot, {
    ...rule, conditions: [...rule.conditions, { field: 'account', op: 'is', value: 'a-card' }],
  });
  assert.deepEqual(presentation.conditions.find(condition => condition.op === 'is'),
    { field: 'account', op: 'is', valueId: 'a-card', label: 'Conta renomeada' });
});

test('a prévia de cobrança mostra a condição por conta com o nome da conta', async t => {
  const description = 'DB DARF RFB';
  const fixture = createActualFixture(t, [{
    id: 'charge', notes: description, payeeId: null,
    rawSyncedData: JSON.stringify({ description, descriptionRaw: description }),
  }]);
  const snapshot = await fixture.readHistorySnapshot({ api: fixture.api });
  const [candidate] = detectPayeeCandidates(snapshot);
  const presentation = buildPayeePresentation(snapshot, candidate);
  assert.match(describeRule({ presentation }), /conta for “Conta corrente”/);
});

test('propõe a loja usando a mesma descrição bruta gravada na nota pelo importador', async t => {
  const descriptionRaw = 'PAPELARIA MODELO';
  const fixture = createActualFixture(t, [{
    id: 'card', accountId: 'a-card', notes: descriptionRaw, payeeId: null, importedPayee: null,
    rawSyncedData: JSON.stringify({ description: 'OUTRA DESCRIÇÃO', descriptionRaw }),
  }]);
  const snapshot = await fixture.readHistorySnapshot({ api: fixture.api });
  assert.equal(snapshot.transactions[0].bank_description, descriptionRaw);
  const [candidate] = detectPayeeCandidates(snapshot);
  const preview = buildPayeePresentation(snapshot, candidate);
  assert.equal(preview.suggestion.payeeName, 'Papelaria Modelo');
  assert.equal(preview.suggestion.count, 1);
  const condition = preview.conditions.find(({ field }) => field === 'notes');
  assert.equal(condition.op, 'is');
  assert.equal(condition.label, 'papelaria modelo');
});

test('propõe loja da descrição original mesmo após editar a nota', async t => {
  const description = 'MP*PAPELARIA MODELO';
  const fixture = createActualFixture(t, [{
    id: 'card', accountId: 'a-card', notes: 'Papel para atividade', payeeId: null, importedPayee: null,
    rawSyncedData: JSON.stringify({
      description, descriptionRaw: description,
    }),
  }]);
  const snapshot = await fixture.readHistorySnapshot({ api: { ...fixture.api, getRules: async () => [] } });
  assert.equal(snapshot.transactions[0].bank_description, description);
  const candidates = detectPayeeCandidates(snapshot);
  assert.equal(candidates.length, 1);
  const [proposal] = evaluatePayeeCandidates(candidates, snapshot);
  assert.equal(proposal.status, 'new');
  assert.equal(proposal.confidence, 'low');
  assert.equal(proposal.metrics.occurrences, 1);
  assert.equal(proposal.potentialImpactMatches, 1);
  assert.equal(proposal.evidence[0].transactionId, 'card');
  const preview = buildPayeePresentation(snapshot, proposal);
  assert.equal(preview.suggestion.payeeName, 'Papelaria Modelo');
  assert.equal(preview.suggestion.description, description);
  assert.equal(preview.suggestion.count, 1);
  const rule = { stage: 'pre', conditionsOp: 'and', conditions: preview.conditions.map(({ field, op, label, value }) => ({
    field, op, value: field === 'notes' ? label : value,
  })), actions: [{ field: 'payee', op: 'set', value: 'p-modelo' }] };
  assert.equal(ruleMatchesRow({ ...snapshot.transactions[0], notes: description }, rule), true);
  assert.equal(ruleMatchesRow(snapshot.transactions[0], rule), false);
});

test('snapshot mantém OFF BUDGET só para diagnóstico e marca elegibilidade', async t => {
  // This would fail if the reader let an OFF BUDGET, split parent or child, or transfer enter detector input.
  const fixture = createActualFixture(t, [
    { id: 'on-1', accountId: 'a-on', notes: 'DL*UBER', importedPayee: '' },
    { id: 'off-1', accountId: 'a-off', notes: 'DL*UBER', importedPayee: '' },
    { id: 'parent-1', accountId: 'a-on', isParent: 1, notes: 'pai do split' },
    { id: 'child-1', accountId: 'a-on', isChild: 1, notes: 'linha do split' },
    { id: 'transfer-1', accountId: 'a-on', transferredId: 'other-leg', notes: 'transferência nativa' },
    { id: 'tombstone-1', accountId: 'a-on', tombstone: 1, notes: 'apagada' },
  ]);
  const snapshot = await fixture.readHistorySnapshot({ api: fixture.api, now: new Date('2026-08-21T12:00:00Z') });

  assert.equal(snapshot.transactions.length, 5);
  assert.equal(snapshot.transactions.find(row => row.id === 'on-1').eligible, true);
  assert.equal(snapshot.transactions.find(row => row.id === 'off-1').eligible, false);
  assert.equal(snapshot.transactions.find(row => row.id === 'parent-1').eligible, false);
  assert.equal(snapshot.transactions.find(row => row.id === 'child-1').eligible, false);
  assert.equal(snapshot.transactions.find(row => row.id === 'transfer-1').eligible, false);
  assert.equal(snapshot.transactions.some(row => row.id === 'tombstone-1'), false);
  assert.deepEqual(snapshot.transactions.find(row => row.id === 'on-1'), {
    id: 'on-1', date: 20260820, amount: -2590, account_id: 'a-on', account_name: 'Conta corrente',
    offbudget: 0, closed: 0, payee_id: 'p-uber', payee_name: 'Uber', imported_payee: '', notes: 'DL*UBER',
    account_role: 'corrente', bank_description: null,
    category_id: 'c-transport', category_name: 'Transporte', category_group: 'Saídas', is_income: 0,
    group_hidden: 0, category_hidden: 0, schedule_id: null, transferred_id: null, is_parent: 0, is_child: 0, eligible: true,
  });
  assert.deepEqual(fixture.calls.sort(), ['getCategoryGroups', 'getPayees', 'getRules', 'getSchedules']);
  assert.equal(snapshot.categoryGroups[0].categories[0].hidden, false);
  assert.equal(Object.hasOwn(snapshot.rules[0], 'type'), false);
  assert.equal(Object.hasOwn(snapshot.rules[0], 'options'), false);
});

test('snapshot preserva sinal seguro de options executáveis para bloquear falsa cobertura legada', async t => {
  // Fails if semantic projection erases executable rule options before legacy coverage evaluation.
  const fixture = createActualFixture(t, [{ id: 'on-1' }]);
  fixture.api.getRules = /** @type {any} */ (async () => [{
    id: 'legacy-template', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: 'p-uber' }],
    actions: [{ field: 'category', op: 'set', value: 'c-transport', options: { template: '{{category}}' } }],
  }]);
  const current = await fixture.readHistorySnapshot({ api: fixture.api, now: new Date('2026-08-21T12:00:00Z') });
  const rule = {
    stage: null, conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, { field: 'payee', op: 'is', value: 'p-uber' }],
    actions: [{ field: 'category', op: 'set', value: 'c-transport' }],
  };
  const candidate = {
    kind: 'regular', origin: 'detector', rule, ruleTemplate: structuredClone(rule),
    predicateRef: { transactionId: null, field: 'payee', extractor: 'literal', valueHash: semanticHash('p-uber') },
    metrics: {}, evidence: [],
  };
  const [evaluated] = evaluateCandidates([candidate], current);

  assert.equal(Object.hasOwn(current.rules[0].actions[0], 'options'), false);
  assert.equal(current.rules[0].actions[0].hasOptions, true);
  assert.equal(JSON.stringify(current.rules).includes('{{category}}'), false);
  assert.equal(evaluated.coverage, undefined);
  assert.equal(evaluated.status, 'conflict');
  assert.ok(evaluated.conflicts.some(conflict => conflict.entityId === 'legacy-template' && conflict.blocking));
});

test('fingerprint é estável à ordem e muda com dependência textual', async t => {
  // This would fail if fingerprinting accidentally depended on SQLite row order or ignored a PRE source field.
  const fixture = createActualFixture(t, [
    { id: 'on-1', notes: 'DL*UBER' },
    { id: 'on-2', notes: 'DL*IFOOD' },
  ]);
  const snapshot = await fixture.readHistorySnapshot({ api: fixture.api, now: new Date('2026-08-21T12:00:00Z') });
  const original = fixture.snapshotFingerprint(snapshot);
  const reordered = fixture.snapshotFingerprint({ ...snapshot, transactions: [...snapshot.transactions].reverse() });
  const changed = fixture.snapshotFingerprint({
    ...snapshot,
    transactions: snapshot.transactions.map(row => row.id === 'on-1' ? { ...row, notes: 'DL*99' } : row),
  });

  assert.equal(reordered, original);
  assert.notEqual(changed, original);
  assert.notEqual(fixture.snapshotFingerprint({ ...snapshot, creditCardIds: [] }), original);
});

test('materializa PRE somente com hash de evidência íntegro e resolve evidência atual', async t => {
  // This would fail if a hash-less stored predicateRef could reintroduce raw text, or if a changed full row still materialized.
  const fixture = createActualFixture(t, [
    { id: 'on-1', notes: 'DL*UBER' },
    { id: 'off-1', accountId: 'a-off', notes: 'DL*UBER' },
  ]);
  const snapshot = await fixture.readHistorySnapshot({ api: fixture.api, now: new Date('2026-08-21T12:00:00Z') });
  const row = snapshot.transactions.find(item => item.id === 'on-1');
  const template = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ field: 'account', op: 'onBudget', value: '' }, { field: 'notes', op: 'contains', value: null }],
    actions: [{ field: 'payee', op: 'set', value: 'p-uber' }],
  };
  const predicateRef = { transactionId: 'on-1', field: 'notes', extractor: 'merchantToken', valueHash: semanticHash('uber') };
  const currentHash = fixture.transactionHash(row);
  const enrichedRef = { ...predicateRef, transactionHash: currentHash };
  const materialized = fixture.materializeStoredRule(snapshot, template, enrichedRef);

  assert.equal(fixture.materializeStoredRule(snapshot, template, predicateRef), null);
  assert.notEqual(materialized, null);
  assert.equal(materialized.conditions[1].value, 'uber');
  assert.equal(fixture.materializeStoredRule(snapshot, template, { ...enrichedRef, valueHash: sha256('uber') }), null);
  assert.equal(fixture.materializeStoredRule(snapshot, template, { ...enrichedRef, transactionHash: sha256('other transaction') }), null);
  assert.equal(fixture.materializeStoredRule({
    ...snapshot,
    transactions: snapshot.transactions.map(item => item.id === 'on-1' ? { ...item, amount: -3000 } : item),
  }, template, enrichedRef), null);
  assert.equal(fixture.materializeStoredRule(snapshot, template, { ...enrichedRef, valueHash: sha256('changed') }), null);
  assert.deepEqual(fixture.resolveEvidenceSamples(snapshot, [
    { transactionId: 'on-1', transactionHash: fixture.transactionHash(row), role: 'positive' },
    { transactionId: 'off-1', transactionHash: fixture.transactionHash(snapshot.transactions.find(item => item.id === 'off-1')), role: 'contradictory' },
    { transactionId: 'on-1', transactionHash: sha256('old transaction'), role: 'positive' },
  ]), {
    positive: [{ id: 'on-1', date: 20260820, account: 'Conta corrente', amount: -2590,
      payee: 'Uber', category: 'Transporte', importedPayee: '', notes: 'DL*UBER' }],
    contradictory: [],
  });
});

test('materialização REGULAR rejeita contrato literal incoerente', () => {
  // Catches accepting a stored template whose literal payee is not the predicate that was evaluated.
  const ruleTemplate = {
    stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'payee-regular' },
    ], actions: [{ field: 'category', op: 'set', value: 'category-food' }],
  };
  const proposal = {
    kind: 'regular', origin: 'detector', ruleTemplate, evidence: [],
    predicateRef: {
      transactionId: null, field: 'payee', extractor: 'literal',
      valueHash: 'e76c76555766d4ebb42f95e7ee0fb3efb53a175029d819ebbc6ea88d0d4c8d29',
    },
  };

  assert.equal(materializeProposalRule({ transactions: [] }, proposal), null, 'hash de outro payee foi aceito');
  assert.equal(materializeProposalRule({ transactions: [] }, {
    ...proposal, predicateRef: { ...proposal.predicateRef, field: 'notes' },
  }), null, 'campo textual foi aceito como literal REGULAR');
  assert.equal(materializeProposalRule({ transactions: [] }, {
    ...proposal, predicateRef: { ...proposal.predicateRef, extractor: 'exact' },
  }), null, 'extrator textual foi aceito como literal REGULAR');
  assert.equal(materializeProposalRule({ transactions: [] }, {
    ...proposal, ruleTemplate: { ...ruleTemplate, conditionsOp: 'or' },
  }), null, 'template REGULAR inválido foi aceito');

  const validPredicateRef = { ...proposal.predicateRef, valueHash: semanticHash('payee-regular') };
  assert.equal(materializeProposalRule({ transactions: [] }, {
    ...proposal, predicateRef: validPredicateRef,
    ruleTemplate: {
      ...ruleTemplate,
      conditions: [...ruleTemplate.conditions, { field: 'notes', op: 'contains', value: 'texto privado' }],
    },
  }), null, 'condição textual extra foi aceita no template REGULAR');
  assert.equal(materializeProposalRule({ transactions: [] }, {
    ...proposal, predicateRef: validPredicateRef,
    ruleTemplate: {
      ...ruleTemplate,
      conditions: [ruleTemplate.conditions[0], ...ruleTemplate.conditions],
    },
  }), null, 'guarda onBudget duplicada foi aceita no template REGULAR');
  assert.equal(materializeProposalRule({ transactions: [] }, {
    ...proposal, predicateRef: validPredicateRef,
    ruleTemplate: {
      ...ruleTemplate,
      conditions: ruleTemplate.conditions.map(condition => condition.field === 'payee'
        ? { ...condition, value: 'payee com espaço' }
        : condition),
    },
  }), null, 'ID de payee fora do contrato persistido foi aceito');

  const anchoredRow = {
    id: 'tx-anchor', eligible: true, notes: 'texto privado', payee_id: 'payee-regular',
    payee_name: 'Restaurante', category_id: null,
  };
  assert.equal(materializeProposalRule({ transactions: [anchoredRow] }, {
    ...proposal,
    ruleTemplate: {
      ...ruleTemplate,
      conditions: [...ruleTemplate.conditions, { field: 'notes', op: 'contains', value: null }],
    },
    predicateRef: {
      transactionId: anchoredRow.id, field: 'notes', extractor: 'exact',
      valueHash: semanticHash(anchoredRow.notes),
    },
    evidence: [{ transactionId: anchoredRow.id, transactionHash: transactionHash(anchoredRow) }],
  }), null, 'REGULAR com transação-âncora desviou para o materializador PRE');
});

test('projeção efêmera resolve IDs e calcula facets sobre todo o histórico no orçamento', () => {
  const snapshot = {
    payees: [{ id: 'p1', name: 'iFood', tombstone: false }],
    categories: [{ id: 'c-food', name: 'Restaurantes', tombstone: false }],
    transactions: [
      ...Array.from({ length: 7 }, (_, index) => ({ id: `nubank-${index}`, eligible: true, offbudget: 0, closed: 0, account_name: 'Conta B', payee_id: 'p1', category_id: 'c-old' })),
      { id: 'eighth-match', eligible: true, offbudget: 0, closed: 0, account_name: 'Itaú', payee_id: 'p1', category_id: 'c-old' },
      { id: 'off', eligible: false, offbudget: 1, closed: 0, account_name: 'Corretora', payee_id: 'p1', category_id: 'c-old' },
      { id: 'other-payee', eligible: true, offbudget: 0, closed: 0, account_name: 'Conta B', payee_id: 'p2', category_id: 'c-old' },
      { id: 'transfer', eligible: true, offbudget: 0, closed: 0, account_name: 'Transferência', payee_id: 'p1', category_id: 'c-old', transferred_id: 'other' },
    ],
  };
  const rule = {
    stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'p1' },
    ], actions: [{ field: 'category', op: 'set', value: 'c-food' }],
  };

  assert.deepEqual(buildRulePresentation(snapshot, rule), {
    conditions: [
      { field: 'account', op: 'onBudget', label: 'No orçamento' },
      { field: 'category', op: 'is', label: 'Sem categoria' },
      { field: 'payee', op: 'is', valueId: 'p1', label: 'iFood' },
    ],
    actions: [{ field: 'category', op: 'set', valueId: 'c-food', label: 'Restaurantes' }],
    facets: { accounts: ['Conta B', 'Itaú'], categories: ['Restaurantes'], payees: ['iFood'] },
  });
});

test('projeção PRE preserva texto e usa fallback seguro para entidades ausentes', () => {
  const snapshot = {
    payees: [], categories: [],
    transactions: [
      { id: 't1', eligible: true, offbudget: 0, closed: 0, account_name: 'Cartão', notes: 'DL*UBER corrida' },
      { id: 't2', eligible: false, offbudget: 1, closed: 0, account_name: 'Conta OFF', notes: 'DL*UBER corrida' },
    ],
  };
  const pre = {
    stage: 'pre', conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' }, { field: 'notes', op: 'contains', value: 'DL*UBER' },
    ], actions: [{ field: 'payee', op: 'set', value: '/private/raw-payee-id' }],
  };
  const regular = {
    stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' }, { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: '/private/raw-payee-id' },
    ], actions: [{ field: 'category', op: 'set', value: '/private/raw-category-id' }],
  };

  const preResult = buildRulePresentation(snapshot, pre);
  assert.equal(preResult.conditions[1].label, 'DL*UBER');
  assert.deepEqual(preResult.facets.accounts, ['Cartão']);
  assert.equal(preResult.actions[0].label, 'Favorecido indisponível');
  assert.equal(JSON.stringify(preResult).includes('/private/'), false, 'fallback não repete ID ausente nem texto bruto');
  const regularResult = buildRulePresentation(snapshot, regular);
  assert.equal(regularResult.conditions[2].label, 'Favorecido indisponível');
  assert.equal(regularResult.actions[0].label, 'Categoria indisponível');
  assert.equal(JSON.stringify([regularResult.conditions[2].label, regularResult.actions[0].label]).includes('/private/'), false);
});

test('merchantToken só aceita sufixo de adquirente ou payee canônico no texto', async t => {
  // This would fail if the extractor reverted to treating a generic first word as a merchant.
  const fixture = createActualFixture(t, [
    { id: 'generic-1', notes: 'LOJA CENTRAL' },
    { id: 'payee-1', notes: 'Compra no Uber Brasil' },
    { id: 'short-1', notes: 'DL*ABC' },
    { id: 'short-payee-1', notes: 'DL*ABC Uber' },
    { id: 'short-fallback-1', notes: 'Uber DL*ABC' },
    { id: 'punctuation-1', notes: '  #ACQ?!*MERCHANT  ' },
    { id: 'spaced-suffix-1', notes: 'CIELO*LOJA SÃO PAULO' },
    { id: 'hyphen-suffix-1', notes: 'CIELO*FOO-123' },
    { id: 'invalid-no-payee-1', payeeId: 'missing', notes: 'DL*ABC' },
  ]);
  const snapshot = await fixture.readHistorySnapshot({ api: fixture.api, now: new Date('2026-08-21T12:00:00Z') });
  const template = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ field: 'account', op: 'onBudget', value: '' }, { field: 'notes', op: 'contains', value: null }],
    actions: [{ field: 'payee', op: 'set', value: 'p-uber' }],
  };
  const enrichedRef = (id, valueHash) => {
    const transaction = snapshot.transactions.find(row => row.id === id);
    return { transactionId: id, field: 'notes', extractor: 'merchantToken', valueHash,
      transactionHash: fixture.transactionHash(transaction) };
  };

  assert.equal(fixture.materializeStoredRule(snapshot, template, enrichedRef('generic-1', semanticHash('LOJA'))), null);
  assert.equal(fixture.materializeStoredRule(snapshot, template, enrichedRef('short-1', semanticHash('ABC'))), null);
  assert.equal(fixture.materializeStoredRule(snapshot, template, enrichedRef('payee-1', semanticHash('Uber'))).conditions[1].value, 'Uber');
  const shortPayee = fixture.materializeStoredRule(snapshot, template, enrichedRef('short-payee-1', semanticHash('abc uber')));
  const shortFallback = fixture.materializeStoredRule(snapshot, template, enrichedRef('short-fallback-1', semanticHash('Uber')));
  const punctuation = fixture.materializeStoredRule(snapshot, template, enrichedRef('punctuation-1', semanticHash('merchant')));
  const spacedSuffix = fixture.materializeStoredRule(snapshot, template, enrichedRef('spaced-suffix-1', semanticHash('loja são paulo')));
  const hyphenSuffix = fixture.materializeStoredRule(snapshot, template, enrichedRef('hyphen-suffix-1', semanticHash('foo-123')));
  assert.notEqual(shortPayee, null);
  assert.equal(shortPayee.conditions[1].value, 'abc uber');
  assert.notEqual(shortFallback, null);
  assert.equal(shortFallback.conditions[1].value, 'Uber');
  assert.notEqual(punctuation, null);
  assert.equal(punctuation.conditions[1].value, 'merchant');
  assert.notEqual(spacedSuffix, null);
  assert.equal(spacedSuffix.conditions[1].value, 'loja são paulo');
  assert.notEqual(hyphenSuffix, null);
  assert.equal(hyphenSuffix.conditions[1].value, 'foo-123');
  assert.equal(fixture.materializeStoredRule(snapshot, template, enrichedRef('invalid-no-payee-1', semanticHash('ABC'))), null);
});
