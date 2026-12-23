'use strict';
// @ts-check
/**
 * one-off-safety.js — rede de segurança compartilhada pelos scripts de manutenção
 * que escrevem no orçamento.
 *
 * Existe porque backup é código crítico de segurança e duplicá-lo é pior que
 * abstraí-lo cedo: duas cópias divergem, e um backup que divergiu é pior que
 * backup nenhum — dá a sensação de proteção sem a proteção. Os scripts que o
 * usam apagam ou reescrevem centenas de lançamentos reais, e o rollback depende
 * inteiramente deste arquivo.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

/** Nome datado em `backups/`. @param {string} nome @param {string} tag */
function _backupPath(nome, tag) {
  const carimbo = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(config.CACHE_DIR, 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${nome}.${tag}.${carimbo}.bak`);
}

/**
 * Núcleo compartilhado: copia `origem` para `backups/` com carimbo e confere
 * o tamanho — ver backupBudgetDb.
 * @param {string} origem caminho do arquivo a copiar
 * @param {string} tag identificador da operação, entra no nome do arquivo
 * @returns {string} caminho do backup gravado
 */
function _backupFile(origem, tag) {
  const destino = _backupPath(path.basename(origem), tag);
  fs.copyFileSync(origem, destino);
  const tamOrigem = fs.statSync(origem).size;
  const tamCopia = fs.statSync(destino).size;
  if (tamCopia !== tamOrigem) {
    throw new Error(`backup incompleto (${tamCopia} != ${tamOrigem} bytes) — abortando`);
  }
  return destino;
}

/**
 * Copia o banco do orçamento antes de qualquer escrita e **confere o tamanho**.
 *
 * A conferência não é zelo: `copyFileSync` pode devolver sem erro num disco
 * cheio, e um backup truncado só se revela na hora de restaurar, quando já não
 * há o que restaurar.
 *
 * **O backup vai para FORA da pasta do orçamento, e isso é load-bearing.** A
 * primeira versão gravava ao lado do `db.sqlite`; o `downloadBudget` do SDK
 * apaga e recria essa pasta inteira a cada carga, então os backups do reset
 * pré-2026 e da faxina de consistência sumiram poucas horas depois de criados —
 * descobertos ausentes justamente quando foram procurados. Backup que a
 * próxima execução apaga não é backup.
 *
 * @param {string} dbPath caminho do db.sqlite do orçamento
 * @param {string} tag identificador da operação, entra no nome do arquivo
 * @returns {string} caminho do backup gravado
 */
function backupBudgetDb(dbPath, tag) {
  return _backupFile(dbPath, tag);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * Verifica que o backup físico é uma cópia completa e um SQLite íntegro.
 * A abertura readonly com fileMustExist impede que um caminho errado crie um
 * banco vazio que passaria por engano como backup.
 *
 * @param {string} sourcePath
 * @param {string} backupPath
 * @returns {{path: string, size: number, sha256: string, integrity: 'ok'}}
 */
function verifyBudgetBackup(sourcePath, backupPath) {
  const sourceSize = fs.statSync(sourcePath).size;
  const copySize = fs.statSync(backupPath).size;
  if (sourceSize <= 0 || copySize <= 0 || sourceSize !== copySize) {
    throw new Error(`backup incompleto (${copySize} != ${sourceSize} bytes) — abortando`);
  }
  const sourceSha256 = sha256File(sourcePath);
  const copySha256 = sha256File(backupPath);
  if (sourceSha256 !== copySha256) throw new Error('backup SHA-256 divergente — abortando');

  const db = new Database(backupPath, { readonly: true, fileMustExist: true });
  let integrity;
  try {
    integrity = db.pragma('integrity_check', { simple: true });
  } finally {
    db.close();
  }
  if (integrity !== 'ok') throw new Error(`backup SQLite sem integridade: ${String(integrity)}`);
  return { path: backupPath, size: copySize, sha256: copySha256, integrity: 'ok' };
}

/**
 * Mesma rede de segurança para o estado do Actual+, que os scripts de backfill
 * reescrevem: o documento `state` sai do banco para um JSON datado em `backups/`.
 *
 * @param {string} tag identificador da operação, entra no nome do arquivo
 * @returns {string} caminho do backup gravado
 */
function backupStateFile(tag) {
  const { loadState } = require('../lib/state.js');
  const destino = _backupPath('state.json', tag);
  fs.writeFileSync(destino, JSON.stringify(loadState()), { mode: 0o600, flag: 'wx' });
  return destino;
}

const RETENTION_DAYS = 30;
const KEEP_NEWEST = 3;
// Só os nomes que backupBudgetDb e backupStateFile geram.
const BACKUP_NAME = /^(db\.sqlite|state\.json)\.(.+)\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.bak$/;

/**
 * Apaga backups (e o `.manifest.json` ao lado) com mais de RETENTION_DAYS,
 * mantendo sempre os KEEP_NEWEST mais recentes de cada arquivo de origem. Os
 * das aplicações de regras (`pre-import-rules-*`) ficam de fora: a retenção
 * deles depende do status da aplicação (actual/import-rules/backup.js).
 *
 * @param {{backupDir?: string, now?: Date}} [opts]
 * @returns {{files: number}}
 */
function pruneOneOffBackups({ backupDir = path.join(config.CACHE_DIR, 'backups'), now = new Date() } = {}) {
  if (!fs.existsSync(backupDir)) return { files: 0 };
  const names = new Set(fs.readdirSync(backupDir));
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString().replace(/[:.]/g, '-');
  const backups = [...names].map(name => BACKUP_NAME.exec(name))
    .filter(match => match !== null && !match[2].startsWith('pre-import-rules-'))
    .map(match => ({ name: match[0], source: match[1], stamp: match[3] }))
    .sort((left, right) => right.stamp.localeCompare(left.stamp));
  const seen = {};
  let files = 0;
  for (const { name, source, stamp } of backups) {
    seen[source] = (seen[source] || 0) + 1;
    if (seen[source] <= KEEP_NEWEST || stamp >= cutoff) continue;
    for (const file of [name, `${name}.manifest.json`].filter(item => names.has(item))) {
      fs.unlinkSync(path.join(backupDir, file));
      files++;
    }
  }
  return { files };
}

module.exports = { backupBudgetDb, backupStateFile, verifyBudgetBackup, pruneOneOffBackups };
