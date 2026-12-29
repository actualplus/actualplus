'use strict';
// Núcleo compartilhado pelo script e pelo app: `actual/divida-extrato.js`.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDebtContractsStore, validateStatement } = require('../actual/contratos-divida.js');
const core = require('../actual/divida-extrato.js');
const { emBanco } = require('./_documentos.js');

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'contratos', name), 'utf8'));
const CREDORA = () => fixture('credora-exemplo.json');
const BANCO = () => fixture('banco-exemplo.json');
const ANTERIOR = () => fixture('credora-anterior-exemplo.json');

function simpleStatement() {
  const doc = BANCO();
  Object.assign(doc.contrato, { extratoEm: '2026-12-18', numero: 'CONTRATO-TESTE-DDC',
    instituicao: 'Crédito Exemplo', amortizacao: 'PRICE', indexador: null, prazoRemanescente: null, prestacao: 12500 });
  const row = (vencimento, pagamento, saldoApos) => ({
    vencimento, pagamento, saldoApos, saldoAnterior: null, amortizacao: 10000, juros: 2500,
    correcao: null, iof: null, seguro: null, taxas: null, mora: null, amortizacaoJuros: null,
    fgts: null, prestacao: 12500,
  });
  doc.prestacoes = [
    row('2026-11-15', '2026-11-15', 20000),
    row('2026-12-15', '2026-12-18', 10000),
    row('2027-01-15', null, null),
  ];
  return doc;
}

function tmpStore(record) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-core-'));
  const filePath = path.join(dir, 'contratos-divida.json');
  if (record) fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, contas: { c1: record } }));
  return createDebtContractsStore(emBanco(filePath));
}

/** SDK em memória: um lançamento inicial em 2026-08-25. */
function fakeApi(initial, { drop = false } = {}) {
  const entries = [{ date: '2026-08-25', amount: initial }];
  return {
    entries,
    getTransactions: async (_id, from, to) => entries.filter(e => e.date >= from && e.date <= to),
    addTransactions: async (_id, list) => { if (!drop) entries.push(...list); },
    sync: async () => {},
  };
}

test('previewStatement: credora ⇒ alvo, razão e lançamento corretos, sem gravar', () => {
  const store = tmpStore();
  const { merged, plan } = core.previewStatement({
    contaId: 'c1', incoming: CREDORA(), store, readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 0 }),
  });
  assert.equal(merged.contrato.numero, 'CONTRATO-TESTE-CREDORA');
  assert.deepEqual(plan, {
    action: 'post', date: '2026-08-25', amount: -350000, target: -180350000,
    notes: 'Saldo do extrato de 16/09/2026 (prestação de 08/2026)',
  });
  assert.deepEqual(store.read().contas, {});
});

test('previewStatement: contrato de outro número ⇒ StatementError otherContract, mesma mensagem de sempre', () => {
  const store = tmpStore(CREDORA());
  assert.throws(() => core.previewStatement({ contaId: 'c1', incoming: BANCO(), store, readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) }),
    (/** @type {any} */ e) => e.code === 'otherContract' && /≠ registrado CONTRATO-TESTE-CREDORA; contrato encerrado vai com --anterior/.test(e.message)
      && e.found === BANCO().contrato.numero && e.expected === 'CONTRATO-TESTE-CREDORA');
});

test('previewStatement: extrato inválido e extrato que não fecha viram erros com código e lista', () => {
  const store = tmpStore();
  const bad = CREDORA();
  bad.prestacoes[1].saldoApos += 100;
  assert.throws(() => core.previewStatement({ contaId: 'c1', incoming: bad, store, readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) }),
    (/** @type {any} */ e) => e.code === 'invalid' && /^extrato inválido:\n {4}prestação 2026-09-25: saldo após não fecha/.test(e.message)
      && e.errors.length === 1);
});

test('applyStatement: lança, sincroniza, confere e grava o contrato (nessa ordem)', async () => {
  const store = tmpStore();
  const api = fakeApi(-180000000);
  const seen = [];
  const result = await core.applyStatement({
    contaId: 'c1', incoming: CREDORA(), api, store, onPlan: (_merged, plan) => seen.push(plan.action),
  });
  assert.deepEqual(seen, ['post']);
  assert.equal(result.ledgerAfter, -180350000);
  assert.equal(api.entries.at(-1).amount, -350000);
  assert.equal(store.read().contas.c1.contrato.numero, 'CONTRATO-TESTE-CREDORA');
});

test('applyStatement: razão que não confere depois do sync NÃO grava o contrato', async () => {
  const store = tmpStore();
  await assert.rejects(core.applyStatement({ contaId: 'c1', incoming: CREDORA(), api: fakeApi(-180000000, { drop: true }), store }),
    /razão ficou em .*esperado .*contrato NÃO gravado/);
  assert.deepEqual(store.read().contas, {});
});

test('applyStatement: lançamento depois da data do alvo bloqueia sem lançar nem gravar', async () => {
  const store = tmpStore();
  const api = fakeApi(-180000000);
  api.entries.push({ date: '2026-09-01', amount: -1 });
  await assert.rejects(core.applyStatement({ contaId: 'c1', incoming: CREDORA(), api, store }), /lançamento depois de 2026-08-25/);
  assert.equal(api.entries.length, 2);
  assert.deepEqual(store.read().contas, {});
});

test('applyStatement: extrato adulterado que não fecha é recusado antes de tocar no razão', async () => {
  const store = tmpStore();
  const api = fakeApi(-180000000);
  const bad = CREDORA();
  bad.prestacoes[1].saldoApos += 100;
  await assert.rejects(core.applyStatement({ contaId: 'c1', incoming: bad, api, store }), /extrato inválido/);
  assert.equal(api.entries.length, 1);
});

test('planLines: mesmas linhas do dry-run e do --apply', () => {
  const store = tmpStore();
  const { merged, plan } = core.previewStatement({
    contaId: 'c1', incoming: CREDORA(), store, readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 0 }),
  });
  const lines = core.planLines({ rotulo: 'Empréstimo', id: 'c1' }, merged, plan, { apply: false, source: 'SQLite do daemon' });
  assert.equal(lines[0], '');
  assert.equal(lines[1], '  DRY-RUN (nada será gravado) · razão lido do SQLite do daemon');
  assert.equal(lines.at(-1), '  Lançamento : -R$ 3.500,00 em 2026-08-25 — "Saldo do extrato de 16/09/2026 (prestação de 08/2026)"');
  assert.equal(core.planLines({ rotulo: 'E', id: 'c1' }, merged, plan, { apply: true, source: 'SDK' })[1], '  APLICAR · razão lido do SDK');
});

test('summarizePlan: o resumo do app traz contrato, prestações, alvo, razão e lançamento', () => {
  const store = tmpStore(CREDORA());
  const { merged, plan } = core.previewStatement({
    contaId: 'c1', incoming: CREDORA(), store, readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 0 }),
  });
  assert.deepEqual(core.summarizePlan(merged, plan), {
    contract: { institution: 'Credora Exemplo', number: 'CONTRATO-TESTE-CREDORA', statementDate: '2026-09-16' },
    installments: { total: 2, paid: 1 },
    action: 'post', date: '2026-08-25', target: -180350000, ledger: -180000000, amount: -350000,
    notes: 'Saldo do extrato de 16/09/2026 (prestação de 08/2026)',
  });
});

test('assertOwnDataDir: recusa a pasta do daemon, aceita outra', () => {
  const config = { CACHE_DIR: '/x/cache', actualBudget: { dataDir: '/x/cache/actual-budget' } };
  assert.throws(() => core.assertOwnDataDir(config), /AB_DATA_DIR aponta para a pasta do daemon/);
  assert.doesNotThrow(() => core.assertOwnDataDir({ ...config, actualBudget: { dataDir: '/tmp/outra' } }));
});

test('ANTERIOR: previous grava só o registro (mergePrevious) e exige contrato atual', () => {
  const store = tmpStore(CREDORA());
  const { merged } = core.previewStatement({ contaId: 'c1', incoming: ANTERIOR(), previous: true, store,
    readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) });
  assert.equal(merged.anteriores.length, 1);
});

test('previewStatement: extrato do banco com prestação líquida do FGTS ⇒ invalid com a mensagem do encargo total', () => {
  const store = tmpStore();
  const liquido = BANCO();
  for (const p of liquido.prestacoes) if (p.fgts !== null) p.prestacao -= p.fgts;
  assert.throws(() => core.previewStatement({ contaId: 'c1', incoming: liquido, store, readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) }),
    (/** @type {any} */ e) => e.code === 'invalid' && /encargo total, antes da dedução do FGTS/.test(e.message));
});

test('prévia e aplicar completam o histórico do banco com os dados e o alvo do registro mais novo', async () => {
  const stored = BANCO();
  const incoming = BANCO();
  const august = stored.prestacoes.find(p => p.vencimento === '2026-08-01');
  incoming.prestacoes = incoming.prestacoes.filter(p => p.vencimento <= august.vencimento);
  incoming.prestacoes.at(-2).saldoApos = 212200000;
  Object.assign(incoming.prestacoes.at(-1), {
    pagamento: null, saldoAnterior: 212200000, juros: 1079000, amortizacao: 1100000,
    seguro: 108600, fgts: null, prestacao: 2287600, saldoApos: 211100000,
  });
  Object.assign(incoming.contrato, { extratoEm: '2026-07-16', prazoRemanescente: 242, prestacao: 2287600 });
  const expected = BANCO();
  expected.prestacoes.at(-4).saldoApos = 212200000;
  Object.assign(expected.prestacoes.at(-3), {
    saldoAnterior: 212200000, juros: 1079000, amortizacao: 1100000, saldoApos: 211100000,
  });
  const store = tmpStore(stored);
  const input = { contaId: 'c1', incoming, store };
  const api = fakeApi(-210000000);
  const preview = core.previewStatement({ ...input, readLedger: date => {
    assert.equal(date, '2026-09-01');
    return { ledgerAtDate: -210000000, entriesAfter: 0 };
  } });
  assert.deepEqual(preview.merged, expected);
  assert.deepEqual(store.read().contas.c1, stored);
  assert.equal(preview.plan.target, -210000000);
  assert.equal(preview.plan.action, 'none');

  const applied = await core.applyStatement({ ...input, api });
  assert.deepEqual(applied.plan, preview.plan);
  assert.deepEqual(applied.merged, expected);
  assert.deepEqual(store.read().contas.c1, expected);
  assert.equal(api.entries.length, 1);
});

for (const { label, extratoEm, prestacao, code } of [
  { label: 'mais novo sem a última prestação registrada como paga', extratoEm: '2026-12-19',
    prestacao: [], code: 'staleBalance' },
  { label: 'da mesma emissão sem o saldo da última paga', extratoEm: '2026-12-18',
    prestacao: [{ ...simpleStatement().prestacoes[1], saldoApos: null }], code: 'missingBalance' },
]) {
  test(`prévia e aplicar recusam extrato ${label}`, async () => {
    const stored = simpleStatement();
    const incoming = simpleStatement();
    incoming.contrato.extratoEm = extratoEm;
    incoming.prestacoes.splice(1, 1, ...prestacao);
    const store = tmpStore(stored);
    const input = { contaId: 'c1', incoming, store };
    const readLedger = () => assert.fail('consultou o razão');
    const hasExpectedIssue = error => error instanceof core.StatementError
      && error.issue?.code === code && error.issue.date === '2026-12-15';
    assert.throws(() => core.previewStatement({ ...input, readLedger }), hasExpectedIssue);
    await assert.rejects(core.applyStatement({ ...input, api: { getTransactions: readLedger } }), hasExpectedIssue);
    assert.deepEqual(store.read().contas.c1, stored);
  });
}

for (const { fields, message } of [
  { fields: { saldoApos: null }, message: /prestação 2026-12-15: faltou o saldo/ },
  { fields: { saldoApos: 0 }, message: /prestação 2026-12-15: o saldo.*veio zerado/ },
  { fields: { pagamento: null }, message: /prestação 2026-12-15: não foi possível confirmar se a prestação foi paga ou está atrasada/ },
]) {
  test(`prévia e aplicar recusam ${JSON.stringify(fields)} antes de consultar o razão ou gravar`, async () => {
    const stored = simpleStatement();
    stored.contrato.extratoEm = '2026-11-18';
    stored.prestacoes = stored.prestacoes.slice(0, 1);
    const store = tmpStore(stored);
    const incoming = simpleStatement();
    Object.assign(incoming.prestacoes[1], fields);
    const readLedger = () => assert.fail('consultou o razão');
    const api = { getTransactions: readLedger, addTransactions: () => assert.fail('lançou no razão') };

    assert.match(validateStatement(incoming).join('\n'), message);
    assert.throws(() => core.previewStatement({ contaId: 'c1', incoming, store, readLedger }), message);
    await assert.rejects(core.applyStatement({ contaId: 'c1', incoming, store, api }), message);
    assert.deepEqual(store.read().contas.c1, stored);
  });
}

test('prestação atrasada é aceita quando o documento confirma que ainda está em aberto', () => {
  const statement = simpleStatement();
  Object.assign(statement.prestacoes[1], { pagamento: null, saldoApos: null });
  const readLedger = () => ({ ledgerAtDate: -20000, entriesAfter: 0 });
  const input = { contaId: 'c1', store: tmpStore(), readLedger };
  const incoming = { ...statement, prestacoesEmAberto: ['2026-12-15'] };
  assert.equal(core.previewStatement({ ...input, incoming }).plan.target, -20000);
  assert.throws(() => core.previewStatement({ ...input, incoming: { ...incoming, prestacoesEmAberto: ['2027-01-15'] } }),
    /prestacoesEmAberto/);

  const stored = simpleStatement();
  assert.throws(() => core.previewStatement({ ...input, incoming, store: tmpStore(stored) }),
    /prestação já registrada de 2026-12-15/);
});

test('última prestação quitada aceita saldo zero', async () => {
  const incoming = simpleStatement();
  incoming.prestacoes.pop();
  incoming.prestacoes[1].saldoApos = 0;
  const { plan, ledgerAfter } = await core.applyStatement({ contaId: 'c1', incoming, store: tmpStore(), api: fakeApi(-10000) });
  assert.equal(plan.action, 'post');
  assert.equal(plan.date, '2026-12-15');
  assert.equal(ledgerAfter, 0);
});

test('sem nenhuma prestação paga, o extrato pode ser registrado sem lançamento', async () => {
  const incoming = simpleStatement();
  for (const p of incoming.prestacoes) Object.assign(p, { pagamento: null, saldoApos: null });
  const store = tmpStore();
  const readLedger = () => assert.fail('consultou o razão');
  const { plan } = core.previewStatement({ contaId: 'c1', incoming, store, readLedger });
  assert.equal(plan.action, 'no-target');
  const result = await core.applyStatement({ contaId: 'c1', incoming, store, api: {} });
  assert.equal(result.plan.action, 'no-target');
  assert.deepEqual(store.read().contas.c1, incoming);
});

test('sem saldo no cabeçalho, prévia e aplicação conferem a soma do principal em aberto', async () => {
  const incoming = { ...simpleStatement(), saldoDevedorAtualizado: null };
  const open = incoming.prestacoes[2];
  incoming.prestacoes.push({ ...open, vencimento: '2027-02-15' });
  incoming.contrato.prazoRemanescente = 2;
  const store = tmpStore();
  const readLedger = () => assert.fail('consultou o razão');
  const message = /prestação 2026-12-15: o saldo após o pagamento não bate com o principal das prestações em aberto/;

  assert.throws(() => core.previewStatement({ contaId: 'c1', incoming, store, readLedger }), message);
  await assert.rejects(core.applyStatement({ contaId: 'c1', incoming, store, api: { getTransactions: readLedger } }), message);
  assert.deepEqual(store.read().contas, {});

  incoming.prestacoes[1].saldoApos = 20001;
  assert.deepEqual(validateStatement(incoming), []);
  incoming.prestacoes[1].saldoApos = 10000;
  open.amortizacao = null;
  assert.deepEqual(validateStatement(incoming), []);
});

test('extrato parcial do banco com prazo desconhecido aceita o saldo total com uma prestação em aberto', () => {
  const incoming = BANCO();
  incoming.contrato.prazoRemanescente = null;
  const { plan } = core.previewStatement({ contaId: 'c1', incoming, store: tmpStore(),
    readLedger: () => ({ ledgerAtDate: -210000000, entriesAfter: 0 }) });
  assert.equal(plan.target, -210000000);
});

for (const { label, indexador, correcao, saldoApos } of [
  { label: 'TR e correção informada', indexador: 'TR', correcao: 1000, saldoApos: 0 },
  { label: 'correção informada sem indexador', indexador: null, correcao: 1000, saldoApos: 0 },
  { label: 'TR com correção não detalhada', indexador: 'TR', correcao: null, saldoApos: null },
]) {
  test(`extrato completo sem saldo no cabeçalho aceita ${label}`, () => {
    const incoming = BANCO();
    Object.assign(incoming.contrato, { prazoRemanescente: 1, indexador });
    incoming.prestacoes.at(-2).saldoApos = 1100000;
    Object.assign(incoming.prestacoes.at(-1), { saldoAnterior: 1100000, correcao,
      amortizacao: 1101000, amortizacaoJuros: 2175800, prestacao: 2286500, saldoApos });

    const { plan } = core.previewStatement({ contaId: 'c1', incoming, store: tmpStore(),
      readLedger: () => ({ ledgerAtDate: -1100000, entriesAfter: 0 }) });
    assert.equal(plan.target, -1100000);
  });
}

test('conferência do principal tolera o arredondamento das prestações e do saldo', () => {
  const doc = simpleStatement();
  const open = doc.prestacoes[2];
  doc.prestacoes.push({ ...open, vencimento: '2027-02-15' }, { ...open, vencimento: '2027-03-15' });
  doc.contrato.prazoRemanescente = 3;
  const paid = doc.prestacoes[1];
  paid.saldoApos = 30004;
  assert.deepEqual(validateStatement(doc), []);
  assert.deepEqual(validateStatement({ ...doc, saldoDevedorAtualizado: paid.saldoApos }), []);

  paid.saldoApos = 30005;
  assert.match(validateStatement(doc).join('\n'), /não bate com o principal/);
  assert.match(validateStatement({ ...doc, saldoDevedorAtualizado: paid.saldoApos }).join('\n'), /saldo do cabeçalho/);
});

test('documento descritivo usa o valor lido no cabeçalho quando o principal confere', async () => {
  const doc = simpleStatement();
  doc.prestacoes[0].saldoApos = null;
  doc.prestacoes[1].saldoApos = 10001;
  const incoming = { ...doc, saldoDevedorAtualizado: 10001, prestacoesEmAberto: [] };
  const store = tmpStore();
  const result = await core.applyStatement({ contaId: 'c1', incoming, store, api: fakeApi(-12000) });
  assert.equal(result.plan.target, -10001);
  assert.equal(result.ledgerAfter, -10001);
  assert.deepEqual(store.read().contas.c1, doc, 'os campos de conferência só existem no extrato recebido');

  doc.contrato.extratoEm = '2026-12-20';
  doc.prestacoes[1].saldoApos = incoming.saldoDevedorAtualizado = 10200;
  assert.match(validateStatement(incoming).join('\n'), /não foi possível confirmar o saldo do cabeçalho/);
  doc.prestacoes[1].saldoApos = incoming.saldoDevedorAtualizado = 10001;
  doc.prestacoes[2].amortizacao = null;
  assert.match(validateStatement(incoming).join('\n'), /não foi possível confirmar o saldo do cabeçalho/);
});

/** Registro com agosto e setembro cobrados e sem a separação; o extrato antigo os projetava.
 * `augustCharge` é a diferença, em centavos, entre o projetado e o cobrado em agosto. */
function olderProjection(augustCharge) {
  const stored = BANCO();
  const incoming = BANCO();
  incoming.prestacoes = incoming.prestacoes.filter(p => p.vencimento <= '2026-09-01');
  const [july, august, september] = incoming.prestacoes.slice(-3);
  july.saldoApos = 212200000;
  Object.assign(august, { pagamento: null, saldoAnterior: 212200000, juros: 1079000 + augustCharge,
    amortizacao: 1100000, amortizacaoJuros: 2179000 + augustCharge,
    prestacao: 2287500 + augustCharge, fgts: null, saldoApos: 211100000 });
  Object.assign(september, { pagamento: null, saldoAnterior: 211100000, juros: 1076900,
    amortizacao: 1100000, fgts: null, saldoApos: 210000000 });
  Object.assign(incoming.contrato, { extratoEm: '2026-07-16', prazoRemanescente: 242,
    prestacao: 2287500 });
  const expected = BANCO();
  expected.prestacoes.find(p => p.vencimento === '2026-07-01').saldoApos = 212200000;
  Object.assign(expected.prestacoes.find(p => p.vencimento === '2026-09-01'),
    { saldoAnterior: 211100000, juros: 1076900, amortizacao: 1100000 });
  return { stored, incoming, expected };
}

async function previewAndApply({ stored, incoming }) {
  const store = tmpStore(stored);
  const input = { contaId: 'c1', incoming, store };
  const readLedger = () => ({ ledgerAtDate: -210000000, entriesAfter: 0 });
  const preview = core.previewStatement({ ...input, readLedger });
  assert.deepEqual(store.read().contas.c1, stored);
  const applied = await core.applyStatement({ ...input, api: fakeApi(-210000000) });
  assert.deepEqual(applied.merged, preview.merged);
  assert.deepEqual(applied.discarded, preview.discarded);
  assert.deepEqual(store.read().contas.c1, preview.merged);
  return preview;
}

for (const diff of [50, -50, 3]) {
  test(`extrato antigo com cobrança divergente em ${diff} centavos aproveita só o resto`, async () => {
    const scenario = olderProjection(diff);
    const { merged, plan, discarded } = await previewAndApply(scenario);
    assert.deepEqual(merged, scenario.expected);
    assert.deepEqual(discarded, ['2026-08-01']);
    assert.equal(plan.target, -210000000);
    assert.equal(plan.action, 'none');
    assert.deepEqual(merged.contrato, scenario.stored.contrato);
    assert.deepEqual(core.summarizePlan(merged, plan, discarded).discarded, ['2026-08-01']);
    assert.match(core.planLines({ rotulo: 'E', id: 'c1' }, merged, plan,
      { apply: false, source: 'SDK', discarded }).join('\n'), /Projeção descartada : 2026-08-01/);
  });
}

test('extrato antigo com projeção que fecha dentro da tolerância é aproveitado', async () => {
  const { merged, discarded } = await previewAndApply(olderProjection(2));
  const august = merged.prestacoes.find(p => p.vencimento === '2026-08-01');
  assert.equal(august.juros, 1079002);
  assert.equal(august.amortizacao, 1100000);
  assert.equal(august.amortizacaoJuros, 2179000);
  assert.deepEqual(discarded, []);
});

test('saldo projetado que contradiz a prestação vizinha gravada é descartado', async () => {
  const scenario = olderProjection(0);
  scenario.stored.prestacoes.find(p => p.vencimento === '2026-07-01').saldoApos = 212300000;
  const { merged, discarded } = await previewAndApply(scenario);
  assert.deepEqual(discarded, ['2026-08-01']);
  assert.deepEqual(merged.prestacoes.find(p => p.vencimento === '2026-08-01'),
    scenario.stored.prestacoes.find(p => p.vencimento === '2026-08-01'));
});
