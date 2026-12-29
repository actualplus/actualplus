'use strict';

const assert = require('node:assert/strict');
const { addDays } = require('../lib/dates.js');
const { accountCurrency } = require('../lib/format-shared.js');

function checkCashDays(payload, db, month, through) {
  const ledger = db.prepare(`
    SELECT t.date AS day, a.name AS account, SUM(t.amount) AS amount
    FROM transactions t JOIN accounts a ON a.id = t.acct
    WHERE t.date BETWEEN ? AND ? AND t.tombstone = 0 AND COALESCE(t.isParent, 0) = 0
      AND a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
    GROUP BY t.date, a.id
  `);
  const ym = Number(month.replace('-', ''));
  const expected = new Map();
  for (const row of ledger.all(ym * 100 + 1, through)) {
    if (accountCurrency(row.account) !== 'BRL') continue;
    expected.set(row.day, (expected.get(row.day) ?? 0) + row.amount);
  }
  for (const { date, actual } of payload.timeline.days) {
    const day = Number(date.replaceAll('-', ''));
    if (day > through) continue;
    assert.equal(actual.income - actual.expense + actual.technical, expected.get(day) ?? 0,
      `movimentos do caixa no razão em ${date}`);
    expected.delete(day);
  }
  assert.equal(expected.size, 0, 'todos os dias com movimento devem aparecer no calendário');
}


function checkScheduleMonths({ months, items }) {
  const schedules = new Map(items.map(item => [item.id, item]));
  for (const month of months) {
    let paid = 0, pending = 0;
    for (const occurrence of month.occurrences) {
      const item = schedules.get(occurrence.id);
      assert.ok(item, `agendamento sem série: ${occurrence.id}`);
      if (item.recurrence.lastDate != null) {
        assert.ok(occurrence.date <= item.recurrence.lastDate, `ocorrência após término: ${item.id}`);
      }
      if (!item.inCost || item.direction !== 'out' || occurrence.status === 'skipped') continue;
      if (occurrence.status === 'paid') paid += item.costAmount;
      else pending += item.costAmount;
    }
    assert.deepEqual({ paid: month.paid, pending: month.pending, total: month.total },
      { paid, pending, total: paid + pending }, `agendado do mês ${month.month} pelas ocorrências`);
  }
}

async function readTools(month) {
  const { DEFINICOES, ARGS_DE_TESTE } = require('../daemon/ferramentas/registro.js');
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const sources = defaultSources();
  const responses = {};
  for (const { name, inputSchema } of DEFINICOES) {
    try {
      const sample = ARGS_DE_TESTE[name];
      const args = { ...(typeof sample === 'function' ? sample(responses) : sample) };
      if (inputSchema.properties?.mes?.type === 'string') args.mes = month;
      if (name === 'fluxo_caixa_diario') args.to = addDays(sources.today(), 15);
      responses[name] = await runTool(sources, name, args);
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error });
    }
  }
  return responses;
}

function checkFiniteNumbers(value, path) {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), path);
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) checkFiniteNumbers(child, `${path}.${key}`);
  }
}

function checkPayloads(before, after, label) {
  // Comparar as linhas completas preserva a identidade publicada (ID, data,
  // chave etc.) junto dos valores e mantém a ordem das listas.
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const path = `${label} ${key}`;
    assert.deepEqual(after[key], before[key], path);
    checkFiniteNumbers(before[key], path);
  }
}

module.exports = { checkCashDays, checkPayloads, checkScheduleMonths, readTools };
