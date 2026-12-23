'use strict';
// @ts-check
// Adaptador puro de APLICAÇÃO das regras do Actual para o ensaio da automação
// (AUT-03). A ordem do motor é a de `@actual-app/core` 26.12.0: etapas
// pre → regular (stage null) → post; dentro da etapa, `rankRules` ordena por
// pontuação das condições (is/isNot 10, oneOf/notOneOf 9, isapprox/isbetween 5,
// gt/gte/lt/lte 1, contains/matches/onBudget/offBudget 0; tudo exato dobra) e,
// no empate, pelo id. Estes testes fixam a paridade com esse motor para o
// subconjunto que o adaptador aceita; o que não consegue reproduzir vira
// `inconclusive`, nunca aplicação pela metade.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Apply = require('../actual/import-rules/apply-rules.js');

const REGRAS = {
  pre: (id, value = 'p2') => ({ id, stage: 'pre', conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'contains', value: 'loja' }],
    actions: [{ field: 'payee', op: 'set', value }] }),
  categoria: (id, value = 'c2') => ({ id, stage: null, conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
    actions: [{ field: 'category', op: 'set', value }] }),
  porFavorecido: (id, payee = 'p2', category = 'c9') => ({ id, stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: payee }],
    actions: [{ field: 'category', op: 'set', value: category }] }),
};

/** Estado no formato canônico do trace (`CAMPOS_ESTADO`). */
function estado(over = {}) {
  return {
    id: 't1', date: '2026-06-10', amount: -150000, notes: 'compra na padaria',
    importedPayee: 'DL*PADARIA 123', payeeId: 'p1', payeeName: 'Padaria',
    categoryId: null, accountId: 'a1', offbudget: 0, cleared: 0, transferId: null,
    isParent: false, currency: 'BRL', ...over,
  };
}

const CTX = {
  payees: new Map([['p1', 'Padaria'], ['p2', 'Mercado Central']]),
  accounts: new Map([
    ['a1', { id: 'a1', name: 'Banco Aurora', offBudget: false, currency: 'BRL' }],
    ['a2', { id: 'a2', name: 'Imóvel Exemplo', offBudget: true, currency: 'BRL' }],
  ]),
};

const aplicar = (state, rules, ctx = CTX) => Apply.applyRules(state, rules, ctx);

test('rankRules: pre antes de regular, regular antes de post, pontuação e id desempatam', () => {
  const regras = [
    { id: 'z-post', stage: 'post', conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: 'p1' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { id: 'b-contem', stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { id: 'a-contem', stage: null, conditionsOp: 'and',
      conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { id: 'm-exato', stage: null, conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: 'p1' }],
      actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { id: 'p-pre', stage: 'pre', conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: 'p1' }],
      actions: [{ field: 'payee', op: 'set', value: 'p2' }] },
  ];
  assert.deepEqual(Apply.rankRules(regras).map(rule => rule.id),
    ['p-pre', 'a-contem', 'b-contem', 'm-exato', 'z-post']);
});

test('empate usa o id por código, como o `<` do motor, e etapa legada vira pre', () => {
  const regra = id => ({ id, stage: null, conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'contains', value: 'x' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] });
  assert.deepEqual(Apply.rankRules([regra('a'), regra('B')]).map(rule => rule.id), ['B', 'a']);
  const legada = { ...regra('pre-antiga'), stage: 'cleanup' };
  assert.deepEqual(Apply.rankRules([legada, regra('z')]).map(rule => rule.id), ['pre-antiga', 'z']);
});

test('pontuação do Actual dobra quando todas as condições são exatas', () => {
  assert.equal(Apply.scoreRule(REGRAS.porFavorecido('r1')), 20);
  assert.equal(Apply.scoreRule(REGRAS.categoria('r1')), 0);
  assert.equal(Apply.scoreRule({ id: 'r', conditionsOp: 'or',
    conditions: [{ field: 'payee', op: 'is', value: 'p1' }, { field: 'notes', op: 'contains', value: 'x' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] }), 10);
});

test('paridade de condições com o Condition.eval do Actual 26.12.0', () => {
  /** @type {Array<[string, any, any]>} */
  const casos = [
    ['imported_payee contains ignora caixa', { field: 'imported_payee', op: 'contains', value: 'PADARIA' }, true],
    ['imported_payee is compara o texto literal sem aparar', { field: 'imported_payee', op: 'is', value: 'dl*padaria 123' }, true],
    ['notes contains ignora caixa', { field: 'notes', op: 'contains', value: 'PADARIA' }, true],
    ['category is null casa categoria vazia', { field: 'category', op: 'is', value: null }, true],
    ['payee is compara o id', { field: 'payee', op: 'is', value: 'p1' }, true],
    ['payee oneOf compara ids', { field: 'payee', op: 'oneOf', value: ['p9', 'p1'] }, true],
    ['account onBudget casa conta no orçamento', { field: 'account', op: 'onBudget', value: '' }, true],
    ['account is compara o id', { field: 'account', op: 'is', value: 'a1' }, true],
    ['amount isbetween aceita os dois lados', { field: 'amount', op: 'isbetween', value: { num1: -200000, num2: -100000 } }, true],
    ['amount gt recusa valor menor', { field: 'amount', op: 'gt', value: -500 }, false],
    ['amount isapprox usa 7,5% arredondado', { field: 'amount', op: 'isapprox', value: -150000 }, true],
  ];
  for (const [nome, condicao, esperado] of casos) {
    const regra = { id: 'r1', stage: null, conditionsOp: 'and', conditions: [condicao],
      actions: [{ field: 'category', op: 'set', value: 'c9' }] };
    const saida = aplicar(estado(), [regra]);
    assert.equal(saida.steps[0].matched, esperado, nome);
  }
});

test('paridade: categoria is null não casa transferência nem campo desconhecido', () => {
  const condicao = [{ field: 'category', op: 'is', value: null }];
  const regra = { id: 'r1', stage: null, conditionsOp: 'and', conditions: condicao,
    actions: [{ field: 'category', op: 'set', value: 'c9' }] };
  assert.equal(aplicar(estado({ transferId: 't2' }), [regra]).steps[0].matched, false);
  assert.equal(aplicar(estado({ categoryId: undefined }), [regra]).steps[0].matched, null);
});

test('conta desconhecida no snapshot deixa a condição inconclusiva, como onBudget', () => {
  for (const condicao of [
    { field: 'account', op: 'is', value: 'a1' },
    { field: 'account', op: 'onBudget', value: '' },
  ]) {
    const regra = { id: 'r1', stage: null, conditionsOp: 'and', conditions: [condicao],
      actions: [{ field: 'category', op: 'set', value: 'c9' }] };
    const saida = aplicar(estado({ accountId: undefined, offbudget: undefined }), [regra]);
    assert.equal(saida.steps[0].matched, null, condicao.op);
    assert.equal(saida.steps[0].inconclusive, true, condicao.op);
    assert.ok(saida.steps[0].reasonCodes.includes('unknown_account_state'), condicao.op);
    assert.equal(saida.partial, true);
    assert.equal(saida.state.categoryId, null);
  }
});

test('troca de conta não preenche o metadado onBudget ausente no snapshot', () => {
  const swap = { ...REGRAS.pre('swap'), actions: [{ field: 'account', op: 'set', value: 'a2' }] };
  const budget = { ...REGRAS.categoria('budget'),
    conditions: [{ field: 'account', op: 'onBudget', value: '' }] };
  for (const missing of [{ accountId: undefined, offbudget: undefined }, { offbudget: undefined }]) {
    const result = aplicar(estado({ importedPayee: 'loja', ...missing }), [swap, budget]);
    assert.equal(result.state.accountId, 'a2');
    assert.equal(result.steps[1].matched, null);
    assert.deepEqual(result.steps[1].reasonCodes, ['unknown_account_state']);
    assert.equal(result.partial, true);
  }
});

test('a versão considera atribuições de conta que podem preceder onBudget', () => {
  const swap = { ...REGRAS.pre('swap'), actions: [{ field: 'account', op: 'set', value: 'a2' }] };
  const budget = { ...REGRAS.categoria('budget'), conditions: [{ field: 'account', op: 'onBudget' }] };
  const version = rules => Apply.engineVersionFor(Apply.rankRules(rules));
  assert.equal(version([budget, swap]), Apply.ENGINE_VERSION);
  assert.equal(version([budget, { ...swap, stage: 'post' }]), Apply.LEGACY_ENGINE_VERSION);
  assert.equal(version([{ ...swap, conditions: budget.conditions }]), Apply.LEGACY_ENGINE_VERSION);
  assert.equal(version([budget, { ...swap, actions: [...swap.actions, { field: 'notes', op: 'set', value: null }] }]),
    Apply.LEGACY_ENGINE_VERSION);
});

test('paridade de ações: set em categoria, favorecido, notas e conta', () => {
  const regras = [
    { id: 'r1', stage: null, conditionsOp: 'and', conditions: [{ field: 'notes', op: 'contains', value: 'padaria' }],
      actions: [
        { field: 'category', op: 'set', value: 'c2' },
        { field: 'payee', op: 'set', value: 'p2' },
        { field: 'notes', op: 'set', value: 'nota nova' },
        { field: 'account', op: 'set', value: 'a2' },
      ] },
  ];
  const saida = aplicar(estado(), regras);
  assert.equal(saida.state.categoryId, 'c2');
  assert.equal(saida.state.payeeId, 'p2');
  assert.equal(saida.state.payeeName, 'Mercado Central');
  assert.equal(saida.state.notes, 'nota nova');
  assert.equal(saida.state.accountId, 'a2');
  assert.equal(saida.state.offbudget, 1);
  assert.equal(saida.partial, false);
  assert.deepEqual(saida.steps[0].changedFields.sort(),
    ['accountId', 'categoryId', 'notes', 'payeeId']);
});

test('U03.3: regra que altera o favorecido muda a entrada das regras seguintes', () => {
  const saida = aplicar(estado({ importedPayee: 'LOJA MODELO', payeeId: 'p1', payeeName: 'Padaria' }),
    [REGRAS.pre('r1', 'p2'), REGRAS.porFavorecido('r2', 'p2', 'c9')]);
  assert.equal(saida.state.payeeId, 'p2');
  assert.equal(saida.state.categoryId, 'c9');
  assert.deepEqual(saida.steps.map(step => [step.ruleId, step.matched]), [['r1', true], ['r2', true]]);
});

test('regra posterior sobrescreve a anterior e o estado final é o que conta', () => {
  const saida = aplicar(estado(), [REGRAS.categoria('r1', 'c3'), REGRAS.porFavorecido('r2', 'p1', 'c2')]);
  assert.equal(saida.state.categoryId, 'c2');
  assert.deepEqual(saida.overrides.map(item => [item.field, item.previousRuleId, item.byRuleId]),
    [['categoryId', 'r1', 'r2']]);
});

test('ação não suportada nunca é aplicada pela metade e deixa o lançamento partial', () => {
  const regra = { id: 'r1', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
    actions: [{ field: 'category', op: 'set', value: 'c2' },
      { field: 'date', op: 'set', value: '2026-01-01' }] };
  const saida = aplicar(estado(), [regra]);
  assert.equal(saida.state.categoryId, null);
  assert.equal(saida.partial, true);
  assert.equal(saida.steps[0].matched, true);
  assert.equal(saida.steps[0].applied, false);
  assert.ok(saida.steps[0].reasonCodes.includes('unsupported_action_field'));
});

test('condição matches em regra existente é inconclusiva e nunca executa a expressão', () => {
  const regra = { id: 'r1', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'matches', value: '(a|aa)+$' }],
    actions: [{ field: 'category', op: 'set', value: 'c2' }] };
  const catastrophe = estado({ notes: `${'a'.repeat(60)}!` });
  const inicio = Date.now();
  const saida = aplicar(catastrophe, [regra]);
  const decorrido = Date.now() - inicio;
  assert.equal(saida.steps[0].matched, null);
  assert.equal(saida.steps[0].applied, false);
  assert.equal(saida.steps[0].inconclusive, true);
  assert.ok(saida.steps[0].reasonCodes.includes('regex_condition_not_evaluated'));
  assert.ok(saida.reasonCodes.includes('regex_condition_not_evaluated'));
  assert.equal(saida.partial, true);
  assert.equal(saida.state.categoryId, null);
  assert.ok(decorrido < 1000, `avaliador gastou ${decorrido} ms`);
});

test('condição que o avaliador sabe julgar mas está fora do subconjunto fica inconclusiva', () => {
  // `payee contains` é avaliável por `conditionHolds` (usa o nome do favorecido),
  // mas o adaptador não o reproduz como `Condition.eval`: precisa ser
  // inconclusivo, com o mesmo motivo que `meta.ruleSets` publica.
  const regra = { id: 'r1', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'contains', value: 'pad' }],
    actions: [{ field: 'category', op: 'set', value: 'c9' }] };
  const saida = aplicar(estado(), [regra]);
  assert.equal(saida.steps[0].matched, null);
  assert.equal(saida.steps[0].applied, false);
  assert.equal(saida.steps[0].inconclusive, true);
  assert.ok(saida.steps[0].reasonCodes.includes('unsupported_condition_operator'));
  assert.ok(saida.reasonCodes.includes('unsupported_condition_operator'));
  assert.equal(saida.partial, true);
  assert.equal(saida.state.categoryId, null);
});

test('atribuição sem mudança de valor ainda entra no override de uma regra posterior', () => {
  const candidata = { id: 'cand', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'contains', value: 'padaria' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] };
  const post = { id: 'post', stage: 'post', conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'contains', value: 'padaria' }],
    actions: [{ field: 'category', op: 'set', value: 'c2' }] };
  const saida = aplicar(estado({ categoryId: 'c1' }), [candidata, post]);
  assert.equal(saida.state.categoryId, 'c2');
  assert.deepEqual(saida.steps[0].changedFields, []);
  assert.deepEqual(saida.overrides.map(item => [item.field, item.previousRuleId, item.byRuleId,
    item.previousValue, item.value]),
  [['categoryId', 'cand', 'post', 'c1', 'c2']]);
});

test('OR decide sem a regex e o resultado não fica partial', () => {
  const regra = { id: 'r1', stage: null, conditionsOp: 'or',
    conditions: [{ field: 'notes', op: 'matches', value: '(a|aa)+$' },
      { field: 'notes', op: 'contains', value: 'compra' }],
    actions: [{ field: 'category', op: 'set', value: 'c2' }] };
  const saida = aplicar(estado(), [regra]);
  assert.equal(saida.steps[0].matched, true);
  assert.equal(saida.partial, false);
});

test('condição não suportada é inconclusiva, mas AND com condição falsa não gera partial', () => {
  const inconclusiva = { id: 'r1', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'cleared', op: 'is', value: true }],
    actions: [{ field: 'category', op: 'set', value: 'c2' }] };
  const comFalsa = { ...inconclusiva, conditions: [
    { field: 'cleared', op: 'is', value: true },
    { field: 'notes', op: 'contains', value: 'inexistente' },
  ] };
  assert.equal(aplicar(estado(), [inconclusiva]).steps[0].matched, null);
  assert.equal(aplicar(estado(), [inconclusiva]).partial, true);
  assert.equal(aplicar(estado(), [comFalsa]).steps[0].matched, false);
  assert.equal(aplicar(estado(), [comFalsa]).partial, false);
});

test('OR com uma condição verdadeira casa mesmo com a outra inconclusiva', () => {
  const regra = { id: 'r1', stage: null, conditionsOp: 'or',
    conditions: [{ field: 'cleared', op: 'is', value: true },
      { field: 'notes', op: 'contains', value: 'padaria' }],
    actions: [{ field: 'category', op: 'set', value: 'c2' }] };
  const saida = aplicar(estado(), [regra]);
  assert.equal(saida.steps[0].matched, true);
  assert.equal(saida.state.categoryId, 'c2');
  assert.equal(saida.partial, false);
});

test('o estado de entrada não é mutado (cópias independentes)', () => {
  const entrada = estado();
  const copia = structuredClone(entrada);
  aplicar(entrada, [REGRAS.categoria('r1', 'c2')]);
  assert.deepEqual(entrada, copia);
});

test('validateRuleDefinition rejeita operador, campo e ação fora do subconjunto', () => {
  const invalidas = [
    { conditions: [{ field: 'payee', op: 'isNot', value: 'p1' }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'cleared', op: 'is', value: true }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'payee', op: 'contains', value: 'loja' }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'notes', op: 'oneOf', value: ['a'] }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'notes', op: 'is', value: null }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'notes', op: 'matches', value: '^compra' }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'notes', op: 'matches', value: '(a+)+$' }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'amount', op: 'gt', value: 100, options: { month: true } }], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
    { conditions: [{ field: 'imported_payee', op: 'contains', value: 'x' }], actions: [{ field: 'date', op: 'set', value: '2026-01-01' }] },
    { conditions: [{ field: 'imported_payee', op: 'contains', value: 'x' }], actions: [{ field: 'notes', op: 'append-notes', value: 'x' }] },
    { conditions: [], actions: [{ field: 'category', op: 'set', value: 'c1' }] },
  ];
  for (const definicao of invalidas) {
    assert.notEqual(Apply.validateRuleDefinition({ conditionsOp: 'and', ...definicao }), null,
      JSON.stringify(definicao));
  }
  assert.equal(Apply.validateRuleDefinition({ conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'matches', value: '^compra' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] }), 'regex_condition_not_supported');
  assert.equal(Apply.validateRuleDefinition({ stage: null, conditionsOp: 'and',
    conditions: [{ field: 'category', op: 'is', value: null }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] }), null);
  assert.equal(Apply.validateRuleDefinition({ stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: null }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }] }), null);
});

test('diferencial com o Actual instalado: onBudget ignora valor e is aceita texto vazio', async t => {
  const api = /** @type {any} */ (require('@actual-app/api'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actual-ensaio-regras-'));
  t.after(async () => {
    try { await api.shutdown(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
  const engine = await api.init({ dataDir });
  await engine.send('create-budget', { budgetName: 'Fixture', avoidUpload: true });
  const on = await api.createAccount({ name: 'No orçamento' });
  const off = await api.createAccount({ name: 'Fora do orçamento', offbudget: true });
  const cases = [
    ...[{}, { value: '' }, { value: null }, { value: 'ignorado' }, { value: false },
      { value: 42 }, { value: [] }, { value: {} }].map(value => ({
      condition: { field: 'account', op: 'onBudget', ...value }, expected: [true, false, true, false, true],
    })),
    ...['notes', 'imported_payee'].map(field => ({
      condition: { field, op: 'is', value: '' }, expected: [true, true, true, false, false],
    })),
  ];
  const inputs = [
    { account: on, offbudget: 0, text: undefined },
    { account: off, offbudget: 1, text: null },
    { account: on, offbudget: 0, text: '' },
    { account: off, offbudget: 1, text: ' ' },
    { account: on, offbudget: 0, text: 'compra' },
  ];
  for (const { condition, expected } of cases) {
    const definition = { stage: null, conditionsOp: 'and', conditions: [condition],
      actions: [{ field: 'notes', op: 'set', value: 'casou' }] };
    const rule = await api.createRule(definition);
    const verdicts = [];
    const simulated = [];
    for (const { account, offbudget, text } of inputs) {
      const transaction = { account, date: '2026-06-10', amount: -500,
        ...(text === undefined ? {} : { notes: text, imported_payee: text }) };
      const result = await engine.send('rules-run', { transaction });
      verdicts.push(result.notes === 'casou');
      const state = estado({ accountId: account, offbudget, notes: text ?? null, importedPayee: text ?? null });
      simulated.push(aplicar(state, [{ ...definition, id: rule.id }]).state.notes === 'casou');
    }
    await api.deleteRule(rule.id);
    assert.deepEqual(verdicts, expected, JSON.stringify(condition));
    assert.equal(Apply.validateRuleDefinition(definition), null, JSON.stringify(condition));
    assert.deepEqual(simulated, verdicts, JSON.stringify(condition));
  }
  for (const field of ['notes', 'imported_payee']) {
    for (const [op, value] of [['is', null], ['contains', '']]) {
      const definition = { stage: null, conditionsOp: 'and', conditions: [{ field, op, value }],
        actions: [{ field: 'notes', op: 'set', value: 'casou' }] };
      const reason = op === 'is' ? 'not-string' : 'no-empty-string';
      await assert.rejects(api.createRule(definition), { meta: { conditionErrors: [reason], actionErrors: null } });
      assert.equal(Apply.validateRuleDefinition(definition), 'invalid_text_value');
    }
  }
  assert.equal(Apply.validateCondition({ field: 'account', op: 'onBudget', value: null,
    options: { other: true } }), 'unsupported_condition_options');
  assert.deepEqual(Apply.conditionVerdict(estado({ notes: undefined }), { field: 'notes', op: 'is', value: '' }),
    { verdict: null, reason: 'condition_not_evaluable' });
});

test('diferencial com o Actual instalado: conta trocada em pre mantém o onBudget da origem', async t => {
  const api = /** @type {any} */ (require('@actual-app/api'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actual-ensaio-regras-'));
  t.after(async () => {
    try { await api.shutdown(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
  const engine = await api.init({ dataDir });
  await engine.send('create-budget', { budgetName: 'Fixture', avoidUpload: true });
  const on = await api.createAccount({ name: 'No orçamento' });
  const off = await api.createAccount({ name: 'Fora do orçamento', offbudget: true });
  const ctx = { accounts: new Map([[on, { offBudget: false }], [off, { offBudget: true }]]) };
  const onBudget = await api.createRule({ stage: null, conditionsOp: 'and',
    conditions: [{ field: 'account', op: 'onBudget', value: '' }],
    actions: [{ field: 'notes', op: 'set', value: 'casou' }] });
  const verdicts = [];
  const simulated = [];
  for (const [from, to, offbudget] of [[on, off, 0], [off, on, 1]]) {
    const swap = await api.createRule({ stage: 'pre', conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'is', value: 'trocar' }],
      actions: [{ field: 'account', op: 'set', value: to }] });
    const byId = await api.createRule({ stage: 'post', conditionsOp: 'and',
      conditions: [{ field: 'account', op: 'is', value: to }],
      actions: [{ field: 'notes', op: 'set', value: 'conta trocada' }] });
    const transaction = { account: from, date: '2026-06-10', amount: -500, notes: 'trocar' };
    const native = await engine.send('rules-run', { transaction });
    assert.equal(native.account, to);
    assert.equal(native.notes, 'conta trocada');
    await api.deleteRule(byId.id);
    const nativeOnBudget = await engine.send('rules-run', { transaction });
    verdicts.push(nativeOnBudget.notes === 'casou');

    const rules = Apply.rankRules([byId, onBudget, swap]);
    const input = estado({ accountId: from, offbudget, notes: 'trocar' });
    const result = Apply.applyRules(input, rules, ctx);
    assert.equal(result.state.accountId, native.account);
    assert.equal(result.state.offbudget, 1 - offbudget);
    assert.equal(result.state.notes, native.notes);
    simulated.push(result.steps.find(step => step.ruleId === onBudget.id).matched);
    assert.equal(result.steps[2].matched, true);
    await api.deleteRule(swap.id);
  }
  assert.deepEqual(verdicts, [true, false]);
  assert.deepEqual(simulated, verdicts);
});

const condicaoRecusada = { field: 'notes', op: 'matches', value: '^compra' };
const condicaoValida = { field: 'notes', op: 'contains', value: 'compra' };
const versaoComTrocaAnterior = troca => Apply.engineVersionFor(Apply.rankRules([
  { id: 'troca', stage: 'pre', actions: [{ field: 'account', op: 'set', value: 'a2' }], ...troca },
  { ...REGRAS.categoria('budget'), conditions: [{ field: 'account', op: 'onBudget', value: '' }] },
]));

test('regra que nunca casa não troca a conta nem promove a versão', () => {
  const casos = [
    { conditions: [condicaoRecusada] },
    { conditionsOp: 'and', conditions: [condicaoValida, condicaoRecusada] },
    { conditionsOp: 'or', conditions: [condicaoRecusada, condicaoRecusada] },
    { conditionsOp: 'and', conditions: [] },
    { conditionsOp: 'or', conditions: [] },
    {},
  ];
  for (const caso of casos) {
    assert.equal(versaoComTrocaAnterior(caso), Apply.LEGACY_ENGINE_VERSION, JSON.stringify(caso));
  }
});

test('OR com um ramo avaliável ainda pode trocar a conta e promove a versão', () => {
  const conditions = [condicaoRecusada, condicaoValida];
  assert.equal(versaoComTrocaAnterior({ conditionsOp: 'or', conditions }), Apply.ENGINE_VERSION);
  assert.equal(versaoComTrocaAnterior({ conditionsOp: 'and', conditions: [condicaoValida] }),
    Apply.ENGINE_VERSION);
});

test('regra sem condições não casa e é conclusiva', () => {
  for (const conditionsOp of ['and', 'or']) {
    const vazia = { ...REGRAS.categoria('vazia'), conditionsOp, conditions: [] };
    const saida = aplicar(estado(), [vazia]);
    assert.equal(saida.partial, false);
    assert.equal(saida.steps[0].matched, false);
    assert.equal(saida.steps[0].inconclusive, false);
    assert.deepEqual(saida.matchedRuleIds, []);
    assert.equal(saida.state.categoryId, estado().categoryId);
  }
});
