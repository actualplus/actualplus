'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  buildNewTxnsNotification, NEW_TXNS_MAX_LINES,
  buildAlertNotifications, buildAlertNotification,
} = require('../integrations/notify.js');
const { buildPushPayload, fitPushBody } = require('../integrations/webpush/index.js');

/** @param {Partial<{account:string,amount:number,notes:string,date:string,id:string}>} over */
const txn = (over = {}) => ({
  id: 't1', account: 'Conta B', amount: -3290, notes: 'Uber', date: '2026-08-10', ...over,
});

// ─── VAZIO ───────────────────────────────────────────────────────────────────

// O número no ícone significa UMA coisa: contas atrasadas. Transação nova é
// informação, não pendência — se entrasse na conta, o badge passaria a significar
// duas coisas e nenhuma delas com clareza. Quem leva `badge` é só o alerta
// (ver tests/webpush-alert-routing.test.js).
test('notificação de transações novas não carrega badge', () => {
  const n = buildNewTxnsNotification([txn(), txn()]);
  assert.ok(n, 'a notificação existe');
  assert.equal('badge' in n, false, 'transação nova não pode badgear o ícone');
});

test('sem transações não há notificação', () => {
  assert.equal(buildNewTxnsNotification([]), null);
  assert.equal(buildNewTxnsNotification(null), null);
});

// ─── TÍTULO ──────────────────────────────────────────────────────────────────

// Com UMA transação a contagem não é notícia — o lançamento é. Contar até um no
// título gastaria a linha mais visível da notificação, e o corpo ficaria com o
// único fato que importa.
test('uma transação: o título é o lançamento, o corpo é a conta', () => {
  const { title, body } = buildNewTxnsNotification([txn()]);
  assert.equal(title, 'Uber -R$ 32,90');
  assert.equal(body, 'Conta B');
  assert.doesNotMatch(title, /transação|transações/);
});

// O `🆕` virava um badge "NEW" no iOS, ocupando o começo do título para afirmar
// o que a notificação já é. Nos alertas o emoji fica, porque lá codifica severidade.
test('nenhum título de transação carrega emoji decorativo', () => {
  const um     = buildNewTxnsNotification([txn()]);
  const varias = buildNewTxnsNotification([txn({ id: 'a' }), txn({ id: 'b' })]);
  const discreto = buildNewTxnsNotification([txn()], { detail: 'discreet' });
  for (const n of [um, varias, discreto]) {
    assert.doesNotMatch(n.title, /🆕/u, `título com emoji: ${n.title}`);
  }
});

test('despesa e receita do mesmo valor não podem sair idênticas', () => {
  const gasto   = buildNewTxnsNotification([txn({ notes: 'X', amount: -5000 })]).title;
  const receita = buildNewTxnsNotification([txn({ notes: 'X', amount: 5000 })]).title;
  assert.notEqual(gasto, receita);
});

test('uma transação sem descrição: o título cai para o valor', () => {
  assert.equal(buildNewTxnsNotification([txn({ notes: '' })]).title, '-R$ 32,90');
  assert.equal(buildNewTxnsNotification([txn({ notes: '   ' })]).title, '-R$ 32,90');
});

test('várias transações: plural e total líquido assinado', () => {
  const { title } = buildNewTxnsNotification([
    txn({ id: 'a', amount: -3290 }),
    txn({ id: 'b', amount: -1850 }),
  ]);
  // O total vem primeiro: é o que o iOS corta quando fica no fim do título.
  assert.equal(title, '-R$ 51,40 · 2 transações');
});

test('receita maior que despesa deixa o total positivo, com sinal explícito', () => {
  // O total é líquido: um salário no lote não pode virar "saída" por omissão.
  const { title } = buildNewTxnsNotification([
    txn({ id: 'a', amount: -3290, notes: 'Uber' }),
    txn({ id: 'b', amount: 840000, notes: 'Salário', account: 'Itaú' }),
  ]);
  assert.match(title, /\+R\$ 8\.367,10/);
});

test('total zerado ainda aparece, com sinal de positivo', () => {
  const { title } = buildNewTxnsNotification([
    txn({ id: 'a', amount: -5000 }),
    txn({ id: 'b', amount: 5000 }),
  ]);
  assert.match(title, /\+R\$ 0,00/);
});

// ─── MOEDA ───────────────────────────────────────────────────────────────────

test('conta USD fica fora do total em BRL', () => {
  // Somar moedas diferentes não tem significado (mesma regra de totalNetWorthBRL).
  const { title } = buildNewTxnsNotification([
    txn({ id: 'a', amount: -3290, account: 'Conta B' }),
    txn({ id: 'b', amount: -10000, account: 'Cartão Dólar USD' }),
  ]);
  assert.match(title, /2 transações/);
  assert.match(title, /-R\$ 32,90/);
  assert.doesNotMatch(title, /132,90/);
});

test('só transações USD: título sem total, nunca um total em R$ errado', () => {
  const { title } = buildNewTxnsNotification([
    txn({ id: 'a', account: 'Cartão Dólar USD', amount: -10000 }),
    txn({ id: 'b', account: 'Cartão Dólar USD', amount: -2000 }),
  ]);
  assert.match(title, /2 transações novas/);
  assert.doesNotMatch(title, /R\$/);
});

test('conta USD é formatada em dólar, no título e na linha', () => {
  const um = buildNewTxnsNotification([txn({ account: 'Cartão Dólar USD', amount: -10000 })]);
  assert.equal(um.title, 'Uber -$100.00');
  assert.doesNotMatch(um.title, /R\$/);

  const { body } = buildNewTxnsNotification([
    txn({ id: 'a', account: 'Cartão Dólar USD', amount: -10000 }),
    txn({ id: 'b', account: 'Conta B', amount: -3290 }),
  ]);
  assert.match(body, /-\$100\.00/);
});

// ─── CORPO ───────────────────────────────────────────────────────────────────

// A partir de duas transações o corpo volta a ser uma lista, e aí cada linha
// precisa se apresentar inteira: descrição, valor assinado e conta.
test('com várias, a linha traz descrição, valor assinado e conta', () => {
  const { body } = buildNewTxnsNotification([
    txn({ id: 'a' }),
    txn({ id: 'b', notes: 'Salário', amount: 840000, account: 'Itaú' }),
  ]);
  const linhas = body.split('\n');
  assert.ok(linhas.includes('Uber -R$ 32,90 · Conta B'), body);
  // Sem cor disponível numa notificação, o sinal é a única coisa que distingue
  // um salário recebido de um gasto do mesmo tamanho.
  assert.ok(linhas.includes('Salário +R$ 8.400,00 · Itaú'), body);
});

test('com várias e sem descrição, a linha cai para valor + conta', () => {
  const { body } = buildNewTxnsNotification([
    txn({ id: 'a', notes: '' }),
    txn({ id: 'b', notes: '   ', amount: -1000 }),
  ]);
  assert.deepEqual(body.split('\n'), ['-R$ 32,90 · Conta B', '-R$ 10,00 · Conta B']);
});

test('maiores valores primeiro, independentemente do sinal', () => {
  const { body } = buildNewTxnsNotification([
    txn({ id: 'a', amount: -1000,  notes: 'Pequeno' }),
    txn({ id: 'b', amount: 900000, notes: 'Salário' }),
    txn({ id: 'c', amount: -50000, notes: 'Médio' }),
  ]);
  assert.deepEqual(body.split('\n').map(l => l.split(' ')[0]), ['Salário', 'Médio', 'Pequeno']);
});

test(`acima de ${NEW_TXNS_MAX_LINES} linhas, o resto vira "e mais N"`, () => {
  const many = Array.from({ length: 9 }, (_, i) =>
    txn({ id: `t${i}`, amount: -(i + 1) * 1000, notes: `Compra ${i}` }));
  const { body } = buildNewTxnsNotification(many);
  const lines = body.split('\n');

  assert.equal(lines.length, NEW_TXNS_MAX_LINES + 1);
  assert.equal(lines[lines.length - 1], `e mais ${9 - NEW_TXNS_MAX_LINES}`);
});

test('exatamente no limite não ganha sufixo', () => {
  const exact = Array.from({ length: NEW_TXNS_MAX_LINES }, (_, i) =>
    txn({ id: `t${i}`, notes: `Compra ${i}` }));
  assert.doesNotMatch(buildNewTxnsNotification(exact).body, /e mais/);
});

// ─── DESTINO E AGRUPAMENTO ───────────────────────────────────────────────────

test('o toque leva para Transações', () => {
  assert.equal(buildNewTxnsNotification([txn()]).path, '/transacoes');
});

test('tag fixa: um sync novo substitui a notificação anterior em vez de empilhar', () => {
  const a = buildNewTxnsNotification([txn({ id: 'a' })]);
  const b = buildNewTxnsNotification([txn({ id: 'b', notes: 'Outra' })]);
  assert.equal(a.tag, b.tag);
});

// ─── MODO DISCRETO ───────────────────────────────────────────────────────────

test('discreet: só a contagem, sem valor, sem payee, sem conta', () => {
  const { title, body } = buildNewTxnsNotification([
    txn({ id: 'a', notes: 'Farmácia Sensível', amount: -19990, account: 'Conta B' }),
    txn({ id: 'b', notes: 'Salário', amount: 840000, account: 'Itaú' }),
  ], { detail: 'discreet' });

  const tudo = title + '\n' + body;
  assert.match(title, /2 transações novas/);
  for (const vazado of ['199,90', '8.400', 'Farmácia', 'Salário', 'Conta B', 'Itaú'])
    assert.doesNotMatch(tudo, new RegExp(vazado), `vazou na tela bloqueada: ${vazado}`);
});

test('discreet: mantém destino e tag', () => {
  const n = buildNewTxnsNotification([txn()], { detail: 'discreet' });
  assert.equal(n.path, '/transacoes');
  assert.equal(n.tag, buildNewTxnsNotification([txn()]).tag);
});

test('discreet: singular também', () => {
  assert.match(buildNewTxnsNotification([txn()], { detail: 'discreet' }).title, /1 transação nova/);
});

// ─── LIMITE DE PAYLOAD ───────────────────────────────────────────────────────

test('lote grande cabe folgado no teto de 4079 bytes do payload cifrado', () => {
  const many = Array.from({ length: 200 }, (_, i) =>
    txn({ id: `t${i}`, amount: -(i + 1) * 997, notes: `Estabelecimento com nome longo ${i}` }));
  const payload = JSON.stringify(buildNewTxnsNotification(many));
  assert.ok(Buffer.byteLength(payload) < 4079, `payload de ${Buffer.byteLength(payload)} bytes`);
});

// Medido no aparelho: o iOS corta o título por volta de 31 caracteres. Com a
// contagem na frente, "3 transações novas · +R$ 12.350,67" saía como
// "…+R$ 12.35…" — sumia justamente o número que a contagem não diz.
test('o total cabe no título mesmo com valor de cinco dígitos', () => {
  const { title } = buildNewTxnsNotification([
    txn({ id: 'a', notes: 'Salário', amount: 1300000, account: 'Conta A' }),
    txn({ id: 'b', notes: 'Pix', amount: -35000 }),
    txn({ id: 'c', notes: 'Mercado', amount: -29933 }),
  ]);
  assert.equal(title, '+R$ 12.350,67 · 3 transações');
  assert.ok([...title].length <= 31, `título com ${[...title].length} caracteres: ${title}`);
});

// Na lista de vários alertas cada linha precisa caber em uma; a versão com os
// dois valores quebrava em duas e comia a linha de outro alerta.
test('cheque especial: linha curta na lista, valores inteiros no alerta único', () => {
  const ctx = {
    overdueSchedules:  [{ name: 'Condomínio', daysLate: 3, amount: -88132 }],
    overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 0.87, balance: -870000, limit: 1000000 }],
  };
  const { body: lista } = require('../integrations/notify.js').buildAlertNotification(ctx);
  const linhaCE = lista.split('\n').find(l => l.includes('Conta A'));
  assert.equal(linhaCE, '🚨 Conta A: cheque especial em 87%');
  assert.ok([...linhaCE].length <= 38, `linha com ${[...linhaCE].length} caracteres`);

  const { body: unico } = require('../integrations/notify.js').buildAlertNotification({
    overdraftAccounts: ctx.overdraftAccounts,
  });
  assert.equal(unico, 'Conta A: R$ 8.700,00 de R$ 10.000,00');
});

// ─── LARGURA DE CADA LINHA ───────────────────────────────────────────────────
// O teto de 38 caracteres foi medido no aparelho (webpush-probe.js). Cada push de
// TIPO (e a lista agregada do fallback) tem que caber: linha que quebra come a
// linha seguinte. Em valores normais só o rótulo trunca; se o próprio sufixo
// exceder o teto, a linha inteira precisa respeitar o limite físico.
test('cada push de tipo e a lista agregada cabem em 38 caracteres', () => {
  const LONGO = 'Dívida Imobiliária Exemplo';
  const ctx = {
    overdueSchedules:  [{ name: LONGO, daysLate: 12, amount: -1234567 }],
    overdraftAccounts: [{ name: LONGO, tier: 'critico', pct: 0.87, balance: -870000, limit: 1000000 }],
    revolvingCards:    [{ name: LONGO, amount: 777700, dueDate: '2026-09-10' }],
    negativeAccounts:  [{ name: LONGO, balance: -1528369 }],
    atypicalTxns:      [{ id: 't', category: LONGO, amount: 1234567, median: 9000, ratio: 12.3 }],
    staleDebts:        [{ id: 'd', rotulo: LONGO, lastEntryDate: '2026-07-10', daysSince: 365 }],
  };
  const bodies = [
    ...buildAlertNotifications(ctx).map(n => n.body),
    buildAlertNotification(ctx).body,
  ];
  assert.equal(bodies.length, 7, 'seis tipos + a lista agregada');
  for (const body of bodies)
    for (const line of body.split('\n')) {
      assert.ok([...line].length <= 38, `linha com ${[...line].length}: ${line}`);
      assert.match(line, /\d/, `linha sem número: ${line}`);
    }
});

// Rótulo cortado logo depois de um espaço não deixa "Parcelada …": o espaço
// antes da reticência não é informação.
test('rótulo truncado não deixa espaço antes da reticência', () => {
  const [{ body }] = buildAlertNotifications({
    overdueSchedules: [{ name: 'Fatura Parcelada Cartão', daysLate: 12, amount: -250000 }],
  });
  assert.match(body, /^Fatura Parcelada… — R\$.2\.500,00 · 12d$/);
});

// O iOS mostra no máximo 256 caracteres do corpo e corta o resto calado, sem
// reticência (medido em 26/09/2026: oito atrasados, 259 caracteres, a última
// linha terminou em "R$ 350,00 ·"). O corpo leva só linhas inteiras e fecha com
// "e mais N", que avisa que a lista continua no app.
const ATRASADOS = [
  ['Água e esgoto', 60000, 19], ['Energia elétrica', 60000, 19], ['Condomínio', 88132, 16],
  ['Fatura Parcelada Cartão', 250000, 12], ['Plano da Academia - Ginástica', 60000, 11],
  ['Plano de Saúde Familiar', 180000, 1], ['Formatura da Escola', 48780, 1],
  ['Mesada', 35000, 1],
].map(([name, amount, daysLate]) => ({ name, amount: -amount, daysLate }));

// O que chega ao aparelho é o payload: o teto vale ali, para todo push.
const pushed = n => buildPushPayload(n, { publicUrl: 'https://app.example' });

test('corpo de push cabe em 256 caracteres, com "e mais N" no lugar do que não cabe', () => {
  const muitos = [...ATRASADOS, ...ATRASADOS];
  const [alerta] = buildAlertNotifications({ overdueSchedules: muitos });
  const casos = [
    { body: pushed(alerta).notification.body, total: muitos.length },
    { body: pushed(alerta).body, total: muitos.length },
    // Fallback Pushover: não passa pelo payload, aplica o teto por conta própria.
    { body: buildAlertNotification({ overdueSchedules: muitos, negativeAccounts: [{ name: 'Conta D', balance: -50000 }] }).body,
      total: muitos.length + 1 },
  ];
  for (const { body, total } of casos) {
    assert.ok(body.length <= 256, `corpo com ${body.length}`);
    const lines = body.split('\n');
    const hidden = Number(lines.at(-1).match(/^e mais (\d+)$/)?.[1]);
    assert.ok(hidden > 0, `sem "e mais N": ${lines.at(-1)}`);
    assert.equal(lines.length - 1 + hidden, total, 'toda linha omitida entra na contagem');
  }
});

test('corpo que cabe em 256 sai inteiro, sem "e mais"', () => {
  const [alerta] = buildAlertNotifications({ overdueSchedules: ATRASADOS.slice(0, 7) });
  const { body } = pushed(alerta).notification;
  assert.equal(body, alerta.body);
  assert.equal(body.split('\n').length, 7);
});

test('corpo de uma linha só, longo demais, termina em reticência dentro do teto', () => {
  const body = fitPushBody('🔴'.repeat(200));
  assert.ok(body.length <= 256, `corpo com ${body.length}`);
  assert.ok(body.endsWith('…'));
  assert.doesNotMatch(body, /[\uD800-\uDBFF]…$/, 'emoji partido ao meio');
});

// A linha de transação nova segue a mesma largura: quem trunca é a descrição.
test('linha de transação nova cabe em 38, com valor e conta inteiros', () => {
  const n = buildNewTxnsNotification([
    txn({ id: 'a', notes: 'Pagamento de fatura do cartão de crédito', amount: -1234567, account: 'Cartão Visa A' }),
    txn({ id: 'b', notes: 'Pix', amount: -35000 }),
  ]);
  const [linha] = n.body.split('\n');
  assert.ok([...linha].length <= 38, `linha com ${[...linha].length}: ${linha}`);
  assert.match(linha, /^Pag.*… -R\$.12\.345,67 · Cartão Visa A$/);
});

test('linha do alerta de mercado cabe em 38', () => {
  const out = buildAlertNotifications({ macroAlerts: [{ id: 'inpc12:9.99', text: 'INPC 12m em 9,99% (teto 4,5%)' }] });
  for (const line of out[0].body.split('\n')) assert.ok([...line].length <= 38, line);
});

test('valores monetários extremos também respeitam o teto físico de 38 caracteres', () => {
  const huge = 987654321098765;
  const ctx = {
    overdueSchedules:  [{ name: 'Dívida Imóvel', daysLate: 12345, amount: -huge }],
    overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 9.99, balance: -huge, limit: huge * 2 }],
    atypicalTxns:      [{ id: 't', category: 'Categoria', amount: huge, median: 1, ratio: 999999 }],
  };
  for (const notification of buildAlertNotifications(ctx))
    for (const line of notification.body.split('\n'))
      assert.ok([...line].length <= 38, `linha com ${[...line].length}: ${line}`);
});
