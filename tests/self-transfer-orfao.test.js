'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const config = require('../config/config.js');

// A fase de autotransferência era gateada por "o bank sync trouxe algo novo
// NESTE tick". Transação que entrasse por outro caminho — o app do Actual
// sincronizando sozinho, importação manual, ou já estar no banco quando
// `_runBankSync` tirou o snapshot "antes" — ficava órfã PARA SEMPRE: sem
// backfill, nenhum tick futuro reavaliava.
//
// Cenário de regressão que originou estes testes: o Pix de R$ 8,59 de 11/08/2026. As duas
// pernas no banco, dentro da janela de 10 dias que `_fetchCandidates` varre — e
// cinco ticks seguidos reportando "nenhuma transação nova", então ninguém
// olhou. O usuário vinculou à mão.

// Payload achatado, como a Pluggy grava de verdade.
function payload(extra = {}) {
  return JSON.stringify({ category: 'Same person transfer', ...extra });
}
const SELF = payload();
const CASH = JSON.stringify({ category: 'Same person transfer - CASH' });

function novoDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, acct TEXT, amount INTEGER, date INTEGER,
      raw_synced_data TEXT, category TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, transferred_id TEXT
    );
  `);
  return db;
}

function hojeInt() {
  const h = new Date();
  return Number(`${h.getFullYear()}${String(h.getMonth() + 1).padStart(2, '0')}${String(h.getDate()).padStart(2, '0')}`);
}

function makeDb({ vinculado = false, raw = SELF, categoria = null } = {}) {
  const db = novoDb();
  const tid = vinculado ? 'outro-id' : null;
  const ins = db.prepare(`
    INSERT INTO transactions (id, acct, amount, date, raw_synced_data, transferred_id, category)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  ins.run('debito',  'acc_a', -859, hojeInt(), raw, tid, categoria);
  ins.run('credito', 'acc_b',  859, hojeInt(), raw, tid, categoria);
  return db;
}

/** Roda o módulo com o banco injetado. */
function comBanco(db, fn) {
  const dbPath = require.resolve('../actual/db.js');
  const anterior = require.cache[dbPath];
  const real = require('../actual/db.js');
  require.cache[dbPath] = /** @type {any} */ ({
    id: dbPath, filename: dbPath, loaded: true,
    exports: { ...real, withDb: cb => cb(db) },
  });
  delete require.cache[require.resolve('../actual/transfers.js')];
  try {
    return fn(require('../actual/transfers.js'));
  } finally {
    if (anterior) require.cache[dbPath] = anterior;
    else delete require.cache[dbPath];
    delete require.cache[require.resolve('../actual/transfers.js')];
  }
}

function comConfig(overrides, fn) {
  const original = { ...config.actualBudget };
  Object.assign(config.actualBudget, {
    accounts: [{ id: 'acc_a', name: 'Conta C' }, { id: 'acc_b', name: 'Conta Corrente A' }],
    ...overrides,
  });
  try { return fn(); } finally { Object.assign(config.actualBudget, original); }
}

// ─── gate de "existe par órfão?" ────────────────────────────────────────────

// Pagamento de fatura: o débito na corrente também acorda o caminho do SDK.
const FATURA_DEBITO = JSON.stringify({
  description: 'Pagamento de fatura Cartão de crédito', category: 'Transfers',
  operationType: 'OPERACAO_CREDITO', type: 'DEBIT',
});
const PAPEIS = { contas: [{ id: 'acc_a', rotulo: 'Conta C', papel: 'corrente' }, { id: 'acc_b', rotulo: 'Conta Corrente A', papel: 'cartao' }] };

test('débito de pagamento de fatura na conta corrente é candidato', () => {
  const db = makeDb({ raw: FATURA_DEBITO });
  try {
    assert.equal(comConfig(PAPEIS, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), true);
  } finally { db.close(); }
});

test('pagamento de fatura só vale na conta certa: débito na conta de cartão não é candidato', () => {
  const db = novoDb();
  db.prepare('INSERT INTO transactions (id, acct, amount, date, raw_synced_data) VALUES (?, ?, ?, ?, ?)')
    .run('debito', 'acc_b', -859, hojeInt(), FATURA_DEBITO);
  try {
    assert.equal(comConfig(PAPEIS, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), false);
  } finally { db.close(); }
});


test('par órfão no banco é detectado mesmo sem transação nova no tick', () => {
  // É o cenário do Pix de R$ 8,59: as duas pernas já lá, nenhuma nova.
  const db = makeDb();
  try {
    const achou = comConfig({}, () => comBanco(db, m => m.hasUnlinkedSelfTransfers()));
    assert.equal(achou, true,
      'sem isto o par fica órfão para sempre — não é atraso, é permanente');
  } finally { db.close(); }
});

test('autotransferência já categorizada pelo usuário não acorda o caminho do SDK', () => {
  const db = makeDb({ categoria: 'cat-remessa' });
  try {
    assert.equal(comConfig({}, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), false);
  } finally { db.close(); }
});

test('débito de fatura categorizado não acorda o caminho do SDK', () => {
  const db = makeDb({ raw: FATURA_DEBITO, categoria: 'cat-x' });
  try {
    assert.equal(comConfig(PAPEIS, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), false);
  } finally { db.close(); }
});

test('par já vinculado não reacorda o caminho do SDK', () => {
  // SAFE_TXN exclui transferred_id preenchido. Sem isso o tick pagaria uma
  // leitura por conta a cada ciclo, para sempre, sem nada a fazer.
  const db = makeDb({ vinculado: true });
  try {
    assert.equal(comConfig({}, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), false);
  } finally { db.close(); }
});

test('transação que a Pluggy não classificou como mesma pessoa não é candidata', () => {
  const db = makeDb({ raw: JSON.stringify({ category: 'Shopping' }) });
  try {
    assert.equal(comConfig({}, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), false);
  } finally { db.close(); }
});

test('saque em ATM não acorda o caminho do SDK', () => {
  // O pré-filtro SQL é frouxo de propósito e DEIXA o saque passar; quem recusa
  // é o veredito em JS. Se a igualdade virar `startsWith`, este teste cai.
  const db = makeDb({ raw: CASH });
  try {
    assert.equal(comConfig({}, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), false,
      'saque casaria com o LIKE do SQL; só a comparação exata em JS o barra');
  } finally { db.close(); }
});

test('sem contas configuradas não consulta o banco', () => {
  // Quem não configurou não pode pagar query nenhuma por tick.
  const db = makeDb();
  let consultou = false;
  try {
    const r = comConfig({ accounts: [] }, () => {
      const dbPath = require.resolve('../actual/db.js');
      const anterior = require.cache[dbPath];
      const real = require('../actual/db.js');
      require.cache[dbPath] = /** @type {any} */ ({
        id: dbPath, filename: dbPath, loaded: true,
        exports: { ...real, withDb: cb => { consultou = true; return cb(db); } },
      });
      delete require.cache[require.resolve('../actual/transfers.js')];
      try { return require('../actual/transfers.js').hasUnlinkedSelfTransfers(); }
      finally {
        if (anterior) require.cache[dbPath] = anterior; else delete require.cache[dbPath];
        delete require.cache[require.resolve('../actual/transfers.js')];
      }
    });
    assert.equal(r, false);
    assert.equal(consultou, false, 'saiu antes de abrir o banco');
  } finally { db.close(); }
});

test('a fase não é mais gateada só por transação nova', () => {
  // Guarda de regressão sobre o próprio gate: o `return` antigo era a primeira
  // linha da função e nada media a sua existência.
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'orchestration', 'pipeline.js'), 'utf8');
  const fase = src.slice(src.indexOf('async function doSelfTransferLink'));
  const corpo = fase.slice(0, fase.indexOf('\n}\n'));

  assert.ok(!/newTransactions\.length === 0\) return;/.test(corpo),
    'gate exclusivo por transação nova voltou — o par órfão volta a ficar para sempre');
  assert.match(corpo, /hasUnlinkedSelfTransfers\(\)/,
    'a decisão precisa vir do estado do banco, não do que o tick por acaso trouxe');
});

// ─── mapa de ISPB aprendido dos pares já vinculados ─────────────────────────

// Insere um par JÁ VINCULADO: a perna em `acct` reporta `ispb` como contraparte,
// e a outra ponta mora em `destino`.
function parVinculado(db, { id, acct, destino, amount, ispb }) {
  const lado = amount > 0 ? 'payer' : 'receiver';
  const raw = ispb === null ? SELF : payload({ [`paymentData.${lado}.routingNumberISPB`]: ispb });
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, raw_synced_data, transferred_id)
              VALUES (?, ?, ?, ?, ?, ?)`).run(id, acct, amount, hojeInt(), raw, `${id}-par`);
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, raw_synced_data, transferred_id)
              VALUES (?, ?, ?, ?, ?, ?)`).run(`${id}-par`, destino, -amount, hojeInt(), SELF, id);
}

test('mapa de ISPB: entrada unívoca é aprendida, chaveada por conta que reporta', () => {
  const db = novoDb();
  try {
    parVinculado(db, { id: 't1', acct: 'acc_a', destino: 'acc_b', amount: -1000, ispb: '00360305' });
    parVinculado(db, { id: 't2', acct: 'acc_a', destino: 'acc_b', amount: -2000, ispb: '00360305' });
    const { routing, seen } = comConfig({}, () => comBanco(db, m => m._learnIspbMap()));
    assert.equal(routing.get('acc_a|00360305'), 'acc_b');
    assert.equal(routing.get('acc_b|00360305'), undefined,
      'a chave carrega quem REPORTOU o ISPB — o mesmo número dito por outro banco é outro fato');
    assert.ok(seen.has('00360305'), 'o ISPB observado entra em `seen` independentemente do roteamento');
  } finally { db.close(); }
});

test('mapa de ISPB: o mesmo ISPB apontando dois destinos não entra no roteamento, mas fica em `seen`', () => {
  // É literalmente o caso do `00000000` emitido pelo BB: ISPB real do Banco do
  // Brasil e, ao mesmo tempo, preenchimento nulo de quem não sabe informar.
  const db = novoDb();
  try {
    parVinculado(db, { id: 't1', acct: 'acc_a', destino: 'acc_b', amount: -1000, ispb: '00000000' });
    parVinculado(db, { id: 't2', acct: 'acc_a', destino: 'acc_c', amount: -2000, ispb: '00000000' });
    const { routing, seen } = comConfig({ accounts: [{ id: 'acc_a', name: 'Conta D' }, { id: 'acc_b', name: 'Conta Corrente A' }, { id: 'acc_c', name: 'Conta C' }] },
      () => comBanco(db, m => m._learnIspbMap()));
    assert.equal(routing.get('acc_a|00000000'), undefined,
      'ambíguo não desempata nada — aprender o mais frequente poria dinheiro na conta errada');
    assert.ok(seen.has('00000000'),
      'mas continua sendo instituição conhecida do orçamento — perímetro não é roteamento');
  } finally { db.close(); }
});

test('mapa de ISPB: banco ilegível não derruba o vínculo, só devolve tudo vazio', () => {
  const dbQueExplode = { prepare: () => { throw new Error('database is locked'); } };
  const { routing, seen } = comConfig({}, () => comBanco(/** @type {any} */ (dbQueExplode), m => m._learnIspbMap()));
  assert.equal(routing.size, 0, 'higiene não pode custar o tick');
  assert.equal(seen.size, 0);
});

// ─── desempate no pareamento ────────────────────────────────────────────────

const transfers = require('../actual/transfers.js');

function cand(id, accountId, amount, date, ispb = null) {
  return {
    id, accountId, accountName: accountId, amount, date,
    counterparty: { ispb, accountNumber: null, branchNumber: null, document: null, name: null },
  };
}

// Thunk no formato que `_learnIspbMap` devolve: { routing, seen }. `routing`
// desempata; `seen` diz se o ISPB pertence ao orçamento.
const ispbInfo = (routing = new Map(), seen = new Set()) => () => ({ routing, seen });

test('desempate: dois candidatos, ISPB conhecido escolhe o certo', () => {
  const cands = [
    cand('d1', 'acc_a', -50000, '2026-07-10', '90400888'),
    cand('c1', 'acc_b',  50000, '2026-07-11'),
    cand('c2', 'acc_c',  50000, '2026-07-10'),
  ];
  const routing = new Map([['acc_a|90400888', 'acc_c']]);
  const { pairs, skipped } = transfers._pairCandidates(cands, ispbInfo(routing, new Set(['90400888'])));

  assert.equal(skipped.length, 0);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].credit.id, 'c2', 'o ISPB aponta acc_c, não o primeiro da lista');
});

test('desempate: ISPB que não está no mapa continua pulando o par ambíguo', () => {
  const cands = [
    cand('d1', 'acc_a', -50000, '2026-07-10', '99999999'),
    cand('c1', 'acc_b',  50000, '2026-07-11'),
    cand('c2', 'acc_c',  50000, '2026-07-10'),
  ];
  const { pairs, skipped } = transfers._pairCandidates(cands, ispbInfo());

  assert.equal(pairs.length, 0, 'chutar seria pior que não vincular');
  assert.deepEqual(skipped, [{ id: 'd1', reason: '2 candidatos ambíguos, nenhum vinculado' }]);
});

test('desempate: ISPB de preenchimento nulo nunca desempata, mesmo se estiver no mapa', () => {
  const cands = [
    cand('d1', 'acc_a', -50000, '2026-07-10', '00000000'),
    cand('c1', 'acc_b',  50000, '2026-07-11'),
    cand('c2', 'acc_c',  50000, '2026-07-10'),
  ];
  // Mapa contaminado de propósito: mesmo assim o filler é recusado antes.
  const routing = new Map([['acc_a|00000000', 'acc_c']]);
  const { pairs, skipped } = transfers._pairCandidates(cands, ispbInfo(routing, new Set(['00000000'])));

  assert.equal(pairs.length, 0);
  assert.equal(skipped.length, 1);
});

// A pergunta do perímetro ("esta instituição é do orçamento?") é diferente da
// do roteamento ("para qual conta vai?"): o ISPB identifica a instituição
// globalmente, então evidência vinda de OUTRO banco do orçamento vale. `seen`
// carrega isso. Sem essa distinção, um Pix da Conta Corrente A para o Conta C em que só o
// BB já tinha reportado aquele ISPB seria anunciado como fuga de dinheiro.
test('perímetro: ISPB visto em qualquer par vinculado não é fuga de dinheiro', () => {
  const cands = [cand('d1', 'acc_a', -50000, '2026-07-10', '90400888')];
  // Roteamento aprendido de OUTRA conta (não desempata a partir de acc_a), mas
  // o ISPB está em `seen` — instituição conhecida do orçamento.
  const routing = new Map([['acc_z|90400888', 'acc_c']]);
  const { skipped, outOfPerimeter } = transfers._pairCandidates(cands, ispbInfo(routing, new Set(['90400888'])));

  assert.deepEqual(outOfPerimeter, []);
  assert.deepEqual(skipped, [{ id: 'd1', reason: 'sem par encontrado na janela' }]);
});

// O bug que o {routing, seen} conserta: um ISPB do orçamento cujo roteamento
// virou ambíguo (podado de `routing`) NÃO pode virar fuga de dinheiro só por
// não estar mais no mapa de desempate. Antes, o perímetro varria as chaves de
// `routing` — e a chave sumia junto com o roteamento.
test('perímetro: ISPB do orçamento porém ambíguo no roteamento não é fuga de dinheiro', () => {
  const db = novoDb();
  try {
    parVinculado(db, { id: 't1', acct: 'acc_a', destino: 'acc_b', amount: -1000, ispb: '90400888' });
    parVinculado(db, { id: 't2', acct: 'acc_a', destino: 'acc_c', amount: -2000, ispb: '90400888' });
    const info = comConfig(
      { accounts: [{ id: 'acc_a', name: 'Conta D' }, { id: 'acc_b', name: 'Conta Corrente A' }, { id: 'acc_c', name: 'Conta C' }] },
      () => comBanco(db, m => m._learnIspbMap()));
    assert.equal(info.routing.get('acc_a|90400888'), undefined, 'ambíguo: fora do roteamento');
    assert.ok(info.seen.has('90400888'), 'mas continua conhecido do orçamento');

    const cands = [cand('d1', 'acc_a', -50000, '2026-07-10', '90400888')];
    const { skipped, outOfPerimeter } = transfers._pairCandidates(cands, () => info);
    assert.deepEqual(outOfPerimeter, [], 'roteamento ambíguo não transforma o Pix em fuga de dinheiro');
    assert.deepEqual(skipped, [{ id: 'd1', reason: 'sem par encontrado na janela' }]);
  } finally { db.close(); }
});

test('perímetro: ISPB que ninguém viu é fuga de dinheiro', () => {
  const cands = [cand('d1', 'acc_a', -50000, '2026-07-10', '59588111')];
  const routing = new Map([['acc_a|90400888', 'acc_b']]);
  const { skipped, outOfPerimeter } = transfers._pairCandidates(cands, ispbInfo(routing, new Set(['90400888'])));

  assert.deepEqual(skipped, []);
  assert.equal(outOfPerimeter.length, 1);
  assert.equal(outOfPerimeter[0].ispb, '59588111');
});

test('desempate: o mapa não é lido quando todo débito tem candidato único', () => {
  // Aprender o mapa custa uma query. Num tick comum ela não pode acontecer.
  let lido = false;
  const cands = [cand('d1', 'acc_a', -50000, '2026-07-10'), cand('c1', 'acc_b', 50000, '2026-07-11')];
  const { pairs } = transfers._pairCandidates(cands, () => { lido = true; return { routing: new Map(), seen: new Set() }; });

  assert.equal(pairs.length, 1);
  assert.equal(lido, false, 'query paga sem necessidade em todo tick');
});

// --- boleto: o gate só acorda com o par (débito em boleto + crédito no cartão) ---

const BOLETO_DEBITO = JSON.stringify({ description: 'PAGAMENTO DE BOLETO', category: 'Investments', operationType: 'BOLETO', type: 'DEBIT' });
const BOLETO_CREDITO = JSON.stringify({ description: 'AUT. PGTO. BOLETO REGISTRADO', category: 'Transfer - Bank Slip', status: 'PENDING' });

function dbBoleto({ credito = true, valorCredito = 10339 } = {}) {
  const db = novoDb();
  const ins = db.prepare('INSERT INTO transactions (id, acct, amount, date, raw_synced_data) VALUES (?, ?, ?, ?, ?)');
  ins.run('debito', 'acc_a', -10339, hojeInt(), BOLETO_DEBITO);
  if (credito) ins.run('credito', 'acc_b', valorCredito, hojeInt(), BOLETO_CREDITO);
  return db;
}

test('boleto comum sem crédito no cartão não acorda o caminho do SDK', () => {
  const db = dbBoleto({ credito: false });
  try {
    assert.equal(comConfig(PAPEIS, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), false);
  } finally { db.close(); }
});

test('boleto com crédito de mesmo valor no cartão acorda o caminho do SDK', () => {
  const db = dbBoleto();
  try {
    assert.equal(comConfig(PAPEIS, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), true);
  } finally { db.close(); }
});

test('boleto com crédito de valor diferente no cartão: só o crédito sem par acorda', () => {
  const db = dbBoleto({ valorCredito: 5000 });
  try {
    assert.equal(comConfig(PAPEIS, () => comBanco(db, m => m.hasUnlinkedSelfTransfers())), true);
  } finally { db.close(); }
});
