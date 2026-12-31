'use strict';
// Página Holerite: uma competência por vez no cabeçalho, tipos da competência,
// poupança na folha do holerite escolhido e histórico com a seleção destacada.
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const { createForLocale: holeriteModelFor } = require('../web/holerite-model.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const section = (tipo, net, parcela = null) => ({
  tipo, parcela, gross: net + 500000, net,
  grossItems: [], grossChanges: [], changes: [],
  blocks: [{ key: 'imposto', value: 500000, pct: 500000 / (net + 500000), items: [], changes: [] }],
});

const DATA = () => ({
  ok: true,
  latest: {
    month: '2026-10',
    savings: { previdencia: 130000, patrocinadora: 40000, fgts: 160000, total: 330000 },
    fgtsBalance: { month: '2026-10', valor: 3560957 },
  },
  history: [
    { month: '2026-10', type: 'mensal', parcel: null, net: 1248000, savings: { previdencia: 130000, patrocinadora: 40000, fgts: 160000, total: 330000 } },
    { month: '2026-10', type: 'plr', parcel: null, net: 500000, savings: { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 } },
    { month: '2026-09', type: 'mensal', parcel: null, net: 1236000, savings: { previdencia: 130000, patrocinadora: 0, fgts: 158000, total: 288000 } },
    { month: '2026-04', type: 'ferias', parcel: null, net: 987000, savings: { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 } },
    { month: '2026-08', type: 'decimoTerceiro', parcel: 2, net: 600000, savings: { previdencia: 0, patrocinadora: 0, fgts: 30000, total: 30000 } },
  ],
  months: ['2026-10', '2026-09', '2026-08', '2026-04'],
  xray: {
    '2026-10': { month: '2026-10', previousMonth: '2026-09', sections: [section('mensal', 1248000), section('plr', 500000)] },
    '2026-09': { month: '2026-09', previousMonth: null, sections: [section('mensal', 1236000)] },
    '2026-08': { month: '2026-08', previousMonth: null, sections: [section('decimoTerceiro', 600000, 2)] },
    '2026-04': { month: '2026-04', previousMonth: null, sections: [section('ferias', 987000)] },
  },
  conference: { items: [
    { key: '2026-10:mensal', month: '2026-10', tipo: 'mensal', parcela: null, expected: 1248000, date: '2026-10-30',
      status: 'ok', credit: { id: 't1', date: '2026-10-30', amount: 1248000, accountId: 'acc-s' }, difference: 0 },
    { key: '2026-09:mensal', month: '2026-09', tipo: 'mensal', parcela: null, expected: 1236000, date: '2026-09-30',
      status: 'pending', credit: null, difference: null },
  ] },
  accounts: [{ id: 'acc-s', name: 'Conta C' }],
  depositTargets: true,
});

const model = (locale = 'pt-BR') => holeriteModelFor(createLocaleContext(locale));
const clean = text => String(text).replace(/\u00a0/g, ' ');

// ─── competências navegáveis ────────────────────────────────────────────────

test('competências: só as que têm holerite, da mais recente para a mais antiga, e a inicial é a do mais recente', () => {
  const nav = model().competenceNav(DATA());
  assert.deepEqual(nav.months.map(m => m.value), ['2026-10', '2026-09', '2026-08', '2026-04']);
  assert.deepEqual(nav.months.map(m => m.label), ['Outubro 2026', 'Setembro 2026', 'Agosto 2026', 'Abril 2026']);
  assert.equal(nav.month, '2026-10');
  assert.equal(nav.label, 'Outubro 2026');
  assert.equal(nav.index, 0);
  assert.equal(nav.canPrev, true, 'há uma competência mais antiga');
  assert.equal(nav.canNext, false, 'nada mais novo que a inicial');
  assert.equal(nav.prev, '2026-09');
  assert.equal(nav.next, null);
});

test('competências: a navegação anda uma competência por vez e para nas pontas', () => {
  const m = model();
  const middle = m.competenceNav(DATA(), '2026-09');
  assert.equal(middle.month, '2026-09');
  assert.equal(middle.canPrev, true);
  assert.equal(middle.canNext, true);
  assert.equal(middle.prev, '2026-08');
  assert.equal(middle.next, '2026-10');
  const oldest = m.competenceNav(DATA(), '2026-04');
  assert.equal(oldest.canPrev, false, 'não volta antes da mais antiga');
  assert.equal(oldest.canNext, true);
  assert.equal(oldest.prev, null);
  assert.equal(oldest.next, '2026-08');
  assert.equal(m.competenceNav(DATA(), '2025-01').month, '2026-10', 'competência desconhecida cai na inicial');
});

test('competências: o mês lembrado escolhe a competência de abertura, ou a anterior mais próxima', () => {
  const m = model();
  assert.equal(m.initialMonth(DATA(), '2026-09'), '2026-09');
  assert.equal(m.initialMonth(DATA(), '2026-07'), '2026-04', 'julho não tem holerite: abril é a anterior mais próxima');
  assert.equal(m.initialMonth(DATA(), '2026-11'), '2026-10');
  assert.equal(m.initialMonth(DATA(), '2025-01'), '2026-04', 'todas são posteriores: a mais antiga');
  assert.equal(m.initialMonth(DATA(), null), null, 'sem mês lembrado, a página segue no comportamento atual');
  assert.equal(m.initialMonth({ history: [] }, '2026-10'), null);
});

test('competências: sem holerite não há navegação; em inglês o rótulo segue o idioma', () => {
  assert.equal(model().competenceNav({ history: [] }), null);
  assert.equal(model().competenceNav(undefined), null);
  const en = model('en').competenceNav(DATA());
  assert.equal(en.label, 'October 2026');
  assert.deepEqual(en.months.map(m => m.label), ['October 2026', 'September 2026', 'August 2026', 'April 2026']);
});

// ─── tipos da competência ───────────────────────────────────────────────────

test('tipos: os holerites da competência, com Mensal como padrão quando existe', () => {
  const types = model().competenceTypes(DATA(), '2026-10');
  assert.deepEqual(types.types.map(t => t.key), ['mensal', 'plr']);
  assert.deepEqual(types.types.map(t => t.label), ['Mensal', 'PLR / bônus']);
  assert.equal(types.type, 'mensal');
  assert.equal(types.label, 'Mensal');
  assert.deepEqual(types.types.map(t => t.selected), [true, false]);
});

test('tipos: sem Mensal o padrão é o primeiro da competência; o tipo pedido é respeitado', () => {
  const m = model();
  const april = m.competenceTypes(DATA(), '2026-04');
  assert.deepEqual(april.types.map(t => t.key), ['ferias']);
  assert.equal(april.type, 'ferias');
  const december = m.competenceTypes(DATA(), '2026-08');
  assert.equal(december.type, 'decimoTerceiro2');
  assert.equal(december.label, '13º salário · 2ª parcela');
  const chosen = m.competenceTypes(DATA(), '2026-10', 'plr');
  assert.equal(chosen.type, 'plr');
  assert.deepEqual(chosen.types.map(t => t.selected), [false, true]);
  assert.equal(m.competenceTypes(DATA(), '2026-10', 'naoExiste').type, 'mensal');
});

test('tipos: sem holerite na competência devolve null; em inglês os rótulos seguem o idioma', () => {
  const m = model();
  assert.equal(m.competenceTypes(DATA(), '2025-01'), null);
  assert.equal(m.competenceTypes({ history: [] }, '2026-10'), null);
  const en = model('en').competenceTypes(DATA(), '2026-10');
  assert.deepEqual(en.types.map(t => t.label), ['Monthly', 'Profit sharing / bonus']);
  assert.equal(en.label, 'Monthly');
});

// ─── poupança na folha ──────────────────────────────────────────────────────

test('poupança: barra com previdência, patrocinadora e FGTS, valor e participação de cada uma', () => {
  const v = model().savingsView(DATA(), '2026-10', 'mensal');
  assert.equal(clean(v.total), 'R$ 3.300,00');
  assert.equal(v.note, 'Fica com você, fora do líquido');
  assert.deepEqual(v.segments.map(s => s.key), ['previdencia', 'patrocinadora', 'fgts']);
  assert.deepEqual(v.segments.map(s => clean(s.value)), ['R$ 1.300,00', 'R$ 400,00', 'R$ 1.600,00']);
  assert.deepEqual(v.segments.map(s => s.share), ['39%', '12%', '48%']);
  assert.deepEqual(v.segments.map(s => s.label), ['Previdência', 'Patrocinadora', 'FGTS (fora do bruto)']);
  assert.deepEqual(v.segments.map(s => s.width), [130000 / 330000 * 100, 40000 / 330000 * 100, 160000 / 330000 * 100]);
  assert.match(clean(v.fgtsBalance), /Contribuições de FGTS acumuladas, segundo o holerite de outubro de 2026.*R\$ 35\.609,57/);
  assert.equal(v.canDeposit, true);
  assert.equal(v.month, '2026-10');
  assert.equal(v.empty, false);
});

test('poupança: sem patrocinadora a fatia e a legenda dela não aparecem', () => {
  const v = model().savingsView(DATA(), '2026-09', 'mensal');
  assert.deepEqual(v.segments.map(s => s.key), ['previdencia', 'fgts']);
  assert.ok(!v.segments.some(s => s.key === 'patrocinadora'));
  assert.equal(clean(v.total), 'R$ 2.880,00');
});

test('poupança: tipo sem poupança mostra a linha curta e mantém o acesso com contas configuradas', () => {
  const v = model().savingsView(DATA(), '2026-10', 'plr');
  assert.equal(v.empty, true);
  assert.deepEqual(v.segments, []);
  assert.equal(clean(v.total), 'R$ 0,00');
  assert.equal(v.emptyNote, 'Sem poupança neste holerite.');
  assert.equal(v.canDeposit, true, 'holerite corrigido para zero ainda precisa conciliar/estornar o que já foi lançado');
  const semContas = DATA();
  delete semContas.depositTargets;
  assert.equal(model().savingsView(semContas, '2026-10', 'plr').canDeposit, false,
    'sem conta FGTS/previdência não há lançamento nem estorno');
});

test('poupança: alinhada à competência e ao tipo, e em inglês', () => {
  const m = model();
  assert.equal(m.savingsView(DATA(), '2025-01', 'mensal'), null);
  assert.equal(m.savingsView(DATA(), '2026-10', 'naoExiste'), null);
  const en = model('en').savingsView(DATA(), '2026-10', 'mensal');
  assert.deepEqual(en.segments.map(s => s.label), ['Pension', 'Employer', 'FGTS (outside gross pay)']);
  assert.equal(en.note, 'It stays with you, outside net pay');
  assert.equal(model('en').savingsView(DATA(), '2026-10', 'plr').emptyNote, 'No payroll saving in this payslip.');
});

// ─── histórico com a seleção ────────────────────────────────────────────────

test('histórico: competência e tipo, líquido e poupança, com a seleção destacada', () => {
  const v = model().historyView(DATA(), '2026-10', 'mensal');
  assert.equal(v.rows.length, 5);
  const row = v.rows[0];
  assert.equal(row.key, '2026-10:mensal');
  assert.equal(row.month, '2026-10');
  assert.equal(row.monthLabel, 'Outubro 2026');
  assert.equal(row.typeLabel, 'Mensal');
  assert.equal(row.label, 'Outubro 2026 · Mensal');
  assert.equal(clean(row.net), 'R$ 12.480,00');
  assert.equal(clean(row.savings), 'R$ 3.300,00');
  assert.equal(row.selected, true);
  assert.deepEqual(v.rows.slice(1).map(r => r.selected), [false, false, false, false]);
  assert.equal(v.rows[1].savings, '—', 'sem poupança a coluna mostra o traço');
});

test('histórico: selecionar outro tipo destaca só a linha dele e o 13º leva a parcela', () => {
  const m = model();
  const plr = m.historyView(DATA(), '2026-10', 'plr');
  assert.deepEqual(plr.rows.filter(r => r.selected).map(r => r.key), ['2026-10:plr']);
  const decimo = m.historyView(DATA(), '2026-08', 'decimoTerceiro2');
  const row = decimo.rows.find(r => r.key === '2026-08:decimoTerceiro');
  assert.equal(row.typeKey, 'decimoTerceiro2');
  assert.equal(row.typeLabel, '13º salário · 2ª parcela');
  assert.equal(row.selected, true);
});

test('histórico: sem holerite não há tabela; em inglês os rótulos seguem o idioma', () => {
  assert.equal(model().historyView({ history: [] }, '2026-10', 'mensal'), null);
  const en = model('en').historyView(DATA(), '2026-10', 'mensal');
  assert.equal(en.rows[0].label, 'October 2026 · Monthly');
});

// ─── cabeçalho seguindo a seleção ───────────────────────────────────────────

test('cabeçalho: manchete e contexto do holerite escolhido, sem repetir a poupança', () => {
  const v = model().headView(DATA(), '2026-10', 'mensal');
  assert.equal(v.label, 'Líquido · Outubro 2026');
  assert.equal(clean(v.value), 'R$ 12.480,00');
  assert.deepEqual(v.parts.map(p => p.key), ['variation', 'conference']);
  assert.equal(clean(v.parts[0].value), '+R$ 120,00');
  assert.equal(v.parts[0].suffix, 'vs Set/26');
  assert.equal(v.parts[1].label, 'crédito:');
  assert.equal(v.parts[1].value, 'Confere (Conta C, 30/10)');
});

test('cabeçalho: a variação é contra o holerite anterior do MESMO tipo', () => {
  const data = DATA();
  data.history = data.history.map(h => h.month === '2026-09' ? { ...h, type: 'plr' } : h);
  const v = model().headView(data, '2026-10', 'mensal');
  assert.deepEqual(v.parts.map(p => p.key), ['conference'], 'o mês anterior era de outro tipo');
});

test('cabeçalho: acompanha a competência e o tipo escolhidos; sem crédito não há status', () => {
  const m = model();
  const sept = m.headView(DATA(), '2026-09', 'mensal');
  assert.equal(sept.label, 'Líquido · Setembro 2026');
  assert.equal(clean(sept.value), 'R$ 12.360,00');
  assert.deepEqual(sept.parts.map(p => p.key), ['conference']);
  assert.equal(sept.parts[0].value, 'Aguardando o crédito (30/09)');
  const plr = m.headView(DATA(), '2026-10', 'plr');
  assert.equal(clean(plr.value), 'R$ 5.000,00');
  assert.deepEqual(plr.parts, [], 'sem anterior do mesmo tipo e sem crédito');
  assert.equal(m.headView(DATA(), '2025-01', 'mensal'), null);
});

test('cabeçalho: em inglês o rótulo, a variação e o crédito seguem o idioma', () => {
  const v = model('en').headView(DATA(), '2026-10', 'mensal');
  assert.equal(v.label, 'Net · October 2026');
  assert.deepEqual([v.parts[1].label, v.parts[1].value], ['credit:', 'Matches (Conta C, Oct 30)']);
});

test('cabeçalho: crédito confirmado mostra a data da transação, não a prevista', () => {
  const data = DATA();
  data.conference.items[0].credit = { id: 't1', date: '2026-10-29', amount: 1248000, accountId: 'acc-s' };
  const v = model().headView(data, '2026-10', 'mensal');
  assert.equal(v.parts[1].value, 'Confere (Conta C, 29/10)',
    'o crédito entrou em 29/10, um dia antes da disponibilidade prevista de 30/10');
});

test('cabeçalho: crédito divergente usa a data da transação; item sem crédito mantém a prevista', () => {
  const data = DATA();
  data.conference.items[0] = { ...data.conference.items[0], status: 'divergent', difference: -2000,
    credit: { id: 't1', date: '2026-10-29', amount: 1246000, accountId: 'acc-s' } };
  const m = model();
  assert.equal(m.headView(data, '2026-10', 'mensal').parts[1].value, 'Diverge (Conta C, 29/10)');
  assert.equal(m.headView(data, '2026-09', 'mensal').parts[0].value, 'Aguardando o crédito (30/09)',
    'sem crédito, a data prevista continua sendo a referência');
});
