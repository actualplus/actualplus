'use strict';
// Carrega integrations/llm com o `request` HTTP trocado, para testar o que o app
// ENVIA à API e como lê a resposta, sem rede. As capacidades de modelo vêm da
// forma real de `GET /v1/models/{id}` (capturada da API).

const { baseParameters, writeParameters } = require('./_setup');
const { forget } = require('./_documentos');

/** Opus 5.5 / Sonnet 5: esforço e saída estruturada; raciocínio só adaptativo. */
const CAPS_EFFORT = {
  effort: { supported: true }, structured_outputs: { supported: true },
  thinking: { supported: true, types: { enabled: { supported: false }, adaptive: { supported: true } } },
};
/** Haiku 4.5: sem esforço; saída estruturada sim. */
const CAPS_NO_EFFORT = {
  effort: { supported: false }, structured_outputs: { supported: true },
  thinking: { supported: true, types: { enabled: { supported: true }, adaptive: { supported: false } } },
};

/**
 * @param {{
 *   model?: string, fallbackModel?: string,
 *   caps?: Record<string, any>,
 *   respond?: (body: any) => any,
 *   urls?: string[], logs?: string[],
 *   warns?: string[],
 *   requestOptions?: any[],
 *   categoryGroups?: any[],
 *   llm?: Record<string, any>,
 *   backoff?: {down?: Set<string>, failures?: string[], successes?: string[]},
 *   respondUrl?: (url: string, body: any, reqOpts: any) => any,
 * }} opts  `llm`: campos mesclados em `llm` do parameters.json (outros provedores, reserva);
 *   `backoff`: provedores em backoff e o registro de falhas/sucessos marcados; `respondUrl`: como `respond`, mas vê a URL  `categoryGroups`: grupos como `getCategoryGroups()` do SDK devolve  `respond` recebe o corpo de cada POST /messages e devolve `{status, body}` (ou lança)
 * @param {(llm: any, sent: any[]) => Promise<void>} fn  `sent`: corpos dos POST /messages, em ordem
 */
async function withLlm(opts, fn) {
  const config = require('../config/config.js');
  const paths = {
    utils: require.resolve('../lib/utils.js'),
    llm: require.resolve('../integrations/llm'),
    models: require.resolve('../integrations/llm/models.js'),
    actual: require.resolve('../actual'),
  };
  const cached = new Map(Object.values(paths).map(p => [p, require.cache[p]]));
  const utils = require('../lib/utils.js');
  const caps = opts.caps || { 'claude-opus-5-5': CAPS_EFFORT };
  /** @type {any[]} */
  const sent = [];
  const llm0 = baseParameters().llm;
  writeParameters({ llm: { ...llm0, anthropic: {
    ...llm0.anthropic, apiKey: 'sk-teste', model: opts.model || 'claude-opus-5-5', fallbackModel: opts.fallbackModel || '',
  }, ...opts.llm } });
  const backoff = opts.backoff || {};
  require.cache[paths.utils] = /** @type {any} */ ({
    id: paths.utils, filename: paths.utils, loaded: true, children: [], paths: [],
    exports: {
      ...utils,
      log: msg => { if (opts.logs) opts.logs.push(String(msg)); },
      warn: msg => { if (opts.warns) opts.warns.push(String(msg)); },
      request: async (url, reqOpts, body) => {
        const model = String(url).match(/\/v1\/models\/([^?]+)$/);
        if (model) {
          const found = caps[decodeURIComponent(model[1])];
          return found ? { status: 200, body: { id: model[1], capabilities: found } } : { status: 404, body: {} };
        }
        sent.push(body);
        if (opts.requestOptions) opts.requestOptions.push(reqOpts);
        if (opts.urls) opts.urls.push(String(url));
        return opts.respondUrl ? opts.respondUrl(String(url), body, reqOpts) : /** @type {any} */ (opts.respond)(body);
      },
      isLlmBackingOff: () => false, markLlmFailure: () => ({ backoffMin: 0, count: 0 }), markLlmSuccess: () => {},
      isProviderBackingOff: provider => Boolean(backoff.down?.has(provider)),
      markProviderFailure: provider => { backoff.failures?.push(provider); return { backoffMin: 60, count: 1 }; },
      markProviderSuccess: provider => { backoff.successes?.push(provider); },
    },
  });
  if (opts.categoryGroups) {
    const actual = require('../actual');
    require.cache[paths.actual] = /** @type {any} */ ({
      id: paths.actual, filename: paths.actual, loaded: true, children: [], paths: [],
      exports: { ...actual, loadActualAPI: async () => ({
        getCategoryGroups: async () => opts.categoryGroups, getPayees: async () => [{ name: 'Amazon' }],
      }) },
    });
  }
  delete require.cache[paths.models];
  delete require.cache[paths.llm];
  // Cada chamada começa sem sugestão guardada: senão um teste responderia do
  // cache de outro e não mandaria nada à API.
  forget('llm-sugestoes');
  try {
    await fn(require('../integrations/llm'), sent);
  } finally {
    forget('llm-sugestoes');
    writeParameters();
    void config;
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

/** Resposta da Messages API com um bloco de texto. @param {string} text @param {any} [extra] */
const reply = (text, extra = {}) => ({
  status: 200,
  body: {
    content: [{ type: 'text', text }], usage: { input_tokens: 900, output_tokens: 80 },
    stop_reason: 'end_turn', ...extra,
  },
});

module.exports = { withLlm, reply, CAPS_EFFORT, CAPS_NO_EFFORT };
