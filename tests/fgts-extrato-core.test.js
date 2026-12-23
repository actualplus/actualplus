'use strict';
// Extrato do FGTS: validador aritmético e planejamento puro (sem SDK, sem LLM).
// Fixtures fictícias; nenhum dado pessoal.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../actual/fgts-extrato.js');
const dep = require('../actual/holerite-depositos.js');

const DOC = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'fgts', 'extrato-exemplo.json'), 'utf8'));

/** Extrato mínimo: saldo anterior de 10.000,00 e UM depósito da competência informada. */
function depositStatement(valor = 120000, competencia = 'DEZEMBRO 2025') {
  return {
    extratoEm: '2026-10-20', rescisorio: null,
    linhas: [
      { data: '2025-12-31', descricao: 'SALDO ANTERIOR', valor: null, total: 1000000 },
      { data: '2026-01-07', descricao: `115-DEPOSITO ${competencia}`, valor, total: 1000000 + valor },
    ],
  };
}
const CONTAS = [
  { id: 'fg', rotulo: 'FGTS', papel: 'fgts' },
  { id: 'fin', rotulo: 'Dívida Imóvel', papel: 'emprestimo' },
];
const HOJE = '2026-10-29';

function contract(over = {}) {
  return {
    schemaVersion: 1,
    contas: {
      fin: {
        contrato: {
          instituicao: 'Banco Exemplo', numero: '0001', amortizacao: 'SAC', indexador: 'TR',
          juros: null, prestacao: 6000, prazoRemanescente: 10, desconto: 'conta', extratoEm: '2026-09-21',
        },
        prestacoes: [{
          vencimento: '2026-09-08', pagamento: '2026-09-08', saldoAnterior: 5000000, juros: 1000,
          correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0, amortizacao: 0, amortizacaoJuros: 5000,
          fgts: 1000000, prestacao: 6000, saldoApos: 4900000,
        }],
        ...over,
      },
    },
  };
}

/** @param {any[]} rows @returns {any[]} */
const ledgerOf = rows => rows.map((row, i) => ({ id: row.id || `t${i + 1}`, importedId: null, notes: null, ...row }));

/** Simula o que o aplicar grava, para reexibir a prévia sobre o resultado. */
function applied(plan, initial) {
  const rows = [...initial];
  if (plan.opening && plan.opening.amount !== 0) {
    rows.push({ id: 'abertura', date: plan.opening.date, amount: plan.opening.amount, importedId: plan.opening.importedId, notes: plan.opening.notes });
  }
  for (const e of plan.entries) {
    rows.push({ id: `novo-${rows.length}`, date: e.date, amount: e.amount, importedId: e.importedId, notes: e.notes });
  }
  for (const a of plan.adjustments) {
    const row = rows.find(r => r.id === a.transactionId);
    if (row) row.amount = a.to;
  }
  if (plan.appAdjustment) {
    rows.push({ id: 'ajuste-app', date: plan.appAdjustment.date, amount: plan.appAdjustment.amount,
      importedId: plan.appAdjustment.importedId, notes: plan.appAdjustment.notes });
  }
  return rows;
}

function plan(over = {}) {
  return core.planStatement({
    doc: DOC(), contaId: 'fg', ledger: [], today: HOJE, contas: CONTAS, contracts: contract(),
    ...over,
  });
}

/** API falsa na mesma forma que `ledgerFromSdk` entrega ao planejador. */
function fakeApi(rows = []) {
  let seq = 0;
  const api = {
    rows,
    async getTransactions() {
      return api.rows.map(r => ({ id: r.id, date: r.date, amount: r.amount, imported_id: r.importedId ?? null, notes: r.notes ?? null }));
    },
    async updateTransaction(id, patch) {
      const row = api.rows.find(r => r.id === id);
      if (!row) throw new Error(`sem lançamento ${id}`);
      if (patch.amount != null) row.amount = patch.amount;
      if (patch.imported_id != null) row.importedId = patch.imported_id;
    },
    async addTransactions(contaId, txs) {
      for (const t of txs) api.rows.push({ id: `n${++seq}`, date: t.date, amount: t.amount, importedId: t.imported_id ?? null, notes: t.notes ?? null });
    },
    async getPayees() { return []; },
  };
  return api;
}

/** Planeja e aplica o extrato na API falsa, como o worker faz. */
async function applyStatement(doc, ledger = [], over = {}) {
  const api = fakeApi(ledger);
  const p = core.planStatement({ doc, contaId: 'fg', ledger: api.rows, today: HOJE, contas: CONTAS, contracts: contract(), ...over });
  await core.applyPlan({ plan: p, api });
  return { api, plan: p, ledger: api.rows };
}

const sumRows = rows => rows.reduce((s, r) => s + r.amount, 0);

/** Holerite de dezembro/2025 com um único depósito de FGTS. */
function slipDoc(fgtsRecolher) {
  return /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, bancos: {}, holerites: {
    '2025-12:mensal': { competencia: '2025-12', tipo: 'mensal', parcela: null,
      disponibilidade: '2025-12-31', fgtsRecolher, rubricas: [] },
  } });
}

/** Planeja e grava os depósitos do holerite na API falsa, como o worker do holerite faz. */
function applyDeposits(api, doc, month = '2025-12') {
  const contas = [{ id: 'fg', rotulo: 'FGTS', papel: 'fgts' }];
  const p = dep.planDeposits({ doc, month, contas, ledgerOf: () => api.rows });
  const novos = p.items.filter(i => i.action !== 'skip');
  for (const item of novos) {
    api.rows.push({ id: `h${api.rows.length + 1}`, date: item.date, amount: item.delta, importedId: item.txImportedId, notes: item.notes });
  }
  return { plan: p, novos };
}

// ─── validador ───────────────────────────────────────────────────────────────

test('validador: o extrato fictício fecha ao centavo, na ordem do documento', () => {
  assert.deepEqual(core.validateStatement(DOC()), []);
});

test('validador: TOTAL anterior + VALOR tem de dar o TOTAL, sem tolerância', () => {
  const doc = DOC();
  doc.linhas[3].total += 1;
  const errors = core.validateStatement(doc);
  assert.ok(errors.length >= 1);
  assert.match(errors[0], /linha 4/);
  assert.match(errors[0], /não fecha/);
});

test('validador: a primeira linha é o SALDO ANTERIOR e dados do cabeçalho pessoal não entram', () => {
  const semSaldo = DOC();
  semSaldo.linhas.shift();
  assert.match(core.validateStatement(semSaldo)[0], /SALDO ANTERIOR/);
  const comPis = DOC();
  comPis.pis = '00000000000';
  comPis.cpf = '00000000000';
  assert.match(core.validateStatement(comPis).join('\n'), /campo desconhecido|pis|cpf/i);
});

test('validador: depósito sem competência, saque sem código e valor negativo fora de saque são recusados', () => {
  const semCompetencia = DOC();
  semCompetencia.linhas[2].descricao = '115-DEPOSITO';
  assert.match(core.validateStatement(semCompetencia).join('\n'), /competência/);

  const semCodigo = DOC();
  semCodigo.linhas[6].descricao = 'SAQUE JAM';
  assert.match(core.validateStatement(semCodigo).join('\n'), /código/);

  const negativo = DOC();
  negativo.linhas[2].descricao = 'CREDITO DE JAM 3,0%';
  negativo.linhas[2].valor = -100000;
  negativo.linhas[2].total = 902500;
  assert.match(core.validateStatement(negativo).join('\n'), /negativo/);
});

test('validador: data e emissão em ISO, rescisório em centavos e a última linha dá o saldo', () => {
  const ruim = DOC();
  ruim.extratoEm = '20/10/2026';
  ruim.rescisorio = -1;
  ruim.linhas[0].data = '31/12/2025';
  const errors = core.validateStatement(ruim).join('\n');
  assert.match(errors, /extratoEm|emissão/);
  assert.match(errors, /rescisorio|rescisório/);
  assert.match(errors, /data/);
  assert.equal(core.statementBalance(DOC()), 306600);
});

// ─── plano da primeira importação ────────────────────────────────────────────

test('primeira importação: abertura em 1º de janeiro com o saldo do extrato na data e as linhas seguintes', () => {
  const p = plan();
  assert.deepEqual(p.opening && { date: p.opening.date, target: p.opening.target, amount: p.opening.amount },
    { date: '2026-01-01', target: 1000000, amount: 1000000 });
  assert.deepEqual(p.entries.map(e => [e.kind, e.date, e.amount]), [
    ['jam', '2026-01-10', 2500],
    ['deposito', '2026-01-07', 100000],
    ['jam', '2026-02-10', 2600],
    ['deposito', '2026-02-07', 100000],
    ['distribuicao', '2026-03-10', 1500],
    ['saque', '2026-09-08', -1000000],
    ['deposito', '2026-10-07', 100000],
  ]);
  assert.equal(p.balances.statement, 306600);
  assert.equal(p.balances.current, 0);
  assert.equal(p.balances.projected, 306600);
  assert.equal(p.balances.pending, 0);
  assert.equal(p.balances.expected, 306600);
  assert.equal(p.balances.reconciledDifference, 0);
  assert.equal(p.canApply, true);
  assert.match(p.entries[4].notes, /Rendimento FGTS/);
});

test('primeira importação: data de abertura escolhida muda o alvo e o que é lançado', () => {
  const p = plan({ openingDate: '2026-03-01' });
  assert.equal(p.opening.date, '2026-03-01');
  assert.equal(p.opening.target, 1205100, 'TOTAL da última linha até 01/03, na ordem do documento');
  assert.deepEqual(p.entries.map(e => e.date), ['2026-03-10', '2026-09-08', '2026-10-07']);
  assert.equal(p.balances.projected, 306600);
});

test('primeira importação: SALDO ANTERIOR depois da abertura nunca vira lançamento gravável', async () => {
  const doc = {
    extratoEm: '2026-10-20', rescisorio: null,
    linhas: [
      { data: '2026-02-01', descricao: 'SALDO ANTERIOR', valor: null, total: 1120000 },
      { data: '2026-03-07', descricao: '115-DEPOSITO FEVEREIRO 2026', valor: 100000, total: 1220000 },
    ],
  };
  const p = plan({ doc });
  assert.equal(p.entries.some(e => e.kind === 'saldo'), false, 'o cabeçalho de saldo não é lançamento');
  assert.ok(p.entries.every(e => Number.isSafeInteger(e.amount)), 'todo lançamento tem valor em centavos');

  const { ledger } = await applyStatement(doc);
  assert.ok(ledger.every(r => Number.isSafeInteger(r.amount)), 'nenhuma transação inválida chega ao SDK');
  assert.equal(sumRows(ledger), 1220000);
});

test('primeira importação: saque em par DEP+JAM vira UM lançamento de saída com os códigos na nota', () => {
  const p = plan();
  const saques = p.entries.filter(e => e.kind === 'saque');
  assert.equal(saques.length, 1);
  assert.equal(saques[0].amount, -1000000);
  assert.match(saques[0].notes, /COD 99/);
  assert.match(saques[0].notes, /DEP/);
  assert.match(saques[0].notes, /JAM/);
});

test('primeira importação: contrato com FGTS compatível propõe transferência para a conta emprestimo', () => {
  const p = plan();
  const saque = p.entries.find(e => e.kind === 'saque');
  assert.deepEqual(saque.transfer, { accountId: 'fin', accountName: 'Dívida Imóvel', date: '2026-09-08' });
  assert.equal(p.summary.transfers.length, 1);
  assert.equal(p.summary.transfers[0].key, saque.key);
  assert.equal(p.summary.transfers[0].transferConfirmed, null, 'a caixa nasce marcada, mas ninguém confirmou ainda');
  const confirmado = plan({ transfers: { [saque.key]: true } });
  assert.equal(confirmado.summary.transfers[0].transferConfirmed, true);

  const semPar = plan({ contracts: contract({ prestacoes: [{ ...contract().contas.fin.prestacoes[0], fgts: 999000 }] }) });
  assert.equal(semPar.entries.find(e => e.kind === 'saque').transfer, null);
});

// ─── depósitos do holerite e pendências ──────────────────────────────────────

test('depósito do holerite: casa por competência, ajusta 1 centavo e não duplica', () => {
  const ledger = ledgerOf([
    { id: 'p-dez', date: '2025-12-30', amount: 100001, importedId: 'holerite:2025-12:mensal:fgts' },
    { id: 'p-jan', date: '2026-01-30', amount: 100000, importedId: 'holerite:2026-01:mensal:fgts' },
    { id: 'p-ago', date: '2026-08-30', amount: 100000, importedId: 'holerite:2026-08:mensal:fgts' },
    { id: 'p-set', date: '2026-09-30', amount: 100000, importedId: 'holerite:2026-09:mensal:fgts' },
  ]);
  const p = plan({ ledger });
  assert.equal(p.entries.filter(e => e.kind === 'deposito').length, 0, 'os três depósitos do extrato já estão na conta');
  assert.deepEqual(p.adjustments.map(a => [a.transactionId, a.from, a.to, a.delta, a.competence]),
    [['p-dez', 100001, 100000, -1, '2025-12']]);
  assert.deepEqual(p.pending.map(x => [x.competence, x.amount]), [['2026-08', 100000]]);
  assert.equal(p.balances.current, 400001);
  assert.equal(p.balances.pending, 100000);
  assert.equal(p.balances.expected, 406600);
  assert.equal(p.balances.projected, 406600, 'TOTAL do extrato + depósito pendente');
  assert.equal(p.balances.reconciledDifference, 0);
});

test('depósito do holerite corrigido: o extrato soma original + ajuste e não corrige de novo', () => {
  const ledger = ledgerOf([
    { id: 'abertura', date: '2025-12-31', amount: 1000000, importedId: 'fgts-extrato:abertura:2025-12-31:2026-10-20' },
    { id: 'p-dez', date: '2025-12-30', amount: 100000, importedId: 'holerite:2025-12:mensal:fgts' },
    { id: 'aj-dez', date: '2025-12-30', amount: 20000, importedId: 'holerite:2025-12:mensal:fgts:aj:1:120000' },
  ]);
  const p = plan({ doc: depositStatement(), ledger });
  assert.deepEqual(p.adjustments, [], 'o ajuste do holerite já é o valor do extrato');
  assert.equal(p.entries.length, 0);
  assert.equal(p.balances.current, 1120000);
  assert.equal(p.balances.projected, 1120000, 'não soma o ajuste uma segunda vez');
  assert.equal(p.balances.reconciledDifference, 0);
});

test('depósito pendente do holerite também soma o ajuste da mesma competência', () => {
  const ledger = ledgerOf([
    { id: 'p-ago', date: '2026-08-30', amount: 100000, importedId: 'holerite:2026-08:mensal:fgts' },
    { id: 'aj-ago', date: '2026-08-30', amount: 30000, importedId: 'holerite:2026-08:mensal:fgts:aj:1:130000' },
  ]);
  const p = plan({ ledger });
  assert.deepEqual(p.pending.map(x => [x.competence, x.amount]), [['2026-08', 130000]]);
  assert.equal(p.balances.pending, 130000);
});

test('prévia do FGTS tem o mesmo plano e revisão com o razão em ordem inversa', () => {
  const ledger = ledgerOf([
    { id: 'p-ago', date: '2026-08-30', amount: 100000, importedId: 'holerite:2026-08:mensal:fgts' },
    { id: 'aj-ago', date: '2026-08-30', amount: 30000, importedId: 'holerite:2026-08:mensal:fgts:aj:1:130000' },
  ]);
  const reversed = [...ledger].reverse();
  const originalPlan = plan({ ledger });
  const reversedPlan = plan({ ledger: reversed });
  const revision = core.previewRevision(ledger, originalPlan);

  assert.equal(originalPlan.pending[0].transactionId, 'p-ago');
  assert.deepEqual(reversedPlan, originalPlan);
  assert.equal(core.previewRevision(reversed, reversedPlan), revision);

  const changed = [{ ...ledger[0], notes: 'Nota alterada' }, ledger[1]];
  assert.notEqual(core.previewRevision(changed, plan({ ledger: changed })), revision);
});

test('depósito do holerite sem par no extrato fica como pendente na Caixa, nunca é removido', () => {
  const ledger = ledgerOf([
    { id: 'p-ago', date: '2026-08-30', amount: 100000, importedId: 'holerite:2026-08:mensal:fgts' },
  ]);
  const p = plan({ ledger });
  assert.deepEqual(p.pending.map(x => x.competence), ['2026-08']);
  assert.ok(p.entries.some(e => e.kind === 'deposito' && e.amount === 100000), 'o de setembro entra como crédito novo');
  assert.equal(p.balances.projected, 406600);
});

// ─── saldo do app e idempotência ─────────────────────────────────────────────

test('saldo informado do app FGTS vira um ajuste com nota, sem mexer em depósito pendente', () => {
  const p = plan({ appBalance: 0 });
  assert.equal(p.appAdjustment.amount, -306600);
  assert.match(p.appAdjustment.notes, /app FGTS/);
  assert.equal(p.balances.projected, 0);
  assert.equal(p.balances.app, 0);
  assert.equal(p.balances.appDifference, -306600);
});

test('idempotência: reaplicar o mesmo extrato não abre de novo nem duplica linhas', () => {
  const first = plan();
  const after = applied(first, []);
  const again = plan({ ledger: after, today: '2026-10-30', recordedEmission: DOC().extratoEm });
  assert.equal(again.opening, null);
  assert.equal(again.entries.length, 0);
  assert.equal(again.adjustments.length, 0);
  assert.equal(again.canApply, false);
  assert.equal(again.balances.projected, 306600);
});

test('emissão nova sem lançamento ainda pode ser confirmada para registrar o extrato', () => {
  const first = plan();
  const after = applied(first, []);
  const pendingRecord = plan({ ledger: after, recordedEmission: null });
  assert.equal(pendingRecord.entries.length, 0);
  assert.equal(pendingRecord.canApply, true, 'a emissão do extrato ainda não foi registrada');
  assert.equal(plan({ ledger: after, recordedEmission: DOC().extratoEm }).canApply, false);
  assert.equal(plan({ ledger: after, recordedEmission: '2026-11-20' }).canApply, false, 'emissão anterior não volta a data');
});

test('conciliação nas duas ordens: extrato→holerite e holerite→extrato fecham no mesmo saldo', () => {
  const doc = depositStatement();
  const slipDoc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, bancos: {}, holerites: {
    '2025-12:mensal': { competencia: '2025-12', tipo: 'mensal', parcela: null,
      disponibilidade: '2025-12-31', fgtsRecolher: 120000, rubricas: [] },
  } });
  const contas = [{ id: 'fg', rotulo: 'FGTS', papel: 'fgts' }];
  const deposits = ledger => dep.planDeposits({ doc: slipDoc, month: '2025-12', contas, ledgerOf: () => ledger });

  // Extrato primeiro: grava o crédito do depósito com a competência na marca.
  const statementFirst = plan({ doc, ledger: [] });
  assert.deepEqual(statementFirst.entries.map(e => [e.kind, e.amount]), [['deposito', 120000]]);
  const afterStatement = applied(statementFirst, []);
  assert.deepEqual(deposits(afterStatement).items, [], 'o holerite reconhece o depósito já lançado pelo extrato');
  assert.equal(plan({ doc, ledger: afterStatement }).entries.length, 0, 'reaplicar o extrato não duplica');
  assert.equal(plan({ doc, ledger: afterStatement }).balances.projected, 1120000);

  // Holerite primeiro: o extrato casa o depósito e não inventa ajuste.
  const holerite = deposits([]).items[0];
  assert.deepEqual([holerite.action, holerite.amount], ['add', 120000]);
  const afterHolerite = [{ id: 'p', date: holerite.date, amount: holerite.amount, importedId: holerite.txImportedId }];
  const statementAfter = plan({ doc, ledger: afterHolerite });
  assert.equal(statementAfter.entries.length, 0);
  assert.deepEqual(statementAfter.adjustments, []);
  assert.equal(statementAfter.balances.projected, 1120000);
  assert.deepEqual(deposits(afterHolerite).items.filter(i => i.action !== 'skip'), [], 'reaplicar o holerite não infla');
});

// ─── ponta a ponta: extrato × holerite, em qualquer ordem ────────────────────

test('ponta a ponta: extrato e depois holerite não cria crédito novo e fecha no mesmo saldo do caminho inverso', async () => {
  const doc = depositStatement(120000, 'DEZEMBRO 2025');
  const slip = slipDoc(120000);

  // Extrato primeiro: grava o depósito e o holerite do mesmo mês reconhece.
  const statementFirst = await applyStatement(doc);
  assert.deepEqual(statementFirst.plan.entries.map(e => [e.kind, e.amount]), [['deposito', 120000]]);
  const holeriteAfter = applyDeposits(statementFirst.api, slip);
  assert.deepEqual(holeriteAfter.novos, [], 'o holerite não cria crédito do depósito já lançado pelo extrato');
  assert.equal(sumRows(statementFirst.ledger), 1120000);

  // Holerite primeiro: o extrato casa o depósito, sem entrada nem ajuste.
  const empty = fakeApi();
  applyDeposits(empty, slip);
  assert.equal(sumRows(empty.rows), 120000);
  const statementAfter = await applyStatement(doc, empty.rows);
  assert.equal(statementAfter.plan.entries.length, 0);
  assert.deepEqual(statementAfter.plan.adjustments, []);
  assert.equal(sumRows(statementAfter.ledger), 1120000);
  assert.equal(sumRows(statementAfter.ledger), sumRows(statementFirst.ledger), 'as duas ordens fecham no mesmo saldo');

  // Reaplicar o holerite depois do caminho inverso também não muda nada.
  const again = applyDeposits(statementAfter.api, slip);
  assert.deepEqual(again.novos, []);
  assert.equal(sumRows(statementAfter.ledger), 1120000);
});

test('extrato que ajusta o depósito do holerite registra a posse do extrato: reaplicar holerite e extrato não muda o saldo', async () => {
  const doc = depositStatement(120000, 'DEZEMBRO 2025');
  const slip = slipDoc(100000);
  const api = fakeApi([{ id: 'p', date: '2025-12-31', amount: 100000, importedId: 'holerite:2025-12:mensal:fgts' }]);

  const p = core.planStatement({ doc, contaId: 'fg', ledger: api.rows, today: HOJE, contas: CONTAS, contracts: contract() });
  assert.deepEqual(p.adjustments.map(a => [a.from, a.to, a.delta]), [[100000, 120000, 20000]]);
  await core.applyPlan({ plan: p, api });
  const adjusted = api.rows.find(r => r.id === 'p');
  assert.equal(adjusted.amount, 120000);
  assert.ok(core.fromStatement(adjusted.importedId), 'o depósito conciliado passa a ter marca do extrato');
  assert.match(adjusted.importedId, /deposito:2025-12/);
  assert.match(adjusted.importedId, /\|holerite:2025-12:mensal:fgts/, 'a marca do holerite continua registrada');
  const settled = sumRows(api.rows);

  const holerite = applyDeposits(api, slip);
  assert.deepEqual(holerite.novos, [], 'reaplicar o holerite inalterado não desfaz o valor do extrato');
  assert.equal(sumRows(api.rows), settled);

  const reimport = core.planStatement({ doc, contaId: 'fg', ledger: api.rows, today: HOJE, contas: CONTAS, contracts: contract() });
  assert.equal(reimport.entries.length, 0);
  assert.deepEqual(reimport.adjustments, []);
  await core.applyPlan({ plan: reimport, api });
  assert.equal(sumRows(api.rows), settled, 'reimportar o extrato não muda um saldo já conciliado');
  assert.equal(sumRows(api.rows), 1120000);
});

test('extrato mais curto: depósito com marca de extrato dentro do SALDO ANTERIOR não é pendente', async () => {
  const docA = depositStatement(120000, 'DEZEMBRO 2025');
  const holerite = [{ id: 'p', date: '2025-12-31', amount: 100000, importedId: 'holerite:2025-12:mensal:fgts' }];
  const first = await applyStatement(docA, holerite);
  const adjusted = first.ledger.find(r => r.id === 'p');
  assert.ok(core.fromStatement(adjusted.importedId), 'o extrato anterior liquidou o depósito');

  const docB = {
    extratoEm: '2026-11-20', rescisorio: null,
    linhas: [
      { data: '2026-02-01', descricao: 'SALDO ANTERIOR', valor: null, total: 1120000 },
      { data: '2026-03-07', descricao: '115-DEPOSITO FEVEREIRO 2026', valor: 100000, total: 1220000 },
    ],
  };
  const second = plan({ doc: docB, ledger: first.ledger });
  assert.deepEqual(second.pending, [], 'o depósito já liquidado está dentro do saldo anterior');
  assert.equal(second.balances.expected, 1220000);
  assert.equal(second.balances.reconciledDifference, 0);
  assert.doesNotThrow(() => core.assertReconciled(second));
  assert.equal(second.canApply, true);

  const { ledger } = await applyStatement(docB, first.ledger);
  assert.equal(sumRows(ledger), 1220000, 'o saldo do extrato novo fica conferido');
});

test('extrato mais curto: depósito do holerite anterior ao período coberto não é pendente', async () => {
  const docA = depositStatement(120000, 'DEZEMBRO 2025');
  const holerite = [{ id: 'p', date: '2025-12-31', amount: 120000, importedId: 'holerite:2025-12:mensal:fgts' }];
  const first = await applyStatement(docA, holerite);
  assert.deepEqual(first.plan.adjustments, [], 'o valor do holerite já era o do extrato');
  assert.equal(core.fromStatement(first.ledger.find(r => r.id === 'p').importedId), false,
    'sem ajuste, a marca do holerite continua sozinha');

  const docB = {
    extratoEm: '2026-11-20', rescisorio: null,
    linhas: [
      { data: '2026-02-01', descricao: 'SALDO ANTERIOR', valor: null, total: 1120000 },
      { data: '2026-03-07', descricao: '115-DEPOSITO FEVEREIRO 2026', valor: 100000, total: 1220000 },
    ],
  };
  const second = plan({ doc: docB, ledger: first.ledger });
  assert.deepEqual(second.pending, [], 'competência anterior à abertura está consolidada no saldo anterior');
  assert.equal(second.balances.reconciledDifference, 0);
  assert.doesNotThrow(() => core.assertReconciled(second));
});

test('lançamento antigo alterado: sem saldo do app, a diferença conciliada recusa a aplicação', () => {
  const ledger = applied(plan(), []);
  const old = ledger.find(r => r.importedId === 'fgts-extrato:linha:2026-10-20:2026-01-10:jam:2500:1');
  assert.ok(old, 'o lançamento antigo do extrato está no razão');
  old.amount += 100;

  const doc = DOC();
  doc.extratoEm = '2026-11-20';
  doc.linhas.push({ data: '2026-11-07', descricao: '115-DEPOSITO OUTUBRO 2026', valor: 100000, total: 406600 });
  const p = plan({ doc, ledger });
  assert.equal(p.balances.reconciledDifference, 100);
  assert.deepEqual(p.summary.unreconciled, { difference: 100 });
  assert.equal(p.canApply, false, 'prévia não deixa confirmar com o razão divergente');
  assert.throws(() => core.assertReconciled(p),
    e => /** @type {any} */ (e).code === 'ledgerMismatch' && /1,00/.test(/** @type {any} */ (e).message));

  // Com o saldo do app informado, a diferença vira o ajuste explícito e a prévia libera.
  const comSaldo = plan({ doc, ledger, appBalance: 406600 });
  assert.equal(comSaldo.balances.reconciledDifference, 100);
  assert.equal(comSaldo.appAdjustment.amount, -100);
  assert.equal(comSaldo.summary.unreconciled, null);
  assert.equal(comSaldo.canApply, true);
  assert.doesNotThrow(() => core.assertReconciled(comSaldo));
});

test('incremental: extrato novo lança só as linhas depois da âncora', () => {
  const first = plan();
  const after = applied(first, []);
  const doc = DOC();
  doc.extratoEm = '2026-11-20';
  doc.linhas.push({ data: '2026-11-07', descricao: '115-DEPOSITO OUTUBRO 2026', valor: 120000, total: 426600 });
  const next = plan({ doc, ledger: after });
  assert.equal(next.opening, null);
  assert.deepEqual(next.entries.map(e => [e.kind, e.date, e.amount]), [['deposito', '2026-11-07', 120000]]);
  assert.equal(next.balances.statement, 426600);
  assert.equal(next.balances.projected, 426600);
  assert.equal(next.canApply, true);
});

test('resumo para a tela: planilha os dois saldos, a diferença e o que será lançado', () => {
  const p = plan();
  assert.equal(p.summary.statementBalance, 306600);
  assert.equal(p.summary.accountBalance, 0);
  assert.equal(p.summary.projectedBalance, 306600);
  assert.equal(p.summary.difference, -306600);
  assert.equal(p.summary.entries.length, 7);
  assert.equal(p.summary.pending.length, 0);
  assert.equal(p.summary.canApply, true);
});
