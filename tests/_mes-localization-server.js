// @ts-check
'use strict';
const { createDashboardLocalizationServer } = require('./_dashboard-localization-server');
const { todayISO, todayMonth } = require('../lib/format-shared');
const externalGroup = 'Outros <grupo> & {{keep}}';
function mesPayload(month = todayMonth(), referenceMonth = todayMonth()) {
  const current = month === referenceMonth;
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
  const day = index => ({ income: 0, expense: 0, cash: 0, day: index + 1,
    date: month + '-' + String(index + 1).padStart(2, '0'), isForecast: current && index > 12 });
  const days = Array.from({ length: last }, (_, index) => day(index));
  Object.assign(days[0], { income: 100000, expense: 90000, cash: -20000, actual: { income: 100000, expense: 30000, refund: 10000, estorno: 1234, technical: -30000 },
    ...(current ? { forecast: { income: 0, expense: 60000, refund: 20000, overdue: 60000 }, isHybrid: true } : {}) });
  Object.assign(days[12], { income: 200000, expense: 0, cash: 200000, isForecast: current, holiday: 'Nossa Sr.ª Aparecida - Padroeira do Brasil' });
  return { ok: true, timeline: { month, todayIndex: current ? 12 : null, saldoInicial: -123456, days },
    expenseFlow: { partial: current, totals: { income: 500000, expense: 105000 }, income: [{ value: 500000 }],
      spending: [{ group: externalGroup, value: 75000 }, { group: null, groupKind: 'other', value: 25000 },
        { group: null, groupKind: 'uncategorized', value: 15000 }, { group: 'Saúde <original>', value: -10000 }] } };
}
/** @param {{now?: string}} [opts] `now` (YYYY-MM-DD) fixa o mês do fixture. */
function createMesLocalizationServer(opts = {}) {
  const now = opts.now || todayISO();
  const referenceMonth = now.slice(0, 7);
  const fixture = createDashboardLocalizationServer({ ...opts, now });
  const fallback = fixture.server.listeners('request')[0]; fixture.server.removeAllListeners('request');
  const state = { empty: false, fail: false, legacy: false, partial: false };
  fixture.server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/api/mes') return fallback(req, res);
    const month = url.searchParams.get('month') || referenceMonth;
    const data = state.partial ? { ...mesPayload(month, referenceMonth), timeline: null, incomplete: true }
      : state.empty ? { ok: true, expenseFlow: null, timeline: null } : mesPayload(month, referenceMonth);
    if (state.legacy && data.expenseFlow) {
      data.expenseFlow.spending = data.expenseFlow.spending.map(row => ({ ...row,
        group: row.groupKind === 'other' ? 'Outros' : row.groupKind === 'uncategorized' ? 'Sem categoria' : row.group,
        groupKind: undefined }));
    }
    res.writeHead(state.fail ? 500 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(state.fail ? { ok: false, code: 'dataFailed' } : data));
  });
  return { ...fixture, mesState: state };
}
module.exports = { createMesLocalizationServer, mesPayload, externalGroup };
