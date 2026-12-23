// @ts-check
'use strict';
// Anthropic Messages API provider.
// Exports buildRequest, parseResponse, retryableStatus.

const config = require('../../config/config.js');

const PROVIDER_ID = 'anthropic';

const RETRY_STATUSES = new Set([429, 500, 503, 529]);
const RETRY_DELAYS   = { 429: [10000, 30000], 529: [10000, 30000], 500: [2000, 5000], 503: [2000, 5000] };

function retryableStatus(statusCode) {
  return RETRY_STATUSES.has(statusCode);
}

function getRetryDelays(statusCode) {
  return RETRY_DELAYS[statusCode] ?? [2000, 5000];
}

/** `output_config` junta esforço e saída estruturada; sem nenhum dos dois, não vai.
 * @param {{effort?: string, format?: any}} o */
function _outputConfig(o) {
  const out = {
    ...(o.effort ? { effort: o.effort } : {}),
    ...(o.format ? { format: { type: 'json_schema', schema: o.format } } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Ferramentas neutras `{name, description, inputSchema}` no formato do Messages API.
 * @param {Array<{name: string, description: string, inputSchema: any}>} tools */
function _toolDefs(tools) {
  return tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
}

/** Turnos neutros (`user`, `assistant` com `toolCalls`, `tool`) no formato do Messages API:
 * resultados de ferramenta consecutivos vão juntos numa única mensagem de usuário.
 * @param {any[]} messages */
function _messages(messages) {
  /** @type {any[]} */
  const out = [];
  for (const m of messages) {
    if (m.role === 'assistant') {
      // Raciocínio assinado precisa voltar inalterado: o turno original vai como veio, mas só se
      // foi este provedor que o produziu (blocos de outro provedor não valem aqui).
      const blocks = m.rawAssistant?.provider === PROVIDER_ID ? m.rawAssistant.content : [
        ...(m.text ? [{ type: 'text', text: m.text }] : []),
        ...(m.toolCalls || []).map((/** @type {any} */ c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })),
      ];
      out.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      const block = {
        type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}),
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content) && prev.content[0]?.type === 'tool_result') {
        prev.content.push(block);
      } else out.push({ role: 'user', content: [block] });
    } else out.push({ role: 'user', content: m.content });
  }
  return out;
}

/** @param {string|null} systemPrompt @param {any} userMessage @param {string} model @param {number} maxTokens
 * @param {any} [providerOptions]  `tools` e `messages` (turnos neutros; substituem `userMessage`) habilitam o laço de ferramentas
 * @param {{apiKey?: string}} [providerConfig]  o provedor da chamada; sem ele, o principal */
function buildRequest(systemPrompt, userMessage, model, maxTokens, providerOptions = {}, providerConfig = config.llm) {
  return {
    url: 'https://api.anthropic.com/v1/messages',
    headers: {
      'x-api-key':         providerConfig.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: {
      model,
      max_tokens: maxTokens,
      system:     systemPrompt ? [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }] : undefined,
      messages:   providerOptions.messages ? _messages(providerOptions.messages) : [{ role: 'user', content: userMessage }],
      ...(providerOptions.tools?.length ? { tools: _toolDefs(providerOptions.tools) } : {}),
      output_config: _outputConfig(providerOptions),
    },
  };
}

/** O Messages API lê PDF como bloco `document` (base64). @param {Buffer} pdf @param {string} text */
function pdfUserContent(pdf, text) {
  return [
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } },
    { type: 'text', text },
  ];
}

function parseResponse(resBody) {
  const text = (resBody.content || [])
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim();
  const toolCalls = (resBody.content || [])
    .filter(block => block.type === 'tool_use')
    .map(block => ({ id: block.id, name: block.name, input: block.input ?? {} }));
  return {
    text:       text || null,
    toolCalls,
    // Conteúdo original do assistente (inclui `thinking` com `signature` e `redacted_thinking`),
    // opaco para o laço; só este adaptador o relê, na rodada seguinte, para reenviá-lo inalterado.
    rawAssistant: { provider: PROVIDER_ID, content: resBody.content || [] },
    // `input_tokens` não inclui o prefixo em cache (o system vai com
    // cache_control): a entrada processada é a soma dos três.
    tokensIn:   (resBody.usage?.input_tokens ?? 0)
      + (resBody.usage?.cache_creation_input_tokens ?? 0)
      + (resBody.usage?.cache_read_input_tokens ?? 0),
    tokensOut:  resBody.usage?.output_tokens ?? 0,
    stopReason: resBody.stop_reason ?? null,
    // Só existe em `refusal`: o classificador que recusou (cyber, bio…).
    refusalCategory: resBody.stop_details?.category ?? null,
  };
}

module.exports = {
  buildRequest, parseResponse, retryableStatus, getRetryDelays, RETRY_STATUSES,
  supportsPdf: true, supportsTools: true, pdfUserContent,
};
