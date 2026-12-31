'use strict';
require('./_setup');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

// Banco e holerites 100% sintéticos (centavos). Mês fechado: 2026-08.
const REF = new Date(2026, 9, 15);

function setup() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-folha-test-'));
  const dir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(dir);
  const db = new Database(path.join(dir, 'db.sqlite'));
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER, isChild INTEGER, parent_id TEXT, transferred_id TEXT,
      acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0, financial_id TEXT);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE VIEW v_transactions AS SELECT id, amount, date, category, tombstone, isParent AS is_parent, transferred_id AS transfer_id,
      acct AS account, sort_order, NULL AS notes, NULL AS imported_payee, NULL AS schedule FROM transactions;
  `);
  const acc = db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)');
  acc.run('chk', 'Checking', 0, 0, 0, 0);
  acc.run('loan', 'Emprestimo', 1, 0, 0, 1);
  acc.run('inv', 'Investimentos', 1, 0, 0, 2);
  acc.run('pension', 'Previdencia', 1, 0, 0, 3);
  const grp = db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)');
  grp.run('g_inc', 'Receitas', 1, 0, 0, 0);
  grp.run('g_fix', 'Moradia', 0, 0, 0, 1);
  grp.run('g_free', 'Lazer', 0, 0, 0, 2);
  const cat = db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)');
  cat.run('c_sal', 'Qualquer nome', 'g_inc', 0, 1, 0, 0);
  cat.run('c_fix', 'Aluguel', 'g_fix', 0, 0, 0, 1);
  cat.run('c_free', 'Cinema', 'g_free', 0, 0, 0, 2);
  const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct, description) VALUES (?,?,?,?,?,?,?,?,?)');
  tx.run('sal', 650_000, 20260830, 'c_sal', 0, 0, null, 'chk', null);       // líquido do mensal
  tx.run('plr', 300_000, 20260815, 'c_sal', 0, 0, null, 'chk', null);       // líquido do PLR
  tx.run('rent', -500_000, 20260810, 'c_fix', 0, 0, null, 'chk', null);
  tx.run('movie', -100_000, 20260812, 'c_free', 0, 0, null, 'chk', null);
  db.close();
  return tmpDir;
}

function withTest(fn) {
  const tmpDir = setup();
  const saved = { ...config.actualBudget };
  Object.assign(config.actualBudget, {
    dataDir: tmpDir, transferGroupPatterns: ['xfer'], fixedCategories: ['Moradia'], guiltFreeCategories: ['Lazer'],
    fixedRatioMax: 0.7, guiltFreeRatioMax: 0.2, investmentRatioMin: 0, savingsRatioMin: 0,
    investmentAccountName: 'Investimentos',
  });
  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/insights.js')];
  try { fn(new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'))); }
  finally {
    Object.assign(config.actualBudget, saved);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/insights.js')];
  }
}

const rub = (codigo, tipo, valor, natureza, conta) => ({
  codigo, descricao: codigo, referencia: null, tipo, valor, natureza, saldoDevedor: null, ...(conta ? { conta } : {}),
});
function slip(tipo, competencia, disponibilidade, rubricas) {
  const venc = rubricas.filter(r => r.tipo === 'vencimento').reduce((s, r) => s + r.valor, 0);
  const desc = rubricas.filter(r => r.tipo === 'desconto').reduce((s, r) => s + r.valor, 0);
  return { competencia, tipo, parcela: null, rubricas, totalVencimentos: venc, totalDescontos: desc, liquido: venc - desc, disponibilidade, fgtsRecolher: 80_000 };
}
const mensal = (month, day) => slip('mensal', month, `${month}-${day}`, [
  rub('1', 'vencimento', 1_000_000, 'provento'), rub('2', 'desconto', 200_000, 'imposto'),
  rub('3', 'desconto', 100_000, 'consignado', 'loan'), rub('5', 'desconto', 50_000, 'previdencia'),
]);
const plr = () => slip('plr', '2026-07', '2026-08-15', [rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto')]);
const doc = (...list) => ({ schemaVersion: 2, naturezas: {}, bancos: {}, holerites: Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p])) });
/** Holerites com os vínculos de previdência por rubrica (`saveLinks`). */
const linked = (naturezas, ...list) => ({ ...doc(...list), naturezas });
/** Configuração de contas com a corretora e uma previdência distinta. */
const pensionContas = () => [
  { id: 'inv', rotulo: 'Investimentos', papel: 'investimento' },
  { id: 'pension', rotulo: 'Previdência', papel: 'previdencia' },
];
const report = (month, payslipDoc, options = {}) =>
  require('../actual/insights.js').fetchMonthlySpendingReport(month, undefined, 0, { referenceDate: REF, payslipDoc, ...options });

test('renda-base pela folha: bruto − impostos no lugar do líquido, extraordinário fora', () => {
  withTest(() => {
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 950_000);
    assert.equal(r.income.received, 800_000);
    assert.equal(r.income.effective, 800_000);
    assert.equal(r.income.payroll.state, 'regular');
    assert.equal(r.income.payroll.extraordinaryNet, 300_000);
  });
});

test('resultado do mês soma o extraordinário creditado; a base do Plano continua sem ele', () => {
  withTest(() => {
    const insights = require('../actual/insights.js');
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    // Base dos pilares: bruto − impostos da regular, com o PLR fora (950.000 → 800.000).
    assert.equal(r.income.received, 800_000);
    const allocation = insights.buildAllocationSummary(r, { isCurrentMonth: false });
    // Resultado: o que entrou (950.000) mais o ajuste da regular (800.000 − 650.000). O PLR de
    // 300.000 entrou no mês e continua na receita do Resultado, só sai da base dos pilares.
    assert.equal(allocation.monthResult.income, 1_100_000);
    assert.equal(allocation.monthResult.result, 1_100_000 - allocation.monthResult.expense);
    assert.equal(allocation.monthResult.cash,
      allocation.monthResult.result - allocation.monthResult.aportes - allocation.monthResult.consignadoPrincipal
        - allocation.monthResult.consignadoSemComposicao);
    // A exceção fica restrita à base dos pilares.
    assert.equal(r.income.effective, 800_000);
  });
});

test('resultado do mês não inventa extraordinário que não entrou na receita', () => {
  withTest(db => {
    // PLR no holerite, mas o líquido não caiu em categoria de renda: não há crédito a somar.
    db.prepare("DELETE FROM transactions WHERE id = 'plr'").run();
    db.close();
    const insights = require('../actual/insights.js');
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 650_000);
    const allocation = insights.buildAllocationSummary(r, { isCurrentMonth: false });
    assert.equal(allocation.monthResult.income, 800_000);
  });
});

test('líquido de holerite sem crédito na receita não encolhe a base', () => {
  withTest(db => {
    // PLR creditado no holerite, mas não lançado em categoria de renda (ainda não importado).
    db.prepare("DELETE FROM transactions WHERE id = 'plr'").run();
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 650_000);
    assert.equal(r.income.received, 800_000);
    assert.equal(r.income.effective, 800_000);
  });
});

test('líquido de holerite lançado fora da receita não encolhe a base', () => {
  withTest(db => {
    db.prepare("UPDATE transactions SET category = 'c_fix' WHERE id = 'plr'").run();
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 650_000);
    assert.equal(r.income.received, 800_000);
  });
});

test('vários extraordinários: só o que entrou na receita sai da base', () => {
  withTest(db => {
    db.prepare("DELETE FROM transactions WHERE id = 'plr'").run();
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)')
      .run('dec', 200_000, 20260820, 'c_sal', 0, 0, 'chk');
    db.close();
    const decimo = slip('decimoTerceiro', '2026-08', '2026-08-20', [
      rub('1', 'vencimento', 250_000, 'provento'), rub('2', 'desconto', 50_000, 'imposto'),
    ]);
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr(), decimo));
    assert.equal(r.income.receivedRaw, 850_000);
    assert.equal(r.income.received, 800_000);
  });
});

test('crédito de salário dividido em categorias de renda ainda casa com o líquido do holerite', () => {
  withTest(db => {
    // No Actual, um depósito dividido vira um pai isParent=1 e filhos com parent_id; o perímetro
    // ignora o pai e soma os filhos. O casamento precisa ver o total do split, não cada parte.
    db.prepare("DELETE FROM transactions WHERE id = 'sal'").run();
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, isChild, parent_id, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?,?,?)');
    tx.run('sal-pai', 650_000, 20260830, null, 0, 1, 0, null, null, 'chk');
    tx.run('sal-a', 400_000, 20260830, 'c_sal', 0, 0, 1, 'sal-pai', null, 'chk');
    tx.run('sal-b', 250_000, 20260830, 'c_sal', 0, 0, 1, 'sal-pai', null, 'chk');
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 950_000);
    assert.equal(r.income.payroll.state, 'regular');
    assert.equal(r.income.received, 800_000);
    assert.equal(r.income.payroll.baseAdjustment, -150_000);
  });
});

test('split de renda com filho negativo casa pelo total líquido do split', () => {
  withTest(db => {
    // Um estorno dentro do split de renda entra negativo em `income.received`; o total do split é
    // o líquido que casou com o holerite (700.000 − 50.000 = 650.000).
    db.prepare("DELETE FROM transactions WHERE id = 'sal'").run();
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, isChild, parent_id, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?,?,?)');
    tx.run('sal-pai', 650_000, 20260830, null, 0, 1, 0, null, null, 'chk');
    tx.run('sal-a', 700_000, 20260830, 'c_sal', 0, 0, 1, 'sal-pai', null, 'chk');
    tx.run('sal-b', -50_000, 20260830, 'c_sal', 0, 0, 1, 'sal-pai', null, 'chk');
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 950_000);
    assert.equal(r.income.payroll.state, 'regular');
    assert.equal(r.income.received, 800_000);
    assert.equal(r.income.payroll.baseAdjustment, -150_000);
  });
});

test('split com parte fora da receita não casa o líquido inteiro do holerite', () => {
  withTest(db => {
    db.prepare("DELETE FROM transactions WHERE id = 'sal'").run();
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, isChild, parent_id, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?,?,?)');
    tx.run('sal-pai', 650_000, 20260830, null, 0, 1, 0, null, null, 'chk');
    tx.run('sal-a', 500_000, 20260830, 'c_sal', 0, 0, 1, 'sal-pai', null, 'chk');
    tx.run('sal-b', 150_000, 20260830, 'c_free', 0, 0, 1, 'sal-pai', null, 'chk');
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 800_000);
    assert.equal(r.income.payroll.state, 'none');
    assert.equal(r.income.payroll.baseAdjustment, 0);
    assert.equal(r.income.received, 800_000);
  });
});

test('previdência já lançada na conta vinculada conta uma vez', () => {
  withTest(db => {
    config.actualBudget.contas = pensionContas();
    // O worker do holerite grava o desconto na própria conta de previdência (off-budget).
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct, notes) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('pen-in', 50_000, 20260823, null, 0, 0, null, 'pension', 'Holerite 2026-08 mensal: previdência');
    db.close();
    const r = report('2026-08', linked({ 5: { natureza: 'previdencia', conta: 'pension' } }, mensal('2026-08', '30')));
    assert.equal(r.investimento.budgetNet, 0);
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.spent, 50_000);
    assert.equal(r.pillars.investment.amount, 50_000);
  });
});

test('conta de investimento que É a conta vinculada: aporte lançado não soma de novo', () => {
  withTest(db => {
    // Configuração legada sem papel `investimento`: a conta de aporte é resolvida pelo nome.
    config.actualBudget.contas = [{ id: 'pension', rotulo: 'Previdência', papel: 'previdencia' }];
    config.actualBudget.investmentAccountName = 'Previdencia';
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('pen-in', 50_000, 20260830, null, 0, 0, 'chk-out', 'pension');
    tx.run('chk-out', -50_000, 20260830, null, 0, 0, 'pen-in', 'chk');
    db.close();
    const r = report('2026-08', linked({ 5: { natureza: 'previdencia', conta: 'pension' } }, mensal('2026-08', '30')));
    assert.equal(r.investimento.budgetNet, 50_000);
    assert.equal(r.investimento.payroll, 0);
    assert.equal(r.investimento.spent, 50_000);
    assert.equal(r.pillars.investment.amount, 50_000);
  });
});

test('aporte extra além do lançado não é suprimido nem duplica a previdência', () => {
  withTest(db => {
    config.actualBudget.contas = pensionContas();
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('inv-extra', 20_000, 20260831, null, 0, 0, 'chk-extra', 'inv');
    tx.run('chk-extra', -20_000, 20260831, null, 0, 0, 'inv-extra', 'chk');
    db.close();
    const r = report('2026-08', linked({ 5: { natureza: 'previdencia', conta: 'pension' } }, mensal('2026-08', '30')));
    assert.equal(r.investimento.budgetNet, 20_000);
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.spent, 70_000);
  });
});

test('previdência para conta distinta + aporte de mesmo valor na corretora contam os dois', () => {
  withTest(db => {
    config.actualBudget.contas = pensionContas();
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('inv-in', 50_000, 20260830, null, 0, 0, 'chk-out', 'inv');
    tx.run('chk-out', -50_000, 20260830, null, 0, 0, 'inv-in', 'chk');
    db.close();
    // O desconto de previdência vai para a conta 'pension'; a transferência igual vai para a corretora.
    const r = report('2026-08', linked({ 5: { natureza: 'previdencia', conta: 'pension' } }, mensal('2026-08', '30')));
    assert.equal(r.investimento.budgetNet, 50_000);
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.spent, 100_000);
    assert.equal(r.pillars.investment.amount, 100_000);
  });
});

test('vínculo pela própria rubrica também separa o destino do aporte', () => {
  withTest(db => {
    config.actualBudget.contas = pensionContas();
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('inv-in', 50_000, 20260830, null, 0, 0, 'chk-out', 'inv');
    tx.run('chk-out', -50_000, 20260830, null, 0, 0, 'inv-in', 'chk');
    db.close();
    const comConta = slip('mensal', '2026-08', '2026-08-30', [
      rub('1', 'vencimento', 1_000_000, 'provento'), rub('2', 'desconto', 200_000, 'imposto'),
      rub('5', 'desconto', 50_000, 'previdencia', 'pension'),
    ]);
    const r = report('2026-08', doc(comConta));
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.spent, 100_000);
  });
});

test('aporte de mesmo valor não suprime a previdência quando o destino é desconhecido', () => {
  withTest(db => {
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('inv-in', 50_000, 20260830, null, 0, 0, 'chk-out', 'inv');
    tx.run('chk-out', -50_000, 20260830, null, 0, 0, 'inv-in', 'chk');
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30')));
    assert.equal(r.investimento.budgetNet, 50_000);
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.spent, 100_000);
  });
});

test('aporte extra sozinho não substitui a previdência ausente da folha', () => {
  withTest(db => {
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('inv-extra', 20_000, 20260831, null, 0, 0, 'chk-extra', 'inv');
    tx.run('chk-extra', -20_000, 20260831, null, 0, 0, 'inv-extra', 'chk');
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30')));
    assert.equal(r.investimento.budgetNet, 20_000);
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.spent, 70_000);
  });
});

test('sem holerite regular a base segue a regra de hoje e diz "base sem holerite"', () => {
  withTest(() => {
    const r = report('2026-08', doc(plr()));
    assert.equal(r.income.effective, 950_000);
    assert.equal(r.income.payroll.state, 'none');
    assert.equal(report('2026-08', doc()).income.payroll.state, 'none');
  });
});

test('descontos da folha entram nos pilares, sem o principal do consignado', () => {
  withTest(() => {
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    // Sem contrato no mês, a composição dos 100.000 é desconhecida: não é
    // principal comprovado e não pode inflar Fixos nem o Resultado.
    assert.equal(r.fixos.spent, 500_000);
    assert.equal(r.fixos.budgetSpent, 500_000);
    assert.equal(r.fixos.payroll.total, 0);
    assert.equal(r.fixos.payroll.consignadoPrincipal, 0);
    assert.equal(r.fixos.payroll.consignadoSemComposicao, 100_000);
    assert.equal(r.pillars.fixed.amount, 500_000);
    assert.equal(r.pillars.fixed.pct, 63);
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.budgetNet, 0);
    assert.equal(r.investimento.spent, 50_000);
    assert.equal(r.pillars.investment.amount, 50_000);
    assert.equal(r.guiltFree.spent, 100_000);
  });
});

test('consignado: só encargos identificados entram em despesa; principal não contamina o resultado', () => {
  withTest(() => {
    const contractsDoc = { schemaVersion: 1, contas: { loan: { contrato: { numero: 'C1' }, prestacoes: [{
      vencimento: '2026-08-30', pagamento: '2026-08-30', saldoAnterior: 500_000, juros: 20_000,
      correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0, amortizacao: 80_000,
      amortizacaoJuros: 100_000, fgts: null, prestacao: 100_000, saldoApos: 420_000,
    }] } } };
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()), { contractsDoc });
    assert.equal(r.fixos.payroll.consignado, 20_000);
    assert.equal(r.fixos.payroll.consignadoPrincipal, 80_000);
    assert.equal(r.fixos.spent, 520_000, 'aluguel 500.000 + encargos 20.000');
    assert.equal(r.expenses.total, 620_000, 'fixos 520.000 + gasto livre 100.000');
  });
});

test('consignado com correção automática e separação de juros usa o valor lançado na dívida no mês', () => {
  withTest(db => {
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, tombstone, isParent, acct, financial_id) VALUES (?,?,?,?,?,?,?)');
    tx.run('corr', -30_000, 20260820, 0, 0, 'loan', 'correcao:loan:2026-08-20');
    tx.run('corr-old', -90_000, 20260720, 0, 0, 'loan', 'correcao:loan:2026-07-20');
    tx.run('manual', -5_000, 20260821, 0, 0, 'loan', null);
    db.close();
    const terms = { tipo: 'prefixado', taxa: { valor: 0.01, periodo: 'mensal' }, indice: null, diaBase: 20 };
    const conditions = separarJuros => ({ schemaVersion: 1, contas: { loan: { condicoes: terms, desde: '2026-06-01',
      ativadaEm: '2026-06-01', ultimoPeriodo: '2026-08-20', anteriores: [],
      ...(separarJuros === undefined ? {} : { separarJuros }) } } });
    const split = conditionsDoc => {
      const r = report('2026-08', doc(mensal('2026-08', '30')), { conditionsDoc });
      return [r.fixos.payroll.consignado, r.fixos.payroll.consignadoPrincipal,
        r.fixos.payroll.consignadoSemComposicao, r.fixos.payroll.consignadoService];
    };
    assert.deepEqual(split(conditions()), [30_000, 70_000, 0, 100_000]);
    assert.deepEqual(split(conditions(false)), [0, 0, 100_000, 100_000], 'separação desligada: sem composição');
    assert.deepEqual(split({ schemaVersion: 1, contas: {} }), [0, 0, 100_000, 100_000]);
  });
});

test('consignado sem composição fica fora do Resultado e da amortização, mas sai do caixa', () => {
  withTest(() => {
    const { buildAllocationSummary } = require('../actual/insights.js');
    const allocation = buildAllocationSummary(report('2026-08', doc(mensal('2026-08', '30'))));
    assert.equal(allocation.consignadoPrincipal, 0);
    assert.equal(allocation.consignadoSemComposicao, 100_000);
    const m = allocation.monthResult;
    assert.equal(m.consignadoPrincipal, 0);
    assert.equal(m.consignadoSemComposicao, 100_000);
    assert.equal(m.result, m.income - m.expense);
    assert.equal(m.cash, m.result - m.aportes - 100_000);
    assert.equal(allocation.unallocated, allocation.incomeBasis - allocation.signedUses - 100_000);
    assert.equal(allocation.unallocatedFromIncome, allocation.incomeBasis - allocation.realizedUses - 100_000);
    assert.equal(allocation.balance, allocation.incomeBasis - allocation.realizedUses - allocation.remainingUses - 100_000);
  });
});

test('consignado sem contrato no mês não inventa despesa: a parcela fica fora dos pilares', () => {
  withTest(() => {
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.fixos.payroll.consignado, 0);
    assert.equal(r.fixos.spent, 500_000);
    assert.equal(r.expenses.total, 600_000);
  });
});

test('empregador só aparece na linha própria: nem base nem pilares o contam', () => {
  withTest(() => {
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.payroll.employer, 80_000);
    assert.deepEqual(r.payroll.employerParts, { patrocinadora: 0, fgts: 80_000 });
    assert.equal(r.income.effective, 800_000);
    assert.equal(r.income.payroll.regularNet, 650_000);
    assert.equal(r.fixos.spent, 500_000);
  });
});

test('conta off-budget (empréstimo) e desconto da folha não contam duas vezes', () => {
  withTest(db => {
    // pagamento na conta do empréstimo, off-budget, com categoria: fora do orçamento
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)')
      .run('loanpay', -100_000, 20260820, 'c_fix', 0, 0, 'loan');
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30')));
    assert.equal(r.fixos.budgetSpent, 500_000);
    assert.equal(r.fixos.spent, 500_000);
  });
});

test('parcela conciliada sem composição permanece na despesa categorizada', () => {
  withTest(db => {
    db.prepare('INSERT INTO payees VALUES (?,?,?)').run('p_loan', 'Transfer', 'loan');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct, description) VALUES (?,?,?,?,?,?,?,?)')
      .run('inst', -100_000, 20260830, 'c_fix', 0, 0, 'chk', 'p_loan');
    db.close();
    const r = report('2026-08', doc(mensal('2026-08', '30')));
    assert.equal(r.income.payroll.regularLoanRecorded, 100_000);
    assert.equal(r.fixos.budgetSpent, 600_000);
    assert.equal(r.fixos.payroll.consignado, 0);
    assert.equal(r.fixos.payroll.consignadoSemComposicao, 0);
    assert.equal(r.payroll.loanPosted.unknownExpense, 100_000);
    assert.equal(r.fixos.spent, 600_000);
  });
});

test('mês corrente parcial: renda esperada pelo bruto − impostos do último regular, com a data do agendamento', () => {
  withTest(() => {
    const july = mensal('2026-07', '30');
    const now = new Date(2026, 7, 10);
    const r = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 650_000, { referenceDate: now, payslipDoc: doc(july), salaryPending: true });
    assert.equal(r.income.expected, 800_000);
    assert.equal(r.income.payroll.state, 'forecast');
  });
});

test('bloco anual: abatimento primeiro, resto na divisão configurada', () => {
  withTest(db => {
    // O principal do consignado saiu de Fixos; a despesa de orçamento extra
    // mantém o cenário de estouro do teto que este teste exercita.
    db.prepare("INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)")
      .run('extra_fix', -100_000, 20260811, 'c_fix', 0, 0, 'chk');
    db.close();
    config.actualBudget.extraordinarioReservaPct = 0.5;
    config.actualBudget.extraordinarioInvestimentoPct = 0.3;
    config.actualBudget.extraordinarioGastoLivrePct = 0.2;
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()), { extraordinaryYear: true });
    // base 800.000; teto fixos 560.000 vs 600.000 → excedente 40.000; livre 100.000 ≤ 160.000
    assert.deepEqual(r.extraordinary.months.map(m => [m.month, m.amount, m.excess, m.consumed, m.remaining]),
      [['2026-08', 300_000, 40_000, 40_000, 260_000]]);
    assert.deepEqual(r.extraordinary.split, { reserve: 130_000, investment: 78_000, guiltFree: 52_000 });
    // o abatimento não muda o veredito do pilar
    assert.equal(r.pillars.fixed.ok, false);
    config.actualBudget.extraordinarioReservaPct = 0.2;
    config.actualBudget.extraordinarioInvestimentoPct = 0.2;
    config.actualBudget.extraordinarioGastoLivrePct = 0.6;
    const custom = report('2026-08', doc(mensal('2026-08', '30'), plr()), { extraordinaryYear: true });
    assert.deepEqual(custom.extraordinary.split, { reserve: 52_000, investment: 52_000, guiltFree: 156_000 });
  });
});

test('página e Big4 (e-mail) mostram a mesma base e os mesmos percentuais', () => {
  withTest(() => {
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    const { _monthResultFromReport } = require('../actual/big4.js');
    const { pillarViews } = require('../web/plano-model.js');
    const cfg = { fixedRatioMax: 0.7, guiltFreeRatioMax: 0.2, investmentRatioMin: 0, savingsRatioMin: 0, guiltFreeCategories: ['Lazer'] };
    const month = _monthResultFromReport(r, cfg);
    const page = Object.fromEntries(pillarViews(r, false).map(v => [v.key, v]));
    assert.equal(month.income, r.income.effective);
    assert.equal(month.income, 800_000);
    assert.equal(month.fixed.pct, page.fixed.pct);
    assert.equal(month.fixed.amount, 500_000);
    assert.equal(month.guiltFree.pct, page.guiltFree.pct);
    assert.equal(month.investment.pct, page.investment.pct);
    assert.equal(month.investment.amount, 50_000);
  });
});

test('mês em andamento com holerite regular creditado: a base da folha vale como receita conhecida', () => {
  withTest(() => {
    const now = new Date(2026, 7, 31);
    const r = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 0,
      { referenceDate: now, payslipDoc: doc(mensal('2026-08', '30'), plr()) });
    assert.equal(r.income.effective, 800_000);
    assert.equal(r.income.pillarBase, 800_000);
    assert.equal(r.pillars.fixed.pct, 63);
  });
});

test('mediana de referência soma o que a folha esconde nos meses fechados', () => {
  withTest(db => {
    // salário líquido (650.000) na categoria recorrente nos quatro meses anteriores
    const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)');
    for (const [id, date] of [['s4', 20260430], ['s5', 20260530], ['s6', 20260630], ['s7', 20260730]]) insert.run(id, 650_000, date, 'c_sal', 0, 0, 'chk');
    db.close();
    config.actualBudget.recurringIncomeCategories = ['Qualquer nome'];
    const slips = [mensal('2026-08', '30'), mensal('2026-04', '30'), mensal('2026-05', '30'), mensal('2026-06', '30'), mensal('2026-07', '30')];
    const r = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 0,
      { referenceDate: new Date(2026, 7, 5), payslipDoc: doc(...slips) });
    assert.equal(r.income.referenceBase, 800_000);
  });
});

test('mês fechado: a alocação usa a base ajustada pela folha e guarda as entradas brutas à parte', () => {
  withTest(() => {
    const insights = require('../actual/insights.js');
    const r = report('2026-08', doc(mensal('2026-08', '30'), plr()));
    assert.equal(r.income.receivedRaw, 950_000);
    assert.equal(r.income.received, 800_000);
    const allocation = insights.buildAllocationSummary(r, { isCurrentMonth: false });
    assert.equal(allocation.incomeBasis, r.income.effective);
    assert.equal(allocation.incomeBasis, 800_000);
  });
});

test('referência: o extraordinário sai das amostras mesmo sem categorias recorrentes', () => {
  withTest(db => {
    const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)');
    for (const [id, month] of [['4', '04'], ['5', '05'], ['6', '06'], ['7', '07']]) {
      insert.run(`s${id}`, 650_000, Number(`2026${month}28`), 'c_sal', 0, 0, 'chk');
      insert.run(`p${id}`, 300_000, Number(`2026${month}15`), 'c_sal', 0, 0, 'chk');
    }
    db.close();
    config.actualBudget.recurringIncomeCategories = [];
    const slips = [];
    for (const m of ['04', '05', '06', '07']) {
      slips.push(mensal(`2026-${m}`, '28'), slip('plr', `2026-${m}`, `2026-${m}-15`,
        [rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto')]));
    }
    slips.push(mensal('2026-08', '30'));
    const r = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 0,
      { referenceDate: new Date(2026, 7, 5), payslipDoc: doc(...slips) });
    assert.equal(r.income.referenceBase, 800_000);
  });
});

test('previsão pela folha só soma a diferença com salário pendente', () => {
  withTest(() => {
    const july = mensal('2026-07', '30');
    const now = new Date(2026, 7, 10);
    const run = salaryPending => require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 650_000,
      { referenceDate: now, payslipDoc: doc(july), salaryPending });
    const semSalario = run(false);
    assert.equal(semSalario.income.payroll.state, 'none');
    assert.equal(semSalario.income.payroll.forecastDelta, 0);
    assert.equal(semSalario.income.expected, 650_000);
    const comSalario = run(true);
    assert.equal(comSalario.income.payroll.state, 'forecast');
    assert.equal(comSalario.income.expected, 800_000);
  });
});

test('holerite com disponibilidade futura não é realizado: fica fora da folha e da base, e vira previsão', () => {
  withTest(() => {
    const now = new Date(2026, 7, 10);
    const run = salaryPending => require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 650_000,
      { referenceDate: now, payslipDoc: doc(mensal('2026-08', '30')), salaryPending });
    const r = run(false);
    assert.equal(r.income.payroll.state, 'none');
    assert.equal(r.income.payroll.baseAdjustment, 0);
    assert.equal(r.fixos.payroll?.total ?? 0, 0);
    assert.equal(r.fixos.spent, r.fixos.budgetSpent);
    assert.equal(r.investimento.payroll ?? 0, 0);
    assert.equal(r.income.received, r.income.receivedRaw);
    // o salário pendente não é "creditado" só porque o holerite já foi importado
    const forecast = run(true);
    assert.equal(forecast.income.payroll.state, 'forecast');
    assert.equal(forecast.income.expected, 800_000);
  });
});

test('referência: outra receita recorrente não é apagada junto com o extraordinário de categoria excluída', () => {
  withTest(db => {
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c_plr', 'PLR', 'g_inc', 0, 1, 0, 3);
    const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)');
    for (const m of ['04', '05', '06', '07']) {
      insert.run(`s${m}`, 650_000, Number(`2026${m}28`), 'c_sal', 0, 0, 'chk');
      insert.run(`a${m}`, 200_000, Number(`2026${m}05`), 'c_sal', 0, 0, 'chk');   // aluguel recorrente
      insert.run(`p${m}`, 300_000, Number(`2026${m}15`), 'c_plr', 0, 0, 'chk');   // PLR fora das recorrentes
    }
    db.close();
    config.actualBudget.recurringIncomeCategories = ['Qualquer nome'];
    const slips = [mensal('2026-08', '30')];
    for (const m of ['04', '05', '06', '07']) {
      slips.push(mensal(`2026-${m}`, '28'), slip('plr', `2026-${m}`, `2026-${m}-15`,
        [rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto')]));
    }
    const r = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 0,
      { referenceDate: new Date(2026, 7, 5), payslipDoc: doc(...slips) });
    assert.equal(r.income.referenceBase, 1_000_000);
  });
});

for (const oldGroup of ['g_inc', 'g_free']) {
  test(`referência: PLR em categoria mesclada de ${oldGroup} sai da receita recorrente canônica`, () => {
    withTest(db => {
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c_old', 'Categoria antiga', oldGroup, 1, 0, 0, 3);
      db.prepare('INSERT INTO category_mapping VALUES (?,?)').run('c_old', 'c_sal');
      const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)');
      const slips = [mensal('2026-08', '30')];
      for (const m of ['04', '05', '06', '07']) {
        insert.run(`s${m}`, 650_000, Number(`2026${m}28`), 'c_sal', 0, 0, 'chk');
        insert.run(`p${m}`, 300_000, Number(`2026${m}15`), 'c_old', 0, 0, 'chk');
        slips.push(mensal(`2026-${m}`, '28'), slip('plr', `2026-${m}`, `2026-${m}-15`,
          [rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto')]));
      }
      db.close();
      config.actualBudget.recurringIncomeCategories = ['Qualquer nome'];
      const r = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 0,
        { referenceDate: new Date(2026, 7, 5), payslipDoc: doc(...slips) });
      assert.equal(r.income.referenceSource, 'median');
      assert.equal(r.income.referenceBase, 800_000);
    });
  });
}

for (const [label, exclude] of [
  ['conta fora do orçamento', "UPDATE accounts SET offbudget = 1 WHERE id = 'extra'"],
  ['conta apagada', "UPDATE accounts SET tombstone = 1 WHERE id = 'extra'"],
  ['conta USD', "UPDATE accounts SET name = 'Checking USD' WHERE id = 'extra'"],
  ['transferência vinculada', "UPDATE transactions SET transferred_id = 'other' WHERE acct = 'extra'"],
  ['grupo de transferência', "UPDATE category_groups SET name = 'xfer' WHERE id = 'g_extra'"],
  ['lançamento apagado', "UPDATE transactions SET tombstone = 1 WHERE acct = 'extra'"],
  ['lançamento pai', "UPDATE transactions SET isParent = 1 WHERE acct = 'extra'"],
  ['categoria apagada', "UPDATE categories SET tombstone = 1 WHERE id = 'c_extra'"],
  ['grupo apagado', "UPDATE category_groups SET tombstone = 1 WHERE id = 'g_extra'"],
  ['categoria de despesa homônima', "UPDATE category_groups SET is_income = 0 WHERE id = 'g_extra'"],
]) {
  test(`referência: extraordinário em ${label} não abate a receita recorrente`, () => {
    withTest(db => {
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('extra', 'Extra', 0, 0, 0, 3);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g_extra', 'Extras', 1, 0, 0, 3);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c_extra', 'Qualquer nome', 'g_extra', 0, 1, 0, 3);
      const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, acct) VALUES (?,?,?,?,?,?,?)');
      const slips = [mensal('2026-08', '30')];
      for (const m of ['04', '05', '06', '07']) {
        insert.run(`s${m}`, 650_000, Number(`2026${m}28`), 'c_sal', 0, 0, 'chk');
        insert.run(`p${m}`, 300_000, Number(`2026${m}15`), 'c_extra', 0, 0, 'extra');
        slips.push(mensal(`2026-${m}`, '28'), slip('plr', `2026-${m}`, `2026-${m}-15`,
          [rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto')]));
      }
      db.exec(exclude);
      db.close();
      config.actualBudget.recurringIncomeCategories = ['Qualquer nome'];
      const r = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 0,
        { referenceDate: new Date(2026, 7, 5), payslipDoc: doc(...slips) });
      assert.equal(r.income.referenceBase, 800_000);
    });
  });
}

test('comprometimento e histórico seguem com as entradas do banco, não com a base ajustada', () => {
  withTest(() => {
    const payslipDoc = doc(mensal('2026-08', '30'), plr());
    const r = report('2026-08', payslipDoc);
    assert.equal(r.income.received, 800_000);
    const { _receivedIncome } = require('../actual/comprometimento.js');
    const conn = new Database(path.join(config.actualBudget.dataDir, 'test-budget-id', 'db.sqlite'));
    assert.equal(_receivedIncome(conn, { payslipDoc })('2026-08'), 950_000);
    conn.close();
    const { _summarizeMonth } = require('../actual/historico.js');
    assert.equal(_summarizeMonth('2026-08', r).incomeReceived, 950_000);
  });
});

// ─── Previdência prevista em folha (folga até o salário) ─────────────────────

const NOW_AGO = new Date(2026, 7, 10);
const forecastReport = (payslipDoc, salaryPending = true) =>
  require('../actual/insights.js').fetchMonthlySpendingReport('2026-08', undefined, 650_000,
    { referenceDate: NOW_AGO, payslipDoc, salaryPending });

test('previdência prevista: salário pendente usa a do último mensal, sem mexer no realizado', () => {
  withTest(() => {
    const july = doc(mensal('2026-07', '30'));
    const previsto = forecastReport(july);
    const semSalario = forecastReport(july, false);
    assert.equal(previsto.investimento.payrollForecast, 50_000);
    assert.equal(semSalario.investimento.payrollForecast, 0, 'salário já creditado: nada a prever');
    assert.equal(previsto.investimento.payroll, 0, 'previsto não é realizado');
    assert.equal(previsto.investimento.spent, semSalario.investimento.spent);
    assert.equal(previsto.pillars.investment.amount, semSalario.pillars.investment.amount);
  });
});

test('previdência prevista: o holerite do mês, quando chega, vale no lugar da previsão', () => {
  withTest(() => {
    const r = forecastReport(doc(mensal('2026-07', '30'), mensal('2026-08', '05')));
    assert.equal(r.investimento.payroll, 50_000);
    assert.equal(r.investimento.payrollForecast, 0);
  });
});

test('previdência prevista: aporte já registrado na conta de destino não conta duas vezes', () => {
  withTest(db => {
    config.actualBudget.contas = [{ id: 'inv', rotulo: 'Investimentos', papel: 'previdencia' }];
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('inv-in', 50_000, 20260805, null, 0, 0, 'chk-out', 'inv');
    tx.run('chk-out', -50_000, 20260805, null, 0, 0, 'inv-in', 'chk');
    db.close();
    const r = forecastReport(linked({ 5: { natureza: 'previdencia', conta: 'inv' } }, mensal('2026-07', '30')));
    assert.equal(r.investimento.payrollForecast, 0);
  });
});

test('previdência prevista: sem holerite mensal anterior não há previsão', () => {
  withTest(() => {
    assert.equal(forecastReport(doc(plr())).investimento.payrollForecast, 0);
    assert.equal(forecastReport(null).investimento.payrollForecast, 0);
  });
});

test('metas da folga: a previsão soma à folha realizada, só para a folga', () => {
  withTest(() => {
    const { dailyBudgetGoals } = require('../actual/budget.js');
    const r = forecastReport(doc(mensal('2026-07', '30')));
    assert.equal(dailyBudgetGoals(r).investmentPayroll, 50_000);
    assert.equal(dailyBudgetGoals(r).investmentPayrollForecast, 50_000);
    assert.equal(dailyBudgetGoals({ investimento: { payroll: 30_000, payrollForecast: 0 } }).investmentPayroll, 30_000);
  });
});

/** A ferramenta lê o relatório real: três meses iguais ao de agosto, hoje em 10/09/2026. */
function independencia(payslipDoc, args) {
  const { runTool } = require('../daemon/mcp-tool-calls.js');
  const conta = (id, name, balance) => ({ id, name, balance, offbudget: id !== 'chk' });
  const accounts = { onBudget: [conta('chk', 'Checking', 100_000)],
    offBudget: [conta('inv', 'Investimentos', 500_000), conta('pension', 'Previdencia', 700_000)] };
  const mes = report('2026-08', payslipDoc); // lido já: o banco fictício some com `withTest`
  return runTool({ today: () => '2026-09-10', plano: async () => mes,
    cashMonth: async () => ({ receita: 950_000, despesa: 600_000 }), debtService: async () => null,
    contas: async () => ({ month: '2026-09', accounts, ptax: null, netWorthHistory: {} }) },
  'independencia_financeira', { janelaMeses: 3, ...args });
}

test('independência: o relatório real separa o aporte na corretora da previdência', async () => {
  const saved = { ...config.actualBudget };
  /** @type {Promise<any>[]} */
  let chamadas = [];
  withTest(db => {
    config.actualBudget.contas = pensionContas();
    const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct, description) VALUES (?,?,?,?,?,?,?,?,?)');
    tx.run('inv-out', -200_000, 20260820, null, 0, 0, 'inv-in', 'chk', null);
    tx.run('inv-in', 200_000, 20260820, null, 0, 0, 'inv-out', 'inv', null);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('sav', 'Economias', 1, 0, 0, 4);
    db.close();
    const folha = linked({ 5: { natureza: 'previdencia', conta: 'pension' } }, mensal('2026-08', '30'));
    chamadas = [independencia(folha, {}), independencia(folha, { incluirContas: ['pension'] })];
  });
  try {
    config.actualBudget.contas = pensionContas();
    const [padrao, comPrevidencia] = await Promise.all(chamadas);
    assert.equal(padrao.aporteAnual.valor, 30_000);
    assert.equal(padrao.aporteElegivelAnual.valor, 24_000);
    assert.equal(padrao.aporteForaDoElegivel.valor, 6_000);
    assert.equal(comPrevidencia.aporteElegivelAnual.valor, 30_000);
  } finally { Object.assign(config.actualBudget, saved); }
});

test('despesa média: o desconto em folha entra igual ao relatório mensal e o estorno abate', t => {
  const contractsDoc = { schemaVersion: 1, contas: { loan: { contrato: { numero: 'C1' }, prestacoes: [{
    vencimento: '2026-08-30', pagamento: '2026-08-30', saldoAnterior: 500_000, juros: 20_000,
    correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0, amortizacao: 80_000,
    amortizacaoJuros: 100_000, fgts: null, prestacao: 100_000, saldoApos: 420_000,
  }] } } };
  t.mock.method(require('../actual/holerite.js').payslipStore, 'read',
    () => doc(mensal('2026-08', '30')));
  t.mock.method(require('../actual/contratos-divida.js').debtContractsStore, 'read',
    () => contractsDoc);
  withTest(db => {
    db.prepare(`INSERT INTO transactions (id, amount, date, category, tombstone, isParent,
      transferred_id, acct) VALUES ('refund', 40000, 20260820, 'c_fix', 0, 0, NULL, 'chk')`).run();
    db.close();
    const average = require('../actual/insights.js').fetchAvgMonthlySpending(1, new Date(2026, 8, 1));
    // aluguel 500.000 − estorno 40.000 + encargos do consignado 20.000 + lazer 100.000
    assert.equal(average, 580_000);
    const monthly = require('../actual/insights.js').fetchMonthlySpendingReport('2026-08',
      undefined, 0, { referenceDate: new Date(2026, 8, 1) });
    assert.equal(average, monthly.expenses.total);
  });
});
