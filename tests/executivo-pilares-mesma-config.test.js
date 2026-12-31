'use strict';
// @ts-check
// O Executivo mensal e o Plano Consciente mostram, para o mesmo mês, os mesmos
// pilares: valor, meta, unidade da meta, veredito e contagem. O Executivo recebe
// a configuração inteira dos pilares e precisa repassá-la sem perder campo novo.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const PILLARS = ['fixed', 'investment', 'savings', 'guiltFree'];

test('Executivo mensal e Plano Consciente avaliam os quatro pilares com a mesma configuração', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-pilares-'));
  const dbPath = path.join(tmpDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.prepare("INSERT INTO preferences (id, value) VALUES ('budgetType', 'tracking')").run();

  const account = db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, ?)');
  account.run('abc123', 'Test Account', 0, 0, 1);
  account.run('inv001', 'Investimentos', 1, 0, 2);
  account.run('eco001', 'Economias', 1, 0, 3);

  const group = db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)');
  group.run('g_receitas', 'Receitas', 1, 0);
  group.run('g_casa', 'Casa', 0, 0);
  group.run('g_pessoal', 'Pessoal', 0, 0);

  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, ?)');
  category.run('c_salario', 'Salário', 'g_receitas', 1, 0);
  category.run('c_aluguel', 'Aluguel', 'g_casa', 0, 0);
  category.run('c_lazer', 'Lazer', 'g_pessoal', 0, 0);

  const mapping = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)');
  for (const id of ['c_salario', 'c_aluguel', 'c_lazer']) mapping.run(id, id);

  const tx = db.prepare(`INSERT INTO transactions
    (id, acct, category, amount, description, date, transferred_id, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
  tx.run('salario-jun', 'abc123', 'c_salario', 770000, null, 20260605, null);
  tx.run('aluguel-jun', 'abc123', 'c_aluguel', -400000, null, 20260606, null);
  tx.run('lazer-jun', 'abc123', 'c_lazer', -50000, null, 20260607, null);
  // Desconto de previdência já lançado como aporte na conta de Investimentos.
  tx.run('previdencia-out', 'abc123', null, -30000, null, 20260610, 'previdencia-in');
  tx.run('previdencia-in', 'inv001', null, 30000, null, 20260610, 'previdencia-out');
  db.close();

  config.actualBudget.directDbPath = dbPath;
  config.actualBudget.contas = [
    { id: 'abc123', rotulo: 'Test Account', papel: 'corrente' },
    { id: 'inv001', rotulo: 'Investimentos', papel: 'investimento' },
    { id: 'eco001', rotulo: 'Economias', papel: 'reserva' },
    { id: 'inv001', rotulo: 'Investimentos', papel: 'previdencia' },
  ];
  config.actualBudget.fixedCategories = ['Casa'];
  config.actualBudget.guiltFreeCategories = ['Pessoal'];
  config.actualBudget.investmentCategoryName = 'Investimentos';
  config.actualBudget.savingsCategoryName = 'Economias';
  config.actualBudget.investmentRatioMin = 0.05;
  config.actualBudget.savingsRatioMin = 0.05;

  const { payslipStore } = require('../actual/holerite.js');
  t.mock.method(payslipStore, 'read', () => ({ schemaVersion: 2, naturezas: {}, bancos: {}, holerites: {
    '2026-06:mensal': {
      competencia: '2026-06', tipo: 'mensal', parcela: null, fgtsRecolher: 0,
      disponibilidade: '2026-06-05', totalVencimentos: 800000, totalDescontos: 30000, liquido: 770000,
      rubricas: [
        { codigo: '1', descricao: '1', referencia: null, tipo: 'vencimento', valor: 800000, natureza: 'provento', saldoDevedor: null },
        { codigo: '5', descricao: '5', referencia: null, tipo: 'desconto', valor: 30000, natureza: 'previdencia', saldoDevedor: null },
      ],
    },
  } }));
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 12) });

  delete require.cache[require.resolve('../actual/reports.js')];
  delete require.cache[require.resolve('../actual/index.js')];
  const { fetchMonthlyReportExtras, fetchBig4History } = require('../actual');
  const { big4Cfg } = require('../config/big4.js');

  const cfg = big4Cfg();
  const minutos = await fetchMonthlyReportExtras({ ...cfg, budgetContextByMonth: null });
  const plano = await fetchBig4History(1, cfg, { referenceDate: new Date(2026, 6, 15, 12) });
  const mes = plano.history.find(entry => entry.monthKey === '2026-06');
  assert.ok(mes, 'histórico do Plano deve ter junho de 2026');
  assert.ok(minutos.big4, 'Executivo deve ter o Big 4 do mês anterior');

  for (const key of PILLARS) {
    assert.deepEqual(minutos.big4[key], mes[key], `pilar ${key} diverge entre Executivo e Plano Consciente`);
  }
  assert.equal(minutos.big4.investment.amount, 30000, 'previdência lançada como aporte não soma duas vezes');
  assert.equal(minutos.big4.investment.targetAmount, 40000, 'piso de 5% sobre a receita-base');
  assert.equal(minutos.big4.savings.targetAmount, 40000, 'piso de 5% sobre a receita-base');
});
