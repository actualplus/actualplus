'use strict';
require('./_setup');

/** O motivo da falha HTTP vai ao log sem chave, conteúdo enviado nem texto do PDF. */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { withLlm } = require('./_llm-harness');

// Montada aos pedaços: o detector de segredos não distingue chave fictícia de real.
const KEY = ['sk', 'proj', ['FICTICIA', '12345', '67890', 'abcd', 'WXYZ'].join('')].join('-');
const openai = { apiKey: KEY, model: 'gpt-6.2-sol', fallbackModel: '', baseUrl: 'https://api.openai.com/v1' };
const failure = (message, status = 400, extra = {}) => ({
  status, body: { error: { type: 'invalid_request_error', message, ...extra } },
});

/** Roda uma chamada que falha e devolve os avisos. */
async function warnsFor(response, req = {}) {
  const warns = [];
  await withLlm({ llm: { provider: 'openai', openai }, warns, respond: () => response }, async llm => {
    await llm.llmRequest({ task: 'classify', system: 'Sistema', user: 'Dados', ...req });
  });
  return warns.join('\n');
}

test('log: motivo, código e parâmetro devolvidos pelo provedor', async () => {
  const log = await warnsFor(failure("Unsupported parameter: 'max_tokens' is not supported.", 400,
    { code: 'unsupported_parameter', param: 'max_tokens' }));
  assert.match(log, /openai \(gpt-6\.2-sol\) respondeu HTTP 400: invalid_request_error unsupported_parameter max_tokens: Unsupported parameter: 'max_tokens' is not supported\./);
});

test('log: chave inteira, mascarada ou em pedaços nunca aparece', async () => {
  for (const shown of [KEY, 'sk-proj-********WXYZ', 'FICTICIA1234', `Bearer ${KEY}`]) {
    const log = await warnsFor(failure(`Problem with credential ${shown} here`));
    assert.match(log, /Problem with credential/);
    assert.doesNotMatch(log, /FICTICIA|WXYZ/, shown);
  }
});

test('log: em 401 só tipo e código, sem a mensagem que cita a chave', async () => {
  const log = await warnsFor(failure('Incorrect API key provided, ending in WXYZ.', 401, { code: 'invalid_api_key' }));
  assert.match(log, /HTTP 401: invalid_request_error invalid_api_key$/m);
  assert.doesNotMatch(log, /WXYZ/);
});

test('log: conteúdo enviado e ecoado pelo provedor é omitido', async () => {
  const user = '1 | Conta Fictícia | 2026-01-02 | -123,45 | Padaria Imaginária';
  const log = await warnsFor(failure(`Invalid value: "Conta Fictícia". Got ${user}`), { user });
  assert.match(log, /Invalid value/);
  assert.doesNotMatch(log, /Fictícia|Imaginária|123,45/);
});

test('log: em leitura de PDF, a mensagem é cortada antes de qualquer trecho citado', async () => {
  const log = await warnsFor(failure('Invalid file data: Titular Imaginário contrato 000111'),
    { task: 'extract', pdf: true });
  assert.match(log, /HTTP 400: invalid_request_error: Invalid file data$/m);
  assert.doesNotMatch(log, /Imaginário|000111/);
});

test('log: corpo em texto e motivo longo são truncados numa linha', async () => {
  const log = await warnsFor({ status: 400, body: `invalid\n${'value not '.repeat(500)}` });
  assert.match(log, /HTTP 400: invalid value not/);
  assert.ok(log.length < 500, String(log.length));
});

test('leituras de e-mail: o corpo cru da resposta não vai ao log', async () => {
  const warns = [];
  const respond = () => failure(`bad key ${KEY}`);
  await withLlm({ llm: { provider: 'openai', openai }, warns, respond }, async llm => {
    assert.equal((await llm.generateReading('weekly', 'fato: 1')).reading, null);
  });
  assert.doesNotMatch(warns.join('\n'), /FICTICIA|WXYZ/);
});

test('extração: o detalhe da falha já vem sem a chave', async () => {
  await withLlm({ llm: { provider: 'openai', openai }, respond: () => failure(`model off ${KEY}`) }, async llm => {
    await assert.rejects(llm.extractPayslip(Buffer.from('%PDF')), (/** @type {any} */ e) =>
      e.status === 400 && e.detail.includes('model off') && !e.detail.includes('FICTICIA'));
  });
});

// Curtos, sem aspas e repetidos do pedido: nenhum deles tem tamanho para ser pego por comparação.
const SHORT_VALUES = 'Account: 12345678901; amount: 123.45; date: 2026-01-02; payee: Zé Lima';

test('log: valor curto, sem aspas, ecoado do pedido não aparece', async () => {
  const echoes = [
    'Invalid account 12345678901 in input', 'Invalid amount 123.45 in input',
    'Invalid date 2026-01-02 in input', 'Invalid payee Zé Lima in input',
    'Invalid payee ZE LIMA in input', 'Invalid amount R$123,45 (date 02/01/2026)',
  ];
  for (const echo of echoes) {
    const log = await warnsFor(failure(echo), { user: SHORT_VALUES });
    assert.match(log, /HTTP 400: invalid_request_error: Invalid/, echo);
    assert.doesNotMatch(log.split('HTTP 400')[1], /\d|z[eé]\b|lima/i, echo);
  }
});

test('log: palavra comum que também é valor do pedido é omitida', async () => {
  const log = await warnsFor(failure('Invalid payee Model in input'), { user: 'payee: Model' });
  assert.doesNotMatch(log, /model in/i);
});

test('log: valor no tipo, no código ou no parâmetro do erro não aparece', async () => {
  const log = await warnsFor(failure('Invalid input', 400, { code: '12345678901', param: 'lima' }),
    { user: SHORT_VALUES });
  assert.match(log, /HTTP 400: invalid_request_error: Invalid input$/m);
});

test('log: o nome do parâmetro recusado continua legível', async () => {
  const message = "Unsupported parameter: 'max_tokens' is not supported with this model. "
    + "Use 'max_completion_tokens' instead.";
  const log = await warnsFor(failure(message, 400, { code: 'unsupported_parameter', param: 'max_tokens' }),
    { system: 'Use this model. The parameter max_tokens is not supported.', user: SHORT_VALUES });
  assert.match(log, /unsupported_parameter max_tokens: /);
  assert.match(log, /'max_tokens' is not .*'max_completion_tokens'/);
});
