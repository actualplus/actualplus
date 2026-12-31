// @ts-check
'use strict';
// Módulo LLM unificado: Anthropic (Claude), OpenAI, DeepSeek e LLM customizado (local), com
// provedor principal e de reserva. Cliente HTTP com retry, sugestão de categorias e favorecidos, e as leituras dos e-mails.

const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const config = require('../../config/config.js');
const { request, log, warn, errMsg, formatAmount, accountCurrency, isTransferGroup,
        loadState, isProviderBackingOff, markProviderFailure, markProviderSuccess } = require('../../lib/utils.js');
const { loadActualAPI } = require('../../actual');
const { withDb } = require('../../actual/db.js');
const { resolveCategoryNames } = require('../../actual/categories.js');
const suggestionStore = require('./suggestion-store.js');
const { createLocaleContext } = require('../../lib/i18n.js');

const { adapterFor, llmConfigured, providerChain } = require('./providers.js');
const { validateReading } = require('./validate-reading.js');
const { modelCapabilities } = require('./models.js');
const { createExtractor } = require('./extract-statement.js');
const { providerErrorDetail } = require('./error-detail.js');
const { validateInput } = require('./tool-schema.js');
const { foldKeepSpaces } = require('../../lib/text.js');

/** Lê a resposta com o adaptador do provedor que RESPONDEU (a reserva pode falar outro formato).
 * @param {{provider?: string, body: any}} res */
function parseLlm(res) {
  return adapterFor(res.provider || config.llm.provider).parseResponse(res.body);
}

/** Contexto explícito ou a preferência confirmada — nunca um singleton mutável
 * entre requisições. @param {any} [context] */
function _llmContext(context) {
  if (context && typeof context.t === 'function') return context;
  return createLocaleContext(config.localization?.locale === 'en' ? 'en' : 'pt-BR');
}

const PROMPTS_DIR = path.join(__dirname, '..', '..', 'prompts');

/** Prompts pt-BR na raiz (compatibilidade) e variantes em `prompts/en/`.
 * @param {string} name @param {string} locale */
function _promptPath(name, locale) {
  return path.join(PROMPTS_DIR, locale === 'en' ? 'en' : '', name);
}

/** @param {string} name @param {string} locale */
function _readPrompt(name, locale) {
  return fs.readFileSync(_promptPath(name, locale), 'utf8').trimEnd();
}

/** Interpolação de uma passada: o texto inserido não é reescaneado.
 * @param {string} name @param {string} locale @param {Record<string, string>} values */
function _renderPrompt(name, locale, values) {
  return _readPrompt(name, locale).replace(/\{\{(\w+)\}\}/g, (_match, key) => {
    if (!(key in values)) throw new Error(`Prompt ${name}: missing ${key}`);
    return values[key];
  });
}

/** Identificador do prompt por conteúdo e idioma: nunca o texto do prompt.
 * Muda quando o arquivo muda, então versões antigas ficam distinguíveis.
 * @param {string} name @param {string} locale */
function _promptVersion(name, locale) {
  const hash = crypto.createHash('sha256')
    .update(`${locale}\n${_readPrompt(name, locale)}`).digest('hex').slice(0, 12);
  return `${name.replace(/\.prompt$/, '')}@${hash}`;
}

/** Uso informado pelo provedor; ausência é null, zero é zero.
 * @param {string} provider @param {any} body */
function _usoInformado(provider, body) {
  const usage = body?.usage;
  if (!usage || typeof usage !== 'object') return { tokensEntrada: null, tokensSaida: null };
  if (provider === 'anthropic') {
    const partes = [usage.input_tokens, usage.cache_creation_input_tokens,
      usage.cache_read_input_tokens].filter(valor => Number.isFinite(valor));
    return {
      tokensEntrada: partes.length > 0 ? partes.reduce((total, valor) => total + valor, 0) : null,
      tokensSaida: Number.isFinite(usage.output_tokens) ? usage.output_tokens : null,
    };
  }
  const entrada = Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens
    : Number.isFinite(usage.input_tokens) ? usage.input_tokens : null;
  const saida = Number.isFinite(usage.completion_tokens) ? usage.completion_tokens
    : Number.isFinite(usage.output_tokens) ? usage.output_tokens : null;
  return { tokensEntrada: entrada, tokensSaida: saida };
}

/** Custo só quando o provedor informa valor E moeda; sem os dois não há custo separável. */
/** @param {any} body */
function _custoInformado(body) {
  const usage = body?.usage ?? {};
  const valor = [usage.cost, usage.total_cost].find(item => Number.isFinite(item));
  const moeda = [usage.currency, usage.cost_currency]
    .find(item => typeof item === 'string' && /^[A-Za-z]{3}$/.test(item));
  if (!Number.isFinite(valor) || valor < 0 || !moeda) return null;
  return { valor, moeda: moeda.toUpperCase(), fonte: 'provedor' };
}

/** Código sanitizado de uma falha: nunca a mensagem do provedor. @param {any} erro */
function _codigoErro(erro) {
  const candidato = erro?.code ?? erro?.name ?? 'ERRO';
  const limpo = String(candidato).toUpperCase().replace(/[^A-Z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '').slice(0, 60);
  return limpo || 'ERRO';
}

// ─── CLIENTE ─────────────────────────────────────────────────────────────────

/**
 * Em 429/5xx, repete após a espera do adapter. Com `budget` (prazo total em ms,
 * esperas e chamadas contadas, compartilhado com o modelo alternativo e a reserva), a chamada
 * não passa do prazo: o tempo limite de cada tentativa é o que sobra, e nova
 * tentativa que não cabe devolve a última resposta.
 * @param {any} adapter @param {string} url @param {any} opts @param {any} body @param {{ms: number}} [budget]
 * @returns {Promise<any>} a resposta da última tentativa
 */
async function tryModel(adapter, url, opts, body, budget) {
  let res;
  for (let attempt = 0; attempt <= 2; attempt++) {
    const started = Date.now();
    const perTry = budget
      ? { ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 30_000, budget.ms), deadline: started + budget.ms }
      : opts;
    try { res = await request(url, perTry, body); }
    finally { if (budget) budget.ms -= Date.now() - started; }
    if (!adapter.retryableStatus(res.status)) break;
    const delays = adapter.getRetryDelays(res.status);
    if (budget && attempt < delays.length && delays[attempt] >= budget.ms) break;
    if (attempt < delays.length) {
      warn(`⚠️  LLM API ${res.status} (${body.model}) — aguardando ${delays[attempt] / 1000}s antes de retentar...`);
      if (budget) budget.ms -= delays[attempt];
      await new Promise(r => setTimeout(r, delays[attempt]));
    }
  }
  return res;
}

/** Teto de saída. Só se paga o que é usado; apertado, o raciocínio do modelo
 * comia o orçamento e a resposta parava no meio (menos sugestões devolvidas do que
 * as pedidas, sem erro). */
const MAX_OUTPUT_TOKENS = 4000;

/** Esforço por tarefa: classificar é mecânico; a leitura do e-mail é o texto
 * que alguém lê, 4 a 5 vezes por mês. */
const TASK_EFFORT = { classify: 'low', reading: 'medium', extract: 'low' };

/** Tempo limite (inatividade do socket) por tarefa. A chamada não é em
 * streaming: ler um PDF de várias páginas deixa o socket calado bem mais que os
 * 30 s padrão. As demais tarefas seguem no padrão. */
const TASK_TIMEOUT_MS = { extract: 180_000 };

/** Prazo total por tarefa (tentativas, esperas, modelo alternativo e provedor de reserva).
 * Timeout de socket não é repetido nessas tarefas: uma leitura travada falha em ~180 s, e não
 * em vários minutos com o bloqueio da pré-visualização preso. 429/529 ainda
 * repetem, dentro do prazo. */
const TASK_DEADLINE_MS = { extract: 240_000 };

/** Saldo mínimo do prazo para tentar o modelo alternativo ou a reserva: com menos, o timeout é
 * certo e esconderia o 429/529 real da primeira resposta. */
const FALLBACK_MIN_MS = 60_000;

/** A reserva entra por limite de uso (429) ou erro do servidor (5xx). 400/401/403/404 são erro
 * de requisição ou de chave: trocar de provedor não os conserta e esconderia o defeito.
 * @param {number} status */
const failoverStatus = status => status === 429 || status >= 500;

/** `tryModel`, repetido uma vez com o teto do modelo quando o provedor recusa o pedido por ele.
 * Devolve também o corpo que valeu.
 * @param {any} adapter @param {string} url @param {any} opts @param {any} body @param {{ms: number}} [budget] */
async function _postModel(adapter, url, opts, body, budget) {
  const res = await tryModel(adapter, url, opts, body, budget);
  const fitted = adapter.fitOutputLimit?.(body, res);
  if (!fitted) return { res, sent: body };
  return { res: await tryModel(adapter, url, opts, fitted, budget), sent: fitted };
}

/**
 * Opções da requisição pela CAPACIDADE do modelo, lida da API, nunca por
 * tabela de nomes:
 * - com `effort`: recebe o esforço da tarefa e decide quanto pensar (no Opus
 *   5.5 o raciocínio nem pode ser desligado); sem `effort` (Haiku 4.5), roda
 *   sem raciocínio;
 * - com saída estruturada e um `schema` pedido: a API garante o JSON — e, com
 *   `enum`, que a categoria exista. Compatível com OpenAI recebe só o pedido
 *   de objeto JSON, e só se o provedor o aceita (`conservativeCapabilities`: o servidor local,
 *   não — o pedido recusado derrubaria a chamada, e o prompt já pede JSON).
 * Capacidade desconhecida (API de modelos fora): nem `thinking` nem esforço —
 * todo modelo aceita a omissão, e o de raciocínio sempre ligado responde 400 a
 * `thinking: disabled`.
 * @param {string} model @param {'classify'|'reading'|'extract'} task @param {any} [schema]
 * @param {string} [provider]
 * @returns {Promise<{effort?: string, format?: any, json?: boolean}>}
 */
async function _modelOptions(model, task, schema, provider = 'anthropic') {
  if (provider !== 'anthropic') {
    const caps = await modelCapabilities(model, { provider });
    return schema && caps?.jsonObject ? { json: true } : {};
  }
  const caps = await modelCapabilities(model);
  if (!caps) return {};
  const format = schema && caps.structured_outputs?.supported ? { format: schema } : {};
  if (caps.effort?.supported) return { effort: TASK_EFFORT[task], ...format };
  return format;
}

/**
 * Uma chamada ao LLM: o modelo do provedor principal; em 429/5xx, o modelo alternativo dele
 * (cada um com as opções de raciocínio das SUAS capacidades); e, esgotados, o provedor de
 * reserva com o modelo dele — tudo dentro do prazo `budget`. Erro de rede e timeout também
 * passam para a reserva. O provedor em backoff é pulado. A resposta traz `provider` (quem
 * respondeu): é com o adaptador dele que ela se lê (`parseLlm`). Falha HTTP vai ao log com o
 * motivo saneado, que também volta em `detail`.
 * `user` é texto, a lista de blocos de conteúdo ou uma função do adaptador que a monta (o PDF
 * tem formato próprio em cada provedor); `maxTokens` troca o teto padrão.
 * `pdf` restringe a cadeia aos provedores que leem PDF.
 * `tools` e `messages` (turnos neutros, ver `llmToolLoop`) habilitam chamada de ferramentas e
 * substituem `user`; sem eles, a requisição é a de sempre.
 * `aoDespachar` avisa UMA vez, depois da preparação local e imediatamente antes do
 * primeiro POST: retry e fallback continuam sendo a mesma chamada lógica.
 * @param {{task: 'classify'|'reading'|'extract', system: string,
 *   user?: string|any[]|((adapter: any) => any[]), schema?: any,
 *   maxTokens?: number, pdf?: boolean, deadlineMs?: number, tools?: any[], messages?: any[],
 *   aoDespachar?: () => void}} req
 * @returns {Promise<{status: number, body: any, provider: string, model: string, detail?: string}>}
 */
async function llmRequest({ task, system, user = '', schema, maxTokens = MAX_OUTPUT_TOKENS,
  pdf = false, deadlineMs, tools, messages, aoDespachar }) {
  // Demo: nenhuma chamada a LLM sai da instalação pública.
  require('../../lib/demo.js').assertAvailable('llm');
  const chain = providerChain(config.llm).filter(entry => !pdf || entry.adapter.supportsPdf);
  const ready = chain.filter(entry => !isProviderBackingOff(entry.id));
  if (ready.length === 0) {
    // Cadeia vazia (nenhum provedor atende à tarefa, ex.: PDF sem suporte) é
    // configuração inválida; cadeia toda em backoff é bloqueio temporário.
    const emBackoff = chain.length > 0 && chain.every(entry => isProviderBackingOff(entry.id));
    const next = loadState().llmNextRetry;
    const eta  = next ? new Date(next).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '?';
    const erro = /** @type {Error & {code?: string}} */ (emBackoff
      ? new Error(`LLM em backoff por 429 persistente — próxima tentativa às ${eta}`)
      : new Error('Nenhum provedor de LLM configurado atende a esta chamada'));
    erro.code = emBackoff ? 'LLM_EM_BACKOFF' : 'CONFIGURACAO_INVALIDA';
    throw erro;
  }

  const total = deadlineMs ?? TASK_DEADLINE_MS[task];
  const budget = total ? { ms: total } : undefined;
  const enoughBudget = () => !(budget && budget.ms < FALLBACK_MIN_MS);

  /** @type {{status: number, body: any, provider: string, model: string, detail?: string}|null} */
  let last = null;
  /** @type {unknown} */
  let firstError = null;
  /** Um POST já foi iniciado nesta chamada lógica? Retry e fallback não zeram. */
  let despachado = false;
  for (const entry of ready) {
    if (last !== null || firstError !== null) {
      if (!enoughBudget()) break;
      warn(`⚠️  ${chain[0].id} indisponível — tentando o provedor de reserva ${entry.id}...`);
    }
    const { cfg, adapter } = entry;
    const attempt = async (/** @type {string} */ model) => {
      const options = {
        ...await _modelOptions(model, task, schema, entry.id),
        ...(tools?.length ? { tools } : {}),
        ...(messages ? { messages } : {}),
      };
      const content = typeof user === 'function' ? user(adapter) : user;
      const { url, headers, body } = adapter.buildRequest(system, content, model, maxTokens, options, cfg);
      // Fronteira do despacho: a preparação local (capacidades, prompt, requisição)
      // terminou; daqui em diante timeout, rede ou HTTP são tentativas reais.
      if (!despachado) { despachado = true; aoDespachar?.(); }
      const timeoutMs = Math.max(
        TASK_TIMEOUT_MS[task] ?? 0, adapter.minTimeoutMs ?? 0, cfg.timeoutMs ?? 0) || undefined;
      const { res, sent } = await _postModel(adapter, url, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        ...(timeoutMs ? { timeoutMs } : {}),
        // Repetir um timeout não faz o modelo (lento, local) responder mais rápido.
        ...(budget || entry.id === 'custom' || adapter.minTimeoutMs ? { noRetryTimeout: true } : {}),
      }, body, budget);
      const out = { status: res.status, body: res.body, provider: entry.id, model };
      if (res.status === 200) return out;
      const detail = providerErrorDetail(res.body, { status: res.status, sent, pdf });
      warn(`⚠️  LLM ${entry.id} (${model}) respondeu HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      return { ...out, detail };
    };

    let res;
    try {
      res = await attempt(cfg.model);
      const alt = cfg.fallbackModel;
      if (adapter.retryableStatus(res.status) && alt && alt !== cfg.model && enoughBudget()) {
        warn(`⚠️  ${cfg.model} indisponível (${res.status}) — tentando fallback ${alt}...`);
        res = await attempt(alt);
      }
    } catch (e) {
      // Rede, DNS, recusa e timeout: o provedor não respondeu. A reserva, se houver, assume.
      warn(`⚠️  ${entry.id} (${cfg.model}): ${errMsg(e)}`);
      firstError ??= e;
      continue;
    }

    if (res.status === 429) {
      const { backoffMin, count } = markProviderFailure(entry.id);
      warn(`⚠️  LLM ${entry.id} 429 persistente — backoff ${backoffMin}min (falha ${count})`);
    } else if (res.status === 200) {
      markProviderSuccess(entry.id);
    }
    last = res;
    if (res.status === 200) {
      log(`  🤖 LLM ${task}: ${entry.id}${entry.role === 'backup' ? ' (reserva)' : ''} · ${res.model}`);
      return res;
    }
    // Erro de requisição (400, chave inválida…): a reserva não o conserta.
    if (!failoverStatus(res.status)) return res;
  }

  if (last) return last;
  // Falha na preparação local, sem nenhum POST: não é chamada ao provedor.
  const erroSemDespacho = /** @type {any} */ (firstError);
  if (!despachado && erroSemDespacho && typeof erroSemDespacho === 'object'
    && !('code' in erroSemDespacho)) {
    try { erroSemDespacho.code = 'CONFIGURACAO_INVALIDA'; } catch { /* erro selado */ }
  }
  throw firstError;
}

// ─── LAÇO DE FERRAMENTAS ─────────────────────────────────────────────────────

/** Limites do laço de ferramentas (somente leitura). Cada um pode ser trocado por chamada. */
const TOOL_LOOP_LIMITS = {
  /** Caracteres do resultado de uma ferramenta enviados ao modelo; o excedente é cortado com aviso. */
  maxToolResultChars: 8_000,
  /** Chamadas executadas por rodada; as demais voltam como erro. */
  maxCallsPerRound: 8,
  /** Tokens (entrada + saída) somados das rodadas; passou, o laço para antes da próxima. */
  maxTotalTokens: 100_000,
};

/** @param {unknown} value @param {number} max @returns {{content: string, truncated: boolean}} */
function _toolResultText(value, max) {
  const full = typeof value === 'string' ? value : (JSON.stringify(value ?? null) ?? 'null');
  if (full.length <= max) return { content: full, truncated: false };
  return {
    content: `${full.slice(0, max)}\n[resultado truncado: ${max} de ${full.length} caracteres]`,
    truncated: true,
  };
}

/** Erro do prazo total do laço de ferramentas (`code: 'LLM_DEADLINE'`). @param {string} msg */
function _deadlineError(msg) {
  return Object.assign(new Error(msg), { code: 'LLM_DEADLINE' });
}

/**
 * Roda o handler limitado ao prazo que resta. Sem prazo, só o chama. Ao estourar, aborta o
 * `AbortSignal` entregue ao handler e lança `LLM_DEADLINE` (o handler pendente é abandonado).
 * @param {(input: any, signal: AbortSignal) => any} handler @param {any} input
 * @param {number|undefined} deadlineAt instante absoluto (ms) do fim do prazo
 */
async function _callWithDeadline(handler, input, deadlineAt) {
  if (deadlineAt === undefined) return handler(input, new AbortController().signal);
  const left = deadlineAt - Date.now();
  if (left <= 0) throw _deadlineError('LLM: prazo total esgotado antes de iniciar a ferramenta');
  const controller = new AbortController();
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = _deadlineError('LLM: prazo total esgotado durante a execução da ferramenta');
      controller.abort(err);
      reject(err);
    }, left);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => handler(input, controller.signal)), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Executa UMA chamada pedida pelo modelo. Ferramenta desconhecida, entrada fora do schema ou
 * handler que falha viram `isError`, para o modelo se corrigir. Só o prazo esgotado
 * (`LLM_DEADLINE`) lança, encerrando o laço.
 * @param {{id: string, name: string, input: any}} call
 * @param {{tools: any[], handlers: Record<string, (input: any, signal: AbortSignal) => any>,
 *   maxToolResultChars: number, deadlineAt?: number}} ctx
 * @returns {Promise<{content: string, isError: boolean, truncated: boolean}>}
 */
async function _runTool(call, ctx) {
  const { tools, handlers, maxToolResultChars: maxChars, deadlineAt } = ctx;
  const tool = tools.find(t => t.name === call.name);
  const handler = Object.hasOwn(handlers, call.name) ? handlers[call.name] : undefined;
  if (!tool || typeof handler !== 'function') {
    return { content: `Erro: ferramenta desconhecida "${call.name}"`, isError: true, truncated: false };
  }
  const invalid = validateInput(tool.inputSchema, call.input);
  if (invalid) return { content: `Erro: entrada inválida — ${invalid}`, isError: true, truncated: false };
  try {
    const { content, truncated } = _toolResultText(await _callWithDeadline(handler, call.input, deadlineAt), maxChars);
    return { content, isError: false, truncated };
  } catch (e) {
    if (/** @type {any} */ (e)?.code === 'LLM_DEADLINE') throw e;
    return { content: `Erro: ${errMsg(e)}`, isError: true, truncated: false };
  }
}

/**
 * Executa as chamadas de uma rodada, em ordem. Passando de `maxCalls`, as sobras não rodam mas
 * recebem resultado de erro (todo pedido precisa de resposta). Devolve os turnos `tool` e o rastro.
 * @param {any[]} calls @param {number} round @param {any} ctx  tools, handlers, limites
 */
async function _runRound(calls, round, ctx) {
  const turns = [];
  const trace = [];
  for (const [i, call] of calls.entries()) {
    const out = i < ctx.maxCallsPerRound
      ? await _runTool(call, ctx)
      : { content: `Erro: limite de ${ctx.maxCallsPerRound} chamadas por rodada excedido`, isError: true, truncated: false };
    turns.push({ role: 'tool', toolCallId: call.id, content: out.content, ...(out.isError ? { isError: true } : {}) });
    trace.push({
      round, id: call.id, name: call.name, input: call.input, ok: !out.isError,
      truncated: out.truncated, resultChars: out.content.length,
    });
  }
  return { turns, trace };
}

/**
 * Laço de ferramentas (somente leitura): chama o modelo, executa os `handlers[name](input)` que
 * ele pede, devolve os resultados e repete até a resposta final ou `maxRounds`.
 *
 * A conversa é guardada em turnos NEUTROS (`{role:'user', content}`, `{role:'assistant', text,
 * toolCalls, rawAssistant?}`, `{role:'tool', toolCallId, content, isError}`) e cada adaptador os converte para a
 * sua API a cada rodada. Por isso a troca de provedor (reserva) é transparente: cada rodada passa
 * por `llmRequest` (modelo alternativo, reserva, backoff, prazo) com o histórico inteiro, e a
 * reserva que assumiu uma rodada devolve a vez ao principal na seguinte, sem reiniciar a conversa.
 * `rawAssistant` (`{provider, content}`) é o conteúdo original do assistente, opaco para o laço: o
 * Anthropic o usa para devolver, inalterados e na ordem, os blocos de raciocínio assinados
 * (`thinking`, `redacted_thinking`) que a API exige junto do `tool_use`. Se a rodada seguinte for de
 * outro provedor (reserva), o adaptador dele ignora o campo e usa o turno neutro (texto + chamadas).
 * O prazo `deadlineMs` é total (todas as rodadas e as ferramentas): cada handler recebe como 2º
 * argumento um `AbortSignal` e roda limitado ao saldo do prazo; se o prazo acabar (antes de uma
 * rodada, antes de iniciar um handler ou com um handler pendente), o laço lança um `Error` com
 * `code: 'LLM_DEADLINE'` e nenhuma outra ferramenta inicia.
 *
 * Termina com `stopReason`: `end_turn` (resposta final), `max_rounds` (a última rodada ainda
 * pedia ferramentas, que não rodam) ou `token_limit` (tokens somados passaram de `maxTotalTokens`).
 * Sem pedido de ferramentas, vale o motivo normalizado do provedor: `max_tokens` (texto cortado)
 * e `refusal` (recusa, possivelmente com texto vazio) NÃO são respostas concluídas — o chamador
 * deve tratá-los (descartar ou repetir) em vez de usar `text`; `null` do provedor vira `end_turn`.
 * @param {{task: 'classify'|'reading'|'extract', system: string, messages: any[], tools: any[],
 *   handlers: Record<string, (input: any, signal: AbortSignal) => any>, maxRounds?: number, maxTokens?: number,
 *   deadlineMs?: number, maxToolResultChars?: number, maxCallsPerRound?: number, maxTotalTokens?: number,
 *   onRound?: (usage: {tokensIn: number, tokensOut: number}) => void}} req
 * @returns {Promise<{text: string, rounds: number, toolTrace: any[], tokensIn: number, tokensOut: number,
 *   provider: string, model: string, stopReason: string}>}
 */
async function llmToolLoop(req) {
  const { task, system, tools, handlers, maxRounds = 4, maxTokens, deadlineMs } = req;
  /** @type {any} */
  const ctx = { tools, handlers, ...TOOL_LOOP_LIMITS };
  for (const key of /** @type {const} */ (['maxToolResultChars', 'maxCallsPerRound'])) {
    if (req[key] !== undefined) ctx[key] = req[key];
  }
  const maxTotalTokens = req.maxTotalTokens ?? TOOL_LOOP_LIMITS.maxTotalTokens;
  const total = deadlineMs ?? TASK_DEADLINE_MS[task];
  const started = Date.now();
  if (total) ctx.deadlineAt = started + total;
  const messages = [...req.messages];
  /** @type {any[]} */
  const toolTrace = [];
  let tokensIn = 0;
  let tokensOut = 0;
  let rounds = 0;
  let text = '';
  let provider = '';
  let model = '';
  let stopReason = 'end_turn';

  while (rounds < maxRounds) {
    const remaining = total ? total - (Date.now() - started) : undefined;
    if (remaining !== undefined && remaining <= 0) {
      throw _deadlineError(`LLM: prazo total de ${total} ms esgotado após ${rounds} rodada(s) de ferramentas`);
    }
    const res = await llmRequest({
      task, system, messages, tools, ...(maxTokens ? { maxTokens } : {}),
      ...(remaining !== undefined ? { deadlineMs: remaining } : {}),
    });
    if (res.status !== 200) throw new Error(`LLM ${res.provider} (${res.model}) respondeu HTTP ${res.status}`);
    rounds++;
    ({ provider, model } = res);
    const parsed = parseLlm(res);
    tokensIn += parsed.tokensIn;
    tokensOut += parsed.tokensOut;
    req.onRound?.({ tokensIn: parsed.tokensIn, tokensOut: parsed.tokensOut });
    text = parsed.text ?? '';
    const calls = parsed.toolCalls ?? [];
    if (calls.length === 0) { stopReason = parsed.stopReason ?? 'end_turn'; break; }
    if (rounds >= maxRounds) { stopReason = 'max_rounds'; break; }
    if (tokensIn + tokensOut > maxTotalTokens) { stopReason = 'token_limit'; break; }
    messages.push({
      role: 'assistant', text: parsed.text ?? '', toolCalls: calls,
      ...(parsed.rawAssistant ? { rawAssistant: parsed.rawAssistant } : {}),
    });
    const { turns, trace } = await _runRound(calls, rounds, ctx);
    messages.push(...turns);
    toolTrace.push(...trace);
  }
  return { text, rounds, toolTrace, tokensIn, tokensOut, provider, model, stopReason };
}

/**
 * Resposta que não terminou por conta própria vira aviso, nunca silêncio:
 * cortada no teto (`max_tokens`) ou recusada pelos classificadores (`refusal`).
 * @param {string} label @param {{stopReason?: string|null, refusalCategory?: string|null}} parsed
 * @returns {boolean} true quando a resposta está incompleta
 */
function _incompleteResponse(label, parsed) {
  if (parsed.stopReason === 'max_tokens') {
    warn(`⚠️  ${label}: resposta cortada no limite de ${MAX_OUTPUT_TOKENS} tokens`);
    return true;
  }
  if (parsed.stopReason === 'refusal') {
    warn(`⚠️  ${label}: o modelo recusou (${parsed.refusalCategory || 'sem categoria'})`);
    return true;
  }
  return false;
}

// ─── SUGESTÃO DE CATEGORIAS ──────────────────────────────────────────────────

// Normaliza um rótulo de confiança livre para 'alta' | 'média' | 'baixa'.
// Default 'baixa' quando ausente/irreconhecível — gating conservador.
function _normalizeConfidence(raw) {
  const s = (raw || '').trim().toLowerCase();
  if (s.startsWith('alt') || s.startsWith('high')) return 'alta';
  if (s.startsWith('baix') || s.startsWith('low')) return 'baixa';
  if (s.startsWith('méd') || s.startsWith('med') || s === 'mid') return 'média';
  return 'baixa';
}

/**
 * Itens da resposta JSON `{"itens": [...]}`. Com saída estruturada (Anthropic)
 * o texto já é o JSON; nos compatíveis com OpenAI o modelo pode cercá-lo de
 * texto, então vale o primeiro objeto `{…}` do texto. JSON inválido ⇒ `[]`.
 * @param {string|null} text @returns {any[]}
 */
function _jsonItems(text) {
  if (!text) return [];
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed?.itens) ? parsed.itens : [];
  } catch {
    return [];
  }
}

/**
 * Esquema da saída estruturada: `{"itens": [{"n", <campo>, "confianca"}]}`.
 * `valores` fecha o campo numa lista (as categorias do orçamento) — com ela a
 * API nem deixa o modelo inventar categoria —, e `nulo` aceita `null` como
 * "sem sugestão", para o modelo não forçar um palpite.
 * @param {string} campo @param {string[]|null} valores @param {boolean} [nulo]
 */
function _itemsSchema(campo, valores, nulo = false) {
  const fechado = valores ? { type: 'string', enum: valores } : { type: 'string' };
  return {
    type: 'object',
    properties: {
      itens: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            n: { type: 'integer' },
            [campo]: nulo ? { anyOf: [fechado, { type: 'null' }] } : fechado,
            confianca: { type: 'string', enum: ['alta', 'media', 'baixa'] },
          },
          required: ['n', campo, 'confianca'],
          additionalProperties: false,
        },
      },
    },
    required: ['itens'],
    additionalProperties: false,
  };
}

/**
 * Sugestões de categoria da resposta JSON, mapeando o `n` (1-based) de volta à
 * transação. Item com número fora da lista, repetido (o primeiro vence), sem
 * categoria (`null` é "sem sugestão") ou com categoria fora de `allowed` é
 * descartado — a última guarda vale para provedor sem saída estruturada. Débito
 * só aceita categoria de `expense`: receita é para crédito, e o esquema não tem
 * como condicionar a lista ao sinal de cada item.
 * @param {string|null} text
 * @param {Array<{id:string,account:string,date:string,amount:number,notes:string,payee:string,payeeId?:string|null}>} uncategorized
 * @param {Set<string>|null} [allowed]
 * @param {Set<string>|null} [expense]
 * @param {any} [context]  contexto do idioma para a explicação de fallback
 */
function _parseCategorySuggestions(text, uncategorized, allowed = null, expense = null, context = null) {
  return _categorySuggestionsFrom(_jsonItems(text), uncategorized, allowed, expense, context);
}

/** O mesmo filtro de `_parseCategorySuggestions`, sobre itens já lidos (da
 * resposta ou do cache). @param {any[]} rawItems @param {any[]} uncategorized
 * @param {Set<string>|null} allowed @param {Set<string>|null} expense
 * @param {any} [context] */
function _categorySuggestionsFrom(rawItems, uncategorized, allowed, expense, context = null) {
  const items = [];
  const seen  = new Set();
  const noDescription = context ? context.t('llm:classify.noDescription') : 'sem descrição';
  for (const item of rawItems) {
    const idx = Number(item?.n);
    if (!Number.isInteger(idx) || idx < 1 || idx > uncategorized.length || seen.has(idx)) continue;
    const categoryName = typeof item.categoria === 'string' ? item.categoria.trim() : '';
    if (!categoryName || (allowed && !allowed.has(categoryName))) continue;
    const txn = uncategorized[idx - 1];
    if (expense && txn.amount < 0 && !expense.has(categoryName)) continue;
    seen.add(idx);
    items.push({
      id:          txn.id,
      account:     txn.account,
      amount:      txn.amount,
      payee:       txn.payee || '',
      payeeId:     txn.payeeId || null,
      description: suggestionStore.describeTxn(txn) || noDescription,
      categoryName,
      confidence:  _normalizeConfidence(item.confianca),
    });
  }
  return items;
}

/** Categorias visíveis por grupo, de despesa e de receita — o catálogo que o
 * prompt mostra e a lista fechada do esquema.
 * @returns {Promise<Array<{name: string, income: boolean, cats: string[]}>>} */
async function _categoryGroups() {
  if (config.actualBudget.directDbPath) {
    return withDb(db => {
      const groups = db.prepare(
        'SELECT id, name, is_income FROM category_groups WHERE tombstone = 0 AND hidden = 0'
      ).all();
      const catRows = db.prepare(
        'SELECT id, name, cat_group FROM categories WHERE tombstone = 0 AND hidden = 0'
      ).all();
      return groups.map(g => ({
        name: g.name, income: !!g.is_income, cats: catRows.filter(c => c.cat_group === g.id).map(c => c.name),
      }));
    });
  }
  const ab = await loadActualAPI();
  const groups = await ab.getCategoryGroups();
  return groups
    .filter(g => !g.hidden)
    .map(g => ({ name: g.name, income: !!g.is_income, cats: (g.categories || []).filter(c => !c.hidden).map(c => c.name) }));
}

/** @param {string} text */
const _fold = foldKeepSpaces;

/**
 * Catálogo da classificação. Categoria de transferência dentro do grupo técnico
 * fica de fora: transferência é o vínculo entre contas que o Actual registra,
 * não uma categoria que a IA escolhe — o movimento entre contas do titular fica
 * sem sugestão.
 * @param {Array<{name: string, income: boolean, cats: string[]}>} groups
 * @param {any} [context]
 */
function _classifyCatalog(groups, context = null) {
  const usable = groups
    .map(g => ({ ...g, cats: g.cats.filter(c => !(isTransferGroup(g.name) && _fold(c).includes('transfer'))) }))
    .filter(g => g.cats.length > 0);
  const expense = usable.filter(g => !g.income);
  const income = usable.filter(g => g.income);
  const list = (/** @type {typeof usable} */ gs) => gs.map(g => `${g.name}: ${g.cats.join(', ')}`).join('\n');
  const expenseHeading = context ? context.t('llm:classify.expenseHeading') : 'Categorias de despesa:';
  const incomeHeading = context ? context.t('llm:classify.incomeHeading') : 'Categorias de receita (só para valor positivo):';
  return {
    text: `${expenseHeading}\n${list(expense)}`
      + (income.length > 0 ? `\n\n${incomeHeading}\n${list(income)}` : ''),
    names: [...new Set(usable.flatMap(g => g.cats))],
    expenseNames: new Set(expense.flatMap(g => g.cats)),
  };
}

/**
 * O que Reserva, Investimentos e dívida querem dizer neste app, com o nome que
 * as categorias têm no orçamento (`categorias.*` da configuração). Só entra a
 * categoria que o catálogo oferece.
 * @param {Set<string>} offered @param {any} [context] @returns {string}
 */
function _pillarHints(offered, context = null) {
  const { savingsName, investmentName, debtNames } = resolveCategoryNames();
  const debts = debtNames.filter(name => offered.has(name));
  const line = (/** @type {string} */ key, /** @type {string} */ legacy, /** @type {string} */ name) =>
    context ? context.t(`llm:classify.${key}`, { name }) : `- ${name}: ${legacy}`;
  return [
    offered.has(savingsName) ? line('savingsHint', 'aplicação da reserva de emergência — CDB, Tesouro Direto.', savingsName) : '',
    offered.has(investmentName) ? line('investmentHint', 'investimento de crescimento — compra e venda de ações.', investmentName) : '',
    debts.length > 0 ? line('debtHint', 'prestação mensal de dívida.', debts.join(', ')) : '',
  ].filter(Boolean).map(line => `${line}\n`).join('');
}

/**
 * Pergunta ao LLM a categoria de `txns`. Devolve a resposta de cada transação
 * que veio com número válido e categoria do catálogo ou `null` (sem sugestão) —
 * a forma que o cache guarda —, ou `null` se a chamada falhou. A observação
 * (identificador da chamada/lote, modelo, versão do prompt, latência, uso
 * informado e custo informado) sai junto, para o trace gravar a chamada UMA vez.
 * @param {any[]} txns @param {ReturnType<typeof _classifyCatalog>} catalog @param {Set<string>} offered
 * @param {any} context @param {string} loteId
 * @returns {Promise<{answered: Array<{txn: any, categoria: string|null, confianca: string,
 *   modelo: string|null, versaoPrompt: string, chamadaId: string}>|null, observacao: any,
 *   semChamada?: {estado: string, motivo: string}}>}
 */
async function _askCategories(txns, catalog, offered, context, loteId) {
  const noDescription = context.t('llm:classify.noDescription');
  const txnLines = [context.t('llm:classify.columns'), ...txns.map((t, i) =>
    `${i + 1} | ${t.account} | ${t.date} | ${formatAmount(t.amount, accountCurrency(t.account))} | ${suggestionStore.describeTxn(t) || noDescription}`,
  )].join('\n');

  const promptName = 'classify-categories.prompt';
  const versaoPrompt = _promptVersion(promptName, context.locale);
  const systemPrompt = _renderPrompt(promptName, context.locale, {
    pillarHints: _pillarHints(offered, context),
    catalog: catalog.text,
  });

  const chamadaId = crypto.randomUUID();
  const inicio = Date.now();
  /** @param {{estado: string, motivo?: string|null, provider?: string|null,
   *   provedor?: string|null, modelo?: string|null, tokensEntrada?: number|null,
   *   tokensSaida?: number|null, custo?: any}} extra */
  const observacao = extra => ({
    chamadaId, loteId, iniciadaEm: new Date(inicio).toISOString(),
    terminadaEm: new Date().toISOString(), latenciaMs: Math.max(0, Date.now() - inicio),
    versaoPrompt, fonte: 'categorizacao_ia', ...extra,
  });

  let despachou = false;
  try {
    const res = await llmRequest({
      task: 'classify', system: systemPrompt, user: txnLines, schema: _itemsSchema('categoria', catalog.names, true),
      aoDespachar: () => { despachou = true; },
    });
    if (res.status !== 200) {
      warn(`⚠️  suggestCategories erro: HTTP ${res.status}`);
      return { answered: null, observacao: observacao({ estado: 'failed',
        motivo: `HTTP_${res.status}`, provedor: res.provider, modelo: res.model,
        tokensEntrada: null, tokensSaida: null, custo: null }) };
    }
    const parsed = parseLlm(res);
    const answered = [];
    const seen = new Set();
    for (const item of _jsonItems(parsed.text)) {
      const idx = Number(item?.n);
      if (!Number.isInteger(idx) || idx < 1 || idx > txns.length || seen.has(idx)) continue;
      const categoria = typeof item.categoria === 'string' ? item.categoria.trim() : null;
      if (categoria !== null && !offered.has(categoria)) continue;
      seen.add(idx);
      answered.push({ txn: txns[idx - 1], categoria, confianca: _normalizeConfidence(item.confianca),
        modelo: res.model, versaoPrompt, chamadaId });
    }
    if (_incompleteResponse('suggestCategories', parsed)) {
      warn(`⚠️  suggestCategories: ${txns.length - answered.length} de ${txns.length} ficaram sem resposta`);
    }
    // Uso e custo são os da resposta SELECIONADA (retry/fallback descartados):
    // cobrem só essa resposta; a chamada lógica continua sendo uma.
    const uso = _usoInformado(res.provider, res.body);
    return { answered, observacao: observacao({
      estado: answered.length < txns.length ? 'partial' : 'ok', motivo: null,
      provedor: res.provider, modelo: res.model, ...uso,
      custo: _custoInformado(res.body) }) };
  } catch (e) {
    warn(`⚠️  suggestCategories exceção: ${errMsg(e)}`);
    // Backoff total ou configuração inválida falham antes de qualquer POST:
    // a etapa preserva estado e motivo, mas não é chamada ao provedor.
    if (!despachou) {
      return { answered: null, observacao: null,
        semChamada: { estado: 'failed', motivo: _codigoErro(e) } };
    }
    return { answered: null, observacao: observacao({ estado: 'failed',
      motivo: _codigoErro(e), provedor: null, modelo: null,
      tokensEntrada: null, tokensSaida: null, custo: null }) };
  }
}

/** Cache de sugestões; ilegível vale vazio, com aviso (e é regravado na próxima resposta). */
function _readSuggestionCache() {
  try {
    return suggestionStore.readSuggestions();
  } catch (e) {
    warn(`⚠️  cache de sugestões ilegível, seguindo sem ele: ${errMsg(e)}`);
    return {};
  }
}

// Retorna sugestões estruturadas de categoria para transações sem categoria, ou
// null se não houver API key / nada a sugerir / falha. Cada item:
// { id, account, amount, description, categoryName, confidence }. Só vai ao
// LLM a transação que o cache ainda não respondeu (`suggestion-store.js`).
// `opcoes.onObservacao` recebe a chamada real (ou null quando só houve cache) e
// a origem de cada lançamento, para o trace observar sem mudar a decisão.
async function suggestCategories(uncategorized, context = null, opcoes = {}) {
  if (!llmConfigured(config.llm) || uncategorized.length === 0) return null;

  const ctx = _llmContext(context);
  const catalog = _classifyCatalog(await _categoryGroups(), ctx);
  const offered = new Set(catalog.names);
  const cache = _readSuggestionCache();
  const fresh = uncategorized.filter(t => !suggestionStore.lookupSuggestion(cache, t));
  const loteId = crypto.randomUUID();
  /** @type {any} */
  let chamada = null;
  /** @type {any} */
  let semChamada = null;
  const respondidas = new Set();
  if (fresh.length > 0) {
    const resultado = await _askCategories(fresh, catalog, offered, ctx, loteId);
    chamada = resultado.observacao;
    semChamada = resultado.semChamada ?? null;
    for (const item of resultado.answered ?? []) respondidas.add(item.txn.id);
    if (resultado.answered && resultado.answered.length > 0) {
      try { suggestionStore.saveSuggestions(cache, resultado.answered); } catch (e) {
        warn(`⚠️  cache de sugestões não gravado: ${errMsg(e)}`);
      }
    }
  }
  const rawItems = uncategorized.flatMap((t, i) => {
    const entry = suggestionStore.lookupSuggestion(cache, t);
    return entry ? [{ n: i + 1, categoria: entry.categoria, confianca: entry.confianca }] : [];
  });
  if (typeof opcoes.onObservacao === 'function') {
    /** @type {Record<string, any>} */
    const origens = {};
    for (const t of uncategorized) {
      const entry = suggestionStore.lookupSuggestion(cache, t);
      if (respondidas.has(t.id)) {
        origens[t.id] = { origem: 'provider', chamadaId: chamada?.chamadaId ?? null,
          modelo: chamada?.modelo ?? null, versaoPrompt: chamada?.versaoPrompt ?? null };
      } else if (entry) {
        origens[t.id] = { origem: 'cache', chamadaId: entry.chamadaId ?? null,
          modelo: entry.modelo ?? null, versaoPrompt: entry.versaoPrompt ?? null };
      } else {
        origens[t.id] = { origem: 'none', chamadaId: null, modelo: null, versaoPrompt: null };
      }
    }
    opcoes.onObservacao({ chamada, origens, ...(semChamada ? { semChamada } : {}) });
  }
  const items = _categorySuggestionsFrom(rawItems, uncategorized, offered, catalog.expenseNames, ctx);
  return items.length > 0 ? items : null;
}

// ─── SUGESTÃO DE BENEFICIÁRIO (payee) ────────────────────────────────────────
// Complementa suggestCategories: para transações de cartão sem beneficiário
// (imported_payee vazio) que a Camada 1/2 determinística (regras `payee_name`
// no Actual + denylist de ruído bancário) não resolveu, pede ao LLM que
// identifique o favorecido a partir de `notes` — casando com favorecidos já
// existentes quando possível, e respondendo "desconhecido" em vez de inventar
// quando `notes` é anotação pessoal sem comerciante inferível.

/**
 * Sugestões de favorecido da resposta JSON. "desconhecido" (qualquer grafia) é
 * descartado — nunca vira uma sugestão.
 * @param {string|null} text
 * @param {Array<{id:string,account:string,date:string,amount:number,notes:string}>} candidates
 */
function _parsePayeeSuggestions(text, candidates) {
  const items = [];
  const seen  = new Set();
  for (const item of _jsonItems(text)) {
    const idx = Number(item?.n);
    if (!Number.isInteger(idx) || idx < 1 || idx > candidates.length || seen.has(idx)) continue;
    const payeeName = typeof item.favorecido === 'string' ? item.favorecido.trim() : '';
    if (!payeeName || /^(?:desconhecid[oa]|unknown)$/i.test(payeeName)) continue;
    seen.add(idx);
    const txn = candidates[idx - 1];
    items.push({
      id:         txn.id,
      account:    txn.account,
      amount:     txn.amount,
      notes:      txn.notes || '',
      payeeName,
      confidence: _normalizeConfidence(item.confianca),
    });
  }
  return items;
}

// ─── CACHE DAS SUGESTÕES DE FAVORECIDO ──────────────────────────────────────
// A revisão de favorecidos é pedida a cada abertura de Transações e a cada
// varredura do dia com o MESMO conjunto de candidatos. A resposta do LLM só
// depende do conteúdo dos candidatos, da lista de favorecidos existente, do
// idioma (o prompt e os cabeçalhos mudam com ele, e o locale é recarregado em
// Configuração sem reiniciar o daemon) e de TODA a seção `llm` da config (o
// provedor, os modelos, o de reserva, a URL, o esforço e as flags também são
// recarregados sem reiniciar, e a resposta muda com eles). Por isso a chave
// carrega uma impressão da config inteira, não campos avulsos: campo novo em
// `llm` entra na chave sozinho, sem repetir aqui a lista que já envelheceu três
// vezes (locale, modelo, URL). O cache é do processo e não guarda null/erro nem
// resposta incompleta — uma falha ou um corte no teto podem ser tentados de novo
// na próxima abertura.
const PAYEE_CACHE_LIMIT = 50;
/** @type {Map<string, Array<{id:string,account:string,amount:number,notes:string,payeeName:string,confidence:string}>>} */
const _payeeSuggestionCache = new Map();
/** Uma promessa em voo por chave: GETs simultâneos não repetem a consulta. */
/** @type {Map<string, Promise<any>>} */
const _payeeSuggestionsInFlight = new Map();

/** JSON com as chaves ordenadas em qualquer nível: a impressão não pode mudar
 * só porque a ordem das propriedades mudou. @param {any} value */
function _stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(_stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map(k => `${JSON.stringify(k)}:${_stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Impressão da seção `llm` já resolvida. O segredo entra no hash e nunca
 * aparece em texto na chave (nem em log). @param {any} llm */
function _llmFingerprint(llm) {
  return crypto.createHash('sha256').update(_stableJson(llm)).digest('hex');
}

/** @param {Array<{id:string,account:string,date:string,amount:number,notes?:string}>} candidates
 * @param {string} payeeList @param {string} locale @param {any} llm */
function _payeeCacheKey(candidates, payeeList, locale, llm) {
  return JSON.stringify({
    locale,
    llm: _llmFingerprint(llm),
    payees: payeeList,
    candidates: candidates.map(t => [t.id, t.account, t.date, t.amount, t.notes || '']),
  });
}

/** @param {Array<{id:string,account:string,amount:number,notes:string,payeeName:string,confidence:string}>} items */
function _copyPayeeSuggestions(items) {
  return items.map(item => ({ ...item }));
}

/** @param {Array<{id:string,account:string,date:string,amount:number,notes:string}>} candidates
 * @param {any} ctx @param {string} payeeList
 * @returns {Promise<{items: Array<{id:string,account:string,amount:number,notes:string,payeeName:string,confidence:string}>|null, complete: boolean}>}
 *   `complete` false quando a resposta não terminou por conta própria: os itens
 *   voltam ao chamador, mas não podem ser guardados como se fossem a resposta
 *   final — os lançamentos omitidos nunca seriam tentados de novo. */
async function _askPayees(candidates, ctx, payeeList) {
  const txnLines = [ctx.t('llm:classify.payeeColumns'),
    ...candidates.map((t, i) =>
      `${i + 1} | ${t.account} | ${t.date} | ${formatAmount(t.amount, accountCurrency(t.account))} | ${t.notes || ctx.t('llm:classify.noDescription')}`,
    )].join('\n');

  const systemPrompt = _renderPrompt('classify-payees.prompt', ctx.locale, { payeeList });

  try {
    const res = await llmRequest({
      task: 'classify', system: systemPrompt, user: txnLines, schema: _itemsSchema('favorecido', null),
    });
    if (res.status !== 200) { warn(`⚠️  suggestPayees erro: HTTP ${res.status}`); return { items: null, complete: false }; }
    const parsed = parseLlm(res);
    const items  = _parsePayeeSuggestions(parsed.text, candidates);
    const complete = !_incompleteResponse('suggestPayees', parsed);
    if (!complete) {
      warn(`⚠️  suggestPayees: ${candidates.length - items.length} de ${candidates.length} ficaram sem sugestão`);
    }
    return { items: items.length > 0 ? items : null, complete };
  } catch (e) {
    warn(`⚠️  suggestPayees exceção: ${errMsg(e)}`);
    return { items: null, complete: false };
  }
}

// Retorna sugestões estruturadas de beneficiário para transações sem payee, ou
// null se não houver API key / nada a sugerir / falha. Cada item:
// { id, account, amount, notes, payeeName, confidence }.
// @param {Array<{id:string,account:string,date:string,amount:number,notes:string}>} candidates
// @param {any} [context]
async function suggestPayees(candidates, context = null) {
  if (!llmConfigured(config.llm) || candidates.length === 0) return null;

  const ctx = _llmContext(context);
  let existingPayees;
  if (config.actualBudget.directDbPath) {
    existingPayees = withDb(db => db.prepare(
      "SELECT DISTINCT name FROM payees WHERE tombstone = 0 AND name IS NOT NULL AND name != '' ORDER BY name"
    ).all().map(r => r.name));
  } else {
    const ab     = await loadActualAPI();
    const payees = await ab.getPayees();
    existingPayees = payees.filter(p => p.name).map(p => p.name);
  }
  // Cap de tamanho de prompt — lista de favorecidos pode crescer sem limite.
  const payeeList = existingPayees.slice(0, 500).join(', ');
  const key = _payeeCacheKey(candidates, payeeList, ctx.locale, config.llm);

  const cached = _payeeSuggestionCache.get(key);
  if (cached) return _copyPayeeSuggestions(cached);
  const inFlight = _payeeSuggestionsInFlight.get(key);
  if (inFlight) return inFlight;

  const work = _askPayees(candidates, ctx, payeeList).then(({ items, complete }) => {
    if (items && complete) {
      _payeeSuggestionCache.set(key, items);
      if (_payeeSuggestionCache.size > PAYEE_CACHE_LIMIT) {
        _payeeSuggestionCache.delete(_payeeSuggestionCache.keys().next().value);
      }
    }
    return items;
  }).finally(() => { _payeeSuggestionsInFlight.delete(key); });
  _payeeSuggestionsInFlight.set(key, work);
  return work;
}

// ─── LEITURAS DE E-MAIL ──────────────────────────────────────────────────────

/** Regras de domínio comuns aos prompts (antecipar receita, "suficiente", tendência).
 * @param {string} locale */
function _domainRules(locale) {
  return _readPrompt('regras-dominio.prompt', locale);
}

/** Leituras de e-mail: o prompt de cada uma e o nome que ela tem no e-mail e no log. */
const READINGS = {
  weekly:  { prompt: 'weekly.prompt',  label: 'Leitura da semana' },
  monthly: { prompt: 'monthly.prompt', label: 'Leitura do mês' },
  annual:  { prompt: 'annual.prompt', label: 'Leitura do ano' },
};

/**
 * Leitura de e-mail (semanal, Executivo mensal ou Revisão anual): o LLM escolhe e liga fatos
 * que o app já calculou. O texto só volta se cada número dele estiver nos fatos
 * (`validateReading`); senão o e-mail sai sem o bloco. Nunca lança — o e-mail
 * não pode depender do LLM.
 * @param {'weekly'|'monthly'|'annual'} kind
 * @param {string} facts  linhas de fato, os valores já formatados
 * @param {any} [context]  contexto do e-mail; sem ele, a preferência confirmada
 * @returns {Promise<{reading: string|null, tokensIn: number, tokensOut: number}>}
 */
async function generateReading(kind, facts, context = null) {
  const none = { reading: null, tokensIn: 0, tokensOut: 0 };
  if (!llmConfigured(config.llm)) return none;
  const { prompt, label } = READINGS[kind];
  const ctx = _llmContext(context);
  try {
    const system = _renderPrompt(prompt, ctx.locale, { regrasDominio: _domainRules(ctx.locale) });
    const factsLabel = ctx.t('llm:reading.factsLabel');
    const res = await llmRequest({ task: 'reading', system, user: `${factsLabel}:\n${facts}` });
    if (res.status !== 200) {
      warn(`⚠️  ${label}: LLM HTTP ${res.status}${res.detail ? ` — ${res.detail}` : ''}`);
      return none;
    }
    const parsed = parseLlm(res);
    const { text, tokensIn, tokensOut } = parsed;
    // Cortada no meio de uma frase ainda passaria na checagem de números.
    if (_incompleteResponse(label, parsed)) return { reading: null, tokensIn, tokensOut };
    const checked = validateReading(text, facts, { locale: ctx.locale });
    if (checked.ok === false) {
      warn(`⚠️  ${label} descartada: ${checked.reason}`);
      return { reading: null, tokensIn, tokensOut };
    }
    return { reading: checked.text, tokensIn, tokensOut };
  } catch (e) {
    warn(`⚠️  ${label} não gerada: ${errMsg(e)}`);
    return none;
  }
}

/** PDF (extrato de dívida, holerite ou extrato do FGTS) → JSON ainda não validado. Só lê PDF o
 * provedor da cadeia que o suporta (Anthropic e OpenAI): principal sem PDF e reserva com PDF
 * segue pela reserva; sem nenhum, a extração avisa em vez de quebrar. A resposta é lida pelo
 * adaptador de quem respondeu. @param {'statement'|'payslip'|'fgts'} document */
function _pdfExtractor(document) {
  return createExtractor({
    request: req => llmRequest({ ...req, pdf: true }),
    adapter: {
      get supportsPdf() { return providerChain(config.llm).some(entry => entry.adapter.supportsPdf); },
      pdfUserContent: (/** @type {Buffer} */ pdf, /** @type {string} */ text) =>
        (/** @type {any} */ chosen) => chosen.pdfUserContent(pdf, text),
      parseResponse: (/** @type {any} */ body, /** @type {any} */ res) => adapterFor(res?.provider || 'anthropic').parseResponse(body),
    },
    provider: () => config.llm.provider,
    document,
  });
}

const extractDebtStatement = _pdfExtractor('statement');
const extractPayslip = _pdfExtractor('payslip');
const extractFgtsStatement = _pdfExtractor('fgts');

module.exports = {
  llmRequest, llmToolLoop, TOOL_LOOP_LIMITS, parseLlm, extractDebtStatement, extractPayslip, extractFgtsStatement, suggestCategories, suggestPayees, generateReading,
  _parseCategorySuggestions, _parsePayeeSuggestions, _normalizeConfidence,
  _payeeCacheKey, MAX_OUTPUT_TOKENS,
};
