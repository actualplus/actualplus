'use strict';
// @ts-check

/**
 * Cache das respostas das rotas de tela, por rota + mês.
 *
 * Existe porque o servidor recalculava a mesma resposta o dia todo: o
 * aparelho revalida cada tela que abre e aquece ~37 rotas a cada volta ao
 * app, enquanto o orçamento só muda nas sincronizações. Com o servidor a
 * ~250 ms de ida e volta, cada cálculo evitado (45–230 ms) e cada corpo que
 * não precisa viajar (ETag → 304) é tempo que o aparelho deixa de esperar.
 *
 * A resposta guardada vale enquanto a IMPRESSÃO dos dados não muda:
 *  - o contador `geracao` do banco único, que sobe em toda transação de
 *    escrita de dado (as tabelas de evento ficam de fora);
 *  - `mtime` + tamanho do banco do orçamento;
 *  - `mtime` + tamanho do `parameters.json` (configuração editável);
 *  - a data de hoje;
 *  - a geração em memória, que sobe ao fim de um pedido que escreveu por fora
 *    do banco (o SDK do orçamento grava o arquivo dele).
 * Impressão mudou ⇒ o cache inteiro sai. Cada entrada vale no máximo
 * `MAX_AGE_MS`: há veredito que depende da hora, não só do dia (frescor do
 * perfil financeiro), e o limite segura o atraso dele. Vencida sai do mapa na
 * consulta; o número de entradas tem teto (`MAX_ENTRIES`) porque meses
 * arbitrários criam chaves novas.
 *
 * Não há mais varredura do CACHE_DIR: eram dezenas de `stat` a cada pedido e
 * uma lista de exclusão que precisava ser lembrada a cada arquivo novo.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_AGE_MS = 30 * 60 * 1000;
// Meses arbitrários criam chaves novas; sem teto o Map só cresce até a
// impressão mudar. Ao entrar uma nova, a mais antiga sai.
const MAX_ENTRIES = 64;

/**
 * @typedef {{ body: string, etag: string, createdAt: number }} CachedResponse
 * @typedef {{
 *   cacheDir: string,
 *   dbPath: () => string|null,
 *   today: () => string,
 *   geracao?: () => number,
 *   now?: () => number,
 *   maxAgeMs?: number,
 *   maxEntries?: number,
 * }} ResponseCacheOptions
 */

/** @param {string} file @returns {string} */
function _statToken(file) {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.isDirectory() ? 'd' : st.size}`;
  } catch {
    return 'ausente';
  }
}

/** @param {string} body @returns {string} */
function etagOf(body) {
  return `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16)}"`;
}

/**
 * `If-None-Match` casa com a ETag? Tolera o `W/` e o sufixo que um proxy que
 * comprime acrescenta (o Caddy devolve `"…-zstd"` e o retira na volta).
 * @param {string|undefined} header @param {string} etag
 * @returns {boolean}
 */
function matchesEtag(header, etag) {
  if (!header) return false;
  return header.split(',').some((raw) => {
    const tag = raw.trim().replace(/^W\//, '').replace(/-(gzip|zstd|br)"$/, '"');
    return tag === etag || tag === '*';
  });
}

/**
 * @param {ResponseCacheOptions} opts
 */
function createResponseCache(opts) {
  const now = opts.now ?? Date.now;
  const maxAgeMs = opts.maxAgeMs ?? MAX_AGE_MS;
  const maxEntries = opts.maxEntries ?? MAX_ENTRIES;
  let generation = 0;
  let currentPrint = '';
  /** @type {Map<string, CachedResponse>} */
  let entries = new Map();
  /** @type {Map<string, Promise<CachedResponse>>} */
  const inFlight = new Map();

  /**
   * Guarda a entrada no fim da fila e descarta a mais antiga se passou do teto.
   * @param {string} key @param {CachedResponse} entry
   */
  function remember(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  /** @returns {string} */
  function fingerprint() {
    const db = opts.dbPath();
    return [
      `g${generation}`,
      `geracao=${opts.geracao ? opts.geracao() : 0}`,
      opts.today(),
      `db=${db ? _statToken(db) : 'ausente'}`,
      `cfg=${_statToken(path.join(opts.cacheDir, 'parameters.json'))}`,
    ].join('|');
  }

  /**
   * Resposta da chave sob os dados de agora: guardada se ainda vale, senão
   * calculada (uma vez só, mesmo com pedidos simultâneos). Erro não é guardado,
   * nem a resposta que `store()` recusa (parcial: o pedido seguinte recalcula).
   * @param {string} key @param {() => Promise<string>} build corpo JSON
   * @param {{ store?: () => boolean }} [opts] `store` é consultado após o `build`
   * @returns {Promise<CachedResponse>}
   */
  function get(key, build, opts = {}) {
    const print = fingerprint();
    if (print !== currentPrint) {
      currentPrint = print;
      entries = new Map();
    }
    const hit = entries.get(key);
    if (hit && now() - hit.createdAt < maxAgeMs) return Promise.resolve(hit);
    // Vencida não fica no mapa à espera da próxima troca de impressão.
    if (hit) entries.delete(key);
    const flightKey = `${print}\n${key}`;
    const pending = inFlight.get(flightKey);
    if (pending) return pending;
    const work = build().then((body) => {
      const entry = { body, etag: etagOf(body), createdAt: now() };
      if (currentPrint === print && (!opts.store || opts.store())) remember(key, entry);
      return entry;
    }).finally(() => inFlight.delete(flightKey));
    inFlight.set(flightKey, work);
    return work;
  }

  return {
    get,
    /** Os dados mudaram por um caminho que a impressão não vê (escrita no
     * orçamento pelo SDK, por exemplo). */
    bump() { generation++; },
  };
}

module.exports = { createResponseCache, etagOf, matchesEtag, MAX_AGE_MS };
