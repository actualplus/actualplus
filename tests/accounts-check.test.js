'use strict';
require('./_setup');

/**
 * Integridade entre AB_ACCOUNTS e o orçamento.
 *
 * O caso que originou o módulo (12/08/2026): a conta "Economias" foi renomeada
 * para "Reserva" dentro do Actual. `AB_ACCOUNTS` casa por id e continuou
 * sincronizando normalmente, mas TODA busca por nome passou a devolver
 * `undefined` — e nenhuma delas trata isso como erro:
 *
 *   - `_buildMonthlySpendingReport` zerou o fluxo da reserva, e o cabeçalho de
 *     Relatórios anunciou "resgatou R$ 600,00" no lugar de R$ 1.000,00,
 *     escondendo os R$ 389,93 que saíram da conta;
 *   - `computeReserveHealth` devolveu null e o pilar Reserva do Big-4 ficou sem
 *     veredito.
 *
 * O `warn` do computeReserveHealth foi o ÚNICO sinal, e num log que ninguém lê
 * de hora em hora. Estes testes travam o detector.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { checkAccountConfig, describeAccountConfig } = require('../actual/accounts-check.js');

/** Banco mínimo com o schema que a checagem consulta. */
function bancoCom(contas) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0)');
  const ins = db.prepare('INSERT INTO accounts (id, name, tombstone) VALUES (?, ?, ?)');
  for (const c of contas) ins.run(c.id, c.name, c.tombstone ?? 0);
  return db;
}

/** Chama a checagem com um `ab` injetado, sem tocar no .env real. */
function checar(contasNoBanco, ab) {
  const db = bancoCom(contasNoBanco);
  try {
    return checkAccountConfig(db, ab);
  } finally {
    db.close();
  }
}

test('config íntegra não acusa nada', () => {
  const r = checar(
    [{ id: 'a1', name: 'Conta C' }, { id: 'a2', name: 'Reserva' }],
    { accounts: [{ id: 'a1', name: 'Conta C' }, { id: 'a2', name: 'Reserva' }],
      savingsAccountName: 'Reserva', investmentAccountName: null },
  );
  assert.equal(r.ok, true);
  assert.equal(r.fingerprint, null);
  assert.deepEqual(describeAccountConfig(r), []);
});

test('conta renomeada no orçamento é detectada pelo id, não pelo nome', () => {
  // O fixture sintético: id estável, rótulo velho no .env, nome novo no orçamento.
  const r = checar(
    [{ id: '170fef69', name: 'Reserva' }],
    { accounts: [{ id: '170fef69', name: 'Economias' }],
      savingsAccountName: 'Economias', investmentAccountName: null },
  );

  assert.equal(r.ok, false);
  assert.deepEqual(r.renamed, [{ id: '170fef69', label: 'Economias', actual: 'Reserva' }]);
  assert.deepEqual(r.missing, []);
  // A mesma renomeação quebra as DUAS coisas, e o alerta precisa dizer as duas:
  // o rótulo do AB_ACCOUNTS (chave do histórico de saldos) e a var que resolve
  // a conta por nome (fluxo da reserva).
  assert.deepEqual(r.unresolved, [{ varName: 'SAVINGS_ACCOUNT_NAME', name: 'Economias' }]);

  const texto = describeAccountConfig(r).join('\n');
  assert.match(texto, /"Economias".*chama-se "Reserva"/);
  assert.match(texto, /SAVINGS_ACCOUNT_NAME="Economias".*ZERADO/s);
});

test('conta apagada do orçamento é reportada como missing, não como renomeada', () => {
  const r = checar(
    [{ id: 'a1', name: 'Conta C' }],
    { accounts: [{ id: 'a1', name: 'Conta C' }, { id: 'sumiu', name: 'Conta Velha' }],
      savingsAccountName: null, investmentAccountName: null },
  );
  assert.deepEqual(r.missing, [{ id: 'sumiu', label: 'Conta Velha' }]);
  assert.deepEqual(r.renamed, []);
  assert.match(describeAccountConfig(r).join('\n'), /não existe mais no orçamento/);
});

test('conta com tombstone conta como apagada', () => {
  // tombstone=1 é o soft-delete do Actual: a linha continua na tabela, e uma
  // checagem que só fizesse SELECT por id a daria como viva.
  const r = checar(
    [{ id: 'a1', name: 'Arquivada', tombstone: 1 }],
    { accounts: [{ id: 'a1', name: 'Arquivada' }],
      savingsAccountName: null, investmentAccountName: null },
  );
  assert.deepEqual(r.missing, [{ id: 'a1', label: 'Arquivada' }]);
});

test('INVESTMENT_ACCOUNT_NAME sem conta correspondente também é acusado', () => {
  const r = checar(
    [{ id: 'a1', name: 'Investimentos BR' }],
    { accounts: [{ id: 'a1', name: 'Investimentos BR' }],
      savingsAccountName: null, investmentAccountName: 'Investimentos' },
  );
  assert.deepEqual(r.unresolved, [{ varName: 'INVESTMENT_ACCOUNT_NAME', name: 'Investimentos' }]);
});

test('o fingerprint ignora a ordem do AB_ACCOUNTS e muda quando o problema muda', () => {
  // O gate compara strings. A ordem natural do fingerprint é a de AB_ACCOUNTS,
  // e reordenar aquela lista no .env é edição inócua — sem o sort ela geraria
  // um alerta idêntico ao anterior. Alerta repetido é alerta que se deixa de
  // ler, e este avisa que um número na tela está errado.
  const contas = [{ id: 'a1', name: 'X' }, { id: 'a2', name: 'Y' }];
  const base = { savingsAccountName: null, investmentAccountName: null };

  const direto = checar(contas,
    { ...base, accounts: [{ id: 'a1', name: 'Um' }, { id: 'a2', name: 'Dois' }] });
  const invertido = checar(contas,
    { ...base, accounts: [{ id: 'a2', name: 'Dois' }, { id: 'a1', name: 'Um' }] });
  assert.equal(direto.fingerprint, invertido.fingerprint,
    'reordenar AB_ACCOUNTS não é um problema novo');

  const outro = checar([{ id: 'a1', name: 'Z' }, { id: 'a2', name: 'Y' }],
    { ...base, accounts: [{ id: 'a1', name: 'Um' }, { id: 'a2', name: 'Dois' }] });
  assert.notEqual(direto.fingerprint, outro.fingerprint,
    'renomear outra conta precisa re-alertar');
});

test('banco ilegível devolve available:false em vez de derrubar o tick', () => {
  // Higiene não pode custar o sync: sem isto, um erro de leitura aqui trocaria
  // um número errado por nenhum número.
  const r = checkAccountConfig(/** @type {any} */ ({
    prepare() { throw new Error('SQLITE_CANTOPEN'); },
  }), { accounts: [], savingsAccountName: null, investmentAccountName: null });
  assert.equal(r.available, false);
  assert.equal(r.ok, true, 'indisponível não é divergente — não deve alertar');
  assert.equal(r.fingerprint, null);
});
