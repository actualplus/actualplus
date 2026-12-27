'use strict';
// @ts-check
// Registro de ocorrências dos agendamentos no Actual+: para cada agendamento e
// data de vencimento guarda o que o Actual+ sabe (`paga`, `pulada` ou
// `pendente`) e de onde veio (`vinculo`, `pular`, `manual` ou `inferida`).
//
// Por que existe: o Actual ancora tudo em `next_date`. Quando um pagamento
// vinculado chega atrasado, ele quita a ocorrência que estava no `next_date` e
// o Actual avança para a primeira data a partir de HOJE — as ocorrências
// intermediárias (sem lançamento e sem "pular") desapareciam de todas as telas.
// O registro permite reconciliar essas ocorrências sem escrever no banco do
// Actual (fora de escopo) e sem duplicar a regra em cada tela.
//
// O documento fica no banco do Actual+ (`lib/document-store.js`): gravação
// transacional, validação estrutural na leitura e na escrita, documento
// corrompido lido como vazio com aviso.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore, MANTER } = require('../lib/document-store.js');
const calendar = require('../lib/dates.js');
const { isReadOnlyDomain } = require('../lib/db.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'schedule-occurrences.json');

/**
 * @typedef {{status: 'paga'|'pulada'|'pendente', source: 'vinculo'|'pular'|'manual'|'inferida',
 *   transactionId?: string, additionalTransactionIds?: string[], divergence?: boolean}} ScheduleOccurrenceRecord
 * @typedef {{date: string, status: string, source: string,
 *   transactionId?: string, additionalTransactionIds?: string[]}} OccurrenceObservation
 * @typedef {{nextDate: string|null, namespace?: string|null,
 *   occurrences: Record<string, ScheduleOccurrenceRecord>}} ScheduleEntry
 * @typedef {{schemaVersion: number, schedules: Record<string, ScheduleEntry>}} ScheduleOccurrencesDocument
 */
const STATUSES = new Set(['paga', 'pulada', 'pendente']);
const SOURCES = new Set(['vinculo', 'pular', 'manual', 'inferida']);
const ENTRY_KEYS = ['status', 'source', 'transactionId', 'additionalTransactionIds'];
/** Tolerância do `isapprox` do Actual: pagamento adiantado em até 2 dias ainda
 * quita a ocorrência. */
const MATCH_ADVANCE_DAYS = 2;

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

/** @param {string} value @returns {boolean} */
function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** @param {number|string} dateInt YYYYMMDD @returns {string} */
function dateIntToIso(dateInt) {
  const text = String(dateInt);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

/** @param {unknown} value @returns {value is ScheduleOccurrenceRecord} */
function isRecordEntry(value) {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length < 2 || keys.length > ENTRY_KEYS.length || !keys.every(key => ENTRY_KEYS.includes(key))) return false;
  if (!STATUSES.has(value.status) || !SOURCES.has(value.source)) return false;
  if (value.transactionId !== undefined
    && (typeof value.transactionId !== 'string' || value.transactionId.trim() === '')) return false;
  if (value.additionalTransactionIds !== undefined
    && (value.status !== 'paga' || !value.transactionId || !Array.isArray(value.additionalTransactionIds)
      || value.additionalTransactionIds.some(id => typeof id !== 'string' || id.trim() === ''))) return false;
  if (value.source === 'inferida' && value.status !== 'pendente') return false;
  if (value.source === 'pular' && value.status !== 'pulada') return false;
  if (value.status === 'paga' && !['vinculo', 'manual'].includes(value.source)) return false;
  return true;
}

/** @param {unknown} value @returns {value is ScheduleOccurrencesDocument} */
function isDocument(value) {
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION || !isRecord(value.schedules)) return false;
  return Object.entries(value.schedules).every(([scheduleId, entry]) => {
    if (scheduleId === '' || !isRecord(entry)) return false;
    const keys = Object.keys(entry);
    if (keys.length < 2 || !keys.includes('nextDate') || !keys.includes('occurrences')) return false;
    if (!keys.every(key => key === 'nextDate' || key === 'occurrences' || key === 'namespace')) return false;
    if (entry.nextDate !== null && !isIsoDate(entry.nextDate)) return false;
    if (entry.namespace !== undefined && entry.namespace !== null
      && (typeof entry.namespace !== 'string' || entry.namespace.trim() === '')) return false;
    return isRecord(entry.occurrences)
      && Object.entries(entry.occurrences).every(([date, occurrence]) =>
        isIsoDate(date) && isRecordEntry(occurrence));
  });
}

/** @returns {ScheduleOccurrencesDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, schedules: {} }; }

/** @param {unknown} scheduleId @returns {void} */
function assertScheduleId(scheduleId) {
  if (typeof scheduleId !== 'string' || scheduleId.trim() === '') throw new TypeError('agendamento inválido');
}

/** @param {unknown} date @param {string} message @returns {void} */
function assertIsoDate(date, message) {
  if (!isIsoDate(/** @type {string} */ (date))) throw new TypeError(message);
}

/** @param {Omit<OccurrenceObservation, 'date'>} occurrence
 * @returns {ScheduleOccurrenceRecord} */
function occurrenceRecord({ status, source, transactionId, additionalTransactionIds }) {
  /** @type {ScheduleOccurrenceRecord} */
  const entry = /** @type {any} */ ({ status, source,
    ...(transactionId !== undefined ? { transactionId } : {}),
    ...(additionalTransactionIds !== undefined ? { additionalTransactionIds } : {}) });
  if (!isRecordEntry(entry)) throw new TypeError('status/origem da ocorrência inválidos');
  return entry;
}

/** @param {ScheduleOccurrencesDocument} document @param {string} scheduleId
 * @returns {ScheduleEntry} */
function entryOf(document, scheduleId) {
  return document.schedules[scheduleId] || { nextDate: null, namespace: null, occurrences: {} };
}

/**
 * Uma confirmação de pagamento sem lançamento também aceita um vínculo já gravado.
 * @param {ScheduleOccurrenceRecord|undefined} current
 * @param {string} status @param {string} [transactionId]
 */
function resolvedOccurrence(current, status, transactionId) {
  if (!current || current.status === 'pendente') return false;
  if (current.status === status && (transactionId === undefined || current.transactionId === transactionId
    || current.additionalTransactionIds?.includes(transactionId))) return true;
  throw Object.assign(new Error('a ocorrência já foi resolvida'), { code: 'SCHEDULE_OCCURRENCE_RESOLVED' });
}

/** Aplica as observações ao documento (que é alterado).
 * @param {ScheduleOccurrencesDocument} document
 * @param {Array<{scheduleId: string, date: string|null, namespace?: string,
 *   occurrences?: OccurrenceObservation[]}>} entries
 * @returns {boolean} se algo mudou */
function applyObservations(document, entries) {
  let changed = false;
  for (const { scheduleId, date, namespace = '', occurrences = [] } of entries) {
    assertScheduleId(scheduleId);
    if (date !== null) assertIsoDate(date, 'next_date inválido (YYYY-MM-DD)');
    const entry = entryOf(document, scheduleId);
    /** @type {Record<string, ScheduleOccurrenceRecord>} */
    const merged = { ...entry.occurrences };
    for (const occurrence of occurrences) {
      assertIsoDate(occurrence.date, 'data da ocorrência inválida (YYYY-MM-DD)');
      merged[occurrence.date] = occurrenceRecord(occurrence);
    }
    const evidenceChanged = occurrences.some(occurrence =>
      JSON.stringify(merged[occurrence.date]) !== JSON.stringify(entry.occurrences[occurrence.date]));
    if (entry.nextDate === date && (entry.namespace || '') === namespace && !evidenceChanged) continue;
    document.schedules[scheduleId] = { nextDate: date, namespace, occurrences: merged };
    changed = true;
  }
  return changed;
}

/** Retira a referência das outras datas sem descartar os pagamentos restantes.
 * @param {Record<string, ScheduleOccurrenceRecord>} occurrences
 * @param {string} date @param {string} transactionId */
function releasePreviousPayment(occurrences, date, transactionId) {
  let changed = false;
  for (const [due, entry] of Object.entries(occurrences)) {
    if (due === date || entry.status !== 'paga' || !entry.transactionId) continue;
    const ids = [entry.transactionId, ...(entry.additionalTransactionIds ?? [])];
    if (!ids.includes(transactionId)) continue;
    const [remaining, ...additionalTransactionIds] = ids.filter(id => id !== transactionId);
    occurrences[due] = remaining
      ? { status: 'paga', source: entry.source, transactionId: remaining,
        ...(additionalTransactionIds.length ? { additionalTransactionIds } : {}) }
      : { status: 'pendente', source: 'inferida' };
    changed = true;
  }
  return changed;
}

/**
 * Registro persistido das ocorrências. Injetável (`filePath`, o JSON legado, e `db`)
 * para os testes; o singleton usa o CACHE_DIR da instalação.
 * @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options]
 */
function createScheduleOccurrencesStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'schedule-occurrences', versao: SCHEMA_VERSION, padrao: emptyDocument,
    arquivoLegado: filePath, db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid schedule occurrences document');
      return document;
    },
  });

  const read = () => /** @type {ScheduleOccurrencesDocument} */ (documents.ler());

  /** Marca barata do documento, para cache de leitura no frontend. */
  const stamp = () => documents.marca();

  /** Último `next_date` observado no mesmo orçamento, âncora das divergências.
   * @param {string} scheduleId @param {string} [namespace] @returns {string|null}
   */
  function nextDateFor(scheduleId, namespace = '') {
    const entry = entryOf(read(), scheduleId);
    return (entry.namespace || '') === namespace ? entry.nextDate : null;
  }

  /**
   * Guarda os `next_date` observados e a evidência de quitação numa única escrita.
   * Repetir a observação com os mesmos valores não altera o documento.
   * @param {Array<{scheduleId: string, date: string|null, namespace?: string,
   *   occurrences?: OccurrenceObservation[]}>} entries
   */
  function observeMany(entries = []) {
    // Consulta MCP reconcilia em memória; quem grava a observação são as telas.
    if (entries.length === 0 || isReadOnlyDomain()) return;
    // Observação repetida (cada abertura de tela) não grava nem toma a trava de escrita.
    if (!applyObservations(read(), entries)) return;
    documents.atualizar(/** @param {ScheduleOccurrencesDocument} document */ document => {
      applyObservations(document, entries);
      return document;
    });
  }

  /**
   * Guarda o `next_date` vigente sem tocar nas ocorrências. Só grava quando muda.
   * @param {string} scheduleId @param {string|null} date @param {string} [namespace]
   */
  function observeNextDate(scheduleId, date, namespace = '') {
    observeMany([{ scheduleId, date, namespace }]);
  }

  /**
   * Grava a ocorrência e move a referência do pagamento na mesma escrita.
   * @param {{scheduleId: string, date: string, status: string, source: string, transactionId?: string,
   *   preserveResolved?: (document: ScheduleOccurrencesDocument) => boolean}} occurrence
   */
  function record({ scheduleId, date, status, source, transactionId, preserveResolved }) {
    assertScheduleId(scheduleId);
    assertIsoDate(date, 'data da ocorrência inválida (YYYY-MM-DD)');
    const entry = occurrenceRecord({ status, source, transactionId });
    const document = documents.atualizar(/** @param {ScheduleOccurrencesDocument} document */ document => {
      const current = entryOf(document, scheduleId);
      const preserve = preserveResolved?.(document);
      const occurrences = { ...current.occurrences };
      const moved = status === 'paga' && transactionId
        && releasePreviousPayment(occurrences, date, transactionId);
      if (preserve && !moved) return MANTER;
      if (!preserve) occurrences[date] = entry;
      document.schedules[scheduleId] = {
        nextDate: current.nextDate, namespace: current.namespace, occurrences,
      };
      return document;
    });
    return entryOf(document, scheduleId).occurrences[date];
  }

  /**
   * Grava a ocorrência e o `next_date` observado numa única escrita (a
   * reconciliação grava várias de uma vez).
   * @param {{scheduleId: string, nextDate?: string|null,
   *   occurrences?: OccurrenceObservation[]}} batch
   */
  function recordBatch({ scheduleId, nextDate, occurrences = [] }) {
    assertScheduleId(scheduleId);
    documents.atualizar(/** @param {ScheduleOccurrencesDocument} document */ document => {
      const current = entryOf(document, scheduleId);
      /** @type {Record<string, ScheduleOccurrenceRecord>} */
      const merged = { ...current.occurrences };
      for (const occurrence of occurrences) {
        assertIsoDate(occurrence.date, 'data da ocorrência inválida (YYYY-MM-DD)');
        merged[occurrence.date] = occurrenceRecord(occurrence);
      }
      const next = nextDate === undefined ? current.nextDate : nextDate;
      if (next !== null) assertIsoDate(next, 'next_date inválido (YYYY-MM-DD)');
      document.schedules[scheduleId] = { nextDate: next, namespace: current.namespace, occurrences: merged };
      return document;
    });
  }

  return { filePath, read, stamp, nextDateFor, observeNextDate, observeMany, record, recordBatch, importarLegado: documents.importarLegado };
}

/**
 * Primeiro dia (YYYYMMDD) em que um pagamento antecipado ainda quita a
 * ocorrência: `MATCH_ADVANCE_DAYS` dias de calendário antes. Subtrair do
 * inteiro cruza o mês errado (01/fev - 2 = 20260199) e recusa o pagamento.
 * @param {number} dateInt
 * @returns {number}
 */
function matchStartInt(dateInt) {
  const start = calendar.parseAbDate(dateInt);
  start.setDate(start.getDate() - MATCH_ADVANCE_DAYS);
  return calendar.abDateInt(start);
}

/** `unsettled`: segue visível, mas não quita ocorrência.
 * @typedef {{id?: string, date: number, isChild?: boolean, parentId?: string|null,
 *   aliasIds?: string[], unsettled?: boolean}} LinkedPayment */
/** @typedef {LinkedPayment & {accountId?: string|null, peerId?: string|null,
 *   peerParentId?: string|null, scheduleAccountId?: string|null}} TransferPayment */

/** @template {LinkedPayment} T @param {T} payment @returns {string|T['id']} */
function paymentKey(payment) {
  return (payment.isChild && payment.parentId) || payment.id;
}

/**
 * Um split tem a identidade do pai. Quando ele tem a FK, sua data prevalece.
 * @template {LinkedPayment} T @param {T[]} linked @returns {T[]}
 */
function coverageTransactions(linked) {
  const ordered = [...linked].sort((a, b) =>
    Number(Boolean(a.isChild)) - Number(Boolean(b.isChild)) || a.date - b.date
    || (a.id ?? '').localeCompare(b.id ?? ''));
  const seen = new Set();
  return ordered.filter(payment => {
    const key = paymentKey(payment);
    if (key && seen.has(key)) return false;
    if (!Number.isFinite(payment.date)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Pares de transferência entre os vínculos, pelo campo da transferência
 * (`peerId`), nunca por valor ou data. Em `[whole, leg]`, `whole` é o lado do
 * split: o filho ou, sem o filho vinculado, o pai.
 * @template {TransferPayment} T @param {T[]} linked
 */
function transferPairs(linked) {
  const rowOf = new Map(linked.map(payment => [payment.id, payment]));
  const splits = [];
  const plain = [];
  for (const leg of linked) {
    const peer = rowOf.get(leg.peerId) ?? rowOf.get(leg.peerParentId);
    if (!peer || leg.isChild) continue;
    if (peer.isChild || leg.peerParentId === peer.id) splits.push([peer, leg]);
    else plain.push([peer, leg]);
  }
  return { splits, plain };
}

/**
 * Chaves que repetem outro pagamento, cada uma com a chave que fica no lugar,
 * e os filhos que ficam sem par quando o split é aberto. O split fica inteiro,
 * salvo quando a conta do agendamento só tem as entradas: aí cada entrada é um
 * pagamento.
 * @template {TransferPayment} T @param {T[]} linked
 * @returns {{replaced: Map<string, string[]>, orphans: Set<T>}}
 */
function replacedByPeer(linked) {
  const accountId = linked[0]?.scheduleAccountId;
  const own = new Set(linked.filter(payment => payment.accountId === accountId).map(paymentKey));
  const { splits, plain } = transferPairs(linked);
  const opened = new Set(splits
    .filter(([whole, leg]) => own.has(paymentKey(leg)) && !own.has(paymentKey(whole)))
    .map(([whole]) => paymentKey(whole)));
  const replaced = new Map();
  const replace = (key, kept) => replaced.set(key, [...(replaced.get(key) ?? []), kept]);
  for (const [whole, leg] of splits) {
    const [key, legKey] = [paymentKey(whole), paymentKey(leg)];
    if (opened.has(key)) replace(key, legKey);
    else replace(legKey, key);
  }
  for (const pair of plain) {
    const [kept, dropped] = pair.map(paymentKey).sort((a, b) =>
      Number(own.has(b)) - Number(own.has(a)) || a.localeCompare(b));
    replaced.set(dropped, [kept]);
  }
  const paired = new Set(splits.map(([whole]) => whole));
  const orphans = new Set(linked.filter(payment =>
    payment.isChild && opened.has(paymentKey(payment)) && !paired.has(payment)));
  return { replaced, orphans };
}

/**
 * O Actual copia a FK para a outra perna da transferência: as duas são UM
 * pagamento. Fica a perna da conta do agendamento (sem ela, o split ou o menor
 * ID) e `aliasIds` guarda o que saiu, para os registros gravados com o ID da
 * outra perna. O filho vinculado sem par num split aberto volta sozinho, sem
 * quitar.
 * @template {TransferPayment} T
 * @param {T[]} linked vínculos de UM agendamento
 * @returns {Array<T & {aliasIds?: string[], unsettled?: boolean}>}
 */
function oneSidePerTransfer(linked) {
  const { replaced, orphans } = replacedByPeer(linked);
  const aliases = new Map();
  for (const payment of linked) {
    const key = paymentKey(payment);
    const kept = replaced.get(key);
    if (!kept) continue;
    // O filho responde pela própria entrada; o pai, por todas as do split.
    const targets = kept.includes(payment.peerId) ? [payment.peerId] : kept;
    for (const target of targets) {
      aliases.set(target, [...(aliases.get(target) ?? []), payment.id, key]);
    }
  }
  const kept = linked.filter(payment => !replaced.has(paymentKey(payment))).map(payment => {
    const ids = aliases.get(paymentKey(payment));
    return ids ? { ...payment, aliasIds: [...new Set(ids)] } : payment;
  });
  // Sem o pai na identidade, o órfão não herda o vencimento das entradas.
  return kept.concat([...orphans].map(payment =>
    ({ ...payment, isChild: false, parentId: null, unsettled: true })));
}

/**
 * Se os membros de um split têm FKs distintas, só o agendamento da entrada
 * representativa recebe o pagamento. Mantenha seus membros para ler vínculos
 * gravados anteriormente com o ID de um filho. As pernas de transferência só são
 * reduzidas depois, entre as que ficaram no agendamento.
 * @template {TransferPayment} T @param {Map<string, T[]>} linked
 */
function coverageBySchedule(linked) {
  const owners = new Map();
  for (const [scheduleId, payments] of linked) {
    for (const payment of payments) owners.set(payment, scheduleId);
  }
  const scheduleOf = new Map(coverageTransactions([...owners.keys()])
    .map(payment => [paymentKey(payment), owners.get(payment)]));
  return new Map([...linked].map(([id, payments]) =>
    [id, oneSidePerTransfer(
      payments.filter(payment => scheduleOf.get(paymentKey(payment)) === id))]));
}

/**
 * Lançamentos que cada registro pago pode reservar, na ordem de resolução: o ID
 * exato, o apelido de um só lançamento e, por fim, o de vários (o pai do split
 * aberto), que leva o primeiro livre por data e ID.
 * @template {LinkedPayment} T
 * @param {Map<number, ScheduleOccurrenceRecord>} records
 * @param {T[]} linked @param {Set<T>} available um por pagamento
 * @returns {Array<{dateInt: number, rank: number, payments: T[]}>}
 */
function recordClaims(records, linked, available) {
  const byKey = new Map([...available].map(payment => [paymentKey(payment), payment]));
  const aliases = new Map();
  for (const payment of linked) {
    for (const id of [payment.id, ...(payment.aliasIds ?? [])]) {
      aliases.set(id, (aliases.get(id) ?? new Set()).add(paymentKey(payment)));
    }
  }
  const claim = (dateInt, id) => {
    if (byKey.has(id)) return { dateInt, rank: 0, payments: [byKey.get(id)] };
    const keys = aliases.get(id) ?? new Set();
    const payments = [...available].filter(payment => keys.has(paymentKey(payment)))
      .sort((a, b) => a.date - b.date || (a.id ?? '').localeCompare(b.id ?? ''));
    return { dateInt, rank: payments.length > 1 ? 2 : 1, payments };
  };
  return [...records]
    .filter(([, entry]) => entry.status === 'paga' && entry.transactionId)
    .flatMap(([dateInt, entry]) => [entry.transactionId, ...(entry.additionalTransactionIds ?? [])]
      .map(id => claim(dateInt, id)))
    .sort((a, b) => a.rank - b.rank || a.dateInt - b.dateInt);
}

/**
 * Aplica os pulos e separa os registros. O vínculo numa data que o calendário não
 * tem (cálculo de uma versão anterior) espera, para o pagamento poder quitar uma
 * data da regra.
 * @param {Map<number, ScheduleOccurrenceRecord>} records
 * @param {Set<number>} offCalendar
 * @param {Map<number, ScheduleOccurrenceRecord>} covered
 */
function _partitionRecords(records, offCalendar, covered) {
  const immediate = new Map();
  const deferred = new Map();
  for (const [dateInt, entry] of records) {
    if (entry.status === 'pulada') covered.set(dateInt, { ...entry });
    const waits = entry.source === 'vinculo' && offCalendar.has(dateInt);
    (waits ? deferred : immediate).set(dateInt, entry);
  }
  return { immediate, deferred };
}

/** Cada registro leva o primeiro candidato ainda livre.
 * @template {LinkedPayment} T
 * @param {Array<{dateInt: number, payments: T[]}>} claims @param {Set<T>} available
 * @param {(dateInt: number, payment: T) => void} settle */
function _reserve(claims, available, settle) {
  for (const { dateInt, payments } of claims) {
    const payment = payments.find(candidate => available.has(candidate));
    if (payment) settle(dateInt, payment);
  }
}

/** Datas cujos registros têm candidatos e nenhum ficou livre.
 * @template {LinkedPayment} T
 * @param {Array<{dateInt: number, payments: T[]}>} claims @param {Set<T>} available
 * @returns {number[]} */
function _supersededDates(claims, available) {
  const lost = new Map();
  for (const { dateInt, payments } of claims) {
    const taken = payments.length > 0 && !payments.some(payment => available.has(payment));
    lost.set(dateInt, taken && (lost.get(dateInt) ?? true));
  }
  return [...lost].filter(([, all]) => all).map(([dateInt]) => dateInt);
}

/** Primeiro pagamento em ou após a data, ou só depois dela se o limite for aberto.
 * @param {LinkedPayment[]} payments @param {number} date @param {boolean} after */
function paymentStart(payments, date, after) {
  let low = 0;
  let high = payments.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const paid = payments[mid].date;
    if (paid < date || (after && paid === date)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** IDs dos membros vinculados que ficaram fora da contagem de pagamentos.
 * @param {LinkedPayment[]} linked @param {Set<LinkedPayment>} representatives */
function otherPaymentIds(linked, representatives) {
  /** @type {Map<string, string[]>} */
  const idsByKey = new Map();
  for (const payment of linked) {
    const key = paymentKey(payment);
    if (!key || representatives.has(payment)) continue;
    const ids = idsByKey.get(key) ?? [];
    for (const id of [payment.id, ...(payment.aliasIds ?? [])]) if (id) ids.push(id);
    idsByKey.set(key, ids);
  }
  return idsByKey;
}

/**
 * Registros de vínculo reservam a transação enquanto a FK existir. Todas as
 * demais atribuições passam primeiro pelas datas exatas, depois pela janela
 * de antecipação. No histórico, o atraso termina no início da janela da
 * ocorrência seguinte. Uma âncora resolvida permite recuperar atrasos nas
 * datas intermediárias. Datas puladas ficam fora do pareamento.
 * Vínculo em data de `offCalendar` só reserva o que o pareamento não usar;
 * `superseded` lista os que perderam todos os pagamentos para datas da regra.
 * @param {{dates?: number[], nextDateInt: number, observedNextDateInt?: number|null, nextAfterAnchorInt?: number|null,
 *   linked?: LinkedPayment[], records?: Map<number, ScheduleOccurrenceRecord>, maxPaymentDate?: number,
 *   offCalendar?: Set<number>,
 *   matchStart?: (dateInt: number) => number}} input
 */
function deriveOccurrences({ dates = [], nextDateInt, observedNextDateInt = null, nextAfterAnchorInt = null,
  linked = [], records = new Map(), offCalendar = new Set(),
  maxPaymentDate = Infinity, matchStart = matchStartInt }) {
  const anchorInt = observedNextDateInt !== null && observedNextDateInt < nextDateInt ? observedNextDateInt : null;
  const dueCounts = new Map();
  for (const date of dates) {
    if (Number.isFinite(date)) dueCounts.set(date, (dueCounts.get(date) ?? 0) + 1);
  }
  if (anchorInt !== null && !dueCounts.has(anchorInt)) dueCounts.set(anchorInt, 1);
  const candidates = [...dueCounts.keys()].sort((a, b) => a - b);
  const afterAnchor = anchorInt === null ? null : candidates.find(due => due > anchorInt) ?? nextDateInt;
  const anchorEnd = afterAnchor === null ? null : matchStart(Math.min(afterAnchor, nextAfterAnchorInt ?? nextDateInt, nextDateInt));
  /** @type {Map<number, ScheduleOccurrenceRecord>} */
  const covered = new Map();
  /** @type {Map<number, number>} */
  const paidCounts = new Map();
  /** @type {Map<string, number>} */
  const paymentDueDates = new Map();
  /** @type {Map<number, string[]>} */
  const latePayments = new Map();
  const settling = linked.filter(payment => !payment.unsettled);
  const payments = coverageTransactions(settling).sort((a, b) => a.date - b.date);
  const available = new Set(payments);
  const memberIds = otherPaymentIds(settling, available);
  const settle = (dateInt, payment) => {
    available.delete(payment);
    const key = paymentKey(payment);
    const others = key ? memberIds.get(key) : undefined;
    const ids = [key, payment.id, ...(payment.aliasIds ?? []), ...(others ?? [])];
    for (const id of ids) if (id) paymentDueDates.set(id, dateInt);
    paidCounts.set(dateInt, (paidCounts.get(dateInt) ?? 0) + 1);
    if (!covered.has(dateInt)) covered.set(dateInt, { status: 'paga', source: 'vinculo',
      ...(payment.id ? { transactionId: payment.id } : {}) });
  };
  const linkable = new Set(available);
  const { immediate, deferred } = _partitionRecords(records, offCalendar, covered);
  _reserve(recordClaims(immediate, settling, available), available, settle);
  /** @param {(due: number, index: number) => [number, number]|null} rangeFor */
  const assign = (rangeFor, late = false) => {
    for (const [index, due] of candidates.entries()) {
      if (available.size === 0) break;
      if (covered.get(due)?.status === 'pulada') continue;
      let remaining = dueCounts.get(due) - (paidCounts.get(due) ?? 0);
      if (late && due === anchorInt) remaining = Math.min(remaining, 1 - (paidCounts.get(due) ?? 0));
      if (remaining <= 0) continue;
      const range = rangeFor(due, index);
      if (!range) continue;
      const [start, end] = range;
      for (let i = paymentStart(payments, start, late); i < payments.length; i++) {
        const payment = payments[i];
        if (payment.date > maxPaymentDate || (late ? payment.date >= end : payment.date > end)) break;
        if (!available.has(payment)) continue;
        settle(due, payment);
        if (late && payment.id) {
          if (!latePayments.has(due)) latePayments.set(due, []);
          latePayments.get(due).push(payment.id);
        }
        if (--remaining === 0) break;
      }
    }
  };
  assign(due => [due, due]);
  assign(due => {
    const start = matchStart(due);
    return start < due ? [start, due] : null;
  });
  assign((due, index) => {
    if (due < (anchorInt ?? nextDateInt) || due > nextDateInt || matchStart(due) === due) return null;
    if (due === anchorInt && anchorEnd !== null) return due < anchorEnd ? [due, anchorEnd] : null;
    if (due === nextDateInt) return [due, Infinity];
    if (anchorInt === null) return null;
    const anchorResolved = covered.get(anchorInt)?.status === 'pulada' || isManualResolution(records.get(anchorInt))
      || (paidCounts.get(anchorInt) ?? 0) >= dueCounts.get(anchorInt);
    if (!anchorResolved) return null;
    const end = matchStart(Math.min(candidates[index + 1] ?? nextDateInt, nextDateInt));
    return end > due ? [due, end] : null;
  }, true);
  const waiting = recordClaims(deferred, settling, linkable);
  const superseded = _supersededDates(waiting, available);
  _reserve(waiting, available, settle);
  const inferred = candidates.filter(dateInt => dateInt < nextDateInt
    && covered.get(dateInt)?.status !== 'pulada' && (paidCounts.get(dateInt) ?? 0) < dueCounts.get(dateInt)
    && !isManualResolution(records.get(dateInt))
    && (records.get(dateInt)?.status === 'pendente' || (anchorInt !== null && dateInt > anchorInt)));
  const lastCoveredInt = covered.size > 0 ? Math.max(...covered.keys()) : null;
  return { covered, paidCounts, paymentDueDates, latePayments, inferred, lastCoveredInt, anchorInt, superseded };
}

/** Registros antigos de "Já paga" encerram a divergência sem comprovar pagamento.
 * @param {ScheduleOccurrenceRecord|undefined} record */
function isManualResolution(record) {
  return record?.status === 'paga' && record.source === 'manual' && !record.transactionId;
}

/**
 * Estado de uma data na derivação: a coberta, a inferida ou `null` (histórico
 * ou data fora do intervalo analisado).
 * @param {ReturnType<typeof deriveOccurrences>} derived
 * @param {number} dateInt
 * @returns {ScheduleOccurrenceRecord|null}
 */
function statusOf(derived, dateInt) {
  const covered = derived.covered.get(dateInt);
  if (covered) return { ...covered };
  if (derived.inferred.includes(dateInt)) return { status: 'pendente', source: 'inferida', divergence: true };
  return null;
}

/** @param {Map<string, ScheduleOccurrenceRecord>} records @returns {Map<number, ScheduleOccurrenceRecord>} */
function recordsByDateInt(records) {
  const byDate = new Map();
  for (const [date, entry] of records) {
    const dateInt = Number(date.replace(/-/g, ''));
    if (Number.isFinite(dateInt)) byDate.set(dateInt, entry);
  }
  return byDate;
}

const scheduleOccurrencesStore = createScheduleOccurrencesStore();

module.exports = {
  resolvedOccurrence,
  MATCH_ADVANCE_DAYS,
  SCHEMA_VERSION,
  coverageBySchedule,
  coverageTransactions,
  createScheduleOccurrencesStore,
  deriveOccurrences,
  emptyDocument,
  isManualResolution,
  matchStartInt,
  paymentKey,
  recordsByDateInt,
  scheduleOccurrencesStore,
  statusOf,
  dateIntToIso,
};
