// @ts-check
'use strict';
// Teste de conexão de um provedor de LLM, usado por `POST /api/config/llm-test`.
//
// Três provas, nesta ordem: (a) a URL responde — erro de rede/DNS/recusa/timeout
// tem motivo próprio; (b) a chave autentica; (c) o modelo existe ou responde a
// uma chamada mínima. Devolve `code` (a página traduz) e a latência. A chave
// nunca entra no resultado nem no log.

const { request, errMsg } = require('../../lib/utils.js');
const { LLM_PROVIDERS } = require('../../config/config-schema.js');
const { adapterFor } = require('./providers.js');

/** Prazo da chamada mínima, salvo o do adaptador: o teste da tela não pode prender a pessoa. */
const PROBE_TIMEOUT_MS = 30_000;
const PROBE_MAX_TOKENS = 8;
/** Tempo limite do Customizado (o da chamada real) e a faixa aceita. */
const CUSTOM_TIMEOUT_MIN_MS = 5_000;
const CUSTOM_TIMEOUT_MAX_MS = 1_800_000;
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models';

/** @typedef {{ok: boolean, provider: string, model?: string, latencyMs: number,
 *   code?: string, status?: number, params?: Record<string, any>,
 *   role?: 'primary'|'backup'}} ProbeResult */

/** @param {any} e @returns {string} */
function _code(e) {
  return String(e?.code || e?.cause?.code || '');
}

/** @param {unknown} e @returns {'dns'|'refused'|'timeout'|'network'} */
function networkCode(e) {
  const code = _code(e);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_FAIL') return 'dns';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout';
  return 'network';
}

/** @param {string} provider @param {any} cfg @returns {{code: string, params?: Record<string, any>}|null} */
function validateFields(provider, cfg) {
  if (provider !== 'custom' && !String(cfg?.apiKey || '').trim()) return { code: 'missingKey' };
  if (!String(cfg?.model || '').trim()) return { code: 'missingModel' };
  if (provider !== 'custom') return null;

  const baseUrl = String(cfg?.baseUrl || '').trim();
  let url = null;
  try { url = new URL(baseUrl); } catch { /* tratado abaixo */ }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
    return { code: 'invalidUrl', params: { value: baseUrl } };
  }
  const timeoutMs = cfg?.timeoutMs;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)
    || timeoutMs < CUSTOM_TIMEOUT_MIN_MS || timeoutMs > CUSTOM_TIMEOUT_MAX_MS) {
    return { code: 'invalidTimeout', params: { min: CUSTOM_TIMEOUT_MIN_MS / 1000, max: CUSTOM_TIMEOUT_MAX_MS / 1000 } };
  }
  return null;
}

/** @param {string} baseUrl */
const _semBarra = baseUrl => String(baseUrl || '').replace(/\/+$/, '');

/** Lista de modelos (alcança + autentica). `noList`: o servidor não a oferece. */
async function _listModels(provider, cfg, req) {
  const url = provider === 'anthropic' ? ANTHROPIC_MODELS_URL : `${_semBarra(cfg.baseUrl)}/models`;
  const headers = provider === 'anthropic'
    ? { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' }
    : (String(cfg.apiKey || '').trim() ? { Authorization: `Bearer ${cfg.apiKey}` } : {});
  // Sem retry: o teste mostra o estado de agora, e não prende a tela repetindo.
  return req(url, { method: 'GET', headers, timeoutMs: 15_000 }, null, 0);
}

/** Confirma o modelo numa chamada mínima. */
async function _callModel(provider, cfg, req) {
  const adapter = adapterFor(provider);
  const { url, headers, body } = adapter.buildRequest(null, 'ping', cfg.model, PROBE_MAX_TOKENS, {}, cfg);
  // O adaptador que pede mais (raciocínio da OpenAI) vale aqui também: com o prazo curto, um modelo
  // que responde nas chamadas normais apareceria como falha.
  const timeoutMs = provider === 'custom'
    ? Math.min(cfg.timeoutMs, 60_000) : Math.max(PROBE_TIMEOUT_MS, adapter.minTimeoutMs ?? 0);
  const opts = { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, timeoutMs };
  const res = await req(url, opts, body, 0);
  const fitted = adapter.fitOutputLimit?.(body, res);
  return fitted ? req(url, opts, fitted, 0) : res;
}

/** @param {any} body @param {number} status */
function _fromModelCall(body, status) {
  if (status === 401 || status === 403) return { ok: false, code: 'invalidKey', status };
  if (status === 404) return { ok: false, code: 'modelNotFound', status };
  const detalhe = String(body?.error?.message || body?.error || '');
  if (status === 400 && /model/i.test(detalhe)) return { ok: false, code: 'modelNotFound', status, params: { detail: detalhe } };
  if (status === 200) return { ok: true };
  return { ok: false, code: 'http', status, params: detalhe ? { detail: detalhe } : {} };
}

/**
 * @param {{provider: string, cfg: any}} input  `cfg` é o provedor já resolvido
 *   (`config.llm.providers[id]`), com os valores do formulário ainda não salvos.
 * @param {{request?: Function, now?: () => number}} [opts]
 * @returns {Promise<ProbeResult>}
 */
async function testConnection({ provider, cfg }, { request: req = request, now = Date.now } = {}) {
  const started = now();
  const base = { provider, model: cfg?.model || '', latencyMs: 0 };
  /** @param {any} result @returns {ProbeResult} */
  const done = result => ({ ...base, ...result, latencyMs: Math.max(0, now() - started) });

  if (!LLM_PROVIDERS.includes(provider)) return done({ ok: false, code: 'invalidProvider' });
  const invalido = validateFields(provider, cfg);
  if (invalido) return done({ ok: false, ...invalido });

  try {
    const lista = await _listModels(provider, cfg, req);
    if (lista.status === 401 || lista.status === 403) return done({ ok: false, code: 'invalidKey', status: lista.status });
    if (lista.status !== 200 && provider !== 'custom') {
      // Nuvem sem a lista é falha; o servidor local sem `/models` segue para a chamada mínima.
      const detalhe = String(lista.body?.error?.message || lista.body?.error || '');
      return done({ ok: false, code: 'http', status: lista.status, params: detalhe ? { detail: detalhe } : {} });
    }
    // A listagem prova alcance e autenticação, não a existência do modelo: ele
    // pode estar numa página posterior da Anthropic ou ter sido digitado no
    // Customizado. Quem decide é a chamada mínima (404/erro de modelo).

    const chamada = await _callModel(provider, cfg, req);
    return done(_fromModelCall(chamada.body, chamada.status));
  } catch (e) {
    return done({ ok: false, code: networkCode(e), params: { detail: errMsg(e) } });
  }
}

/**
 * O principal e, quando há, a reserva — em paralelo, cada prova com o seu tempo
 * limite. A falha de um não apaga nem atrasa o resultado do outro.
 * @param {Array<{role: 'primary'|'backup', provider: string, cfg: any}>} targets
 * @param {{request?: Function, now?: () => number}} [opts]
 * @returns {Promise<ProbeResult[]>} mesma ordem de `targets`
 */
async function testConnections(targets, opts = {}) {
  return Promise.all(targets.map(async target => ({
    role: target.role,
    ...(await testConnection({ provider: target.provider, cfg: target.cfg }, opts)),
  })));
}

module.exports = {
  testConnection, testConnections, networkCode, validateFields,
  PROBE_TIMEOUT_MS, PROBE_MAX_TOKENS, CUSTOM_TIMEOUT_MIN_MS, CUSTOM_TIMEOUT_MAX_MS,
};
