'use strict';
// @ts-check
// Única porta para o journal do systemd: quem lê o log do daemon passa por aqui.
// Sem shell (execFile), entrada do usuário validada por `parseLogsQuery` e saída
// projetada por allowlist — o objeto cru do journal nunca sai deste módulo.

const fs = require('fs');
const { execFile } = require('child_process');

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
const MAX_QUERY = 100;
const LEVELS = ['avisos', 'info', 'tudo'];
const PRIORITY_FLAG = { avisos: 'warning', info: 'info' };
const REDACTED = '•••';
const MIN_SECRET_LENGTH = 8;
// Formato fechado do cursor do journald: nada mais vira argumento do journalctl.
const CURSOR_RE = /^s=[0-9a-f]{32};i=[0-9a-f]+;b=[0-9a-f]{32};m=[0-9a-f]+;t=[0-9a-f]+;x=[0-9a-f]+$/;

/**
 * Nome do unit `*.service` em que o processo roda, lido do cgroup.
 * `null` fora do systemd (dev local).
 * @param {() => string} [readCgroup]
 * @returns {string|null}
 */
function journalUnit(readCgroup = () => fs.readFileSync('/proc/self/cgroup', 'utf8')) {
  let cgroup;
  try { cgroup = readCgroup(); } catch { return null; }
  for (const linha of cgroup.split('\n')) {
    const m = /([^/\s]+\.service)(?:\/|$)/.exec(linha);
    if (m) return m[1];
  }
  return null;
}

/**
 * @typedef {{limit: number, level: 'avisos'|'info'|'tudo', before?: string,
 *            after?: string, q?: string}} LogsQuery
 */

/**
 * Valida os parâmetros de `GET /api/logs`. URL é entrada de fora: qualquer
 * valor fora do contrato é recusado, nunca corrigido.
 * @param {URL} url
 * @returns {{ok: true, value: LogsQuery} | {ok: false, error: string}}
 */
function parseLogsQuery(url) {
  const p = url.searchParams;
  const limitRaw = p.get('limit');
  let limit = DEFAULT_LIMIT;
  if (limitRaw !== null) {
    if (!/^\d+$/.test(limitRaw)) return { ok: false, error: 'limit deve ser um inteiro de 1 a 500' };
    limit = Number(limitRaw);
    if (limit < 1 || limit > MAX_LIMIT) return { ok: false, error: 'limit deve ser um inteiro de 1 a 500' };
  }
  const level = p.get('level') ?? 'info';
  if (!LEVELS.includes(level)) return { ok: false, error: 'level deve ser avisos, info ou tudo' };

  const before = p.get('before');
  const after = p.get('after');
  if (before !== null && after !== null) {
    return { ok: false, error: 'before e after não podem vir juntos' };
  }
  for (const [nome, valor] of [['before', before], ['after', after]]) {
    if (valor !== null && !CURSOR_RE.test(String(valor))) {
      return { ok: false, error: `${nome} não é um cursor válido` };
    }
  }
  const q = (p.get('q') ?? '').trim();
  if (q.length > MAX_QUERY) return { ok: false, error: `q deve ter até ${MAX_QUERY} caracteres` };

  /** @type {LogsQuery} */
  const value = { limit, level: /** @type {any} */ (level) };
  if (before !== null) value.before = before;
  if (after !== null) value.after = after;
  if (q) value.q = q;
  return { ok: true, value };
}

/**
 * Escapa TODO metacaractere: o texto do usuário é literal para o PCRE2, nunca regex.
 * @param {string} texto
 * @returns {string}
 */
function escapeLiteral(texto) {
  return texto.replace(/[^A-Za-z0-9_\s\u0080-\uFFFF]/g, '\\$&');
}

/**
 * @param {{unit: string, before?: string, after?: string, limit: number,
 *          level: string, query?: string}} o
 * @returns {string[]}
 */
function buildArgs({ unit, before, after, limit, level, query }) {
  const args = ['-u', unit, '-o', 'json', '-q', '--no-pager',
    '--output-fields=MESSAGE,PRIORITY,_PID,SYSLOG_IDENTIFIER'];
  // `-n` pega as ÚLTIMAS N depois do cursor: pede-se uma a mais para saber se
  // o meio ficou de fora (e aí quem chamou recarrega do zero).
  if (after) args.push(`--after-cursor=${after}`, '-n', String(limit + 1));
  else {
    // O journalctl devolve o próprio cursor como 1ª entrada: com `before` pede-se uma a mais.
    args.push('-r', '-n', String(limit + (before ? 2 : 1)));
    if (before) args.push(`--cursor=${before}`);
  }
  const prio = PRIORITY_FLAG[/** @type {'avisos'|'info'} */ (level)];
  if (prio) args.push('-p', prio);
  if (query) args.push(`--grep=${escapeLiteral(query)}`, '--case-sensitive=false');
  return args;
}

/** @param {any} message */
function _messageText(message) {
  if (message === null || message === undefined) return '';
  if (Array.isArray(message)) return Buffer.from(message).toString('utf8');
  return String(message);
}

/** @param {any} priority */
function _level(priority) {
  const n = priority === undefined || priority === null ? 6 : Number(priority);
  if (n <= 3) return 'erro';
  if (n === 4) return 'aviso';
  if (n === 7) return 'dados';
  return 'info';
}

const _p2 = (/** @type {number} */ n) => String(n).padStart(2, '0');

/**
 * Projeta uma entrada do journal só nos campos que a página usa.
 * @param {any} raw
 * @param {string[]} secrets
 */
function projectEntry(raw, secrets) {
  const d = new Date(Number(BigInt(raw.__REALTIME_TIMESTAMP ?? 0) / 1000n));
  let message = _messageText(raw.MESSAGE);
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= MIN_SECRET_LENGTH) message = message.replaceAll(s, REDACTED);
  }
  return {
    cursor: raw.__CURSOR,
    at: d.toISOString(),
    day: `${d.getFullYear()}-${_p2(d.getMonth() + 1)}-${_p2(d.getDate())}`,
    time: `${_p2(d.getHours())}:${_p2(d.getMinutes())}:${_p2(d.getSeconds())}`,
    level: _level(raw.PRIORITY),
    source: raw.SYSLOG_IDENTIFIER === 'systemd' || String(raw._PID) === '1' ? 'systemd' : 'actualplus',
    message,
  };
}

/** @param {string[]} args @returns {Promise<string>} */
function _defaultExec(args) {
  return new Promise((resolve, reject) => {
    execFile('journalctl', args, { timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { /** @type {any} */ (err).stderr = stderr; reject(err); return; }
      resolve(String(stdout));
    });
  });
}

/**
 * Lê o journal do unit. Mais novo primeiro, sempre. `hasMore` para trás diz que
 * há anteriores; com `after`, que a janela nova estourou `limit` (recarregar).
 * @param {{unit: string|null, before?: string, after?: string, limit: number,
 *          level: string, query?: string}} params
 * @param {{exec?: (args: string[]) => Promise<string>, secrets?: string[]}} [deps]
 * @returns {Promise<{available: false, reason: string}
 *   | {available: true, entries: any[], hasMore: boolean}>}
 */
async function readJournal(params, { exec = _defaultExec, secrets = [] } = {}) {
  if (!params.unit) return { available: false, reason: 'O daemon não roda sob o systemd.' };
  const args = buildArgs(/** @type {any} */ (params));
  let stdout;
  try {
    stdout = await exec(args);
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err.code === 'ENOENT') return { available: false, reason: 'journalctl não encontrado neste servidor.' };
    // `--grep` sem nenhuma linha casando sai com 1 e stderr vazio: é resposta, não falha.
    if (params.query && err.code === 1 && !String(err.stderr || '').trim()) {
      return { available: true, entries: [], hasMore: false };
    }
    const motivo = err.killed || err.signal ? 'excedeu o tempo limite' : `saiu com código ${err.code}`;
    throw new Error(`journalctl ${motivo} ao ler o unit ${params.unit}: ${String(err.stderr || err.message).trim()}`);
  }
  let raws = stdout.split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
  if (params.after) raws.reverse();
  else if (params.before) raws = raws.slice(1);
  // Para trás: há anteriores a carregar. Com `after`: chegaram mais novas do que
  // coube, e a lista do cliente teria um buraco — ele recarrega a 1ª página.
  const hasMore = raws.length > params.limit;
  raws = raws.slice(0, params.limit);
  return { available: true, entries: raws.map(r => projectEntry(r, secrets)), hasMore };
}

module.exports = { journalUnit, readJournal, parseLogsQuery, escapeLiteral, buildArgs, projectEntry };
