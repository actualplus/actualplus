'use strict';
// Captura mínima da categorização por IA: identificador por chamada/lote, modelo
// e versão do prompt observados, latência, tokens informados (zero ≠ ausente),
// custo só quando o provedor informa valor e moeda, e hit de cache separado do
// provedor. Nada de prompt, texto do lançamento ou resposta bruta.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withLlm, reply } = require('./_llm-harness.js');

const GROUPS = [
  { name: 'Casa', is_income: false, hidden: false, categories: [{ name: '🛒 Mercado' }] },
];
const TXN = [{ id: 't1', account: 'Conta', date: '2026-09-20', amount: -1000, notes: 'LOJA', payee: '' }];
const itens = (...pares) => JSON.stringify({ itens: pares.map(([n, categoria]) => ({ n, categoria, confianca: 'alta' })) });

test('chamada real publica lote, modelo, versão do prompt, latência e tokens uma vez', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) },
    async (llm, sent) => {
      /** @type {any} */ let obs = null;
      await llm.suggestCategories(TXN, null, { onObservacao: value => { obs = value; } });
      assert.equal(sent.length, 1);
      assert.ok(obs.chamada.chamadaId);
      assert.ok(obs.chamada.loteId);
      assert.equal(obs.chamada.provedor, 'anthropic');
      assert.equal(obs.chamada.modelo, 'claude-opus-5-5');
      assert.match(obs.chamada.versaoPrompt, /^classify-categories@[a-f0-9]{12}$/);
      assert.equal(obs.chamada.estado, 'ok');
      assert.ok(Number.isInteger(obs.chamada.latenciaMs));
      assert.equal(obs.chamada.tokensEntrada, 900);
      assert.equal(obs.chamada.tokensSaida, 80);
      assert.equal(obs.chamada.custo, null);
      assert.deepEqual(obs.origens.t1, { origem: 'provider', chamadaId: obs.chamada.chamadaId,
        modelo: 'claude-opus-5-5', versaoPrompt: obs.chamada.versaoPrompt });
      assert.equal(JSON.stringify(obs).includes('LOJA'), false, 'texto do lançamento não é capturado');
    });
});

test('hit de cache não é chamada: aponta a chamada original sem novo uso', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) },
    async (llm, sent) => {
      /** @type {any} */ let primeira = null;
      /** @type {any} */ let segunda = null;
      await llm.suggestCategories(TXN, null, { onObservacao: value => { primeira = value; } });
      await llm.suggestCategories(TXN, null, { onObservacao: value => { segunda = value; } });
      assert.equal(sent.length, 1, 'segunda consulta responde do cache');
      assert.equal(segunda.chamada, null, 'cache não é chamada ao provedor');
      assert.equal(segunda.origens.t1.origem, 'cache');
      assert.equal(segunda.origens.t1.chamadaId, primeira.chamada.chamadaId);
      assert.equal(segunda.origens.t1.modelo, 'claude-opus-5-5');
      assert.equal(segunda.origens.t1.versaoPrompt, primeira.chamada.versaoPrompt);
    });
});

test('tokens zero informados ficam zero; uso ausente fica null', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado']),
    { usage: { input_tokens: 0, output_tokens: 0 } }) }, async (llm) => {
    /** @type {any} */ let obs = null;
    await llm.suggestCategories(TXN, null, { onObservacao: value => { obs = value; } });
    assert.equal(obs.chamada.tokensEntrada, 0);
    assert.equal(obs.chamada.tokensSaida, 0);
  });
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado']),
    { usage: undefined }) }, async (llm) => {
    /** @type {any} */ let obs = null;
    await llm.suggestCategories(TXN, null, { onObservacao: value => { obs = value; } });
    assert.equal(obs.chamada.tokensEntrada, null);
    assert.equal(obs.chamada.tokensSaida, null);
  });
});

test('custo só é publicado quando o provedor informa valor e moeda', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado']),
    { usage: { input_tokens: 10, output_tokens: 2, cost: 0.0042, currency: 'BRL' } }) },
  async (llm) => {
    /** @type {any} */ let obs = null;
    await llm.suggestCategories(TXN, null, { onObservacao: value => { obs = value; } });
    assert.deepEqual(obs.chamada.custo, { valor: 0.0042, moeda: 'BRL', fonte: 'provedor' });
  });
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado']),
    { usage: { input_tokens: 10, output_tokens: 2, cost: 0.0042 } }) }, async (llm) => {
    /** @type {any} */ let obs = null;
    await llm.suggestCategories(TXN, null, { onObservacao: value => { obs = value; } });
    assert.equal(obs.chamada.custo, null, 'sem moeda não há custo separável');
  });
});

test('falha do provedor vira chamada falha sanitizada, sem o texto do erro', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => ({ status: 500, body: { error: 'segredo do provedor' } }) },
    async (llm) => {
      /** @type {any} */ let obs = null;
      const out = await llm.suggestCategories(TXN, null, { onObservacao: value => { obs = value; } });
      assert.equal(out, null);
      assert.equal(obs.chamada.estado, 'failed');
      assert.equal(obs.chamada.motivo, 'HTTP_500');
      assert.equal(obs.chamada.tokensEntrada, null);
      assert.equal(JSON.stringify(obs).includes('segredo'), false);
    });
});
