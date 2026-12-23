'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { instantBackoff } = require('./_timers.js');
const { withLlm, reply, CAPS_EFFORT, CAPS_NO_EFFORT } = require('./_llm-harness.js');

const GROUPS = [
  { name: 'Casa', is_income: false, hidden: false, categories: [{ name: '🛒 Mercado' }, { name: '⛽ Combustível' }] },
  { name: 'Salário', is_income: true, hidden: false, categories: [{ name: '💼 Salário' }] },
];
/** @param {number} n */
const uncat = n => Array.from({ length: n }, (_, i) => ({
  id: `t${i + 1}`, account: 'Conta', date: '2026-09-20', amount: -1000 - i, notes: `LOJA ${i + 1}`, payee: '',
}));
const itens = (...pares) => JSON.stringify({ itens: pares.map(([n, categoria]) => ({ n, categoria, confianca: 'alta' })) });

// ─── Corpo da requisição pela capacidade do modelo ───────────────────────────

test('modelo com esforço (Opus 5.5): sem thinking, esforço baixo, saída estruturada com a lista fechada e nula', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    await llm.suggestCategories(uncat(1));
    const body = sent[0];
    assert.equal(body.model, 'claude-opus-5-5');
    assert.equal(body.thinking, undefined, 'raciocínio fica a critério do modelo');
    assert.equal(body.max_tokens, llm.MAX_OUTPUT_TOKENS);
    assert.equal(llm.MAX_OUTPUT_TOKENS, 4000);
    assert.equal(body.output_config.effort, 'low');
    assert.equal(body.output_config.format.type, 'json_schema');
    const categoria = body.output_config.format.schema.properties.itens.items.properties.categoria;
    assert.deepEqual(categoria.anyOf, [
      { type: 'string', enum: ['🛒 Mercado', '⛽ Combustível', '💼 Salário'] },
      { type: 'null' },
    ], 'despesa e receita visíveis; null é "sem sugestão"');
  });
});

const XFERS = [...GROUPS, { name: '🔄 Xfers', is_income: false, hidden: false,
  categories: [{ name: '⚠️ Transferência' }, { name: 'Investimentos' }, { name: 'Economias' }] }];

test('classificação: categoria de transferência do grupo técnico sai; Reserva e Investimentos entram com o significado', async () => {
  await withLlm({ categoryGroups: XFERS, respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    await llm.suggestCategories(uncat(1));
    const { system, output_config: out } = sent[0];
    const enumerados = out.format.schema.properties.itens.items.properties.categoria.anyOf[0].enum;
    assert.ok(!enumerados.includes('⚠️ Transferência'), 'transferência é vínculo no Actual, não sugestão');
    assert.ok(enumerados.includes('Investimentos') && enumerados.includes('Economias'));
    const texto = system.map((/** @type {any} */ b) => b.text).join('');
    assert.match(texto, /- Economias: aplicação da reserva de emergência — CDB, Tesouro Direto\./);
    assert.match(texto, /- Investimentos: investimento de crescimento — compra e venda de ações\./);
    assert.match(texto, /Movimento entre contas do próprio titular .* é null/);
    assert.match(texto, /Categorias de receita \(só para valor positivo\):\nSalário: 💼 Salário/);
  });
});

test('classificação: mensagem com cabeçalho de colunas', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    await llm.suggestCategories(uncat(2));
    const linhas = sent[0].messages[0].content.split('\n');
    assert.equal(linhas[0], 'n | conta | data | valor | descrição');
    assert.match(linhas[1], /^1 \| Conta \| 2026-09-20 \| -R\$ 10,00 \| LOJA 1$/);
  });
});

test('classificação: null e receita em débito não viram sugestão; receita em crédito vira', async () => {
  const txns = [...uncat(2), { id: 't3', account: 'Conta', date: '2026-09-20', amount: 500000, notes: 'SALARIO', payee: '' }];
  const resposta = JSON.stringify({ itens: [
    { n: 1, categoria: null, confianca: 'baixa' },
    { n: 2, categoria: '💼 Salário', confianca: 'alta' },
    { n: 3, categoria: '💼 Salário', confianca: 'alta' },
  ] });
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(resposta) }, async llm => {
    const r = await llm.suggestCategories(txns);
    assert.deepEqual(r.map((/** @type {any} */ s) => [s.id, s.categoryName]), [['t3', '💼 Salário']]);
  });
});

test('leitura de e-mail pede esforço médio e texto livre (sem esquema)', async () => {
  await withLlm({ respond: () => reply('Semana tranquila.') }, async (llm, sent) => {
    await llm.generateReading('weekly', 'Resultado:\n- nada');
    assert.equal(sent[0].output_config.effort, 'medium');
    assert.equal(sent[0].output_config.format, undefined);
    assert.equal(sent[0].thinking, undefined);
  });
});

test('modelo sem esforço (Haiku 4.5): sem thinking e sem effort; saída estruturada continua', async () => {
  await withLlm({
    model: 'claude-haiku-4-5-20251001', caps: { 'claude-haiku-4-5-20251001': CAPS_NO_EFFORT },
    categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])),
  }, async (llm, sent) => {
    await llm.suggestCategories(uncat(1));
    assert.equal(sent[0].thinking, undefined);
    assert.equal(sent[0].output_config.effort, undefined);
    assert.equal(sent[0].output_config.format.type, 'json_schema');
  });
});

test('capacidade desconhecida (API de modelos fora): sem thinking e sem esforço — o modelo decide', async () => {
  await withLlm({ caps: {}, respond: () => reply('Semana tranquila.') }, async (llm, sent) => {
    await llm.generateReading('weekly', 'Resultado:\n- nada');
    assert.equal(sent[0].thinking, undefined);
    assert.equal(sent[0].output_config, undefined);
  });
});

test('sem esforço e sem esquema, o corpo não leva output_config vazio', async () => {
  await withLlm({
    model: 'claude-haiku-4-5-20251001', caps: { 'claude-haiku-4-5-20251001': CAPS_NO_EFFORT },
    respond: () => reply('Semana tranquila.'),
  }, async (llm, sent) => {
    await llm.generateReading('weekly', 'Resultado:\n- nada');
    assert.equal('output_config' in sent[0] && sent[0].output_config !== undefined, false);
  });
});

// ─── Resposta incompleta nunca passa calada ──────────────────────────────────

test('categorias: resposta cortada no teto devolve o que veio e avisa quantas faltaram', async () => {
  const warns = [];
  await withLlm({
    categoryGroups: GROUPS, warns,
    respond: () => reply(itens([1, '🛒 Mercado'], [2, '⛽ Combustível']), { stop_reason: 'max_tokens' }),
  }, async llm => {
    const r = await llm.suggestCategories(uncat(15));
    assert.equal(r.length, 2);
    assert.ok(warns.some(w => /cortada no limite de 4000 tokens/.test(w)), warns.join('\n'));
    assert.ok(warns.some(w => /13 de 15 ficaram sem resposta/.test(w)), warns.join('\n'));
  });
});

test('categorias: categoria fora do orçamento é descartada mesmo se a API deixar passar', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, 'Inventada'], [2, '🛒 Mercado'])) },
    async llm => {
      const r = await llm.suggestCategories(uncat(2));
      assert.deepEqual(r.map(i => [i.id, i.categoryName]), [['t2', '🛒 Mercado']]);
    });
});

test('leitura cortada ou recusada é descartada, com aviso', async () => {
  const warns = [];
  await withLlm({ warns, respond: () => reply('Semana de R$ 1.324,00 e', { stop_reason: 'max_tokens' }) },
    async llm => {
      const facts = 'Resultado:\n- Gasto da semana: R$ 1.324,00';
      assert.equal((await llm.generateReading('weekly', facts)).reading, null, 'texto cortado passaria na checagem');
    });
  await withLlm({
    warns, respond: () => reply('', { stop_reason: 'refusal', stop_details: { category: 'cyber' } }),
  }, async llm => {
    assert.equal((await llm.generateReading('weekly', 'x')).reading, null);
  });
  assert.ok(warns.some(w => /cortada no limite/.test(w)));
  assert.ok(warns.some(w => /recusou \(cyber\)/.test(w)));
});

test('as capacidades do modelo ficam em cache: uma consulta para várias chamadas', async () => {
  let consultas = 0;
  const caps = new Proxy({ 'claude-opus-5-5': CAPS_EFFORT }, {
    get(target, key) { if (key === 'claude-opus-5-5') consultas += 1; return target[/** @type {string} */ (key)]; },
  });
  await withLlm({ caps, respond: () => reply('Semana tranquila.') }, async llm => {
    await llm.generateReading('weekly', 'x');
    await llm.generateReading('monthly', 'x');
    assert.equal(consultas, 1);
  });
});

// ─── Cache de sugestões por transação ────────────────────────────────────────

test('sugestão guardada: a mesma transação não volta ao LLM; texto novo volta', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    const [t1] = uncat(1);
    assert.equal((await llm.suggestCategories([t1]))[0].categoryName, '🛒 Mercado');
    assert.equal((await llm.suggestCategories([t1]))[0].categoryName, '🛒 Mercado', 'responde do cache');
    assert.equal(sent.length, 1);
    await llm.suggestCategories([{ ...t1, notes: 'OUTRA LOJA' }]);
    assert.equal(sent.length, 2, 'descrição mudou: pergunta de novo');
  });
});

test('sugestão guardada: "sem sugestão" também fica guardado; só a transação nova vai ao LLM', async () => {
  const respostas = [
    JSON.stringify({ itens: [{ n: 1, categoria: null, confianca: 'baixa' }] }),
    itens([1, '⛽ Combustível']),
  ];
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(/** @type {string} */ (respostas.shift())) }, async (llm, sent) => {
    const [t1, t2] = uncat(2);
    assert.equal(await llm.suggestCategories([t1]), null);
    const r = await llm.suggestCategories([t1, t2]);
    assert.deepEqual(r.map((/** @type {any} */ s) => [s.id, s.categoryName]), [['t2', '⛽ Combustível']]);
    assert.equal(sent.length, 2);
    assert.match(sent[1].messages[0].content, /LOJA 2/);
    assert.doesNotMatch(sent[1].messages[0].content, /LOJA 1/, 'a já respondida não é reenviada');
  });
});

test('sugestão guardada: falha da API não grava nada', async t => {
  // 529 retenta após 10s e 30s reais; o que se testa é o cache, não a espera.
  instantBackoff(t);
  let status = 529;
  await withLlm({ categoryGroups: GROUPS, respond: () => (status === 200 ? reply(itens([1, '🛒 Mercado'])) : { status, body: {} }) }, async (llm, sent) => {
    assert.equal(await llm.suggestCategories(uncat(1)), null);
    status = 200;
    const antes = sent.length;
    assert.equal((await llm.suggestCategories(uncat(1)))[0].categoryName, '🛒 Mercado');
    assert.equal(sent.length, antes + 1, 'depois da falha a transação ainda é perguntada');
  });
});
