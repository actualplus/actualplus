'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixtures = require('../tools/screenshots/fixtures.js');
const { publicFixtures } = require('../tools/screenshots/public-fixtures.js');

const route = (pathname, month = '') => publicFixtures.routes[pathname][month];

test('screenshot oficial usa o contrato canônico do dashboard (alocação enxuta)', () => {
  const payload = route('/api/dashboard', '2026-06');

  assert.equal(payload.currentMonth, '2026-06');
  assert.equal(payload.isCurrentMonth, true);
  assert.equal(Object.hasOwn(payload, 'spending'), false, 'não leva o relatório mensal inteiro');
  assert.equal(payload.allocation.mode, 'projected');
  assert.equal(payload.allocation.incomeBasis, route('/api/plano', '2026-06').allocation.incomeBasis);
  assert.equal(payload.allocation.expenses.other,
    payload.allocation.expenses.categorizedOther
      + payload.allocation.expenses.hidden
      + payload.allocation.expenses.uncategorized);
  assert.equal(payload.allocation.contributions.total,
    payload.allocation.parcels.investment + payload.allocation.parcels.savings);
  assert.equal(payload.allocation.balance,
    payload.allocation.incomeBasis
      - payload.allocation.realizedUses
      - payload.allocation.remainingUses);
});

test('capturas do Dashboard e do Plano mostram o mesmo mês, parcela por parcela', () => {
  // Os dois payloads vêm da mesma leitura do orçamento. O do Dashboard já
  // declarava `hiddenExpenses` e `unplanned`; construir a alocação de novo no
  // cliente podia anunciar "Não alocado" diferente do Plano no mesmo mês.
  const dash = route('/api/dashboard', '2026-06').allocation;
  const plano = route('/api/plano', '2026-06').allocation;

  assert.equal(dash.incomeBasis, plano.incomeBasis);
  assert.deepEqual(dash.parcels, plano.parcels);
  assert.equal(dash.unallocated, plano.unallocated);
});

test('screenshot oficial cobre CONTAS em desktop e mobile', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'tools', 'screenshots', 'generate.js'),
    'utf8',
  );
  const desktop = source.match(/const DESKTOP_TARGETS = \[([\s\S]*?)\n\];/);
  const mobile = source.match(/const MOBILE_TARGETS = \[([\s\S]*?)\n\];/);
  assert.ok(desktop?.[1].includes("path: '/contas'"));
  assert.ok(mobile?.[1].includes("path: '/contas'"));
});

test('fixture oficial da CONTAS segue o contrato temporal', () => {
  const contas = route('/api/contas', '2026-06');
  assert.equal(contas.month, '2026-06');
  assert.equal(contas.isCurrentMonth, true);
  assert.equal(contas.overdraftAsOf, 'current');
  assert.ok(contas.accounts.onBudget.every(account =>
    Number.isInteger(account.transactionCount)));
});

test('fixture oficial da CONTAS nunca leva dado pessoal do contrato ao site', () => {
  // O screenshot é público: o número do contrato identifica o usuário e vive só
  // no store 0600 e no app autenticado. Ele nunca pode entrar na fixture pública.
  for (const cards of [fixtures.contas.debts.cards, route('/api/contas', '2026-06').debts.cards]) {
    for (const card of cards) {
      assert.equal(card.contract?.numero, undefined,
        `${card.accountId}: número de contrato não pode aparecer na fixture pública`);
    }
  }
});

test('fixture oficial de RELATÓRIOS cobre os 12 meses fechados', () => {
  const history = route('/api/relatorios/historico');
  assert.equal(history.windowMonths, 12);
  assert.equal(history.meses[0].month, '2025-06');
  assert.equal(history.meses.at(-1).month, '2026-05');
  assert.equal(history.grade.months[0].month, '2025-06');
  assert.equal(history.grade.label, 'Jun/25–Mai/26');
  assert.ok(history.meses.every(month => month.hasData !== false));
  assert.equal(history.saldos.length, history.windowMonths);
  assert.equal(history.reservaSaldos.length, history.windowMonths);
  assert.equal(history.xfers.length, history.windowMonths);
});
