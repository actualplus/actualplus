'use strict';
// web/agendamentos-model.js: agrupamento, ordem e textos da página Agendamentos.
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../web/agendamentos-model.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const rec = (kind, extra = {}) => ({ kind, interval: 1, perYear: 12, day: 15, weekday: 5, month: 4,
  weekend: null, endAfter: null, lastDate: null, ...extra });
const item = (id, extra = {}) => ({
  id, name: id, direction: 'out', pillar: 'fixed', category: null, account: null,
  recurrence: rec('monthly'), amount: 10000, approx: false, perMonth: 10000, inCost: true,
  outsideReason: null, endsThisMonth: false, countsMonthly: true,
  next: { date: '2026-06-15', dueDate: '2026-06-15', status: 'upcoming', daysLate: null },
  detail: { nextDates: [], payments: [], stale: null }, ...extra,
});

test('grupo de periodicidade: mensal, semanal (e diário), a cada N meses, anual e uma vez', () => {
  assert.equal(Model.groupKey(rec('monthly')), 'monthly');
  assert.equal(Model.groupKey(rec('weekly')), 'weekly');
  assert.equal(Model.groupKey(rec('daily')), 'weekly');
  assert.equal(Model.groupKey(rec('monthly', { interval: 6 })), 'months-6');
  assert.equal(Model.groupKey(rec('monthly', { interval: 12 })), 'yearly');
  assert.equal(Model.groupKey(rec('yearly')), 'yearly');
  assert.equal(Model.groupKey(rec('once')), 'once');
  assert.deepEqual(['months-2', 'months-3', 'months-6', 'months-5'].map(key => Model.groupLabel(key)),
    ['Bimestrais', 'Trimestrais', 'Semestrais', 'A cada 5 meses']);
  assert.equal(Model.groupLabel('weekly', true), 'Diários e semanais');
});

test('conversão para um mês em texto curto', () => {
  assert.equal(Model.conversionText({ perYear: 12 }), '');
  assert.equal(Model.conversionText({ perYear: 52 }), '× 52 ÷ 12');
  assert.equal(Model.conversionText({ perYear: 2 }), '÷ 6');
  assert.equal(Model.conversionText({ perYear: 1 }), '÷ 12');
  assert.equal(Model.conversionText({ perYear: 0 }), '');
});

test('quando repete: dia do mês, dia da semana, meses do ano e uma vez', () => {
  assert.equal(Model.repeatText(rec('monthly')), 'todo dia 15');
  assert.equal(Model.repeatText(rec('monthly', { day: -1 })), 'todo último dia');
  assert.equal(Model.repeatText(rec('weekly')), 'toda sexta');
  assert.equal(Model.repeatText(rec('weekly', { weekday: 6 })), 'todo sábado');
  assert.equal(Model.repeatText(rec('weekly', { interval: 2 })), 'a cada 2 semanas · sexta');
  assert.equal(Model.repeatText(rec('monthly', { interval: 6, day: 20, month: 10 })), 'abr e out · dia 20');
  assert.equal(Model.repeatText(rec('monthly', { interval: 3, day: 5, month: 2 })), 'a cada 3 meses · dia 5');
  assert.equal(Model.repeatText(rec('yearly', { day: 20, month: 1 })), '20 de jan');
  assert.equal(Model.repeatText(rec('once')), 'uma vez');
});

test('próxima data com o ano só quando é outro ano; término em poucas palavras', () => {
  assert.equal(Model.nextText('2026-06-15'), 'seg 15/06');
  assert.equal(Model.nextText('2027-01-20'), 'qua 20/01/2027');
  assert.equal(Model.endText({ lastDate: '2027-06-30' }, false), 'até jun/27');
  assert.equal(Model.endText({ lastDate: '2026-06-25' }, true), 'termina em 25/06');
  assert.equal(Model.endText({ lastDate: null }, false), '');
});

test('regra por extenso: fim de semana para antes ou depois, valor aproximado e término', () => {
  const after = Model.ruleText(item('a', { approx: true, amount: 68000, recurrence: rec('monthly', { weekend: 'after' }) }));
  assert.match(after, /^Todo mês, no dia 15\. Quando a data cai em fim de semana ou feriado bancário, vai para o dia útil seguinte\./);
  assert.match(after, /valor perto de R\$\s680,00\./);
  assert.match(Model.ruleText(item('b', { recurrence: rec('monthly', { weekend: 'before' }) })), /dia útil anterior/);
  assert.match(Model.ruleText(item('c', { recurrence: rec('monthly', { lastDate: '2027-06-30' }) })), /última data possível é 30\/06\/2027/);
  assert.equal(Model.ruleText(item('d', { recurrence: rec('weekly') })), 'Toda sexta.');
  assert.equal(Model.ruleText(item('e', { recurrence: rec('yearly', { day: 20, month: 1 }) })), 'Uma vez por ano, em 20 de janeiro.');
});

test('aviso de valor desatualizado diz o lado, a média e a porcentagem', () => {
  assert.match(Model.staleText({ direction: 'up', average: 71500, ratio: 0.0515 }),
    /^Os 3 últimos pagamentos vieram acima do agendado: média de R\$\s715,00, \+5,1%\./);
  assert.match(Model.staleText({ direction: 'down', average: 60000, ratio: -0.1 }), /abaixo do agendado.*−10%/);
  assert.equal(Model.staleText(null), '');
});

test('grupos: filtro, ordem fixa e soma por mês só do que entra no custo', () => {
  const items = [
    item('anual', { recurrence: rec('yearly', { perYear: 1 }), perMonth: 1000 }),
    item('mensal', { perMonth: 10000 }),
    item('termina', { perMonth: 5000, endsThisMonth: true, countsMonthly: false }),
    item('salario', { direction: 'in', pillar: 'income', perMonth: 900000 }),
    item('semanal', { recurrence: rec('weekly', { perYear: 52 }), perMonth: 43333 }),
  ];
  const out = Model.groups(items, 'out');
  assert.deepEqual(out.map(group => group.key), ['monthly', 'weekly', 'yearly']);
  assert.equal(out[0].perMonth, 10000, 'o que termina no mês fica fora da soma do grupo');
  assert.equal(out[0].items.length, 2);
  assert.deepEqual(Model.groups(items, 'in').map(group => group.items.map(i => i.id)), [['salario']]);
  assert.equal(Model.groups(items, 'all').reduce((sum, group) => sum + group.items.length, 0), 5);
  assert.deepEqual(Model.filterCounts(items), { out: 4, in: 1, all: 5 });
});

test('pilares na ordem do app, só os que têm valor, com a fatia do custo', () => {
  const rows = Model.pillarRows({ monthlyCost: 20000, byPillar: {
    other: { total: 2000, count: 1 }, fixed: { total: 15000, count: 3 }, investment: { total: 3000, count: 1 },
  } });
  assert.deepEqual(rows.map(row => row.key), ['fixed', 'investment', 'other']);
  assert.equal(rows[0].shareText, '75%');
  assert.equal(rows[0].tooltip, 'Fixos');
  assert.equal(Model.pillarLabel('savings'), 'Reserva');
  assert.equal(Model.pillarLabel('income'), 'Entrada');
});

test('periodicidade do card e as notas do que fica fora da soma', () => {
  const freq = Model.frequencyRows([
    item('mensal', { perMonth: 10000 }),
    item('termina', { amount: 38990, endsThisMonth: true, countsMonthly: false, recurrence: rec('monthly', { lastDate: '2026-06-25' }) }),
    item('unico', { amount: 85000, perMonth: null, countsMonthly: false, recurrence: rec('once', { perYear: 0 }) }),
    item('fatura', { amount: 320000, inCost: false, countsMonthly: false, outsideReason: 'transferencia-entre-contas' }),
  ]);
  assert.deepEqual(freq.rows.map(row => [row.key, row.count, row.total]), [['monthly', 1, 10000]]);
  const notes = Model.costNotes(freq);
  assert.equal(notes.length, 3);
  assert.match(notes[0], /^Um agendamento termina neste mês \(R\$\s389,90\)/);
  assert.match(notes[1], /^Um agendamento não mexe no caixa \(R\$\s3\.200,00/);
  assert.match(notes[2], /^Um agendamento de uma vez \(R\$\s850,00\) não se repete e fica fora da soma\.$/);
  const many = Model.costNotes({ ending: { count: 3, total: 100 }, outside: { count: 0, total: 0 }, once: { count: 0, total: 0 } });
  assert.match(many[0], /^3 agendamentos terminam neste mês \(R\$\s1,00\) e ficam fora da soma\.$/);
});

test('barras dos 12 meses: altura relativa ao maior, mês atual e pico', () => {
  const bars = Model.monthBars([
    { month: '2026-06', total: 5000, paid: 2000, pending: 3000 },
    { month: '2026-07', total: 10000, paid: 0, pending: 10000 },
  ]);
  assert.deepEqual(bars.map(bar => [bar.heightPct, bar.current, bar.peak, bar.label]),
    [['50.0%', true, false, 'Jun'], ['100.0%', false, true, 'Jul']]);
  assert.match(bars[0].tooltip, /^Mês: Jun\/26\nPago: R\$\s20,00\nPendente: R\$\s30,00\n\nTotal do mês: R\$\s50,00$/);
  const cap = Model.monthsCaption(bars);
  assert.deepEqual([cap.currentLabel, cap.peakLabel, cap.current, cap.peak], ['junho', 'jul/26', 5000, 10000]);
  const own = Model.monthsCaption(Model.monthBars([
    { month: '2026-10', total: 9000, paid: 0, pending: 9000 }, { month: '2026-11', total: 5000, paid: 0, pending: 5000 },
  ]));
  assert.equal(own.peakLabel, '', 'o pico não repete o mês em andamento');
});

test('pagamentos da ficha: diferença para o agendado e o selo do lado', () => {
  const rows = Model.paymentRows({ amount: 68000, detail: { payments: [
    { date: '2026-05-15', amount: -71400 }, { date: '2026-04-15', amount: -68000 }, { date: '2026-03-16', amount: -66000 },
  ] } });
  assert.deepEqual(rows.map(row => [row.date, row.kind]), [['15/05', 'up'], ['15/04', ''], ['16/03', 'down']]);
  assert.match(rows[0].diff, /^\+R\$\s34,00$/);
  assert.equal(rows[1].diff, 'igual');
  assert.match(rows[2].diff, /^−R\$\s20,00$/);
});

test('motivo de ficar fora do custo e a nota da data movida pelo fim de semana', () => {
  assert.match(Model.excludedText(item('a', { inCost: false, outsideReason: 'conta-em-dolar' })), /conta em dólar/);
  assert.match(Model.excludedText(item('b', { perMonth: null })), /de uma vez/);
  assert.match(Model.excludedText(item('c', { endsThisMonth: true })), /Termina neste mês/);
  assert.equal(Model.dateNote({ date: '2026-08-17', nominal: '2026-08-15' }), 'segunda · 15/08 é sábado');
  assert.equal(Model.dateNote({ date: '2026-07-15', nominal: null }), 'quarta');
});

test('manchete: conta só as saídas que entram no custo e nomeia o mês', () => {
  const head = Model.headline({ asOf: '2026-06-12', items: [
    item('a'), item('b', { countsMonthly: false }), item('c', { direction: 'in' }),
  ] });
  assert.equal(head.count, 1);
  assert.equal(head.label, 'custo mensal agendado');
  assert.match(head.context, /depois de junho/);
  assert.equal(head.tooltip,
    'Quanto as saídas agendadas custam por mês, convertendo os demais períodos (diário, semanal, semestral, anual) para um mês.');
  assert.doesNotMatch(head.tooltip, /\(0\)|uma vez|sem valor/);
});

test('grupos do mês: ocorrências, ordem, filtro e somas por direção sem misturar', () => {
  const items = [item('tarde'), item('cedo'), item('fora', { inCost: false }),
    item('entrada', { direction: 'in', amount: 50000 }),
    item('semanal', { recurrence: rec('weekly'), amount: 1000 }), item('ausente')];
  const occurrence = (id, day) => ({ id, date: `2026-11-${day}`, status: 'upcoming', daysLate: null });
  const months = [{ month: '2026-11', total: 22000, occurrences: [
    occurrence('tarde', '20'), occurrence('semanal', '09'), occurrence('cedo', '02'),
    occurrence('fora', '04'), occurrence('entrada', '05'), occurrence('semanal', '16'),
  ] }];
  const out = Model.monthGroups(items, months, '2026-11', 'out');
  assert.deepEqual(out[0].items.map(i => i.id), ['cedo', 'fora', 'tarde']);
  assert.equal(out.reduce((sum, g) => sum + g.monthTotal, 0), months[0].total);
  assert.deepEqual(out[1].items[0].monthDates.map(o => o.date), ['2026-11-09', '2026-11-16']);
  const income = Model.monthGroups(items, months, '2026-11', 'in');
  assert.equal(income[0].monthTotal, 50000);
  const all = Model.monthGroups(items, months, '2026-11', 'all');
  assert.equal(all[0].monthTotal, 20000);
  assert.equal(all[0].monthIncome, 50000);
  assert.deepEqual(Model.monthFilterCounts(items, months, '2026-11'), { out: 4, in: 1, all: 5 });
  assert.deepEqual(Model.monthGroups(items, months, '2026-12', 'all'), []);
  assert.deepEqual(Model.monthFilterCounts(items, months, '2026-12'), { out: 0, in: 0, all: 0 });
  assert.equal('monthDates' in items[0], false, 'cadastro não é alterado');
});

test('mês escolhido: marcação, legenda, título, coluna e estados das datas', () => {
  const bars = Model.monthBars([
    { month: '2026-10', total: 5000, paid: 0, pending: 5000 },
    { month: '2026-11', total: 9000, paid: 2000, pending: 7000 },
  ], '2026-11');
  assert.deepEqual(bars.map(b => b.selected), [false, true]);
  assert.match(bars[1].ariaLabel, /^Mês: Nov\/26\. Pago: R\$\s20,00\. Pendente: R\$\s70,00\. Total do mês: R\$\s90,00$/);
  const cap = Model.monthsCaption(bars, '2026-11');
  assert.deepEqual([cap.currentLabel, cap.current, cap.peakLabel, cap.paid, cap.pending], ['novembro', 9000, '', 2000, 7000]);
  assert.equal(Model.monthTitle('2026-11'), 'Agendamentos em novembro');
  assert.equal(Model.monthColumnLabel('2026-11'), 'Em nov');
  assert.equal(Model.monthDatesText([{ date: '2026-11-03', status: 'upcoming' }]), '3');
  assert.equal(Model.monthDatesText([
    { date: '2026-11-03', status: 'paid' }, { date: '2026-11-10', status: 'overdue', daysLate: 1 },
    { date: '2026-11-17', status: 'today' }, { date: '2026-11-24', status: 'upcoming' },
  ]), '3 pago, 10 1 dia, 17 hoje, 24');
});

test('ocorrência pulada aparece no mês, mas não soma como desembolso', () => {
  const pulada = item('pulada');
  const months = [{ month: '2026-11', total: 10000, occurrences: [
    { id: 'pulada', date: '2026-11-03', status: 'skipped', daysLate: null },
    { id: 'pulada', date: '2026-11-17', status: 'paid', daysLate: null },
  ] }];
  assert.equal(Model.monthDatesText(months[0].occurrences), '3 pulada, 17 pago');
  const groups = Model.monthGroups([pulada], months, '2026-11', 'out');
  assert.equal(groups[0].monthTotal, 10000, 'só a paga entra no total');
  assert.equal(Model.monthFilterCounts([pulada], months, '2026-11').out, 1);
});

test('por mês repetido: só nas mensais em que nenhum contado difere do valor', () => {
  const monthly = { kind: 'monthly', interval: 1 };
  const same = { countsMonthly: true, amount: 100, perMonth: 100, recurrence: monthly };
  const split = { ...same, perMonth: 90 };
  const out = { ...same, countsMonthly: false, perMonth: null };
  assert.equal(Model.perMonthRedundant({ key: 'monthly', items: [same, out] }), true);
  assert.equal(Model.perMonthRedundant({ key: 'monthly', items: [same, split] }), false);
  assert.equal(Model.perMonthRedundant({ key: 'weekly', items: [same] }), false);
});

test('escala dos 12 meses: o maior mês em forma compacta; tudo zero não tem escala', () => {
  assert.match(Model.monthScale([{ total: 0 }, { total: 1643377 }]), /^R\$\s16,4\smil$/);
  assert.equal(Model.monthScale([{ total: 0 }, { total: 0 }]), '');
  assert.equal(Model.monthScale([]), '');
});

test('pager: página maior quando pedida', () => {
  assert.equal(Model.pager(37, 0, Model.DESKTOP_PAGE_SIZE), null);
  assert.equal(Model.pager(60, 1, 50).status, '51–60 de 60');
});

test('pager: sem controles até 20; páginas, intervalo e limites a partir de 21', () => {
  assert.equal(Model.pager(0, 0), null);
  assert.equal(Model.pager(20, 0), null);
  assert.deepEqual(Model.pager(45, 0), { page: 0, last: 2, from: 1, to: 20, status: '1–20 de 45' });
  assert.deepEqual(Model.pager(45, 2), { page: 2, last: 2, from: 41, to: 45, status: '41–45 de 45' });
  assert.equal(Model.pager(45, 9).page, 2, 'página além do fim é presa na última');
  assert.equal(Model.pager(45, -1).page, 0, 'página negativa vira a primeira');
  assert.equal(Model.pager(21, 1).status, '21–21 de 21');
});

const pay = (...cents) => ({ detail: { nextDates: [], stale: null,
  payments: cents.map((amount, i) => ({ date: `2026-0${5 - i}-10`, amount })) } });

test('média paga: omitida com 0 ou 1 pagamento', () => {
  assert.equal(Model.averagePaid(item('a', pay())), null);
  assert.equal(Model.averagePaid(item('a', pay(-12000))), null);
});

test('média paga: média do valor absoluto, diferença e selo no padrão da tabela', () => {
  const up = Model.averagePaid(item('a', { amount: 10000, ...pay(-12000, -11000, -13000) }));
  assert.equal(up.average, 12000);
  assert.equal(up.count, 3);
  assert.equal(up.label, 'Média paga · últimos 3 pagamentos');
  assert.equal(up.text.replace(/ /g, ' '), 'R$ 120,00');
  assert.equal(up.diff.replace(/ /g, ' '), '+R$ 20,00');
  assert.equal(up.kind, 'up');
  const down = Model.averagePaid(item('a', { amount: 10000, ...pay(-9000, -8000) }));
  assert.equal(down.average, 8500);
  assert.equal(down.diff.replace(/ /g, ' '), '−R$ 15,00');
  assert.equal(down.kind, 'down');
  // Pagamento positivo (estorno de sinal) entra pelo valor absoluto, como na tabela.
  assert.equal(Model.averagePaid(item('a', { amount: 10000, ...pay(12000, -10000) })).average, 11000);
});

test('média paga: igual ao agendado não tem selo de direção', () => {
  const same = Model.averagePaid(item('a', { amount: 10000, ...pay(-9000, -11000) }));
  assert.equal(same.average, 10000);
  assert.equal(same.diff, 'igual');
  assert.equal(same.kind, '');
});

test('média paga: USD preserva a moeda e o tooltip diz quais pagamentos entram', () => {
  const usd = Model.averagePaid(item('a', { amount: 2000, account: { name: 'Conta USD', currency: 'USD' }, ...pay(-2500, -2600) }));
  assert.match(usd.text.replace(/ /g, ' '), /^US\$ 25[.,]50$/);
  assert.match(usd.diff, /^\+US\$/);
  const flat = usd.tooltip.replace(/ /g, ' ');
  assert.match(flat, /2 vinculados listados na tabela, de 10\/04\/2026 a 10\/05\/2026/);
  assert.match(flat, /Valor agendado/);
});

test('pular: só agendamento recorrente com próxima ocorrência pendente', () => {
  assert.deepEqual(Model.skipTarget(item('conta', { name: 'Conta' })), { id: 'conta', name: 'Conta', date: '2026-06-15' });
  assert.equal(Model.skipTarget(item('u', { recurrence: rec('once') })), null, 'data única não tem próxima data');
  assert.equal(Model.skipTarget(item('s', { next: null })), null, 'sem próxima data');
  assert.equal(Model.skipTarget(item('p', { next: { date: '2026-06-15', dueDate: '2026-06-15', status: 'paid', daysLate: null } })), null);
  const late = item('l', { next: { date: '2026-06-12', dueDate: '2026-06-10', status: 'overdue', daysLate: 2 } });
  assert.equal(Model.skipTarget(late).date, '2026-06-10', 'a data enviada é a da ocorrência, não a de hoje');
});

const split = (id, extra = {}) => item(id, { pillar: 'other', perMonth: 10001, costAmount: 10001,
  amount: 10001, pillarShares: [{ pillar: 'fixed', share: 1 / 3 }, { pillar: 'savings', share: 2 / 3 }],
  ...extra });
const ids = groups => groups.flatMap(group => group.items.map(i => i.id)).sort();
const total = (groups, key = 'perMonth') => groups.reduce((sum, group) => sum + group[key], 0);

test('pilar: o dividido aparece nos dois e a soma dos grupos fecha com a linha do pilar', () => {
  const items = [split('dividido'), item('fixa', { perMonth: 5000 }),
    item('anual', { recurrence: rec('yearly', { perYear: 1 }), perMonth: 700, pillar: 'savings' }),
    item('salario', { direction: 'in', pillar: 'income' })];
  // 10001/3 = 3333,67: o último pilar leva o resto, como o servidor.
  assert.deepEqual(ids(Model.groups(items, 'out', 'fixed')), ['dividido', 'fixa']);
  assert.equal(total(Model.groups(items, 'out', 'fixed')), 3334 + 5000);
  assert.deepEqual(ids(Model.groups(items, 'all', 'savings')), ['anual', 'dividido']);
  assert.equal(total(Model.groups(items, 'all', 'savings')), 6667 + 700);
  assert.deepEqual(ids(Model.groups(items, 'out', 'other')), [], 'o pai do split não vira Outros');
  assert.equal(Model.groups(items, 'out', 'fixed')[0].items[0].perMonth, 10001, 'linha cheia');
  assert.equal(total(Model.groups(items, 'out')), 15701, 'sem pilar nada muda');
});

test('pilar: saída fora do custo mensal aparece sem somar', () => {
  const items = [item('fixa'),
    item('unica', { recurrence: rec('once', { perYear: 0 }), perMonth: null, countsMonthly: false }),
    item('fim', { endsThisMonth: true, countsMonthly: false }),
    item('transferencia', { inCost: false, countsMonthly: false }),
    item('reserva', { pillar: 'savings' })];
  const groups = Model.groups(items, 'out', 'fixed');
  assert.deepEqual(ids(groups), ['fim', 'fixa', 'transferencia', 'unica']);
  assert.equal(total(groups), 10000);
});

test('pilar com mês: a mesma proporção sobre as ocorrências, e contagens seguem o pilar', () => {
  const items = [split('dividido'), item('fixa'), item('salario', { direction: 'in', pillar: 'income' })];
  const occurrence = (id, day, status = 'upcoming') => ({ id, date: `2026-07-${day}`, status });
  const months = [{ month: '2026-07', occurrences: [occurrence('dividido', '01'),
    occurrence('dividido', '08'), occurrence('dividido', '15', 'skipped'),
    occurrence('salario', '05')] }];
  const fixed = Model.monthGroups(items, months, '2026-07', 'all', 'fixed');
  assert.deepEqual(ids(fixed), ['dividido']);
  assert.equal(total(fixed, 'monthTotal'), 6667);
  assert.equal(total(fixed, 'monthIncome'), 0);
  assert.equal(total(Model.monthGroups(items, months, '2026-07', 'out', 'savings'), 'monthTotal'),
    20002 - 6667);
  assert.deepEqual(Model.monthFilterCounts(items, months, '2026-07', 'fixed'),
    { out: 1, in: 0, all: 1 });
  assert.deepEqual(Model.filterCounts(items, 'savings'), { out: 1, in: 0, all: 1 });
});

test('pilar: o vazio diz o pilar, com e sem mês', () => {
  assert.equal(Model.emptyText('out', null, 'guiltFree'), 'Nenhuma saída de Gasto livre.');
  assert.equal(Model.emptyText('all', '2026-07', 'fixed'), 'Nenhuma saída de Fixos em julho.');
});
