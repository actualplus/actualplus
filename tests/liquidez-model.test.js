'use strict';
// Saldo bancário dos próximos dias e quando o crédito acaba: as regras únicas do
// cabeçalho e dos 60 dias da Projeção, da linha da Segurança e do card
// Agendamentos no Dashboard (web/liquidez-model.js).
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { creditEnd } = require('../web/liquidez-model.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

/** Soma das contas bancárias de um cenário de uma conta só.
 * @param {number} balance @param {number} limite @param {any[]} events @param {any[]} [cardBills] */
const bankOf = (balance, limite, events, cardBills = []) => require('../web/liquidez-model.js').accountCash({
  asOf: '2026-10-08', end: '2026-12-07',
  accounts: [{ id: 'a', name: 'Conta', tipo: 'caixa', balance, limite },
    { id: 'c', name: 'Cartão', tipo: 'cartao', balance: 0, limite: null }],
  events: events.map(event => ({ account: 'a', ...event })), cardBills,
}).bank;

test('crédito acaba: no mesmo dia a despesa vem antes da receita (pior momento do dia)', () => {
  // Saldo 0, limite 500. Receita primeiro manteria o saldo em +500; despesa
  // primeiro leva a −1.000 antes do salário entrar.
  const events = [{ date: '2026-10-10', amount: 2000 }, { date: '2026-10-10', amount: -1000 }];
  assert.deepEqual(creditEnd(bankOf(0, 500, events)), { date: '2026-10-10', exhausted: false, disponivel: 500,
    creditoEsgotadoHoje: false, creditoEsgotaNaJanela: true, primeiraDataEsgotamento: '2026-10-10',
    limiteConsiderado: 500, motivo: null, cobertura: 'completa' });
  assert.equal(events[0].amount, 2000, 'o array de quem chama não é reordenado');
});

test('crédito acaba: evento fora do cenário não entra; sem cruzamento não há data', () => {
  const off = [{ date: '2026-10-10', amount: -1000, off: true }, { date: '2026-10-11', amount: -400 }];
  assert.deepEqual(creditEnd(bankOf(0, 500, off)), { date: null, exhausted: false, disponivel: 500,
    creditoEsgotadoHoje: false, creditoEsgotaNaJanela: false, primeiraDataEsgotamento: null,
    limiteConsiderado: 500, motivo: null, cobertura: 'completa' });
  const quiet = [{ date: '2026-10-10', amount: -300 }, { date: '2026-10-20', amount: 1000 }];
  assert.equal(creditEnd(bankOf(0, 500, quiet)).date, null);
});

test('crédito acaba: saldo já negativo ainda tem a folga do limite', () => {
  // Saldo −2.000 e limite 5.000 ⇒ folga 3.000.
  const events = [{ date: '2026-10-09', amount: -1000 }, { date: '2026-10-12', amount: -2500 }];
  assert.deepEqual(creditEnd(bankOf(-2000, 5000, events)), { date: '2026-10-12', exhausted: false, disponivel: 3000,
    creditoEsgotadoHoje: false, creditoEsgotaNaJanela: true, primeiraDataEsgotamento: '2026-10-12',
    limiteConsiderado: 5000, motivo: null, cobertura: 'completa' });
  assert.deepEqual(creditEnd(bankOf(-2000, 12000, events)),
    { date: null, exhausted: false, disponivel: 10000,
      creditoEsgotadoHoje: false, creditoEsgotaNaJanela: false, primeiraDataEsgotamento: null,
      limiteConsiderado: 12000, motivo: null, cobertura: 'completa' }, 'folga que cobre a janela');
});

test('crédito acaba: a fatura do cartão é saída de banco; a compra no cartão não é', () => {
  const purchase = [{ date: '2026-10-09', amount: -900, account: 'c' }];
  assert.equal(creditEnd(bankOf(100, 500, purchase)).date, null, 'a compra fica no cartão');
  const bill = [{ cardId: 'c', name: 'Cartão', date: '2026-10-20', amount: 900, estimated: false, cycle: 'closed' }];
  assert.deepEqual(creditEnd(bankOf(100, 500, purchase, bill)), { date: '2026-10-20', exhausted: false, disponivel: 600,
    creditoEsgotadoHoje: false, creditoEsgotaNaJanela: true, primeiraDataEsgotamento: '2026-10-20',
    limiteConsiderado: 500, motivo: null, cobertura: 'completa' });
  // Receita atrasada não é presumida recebida: não empurra a data.
  const late = [{ date: '2026-10-08', amount: 5000, overdue: true }];
  assert.equal(creditEnd(bankOf(100, 500, late, bill)).date, '2026-10-20');
});

test('crédito acaba: sem folga hoje é esgotado, sem data; sem leitura é null', () => {
  const events = [{ date: '2026-10-09', amount: -1 }];
  assert.deepEqual(creditEnd(bankOf(-2000, 2000, events)), { date: null, exhausted: true, disponivel: 0,
    creditoEsgotadoHoje: true, creditoEsgotaNaJanela: false, primeiraDataEsgotamento: null,
    limiteConsiderado: 2000, motivo: null, cobertura: 'completa' });
  assert.deepEqual(creditEnd(bankOf(-2500, 2000, events)), { date: null, exhausted: true, disponivel: 0,
    creditoEsgotadoHoje: true, creditoEsgotaNaJanela: false, primeiraDataEsgotamento: null,
    limiteConsiderado: 2000, motivo: null, cobertura: 'completa' });
  assert.equal(creditEnd(null), null);
  assert.equal(creditEnd({ opening: 0, limite: 0, own: null }), null);
});

test('crédito acaba: saldo exatamente no limite é esgotado hoje e na janela', () => {
  const hoje = creditEnd(bankOf(-500, 500, []));
  assert.equal(hoje.exhausted, true);
  assert.equal(hoje.creditoEsgotadoHoje, true);
  assert.equal(hoje.creditoEsgotaNaJanela, false, 'já esgotado hoje não tem data futura');
  assert.equal(hoje.primeiraDataEsgotamento, null);
  assert.equal(hoje.disponivel, 0);
  assert.equal(hoje.limiteConsiderado, 500);

  const futuro = creditEnd(bankOf(0, 500, [{ date: '2026-10-10', amount: -500 }]));
  assert.equal(futuro.exhausted, false);
  assert.equal(futuro.date, '2026-10-10', 'a fronteira da janela também é <= (não <)');
  assert.equal(futuro.creditoEsgotaNaJanela, true);
  assert.equal(futuro.primeiraDataEsgotamento, '2026-10-10');
});

test('crédito acaba: a primeira violação é a data, mesmo que o saldo se recupere depois', () => {
  const events = [{ date: '2026-10-10', amount: -600 }, { date: '2026-10-15', amount: 2000 }];
  const fim = creditEnd(bankOf(0, 500, events));
  assert.equal(fim.date, '2026-10-10');
  assert.equal(fim.primeiraDataEsgotamento, '2026-10-10');
  assert.equal(fim.creditoEsgotaNaJanela, true);
});

test('crédito acaba: limite desconhecido sai null com motivo, nunca zero nem falso', () => {
  const bank = require('../web/liquidez-model.js').accountCash({
    asOf: '2026-10-08', end: '2026-12-07',
    accounts: [{ id: 'a', name: 'Conta', tipo: 'caixa', balance: 100, limite: null }],
    events: [],
  }).bank;
  assert.equal(bank.limiteConhecido, false);
  assert.deepEqual(creditEnd(bank), {
    date: null, exhausted: false, disponivel: null,
    creditoEsgotadoHoje: null, creditoEsgotaNaJanela: null, primeiraDataEsgotamento: null,
    limiteConsiderado: null, motivo: 'limite do cheque especial não informado', cobertura: 'indisponivel',
  });
});

const { trajectory, firstBelow, accountCash, cashOutlook, estimatedBillText } = require('../web/liquidez-model.js');

test('trajetória distingue primeiro dia negativo, menor saldo da janela e saldo já negativo', () => {
  const rows = [{ date: '2026-10-13', amount: -120000 }, { date: '2026-10-14', amount: -30000 },
    { date: '2026-10-15', amount: 300000 }];
  const result = trajectory(rows, 100000);
  assert.equal(result.firstDeficit.date, '2026-10-13');
  assert.equal(result.firstDeficit.balance, -20000);
  assert.equal(result.minimum, -50000);
  assert.equal(result.minimumEvent.date, '2026-10-14');
  assert.equal(result.closing, 250000);
  // Quem já começa negativo não tem evento futuro a culpar.
  assert.equal(trajectory(rows, -100).negativeNow, true);
  assert.equal(trajectory(rows, -100).firstDeficit, null);
  assert.equal(trajectory([], null), null);
  assert.equal(trajectory([{ date: '2026-10-13', amount: NaN }], 0), null);
  assert.equal(trajectory([], 0).minimum, 0);
});

test('trajetória: no mesmo dia a despesa vem antes do salário', () => {
  const rows = [{ date: '2026-10-25', amount: 300000 }, { date: '2026-10-25', amount: -120000 }];
  const result = trajectory(rows, 100000);
  assert.equal(result.firstDeficit.date, '2026-10-25');
  assert.equal(result.minimum, -20000);
  assert.equal(result.closing, 280000);
});

test('trajetória: linha fora do cenário e receita atrasada ficam na lista sem mexer no saldo', () => {
  const rows = [{ date: '2026-10-13', amount: -5000, off: true }, { date: '2026-10-13', amount: 9000, late: true },
    { date: '2026-10-14', amount: -1000 }];
  const result = trajectory(rows, 2000);
  assert.deepEqual(result.points.map(point => point.cumulative), [2000, 2000, 1000]);
  assert.equal(result.closing, 1000);
  assert.equal(firstBelow(result, 1500).date, '2026-10-14');
  assert.equal(firstBelow(result, 0), null);
});

const WINDOW = { asOf: '2026-10-12', end: '2026-12-11' };
const bankA = { id: 'a', name: 'Conta A', tipo: 'caixa', balance: 80000, limite: 50000 };
const bankB = { id: 'b', name: 'Conta B', tipo: 'caixa', balance: 200000, limite: null };
const card = { id: 'card', name: 'Cartão', tipo: 'cartao', balance: -30000, limite: null };

test('saldo por conta mostra a falta que a soma esconde, e a transferência agendada resolve', () => {
  const expense = { id: 'e', date: '2026-10-14', amount: -100000, account: 'a' };
  const input = { ...WINDOW, accounts: [bankA, bankB], events: [expense] };
  let view = accountCash(input);
  assert.equal(view.accounts[0].own.firstDeficit.date, '2026-10-14');
  assert.equal(view.accounts[0].own.minimum, -20000);
  assert.equal(view.bank.opening, 280000);
  assert.equal(view.bank.own.minimum, 180000);
  assert.equal(view.bank.limite, 50000);
  assert.equal(view.partial, false);

  // Agendamento só tem a perna de origem: a de destino nasce no modelo, e a
  // soma não vê a transferência entre as duas contas.
  const transfer = { id: 't', date: '2026-10-13', amount: -20000, account: 'b', transferAccount: 'a' };
  view = accountCash({ ...input, events: [expense, transfer] });
  assert.equal(view.accounts[0].own.minimum, 0);
  assert.equal(view.accounts[0].own.firstDeficit, null);
  assert.equal(view.accounts[1].own.closing, 180000);
  assert.equal(view.bank.own.closing, 180000);
  assert.equal(view.bank.own.points.length, 1);
  assert.equal(input.events.length, 1);
});

test('transferência lançada com as duas pernas não ganha uma terceira', () => {
  const view = accountCash({ ...WINDOW,
    accounts: [{ ...bankA, balance: 10000 }, { ...bankB, balance: 0 }],
    events: [{ id: 'x', peerId: 'y', date: '2026-10-13', amount: -5000, account: 'a', transferAccount: 'b' },
      { id: 'y', peerId: 'x', date: '2026-10-13', amount: 5000, account: 'b', transferAccount: 'a' }] });
  assert.deepEqual(view.accounts.map(row => row.own.closing), [5000, 5000]);
  assert.equal(view.bank.own.closing, 10000);
});

test('compra fica no cartão; fatura sem pagamento agendado é necessidade sem conta pagadora', () => {
  const purchase = { id: 'p', date: '2026-10-13', amount: -30000, account: 'card' };
  const bill = { cardId: 'card', name: 'Cartão', date: '2026-10-20', amount: 30000, estimated: false, cycle: 'closed' };
  const view = accountCash({ ...WINDOW, accounts: [{ ...bankA, balance: 100000 }, card],
    events: [purchase], cardBills: [bill] });
  // Nenhuma conta leva a fatura: o app não escolhe o pagador.
  assert.equal(view.accounts[0].own.closing, 100000);
  assert.equal(view.partial, true);
  assert.deepEqual(view.unassigned.map(row => [row.kind, row.date, row.amount, row.cardId]),
    [['card-bill', '2026-10-20', -30000, 'card']]);
  // A soma leva, uma vez: a compra não é segunda despesa.
  assert.equal(view.bank.own.closing, 70000);
  assert.equal(view.bank.own.points.length, 1);
});

test('pagamento agendado substitui a fatura, nunca soma; o que falta continua sem pagador', () => {
  const bill = { cardId: 'card', name: 'Cartão', date: '2026-10-20', amount: 30000, estimated: false, cycle: 'closed' };
  const base = { ...WINDOW, accounts: [{ ...bankA, balance: 100000 }, card], cardBills: [bill] };
  const full = accountCash({ ...base,
    events: [{ id: 'pay', date: '2026-10-20', amount: -30000, account: 'a', transferAccount: 'card' }] });
  assert.equal(full.accounts[0].own.closing, 70000);
  assert.equal(full.bank.own.closing, 70000);
  assert.deepEqual(full.unassigned, []);
  assert.equal(full.partial, false);

  const partial = accountCash({ ...base,
    events: [{ id: 'pay', date: '2026-10-19', amount: -10000, account: 'a', transferAccount: 'card' }] });
  assert.equal(partial.unassigned[0].amount, -20000);
  assert.equal(partial.bank.own.closing, 70000);

  // Pagamento depois do prazo não quita esta fatura; fora do cenário, também não.
  const late = accountCash({ ...base,
    events: [{ id: 'pay', date: '2026-10-21', amount: -30000, account: 'a', transferAccount: 'card' }] });
  assert.equal(late.unassigned[0].amount, -30000);
  const off = accountCash({ ...base,
    events: [{ id: 'pay', date: '2026-10-20', amount: -30000, account: 'a', transferAccount: 'card', off: true }] });
  assert.equal(off.unassigned[0].amount, -30000);
});

// O selo `estimada` mostra a conta do valor. O texto sai daqui para a Projeção.
const OPEN_DETAIL = { state: 'open', start: '2026-10-30', end: '2026-11-29', posted: { count: 0, amount: 0 },
  future: { count: 4, amount: 120050 }, scheduled: { count: 6, amount: 350025 },
  largest: { name: 'Compra agendada', amount: 250000 } };
/** Blocos (composição, resultado, notas), sem NBSP. */
const lines = row => estimatedBillText(row).replace(/\u00a0/g, ' ').split('\n\n');
/** Linhas de um bloco. */
const linhas = block => block.split('\n');

test('fatura estimada: ciclo e parcelas na composição, fatura e restante no resultado', () => {
  const [composition, result, notes] = lines({ detail: OPEN_DETAIL, amount: -470075, covered: 0 });
  assert.deepEqual(linhas(composition), [
    'Ciclo de 30/10 a 29/11, ainda aberto',
    '4 lançamentos futuros: R$ 1.200,50',
    '6 agendamentos no cartão: R$ 3.500,25',
  ]);
  assert.deepEqual(linhas(result), [
    'Fatura estimada: R$ 4.700,75',
    'Restante a pagar: R$ 4.700,75',
  ]);
  assert.deepEqual(linhas(notes), ['Maior: Compra agendada, R$ 2.500,00']);

  const umDeCada = { ...OPEN_DETAIL, posted: { count: 1, amount: 1000 }, future: { count: 1, amount: 2000 },
    scheduled: { count: 1, amount: 3000 }, largest: { name: '', amount: 3000 } };
  assert.deepEqual(linhas(lines({ detail: umDeCada })[0]), [
    'Ciclo de 30/10 a 29/11, ainda aberto',
    '1 compra até hoje: R$ 10,00',
    '1 lançamento futuro: R$ 20,00',
    '1 agendamento no cartão: R$ 30,00',
  ], 'singular, e item sem nome não vira "Maior"');
});

test('fatura estimada: zero explícito no resultado, e ausência de valor vira nota', () => {
  const zero = lines({ detail: OPEN_DETAIL, amount: 0, covered: 0 }).join('\n\n');
  assert.match(zero, /Fatura estimada: R\$ 0,00/);
  assert.match(zero, /Restante a pagar: R\$ 0,00/);

  const semValor = lines({ detail: OPEN_DETAIL, covered: 0 }).join('\n\n');
  assert.doesNotMatch(semValor, /R\$ 0,00/, 'fatura sem valor não é zero');
  assert.match(semValor, /valor da fatura indisponível/i);
});

test('fatura estimada: crédito do ciclo e crédito futuro abatem na composição', () => {
  const [composition] = lines({ detail: { ...OPEN_DETAIL, credits: { count: 1, amount: 10000 } } });
  assert.deepEqual(linhas(composition), [
    'Ciclo de 30/10 a 29/11, ainda aberto',
    '1 crédito no ciclo: −R$ 100,00',
    '4 lançamentos futuros: R$ 1.200,50',
    '6 agendamentos no cartão: R$ 3.500,25',
  ]);
  const [comFuturo] = lines({ detail: { ...OPEN_DETAIL, credits: { count: 1, amount: 10000 },
    futureCredits: { count: 1, amount: 2500 } } });
  assert.deepEqual(linhas(comFuturo), [
    'Ciclo de 30/10 a 29/11, ainda aberto',
    '1 crédito no ciclo: −R$ 100,00',
    '1 crédito futuro: −R$ 25,00',
    '4 lançamentos futuros: R$ 1.200,50',
    '6 agendamentos no cartão: R$ 3.500,25',
  ]);
});

test('fatura estimada: crédito do saldo do cartão aparece na composição', () => {
  const [composition] = lines({ detail: { ...OPEN_DETAIL, carriedCredit: { amount: 5000 } } });
  assert.deepEqual(linhas(composition), [
    'Ciclo de 30/10 a 29/11, ainda aberto',
    'Crédito do saldo do cartão: −R$ 50,00',
    '4 lançamentos futuros: R$ 1.200,50',
    '6 agendamentos no cartão: R$ 3.500,25',
  ]);
  assert.deepEqual(lines({ detail: { ...OPEN_DETAIL, carriedCredit: { amount: 0 } } }),
    lines({ detail: OPEN_DETAIL }), 'sem crédito consumido, nenhuma linha');
});

test('fatura estimada: publicação pendente e cobertura ficam nas notas', () => {
  const fechado = { state: 'closed', start: '2026-09-30', end: '2026-10-29',
    purchases: { count: 3, amount: 50000 }, credits: { count: 2, amount: 5000 }, payments: 0 };
  const [composition, result, notes] = lines({ detail: fechado, amount: -45000, covered: 0 });
  assert.deepEqual(linhas(composition), [
    'Ciclo de 30/09 a 29/10, fechado',
    '3 compras do ciclo: R$ 500,00',
    '2 créditos no ciclo: −R$ 50,00',
  ]);
  assert.deepEqual(linhas(result), ['Fatura estimada: R$ 450,00', 'Restante a pagar: R$ 450,00']);
  assert.deepEqual(linhas(notes), ['O banco ainda não publicou a fatura.']);

  const [compositionCob, resultCob, notesCob] = lines({
    detail: { ...OPEN_DETAIL, scenario: 33334 }, amount: -350025, covered: 100000,
  });
  assert.match(resultCob, /Fatura estimada: R\$ 4\.500,25/);
  assert.match(resultCob, /Restante a pagar: R\$ 3\.500,25/);
  assert.deepEqual(linhas(notesCob).slice(-2),
    ['Cenário: +R$ 333,34', 'Pagamento agendado cobre R$ 1.000,00']);
  assert.ok(compositionCob.startsWith('Ciclo de'));
});

test('fatura estimada: cache antigo sem detalhe usa a frase geral e nota, sem inventar zero', () => {
  const text = estimatedBillText({}).replace(/\u00a0/g, ' ');
  assert.match(text, /^ciclo ainda aberto: compras já lançadas/);
  assert.match(text, /detalhamento indisponível/i);
  assert.doesNotMatch(text, /R\$ 0,00/);
});

test('a linha da fatura leva o detalhe e o quanto o pagamento agendado cobriu', () => {
  const bill = { cardId: 'card', name: 'Cartão', date: '2026-10-20', amount: 30000, estimated: true, cycle: 'open',
    detail: OPEN_DETAIL };
  const base = { ...WINDOW, accounts: [{ ...bankA, balance: 100000 }, card], cardBills: [bill] };
  const semPagamento = accountCash({ ...base, events: [] }).unassigned[0];
  assert.deepEqual([semPagamento.detail, semPagamento.covered], [OPEN_DETAIL, 0]);
  const parcial = accountCash({ ...base,
    events: [{ id: 'pay', date: '2026-10-19', amount: -10000, account: 'a', transferAccount: 'card' }] }).unassigned[0];
  assert.deepEqual([parcial.amount, parcial.covered], [-20000, 10000]);
  // A linha chega inteira à trajetória que a Projeção desenha.
  assert.equal(accountCash({ ...base, events: [] }).bank.own.points[0].detail, OPEN_DETAIL);
});

test('receita atrasada não é presumida recebida; evento sem conta fica sem pagador', () => {
  const view = accountCash({ ...WINDOW, accounts: [{ ...bankA, balance: 1000 }],
    events: [{ id: 's', date: '2026-10-12', amount: 300000, account: 'a', overdue: true },
      { id: 'n', date: '2026-10-13', amount: -500, account: null }],
    undatedCards: [{ id: 'c2', name: 'Cartão sem fatura' }] });
  assert.equal(view.accounts[0].own.closing, 1000);
  assert.equal(view.accounts[0].own.points[0].late, true);
  assert.equal(view.unassigned.length, 1);
  assert.equal(view.bank.own.closing, 500);
  assert.equal(view.partial, true);
});

test('resumo até o salário inclui o dia do salário, com a despesa antes do crédito', () => {
  const input = { ...WINDOW, accounts: [{ ...bankA, balance: 100000 }],
    events: [{ id: 'rent', date: '2026-10-25', amount: -120000, account: 'a', name: 'Aluguel' },
      { id: 'pay', date: '2026-10-25', amount: 300000, account: 'a', name: 'Salário' },
      { id: 'later', date: '2026-11-10', amount: -900000, account: 'a' }],
    salary: { id: 'pay', date: '2026-10-25', overdue: false } };
  assert.deepEqual(cashOutlook(input), {
    until: '2026-10-25', untilSalary: true, salaryOverdue: false, minimum: -20000,
    minimumDate: '2026-10-25', negativeNow: false, firstDeficit: '2026-10-25', account: null, partial: false,
  });
});

test('resumo: salário atrasado não vira horizonte; sem salário vale a janela; sem leitura é null', () => {
  const events = [{ id: 'pay', date: '2026-10-12', amount: 300000, account: 'a', overdue: true },
    { id: 'bill', date: '2026-11-30', amount: -70000, account: 'a' }];
  const input = { ...WINDOW, accounts: [{ ...bankA, balance: 50000 }], events,
    salary: { id: 'pay', date: '2026-10-12', overdue: true } };
  const late = cashOutlook(input);
  assert.equal(late.until, '2026-12-11');
  assert.equal(late.salaryOverdue, true);
  assert.equal(late.minimum, -20000);
  assert.equal(cashOutlook({ ...input, salary: null }).untilSalary, false);
  assert.equal(cashOutlook(null), null);
});

test('resumo: soma positiva com uma conta que falta aponta a conta; saldo sem evento é o de hoje', () => {
  const outlook = cashOutlook({ ...WINDOW, accounts: [bankA, bankB],
    events: [{ id: 'e', date: '2026-10-14', amount: -100000, account: 'a' }], salary: null,
    undatedCards: [{ id: 'c2', name: 'Cartão sem fatura' }] });
  assert.deepEqual(outlook.account, { id: 'a', name: 'Conta A', date: '2026-10-14' });
  assert.equal(outlook.firstDeficit, null);
  assert.equal(outlook.partial, true);
  const quiet = cashOutlook({ ...WINDOW, accounts: [bankA], events: [], salary: null });
  assert.equal(quiet.minimum, 80000);
  assert.equal(quiet.minimumDate, '2026-10-12');
});

test('saldo ilegível numa conta não vira zero: a soma fica sem trajetória, e o resumo e o crédito sem resposta', () => {
  const input = { ...WINDOW, accounts: [bankA, { ...bankB, balance: null }], events: [], salary: null };
  const view = accountCash(input);
  assert.equal(view.bank.own, null);
  assert.equal(view.accounts[0].own.closing, 80000, 'a conta legível continua lida');
  assert.equal(view.accounts[1].own, null);
  assert.equal(cashOutlook(input), null);
  assert.equal(creditEnd(view.bank), null);
});

test('transferência entre bancos próprios com datas distintas mostra o vale entre as pernas', () => {
  const view = accountCash({ ...WINDOW,
    accounts: [{ ...bankA, balance: 100000 }, { ...bankB, balance: 0 }],
    events: [{ id: 'x', peerId: 'y', date: '2026-10-13', amount: -120000, account: 'a', transferAccount: 'b' },
      { id: 'y', peerId: 'x', date: '2026-10-16', amount: 120000, account: 'b', transferAccount: 'a' }] });
  assert.equal(view.bank.own.minimum, -20000, 'entre o débito e o crédito o dinheiro não está em nenhum banco');
  assert.equal(view.bank.own.closing, 100000);
});
