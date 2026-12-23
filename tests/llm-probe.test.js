'use strict';
require('./_setup');

/**
 * Teste de conexão do provedor de LLM (`POST /api/config/llm-test`).
 *
 * A prova é feita em duas etapas: alcançar a API e autenticar (`GET /models`) e
 * confirmar que o modelo responde (uma chamada mínima). Nenhum teste toca a
 * rede: o `request` é substituído e cada tipo de erro tem o seu caso.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const probe = require('../integrations/llm/probe.js');

/** Provedor resolvido, como `config.llm.providers[id]`. @param {string} id @param {any} [over] */
function cfg(id, over = {}) {
  const base = {
    anthropic: { id, apiKey: 'sk-ant', model: 'claude-opus-5-5', fallbackModel: '', baseUrl: '' },
    openai: { id, apiKey: 'sk-oa', model: 'gpt-5', fallbackModel: '', baseUrl: 'https://api.openai.com/v1' },
    deepseek: { id, apiKey: 'sk-ds', model: 'ds-chat', fallbackModel: '', baseUrl: 'https://api.deepseek.com' },
    custom: { id, apiKey: '', model: 'llama3', fallbackModel: '', baseUrl: 'http://localhost:11434/v1', timeoutMs: 120_000 },
  }[id];
  return { ...base, ...over };
}

/**
 * `request` falso: `respond(url, opts, body)` devolve `{status, body}` ou lança.
 * @param {(url: string, opts: any, body: any) => any} respond
 */
function stub(respond) {
  const calls = [];
  const request = async (url, opts, body) => {
    calls.push({ url: String(url), opts, body });
    return respond(String(url), opts, body);
  };
  return { calls, request };
}

const modelos = ids => ({ status: 200, body: { data: ids.map(id => ({ id })) } });
const ok = { status: 200, body: { content: [{ type: 'text', text: 'pong' }] } };
const okChat = { status: 200, body: { choices: [{ message: { content: 'pong' } }] } };

/** GET /models responde com a lista; POST responde `post`. */
const listThen = (ids, post) => (url, _opts, body) => (body ? post : modelos(ids));

// ─── Sucesso ─────────────────────────────────────────────────────────────────

test('Anthropic: alcança, autentica e confirma o modelo com uma chamada mínima', async () => {
  const s = stub(listThen(['claude-opus-5-5'], ok));
  const r = await probe.testConnection({ provider: 'anthropic', cfg: cfg('anthropic') }, { request: s.request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.provider, 'anthropic');
  assert.equal(r.model, 'claude-opus-5-5');
  assert.equal(typeof r.latencyMs, 'number');
  assert.equal(s.calls[0].url, 'https://api.anthropic.com/v1/models');
  assert.equal(s.calls[0].opts.headers['x-api-key'], 'sk-ant');
  assert.match(s.calls[1].url, /api\.anthropic\.com\/v1\/messages$/);
  assert.ok(s.calls[1].body.max_tokens <= 16, 'chamada mínima');
});

test('DeepSeek: usa a plataforma oficial e a chave do provedor', async () => {
  const s = stub(listThen(['ds-chat'], okChat));
  const r = await probe.testConnection({ provider: 'deepseek', cfg: cfg('deepseek') }, { request: s.request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.calls[0].url, 'https://api.deepseek.com/models');
  assert.equal(s.calls[0].opts.headers.Authorization, 'Bearer sk-ds');
  assert.equal(s.calls[1].url, 'https://api.deepseek.com/chat/completions');
});

test('Customizado: servidor sem /models ainda é testado pela chamada mínima, sem Authorization', async () => {
  const s = stub((url, _opts, body) => (body ? okChat : { status: 404, body: {} }));
  const r = await probe.testConnection({ provider: 'custom', cfg: cfg('custom') }, { request: s.request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.calls[0].url, 'http://localhost:11434/v1/models');
  assert.equal(s.calls[0].opts.headers.Authorization, undefined);
  assert.equal(s.calls[1].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(s.calls[1].body.model, 'llama3');
});

test('Customizado com chave opcional envia o Bearer', async () => {
  const s = stub((url, _opts, body) => (body ? okChat : { status: 404, body: {} }));
  const r = await probe.testConnection(
    { provider: 'custom', cfg: cfg('custom', { apiKey: 'segredo-local' }) }, { request: s.request });
  assert.equal(r.ok, true);
  assert.equal(s.calls[0].opts.headers.Authorization, 'Bearer segredo-local');
  assert.equal(JSON.stringify(r).includes('segredo-local'), false, 'a chave nunca volta');
});

test('a chave nunca aparece no resultado, nem no sucesso', async () => {
  const s = stub(listThen(['ds-chat'], okChat));
  const r = await probe.testConnection({ provider: 'deepseek', cfg: cfg('deepseek') }, { request: s.request });
  assert.equal(JSON.stringify(r).includes('sk-ds'), false);
});

// ─── Validação dos campos (antes de qualquer chamada) ────────────────────────

test('campo inválido não chama a rede e diz o motivo', async () => {
  /** @type {Array<[string, any, string]>} */
  const casos = [
    ['deepseek', { apiKey: '' }, 'missingKey'],
    ['anthropic', { model: '' }, 'missingModel'],
    ['custom', { baseUrl: '' }, 'invalidUrl'],
    ['custom', { baseUrl: 'localhost:11434' }, 'invalidUrl'],
    ['custom', { baseUrl: 'ftp://localhost/v1' }, 'invalidUrl'],
    ['custom', { model: '' }, 'missingModel'],
    ['custom', { timeoutMs: 1000 }, 'invalidTimeout'],
    ['custom', { timeoutMs: 2_000_000 }, 'invalidTimeout'],
  ];
  for (const [provider, over, code] of casos) {
    const s = stub(() => { throw new Error('não deveria chamar'); });
    const r = await probe.testConnection({ provider, cfg: cfg(provider, over) }, { request: s.request });
    assert.equal(r.ok, false, `${provider} ${JSON.stringify(over)}`);
    assert.equal(r.code, code, `${provider} ${JSON.stringify(over)}`);
    assert.deepEqual(s.calls, [], 'campo inválido não toca a rede');
  }
});

// ─── (a) Alcançar a URL ──────────────────────────────────────────────────────

test('erro de rede vira um motivo específico: DNS, recusa, timeout e outros', async () => {
  const casos = [
    ['ENOTFOUND', 'dns'], ['EAI_AGAIN', 'dns'], ['ECONNREFUSED', 'refused'],
    ['ETIMEDOUT', 'timeout'], ['ECONNRESET', 'network'],
  ];
  for (const [code, esperado] of casos) {
    const s = stub(() => { throw Object.assign(new Error(`falha ${code}`), { code }); });
    const r = await probe.testConnection({ provider: 'custom', cfg: cfg('custom') }, { request: s.request });
    assert.equal(r.ok, false);
    assert.equal(r.code, esperado, code);
    assert.equal(typeof r.latencyMs, 'number');
  }
});

// ─── (b) Autenticar ──────────────────────────────────────────────────────────

test('401 e 403 na listagem viram chave inválida', async () => {
  for (const status of [401, 403]) {
    const s = stub(() => ({ status, body: { error: { message: 'bad key' } } }));
    const r = await probe.testConnection({ provider: 'openai', cfg: cfg('openai') }, { request: s.request });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'invalidKey', `HTTP ${status}`);
    assert.equal(r.status, status);
  }
});

test('Customizado sem lista: 401 na chamada mínima também é chave inválida', async () => {
  const s = stub((url, _opts, body) => (body ? { status: 401, body: {} } : { status: 404, body: {} }));
  const r = await probe.testConnection({ provider: 'custom', cfg: cfg('custom', { apiKey: 'k' }) }, { request: s.request });
  assert.deepEqual([r.ok, r.code, r.status], [false, 'invalidKey', 401]);
});

// ─── (c) O modelo existe / responde ─────────────────────────────────────────

test('modelo fora da lista não é recusado pela listagem: a chamada mínima decide', async () => {
  const s = stub(listThen(['outro-modelo'], { status: 404, body: {} }));
  const r = await probe.testConnection({ provider: 'deepseek', cfg: cfg('deepseek') }, { request: s.request });
  assert.deepEqual([r.ok, r.code], [false, 'modelNotFound']);
  assert.equal(r.model, 'ds-chat');
  assert.equal(s.calls.length, 2, 'a listagem não substitui a chamada mínima');
  assert.match(s.calls[1].url, /chat\/completions$/);
});

test('Anthropic: modelo que está na segunda página da listagem ainda é provado pela chamada mínima', async () => {
  const s = stub((url, _opts, body) => (body
    ? ok
    : { status: 200, body: { data: [{ id: 'outro-modelo' }], has_more: true, last_id: 'outro-modelo' } }));
  const r = await probe.testConnection(
    { provider: 'anthropic', cfg: cfg('anthropic', { model: 'claude-da-pagina-2' }) }, { request: s.request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.calls.length, 2);
  assert.match(s.calls[1].url, /api\.anthropic\.com\/v1\/messages$/);
  assert.equal(s.calls[1].body.model, 'claude-da-pagina-2');
});

test('Customizado: modelo digitado fora da lista ainda é provado pela chamada mínima', async () => {
  const s = stub(listThen(['outro-modelo'], okChat));
  const r = await probe.testConnection(
    { provider: 'custom', cfg: cfg('custom', { model: 'modelo-digitado' }) }, { request: s.request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].body.model, 'modelo-digitado');
});

test('Customizado: erro de modelo na chamada mínima vira modelNotFound', async () => {
  const s = stub((url, _opts, body) => (body
    ? { status: 400, body: { error: { message: 'model "llama3" not found, try pulling it' } } }
    : { status: 404, body: {} }));
  const r = await probe.testConnection({ provider: 'custom', cfg: cfg('custom') }, { request: s.request });
  assert.deepEqual([r.ok, r.code], [false, 'modelNotFound']);
});

test('5xx da listagem num provedor de nuvem vira HTTP com o status', async () => {
  const s = stub(() => ({ status: 503, body: {} }));
  const r = await probe.testConnection({ provider: 'deepseek', cfg: cfg('deepseek') }, { request: s.request });
  assert.deepEqual([r.ok, r.code, r.status], [false, 'http', 503]);
});

test('Customizado: 500 na listagem não impede a chamada mínima de provar o modelo', async () => {
  const s = stub((url, _opts, body) => (body ? okChat : { status: 500, body: {} }));
  const r = await probe.testConnection({ provider: 'custom', cfg: cfg('custom') }, { request: s.request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.calls.length, 2);
});

test('provedor desconhecido é recusado', async () => {
  const r = await probe.testConnection({ provider: 'gemini', cfg: {} }, { request: () => { throw new Error('x'); } });
  assert.deepEqual([r.ok, r.code], [false, 'invalidProvider']);
});

// ─── Principal e reserva ────────────────────────────────────────────────────

test('principal e reserva são testados em paralelo, cada um com o seu resultado', async () => {
  let ativos = 0;
  let pico = 0;
  const request = async (url, _opts, body) => {
    ativos += 1;
    pico = Math.max(pico, ativos);
    await new Promise(resolve => setTimeout(resolve, 5));
    ativos -= 1;
    if (String(url).startsWith('http://reserva.invalid')) return { status: 401, body: {} };
    return body ? okChat : modelos(['llama3']);
  };
  const results = await probe.testConnections([
    { role: 'primary', provider: 'custom', cfg: cfg('custom', { baseUrl: 'http://local/v1' }) },
    { role: 'backup', provider: 'openai', cfg: cfg('openai', { baseUrl: 'http://reserva.invalid/v1', apiKey: 'sk-reserva' }) },
  ], { request });

  assert.equal(pico, 2, 'as duas provas começam antes de a primeira terminar');
  assert.deepEqual(results.map(r => [r.role, r.provider, r.ok]),
    [['primary', 'custom', true], ['backup', 'openai', false]]);
  assert.equal(results[0].model, 'llama3');
  assert.equal(results[1].code, 'invalidKey');
  assert.equal(typeof results[1].latencyMs, 'number');
  assert.equal(JSON.stringify(results).includes('sk-reserva'), false, 'a chave nunca volta');
});

test('sem reserva, só o principal é testado', async () => {
  const s = stub(listThen(['ds-chat'], okChat));
  const results = await probe.testConnections([
    { role: 'primary', provider: 'deepseek', cfg: cfg('deepseek') },
  ], { request: s.request });
  assert.equal(results.length, 1);
  assert.deepEqual([results[0].role, results[0].ok], ['primary', true]);
});
