// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'frontend-credentials.json';
const HASH_RE = /^scrypt\$\d+\$\d+\$\d+\$[a-f0-9]{32}\$[a-f0-9]{128}$/;

/**
 * Credencial da interface, independente do parameters.json que a interface
 * configura. Arquivo ausente devolve null; ilegível lança erro acionável.
 * @param {string} dir
 * @returns {{passwordHash: string, mustChangePassword: boolean} | null}
 */
function readCredentials(dir) {
  const file = path.join(dir, FILE_NAME);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let value;
  try { value = JSON.parse(raw); } catch { value = null; }
  if (!HASH_RE.test(value?.passwordHash) || typeof value?.mustChangePassword !== 'boolean') {
    throw new Error(`Credencial da interface inválida em ${file}. Restaure o arquivo `
      + 'ou configure FRONTEND_PASSWORD_HASH no .env (node sync.js --hash-password).');
  }
  return value;
}

/**
 * Grava a credencial de forma atômica, em modo 0600.
 * @param {string} dir
 * @param {{passwordHash: string, mustChangePassword: boolean}} value
 */
function writeCredentials(dir, value) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, FILE_NAME);
  const temporary = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); }
    catch (cleanup) {
      throw new Error(`Falha ao gravar ${file}; o temporário ${temporary} ficou no disco `
        + `(${cleanup.message}). Apague-o à mão.`, { cause: error });
    }
    throw error;
  }
}

module.exports = { readCredentials, writeCredentials };
