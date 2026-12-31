'use strict';
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  creditAttentionView, agendaHorizon, agendaTotals, agendaTodayOrder,
  agendaUntilSalary, creditEndView, envelopeTip, futureTip, futureBalanceItems, oneMonthAheadTip,
  agendaTotalsTip, agendaSalaryTip, reserveView, reserveLiquidityText, cashJudgment,
  monthResultView, monthResultLabel, monthResultTip, recentTransactions, folgaView,
} = require('../web/dashboard-model.js');
const { semNbsp } = require('./_web-harness.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

test('crédito acaba: a data fica no aviso e o tooltip só explica', () => {
  const view = creditEndView({ date: '2026-10-12', exhausted: false, disponivel: 240030 });
  assert.equal(view.text, 'Crédito acaba em 12/10');
  assert.equal(view.tooltip, 'Data em que o saldo e o cheque especial acabam, contando agendamentos, '
    + 'lançamentos futuros e faturas dos próximos 60 dias.');
  const esgotado = creditEndView({ date: null, exhausted: true, disponivel: 0 });
  assert.equal(esgotado.text, 'Crédito esgotado');
  assert.equal(esgotado.tooltip, 'O saldo e o cheque especial já estão zerados hoje.');
  assert.equal(creditEndView({ date: null, exhausted: false, disponivel: 999 }), null);
  assert.equal(creditEndView(null), null);
  assert.equal(creditEndView(undefined), null);
});

test('crédito: consolida riscos por conta e prioriza o tom crítico', () => {
  const result = creditAttentionView({
    accounts: {
      onBudget: [{ id: 'checking' }, { id: 'card' }],
      offBudget: [{ id: 'investment' }],
    },
    profiles: {
      checking: {
        actualAccountId: 'checking', sourceState: 'stale',
        overdraft: { tier: 'estouro' }, creditCard: { tier: 'critico' },
      },
      checkingDuplicate: {
        actualAccountId: 'checking', overdraft: { tier: 'critico' },
      },
      card: { actualAccountId: 'card', creditCard: { tier: 'atencao' } },
      orphan: { actualAccountId: 'missing', overdraft: { tier: 'critico' } },
      investment: { actualAccountId: 'investment', overdraft: { tier: 'saudavel' } },
    },
  });

  assert.equal(result.count, 2, 'a mesma conta não é contada duas vezes');
  assert.equal(result.text, 'Crédito exige atenção · 2 contas');
  assert.equal(result.tone, 'bad');
  assert.equal(result.tooltip,
    'Há cheque especial, cartão ou fatura pedindo atenção. Há dados desatualizados.');
});

test('crédito: usa singular e some quando não há risco acionável', () => {
  const accounts = { onBudget: [{ id: 'card' }], offBudget: [] };
  const warning = creditAttentionView({
    accounts,
    profiles: { card: { actualAccountId: 'card', creditCard: { tier: 'atencao' } } },
  });
  assert.equal(warning.text, 'Crédito exige atenção · 1 conta');
  assert.equal(warning.tone, 'warn');
  assert.equal(creditAttentionView({
    accounts,
    profiles: { card: { actualAccountId: 'card', creditCard: { tier: 'saudavel' } } },
  }), null);
});

// Rotativo é caro e um limite folgado não o denuncia. O cenário sintético fixa
// uma fatura vencida com uso de limite ainda classificado como saudável.
test('crédito: fatura vencida não paga exige atenção crítica mesmo com limite folgado', () => {
  const result = creditAttentionView({
    accounts: { onBudget: [{ id: 'visa', name: 'Cartão Visa A' }, { id: 'cef', name: 'Conta Corrente A' }], offBudget: [] },
    profiles: { visa: { actualAccountId: 'visa', creditCard: { tier: 'ok' } } },
    revolving: { visa: { amount: 777700, dueDate: '2026-09-04', text: 'R$\u00a07.777,00 de fatura atrasada em 04/09 sem pagar (rotativo)' } },
  });
  assert.equal(result.count, 1);
  assert.equal(result.tone, 'bad');
  assert.equal(result.text, 'Crédito exige atenção · 1 conta');
  assert.equal(result.tooltip.replace(/\u00a0/g, ' '),
    'Há cheque especial, cartão ou fatura pedindo atenção.\n'
    + 'Cartão Visa A: R$ 7.777,00 de fatura atrasada em 04/09 sem pagar (rotativo)');
});

test('crédito: rotativo e limite na mesma conta contam uma conta só', () => {
  const result = creditAttentionView({
    accounts: { onBudget: [{ id: 'visa', name: 'Cartão Visa A' }], offBudget: [] },
    profiles: { visa: { actualAccountId: 'visa', creditCard: { tier: 'atencao' } } },
    revolving: { visa: { amount: 100, dueDate: '2026-09-04', text: 'R$\u00a01,00 de fatura atrasada em 04/09 sem pagar (rotativo)' } },
  });
  assert.equal(result.count, 1);
  assert.equal(result.tone, 'bad');
  assert.match(result.tooltip, /Cartão Visa A: .*rotativo/);
});

test('crédito: tooltip nomeia cada cartão no rotativo e os sinais de fatura', () => {
  const result = creditAttentionView({
    accounts: { onBudget: [{ id: 'visa', name: 'Cartão Visa A' }, { id: 'usd', name: 'Card B', currency: 'USD' }],
      offBudget: [] },
    revolving: { visa: { amount: 100, dueDate: '2026-09-04' }, usd: { amount: 200, dueDate: '2026-09-10' } },
    creditShortTerm: { pagamentoFaturaChequeEspecial: { ocorreu: true },
      sinais: { parcelamentoFatura: { ocorreu: true } } },
  });
  const lines = result.tooltip.replace(/\u00a0/g, ' ').split('\n');
  assert.equal(lines.length, 5);
  assert.match(lines[1], /^Cartão Visa A: R\$ 1,00 .*04\/09/);
  assert.match(lines[2], /^Card B: US\$ 2[,.]00 .*10\/09/);
  assert.deepEqual(lines.slice(3), ['fatura paga com cheque especial', 'parcelamento de fatura']);
});

test('crédito: rotativo de conta fora do snapshot não aparece', () => {
  assert.equal(creditAttentionView({
    accounts: { onBudget: [{ id: 'cef', name: 'Conta Corrente A' }], offBudget: [] },
    profiles: {},
    revolving: { visa: { amount: 777700, dueDate: '2026-09-04', text: 'R$\u00a07.777,00 de fatura atrasada em 04/09 sem pagar (rotativo)' } },
  }), null);
});

// ─── Horizonte da agenda (PLAN.md D3) ────────────────────────────────────────

/** @param {...[string, number]} itens */
const agenda = (...itens) => itens.map(([date, amount]) => ({ date, amount }));

test('agenda: horizonte de 7 dias é inclusivo e o resto carrega contagem, data final e saldo', () => {
  const h = agendaHorizon(agenda(['2026-09-14', -250000], ['2026-09-18', -5990], ['2026-09-19', 60000],
    ['2026-09-25', 2000000], ['2026-09-30', -240000]), '2026-09-11', 7);
  assert.equal(h.until, '2026-09-18');
  assert.deepEqual(h.near.map(r => r.date), ['2026-09-14', '2026-09-18'], 'o 7º dia ainda está à vista');
  assert.deepEqual(h.rest.map(r => r.date), ['2026-09-19', '2026-09-25', '2026-09-30']);
  assert.equal(h.restUntil, '2026-09-30');
  assert.equal(h.restTotal, 60000 + 2000000 - 240000, 'saldo líquido com sinal: receita e despesa');
});

// Os cinco regimes do mês (CLAUDE.md): o horizonte recorta a LISTA, então cada
// regime só muda o que cai de cada lado do corte.
test('agenda: cinco regimes do mês', () => {
  const mes = agenda(['2026-09-05', -60000], ['2026-09-15', -7280], ['2026-09-25', 2000000],
    ['2026-09-30', -240000]);
  /** @param {string} hoje */
  const aVencer = hoje => mes.filter(r => r.date > hoje);

  let h = agendaHorizon(aVencer('2026-09-01'), '2026-09-01', 7);
  assert.deepEqual([h.near.length, h.rest.length], [1, 3], 'dia 1: o salário ainda está atrás do expansor');

  h = agendaHorizon(aVencer('2026-09-15'), '2026-09-15', 7);
  assert.deepEqual([h.near.length, h.rest.length], [0, 2],
    'dia 15: nada nos 7 dias — a página diz "nada vence até" e mostra o expansor');

  h = agendaHorizon(aVencer('2026-09-25'), '2026-09-25', 7);
  assert.deepEqual([h.near.length, h.rest.length, h.restUntil], [1, 0, null],
    'dia 25 (salário cai hoje, vem em "Hoje"): resto vazio, sem expansor');

  h = agendaHorizon(agenda(['2026-10-01', -1], ['2026-10-07', -1], ['2026-10-08', -1],
    ['2026-10-14', -1]), '2026-09-30', 7);
  assert.equal(h.until, '2026-10-07', 'último dia: o fallback de 15 dias cruza a virada do mês');
  assert.deepEqual(h.rest.map(r => r.date), ['2026-10-08', '2026-10-14']);

  h = agendaHorizon([], '2026-09-11', 7);
  assert.deepEqual([h.near, h.rest, h.restUntil, h.restTotal], [[], [], null, 0],
    'mês fechado: o backend não manda agenda');
});

// O `upcoming` do mês em andamento termina no fim do mês: quando hoje + 7 chega
// lá, prometer "7 dias" mentiria sobre uma lista que para antes.
test('agenda: com o fim do mês dentro dos 7 dias, a seção vira "até o fim do mês"', () => {
  let h = agendaHorizon(agenda(['2026-09-25', -1], ['2026-09-29', -1]), '2026-09-22', 7);
  assert.deepEqual([h.nearLabel, h.until], ['Próximos 7 dias', '2026-09-29'],
    'faltam 8 dias: o horizonte de 7 ainda cabe no mês');

  h = agendaHorizon(agenda(['2026-09-25', -1], ['2026-09-30', -1]), '2026-09-23', 7);
  assert.deepEqual([h.nearLabel, h.until], ['Próximos até o fim do mês', '2026-09-30'],
    'faltam exatamente 7 dias: igual também vira fim do mês');
  assert.deepEqual(h.near.map(r => r.date), ['2026-09-25', '2026-09-30']);

  h = agendaHorizon(agenda(['2026-09-30', -1]), '2026-09-24', 7);
  assert.deepEqual([h.nearLabel, h.until, h.rest.length], ['Próximos até o fim do mês', '2026-09-30', 0]);

  h = agendaHorizon(agenda(['2027-02-28', -1]), '2027-02-21', 7);
  assert.deepEqual([h.nearLabel, h.until], ['Próximos até o fim do mês', '2027-02-28'],
    'fevereiro de 28 dias');

  h = agendaHorizon([], '2026-09-26', 7);
  assert.equal(h.nearLabel, 'Próximos até o fim do mês', 'lista vazia não passa do mês');
});

// Fallback D5 (daemon/pagedata.js): sem nada no resto do mês, a lista é a do mês
// que vem — "até o fim do mês" seria falso.
test('agenda: lista que passa do fim do mês mantém "Próximos 7 dias"', () => {
  const h = agendaHorizon(agenda(['2026-10-01', -1], ['2026-10-07', -1], ['2026-10-08', -1]),
    '2026-09-30', 7);
  assert.deepEqual([h.nearLabel, h.until], ['Próximos 7 dias', '2026-10-07']);
  assert.deepEqual(h.rest.map(r => r.date), ['2026-10-08']);
});

test('agenda: restUntil é a maior data, mesmo com a lista fora de ordem', () => {
  const h = agendaHorizon(agenda(['2026-09-30', -1], ['2026-09-20', -1]), '2026-09-11', 7);
  assert.equal(h.restUntil, '2026-09-30');
});

// ─── Saldo dos agendamentos (linha de fechamento do card) ────────────────────
// Soma o que ainda está agendado: atrasados, hoje pendente e o mês inteiro
// (inclui o que está atrás do expansor). Pago de hoje já aconteceu.

test('total agendado: soma assinada das três listas e conta os lançamentos', () => {
  const r = agendaTotals(
    [{ amount: -1000 }, { amount: -17500 }],       // atrasados
    [{ amount: -500 }, { amount: 3000 }],         // hoje (pendentes)
    [{ amount: 200000 }, { amount: -60000 }],     // próximos + depois
  );
  assert.equal(r.net, -1000 - 17500 - 500 + 3000 + 200000 - 60000);
  assert.equal(r.count, 6);
});

test('total agendado: pago hoje fica de fora da soma e da contagem', () => {
  const r = agendaTotals(
    [],
    [{ amount: -2000, status: 'paid' }, { amount: -500, status: 'pending' }],
    [{ amount: 3000 }],
  );
  assert.equal(r.net, -500 + 3000);
  assert.equal(r.count, 2);
});

test('total agendado: listas vazias, nulas e amount ausente não viram NaN', () => {
  assert.deepEqual(agendaTotals([], [], []), { net: 0, count: 0, inflow: 0, outflow: 0, until: null });
  assert.deepEqual(agendaTotals(null, undefined, null), { net: 0, count: 0, inflow: 0, outflow: 0, until: null });
  const r = agendaTotals([{ amount: 1000 }], [{ status: 'pending' }], []);
  assert.equal(r.net, 1000, 'amount ausente não entra na soma');
  assert.equal(r.count, 1, 'amount ausente não entra na contagem');
});

test('total agendado: amount 0 é contado e não muda a soma', () => {
  const r = agendaTotals([], [{ amount: 0, status: 'pending' }], [{ amount: 1000 }]);
  assert.equal(r.net, 1000);
  assert.equal(r.count, 2, 'item zerado ainda é um lançamento agendado');
});

test('total agendado: separa entradas e saídas, com sinal, e fecha no saldo', () => {
  const r = agendaTotals(
    [{ amount: -60000 }, { amount: 60000 }],
    [{ amount: -2000, status: 'paid' }, { amount: 0, status: 'pending' }],
    [{ amount: -27500 }, { amount: 5000 }],
  );
  assert.equal(r.inflow, 65000, 'entradas somam só os créditos');
  assert.equal(r.outflow, -87500, 'saídas são negativas e não levam o pago de hoje');
  assert.equal(r.inflow + r.outflow, r.net);
});

test('total agendado: horizonte é a data do último lançamento somado', () => {
  const r = agendaTotals(
    [{ amount: -1000, date: '2026-09-07' }],
    [{ amount: -500, date: '2026-10-20', status: 'paid' }],
    [{ amount: 3000, date: '2026-10-15' }, { amount: -200, date: '2026-09-30' }],
  );
  assert.equal(r.until, '2026-10-15', 'o pago de hoje não estende o horizonte');
  assert.equal(agendaTotals([], [], []).until, null);
  assert.equal(agendaTotals([{ amount: -100 }], [], []).until, null, 'sem data não inventa horizonte');
});

// Hoje na Agenda: o que já foi pago vem antes, e dentro de cada bloco o
// crédito vem antes do débito.

test('hoje: pagos primeiro, e entre os pagos o crédito abre a lista', () => {
  const r = agendaTodayOrder([
    { name: 'luz', amount: -9000, status: 'pending' },
    { name: 'aluguel', amount: -250000, status: 'paid' },
    { name: 'bônus', amount: 40000, status: 'pending' },
    { name: 'salário', amount: 900000, status: 'paid' },
    { name: 'internet', amount: -12000, status: 'paid' },
  ]);
  assert.deepEqual(r.map(x => x.name), ['salário', 'aluguel', 'internet', 'bônus', 'luz']);
});

test('hoje: não muta a lista recebida e aceita vazio/nulo', () => {
  const lista = [{ name: 'a', amount: -1, status: 'pending' }, { name: 'b', amount: 1, status: 'paid' }];
  agendaTodayOrder(lista);
  assert.deepEqual(lista.map(x => x.name), ['a', 'b']);
  assert.deepEqual(agendaTodayOrder(null), []);
});

// ─── Até o salário ───────────────────────────────────────────────────────────
// Saldo do que vence ANTES do dia do salário: atrasados, hoje pendente e
// próximos. O dia do salário fica fora, e a linha some quando ele cai.

const SALARY = { id: 'sal', name: 'Salário', date: '2026-10-20', overdue: false };
/** Hoje e o horizonte da lista aberta (hoje + 7), como a Agenda passa. */
function at(todayIso) {
  return { todayIso, horizonUntil: agendaHorizon([], todayIso, 7).until };
}

test('até o salário: dia 1, salário ainda por vir, soma o mês até a véspera', () => {
  const r = agendaUntilSalary(
    [],
    [{ id: 'a', amount: -10000, date: '2026-10-01', status: 'pending' }],
    [
      { id: 'b', amount: -50000, date: '2026-10-05' },
      { id: 'c', amount: -20000, date: '2026-10-19' },
      { id: 'sal', amount: 900000, date: '2026-10-20' },
      { id: 'd', amount: -30000, date: '2026-10-25' },
    ],
    SALARY, at('2026-10-01'),
  );
  assert.deepEqual(r, {
    net: -80000, count: 3, inflow: 0, outflow: -80000, date: '2026-10-20',
    shown: { net: -60000, count: 2 },
    hidden: { net: -20000, count: 1, until: '2026-10-19' },
  });
});

test('até o salário: dia 15, atrasado entra, pago de hoje não, crédito abate', () => {
  const r = agendaUntilSalary(
    [{ id: 'late', amount: -7000, date: '2026-10-10' }],
    [
      { id: 'p', amount: -2000, date: '2026-10-15', status: 'paid' },
      { id: 'q', amount: -1000, date: '2026-10-15', status: 'pending' },
    ],
    [{ id: 'reemb', amount: 5000, date: '2026-10-17' }, { id: 'x', amount: -4000, date: '2026-10-18' }],
    SALARY, at('2026-10-15'),
  );
  assert.equal(r.net, -7000 - 1000 + 5000 - 4000);
  assert.equal(r.count, 4);
  assert.equal(r.inflow, 5000);
  assert.equal(r.outflow, -12000);
});

test('até o salário: o que vence no dia do salário fica fora', () => {
  const r = agendaUntilSalary(
    [], [],
    [{ id: 'mesmo-dia', amount: -40000, date: '2026-10-20' }, { id: 'antes', amount: -1000, date: '2026-10-19' }],
    SALARY, at('2026-10-12'),
  );
  assert.equal(r.net, -1000);
  assert.equal(r.count, 1);
});

test('até o salário: salário hoje e pendente conta só os atrasados', () => {
  const today = { ...SALARY, date: '2026-10-20' };
  const r = agendaUntilSalary(
    [{ id: 'late', amount: -3000, date: '2026-10-18' }],
    [
      { id: 'sal', amount: 900000, date: '2026-10-20', status: 'pending' },
      { id: 'hoje', amount: -8000, date: '2026-10-20', status: 'pending' },
    ],
    [{ id: 'depois', amount: -1000, date: '2026-10-22' }],
    today, at('2026-10-20'),
  );
  assert.equal(r.net, -3000);
  assert.equal(r.count, 1);
});

test('até o salário: salário atrasado não entra na própria soma', () => {
  const late = { id: 'sal', name: 'Salário', date: '2026-10-22', overdue: true };
  const r = agendaUntilSalary(
    [{ id: 'sal', amount: 900000, date: '2026-10-20' }, { id: 'conta', amount: -6000, date: '2026-10-21' }],
    [{ id: 'hoje', amount: -500, date: '2026-10-22', status: 'pending' }],
    [{ id: 'amanha', amount: -100, date: '2026-10-23' }],
    late, at('2026-10-22'),
  );
  assert.equal(r.net, -6000, 'só o atrasado que não é o salário');
  assert.equal(r.count, 1);
});

test('até o salário: nada pendente antes do salário dá contagem zero, não null', () => {
  const r = agendaUntilSalary([], [], [{ id: 'd', amount: -1000, date: '2026-10-25' }], SALARY, at('2026-10-02'));
  assert.deepEqual(r, {
    net: 0, count: 0, inflow: 0, outflow: 0, date: '2026-10-20',
    shown: { net: 0, count: 0 }, hidden: { net: 0, count: 0, until: null },
  });
});

test('até o salário: sem salário pendente (já caiu, último dia, mês seguinte) não há linha', () => {
  const upcomingNextMonth = [{ id: 'n', amount: -1000, date: '2026-11-03' }];
  assert.equal(agendaUntilSalary([], [], upcomingNextMonth, null, at('2026-10-31')), null);
  assert.equal(agendaUntilSalary([], [], [], undefined, at('2026-10-25')), null);
});

test('até o salário: listas nulas e amount ausente não viram NaN', () => {
  const r = agendaUntilSalary(null, undefined, [{ id: 'x', date: '2026-10-05' }], SALARY, at('2026-10-01'));
  assert.deepEqual(r, {
    net: 0, count: 0, inflow: 0, outflow: 0, date: '2026-10-20',
    shown: { net: 0, count: 0 }, hidden: { net: 0, count: 0, until: null },
  });
});

test('até o salário: salário além do horizonte decompõe em na lista + nos outros', () => {
  // Dia 7, salário dia 23: a lista aberta vai até 14; de 15 a 22 está no expansor.
  const salary = { id: 'sal', name: 'Salário', date: '2026-10-23', overdue: false };
  const r = agendaUntilSalary(
    [{ id: 'late', amount: -10000, date: '2026-10-05' }],
    [{ id: 'hoje', amount: -5000, date: '2026-10-07', status: 'pending' }],
    [
      { id: 'perto', amount: 2000, date: '2026-10-14' },
      { id: 'longe-1', amount: -30000, date: '2026-10-15' },
      { id: 'longe-2', amount: 1000, date: '2026-10-22' },
      { id: 'sal', amount: 900000, date: '2026-10-23' },
      { id: 'depois', amount: -7000, date: '2026-10-30' },
    ],
    salary, at('2026-10-07'),
  );
  assert.deepEqual(r?.shown, { net: -13000, count: 3 });
  assert.deepEqual(r?.hidden, { net: -29000, count: 2, until: '2026-10-22' });
  assert.equal(r?.net, r.shown.net + r.hidden.net, 'as partes fecham com a linha');
  assert.equal(r?.count, 5);
  assert.equal(r?.inflow, 3000);
  assert.equal(r?.outflow, -45000);
});

test('até o salário: salário dentro do horizonte não tem parte escondida', () => {
  // Dia 25, salário dia 28 (último dia útil): o horizonte vai até o fim do mês.
  const salary = { id: 'sal', name: 'Salário', date: '2026-10-28', overdue: false };
  const r = agendaUntilSalary([], [],
    [{ id: 'a', amount: -1000, date: '2026-10-27' }, { id: 'sal', amount: 900000, date: '2026-10-28' }],
    salary, at('2026-10-25'));
  assert.deepEqual(r?.hidden, { net: 0, count: 0, until: null });
  assert.deepEqual(r?.shown, { net: -1000, count: 1 });
});

test('até o salário: tudo antes do salário escondido deixa a lista com zero', () => {
  const r = agendaUntilSalary([], [], [{ id: 'x', amount: -2500, date: '2026-10-18' }], SALARY, at('2026-10-02'));
  assert.deepEqual(r?.shown, { net: 0, count: 0 });
  assert.deepEqual(r?.hidden, { net: -2500, count: 1, until: '2026-10-18' });
});

// Bloco Pendências: cada pendência uma vez, na ordem de impacto, com o link de
// onde se resolve. "Sem categoria" vem da contagem do mês que o Dashboard já tem.
test('pendências: ordem por impacto, texto concreto, valor com sinal e destino de cada uma', () => {
  const { pendenciasView } = require('../web/dashboard-model');
  const view = pendenciasView({ unchecked: [], items: [
    { source: 'fatura', id: 'fatura:c1:2026-10-15', name: 'Cartão Um', amount: 90000, date: '2026-10-15', estimated: true },
    { source: 'projecao', id: 'projecao:c9', name: 'Cartão Nove' },
    { source: 'divida', id: 'divida:d1', name: 'Empréstimo', date: '2026-08-20', days: 53 },
    { source: 'consentimento', id: 'consentimento:i2', name: 'Banco Dois', state: 'consent-expiring', date: '2026-10-20' },
    { source: 'importacao', id: 'importacao:c1', name: 'Cartão Um', count: 2, amount: -18000 },
    { source: 'saldo', id: 'saldo:a', name: 'Conta A', amount: -1500, date: '2026-10-12' },
  ] }, { uncategorized: { count: 3, total: 45000 }, consentLabels: { 'consent-expiring': 'Expirando' } });
  assert.deepEqual(view.rows.map(row => [row.id, row.text, row.detail, row.amount, row.tone, row.href]), [
    ['saldo:a', 'Conta A · saldo divergente', 'em 12/10', -1500, 'bad', '/contas'],
    ['importacao:c1', 'Cartão Um · fatura duplicada', '2 lançamentos', -18000, 'bad', '/contas'],
    ['consentimento:i2', 'Banco Dois · Open Finance', 'Expirando em 20/10', undefined, 'warn', '/configuracao'],
    ['divida:d1', 'Empréstimo · dívida parada', 'desde 20/08', undefined, 'warn', '/contas'],
    ['fatura:c1:2026-10-15', 'Cartão Um · fatura a pagar', 'est. até 15/10', -90000, 'warn', '/contas'],
    ['projecao:c9', 'Cartão Nove · cartão sem fatura', 'fora do saldo', undefined, 'warn',
      '/forecast?conta=bancos#fc-projecao'],
    ['categoria:mes', '3 lançamentos sem categoria neste mês', view.rows.at(-1).detail, undefined, 'warn', '/transacoes'],
  ]);
  assert.match(view.rows.at(-1).detail.replace(/\u00a0/g, ' '), /^R\$ 450,00$/);
  assert.equal(view.unchecked, null);
  assert.ok(view.rows.every(row => row.tooltip.length > 20));
});

test('pendências: agendamentos sem categoria têm um título só, sinal no valor e o efeito presente', () => {
  const { pendenciasView } = require('../web/dashboard-model');
  const entry = (name, amount, id = name) => ({ id, name, amount, date: '2026-10-20' });
  const row = entries => pendenciasView({ unchecked: [], items: [{ source: 'agendamento-sem-categoria',
    id: 'agendamento-sem-categoria', count: new Set(entries.map(item => item.id)).size, entries }] }).rows[0];
  const plain = text => text.replace(/\u00a0/g, ' ');
  const inflow = row([entry('Reembolso', 60000)]);
  assert.equal(inflow.text, 'Agendamento sem categoria');
  assert.equal(plain(inflow.detail), 'Reembolso +R$ 600,00');
  assert.equal(inflow.href, '/agendamentos');
  assert.equal(inflow.tone, 'warn');
  assert.match(inflow.tooltip, /a entrada abate.*não conta como receita.*categorize o agendamento no Actual/);
  assert.doesNotMatch(inflow.tooltip, /orçado/);
  const outflow = row([entry('Aluguel', -150000), entry('Luz', -20000)]);
  assert.equal(outflow.text, '2 agendamentos sem categoria');
  assert.equal(plain(outflow.detail), 'Aluguel −R$ 1.500,00, Luz −R$ 200,00');
  assert.match(outflow.tooltip, /a saída conta como despesa.*não desconta do valor orçado.*no Actual/);
  assert.doesNotMatch(outflow.tooltip, /receita/);
  const both = row([entry('A', 100), entry('B', -200), entry('C', -300), entry('D', -400), entry('E', -500)]);
  assert.equal(both.text, '5 agendamentos sem categoria');
  assert.equal(plain(both.detail), 'A +R$ 1,00, B −R$ 2,00, C −R$ 3,00 e mais 2');
  assert.match(both.tooltip, /não conta como receita.*não desconta do valor orçado.*no Actual/);
  const split = row([entry('Dividido', 5000, 'd'), entry('Dividido', -5000, 'd')]);
  assert.equal(split.text, 'Agendamento sem categoria', 'um agendamento, duas linhas');
  assert.equal(plain(split.detail), 'Dividido +R$ 50,00, Dividido −R$ 50,00');
  const failed = pendenciasView({ items: [], unchecked: ['agendamento-sem-categoria'] });
  assert.equal(failed.unchecked, 'Não conferido agora: agendamentos sem categoria');
});

test('pendências: fonte que falhou aparece como não conferida; sem nada, o bloco não existe', () => {
  const { pendenciasView } = require('../web/dashboard-model');
  const failed = pendenciasView({ items: [], unchecked: ['saldo', 'projecao'] });
  assert.deepEqual(failed.rows, []);
  assert.equal(failed.unchecked, 'Não conferido agora: guarda de saldo, saldo bancário por conta');
  assert.equal(pendenciasView({ items: [], unchecked: [] }, { uncategorized: { count: 0, total: 0 } }), null);
  assert.equal(pendenciasView(null), null);
  assert.equal(pendenciasView(undefined, { uncategorized: { count: 1, total: 100 } }).rows[0].text,
    '1 lançamento sem categoria neste mês');
  // Estado de consentimento sem rótulo conhecido sai como veio; os que não expiram em data são falha.
  const consent = pendenciasView({ unchecked: [], items: [
    { source: 'consentimento', id: 'consentimento:i3', name: 'Banco Três', state: 'login-error', date: null }] });
  assert.deepEqual([consent.rows[0].detail, consent.rows[0].tone], ['login-error', 'bad']);
  const espera = pendenciasView({ unchecked: [], items: [
    { source: 'consentimento', id: 'consentimento:i4', name: 'Banco Quatro', state: 'waiting-user-input', date: null }] },
  { consentLabels: { 'waiting-user-input': 'Aguardando você' } });
  assert.equal(espera.rows[0].detail, 'Aguardando você');
  assert.match(espera.rows[0].tooltip, /ação sua/);
});

test('pendências: compras a conciliar com singular/plural e link que abre o painel da fonte', () => {
  const { pendenciasView } = require('../web/dashboard-model');
  const view = pendenciasView({ unchecked: [], items: [
    { source: 'conciliacao-mercado-livre', id: 'conciliacao:mercado-livre', name: 'mercado-livre', count: 2 },
    { source: 'conciliacao-amazon', id: 'conciliacao:amazon', name: 'amazon', count: 3 },
  ] });
  assert.deepEqual(view.rows.map(row => [row.id, row.text, row.href]), [
    ['conciliacao:amazon', '3 compras da Amazon para conciliar', '/transacoes?conciliar=amazon'],
    ['conciliacao:mercado-livre', '2 compras do Mercado Livre para conciliar', '/transacoes?conciliar=mercado-livre'],
  ]);
  const one = pendenciasView({ unchecked: [], items: [
    { source: 'conciliacao-amazon', id: 'conciliacao:amazon', name: 'amazon', count: 1 },
    { source: 'conciliacao-mercado-livre', id: 'conciliacao:mercado-livre', name: 'mercado-livre', count: 1 }] });
  assert.deepEqual(one.rows.map(row => row.text), ['1 compra da Amazon para conciliar', '1 compra do Mercado Livre para conciliar']);
  const failed = pendenciasView({ items: [], unchecked: ['conciliacao-amazon'] });
  assert.match(failed.unchecked, /Amazon/);
});

// Manchete "Posso gastar hoje" em Tracking: a folga até o salário.
const folgaBase = (over = {}, components = {}) => ({
  mode: 'tracking', perDay: 27008, available: 216070, daysRemaining: 8, until: '2026-06-20', horizonEnd: '2026-06-19',
  untilSalary: true, salaryOverdue: false, partial: false, ...over,
  components: { bankBalance: 456070, commitments: 180000, bills: 0, aportes: 0, essentials: 60000, margin: null,
    creditLimit: 500000, undatedCards: 0, ...components },
});

/** Linhas do tooltip da folga, de cima para baixo. */
const folgaLines = view => semNbsp(view.tooltip).split('\n');

test('folga: período curto, composição sem data repetida e resultado com o teto diário', () => {
  const { folgaView } = require('../web/dashboard-model');
  const view = folgaView(folgaBase({}, { bills: 15000, aportes: 5000, margin: 30000, marginSource: 'manual' }));
  assert.deepEqual([view.label, semNbsp(view.value), view.unit, view.ctx],
    ['posso gastar hoje', 'R$ 270,08', '/dia', 'até o salário · 20/06']);
  assert.deepEqual(folgaLines(view), [
    'Até 19/06 · salário em 20/06',
    'Saldo bancário R$ 4.560,70',
    '− Agendamentos R$ 1.800,00',
    '− Faturas de cartão R$ 150,00',
    '− Aportes R$ 50,00',
    '− Essenciais estimados R$ 600,00',
    '− Margem de segurança: R$ 300,00 — definida manualmente',
    'Folga R$ 2.160,70',
    'Teto diário: R$ 270,08 (R$ 2.160,70 ÷ 8 dias)',
    'Fora da conta: receitas futuras',
  ]);
  assert.ok(!view.tooltip.includes('\n\n'), 'tooltip compacto, sem blocos em branco');
  assert.doesNotMatch(view.tooltip, /Essenciais sem agendamento|Cartão sem data|Margem automática não calculada/);
  assert.doesNotMatch(view.tooltip, /<[a-z]/i, 'tooltip é texto, não HTML');
});

test('folga: a falta só menciona o cheque especial quando passa dele', () => {
  const { folgaView } = require('../web/dashboard-model');
  const estoura = folgaView(folgaBase({ available: -2888171, perDay: null }, { creditLimit: 1500000 }));
  assert.equal(semNbsp(estoura.ctx), 'salário em 20/06');
  assert.equal(estoura.valueTone, 'neg');
  assert.ok(folgaLines(estoura).includes(
    'Mesmo usando todo o cheque especial, ainda faltariam R$ 13.881,71.'));
  for (const creditLimit of [1500000, 0]) {
    const cabe = folgaView(folgaBase({ available: -500000, perDay: null }, { creditLimit }));
    assert.ok(!cabe.tooltip.includes('cheque especial'));
  }
  const comFolga = folgaView(folgaBase({}, { creditLimit: 1500000 }));
  assert.equal(comFolga.valueTone, undefined);
  assert.ok(!comFolga.tooltip.includes('cheque especial'));
});

test('folga: o dia do salário fica fora em uma linha, sem entram/saem/restam', () => {
  const { folgaView } = require('../web/dashboard-model');
  const view = folgaView(folgaBase({ until: '2026-11-25', horizonEnd: '2026-11-24', payday: '2026-11-25' },
    { paydayIncome: 400000, paydayOutflows: 12000, aportesOnPayday: 50000 }));
  assert.ok(!('paydayLine' in view), 'a linha visível extra não volta');
  assert.doesNotMatch(view.tooltip, /Dia do salário|entram|saem|restam|Aporte do mês|folha/i);
  assert.equal(folgaLines(view).at(-1), 'Fora da conta: salário de R$ 4.000,00');
});

test('folga: aporte só entra como linha quando há reserva de fato, sem notas de folha', () => {
  const { folgaView } = require('../web/dashboard-model');
  const fora = folgaView(folgaBase({}, { aportes: 0, aportesOnPayday: 50000, aportesPayroll: 30000 }));
  assert.ok(!/aporte|folha/i.test(fora.tooltip), fora.tooltip);
  const reservado = folgaView(folgaBase({}, { aportes: 5000 }));
  assert.ok(folgaLines(reservado).includes('− Aportes R$ 50,00'));
});

test('folga: a fonte do salário pelo holerite sai do tooltip', () => {
  const { folgaView } = require('../web/dashboard-model');
  const view = folgaView(folgaBase({ salarySource: { source: 'holerite', month: '2026-05' } }));
  assert.doesNotMatch(view.tooltip, /holerite/i);
});

test('folga: margem zero é linha, não definida some, automática indisponível é aviso curto', () => {
  const { folgaView } = require('../web/dashboard-model');
  const zero = folgaView(folgaBase({}, { margin: 0, marginSource: 'manual' }));
  assert.ok(folgaLines(zero).includes('− Margem de segurança: R$ 0,00 — definida manualmente'));
  assert.doesNotMatch(zero.tooltip, /não definida|não foi possível|não calculada/);
  const manual = folgaView(folgaBase({}, { margin: null, marginSource: 'manual' }));
  assert.doesNotMatch(manual.tooltip, /margem/i);
  const auto = folgaView(folgaBase({}, { margin: null, marginSource: 'agendado' }));
  assert.ok(folgaLines(auto).includes('Margem automática não calculada (custo mensal agendado); resultado incompleto'));
  for (const [source, label] of Object.entries({ agendado: /custo mensal agendado/, media: /despesa média · 3 meses/, manual: /definida manualmente/ })) {
    assert.match(folgaView(folgaBase({}, { margin: 30000, marginSource: source })).tooltip, label);
  }
});

test('folga: o tooltip da falta explica sem a conta e mantém os avisos de dado incompleto', () => {
  const { folgaView } = require('../web/dashboard-model');
  const semFolga = folgaView(folgaBase({ available: -236602, perDay: null, partial: true },
    { bankBalance: -135347, commitments: 91255, bills: 10000, essentials: null, undatedCards: 1 }));
  assert.deepEqual([semFolga.label, semFolga.unit, semNbsp(semFolga.ctx)],
    ['falta até o salário', undefined, 'salário em 20/06 · parcial']);
  // "Falta" já carrega o sentido: o valor é magnitude, nunca "−R$" (sem dupla negação).
  assert.equal(semNbsp(semFolga.value), 'R$ 2.366,02');
  assert.deepEqual(folgaLines(semFolga), [
    'Quanto falta para pagar o que vence até o próximo salário: agendamentos, faturas de cartão '
      + 'e uma estimativa do essencial, descontado o saldo das contas. O salário e as receitas '
      + 'ainda não recebidas não entram.',
    'Até 19/06 · salário em 20/06',
    'Essenciais sem agendamento não projetados; a falta real pode ser maior',
    'Cartão sem data de fatura fora da conta; a falta real pode ser maior',
  ]);
  assert.doesNotMatch(semFolga.tooltip, /R\$/);
  assert.equal(folgaView(null), null);
});

test('folga: aviso de resultado incompleto segue o sentido da folga ou da falta', () => {
  const { folgaView } = require('../web/dashboard-model');
  const comFolga = folgaView(folgaBase({}, { essentials: null, undatedCards: 1 }));
  const folgaLinesArr = folgaLines(comFolga);
  assert.ok(folgaLinesArr.includes('Essenciais sem agendamento não projetados; a folga real pode ser menor'),
    'folga positiva: a despesa omitida só pode diminuir a folga');
  assert.ok(folgaLinesArr.includes('Cartão sem data de fatura fora da conta; a folga real pode ser menor'));
  const comFalta = folgaView(folgaBase({ available: -100000, perDay: null },
    { essentials: null, undatedCards: 1 }));
  const faltaLines = folgaLines(comFalta);
  assert.ok(faltaLines.includes('Essenciais sem agendamento não projetados; a falta real pode ser maior'),
    'falta: a despesa omitida só pode aumentar a falta');
  assert.ok(faltaLines.includes('Cartão sem data de fatura fora da conta; a falta real pode ser maior'));
  assert.ok(![...folgaLinesArr, ...faltaLines].some(line => /subestimad|superestimad|underestimated/i.test(line)));
});

test('folga: sem salário mantém data e motivo, sem inventar payday', () => {
  const { folgaView } = require('../web/dashboard-model');
  const atrasado = folgaView(folgaBase({ available: -1, perDay: null, untilSalary: false, salaryOverdue: true,
    until: '2026-08-11', horizonEnd: '2026-08-11' }));
  assert.deepEqual([atrasado.label, semNbsp(atrasado.ctx)], ['falta até 11/08', 'salário atrasado']);
  assert.match(atrasado.tooltip, /o que vence no período/);
  assert.doesNotMatch(atrasado.tooltip, /salário/, 'não inventa payday');
  const sem = folgaView(folgaBase({ available: -1, perDay: null, untilSalary: false, until: '2026-08-11',
    horizonEnd: '2026-08-11' }));
  assert.doesNotMatch(sem.tooltip, /salário/);
  assert.equal(folgaView(folgaBase({ untilSalary: false, until: '2026-08-11' })).ctx, 'até 11/08 · sem salário agendado');
  assert.equal(folgaView(folgaBase({ untilSalary: false, salaryOverdue: true, until: '2026-08-11', partial: true })).ctx,
    'até 11/08 · salário atrasado · parcial');
  const zero = folgaView(folgaBase({ available: 0, perDay: null }));
  assert.deepEqual([zero.label, zero.unit], ['sem folga até o salário', undefined]);
  assert.equal(semNbsp(zero.value), 'R$ 0,00');
  assert.ok(folgaLines(zero).includes('Folga R$ 0,00'));
});

test('folga: teto diário usa os dias e o arredondamento do payload', () => {
  const { folgaView } = require('../web/dashboard-model');
  const umDia = folgaView(folgaBase({ available: 100, perDay: 100, daysRemaining: 1 }));
  assert.ok(folgaLines(umDia).includes('Teto diário: R$ 1,00 (R$ 1,00 ÷ 1 dia)'));
});

test('folga: a última linha combina salário e receitas agendadas', () => {
  const { folgaView } = require('../web/dashboard-model');
  const receita = [{ date: '2026-06-10', name: 'Reembolso', amount: 50000 }];
  const comSalario = folgaView(folgaBase({}, { paydayIncome: 300000, forecastIncomeTotal: 50000,
    forecastIncomeItems: receita }));
  assert.equal(folgaLines(comSalario).at(-1), 'Fora da conta: salário de R$ 3.000,00 e receitas agendadas');
  const semSalario = folgaView(folgaBase({}, { forecastIncomeTotal: 50000, forecastIncomeItems: receita }));
  assert.equal(folgaLines(semSalario).at(-1), 'Fora da conta: receitas futuras');
  const soSalario = folgaView(folgaBase({}, { paydayIncome: 300000 }));
  assert.equal(folgaLines(soSalario).at(-1), 'Fora da conta: salário de R$ 3.000,00');
  const nada = folgaView(folgaBase({ untilSalary: false }));
  assert.ok(!folgaLines(nada).some(line => line.startsWith('Fora da conta')));
});

test('folga: o tooltip curto se mantém em inglês', () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const en = require('../web/dashboard-model.js').createForLocale(createLocaleContext('en'));
  const view = en.folgaView(folgaBase({}, { bills: 15000, undatedCards: 1 }));
  const lines = folgaLines(view);
  assert.equal(lines[0], 'Through Jun 19 · payday on Jun 20');
  assert.ok(lines.includes('Bank balance R$ 4,560.70'));
  assert.ok(lines.includes('− Scheduled commitments R$ 1,800.00'));
  assert.ok(lines.includes('− Estimated essentials R$ 600.00'));
  assert.ok(lines.includes('Allowance R$ 2,160.70'));
  assert.ok(lines.includes('Daily cap: R$ 270.08 (R$ 2,160.70 ÷ 8 days)'));
  assert.ok(lines.includes('Card without bill date left out of the count; actual allowance may be smaller'));
  assert.ok(lines.includes('Outside the account: future income'));
  assert.doesNotMatch(view.tooltip, /Safety margin: not defined/);
});

test('folga: cheque especial e dia do salário em inglês', () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const en = require('../web/dashboard-model.js').createForLocale(createLocaleContext('en'));
  const view = en.folgaView(folgaBase({ available: -500000, perDay: null }, {
    creditLimit: 1500000, paydayIncome: 400000, paydayOutflows: 12000, aportesOnPayday: 50000 }));
  const lines = folgaLines(view);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^How much is missing to pay what is due before the next payday/);
  assert.match(semNbsp(lines[1]), /Jun 19.*payday on Jun 20/);
  assert.equal(semNbsp(view.ctx), 'payday on Jun 20');
});

// ─── Tooltips em blocos (composição · resultado · notas) ────────────────────

/** @param {string} tip */
const tipBlocks = tip => semNbsp(tip).split('\n\n');

test('Envelope: pool e agendamentos na composição, cota no resultado e outros envelopes nas notas', () => {
  const tip = envelopeTip({
    mode: 'envelope', available: true, perDay: 30000, daysRemaining: 10,
    components: { poolBalance: 500000, pendingPoolSchedules: 200000, available: 300000 },
  }, '2026-10');
  const [composition, result, notes] = tipBlocks(tip).map(block => block.split('\n'));
  assert.deepEqual(composition, [
    'Período: até 31/10',
    'Saldo do pool Envelope R$ 5.000,00',
    '− Agendamentos do pool R$ 2.000,00',
  ]);
  assert.deepEqual(result, ['Disponível R$ 3.000,00',
    'Cota diária: R$ 300,00 (R$ 3.000,00 ÷ 10 dias)']);
  assert.deepEqual(notes, ['Saldos de outros envelopes não estão disponíveis']);
});

test('Envelope: zero é R$ 0,00 e indisponibilidade é nota, nunca zero', () => {
  const zero = envelopeTip({
    mode: 'envelope', available: true, perDay: 0, daysRemaining: 10,
    components: { poolBalance: 0, pendingPoolSchedules: 0, available: 0 },
  }, '2026-10');
  const blocks = tipBlocks(zero);
  assert.deepEqual(blocks[1].split('\n'), ['Disponível R$ 0,00', 'Cota diária: R$ 0,00 (R$ 0,00 ÷ 10 dias)']);
  const unavailable = envelopeTip({ mode: 'envelope', available: false, reason: 'snapshot_unavailable' }, '2026-10');
  const [composition, result, notes] = tipBlocks(unavailable).map(block => block.split('\n'));
  assert.deepEqual(composition, ['Período: até 31/10']);
  assert.deepEqual(result, ['Disponível: indisponível']);
  assert.deepEqual(notes, ['Cálculo indisponível: dados do orçamento indisponíveis']);
  assert.doesNotMatch(unavailable, /R\$ 0,00/);
});

test('mês futuro: entradas e saídas em linhas, líquido no resultado e gasto sem agendamento nas notas', () => {
  const tip = futureTip({ income: 500000, expense: 150000, net: 350000 }, '2026-11');
  const [composition, result, notes] = tipBlocks(tip).map(block => block.split('\n'));
  assert.equal(composition[0], 'Período: novembro de 2026');
  assert.deepEqual(composition.slice(1), ['Receita agendada +R$ 5.000,00', '− Despesa agendada R$ 1.500,00']);
  assert.deepEqual(result, ['Resultado dos agendamentos +R$ 3.500,00']);
  assert.deepEqual(notes, ['Receita agendada menos despesa agendada e lançamentos futuros deste mês',
    'Gasto sem agendamento não entra',
    'Aportes, transferências entre contas próprias e empréstimos não reduzem o resultado; só o que cruza o perímetro de caixa muda o caixa, com sinal conforme a direção — transferências internas se anulam']);
  const zero = futureTip({ income: 0, expense: 0, net: 0 }, '2026-11');
  assert.match(tipBlocks(zero)[0], /Receita agendada R\$ 0,00/);
  assert.match(tipBlocks(zero)[0], /− Despesa agendada R\$ 0,00/);
  assert.equal(tipBlocks(zero)[1], 'Resultado dos agendamentos R$ 0,00');
});

test('mês fechado sem resultado não ganha zero nem juízo positivo', () => {
  assert.equal(cashJudgment({ isCurrentMonth: false, dailyBudget: null, result: null }), null);
  assert.equal(cashJudgment({ isCurrentMonth: false, dailyBudget: null, result: 0 }), 'pos');
  assert.equal(cashJudgment({ isCurrentMonth: false, dailyBudget: null, result: -1 }), 'neg');
});

test('mês fechado: resultado, poupança e caixa no resumo; aporte não é despesa', () => {
  // Receita R$ 18.000, despesa R$ 10.000, aportes R$ 10.000 e folha R$ 1.500:
  // o resultado é R$ 8.000 (receita − despesa, sem aporte); a poupança soma os
  // aportes à folha; o que ficou em caixa é o resultado menos os aportes.
  const { buildAllocationSummary } = require('../actual/insights.js');
  const allocation = buildAllocationSummary({
    income: { received: 1800000, effective: 1800000 },
    fixos: { spent: 1000000 },
    guiltFree: { spent: 0 },
    other: { spent: 0 },
    investimento: { spent: 600000, netFlow: 600000 },
    reserva: { spent: 400000, netFlow: 400000 },
    // Formato real do relatório: `employer` é o total numérico e o detalhamento
    // vem em `employerParts` (o teste anterior usava um objeto que a produção
    // nunca devolve, e por isso não pegava a leitura errada).
    payroll: {
      employer: 150000,
      employerParts: { patrocinadora: 100000, fgts: 50000 },
    },
  }, { isCurrentMonth: false });

  assert.deepEqual(allocation.monthResult, {
    income: 1800000,
    expense: 1000000,
    result: 800000,
    payslipInResult: false,
    savings: 1150000,
    cash: -200000,
    aportes: 1000000,
    previdenciaExtraordinaria: 0,
    consignadoPrincipal: 0, consignadoSemComposicao: 0,
    payroll: { patrocinadora: 100000, fgts: 50000, total: 150000, extraordinaryInvestment: 0 },
    savingsRate: 59,
    savingsRateBase: 1950000,
  });
  const view = monthResultView(allocation.monthResult);
  assert.equal(view.label, 'Superávit do mês');
  assert.equal(monthResultView(allocation.monthResult, { partial: true }).label, 'Resultado até agora',
    'mês em andamento não anuncia superávit/déficit de um mês que ainda não fechou');
  assert.equal(semNbsp(view.value), '+R$ 8.000,00');
  assert.equal(monthResultLabel(-1), 'Déficit do mês');
});

test('tooltip do resultado explica sem número e diz quando o resultado está indisponível', () => {
  const plain = monthResultTip({ result: 800000 });
  assert.equal(plain, 'Receita menos despesa do mês, só com o que passou pelas contas. '
    + 'Transferências, aportes e empréstimos ficam fora.');
  assert.match(monthResultTip({ result: 1, payslipInResult: true }),
    /contando o que foi descontado do salário/);
  assert.match(monthResultTip(null), /Resultado indisponível para este mês/);
});

test('caixa desconta a amortização do consignado', () => {
  // Receita 1.000, encargos 20 e principal 80: Resultado 980, caixa 900.
  const { buildAllocationSummary } = require('../actual/insights.js');
  const summary = buildAllocationSummary({
    income: { received: 100000 },
    fixos: { spent: 2000 }, guiltFree: { spent: 0 }, other: { spent: 0 },
    payroll: { fixed: { consignado: 2000, consignadoPrincipal: 8000, total: 2000 } },
  }, { isCurrentMonth: false }).monthResult;
  assert.equal(summary.cash, 90000);
});

test('resgate e aporte no mesmo mês: valor e taxa da poupança na mesma base líquida', () => {
  // Receita R$ 10.000, resgate de R$ 1.000 dos investimentos, aporte de R$ 1.000
  // na reserva e R$ 200 de contrapartida. O valor não pode zerar o resgate (ia a
  // R$ 1.200) enquanto a taxa já o abatia (2%): a poupança líquida é
  // −1.000 + 1.000 + 200 = R$ 200 sobre receita-base + folha = R$ 10.200.
  const { buildAllocationSummary } = require('../actual/insights.js');
  const allocation = buildAllocationSummary({
    income: { received: 1000000, effective: 1000000 },
    fixos: { spent: 0 }, guiltFree: { spent: 0 }, other: { spent: 0 },
    investimento: { spent: -100000, netFlow: -100000 },
    reserva: { spent: 100000, netFlow: 100000 },
    payroll: { employer: 20000, employerParts: { patrocinadora: 20000, fgts: 0 } },
  }, { isCurrentMonth: false });

  const summary = allocation.monthResult;
  assert.equal(summary.result, 1000000, 'aporte e resgate ficam fora do resultado');
  assert.equal(summary.aportes, 0, 'o resgate abate o aporte na base líquida');
  assert.equal(summary.savings, 20000, 'poupança líquida + contrapartida');
  assert.equal(summary.savingsRate, 2, 'R$ 200 ÷ R$ 10.200');
  assert.equal(summary.savingsRateBase, 1020000, 'denominador declarado no tooltip');
  assert.equal(summary.cash, 1000000, 'Ficou em caixa = resultado − aportes líquidos');

});

test('poupança líquida negativa mantém o sinal e o caixa devolve o resgate', () => {
  const { buildAllocationSummary } = require('../actual/insights.js');
  const allocation = buildAllocationSummary({
    income: { received: 100000 }, fixos: { spent: 20000 },
    guiltFree: { spent: 0 }, other: { spent: 0 },
    reserva: { netFlow: -50000 },
  }, { isCurrentMonth: false });

  assert.equal(allocation.monthResult.savings, -50000);
  assert.equal(allocation.monthResult.cash, 130000);
});

test('mês fechado: o resultado é receita menos despesa em toda a classe de casos', () => {
  // Receita negativa (estorno líquido), abatimento que devolve caixa e resgate.
  const { buildAllocationSummary } = require('../actual/insights.js');
  const zeros = { fixos: { spent: 0 }, guiltFree: { spent: 0 }, other: { spent: 0 } };
  const cases = [
    { report: { ...zeros, income: { received: -10000 } }, result: -10000, label: 'Déficit do mês' },
    { report: { ...zeros, income: { received: 100000 }, fixos: { spent: -10000 } },
      result: 110000, label: 'Superávit do mês' },
    { report: { ...zeros, income: { received: 100000 }, fixos: { spent: 20000 },
      reserva: { netFlow: -50000 }, investimento: { netFlow: -30000 } },
    result: 80000, label: 'Superávit do mês' },
    { report: { ...zeros, income: { received: 0 } }, result: 0, label: 'Resultado do mês' },
  ];
  for (const item of cases) {
    const allocation = buildAllocationSummary(item.report, { isCurrentMonth: false });
    assert.equal(allocation.monthResult.result, item.result);
    assert.equal(allocation.result, item.result, 'resultado também no campo direto');
    assert.equal(monthResultView(allocation.monthResult).label, item.label);
  }
});

test('Mês à frente: o tooltip explica sem a conta e diz quando falta dado', () => {
  const base = 'Compara o dinheiro que havia no começo do mês com o que o mês custa. Entram as despesas '
    + 'já feitas e agendadas; ficam de fora a receita do mês e o gasto não agendado.';
  assert.equal(oneMonthAheadTip({ hasData: true, achieved: false, shortfall: 1 }), base);
  assert.equal(oneMonthAheadTip({ hasData: false }),
    base + '\nsem despesa realizada nem agendada neste mês');
  assert.equal(oneMonthAheadTip(null), base + '\nSem dados de cobertura para este mês');
});

test('Reserva: o tooltip diz a janela da despesa média', () => {
  const reserve = { currentBalance: 523000, avgSpending: 523000, averageMonths: 3, targetMonths: 6,
    targetAmount: 3138000, currentMonths: 1, gapMonths: 5, gapAmount: 2615000 };
  assert.match(semNbsp(reserveView(reserve).tooltip), /\ndespesa média · 3 meses$/);
});

test('Reserva: o tooltip explica e só cita o resgatável quando parte está bloqueada', () => {
  const reserve = {
    currentBalance: 523000, avgSpending: 523000, targetMonths: 6, targetAmount: 3138000,
    currentMonths: 1, gapMonths: 5, gapAmount: 2615000,
    liquidity: { state: 'confirmed', availableToday: 500000, locked: 23000, lockedUntil: '2026-12-31',
      unknown: 0, reason: null },
  };
  const sentence = 'Dinheiro guardado para imprevistos, comparado com a despesa média mensal.';
  const view = reserveView(reserve);
  assert.equal(view.value, '1,0 mês de 6 meses');
  assert.equal(semNbsp(view.tooltip), sentence + '\n\nPelas posições do banco, que podem diferir '
    + 'do saldo pelo rendimento do dia: resgatável hoje R$ 5.000,00 · bloqueado R$ 230,00 até 31/12.');
  // Mesmo dinheiro (tudo resgatável, diferença de rendimento): um valor só.
  const sameMoney = { ...reserve, liquidity: { state: 'confirmed', availableToday: 523002,
    locked: 0, unknown: 0, reason: null } };
  assert.equal(reserveView(sameMoney).tooltip, sentence);
  const stale = { ...reserve,
    liquidity: { state: 'unknown', reason: 'stale', availableToday: null, locked: null, unknown: null } };
  assert.equal(reserveView(stale).tooltip, sentence);
  assert.match(reserveLiquidityText(stale), /liquidez não confirmada: posições desatualizadas/);
  assert.equal(reserveLiquidityText({ ...reserve, liquidity: { reason: 'no-account' } }), '');
  const missing = sentence + '\nFalta dado para calcular a reserva agora.';
  assert.deepEqual(reserveView(null), { value: '—', tooltip: missing });
  assert.equal(reserveView({ ...reserve, currentBalance: null }).tooltip, missing);
  assert.equal(reserveView({ ...reserve, currentBalance: null }).value, '—', 'null não vira zero');
});

test('Agenda: recorte, entradas e saídas na composição, líquido no resultado, atrasados e expansor nas notas', () => {
  const tip = agendaTotalsTip({ net: -8500, count: 4, inflow: 3000, outflow: -11500, until: '2026-10-23' },
    { restCount: 1 });
  const [composition, result, notes] = tipBlocks(tip).map(block => block.split('\n'));
  assert.deepEqual(composition, [
    'Recorte: 4 lançamentos listados',
    'A receber +R$ 30,00',
    'A pagar −R$ 115,00',
  ]);
  assert.deepEqual(result, ['Saldo dos agendamentos até 23/10 −R$ 85,00']);
  assert.deepEqual(notes, [
    'A receber menos a pagar, incluindo transferências e aportes',
    'Atrasados entram; pagos de hoje não',
    'inclui 1 item de “mostrar os outros”',
  ]);
  const zero = agendaTotalsTip({ net: 0, count: 1, inflow: 0, outflow: 0, until: null });
  assert.equal(tipBlocks(zero)[0].split('\n')[1], 'A receber R$ 0,00');
  assert.equal(tipBlocks(zero)[0].split('\n')[2], 'A pagar R$ 0,00');
  assert.equal(tipBlocks(zero)[1], 'Saldo dos agendamentos R$ 0,00');
  const future = agendaTotalsTip({ net: 100, count: 1, inflow: 100, outflow: 0, until: '2026-11-10' },
    { future: true });
  assert.doesNotMatch(future, /atrasad|pagos de hoje/i,
    'mês futuro não cita atrasado nem pago hoje');
  assert.doesNotMatch(future, /Atrasados entram/);
});

test('Até o salário: período, contagem e parcelas na composição; corte nas notas', () => {
  const view = {
    net: -38500, count: 4, inflow: 3000, outflow: -41500, date: '2026-10-20',
    shown: { net: 1500, count: 4 }, hidden: { net: -40000, count: 1, until: '2026-10-19' },
  };
  const [composition, result, notes] = tipBlocks(agendaSalaryTip(view)).map(block => block.split('\n'));
  assert.deepEqual(composition, [
    'Período: até o salário em 20/10',
    'Lançamentos antes do salário: 4',
    'A receber +R$ 30,00',
    'A pagar −R$ 415,00',
  ]);
  assert.deepEqual(result, ['Folga até o salário −R$ 385,00']);
  assert.deepEqual(notes, [
    'O que vence no dia do salário fica fora',
    'Inclui atrasados, hoje ainda não pagos e próximos',
    'Inclui 1 agendamento de “mostrar os outros”',
  ]);
  const none = agendaSalaryTip({ net: 0, count: 0, inflow: 0, outflow: 0, date: '2026-10-20',
    shown: { net: 0, count: 0 }, hidden: { net: 0, count: 0, until: null } });
  assert.equal(tipBlocks(none)[1], 'Nada vence antes do salário');
  assert.equal(agendaSalaryTip(null), '');
});

// ─── Manchete enquadrada no mês quando o salário cai depois dele ─────────────

/** 27/10/2026, salário efetivo em 25/11: horizonte inteiro no mês seguinte. */
const folgaVirada = (over = {}) => folgaBase({ asOf: '2026-10-27', until: '2026-11-25', horizonEnd: '2026-11-24',
  daysRemaining: 29, available: 290000, perDay: 10000, ...over });

test('folga: salário dentro do mês mantém a manchete como era', () => {
  const { folgaView } = require('../web/dashboard-model');
  const view = folgaView(folgaBase({ asOf: '2026-06-12' }));
  assert.equal(view.ctx, 'até o salário · 20/06');
  assert.equal(semNbsp(view.value), 'R$ 270,08');
  assert.doesNotMatch(view.tooltip, /Parte do mês|Reservado/);
});

test('folga: salário no mês seguinte mostra a parte do mês no contexto e o salário no tooltip', () => {
  const { folgaView } = require('../web/dashboard-model');
  const view = folgaView(folgaVirada());
  assert.equal(semNbsp(view.value), 'R$ 100,00', 'perDay inalterado');
  assert.equal(view.unit, '/dia');
  assert.equal(semNbsp(view.ctx), 'R$ 500,00 até 31/10', 'perDay × 5 dias (27 a 31, inclusive)');
  assert.doesNotMatch(view.ctx, /25\/11/, 'a data do salário sai do contexto');
  const result = folgaLines(view);
  assert.ok(result.includes('Teto diário: R$ 100,00 (R$ 2.900,00 ÷ 29 dias)'), result.join('|'));
  assert.ok(result.includes('Parte do mês: R$ 500,00 até 31/10'), result.join('|'));
  assert.ok(result.includes('Reservado até o salário: R$ 2.400,00'), result.join('|'));
});

test('folga: parte do mês e reservado em inglês', () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const { folgaView } = require('../web/dashboard-model');
  const ultimoDia = folgaView(folgaVirada({ asOf: '2026-10-31', daysRemaining: 25 }));
  assert.match(semNbsp(ultimoDia.tooltip), /Parte do mês: R\$ 100,00 até 31\/10/);
  const en = require('../web/dashboard-model.js').createForLocale(createLocaleContext('en'));
  const view = en.folgaView(folgaVirada());
  assert.equal(semNbsp(view.ctx), 'R$ 500.00 through 10/31'.replace('10/31', 'Oct 31'));
  assert.match(semNbsp(view.tooltip), /Month share: R\$ 500\.00 through Oct 31/);
  assert.match(semNbsp(view.tooltip), /Held back until payday: R\$ 2,400\.00/);
});

test('folga: zero e negativa com salário no mês seguinte seguem como hoje', () => {
  const { folgaView } = require('../web/dashboard-model');
  const neg = folgaView(folgaVirada({ available: -5000, perDay: null }));
  assert.equal(neg.label, 'falta até o salário');
  assert.equal(semNbsp(neg.ctx), 'salário em 25/11');
  assert.doesNotMatch(neg.tooltip, /cheque especial/);
  assert.doesNotMatch(neg.tooltip, /Parte do mês/);
  const zero = folgaView(folgaVirada({ available: 0, perDay: null }));
  assert.equal(zero.label, 'sem folga até o salário');
  assert.doesNotMatch(zero.tooltip, /Parte do mês/);
});

test('folga: sem salário a manchete não ganha parte do mês', () => {
  const { folgaView } = require('../web/dashboard-model');
  const view = folgaView(folgaVirada({ untilSalary: false }));
  assert.doesNotMatch(view.tooltip, /Parte do mês/);
  assert.match(view.ctx, /^até 25\/11/);
});

test('juízo da borda: mês corrente segue a manchete de caixa; mês fechado, o resultado', () => {
  const { cashJudgment } = require('../web/dashboard-model');
  const tracking = available => ({ mode: 'tracking', available });
  assert.equal(cashJudgment({ isCurrentMonth: true, dailyBudget: tracking(100), result: -500 }), 'pos');
  assert.equal(cashJudgment({ isCurrentMonth: true, dailyBudget: tracking(0), result: 500 }), null);
  assert.equal(cashJudgment({ isCurrentMonth: true, dailyBudget: tracking(-1), result: 500 }), 'neg');
  const envelope = available => ({ mode: 'envelope', available: true, components: { available } });
  assert.equal(cashJudgment({ isCurrentMonth: true, dailyBudget: envelope(100), result: -500 }), 'pos');
  assert.equal(cashJudgment({ isCurrentMonth: true, dailyBudget: envelope(0), result: -500 }), null);
  assert.equal(cashJudgment({ isCurrentMonth: true, dailyBudget: envelope(-100), result: 500 }), 'neg');
  assert.equal(cashJudgment({ isCurrentMonth: false, dailyBudget: tracking(100), result: -500 }), 'neg');
  assert.equal(cashJudgment({ isCurrentMonth: false, dailyBudget: null, result: 0 }), 'pos');
  assert.equal(cashJudgment({ isCurrentMonth: true, dailyBudget: null, result: -1 }), 'neg', 'sem manchete de caixa, resultado');
});


test('mês futuro: empréstimo e aporte ficam visíveis nas transferências, fora do resultado', () => {
  const scheduled = { income: 900000, expense: 100000, technical: -500000, net: 800000 };
  const { items } = futureBalanceItems(scheduled, undefined);
  assert.deepEqual(items.map(item => [item.key, item.label, semNbsp(item.value)]),
    [['transfers', 'transferências', '−R$ 5.000,00']]);
  assert.doesNotMatch(futureTip(scheduled, '2026-11'), /R\$/);

  const [composition, result] = tipBlocks(
    futureTip({ ...scheduled, technical: 0 }, '2026-11'));
  assert.match(composition, /Receita agendada \+R\$ 9.000,00/);
  assert.match(composition, /Despesa agendada R\$ 1.000,00/);
  assert.match(result, /Resultado dos agendamentos \+R\$ 8.000,00/);
});

test('regra de sinal: resultado negativo sai com "−" e a Reserva sem dia de cobertura vira texto legível', () => {
  const { monthResultView, reserveCoverage } = require('../web/dashboard-model');
  const neg = monthResultView({ result: -1352471 }, { partial: true });
  assert.equal(semNbsp(neg.amount), '−R$ 13.524,71');
  assert.equal(neg.tone, 'neg');
  assert.equal(semNbsp(monthResultView({ result: 500 }).amount), 'R$ 5,00');
  assert.equal(reserveCoverage({ currentMonths: 0, targetMonths: 1 }, '0,0', '1').long, 'cobre menos de 1 dia');
  assert.equal(reserveCoverage({ currentMonths: 0.02, targetMonths: 1 }, '0,0', '1').short, '< 1 dia');
  assert.equal(reserveCoverage({ currentMonths: 2.6, targetMonths: 6 }, '2,6', '6').long, 'cobre 2,6 de 6 meses');
  assert.equal(reserveCoverage({ currentMonths: 6, targetMonths: 6 }, '6,0', '6').long, 'alvo de 6 meses atingido');
});

test('últimas transações: todas as de hoje e complemento de dias anteriores até 5', () => {
  const day = (date, count, prefix = date) => Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, date }));
  const ids = rows => rows.map(row => row.id);
  const today = '2026-07-11';
  const older = [...day('2026-07-02', 3), ...day('2026-07-09', 2), ...day('2026-07-10', 1)];

  assert.deepEqual(ids(recentTransactions(older, '2026-07', today)),
    ['2026-07-10-0', '2026-07-09-0', '2026-07-09-1', '2026-07-02-0', '2026-07-02-1']);
  assert.deepEqual(ids(recentTransactions([...day(today, 2), ...older], '2026-07', today)),
    ['2026-07-11-0', '2026-07-11-1', '2026-07-10-0', '2026-07-09-0', '2026-07-09-1']);
  assert.equal(recentTransactions([...day(today, 5), ...older], '2026-07', today).length, 5);
  const eight = recentTransactions([...older, ...day(today, 8)], '2026-07', today);
  assert.deepEqual(ids(eight), day(today, 8).map(row => row.id));
  assert.deepEqual(recentTransactions([], '2026-07', today), []);
});

test('últimas transações: poucas no mês, futuras e outros meses ficam fora', () => {
  const today = '2026-07-11';
  const rows = [
    { id: 'future', date: '2026-07-12' }, { id: 'june', date: '2026-06-30' },
    { id: 'a', date: '2026-07-01' }, { id: 'b', date: '2026-07-01' }, { id: 'sem-data' },
  ];
  assert.deepEqual(recentTransactions(rows, '2026-07', today).map(row => row.id), ['a', 'b']);
});

test('até o salário: salário no sábado corta no dia útil efetivo, como a folga', () => {
  // 08/08/2026 é sábado: o crédito cai na segunda 10/08; o débito de domingo entra.
  const r = agendaUntilSalary(
    [], [],
    [{ id: 'domingo', amount: -3000, date: '2026-08-09' }, { id: 'sal', amount: 900000, date: '2026-08-08' }],
    { id: 'sal', date: '2026-08-08', payday: '2026-08-10' },
    at('2026-08-03'),
  );
  assert.equal(r.count, 1);
  assert.equal(r.net, -3000);
  assert.equal(r.date, '2026-08-08', 'a data exibida segue a da agenda');
});

test('pendências: produto sem atualizar e autorização da aplicação, com texto próprio', () => {
  const { pendenciasView } = require('../web/dashboard-model');
  const item = (id, extra) => ({ source: 'consentimento', id, name: 'Banco', ...extra });
  const view = pendenciasView({ unchecked: [], items: [
    item('a', { state: 'products-stale', products: ['creditCards', 'loans'], date: '2026-12-01' }),
    item('b', { state: 'authorization-expiring', date: '2026-12-20' }),
    item('c', { state: 'authorization-expired', date: '2026-11-20' }),
  ] }, { consentLabels: { 'authorization-expiring': 'Autorização a vencer', 'authorization-expired': 'Autorização expirada' } });
  assert.deepEqual(view.rows.map(row => [row.id, row.detail, row.tone]), [
    ['a', 'Cartões, Dívidas: sem atualizar desde 01/12', 'warn'],
    ['b', 'Autorização a vencer em 20/12', 'warn'],
    ['c', 'Autorização expirada', 'bad'],
  ]);
  assert.match(view.rows[1].tooltip, /listas vazias/);
});

test('folga: receitas previstas viram linha de contexto com tooltip por receita; a manchete não muda', () => {
  const { folgaView } = require('../web/dashboard-model');
  const items = [{ date: '2026-06-12', name: '13º', amount: 100000 },
    { date: '2026-06-15', name: 'Reembolso', amount: 12000 }];
  const sem = folgaView(folgaBase());
  const com = folgaView(folgaBase({}, { forecastIncomeTotal: 112000, forecastIncomeItems: items }));
  assert.deepEqual([com.value, com.label, com.ctx], [sem.value, sem.label, sem.ctx], 'manchete igual');
  assert.equal(com.forecastIncome.label, 'a receber até o salário:');
  assert.equal(semNbsp(com.forecastIncome.value), 'R$ 1.120,00');
  const tip = semNbsp(com.forecastIncome.tooltip);
  assert.ok(tip.includes('12/06 · 13º: R$ 1.000,00'), tip);
  assert.ok(tip.includes('15/06 · Reembolso: R$ 120,00'), tip);
  assert.match(tip, /ainda não caíram na conta. Só entram na folga quando chegarem/);
  assert.doesNotMatch(tip, /1\.120,00/, 'o total já está visível');
  assert.equal(sem.forecastIncome, null, 'sem receita a linha não aparece');
  assert.equal(folgaView(folgaBase({}, { forecastIncomeTotal: 0, forecastIncomeItems: [] })).forecastIncome, null);
});

test('folga: as notas de aporte em folha, realizado ou previsto, saem do tooltip', () => {
  const { folgaView } = require('../web/dashboard-model');
  for (const components of [{ aportesPayroll: 30000, aportesPayrollForecast: 30000 },
    { aportesPayroll: 30000, aportesPayrollForecast: 0 }]) {
    assert.doesNotMatch(folgaView(folgaBase({}, components)).tooltip, /folha|projetado/i);
  }
});

test('pendência do secret da Pluggy: aviso, vencido e recusa da /auth, cada um com a ação', () => {
  const { pendenciasView } = require('../web/dashboard-model');
  const row = item => pendenciasView({ unchecked: [], items: [{ source: 'pluggy-secret', id: 'pluggy-secret', ...item }] }).rows[0];
  const aviso = row({ state: 'expiring', days: 9, date: '2027-03-01', presumed: true });
  assert.equal(aviso.text, 'Secret da Pluggy');
  assert.equal(aviso.detail, 'Vence em 9 dias, 01/03/2027 (presumido)');
  assert.equal(aviso.tone, 'warn');
  assert.equal(aviso.href, '/configuracao');
  assert.equal(row({ state: 'expiring', days: 0, date: '2027-03-01', presumed: false }).detail, 'Vence hoje, 01/03/2027');
  assert.equal(row({ state: 'expired', days: -3, date: '2027-03-01', presumed: false }).tone, 'bad');
  assert.match(row({ state: 'pluggy-client-disabled', days: 9, date: '2027-03-01' }).detail, /Aplicação desativada/);
  assert.match(row({ state: 'pluggy-keys-unauthorized', days: 9, date: '2027-03-01' }).tooltip, /novo secret/);
});

test('pendências: compra no débito mostra conta, data, valor e link para o mês da compra', () => {
  const { pendenciasView } = require('../web/dashboard-model');
  const view = pendenciasView({ unchecked: [], items: [{
    source: 'debito-sem-captura', id: 'debito:tx', accountId: 'cc',
    name: 'Banco Exemplo', date: '2026-11-24', amount: -1250,
  }] });
  assert.equal(view?.rows[0]?.text, 'Banco Exemplo · compra no débito sem favorecido');
  assert.match(view.rows[0].detail, /^24\/11(?:\/2026)?$/);
  assert.equal(view.rows[0].amount, -1250);
  assert.equal(view.rows[0].href, '/transacoes?mes=2026-11');
  assert.match(pendenciasView({ items: [], unchecked: ['debito-sem-captura'] }).unchecked,
    /compras no débito sem captura/);
});

const falta = components => semNbsp(folgaView({ available: -300000, perDay: null, untilSalary: true,
  until: '2026-11-25', horizonEnd: '2026-11-24', daysRemaining: 15,
  components: { bankBalance: 100000, commitments: 50000, bills: 0, essentials: 50000,
    creditLimit: 100000, aportes: 0, margin: null, ...components } }).tooltip);

for (const [nome, components, frase] of /** @type {const} */ ([
  ['só aporte', { aportes: 100000 }, 'A falta inclui os aportes reservados, que não são contas a vencer.'],
  ['só margem', { margin: 200000 }, 'A falta inclui a margem de segurança, que não é conta a vencer.'],
  ['aporte e margem', { aportes: 100000, margin: 200000 },
    'A falta inclui os aportes reservados e a margem de segurança, que não são contas a vencer.'],
])) {
  test(`falta com ${nome}: o tooltip diz o que entra, sem repetir o valor`, () => {
    const tip = falta(components);
    assert.ok(tip.split('\n').includes(frase), tip);
    assert.match(tip, /A falta passa o limite do cheque especial em R\$ 2\.000,00\./);
    assert.doesNotMatch(tip, /ainda faltariam/);
  });
}

test('falta sem aporte nem margem: nada sobre eles; a frase do cheque especial é a de sempre', () => {
  for (const margin of [null, 0]) {
    const tip = falta({ margin });
    assert.doesNotMatch(tip, /A falta inclui|margem de segurança|aportes/);
    assert.match(tip, /Mesmo usando todo o cheque especial, ainda faltariam R\$ 2\.000,00\./);
  }
});

test('rótulo curto do mês em andamento com holerite não anuncia superávit nem déficit', () => {
  for (const result of [100, -100]) {
    const view = monthResultView({ result, payslipInResult: true }, { partial: true });
    assert.equal(view.shortLabel, 'Resultado com o holerite');
    assert.equal(view.label, 'Resultado com o holerite até agora');
  }
  assert.equal(monthResultView({ result: -100, payslipInResult: true }).shortLabel,
    'Déficit com o holerite');
});

test('aviso de crédito: a primeira frase vale para rotativo ou sinal de fatura sozinhos', () => {
  const view = creditAttentionView({ creditSignals: { billInstallmentInterest: true } });
  assert.equal(view.tooltip.split('\n')[0],
    'Há cheque especial, cartão ou fatura pedindo atenção.');
});
