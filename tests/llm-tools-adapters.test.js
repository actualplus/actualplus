'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const anthropic = require('../integrations/llm/anthropic.js');
const openai = require('../integrations/llm/openai.js');

const TOOLS = [{
  name: 'buscar',
  description: 'Busca lançamentos',
  inputSchema: { type: 'object', properties: { termo: { type: 'string' } }, required: ['termo'] },
}];
const MESSAGES = [
  { role: 'user', content: 'Quanto gastei no mercado?' },
  { role: 'assistant', text: 'Vou buscar.', toolCalls: [
    { id: 'c1', name: 'buscar', input: { termo: 'mercado' } },
    { id: 'c2', name: 'buscar', input: { termo: 'feira' } },
  ] },
  { role: 'tool', toolCallId: 'c1', content: '[{"valor":10}]' },
  { role: 'tool', toolCallId: 'c2', content: 'Erro: falhou', isError: true },
];
const ANTHROPIC_CFG = { apiKey: 'sk-a' };
const OPENAI_CFG = { apiKey: 'sk-o', baseUrl: 'https://api.openai.com/v1' };

// ─── Anthropic ───────────────────────────────────────────────────────────────

test('anthropic: ferramentas viram input_schema', () => {
  const { body } = anthropic.buildRequest('sys', 'oi', 'm', 100, { tools: TOOLS }, ANTHROPIC_CFG);
  assert.deepEqual(body.tools, [{
    name: 'buscar', description: 'Busca lançamentos', input_schema: TOOLS[0].inputSchema,
  }]);
});

test('anthropic: sem ferramentas, o corpo não leva tools', () => {
  const { body } = anthropic.buildRequest('sys', 'oi', 'm', 100, {}, ANTHROPIC_CFG);
  assert.equal('tools' in body, false);
});

test('anthropic: turnos viram tool_use e tool_result agrupados numa só mensagem de usuário', () => {
  const { body } = anthropic.buildRequest('sys', '', 'm', 100, { messages: MESSAGES }, ANTHROPIC_CFG);
  assert.deepEqual(body.messages, [
    { role: 'user', content: 'Quanto gastei no mercado?' },
    { role: 'assistant', content: [
      { type: 'text', text: 'Vou buscar.' },
      { type: 'tool_use', id: 'c1', name: 'buscar', input: { termo: 'mercado' } },
      { type: 'tool_use', id: 'c2', name: 'buscar', input: { termo: 'feira' } },
    ] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'c1', content: '[{"valor":10}]' },
      { type: 'tool_result', tool_use_id: 'c2', content: 'Erro: falhou', is_error: true },
    ] },
  ]);
});

test('anthropic: assistente sem texto não leva bloco de texto vazio', () => {
  const { body } = anthropic.buildRequest('s', '', 'm', 1, { messages: [
    { role: 'user', content: 'x' }, { role: 'assistant', toolCalls: [{ id: 'c', name: 'n', input: {} }] },
  ] }, ANTHROPIC_CFG);
  assert.equal(body.messages[1].content.length, 1);
});

test('anthropic: resposta com tool_use (formato real) vira toolCalls', () => {
  const parsed = anthropic.parseResponse({
    content: [
      { type: 'text', text: 'Vou buscar.' },
      { type: 'tool_use', id: 'toolu_01', name: 'buscar', input: { termo: 'mercado' } },
    ],
    stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 },
  });
  assert.equal(parsed.text, 'Vou buscar.');
  assert.deepEqual(parsed.toolCalls, [{ id: 'toolu_01', name: 'buscar', input: { termo: 'mercado' } }]);
  assert.equal(parsed.stopReason, 'tool_use');
  assert.equal(parsed.tokensIn, 10);
  assert.equal(parsed.tokensOut, 5);
});

test('anthropic: resposta sem ferramenta tem toolCalls vazio', () => {
  const parsed = anthropic.parseResponse({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
  assert.deepEqual(parsed.toolCalls, []);
});

// ─── OpenAI ──────────────────────────────────────────────────────────────────

test('openai: ferramentas viram function com parameters', () => {
  const { body } = openai.buildRequest('sys', 'oi', 'm', 100, { tools: TOOLS }, OPENAI_CFG);
  assert.deepEqual(body.tools, [{
    type: 'function',
    function: { name: 'buscar', description: 'Busca lançamentos', parameters: TOOLS[0].inputSchema },
  }]);
});

test('openai: sem ferramentas, o corpo não leva tools', () => {
  const { body } = openai.buildRequest('sys', 'oi', 'm', 100, {}, OPENAI_CFG);
  assert.equal('tools' in body, false);
});

test('openai: turnos viram tool_calls com argumentos em JSON e mensagens role tool', () => {
  const { body } = openai.buildRequest('sys', '', 'm', 100, { messages: MESSAGES }, OPENAI_CFG);
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Quanto gastei no mercado?' },
    { role: 'assistant', content: 'Vou buscar.', tool_calls: [
      { id: 'c1', type: 'function', function: { name: 'buscar', arguments: '{"termo":"mercado"}' } },
      { id: 'c2', type: 'function', function: { name: 'buscar', arguments: '{"termo":"feira"}' } },
    ] },
    { role: 'tool', tool_call_id: 'c1', content: '[{"valor":10}]' },
    { role: 'tool', tool_call_id: 'c2', content: 'Erro: falhou' },
  ]);
});

test('openai: assistente só com chamadas leva content null', () => {
  const { body } = openai.buildRequest(null, '', 'm', 1, { messages: [
    { role: 'user', content: 'x' }, { role: 'assistant', toolCalls: [{ id: 'c', name: 'n', input: {} }] },
  ] }, OPENAI_CFG);
  assert.equal(body.messages[1].content, null);
});

test('openai: resposta com tool_calls (formato real) vira toolCalls', () => {
  const parsed = openai.parseResponse({
    choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [
      { id: 'call_1', type: 'function', function: { name: 'buscar', arguments: '{"termo":"mercado"}' } },
    ] } }],
    usage: { prompt_tokens: 12, completion_tokens: 7 },
  });
  assert.equal(parsed.text, null);
  assert.deepEqual(parsed.toolCalls, [{ id: 'call_1', name: 'buscar', input: { termo: 'mercado' } }]);
  assert.equal(parsed.stopReason, 'tool_use');
  assert.equal(parsed.tokensIn, 12);
  assert.equal(parsed.tokensOut, 7);
});

test('openai: argumentos que não são JSON viram input null (o laço devolve erro ao modelo)', () => {
  const parsed = openai.parseResponse({
    choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [
      { id: 'c', type: 'function', function: { name: 'buscar', arguments: '{termo' } },
    ] } }],
  });
  assert.deepEqual(parsed.toolCalls, [{ id: 'c', name: 'buscar', input: null }]);
});

test('openai: resposta sem ferramenta tem toolCalls vazio', () => {
  const parsed = openai.parseResponse({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
  assert.deepEqual(parsed.toolCalls, []);
});
