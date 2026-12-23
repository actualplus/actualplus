// @ts-check
'use strict';
// Modelos de LLM que a conta de fato tem, direto da API de cada provedor, e as
// capacidades de cada um. A lista alimenta o seletor da Configuração: escolher de
// uma lista viva em vez de digitar o ID (um `claude-opus-latest` digitado não
// existe, e toda chamada ao LLM falhava).
//
// Usa a chave SALVA de cada provedor, lida do parameters.json — a projeção em
// config.js só expõe o provedor ativo, e a tela lista os dois. A chave nunca sai
// daqui. Falha não é erro: devolve `available: false` com o motivo, e a página
// abre assim mesmo.

const crypto = require('crypto');
const { request, errMsg } = require('../../lib/utils.js');
const { loadParameters } = require('../../lib/parameters.js');
const { defaultFor, LLM_DEEPSEEK_BASE_URL } = require('../../config/config-schema.js');

const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models';
/** A lista da Anthropic é paginada; o teto só protege contra `has_more` preso. */
const MAX_PAGES = 10;
/** Abrir a Configuração várias vezes seguidas não precisa consultar o provedor de novo. */
const CACHE_MS = 10 * 60 * 1000;
/** A lista da OpenAI mistura embeddings, voz, imagem e moderação com os de chat.
 * Compatíveis (DeepSeek e afins) devolvem só os de chat e passam direto. */
const NON_CHAT = /embed|whisper|tts|dall-e|moderation|audio|realtime|transcri|image|sora|babbage|davinci|search/i;

/** Nome do provedor nas mensagens. @type {Record<string, string>} */
const PROVIDER_NAME = { anthropic: 'Anthropic', openai: 'OpenAI', deepseek: 'DeepSeek', custom: 'LLM' };

/** @typedef {'anthropic'|'openai'|'deepseek'|'custom'} LlmProviderId */
/** @typedef {{id: string, label: string}} LlmModel */
/** `noList`: o servidor local não oferece `GET /models` — o campo de modelo é texto livre.
 * @typedef {{available: boolean, models: LlmModel[], error?: string, code?: string,
 *   params?: Record<string, any>, noList?: boolean}} LlmModelList */

/** @type {Map<string, {at: number, result: LlmModelList}>} */
const _cache = new Map();

/** @param {string} key @returns {string} */
function _keyTag(key) {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
}

/** @param {any} res @param {string} provider @returns {string} */
function _httpError(res, provider) {
  const detail = res.body?.error?.message || res.body?.error || '';
  return `${PROVIDER_NAME[provider] || provider} respondeu HTTP ${res.status}`
    + (typeof detail === 'string' && detail ? `: ${detail}` : '');
}

/** Explicit UI contexts localize failures; the legacy API keeps Portuguese strings.
 * @param {string} code @param {Record<string, any>} params
 * @param {string} legacy @param {ReturnType<typeof import('../../lib/i18n.js').createLocaleContext>} [context]
 * @returns {LlmModelList} */
function _failure(code, params, legacy, context) {
  return { available: false, models: [], ...(context
    ? { code, params, error: context.t('config:models.' + code, params) } : { error: legacy }) };
}

/** @param {any} res @param {string} provider
 * @param {ReturnType<typeof import('../../lib/i18n.js').createLocaleContext>} [context] */
function _httpFailure(res, provider, context) {
  const detail = res.body?.error?.message || res.body?.error || '';
  const params = { provider: PROVIDER_NAME[provider] || provider, status: res.status };
  return _failure(typeof detail === 'string' && detail ? 'httpFailureDetail' : 'httpFailure',
    typeof detail === 'string' && detail ? { ...params, detail } : params,
    _httpError(res, provider), context);
}

/** @param {string} apiKey
 * @param {ReturnType<typeof import('../../lib/i18n.js').createLocaleContext>} [context]
 * @returns {Promise<LlmModelList>} */
async function _listAnthropic(apiKey, context) {
  /** @type {LlmModel[]} */
  const models = [];
  let afterId = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${ANTHROPIC_MODELS_URL}?limit=100${afterId ? `&after_id=${encodeURIComponent(afterId)}` : ''}`;
    const res = await request(url, {
      method: 'GET', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    });
    if (res.status !== 200) return _httpFailure(res, 'anthropic', context);
    for (const m of res.body?.data || []) {
      if (typeof m?.id === 'string') models.push({ id: m.id, label: m.display_name || m.id });
    }
    if (!res.body?.has_more || !res.body?.last_id) break;
    afterId = res.body.last_id;
  }
  return { available: true, models };
}

/** `GET /models` dos provedores de formato OpenAI. A chave é opcional (servidor local).
 * @param {string} apiKey @param {string} baseUrl @param {LlmProviderId} provider
 * @param {ReturnType<typeof import('../../lib/i18n.js').createLocaleContext>} [context]
 * @returns {Promise<LlmModelList>} */
async function _listOpenai(apiKey, baseUrl, provider, context) {
  const res = await request(`${baseUrl.replace(/\/+$/, '')}/models`, {
    method: 'GET', headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    // Modelo local pode estar carregando: a lista não pode travar a Configuração
    // por muito tempo. Consulta interativa: sem retry (3 timeouts + 6 s de
    // backoff deixavam a tela parada) e com prazo absoluto.
    timeoutMs: 15_000, deadline: Date.now() + 15_000, noRetry: true,
  });
  // Servidor local sem lista de modelos: não é falha, é campo de texto.
  if (provider === 'custom' && [404, 405, 501].includes(res.status)) {
    return { ..._failure('noModelList', {}, 'O servidor não oferece a lista de modelos; digite o nome do modelo.', context), noList: true };
  }
  if (res.status !== 200) return _httpFailure(res, provider, context);
  const models = (res.body?.data || [])
    .filter(m => typeof m?.id === 'string' && !NON_CHAT.test(m.id))
    .sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id))
    .map(m => ({ id: m.id, label: m.id }));
  return { available: true, models };
}

/**
 * Modelos de chat disponíveis na conta do provedor, do mais novo ao mais antigo.
 * `llm` são as credenciais já resolvidas (as salvas por padrão, ou o rascunho do
 * formulário no teste de conexão): a chave nunca entra no resultado.
 * @param {LlmProviderId} provider
 * @param {{now?: number, context?: ReturnType<typeof import('../../lib/i18n.js').createLocaleContext>,
 *   llm?: any}} [opts]
 * @returns {Promise<LlmModelList>}
 */
async function listModels(provider, { now = Date.now(), context, llm } = {}) {
  const dados = llm && typeof llm === 'object' ? llm : (loadParameters().data?.llm || {});
  const saved = dados[provider] || {};
  const apiKey = typeof saved.apiKey === 'string' ? saved.apiKey.trim() : '';
  const custom = provider === 'custom';
  // O servidor local pode rodar sem chave; os de nuvem não listam sem ela.
  if (!apiKey && !custom) {
    return _failure('saveKey', {}, 'Salve a chave de API para listar os modelos.', context);
  }
  const baseUrl = provider === 'anthropic' ? ANTHROPIC_MODELS_URL
    : provider === 'deepseek' ? LLM_DEEPSEEK_BASE_URL
      : (typeof saved.baseUrl === 'string' && saved.baseUrl.trim())
        || (custom ? '' : defaultFor('llm.openai.baseUrl'));
  if (!baseUrl) return _failure('saveUrl', {}, 'Salve a URL do servidor para listar os modelos.', context);
  const cacheKey = `${provider}|${baseUrl}|${_keyTag(apiKey)}`;
  const hit = _cache.get(cacheKey);
  if (hit && now - hit.at < CACHE_MS) return hit.result;
  let result;
  try {
    result = provider === 'anthropic' ? await _listAnthropic(apiKey, context)
      : await _listOpenai(apiKey, baseUrl, provider, context);
  } catch (e) {
    result = _failure('requestFailure', { detail: errMsg(e) }, `Não foi possível listar os modelos: ${errMsg(e)}`, context);
  }
  // Só lista boa vai para o cache: erro de rede tem que poder ser tentado de novo já.
  if (result.available) _cache.set(cacheKey, { at: now, result });
  return result;
}

/** Capacidade de modelo muda com o modelo, não com o dia: um dia de cache basta. */
const CAPABILITIES_CACHE_MS = 24 * 60 * 60 * 1000;
/** @type {Map<string, {at: number, capabilities: any}>} */
const _capabilities = new Map();

/**
 * Capacidades de quem NÃO é Anthropic, que não as expõe numa API: padrão conservador. Só se
 * pede o que o provedor aceita com segurança; o modelo local pode não ter PDF, saída
 * estruturada nem sequer o modo JSON, e o pedido recusado derrubaria a chamada toda.
 * `jsonObject`: aceita `response_format: json_object` (OpenAI e DeepSeek; o servidor local, não).
 * @param {string} provider
 * @returns {{pdf: boolean, jsonObject: boolean, effort: {supported: boolean}, structured_outputs: {supported: boolean}}}
 */
function conservativeCapabilities(provider) {
  return {
    pdf: false, jsonObject: provider === 'openai' || provider === 'deepseek',
    effort: { supported: false }, structured_outputs: { supported: false },
  };
}

/**
 * Capacidades de um modelo Anthropic (`effort`, tipos de `thinking`…), de
 * `GET /v1/models/{id}` — é por elas que a requisição decide como pedir
 * raciocínio, sem tabela de nomes de modelo. `null` quando não dá para saber
 * (sem chave, API fora, modelo inexistente); erro não fica no cache.
 * @param {string} model
 * @param {{now?: number, provider?: string}} [opts]  provedor fora da Anthropic: `conservativeCapabilities`
 * @returns {Promise<any|null>}
 */
async function modelCapabilities(model, { now = Date.now(), provider = 'anthropic' } = {}) {
  if (provider !== 'anthropic') return conservativeCapabilities(provider);
  const hit = _capabilities.get(model);
  if (hit && now - hit.at < CAPABILITIES_CACHE_MS) return hit.capabilities;
  const saved = loadParameters().data?.llm?.anthropic || {};
  const apiKey = typeof saved.apiKey === 'string' ? saved.apiKey.trim() : '';
  if (!apiKey || !model) return null;
  try {
    const res = await request(`${ANTHROPIC_MODELS_URL}/${encodeURIComponent(model)}`, {
      method: 'GET', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    });
    if (res.status !== 200 || !res.body?.capabilities) return null;
    _capabilities.set(model, { at: now, capabilities: res.body.capabilities });
    return res.body.capabilities;
  } catch {
    return null;
  }
}

/** Só para teste. */
function _clearCache() { _cache.clear(); _capabilities.clear(); }

module.exports = { listModels, modelCapabilities, conservativeCapabilities, anthropicModelsUrl: ANTHROPIC_MODELS_URL, PROVIDER_NAME, _clearCache, NON_CHAT };
