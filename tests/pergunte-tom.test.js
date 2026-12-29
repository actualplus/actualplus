'use strict';
require('./_setup');
const { openDatabase } = require('../lib/db.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const llm = require('../integrations/llm');
const { setSarcasm } = require('../lib/preferences.js');
const { createPergunteService, pergunteService } = require('../daemon/pergunte-service.js');

const prompt = file => fs.readFileSync(path.join(__dirname, '..', 'prompts', file), 'utf8');
const TOM = prompt('pergunte-tom-tars.txt');
const request = { question: 'Quanto gastei?', consent: true, consentVersion: 4, month: '2026-11', page: 'dashboard' };

/** Serviço de produção com o cliente LLM trocado por um registro dos `system` enviados. */
function wire(t, { tools }) {
  const systems = {};
  const providers = require('../integrations/llm/providers.js');
  const original = { llmRequest: llm.llmRequest, llmToolLoop: llm.llmToolLoop,
    llmConfigured: providers.llmConfigured, toolsSupported: providers.toolsSupported };
  const db = require('../actual/db.js'), actual = require('../actual');
  const data = { withDb: db.withDb, fetchMonthTransactions: actual.fetchMonthTransactions, fetchRecurring: actual.fetchRecurring };
  db.withDb = () => [];
  actual.fetchMonthTransactions = async () => [];
  actual.fetchRecurring = () => ({
    active: [], stopped: [], monthlyTotal: 0, asOf: '2026-11-09',
    windowStart: '2025-11-09', nextRefreshAt: '2026-11-10T00:00:00Z',
  });
  providers.llmConfigured = () => true;
  providers.toolsSupported = () => tools;
  /** @type {any} */ (llm).llmRequest = async (/** @type {any} */ req) => {
    const redige = req.system.startsWith('Você redige');
    systems[redige ? 'resposta' : 'classificador'] = req.system;
    const text = redige ? 'Gasto de R$ 125,00.' : JSON.stringify({ kind: 'expenses', from: '2026-11-01', to: '2026-11-09' });
    return { status: 200, provider: 'anthropic', body: { content: [{ type: 'text', text }], usage: { input_tokens: 5, output_tokens: 1 } } };
  };
  /** @type {any} */ (llm).llmToolLoop = async (/** @type {any} */ req) => {
    systems.laco = req.system;
    return { text: 'Total.', stopReason: 'end_turn', toolTrace: [], rounds: 1, provider: 'anthropic' };
  };
  t.after(() => { Object.assign(llm, original); Object.assign(providers, original);
    Object.assign(db, { withDb: data.withDb }); Object.assign(actual, data); });
  return systems;
}

function service(t, overrides) {
  const config = require('../config/config.js');
  void config;
  return createPergunteService({
    file: path.join(process.env.ACTUALPLUS_CACHE_DIR, `${t.name.replace(/\W/g, '')}.json`),
    db: openDatabase(path.join(process.env.ACTUALPLUS_CACHE_DIR, `${t.name.replace(/\W/g, '')}.sqlite`)),
    today: () => '2026-11-09', configured: () => true, provider: () => 'anthropic',
    categories: () => [], payees: () => [], accounts: () => [],
    transactions: () => [{ date: '2026-11-02', amount: -12500, flowKind: 'despesa', currency: 'BRL' }],
    recurring: async () => ({ active: [], monthlyTotal: 0, asOf: '2026-11-09' }), allowance: async () => null,
    ...overrides,
  });
}

test('tars: o laço de ferramentas recebe o bloco de tom; desativado mantém o prompt atual byte a byte', async t => {
  const systems = [];
  const toolLoop = async req => { systems.push(req.system); return { text: 'Total.', stopReason: 'end_turn', toolTrace: [], rounds: 1 }; };
  const base = { supportsTools: () => true, toolLoop };
  await service(t, { ...base, tone: () => 'tars' }).ask(request);
  await service(t, { ...base, tone: () => 'desativado' }).ask(request);
  await service(t, base).ask(request);
  const original = prompt('pergunte-ferramentas.txt');
  assert.equal(systems[0], `${original}\n\n${TOM}`);
  assert.equal(systems[1], original);
  assert.equal(systems[2], original);
});

test('caminho de produção lê a preferência a cada pergunta: laço de ferramentas com tom e volta ao prompt atual ao desligar', async t => {
  t.after(() => setSarcasm('desativado'));
  const original = {
    laco: prompt('pergunte-ferramentas.txt'), resposta: prompt('pergunte-resposta.txt'), classificador: prompt('pergunte.txt'),
  };
  const systems = wire(t, { tools: true });
  const svc = pergunteService();
  setSarcasm('tars');
  await svc.ask(request).catch(() => {});
  assert.equal(systems.laco, `${original.laco}\n\n${TOM}`);
  setSarcasm('desativado');
  await svc.ask(request).catch(() => {});
  assert.equal(systems.laco, original.laco, 'mudou a preferência: a próxima pergunta já volta ao prompt atual');
});

test('plano + redação: tars só na redação; o classificador fica idêntico', async t => {
  t.after(() => setSarcasm('desativado'));
  const systems = wire(t, { tools: false });
  const svc = pergunteService();
  setSarcasm('tars');
  await svc.ask(request).catch(() => {});
  assert.equal(systems.classificador, prompt('pergunte.txt'));
  assert.equal(systems.resposta, `${prompt('pergunte-resposta.txt')}\n\n${TOM}`);
  setSarcasm('desativado');
  await svc.ask(request).catch(() => {});
  assert.equal(systems.resposta, prompt('pergunte-resposta.txt'));
});

test('o bloco de tom preserva números, alertas e recusas e proíbe autorreferência', () => {
  assert.match(TOM, /no máximo um comentário curto/);
  assert.match(TOM, /exatos e objetivos/);
  assert.match(TOM, /nunca esconde uma falha/);
  assert.match(TOM, /robô/);
});
