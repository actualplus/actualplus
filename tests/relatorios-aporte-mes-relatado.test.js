'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const reports = require('../actual/reports.js');

// Aportes diferentes em cada mês ao redor de outubro/2026. A edição de outubro
// enviada em novembro (no prazo) e em dezembro (atrasada) tem de ver a mesma
// série terminando em outubro; novembro só pode aparecer no relatório de hoje.
const APORTES = { 202607: 5000, 202608: 20000, 202609: 10000, 202610: 30000, 202611: 99999 };

function fixtureDb(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-aporte-mes-'));
  const dbPath = path.join(tmpDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures/actual-schema.sql'), 'utf8'));
  db.prepare('INSERT INTO preferences (id,value) VALUES (?,?)').run('budgetType', 'tracking');
  db.exec(`
    INSERT INTO accounts (id,name,offbudget,closed) VALUES
      ('abc123','Test Account',0,0),('inv001','Investimentos',1,0),('eco001','Economias',1,0);
    INSERT INTO category_groups (id,name,is_income) VALUES
      ('income','Receitas',1),('xfers','Xfers',0),('cost','Despesas',0);
    INSERT INTO categories (id,name,cat_group,is_income) VALUES
      ('salary','Salário','income',1),('c_invest','Investimentos','xfers',0),
      ('c_reserva','Economias','xfers',0),('c_mercado','Mercado','cost',0);
    INSERT INTO category_mapping (id,transferId) VALUES
      ('salary','salary'),('c_invest','c_invest'),('c_reserva','c_reserva'),('c_mercado','c_mercado');
    INSERT INTO payees (id,name) VALUES ('p1','Pessoa');
  `);
  const insert = db.prepare(`
    INSERT INTO transactions (id,acct,category,amount,date,transferred_id)
    VALUES (?,?,?,?,?,?)
  `);
  for (const [ym, amount] of Object.entries(APORTES)) {
    const date = Number(ym) * 100 + 15;
    const out = `aporte-${ym}-origem`;
    const inn = `aporte-${ym}-destino`;
    insert.run(out, 'abc123', 'c_invest', -Number(amount), date, inn);
    insert.run(inn, 'inv001', 'c_invest', Number(amount), date, out);
  }
  db.close();

  const orig = {
    dataDir: config.actualBudget.dataDir,
    directDbPath: config.actualBudget.directDbPath,
    fixedCategories: config.actualBudget.fixedCategories,
    guiltFreeCategories: config.actualBudget.guiltFreeCategories,
    investmentTarget: config.actualBudget.investmentTarget,
    savingsTarget: config.actualBudget.savingsTarget,
    reserveTargetMonths: config.actualBudget.reserveTargetMonths,
    recurringIncomeCategories: config.actualBudget.recurringIncomeCategories,
    contas: config.actualBudget.contas,
  };
  config.actualBudget.dataDir = tmpDir;
  config.actualBudget.directDbPath = dbPath;
  config.actualBudget.fixedCategories = [];
  config.actualBudget.guiltFreeCategories = [];
  config.actualBudget.investmentTarget = 0;
  config.actualBudget.savingsTarget = 0;
  config.actualBudget.reserveTargetMonths = 0;
  config.actualBudget.recurringIncomeCategories = [];
  config.actualBudget.contas = [
    { id: 'abc123', rotulo: 'Test Account', papel: 'corrente' },
    { id: 'inv001', rotulo: 'Investimentos', papel: 'investimento' },
    { id: 'eco001', rotulo: 'Economias', papel: 'reserva' },
  ];
  t.after(() => {
    Object.assign(config.actualBudget, orig);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  return tmpDir;
}

/** @param {{year?: number, month?: number, through?: Date}} [opts] */
function montarExtras({ year, month, through } = {}) {
  return reports.fetchMonthlyReportExtras({
    investmentAccountName: 'Investimentos',
    investmentCategoryName: 'Investimentos',
    savingsAccountName: 'Economias',
    savingsCategoryName: 'Economias',
    year, month, through,
  });
}

test('relatório de outubro tem os mesmos aportes no prazo e atrasado, terminando em outubro', async t => {
  fixtureDb(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 2, 12) });
  t.after(() => t.mock.timers.reset());
  const outubro = { year: 2026, month: 10, through: new Date(2026, 9, 31, 12) };
  const noPrazo = await montarExtras(outubro);
  t.mock.timers.setTime(new Date(2026, 11, 15, 12).getTime());
  const atrasado = await montarExtras(outubro);
  const esperado = { current: 30000, prev: 10000, max: 20000 };

  assert.deepEqual(noPrazo.aportes, esperado, 'novembro não pode poluir a série de outubro no prazo');
  assert.deepEqual(atrasado.aportes, esperado, 'novembro não pode poluir a série de outubro atrasada');
  assert.deepEqual(atrasado.aportes, noPrazo.aportes);
  assert.deepEqual(
    atrasado.achievements.filter(a => a.type === 'record_aporte' || a.type === 'aporte_up'),
    noPrazo.achievements.filter(a => a.type === 'record_aporte' || a.type === 'aporte_up'),
  );
});

test('relatório manual sem mês informado continua usando o último mês fechado de hoje', async t => {
  fixtureDb(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 15, 12) });
  t.after(() => t.mock.timers.reset());
  const emNovembro = await montarExtras();
  assert.deepEqual(emNovembro.aportes, { current: 30000, prev: 10000, max: 20000 });

  t.mock.timers.setTime(new Date(2026, 11, 15, 12).getTime());
  const emDezembro = await montarExtras();
  assert.deepEqual(emDezembro.aportes, { current: 99999, prev: 30000, max: 30000 });
});
