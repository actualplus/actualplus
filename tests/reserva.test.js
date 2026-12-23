'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reserveLiquidity } = require('../actual/reserva');
const { reserveHealthFrom } = require('../actual/insights');
const { reserveLiquidityText } = require('../web/dashboard-model');

const NOW = new Date('2026-10-12T12:00:00-03:00');
const FRESH = '2026-10-12T09:00:00.000Z';
const summary = (over = {}) => ({ subtotal: 1200000, positionCount: 2, availableTodayCents: 400000,
  lockedCents: 800000, lockedUntil: '2027-03-01', unknownLiquidityCents: 0, updatedAt: FRESH, ...over });
const view = (state, s = summary()) => ({ accountId: 'res', state, summary: s });
const semNbsp = text => text.replace(/ /g, ' ');

test('liquidez confirmada: posições conciliadas, todas com liquidez conhecida e coletadas há pouco', () => {
  assert.deepEqual(reserveLiquidity(view('reconciled'), FRESH, NOW), {
    state: 'confirmed', reason: null, availableToday: 400000, locked: 800000, lockedUntil: '2027-03-01',
    unknown: 0, collectedAt: FRESH,
  });
});

test('liquidez parcial mostra o que se sabe e diz o motivo; desconhecida não inventa número', () => {
  const partial = (v, at = FRESH) => { const r = reserveLiquidity(v, at, NOW); return [r.state, r.reason, r.availableToday]; };
  assert.deepEqual(partial(view('divergent')), ['partial', 'divergent', 400000]);
  assert.deepEqual(partial(view('ledger-unavailable')), ['partial', 'ledger-unavailable', 400000]);
  assert.deepEqual(partial(view('reconciled', summary({ unknownLiquidityCents: 100000 }))),
    ['partial', 'unknown-liquidity', 400000]);
  // Três dias ainda valem; no quarto, e sem data de coleta, a posição está desatualizada.
  assert.deepEqual(partial(view('reconciled'), '2026-10-09T09:00:00.000Z'), ['confirmed', null, 400000]);
  assert.deepEqual(partial(view('reconciled'), '2026-10-08T09:00:00.000Z'), ['partial', 'stale', 400000]);
  assert.deepEqual(partial(view('reconciled'), null), ['partial', 'stale', 400000]);
  /** @type {Array<[any, string]>} */
  const semNumero = [[null, 'no-account'], [view('no-link', null), 'no-link'], [view('awaiting-sync', null), 'awaiting-sync']];
  for (const [v, reason] of semNumero) {
    assert.deepEqual(reserveLiquidity(v, FRESH, NOW),
      { state: 'unknown', reason, availableToday: null, locked: null, lockedUntil: null, unknown: null, collectedAt: null });
  }
});

// R$ 12.000 de saldo, R$ 4.000 resgatáveis e R$ 8.000 bloqueados, despesa média R$ 4.000:
// três meses em saldo total, um mês disponível para resgate — sem somar os dois.
test('saúde da Reserva: três meses de saldo, um mês resgatável; o selo segue o resgatável', () => {
  const liquidity = reserveLiquidity(view('reconciled'), FRESH, NOW);
  const health = reserveHealthFrom({ name: 'Reserva', balance: 1200000, avgSpending: 400000, reserveTargetMonths: 3, liquidity });
  assert.deepEqual([health.currentBalance, health.currentMonths, health.availableMonths], [1200000, 3, 1]);
  assert.deepEqual([health.coveredByBalance, health.complete, health.pct], [true, false, 100]);
  // Com alvo de um mês, o que dá para resgatar hoje cobre: completa.
  assert.equal(reserveHealthFrom({ name: 'Reserva', balance: 1200000, avgSpending: 400000, reserveTargetMonths: 1, liquidity }).complete, true);
});

test('saúde da Reserva: sem liquidez confirmada não há selo, mesmo com o saldo cobrindo o alvo', () => {
  for (const liquidity of [reserveLiquidity(view('no-link', null), null, NOW), reserveLiquidity(view('divergent'), FRESH, NOW),
    reserveLiquidity(view('reconciled', summary({ availableTodayCents: 1200000, lockedCents: 0 })), null, NOW)]) {
    const health = reserveHealthFrom({ name: 'Reserva', balance: 1200000, avgSpending: 400000, reserveTargetMonths: 3, liquidity });
    assert.deepEqual([health.coveredByBalance, health.complete], [true, false], liquidity.reason);
  }
  const semDado = reserveHealthFrom({ name: 'Reserva', balance: 1200000, avgSpending: 400000, reserveTargetMonths: 3,
    liquidity: reserveLiquidity(null, null, NOW) });
  assert.equal(semDado.availableMonths, null, 'liquidez desconhecida não vira zero meses');
  // Saldo negativo não vira cobertura nem mês negativo.
  const negativa = reserveHealthFrom({ name: 'Reserva', balance: -5000, avgSpending: 400000, reserveTargetMonths: 3,
    liquidity: reserveLiquidity(null, null, NOW) });
  assert.deepEqual([negativa.currentBalance, negativa.currentMonths, negativa.gapAmount], [0, 0, 1200000]);
});

test('frase de liquidez: valor quando confirmada; motivo e o que se sabe nos outros estados', () => {
  const ate = new Date().getFullYear() === 2027 ? '01/03' : '01/03/2027';
  const frase = liquidity => semNbsp(reserveLiquidityText({ liquidity }));
  assert.equal(frase(reserveLiquidity(view('reconciled'), FRESH, NOW)),
    `resgatável hoje R$ 4.000,00 · bloqueado R$ 8.000,00 até ${ate}`);
  assert.equal(frase(reserveLiquidity(view('reconciled', summary({ lockedCents: 0, lockedUntil: null })), FRESH, NOW)),
    'resgatável hoje R$ 4.000,00');
  assert.equal(frase(reserveLiquidity(view('divergent'), FRESH, NOW)),
    `liquidez não confirmada: posições divergem do saldo da conta · resgatável hoje R$ 4.000,00 · bloqueado R$ 8.000,00 até ${ate}`);
  assert.equal(frase(reserveLiquidity(view('reconciled', summary({ unknownLiquidityCents: 100000 })), FRESH, NOW)),
    'liquidez não confirmada: parte das posições sem liquidez informada · resgatável hoje R$ 4.000,00 · '
    + `bloqueado R$ 8.000,00 até ${ate} · sem liquidez informada R$ 1.000,00`);
  assert.equal(frase(reserveLiquidity(view('no-link', null), null, NOW)), 'liquidez não confirmada: conta sem posições vinculadas');
  assert.equal(frase(reserveLiquidity(null, null, NOW)), '', 'sem conta de Reserva não há frase');
  assert.equal(reserveLiquidityText(null), '');
  assert.equal(reserveLiquidityText({}), '', 'payload antigo, sem o campo');
});

// A leitura por papel: a conta de Reserva é achada por ID em `contas[]`, e a
// coleta que vale é a mais ANTIGA entre os itens vinculados.
test('fetchReserveLiquidity: conta por papel, coleta mais antiga, e sem conta a liquidez é desconhecida', () => {
  const config = require('../config/config.js');
  const actualPath = require.resolve('../actual');
  const reservaPath = require.resolve('../actual/reserva.js');
  const actual = require('../actual');
  const anteriores = { contas: config.actualBudget.contas, cache: require.cache[actualPath] };
  const items = { 'item-1': { positions: [], lastSuccessAt: FRESH }, 'item-2': { positions: [], lastSuccessAt: '2026-10-07T09:00:00.000Z' } };
  /** @type {any[]} */
  let pedido = [];
  require.cache[actualPath] = /** @type {any} */ ({ id: actualPath, filename: actualPath, loaded: true, exports: {
    ...actual,
    investmentsStore: { read: () => ({ items }) },
    buildInvestmentsViewLive: (contas) => { pedido = contas; return [view('reconciled')]; },
  } });
  delete require.cache[reservaPath];
  try {
    const { fetchReserveLiquidity } = require('../actual/reserva.js');
    config.actualBudget.contas = [{ id: 'cc', rotulo: 'Conta', papel: 'corrente' },
      { id: 'res', rotulo: 'Reserva', papel: 'reserva', investimentoItemIds: ['item-1'] }];
    assert.equal(fetchReserveLiquidity(NOW).state, 'confirmed');
    assert.deepEqual(pedido.map(c => c.id), ['res'], 'só a conta de papel reserva');
    // O segundo item foi coletado há cinco dias: a leitura inteira está desatualizada.
    config.actualBudget.contas[1].investimentoItemIds = ['item-1', 'item-2'];
    assert.deepEqual([fetchReserveLiquidity(NOW).state, fetchReserveLiquidity(NOW).reason], ['partial', 'stale']);
    // Item vinculado que nunca coletou: sem data, não confirma.
    config.actualBudget.contas[1].investimentoItemIds = ['item-1', 'item-novo'];
    assert.equal(fetchReserveLiquidity(NOW).reason, 'stale');
    config.actualBudget.contas = [{ id: 'cc', rotulo: 'Conta', papel: 'corrente' }];
    assert.deepEqual([fetchReserveLiquidity(NOW).state, fetchReserveLiquidity(NOW).reason], ['unknown', 'no-account']);
  } finally {
    config.actualBudget.contas = anteriores.contas;
    if (anteriores.cache) require.cache[actualPath] = anteriores.cache; else delete require.cache[actualPath];
    delete require.cache[reservaPath];
  }
});
