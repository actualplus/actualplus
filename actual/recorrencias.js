'use strict';
// @ts-check
//
// Pagamentos recorrentes — o que sai todo mês, o que mudou de preço, o que
// começou e o que parou.
//
// Substitui `detectSubscriptions`, que agrupava por favorecido e aceitava dois
// meses quaisquer numa janela de três: compras ocasionais poderiam virar
// "assinatura". O desenho abaixo cobre três casos de integração:
//
// 1. O MESMO serviço chega com nomes que só diferem em pontuação
//    (`APPLE.COM.BILL`, `APPLE.COM.BILL.`, `APPLECOMBILL`). A chave é o nome
//    normalizado para `[a-z0-9]`.
// 2. Um favorecido pode cobrar MAIS DE UM valor no mesmo dia. Dentro da chave,
//    lançamentos se agrupam por faixa de valor
//    (±12% do anterior do grupo) — e a faixa acompanha reajuste gradual.
// 3. Conta de consumo varia por natureza (luz +56%, água −24%): série só conta
//    quando as três últimas cobranças estão a ±10% da mediana delas.
//
// Compra parcelada tem fim e já aparece em Parcelas: a parcela identificada pelo
// banco não entra na detecção.
//
// Uma série é mensal: ≥3 cobranças com 25–35 dias entre elas. Cobrança extra a
// menos de 25 dias da seguinte é PULADA (um avulso de valor parecido dias depois da
// mensalidade), mas se os extras passam
// de metade das cobranças da série, é compra frequente de valor parecido —
// café, corrida de app —, não mensalidade.

const crypto = require('node:crypto');
const dates = require('../lib/dates.js');
const { purchaseInstallmentOf } = require('../pluggy/payload.js');
const { withDb, SAFE_TXN, _brlAccountSql, _transferExclusionSql } = require('./db.js');

const WINDOW_DAYS = 400;          // 13 meses: um ano de série + a comparação do reajuste
const MIN_RUN = 3;
const GAP_MIN = 25;
const GAP_MAX = 35;
const SAME_BAND = 0.12;           // faixa de valor dentro do mesmo favorecido
const STABLE_BAND = 0.10;         // estabilidade das três últimas cobranças
const CHANGE_MIN = 0.03;          // abaixo disso é arredondamento, não reajuste
// Conta de consumo varia a data em até duas semanas e chega pelo bank sync
// depois do vencimento: em meados de setembro as contas de agosto de uma operadora
// (fim de julho e início de agosto) ainda eram as últimas. Intervalo máximo + 15 dias.
const ACTIVE_DAYS = GAP_MAX + 15;
const STOPPED_NEWS_DAYS = 120;    // parou há mais tempo que isso não é notícia
const NEW_DAYS = 90;

// Pix para pessoa física chega com o CPF/CNPJ no lugar do nome. Mesada e ajuda
// de família não são cobrança; o detector anterior já as tirava.
const DOCUMENT_NAME = /^\d{3}\.\d{3}\.\d{3}-\d{2}$|^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/;

/** @param {string} name */
function recurringKey(name) {
  // NFD separa a letra do acento; sem remover os diacríticos, `Água` virava
  // `gua` e podia juntar favorecidos distintos.
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** @param {number[]} values */
function _median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * @typedef {{id: string, date: string, amount: number, description: string,
 *   category: string|null, account: string, categoryId?: string|null, accountId?: string|null,
 *   payeeId?: string|null, scheduleId?: string|null, split?: number|boolean}} RecurringRow
 *   amount em centavos, positivo; `split`: parte de um lançamento dividido
 */

/** Grupos de valor dentro de uma chave, em ordem de data. @param {RecurringRow[]} rows */
function _bands(rows) {
  /** @type {RecurringRow[][]} */
  const bands = [];
  for (const row of rows) {
    const band = bands.find(group => {
      const last = group[group.length - 1].amount;
      return Math.abs(row.amount - last) <= last * SAME_BAND;
    });
    if (band) band.push(row); else bands.push([row]);
  }
  return bands;
}

/** A série mensal que termina na última cobrança do grupo, ou `null`.
 * @param {RecurringRow[]} band */
function _trailingRun(band) {
  const run = [band[band.length - 1]];
  let extras = 0;
  for (let i = band.length - 2; i >= 0; i--) {
    const gap = dates.daysBetween(band[i].date, run[0].date);
    if (gap > GAP_MAX) break;
    if (gap < GAP_MIN) { extras++; continue; }
    run.unshift(band[i]);
  }
  if (run.length < MIN_RUN || extras * 2 > run.length) return null;
  const lastThree = run.slice(-MIN_RUN).map(row => row.amount);
  const median = _median(lastThree);
  return lastThree.every(value => Math.abs(value - median) <= median * STABLE_BAND) ? run : null;
}

/** Reajuste: o patamar atual (≥2 cobranças iguais a ±1%) difere do anterior
 * em mais de 3%. @param {RecurringRow[]} run */
function _priceChange(run) {
  const to = run[run.length - 1].amount;
  let start = run.length - 1;
  while (start > 0 && Math.abs(run[start - 1].amount - to) <= to * 0.01) start--;
  if (start === 0 || run.length - start < 2) return null;
  const from = run[start - 1].amount;
  if (Math.abs(to - from) <= from * CHANGE_MIN) return null;
  return { from, to, since: run[start].date, ratio: (to - from) / from };
}

/** Lançamentos por nome normalizado, em ordem de data. @param {RecurringRow[]} rows */
function _byKey(rows) {
  /** @type {Map<string, RecurringRow[]>} */
  const byKey = new Map();
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    if (DOCUMENT_NAME.test(row.description.trim())) continue;
    const key = recurringKey(row.description);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    /** @type {RecurringRow[]} */ (byKey.get(key)).push(row);
  }
  return byKey;
}

/** Começo da cadeia mensal que chega à série, no histórico inteiro: de `first` para trás,
 * sempre a cobrança mais recente a 25–35 dias e na mesma faixa. Não depende do agrupamento de
 * cobranças antigas nem do corte da janela. @param {RecurringRow[]} keyHistory em ordem de data
 * @param {string} first  id do primeiro lançamento da série */
function _anchor(keyHistory, first) {
  let i = keyHistory.findIndex(row => row.id === first);
  if (i < 0) return first;
  let current = keyHistory[i];
  while (--i >= 0) {
    const earlier = keyHistory[i];
    const gap = dates.daysBetween(earlier.date, current.date);
    if (gap > GAP_MAX) break;
    if (gap >= GAP_MIN
      && Math.abs(current.amount - earlier.amount) <= earlier.amount * SAME_BAND) {
      current = earlier;
    }
  }
  return current.id;
}

/** @param {string[]} parts */
const _seriesId = parts =>
  `serie-${crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)}`;

/** @param {number[]} values */
const _spread = values =>
  ({ median: _median(values), min: Math.min(...values), max: Math.max(...values) });

/** O que a série prova sobre si: lançamentos, IDs e faixas. Conta, categoria ou favorecido que
 * variam saem como `null` no singular e listados em `varies`. @param {RecurringRow[]} run */
function _evidence(run) {
  const distinct = field => [...new Set(run.map(row => row[field] ?? null))];
  const [accountIds, categoryIds, payeeIds] = ['accountId', 'categoryId', 'payeeId'].map(distinct);
  const only = values => (values.length === 1 ? values[0] : null);
  const varies = [['conta', accountIds], ['categoria', categoryIds], ['favorecido', payeeIds]]
    .filter(([, values]) => values.length > 1).map(([name]) => name);
  return {
    accountId: only(accountIds), categoryId: only(categoryIds), payeeId: only(payeeIds),
    accountIds, categoryIds, payeeIds, varies,
    charges: run.map(({ id, date, amount, scheduleId, split }) =>
      ({ id, date, amount, scheduleId: scheduleId || null, split: Boolean(split) })),
    amounts: _spread(run.map(row => row.amount)),
    intervals: _spread(run.slice(1).map((row, i) => dates.daysBetween(run[i].date, row.date))),
  };
}

/** As chaves que as telas e o Pergunte leem.
 * @param {string} key @param {RecurringRow[]} run @param {RecurringRow[]} keyRows
 * @param {string} asOf */
function _series(key, run, keyRows, asOf) {
  const last = run[run.length - 1];
  return {
    key, description: last.description, category: last.category, account: last.account,
    amount: last.amount, since: run[0].date, lastDate: last.date, occurrences: run.length,
    isNew: dates.daysBetween(run[0].date, asOf) <= NEW_DAYS
      && !keyRows.some(row => row.date < run[0].date),
    change: _priceChange(run),
  };
}

/** Identidade de cada série; se duas chegam ao mesmo começo no histórico, o primeiro
 * lançamento de cada uma desempata.
 * @template {ReturnType<typeof _series> & ReturnType<typeof _evidence>} T
 * @param {T[]} list @param {Map<string, RecurringRow[]>} history */
function _identify(list, history) {
  const anchors = list.map(item => _anchor(history.get(item.key) ?? [], item.charges[0].id));
  return list.map((item, i) => {
    const tied = anchors.some((anchor, j) => j !== i && list[j].key === item.key
      && anchor === anchors[i]);
    return { seriesId: _seriesId([item.key, anchors[i], ...(tied ? [item.charges[0].id] : [])]),
      ...item };
  });
}

/** Cada série detectada, montada por `describe`: a detecção é uma só, para telas e evidência.
 * @template T
 * @param {RecurringRow[]} rows @param {string} asOf
 * @param {(series: ReturnType<typeof _series>, run: RecurringRow[]) => T} describe */
function _detect(rows, asOf, describe) {
  const found = [];
  for (const [key, keyRows] of _byKey(rows)) {
    for (const band of _bands(keyRows)) {
      const run = _trailingRun(band);
      if (run) found.push(describe(_series(key, run, keyRows, asOf), run));
    }
  }
  return found;
}

/** Separa ativas e paradas, ordena e soma o mês.
 * @template {{amount: number, description: string, lastDate: string}} T
 * @param {T[]} list @param {string} asOf */
function _classify(list, asOf) {
  const active = [];
  const stopped = [];
  for (const series of list) {
    const idle = dates.daysBetween(series.lastDate, asOf);
    if (idle <= ACTIVE_DAYS) active.push(series);
    else if (idle <= STOPPED_NEWS_DAYS) stopped.push(series);
  }
  active.sort((a, b) => b.amount - a.amount || a.description.localeCompare(b.description));
  stopped.sort((a, b) => b.lastDate.localeCompare(a.lastDate));
  return {
    monthlyTotal: active.reduce((sum, series) => sum + series.amount, 0),
    active, stopped,
  };
}

/**
 * Núcleo puro das telas: recebe os lançamentos da janela e devolve as séries.
 * @param {RecurringRow[]} rows  saídas, já no perímetro
 * @param {string} asOf  YYYY-MM-DD
 */
function detectRecurring(rows, asOf) {
  return _classify(_detect(rows, asOf, series => series), asOf);
}

/**
 * As mesmas séries, com identidade e evidência.
 * @param {RecurringRow[]} rows  saídas, já no perímetro
 * @param {string} asOf  YYYY-MM-DD
 * @param {RecurringRow[]} [history]  o mesmo perímetro sem o corte da janela, só para a identidade
 */
function detectRecurringEvidence(rows, asOf, history = rows) {
  const found = _detect(rows, asOf, (series, run) => ({ ...series, ..._evidence(run) }));
  return _classify(_identify(found, _byKey(history)), asOf);
}

/** Colunas e junções dos IDs; o que o banco não tem sai `null`.
 * @param {import('better-sqlite3').Database} db */
function _idSql(db) {
  const columns = table =>
    new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
  const txn = columns('transactions');
  const payees = columns('payee_mapping').size > 0;
  const categories = columns('category_mapping').size > 0;
  const parent = txn.has('parent_id') && txn.has('schedule');
  return {
    fields: [
      'a.id AS accountId',
      categories ? 'COALESCE(cm.transferId, t.category) AS categoryId'
        : 't.category AS categoryId',
      payees ? 'COALESCE(pm.targetId, t.description) AS payeeId' : 't.description AS payeeId',
      txn.has('schedule') ? `COALESCE(NULLIF(t.schedule, ''),
        ${parent ? "NULLIF(pai.schedule, '')" : 'NULL'}) AS scheduleId` : 'NULL AS scheduleId',
      txn.has('isChild') ? 'COALESCE(t.isChild, 0) AS split' : '0 AS split',
    ].map(field => ` ${field},`).join(''),
    joins: [
      categories ? 'LEFT JOIN category_mapping cm ON cm.id = t.category' : '',
      payees ? 'LEFT JOIN payee_mapping pm ON pm.id = t.description' : '',
      parent ? 'LEFT JOIN transactions pai ON pai.id = t.parent_id AND pai.tombstone = 0' : '',
    ].join(' '),
  };
}

/** O payload do banco de cada linha; na parte de um dividido, o do pai.
 * @param {import('better-sqlite3').Database} db */
function _payloadSql(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(transactions)').all().map(c => c.name));
  if (!columns.has('raw_synced_data')) return { field: 'NULL', join: '' };
  if (!columns.has('parent_id')) return { field: 't.raw_synced_data', join: '' };
  return {
    field: "COALESCE(NULLIF(t.raw_synced_data, ''), origem.raw_synced_data)",
    join: 'LEFT JOIN transactions origem ON origem.id = t.parent_id AND origem.tombstone = 0',
  };
}

/** Saídas no perímetro do detector, sem parcelas de compra, entre as datas inteiras.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number}} range @param {{fields: string, joins: string}} [extra] */
function _readOutflows(db, { from, to }, extra = { fields: '', joins: '' }) {
  const payload = _payloadSql(db);
  return db.prepare(`
    SELECT t.id, t.date, -t.amount AS amount, a.name AS account, c.name AS category,${extra.fields}
      ${payload.field} AS payload,
      COALESCE(NULLIF(TRIM(p.name), ''), NULLIF(TRIM(t.imported_description), ''), '') AS description
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN categories c ON c.id = t.category
    LEFT JOIN category_groups g ON g.id = c.cat_group
    LEFT JOIN payees p ON p.id = t.description
    ${extra.joins}
    ${payload.join}
    WHERE ${SAFE_TXN} AND ${_brlAccountSql()}
      AND a.tombstone = 0 AND a.offbudget = 0
      AND t.amount < 0 AND t.date >= ? AND t.date <= ?
      AND (p.transfer_acct IS NULL OR p.transfer_acct = '')
      AND (g.id IS NULL OR (g.is_income = 0 AND ${_transferExclusionSql('g')}))
  `).all(from, to)
    .filter(row => !purchaseInstallmentOf(row.payload))
    .map(({ payload: _payload, ...row }) => ({ ...row, date: dates.isoDate(dates.parseAbDate(row.date)) }));
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {Date} [now]
 */
function readRecurring(db, now = new Date()) {
  const window = dates.rollingWindow(now, WINDOW_DAYS);
  const rows = _readOutflows(db, { from: window.startInt, to: window.endInt });
  return {
    asOf: window.asOf, windowStart: window.start, nextRefreshAt: window.nextRefreshAt,
    ...detectRecurring(rows, window.asOf),
  };
}

/** Leitura à parte, só da evidência: traz os IDs e o histórico anterior à janela.
 * @param {import('better-sqlite3').Database} db
 * @param {Date} [now]
 */
function readRecurringEvidence(db, now = new Date()) {
  const window = dates.rollingWindow(now, WINDOW_DAYS);
  const history = _readOutflows(db, { from: 0, to: window.endInt }, _idSql(db));
  const rows = history.filter(row => row.date >= window.start);
  return {
    asOf: window.asOf, windowStart: window.start, nextRefreshAt: window.nextRefreshAt,
    ...detectRecurringEvidence(rows, window.asOf, history),
  };
}

/** @returns {ReturnType<typeof readRecurring>} */
function fetchRecurring(now = new Date()) {
  return withDb(db => readRecurring(db, now));
}

function fetchRecurringEvidence(now = new Date()) {
  return withDb(db => readRecurringEvidence(db, now));
}

const RECURRING_RULES = Object.freeze({ windowDays: WINDOW_DAYS, minCharges: MIN_RUN,
  gapMinDays: GAP_MIN, gapMaxDays: GAP_MAX, sameBand: SAME_BAND, changeMin: CHANGE_MIN });

module.exports = {
  CHANGE_MIN, RECURRING_RULES, fetchRecurring, readRecurring, detectRecurring, recurringKey, _median,
  fetchRecurringEvidence, readRecurringEvidence, detectRecurringEvidence,
};
