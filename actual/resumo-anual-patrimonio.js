'use strict';
// @ts-check

const { addDays, addMonths, daysInMonth, isoDateBRT, parseIso } = require('../lib/dates.js');
const { isUSDAccount } = require('../lib/utils.js');
const { usdToBRL } = require('../lib/format-shared.js');
const { netWorthEntrants } = require('../lib/patrimonio-entradas.js');
const { accountClass, accountType } = require('./account-type.js');
const { readLedgerAccountBalances } = require('./account-balances.js');
const { withDb } = require('./db.js');
const { aberturaSql } = require('./classificacao.js');
const { dailyBalances } = require('./credito-curto-prazo.js');
const { resolveFinancialProfiles } = require('./financial-profile.js');

const monthCutoff = month => Number(addMonths(`${month}-01`, 1).replaceAll('-', ''));

function readWealthAccounts(db, planConfig) {
  return db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0').all()
    .map(account => ({ ...account, type: accountType(account.name, account.id, planConfig) }));
}

/** @param {import('better-sqlite3').Database} db @param {number} cutoff */
function ledgerOrigins(db, cutoff) {
  const starting = aberturaSql(db);
  const rows = db.prepare(`
    SELECT a.id, SUM(CASE WHEN ${starting} THEN t.amount ELSE 0 END) AS startingBalance,
           MIN(CASE WHEN NOT (${starting}) THEN t.date END) AS firstMovement
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    WHERE a.tombstone = 0 AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND t.date < ?
    GROUP BY a.id
  `).all(cutoff);
  return new Map(rows.map(row => [row.id, row]));
}

/** Transferências por par de contas. A parcela de um lançamento dividido traz o próprio vínculo.
 * @param {import('better-sqlite3').Database} db @param {number} from @param {number} to exclusivo */
function ledgerTransfers(db, from, to) {
  return db.prepare(`
    SELECT t.acct AS id, peer.acct AS peerId, SUM(t.amount) AS amount
    FROM transactions t
    JOIN transactions peer ON peer.id = t.transferred_id AND peer.tombstone = 0
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0) AND t.date >= ? AND t.date < ?
    GROUP BY t.acct, peer.acct
  `).all(from, to);
}

/** Contas do razão em reais, com a classe e a base da comparação. O saldo é `null` sem cotação. */
function wealthAccounts(ledger, opening, origins, types, ptax) {
  return ledger.map(({ id, name, balance }) => {
    const type = types.get(id);
    const foreign = isUSDAccount(name);
    // O cadastro de um ativo depois da abertura não é ganho; dívida nova parte de zero.
    const { startingBalance } = origins.get(id);
    const registered = accountClass(type, startingBalance) === 'asset' ? startingBalance : 0;
    const base = opening.get(id) ?? (foreign ? 0 : registered);
    return { id, name, base, balance, foreign,
      brl: foreign ? usdToBRL(balance, ptax) : balance, classification: accountClass(type, balance || base) };
  });
}

function wealthClasses(rows, compared) {
  const byClass = new Map();
  for (const { classification, foreign, base, brl } of rows) {
    if (brl == null) continue;
    const bucket = byClass.get(classification) ?? { classification, closing: 0, change: null,
      comparableAccounts: 0, comparableOpening: null, comparableClosing: null };
    bucket.closing += brl;
    byClass.set(classification, bucket);
    if (!compared || foreign) continue;
    bucket.comparableAccounts++;
    bucket.comparableOpening += base;
    bucket.comparableClosing += brl;
    bucket.change = bucket.comparableClosing - bucket.comparableOpening;
  }
  return [...byClass.values()];
}

/** `fallbackPtax` só vale quando o mês do corte não tem cotação gravada no histórico. */
function wealthAtCut(db, history, year, end,
  /** @type {{accounts: any[], fallbackPtax?: number|null}} */ { accounts, fallbackPtax = null }) {
  const priorMonth = `${year - 1}-12`;
  const january = `${year}-01`;
  const lastMonth = end.slice(0, 7);
  const closed = Number(end.slice(8)) === daysInMonth(lastMonth);
  // A chave do mês em andamento pode ter sido sobrescrita depois do corte.
  const expectedMonth = closed ? lastMonth : addMonths(`${lastMonth}-01`, -1).slice(0, 7);
  const month = expectedMonth.startsWith(`${year}-`) ? expectedMonth : null;
  const readLedger = key => readLedgerAccountBalances(db, monthCutoff(key), undefined, true)
    .flatMap(({ id, name, balance }) => balance == null ? [] : [{ id, name, balance }]);
  const ledger = month ? readLedger(month) : [];
  const origins = month ? ledgerOrigins(db, monthCutoff(month)) : new Map();
  const priorCutoff = monthCutoff(priorMonth);
  // Saldos iniciais no razão, sozinhos, ainda não formam a abertura de dezembro.
  const useDecember = [...origins.values()]
    .some(row => row.firstMovement != null && row.firstMovement < priorCutoff);
  const openingCandidate = useDecember ? priorMonth : january < expectedMonth ? january : null;
  const opening = new Map(openingCandidate ? readLedger(openingCandidate).map(row => [row.id, row.balance]) : []);
  const openingMonth = opening.size ? openingCandidate : null;
  const openingCutoff = openingMonth ? monthCutoff(openingMonth) : null;
  const rows = wealthAccounts(ledger, opening, origins,
    new Map(accounts.map(account => [account.id, account.type])),
    history?.[month ?? '']?.usd?.ptax ?? fallbackPtax);
  const excluded = new Set(rows.filter(row => row.foreign).map(row => row.id));
  const transfers = month && openingCutoff ? ledgerTransfers(db, openingCutoff, monthCutoff(month)) : [];
  const moved = new Set(transfers.flatMap(({ id, peerId }) => [id, peerId]));
  const inBRL = rows.flatMap(row => row.brl == null ? [] : [row.brl]);
  const total = sign => inBRL.length ? inBRL.reduce((all, brl) => all + Math.max(0, sign * brl), 0) : null;
  const [assets, debt] = [total(1), total(-1)];
  const closing = assets == null || debt == null ? null : assets - debt;
  const classes = wealthClasses(rows, openingMonth != null);
  const compared = classes.some(row => row.change != null);
  const transfersToExcluded = !compared ? null : transfers.reduce((sent, { id, peerId, amount }) =>
    !excluded.has(id) && excluded.has(peerId) ? sent - amount : sent, 0);
  const change = compared ? classes.reduce((sum, row) => sum + row.change, transfersToExcluded) : null;
  const listed = rows.filter(row => row.foreign && (row.base || row.balance || moved.has(row.id)));
  const summary = { openingMonth, closingMonth: month, closing, assets, debt,
    closingReason: closing != null ? null : month == null ? 'month_in_progress' : 'no_closing_history',
    change, transfersToExcluded, reason: change != null ? null : closing == null ? 'no_closing_history'
      : openingMonth == null ? 'no_prior_history' : 'no_comparable_accounts',
    classes, entrants: netWorthEntrants(history, january, month ?? ''),
    excludedAccounts: listed.length || openingMonth ? listed.map(row => row.name) : null,
    unquotedAccounts: rows.filter(row => row.brl == null && row.balance).map(row => row.name) };
  return { summary, rows };
}

function annualWealth(db, history, year, end, accounts) {
  return wealthAtCut(db, history, year, end, { accounts }).summary;
}

const monthEnd = month => `${month}-${daysInMonth(month)}`;

/** Diferença dos acumulados do mesmo ano, em centavos. Com conta em dólar sem cotação, `current`
 * é `null` e `unquoted` é `true`: o total parcial não é patrimônio.
 * @param {any} db @param {any} history @param {string} reportMonth @param {any[]} accounts
 * @param {number|null} [fallbackPtax] */
function readMonthlyWealth(db, history, reportMonth, accounts, fallbackPtax = null) {
  const prevMonth = addMonths(`${reportMonth}-01`, -1).slice(0, 7);
  const year = Number(reportMonth.slice(0, 4));
  const current = wealthAtCut(db, history, year, monthEnd(reportMonth), { accounts, fallbackPtax });
  const previous = wealthAtCut(db, history, Number(prevMonth.slice(0, 4)), monthEnd(prevMonth),
    { accounts });
  // Na abertura da comparação anual (dezembro ou janeiro), o acumulado começa em zero.
  const before = current.summary.openingMonth === prevMonth ? 0 : previous.summary.change;
  const delta = current.summary.change == null || before == null ? null : current.summary.change - before;
  const previousIds = new Set(previous.rows.map(row => row.id));
  const entrants = previousIds.size > 0 && current.rows.some(row => !previousIds.has(row.id));
  const base = previous.summary.closing;
  const comparable = !entrants && !current.summary.excludedAccounts?.length && !previous.summary.excludedAccounts?.length;
  const pct = comparable && delta != null && base != null && Math.abs(base) >= 10000
    ? Math.round(Math.abs(delta) / Math.abs(base) * 100) : null;
  const unquoted = current.summary.unquotedAccounts.length > 0;
  return { current: unquoted ? null : current.summary.closing, unquoted, delta, pct, prevMonth,
    entrants };
}

/** @param {string} reportMonth @param {number|null} [fallbackPtax] */
function buildClosedNetWorthSnapshot(history, reportMonth, fallbackPtax = null) {
  const planConfig = require('../config/config.js').actualBudget;
  return withDb(db => db.transaction(() =>
    readMonthlyWealth(db, history, reportMonth, readWealthAccounts(db, planConfig), fallbackPtax))());
}

const LIMIT_GRACE_DAYS = 31;

/** O perfil guarda só o limite mais recente: coletado muito depois do corte, ele não descreve o período.
 * O limite digitado na configuração não tem data e vale como lido no dia da consulta. */
function isPeriodLimit(profile, end, asOf) {
  const manual = profile.creditCard ? profile.creditCard.limitSource === 'manual'
    : ['manual-override', 'legacy-fallback'].includes(profile.overdraft.origin);
  const readOn = manual ? asOf : isoDateBRT(new Date(Date.parse(profile.sourceUpdatedAt)));
  return readOn <= addDays(end, LIMIT_GRACE_DAYS);
}

/** @param {any} input */
function annualCredit({ db, accounts, from, end, asOf, profiles, planConfig }) {
  if (!from) return { overdraftDays: null, overdraftReason: 'no_history',
    used: null, limit: null, reason: 'no_history', reserveBalance: null };
  const configured = new Map((planConfig.contas ?? []).map(account => [account.id, account]));
  const candidates = accounts.filter(account => !isUSDAccount(account.name)
    && (account.type === 'creditCard' || account.type === 'savings' || configured.has(account.id)));
  const ledger = new Map(candidates.map(account => [account.id, dailyBalances(db, account.id, from, end)]));
  // O perfil informa o limite contratado. O uso no corte vem do razão diário.
  const resolved = resolveFinancialProfiles({
    document: profiles, now: parseIso(end),
    configuredAccounts: candidates.map(account => configured.get(account.id)
      ?? { id: account.id, papel: account.type === 'creditCard' ? 'cartao' : undefined }),
    ledgerBalances: new Map(),
  });
  const negativeDays = new Set();
  let overdraftCount = 0;
  let overdraftComplete = true;
  let limit = 0;
  let used = 0;
  let complete = true;
  let inPeriod = true;
  let reserveBalance = null;
  for (const account of candidates) {
    const profile = resolved.get(account.id);
    if (profile?.currency && profile.currency !== 'BRL') continue;
    const row = ledger.get(account.id);
    const ending = row.observed ? row.days.at(-1).saldo : null;
    if (account.type === 'savings' && ending != null) reserveBalance = (reserveBalance ?? 0) + ending;
    const overdraft = profile?.overdraft;
    if (overdraft) {
      overdraftCount++;
      overdraftComplete &&= row.observed;
      row.days.filter(day => day.saldo < 0).forEach(day => negativeDays.add(day.data));
    }
    const line = profile?.creditCard;
    const ceiling = line ? line.totalLimit : overdraft?.contracted;
    if (ceiling == null) continue;
    inPeriod &&= isPeriodLimit(profile, end, asOf);
    if (line?.flexible || ceiling <= 0) continue;
    limit += ceiling;
    const amount = ending == null ? null : Math.max(0, -ending);
    complete &&= amount != null;
    used += amount ?? 0;
  }
  return { overdraftDays: overdraftCount && overdraftComplete ? negativeDays.size : null,
    overdraftReason: !overdraftCount ? 'no_credit_limit' : overdraftComplete ? null : 'no_daily_balance',
    used: inPeriod && limit && complete ? used : null, limit: inPeriod && limit ? limit : null,
    reason: !inPeriod ? 'no_period_limit' : !limit ? 'no_credit_limit' : complete ? null : 'no_daily_balance',
    reserveBalance };
}

module.exports = { annualWealth, annualCredit, readWealthAccounts, readMonthlyWealth, buildClosedNetWorthSnapshot };
