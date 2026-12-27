'use strict';
// @ts-check
// Ações sobre a ocorrência exata de um agendamento: Pular, "Já paga" e
// "Vincular pagamento". Toda ação grava no registro do Actual+ (fonte da
// divergência) e, quando o Actual também precisa saber, na sequência dele:
// pular a ocorrência vigente usa o mesmo `skip-next-date` da UI do Actual; um
// lançamento escolhido recebe a FK `schedule`; uma ocorrência passada só existe
// no registro (o `next_date` já andou por ela).

const { withDb } = require('./db.js');
const dates = require('../lib/dates.js');
const sdk = require('./sdk.js');
const {
  _fetchAllScheduleRows, _fetchCategoryMap, _fetchScheduleCoverage, _scheduleRule, isScheduleOccurrence,
  _deriveScheduleDivergence, _budgetNamespace, _scheduleNamespace, _scheduleDates,
} = require('./cash-events.js');
const { scheduleOccurrencesStore, dateIntToIso, resolvedOccurrence } = require('./schedule-occurrences.js');

/** @typedef {import('./schedule-occurrences.js').ScheduleOccurrenceRecord} ScheduleOccurrenceRecord */
/** @typedef {import('./schedule-occurrences.js').ScheduleOccurrencesDocument} ScheduleOccurrencesDocument */

/** @param {string} code @param {string} message @returns {Error & {code: string}} */
function scheduleActionError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** @param {string} isoDate @returns {number} */
const toInt = isoDate => Number(isoDate.replace(/-/g, ''));

// Filhos de split ficam fora do vínculo: `updateTransaction` parcial reconstrói
// o filho (`makeChild`) e zera valor, categoria e notas — a mesma trava de
// `EDIT_LOCK_SQL` em insights.js. O pai já era excluído para não duplicar o
// split; a linha do filho também não pode receber a FK `schedule`.
const PAYMENT_ELIGIBLE_SQL = `t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
  AND (t.isChild IS NULL OR t.isChild = 0)`;

/**
 * O lançamento pode receber o vínculo? Revalida no servidor o mesmo filtro da
 * consulta de candidatos, para que um id de split enviado direto à rota seja
 * recusado antes de qualquer escrita no Actual.
 * @param {string} transactionId @param {string} accountId @returns {boolean}
 */
function isEligiblePayment(transactionId, accountId) {
  return withDb(db => Boolean(db.prepare(`
    SELECT 1 FROM transactions t
    WHERE ${PAYMENT_ELIGIBLE_SQL} AND t.id = ? AND t.acct = ?
  `).get(transactionId, accountId)));
}

/** @param {string} id @returns {object} */
function findScheduleRow(id) {
  const row = withDb(db => _fetchAllScheduleRows(db, _fetchCategoryMap(db)).find(item => item.id === id));
  if (!row) throw scheduleActionError('SCHEDULE_NOT_FOUND', 'agendamento não encontrado');
  return row;
}

/**
 * Só os pagamentos atribuídos a esta data protegem o registro e valem para um retry.
 * @param {object|null} row @param {string} scheduleId @param {string} date
 * @param {ScheduleOccurrencesDocument} [document]
 * @returns {ScheduleOccurrenceRecord|undefined}
 */
function activeResolution(row, scheduleId, date, document = scheduleOccurrencesStore.read()) {
  const current = document.schedules[scheduleId]?.occurrences[date];
  if (current?.status !== 'paga') return current;
  if (!current.transactionId) return current.source === 'manual' ? current : undefined;
  if (!row) return undefined;
  const due = toInt(date);
  const rule = _scheduleRule(row._date);
  const display = rule?.frequency ? undefined : { dates: _scheduleDates(row, due, due), fromInt: due, toInt: due };
  const paymentDueDates = withDb(db => _deriveScheduleDivergence(row, rule,
    _fetchScheduleCoverage(db).get(scheduleId) ?? [], document, _scheduleNamespace(_budgetNamespace(db), row),
    display)?.paymentDueDates);
  const [transactionId, ...additionalTransactionIds] =
    [current.transactionId, ...(current.additionalTransactionIds ?? [])].filter(id => paymentDueDates?.get(id) === due);
  if (!transactionId) return undefined;
  return { ...current, transactionId, additionalTransactionIds };
}

/** @param {object|null} row
 * @param {Omit<Parameters<typeof scheduleOccurrencesStore.record>[0], 'preserveResolved'>} occurrence */
function recordResolution(row, occurrence) {
  const { scheduleId, date, status, transactionId } = occurrence;
  return scheduleOccurrencesStore.record({ ...occurrence,
    preserveResolved: document => resolvedOccurrence(activeResolution(row, scheduleId, date, document), status, transactionId) });
}

/**
 * Pula uma ocorrência. Data igual ao `next_date` é o "Skip next date" do Actual
 * (avança a agenda) e também fica registrada como `pulada`; data anterior é
 * uma ocorrência que já ficou para trás — o registro a marca sem tocar no
 * Actual, que é o que resolve a divergência.
 * @param {string} id @param {string} isoDate
 * @returns {Promise<{previousDate: string|null, nextDate: string|null, syncPending?: boolean}>}
 */
async function skipScheduleOccurrence(id, isoDate, { skipNext = sdk.skipScheduleNextDate } = {}) {
  let row = null;
  try { row = findScheduleRow(id); }
  catch (error) {
    // Sem banco legível (ou id que só o SDK conhece), a autoridade é o próprio
    // `skip-next-date`: deixa ele recusar. Mantém o contrato da rota testável
    // com um `skipNext` injetado.
    if (skipNext === sdk.skipScheduleNextDate) throw error;
  }
  const dateInt = toInt(isoDate);
  // Série concluída não tem agenda para avançar: o pulo é só o registro.
  const nextDate = !row || row.completed ? null : dateIntToIso(row.next_date);
  const current = activeResolution(row, id, isoDate);
  if (resolvedOccurrence(current, 'pulada')) return { previousDate: isoDate, nextDate };
  if (row && !isScheduleOccurrence(row, _scheduleRule(row._date), dateInt)) {
    throw scheduleActionError('SCHEDULE_DATE_MISMATCH', 'a data não é uma ocorrência do agendamento');
  }
  const advance = !row || (!row.completed && dateInt === Number(row.next_date));
  const result = advance ? await skipNext(id, isoDate) : null;
  if (!result?.dryRun) {
    recordResolution(row, { scheduleId: id, date: isoDate, status: 'pulada', source: 'pular' });
  }
  return { previousDate: result?.dryRun ? isoDate : result?.previousDate ?? isoDate,
    nextDate: advance ? result?.nextDate ?? null : nextDate,
    ...(!result?.dryRun && result?.syncPending ? { syncPending: true } : {}) };
}

/**
 * "Já paga": marca a ocorrência como paga sem lançamento. Resolve a divergência
 * e ela não volta na leitura seguinte.
 * @param {string} id @param {string} isoDate
 * @returns {{date: string, status: 'paga'}}
 */
function markScheduleOccurrencePaid(id, isoDate) {
  const row = findScheduleRow(id);
  if (!isScheduleOccurrence(row, _scheduleRule(row._date), toInt(isoDate))) {
    throw scheduleActionError('SCHEDULE_DATE_MISMATCH', 'a data não é uma ocorrência do agendamento');
  }
  recordResolution(row, { scheduleId: id, date: isoDate, status: 'paga', source: 'manual' });
  return { date: isoDate, status: 'paga' };
}

/**
 * Candidatos a pagamento para uma ocorrência: lançamentos da MESMA conta entre
 * 45 dias antes e 45 dias depois do vencimento, do mais próximo do valor
 * agendado para o mais distante. O usuário confirma qual é o pagamento.
 * @param {string} id @param {string} isoDate @param {object} [db]
 * @returns {Array<{id: string, date: string, amount: number, payee: string, currency: 'BRL'|'USD'}>}
 */
function fetchSchedulePaymentCandidates(id, isoDate, db) {
  const compute = _db => {
    const row = _fetchAllScheduleRows(_db, _fetchCategoryMap(_db)).find(item => item.id === id);
    if (!row) throw scheduleActionError('SCHEDULE_NOT_FOUND', 'agendamento não encontrado');
    const fromInt = dates.abDateInt(dates.parseIso(dates.addDays(isoDate, -45)));
    const toIntDate = dates.abDateInt(dates.parseIso(dates.addDays(isoDate, 45)));
    const amount = Number(row._amount) || 0;
    return _db.prepare(`
      SELECT t.id, t.date, t.amount, COALESCE(NULLIF(p.name, ''), NULLIF(t.notes, ''), '') AS payee
      FROM transactions t
      LEFT JOIN payees p ON p.id = t.description AND p.tombstone = 0
      WHERE ${PAYMENT_ELIGIBLE_SQL}
        AND t.acct = ? AND (t.schedule IS NULL OR t.schedule = '')
        AND t.date >= ? AND t.date <= ?
      ORDER BY ABS(t.amount - ?),
        ABS(julianday(substr(CAST(t.date AS TEXT), 1, 4) || '-'
          || substr(CAST(t.date AS TEXT), 5, 2) || '-'
          || substr(CAST(t.date AS TEXT), 7, 2)) - julianday(?)),
        t.date DESC
      LIMIT 20
    `).all(row.sourceAccount, fromInt, toIntDate, amount, isoDate)
      .map(candidate => ({ id: candidate.id, date: dateIntToIso(candidate.date),
        amount: candidate.amount, payee: candidate.payee || '',
        currency: row.sourceUsd ? 'USD' : 'BRL' }));
  };
  return db ? compute(db) : withDb(compute);
}

/**
 * Vincula um lançamento existente à ocorrência: grava a FK no Actual e a
 * ocorrência `paga` com o `transactionId` no registro do Actual+.
 * @param {string} id @param {string} isoDate @param {string} transactionId
 * @returns {Promise<{date: string, status: 'paga', transactionId: string, syncPending?: boolean}>}
 */
async function linkScheduleOccurrence(id, isoDate, transactionId) {
  if (typeof transactionId !== 'string' || transactionId.trim() === '') {
    throw scheduleActionError('SCHEDULE_TRANSACTION_INVALID', 'lançamento inválido');
  }
  const row = findScheduleRow(id);
  if (!isScheduleOccurrence(row, _scheduleRule(row._date), toInt(isoDate))) {
    throw scheduleActionError('SCHEDULE_DATE_MISMATCH', 'a data não é uma ocorrência do agendamento');
  }
  const current = activeResolution(row, id, isoDate);
  if (current?.status === 'paga' && (current.transactionId === transactionId
    || current.additionalTransactionIds?.includes(transactionId))) {
    return { date: isoDate, status: 'paga', transactionId };
  }
  if (!isEligiblePayment(transactionId, row.sourceAccount)) {
    throw scheduleActionError('SCHEDULE_TRANSACTION_INVALID', 'lançamento não disponível para este agendamento');
  }
  resolvedOccurrence(current, 'paga', transactionId);
  if (!fetchSchedulePaymentCandidates(id, isoDate).some(candidate => candidate.id === transactionId)) {
    throw scheduleActionError('SCHEDULE_TRANSACTION_INVALID', 'lançamento não disponível para este agendamento');
  }
  const result = await sdk.linkSchedulePayment(transactionId, id);
  if (result.dryRun) return { date: isoDate, status: 'paga', transactionId };
  recordResolution(row, { scheduleId: id, date: isoDate, status: 'paga', source: 'vinculo', transactionId });
  return { date: isoDate, status: 'paga', transactionId, ...(result.syncPending ? { syncPending: true } : {}) };
}

/**
 * Divergências abertas para a checagem de saúde: agendamento, nome e as datas
 * inferidas ainda pendentes (a ocorrência que o Actual saltou).
 * @param {object} [db] @param {Date} [now]
 * @returns {Array<{id: string, name: string, dates: string[]}>}
 */
function fetchOpenScheduleDivergences(db, now = new Date()) {
  const { fetchSchedulesPage } = require('./agendamentos.js');
  const page = fetchSchedulesPage(db, now);
  return page.items
    .filter(item => Array.isArray(item.divergences) && item.divergences.length > 0)
    .map(item => ({ id: item.id, name: item.name || item.id,
      dates: item.divergences.map(occurrence => occurrence.dueDate) }));
}

module.exports = {
  fetchOpenScheduleDivergences,
  fetchSchedulePaymentCandidates,
  linkScheduleOccurrence,
  markScheduleOccurrencePaid,
  skipScheduleOccurrence,
};
