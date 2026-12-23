'use strict';
// @ts-check

const { randomUUID } = require('node:crypto');

// Cache curto do snapshot lido pela rota de detalhes. A tela busca os detalhes
// em lotes de 100; sem cache cada lote relê pagantes, grupos, regras,
// agendamentos e todo o histórico. Toda mutação da Automação chama
// `invalidateSnapshotCache`; o TTL cobre edições feitas fora desta rota.

// Além do cache, guarda o último snapshot lido com o gate do SDK livre, só para
// a tela continuar abrindo durante a sincronização, quando o SDK e o banco estão
// em uso por outro dono e não podem ser lidos. Ele não expira nem é invalidado
// por mutações, e nunca serve para aplicar: só para exibir detalhes.

const SNAPSHOT_TTL_MS = 15_000;

/** @type {{read: Function, value: any, expiresAt: number} | null} */
let entry = null;

/** @type {{read: Function, value: any} | null} */
let lastValid = null;

const snapshotRevisions = new WeakMap();

function isSnapshotObject(value) {
  return value !== null && typeof value === 'object';
}

function snapshotRevision(snapshot) {
  return isSnapshotObject(snapshot) ? snapshotRevisions.get(snapshot) : undefined;
}

/**
 * Lê o snapshot pela função indicada, reaproveitando o último dentro do TTL.
 * @param {(options: {api: any, now: Date}) => Promise<any>} read
 * @param {{api: any}} options
 */
async function readCachedSnapshot(read, { api }) {
  const nowMs = Date.now();
  if (entry && entry.read === read && nowMs < entry.expiresAt) return entry.value;
  entry = null;
  const value = await read({ api, now: new Date(nowMs) });
  if (!isSnapshotObject(value)) return value;
  snapshotRevisions.set(value, randomUUID());
  entry = { read, value, expiresAt: nowMs + SNAPSHOT_TTL_MS };
  lastValid = { read, value };
  return value;
}

/**
 * Último snapshot lido com o gate livre pela função indicada, ou null.
 * Só leitura: quem chama não pode usá-lo para decidir uma escrita.
 * @param {Function} read
 */
function readLastValidSnapshot(read) {
  return lastValid && lastValid.read === read ? lastValid.value : null;
}

/**
 * Renova o último válido sem esperar: com o gate do SDK livre lê e guarda o
 * snapshot; com outro dono, mantém o anterior. Falha vira aviso, nunca exceção,
 * para não derrubar nem atrasar a partida ou o fim do tick.
 * @param {{
 *   read: (options: {api: any, now: Date}) => Promise<any>,
 *   tryAcquireSdk: () => (() => void) | null,
 *   loadActualAPI: () => Promise<any>,
 *   warn: (message: string) => void,
 * }} options
 * @returns {Promise<boolean>} true quando o snapshot foi renovado
 */
async function refreshLastValidSnapshot({ read, tryAcquireSdk, loadActualAPI, warn }) {
  const release = tryAcquireSdk();
  if (!release) return false;
  try {
    const api = await loadActualAPI();
    entry = null;
    return isSnapshotObject(await readCachedSnapshot(read, { api }));
  } catch (error) {
    warn(`⚠️  Snapshot da Automação não renovado: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    release();
  }
}

function invalidateSnapshotCache() {
  entry = null;
}

module.exports = {
  readCachedSnapshot, refreshLastValidSnapshot, readLastValidSnapshot, invalidateSnapshotCache,
  snapshotRevision, SNAPSHOT_TTL_MS,
};
