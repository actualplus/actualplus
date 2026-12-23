'use strict';
// Worker do extrato do FGTS com o SDK em memória: abertura, linhas, ajuste de depósito do
// holerite, transferência confirmada, idempotência e conferência do saldo.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const core = require('../actual/fgts-extrato.js');
const { createWorkerRunner } = require('../daemon/divida-extrato.js');
const { writeParameters } = require('./_setup');

const DOC = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'fgts', 'extrato-exemplo.json'), 'utf8'));
const HOJE = '2026-10-29';
const CONTAS = [
  { id: 'fg', rotulo: 'FGTS', papel: 'fgts' },
  { id: 'fin', rotulo: 'Dívida Imóvel', papel: 'emprestimo' },
];
const CONTRACTS = {
  schemaVersion: 1,
  contas: {
    fin: {
      contrato: { instituicao: 'Banco Exemplo', numero: '0001', amortizacao: 'SAC', indexador: 'TR',
        juros: null, prestacao: 101000, prazoRemanescente: 10, desconto: 'conta', extratoEm: '2026-09-21' },
      prestacoes: [{ vencimento: '2026-09-08', pagamento: '2026-09-08', saldoAnterior: 5000000, juros: 1000,
        correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0, amortizacao: 100000, amortizacaoJuros: 101000,
        fgts: 1000000, prestacao: 101000, saldoApos: 4900000 }],
    },
  },
};
const STUB = path.join(__dirname, '_fgts-extrato-sdk-stub.js');
const WORKER = path.join(__dirname, '..', 'actual', 'fgts-extrato-worker.js');

function setup() {
  writeParameters({ contas: CONTAS });
  fs.mkdirSync(config.CACHE_DIR, { recursive: true });
  fs.writeFileSync(path.join(config.CACHE_DIR, 'contratos-divida.json'), JSON.stringify(CONTRACTS));
}

/** @param {{existing?: any, payees?: any, drop?: boolean}} [opts] */
function runner(opts = {}) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fgts-stub-')), 'saida.json');
  const env = { ...process.env, FGTS_STUB_EXISTING: JSON.stringify(opts.existing || {}), FGTS_STUB_OUT: out,
    ...(opts.payees ? { FGTS_STUB_PAYEES: JSON.stringify(opts.payees) } : {}), ...(opts.drop ? { FGTS_STUB_DROP: '1' } : {}) };
  const run = createWorkerRunner({ execArgv: ['--require', STUB], env, workerFile: WORKER });
  return { out, run: job => {
    const ledger = (opts.existing?.[job.contaId] || []).map(row => ({ ...row, importedId: row.imported_id ?? null }));
    const plan = core.planStatement({ ...job, ledger, openingDate: job.abertura, appBalance: job.saldoApp,
      contas: CONTAS, contracts: CONTRACTS });
    return run({ revision: core.previewRevision(ledger, plan), ...job });
  } };
}

const dataDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fgts-dados-'));

test('worker: primeira importação grava abertura e as linhas, com marca de idempotência', async () => {
  setup();
  const { out, run } = runner();
  const result = await run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE, transfers: {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.written, 8);
  const { added } = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(added.length, 8);
  assert.match(added[0].tx.imported_id, /^fgts-extrato:abertura:/);
  assert.deepEqual(added.slice(1).map(x => x.tx.amount), [2500, 100000, 2600, 100000, 1500, -1000000, 100000]);
  assert.ok(added.every(x => x.accountId === 'fg'));
  assert.ok(added.every(x => x.tx.cleared === true));
});

test('worker: casa os depósitos do holerite, ajusta o centavo e mantém o pendente', async () => {
  setup();
  const existing = { fg: [
    { id: 'p-dez', date: '2025-12-30', amount: 100001, imported_id: 'holerite:2025-12:mensal:fgts' },
    { id: 'p-jan', date: '2026-01-30', amount: 100000, imported_id: 'holerite:2026-01:mensal:fgts' },
    { id: 'p-ago', date: '2026-08-30', amount: 100000, imported_id: 'holerite:2026-08:mensal:fgts' },
    { id: 'p-set', date: '2026-09-30', amount: 100000, imported_id: 'holerite:2026-09:mensal:fgts' },
  ] };
  const { out, run } = runner({ existing });
  const result = await run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE, transfers: {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  const ops = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual(ops.updated, [{ id: 'p-dez', fields: { amount: 100000,
    imported_id: 'fgts-extrato:linha:2026-10-20:2026-01-07:deposito:2025-12:100000:1|holerite:2025-12:mensal:fgts' } }]);
  assert.equal(ops.added.length, 5, 'abertura + 4 linhas sem os depósitos já lançados');
  assert.ok(ops.added.every(x => !/deposito/i.test(x.tx.notes)), 'nenhum depósito duplicado');
  assert.equal(result.summary.pending.length, 1);
  assert.equal(result.summary.pending[0].competence, '2026-08');
});

test('worker: saque confirmado como transferência usa o payee da conta emprestimo', async () => {
  setup();
  const core = require('../actual/fgts-extrato.js');
  const preview = core.planStatement({ doc: DOC(), contaId: 'fg', ledger: [], today: HOJE, contas: CONTAS, contracts: CONTRACTS });
  const key = preview.entries.find(e => e.kind === 'saque').key;
  const { out, run } = runner();
  const result = await run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE, transfers: { [key]: true } });
  assert.equal(result.ok, true, JSON.stringify(result));
  const { added } = JSON.parse(fs.readFileSync(out, 'utf8'));
  const saque = added.find(x => x.tx.amount === -1000000);
  assert.equal(saque.tx.payee, 'pay-fin');
  assert.deepEqual(saque.options, { runTransfers: true });
});

test('worker: saque sem confirmação fica saída simples com o código na nota', async () => {
  setup();
  const { out, run } = runner();
  await run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE, transfers: {} });
  const { added } = JSON.parse(fs.readFileSync(out, 'utf8'));
  const saque = added.find(x => x.tx.amount === -1000000);
  assert.equal(saque.tx.payee, undefined);
  assert.match(saque.tx.notes, /COD 99/);
});

test('worker: reaplicar o mesmo extrato não grava nada', async () => {
  setup();
  const first = runner();
  const initial = await first.run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE, transfers: {} });
  assert.equal(initial.ok, true);
  const { added } = JSON.parse(fs.readFileSync(first.out, 'utf8'));
  const existing = { fg: added.map((x, i) => ({ ...x.tx, id: `stub-${i}` })) };
  const { out, run } = runner({ existing });
  const result = await run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: '2026-10-30', transfers: {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.written, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { added: [], updated: [] });
});

test('worker: gravação que some depois do sync é recusada pela conferência do saldo', async () => {
  setup();
  const { run } = runner({ drop: true });
  const result = await run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE, transfers: {} });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ledgerMismatch');
  assert.equal(result.written, true);
});

test('worker: lançamento antigo alterado recusa o extrato novo sem gravar nada', async () => {
  setup();
  const first = runner();
  const initial = await first.run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE, transfers: {} });
  assert.equal(initial.ok, true);
  const { added } = JSON.parse(fs.readFileSync(first.out, 'utf8'));
  const existing = { fg: added.map((x, i) => ({ ...x.tx, id: `stub-${i}` })) };
  const old = existing.fg.find(r => r.imported_id === 'fgts-extrato:linha:2026-10-20:2026-01-10:jam:2500:1');
  assert.ok(old, 'o lançamento antigo do extrato está no razão');
  old.amount += 100;

  const doc = DOC();
  doc.extratoEm = '2026-11-20';
  doc.linhas.push({ data: '2026-11-07', descricao: '115-DEPOSITO OUTUBRO 2026', valor: 100000, total: 406600 });
  const { out, run } = runner({ existing });
  const result = await run({ dataDir: dataDir(), contaId: 'fg', doc, today: HOJE, transfers: {} });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ledgerMismatch');
  assert.match(result.message, /1,00/);
  assert.equal(result.written, undefined, 'nada foi gravado');
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { added: [], updated: [] });
});

test('worker: recusa a pasta de dados do daemon', async () => {
  setup();
  const { run } = runner();
  const result = await run({ dataDir: path.join(config.CACHE_DIR, 'actual-budget'), contaId: 'fg', doc: DOC(), today: HOJE, transfers: {} });
  assert.equal(result.ok, false);
  assert.match(result.message, /AB_DATA_DIR aponta para a pasta do daemon/);
});

test('worker: razão do SDK divergente da prévia impede a escrita', async () => {
  setup();
  const { out, run } = runner({ existing: { fg: [{ id: 'nova', date: HOJE, amount: 100 }] } });
  const plan = core.planStatement({ doc: DOC(), contaId: 'fg', today: HOJE, contas: CONTAS, contracts: CONTRACTS });
  const result = await run({ dataDir: dataDir(), contaId: 'fg', doc: DOC(), today: HOJE,
    revision: core.previewRevision([], plan) });
  assert.equal(result.code, 'previewChanged');
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { added: [], updated: [] });
});
