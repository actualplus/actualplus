// @ts-check
'use strict';
// Tooltips de Agendamentos: composição, resultado e notas em blocos separados.
// Os produtores puros moram em web/agendamentos-model.js; a página só passa os
// fatos já calculados, e nenhum valor ausente vira zero.
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/agendamentos-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const pt = model.createForLocale(createLocaleContext('pt-BR'));
const en = model.createForLocale(createLocaleContext('en'));

/** Blocos visíveis, sem NBSP, para comparar texto. */
const blocks = text => text.replace(/\u00a0/g, ' ').split('\n\n');
const flat = text => text.replace(/\u00a0/g, ' ');
const aria = text => text.replace(/\u00a0/g, ' ').split(/\n+/).join('. ');

const rec = (kind, extra = {}) => ({ kind, interval: 1, perYear: 12, day: 15, weekday: 5, month: 6,
  weekend: null, endAfter: null, lastDate: null, ...extra });
const item = (id, extra = {}) => ({
  id, name: id, direction: 'out', pillar: 'fixed', category: null, account: null,
  recurrence: rec('monthly'), amount: 10000, approx: false, perMonth: 10000, inCost: true,
  outsideReason: null, endsThisMonth: false, countsMonthly: true, nextDate: null,
  next: { date: '2026-06-15', dueDate: '2026-06-15', status: 'upcoming', daysLate: null },
  detail: { nextDates: [], payments: [], stale: null }, ...extra,
});

test('manchete: explica o perímetro do custo mensal sem repetir valores, linhas por frequência nem total', () => {
  const data = {
    asOf: '2026-06-12', monthlyCost: 153333,
    items: [
      item('mensal', { amount: 100000, perMonth: 100000 }),
      item('semanal', { amount: 10000, perMonth: 43333, recurrence: rec('weekly', { perYear: 52 }) }),
      item('anual', { amount: 120000, perMonth: 10000, recurrence: rec('yearly', { perYear: 1, month: 1 }) }),
      item('zero', { amount: 0, perMonth: 0, recurrence: rec('monthly', { interval: 6, perYear: 2 }) }),
      item('unico', { amount: 85000, perMonth: null, countsMonthly: false, recurrence: rec('once', { perYear: 0 }) }),
      item('termina', { amount: 38990, endsThisMonth: true, countsMonthly: false }),
      item('fatura', { amount: 320000, countsMonthly: false, inCost: false,
        outsideReason: 'transferencia-entre-contas' }),
    ],
  };
  const text = flat(pt.headline(data).tooltip);
  assert.equal(text,
    'Quanto as saídas agendadas custam por mês, convertendo os demais períodos (diário, semanal, semestral, anual) para um mês. '
    + 'Um agendamento sem valor conta como zero.');
  assert.equal(pt.headline(data).excluded,
    'fora dessa conta: 1 de uma vez, 1 que termina no mês e 1 que não mexe no caixa');
  assert.doesNotMatch(text, /\(0\)|\(1\)|R\$|Mês:|Total mensal|÷ 12|× 52/);
});

test('manchete: frases de exclusão e sem valor só aparecem com contagem maior que zero, no plural', () => {
  const base = 'Quanto as saídas agendadas custam por mês, convertendo os demais períodos (diário, semanal, semestral, anual) para um mês.';
  const data = {
    asOf: '2026-06-12', monthlyCost: 0,
    items: [
      item('unico-1', { amount: 1000, countsMonthly: false, recurrence: rec('once', { perYear: 0 }) }),
      item('unico-2', { amount: 2000, countsMonthly: false, recurrence: rec('once', { perYear: 0 }) }),
      item('zero-1', { amount: 0, perMonth: 0 }),
      item('zero-2', { amount: 0, perMonth: 0 }),
    ],
  };
  const text = flat(pt.headline(data).tooltip);
  assert.equal(text, base + ' 2 agendamentos sem valor contam como zero.');
  assert.equal(pt.headline(data).excluded, 'fora dessa conta: 2 de uma vez');
  assert.doesNotMatch(text, /\(0\)|\(2\)/);

  const empty = flat(pt.headline({ asOf: '2026-06-12', items: [] }).tooltip);
  assert.equal(empty, base);
  assert.equal(pt.headline({ asOf: '2026-06-12', items: [] }).excluded, '');
  assert.doesNotMatch(empty, /\(0\)|uma vez|sem valor/);

  const enText = flat(en.headline(data).tooltip);
  assert.equal(enText,
    'What scheduled outflows cost per month, converting the other periods (daily, weekly, semi-annual, yearly) to a month. '
    + '2 schedules without an amount count as zero.');
  assert.equal(en.headline(data).excluded, 'left out of that: 2 one-time');
  assert.doesNotMatch(enText, /\(0\)|\(2\)/);

  const enEmpty = flat(en.headline({ asOf: '2026-06-12', items: [] }).tooltip);
  assert.equal(enEmpty, 'What scheduled outflows cost per month, converting the other periods (daily, weekly, semi-annual, yearly) to a month.');
  assert.doesNotMatch(enEmpty, /\(0\)|one-time|without an amount/);
});

test('valor por mês: valor base e conversão na composição; valor mensal no resultado; aproximação nas notas', () => {
  const weekly = pt.perMonthTip(item('semanal', {
    amount: 10000, perMonth: 43333, approx: true, recurrence: rec('weekly', { perYear: 52 }),
  }));
  const [composition, result, notes] = blocks(weekly);
  assert.match(composition, /^Valor base: R\$ 100,00\nConversão para mês: × 52 ÷ 12$/);
  assert.match(result, /^Valor mensal: R\$ 433,33$/);
  assert.match(notes, /Valor aproximado/);

  const monthly = blocks(pt.perMonthTip(item('mensal')));
  assert.equal(monthly.length, 2, 'mensal não ganha nota');
  assert.match(monthly[0], /Conversão para mês: o valor base já é mensal/);
  assert.match(monthly[1], /^Valor mensal: R\$ 100,00$/);
});

test('excluídos: recorte e valor não contabilizado na composição, motivo nas notas, nunca zero no lugar do valor', () => {
  const usd = pt.excludedTip(item('usd', {
    amount: 123456, perMonth: 123456, inCost: false, countsMonthly: false, outsideReason: 'conta-em-dolar',
    account: { name: 'Conta USD', currency: 'USD' },
  }));
  const [usdComposition, usdNotes] = blocks(usd);
  assert.match(usdComposition, /^Fora do custo mensal\nValor não contabilizado: US\$ 1\.234,56$/);
  assert.match(usdNotes, /conta em dólar/);
  assert.doesNotMatch(flat(usd), /R\$ 0,00/);

  const ending = pt.excludedTip(item('termina', { amount: 38990, perMonth: 38990, endsThisMonth: true, countsMonthly: false }));
  const [endingComposition, endingNotes] = blocks(ending);
  assert.match(endingComposition, /^Termina neste mês\nValor não contabilizado: R\$ 389,90$/);
  assert.match(endingNotes, /conta no agendado do mês/);

  const weeklyEnding = pt.excludedTip(item('semanal-termina', {
    amount: 10000, perMonth: 43333, endsThisMonth: true, countsMonthly: false,
    recurrence: rec('weekly', { perYear: 52 }),
  }));
  assert.match(blocks(weeklyEnding)[0], /Valor não contabilizado: R\$ 433,33$/,
    'o valor fora do custo mensal é a conversão mensal, não o valor da ocorrência');

  const once = pt.excludedTip(item('unico', {
    amount: 0, perMonth: null, countsMonthly: false, recurrence: rec('once', { perYear: 0 }),
  }));
  const [onceComposition, onceNotes] = blocks(once);
  assert.match(onceComposition, /^Agendamento de uma vez\nSem valor no Actual$/);
  assert.match(onceNotes, /não se repete/);
  assert.doesNotMatch(flat(once), /R\$ 0,00/);
});

test('barras: mês na primeira linha, pago e pendente antes do total; aria com o mesmo conteúdo', () => {
  const bars = pt.monthBars([
    { month: '2026-06', total: 5000, paid: 2000, pending: 3000 },
    { month: '2026-07', total: 10000, paid: 0, pending: 10000 },
  ]);
  const [composition, result] = blocks(bars[0].tooltip);
  assert.equal(composition, 'Mês: Jun/26\nPago: R$ 20,00\nPendente: R$ 30,00');
  assert.equal(result, 'Total do mês: R$ 50,00');
  assert.equal(aria(composition + '\n' + result), flat(bars[0].ariaLabel));

  const [julyComposition, julyResult] = blocks(bars[1].tooltip);
  assert.match(julyComposition, /^Mês: Jul\/26\nPago: R\$ 0,00\nPendente: R\$ 100,00$/,
    'mês sem pagamento explicita o zero em vez de omitir a linha');
  assert.match(julyResult, /^Total do mês: R\$ 100,00$/);
  assert.equal(aria(julyComposition + '\n' + julyResult), flat(bars[1].ariaLabel));
});

test('pilar: só o nome e, quando há exclusão, a frase das saídas fora do denominador', () => {
  const rows = pt.pillarRows({
    monthlyCost: 20000,
    byPillar: { fixed: { total: 15000, count: 3 }, investment: { total: 3000, count: 1 } },
    items: [
      item('a'), item('b'),
      item('fora-1', { inCost: false, countsMonthly: false, outsideReason: 'conta-em-dolar' }),
      item('fora-2', { endsThisMonth: true, countsMonthly: false }),
      item('entrada', { direction: 'in', pillar: 'income' }),
    ],
  });
  const plain = pt.pillarRows({
    monthlyCost: 20000,
    byPillar: { fixed: { total: 15000, count: 3 } },
    items: [item('a')],
  });
  assert.equal(plain[0].tooltip, 'Fixos');
  assert.equal(flat(rows[0].tooltip),
    'Fixos\n\n2 saídas ficam fora do custo mensal e não entram no denominador.');
  assert.doesNotMatch(flat(rows[0].tooltip), /R\$|Fatia|%|Custo mensal total/);
  assert.doesNotMatch(flat(plain[0].tooltip), /R\$|Fatia|%|Custo mensal total/);
});

test('inglês: os mesmos três blocos usam o formato e o vocabulário do shell', () => {
  const data = {
    asOf: '2026-06-12', monthlyCost: 153333,
    items: [
      item('mensal', { amount: 100000, perMonth: 100000 }),
      item('semanal', { amount: 10000, perMonth: 43333, recurrence: rec('weekly', { perYear: 52 }) }),
      item('anual', { amount: 120000, perMonth: 10000, recurrence: rec('yearly', { perYear: 1, month: 1 }) }),
      item('zero', { amount: 0, perMonth: 0, recurrence: rec('monthly', { interval: 6, perYear: 2 }) }),
      item('unico', { amount: 85000, perMonth: null, countsMonthly: false, recurrence: rec('once', { perYear: 0 }) }),
      item('termina', { amount: 38990, endsThisMonth: true, countsMonthly: false }),
      item('fatura', { amount: 320000, countsMonthly: false, inCost: false,
        outsideReason: 'transferencia-entre-contas' }),
    ],
  };
  assert.equal(flat(en.headline(data).tooltip),
    'What scheduled outflows cost per month, converting the other periods (daily, weekly, semi-annual, yearly) to a month. '
    + 'A schedule without an amount counts as zero.');
  assert.equal(en.headline(data).excluded,
    'left out of that: 1 one-time, 1 ending this month, and 1 not affecting cash');

  const bars = en.monthBars([{ month: '2026-06', total: 5000, paid: 2000, pending: 3000 }]);
  assert.equal(blocks(bars[0].tooltip)[0], 'Month: Jun/26\nPaid: R$ 20.00\nPending: R$ 30.00');
  assert.equal(blocks(bars[0].tooltip)[1], 'Total for the month: R$ 50.00');

  const rows = en.pillarRows({
    monthlyCost: 20000, byPillar: { fixed: { total: 15000, count: 3 } },
    items: [item('a'), item('b'), item('fora', { inCost: false, countsMonthly: false })],
  });
  assert.equal(flat(rows[0].tooltip),
    'Fixed costs\n\n1 outflow is outside the monthly cost and does not enter the denominator.');
  const plain = en.pillarRows({
    monthlyCost: 20000, byPillar: { fixed: { total: 15000, count: 3 } }, items: [item('a'), item('b')],
  });
  assert.equal(plain[0].tooltip, 'Fixed costs');

  const usd = en.excludedTip(item('usd', {
    amount: 123456, perMonth: 123456, inCost: false, countsMonthly: false, outsideReason: 'conta-em-dolar',
    account: { name: 'Conta USD', currency: 'USD' },
  }));
  assert.match(blocks(usd)[0], /^Outside the monthly cost\nAmount not counted: US\$ 1,234\.56$/);
});

test('divergência: selo e tooltip dizem para onde o Actual avançou e qual ocorrência ficou sem pagamento', () => {
  const divergent = item('condominio', { nextDate: '2026-12-15' });
  const occurrence = { dueDate: '2026-11-15' };
  assert.equal(pt.divergenceLabel(), 'divergência');
  assert.equal(en.divergenceLabel(), 'divergence');
  assert.equal(pt.divergenceTip(divergent, occurrence),
    'O Actual avançou este agendamento para 15/12 sem pagamento registrado para 15/11.');
  assert.equal(en.divergenceTip(divergent, occurrence),
    'Actual moved this schedule to Dec 15 without a recorded payment for Nov 15.');
});

test('divergência: ocorrência mensal sem dueDate usa a data da ocorrência no selo', () => {
  const divergent = item('condominio', { nextDate: '2026-12-15' });
  assert.equal(pt.divergenceTip(divergent, { date: '2026-11-16' }),
    'O Actual avançou este agendamento para 15/12 sem pagamento registrado para 16/11.');
  assert.equal(en.divergenceTip(divergent, { date: '2026-11-16' }),
    'Actual moved this schedule to Dec 15 without a recorded payment for Nov 16.');
});
