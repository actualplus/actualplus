'use strict';
// @ts-check
const fs = require('node:fs');
const path = require('node:path');
const { validatePlan, summarizeResult } = require('../actual/pergunte.js');
const { narrationFacts, checkedNarrative, unsignedSpending, moneyValues, brl, usd, isPlain } = require('./pergunte-facts.js');
const { createToolbox, executePlan, wirePlan, sourceOf } = require('./pergunte-tools.js');
const { createConversations, ID_FORMAT } = require('./pergunte-conversas.js');
const { loadCatalogs } = require('./ferramentas/catalogos.js');
const { fontesExtras } = require('./ferramentas/fontes.js');
const { getDb } = require('../lib/db.js');

/** Sobe quando o que o modelo recebe muda: o aceite anterior deixa de valer. */
const CONSENT_VERSION = 4;
/** O navegador desiste em 45 s (web/pergunte.js): o servidor reparte um orçamento menor entre classificação, nova tentativa e redação. */
const QUESTION_BUDGET_MS = 40000;
const CLASSIFY_MS = 30000;
const NARRATE_MS = 20000;
const MIN_CALL_MS = 5000;
const MAX_HISTORY = 6;
const MAX_QUESTION = 1000;
const MAX_SUMMARY_ROWS = 5;
const MAX_ROUNDS = 4;
const TOOL_MAX_TOKENS = 1000;
const MAX_TURN_NOTE = 700;
const STATE_KINDS = ['recurring', 'allowance'];
const onlyKeys = (value, keys) => isPlain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const intOrNull = value => value === null || Number.isSafeInteger(value);

function validSummary(summary) {
  return onlyKeys(summary, ['total', 'count', 'rows']) && intOrNull(summary.total) && intOrNull(summary.count)
    && Array.isArray(summary.rows) && summary.rows.length <= MAX_SUMMARY_ROWS
    && summary.rows.every(row => onlyKeys(row, ['label', 'amount']) && typeof row.label === 'string'
      && row.label.length <= 120 && Number.isSafeInteger(row.amount));
}

function normalizeHistory(history) {
  if (!Array.isArray(history) || history.length > MAX_HISTORY) throw new Error('invalid_request');
  for (const item of history) {
    if (!onlyKeys(item, ['question', 'plan', 'summary']) || typeof item.question !== 'string' || item.question.length > MAX_QUESTION
        || !isPlain(item.plan) || !validSummary(item.summary)) throw new Error('invalid_request');
  }
  return history;
}

function normalizeRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid_request');
  if (body.consent !== true || body.consentVersion !== CONSENT_VERSION) throw new Error('consent_required');
  if (typeof body.question !== 'string' || !body.question.trim() || body.question.length > MAX_QUESTION) throw new Error('invalid_request');
  if (body.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)) throw new Error('invalid_request');
  if (body.conversationId !== undefined && (typeof body.conversationId !== 'string' || !ID_FORMAT.test(body.conversationId))) throw new Error('invalid_request');
  return { question: body.question.trim(), month: body.month, conversationId: body.conversationId, history: normalizeHistory(body.history ?? []),
    page: ['dashboard', 'transacoes', 'mes', 'insights'].includes(body.page) ? body.page : 'dashboard' };
}

/** Importa o JSON legado uma vez. Legado ilegível continua bloqueando: é o
 * mesmo `usage_unavailable` de antes, sem zerar a cota por engano.
 * @param {import('better-sqlite3').Database} db @param {string} file */
function importLegacyUsage(db, file) {
  // Fora da transação: sem o que importar, a leitura não pede a trava de escrita.
  if (!fs.existsSync(file) || db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('pergunte_uso')) return false;
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('pergunte_uso')) return false;
    if (!fs.existsSync(file)) return false;
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { throw new Error('usage_unavailable'); }
    if (!raw || !/^\d{4}-\d{2}$/.test(raw.month)
      || !['questions', 'tokensIn', 'tokensOut'].every(key => Number.isSafeInteger(raw[key]) && raw[key] >= 0)) {
      throw new Error('usage_unavailable');
    }
    db.prepare(`INSERT INTO pergunte_uso(mes, perguntas, tokens_in, tokens_out)
      VALUES (?, ?, ?, ?) ON CONFLICT(mes) DO UPDATE SET perguntas = excluded.perguntas,
      tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out`)
      .run(raw.month, raw.questions, raw.tokensIn, raw.tokensOut);
    db.prepare('INSERT INTO importacoes_legado(nome, importado_em) VALUES (?, ?)')
      .run('pergunte_uso', new Date().toISOString());
    return true;
  }).immediate();
}

/** @param {import('better-sqlite3').Database} db @param {string} mes @returns {{questions: number, tokensIn: number, tokensOut: number}} */
function readRow(db, mes) {
  const row = /** @type {any} */ (db.prepare(`SELECT perguntas, tokens_in, tokens_out
    FROM pergunte_uso WHERE mes = ?`).get(mes));
  return row
    ? { questions: row.perguntas, tokensIn: row.tokens_in, tokensOut: row.tokens_out }
    : { questions: 0, tokensIn: 0, tokensOut: 0 };
}

/** @param {import('better-sqlite3').Database} db @param {string} file @param {string} month */
function readUsage(db, file, month) {
  importLegacyUsage(db, file);
  return { month, ...readRow(db, month) };
}

/** Mantém só o mês corrente, como o arquivo único de antes.
 * @param {import('better-sqlite3').Database} db @param {string} month */
function keepCurrentMonth(db, month) {
  db.prepare('DELETE FROM pergunte_uso WHERE mes <> ?').run(month);
}

function tokenCount(value) { return Number.isSafeInteger(value) && value >= 0 ? value : 0; }

/** Reserva uma pergunta de forma atômica (transação IMMEDIATE): abas e
 * processos simultâneos não furam o teto.
 * @param {import('better-sqlite3').Database} db @param {string} file
 * @param {string} month @param {number} limit */
function reserveQuestion(db, file, month, limit) {
  importLegacyUsage(db, file);
  db.transaction(() => {
    const usage = readRow(db, month);
    if (usage.questions >= limit) throw new Error('monthly_limit');
    db.prepare(`INSERT INTO pergunte_uso(mes, perguntas, tokens_in, tokens_out)
      VALUES (?, 1, 0, 0) ON CONFLICT(mes) DO UPDATE SET perguntas = perguntas + 1`)
      .run(month);
    keepCurrentMonth(db, month);
  }).immediate();
}

/** @param {import('better-sqlite3').Database} db @param {string} file
 * @param {string} month @param {{tokensIn?: number, tokensOut?: number}} response */
function addTokens(db, file, month, response) {
  importLegacyUsage(db, file);
  db.transaction(() => {
    db.prepare(`INSERT INTO pergunte_uso(mes, perguntas, tokens_in, tokens_out)
      VALUES (?, 0, ?, ?) ON CONFLICT(mes) DO UPDATE SET
      tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out`)
      .run(month, tokenCount(response.tokensIn), tokenCount(response.tokensOut));
    keepCurrentMonth(db, month);
  }).immediate();
}

/** Saldo do prazo da pergunta: cada chamada recebe o menor entre o seu teto e o que sobra. */
function createBudget(totalMs, now) {
  const end = now() + totalMs;
  return { has: ms => end - now() >= ms, slice: cap => Math.max(1, Math.min(cap, end - now())) };
}

function parsePlanText(text) {
  try { return JSON.parse(String(text || '').replace(/^```(?:json)?\s*|\s*```$/g, '')); }
  catch { throw Object.assign(new Error('invalid_plan'), { detail: 'a resposta não é JSON válido' }); }
}

/** Plano do modelo; um erro de validação gera UMA nova tentativa que repassa a mensagem do erro. */
async function requestPlan(deps, input, catalogs, today, record, budget) {
  let retry;
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try { response = await deps.classify(retry ? { ...input, retry } : input, { deadlineMs: budget.slice(CLASSIFY_MS) }); }
    catch { throw new Error('provider_failed'); }
    record(response);
    try { return { plan: validatePlan(parsePlanText(response.text), catalogs, today), response }; }
    catch (error) {
      if (attempt === 1 || !String(error.message).startsWith('invalid_') || !budget.has(MIN_CALL_MS)) throw error;
      retry = { error: `${error.message}: ${error.detail || ''}`.trim(), previous: String(response.text || '').slice(0, 1500) };
    }
  }
  throw new Error('invalid_plan');
}

function historyForModel(history, catalogs, today) {
  return history.map(item => {
    // Planos de estado atual não carregam período: só o tipo vale como contexto.
    const plan = STATE_KINDS.includes(item.plan.kind) ? { kind: item.plan.kind } : wirePlan(validateHistoryPlan(item.plan, catalogs, today));
    return { question: item.question, plan, summary: item.summary };
  });
}

function validateHistoryPlan(plan, catalogs, today) {
  try {
    const valid = validatePlan(plan, catalogs, today);
    if (!['expenses', 'transactions', 'compare'].includes(valid.kind)) throw new Error('invalid_request');
    return valid;
  } catch { throw new Error('invalid_request'); }
}

async function narrate(deps, payload, record, budget) {
  if (!deps.narrate || !budget.has(MIN_CALL_MS)) return null;
  const facts = narrationFacts(payload.result);
  let response;
  try { response = await deps.narrate({ ...payload, result: facts }, { deadlineMs: budget.slice(NARRATE_MS) }); } catch { return null; }
  record(response);
  return checkedNarrative(response.text, facts, payload.question);
}

/** Dependencies isolate HTTP/LLM effects; the ledger never stores questions or financial data. */
function createPergunteService(deps) {
  const limit = deps.limit ?? 100;
  const database = () => deps.db ?? getDb();
  const demo = () => require('../lib/demo.js').enabled();
  const status = () => ({ ...readUsage(database(), deps.file, deps.today().slice(0, 7)), limit,
    // Demo: o painel mostra "indisponível na demonstração" em vez de mandar
    // configurar uma chave de IA que a demonstração nunca terá.
    configured: !demo() && deps.configured(), provider: deps.provider(),
    ...(demo() ? { demo: true } : {}), consentVersion: CONSENT_VERSION });

  async function ask(body) {
    const input = normalizeRequest(body);
    if (demo()) throw new Error('not_configured');
    if (!deps.configured()) throw new Error('not_configured');
    return answer(input);
  }

  const conversations = createConversations({ now: deps.now ?? Date.now });

  async function answer(input) {
    const today = deps.today();
    const month = today.slice(0, 7);
    if (readUsage(database(), deps.file, month).questions >= limit) throw new Error('monthly_limit');
    const catalogs = await loadCatalogs(deps);
    const history = historyForModel(input.history, catalogs, today);
    // Reserve the request BEFORE sending: retries/restarts cannot bypass the monthly ceiling.
    // 1 pergunta = 1 tentativa, qualquer que seja o número de rodadas, tentativas ou chamadas de redação.
    reserveQuestion(database(), deps.file, month, limit);
    const budget = createBudget(deps.budgetMs ?? QUESTION_BUDGET_MS, deps.now ?? Date.now);
    const tokens = { tokensIn: 0, tokensOut: 0 };
    const record = response => {
      addTokens(database(), deps.file, month, response);
      tokens.tokensIn += tokenCount(response.tokensIn);
      tokens.tokensOut += tokenCount(response.tokensOut);
    };
    const ctx = { input, today, catalogs, history, budget, tokens, record, status, conversations };
    if (!deps.supportsTools?.() || !deps.toolLoop) return answerWithPlan(deps, ctx);
    try { return await answerWithTools(deps, ctx); }
    catch (error) { if (!/** @type {any} */ (error).toolsRefused) throw error; }
    return answerWithPlan(deps, ctx);
  }
  return { ask, status };
}

/** Fluxo antigo: o modelo devolve um plano único, o servidor executa e uma segunda chamada redige. */
async function answerWithPlan(deps, { input, today, catalogs, history, budget, tokens, record, status }) {
  const { plan, response } = await requestPlan(deps, { ...input, history, today, ...catalogs }, catalogs, today, record, budget);
  const result = await executePlan(plan, deps, today);
  const base = { ...result, kind: plan.kind, from: plan.from, to: plan.to, plan: wirePlan(plan) };
  if (!['clarify', 'unsupported'].includes(plan.kind)) {
    const summary = summarizeResult(plan.kind, result);
    const narrative = await narrate(deps, { question: input.question, plan, today, result: { ...result, from: plan.from, to: plan.to } }, record, budget);
    Object.assign(base, { summary, ...(narrative ? { narrative } : {}) });
  }
  return { ...base, source: sourceOf(plan, result, catalogs),
    usage: { ...tokens, provider: response.provider || deps.provider() }, monthly: status() };
}

/** 4xx na 1ª rodada, antes de qualquer ferramenta: o provedor não aceita `tools`. */
const TOOLS_REFUSED = /HTTP (400|404|405|415|422)\b/;

/** Resumo curto de um bloco para o contexto dos próximos turnos (nunca o resultado bruto). */
function blockNote(block) {
  if (block.kind === 'generic') return genericNote(block);
  const summary = summarizeResult(block.kind, block);
  const rows = summary.rows.map(row => `${row.label}: ${brl(row.amount)}`).join('; ');
  const total = summary.total === null ? '' : ` total ${brl(summary.total)}`;
  return `${block.tool} ${JSON.stringify(block.plan)} →${total}, ${summary.count ?? 0} itens${rows ? ` (${rows})` : ''}`.slice(0, MAX_TURN_NOTE);
}

/** Resumo do bloco genérico: rótulos e valores já formatados das primeiras linhas. */
function genericNote(block) {
  const values = row => (row.valores || []).map(cell => (Number.isSafeInteger(cell.amount)
    ? (cell.currency === 'USD' ? usd(cell.amount) : brl(cell.amount)) : cell.count ?? '')).filter(Boolean).join(' / ');
  const rows = (block.linhas || []).slice(0, MAX_SUMMARY_ROWS).map(row => `${row.label || row.labelKey || ''}: ${values(row)}`.trim()).join('; ');
  return `${block.tool}${rows ? ` → ${rows}` : ''}`.slice(0, MAX_TURN_NOTE);
}

function turnAnswer(narrative, blocks) {
  const notes = blocks.map(blockNote).join('\n');
  return `${narrative || '(sem texto)'}${notes ? `\n[Consultas executadas]\n${notes}` : ''}`;
}

const SPENDING_FIELDS = { transactions: ['amount'], expenses: ['amount'], compare: ['current', 'previous'] };

/** Valores de gasto (magnitude) de um bloco de despesa; variações, saldos e folga não entram. */
function spendingCents(block) {
  const fields = block.plan?.flow === 'despesa' ? SPENDING_FIELDS[block.kind] : null;
  if (!fields) return [];
  const rows = (block.rows || []).flatMap(row => fields.map(field => row[field]));
  return block.kind === 'compare' ? rows : [...rows, block.total];
}

/**
 * `magnitudes`: módulos dos gastos, cujo sinal pode ser descartado na redação; `signed`: os valores com direção
 * (variações, saldos, folga, totais líquidos), que mantêm o sinal. Só as linhas de `transactions` gravam gasto como negativo.
 */
function moneySigns(blocks) {
  const cents = values => moneyValues(values.filter(Number.isSafeInteger).map(brl).join(' '));
  const magnitudes = new Set(cents(blocks.flatMap(spendingCents)).map(Math.abs));
  const facts = blocks.map(block => narrationFacts({ ...block, source: undefined, plan: undefined,
    ...(block.kind === 'transactions' && block.plan?.flow === 'despesa'
      ? { rows: (block.rows || []).map(row => ({ ...row, amount: undefined })) } : {}) }));
  return { magnitudes, signed: new Set(moneyValues(JSON.stringify(facts))) };
}

/** Laço de ferramentas somente leitura; os números exibidos vêm dos blocos das ferramentas, não do texto do modelo. */
async function answerWithTools(deps, { input, today, catalogs, budget, tokens, record, status, conversations }) {
  const conversation = conversations.open(input.conversationId);
  const toolbox = createToolbox({ catalogs, today, transactions: deps.transactions, recurring: deps.recurring, allowance: deps.allowance, sources: deps });
  let calls = 0;
  const handlers = Object.fromEntries(Object.entries(toolbox.handlers).map(([name, run]) => [name, (...args) => { calls++; return run(...args); }]));
  const turn = { question: input.question, today, month: input.month || today.slice(0, 7), page: input.page };
  let loop;
  try {
    loop = await deps.toolLoop({
      task: 'reading', system: withTone(deps.tone, readPrompt('pergunte-ferramentas.txt')), tools: toolbox.tools, handlers, maxRounds: MAX_ROUNDS,
      maxTokens: TOOL_MAX_TOKENS, deadlineMs: budget.slice(QUESTION_BUDGET_MS),
      messages: [...conversation.messages, { role: 'user', content: JSON.stringify(turn) }],
      onRound: record,
    });
  } catch (error) {
    throw calls === 0 && TOOLS_REFUSED.test(String(/** @type {any} */ (error)?.message))
      ? Object.assign(new Error('provider_failed'), { toolsRefused: true }) : new Error('provider_failed');
  }
  const blocks = toolbox.blocks(loop.toolTrace);
  const facts = [...toolbox.facts(loop.toolTrace), ...toolbox.catalogFacts()];
  const complete = loop.stopReason === 'end_turn';
  const checked = complete ? checkedNarrative(loop.text, facts, input.question, { ignoreSign: true }) : null;
  const narrative = checked ? unsignedSpending(checked, moneySigns(blocks)) : checked;
  conversations.record(conversation.id, { question: input.question, answer: turnAnswer(narrative, blocks) });
  return { mode: 'tools', conversationId: conversation.id, ...(conversation.expired ? { conversationExpired: true } : {}),
    ...(narrative ? { narrative } : {}), blocks, stopReason: loop.stopReason,
    toolTrace: loop.toolTrace.map(({ round, name, ok }) => ({ round, name, ok })),
    usage: { ...tokens, rounds: loop.rounds, provider: loop.provider || deps.provider() }, monthly: status() };
}

const readPrompt = file => fs.readFileSync(path.join(__dirname, '..', 'prompts', file), 'utf8');

const currentTone = () => require('../lib/preferences.js').loadPreferences().sarcasmo;

/** Preferência lida a cada pergunta; só prompts que redigem texto ao usuário recebem o bloco de tom. */
function withTone(tone, system) {
  return tone?.() === 'tars' ? `${system}\n\n${readPrompt('pergunte-tom-tars.txt')}` : system;
}

function defaultDependencies() {
  const config = require('../config/config.js');
  return {
    file: path.join(config.CACHE_DIR, 'pergunte-usage.json'),
    today: () => require('../lib/format-shared.js').todayISO(),
    configured: () => require('../integrations/llm/providers.js').llmConfigured(config.llm),
    provider: () => config.llm.provider,
    categories: () => require('../actual/db.js').withDb(db => db.prepare(
      'SELECT id, name FROM categories WHERE tombstone = 0 AND hidden = 0 ORDER BY name LIMIT 501',
    ).all()),
    transactions: month => require('../actual').fetchMonthTransactions(month),
    recurring: () => require('../actual').fetchRecurring(),
    allowance: async () => (await require('./pagedata.js')._buildDashboardData(
      require('../lib/format-shared.js').todayISO().slice(0, 7))).dailyBudget,
    payees: () => require('../actual/db.js').withDb(db => db.prepare(
      `SELECT p.id, p.name FROM payees p JOIN v_transactions t ON t.payee = p.id
       WHERE p.tombstone = 0 AND t.tombstone = 0 AND p.transfer_acct IS NULL AND p.name != '' AND t.date >= ?
       GROUP BY p.id ORDER BY COUNT(*) DESC, p.name LIMIT 300`,
    ).all(require('../lib/dates.js').abDateInt(yearAgo()))),
    accounts: () => require('../actual/db.js').withDb(db => db.prepare(
      'SELECT id, name FROM accounts WHERE tombstone = 0 AND closed = 0 ORDER BY name LIMIT 201',
    ).all()),
    // Catálogo completo: a tabela é pequena e só tem colunas curtas. A busca e a
    // paginação ficam em `listar_tags`; um teto aqui excluiria registros em silêncio
    // e faria uma tag oculta omitida aparecer como não cadastrada.
    tags: () => require('../actual/db.js').withDb(db => db.prepare(
      'SELECT id, tag, color, description, hidden FROM tags WHERE tombstone = 0 ORDER BY tag',
    ).all()).map(tag => ({ ...tag, hidden: !!tag.hidden })),
    supportsTools: () => require('../integrations/llm/providers.js').toolsSupported(config.llm),
    toolLoop: req => require('../integrations/llm').llmToolLoop(req),
    tone: currentTone,
    classify: (input, opts) => callModel('pergunte.txt', input, { maxTokens: 1500, deadlineMs: opts?.deadlineMs ?? CLASSIFY_MS }),
    narrate: (input, opts) => callModel('pergunte-resposta.txt', input, { tone: currentTone, maxTokens: 800, deadlineMs: opts?.deadlineMs ?? NARRATE_MS }),
    ...fontesExtras(),
  };
}

function yearAgo() {
  const d = new Date(`${require('../lib/format-shared.js').todayISO()}T12:00:00Z`);
  return new Date(d.getUTCFullYear() - 1, d.getUTCMonth(), d.getUTCDate());
}

/** Uma chamada ao cliente LLM existente; o prompt só ensina o formato, os dados seguem como JSON. */
async function callModel(promptFile, input, { maxTokens, deadlineMs, tone = undefined }) {
  const llm = require('../integrations/llm');
  const system = withTone(tone, readPrompt(promptFile));
  const result = await llm.llmRequest({ task: 'reading', system, user: JSON.stringify(input), maxTokens, deadlineMs });
  if (result.status !== 200) throw new Error('provider_failed');
  return { ...llm.parseLlm(result), provider: result.provider };
}

/** Importa o JSON legado de consumo sem abrir o serviço (snapshot diário).
 * @param {string} file @param {import('better-sqlite3').Database} db @returns {boolean} */
function importarUsageLegado(file, db) { return importLegacyUsage(db, file); }

let shared;
function pergunteService() { return shared || (shared = createPergunteService(defaultDependencies())); }
module.exports = { createPergunteService, pergunteService, defaultDependencies, loadCatalogs, importarUsageLegado };
