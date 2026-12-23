'use strict';
// Condições do contrato de empréstimo sem extrato: validação, persistência e períodos devidos.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { emBanco, esvaziar } = require('./_documentos.js');
const {
  validateTerms, applyTerms, pendingPeriods, nextPeriod, markPosted, segmentsOf, isEligible,
  createConditionsStore,
} = require('../actual/condicoes-divida.js');

/** @type {any} */
const PRE = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };
/** @returns {any} */
const emptyDoc = () => ({ schemaVersion: 1, contas: {} });

test('validateTerms normaliza e descarta campos que o tipo não usa', () => {
  const { terms, errors } = validateTerms({
    tipo: 'sem-correcao', taxa: { valor: 0.5, periodo: 'mensal' }, indice: { chave: 'ipca' }, diaBase: 7,
    deflacao: false, extra: 1,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(terms, { tipo: 'sem-correcao', taxa: null, indice: null, diaBase: 7, deflacao: false });
});

test('validateTerms: índice + taxa e % do CDI', () => {
  const { terms, errors } = validateTerms({
    tipo: 'indice-taxa', taxa: { valor: 0.01, periodo: 'anual' }, indice: { chave: 'cdi', percentualCdi: 110 },
    diaBase: 31, deflacao: true,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(terms?.indice, { chave: 'cdi', percentualCdi: 110 });
  const ipca = validateTerms({ tipo: 'indice', indice: { chave: 'ipca', percentualCdi: 120 }, diaBase: 1 });
  assert.deepEqual(ipca.terms?.indice, { chave: 'ipca', percentualCdi: null });
});

test('validateTerms recusa entradas inválidas', () => {
  const bad = input => validateTerms(input).errors.length > 0;
  assert.ok(bad(null));
  assert.ok(bad({ ...PRE, tipo: 'outro' }));
  assert.ok(bad({ ...PRE, diaBase: 0 }));
  assert.ok(bad({ ...PRE, diaBase: 32 }));
  assert.ok(bad({ ...PRE, diaBase: 1.5 }));
  assert.ok(bad({ ...PRE, taxa: null }));
  assert.ok(bad({ ...PRE, taxa: { valor: -0.01, periodo: 'mensal' } }));
  assert.ok(bad({ ...PRE, taxa: { valor: 1.5, periodo: 'mensal' } }));
  assert.ok(bad({ ...PRE, taxa: { valor: 0.02, periodo: 'semanal' } }));
  assert.ok(bad({ ...PRE, tipo: 'indice', indice: { chave: 'igpm' } }));
  assert.ok(bad({ ...PRE, tipo: 'indice', indice: null }));
  assert.ok(bad({ ...PRE, tipo: 'indice', indice: { chave: 'cdi', percentualCdi: 0 } }));
  assert.ok(bad({ ...PRE, deflacao: 'sim' }));
});

test('primeira gravação ativa as condições hoje, sem retroatividade', () => {
  const doc = applyTerms(emptyDoc(), 'a1', PRE, '2026-12-02');
  assert.deepEqual(doc.contas.a1, {
    condicoes: PRE, desde: '2026-12-02', ativadaEm: '2026-12-02', ultimoPeriodo: null, anteriores: [],
  });
});

test('mudar as condições fecha o trecho antigo até hoje; mesmas condições não mudam nada', () => {
  const first = applyTerms(emptyDoc(), 'a1', PRE, '2026-12-02');
  assert.equal(applyTerms(first, 'a1', PRE, '2026-12-20'), first);
  const novo = { ...PRE, taxa: { valor: 0.03, periodo: 'mensal' } };
  const second = applyTerms(first, 'a1', novo, '2026-12-20');
  assert.deepEqual(second.contas.a1.anteriores, [{ condicoes: PRE, de: '2026-12-02', ate: '2026-12-20' }]);
  assert.equal(second.contas.a1.desde, '2026-12-20');
  assert.equal(second.contas.a1.ativadaEm, '2026-12-02');
  assert.deepEqual(segmentsOf(second.contas.a1).map(s => [s.de, s.ate]),
    [['2026-12-02', '2026-12-20'], ['2026-12-20', '9999-12-31']]);
});

test('editar no mesmo dia substitui o trecho em vez de abrir um de zero dia', () => {
  const first = applyTerms(emptyDoc(), 'a1', PRE, '2026-12-02');
  const novo = { ...PRE, diaBase: 15 };
  const next = applyTerms(first, 'a1', novo, '2026-12-02');
  assert.deepEqual(next.contas.a1.anteriores, []);
  assert.deepEqual(next.contas.a1.condicoes, novo);
});

test('períodos devidos: o primeiro é parcial e os atrasados saem um por data-base', () => {
  const record = applyTerms(emptyDoc(), 'a1', PRE, '2026-12-02').contas.a1;
  assert.deepEqual(pendingPeriods(record, '2026-12-06'), []);
  const [first] = pendingPeriods(record, '2026-12-07');
  assert.deepEqual(first, { from: '2026-12-02', to: '2026-12-07', nominal: { from: '2026-11-07', to: '2026-12-07' } });
  const many = pendingPeriods(record, '2027-02-10');
  assert.deepEqual(many.map(p => p.to), ['2026-12-07', '2027-01-07', '2027-02-07']);
  assert.equal(many[1].from, '2026-12-07');
});

test('nextPeriod devolve a próxima data-base mesmo no futuro', () => {
  const record = applyTerms(emptyDoc(), 'a1', PRE, '2026-12-02').contas.a1;
  assert.equal(nextPeriod(record).to, '2026-12-07');
});

test('markPosted avança o último período e poda trechos já cobertos', () => {
  const first = applyTerms(emptyDoc(), 'a1', PRE, '2026-12-02');
  const second = applyTerms(first, 'a1', { ...PRE, diaBase: 7, taxa: { valor: 0.03, periodo: 'mensal' } }, '2026-12-05');
  const posted = markPosted(second.contas.a1, '2026-12-07');
  assert.equal(posted.ultimoPeriodo, '2026-12-07');
  assert.deepEqual(posted.anteriores, []);
  assert.equal(nextPeriod(posted).from, '2026-12-07');
});

test('mudar o dia-base preserva o calendário antigo até a mudança e o novo vale dali em diante', () => {
  const first = applyTerms(emptyDoc(), 'a1', PRE, '2026-11-07');
  const record = applyTerms(first, 'a1', { ...PRE, diaBase: 15 }, '2026-12-10').contas.a1;
  const periods = pendingPeriods(record, '2027-01-20');
  assert.deepEqual(periods.map(p => [p.from, p.to]),
    [['2026-11-07', '2026-12-07'], ['2026-12-07', '2026-12-15'], ['2026-12-15', '2027-01-15']]);
  assert.deepEqual(periods.map(p => p.nominal),
    [{ from: '2026-11-07', to: '2026-12-07' }, { from: '2026-11-15', to: '2026-12-15' },
      { from: '2026-12-15', to: '2027-01-15' }]);
  assert.deepEqual(segmentsOf(record).map(s => [s.condicoes.diaBase, s.de, s.ate]),
    [[7, '2026-11-07', '2026-12-10'], [15, '2026-12-10', '9999-12-31']]);
});

test('dia-base novo anterior ao dia da mudança só vale a partir do mês seguinte', () => {
  const first = applyTerms(emptyDoc(), 'a1', PRE, '2026-11-07');
  const record = applyTerms(first, 'a1', { ...PRE, diaBase: 8 }, '2026-12-10').contas.a1;
  assert.deepEqual(pendingPeriods(record, '2027-01-20').map(p => [p.from, p.to]),
    [['2026-11-07', '2026-12-07'], ['2026-12-07', '2027-01-08']]);
});

test('mudança só de taxa mantém o calendário e um período vencido sai com as condições antigas', () => {
  const first = applyTerms(emptyDoc(), 'a1', PRE, '2026-11-07');
  const record = applyTerms(first, 'a1', { ...PRE, taxa: { valor: 0.03, periodo: 'mensal' } }, '2026-12-10').contas.a1;
  assert.deepEqual(pendingPeriods(record, '2027-01-20').map(p => [p.from, p.to]),
    [['2026-11-07', '2026-12-07'], ['2026-12-07', '2027-01-07']]);
  const [overdue] = pendingPeriods(record, '2026-12-10');
  assert.deepEqual(overdue.to, '2026-12-07');
  assert.equal(segmentsOf(record)[0].condicoes.taxa?.valor, 0.02);
});

test('elegível só para empréstimo sem extrato e sem Loan vinculado', () => {
  const conta = { id: 'a1', papel: 'emprestimo', dividaId: null };
  assert.equal(isEligible({ conta, contract: null, loanLinked: false }), true);
  assert.equal(isEligible({ conta, contract: {}, loanLinked: false }), false);
  assert.equal(isEligible({ conta, contract: null, loanLinked: true }), false);
  assert.equal(isEligible({ conta: { ...conta, papel: 'corrente' }, contract: null, loanLinked: false }), false);
  assert.equal(isEligible({ conta: undefined, contract: null, loanLinked: false }), false);
});

test('store grava no banco, relê, e legado inválido volta vazio com aviso', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cond-'));
  const filePath = path.join(dir, 'condicoes-divida.json');
  const warnings = [];
  const store = createConditionsStore(emBanco(filePath, { onWarning: m => warnings.push(m) }));
  assert.deepEqual(store.read(), emptyDoc());
  assert.deepEqual(warnings, []);
  store.write(applyTerms(emptyDoc(), 'a1', PRE, '2026-12-02'));
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
  assert.equal(store.read().contas.a1.condicoes.diaBase, 7);
  esvaziar(filePath);
  fs.writeFileSync(filePath, '{"schemaVersion":1,"contas":{"a1":{"condicoes":{"tipo":"x"}}}}');
  assert.deepEqual(store.read(), emptyDoc());
  assert.equal(warnings.length, 1);
  assert.throws(() => store.write(/** @type {any} */ ({ schemaVersion: 1, contas: { a1: { nope: 1 } } })), /inválid/);
});
