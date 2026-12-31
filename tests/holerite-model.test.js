'use strict';
// Página Holerite: vista do último importado/histórico e textos da prévia.
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const { createForLocale: holeriteModelFor } = require('../web/holerite-model.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const PREVIEW = () => ({
  competencia: '2026-09', totalVencimentos: 900000, totalDescontos: 420000, liquido: 480000, fgtsRecolher: 72000,
  needsConfirmation: true, replaces: true, previous: { liquido: 470000 },
  savings: { previdencia: 50000, fgts: 72000, total: 122000 },
  loans: [{ id: 'c1', rotulo: 'Consignado' }],
  balanceWarnings: [{ conta: 'c1', codigo: '4001', informado: 3000000, actual: 2900000, diferenca: 100000, data: '2026-09-30' }],
  rubricas: [
    { codigo: '0001', descricao: 'SALARIO BASE', referencia: '30,00', tipo: 'vencimento', valor: 800000, natureza: 'provento', needsConfirmation: false },
    { codigo: '2001', descricao: 'PREV COMPL FAMILIA', referencia: null, tipo: 'desconto', valor: 50000, natureza: 'previdencia', needsConfirmation: true },
    { codigo: '2002', descricao: 'PREV OUTRA', referencia: null, tipo: 'desconto', valor: 10000, natureza: 'previdencia', needsConfirmation: false },
    { codigo: '4001', descricao: 'EMPRESTIMO', referencia: '12/84', tipo: 'desconto', valor: 150000, natureza: 'consignado', conta: 'c1', needsConfirmation: true },
  ],
});

test('prévia do holerite: totais, grupos por natureza na ordem fixa, só os não vazios', () => {
  const v = holeriteModelFor(createLocaleContext('pt-BR')).payslipPreviewView(PREVIEW());
  assert.match(v.competence, /set.*2026/i);
  assert.deepEqual(v.groups.map(g => g.nature), ['provento', 'previdencia', 'consignado']);
  assert.equal(v.groups[1].items.length, 2);
  assert.match(v.groups[1].total.replace(/\u00a0/g, ' '), /R\$ 600,00/);
  assert.equal(v.groups[1].items[0].needsConfirmation, true);
  assert.equal(v.needsConfirmation, true);
  assert.match(v.savings.replace(/\u00a0/g, ' '), /R\$ 1\.220,00.*R\$ 500,00.*R\$ 720,00/);
  assert.match(v.replacesNote.replace(/\u00a0/g, ' '), /substituído.*R\$ 4\.700,00/);
  assert.match(v.balanceNotes[0].replace(/\u00a0/g, ' '), /R\$ 30\.000,00.*R\$ 29\.000,00.*30\/09.*R\$ 1\.000,00/);
  assert.deepEqual(v.totals.map(r => r.label), ['Total de vencimentos', 'Total de descontos', 'Líquido a receber', 'FGTS a recolher (fora do bruto)']);
});

test('prévia do holerite: em inglês, sem substituição nem pendência não há aviso', () => {
  const p = PREVIEW(); p.replaces = false; p.previous = null; p.needsConfirmation = false; p.balanceWarnings = [];
  const v = holeriteModelFor(createLocaleContext('en')).payslipPreviewView(p);
  assert.equal(v.replacesNote, null);
  assert.equal(v.confirmNote, null);
  assert.deepEqual(v.balanceNotes, []);
  assert.equal(v.totals[0].label, 'Total earnings');
});

test('prévia do holerite: tipo de folha, parcela do 13º e o aviso de substituição citam o tipo', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const mensal = m.payslipPreviewView({ ...PREVIEW(), tipo: 'mensal', parcela: null });
  assert.deepEqual(mensal.kind, { tipo: 'mensal', parcela: null, parcelas: [] });
  assert.deepEqual(mensal.types.map(t => t.value), ['mensal', 'ferias', 'decimoTerceiro', 'adiantamento', 'plr', 'rescisao', 'outro']);
  assert.equal(mensal.types[1].label, 'Férias');
  assert.match(mensal.replacesNote, /tipo Mensal/);
  const decimo = m.payslipPreviewView({ ...PREVIEW(), tipo: 'decimoTerceiro', parcela: 2 });
  assert.equal(decimo.kind.parcela, 2);
  assert.deepEqual(decimo.kind.parcelas, [{ value: 1, label: '1ª parcela' }, { value: 2, label: '2ª parcela' }]);
  assert.equal(m.payslipPreviewView(PREVIEW()).kind.tipo, 'mensal', 'sem tipo na resposta: mensal');
});

test('prévia do holerite: cobertura parcial da compensação do 13º vira aviso', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  assert.equal(m.payslipPreviewView(PREVIEW()).coverageNote, null);
  const parcial = m.payslipPreviewView({ ...PREVIEW(), cobertura: { status: 'partial', rubricas: ['1953'] } });
  assert.match(parcial.coverageNote, /1ª parcela do 13º/);
  assert.match(parcial.coverageNote, /1953/);
});

test('prévia do holerite: saldo do rodapé vinculado aparece e o ambíguo oferece as opções', () => {
  const p = PREVIEW();
  p.rubricas[3] = { ...p.rubricas[3], saldoDevedor: 2500000 };
  const linked = holeriteModelFor(createLocaleContext('pt-BR')).payslipPreviewView(p).groups[2].items[0];
  assert.match(linked.balance.replace(/\u00a0/g, ' '), /saldo devedor R\$ 25\.000,00/);
  assert.deepEqual(linked.balanceOptions, []);
  p.rubricas[3] = { ...p.rubricas[3], saldoDevedor: null, saldoOpcoes: [
    { indice: 0, descricao: 'SALDO EMPRESTIMO XPTO', valor: 700000 }, { indice: 1, descricao: 'SALDO EMPRESTIMO WXYZ', valor: 900000 }] };
  const pending = holeriteModelFor(createLocaleContext('en')).payslipPreviewView(p).groups[2].items[0];
  assert.equal(pending.balance, null);
  assert.deepEqual(pending.balanceOptions.map(o => o.value), [0, 1]);
  assert.match(pending.balanceOptions[1].label.replace(/\u00a0/g, ' '), /WXYZ.*9,000\.00/);
});

test('prévia do holerite: compensações em pares lado a lado e a nota explicando que ficam fora dos totais', () => {
  const p = PREVIEW();
  p.rubricas.push(
    { codigo: '0101', descricao: 'Gratif. Férias reav.', referencia: null, tipo: 'vencimento', valor: 300000, natureza: 'compensacao', needsConfirmation: true },
    { codigo: '2101', descricao: 'Desc. Gratif. Férias', referencia: null, tipo: 'desconto', valor: 300000, natureza: 'compensacao', needsConfirmation: true });
  p.pares = [{ valor: 300000, vencimento: { codigo: '0101', descricao: 'Gratif. Férias reav.', valor: 300000 },
    desconto: { codigo: '2101', descricao: 'Desc. Gratif. Férias', valor: 300000 } }];
  const v = holeriteModelFor(createLocaleContext('pt-BR')).payslipPreviewView(p);
  assert.equal(v.groups.at(-1).nature, 'compensacao');
  assert.equal(v.groups.at(-1).label, 'Compensação (reapresenta ou anula valor já pago)');
  assert.equal(v.pairs.length, 1);
  assert.match(v.pairs[0].earning.replace(/\u00a0/g, ' '), /Gratif\. Férias reav\. · R\$ 3\.000,00/);
  assert.match(v.pairs[0].deduction.replace(/\u00a0/g, ' '), /Desc\. Gratif\. Férias · R\$ 3\.000,00/);
  assert.match(v.pairsNote, /fora de poupança, imposto, dívida e dos totais/);
  const en = holeriteModelFor(createLocaleContext('en')).payslipPreviewView(p);
  assert.match(en.pairsNote, /stays out of savings/);
  assert.equal(holeriteModelFor(createLocaleContext('pt-BR')).payslipPreviewView(PREVIEW()).pairsNote, null);
});

test('prévia do holerite: férias mostram períodos, retorno e data de pagamento', () => {
  const p = { ...PREVIEW(), tipo: 'ferias', disponibilidade: '2026-09-01', periodoAquisitivo: { inicio: '2025-03-01', fim: '2026-02-28' },
    periodoFruicao: { inicio: '2026-09-14', fim: '2026-09-28' }, dataRetorno: '2026-09-29' };
  const v = holeriteModelFor(createLocaleContext('pt-BR')).payslipPreviewView(p);
  assert.match(v.vacationNote, /Período aquisitivo.*01\/03\/2025 a 28\/02\/2026.*fruição.*14\/09 a 28\/09.*retorno.*29\/09.*pagamento.*01\/09/i);
  assert.equal(holeriteModelFor(createLocaleContext('pt-BR')).payslipPreviewView(PREVIEW()).vacationNote, null);
});

test('erro da prévia: mensagem, linhas do validador e o JSON lido, sem gravar', () => {
  const v = holeriteModelFor(createLocaleContext('pt-BR')).payslipErrorView({
    error: 'o holerite lido não passou na validação; nada foi gravado',
    errors: ['soma dos descontos R$ 1,00 ≠ total de descontos R$ 2,00'],
    payslip: { competencia: '2026-09' },
  });
  assert.equal(v.title, 'Nada foi gravado');
  assert.equal(v.message, 'o holerite lido não passou na validação; nada foi gravado');
  assert.deepEqual(v.lines, ['soma dos descontos R$ 1,00 ≠ total de descontos R$ 2,00']);
  assert.match(v.json, /"competencia"/);
  assert.equal(holeriteModelFor(createLocaleContext('pt-BR')).payslipErrorView({ error: 'x' }).json, null);
});

// ─── raio-x, conferência, naturezas e bancos (seções da página) ───────────────

const nbsp = text => text.replace(/ /g, ' ');
const XRAY = () => ({
  months: ['2026-09', '2026-08'],
  xray: {
    '2026-09': {
      month: '2026-09', previousMonth: '2026-08', types: ['mensal'],
      sections: [{
        tipo: 'mensal', parcela: null, gross: 900000, net: 480000,
        grossItems: [{ codigo: '0001', descricao: 'SALARIO BASE', valor: 800000 }],
        grossChanges: [{ codigo: '0002', descricao: 'ADICIONAL TEMPO', natureza: 'provento', previous: 100000, current: 130000, difference: 30000 }],
        changes: [],
        blocks: [
          { key: 'imposto', value: 210000, pct: 210000 / 900000, items: [{ codigo: '1001', descricao: 'INSS', valor: 90000 }], changes: [] },
          { key: 'previdencia', value: 50000, pct: 50000 / 900000, items: [], changes: [
            { codigo: '2001', descricao: 'PREV COMPL', natureza: 'previdencia', previous: 40000, current: 50000, difference: 10000 }] },
        ],
      }],
    },
    '2026-08': { month: '2026-08', previousMonth: null, types: ['plr'], sections: [{
      tipo: 'plr', parcela: null, gross: 1000000, net: 850000, grossItems: [], grossChanges: [], changes: [],
      blocks: [{ key: 'imposto', value: 150000, pct: 0.15, items: [], changes: [] }] }] },
  },
});

test('raio-x: seletor de mês, blocos com % do bruto, líquido e cores por natureza', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const v = m.xrayView(XRAY(), null);
  assert.equal(v.month, '2026-09', 'sem escolha, o mês mais recente');
  assert.deepEqual(v.months.map(o => [o.value, o.selected]), [['2026-09', true], ['2026-08', false]]);
  const [section] = v.sections;
  assert.equal(section.title, 'Mensal');
  assert.match(nbsp(section.gross), /R\$ 9\.000,00/);
  assert.deepEqual(section.segments.map(s => s.key), ['imposto', 'previdencia', 'net']);
  assert.deepEqual(section.segments.map(s => s.label), ['Impostos', 'Previdência (poupança)', 'Líquido']);
  assert.equal(section.segments[0].share, '23,3%');
  assert.equal(section.segments[2].share, '53,3%');
  assert.ok(Math.abs(section.segments[0].width - 100 * 210000 / 900000) < 1e-9, 'largura proporcional ao bruto');
  assert.deepEqual(section.segments.map(s => s.tone), ['imposto', 'previdencia', 'net']);
});

test('raio-x: tooltip com composição, resultado e a variação por rubrica contra o mês anterior', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const [section] = m.xrayView(XRAY(), '2026-09').sections;
  const [composition, result, notes] = nbsp(section.segments[0].tooltip).split('\n\n');
  assert.match(composition, /INSS: R\$ 900,00/);
  assert.match(result, /R\$ 2\.100,00.*23,3% do bruto/);
  assert.equal(notes, undefined, 'sem mudança não há nota');
  const prev = nbsp(section.segments[1].tooltip);
  assert.match(prev, /PREV COMPL: R\$ 400,00 → R\$ 500,00 \(\+R\$ 100,00\)/);
  assert.match(prev, /em relação a ago/i);
  assert.match(nbsp(section.grossTooltip), /ADICIONAL TEMPO: R\$ 1\.000,00 → R\$ 1\.300,00 \(\+R\$ 300,00\)/);
});

test('raio-x: mês escolhido, folha não mensal separada e inglês', () => {
  const v = holeriteModelFor(createLocaleContext('en')).xrayView(XRAY(), '2026-08');
  assert.equal(v.sections[0].title, 'Profit sharing / bonus');
  assert.equal(v.sections[0].segments[0].label, 'Taxes');
  assert.equal(holeriteModelFor(createLocaleContext('pt-BR')).xrayView({ months: [], xray: {} }, null), null);
});

const CONFERENCE = () => ({
  conference: { items: [
    { key: '2026-10:mensal', month: '2026-10', tipo: 'mensal', parcela: null, expected: 480000, date: '2026-10-30', banco: '104', status: 'upcoming', credit: null, difference: null },
    { key: '2026-09:mensal', month: '2026-09', tipo: 'mensal', parcela: null, expected: 480000, date: '2026-09-30', banco: '033', status: 'divergent', credit: { id: 't1', amount: 470000 }, difference: -10000 },
    { key: '2026-08:mensal', month: '2026-08', tipo: 'mensal', parcela: null, expected: 480000, date: '2026-08-31', banco: '033', status: 'ok', credit: { id: 't0', amount: 480000 }, difference: 0 },
    { key: '2026-07:mensal', month: '2026-07', tipo: 'mensal', parcela: null, expected: 480000, date: '2026-07-31', banco: null, status: 'missing', credit: null, difference: null },
  ] },
});

test('conferência: uma linha por holerite com estado, líquido, creditado e diferença', () => {
  const rows = holeriteModelFor(createLocaleContext('pt-BR')).conferenceView(CONFERENCE()).rows;
  assert.deepEqual(rows.map(r => [r.key, r.status, r.tone]), [
    ['2026-10:mensal', 'upcoming', 'muted'], ['2026-09:mensal', 'divergent', 'bad'],
    ['2026-08:mensal', 'ok', 'good'], ['2026-07:mensal', 'missing', 'bad']]);
  assert.equal(rows[1].statusLabel, 'Diverge');
  assert.match(nbsp(rows[1].credited), /R\$ 4\.700,00/);
  assert.match(nbsp(rows[1].difference), /[−-]R\$ 100,00/);
  assert.equal(rows[3].credited, '—');
  assert.equal(rows[0].statusLabel, 'Aguardando a data');
  assert.equal(holeriteModelFor(createLocaleContext('pt-BR')).conferenceView({ conference: null }), null);
});

test('naturezas por código: descrição, natureza, conta e par de compensação lado a lado', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const v = m.naturesView({
    loans: [{ id: 'c1', rotulo: 'Consignado' }],
    natures: [
      { codigo: '0100', descricao: 'Férias reav.', natureza: 'compensacao', conta: null, par: { codigo: '1100', descricao: 'Desc. férias' } },
      { codigo: '4001', descricao: 'EMPRESTIMO', natureza: 'consignado', conta: 'c1', par: null },
    ],
  });
  assert.deepEqual(v.rows.map(r => r.codigo), ['0100', '4001']);
  assert.equal(v.rows[0].natureLabel, 'Compensação (reapresenta ou anula valor já pago)');
  assert.equal(v.rows[0].pair, 'Desc. férias (1100)');
  assert.equal(v.rows[1].loanLabel, 'Consignado');
  assert.deepEqual(v.natures.map(n => n.value), m.PAYSLIP_NATURES);
  assert.match(m.natureConfirm({ codigo: '0100', descricao: 'Férias reav.', natureLabel: 'Outro', holerites: 3 }), /0100.*Outro.*todos os holerites/);
});

test('bancos: um mapeamento por banco impresso nos holerites, com a conta escolhida', () => {
  const v = holeriteModelFor(createLocaleContext('pt-BR')).banksView({
    banks: [{ banco: '033', conta: 'acc-a' }, { banco: '104', conta: null }],
    accounts: [{ id: 'acc-a', name: 'Conta A' }, { id: 'acc-b', name: 'Conta B' }],
  });
  assert.deepEqual(v.rows.map(r => [r.banco, r.conta]), [['033', 'acc-a'], ['104', '']]);
  assert.deepEqual(v.accounts.map(a => a.value), ['', 'acc-a', 'acc-b']);
  assert.equal(holeriteModelFor(createLocaleContext('pt-BR')).banksView({ banks: [], accounts: [] }), null);
});

// ─── lançamentos nas contas FGTS e previdência ───────────────────────────────

const PLAN = () => ({
  ok: true, canApply: false,
  plan: {
    month: '2026-09', hasTargets: true,
    items: [
      { kind: 'fgts', tipo: 'mensal', accountId: 'fg', rotulo: 'FGTS', date: '2026-09-30', amount: 72000, delta: 72000, action: 'add', importedId: 'a' },
      { kind: 'previdencia', tipo: 'mensal', codigo: '2001', descricao: 'PREV MINHA', accountId: 'p1', rotulo: 'Previdência minha', date: '2026-09-30', amount: 50000, delta: 10000, action: 'adjust', importedId: 'b' },
      { kind: 'previdencia', tipo: 'ferias', codigo: '2001', descricao: 'PREV MINHA', accountId: 'p1', rotulo: 'Previdência minha', date: '2026-09-10', amount: 5000, delta: 0, action: 'skip', importedId: 'c' },
    ],
    pending: [{ competencia: '2026-09', tipo: 'mensal', codigo: '2002', descricao: 'PLANO FAMILIA', valor: 30000, options: [{ id: 'p1', rotulo: 'Previdência minha' }, { id: 'p2', rotulo: 'Plano filhos' }] }],
  },
});

test('lançamentos: uma linha por item com conta, data, valor e situação; rubrica sem conta pede a escolha', () => {
  const v = holeriteModelFor(createLocaleContext('pt-BR')).depositsView(PLAN());
  assert.match(v.title, /Lançamentos do holerite · setembro de 2026/);
  assert.equal(v.empty, false);
  assert.deepEqual(v.rows.map(r => r.status), ['new', 'adjust', 'done']);
  const flat = s => s.replace(/ /g, ' ');
  assert.match(flat(v.rows[0].label), /FGTS a recolher · Mensal/);
  assert.equal(v.rows[0].account, 'FGTS');
  assert.match(flat(v.rows[0].amount), /R\$ 720,00/);
  assert.match(flat(v.rows[1].label), /Previdência · PREV MINHA · Mensal/);
  assert.match(flat(v.rows[1].amount), /R\$ 100,00/);
  assert.match(flat(v.rows[1].statusLabel), /ajuste de R\$ 100,00/);
  assert.equal(v.rows[2].statusLabel, 'já lançado');
  assert.equal(v.pending.length, 1);
  assert.match(flat(v.pending[0].label), /PLANO FAMILIA \(2002\) · R\$ 300,00/);
  assert.deepEqual(v.pending[0].options, [{ id: 'p1', label: 'Previdência minha' }, { id: 'p2', label: 'Plano filhos' }]);
  assert.equal(v.canApply, false);
  assert.equal(v.rows[0].relink, null, 'FGTS não troca de conta');
});

test('lançamentos: alvo zero de contribuição já lançada aparece como estorno na prévia', () => {
  const plan = PLAN();
  plan.canApply = true;
  plan.plan.pending = [];
  plan.plan.items = [
    { kind: 'fgts', tipo: 'mensal', accountId: 'fg', rotulo: 'FGTS', date: '2026-09-30', amount: 0, delta: -72000, action: 'adjust', importedId: 'a' },
    { kind: 'previdencia', tipo: 'mensal', codigo: '2001', descricao: 'PREV MINHA', accountId: 'p1', rotulo: 'Previdência minha', date: '2026-09-30', amount: 0, delta: -50000, action: 'adjust', importedId: 'b' },
  ];
  const v = holeriteModelFor(createLocaleContext('pt-BR')).depositsView(plan);
  const flat = s => s.replace(/\u00a0/g, ' ');
  assert.deepEqual(v.rows.map(r => r.status), ['reversal', 'reversal']);
  assert.match(flat(v.rows[0].statusLabel), /estorno de R\$ 720,00/);
  assert.match(flat(v.rows[1].statusLabel), /estorno de R\$ 500,00/);
  assert.equal(v.canApply, true, 'a reversão é aplicável quando não há rubrica sem conta');
  const en = holeriteModelFor(createLocaleContext('en')).depositsView(plan);
  assert.match(en.rows[0].statusLabel.replace(/\u00a0/g, ' '), /reversal of R\$ 720\.00/);
});

test('lançamentos: previdência ainda não lançada com várias contas pode trocar o vínculo; a já lançada não', () => {
  const plan = PLAN();
  plan.plan.pensions = [{ id: 'p1', rotulo: 'Previdência minha' }, { id: 'p2', rotulo: 'Plano filhos' }];
  plan.plan.items[1].action = 'add';
  const v = holeriteModelFor(createLocaleContext('pt-BR')).depositsView(plan);
  assert.deepEqual([v.rows[1].relink.codigo, v.rows[1].relink.current, v.rows[1].relink.options.length], ['2001', 'p1', 2]);
  assert.equal(v.rows[2].relink, null);
});

test('lançamentos: contrapartida da patrocinadora tem rótulo próprio e não oferece troca de conta', () => {
  const plan = PLAN();
  plan.plan.pensions = [{ id: 'p1', rotulo: 'Previdência minha' }, { id: 'p2', rotulo: 'Plano filhos' }];
  plan.plan.items.push({ kind: 'contrapartida', tipo: 'mensal', codigo: '2001', descricao: 'PREV MINHA',
    accountId: 'p1', rotulo: 'Previdência minha', date: '2026-09-30', amount: 50000, delta: 50000, action: 'add',
    importedId: 'holerite:2026-09:mensal:pat:2001' });
  const v = holeriteModelFor(createLocaleContext('pt-BR')).depositsView(plan);
  const row = v.rows.at(-1);
  assert.match(row.label.replace(/ /g, ' '), /Contrapartida da patrocinadora · PREV MINHA · Mensal/);
  assert.equal(row.relink, null);
});

test('lançamentos: sem conta com o papel, ou tudo já lançado, há mensagem própria; em inglês também', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const none = m.depositsView({ ok: true, canApply: false, plan: { month: '2026-09', hasTargets: false, items: [], pending: [] } });
  assert.match(none.message, /Nenhuma conta com papel FGTS ou previdência/);
  const done = m.depositsView({ ok: true, canApply: false, plan: { month: '2026-09', hasTargets: true, items: [], pending: [] } });
  assert.match(done.message, /Nada a lançar/);
  const en = holeriteModelFor(createLocaleContext('en')).depositsView(PLAN());
  assert.match(en.title, /Payslip entries · September 2026/);
  assert.equal(en.rows[2].statusLabel, 'already posted');
});

// ─── gráfico de cascata por rubrica ───────────────────────────────────────────

const R = (codigo, descricao, tipo, block, valor, extra = {}) =>
  ({ codigo, descricao, referencia: null, tipo, natureza: block === 'provento' ? 'provento' : block, block, valor, ...extra });
const RUBRICS = () => [
  R('0001', 'Salário base', 'vencimento', 'provento', 2200000, { referencia: '30,00' }),
  R('0310', 'Gratificação de função', 'vencimento', 'provento', 480000),
  R('0120', 'Adicional por tempo de serviço', 'vencimento', 'provento', 242000),
  R('0450', 'Auxílio alimentação', 'vencimento', 'provento', 78000),
  R('0610', 'Hora extra 50%', 'vencimento', 'provento', 12000),
  R('0620', 'Adicional noturno', 'vencimento', 'provento', 8000),
  R('MC20', 'Reav. adiantamento', 'vencimento', 'compensacao', 150000),
  R('2010', 'IRRF', 'desconto', 'imposto', 612000, { referencia: '27,5' }),
  R('3400', 'Plano de saúde', 'desconto', 'outro', 64000),
  R('2020', 'Contribuição oficial', 'desconto', 'imposto', 90885),
  R('2600', 'Previdência complementar', 'desconto', 'previdencia', 242400),
  R('3100', 'Empréstimo consignado', 'desconto', 'consignado', 315000, { referencia: '31/96' }),
  R('2645', 'Plano família', 'desconto', 'previdencia', 80000),
  R('3500', 'Mensalidade sindical', 'desconto', 'outro', 12000),
  R('3510', 'Associação', 'desconto', 'outro', 9000),
  R('MC22', 'Adiantamento de férias', 'desconto', 'compensacao', 150000),
];
const WATERFALL = (rubricas = RUBRICS(), over = {}) => ({
  months: ['2026-10'],
  xray: { '2026-10': { month: '2026-10', previousMonth: null, types: ['mensal'], sections: [
    { tipo: 'mensal', parcela: null, gross: 3020000, net: 1594715, rubricas, blocks: [], grossItems: [], grossChanges: [], changes: [], ...over },
  ] } },
});
const rowsOf = (data, locale = 'pt-BR', month = null, type = null) =>
  holeriteModelFor(createLocaleContext(locale)).rubricsView(data, month, type);

test('rubricas: proventos, bruto, descontos por natureza, compensação e líquido, nessa ordem', () => {
  const v = rowsOf(WATERFALL());
  assert.deepEqual(v.rows.map(r => r.key), [
    '0001', '0310', '0120', '0450', 'others-earning', 'gross',
    '2010', '2020', '2600', '2645', '3100', '3400', 'others-deduction', 'deductions', 'compensation', 'net',
  ]);
  assert.deepEqual(v.rows.map(r => r.tone), [
    'provento', 'provento', 'provento', 'provento', 'provento', 'provento',
    'imposto', 'imposto', 'previdencia', 'previdencia', 'consignado', 'outro', 'outro', 'descontos', 'compensacao', 'net',
  ]);
});

test('rubricas: acumulados sobem até o bruto, descem até o líquido e fecham ao centavo', () => {
  const v = rowsOf(WATERFALL());
  const by = Object.fromEntries(v.rows.map(r => [r.key, r]));
  assert.deepEqual([by['0001'].start, by['0001'].end], [0, 2200000]);
  assert.deepEqual([by['0310'].start, by['0310'].end], [2200000, 2680000]);
  assert.deepEqual([by.gross.start, by.gross.end], [0, 3020000]);
  assert.deepEqual([by['2010'].start, by['2010'].end], [3020000, 2408000]);
  assert.deepEqual([by.net.start, by.net.end], [0, 1594715]);
  assert.equal(by['others-deduction'].end, 1594715, 'a última barra de desconto termina no líquido');
  assert.equal(v.closes, true);
  assert.ok(Math.abs(by['2010'].width - 100 * 612000 / 3020000) < 1e-9);
  assert.ok(Math.abs(by['2010'].left - 100 * 2408000 / 3020000) < 1e-9, 'desconto ocupa de fim a início');
  assert.equal(by.net.width, 100 * 1594715 / 3020000);
});

test('rubricas: não fecha quando o líquido do holerite difere da soma das rubricas', () => {
  assert.equal(rowsOf(WATERFALL(RUBRICS(), { net: 1594714 })).closes, false);
});

test('rubricas: par de compensação vira uma só marca de valor zero, com o detalhe no tooltip', () => {
  const v = rowsOf(WATERFALL());
  const comp = v.rows.filter(r => r.tone === 'compensacao');
  assert.equal(comp.length, 1);
  assert.equal(comp[0].label, 'Compensações (líquido zero)');
  assert.equal(comp[0].kind, 'zero');
  assert.equal(comp[0].width, 0);
  assert.match(nbsp(comp[0].value), /R\$ 0,00/);
  assert.match(nbsp(comp[0].tooltip), /MC20.*R\$ 1\.500,00/);
  assert.match(nbsp(comp[0].tooltip), /MC22.*-R\$ 1\.500,00|MC22.*−R\$ 1\.500,00/);
  assert.equal(v.rows.find(r => r.key === 'gross').end, 3020000, 'compensação não entra no bruto');
});

test('rubricas: compensação sem par vira barra com o saldo e o gráfico segue fechando', () => {
  const rubricas = RUBRICS().filter(r => r.codigo !== 'MC22');
  const v = rowsOf(WATERFALL(rubricas, { net: 1744715 }));
  const comp = v.rows.find(r => r.tone === 'compensacao');
  assert.equal(comp.kind, 'item');
  assert.equal(comp.label, 'Compensações');
  assert.equal(v.closes, true);
});

test('rubricas: saldo acumulado negativo entra no domínio e nenhuma barra sai de 0–100%', () => {
  const rubricas = [
    R('0001', 'Salário base', 'vencimento', 'provento', 100000),
    R('MC30', 'Crédito de compensação', 'vencimento', 'compensacao', 100000),
    R('2010', 'IRRF', 'desconto', 'imposto', 150000),
  ];
  const v = rowsOf(WATERFALL(rubricas, { gross: 100000, net: 50000 }));
  assert.equal(v.closes, true);
  for (const row of v.rows) {
    assert.ok(row.left >= 0, `${row.key} começa fora da trilha (${row.left})`);
    assert.ok(row.left + row.width <= 100 + 1e-9, `${row.key} termina fora da trilha (${row.left + row.width})`);
  }
  const ded = v.rows.find(r => r.key === '2010');
  assert.equal(ded.left, 0, 'o desconto começa no mínimo do domínio');
  assert.ok(Math.abs(ded.width - 100) < 1e-9, 'o desconto ocupa o domínio inteiro');
  assert.ok(Math.abs(v.zeroLeft - 100 / 3) < 1e-9, 'linha do zero a um terço do domínio');
});

test('rubricas: sem saldo negativo o domínio segue o bruto e não há linha do zero', () => {
  const v = rowsOf(WATERFALL());
  assert.equal(v.zeroLeft, null);
  const by = Object.fromEntries(v.rows.map(r => [r.key, r]));
  assert.ok(Math.abs(by['0001'].left) < 1e-9);
  assert.ok(Math.abs(by.gross.width - 100) < 1e-9, 'o bruto ocupa o domínio inteiro');
  assert.ok(Math.abs(by.net.left + by.net.width - 100 * 1594715 / 3020000) < 1e-9);
});

test('rubricas: itens abaixo de 1% do bruto são agrupados em "Outros (N itens)" por lado', () => {
  const v = rowsOf(WATERFALL());
  const earn = v.rows.find(r => r.key === 'others-earning');
  assert.equal(earn.label, 'Outros vencimentos (2 itens)');
  assert.match(nbsp(earn.value), /R\$ 200,00/);
  assert.match(nbsp(earn.tooltip), /0610 Hora extra 50%.*R\$ 120,00/);
  assert.match(nbsp(earn.tooltip), /0620 Adicional noturno.*R\$ 80,00/);
  const ded = v.rows.find(r => r.key === 'others-deduction');
  assert.equal(ded.label, 'Outros descontos (2 itens)');
  assert.deepEqual(ded.items.map(i => i.codigo), ['3500', '3510']);
  assert.equal(ded.start - ded.end, 21000);
});

test('rubricas: 1% exato do bruto fica separado e um único item pequeno não é agrupado', () => {
  const rubricas = [
    R('0001', 'Salário', 'vencimento', 'provento', 990000),
    R('0002', 'Gratificação', 'vencimento', 'provento', 10000),
    R('2010', 'IRRF', 'desconto', 'imposto', 200000),
    R('3500', 'Mensalidade', 'desconto', 'outro', 5000),
  ];
  const v = rowsOf(WATERFALL(rubricas, { gross: 1000000, net: 795000 }));
  assert.deepEqual(v.rows.map(r => r.key), ['0001', '0002', 'gross', '2010', '3500', 'deductions', 'net']);
  assert.equal(v.closes, true);
});

test('rubricas: tooltip da rubrica com código, descrição, referência, valor, % do bruto e natureza', () => {
  const v = rowsOf(WATERFALL());
  const irrf = v.rows.find(r => r.key === '2010');
  const text = nbsp(irrf.tooltip);
  assert.match(text, /2010 · IRRF/);
  assert.match(text, /27,5/);
  assert.match(text, /R\$ 6\.120,00.*20,3% do bruto/);
  assert.match(text, /Impostos/);
  assert.equal(irrf.pct, '20,3%');
  assert.doesNotMatch(nbsp(v.rows.find(r => r.key === '3400').tooltip), /Referência/);
});

test('rubricas: resumo acessível, lista para leitor de tela e legenda das naturezas', () => {
  const v = rowsOf(WATERFALL());
  assert.match(nbsp(v.summary), /Bruto R\$ 30\.200,00.*descontos R\$ 14\.252,85.*líquido R\$ 15\.947,15/);
  assert.equal(v.rows.every(r => r.srText.length > 0), true);
  assert.match(nbsp(v.rows[0].srText), /Salário base.*R\$ 22\.000,00.*72,8% do bruto/);
  assert.deepEqual(v.legend.map(l => l.tone), ['provento', 'imposto', 'previdencia', 'consignado', 'outro', 'compensacao', 'net']);
  assert.deepEqual(v.legend.slice(0, 3).map(l => l.label), ['Vencimentos', 'Impostos', 'Previdência (poupança)']);
});

test('rubricas: mais de um holerite no mês escolhe por tipo; sem tipo, o primeiro; tipo desconhecido, o primeiro', () => {
  const data = WATERFALL();
  const plr = { tipo: 'plr', parcela: null, gross: 1000000, net: 850000, blocks: [], grossItems: [], grossChanges: [], changes: [],
    rubricas: [R('0900', 'Participação nos resultados', 'vencimento', 'provento', 1000000), R('1900', 'IRRF s/ PR', 'desconto', 'imposto', 150000)] };
  data.xray['2026-10'].sections.push(plr);
  const first = rowsOf(data);
  assert.deepEqual(first.types.map(t => [t.key, t.label, t.selected]), [['mensal', 'Mensal', true], ['plr', 'PLR / bônus', false]]);
  assert.equal(first.rows[0].key, '0001');
  const second = rowsOf(data, 'pt-BR', null, 'plr');
  assert.equal(second.type, 'plr');
  assert.equal(second.rows[0].key, '0900');
  assert.equal(second.closes, true);
  assert.equal(rowsOf(data, 'pt-BR', null, 'ferias').type, 'mensal');
});

test('rubricas: troca de mês, mês sem holerite e valores zerados', () => {
  const data = WATERFALL();
  data.months = ['2026-10', '2026-09'];
  data.xray['2026-09'] = { month: '2026-09', previousMonth: null, types: [], sections: [] };
  assert.equal(rowsOf(data, 'pt-BR', '2026-09').rows.length, 0);
  assert.equal(rowsOf(data, 'pt-BR', '2026-10').rows.length > 0, true);
  assert.equal(rowsOf({ months: [], xray: {} }), null);
  const zero = rowsOf(WATERFALL([], { gross: 0, net: 0 }));
  assert.equal(zero.closes, true);
  assert.deepEqual(zero.rows.map(r => r.key), ['gross', 'net']);
  assert.equal(zero.rows[1].width, 0);
});

test('rubricas: textos em inglês', () => {
  const v = rowsOf(WATERFALL(), 'en');
  assert.equal(v.rows.find(r => r.key === 'others-deduction').label, 'Other deductions (2 items)');
  assert.equal(v.rows.find(r => r.tone === 'compensacao').label, 'Offsets (net zero)');
  assert.equal(v.rows.find(r => r.key === 'gross').label, 'Gross');
});

test('rubricas: linha Total de descontos fecha o bloco, soma só os descontos e o bruto menos ela é o acumulado', () => {
  const v = rowsOf(WATERFALL());
  const total = v.rows.find(r => r.key === 'deductions');
  assert.equal(total.label, 'Total de descontos');
  assert.equal(total.section, 'deductions');
  assert.match(nbsp(total.value), /[−-]R\$ 14\.252,85/);
  assert.equal(total.negative, true);
  assert.deepEqual([total.start, total.end], [3020000, 3020000 - 1425285]);
  assert.ok(Math.abs(total.width - 100 * 1425285 / 3020000) < 1e-9, 'barra do tamanho do total de descontos');
  assert.equal(total.srText.includes('Total de descontos'), true);
  const keys = v.rows.map(r => r.key);
  assert.ok(keys.indexOf('2010') < keys.indexOf('deductions') && keys.indexOf('deductions') < keys.indexOf('compensation'));
  assert.equal(v.legend.some(l => l.tone === 'descontos'), false, 'o total não entra na legenda das naturezas');
  assert.equal(rowsOf(WATERFALL([R('0001', 'Salário', 'vencimento', 'provento', 100), ], { gross: 100, net: 100 })).rows.some(r => r.key === 'deductions'), false,
    'sem descontos, sem linha de total');
});

test('rubricas: blocos Proventos e Descontos têm título na primeira linha de cada um', () => {
  const v = rowsOf(WATERFALL());
  assert.deepEqual(v.rows.filter(r => r.heading).map(r => [r.key, r.heading]), [['0001', 'Vencimentos'], ['2010', 'Descontos']]);
  assert.deepEqual(v.rows.map(r => r.section).filter((x, i, a) => a.indexOf(x) === i), ['earnings', 'deductions', 'net']);
  assert.equal(rowsOf(WATERFALL(), 'en').rows.find(r => r.heading === 'Earnings').key, '0001');
});

test('rubricas: o código só aparece como sufixo quando duas rubricas do mesmo holerite têm a mesma descrição', () => {
  const rubricas = [
    R('0001', 'Salário base', 'vencimento', 'provento', 2000000),
    R('MC03', 'Férias', 'vencimento', 'provento', 300000),
    R('0500', 'férias ', 'vencimento', 'provento', 200000),
    R('2010', 'IRRF', 'desconto', 'imposto', 500000),
  ];
  const v = rowsOf(WATERFALL(rubricas, { gross: 2500000, net: 2000000 }));
  const by = Object.fromEntries(v.rows.map(r => [r.key, r]));
  assert.deepEqual([by.MC03.codeSuffix, by['0500'].codeSuffix, by['0001'].codeSuffix, by['2010'].codeSuffix], ['MC03', '0500', null, null]);
  assert.equal(by['0001'].label, 'Salário base', 'o rótulo é só a descrição');
  assert.match(by['0001'].srText, /Salário base \(Código 0001\)/, 'leitor de tela ainda ouve o código');
  assert.match(by['0001'].tooltip, /0001 · Salário base/);
  // itens agrupados em "Outros" não contam como exibidos: a descrição repetida dentro do grupo não gera sufixo
  const grouped = rowsOf(WATERFALL([
    R('0001', 'Salário', 'vencimento', 'provento', 1000000), R('0610', 'Extra', 'vencimento', 'provento', 1000),
    R('0620', 'Extra', 'vencimento', 'provento', 1000), R('0630', 'Salário', 'vencimento', 'provento', 1000)], { gross: 1003000, net: 1003000 }));
  assert.equal(grouped.rows.find(r => r.key === '0001').codeSuffix, null);
});

// ─── seções recolhidas ───────────────────────────────────────────────────────

const CONF = status => ({ items: [
  { key: '2026-10:mensal', month: '2026-10', tipo: 'mensal', parcela: null, expected: 1000, date: '2026-10-30', banco: '033', status, credit: status === 'missing' ? null : { id: 't', amount: 1000, accountId: 'acc-a' }, difference: 0 },
  { key: '2026-09:mensal', month: '2026-09', tipo: 'mensal', parcela: null, expected: 1000, date: '2026-09-30', banco: '033', status: 'divergent', credit: { id: 'u', amount: 900, accountId: 'acc-b' }, difference: -100 },
] });

test('conferência: abre sozinha só quando o MAIS RECENTE diverge ou não tem crédito', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const open = status => m.conferenceView({ conference: CONF(status) }).autoOpen;
  assert.deepEqual(['ok', 'divergent', 'missing', 'pending', 'upcoming', 'noDate'].map(open), [false, true, true, false, false, false]);
  assert.equal(m.conferenceView({ conference: { items: [] } }).autoOpen, false);
});

test('conferência: cada linha com crédito diz em qual conta do Actual ele caiu', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const rows = m.conferenceView({ conference: CONF('ok'), accounts: [{ id: 'acc-a', name: 'Conta C' }] }).rows;
  assert.equal(rows[0].creditedLabel, 'Creditado em Conta C');
  assert.equal(rows[1].creditedLabel, 'Creditado', 'conta desconhecida (fechada): rótulo simples');
  const missing = m.conferenceView({ conference: CONF('missing'), accounts: [{ id: 'acc-a', name: 'Conta C' }] }).rows[0];
  assert.equal(missing.creditedLabel, 'Creditado');
  assert.equal(missing.credited, '—');
});

test('resumos das seções recolhidas: conferência, imposto de renda, histórico e ajustes', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const history = months => months.map(month => ({ month, type: 'mensal', parcel: null, net: 1, savings: { total: 1 } }));
  const base = { conference: CONF('ok'), history: history(['2026-10', '2026-09', '2026-01']), natures: [{}, {}], banks: [{ banco: '033' }] };
  const v = m.foldsView(base);
  assert.equal(v.conference.summary, 'Out/26 · Confere');
  assert.equal(v.conference.autoOpen, false);
  assert.equal(v.history.summary, '3 holerites · jan–out/26');
  assert.equal(v.adjust.summary, '2 códigos · 1 banco');
  assert.equal(v.irpf, null, 'sem estimativa, sem resumo');
  assert.equal(m.foldsView({ ...base, conference: CONF('divergent') }).conference.summary, 'Out/26 · Diverge');
  assert.equal(m.foldsView({ ...base, history: history(['2025-11', '2026-10']) }).history.summary, '2 holerites · nov/25–out/26');
  assert.equal(m.foldsView({ ...base, history: history(['2026-10']) }).history.summary, '1 holerite · out/26');
  const none = m.foldsView({ conference: null, history: [], natures: [], banks: [] });
  assert.deepEqual([none.conference, none.history, none.adjust], [null, null, null]);
  assert.equal(m.foldsView({ ...base, natures: [], banks: [{}, {}] }).adjust.summary, '2 bancos');
  const plr = CONF('ok');
  plr.items[0].tipo = 'plr';
  assert.equal(m.foldsView({ ...base, conference: plr }).conference.summary, 'Out/26 · PLR / bônus · Confere');
  const en = holeriteModelFor(createLocaleContext('en')).foldsView(base);
  assert.equal(en.conference.summary, 'Oct/26 · Matches');
  assert.equal(en.history.summary, '3 payslips · jan–oct/26');
});

test('resumo do imposto de renda: saldo a pagar ou a restituir com o valor', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const adjustment = balance => ({ income: 1, deductions: { inss: 0, pension: { deductible: 0, excess: 0, limit: 0 }, dependents: 0, medical: 0, education: 0, total: 0 },
    base: 1, tax: 1, reducer: 0, due: 1, withheld: 0, balance, dependents: 0, tableYear: 2026, approximateTable: false, ignoredTypes: [],
    months: { real: 1, projected: 0, list: [] }, exclusive: {}, divergences: [] });
  const owe = m.foldsView({ irpf: { year: 2026, manual: {}, adjustment: adjustment(123456) } }).irpf.summary;
  assert.match(nbsp(owe), /^A pagar: R\$ 1\.234,56$/);
  assert.match(nbsp(m.foldsView({ irpf: { year: 2026, manual: {}, adjustment: adjustment(-50000) } }).irpf.summary), /^A restituir: .*R\$ 500,00$/);
});

const slip = (tipo, status, parcela = null) => ({ key: `2026-12:${tipo}`, month: '2026-12', tipo, parcela, status,
  expected: 100, date: '2026-12-18', credit: null, difference: null });

test('resumo da conferência cita todos os holerites do mês mais recente e abre se qualquer um diverge', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const items = [slip('decimoTerceiro', 'ok', 2), slip('mensal', 'divergent'), { ...slip('mensal', 'missing'), month: '2026-11' }];
  const fold = m.foldsView({ conference: { items } }).conference;
  assert.equal(fold.summary, 'Dez/26 · 13º salário · 2ª parcela: Confere · Mensal: Diverge');
  assert.equal(fold.autoOpen, true);
});

test('holerite do tipo Outro leva o nome do maior vencimento; sem item nenhum, fica só Outro', () => {
  const m = holeriteModelFor(createLocaleContext('pt-BR'));
  const item = (descricao, valor) => ({ codigo: descricao, descricao, valor });
  const section = { tipo: 'outro', parcela: null, gross: 900, net: 900, blocks: [], changes: [],
    grossItems: [item('AJUDA DE CUSTO', 100), item('PREMIO DE TEMPO', 800)], grossChanges: [], rubricas: [] };
  const data = { conference: { items: [slip('outro', 'ok')] }, xray: { '2026-12': { sections: [section] } }, months: ['2026-12'],
    history: [{ month: '2026-12', type: 'outro', parcel: null, net: 900, savings: {} }] };
  const name = 'Outro · PREMIO DE TEMPO';
  assert.equal(m.conferenceView(data).rows[0].title, `${m.payslipMonthLabel('2026-12')} · ${name}`);
  assert.equal(m.competenceTypes(data, '2026-12').label, name);
  assert.equal(m.historyView(data, '2026-12', null).rows[0].typeLabel, name);
  assert.equal(m.xrayView(data).sections[0].title, name);
  assert.match(m.foldsView(data).conference.summary, /Outro · PREMIO DE TEMPO/);
  assert.equal(m.competenceTypes({ ...data, xray: {} }, '2026-12').label, 'Outro');
});
