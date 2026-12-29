'use strict';
// Retrato lógico dos arquivos de estado da instalação: o que mudou entre dois retratos.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

/** Medição de tempo das próprias requisições, gravada por temporizador. */
const TELEMETRIA = /^telemetr/;

const hash = value => crypto.createHash('sha256').update(value).digest('hex');

/** Conteúdo lógico: checkpoint e `-shm` mudam os bytes sem mudar o dado. */
function conteudoDoBanco(file) {
  const db = new Database(file, { readonly: true });
  try {
    const tabelas = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    return hash(JSON.stringify(tabelas.filter(t => !TELEMETRIA.test(t.name))
      .map(t => [t.name, db.prepare(`SELECT * FROM "${t.name}"`).all()])));
  } finally { db.close(); }
}

/** @returns {Record<string, string>} */
function retrato() {
  const root = process.env.ACTUALPLUS_CACHE_DIR;
  /** @type {Record<string, string>} */
  const arquivos = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || /-(wal|shm|journal)$/.test(full)) continue;
    arquivos[path.relative(root, full)] = full.endsWith('.sqlite')
      ? conteudoDoBanco(full) : hash(fs.readFileSync(full));
  }
  return arquivos;
}

/** @param {Record<string, string>} antes @param {Record<string, string>} depois */
const mudancas = (antes, depois) => Object.keys({ ...antes, ...depois }).filter(file => antes[file] !== depois[file]);

module.exports = { TELEMETRIA, retrato, mudancas };
