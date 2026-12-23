'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { semanticHash } = require('../actual/import-rules/domain.js');
const { detectPreCandidates } = require('../actual/import-rules/detect-pre.js');
const { detectRegularCandidates } = require('../actual/import-rules/detect-regular.js');

function txn(id, overrides = {}) {
  return {
    id, date: 20260821, amount: -1000, account_id: 'a-on', account_name: 'Conta corrente',
    offbudget: 0, closed: 0, payee_id: 'p-default', payee_name: 'Loja padrão',
    imported_payee: '', notes: '', category_id: null, category_name: null, category_group: null,
    is_income: 0, group_hidden: 0, category_hidden: 0, schedule_id: null, transferred_id: null,
    is_parent: 0, eligible: true,
    ...overrides,
  };
}

function fixtureSnapshot(transactions) {
  return { transactions };
}

test('PRE detecta a partir de duas transações concordantes com o mesmo favorecido', () => {
  // This would fail if the detection floor stayed at five or dropped below two.
  const one = fixtureSnapshot([
    txn('pre-1', { imported_payee: 'LOJA LIMITE', payee_id: 'p-store' }),
  ]);
  const two = fixtureSnapshot([
    txn('pre-1', { imported_payee: 'LOJA LIMITE', payee_id: 'p-store' }),
    txn('pre-2', { imported_payee: 'LOJA LIMITE', payee_id: 'p-store' }),
  ]);

  assert.deepEqual(detectPreCandidates(one), []);
  assert.equal(detectPreCandidates(two).length, 1);
});

test('PRE não usa o total do grupo quando menos de dois destinos concordam', () => {
  // This would fail if total occurrences, instead of the dominant payee count, enforced the floor.
  const snapshot = fixtureSnapshot([
    txn('mixed-1', { imported_payee: 'LOJA MISTA', payee_id: 'p-store' }),
    txn('mixed-2', { imported_payee: 'LOJA MISTA', payee_id: 'p-other' }),
    txn('mixed-3', { imported_payee: 'LOJA MISTA', payee_id: 'p-third' }),
  ]);

  assert.deepEqual(detectPreCandidates(snapshot), []);
});

test('PRE não propõe regra quando o texto importado já é o nome do favorecido', () => {
  // Fails if the detector proposes a rule that changes no future import: bank sync
  // already names the payee after imported_payee.
  const sameName = n => txn(`same-${n}`, { imported_payee: 'Padaria  Central ', payee_id: 'p-bakery', payee_name: 'padaria central' });
  const renamed = n => txn(`renamed-${n}`, { imported_payee: 'PAG*PADARIACENTRAL', payee_id: 'p-bakery', payee_name: 'Padaria Central' });

  assert.deepEqual(detectPreCandidates(fixtureSnapshot([1, 2, 3, 4, 5].map(sameName))), []);
  assert.equal(detectPreCandidates(fixtureSnapshot([1, 2, 3, 4, 5].map(renamed))).length, 1);
});

test('REGULAR detecta a partir de duas categorias concordantes e não conta linhas sem categoria', () => {
  // This would fail if group size or uncategorized impact could satisfy the category evidence floor.
  const one = fixtureSnapshot([
    txn('regular-1', { payee_id: 'p-store', category_id: 'c-food' }),
    txn('regular-empty', { payee_id: 'p-store', category_id: null }),
  ]);
  const two = fixtureSnapshot([
    ...one.transactions,
    txn('regular-2', { payee_id: 'p-store', category_id: 'c-food' }),
  ]);

  assert.deepEqual(detectRegularCandidates(one), []);
  assert.equal(detectRegularCandidates(two).length, 1);
});

test('REGULAR não soma categorias divergentes para completar o piso', () => {
  // This would fail if categorized group size, instead of the dominant category count, enforced the floor.
  const snapshot = fixtureSnapshot([
    txn('category-1', { payee_id: 'p-store', category_id: 'c-food' }),
    txn('category-2', { payee_id: 'p-store', category_id: 'c-other' }),
    txn('category-3', { payee_id: 'p-store', category_id: 'c-third' }),
  ]);

  assert.deepEqual(detectRegularCandidates(snapshot), []);
});

test('PRE agrupa imported_payee exato no mesmo payee canônico', () => {
  // This would fail if exact imported descriptions were not proposed as a hashed, evidence-backed payee rule.
  const snapshot = fixtureSnapshot([
    txn('t1', { imported_payee: 'IFOOD *123', payee_id: 'p-ifood', payee_name: 'iFood' }),
    txn('t2', { imported_payee: 'IFOOD *123', payee_id: 'p-ifood', payee_name: 'iFood' }),
    txn('t3', { imported_payee: 'IFOOD *123', payee_id: 'p-ifood', payee_name: 'iFood' }),
    txn('t4', { imported_payee: 'IFOOD *123', payee_id: 'p-ifood', payee_name: 'iFood' }),
    txn('t5', { imported_payee: 'IFOOD *123', payee_id: 'p-ifood', payee_name: 'iFood' }),
  ]);
  const [candidate] = detectPreCandidates(snapshot);

  assert.deepEqual(candidate.rule, {
    stage: 'pre', conditionsOp: 'and',
    conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'imported_payee', op: 'is', value: 'IFOOD *123' },
    ],
    actions: [{ field: 'payee', op: 'set', value: 'p-ifood' }],
  });
  assert.deepEqual(candidate.ruleTemplate, {
    stage: 'pre', conditionsOp: 'and',
    conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'imported_payee', op: 'is', value: null },
    ],
    actions: [{ field: 'payee', op: 'set', value: 'p-ifood' }],
  });
  assert.deepEqual(candidate.predicateRef, {
    transactionId: 't1', field: 'imported_payee', extractor: 'exact', valueHash: semanticHash('IFOOD *123'),
  });
  // Métricas, conflitos e confiança são do avaliador: o detector não os produz.
  assert.deepEqual(Object.keys(candidate).sort(), ['kind', 'origin', 'predicateRef', 'rule', 'ruleTemplate', 'semanticKey']);
});

test('descrição financeira genérica não gera PRE', () => {
  // This would fail if bank-operation text were mistaken for a merchant signature.
  const snapshot = fixtureSnapshot([
    txn('t1', { notes: 'REMUNERACAO APLICACAO', payee_id: 'p1' }),
    txn('t2', { notes: 'REMUNERACAO APLICACAO', payee_id: 'p1' }),
    txn('t3', { notes: 'REMUNERACAO APLICACAO', payee_id: 'p1' }),
  ]);
  assert.deepEqual(detectPreCandidates(snapshot), []);
});

test('CPF e CNPJ isolados em imported_payee não geram PRE', () => {
  // This would fail if document identifiers could become exact pre-import signatures.
  const cpfSnapshot = fixtureSnapshot([
    txn('cpf-1', { imported_payee: '123.456.789-01', payee_id: 'p-cpf' }),
    txn('cpf-2', { imported_payee: '123.456.789-01', payee_id: 'p-cpf' }),
  ]);
  const cnpjSnapshot = fixtureSnapshot([
    txn('cnpj-1', { imported_payee: '12.345.678/0001-90', payee_id: 'p-cnpj' }),
    txn('cnpj-2', { imported_payee: '12.345.678/0001-90', payee_id: 'p-cnpj' }),
  ]);
  const unformattedCpfSnapshot = fixtureSnapshot([
    txn('cpf-raw-1', { imported_payee: '12345678901', payee_id: 'p-cpf' }),
    txn('cpf-raw-2', { imported_payee: '12345678901', payee_id: 'p-cpf' }),
  ]);
  const unformattedCnpjSnapshot = fixtureSnapshot([
    txn('cnpj-raw-1', { imported_payee: '12345678000190', payee_id: 'p-cnpj' }),
    txn('cnpj-raw-2', { imported_payee: '12345678000190', payee_id: 'p-cnpj' }),
  ]);
  assert.deepEqual(detectPreCandidates(cpfSnapshot), []);
  assert.deepEqual(detectPreCandidates(cnpjSnapshot), []);
  assert.deepEqual(detectPreCandidates(unformattedCpfSnapshot), []);
  assert.deepEqual(detectPreCandidates(unformattedCnpjSnapshot), []);
});

test('merchant text with document digits remains an exact PRE signature', () => {
  // This would fail if CPF/CNPJ filtering rejected genuine merchant descriptions that merely include a document number.
  const snapshot = fixtureSnapshot([
    txn('merchant-1', { imported_payee: 'LOJA MODELO 12.345.678/0001-90', payee_id: 'p-store', payee_name: 'Loja Modelo' }),
    txn('merchant-2', { imported_payee: 'LOJA MODELO 12.345.678/0001-90', payee_id: 'p-store', payee_name: 'Loja Modelo' }),
    txn('merchant-3', { imported_payee: 'LOJA MODELO 12.345.678/0001-90', payee_id: 'p-store', payee_name: 'Loja Modelo' }),
    txn('merchant-4', { imported_payee: 'LOJA MODELO 12.345.678/0001-90', payee_id: 'p-store', payee_name: 'Loja Modelo' }),
    txn('merchant-5', { imported_payee: 'LOJA MODELO 12.345.678/0001-90', payee_id: 'p-store', payee_name: 'Loja Modelo' }),
  ]);
  const [candidate] = detectPreCandidates(snapshot);
  assert.equal(candidate.rule.conditions[1].value, 'LOJA MODELO 12.345.678/0001-90');
  assert.deepEqual(candidate.rule.actions, [{ field: 'payee', op: 'set', value: 'p-store' }]);
});

test('notes com CPF ou CNPJ sem payee canônico não geram PRE', () => {
  // This would fail if a document-bearing payment description could infer a merchant from its suffix alone.
  const snapshot = fixtureSnapshot([
    txn('notes-1', { notes: 'PAGAMENTO 123.456.789-01 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
    txn('notes-2', { notes: 'PAGAMENTO 123.456.789-01 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
  ]);
  const rawCpfSnapshot = fixtureSnapshot([
    txn('cpf-raw-notes-1', { notes: 'PAGAMENTO 12345678901 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
    txn('cpf-raw-notes-2', { notes: 'PAGAMENTO 12345678901 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
  ]);
  const formattedCnpjSnapshot = fixtureSnapshot([
    txn('cnpj-notes-1', { notes: 'PAGAMENTO 12.345.678/0001-90 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
    txn('cnpj-notes-2', { notes: 'PAGAMENTO 12.345.678/0001-90 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
  ]);
  const rawCnpjSnapshot = fixtureSnapshot([
    txn('cnpj-raw-notes-1', { notes: 'PAGAMENTO 12345678000190 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
    txn('cnpj-raw-notes-2', { notes: 'PAGAMENTO 12345678000190 *MERCADO', payee_id: 'p-unknown', payee_name: '' }),
  ]);
  assert.deepEqual(detectPreCandidates(snapshot), []);
  assert.deepEqual(detectPreCandidates(rawCpfSnapshot), []);
  assert.deepEqual(detectPreCandidates(formattedCnpjSnapshot), []);
  assert.deepEqual(detectPreCandidates(rawCnpjSnapshot), []);
});

test('notes com documento e payee canônico conhecido mantêm PRE', () => {
  // This would fail if the no-payee document guard overreached into confirmed merchant history.
  const snapshot = fixtureSnapshot([
    txn('known-1', { notes: 'PAGAMENTO 12345678901 *MERCADO', payee_id: 'p-market', payee_name: 'Mercado' }),
    txn('known-2', { notes: 'PAGAMENTO 12345678901 *MERCADO', payee_id: 'p-market', payee_name: 'Mercado' }),
    txn('known-3', { notes: 'PAGAMENTO 12345678901 *MERCADO', payee_id: 'p-market', payee_name: 'Mercado' }),
    txn('known-4', { notes: 'PAGAMENTO 12345678901 *MERCADO', payee_id: 'p-market', payee_name: 'Mercado' }),
    txn('known-5', { notes: 'PAGAMENTO 12345678901 *MERCADO', payee_id: 'p-market', payee_name: 'Mercado' }),
  ]);
  const [candidate] = detectPreCandidates(snapshot);
  assert.deepEqual(candidate.rule.actions, [{ field: 'payee', op: 'set', value: 'p-market' }]);
  assert.equal(candidate.rule.conditions[1].value, 'mercado');
});

test('REGULAR usa payee, category vazia e categoria histórica dominante', () => {
  // This would fail if uncategorized rows did not become a category-empty rule for the dominant visible category.
  const snapshot = fixtureSnapshot([
    txn('t1', { payee_id: 'p1', category_id: 'c-food', category_name: 'Restaurante' }),
    txn('t2', { payee_id: 'p1', category_id: 'c-food', category_name: 'Restaurante' }),
    txn('t3', { payee_id: 'p1', category_id: 'c-food', category_name: 'Restaurante' }),
    txn('t4', { payee_id: 'p1', category_id: 'c-food', category_name: 'Restaurante' }),
    txn('t5', { payee_id: 'p1', category_id: 'c-food', category_name: 'Restaurante' }),
    txn('t6', { payee_id: 'p1', category_id: null }),
  ]);
  const [candidate] = detectRegularCandidates(snapshot);

  assert.deepEqual(candidate.rule, {
    stage: null, conditionsOp: 'and',
    conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'p1' },
    ],
    actions: [{ field: 'category', op: 'set', value: 'c-food' }],
  });
  assert.deepEqual(candidate.predicateRef, {
    transactionId: null, field: 'payee', extractor: 'literal', valueHash: semanticHash('p1'),
  });
  assert.deepEqual(candidate.ruleTemplate, candidate.rule);
});

test('transferências nativas e próprias não geram PRE nem REGULAR', () => {
  // This would fail if transfer-shaped history could create a payee or category proposal.
  const snapshot = fixtureSnapshot([
    txn('native-1', { imported_payee: 'TRANSFERENCIA ENTRE CONTAS', transferred_id: 'native-2', eligible: false }),
    txn('native-2', { imported_payee: 'TRANSFERENCIA ENTRE CONTAS', transferred_id: 'native-1', eligible: false }),
    txn('self-1', { payee_id: 'p-transfer', payee_name: 'Transferência para reserva', category_id: 'c-transfer', category_name: 'Transferências', category_group: 'Transferências' }),
    txn('self-2', { payee_id: 'p-transfer', payee_name: 'Transferência para reserva', category_id: 'c-transfer', category_name: 'Transferências', category_group: 'Transferências' }),
    txn('self-3', { payee_id: 'p-transfer', payee_name: 'Transferência para reserva', category_id: null, category_name: null, category_group: null }),
  ]);
  assert.deepEqual(detectPreCandidates(snapshot), []);
  assert.deepEqual(detectRegularCandidates(snapshot), []);
});

test('REGULAR ignora categoria oculta ao escolher o destino dominante', () => {
  // This would fail if a hidden or technical category could win the category vote.
  const snapshot = fixtureSnapshot([
    ...[1, 2, 3, 4, 5].map(n => txn(`food-${n}`, { payee_id: 'p1', category_id: 'c-food', category_name: 'Restaurante' })),
    ...[1, 2, 3, 4, 5, 6].map(n => txn(`hidden-${n}`, { payee_id: 'p1', category_id: 'c-legacy', category_name: 'Legado', category_hidden: 1 })),
  ]);
  const [candidate] = detectRegularCandidates(snapshot);
  assert.equal(candidate.rule.actions[0].value, 'c-food');
});

function mixedPayee(description, count, category = 'c-refund') {
  const rows = [];
  for (let index = 0; index < count; index++) {
    rows.push(txn(`desc-${description}-${index}`, { payee_id: 'p-generic', notes: description, category_id: category }));
  }
  return rows;
}

function otherCategories() {
  return ['c-a', 'c-b', 'c-c', 'c-d', 'c-e'].map((category, index) =>
    txn(`other-${index}`, { payee_id: 'p-generic', notes: `Compra ${index}`, category_id: category }));
}

test('REGULAR propõe regra por descrição quando o favorecido não tem categoria dominante', () => {
  const snapshot = fixtureSnapshot([...mixedPayee('Venda de Moeda Teste', 2), ...otherCategories()]);
  const byNotes = detectRegularCandidates(snapshot).filter(item => item.predicateRef.field === 'notes');

  assert.equal(byNotes.length, 1);
  assert.deepEqual(byNotes[0].rule.conditions.at(-1), { field: 'notes', op: 'is', value: 'Venda de Moeda Teste' });
  assert.deepEqual(byNotes[0].rule.actions, [{ field: 'category', op: 'set', value: 'c-refund' }]);
});

test('REGULAR não propõe regra por descrição genérica nem com uma única ocorrência', () => {
  const generic = fixtureSnapshot([...mixedPayee('Pagamento de fatura Cartão de crédito', 3),
    ...mixedPayee('Pix enviado', 3), ...otherCategories()]);
  const single = fixtureSnapshot([...mixedPayee('Venda de Moeda Teste', 1), ...otherCategories()]);

  assert.deepEqual(detectRegularCandidates(generic).filter(item => item.predicateRef.field === 'notes'), []);
  assert.deepEqual(detectRegularCandidates(single).filter(item => item.predicateRef.field === 'notes'), []);
});

test('REGULAR deixa a descrição de lado quando o favorecido tem categoria dominante', () => {
  const snapshot = fixtureSnapshot(mixedPayee('Assinatura Teste', 4));
  const found = detectRegularCandidates(snapshot);

  assert.deepEqual(found.map(item => item.predicateRef.field), ['payee']);
});

test('REGULAR sem categoria dominante propõe só as regras por descrição, sem a regra por favorecido', () => {
  const rows = [
    ...mixedPayee('Loja Alfa Teste', 5, 'c-a'),
    ...mixedPayee('Loja Beta Teste', 5, 'c-b'),
    ...mixedPayee('Loja Gama Teste', 5, 'c-c'),
  ];
  const found = detectRegularCandidates(fixtureSnapshot(rows));

  assert.deepEqual(found.map(item => item.predicateRef.field), ['notes', 'notes', 'notes']);
  assert.deepEqual(found.map(item => item.rule.actions[0].value).sort(), ['c-a', 'c-b', 'c-c']);
});

function descriptionRows(payeeId, description, counts) {
  const rows = [];
  for (const [category, count] of Object.entries(counts)) {
    for (let index = 0; index < count; index++) {
      rows.push(txn(`${payeeId}-${description}-${category}-${index}`,
        { payee_id: payeeId, notes: description, category_id: category }));
    }
  }
  return rows;
}

function fillerRows(payeeId) {
  return ['c-a', 'c-b', 'c-c', 'c-d', 'c-e'].map((category, index) =>
    txn(`${payeeId}-filler-${index}`, { payee_id: payeeId, notes: `Compra ${index}`, category_id: category }));
}

test('REGULAR por descrição restringe a condição ao favorecido de origem', () => {
  // This would fail if the description rule stayed global: two payees would emit the same
  // `notes is` condition with different categories.
  const snapshot = fixtureSnapshot([
    ...descriptionRows('p-one', 'Loja Central', { 'c-x': 5 }), ...fillerRows('p-one'),
    ...descriptionRows('p-two', 'Loja Central', { 'c-y': 5 }), ...fillerRows('p-two'),
  ]);
  const found = detectRegularCandidates(snapshot).filter(item => item.predicateRef.field === 'notes');

  assert.equal(found.length, 2);
  assert.deepEqual(found.map(item => item.rule.conditions.slice(2)).sort((left, right) => left[0].value.localeCompare(right[0].value)), [
    [{ field: 'payee', op: 'is', value: 'p-one' }, { field: 'notes', op: 'is', value: 'Loja Central' }],
    [{ field: 'payee', op: 'is', value: 'p-two' }, { field: 'notes', op: 'is', value: 'Loja Central' }],
  ]);
  assert.deepEqual(found.map(item => item.ruleTemplate.conditions.at(-1)), [
    { field: 'notes', op: 'is', value: null }, { field: 'notes', op: 'is', value: null }]);
  assert.equal(new Set(found.map(item => item.semanticKey)).size, 2);
});

test('REGULAR por descrição exige 60% de concordância dentro da descrição', () => {
  const majority = fixtureSnapshot([
    ...descriptionRows('p-one', 'Loja Central', { 'c-x': 3, 'c-y': 2 }), ...fillerRows('p-one')]);
  const tie = fixtureSnapshot([
    ...descriptionRows('p-one', 'Loja Central', { 'c-x': 2, 'c-y': 2 }), ...fillerRows('p-one')]);
  const byNotes = snapshot => detectRegularCandidates(snapshot).filter(item => item.predicateRef.field === 'notes');

  assert.deepEqual(byNotes(majority).map(item => item.rule.actions[0].value), ['c-x']);
  assert.deepEqual(byNotes(tie), []);
});

test('REGULAR por descrição soma evidência de descrições que diferem só na caixa', () => {
  // This would fail if descriptions were grouped by raw text: Actual's `notes is` ignores case,
  // so 5 + 5 split across categories is a 50/50 tie, not two confident rules.
  const split = fixtureSnapshot([
    ...descriptionRows('p-one', 'Loja Central', { 'c-x': 5 }),
    ...descriptionRows('p-one', 'LOJA CENTRAL', { 'c-y': 5 }), ...fillerRows('p-one')]);
  const byNotes = snapshot => detectRegularCandidates(snapshot).filter(item => item.predicateRef.field === 'notes');

  assert.deepEqual(byNotes(split), []);
});

test('REGULAR por descrição propõe uma única regra para variações de caixa na mesma categoria', () => {
  const snapshot = fixtureSnapshot([
    ...descriptionRows('p-one', 'Loja Central', { 'c-x': 4 }),
    ...descriptionRows('p-one', 'LOJA CENTRAL', { 'c-x': 2 }), ...fillerRows('p-one')]);
  const found = detectRegularCandidates(snapshot).filter(item => item.predicateRef.field === 'notes');

  assert.equal(found.length, 1);
  assert.equal(found[0].rule.actions[0].value, 'c-x');
  const anchor = snapshot.transactions.find(row => row.id === found[0].predicateRef.transactionId);
  assert.equal(anchor.category_id, 'c-x');
  assert.equal(found[0].rule.conditions.at(-1).value, anchor.notes);
});
