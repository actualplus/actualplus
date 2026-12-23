'use strict';
// Caracterização de `scripts/divida-extrato.js`: a saída do dry-run e do --apply é a
// mesma de antes de a lógica ir para `actual/divida-extrato.js`. O SDK é trocado por uma
// conta em memória (`_divida-extrato-sdk-stub.js`); nada abre servidor.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { baseParameters } = require('./_setup');
const { documentoEm } = require('./_documentos.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'divida-extrato.js');
const STUB = path.join(__dirname, '_divida-extrato-sdk-stub.js');
const CREDORA = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'contratos', 'credora-exemplo.json'), 'utf8'));

/** @param {string[]} args @param {Record<string, string>} extraEnv @param {boolean} [stub] */
function run(args, extraEnv, stub = false, sqliteLedger = -180000000) {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-extrato-script-'));
  try {
    const dbPath = path.join(cacheDir, 'db.sqlite');
    const Database = require('better-sqlite3');
    const db = new Database(dbPath);
    db.exec('CREATE TABLE transactions (acct TEXT, date INTEGER, amount INTEGER, tombstone INTEGER, isParent INTEGER)');
    db.prepare('INSERT INTO transactions VALUES (?, ?, ?, 0, 0)').run('conta-id', 20260825, sqliteLedger);
    db.close();
    fs.writeFileSync(path.join(cacheDir, 'parameters.json'), JSON.stringify({
      ...baseParameters(), contas: [{ id: 'conta-id', rotulo: 'Empréstimo', papel: 'emprestimo' }],
    }));
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, ACTUALPLUS_CACHE_DIR: cacheDir, AB_DIRECT_DB_PATH: dbPath, ...extraEnv };
    delete env.AB_DATA_DIR;
    const r = spawnSync(process.execPath,
      [...(stub ? ['--require', STUB] : []), SCRIPT, '--conta=Empréstimo', '--json=-', ...args],
      { input: JSON.stringify(CREDORA()), encoding: 'utf8', env });
    const stored = documentoEm(cacheDir, 'contratos-divida') !== null;
    return { status: r.status, stdout: r.stdout.replaceAll(cacheDir, '<cache>'), stderr: r.stderr, stored };
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

const HEADER = [
  '  Conta      : Empréstimo (conta-id)',
  '  Contrato   : Credora Exemplo CONTRATO-TESTE-CREDORA · percentual-fixo · INPC · descontado do salário · extrato de 2026-09-16',
  '  Prestações : 2 registradas (1 pagas)',
  '  Alvo       : -R$ 1.803.500,00 em 2026-08-25',
];
const POST_LINE = '  Lançamento : -R$ 3.500,00 em 2026-08-25 — "Saldo do extrato de 16/09/2026 (prestação de 08/2026)"';

test('divida-extrato: dry-run imprime o mesmo resumo de sempre e não grava', () => {
  const r = run([], {});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, ['', '  DRY-RUN (nada será gravado) · razão lido do SQLite do daemon', '', ...HEADER,
    '  Razão      : -R$ 1.800.000,00 até 2026-08-25', POST_LINE, '',
    '  Acrescente --apply (com AB_DATA_DIR próprio) para gravar.', '', ''].join('\n'));
  assert.equal(r.stored, false);
});

test('divida-extrato: --apply lança, sincroniza, confere e só então grava o contrato', () => {
  const r = run(['--apply'], { DIVIDA_STUB_LEDGER: '-180000000' }, true);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, ['', '  APLICAR · razão lido do SDK', '', ...HEADER,
    '  Razão      : -R$ 1.800.000,00 até 2026-08-25', POST_LINE, '',
    '  ✅ lançado e sincronizado; razão em -R$ 1.803.500,00',
    '  ✅ contrato gravado no banco do Actual+', '', ''].join('\n'));
  assert.equal(r.stored, true);
});

test('divida-extrato: --apply com razão que não confere após o sync NÃO grava o contrato', () => {
  const r = run(['--apply'], { DIVIDA_STUB_LEDGER: '-180000000', DIVIDA_STUB_DROP: '1' }, true);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, '\n  ❌ razão ficou em -R$ 1.800.000,00, esperado -R$ 1.803.500,00 — contrato NÃO gravado\n\n');
  assert.equal(r.stored, false);
});

test('divida-extrato: --apply com o razão já igual ao extrato só grava o contrato', () => {
  const r = run(['--apply'], { DIVIDA_STUB_LEDGER: '-180350000' }, true);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, ['', '  APLICAR · razão lido do SDK', '', ...HEADER,
    '  Razão      : -R$ 1.803.500,00 até 2026-08-25', '  Lançamento : nenhum, o razão já bate com o extrato',
    '  ✅ contrato gravado no banco do Actual+', '', ''].join('\n'));
  assert.equal(r.stored, true);
});

test('divida-extrato: --apply recusa AB_DATA_DIR igual à pasta do daemon', () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-extrato-script-'));
  try {
    fs.writeFileSync(path.join(cacheDir, 'parameters.json'), JSON.stringify({
      ...baseParameters(), contas: [{ id: 'conta-id', rotulo: 'Empréstimo', papel: 'emprestimo' }],
    }));
    const env = { ...process.env, ACTUALPLUS_CACHE_DIR: cacheDir, AB_DATA_DIR: path.join(cacheDir, 'actual-budget') };
    const r = spawnSync(process.execPath, ['--require', STUB, SCRIPT, '--conta=Empréstimo', '--json=-', '--apply'],
      { input: JSON.stringify(CREDORA()), encoding: 'utf8', env });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /AB_DATA_DIR aponta para a pasta do daemon/);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
