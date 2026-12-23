'use strict';
// Cada store de domínio: importa o JSON legado uma vez e, daí em diante, grava só no banco.
require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase, getDb } = require('../lib/db.js');
const { emBanco, bancoDe, esquecerDocumentos } = require('./_documentos.js');
const { createConditionsStore, applyTerms } = require('../actual/condicoes-divida.js');
const { createDebtContractsStore } = require('../actual/contratos-divida.js');
const { createPayslipStore } = require('../actual/holerite.js');
const { createInstallmentsStore } = require('../actual/installments-store.js');
const { createInvestmentsStore } = require('../actual/investments-store.js');
const { createFinancialProfileStore } = require('../actual/financial-profile-store.js');
const { createIdentityStore } = require('../actual/identity-store.js');
const { createConsentHealthStore } = require('../actual/consent-health-store.js');
const reconciliation = require('../actual/import-reconciliation-store.js');
const { createEmittedForecastStore } = require('../actual/projecao-emitida-store.js');
const { createScheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');
const { createFgtsExtratoStore } = require('../actual/fgts-extrato-store.js');
const { createIrpfManualStore } = require('../actual/irpf-manual.js');

const AT = '2026-10-10T10:00:00.000Z';
const LATER = '2026-10-11T10:00:00.000Z';
/** @type {import('../actual/correcao-divida.js').Terms} */
const TERMS = { tipo: 'prefixado', taxa: { valor: 0.01, periodo: 'mensal' }, indice: null, diaBase: 7,
  deflacao: false };
const attempt = { lastAttemptAt: AT, lastAttemptState: 'unavailable' };
const failed = key => ({ attemptedAt: LATER, successes: new Map(), failures: new Map([[key, 'unavailable']]) });
const HEADER = { budgetId: 'b', emittedAt: AT, asOf: '2026-10-10', origin: /** @type {const} */ ('opening'),
  appVersion: '1.0.0', formatVersion: 1 };
const installment = {
  vencimento: '2026-08-25', pagamento: '2026-08-25', saldoAnterior: null, juros: null, correcao: null,
  iof: null, seguro: null, taxas: null, mora: null, amortizacao: null, amortizacaoJuros: null,
  fgts: null, prestacao: 100000, saldoApos: 5000000,
};
const contract = (numero) => ({
  contrato: { instituicao: 'Credora Exemplo', numero, amortizacao: null, indexador: null, juros: null,
    prestacao: null, prazoRemanescente: null, desconto: 'conta', extratoEm: '2026-09-16' },
  prestacoes: [installment],
});

/** `legado`: o JSON antigo; `gravar`: uma escrita pela API; `chaves`: o que o documento tem depois. */
const STORES = [
  { nome: 'condicoes-divida', create: createConditionsStore,
    legado: applyTerms({ schemaVersion: 1, contas: {} }, 'a', TERMS, '2026-10-01'),
    gravar: s => s.update(doc => applyTerms(doc, 'b', TERMS, '2026-10-02')),
    chaves: doc => Object.keys(doc.contas) },
  { nome: 'contratos-divida', create: createDebtContractsStore,
    legado: { schemaVersion: 1, contas: { a: contract('1') } },
    gravar: s => s.upsert('b', contract('2')), chaves: doc => Object.keys(doc.contas) },
  { nome: 'holerites', create: createPayslipStore,
    legado: { schemaVersion: 2, naturezas: { a: { natureza: 'outro' } }, holerites: {} },
    gravar: s => s.update(doc => ({ ...doc, naturezas: { ...doc.naturezas, b: { natureza: 'outro' } } })),
    chaves: doc => Object.keys(doc.naturezas) },
  { nome: 'installments', create: createInstallmentsStore,
    legado: { schemaVersion: 1, accounts: { a: { transactions: {}, ...attempt } } },
    gravar: s => s.recordBatch(failed('b')), chaves: doc => Object.keys(doc.accounts) },
  { nome: 'investments', create: createInvestmentsStore,
    legado: { schemaVersion: 1, items: { a: { positions: [], lastSuccessAt: null, ...attempt } } },
    gravar: s => s.recordBatch(failed('b')), chaves: doc => Object.keys(doc.items) },
  { nome: 'financial-profiles', create: createFinancialProfileStore,
    legado: { schemaVersion: 1, accounts: { a: { profile: null, ...attempt } } },
    gravar: s => s.recordBatch(failed('b')), chaves: doc => Object.keys(doc.accounts) },
  { nome: 'identity-candidates', create: createIdentityStore,
    legado: { schemaVersion: 1, candidates: {}, items: { a: attempt } },
    gravar: s => s.mergeBatch({ attemptedAt: LATER, foundByItem: new Map(), confirmedDocuments: [],
      failures: new Map([['b', 'unavailable']]) }),
    chaves: doc => Object.keys(doc.items) },
  { nome: 'consent-health', create: createConsentHealthStore,
    legado: { schemaVersion: 1, items: { a: { status: null, ...attempt } } },
    gravar: s => s.recordBatch(failed('b')), chaves: doc => Object.keys(doc.items) },
  { nome: 'projecoes-emitidas', create: createEmittedForecastStore,
    legado: { schemaVersion: 1, forecasts: { 'b:2026-09': { ...HEADER, month: '2026-09', absent: 'a' } } },
    gravar: s => s.record({ ...HEADER, month: '2026-10', absent: 'b' }),
    chaves: doc => Object.values(doc.forecasts).map(f => f.absent) },
  { nome: 'schedule-occurrences', create: createScheduleOccurrencesStore,
    legado: { schemaVersion: 1, schedules: { a: { nextDate: null, occurrences: {} } } },
    gravar: s => s.observeNextDate('b', '2026-11-01', 'ns'), chaves: doc => Object.keys(doc.schedules) },
  { nome: 'fgts-extrato', create: createFgtsExtratoStore,
    legado: { schemaVersion: 1, contas: { a: { extratoEm: '2026-09-01' } } },
    gravar: s => s.record('b', '2026-10-01'), chaves: doc => Object.keys(doc.contas) },
  { nome: 'irpf-manual', create: createIrpfManualStore,
    legado: { schemaVersion: 1, anos: { 2025: { educacao: 500 } } },
    gravar: s => s.save(2026, {}), chaves: doc => Object.keys(doc.anos),
    antes: ['2025'], depois: ['2025', '2026'] },
];

const tmpFile = nome => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dominio-')), `${nome}.json`);

for (const { nome, create, legado, gravar, chaves, antes = ['a'], depois = ['a', 'b'] } of STORES) {
  test(`${nome}: importa o JSON legado e grava no banco, não no arquivo`, () => {
    const filePath = tmpFile(nome);
    const original = JSON.stringify(legado);
    fs.writeFileSync(filePath, original);
    const store = create(emBanco(filePath));
    assert.deepEqual(chaves(store.read()).sort(), antes);

    gravar(store);

    const row = bancoDe(filePath).prepare('SELECT conteudo FROM documentos WHERE nome = ?').get(nome);
    assert.deepEqual(chaves(JSON.parse(row.conteudo)).sort(), depois);
    assert.equal(fs.readFileSync(filePath, 'utf8'), original);
  });
}

test('import-reconciliation: importa o JSON legado e grava no banco, não no arquivo', () => {
  esquecerDocumentos('import-reconciliation');
  const filePath = tmpFile('import-reconciliation');
  const original = JSON.stringify({ ...reconciliation.emptyState(), lastCompleteAt: AT });
  fs.writeFileSync(filePath, original);
  assert.equal(reconciliation.read(filePath).state.lastCompleteAt, AT);

  reconciliation.update(state => ({ ...state, lastEscalatedFingerprint: 'fp' }), filePath);

  const row = getDb().prepare("SELECT conteudo FROM documentos WHERE nome = 'import-reconciliation'").get();
  assert.deepEqual(JSON.parse(row.conteudo),
    { ...reconciliation.emptyState(), lastCompleteAt: AT, lastEscalatedFingerprint: 'fp' });
  assert.equal(fs.readFileSync(filePath, 'utf8'), original);
});

// Duas conexões fazem o papel do daemon e do processo filho.
test('gravações de dois processos no mesmo documento não se apagam', () => {
  const filePath = tmpFile('condicoes-divida');
  const dbPath = `${filePath}.sqlite`;
  const [daemon, filho] = [0, 1].map(() => createConditionsStore({ filePath, db: openDatabase(dbPath) }));
  daemon.read();
  filho.update(doc => applyTerms(doc, 'a', TERMS, '2026-10-01'));
  daemon.update(doc => applyTerms(doc, 'b', TERMS, '2026-10-01'));
  assert.deepEqual(Object.keys(filho.read().contas).sort(), ['a', 'b']);
});

test('observação e projeção repetidas não regravam o documento', () => {
  const occurrences = createScheduleOccurrencesStore(emBanco(tmpFile('schedule-occurrences')));
  occurrences.observeNextDate('a', '2026-11-01', 'ns');
  const stamp = occurrences.stamp();
  occurrences.observeNextDate('a', '2026-11-01', 'ns');
  assert.equal(occurrences.stamp(), stamp);

  const filePath = tmpFile('projecoes-emitidas');
  const forecasts = createEmittedForecastStore(emBanco(filePath));
  const record = { ...HEADER, month: '2026-10', absent: 'x' };
  const writtenAt = () => bancoDe(filePath).prepare('SELECT atualizado_em FROM documentos').get();
  assert.equal(forecasts.record(record), 'recorded');
  const first = writtenAt();
  assert.equal(forecasts.record(record), 'kept');
  assert.deepEqual(writtenAt(), first);
});
