'use strict';
// Contratos de dívida integralmente sintéticos. As fixtures exercitam percentual
// fixo, SAC, amortização, juros, encargos e uso de FGTS.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  validateContract, mergeContract, installmentCharges, installmentAmortization, installmentCostBreakdown,
  lastPaidBalance, effectiveAnnualCost, createDebtContractsStore, planLedgerAdjustment,
  validateAccountRecord, accountInstallments, validateStatement, discardedProjections,
} = require('../actual/contratos-divida.js');

const fixture = name => JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'contratos', name), 'utf8'));
const CREDORA = () => fixture('credora-exemplo.json');
const BANCO = () => fixture('banco-exemplo.json');
// Contrato encerrado na renovação que criou o CREDORA: termina num saldo que não é
// o saldo anterior da 1ª prestação do contrato novo.
const ANTERIOR = () => fixture('credora-anterior-exemplo.json');

test('os dois extratos sintéticos passam na validação', () => {
  assert.deepEqual(validateContract(CREDORA()), []);
  assert.deepEqual(validateContract(BANCO()), []);
});

test('saldo que não fecha com os encargos é recusado, citando a prestação', () => {
  // A última prestação: sem sucessora, só a conta do próprio saldo pode acusar.
  // R$ 1,00 de diferença: claramente acima da tolerância das colunas arredondadas.
  const doc = CREDORA();
  doc.prestacoes[1].saldoApos += 100;
  const errors = validateContract(doc);
  assert.ok(errors.some(e => e.startsWith('prestação 2026-09-25: saldo após não fecha')), errors.join('\n'));
});

test('recusa centavo não inteiro, vencimento repetido, soma de amortização+juros errada e corrente de saldo quebrada', () => {
  const cents = CREDORA();
  cents.prestacoes[0].juros = 4005.48;
  assert.ok(validateContract(cents).some(e => e.includes('juros')));

  const dup = BANCO();
  dup.prestacoes[1].vencimento = dup.prestacoes[0].vencimento;
  assert.ok(validateContract(dup).some(e => e.includes('repetido')));

  const sum = BANCO();
  sum.prestacoes.at(-1).amortizacao += 1000;
  assert.ok(validateContract(sum).some(e => e.includes('amortização + juros')));

  const chain = CREDORA();
  chain.prestacoes[1].saldoAnterior -= 500;
  chain.prestacoes[1].saldoApos -= 500;
  assert.ok(validateContract(chain).some(e => e.includes('saldo anterior')));
});

test('SAC corrigido pela TR: saldo anterior + correção − amortização = saldo após', () => {
  const doc = BANCO();
  Object.assign(doc.prestacoes.at(-1), { correcao: 350000, saldoApos: 209250000 });
  assert.deepEqual(validateContract(doc), []);

  doc.prestacoes.at(-1).saldoApos = 208900000;
  assert.ok(validateContract(doc).some(e => e.includes('saldo após não fecha com a amortização')));
});

test('contrato anterior na mesma conta: cada contrato fecha sozinho, a corrente não cruza a renovação', () => {
  assert.deepEqual(validateAccountRecord(CREDORA()), []);
  assert.deepEqual(validateAccountRecord({ ...CREDORA(), anteriores: [ANTERIOR()] }), []);

  const repetido = ANTERIOR();
  repetido.contrato.numero = CREDORA().contrato.numero;
  assert.ok(validateAccountRecord({ ...CREDORA(), anteriores: [repetido] })
    .some(e => e.includes('CONTRATO-TESTE-CREDORA') && e.includes('repetido')));

  const quebrado = ANTERIOR();
  quebrado.prestacoes[1].saldoAnterior -= 500;
  quebrado.prestacoes[1].saldoApos -= 500;
  assert.ok(validateAccountRecord({ ...CREDORA(), anteriores: [quebrado] })
    .some(e => e.startsWith('anterior CONTRATO-TESTE-CREDORA-ANTERIOR: prestação 2026-06-25')));

  assert.ok(validateAccountRecord({ ...CREDORA(), anteriores: 'nada' }).some(e => e.includes('anteriores')));
});

test('store registrado com prestação a 3 centavos de diferença continua sendo lido com todas as contas', () => {
  // Tolerância histórica (encargos + 2): apertá-la faria a leitura devolver o documento
  // vazio e a próxima gravação apagaria o histórico de todas as contas.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contratos-tolerancia-'));
  try {
    const filePath = path.join(dir, 'contratos-divida.json');
    const antigo = CREDORA();
    antigo.prestacoes[1].saldoApos += 3;
    assert.deepEqual(validateContract(antigo), []);
    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, contas: { 'credora-id': antigo, 'banco-id': BANCO() } }));
    const warnings = [];
    const store = createDebtContractsStore(emBanco(filePath, { onWarning: w => warnings.push(w) }));
    assert.deepEqual(Object.keys(store.read().contas).sort(), ['banco-id', 'credora-id']);
    assert.deepEqual(warnings, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store lê o registro com contrato anterior', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contratos-anteriores-'));
  try {
    const filePath = path.join(dir, 'contratos-divida.json');
    const record = { ...CREDORA(), anteriores: [ANTERIOR()] };
    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, contas: { 'credora-id': record } }));
    const warnings = [];
    const store = createDebtContractsStore(emBanco(filePath, { onWarning: w => warnings.push(w) }));
    assert.deepEqual(store.read().contas['credora-id'], record);
    assert.deepEqual(warnings, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extrato do contrato atual preserva os anteriores; número diferente é recusado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contratos-anteriores-'));
  try {
    const filePath = path.join(dir, 'contratos-divida.json');
    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1,
      contas: { 'credora-id': { ...CREDORA(), anteriores: [ANTERIOR()] } } }));
    const store = createDebtContractsStore(emBanco(filePath));
    const next = { ...CREDORA(), prestacoesEmAberto: ['2026-09-25'] };
    next.contrato.extratoEm = '2026-10-16';
    store.upsert('credora-id', next);
    assert.equal(store.read().contas['credora-id'].contrato.extratoEm, '2026-10-16');
    assert.deepEqual(store.read().contas['credora-id'].anteriores, [ANTERIOR()]);

    assert.throws(() => store.upsert('credora-id', ANTERIOR()),
      /CONTRATO-TESTE-CREDORA-ANTERIOR ≠ registrado CONTRATO-TESTE-CREDORA.*--anterior/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('upsertPrevious: grava e completa o contrato encerrado pelo número, só com o atual registrado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contratos-anteriores-'));
  try {
    const filePath = path.join(dir, 'contratos-divida.json');
    const store = createDebtContractsStore(emBanco(filePath));
    assert.throws(() => store.upsertPrevious('credora-id', ANTERIOR()), /sem contrato atual/);

    store.upsert('credora-id', CREDORA());
    store.upsertPrevious('credora-id', ANTERIOR());
    const again = ANTERIOR();
    again.contrato.extratoEm = '2026-10-05';
    again.prestacoes = [{ ...again.prestacoes[0], pagamento: '2026-05-22' }];
    store.upsertPrevious('credora-id', again);

    const record = store.read().contas['credora-id'];
    assert.equal(record.contrato.numero, 'CONTRATO-TESTE-CREDORA');
    assert.equal(record.anteriores?.length, 1);
    assert.equal(record.anteriores?.[0].contrato.extratoEm, '2026-10-05');
    assert.equal(record.anteriores?.[0].prestacoes.length, 3);
    assert.equal(record.anteriores?.[0].prestacoes[0].pagamento, '2026-05-22');
    assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');

    assert.throws(() => store.upsertPrevious('credora-id', CREDORA()), /é o contrato atual/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recusa campo desconhecido e desconto fora de folha/conta', () => {
  const extra = CREDORA();
  /** @type {any} */ (extra.contrato).cpf = '000';
  assert.ok(validateContract(extra).some(e => e.includes('cpf')));
  const desconto = CREDORA();
  desconto.contrato.desconto = 'boleto';
  assert.ok(validateContract(desconto).some(e => e.includes('desconto')));
});

test('encargos só existem com os juros conhecidos', () => {
  const [agosto] = CREDORA().prestacoes;
  assert.equal(installmentCharges(agosto), 2950000);
  const setembroBanco = BANCO().prestacoes.find(p => p.vencimento === '2026-09-01');
  assert.equal(installmentCharges(setembroBanco), null);
});

test('amortização: informada pelo extrato ou saldo anterior − saldo após, com sinal', () => {
  const [agosto] = CREDORA().prestacoes;
  assert.equal(installmentAmortization(agosto), -350000);
  const caixa = BANCO().prestacoes;
  assert.equal(installmentAmortization(caixa.find(p => p.vencimento === '2026-10-01')), 1100000);
  assert.equal(installmentAmortization(caixa.find(p => p.vencimento === '2026-09-01')), null);
});

test('decomposição deriva taxas do saldo anterior sem inventar base ausente', () => {
  const agosto = CREDORA().prestacoes.find(p => p.vencimento === '2026-08-25');
  const out = installmentCostBreakdown(agosto);
  assert.equal(out.correction, 900000);
  assert.ok(Math.abs(out.correctionRate - 900000 / 180000000) < 1e-12);
  assert.ok(Math.abs(out.interestRate - 1600000 / 180000000) < 1e-12);
  assert.ok(Math.abs(out.costRate - 2950000 / 180000000) < 1e-12);
  const semBase = installmentCostBreakdown({ ...agosto, saldoAnterior: 0 });
  assert.equal(semBase.correctionRate, null);
  assert.equal(semBase.interestRate, null);
  assert.equal(semBase.costRate, null);
});

test('saldo do extrato = saldo após a última prestação PAGA', () => {
  assert.deepEqual(lastPaidBalance(CREDORA()), { date: '2026-08-25', balance: 180350000 });
  assert.deepEqual(lastPaidBalance(BANCO()), { date: '2026-09-01', balance: 210000000 });
  const nada = CREDORA();
  nada.prestacoes = nada.prestacoes.map(p => ({ ...p, pagamento: null }));
  assert.equal(lastPaidBalance(nada), null);
});

test('custo efetivo anual exige três prestações pagas com encargos em 12 meses', () => {
  assert.equal(effectiveAnnualCost(CREDORA(), '2026-09-16'), null);

  const row = (vencimento, saldoAnterior) => ({
    vencimento, pagamento: vencimento, saldoAnterior, juros: saldoAnterior / 100, correcao: null,
    iof: null, seguro: null, taxas: null, mora: null, amortizacao: null, amortizacaoJuros: null,
    fgts: null, prestacao: saldoAnterior / 100 + 100000, saldoApos: saldoAnterior - 100000,
  });
  const doc = CREDORA();
  doc.prestacoes = [row('2025-08-25', 30000000), row('2026-06-25', 20000000),
    row('2026-07-25', 19900000), row('2026-08-25', 19800000)];
  // Três meses a 1% (o de 2025 fica fora da janela): (1,01)^12 − 1.
  assert.ok(Math.abs(effectiveAnnualCost(doc, '2026-09-16') - 0.12682503013196977) < 1e-12);
});

test('custo efetivo anual conta as prestações do contrato anterior dentro da janela', () => {
  // Atual sozinho: só agosto pago — sem as três exigidas.
  assert.equal(effectiveAnnualCost(CREDORA(), '2026-09-16'), null);
  // Com o anterior: mai, jun, jul (anterior) + ago (atual). Encargos ÷ saldo anterior:
  // 2.190.000/150.000.000, 2.070.000/149.790.000, 1.950.000/149.460.000, 2.950.000/180.000.000;
  // média 1,44638% a.m. → 18,806% a.a.
  const cost = effectiveAnnualCost({ ...CREDORA(), anteriores: [ANTERIOR()] }, '2026-09-16');
  assert.ok(cost !== null && Math.abs(cost - 0.1880607779375434) < 1e-12, String(cost));
});

test('accountInstallments: atual e anteriores, cada prestação com o número do seu contrato', () => {
  const list = accountInstallments({ ...CREDORA(), anteriores: [ANTERIOR()] });
  assert.deepEqual(list.map(x => [x.contract, x.current, x.installment.vencimento]), [
    ['CONTRATO-TESTE-CREDORA', true, '2026-08-25'],
    ['CONTRATO-TESTE-CREDORA', true, '2026-09-25'],
    ['CONTRATO-TESTE-CREDORA-ANTERIOR', false, '2026-05-25'],
    ['CONTRATO-TESTE-CREDORA-ANTERIOR', false, '2026-06-25'],
    ['CONTRATO-TESTE-CREDORA-ANTERIOR', false, '2026-07-25'],
  ]);
  assert.equal(accountInstallments(CREDORA()).length, 2);
});

test('merge: extrato novo completa a prestação sem apagar o que o anterior sabia', () => {
  const next = BANCO();
  next.contrato.prazoRemanescente = null;
  next.contrato.extratoEm = '2026-10-16';
  const outubro = next.prestacoes.at(-1);
  Object.assign(outubro, { pagamento: '2026-10-01', juros: null, amortizacao: null, saldoAnterior: null,
    saldoApos: null, fgts: 364000 });
  next.prestacoes = [outubro];

  const merged = mergeContract(BANCO(), next);
  assert.equal(merged.contrato.prazoRemanescente, 240);
  assert.equal(merged.contrato.extratoEm, '2026-10-16');
  const m = merged.prestacoes.find(p => p.vencimento === '2026-10-01');
  assert.equal(m.pagamento, '2026-10-01');
  assert.equal(m.juros, 1074800);
  assert.equal(m.fgts, 364000);
  assert.equal(merged.prestacoes.length, 13);
  assert.deepEqual(validateContract(merged), []);
});

test('store: grava no banco por ID de conta, relê, e legado corrompido vira vazio com aviso', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contratos-'));
  const filePath = path.join(dir, 'contratos-divida.json');
  const warnings = [];
  const store = createDebtContractsStore(emBanco(filePath, { onWarning: m => warnings.push(m) }));

  assert.deepEqual(store.read(), { schemaVersion: 1, contas: {} });
  store.upsert('credora-id', CREDORA());
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
  assert.equal(store.read().contas['credora-id'].contrato.numero, 'CONTRATO-TESTE-CREDORA');

  assert.throws(() => store.upsert('x', { ...CREDORA(), prestacoes: 'nada' }), /prestacoes/);

  esvaziar(filePath);
  fs.writeFileSync(filePath, '{"schemaVersion":1,"contas":{"a":{"contrato":{}}}}');
  assert.deepEqual(store.read(), { schemaVersion: 1, contas: {} });
  assert.equal(warnings.length, 1);
});

// ─── Lançamento no razão (scripts/divida-extrato.js) ─────────────────────────
// Cenário sintético: o saldo do razão diverge do saldo informado pelo extrato.

test('planLedgerAdjustment: lança a diferença na data da última prestação paga, com sinal', () => {
  assert.deepEqual(planLedgerAdjustment(CREDORA(), { ledgerAtDate: -180000000, entriesAfter: 0 }), {
    action: 'post', date: '2026-08-25', amount: -350000, target: -180350000,
    notes: 'Saldo do extrato de 16/09/2026 (prestação de 08/2026)',
  });
  assert.equal(planLedgerAdjustment(BANCO(), { ledgerAtDate: -211291752, entriesAfter: 0 }).amount, 1291752);
});

test('planLedgerAdjustment: razão já igual ao extrato não lança nada', () => {
  assert.deepEqual(planLedgerAdjustment(CREDORA(), { ledgerAtDate: -180350000, entriesAfter: 0 }),
    { action: 'none', date: '2026-08-25', amount: 0, target: -180350000, notes: null });
});

test('planLedgerAdjustment: lançamento depois da data recusa (ajuste no passado mentiria sobre o presente)', () => {
  assert.equal(planLedgerAdjustment(CREDORA(), { ledgerAtDate: -180000000, entriesAfter: 1 }).action, 'blocked');
});

test('planLedgerAdjustment: extrato sem prestação paga com saldo não tem alvo', () => {
  const doc = CREDORA();
  doc.prestacoes = doc.prestacoes.map(p => ({ ...p, pagamento: null }));
  assert.equal(planLedgerAdjustment(doc, { ledgerAtDate: 0, entriesAfter: 0 }).action, 'no-target');
});

// ─── Entrada do script ────────────────────────────────────────────────────────

const { spawnSync } = require('node:child_process');
const { emBanco, esvaziar, documentoEm } = require('./_documentos.js');
const SCRIPT = path.join(__dirname, '..', 'scripts', 'divida-extrato.js');
const runScript = (args, input) => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });

test('divida-extrato: --json=- lê o extrato da entrada padrão', () => {
  const r = runScript(['--conta=Conta Inexistente', '--json=-'], JSON.stringify(CREDORA()));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"Conta Inexistente" não está em contas\[\]/);
});

test('divida-extrato: extrato inválido pela entrada padrão falha antes de procurar a conta', () => {
  const r = runScript(['--conta=Conta Inexistente', '--json=-'], JSON.stringify({ ...CREDORA(), prestacoes: 'nada' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /extrato inválido/);
  assert.match(runScript(['--conta=X', '--json=-'], 'não é json').stderr, /não consegui ler a entrada padrão/);
});

/** Roda o script contra um cache próprio: parameters.json com a conta e, se dado, o store.
 * @param {string[]} args @param {any} input @param {any} [record] */
function runWithStore(args, input, record) {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-extrato-teste-'));
  try {
    // Razão do dry-run: o SQLite do daemon, aqui com o saldo do extrato já lançado.
    const dbPath = path.join(cacheDir, 'db.sqlite');
    const Database = require('better-sqlite3');
    const db = new Database(dbPath);
    db.exec('CREATE TABLE transactions (acct TEXT, date INTEGER, amount INTEGER, tombstone INTEGER, isParent INTEGER)');
    db.prepare('INSERT INTO transactions VALUES (?, ?, ?, 0, 0)').run('conta-id', 20260825, -180350000);
    db.close();
    const { baseParameters } = require('./_setup');
    fs.writeFileSync(path.join(cacheDir, 'parameters.json'), JSON.stringify({
      ...baseParameters(),
      contas: [{ id: 'conta-id', rotulo: 'Empréstimo', papel: 'emprestimo' }],
    }));
    const storePath = path.join(cacheDir, 'contratos-divida.json');
    if (record) fs.writeFileSync(storePath, JSON.stringify({ schemaVersion: 1, contas: { 'conta-id': record } }));
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, ACTUALPLUS_CACHE_DIR: cacheDir, AB_DIRECT_DB_PATH: dbPath };
    delete env.AB_DATA_DIR;
    const r = spawnSync(process.execPath, [SCRIPT, '--conta=Empréstimo', '--json=-', ...args],
      { input: JSON.stringify(input), encoding: 'utf8', env });
    const stored = documentoEm(cacheDir, 'contratos-divida')?.contas['conta-id'] ?? null;
    return { ...r, stored };
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

test('divida-extrato: --apply recusa extrato que não fecha com o anterior antes de tocar no razão', () => {
  const incoming = BANCO();
  Object.assign(incoming.prestacoes.at(-1), {
    pagamento: '2026-10-01', saldoAnterior: null, juros: null, amortizacao: null, saldoApos: 208800000,
  });
  const r = runWithStore(['--apply'], incoming, BANCO());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /extrato não fecha com o anterior/);
  assert.doesNotMatch(r.stdout, /conectando ao servidor/);
});

test('divida-extrato: extrato do contrato atual com anteriores registrados passa no dry-run', () => {
  const r = runWithStore([], CREDORA(), { ...CREDORA(), anteriores: [ANTERIOR()] });
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /Prestações : 2 registradas/);
  assert.match(r.stdout, /Anteriores : CONTRATO-TESTE-CREDORA-ANTERIOR \(3 prestações\)/);
  assert.match(r.stdout, /Lançamento : nenhum, o razão já bate com o extrato/);
});

test('divida-extrato: --anterior grava o contrato encerrado sem abrir o SDK nem lançar no razão', () => {
  const dry = runWithStore(['--anterior'], ANTERIOR(), CREDORA());
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /CONTRATO ANTERIOR/);
  assert.match(dry.stdout, /Razão      : não muda/);
  assert.equal(dry.stored.anteriores, undefined, 'dry-run gravou');

  const r = runWithStore(['--anterior', '--apply'], ANTERIOR(), CREDORA());
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /conectando ao servidor/);
  assert.deepEqual(r.stored.anteriores, [ANTERIOR()]);
  assert.deepEqual(r.stored.prestacoes, CREDORA().prestacoes);

  const atual = runWithStore(['--anterior', '--apply'], CREDORA(), CREDORA());
  assert.equal(atual.status, 1);
  assert.match(atual.stderr, /é o contrato atual da conta/);
  const vazio = runWithStore(['--anterior', '--apply'], ANTERIOR());
  assert.equal(vazio.status, 1);
  assert.match(vazio.stderr, /sem contrato atual registrado/);
});

test('divida-extrato: --anterior aceita contrato encerrado com saldo ausente na última paga e prestação não paga', () => {
  const incoming = ANTERIOR();
  incoming.prestacoes[1].saldoApos = null;
  incoming.prestacoes[2].pagamento = null;
  const current = CREDORA();
  const dry = runWithStore(['--anterior'], incoming, current);
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(dry.stored, current);

  const applied = runWithStore(['--anterior', '--apply'], incoming, current);
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(applied.stored, { ...current, anteriores: [incoming] });
});

test('divida-extrato: --apply sem AB_DATA_DIR cria pasta própria e apaga no fim, mesmo com erro', t => {
  // TMPDIR próprio: `os.tmpdir()` é compartilhado por todos os processos da
  // rodada, e outro teste que rode o script em paralelo criava
  // `divida-extrato-*` entre as duas leituras — a suíte acusava uma pasta
  // alheia que nunca foi deste teste.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'contratos-divida-tmp-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const env = { ...process.env, TMPDIR: tmp };
  Reflect.deleteProperty(env, 'AB_DATA_DIR');
  const r = spawnSync(process.execPath, [SCRIPT, '--conta=Conta Inexistente', '--json=-', '--apply'],
    { input: JSON.stringify(CREDORA()), encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /não está em contas\[\]/);
  assert.deepEqual(fs.readdirSync(tmp), []);
});

const FGTS_LIQUIDO = () => {
  const doc = BANCO();
  for (const p of doc.prestacoes) if (p.fgts !== null) p.prestacao -= p.fgts;
  return doc;
};

test('extrato do banco com prestação líquida do FGTS é recusado; com encargo total é aceito', () => {
  const errors = validateStatement(FGTS_LIQUIDO());
  assert.ok(errors.some(e => e.includes('prestação deve ser o encargo total, antes da dedução do FGTS')));
  assert.ok(errors[0].includes('prestação 2025-10-01'));
  assert.deepEqual(validateStatement(BANCO()), []);
  assert.deepEqual(validateStatement(CREDORA()), []);
});

test('extrato do banco: seguro ou taxas nulos exigem só prestação ≥ amortização+juros; todos conhecidos, igualdade', () => {
  const doc = BANCO();
  doc.prestacoes[0].seguro = null;
  assert.deepEqual(validateStatement(doc), [], 'seguro não detalhado');
  doc.prestacoes[0].prestacao = doc.prestacoes[0].amortizacaoJuros - 2;
  assert.deepEqual(validateStatement(doc), [], 'tolerância de 2 centavos');
  doc.prestacoes[0].prestacao -= 1;
  assert.equal(validateStatement(doc).length, 1, 'abaixo de amortização+juros');

  const taxas = BANCO();
  taxas.prestacoes[0].taxas = null;
  assert.deepEqual(validateStatement(taxas), []);

  const conhecidos = BANCO();
  conhecidos.prestacoes[0].prestacao += 100;
  assert.equal(validateStatement(conhecidos).length, 1, 'todos conhecidos: igualdade');
});

test('extrato do banco: prestação líquida do FGTS com seguro nulo continua recusada', () => {
  const doc = FGTS_LIQUIDO();
  for (const p of doc.prestacoes) p.seguro = null;
  const errors = validateStatement(doc);
  assert.ok(errors.length > 0 && errors[0].includes('antes da dedução do FGTS'), errors.join('\n'));
});

test('encargo total do banco: mora fica fora e a tolerância é de 2 centavos', () => {
  const doc = BANCO();
  assert.ok(doc.prestacoes.some(p => p.mora !== null));
  assert.deepEqual(validateStatement(doc), []);
  doc.prestacoes[0].prestacao += 2;
  assert.deepEqual(validateStatement(doc), []);
  doc.prestacoes[0].prestacao += 1;
  assert.equal(validateStatement(doc).length, 1);
});

test('store gravado com prestação líquida do FGTS continua sendo lido e o validador de leitura não muda', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contratos-fgts-liquido-'));
  try {
    const filePath = path.join(dir, 'contratos-divida.json');
    const antigo = FGTS_LIQUIDO();
    assert.deepEqual(validateContract(antigo), []);
    assert.deepEqual(validateAccountRecord(antigo), []);
    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, contas: { 'banco-id': antigo } }));
    const warnings = [];
    const store = createDebtContractsStore(emBanco(filePath, { onWarning: w => warnings.push(w) }));
    assert.deepEqual(Object.keys(store.read().contas), ['banco-id']);
    assert.deepEqual(warnings, []);
    assert.throws(() => store.upsert('banco-id', FGTS_LIQUIDO()), /encargo total/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('memória do custo anual usa a mesma janela e ignora parcelas sem saldo, sem juros ou não pagas', () => {
  const { annualCostDetails } = require('../actual/contratos-divida.js');
  const doc = CREDORA();
  const row = (vencimento, extra = {}) => ({ ...doc.prestacoes[0], vencimento,
    pagamento: vencimento, saldoAnterior: 10000000, juros: 100000,
    correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0, ...extra });
  doc.prestacoes = [row('2026-06-01'), row('2026-07-01'), row('2026-08-01'),
    row('2026-09-01', { saldoAnterior: null }), row('2026-05-01', { juros: null }),
    row('2026-10-01', { pagamento: null }), row('2025-01-01')];
  const detail = annualCostDetails(doc, '2026-10-04');
  assert.equal(detail.count, 3);
  assert.equal(detail.firstDate, '2026-06-01');
  assert.equal(detail.lastDate, '2026-08-01');
  assert.equal(detail.monthlyRate, 0.01);
  assert.ok(Math.abs(detail.annualRate - 0.12682503013196977) < 1e-12);
  assert.equal(detail.annualRate, effectiveAnnualCost(doc, '2026-10-04'));
  assert.equal(annualCostDetails(CREDORA(), '2026-09-16'), null);
});

/** Gerador determinístico (LCG) para variar os extratos antigos. */
function seeded(seed) {
  let state = seed;
  return n => { state = (state * 48271) % 2147483647; return state % n; };
}

const DUES = ['2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01'];
const AMOUNTS = ['saldoAnterior', 'juros', 'amortizacao', 'amortizacaoJuros', 'saldoApos'];

/** Cadeia de prestações que fecha; `delta` muda o cobrado e os saldos das projeções. */
function chainRows(rand, paid, delta) {
  let balance = 100_000_000;
  return DUES.map((vencimento, i) => {
    const [juros, amortizacao] = delta && i >= paid
      ? [500_000 + delta.charge(), 700_000 + delta.charge()] : [500_000, 700_000];
    const saldoAnterior = balance + (delta && i >= paid ? delta.balance() : 0);
    balance -= 700_000;
    return { vencimento, pagamento: i < paid ? vencimento : null, saldoAnterior, juros,
      amortizacao, amortizacaoJuros: juros + amortizacao, prestacao: juros + amortizacao,
      saldoApos: saldoAnterior - amortizacao, correcao: null, iof: null, seguro: null,
      taxas: null, mora: null, fgts: null };
  });
}

/** Esvazia campos ao acaso. */
function blank(rand, rows) {
  for (const p of rows) for (const key of AMOUNTS) if (rand(3) === 0) p[key] = null;
  return rows;
}

test('merge de extrato antigo nunca recusa pela projeção nem altera campo gravado', () => {
  const rand = seeded(20260916);
  const contrato = over => ({ ...BANCO().contrato, ...over });
  const seen = { cases: 0, discarded: 0, filled: 0 };
  for (let n = 0; n < 6000; n++) {
    const storedRows = blank(rand, chainRows(rand, 1 + rand(5), null))
      .filter(() => rand(6) !== 0);
    const delta = { charge: () => [0, 0, 1, 50, -50][rand(5)],
      balance: () => [0, 0, 0, 5000][rand(4)] };
    const oldRows = blank(rand, chainRows(rand, rand(3), delta));
    const stored = { contrato: contrato({}), prestacoes: storedRows };
    const older = { contrato: contrato({ extratoEm: '2026-05-16' }), prestacoes: oldRows };
    if (validateContract(stored).length || validateContract(older).length) continue;
    seen.cases++;

    const merged = mergeContract(stored, older);
    const context = JSON.stringify({ stored, older });
    assert.deepEqual(validateContract(merged), [], context);
    assert.deepEqual(merged.contrato, stored.contrato);
    for (const before of stored.prestacoes) {
      const after = merged.prestacoes.find(p => p.vencimento === before.vencimento);
      for (const [key, value] of Object.entries(before)) {
        if (value !== null) assert.equal(after[key], value, `${key} ${context}`);
      }
    }
    seen.discarded += discardedProjections(stored, older).length;
    seen.filled += merged.prestacoes.filter((p, i) => p.juros !== null
      && stored.prestacoes[i]?.juros === null).length;
  }
  assert.ok(seen.cases > 300 && seen.discarded > 100 && seen.filled > 100, JSON.stringify(seen));
});
