'use strict';
// @ts-check
// Integração com o motor REAL do Actual: prova que a importação devolve ids em
// string (formato do SDK fixado) e que o evento do razão registra a fusão ou a
// criação com o id e o "depois" relidos do banco do orçamento.
require('./_setup');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const api = require('@actual-app/api');
const { openDatabase } = require('../lib/db.js');
const { createEventosRazaoStore } = require('../actual/eventos-razao-store.js');
const { instrumentarApi } = require('../actual/eventos-razao.js');

const ORCAMENTO = 'orcamento-integracao-importacao';

let dir;
let engine;
let accountId;
let dbPath;
let auditDb;
let store;

/** Procura o banco local do orçamento recém-criado dentro do dataDir. */
function bancoDoOrcamento(raiz) {
  const encontrados = [];
  const visitar = d => {
    for (const entrada of fs.readdirSync(d, { withFileTypes: true })) {
      const caminho = path.join(d, entrada.name);
      if (entrada.isDirectory()) visitar(caminho);
      else if (entrada.name === 'db.sqlite') encontrados.push(caminho);
    }
  };
  visitar(raiz);
  assert.equal(encontrados.length, 1, 'um único banco de orçamento no diretório');
  return encontrados[0];
}

/** Leitura síncrona do lançamento, no mesmo formato do produtor real. */
function lerLancamento(id) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare(`SELECT id, acct, date, amount, category, description AS payee,
      notes, cleared, financial_id AS imported_id, imported_description AS imported_payee,
      transferred_id AS transfer_id, schedule, isParent AS is_parent, isChild AS is_child,
      parent_id, starting_balance_flag, reconciled, tombstone
      FROM transactions WHERE id = ?`).get(id) ?? null;
  } finally {
    db.close();
  }
}

const importacaoBancaria = (over = {}) => ({
  date: '2026-09-12',
  amount: -123456,
  imported_id: 'integracao:1',
  imported_payee: 'PADARIA DO BAIRRO',
  payee_name: 'Padaria do Bairro',
  cleared: true,
  ...over,
});

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventos-razao-integracao-'));
  engine = await api.init({ dataDir: dir });
  await engine.send('create-budget', { budgetName: 'Integração sintética', avoidUpload: true });
  accountId = await api.createAccount({ name: 'Conta integração' });
  // Captura manual (sem imported_id), no mesmo valor e perto da data do banco:
  // a importação funde nela em vez de criar outra linha.
  await api.addTransactions(accountId, [{
    date: '2026-09-10', amount: -123456, cleared: false,
    payee_name: 'Padaria do Bairro', notes: 'Wallet',
  }]);

  dbPath = bancoDoOrcamento(dir);
  auditDb = openDatabase(path.join(dir, 'auditoria.sqlite'));
  store = createEventosRazaoStore({ db: auditDb });
  instrumentarApi(api, { orcamento: ORCAMENTO, store, lerAntes: lerLancamento });
});

after(() => {
  try { auditDb?.close(); } catch { /* banco de teste */ }
  try { engine?.send('close-budget'); } catch { /* motor de teste */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* diretório temporário */ }
});

test('importTransactions real funde pela string e registra update; reimportar não altera', async () => {
  const resultado = await api.importTransactions(accountId, [importacaoBancaria()]);

  assert.deepEqual(resultado.errors, []);
  assert.equal(resultado.updated.length, 1);
  assert.equal(typeof resultado.updated[0], 'string', 'o SDK 26.12 devolve ids, não objetos');

  let eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 1);
  assert.equal(eventos[0].operacao, 'update');
  assert.equal(eventos[0].entidadeId, resultado.updated[0]);
  assert.equal(eventos[0].antesDesconhecido, true);
  assert.equal(eventos[0].estado, 'committed');
  assert.equal(eventos[0].depois.amount, -123456);
  assert.equal(eventos[0].depois.imported_id, 'integracao:1');

  const repetida = await api.importTransactions(accountId, [importacaoBancaria()]);
  assert.deepEqual(repetida.added, []);
  assert.deepEqual(repetida.updated, [], 'reimportação inalterada não muta o razão');
  eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(eventos.length, 1, 'reimportar não fabrica alteração confirmada');
});

test('importTransactions real de lançamento novo registra create com o id gerado', async () => {
  const resultado = await api.importTransactions(accountId, [importacaoBancaria({
    date: '2026-10-05', amount: -5000, imported_id: 'integracao:2',
  })]);

  assert.deepEqual(resultado.errors, []);
  assert.equal(resultado.added.length, 1);
  assert.equal(typeof resultado.added[0], 'string');

  const eventos = store.listar({ orcamento: ORCAMENTO }).eventos;
  const criado = eventos.find(evento => evento.operacao === 'create');
  assert.ok(criado, 'a criação aparece como create, não como import genérico');
  assert.equal(criado.entidadeId, resultado.added[0]);
  assert.equal(criado.estado, 'committed');
  assert.equal(criado.depois.imported_id, 'integracao:2');
});
