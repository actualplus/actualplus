'use strict';
// Ferramenta MCP `irpf_deducoes`: candidatas à dedução, reembolsos e cobertura. Lançamentos,
// categorias e totais manuais são fictícios; valores esperados calculados à mão, em centavos.
const { writeParameters } = require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { readDeductionLedger } = require('../actual/irpf-deducoes.js');
const { validateParameters } = require('../config/config-schema.js');

const MAPPING = {
  medical: { configured: true, categoryIds: ['saude'], missing: [] },
  education: { configured: true, categoryIds: ['escola'], missing: [] },
  eligible_pension: { configured: true, categoryIds: ['prev'], missing: [] },
};

const tx = (id, date, amount, extra = {}) => ({ id, date, amount, categoryId: 'saude',
  payeeId: null, parentId: null, transfer: false, cardPayment: false, currency: 'BRL', ...extra });

/** Só as leituras permitidas: qualquer outra fonte (escrita, rede, sync, IA) reprova. */
function sourcesFor(rows, { mapping = MAPPING, manual = null, today = '2026-12-14' } = {}) {
  const allowed = {
    irpfLancamentos: async () => structuredClone({ mapping, rows }),
    irpfManual: async () => manual,
    today: () => today,
    budgetId: () => 'orcamento-exemplo',
  };
  return new Proxy(allowed, { get: (target, key) => {
    if (key in target || typeof key === 'symbol' || key === 'then') return target[key];
    throw new Error(`fonte não permitida: ${String(key)}`);
  } });
}

const run = (rows, options, args = {}) =>
  runTool(sourcesFor(rows, options), 'irpf_deducoes', { ano: '2026', ...args });
const summary = (out, type, currency = 'BRL') =>
  out.summaryByType.find(row => row.candidateType === type && row.currency === currency);
const item = (out, id) => out.items.find(row => row.transactionId === id);

test('T02.1: reembolso vinculado na mesma dividida reduz o candidato a 700', async () => {
  const out = await run([
    tx('d', '2026-03-10', -100000, { parentId: 'p' }),
    tx('r', '2026-03-10', 30000, { parentId: 'p' }),
  ]);
  assert.equal(item(out, 'd').grossAmount, 1000);
  assert.equal(item(out, 'd').netAmount, 700);
  assert.deepEqual(item(out, 'd').reimbursements,
    [{ transactionId: 'r', date: '2026-03-10', amount: 300, link: 'mesma_dividida' }]);
  const medical = summary(out, 'medical');
  assert.equal(medical.grossCandidateAmount, 1000);
  assert.equal(medical.knownReimbursements, 300);
  assert.equal(medical.netCandidateAmount, 700);
  assert.equal(medical.pendingVerificationAmount, 700);
});

test('T02.2 e T02.6: sem prova, mesmo mapeada por engano, é só candidata', async () => {
  const out = await run([tx('mercado', '2026-02-01', -5000)]);
  const [only] = out.items;
  assert.equal(only.eligibilityStatus, 'candidate');
  assert.equal(only.requiresReview, true);
  assert.equal(only.beneficiaryRef, null);
  assert.deepEqual(only.evidenceRefs, []);
  assert.ok(only.reasonCodes.includes('sem_evidencia_documental'));
  const verified = await run([tx('mercado', '2026-02-01', -5000)], {}, { status: ['verified'] });
  assert.deepEqual(verified.items, []);
  assert.equal(summary(verified, 'medical').grossCandidateAmount, 50, 'total não muda com o filtro');
});

test('T02.3: pagamento da fatura e transferência não contam a compra de novo', async () => {
  const out = await run([
    tx('compra', '2026-04-02', -20000),
    tx('fatura', '2026-05-05', -20000, { cardPayment: true }),
    tx('credito-fatura', '2026-05-05', 20000, { cardPayment: true }),
    tx('transf', '2026-05-05', -20000, { transfer: true }),
  ]);
  assert.deepEqual(out.items.map(row => row.transactionId), ['compra']);
  assert.equal(summary(out, 'medical').netCandidateAmount, 200);
  assert.equal(summary(out, 'medical').knownReimbursements, 0);
  assert.ok(out.meta.warnings.some(w => w.code === 'transferencias_categorizadas_excluidas'
    && w.count === 1));
});

test('T02.4: total manual sem vínculo gera overlapUnknown, sem soma', async () => {
  const out = await run([tx('d', '2026-02-01', -40000)],
    { manual: { despesasMedicas: 100000, educacao: [0] } });
  const medical = summary(out, 'medical');
  assert.equal(medical.manualAmount, 1000);
  assert.equal(medical.grossCandidateAmount, 400);
  assert.equal(medical.overlapConfirmedAmount, null);
  assert.equal(medical.overlapUnknown, true);
  assert.deepEqual(out.manualOverlap, [{ candidateType: 'medical', manualAmount: 1000,
    netCandidateAmount: 400, overlapConfirmedAmount: null, overlapUnknown: true }]);
  assert.equal(summary(out, 'education').manualAmount, null);
  assert.equal(summary(out, 'education').overlapUnknown, false);
});

test('instrução soma titular e dependentes no total manual', async () => {
  const out = await run([], { manual: { despesasMedicas: 0, educacao: [1000, 2000] } });
  assert.equal(summary(out, 'education').manualAmount, 30);
  assert.equal(summary(out, 'education').overlapUnknown, false);
});

test('T02.5: fonte documental ausente aparece na cobertura, com null e não zero', async () => {
  const out = await run([tx('d', '2026-02-01', -40000)]);
  const medical = summary(out, 'medical');
  assert.equal(medical.documentedAmount, null);
  assert.equal(medical.verifiedEligibleAmount, null);
  assert.equal(medical.ineligibleAmount, null);
  assert.equal(medical.coverage.documents, 'unavailable');
  for (const type of ['social_security', 'other']) {
    const row = summary(out, type);
    assert.equal(row.grossCandidateAmount, null);
    assert.equal(row.netCandidateAmount, null);
    assert.equal(row.coverage.candidates, 'unavailable');
    assert.equal(row.coverage.reason, 'sem_fonte');
  }
  assert.match(summary(out, 'eligible_pension').coverage.note, /holerite/);
  assert.match(out.meta.summaryNote, /não devem ser somados/);
});

test('crédito sem vínculo individual abate o tipo, não o item, e marca ambiguous', async () => {
  const out = await run([
    tx('d', '2026-03-01', -50000, { payeeId: 'clinica' }),
    tx('r', '2026-04-01', 10000, { payeeId: 'clinica' }),
  ]);
  assert.equal(item(out, 'd').netAmount, 500);
  assert.deepEqual(item(out, 'd').reimbursements, []);
  assert.equal(item(out, 'd').eligibilityStatus, 'ambiguous');
  assert.ok(item(out, 'd').reasonCodes.includes('reembolso_sem_vinculo_individual'));
  assert.equal(summary(out, 'medical').netCandidateAmount, 400);
  assert.deepEqual(out.unresolvedItems.map(row => [row.transactionId, row.reasonCodes]),
    [['r', ['credito_sem_vinculo_individual']]]);
});

test('dividida com duas despesas do tipo não escolhe o item do reembolso', async () => {
  const out = await run([
    tx('a', '2026-03-10', -10000, { parentId: 'p' }),
    tx('b', '2026-03-10', -20000, { parentId: 'p' }),
    tx('r', '2026-03-10', 5000, { parentId: 'p' }),
  ]);
  for (const id of ['a', 'b']) {
    assert.equal(item(out, id).eligibilityStatus, 'ambiguous');
    assert.deepEqual(item(out, id).reimbursements, []);
  }
  assert.equal(summary(out, 'medical').netCandidateAmount, 250);
});

test('reembolso recebido no ano seguinte é sinalizado e não alocado', async () => {
  const out = await run([
    tx('d', '2025-12-20', -30000, { payeeId: 'clinica' }),
    tx('r', '2026-01-15', 30000, { payeeId: 'clinica' }),
  ], {}, { ano: '2025' });
  assert.equal(item(out, 'd').netAmount, 300);
  assert.ok(item(out, 'd').reasonCodes.includes('reembolso_possivel_em_outro_ano'));
  assert.equal(summary(out, 'medical').knownReimbursements, 0);
  assert.deepEqual(out.unresolvedItems[0].reasonCodes, ['reembolso_de_outro_ano']);

  const received = await run([
    tx('d', '2025-12-20', -30000, { payeeId: 'clinica' }),
    tx('r', '2026-01-15', 30000, { payeeId: 'clinica' }),
  ]);
  assert.equal(summary(received, 'medical').knownReimbursements, 300);
  assert.ok(received.unresolvedItems[0].reasonCodes.includes('reembolso_de_outro_ano'));
});

test('USD fica segregado, sem somar a BRL nem cruzar com o manual', async () => {
  const out = await run([
    tx('b', '2026-02-01', -1000),
    tx('u', '2026-02-02', -2000, { currency: 'USD' }),
  ], { manual: { despesasMedicas: 100, educacao: [0] } });
  assert.equal(summary(out, 'medical').grossCandidateAmount, 10);
  assert.equal(summary(out, 'medical', 'USD').grossCandidateAmount, 20);
  assert.equal(summary(out, 'medical', 'USD').manualAmount, null);
  assert.equal(item(out, 'u').currency, 'USD');
});

test('pós-datado e outro ano ficam fora', async () => {
  const out = await run([
    tx('hoje', '2026-12-14', -1000),
    tx('futuro', '2026-12-15', -1000),
    tx('antigo', '2025-06-01', -1000),
  ]);
  assert.deepEqual(out.items.map(row => row.transactionId), ['hoje']);
});

test('categoria em duas listas resolvidas sai das duas, com aviso', async () => {
  const mapping = { ...MAPPING,
    education: { configured: true, categoryIds: ['saude'], missing: [] } };
  const out = await run([tx('d', '2026-02-01', -1000)], { mapping });
  assert.deepEqual(out.items, []);
  assert.ok(out.meta.warnings.some(w => w.code === 'categoria_em_duas_listas'));
});

test('sem mapeamento: indisponível; categoria apagada: aviso sem falhar', async () => {
  const vazio = { configured: false, categoryIds: [], missing: [] };
  const none = await run([], {
    mapping: { medical: vazio, education: vazio, eligible_pension: vazio } });
  assert.equal(none.meta.available, false);
  assert.equal(none.meta.reason, 'mapeamento_nao_configurado');
  assert.equal(summary(none, 'medical').grossCandidateAmount, null);
  assert.deepEqual(none.items, []);

  const gone = await run([], { mapping: { ...MAPPING,
    medical: { configured: true, categoryIds: [], missing: ['cat-apagada'] } } });
  assert.equal(gone.meta.available, true);
  assert.equal(summary(gone, 'medical').coverage.reason, 'categoria_mapeada_inexistente');
  assert.ok(gone.meta.warnings.some(w => w.code === 'categoria_mapeada_inexistente'
    && w.categoryIds[0] === 'cat-apagada'));
});

test('paginação estável, filtros por tipo e includeItems', async () => {
  const rows = [
    tx('c', '2026-02-02', -100), tx('a', '2026-02-01', -100), tx('b', '2026-02-01', -100),
    tx('e', '2026-02-01', -100, { categoryId: 'escola' }),
  ];
  const sources = sourcesFor(rows);
  const args = { ano: '2026', types: ['medical'], limit: 2 };
  const first = await runTool(sources, 'irpf_deducoes', args);
  assert.deepEqual(first.items.map(row => row.transactionId), ['a', 'b']);
  assert.deepEqual(first.summaryByType.map(row => row.candidateType), ['medical']);
  const second = await runTool(sources, 'irpf_deducoes', { ...args, cursor: first.nextCursor });
  assert.deepEqual(second.items.map(row => row.transactionId), ['c']);
  assert.equal(second.nextCursor, undefined);
  assert.equal(second.summaryByType[0].grossCandidateAmount, 3);
  await assert.rejects(runTool(sources, 'irpf_deducoes',
    { ano: '2026', limit: 2, cursor: first.nextCursor }), /invalid_cursor/);
  const bare = await run(rows, {}, { includeItems: false });
  assert.deepEqual(bare.items, []);
  assert.equal(summary(bare, 'education').grossCandidateAmount, 1);
});

test('limites legais são só aviso', async () => {
  const out = await run([tx('e', '2026-02-01', -900000, { categoryId: 'escola' })]);
  assert.equal(summary(out, 'education').netCandidateAmount, 9000);
  const codes = out.meta.warnings.map(w => w.code);
  assert.ok(codes.includes('limite_instrucao_por_pessoa'));
  assert.ok(codes.includes('limite_previdencia_percentual'));
});

/** Orçamento mínimo em memória, com as colunas que a leitura usa de `v_transactions`. */
function ledgerDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, tombstone INTEGER DEFAULT 0);
    CREATE TABLE v_transactions (id TEXT, date INTEGER, amount INTEGER, account TEXT,
      category TEXT, payee TEXT, notes TEXT, imported_payee TEXT, parent_id TEXT,
      transfer_id TEXT, is_parent INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      starting_balance_flag INTEGER DEFAULT 0);
    INSERT INTO category_groups (id, name) VALUES ('g1', 'Grupo Saúde');
    INSERT INTO categories (id, name, cat_group) VALUES ('saude', 'Consultas', 'g1'),
      ('escola', 'Escola Exemplo', 'g2'), ('outra', 'Mercado', 'g2');
    INSERT INTO category_mapping VALUES ('saude-velha', 'saude');
    INSERT INTO accounts (id, name, offbudget) VALUES ('cc', 'Banco Aurora', 0),
      ('usd', 'Conta Exemplo USD', 0), ('fora', 'Imóvel Exemplo', 1);
  `);
  const add = db.prepare(`INSERT INTO v_transactions (id, date, amount, account, category, notes,
    is_parent, starting_balance_flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  add.run('ok', 20260110, -1000, 'cc', 'saude', 'texto privado', 0, 0);
  add.run('mesclada', 20260111, -1000, 'cc', 'saude-velha', null, 0, 0);
  add.run('dolar', 20260112, -1000, 'usd', 'saude', null, 0, 0);
  add.run('pai', 20260113, -1000, 'cc', 'saude', null, 1, 0);
  add.run('inicial', 20260114, -1000, 'cc', 'saude', null, 0, 1);
  add.run('fora', 20260115, -1000, 'fora', 'saude', null, 0, 0);
  add.run('mercado', 20260116, -1000, 'cc', 'outra', null, 0, 0);
  add.run('boleto-fatura', 20260117, -1000, 'cc', 'saude', 'Pagamento de fatura', 0, 0);
  add.run('boleto-clinica', 20260118, -1000, 'cc', 'saude', 'Pagamento boleto clínica', 0, 0);
  return db;
}

test('leitura do razão: grupo, nome, mescladas, exclusões e nenhum texto na saída', () => {
  const db = ledgerDb();
  const ledger = readDeductionLedger(db, { from: '2025-01-01', to: '2026-12-14', refs: {
    medical: [{ id: 'g1', rotulo: 'Grupo Saúde', tipo: 'grupo' }],
    education: ['Escola Exemplo', { id: 'sumiu', rotulo: 'x', tipo: 'categoria' }],
    eligible_pension: [],
  } });
  db.close();
  assert.deepEqual(ledger.mapping.medical.categoryIds, ['saude']);
  assert.deepEqual(ledger.mapping.education,
    { configured: true, categoryIds: ['escola'], missing: ['sumiu'] });
  assert.equal(ledger.mapping.eligible_pension.configured, false);
  assert.deepEqual(ledger.rows.map(row => [row.id, row.currency, row.cardPayment]), [
    ['ok', 'BRL', false], ['mesclada', 'BRL', false], ['dolar', 'USD', false],
    ['boleto-fatura', 'BRL', true], ['boleto-clinica', 'BRL', false]]);
  assert.equal(ledger.rows[1].categoryId, 'saude');
  assert.ok(!JSON.stringify(ledger).includes('privado'));
});

test('pagamento de fatura: nota e descrição importada contam de forma independente', async () => {
  writeParameters({ contas: [
    { id: 'cc', rotulo: 'Banco Aurora', papel: 'corrente' },
    { id: 'card', rotulo: 'Cartão Exemplo', papel: 'cartao' },
  ] });
  try {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0);
      CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
      CREATE TABLE category_mapping (id TEXT, transferId TEXT);
      CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, tombstone INTEGER DEFAULT 0);
      CREATE TABLE v_transactions (id TEXT, date INTEGER, amount INTEGER, account TEXT,
        category TEXT, payee TEXT, notes TEXT, imported_payee TEXT, parent_id TEXT,
        transfer_id TEXT, is_parent INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
        starting_balance_flag INTEGER DEFAULT 0);
      INSERT INTO category_groups (id, name) VALUES ('g1', 'Grupo Saúde');
      INSERT INTO categories (id, name, cat_group) VALUES ('saude', 'Consultas', 'g1');
      INSERT INTO accounts (id, name, offbudget) VALUES ('cc', 'Banco Aurora', 0),
        ('card', 'Cartão Exemplo', 0);
    `);
    const add = db.prepare(`INSERT INTO v_transactions (id, date, amount, account, category,
      notes, imported_payee) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    add.run('debito-nota-neutra', 20260110, -10000, 'cc', 'saude', 'Dezembro', 'Pagamento de fatura');
    add.run('debito-nota-pagamento', 20260111, -10000, 'cc', 'saude',
      'Pagamento de fatura', 'Clínica Exemplo');
    add.run('credito-nota-neutra', 20260112, 10000, 'card', 'saude',
      'Dezembro', 'Pagamento de fatura');
    add.run('credito-nota-pagamento', 20260113, 10000, 'card', 'saude',
      'Pagamento de fatura', 'Clínica Exemplo');
    add.run('comum', 20260114, -10000, 'cc', 'saude', 'Dezembro', 'Clínica Exemplo');
    const ledger = readDeductionLedger(db, { from: '2025-01-01', to: '2026-12-14', refs: {
      medical: ['Consultas'], education: [], eligible_pension: [],
    } });
    db.close();
    assert.deepEqual(ledger.rows.map(row => [row.id, row.cardPayment]), [
      ['debito-nota-neutra', true], ['debito-nota-pagamento', true],
      ['credito-nota-neutra', true], ['credito-nota-pagamento', true], ['comum', false]]);
    const out = await run(ledger.rows, { mapping: ledger.mapping });
    assert.deepEqual(out.items.map(row => row.transactionId), ['comum']);
    assert.equal(summary(out, 'medical').knownReimbursements, 0);
    assert.equal(summary(out, 'medical').grossCandidateAmount, 100);
    assert.deepEqual(out.unresolvedItems, []);
  } finally {
    writeParameters();
  }
});

test('uma categoria em duas listas fiscais é erro de validação', () => {
  const ref = { id: 'saude', rotulo: 'Consultas', tipo: 'categoria' };
  const errors = categorias => validateParameters({ categorias })
    .filter(e => e.code === 'config.validation.irpfCategoryOverlap');
  assert.equal(errors({ irpfSaude: [ref], irpfInstrucao: [ref] }).length, 1);
  assert.equal(errors({ irpfSaude: ['Consultas'], irpfPrevidencia: [ref] }).length, 1);
  assert.equal(errors({ irpfSaude: [ref], irpfInstrucao: [] }).length, 0);
  assert.equal(errors({}).length, 0);
});

test('reembolso dividido de ano posterior não marca despesa de outro ano', async () => {
  const out = await run([
    tx('d', '2025-05-01', -30000, { payeeId: 'clinica' }),
    tx('n', '2026-02-01', -80000, { payeeId: 'clinica', parentId: 'p' }),
    tx('r', '2026-02-01', 30000, { payeeId: 'clinica', parentId: 'p' }),
  ], {}, { ano: '2025' });
  assert.equal(item(out, 'd').eligibilityStatus, 'candidate');
  assert.deepEqual(out.unresolvedItems, []);
});
