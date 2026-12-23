'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { buildRequest, parseResponse } = require('../integrations/llm/anthropic.js');

test('buildRequest não envia thinking: o raciocínio se regula por output_config.effort', () => {
  const result = buildRequest('Sistema', 'Dados', 'claude-opus-5-5', 4000, { effort: 'low' });
  assert.equal('thinking' in result.body, false);
});

test('parseResponse ignora thinking e concatena blocos textuais', () => {
  const result = parseResponse({
    content: [
      { type: 'thinking', thinking: 'interno' },
      { type: 'text', text: 'Parte 1' },
      { type: 'text', text: 'Parte 2' },
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 20 },
  });

  assert.equal(result.text, 'Parte 1\nParte 2');
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.tokensIn, 10);
  assert.equal(result.tokensOut, 20);
});

test('parseResponse: tokensIn soma a entrada fora e dentro do cache', () => {
  const result = parseResponse({
    content: [{ type: 'text', text: 'ok' }],
    usage: { input_tokens: 40, cache_creation_input_tokens: 900, cache_read_input_tokens: 0, output_tokens: 5 },
  });
  assert.equal(result.tokensIn, 940);
});

test('parseResponse sem bloco text retorna null e preserva max_tokens', () => {
  const result = parseResponse({
    content: [{ type: 'thinking', thinking: 'interno' }],
    stop_reason: 'max_tokens',
  });

  assert.equal(result.text, null);
  assert.equal(result.stopReason, 'max_tokens');
});

test('buildRequest: esforço e esquema vão juntos em output_config; sem nenhum, output_config não vai', () => {
  const schema = { type: 'object', properties: {}, additionalProperties: false };
  const com = buildRequest('S', 'U', 'claude-opus-5-5', 4000, { effort: 'low', format: schema });
  assert.deepEqual(com.body.output_config, { effort: 'low', format: { type: 'json_schema', schema } });
  assert.deepEqual(buildRequest('S', 'U', 'm', 4000, { effort: 'medium' }).body.output_config, { effort: 'medium' });
  assert.equal(buildRequest('S', 'U', 'm', 4000, {}).body.output_config, undefined);
});

test('parseResponse: recusa traz a categoria do classificador', () => {
  const r = parseResponse({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'bio' } });
  assert.deepEqual([r.stopReason, r.refusalCategory, r.text], ['refusal', 'bio', null]);
  assert.equal(parseResponse({ content: [], stop_reason: 'end_turn' }).refusalCategory, null);
});
