'use strict';
require('./_setup');

/**
 * Guarda de saldo: o razão do Actual bate com o que o banco reporta?
 *
 * O caso que originou o módulo (13/08/2026): um PIX de saída de R$ 100 na Conta Corrente A
 * nunca chegou ao razão. O `matchTransactions` do `@actual-app/api` o fundiu
 * dentro de um filho de split de 12/08 de mesmo valor, pelo fallback difuso
 * (`date ± 7 dias AND amount AND account`). Duas transações reais viraram uma
 * linha só, sem erro, sem log, sem nada na tela — o merge preserva o payee
 * existente e só reescreve a data com `sync-update-dates` ligado, que aqui é
 * `false`.
 *
 * O único sinal possível era o saldo: R$ 100 de diferença entre o extrato da
 * Pluggy (−10.100,00) e a soma do razão (−10.000,00). Estes testes travam o
 * detector — inclusive o lado que de fato prova que ele serve para alguma coisa,
 * que é ele ficar CALADO quando os números batem.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  listPluggyAccounts, checkBalanceDrift, describeBalanceDrift, describeDeferredDrift,
  deferredBalanceAccounts,
} = require('../actual/balance-check.js');
const {
  shouldSendBalanceDriftAlert, markBalanceDriftSeen, markBalanceDriftAlerted,
} = require('../lib/gates.js');
const state = require('../lib/state.js');

const HOJE = 20260817;

/**
 * Banco mínimo com o schema que a checagem consulta.
 * @param {Array<object>} contas
 * @param {Array<object>} transacoes
 */
function bancoCom(contas, transacoes = []) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (
      id TEXT, name TEXT, account_id TEXT, account_sync_source TEXT,
      offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, acct TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0
    );
  `);
  const insConta = db.prepare(`
    INSERT INTO accounts (id, name, account_id, account_sync_source, closed, tombstone)
    VALUES (@id, @name, @pluggyId, @source, @closed, @tombstone)
  `);
  for (const c of contas) {
    insConta.run({
      pluggyId: null, source: 'pluggyai', closed: 0, tombstone: 0, ...c,
    });
  }
  const insTxn = db.prepare(`
    INSERT INTO transactions (id, amount, date, acct, tombstone, isParent)
    VALUES (@id, @amount, @date, @acct, @tombstone, @isParent)
  `);
  let seq = 0;
  for (const t of transacoes) {
    insTxn.run({ id: `t${++seq}`, date: HOJE, tombstone: 0, isParent: 0, ...t });
  }
  return db;
}

/**
 * Snapshot completo da coleta compartilhada, com saldo em REAIS.
 * @param {number} reais
 * @param {string} [type]
 * @returns {PluggyAccountSnapshot}
 */
function saldoBanco(reais, type = 'BANK') {
  return {
    id: 'fixture-account', balance: reais, type, subtype: 'CHECKING_ACCOUNT',
    currencyCode: 'BRL', updatedAt: null, bankData: null, creditData: null,
  };
}

// ─── O fixture sintético ─────────────────────────────────────────────────────────────

test('o PIX absorvido aparece como divergência de exatamente R$ 100', () => {
  // O razão diverge do extrato porque um PIX de R$ 100 de saída foi fundido dentro
  // de um filho de split.
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [{ acct: 'cef', amount: -1000000 }],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-10100)]]), { db, todayInt: HOJE });
  db.close();

  assert.equal(check.available, true);
  assert.equal(check.ok, false);
  assert.equal(check.compared, 1);
  assert.equal(check.drifts.length, 1);
  assert.equal(check.drifts[0].diff, 10000, 'a diferença é R$ 100,00 em centavos');
  assert.equal(check.drifts[0].ledger, -1000000);
  assert.equal(check.drifts[0].bank, -1010000);

  // O sinal do diff precisa virar frase: razão mais rico que o banco significa
  // despesa FALTANDO no Actual, que é a direção do bug real.
  const texto = describeBalanceDrift(check).join('\n');
  assert.match(texto, /falta R\$ 100,00 de despesa no Actual/);
});

test('com o razão reparado a guarda fica calada — é o lado que a prova', () => {
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [{ acct: 'cef', amount: -1010000 }],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-10100)]]), { db, todayInt: HOJE });
  db.close();

  assert.equal(check.ok, true);
  assert.equal(check.compared, 1);
  assert.equal(check.fingerprint, null);
  assert.deepEqual(describeBalanceDrift(check), []);
});

test('a checagem publica a fotografia de TODAS as contas comparadas, inclusive as que batem', () => {
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' },
      { id: 'mp', name: 'Conta Digital', pluggyId: 'p-mp' }],
    [{ acct: 'cef', amount: -1000000 }, { acct: 'mp', amount: -7007 }],
  );
  const check = checkBalanceDrift(new Map([
    ['p-cef', saldoBanco(-10100)],
    ['p-mp', saldoBanco(-70.07)],
  ]), { db, todayInt: HOJE });
  db.close();

  assert.equal(check.rows.length, 2);
  const cef = check.rows.find(row => row.id === 'cef');
  const mp = check.rows.find(row => row.id === 'mp');
  assert.deepEqual({ kind: cef.kind, ledger: cef.ledger, bank: cef.bank, diff: cef.diff },
    { kind: 'BANK', ledger: -1000000, bank: -1010000, diff: 10000 });
  assert.deepEqual({ ledger: mp.ledger, bank: mp.bank, diff: mp.diff, deferred: mp.deferred },
    { ledger: -7007, bank: -7007, diff: 0, deferred: false });
});

test('cheque especial preserva o sinal dos dois lados', () => {
  // A Conta Corrente A vive negativa nos dois lados. Um Math.abs em qualquer deles
  // transformaria dívida em saldo positivo e a comparação passaria a medir
  // outra coisa — a regra de ouro do repositório vale aqui inteira.
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [{ acct: 'cef', amount: -1528466 }],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-15284.66)]]), { db, todayInt: HOJE });
  db.close();
  assert.equal(check.ok, true);
  assert.equal(checkBalanceDrift(new Map([['p-cef', saldoBanco(15284.66)]]), {
    db: bancoCom([{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
      [{ acct: 'cef', amount: -1528466 }]),
    todayInt: HOJE,
  }).ok, false,
  'saldo positivo no banco contra razão negativo É divergência, não o mesmo número');
});

test('reais × 100 é ARREDONDADO, senão um centavo de float vira drift diário', () => {
  // A API devolve reais em float e o razão guarda centavos inteiros.
  // −70,07 × 100 dá −7006.999999999999: truncar produziria −7006 e a conta
  // acusaria R$ 0,01 de divergência em todo tick, para sempre. Só magnitudes
  // pequenas quebram — um saldo de cinco dígitos como o da Conta Corrente A sobrevive à
  // truncagem por acaso, e foi por isso que este teste nasceu com um valor que
  // não provava nada.
  const db = bancoCom(
    [{ id: 'mp', name: 'Conta Digital', pluggyId: 'p-mp' }],
    [{ acct: 'mp', amount: -7007 }],
  );
  const check = checkBalanceDrift(new Map([['p-mp', saldoBanco(-70.07)]]), { db, todayInt: HOJE });
  db.close();
  assert.equal(check.ok, true, 'float × 100 não pode inventar um centavo de drift');
});

// ─── Recorte: o que a guarda NÃO olha ────────────────────────────────────────

// ─── Cartão: o `balance` é o saldo devedor INTEIRO, com o sinal invertido ────

test('cartão bate quando o razão inteiro, parcelas futuras incluídas, é o devedor', () => {
  // O banco já desconta do limite todas as parcelas da compra; o razão data cada
  // uma no seu vencimento. Cortar em hoje, como na conta corrente, acusaria as
  // parcelas futuras como divergência todo mês.
  const db = bancoCom(
    [{ id: 'visa', name: 'Cartão Visa', pluggyId: 'p-visa' }],
    [
      { acct: 'visa', amount: -50000, date: HOJE - 3 },
      { acct: 'visa', amount: -10833, date: HOJE + 30 },
      { acct: 'visa', amount: -10833, date: HOJE + 60 },
    ],
  );
  const check = checkBalanceDrift(new Map([['p-visa', saldoBanco(716.66, 'CREDIT')]]), {
    db, todayInt: HOJE,
  });
  db.close();
  assert.equal(check.ok, true);
  assert.equal(check.compared, 1, 'o cartão entra na comparação');
});

test('crédito que o banco não reconhece deixa o razão do cartão menos negativo', () => {
  // Dois créditos que a Pluggy entrega e o banco não reconhece deixam o razão
  // menos negativo que o devedor do cartão.
  const db = bancoCom(
    [{ id: 'visa', name: 'Cartão Visa', pluggyId: 'p-visa' }],
    [
      { acct: 'visa', amount: -600000 },
      { acct: 'visa', amount: 4000 },
      { acct: 'visa', amount: 4000 },
    ],
  );
  const check = checkBalanceDrift(new Map([['p-visa', saldoBanco(6000, 'CREDIT')]]), {
    db, todayInt: HOJE,
  });
  db.close();
  assert.equal(check.ok, false);
  assert.equal(check.drifts[0].diff, 8000);
  assert.equal(check.drifts[0].ledger, -592000);
  assert.equal(check.drifts[0].bank, -600000, 'o devedor entra com o sinal do razão');
  assert.equal(check.fingerprint, 'visa:8000');
  assert.match(describeBalanceDrift(check).join('\n'),
    /Cartão Visa: razão -R\$ 5\.920,00 × devedor do cartão R\$ 6\.000,00 — falta despesa ou há crédito a mais de R\$ 80,00 no Actual/);
});

test('cartão acima do limite bate pelo devedor, que não tem teto', () => {
  // `total − disponível` pararia no limite; o `balance` segue o que é devido.
  const db = bancoCom(
    [{ id: 'mc', name: 'Cartão MC', pluggyId: 'p-mc' }],
    [{ acct: 'mc', amount: -20517 }],
  );
  const snapshot = {
    ...saldoBanco(205.17, 'CREDIT'),
    creditData: { creditLimit: 200, availableCreditLimit: 0 },
  };
  const check = checkBalanceDrift(new Map([['p-mc', snapshot]]), { db, todayInt: HOJE });
  db.close();
  assert.equal(check.ok, true, 'reais × 100 arredondado também no cartão');
});

test('cartão com o devedor maior que o razão: há despesa a mais no banco', () => {
  const db = bancoCom(
    [{ id: 'mc', name: 'Cartão MC', pluggyId: 'p-mc' }],
    [{ acct: 'mc', amount: -41034 }],
  );
  const check = checkBalanceDrift(new Map([['p-mc', saldoBanco(205.17, 'CREDIT')]]), {
    db, todayInt: HOJE,
  });
  db.close();
  assert.equal(check.drifts[0].diff, -20517);
  assert.match(describeBalanceDrift(check).join('\n'),
    /há R\$ 205,17 de despesa a mais no Actual/);
});

test('contas que batem hoje saem sem drift, cartão incluído', () => {
  const db = bancoCom([
    { id: 'cef',  name: 'Conta Corrente A',         pluggyId: 'p-cef'  },
    { id: 'bb',   name: 'Conta D',          pluggyId: 'p-bb'   },
    { id: 'ccmc', name: 'Cartão MC B', pluggyId: 'p-ccmc' },
  ], [
    { acct: 'cef',  amount: -1528466 },
    { acct: 'cef',  amount: -40000, date: HOJE + 1 },
    { acct: 'ccmc', amount: -20517 },
  ]);
  const check = checkBalanceDrift(new Map([
    ['p-cef',  saldoBanco(-15284.66)],
    ['p-bb',   saldoBanco(0)],
    ['p-ccmc', saldoBanco(205.17, 'CREDIT')],
  ]), { db, todayInt: HOJE });
  db.close();

  assert.equal(check.ok, true, 'conta corrente segue cortando em hoje; cartão usa o razão inteiro');
  assert.equal(check.compared, 3);
});

test('tipo de conta desconhecido fica fora, sem virar divergência', () => {
  const db = bancoCom(
    [{ id: 'inv', name: 'Corretora', pluggyId: 'p-inv' }],
    [{ acct: 'inv', amount: -100 }],
  );
  const check = checkBalanceDrift(new Map([['p-inv', saldoBanco(5000, 'INVESTMENT')]]), {
    db, todayInt: HOJE,
  });
  db.close();
  assert.equal(check.ok, true);
  assert.equal(check.compared, 0);
});

test('lançamento futuro não conta: não está no saldo do banco', () => {
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [
      { acct: 'cef', amount: -10000, date: HOJE },
      { acct: 'cef', amount: -50000, date: HOJE + 1 },
    ],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-100)]]), { db, todayInt: HOJE });
  db.close();
  assert.equal(check.ok, true);
});

test('pai de split não é somado junto com os filhos', () => {
  // Split é justamente onde este bug nasceu: sem o filtro, o pai de R$ 300 e os
  // filhos de 100 + 200 dariam R$ 600 e toda conta com split ficaria em drift.
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [
      { acct: 'cef', amount: -30000, isParent: 1 },
      { acct: 'cef', amount: -10000 },
      { acct: 'cef', amount: -20000 },
    ],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-300)]]), { db, todayInt: HOJE });
  db.close();
  assert.equal(check.ok, true);
});

test('transação apagada (tombstone) não conta', () => {
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [
      { acct: 'cef', amount: -10000 },
      { acct: 'cef', amount: -99900, tombstone: 1 },
    ],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-100)]]), { db, todayInt: HOJE });
  db.close();
  assert.equal(check.ok, true);
});

test('conta sem sync, fechada ou de outro provedor fica fora do perímetro', () => {
  // SimpleFIN não passa pela API da Pluggy — e o account_id dessas contas nem é
  // UUID, vem prefixado com ACT-. Perguntar por ele daria 404 para sempre.
  const db = bancoCom([
    { id: 'cef',  name: 'Conta Corrente A',        pluggyId: 'p-cef' },
    { id: 'cart', name: 'Carteira',   pluggyId: null, source: null },
    { id: 'amex', name: 'Cartão Dólar (USD)', pluggyId: 'ACT-abc', source: 'simpleFin' },
    { id: 'velha', name: 'Conta E',     pluggyId: 'p-inter', closed: 1 },
    { id: 'morta', name: 'Antiga',    pluggyId: 'p-antiga', tombstone: 1 },
  ]);
  assert.deepEqual(listPluggyAccounts(db).map(c => c.id), ['cef']);

  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(0)]]), { db, todayInt: HOJE });
  db.close();
  assert.equal(check.compared, 1);
  assert.deepEqual(check.unmatched, []);
});

test('conta sem contraparte na Pluggy vira unmatched, não drift', () => {
  // Se o Actual um dia deixar de guardar o UUID da Pluggy em account_id, a
  // guarda tem de cair em "sem correspondente" — estado visível — em vez de
  // comparar contra um saldo que não veio e inventar uma divergência do tamanho
  // do saldo inteiro.
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [{ acct: 'cef', amount: -1528466 }],
  );
  const check = checkBalanceDrift(new Map(), { db, todayInt: HOJE });
  db.close();

  assert.equal(check.ok, true, 'ausência de dado não é divergência');
  assert.equal(check.compared, 0);
  assert.deepEqual(check.unmatched, [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }]);
});

test('banco ilegível devolve available:false em vez de derrubar o tick', () => {
  const check = checkBalanceDrift(new Map(), {
    db: /** @type {any} */ ({ prepare() { throw new Error('SQLITE_CANTOPEN'); } }),
    todayInt: HOJE,
  });
  assert.equal(check.available, false);
  assert.equal(check.ok, true, 'indisponível não é divergente — não deve alertar');
  assert.equal(check.fingerprint, null);
});

// ─── Banco que só publica o extrato em dia útil ──────────────────────────────

test('conta adiada com diferença sai do alerta, mas continua medida', () => {
  // Fim de semana na Conta Corrente A: o saldo da Pluggy já mostra o débito, a transação
  // só chega no dia útil. A diferença é real e esperada — fica no log, fora do
  // fingerprint e do `ok`.
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [{ acct: 'cef', amount: -250000 }],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-2625.00)]]), {
    db, todayInt: HOJE, deferred: new Set(['cef']),
  });
  db.close();

  assert.equal(check.ok, true);
  assert.equal(check.fingerprint, null);
  assert.deepEqual(check.drifts, []);
  assert.equal(check.compared, 0);
  assert.equal(check.deferred.length, 1);
  assert.equal(check.deferred[0].diff, 12500);
  assert.deepEqual(describeBalanceDrift(check), []);
  assert.match(describeDeferredDrift(check).join('\n'),
    /Conta Corrente A: razão .* × banco .* — falta R\$ 125,00 de despesa no Actual/);
});

test('conta adiada sem diferença não aparece em lugar nenhum', () => {
  const db = bancoCom(
    [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
    [{ acct: 'cef', amount: -250000 }],
  );
  const check = checkBalanceDrift(new Map([['p-cef', saldoBanco(-2500.00)]]), {
    db, todayInt: HOJE, deferred: new Set(['cef']),
  });
  db.close();
  assert.equal(check.ok, true);
  assert.deepEqual(check.deferred, []);
});

test('adiar uma conta não cala a divergência das outras', () => {
  const db = bancoCom(
    [
      { id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' },
      { id: 'mp', name: 'Conta Digital', pluggyId: 'p-mp' },
    ],
    [{ acct: 'cef', amount: -250000 }, { acct: 'mp', amount: 160000 }],
  );
  const check = checkBalanceDrift(new Map([
    ['p-cef', saldoBanco(-2625.00)],
    ['p-mp', saldoBanco(100)],
  ]), { db, todayInt: HOJE, deferred: new Set(['cef']) });
  db.close();

  assert.equal(check.ok, false);
  assert.equal(check.compared, 1);
  assert.equal(check.fingerprint, 'mp:150000', 'a conta adiada fica fora do fingerprint');
  assert.equal(check.deferred.length, 1);
});

test('deferredBalanceAccounts: só contas marcadas, e só na janela de atraso', () => {
  const contas = [
    { id: 'cef', rotulo: 'Conta Corrente A', extratoDiaUtil: true },
    { id: 'mp', rotulo: 'Conta Digital', extratoDiaUtil: false },
    { id: 'bb', rotulo: 'Conta D' },
  ];
  const sabado = new Date(2026, 8, 26, 22);
  const segunda = new Date(2026, 8, 28, 8, 30);
  const terca = new Date(2026, 8, 29, 7);
  assert.deepEqual([...deferredBalanceAccounts(contas, sabado)], ['cef']);
  assert.deepEqual([...deferredBalanceAccounts(contas, segunda)], ['cef']);
  assert.deepEqual([...deferredBalanceAccounts(contas, terca)], [], 'dia útil comum compara');
  assert.deepEqual([...deferredBalanceAccounts(undefined, sabado)], []);
});

// ─── Fingerprint ─────────────────────────────────────────────────────────────

test('o fingerprint ancora no id e muda quando o valor da divergência muda', () => {
  const contas = [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }];
  const medir = (nome, amount, bank) => {
    const db = bancoCom([{ ...contas[0], name: nome }], [{ acct: 'cef', amount }]);
    try { return checkBalanceDrift(new Map([['p-cef', saldoBanco(bank)]]), { db, todayInt: HOJE }); }
    finally { db.close(); }
  };

  // Renomear a conta no app do Actual é edição inócua; sem ancorar no id, ela
  // geraria um alerta idêntico ao anterior — a mesma armadilha que
  // accounts-check.js registra.
  assert.equal(medir('Conta Corrente A', -1000000, -15084.66).fingerprint,
    medir('Caixa Econômica', -1000000, -15084.66).fingerprint);

  // Valor diferente é fato novo e precisa re-alertar.
  assert.notEqual(medir('Conta Corrente A', -1000000, -15084.66).fingerprint,
    medir('Conta Corrente A', -1000000, -15184.66).fingerprint);
});

// ─── O gate: a regra dos dois ticks ──────────────────────────────────────────

test('divergência vista uma vez só não alerta; a segunda vez alerta', () => {
  // O saldo da Pluggy é do último update do item e o razão é do último bank
  // sync — entre os dois há uma janela em que a divergência é transitória e
  // real. Sem esta regra a guarda vira gerador de falso positivo.
  state.saveState({ lastBalanceDriftSeen: null, lastBalanceDriftAlert: null });
  const fp = 'cef:10000';

  assert.equal(shouldSendBalanceDriftAlert(fp), false, 'primeira aparição não alerta');
  markBalanceDriftSeen(fp);

  assert.equal(shouldSendBalanceDriftAlert(fp), true, 'confirmada no tick seguinte, alerta');
  markBalanceDriftAlerted(fp);

  assert.equal(shouldSendBalanceDriftAlert(fp), false, 'a mesma divergência não alerta duas vezes');
});

test('divergência que muda de valor recomeça a contagem', () => {
  state.saveState({ lastBalanceDriftSeen: 'cef:10000', lastBalanceDriftAlert: 'cef:10000' });
  assert.equal(shouldSendBalanceDriftAlert('cef:25000'), false,
    'valor novo é observação nova — precisa ser confirmado antes de alertar');
  markBalanceDriftSeen('cef:25000');
  assert.equal(shouldSendBalanceDriftAlert('cef:25000'), true);
});

test('voltar a bater limpa as marcas e a mesma divergência volta a poder alertar', () => {
  state.saveState({ lastBalanceDriftSeen: 'cef:10000', lastBalanceDriftAlert: 'cef:10000' });
  markBalanceDriftSeen(null);
  markBalanceDriftAlerted(null);

  assert.equal(shouldSendBalanceDriftAlert('cef:10000'), false, 'reaparecer é observação nova');
  markBalanceDriftSeen('cef:10000');
  assert.equal(shouldSendBalanceDriftAlert('cef:10000'), true);
});
