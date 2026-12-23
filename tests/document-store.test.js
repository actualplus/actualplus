'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const { createDocumentStore } = require('../lib/document-store.js');

function cenario(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'document-store-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  const arquivoLegado = path.join(dir, 'legado.json');
  /** @type {string[]} */
  const avisos = [];
  const store = (extra = {}) => createDocumentStore({
    nome: 'teste', versao: 1, padrao: () => ({ itens: [] }), arquivoLegado, db,
    onWarning: message => avisos.push(message), ...options, ...extra,
  });
  const linhas = () => db.prepare('SELECT * FROM documentos').all();
  return { db, arquivoLegado, avisos, store, linhas };
}

test('sem linha e sem JSON legado: padrão novo a cada leitura, nada gravado', () => {
  const c = cenario();
  const s = c.store();
  s.ler().itens.push('mutado');
  assert.deepEqual(s.ler(), { itens: [] });
  assert.deepEqual(c.linhas(), []);
  assert.deepEqual(c.avisos, []);
});

test('JSON legado é importado uma vez, fica no lugar e nunca mais é lido', () => {
  const c = cenario();
  const legado = '{"itens":["velho"]}';
  fs.writeFileSync(c.arquivoLegado, legado);
  const s = c.store();
  assert.deepEqual(s.ler(), { itens: ['velho'] });
  assert.equal(fs.readFileSync(c.arquivoLegado, 'utf8'), legado);
  fs.writeFileSync(c.arquivoLegado, '{"itens":["mudou depois"]}');
  assert.deepEqual(s.ler(), { itens: ['velho'] });
  assert.deepEqual(c.store().ler(), { itens: ['velho'] });
});

test('atualizar parte do legado ainda não importado', () => {
  const c = cenario();
  fs.writeFileSync(c.arquivoLegado, '{"itens":["velho"]}');
  c.store().atualizar(doc => ({ itens: [...doc.itens, 'novo'] }));
  assert.deepEqual(c.store().ler(), { itens: ['velho', 'novo'] });
});

test('JSON legado inválido: padrão, aviso sem o conteúdo, e a primeira gravação prevalece', () => {
  const c = cenario();
  fs.writeFileSync(c.arquivoLegado, '{"segredo": 123');
  const s = c.store();
  assert.deepEqual(s.ler(), { itens: [] });
  assert.equal(c.avisos.length, 1);
  assert.match(c.avisos[0], /teste.*legado\.json/);
  assert.doesNotMatch(c.avisos[0], /segredo/);
  assert.deepEqual(c.linhas(), []);
  s.gravar({ itens: ['bom'] });
  assert.deepEqual(s.ler(), { itens: ['bom'] });
});

test('migrar normaliza o legado e sobe documento de versão antiga ao ler', () => {
  /** @type {number[]} */
  const vistas = [];
  const c = cenario();
  fs.writeFileSync(c.arquivoLegado, '{"schemaVersion":1,"itens":["a"]}');
  c.store().ler();
  const v2 = c.store({ versao: 2, migrar: (doc, antiga) => {
    vistas.push(antiga);
    return antiga < 2 ? { nomes: doc.itens } : doc;
  } });
  assert.deepEqual(v2.ler(), { nomes: ['a'] });
  v2.atualizar(doc => doc);
  assert.deepEqual(v2.ler(), { nomes: ['a'] });
  assert.deepEqual(vistas, [1, 1, 2]);
  assert.equal(c.linhas()[0].versao, 2);
});

test('documento recusado por migrar vale como corrompido: padrão, aviso, e atualizar regrava', () => {
  const migrar = doc => {
    if (!Array.isArray(doc.itens)) throw new TypeError('inválido');
    return doc;
  };
  const c = cenario({ migrar });
  c.store({ migrar: undefined }).gravar({ outra: 'forma' });
  assert.deepEqual(c.store().ler(), { itens: [] });
  assert.equal(c.avisos.length, 1);
  c.store().atualizar(doc => ({ itens: [...doc.itens, 'x'] }));
  assert.deepEqual(c.store().ler(), { itens: ['x'] });
});

test('documento de versão mais nova (rollback de deploy) nunca é sobrescrito', () => {
  const c = cenario();
  c.store({ versao: 2 }).gravar({ itens: ['do futuro'] });
  const antigo = c.store();
  assert.deepEqual(antigo.ler(), { itens: [] });
  assert.throws(() => antigo.gravar({ itens: [] }), /mais nova/);
  assert.throws(() => antigo.atualizar(doc => doc), /mais nova/);
  assert.deepEqual(c.store({ versao: 2 }).ler(), { itens: ['do futuro'] });
});

test('fn que lança ou não devolve documento não grava nada', () => {
  const c = cenario();
  const s = c.store();
  s.gravar({ itens: ['a'] });
  assert.throws(() => s.atualizar(() => { throw new Error('boom'); }), /boom/);
  assert.throws(() => s.atualizar(() => undefined), TypeError);
  assert.deepEqual(s.ler(), { itens: ['a'] });
});

test('marca muda a cada gravação, mesmo no mesmo milissegundo', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const c = cenario();
  const s = c.store();
  const marcas = [s.marca()];
  fs.writeFileSync(c.arquivoLegado, '{"itens":[]}');
  marcas.push(s.marca());
  for (let i = 0; i < 3; i++) {
    s.gravar({ itens: [] });
    marcas.push(s.marca());
  }
  assert.equal(new Set(marcas).size, marcas.length);
});
