// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

/**
 * A integração já guardou payload cifrado no banco único? Sem a chave não há
 * como decifrar, e gerar outra em silêncio perderia a conexão.
 * @param {string} dir @param {string} tabela */
function temPayloadCifrado(dir, tabela) {
  const file = path.join(dir, 'actualplus.sqlite');
  if (!fs.existsSync(file)) return false;
  let db;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabela)) return false;
    return Boolean(db.prepare(`SELECT 1 FROM ${tabela} LIMIT 1`).get());
  } finally { db?.close(); }
}

/** Chave AES-256 de 32 bytes por integração, em `<dir>/<name>.key` (0600), fora do banco.
 * Nunca é recriada se já existe payload cifrado sem a chave: a perda exige reconectar.
 * @param {string} dir @param {boolean} create @param {{name: string, tabela?: string, error: string}} options */
function encryptionKey(dir, create, { name, tabela, error }) {
  const file = path.join(dir, `${name}.key`);
  let fd;
  try {
    if (create && !fs.existsSync(file)) {
      // Payload cifrado no banco sem a chave: gerar outra perderia a conexão.
      if (tabela && temPayloadCifrado(dir, tabela)) throw new Error();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' }); }
      catch (failure) { if (failure.code !== 'EEXIST') throw failure; }
    }
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 128) throw new Error();
    fs.fchmodSync(fd, 0o600);
    return fs.readFileSync(fd, 'utf8');
  } catch { throw new Error(error); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

module.exports = { encryptionKey };
