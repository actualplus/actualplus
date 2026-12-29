'use strict';
require('./_setup');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ZONES, DAYS, HOURS, installHolidays, shift, int, monthOf, endOfMonth,
  offsetMonth, localDate, setZone, restoreZone } = require('./_calendario-matriz.js');
const { boundary, harness, install, readRoutes } = require('./_fechamento-superficies.js');
const { isoDateBRT } = require('../lib/dates.js');
const { alertasView } = require('../web/dashboard-model.js');
const { loadPage } = require('./_page-vm-harness.js');
const { PAGES } = require('../daemon/chrome.js');

const DASH = 'GET /api/dashboard';
const TX = 'GET /api/transacoes';
const RECENT = TX + ' (recent)';
const ALERTS = 'GET /api/alertas';

function seedDay(db, today) {
  db.prepare("DELETE FROM transactions WHERE id LIKE 'matriz-%'").run();
  const add = db.prepare("INSERT INTO transactions (id, acct, amount, date) VALUES (?, 'abc123', -153, ?)");
  for (const [id, date] of [['ontem', shift(today, -1)], ['hoje', today], ['amanha', shift(today, 1)]]) {
    add.run('matriz-' + id, int(date));
  }
}

// Exceção de escopo: os builders hoje leem o dia civil do servidor por Date
// local. Trocar o TZ da instalação sem trocar o instante altera esse contrato
// em várias rotas. Compara-se o mesmo dia civil no servidor, e o mesmo instante
// no aparelho e nas leituras explicitamente em Brasília.
function calendarFields(value, visit, path = '') {
  if (typeof value === 'string' && /^\d{4}-\d\d(?:-\d\d)?$/.test(value)) {
    visit(path, value);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => calendarFields(item, visit, `${path}[${i}]`));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      calendarFields(key, visit, `${path}.${key} (chave)`);
      calendarFields(item, visit, `${path}.${key}`);
    }
  }
}

function civilDates(routes) {
  const result = {};
  calendarFields(routes, (path, day) => {
    const date = day.length === 7 ? day + '-01' : day;
    const stamp = Date.parse(date + 'T00:00:00Z');
    assert.ok(Number.isFinite(stamp), path + ': ' + day);
    assert.equal(new Date(stamp).toISOString().slice(0, 10), date, path);
    result[path] = day;
  });
  return result;
}

function checkRouteWindows(routes, today) {
  const month = monthOf(today);
  const dash = routes[DASH];
  assert.equal(dash.currentMonth, month);
  assert.equal(dash.today, today);
  assert.equal(dash.isCurrentMonth, true);
  assert.equal(dash.agendaIncomplete, false);
  for (const row of dash.upcoming) {
    assert.ok(row.date <= endOfMonth(today), `Agenda do mês: ${row.id} em ${row.date}`);
  }
  const recent = routes[RECENT];
  assert.ok(recent.transactions.some(row => row.id === 'matriz-hoje'));
  for (const row of recent.transactions) {
    assert.ok(monthOf(row.date) === month && row.date <= today, `Lançamento recente: ${row.id} em ${row.date}`);
  }
  const alerts = routes[ALERTS];
  assert.equal(alerts.month, month);
  assert.ok(alerts.uncategorized.count > 0);
}

test('matriz de payloads das rotas em cache e autoridade do calendário no aparelho', async t => {
  const db = harness(t, 'tracking');
  install(t);
  installHolidays(t);
  boundary.mode = 'tracking';
  const originalZone = process.env.TZ;
  t.after(() => restoreZone(originalZone));
  const deviceProbe = setupDeviceCalendar(t);
  for (const today of DAYS) {
    seedDay(db, today);
    let baseline;
    for (const zone of ZONES) {
      setZone(zone);
      t.mock.timers.setTime(+localDate(today, HOURS[2]));
      const routes = await readRoutes(monthOf(today));
      /** @type {{body: string}} */
      const recent = /** @type {any} */ (await require('../daemon/http.js').ROUTES[TX].cached.get(TX.slice(4), [monthOf(today), true]));
      routes[RECENT] = JSON.parse(recent.body);
      checkRouteWindows(routes, today);
      const fields = civilDates(routes);
      assert.ok(Object.keys(fields).length > 40, 'os payloads precisam exercitar campos de calendário');
      if (baseline === undefined) baseline = fields;
      else assert.deepEqual(fields, baseline, `${today} no processo ${zone}`);
      for (const device of ZONES) {
        setZone(device);
        for (const hour of HOURS) {
          const instant = Date.parse(`${today}T${hour}-03:00`);
          t.mock.timers.setTime(instant);
          assert.equal(isoDateBRT(new Date()), today, `Dia de Brasília no aparelho ${device}`);
          deviceProbe(routes, today);
          checkAlertLinks(routes[ALERTS], today);
        }
      }
    }
  }
});

function setupDeviceCalendar(t) {
  const page = loadPage(t, {
    globals: {
      Date,
      DashboardModel: require('../web/dashboard-model.js'),
      createPageLoader: () => ({}),
    },
    shared: true,
    scripts: [{
      file: 'web/dashboard.js', from: "var Charts = window.Charts;",
      to: '// ─── CABEÇALHO DE PÁGINA', contains: ['_applyDashboardRef', '_currentMonth'],
    }],
  });
  const source = { file: 'tests/fixtures/calendario-aparelho.txt', from: '_serverMonth = null;',
    contains: ['_currentMonth'] };
  return (routes, today) => {
    page.window.serverCalendar = routes[DASH];
    page.window.observedCalendar = {};
    page.run(source);
    assert.deepEqual(page.window.observedCalendar, { month: monthOf(today), today },
      `calendário do servidor em ${today}, aparelho ${process.env.TZ}`);
  };
}

function checkAlertLinks(payload, today) {
  const month = monthOf(today);
  const { items } = alertasView(payload);
  const uncategorized = items.find(row => row.id === 'categoria:mes');
  assert.ok(uncategorized, 'O alerta da contagem foi renderizado');
  assert.equal(new URL(uncategorized.href, 'https://fixture.invalid').searchParams.get('mes'), month,
    'Alerta abre o mês da contagem');
  for (const row of items) {
    const { searchParams } = new URL(row.href, 'https://fixture.invalid');
    for (const key of ['mes', 'month']) {
      if (searchParams.has(key)) assert.equal(searchParams.get(key), month, `Mês do alerta ${row.id}`);
    }
  }
}

test('título de período das páginas acompanha as pontas declaradas pelo payload', async t => {
  const { createTagsService } = require('../daemon/tags-service.js');
  const { createLocaleContext } = require('../lib/i18n.js');
  const context = createLocaleContext('pt-BR');
  const calendar = { today: DAYS[0], month: DAYS[0].slice(0, 7), payload: null };
  const api = createTagsService({ today: () => calendar.today,
    loadApi: async () => ({ getTags: async () => [] }), transactions: () => [] });
  const inert = () => {};
  const page = loadPage(t, {
    shared: true,
    html: 'web/partials/tags.html',
    scripts: ['web/tags-model.js', 'web/tags.js'],
    globals: { Charts: { destroyChart: inert }, getViewMonth: () => calendar.month,
      initScrollShadow: inert, mountMonthChrome: () => null, initTooltip: inert, revealContent: inert,
      createPageLoader: () => ({ load: async (_, { onData }) => onData(calendar.payload), invalidate: inert }),
    },
  });
  for (const day of DAYS) {
    calendar.today = day;
    calendar.month = monthOf(day);
    // A cobertura retornada pelo servidor pode ser menor que o período pedido.
    calendar.payload = await api.catalogo({ from: offsetMonth(day, -3), to: day });
    for (const [name, registered] of Object.entries(page.window.Pages)) {
      assert.ok(PAGES[name], name);
      await registered.init();
      const title = page.el(name + '-title').textContent;
      for (const edge of Object.values(calendar.payload.coverage)) {
        assert.ok(title.includes(context.fmt.monthLabel(monthOf(edge), 'short')), `${name}: ${edge} em "${title}"`);
      }
      registered.teardown();
    }
  }
});

function checkCalendarModel(model, day) {
  const checks = [];
  const month = monthOf(day);
  const end = endOfMonth(day);
  if (typeof model.agendaMonthEnd === 'function') checks.push([model.agendaMonthEnd(day), end]);
  if (typeof model.periodForMonth === 'function') {
    checks.push([model.periodForMonth(month, day), { from: offsetMonth(day, -11), to: day }]);
    const closed = offsetMonth(day, -1);
    checks.push([model.periodForMonth(monthOf(closed), day),
      { from: offsetMonth(closed, -11), to: endOfMonth(closed) }]);
  }
  if (typeof model.monthsInRange === 'function') {
    const after = shift(day, 1);
    checks.push([model.monthsInRange({ de: day, ate: after }), [...new Set([month, monthOf(after)])]]);
  }
  if (typeof model.monthProgress === 'function') {
    const progress = model.monthProgress(month, localDate(day));
    checks.push([progress?.day, Number(day.slice(8))], [progress?.days, Number(end.slice(8))]);
  }
  return checks;
}

test('modelos das páginas respeitam os recortes civis de seus calendários', t => {
  const { _STATIC_MAP } = require('../daemon/http.js');
  const models = Object.keys(PAGES).flatMap(page => {
    const source = _STATIC_MAP[page + '-model.js']?.[1];
    return source ? [[page, require(source)]] : [];
  });
  const previous = process.env.TZ;
  t.after(() => restoreZone(previous));
  for (const zone of ZONES) {
    setZone(zone);
    for (const day of DAYS) {
      let checked = 0;
      for (const [page, model] of models) {
        for (const [actual, expected] of checkCalendarModel(model, day)) {
          assert.deepEqual(actual, expected, `${page} para ${day} em ${zone}`);
          checked++;
        }
      }
      assert.ok(checked >= 5, 'Há modelos com contrato de calendário na tabela de páginas');
    }
  }
});
