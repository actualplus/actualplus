'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  resolveIncomeBasis,
  resolveClassification,
  evaluatePillar,
  buildAccountFlow,
} = require('../actual/plano.js');

test('resolveIncomeBasis: mês encerrado usa somente receita recebida', () => {
  assert.deepEqual(resolveIncomeBasis({
    budgeted: 900000,
    received: 720000,
    scheduled: 180000,
    partial: false,
  }), {
    amount: 720000,
    kind: 'received',
    partial: false,
    available: true,
  });
});

test('resolveIncomeBasis: mês atual usa maior entre orçado e recebido + pendente', () => {
  assert.equal(resolveIncomeBasis({
    budgeted: 900000,
    received: 950000,
    scheduled: 100000,
    partial: true,
  }).amount, 1050000);
  assert.equal(resolveIncomeBasis({
    budgeted: 900000,
    received: 100000,
    scheduled: 200000,
    partial: true,
  }).amount, 900000);
});

test('resolveIncomeBasis: zero não vira base disponível', () => {
  assert.deepEqual(resolveIncomeBasis({ partial: false }), {
    amount: 0,
    kind: 'received',
    partial: false,
    available: false,
  });
});

test('resolveClassification: fixed vence overlap sem duplicar e reporta configuração', () => {
  const result = resolveClassification([
    { id: 'rent', grp: 'Casa', cat: 'Aluguel' },
    { id: 'fun', grp: 'Lazer', cat: 'Cinema' },
    { id: 'food', grp: 'Comida', cat: 'Mercado' },
  ], ['Casa', 'Cinema', 'Fantasma'], ['Aluguel', 'Lazer', 'Também ausente']);

  assert.deepEqual(result.rows.map(row => [row.id, row.bucket]), [
    ['rent', 'fixed'],
    ['fun', 'fixed'],
    ['food', 'other'],
  ]);
  assert.deepEqual(result.overlaps.map(row => row.id), ['rent', 'fun']);
  assert.deepEqual(result.unmatched, {
    fixed: ['Fantasma'],
    guiltFree: ['Também ausente'],
  });
  assert.deepEqual(result.configured, { fixed: true, guiltFree: true });
});

test('resolveClassification: guilt-free vazio é Big 3 opcional', () => {
  const result = resolveClassification(
    [{ id: 'rent', grp: 'Casa', cat: 'Aluguel' }],
    ['Casa'],
    [],
  );
  assert.deepEqual(result.enabled, { fixed: true, guiltFree: false });
  assert.deepEqual(result.configured, { fixed: true, guiltFree: false });
});

test('resolveClassification: referência por ID não arrasta homônimo de outro grupo', () => {
  // Dois "Seguro": R$ 100 no grupo Outros (o selecionado) e R$ 900 em Fixos.
  // Comparar por nome colocava os dois no balde; por ID, só o selecionado.
  const result = resolveClassification([
    { id: 'c-seguro-outros', grpId: 'g-outros', grp: 'Outros', cat: 'Seguro' },
    { id: 'c-seguro-fixos',  grpId: 'g-fixos',  grp: 'Fixos',  cat: 'Seguro' },
  ], [{ id: 'c-seguro-outros', tipo: 'categoria', name: 'Seguro' }], []);

  assert.deepEqual(result.rows.map(row => [row.id, row.bucket]), [
    ['c-seguro-outros', 'fixed'],
    ['c-seguro-fixos', 'other'],
  ]);
  assert.deepEqual(result.unmatched.fixed, []);
});

test('resolveClassification: grupo homônimo é distinguido pelo grpId', () => {
  // Um grupo chamado "Casa" selecionado; outro grupo também "Casa" (homônimo)
  // não pode entrar no balde só porque o texto coincide.
  const result = resolveClassification([
    { id: 'c1', grpId: 'g-casa-1', grp: 'Casa', cat: 'Aluguel' },
    { id: 'c2', grpId: 'g-casa-2', grp: 'Casa', cat: 'Luz' },
  ], [{ id: 'g-casa-1', tipo: 'grupo', name: 'Casa' }], []);

  assert.deepEqual(result.rows.map(row => [row.id, row.bucket]), [
    ['c1', 'fixed'],
    ['c2', 'other'],
  ]);
  assert.deepEqual(result.unmatched.fixed, []);
});

test('resolveClassification: referência por ID sem linha visível denuncia o rótulo em unmatched', () => {
  const result = resolveClassification(
    [{ id: 'c-outro', grpId: 'g-outros', grp: 'Outros', cat: 'Mercado' }],
    [{ id: 'c-escondida', tipo: 'categoria', name: 'Categoria oculta' }],
    [],
  );
  assert.deepEqual(result.unmatched.fixed, ['Categoria oculta']);
  assert.deepEqual(result.configured, { fixed: false, guiltFree: false });
});

test('evaluatePillar: sem receita ou configuração fica indisponível, nunca ok', () => {
  assert.deepEqual(evaluatePillar({
    amount: 540000,
    income: 0,
    targetRatio: 0.70,
    mode: 'cap',
  }), {
    amount: 540000,
    pct: null,
    target: 70,
    // Sem receita não há teto em reais a afirmar — `null`, e não zero.
    targetAmount: null,
    targetKind: 'ratio',
    ok: null,
    state: 'unavailable',
    reason: 'no_income',
    partial: false,
  });
  assert.equal(evaluatePillar({
    amount: 0,
    income: 1000000,
    targetRatio: 0.05,
    mode: 'floor',
    configured: false,
    unavailableReason: 'account_missing',
  }).reason, 'account_missing');
});

test('evaluatePillar: alvo absoluto compara valor e deriva o percentual', () => {
  // R$ 300 de compromisso sobre R$ 20.000 de receita: 1,5%, que arredonda para
  // 2% na exibição. A comparação NÃO pode usar o inteiro — 2% de R$ 20.000 são
  // R$ 400, e um aporte de R$ 300 (exatamente o combinado) sairia reprovado.
  const exato = evaluatePillar({
    amount: 30000, income: 2000000, targetAmount: 30000, mode: 'floor',
  });
  assert.equal(exato.ok, true);
  assert.equal(exato.targetAmount, 30000);
  assert.equal(exato.target, 2);
  assert.equal(exato.state, 'ok');

  const faltou = evaluatePillar({
    amount: 29999, income: 2000000, targetAmount: 30000, mode: 'floor',
  });
  assert.equal(faltou.ok, false);

  // Mês sem agendamento de aporte: não havia compromisso a cobrar.
  const semCompromisso = evaluatePillar({
    amount: 0, income: 2000000, targetAmount: 0, mode: 'floor',
  });
  assert.equal(semCompromisso.ok, true);
  assert.equal(semCompromisso.target, 0);

  // ...mas resgate líquido continua falhando: tirar da reserva não é cumprir.
  const resgate = evaluatePillar({
    amount: -50000, income: 2000000, targetAmount: 0, mode: 'floor',
  });
  assert.equal(resgate.ok, false);
  assert.equal(resgate.state, 'fail');
});

test('evaluatePillar: teto zerado é neutro e piso preserva valor negativo', () => {
  const cap = evaluatePillar({ amount: 0, income: 1000000, targetRatio: 0.7, mode: 'cap', partial: true });
  assert.equal(cap.state, 'zero');
  assert.equal(cap.ok, true);
  assert.equal(cap.partial, true);

  const floor = evaluatePillar({ amount: -100000, income: 1000000, targetRatio: 0.05, mode: 'floor' });
  assert.equal(floor.pct, -10);
  assert.equal(floor.ok, false);
  assert.equal(floor.state, 'fail');
});

test('buildAccountFlow: conta aportes/resgates confirmados e separa outros movimentos', () => {
  const flow = buildAccountFlow([
    { amount: 50000, transferredId: 'pair-in', counterpartyOffbudget: 0 },
    { amount: -20000, transferredId: 'pair-out', counterpartyOffbudget: 0 },
    { amount: 8000, transferredId: 'rebalance', counterpartyOffbudget: 1 },
    { amount: 9000, transferredId: 'usd-pair', counterpartyOffbudget: 0, counterpartyBrl: 0 },
    { amount: 7000, transferredId: 'missing-pair', counterpartyOffbudget: null, counterpartyBrl: null },
    { amount: 3000, transferredId: null, counterpartyOffbudget: null },
    { amount: -1000, transferredId: '', counterpartyOffbudget: null },
  ]);

  assert.deepEqual(flow, {
    available: true,
    reason: null,
    contributed: 50000,
    withdrawn: 20000,
    netContribution: 30000,
    otherFlow: 2000,
    reclassified: 24000,
  });
});

test('buildAccountFlow: indisponibilidade não é confundida com fluxo zero', () => {
  const flow = buildAccountFlow([], { available: false, reason: 'account_missing' });
  assert.equal(flow.available, false);
  assert.equal(flow.reason, 'account_missing');
  assert.equal(flow.netContribution, 0);
});
