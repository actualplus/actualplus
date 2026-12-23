'use strict';
// Auditoria de categorias/grupos + padrão de despesas + aderência Big-4, contra
// uma cópia read-only da base de produção. Complementa tools/budget_analysis.js
// (que foca em forecast) com uma leitura estrutural: catálogo de categorias,
// categorias sem uso, assinaturas, taxa de categorização, e orçado-vs-realizado
// mês a mês. Reaproveita os helpers de actual/*.js — nenhuma query nova aqui
// além das puramente estruturais (grupos/categorias/uso).
//
// Uso:
//   AB_DIRECT_DB_PATH=<db.sqlite> node tools/category_analysis.js [N]
//
//   [N]  Quantos meses de histórico (default: 6)
//
// Copiar DB de produção:
//   scp deploy@example-host:/var/lib/actualplus/actual-budget/Example-Budget/db.sqlite /tmp/budget.sqlite
//   AB_DIRECT_DB_PATH=/tmp/budget.sqlite node tools/category_analysis.js
//
// Saídas:
//   §1  Estrutura        — grupos/categorias, categorias sem uso na janela
//   §2  Top despesas     — maiores categorias por média mensal (exclui Xfers/Receitas)
//   §3  Assinaturas       — cobranças recorrentes (actual/recorrencias.js)
//   §4  Categorização     — taxa de categorização por mês (todas as contas)
//   §5  Big 4             — histórico por pilar + aderência + meses seguidos
//   §6  Reserva           — saldo vs meta de RESERVE_TARGET_MONTHS
//   §7  Orçado x Realizado — por mês: estouros e categorias sem orçamento

process.chdir(require('path').join(__dirname, '..'));
require('../config/config.js'); // carrega TZ + config

const config    = require('../config/config.js');
const { big4Cfg } = require('../config/big4.js');
const { aporteAccountNames } = require('../actual/accounts.js');
const db        = require('../actual/db.js');
const insights  = require('../actual/insights.js');
const { fetchRecurring } = require('../actual/recorrencias.js');
const big4      = require('../actual/big4.js');
const semantics = require('../actual/budget-semantics.js');

const MONTHS_BACK = parseInt(process.argv[2] || '6', 10);

const R    = (c) => Math.round(c / 100).toLocaleString('pt-BR');
const fmtR = (c, w = 12) => ('R$' + R(c)).padStart(w);
const LINE = '─'.repeat(96);
const LINE2 = '═'.repeat(96);

function fetchRawStructure(monthsBack) {
  return db.withDb(handle => {
    const groups = handle.prepare(`
      SELECT id, name, is_income, hidden, tombstone FROM category_groups
      WHERE tombstone = 0 ORDER BY sort_order
    `).all();
    const categories = handle.prepare(`
      SELECT c.id, c.name, c.hidden, g.name AS grp_name, g.is_income AS grp_is_income
      FROM categories c JOIN category_groups g ON c.cat_group = g.id
      WHERE c.tombstone = 0 AND g.tombstone = 0
      ORDER BY g.sort_order, c.sort_order
    `).all();
    const since = Number(new Date(Date.now() - monthsBack * 30 * 86400000)
      .toISOString().slice(0, 10).replace(/-/g, ''));
    const usage = handle.prepare(`
      SELECT category, COUNT(*) AS txCount, SUM(amount) AS total
      FROM transactions
      WHERE tombstone = 0 AND (isParent IS NULL OR isParent = 0) AND date >= ?
      GROUP BY category
    `).all(since);
    const usageMap = {};
    for (const u of usage) usageMap[u.category] = { txCount: u.txCount, total: u.total };
    return { groups, categories, usageMap };
  });
}

async function main() {
  const { groups, categories, usageMap } = fetchRawStructure(MONTHS_BACK);

  console.log(LINE2);
  console.log(`  §1  ESTRUTURA — ${groups.length} grupos, ${categories.length} categorias (janela: ${MONTHS_BACK}m)`);
  console.log(LINE2);
  const unused = categories.filter(c => !(usageMap[c.id]?.txCount));
  if (unused.length) {
    console.log(`\n  Sem nenhuma transação em ${MONTHS_BACK} meses (pode ser sazonal, não necessariamente morta):`);
    for (const c of unused) console.log(`    ${c.name}  (${c.grp_name})`);
  } else {
    console.log('\n  Todas as categorias tiveram uso na janela.');
  }

  console.log('\n' + LINE2);
  console.log(`  §2  TOP DESPESAS REAIS (exclui Xfers/Receitas) — média mensal, ${MONTHS_BACK}m`);
  console.log(LINE2 + '\n');
  const real = categories.filter(c => !isXferGroup(c.grp_name) && !c.grp_is_income);
  const ranked = real
    .map(c => ({ name: c.name, grp: c.grp_name, monthlyAvg: (usageMap[c.id]?.total || 0) / MONTHS_BACK }))
    .sort((a, b) => a.monthlyAvg - b.monthlyAvg)
    .filter(r => r.monthlyAvg !== 0)
    .slice(0, 15);
  for (const r of ranked) console.log(`  ${r.name.padEnd(32)} (${r.grp.padEnd(20)}) ${fmtR(r.monthlyAvg)}/mês`);

  console.log('\n' + LINE2);
  console.log(`  §3  ASSINATURAS / RECORRÊNCIAS DETECTADAS (${MONTHS_BACK}m)`);
  console.log(LINE2 + '\n');
  const recurring = fetchRecurring();
  for (const s of recurring.active) console.log(`  ${s.description.padEnd(40)} ${fmtR(-s.amount, 11)}  ${s.occurrences}× desde ${s.since}${s.change ? '  reajuste' : ''}`);
  for (const s of recurring.stopped) console.log(`  ${s.description.padEnd(40)} ${fmtR(-s.amount, 11)}  sem cobrança desde ${s.lastDate}`);
  if (!recurring.active.length && !recurring.stopped.length) console.log('  Nenhuma detectada.');

  console.log('\n' + LINE2);
  console.log('  §4  TAXA DE CATEGORIZAÇÃO POR MÊS (todas as contas, incl. off-budget)');
  console.log(LINE2 + '\n');
  const catHist = insights.fetchCategorizationHistory(MONTHS_BACK);
  for (const c of catHist) console.log(`  ${c.month}   ${String(c.rate).padStart(3)}%   (${c.uncategorized}/${c.total} sem categoria)`);

  console.log('\n' + LINE2);
  console.log(`  §5  BIG-4 RAMIT — histórico ${MONTHS_BACK}m`);
  console.log(LINE2 + '\n');
  const nowForBudget = new Date();
  const budgetMonths = Array.from({ length: MONTHS_BACK }, (_, index) => {
    const d = new Date(nowForBudget.getFullYear(), nowForBudget.getMonth() - MONTHS_BACK + index, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  let budgetContext = null;
  try { budgetContext = await semantics.loadBudgetContext(budgetMonths); }
  catch (e) { console.log(`  ℹ️  snapshots de orçamento indisponíveis: ${e.message}`); }
  const h = await big4.fetchBig4History(MONTHS_BACK, big4Cfg(), {
    budgetContextByMonth: budgetContext?.snapshots || null,
  });
  console.log(`  ${'Mês'.padEnd(9)} ${'Receita'.padStart(12)} ${'Fixos%'.padStart(8)} ${'Invest%'.padStart(8)} ${'Reserva%'.padStart(9)} ${'G.Livre%'.padStart(9)}`);
  console.log('  ' + LINE.slice(0, 60));
  for (const m of h.history) {
    console.log(`  ${m.monthKey.padEnd(9)} ${fmtR(m.income)} ${String(m.fixed.pct).padStart(7)}% ${String(m.investment.pct).padStart(7)}% ${String(m.savings.pct).padStart(8)}% ${String(m.guiltFree?.pct ?? '-').padStart(8)}%`);
  }
  console.log(`\n  Aderência (média ${MONTHS_BACK}m): ${h.adherenceScore}/100  (${h.okCount}/${h.maxOk} checks OK) · ${h.streak} meses seguidos`);

  console.log('\n' + LINE2);
  console.log('  §6  RESERVA DE EMERGÊNCIA');
  console.log(LINE2 + '\n');
  const avgSpending = insights.fetchAvgMonthlySpending(MONTHS_BACK);
  const reserve = await insights.computeReserveHealth({
    savingsAccountName: aporteAccountNames().savingsName,
    avgSpending,
    reserveTargetMonths: config.actualBudget.reserveTargetMonths,
  });
  if (reserve) {
    console.log(`  Conta: ${reserve.name}`);
    console.log(`  Saldo atual: ${fmtR(reserve.currentBalance)}  (${reserve.currentMonths.toFixed(2)} meses de despesa)`);
    console.log(`  Meta: ${reserve.targetMonths} meses = ${fmtR(reserve.targetAmount)}  (${reserve.pct}% atingido)`);
    console.log(`  Faltam: ${fmtR(reserve.gapAmount)}  (${reserve.gapMonths.toFixed(2)} meses)`);
  } else {
    console.log('  Não foi possível calcular (verifique SAVINGS_ACCOUNT_NAME/RESERVE_TARGET_MONTHS).');
  }

  console.log('\n' + LINE2);
  console.log(`  §7  ORÇADO x REALIZADO POR MÊS — últimos ${MONTHS_BACK} meses fechados`);
  console.log(LINE2);
  const now = new Date();
  for (let i = 1; i <= MONTHS_BACK; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const monthStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const rep = insights.fetchMonthlySpendingReport(monthStr, undefined, 0, {
      budgetSnapshot: budgetContext?.snapshots.get(monthStr) || null,
    });
    console.log(`\n  ── ${monthStr} ──`);
    console.log(`  Receita: orçada ${fmtR(rep.income.budgeted)} | recebida ${fmtR(rep.income.receivedRaw ?? rep.income.received)}`);
    console.log(`  Gasto:   fixos ${fmtR(rep.fixos.spent)} | guilt-free ${fmtR(rep.guiltFree.spent)}`);
    console.log(`  Estouros: ${rep.overBudget.categories.length} categorias, total ${fmtR(rep.overBudget.total)}`);
    for (const c of rep.overBudget.categories.slice(0, 5)) console.log(`    - ${c.name}: excesso ${fmtR(c.excess)}`);
    if (rep.unplanned.zeroBudget.length) {
      console.log(`  Sem orçamento (top): ${rep.unplanned.zeroBudget.slice(0, 5).map(c => `${c.name} ${R(c.spent)}`).join(', ')}`);
    }
  }
}

function isXferGroup(name) {
  const patterns = config.actualBudget.transferGroupPatterns || ['xfer'];
  const lower = name.toLowerCase();
  return patterns.some(p => lower.includes(p));
}

main().catch(e => {
  console.error('ANALYSIS_FAILED', e && e.stack || e);
  process.exitCode = 1;
});
