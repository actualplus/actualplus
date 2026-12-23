'use strict';
// @ts-check
// Peças do saldo por conta e do fluxo de caixa diário: janelas de data em UTC, períodos
// (dia/semana/mês) e a leitura dos saldos vivos e das ocorrências de agendamento. As
// ferramentas publicadas ficam em `ferramentas/modulos/`; este arquivo não publica nada.

const C = require('./ferramentas/comum.js');
const { accountCurrency } = require('../lib/utils.js');
const { addMonths } = require('../lib/dates.js');
const { accountsForIds } = require('./ferramentas/catalogos.js');

const HISTORY_MONTHS = 24;
const SERIES_MONTHS = 12;
const FLOW_DAYS_MAX = 90;
const FLOW_DAYS_DEFAULT = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Data ISO que existe no calendário (o esquema só confere o formato). @param {string} value */
function isRealDate(value) {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** @param {string} iso @returns {Date} */
const parse = iso => new Date(`${iso}T00:00:00Z`);

/** @param {Date} date @returns {string} */
const format = date => date.toISOString().slice(0, 10);

/** @param {string} iso @param {number} days @returns {string} */
const addDays = (iso, days) => format(new Date(parse(iso).getTime() + days * DAY_MS));

/** @param {string} iso */
const monthStart = iso => `${iso.slice(0, 7)}-01`;

/** @param {string} iso */
function monthEnd(iso) {
  const [year, month] = iso.split('-').map(Number);
  return format(new Date(Date.UTC(year, month, 0)));
}

/** Segunda-feira da semana ISO da data. @param {string} iso */
function weekStart(iso) {
  const dow = parse(iso).getUTCDay();
  return addDays(iso, -((dow + 6) % 7));
}

/** @param {string} iso */
const dayOfMonth = iso => Number(iso.slice(8, 10));

/** @param {any} args */
function granularityOf(args) {
  const value = args.granularidade ?? 'dia';
  if (!['dia', 'semana', 'mes'].includes(value)) throw C.toolError('invalid_arguments: granularidade deve ser dia|semana|mes');
  return value;
}

/**
 * Períodos fechados entre `from` e `to` (inclusive). Semana começa na segunda-feira e
 * mês é o mês do calendário; o primeiro e o último período são recortados pelas pontas.
 * @param {string} from @param {string} to @param {'dia'|'semana'|'mes'} granularidade
 * @returns {{period: string, start: string, end: string}[]}
 */
function periods(from, to, granularidade) {
  if (granularidade === 'mes') {
    const result = [];
    let cursor = monthStart(from);
    while (cursor <= to) {
      const end = monthEnd(cursor);
      result.push({ period: cursor.slice(0, 7), start: cursor < from ? from : cursor, end: end > to ? to : end });
      cursor = addMonths(cursor, 1);
      cursor = monthStart(cursor);
    }
    return result;
  }
  if (granularidade === 'semana') {
    const result = [];
    let cursor = weekStart(from);
    while (cursor <= to) {
      const sunday = addDays(cursor, 6);
      result.push({ period: cursor, start: cursor < from ? from : cursor, end: sunday > to ? to : sunday });
      cursor = addDays(cursor, 7);
    }
    return result;
  }
  const result = [];
  for (let cursor = from; cursor <= to; cursor = addDays(cursor, 1)) {
    result.push({ period: cursor, start: cursor, end: cursor });
  }
  return result;
}

const invalid = message => C.toolError(`invalid_arguments: ${message}`);

/** Período de `historico_saldo`: `data` sozinho, ou `from`/`to` de série. @param {any} args @param {string} today */
function historyRange(args, today) {
  const hasData = args.data !== undefined;
  const hasRange = args.from !== undefined || args.to !== undefined;
  if (hasData && hasRange) throw invalid('use data ou from/to, não os dois');
  const earliest = addMonths(today, -HISTORY_MONTHS);
  const check = value => {
    if (!isRealDate(value)) throw invalid('data/from/to devem ser datas reais YYYY-MM-DD');
    if (value < earliest) throw invalid(`data/from não pode ser anterior a ${earliest} (últimos ${HISTORY_MONTHS} meses)`);
    if (value > today) throw invalid('data/to não pode estar no futuro');
  };
  if (hasData || !hasRange) {
    const data = args.data ?? today;
    check(data);
    return { mode: /** @type {'data'} */ ('data'), from: data, to: data, granularidade: /** @type {'dia'} */ ('dia') };
  }
  const to = args.to ?? today;
  const from = args.from ?? addDays(to, -FLOW_DAYS_DEFAULT);
  check(from);
  check(to);
  if (to < from) throw invalid('to não pode ser anterior a from');
  if (addMonths(from, SERIES_MONTHS) < to) throw invalid(`a série passa de ${SERIES_MONTHS} meses; use from/to mais próximos`);
  return { mode: /** @type {'serie'} */ ('serie'), from, to, granularidade: granularityOf(args) };
}

/** Contas abertas, ou as pedidas em `accountIds` (encerradas também valem). @param {any} sources @param {any} args */
async function selectedAccounts(sources, args) {
  const ids = args.accountIds;
  let open;
  let catalog;
  try {
    open = await sources.accounts();
    catalog = await accountsForIds(sources, open, ids);
  } catch (error) {
    C.keepFailureCode(error);
    throw C.toolError('catalog_unavailable: catálogo de contas indisponível');
  }
  const byId = new Map(catalog.map(account => [account.id, account]));
  const openIds = new Set(open.map(account => account.id));
  const mark = account => ({ ...account, closed: !openIds.has(account.id) });
  if (ids !== undefined) {
    if (!Array.isArray(ids) || ids.length === 0) throw invalid('accountIds deve ter ao menos 1 conta');
    for (const id of ids) if (!byId.has(id)) throw invalid(`conta desconhecida: ${C.sanitize(id).slice(0, 40)}`);
    // ID repetido não vira conta repetida: a série teria linhas duplicadas e os
    // totais em BRL somariam a mesma conta mais de uma vez.
    return [...new Set(ids)].map(id => mark(byId.get(id)));
  }
  return catalog.map(mark);
}

/** Saldos vivos por conta; leitura que falha devolve null (indisponível), nunca zero. @param {any} sources */
async function liveBalances(sources) {
  try { return new Map((await sources.accountBalances()).map(row => [row.id, row])); } catch { return null; }
}

/**
 * Lançamentos dos meses necessários, uma leitura por mês (a mesma fonte do Pergunte).
 * @param {any} sources @param {string} from @param {string} today
 */
async function monthTransactions(sources, from, today) {
  const months = [];
  let month = from.slice(0, 7);
  while (month <= today.slice(0, 7)) {
    months.push(month);
    month = addMonths(`${month}-01`, 1).slice(0, 7);
  }
  try {
    const pages = await Promise.all(months.map(item => sources.transactions(item)));
    return pages.flat();
  } catch (error) {
    C.keepFailureCode(error);
    throw C.toolError('indisponivel: não foi possível ler os lançamentos para o histórico de saldo');
  }
}

/** Ocorrências da mesma fonte de `agendamentos`. @param {any} sources @param {string} to */
async function scheduleOccurrences(sources, to) {
  try { return await sources.scheduleOccurrences(to); } catch (error) {
    C.keepFailureCode(error);
    throw C.toolError('indisponivel: não foi possível ler os agendamentos do fluxo de caixa');
  }
}

/** Próximo salário conhecido na agenda, ou null. @param {any} sources */
async function nextSalary(sources) {
  if (typeof sources.nextSalary !== 'function') return null;
  try {
    const salary = await sources.nextSalary();
    return salary && typeof salary.date === 'string' && isRealDate(salary.date) ? salary : null;
  } catch { return null; }
}

/** Horizonte do fluxo diário: `to` explícito ou o dia do próximo salário (30 dias sem salário), no máximo 90. @param {any} args @param {string} today @param {any} salary */
function flowRange(args, today, salary) {
  const salaryDate = salary && salary.date >= today ? salary.date : null;
  const fallback = addDays(today, FLOW_DAYS_DEFAULT);
  const limit = addDays(today, FLOW_DAYS_MAX);
  const suggested = salaryDate && salaryDate < limit ? salaryDate : (salaryDate ? limit : fallback);
  const to = args.to ?? suggested;
  if (!isRealDate(to)) throw invalid('to deve ser uma data real YYYY-MM-DD');
  if (to < today) throw invalid('to não pode ser anterior a hoje');
  if (to > limit) throw invalid(`to passa de ${FLOW_DAYS_MAX} dias; use uma data até ${limit}`);
  return { from: today, to, salaryDate };
}

module.exports = {
  HISTORY_MONTHS, SERIES_MONTHS, FLOW_DAYS_MAX, FLOW_DAYS_DEFAULT,
  isRealDate, addDays, addMonths, monthStart, monthEnd, weekStart, dayOfMonth,
  periods, historyRange, selectedAccounts, liveBalances, monthTransactions,
  scheduleOccurrences, nextSalary, flowRange, accountCurrency,
};
