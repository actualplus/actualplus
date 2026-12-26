'use strict';
// @ts-check
// "Pagar" pela Agenda: lança a ocorrência exibida com a data de hoje pela
// operação nativa do Actual (`schedule/post-transaction`), registra a
// ocorrência como paga e leva a agenda para a próxima data. Decide com o
// orçamento sincronizado; repetir completa o que faltou, sem lançar de novo.

const { warn, errMsg } = require('../lib/utils.js');
const calendar = require('../lib/dates.js');
const {
  MATCH_ADVANCE_DAYS, scheduleOccurrencesStore, matchStartInt, dateIntToIso,
} = require('./schedule-occurrences.js');
const { readIntent, writeIntent } = require('./schedule-payments.js');
const { _scheduleDates } = require('./cash-events.js');

/** Limite da sincronização: parada, ela seguraria a trava de escrita do app. */
const SYNC_TIMEOUT_MS = 20_000;

/** @param {string} code @param {string} message @returns {Error & {code: string}} */
function payError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** @param {any} ab @param {string} id */
async function findSchedule(ab, id) {
  const schedule = (await ab.getSchedules()).find((/** @type {any} */ s) => s.id === id);
  if (!schedule) throw payError('SCHEDULE_NOT_FOUND', 'agendamento não encontrado');
  return schedule;
}

/** @typedef {{id: string, date: string, amount: number, account: string,
 *   transfer_id: string|null}} Row */

/** Lançamentos vinculados ao agendamento, em qualquer conta (o split conta pelo pai).
 * @param {any} ab @param {string} scheduleId @returns {Promise<Row[]>} */
async function linkedRows(ab, scheduleId) {
  const { data } = await ab.aqlQuery(ab.q('transactions').filter({ schedule: scheduleId })
    .select(['id', 'date', 'amount', 'account', 'transfer_id']).options({ splits: 'grouped' }));
  return data;
}

/** @param {string} scheduleId */
const recordsOf = scheduleId =>
  scheduleOccurrencesStore.read().schedules[scheduleId]?.occurrences ?? {};

/** Lançamentos que o Actual+ já atribuiu a outra ocorrência, com a outra perna
 * da transferência.
 * @param {string} scheduleId @param {string} dueDate @param {Row[]} rows @returns {Row[]} */
function unclaimed(scheduleId, dueDate, rows) {
  const taken = new Set(Object.entries(recordsOf(scheduleId))
    .filter(([date]) => date !== dueDate)
    .flatMap(([, record]) => [record.transactionId, ...(record.additionalTransactionIds ?? [])])
    .filter(Boolean));
  return rows.filter(row => !taken.has(row.id) && !taken.has(row.transfer_id ?? undefined));
}

/** Vínculos novos desde a intenção, qualquer que seja a conta que as regras deram.
 * @param {string} scheduleId @param {string} dueDate
 * @param {import('./schedule-payments.js').PaymentIntent} intent @param {Row[]} rows
 * @returns {Row[]} */
function freshRows(scheduleId, dueDate, intent, rows) {
  return unclaimed(scheduleId, dueDate, rows)
    .filter(row => !intent.before.includes(row.id))
    .sort((a, b) => Number(b.account === intent.account) - Number(a.account === intent.account)
      || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

/** A data já cai no período de uma ocorrência depois de `dueDate`.
 * @param {any} schedule @param {string} dueDate @param {string} date */
function inLaterPeriod(schedule, dueDate, date) {
  const start = followingStart(schedule, dueDate, calendar.addDays(date, MATCH_ADVANCE_DAYS));
  return start !== null && date >= start;
}

/** Lançamento de outro dia que não o da tentativa e já no período da ocorrência
 * seguinte quita aquela, não esta.
 * @param {any} schedule @param {string} dueDate @param {string} attemptDay @param {Row} row */
function settlesLater(schedule, dueDate, attemptDay, row) {
  if (row.date === attemptDay || row.date === calendar.addDays(attemptDay, 1)) return false;
  return inLaterPeriod(schedule, dueDate, row.date);
}

/** O vínculo novo que é desta ocorrência. Com o dia da tentativa, o que não caiu no
 * período da seguinte; sem ele, também o que houver enquanto a agenda está nela.
 * Havendo vínculo novo e nenhum atribuível, pode ser o desta levado por uma regra:
 * não é oferecido nem se lança outro.
 * @param {any} schedule @param {string} dueDate @param {string|undefined} day
 * @param {Row[]} fresh @returns {Row|null} */
function attributable(schedule, dueDate, day, fresh) {
  const own = fresh.find(row => (day
    ? !settlesLater(schedule, dueDate, day, row)
    : schedule.next_date === dueDate || !inLaterPeriod(schedule, dueDate, row.date)));
  if (!own && fresh.length) {
    throw payError('SCHEDULE_UNCONFIRMED', 'o lançamento anterior não foi confirmado');
  }
  return own ?? null;
}

/** O lançamento desta ocorrência, se uma tentativa anterior já o criou. O
 * observado vale pelo id, na data que for; apagado, não conta.
 * @param {any} ab @param {any} schedule @param {string} dueDate @returns {Promise<Row|null>} */
async function postedBefore(ab, schedule, dueDate) {
  const rows = await linkedRows(ab, schedule.id);
  const record = recordsOf(schedule.id)[dueDate];
  const recorded = rows.find(row => row.id === record?.transactionId);
  if (recorded) return recorded;
  const intent = readIntent(schedule.id, dueDate);
  if (!intent || record?.status === 'paga' || record?.status === 'pulada') return null;
  if (intent.posted) {
    return unclaimed(schedule.id, dueDate, rows).find(row => row.id === intent.posted) ?? null;
  }
  return attributable(schedule, dueDate, intent.day,
    freshRows(schedule.id, dueDate, intent, rows));
}

/** Datas da regra depois de `dueDate`, até `lastDate`.
 * @param {any} schedule @param {string} dueDate @param {string} lastDate @returns {string[]} */
function datesAfter(schedule, dueDate, lastDate) {
  if (!schedule.date?.frequency) return [];
  const toInt = (/** @type {string} */ date) => Number(date.replace(/-/g, ''));
  const row = { _date: JSON.stringify(schedule.date), next_date: toInt(dueDate) };
  return _scheduleDates(row, toInt(calendar.addDays(dueDate, 1)), toInt(lastDate))
    .map(dateIntToIso);
}

/** O Actual dá por quitada toda ocorrência que o lançamento de hoje alcança, e o
 * serviço diário passa por ela. Registra como pendentes as que ninguém pagou.
 * Série já concluída antes do pagamento não tem vencimento novo.
 * @param {any} schedule @param {string} dueDate @param {string} paymentDate */
function keepPending(schedule, dueDate, paymentDate) {
  if (schedule.completed) return;
  const records = recordsOf(schedule.id);
  const reach = calendar.addDays(paymentDate, MATCH_ADVANCE_DAYS);
  const occurrences = datesAfter(schedule, dueDate, reach).filter(date => !records[date])
    .map(date => ({ date, status: 'pendente', source: 'inferida' }));
  if (occurrences.length) {
    scheduleOccurrencesStore.recordBatch({ scheduleId: schedule.id, occurrences });
  }
}

/** @param {any} ab @param {any} schedule */
async function assertOpenAccount(ab, schedule) {
  if (!schedule.account) throw payError('SCHEDULE_NO_ACCOUNT', 'agendamento sem conta');
  const account = (await ab.getAccounts()).find((/** @type {any} */ a) => a.id === schedule.account);
  if (!account || account.closed) throw payError('SCHEDULE_ACCOUNT_CLOSED', 'conta encerrada');
  return account;
}

/** Vencimento que um pagamento anterior deixou para trás, ainda em aberto. Na
 * série concluída a agenda não anda mais: toda pendente ficou para trás.
 * @param {any} schedule @param {string} dueDate */
const isLeftPending = (schedule, dueDate) => (schedule.completed || dueDate < schedule.next_date)
  && recordsOf(schedule.id)[dueDate]?.status === 'pendente';

/** Primeiro dia que já pertence à ocorrência depois de `dueDate`, até `lastDate`.
 * @param {any} schedule @param {string} dueDate @param {string} lastDate @returns {string|null} */
function followingStart(schedule, dueDate, lastDate) {
  const [following] = datesAfter(schedule, dueDate, lastDate);
  return following ? dateIntToIso(matchStartInt(Number(following.replace(/-/g, '')))) : null;
}

/** Primeiro dia que já pertence à ocorrência seguinte; só limita a que ficou para trás.
 * @param {any} schedule @param {string} dueDate @returns {string|null} */
function paymentsEnd(schedule, dueDate) {
  if (dueDate === schedule.next_date) return null;
  return followingStart(schedule, dueDate, schedule.next_date);
}

/** Lançamento que o Actual já conta para esta ocorrência e que o Actual+ não
 * atribuiu a outra: pagar aqui criaria o segundo.
 * @param {any} ab @param {any} schedule @param {string} dueDate */
async function assertUnpaid(ab, schedule, dueDate) {
  const dueInt = Number(dueDate.replace(/-/g, ''));
  const start = dateIntToIso(schedule.posts_transaction ? dueInt : matchStartInt(dueInt));
  const end = paymentsEnd(schedule, dueDate);
  const rows = unclaimed(schedule.id, dueDate, await linkedRows(ab, schedule.id));
  const paid = recordsOf(schedule.id)[dueDate]?.status === 'paga' || rows.some(row =>
    row.account === schedule.account && row.date >= start && (!end || row.date < end));
  if (paid) throw payError('SCHEDULE_ALREADY_PAID', 'a ocorrência já tem pagamento');
}

/** Recusas que valem para a prévia e para o lançamento.
 * @param {any} ab @param {any} schedule @param {string} dueDate */
async function assertPayable(ab, schedule, dueDate) {
  const leftPending = isLeftPending(schedule, dueDate);
  if (schedule.completed && !leftPending) {
    throw payError('SCHEDULE_COMPLETED', 'agendamento já concluído');
  }
  if (dueDate !== schedule.next_date && !leftPending) {
    throw payError('SCHEDULE_DATE_MISMATCH', 'a data exibida não é uma ocorrência em aberto');
  }
  if (readIntent(schedule.id, dueDate)?.unconfirmed) {
    throw payError('SCHEDULE_UNCONFIRMED', 'o lançamento anterior não foi confirmado');
  }
  const account = await assertOpenAccount(ab, schedule);
  await assertUnpaid(ab, schedule, dueDate);
  return account;
}

const syncError = () => payError('SCHEDULE_SYNC_FAILED', 'sem sincronização com o Actual');

/** `sync` com limite. O envio abandonado pode terminar depois; o pagamento não.
 * @param {any} ab @param {number} timeoutMs */
async function syncWithin(ab, timeoutMs) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(reject, timeoutMs, syncError()); });
  try { await Promise.race([ab.sync(), limit]); } finally { clearTimeout(timer); }
}

/** Traz o que foi feito em outros aparelhos e espera o serviço de agendamentos que
 * a sincronização dispara: ele e o pagamento não decidem ao mesmo tempo.
 * Sincronização parada recusa de imediato.
 * @param {any} ab @param {number} timeoutMs @returns {Promise<boolean>} false sem sincronização */
async function refresh(ab, timeoutMs) {
  let synced = true;
  try { await syncWithin(ab, timeoutMs); } catch (e) {
    if (/** @type {{code?: string}} */ (e).code === 'SCHEDULE_SYNC_FAILED') throw e;
    warn(`  ⚠️  pagamento de agendamento sem sincronização: ${errMsg(e)}`);
    synced = false;
  }
  // Lote vazio: entra na fila de gravações do motor, atrás do serviço em curso.
  await ab.internal.send('transactions-batch-update', {});
  return synced;
}

/** O valor que `schedule/post-transaction` lança: a faixa vira o ponto médio.
 * @param {number|{num1: number, num2: number}} amount @returns {number} */
function postedAmount(amount) {
  return typeof amount === 'number' ? amount : Math.round((amount.num1 + amount.num2) / 2);
}

/**
 * O que a confirmação mostra. Recusa o que o pagamento recusaria. Com o
 * lançamento já feito por uma tentativa anterior, mostra o dele (`postedDate`).
 * @param {any} ab @param {string} id @param {string} dueDate
 * @param {{sync?: boolean, syncTimeoutMs?: number}} [options] `sync: false` na simulação
 * @returns {Promise<{name: string, amount: number, estimated: boolean, accountName: string,
 *   today: string, dueDate: string, postedDate?: string}>} valor em centavos
 */
async function previewSchedulePay(ab, id, dueDate,
  { sync = true, syncTimeoutMs = SYNC_TIMEOUT_MS } = {}) {
  const synced = sync ? await refresh(ab, syncTimeoutMs) : true;
  const schedule = await findSchedule(ab, id);
  const shown = { name: schedule.name || '', today: calendar.isoDate(new Date()), dueDate };
  const posted = await postedBefore(ab, schedule, dueDate);
  if (posted) {
    const account = (await ab.getAccounts())
      .find((/** @type {any} */ a) => a.id === posted.account);
    return { ...shown, amount: posted.amount, estimated: false, accountName: account.name,
      postedDate: posted.date };
  }
  if (!synced) throw syncError();
  const account = await assertPayable(ab, schedule, dueDate);
  return { ...shown, amount: postedAmount(schedule.amount),
    estimated: schedule.amountOp !== 'is', accountName: account.name };
}

/** @param {any} ab @param {any} schedule @param {string} dueDate @returns {Promise<Row>} */
async function postTransaction(ab, schedule, dueDate) {
  await assertPayable(ab, schedule, dueDate);
  const before = (await linkedRows(ab, schedule.id)).map(row => row.id);
  const day = calendar.isoDate(new Date());
  const intent = { before, account: schedule.account, day };
  writeIntent(schedule.id, dueDate, intent);
  keepPending(schedule, dueDate, day);
  /** Logo após o envio, todo vínculo novo é deste lançamento, na data que for.
   * O id fica na intenção para a repetição não depender da data. */
  const created = async () => {
    const [row] = freshRows(schedule.id, dueDate, intent, await linkedRows(ab, schedule.id));
    if (row) writeIntent(schedule.id, dueDate, { ...intent, posted: row.id });
    return row;
  };
  try {
    await ab.internal.send('schedule/post-transaction', { id: schedule.id, today: true });
  } catch (e) {
    // Nada criado: a intenção não pode reivindicar o que for lançado depois.
    if (!await created()) writeIntent(schedule.id, dueDate, null);
    throw e;
  }
  const posted = await created();
  if (!posted) {
    // O envio voltou sem erro e sem vínculo: não dá para afirmar que nada foi criado.
    writeIntent(schedule.id, dueDate, { ...intent, unconfirmed: true });
    throw payError('SCHEDULE_UNCONFIRMED', 'o lançamento não foi confirmado');
  }
  return posted;
}

/** Leva a agenda adiante, se o lançamento nativo ainda não a levou.
 * @param {any} ab @param {string} id @param {string} dueDate */
async function advance(ab, id, dueDate) {
  let schedule = await findSchedule(ab, id);
  if (schedule.completed || schedule.next_date !== dueDate) return schedule;
  if (schedule.date?.frequency) {
    await ab.internal.send('schedule/skip-next-date', { id });
    schedule = await findSchedule(ab, id);
    if (schedule.next_date !== dueDate) return schedule;
  }
  await ab.internal.send('schedule/update', { schedule: { id, completed: true } });
  return findSchedule(ab, id);
}

/** @param {any} ab @param {number} timeoutMs
 * @returns {Promise<boolean>} true se o envio ficou pendente */
async function syncPending(ab, timeoutMs) {
  try { await syncWithin(ab, timeoutMs); } catch (e) {
    // Já está gravado localmente: falha de rede não desfaz o lançamento.
    warn(`  ⚠️  agendamento pago, mas a sincronização falhou (o daemon retoma): ${errMsg(e)}`);
    return true;
  }
  return false;
}

/** Registro já completo fica como está (pode ter ganho outros lançamentos).
 * @param {string} scheduleId @param {string} date @param {string} transactionId */
function recordPaid(scheduleId, date, transactionId) {
  const current = scheduleOccurrencesStore.read().schedules[scheduleId]?.occurrences[date];
  if (current?.status === 'paga' && current.transactionId === transactionId) return;
  scheduleOccurrencesStore.record({
    scheduleId, date, status: 'paga', source: 'vinculo', transactionId,
  });
}

/** @param {any} ab @param {string} id @param {string} dueDate @param {number} timeoutMs */
async function payNow(ab, id, dueDate, timeoutMs) {
  const synced = await refresh(ab, timeoutMs);
  const schedule = await findSchedule(ab, id);
  const earlier = await postedBefore(ab, schedule, dueDate);
  if (!earlier && !synced) throw syncError();
  const posted = earlier ?? await postTransaction(ab, schedule, dueDate);
  keepPending(schedule, dueDate, posted.date);
  const after = await advance(ab, id, dueDate);
  recordPaid(id, dueDate, posted.id);
  writeIntent(id, dueDate, null);
  const pending = await syncPending(ab, timeoutMs);
  return {
    transactionId: posted.id, date: posted.date, amount: posted.amount, dueDate,
    nextDate: after.completed ? null : after.next_date, completed: Boolean(after.completed),
    ...(earlier ? { alreadyPosted: true } : {}),
    ...(pending ? { syncPending: true } : {}),
  };
}

// Uma por vez: a segunda chamada só decide depois de ver o que a primeira gravou.
let queue = Promise.resolve();

/**
 * Lança a ocorrência exibida com a data de hoje e a marca como paga.
 * @param {any} ab API do Actual (`@actual-app/api`)
 * @param {string} id @param {string} dueDate vencimento exibido (YYYY-MM-DD)
 * @param {{syncTimeoutMs?: number}} [options]
 * @returns {Promise<{transactionId: string, date: string, amount: number, dueDate: string,
 *   nextDate: string|null, completed: boolean, alreadyPosted?: boolean,
 *   syncPending?: boolean}>}
 */
function paySchedule(ab, id, dueDate, { syncTimeoutMs = SYNC_TIMEOUT_MS } = {}) {
  const run = queue.then(() => payNow(ab, id, dueDate, syncTimeoutMs));
  queue = run.then(() => undefined, () => undefined);
  return run;
}

module.exports = { paySchedule, previewSchedulePay };
