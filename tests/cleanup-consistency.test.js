'use strict';
require('./_setup');

/**
 * Faxina de consistência: referências penduradas no orçamento.
 *
 * Nenhuma correção coberta aqui altera valor — são ponteiros para linhas que não
 * existem mais. O que elas afetam é o que o sistema CONSEGUE VER: transação cujo
 * `category` aponta para categoria apagada escapa de `category IS NULL`, então o
 * card de revisão e o auto-categorizador nunca a oferecem, e ela some das
 * agregações por categoria. Invisível dos dois lados.
 *
 * O teste mais importante do arquivo é o do `financial_id` duplicado: a regra que
 * decide qual linha é a dona precisa ser o payload, não a data nem o valor.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  audit, assertSafe, formatPlan, totalCorrecoes, _payloadCasa, _payeesLivres, _idsRoubados,
} = require('../scripts/cleanup-consistency.js');

// `modo` é explícito de propósito. Sem a tabela `preferences` o leitor de modo
// cai no default oficial do Actual (envelope) e só encontra `reflect_budgets`
// pelo ramo de compatibilidade legada — as fixtures passariam por acidente, sem
// provar que o inventário lê a tabela do modo ATIVO.
function bancoCom({ contas = [], txns = [], categorias = [], payees = [], schedules = [], rules = [],
  orcamento = [], orcamentoInativo = [], modo = 'tracking' } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY, acct TEXT, amount INTEGER, date INTEGER, category TEXT,
      description TEXT, schedule TEXT, financial_id TEXT, raw_synced_data TEXT,
      starting_balance_flag INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0,
      parent_id TEXT, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE schedules (id TEXT PRIMARY KEY, tombstone INTEGER DEFAULT 0);
    CREATE TABLE rules (id TEXT PRIMARY KEY, conditions TEXT, actions TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
    CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
    CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
  `);
  db.prepare('INSERT INTO preferences (id, value) VALUES (?, ?)').run('budgetType', modo);
  const tabelaAtiva = modo === 'envelope' ? 'zero_budgets' : 'reflect_budgets';
  const tabelaInativa = modo === 'envelope' ? 'reflect_budgets' : 'zero_budgets';
  const ins = (tab, cols, linhas, base) => {
    const st = db.prepare(`INSERT INTO ${tab} (${cols.join(',')}) VALUES (${cols.map(c => '@' + c).join(',')})`);
    let i = 0;
    for (const l of linhas) st.run({ ...base, id: `${tab[0]}${++i}`, ...l });
  };
  ins('accounts', ['id', 'name', 'tombstone'], contas, { tombstone: 0 });
  ins('transactions',
    ['id', 'acct', 'amount', 'date', 'category', 'description', 'schedule', 'financial_id',
      'raw_synced_data', 'starting_balance_flag', 'isParent', 'parent_id', 'tombstone'],
    txns,
    { acct: null, amount: 0, date: 20260101, category: null, description: null, schedule: null,
      financial_id: null, raw_synced_data: null, starting_balance_flag: 0, isParent: 0,
      parent_id: null, tombstone: 0 });
  ins('categories', ['id', 'name', 'tombstone'], categorias, { tombstone: 0 });
  ins('payees', ['id', 'name', 'transfer_acct', 'tombstone'], payees, { transfer_acct: null, tombstone: 0 });
  ins('schedules', ['id', 'tombstone'], schedules, { tombstone: 0 });
  ins('rules', ['id', 'conditions', 'actions', 'tombstone'], rules, { conditions: '[]', actions: '[]', tombstone: 0 });
  ins(tabelaAtiva, ['id', 'month', 'category', 'amount'], orcamento, { month: 202601, category: null, amount: 0 });
  ins(tabelaInativa, ['id', 'month', 'category', 'amount'], orcamentoInativo, { month: 202601, category: null, amount: 0 });
  return db;
}

// ─── Referências penduradas ──────────────────────────────────────────────────

test('categoria apagada é detectada; categoria viva e NULL não', () => {
  // A que importa: a linha com categoria apagada escapa de `category IS NULL` e
  // por isso some da revisão E das agregações. É o pior dos dois mundos.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    categorias: [{ id: 'viva', name: 'Mercado' }],
    txns: [
      { id: 'x1', acct: 'a', category: 'sumiu' },
      { id: 'x2', acct: 'a', category: 'viva' },
      { id: 'x3', acct: 'a', category: null },
    ],
  });
  const inv = audit(db);
  db.close();
  assert.deepEqual(inv.categoriaPendurada.map(r => r.id), ['x1']);
});

test('categoria com tombstone NÃO é pendurada — a linha ainda existe', () => {
  // Distinção deliberada: tombstone é soft-delete e o Actual resolve o nome.
  // Só a ausência total da linha quebra o join.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    categorias: [{ id: 'morta', name: 'Antiga', tombstone: 1 }],
    txns: [{ id: 'x1', acct: 'a', category: 'morta' }],
  });
  const inv = audit(db);
  db.close();
  assert.deepEqual(inv.categoriaPendurada, []);
});

test('payee e schedule pendurados são detectados', () => {
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    payees: [{ id: 'pv', name: 'Padaria' }],
    schedules: [{ id: 'sv' }],
    txns: [
      { id: 'x1', acct: 'a', description: 'sumiu' },
      { id: 'x2', acct: 'a', description: 'pv' },
      { id: 'x3', acct: 'a', schedule: 'sumiu' },
      { id: 'x4', acct: 'a', schedule: 'sv' },
    ],
  });
  const inv = audit(db);
  db.close();
  assert.deepEqual(inv.payeePendurado.map(r => r.id), ['x1']);
  assert.deepEqual(inv.schedulePendurado.map(r => r.id), ['x3']);
});

test('schedule com tombstone conta como pendurado', () => {
  // Aqui o oposto da categoria, e de propósito: as checagens de "pago?" filtram
  // `s.tombstone = 0`, então um agendamento morto já não responde nada.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    schedules: [{ id: 'sm', tombstone: 1 }],
    txns: [{ id: 'x1', acct: 'a', schedule: 'sm' }],
  });
  const inv = audit(db);
  db.close();
  assert.deepEqual(inv.schedulePendurado.map(r => r.id), ['x1']);
});

// ─── financial_id duplicado: o payload decide a dona ─────────────────────────

test('a dona do id é a linha cujo valor casa com o próprio payload', () => {
  // O fixture sintético: −R$ 100,00 carregando o payload de uma transação de −R$ 720,00.
  // O fuzzy match do SDK grudou id e payload na linha errada — mesma classe do
  // PIX absorvido em 13/08/2026.
  const db = bancoCom({
    contas: [{ id: 'sant', name: 'Conta C' }],
    txns: [
      { id: 'dona', acct: 'sant', amount: -72000, financial_id: 'd51', raw_synced_data: JSON.stringify({ amount: -720 }) },
      { id: 'ladra', acct: 'sant', amount: -10000, financial_id: 'd51', raw_synced_data: JSON.stringify({ amount: -720 }) },
    ],
  });
  const inv = audit(db);
  const seguro = assertSafe(db);
  db.close();

  assert.equal(inv.idRoubado.length, 1);
  assert.equal(inv.idRoubado[0].id, 'ladra', 'a dona é quem casa com o payload');
  assert.equal(inv.idRoubado[0].amount, -10000);
  assert.equal(seguro.ok, true);
});

test('sem dona identificável o script ABORTA em vez de escolher', () => {
  // Nenhuma casa: escolher errado apagaria a âncora de dedup da linha certa.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    txns: [
      { id: 'p', acct: 'a', amount: -100, financial_id: 'z', raw_synced_data: JSON.stringify({ amount: -9 }) },
      { id: 'q', acct: 'a', amount: -200, financial_id: 'z', raw_synced_data: JSON.stringify({ amount: -9 }) },
    ],
  });
  const inv = audit(db);
  const seguro = assertSafe(db);
  db.close();
  assert.deepEqual(inv.idRoubado, []);
  assert.equal(seguro.ok, false);
  assert.match(seguro.motivos.join(' '), /nenhuma dona identificável/);
});

test('duas donas também abortam — ambíguo não é decidível', () => {
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    txns: [
      { id: 'p', acct: 'a', amount: -100, financial_id: 'z', raw_synced_data: JSON.stringify({ amount: -1 }) },
      { id: 'q', acct: 'a', amount: -100, financial_id: 'z', raw_synced_data: JSON.stringify({ amount: -1 }) },
    ],
  });
  assert.equal(assertSafe(db).ok, false);
  db.close();
});

test('mesmo financial_id em CONTAS diferentes não é duplicata', () => {
  // O id é único por conta, não globalmente — agrupar só por financial_id
  // acusaria falso positivo.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    txns: [
      { id: 'p', acct: 'a', amount: -100, financial_id: 'z' },
      { id: 'q', acct: 'b', amount: -100, financial_id: 'z' },
    ],
  });
  const inv = audit(db);
  const seguro = assertSafe(db);
  db.close();
  assert.deepEqual(inv.idRoubado, []);
  assert.equal(seguro.ok, true);
});

test('_payloadCasa: payload ausente, ilegível ou sem amount não casa', () => {
  for (const raw of [null, '', 'não é json', '{}', JSON.stringify({ amount: 'x' })]) {
    assert.equal(_payloadCasa({ amount: -100, raw_synced_data: raw }), false, `raw: ${raw}`);
  }
  assert.equal(_payloadCasa({ amount: -100, raw_synced_data: JSON.stringify({ amount: -1 }) }), true);
  // Arredonda: -1.00 * 100 em float não pode inventar divergência.
  assert.equal(_payloadCasa({ amount: -7007, raw_synced_data: JSON.stringify({ amount: -70.07 }) }), true);
});

// ─── Detrito e flag ──────────────────────────────────────────────────────────

test('detrito é só a linha sem data, sem valor E sem conta', () => {
  // As três condições juntas. Uma linha só sem categoria, ou só sem payee, é
  // transação normal — apagá-la seria destruir dado.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    txns: [
      { id: 'lixo', acct: null, amount: null, date: null },
      { id: 'semData', acct: 'a', amount: -100, date: null },
      { id: 'normal', acct: 'a', amount: -100, date: 20260101 },
    ],
  });
  const inv = audit(db);
  db.close();
  assert.deepEqual(inv.detrito.map(r => r.id), ['lixo']);
});

test('Starting Balance sem o flag é detectado; com o flag não', () => {
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta Corrente A' }],
    payees: [{ id: 'sb', name: 'Starting Balance' }, { id: 'pd', name: 'Padaria' }],
    txns: [
      { id: 'semFlag', acct: 'a', description: 'sb', starting_balance_flag: 0 },
      { id: 'comFlag', acct: 'a', description: 'sb', starting_balance_flag: 1 },
      { id: 'outro', acct: 'a', description: 'pd', starting_balance_flag: 0 },
    ],
  });
  const inv = audit(db);
  db.close();
  assert.deepEqual(inv.semFlagInicial.map(r => r.id), ['semFlag']);
  assert.equal(inv.semFlagInicial[0].conta, 'Conta Corrente A');
});

// ─── Payees ──────────────────────────────────────────────────────────────────

test('payee livre é apagável; com transação, com transfer_acct ou em regra, não', () => {
  // As três exclusões são load-bearing: payee de transferência é gerido pelo
  // próprio Actual, e payee usado por regra não é órfão — apagá-lo quebra a
  // regra em silêncio.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    payees: [
      { id: 'livre', name: 'Ninguém' },
      { id: 'usado', name: 'Padaria' },
      { id: 'transf', name: 'Transferência', transfer_acct: 'a' },
      { id: 'emRegra', name: 'Regrado' },
    ],
    txns: [{ id: 'x', acct: 'a', description: 'usado' }],
    rules: [{ id: 'r1', conditions: JSON.stringify([{ field: 'payee', value: 'emRegra' }]) }],
  });
  const livres = _payeesLivres(db);
  db.close();
  assert.deepEqual(livres.map(p => p.id), ['livre']);
});

test('payee só com transação MORTA continua livre', () => {
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    payees: [{ id: 'p', name: 'Antigo' }],
    txns: [{ id: 'x', acct: 'a', description: 'p', tombstone: 1 }],
  });
  const livres = _payeesLivres(db);
  db.close();
  assert.deepEqual(livres.map(p => p.id), ['p']);
});

// ─── Inventário e idempotência ───────────────────────────────────────────────

test('orçamento órfão é contado mas NUNCA entra nas correções', () => {
  // Não há caminho pelo SDK (setBudgetAmount exige categoria existente, não há
  // deleteBudget), e SQL direto divergiria o CRDT.
  const db = bancoCom({
    orcamento: [{ month: 202511, category: 'sumiu', amount: 100 }, { month: 202512, category: null, amount: 0 }],
  });
  const inv = audit(db);
  db.close();
  assert.equal(inv.orcamentoOrfao, 1);
  assert.equal(totalCorrecoes(inv), 0, 'contado, mas fora do total de correções');
  assert.match(formatPlan(inv), /REPORTADO, sem caminho pelo SDK/);
});

test('o órfão sai da tabela do modo ATIVO, e a inativa não contamina a contagem', () => {
  // Em Envelope o Actual carrega outra tabela. Um SQL cravado em reflect_budgets
  // contaria a linha morta do plano Tracking preservado — que é justamente o que
  // o rollback existe para guardar — e deixaria passar o órfão real do Envelope.
  const db = bancoCom({
    modo: 'envelope',
    orcamento: [{ month: 202601, category: 'sumiu-envelope', amount: 100 }],
    orcamentoInativo: [
      { month: 202511, category: 'sumiu-tracking-1', amount: 100 },
      { month: 202512, category: 'sumiu-tracking-2', amount: 200 },
    ],
  });
  const inv = audit(db);
  db.close();
  assert.equal(inv.orcamentoOrfao, 1, 'contou o Envelope, não os dois órfãos do Tracking inativo');
});

test('orçamento consistente não produz correção nenhuma', () => {
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta' }],
    categorias: [{ id: 'c', name: 'Mercado' }],
    payees: [{ id: 'p', name: 'Padaria' }],
    txns: [{ id: 'x', acct: 'a', amount: -100, category: 'c', description: 'p' }],
  });
  const inv = audit(db);
  db.close();
  assert.equal(totalCorrecoes(inv), 0);
  assert.equal(assertSafe(bancoCom({})).ok, true);
});

test('o inventário nomeia a conta e o valor do id roubado', () => {
  // É o único item que mexe em metadado bancário; quem confere precisa ver de
  // qual linha se trata antes do --apply.
  const db = bancoCom({
    contas: [{ id: 'sant', name: 'Conta C' }],
    txns: [
      { id: 'dona', acct: 'sant', amount: -72000, financial_id: 'd', raw_synced_data: JSON.stringify({ amount: -720 }) },
      { id: 'ladra', acct: 'sant', amount: -10000, financial_id: 'd', raw_synced_data: JSON.stringify({ amount: -720 }) },
    ],
  });
  const texto = formatPlan(audit(db));
  db.close();
  assert.match(texto, /Conta C/);
  assert.match(texto, /-R\$ 100,00/);
});

// ─── Filho de split: a lição que custou caro ────────────────────────────────

test('filho de split NUNCA entra nas correções por updateTransaction', () => {
  // Um `{category: null}` num filho de split **zera o amount dele**: a soma dos
  // filhos deixa de bater com o pai e o saldo da conta fica errado. O verificador
  // de saldo do próprio script pega. Split se edita pelo PAI, com
  // `subtransactions` — nunca linha a linha.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'Conta C' }],
    txns: [
      { id: 'pai', acct: 'a', amount: -14385, isParent: 1 },
      { id: 'filho', acct: 'a', amount: -5000, category: 'sumiu' },
      { id: 'solta', acct: 'a', amount: -100, category: 'sumiu' },
    ],
  });
  db.prepare("UPDATE transactions SET parent_id='pai' WHERE id='filho'").run();
  const inv = audit(db);
  db.close();

  assert.deepEqual(inv.categoriaPendurada.map(r => r.id), ['solta'], 'só a linha solta é corrigível');
  assert.deepEqual(inv.filhosPendurados.map(r => r.id), ['filho'], 'o filho é reportado, não corrigido');
});

test('id `preview/…` não é detrito — é artefato interno do Actual', () => {
  // O id carrega `preview/<scheduleId>/<data>`: é como o Actual materializa
  // agendamento futuro no registro. Apagá-lo não faz sentido e o SDK recusa.
  const db = bancoCom({
    txns: [
      { id: 'preview/abc/2026-04-06', acct: null, amount: null, date: null },
      { id: 'orfa-real', acct: null, amount: null, date: null },
    ],
  });
  const inv = audit(db);
  db.close();
  assert.deepEqual(inv.detrito.map(r => r.id), ['orfa-real']);
});

test('o que não tem caminho pelo SDK fica FORA do total de correções', () => {
  // schedule pendurado, filho de split, detrito e reflect_budgets são
  // inventário. Contá-los como correção faria o script prometer o que não
  // entrega — foi exatamente o que a primeira versão fez.
  const db = bancoCom({
    contas: [{ id: 'a', name: 'A' }],
    txns: [
      { id: 'pai', acct: 'a', amount: -100, isParent: 1 },
      { id: 'filho', acct: 'a', amount: -100, category: 'sumiu' },
      { id: 'sched', acct: 'a', schedule: 'sumiu' },
      { id: 'orfa', acct: null, amount: null, date: null },
    ],
    orcamento: [{ month: 202511, category: 'sumiu', amount: 100 }],
  });
  db.prepare("UPDATE transactions SET parent_id='pai' WHERE id='filho'").run();
  const inv = audit(db);
  db.close();

  assert.equal(inv.schedulePendurado.length, 1);
  assert.equal(inv.filhosPendurados.length, 1);
  assert.equal(inv.detrito.length, 1);
  assert.equal(inv.orcamentoOrfao, 1);
  assert.equal(totalCorrecoes(inv), 0, 'quatro itens reportados, zero correções prometidas');
  assert.match(formatPlan(inv), /REPORTADO, sem caminho pelo SDK/);
});
