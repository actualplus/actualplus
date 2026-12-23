'use strict';
require('./_setup');

// Cache das sugestões de favorecido: a revisão de Transações chama o mesmo
// conjunto de candidatos a cada abertura; sem cache, cada GET vira uma ida ao
// LLM. A chave cobre os candidatos, a lista de favorecidos existente e o
// idioma; resposta incompleta (corte no teto, recusa) não é guardada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n.js');
const { withLlm, reply } = require('./_llm-harness.js');
const { baseParameters, writeParameters } = require('./_setup.js');

/** Troca o modelo (e/ou o de reserva) como a tela de Configuração faz:
 * reescreve o parameters.json e recarrega a config no processo vivo. */
function changeModels({ model, fallbackModel = '' }) {
  const llm = baseParameters().llm;
  writeParameters({ llm: { ...llm, anthropic: {
    ...llm.anthropic, apiKey: 'sk-teste', model, fallbackModel,
  } } });
}

const EN = createLocaleContext('en');

const GROUPS = [{ name: 'Casa', is_income: false, hidden: false, categories: [{ name: '🛒 Mercado' }] }];
const CANDIDATES = [
  { id: 'c1', account: 'Cartão', date: '2026-09-20', amount: -1000, notes: 'AMAZON' },
  { id: 'c2', account: 'Cartão', date: '2026-09-20', amount: -2500, notes: 'PADARIA' },
];
const ANSWER = JSON.stringify({ itens: [
  { n: 1, favorecido: 'Amazon', confianca: 'alta' },
  { n: 2, favorecido: 'Padaria', confianca: 'media' },
] });

function answerFor(candidates) {
  return JSON.stringify({ itens: candidates.map((_, i) => ({
    n: i + 1, favorecido: `Favorecido ${i + 1}`, confianca: 'alta',
  })) });
}

test('duas chamadas iguais usam uma única ida ao LLM', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(ANSWER) }, async (llm, sent) => {
    const first = await llm.suggestPayees(CANDIDATES);
    const second = await llm.suggestPayees(CANDIDATES.map(c => ({ ...c })));
    assert.deepEqual(second, first, 'a segunda chamada devolve as mesmas sugestões');
    assert.equal(sent.length, 1, 'a chave pelos candidatos reaproveita a resposta');
  });
});

test('candidato alterado invalida a chave e refaz a consulta', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(answerFor(CANDIDATES)) }, async (llm, sent) => {
    await llm.suggestPayees(CANDIDATES);
    const altered = [{ ...CANDIDATES[0], amount: -9999 }, CANDIDATES[1]];
    const result = await llm.suggestPayees(altered);
    assert.equal(sent.length, 2, 'o conteúdo relevante mudou, a resposta não vale mais');
    assert.equal(result[0].payeeName, 'Favorecido 1');
  });
});

test('chamadas simultâneas compartilham a mesma promessa em voo', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(ANSWER) }, async (llm, sent) => {
    const [first, second] = await Promise.all([
      llm.suggestPayees(CANDIDATES),
      llm.suggestPayees(CANDIDATES.map(c => ({ ...c }))),
    ]);
    assert.deepEqual(second, first);
    assert.equal(sent.length, 1, 'só uma consulta é disparada enquanto a primeira está em voo');
  });
});

test('resposta cortada no teto é devolvida mas não entra no cache', async () => {
  const partial = JSON.stringify({ itens: [{ n: 1, favorecido: 'Amazon', confianca: 'alta' }] });
  const responses = [reply(partial, { stop_reason: 'max_tokens' }), reply(ANSWER)];
  await withLlm({ categoryGroups: GROUPS, respond: () => responses.shift() }, async (llm, sent) => {
    const first = await llm.suggestPayees(CANDIDATES);
    assert.equal(first.length, 1, 'a sugestão parcial continua indo para o chamador');
    const second = await llm.suggestPayees(CANDIDATES);
    assert.equal(sent.length, 2, 'a resposta incompleta não foi guardada: consulta de novo');
    assert.equal(second.length, 2, 'a segunda consulta pode completar os lançamentos omitidos');
  });
});

test('resposta recusada pelo modelo não entra no cache', async () => {
  const partial = JSON.stringify({ itens: [{ n: 1, favorecido: 'Amazon', confianca: 'alta' }] });
  const responses = [reply(partial, { stop_reason: 'refusal' }), reply(ANSWER)];
  await withLlm({ categoryGroups: GROUPS, respond: () => responses.shift() }, async (llm, sent) => {
    await llm.suggestPayees(CANDIDATES);
    await llm.suggestPayees(CANDIDATES);
    assert.equal(sent.length, 2, 'recusa também é resposta incompleta');
  });
});

test('idioma diferente refaz a consulta: a chave inclui o locale', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(ANSWER) }, async (llm, sent) => {
    const first = await llm.suggestPayees(CANDIDATES);
    const second = await llm.suggestPayees(CANDIDATES, EN);
    assert.equal(sent.length, 2, 'o prompt e os cabeçalhos dependem do idioma');
    assert.deepEqual(second, first, 'mesmas sugestões, consulta feita de novo');
    await llm.suggestPayees(CANDIDATES, EN);
    assert.equal(sent.length, 2, 'a resposta em inglês fica guardada para o inglês');
  });
});

test('resultado null não entra no cache', async () => {
  const responses = [
    reply(JSON.stringify({ itens: [{ n: 1, favorecido: 'unknown', confianca: 'baixa' }] })),
    reply(ANSWER),
  ];
  await withLlm({ categoryGroups: GROUPS, respond: () => responses.shift() }, async (llm, sent) => {
    assert.equal(await llm.suggestPayees(CANDIDATES), null);
    const result = await llm.suggestPayees(CANDIDATES);
    assert.equal(sent.length, 2, 'a falha não foi guardada como resposta');
    assert.equal(result[0].payeeName, 'Amazon');
  });
});

test('modelo configurado diferente refaz a consulta: a chave inclui o modelo', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(ANSWER) }, async (llm, sent) => {
    await llm.suggestPayees(CANDIDATES);
    changeModels({ model: 'claude-sonnet-5' });
    await llm.suggestPayees(CANDIDATES);
    assert.equal(sent.length, 2, 'trocar o modelo em Configuração vale já na próxima revisão');
    assert.equal(sent[1].model, 'claude-sonnet-5', 'a consulta nova usa o modelo novo');
  });
});

test('modelo de reserva diferente refaz a consulta: a chave inclui o fallback', async () => {
  const opts = { categoryGroups: GROUPS, fallbackModel: 'claude-haiku-4-5', respond: () => reply(ANSWER) };
  await withLlm(opts, async (llm, sent) => {
    await llm.suggestPayees(CANDIDATES);
    changeModels({ model: 'claude-opus-5-5', fallbackModel: 'claude-sonnet-5' });
    await llm.suggestPayees(CANDIDATES);
    assert.equal(sent.length, 2, 'o fallback também pode responder pela revisão: trocá-lo invalida o cache');
  });
});

/** Um valor diferente do atual, sem lista de campos à mão. @param {any} value @param {string} field */
function alteredValue(value, field) {
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value + 1;
  return `${value ? `${value}#` : ''}${field}`;
}

test('qualquer campo da seção llm refaz a consulta: a chave cobre a config inteira', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(ANSWER) }, async (llm, sent) => {
    const config = require('../config/config.js');
    await llm.suggestPayees(CANDIDATES);
    assert.equal(sent.length, 1, 'a primeira consulta alimenta o cache');
    const original = { ...config.llm };
    // Percorre as chaves do objeto resolvido: campo novo em config.llm entra
    // sozinho no teste (e, se esquecido na chave, reprova aqui).
    for (const field of Object.keys(original)) {
      config.llm[field] = alteredValue(original[field], field);
      await llm.suggestPayees(CANDIDATES);
      assert.equal(sent.length, 2, `alterar llm.${field} em Configuração deve refazer a consulta`);
      config.llm[field] = original[field];
      sent.length = 1;
    }
  });
});

test('a chave não expõe a apiKey em texto e ignora a ordem das chaves', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(ANSWER) }, async llm => {
    const config = require('../config/config.js');
    const key = llm._payeeCacheKey(CANDIDATES, 'Amazon', 'pt-BR', config.llm);
    assert.equal(key.includes(config.llm.apiKey), false, 'o segredo fica só na impressão (hash)');
    assert.match(key, /[0-9a-f]{64}/, 'a impressão da config é um sha256');
    const reordered = Object.fromEntries(Object.entries(config.llm).reverse());
    assert.equal(llm._payeeCacheKey(CANDIDATES, 'Amazon', 'pt-BR', reordered), key,
      'a impressão não muda com a ordem das propriedades');
  });
});
