'use strict';
// Apoio dos testes aos stores do banco único.
require('./_setup');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openDatabase, getDb } = require('../lib/db.js');

const abertos = new Map();

/** Banco próprio do store cujo JSON legado é `filePath`; o mesmo caminho devolve o mesmo banco,
 * até o teste apagar os arquivos. */
function bancoDe(filePath) {
  const file = `${filePath}.sqlite`;
  if (abertos.has(file) && !fs.existsSync(file)) {
    abertos.get(file).close();
    abertos.delete(file);
  }
  if (!abertos.has(file)) abertos.set(file, openDatabase(file));
  return abertos.get(file);
}

/** Opções de um store isolado: JSON legado em `filePath` e banco ao lado. */
function emBanco(filePath, resto = {}) {
  return { filePath, db: bancoDe(filePath), ...resto };
}

/** Apaga documentos do banco do processo: a próxima leitura volta a importar o JSON legado. */
function esquecerDocumentos(...nomes) {
  const apagar = getDb().prepare('DELETE FROM documentos WHERE nome = ?');
  for (const nome of nomes) apagar.run(nome);
}

/** Apaga o documento do banco de `filePath`: a próxima leitura volta ao JSON legado. */
function esvaziar(filePath) {
  bancoDe(filePath).prepare('DELETE FROM documentos').run();
}

/** Conteúdo gravado no banco de `filePath` (um documento por banco). */
function linha(filePath) {
  return bancoDe(filePath).prepare('SELECT conteudo FROM documentos').get().conteudo;
}

/** Simula um documento gravado por um código anterior. */
function trocarLinha(filePath, doc) {
  bancoDe(filePath).prepare('UPDATE documentos SET conteudo = ?').run(JSON.stringify(doc));
}

/** Documento `nome` no banco de outro processo, ou `null` se nada foi gravado. */
function documentoEm(cacheDir, nome) {
  const file = path.join(cacheDir, 'actualplus.sqlite');
  if (!fs.existsSync(file)) return null;
  const db = new Database(file, { readonly: true });
  try {
    const row = db.prepare('SELECT conteudo FROM documentos WHERE nome = ?').get(nome);
    return row ? JSON.parse(row.conteudo) : null;
  } finally {
    db.close();
  }
}

const opened = new Map();

/** Banco isolado ao lado de um JSON legado temporário; um por diretório. */
function dbFor(file) {
  const dbPath = path.join(path.dirname(file), 'actualplus.sqlite');
  let db = opened.get(dbPath);
  if (!db) {
    db = openDatabase(dbPath);
    opened.set(dbPath, db);
  }
  return db;
}

/** Documento gravado (undefined se não há linha). */
function stored(name, db = getDb()) {
  const row = db.prepare('SELECT conteudo FROM documentos WHERE nome = ?').get(name);
  return row ? JSON.parse(row.conteudo) : undefined;
}

/** Apaga a linha: o store volta a partir do JSON legado, se houver, ou do padrão. */
function forget(name, db = getDb()) {
  db.prepare('DELETE FROM documentos WHERE nome = ?').run(name);
}

/** Grava o conteúdo cru, como um documento editado à mão ou corrompido. */
function tamper(name, content, db = getDb()) {
  db.prepare(`INSERT INTO documentos VALUES (?, 1, ?, ?)
    ON CONFLICT(nome) DO UPDATE SET conteudo = excluded.conteudo, atualizado_em = excluded.atualizado_em`)
    .run(name, content, new Date().toISOString());
}

module.exports = {
  bancoDe, emBanco, esquecerDocumentos, esvaziar, linha, trocarLinha, documentoEm,
  dbFor, stored, forget, tamper,
};
