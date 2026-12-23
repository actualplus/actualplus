// @ts-check
'use strict';
// Credenciais e propostas das integrações no banco único.
//
// Cada conexão (Mercado Livre, Amazon) tinha seu `connection.sqlite` com
// esquema e migração próprios. Agora as tabelas moram no `actualplus.sqlite`
// com prefixo (`meli_*`, `amazon_*`) e as chaves continuam em
// `<cacheDir>/mercado-livre.key` e `<cacheDir>/amazon.key`, fora do banco.
//
// `dir` é o CACHE_DIR da instalação. Quando é o do processo, usa a conexão
// única de `lib/db.js`; num diretório isolado (testes), abre o banco daquele
// diretório.

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { CACHE_DIR } = require('../lib/parameters.js');
const { getDb, openDatabase } = require('../lib/db.js');

/** @param {string} [dir] @returns {string} */
const dbFile = dir => path.join(dir ?? CACHE_DIR, 'actualplus.sqlite');

/** @param {string} [dir] @returns {{db: import('better-sqlite3').Database, proprio: boolean}} */
function conexao(dir) {
  if (path.resolve(dbFile(dir)) === path.resolve(dbFile())) return { db: getDb(), proprio: false };
  return { db: openDatabase(dbFile(dir)), proprio: true };
}

/**
 * Executa uma operação numa conexão (a do processo ou a do diretório isolado).
 * `write` abre uma transação: a gravação e o contador de geração sobem juntos.
 * @template T
 * @param {string} dir
 * @param {boolean} write
 * @param {string} code código de erro da integração
 * @param {(db: import('better-sqlite3').Database) => T} operation
 * @returns {T}
 */
function operate(dir, write, code, operation) {
  /** @type {{db: import('better-sqlite3').Database, proprio: boolean}|undefined} */
  let handle;
  try {
    handle = conexao(dir);
    if (!write) return operation(handle.db);
    return handle.db.transaction(() => operation(handle.db))();
  } catch (error) {
    throw new Error(code, { cause: error });
  } finally {
    if (handle?.proprio) handle.db.close();
  }
}

/** Prefixo das tabelas da integração. @param {string} namespace */
const prefixo = namespace => (namespace === 'amazon' ? 'amazon_' : 'meli_');

/**
 * Payloads cifrados (AES-256-GCM) numa tabela `<prefixo>_secrets`. Nenhum
 * segredo em SQL ou texto puro.
 * @param {string} dir CACHE_DIR da instalação
 * @param {string} encodedKey
 * @param {string} [kind]
 * @param {{namespace?: string, kinds?: string[], error?: string}} [options] integração dona do banco:
 *   separa o AAD, o prefixo e o código de erro.
 */
function createTokenStore(dir, encodedKey, kind = 'tokens', options = {}) {
  const { namespace = 'mercado-livre', kinds = ['tokens', 'settings'], error = 'MELI_STORAGE_ERROR' } = options;
  if (!kinds.includes(kind)) throw new Error('MELI_CONFIG_INVALID');
  const key = Buffer.from(encodedKey, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encodedKey) throw new Error('MELI_CONFIG_INVALID');
  const aad = `actualplus-${namespace}-${kind}-v1`;
  const tabela = `${prefixo(namespace)}secrets`;
  return { read: () => operate(dir, false, error, db => {
    const row = db.prepare(`SELECT payload FROM ${tabela} WHERE kind = ?`).get(kind);
    return row ? decrypt(row.payload, key, aad) : null;
  }), write: value => operate(dir, true, error, db => {
    const payload = encrypt(value, key, aad);
    db.prepare(`INSERT INTO ${tabela}(kind, payload) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET payload = excluded.payload`)
      .run(kind, payload);
  }), clear: () => operate(dir, true, error, db => { db.prepare(`DELETE FROM ${tabela} WHERE kind = ?`).run(kind); }) };
}

/** @param {any} value @param {Buffer} key @param {string} aad */
function encrypt(value, key, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
}

/** @param {string} payload @param {Buffer} key @param {string} aad */
function decrypt(payload, key, aad) {
  if (payload.length > 65536) throw new Error();
  const record = JSON.parse(payload);
  if (record.v !== 1) throw new Error();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

/** @param {string} namespace */
const codigoDeErro = namespace => (namespace === 'amazon' ? 'AMAZON_STORAGE_ERROR' : 'MELI_STORAGE_ERROR');

/** Impressão do payload cifrado gravado, sem decifrar. Muda na mesma transação
 * da escrita, inclusive quando ela ainda está só no WAL — o arquivo principal
 * pode continuar idêntico até um checkpoint. Serve para um gerenciador notar a
 * configuração gravada por outro processo.
 * @param {string} dir @param {string} namespace @param {string} kind @returns {string} */
function stampSegredo(dir, namespace, kind) {
  if (!fs.existsSync(dbFile(dir))) return 'sem-banco';
  return operate(dir, false, codigoDeErro(namespace), db => {
    try {
      const row = /** @type {{payload: string}|undefined} */ (db
        .prepare(`SELECT payload FROM ${prefixo(namespace)}secrets WHERE kind = ?`).get(kind));
      return row ? crypto.createHash('sha256').update(row.payload).digest('hex') : 'vazio';
    } catch { return 'sem-tabela'; }
  });
}

/** Existe payload cifrado do tipo? Não precisa da chave nem cria o banco.
 * @param {string} dir @param {string} namespace @param {string} kind @returns {boolean} */
function temSegredo(dir, namespace, kind) {
  if (!fs.existsSync(dbFile(dir))) return false;
  return operate(dir, false, codigoDeErro(namespace), db => Boolean(db
    .prepare(`SELECT 1 FROM ${prefixo(namespace)}secrets WHERE kind = ?`).get(kind)));
}

/** Descarta tudo o que a integração guardou no banco (a chave fica com o
 * chamador). Usado pela reconexão explícita.
 * @param {string} dir @param {string} namespace */
function limparConexao(dir, namespace) {
  const prefixoAtual = prefixo(namespace);
  operate(dir, true, codigoDeErro(namespace), db => {
    for (const tabela of ['secrets', 'proposals', 'proposal_state']) {
      db.prepare(`DELETE FROM ${prefixoAtual}${tabela}`).run();
    }
    if (namespace === 'amazon') db.prepare('DELETE FROM amazon_coverage').run();
  });
}

module.exports = { createTokenStore, operate, prefixo, temSegredo, stampSegredo, limparConexao };
