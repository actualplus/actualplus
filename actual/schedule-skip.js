'use strict';
// @ts-check

const { warn, errMsg } = require('../lib/utils.js');

/**
 * @param {string} code @param {string} message
 * @returns {Error & {code: string}}
 */
function scheduleError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** Recorrente = regra com `frequency`; data única (string ou só `start`) não tem próxima ocorrência.
 * @param {any} date */
function isRecurring(date) {
  return Boolean(date && typeof date === 'object' && date.frequency);
}

/**
 * "Pular agendamento": avança o agendamento para a próxima data SEM lançar a
 * transação (o "Skip next date" da UI do Actual). A API pública não expõe
 * agendamentos; o handler interno `schedule/skip-next-date` é o mesmo da UI.
 * Recusa antes de escrever o que não tem próxima ocorrência e o que não é a
 * ocorrência que o usuário viu: `expectedDate` precisa ser o `next_date` vigente.
 * Depois da gravação, falha do `sync` vira `syncPending: true` (não é erro).
 * @param {any} ab API do Actual (`@actual-app/api`)
 * @param {string} id @param {string} expectedDate data (YYYY-MM-DD) da ocorrência exibida
 * @returns {Promise<{previousDate: string|null, nextDate: string|null, syncPending?: boolean}>}
 */
async function skipScheduleNextDate(ab, id, expectedDate) {
  if (typeof id !== 'string' || !id) throw scheduleError('SCHEDULE_NOT_FOUND', 'agendamento não encontrado');
  const send = ab.internal?.send;
  if (typeof send !== 'function') throw scheduleError('SCHEDULE_UNSUPPORTED', 'SDK não expõe internal.send para pular agendamento');
  const before = (await ab.getSchedules()).find((/** @type {any} */ s) => s.id === id);
  if (!before) throw scheduleError('SCHEDULE_NOT_FOUND', 'agendamento não encontrado');
  if (before.completed) throw scheduleError('SCHEDULE_COMPLETED', 'agendamento já concluído');
  if (!isRecurring(before.date)) throw scheduleError('SCHEDULE_NO_NEXT_DATE', 'agendamento de data única não tem próxima data');
  if (typeof expectedDate !== 'string' || expectedDate !== before.next_date) {
    throw scheduleError('SCHEDULE_DATE_MISMATCH', 'a data exibida não é a próxima ocorrência do agendamento');
  }
  await send.call(ab.internal, 'schedule/skip-next-date', { id });
  let syncPending = false;
  if (typeof ab.sync === 'function') {
    try { await ab.sync(); } catch (e) {
      // O pulo já está gravado localmente: falha de rede não desfaz nem invalida a operação.
      syncPending = true;
      warn(`  ⚠️  agendamento pulado, mas a sincronização falhou (o daemon retoma): ${errMsg(e)}`);
    }
  }
  const after = (await ab.getSchedules()).find((/** @type {any} */ s) => s.id === id);
  return { previousDate: before.next_date ?? null, nextDate: after?.next_date ?? null, ...(syncPending ? { syncPending } : {}) };
}

module.exports = { skipScheduleNextDate };
