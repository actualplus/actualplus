'use strict';
// Regressão: `listar_tags` precisa ler o catálogo cadastrado completo. Um teto na
// origem da leitura excluía registros em silêncio acima de 1.001 tags: o total
// ficava menor, a busca não alcançava as tags do fim e uma tag oculta observada
// nas notas aparecia como não cadastrada e não oculta.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { writeParameters } = require('./_setup');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-tags-catalogo-'));
const budgetDir = path.join(tmp, 'budget');
const budgetDb = path.join(budgetDir, 'db.sqlite');
fs.mkdirSync(budgetDir, { recursive: true });

// 1.005 tags comuns no começo da ordem alfabética e, no fim, uma oculta e uma
// comum: com o teto antigo (1.001) as duas últimas ficavam fora do catálogo.
const NORMAL = 1005;
const HIDDEN = 'zzz-oculta';
const FINAL = 'zzz-final';
const TOTAL = NORMAL + 2;

const db = new Database(budgetDb);
db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
const insert = db.prepare('INSERT INTO tags (id, tag, color, description, hidden, tombstone) VALUES (?, ?, NULL, NULL, ?, 0)');
db.transaction(() => {
  for (let i = 1; i <= NORMAL; i++) insert.run(`tag-${i}`, `tag-${String(i).padStart(4, '0')}`, 0);
  insert.run('tag-oculta', HIDDEN, 1);
  insert.run('tag-final', FINAL, 0);
})();
db.close();

process.env.ACTUALPLUS_CACHE_DIR = tmp;
process.env.AB_DIRECT_DB_PATH = budgetDb;
writeParameters();

const { runTool, defaultSources } = require('../daemon/mcp-tool-calls.js');

const RANGE = { from: '2026-06-01', to: '2026-06-30' };
const TX = [{ id: 't1', date: '2026-06-05', amount: -1000, notes: `#${HIDDEN}`,
  flowKind: 'despesa', currency: 'BRL', offBudget: false, transferAccount: null }];

/** Fontes reais, com as transações do período em memória (o teste é do catálogo de tags). */
const sources = () => ({ ...defaultSources(), transactions: async month => (month === '2026-06' ? TX : []) });

test('listar_tags carrega o catálogo cadastrado completo acima de 1.001 tags', async () => {
  assert.equal((await defaultSources().tags()).length, TOTAL);
  const out = await runTool(sources(), 'listar_tags', { ...RANGE, limit: 5 });
  assert.equal(out.totalCount, TOTAL - 1, 'a oculta fica fora da contagem padrão');
  assert.equal(out.rows.length, 5);
});

test('busca alcança uma tag do fim da lista', async () => {
  const out = await runTool(sources(), 'listar_tags', { ...RANGE, busca: FINAL });
  assert.equal(out.totalCount, 1);
  assert.deepEqual(out.rows.map(row => [row.tag, row.registered, row.hidden]), [[FINAL, true, false]]);
});

test('tag oculta do fim da lista não vira não cadastrada quando incluirOcultas é false', async () => {
  const semOcultas = await runTool(sources(), 'listar_tags', RANGE);
  assert.equal(semOcultas.rows.some(row => row.tag === HIDDEN), false, 'não pode reaparecer como observada');
  const comOcultas = await runTool(sources(), 'listar_tags', { ...RANGE, incluirOcultas: true, busca: HIDDEN });
  const oculta = comOcultas.rows.find(row => row.tag === HIDDEN);
  assert.ok(oculta, 'a oculta cadastrada continua no catálogo quando pedida');
  assert.deepEqual([oculta.registered, oculta.hidden], [true, true]);
  assert.equal(comOcultas.totalCount, 1);
  assert.equal((await runTool(sources(), 'listar_tags', { ...RANGE, incluirOcultas: true, limit: 200 })).totalCount, TOTAL);
});
