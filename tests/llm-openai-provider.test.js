'use strict';
require('./_setup');

/** O que muda por PROVEDOR no formato compatível: teto de saída, tempo limite e PDF. */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { withLlm, reply } = require('./_llm-harness');
const probe = require('../integrations/llm/probe.js');

const PDF = Buffer.from('%PDF-1.4\nsintético\n%%EOF');
const chat = (content = 'ok') => ({
  status: 200, body: { choices: [{ message: { content }, finish_reason: 'stop' }] },
});
const tooBig = {
  status: 400,
  body: { error: { type: 'invalid_request_error', param: 'max_tokens', message:
    'max_tokens is too large: 29000. This model supports at most 16384 completion tokens, whereas you provided 29000.' } },
};
const OPENAI = { apiKey: 'sk-ficticia', model: 'gpt-6.2-sol', fallbackModel: '', baseUrl: 'https://api.openai.com/v1' };
const DEEPSEEK = { apiKey: 'sk-ds', model: 'ds-chat', fallbackModel: '' };
const CUSTOM = { baseUrl: 'http://localhost:1/v1', model: 'm', apiKey: '', format: 'openai', timeoutSec: 120 };
const ALL = { openai: OPENAI, deepseek: DEEPSEEK, custom: CUSTOM };
const REQ = /** @type {const} */ ({ task: 'classify', system: 'Sistema', user: 'Dados' });
const EXTRACTION = '{"contrato":{},"prestacoes":[]}';

test('OpenAI: teto em max_completion_tokens, com folga para o raciocínio', async () => {
  const requestOptions = [];
  await withLlm({ llm: { provider: 'openai', ...ALL }, requestOptions, respond: () => chat() }, async (llm, sent) => {
    await llm.llmRequest(REQ);
    assert.equal(sent[0].max_completion_tokens, llm.MAX_OUTPUT_TOKENS + 25_000);
    assert.equal('max_tokens' in sent[0], false);
    for (const param of ['temperature', 'top_p', 'n', 'stop', 'reasoning_effort']) {
      assert.equal(param in sent[0], false, param);
    }
    assert.equal(requestOptions[0].timeoutMs, 120_000);
    assert.equal(requestOptions[0].noRetryTimeout, true);
  });
});

test('DeepSeek e Customizado: seguem com max_tokens e sem folga', async () => {
  for (const provider of ['deepseek', 'custom']) {
    await withLlm({ llm: { provider, ...ALL }, respond: () => chat() }, async (llm, sent) => {
      await llm.llmRequest(REQ);
      assert.equal(sent[0].max_tokens, llm.MAX_OUTPUT_TOKENS, provider);
      assert.equal('max_completion_tokens' in sent[0], false, provider);
    });
  }
});

test('OpenAI: modelo com teto menor que o pedido é chamado de novo com o teto dele', async () => {
  let n = 0;
  const respond = () => (++n === 1 ? tooBig : chat());
  await withLlm({ llm: { provider: 'openai', ...ALL }, respond }, async (llm, sent) => {
    const res = await llm.llmRequest(REQ);
    assert.equal(res.status, 200);
    assert.deepEqual(sent.map(b => b.max_completion_tokens), [29_000, 16_384]);
  });
});

test('teste de conexão da OpenAI: max_completion_tokens, respeitando o teto do modelo', async () => {
  const sent = [];
  const request = async (_url, _opts, body) => {
    if (!body) return { status: 200, body: { data: [] } };
    sent.push(body);
    return sent.length === 1 ? tooBig : chat('pong');
  };
  const cfg = { id: 'openai', ...OPENAI };
  const result = await probe.testConnection({ provider: 'openai', cfg }, { request });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal('max_tokens' in sent[0], false);
  assert.ok(sent[0].max_completion_tokens > 25_000);
  assert.equal(sent[1].max_completion_tokens, 16_384);
});

test('teste de conexão da OpenAI: usa o prazo do adaptador, que o raciocínio exige', async () => {
  const timeouts = [];
  const request = async (_url, opts, body) => {
    if (!body) return { status: 200, body: { data: [] } };
    timeouts.push(opts.timeoutMs);
    return chat('pong');
  };
  for (const provider of ['openai', 'deepseek']) {
    await probe.testConnection({ provider, cfg: { id: provider, ...OPENAI } }, { request });
  }
  assert.deepEqual(timeouts, [120_000, probe.PROBE_TIMEOUT_MS]);
});

const FILE_PART = {
  type: 'file',
  file: { filename: 'documento.pdf', file_data: `data:application/pdf;base64,${PDF.toString('base64')}` },
};

test('PDF na OpenAI: vai como parte file em base64, antes da instrução', async () => {
  await withLlm({ llm: { provider: 'openai', ...ALL }, respond: () => chat(EXTRACTION) }, async (llm, sent) => {
    assert.deepEqual(await llm.extractDebtStatement(PDF), { contrato: {}, prestacoes: [] });
    const [file, text] = sent[0].messages.at(-1).content;
    assert.deepEqual(file, FILE_PART);
    assert.equal(text.type, 'text');
    assert.equal(sent[0].max_completion_tokens, 12_000 + 25_000);
  });
});

test('PDF: DeepSeek e Customizado seguem indisponíveis, sem chamada', async () => {
  for (const provider of ['deepseek', 'custom']) {
    await withLlm({ llm: { provider, ...ALL }, respond: () => chat() }, async (llm, sent) => {
      await assert.rejects(llm.extractPayslip(PDF), (/** @type {any} */ e) =>
        e.message === `extração de PDF indisponível com o provider ${provider}`);
      assert.equal(sent.length, 0);
    });
  }
});

test('PDF: a reserva recebe o documento no formato DELA', async t => {
  t.mock.method(globalThis, 'setTimeout', fn => { fn(); return 0; });
  const cases = [['anthropic', 'openai', 'file'], ['openai', 'anthropic', 'document']];
  for (const [provider, backupProvider, type] of cases) {
    const respondUrl = url => {
      const primary = url.includes('anthropic.com') === (provider === 'anthropic');
      if (primary) return { status: 500, body: {} };
      return backupProvider === 'openai' ? chat(EXTRACTION) : reply(EXTRACTION);
    };
    await withLlm({ llm: { provider, backupProvider, openai: OPENAI }, respondUrl }, async (llm, sent) => {
      await llm.extractDebtStatement(PDF);
      assert.equal(sent.at(-1).messages.at(-1).content[0].type, type);
    });
  }
});

test('PDF: principal sem PDF e reserva OpenAI — a leitura segue pela reserva', async () => {
  const urls = [];
  const llm = { provider: 'deepseek', backupProvider: 'openai', ...ALL };
  await withLlm({ llm, urls, respond: () => chat(EXTRACTION) }, async api => {
    await api.extractDebtStatement(PDF);
    assert.deepEqual(urls, ['https://api.openai.com/v1/chat/completions']);
  });
});
