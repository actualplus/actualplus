// @ts-check
'use strict';
// Tooltips da Projeção: composição, resultado e notas em blocos separados.
// Os produtores puros moram em web/forecast-model.js para serem testáveis sem
// browser; a página só passa os fatos já calculados.
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/forecast-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const pt = model.createForLocale(createLocaleContext('pt-BR'));
const en = model.createForLocale(createLocaleContext('en'));

/** Blocos visíveis, sem NBSP, para comparar texto. */
const blocks = text => text.replace(/\u00a0/g, ' ').split('\n\n');
const flat = text => text.replace(/\u00a0/g, ' ');

test('manchete: explica o caixa no fim do período, de onde parte e o que entra, sem repetir o saldo final', () => {
  const tip = pt.headTip({
    base: pt.baseText(false), anchor: 1500000, semAncora: false, incomplete: false, orc: false,
  });
  const [composition] = blocks(tip);
  assert.match(composition, /^Quanto haverá nas contas do orçamento no fim do período se receitas e despesas seguirem o projetado\./);
  assert.match(composition, /Parte do fechamento do mês anterior \(R\$ 15\.000,00\), não do saldo de hoje\./);
  assert.match(composition, /Transferências agendadas, como pagamento de empréstimo, entram\./);
  assert.doesNotMatch(flat(tip), /R\$ 12\.345,00|saldo no fim da janela/);
  assert.equal(blocks(tip).length, 1, 'sem notas, só a composição aparece');
});

test('manchete orçada: troca a base do texto e mantém a mesma explicação', () => {
  const tip = pt.headTip({ base: pt.baseText(true), anchor: 0, semAncora: false, incomplete: false, orc: true });
  const [composition] = blocks(tip);
  assert.match(composition, /seguirem o orçado\./);
  assert.match(composition, /R\$ 0,00/, 'zero explícito na âncora continua');
  assert.equal(blocks(tip).length, 1);
});

test('manchete sem âncora: indisponível é nota, nunca zero; zero explícito continua', () => {
  const semAncora = pt.headTip({
    base: pt.baseText(false), anchor: null, semAncora: true, incomplete: false, orc: false,
  });
  assert.ok(!flat(semAncora).includes('R$ 0,00'), 'saldo ausente não vira zero');
  assert.match(blocks(semAncora).join('\n\n'), /não é um saldo/);
  assert.doesNotMatch(flat(semAncora), /saldo de partida|fechamento do mês anterior/,
    'sem âncora, a linha de origem não entra');

  const zero = pt.headTip({
    base: pt.baseText(false), anchor: 0, semAncora: false, incomplete: false, orc: false,
  });
  assert.match(blocks(zero)[0], /R\$ 0,00/);
  assert.doesNotMatch(flat(zero), /saldo no fim da janela/);
});

test('manchete: orçamento incompleto e envelope entram nas notas/base', () => {
  const tip = pt.headTip({
    base: pt.baseText(true), anchor: 100, semAncora: false, incomplete: true, orc: true,
  });
  assert.match(blocks(tip).at(-1), /orçamento incompleto/i);
  assert.match(blocks(tip)[0], /seguirem o orçado/);
});

test('caixa: fechamento inicial, receita e despesa antes dos resultados; faixa nas notas', () => {
  const tip = pt.cashCardTip({
    orc: false, period: 'Jul–Dez 2026', opening: 1500000,
    income: 9000000, expense: 7800000, result: 1200000, closing: 1400000,
    band: 250000, incomplete: false,
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /R\$ 15\.000,00/);
  assert.match(composition, /R\$ 90\.000,00/);
  assert.match(composition, /R\$ 78\.000,00/);
  assert.match(result, /R\$ 12\.000,00/);
  assert.match(result, /R\$ 14\.000,00/);
  assert.match(notes, /± R\$ 2\.500,00/);
  assert.match(notes, /conjectura/i);

  const orc = pt.cashCardTip({
    orc: true, period: 'Jul–Dez 2026', opening: 0, income: 100, expense: 100,
    result: 0, closing: 0, band: null, incomplete: false,
  });
  assert.match(flat(orc), /R\$ 0,00/, 'zero explícito não some');
  assert.match(blocks(orc)[2], /dispersão histórica/i);
});

test('receita × despesa: recorte, totais e diferença; a divergência do Dashboard é nota', () => {
  const tip = pt.rdCardTip({
    orc: false, period: 'Jul–Dez 2026', income: 9000000, expense: 7800000,
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /agendamentos/i);
  assert.match(composition, /mediana/i);
  assert.match(result, /R\$ 90\.000,00/);
  assert.match(result, /R\$ 78\.000,00/);
  assert.match(result, /R\$ 12\.000,00/);
  assert.match(notes, /Dashboard/);
  assert.match(notes, /aportes e transferências não entram/,
    'o projetado declara que aporte e transferência só movem o caixa');

  const orc = pt.rdCardTip({ orc: true, period: 'Jul–Dez 2026', income: 0, expense: 0 });
  assert.match(blocks(orc)[0], /orçadas/);
  assert.equal(blocks(orc).length, 2, 'orçado não repete a ressalva do Dashboard');
  assert.doesNotMatch(flat(orc), /aportes e transferências não entram/,
    'o orçado não repete a ressalva do projetado');

  const indisponivel = pt.rdCardTip({ orc: true, period: 'Jul–Dez 2026', income: null, expense: null });
  assert.doesNotMatch(flat(indisponivel), /R\$ 0,00/, 'mês sem orçamento não vira zero');
  assert.match(blocks(indisponivel).at(-1), /indisponíveis/i);
});

test('alocação: denominador e parcelas na composição; percentual e referência ao Histórico', () => {
  const tip = pt.allocCardTip({
    period: 'Jul–Dez 2026', income: 100000,
    parts: [{ label: 'Fixos', amount: 40000 }, { label: 'Gasto livre', amount: 30000 }],
    free: 30000,
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /R\$ 1\.000,00/);
  assert.match(composition, /Fixos: R\$ 400,00/);
  assert.match(composition, /Gasto livre: R\$ 300,00/);
  assert.match(result, /70/);
  assert.match(result, /R\$ 300,00/);
  assert.match(notes, /Histórico/i);
});

test('patrimônio: ativos e dívidas na composição; resultado; empréstimo sem amortização nas notas', () => {
  const tip = pt.nwCardTip({
    period: 'Jun–Dez 2026', cash: 1500000, offBudget: 60000000,
    result: 63000000, variation: 1500000,
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /R\$ 15\.000,00/);
  assert.match(composition, /R\$ 600\.000,00/);
  assert.match(result, /R\$ 630\.000,00/);
  assert.match(result, /R\$ 15\.000,00/);
  assert.match(notes, /amortização/i);
  assert.match(notes, /imóvel/i);
});

test('60 dias: visão, saldo inicial e eventos na composição; acumulado no resultado; dupla contagem nas notas', () => {
  const tip = pt.projecaoCardTip({
    view: 'Saldo bancário · sem cartões', subject: 'o saldo bancário',
    events: 'agendamento, lançamento futuro e fatura de cartão', anchor: 1500000,
  });
  const [composition, result, notes] = blocks(tip);
  assert.match(composition, /Saldo bancário/);
  assert.match(composition, /R\$ 15\.000,00/);
  assert.match(composition, /fatura de cartão/);
  assert.match(result, /cada evento/);
  assert.match(notes, /duas vezes/);

  const info = pt.projecaoInfoTip();
  assert.match(flat(info), /Nathalia Arcuri/);
  assert.match(flat(info), /60 dias/);
});

test('cenário alterado: de/para com data e origem; efeito final, zero explícito', () => {
  const tip = pt.scenarioChangedTip({
    fromDate: '2026-08-10', fromAmount: -180000,
    toDate: '2026-08-12', toAmount: -200000,
  });
  const [composition, result] = blocks(tip);
  assert.match(composition, /no Actual/);
  assert.match(composition, /10\/08/);
  assert.match(composition, /R\$ 1\.800,00/);
  assert.match(composition, /na projeção/);
  assert.match(composition, /12\/08/);
  assert.match(composition, /R\$ 2\.000,00/);
  assert.match(result, /−R\$ 200,00/);

  const zero = pt.scenarioChangedTip({
    fromDate: '2026-08-10', fromAmount: -180000,
    toDate: '2026-08-10', toAmount: -180000,
  });
  assert.match(blocks(zero)[1], /R\$ 0,00/);
});

test('grade Envelope: saldo trazido e alocado antes da capacidade; zero é dado', () => {
  const tip = pt.fundingCellTip({
    month: 'Ago/26', capacity: 0, carried: 60000, allocated: 20000,
  });
  const [composition, result] = blocks(tip);
  const carriedAt = composition.indexOf('saldo trazido');
  const allocatedAt = composition.indexOf('alocado');
  assert.ok(carriedAt >= 0 && allocatedAt > carriedAt, 'parcelas na ordem: trazido e alocado');
  assert.match(result, /R\$ 0,00/);

  const indisponivel = pt.fundingCellTip({ month: 'Set/26', capacity: null, reason: 'sem snapshot' });
  assert.match(flat(indisponivel), /sem snapshot/);
  assert.doesNotMatch(flat(indisponivel), /R\$ 0,00/);
});

test('grade: linhas de capacidade, a orçar e gap em três blocos', () => {
  for (const tip of [pt.capacityRowTip(), pt.toBudgetRowTip(), pt.gapRowTip()]) {
    assert.equal(blocks(tip).length, 3, 'composição, resultado e notas');
  }
  assert.match(blocks(pt.capacityRowTip())[2], /indisponível/i);
  assert.match(blocks(pt.toBudgetRowTip())[2], /negativo/i);
  assert.match(blocks(pt.gapRowTip())[0], /capacidade/i);

  const over = pt.toBudgetCellTip({ month: 'Ago/26', amount: -5000, reason: null });
  assert.match(blocks(over)[1], /−R\$ 50,00/);
  const ausente = pt.toBudgetCellTip({ month: 'Set/26', amount: null, reason: 'motivo do mês' });
  assert.match(flat(ausente), /motivo do mês/);
  assert.doesNotMatch(flat(ausente), /R\$ 0,00/);
});

test('a orçar: explica o dinheiro ainda não alocado do Actual, não "capacidade − alocado"', () => {
  const ptTip = flat(pt.toBudgetRowTip());
  assert.doesNotMatch(ptTip, /capacidade − alocado/,
    'capacidade inclui saldo trazido; a diferença não é o não alocado');
  assert.match(ptTip, /ainda não alocado/i);

  const enTip = flat(en.toBudgetRowTip());
  assert.doesNotMatch(enTip, /capacity − allocated/);
  assert.match(enTip, /not yet allocated/i);
});

test('inglês: mesmos blocos e mesmos fatos', () => {
  const tip = en.headTip({
    base: en.baseText(false), anchor: 0, semAncora: false, incomplete: false, orc: false,
  });
  assert.match(flat(tip), /follow the projection/i);
  assert.match(flat(tip), /last month's close/i);
  assert.match(flat(tip), /R\$ 0\.00/);
  assert.match(flat(en.cashCardTip({
    orc: true, period: 'Jul–Dec 2026', opening: 0, income: 100, expense: 100,
    result: 0, closing: 0, band: null, incomplete: false,
  })), /dispersion/i);
});

const item = (date, label, amount, scheduled = false) => ({ date, label, amount, scheduled });

test('transferências do mês: itens com data, conta, sinal e situação, e o total', () => {
  const tip = flat(pt.transfersCellTip({ month: 'Dez/26', total: 1200000, items: [
    item('2026-12-02', 'Empréstimo Fictício', 1500000),
    item('2026-12-20', null, -300000, true),
  ] }));
  assert.equal(tip, 'mês: Dez/26\n'
    + '02/12 · Empréstimo Fictício: +R$ 15.000,00 (realizado)\n'
    + '20/12 · sem descrição: −R$ 3.000,00 (agendado)\n\n'
    + 'total: +R$ 12.000,00');
});

test('transferências do mês: mais de oito itens agrupam por conta e situação', () => {
  const items = Array.from({ length: 9 }, (_, i) =>
    item(`2026-12-0${i + 1}`, i < 5 ? 'Conta A' : 'Conta B', -100, i === 8));
  const tip = flat(pt.transfersCellTip({ month: 'Dez/26', total: -900, items }));
  assert.match(tip, /Conta A, 5 lançamentos: −R\$ 5,00 \(realizado\)/);
  assert.match(tip, /Conta B, 3 lançamentos: −R\$ 3,00 \(realizado\)/);
  assert.match(tip, /Conta B, 1 lançamento: −R\$ 1,00 \(agendado\)/);
  assert.doesNotMatch(tip, /01\/12/);
});

test('transferências do mês: o que os itens não explicam vira ajuste; vazio não tem tooltip', () => {
  const tip = flat(pt.transfersCellTip({ month: 'Dez/26', total: -150,
    items: [item('2026-12-03', 'Conta A', -100)] }));
  assert.match(tip, /outros ajustes de caixa: −R\$ 0,50/);
  assert.equal(pt.transfersCellTip({ month: 'Dez/26', total: 0, items: [] }), null);
  assert.match(flat(en.transfersCellTip({ month: 'Dec/26', total: -100,
    items: [item('2026-12-03', 'Account A', -100, true)] })), /Account A: .*\(scheduled\)/);
});
