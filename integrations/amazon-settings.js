// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createTokenStore, temSegredo, limparConexao } = require('./mercado-livre-store');
const { encryptionKey } = require('./encryption-key');
const { createAmazon } = require('./amazon');

const NAME = 'amazon';
const KEY_OPTIONS = { name: NAME, tabela: 'amazon_secrets', error: 'AMAZON_STORAGE_ERROR' };
const STORE_OPTIONS = { namespace: NAME, kinds: ['session'], error: 'AMAZON_STORAGE_ERROR' };

/** Remove a sessão do banco e a chave da integração; recupera chave perdida ou
 * dados corrompidos. Os arquivos legados ficam onde estão.
 * @param {string} dir */
function wipe(dir) {
  try {
    try { fs.unlinkSync(path.join(dir, `${NAME}.key`)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    limparConexao(dir, NAME);
  } catch { throw new Error('AMAZON_STORAGE_ERROR'); }
}

/** Sessão da instalação, cifrada em `amazon_secrets` com `<dir>/amazon.key`.
 * @param {string} dir */
function createSessionStore(dir) {
  const open = create => {
    const key = encryptionKey(dir, create, KEY_OPTIONS);
    try {
      return createTokenStore(dir, key, 'session', STORE_OPTIONS);
    } catch (error) {
      throw new Error(error.message === 'MELI_CONFIG_INVALID' ? 'AMAZON_STORAGE_ERROR' : error.message);
    }
  };
  return {
    read: () => (temSegredo(dir, NAME, 'session') ? open(false).read() : null),
    write: value => open(true).write(value),
    clear: () => wipe(dir),
  };
}

/** @param {string} dir @param {{fetchImpl?: typeof fetch, now?: () => number, limits?: any}} [options] */
function createAmazonManager(dir, options = {}) {
  return createAmazon({ store: createSessionStore(dir), ...options });
}

module.exports = { createAmazonManager };
