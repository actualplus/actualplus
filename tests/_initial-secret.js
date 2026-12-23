// @ts-check
'use strict';
const fs = require('node:fs');
const config = require('../config/config');
const { startFrontend } = require('../daemon/frontend-bootstrap');

/**
 * Sobe a interface capturando o log de arranque e extrai a senha inicial que o
 * daemon mostra só ali.
 * @param {{ fresh?: boolean }} [options] `fresh: false` mantém a credencial já gravada (reinício).
 * @returns {Promise<{ stop: () => Promise<void>, secret: string, log: string }>}
 */
async function startFrontendWithSecret({ fresh = true } = {}) {
  if (fresh) {
    // Instalação nova: sem credencial gravada, o daemon gera outro segredo.
    fs.rmSync(`${config.CACHE_DIR}/frontend-credentials.json`, { force: true });
    config.reloadParameters();
  }
  const original = process.stderr.write;
  let log = '';
  process.stderr.write = /** @type {any} */ ((chunk) => { log += String(chunk); return true; });
  /** @type {any} */
  let stop = null;
  try { stop = await startFrontend(); } finally { process.stderr.write = original; }
  return { stop, log, secret: (log.match(/senha inicial (\S+)/) ?? [])[1] ?? '' };
}

module.exports = { startFrontendWithSecret };
