'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { dbFor } = require('./_documentos');

/** A checagem de "já importada" consulta o SQLite do orçamento direto: é ela
 * que impede a captura atrasada de duplicar uma compra que o banco já trouxe.
 * O banco usa o schema REAL do Actual, onde o vínculo da importação mora na
 * coluna física `financial_id` (`imported_id` é só alias da view/SDK). */
function bancoCom(transacoes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-banco-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  const inserir = db.prepare('INSERT INTO transactions (id, acct, amount, date, financial_id, tombstone, isParent, isChild, parent_id) VALUES (?,?,?,?,?,?,?,?,?)');
  for (const t of transacoes) {
    inserir.run(t.id, t.acct || 'acc-1', t.amount, t.date, t.financial_id ?? null, t.tombstone || 0,
      t.isParent || 0, t.isChild || 0, t.parent_id ?? null);
  }
  db.close();
  return { dir, dbPath };
}

function comBanco(transacoes, fn) {
  const { dir, dbPath } = bancoCom(transacoes);
  const config = require('../config/config.js');
  const anterior = config.actualBudget.directDbPath;
  const db = require('../actual/db.js');
  config.actualBudget.directDbPath = dbPath;
  db.invalidateBudgetDbPathCache();
  try { return fn(db); }
  finally {
    config.actualBudget.directDbPath = anterior;
    db.invalidateBudgetDbPathCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('compra capturada encontra a importação bancária de mesmo valor em ±7 dias', () => {
  const { jaImportadaNoBanco } = require('../daemon/captura.js');
  comBanco([
    { id: 'banco-exato', amount: -1234, date: 20260919, financial_id: 'pluggy-1' },
    { id: 'manual', amount: -1234, date: 20260919 },
    { id: 'outro-valor', amount: -9999, date: 20260920, financial_id: 'pluggy-2' },
    { id: 'fora-janela', amount: -1234, date: 20261130, financial_id: 'pluggy-3' },
    { id: 'outra-conta', acct: 'acc-2', amount: -1234, date: 20260919, financial_id: 'pluggy-4' },
    { id: 'apagada', amount: -1234, date: 20260919, financial_id: 'pluggy-5', tombstone: 1 },
  ], () => {
    assert.equal(jaImportadaNoBanco('acc-1', -1234, '2026-09-19'), 'banco-exato');
    assert.equal(jaImportadaNoBanco('acc-1', -1234, '2026-09-25'), 'banco-exato', 'sete dias ainda casam');
    assert.equal(jaImportadaNoBanco('acc-1', -1234, '2026-09-27'), null, 'oito dias não');
    assert.equal(jaImportadaNoBanco('acc-1', -1235, '2026-09-19'), null);
    assert.equal(jaImportadaNoBanco('acc-2', -1234, '2026-09-19'), 'outra-conta');
  });
});

test('pai de transação dividida conta como importação; os filhos não casam pelo valor parcial', () => {
  const { jaImportadaNoBanco } = require('../daemon/captura.js');
  comBanco([
    { id: 'pai-dividido', amount: -10000, date: 20260919, financial_id: 'pluggy-split', isParent: 1 },
    { id: 'filho-a', amount: -7000, date: 20260919, financial_id: 'pluggy-split', isChild: 1, parent_id: 'pai-dividido' },
    { id: 'filho-b', amount: -3000, date: 20260919, financial_id: 'pluggy-split', isChild: 1, parent_id: 'pai-dividido' },
  ], () => {
    assert.equal(jaImportadaNoBanco('acc-1', -10000, '2026-09-19'), 'pai-dividido',
      'o total mora no pai dividido, que tem o vínculo da importação');
    assert.equal(jaImportadaNoBanco('acc-1', -7000, '2026-09-19'), null,
      'o filho não pode casar uma captura pelo valor parcial');
    assert.equal(jaImportadaNoBanco('acc-1', -10000, '2026-09-19', new Set(['pai-dividido'])), null,
      'o pai reservado por outra compra não casa de novo');
  });
});

test('transação já reivindicada por outra compra não casa de novo', () => {
  const { jaImportadaNoBanco } = require('../daemon/captura.js');
  comBanco([
    { id: 'banco-a', amount: -1234, date: 20260919, financial_id: 'pluggy-1' },
  ], () => {
    assert.equal(jaImportadaNoBanco('acc-1', -1234, '2026-09-20', new Set()), 'banco-a');
    assert.equal(jaImportadaNoBanco('acc-1', -1234, '2026-09-20', new Set(['banco-a'])), null);
  });
});

test('várias candidatas: vence a mais próxima da data; empate é ambíguo', () => {
  const { jaImportadaNoBanco, AMBIGUA } = require('../daemon/captura.js');
  comBanco([
    { id: 'longe', amount: -1234, date: 20260915, financial_id: 'pluggy-1' },
    { id: 'perto', amount: -1234, date: 20260919, financial_id: 'pluggy-2' },
    { id: 'empate-a', amount: -500, date: 20260918, financial_id: 'pluggy-3' },
    { id: 'empate-b', amount: -500, date: 20260920, financial_id: 'pluggy-4' },
  ], () => {
    assert.equal(jaImportadaNoBanco('acc-1', -1234, '2026-09-19', new Set()), 'perto');
    assert.equal(jaImportadaNoBanco('acc-1', -500, '2026-09-19', new Set()), AMBIGUA);
    assert.equal(jaImportadaNoBanco('acc-1', -500, '2026-09-19', new Set(['empate-b'])), 'empate-a');
  });
});

test('aviso de "sem par" ignora lançamento com par, apagado ou ausente do razão', () => {
  const { importadasNoBanco } = require('../daemon/captura.js');
  comBanco([
    { id: 'casada', amount: -100, date: 20260910, financial_id: 'pluggy-1' },
    { id: 'sozinha', amount: -200, date: 20260910 },
    { id: 'apagada', amount: -300, date: 20260910, financial_id: 'pluggy-2', tombstone: 1 },
    { id: 'apagada-sem-importacao', amount: -400, date: 20260910, tombstone: 1 },
  ], () => {
    const resolvidas = importadasNoBanco(['casada', 'sozinha', 'apagada', 'apagada-sem-importacao', 'inexistente']);
    assert.deepEqual([...resolvidas], ['casada', 'apagada', 'apagada-sem-importacao', 'inexistente']);
    assert.equal(resolvidas.has('sozinha'), false, 'só quem ainda existe sem par continua no aviso');
    assert.deepEqual([...importadasNoBanco([])], []);
  });
});

test('a gravação no Actual usa o UUID enviado e ignora o "ok" do SDK', async () => {
  const sdk = require('../actual/sdk.js');
  const original = sdk.loadActualAPI;
  const chamadas = [];
  // O `addTransactions` REAL devolve `"ok"`, não a lista de ids. O teste usa
  // esse retorno para que a desestruturação antiga (`const [txId] = ...`) caia
  // em `"o"` — o defeito que gravava lixo no store.
  sdk.loadActualAPI = async () => ({
    addTransactions: async (contaId, lista) => { chamadas.push({ contaId, lista }); return 'ok'; },
    sync: async () => { chamadas.push({ sync: true }); },
  });
  try {
    const { gravarNoActual } = require('../daemon/captura.js');
    const compra = /** @type {import('../actual/captura.js').CompraCapturada} */ ({ origem: 'wallet', id: null, valor: -1234, valorTexto: 'R$ 12,34',
      estabelecimento: 'Padaria', cartao: 'Conta B', nome: 'Ana',
      data: '2026-09-19T12:00:00-03:00', dia: '2026-09-19' });
    const id = await gravarNoActual('acc-1', compra, async () => ({ nota: 'Wallet', categoria: null }));
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(id, 'o');
    assert.deepEqual(chamadas[0], { contaId: 'acc-1', lista: [{
      id, date: '2026-09-19', amount: -1234, cleared: false,
      payee_name: 'Padaria', imported_payee: 'Padaria', notes: 'Wallet',
    }] });
    assert.equal('imported_id' in chamadas[0].lista[0], false);
    assert.equal(chamadas[1].sync, true);
  } finally { sdk.loadActualAPI = original; }
});

test('o orçamento local é atualizado antes de procurar a importação e de gravar', async () => {
  const sdk = require('../actual/sdk.js');
  const { createCapturaStore } = require('../actual/captura-store.js');
  const { createCaptura } = require('../daemon/captura.js');
  const stabilize = sdk.stabilizeActualAPI;
  const ordem = [];
  sdk.stabilizeActualAPI = async () => { ordem.push('sincronizar'); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-refresh-'));
  try {
    const store = createCapturaStore({ filePath: path.join(dir, 'captura.json'), db: dbFor(path.join(dir, 'captura.json')), onWarning: () => {} });
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const token = store.createToken('iPhone de teste').registro;
    const servico = createCaptura({
      store,
      settings: () => ({ valorMax: 500000, diasSemPar: 5 }),
      contas: () => [{ id: 'acc-1', rotulo: 'Conta B', papel: 'cartao' }],
      agora: () => new Date('2026-09-20T15:00:00.000Z'),
      nota: () => 'Wallet',
      jaImportada: async () => { ordem.push('buscar'); return null; },
      gravar: async () => { ordem.push('gravar'); return 'tx-1'; },
      importadas: () => new Set(),
    });
    const r = await servico.receber({ origem: 'wallet', valor: 'R$ 12,34', estabelecimento: 'Padaria',
      cartao: 'Cartão Roxo', nome: 'Ana', data: '2026-09-19T12:00:00-03:00', id: 'iphone-1' }, token);
    assert.equal(r.body.resultado.status, 'gravada');
    assert.deepEqual(ordem, ['sincronizar', 'buscar', 'gravar'],
      'a checagem de importação enxerga o orçamento recém-baixado');
  } finally {
    sdk.stabilizeActualAPI = stabilize;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
