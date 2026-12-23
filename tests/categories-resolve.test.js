'use strict';
require('./_setup');

/**
 * Renomear uma CATEGORIA no app do Actual não pode quebrar o Plano em silêncio.
 *
 * É o irmão de `tests/accounts-resolve.test.js`, e existe porque o conserto de
 * 12/08/2026 só cobriu conta. Categoria continuou sendo casada por NOME exato
 * em `resolveClassification` — renomear "🏠 Moradia" tirava o grupo inteiro do
 * balde Fixos, jogava a despesa em "outros" e mudava o percentual do pilar. Sem
 * erro, sem log: só um número diferente na tela.
 *
 * Cada teste renomeia no banco SEM tocar na configuração, que é exatamente o que
 * acontece quando alguém edita o nome no app.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const { resolveCategories, resolveCategoryNames } = require('../actual/categories.js');
const { upgradeRefs } = require('../web/configuracao-model.js');
const config = require('../config/config.js');
const { writeParameters, baseParameters } = require('./_setup');

test.afterEach(() => { writeParameters(); config.reloadParameters(); });

/** @param {{grupos?: Record<string,string>, categorias?: Record<string,string>}} orcamento */
function makeDb({ grupos = {}, categorias = {} }) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
  `);
  const g = db.prepare('INSERT INTO category_groups (id, name, tombstone) VALUES (?,?,0)');
  const c = db.prepare('INSERT INTO categories (id, name, tombstone) VALUES (?,?,0)');
  for (const [id, name] of Object.entries(grupos)) g.run(id, name);
  for (const [id, name] of Object.entries(categorias)) c.run(id, name);
  return db;
}

/** A configuração de fixture sintético, por ID, com os rótulos do dia em que se configurou. */
const AB = {
  fixedCategories: [
    { id: 'g-moradia',  rotulo: '🏠 Moradia',   tipo: 'grupo' },
    { id: 'g-saude',    rotulo: '❤️ Saúde',      tipo: 'grupo' },
  ],
  guiltFreeCategories: [{ id: 'g-lazer', rotulo: '🎮 Lazer', tipo: 'grupo' }],
  recurringIncomeCategories: [{ id: 'c-salario', rotulo: '💼 Salário Líquido', tipo: 'categoria' }],
  investmentCategoryName: { id: 'c-inv', rotulo: '📈 Investimentos', tipo: 'categoria' },
  savingsCategoryName:    { id: 'c-res', rotulo: '🐷 Reserva', tipo: 'categoria' },
};

const ORCAMENTO = {
  grupos:     { 'g-moradia': '🏠 Moradia', 'g-saude': '❤️ Saúde', 'g-lazer': '🎮 Lazer' },
  categorias: { 'c-salario': '💼 Salário Líquido', 'c-inv': '📈 Investimentos', 'c-res': '🐷 Reserva' },
};

// "Dívida na renda" identifica agendamento de dívida pela categoria: renomear o
// grupo 💳 Dívidas no Actual não pode tirar as parcelas do indicador.
test('categorias de dívida resolvem por ID e sobrevivem à renomeação', () => {
  const db = makeDb({ grupos: { 'g-div': '💳 Dívidas e Parcelas' }, categorias: { 'c-fin': '🏦 Financiamento' } });
  const resolvido = resolveCategories(db, {
    debtCategories: [
      { id: 'g-div', rotulo: '💳 Dívidas', tipo: 'grupo' },
      { id: 'c-fin', rotulo: '🏦 Financiamento', tipo: 'categoria' },
    ],
  });
  assert.deepEqual(resolvido.debtNames, ['💳 Dívidas e Parcelas', '🏦 Financiamento']);
  assert.deepEqual(resolveCategoryNames({ debtCategories: ['💳 Dívidas'] }).debtNames, ['💳 Dívidas']);
});

test('sem renomeação, resolve exatamente o que a configuração diz', () => {
  const resolvido = resolveCategories(makeDb(ORCAMENTO), AB);
  assert.deepEqual(resolvido.fixedNames, ['🏠 Moradia', '❤️ Saúde']);
  assert.deepEqual(resolvido.guiltFreeNames, ['🎮 Lazer']);
  assert.deepEqual(resolvido.recurringIncomeNames, ['💼 Salário Líquido']);
  assert.equal(resolvido.investmentName, '📈 Investimentos');
  assert.equal(resolvido.savingsName, '🐷 Reserva');
  assert.deepEqual(resolvido.missing, []);
});

test('devolve as referências resolvidas com id e tipo, para o consumidor comparar por ID', () => {
  // NOME é o que o relatório exibe; ID é o que distingue dois homônimos. Os dois
  // saem daqui para que `resolveClassification`/`computeFixedRatio` não tenham
  // de adivinhar pelo texto.
  const resolvido = resolveCategories(makeDb(ORCAMENTO), AB);
  assert.deepEqual(resolvido.fixedRefs, [
    { id: 'g-moradia', tipo: 'grupo', name: '🏠 Moradia' },
    { id: 'g-saude',   tipo: 'grupo', name: '❤️ Saúde' },
  ]);
  assert.deepEqual(resolvido.guiltFreeRefs, [
    { id: 'g-lazer', tipo: 'grupo', name: '🎮 Lazer' },
  ]);
  assert.deepEqual(resolvido.recurringIncomeRefs, [
    { id: 'c-salario', tipo: 'categoria', name: '💼 Salário Líquido' },
  ]);
});

test('referência em texto continua virando referência textual, sem inventar ID', () => {
  const resolvido = resolveCategories(makeDb(ORCAMENTO), {
    fixedCategories: ['🏠 Moradia', { id: 'g-saude', rotulo: '❤️ Saúde', tipo: 'grupo' }],
  });
  assert.deepEqual(resolvido.fixedRefs, [
    { id: '', tipo: '', name: '🏠 Moradia' },
    { id: 'g-saude', tipo: 'grupo', name: '❤️ Saúde' },
  ]);
});

test('tipo ausente é inferido do catálogo em que o ID resolveu', () => {
  const resolvido = resolveCategories(makeDb(ORCAMENTO), {
    fixedCategories: [{ id: 'g-moradia', rotulo: 'antigo' }],
  });
  assert.deepEqual(resolvido.fixedRefs, [
    { id: 'g-moradia', tipo: 'grupo', name: '🏠 Moradia' },
  ]);
});

test('o caso que faltava: grupo renomeado continua sendo Fixos', () => {
  // "🏠 Moradia" vira "🏠 Casa" no app. A configuração não muda.
  const db = makeDb({
    ...ORCAMENTO,
    grupos: { ...ORCAMENTO.grupos, 'g-moradia': '🏠 Casa' },
  });
  const resolvido = resolveCategories(db, AB);
  assert.deepEqual(resolvido.fixedNames, ['🏠 Casa', '❤️ Saúde'],
    'o balde Fixos acompanha o nome novo — antes o grupo caía em "outros"');
  assert.deepEqual(resolvido.missing, []);
});

test('categoria de aporte renomeada continua achando o agendamento', () => {
  // É por este nome que `scheduledAportesForMonth` acha o agendamento que
  // DEFINE o alvo do pilar. Perdê-lo zera o alvo, e o pilar passa a estar
  // sempre cumprido — falha que se parece com sucesso.
  const db = makeDb({
    ...ORCAMENTO,
    categorias: { ...ORCAMENTO.categorias, 'c-res': '🐷 Colchão' },
  });
  assert.equal(resolveCategories(db, AB).savingsName, '🐷 Colchão');
});

test('referência apagada entra em missing e NÃO cai no rótulo guardado', () => {
  // Rótulo morto casaria zero linhas de qualquer forma: devolvê-lo só trocaria
  // um silêncio por outro. Mesma lição de actual/accounts.js.
  const db = makeDb({
    grupos: { 'g-saude': '❤️ Saúde', 'g-lazer': '🎮 Lazer' },
    categorias: ORCAMENTO.categorias,
  });
  const resolvido = resolveCategories(db, AB);
  assert.deepEqual(resolvido.fixedNames, ['❤️ Saúde']);
  assert.deepEqual(resolvido.missing, [
    { path: 'categorias.fixos', rotulo: '🏠 Moradia', id: 'g-moradia' },
  ]);
});

test('categoria única apagada devolve string vazia, nunca um nome inventado', () => {
  const db = makeDb({ grupos: ORCAMENTO.grupos, categorias: { 'c-salario': '💼 Salário Líquido' } });
  const resolvido = resolveCategories(db, AB);
  assert.equal(resolvido.investmentName, '');
  assert.equal(resolvido.savingsName, '');
  assert.equal(resolvido.missing.length, 2);
});

test('tombstone conta como apagada', () => {
  const db = makeDb(ORCAMENTO);
  db.prepare("UPDATE category_groups SET tombstone = 1 WHERE id = 'g-lazer'").run();
  const resolvido = resolveCategories(db, AB);
  assert.deepEqual(resolvido.guiltFreeNames, []);
  assert.equal(resolvido.missing[0].path, 'categorias.gastoLivre');
});

// ─── O formato antigo nunca deixa de funcionar ───────────────────────────────

test('string continua sendo o nome literal, e nunca vira missing', () => {
  // É o que se digita ao editar o arquivo à mão, e o que vale enquanto o
  // orçamento não está baixado. Um dia sem poder configurar seria pior do que
  // um dia sem resolução por ID.
  const legado = {
    fixedCategories: ['🏠 Moradia', '❤️ Saúde'],
    guiltFreeCategories: ['🎮 Lazer'],
    recurringIncomeCategories: ['💼 Salário Líquido'],
    investmentCategoryName: '📈 Investimentos',
    savingsCategoryName: '🐷 Reserva',
  };
  const resolvido = resolveCategories(makeDb(ORCAMENTO), legado);
  assert.deepEqual(resolvido.fixedNames, ['🏠 Moradia', '❤️ Saúde']);
  assert.equal(resolvido.savingsName, '🐷 Reserva');
  assert.deepEqual(resolvido.missing, []);

  // E o nome literal NÃO segue a renomeação — é o comportamento antigo,
  // preservado de propósito. Quem quer imunidade grava a referência.
  //
  // Repare no que ele NÃO faz: a string sai da resolução intacta, apontando para
  // um grupo que não existe mais. Não vira `missing`, porque aqui não há ID a
  // conferir; quem denuncia é `resolveClassification`, a jusante, em
  // `unmatched.fixed`. É exatamente o silêncio que a referência por ID fecha.
  const renomeado = makeDb({ ...ORCAMENTO, grupos: { ...ORCAMENTO.grupos, 'g-moradia': '🏠 Casa' } });
  const legadoRenomeado = resolveCategories(renomeado, legado);
  assert.deepEqual(legadoRenomeado.fixedNames, ['🏠 Moradia', '❤️ Saúde'],
    'a string continua sendo o nome VELHO, que não casa mais nenhuma linha');
  assert.deepEqual(legadoRenomeado.missing, []);

  // A mesma renomeação, com a configuração por ID: o balde acompanha.
  assert.deepEqual(resolveCategories(renomeado, AB).fixedNames, ['🏠 Casa', '❤️ Saúde']);
});

test('lista mista de string e referência resolve as duas', () => {
  const misto = { fixedCategories: ['❤️ Saúde', { id: 'g-moradia', rotulo: '🏠 Moradia', tipo: 'grupo' }] };
  assert.deepEqual(resolveCategories(makeDb(ORCAMENTO), misto).fixedNames, ['❤️ Saúde', '🏠 Moradia']);
});

test('referência sem tipo resolve procurando nos dois catálogos', () => {
  const semTipo = { fixedCategories: [{ id: 'g-moradia', rotulo: 'qualquer' }] };
  assert.deepEqual(resolveCategories(makeDb(ORCAMENTO), semTipo).fixedNames, ['🏠 Moradia']);
});

test('round trip parameters.json → projeção → nome vivo acompanha renomeação', () => {
  const p = baseParameters();
  p.categorias.fixos = [{ id: 'g-moradia', rotulo: '🏠 Moradia', tipo: 'grupo' }];
  p.categorias.gastoLivre = [{ id: 'g-lazer', rotulo: '🎮 Lazer', tipo: 'grupo' }];
  p.categorias.receitaRecorrente = [{ id: 'c-salario', rotulo: '💼 Salário Líquido', tipo: 'categoria' }];
  p.categorias.investimento = { id: 'c-inv', rotulo: '📈 Investimentos', tipo: 'categoria' };
  p.categorias.reserva = { id: 'c-res', rotulo: '🐷 Reserva', tipo: 'categoria' };
  writeParameters(p);
  config.reloadParameters();

  const db = makeDb(ORCAMENTO);
  assert.deepEqual(resolveCategories(db, config.actualBudget).fixedNames, ['🏠 Moradia']);
  db.prepare("UPDATE category_groups SET name = '🏠 Casa' WHERE id = 'g-moradia'").run();
  const depois = resolveCategories(db, config.actualBudget);
  assert.deepEqual(depois.fixedNames, ['🏠 Casa']);
  assert.equal(depois.investmentName, '📈 Investimentos');
  assert.equal(depois.savingsName, '🐷 Reserva');
});

test('resolveCategoryNames: configuração toda em string não abre banco e devolve os nomes', () => {
  const r = resolveCategoryNames({
    fixedCategories:           [' 🏠 Moradia '],
    guiltFreeCategories:       [],
    recurringIncomeCategories: ['💼 Salário Líquido'],
    investmentCategoryName:    '📈 Investimentos',
    savingsCategoryName:       '',
  });
  assert.deepEqual(r.fixedNames, ['🏠 Moradia']);
  assert.deepEqual(r.guiltFreeNames, []);
  assert.deepEqual(r.recurringIncomeNames, ['💼 Salário Líquido']);
  assert.equal(r.investmentName, '📈 Investimentos');
  assert.equal(r.savingsName, '');
  assert.deepEqual(r.missing, []);
});

test('resolveCategoryNames: banco ilegível devolve o rótulo configurado, não vazio', () => {
  const p = baseParameters();
  p.categorias.fixos = [{ id: 'g-moradia', rotulo: '🏠 Moradia', tipo: 'grupo' }];
  p.categorias.investimento = { id: 'c-inv', rotulo: '📈 Investimentos', tipo: 'categoria' };
  writeParameters(p);
  config.reloadParameters();
  // O dataDir do ambiente de teste é um diretório vazio: `withDb` lança, e o
  // fail-soft devolve o rótulo — mesmo contrato de `actual/accounts.js`.
  const r = resolveCategoryNames();
  assert.deepEqual(r.fixedNames, ['🏠 Moradia']);
  assert.equal(r.investmentName, '📈 Investimentos');
  assert.deepEqual(r.missing, []);
});

// ─── A migração acontece no save, e não pode inventar ────────────────────────

const SOURCES = {
  groups: [
    { id: 'g-moradia', name: '🏠 Moradia' },
    { id: 'g-saude',   name: '❤️ Saúde' },
    { id: 'g-ambiguo', name: '🔁 Repetido' },
  ],
  categories: [
    { id: 'c-salario', name: '💼 Salário Líquido' },
    { id: 'c-ambiguo', name: '🔁 Repetido' },
  ],
};

test('upgradeRefs promove nome conhecido a referência por ID', () => {
  assert.deepEqual(
    upgradeRefs(['🏠 Moradia', '❤️ Saúde'], SOURCES, undefined),
    [{ id: 'g-moradia', rotulo: '🏠 Moradia', tipo: 'grupo' },
      { id: 'g-saude', rotulo: '❤️ Saúde', tipo: 'grupo' }],
  );
});

test('nome AMBÍGUO fica string — escolher um ID seria escolher a errada em silêncio', () => {
  assert.deepEqual(upgradeRefs(['🔁 Repetido'], SOURCES, undefined), ['🔁 Repetido']);
});

test('nome desconhecido fica string — pode ser categoria que ainda não existe', () => {
  assert.deepEqual(upgradeRefs(['🚀 Futura'], SOURCES, undefined), ['🚀 Futura']);
});

test('referência já gravada é reusada VERBATIM, sem alteração fantasma', () => {
  // Reconstruí-la mudaria bytes sem mudar sentido, e a página abriria anunciando
  // alteração num campo em que ninguém tocou.
  const anterior = [{ id: 'g-moradia', rotulo: '🏠 Moradia', tipo: 'grupo', extra: 'preservado' }];
  assert.deepEqual(upgradeRefs(['🏠 Moradia'], SOURCES, anterior), anterior);
});

test('sem catálogo (orçamento não baixado) nada é promovido, e nada quebra', () => {
  assert.deepEqual(upgradeRefs(['🏠 Moradia'], {}, undefined), ['🏠 Moradia']);
  assert.equal(upgradeRefs('📈 Investimentos', {}, undefined), '📈 Investimentos');
});

test('valor único (categorias.investimento) promove igual à lista', () => {
  assert.deepEqual(upgradeRefs('💼 Salário Líquido', SOURCES, undefined),
    { id: 'c-salario', rotulo: '💼 Salário Líquido', tipo: 'categoria' });
});
