'use strict';
// @ts-check
require('./_setup');

// O fake server das capturas de tela (tools/screenshots) não vaza detalhes
// operacionais na listagem pública de propostas de regra.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { validateManagedRule } = require('../actual/import-rules/domain.js');

test('fake de screenshots separa listagem pública dos detalhes operacionais', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const listResponse = await fetch(`${baseUrl}/api/import-rules/proposals?status=new`);
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(list.proposals.length, 3);
  for (const proposal of list.proposals) {
    for (const privateField of ['rule', 'ruleTemplate', 'predicateRef', 'presentation', 'evidence']) {
      assert.equal(Object.hasOwn(proposal, privateField), false,
        `listagem pública vazou ${privateField} em ${proposal.id}`);
    }
  }

  const detailsOf = async ids => (await (await fetch(`${baseUrl}/api/import-rules/proposals/details?ids=${ids.join(',')}`)).json()).details;
  const [pre, regular] = await detailsOf(['proposal-pre-padaria', 'proposal-regular-mercado']);
  assert.equal(pre.proposal.id, 'proposal-pre-padaria');
  assert.deepEqual(pre.rule.conditions, [
    { field: 'imported_payee', op: 'contains', value: 'PADARIA SAO JORGE' },
    { field: 'account', op: 'onBudget', value: '' },
  ]);
  assert.deepEqual(pre.rule.actions, [
    { field: 'payee', op: 'set', value: 'payee-padaria-sao-jorge' },
  ]);
  assert.deepEqual(pre.presentation.actions, [
    { field: 'payee', op: 'set', valueId: 'payee-padaria-sao-jorge', label: 'Padaria São Jorge' },
  ]);
  assert.ok(Array.isArray(pre.evidence.positive));

  assert.equal(regular.proposal.id, 'proposal-regular-mercado');
  assert.deepEqual(regular.rule.conditions, [
    { field: 'category', op: 'is', value: null },
    { field: 'payee', op: 'is', value: 'payee-mercado-boa-compra' },
    { field: 'account', op: 'onBudget', value: '' },
  ]);
  assert.deepEqual(regular.rule.actions, [
    { field: 'category', op: 'set', value: 'category-mercado' },
  ]);
  assert.deepEqual(regular.presentation.conditions, [
    { field: 'category', op: 'is', label: 'Sem categoria' },
    { field: 'payee', op: 'is', valueId: 'payee-mercado-boa-compra', label: 'Mercado Boa Compra' },
    { field: 'account', op: 'onBudget', label: 'ON BUDGET' },
  ]);
  assert.deepEqual(regular.presentation.actions, [
    { field: 'category', op: 'set', valueId: 'category-mercado', label: 'Mercado' },
  ]);
  assert.notDeepEqual(regular.rule.conditions, regular.presentation.conditions,
    'regra operacional não pode ser derivada da apresentação humana');
  assert.ok(Array.isArray(regular.evidence.positive));

  const allDetails = await detailsOf(list.proposals.map(summary => summary.id));
  for (const summary of list.proposals) {
    const detail = allDetails.find(item => item.id === summary.id);
    assert.equal(detail.ok, true, summary.id);
    assert.equal(detail.proposal.id, summary.id);
    assert.deepEqual(validateManagedRule(detail.rule), { ok: true, kind: summary.kind },
      `${summary.id} não é uma regra operacional válida`);
    assert.ok(detail.rule.conditions.some(condition =>
      condition.field === 'account' && condition.op === 'onBudget' && condition.value === ''));
    for (const action of detail.rule.actions) {
      assert.equal(action.op, 'set', `${summary.id} não usa ação operacional set`);
      assert.match(action.value, /^\S.+|^\S$/,
        `${summary.id} não usa identificador resolvido na ação`);
    }
    for (const action of detail.presentation.actions) {
      assert.equal(action.op, 'set', `${summary.id} não apresenta ação set`);
      assert.match(action.valueId, /^\S.+|^\S$/,
        `${summary.id} não apresenta o identificador resolvido da ação`);
      assert.match(action.label, /\S/, `${summary.id} não apresenta nome humano da ação`);
    }
    if (summary.kind === 'regular') {
      assert.ok(detail.rule.conditions.some(condition =>
        condition.field === 'category' && condition.op === 'is' && condition.value === null),
      `${summary.id} não protege categorias já preenchidas`);
      assert.ok(detail.presentation.conditions.some(condition =>
        condition.field === 'category' && condition.op === 'is' && condition.label === 'Sem categoria'),
      `${summary.id} não apresenta o bloqueio Sem categoria`);
    }
  }
});

test('fake de screenshots serve o cadastro leve de tags e mantém 404 real', async t => {
  const server = createFakeServer();
  t.after(() => server.close());
  const request = url => new Promise(resolve => {
    const res = { statusCode: 200, setHeader() {}, writeHead(status) { this.statusCode = status; }, end(body) {
      resolve({ status: this.statusCode, data: body ? JSON.parse(body) : null });
    } };
    server.emit('request', { url, method: 'GET', headers: { host: 'localhost' } }, res);
  });

  const cadastro = await request('/api/tags/cadastro');
  assert.equal(cadastro.status, 200);
  assert.equal(cadastro.data.ok, true);
  assert.ok(cadastro.data.tags.length > 0);
  for (const tag of cadastro.data.tags) {
    assert.equal(tag.registered, true);
    assert.equal(typeof tag.id, 'string');
    assert.equal(typeof tag.tag, 'string');
  }
  assert.ok(cadastro.data.tags.some(tag => tag.hidden === true),
    'o cadastro deve preservar a tag oculta');

  const catalogo = await request('/api/tags');
  assert.equal(catalogo.status, 200);
  assert.ok(Array.isArray(catalogo.data.tags));
  const resumo = await request('/api/tags/resumo?tag=Viagem');
  assert.equal(resumo.status, 200);
  assert.equal(resumo.data.ok, true);

  const missing = await request('/api/tags/nao-existe');
  assert.equal(missing.status, 404);
});

test('fake de screenshots carrega a fila e busca amostras por versão', async t => {
  const server = createFakeServer();
  // Invoca o mesmo handler que serve ao Playwright, com pedidos e respostas em memória.
  t.after(() => server.close());
  const request = url => new Promise(resolve => {
    const res = { statusCode: 200, setHeader() {}, writeHead(status) { this.statusCode = status; }, end(body) {
      resolve({ status: this.statusCode, data: body ? JSON.parse(body) : null });
    } };
    server.emit('request', { url, method: 'GET', headers: { host: 'localhost' } }, res);
  });
  const queue = await request('/api/import-rules/proposals/queue');
  assert.equal(queue.status, 200);
  assert.equal(queue.data.proposals.length, queue.data.status.proposalCounts.new);
  assert.deepEqual(queue.data.skippedIds, []);
  for (const row of queue.data.proposals) {
    assert.equal(row.hasSamples, true);
    assert.ok(row.presentation.facets);
    assert.equal(Object.hasOwn(row, 'evidence'), false);
    assert.equal(Object.hasOwn(row, 'rule'), false);
  }
  const first = queue.data.proposals[0];
  const sample = await request(`/api/import-rules/proposals/${first.id}/samples?version=${first.version}`);
  assert.equal(sample.status, 200);
  assert.equal(sample.data.id, first.id);
  assert.equal(sample.data.version, first.version);
  assert.equal(sample.data.snapshotRevision, queue.data.snapshotRevision);
  assert.ok(sample.data.evidence.positive.length);
});
