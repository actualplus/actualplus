// @ts-check
'use strict';
// Motivo de uma falha HTTP de provedor de LLM, pronto para o log. Só passa o que está na lista de
// palavras conhecidas de erro: número, data, nome e qualquer outra coisa vira `…`, porque um valor
// curto repetido do pedido não se distingue do texto do provedor por comparação.

const { foldKeepSpaces } = require('../../lib/text.js');

const DETAIL_MAX = 300;
/** Trecho da mensagem que se examina antes de truncar. */
const SCAN_MAX = 1_000;
/** Campos do pedido que são estrutura, não conteúdo. */
const STRUCTURAL = new Set(['role', 'type', 'model', 'name', 'id', 'tool_call_id', 'media_type']);
/** @param {string} list */
const _words = list => new Set(list.split(/\s+/));
/** Nomes de parâmetro da API: ficam mesmo quando o pedido os cita. */
const PARAMS = _words(`max_tokens max_completion_tokens max_output_tokens temperature top_p
  reasoning_effort response_format tool_choice parallel_tool_calls json_object json_schema
  file_data image_url input_schema stop_sequences`);
/** Palavras de ligação: ficam mesmo quando o pedido as usa. */
const GRAMMAR = _words(`a an and are at be been but by can cannot could did do does doesn don for
  from has have if in into is isn it its must no not of on or please s should t than that the
  their then there these this those to too was were when which while with within without would
  you your`);
/** Vocabulário de erro: fica quando o pedido não usa a mesma palavra. */
const VOCABULARY = _words(`access allowed api argument array authentication available bad balance
  billing body chat completion completions content context credential credentials currently data
  denied deprecated endpoint engine error exceeded exists expected failed failure field file
  format found function functions got here image input instead insufficient internal invalid json
  key large length limit long many maximum message messages minimum missing model models more
  name object off only option organization output overloaded parameter parameters permission
  problem provided quota rate reached reasoning received request required response retry role
  schema server service size string support supported supports temporarily timeout token tokens
  tool tools try type unavailable unknown unrecognized unsupported use used value values verify
  window`);

/** Textos de conteúdo do pedido; o base64 do documento fica de fora.
 * @param {any} value @param {string[]} [out] @returns {string[]} */
function _sentTexts(value, out = []) {
  if (typeof value === 'string') {
    if (!value.startsWith('data:')) out.push(value);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (!STRUCTURAL.has(key) && key !== 'data') _sentTexts(item, out);
    }
  }
  return out;
}

/** Palavras do conteúdo enviado, sem acento e sem caixa. @param {any} sent */
function _sentWords(sent) {
  return new Set(foldKeepSpaces(_sentTexts(sent).join('\n')).split(/[^\p{L}\p{N}_]+/u));
}

/** @param {string} word @param {Set<string>} sent */
function _safeWord(word, sent) {
  const key = word.toLowerCase();
  return PARAMS.has(key) || GRAMMAR.has(key) || (VOCABULARY.has(key) && !sent.has(key));
}

/** A mensagem só com as palavras conhecidas; o resto vira `…`.
 * @param {string} message @param {Set<string>} sent */
function _redactMessage(message, sent) {
  // Com o `split` capturando, os índices ímpares são palavras e os pares, o que há entre elas.
  return message.split(/([\p{L}\p{M}\p{N}_]+)/u).map((part, i) => {
    if (i % 2) return _safeWord(part, sent) ? part : '…';
    return part.replace(/[^\s.,:;'"`()[\]{}<>=/|?!-]/g, '');
  }).join('').replace(/…(?:[\s.,:/-]*…)+/g, '…');
}

/** Tipo, código ou parâmetro: identificador feito só de palavras conhecidas (índice à parte).
 * @param {unknown} value @param {Set<string>} sent @returns {value is string} */
function _safeIdentifier(value, sent) {
  if (typeof value !== 'string' || !/^[\w.[\]-]{1,60}$/.test(value)) return false;
  if (PARAMS.has(value)) return true;
  if (sent.has(value.toLowerCase())) return false;
  return value.replace(/\[\d{1,3}\]/g, '').split(/[.-]/).every(piece => PARAMS.has(piece)
    || piece.split('_').every(word => GRAMMAR.has(word) || VOCABULARY.has(word)));
}

/** Objeto de erro nas formas de OpenAI, Anthropic e servidores compatíveis.
 * @param {any} body @returns {{type?: unknown, code?: unknown, param?: unknown, message: string}} */
function _errorFields(body) {
  const err = body?.error ?? body;
  if (typeof err === 'string') return { message: err };
  const raw = err?.message ?? err?.detail;
  // Validação em lista (FastAPI): só as mensagens; `input` ecoa o pedido.
  const message = Array.isArray(raw) ? raw.map(item => item?.msg).filter(Boolean).join('; ') : raw;
  return {
    type: err?.type, code: err?.code, param: err?.param,
    message: typeof message === 'string' ? message : '',
  };
}

/**
 * @param {any} body  corpo da resposta de erro
 * @param {{status?: number, sent?: any, pdf?: boolean}} [context]
 *   `sent`: corpo do pedido; `pdf`: a mensagem pode citar o texto do documento
 * @returns {string} `tipo código parâmetro: mensagem`, numa linha e truncado
 */
function providerErrorDetail(body, { status, sent, pdf = false } = {}) {
  const fields = _errorFields(body);
  const words = _sentWords(sent);
  const head = [fields.type, fields.code, fields.param]
    .filter(value => _safeIdentifier(value, words))
    .join(' ');
  // Em 401/403 a mensagem costuma citar a chave em pedaços: ficam só tipo e código.
  let message = status === 401 || status === 403 ? '' : fields.message.slice(0, SCAN_MAX);
  // No PDF não há com o que comparar o eco: vale só o que vem antes de qualquer citação.
  if (pdf) message = message.split(/[:"'`\n]/)[0] ?? '';
  const detail = [head, _redactMessage(message, words)].filter(Boolean).join(': ');
  return detail.replace(/\s+/g, ' ').trim().slice(0, DETAIL_MAX);
}

module.exports = { providerErrorDetail };
