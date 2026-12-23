// Condições ampliadas do ensaio de regras (`imported_payee oneOf` e `amount` com
// `inflow`/`outflow`), comparadas com o motor do Actual instalado num orçamento
// sintético e descartável. O esperado vem sempre de `rules-run`, nunca escrito à mão.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Apply = require('../actual/import-rules/apply-rules.js');

const NOTAS = [{ field: 'notes', op: 'set', value: 'casou' }];
const regra = (id, condition, value = 'c2') => ({ id, stage: null, conditionsOp: 'and',
  conditions: [condition], actions: [{ field: 'category', op: 'set', value }] });

/** Orçamento sintético no motor instalado, apagado ao fim do teste. @param {any} t */
async function motorSintetico(t) {
  const api = /** @type {any} */ (require('@actual-app/api'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actual-ensaio-ampliadas-'));
  t.after(async () => {
    try { await api.shutdown(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
  const engine = await api.init({ dataDir });
  await engine.send('create-budget', { budgetName: 'Fixture', avoidUpload: true });
  const account = await api.createAccount({ name: 'No orçamento' });
  return { api, engine, account };
}

/**
 * Compara o motor e o ensaio para uma condição; devolve os vereditos do motor.
 * @param {any} motor @param {any} condition
 * @param {Array<{transaction: object, state: object}>} inputs
 */
async function comparar({ api, engine, account }, condition, inputs) {
  const rule = await api.createRule({ stage: null, conditionsOp: 'and',
    conditions: [condition], actions: NOTAS });
  const nativos = [];
  const simulados = [];
  for (const { transaction, state } of inputs) {
    const result = await engine.send('rules-run',
      { transaction: { account, date: '2026-06-10', ...transaction } });
    nativos.push(result.notes === 'casou');
    simulados.push(Apply.conditionVerdict(state, condition).verdict);
  }
  await api.deleteRule(rule.id);
  assert.deepEqual(simulados, nativos, JSON.stringify(condition));
  return nativos;
}

test('diferencial: imported_payee oneOf segue o motor em caixa, espaços, vazio e nulo', async t => {
  const motor = await motorSintetico(t);
  const textos = [undefined, null, '', ' ', 'Loja Sol', 'loja sol', 'LOJA SOL', '  loja sol  ',
    'loja  sol', 'loja sol 2', 'sol', 'Mercado', 'AÇÃO', 'ação'];
  const inputs = textos.map(text => ({
    transaction: { amount: -500, ...(text === undefined ? {} : { imported_payee: text }) },
    state: { importedPayee: text ?? null },
  }));
  const listas = [['Loja Sol'], ['LOJA SOL', 'mercado'], ['  Loja Sol  '], ['loja  sol'], [' '],
    ['', 'loja sol'], [null, 'loja sol'], [''], [null], ['', null], [], ['Ação']];
  let casos = 0;
  for (const value of listas) {
    const condition = { field: 'imported_payee', op: 'oneOf', value };
    assert.equal(Apply.validateCondition(condition), null, JSON.stringify(value));
    casos += (await comparar(motor, condition, inputs)).filter(Boolean).length;
  }
  assert.ok(casos > 0);
});

test('diferencial: amount com inflow e outflow segue o motor no sinal, zero e limites', async t => {
  const motor = await motorSintetico(t);
  const valores = [-20000, -10751, -10750, -10000, -9250, -9249, -1, 0,
    1, 9249, 9250, 10000, 10750, 10751, 20000];
  const inputs = valores.map(amount => ({ transaction: { amount }, state: { amount } }));
  const opcoes = [{ inflow: true }, { outflow: true }, { inflow: false }, { outflow: false },
    { inflow: true, outflow: false }, { inflow: false, outflow: true }];
  const condicoes = [
    ...['is', 'isapprox', 'gt', 'gte', 'lt', 'lte'].flatMap(op =>
      [10000, 0, -10000].map(value => ({ op, value }))),
    ...[[10000, 20000], [20000, 10000], [0, 0], [-10000, 10000]]
      .map(([num1, num2]) => ({ op: 'isbetween', value: { num1, num2 } })),
  ];
  let casos = 0;
  for (const options of opcoes) {
    for (const item of condicoes) {
      const condition = { field: 'amount', ...item, options };
      assert.equal(Apply.validateCondition(condition), null, JSON.stringify(condition));
      casos += (await comparar(motor, condition, inputs)).filter(Boolean).length;
    }
  }
  assert.ok(casos > 0);
});

test('entrada desconhecida continua inconclusiva nas condições ampliadas', () => {
  for (const [state, condition] of [
    [{ importedPayee: undefined }, { field: 'imported_payee', op: 'oneOf', value: ['a'] }],
    [{ amount: undefined }, { field: 'amount', op: 'gt', value: 0, options: { inflow: true } }],
    [{ amount: null }, { field: 'amount', op: 'is', value: 0, options: { outflow: true } }],
  ]) {
    assert.deepEqual(Apply.conditionVerdict(state, condition),
      { verdict: null, reason: 'condition_not_evaluable' }, JSON.stringify(condition));
  }
});

test('opção desconhecida, não booleana, combinada ou fora de amount continua recusada', () => {
  const amount = options => ({ field: 'amount', op: 'gt', value: 1, options });
  for (const condition of [
    amount({ other: true }), amount({ inflow: 'true' }), amount({ outflow: 1 }),
    amount({ inflow: undefined }), amount({ inflow: true, outflow: true }),
    amount({ inflow: true, month: true }), amount('inflow'), amount([true]),
    { field: 'notes', op: 'is', value: 'a', options: { inflow: true } },
    { field: 'imported_payee', op: 'oneOf', value: ['a'], options: { outflow: true } },
  ]) {
    assert.equal(Apply.validateCondition(condition), 'unsupported_condition_options',
      JSON.stringify(condition));
  }
});

test('oneOf só entra em imported_payee e recusa item que o motor não lê como texto', () => {
  const validar = condition => Apply.validateCondition(condition);
  assert.equal(validar({ field: 'notes', op: 'oneOf', value: ['a'] }),
    'unsupported_condition_operator');
  for (const value of ['a', null, [1], [true], [{}], ['x'.repeat(2001)],
    Array.from({ length: 101 }, () => 'a')]) {
    assert.equal(validar({ field: 'imported_payee', op: 'oneOf', value }), 'invalid_oneof_value',
      JSON.stringify(value).slice(0, 40));
  }
  assert.equal(validar({ field: 'payee', op: 'oneOf', value: [] }), 'invalid_oneof_value');
});

test('oneOf pontua como no Actual e a regra posterior depende do estado anterior', () => {
  const oneOf = { field: 'imported_payee', op: 'oneOf', value: ['loja sol'] };
  const exata = regra('b-oneof', oneOf);
  const contem = regra('z-contains', { field: 'imported_payee', op: 'contains', value: 'sol' }, 'c1');
  const igual = regra('a-is', { field: 'imported_payee', op: 'is', value: 'loja sol' }, 'c3');
  assert.equal(Apply.scoreRule(exata), 18);
  assert.deepEqual(Apply.rankRules([igual, exata, contem]).map(item => item.id),
    ['z-contains', 'b-oneof', 'a-is']);

  const dependente = { ...regra('d', { field: 'category', op: 'is', value: 'c2' }), stage: 'post',
    actions: [{ field: 'notes', op: 'set', value: 'depois' }] };
  const saida = Apply.applyRules({ importedPayee: 'Loja Sol', categoryId: null, transferId: null,
    notes: null }, Apply.rankRules([dependente, exata, contem]));
  assert.equal(saida.state.categoryId, 'c2');
  assert.equal(saida.state.notes, 'depois');
  assert.equal(saida.partial, false);
});

test('a versão nova vale só para conjunto com condição ampliada válida', () => {
  const versao = (...conditions) =>
    Apply.engineVersionFor(conditions.map((condition, i) => regra(`r${i}`, condition)));
  const vazio = { field: 'notes', op: 'is', value: '' };
  const oneOf = { field: 'imported_payee', op: 'oneOf', value: ['a'] };
  const sinal = { field: 'amount', op: 'gt', value: 1, options: { inflow: false } };
  assert.equal(versao(oneOf), 'actual-26.12.0/sim-v4');
  assert.equal(versao(vazio, sinal), 'actual-26.12.0/sim-v4');
  assert.equal(versao(vazio), 'actual-26.12.0/sim-v3');
  for (const semMudanca of [
    { field: 'payee', op: 'oneOf', value: ['p1'] },
    { field: 'amount', op: 'gt', value: 1, options: {} },
    { ...sinal, options: { other: true } },
    { ...oneOf, value: [1] },
  ]) {
    assert.equal(versao(semMudanca), Apply.LEGACY_ENGINE_VERSION, JSON.stringify(semMudanca));
  }
});
