'use strict';
require('./_setup');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const api = require('@actual-app/api');
const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const cash = require('../actual/cash-events.js');
const { correctPeriod } = require('../actual/correcao-divida.js');
const { alertableAnomalies } = require('../actual/import-reconciliation.js');
const { closedBillWindow, normalizeBill } = require('../actual/bills.js');
const { applyPayslipSalary } = require('../actual/holerite-previsao.js');
const { summarizeFutureInstallments } = require('../actual/parcelas.js');
const { ZONES, DAYS, DAY_MS, utc, shift, int, iso, monthOf, offsetMonth, endOfMonth,
  business, businessFrom, localDate, setZone, restoreZone, installHolidays } = require('./_calendario-matriz.js');
const { harness } = require('./_fechamento-superficies.js');

function inZones(t, check) {
  const previous = process.env.TZ;
  t.after(() => restoreZone(previous));
  for (const zone of ZONES) {
    setZone(zone);
    check(zone);
  }
}

function monthly(start, extra = {}) {
  return { frequency: 'monthly', start, interval: 1, patterns: [], endMode: 'never', ...extra };
}

async function recurrenceOracle() {
  const db = fs.mkdtempSync(path.join(config.CACHE_DIR, 'sdk-calendario-'));
  await api.init({ dataDir: db });
  try {
    const result = [];
    for (const start of ['2026-01-31', '2026-10-20', '2026-12-31', '2028-02-29']) {
      for (const frequency of ['monthly', 'yearly', 'weekly', 'daily']) {
        for (const endOccurrences of [3, 8]) {
          for (const weekendSolveMode of [null, 'before', 'after']) {
            const rule = monthly(start, { frequency, endMode: 'after_n_occurrences', endOccurrences,
              skipWeekend: weekendSolveMode !== null, weekendSolveMode: weekendSolveMode ?? 'after' });
            if (frequency === 'monthly' && Number(start.slice(8)) === 20) {
              rule.patterns = [3, 23, 31].map(value => ({ type: 'day', value }));
            }
            if (frequency === 'monthly' && start === '2026-12-31') {
              rule.patterns = [{ type: 'FR', value: -1 }];
            }
            const from = shift(start, -3);
            const adjusted = await api.getScheduleDates(rule, { start: from, count: endOccurrences });
            const nominal = await api.getScheduleDates({ ...rule, skipWeekend: false }, { start: from });
            result.push({ rule, from, adjusted, nominal });
          }
        }
      }
    }
    return result;
  } finally {
    await api.shutdown();
  }
}

function checkRecurrence({ rule, from, adjusted, nominal }) {
  assert.ok(nominal.length > 0 && adjusted.length > 0);
  const description = JSON.stringify(rule);
  const last = [adjusted.at(-1), nominal.at(-1)].sort().at(-1);
  const to = shift(last, 35);
  const row = { next_date: int(rule.start), _date: JSON.stringify(rule) };
  const expand = (a, b) => cash._occurrencesInWindow(row, int(a), int(b)).map(o => iso(o.originalDueDateInt));
  assert.deepEqual(expand(from, to), adjusted, 'Datas efetivas do SDK: ' + description);
  assert.equal(cash._recurrenceEndDateInt(rule), int(nominal.at(-1)), 'Fim nominal do SDK: ' + description);
  for (const day of new Set([...DAYS, ...adjusted].filter(day => day > from && day <= to))) {
    assert.deepEqual([...expand(from, shift(day, -1)), ...expand(day, to)], adjusted,
      `Partição em ${day}: ${description}`);
  }
}

test('recorrências comparam datas e limites com o SDK para janelas sobrepostas', async t => {
  const oracle = await recurrenceOracle();
  inZones(t, () => oracle.forEach(checkRecurrence));
});

test('dias úteis, tolerância bancária e atraso usam o prazo do calendário', t => {
  installHolidays(t);
  inZones(t, () => {
    for (const due of DAYS) {
      const next = businessFrom(due, 1);
      const early = businessFrom(due, -1);
      for (const mode of ['before', 'after', null]) {
        const rule = mode && monthly(due, { skipWeekend: true, weekendSolveMode: mode });
        const row = { next_date: int(due), _date: JSON.stringify(rule) };
        const effective = mode === 'before' ? early : next;
        assert.equal(cash._placePastDue(row, int(shift(due, -5))).next_date, int(mode ? effective : due),
          `Data efetiva ${due} (${mode})`);
        for (const today of [shift(effective, -1), effective, shift(effective, 1)]) {
          const placed = cash._placePastDue(row, int(today));
          assert.equal(Boolean(placed.overdue), today > effective, `Atraso em ${today}, vencimento ${due} (${mode})`);
        }
      }
      assert.equal(dates.salaryPayday(due, shift(due, -7)), early, 'Antecipação do crédito: ' + due);
      const local = shift(due, -1);
      if (!business(due)) {
        const anomaly = { type: 'misdated-import', accountId: 'banco', localAmount: -100,
          localDate: int(local), externalDate: int(next) };
        assert.deepEqual(alertableAnomalies([anomaly], { cardAccountIds: [] }), [], 'Atraso de extrato: ' + due);
        assert.deepEqual(alertableAnomalies([anomaly], { cardAccountIds: ['banco'] }), [anomaly]);
      }
    }
  });
});

test('e-mails mensais esperam o primeiro dia útil e a foto da projeção sai no dia 1 civil', t => {
  const { dueReportPeriod, initPeriodicEmails } = require('../lib/gates.js');
  const { buildMonthlyReport, saveState } = require('../lib/state.js');
  const smtpHost = config.email.smtpHost;
  config.email.smtpHost = 'smtp.test';
  t.after(() => {
    config.email.smtpHost = smtpHost;
    saveState({ periodicEmailsStart: null, periodicEmailOutages: null });
  });
  installHolidays(t);
  inZones(t, () => {
    const days = new Set(DAYS);
    for (const first of new Set(DAYS.map(day => monthOf(day) + '-01'))) {
      const period = shift(first, -1);
      const due = businessFrom(first, 1);
      days.add(first);
      days.add(due);
      saveState({ periodicEmailsStart: null, periodicEmailOutages: null });
      initPeriodicEmails(new Date(`${period}T12:00:00-03:00`));
      const reports = /** @type {const} */ (['monthly', 'big4', 'spending', 'budget']);
      for (const report of reports) {
        for (let day = first; day < due; day = shift(day, 1)) {
          assert.equal(dueReportPeriod(report, new Date(`${day}T22:00:00-03:00`)), null, `${report} em ${day}`);
        }
        assert.equal(dueReportPeriod(report, new Date(`${due}T21:59:59-03:00`)), null, `${report} em ${due} antes da janela`);
        assert.equal(dueReportPeriod(report, new Date(`${due}T22:00:00-03:00`)), period, `${report} em ${due}`);
      }
    }
    for (const day of days) {
      const { report } = buildMonthlyReport({}, {}, {}, localDate(day));
      assert.equal(Boolean(report), day.endsWith('-01'), `Foto em ${day}`);
    }
  });
});

test('índices diários capitalizam apenas as observações nos dias úteis', t => {
  installHolidays(t);
  inZones(t, () => {
    for (const to of DAYS) {
      const from = shift(to, -9);
      const days = Array.from({ length: 13 }, (_, i) => shift(from, i));
      for (const chave of ['cdi', 'selic']) {
        const series = Object.fromEntries(days.map((day, i) => [day, 0.15 + i / 150]));
        const amount = 1234567;
        const factor = days.filter(day => from < day && day <= to && business(day))
          .reduce((acc, day) => acc * (1 + series[day]) ** (1 / 252), 1);
        /** @type {Parameters<typeof correctPeriod>[0]['segments'][number]['condicoes']} */
        const condicoes = { tipo: 'indice', taxa: null, indice: { chave, percentualCdi: 100 }, diaBase: 7, deflacao: false };
        const period = { from, to };
        const input = { segments: [{ condicoes, de: from, ate: to }], openingBalance: -amount, movements: [],
          period, nominal: period, today: shift(to, 7) };
        const correction = correctPeriod({ ...input, indices: { mensal: {}, datado: {}, diario: { [chave]: series } } });
        assert.equal(correction.status, 'ok');
        assert.equal(correction.amount, Math.round(amount * (factor - 1)), `${chave}: ${from}–${to}`);
      }
    }
  });
});

test('fatura estimada vence na primeira data do ciclo e parcela entra no mês cobrado', t => {
  installHolidays(t);
  inZones(t, () => {
    for (const today of DAYS) {
      const close = shift(today, -1);
      const prior = offsetMonth(close, -1);
      const closeDay = Number(close.slice(8));
      if (closeDay <= Number(endOfMonth(prior).slice(8))) {
        const published = prior.slice(0, 8) + close.slice(8);
        for (const dueDay of [1, 5, 25, 31]) {
          const first = (month) => month.slice(0, 8) + String(Math.min(dueDay, Number(endOfMonth(month).slice(8)))).padStart(2, '0');
          const nextDue = first(close) > close ? first(close) : first(offsetMonth(close, 1));
          const publishedDue = first(prior) > published ? first(prior) : first(close);
          if (Number(publishedDue.slice(8)) === dueDay) {
            const bill = normalizeBill({ closingDate: published, dueDate: publishedDue, totalAmount: 2 });
            const result = closedBillWindow([bill], localDate(today));
            assert.equal(result?.due, nextDue, 'Vencimento estimado depois de ' + close);
            assert.equal(result?.payBy, businessFrom(nextDue, 1));
          }
        }
      }
      const billMonth = monthOf(offsetMonth(today, 1));
      const row = { id: 'parcela', accountId: 'cartao', date: shift(today, -3), amount: -100,
        raw_synced_data: JSON.stringify({ creditCardMetadata: { installmentNumber: 2, totalInstallments: 3, billForecastDate: billMonth } }) };
      const summary = summarizeFutureInstallments([row], today);
      assert.deepEqual(summary.months.map(item => [item.month, item.amount]), [[billMonth, 100]],
        'Cobrança posterior a ' + today);
    }
  });
});

test('projeção do holerite substitui o valor e conserva a identidade de cada ocorrência', t => {
  inZones(t, () => {
    for (const day of DAYS) {
      const month = monthOf(day);
      for (const count of [1, 2]) {
        const events = [day, endOfMonth(day)].slice(0, count).map((date, i) => ({
          id: `credito-${i}`, kind: 'schedule', amount: 100000 + i, categoryId: 'salario', date,
        }));
        const forecast = { amount: 150037, date: month + '-05', month, source: /** @type {const} */ ('holerite') };
        const output = applyPayslipSalary(events, { salaryCategoryIds: new Set(['salario']), forecast, month });
        assert.deepEqual(output.map(({ id, date }) => [id, date]), events.map(({ id, date }) => [id, date]),
          'Datas de crédito preservadas em ' + day);
        assert.equal(output.reduce((total, item) => total + item.amount, 0), forecast.amount);
      }
    }
  });
});

test('limite de candidatos a pagamento é aplicado após ordenar pela distância civil', t => {
  const db = harness(t, 'tracking');
  const { fetchSchedulePaymentCandidates } = require('../actual/schedule-occurrences-service.js');
  const insert = db.prepare("INSERT INTO transactions (id, acct, amount, date) VALUES (?, 'abc123', -88132, ?)");
  inZones(t, () => {
    for (const due of DAYS) {
      db.prepare("DELETE FROM transactions WHERE id LIKE 'candidato-%'").run();
      const inputs = Array.from({ length: 61 }, (_, i) => {
        const date = shift(due, i - 30);
        const id = `candidato-${i}`;
        insert.run(id, int(date));
        return { id, date };
      });
      const distance = row => Math.abs(utc(row.date) - utc(due)) / DAY_MS;
      const want = inputs.sort((a, b) => distance(a) - distance(b) || b.date.localeCompare(a.date)).slice(0, 20);
      assert.deepEqual(fetchSchedulePaymentCandidates('condominio', due, db).map(({ id, date }) => ({ id, date })),
        want, 'Candidatos perto de ' + due);
    }
  });
});

test('a inspeção do extrato só aceita a tolerância extra para débitos bancários em dia não útil', t => {
  const { inspectLocalImports } = require('../actual/import-reconciliation.js');
  const db = harness(t, 'tracking', 'calendario-extrato');
  installHolidays(t);
  db.prepare("UPDATE accounts SET account_sync_source = 'pluggyai' WHERE id = 'abc123'").run();
  const insert = db.prepare(`INSERT INTO transactions (id, acct, amount, date, financial_id, raw_synced_data)
    VALUES (?, 'abc123', ?, ?, ?, ?)`);
  inZones(t, () => {
    for (const holiday of DAYS.filter(day => !business(day))) {
      const date = businessFrom(holiday, 1);
      const posted = shift(holiday, -1);
      db.prepare("DELETE FROM transactions WHERE id LIKE 'extrato-%'").run();
      for (const amount of [981, -981]) {
        const id = 'extrato-' + amount;
        insert.run(id, amount, int(posted), id, JSON.stringify({ id, amount: amount / 100, date }));
      }
      const result = inspectLocalImports({ db, todayInt: int(date), toleranceDays: 0 });
      assert.equal(result.inspected, 2);
      assert.deepEqual(result.anomalies.map(item => item.transactionId), ['extrato-981'],
        'Atraso bancário nas imediações de ' + holiday);
    }
  });
});

test('o ciclo estimado conserva débitos e estornos segundo a competência informada', t => {
  const { closedBillCards } = require('../actual/bills.js');
  const { fetchClosedBillTotals } = require('../actual/insights.js');
  const db = harness(t, 'tracking', 'calendario-fatura');
  db.prepare("DELETE FROM transactions WHERE acct = 'cartao'").run();
  const insert = db.prepare(`INSERT INTO transactions (id, acct, amount, date, raw_synced_data)
    VALUES (?, 'cartao', ?, ?, ?)`);
  inZones(t, () => {
    for (const month of new Set(DAYS.map(monthOf))) {
      const close = month + '-10';
      const prior = monthOf(offsetMonth(close, -1));
      const next = monthOf(offsetMonth(close, 1));
      db.prepare("DELETE FROM transactions WHERE acct = 'cartao'").run();
      for (const [id, amount, date, bill] of [
        ['compra', -410, close, month],
        ['estorno', 107, close, month],
        ['outra-compra', -211, close, next],
        ['ajuste', -130, shift(close, 1), month],
        ['manual', -60, shift(close, -1), null],
      ]) {
        insert.run(id, amount, int(date), JSON.stringify({ id, 'creditCardMetadata.billForecastDate': bill }));
      }
      const bills = new Map([['cartao', [normalizeBill({ id: 'publicada', closingDate: prior + '-10',
        dueDate: prior + '-25', totalAmount: 2 })]]]);
      const totals = (id, from, to, today, _, cycle) => fetchClosedBillTotals(id, from, to, today, db, cycle);
      const [card] = closedBillCards(bills, [{ id: 'cartao', rotulo: 'Cartão' }], totals, localDate(shift(close, 2)));
      assert.equal(card?.detail?.purchases.amount, 600, 'Débitos do ciclo ' + month);
      assert.equal(card?.detail?.credits.amount, 107, 'Créditos do ciclo ' + month);
      assert.equal(card?.amount, 493, 'Saldo do ciclo ' + month);
    }
  });
});

function rewriteSchedule(db, id, rule, next) {
  const key = 'r_' + id;
  const { conditions } = db.prepare('SELECT conditions FROM rules WHERE id = ?').get(key);
  const altered = JSON.parse(conditions).map(condition => condition.field === 'date'
    ? { ...condition, value: rule } : condition);
  db.prepare('UPDATE rules SET conditions = ? WHERE id = ?').run(JSON.stringify(altered), key);
  rewriteScheduleNext(db, id, next);
  require('./_documentos.js').esquecerDocumentos('schedule-occurrences');
}

function rewriteScheduleNext(db, id, next) {
  db.prepare('UPDATE schedules_next_date SET local_next_date = ?, base_next_date = ? WHERE schedule_id = ?')
    .run(int(next), int(next), id);
}

function adjustWeekend(day, step) {
  while ([0, 6].includes(new Date(utc(day)).getUTCDay())) day = shift(day, step);
  return day;
}

test('Agenda carrega o vencimento original quando o prazo útil traz a ação para outro dia', t => {
  const db = harness(t, 'tracking', 'calendario-acao');
  const id = 'condominio';
  installHolidays(t);
  inZones(t, () => {
    for (const due of DAYS.filter(day => !business(day))) {
      rewriteSchedule(db, id, monthly(due), due);
      const today = businessFrom(due, 1);
      const rows = cash.fetchTodaySchedules(db, localDate(today)).filter(row => row.id === id);
      assert.deepEqual(rows.map(row => [row.date, row.originalDueDate]), [[today, due]],
        `Ação em ${today} identifica vencimento ${due}`);
    }
  });
});

test('Agendamentos associa rótulo nominal à mesma ocorrência mesmo ao cruzar o mês', t => {
  const db = harness(t, 'tracking', 'calendario-nominal');
  const { fetchSchedulesPage } = require('../actual/agendamentos.js');
  const id = 'condominio';
  installHolidays(t);
  inZones(t, () => {
    for (const due of DAYS.filter(day => !business(day))) {
      for (const step of [-1, 1]) {
        const rule = monthly(due, { skipWeekend: true, weekendSolveMode: step === -1 ? 'before' : 'after' });
        const actualDue = adjustWeekend(due, step);
        const effective = businessFrom(actualDue, step);
        rewriteSchedule(db, id, rule, actualDue);
        const result = fetchSchedulesPage(db, localDate(effective)).items.find(item => item.id === id);
        const entry = result?.detail.nextDates[0];
        assert.equal(entry?.date, effective, `Primeira data efetiva de ${due} (${step})`);
        assert.equal(entry?.nominal, due === effective ? null : due, `Rótulo nominal de ${due} (${step})`);
      }
    }
  });
});

test('pagamento tardio permanece no vencimento e não quita a próxima ocorrência', t => {
  const db = harness(t, 'tracking', 'calendario-quitado');
  const { fetchSchedulesPage } = require('../actual/agendamentos.js');
  const id = 'condominio';
  const insert = db.prepare(`INSERT INTO transactions (id, acct, amount, date, category, schedule)
    VALUES ('quitacao', 'abc123', -88132, ?, 'c_aluguel', ?)`);
  inZones(t, () => {
    for (const base of DAYS) {
      const due = monthOf(base) + '-02';
      const next = shift(due, 7);
      const rule = monthly(due, { frequency: 'weekly' });
      db.prepare("DELETE FROM transactions WHERE id = 'quitacao'").run();
      rewriteSchedule(db, id, rule, due);
      fetchSchedulesPage(db, localDate(due));
      insert.run(int(shift(due, 2)), id);
      rewriteScheduleNext(db, id, next);
      for (const today of [shift(due, 3), next, shift(next, 1)]) {
        const result = fetchSchedulesPage(db, localDate(today)).months.find(bucket => bucket.month === monthOf(due));
        const rows = result?.occurrences.filter(row => row.id === id) ?? [];
        assert.deepEqual(rows.filter(row => row.status === 'paid').map(row => row.date), [due],
          'Único vencimento quitado no mês de ' + due);
      }
    }
  });
});
