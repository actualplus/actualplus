'use strict';
// @ts-check

const dates = require('../lib/dates.js');
const crypto = require('node:crypto');
const config = require('../config/config.js');
const { isTransferGroup, isUSDAccount } = require('../lib/utils.js');
const { classifyEntry, isDebtExpense } = require('./classificacao.js');
const { hasSplit, scheduleParts, mainPart } = require('./schedule-split.js');
const { scheduleRowsSql, _scheduleRule } = require('./schedule-definitions.js');
const { adjustWeekend, businessDueDate, isIsoDate, lastCountedDate, nominalDates, ruleDates } = require('./schedule-calendar.js');
const { futureInterest } = require('./parcela-extrato.js');
const { conditionsStore, extractSplitOption } = require('./condicoes-divida.js');
const { debtContractsStore } = require('./contratos-divida.js');
const { findCategoryId } = require('./correcao-divida-lancamento.js');
const { estimateInterest, splitRecords, interestCategoryId, readDebt } = require('./parcela-estimada.js');
const { knownIndices } = require('./correcao-divida-resumo.js');
const { readIndicators } = require('./indicadores.js');
const { withDb, _parseScheduleAmount, scheduleCategory, _brlAccountSql } = require('./db.js');
const {
  coverageBySchedule, coverageTransactions: _coverageTransactions, dateIntToIso, deriveOccurrences,
  isManualResolution, MATCH_ADVANCE_DAYS, matchStartInt, paymentKey, recordsByDateInt,
  scheduleOccurrencesStore,
} = require('./schedule-occurrences.js');

const UNALLOCATED_CASH_CATEGORY_ID = '__forecast_unallocated__';
const UNALLOCATED_CASH_CATEGORY = 'Sem categoria';

/** @param {number} value @returns {string} */
function _dateIntToIso(value) {
  return dates.isoDate(dates.parseAbDate(value));
}

/**
 * Prazo útil de uma ocorrência: o vencimento, ou o próximo dia útil quando ele
 * cai em fim de semana ou feriado — a mesma regra do prazo da fatura. Conta
 * vencida no sábado só está atrasada depois da segunda.
 * @param {number} dueInt YYYYMMDD @returns {number} YYYYMMDD
 */
function _payByInt(dueInt) {
  return dates.abDateInt(dates.parseIso(dates.nextBusinessDayOnOrAfter(_dateIntToIso(dueInt))));
}

/** Folga para o feriado trazer uma data de fora da janela para dentro dela
 * (o maior bloco sem expediente, o Carnaval, tem 4 dias). */
const HOLIDAY_MARGIN_DAYS = 7;

/** @param {number} int @param {1|-1} [direction] @returns {number} a data com a folga do feriado */
const _withHolidayMargin = (int, direction = 1) => dates.abDateInt(
  dates.parseIso(dates.addDays(_dateIntToIso(int), direction * HOLIDAY_MARGIN_DAYS)));

/**
 * Vencimento de uma ocorrência já no dia útil da regra (`businessDueDate`).
 * @param {{next_date: number, _date?: string|null}} occurrence @returns {number}
 */
function _businessDueInt(occurrence) {
  return businessDueDate(occurrence.next_date, _scheduleRule(occurrence._date));
}

/**
 * Ocorrência não paga com vencimento passado. Prazo útil ainda não passou ⇒ o
 * evento vai para o prazo útil, sem atraso; passou ⇒ vai para hoje, atrasado
 * (dia que passou só mostra o que aconteceu).
 * O vencimento é o do dia útil da regra; quando o feriado o muda, o evento leva
 * `adjustedDueDateInt` (a data do Actual continua sendo a identidade).
 * @template {{next_date:number, _date?: string|null}} T
 * @param {T} occurrence @param {number} todayInt
 * @returns {T & {overdue?: boolean, adjustedDueDateInt?: number}}
 */
function _placePastDue(occurrence, todayInt) {
  const dueInt = _businessDueInt(occurrence);
  const moved = dueInt === occurrence.next_date
    ? occurrence : { ...occurrence, next_date: dueInt, adjustedDueDateInt: dueInt };
  if (dueInt >= todayInt) return moved;
  const payByInt = _payByInt(dueInt);
  if (payByInt >= todayInt) return { ...moved, next_date: payByInt };
  return { ...moved, next_date: todayInt, overdue: true };
}

/** Coloca cada ocorrência no dia em que mexe no caixa e descarta a que o dia útil
 * levou para além do fim do mês. @param {any[]} pending
 * @param {number} todayInt @param {number} monthEndInt */
function _placeUntil(pending, todayInt, monthEndInt) {
  return pending.map(occurrence => _placePastDue(occurrence, todayInt))
    .filter(occurrence => occurrence.next_date <= monthEndInt);
}

/**
 * @param {number} y
 * @param {number} m
 * @param {number} d
 * @param {boolean} skipWeekend
 * @param {string} weekendMode
 * @returns {number}
 */
function _toDateInt(y, m, d, skipWeekend, weekendMode) {
  const maxD = new Date(y, m, 0).getDate();
  const actualD = d < 0 ? maxD : Math.min(d, maxD);
  const dt = new Date(y, m - 1, actualD);
  if (skipWeekend) {
    const dow = dt.getDay();
    if (dow === 6) dt.setDate(dt.getDate() + (weekendMode === 'before' ? -1 : 2));
    else if (dow === 0) dt.setDate(dt.getDate() + (weekendMode === 'before' ? -2 : 1));
  }
  return dates.abDateInt(dt);
}

/**
 * Data original da n-ésima ocorrência (1-indexada) de uma recorrência simples.
 * @param {string} startStr
 * @param {string} frequency
 * @param {number} interval
 * @param {number} n
 * @returns {Date}
 */
function _nthOccurrenceDate(startStr, frequency, interval, n) {
  const [y0, m0, d0] = startStr.split('-').map(Number);
  if (frequency === 'weekly') return new Date(y0, m0 - 1, d0 + 7 * interval * (n - 1));
  if (frequency === 'daily') return new Date(y0, m0 - 1, d0 + interval * (n - 1));
  const stepMonths = frequency === 'yearly' ? interval * 12 : interval;
  const totalMonth = (m0 - 1) + stepMonths * (n - 1);
  const y = y0 + Math.floor(totalMonth / 12);
  const m = ((totalMonth % 12) + 12) % 12;
  const lastDay = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(d0, lastDay));
}

/**
 * Término do expander mensal do forecast (`expandSchedule`), que encaixa o dia
 * no fim do mês curto e conta as ocorrências desse mesmo jeito.
 * @param {object|null} rule
 * @returns {number|null}
 */
function _clampedEndDateInt(rule) {
  if (!rule || !rule.endMode || rule.endMode === 'never') return null;
  if (rule.endDate && /^\d{4}-\d{2}-\d{2}$/.test(rule.endDate)) {
    return Number(rule.endDate.replace(/-/g, ''));
  }
  const occurrences = Number(rule.endOccurrences);
  const interval = Number(rule.interval) || 1;
  if (rule.endMode !== 'after_n_occurrences'
      || !Number.isInteger(occurrences) || occurrences < 1
      || typeof rule.start !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(rule.start)
      || !['daily', 'weekly', 'monthly', 'yearly'].includes(rule.frequency)) {
    return null;
  }
  const days = rule.frequency === 'monthly' ? _monthDayPatterns(rule) : null;
  if (days && days.length > 1) return _nthMultiDayOccurrenceInt(rule, interval, days, occurrences);
  return dates.abDateInt(
    _nthOccurrenceDate(rule.start, rule.frequency, interval, occurrences));
}

/**
 * Limite nominal inclusivo de uma regra recorrente, como no SDK: a data final ou
 * a N-ésima ocorrência. `null` quando ela não termina ou não dá para calcular.
 * @param {Record<string, any>|null} rule
 * @returns {number|null}
 */
function _recurrenceEndDateInt(rule) {
  if (rule?.endMode === 'on_date') {
    return isIsoDate(rule.endDate) ? Number(rule.endDate.replace(/-/g, '')) : null;
  }
  const occurrences = Number(rule?.endOccurrences);
  if (rule?.endMode !== 'after_n_occurrences'
      || !Number.isInteger(occurrences) || occurrences < 1) return null;
  return lastCountedDate(rule);
}

/**
 * Data efetiva (já ajustada pelo fim de semana) do limite de uma regra que
 * termina, ou null quando ela não termina. O limite de `_recurrenceEndDateInt` é
 * NOMINAL e só se desloca quando uma ocorrência real da regra cai nele: o sábado
 * 31/10 de uma regra do dia 31 segue para 02/11; o término 31/10 de uma regra do
 * dia 15 fica em 31/10 (não inventa vencimento). Sem `start` válido não há como
 * expandir: assume que há ocorrência.
 * @param {Record<string, any>|null} rule
 * @returns {number|null}
 */
function _recurrenceLastDateInt(rule) {
  const endInt = _recurrenceEndDateInt(rule);
  if (!rule || endInt === null) return null;
  if (isIsoDate(rule.start) && nominalDates(rule, endInt, endInt).length === 0) return endInt;
  return adjustWeekend(endInt, rule);
}

/**
 * Dias do mês de uma regra mensal com vários padrões de dia (ordenados, -1 = último),
 * ou null quando a regra não é desse tipo.
 * @param {object|null} rule
 * @returns {number[]|null}
 */
function _monthDayPatterns(rule) {
  const patterns = rule?.patterns ?? [];
  if (rule?.frequency !== 'monthly' || patterns.length < 2 || !patterns.every(p => p.type === 'day')) return null;
  return [...new Set(patterns.map(p => Number(p.value)))]
    .filter(d => d === -1 || (d >= 1 && d <= 31))
    .sort((a, b) => (a < 0 ? 32 : a) - (b < 0 ? 32 : b));
}

/**
 * Data (YYYYMMDD) da n-ésima ocorrência individual de uma regra mensal com
 * vários dias, contando só datas a partir de `start`.
 * As datas já levam o ajuste de fim de semana da regra, como na expansão.
 * @param {object} rule @param {number} interval @param {number[]} days @param {number} n
 * @returns {number}
 */
function _nthMultiDayOccurrenceInt(rule, interval, days, n) {
  const start = rule.start;
  const skipWE = rule.skipWeekend ?? false;
  const weekendMode = rule.weekendSolveMode ?? 'after';
  const [y0, m0, d0] = start.split('-').map(Number);
  const startInt = y0 * 10000 + m0 * 100 + d0;
  let count = 0;
  for (let k = 0; k < 12 * 200; k++) {
    const total = (m0 - 1) + interval * k;
    const y = y0 + Math.floor(total / 12);
    const m = (total % 12) + 1;
    for (const di of new Set(days.map(d => _toDateInt(y, m, d, skipWE, weekendMode)))) {
      if (di >= startInt && ++count === n) return di;
    }
  }
  return dates.abDateInt(_nthOccurrenceDate(start, 'monthly', interval, n));
}

/** @param {Date} d @returns {number} YYYYMM */
const _toMoInt = (d) => d.getFullYear() * 100 + (d.getMonth() + 1);

/**
 * Expands a schedule recurrence rule into the list of month integers (YYYYMM)
 * that fall within [anchorInt, windowEnd] AND are members of windowSet.
 *
 * `anchorInt` é a data de onde a série é contada. O forecast passa `next_date`
 * (só olha para a frente); quem precisa de um mês JÁ ocorrido passa `rule.start`
 * — depois de o agendamento disparar, `next_date` já apontou para o mês seguinte
 * e a ocorrência do mês corrente sumiria da expansão.
 *
 * @param {string} ruleRaw      JSON-encoded recurrence rule from v_schedules._date
 * @param {number} anchorInt    YYYYMMDD integer de onde contar as ocorrências
 * @param {Date}   windowEnd    Exclusive upper-bound date for the window
 * @param {Set<number>} windowSet  Set of YYYYMM months in the window
 * @returns {number[]}          Sorted YYYYMM months where the schedule fires
 */
function expandSchedule(ruleRaw, anchorInt, windowEnd, windowSet) {
  // Actual Budget stores one-shot schedules with a bare ISO date ("YYYY-MM-DD")
  // instead of a JSON recurrence rule. The single occurrence fires on next_date.
  if (typeof ruleRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ruleRaw)) {
    const mo = Math.floor(anchorInt / 100);
    return windowSet.has(mo) ? [mo] : [];
  }
  let rule; try { rule = JSON.parse(ruleRaw); } catch { return []; }
  if (!rule?.frequency) return [];
  const iv = rule.interval || 1;
  const nd = anchorInt;
  const baseYear  = Math.floor(nd / 10000);
  const baseMonth = Math.floor((nd % 10000) / 100) - 1;
  const anchorDay = nd % 100;
  const endBoundInt = _clampedEndDateInt(rule);
  if (!['daily', 'monthly', 'yearly', 'weekly'].includes(rule.frequency)) return [];

  const out = []; let guard = 0;

  if (rule.frequency === 'weekly' || rule.frequency === 'daily') {
    const stepDays = rule.frequency === 'weekly' ? 7 * iv : iv;
    let c = new Date(baseYear, baseMonth, anchorDay);
    // Guarda fixa de 500 iterações ≈ 16 meses de diário: um agendamento
    // ancorado (rule.start) mais tempo atrás que isso terminava a expansão
    // sem ocorrências e o alvo do mês caía a R$ 0. Proporcional ao span, com
    // teto para uma regra malformada não girar para sempre.
    const spanSteps = Math.ceil((windowEnd.getTime() - c.getTime()) / (stepDays * 86_400_000));
    const maxIters  = Math.min(20_000, Math.max(500, spanSteps + 1));
    while (c <= windowEnd && guard++ < maxIters) {
      if (endBoundInt != null && dates.abDateInt(c) > endBoundInt) break;
      const mo = _toMoInt(c);
      if (windowSet.has(mo)) out.push(mo);
      c = new Date(c.getFullYear(), c.getMonth(), c.getDate() + stepDays);
    }
    return out;
  }

  // monthly / yearly: step by whole months from the anchor, clamping the day
  // to the target month's length instead of reusing a mutated getDate() —
  // otherwise a short-month overflow (e.g. day 31 in September) silently
  // drops that occurrence and drifts every later date to the 1st.
  const stepMonths = rule.frequency === 'yearly' ? iv * 12 : iv;
  for (let k = 0; guard++ < 500; k += stepMonths) {
    const totalMonth = baseMonth + k;
    const y = baseYear + Math.floor(totalMonth / 12);
    const m = ((totalMonth % 12) + 12) % 12;
    const lastDay = new Date(y, m + 1, 0).getDate();
    const c = new Date(y, m, Math.min(anchorDay, lastDay));
    if (c > windowEnd) break;
    if (endBoundInt != null && dates.abDateInt(c) > endBoundInt) break;
    const mo = _toMoInt(c);
    if (windowSet.has(mo)) out.push(mo);
  }
  return out;
}

/**
 * Datas de um agendamento na janela inclusiva: as da regra, como no SDK; sem
 * recorrência, o `next_date`. Sem `start` válido a série parte do `next_date`.
 * @param {Record<string, any>} row
 * @param {number} fromInt YYYYMMDD
 * @param {number} toInt YYYYMMDD
 * @returns {number[]}
 */
function _scheduleDates(row, fromInt, toInt) {
  const rule = _scheduleRule(row._date);
  const nextInt = Number(row.next_date);
  if (!rule?.frequency) return nextInt >= fromInt && nextInt <= toInt ? [nextInt] : [];
  const start = isIsoDate(rule.start) ? rule.start : dateIntToIso(nextInt);
  return ruleDates({ ...rule, start }, fromInt, toInt);
}

/**
 * Expand one schedule into occurrences in the inclusive window, a partir do
 * `next_date` (ou da data que o fim de semana antecipa dele, se gravado nominal).
 * @param {object} row
 * @param {number} todayInt
 * @param {number} endInclusiveInt
 * @returns {object[]}
 */
function _occurrencesInWindow(row, todayInt, endInclusiveInt) {
  const nextInt = Number(row.next_date);
  const rule = _scheduleRule(row._date);
  const fromInt = Math.max(todayInt, rule ? Math.min(nextInt, adjustWeekend(nextInt, rule)) : nextInt);
  return _scheduleDates(row, fromInt, endInclusiveInt).map(date => (
    { ...row, next_date: date, originalDueDateInt: date, overdue: false }));
}

/** Janela de reconciliação para trás: quantos períodos procurar a última
 * ocorrência coberta antes do `next_date`. Fora dela é histórico e não entra. */
const DIVERGENCE_LOOKBACK = { daily: 180, weekly: 780, monthly: 730, yearly: 365 * 6 };

/** @param {Record<string, any>} rule */
function _divergenceDays(rule) {
  return (DIVERGENCE_LOOKBACK[rule.frequency] || DIVERGENCE_LOOKBACK.monthly) * (Number(rule.interval) || 1);
}

/** Começo da janela de reconciliação: o teto de busca antes do `next_date`.
 * @param {Record<string, any>} rule @param {number} nextDateInt @returns {number} */
function _lookbackFromInt(rule, nextDateInt) {
  const next = dates.parseAbDate(nextDateInt);
  next.setDate(next.getDate() - _divergenceDays(rule));
  return dates.abDateInt(next);
}

/**
 * Se a âncora saiu da janela histórica, recupera apenas o limite de atraso dela.
 * @param {object} row @param {Record<string, any>|null} rule
 * @param {number|null} observedInt @param {number} nextDateInt
 */
function _nextAfterOldAnchor(row, rule, observedInt, nextDateInt) {
  if (!rule?.frequency || observedInt === null
      || observedInt >= _lookbackFromInt(rule, nextDateInt)) return null;
  const end = dates.parseAbDate(observedInt);
  end.setDate(end.getDate() + _divergenceDays(rule));
  return _scheduleDates(row, observedInt + 1, dates.abDateInt(end))[0] ?? null;
}

/**
 * Ocorrências recorrentes estritamente antes do `next_date`, pela mesma
 * expansão da timeline. Sem corte em `rule.start`: o fim de semana pode antecipar
 * a 1ª ocorrência para antes dele.
 * @param {object} row @param {Record<string, any>|null} rule @param {number} nextDateInt
 * @returns {number[]}
 */
function _occurrencesBeforeNext(row, rule, nextDateInt) {
  if (!rule?.frequency) return [];
  return _scheduleDates(row, _lookbackFromInt(rule, nextDateInt), nextDateInt - 1);
}

/**
 * Identidade curta do orçamento aberto: a observação do `next_date` pertence a
 * um banco, não ao id do agendamento sozinho. Sem isso, um teste (ou outra
 * instalação que reuse o id) herdaria o salto do outro e veria divergência falsa.
 * @param {{name?: string}|null} db @returns {string}
 */
function _budgetNamespace(db) {
  const name = db?.name || '';
  return crypto.createHash('sha256').update(name).digest('hex').slice(0, 12);
}

/**
 * Namespace da observação de UM agendamento: inclui a forma da regra e os
 * atributos que a definem, para que reutilizar o mesmo id com outra regra (como
 * fazem as fixtures) não herde o salto de outra agenda.
 * @param {string} base de `_budgetNamespace`
 * @param {object} row linha de `v_schedules`
 * @returns {string}
 */
function _scheduleNamespace(base, row) {
  const spec = JSON.stringify([row._date, row._amount, row._account, row._payee]);
  return `${base}:${crypto.createHash('sha256').update(spec).digest('hex').slice(0, 12)}`;
}

/** Datas com vínculo que a regra atual não tem. Sem começo válido não há como saber.
 * @param {Record<string, any>} row @param {Record<string, any>|null} rule
 * @param {ReturnType<typeof recordsByDateInt>} records @returns {Set<number>} */
function _offCalendarDates(row, rule, records) {
  const linked = [...records].filter(([, entry]) => entry.source === 'vinculo')
    .map(([date]) => date);
  if (linked.length === 0 || !rule?.frequency || !isIsoDate(rule.start)) return new Set();
  // Uma expansão só: regra longa por contagem é percorrida desde o começo.
  const onCalendar = new Set(_scheduleDates(row, Math.min(...linked), Math.max(...linked)));
  return new Set(linked.filter(date => !onCalendar.has(date)));
}

/**
 * Atribui pagamentos no histórico e nas datas projetadas da página. A janela
 * histórica independe do mês exibido, para reservar o pagamento da ocorrência
 * anterior mesmo quando ela sai da tela.
 * @param {object} row @param {Record<string, any>|null} rule
 * @param {import('./schedule-occurrences.js').LinkedPayment[]} linked
 * @param {Record<string, any>} document
 * @param {string} namespace
 * @param {{dates: number[], fromInt: number, toInt: number}} [display]
 * @returns {(ReturnType<typeof deriveOccurrences> & {observeNextDate: string|null,
 *   evidence: import('./schedule-occurrences.js').OccurrenceObservation[],
 *   records: ReturnType<typeof recordsByDateInt>})|null}
 */
function _deriveScheduleDivergence(row, rule, linked, document, namespace = '', display) {
  const nextDateInt = Number(row.next_date);
  if (!Number.isFinite(nextDateInt) || (!rule?.frequency && !display)) return null;
  const stored = document.schedules?.[row.id] || {};
  const records = recordsByDateInt(new Map(Object.entries(stored.occurrences || {})));
  const observedInt = rule?.frequency && (stored.namespace || '') === namespace && stored.nextDate
    ? Number(String(stored.nextDate).replace(/-/g, '')) : null;
  const history = _occurrencesBeforeNext(row, rule, nextDateInt);
  const occurrences = display
    ? history.filter(date => date < display.fromInt || date > display.toInt).concat(display.dates)
    : history;
  // A janela de exibição não pode fazer um pagamento perder seu vencimento.
  const lastPayment = linked.reduce((last, payment) => payment.date > last ? payment.date : last, 0);
  if (rule?.frequency && lastPayment > 0) {
    const paymentEnd = dates.parseAbDate(lastPayment);
    paymentEnd.setDate(paymentEnd.getDate() + MATCH_ADVANCE_DAYS);
    const fromInt = Math.max(nextDateInt, (display?.toInt ?? 0) + 1);
    const endInt = dates.abDateInt(paymentEnd);
    if (endInt >= fromInt) {
      for (const occurrence of _occurrencesInWindow(row, fromInt, endInt)) {
        occurrences.push(occurrence.originalDueDateInt);
      }
    }
  }
  const derived = deriveOccurrences({
    dates: occurrences,
    nextDateInt,
    observedNextDateInt: observedInt,
    nextAfterAnchorInt: _nextAfterOldAnchor(row, rule, observedInt, nextDateInt),
    linked,
    records,
    offCalendar: _offCalendarDates(row, rule, records),
    matchStart: dateInt => _occurrenceMatchStartInt(row, dateInt),
  });
  const evidence = [...derived.latePayments].map(([date, paymentIds]) => {
    const previous = records.get(date);
    const ids = previous?.transactionId ? [previous.transactionId, ...(previous.additionalTransactionIds ?? [])] : [];
    const [transactionId, ...additionalTransactionIds] = new Set(ids.concat(paymentIds));
    return {
      date: dateIntToIso(date), status: 'paga', source: 'vinculo', transactionId,
      ...(additionalTransactionIds.length ? { additionalTransactionIds } : {}),
    };
  });
  const canAdvance = observedInt === null || observedInt > nextDateInt || derived.inferred.length === 0;
  // Preserve o vínculo mesmo quando uma lacuna impede o avanço da observação.
  const observeNextDate = rule?.frequency && nextDateInt > 0 && (canAdvance || evidence.length)
    ? dateIntToIso(canAdvance ? nextDateInt : observedInt) : null;
  // O registro que perdeu o pagamento para uma data da regra não é mais um vencimento.
  for (const date of derived.superseded) records.delete(date);
  return { ...derived, observeNextDate, evidence, records };
}

/**
 * A data é uma ocorrência da regra? Aceita as futuras (a partir do `next_date`,
 * inclusive) e as passadas dentro da janela de reconciliação.
 * @param {object} row @param {Record<string, any>|null} rule @param {number} dateInt
 * @returns {boolean}
 */
function isScheduleOccurrence(row, rule, dateInt) {
  const nextDateInt = Number(row.next_date);
  if (!rule?.frequency || !Number.isFinite(dateInt) || !Number.isFinite(nextDateInt)) return false;
  if (dateInt >= nextDateInt) {
    return _occurrencesInWindow(row, nextDateInt, dateInt).some(occurrence => occurrence.originalDueDateInt === dateInt);
  }
  return _occurrencesBeforeNext(row, rule, nextDateInt).includes(dateInt);
}

/** Série concluída só traz o que ficou em aberto: o resto da regra não acontece mais.
 * @param {any} row @param {any[]} occurrences @param {Record<string, any>} document */
function _stillOpen(row, occurrences, document) {
  if (!row.completed) return occurrences;
  const records = document.schedules[row.id]?.occurrences ?? {};
  return occurrences
    .filter(item => records[_dateIntToIso(item.originalDueDateInt)]?.status === 'pendente')
    .map(item => ({ ...item, divergence: true }));
}

/**
 * Expande as ocorrências dos agendamentos já reconciliadas com o registro do
 * Actual+: as inferidas entram antes das futuras. Também devolve a derivação
 * por agendamento (consumida por timeline/Agenda) e grava as observações de
 * `next_date` em UMA escrita.
 * @param {object[]} scheduleRows
 * @param {Map<string, any[]>} linkedTransactions
 * @param {Record<string, any>} document
 * @param {number} monthEndInt
 * @param {object} db
 * @param {number} [todayInt] inclui vencimento ajustado para antes do `next_date`
 * @param {boolean} [observe] `false` só lê, sem gravar observações
 * @returns {{divergences: Map<string, NonNullable<ReturnType<typeof _deriveScheduleDivergence>>>,
 *   occurrences: object[]}}
 */
function _reconciledScheduleOccurrences(scheduleRows, linkedTransactions, document, monthEndInt, db, todayInt, observe = true) {
  const namespaceBase = _budgetNamespace(db);
  /** @type {Map<string, NonNullable<ReturnType<typeof _deriveScheduleDivergence>>>} */
  const divergences = new Map();
  /** @type {Array<{scheduleId: string, date: string|null, namespace: string,
   *   occurrences: import('./schedule-occurrences.js').OccurrenceObservation[]}>} */
  const observations = [];
  const occurrences = scheduleRows.flatMap(row => {
    const namespace = _scheduleNamespace(namespaceBase, row);
    const fromInt = Math.min(row.next_date, todayInt ?? row.next_date);
    const expanded = _occurrencesInWindow(row, fromInt, monthEndInt);
    const derived = _deriveScheduleDivergence(row, _scheduleRule(row._date),
      linkedTransactions.get(row.id) || [], document, namespace,
      { dates: expanded.map(occurrence => occurrence.originalDueDateInt), fromInt, toInt: monthEndInt });
    if (!derived) return _stillOpen(row, expanded, document);
    divergences.set(row.id, derived);
    if (derived.observeNextDate) observations.push({ scheduleId: row.id, date: derived.observeNextDate,
      namespace, occurrences: derived.evidence });
    const inferred = derived.inferred.map(dateInt => ({
      ...row, next_date: dateInt, originalDueDateInt: dateInt, overdue: false, divergence: true,
    }));
    const remainingPaid = new Map(derived.paidCounts);
    return _stillOpen(row, inferred.concat(expanded.filter(occurrence => {
      const due = occurrence.originalDueDateInt;
      const paid = remainingPaid.get(due) ?? 0;
      if (paid > 0) remainingPaid.set(due, paid - 1);
      return paid === 0 && derived.covered.get(due)?.status !== 'pulada'
        && !isManualResolution(derived.records.get(due));
    })), document);
  });
  try { if (observe) scheduleOccurrencesStore.observeMany(observations); }
  catch { /* leitura não pode falhar por cache indisponível */ }
  return { divergences, occurrences };
}

/** Último dia do mês de uma data YYYYMMDD.
 * @param {number} dateInt @returns {number} */
function _monthEndInt(dateInt) {
  const year = Math.floor(dateInt / 10000);
  const month = Math.floor((dateInt % 10000) / 100);
  return year * 10000 + month * 100 + new Date(year, month, 0).getDate();
}

/** @param {object[]} rows @param {number} todayInt @param {number} endInclusiveInt */
function _expandScheduleRows(rows, todayInt, endInclusiveInt) {
  return rows.flatMap(row => _occurrencesInWindow(row, todayInt, endInclusiveInt));
}

/** @param {object} db */
function _fetchCategoryMap(db) {
  const rows = db.prepare(`
    SELECT c.id, c.id AS catId, c.name AS category, g.name AS groupName,
           g.is_income AS isIncome,
           (c.hidden = 0 AND g.hidden = 0) AS categoryVisible
    FROM categories c
    JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0 AND g.tombstone = 0
  `).all();
  const mapped = db.prepare(`
    SELECT cm.id, c.id AS catId, c.name AS category, g.name AS groupName,
           g.is_income AS isIncome,
           (c.hidden = 0 AND g.hidden = 0) AS categoryVisible
    FROM category_mapping cm
    JOIN categories c ON c.id = cm.transferId
    JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0 AND g.tombstone = 0
  `).all();
  return new Map(rows.concat(mapped).map(row => [row.id, row]));
}

/** Eligible facts without a visible Actual category share one explicit bucket. */
function _normalizeCashCategory(row) {
  if (row.categoryVisible === true) return { ...row, sourceCatId: row.catId ?? null };
  return {
    ...row,
    catId: UNALLOCATED_CASH_CATEGORY_ID,
    category: UNALLOCATED_CASH_CATEGORY,
    group: UNALLOCATED_CASH_CATEGORY,
    sourceCatId: row.catId ?? null,
  };
}

/**
 * Nomes VIVOS das categorias de aporte. A configuração guarda
 * `{id, rotulo, tipo}` e `row.category` é o nome dentro do orçamento — comparar
 * a referência crua nunca casa, e aporte dentro de Xfers deixaria de cruzar o
 * perímetro de caixa em silêncio (ver actual/categories.js).
 * @param {import('better-sqlite3').Database} db
 * @returns {Set<string>}
 */
function _contributionNames(db) {
  const { resolveCategories } = require('./categories.js');
  const vivos = resolveCategories(db, config.actualBudget);
  return new Set([vivos.investmentName, vivos.savingsName].filter(Boolean));
}

/**
 * IDs vivos das categorias de aporte (os mesmos nomes de `_contributionNames`),
 * a chave da classificação única (`classifyEntry`).
 * @param {import('better-sqlite3').Database} db
 * @returns {Set<string>}
 */
function _contributionIds(db) {
  const ids = new Set();
  for (const name of _contributionNames(db)) {
    // O nome configurado pode estar em outra caixa da do orçamento — a busca de
    // categorias da Projeção e `_aporteCategoryIds` já comparam sem diferenciar.
    for (const row of db.prepare(
      'SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND tombstone = 0').all(name)) {
      ids.add(row.id);
    }
  }
  return ids;
}

/**
 * Os mesmos nomes para quem monta a linha fora desta camada (a Agenda do
 * Dashboard decide com eles qual categoria do grupo técnico aparece).
 * @param {import('better-sqlite3').Database} [db]
 * @returns {Set<string>}
 */
function fetchContributionCategoryNames(db) {
  return db ? _contributionNames(db) : withDb(_contributionNames);
}

/**
 * Linhas de categoria do orçamento vivo, com grupo — base das referências de
 * `categorias.dividas` (id/grupo) e do grupo de transferência.
 * @param {import('better-sqlite3').Database} db
 * @returns {Array<{id:string, name:string, groupId:string, groupName:string}>}
 */
function _budgetCategoryRows(db) {
  return db.prepare(`
    SELECT c.id, c.name, c.cat_group AS groupId, g.name AS groupName
    FROM categories c
    JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0 AND g.tombstone = 0
  `).all();
}

/**
 * IDs das referências configuradas, casados contra o orçamento VIVO. Referência
 * por string casa o nome atual; `{id}` de categoria casa a própria categoria e
 * `{id}` de grupo casa as filhas. Referência morta não entra em silêncio.
 * @param {Array<{id:string, name:string, groupId:string, groupName:string}>} rows
 * @param {any[]} refs
 * @returns {Set<string>}
 */
function _categoryIdsFromRefs(rows, refs) {
  const ids = new Set();
  for (const ref of (Array.isArray(refs) ? refs : [])) {
    if (typeof ref === 'string') {
      const nome = ref.trim();
      const achada = rows.find(row => row.name === nome);
      if (achada) ids.add(achada.id);
      continue;
    }
    if (!ref || typeof ref !== 'object') continue;
    const id = typeof ref.id === 'string' ? ref.id.trim() : '';
    if (!id) continue;
    // `tipo` ausente procura nos dois catálogos, como `actual/categories.js`.
    if (ref.tipo !== 'grupo' && rows.some(row => row.id === id)) ids.add(id);
    if (ref.tipo !== 'categoria') {
      for (const row of rows) if (row.groupId === id) ids.add(row.id);
    }
  }
  return ids;
}

/**
 * IDs das categorias de saída externa de caixa: as que vivem em um grupo de
 * transferência configurado e as referências de `categorias.dividas` (parcela
 * de empréstimo/financiamento). Resolvido pelo ID do orçamento, não pelo nome:
 * renomear "📥 Empréstimos" no Actual não pode tirar a devolução do perímetro,
 * e a mesma categoria chega aqui quando o agendamento não tem payee de
 * transferência — o vínculo só distingue a transferência entre contas próprias.
 * @param {import('better-sqlite3').Database} db
 * @returns {Set<string>}
 */
function _externalOutflowCategoryIds(db) {
  const rows = _budgetCategoryRows(db);
  const ids = new Set(rows.filter(row => isTransferGroup(row.groupName)).map(row => row.id));
  for (const id of _categoryIdsFromRefs(rows, config.actualBudget.debtCategories)) ids.add(id);
  return ids;
}

/**
 * Conta dentro do caixa aberto: viva, on-budget, aberta e em BRL — o mesmo
 * predicado que `fetchTransferRows` usa para a contraparte do realizado.
 * @param {string|null|undefined} accountId
 * @param {number|null|undefined} offbudget
 * @param {number|null|undefined} closed
 * @param {boolean|undefined} usd
 * @returns {boolean}
 */
function _accountInOpenCash(accountId, offbudget, closed, usd) {
  return Boolean(accountId) && !offbudget && !closed && !usd;
}

/**
 * True when a row changes open, on-budget BRL cash at its posting date.
 * @param {object} row
 * @param {Set<string>} contributionNames nomes vivos, de `_contributionNames`
 * @param {Set<string>|null} [externalOutflowIds] IDs de `_externalOutflowCategoryIds`
 */
function _isCashBoundaryFlow(row, contributionNames, externalOutflowIds) {
  if (row.sourceMissing || row.sourceOffbudget || row.sourceClosed || row.sourceUsd) return false;
  if (row.transferAccount) {
    // Pernas já lançadas em datas diferentes mudam o saldo de cada dia,
    // inclusive quando uma delas ainda é futura. Agendamento sem par datado
    // continua interno e não move o caixa consolidado.
    if (row.peerDate != null && row.peerDate !== row.date) return true;
    // A transferência só é interna quando a contraparte está no MESMO caixa do
    // realizado: viva, on-budget, aberta e em BRL (`fetchTransferRows`). Conta
    // fechada, em dólar ou ilegível não é "interna" — o dinheiro cruza.
    return !_accountInOpenCash(row.destinationAccount, row.destinationOffbudget,
      row.destinationClosed, row.destinationUsd);
  }
  // Xfers sem conta de destino é fluxo externo (ex.: devolução de empréstimo).
  // Sem o conjunto (chamadas antigas) ou sem categoria resolvida, o vínculo é a
  // única evidência; com ele, o ID da categoria decide, não o nome.
  if (isTransferGroup(row.group) && row.catId && externalOutflowIds) {
    return externalOutflowIds.has(row.catId) || contributionNames.has(row.category);
  }
  return true;
}

/**
 * Marca o fato que cruza o perímetro SEM ser receita nem despesa: transferência
 * vinculada a conta off-budget ou lançamento no grupo de transferência (aporte).
 * A categorizada como despesa para uma dívida é despesa (`isDebtExpense`).
 * Lido antes de `_normalizeCashCategory`, que troca o grupo de categoria oculta
 * por "Sem categoria". O Calendário e o Fluxo do Dashboard põem esses eventos na
 * linha do saldo e fora da despesa (actual/historico.js).
 * @param {object} row
 */
function _withTransferFlag(row) {
  const debtExpense = Boolean(row.transferAccount) && isDebtExpense({
    counterparty: { id: row.destinationAccount, name: row.destinationName,
      offBudget: row.destinationOffbudget },
    group: row.group, isIncome: row.isIncome,
  });
  const transfer = Boolean(row.transferAccount) || isTransferGroup(row.group);
  return { ...row, transfer: transfer && !debtExpense };
}

/**
 * Primeiro dia em que uma transação vinculada lança a ocorrência — a regra do
 * Actual (`getScheduleOccurrenceMatchStartDate`, `shared/schedules.ts` do core):
 * a própria data quando a condição de data é `is` ou o agendamento lança sozinho
 * (`posts_transaction`), senão dois dias antes (pagamento adiantado do `isapprox`).
 * @param {{posts_transaction?: number|boolean|null, _conditions?: string|null}} schedule
 * @param {number} occurrenceInt YYYYMMDD
 * @returns {number}
 */
function _occurrenceMatchStartInt(schedule, occurrenceInt) {
  let conditions = [];
  try { conditions = JSON.parse(schedule._conditions || '[]'); } catch { /* sem condições */ }
  const dateCondition = Array.isArray(conditions)
    ? conditions.find(condition => condition?.field === 'date') : null;
  if (dateCondition?.op === 'is' || schedule.posts_transaction) return occurrenceInt;
  return matchStartInt(occurrenceInt);
}

/**
 * Transações vinculadas a cada agendamento, no mesmo universo da query do Actual
 * (`splits: 'all'`): toda linha viva, pai ou filho, desde que o pai do filho esteja
 * vivo (`v_transactions_internal_alive`). Sem teto de data — o lançamento com data
 * futura também quita. Pai e filho podem carregar a mesma FK: quem SOMA valor
 * descarta o filho cujo pai já está na lista (`isChild` + `parentId`). As duas
 * pernas de uma transferência vêm aqui; `coverageBySchedule` as reduz a uma.
 * @param {object} db
 * @param {string[]} scheduleIds
 * @returns {Map<string, Array<{id: string, date: number, amount: number,
 *   isChild: boolean, parentId: string|null}>>}
 */
function _fetchLinkedTransactions(db, scheduleIds) {
  const ids = [...new Set(scheduleIds.filter(Boolean))];
  /** @type {Map<string, Array<{id: string, date: number, amount: number, isChild: boolean,
   *   parentId: string|null, accountId: string, peerId: string|null,
   *   peerParentId: string|null, scheduleAccountId: string|null}>>} */
  const byId = new Map();
  if (ids.length === 0) return byId;
  const rows = db.prepare(`
    SELECT t.id, t.schedule, t.date, t.amount, t.isChild, t.parent_id, t.acct,
           t.transferred_id, peer.parent_id AS peerParentId, s._account AS scheduleAccount
    FROM transactions t
    LEFT JOIN v_schedules s ON s.id = t.schedule
    LEFT JOIN transactions peer ON peer.id = t.transferred_id AND peer.isChild = 1
    LEFT JOIN transactions parent ON t.isChild = 1 AND parent.id = t.parent_id
    WHERE t.tombstone = 0 AND (t.isChild IS NULL OR t.isChild = 0 OR parent.tombstone = 0)
      AND t.schedule IN (${ids.map(() => '?').join(',')})
  `).all(...ids);
  for (const row of rows) {
    let linked = byId.get(row.schedule);
    if (!linked) byId.set(row.schedule, linked = []);
    linked.push({
      id: row.id,
      date: row.date,
      amount: row.amount ?? 0,
      isChild: row.isChild === 1,
      parentId: row.parent_id || null,
      accountId: row.acct,
      peerId: row.transferred_id,
      peerParentId: row.peerParentId,
      scheduleAccountId: row.scheduleAccount,
    });
  }
  return byId;
}

/** A FK do pai do split pode pertencer a um agendamento fora do perímetro da tela.
 * @param {object} db */
function _fetchScheduleCoverage(db) {
  const ids = db.prepare('SELECT id FROM v_schedules WHERE tombstone = 0').all().map(row => row.id);
  return coverageBySchedule(_fetchLinkedTransactions(db, ids));
}

/** Campos de categoria de um agendamento (ou de uma parte dele).
 * @param {string|null} rawCatId @param {Map<string, object>} categoryMap */
function _categoryFields(rawCatId, categoryMap) {
  const category = rawCatId ? categoryMap.get(rawCatId) : null;
  return {
    catId: category?.catId ?? rawCatId ?? null,
    // `_normalizeCashCategory` troca categoria oculta pelo balde "Sem categoria";
    // quem casa por id (a partição do aporte na folga diária) precisa do real.
    scheduleCatId: category?.catId ?? rawCatId ?? null,
    category: category?.category ?? null,
    group: category?.groupName ?? null,
    isIncome: category?.isIncome ?? null,
    categoryVisible: category?.categoryVisible === 1,
  };
}

/** Favorecidos por id (inclusive o mesclado), com a conta de destino da transferência.
 * @param {object} db @returns {Map<string, object>} */
function _fetchSplitPayees(db) {
  return new Map(db.prepare(`
    SELECT pm.id, p.transfer_acct AS transferAccount, a.id AS destinationAccount, a.name AS destinationName,
           a.offbudget AS destinationOffbudget, a.closed AS destinationClosed
    FROM payee_mapping pm
    JOIN payees p ON p.id = pm.targetId AND p.tombstone = 0
    LEFT JOIN accounts a ON a.id = p.transfer_acct AND a.tombstone = 0
  `).all().map(payee => [payee.id, payee]));
}

/**
 * Uma parte do split como linha de caixa, com a mesma regra de transferência do agendamento
 * simples (`_withTransferFlag`); entre contas do orçamento o Actual não grava categoria.
 * @param {{amount: number, categoryId: string|null, payeeId: string|null}} part
 * @param {object} row linha do agendamento
 * @param {{categoryMap: Map<string, object>, payees: Map<string, object>}} lookup
 */
function _splitPartRow(part, row, { categoryMap, payees }) {
  const payee = (part.payeeId ? payees.get(part.payeeId) : null) || {};
  const transferAccount = payee.transferAccount || null;
  const destination = {
    transferAccount,
    destinationAccount: payee.destinationAccount || null,
    destinationName: payee.destinationName || null,
    destinationOffbudget: payee.destinationOffbudget ?? null,
    destinationClosed: payee.destinationClosed ?? null,
    destinationMissing: Boolean(transferAccount) && !payee.destinationAccount,
    destinationUsd: isUSDAccount(payee.destinationName),
  };
  const internal = _accountInOpenCash(destination.destinationAccount, destination.destinationOffbudget,
    destination.destinationClosed, destination.destinationUsd);
  const fields = _categoryFields(internal ? null : part.categoryId, categoryMap);
  return _normalizeCashCategory({ ..._withTransferFlag({ ...row, ...destination, ...fields }),
    amount: part.amount, internal });
}

/**
 * Linha de `scheduleRowsSql` com a categoria da ação do agendamento resolvida. A regra que
 * divide o pagamento ganha `partsFor(valor)`, e a linha do pai passa a mostrar a categoria da
 * parte principal. O resgate visto do lado do orçamento (`_scheduleBudgetSide`) não é dividido:
 * o split é lançado na conta de origem, fora dele.
 * @param {object} row
 * @param {Map<string, object>} categoryMap de `_fetchCategoryMap`
 * @param {() => Map<string, object>} splitPayees de `_fetchSplitPayees`, lido só se houver split
 * @returns {object}
 */
function _withScheduleCategory(row, categoryMap, splitPayees) {
  const base = {
    ...row,
    ..._categoryFields(scheduleCategory(row._actions), categoryMap),
    sourceMissing: !row.sourceAccount,
    sourceUsd: isUSDAccount(row.sourceName),
    destinationMissing: Boolean(row.transferAccount) && !row.destinationAccount,
    destinationUsd: isUSDAccount(row.destinationName),
  };
  const side = _scheduleBudgetSide(base);
  if (side !== base || !hasSplit(row._actions)) return side;
  const lookup = { categoryMap, payees: splitPayees() };
  const partsFor = amount => scheduleParts(row._actions, amount, { payeeId: row.payeeId })
    .map(part => _splitPartRow(part, base, lookup));
  const main = mainPart(partsFor(_parseScheduleAmount(row._amount)), part => part.transfer);
  const { catId, scheduleCatId, category, group, isIncome, categoryVisible } =
    _categoryFields(main.sourceCatId, categoryMap);
  return { ...base, catId, scheduleCatId, category, group, isIncome, categoryVisible, partsFor,
    transferAccount: null, destinationAccount: null, destinationName: null, destinationMissing: false };
}

/** Extratos das contas de empréstimo com a divisão de juros e principal ligada.
 * @returns {Map<string, import('./contratos-divida.js').DebtAccountRecord>} */
function _splitContracts() {
  const contracts = debtContractsStore.read().contas;
  const doc = conditionsStore.read();
  return new Map((config.actualBudget.contas || [])
    .filter(conta => conta.papel === 'emprestimo' && contracts[conta.id]
      && extractSplitOption(doc, conta.id, contracts[conta.id]).enabled)
    .map(conta => [conta.id, contracts[conta.id]]));
}

/**
 * O extrato da parcela agendada que o Actual+ dividirá ao ser lançada: transferência sem split do
 * orçamento para o empréstimo, sem categoria ou com categoria do grupo de transferência, de valor
 * igual ao de alguma prestação a vencer.
 * @param {object} row @param {ReturnType<typeof _splitContracts>} contracts
 */
function _statementContract(row, contracts) {
  const contract = contracts.get(row.destinationAccount);
  const amount = _parseScheduleAmount(row._amount);
  if (!contract || row.partsFor || !(amount < 0)) return null;
  if (!_accountInOpenCash(row.sourceAccount, row.sourceOffbudget, row.sourceClosed, row.sourceUsd)) return null;
  if (!row.destinationOffbudget || row.destinationClosed) return null;
  if (row.catId && !isTransferGroup(row.group)) return null;
  const matches = contract.prestacoes.some(p => p.pagamento === null
    && futureInterest(contract, { date: p.vencimento, paid: -amount }) !== null);
  return matches ? contract : null;
}

/**
 * A linha ganha o mesmo `partsFor(valor, vencimento)` do split da regra, com os juros e o
 * principal da prestação a vencer. Vencimento sem prestação fica inteiro; sem ele, vale o próximo.
 * @param {object} row @param {import('./contratos-divida.js').DebtAccountRecord} contract
 * @param {{interestId: string, categoryMap: Map<string, object>, payees: Map<string, object>}} lookup
 */
function _withStatementParts(row, contract, lookup) {
  const partsFor = (amount, dueInt = row.next_date) => {
    const interest = amount < 0
      ? futureInterest(contract, { date: _dateIntToIso(dueInt), paid: -amount }) ?? 0 : 0;
    return [{ amount: -interest, categoryId: lookup.interestId },
      { amount: amount + interest, categoryId: row.scheduleCatId }]
      .filter(part => part.amount !== 0)
      .map(part => _splitPartRow({ ...part, payeeId: row.payeeId }, row, lookup));
  };
  const parts = partsFor(_parseScheduleAmount(row._amount));
  const main = mainPart(parts, part => part.transfer);
  const { catId, scheduleCatId, category, group, isIncome, categoryVisible } =
    _categoryFields(main.sourceCatId, lookup.categoryMap);
  // A conta de destino continua na linha: as duas partes vão para ela.
  return { ...row, catId, scheduleCatId, category, group, isIncome, categoryVisible, partsFor, statementSplit: true };
}

/** Divide as parcelas agendadas de empréstimo com extrato.
 * @param {object} db @param {object[]} rows
 * @param {{categoryMap: Map<string, object>, payees: () => Map<string, object>}} context */
function _withStatementSplits(db, rows, { categoryMap, payees }) {
  const contracts = _splitContracts();
  if (!contracts.size) return rows;
  const interestId = findCategoryId(db.prepare('SELECT id, name FROM categories WHERE tombstone = 0').all());
  if (!interestId) return rows;
  return rows.map(row => {
    const contract = _statementContract(row, contracts);
    return contract
      ? _withStatementParts(row, contract, { interestId, categoryMap, payees: payees() }) : row;
  });
}

/** Anos de parcelas previstas além do próximo vencimento. */
const ESTIMATE_YEARS = 3;

/**
 * Agendamento sem split que o Actual+ dividirá ao ser lançado: transferência do orçamento para um
 * empréstimo fora dele, sem categoria ou com categoria do grupo de transferência (a mesma
 * condição de `_isNew` em actual/parcela-divida.js).
 * @param {object} row @param {(accountId: string) => object|null} recordOf
 */
function _debtPaymentRecord(row, recordOf) {
  if (row.partsFor || !(_parseScheduleAmount(row._amount) < 0) || !row.next_date) return null;
  if (!_accountInOpenCash(row.sourceAccount, row.sourceOffbudget, row.sourceClosed, row.sourceUsd)) return null;
  if (!row.destinationOffbudget || row.destinationClosed) return null;
  if (row.catId && !isTransferGroup(row.group)) return null;
  return recordOf(row.destinationAccount);
}

/** Quanto um pagamento agendado leva à dívida, em centavos positivos: o valor inteiro ou, no split
 * da regra, as partes destinadas a ela, qualquer que seja a categoria.
 * @param {object} row @param {number} amount @param {string} debtId */
function _paidToDebt(row, amount, debtId) {
  if (!_accountInOpenCash(row.sourceAccount, row.sourceOffbudget, row.sourceClosed, row.sourceUsd)) return 0;
  const parts = row.partsFor ? row.partsFor(amount) : [{ ...row, amount }];
  return Math.max(0, -_sumAmounts(parts.filter(part => part.destinationAccount === debtId)));
}

/**
 * Juros previstos por `agendamento@vencimento` das parcelas pendentes de uma dívida. A chave é o
 * vencimento original; saldo e juros andam pela data em que o caixa projeta o pagamento
 * (`_placePastDue`), então a parcela atrasada não abate a dívida antes de hoje.
 * @param {object} db @param {object[]} rows agendamentos que a pagam
 * @param {{debtId: string, record: object, todayInt: number}} context
 */
function _debtInterest(db, rows, { debtId, record, todayInt }) {
  const latest = Math.max(todayInt, ...rows.map(row => row.next_date));
  const untilInt = latest + ESTIMATE_YEARS * 10000;
  const { occurrences } = _reconciledScheduleOccurrences(
    rows, _fetchScheduleCoverage(db), scheduleOccurrencesStore.read(), untilInt, db, undefined, false);
  const debt = readDebt(db, debtId);
  // No mesmo dia projetado, a vencida há mais tempo leva os juros primeiro.
  occurrences.sort((a, b) => a.originalDueDateInt - b.originalDueDateInt);
  const scheduled = occurrences.map(occurrence => ({
    key: `${occurrence.id}@${occurrence.originalDueDateInt}`,
    date: _dateIntToIso(_placePastDue(occurrence, todayInt).next_date),
    paid: _paidToDebt(occurrence, _parseScheduleAmount(occurrence._amount), debtId),
  }));
  return estimateInterest({ record, ledger: debt.ledger, posted: debt.posted,
    payments: debt.payments.concat(scheduled), known: knownIndices(readIndicators()), until: _dateIntToIso(untilInt) });
}

/**
 * A linha ganha o mesmo `partsFor(valor, vencimento)` do split da regra: juros na categoria de
 * juros e principal como transferência, ambos para a dívida. Sem vencimento, vale o primeiro
 * pendente; vencimento sem previsão fica inteiro.
 * @param {object} row @param {Map<string, number>} interest
 * @param {{interestId: string, lookup: {categoryMap: Map<string, object>, payees: Map<string, object>}}} context
 */
function _withEstimatedParts(row, interest, { interestId, lookup }) {
  const first = [...interest.keys()].find(key => key.startsWith(`${row.id}@`));
  const partsFor = (amount, dueInt) => {
    const key = dueInt ? `${row.id}@${dueInt}` : first;
    const due = (key === undefined ? undefined : interest.get(key)) ?? 0;
    const charge = amount < 0 ? Math.min(due, -amount) : 0;
    return [{ amount: -charge, categoryId: interestId }, { amount: amount + charge, categoryId: row.scheduleCatId }]
      .filter(part => part.amount !== 0)
      .map(part => _splitPartRow({ ...part, payeeId: row.payeeId }, row, lookup));
  };
  const parts = partsFor(_parseScheduleAmount(row._amount));
  if (!parts.some(part => !part.transfer)) return { ...row, partsFor };
  const main = mainPart(parts, part => part.transfer);
  const { catId, scheduleCatId, category, group, isIncome, categoryVisible } =
    _categoryFields(main.sourceCatId, lookup.categoryMap);
  // A conta de destino continua na linha: as duas partes vão para ela.
  return { ...row, catId, scheduleCatId, category, group, isIncome, categoryVisible, partsFor, estimatedSplit: true };
}

/**
 * Divide as parcelas de empréstimo com a opção ligada. A conta é por dívida, sobre todos os
 * agendamentos ativos que a pagam, mesmo os que o chamador não carregou ou que não são divididos
 * aqui (split da regra, categoria de despesa): os juros de um período vão para um pagamento só.
 * @param {object} db @param {object[]} rows
 * @param {{categoryMap: Map<string, object>, payees: () => Map<string, object>, todayInt: number}} context
 */
function _withDebtEstimates(db, rows, { categoryMap, payees, todayInt }) {
  const recordOf = splitRecords();
  if (!rows.some(row => !row.completed && _debtPaymentRecord(row, recordOf))) return rows;
  const interestId = interestCategoryId(db);
  if (!interestId) return rows;
  const all = db.prepare(`${scheduleRowsSql()} AND s.completed = 0 AND s.next_date > 0`).all()
    .map(row => _withScheduleCategory(row, categoryMap, payees));
  const context = { interestId, lookup: { categoryMap, payees: payees() } };
  const byDebt = new Map();
  return rows.map(row => {
    const record = row.completed ? null : _debtPaymentRecord(row, recordOf);
    if (!record) return row;
    const debt = row.destinationAccount;
    if (!byDebt.has(debt)) {
      const paying = all.filter(other => _paidToDebt(other, _parseScheduleAmount(other._amount), debt) > 0);
      byDebt.set(debt, _debtInterest(db, paying, { debtId: debt, record, todayInt }));
    }
    return _withEstimatedParts(row, byDebt.get(debt), context);
  });
}

/** @param {object} db */
function _lazySplitPayees(db) {
  let payees;
  return () => (payees ||= _fetchSplitPayees(db));
}

/**
 * O agendamento visto do lado do orçamento. Um resgate pode ser cadastrado na
 * conta de Investimentos (fora do orçamento) apontando para a conta bancária:
 * nesse caso a ocorrência tem só a perna de origem, e o sinal gravado é o da
 * conta fora do orçamento. Para o caixa, a ponta e o sinal são os da conta do
 * orçamento — a que recebe. Transferência em que o orçamento é a origem, ou
 * que não toca o orçamento, fica como está. Fonte em USD não é convertida e
 * segue fora, como no resto do perímetro.
 * @param {object} row
 * @returns {object}
 */
function _scheduleBudgetSide(row) {
  if (!row.transferAccount || row.sourceMissing) return row;
  const sourceInside = _accountInOpenCash(row.sourceAccount, row.sourceOffbudget,
    row.sourceClosed, row.sourceUsd);
  const destinationInside = _accountInOpenCash(row.destinationAccount,
    row.destinationOffbudget, row.destinationClosed, row.destinationUsd);
  if (sourceInside || !destinationInside || row.sourceUsd) return row;
  return {
    ...row,
    _amount: -_parseScheduleAmount(row._amount),
    sourceAccount: row.destinationAccount,
    sourceName: row.destinationName,
    sourceOffbudget: 0,
    sourceClosed: 0,
    sourceMissing: false,
    sourceUsd: false,
    transferAccount: row.sourceAccount,
    destinationAccount: row.sourceAccount,
    destinationName: row.sourceName,
    destinationOffbudget: row.sourceOffbudget,
    destinationClosed: row.sourceClosed,
    destinationMissing: row.sourceMissing,
    destinationUsd: row.sourceUsd,
  };
}

/**
 * Todos os agendamentos não apagados, concluídos inclusive, com a categoria
 * resolvida e SEM o filtro de perímetro — a página Agendamentos lista também o
 * que fica fora do caixa e diz por quê (`_isCashBoundaryFlow`).
 * @param {object} db
 * @param {Map<string, object>} categoryMap de `_fetchCategoryMap`
 * @param {Date} [now] data da projeção das parcelas de dívida
 * @returns {object[]}
 */
function _fetchAllScheduleRows(db, categoryMap, now = new Date()) {
  const splitPayees = _lazySplitPayees(db);
  const rows = db.prepare(`${scheduleRowsSql(', s.completed')} ORDER BY s.next_date`).all()
    .map(row => _withScheduleCategory(row, categoryMap, splitPayees));
  const scheduled = _withDebtEstimates(db, rows,
    { categoryMap, payees: splitPayees, todayInt: dates.abDateInt(now) });
  return _withStatementSplits(db, scheduled, { categoryMap, payees: splitPayees });
}

/** Agendamentos com vencimento deixado em aberto: entram mesmo concluídos ou com o
 * `next_date` além do teto, para a ocorrência pendente não sumir da tela.
 * @returns {string[]} */
function _schedulesLeftPending() {
  return Object.entries(scheduleOccurrencesStore.read().schedules)
    .filter(([, entry]) => Object.values(entry.occurrences)
      .some(record => record.status === 'pendente'))
    .map(([id]) => id);
}

/**
 * Carrega os agendamentos ativos (e os concluídos com pendente) no perímetro de caixa (aberto, on-budget, BRL)
 * com a categoria resolvida — a mesma base do `_fetchKnownCashTimeline`. O teto
 * de `next_date` existe para a timeline (que só olha até o fim do mês); quem
 * reconcilia ocorrência passada precisa de TODO agendamento ativo e passa um
 * limite alto.
 * @param {object} db
 * @param {Map<string, object>} categoryMap de `_fetchCategoryMap`
 * @param {number} maxNextDateInt YYYYMMDD
 * @param {Set<string>} contributionNames de `_contributionNames`
 * @param {boolean} [byAccount] sem o filtro de perímetro (só BRL): a visão por
 *   conta precisa da transferência interna e do agendamento no cartão
 * @param {Set<string>|null} [externalOutflowIds] de `_externalOutflowCategoryIds`
 * @param {number} [todayInt] data da projeção das parcelas de dívida
 * @returns {object[]}
 */
function _loadScheduleRows(db, categoryMap, maxNextDateInt, contributionNames,
  byAccount = false, externalOutflowIds = null, todayInt = dates.abDateInt(new Date())) {
  const splitPayees = _lazySplitPayees(db);
  const inCash = row => _isCashBoundaryFlow(row, contributionNames, externalOutflowIds);
  const rows = db.prepare(`${scheduleRowsSql(', s.completed')}
      AND s.next_date IS NOT NULL AND s.next_date > 0
      AND ((s.completed = 0 AND s.next_date <= ?) OR s.id IN (SELECT value FROM json_each(?)))
    ORDER BY s.next_date`).all(maxNextDateInt, JSON.stringify(_schedulesLeftPending()))
    .map(row => _withScheduleCategory(row, categoryMap, splitPayees));
  const scheduled = _withDebtEstimates(db, rows, { categoryMap, payees: splitPayees, todayInt });
  return _withStatementSplits(db, scheduled, { categoryMap, payees: splitPayees })
    .filter(row => {
      if (byAccount) return !row.sourceUsd;
      return row.partsFor ? row.partsFor(_parseScheduleAmount(row._amount)).some(inCash) : inCash(row);
    })
    .map(row => _normalizeCashCategory(row.partsFor ? _withSplitTransferFlag(row) : _withTransferFlag(row)));
}

/** A linha do pai só é transferência quando todas as partes são. @param {object} row */
function _withSplitTransferFlag(row) {
  return { ...row, transfer: row.partsFor(_parseScheduleAmount(row._amount)).every(part => part.transfer) };
}

const _sumAmounts = parts => parts.reduce((sum, part) => sum + part.amount, 0);

/** Campos que a parte leva ao evento. @param {object} part @param {(row: object) => string} classify */
function _eventPart(part, classify) {
  return { amount: part.amount, categoryId: part.scheduleCatId, catId: part.catId, category: part.category,
    group: part.group, isIncome: part.isIncome, transfer: part.transfer, classe: classify(part) };
}

/**
 * Anexa as partes ao evento do agendamento dividido, sobre o valor final da ocorrência (o do
 * holerite, quando troca). A parte que vai para outra conta do caixa não sai dele: some do
 * consolidado e, na visão por conta, vira evento próprio com o destino.
 * @param {object[]} events
 * @param {{scheduleById: Map<string, object>, classify: (row: object) => string, byAccount: boolean,
 *   contributionNames: Set<string>, externalOutflowIds: Set<string>}} context
 */
function _withSplitParts(events, { scheduleById, classify, byAccount, contributionNames, externalOutflowIds }) {
  return events.flatMap(event => {
    const row = scheduleById.get(event.id);
    if (!row?.partsFor) return [event];
    const all = row.partsFor(event.amount, Number(event.originalDueDate.replace(/-/g, '')));
    const parts = all.filter(part => byAccount ? !part.internal
      : _isCashBoundaryFlow(part, contributionNames, externalOutflowIds));
    const transfers = byAccount ? all.filter(part => part.internal) : [];
    const parent = parts.length ? [{ ...event, amount: _sumAmounts(parts),
      transfer: parts.every(part => part.transfer), parts: parts.map(part => _eventPart(part, classify)) }] : [];
    return parent.concat(transfers.map(part => (
      { ...event, ..._eventPart(part, classify), transferAccount: part.transferAccount })));
  });
}

/**
 * Um fato por parte: quem soma por categoria ou classe lê por aqui; quem confere ocorrência e
 * pagamento continua com a linha do pai.
 * @param {any[]} events @returns {any[]}
 */
function _expandEventParts(events) {
  return events.flatMap(event => {
    if (!event.parts) return [event];
    const { parts, ...parent } = event;
    return parts.map(part => ({ ...parent, ...part }));
  });
}

/**
 * Nome da conta por id, só contas não removidas.
 * @param {object} db
 * @returns {Map<string, string>}
 */
function _fetchAccountNames(db) {
  return new Map(db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0').all()
    .map(account => [account.id, account.name]));
}

/**
 * Lançamentos sem vencimento atribuído que dividem a chave do pai do split com entradas que têm:
 * o filho sem entrada e o da entrada que ficou sem vencimento, achado pelos apelidos dela.
 * @param {Map<string, {id: string, date: number, parentId?: string|null, isChild?: boolean,
 *   unsettled?: boolean, aliasIds?: string[]}[]>} coverage
 * @param {Map<string, {paymentDueDates: Map<string, number>}>} divergences
 * @returns {Set<string>}
 */
function _unassignedPaymentIds(coverage, divergences) {
  return new Set([...coverage].flatMap(([scheduleId, payments]) => {
    const due = divergences.get(scheduleId)?.paymentDueDates;
    return payments.filter(payment => payment.unsettled || !due?.has(paymentKey(payment)))
      .flatMap(payment => [payment.id, ...(payment.aliasIds ?? [])]);
  }));
}

/**
 * Canonical known cash events for an inclusive daily window.
 * @param {object} db
 * @param {{todayInt:number,endInclusiveInt:number,byAccount?:boolean}} options
 */
function _fetchKnownCashTimeline(db, { todayInt, endInclusiveInt, byAccount = false }) {
  const categoryMap = _fetchCategoryMap(db);
  const contributionNames = _contributionNames(db);
  const aporteCatIds = _contributionIds(db);
  const classify = row => classifyEntry({
    categoryId: row.sourceCatId, isIncome: row.isIncome, transfer: row.transfer, aporteCatIds,
  });
  const externalOutflowIds = _externalOutflowCategoryIds(db);
  const monthEndInt = _monthEndInt(endInclusiveInt), expandEndInt = _withHolidayMargin(monthEndInt);
  const scheduleRows = _loadScheduleRows(db, categoryMap, expandEndInt, contributionNames,
    byAccount, externalOutflowIds, todayInt);
  const scheduleById = new Map(scheduleRows.map(row => [row.id, row]));
  const coverage = _fetchScheduleCoverage(db);
  const { divergences, occurrences: pending } = _reconciledScheduleOccurrences(
    scheduleRows, coverage, scheduleOccurrencesStore.read(), expandEndInt, db);
  const unassignedIds = _unassignedPaymentIds(coverage, divergences);
  // O rateio do holerite é por mês: expande até o fim do mês da janela e só
  // depois recorta (`filter` por `endIso` abaixo), senão a janela que corta o
  // mês dá o líquido inteiro à primeira parcela.
  const occurrences = _placeUntil(pending, todayInt, monthEndInt);

  const futureCandidates = db.prepare(`
    SELECT t.id, t.date, t.amount, t.category AS catId, t.schedule AS scheduleId,
           COALESCE(NULLIF(t.notes, ''), NULLIF(p.name, ''), '') AS name,
           t.transferred_id, peer.date AS peerDate, t.isChild, t.parent_id AS parentId,
           a.id AS sourceAccount, a.name AS sourceName,
           a.offbudget AS sourceOffbudget, a.closed AS sourceClosed,
           p.transfer_acct AS payeeTransferAccount,
           peer.acct AS peerTransferAccount,
           COALESCE(p.transfer_acct, peer.acct) AS transferAccount,
           da.id AS destinationAccount, da.name AS destinationName,
           da.offbudget AS destinationOffbudget, da.closed AS destinationClosed
    FROM transactions t
    LEFT JOIN accounts a ON a.id = t.acct AND a.tombstone = 0
    LEFT JOIN payees p ON p.id = t.description AND p.tombstone = 0
    LEFT JOIN transactions peer ON peer.id = t.transferred_id AND peer.tombstone = 0
    LEFT JOIN accounts da ON da.id = COALESCE(p.transfer_acct, peer.acct) AND da.tombstone = 0
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND (t.starting_balance_flag IS NULL OR t.starting_balance_flag = 0)
      AND t.date > ? AND t.date <= ?
    ORDER BY t.date
  `).all(todayInt, endInclusiveInt).map(row => {
    const category = row.catId ? categoryMap.get(row.catId) : null;
    return {
      ...row,
      catId: category?.catId ?? row.catId ?? null,
      category: category?.category ?? null,
      group: category?.groupName ?? null,
      isIncome: category?.isIncome ?? null,
      categoryVisible: category?.categoryVisible === 1,
      sourceMissing: !row.sourceAccount,
      sourceUsd: isUSDAccount(row.sourceName),
      destinationMissing: Boolean(row.transferAccount) && !row.destinationAccount,
      destinationUsd: isUSDAccount(row.destinationName),
    };
  });

  // Lançamento futuro que quitou uma ocorrência herda a categoria visível
  // do agendamento quando a própria categoria está oculta.
  const futureRows = [];
  for (const candidate of futureCandidates) {
    let row = candidate;
    if (row.scheduleId && !row.categoryVisible) {
      const assigned = !unassignedIds.has(row.id)
        && divergences.get(row.scheduleId)?.paymentDueDates.has(paymentKey(row));
      const paired = assigned ? scheduleById.get(row.scheduleId) : null;
      // Na parcela dividida pelo extrato ou por estimativa a categoria é só a dos juros: não vale
      // para o lançamento.
      if (paired?.categoryVisible && !paired.statementSplit && !paired.estimatedSplit) {
        row = {
          ...row,
          catId: paired.catId,
          category: paired.category,
          group: paired.group,
          isIncome: paired.isIncome,
          categoryVisible: true,
        };
      }
    }
    if (byAccount ? row.sourceUsd : !_isCashBoundaryFlow(row, contributionNames, externalOutflowIds)) continue;
    futureRows.push(_normalizeCashCategory(_withTransferFlag(row)));
  }

  const scheduleEvents = [];
  for (const occurrence of occurrences.sort((a, b) => a.next_date - b.next_date)) {
    const amount = _parseScheduleAmount(occurrence._amount);
    if (amount === 0) continue;
    scheduleEvents.push({
      id: occurrence.id,
      kind: 'schedule',
      date: _dateIntToIso(occurrence.next_date),
      originalDueDate: _dateIntToIso(occurrence.originalDueDateInt || occurrence.next_date),
      amount,
      account: occurrence.sourceAccount,
      ...(byAccount ? _accountEventContext(occurrence) : {}),
      categoryId: occurrence.scheduleCatId,
      catId: occurrence.catId,
      category: occurrence.category,
      group: occurrence.group,
      scheduleId: occurrence.id,
      overdue: occurrence.overdue === true,
      ...(occurrence.adjustedDueDateInt
        ? { adjustedDueDate: _dateIntToIso(occurrence.adjustedDueDateInt) } : {}),
      ...(occurrence.divergence ? { divergence: true } : {}),
      scheduleNextDate: _dateIntToIso(Number(scheduleById.get(occurrence.id)?.next_date) || occurrence.next_date),
      transfer: occurrence.transfer,
      isIncome: occurrence.isIncome,
      classe: classify(occurrence),
    });
  }

  const futureEvents = futureRows.map(row => ({
    id: row.id,
    kind: 'future-transaction',
    date: _dateIntToIso(row.date),
    originalDueDate: _dateIntToIso(row.date),
    amount: row.amount,
    account: row.sourceAccount,
    ...(byAccount ? _accountEventContext(row) : {}),
    categoryId: row.catId || null,
    catId: row.catId || null,
    category: row.category,
    group: row.group,
    scheduleId: row.scheduleId || null,
    overdue: false,
    scheduleNextDate: null,
    transfer: row.transfer,
    isIncome: row.isIncome,
    classe: classify(row),
  }));
  const endIso = _dateIntToIso(endInclusiveInt);
  const eventNames = new Map();
  const eventCounterparts = new Map();
  for (const row of [...scheduleRows, ...futureRows]) {
    eventNames.set(row.id, row.name || '');
    if (row.transferAccount) eventCounterparts.set(row.id, row.destinationName || '');
  }
  const salaried = _withPayslipSalary(db, scheduleEvents, { names: eventNames, scheduleRows, byAccount });
  const events = _withSplitParts(salaried,
    { scheduleById, classify, byAccount, contributionNames, externalOutflowIds })
    .filter(event => event.date <= endIso)
    .concat(futureEvents)
    .sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount);
  return { events, scheduleRows, eventNames, eventCounterparts };
}

/**
 * Salário pendente previsto pelo holerite: o líquido do último `mensal` substitui o valor do
 * agendamento, mas a data continua a que o mecanismo de agendamentos calculou para cada ocorrência
 * (inclusive o ajuste de fim de semana/feriado). Sem holerite ou sem categoria de salário configurada,
 * os eventos seguem como o agendamento os trouxe. Em seguida, o holerite separado de abono (tipo
 * `outro` com rubrica de abono) substitui uma única vez a ocorrência pendente do mês do crédito; o
 * abono não é renda recorrente e não se propaga para os meses seguintes. Quando o `mensal` do mês já
 * inclui o abono, a ocorrência separada só sai se o líquido que o contém já estiver no caixa ou na
 * previsão, e o abono já creditado em categoria própria (vinculado ou único na categoria do
 * agendamento) sai do líquido do mês para não contar duas vezes.
 * @template {{kind: string, date: string, amount: number, categoryId?: string|null, overdue?: boolean, id?: string,
 *   source?: string}} E
 * @param {object} db @param {E[]} events
 * @param {{names: Map<string, string>, scheduleRows?: object[], byAccount?: boolean}} context @returns {E[]}
 */
function _withPayslipSalary(db, events, { names, scheduleRows = [], byAccount = false }) {
  if (!events.some(event => event.amount > 0 && !event.overdue)) return events;
  try {
    const { payslipStore } = require('./holerite.js');
    const { salaryForecast, abonoForecasts, includedAbonoMonths, applyPayslipSalary, applyPayslipAbono } = require('./holerite-previsao.js');
    const doc = payslipStore.read();
    if (!Object.keys(doc.holerites).length) return events;
    const salaryCategoryIds = require('./budget.js').resolveSalaryCategoryIds(db);
    const forecast = salaryForecast(doc);
    /** Meses cujo líquido do `mensal` (o que contém o abono, quando houver) já está no caixa ou na
     * previsão: só neles a ocorrência separada de abono pode sair, para não esconder dinheiro.
     * @type {Set<string>} */
    const representedMonths = new Set();
    let result = events;
    if (salaryCategoryIds.size && forecast) {
      const creditMonth = forecast.creditMonth || forecast.month;
      for (const month of new Set(events.map(event => event.date.slice(0, 7)))) {
        // O abono incluído no líquido do mensal e já creditado em categoria própria continua no
        // caixa: sai do líquido do mesmo jeito que o salário já lançado, senão o mês conta os dois.
        const includedPosted = month === creditMonth
          ? _postedIncludedAbono(db, { month, abonoIncluded: forecast.abonoIncluded || 0,
            scheduleRows, salaryCategoryIds, byAccount })
          : 0;
        const alreadyPosted = _postedSalary(db, salaryCategoryIds, month, { byAccount }) + includedPosted;
        result = applyPayslipSalary(result, { salaryCategoryIds, forecast, month, alreadyPosted });
        if (month !== creditMonth) continue;
        const inForecast = result.some(event => event.kind === 'schedule'
          && event.date.startsWith(month) && event.source === 'holerite'
          && event.categoryId != null && salaryCategoryIds.has(event.categoryId));
        if (inForecast || alreadyPosted >= forecast.amount) representedMonths.add(month);
      }
    }
    return applyPayslipAbono(result, { forecasts: abonoForecasts(doc),
      included: includedAbonoMonths(doc), representedMonths, names, salaryCategoryIds,
      postedCredits: (categoryId, month, amount) => _postedIncome(db, categoryId, month, amount, { byAccount }) });
  } catch (error) {
    require('../lib/utils.js').warn(`⚠️  projeção do salário pelo holerite indisponível: ${/** @type {Error} */ (error).message}`);
    return events;
  }
}

/** Filtro SQL dos créditos lançados na MESMA fronteira de caixa da visão calculada: consolidada
 * exige conta viva, on-budget, aberta e em BRL; por conta só exclui USD, como `_isCashBoundaryFlow`.
 * @param {string} [alias] @param {boolean} [byAccount] */
function _cashBoundaryAccountSql(alias = 'a', byAccount = false) {
  return byAccount
    ? _brlAccountSql(alias)
    : `${alias}.offbudget = 0 AND ${alias}.closed = 0 AND ${_brlAccountSql(alias)}`;
}

/** Junções comuns aos créditos lançados. A transferência (payee de transferência ou par vinculado)
 * não é receita de categoria e não representa salário/abono, então fica fora. */
const POSTED_CREDIT_JOINS = `JOIN accounts a ON a.id = t.acct
  LEFT JOIN payees p ON p.id = t.description AND p.tombstone = 0
  LEFT JOIN transactions peer ON peer.id = t.transferred_id AND peer.tombstone = 0`;
const POSTED_CREDIT_FILTERS = `t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
  AND a.tombstone = 0 AND p.transfer_acct IS NULL AND peer.acct IS NULL`;

/** Créditos já lançados numa categoria de receita no mês (sem filhos de split) com o MESMO valor do
 * líquido do abono: o abono que já entrou no extrato não é projetado de novo. O valor evita
 * confundir outro crédito da mesma categoria. Sem categoria, não há como atribuir e a previsão fica
 * com o líquido do holerite. A fronteira de conta é a da visão (`byAccount`): crédito em conta
 * fechada, fora do orçamento ou USD não cancela um previsto do caixa consolidado.
 * @param {object} db @param {string|null|undefined} categoryId
 * @param {string} month AAAA-MM @param {number} amount centavos do líquido
 * @param {{byAccount?: boolean}} [options] @returns {number} */
function _postedIncome(db, categoryId, month, amount, { byAccount = false } = {}) {
  if (!categoryId || amount <= 0) return 0;
  const row = db.prepare(`SELECT COUNT(*) AS count FROM transactions t
    ${POSTED_CREDIT_JOINS}
    WHERE ${POSTED_CREDIT_FILTERS} AND t.amount = ?
      AND t.date >= ? AND t.date <= ? AND t.category = ?
      AND ${_cashBoundaryAccountSql('a', byAccount)}`)
    .get(amount, Number(`${month.replace('-', '')}01`), Number(`${month.replace('-', '')}31`), categoryId);
  return row.count ? amount : 0;
}

/** Valores dos créditos já lançados na categoria dentro do mês e da fronteira de caixa da visão.
 * Serve para reconhecer o abono incluído no mensal quando ele caiu em categoria própria.
 * @param {object} db @param {string} categoryId @param {string} month AAAA-MM
 * @param {{byAccount?: boolean}} [options] @returns {number[]} */
function _postedCreditsInCategory(db, categoryId, month, { byAccount = false } = {}) {
  if (!categoryId) return [];
  return db.prepare(`SELECT t.amount AS amount FROM transactions t
    ${POSTED_CREDIT_JOINS}
    WHERE ${POSTED_CREDIT_FILTERS} AND t.amount > 0
      AND t.date >= ? AND t.date <= ? AND t.category = ?
      AND ${_cashBoundaryAccountSql('a', byAccount)}`)
    .all(Number(`${month.replace('-', '')}01`), Number(`${month.replace('-', '')}31`), categoryId)
    .map(row => row.amount);
}

/** Créditos VINCULADOS (FK `schedule`) a agendamentos de abono no mês, dentro da fronteira de caixa.
 * Pai e filho podem carregar a mesma FK: o filho cujo pai já está na lista não soma de novo, como em
 * `_fetchLinkedTransactions`. @param {object} db @param {string[]} scheduleIds @param {string} month
 * @param {{byAccount?: boolean}} [options] @returns {number} */
function _linkedAbonoCredits(db, scheduleIds, month, { byAccount = false } = {}) {
  if (!scheduleIds.length) return 0;
  const rows = db.prepare(`SELECT t.id, t.amount, t.isChild, t.parent_id
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN transactions parent ON t.isChild = 1 AND parent.id = t.parent_id
    WHERE t.tombstone = 0 AND (t.isChild IS NULL OR t.isChild = 0 OR parent.tombstone = 0)
      AND t.schedule IN (${scheduleIds.map(() => '?').join(',')})
      AND t.date >= ? AND t.date <= ?
      AND a.tombstone = 0 AND ${_cashBoundaryAccountSql('a', byAccount)}`)
    .all(...scheduleIds, Number(`${month.replace('-', '')}01`), Number(`${month.replace('-', '')}31`));
  const parentIds = new Set(rows.filter(row => row.isChild !== 1).map(row => row.id));
  return rows.filter(row => !(row.isChild === 1 && parentIds.has(row.parent_id)))
    .reduce((sum, row) => sum + (row.amount || 0), 0);
}

/** Abono incluído no líquido do mensal que JÁ CAIU em categoria própria no mês do crédito. A
 * identificação precisa ser inequívoca: um crédito VINCULADO a um agendamento cujo nome identifica
 * abono (a conciliação já tirou a ocorrência dos pendentes, mas o dinheiro continua no caixa), ou um
 * único crédito na categoria de um único agendamento de abono do mês. Havendo dúvida, devolve 0 e a
 * projeção segue como está. O valor devolvido nunca passa da rubrica bruta: os descontos do abono
 * não são do salário. @param {object} db
 * @param {{month: string, abonoIncluded?: number, scheduleRows?: object[],
 *   salaryCategoryIds?: Set<string>, byAccount?: boolean}} input @returns {number} */
function _postedIncludedAbono(db, { month, abonoIncluded = 0, scheduleRows = [],
  salaryCategoryIds = new Set(), byAccount = false }) {
  if (!(abonoIncluded > 0)) return 0;
  const { isAbonoName } = require('./holerite-previsao.js');
  const abonoSchedules = scheduleRows.filter(row => isAbonoName(row.name)
    && !(row.scheduleCatId != null && salaryCategoryIds.has(row.scheduleCatId)));
  if (!abonoSchedules.length) return 0;
  const linked = _linkedAbonoCredits(db, abonoSchedules.map(row => row.id), month, { byAccount });
  if (linked > 0) return Math.min(linked, abonoIncluded);
  const prefix = month.replace('-', '');
  const inMonth = abonoSchedules.filter(row => String(row.next_date).slice(0, 6) === prefix
    && row.scheduleCatId != null && !salaryCategoryIds.has(row.scheduleCatId));
  if (inMonth.length !== 1) return 0;
  const credits = _postedCreditsInCategory(db, inMonth[0].scheduleCatId, month, { byAccount });
  return credits.length === 1 ? Math.min(credits[0], abonoIncluded) : 0;
}

/** Créditos de salário já lançados no mês (categoria de salário, sem o pai de split): já estão no saldo
 * ou nos lançamentos futuros, então saem do líquido do holerite na previsão das ocorrências pendentes.
 * Mesma fronteira de caixa da visão: crédito fora dela não representa o salário do caixa.
 * @param {object} db @param {Set<string>} salaryCategoryIds @param {string} month AAAA-MM
 * @param {{byAccount?: boolean}} [options] @returns {number} */
function _postedSalary(db, salaryCategoryIds, month, { byAccount = false } = {}) {
  const ids = [...salaryCategoryIds];
  const row = db.prepare(`SELECT COALESCE(SUM(t.amount), 0) AS total FROM transactions t
    ${POSTED_CREDIT_JOINS}
    WHERE ${POSTED_CREDIT_FILTERS} AND t.amount > 0
      AND t.date >= ? AND t.date <= ? AND t.category IN (${ids.map(() => '?').join(', ')})
      AND ${_cashBoundaryAccountSql('a', byAccount)}`)
    .get(Number(`${month.replace('-', '')}01`), Number(`${month.replace('-', '')}31`), ...ids);
  return row.total;
}

/** De onde e para onde o evento vai — o que o perímetro consolidado descarta ao
 * tirar a transferência interna. `peerId` é a outra perna do lançamento futuro.
 * @param {object} row */
function _accountEventContext(row) {
  return {
    transferAccount: row.transferAccount || null,
    peerId: row.transferred_id || null,
    sourceOffbudget: Boolean(row.sourceOffbudget),
    sourceClosed: Boolean(row.sourceClosed),
    sourceMissing: Boolean(row.sourceMissing),
  };
}

/**
 * Eventos conhecidos por CONTA, antes do filtro de perímetro: as mesmas
 * ocorrências e a mesma regra de pago da timeline consolidada, mais a
 * transferência entre contas do orçamento e o que tem origem fora dele. Quem
 * decide o que mexe em cada conta bancária é `LiquidezModel.accountCash`.
 * @param {number} days @param {object} [db] @param {Date} [now]
 */
function fetchAccountCashEvents(days = 60, db, now = new Date()) {
  const compute = _db => {
    const todayInt = dates.abDateInt(now);
    const endInclusiveInt = dates.abDateInt(dates.parseIso(dates.addDays(dates.isoDate(now), days)));
    const { events, eventNames } = _fetchKnownCashTimeline(_db, { todayInt, endInclusiveInt, byAccount: true });
    return events.map(event => ({ ...event, name: eventNames.get(event.id) || '' }));
  };
  return db ? compute(db) : withDb(compute);
}

/**
 * @param {number} days
 * @param {object} [db]
 * @param {Date} [now]
 */
function fetchKnownCashEvents(days = 60, db, now = new Date()) {
  const compute = _db => {
    const todayInt = dates.abDateInt(now);
    const endInclusiveInt = dates.abDateInt(dates.parseIso(dates.addDays(dates.isoDate(now), days)));
    return _fetchKnownCashTimeline(_db, { todayInt, endInclusiveInt }).events;
  };
  return db ? compute(db) : withDb(compute);
}

/** @typedef {{amount: number, categoryId: string|null, category: string|null, group: string|null,
 *   isIncome: number|null, transfer: boolean}} SchedulePart */

/** @param {any} event @returns {{adjustedDueDate?: string}} */
function _adjustedField(event) {
  return event.adjustedDueDate ? { adjustedDueDate: event.adjustedDueDate } : {};
}

/** @param {any} event @returns {{parts?: SchedulePart[]}} */
function _partsField(event) {
  if (!event.parts) return {};
  return { parts: event.parts.map(({ amount, categoryId, category, group, isIncome, transfer }) => (
    { amount, categoryId, category, group, isIncome, transfer })) };
}

/**
 * Agendamentos que ainda vão mexer no caixa de hoje até o fim do mês: fonte única
 * da folga diária, da receita agendada e da Agenda. São os eventos de agendamento
 * da timeline do Calendário e do Fluxo — vencido e não pago entra hoje com
 * `overdue`, transferência para conta do orçamento fora. A atribuição de
 * pagamentos é a mesma da página Agendamentos.
 * Lançamento futuro fica de fora: ele já está no saldo.
 * No mesmo dia, receita antes de despesa (o desempate de todo quadro de agendamento).
 * @param {object} [db]
 * @param {Date} [now]
 * @returns {Array<{id: string, name: string, date: string, originalDueDate: string,
 *   amount: number, account: string|null, categoryId: string|null,
 *   isIncome: number|null, transfer: boolean, overdue: boolean, divergence?: boolean, nextDate?: string|null,
 *   adjustedDueDate?: string, parts?: SchedulePart[],
 *   source?: 'holerite', sourceMonth?: string, sourceDetail?: 'abono', sourceAbonoIncluded?: number}>}
 */
function fetchPendingMonthSchedules(db, now = new Date()) {
  const compute = _db => {
    const { events, eventNames } = _fetchKnownCashTimeline(_db, {
      todayInt: dates.abDateInt(now),
      endInclusiveInt: dates.abDateInt(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
    });
    return events
      .filter(event => event.kind === 'schedule')
      .map(event => ({
        id: event.id,
        name: eventNames.get(event.id) || event.id.slice(0, 8),
        date: event.date,
        originalDueDate: event.originalDueDate,
        amount: event.amount,
        account: event.account || null,
        categoryId: event.categoryId || null,
        // `0` = categoria de DESPESA: crédito nela é reembolso, nunca receita.
        isIncome: event.isIncome ?? null,
        // Aportes, resgates e empréstimos são transferência: entram no caixa,
        // nunca na receita esperada nem na base da taxa de poupança.
        transfer: Boolean(event.transfer),
        overdue: event.overdue,
        ..._adjustedField(event),
        ..._partsField(event),
        ...(/** @type {any} */ (event).divergence ? { divergence: true } : {}),
        ...(/** @type {any} */ (event).scheduleNextDate ? { nextDate: /** @type {any} */ (event).scheduleNextDate } : {}),
        ...(/** @type {any} */ (event).source
          ? { source: /** @type {any} */ (event).source, sourceMonth: /** @type {any} */ (event).sourceMonth,
            ...(/** @type {any} */ (event).sourceDetail ? { sourceDetail: /** @type {any} */ (event).sourceDetail } : {}),
            ...(/** @type {any} */ (event).sourceAbonoIncluded
              ? { sourceAbonoIncluded: /** @type {any} */ (event).sourceAbonoIncluded } : {}) } : {}),
      }))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.amount < 0 ? 1 : 0) - (b.amount < 0 ? 1 : 0));
  };
  return db ? compute(db) : withDb(compute);
}

/**
 * Ocorrências de agendamento de hoje até `toIso` (inclusive), as mesmas da Projeção e da Agenda:
 * com o salário e o abono já trocados pelo líquido do holerite (`source`/`sourceMonth`) e a
 * ocorrência vencida e não paga em hoje com `overdue`. Lançamento futuro fica de fora: já é
 * lançamento, não agendamento.
 * @param {string} toIso YYYY-MM-DD @param {object} [db] @param {Date} [now]
 * @returns {Array<{id: string, name: string, date: string, originalDueDate: string, amount: number,
 *   account: string|null, categoryId: string|null, category: string|null, overdue: boolean, divergence?: boolean,
 *   adjustedDueDate?: string, parts?: SchedulePart[],
 *   source?: 'holerite', sourceMonth?: string, sourceDetail?: 'abono', sourceAbonoIncluded?: number}>}
 */
function fetchScheduleOccurrences(toIso, db, now = new Date()) {
  const compute = _db => {
    const { events, eventNames } = _fetchKnownCashTimeline(_db, {
      todayInt: dates.abDateInt(now),
      endInclusiveInt: dates.abDateInt(dates.parseIso(toIso)),
    });
    return events.filter(event => event.kind === 'schedule').map(event => ({
      id: event.id,
      name: eventNames.get(event.id) || '',
      date: event.date,
      originalDueDate: event.originalDueDate,
      amount: event.amount,
      account: event.account || null,
      // Dividido: a categoria está em cada parte, nunca no total.
      categoryId: /** @type {any} */ (event).parts ? null : event.categoryId || null,
      category: /** @type {any} */ (event).parts ? null : event.category || null,
      overdue: event.overdue,
      ..._adjustedField(event),
      ..._partsField(event),
      ...(/** @type {any} */ (event).divergence ? { divergence: true } : {}),
      ...(/** @type {any} */ (event).source
        ? { source: /** @type {any} */ (event).source, sourceMonth: /** @type {any} */ (event).sourceMonth,
          ...(/** @type {any} */ (event).sourceDetail ? { sourceDetail: /** @type {any} */ (event).sourceDetail } : {}),
          ...(/** @type {any} */ (event).sourceAbonoIncluded
            ? { sourceAbonoIncluded: /** @type {any} */ (event).sourceAbonoIncluded } : {}) } : {}),
    }));
  };
  return db ? compute(db) : withDb(compute);
}

/**
 * O que já se sabe de um mês que ainda não começou: ocorrências de agendamento
 * não pagas e lançamentos futuros com data nele. São os MESMOS eventos que o
 * Calendário e o Fluxo do mês somam (`_fetchMonthlyProjection`), agora com nome
 * e conta, para a lista do Dashboard fechar com os dois por construção.
 * @param {string} month YYYY-MM
 * @param {object} [db] @param {Date} [now]
 * @returns {Array<{id:string, kind:string, name:string, date:string, amount:number,
 *   accountName:string|null, category:string|null, group:string|null,
 *   isIncome:number|null, transfer:boolean, parts?:SchedulePart[], installment?:object, source?:'holerite',
 *   sourceMonth?:string, sourceDetail?:'abono', sourceAbonoIncluded?:number}>} `kind` é `schedule` ou
 *   `future-transaction`; `installment` só na parcela de cartão já lançada
 */
function fetchMonthKnownEvents(month, db, now = new Date()) {
  const compute = _db => {
    const parcelas = require('./parcelas.js');
    // Marca antes da leitura da timeline: se um sync comitar na janela, o
    // índice do snapshot antigo não fica guardado sob a marca nova.
    const installmentsStamp = parcelas.installmentStamp(_db);
    const [year, monthNumber] = month.split('-').map(Number);
    const { events, eventNames } = _fetchKnownCashTimeline(_db, {
      todayInt: dates.abDateInt(now),
      endInclusiveInt: dates.abDateInt(new Date(year, monthNumber, 0)),
    });
    const accountNames = _fetchAccountNames(_db);
    const rows = events
      .filter(event => event.date.startsWith(month))
      .map(event => ({
        id: event.id,
        kind: event.kind,
        name: eventNames.get(event.id) || '',
        date: event.date,
        amount: event.amount,
        accountName: accountNames.get(event.account) || null,
        category: event.category || null,
        group: event.group || null,
        isIncome: event.isIncome ?? null,
        transfer: Boolean(event.transfer),
        ..._partsField(event),
        ...(/** @type {any} */ (event).source
          ? { source: /** @type {any} */ (event).source, sourceMonth: /** @type {any} */ (event).sourceMonth,
            ...(/** @type {any} */ (event).sourceDetail ? { sourceDetail: /** @type {any} */ (event).sourceDetail } : {}),
            ...(/** @type {any} */ (event).sourceAbonoIncluded
              ? { sourceAbonoIncluded: /** @type {any} */ (event).sourceAbonoIncluded } : {}) } : {}),
      }));
    // Parcela de cartão já lançada leva o parcelamento, como em Transações e
    // nos 60 dias da Projeção. O id do agendamento nunca é id de transação.
    if (!rows.some(row => row.kind === 'future-transaction')) return rows;
    return parcelas.withInstallments(_db, rows, installmentsStamp);
  };
  return db ? compute(db) : withDb(compute);
}

/**
 * Agendamentos VENCIDOS e ainda em aberto — fonte única da Agenda "Atrasados",
 * do e-mail da manhã, do Pushover, do LLM e do log do pipeline. É uma PROJEÇÃO
 * de `fetchPendingMonthSchedules` (os eventos `overdue`), não uma segunda
 * expansão de recorrência: `dueDate` é o vencimento ORIGINAL (sem o deslocamento
 * do vencido para hoje) e `daysLate` a distância do PRAZO ÚTIL até hoje — venceu
 * no sábado, na terça é 1 dia de atraso.
 *
 * Ocorrência lógica vs. data ajustada: a timeline anda a data já ajustada por
 * fim de semana, então uma agenda DIÁRIA/SEMANAL com `skipWeekend` tem Sáb+Dom+Seg
 * colapsados numa ocorrência só (a expansão antiga os separava por identidade
 * lógica). Não há nenhuma agenda diária/semanal com `skipWeekend` nas fixtures;
 * a divergência está registrada no PLAN.md da Folga diária.
 * `pending` é o resultado de `fetchPendingMonthSchedules` já lido na mesma requisição:
 * passá-lo evita montar a linha do tempo uma segunda vez.
 * @param {object} [db] @param {Date} [now] @param {Array<any>} [pending]
 * @returns {Array<{id: string, occurrenceId: string, name: string, amount: number,
 *   transfer: boolean, dueDate: string, adjustedDate?: string, daysLate: number, divergence: boolean, parts?: SchedulePart[],
 *   nextDate: string|null}>}
 */
function fetchOverdueSchedules(db, now = new Date(), pending = undefined) {
  const today = dates.isoDate(now);
  return (pending || fetchPendingMonthSchedules(db, now))
    .filter(event => event.overdue)
    .map(event => ({
      id: event.id,
      occurrenceId: `${event.id}@${event.originalDueDate}`,
      name: event.name,
      amount: event.amount,
      transfer: Boolean(event.transfer),
      ...(event.parts ? { parts: event.parts } : {}),
      dueDate: event.originalDueDate,
      ...(event.adjustedDueDate ? { adjustedDate: event.adjustedDueDate } : {}),
      daysLate: Math.max(0, dates.daysBetween(
        dates.nextBusinessDayOnOrAfter(event.adjustedDueDate || event.originalDueDate), today)),
      divergence: event.divergence === true,
      nextDate: /** @type {any} */ (event).nextDate ?? null,
    }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate)
      || (a.amount < 0 ? 1 : 0) - (b.amount < 0 ? 1 : 0));
}

/**
 * Ocorrências não pagas que mexem no caixa hoje: as que vencem hoje (no dia útil
 * da regra) e as que venceram em dia não útil e cujo prazo útil é hoje — vence no
 * sábado, entra no Hoje de segunda.
 * @param {object[]} occurrences @param {number} todayInt
 * @returns {Map<string, Set<number>>} id → vencimentos originais (inteiros Actual)
 */
function _pendingTodayDates(occurrences, todayInt) {
  const byId = new Map();
  for (const occurrence of occurrences) {
    const dueInt = _businessDueInt(occurrence);
    if (dueInt !== todayInt && !(dueInt < todayInt && _payByInt(dueInt) === todayInt)) continue;
    const found = byId.get(occurrence.id) ?? new Set();
    byId.set(occurrence.id, found.add(occurrence.originalDueDateInt));
  }
  return byId;
}

/**
 * Linhas de hoje de um agendamento, uma por ocorrência: as pendentes, da mais
 * antiga à mais nova, e a de hoje já paga. Sem vencimento a exibir, mantém os
 * pagamentos do dia na Agenda.
 * @param {Set<number>|undefined} pending @param {boolean} settledToday
 * @param {any[]} coverage @param {number} todayInt
 * @returns {Array<{dueInt: number, paid: boolean}>}
 */
function _todayEntries(pending, settledToday, coverage, todayInt) {
  const entries = [...(pending ?? [])].sort((a, b) => a - b)
    .map(dueInt => ({ dueInt, paid: false }));
  const paidToday = (settledToday && !pending?.has(todayInt))
    || (entries.length === 0 && _coverageTransactions(coverage)
      .some(payment => !payment.unsettled && payment.date === todayInt));
  return paidToday ? [...entries, { dueInt: todayInt, paid: true }] : entries;
}

/** Linha do Hoje de uma ocorrência.
 * @param {any} row @param {{dueInt: number, paid: boolean}} entry @param {string} today
 * @param {Set<string>} contributionNames @param {Set<string>} externalOutflowIds */
function _todayRow(row, { dueInt, paid }, today, contributionNames, externalOutflowIds) {
  const parts = row.partsFor?.(_parseScheduleAmount(row._amount), dueInt)
    .filter(part => _isCashBoundaryFlow(part, contributionNames, externalOutflowIds));
  return {
    id: row.id,
    name: row.name || row.id.slice(0, 8),
    date: today,
    originalDueDate: _dateIntToIso(dueInt),
    transfer: Boolean(row.transfer),
    amount: parts ? _sumAmounts(parts) : _parseScheduleAmount(row._amount),
    ..._partsField({ parts: parts?.map(part => ({ ...part, categoryId: part.scheduleCatId })) }),
    account: row.sourceAccount || null,
    categoryId: row.scheduleCatId ?? null,
    paid,
  };
}

/**
 * Agendamentos que mexem no caixa HOJE, com status — fonte única do "Hoje" da
 * Agenda e do pipeline, uma linha por ocorrência. Entram a ocorrência de hoje, a
 * vencida em dia não útil cujo prazo útil é hoje e a que tem transação vinculada
 * datada de hoje. O status de um vencimento vem da atribuição de ocorrências.
 * @param {object} [db]
 * @param {Date} [now]
 * @returns {Array<{id: string, name: string, date: string, originalDueDate: string,
 *   transfer: boolean, amount: number, account: string|null, categoryId: string|null,
 *   paid: boolean, parts?: SchedulePart[]}>}
 */
function fetchTodaySchedules(db, now = new Date()) {
  const compute = _db => {
    const todayInt = dates.abDateInt(now);
    const today = dates.isoDate(now);
    const contributionNames = _contributionNames(_db);
    const externalOutflowIds = _externalOutflowCategoryIds(_db);
    const scheduleRows = _loadScheduleRows(
      _db, _fetchCategoryMap(_db), 99991231, contributionNames, false, externalOutflowIds, todayInt);
    const coverage = _fetchScheduleCoverage(_db);
    const { divergences, occurrences } = _reconciledScheduleOccurrences(
      scheduleRows, coverage, scheduleOccurrencesStore.read(), _withHolidayMargin(todayInt), _db, todayInt);
    const pending = _pendingTodayDates(occurrences, todayInt);
    return scheduleRows
      .flatMap(row => _todayEntries(pending.get(row.id),
        Boolean(divergences.get(row.id)?.paidCounts.has(todayInt)), coverage.get(row.id) || [], todayInt)
        .map(entry => _todayRow(row, entry, today, contributionNames, externalOutflowIds)))
      .sort((a, b) => (a.amount < 0 ? 1 : 0) - (b.amount < 0 ? 1 : 0));
  };
  return db ? compute(db) : withDb(compute);
}

module.exports = {
  fetchAccountCashEvents,
  fetchPendingMonthSchedules,
  fetchScheduleOccurrences,
  fetchMonthKnownEvents,
  fetchContributionCategoryNames,
  fetchOverdueSchedules,
  fetchTodaySchedules,
  UNALLOCATED_CASH_CATEGORY_ID,
  UNALLOCATED_CASH_CATEGORY,
  _fetchKnownCashTimeline,
  _expandEventParts,
  _fetchAccountNames,
  fetchKnownCashEvents,
  _contributionNames,
  _contributionIds,
  _externalOutflowCategoryIds,
  _isCashBoundaryFlow,
  _fetchCategoryMap,
  _fetchAllScheduleRows,
  _fetchLinkedTransactions,
  _fetchScheduleCoverage,
  _coverageTransactions,
  _placePastDue,
  _withHolidayMargin,
  _recurrenceEndDateInt,
  _recurrenceLastDateInt,
  _occurrencesInWindow,
  _occurrencesBeforeNext,
  _scheduleDates,
  _scheduleRule,
  _budgetNamespace,
  _scheduleNamespace,
  isScheduleOccurrence,
  _deriveScheduleDivergence,
  _toDateInt,
  _expandScheduleRows,
  expandSchedule,
  _toMoInt,
};
