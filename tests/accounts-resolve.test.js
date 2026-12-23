'use strict';
require('./_setup');

/**
 * A renomeação de conta no app do Actual não pode mais quebrar nada em silêncio.
 *
 * O fixture sintético: em 12/08/2026 "Economias" virou "Reserva" no app, e o cabeçalho
 * de Relatórios passou a anunciar "resgatou R$ 600,00" no lugar de R$ 1.000,00,
 * escondendo os R$ 389,93 que saíram da reserva. Nenhum erro, nenhum log além de
 * um `warn` perdido: as buscas por `WHERE name = ?` devolviam `undefined`, e
 * `undefined` virava zero na tela.
 *
 * `actual/accounts.js` fecha esse buraco casando por ID — que é o que a
 * configuração guarda — e devolvendo o nome que a conta tem no orçamento AGORA.
 * Cada teste aqui renomeia a conta no banco SEM tocar na configuração, que é
 * exatamente o que acontece quando alguém edita o nome no app.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const config = require('../config/config.js');
const { resolveAccounts, accountNameByRole } = require('../actual/accounts.js');

/** Orçamento com os nomes que o usuário vê hoje. @param {Record<string,string>} nomes */
function makeDb(nomes) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE accounts (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);');
  const ins = db.prepare('INSERT INTO accounts (id, name, tombstone) VALUES (?,?,?)');
  for (const [id, name] of Object.entries(nomes)) ins.run(id, name, 0);
  return db;
}

/** A configuração, chaveada por id. Os rótulos são os do dia em que se configurou. */
const CONTAS = [
  { id: 'id-cef',  rotulo: 'Conta Corrente A',           papel: 'corrente',     pluggy: true,  chequeEspecial: 1000000 },
  { id: 'id-visa', rotulo: 'Cartão Visa A',    papel: 'cartao',       pluggy: true,  chequeEspecial: null },
  { id: 'id-fin',  rotulo: 'Dívida Imóvel', papel: 'emprestimo',   pluggy: false, chequeEspecial: null },
  { id: 'id-casa', rotulo: 'Imóvel',          papel: 'patrimonio',   pluggy: false, chequeEspecial: null },
  { id: 'id-inv',  rotulo: 'Investimentos', papel: 'investimento', pluggy: false, chequeEspecial: null },
  { id: 'id-eco',  rotulo: 'Economias',     papel: 'reserva',      pluggy: false, chequeEspecial: null },
];

const NOMES_ORIGINAIS = {
  'id-cef': 'Conta Corrente A', 'id-visa': 'Cartão Visa A', 'id-fin': 'Dívida Imóvel',
  'id-casa': 'Imóvel', 'id-inv': 'Investimentos', 'id-eco': 'Economias',
};

/** @param {Record<string,string>} nomes @param {(r: any) => void} fn */
function comOrcamento(nomes, fn) {
  const db = makeDb(nomes);
  try { fn(resolveAccounts(db, { contas: CONTAS })); }
  finally { db.close(); }
}

test('sem renomeação, resolve exatamente o que a configuração diz', () => {
  comOrcamento(NOMES_ORIGINAIS, (r) => {
    assert.deepEqual(r.creditCardNames, ['Cartão Visa A']);
    assert.deepEqual(r.loanNames,       ['Dívida Imóvel']);
    assert.deepEqual(r.overdraftNames,  ['Conta Corrente A']);
    assert.deepEqual(r.overdraftLimits, { 'Conta Corrente A': 1000000 });
    assert.deepEqual(r.pluggyNames,     ['Conta Corrente A', 'Cartão Visa A']);
    assert.equal(r.investmentName, 'Investimentos');
    assert.equal(r.savingsName,    'Economias');
  });
});

test('o caso de 12/08/2026: "Economias" vira "Reserva" e o pilar continua achando a conta', () => {
  comOrcamento({ ...NOMES_ORIGINAIS, 'id-eco': 'Reserva' }, (r) => {
    // Antes disso, `SELECT ... WHERE name = 'Economias'` devolvia undefined e o
    // fluxo da reserva saía zerado, sem nada avisando.
    assert.equal(r.savingsName, 'Reserva');
    assert.equal(r.rotuloByName.get('Reserva'), 'Economias',
      'o rótulo configurado continua acessível — é a chave do netWorthHistory');
  });
});

test('renomear o cartão não o transforma em conta de caixa', () => {
  // A classificação decide se o saldo negativo é fatura em aberto (informativo)
  // ou estouro (alerta crítico). Perdê-la troca um estado pelo outro.
  comOrcamento({ ...NOMES_ORIGINAIS, 'id-visa': 'Mercado Pago Visa' }, (r) => {
    assert.deepEqual(r.creditCardNames, ['Mercado Pago Visa']);
    assert.deepEqual(r.pluggyNames, ['Conta Corrente A', 'Mercado Pago Visa']);
  });
});

test('o limite do cheque especial acompanha o nome novo', () => {
  // O mapa de limites é chaveado por nome. Sem re-chavear, a conta renomeada
  // apareceria como cheque especial SEM limite — e o alerta escalonado por uso
  // (<30% ok · 70–99% crítico) simplesmente sumiria.
  comOrcamento({ ...NOMES_ORIGINAIS, 'id-cef': 'Caixa Econômica' }, (r) => {
    assert.deepEqual(r.overdraftNames,  ['Caixa Econômica']);
    assert.deepEqual(r.overdraftLimits, { 'Caixa Econômica': 1000000 });
  });
});

test('renomear várias contas de uma vez não embaralha os papéis', () => {
  comOrcamento({
    'id-cef': 'Conta Corrente', 'id-visa': 'Cartão', 'id-fin': 'Imóvel Financiado',
    'id-casa': 'Apartamento', 'id-inv': 'Corretora', 'id-eco': 'Reserva',
  }, (r) => {
    assert.deepEqual(r.creditCardNames, ['Cartão']);
    assert.deepEqual(r.loanNames,       ['Imóvel Financiado']);
    assert.equal(r.investmentName, 'Corretora');
    assert.equal(r.savingsName,    'Reserva');
  });
});

test('conta apagada no Actual sai das listas, e o papel fica vazio', () => {
  // Vazio e não o rótulo morto: '' faz os consumidores devolverem null em vez
  // de consultar um nome que não existe e receber zero como se fosse saldo.
  const { 'id-eco': _removida, ...semReserva } = NOMES_ORIGINAIS;
  comOrcamento(semReserva, (r) => {
    assert.equal(r.savingsName, '');
    assert.equal(r.creditCardNames.includes('Economias'), false);
  });
});

test('conta com tombstone conta como apagada', () => {
  const db = makeDb(NOMES_ORIGINAIS);
  try {
    db.prepare('UPDATE accounts SET tombstone = 1 WHERE id = ?').run('id-visa');
    const r = resolveAccounts(db, { contas: CONTAS });
    assert.deepEqual(r.creditCardNames, []);
  } finally { db.close(); }
});

test('accountNameByRole lê da config real do processo', () => {
  // O atalho que os consumidores usam quando só querem uma das duas contas.
  const db = makeDb({ abc123: 'Test Account', inv001: 'Corretora XP', eco001: 'Reserva' });
  try {
    assert.equal(accountNameByRole(db, 'investimento'), 'Corretora XP');
    assert.equal(accountNameByRole(db, 'reserva'), 'Reserva');
    // A config de teste segue dizendo os rótulos antigos — e é esse o ponto.
    assert.equal(config.actualBudget.investmentAccountName, 'Investimentos');
  } finally { db.close(); }
});

test('sem contas configuradas devolve listas vazias, sem lançar', () => {
  const db = makeDb(NOMES_ORIGINAIS);
  try {
    const r = resolveAccounts(db, { contas: [] });
    assert.deepEqual(r.creditCardNames, []);
    assert.equal(r.savingsName, '');
  } finally { db.close(); }
});

test('overdraftLimitsByName: limite da Pluggy basta, contratado vence o configurado, configurado sem limite é null', () => {
  const { overdraftLimitsByName } = require('../actual/accounts.js');
  const resolved = /** @type {any} */ ({
    overdraftNames: ['Itaú', 'Conta C'],
    overdraftLimits: { 'Itaú': 50000 },
    nameById: new Map([['cef', 'Conta Corrente A'], ['ita', 'Itaú'], ['san', 'Conta C'], ['sem', 'Sem nome']]),
  });
  const profiles = new Map([
    ['cef', { overdraft: { contracted: 1500000 } }], // só a Pluggy sabe do limite
    ['ita', { overdraft: { contracted: 80000 } }],
    ['san', { overdraft: null }],
    ['sumiu', { overdraft: { contracted: 1000 } }],   // conta fora do orçamento
  ]);
  assert.deepEqual([...overdraftLimitsByName(resolved, profiles)], [
    ['Itaú', 80000], ['Conta C', null], ['Conta Corrente A', 1500000],
  ]);
});
