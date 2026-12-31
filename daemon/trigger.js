'use strict';
// @ts-check
// daemon-trigger.js — read/write/watch do arquivo trigger.json no cache dir.
//
// Modelo single-slot: CLI escreve trigger.json, daemon consome (move para
// trigger-done.json com result). Simples e suficiente para uso CLI manual.
// Para fluxo de produção com fila (HTTP, múltiplos clientes), evoluir para
// triggers/<timestamp>.json.

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { CACHE_DIR } = require('../lib/utils.js');

const TRIGGER_FILE      = path.join(CACHE_DIR, 'trigger.json');
const TRIGGER_DONE_FILE = path.join(CACHE_DIR, 'trigger-done.json');
const RESULT_TTL_MS = 45 * 60 * 1000;
const recentResults = new Map();

function pruneResults() {
  const cutoff = Date.now() - RESULT_TTL_MS;
  for (const [id, entry] of recentResults) {
    if (entry.completedAt > cutoff) break;
    recentResults.delete(id);
  }
}

/** @param {string} id */
function readTriggerResult(id) {
  pruneResults();
  return recentResults.get(id)?.result ?? null;
}

const VALID_TYPES = new Set([
  'force-sync',
  'import-pluggy',
  'account-import',
  'force-actual-sync',
  'force-openfinance-extract',
  'force-morning-email',
  'force-monthly-email',
  'force-budget-email',
  'force-daily-email',
  'force-weekly-email',
  'force-big4-email',
  'force-monthly-spending',
  'force-annual-review-email',
  'monthly-email-of',
]);

/**
 * Escreve um trigger. CLI usa para pedir trabalho ao daemon. Cada escrita
 * embute um `id` único (16 hex) para detectar clobber race com triggers
 * concorrentes — ver markTriggerDone.
 * @param {string} type — um dos VALID_TYPES
 * @param {object} [args]
 */
function writeTrigger(type, args = {}) {
  if (!VALID_TYPES.has(type)) {
    throw new Error(`Trigger type inválido: ${type}`);
  }
  const payload = {
    id:          crypto.randomBytes(8).toString('hex'),
    type,
    args,
    requestedAt: new Date().toISOString(),
    requestedBy: process.pid,
  };
  // Escrita atômica: tmp + rename.
  const tmp = TRIGGER_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, TRIGGER_FILE);
  return payload.id;
}

/**
 * Lê o trigger pendente, se houver. Retorna null se ausente ou malformado.
 * @returns {{id:string, type:string, args:object, requestedAt:string, requestedBy:number}|null}
 */
function readTrigger() {
  if (!fs.existsSync(TRIGGER_FILE)) return null;
  try {
    const raw = fs.readFileSync(TRIGGER_FILE, 'utf-8');
    const obj = JSON.parse(raw);
    if (!obj || typeof obj.type !== 'string' || !VALID_TYPES.has(obj.type)) return null;
    // Auto-assign id if missing (e.g. trigger written manually without writeTrigger()).
    // Persist it atomically so markTriggerDone's race guard can compare and unlink.
    if (!obj.id) {
      obj.id = crypto.randomBytes(8).toString('hex');
      const tmp = TRIGGER_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
      fs.renameSync(tmp, TRIGGER_FILE);
    }
    return {
      id:          obj.id,
      type:        obj.type,
      args:        obj.args || {},
      requestedAt: obj.requestedAt,
      requestedBy: obj.requestedBy,
    };
  } catch { return null; }
}

/**
 * Marca o trigger como processado: move trigger.json → trigger-done.json com
 * o resultado anexado. Idempotente — se trigger.json não existe, no-op.
 *
 * Race guard: se `processedId` for fornecido, só unlinka trigger.json se o
 * id no disco bater com o id processado. Caso um trigger concorrente (B)
 * tenha sobrescrito o slot durante o processamento de A, o slot de B é
 * preservado e nada é escrito em trigger-done.json (o done de A é descartado
 * — o usuário pode re-rodar `--force-*` se quiser saber do resultado).
 * @param {string|undefined} processedId  id lido por readTrigger() antes de iniciar.
 * @param {{status:'ok'|'error', durationMs:number, error?:string}} result
 */
function markTriggerDone(processedId, result) {
  if (!fs.existsSync(TRIGGER_FILE)) return;
  if (!processedId) return;
  let original = {};
  try { original = JSON.parse(fs.readFileSync(TRIGGER_FILE, 'utf-8')); } catch {}
  if (original.id !== processedId) return;
  const final = { ...original, result, completedAt: new Date().toISOString() };
  // Quem observa o arquivo nunca pode ler o JSON pela metade.
  const tmp = `${TRIGGER_DONE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(final, null, 2));
  fs.renameSync(tmp, TRIGGER_DONE_FILE);
  fs.unlinkSync(TRIGGER_FILE);
  pruneResults();
  recentResults.set(processedId, { result, completedAt: Date.now() });
}

/**
 * Remove trigger pendente sem processar (limpeza manual).
 */
function clearTrigger() {
  if (fs.existsSync(TRIGGER_FILE)) fs.unlinkSync(TRIGGER_FILE);
}

/**
 * Observa criação/modificação de TRIGGER_FILE. Chama `callback()` em cada
 * evento. Retorna um função de cleanup que para de observar.
 *
 * Usa fs.watch nativo (sem dependências). Pode emitir múltiplos eventos
 * para uma única escrita atômica — callback deve ser idempotente (chamar
 * readTrigger() para decidir se há trabalho real).
 * @param {() => void} callback
 * @returns {() => void}
 */
function watchTrigger(callback) {
  const watcher = fs.watch(CACHE_DIR, (eventType, filename) => {
    if (filename === 'trigger.json') callback();
  });
  return () => watcher.close();
}

module.exports = {
  TRIGGER_FILE,
  TRIGGER_DONE_FILE,
  VALID_TYPES,
  writeTrigger,
  readTrigger,
  readTriggerResult,
  markTriggerDone,
  clearTrigger,
  watchTrigger,
};
