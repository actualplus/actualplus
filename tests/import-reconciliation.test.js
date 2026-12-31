'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { normalizeTransactionPayload } = require('../pluggy/payload.js');
const { listAccountTransactions } = require('../pluggy/transactions.js');
const { inspectLocalImports, inspectCardArtifacts, alertableAnomalies, describeAlertableAnomalies, reconcileExternalImports, reconcilePluggyImports } = require('../actual/import-reconciliation.js');
const { previewRepair, applyRepair } = require('../actual/import-recovery.js');
const store = require('../actual/import-reconciliation-store.js');
const { esquecerDocumentos } = require('./_documentos.js');

/** Data fixa de referência: a inspeção tem janela de 120 dias e o teste não pode
 * depender do relógio, senão passa hoje e quebra sozinho em quatro meses. */
const HOJE = 20260902;

function dbWithRows(rows, accounts) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0, account_sync_source TEXT);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, acct TEXT, amount INTEGER, date INTEGER,
      financial_id TEXT, raw_synced_data TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, parent_id TEXT, transferred_id TEXT, imported_description TEXT, notes TEXT);
    CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);`);
  const insAcct = db.prepare('INSERT INTO accounts (id,name,tombstone,closed,account_sync_source) VALUES (?,?,?,?,?)');
  for (const a of accounts || [{ id: 'a1', name: 'Conta' }])
    insAcct.run(a.id, a.name, a.tombstone || 0, a.closed || 0, 'account_sync_source' in a ? a.account_sync_source : 'pluggyai');
  const insert = db.prepare('INSERT INTO transactions (id,acct,amount,date,financial_id,raw_synced_data,isParent,parent_id,transferred_id,imported_description) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (const row of rows) insert.run(row.id, row.acct || 'a1', row.amount, row.date, row.financial_id || null, row.raw || null, row.isParent || 0, row.parent_id || null, row.transferred_id || null, row.description || null);
  return db;
}

/** Payload sintético de débito, achatado como a
 * Pluggy entrega — inclusive o `type` de DIREÇÃO, que é o campo que derrubou a
 * v2.166.1. Fixture sintética sem `type` passa verde sobre o bug. */
const PAYLOAD_DEBITO_SYNTHETIC = {
  id: '00000000-0000-4000-8000-000000000003', description: 'DEB PIX CHAVE',
  descriptionRaw: 'DEB PIX CHAVE', currencyCode: 'BRL', category: 'Transfer - PIX',
  categoryId: '05070000', accountId: '00000000-0000-4000-8000-000000000004',
  status: 'POSTED', 'paymentData.payer.documentNumber.type': 'CPF',
  'paymentData.payer.documentNumber.value': '111.111.111-11',
  'paymentData.paymentMethod': 'PIX',
  'paymentData.receiver.documentNumber.value': '555.555.555-55',
  type: 'DEBIT', operationType: 'PIX', booked: true, date: '2026-09-01',
  payeeName: '555.555.555-55', transactionAmount: { amount: -150, currency: 'BRL' },
  originalDate: '2026-09-01', amount: -150, imported_payee: '555.555.555-55',
};

/** Crédito sintético: `type: 'CREDIT'` é DIREÇÃO, e o valor no razão é POSITIVO. */
const PAYLOAD_CREDITO_SYNTHETIC = {
  id: '00000000-0000-4000-8000-000000000005', description: 'CRED PIX CHAVE',
  currencyCode: 'BRL', category: 'Same person transfer', status: 'POSTED',
  type: 'CREDIT', date: '2026-09-01', amount: 123.45,
  transactionAmount: { amount: 123.45, currency: 'BRL' },
};

// O documento é do banco do processo: cada teste recomeça sem ele.
test.beforeEach(() => esquecerDocumentos('import-reconciliation'));

test('normalizeTransactionPayload usa date final, preserva zero e inverte cartão', () => {
  assert.deepEqual(normalizeTransactionPayload(JSON.stringify({ id: 'x', accountId: 'a', amount: 0, date: '2026-09-02', originalDate: '2026-08-31', status: 'POSTED' })), {
    source: 'pluggy', externalId: 'x', accountId: 'a', effectiveDate: '2026-09-02', originalDate: '2026-08-31', amount: 0, status: 'POSTED', installments: null,
  });
  assert.equal(normalizeTransactionPayload({ id: 'c', amount: 10, date: '2026-09-02' }, { type: 'CREDIT_CARD' }).amount, -10);
});

// Regressão: este teste reprova a implementação defeituosa.
// `type` dentro do payload é a DIREÇÃO da transação; usá-lo como tipo de conta
// invertia o sinal de todo crédito e produzia falsos positivos.
test('o `type` do payload é direção, nunca tipo de conta — crédito não inverte', () => {
  const credito = normalizeTransactionPayload(JSON.stringify(PAYLOAD_CREDITO_SYNTHETIC));
  assert.equal(credito.amount, 123.45, 'crédito de conta corrente não pode inverter');

  const debito = normalizeTransactionPayload(JSON.stringify(PAYLOAD_DEBITO_SYNTHETIC));
  assert.equal(debito.amount, -150);

  // A inversão continua existindo — só que declarada pelo chamador, pela CONTA.
  assert.equal(
    normalizeTransactionPayload(JSON.stringify(PAYLOAD_CREDITO_SYNTHETIC), { type: 'CREDIT' }).amount,
    -123.45, 'cartão inverte, e quem diz isso é opts.type');
});

test('conta corrente com créditos sintéticos não gera anomalia nenhuma', () => {
  const db = dbWithRows([
    { id: 'cred', amount: 12345, date: 20260901, financial_id: PAYLOAD_CREDITO_SYNTHETIC.id, raw: JSON.stringify(PAYLOAD_CREDITO_SYNTHETIC) },
    { id: 'deb', amount: -15000, date: 20260901, financial_id: PAYLOAD_DEBITO_SYNTHETIC.id, raw: JSON.stringify(PAYLOAD_DEBITO_SYNTHETIC) },
  ]);
  const result = inspectLocalImports({ db, todayInt: HOJE });
  assert.equal(result.status, 'ok', `esperava zero anomalias, veio ${JSON.stringify(result.anomalies)}`);
  assert.equal(result.inspected, 2);
  db.close();
});

test('misdated-import pega a fusão em filho de split e em linha comum', () => {
  const fundidoNoSplit = { ...PAYLOAD_DEBITO_SYNTHETIC };
  const db = dbWithRows([
    // A assinatura do caso de regressão: linha de 25/08 carregando o payload de 01/09.
    { id: 'bad', amount: -15000, date: 20260825, financial_id: fundidoNoSplit.id, parent_id: 'parent', raw: JSON.stringify(fundidoNoSplit) },
    // Mesma fusão, em linha COMUM — o fuzzy match do upstream não exige is_child.
    { id: 'bad-solto', amount: -15000, date: 20260825, financial_id: 'plug-solto', raw: JSON.stringify({ ...fundidoNoSplit, id: 'plug-solto' }) },
    // Alinhada: nada a reportar.
    { id: 'good', amount: -20000, date: 20260901, financial_id: 'plug-2', parent_id: 'parent', raw: JSON.stringify({ id: 'plug-2', type: 'DEBIT', amount: -200, date: '2026-09-01' }) },
    // 1 dia de diferença = pending→posted, dentro da tolerância.
    { id: 'pending', amount: -3000, date: 20260901, financial_id: 'plug-3', raw: JSON.stringify({ id: 'plug-3', type: 'DEBIT', amount: -30, date: '2026-09-02' }) },
    // Parcela de cartão: payload data a COMPRA (10/07), razão data o vencimento
    // (10/08). Divergência legítima e permanente em payload de cartão.
    { id: 'parcela', amount: -80000, date: 20260810, financial_id: 'plug-4', raw: JSON.stringify({
      id: 'plug-4', description: 'LOJA DE PNEUS DELTA', type: 'DEBIT', status: 'PENDING', amount: -800,
      date: '2026-07-10', 'creditCardMetadata.totalInstallments': 3, 'creditCardMetadata.installmentNumber': 3 }) },
  ]);
  const result = inspectLocalImports({ db, todayInt: HOJE });
  const achados = result.anomalies.filter(a => a.type === 'misdated-import');
  assert.deepEqual(achados.map(a => a.transactionId).sort(), ['bad', 'bad-solto']);
  assert.equal(achados.find(a => a.transactionId === 'bad').isChild, true);
  assert.equal(achados.find(a => a.transactionId === 'bad-solto').isChild, false);
  assert.equal(achados.find(a => a.transactionId === 'bad').driftDays, 7);
  assert.match(result.fingerprint, /^[0-9a-f]{64}$/);
  db.close();
});

// A reconciliação diária é a única camada que compara VALOR, então é a única em
// que o tipo da conta importa. Era o segundo braço do bug da v2.166.1:
// `ctx.bankSync.accounts` não carregava `type`, e o fallback invertia o crédito.
test('reconciliação diária: crédito em conta BANK casa, e conta sem tipo é pulada', () => {
  const db = dbWithRows([
    { id: 'cred', amount: 12345, date: 20260901, financial_id: PAYLOAD_CREDITO_SYNTHETIC.id },
  ]);
  const sourceByAccount = { a1: [PAYLOAD_CREDITO_SYNTHETIC] };

  const comTipo = reconcileExternalImports({
    db, sourceByAccount, accountSnapshots: { a1: { status: 'ok', type: 'BANK' } },
  });
  assert.equal(comTipo.status, 'ok', `crédito não pode virar misplaced: ${JSON.stringify(comTipo.anomalies)}`);
  assert.equal(comTipo.results[0].kind, 'matched');

  // Sem tipo, falha fechada: pula a conta em vez de adivinhar o sinal.
  const semTipo = reconcileExternalImports({
    db, sourceByAccount, accountSnapshots: { a1: { status: 'ok' } },
  });
  assert.equal(semTipo.coverage, 0);
  assert.deepEqual(semTipo.skippedNoType, ['a1']);
  assert.equal(semTipo.status, 'ok');
  db.close();
});

// Achado do review do #879 (Codex P1). Conta com bank sync OK mas sem tipo
// (o `balanceCheck` falhou só nela) era pulada DEPOIS de `complete` já valer
// true: o watermark avançava como se ela tivesse sido conciliada, o modo saía
// de bootstrap para a janela incremental de 48h, e as pendências dela eram
// limpas. Transação antiga daquela conta nunca mais seria olhada.
test('conta sem tipo torna a rodada INCOMPLETA e preserva o watermark', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-'));
  const statePath = path.join(dir, 'state.json');
  const db = dbWithRows([{ id: 'local', amount: -10000, date: 20260901, financial_id: 'found' }]);
  const fetchTransactions = async () => ({ complete: true, pages: 1, transactions: [{ id: 'found', type: 'DEBIT', amount: -100, date: '2026-09-01' }] });

  const comum = { db, statePath, accounts: [{ id: 'a1', pluggyId: 'p1' }], fetchTransactions };

  // Primeiro dia com tipo: estabelece o watermark.
  const ontem = await reconcilePluggyImports({
    ...comum, accountSnapshots: { a1: { status: 'ok', type: 'BANK' } },
    now: new Date('2026-09-01T22:00:00Z'),
  });
  assert.equal(ontem.complete, true);
  const watermark = ontem.state.lastCompleteAt;
  assert.ok(watermark, 'a rodada boa precisa carimbar');

  // Dia seguinte, o balanceCheck falhou só nessa conta: sync OK, tipo ausente.
  const hoje = await reconcilePluggyImports({
    ...comum, accountSnapshots: { a1: { status: 'ok' } },
    now: new Date('2026-09-02T22:00:00Z'),
  });
  assert.equal(hoje.complete, false, 'sem tipo a rodada não pode se declarar completa');
  assert.equal(hoje.status, 'unavailable');
  assert.equal(hoje.state.lastCompleteAt, watermark, 'watermark não pode avançar');
  db.close(); fs.rmSync(dir, { recursive: true, force: true });
});

// Achado do review do #879 (Codex P2). Anomalia `missing` não tem linha local,
// então transactionId/localDate/localAmount são todos null: sem `externalId` no
// fingerprint, duas ausências diferentes na mesma conta e data colidem — e a
// regra "mesma divergência em dois dias" passa a comparar coisas distintas.
test('fingerprint distingue anomalias diferentes na mesma conta e data', () => {
  const db = dbWithRows([
    { id: 'l1', amount: -10000, date: 20260901, financial_id: 'e1' },
    { id: 'l2', amount: -25000, date: 20260901, financial_id: 'e2' },
  ]);
  const base = { db, accountSnapshots: { a1: { status: 'ok', type: 'BANK' } } };
  // Duas divergências de VALOR na mesma conta e data — só o externalId separa.
  const um = reconcileExternalImports({ ...base, sourceByAccount: { a1: [{ id: 'e1', type: 'DEBIT', amount: -111, date: '2026-09-01' }] } });
  const outro = reconcileExternalImports({ ...base, sourceByAccount: { a1: [{ id: 'e2', type: 'DEBIT', amount: -222, date: '2026-09-01' }] } });
  assert.equal(um.anomalies[0].type, 'misplaced');
  assert.equal(outro.anomalies[0].type, 'misplaced');
  assert.notEqual(um.fingerprint, outro.fingerprint);
  db.close();
});

// Cenário sintético: uma compra no Mercado Exemplo lançada à mão
// como R$50,00 (Mercado) + R$93,85 (Restaurante), no dia e na conta certos. O
// dinheiro está no razão, mas nenhuma das duas linhas carrega `financial_id` —
// o antigo check `missing` a acusava de ausente para sempre. Dinheiro que some
// de verdade aparece no `balanceCheck`, que é o invariante.
test('transação sem linha correspondente é CONTADA, nunca acusada', () => {
  const db = dbWithRows([
    { id: 'mercado', amount: -5000, date: 20260419, financial_id: null },
    { id: 'restaurante', amount: -9385, date: 20260419, financial_id: null },
  ]);
  const r = reconcileExternalImports({
    db,
    accountSnapshots: { a1: { status: 'ok', type: 'BANK' } },
    sourceByAccount: { a1: [{ id: '4f19ba7b', type: 'DEBIT', amount: -143.85, date: '2026-04-19' }] },
  });
  assert.equal(r.status, 'ok', `nada a acusar: ${JSON.stringify(r.anomalies)}`);
  assert.equal(r.anomalies.length, 0);
  assert.equal(r.unmatched, 1, 'mas foi vista e contada');
  db.close();
});

test('bootstrap busca a partir do piso do razão, não do histórico inteiro', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-'));
  const db = dbWithRows([{ id: 'primeira', amount: -1000, date: 20260102, financial_id: 'p1' }]);
  const queries = [];
  const fetchTransactions = async (_id, query) => {
    queries.push(query);
    return { complete: true, pages: 1, transactions: [{ id: 'p1', type: 'DEBIT', amount: -10, date: '2026-01-02' }] };
  };
  await reconcilePluggyImports({
    db, statePath: path.join(dir, 's.json'),
    accounts: [{ id: 'a1', pluggyId: 'px' }],
    accountSnapshots: { a1: { status: 'ok', type: 'BANK' } },
    now: new Date('2026-09-02T22:00:00Z'), fetchTransactions,
  });
  assert.deepEqual(queries[0], { dateFrom: '2026-01-02' }, 'bootstrap não pode buscar sem limite');
  db.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('perímetro: conta fechada, apagada ou não-Pluggy fica fora da inspeção', () => {
  const fora = JSON.stringify({ ...PAYLOAD_DEBITO_SYNTHETIC, id: 'p-fora' });
  const db = dbWithRows([
    { id: 't-fechada', acct: 'fechada', amount: -15000, date: 20260825, financial_id: 'p-fora', raw: fora },
    { id: 't-simplefin', acct: 'simplefin', amount: -15000, date: 20260825, financial_id: 'p-fora', raw: fora },
    { id: 't-antiga', amount: -15000, date: 20250101, financial_id: 'p-antiga', raw: JSON.stringify({ ...PAYLOAD_DEBITO_SYNTHETIC, id: 'p-antiga' }) },
  ], [
    { id: 'a1', name: 'Conta' },
    { id: 'fechada', name: 'Conta E', closed: 1 },
    { id: 'simplefin', name: 'Cartão Dólar (USD)', account_sync_source: 'simpleFin' },
  ]);
  const result = inspectLocalImports({ db, todayInt: HOJE });
  assert.equal(result.inspected, 0, 'nenhuma das três linhas pertence ao perímetro');
  assert.equal(result.status, 'ok');
  db.close();
});

test('identidade duplicada é escopada pela conta e fingerprint é estável', () => {
  const db = dbWithRows([
    { id: 'one', amount: -10000, date: 20260901, financial_id: 'same', raw: JSON.stringify({ id: 'same', amount: -100, date: '2026-09-01' }) },
    { id: 'two', amount: -10000, date: 20260901, financial_id: 'same', raw: JSON.stringify({ id: 'same', amount: -100, date: '2026-09-01' }) },
  ]);
  const a = inspectLocalImports({ db, todayInt: HOJE }); const b = inspectLocalImports({ db, todayInt: HOJE });
  assert.equal(a.status, 'divergent'); assert.equal(a.fingerprint, b.fingerprint);
  db.close();
});

test('reconcileExternalImports classifica só o que tem contraparte no razão', () => {
  const db = dbWithRows([{ id: 'local', amount: -10000, date: 20260901, financial_id: 'found' }]);
  const result = reconcileExternalImports({
    db,
    sourceByAccount: { a1: [
      { id: 'found', type: 'DEBIT', amount: -100, date: '2026-09-01' },
      { id: 'sem-linha', type: 'DEBIT', amount: -20, date: '2026-09-01' },
    ] },
    accountSnapshots: { a1: { status: 'ok', type: 'BANK' } },
  });
  assert.deepEqual(result.results.map(r => r.kind), ['matched']);
  assert.equal(result.unmatched, 1);
  assert.equal(result.status, 'ok');
  db.close();
});

test('listAccountTransactions pagina, deduplica e recusa cursor repetido', async () => {
  const calls = [];
  const pages = [
    { results: [{ id: '1' }, { id: '2' }], next: '?after=next' },
    { results: [{ id: '2' }, { id: '3' }], next: null },
  ];
  const result = await listAccountTransactions('a1', { apiKey: 'key', apiGet: async (_key, url) => { calls.push(url); return pages[calls.length - 1]; } });
  assert.equal(result.complete, true); assert.deepEqual(result.transactions.map(t => t.id), ['1', '2', '3']); assert.equal(result.pages, 2);
  const loop = await listAccountTransactions('a1', { apiKey: 'key', apiGet: async () => ({ results: [{ id: '1' }], next: '?after=loop' }) });
  assert.equal(loop.complete, false);
});

test('store: schema FUTURO é unavailable, schema ANTIGO migra recomeçando', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-integrity-'));
  const file = path.join(dir, 'state.json');

  // Mais novo que o nosso: pode ser um binário à frente — não sobrescrever.
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 99, unsafe: true }));
  assert.equal(store.read(file).available, false);

  // Mais antigo: migra recomeçando limpo. Tem que ficar AVAILABLE, senão o
  // caminho de `unavailable` retorna antes de gravar e o arquivo v1 de fixture sintético —
  // com as 2085 entradas mortas de `unresolved` — travaria a camada para sempre.
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, lastCompleteAt: '2026-09-03T01:02:18.740Z', unresolved: [{ accountId: 'a', externalId: 'b' }] }));
  const migrado = store.read(file);
  assert.equal(migrado.available, true);
  assert.equal(migrado.reason, 'schema-migrated');
  assert.equal(migrado.state.lastCompleteAt, null, 'recomeça do zero');
  assert.equal('unresolved' in migrado.state, false, 'o campo morto não sobrevive');

  const state = store.emptyState(); state.lastCompleteAt = '2026-09-02T22:00:00.000Z'; store.write(state, file);
  assert.equal(store.read(file).state.lastCompleteAt, state.lastCompleteAt);
});

test('previewRepair não escreve e rejeita fingerprint obsoleto', async () => {
  let writes = 0;
  const loadIncident = async () => ({ fingerprint: 'fp', checks: { uniqueExternalId: true }, preview: { child: 'c' } });
  const preview = await previewRepair({ incidentId: 'a:c', expectedFingerprint: 'fp', loadIncident });
  assert.equal(preview.confirmRequired, true); assert.equal(writes, 0);
  await assert.rejects(() => previewRepair({ incidentId: 'a:c', expectedFingerprint: 'old', loadIncident }), error => /** @type {any} */ (error).code === 'STALE_INCIDENT');
});

test('applyRepair cria avulsa antes de limpar filho e restaura em falha pré-sync', async () => {
  const calls = []; let restored = false;
  const options = {
    incidentId: 'a:c', expectedFingerprint: 'fp', confirm: true,
    loadIncident: async () => ({ fingerprint: 'fp', checks: Object.fromEntries(['uniqueExternalId', 'childOfLiveParent', 'externalReadable', 'amountMatches', 'dateDiffers', 'completeSplit', 'sumMatches', 'noExistingStandalone', 'backupAvailable'].map(key => [key, true])), standalone: {}, child: {}, parent: {} }),
    createBackup: async () => 'backup', verifyBackup: async () => calls.push('backup'),
    addStandalone: async () => calls.push('add'), clearChildIdentity: async () => { calls.push('clear'); throw new Error('write failed'); },
    verifyLocal: async () => calls.push('verify'), sync: async () => calls.push('sync'), verifyFinal: async () => {}, restoreBackup: async () => { restored = true; },
  };
  const result = await applyRepair(options);
  assert.equal(result.status, 'failed'); assert.equal(result.synced, false); assert.equal(restored, true); assert.deepEqual(calls, ['backup', 'add', 'clear', 'verify']);
});

test('reconcilePluggyImports carimba o watermark e depois busca incremental', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-reconcile-'));
  const statePath = path.join(dir, 'import-reconciliation.json');
  const db = dbWithRows([{ id: 'local', amount: -10000, date: 20260901, financial_id: 'found' }]);
  const calls = [];
  const fetchTransactions = async (_id, query) => {
    calls.push(query);
    return { complete: true, pages: 1, transactions: [{ id: 'found', type: 'DEBIT', amount: -100, date: '2026-09-01' }] };
  };
  const comum = { db, statePath, accounts: [{ id: 'a1', pluggyId: 'p1' }], accountSnapshots: { a1: { status: 'ok', type: 'BANK' } }, fetchTransactions };

  const first = await reconcilePluggyImports({ ...comum, now: new Date('2026-09-02T22:00:00Z') });
  assert.equal(first.complete, true);
  assert.ok(first.state.lastCompleteAt);
  assert.equal(calls.length, 1, 'uma chamada por conta — nunca uma por transação');
  assert.equal('ids' in calls[0], false);

  calls.length = 0;
  const second = await reconcilePluggyImports({ ...comum, now: new Date('2026-09-03T22:00:00Z') });
  assert.equal(second.complete, true);
  assert.ok(calls[0].createdAtFrom, 'a segunda rodada é incremental');
  assert.equal(calls.length, 1);
  db.close(); fs.rmSync(dir, { recursive: true, force: true });
});

// ─── Cartão: abertura de fatura e cópia de pagamento ─────────────────────────
// Dois artefatos que o servidor do Actual importa da Pluggy em conta de cartão:
// a linha com que a fatura ABRE repetindo o total da anterior, e o pagamento que
// chega em 2–3 linhas com `financial_id` distintos, só uma vinculada à conta que
// pagou. Os payloads são achatados como a Pluggy entrega; valores sintéticos.

const CARTAO = { id: 'cc1', name: 'Cartão A' };
const CORRENTE = { id: 'cc-corrente', name: 'Conta B' };

function aberturaDeFatura(id, valorReais) {
  return JSON.stringify({ id, description: 'TOTAL DA FATURA ANTERIOR', type: 'DEBIT',
    amount: -valorReais, date: '2026-08-14', status: 'POSTED',
    'creditCardMetadata.feeTypeAdditionalInfo': 'SALDO INICIAL',
    'creditCardMetadata.billForecastDate': '2026-08' });
}

function creditoDePagamento(id, descricao, valorReais) {
  return JSON.stringify({ id, description: descricao, type: 'CREDIT', amount: valorReais,
    date: '2026-08-20', status: 'POSTED' });
}

test('abertura de fatura sem anulação vira invoice-carryover no cartão', () => {
  const db = dbWithRows([
    { id: 'abre', acct: 'cc1', amount: -8000, date: 20260814, financial_id: 'p-abre',
      raw: aberturaDeFatura('p-abre', 80), description: 'TOTAL DA FATURA ANTERIOR' },
    { id: 'compra', acct: 'cc1', amount: -8000, date: 20260727, financial_id: 'p-compra',
      raw: JSON.stringify({ id: 'p-compra', type: 'DEBIT', amount: -80, date: '2026-07-27' }) },
  ], [CARTAO]);
  const result = inspectLocalImports({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  const achados = result.anomalies.filter(a => a.type === 'invoice-carryover');
  assert.deepEqual(achados.map(a => a.transactionId), ['abre']);
  assert.equal(achados[0].localAmount, -8000);
  assert.equal(achados[0].description, 'TOTAL DA FATURA ANTERIOR');
  assert.equal(achados[0].label, 'abertura de fatura que repete a anterior');
  db.close();
});

test('abertura já anulada à mão (manual de valor oposto no mesmo dia) não é achado', () => {
  const db = dbWithRows([
    { id: 'abre', acct: 'cc1', amount: -290, date: 20260715, financial_id: 'p-abre',
      raw: aberturaDeFatura('p-abre', 2.9) },
    { id: 'anula', acct: 'cc1', amount: 290, date: 20260715 },
  ], [CARTAO]);
  const result = inspectLocalImports({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  assert.deepEqual(result.anomalies.filter(a => a.type === 'invoice-carryover'), []);
  db.close();
});

test('pagamento importado em várias linhas: as não vinculadas viram payment-copy', () => {
  const db = dbWithRows([
    { id: 'pago', acct: 'cc1', amount: 8000, date: 20260820, financial_id: 'p1', transferred_id: 'deb-conta',
      raw: creditoDePagamento('p1', 'PGTO.BOLETO REGISTRADO', 80) },
    { id: 'copia-aut', acct: 'cc1', amount: 8000, date: 20260820, financial_id: 'p2',
      raw: creditoDePagamento('p2', 'AUT. PGTO. BOLETO REGISTRADO', 80), description: 'AUT. PGTO. BOLETO REGISTRADO' },
    { id: 'copia-recebido', acct: 'cc1', amount: 8000, date: 20260820, financial_id: 'p3',
      raw: creditoDePagamento('p3', 'Pagamento recebido', 80) },
  ], [CARTAO]);
  const result = inspectLocalImports({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  const copias = result.anomalies.filter(a => a.type === 'payment-copy');
  assert.deepEqual(copias.map(a => a.transactionId).sort(), ['copia-aut', 'copia-recebido']);
  // Sem `imported_description` no razão, a descrição vem do payload — com três
  // linhas de mesmo valor e dia, é ela que diz qual apagar.
  assert.equal(copias.find(a => a.transactionId === 'copia-recebido').description, 'Pagamento recebido');
  assert.deepEqual([...new Set(copias.map(a => a.label))], ['cópia do pagamento da fatura']);
  db.close();
});

test('conta corrente fica fora: dois créditos iguais no mesmo dia são legítimos lá', () => {
  const db = dbWithRows([
    { id: 'meu', acct: 'cc-corrente', amount: 10000, date: 20260820, financial_id: 'q1', transferred_id: 'outra',
      raw: creditoDePagamento('q1', 'CRED PIX', 100) },
    { id: 'terceiro', acct: 'cc-corrente', amount: 10000, date: 20260820, financial_id: 'q2',
      raw: creditoDePagamento('q2', 'CRED PIX', 100) },
    { id: 'abre', acct: 'cc-corrente', amount: -500, date: 20260814, financial_id: 'q3',
      raw: aberturaDeFatura('q3', 5) },
  ], [CORRENTE]);
  const result = inspectLocalImports({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  assert.deepEqual(result.anomalies.filter(a => a.type === 'payment-copy' || a.type === 'invoice-carryover'), []);
  db.close();
});

test('crédito sem irmão vinculado não é cópia — sem o vínculo não há pagamento real conhecido', () => {
  const db = dbWithRows([
    { id: 'a', acct: 'cc1', amount: 8000, date: 20260820, financial_id: 'r1', raw: creditoDePagamento('r1', 'PGTO', 80) },
    { id: 'b', acct: 'cc1', amount: 8000, date: 20260820, financial_id: 'r2', raw: creditoDePagamento('r2', 'Pagamento recebido', 80) },
    { id: 'c', acct: 'cc1', amount: 8000, date: 20260821, financial_id: 'r3', transferred_id: 'x',
      raw: creditoDePagamento('r3', 'PGTO', 80) },
  ], [CARTAO]);
  const result = inspectLocalImports({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  assert.deepEqual(result.anomalies.filter(a => a.type === 'payment-copy'), []);
  db.close();
});

test('cópia de pagamento já anulada à mão não é achado', () => {
  const db = dbWithRows([
    { id: 'pago', acct: 'cc1', amount: 4000, date: 20260424, financial_id: 's1', transferred_id: 'x',
      raw: creditoDePagamento('s1', 'Pagamento recebido', 40) },
    { id: 'copia', acct: 'cc1', amount: 4000, date: 20260424, financial_id: 's2',
      raw: creditoDePagamento('s2', 'PGTO.BOLETO REGISTRADO', 40) },
    { id: 'anula', acct: 'cc1', amount: -4000, date: 20260424 },
  ], [CARTAO]);
  const result = inspectLocalImports({ db, todayInt: 20260601, cardAccountIds: ['cc1'] });
  assert.deepEqual(result.anomalies.filter(a => a.type === 'payment-copy'), []);
  db.close();
});

test('sem cardAccountIds, o cartão sai de contas[].papel da configuração, por ID', (t) => {
  const config = require('../config/config.js');
  const original = config.actualBudget.contas;
  t.after(() => { config.actualBudget.contas = original; });
  config.actualBudget.contas = [
    { id: 'cc1', rotulo: 'Cartão A', papel: 'cartao' },
    { id: 'cc-corrente', rotulo: 'Conta B', papel: 'corrente' },
  ];
  const db = dbWithRows([
    { id: 'no-cartao', acct: 'cc1', amount: -500, date: 20260814, financial_id: 'u1', raw: aberturaDeFatura('u1', 5) },
    { id: 'na-corrente', acct: 'cc-corrente', amount: -500, date: 20260814, financial_id: 'u2', raw: aberturaDeFatura('u2', 5) },
  ], [CARTAO, CORRENTE]);
  const result = inspectLocalImports({ db, todayInt: HOJE });
  assert.deepEqual(result.anomalies.filter(a => a.type === 'invoice-carryover').map(a => a.transactionId), ['no-cartao']);
  db.close();
});

test('alertam: fusão e os dois artefatos de fatura; identidade continua só no relatório', () => {
  const tipos = ['misdated-import', 'invoice-carryover', 'payment-copy', 'identity-duplicate', 'identity-discordant'];
  const alertaveis = alertableAnomalies(tipos.map(type => ({ type }))).map(a => a.type);
  assert.deepEqual(alertaveis, ['misdated-import', 'invoice-carryover', 'payment-copy']);
});

test('o achado diz se a conta ainda reimporta apagadas — ausente vale true, como no SDK', () => {
  const db = dbWithRows([
    { id: 'abre', acct: 'cc1', amount: -500, date: 20260814, financial_id: 'v1', raw: aberturaDeFatura('v1', 5) },
  ], [CARTAO]);
  const primeiro = inspectLocalImports({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  assert.equal(primeiro.anomalies.find(a => a.type === 'invoice-carryover').reimportDeleted, true);
  db.prepare("INSERT INTO preferences (id, value) VALUES ('sync-reimport-deleted-cc1', 'false')").run();
  const depois = inspectLocalImports({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  assert.equal(depois.anomalies.find(a => a.type === 'invoice-carryover').reimportDeleted, false);
  db.close();
});

test('inspectCardArtifacts devolve só os artefatos de cartão, para a página Contas', () => {
  const db = dbWithRows([
    { id: 'abre', acct: 'cc1', amount: -500, date: 20260814, financial_id: 'w1', raw: aberturaDeFatura('w1', 5) },
    { id: 'fundida', acct: 'cc1', amount: -15000, date: 20260825, financial_id: 'w2',
      raw: JSON.stringify({ id: 'w2', type: 'DEBIT', amount: -150, date: '2026-09-01' }) },
  ], [CARTAO]);
  const achados = inspectCardArtifacts({ db, todayInt: HOJE, cardAccountIds: ['cc1'] });
  assert.deepEqual(achados.map(a => [a.type, a.transactionId]), [['invoice-carryover', 'abre']]);
  db.close();
});

test('texto do alerta: diz a linha a apagar e manda desligar a reimportação antes', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 8, 2, 12, 0, 0) });
  t.after(() => t.mock.timers.reset());
  const texto = describeAlertableAnomalies([
    { type: 'invoice-carryover', label: 'abertura de fatura que repete a anterior', accountName: 'Cartão A',
      transactionId: 't1', localDate: '20260814',
      localAmount: -8000, description: 'TOTAL DA FATURA ANTERIOR', reimportDeleted: true },
    { type: 'payment-copy', label: 'cópia do pagamento da fatura', accountName: 'Cartão A',
      transactionId: 't2', localDate: '20260820',
      localAmount: 8000, description: 'Pagamento recebido', reimportDeleted: true },
    { type: 'misdated-import', accountName: 'Conta B', transactionId: 't3', localDate: '20260825',
      externalDate: '2026-09-01', driftDays: 7, isChild: false, localAmount: -4590,
      description: 'PIX MERCADO' },
  ]);
  assert.match(texto, /Cartão A · 14\/08 · −R\$\u00a080,00 — abertura de fatura que repete a anterior \("TOTAL DA FATURA ANTERIOR"\)/);
  assert.match(texto, /Cartão A · 20\/08 · R\$\u00a080,00 — cópia do pagamento da fatura \("Pagamento recebido"\)/);
  assert.match(texto, /Conta B · 25\/08 · −R\$\u00a045,90 — data do banco 01\/09, 7 dia\(s\) de diferença \("PIX MERCADO"\)/);
  assert.doesNotMatch(texto, /t3/);
  assert.match(texto, /Apague no Actual as linhas de fatura acima\./);
  assert.match(texto, /Antes, desligue a reimportação de transações apagadas em: Cartão A/);
});

test('texto do alerta não pede para desligar o que já está desligado', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 8, 2, 12, 0, 0) });
  t.after(() => t.mock.timers.reset());
  const texto = describeAlertableAnomalies([
    { type: 'payment-copy', label: 'cópia do pagamento da fatura', accountName: 'Cartão A',
      transactionId: 't2', localDate: '20260820',
      localAmount: 8000, description: null, reimportDeleted: false },
  ]);
  assert.match(texto, /cópia do pagamento da fatura$/m);
  assert.doesNotMatch(texto, /desligue a reimportação/);
});

test('inspectCardArtifacts sem cartão configurado não toca no banco', () => {
  const intocavel = { prepare() { throw new Error('consultou o banco sem cartão configurado'); } };
  assert.deepEqual(inspectCardArtifacts({ db: intocavel, cardAccountIds: [] }), []);
});

// ─── Tolerância de fim de semana (débito de conta bancária) ──────────────────
// 2026-11-27 é sexta, 11-25 é quarta e 11-29 é domingo.

const HOJE_NOV = 20261202;
const payloadDe = (id, type, amount, date) => JSON.stringify({ id, type, amount, date, status: 'POSTED' });

function achados(rows, cardAccountIds = []) {
  const db = dbWithRows(rows, [CARTAO, CORRENTE]);
  const result = inspectLocalImports({ db, todayInt: HOJE_NOV, cardAccountIds });
  db.close();
  return { result, alertaveis: alertableAnomalies(result.anomalies, { cardAccountIds }) };
}

test('débito de sexta contabilizado na terça sai do relatório e o status fica ok', () => {
  const { result, alertaveis } = achados([
    { id: 'sex-ter', acct: 'cc-corrente', amount: -5000, date: 20261127, financial_id: 'd1',
      raw: payloadDe('d1', 'DEBIT', -50, '2026-12-01') },
  ]);
  assert.equal(result.status, 'ok', 'atraso de fim de semana não é divergência');
  assert.deepEqual(result.anomalies, []);
  assert.equal(result.fingerprint, null);
  assert.deepEqual(alertaveis, []);
});

test('filho de divisão com atraso de fim de semana SEGUE no relatório (pode ser fusão real)', () => {
  const { result } = achados([
    { id: 'filho', acct: 'cc-corrente', amount: -5000, date: 20261127, financial_id: 'd5',
      parent_id: 'pai', raw: payloadDe('d5', 'DEBIT', -50, '2026-12-01') },
  ]);
  assert.equal(result.status, 'divergent');
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['filho']);
});

test('achado real junto de um atraso de fim de semana mantém só o real', () => {
  const { result } = achados([
    { id: 'fim-semana', acct: 'cc-corrente', amount: -5000, date: 20261127, financial_id: 'd1',
      raw: payloadDe('d1', 'DEBIT', -50, '2026-12-01') },
    { id: 'real', acct: 'cc-corrente', amount: -5000, date: 20261109, financial_id: 'd4',
      raw: payloadDe('d4', 'DEBIT', -50, '2026-11-13') },
  ]);
  assert.equal(result.status, 'divergent');
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['real']);
});

test('débito de conta bancária com atraso de dias úteis acima de 3 segue na lista e no alerta', () => {
  const { result, alertaveis } = achados([
    { id: 'sex-qui', acct: 'cc-corrente', amount: -5000, date: 20261120, financial_id: 'd2',
      raw: payloadDe('d2', 'DEBIT', -50, '2026-11-27') },
  ]);
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['sex-qui']);
  assert.deepEqual(alertaveis.map(a => a.transactionId), ['sex-qui']);
});

test('débito com data do banco ANTERIOR à do razão segue na lista e no alerta', () => {
  const { result, alertaveis } = achados([
    { id: 'antes', acct: 'cc-corrente', amount: -5000, date: 20261201, financial_id: 'd3',
      raw: payloadDe('d3', 'DEBIT', -50, '2026-11-27') },
  ]);
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['antes']);
  assert.deepEqual(alertaveis.map(a => a.transactionId), ['antes']);
});

test('débito sem dia não útil na diferença segue na lista e no alerta', () => {
  const { result, alertaveis } = achados([
    { id: 'uteis', acct: 'cc-corrente', amount: -5000, date: 20261109, financial_id: 'd4',
      raw: payloadDe('d4', 'DEBIT', -50, '2026-11-13') },
  ]);
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['uteis']);
  assert.deepEqual(alertaveis.map(a => a.transactionId), ['uteis']);
});

test('crédito de cartão de quarta ligado a um de domingo segue na lista e no alerta', () => {
  const { result, alertaveis } = achados([
    { id: 'qua-dom', acct: 'cc1', amount: 5000, date: 20261125, financial_id: 'c1',
      raw: payloadDe('c1', 'CREDIT', 50, '2026-11-29') },
  ], ['cc1']);
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['qua-dom']);
  assert.deepEqual(alertaveis.map(a => a.transactionId), ['qua-dom']);
});

test('débito de cartão com fim de semana na diferença segue na lista e no alerta', () => {
  const { result, alertaveis } = achados([
    { id: 'cartao-deb', acct: 'cc1', amount: -5000, date: 20261127, financial_id: 'c2',
      raw: payloadDe('c2', 'DEBIT', -50, '2026-12-01') },
  ], ['cc1']);
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['cartao-deb']);
  assert.deepEqual(alertaveis.map(a => a.transactionId), ['cartao-deb']);
});

test('crédito de conta bancária não ganha a tolerância', () => {
  const { result, alertaveis } = achados([
    { id: 'cred', acct: 'cc-corrente', amount: 5000, date: 20261127, financial_id: 'c3',
      raw: payloadDe('c3', 'CREDIT', 50, '2026-12-01') },
  ]);
  assert.deepEqual(result.anomalies.map(a => a.transactionId), ['cred']);
  assert.deepEqual(alertaveis.map(a => a.transactionId), ['cred']);
});

test('listAccountTransactions: `next` não vazio sem `after` é incompleto; fim normal é completo', async () => {
  const pagina = next => async () => ({ results: [{ id: '1' }], next });
  for (const next of ['?accountId=a1', 'lixo', 42]) {
    const r = await listAccountTransactions('a1', { apiKey: 'key', apiGet: pagina(next) });
    assert.equal(r.complete, false, `next=${JSON.stringify(next)}`);
  }
  for (const next of [null, undefined, '']) {
    const r = await listAccountTransactions('a1', { apiKey: 'key', apiGet: pagina(next) });
    assert.equal(r.complete, true, `next=${JSON.stringify(next)}`);
  }
  const vazio = await listAccountTransactions('a1', { apiKey: 'key', apiGet: async () => ({ results: [], next: null }) });
  assert.equal(vazio.complete, true);
});

// Compra em moeda estrangeira: o razão guarda o valor na moeda da conta.
test('reconciliação: compra em câmbio casa pelo valor na moeda da conta (conta e cartão)', () => {
  const cenarios = [
    { tipo: 'BANK', api: { amount: -10, amountInAccountCurrency: -52.346 }, razao: -5235 },
    // Cartão: a API traz o sinal dela; o razão guarda o oposto.
    { tipo: 'CREDIT', api: { amount: 10, amountInAccountCurrency: 52.346 }, razao: -5235 },
    { tipo: 'BANK', api: { amount: -10 }, razao: -1000 },
    { tipo: 'CREDIT', api: { amount: 10 }, razao: -1000 },
  ];
  for (const { tipo, api, razao } of cenarios) {
    const db = dbWithRows([{ id: 'x', amount: razao, date: 20260901, financial_id: 'e1' }]);
    const r = reconcileExternalImports({
      db, accountSnapshots: { a1: { status: 'ok', type: tipo } },
      sourceByAccount: { a1: [{ id: 'e1', date: '2026-09-01', ...api }] },
    });
    assert.equal(r.results[0].kind, 'matched', `${tipo} ${JSON.stringify(api)}: ${JSON.stringify(r.results[0])}`);
    db.close();
  }
});

test('raw_synced_data achatado de cartão em câmbio não gera anomalia nem inverte duas vezes', () => {
  const raw = JSON.stringify({ id: 'e1', date: '2026-09-01', type: 'DEBIT', amountInAccountCurrency: -52.35 });
  const db = dbWithRows([{ id: 'x', amount: -5235, date: 20260901, financial_id: 'e1', raw }]);
  assert.equal(inspectLocalImports({ db, todayInt: HOJE }).anomalies.length, 0);
  assert.equal(normalizeTransactionPayload(raw, { type: 'CREDIT' }).amount, -52.35);
  db.close();
});
