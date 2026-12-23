'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

const TXN_FIELDS = [
  'id', 'date', 'amount', 'description', 'notes', 'payeeName',
  'importedDescription', 'accountName', 'categoryId', 'categoryName', 'editable',
  'transferAccount', 'currency', 'offBudget', 'flowKind',
];

function assertTransactionShape(transaction) {
  for (const field of TXN_FIELDS) assert.ok(Object.hasOwn(transaction, field), `campo ${field} ausente`);
  assert.match(transaction.currency, /^(BRL|USD)$/);
  assert.equal(typeof transaction.offBudget, 'boolean');
}

test('fixtures de transações cobrem meses, contrato completo e revisões atuais', () => {
  assert.deepEqual(Object.keys(fixtures.transacoesByMonth).sort(), ['2026-05', '2026-06', '2026-07', '2026-08']);
  for (const month of Object.keys(fixtures.transacoesByMonth)) {
    const payload = fixtures.transacoesByMonth[month];
    assert.ok(payload.transactions.length > 0, `${month} deve conter transações`);
    assert.ok(payload.transactions.every(transaction => transaction.date.startsWith(month)));
    payload.transactions.forEach(assertTransactionShape);
  }
  // As revisões só existem no mês em andamento das capturas (junho), e a
  // contagem é a das listas que as rotas de sugestão devolvem.
  assert.equal(fixtures.transacoesByMonth['2026-05'].reviewCounts, null);
  assert.deepEqual(fixtures.transacoesByMonth['2026-06'].reviewCounts, {
    category: fixtures.uncategorizedReview.transactions.length,
    payee: fixtures.payeeReview.transactions.length,
  });

  const june = fixtures.transacoesByMonth['2026-06'];
  const juneUncategorized = june.transactions.filter(transaction =>
    !transaction.categoryName &&
    !transaction.transferAccount &&
    !transaction.offBudget &&
    transaction.currency === 'BRL'
  );
  assert.deepEqual(juneUncategorized.map(transaction => transaction.id).sort(), ['u1', 'u2', 'u3']);

  const payee = fixtures.payeeReview.transactions[0];
  assert.equal(fixtures.payeeReview.transactions.length, 1);
  assertTransactionShape(payee);
  assert.equal(payee.date, '2026-06-12');
  assert.equal(payee.currency, 'BRL');
  assert.equal(payee.payeeName, '');
  assert.equal(payee.categoryName, null);
  assert.ok(payee.notes.trim().length > 0);
  assert.equal(fixtures.payeeReview.suggestions[payee.id].confidence, 'alta');
});

test('fake server seleciona fixtures mensais e preserva fallback vazio', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  for (const month of ['2026-05', '2026-06']) {
    const response = await fetch(`http://127.0.0.1:${port}/api/transacoes?month=${month}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, ...fixtures.transacoesByMonth[month] });
  }

  const unknown = await fetch(`http://127.0.0.1:${port}/api/transacoes?month=2024-01`);
  assert.deepEqual(await unknown.json(), { ok: true, transactions: [], reviewCounts: null });
  const payee = await fetch(`http://127.0.0.1:${port}/api/payee-suggestions`);
  assert.deepEqual(await payee.json(), { ok: true, ...fixtures.payeeReview });
});
