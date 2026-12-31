'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../web/insights-model.js');
const { buildDebtReserveFixture } = require('../tools/screenshots/debt-reserve-fixture.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const payload = buildDebtReserveFixture();

/** O formatador de moeda separa "R$" com espaço não separável; os testes leem texto simples.
 * @param {any} value */
function plain(value) {
  return JSON.parse(JSON.stringify(value).replace(/\u00a0/g, ' '));
}
/** @param {any} data @param {any} [sim] */
function view(data, sim) {
  return plain(M.buildDebtReserveView(data, sim));
}

test('divisão pela escada: rotativo, Reserva de 1 mês e o resto no empréstimo mais caro', () => {
  const alloc = M.allocateLadder(payload.steps, 1000000);
  assert.equal(alloc.items.get('conta-alfa'), 348000);
  assert.equal(alloc.steps.get('reserva-minima'), 490000);
  assert.equal(alloc.items.get('emprestimo'), 162000);
  assert.equal(alloc.reserve, 490000);
  assert.equal(alloc.left, 0);
  assert.equal(alloc.steps.get('nao-antecipar'), 0);
  assert.equal(alloc.items.get('financiamento'), undefined, 'não antecipar nunca recebe');
});

test('divisão: valor maior que a escada inteira sobra, e valor negativo vira zero', () => {
  const total = payload.steps.reduce((sum, step) => sum + step.cap, 0);
  assert.equal(M.allocateLadder(payload.steps, total + 12345).left, 12345);
  assert.equal(M.allocateLadder(payload.steps, -500).left, 0);
});

test('"só por juro" segue a ordem do servidor e não guarda Reserva', () => {
  const pure = M.allocateByRate(payload.ranking, 1000000);
  assert.equal(pure.get('conta-alfa'), 348000);
  assert.equal(pure.get('emprestimo'), 652000);
});

test('escada em repouso: o primeiro passo em aberto é "agora" e nada recebe', () => {
  const v = view(payload);
  assert.equal(v.simulating, false);
  assert.equal(v.sim, null);
  assert.deepEqual(v.steps.map(s => s.status.kind), ['agora', null, null, null, null, null]);
  assert.deepEqual(v.steps.map(s => s.num), [1, 2, 3, 4, 5, null]);
  assert.match(v.steps[0].items[0].detail, /8%\s+a\.m\. \(151,8%\s+a\.a\. equivalente\), juros \+ IOF · uso em Mar\/26, Abr\/26, Mai\/26/);
  assert.match(v.steps[1].meta, /R\$ 9\.300,00 de R\$ 14\.200,00 \(média mensal dos Fixos\) · faltam R\$ 4\.900,00/);
  assert.ok(v.steps[4].exception, 'consignado explica por que vem depois da Reserva');
  assert.match(v.steps[5].note, /12,7% a\.a\./);
});

test('simulação recolhida não mexe na escada, mesmo com valor digitado', () => {
  const v = view(payload, { open: false, amount: 1000000 });
  assert.equal(v.simulating, false);
  assert.equal(v.steps[0].status.kind, 'agora');
});

test('simulação aberta: escada mostra quem recebe e a comparação dá o preço da Reserva', () => {
  const v = view(payload, { open: true, amount: 1000000 });
  assert.deepEqual(v.steps.map(s => s.status.label),
    ['+ R$ 3.480,00 · zera', '+ R$ 4.900,00 · completa', '+ R$ 1.620,00', 'não chega aqui', 'não chega aqui', '']);
  assert.ok(v.steps[3].muted);
  assert.equal(v.steps[3].note, '', 'passo que não recebe não repete o motivo');
  const meter = /** @type {any} */ (v.steps[1].meter);
  assert.ok(meter.addPct > 0, 'a parte simulada aparece na barra da Reserva');
  const sim = /** @type {any} */ (v.sim);
  assert.equal(sim.savedLabel, '≈ R$ 346,75 por mês');
  assert.equal(sim.totals[0].pure, '≈ R$ 553,49');
  assert.equal(sim.totals[1].rec, '1,0 mês');
  assert.equal(sim.totals[1].pure, '0,7 mês');
  const reserveRow = sim.rows.find((/** @type {any} */ r) => r.label === 'Reserva');
  assert.deepEqual([reserveRow.rec, reserveRow.pure, reserveRow.differs], ['R$ 4.900,00', '—', true]);
  assert.match(sim.verdict, /põe R\$ 4\.900,00 na Reserva .* cerca de R\$ 206,74 a menos de juros/);
  assert.equal(sim.freedLabel, 'nenhuma ainda');
  // O que vai para empréstimo segue para a Projeção ("Ver impacto no caixa"); cheque especial e Reserva não.
  assert.deepEqual(sim.impact.map((/** @type {any} */ i) => i.amount), [162000]);
  assert.ok(payload.ranking.some((/** @type {any} */ r) => r.id === sim.impact[0].debtId && r.kind !== 'cheque-especial'));
});

test('simulação até o rotativo: as duas ordens dão o mesmo resultado', () => {
  const sim = /** @type {any} */ (view(payload, { open: true, amount: 300000 }).sim);
  assert.equal(sim.verdict, 'Para esse valor, as duas ordens dão o mesmo resultado.');
  assert.deepEqual(sim.impact, [], 'nada foi para empréstimo: não há o que levar à Projeção');
  assert.ok(sim.rows.every((/** @type {any} */ r) => !r.differs));
});

test('simulação com juros iguais mas destinos diferentes não diz que o resultado é o mesmo', () => {
  const a = { id: 'a', name: 'Dívida A', kind: 'chequeEspecial', amount: 100000, annualRate: 0.5,
    rateSource: 'medido', installment: null };
  const b = { id: 'b', name: 'Dívida B', kind: 'emprestimo', amount: 100000, annualRate: 0.5,
    rateSource: 'extrato', installment: null };
  const data = { ...payload, costlyThreshold: null, steps: [{ id: 'rotativo', cap: 100000, items: [a] }],
    ranking: [b, a] };
  const sim = /** @type {any} */ (view(data, { open: true, amount: 100000 }).sim);
  assert.ok(sim.rows.some((/** @type {any} */ r) => r.differs), 'as dívidas pagas são diferentes');
  assert.doesNotMatch(sim.verdict, /mesmo resultado/);
  assert.match(sim.verdict, /estimam os mesmos juros por mês.*vai para dívidas diferentes/);
});

test('simulação com taxa desconhecida avisa que a comparação está incompleta', () => {
  const x = { id: 'x', name: 'Conta X', kind: 'chequeEspecial', amount: 100000, annualRate: null,
    rateSource: null, installment: null };
  const y = { id: 'y', name: 'Conta Y', kind: 'emprestimo', amount: 100000, annualRate: null,
    rateSource: null, installment: null };
  const data = { ...payload, costlyThreshold: null, steps: [{ id: 'rotativo', cap: 100000, items: [x] }],
    ranking: [y, x] };
  const sim = /** @type {any} */ (view(data, { open: true, amount: 100000 }).sim);
  assert.doesNotMatch(sim.verdict, /mesmo resultado/);
  assert.match(sim.verdict, /comparação fica incompleta porque há dívida sem taxa conhecida/);
});

test('simulação em que a recomendação evita mais juros não diz que as ordens empatam', () => {
  const conhecida = { id: 'k', name: 'Conta K', kind: 'chequeEspecial', amount: 100000, annualRate: 0.5,
    rateSource: 'medido', installment: null };
  const semTaxa = { id: 'u', name: 'Conta U', kind: 'chequeEspecial', amount: 100000, annualRate: null,
    rateSource: null, installment: null };
  const data = { ...payload, costlyThreshold: null,
    steps: [{ id: 'rotativo', cap: 200000, items: [conhecida, semTaxa] }], ranking: [semTaxa, conhecida] };
  const sim = /** @type {any} */ (view(data, { open: true, amount: 100000 }).sim);
  assert.doesNotMatch(sim.verdict, /mesmo resultado/);
  assert.match(sim.verdict, /evita cerca de R\$ 34,37 a mais de juros por mês/);
  assert.match(sim.verdict, /comparação fica incompleta porque há dívida sem taxa conhecida/,
    'a vantagem some se a taxa desconhecida for maior: o veredito precisa ressalvar');
});

test('simulação em que a recomendação evita menos juros ressalva a dívida sem taxa conhecida', () => {
  const alta = { id: 'h', name: 'Conta H', kind: 'chequeEspecial', amount: 100000, annualRate: 0.5,
    rateSource: 'medido', installment: null };
  const semTaxa = { id: 'u', name: 'Conta U', kind: 'chequeEspecial', amount: 100000, annualRate: null,
    rateSource: null, installment: null };
  const data = { ...payload, costlyThreshold: null,
    steps: [{ id: 'rotativo', cap: 100000, items: [semTaxa] }],
    ranking: [alta, semTaxa] };
  const sim = /** @type {any} */ (view(data, { open: true, amount: 100000 }).sim);
  assert.match(sim.verdict, /Evita cerca de R\$ .* a menos de juros por mês/);
  assert.match(sim.verdict, /comparação fica incompleta porque há dívida sem taxa conhecida/,
    'a recomendação paga a dívida sem taxa: a economia a menos pode não existir');
});

test('simulação com Reserva ressalva a dívida sem taxa conhecida na comparação', () => {
  const conhecida = { id: 'k', name: 'Conta K', kind: 'chequeEspecial', amount: 100000, annualRate: 0.5,
    rateSource: 'medido', installment: null };
  const semTaxa = { id: 'u', name: 'Conta U', kind: 'chequeEspecial', amount: 100000, annualRate: null,
    rateSource: null, installment: null };
  const data = { ...payload, costlyThreshold: null,
    steps: [{ id: 'rotativo', cap: 100000, items: [conhecida] },
      { id: 'reserva-minima', cap: 490000, items: [], reserveTarget: 1420000 }],
    ranking: [semTaxa, conhecida] };
  const sim = /** @type {any} */ (view(data, { open: true, amount: 150000 }).sim);
  assert.match(sim.verdict, /põe R\$ 500,00 na Reserva/);
  assert.match(sim.verdict, /comparação fica incompleta porque há dívida sem taxa conhecida/,
    'a Reserva só é recomendada depois de comparar juros: a comparação também precisa de ressalva');
});

test('simulação que quita a parcelada conta a prestação que acaba; sobra aparece', () => {
  const big = { ...payload, steps: payload.steps.map((/** @type {any} */ s) => s.id === 'parceladas'
    ? { ...s, items: s.items.map((/** @type {any} */ i) => ({ ...i, installment: 118000 })) } : s) };
  big.ranking = big.ranking.map((/** @type {any} */ i) => i.id === 'emprestimo' ? { ...i, installment: 118000 } : i);
  const sim = /** @type {any} */ (view(big, { open: true, amount: 3000000 }).sim);
  assert.equal(sim.freedLabel, 'R$ 1.180,00 por mês');
  const all = /** @type {any} */ (view(payload, { open: true, amount: 999999900 }).sim);
  assert.ok(all.leftLabel, 'valor maior que a escada inteira mostra a sobra');
});

test('barras: largura relativa ao maior custo e a linha da Reserva no mesmo eixo', () => {
  const sim = /** @type {any} */ (view(payload, { open: true, amount: 100000 }).sim);
  assert.equal(sim.bars[0].widthPct, 100);
  assert.ok(sim.yieldPct > 0 && sim.yieldPct < sim.bars[2].widthPct);
  assert.match(sim.ariaLabel, /^Custo anual: Cheque especial · Conta Alfa 151,8%/);
});

test('sem dívida e Reserva completa: card vazio; sem Reserva configurada: aviso', () => {
  const none = { ...payload, steps: [{ id: 'rotativo', cap: 0, items: [] },
    { id: 'reserva-minima', cap: 0, items: [], reserveTarget: 1 }, { id: 'reserva-completa', cap: 0, items: [], reserveTarget: 6 }],
  ranking: [] };
  assert.equal(view(none).empty, true);
  const noReserve = { ...payload, reserve: null, steps: payload.steps.filter((/** @type {any} */ s) => !s.id.startsWith('reserva')) };
  const v = view(noReserve, { open: true, amount: 1000000 });
  assert.equal(v.reserveMissing, true);
  assert.equal(/** @type {any} */ (v.sim).reserveLabel, null);
});

test('valor digitado: reais → centavos, teto de 9 dígitos', () => {
  assert.equal(M.parseSimAmount('10.000'), 1000000);
  assert.equal(M.parseSimAmount('R$ 1 234'), 123400);
  assert.equal(M.parseSimAmount(''), 0);
  assert.equal(M.parseSimAmount('abc'), 0);
  assert.equal(M.parseSimAmount('99999999999'), 99999999900);
});

test('valor digitado: separador decimal do idioma é descartado e negativo vira zero', () => {
  // Campo de reais inteiros: a parte depois da vírgula (pt) ou do ponto (en)
  // não é centavo, e o separador de milhar não pode virar dígito.
  assert.equal(M.parseSimAmount('1.234,56'), 123400);
  assert.equal(M.parseSimAmount('1.234,5'), 123400);
  assert.equal(M.parseSimAmount('-500'), 0);
  const en = M.createForLocale(require('../lib/i18n.js').createLocaleContext('en'));
  assert.equal(en.parseSimAmount('1,234.56'), 123400);
  assert.equal(en.parseSimAmount('1,234'), 123400);
  assert.equal(en.parseSimAmount('-500'), 0);
});

test('rotativo do cartão e taxa desconhecida dizem a fonte que falta', () => {
  const v = view({ ...payload, steps: [{ id: 'rotativo', cap: 50000, items: [
    { id: 'c', name: 'Cartão B', kind: 'rotativo', amount: 50000, annualRate: null, rateSource: null, installment: null, dueDate: '2026-06-03' },
    { id: 'o', name: 'Conta B', kind: 'chequeEspecial', amount: 10000, annualRate: null, rateSource: null, installment: null },
  ] }], ranking: [] });
  assert.equal(v.steps[0].items[0].name, 'Rotativo · Cartão B');
  assert.match(v.steps[0].items[0].detail, /atrasada em 03\/06 .* taxa não informada/);
  assert.match(v.steps[0].items[1].detail, /taxa sem medição/);
});

test('taxa das condições cadastradas aparece na linha e nas fontes do método', () => {
  const steps = [{ id: 'parceladas', cap: 100000, items: [{ id: 'c', name: 'Empréstimo C', kind: 'emprestimo',
    amount: 100000, annualRate: 0.26824, rateSource: 'condicoes', installment: null }] }];
  const v = view({ ...payload, steps, ranking: steps[0].items });
  assert.match(v.steps[0].items[0].detail, /26,8% a\.a\. pelas condições cadastradas/);
  const method = plain(M.buildDebtReserveMethod(payload));
  assert.match(method[2].items.join(' '), /condições cadastradas \(Contas > Dívidas > Condições\)/);
});

test('passo 1 com parcelada cara: título, motivo na linha e nota do passo', () => {
  const steps = [{ id: 'rotativo', cap: 500000, items: [
    { id: 'cc', name: 'Conta B', kind: 'chequeEspecial', amount: 200000, annualRate: 1.8, rateSource: 'medido', installment: null },
    { id: 'mp', name: 'Empréstimo B', kind: 'emprestimo', amount: 300000, annualRate: 1.75, rateSource: 'pluggy', installment: 30000 },
  ] }];
  const v = view({ ...payload, steps, costlyThreshold: 0.81 });
  assert.equal(v.steps[0].title, 'Crédito mais caro');
  assert.match(v.steps[0].items[1].detail, /quitar libera R\$ 300,00 por mês · acima de 81% a\.a\.: quitar vale mais do que guardar/);
  assert.doesNotMatch(v.steps[0].items[0].detail, /acima de/, 'o próprio cheque especial não repete o motivo');
  assert.match(v.steps[0].note, /reabre o limite\. Dívida acima de 81% a\.a\. vem junto/);
  const plainRotativo = view(payload);
  assert.equal(plainRotativo.steps[0].title, 'Crédito rotativo');
});

test('Reserva de 1 mês sem Fixos cai na despesa média e diz isso', () => {
  const v = view({ ...payload, reserve: { ...payload.reserve, minimumBasis: 'despesa' } });
  assert.match(v.steps[1].meta, /\(1× despesa média · 3 meses\)/);
});

test('"Como é calculado" explica a ordem, o teto com os números de agora e a fonte de cada taxa', () => {
  const method = plain(M.buildDebtReserveMethod(payload));
  assert.deepEqual(method.map((/** @type {any} */ s) => s.title),
    ['A ordem', 'Quando o empréstimo vem antes da Reserva', 'De onde vêm as taxas', 'Simulação']);
  assert.equal(method[0].ordered, true);
  assert.equal(method[0].items.length, 6, 'um item por passo da escada');
  assert.match(method[0].items[1], /média mensal dos Fixos nos últimos 3 meses fechados \(R\$ 14\.200,00\)/);
  assert.match(method[0].items[3], /6× despesa média · 3 meses \(R\$ 85\.200,00\)/);
  const threshold = method[1].paragraphs.join(' ');
  assert.match(threshold, /cheque especial \(8% a\.m\.\) e o rendimento da Reserva \(1% a\.m\.\), ou seja 4,5% a\.m\., 69,6% ao ano/);
  assert.match(threshold, /metade dos meses/);
  assert.doesNotMatch(threshold, /pior caso/);
  assert.match(threshold, /quitar ganha R\$ 35,01 se nada acontecer, e guardar ganha os mesmos R\$ 35,01/);
  assert.match(method[2].items.join(' '), /CDI de \d{2}\/\d{2}\/\d{4} \(14,9% a\.a\.\) menos 15% de IR: 12,7% a\.a\./);
});

test('"Como é calculado" sem taxa do cheque especial, sem CDI e sem Fixos diz o que muda', () => {
  const method = plain(M.buildDebtReserveMethod({ ...payload, emergencyRate: null, costlyThreshold: null,
    reserveYield: null, reserve: { ...payload.reserve, minimumBasis: 'despesa' } }));
  assert.match(method[1].paragraphs.join(' '), /não há taxa medida do cheque especial, então não há teto/);
  assert.match(method[2].items.join(' '), /CDI não está disponível agora/);
  assert.match(method[0].items[1], /um mês de despesa média · 3 meses \(R\$ 14\.200,00\), porque não há Fixos configurados/);
  const noReserve = plain(M.buildDebtReserveMethod({ ...payload, reserve: null }));
  assert.equal(noReserve[0].items.length, 4, 'sem conta de Reserva, os dois passos dela saem da explicação');
  assert.doesNotMatch(noReserve[0].items.join(' '), /depois da Reserva completa/,
    'a explicação não condiciona o consignado a um passo que não existe');
  const missing = { ...payload, reserve: null, emergencyRate: null, costlyThreshold: null,
    steps: payload.steps.filter(s => !s.id.startsWith('reserva')) };
  const missingMethod = plain(M.buildDebtReserveMethod(missing));
  assert.doesNotMatch(missingMethod[1].paragraphs.join(' '), /Reserva de 1 mês vem antes/);
  assert.equal(view(missing).steps.find(s => s.id === 'consignado').exception, null);
});

test('nota do passo 1 com dívida cara não promete o pior caso', () => {
  const steps = [{ id: 'rotativo', cap: 300000, items: [
    { id: 'mp', name: 'Empréstimo B', kind: 'emprestimo', amount: 300000, annualRate: 1.75, rateSource: 'pluggy', installment: null },
  ] }];
  const v = view({ ...payload, steps, costlyThreshold: 0.81 });
  assert.match(v.steps[0].note, /mesmo que você precisasse do dinheiro em metade dos meses/);
});

test('rotativo com a média do BC diz a taxa, a competência e que a do cartão está na fatura', () => {
  const steps = [{ id: 'rotativo', cap: 50000, items: [{ id: 'c', name: 'Cartão B', kind: 'rotativo', amount: 50000,
    annualRate: 4.452, rateSource: 'mercado', rateRefDate: '2026-08-01', installment: null, dueDate: '2026-09-20' }] }];
  const v = view({ ...payload, steps, ranking: steps[0].items });
  assert.match(v.steps[0].items[0].detail,
    /atrasada em 20\/09 sem pagar · 15,2% a\.m\. \(445,2% a\.a\.\), média do mercado em Ago\/26 \(Banco Central\); a taxa do seu cartão está na fatura/);
  const sim = /** @type {any} */ (view({ ...payload, steps, ranking: steps[0].items }, { open: true, amount: 50000 }).sim);
  assert.equal(sim.savedLabel, '≈ R$ 75,90 por mês', 'os juros do cartão entram na simulação');
  const method = plain(M.buildDebtReserveMethod(payload));
  assert.match(method[2].items.join(' '), /SGS 25477, a mesma do Mercado/);
});
