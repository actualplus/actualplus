'use strict';
// @ts-check

// Página Agendamentos: o catálogo dos agendamentos do Actual, o custo mensal
// agendado e os doze meses a partir do mês em andamento. Fonte única da página.
//
// As datas saem de `getScheduleDates` da API do Actual (actual/schedule-dates.js),
// as mesmas da UI, inclusive mês curto e ajuste de fim de semana. O cálculo
// local (`_scheduleDates`, a expansão da timeline em actual/cash-events.js) é o
// fallback: a API só responde de forma assíncrona e com o orçamento carregado,
// e `fetchSchedulesPage` lê o SQLite de forma síncrona (também usada pela folga
// em budget.js e pelas capturas). A atribuição de pagamentos usa o histórico
// da recorrência junto das datas exibidas. O perímetro do custo é o de caixa
// (`_isCashBoundaryFlow`); o que fica fora aparece na lista com o motivo e fora
// da soma.

const dates = require('../lib/dates.js');
const { businessDueDate } = require('./schedule-calendar.js');
const config = require('../config/config.js');
const { scheduleDisplayCategory } = require('../lib/utils.js');
const { withDb, _parseScheduleAmount } = require('./db.js');
const {
  _fetchCategoryMap, _fetchAllScheduleRows, _fetchLinkedTransactions, _contributionNames,
  _isCashBoundaryFlow, _placePastDue, _occurrencesInWindow, _recurrenceEndDateInt, _recurrenceLastDateInt,
  _toDateInt,
  _deriveScheduleDivergence, _scheduleDates, _budgetNamespace, _scheduleNamespace,
  _coverageTransactions, _withHolidayMargin,
} = require('./cash-events.js');
const { scheduleOccurrencesStore, coverageBySchedule, isManualResolution } = require('./schedule-occurrences.js');
const { _bucketizeRow, _bucketSets } = require('./insights.js');
const { resolveCategories } = require('./categories.js');
const { projectScheduleDates } = require('./schedule-dates.js');

/**
 * Datas da API de um agendamento (YYYYMMDD): as da regra e, com fim de semana,
 * as nominais (a mesma regra sem o ajuste).
 * `lastDate` (YYYYMMDD) é a última data da regra inteira (a API), já com o
 * ajuste de fim de semana; ausente quando a API não a devolveu e vale o cálculo
 * local do fim.
 * @typedef {{dates: number[], nominals: number[]|null, lastDate?: number}} Projection
 */

const WINDOW_MONTHS = 12;
/** Folga para trás das nominais que o fim de semana empurra para dentro da janela. */
const NOMINAL_MARGIN_DAYS = 7;
const NEXT_DATES = 6;
const PAYMENTS_SHOWN = 6;
/** Pagamentos seguidos do mesmo lado do agendado que acendem o aviso. */
const STALE_RUN = 3;
/** Distância mínima da média desses pagamentos ao valor agendado. */
const STALE_RATIO = 0.05;
/** @type {Record<string, 'fixed'|'guiltFree'|'other'>} */
const BUCKET_TO_PILLAR = { fixed: 'fixed', guiltFree: 'guiltFree', other: 'other' };

/**
 * Regra de recorrência gravada no agendamento. O de uma vez guarda a data crua
 * ("YYYY-MM-DD") em vez do JSON.
 * @param {unknown} raw
 * @returns {Record<string, any>|null}
 */
function _parseRule(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Operador da condição de valor (`is`, `isapprox`, `isbetween`).
 * @param {string|null|undefined} conditionsRaw
 * @returns {string|null}
 */
function _amountOp(conditionsRaw) {
  try {
    const conditions = JSON.parse(conditionsRaw || '[]');
    const amount = Array.isArray(conditions) ? conditions.find(c => c?.field === 'amount') : null;
    return amount?.op ?? null;
  } catch { return null; }
}

/** @param {number} int YYYYMMDD @returns {string} */
const _iso = int => dates.isoDate(dates.parseAbDate(int));

/**
 * Como o agendamento se repete. `perYear` é o número de ocorrências num ano no
 * regime de hoje (sem o término): é o que converte o valor em "por mês".
 * @param {Record<string, any>|null} rule
 * @param {number} nextDate YYYYMMDD
 * @param {Projection} [projected] com projeção da API, o fim vem dela; sem, o cálculo local
 */
function _recurrence(rule, nextDate, projected) {
  if (!rule?.frequency) {
    return { kind: 'once', interval: 1, perYear: 0, day: Number(String(nextDate).slice(6, 8)),
      weekday: null, month: Number(String(nextDate).slice(4, 6)), weekend: null,
      endAfter: null, lastDate: null };
  }
  const interval = Number(rule.interval) || 1;
  const patterns = Array.isArray(rule.patterns) ? rule.patterns : [];
  const start = typeof rule.start === 'string' ? dates.parseIso(rule.start) : dates.parseAbDate(nextDate);
  const dayPattern = patterns.length === 1 && patterns[0].type === 'day' ? Number(patterns[0].value) : null;
  const perPeriod = Math.max(1, patterns.length);
  const perYearBy = { daily: 365, weekly: 52, monthly: 12, yearly: 1 };
  return {
    kind: rule.frequency,
    interval,
    perYear: ((perYearBy[rule.frequency] ?? 0) * perPeriod) / interval,
    day: dayPattern ?? start.getDate(),
    weekday: start.getDay(),
    month: start.getMonth() + 1,
    weekend: rule.skipWeekend ? (rule.weekendSolveMode === 'before' ? 'before' : 'after') : null,
    endAfter: rule.endMode === 'after_n_occurrences' ? Number(rule.endOccurrences) || null : null,
    lastDate: _lastDate(rule, projected),
  };
}

/**
 * Último dia em que a regra ainda pode cair, já no dia útil (término por data ou
 * pela N-ésima ocorrência), ou `null` quando não termina.
 * @param {Record<string, any>} rule @param {Projection} [projected]
 * @returns {string|null}
 */
function _lastDate(rule, projected) {
  const endInt = projected?.lastDate === undefined ? _recurrenceLastDateInt(rule) : projected.lastDate;
  return endInt === null ? null : _iso(businessDueDate(endInt, rule));
}

/**
 * Valor por mês no regime de hoje, em centavos (sempre positivo). O de uma vez
 * não se repete: `null`, fora da soma.
 * @param {number} amount centavos com sinal
 * @param {{perYear: number}} recurrence
 * @returns {number|null}
 */
function perMonth(amount, recurrence) {
  if (!recurrence.perYear) return null;
  return Math.round(Math.abs(amount) * recurrence.perYear / 12);
}

/**
 * O que do agendamento entra no custo, em centavos com o sinal do valor: no dividido, só as
 * partes que cruzam o limite de caixa. `parts` são elas; sem split, o valor inteiro.
 * @param {any} row @param {number} amount @param {Set<string>} contributionNames
 * @returns {{amount: number, parts?: any[]}}
 */
function _costOf(row, amount, contributionNames) {
  if (!row.partsFor) return { amount };
  const parts = row.partsFor(amount).filter(part => _isCashBoundaryFlow(part, contributionNames));
  const sum = parts.reduce((total, part) => total + part.amount, 0);
  // Fora do custo por inteiro: o valor cheio é o que a lista mostra.
  if (!parts.length) return { amount };
  return { amount: Math.sign(sum) === Math.sign(amount) ? sum : 0, parts };
}

/**
 * Por que o agendamento fica fora do custo; `null` quando entra. A ordem segue a
 * de `_isCashBoundaryFlow`, que decide de fato.
 * @param {any} row
 * @param {Set<string>} contributionNames
 * @returns {string|null}
 */
function _outsideReason(row, contributionNames) {
  const rows = row.partsFor ? row.partsFor(_parseScheduleAmount(row._amount)) : [row];
  if (rows.some(part => _isCashBoundaryFlow(part, contributionNames))) return null;
  if (row.sourceMissing) return 'sem-conta';
  if (row.sourceOffbudget) return 'conta-fora-do-orcamento';
  if (row.sourceClosed) return 'conta-fechada';
  if (row.sourceUsd) return 'conta-em-dolar';
  if (row.transferAccount) return 'transferencia-entre-contas';
  return 'categoria-tecnica';
}

/**
 * Pilar da saída pela regra do Plano: aporte pelo nome VIVO da categoria de
 * Investimentos/Reserva (resolvido por ID), oculta ou sem categoria em Outros, o
 * resto por `_bucketizeRow`. Entrada não tem pilar.
 * @param {any} row
 * @param {number} amount
 * @param {{fixedSet: Set<string>, guiltFreeSet: Set<string>, investmentName: string, savingsName: string}} sets
 * @returns {'income'|'fixed'|'guiltFree'|'savings'|'investment'|'other'}
 */
function _pillarOf(row, amount, sets) {
  if (amount > 0) return 'income';
  if (row.category && row.category === sets.investmentName) return 'investment';
  if (row.category && row.category === sets.savingsName) return 'savings';
  if (!row.category || !row.categoryVisible) return 'other';
  return BUCKET_TO_PILLAR[_bucketizeRow({ grp: row.group, cat: row.category }, sets.fixedSet, sets.guiltFreeSet)];
}

/**
 * Fração do custo de cada pilar num agendamento dividido; `undefined` sem split.
 * @param {ReturnType<typeof _costOf>} cost @param {Parameters<typeof _pillarOf>[2]} sets
 */
function _pillarShares({ amount, parts }, sets) {
  if (!parts || !(amount < 0)) return undefined;
  return parts.map(part => ({ pillar: _pillarOf(part, part.amount, sets), share: part.amount / amount }))
    .filter(part => part.pillar !== 'income');
}

/**
 * Estados exibidos, a partir da atribuição de pagamentos e das divergências.
 * @param {number[]} dateInts @param {number} nextDateInt
 * @param {{fromInt: number, toInt: number}} range
 * @param {ReturnType<typeof _deriveScheduleDivergence>} derived
 * @returns {Array<{dateInt: number, status: 'paid'|'pending'|'passed'|'skipped', divergence?: boolean}>}
 */
function _settledOccurrences(dateInts, nextDateInt, range, derived) {
  const dates = [...dateInts];
  const present = new Set(dates);
  const inferred = new Set(derived?.inferred);
  for (const date of derived?.covered.keys() ?? []) {
    if (date >= range.fromInt && date <= range.toInt && !present.has(date)) {
      dates.push(date);
      present.add(date);
    }
  }
  for (const date of inferred) {
    if (!present.has(date)) dates.push(date);
  }
  // O ajuste de fim de semana pode colocar várias ocorrências na mesma data.
  const remainingPaid = new Map(derived?.paidCounts);
  return dates.sort((a, b) => a - b).map(dateInt => {
    const state = derived?.covered.get(dateInt)?.status;
    const paid = remainingPaid.get(dateInt) ?? 0;
    if (paid > 0) {
      remainingPaid.set(dateInt, paid - 1);
      return { dateInt, status: 'paid' };
    }
    if (state === 'pulada') return { dateInt, status: 'skipped' };
    if (inferred.has(dateInt)) return { dateInt, status: 'pending', divergence: true };
    const passed = dateInt < nextDateInt || isManualResolution(derived?.records.get(dateInt));
    return { dateInt, status: passed ? 'passed' : 'pending' };
  });
}

/**
 * Próxima ocorrência pendente, com o estado da Agenda: atrasado e "hoje" pela
 * mesma regra da timeline (`_placePastDue`, prazo útil), dias de atraso contados
 * do prazo útil como em `fetchOverdueSchedules`.
 * @param {Array<{dateInt: number, status: string, divergence?: boolean}>} occurrences
 * @param {number} todayInt @param {Record<string, any>|null} rule
 * @returns {ReturnType<typeof _occurrenceState>|null}
 */
function _nextState(occurrences, todayInt, rule) {
  const next = occurrences.find(occurrence => occurrence.status === 'pending');
  if (!next) return null;
  return _occurrenceState(next, todayInt, rule);
}

/** Estado de uma ocorrência pela mesma regra útil da Agenda. `dueDate` é a data do
 * Actual (identidade das ações); `adjustedDate` só existe quando o feriado a muda.
 * @param {{dateInt: number, status: string, divergence?: boolean}} occurrence
 * @param {number} todayInt @param {Record<string, any>|null} rule
 * @returns {{date: string, dueDate: string, adjustedDate?: string,
 *   status: 'paid'|'overdue'|'today'|'upcoming'|'skipped', daysLate: number|null, divergence?: boolean}}
 */
function _occurrenceState(occurrence, todayInt, rule) {
  const dueDate = _iso(occurrence.dateInt);
  const businessDate = _iso(businessDueDate(occurrence.dateInt, rule));
  const due = { dueDate, ...(businessDate === dueDate ? {} : { adjustedDate: businessDate }) };
  const divergence = occurrence.divergence === true ? { divergence: true } : {};
  if (occurrence.status === 'paid') return { date: businessDate, ...due, status: 'paid', daysLate: null };
  if (occurrence.status === 'skipped') return { date: businessDate, ...due, status: 'skipped', daysLate: null };
  const placed = _placePastDue({ next_date: occurrence.dateInt, _date: JSON.stringify(rule) }, todayInt);
  if (placed.overdue) {
    const today = _iso(todayInt);
    return { date: today, ...due, status: 'overdue',
      daysLate: Math.max(0, dates.daysBetween(dates.nextBusinessDayOnOrAfter(businessDate), today)),
      ...divergence };
  }
  const status = placed.next_date === todayInt ? 'today' : 'upcoming';
  return { date: _iso(placed.next_date), ...due, status, daysLate: null, ...divergence };
}

/**
 * Pagamentos vinculados, do mais recente para o mais antigo, um por split.
 * @param {Array<{id: string, date: number, amount: number, isChild: boolean, parentId: string|null,
 *   unsettled?: boolean}>} linked
 * @returns {Array<{date: string, amount: number}>}
 */
function _payments(linked) {
  return _coverageTransactions(linked.filter(payment => !payment.unsettled))
    .sort((a, b) => b.date - a.date)
    .map(transaction => ({ date: _iso(transaction.date), amount: transaction.amount }));
}

/**
 * Aviso de valor desatualizado: os últimos pagamentos vinculados todos do mesmo
 * lado do valor agendado e a média deles a 5% ou mais dele. Só informa.
 * @param {number} amount centavos com sinal
 * @param {Array<{amount: number}>} payments do mais recente
 * @returns {{direction: 'up'|'down', average: number, ratio: number}|null}
 */
function staleAmount(amount, payments) {
  const scheduled = Math.abs(amount);
  const recent = payments.slice(0, STALE_RUN).map(payment => Math.abs(payment.amount));
  if (scheduled === 0 || recent.length < STALE_RUN) return null;
  const allUp = recent.every(value => value > scheduled);
  const allDown = recent.every(value => value < scheduled);
  if (!allUp && !allDown) return null;
  const average = Math.round(recent.reduce((sum, value) => sum + value, 0) / recent.length);
  const ratio = average / scheduled - 1;
  if (Math.abs(ratio) < STALE_RATIO) return null;
  return { direction: allUp ? 'up' : 'down', average, ratio };
}

/**
 * Nominais agrupadas pela data ajustada. Várias nominais podem cair na mesma data
 * (sáb, dom e seg viram segunda): cada data guarda a fila delas, em ordem, e a
 * n-ésima ocorrência daquela data leva a n-ésima nominal.
 * @param {number[]} nominals
 * @param {string} mode 'before' | 'after'
 * @returns {Map<number, number[]>}
 */
function _nominalsByAdjusted(nominals, mode) {
  /** @type {Map<number, number[]>} */
  const nominalsOf = new Map();
  for (const nominal of nominals) {
    const adjusted = _toDateInt(Math.floor(nominal / 10000), Math.floor((nominal % 10000) / 100), nominal % 100, true, mode);
    nominalsOf.set(adjusted, [...(nominalsOf.get(adjusted) ?? []), nominal]);
  }
  return nominalsOf;
}

/**
 * Nominais da regra sem `skipWeekend`: as da API quando há projeção; senão a
 * expansão local, sem filtro de início (a nominal que o fim de semana empurra
 * para dentro da janela pode cair antes dela).
 * @param {any} row
 * @param {Record<string, any>} rule
 * @param {{fromInt: number, toInt: number}} range
 * @param {Projection} [projected]
 * @returns {number[]}
 */
function _nominalDates(row, rule, range, projected) {
  if (projected?.nominals) return projected.nominals;
  const plainRow = { ...row, _date: JSON.stringify({ ...rule, skipWeekend: false }) };
  const fromInt = dates.abDateInt(dates.parseIso(dates.addDays(_iso(range.fromInt), -NOMINAL_MARGIN_DAYS)));
  return _scheduleDates(plainRow, fromInt, range.toInt);
}

/**
 * Uma próxima data: a do dia útil e, quando difere da nominal, de onde ela veio.
 * `holiday` marca a nominal em dia de semana que mudou por ser feriado.
 * @param {number} dateInt data do Actual @param {number|undefined} nominal
 * @param {Record<string, any>|null} rule
 * @returns {{date: string, nominal: string|null, holiday?: boolean}}
 */
function _dateEntry(dateInt, nominal, rule) {
  const shown = businessDueDate(dateInt, rule);
  if (!rule?.skipWeekend || !nominal || nominal === shown) return { date: _iso(shown), nominal: null };
  const day = dates.parseAbDate(nominal);
  const holiday = day.getDay() % 6 !== 0 && dates.isHoliday(day);
  return { date: _iso(shown), nominal: _iso(nominal), ...(holiday ? { holiday } : {}) };
}

/**
 * As próximas datas pendentes e se o fim de semana ou o feriado mudou cada uma
 * (comparada à mesma regra sem `skipWeekend`, par a par pela data).
 * @param {any} row
 * @param {Record<string, any>|null} rule
 * @param {Array<{dateInt: number, status: string, divergence?: boolean}>} occurrences
 * @param {{fromInt: number, toInt: number}} range
 * @param {Projection} [projected]
 * @returns {Array<{date: string, nominal: string|null, holiday?: boolean}>}
 */
function _nextDates(row, rule, occurrences, range, projected) {
  const pending = occurrences.filter(occurrence => occurrence.status === 'pending' && !occurrence.divergence)
    .slice(0, NEXT_DATES);
  if (!rule?.skipWeekend || pending.length === 0) {
    return pending.map(occurrence => _dateEntry(occurrence.dateInt, undefined, rule));
  }
  const nominalsOf = _nominalsByAdjusted(_nominalDates(row, rule, range, projected), rule.weekendSolveMode ?? 'after');
  /** @type {Map<number, number>} */
  const seen = new Map();
  /** @type {Array<{date: string, nominal: string|null, holiday?: boolean}>} */
  const result = [];
  for (const occurrence of occurrences) {
    const index = seen.get(occurrence.dateInt) ?? 0;
    seen.set(occurrence.dateInt, index + 1);
    if (occurrence.status !== 'pending' || occurrence.divergence) continue;
    result.push(_dateEntry(occurrence.dateInt, nominalsOf.get(occurrence.dateInt)?.[index], rule));
    if (result.length === NEXT_DATES) break;
  }
  return result;
}

/**
 * Janela da página: do 1º dia do mês em andamento ao último dia do 12º mês. A
 * expansão começa antes quando há ocorrência pendente mais antiga (atrasada).
 * @param {Date} now
 */
function _window(now) {
  const months = Array.from({ length: WINDOW_MONTHS }, (_, i) =>
    dates.monthKey(new Date(now.getFullYear(), now.getMonth() + i, 1)));
  return {
    months,
    startInt: dates.abDateInt(new Date(now.getFullYear(), now.getMonth(), 1)),
    endInt: dates.abDateInt(new Date(now.getFullYear(), now.getMonth() + WINDOW_MONTHS, 0)),
    monthEnd: dates.isoDate(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
    todayInt: dates.abDateInt(now),
  };
}

/** Janela de um agendamento: a da página, começando antes quando há atrasada.
 * @param {any} row @param {ReturnType<typeof _window>} win */
function _range(row, win) {
  return { fromInt: Math.min(row.next_date || win.startInt, win.startInt), toInt: win.endInt };
}

/** A janela com a folga do feriado: a data do Actual de quem o dia útil traz para
 * dentro dela fica até alguns dias fora. @param {{fromInt: number, toInt: number}} range */
function _expansionRange(range) {
  return { fromInt: _withHolidayMargin(range.fromInt, -1), toInt: _withHolidayMargin(range.toInt) };
}

/** Tira o que só a folga trouxe: fica quem tem a data do Actual ou a do dia útil
 * dentro da janela (a inferida entra sempre, mesmo anterior a ela).
 * @param {number} dateInt @param {Record<string, any>|null} rule
 * @param {{fromInt: number, toInt: number}} range */
function _inRange(dateInt, rule, range) {
  const shown = businessDueDate(dateInt, rule);
  return Math.max(dateInt, shown) >= range.fromInt && Math.min(dateInt, shown) <= range.toInt;
}

/**
 * Um agendamento ativo, pronto para a página.
 * @param {any} row
 * @param {{linked: Map<string, any[]>, sets: any, contributionNames: Set<string>, win: ReturnType<typeof _window>,
 *   projection: Map<string, Projection>, occurrenceDocument: Record<string, any>, namespace: string,
 *   observations: Array<{scheduleId: string, date: string|null, namespace: string,
 *     occurrences: import('./schedule-occurrences.js').OccurrenceObservation[]}>}} ctx
 */
function _item(row, ctx) {
  const rule = _parseRule(row._date);
  const amount = _parseScheduleAmount(row._amount);
  const projected = ctx.projection.get(row.id);
  const recurrence = _recurrence(rule, row.next_date, projected);
  const linked = ctx.linked.get(row.id) || [];
  const shownRange = _range(row, ctx.win);
  const range = _expansionRange(shownRange);
  const dateInts = projected?.dates ?? _scheduleDates(row, range.fromInt, range.toInt);
  const namespace = _scheduleNamespace(ctx.namespace, row);
  const derived = _deriveScheduleDivergence(row, rule, linked, ctx.occurrenceDocument, namespace,
    { ...range, dates: dateInts });
  if (derived?.observeNextDate) {
    ctx.observations.push({ scheduleId: row.id, date: derived.observeNextDate, namespace, occurrences: derived.evidence });
  }
  const occurrences = _settledOccurrences(dateInts, row.next_date, range, derived)
    .filter(occurrence => occurrence.divergence || _inRange(occurrence.dateInt, rule, shownRange));
  const payments = _payments(linked);
  const outsideReason = _outsideReason(row, ctx.contributionNames);
  const cost = _costOf(row, amount, ctx.contributionNames);
  const op = _amountOp(row._conditions);
  const divergences = (derived?.inferred || []).map(dateInt =>
    _occurrenceState({ dateInt, status: 'pending', divergence: true }, ctx.win.todayInt, rule));
  return {
    id: row.id,
    name: row.name || '',
    direction: amount > 0 ? 'in' : 'out',
    pillar: _pillarOf(row, amount, ctx.sets),
    pillarShares: _pillarShares(cost, ctx.sets),
    category: scheduleDisplayCategory(row, ctx.contributionNames),
    account: row.sourceAccount ? { id: row.sourceAccount, name: row.sourceName || '' } : null,
    recurrence,
    amount: Math.abs(amount),
    costAmount: Math.abs(cost.amount),
    approx: op === 'isapprox' || op === 'isbetween',
    perMonth: perMonth(cost.amount, recurrence),
    nextDate: row.next_date ? _iso(row.next_date) : null,
    inCost: outsideReason === null,
    outsideReason,
    endsThisMonth: recurrence.lastDate !== null && recurrence.lastDate <= ctx.win.monthEnd,
    next: _nextState(occurrences, ctx.win.todayInt, rule),
    divergences,
    occurrences,
    rule,
    detail: {
      nextDates: _nextDates(row, rule, occurrences, range, projected),
      payments: payments.slice(0, PAYMENTS_SHOWN),
      stale: staleAmount(amount, payments),
    },
  };
}

/**
 * Agendado de cada mês da janela: saídas no custo, pagas e pendentes, pelo valor
 * agendado que cruza o caixa. A passada sem FK não conta.
 * @param {any[]} items
 * @param {ReturnType<typeof _window>} win
 */
function _months(items, win) {
  /** @type {Map<string, {month: string, total: number, paid: number, pending: number,
   * occurrences: Array<{id: string, date: string, status: string, daysLate: number|null, divergence?: boolean}>}>} */
  const byMonth = new Map(win.months.map(month => [month, { month, total: 0, paid: 0, pending: 0, occurrences: [] }]));
  for (const item of items) {
    for (const occurrence of item.occurrences) {
      const state = _occurrenceState(occurrence, win.todayInt, item.rule);
      const date = state.adjustedDate ?? state.dueDate;
      const bucket = byMonth.get(date.slice(0, 7));
      if (!bucket || occurrence.status === 'passed') continue;
      bucket.occurrences.push({ id: item.id, date, status: state.status, daysLate: state.daysLate,
        ...(state.divergence ? { divergence: true } : {}) });
      // Pular não é desembolso: a ocorrência continua visível no mês, mas não
      // entra em total, pago nem pendente.
      if (occurrence.status === 'skipped') continue;
      if (item.direction !== 'out' || !item.inCost) continue;
      bucket.total += item.costAmount;
      bucket[occurrence.status] += item.costAmount;
    }
  }
  return [...byMonth.values()];
}

/**
 * Entra no custo mensal: no perímetro de caixa, repete-se e continua depois do
 * mês em andamento. O que termina no mês conta no agendado do mês, não no custo
 * do regime — senão um parcelamento que acaba em dias inflaria todo mês à frente.
 * @param {{inCost: boolean, perMonth: number|null, endsThisMonth: boolean}} item
 */
const countsMonthly = item => item.inCost && item.perMonth !== null && !item.endsThisMonth;

/**
 * Somas do custo mensal: total e por pilar.
 * @param {any[]} items
 */
function _totals(items) {
  const counted = items.filter(countsMonthly);
  const sum = (/** @type {any[]} */ list) => list.reduce((total, item) => total + item.perMonth, 0);
  const out = counted.filter(item => item.direction === 'out');
  const byPillar = {};
  for (const item of out) {
    let left = item.perMonth;
    const shares = item.pillarShares || [{ pillar: item.pillar, share: 1 }];
    shares.forEach(({ pillar, share }, index) => {
      // O último leva o resto do arredondamento: os pilares somam o custo mensal.
      const value = index === shares.length - 1 ? left : Math.round(item.perMonth * share);
      left -= value;
      byPillar[pillar] = byPillar[pillar] || { total: 0, count: 0 };
      byPillar[pillar].total += value;
      byPillar[pillar].count += 1;
    });
  }
  return { monthlyCost: sum(out), monthlyIncome: sum(counted.filter(item => item.direction === 'in')), byPillar };
}

/**
 * Concluído: o que o Actual marcou como encerrado. Sai do custo e da janela.
 * @param {any} row
 * @param {Map<string, any[]>} linked
 * @param {Set<string>} contributionNames
 */
function _completedItem(row, linked, contributionNames) {
  const payments = _payments(linked.get(row.id) || []);
  const rule = _parseRule(row._date);
  return {
    id: row.id,
    name: row.name || '',
    category: scheduleDisplayCategory(row, contributionNames),
    account: row.sourceAccount ? { id: row.sourceAccount, name: row.sourceName || '' } : null,
    recurrence: _recurrence(rule, row.next_date),
    amount: Math.abs(_parseScheduleAmount(row._amount)),
    lastPayment: payments[0]?.date ?? null,
  };
}

/**
 * @param {any} db @param {Date} now @param {any[]} rows
 * @param {Map<string, Projection>} projection
 */
function _buildSchedulesPage(db, now, rows, projection) {
  const win = _window(now);
  const linked = coverageBySchedule(_fetchLinkedTransactions(db, rows.map(row => row.id)));
  const vivos = resolveCategories(db, config.actualBudget);
  const sets = { ..._bucketSets(), investmentName: vivos.investmentName, savingsName: vivos.savingsName };
  const ctx = { linked, sets, contributionNames: _contributionNames(db), win, projection,
    namespace: _budgetNamespace(db), occurrenceDocument: scheduleOccurrencesStore.read(), observations: [] };
  const items = rows.filter(row => !row.completed).map(row => _item(row, ctx))
    .sort((a, b) => (a.next?.dueDate ?? '9999').localeCompare(b.next?.dueDate ?? '9999')
      || a.name.localeCompare(b.name, 'pt-BR'));
  try { scheduleOccurrencesStore.observeMany(ctx.observations); }
  catch { /* leitura não pode falhar por cache indisponível */ }
  return {
    asOf: dates.isoDate(now),
    ..._totals(items),
    months: _months(items, win),
    items: items.map(({ occurrences: _occurrences, rule: _rule, ...item }) => ({ ...item, countsMonthly: countsMonthly(item) })),
    completed: rows.filter(row => row.completed).map(row => _completedItem(row, linked, ctx.contributionNames)),
  };
}

/**
 * Payload síncrono da página, com cálculo local para as regras sem projeção da API.
 * @param {any} [db] @param {Date} [now] @param {Map<string, Projection>} [projection]
 */
function fetchSchedulesPage(db, now = new Date(), projection = new Map()) {
  const compute = (/** @type {any} */ _db) =>
    _buildSchedulesPage(_db, now, _fetchAllScheduleRows(_db, _fetchCategoryMap(_db), now), projection);
  return db ? compute(db) : withDb(compute);
}

/**
 * Pedidos de projeção à API: a regra de cada agendamento ativo e, com fim de
 * semana, a mesma regra sem o ajuste (as nominais, ±2 dias para pegar as que o
 * ajuste empurra para dentro da janela). A janela é a de expansão de `_item`.
 * @param {any[]} rows
 * @param {ReturnType<typeof _window>} win
 * @returns {import('./schedule-dates.js').DateRequest[]}
 */
function _projectionRequests(rows, win) {
  const requests = [];
  for (const row of rows) {
    const rule = _parseRule(row._date);
    const date = rule?.frequency ? rule : (/^\d{4}-\d{2}-\d{2}$/.test(row._date ?? '') ? row._date : null);
    if (!date) continue;
    const range = _expansionRange(_range(row, win));
    const start = _iso(range.fromInt);
    const end = _iso(range.toInt);
    requests.push({ key: row.id, date, options: { start, end } });
    if (rule?.frequency && rule.endMode && rule.endMode !== 'never') {
      const lastStart = typeof rule.start === 'string' ? rule.start : start;
      // A última ocorrência sai do próprio término da regra: data final ou a
      // N-ésima ocorrência (`count`). Nunca de uma expansão até 2100.
      const endInt = _recurrenceEndDateInt(rule);
      const count = Number(rule.endOccurrences);
      if (rule.endMode === 'after_n_occurrences' && Number.isInteger(count) && count > 0) {
        requests.push({ key: `${row.id}#end`, date: rule, options: { start: lastStart, count } });
      } else if (endInt !== null) {
        // A janela é a da data AJUSTADA: o sábado 31/10 que cai em 02/11 ainda é
        // a última ocorrência; cortar em 31/10 perderia a projeção e o término.
        const lastInt = _recurrenceLastDateInt(rule) ?? endInt;
        requests.push({ key: `${row.id}#end`, date: rule, options: { start: lastStart, end: _iso(lastInt) } });
      }
    }
    if (rule?.skipWeekend) {
      requests.push({ key: `${row.id}#nominal`, date: { ...rule, skipWeekend: false },
        options: { start: dates.addDays(start, -2), end: dates.addDays(end, 2) } });
    }
  }
  return requests;
}

/** @param {string[]} isoDates @returns {number[]} */
const _toInts = isoDates => isoDates.map(iso => Number(iso.replace(/-/g, '')));

/**
 * Projeta as datas dos agendamentos ativos com a API; o que ela não projetar fica fora.
 * @param {any[]} rows
 * @param {ReturnType<typeof _window>} win
 * @param {import('./schedule-dates.js').GetScheduleDates} [getDates]
 * @returns {Promise<Map<string, Projection>>}
 */
async function _projectOccurrences(rows, win, getDates) {
  const projected = await projectScheduleDates(_projectionRequests(rows, win), getDates);
  /** @type {Map<string, Projection>} */
  const projection = new Map();
  for (const row of rows) {
    const dateList = projected.get(row.id);
    if (!dateList) continue;
    const nominals = projected.get(`${row.id}#nominal`);
    const whole = projected.get(`${row.id}#end`);
    projection.set(row.id, { dates: _toInts(dateList), nominals: nominals ? _toInts(nominals) : null,
      lastDate: whole?.length ? _toInts(whole.slice(-1))[0] : undefined });
  }
  return projection;
}

/**
 * Payload da página com as datas da API do Actual (o mesmo que a UI mostra).
 * Qualquer agendamento sem projeção usa o cálculo local.
 * @returns {Promise<ReturnType<typeof _buildSchedulesPage>>}
 * @param {Date} [now]
 * @param {import('./schedule-dates.js').GetScheduleDates} [getDates] injetável em testes
 * @param {{projectionMs?: number, payloadMs?: number}} [timings] preenchido com o tempo de cada etapa
 */
async function fetchSchedulesPageProjected(now = new Date(), getDates, timings) {
  const rowsStart = performance.now();
  const rows = withDb(db => _fetchAllScheduleRows(db, _fetchCategoryMap(db), now));
  const rowsMs = performance.now() - rowsStart;
  const projectionStart = performance.now();
  const projection = await _projectOccurrences(rows.filter(row => !row.completed), _window(now), getDates);
  if (timings) timings.projectionMs = performance.now() - projectionStart;
  const payloadStart = performance.now();
  const page = withDb(db => _buildSchedulesPage(db, now, rows, projection));
  if (timings) timings.payloadMs = rowsMs + (performance.now() - payloadStart);
  return page;
}

module.exports = {
  fetchSchedulesPage, fetchSchedulesPageProjected, perMonth, staleAmount, STALE_RATIO, STALE_RUN,
  _nominalDates, _nominalsByAdjusted,
};
