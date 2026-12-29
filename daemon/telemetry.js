'use strict';
// @ts-check

/**
 * Telemetria do app: quanto o servidor leva por rota, o que o aparelho sente
 * (rede × servidor, conexão nova, protocolo), quanto o cache poupa, quanto
 * demora até a tela ter dados, quantas vezes o servidor saiu de alcance e se a
 * sonda de alcance abriu conexão nova (na volta ao app é ela que paga o
 * handshake; as rotas chegam reaproveitando a conexão).
 *
 * Existe porque, em 01/10/2026, responder "que ganho terei com o cache?" exigiu
 * medir tudo à mão: ida e volta ~245 ms até o servidor (distância, não relay),
 * conexão nova ~750 ms, servidor de 2 a 390 ms por rota. Nada disso ficava.
 *
 * Só números: rota (caminho, sem query), tempos, contagens, bytes, protocolo e
 * o tipo de aparelho. Nenhum valor, nome ou descrição — o lote do aparelho
 * passa por allowlist estrita (`parseBatch`) e o que não cabe nela é 400.
 *
 * Guardado por dia, 7 dias, em tabelas de contadores/histogramas do banco único
 * (`db/migrations/003-telemetria.sql`). Tempo vira histograma de faixas fixas:
 * soma entre dias e aparelhos e dá mediana e p95.
 */

/**
 * @typedef {{ n: number, sumMs: number, maxMs: number, hist: number[] }} TelemetryHist
 * @typedef {{ total: TelemetryHist, net: TelemetryHist, newConn: number, reused: number,
 *   protocols: Record<string, number> }} TelemetryClientRoute
 * @typedef {{ outages: number, outageMs: number, maxOutageMs: number }} TelemetryReach
 * @typedef {{ newConn: number, reused: number, connect: TelemetryHist }} TelemetryProbe
 * @typedef {{ client: Record<string, TelemetryClientRoute>,
 *   cache: Record<string, { hit: number, miss: number }>,
 *   paint: Record<string, { cache: TelemetryHist, net: TelemetryHist }>,
 *   reach: TelemetryReach, probe?: TelemetryProbe }} TelemetryParts
 * @typedef {TelemetryParts & { device: string }} TelemetryBatch
 * @typedef {TelemetryParts & { batches: number }} TelemetryDevice
 * @typedef {{ server: Record<string, TelemetryHist & { bytes: number }>,
 *   devices: Record<string, TelemetryDevice> }} TelemetryDay
 * @typedef {{ schemaVersion: number, days: Record<string, TelemetryDay> }} TelemetryDocument
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/config.js');
const { getDb, openDatabase } = require('../lib/db.js');
const { todayISO, todayMonth } = require('../lib/format-shared.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'telemetry.json');
/** Limites superiores das faixas, em ms; a última faixa é "acima de 5 s". */
const BUCKETS_MS = [25, 50, 100, 200, 300, 500, 750, 1000, 1500, 2500, 5000];
const RETENTION_DAYS = 7;
const FLUSH_DELAY_MS = 30_000;
const DEVICES = new Set(['iphone', 'desktop', 'outro']);
/** Rotas que não medem tela nenhuma: a sonda de alcance, polls e a própria telemetria. */
const UNTIMED = new Set(['/api/health', '/api/ping', '/api/logs', '/api/telemetry', '/api/trigger-status']);
/** Recortes de `/api/horizonte?recorte=` medidos à parte: os que daemon/http.js reconhece. */
const HORIZONTE_RECORTES = ['seguranca', 'evolucao'];
const ROUTE_RE = new RegExp('^/api/(?:[a-z0-9/-]{1,60}|horizonte\\?recorte=(?:'
  + HORIZONTE_RECORTES.join('|') + '))( · outro mês)?$');
const PAGE_RE = /^\/[a-z-]{0,30}$/;
const PROTOCOL_RE = /^[a-z0-9./-]{1,16}$/;
const MAX_KEYS = 80;
const MAX_COUNT = 1e7;
const MAX_MS = 1e9;

// ─── HISTOGRAMA ──────────────────────────────────────────────────────────────

/** @returns {TelemetryHist} */
function emptyHist() {
  return { n: 0, sumMs: 0, maxMs: 0, hist: Array.from({ length: BUCKETS_MS.length + 1 }, () => 0) };
}

/** @param {TelemetryHist} h @param {number} ms */
function addSample(h, ms) {
  const v = Math.max(0, ms);
  let i = BUCKETS_MS.findIndex(limit => v <= limit);
  if (i < 0) i = BUCKETS_MS.length;
  h.hist[i]++;
  h.n++;
  h.sumMs += v;
  h.maxMs = Math.max(h.maxMs, v);
}

/** @param {TelemetryHist} into @param {TelemetryHist} from */
function mergeHist(into, from) {
  into.n += from.n;
  into.sumMs += from.sumMs;
  into.maxMs = Math.max(into.maxMs, from.maxMs);
  from.hist.forEach((c, i) => { into.hist[i] += c; });
}

/**
 * Percentil interpolado dentro da faixa — a faixa sozinha diria "até 500 ms"
 * para tudo entre 300 e 500. Nunca passa do máximo observado.
 * @param {TelemetryHist} h @param {number} p entre 0 e 1
 * @returns {number|null}
 */
function percentile(h, p) {
  if (!h.n) return null;
  // Posição da amostra (1..n); dentro da faixa, a k-ésima de c fica a k/c do caminho.
  const alvo = Math.max(1, Math.ceil(p * h.n));
  let acumulado = 0;
  for (let i = 0; i < h.hist.length; i++) {
    const c = h.hist[i];
    if (acumulado + c >= alvo) {
      const lo = i === 0 ? 0 : BUCKETS_MS[i - 1];
      const hi = i < BUCKETS_MS.length ? BUCKETS_MS[i] : h.maxMs;
      return Math.round(Math.min(h.maxMs, lo + ((alvo - acumulado) / c) * (hi - lo)));
    }
    acumulado += c;
  }
  return Math.round(h.maxMs);
}

/**
 * Chave de medição. Da query só entram o mês, como "o corrente" × "outro mês",
 * e o recorte conhecido do Horizonte, que é outra montagem. Parâmetro livre
 * nunca entra na chave.
 * @param {string} pathname @param {URLSearchParams} query @param {string} [current]
 */
function routeKey(pathname, query, current = todayMonth()) {
  const recorte = query.get('recorte') ?? '';
  const route = pathname === '/api/horizonte' && HORIZONTE_RECORTES.includes(recorte)
    ? `${pathname}?recorte=${recorte}` : pathname;
  const month = query.get('month');
  return month && month !== current ? `${route} · outro mês` : route;
}

/** @param {string} method @param {string} pathname */
function isTimed(method, pathname) {
  return method === 'GET' && pathname.startsWith('/api/') && !UNTIMED.has(pathname);
}

// ─── ALLOWLIST DO LOTE DO APARELHO ───────────────────────────────────────────

/** @param {unknown} v @returns {v is Record<string, any>} */
function isRecord(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** @param {unknown} v @param {number} max */
function isCount(v, max = MAX_COUNT) {
  return Number.isInteger(v) && /** @type {number} */ (v) >= 0 && /** @type {number} */ (v) <= max;
}

/** @param {unknown} v */
function isMs(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_MS;
}

/** @param {Record<string, any>} obj @param {string[]} keys */
function hasOnly(obj, keys) {
  return Object.keys(obj).every(k => keys.includes(k));
}

/** @param {unknown} v @returns {TelemetryHist} */
function parseHist(v) {
  if (!isRecord(v) || !hasOnly(v, ['n', 'sumMs', 'maxMs', 'hist'])) {
    throw new TypeError('histograma');
  }
  const faixasOk = Array.isArray(v.hist) && v.hist.length === BUCKETS_MS.length + 1
    && v.hist.every(c => isCount(c));
  const ok = isCount(v.n) && isMs(v.sumMs) && isMs(v.maxMs)
    && faixasOk && v.hist.reduce((a, c) => a + c, 0) === v.n;
  if (!ok) throw new TypeError('histograma');
  return { n: v.n, sumMs: v.sumMs, maxMs: v.maxMs, hist: [...v.hist] };
}

/**
 * Mapa chave → valor validado; chave fora do padrão ou mapa grande demais é 400.
 * @template T
 * @param {unknown} v @param {RegExp} keyRe @param {(x: unknown) => T} parseValue
 * @returns {Record<string, T>}
 */
function parseMap(v, keyRe, parseValue) {
  if (v === undefined) return {};
  if (!isRecord(v) || Object.keys(v).length > MAX_KEYS) throw new TypeError('mapa');
  /** @type {Record<string, T>} */
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (!keyRe.test(k)) throw new TypeError(`chave ${k.slice(0, 40)}`);
    out[k] = parseValue(x);
  }
  return out;
}

/** @param {unknown} v @returns {TelemetryClientRoute} */
function parseClientRoute(v) {
  if (!isRecord(v) || !hasOnly(v, ['total', 'net', 'newConn', 'reused', 'protocols'])) {
    throw new TypeError('rota do aparelho');
  }
  if (!isCount(v.newConn) || !isCount(v.reused)) throw new TypeError('conexões');
  const protocols = parseMap(v.protocols, PROTOCOL_RE, c => {
    if (!isCount(c)) throw new TypeError('protocolo');
    return /** @type {number} */ (c);
  });
  if (Object.keys(protocols).length > 6) throw new TypeError('protocolos');
  return {
    total: parseHist(v.total), net: parseHist(v.net),
    newConn: v.newConn, reused: v.reused, protocols,
  };
}

/** @param {unknown} v @returns {{hit: number, miss: number}} */
function parseCache(v) {
  if (!isRecord(v) || !hasOnly(v, ['hit', 'miss']) || !isCount(v.hit) || !isCount(v.miss)) {
    throw new TypeError('cache');
  }
  return { hit: v.hit, miss: v.miss };
}

/** @param {unknown} v @returns {{cache: TelemetryHist, net: TelemetryHist}} */
function parsePaint(v) {
  if (!isRecord(v) || !hasOnly(v, ['cache', 'net'])) throw new TypeError('tela');
  return { cache: parseHist(v.cache), net: parseHist(v.net) };
}

/** @param {unknown} v @returns {TelemetryReach} */
function parseReach(v) {
  if (v === undefined) return emptyReach();
  const ok = isRecord(v) && hasOnly(v, ['outages', 'outageMs', 'maxOutageMs'])
    && isCount(v.outages) && isMs(v.outageMs) && isMs(v.maxOutageMs);
  if (!ok) throw new TypeError('alcance');
  return { outages: v.outages, outageMs: v.outageMs, maxOutageMs: v.maxOutageMs };
}

/**
 * Sonda de alcance: conexão nova × reaproveitada e, nas novas, TCP + TLS. Lote
 * sem ela é de aparelho com o JS anterior no cache.
 * @param {unknown} v @returns {TelemetryProbe}
 */
function parseProbe(v) {
  if (v === undefined) return emptyProbe();
  if (!isRecord(v) || !hasOnly(v, ['newConn', 'reused', 'connect'])) throw new TypeError('sonda');
  if (!isCount(v.newConn) || !isCount(v.reused)) throw new TypeError('sonda');
  const connect = parseHist(v.connect);
  if (connect.n !== v.newConn) throw new TypeError('sonda');
  return { newConn: v.newConn, reused: v.reused, connect };
}

/**
 * Valida o lote do aparelho campo a campo. Lança `TypeError` em qualquer coisa
 * fora da allowlist — inclusive campo a mais: é assim que nada além de números
 * chega ao disco.
 * @param {unknown} body
 * @returns {TelemetryBatch}
 */
function parseBatch(body) {
  if (!isRecord(body)
    || !hasOnly(body, ['device', 'client', 'cache', 'paint', 'reach', 'probe'])) {
    throw new TypeError('lote');
  }
  if (!DEVICES.has(body.device)) throw new TypeError('aparelho');
  return {
    device: body.device,
    client: parseMap(body.client, ROUTE_RE, parseClientRoute),
    cache: parseMap(body.cache, ROUTE_RE, parseCache),
    paint: parseMap(body.paint, PAGE_RE, parsePaint),
    reach: parseReach(body.reach),
    probe: parseProbe(body.probe),
  };
}

// ─── DOCUMENTO ───────────────────────────────────────────────────────────────

/** @returns {TelemetryReach} */
function emptyReach() { return { outages: 0, outageMs: 0, maxOutageMs: 0 }; }

/** @returns {TelemetryProbe} */
function emptyProbe() { return { newConn: 0, reused: 0, connect: emptyHist() }; }

/** @returns {TelemetryDevice} */
function emptyDevice() {
  return { batches: 0, client: {}, cache: {}, paint: {}, reach: emptyReach(), probe: emptyProbe() };
}

/** @returns {TelemetryDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, days: {} }; }

/**
 * Soma rotas, cache, telas, alcance e sonda de `from` em `into` (lote ou aparelho já somado).
 * @param {TelemetryDevice} into @param {TelemetryParts} batch
 */
function mergeParts(into, batch) {
  for (const [route, r] of Object.entries(batch.client)) {
    const cur = into.client[route] ??= {
      total: emptyHist(), net: emptyHist(), newConn: 0, reused: 0, protocols: {},
    };
    mergeHist(cur.total, r.total);
    mergeHist(cur.net, r.net);
    cur.newConn += r.newConn;
    cur.reused += r.reused;
    for (const [p, c] of Object.entries(r.protocols)) {
      cur.protocols[p] = (cur.protocols[p] ?? 0) + c;
    }
  }
  for (const [route, c] of Object.entries(batch.cache)) {
    const cur = into.cache[route] ??= { hit: 0, miss: 0 };
    cur.hit += c.hit;
    cur.miss += c.miss;
  }
  for (const [page, p] of Object.entries(batch.paint)) {
    const cur = into.paint[page] ??= { cache: emptyHist(), net: emptyHist() };
    mergeHist(cur.cache, p.cache);
    mergeHist(cur.net, p.net);
  }
  into.reach.outages += batch.reach.outages;
  into.reach.outageMs += batch.reach.outageMs;
  into.reach.maxOutageMs = Math.max(into.reach.maxOutageMs, batch.reach.maxOutageMs);
  // Dia gravado antes de a sonda ser medida não tem `probe`.
  if (batch.probe) {
    const probe = into.probe ??= emptyProbe();
    probe.newConn += batch.probe.newConn;
    probe.reused += batch.probe.reused;
    mergeHist(probe.connect, batch.probe.connect);
  }
}

/** @param {unknown} v @returns {v is TelemetryDocument} */
function isDocument(v) {
  return isRecord(v) && v.schemaVersion === SCHEMA_VERSION && isRecord(v.days)
    && Object.keys(v.days).every(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
}

/** Mantém só os últimos `RETENTION_DAYS` dias. @param {TelemetryDocument} doc */
function prune(doc) {
  const keep = Object.keys(doc.days).sort().slice(-RETENTION_DAYS);
  for (const d of Object.keys(doc.days)) if (!keep.includes(d)) delete doc.days[d];
}

// ─── RESUMO ──────────────────────────────────────────────────────────────────

/** @param {TelemetryHist} h */
function histSummary(h) {
  return {
    n: h.n,
    avgMs: h.n ? Math.round(h.sumMs / h.n) : null,
    p50Ms: percentile(h, 0.5),
    p95Ms: percentile(h, 0.95),
    maxMs: h.n ? Math.round(h.maxMs) : null,
  };
}

/** @param {number} part @param {number} total */
function pct(part, total) { return total ? Math.round((part / total) * 100) : null; }

/** @param {TelemetryProbe} p */
function probeSummary(p) {
  return {
    n: p.newConn + p.reused, newConnPct: pct(p.newConn, p.newConn + p.reused),
    connect: histSummary(p.connect),
  };
}

/** @param {TelemetryDevice} dev */
function deviceSummary(dev) {
  const net = emptyHist();
  const paintCache = emptyHist();
  const paintNet = emptyHist();
  /** @type {Record<string, number>} */
  const protocols = {};
  let newConn = 0;
  let reused = 0;
  const routes = Object.entries(dev.client).map(([route, r]) => {
    mergeHist(net, r.net);
    newConn += r.newConn;
    reused += r.reused;
    for (const [p, c] of Object.entries(r.protocols)) protocols[p] = (protocols[p] ?? 0) + c;
    const c = dev.cache[route];
    return {
      route, ...histSummary(r.total), netP50Ms: percentile(r.net, 0.5),
      newConnPct: pct(r.newConn, r.newConn + r.reused),
      cacheHitPct: c ? pct(c.hit, c.hit + c.miss) : null,
    };
  }).sort((a, b) => b.n - a.n);
  for (const p of Object.values(dev.paint)) {
    mergeHist(paintCache, p.cache);
    mergeHist(paintNet, p.net);
  }
  return {
    batches: dev.batches, routes, net: histSummary(net), protocols,
    newConnPct: pct(newConn, newConn + reused),
    paint: { cache: histSummary(paintCache), net: histSummary(paintNet) },
    reach: dev.reach,
    probe: probeSummary(dev.probe ?? emptyProbe()),
  };
}

/**
 * Junta os dias guardados num resumo por rota (servidor) e por aparelho.
 * @param {TelemetryDocument} doc
 */
function summarize(doc) {
  const days = Object.keys(doc.days).sort();
  /** @type {Record<string, TelemetryHist & {bytes: number}>} */
  const server = {};
  /** @type {Record<string, TelemetryDevice>} */
  const devices = {};
  for (const d of days) {
    const day = doc.days[d];
    for (const [route, h] of Object.entries(day.server)) {
      const cur = server[route] ??= { ...emptyHist(), bytes: 0 };
      mergeHist(cur, h);
      cur.bytes += h.bytes;
    }
    for (const [name, dev] of Object.entries(day.devices)) {
      const cur = devices[name] ??= emptyDevice();
      cur.batches += dev.batches;
      mergeParts(cur, dev);
    }
  }
  return {
    days,
    server: Object.entries(server)
      .map(([route, h]) => ({
        route, ...histSummary(h), avgBytes: h.n ? Math.round(h.bytes / h.n) : null,
      }))
      .sort((a, b) => b.n - a.n),
    devices: Object.fromEntries(Object.entries(devices).map(([k, v]) => [k, deviceSummary(v)])),
  };
}

// ─── STORE ───────────────────────────────────────────────────────────────────

/** Banco de uma importação: nenhum evento anterior, então grava o documento
 * legado inteiro. @param {import('better-sqlite3').Database} db
 * @param {TelemetryDocument} doc */
function writeImportedDocument(db, doc) {
  const hist = db.prepare(`INSERT OR REPLACE INTO telemetria_hist(
    dia, aparelho, categoria, rota, n, soma_ms, max_ms, histograma, bytes
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const count = db.prepare(`INSERT OR REPLACE INTO telemetria_contagem(
    dia, aparelho, categoria, rota, nome, valor
  ) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const [dia, day] of Object.entries(doc.days)) {
    for (const [rota, h] of Object.entries(day.server)) {
      hist.run(dia, '', 'servidor', rota, h.n, h.sumMs, h.maxMs, JSON.stringify(h.hist), h.bytes);
    }
    for (const [aparelho, dev] of Object.entries(day.devices)) {
      if (dev.batches) count.run(dia, aparelho, 'lotes', '', 'total', dev.batches);
      count.run(dia, aparelho, 'alcance', '', 'interrupcoes', dev.reach.outages);
      count.run(dia, aparelho, 'alcance', '', 'tempo_ms', dev.reach.outageMs);
      count.run(dia, aparelho, 'alcance', '', 'max_ms', dev.reach.maxOutageMs);
      for (const [rota, r] of Object.entries(dev.client)) {
        hist.run(dia, aparelho, 'cliente_total', rota, r.total.n, r.total.sumMs, r.total.maxMs,
          JSON.stringify(r.total.hist), 0);
        hist.run(dia, aparelho, 'cliente_rede', rota, r.net.n, r.net.sumMs, r.net.maxMs,
          JSON.stringify(r.net.hist), 0);
        count.run(dia, aparelho, 'conexao', rota, 'nova', r.newConn);
        count.run(dia, aparelho, 'conexao', rota, 'reaproveitada', r.reused);
        for (const [protocolo, valor] of Object.entries(r.protocols)) {
          count.run(dia, aparelho, 'protocolo', rota, protocolo, valor);
        }
      }
      for (const [rota, c] of Object.entries(dev.cache)) {
        count.run(dia, aparelho, 'cache', rota, 'acerto', c.hit);
        count.run(dia, aparelho, 'cache', rota, 'erro', c.miss);
      }
      for (const [tela, p] of Object.entries(dev.paint)) {
        hist.run(dia, aparelho, 'pintura_cache', tela, p.cache.n, p.cache.sumMs, p.cache.maxMs,
          JSON.stringify(p.cache.hist), 0);
        hist.run(dia, aparelho, 'pintura_rede', tela, p.net.n, p.net.sumMs, p.net.maxMs,
          JSON.stringify(p.net.hist), 0);
      }
      const probe = dev.probe ?? emptyProbe();
      if (probe.newConn || probe.reused) {
        count.run(dia, aparelho, 'sonda', '', 'nova', probe.newConn);
        count.run(dia, aparelho, 'sonda', '', 'reaproveitada', probe.reused);
      }
      if (probe.connect.n) {
        hist.run(dia, aparelho, 'sonda_conexao', '', probe.connect.n, probe.connect.sumMs,
          probe.connect.maxMs, JSON.stringify(probe.connect.hist), 0);
      }
    }
  }
}

/** @param {import('better-sqlite3').Database} db @returns {TelemetryDocument} */
function readDocument(db) {
  const doc = emptyDocument();
  const dayOf = d => doc.days[d] ??= { server: {}, devices: {} };
  const deviceOf = (d, name) => dayOf(d).devices[name] ??= emptyDevice();
  const hist = row => ({ n: row.n, sumMs: row.soma_ms, maxMs: row.max_ms,
    hist: JSON.parse(row.histograma) });
  const routeOf = (dev, rota) => dev.client[rota] ??= {
    total: emptyHist(), net: emptyHist(), newConn: 0, reused: 0, protocols: {},
  };
  for (const row of db.prepare('SELECT * FROM telemetria_hist').all()) {
    const h = hist(row);
    if (row.aparelho === '') {
      if (row.categoria === 'servidor') dayOf(row.dia).server[row.rota] = { ...h, bytes: row.bytes };
      continue;
    }
    const dev = deviceOf(row.dia, row.aparelho);
    if (row.categoria === 'cliente_total') routeOf(dev, row.rota).total = h;
    else if (row.categoria === 'cliente_rede') routeOf(dev, row.rota).net = h;
    else if (row.categoria === 'pintura_cache') {
      const p = dev.paint[row.rota] ??= { cache: emptyHist(), net: emptyHist() };
      p.cache = h;
    } else if (row.categoria === 'pintura_rede') {
      const p = dev.paint[row.rota] ??= { cache: emptyHist(), net: emptyHist() };
      p.net = h;
    } else if (row.categoria === 'sonda_conexao') {
      (dev.probe ??= emptyProbe()).connect = h;
    }
  }
  for (const row of db.prepare('SELECT * FROM telemetria_contagem').all()) {
    const dev = deviceOf(row.dia, row.aparelho);
    if (row.categoria === 'lotes') dev.batches = row.valor;
    else if (row.categoria === 'alcance') {
      if (row.nome === 'interrupcoes') dev.reach.outages = row.valor;
      else if (row.nome === 'tempo_ms') dev.reach.outageMs = row.valor;
      else if (row.nome === 'max_ms') dev.reach.maxOutageMs = row.valor;
    } else if (row.categoria === 'conexao') {
      const route = routeOf(dev, row.rota);
      if (row.nome === 'nova') route.newConn = row.valor;
      else if (row.nome === 'reaproveitada') route.reused = row.valor;
    } else if (row.categoria === 'protocolo') routeOf(dev, row.rota).protocols[row.nome] = row.valor;
    else if (row.categoria === 'cache') {
      const c = dev.cache[row.rota] ??= { hit: 0, miss: 0 };
      if (row.nome === 'acerto') c.hit = row.valor;
      else if (row.nome === 'erro') c.miss = row.valor;
    } else if (row.categoria === 'sonda') {
      const probe = dev.probe ??= emptyProbe();
      if (row.nome === 'nova') probe.newConn = row.valor;
      else if (row.nome === 'reaproveitada') probe.reused = row.valor;
    }
  }
  return doc;
}

/** Importa o JSON legado uma vez. Sem arquivo, nada é marcado: um backup
 * restaurado ainda pode trazê-lo depois. @param {import('better-sqlite3').Database} db
 * @param {string} filePath @param {(msg: string) => void} onWarning @returns {boolean} */
function importLegacyDocument(db, filePath, onWarning) {
  // Fora da transação: com o marcador gravado, a leitura não pede a trava de escrita.
  if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('telemetria')) return false;
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('telemetria')) return false;
    if (!fs.existsSync(filePath)) return false;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!isDocument(parsed)) throw new TypeError('documento inválido');
    } catch {
      onWarning(`Telemetria ilegível em ${filePath}; recomeçando do zero`);
      parsed = emptyDocument();
    }
    writeImportedDocument(db, parsed);
    db.prepare('INSERT INTO importacoes_legado(nome, importado_em) VALUES (?, ?)')
      .run('telemetria', new Date().toISOString());
    return true;
  }).immediate();
}

/** @param {TelemetryHist} current @param {TelemetryHist} previous */
function histDelta(current, previous) {
  return {
    n: current.n - previous.n,
    sumMs: current.sumMs - previous.sumMs,
    maxMs: current.maxMs - previous.maxMs,
    hist: current.hist.map((value, index) => value - (previous.hist[index] ?? 0)),
  };
}

/** @param {TelemetryHist} delta */
function histChanged(delta) {
  return delta.n !== 0 || delta.sumMs !== 0 || delta.maxMs !== 0 || delta.hist.some(Boolean);
}

/** Soma o delta na linha existente, lendo e regravando dentro da transação
 * IMMEDIATE: dois processos não se sobrescrevem.
 * @param {import('better-sqlite3').Database} db @param {string} dia @param {string} aparelho
 * @param {string} categoria @param {string} rota @param {TelemetryHist} delta
 * @param {number} maxMs @param {number} bytesDelta */
function addHist(db, dia, aparelho, categoria, rota, delta, maxMs, bytesDelta) {
  if (!histChanged(delta) && !bytesDelta) return;
  const row = /** @type {any} */ (db.prepare(`SELECT n, soma_ms, max_ms, histograma, bytes
    FROM telemetria_hist WHERE dia = ? AND aparelho = ? AND categoria = ? AND rota = ?`)
    .get(dia, aparelho, categoria, rota));
  if (!row) {
    db.prepare(`INSERT INTO telemetria_hist(
      dia, aparelho, categoria, rota, n, soma_ms, max_ms, histograma, bytes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(dia, aparelho, categoria, rota, delta.n, delta.sumMs, maxMs,
        JSON.stringify(delta.hist), bytesDelta);
    return;
  }
  const hist = JSON.parse(row.histograma);
  delta.hist.forEach((value, index) => { hist[index] = (hist[index] ?? 0) + value; });
  db.prepare(`UPDATE telemetria_hist SET n = ?, soma_ms = ?, max_ms = ?, histograma = ?, bytes = ?
    WHERE dia = ? AND aparelho = ? AND categoria = ? AND rota = ?`)
    .run(row.n + delta.n, row.soma_ms + delta.sumMs, Math.max(row.max_ms, maxMs),
      JSON.stringify(hist), row.bytes + bytesDelta, dia, aparelho, categoria, rota);
}

/** @param {import('better-sqlite3').Database} db @param {string} dia @param {string} aparelho
 * @param {string} categoria @param {string} rota @param {string} nome @param {number} delta */
function addCount(db, dia, aparelho, categoria, rota, nome, delta) {
  if (!delta) return;
  db.prepare(`INSERT INTO telemetria_contagem(dia, aparelho, categoria, rota, nome, valor)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(dia, aparelho, categoria, rota, nome)
    DO UPDATE SET valor = valor + excluded.valor`)
    .run(dia, aparelho, categoria, rota, nome, delta);
}

/** Máximo do dia, nunca delta: duas instâncias que leram a mesma base não
 * podem somar 100 + 200 e guardar 300. O valor persistido fica com o maior.
 * @param {import('better-sqlite3').Database} db @param {string} dia @param {string} aparelho
 * @param {string} categoria @param {string} rota @param {string} nome @param {number} valor */
function addMax(db, dia, aparelho, categoria, rota, nome, valor) {
  if (!valor) return;
  db.prepare(`INSERT INTO telemetria_contagem(dia, aparelho, categoria, rota, nome, valor)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(dia, aparelho, categoria, rota, nome)
    DO UPDATE SET valor = max(valor, excluded.valor)`)
    .run(dia, aparelho, categoria, rota, nome, valor);
}

/** @returns {TelemetryDay} */
function emptyDay() { return { server: {}, devices: {} }; }

/** @param {import('better-sqlite3').Database} db @param {TelemetryDocument} previous
 * @param {TelemetryDocument} current */
function writeDeltas(db, previous, current) {
  const histOf = value => value ?? { ...emptyHist(), bytes: 0 };
  for (const [dia, day] of Object.entries(current.days)) {
    const old = previous.days[dia] ?? emptyDay();
    for (const [rota, h] of Object.entries(day.server)) {
      const before = histOf(old.server[rota]);
      addHist(db, dia, '', 'servidor', rota, histDelta(h, before), h.maxMs, h.bytes - before.bytes);
    }
    for (const [aparelho, dev] of Object.entries(day.devices)) {
      const before = old.devices[aparelho] ?? emptyDevice();
      addCount(db, dia, aparelho, 'lotes', '', 'total', dev.batches - before.batches);
      addCount(db, dia, aparelho, 'alcance', '', 'interrupcoes', dev.reach.outages - before.reach.outages);
      addCount(db, dia, aparelho, 'alcance', '', 'tempo_ms', dev.reach.outageMs - before.reach.outageMs);
      addMax(db, dia, aparelho, 'alcance', '', 'max_ms', dev.reach.maxOutageMs);
      for (const [rota, r] of Object.entries(dev.client)) {
        const oldRoute = before.client[rota] ?? {
          total: emptyHist(), net: emptyHist(), newConn: 0, reused: 0, protocols: {},
        };
        addHist(db, dia, aparelho, 'cliente_total', rota, histDelta(r.total, oldRoute.total), r.total.maxMs, 0);
        addHist(db, dia, aparelho, 'cliente_rede', rota, histDelta(r.net, oldRoute.net), r.net.maxMs, 0);
        addCount(db, dia, aparelho, 'conexao', rota, 'nova', r.newConn - oldRoute.newConn);
        addCount(db, dia, aparelho, 'conexao', rota, 'reaproveitada', r.reused - oldRoute.reused);
        for (const [protocolo, valor] of Object.entries(r.protocols)) {
          addCount(db, dia, aparelho, 'protocolo', rota, protocolo,
            valor - (oldRoute.protocols[protocolo] ?? 0));
        }
      }
      for (const [rota, c] of Object.entries(dev.cache)) {
        const oldCache = before.cache[rota] ?? { hit: 0, miss: 0 };
        addCount(db, dia, aparelho, 'cache', rota, 'acerto', c.hit - oldCache.hit);
        addCount(db, dia, aparelho, 'cache', rota, 'erro', c.miss - oldCache.miss);
      }
      for (const [tela, p] of Object.entries(dev.paint)) {
        const oldPaint = before.paint[tela] ?? { cache: emptyHist(), net: emptyHist() };
        addHist(db, dia, aparelho, 'pintura_cache', tela, histDelta(p.cache, oldPaint.cache), p.cache.maxMs, 0);
        addHist(db, dia, aparelho, 'pintura_rede', tela, histDelta(p.net, oldPaint.net), p.net.maxMs, 0);
      }
      const probe = dev.probe ?? emptyProbe();
      const oldProbe = before.probe ?? emptyProbe();
      addCount(db, dia, aparelho, 'sonda', '', 'nova', probe.newConn - oldProbe.newConn);
      addCount(db, dia, aparelho, 'sonda', '', 'reaproveitada', probe.reused - oldProbe.reused);
      addHist(db, dia, aparelho, 'sonda_conexao', '', histDelta(probe.connect, oldProbe.connect),
        probe.connect.maxMs, 0);
    }
  }
  // Só o que saiu da janela de retenção: um dia novo gravado por outro
  // processo (fora desta cópia em memória) não pode ser apagado por engano.
  const dias = Object.keys(current.days).sort();
  if (dias.length) {
    db.prepare('DELETE FROM telemetria_hist WHERE dia < ?').run(dias[0]);
    db.prepare('DELETE FROM telemetria_contagem WHERE dia < ?').run(dias[0]);
  } else {
    db.prepare('DELETE FROM telemetria_hist').run();
    db.prepare('DELETE FROM telemetria_contagem').run();
  }
}

/**
 * @param {{ filePath?: string, db?: import('better-sqlite3').Database,
 *   today?: () => string, onWarning?: (msg: string) => void }} [opts]
 */
function createTelemetry(opts = {}) {
  const filePath = opts.filePath ?? DEFAULT_FILE;
  const explicitPath = opts.filePath !== undefined;
  const onWarning = opts.onWarning ?? (() => {});
  const today = opts.today ?? todayISO;
  /** Banco irmão do legado quando o chamador deu um caminho explícito
   * (testes/instalações alternativas); em produção, o banco único. */
  let derived = null;
  const database = () => {
    if (opts.db) return opts.db;
    if (!explicitPath) return getDb();
    if (!derived?.open) derived = openDatabase(`${filePath}.sqlite`);
    return derived;
  };
  /** @type {TelemetryDocument|null} */
  let doc = null;
  /** @type {TelemetryDocument|null} */
  let persisted = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;

  /** @returns {TelemetryDocument} */
  function load() {
    if (doc) return doc;
    const db = database();
    try { importLegacyDocument(db, filePath, onWarning); }
    catch (error) { onWarning(`Telemetria não importada: ${/** @type {Error} */ (error).message}`); }
    try { doc = readDocument(db); }
    catch (error) {
      onWarning(`Telemetria ilegível no banco; recomeçando do zero: ${/** @type {Error} */ (error).message}`);
      doc = emptyDocument();
    }
    persisted = JSON.parse(JSON.stringify(doc));
    return doc;
  }

  /** @returns {TelemetryDay} */
  function todayDay() {
    const d = load();
    return d.days[today()] ??= { server: {}, devices: {} };
  }

  function scheduleFlush() {
    if (timer) return;
    timer = setTimeout(flush, FLUSH_DELAY_MS);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!doc) return;
    prune(doc);
    const db = database();
    try {
      db.transaction(() => writeDeltas(db, /** @type {TelemetryDocument} */ (persisted), doc)).immediate();
      persisted = JSON.parse(JSON.stringify(doc));
    } catch (error) {
      onWarning(`Telemetria não gravada: ${/** @type {Error} */ (error).message}`);
    }
  }

  return {
    /** @param {string} route @param {number} ms @param {number} bytes */
    recordServer(route, ms, bytes) {
      const h = todayDay().server[route] ??= { ...emptyHist(), bytes: 0 };
      addSample(h, ms);
      h.bytes += bytes;
      scheduleFlush();
    },
    /** @param {unknown} body */
    ingest(body) {
      const batch = parseBatch(body);
      const dev = todayDay().devices[batch.device] ??= emptyDevice();
      dev.batches++;
      mergeParts(dev, batch);
      scheduleFlush();
    },
    summary() { return summarize(load()); },
    flush,
    /** Importa o JSON legado sem esperar uma leitura. @returns {boolean} */
    importarLegado() {
      try { return importLegacyDocument(database(), filePath, onWarning); }
      catch (error) {
        onWarning(`Telemetria não importada: ${/** @type {Error} */ (error).message}`);
        return false;
      }
    },
  };
}

module.exports = {
  BUCKETS_MS, RETENTION_DAYS, createTelemetry, routeKey, isTimed, parseBatch, percentile,
  emptyHist, addSample,
};
