'use strict';
// @ts-check
// Adaptador PURO da aplicação de regras do Actual, usado pelo ensaio da automação
// (AUT-03). Sem SDK, sem I/O e sem rede: recebe uma cópia do estado do lançamento e
// as regras JÁ ordenadas, e devolve o estado final com as etapas de cada regra.
//
// Ordem do motor, conferida em `@actual-app/core` 26.12.0
// (`src/server/rules/rule-utils.ts`, `rankRules`):
//   1. etapas `pre` → regra comum (`stage === null`) → `post`;
//   2. dentro da etapa, pontuação crescente das condições: is/isNot 10,
//      oneOf/notOneOf 9, isapprox/isbetween 5, gt/gte/lt/lte 1,
//      contains/matches/onBudget/offBudget 0; se TODAS as condições forem
//      exatas (is, isNot, isapprox, oneOf, notOneOf), a pontuação dobra;
//   3. empate de pontuação: id crescente (o id é o desempate estável do Actual).
// O aparelho aplica as ações `set` na ordem declarada e cada regra enxerga o
// estado deixado pelas anteriores — trocar o favorecido muda a entrada seguinte.
//
// Só o subconjunto que `actual/import-rules/coverage.js` (`conditionHolds`) avalia
// com a MESMA semântica de `Condition.eval` é aceito. Campo/operador/ação fora
// dele torna a regra `inconclusive` (com `reasonCodes`) e o lançamento `partial`:
// nada é aplicado pela metade. Condições sobre campo desconhecido (snapshot
// histórico sem a chave) também são inconclusivas.
//
// Expressão regular (`matches`) NÃO é executada: não há limite de tempo confiável
// para o motor do JavaScript, e um padrão como `(a|aa)+$` bloqueia o daemon por
// segundos. A regra CANDIDATA com `matches` é recusada na entrada
// (`regex_condition_not_supported`); numa regra EXISTENTE a condição fica
// `inconclusive` (`regex_condition_not_evaluated`) e o lançamento `partial`.

const { conditionHolds } = require('./coverage.js');

const LEGACY_ENGINE_VERSION = 'actual-26.12.0/sim-v2';
const ENGINE_VERSION = 'actual-26.12.0/sim-v3';
const WIDENED_ENGINE_VERSION = 'actual-26.12.0/sim-v4';
/** Da mais antiga à mais nova: um ensaio com dois conjuntos declara a mais nova. */
const ENGINE_VERSIONS = Object.freeze([LEGACY_ENGINE_VERSION, ENGINE_VERSION, WIDENED_ENGINE_VERSION]);
const AMOUNT_SIGN_OPTIONS = new Set(['inflow', 'outflow']);
const MAX_CONDITIONS = 20;
const MAX_ACTIONS = 10;
const MAX_TEXT_VALUE = 2000;

const OP_SCORES = Object.freeze({
  is: 10, isNot: 10, oneOf: 9, notOneOf: 9, isapprox: 5, isbetween: 5,
  gt: 1, gte: 1, lt: 1, lte: 1, contains: 0, doesNotContain: 0, matches: 0,
  hasTags: 0, hasAnyTag: 0, onBudget: 0, offBudget: 0,
});
const EXACT_OPS = new Set(['is', 'isNot', 'isapprox', 'oneOf', 'notOneOf']);

/** Operadores que o avaliador existente reproduz como o `Condition.eval` do Actual. */
const CONDITION_OPS = Object.freeze({
  amount: new Set(['is', 'isapprox', 'isbetween', 'gt', 'gte', 'lt', 'lte']),
  account: new Set(['is', 'onBudget']),
  category: new Set(['is', 'oneOf']),
  payee: new Set(['is', 'oneOf']),
  notes: new Set(['is', 'contains']),
  imported_payee: new Set(['is', 'contains', 'oneOf']),
});
const TEXT_FIELDS = new Set(['notes', 'imported_payee']);
const ACTION_FIELDS = new Set(['category', 'payee', 'notes', 'account']);

/** Campo do estado canônico que cada ação altera. */
const ACTION_STATE_FIELD = Object.freeze({
  category: 'categoryId', payee: 'payeeId', notes: 'notes', account: 'accountId',
});

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** JSON com chaves ordenadas, para comparar valores de ação. */
function stable(value) {
  return JSON.stringify(value ?? null);
}

function hasOptions(item) {
  return item?.options !== undefined && item.options !== null
    && (typeof item.options !== 'object' || Array.isArray(item.options)
      || Object.keys(item.options).length > 0);
}

/** `imported_payee oneOf` e `amount` com opções: as formas que estrearam na `sim-v4`. */
function formaAmpliada(condition) {
  return (condition?.field === 'imported_payee' && condition.op === 'oneOf')
    || (condition?.field === 'amount' && hasOptions(condition));
}

/**
 * Só `inflow`/`outflow` booleanos em `amount`. As duas ligadas ficam de fora: o
 * motor não define essa combinação, apenas testa `outflow` antes num `if`.
 */
function opcoesDeSinal(condition) {
  const { field, options } = condition;
  return field === 'amount' && isRecord(options)
    && Object.entries(options).every(([nome, valor]) =>
      AMOUNT_SIGN_OPTIONS.has(nome) && typeof valor === 'boolean')
    && !(options.inflow && options.outflow);
}

/** @param {string} texto */
function textoValido(texto) {
  return typeof texto === 'string' && texto.length > 0 && texto.length <= MAX_TEXT_VALUE;
}

function igualdadeTextoVazio(condition) {
  return condition?.op === 'is' && condition.value === '' && TEXT_FIELDS.has(condition.field);
}

/**
 * Uma troca de conta só acontece se a regra puder casar e todas as ações forem
 * aplicáveis. Só a definição é olhada: nenhuma condição é avaliada.
 */
function podeTrocarConta(rule) {
  const conditions = rule.conditions || [];
  const actions = rule.actions || [];
  const avaliavel = condition => validateCondition(condition) === null;
  const podeCasar = conditions.length > 0 && (rule.conditionsOp === 'or'
    ? conditions.some(avaliavel) : conditions.every(avaliavel));
  return podeCasar && actions.some(action => action?.field === 'account')
    && actions.every(action => validateAction(action) === null);
}

/** Versão semântica de um conjunto na ordem em que será executado. */
function engineVersionFor(orderedRules) {
  const ampliado = orderedRules.some(rule => (rule.conditions || []).some(condition =>
    formaAmpliada(condition) && validateCondition(condition) === null));
  if (ampliado) return WIDENED_ENGINE_VERSION;
  let podeAtribuirConta = false;
  for (const rule of orderedRules) {
    const semanticaAlterada = (rule.conditions || []).some(condition => {
      const onBudget = condition?.field === 'account' && condition.op === 'onBudget';
      return (igualdadeTextoVazio(condition) || (onBudget && (podeAtribuirConta
        || (condition.value !== '' && condition.value !== undefined)))) && validateCondition(condition) === null;
    });
    if (semanticaAlterada) return ENGINE_VERSION;
    // As condições precedem as ações da própria regra.
    podeAtribuirConta ||= podeTrocarConta(rule);
  }
  return LEGACY_ENGINE_VERSION;
}

/** A mais nova entre as versões dos conjuntos ensaiados. */
function newestEngineVersion(...versions) {
  return ENGINE_VERSIONS[Math.max(...versions.map(version => ENGINE_VERSIONS.indexOf(version)))];
}

/** O motor descarta item vazio ou nulo da lista e não exige que sobre algum. */
function listaImportadaValida(value) {
  return Array.isArray(value) && value.length <= 100
    && value.every(item => item === null || item === '' || textoValido(item));
}

/** @param {any} condition @returns {string|null} */
function validateCondition(condition) {
  if (!isRecord(condition)) return 'condition_must_be_object';
  if (condition.op === 'matches') return 'regex_condition_not_supported';
  const operadores = CONDITION_OPS[/** @type {keyof typeof CONDITION_OPS} */ (condition.field)];
  if (!operadores) return 'unsupported_condition_field';
  if (!operadores.has(condition.op)) return 'unsupported_condition_operator';
  if (hasOptions(condition) && !opcoesDeSinal(condition)) return 'unsupported_condition_options';
  const { value } = condition;
  if (condition.field === 'imported_payee' && condition.op === 'oneOf') {
    return listaImportadaValida(value) ? null : 'invalid_oneof_value';
  }
  if (condition.field === 'amount') {
    if (condition.op === 'isbetween') {
      return isRecord(value) && Number.isFinite(value.num1) && Number.isFinite(value.num2)
        ? null : 'invalid_amount_range';
    }
    return Number.isFinite(value) ? null : 'invalid_amount_value';
  }
  if (condition.field === 'account') {
    // O motor usa o metadado da conta e ignora completamente o valor do operador.
    if (condition.op === 'onBudget') return null;
    return textoValido(value) ? null : 'invalid_account_value';
  }
  if (condition.op === 'oneOf') {
    return Array.isArray(value) && value.length > 0 && value.length <= 100
      && value.every(item => textoValido(item)) ? null : 'invalid_oneof_value';
  }
  if ((condition.field === 'category' || condition.field === 'payee')
    && condition.op === 'is' && value === null) return null;
  if (igualdadeTextoVazio(condition)) return null;
  return textoValido(value) ? null : 'invalid_text_value';
}

/** @param {any} action @returns {string|null} */
function validateAction(action) {
  if (!isRecord(action)) return 'action_must_be_object';
  if (action.op !== 'set') return 'unsupported_action_operator';
  if (!ACTION_FIELDS.has(action.field)) return 'unsupported_action_field';
  if (hasOptions(action)) return 'unsupported_action_options';
  const { value } = action;
  if (action.field === 'notes') {
    return typeof value === 'string' && value.length <= MAX_TEXT_VALUE ? null : 'invalid_notes_value';
  }
  if (value === null && action.field !== 'account') return null;
  return textoValido(value) ? null : `invalid_${action.field}_value`;
}

/** @param {any} rule @returns {string|null} */
function validateRuleDefinition(rule) {
  if (!isRecord(rule)) return 'rule_must_be_object';
  if (![undefined, null, 'pre', 'post'].includes(rule.stage)) return 'invalid_stage';
  if (![undefined, 'and', 'or'].includes(rule.conditionsOp)) return 'invalid_conditions_op';
  if (!Array.isArray(rule.conditions) || rule.conditions.length < 1
    || rule.conditions.length > MAX_CONDITIONS) return 'invalid_conditions';
  if (!Array.isArray(rule.actions) || rule.actions.length < 1
    || rule.actions.length > MAX_ACTIONS) return 'invalid_actions';
  for (const condition of rule.conditions) {
    const reason = validateCondition(condition);
    if (reason) return reason;
  }
  for (const action of rule.actions) {
    const reason = validateAction(action);
    if (reason) return reason;
  }
  return null;
}

/** @param {any} rule */
function scoreRule(rule) {
  const total = (rule?.conditions || []).reduce((score, condition) =>
    score + (OP_SCORES[condition?.op] ?? 0), 0);
  const todasExatas = (rule?.conditions || []).length > 0
    && (rule?.conditions || []).every(condition => EXACT_OPS.has(condition?.op));
  return todasExatas ? total * 2 : total;
}

const compareIds = (left, right) => {
  const a = String(left?.id ?? '');
  const b = String(right?.id ?? '');
  return a < b ? -1 : a > b ? 1 : 0;
};

/** @param {any[]} rules */
function rankRules(rules) {
  const buckets = { pre: [], null: [], post: [] };
  for (const rule of rules || []) {
    const stage = rule?.stage === 'pre' || rule?.stage === 'cleanup' || rule?.stage === 'modify'
      ? 'pre' : rule?.stage === 'post' ? 'post' : 'null';
    buckets[stage].push(rule);
  }
  for (const bucket of Object.values(buckets)) {
    bucket.sort((left, right) => scoreRule(left) - scoreRule(right) || compareIds(left, right));
  }
  return [...buckets.pre, ...buckets.null, ...buckets.post];
}

/** @param {any} state */
function rowView(state) {
  return {
    amount: state.amount,
    account_id: state.accountId,
    offbudget: state.offbudget,
    category_id: state.categoryId,
    payee_id: state.payeeId,
    payee_name: state.payeeName,
    notes: state.notes,
    imported_payee: state.importedPayee,
    transfer_id: state.transferId,
    is_parent: state.isParent,
  };
}

/** Como o `Condition.eval`: o zero passa nos dois sinais e a saída é comparada em módulo. */
function vereditoComSinal(state, condition) {
  const { inflow, outflow } = condition.options;
  let { amount } = state;
  if (!Number.isFinite(amount)) return null;
  if (outflow) {
    if (amount > 0) return false;
    amount = -amount;
  } else if (inflow && amount < 0) return false;
  return conditionHolds({ amount }, { ...condition, options: undefined }, { concrete: true });
}

/** O motor lê texto nulo como vazio e descarta os itens vazios: vazio nunca casa. */
function vereditoListaImportada(state, condition) {
  if (state.importedPayee === undefined) return null;
  const lido = String(state.importedPayee ?? '').toLowerCase();
  return condition.value.some(item => Boolean(item) && item.toLowerCase() === lido);
}

/** Formas que `conditionHolds` não avalia; os outros fluxos continuam sem elas. */
function vereditoAmpliado(state, condition) {
  const verdict = condition.field === 'amount'
    ? vereditoComSinal(state, condition) : vereditoListaImportada(state, condition);
  return { verdict, reason: verdict === null ? 'condition_not_evaluable' : null };
}

/**
 * Condição isolada. Devolve `true`/`false` ou `null` (não julgável).
 * @param {any} state @param {any} condition @param {any} [inputState]
 * @returns {{verdict: boolean|null, reason: string|null}}
 */
function conditionVerdict(state, condition, inputState = state) {
  // Nunca executa a expressão regular de uma regra já existente: sem limite de
  // tempo confiável, um padrão catastrófico bloquearia o event loop do daemon.
  if (condition?.op === 'matches') return { verdict: null, reason: 'regex_condition_not_evaluated' };
  // A MESMA validação de campo/operador da entrada vale para a regra existente.
  // `conditionHolds` sabe avaliar mais operadores (por exemplo `payee contains`)
  // do que o subconjunto que reproduz o `Condition.eval`; aplicá-los aqui daria
  // um veredito fora do contrato, em desacordo com `meta.ruleSets`. Os ramos
  // especiais abaixo só rodam depois desta checagem.
  const invalida = validateCondition(condition);
  if (invalida) return { verdict: null, reason: invalida };
  try {
    if (formaAmpliada(condition)) return vereditoAmpliado(state, condition);
    if ((condition?.field === 'category' || condition?.field === 'payee')
      && condition.op === 'is' && condition.value === null) {
      const campo = condition.field === 'category' ? state.categoryId : state.payeeId;
      if (campo === undefined) return { verdict: null, reason: 'unknown_state_field' };
      if (condition.field === 'category') {
        if (state.transferId === undefined) return { verdict: null, reason: 'unknown_transfer_state' };
        if (state.transferId !== null) return { verdict: false, reason: null };
      }
      return { verdict: campo === null, reason: null };
    }
    if (condition?.field === 'account') {
      if (condition.op === 'onBudget') {
        // O Actual preenche `_account` antes das regras. Um set em `account`
        // troca o id, mas não o metadado consultado por `onBudget`.
        if (inputState.accountId === undefined || inputState.offbudget === undefined) {
          return { verdict: null, reason: 'unknown_account_state' };
        }
        return { verdict: Number(inputState.offbudget) === 0, reason: null };
      }
      if (state.accountId === undefined) {
        return { verdict: null, reason: 'unknown_account_state' };
      }
    }
    if (igualdadeTextoVazio(condition)) {
      const text = condition.field === 'notes' ? state.notes : state.importedPayee;
      if (text === undefined) return { verdict: null, reason: 'condition_not_evaluable' };
      return { verdict: text === null || text === '', reason: null };
    }
    const verdict = conditionHolds(rowView(state), condition, { concrete: true });
    return { verdict: verdict === null ? null : Boolean(verdict),
      reason: verdict === null ? 'condition_not_evaluable' : null };
  } catch {
    return { verdict: null, reason: 'condition_not_evaluable' };
  }
}

/** Combina as condições como `conditionsOp` do Actual; inconclusiva só quando precisa. */
function conditionsVerdict(state, rule, inputState) {
  // Como o `Rule.evalConditions` do Actual: regra sem condições nunca casa.
  if (rule?.conditions?.length === 0) return { verdict: false, reasons: [] };
  const reasons = [];
  const verdicts = [];
  for (const condition of rule?.conditions || []) {
    const resultado = conditionVerdict(state, condition, inputState);
    verdicts.push(resultado.verdict);
    if (resultado.reason) reasons.push(resultado.reason);
  }
  if ((rule?.conditionsOp ?? 'and') === 'or') {
    if (verdicts.includes(true)) return { verdict: true, reasons: [] };
    if (verdicts.includes(null) || verdicts.length === 0) return { verdict: null, reasons };
    return { verdict: false, reasons: [] };
  }
  if (verdicts.includes(false)) return { verdict: false, reasons: [] };
  if (verdicts.includes(null) || verdicts.length === 0) return { verdict: null, reasons };
  return { verdict: true, reasons: [] };
}

/** @param {any} state @param {any} action @param {any} ctx */
function setValue(state, action, ctx) {
  if (action.field === 'category') {
    state.categoryId = action.value;
  } else if (action.field === 'payee') {
    state.payeeId = action.value;
    state.payeeName = action.value === null ? null
      : ctx?.payees?.get(action.value) ?? undefined;
  } else if (action.field === 'notes') {
    state.notes = action.value;
  } else if (action.field === 'account') {
    state.accountId = action.value;
    const conta = ctx?.accounts?.get(action.value);
    state.offbudget = conta ? (conta.offBudget ? 1 : 0) : undefined;
  }
}

/**
 * Aplica as ações de UMA regra. `assignedFields` são os campos que alguma ação
 * escreveu, mesmo sem mudar o valor; `changedFields`, só os que mudaram de fato.
 * A distinção importa para os conflitos: reafirmar o valor atual ainda é uma
 * atribuição que uma regra posterior pode sobrescrever.
 */
function applyActions(state, actions, ctx) {
  const changedFields = [];
  const assignedFields = [];
  const before = {};
  for (const action of actions) {
    const campo = ACTION_STATE_FIELD[/** @type {keyof typeof ACTION_STATE_FIELD} */ (action.field)];
    if (!assignedFields.includes(campo)) assignedFields.push(campo);
    const antes = state[campo];
    setValue(state, action, ctx);
    const depois = state[campo];
    if (stable(antes) === stable(depois)) continue;
    if (!Object.hasOwn(before, campo)) before[campo] = antes;
    if (!changedFields.includes(campo)) changedFields.push(campo);
  }
  const after = Object.fromEntries(changedFields.map(campo => [campo, state[campo]]));
  const assignedAfter = Object.fromEntries(assignedFields.map(campo => [campo, state[campo]]));
  return { changedFields, assignedFields, before, after, assignedAfter };
}

/** Detecta a regra posterior que sobrescreve o valor de uma regra anterior. */
function registrarAtribuicoes(assignments, rule, assignedFields, after) {
  const overrides = [];
  for (const campo of assignedFields) {
    const anterior = assignments.get(campo);
    if (anterior && anterior.ruleId !== rule.id && stable(anterior.value) !== stable(after[campo])) {
      overrides.push({ field: campo, previousRuleId: anterior.ruleId, byRuleId: rule.id,
        previousValue: anterior.value, value: after[campo] });
    }
    assignments.set(campo, { ruleId: rule.id, value: after[campo] });
  }
  return overrides;
}

/** @param {any} inputState @param {any[]} rules @param {{payees?: Map<string,string>, accounts?: Map<string,any>}} [ctx] */
function applyRules(inputState, rules, ctx = {}) {
  const state = structuredClone(inputState);
  const steps = [];
  const overrides = [];
  const reasonCodes = new Set();
  const matchedRuleIds = [];
  const assignments = new Map();
  let partial = false;
  for (const rule of rules || []) {
    const avaliacao = conditionsVerdict(state, rule, inputState);
    if (avaliacao.verdict === false) {
      steps.push({ ruleId: rule.id, stage: rule.stage ?? null, matched: false,
        applied: false, inconclusive: false, reasonCodes: [], changedFields: [] });
      continue;
    }
    if (avaliacao.verdict === null) {
      partial = true;
      for (const reason of avaliacao.reasons) reasonCodes.add(reason);
      steps.push({ ruleId: rule.id, stage: rule.stage ?? null, matched: null,
        applied: false, inconclusive: true, reasonCodes: avaliacao.reasons, changedFields: [] });
      continue;
    }
    matchedRuleIds.push(rule.id);
    const acoes = (rule.actions || []).map(validateAction).filter(Boolean);
    if (acoes.length > 0) {
      partial = true;
      for (const reason of acoes) reasonCodes.add(reason);
      steps.push({ ruleId: rule.id, stage: rule.stage ?? null, matched: true,
        applied: false, inconclusive: true, reasonCodes: acoes, changedFields: [] });
      continue;
    }
    const aplicado = applyActions(state, rule.actions, ctx);
    overrides.push(...registrarAtribuicoes(assignments, rule,
      aplicado.assignedFields, aplicado.assignedAfter));
    steps.push({ ruleId: rule.id, stage: rule.stage ?? null, matched: true,
      applied: aplicado.changedFields.length > 0, inconclusive: false, reasonCodes: [],
      changedFields: aplicado.changedFields, before: aplicado.before, after: aplicado.after });
  }
  return { state, steps, overrides, matchedRuleIds, partial, reasonCodes: [...reasonCodes] };
}

module.exports = {
  ENGINE_VERSION, LEGACY_ENGINE_VERSION, engineVersionFor, newestEngineVersion,
  MAX_CONDITIONS, MAX_ACTIONS, OP_SCORES, CONDITION_OPS, ACTION_FIELDS, scoreRule, rankRules, conditionVerdict,
  conditionsVerdict, applyRules, validateCondition, validateAction,
  validateRuleDefinition,
};
