'use strict';
require('./_setup');
const fs = require('node:fs');
const path = require('node:path');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const {
  detectRecurring, detectRecurringEvidence, readRecurring, readRecurringEvidence, recurringKey,
} = require('../actual/recorrencias.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const ASOF = '2026-09-14';
let seq = 0;
/** @param {string} description @param {[string, number][]} charges  [data, centavos] */
function series(description, charges, extra = {}) {
  return charges.map(([date, amount]) => ({ id: `t${++seq}`, date, amount, description,
    category: '☁️ Assinaturas Online', account: 'Conta C', ...extra }));
}
const monthly = (day, months, amount) => months.map(m => [`2026-${String(m).padStart(2, '0')}-${day}`, amount]);
const find = (list, description) => list.find(s => s.description === description);

test('acento não apaga a letra: Água e Agua caem na mesma chave', () => {
  assert.equal(recurringKey('Água'), 'agua');
  assert.equal(recurringKey('ÁGUA'), 'agua');
  assert.equal(recurringKey('Condomínio'), recurringKey('Condominio'));
  assert.notEqual(recurringKey('Água'), recurringKey('Gua'), 'favorecidos distintos não se juntam');
});

test('nomes que só diferem em pontuação são o mesmo serviço', () => {
  assert.equal(recurringKey('APPLE.COM.BILL.'), recurringKey('APPLECOMBILL'));
  const rows = [
    ...series('APPLE.COM.BILL', [['2026-06-25', 10990], ['2026-08-25', 10990]]),
    ...series('APPLECOMBILL', [['2026-07-25', 10990]]),
    ...series('APPLE.COM.BILL.', [['2026-09-01', 10990]]),
  ];
  const result = detectRecurring(rows.filter(r => r.date <= '2026-08-25'), ASOF);
  assert.equal(result.active.length, 1);
  assert.equal(result.active[0].occurrences, 3);
});

test('dois valores do mesmo favorecido no mesmo dia são duas séries', () => {
  const rows = [
    ...series('OpenAI', monthly('27', [6, 7, 8], 9990)),
    ...series('OpenAI', monthly('27', [6, 7, 8], 349)),
  ];
  const result = detectRecurring(rows, ASOF);
  assert.deepEqual(result.active.map(s => s.amount), [9990, 349]);
  assert.equal(result.monthlyTotal, 10339);
});

test('duas ocorrências não bastam; compra repetida por coincidência não vira assinatura', () => {
  const result = detectRecurring([
    ...series('IFD.PIZZARIA EXEMPLO', [['2026-07-10', 7403], ['2026-08-09', 7403]]),
    ...series('Apple AppStore', [['2026-07-17', 9990], ['2026-08-16', 9990]]),
  ], ASOF);
  assert.deepEqual(result.active, []);
});

test('conta de consumo que varia mais de 10% não é série; a que estabiliza é', () => {
  const result = detectRecurring([
    ...series('ENERGIA', [['2026-06-06', 30878], ['2026-07-06', 48314], ['2026-08-06', 39000]]),
    ...series('AGUA', [['2026-06-06', 38674], ['2026-07-06', 39800], ['2026-08-06', 40100]]),
  ], ASOF);
  assert.deepEqual(result.active.map(s => s.description), ['AGUA']);
});

test('intervalo fora de 25–35 dias rompe a série; borda 25 e 35 entra', () => {
  const edges = detectRecurring(series('Borda', [['2026-06-01', 1000], ['2026-07-06', 1000], ['2026-07-31', 1000]]), ASOF);
  assert.equal(edges.active.length, 1, '35 e 25 dias são mensais');
  const long = detectRecurring(series('Longo', [['2026-05-31', 1000], ['2026-07-06', 1000], ['2026-08-05', 1000]]), ASOF);
  assert.deepEqual(long.active, [], '36 dias rompe: sobram duas');
});

test('avulso dentro do mês é pulado; compra frequente de valor parecido não é mensalidade', () => {
  // fixture sintético: piscina R$ 250 no dia 25 e um avulso de R$ 238 em 01/07.
  const pool = detectRecurring(series('Aulas de natação', [
    ['2026-05-25', 25000], ['2026-06-25', 25000], ['2026-07-01', 23800],
    ['2026-07-24', 25000], ['2026-08-25', 25000],
  ]), ASOF);
  assert.equal(pool.active[0].occurrences, 4);
  /** @type {[string, number][]} */
  const coffee = [];
  for (let day = 0; day < 90; day += 3) {
    coffee.push([new Date(Date.UTC(2026, 5, 15 + day)).toISOString().slice(0, 10), 900]);
  }
  assert.deepEqual(detectRecurring(series('Café da praça', coffee), ASOF).active, []);
});

test('reajuste exige patamar novo estável; oscilação pequena não é reajuste', () => {
  const result = detectRecurring([
    ...series('OPERADORA', [['2026-04-27', 12000], ['2026-05-26', 13380], ['2026-06-30', 13380], ['2026-07-31', 13380]]),
    ...series('SEGURADORA', [['2026-05-26', 3700], ['2026-06-25', 3700], ['2026-07-26', 3900]]),
    ...series('Seguro', [['2026-05-26', 10000], ['2026-06-25', 10200], ['2026-07-26', 10000], ['2026-08-25', 10000]]),
  ], ASOF);
  const phone = find(result.active, 'OPERADORA');
  assert.deepEqual(phone.change, { from: 12000, to: 13380, since: '2026-05-26', ratio: (13380 - 12000) / 12000 });
  assert.equal(find(result.active, 'SEGURADORA').change, null, 'uma cobrança no valor novo ainda não é patamar');
  assert.equal(find(result.active, 'Seguro').change, null, '2% é oscilação');
});

test('ativa até 50 dias sem cobrança; parada até 120 é notícia; depois some', () => {
  const at = (name, last) => series(name, [
    [new Date(Date.parse(last) - 60 * 864e5).toISOString().slice(0, 10), 1000],
    [new Date(Date.parse(last) - 30 * 864e5).toISOString().slice(0, 10), 1000],
    [last, 1000],
  ]);
  const result = detectRecurring([
    ...at('Atrasada', '2026-07-26'), ...at('Parada', '2026-07-25'),
    ...at('Parou em maio', '2026-05-18'), ...at('Parou há muito', '2026-05-16'),
  ], ASOF);
  assert.deepEqual(result.active.map(s => s.description), ['Atrasada']);
  assert.deepEqual(result.stopped.map(s => s.description), ['Parada', 'Parou em maio']);
  assert.equal(result.monthlyTotal, 1000, 'série parada não soma no total mensal');
});

test('nova só quando começou há até 90 dias e o favorecido não aparecia antes', () => {
  const result = detectRecurring([
    ...series('Nova', monthly('20', [6, 7, 8], 5000)),
    ...series('Há 96 dias', monthly('10', [6, 7, 8], 5000)),
    ...series('Voltou', [['2026-01-20', 5000], ...monthly('20', [6, 7, 8], 5000)]),
    ...series('Antiga', monthly('10', [3, 4, 5, 6, 7, 8], 5000)),
  ], ASOF);
  assert.equal(find(result.active, 'Nova').isNew, true, '20/06 está a 86 dias');
  assert.equal(find(result.active, 'Há 96 dias').isNew, false);
  assert.equal(find(result.active, 'Voltou').isNew, false);
  assert.equal(find(result.active, 'Antiga').isNew, false);
});

test('Pix com CPF ou CNPJ no lugar do nome e descrição vazia ficam de fora', () => {
  const result = detectRecurring([
    ...series('444.444.444-44', monthly('05', [6, 7, 8], 40000)),
    ...series('12.345.678/0001-90', monthly('05', [6, 7, 8], 40000)),
    ...series('', monthly('05', [6, 7, 8], 40000)),
  ], ASOF);
  assert.deepEqual(result.active, []);
});

test('perímetro do banco: só saída BRL do orçamento, sem transferência, receita nem Xfers', t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, transfer_acct TEXT);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT, category TEXT,
      description TEXT, imported_description TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0,
      transferred_id TEXT);
    INSERT INTO accounts VALUES ('brl', 'Conta C', 0, 0), ('usd', 'Conta em Dólar (USD)', 0, 0), ('off', 'Reserva', 1, 0);
    INSERT INTO category_groups VALUES ('g', 'Pessoal', 0), ('inc', 'Receitas', 1), ('x', '🔄 Xfers', 0);
    INSERT INTO categories VALUES ('sub', 'Assinaturas', 'g'), ('sal', 'Salário', 'inc'), ('xf', 'Transferência', 'x');
    INSERT INTO payees VALUES ('spotify', 'Spotify', NULL), ('reserva', 'Reserva', 'off');
  `);
  const insert = db.prepare(`INSERT INTO transactions VALUES (@id, @date, @amount, @acct, @category, @description,
    @imported_description, @tombstone, @isParent, @transferred_id)`);
  const add = (prefix, props) => [20260610, 20260710, 20260810].forEach((date, i) => insert.run({
    id: `${prefix}${i}`, date, amount: -3190, acct: 'brl', category: 'sub', description: 'spotify',
    imported_description: null, tombstone: 0, isParent: 0, transferred_id: null, ...props }));
  add('ok', {});
  add('usd', { acct: 'usd', description: null, imported_description: 'Netflix USD' });
  add('off', { acct: 'off', description: null, imported_description: 'Off budget' });
  add('xfer', { description: 'reserva' });
  add('grupo', { category: 'xf', description: null, imported_description: 'Aporte' });
  add('receita', { category: 'sal', description: null, imported_description: 'Estorno salário' });
  add('sem-cat', { category: null, description: null, imported_description: 'Sem categoria mensal' });
  const result = readRecurring(db, new Date('2026-09-14T12:00:00'));
  assert.deepEqual(result.active.map(s => s.description).sort(), ['Sem categoria mensal', 'Spotify']);
  assert.equal(result.windowStart, '2025-08-11');
});

test('view do card: total mensal, etiquetas com de/para e parada com a última data', () => {
  const { buildRecurringView } = require('../web/insights-model.js');
  const { buildRecurringFixture } = require('../tools/screenshots/recurring-fixture.js');
  const view = buildRecurringView(buildRecurringFixture(new Date('2026-06-12T14:00:00')));
  assert.equal(view.countLabel, '7 pagamentos ativos');
  const phone = view.active.find(row => row.description === 'OPERADORA CONECTA');
  assert.deepEqual(phone.tags.map(tag => [tag.kind, tag.text]), [['up', 'reajuste +11,5%']]);
  assert.match(phone.tags[0].tooltip, /^De R\$.120,00 para R\$.133,80 a partir de \d{2}\/\d{2}$/);
  assert.equal(view.active.filter(row => row.tags.some(tag => tag.kind === 'new')).length, 2);
  assert.match(view.stopped[0].lastLabel, /^último pagamento em \d{2}\/\d{2}$/);

  const down = buildRecurringView({ monthlyTotal: 900, stopped: [], active: [{ key: 'k', description: 'Plano',
    category: null, account: 'Banco', amount: 900, since: '2026-01-05', lastDate: '2026-06-05', occurrences: 6,
    isNew: false, change: { from: 1000, to: 900, since: '2026-05-05', ratio: -0.1 } }] });
  assert.equal(down.countLabel, '1 pagamento ativo');
  assert.deepEqual(down.active[0].tags.map(tag => [tag.kind, tag.text]), [['down', 'reajuste −10%']]);
  assert.equal(down.active[0].detail, 'Banco', 'sem categoria, o detalhe é só a conta');
  assert.equal(buildRecurringView({ monthlyTotal: 0, active: [], stopped: [] }).empty, true);
});

// ─── Identidade e evidência das séries ──────────────────────────────────────

const LEGACY_KEYS = ['key', 'description', 'category', 'account', 'amount', 'since', 'lastDate',
  'occurrences', 'isNew', 'change'];
const legacy = result => ({ monthlyTotal: result.monthlyTotal,
  ...Object.fromEntries(['active', 'stopped'].map(list => [list, result[list].map(
    item => Object.fromEntries(LEGACY_KEYS.map(key => [key, item[key]])))])) });
const charge = (id, date, amount, extra = {}) => ({ id, date, amount, description: 'Plano',
  category: 'Casa', account: 'Banco', categoryId: 'c1', accountId: 'a1', payeeId: 'p1', ...extra });
const THREE = [charge('m6', '2026-06-10', 1000), charge('m7', '2026-07-10', 1000),
  charge('m8', '2026-08-10', 1100)];

test('as chaves atuais saem iguais, com os campos novos ao lado', () => {
  const result = detectRecurringEvidence(THREE, ASOF);
  assert.deepEqual(legacy(result), detectRecurring(THREE, ASOF), 'as telas veem as mesmas séries');
  assert.deepEqual(detectRecurring(THREE, ASOF), { monthlyTotal: 1100, stopped: [], active: [{ key: 'plano',
    description: 'Plano', category: 'Casa', account: 'Banco', amount: 1100, since: '2026-06-10',
    lastDate: '2026-08-10', occurrences: 3, isNew: false, change: null }] });
  const [item] = result.active;
  assert.deepEqual(item.charges.map(row => [row.id, row.date, row.amount, row.scheduleId]),
    [['m6', '2026-06-10', 1000, null], ['m7', '2026-07-10', 1000, null],
      ['m8', '2026-08-10', 1100, null]]);
  assert.deepEqual([item.categoryId, item.accountId, item.payeeId, item.varies],
    ['c1', 'a1', 'p1', []]);
  assert.deepEqual(item.amounts, { median: 1000, min: 1000, max: 1100 });
  assert.deepEqual(item.intervals, { median: 30.5, min: 30, max: 31 });
});

test('duas faixas do mesmo favorecido têm identidades distintas', () => {
  const rows = [...THREE,
    ...['06', '07', '08'].map(m => charge(`x${m}`, `2026-${m}-10`, 5000))];
  const ids = detectRecurringEvidence(rows, ASOF).active.map(item => item.seriesId);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.match(id, /^serie-[0-9a-f]{16}$/);
});

test('identidade estável com uma cobrança a mais e quando o início sai da janela', () => {
  const [before] = detectRecurringEvidence(THREE, ASOF).active;
  assert.match(before.seriesId, /^serie-/);
  const grown = [...THREE, charge('m9', '2026-09-10', 1100)];
  assert.equal(detectRecurringEvidence(grown, ASOF).active[0].seriesId, before.seriesId);
  const [cut] = detectRecurringEvidence(grown.slice(1), ASOF, grown).active;
  assert.equal(cut.seriesId, before.seriesId);
  assert.equal(cut.occurrences, 3);
});

test('conta, categoria e favorecido que variam são declarados, não trocados pelo último', () => {
  const rows = [THREE[0], THREE[1], charge('m8', '2026-08-10', 1100,
    { account: 'Outro', accountId: 'a2', categoryId: null, category: null, payeeId: 'p2' })];
  const [item] = detectRecurringEvidence(rows, ASOF).active;
  assert.deepEqual([item.accountId, item.categoryId, item.payeeId], [null, null, null]);
  assert.deepEqual(item.varies, ['conta', 'categoria', 'favorecido']);
  assert.deepEqual([item.accountIds, item.categoryIds, item.payeeIds],
    [['a1', 'a2'], ['c1', null], ['p1', 'p2']]);
  assert.equal(item.account, 'Outro', 'a chave atual segue com o último');
});

test('leitura: IDs, favorecido mesclado, split contado uma vez com o vínculo do pai', t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.exec(`INSERT INTO accounts (id, name, offbudget) VALUES ('a1', 'Banco', 0);
    INSERT INTO category_groups (id, name, is_income) VALUES ('g', 'Casa', 0);
    INSERT INTO categories (id, name, cat_group) VALUES ('c1', 'Contas', 'g');
    INSERT INTO category_mapping VALUES ('velha', 'c1');
    INSERT INTO payees (id, name) VALUES ('antigo', 'Plano'), ('novo', 'Plano');
    INSERT INTO payee_mapping VALUES ('antigo', 'novo'), ('novo', 'novo');`);
  const insert = db.prepare(`INSERT INTO transactions (id, acct, amount, date, category,
    description, isParent, isChild, parent_id, schedule) VALUES (?, 'a1', ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const [m, payee] of [['06', 'antigo'], ['07', 'novo'], ['08', 'novo']]) {
    insert.run(`pai${m}`, -3000, Number(`2026${m}10`), null, payee, 1, 0, null, 's1');
    insert.run(`filho${m}`, -3000, Number(`2026${m}10`), 'c1', payee, 0, 1, `pai${m}`, null);
  }
  const [item] = readRecurringEvidence(db, new Date('2026-09-14T12:00:00')).active;
  assert.equal(item.occurrences, 3);
  assert.deepEqual(item.charges.map(row => [row.id, row.scheduleId, row.split]),
    [['filho06', 's1', true], ['filho07', 's1', true], ['filho08', 's1', true]]);
  assert.deepEqual([item.accountId, item.categoryId, item.payeeId, item.varies],
    ['a1', 'c1', 'novo', []]);
});

test('cobrança antiga de valor próximo não troca a identidade da série', () => {
  const old = charge('velho', '2024-01-10', 1150);
  const idWith = rows => detectRecurringEvidence(rows, ASOF, [old, ...rows]).active[0].seriesId;
  const grown = [...THREE, charge('m9', '2026-09-10', 1100)];
  assert.equal(idWith(grown), idWith(THREE));
  assert.equal(idWith(THREE), detectRecurringEvidence(THREE, ASOF).active[0].seriesId);
});

test('duas séries de valores próximos: IDs distintos em cada leitura enquanto a janela anda', () => {
  const rows = [];
  for (let month = 0; month < 18; month++) {
    const stamp = `${2025 + Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, '0')}`;
    rows.push(charge(`a${month}`, `${stamp}-05`, 1000), charge(`b${month}`, `${stamp}-20`, 1150));
  }
  let detected = 0;
  for (const asOf of ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30']) {
    const start = `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}`;
    const seen = rows.filter(row => row.date <= asOf);
    const result = detectRecurringEvidence(seen.filter(row => row.date >= start), asOf, seen);
    const ids = [...result.active, ...result.stopped].map(item => item.seriesId);
    assert.equal(new Set(ids).size, ids.length, asOf);
    detected += ids.length;
  }
  assert.ok(detected >= 8, 'o cenário detecta duas séries em cada leitura');
});

test('compra parcelada identificada pelo banco não vira pagamento recorrente', t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, transfer_acct TEXT);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT, category TEXT,
      description TEXT, imported_description TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0,
      transferred_id TEXT, parent_id TEXT, raw_synced_data TEXT);
    INSERT INTO accounts VALUES ('cc', 'Cartão', 0, 0);
  `);
  const insert = db.prepare(`INSERT INTO transactions (id, date, amount, acct, imported_description,
    isParent, parent_id, raw_synced_data) VALUES (?, ?, -5000, 'cc', ?, ?, ?, ?)`);
  const parcela = n => JSON.stringify({ creditCardMetadata: { installmentNumber: n, totalInstallments: 6 } });
  [20260610, 20260710, 20260810].forEach((date, i) => {
    insert.run(`p${i}`, date, 'Loja parcelada', 0, null, parcela(i + 1));
    insert.run(`pai${i}`, date, 'Loja dividida', 1, null, parcela(i + 1));
    insert.run(`filho${i}`, date, 'Loja dividida', 0, `pai${i}`, null);
    insert.run(`a${i}`, date, 'Assinatura', 0, null, JSON.stringify({ creditCardMetadata: {} }));
    insert.run(`m${i}`, date, 'Conta manual', 0, null, null);
  });
  const now = new Date('2026-09-14T12:00:00');
  for (const read of [readRecurring, readRecurringEvidence]) {
    const result = read(db, now);
    assert.deepEqual(result.active.map(s => s.description).sort(), ['Assinatura', 'Conta manual']);
    assert.equal(result.monthlyTotal, 10000);
  }
});
