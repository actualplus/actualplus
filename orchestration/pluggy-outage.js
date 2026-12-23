'use strict';
// @ts-check
// Queda da Pluggy como UM evento: a falha de importação das contas Pluggy e a
// do Open Finance por erro de API entram no mesmo estado persistido
// (`pluggyOutage`), que decide o aviso. O sino, os relatórios e os logs seguem
// mostrando a falha desde o início — aqui só se decide quando o Pushover fala.

const { isBusinessDay } = require('../lib/dates.js');

const NON_BUSINESS_NOTIFY_AFTER_MS = 6 * 60 * 60_000;
/** Falha não reconfirmada por uma observação nova há tanto tempo sai do estado. */
const ENTRY_VALIDITY_MS = 24 * 60 * 60_000;

/**
 * Origens que alimentam a queda; cada uma só é substituída quando foi conferida.
 * A antiga origem `sync` (pedido de atualização via navegador) saiu com o
 * runner; estado persistido com ela é ignorado na leitura/migração.
 */
const SOURCES = ['accounts', 'openFinance'];

/**
 * Uma falha da queda: `key` identifica a conexão (itemId, nome da conta) e
 * `label` é o texto do aviso. `key` nulo é estado gravado antes da chave
 * existir (só o rótulo). `confirmedAt` é a última vez em que uma observação
 * nova (não o estado repetido de um ciclo pulado) viu a falha.
 * @typedef {{key:string|null, label:string, confirmedAt:string}} OutageEntry
 * @typedef {{accounts:OutageEntry[], openFinance:OutageEntry[]}} OutageFailures
 * @typedef {{startedAt:string, notified:boolean, notifiedAt:string|null,
 *   failures:OutageFailures}} PluggyOutage
 * @typedef {{key:string|null, label:string}} ObservedEntry
 * @typedef {{failures:Array<ObservedEntry|string>, checked:string[], known?:string[]}} PartialObservation
 * @typedef {{[source in keyof OutageFailures]?: Array<ObservedEntry|string>|PartialObservation}}
 *   OutageObservation
 */

/** @returns {OutageFailures} */
function _emptyFailures() {
  return { accounts: [], openFinance: [] };
}

/**
 * Lê uma lista de falhas em qualquer formato: rótulo solto (estado antigo, sem
 * chave) ou entrada `{key, label}`. Entrada sem `confirmedAt` recebe `fallbackAt`.
 * @param {unknown} list @param {boolean} labelIsKey @param {string} fallbackAt
 * @returns {OutageEntry[]}
 */
function _entriesOf(list, labelIsKey, fallbackAt) {
  if (!Array.isArray(list)) return [];
  const entries = [];
  for (const item of list) {
    if (typeof item === 'string') {
      entries.push({ key: labelIsKey ? item : null, label: item, confirmedAt: fallbackAt });
    } else if (item && typeof item.label === 'string') {
      const stamped = Number.isFinite(Date.parse(item.confirmedAt)) ? item.confirmedAt : fallbackAt;
      entries.push({
        key: typeof item.key === 'string' ? item.key : null, label: item.label, confirmedAt: stamped,
      });
    }
  }
  return entries;
}

/** @param {OutageEntry[]} entries */
function _unique(entries) {
  const seen = new Map();
  for (const entry of entries) seen.set(`${entry.key}\u0000${entry.label}`, entry);
  return [...seen.values()];
}

/** @param {OutageFailures} failures */
function outageConnections(failures) {
  return [...new Set(SOURCES.flatMap(source => failures[source].map(entry => entry.label)))];
}

/**
 * Tira do estado a falha não reconfirmada dentro da validade.
 * @param {OutageFailures} failures @param {number} nowMs
 * @returns {number} quantas entradas venceram
 */
function _expireStale(failures, nowMs) {
  let expired = 0;
  for (const source of SOURCES) {
    failures[source] = failures[source].filter(entry => {
      const stale = nowMs - Date.parse(entry.confirmedAt) >= ENTRY_VALIDITY_MS;
      if (stale) expired += 1;
      return !stale;
    });
  }
  return expired;
}

/**
 * Observação parcial: só sai do estado a falha cuja conexão foi conferida
 * (`checked`) ou deixou de existir (`known` sem a chave). Falha sem chave
 * (estado antigo) só sai quando TODAS as conexões conhecidas foram conferidas
 * sem falha.
 * @param {OutageEntry[]} previous @param {PartialObservation} observed
 * @param {string} confirmedAt
 * @returns {OutageEntry[]}
 */
function _applyPartial(previous, observed, confirmedAt) {
  const checked = new Set(observed.checked);
  const known = Array.isArray(observed.known) ? new Set(observed.known) : null;
  const fresh = _entriesOf(observed.failures, true, confirmedAt);
  const allChecked = known !== null && fresh.length === 0 && [...known].every(key => checked.has(key));
  const kept = previous.filter(entry => {
    if (entry.key === null) return !allChecked;
    return !checked.has(entry.key) && (known === null || known.has(entry.key));
  });
  return _unique([...kept, ...fresh]);
}

/**
 * Lê o estado gravado: formato antigo (rótulos, sem `confirmedAt`) ou atual. Sem
 * data de reconfirmação vale o início da queda, ou a leitura se ele for inválido.
 * @param {PluggyOutage|null|undefined} previous @param {Date} now
 * @returns {OutageFailures}
 */
function _previousFailures(previous, now) {
  const failures = _emptyFailures();
  const startedAt = Number.isFinite(Date.parse(previous?.startedAt ?? ''))
    ? /** @type {string} */ (previous?.startedAt)
    : now.toISOString();
  for (const source of SOURCES) {
    failures[source] = _entriesOf(previous?.failures?.[source], false, startedAt);
  }
  return failures;
}

/**
 * Aplica o que este ciclo conferiu à queda persistida e decide o aviso.
 * Origem ausente em `observed` não foi conferida neste ciclo e mantém o que
 * havia (um ciclo sem bank sync não recupera as contas). Origem em lista
 * substitui tudo; origem parcial (`{failures, checked, known}`) só mexe nas
 * conexões que ela conferiu.
 *
 * @param {{
 *   previous?:PluggyOutage|null,
 *   observed:OutageObservation,
 *   now:Date,
 *   notifyAfterMs?:number,
 * }} options
 * @returns {{
 *   outage:PluggyOutage|null,
 *   action:'none'|'alert'|'recovered',
 *   durationMs:number,
 *   connections:string[],
 * }}
 */
function evaluateOutage({
  previous = null, observed, now, notifyAfterMs = NON_BUSINESS_NOTIFY_AFTER_MS,
}) {
  const failures = _previousFailures(previous, now);
  const confirmedAt = now.toISOString();
  for (const source of SOURCES) {
    const seen = observed[source];
    if (Array.isArray(seen)) failures[source] = _unique(_entriesOf(seen, true, confirmedAt));
    else if (seen) failures[source] = _applyPartial(failures[source], seen, confirmedAt);
  }
  const expired = _expireStale(failures, now.getTime());
  const connections = outageConnections(failures);
  const startedAtMs = previous ? new Date(previous.startedAt).getTime() : now.getTime();
  const durationMs = Math.max(0, now.getTime() - startedAtMs);

  if (connections.length === 0) {
    // Estado antigo que só tinha falha da origem `sync` removida não vira
    // aviso de recuperação: ela nunca foi observada de novo.
    const rawFailures = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (previous?.failures) ?? {});
    const legacySyncOnly = Boolean(previous?.notified)
      && Array.isArray(rawFailures.sync) && rawFailures.sync.length > 0
      && SOURCES.every(source => !(Array.isArray(rawFailures[source]) && rawFailures[source].length > 0));
    const action = previous?.notified && expired === 0 && !legacySyncOnly ? 'recovered' : 'none';
    return { outage: null, action, durationMs, connections };
  }

  const startedAt = new Date(startedAtMs);
  const outage = {
    startedAt:  startedAt.toISOString(),
    notified:   previous?.notified ?? false,
    notifiedAt: previous?.notifiedAt ?? null,
    failures,
  };
  if (outage.notified) return { outage, action: 'none', durationMs, connections };

  const due = isBusinessDay(startedAt) || durationMs >= notifyAfterMs;
  if (!due) return { outage, action: 'none', durationMs, connections };
  return {
    outage: { ...outage, notified: true, notifiedAt: now.toISOString() },
    action: 'alert',
    durationMs,
    connections,
  };
}

/** "6h30min", "45min": curto e igual nos dois idiomas. @param {number} ms */
function formatOutageDuration(ms) {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}min`;
  return minutes === 0 ? `${hours}h` : `${hours}h${String(minutes).padStart(2, '0')}min`;
}

module.exports = {
  NON_BUSINESS_NOTIFY_AFTER_MS,
  ENTRY_VALIDITY_MS,
  evaluateOutage,
  formatOutageDuration,
  outageConnections,
};
