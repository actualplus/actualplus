'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { buildRequest, parseResponse, retryableStatus, getRetryDelays } = require('../integrations/llm/openai.js');

test('buildRequest: basic structure', () => {
  const result = buildRequest('You are helpful', 'Hello', 'gpt-4o-mini', 600, {}, { apiKey: 'sk-x', baseUrl: 'https://api.openai.com/v1/' });
  assert.equal(result.url, 'https://api.openai.com/v1/chat/completions');
  assert.ok(result.headers['Authorization']);
  assert.ok(result.headers['Authorization'].startsWith('Bearer '));
  assert.equal(result.body.model, 'gpt-4o-mini');
  assert.equal(result.body.max_tokens, 600);
  assert.equal(result.body.messages.length, 2);
  assert.equal(result.body.messages[0].role, 'system');
  assert.equal(result.body.messages[0].content, 'You are helpful');
  assert.equal(result.body.messages[1].role, 'user');
  assert.equal(result.body.messages[1].content, 'Hello');
});

test('buildRequest: no system prompt', () => {
  const result = buildRequest(null, 'Hello', 'gpt-4o-mini', 600);
  assert.equal(result.body.messages.length, 1);
  assert.equal(result.body.messages[0].role, 'user');
  assert.equal(result.body.messages[0].content, 'Hello');
});

test('buildRequest: empty system prompt', () => {
  const result = buildRequest('', 'Hello', 'gpt-4o-mini', 600);
  assert.equal(result.body.messages.length, 1);
  assert.equal(result.body.messages[0].role, 'user');
});

test('parseResponse: extracts text and token counts', () => {
  const body = {
    choices: [{ message: { content: 'Hello there' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
  const result = parseResponse(body);
  assert.equal(result.text, 'Hello there');
  assert.equal(result.tokensIn, 10);
  assert.equal(result.tokensOut, 5);
});

test('parseResponse: handles null content', () => {
  const body = {
    choices: [{ message: { content: null } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
  const result = parseResponse(body);
  assert.equal(result.text, null);
  assert.equal(result.tokensIn, 10);
  assert.equal(result.tokensOut, 5);
});

test('parseResponse: handles missing usage', () => {
  const body = { choices: [{ message: { content: 'text' } }] };
  const result = parseResponse(body);
  assert.equal(result.text, 'text');
  assert.equal(result.tokensIn, 0);
  assert.equal(result.tokensOut, 0);
});

test('parseResponse: handles empty choices', () => {
  const body = { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } };
  const result = parseResponse(body);
  assert.equal(result.text, null);
});

test('retryableStatus: 429 is retryable', () => {
  assert.ok(retryableStatus(429));
});

test('retryableStatus: 500 is retryable', () => {
  assert.ok(retryableStatus(500));
});

test('retryableStatus: 503 is retryable', () => {
  assert.ok(retryableStatus(503));
});

test('retryableStatus: 200 is not retryable', () => {
  assert.equal(retryableStatus(200), false);
});

test('retryableStatus: 400 is not retryable', () => {
  assert.equal(retryableStatus(400), false);
});

test('getRetryDelays: 429 returns [10s, 30s]', () => {
  const delays = getRetryDelays(429);
  assert.deepStrictEqual(delays, [10000, 30000]);
});

test('getRetryDelays: 500 returns [2s, 5s]', () => {
  const delays = getRetryDelays(500);
  assert.deepStrictEqual(delays, [2000, 5000]);
});

test('getRetryDelays: unknown returns default', () => {
  const delays = getRetryDelays(999);
  assert.deepStrictEqual(delays, [2000, 5000]);
});

test('buildRequest: pedido de JSON vira response_format json_object; sem pedido, não vai', () => {
  assert.deepEqual(buildRequest('S', 'U', 'gpt-5', 4000, { json: true }).body.response_format, { type: 'json_object' });
  assert.equal(buildRequest('S', 'U', 'gpt-5', 4000).body.response_format, undefined);
});

test('parseResponse: finish_reason vira o mesmo vocabulário do adaptador Anthropic', () => {
  const r = reason => parseResponse({ choices: [{ message: { content: 'x' }, finish_reason: reason }] }).stopReason;
  assert.deepEqual([r('stop'), r('length'), r('content_filter'), r(undefined)], ['end_turn', 'max_tokens', 'refusal', null]);
});
