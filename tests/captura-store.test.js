'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCapturaStore, hashToken } = require('../actual/captura-store.js');
const { dbFor, stored } = require('./_documentos');

function novoStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-store-'));
  const filePath = path.join(dir, 'captura.json');
  const db = dbFor(filePath);
  const store = createCapturaStore({ filePath, db, onWarning: () => {} });
  return { dir, filePath, db, store };
}

test('token é mostrado uma vez e o banco guarda só o hash', () => {
  const { db, store, dir } = novoStore();
  try {
    const { token, registro } = store.createToken('iPhone do dia a dia');
    assert.match(token, /^cp_[A-Za-z0-9_-]{40,}$/);
    assert.equal(registro.label, 'iPhone do dia a dia');
    assert.equal('hash' in registro, false, 'a resposta não devolve o hash');
    const bruto = JSON.stringify(stored('captura', db));
    assert.equal(bruto.includes(token), false, 'o texto claro do token nunca é gravado');
    assert.equal(bruto.includes(hashToken(token)), true);
    assert.equal(store.listTokens().length, 1);
    assert.equal(store.authenticateToken(token).id, registro.id);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('token inválido, vazio ou curto é recusado — e o revogado deixa de valer', () => {
  const { store, dir } = novoStore();
  try {
    const { token, registro } = store.createToken('iPhone');
    assert.equal(store.authenticateToken(''), null);
    assert.equal(store.authenticateToken(undefined), null);
    assert.equal(store.authenticateToken('cp_curto'), null);
    assert.equal(store.authenticateToken(token + 'x'), null);
    assert.equal(store.authenticateToken('cp_' + 'a'.repeat(43)), null);
    assert.equal(store.revokeToken(registro.id), true);
    assert.equal(store.authenticateToken(token), null);
    assert.equal(store.revokeToken(registro.id), false, 'revogar duas vezes é no-op');
    assert.deepEqual(store.listTokens(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dois tokens convivem e cada um autentica o seu aparelho', () => {
  const { store, dir } = novoStore();
  try {
    const a = store.createToken('iPhone A');
    const b = store.createToken('iPhone B');
    assert.notEqual(a.token, b.token);
    assert.equal(store.authenticateToken(b.token).label, 'iPhone B');
    assert.equal(store.authenticateToken(a.token).label, 'iPhone A');
    assert.throws(() => store.createToken(''), TypeError);
    assert.throws(() => store.createToken('x'.repeat(61)), TypeError);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mapeamento de cartão ignora acento e caixa e aceita remoção', () => {
  const { store, dir } = novoStore();
  try {
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    assert.deepEqual(store.cartaoPara('cartao roxo'), {
      cartao: 'Cartão Roxo', chave: 'cartao roxo', contaId: 'acc-1', contaNome: 'Conta B',
      createdAt: store.cartaoPara('cartao roxo').createdAt,
    });
    assert.equal(store.listCartoes().length, 1);
    store.setCartao('cartão roxo', '', '');
    assert.equal(store.cartaoPara('Cartão Roxo'), null);
    assert.deepEqual(store.listCartoes(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fila "a classificar" deduplica pela chave e some ao ser resolvida', () => {
  const { store, dir } = novoStore();
  try {
    const primeiro = store.addPendente({ chave: 'k1', estabelecimento: 'Padaria', cartao: 'Conta B',
      valor: -1234, motivo: 'cartao-sem-mapeamento', origem: 'wallet' });
    const segundo = store.addPendente({ chave: 'k1', estabelecimento: 'Padaria', cartao: 'Conta B',
      valor: -1234, motivo: 'cartao-sem-mapeamento', origem: 'wallet' });
    assert.equal(primeiro.novo, true);
    assert.equal(segundo.novo, false);
    assert.equal(segundo.item.id, primeiro.item.id);
    assert.equal(store.listPendentes().length, 1);
    assert.equal(store.pendente(primeiro.item.id).estabelecimento, 'Padaria');
    assert.equal(store.removePendente(primeiro.item.id), true);
    assert.equal(store.removePendente(primeiro.item.id), false);
    assert.deepEqual(store.listPendentes(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fila "a classificar" cheia recusa a compra nova e não descarta a mais antiga', () => {
  const { store, dir } = novoStore();
  try {
    for (let i = 0; i < 500; i++) {
      store.addPendente({ chave: 'k' + i, estabelecimento: 'Loja ' + i, cartao: 'Conta B',
        valor: -100 - i, motivo: 'cartao-sem-mapeamento', origem: 'wallet' });
    }
    assert.throws(
      () => store.addPendente({ chave: 'extra', estabelecimento: 'Padaria', cartao: 'Conta B',
        valor: -999, motivo: 'cartao-sem-mapeamento', origem: 'wallet' }),
      (/** @type {any} */ error) => error.code === 'fila-cheia',
      'a compra nova é recusada de forma reenviável',
    );
    const fila = store.listPendentes();
    assert.equal(fila.length, 500, 'a fila cheia não expulsa quem já estava nela');
    assert.equal(fila[0].estabelecimento, 'Loja 0', 'a compra mais antiga continua na fila');
    assert.equal(store.addPendente({ chave: 'k0', estabelecimento: 'Loja 0', cartao: 'Conta B',
      valor: -100, motivo: 'cartao-sem-mapeamento', origem: 'wallet' }).novo, false,
    'reenviar uma chave já enfileirada continua idempotente');
    store.registrarProcessada({ chave: 'outra', status: 'gravada' });
    assert.equal(store.listPendentes().length, 500, 'outra gravação não poda a fila');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('memória de idempotência e de gravações sobrevive à releitura do banco', () => {
  const { store, filePath, db, dir } = novoStore();
  try {
    store.registrarProcessada({ chave: 'abc', status: 'gravada', txId: 'tx1', contaId: 'acc-1' });
    store.registrarGravada({ txId: 'tx1', contaId: 'acc-1', valor: -1234, dia: '2026-09-10',
      estabelecimento: 'Padaria', cartao: 'Conta B' });
    const outro = createCapturaStore({ filePath, db, onWarning: () => {} });
    assert.equal(outro.processada('abc').txId, 'tx1');
    assert.equal(outro.listGravadas()[0].txId, 'tx1');
    outro.registrarProcessada({ chave: 'abc', status: 'duplicada' });
    assert.equal(outro.listGravadas().length, 1, 'atualizar o resultado não duplica a gravação');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('arquivo corrompido é tratado como vazio, com aviso, sem derrubar o daemon', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-store-'));
  const filePath = path.join(dir, 'captura.json');
  fs.writeFileSync(filePath, '{isto não é json');
  const avisos = [];
  const db = dbFor(filePath);
  const store = createCapturaStore({ filePath, db, onWarning: m => avisos.push(m) });
  try {
    assert.throws(() => store.readStrict(), SyntaxError);
    assert.deepEqual(store.listTokens(), []);
    assert.deepEqual(store.listPendentes(), []);
    assert.equal(avisos.length >= 1, true);
    store.createToken('iPhone');
    assert.equal(stored('captura', db).tokens.length, 1, 'a próxima escrita substitui');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
