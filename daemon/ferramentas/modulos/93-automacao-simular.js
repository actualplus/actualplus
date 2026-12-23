'use strict';
// @ts-check
// Ferramenta MCP `automacao_simular` (AUT-03): ensaio (dry-run) de uma alteração
// proposta no conjunto de regras sobre uma janela histórica de lançamentos.
// Roda o conjunto atual (baseline) e o alterado (candidato) em CÓPIAS independentes
// do mesmo estado de entrada e compara o estado FINAL de cada lançamento — nunca
// só o match da regra nova. Nada é persistido, nenhuma IA é chamada e nenhuma
// automação é disparada.
//
// A ordem das regras é a do motor do Actual (`actual/import-rules/apply-rules.js`
// documenta `rankRules` do `@actual-app/core` 26.12.0): pre → regular → post, com
// pontuação das condições e id como desempate. Uma regra posterior que altera o
// mesmo campo decide o resultado, e o ensaio mostra o override em vez de vender
// a mudança como efeito final. Só o override que atinge a regra candidata vira
// conflito da proposta. Expressão regular (`matches`) nunca é executada: o
// candidato é recusado na entrada e a regra existente fica inconclusive.
// O orçamento de tempo é conferido a cada lançamento dentro do lote.
//
// Entrada histórica: `original_snapshot` usa o estado de entrada do trace
// (`inputState` da execução; na falta dele, o `antes_json` da primeira etapa).
// Sem snapshot, cai para o estado ATUAL do lançamento por lançamento e declara a
// limitação em `meta` — o risco é o viés da categorização já feita. Pedido
// explícito de `original_snapshot` sem nenhum snapshot fica `meta.status:
// partial`. `current_state` é sempre declarado.

const { isDeepStrictEqual } = require('node:util');
const crypto = require('node:crypto');
const Apply = require('../../../actual/import-rules/apply-rules.js');
const { monthList } = require('../../../actual/pergunte.js');
const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const C = require('../comum.js');

const NAME = 'automacao_simular';
const LIMITE_LANCAMENTOS = 10_000;
const ORCAMENTO_TEMPO_MS = 10_000;
const AMOSTRA_PADRAO = 25;
const AMOSTRA_MAX = 100;
const LOTE = 100;
const ID_CANDIDATA = 'regra-candidata';
const CAMPOS_ESTADO = Object.freeze(['accountId', 'amount', 'categoryId', 'cleared', 'date',
  'importedPayee', 'notes', 'payeeId', 'transferId']);

const NOTA_DRY_RUN = 'Ensaio somente leitura: nenhuma regra, lançamento, orçamento, arquivo ou '
  + 'estado é gravado; nenhuma IA é chamada e nenhuma automação é disparada.';
const RISCO_ESTADO_ATUAL = 'Sem snapshot histórico, o estado de entrada é o lançamento como está '
  + 'hoje: categorias, favorecidos e notas já alterados por regras ou por pessoas podem enviesar o '
  + 'resultado. A contagem por modo e o motivo ficam em meta.';
const NOTA_CONFLITO = 'Conflitos e regressões são SIMULADOS: apontam uma mudança de campo para '
  + 'revisão, não afirmam que a categoria proposta está certa ou errada. Só entra em conflito o '
  + 'override que atinge a própria regra candidata; override entre regras já existentes fica de fora.';
const NOTA_REGEX = 'Expressões regulares (operação matches) não são executadas: na regra candidata '
  + 'são recusadas na entrada (regex_condition_not_supported) e, numa regra já existente, deixam a '
  + 'condição inconclusive (regex_condition_not_evaluated) e o lançamento partial.';
const MOTIVO_POSICAO = 'O Actual ordena por etapa, pontuação das condições e id; position não '
  + 'altera a ordem do motor.';

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const invalid = message => C.toolError(`invalid_arguments: ${message}`);

function campoEstado(campo) {
  if (campo === 'amount') return C.money;
  const tipos = { date: { type: ['string', 'null'] },
    cleared: { type: ['boolean', 'null'] } };
  return tipos[/** @type {keyof typeof tipos} */ (campo)] ?? { type: ['string', 'null'] };
}

const ESTADO_OUT = { type: 'object', properties: Object.fromEntries(CAMPOS_ESTADO
  .map(campo => [campo, campoEstado(campo)])), additionalProperties: false };

const CONDICAO_INPUT = { type: 'object', additionalProperties: false, required: ['field', 'op'],
  properties: {
    field: { type: 'string', enum: Object.keys(Apply.CONDITION_OPS) },
    op: { type: 'string', maxLength: 32 },
    value: {},
    options: { type: 'object' },
  } };
const ACAO_INPUT = { type: 'object', additionalProperties: false, required: ['field', 'op'],
  properties: {
    field: { type: 'string', enum: [...Apply.ACTION_FIELDS] },
    op: { type: 'string', enum: ['set'] },
    value: {},
    options: { type: 'object' },
  } };
const DEFINICAO_INPUT = { type: 'object', additionalProperties: false, properties: {
  stage: { type: 'string', enum: ['pre', 'post'] },
  conditionsOp: { type: 'string', enum: ['and', 'or'] },
  conditions: { type: 'array', maxItems: Apply.MAX_CONDITIONS, items: CONDICAO_INPUT },
  actions: { type: 'array', maxItems: Apply.MAX_ACTIONS, items: ACAO_INPUT },
} };
const CANDIDATO_INPUT = { type: 'object', additionalProperties: false, required: ['operation'],
  properties: {
    operation: { type: 'string', enum: ['add', 'replace', 'disable'] },
    ruleId: { type: 'string', maxLength: 128 },
    stage: { type: 'string', enum: ['pre', 'post'] },
    position: { type: 'integer', minimum: 0, maximum: 100_000 },
    definition: DEFINICAO_INPUT,
  } };
CANDIDATO_INPUT.properties.operation.description = 'add (definition), replace (ruleId + definition) ou disable (ruleId)';
CANDIDATO_INPUT.properties.ruleId.description = 'regra existente que replace/disable altera';
CANDIDATO_INPUT.properties.stage.description = 'etapa do Actual; omitido mantém a da definition ou a existente';
CANDIDATO_INPUT.properties.position.description = 'aceito no contrato, mas o Actual ordena por etapa, pontuação e id';
CANDIDATO_INPUT.properties.definition.description = 'condições e ações no formato do Actual';
const INPUT = { type: 'object', additionalProperties: false,
  properties: {
    de: C.DATE, ate: C.DATE,
    accountIds: { type: 'array', items: { type: 'string', maxLength: 128 }, maxItems: 500,
      description: 'contas a ensaiar; padrão: todas as contas da janela' },
    transactionIds: { type: 'array', items: { type: 'string', maxLength: 128 }, maxItems: LIMITE_LANCAMENTOS,
      description: 'lançamentos específicos; padrão: todos os da janela' },
    candidate: { ...CANDIDATO_INPUT,
      description: 'alteração proposta: add, replace ou disable, com a definition no formato do Actual' },
    inputMode: { type: 'string', enum: ['original_snapshot', 'current_state'],
      description: 'original_snapshot (padrão) usa o estado de entrada do trace; current_state usa o atual' },
    maxTransactions: { type: 'integer', minimum: 1, maximum: LIMITE_LANCAMENTOS,
      description: 'lançamentos por chamada (padrão e teto: 10000)' },
    sampleLimit: { type: 'integer', minimum: 1, maximum: AMOSTRA_MAX,
      description: 'exemplos por página (padrão 25)' },
    cursor: SIGNED_CURSOR,
  }, required: ['de', 'ate', 'candidate'] };

/** @param {any} candidate @param {any[]} baselineRules */
function validarCandidato(candidate, baselineRules) {
  const { operation, ruleId, definition, stage, position } = candidate;
  if (operation === 'add') {
    if (!definition) throw invalid('definition é obrigatório em add');
    const reason = Apply.validateRuleDefinition(definition);
    if (reason) throw invalid(`definition inválida: ${reason}`);
    const id = ruleId ?? ID_CANDIDATA;
    if (baselineRules.some(rule => rule.id === id)) throw invalid(`ruleId já existe: ${id}`);
    if (definition.stage !== undefined && stage !== undefined && definition.stage !== stage) {
      throw invalid('stage do candidato conflita com stage da definition');
    }
    return { operation, ruleId: id, stage: definition.stage ?? stage ?? null, position,
      conditionsOp: definition.conditionsOp ?? 'and', conditions: definition.conditions,
      actions: definition.actions };
  }
  if (!ruleId) throw invalid(`ruleId é obrigatório em ${operation}`);
  const existente = baselineRules.find(rule => rule.id === ruleId);
  if (!existente) throw invalid(`ruleId não existe no conjunto atual: ${ruleId}`);
  if (operation === 'replace') {
    if (!definition) throw invalid('definition é obrigatório em replace');
    const reason = Apply.validateRuleDefinition(definition);
    if (reason) throw invalid(`definition inválida: ${reason}`);
    if (definition.stage !== undefined && stage !== undefined && definition.stage !== stage) {
      throw invalid('stage do candidato conflita com stage da definition');
    }
    const novoStage = definition.stage !== undefined ? definition.stage
      : stage !== undefined ? stage : existente.stage;
    return { operation, ruleId, stage: novoStage, position,
      conditionsOp: definition.conditionsOp ?? existente.conditionsOp ?? 'and',
      conditions: definition.conditions, actions: definition.actions };
  }
  if (definition) throw invalid('disable não aceita definition');
  return { operation, ruleId, stage: null, position };
}

/** @param {any[]} baseline @param {any} spec */
function construirCandidatas(baseline, spec) {
  if (spec.operation === 'add') {
    return { rules: [...baseline, { id: spec.ruleId, stage: spec.stage,
      conditionsOp: spec.conditionsOp, conditions: spec.conditions, actions: spec.actions }],
    candidateRuleIds: [spec.ruleId] };
  }
  if (spec.operation === 'replace') {
    return { rules: baseline.map(rule => rule.id === spec.ruleId ? { ...rule, stage: spec.stage,
      conditionsOp: spec.conditionsOp, conditions: spec.conditions, actions: spec.actions } : rule),
    candidateRuleIds: [spec.ruleId] };
  }
  return { rules: baseline.filter(rule => rule.id !== spec.ruleId),
    candidateRuleIds: [spec.ruleId] };
}

/** Regras ordenadas, sem mutar o catálogo. */
function regrasOrdenadas(rules) {
  return Apply.rankRules(structuredClone(rules));
}

/** JSON com chaves ordenadas: o mesmo conteúdo dá sempre o mesmo texto. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Hash estável do conjunto, na ordem de execução. */
function fingerprint(rules, engineVersion) {
  const orderedRules = regrasOrdenadas(rules);
  return crypto.createHash('sha256')
    .update(canonical({ engine: engineVersion ?? Apply.engineVersionFor(orderedRules), rules: orderedRules }))
    .digest('hex');
}

/** Regras cujo campo/operador/ação o adaptador não reproduz por inteiro. */
function regrasInconclusivas(rules) {
  const encontradas = [];
  for (const rule of rules || []) {
    const reasons = [];
    for (const condition of rule.conditions || []) {
      const reason = Apply.validateCondition(condition);
      if (reason) reasons.push(reason);
    }
    for (const action of rule.actions || []) {
      const reason = Apply.validateAction(action);
      if (reason) reasons.push(reason);
    }
    if (reasons.length) encontradas.push({ ruleId: rule.id, stage: rule.stage ?? null,
      reasonCodes: [...new Set(reasons)] });
  }
  return encontradas;
}

async function lerOuVazio(read, fallback) {
  try { return await read(); } catch { return fallback; }
}

/** @param {any} sources @param {any[]} rows */
async function carregarContas(sources, rows) {
  const mapa = new Map();
  for (const row of rows) {
    mapa.set(row.accountId, { id: row.accountId, name: row.accountName ?? null,
      offBudget: Boolean(row.offBudget), currency: row.currency || 'BRL' });
  }
  let motivo = null;
  let principal = null;
  if (typeof sources.automacaoContas === 'function') {
    try {
      principal = await sources.automacaoContas();
    } catch {
      principal = null;
    }
    // O catálogo é a fonte de verdade das contas (inclusive fechadas). Se a
    // leitura falhar, o ensaio continua com o que houver, mas declara o motivo.
    if (!Array.isArray(principal)) motivo = 'contas_indisponiveis';
  }
  const balancos = principal === null ? await lerOuVazio(() => sources.accountBalances?.(), null) : null;
  if (Array.isArray(principal) || Array.isArray(balancos)) {
    for (const conta of principal ?? balancos ?? []) {
      const atual = mapa.get(conta.id) ?? {};
      mapa.set(conta.id, { ...atual, id: conta.id, name: conta.name ?? atual.name ?? null,
        offBudget: conta.offBudget ?? conta.offbudget ?? atual.offBudget ?? false,
        currency: conta.currency ?? atual.currency ?? 'BRL' });
    }
    return { mapa, motivo };
  }
  const tela = await lerOuVazio(() => sources.contas?.(), null);
  if (tela?.accounts) {
    for (const conta of [...(tela.accounts.onBudget || []), ...(tela.accounts.offBudget || [])]) {
      const atual = mapa.get(conta.id) ?? {};
      mapa.set(conta.id, { ...atual, id: conta.id, name: conta.name ?? atual.name ?? null,
        offBudget: Boolean(conta.offbudget ?? conta.offBudget), currency: atual.currency ?? 'BRL' });
    }
  }
  return { mapa, motivo };
}

/** @param {any} sources @param {any[]} rows */
async function carregarFavorecidos(sources, rows) {
  const mapa = new Map();
  for (const row of rows) if (row.payeeId) mapa.set(row.payeeId, row.payeeName || null);
  const payees = await lerOuVazio(() => sources.payees?.(), []);
  for (const payee of Array.isArray(payees) ? payees : []) if (payee?.id) mapa.set(payee.id, payee.name ?? null);
  return mapa;
}

/** @param {any} sources @param {any[]} rows */
async function carregarCategorias(sources, rows) {
  const mapa = new Map();
  for (const row of rows) if (row.categoryId) mapa.set(row.categoryId, row.categoryName || null);
  const categorias = await lerOuVazio(() => sources.categories?.(), []);
  for (const categoria of Array.isArray(categorias) ? categorias : []) {
    if (categoria?.id) mapa.set(categoria.id, categoria.name ?? null);
  }
  return mapa;
}

/** @param {any} sources @param {string} de @param {string} ate @param {any} args */
async function carregarLancamentos(sources, de, ate, args) {
  if (typeof sources.transactions !== 'function') throw C.toolError('unavailable: lançamentos indisponíveis');
  let listas;
  try {
    listas = await Promise.all(monthList(de, ate).map(month => sources.transactions(month)));
  } catch {
    throw C.toolError('unavailable: lançamentos indisponíveis na janela');
  }
  const accounts = new Set(args.accountIds ?? []);
  const ids = new Set(args.transactionIds ?? []);
  return listas.flat().filter(row => row && !row.isParent && row.date >= de && row.date <= ate
    && (accounts.size === 0 || accounts.has(row.accountId))
    && (ids.size === 0 || ids.has(row.id)))
    .sort((left, right) => String(left.date).localeCompare(String(right.date))
      || String(left.id).localeCompare(String(right.id), 'en'));
}

/** Estado de entrada do trace: `inputState` ou o `antes_json` da primeira etapa. */
function estadoDaExecucao(execucao) {
  if (isRecord(execucao?.inputState) && Object.keys(execucao.inputState).length > 0) {
    return { value: execucao.inputState, source: 'input_state' };
  }
  const primeira = [...(execucao?.steps ?? [])].sort((a, b) => a.sequence - b.sequence)
    .find(step => isRecord(step.before) && Object.keys(step.before).length > 0);
  return primeira ? { value: primeira.before, source: 'first_step_before' } : null;
}

/** @param {any} sources @param {any[]} rows @param {string} de @param {string} ate @param {string} today */
async function carregarSnapshots(sources, rows, de, ate, today) {
  const inicio = rows.length > 0 && rows[0].date < de ? rows[0].date : de;
  const fim = ate > today ? ate : today;
  if (typeof sources.automacaoMetricas !== 'function') {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', execucoes: 0,
      janela: { de: inicio, ate: fim }, snapshots: new Map() };
  }
  let leitura;
  try {
    leitura = await sources.automacaoMetricas({ de: `${inicio}T00:00:00.000Z`, ate: `${fim}T23:59:59.999Z` });
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', execucoes: 0,
      janela: { de: inicio, ate: fim }, snapshots: new Map() };
  }
  if (leitura?.estado !== 'ok') {
    return { estado: leitura?.estado ?? 'unavailable', motivo: leitura?.motivo ?? 'fonte_indisponivel',
      execucoes: 0, janela: { de: inicio, ate: fim }, snapshots: new Map() };
  }
  const execucoes = [...(leitura.execucoes ?? [])].sort((left, right) =>
    String(left.startedAt).localeCompare(String(right.startedAt))
      || String(left.executionId).localeCompare(String(right.executionId), 'en'));
  const snapshots = new Map();
  const vistos = new Set();
  for (const execucao of execucoes) {
    if (!execucao?.transactionId || vistos.has(execucao.transactionId)) continue;
    vistos.add(execucao.transactionId);
    const estado = estadoDaExecucao(execucao);
    if (estado) snapshots.set(execucao.transactionId, estado);
  }
  return { estado: 'ok', motivo: null, execucoes: execucoes.length,
    janela: { de: inicio, ate: fim }, snapshots };
}

/** Snapshot utilizável: precisa ao menos de valor e data; o resto pode ser desconhecido. */
function snapshotUtilizavel(value) {
  return isRecord(value) && Number.isFinite(value.amount) && typeof value.date === 'string';
}

/** @param {any} snapshot @param {any} row @param {any} ctx */
function estadoDoSnapshot(snapshot, row, ctx) {
  const tem = campo => Object.hasOwn(snapshot, campo);
  const accountId = tem('accountId') ? snapshot.accountId : undefined;
  const conta = accountId !== undefined ? ctx.accounts.get(accountId) : null;
  const payeeId = tem('payeeId') ? snapshot.payeeId : undefined;
  const mesmoAccount = accountId !== undefined && accountId === row.accountId;
  return {
    id: row.id,
    date: tem('date') ? snapshot.date : undefined,
    amount: tem('amount') ? snapshot.amount : undefined,
    accountId,
    offbudget: conta ? (conta.offBudget ? 1 : 0)
      : mesmoAccount ? (row.offBudget ? 1 : 0) : undefined,
    categoryId: tem('categoryId') ? snapshot.categoryId : undefined,
    payeeId,
    payeeName: payeeId === null ? null : payeeId !== undefined
      ? ctx.payees.get(payeeId) ?? undefined : undefined,
    notes: tem('notes') ? snapshot.notes : undefined,
    importedPayee: tem('importedPayee') ? snapshot.importedPayee : undefined,
    cleared: tem('cleared') ? snapshot.cleared : undefined,
    transferId: tem('transferId') ? snapshot.transferId : undefined,
    isParent: false,
    currency: row.currency || conta?.currency || 'BRL',
  };
}

/** @param {any} row @param {any} ctx */
function estadoDaLinha(row, ctx) {
  const conta = ctx.accounts.get(row.accountId);
  return {
    id: row.id, date: row.date, amount: row.amount, accountId: row.accountId,
    offbudget: row.offBudget ? 1 : 0, categoryId: row.categoryId ?? null,
    payeeId: row.payeeId ?? null, payeeName: row.payeeName || ctx.payees.get(row.payeeId) || null,
    notes: row.notes ?? null,
    importedPayee: row.importedDescription ?? row.importedPayee ?? null,
    cleared: row.cleared ? 1 : 0, transferId: row.transferId ?? null, isParent: false,
    currency: row.currency || conta?.currency || 'BRL',
  };
}

/** @param {any} state */
function estadoPublico(state) {
  return Object.fromEntries(CAMPOS_ESTADO.map(campo => [campo,
    campo === 'amount' ? C.reais(state[campo])
      : campo === 'cleared' ? (state[campo] === undefined || state[campo] === null ? null : Boolean(state[campo]))
        : state[campo] ?? null]));
}

/** @param {any} left @param {any} right */
function camposAlterados(left, right) {
  const valor = item => item === undefined ? null : item;
  return CAMPOS_ESTADO.filter(campo => !isDeepStrictEqual(valor(left[campo]), valor(right[campo])));
}

/** @param {any} row @param {string} mode @param {any} snapshot @param {any} ctx */
function estadoDeEntrada(row, mode, snapshot, ctx) {
  if (mode === 'original_snapshot' && snapshot && snapshotUtilizavel(snapshot.value)) {
    return { state: estadoDoSnapshot(snapshot.value, row, ctx), source: 'original_snapshot',
      sourceDetail: snapshot.source, reason: null };
  }
  return { state: estadoDaLinha(row, ctx), source: 'current_state',
    sourceDetail: null, reason: mode === 'original_snapshot' ? 'historical_input_current_fallback' : null };
}

/** @param {any} row @param {any} entrada @param {any[]} baselineRules @param {any[]} candidateRules @param {any} candidateRuleIds @param {string} operation @param {any} ctx */
function compararLancamento(row, entrada, baselineRules, candidateRules, candidateRuleIds, operation, ctx) {
  const baseline = Apply.applyRules(entrada.state, baselineRules, ctx);
  const candidate = Apply.applyRules(entrada.state, candidateRules, ctx);
  const changedFields = camposAlterados(baseline.state, candidate.state);
  const reasonCodes = new Set(['not_a_correctness_verdict']);
  if (entrada.reason) reasonCodes.add(entrada.reason);
  if (entrada.source === 'original_snapshot') reasonCodes.add('historical_input_original');
  else if (entrada.reason) reasonCodes.add('historical_input_current_fallback');
  if (baseline.partial || candidate.partial) reasonCodes.add('partial_result');
  if (changedFields.length) reasonCodes.add('changed');
  const categoriaAntes = baseline.state.categoryId ?? null;
  const categoriaDepois = candidate.state.categoryId ?? null;
  if (categoriaAntes !== null && categoriaDepois === null) {
    reasonCodes.add('category_became_null');
  }
  if (categoriaAntes === null && categoriaDepois !== null) {
    reasonCodes.add('category_resolved');
  }
  const baselineMatched = candidateRuleIds.some(id => baseline.matchedRuleIds.includes(id));
  const candidateMatched = candidateRuleIds.some(id => candidate.matchedRuleIds.includes(id));
  const relevantMatched = operation === 'disable' ? baselineMatched : candidateMatched;
  if (candidateMatched) reasonCodes.add('candidate_rule_matched');
  if (baselineMatched) reasonCodes.add('disabled_rule_matched');
  // Só o override que atinge a própria regra candidata é conflito da proposta:
  // duas regras já existentes que se sobrescrevem não dizem respeito ao candidato.
  const overrides = operation === 'disable' ? []
    : candidate.overrides.filter(item => candidateRuleIds.includes(item.previousRuleId));
  return { transactionId: row.id, date: row.date, currency: entrada.state.currency,
    amount: row.amount, entrySource: entrada.source, baselineState: estadoPublico(baseline.state),
    candidateState: estadoPublico(candidate.state), changedFields,
    baselineMatchedRuleIds: baseline.matchedRuleIds, candidateMatched: relevantMatched,
    matchedRules: candidate.steps.filter(step => step.matched).map(step => ({ ruleId: step.ruleId,
      stage: step.stage, applied: step.applied, inconclusive: step.inconclusive,
      changedFields: step.changedFields })),
    overrides, reasonCodes: [...reasonCodes],
    partial: baseline.partial || candidate.partial };
}

/** Acumula volumes por moeda (lançamentos alterados). */
function somarVolume(mapa, currency, amountCents) {
  if (!Number.isFinite(amountCents)) return;
  const atual = mapa.get(currency) ?? { currency, transactionCount: 0, volume: 0 };
  atual.transactionCount += 1;
  atual.volume += Math.abs(C.reais(amountCents) ?? 0);
  mapa.set(currency, atual);
}

const volumes = mapa => [...mapa.values()].map(item => ({ ...item,
  volume: Math.round(item.volume * 100) / 100 }))
  .sort((left, right) => left.currency.localeCompare(right.currency));

/** @param {any} agregado @param {any} record @param {number} sampleLimit */
function acumular(agregado, record, sampleLimit) {
  agregado.processed += 1;
  const entrada = record.entrySource === 'original_snapshot'
    ? agregado.byInputMode.originalSnapshot : agregado.byInputMode.currentState;
  if (record.partial) {
    agregado.partial += 1;
    entrada.partialCount += 1;
  } else {
    entrada.completeCount += 1;
  }
  if (record.changedFields.length > 0) {
    agregado.changed += 1;
    somarVolume(agregado.volume, record.currency, record.amount);
  }
  if (record.candidateMatched) agregado.matched += 1;
  if (record.reasonCodes.includes('category_became_null')) agregado.newlyUncategorized += 1;
  if (record.reasonCodes.includes('category_resolved')) agregado.resolvedUncategorized += 1;
  for (const campo of record.changedFields) {
    agregado.byField.set(campo, (agregado.byField.get(campo) ?? 0) + 1);
  }
  if (record.changedFields.includes('categoryId')) {
    const chave = `${record.baselineState.categoryId}\u0000${record.candidateState.categoryId}`;
    const atual = agregado.transitions.get(chave) ?? {
      fromCategoryId: record.baselineState.categoryId,
      toCategoryId: record.candidateState.categoryId, count: 0, volumeByCurrency: new Map(),
    };
    atual.count += 1;
    somarVolume(atual.volumeByCurrency, record.currency, record.amount);
    agregado.transitions.set(chave, atual);
  }
  if (agregado.examples.length < sampleLimit) agregado.examples.push(record);
  acumularRegressoes(agregado, record, sampleLimit);
  acumularConflitos(agregado, record, sampleLimit);
}

function acumularRegressoes(agregado, record, sampleLimit) {
  if (agregado.regressions.length >= sampleLimit) return;
  for (const campo of ['categoryId', 'payeeId']) {
    if (!record.changedFields.includes(campo)) continue;
    const antes = record.baselineState[campo];
    if (antes === null) continue;
    agregado.regressions.push({ transactionId: record.transactionId, date: record.date,
      field: campo, baselineValue: antes, candidateValue: record.candidateState[campo],
      simulated: true, reasonCodes: ['candidate_changed_existing_value', 'not_a_correctness_verdict'] });
    if (agregado.regressions.length >= sampleLimit) return;
  }
}

function acumularConflitos(agregado, record, sampleLimit) {
  if (agregado.conflicts.length >= sampleLimit) return;
  for (const override of record.overrides) {
    agregado.conflicts.push({ transactionId: record.transactionId, field: override.field,
      candidateRuleId: override.previousRuleId, byRuleId: override.byRuleId,
      previousValue: override.previousValue, value: override.value, simulated: true,
      reasonCodes: ['later_rule_overrode_candidate', 'not_a_correctness_verdict'] });
    if (agregado.conflicts.length >= sampleLimit) return;
  }
}

/** @param {number} sampleLimit */
function novoAgregado(sampleLimit) {
  return { processed: 0, changed: 0, matched: 0, partial: 0, newlyUncategorized: 0,
    resolvedUncategorized: 0, byInputMode: {
      originalSnapshot: { completeCount: 0, partialCount: 0 },
      currentState: { completeCount: 0, partialCount: 0 },
    },
    byField: new Map(), transitions: new Map(), volume: new Map(),
    examples: [], regressions: [], conflicts: [], sampleLimit };
}

/** Divide a lista em lotes determinísticos, com chave estável para o cursor. */
function emLotes(rows, size) {
  const lotes = [];
  for (let inicio = 0; inicio < rows.length; inicio += size) {
    lotes.push({ key: String(lotes.length).padStart(8, '0'), rows: rows.slice(inicio, inicio + size) });
  }
  return lotes;
}

/**
 * Processa as linhas da página e confere o orçamento de tempo a CADA lançamento.
 * Um lote parcial nunca entra no agregado: o cursor retoma do lote inteiro, então
 * o corte é determinístico e nenhuma linha é perdida ou contada duas vezes. O
 * primeiro lote sempre termina, para garantir progresso entre as páginas.
 * @param {any} page @param {any} estado @param {() => number} [now]
 */
function processarLotes(page, estado, now = Date.now) {
  const { agregado, baselineRules, candidateRules, candidateRuleIds, operation, ctx, snapshots,
    mode, sampleLimit } = estado;
  const inicio = now();
  let processados = 0;
  let interrompeu = false;
  for (const lote of page.rows) {
    const records = [];
    for (const row of lote.rows) {
      if (processados > 0 && now() - inicio > ORCAMENTO_TEMPO_MS) { interrompeu = true; break; }
      const snapshot = snapshots.get(row.id) ?? null;
      const entrada = estadoDeEntrada(row, mode, snapshot, ctx);
      records.push(compararLancamento(row, entrada, baselineRules, candidateRules,
        candidateRuleIds, operation, ctx));
    }
    if (interrompeu) break;
    for (const record of records) acumular(agregado, record, sampleLimit);
    processados += 1;
  }
  return { processados, excedeuTempo: interrompeu || processados < page.rows.length };
}

/** @param {any} sources */
function orcamentoId(sources) {
  try {
    return String(sources.budgetId?.() ?? 'sem-orcamento');
  } catch { return 'sem-orcamento'; }
}

function tamanhos(maxTransactions) {
  const lotesPorChamada = Math.ceil(maxTransactions / LOTE);
  const tamanhoLote = Math.max(1, Math.min(LOTE, Math.floor(maxTransactions / lotesPorChamada)));
  return { tamanhoLote, lotesPorChamada };
}

/** @param {{paginate?: ReturnType<typeof createPager>, now?: () => number}} [options] */
function createExecutor({ paginate = createPager(), now = Date.now } = {}) {
  return async function automacaoSimular(sources, args = {}) {
    C.validateArgs(INPUT, args);
    const { de, ate } = C.validarPeriodo(args);
    if (!de || !ate) throw invalid('de e ate são obrigatórios');
    const mode = args.inputMode ?? 'original_snapshot';
    const maxTransactions = args.maxTransactions ?? LIMITE_LANCAMENTOS;
    const sampleLimit = args.sampleLimit ?? AMOSTRA_PADRAO;
    let baseline;
    try {
      baseline = await sources.rules();
    } catch { throw C.toolError('unavailable: catálogo de regras indisponível'); }
    if (!Array.isArray(baseline)) throw C.toolError('unavailable: catálogo de regras indisponível');
    const spec = validarCandidato(args.candidate, baseline);
    const { rules: candidateRules, candidateRuleIds } = construirCandidatas(baseline, spec);
    const rows = await carregarLancamentos(sources, de, ate, args);
    const [contas, payees, categories] = await Promise.all([
      carregarContas(sources, rows), carregarFavorecidos(sources, rows), carregarCategorias(sources, rows)]);
    const ctx = { accounts: contas.mapa, payees, categories };
    const today = typeof sources.today === 'function' ? sources.today() : new Date().toISOString().slice(0, 10);
    const trace = mode === 'original_snapshot'
      ? await carregarSnapshots(sources, rows, de, ate, today)
      : { estado: 'not_requested', motivo: null, execucoes: 0, janela: null, snapshots: new Map() };
    const baselineRules = regrasOrdenadas(baseline);
    const orderedCandidate = regrasOrdenadas(candidateRules);
    const agregado = novoAgregado(sampleLimit);
    const { tamanhoLote, lotesPorChamada } = tamanhos(maxTransactions);
    const lotes = emLotes(rows, tamanhoLote);
    const baselineVersion = Apply.engineVersionFor(baselineRules);
    const candidateVersion = Apply.engineVersionFor(orderedCandidate);
    const engineVersion = Apply.newestEngineVersion(baselineVersion, candidateVersion);
    const scope = { contract: NAME, budgetId: orcamentoId(sources), filters: {
      de, ate, accountIds: [...(args.accountIds ?? [])].sort(),
      transactionIds: [...(args.transactionIds ?? [])].sort(), candidate: args.candidate,
      inputMode: mode, maxTransactions, sampleLimit,
      ...(engineVersion === Apply.LEGACY_ENGINE_VERSION ? {} : { engineVersion }) } };
    const page = paginate({ rows: lotes, order: [['key', 'asc']], size: lotesPorChamada,
      cursor: args.cursor, scope });
    const processado = processarLotes(page, { agregado, baselineRules, candidateRules: orderedCandidate,
      candidateRuleIds, operation: spec.operation, ctx, snapshots: trace.snapshots, mode, sampleLimit }, now);
    let cursor = page.nextCursor;
    let excedeuTempo = processado.excedeuTempo;
    if (excedeuTempo) {
      const ajuste = paginate({ rows: lotes, order: [['key', 'asc']], size: processado.processados,
        cursor: args.cursor, scope });
      cursor = ajuste.nextCursor;
    }
    const truncated = Boolean(cursor);
    return montarSaida({ args, de, ate, mode, spec, baselineRules, baselineVersion, candidateVersion,
      orderedCandidate, candidateRuleIds, rows, aggregated: agregado, truncated, cursor,
      trace, ctx, sampleLimit, maxTransactions, excedeuTempo, engineVersion, aviso: page.aviso,
      contasMotivo: contas.motivo });
  };
}

function contagemSuporte(eligibleCount, inconclusiveCount) {
  const supportedCount = eligibleCount - inconclusiveCount;
  return { eligibleCount, supportedCount, inconclusiveCount,
    supportedRate: eligibleCount > 0 ? supportedCount / eligibleCount : null };
}

/** Agendamento é a regra com `link-schedule`, que o próprio Actual cria. */
const ehAgendamento = rule => (rule.actions || []).some(action => action?.op === 'link-schedule');

/** Suporte do conjunto inteiro e, à parte, o das regras que não são de agendamento. */
function coberturaRegras(rules, inconclusivas) {
  const demais = rules.filter(rule => !ehAgendamento(rule));
  return { ...contagemSuporte(rules.length, inconclusivas.length),
    scheduleCount: rules.length - demais.length,
    nonSchedule: contagemSuporte(demais.length, regrasInconclusivas(demais).length) };
}

function coberturaLancamentos(agregado, eligibleCount, truncated) {
  const { processed: processedCount, partial: partialCount, byInputMode } = agregado;
  const completeCount = processedCount - partialCount;
  return { scope: 'processed_page', eligibleCount, processedCount, completeCount, partialCount,
    completeRate: processedCount > 0 ? completeCount / processedCount : null, truncated, byInputMode };
}

/** Monta o contrato público; separado para manter a função do executor curta. */
function montarSaida(contexto) {
  const { de, ate, mode, spec, baselineRules, orderedCandidate, baselineVersion, candidateVersion,
    candidateRuleIds, rows, aggregated, truncated, cursor, trace, ctx, sampleLimit,
    maxTransactions, excedeuTempo, engineVersion, aviso, contasMotivo } = contexto;
  const { originalSnapshot, currentState } = aggregated.byInputMode;
  const inputModeCounts = { originalSnapshot: originalSnapshot.completeCount + originalSnapshot.partialCount,
    currentState: currentState.completeCount + currentState.partialCount };
  const inconclusiveBaseline = regrasInconclusivas(baselineRules);
  const inconclusiveCandidate = regrasInconclusivas(orderedCandidate);
  const statusReasons = new Set();
  if (rows.length > 0 && mode === 'original_snapshot' && inputModeCounts.originalSnapshot === 0) {
    statusReasons.add('historical_input_unavailable');
  } else if (rows.length > 0 && mode === 'original_snapshot' && inputModeCounts.currentState > 0) {
    statusReasons.add('historical_input_partial');
  }
  if (aggregated.partial > 0) statusReasons.add('inconclusive_rules');
  if (contasMotivo) statusReasons.add(contasMotivo);
  if (truncated) statusReasons.add('truncated');
  if (excedeuTempo) statusReasons.add('time_budget');
  const transitions = [...aggregated.transitions.values()]
    .map(item => ({ ...item, volumeByCurrency: volumes(item.volumeByCurrency) }))
    .sort((left, right) => String(left.fromCategoryId).localeCompare(String(right.fromCategoryId), 'en')
      || String(left.toCategoryId).localeCompare(String(right.toCategoryId), 'en'));
  const categoryName = id => id === null ? null : ctx.categories.get(id) ?? null;
  return {
    meta: {
      de, ate, candidate: { operation: spec.operation, ruleId: spec.ruleId ?? null,
        stage: spec.stage ?? null, position: spec.position ?? null,
        positionIgnored: spec.position !== undefined, positionNote: spec.position !== undefined ? MOTIVO_POSICAO : null },
      inputMode: mode,
      effectiveInputMode: inputModeCounts.originalSnapshot > 0 && inputModeCounts.currentState > 0
        ? 'mixed' : inputModeCounts.originalSnapshot > 0 ? 'original_snapshot' : 'current_state',
      inputModeCounts,
      status: statusReasons.size ? 'partial' : 'complete',
      statusReasons: [...statusReasons],
      complete: statusReasons.size === 0,
      trace: { state: trace.estado, reason: trace.motivo, window: trace.janela,
        executions: trace.execucoes, snapshots: trace.snapshots.size },
      // O Pergunte corta o JSON por tamanho. O resumo cabe antes das listas de diagnóstico.
      coverage: {
        rules: {
          baseline: coberturaRegras(baselineRules, inconclusiveBaseline),
          candidate: coberturaRegras(orderedCandidate, inconclusiveCandidate),
        },
        transactions: coberturaLancamentos(aggregated, rows.length, truncated),
      },
      ruleSets: { baselineCount: baselineRules.length, candidateCount: orderedCandidate.length,
        candidateRuleIds, inconclusiveBaseline, inconclusiveCandidate },
      limits: { maxTransactions, timeBudgetMs: ORCAMENTO_TEMPO_MS, sampleLimit,
        regexConditions: NOTA_REGEX },
      risk: mode === 'current_state' ? RISCO_ESTADO_ATUAL : null,
      note: NOTA_DRY_RUN,
      conflictsNote: NOTA_CONFLITO,
    },
    dryRun: true,
    engineVersion,
    baselineFingerprint: fingerprint(baselineRules, baselineVersion),
    candidateFingerprint: fingerprint(orderedCandidate, candidateVersion),
    inputMode: mode,
    eligibleCount: rows.length,
    processedCount: aggregated.processed,
    truncated,
    matchCount: aggregated.matched,
    changedCount: aggregated.changed,
    resolvedUncategorizedCount: aggregated.resolvedUncategorized,
    newlyUncategorizedCount: aggregated.newlyUncategorized,
    regressionCandidates: aggregated.regressions,
    potentialConflicts: aggregated.conflicts,
    impactByField: Object.fromEntries([...aggregated.byField.entries()].sort(([a], [b]) => a.localeCompare(b, 'en'))),
    categoryTransitions: transitions.map(item => ({
      fromCategoryId: item.fromCategoryId, fromCategoryName: categoryName(item.fromCategoryId),
      toCategoryId: item.toCategoryId, toCategoryName: categoryName(item.toCategoryId),
      count: item.count, volumeByCurrency: item.volumeByCurrency })),
    volumeByCurrency: volumes(aggregated.volume),
    // Centavos ficam na avaliação e na agregação; a projeção pública sai em reais.
    examples: aggregated.examples.map(exemplo => ({ ...exemplo, amount: C.reais(exemplo.amount) })),
    ...(cursor ? { nextCursor: cursor } : {}),
    ...(aviso ? { aviso } : {}),
  };
}

const COMPARACOES_OUT = { completeCount: { type: 'integer' }, partialCount: { type: 'integer' } };
const SUPORTE_OUT = {
  eligibleCount: { type: 'integer' }, supportedCount: { type: 'integer' },
  inconclusiveCount: { type: 'integer' },
  supportedRate: { type: ['number', 'null'], description: 'supportedCount / eligibleCount' },
};
const COBERTURA_REGRAS_OUT = { type: 'object', properties: { ...SUPORTE_OUT,
  scheduleCount: { type: 'integer', description: 'regras com ação link-schedule' },
  nonSchedule: { type: 'object', properties: SUPORTE_OUT,
    description: 'suporte das regras que não são de agendamento' },
} };
const COBERTURA_OUT = { type: 'object', properties: {
  rules: { type: 'object', properties: { baseline: COBERTURA_REGRAS_OUT, candidate: COBERTURA_REGRAS_OUT } },
  transactions: { type: 'object', properties: {
    scope: { type: 'string', enum: ['processed_page'] },
    eligibleCount: { type: 'integer' }, processedCount: { type: 'integer' },
    ...COMPARACOES_OUT,
    completeRate: { type: ['number', 'null'], description: 'completeCount / processedCount' },
    truncated: { type: 'boolean' },
    byInputMode: { type: 'object', properties: {
      originalSnapshot: { type: 'object', properties: COMPARACOES_OUT },
      currentState: { type: 'object', properties: COMPARACOES_OUT },
    } },
  } },
} };

const definicoes = [
  { name: NAME, title: 'Simular alteração nas regras de automação',
    description: 'Somente leitura: ensaio (dry-run) de uma alteração no conjunto de regras sobre lançamentos da janela.'
      + ' Roda o conjunto atual (baseline) e o conjunto alterado (candidato) em cópias independentes do'
      + ' MESMO estado de entrada e compara o estado FINAL de cada lançamento, não só o match da regra'
      + ' nova. candidate.operation: add (definition obrigatória), replace (ruleId existente +'
      + ' definition) ou disable (ruleId existente). A definition usa o formato do Actual: conditionsOp'
      + ' and/or, conditions com field/op/value e actions set. Só o subconjunto que o motor suporta é'
      + ' aceito: campos amount, account, category, payee, notes e imported_payee; set em category,'
      + ' payee, notes e account. imported_payee aceita is, contains e oneOf; amount aceita em'
      + ' options apenas inflow ou outflow, booleanos e nunca os dois ligados. A expressão regular (operação matches) é recusada na ENTRADA. Operador,'
      + ' campo ou ação fora do subconjunto é recusado na ENTRADA; regra já existente com parte não'
      + ' suportada fica inconclusive e o lançamento partial, nunca aplicada pela metade; regra existente'
      + ' com matches também fica inconclusive, porque a expressão nunca é executada. A ordem é a do'
      + ' Actual: pre → regular → post, pontuação das condições e id; uma'
      + ' regra posterior que altera o mesmo campo decide o resultado final; só o override que atinge a'
      + ' regra candidata entra em potentialConflicts. Ações de IA e regras'
      + ' nativas fora do motor não são executadas nem inferidas: cobertura fica parcial, sem resultado'
      + ' fictício. inputMode=original_snapshot (padrão) usa o estado de entrada do trace'
      + ' (inputState ou antes_json da primeira etapa); sem snapshot, usa o estado atual do lançamento e'
      + ' declara a limitação em meta, porque a categorização já feita pode enviesar o ensaio. Pedido'
      + ' explícito de original_snapshot sem nenhum snapshot fica meta.status=partial com motivo.'
      + ' current_state usa sempre o estado atual. meta.coverage mede suporte por conjunto e'
      + ' comparações completas e parciais entre os lançamentos processados na página, por fonte de entrada.'
      + ' Em coverage.rules, scheduleCount conta as regras de agendamento (ação link-schedule, não'
      + ' suportada) e nonSchedule mede só as demais.'
      + ' Limites: 10000 lançamentos e ~10 s por chamada; ao'
      + ' exceder, truncated=true e nextCursor assinado continua de forma determinística (data e id).'
      + ' Nada é gravado no banco, no orçamento, em arquivo ou na rede e nenhuma automação é disparada.'
      + ' regressionCandidates e potentialConflicts são simulados: apontam para revisão, não afirmam que'
      + ' a categoria proposta está certa. Pagina com nextCursor.' + C.DATA_NOTE,
    inputSchema: INPUT,
    outputSchema: C.objectOut({
      meta: { type: 'object', properties: {
        de: { type: 'string' }, ate: { type: 'string' }, candidate: { type: 'object' },
        inputMode: { type: 'string' }, effectiveInputMode: { type: 'string' },
        inputModeCounts: { type: 'object' }, status: { type: 'string' },
        statusReasons: { type: 'array', items: { type: 'string' } },
        complete: { type: 'boolean' }, trace: { type: 'object' }, ruleSets: { type: 'object' }, coverage: COBERTURA_OUT,
        limits: { type: 'object' }, risk: { type: ['string', 'null'] }, note: { type: 'string' },
        conflictsNote: { type: 'string' } } },
      dryRun: { type: 'boolean' }, engineVersion: { type: 'string' },
      baselineFingerprint: { type: 'string' }, candidateFingerprint: { type: 'string' },
      inputMode: { type: 'string' },
      eligibleCount: { type: 'integer' }, processedCount: { type: 'integer' },
      truncated: { type: 'boolean' }, matchCount: { type: 'integer' },
      changedCount: { type: 'integer' }, resolvedUncategorizedCount: { type: 'integer' },
      newlyUncategorizedCount: { type: 'integer' },
      regressionCandidates: { type: 'array', items: { type: 'object' } },
      potentialConflicts: { type: 'array', items: { type: 'object' } },
      impactByField: { type: 'object' },
      categoryTransitions: { type: 'array', items: { type: 'object', properties: {
        fromCategoryId: { type: ['string', 'null'] }, fromCategoryName: { type: ['string', 'null'] },
        toCategoryId: { type: ['string', 'null'] }, toCategoryName: { type: ['string', 'null'] },
        count: { type: 'integer' }, volumeByCurrency: { type: 'array', items: { type: 'object' } } } } },
      volumeByCurrency: { type: 'array', items: { type: 'object' } },
      examples: { type: 'array', items: { type: 'object', properties: {
        transactionId: { type: 'string' }, date: { type: 'string' }, currency: { type: 'string' },
        amount: C.money, baselineState: ESTADO_OUT, candidateState: ESTADO_OUT,
        changedFields: { type: 'array', items: { type: 'string' } },
        matchedRules: { type: 'array', items: { type: 'object' } },
        overrides: { type: 'array', items: { type: 'object' } },
        reasonCodes: { type: 'array', items: { type: 'string' } } } } },
      nextCursor: { type: 'string' },
      aviso: { type: 'object' },
    }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: { de: '2026-06-01', ate: '2026-06-30', inputMode: 'current_state',
    candidate: { operation: 'add', definition: { conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'contains', value: 'x' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }] } } } },
  createExecutor,
  NAME, LIMITE_LANCAMENTOS, ORCAMENTO_TEMPO_MS, AMOSTRA_PADRAO, AMOSTRA_MAX, LOTE,
  CAMPOS_ESTADO, validarCandidato, construirCandidatas, fingerprint, regrasInconclusivas,
  montarSaida, tamanhos,
};
