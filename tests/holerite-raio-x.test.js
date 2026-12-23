'use strict';
// Holerite: raio-x do salário (do bruto ao líquido), conferência do líquido contra o crédito no extrato
// e previsão do salário. Fixtures fictícias.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../actual/holerite.js');
const { salaryXray } = require('../actual/holerite-raio-x.js');
const { checkNetCredits, payslipCreditAlerts } = require('../actual/holerite-conferencia.js');
const { salaryForecast, abonoForecasts, includedAbonoMonths, applyPayslipSalary, applyPayslipAbono } = require('../actual/holerite-previsao.js');
const { emBanco } = require('./_documentos.js');

const mensal = extra => ({ ...JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8')), ...extra });
/** Demonstrativo separado de abono (fictício): um vencimento sem descontos. */
const abono = extra => ({
  ...mensal({ tipo: 'outro', competencia: '2026-11', disponibilidade: '2026-11-25',
    rubricas: [rub('9001', 'ABONO EXEMPLO', 'vencimento', 100000, 'provento')],
    totalVencimentos: 100000, totalDescontos: 0, liquido: 100000, ...extra }),
  parcela: null,
});
const LOANS = [{ id: 'c1', rotulo: 'Consignado' }];
const tmpStore = () => H.createPayslipStore(emBanco(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'holerite-rx-')), 'holerites.json')));
const confirmAll = doc => Object.fromEntries(doc.rubricas.map(r =>
  [r.codigo, { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }]));
const save = (store, doc) => H.applyPayslip({ doc, choices: confirmAll(doc), store, loans: LOANS });
const rub = (codigo, descricao, tipo, valor, natureza) =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });

const block = (xray, key) => xray.sections[0].blocks.find(b => b.key === key);

// ─── raio-x ──────────────────────────────────────────────────────────────────

test('raio-x: do bruto ao líquido em blocos por natureza, com valor e % do bruto', () => {
  const store = tmpStore();
  save(store, mensal());
  const xray = salaryXray(store.read(), '2026-09');
  const [section] = xray.sections;
  assert.equal(section.tipo, 'mensal');
  assert.equal(section.gross, 900000);
  assert.equal(section.net, 480000);
  assert.deepEqual(section.blocks.map(b => [b.key, b.value]), [
    ['imposto', 210000], ['previdencia', 50000], ['consignado', 150000], ['outro', 10000],
  ]);
  assert.equal(block(xray, 'imposto').pct, 210000 / 900000);
  assert.equal(section.blocks.reduce((s, b) => s + b.value, 0) + section.net, section.gross);
});

test('raio-x: compensacao fica fora do bruto e dos blocos', () => {
  const store = tmpStore();
  const doc = mensal({ rubricas: [
    rub('0001', 'SALARIO', 'vencimento', 800000, 'provento'),
    rub('0100', 'Gratif. férias reav.', 'vencimento', 100000, 'compensacao'),
    rub('1100', 'Desc. gratif. férias', 'desconto', 100000, 'compensacao'),
    rub('1001', 'INSS', 'desconto', 90000, 'imposto'),
  ], totalVencimentos: 900000, totalDescontos: 190000, liquido: 710000 });
  save(store, doc);
  const [section] = salaryXray(store.read(), '2026-09').sections;
  assert.equal(section.gross, 800000);
  assert.deepEqual(section.blocks.map(b => b.key), ['imposto']);
});

test('raio-x: férias, 13º e PLR aparecem como blocos separados no mês em que existirem', () => {
  const store = tmpStore();
  save(store, mensal());
  save(store, mensal({ tipo: 'plr', rubricas: [
    rub('0900', 'Participação Resultados', 'vencimento', 1000000, 'provento'),
    rub('1900', 'IRRF s/ PR', 'desconto', 150000, 'imposto'),
  ], totalVencimentos: 1000000, totalDescontos: 150000, liquido: 850000, saldosRodape: [] }));
  const xray = salaryXray(store.read(), '2026-09');
  assert.deepEqual(xray.sections.map(s => s.tipo), ['mensal', 'plr']);
  assert.equal(xray.sections[1].net, 850000);
  assert.equal(xray.sections[1].gross, 1000000);
});

test('raio-x: variação por rubrica contra o mensal anterior, no bloco e na rubrica', () => {
  const store = tmpStore();
  save(store, mensal({ competencia: '2026-08' }));
  const next = mensal({ competencia: '2026-09' });
  next.rubricas = next.rubricas.map(r => (r.codigo === '0002' ? { ...r, valor: 130000 } : r))
    .concat(rub('0003', 'GRATIFICACAO', 'vencimento', 20000, 'provento'));
  next.totalVencimentos = 950000; next.liquido = 530000;
  save(store, next);
  const xray = salaryXray(store.read(), '2026-09');
  assert.equal(xray.previousMonth, '2026-08');
  assert.deepEqual(xray.sections[0].changes, [
    { codigo: '0002', descricao: 'ADICIONAL EXEMPLO', natureza: 'provento', previous: 100000, current: 130000, difference: 30000 },
    { codigo: '0003', descricao: 'GRATIFICACAO', natureza: 'provento', previous: 0, current: 20000, difference: 20000 },
  ]);
  assert.equal(block(xray, 'imposto').changes.length, 0);
  assert.equal(xray.sections[0].blocks.length, 4);
});

test('raio-x: com um só mensal não há variação; mês sem holerite devolve null', () => {
  const store = tmpStore();
  save(store, mensal());
  const xray = salaryXray(store.read(), '2026-09');
  assert.equal(xray.previousMonth, null);
  assert.deepEqual(xray.sections[0].changes, []);
  assert.equal(salaryXray(store.read(), '2026-01'), null);
});

test('raio-x: a troca de natureza por código muda os blocos sem reimportar', () => {
  const store = tmpStore();
  save(store, mensal());
  H.updateNature({ store, codigo: '3001', natureza: 'previdencia', loans: LOANS });
  assert.equal(block(salaryXray(store.read(), '2026-09'), 'previdencia').value, 60000);
});

test('raio-x: a seção lista todas as rubricas com bloco, referência e sinal, compensação inclusive', () => {
  const store = tmpStore();
  const doc = mensal({ rubricas: [
    { ...rub('0001', 'SALARIO', 'vencimento', 800000, 'provento'), referencia: '30,00' },
    rub('0100', 'Gratif. férias reav.', 'vencimento', 100000, 'compensacao'),
    rub('1100', 'Desc. gratif. férias', 'desconto', 100000, 'compensacao'),
    rub('1001', 'INSS', 'desconto', 90000, 'imposto'),
    rub('1002', 'Contribuição oficial', 'desconto', 20000, 'contribuicao'),
  ], totalVencimentos: 900000, totalDescontos: 210000, liquido: 690000 });
  save(store, doc);
  const [section] = salaryXray(store.read(), '2026-09').sections;
  assert.deepEqual(section.rubricas.map(r => [r.codigo, r.tipo, r.block, r.valor]), [
    ['0001', 'vencimento', 'provento', 800000],
    ['0100', 'vencimento', 'compensacao', 100000],
    ['1100', 'desconto', 'compensacao', 100000],
    ['1001', 'desconto', 'imposto', 90000],
    ['1002', 'desconto', 'outro', 20000],
  ]);
  assert.equal(section.rubricas[0].referencia, '30,00');
  assert.equal(section.rubricas[0].natureza, 'provento');
});

// ─── conferência do líquido ─────────────────────────────────────────────────

const credit = (id, date, amount, extra = {}) => ({ id, date, amount, accountId: 'acc-a', categoryId: 'cat-sal', ...extra });
const SALARY = new Set(['cat-sal']);
const holerite = extra => ({ ...mensal(), disponibilidade: '2026-09-30', bancoCredito: '033', ...extra });
const run = (payslips, credits, extra = {}) => checkNetCredits({
  payslips, credits, salaryCategoryIds: SALARY, banks: {}, today: '2026-10-20', ...extra,
});

test('conferência: crédito de salário igual ao líquido (mensal, categoria de receita recorrente) bate', () => {
  const [item] = run([holerite()], [credit('t1', '2026-09-30', 480000)]);
  assert.equal(item.status, 'ok');
  assert.equal(item.credit.id, 't1');
});

test('conferência: tolerância padrão de R$ 1,00 e fora dela é divergência com a diferença', () => {
  assert.equal(run([holerite()], [credit('t1', '2026-09-30', 480100)])[0].status, 'ok');
  const [item] = run([holerite()], [credit('t1', '2026-09-30', 480101)]);
  assert.equal(item.status, 'divergent');
  assert.equal(item.difference, 101);
});

test('conferência: tolerância configurável', () => {
  assert.equal(run([holerite()], [credit('t1', '2026-09-30', 479000)], { toleranceCents: 1000 })[0].status, 'ok');
});

test('conferência: janela de ±3 dias em torno da disponibilidade', () => {
  assert.equal(run([holerite()], [credit('t1', '2026-10-03', 480000)])[0].status, 'ok');
  assert.equal(run([holerite()], [credit('t1', '2026-09-27', 480000)])[0].status, 'ok');
  assert.equal(run([holerite()], [credit('t1', '2026-10-04', 480000)])[0].status, 'missing');
});

test('conferência: mensal só considera crédito na categoria de salário', () => {
  const [item] = run([holerite()], [credit('t1', '2026-09-30', 480000, { categoryId: 'cat-outra' })]);
  assert.equal(item.status, 'missing');
});

test('conferência: outros tipos casam por data e valor, em qualquer categoria', () => {
  const plr = holerite({ tipo: 'plr', liquido: 850000, disponibilidade: '2026-09-15' });
  const [item] = run([plr], [credit('t1', '2026-09-15', 850000, { categoryId: null })]);
  assert.equal(item.status, 'ok');
});

test('conferência: entre vários créditos na janela vale o de valor mais próximo', () => {
  const [item] = run([holerite()], [credit('t1', '2026-09-29', 100000), credit('t2', '2026-09-30', 479950)]);
  assert.equal(item.credit.id, 't2');
  assert.equal(item.status, 'ok');
});

test('conferência: um crédito confere no máximo um holerite (sem crédito dividido entre dois)', () => {
  const plr = holerite({ tipo: 'plr', disponibilidade: '2026-09-30' });
  const oneCredit = [credit('t1', '2026-09-30', 480000)];
  const items = run([holerite(), plr], oneCredit);
  assert.deepEqual(items.map(i => i.status).sort(), ['missing', 'ok'],
    'mensal e PLR de mesmo valor não podem casar com o mesmo crédito');
  assert.equal(items.filter(i => i.credit?.id === 't1').length, 1);
  const twoCredits = run([holerite(), plr], [credit('t1', '2026-09-30', 480000), credit('t2', '2026-09-30', 480000)]);
  assert.deepEqual(twoCredits.map(i => i.status), ['ok', 'ok']);
  assert.deepEqual(twoCredits.map(i => i.credit.id).sort(), ['t1', 't2']);
});

test('conferência: atribuição maximiza os holerites casados antes da diferença de valor', () => {
  const mensal = holerite({ liquido: 480000 });
  const plr = holerite({ tipo: 'plr', liquido: 480050 });
  const credits = [credit('t1', '2026-09-30', 480050), credit('t2', '2026-09-30', 480100, { categoryId: 'cat-bonus' })];
  const items = run([mensal, plr], credits);
  assert.deepEqual(items.map(i => [i.month, i.tipo, i.status, i.credit?.id]),
    [['2026-09', 'mensal', 'ok', 't1'], ['2026-09', 'plr', 'ok', 't2']],
    'a PLR não pode consumir o único crédito de salário do mensal');
});

test('conferência: entre atribuições com o mesmo número de casados, vence a de menor diferença total', () => {
  const mensal = holerite({ liquido: 480000 });
  const plr = holerite({ tipo: 'plr', liquido: 480050 });
  const credits = [credit('t1', '2026-09-30', 480000), credit('t2', '2026-09-30', 480050)];
  const items = run([mensal, plr], credits);
  assert.deepEqual(items.map(i => i.credit?.id), ['t1', 't2']);
});

test('conferência: crédito ausente só é ausência depois que a janela fechou; antes é pendente', () => {
  assert.equal(run([holerite()], [], { today: '2026-09-30' })[0].status, 'pending');
  assert.equal(run([holerite()], [], { today: '2026-10-03' })[0].status, 'pending');
  assert.equal(run([holerite()], [], { today: '2026-10-04' })[0].status, 'missing');
  assert.equal(run([holerite()], [], { today: '2026-09-20' })[0].status, 'upcoming');
});

test('conferência: holerite sem disponibilidade não é conferido', () => {
  assert.equal(run([holerite({ disponibilidade: null })], [])[0].status, 'noDate');
});

test('conferência: o banco impresso no holerite escolhe a conta; a troca de banco no ano é respeitada', () => {
  const banks = { '033': { conta: 'acc-a' }, '104': { conta: 'acc-b' } };
  const sep = holerite({ competencia: '2026-09', bancoCredito: '033' });
  const oct = holerite({ competencia: '2026-10', bancoCredito: '104', disponibilidade: '2026-10-30' });
  const credits = [credit('t1', '2026-09-30', 480000, { accountId: 'acc-a' }),
    credit('t2', '2026-10-30', 480000, { accountId: 'acc-b' })];
  const items = run([sep, oct], credits, { banks, today: '2026-11-10' });
  assert.deepEqual(items.map(i => [i.month, i.status, i.credit?.id]), [['2026-10', 'ok', 't2'], ['2026-09', 'ok', 't1']]);
  const wrong = run([oct], [credit('t3', '2026-10-30', 480000, { accountId: 'acc-a' })], { banks, today: '2026-11-10' });
  assert.equal(wrong[0].status, 'missing', 'o crédito na conta do banco antigo não confere o holerite do banco novo');
});

test('conferência: banco sem conta mapeada aceita crédito em qualquer conta', () => {
  const [item] = run([holerite()], [credit('t1', '2026-09-30', 480000, { accountId: 'acc-z' })]);
  assert.equal(item.status, 'ok');
});

test('conferência: alertas só para divergência/ausência, sem os já emitidos e dentro do período recente', () => {
  const { alerts } = payslipCreditAlerts({
    items: run([holerite()], [credit('t1', '2026-09-30', 470000)], { today: '2026-10-10' }),
    today: '2026-10-10',
  });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].status, 'divergent');
  assert.equal(alerts[0].key, '2026-09:mensal:divergent:470000');
  const old = payslipCreditAlerts({
    items: run([holerite({ disponibilidade: '2026-03-31' })], [], { today: '2026-10-10' }), today: '2026-10-10',
  });
  assert.deepEqual(old.alerts, [], 'holerite antigo não realerta');
  const ok = payslipCreditAlerts({
    items: run([holerite()], [credit('t1', '2026-09-30', 480000)], { today: '2026-10-10' }), today: '2026-10-10',
  });
  assert.deepEqual(ok.alerts, []);
});

// ─── previsão do salário ────────────────────────────────────────────────────

test('previsão: valor e competência do último mensal, sem uma data para copiar', () => {
  const store = tmpStore();
  save(store, mensal({ competencia: '2026-08', disponibilidade: '2026-08-28' }));
  save(store, mensal({ competencia: '2026-09', disponibilidade: '2026-09-29' }));
  assert.deepEqual(salaryForecast(store.read()), {
    amount: 480000, month: '2026-09', creditMonth: '2026-09', source: 'holerite' });
});

test('previsão: sem mensal ou sem disponibilidade não há previsão pelo holerite', () => {
  assert.equal(salaryForecast(tmpStore().read()), null);
  const store = tmpStore();
  save(store, mensal({ disponibilidade: null }));
  assert.equal(salaryForecast(store.read()), null);
});

test('previsão: o valor vem do holerite e a data fica a que o agendamento calculou', () => {
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = { amount: 480000, month: '2026-09', source: 'holerite' };
  const events = [
    { id: 's1', kind: 'schedule', date: '2026-10-25', amount: 450000, categoryId: 'cat-sal', overdue: false },
    { id: 's2', kind: 'schedule', date: '2026-10-20', amount: -5000, categoryId: 'cat-x', overdue: false },
    { id: 's3', kind: 'schedule', date: '2026-10-21', amount: 450000, categoryId: 'cat-sal', overdue: true },
    { id: 'f1', kind: 'future-transaction', date: '2026-10-26', amount: 450000, categoryId: 'cat-sal' },
  ];
  const out = applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast, month: '2026-10' });
  assert.deepEqual(out[0], { ...events[0], amount: 480000, source: 'holerite', sourceMonth: '2026-09' },
    'a disponibilidade do holerite não substitui a ocorrência do agendamento');
  assert.deepEqual(out.slice(1), events.slice(1));
  assert.deepEqual(applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast: null, month: '2026-10' }), events);
});

test('previsão: sem agendamento de salário no mês não inventa uma ocorrência', () => {
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = { amount: 480000, month: '2026-09', source: 'holerite' };
  const events = [
    { id: 's1', kind: 'schedule', date: '2026-10-20', amount: -5000, categoryId: 'cat-x', overdue: false },
  ];
  assert.deepEqual(applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast, month: '2026-10' }), events);
});

test('previsão: com vários agendamentos de salário no mês, o líquido é o total do mês, não de cada um', () => {
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = { amount: 480000, month: '2026-09', source: 'holerite' };
  const events = [
    { id: 'adiantamento', kind: 'schedule', date: '2026-10-20', amount: 200000, categoryId: 'cat-sal', overdue: false },
    { id: 'restante', kind: 'schedule', date: '2026-10-30', amount: 280000, categoryId: 'cat-sal', overdue: false },
    { id: 'outra', kind: 'schedule', date: '2026-10-21', amount: -5000, categoryId: 'cat-x', overdue: false },
  ];
  const out = applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast, month: '2026-10' });
  assert.equal(out.slice(0, 2).reduce((sum, event) => sum + event.amount, 0), forecast.amount);
  assert.deepEqual(out.slice(0, 2).map(event => event.date), ['2026-10-20', '2026-10-30'],
    'o rateio mantém as datas dos agendamentos');
  assert.equal(out[0].amount, 200000);
  assert.equal(out[1].amount, 280000);
  assert.deepEqual(out.slice(0, 2).map(event => event.source), ['holerite', 'holerite']);
  assert.deepEqual(out[2], events[2]);
});

test('previsão: rateio do mês soma exatamente o líquido mesmo com arredondamento', () => {
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = { amount: 480001, month: '2026-09', source: 'holerite' };
  const events = [
    { id: 'a', kind: 'schedule', date: '2026-10-15', amount: 100000, categoryId: 'cat-sal', overdue: false },
    { id: 'b', kind: 'schedule', date: '2026-10-25', amount: 200000, categoryId: 'cat-sal', overdue: false },
    { id: 'c', kind: 'schedule', date: '2026-10-30', amount: 200001, categoryId: 'cat-sal', overdue: false },
  ];
  const out = applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast, month: '2026-10' });
  assert.equal(out.reduce((sum, event) => sum + event.amount, 0), forecast.amount);
});

test('previsão: o salário já lançado no mês sai do líquido e só o restante fica nas pendentes', () => {
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = { amount: 480000, month: '2026-09', source: 'holerite' };
  const restante = { id: 'restante', kind: 'schedule', date: '2026-10-30', amount: 280000, categoryId: 'cat-sal', overdue: false };
  const [out] = applyPayslipSalary([restante], { salaryCategoryIds: SALARY, forecast, month: '2026-10', alreadyPosted: 200000 });
  assert.deepEqual([out.amount, out.date], [280000, '2026-10-30'], 'o abatimento não mexe na data da ocorrência');
  const pair = [{ ...restante, id: 'a', date: '2026-10-20', amount: 100000 }, { ...restante, id: 'b', amount: 300000 }];
  const split = applyPayslipSalary(pair, { salaryCategoryIds: SALARY, forecast, month: '2026-10', alreadyPosted: 200000 });
  assert.equal(split.reduce((sum, event) => sum + event.amount, 0), 280000, 'o rateio fecha em líquido − lançado');
  assert.deepEqual(split.map(event => event.date), ['2026-10-20', '2026-10-30'], 'e mantém as datas');
});

test('previsão: lançado igual ou acima do líquido zera as pendentes; sem lançado, soma o líquido', () => {
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = { amount: 480000, month: '2026-09', source: 'holerite' };
  const events = [
    { id: 'a', kind: 'schedule', date: '2026-10-20', amount: 200000, categoryId: 'cat-sal', overdue: false },
    { id: 'b', kind: 'schedule', date: '2026-10-30', amount: 280000, categoryId: 'cat-sal', overdue: false },
    { id: 'x', kind: 'schedule', date: '2026-10-21', amount: -5000, categoryId: 'cat-x', overdue: false },
  ];
  for (const alreadyPosted of [480000, 600000]) {
    const out = applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast, month: '2026-10', alreadyPosted });
    assert.deepEqual(out.map(event => event.id), ['x'], 'nada de salário a projetar');
  }
  const none = applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast, month: '2026-10', alreadyPosted: 0 });
  assert.equal(none[0].amount + none[1].amount, 480000);
});

test('próximo salário da agenda leva a fonte do holerite', () => {
  const { nextSalarySchedule } = require('../actual/budget.js');
  const schedules = [{ id: 's1', name: 'Salário', date: '2026-10-29', amount: 480000, categoryId: 'cat-sal',
    overdue: false, source: 'holerite', sourceMonth: '2026-09' }];
  assert.deepEqual(nextSalarySchedule(schedules, SALARY),
    { id: 's1', name: 'Salário', date: '2026-10-29', overdue: false, source: 'holerite', sourceMonth: '2026-09' });
  assert.deepEqual(nextSalarySchedule([{ ...schedules[0], source: undefined }], SALARY),
    { id: 's1', name: 'Salário', date: '2026-10-29', overdue: false });
});

// ─── previsão do abono separado ─────────────────────────────────────────────

test('abono: só o holerite tipo outro COM rubrica de abono vira previsão, no mês do crédito', () => {
  const store = tmpStore();
  save(store, abono());
  save(store, abono({ competencia: '2026-12', disponibilidade: '2026-12-20',
    rubricas: [rub('9001', 'PRÊMIO EXEMPLO', 'vencimento', 70000, 'provento')],
    totalVencimentos: 70000, liquido: 70000 }));
  assert.deepEqual(abonoForecasts(store.read()), [
    { amount: 100000, month: '2026-11', creditMonth: '2026-11', source: 'holerite' },
  ], 'o outro sem abono fica de fora; a competência viaja como fonte do valor');
});

test('abono: substitui só a ocorrência pendente correspondente e preserva a data do agendamento', () => {
  /** @type {import('../actual/holerite-previsao.js').AbonoForecast[]} */
  const forecasts = [{ amount: 100000, month: '2026-11', creditMonth: '2026-11', source: 'holerite' }];
  const names = new Map([['salario', 'Salário'], ['abono', 'Abono'], ['conta', 'Condomínio']]);
  const events = [
    { id: 'salario', kind: 'schedule', date: '2026-11-25', amount: 450000, categoryId: 'cat-sal', overdue: false },
    { id: 'abono', kind: 'schedule', date: '2026-11-24', amount: 46000, categoryId: 'cat-extra', overdue: false },
    { id: 'conta', kind: 'schedule', date: '2026-11-20', amount: -5000, categoryId: 'cat-x', overdue: false },
  ];
  const out = applyPayslipAbono(events, { forecasts, names, salaryCategoryIds: SALARY });
  assert.deepEqual(out[1], { ...events[1], amount: 100000, source: 'holerite',
    sourceMonth: '2026-11', sourceDetail: 'abono' });
  assert.deepEqual([out[0], out[2]], [events[0], events[2]],
    'salário e despesa ficam como estavam: nada de contagem dupla');
});

test('abono: sem associação inequívoca não altera nada', () => {
  /** @type {import('../actual/holerite-previsao.js').AbonoForecast[]} */
  const forecasts = [{ amount: 100000, month: '2026-11', creditMonth: '2026-11', source: 'holerite' }];
  const abonoEvent = { id: 'abono', kind: 'schedule', date: '2026-11-24', amount: 46000, categoryId: 'cat-extra', overdue: false };
  const apply = (events, names, list = forecasts) => applyPayslipAbono(events, { forecasts: list, names, salaryCategoryIds: SALARY });
  assert.deepEqual(apply([abonoEvent], new Map()), [abonoEvent], 'sem nome não há como associar');
  assert.deepEqual(apply([{ ...abonoEvent, overdue: true }], new Map([['abono', 'Abono']])),
    [{ ...abonoEvent, overdue: true }], 'atrasado fica fora da previsão');
  assert.deepEqual(apply([abonoEvent, { ...abonoEvent, id: 'abono2', date: '2026-11-26' }],
    new Map([['abono', 'Abono'], ['abono2', 'Abono extra']])),
  [abonoEvent, { ...abonoEvent, id: 'abono2', date: '2026-11-26' }], 'dois candidatos: ambíguo, fica como está');
  assert.deepEqual(apply([{ ...abonoEvent, categoryId: 'cat-sal' }], new Map([['abono', 'Abono']])),
    [{ ...abonoEvent, categoryId: 'cat-sal' }], 'ocorrência na categoria de salário não é o abono');
  assert.deepEqual(apply([{ ...abonoEvent, date: '2026-12-24' }], new Map([['abono', 'Abono']])),
    [{ ...abonoEvent, date: '2026-12-24' }], 'o abono não se propaga para o mês seguinte');
  assert.deepEqual(apply([abonoEvent], new Map([['abono', 'Abono']]), [forecasts[0], { ...forecasts[0] }]),
    [abonoEvent], 'dois holerites de abono no mesmo mês também são ambíguos');
});

test('abono: com a rubrica já no mensal, o líquido do mensal manda e o abono é só detalhe', () => {
  const store = tmpStore();
  const withAbono = mensal({ competencia: '2026-11', disponibilidade: '2026-11-25',
    rubricas: [...mensal().rubricas, rub('9002', 'ABONO EXEMPLO', 'vencimento', 30000, 'provento')],
    totalVencimentos: 930000, liquido: 510000 });
  save(store, withAbono);
  save(store, abono());
  assert.deepEqual(salaryForecast(store.read()), {
    amount: 510000, month: '2026-11', creditMonth: '2026-11', source: 'holerite', abonoIncluded: 30000 });
  assert.deepEqual(abonoForecasts(store.read()), [],
    'o demonstrativo separado não soma de novo: o mensal já traz o abono');
  assert.deepEqual(includedAbonoMonths(store.read()), [{ month: '2026-11', amount: 30000 }]);
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = salaryForecast(store.read());
  const events = [
    { id: 'salario', kind: 'schedule', date: '2026-11-25', amount: 450000, categoryId: 'cat-sal', overdue: false },
    { id: 'abono', kind: 'schedule', date: '2026-11-25', amount: 46000, categoryId: 'cat-extra', overdue: false },
  ];
  const names = new Map([['salario', 'Salário'], ['abono', 'Abono']]);
  const [event] = applyPayslipSalary(events, { salaryCategoryIds: SALARY, forecast, month: '2026-11' });
  assert.deepEqual(event, { id: 'salario', kind: 'schedule', date: '2026-11-25', amount: 510000,
    categoryId: 'cat-sal', overdue: false, source: 'holerite', sourceMonth: '2026-11',
    sourceAbonoIncluded: 30000 }, 'total do mês é o líquido do mensal; a rubrica vai como detalhe');
  const out = applyPayslipAbono([event, events[1]], { forecasts: abonoForecasts(store.read()),
    included: includedAbonoMonths(store.read()), representedMonths: new Set(['2026-11']),
    names, salaryCategoryIds: SALARY });
  assert.deepEqual(out.map(row => row.id), ['salario'],
    'a ocorrência separada sai da projeção: o líquido do mensal já a contém');
});

test('abono: sem o líquido do mensal representado, a ocorrência separada fica', () => {
  const store = tmpStore();
  const withAbono = mensal({ competencia: '2026-11', disponibilidade: '2026-11-25',
    rubricas: [...mensal().rubricas, rub('9002', 'ABONO EXEMPLO', 'vencimento', 30000, 'provento')],
    totalVencimentos: 930000, liquido: 510000 });
  save(store, withAbono);
  const events = [
    { id: 'abono', kind: 'schedule', date: '2026-11-25', amount: 46000, categoryId: 'cat-extra', overdue: false },
  ];
  const names = new Map([['abono', 'Abono']]);
  const input = { forecasts: abonoForecasts(store.read()), included: includedAbonoMonths(store.read()),
    names, salaryCategoryIds: SALARY };
  assert.deepEqual(applyPayslipAbono(events, input), events,
    'sem caixa nem previsão do líquido, remover a ocorrência esconderia o abono');
  assert.deepEqual(applyPayslipAbono(events, { ...input, representedMonths: new Set(['2026-10']) }), events,
    'outro mês representado não autoriza a remoção');
  assert.deepEqual(applyPayslipAbono(events, { ...input, representedMonths: new Set(['2026-11']) }), [],
    'com o líquido representado no mês do crédito, a ocorrência separada sai');
});

test('previsão: o abono do último mensal não infla os meses seguintes', () => {
  const store = tmpStore();
  save(store, mensal({ competencia: '2026-10', disponibilidade: '2026-10-30' }));
  save(store, mensal({ competencia: '2026-11', disponibilidade: '2026-11-25',
    rubricas: [...mensal().rubricas, rub('9002', 'ABONO EXEMPLO', 'vencimento', 30000, 'provento')],
    totalVencimentos: 930000, liquido: 510000 }));
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = salaryForecast(store.read());
  assert.equal(forecast.recurringAmount, 480000, 'o recorrente vem do mensal limpo anterior');
  const novembro = [{ id: 's1', kind: 'schedule', date: '2026-11-25', amount: 450000, categoryId: 'cat-sal', overdue: false }];
  const dezembro = [{ id: 's1', kind: 'schedule', date: '2026-12-25', amount: 450000, categoryId: 'cat-sal', overdue: false }];
  const [nov] = applyPayslipSalary(novembro, { salaryCategoryIds: SALARY, forecast, month: '2026-11' });
  assert.deepEqual([nov.amount, nov.sourceAbonoIncluded], [510000, 30000],
    'no mês do crédito o líquido inclui o abono');
  const [dez] = applyPayslipSalary(dezembro, { salaryCategoryIds: SALARY, forecast, month: '2026-12' });
  assert.deepEqual([dez.amount, dez.sourceAbonoIncluded], [480000, undefined],
    'no mês seguinte vale a renda recorrente, sem a parcela extraordinária');
});

test('previsão: abono bruto com descontos não transfere os descontos ao recorrente', () => {
  const store = tmpStore();
  save(store, mensal({ competencia: '2026-10', disponibilidade: '2026-10-30' }));
  save(store, mensal({ competencia: '2026-11', disponibilidade: '2026-11-25',
    rubricas: [...mensal().rubricas,
      rub('9002', 'ABONO EXEMPLO', 'vencimento', 100000, 'provento'),
      rub('9003', 'INSS ABONO EXEMPLO', 'desconto', 20000, 'imposto')],
    totalVencimentos: 1000000, totalDescontos: 440000, liquido: 560000 }));
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = salaryForecast(store.read());
  const dezembro = [{ id: 's1', kind: 'schedule', date: '2026-12-25', amount: 450000, categoryId: 'cat-sal', overdue: false }];
  const [dez] = applyPayslipSalary(dezembro, { salaryCategoryIds: SALARY, forecast, month: '2026-12' });
  assert.equal(dez.amount, 480000,
    'recorrente = líquido do mensal sem abono, não o líquido com abono menos a rubrica bruta (4.600)');
});

test('previsão: sem mensal limpo anterior, o recorrente mantém o líquido do mensal', () => {
  const store = tmpStore();
  save(store, mensal({ competencia: '2026-11', disponibilidade: '2026-11-25',
    rubricas: [...mensal().rubricas, rub('9002', 'ABONO EXEMPLO', 'vencimento', 30000, 'provento')],
    totalVencimentos: 930000, liquido: 510000 }));
  /** @type {import('../actual/holerite-previsao.js').SalaryForecast} */
  const forecast = salaryForecast(store.read());
  assert.equal(forecast.recurringAmount, undefined);
  const dezembro = [{ id: 's1', kind: 'schedule', date: '2026-12-25', amount: 450000, categoryId: 'cat-sal', overdue: false }];
  const [dez] = applyPayslipSalary(dezembro, { salaryCategoryIds: SALARY, forecast, month: '2026-12' });
  assert.equal(dez.amount, 510000,
    'sem base limpa, não estima o líquido pela rubrica bruta: mantém a projeção do mensal');
});

test('conferência do extrato: lê créditos e categoria de salário do Actual e usa o banco mapeado', () => {
  const Database = require('better-sqlite3');
  const config = require('../config/config.js');
  const { checkPayslipCredits } = require('../actual/holerite-conferencia.js');
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT, isParent INTEGER DEFAULT 0,
      parent_id TEXT, tombstone INTEGER DEFAULT 0);`);
  db.prepare("INSERT INTO categories (id,name) VALUES ('cat-sal','Salário')").run();
  const tx = db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)');
  tx.run('t1', 480000, 20260930, 'cat-sal', 'acc-b');
  tx.run('t2', 480000, 20260930, 'cat-sal', 'acc-a');
  tx.run('t3', -5000, 20260930, 'cat-sal', 'acc-b');
  const previous = config.actualBudget.recurringIncomeCategories;
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    const doc = { ...tmpStore().read(), holerites: { '2026-09:mensal': holerite() }, bancos: { '033': { conta: 'acc-b' } } };
    const [item] = checkPayslipCredits({ doc, db, today: '2026-10-20' });
    assert.equal(item.status, 'ok');
    assert.equal(item.credit.id, 't1', 'só a conta do banco impresso no holerite');
  } finally { config.actualBudget.recurringIncomeCategories = previous; db.close(); }
});
