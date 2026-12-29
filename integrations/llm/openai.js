// @ts-check
'use strict';
// OpenAI-compatible chat completions API provider.
// Serve OpenAI, DeepSeek (plataforma oficial) e o LLM customizado (servidor local). O módulo é o
// adaptador dos compatíveis; `official` é o da OpenAI, que difere no teto de saída e lê PDF.
// URL base e chave de cada chamada chegam em `providerConfig`.

const config = require('../../config/config.js');

const RETRY_STATUSES = new Set([429, 500, 503]);
const RETRY_DELAYS   = { 429: [10000, 30000], 500: [2000, 5000], 503: [2000, 5000] };

function retryableStatus(statusCode) {
  return RETRY_STATUSES.has(statusCode);
}

function getRetryDelays(statusCode) {
  return RETRY_DELAYS[statusCode] ?? [2000, 5000];
}

/** Ferramentas neutras `{name, description, inputSchema}` no formato de chat completions.
 * @param {Array<{name: string, description: string, inputSchema: any}>} tools */
function _toolDefs(tools) {
  return tools.map(t => ({
    type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

/** Turnos neutros (`user`, `assistant` com `toolCalls`, `tool`) no formato de chat completions.
 * @param {any[]} turns */
function _turns(turns) {
  return turns.map(m => {
    if (m.role === 'assistant') {
      return {
        role: 'assistant',
        content: m.text || null,
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((/** @type {any} */ c) => ({
          id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
        })) } : {}),
      };
    }
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    return { role: 'user', content: m.content };
  });
}

/** @param {string|null} systemPrompt @param {any} userMessage @param {string} model @param {number} maxTokens
 * @param {{json?: boolean, tools?: any[], messages?: any[]}} [providerOptions]  `tools` e `messages` (turnos neutros;
 * substituem `userMessage`) habilitam o laço de ferramentas
 * @param {{apiKey?: string, baseUrl?: string, openaiBaseUrl?: string}} [providerConfig]  o provedor da chamada; sem ele, o principal */
function buildRequest(systemPrompt, userMessage, model, maxTokens, providerOptions = {}, providerConfig = config.llm) {
  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  if (providerOptions.messages) messages.push(..._turns(providerOptions.messages));
  else messages.push({ role: 'user', content: userMessage });

  return {
    url: `${String(providerConfig.baseUrl || providerConfig.openaiBaseUrl || '').replace(/\/+$/, '')}/chat/completions`,
    // Servidor local costuma rodar sem chave: sem ela, sem cabeçalho.
    headers: providerConfig.apiKey ? { 'Authorization': `Bearer ${providerConfig.apiKey}` } : {},
    body: {
      model,
      max_tokens: maxTokens,
      messages,
      ...(providerOptions.tools?.length ? { tools: _toolDefs(providerOptions.tools) } : {}),
      // Objeto JSON: a forma que OpenAI e compatíveis (DeepSeek) aceitam em comum.
      ...(providerOptions.json ? { response_format: { type: 'json_object' } } : {}),
    },
  };
}

const _STOP_REASONS = { stop: 'end_turn', length: 'max_tokens', content_filter: 'refusal', tool_calls: 'tool_use' };

/** Argumentos chegam como texto JSON; ilegível vira `null` (o laço o devolve ao modelo como erro).
 * @param {any} message */
function _toolCalls(message) {
  return (message?.tool_calls || []).map((/** @type {any} */ c) => {
    let input = null;
    try { input = JSON.parse(c.function?.arguments || '{}'); } catch { /* fica null */ }
    return { id: c.id, name: c.function?.name, input };
  });
}

function parseResponse(resBody) {
  return {
    text:      resBody.choices?.[0]?.message?.content || null,
    toolCalls: _toolCalls(resBody.choices?.[0]?.message),
    tokensIn:  resBody.usage?.prompt_tokens      ?? 0,
    tokensOut: resBody.usage?.completion_tokens   ?? 0,
    // Mesmo vocabulário do adaptador Anthropic: `length` é corte no teto.
    stopReason: _STOP_REASONS[resBody.choices?.[0]?.finish_reason] ?? null,
  };
}

/** Folga para o raciocínio, que na OpenAI conta no mesmo teto da resposta. É a reserva inicial
 * que a documentação dela recomenda; só se paga o que o modelo usar. */
const REASONING_HEADROOM_TOKENS = 25_000;

/** `max_tokens` é descontinuado na OpenAI e recusado pelos modelos de raciocínio. */
function _officialRequest(systemPrompt, userMessage, model, maxTokens, providerOptions, providerConfig) {
  const request = buildRequest(systemPrompt, userMessage, model, maxTokens, providerOptions, providerConfig);
  const { max_tokens: visible, ...body } = request.body;
  return { ...request, body: { ...body, max_completion_tokens: visible + REASONING_HEADROOM_TOKENS } };
}

/** Modelo sem raciocínio tem teto menor que o pedido com folga e responde 400 dizendo qual é:
 * o mesmo pedido com esse teto, ou `null` quando a recusa é outra.
 * @param {any} sent @param {{status: number, body: any}} res */
function fitOutputLimit(sent, res) {
  if (res.status !== 400) return null;
  const limit = Number(/at most (\d+) completion tokens/.exec(String(res.body?.error?.message))?.[1]);
  return limit > 0 && limit < sent.max_completion_tokens ? { ...sent, max_completion_tokens: limit } : null;
}

/** Chat completions lê PDF como parte `file`, em base64. @param {Buffer} pdf @param {string} text */
function pdfUserContent(pdf, text) {
  const file = { filename: 'documento.pdf', file_data: `data:application/pdf;base64,${pdf.toString('base64')}` };
  return [{ type: 'file', file }, { type: 'text', text }];
}

const compatible = {
  buildRequest, parseResponse, retryableStatus, getRetryDelays, RETRY_STATUSES,
  // PDF é decisão por provedor: DeepSeek e servidor local não o recebem.
  supportsPdf: false,
  // Chat completions com `tools`; um servidor compatível que as recuse cai no plano único do Pergunte.
  supportsTools: true,
};

const official = {
  ...compatible, buildRequest: _officialRequest, supportsPdf: true, pdfUserContent, fitOutputLimit,
  // Sem streaming, o raciocínio deixa o socket calado mais que os 30 s padrão.
  minTimeoutMs: 120_000,
};

module.exports = { ...compatible, official };
