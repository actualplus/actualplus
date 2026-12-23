'use strict';
const { baseParameters, writeParameters } = require('./_setup');

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

/**
 * Carrega integrations/llm/models.js com o `request` HTTP trocado.
 * @param {(url: string, opts: any) => any} respond
 * @param {(models: any, calls: Array<{url: string, opts: any}>) => Promise<void>} fn
 */
async function withModels(respond, fn) {
  const paths = { utils: require.resolve('../lib/utils.js'), models: require.resolve('../integrations/llm/models.js') };
  const cached = new Map(Object.values(paths).map(p => [p, require.cache[p]]));
  const utils = require('../lib/utils.js');
  /** @type {Array<{url: string, opts: any}>} */
  const calls = [];
  require.cache[paths.utils] = /** @type {any} */ ({
    id: paths.utils, filename: paths.utils, loaded: true, children: [], paths: [],
    exports: { ...utils, request: async (url, opts) => { calls.push({ url, opts }); return respond(url, opts); } },
  });
  delete require.cache[paths.models];
  try {
    await fn(require('../integrations/llm/models.js'), calls);
  } finally {
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

/** @param {{anthropic?: string, openai?: string, baseUrl?: string}} keys */
function withKeys(keys) {
  const llm = baseParameters().llm;
  writeParameters({
    llm: {
      ...llm,
      anthropic: { ...llm.anthropic, apiKey: keys.anthropic || '' },
      openai: { ...llm.openai, apiKey: keys.openai || '', baseUrl: keys.baseUrl || llm.openai.baseUrl },
    },
  });
}

afterEach(() => writeParameters());

test('Anthropic: percorre as páginas e devolve id + nome, na ordem da API', async () => {
  withKeys({ anthropic: 'sk-ant-salva' });
  const pages = [
    { data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }], has_more: true, last_id: 'claude-opus-5-5' },
    { data: [{ id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' }], has_more: false, last_id: 'claude-sonnet-5' },
  ];
  await withModels(() => ({ status: 200, body: pages.shift() }), async (models, calls) => {
    const r = await models.listModels('anthropic');
    assert.deepEqual(r, { available: true, models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
    ] });
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /after_id=claude-opus-5-5/);
    assert.equal(calls[0].opts.headers['x-api-key'], 'sk-ant-salva', 'usa a chave salva do provedor');
  });
});

test('OpenAI: filtra o que não é chat, ordena do mais novo e usa o baseUrl salvo', async () => {
  withKeys({ openai: 'sk-oa', baseUrl: 'https://api.deepseek.com/' });
  const data = [
    { id: 'gpt-4o-mini', created: 100 }, { id: 'gpt-5', created: 300 },
    { id: 'text-embedding-3-large', created: 400 }, { id: 'whisper-1', created: 50 },
    { id: 'tts-1', created: 60 }, { id: 'dall-e-3', created: 70 }, { id: 'omni-moderation-latest', created: 80 },
    { id: 'gpt-4o-realtime-preview', created: 90 }, { id: 'gpt-image-1', created: 95 },
  ];
  await withModels(() => ({ status: 200, body: { data } }), async (models, calls) => {
    const r = await models.listModels('openai');
    assert.deepEqual(r.models.map(m => m.id), ['gpt-5', 'gpt-4o-mini']);
    assert.equal(calls[0].url, 'https://api.deepseek.com/models', 'sem barra dupla');
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-oa');
  });
});

test('sem chave salva não chama a API e diz o que fazer', async () => {
  withKeys({});
  await withModels(() => { throw new Error('não deveria chamar'); }, async (models, calls) => {
    const r = await models.listModels('anthropic');
    assert.equal(r.available, false);
    assert.match(r.error, /Salve a chave de API/);
    assert.equal(calls.length, 0);
  });
});

test('HTTP de erro e exceção viram available:false com o motivo, sem lançar', async () => {
  withKeys({ anthropic: 'sk-ant-errada' });
  await withModels(() => ({ status: 401, body: { error: { message: 'invalid x-api-key' } } }), async models => {
    const r = await models.listModels('anthropic');
    assert.deepEqual(r, { available: false, models: [], error: 'Anthropic respondeu HTTP 401: invalid x-api-key' });
  });
  await withModels(() => { throw Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }); }, async models => {
    const r = await models.listModels('anthropic');
    assert.equal(r.available, false);
    assert.match(r.error, /EAI_AGAIN/);
  });
});

test('cache de 10 min por provedor e chave; erro não fica no cache', async () => {
  withKeys({ anthropic: 'sk-a' });
  let fail = true;
  const respond = () => (fail ? { status: 500, body: {} }
    : { status: 200, body: { data: [{ id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' }], has_more: false } });
  await withModels(respond, async (models, calls) => {
    assert.equal((await models.listModels('anthropic', { now: 0 })).available, false);
    fail = false;
    assert.equal((await models.listModels('anthropic', { now: 1000 })).available, true, 'erro não foi cacheado');
    await models.listModels('anthropic', { now: 5 * 60 * 1000 });
    assert.equal(calls.length, 2, 'dentro de 10 min não consulta de novo');
    await models.listModels('anthropic', { now: 11 * 60 * 1000 });
    assert.equal(calls.length, 3, 'passados 10 min consulta de novo');
    withKeys({ anthropic: 'sk-b' });
    await models.listModels('anthropic', { now: 11 * 60 * 1000 + 1 });
    assert.equal(calls.length, 4, 'chave nova não reaproveita a lista da antiga');
  });
});

test('model listing failures use independent locale contexts; successful cache preserves provider labels and IDs', async () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const en = createLocaleContext('en'), pt = createLocaleContext('pt-BR');
  withKeys({});
  await withModels(() => { throw new Error('unexpected request'); }, async (models, calls) => {
    for (const context of [en, pt]) {
      const result = await models.listModels('anthropic', { context });
      assert.equal(result.code, 'saveKey');
      assert.equal(result.error, context.t('config:models.saveKey'));
    }
    assert.equal(calls.length, 0);
  });
  withKeys({ anthropic: 'synthetic-key' });
  for (const detail of ['', 'provider <detail> {{config:actions.save}}']) {
    await withModels(() => ({ status: 401, body: { error: { message: detail } } }), async (models, calls) => {
      const results = await Promise.all([en, pt].map(context => models.listModels('anthropic', { context })));
      assert.deepEqual(results[0].params, results[1].params);
      assert.notEqual(results[0].error, results[1].error);
      assert.equal(results[0].code, detail ? 'httpFailureDetail' : 'httpFailure');
      if (detail) assert.ok(results.every(result => result.error.includes(detail)));
      assert.equal(calls.length, 2, 'a failure does not reuse another operation’s localized result');
    });
  }
  await withModels(() => { throw new Error('synthetic EAI_AGAIN'); }, async models => {
    const result = await models.listModels('anthropic', { context: en });
    assert.equal(result.code, 'requestFailure');
    assert.match(result.error, /Technical detail: synthetic EAI_AGAIN/);
  });
  await withModels(() => ({ status: 200, body: { data: [{ id: 'model-original', display_name: 'Nome original' }] } }), async (models, calls) => {
    const english = await models.listModels('anthropic', { now: 1, context: en });
    const portuguese = await models.listModels('anthropic', { now: 2, context: pt });
    assert.deepEqual(english, portuguese);
    assert.deepEqual(english.models, [{ id: 'model-original', label: 'Nome original' }]);
    assert.equal(calls.length, 1, 'successful neutral data can be shared between locales');
  });
});

// ─── DeepSeek e Customizado ──────────────────────────────────────────────────

/** @param {Record<string, any>} patch parte de `llm` a mesclar */
function withLlmParams(patch) {
  const llm = baseParameters().llm;
  writeParameters({ llm: { ...llm, ...patch } });
}

test('DeepSeek: lista de GET /models na URL oficial fixa, com a chave salva', async () => {
  withLlmParams({ deepseek: { apiKey: 'sk-ds', model: '', fallbackModel: '' } });
  await withModels(() => ({ status: 200, body: { data: [{ id: 'ds-chat' }, { id: 'ds-reason' }] } }), async (models, calls) => {
    const r = await models.listModels('deepseek');
    assert.equal(r.available, true);
    assert.deepEqual(r.models.map(m => m.id).sort(), ['ds-chat', 'ds-reason']);
    assert.equal(calls[0].url, 'https://api.deepseek.com/models');
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-ds');
  });
});

test('listagem interativa não retenta e tem prazo absoluto', async () => {
  withLlmParams({ deepseek: { apiKey: 'sk-ds', model: '', fallbackModel: '' } });
  const antes = Date.now();
  await withModels(() => ({ status: 200, body: { data: [{ id: 'ds-chat' }] } }), async (models, calls) => {
    await models.listModels('deepseek');
    const depois = Date.now();
    assert.equal(calls[0].opts.noRetry, true, 'falha de rede não pode multiplicar a espera por 3');
    const prazo = calls[0].opts.deadline;
    assert.equal(typeof prazo, 'number');
    assert.ok(antes + 15_000 <= prazo && prazo <= depois + 15_000,
      `prazo absoluto fora da janela: ${prazo - antes}..${prazo - depois}`);
  });
});

test('DeepSeek: sem chave salva não consulta', async () => {
  withLlmParams({ deepseek: { apiKey: '', model: '', fallbackModel: '' } });
  await withModels(() => { throw new Error('não deveria chamar'); }, async models => {
    const r = await models.listModels('deepseek');
    assert.equal(r.available, false);
  });
});

test('DeepSeek: sem chave salva, a chave digitada lista sem persistir e sem voltar na resposta', async () => {
  withLlmParams({ deepseek: { apiKey: '', model: '', fallbackModel: '' } });
  const draft = {
    ...baseParameters().llm,
    deepseek: { apiKey: 'sk-digitada', model: '', fallbackModel: '' },
  };
  await withModels(() => ({ status: 200, body: { data: [{ id: 'ds-chat' }] } }), async (models, calls) => {
    const r = await models.listModels('deepseek', { llm: draft });
    assert.equal(r.available, true);
    assert.deepEqual(r.models.map(m => m.id), ['ds-chat']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-digitada');
    assert.equal(JSON.stringify(r).includes('sk-digitada'), false, 'a chave voltou na resposta');
  });
  assert.equal(require('../lib/parameters.js').loadParameters().data.llm.deepseek.apiKey, '',
    'a chave do formulário foi persistida');
});

test('Customizado: URL digitada sem salvar também alimenta a lista', async () => {
  withLlmParams({ custom: { baseUrl: '', model: '', apiKey: '', timeoutSec: 120, format: 'openai' } });
  const draft = {
    ...baseParameters().llm,
    custom: { baseUrl: 'http://192.168.0.9:8080/v1', model: '', apiKey: '', timeoutSec: 120, format: 'openai' },
  };
  await withModels(() => ({ status: 200, body: { data: [{ id: 'llama3' }] } }), async (models, calls) => {
    const r = await models.listModels('custom', { llm: draft });
    assert.equal(r.available, true);
    assert.equal(calls[0].url, 'http://192.168.0.9:8080/v1/models');
  });
});

test('Customizado: lista na URL salva, sem exigir chave (servidor local)', async () => {
  withLlmParams({ custom: { baseUrl: 'http://localhost:11434/v1/', model: '', apiKey: '', timeoutSec: 120, format: 'openai' } });
  await withModels(() => ({ status: 200, body: { data: [{ id: 'llama3' }] } }), async (models, calls) => {
    const r = await models.listModels('custom');
    assert.deepEqual(r.models.map(m => m.id), ['llama3']);
    assert.equal(calls[0].url, 'http://localhost:11434/v1/models');
    assert.equal(calls[0].opts.headers.Authorization, undefined, 'sem chave, sem cabeçalho de autorização');
  });
});

test('Customizado: servidor sem /models devolve noList (campo de texto), sem URL pede a URL', async () => {
  withLlmParams({ custom: { baseUrl: 'http://192.168.0.5:8080/v1', model: '', apiKey: '', timeoutSec: 120, format: 'openai' } });
  await withModels(() => ({ status: 404, body: {} }), async models => {
    const r = await models.listModels('custom');
    assert.equal(r.available, false);
    assert.equal(r.noList, true);
  });
  withLlmParams({ custom: { baseUrl: '', model: '', apiKey: '', timeoutSec: 120, format: 'openai' } });
  await withModels(() => { throw new Error('não deveria chamar'); }, async models => {
    assert.equal((await models.listModels('custom')).available, false);
  });
});

test('capacidades: Anthropic vem da API; DeepSeek e Customizado têm padrão conservador (sem PDF, sem esquema)', async () => {
  await withModels(() => { throw new Error('sem rede'); }, async models => {
    const ds = await models.modelCapabilities('qualquer', { provider: 'deepseek' });
    assert.deepEqual([ds.pdf, ds.jsonObject, ds.structured_outputs.supported], [false, true, false]);
    const local = await models.modelCapabilities('qualquer', { provider: 'custom' });
    assert.deepEqual([local.pdf, local.jsonObject, local.effort.supported], [false, false, false]);
  });
});
