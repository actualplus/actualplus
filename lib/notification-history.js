'use strict';
// @ts-check
// Histórico de notificações do produto: alertas ativos, push, e-mails de
// relatório e avisos locais da interface.
//
// Cada evento vive numa linha de `notificacoes` no banco único (`lib/db.js`);
// o `notificacoes.json` antigo é importado uma vez e o arquivo fica onde está.
// A mutação inteira roda numa transação IMMEDIATE (leitura, transformação, poda
// e gravação), então o daemon e um `sync.js` filho de trigger manual não perdem
// eventos um do outro — a transação substitui o lock por arquivo. Erro de banco
// vira aviso e NUNCA lança: o histórico é acessório e não pode derrubar o envio
// de um e-mail, um push ou a ação que o usuário pediu.
//
// A identidade é a `key` semântica do evento. Retentativa e canais diferentes
// atualizam a mesma linha; quando um alerta resolvido volta, a `key` ganha uma
// nova ocorrência (id próprio) sem apagar a anterior.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../config/config.js');
const { getDb, getReadOnlyDb, isReadOnlyDomain } = require('./db.js');
const { redigirSegredos } = require('./segredos.js');

const DEFAULT_FILE = path.join(config.CACHE_DIR, 'notificacoes.json');
const MAX_EVENTS = 500;
const RETENTION_DAYS = 180;
const TITLE_MAX = 160;
const DETAIL_MAX = 300;
const KEY_MAX = 200;
const HREF_MAX = 300;
const PAGE_DEFAULT = 10;
const PAGE_MAX = 50;
const LOCAL_DEDUPE_MS = 30 * 60 * 1000;
const LOCAL_BATCH_MAX = 20;
const CHANNELS = Object.freeze(['bell', 'push', 'email', 'ui']);
const KINDS = Object.freeze(['alert', 'push', 'report', 'ui']);
const TONES = Object.freeze(['bad', 'warn', 'info', 'ok', 'error']);

/** @param {unknown} value @returns {string} */
function _text(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/** Texto exibível, sem controle, segredo, e-mail, URL ou valor monetário.
 * @param {unknown} value @param {number} [max] @returns {string} */
function sanitizeText(value, max = TITLE_MAX) {
  return redigirSegredos(_text(value))
    // eslint-disable-next-line no-control-regex -- texto exibido não carrega controles
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[e-mail]')
    .replace(/R\$\s*[-+]?\d[\d.,]*/gi, 'R$ …')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Math.max(0, max))
    .trimEnd();
}

/** Só destino interno do próprio produto. `null` descarta o link.
 * @param {unknown} value @returns {string|null} */
function safeHref(value) {
  if (typeof value !== 'string') return null;
  const href = value.trim();
  if (!href || href.length > HREF_MAX) return null;
  if (!href.startsWith('/') || href.startsWith('//')) return null;
  // eslint-disable-next-line no-control-regex -- barra invertida e controles não são link do produto
  if (/[\\\u0000-\u001F\u007F]/.test(href)) return null;
  try {
    const url = new URL(href, 'https://actualplus.invalid');
    if (url.origin !== 'https://actualplus.invalid') return null;
    if (!url.pathname.startsWith('/')) return null;
    return href;
  } catch {
    return null;
  }
}

/** @param {string} key @param {number} occurrence @param {string} createdAt */
function _id(key, occurrence, createdAt) {
  return crypto.createHash('sha1').update(`${key}|${occurrence}|${createdAt}`).digest('hex').slice(0, 20);
}

/** @param {string} text */
function _hash(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

/** @param {unknown} value @param {readonly string[]} allowed @param {string} fallback */
function _oneOf(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

/** @param {unknown} value @param {string} fallback */
function _key(value, fallback) {
  // eslint-disable-next-line no-control-regex -- chave não carrega controles
  const key = _text(value).replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, KEY_MAX);
  return key || fallback;
}

/** @param {unknown} value @returns {string|null} */
function _iso(value) {
  const date = value instanceof Date ? value : new Date(_text(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** @param {any} event @returns {boolean} */
function _validEvent(event) {
  return event && typeof event === 'object'
    && typeof event.id === 'string' && /^[0-9a-f]{20}$/.test(event.id)
    && typeof event.key === 'string' && event.key.length > 0
    && typeof event.title === 'string'
    && typeof event.createdAt === 'string' && Number.isFinite(Date.parse(event.createdAt))
    && Array.isArray(event.channels);
}

/**
 * Configuração efetiva do histórico: caminho, relógio, avisos e limites.
 * @param {{filePath?: string, now?: () => Date, onWarning?: (msg: string) => void,
 *   maxEvents?: number, retentionDays?: number}} options
 */
function _settings(options) {
  return {
    filePath: options.filePath ?? DEFAULT_FILE,
    now: options.now ?? (() => new Date()),
    onWarning: options.onWarning ?? (() => {}),
    maxEvents: Number.isSafeInteger(options.maxEvents) && /** @type {number} */ (options.maxEvents) > 0
      ? /** @type {number} */ (options.maxEvents) : MAX_EVENTS,
    retentionDays: Number.isFinite(options.retentionDays) && /** @type {number} */ (options.retentionDays) > 0
      ? /** @type {number} */ (options.retentionDays) : RETENTION_DAYS,
  };
}

/** Leitura tolerante do JSON legado: arquivo ausente ou inválido vira histórico
 * vazio. Só é usada na importação única. @param {ReturnType<typeof _settings>} ctx
 * @returns {any[]} */
function _readLegacyEvents(ctx) {
  try {
    const doc = JSON.parse(fs.readFileSync(ctx.filePath, 'utf8'));
    return Array.isArray(doc?.events) ? doc.events.filter(_validEvent) : [];
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') {
      ctx.onWarning('Histórico de notificações inválido; tratado como vazio');
    }
    return [];
  }
}

/** Linha do banco no formato do evento do produto. @param {any} row @returns {any} */
function _rowToEvent(row) {
  /** @type {string[]} */
  let channels = [];
  try {
    const parsed = JSON.parse(row.canais);
    if (Array.isArray(parsed)) channels = parsed.filter(c => CHANNELS.includes(c));
  } catch { /* coluna corrompida: evento sem canal */ }
  return {
    id: row.id,
    key: row.chave,
    kind: row.tipo,
    tone: row.tom,
    title: row.titulo,
    detail: row.detalhe,
    href: row.href ?? null,
    channels,
    createdAt: row.criado_em,
    updatedAt: row.atualizado_em,
    lastSeenAt: row.visto_em,
    resolvedAt: row.resolvido_em ?? null,
    readAt: row.lido_em ?? null,
  };
}

/** @param {import('better-sqlite3').Database} db @returns {any[]} */
function _loadEvents(db) {
  return db.prepare(`SELECT rowid AS seq, id, chave, tipo, tom, titulo, detalhe, href,
    canais, criado_em, atualizado_em, visto_em, resolvido_em, lido_em
    FROM notificacoes ORDER BY seq`).all().map(_rowToEvent);
}

/** Grava só o que mudou desde `before`: a poda vira DELETE pontual e os eventos
 * intocados não são reescritos. `before` é o retrato serializado anterior à
 * mutação (os objetos da lista são os mesmos que `fn` altera).
 * @param {import('better-sqlite3').Database} db
 * @param {Map<string, string>} before
 * @param {string[]} beforeIds
 * @param {any[]} after */
function _saveEvents(db, before, beforeIds, after) {
  const kept = new Set(after.map(event => event.id));
  const remove = db.prepare('DELETE FROM notificacoes WHERE id = ?');
  for (const id of beforeIds) if (!kept.has(id)) remove.run(id);
  const upsert = db.prepare(`INSERT INTO notificacoes(
    id, chave, tipo, tom, titulo, detalhe, href, canais, criado_em, atualizado_em,
    visto_em, resolvido_em, lido_em
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET chave = excluded.chave, tipo = excluded.tipo,
    tom = excluded.tom, titulo = excluded.titulo, detalhe = excluded.detalhe,
    href = excluded.href, canais = excluded.canais, criado_em = excluded.criado_em,
    atualizado_em = excluded.atualizado_em, visto_em = excluded.visto_em,
    resolvido_em = excluded.resolvido_em, lido_em = excluded.lido_em`);
  for (const event of after) {
    if (before.get(event.id) === JSON.stringify(event)) continue;
    upsert.run(event.id, event.key, event.kind, event.tone, event.title, event.detail,
      event.href, JSON.stringify(event.channels), event.createdAt, event.updatedAt,
      event.lastSeenAt, event.resolvedAt, event.readAt);
  }
}

/**
 * Importação única do `notificacoes.json` legado. A linha em
 * `importacoes_legado` é o marcador: depois dela o arquivo nunca mais é lido.
 * @param {import('better-sqlite3').Database} db @param {ReturnType<typeof _settings>} ctx
 * @returns {boolean}
 */
function _importLegacy(db, ctx) {
  // Fora da transação: com o marcador gravado, a leitura não pede a trava de escrita.
  if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('notificacoes')) return false;
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('notificacoes')) {
      return false;
    }
    const events = _readLegacyEvents(ctx);
    if (events.length) {
      const insert = db.prepare(`INSERT OR IGNORE INTO notificacoes(
        id, chave, tipo, tom, titulo, detalhe, href, canais, criado_em, atualizado_em,
        visto_em, resolvido_em, lido_em
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const event of events) {
        insert.run(event.id, event.key, event.kind, event.tone, event.title, event.detail,
          event.href, JSON.stringify(event.channels), event.createdAt, event.updatedAt,
          event.lastSeenAt, event.resolvedAt, event.readAt);
      }
    }
    db.prepare('INSERT INTO importacoes_legado(nome, importado_em) VALUES (?, ?)')
      .run('notificacoes', new Date().toISOString());
    return events.length > 0;
  }).immediate();
}

/**
 * Mutação inteira numa transação IMMEDIATE: leitura, transformação, poda e
 * gravação. É a exclusão mútua entre o daemon e o `sync.js` filho de trigger —
 * sem lock por arquivo. Erro no banco vira aviso e o histórico (acessório) não
 * derruba a ação original.
 * @param {import('better-sqlite3').Database} db @param {ReturnType<typeof _settings>} ctx
 * @param {(events: any[]) => any} fn
 * @param {any} fallback valor devolvido quando a transação falha
 * @returns {any}
 */
function _mutateEvents(db, ctx, fn, fallback) {
  try {
    _importLegacy(db, ctx);
    return db.transaction(() => {
      const before = _loadEvents(db);
      const snapshot = new Map(before.map(event => [event.id, JSON.stringify(event)]));
      const events = _pruneEvents(ctx, before);
      const value = fn(events);
      _saveEvents(db, snapshot, [...snapshot.keys()], _pruneEvents(ctx, events));
      return value;
    }).immediate();
  } catch (error) {
    ctx.onWarning(`Histórico de notificações não gravado: ${/** @type {Error} */ (error).message}`);
    return fallback;
  }
}

/** Retenção por idade e teto por contagem (mantém os mais recentes).
 * @param {ReturnType<typeof _settings>} ctx @param {any[]} events @returns {any[]} */
function _pruneEvents(ctx, events) {
  const cutoff = ctx.now().getTime() - ctx.retentionDays * 24 * 60 * 60 * 1000;
  const alive = events.filter(event => {
    const seen = Date.parse(event.lastSeenAt || event.createdAt);
    return Number.isFinite(seen) && seen >= cutoff;
  });
  if (alive.length <= ctx.maxEvents) return alive;
  return [...alive]
    .sort((a, b) => Date.parse(b.lastSeenAt || b.createdAt) - Date.parse(a.lastSeenAt || a.createdAt))
    .slice(0, ctx.maxEvents)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/** @param {any[]} events @param {string} key @returns {any|null} */
function _latestOpen(events, key) {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].key === key && !events[i].resolvedAt) return events[i];
  }
  return null;
}

/** Tipo de alerta de uma chave do histórico: o push entrega por tipo e as
 * linhas por conta de fatura/dívida pertencem ao mesmo tipo. `null` para
 * eventos sem condição de push (relatórios, avisos, chaves próprias do sino).
 * @param {string} key @returns {string|null} */
function _alertTypeOfKey(key) {
  if (key.startsWith('alert:type:')) return key.slice('alert:type:'.length);
  if (key.startsWith('alert:row:fatura:')) return 'closed-bill';
  if (key.startsWith('alert:row:bill-overdraft:')) return 'bill-overdraft';
  if (key.startsWith('alert:row:divida:')) return 'stale-debt';
  return null;
}

/** @param {any[]} events @param {string} key */
function _occurrences(events, key) {
  return events.reduce((total, event) => total + (event.key === key ? 1 : 0), 0);
}

/** @param {any[]} events */
function _unread(events) {
  return events.filter(event => !event.readAt).length;
}

/** @param {any} input @param {string} key @param {string} title @param {number} occurrence
 * @param {string} at @param {string|null} readAt @returns {any} */
function _newEvent(input, key, title, occurrence, at, readAt) {
  return {
    id: _id(key, occurrence, at),
    key,
    kind: _oneOf(input.kind, KINDS, 'push'),
    tone: _oneOf(input.tone, TONES, 'info'),
    title,
    detail: sanitizeText(input.detail, DETAIL_MAX),
    href: safeHref(input.href),
    channels: [],
    createdAt: at,
    updatedAt: at,
    lastSeenAt: at,
    resolvedAt: null,
    readAt,
  };
}

/** Atualiza a ocorrência aberta sem apagar campos que a nova origem não trouxe.
 * @param {any} event @param {any} input @param {string} at @param {string} title */
function _touchEvent(event, input, at, title) {
  event.title = title || event.title;
  if (input.detail !== undefined) event.detail = sanitizeText(input.detail, DETAIL_MAX);
  if (input.href !== undefined) event.href = safeHref(input.href);
  if (input.tone !== undefined) event.tone = _oneOf(input.tone, TONES, event.tone);
  event.updatedAt = at;
  event.lastSeenAt = at;
}

/**
 * Cria/atualiza um evento. Interno: os canais públicos fixam o que cada
 * origem pode gravar.
 * @param {ReturnType<typeof _settings>} ctx
 * @param {any[]} events
 * @param {any} input
 * @param {{forceNew?: boolean, readAt?: string|null}} [opts]
 * @returns {any|null}
 */
function _upsertEvent(ctx, events, input, opts = {}) {
  const at = _iso(input.at) ?? ctx.now().toISOString();
  const key = _key(input.key, '');
  if (!key) return null;
  const title = sanitizeText(input.title, TITLE_MAX);
  if (!title) return null;

  const occurrence = _occurrences(events, key) + 1;
  // Sem ocorrência aberta (nunca existiu, ou a anterior foi resolvida), o
  // evento de agora é uma nova ocorrência.
  const open = opts.forceNew ? null : _latestOpen(events, key);
  let event = open;
  if (!event) {
    const readAt = opts.readAt !== undefined ? opts.readAt : null;
    event = _newEvent(input, key, title, occurrence, at, readAt);
    events.push(event);
  } else {
    _touchEvent(event, input, at, title);
  }
  const channel = _oneOf(input.channel, CHANNELS, '');
  if (channel && !event.channels.includes(channel)) event.channels.push(channel);
  return event;
}

/**
 * Retrato dos alertas ativos. Um alerta que sumiu de um retrato conferido é
 * resolvido; `unchecked` (fonte que falhou) impede a resolução porque a
 * ausência pode ser só falta de leitura.
 * @param {ReturnType<typeof _settings>} ctx
 * @param {any[]} events
 * @param {Array<{id?: string, key?: string, kind?: string, tone?: string, text?: string,
 *   title?: string, detail?: string, action?: string, href?: string|null}>} items
 * @param {{unchecked?: boolean, at?: string|Date}} [opts]
 */
function _recordActiveEvents(ctx, events, items, opts = {}) {
  const current = new Set();
  for (const item of items ?? []) {
    const key = _key(item.key, item.id ? 'alert:row:' + item.id : '');
    if (!key) continue;
    current.add(key);
    _upsertEvent(ctx, events, {
      key,
      kind: 'alert',
      tone: item.tone,
      title: item.title ?? item.text,
      detail: item.detail ?? item.action,
      href: item.href,
      channel: 'bell',
      at: opts.at,
    });
  }
  if (!opts.unchecked) {
    const at = _iso(opts.at) ?? ctx.now().toISOString();
    for (const event of events) {
      if (event.resolvedAt || !event.channels.includes('bell') || current.has(event.key)) continue;
      event.resolvedAt = at;
      event.updatedAt = at;
    }
  }
  return events;
}

/**
 * Resolve alertas de push pelas condições de origem, sem depender do canal.
 * Só entram tipos em `checked` (fonte lida neste retrato); `active` são as
 * chaves que continuam verdadeiras. Fonte ausente/falha não resolve nada.
 * @param {ReturnType<typeof _settings>} ctx
 * @param {any[]} events
 * @param {{active?: string[], checked?: string[], at?: string|Date}} conditions
 * @returns {{resolved: number}}
 */
function _reconcileAlertEvents(ctx, events, conditions = {}) {
  const active = new Set((conditions.active ?? []).filter(key => typeof key === 'string'));
  const checked = new Set((conditions.checked ?? []).filter(type => typeof type === 'string'));
  const at = _iso(conditions.at) ?? ctx.now().toISOString();
  let resolved = 0;
  for (const event of events) {
    if (event.resolvedAt || event.kind !== 'alert' || active.has(event.key)) continue;
    const type = _alertTypeOfKey(event.key);
    if (!type || !checked.has(type)) continue;
    event.resolvedAt = at;
    event.updatedAt = at;
    resolved++;
  }
  return { resolved };
}

/**
 * Avisos locais da interface. Nascem lidos e a mesma mensagem numa janela
 * curta não vira linha nova (uma renderização repetida não replica o aviso).
 * @param {ReturnType<typeof _settings>} ctx
 * @param {any[]} events
 * @param {Array<{tone?: string, text?: string, title?: string}>} entries
 * @param {{at?: string|Date}} [opts]
 */
function _recordLocalEvents(ctx, events, entries, opts = {}) {
  const at = _iso(opts.at) ?? ctx.now().toISOString();
  let recorded = 0;
  for (const entry of (entries ?? []).slice(0, LOCAL_BATCH_MAX)) {
    const text = sanitizeText(entry?.text ?? entry?.title, TITLE_MAX);
    if (!text) continue;
    const tone = _oneOf(entry?.tone, TONES, 'info');
    const key = `ui:${tone}:${_hash(text)}`;
    const latest = _latestOpen(events, key);
    const recent = latest && Date.parse(at) - Date.parse(latest.lastSeenAt) <= LOCAL_DEDUPE_MS;
    _upsertEvent(ctx, events, {
      key, kind: 'ui', tone, title: text, detail: '', href: null, channel: 'ui', at,
    }, { forceNew: !recent, readAt: at });
    recorded++;
  }
  return { recorded };
}

/**
 * Grava um aviso que substitui os anteriores da mesma família: os não lidos de
 * outra chave saem. Uma chave já registrada (lida ou não) não é tocada.
 * @param {ReturnType<typeof _settings>} ctx @param {any[]} events
 * @param {any} input @param {string} prefix
 */
function _supersedeEvents(ctx, events, input, prefix) {
  const known = events.some(event => event.key === input.key);
  if (!known && !_upsertEvent(ctx, events, input)) return false;
  for (let i = events.length - 1; i >= 0; i--) {
    const { key, readAt } = events[i];
    if (!readAt && key !== input.key && key.startsWith(prefix)) events.splice(i, 1);
  }
  return true;
}

/** Aviso que deixou de valer: fica no histórico, lido e resolvido.
 * @param {any[]} events @param {string} prefix @param {string} at */
function _retireEvents(events, prefix, at) {
  for (const event of events) {
    if (event.readAt || !event.key.startsWith(prefix)) continue;
    event.readAt = at;
    event.resolvedAt = at;
    event.updatedAt = at;
  }
  return true;
}

/** @param {any[]} events @param {{limit?: number, cursor?: string|null}} opts
 * @returns {{items: any[], nextCursor: string|null, unread: number, total: number}} */
function _listEvents(events, opts) {
  const sorted = [...events].sort((a, b) => {
    const byDate = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return byDate || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  });
  const requested = Number.isSafeInteger(opts.limit) ? /** @type {number} */ (opts.limit) : PAGE_DEFAULT;
  const limit = Math.max(1, Math.min(PAGE_MAX, requested));
  const cursor = typeof opts.cursor === 'string' ? opts.cursor : '';
  const index = cursor ? sorted.findIndex(event => event.id === cursor) : -1;
  const start = index >= 0 ? index + 1 : 0;
  const page = sorted.slice(start, start + limit).map(event => ({
    ...event,
    channels: [...event.channels],
  }));
  return {
    items: page,
    nextCursor: start + limit < sorted.length ? page[page.length - 1].id : null,
    unread: _unread(events),
    total: events.length,
  };
}

/** @param {any[]} events @param {string[]} ids @param {string} at */
function _markReadEvents(events, ids, at) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string').slice(0, PAGE_MAX * 2));
  let changed = 0;
  for (const event of events) {
    if (wanted.has(event.id) && !event.readAt) { event.readAt = at; changed++; }
  }
  return { changed, unread: _unread(events) };
}

/** @param {any[]} events @param {string} at */
function _markAllReadEvents(events, at) {
  let changed = 0;
  for (const event of events) {
    if (!event.readAt) { event.readAt = at; changed++; }
  }
  return { changed, unread: _unread(events) };
}

/**
 * Histórico injetável (caminho e relógio) para os testes e para o singleton
 * do produto. O estado de cada operação é explícito: ler, transformar os
 * eventos e gravar a versão podada.
 * @param {{filePath?: string, db?: import('better-sqlite3').Database, now?: () => Date,
 *   onWarning?: (msg: string) => void, maxEvents?: number, retentionDays?: number}} [options]
 */
function createNotificationHistory(options = {}) {
  const ctx = _settings(options);
  const database = () => options.db ?? getDb();

  /** @returns {any[]} */
  function currentEvents() {
    const db = database();
    _importLegacy(db, ctx);
    return _loadEvents(db);
  }

  return {
    filePath: ctx.filePath,
    /**
     * Registra uma entrega (push/e-mail/report). Retentativa e outro canal
     * atualizam o mesmo evento enquanto ele está aberto.
     * @param {{key: string, kind?: string, tone?: string, title: string, detail?: string,
     *   href?: string|null, channel: string, at?: string|Date}} input
     * @returns {boolean}
     */
    record(input) {
      return _mutateEvents(database(), ctx, events => _upsertEvent(ctx, events, input) !== null, false);
    },
    /** @param {any} input @param {string} prefix @returns {boolean} */
    recordSuperseding(input, prefix) {
      return _mutateEvents(database(), ctx,
        events => _supersedeEvents(ctx, events, input, prefix), false);
    },
    /** @param {string} prefix @returns {boolean} */
    retireUnread(prefix) {
      return _mutateEvents(database(), ctx,
        events => _retireEvents(events, prefix, ctx.now().toISOString()), false);
    },
    /**
     * @param {any[]} items
     * @param {{unchecked?: boolean, at?: string|Date}} [opts]
     * @returns {boolean}
     */
    recordActive(items, opts) {
      return _mutateEvents(database(), ctx, events => {
        _recordActiveEvents(ctx, events, items, opts);
        return true;
      }, false);
    },
    /**
     * @param {{active?: string[], checked?: string[], at?: string|Date}} [conditions]
     * @returns {{resolved: number}}
     */
    reconcile(conditions = {}) {
      return _mutateEvents(database(), ctx, events => _reconcileAlertEvents(ctx, events, conditions),
        { resolved: 0 });
    },
    /**
     * @param {any[]} entries
     * @param {{at?: string|Date}} [opts]
     * @returns {{recorded: number}}
     */
    recordLocal(entries, opts) {
      return _mutateEvents(database(), ctx, events => _recordLocalEvents(ctx, events, entries, opts),
        { recorded: 0 });
    },
    /** @param {{limit?: number, cursor?: string|null}} [opts] */
    list(opts = {}) {
      if (!options.db && isReadOnlyDomain()) {
        const db = getReadOnlyDb();
        return _listEvents(db ? _loadEvents(db) : [], opts);
      }
      return _listEvents(currentEvents(), opts);
    },
    /** @param {string[]} ids */
    markRead(ids) {
      return _mutateEvents(database(), ctx, events => (
        _markReadEvents(events, ids, ctx.now().toISOString())
      ), { changed: 0, unread: 0 });
    },
    markAllRead() {
      return _mutateEvents(database(), ctx, events => (
        _markAllReadEvents(events, ctx.now().toISOString())
      ), { changed: 0, unread: 0 });
    },
    /** Importa o JSON legado mesmo sem uma leitura (snapshot diário). @returns {boolean} */
    importarLegado() {
      if (!options.db && isReadOnlyDomain()) return false;
      try { return _importLegacy(database(), ctx); }
      catch (error) {
        ctx.onWarning(`Histórico de notificações não importado: ${/** @type {Error} */ (error).message}`);
        return false;
      }
    },
  };
}

/** Singleton do produto. Criado sob demanda para que o require não toque o disco. */
let _default = null;

/** @returns {ReturnType<typeof createNotificationHistory>} */
function _history() {
  if (!_default) {
    _default = createNotificationHistory({
      onWarning: message => {
        try { require('./utils.js').warn('⚠️  ' + message); } catch {}
      },
    });
  }
  return _default;
}

module.exports = {
  createNotificationHistory,
  sanitizeText,
  safeHref,
  filePath: DEFAULT_FILE,
  record: (/** @type {any} */ input) => _history().record(input),
  recordSuperseding: (/** @type {any} */ input, /** @type {string} */ prefix) =>
    _history().recordSuperseding(input, prefix),
  retireUnread: (/** @type {string} */ prefix) => _history().retireUnread(prefix),
  recordActive: (/** @type {any[]} */ items, /** @type {any} */ opts) => _history().recordActive(items, opts),
  reconcile: (/** @type {any} */ conditions) => _history().reconcile(conditions),
  recordLocal: (/** @type {any[]} */ entries, /** @type {any} */ opts) => _history().recordLocal(entries, opts),
  list: (/** @type {any} */ opts) => _history().list(opts),
  markRead: (/** @type {string[]} */ ids) => _history().markRead(ids),
  markAllRead: () => _history().markAllRead(),
};
