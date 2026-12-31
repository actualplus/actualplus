'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  aggregate, monthAggregate, categoryEmoji, categoryText, currencyOf, flagForCurrency, hiddenFilterCount,
  matchesTransaction, monthsInRange, normalizeRange, parseDateRange, rangeLabel, rangeRejection,
  reconcileFilters, sortLabels, transferLabel,
  sameReviewCounts, applyEditOverrides, paginateByDay, flowValueClass, signedValueClass, rowValueClass, isTransferRow,
  FILTER_REST, normalizeTagInput,
} = require('../web/transacoes-model.js');

const rows = [
  { id: 'in', date: '2026-09-05', amount: 100000, currency: 'BRL', offBudget: false, transferAccount: null, accountName: 'Conta Corrente A', description: 'Salário', flowKind: 'receita' },
  { id: 'out', date: '2026-09-06', amount: -25000, currency: 'BRL', offBudget: false, transferAccount: null, accountName: 'Conta B', description: 'Compra', flowKind: 'despesa' },
  { id: 'xfer', date: '2026-09-07', amount: -50000, currency: 'BRL', offBudget: false, transferAccount: 'Reserva', accountName: 'Conta B', description: 'Aporte', flowKind: 'transferencia' },
  { id: 'off', date: '2026-09-08', amount: -70000, currency: 'BRL', offBudget: true, transferAccount: null, accountName: 'Corretora', description: 'Custódia', flowKind: 'fora' },
  { id: 'usd', date: '2026-09-09', amount: -1999, currency: 'USD', offBudget: false, transferAccount: null, accountName: 'Conta em Dólar (USD)', description: 'Coffee', flowKind: 'fora' },
];

test('aggregate soma somente fluxo externo on-budget BRL', () => {
  const result = aggregate(rows);
  assert.deepEqual({
    totalIn: result.totalIn,
    totalOut: result.totalOut,
    net: result.net,
    eligibleCount: result.eligible.length,
    excludedCount: result.excludedCount,
    largestId: result.largestExpense.id,
  }, {
    totalIn: 100000,
    totalOut: -25000,
    net: 75000,
    eligibleCount: 2,
    excludedCount: 3,
    largestId: 'out',
  });
});

// Os três regimes do mês: fechado soma tudo, em andamento para em hoje, futuro
// soma os lançamentos futuros e avisa que o total não é realizado.
test('monthAggregate: o total segue o regime do mês navegado', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-06T12:00:00') });
  const net = (list, month) => {
    const result = monthAggregate(list, month);
    return { net: result.net, future: result.future };
  };
  const shifted = month => rows.map(row => ({ ...row, date: month + row.date.slice(7) }));

  assert.deepEqual(net(shifted('2026-08'), '2026-08'), { net: 75000, future: false }, 'mês fechado');
  assert.deepEqual(net(rows, '2026-09'), { net: 75000, future: false }, 'em andamento, no dia 6');
  t.mock.timers.setTime(new Date('2026-09-05T12:00:00').getTime());
  assert.deepEqual(net(rows, '2026-09'), { net: 100000, future: false },
    'em andamento, no dia 5: a compra do dia 6 ainda não aconteceu');
  assert.deepEqual(net(shifted('2026-10'), '2026-10'), { net: 75000, future: true },
    'mês futuro: o total é do que está lançado, rotulado como futuro');
});

test('matchesTransaction busca todos os campos sem diferenciar acentos ou caixa', () => {
  const transaction = {
    amount: -100, transferAccount: null, accountName: 'Cartão',
    categoryName: 'Alimentação', description: 'Compra semanal',
    notes: 'café da manhã', payeeName: 'São Jorge',
    importedDescription: 'PADARIA 123',
  };
  for (const query of ['compra semanal', 'cafe', 'sao jorge', 'padaria', 'alimentacao', 'cartao']) {
    assert.equal(matchesTransaction(transaction, { kind: 'all', q: query, acct: '', cat: '' }), true);
  }
});

test('currencyOf infere USD pelo nome da conta quando currency está ausente', () => {
  assert.equal(currencyOf({ accountName: 'Conta em Dólar (USD)' }), 'USD');
  assert.equal(currencyOf({ accountName: 'Wise USD' }), 'USD');
  assert.equal(currencyOf({ accountName: 'Conta B' }), 'BRL');
});

// Caso: PIX de R$ 10.000 de empréstimo lançado em 🔁 Empréstimos (Xfers),
// sem vínculo. Não tem `transferAccount`, e por isso a página o contava como
// entrada. A classificação vem do backend (`flowKind`, actual/fluxo.js).
test('lançamento em Xfers sem vínculo é transferência, não entrada', () => {
  const pix = { id: 'pix', date: '2026-09-01', amount: 1000000, currency: 'BRL', offBudget: false,
    transferAccount: null, accountName: 'Conta C', description: 'PIX Pessoa C', flowKind: 'transferencia' };
  const state = kind => ({ kind, q: '', acct: '', cat: '' });
  assert.equal(matchesTransaction(pix, state('in')), false);
  assert.equal(matchesTransaction(pix, state('xfer')), true);
  assert.equal(aggregate([...rows, pix]).totalIn, 100000);
});

test('aggregate com asOf tira o lançamento futuro do total (mês corrente termina hoje)', () => {
  const futura = { id: 'parcela', date: '2026-09-20', amount: -61000, currency: 'BRL', offBudget: false,
    transferAccount: null, accountName: 'Cartão', description: 'Pneus 3/3', flowKind: 'despesa' };
  const result = aggregate([...rows, futura], { asOf: '2026-09-15' });
  assert.equal(result.totalOut, -25000);
  assert.equal(result.largestExpense.id, 'out');
  assert.equal(aggregate([...rows, futura]).totalOut, -86000, 'sem asOf, soma tudo que recebeu');
});

test('flagForCurrency: só USD tem bandeira; BRL e ausente ficam vazios', () => {
  assert.equal(flagForCurrency('USD'), '🇺🇸');
  assert.equal(flagForCurrency('BRL'), '');
  assert.equal(flagForCurrency(''), '');
  assert.equal(flagForCurrency(null), '');
  assert.equal(flagForCurrency(undefined), '');
});

test('matchesTransaction aplica filtros de entrada, saída e transferência', () => {
  const state = kind => ({ kind, q: '', acct: '', cat: '' });
  assert.deepEqual(rows.filter(row => matchesTransaction(row, state('in'))).map(row => row.id), ['in']);
  assert.deepEqual(rows.filter(row => matchesTransaction(row, state('out'))).map(row => row.id), ['out', 'off', 'usd']);
  assert.deepEqual(rows.filter(row => matchesTransaction(row, state('xfer'))).map(row => row.id), ['xfer']);
});

test('matchesTransaction aplica filtros de conta e categoria', () => {
  const transaction = {
    amount: -100,
    transferAccount: null,
    accountName: 'Conta B',
    categoryName: 'Alimentação',
    description: 'Mercado',
  };
  assert.equal(matchesTransaction(transaction, {
    kind: 'all', q: '', acct: 'Conta B', cat: 'Alimentação',
  }), true);
  assert.equal(matchesTransaction(transaction, {
    kind: 'all', q: '', acct: 'Conta Corrente A', cat: 'Alimentação',
  }), false);
  assert.equal(matchesTransaction(transaction, {
    kind: 'all', q: '', acct: 'Conta B', cat: 'Transporte',
  }), false);
});

test('matchesTransaction filtra por tag: qualquer uma, todas, nenhuma e presença', () => {
  const base = { ...rows[1] };
  const tagged = [
    { ...base, id: 'a', tags: ['viagem', 'trabalho'] },
    { ...base, id: 'b', tags: ['viagem'] },
    { ...base, id: 'c', tags: [] },
    { ...base, id: 'd' },
    { ...base, id: 'e', tags: ['viagem-2026'] },
  ];
  const state = (overrides = {}) => ({ ...FILTER_REST, scope: 'all', ...overrides });
  const ids = filter => tagged.filter(row => matchesTransaction(row, filter)).map(row => row.id);

  assert.deepEqual(ids(state({ tags: ['viagem'], tagMode: 'any' })), ['a', 'b']);
  assert.deepEqual(ids(state({ tags: ['viagem', 'trabalho'], tagMode: 'any' })), ['a', 'b']);
  assert.deepEqual(ids(state({ tags: ['viagem', 'trabalho'], tagMode: 'all' })), ['a']);
  assert.deepEqual(ids(state({ tags: ['viagem', 'trabalho'], tagMode: 'none' })), ['c', 'd', 'e']);
  assert.deepEqual(ids(state({ tagPresence: 'with' })), ['a', 'b', 'e']);
  assert.deepEqual(ids(state({ tagPresence: 'without' })), ['c', 'd']);
  assert.deepEqual(ids(state({ tags: ['viagem'], tagMode: 'any' })), ['a', 'b'],
    'correspondência exata: #viagem não casa com #viagem-2026');
});

test('normalizeTagInput: entrada do campo de tag aceita # opcional e recusa inválida', () => {
  assert.equal(normalizeTagInput('#ferias'), 'ferias');
  assert.equal(normalizeTagInput('  Férias  '), 'Férias');
  assert.equal(normalizeTagInput('a b'), null);
  assert.equal(normalizeTagInput('a#b'), null);
  assert.equal(normalizeTagInput('#'), null);
  assert.equal(normalizeTagInput('x'.repeat(65)), null);
});

test('hiddenFilterCount conta tag e modo de tag fora do repouso', () => {
  assert.equal(hiddenFilterCount(FILTER_REST), 0);
  assert.equal(hiddenFilterCount({ ...FILTER_REST, tags: ['viagem'] }), 1);
  assert.equal(hiddenFilterCount({ ...FILTER_REST, tagMode: 'all' }), 1);
  assert.equal(hiddenFilterCount({ ...FILTER_REST, tagPresence: 'with' }), 1);
});

test('matchesTransaction recorta busca preenchida e trata busca em branco como inativa', () => {
  const transaction = {
    amount: -100,
    transferAccount: null,
    accountName: 'Conta B',
    categoryName: 'Alimentação',
    description: 'Compra semanal',
  };
  assert.equal(matchesTransaction(transaction, {
    kind: 'all', q: '  compra semanal  ', acct: '', cat: '',
  }), true);
  assert.equal(matchesTransaction(transaction, {
    kind: 'all', q: ' \t ', acct: '', cat: '',
  }), true);
});

test('reconcileFilters elimina conta e categoria órfãs sem alterar busca, tipo e escopo', () => {
  assert.deepEqual(
    reconcileFilters(
      { kind: 'out', q: 'mercado', acct: 'Conta antiga', cat: 'Categoria antiga', scope: 'off' },
      [{ accountName: 'Conta atual', categoryName: 'Mercado' }],
    ),
    { kind: 'out', q: 'mercado', acct: '', cat: '', scope: 'off', de: '', ate: '' },
  );
});

test('matchesTransaction filtra por escopo on/off do orçamento', () => {
  const state = scope => ({ kind: 'all', q: '', acct: '', cat: '', scope });
  assert.deepEqual(rows.filter(row => matchesTransaction(row, state('all'))).map(row => row.id), ['in', 'out', 'xfer', 'off', 'usd']);
  assert.deepEqual(rows.filter(row => matchesTransaction(row, state('on'))).map(row => row.id), ['in', 'out', 'xfer', 'usd']);
  assert.deepEqual(rows.filter(row => matchesTransaction(row, state('off'))).map(row => row.id), ['off']);
});

test('sortLabels remove somente emoji real e preserva a primeira palavra', () => {
  assert.deepEqual(
    sortLabels(['Zebra mensal', '🏠 Moradia', 'Alimentação fora']),
    ['Alimentação fora', '🏠 Moradia', 'Zebra mensal'],
  );
});

test('categoryEmoji extrai o cluster emoji do início do nome', () => {
  assert.equal(categoryEmoji('🚕 Transporte Urbano e Apps'), '🚕');
  assert.equal(categoryEmoji('🏠 Moradia'), '🏠');
  assert.equal(categoryEmoji('👨‍👩‍👧 Família'), '👨‍👩‍👧');
  assert.equal(categoryEmoji('🇧🇷 Brasil'), '🇧🇷');
  assert.equal(categoryEmoji('1️⃣ Contas'), '1️⃣');
  assert.equal(categoryEmoji('👩🏽‍⚕️ Saúde'), '👩🏽‍⚕️');
});

test('categoryEmoji: sem prefixo emoji devolve vazio — não há placeholder', () => {
  assert.equal(categoryEmoji('Mercado'), '');
  assert.equal(categoryEmoji(''), '');
  assert.equal(categoryEmoji(null), '');
  assert.equal(categoryEmoji(undefined), '');
});

test('categoryText: nome sem o cluster emoji inicial, para o .ico-txt do Dashboard', () => {
  assert.equal(categoryText('🚕 Transporte Urbano e Apps'), 'Transporte Urbano e Apps');
  assert.equal(categoryText('👨‍👩‍👧 Família'), 'Família');
  assert.equal(categoryText('🇧🇷 Brasil'), 'Brasil');
  assert.equal(categoryText('1️⃣ Contas'), 'Contas');
  assert.equal(categoryText('👩🏽‍⚕️ Saúde'), 'Saúde');
  assert.equal(categoryText('🏠 '), '');
  assert.equal(categoryText('Mercado'), 'Mercado');
  assert.equal(categoryText(null), '');
});

test('aggregate e sortLabels não alteram suas entradas', () => {
  const transactions = rows.map(row => ({ ...row }));
  const originalTransactions = rows.map(row => ({ ...row }));
  const labels = ['Zebra mensal', '🏠 Moradia', 'Alimentação fora'];
  const originalLabels = labels.slice();

  aggregate(transactions);
  sortLabels(labels);

  assert.deepEqual(transactions, originalTransactions);
  assert.deepEqual(labels, originalLabels);
});

test('transferLabel descreve origem e destino sem seta ambígua', () => {
  assert.equal(transferLabel({ amount: 100, transferAccount: 'Reserva' }), 'de Reserva');
  assert.equal(transferLabel({ amount: -100, transferAccount: 'Reserva' }), 'para Reserva');
  assert.equal(transferLabel({ amount: 0, transferAccount: 'Reserva' }), 'com Reserva');
});

// ─── RECORTE DE DATA (deep link do e-mail) ───────────────────────────────────
// O Resumo diário e o semanal falam de um dia e de uma semana; o link levava à
// página, que sempre abria no mês. O parser é a fronteira entre uma URL que
// qualquer um digita e o estado da tela: tudo que não for um intervalo válido
// cai no mês, sem erro na cara de quem clicou num e-mail de meses atrás.

test('parseDateRange: intervalo completo vira recorte inclusivo', () => {
  assert.deepEqual(parseDateRange('?de=2026-09-13&ate=2026-09-19'),
    { de: '2026-09-13', ate: '2026-09-19' });
});

test('parseDateRange: "de" sozinho é um dia só', () => {
  assert.deepEqual(parseDateRange('?de=2026-09-16'), { de: '2026-09-16', ate: '2026-09-16' });
});

test('parseDateRange: o que não é intervalo válido devolve null', () => {
  const casos = [
    ['', 'sem query'],
    ['?month=2026-09', 'outro parâmetro'],
    ['?de=ontem', 'texto no lugar de data'],
    ['?de=2026-9-1', 'sem zero à esquerda'],
    ['?de=2026-02-31', 'data que não existe'],
    ['?de=2026-09-19&ate=2026-09-13', 'fim antes do começo'],
    ['?ate=2026-09-19', 'fim sem começo'],
    ['?de=2026-01-01&ate=2026-12-31', 'janela maior que 92 dias'],
  ];
  for (const [search, motivo] of casos) {
    assert.equal(parseDateRange(search), null, `${motivo}: ${search}`);
  }
});

test('parseDateRange: 92 dias é o teto, e ele é inclusivo', () => {
  assert.ok(parseDateRange('?de=2026-01-01&ate=2026-04-02'), '92 dias passa');
  assert.equal(parseDateRange('?de=2026-01-01&ate=2026-04-03'), null, '93 dias não');
});

test('monthsInRange: um mês, ou os dois que a semana cruza', () => {
  assert.deepEqual(monthsInRange({ de: '2026-09-13', ate: '2026-09-19' }), ['2026-09']);
  assert.deepEqual(monthsInRange({ de: '2026-09-27', ate: '2026-10-03' }), ['2026-09', '2026-10']);
  assert.deepEqual(monthsInRange({ de: '2026-12-28', ate: '2027-01-03' }), ['2026-12', '2027-01']);
});

test('matchesTransaction: o recorte de data filtra, e sem recorte nada muda', () => {
  const state = { kind: 'all', q: '', acct: '', cat: '', scope: 'all' };
  const dentro = { date: '2026-09-15', amount: -100, accountName: 'Conta D' };
  const antes  = { date: '2026-09-12', amount: -100, accountName: 'Conta D' };
  const depois = { date: '2026-09-20', amount: -100, accountName: 'Conta D' };
  const comRecorte = { ...state, de: '2026-09-13', ate: '2026-09-19' };

  assert.equal(matchesTransaction(dentro, comRecorte), true);
  assert.equal(matchesTransaction(antes, comRecorte), false);
  assert.equal(matchesTransaction(depois, comRecorte), false);
  // As bordas são inclusivas: o dia do "de" e o do "ate" entram.
  assert.equal(matchesTransaction({ ...dentro, date: '2026-09-13' }, comRecorte), true);
  assert.equal(matchesTransaction({ ...dentro, date: '2026-09-19' }, comRecorte), true);

  for (const t of [dentro, antes, depois]) assert.equal(matchesTransaction(t, state), true);
});

test('reconcileFilters preserva o recorte de data', () => {
  const out = reconcileFilters(
    { kind: 'all', q: '', acct: '', cat: '', scope: 'on', de: '2026-09-13', ate: '2026-09-19' },
    [{ accountName: 'Conta D', categoryName: 'Mercado' }],
  );
  assert.equal(out.de, '2026-09-13');
  assert.equal(out.ate, '2026-09-19');
});

test('rangeLabel diz o recorte em português, sem repetir o ano', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-20T12:00:00') });
  assert.equal(rangeLabel({ de: '2026-09-13', ate: '2026-09-19' }), '13/09 a 19/09');
  assert.equal(rangeLabel({ de: '2026-09-16', ate: '2026-09-16' }), '16/09');
  assert.equal(rangeLabel(null), '');
});

// A regra de validade do intervalo vale para os DOIS caminhos: a URL do e-mail e
// o seletor da página. Uma cópia por caminho divergiria no dia em que o teto
// mudasse, e o picker aceitaria o que o link recusa.

test('normalizeRange: aprova, e o motivo da recusa é específico', () => {
  assert.deepEqual(normalizeRange('2026-09-13', '2026-09-19'),
    { ok: true, range: { de: '2026-09-13', ate: '2026-09-19' } });
  assert.deepEqual(normalizeRange('2026-09-16', ''),
    { ok: true, range: { de: '2026-09-16', ate: '2026-09-16' } }, 'sem fim é um dia só');
  assert.equal(normalizeRange('', '2026-09-19').reason, 'ausente');
  assert.equal(normalizeRange('2026-02-31', '2026-03-01').reason, 'data');
  assert.equal(normalizeRange('2026-09-19', '2026-09-13').reason, 'ordem');
  assert.equal(normalizeRange('2026-01-01', '2026-04-03').reason, 'janela');
  assert.equal(normalizeRange('2026-01-01', '2026-04-02').ok, true, '92 dias ainda passa');
});

test('parseDateRange usa normalizeRange — uma regra, dois caminhos', () => {
  // A prova de que não há segunda cópia: o que a regra recusa, a URL recusa.
  for (const [de, ate] of [['2026-09-19', '2026-09-13'], ['2026-02-31', '2026-03-01'], ['2026-01-01', '2026-12-31']]) {
    assert.equal(normalizeRange(de, ate).ok, false);
    assert.equal(parseDateRange(`?de=${de}&ate=${ate}`), null, `${de}..${ate}`);
  }
});

test('rangeRejection fala com quem escolheu a data, não com o código', () => {
  assert.match(rangeRejection('ordem'), /final vem antes/);
  assert.match(rangeRejection('janela'), /92 dias/);
  assert.match(rangeRejection('data'), /inválida/i);
  assert.match(rangeRejection('ausente'), /Escolha/);
});

test('hiddenFilterCount conta só filtros do painel fora do repouso', () => {
  const rest = { kind: 'all', q: '', acct: '', cat: '', scope: 'on', de: '', ate: '' };
  assert.equal(hiddenFilterCount(rest), 0);
  // A busca fica sempre à vista e o recorte de data tem faixa própria: nenhum dos dois é escondido.
  assert.equal(hiddenFilterCount({ ...rest, q: 'padaria', de: '2026-09-01', ate: '2026-09-07' }), 0);
  assert.equal(hiddenFilterCount({ ...rest, kind: 'out' }), 1);
  // "Todos os escopos" sai do repouso "No orçamento" — conta, como "Fora do orçamento".
  assert.equal(hiddenFilterCount({ ...rest, scope: 'all' }), 1);
  assert.equal(hiddenFilterCount({ ...rest, scope: 'off' }), 1);
  assert.equal(hiddenFilterCount({ kind: 'xfer', q: '', acct: 'Conta B', cat: 'Mercado', scope: 'off' }), 4);
});

test('sameReviewCounts: só contagem conhecida e idêntica é "a mesma"', () => {
  assert.equal(sameReviewCounts({ category: 2, payee: 0 }, { category: 2, payee: 0 }), true);
  assert.equal(sameReviewCounts({ category: 2, payee: 0 }, { category: 3, payee: 0 }), false);
  assert.equal(sameReviewCounts({ category: 2, payee: 0 }, { category: 2, payee: 1 }), false);
  // null = outro mês, falha ou payload antigo do cache: a página volta a perguntar.
  assert.equal(sameReviewCounts(null, null), false);
  assert.equal(sameReviewCounts(undefined, { category: 0, payee: 0 }), false);
});

test('applyEditOverrides mantém a categoria gravada sobre payload velho e solta a confirmada', () => {
  const stale = [
    { id: 'a', categoryId: 'cat-velha', categoryName: '🛒 Mercado', amount: -100 },
    { id: 'b', categoryId: 'cat-x', categoryName: 'X', amount: -200 },
  ];
  const overrides = new Map([['a', { categoryId: 'cat-nova', categoryName: '🍽️ Restaurante' }]]);

  const shown = applyEditOverrides(stale, overrides);
  assert.deepEqual(shown[0], { id: 'a', categoryId: 'cat-nova', categoryName: '🍽️ Restaurante', amount: -100 });
  assert.equal(shown[1], stale[1], 'linha sem troca passa intacta');
  assert.equal(stale[0].categoryId, 'cat-velha', 'não muta o payload');
  assert.equal(overrides.size, 1, 'payload velho não confirma a troca');

  const fresh = [{ id: 'a', categoryId: 'cat-nova', categoryName: '🍽️ Restaurante', amount: -100 }];
  assert.equal(applyEditOverrides(fresh, overrides)[0], fresh[0]);
  assert.equal(overrides.size, 0, 'payload que confirma a troca a encerra');
});

test('applyEditOverrides mostra a descrição gravada e solta cada campo quando o payload o confirma', () => {
  const stale = [{
    id: 'a', notes: 'PIX ENVIADO 123', description: 'PIX ENVIADO 123',
    categoryId: 'cat-velha', categoryName: '🛒 Mercado',
  }];
  const overrides = new Map([['a', { notes: 'Padaria', categoryId: 'cat-nova', categoryName: '🍽️ Restaurante' }]]);

  const shown = applyEditOverrides(stale, overrides)[0];
  assert.equal(shown.description, 'Padaria', 'a descrição exibida é a nota gravada');
  assert.equal(shown.notes, 'Padaria');
  assert.equal(shown.categoryName, '🍽️ Restaurante');
  assert.equal(stale[0].description, 'PIX ENVIADO 123', 'não muta o payload');

  // Payload que confirma só a categoria: a nota continua pendente.
  const halfway = [{ ...stale[0], categoryId: 'cat-nova', categoryName: '🍽️ Restaurante' }];
  assert.equal(applyEditOverrides(halfway, overrides)[0].description, 'Padaria');
  assert.deepEqual(overrides.get('a'), { notes: 'Padaria' });

  const fresh = [{ ...halfway[0], notes: 'Padaria', description: 'Padaria' }];
  assert.equal(applyEditOverrides(fresh, overrides)[0], fresh[0]);
  assert.equal(overrides.size, 0, 'payload que confirma tudo encerra a edição');
});

test('applyEditOverrides mostra texto/tags gravados e solta os três juntos na confirmação', () => {
  const stale = [{ id: 'a', notes: 'café #viagem', description: 'café #viagem',
    descriptionText: 'café', tags: ['viagem'] }];
  const overrides = new Map([['a', {
    notes: 'padaria #viagem', descriptionText: 'padaria', tags: ['viagem'],
  }]]);
  const shown = applyEditOverrides(stale, overrides)[0];
  assert.equal(shown.descriptionText, 'padaria');
  assert.deepEqual(shown.tags, ['viagem']);
  assert.deepEqual(overrides.get('a'), { notes: 'padaria #viagem', descriptionText: 'padaria', tags: ['viagem'] });

  const fresh = [{ ...stale[0], notes: 'padaria #viagem', descriptionText: 'padaria' }];
  assert.equal(applyEditOverrides(fresh, overrides)[0], fresh[0]);
  assert.equal(overrides.size, 0, 'a nota confirmada encerra texto e tags juntos');
});

test('applyEditOverrides mostra o favorecido gravado e o solta quando o payload confirma o ID', () => {
  const stale = [{ id: 'a', payeeId: null, payeeName: '', amount: -100 }];
  const overrides = new Map([['a', { payeeId: 'pay-padaria', payeeName: 'Padaria Estrela' }]]);

  const shown = applyEditOverrides(stale, overrides)[0];
  assert.equal(shown.payeeName, 'Padaria Estrela');
  assert.equal(shown.payeeId, 'pay-padaria');
  assert.equal(stale[0].payeeName, '', 'não muta o payload');
  assert.equal(overrides.size, 1, 'payload velho não confirma a troca');

  const fresh = [{ id: 'a', payeeId: 'pay-padaria', payeeName: 'Padaria Estrela', amount: -100 }];
  assert.equal(applyEditOverrides(fresh, overrides)[0], fresh[0]);
  assert.equal(overrides.size, 0, 'payload que confirma o ID encerra a edição');
});

const manyRows = Array.from({ length: 7 }, (_, i) => ({
  id: `p${i}`, date: i < 3 ? '2026-09-10' : i < 5 ? '2026-09-09' : '2026-09-08',
}));

test('paginateByDay ordena por dia decrescente e repete o dia que atravessa a página', () => {
  const first = paginateByDay(manyRows, 0, 4);
  assert.deepEqual(first.days.map(day => [day.date, day.rows.map(row => row.id)]),
    [['2026-09-10', ['p0', 'p1', 'p2']], ['2026-09-09', ['p3']]]);
  assert.equal(first.days[1].all.length, 2, 'o total do dia continua do dia inteiro');
  const second = paginateByDay(manyRows, 1, 4);
  assert.deepEqual(second.days.map(day => [day.date, day.rows.map(row => row.id)]),
    [['2026-09-09', ['p4']], ['2026-09-08', ['p5', 'p6']]]);
  assert.deepEqual([first.from, first.to, first.total, first.pageCount], [1, 4, 7, 2]);
  assert.deepEqual([second.from, second.to], [5, 7]);
});

test('paginateByDay desempata o dia por sortOrder e id, qualquer que seja a ordem de entrada', () => {
  const rows = [
    { id: 'a', date: '2026-09-10', sortOrder: 1 }, { id: 'c', date: '2026-09-10', sortOrder: 5 },
    { id: 'b', date: '2026-09-10', sortOrder: 5 }, { id: 'd', date: '2026-09-10', sortOrder: 5 },
  ];
  const expected = ['d', 'c', 'b', 'a'];
  for (const input of [rows, [...rows].reverse()]) {
    assert.deepEqual(paginateByDay(input, 0, 10).days[0].rows.map(row => row.id), expected);
  }
  const split = [paginateByDay(rows, 0, 2), paginateByDay([...rows].reverse(), 1, 2)];
  assert.deepEqual(split[0].days[0].rows.map(row => row.id), ['d', 'c']);
  assert.deepEqual(split[1].days[0].rows.map(row => row.id), ['b', 'a']);
});

test('paginateByDay ajusta página fora do intervalo e aceita lista vazia', () => {
  assert.equal(paginateByDay(manyRows, 9, 4).page, 1);
  assert.equal(paginateByDay(manyRows, -3, 4).page, 0);
  const empty = paginateByDay([], 2, 4);
  assert.deepEqual([empty.days.length, empty.page, empty.pageCount, empty.from, empty.to, empty.total],
    [0, 0, 1, 0, 0, 0]);
});

test('papel de cor do lançamento: transferência é neutra, receita val-pos e despesa val-out', () => {
  assert.equal(flowValueClass(-123456), 'val-out');
  assert.equal(flowValueClass(1), 'val-pos');
  assert.equal(flowValueClass(0), 'val-pos', 'zero mantém o papel que já tinha');
  assert.equal(flowValueClass(-500, { transfer: true }), '');
  assert.equal(flowValueClass(500, { transfer: true }), '');
  assert.equal(rowValueClass({ amount: 500, flowKind: 'receita' }), 'val-pos');
  assert.equal(rowValueClass({ amount: -500, flowKind: 'despesa' }), 'val-out');
  assert.equal(rowValueClass({ amount: 500, flowKind: 'interna' }), '', 'transferência interna');
  assert.equal(rowValueClass({ amount: -500, flowKind: 'interna' }), '');
  assert.equal(rowValueClass({ amount: 500, flowKind: 'transferencia' }), '', 'transferência externa');
  assert.equal(rowValueClass({ amount: -500, transferAccount: 'Poupança' }), '');
  assert.equal(rowValueClass({ amount: 500, flowKind: 'fora' }), 'val-pos', 'fora segue o sinal');
  assert.equal(rowValueClass({ amount: -500, flowKind: 'fora' }), 'val-out');
  assert.equal(rowValueClass({ amount: 0, flowKind: 'interna' }), '');
  assert.equal(isTransferRow(null), false);
  assert.equal(isTransferRow({ transferAccount: '' }), false);
  assert.equal(isTransferRow({ transfer: true }), true, 'linha da Agenda marcada como transferência');
  assert.equal(isTransferRow({ transfer: false }), false);
  // nunca o papel de alerta
  for (const v of [-1, 0, 1]) assert.notEqual(flowValueClass(v), 'val-neg');
});

test('signedValueClass: saldo segue o sinal e o desvio (gap) inverte a leitura', () => {
  assert.equal(signedValueClass(100), 'val-pos');
  assert.equal(signedValueClass(0), 'val-pos', 'zero é saldo não negativo');
  assert.equal(signedValueClass(-1), 'val-neg');
  assert.equal(signedValueClass(-1, { kind: 'balance' }), 'val-neg');
  assert.equal(signedValueClass(5, { kind: 'gap' }), 'val-neg', 'gap positivo é risco');
  assert.equal(signedValueClass(-5, { kind: 'gap' }), 'val-pos', 'gap negativo é folga');
  assert.equal(signedValueClass(0, { kind: 'gap' }), '', 'gap zero fica sem cor');
  for (const v of [-3, 0, 3]) assert.notEqual(signedValueClass(v), 'val-out', 'val-out é só de lançamento');
});

test('largestExpense só considera despesa: estorno de receita não ganha o selo', () => {
  const estorno = { id: 'estorno', date: '2026-09-10', amount: -100000, currency: 'BRL', offBudget: false,
    transferAccount: null, accountName: 'Conta Corrente A', description: 'Estorno salário', flowKind: 'receita' };
  const result = aggregate([...rows, estorno]);
  assert.equal(result.largestExpense.id, 'out');
  assert.equal(result.totalOut, -125000, 'os totais seguem somando toda saída');
  assert.equal(aggregate([rows[0], estorno]).largestExpense, null);
});

test('filtro Transferências deixa de fora conta encerrada (fora do perímetro de caixa)', () => {
  const encerrada = { id: 'closed', date: '2026-09-11', amount: -100, currency: 'BRL', offBudget: false, accountClosed: true,
    transferAccount: 'Reserva', accountName: 'Antiga', description: 'Ajuste', flowKind: 'fora' };
  const state = { kind: 'xfer', scope: 'on', q: '', acct: '', cat: '' };
  assert.equal(matchesTransaction(encerrada, state), false);
  assert.equal(matchesTransaction(rows[2], state), true);
  assert.equal(matchesTransaction(encerrada, { ...state, kind: '' }), true, 'a linha segue visível na lista');
});

test('pagamento de dívida classificado como despesa é saída, não transferência', () => {
  const pagamento = { id: 'divida', amount: -45000, transferAccount: 'Empréstimo Fictício', flowKind: 'despesa' };
  const state = kind => ({ kind, q: '', acct: '', cat: '' });
  assert.equal(matchesTransaction(pagamento, state('out')), true);
  assert.equal(matchesTransaction(pagamento, state('xfer')), false);
  assert.equal(isTransferRow(pagamento), false);
  assert.equal(rowValueClass(pagamento), 'val-out');
});
