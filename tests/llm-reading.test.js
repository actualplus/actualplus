'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FACTS = 'Resultado:\n- Gasto da semana: R$ 1.324,00\n- +11% vs sem. anterior (+R$ 135,00).';

const { withLlm, reply } = require('./_llm-harness.js');

test('leitura com números dos fatos volta, com os tokens', async () => {
  await withLlm({ respond: () => reply('Semana de R$ 1.324,00, 11% acima da anterior.') }, async (llm, sent) => {
    const r = await llm.generateReading('weekly', FACTS);
    assert.deepEqual(r, { reading: 'Semana de R$ 1.324,00, 11% acima da anterior.', tokensIn: 900, tokensOut: 80 });
    assert.equal(sent.length, 1, 'uma chamada por envio');
    assert.match(JSON.stringify(sent[0]), /Gasto da semana/, 'os fatos vão na mensagem');
  });
});

test('número fora dos fatos descarta a leitura, mas conta os tokens gastos', async () => {
  await withLlm({ respond: () => reply('Semana de R$ 1.400,00.') }, async llm => {
    assert.deepEqual(await llm.generateReading('weekly', FACTS), { reading: null, tokensIn: 900, tokensOut: 80 });
  });
});

test('erro HTTP ou exceção devolvem null, nunca lançam', async () => {
  await withLlm({ respond: () => ({ status: 400, body: { error: 'x' } }) }, async llm => {
    assert.equal((await llm.generateReading('weekly', FACTS)).reading, null);
  });
  await withLlm({ respond: () => { throw new Error('rede caiu'); } }, async llm => {
    assert.deepEqual(await llm.generateReading('weekly', FACTS), { reading: null, tokensIn: 0, tokensOut: 0 });
  });
});

test('sem chave de API não chama o LLM', async () => {
  await withLlm({ respond: () => reply('x') }, async (llm, sent) => {
    require('../config/config.js').llm.apiKey = '';
    assert.equal((await llm.generateReading('weekly', FACTS)).reading, null);
    assert.equal(sent.length, 0);
  });
});

test('o prompt enviado leva as regras de domínio comuns, sem placeholder sobrando', async () => {
  await withLlm({ respond: () => reply('Semana tranquila.') }, async (llm, sent) => {
    await llm.generateReading('weekly', FACTS);
    const system = JSON.stringify(sent[0].system);
    assert.match(system, /Não sugira antecipar receitas/);
    assert.doesNotMatch(system, /\{\{\w+\}\}/);
  });
});

test('a leitura do mês usa o prompt próprio, com as mesmas regras comuns e a mesma checagem', async () => {
  await withLlm({ respond: () => reply('Mês de R$ 1.324,00 de gasto.') }, async (llm, sent) => {
    const r = await llm.generateReading('monthly', FACTS);
    assert.equal(r.reading, 'Mês de R$ 1.324,00 de gasto.');
    const system = JSON.stringify(sent[0].system);
    assert.match(system, /Leitura do mês/);
    assert.doesNotMatch(system, /Leitura da semana/);
    assert.match(system, /Não sugira antecipar receitas/);
    assert.doesNotMatch(system, /\{\{\w+\}\}/);
  });
  await withLlm({ respond: () => reply('Mês de R$ 9.999,00.') }, async llm => {
    assert.equal((await llm.generateReading('monthly', FACTS)).reading, null, 'mesma checagem de números');
  });
});

test('regras de domínio comuns às leituras: as que vieram do resumo do sync também', () => {
  const rules = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'regras-dominio.prompt'), 'utf8');
  for (const rule of ['Sem sermão filosófico', 'Não sugira antecipar receitas', 'não é tendência', '"Suficiente"',
    'não sugira aumentar aporte em Investimentos', 'Resgate de Investimentos',
    'A folga diária vai até o próximo salário',
    'Recomende uma ação só quando um fato da lista a sustentar']) {
    assert.ok(rules.includes(rule), `regra "${rule}" sumiu do arquivo comum`);
  }
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'prompts', 'summary.prompt')), false,
    'o resumo do sync saiu: o LLM não escreve para o Pushover');
});

test('a leitura anual usa o prompt do ano e rejeita valores que não vieram do resumo', async () => {
  const { annualReviewFixture } = require('./_annual-review-fixture.js');
  const { annualReadingFacts, generateAnnualReviewReading } = require('../email/annual-review.js');
  const annual = annualReviewFixture();
  const facts = annualReadingFacts(annual);
  const reading = facts.split('\n')[0];
  await withLlm({ respond: () => reply(reading) }, async (_llm, sent) => {
    assert.equal(await generateAnnualReviewReading(annual), reading);
    assert.match(JSON.stringify(sent[0].system), /Leitura do ano/);
    assert.doesNotMatch(JSON.stringify(sent[0].system), /\{\{\w+\}\}/);
  });
  await withLlm({ respond: () => reply('A receita foi R$ 12,34.') }, async () => {
    assert.equal(await generateAnnualReviewReading(annual), null);
  });
});
