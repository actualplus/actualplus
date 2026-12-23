'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAmazonHandler } = require('../daemon/amazon-http');
const { createAmazon } = require('../integrations/amazon');
const pipeline = /** @type {any} */ (require('../orchestration/pipeline.js'));
const stateModule = require('../lib/state.js');
const { loadState, saveState } = stateModule;
const dates = require('../lib/dates.js');
const { stored } = require('./_documentos');

const LIST_OK = '<div id="your-orders-content-container">Você não fez nenhum pedido</div>';

async function putSession(connect) {
  const handler = createAmazonHandler(() => ({ connect }));
  const sent = {};
  const helpers = { authed: () => true, readJson: async () => ({ cookie: 'x=1' }), json: (_res, status, body) => { Object.assign(sent, { status, body }); } };
  await handler({ method: 'PUT' }, { setHeader() {} }, { pathname: '/api/integrations/amazon/session' }, helpers);
  return sent;
}

function memoryStore() {
  let record = null;
  return { read: () => record, write: value => { record = value; }, clear: () => { record = null; } };
}

function reconciler(outcome, calls) {
  return { prefix: 'AMAZON', sync: async () => { calls.n++; if (outcome instanceof Error) throw outcome; return outcome; } };
}

function sourceWith(savedAt) {
  return { ...pipeline.PROPOSAL_SOURCES.amazon, sessionSavedAt: () => savedAt };
}

const ctx = () => ({ warnings: [] });

test('o handler HTTP não escreve state.json nem chama saveState', async () => {
  saveState({ lastAmazonProposals: '2026-11-10' });
  const before = stored('state');
  const original = stateModule.saveState;
  let calls = 0;
  stateModule.saveState = (...args) => { calls++; return original(...args); };
  try {
    const sent = await putSession(async () => ({ connected: true }));
    assert.equal(sent.status, 200);
  } finally { stateModule.saveState = original; }
  assert.equal(calls, 0);
  assert.deepEqual(stored('state'), before);
});

test('salvar a sessão registra o instante no registro da conexão', () => {
  const store = memoryStore();
  const amazon = createAmazon({ store, now: () => Date.parse('2026-11-10T10:00:00Z'),
    fetchImpl: async () => new Response(LIST_OK, { status: 200, headers: { 'content-type': 'text/html' } }) });
  return amazon.connect('a=1; x-acbbr=1').then(status => {
    assert.equal('savedAt' in status, false);
    assert.equal(amazon.savedAt(), '2026-11-10T10:00:00.000Z');
  });
});

test('sessão salva depois do bloqueio do dia faz a próxima sincronização rodar a Amazon', async () => {
  const calls = { n: 0 };
  saveState({ lastAmazonProposals: null, lastAmazonProposalsBlock: null });
  const blocked = reconciler(new Error('AMAZON_RATE_LIMITED'), calls);
  await pipeline.syncProposals(ctx(), sourceWith(null), blocked);
  assert.equal(calls.n, 1);
  assert.equal(loadState().lastAmazonProposalsBlock.code, 'AMAZON_RATE_LIMITED');
  const block = loadState().lastAmazonProposalsBlock;
  const later = new Date(Date.parse(block.at) + 1000).toISOString();
  await pipeline.syncProposals(ctx(), sourceWith(later), reconciler({ status: 'ok', orders: 1 }, calls));
  assert.equal(calls.n, 2);
  assert.equal(loadState().lastAmazonProposalsBlock, null);
});

test('execuções seguidas no mesmo dia consultam de novo e registram a última consulta', async () => {
  const calls = { n: 0 };
  saveState({ lastAmazonProposals: null, lastAmazonProposalsBlock: null });
  await pipeline.syncProposals(ctx(), sourceWith('2000-01-01T00:00:00.000Z'), reconciler({ status: 'ok', orders: 1 }, calls));
  await pipeline.syncProposals(ctx(), sourceWith('2000-01-01T00:00:00.000Z'), reconciler({ status: 'ok', orders: 1 }, calls));
  assert.equal(calls.n, 2);
  assert.equal(dates.isoDate(new Date(loadState().lastAmazonProposals)), dates.isoDate());
});
