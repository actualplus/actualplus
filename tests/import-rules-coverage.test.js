'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  conditionImplies, conditionHolds, ruleCovers, ruleMatchesRow, safeToRetire, findRedundantRules,
} = require('../actual/import-rules/coverage.js');

const ON_BUDGET = { field: 'account', op: 'onBudget', value: '' };
const NO_CATEGORY = { field: 'category', op: 'is', value: null };

function payeeRule(id, text, payee = 'p-loja', extra = []) {
  return {
    id, stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'contains', value: text }, ...extra],
    actions: [{ field: 'payee', op: 'set', value: payee }],
  };
}

function categoryRule(id, payee, category, conditions = [{ ...ON_BUDGET }, { ...NO_CATEGORY }]) {
  return {
    id, stage: null, conditionsOp: 'and',
    conditions: [...conditions, { field: 'payee', op: 'is', value: payee }],
    actions: [{ field: 'category', op: 'set', value: category }],
  };
}

function row(overrides = {}) {
  return {
    id: 't', amount: -1000, account_id: 'a-on', offbudget: 0, payee_id: 'p-loja', payee_name: 'Loja',
    imported_payee: null, notes: '', category_id: null, ...overrides,
  };
}

test('texto implica como o Actual compara: minúsculas, espaços como escritos', () => {
  // Falha se a implicação ignorar maiúsculas de menos (repetida não detectada) ou juntar espaços (prova falsa).
  const contains = value => ({ field: 'notes', op: 'contains', value });
  const is = value => ({ field: 'notes', op: 'is', value });
  assert.equal(conditionImplies(contains('dl*lojarides'), contains('LojaRides')), true);
  assert.equal(conditionImplies(contains('lojarides'), contains('dl*lojarides')), false, 'a mais curta não implica a mais longa');
  assert.equal(conditionImplies(is('Viagem Loja'), is('viagem loja')), true);
  assert.equal(conditionImplies(is('VIAGEM  LOJA'), is('viagem loja')), false, 'o Actual não junta espaços');
  assert.equal(conditionImplies(is('Compra LOJA 12'), contains('loja')), true);
  assert.equal(conditionImplies({ field: 'notes', op: 'oneOf', value: ['loja a', 'LOJA B'] }, contains('loja')), true);
  assert.equal(conditionImplies({ field: 'payee', op: 'is', value: 'p-a' }, { field: 'payee', op: 'oneOf', value: ['p-a', 'p-b'] }), true);
  assert.equal(conditionImplies({ field: 'payee', op: 'is', value: 'P-A' }, { field: 'payee', op: 'is', value: 'p-a' }), false, 'ID compara exato');
  assert.equal(conditionImplies(contains('loja'), { field: 'imported_payee', op: 'contains', value: 'loja' }), false, 'campo diferente nunca implica');
});

test('regra mais ampla de mesmo destino cobre a estreita; destino diferente ou ação a mais nunca', () => {
  // Falha se a cobertura voltar a exigir conteúdo idêntico, ou aceitar regra que faz outra coisa.
  const broad = payeeRule('r-broad', 'Loja');
  const narrow = payeeRule('r-narrow', 'dl*lojarides');
  assert.equal(ruleCovers(broad, narrow), true);
  assert.equal(ruleCovers(narrow, broad), false);
  assert.equal(ruleCovers(broad, payeeRule('r-other', 'dl*lojarides', 'p-outra')), false, 'outro destino');
  const moreActions = { ...narrow, actions: [...narrow.actions, { field: 'category', op: 'set', value: 'c-x' }] };
  assert.equal(ruleCovers(broad, moreActions), false, 'a estreita faz mais coisas');
  const withOptions = { ...narrow, actions: [{ ...narrow.actions[0], hasOptions: true }] };
  assert.equal(ruleCovers(broad, withOptions), false, 'ação com opção (split) não se aposenta');
  const unguarded = { ...payeeRule('r-open', 'Loja'), conditions: [{ field: 'notes', op: 'contains', value: 'Loja' }] };
  assert.equal(ruleCovers(unguarded, narrow), true, 'sem guarda alcança mais');
  assert.equal(ruleCovers(broad, { ...narrow, conditions: [narrow.conditions[1]] }), false,
    'favorecido fora do orçamento importa: guarda de regra de favorecido tem que ser implicada');
});

test('regra "ou" cobre quando alguma alternativa cobre; e é coberta só se todas forem', () => {
  const legacy = {
    id: 'r-legacy', stage: null, conditionsOp: 'or',
    conditions: [{ field: 'payee', op: 'is', value: 'p-farma' }, { field: 'notes', op: 'contains', value: 'drogaria' }],
    actions: [{ field: 'category', op: 'set', value: 'c-farma' }],
  };
  const managed = categoryRule('r-managed', 'p-farma', 'c-farma');
  assert.equal(ruleCovers(legacy, managed), true, 'guardas de categoria não precisam ser provados');
  assert.equal(ruleCovers(managed, legacy), false, 'a alternativa por texto fica descoberta');
});

test('guarda de regra de categoria não vale para regra de favorecido no estágio normal', () => {
  const setsPayee = { ...categoryRule('r-p', 'p-a', 'x'), actions: [{ field: 'payee', op: 'set', value: 'p-b' }] };
  const narrower = { ...setsPayee, id: 'r-q', conditions: [{ field: 'payee', op: 'is', value: 'p-a' }] };
  assert.equal(ruleCovers(setsPayee, narrower), false);
});

test('aposentar é inseguro quando outra regra do estágio define outro valor e pode casar', () => {
  // Falha se a remoção deixar outra regra decidir o que a estreita decidia (o Actual fica com a última).
  const broad = payeeRule('r-broad', 'Loja');
  const narrow = payeeRule('r-narrow', 'lojarides');
  const nested = payeeRule('r-nested', 'rides', 'p-outra');
  assert.equal(safeToRetire(broad, narrow, [broad, narrow, nested], []), false, 'texto aninhado casa sem precisar de histórico');
  const unrelated = payeeRule('r-unrelated', 'mercado', 'p-outra');
  assert.equal(safeToRetire(broad, narrow, [broad, narrow, unrelated], []), true, 'sem prova nem histórico, não colide');
  assert.equal(safeToRetire(broad, narrow, [broad, narrow, unrelated], [row({ notes: 'lojarides mercado' })]), false,
    'histórico com uma transação casando as duas');
  const otherStage = { ...unrelated, stage: null };
  assert.equal(safeToRetire(broad, narrow, [broad, narrow, otherStage], [row({ notes: 'lojarides mercado' })]), true);
  const either = { ...unrelated, conditionsOp: 'or', conditions: [{ field: 'notes', op: 'contains', value: 'zzz' }, { field: 'notes', op: 'contains', value: 'yyy' }] };
  assert.equal(safeToRetire(broad, narrow, [broad, narrow, either], []), true, '"ou" colide só se alguma alternativa colidir');
});

test('agendamento bloqueia pela faixa de valor do Actual, não por ter data desconhecida', () => {
  // Falha se todo agendamento da conta bloquear (data não se julga) ou se o isapprox não for o de 7,5%.
  const keeper = categoryRule('r-keep', 'p-loja', 'c-a', []);
  const retired = categoryRule('r-old', 'p-loja', 'c-a');
  const schedule = {
    id: 'r-sched', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'account', op: 'is', value: 'a-on' }, { field: 'date', op: 'isapprox', value: { frequency: 'monthly' } },
      { field: 'amount', op: 'isapprox', value: -50000 }],
    actions: [{ field: 'category', op: 'set', value: 'c-outra' }],
  };
  const rules = [keeper, retired, schedule];
  assert.equal(safeToRetire(keeper, retired, rules, [row({ amount: -1000 })]), true);
  assert.equal(safeToRetire(keeper, retired, rules, [row({ amount: -53751 })]), true, '7,5% de 50000 = 3750: fora da faixa');
  assert.equal(safeToRetire(keeper, retired, rules, [row({ amount: -53750 })]), false, 'na borda da faixa');
  assert.equal(ruleMatchesRow(row({ amount: -50000 }), schedule), null, 'data de agendamento não se julga pelo histórico');
});

test('categoria vazia: a cobertura do histórico não olha a categoria da linha; o lançamento concreto olha', () => {
  const guard = { id: 'r-sem-cat', stage: null, conditionsOp: 'and', conditions: [NO_CATEGORY], actions: [{ field: 'category', op: 'set', value: 'c-a' }] };
  assert.equal(ruleMatchesRow(row({ category_id: 'c-b' }), guard), true, 'cobertura: linha categorizada ainda serve de guarda');
  assert.equal(ruleMatchesRow(row({ category_id: 'c-b' }), guard, { concrete: true }), false, 'lançamento categorizado não casa');
  assert.equal(ruleMatchesRow(row({ category_id: null }), guard, { concrete: true }), true, 'lançamento sem categoria casa');
});

test('redundantes: fica a regra máxima; equivalentes deixam uma só; ninguém é apagado sem quem cubra', () => {
  const broad = payeeRule('r-3', 'Loja');
  const narrowA = payeeRule('r-1', 'lojarides');
  const narrowB = payeeRule('r-2', 'dl*lojarides');
  const twinA = payeeRule('r-5', 'Mercado Bom', 'p-mercado');
  const twinB = payeeRule('r-4', 'mercado bom', 'p-mercado');
  const alone = payeeRule('r-6', 'farmacia', 'p-farma');
  const found = findRedundantRules([broad, narrowA, narrowB, twinA, twinB, alone], [], () => true)
    .map(item => [item.retired.id, item.keeper.id]).sort();
  assert.deepEqual(found, [['r-1', 'r-3'], ['r-2', 'r-3'], ['r-5', 'r-4']]);
  const manageable = rule => rule.id === 'r-5';
  assert.deepEqual(findRedundantRules([twinA, twinB], [], manageable).map(item => item.keeper.id), ['r-5'],
    'entre equivalentes fica a que a Automação administra');
});

test('"corresponde a" com alternativas literais é "contém alguma delas"', () => {
  // Falha se a regra única com alternativas não for reconhecida como cobrindo as regras que juntou.
  const { literalAlternatives } = require('../actual/import-rules/coverage.js');
  const matches = value => ({ field: 'notes', op: 'matches', value });
  const contains = value => ({ field: 'notes', op: 'contains', value });
  assert.deepEqual(literalAlternatives('loja a|dl\\*loja'), ['loja a', 'dl*loja']);
  assert.equal(literalAlternatives('loja.*a'), null, 'regex de verdade não é lista de alternativas');
  assert.equal(literalAlternatives('a||b'), null);
  assert.equal(conditionImplies(contains('pix dl*loja 12'), matches('loja a|dl\\*loja')), true);
  assert.equal(conditionImplies(matches('lojaaa|lojab'), contains('loja')), true);
  assert.equal(conditionImplies(matches('lojaaa|mercado'), contains('loja')), false);
  assert.equal(conditionImplies(matches('loja.*a'), contains('loja')), false, 'padrão não literal só implica a si mesmo');
  const merged = { ...payeeRule('r-merged', 'x'), conditions: [{ ...ON_BUDGET }, matches('lojarides|mercado bom')] };
  assert.equal(ruleCovers(merged, payeeRule('r-a', 'dl*lojarides')), true);
  assert.equal(ruleMatchesRow(row({ notes: 'PIX MERCADO BOM 3' }), merged), true, 'o Actual casa sem maiúsculas');
});

test('regra de categoria aprendida pelo Actual nunca sai, mas pode ser a que fica', () => {
  // Falha se a Automação apagar "favorecido é X → categoria": o Actual a recriaria na próxima recategorização.
  const learned = { id: 'r-learned', stage: null, conditionsOp: 'and', conditions: [{ field: 'payee', op: 'is', value: 'p-loja' }], actions: [{ field: 'category', op: 'set', value: 'c-a' }] };
  const managed = categoryRule('r-managed', 'p-loja', 'c-a');
  const twin = { ...learned, id: 'r-twin' };
  const found = findRedundantRules([learned, managed, twin], [], rule => rule.id === 'r-managed')
    .map(item => [item.retired.id, item.keeper.id]);
  assert.deepEqual(found, [['r-managed', 'r-learned']]);
});

test('outros fluxos seguem sem julgar imported_payee oneOf nem amount com sinal', () => {
  const row = { imported_payee: '', amount: -500 };
  assert.equal(conditionHolds(row, { field: 'amount', op: 'lt', value: 0, options: { inflow: true } }),
    null);
  assert.equal(conditionHolds(row, { field: 'imported_payee', op: 'oneOf', value: [''] }), true);
});
