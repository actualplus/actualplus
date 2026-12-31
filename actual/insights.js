'use strict';
// @ts-check
// Insights financeiros: médias históricas, atípicas, razão de fixos, progresso
// de metas, reserva, assinaturas, conquistas, dívidas com prazo, snapshots de
// patrimônio, sumários de transações.

const config = require('../config/config.js');
const { warn, errMsg, formatAmount, totalNetWorthBRL, historicalTotalNetWorth, isTransferGroup, isUSDAccount, todayStr, loadState, transferGroupConfigStatus } = require('../lib/utils.js');
const dates  = require('../lib/dates.js');
const { monthRegime } = require('../lib/format-shared.js');
const { flattenTransactions } = require('./flatten-transactions.js');
const { uniqueTags, stripTags } = require('./tags.js');
const { loadActualAPI, fetchSchedules, fetchTransactions } = require('./sdk.js');
const { projectScheduleDates } = require('./schedule-dates.js');
const { withDb, SAFE_TXN, _transferExclusionSql, _operationalSpendSql, _brlAccountSql, _budgetTxnSql,
  isCardPaymentNotes } = require('./db.js');
const { fetchFlowRows, classifyTransaction, fetchAporteFlow, fetchAporteContributions, flowPerimeterSql, monthWindow } = require('./fluxo.js');
const { aporteCategoryIds, aberturaSql } = require('./classificacao.js');
const {
  resolveIncomeBasis, resolveClassification, evaluatePillar, buildPayrollMonth, payrollRubrics,
  allocateExtraordinary,
  payslipCreditMonth, REGULAR_PAYSLIP_TYPES, unrecordedPayrollInvestment, unrecordedPayrollInvestmentByGroup, isKnownIncomeBasis,
} = require('./plano.js');
const { loanPaymentCandidates } = require('./consignado-lancado.js');
const { salaryBasisGap } = require('./holerite-previsao.js');
const { defaultFor } = require('../config/config-schema.js');
const { scheduledAportesForMonth, aporteTargets } = require('./aportes.js');
const { resolveAccounts } = require('./accounts.js');
const { readLedgerAccountBalances } = require('./account-balances.js');
const { resolveCategories } = require('./categories.js');
const { readBudgetMode, readRawAllocations, buildIncomeExpectation, isLegacyTrackingDatabase } = require('./budget-semantics.js');
const { referenceIncomeFor } = require('./income-reference.js');
const { explicitBudgets } = require('./orcamento-explicito.js');
const { billForecastMonthOf, parsePayload, purchaseInstallmentOf } = require('../pluggy/payload.js');
const { recordReconciliationMismatch } = require('./budget-observability.js');
const { withInstallments, installmentStamp, loadInstallmentContext } = require('./parcelas.js');
const { isAssignablePayee } = require('./import-rules/payee-name.js');

// Aproximação, só fallback de `fetchDebtTimeline`: a contagem real vem de
// `getScheduleDates` (actual/schedule-dates.js) quando a API projeta o agendamento.
// Conta ocorrências entre duas datas para uma frequência dada (inclusive ambas).
// "monthly" usa diff de meses; "weekly" usa dias/7; "yearly" usa anos. Garante
// pelo menos 1 quando end >= start. Suficiente para schedules de dívida típicos.
function countOccurrences(startStr, endStr, frequency, interval = 1) {
  const start = new Date(startStr + 'T12:00:00');
  const end   = new Date(endStr   + 'T12:00:00');
  if (end < start) return 0;
  const days = Math.round((end.getTime() - start.getTime()) / 86400000);
  if (frequency === 'monthly') {
    const months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());
    return Math.max(1, Math.floor(months / interval) + 1);
  }
  if (frequency === 'yearly') {
    const years = end.getFullYear() - start.getFullYear();
    return Math.max(1, Math.floor(years / interval) + 1);
  }
  if (frequency === 'weekly') return Math.max(1, Math.floor(days / (7 * interval)) + 1);
  if (frequency === 'daily')  return Math.max(1, Math.floor(days / interval) + 1);
  return 1;
}

/** Débito com término futuro definido: entra na linha do tempo de dívidas. */
function _isEndingDebt(s, today) {
  const d = s.date;
  if (!d || d.endMode === 'never' || !d.endDate || d.endDate < today) return false;
  const amount = typeof s.amount === 'number' ? s.amount : (s.amount?.num1 || 0);
  return amount < 0;
}

// Schedules com data de término definida no Actual (endMode != never).
// Retorna { name, monthlyAmount, occurrencesLeft, totalRemaining, endDate,
// monthsUntilEnd }. Considera apenas débitos (amount < 0) — são dívidas/contratos
// com fim previsível. Útil para forward-looking insights (DEBT_TIMELINE,
// CASH_FLOW_PIVOT) e planejamento de fluxo de caixa pós-término.
async function fetchDebtTimeline() {
  const today = todayStr();
  const schedules = await fetchSchedules();
  const now = new Date(today + 'T12:00:00');
  const items = [];
  const debts = schedules.filter(s => !s.completed && _isEndingDebt(s, today));
  const projected = await projectScheduleDates(debts.map(s => ({
    key: s.id, date: s.date, options: { start: s.next_date || today, end: s.date.endDate },
  })));
  for (const s of debts) {
    const d = s.date;
    const amount = typeof s.amount === 'number' ? s.amount : (s.amount?.num1 || 0);
    const nextDate = s.next_date || today;
    const occurrences = projected.get(s.id)?.length
      ?? countOccurrences(nextDate, d.endDate, d.frequency, d.interval || 1);
    const interval = d.interval || 1;
    const perMonthMul = d.frequency === 'weekly'  ? 4.345
                      : d.frequency === 'daily'   ? 30.437
                      : d.frequency === 'yearly'  ? 1 / 12
                      :                            1; // monthly (default)
    const monthly = Math.round(Math.abs(amount) * perMonthMul / interval);
    const end = new Date(d.endDate + 'T12:00:00');
    const monthsUntilEnd = (end.getFullYear() - now.getFullYear()) * 12 + (end.getMonth() - now.getMonth());
    items.push({
      name:            s.name || s.id.slice(0, 8),
      monthlyAmount:   monthly,
      occurrencesLeft: occurrences,
      totalRemaining:  monthly * occurrences,
      endDate:         d.endDate,
      monthsUntilEnd,
      frequency:       d.frequency,
    });
  }
  return items.sort((a, b) => b.monthlyAmount - a.monthlyAmount);
}

// Pivot de fluxo de caixa: dívidas relevantes (≥ threshold em centavos/mês)
// terminando em ≤ horizonte meses. Sinaliza que a estrutura de custos mudará
// em breve — orienta planejamento de aporte/poupança (capturar o delta liberado).
// Threshold em centavos para alinhar ao formato interno de amounts no Actual.
function detectCashFlowPivots(debtTimeline, thresholdCents = 100000, horizonMonths = 12) {
  return debtTimeline.filter(d =>
    d.monthlyAmount >= thresholdCents &&
    d.monthsUntilEnd >= 0 &&
    d.monthsUntilEnd <= horizonMonths
  );
}

// Alvo de receita líquida pela alocação configurada: target = fixos / fixedRatioMax.
// Responde "minha receita cobre a estrutura?" comparando com o realizado do mês
// (ou previsto, se realizado ainda não cobre). Gap negativo = consumindo reserva.
function computeIncomeTarget(monthlyFixed, fixedRatioMax, realizedIncome, expectedIncome = 0) {
  if (!monthlyFixed || !fixedRatioMax) return null;
  const target = monthlyFixed / fixedRatioMax;
  const reference = Math.max(realizedIncome, expectedIncome);
  const gap = reference - target;
  return {
    target:   Math.round(target),
    realized: Math.round(realizedIncome),
    expected: Math.round(expectedIncome),
    gap:      Math.round(gap),
    pct:      target > 0 ? Math.round(reference / target * 100) : 0,
  };
}

async function fetchTodayTransactions(accounts) {
  const today = todayStr();
  const all = [];
  for (const acct of (accounts || config.actualBudget.accounts)) {
    let txns;
    try { txns = await fetchTransactions(acct.id, today, today); }
    catch (e) { warn(`  ⚠️  transações de ${acct.name} não lidas: ${errMsg(e)}`); continue; }
    all.push(...flattenTransactions(txns, acct.name));
  }
  return all;
}

// Retorna transações sem categoria (formato de extractUncategorized) numa janela
// dos últimos `days` dias — base da revisão manual do frontend (página
// Categorias), que cobre mais que só o dia atual.
async function fetchUncategorizedTransactions(accounts, days = 30) {
  const today    = todayStr();
  const sinceStr = dates.addDays(dates.isoDate(), -days);
  const all = [];
  for (const acct of (accounts || config.actualBudget.accounts)) {
    let txns;
    try { txns = await fetchTransactions(acct.id, sinceStr, today); }
    catch (e) { warn(`  ⚠️  transações de ${acct.name} não lidas: ${errMsg(e)}`); continue; }
    all.push(...flattenTransactions(txns, acct.name));
  }
  return extractUncategorized(all);
}

async function fetchCurrentMonthUncategorized(accounts) {
  const today = todayStr();
  const since = `${today.slice(0, 7)}-01`;
  const all = [];
  for (const account of (accounts || config.actualBudget.accounts)) {
    const txns = await fetchTransactions(account.id, since, today);
    all.push(...flattenTransactions(txns, account.name));
  }
  return extractUncategorized(all);
}

// Catálogo plano de categorias visíveis, de despesa e de receita (crédito sem
// categoria também é revisado) — alimenta os <select> da revisão manual no
// frontend, com os grupos de receita por último. [{ id, name, group }].
async function fetchCategoryCatalog() {
  if (config.actualBudget.directDbPath) {
    return withDb(db => db.prepare(`
      SELECT c.id AS id, c.name AS name, g.name AS grp
      FROM categories c
      JOIN category_groups g ON c.cat_group = g.id
      WHERE c.tombstone = 0 AND c.hidden = 0
        AND g.tombstone = 0 AND g.hidden = 0
      ORDER BY g.is_income, g.sort_order, c.sort_order
    `).all().map(r => ({ id: r.id, name: r.name, group: r.grp })));
  }
  const ab = await loadActualAPI();
  const groups = await ab.getCategoryGroups();
  const out = [];
  for (const g of [...groups.filter(g => !g.is_income), ...groups.filter(g => g.is_income)]) {
    if (g.hidden) continue;
    for (const c of (g.categories || [])) {
      if (!c.hidden) out.push({ id: c.id, name: c.name, group: g.name });
    }
  }
  return out;
}

/**
 * Favorecidos e histórico de categorias para a revisão de não categorizados.
 * `nomes` resolve o id do favorecido para o nome; `historico` são as despesas
 * categorizadas dos últimos `dias` dias, com favorecido e categoria resolvidos
 * pelos mapeamentos de fusão (`payee_mapping`/`category_mapping`, quando a
 * tabela existe). Sem transferências nem divisões.
 * @param {number} [dias]
 * @returns {{nomes: Record<string, string>, historico: import('./captura.js').HistoricoCategorizado[]}}
 */
function fetchPayeeReviewContext(dias = 365) {
  const corte = Number(dates.addDays(dates.isoDate(), -dias).replaceAll('-', ''));
  return withDb(db => {
    const tabelas = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map(row => row.name));
    const payeeMap = tabelas.has('payee_mapping');
    const catMap = tabelas.has('category_mapping');
    const nomes = {};
    for (const row of db.prepare('SELECT id, name FROM payees WHERE tombstone = 0').all()) nomes[row.id] = row.name;
    const historico = db.prepare(`SELECT p.id AS payeeId, p.name AS favorecido,
      c.id AS categoria, c.name AS categoriaNome
      FROM transactions t
      ${payeeMap ? 'LEFT JOIN payee_mapping pm ON pm.id = t.description' : ''}
      JOIN payees p ON p.id = ${payeeMap ? 'COALESCE(pm.targetId, t.description)' : 't.description'} AND p.tombstone = 0
      ${catMap ? 'LEFT JOIN category_mapping cm ON cm.id = t.category' : ''}
      JOIN categories c ON c.id = ${catMap ? 'COALESCE(cm.transferId, t.category)' : 't.category'} AND c.tombstone = 0
      WHERE t.tombstone = 0 AND COALESCE(t.isParent, 0) = 0 AND COALESCE(t.isChild, 0) = 0
        AND (t.transferred_id IS NULL OR t.transferred_id = '')
        AND t.amount < 0 AND t.date >= ?`).all(corte);
    return { nomes, historico };
  });
}

// Catálogo do campo de favorecido que a lista de Transações sugere no
// desktop. Só nomes vivos e de comerciante: favorecido apagado não volta a ser
// escolhido e o de transferência criaria a contrapartida na outra conta.
async function fetchPayeeCatalog() {
  if (config.actualBudget.directDbPath) {
    return withDb(db => db.prepare(`
      SELECT id, name
      FROM payees
      WHERE tombstone = 0 AND name IS NOT NULL AND name != ''
        AND (transfer_acct IS NULL OR transfer_acct = '')
      ORDER BY name COLLATE NOCASE
    `).all().map(r => ({ id: r.id, name: r.name })));
  }
  const ab = await loadActualAPI();
  const payees = await ab.getPayees();
  return payees
    .filter(isAssignablePayee)
    .map(p => ({ id: p.id, name: p.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function extractUncategorized(transactions) {
  return transactions
    .filter(t => !t.category && !t.transfer_id)
    .map(t => ({
      id:      t.id,
      account: t.accountName,
      date:    t.date,
      amount:  t.amount,
      notes:   t.notes || '',
      payee:   t.imported_payee || '',
      // FK do beneficiário já resolvido (Camada 1/3), quando imported_payee
      // está vazio — fecha o loop de aprendizado de regra por payee (não só
      // por texto). `t.payeeId` vem do caminho directDbPath; `t.payee` (id) é
      // o campo cru do SDK ao vivo (TransactionEntity.payee).
      payeeId: t.payeeId ?? t.payee ?? null,
    }));
}

function buildDaySummary(transactions) {
  const { catMap, catGroupMap, groupNames } = withDb(db => {
    const rows = db.prepare(
      'SELECT c.id, c.name AS cname, g.name AS gname FROM categories c ' +
      'JOIN category_groups g ON c.cat_group = g.id ' +
      'WHERE c.tombstone = 0 AND g.tombstone = 0'
    ).all();
    const cm = {}, gm = {};
    for (const r of rows) { cm[r.id] = r.cname; gm[r.id] = r.gname; }
    // Categoria mesclada: o SDK entrega o ID antigo no lançamento, e sem o
    // `category_mapping` o grupo técnico (Xfers) não era reconhecido — um
    // empréstimo sem vínculo nativo entrava em `totalIncome`. Estende os mapas
    // com o nome/grupo VIVOS, sem sobrescrever um ID que ainda existe.
    const hasMapping = Boolean(db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'category_mapping'"
    ).get());
    if (hasMapping) {
      for (const m of db.prepare('SELECT id, transferId FROM category_mapping').all()) {
        if (!m?.id || !m?.transferId || cm[m.id] !== undefined) continue;
        if (cm[m.transferId] !== undefined) {
          cm[m.id] = cm[m.transferId];
          gm[m.id] = gm[m.transferId];
        }
      }
    }
    return { catMap: cm, catGroupMap: gm, groupNames: [...new Set(rows.map(r => r.gname))] };
  });
  // Padrão configurado que não casa com nenhum grupo vivo significa grupo
  // renomeado: a proteção por nome deixa de valer e o usuário precisa decidir
  // entre atualizar `categorias.transferencia` ou assumir o desligamento.
  const transferConfig = transferGroupConfigStatus(groupNames);
  if (groupNames.length > 0 && transferConfig.issue === 'unmatched') {
    warn(`⚠️  Nenhum grupo casa com categorias.transferencia (${transferConfig.configured.join(', ')}); grupo técnico de transferência não identificado.`);
  }
  let totalSpent = 0;
  let totalIncome = 0;
  const byCat = {};
  for (const t of transactions) {
    if (t.transfer_id) continue;
    if (isTransferGroup(catGroupMap[t.category])) continue;
    if (t.amount < 0) {
      totalSpent += t.amount;
      const catName = catMap[t.category] || 'Sem categoria';
      byCat[catName] = (byCat[catName] || 0) + t.amount;
    } else if (t.amount > 0) {
      totalIncome += t.amount;
    }
  }
  const sorted = Object.entries(byCat)
    .sort((a, b) => a[1] - b[1])
    .map(([cat, amount]) => ({ cat, amount }));
  const topTransactions = transactions
    .filter(t => !t.transfer_id && !isTransferGroup(catGroupMap[t.category]) && t.amount < 0)
    .sort((a, b) => a.amount - b.amount)
    .slice(0, 3)
    .map(t => ({
      payee:  (t.notes || t.imported_payee || '—').slice(0, 30),
      amount: t.amount,
      cat:    catMap[t.category] || 'Sem categoria',
    }));
  return {
    totalSpent,
    totalIncome,
    txnCount:        transactions.filter(t => !t.transfer_id && !isTransferGroup(catGroupMap[t.category])).length,
    byCategory:      sorted,
    topTransactions,
  };
}

async function checkStaleAccounts(accounts, days = config.limits.staleAccountDays) {
  const sinceInt = dates.abDateInt(dates.parseIso(dates.addDays(dates.isoDate(), -days)));
  if (config.actualBudget.directDbPath) {
    const stale = [];
    for (const acct of accounts) {
      const row = withDb(db => db.prepare(
        'SELECT 1 FROM transactions WHERE acct = ? AND tombstone = 0 AND isParent = 0 AND date >= ? LIMIT 1'
      ).get(acct.id, sinceInt));
      if (!row) stale.push(acct.name);
    }
    return stale;
  }
  const ab       = await loadActualAPI();
  const today    = todayStr();
  const sinceStr = dates.addDays(dates.isoDate(), -days);
  const stale    = [];
  for (const acct of accounts) {
    try {
      const txns = await ab.getTransactions(acct.id, sinceStr, today);
      if (txns.length === 0) stale.push(acct.name);
    } catch (e) {
      warn(`  ⚠️  verificação de estagnação em ${acct.name} falhou: ${errMsg(e)}`);
    }
  }
  return stale;
}

// B2: Retorna taxa de categorização dos últimos N meses completos (excluindo o atual).
function fetchCategorizationHistory(monthsBack = config.limits.avgSpendingMonths) {
  const now       = new Date();
  const startDate = dates.abDateInt(dates.monthsAgo(now, monthsBack));
  const endDate   = dates.abDateInt(dates.startOfMonth(now));

  return withDb(db => {
    const rows = db.prepare(`
      SELECT
        (t.date / 100) AS month,
        COUNT(*) AS total,
        SUM(CASE WHEN (t.category IS NULL OR t.category = '') THEN 1 ELSE 0 END) AS uncategorized
      FROM transactions t
      WHERE t.date >= ? AND t.date < ?
        AND ${SAFE_TXN}
      GROUP BY month
      ORDER BY month ASC
    `).all(startDate, endDate);
    return rows.map(r => {
      const m = String(r.month);
      return {
        month:         m.slice(0, 4) + '-' + m.slice(4),
        total:         r.total,
        uncategorized: r.uncategorized,
        rate:          r.total > 0 ? Math.round((1 - r.uncategorized / r.total) * 100) : 100,
    };
    });
  });
}

/**
 * Despesa média mensal dos meses fechados anteriores a `referenceDate`: a média
 * de `expenses.total` do relatório mensal (líquida de estornos, com os descontos
 * da folha). É o denominador da Reserva de emergência. Em modo retroativo, passe
 * o **mês seguinte** ao reportado para incluí-lo na janela.
 *
 * @param {number} [monthsBack] janela em meses fechados
 * @param {Date} [referenceDate]
 * @returns {number} centavos
 */
function fetchAvgMonthlySpending(monthsBack = config.limits.avgSpendingMonths, referenceDate = new Date()) {
  const options = { includeAccounts: false, includeTransactions: false, referenceDate };
  return withDb(db => {
    let total = 0;
    for (let back = 1; back <= monthsBack; back++) {
      const month = dates.monthKey(new Date(referenceDate.getFullYear(), referenceDate.getMonth() - back, 1));
      total += fetchMonthlySpendingReport(month, db, 0, options).expenses.total;
    }
    return Math.round(total / monthsBack);
  });
}

// P4: Razão de custos fixos / receita (média dos últimos N meses).
// Aceita nomes (texto: match em g.name OU c.name) e referências resolvidas
// `{id, tipo, name}` (match por ID — é o que separa homônimos de grupos
// diferentes). Retorna null se não houver itens configurados ou receita zero.
function computeFixedRatio(fixedCategories, monthsBack = config.limits.avgSpendingMonths, referenceDate = new Date(), fixedRatioMax = null) {
  if (!fixedCategories || fixedCategories.length === 0) return null;
  const now       = referenceDate;
  const startDate = dates.abDateInt(dates.monthsAgo(now, monthsBack));
  const endDate   = dates.abDateInt(dates.startOfMonth(now));

  // Cada referência vira a condição que só ela casa: ID de grupo em `g.id`, ID
  // de categoria em `c.id`, texto em `g.name`/`c.name`. Assim uma categoria
  // selecionada não arrasta o homônimo de outro grupo.
  const clauses = [];
  const params = [];
  const groupIds = [];
  const categoryIds = [];
  const names = [];
  for (const ref of fixedCategories) {
    if (typeof ref === 'string') { if (ref.trim()) names.push(ref.trim()); continue; }
    if (!ref || typeof ref !== 'object') continue;
    const id = typeof ref.id === 'string' ? ref.id.trim() : '';
    if (id) {
      if (ref.tipo === 'grupo') groupIds.push(id);
      else if (ref.tipo === 'categoria') categoryIds.push(id);
      else { groupIds.push(id); categoryIds.push(id); }
    } else {
      const name = String(ref.name ?? ref.rotulo ?? '').trim();
      if (name) names.push(name);
    }
  }
  if (groupIds.length > 0) {
    clauses.push(`g.id IN (${groupIds.map(() => '?').join(',')})`);
    params.push(...groupIds);
  }
  if (categoryIds.length > 0) {
    clauses.push(`c.id IN (${categoryIds.map(() => '?').join(',')})`);
    params.push(...categoryIds);
  }
  if (names.length > 0) {
    const placeholders = names.map(() => '?').join(',');
    clauses.push(`(g.name IN (${placeholders}) OR c.name IN (${placeholders}))`);
    params.push(...names, ...names);
  }
  if (clauses.length === 0) return null;

  return withDb(db => {
    const fixedRow = db.prepare(`
      SELECT SUM(-t.amount) AS total
      FROM transactions t
      JOIN accounts a ON a.id = t.acct
      JOIN categories c ON t.category = c.id
      JOIN category_groups g ON c.cat_group = g.id
      WHERE t.date >= ? AND t.date < ?
        AND ${_operationalSpendSql(db)}
        AND t.amount < 0
        AND (${clauses.join(' OR ')})
    `).get(startDate, endDate, ...params);

    const incomeRow = db.prepare(`
      SELECT SUM(t.amount) AS total
      FROM transactions t
      JOIN categories c ON t.category = c.id
      JOIN category_groups g ON c.cat_group = g.id
      WHERE t.date >= ? AND t.date < ?
        AND ${SAFE_TXN}
        AND t.amount > 0
        AND g.is_income = 1 AND g.tombstone = 0
        AND c.tombstone = 0
        AND ${_transferExclusionSql('g')}
    `).get(startDate, endDate);

    const fixedMonthly  = Math.round((fixedRow?.total  || 0) / monthsBack);
    const incomeMonthly = Math.round((incomeRow?.total || 0) / monthsBack);
    if (incomeMonthly <= 0) return null;
    return {
      fixedMonthly,
      incomeMonthly,
      ratio:      fixedMonthly / incomeMonthly,
      targetPct:  fixedRatioMax != null ? Math.round(fixedRatioMax * 100) : null,
      categories: fixedCategories,
    };
  });
}

/** @param {Date} [through] */
async function _computeAccountGoal(accountName, target, through) {
  if (!accountName || !target || target <= 0) return null;
  if (config.actualBudget.directDbPath) {
    const acct = withDb(db => db.prepare(
      "SELECT id FROM accounts WHERE name = ? AND tombstone = 0"
    ).get(accountName));
    if (!acct) return null;
    const cutoff = through ? dates.abDateInt(through) : null;
    const balance = withDb(db => db.prepare(
      'SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions WHERE acct = ? AND tombstone = 0 AND (isParent IS NULL OR isParent = 0) AND (? IS NULL OR date <= ?)'
    ).get(acct.id, cutoff, cutoff))?.balance ?? 0;
    return {
      current: balance,
      target,
      pct:     Math.max(0, Math.min(100, Math.round(balance / target * 100))),
      name:    accountName,
    };
  }
  const ab = await loadActualAPI();
  const accounts = await ab.getAccounts();
  const acct = accounts.find(a => a.name === accountName);
  if (!acct) return null;
  let balance;
  try { balance = await ab.getAccountBalance(acct.id, through); }
  catch { return null; }
  return {
    current: balance,
    target,
    pct:     Math.max(0, Math.min(100, Math.round(balance / target * 100))),
    name:    accountName,
  };
}

// P5: Progresso da meta de investimento (saldo conta / target).
async function computeGoalProgress({ investmentAccountName, investmentTarget, through = /** @type {Date|undefined} */ (undefined) }) {
  return _computeAccountGoal(investmentAccountName, investmentTarget, through);
}

// Progresso da meta de poupança (saldo da conta Economias / SAVINGS_TARGET).
// Mesma semântica de computeGoalProgress, mas para a conta de Tesouro Direto.
async function computeSavingsGoalProgress({ savingsAccountName, savingsTarget, through = /** @type {Date|undefined} */ (undefined) }) {
  return _computeAccountGoal(savingsAccountName, savingsTarget, through);
}

/**
 * Saúde da Reserva a partir do saldo da conta e da liquidez das posições. O
 * saldo dá a cobertura em meses; o selo de completa depende do que dá para
 * RESGATAR hoje, com a liquidez confirmada (`actual/reserva.js`). Posição e
 * saldo são o mesmo dinheiro visto de dois lados: nada se soma.
 * @param {{name: string, balance: number, avgSpending: number, reserveTargetMonths: number,
 *   liquidity: import('./reserva.js').ReserveLiquidity}} input centavos
 */
function reserveHealthFrom({ name, balance, avgSpending, reserveTargetMonths, liquidity }) {
  const currentBalance = Math.max(0, balance);
  const currentMonths  = currentBalance / avgSpending;
  const targetAmount   = reserveTargetMonths * avgSpending;
  const gapAmount      = Math.max(0, targetAmount - currentBalance);
  const gapMonths      = Math.max(0, reserveTargetMonths - currentMonths);
  const available      = liquidity.availableToday;
  return {
    name,
    currentBalance,
    currentMonths,
    targetMonths: reserveTargetMonths,
    targetAmount: Math.round(targetAmount),
    pct:          Math.max(0, Math.min(100, Math.round(currentBalance / targetAmount * 100))),
    complete:     liquidity.state === 'confirmed' && /** @type {number} */ (available) >= targetAmount,
    coveredByBalance: currentMonths >= reserveTargetMonths,
    liquidity,
    availableMonths: available == null ? null : Math.max(0, available) / avgSpending,
    gapAmount:    Math.round(gapAmount),
    gapMonths,
    avgSpending,
  };
}

/** Liquidez da Reserva; a leitura que falha é liquidez desconhecida, nunca selo.
 * @returns {import('./reserva.js').ReserveLiquidity} */
function _reserveLiquidity() {
  try {
    return require('./reserva.js').fetchReserveLiquidity();
  } catch (e) {
    warn(`⚠️  liquidez da Reserva indisponível: ${errMsg(e)}`);
    return { state: 'unknown', reason: 'unavailable', availableToday: null, locked: null, lockedUntil: null,
      unknown: null, collectedAt: null };
  }
}

// Hierarquia Ramit: antes de escalar investimentos, montar reserva de
// emergência (6 meses de despesa média). Mede saldo da conta Economias contra
// alvo em meses (RESERVE_TARGET_MONTHS) e devolve estado (completa/em
// construção) + gap em R$ e meses. Diferente de computeSavingsGoalProgress —
// que mede contra SAVINGS_TARGET absoluto — este alvo é dinâmico: se a despesa
// médio mudar, o alvo recalibra sozinho.
async function computeReserveHealth({ savingsAccountName, avgSpending, reserveTargetMonths, through = /** @type {Date|undefined} */ (undefined) }) {
  if (!savingsAccountName || !avgSpending || avgSpending <= 0 || !reserveTargetMonths) return null;
  let balance;
  if (config.actualBudget.directDbPath) {
    const acct = withDb(db => db.prepare(
      'SELECT id FROM accounts WHERE name = ? AND tombstone = 0'
    ).get(savingsAccountName));
    if (!acct) {
      warn(`⚠️  computeReserveHealth: conta "${savingsAccountName}" não encontrada — confira o papel "reserva" em /configuracao → Contas`);
      return null;
    }
    const cutoff = through ? dates.abDateInt(through) : null;
    balance = withDb(db => db.prepare(
      'SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions WHERE acct = ? AND tombstone = 0 AND (isParent IS NULL OR isParent = 0) AND (? IS NULL OR date <= ?)'
    ).get(acct.id, cutoff, cutoff))?.balance ?? 0;
  } else {
    const ab = await loadActualAPI();
    const accounts = await ab.getAccounts();
    const acct = accounts.find(a => a.name === savingsAccountName);
    if (!acct) {
      warn(`⚠️  computeReserveHealth: conta "${savingsAccountName}" não encontrada — confira o papel "reserva" em /configuracao → Contas`);
      return null;
    }
    try { balance = await ab.getAccountBalance(acct.id, through); }
    catch (e) {
      warn(`⚠️  computeReserveHealth: saldo de "${savingsAccountName}" indisponível: ${errMsg(e)}`);
      return null;
    }
  }
  const health = reserveHealthFrom({ name: savingsAccountName, balance, avgSpending, reserveTargetMonths,
    liquidity: _reserveLiquidity() });
  return { ...health, averageMonths: config.limits.avgSpendingMonths };
}

// P7: Deriva lista de conquistas do mês anterior a partir do Big 4.
// Thresholds:
//   - Todos os pilares configurados em dia (3/3 ou 4/4)
//   - Taxa de poupança >= 15%
//   - Zero estouros de categoria
//   - Meta de investimento batida (citável separado quando outros falham)
//   - Aporte do mês (invest + reserva) recorde da janela, ou acima do anterior
// Retorna [] quando nenhum marco foi atingido.
// `aportes` (opcional): { current, prev, max } em centavos — poupança do mês
// reportado, do mês anterior e o máximo dos 12 meses antes do reportado
// (série de fetchHistorico, a mesma do card Aportes do frontend). Recorde
// engole o marco "acima do anterior" — recorde já implica melhora.
function detectAchievements(big4, reserveHealth = null, aportes = null) {
  if (!big4) return [];
  const out = [];
  // Veredito de pilar e taxa de poupança não são conquista: o Executivo já diz
  // "N/4 pilares em dia" e imprime a Poupança no topo, e o e-mail Plano
  // Consciente é o dono dos pilares. Repetir aqui era o mesmo fato duas vezes.
  if (big4.overrunCount === 0) {
    out.push({ type: 'no_overrun', label: 'zero estouros de categoria', params: {} });
  }
  // Hierarquia Ramit: fechar a reserva é o marco mais importante antes da Fase
  // de escalonamento de Investimentos. Quando completa, vira conquista de peso.
  if (reserveHealth?.complete) {
    out.push({
      type: 'reserve_complete',
      label: `Reserva ${reserveHealth.targetMonths}m pronta`,
      params: { months: reserveHealth.targetMonths },
    });
  }
  if (aportes && aportes.current > 0) {
    if (aportes.max != null && aportes.current > aportes.max) {
      out.push({
        type: 'record_aporte',
        label: `recorde de aporte: ${formatAmount(aportes.current)}`,
        params: { amount: aportes.current },
      });
    } else if (aportes.prev != null && aportes.current > aportes.prev) {
      out.push({
        type: 'aporte_up',
        label: `aporte acima do mês anterior (+${formatAmount(aportes.current - aportes.prev)})`,
        params: { amount: aportes.current - aportes.prev },
      });
    }
  }
  return out;
}

// Converte o objeto id→{name,balance} (on+off budget) num mapa nome→centavos para
// totalNetWorthBRL — único ponto de verdade do filtro USD (lib/utils.js),
// compartilhado com buildMonthlyReport (lib/state.js).
function _balancesByName(onBudgetBalances, offBudgetBalances) {
  return Object.fromEntries(
    Object.values({ ...onBudgetBalances, ...offBudgetBalances })
      .filter(a => a.balance !== null)
      .map(a => [a.name, a.balance]),
  );
}

function buildNetWorthSnapshot(onBudgetBalances, offBudgetBalances, netWorthHistory, referenceDate = new Date(), { ptax = null } = {}) {
  const totalBalance = totalNetWorthBRL(_balancesByName(onBudgetBalances, offBudgetBalances), ptax);
  const prevKey    = dates.monthKey(dates.monthsAgo(referenceDate, 1));
  return _compareNetWorth(totalBalance, netWorthHistory, prevKey);
}

/** @param {number|null} current */
function _compareNetWorth(current, history, prevMonth) {
  const prev = historicalTotalNetWorth(history?.[prevMonth]);
  const delta = current != null && prev != null ? current - prev : 0;
  const pct = prev != null && Math.abs(prev) >= 10000
    ? Math.round(Math.abs(delta) / Math.abs(prev) * 100)
    : 0;
  return { current, prev, delta, pct, prevMonth };
}


/**
 * Verifica se as despesas projetadas do mês corrente já estão cobertas pelo
 * caixa que existia ANTES do mês começar ("one month ahead", regra 4 do YNAB).
 * A renda realizada do mês anterior não serve de numerador: ela já foi
 * comprometida pagando o mês anterior — o teste certo é o estoque de partida
 * (saldo das contas on-budget BRL com transações anteriores ao dia 1).
 * Função pura: quem consulta o banco é o chamador (daemon/pagedata.js).
 * Caixa 0 ou negativo é DADO, não ausência — significa exatamente "não está
 * um mês à frente", com o buraco somado ao que falta. O único sem-dado é não
 * haver despesas projetadas (divisão por zero é ausência, não 100%).
 * @param {{openingBalance: number, projectedExpenses: number, currentMonthLabel: string}} input
 * @returns {{coveragePct: number|null, shortfall: number, achieved: boolean, hasData: boolean, currentMonthLabel: string}}
 */
function computeOneMonthAhead({ openingBalance, projectedExpenses, currentMonthLabel }) {
  const hasData = projectedExpenses > 0;
  const coveragePct = hasData ? openingBalance / projectedExpenses : null;
  const achieved = coveragePct != null && coveragePct >= 1;
  const shortfall = !hasData || achieved ? 0 : Math.max(0, projectedExpenses - openingBalance);
  return { coveragePct, shortfall, achieved, hasData, currentMonthLabel };
}

// Receita efetiva para cálculos de proporção no dashboard.
// Usa o que for maior: orçado, ou recebido + ainda agendado no resto do mês.
// O piso do orçado evita distorção quando o salário ainda não foi creditado
// (received ≈ 0); somar scheduledIncome evita subestimar quando já se recebeu
// mais que o orçado (bônus) mas ainda há receita agendada pendente por vir —
// scheduledIncome vem de fetchPendingMonthSchedules(), que já exclui a
// ocorrência paga, então não há risco de dupla contagem com received.
function computeEffectiveIncome(budgeted, received, scheduledIncome = 0) {
  return Math.max(budgeted, received + scheduledIncome);
}

function _envelopeFundingZone(zone, spent) {
  return {
    allocated: zone?.allocated ?? null,
    carriedIn: zone?.carriedIn ?? null,
    capacity: zone?.capacity ?? null,
    available: zone?.available ?? null,
    spent,
    overspentAmount: zone?.overspentAmount ?? null,
  };
}

function _sumEnvelopeFunding(zones) {
  const fields = ['allocated', 'carriedIn', 'capacity', 'available', 'spent', 'overspentAmount'];
  /** @type {Record<string, number|null>} */
  const total = {};
  return fields.reduce((total, field) => {
    const values = Object.values(zones)
      .map(zone => zone[field])
      .filter(value => Number.isFinite(value));
    total[field] = values.length ? values.reduce((sum, value) => sum + value, 0) : null;
    return total;
  }, total);
}

/**
 * Aportes líquidos do mês: fluxo de reserva e investimento mais a previdência
 * regular em folha que ficou fora do pilar. A previdência extraordinária é
 * medida à parte.
 * @param {any} spending saída de `fetchMonthlySpendingReport()`
 * @returns {number}
 */
function netContributions(spending) {
  const investment = spending?.investimento;
  const savings = spending?.reserva;
  return (investment?.netFlow ?? investment?.netContribution ?? investment?.spent ?? 0)
    + (savings?.netFlow ?? savings?.netContribution ?? savings?.spent ?? 0)
    + _pensionOutsidePillar(spending).regular;
}

/** Receita extraordinária (13º, PLR, abono, férias) creditada no mês: fica FORA da receita-base
 * dos pilares (o teto mede o custo recorrente contra o salário recorrente), mas entrou de fato e
 * por isso é fonte própria da composição — o mesmo líquido que alimenta o Resultado em
 * `resultReceived`. A previdência dessas folhas não passa pela conta: fica fora da fonte e do
 * pilar Investimentos (`investimento.payrollExtraordinary` é só informativo).
 * @param {any} spending */
function _extraordinaryIncome(spending) {
  const payroll = spending?.income?.payroll;
  if (!payroll || (payroll.state != null && payroll.state !== 'regular')) return 0;
  return Math.max(0, payroll.extraordinaryCreditedNet ?? 0);
}

/**
 * O que o consignado da folha tira do caixa sem ser despesa: o principal comprovado e a parte sem
 * composição conhecida. Ficam separados: a segunda não é amortização nem consumo, mas o dinheiro
 * saiu do mesmo jeito.
 * @param {any} spending
 */
function _payrollLoanOutflow(spending) {
  const consignadoPrincipal = (spending?.payroll?.fixed?.consignadoPrincipal ?? 0) + (spending?.payroll?.loanPosted?.principal ?? 0);
  const consignadoSemComposicao = (spending?.payroll?.fixed?.consignadoSemComposicao ?? 0) + (spending?.payroll?.loanPosted?.unknown ?? 0);
  return { consignadoPrincipal, consignadoSemComposicao, loanOutflow: consignadoPrincipal + consignadoSemComposicao };
}

/** Tudo o que foi guardado: os aportes dos pilares mais a previdência de folha extraordinária,
 * que o pilar Investimentos não mede. Entra na poupança e na taxa com o holerite, cuja base também
 * a soma. @param {any} spending */
function _savedContributions(spending) {
  return netContributions(spending) + _extraordinaryPension(spending);
}

/** @param {any} spending @returns {{regular:number, extraordinary:number}} */
function _pensionOutsidePillar(spending) {
  return spending?.payroll?.pensionOutsidePillar ?? { regular: 0, extraordinary: 0 };
}

/** @param {any} spending */
function _extraordinaryPension(spending) {
  return spending?.payroll?.pensionOutsidePillar?.extraordinary ?? spending?.investimento?.payrollExtraordinary ?? 0;
}

/**
 * Poupança da folha publicada pelo relatório: o empregador (patrocinadora + FGTS) e o ajuste
 * extraordinário no MESMO recorte do Plano e do MCP — `report.payroll`, pelo mês de crédito e pelo
 * corte de atividade. Histórico e e-mail leem daqui para não recalcular pela competência.
 * `fallback` cobre chamadas diretas que só têm a leitura do holerite; `null` sem folha no mês.
 * @param {any} report @param {{patrocinadora:number, fgts:number, total?:number, extraordinaryInvestment?:number}|null} [fallback]
 */
function _payrollSavingsFromReport(report, fallback = null) {
  const parts = report?.payroll?.employerParts;
  if (!parts) return fallback;
  return {
    patrocinadora: parts.patrocinadora ?? 0,
    fgts: parts.fgts ?? 0,
    total: (parts.patrocinadora ?? 0) + (parts.fgts ?? 0),
    extraordinaryInvestment: report.payroll.extraordinaryInvestment ?? 0,
  };
}

/** Ajuste econômico das despesas do caixa por grupo, para o fluxo do Dashboard.
 * @param {Map<string, number>} expenseOffsets @param {{id: string, grpId: string}[]} rows */
function _payrollExpenseOffsets(expenseOffsets, rows) {
  /** @type {Map<string, number>} */
  const byGroup = new Map();
  for (const row of rows) {
    const amount = expenseOffsets.get(row.id) ?? 0;
    if (amount) byGroup.set(row.grpId, (byGroup.get(row.grpId) ?? 0) + amount);
  }
  return [...byGroup].map(([groupId, amount]) => ({ groupId, amount }));
}

/**
 * As três leituras do mês com o MESMO escopo em toda superfície: resultado é
 * receita − despesa (aporte não é despesa); poupança é LÍQUIDA — o fluxo com
 * sinal das contas de reserva/investimento (resgate reduz) mais o que a folha
 * guarda (patrocinadora + FGTS, o que o líquido esconde); caixa é o resultado
 * menos os aportes líquidos, a amortização do consignado — transferência que
 * não é despesa, mas saiu do banco — e a parte dele sem composição conhecida. Valor e percentual da poupança usam a mesma
 * base; a taxa vem de
 * `computeSavingsRateWithPayroll` (fonte única) e só existe com holerite no mês.
 *
 * `income`/`expense` são a base do RESULTADO (receita recebida — com o
 * extraordinário, que a base dos pilares desconta — mais o ajuste da folha
 * regular, e despesas com os descontos da folha); o cabeçalho do Destino usa as
 * duas para fechar receita − despesa = resultado na tela. `payroll` é só o
 * que o empregador guarda: `buildPayrollMonth()` devolve `employer` como
 * NÚMERO e o detalhamento em `employerParts`. A previdência do participante
 * não é somada aqui de novo: ela já está nos aportes (lançada ou pela parcela
 * não registrada que `payroll.investment` acrescenta ao pilar), como na
 * definição de "Poupança do mês" do CONTEXT.md. `savingsRateBase` é o
 * denominador do percentual (receita-base + folha), para o tooltip declarar a
 * conta que a tela de fato fez.
 * @param {{incomeBasis:number, expenses:any, spending:any}} o
 */
function _monthResultSummary({ incomeBasis, expenses, spending }) {
  // Receita RECEBIDA, não a base dos pilares: o Resultado do mês soma o que
  // entrou até hoje — incluindo o extraordinário que a base dos pilares
  // desconta (`resultReceived`) — e as despesas do mesmo recorte
  // (`flow.totals`), para as duas telas fecharem no mesmo número também no mês
  // em andamento. Payload antigo sem `resultReceived` cai na base ajustada.
  const income = spending?.income?.resultReceived ?? spending?.income?.received ?? incomeBasis ?? 0;
  const expense = expenses?.total ?? 0;
  /** @type {{groupId: string, amount: number}[]|undefined} */
  const expenseOffsets = spending?.payroll?.expenseOffsets;
  const result = income - expense;
  // Aportes LÍQUIDOS (resgate abate). `contributions` zera o negativo porque a
  // barra do Plano não desenha retirada; valor e taxa desta linha não podem
  // usar aquela versão, ou o resgate sumiria de um e não do outro.
  const aportes = netContributions(spending);
  // O principal do consignado é transferência: não é despesa e fica fora do
  // Resultado, mas SAI do caixa como qualquer amortização. `fixed.consignado`
  // guarda só os encargos, então o caixa precisa descontar esta parte à parte.
  const { consignadoPrincipal, consignadoSemComposicao, loanOutflow } = _payrollLoanOutflow(spending);
  const payroll = _payrollSavingsFromReport(spending);
  const withPayroll = payroll ? computeSavingsRateWithPayroll(spending, payroll) : null;
  return {
    income,
    expense,
    ...(expenseOffsets?.length ? { expenseOffsets } : {}),
    result,
    // O rótulo da tela diz "com o holerite" só quando ele mexeu na receita ou na despesa.
    payslipInResult: income !== (spending?.income?.receivedRaw ?? income)
      || (spending?.fixos?.payroll?.total ?? 0) !== 0,
    savings: _savedContributions(spending) + (payroll?.total ?? 0),
    cash: result - aportes - loanOutflow,
    aportes,
    // Parcela de `savings` que não está em `aportes`: a superfície a mostra como termo próprio.
    previdenciaExtraordinaria: _extraordinaryPension(spending),
    consignadoPrincipal,
    consignadoSemComposicao,
    payroll,
    savingsRate: withPayroll?.rate ?? null,
    savingsRateBase: withPayroll ? withPayroll.base + withPayroll.employer + withPayroll.extraordinaria : null,
  };
}

/**
 * Envelope does not have a recipe-vs-budget composition. Its financial
 * composition is the Actual snapshot: capacity funded, balance available,
 * activity spent and money still in To Budget. Keeping this branch separate
 * prevents the Tracking calculation from quietly becoming an Envelope
 * calculation when a budget changes mode.
 * @param {any} spending
 * @param {{isCurrentMonth?: boolean}} options
 */
function _buildEnvelopeAllocationSummary(spending, { isCurrentMonth = false } = {}) {
  const budgetSemantics = spending.budgetSemantics || {};
  const available = budgetSemantics.available === true;
  const incomeReceived = spending.income?.received;
  const incomeKnown = Number.isFinite(incomeReceived);
  const incomeBasis = incomeKnown ? incomeReceived : 0;
  // Com sinal, como o relatório soma: `unplanned.uncategorized` tem o piso zero do envelope.
  const uncategorized = spending.expenses?.uncategorized
    ?? spending.unplanned?.uncategorized?.total ?? 0;
  const expenses = {
    fixos: spending.fixos?.spent ?? 0,
    guiltFree: spending.guiltFree?.spent ?? 0,
    categorizedOther: spending.other?.spent ?? 0,
    hidden: spending.hiddenExpenses ?? 0,
    uncategorized,
    other: (spending.other?.spent ?? 0) + (spending.hiddenExpenses ?? 0) + uncategorized,
    total: 0,
  };
  expenses.total = expenses.fixos + expenses.guiltFree + expenses.other;
  const investmentNetFlow = spending.investimento?.netFlow ?? spending.investimento?.spent ?? 0;
  const savingsNetFlow = spending.reserva?.netFlow ?? spending.reserva?.spent ?? 0;
  const contributions = {
    investment: Math.max(0, investmentNetFlow),
    savings: Math.max(0, savingsNetFlow),
    total: Math.max(0, investmentNetFlow) + Math.max(0, savingsNetFlow),
  };
  const { regular: payrollPension, extraordinary: payrollPensionExtraordinary } = _pensionOutsidePillar(spending);
  const realizedUses = expenses.total + contributions.total + payrollPension;
  const zones = {
    fixos: _envelopeFundingZone(spending.fixos, expenses.fixos),
    guiltFree: _envelopeFundingZone(spending.guiltFree, expenses.guiltFree),
    other: _envelopeFundingZone(spending.other, expenses.categorizedOther),
  };
  const funding = _sumEnvelopeFunding(zones);
  const toBudget = Number.isFinite(budgetSemantics.toBudget) ? budgetSemantics.toBudget : null;
  const overspent = funding.overspentAmount;
  const attention = Array.isArray(spending.attention) ? spending.attention : [];
  const summary = {
    mode: isCurrentMonth ? 'projected' : 'closed',
    budgetMode: 'envelope',
    budgetSemantics,
    budgetAvailable: available,
    incomeBasis,
    payrollPensionExtraordinary: payrollPensionExtraordinary > 0 ? payrollPensionExtraordinary : undefined,
    expenses,
    contributions,
    monthResult: _monthResultSummary({ incomeBasis, expenses, spending }),
    netFlows: { investment: investmentNetFlow, savings: savingsNetFlow },
    parcels: {
      fixed: expenses.fixos,
      guiltFree: expenses.guiltFree,
      other: expenses.other,
      investment: investmentNetFlow,
      savings: savingsNetFlow,
      ...(payrollPension > 0 ? { payrollPension } : {}),
    },
    withdrawals: {
      investment: Math.max(0, -investmentNetFlow),
      savings: Math.max(0, -savingsNetFlow),
      total: Math.max(0, -investmentNetFlow) + Math.max(0, -savingsNetFlow),
    },
    realizedUses,
    fundingByZone: available ? zones : null,
    funding: available ? funding : null,
    toBudget: available ? toBudget : null,
    overspent: available ? overspent : null,
    // These are deliberately null: Envelope has no recipe-derived leftover or
    // future-budget denominator that could be presented as available cash.
    unallocated: null,
    unallocatedFromIncome: null,
    deficit: available && toBudget != null ? Math.max(0, -toBudget) : null,
    remainingByZone: null,
    remainingUses: null,
    // Resultado do mês é receita − despesa operacional: não depende do pool
    // Envelope, da composição nem de aporte. Só é null quando a receita não é
    // legível — zero seria uma afirmação falsa.
    result: incomeKnown ? incomeBasis - expenses.total : null,
    balance: null,
    attention,
  };
  // Chave ausente, como `payrollPension` em `parcels`: sem previdência
  // extraordinária não há valor a mostrar (e `undefined` não é zero).
  if (summary.payrollPensionExtraordinary === undefined) delete (/** @type {any} */ (summary)).payrollPensionExtraordinary;
  return summary;
}

/** @param {any} spending @param {any} expenses @param {{investment:number, savings:number}} contributions
 * @param {Record<string, number>} scheduledByZone */
function _remainingAllocation(spending, expenses, contributions, scheduledByZone) {
  return {
    fixos: Math.max(
      Math.max(0, (spending.fixos?.budgeted ?? 0) - expenses.fixos),
      scheduledByZone.fixos ?? 0,
    ),
    guiltFree: Math.max(
      Math.max(0, (spending.guiltFree?.budgeted ?? 0) - expenses.guiltFree),
      scheduledByZone.guiltFree ?? 0,
    ),
    other: Math.max(
      Math.max(0, (spending.other?.budgeted ?? 0) - expenses.categorizedOther),
      scheduledByZone.other ?? 0,
    ),
    investimento: Math.max(
      Math.max(0, (spending.investimento?.budgeted ?? 0) - contributions.investment),
      scheduledByZone.investimento ?? 0,
    ),
    reserva: Math.max(
      Math.max(0, (spending.reserva?.budgeted ?? 0) - contributions.savings),
      scheduledByZone.reserva ?? 0,
    ),
  };
}

/**
 * Resume a utilização da receita para o dashboard sem omitir despesas.
 * `result` é o Resultado do mês (receita − despesa operacional), sem aporte nem
 * outra transferência; `balance` é o caixa que sobra depois delas.
 * Meses encerrados usam apenas receita recebida; o mês atual usa a receita
 * projetada já calculada pelo relatório. Envelope segue o snapshot canônico.
 * @param {any} spending
 * @param {{isCurrentMonth?: boolean, scheduledByZone?: Record<string, number>}} [options]
 */
function buildAllocationSummary(spending, { isCurrentMonth = false, scheduledByZone = {} } = {}) {
  if (spending?.budgetSemantics?.mode === 'envelope') {
    return _buildEnvelopeAllocationSummary(spending, { isCurrentMonth });
  }
  // Mês em andamento: a base é a dos percentuais dos pilares (`pillarBase` =
  // maior entre a mediana e a receita conhecida); `effective` fica para a folga
  // diária, não para o que a página Plano exibe como "receita-base".
  const incomeBasis = isCurrentMonth
    ? (spending.income?.pillarBase ?? spending.income?.effective ?? 0)
    : (spending.income?.received ?? 0);
  const categorizedOther = spending.other?.spent ?? 0;
  const hidden = spending.hiddenExpenses ?? 0;
  const uncategorized = spending.unplanned?.uncategorized?.total ?? 0;
  const expenses = {
    fixos: spending.fixos?.spent ?? 0,
    guiltFree: spending.guiltFree?.spent ?? 0,
    categorizedOther,
    hidden,
    uncategorized,
    other: categorizedOther + hidden + uncategorized,
    total: 0,
  };
  expenses.total = expenses.fixos + expenses.guiltFree + expenses.other;

  const investmentNetFlow = spending.investimento?.netFlow ?? spending.investimento?.spent ?? 0;
  const savingsNetFlow = spending.reserva?.netFlow ?? spending.reserva?.spent ?? 0;
  const contributions = {
    investment: Math.max(0, investmentNetFlow),
    savings: Math.max(0, savingsNetFlow),
    total: 0,
  };
  contributions.total = contributions.investment + contributions.savings;
  const remainingByZone = isCurrentMonth ? _remainingAllocation(spending, expenses, contributions, scheduledByZone)
    : { fixos: 0, guiltFree: 0, other: 0, investimento: 0, reserva: 0 };

  const { regular: payrollPension, extraordinary: payrollPensionExtraordinary } = _pensionOutsidePillar(spending);
  const realizedUses = expenses.total + contributions.total + payrollPension;
  const remainingUses = Object.values(remainingByZone).reduce((sum, value) => sum + value, 0);
  // Parcelas ASSINADAS: a decomposição que o Plano desenha com eixo de sinal e
  // que o Dashboard imprime na legenda. `contributions` acima zera a retirada
  // (`max(0, netFlow)`) porque a barra do Dashboard não tem eixo negativo — mas
  // o VALOR não pode divergir entre as duas telas, então quem imprime dinheiro
  // lê daqui. Um assunto, um número.
  const parcels = {
    fixed: expenses.fixos,
    guiltFree: expenses.guiltFree,
    other: expenses.other,
    investment: investmentNetFlow,
    savings: savingsNetFlow,
    ...(payrollPension > 0 ? { payrollPension } : {}),
  };
  // Resgate é FONTE, não uso negativo: dinheiro que entrou vindo da reserva e
  // financiou parte do mês. Separá-lo é o que permite dizer quanto da sobra
  // veio da receita e quanto veio de tirar dinheiro do colchão.
  const withdrawals = {
    investment: Math.max(0, -investmentNetFlow),
    savings: Math.max(0, -savingsNetFlow),
    total: 0,
  };
  withdrawals.total = withdrawals.investment + withdrawals.savings;
  const extraordinaryIncome = _extraordinaryIncome(spending);
  // Uso líquido: o resgate abate o uso porque devolveu caixa. É o total que a
  // barra do Plano empilha à direita do zero.
  const signedUses = expenses.total + investmentNetFlow + savingsNetFlow + payrollPension;
  const { consignadoPrincipal, consignadoSemComposicao, loanOutflow } = _payrollLoanOutflow(spending);
  const unallocated = incomeBasis + extraordinaryIncome - signedUses - loanOutflow;
  const summary = {
    mode: isCurrentMonth ? 'projected' : 'closed',
    incomeBasis, extraordinaryIncome,
    payrollPensionExtraordinary: payrollPensionExtraordinary > 0 ? payrollPensionExtraordinary : undefined,
    expenses,
    contributions,
    monthResult: _monthResultSummary({ incomeBasis, expenses, spending }),
    netFlows: { investment: investmentNetFlow, savings: savingsNetFlow },
    parcels,
    withdrawals,
    signedUses,
    consignadoPrincipal,
    consignadoSemComposicao,
    unallocated,
    unallocatedFromIncome: incomeBasis - realizedUses - loanOutflow,
    deficit: Math.max(0, signedUses + loanOutflow - incomeBasis - extraordinaryIncome),
    realizedUses,
    remainingByZone,
    remainingUses,
    result: incomeBasis - expenses.total, balance: incomeBasis - realizedUses - remainingUses - loanOutflow,
  };
  // Chave ausente, como `payrollPension` em `parcels`: sem previdência
  // extraordinária não há valor a mostrar (e `undefined` não é zero).
  if (summary.payrollPensionExtraordinary === undefined) delete (/** @type {any} */ (summary)).payrollPensionExtraordinary;
  return summary;
}

// Taxa de aporte: aportes líquidos com a previdência regular em folha como fração
// da receita-base do mês. A base não tem a renda extraordinária, então o numerador
// não leva a previdência do 13º, férias ou PLR: ela é mostrada à parte. Em mês fechado a base é a receita recebida;
// no mês em andamento é a maior entre a orçada e a recebida + agendada — evita a
// distorção de "receita recebida − despesas" quando o salário ainda não caiu.
// Mesma definição usada no dashboard. Recebe o objeto de
// fetchMonthlySpendingReport(). Retorna null quando não há receita-base.
function computeSavingsRate(report) {
  const effective = report?.income?.effective ?? 0;
  if (effective <= 0 || (report?.investimento?.reason === 'not_configured'
    && report?.reserva?.reason === 'not_configured' && !_pensionOutsidePillar(report).regular)) return null;
  return Math.round(netContributions(report) / effective * 100);
}

// Taxa de poupança COM A FOLHA: soma ao numerador e ao denominador só o que o EMPREGADOR aportou e o
// salário líquido esconde (contrapartida da patrocinadora + FGTS a recolher). A previdência do
// participante NÃO entra de novo: já está na renda-base e em Investimentos, e somá-la seria contagem
// dupla. É outra medida: `computeSavingsRate` e a meta seguem comparáveis entre si. `payroll` =
// payrollSavings() (actual/holerite.js); sem holerite do mês (ou sem receita) devolve null.
function computeSavingsRateWithPayroll(report, payroll) {
  const effective = report?.income?.effective ?? 0;
  if (!payroll || effective <= 0) return null;
  // Mesma base líquida de `_monthResultSummary`: resgate abate o aporte.
  const aportes = _savedContributions(report);
  const patrocinadora = payroll.patrocinadora ?? 0;
  const employer = patrocinadora + payroll.fgts;
  // A previdência extraordinária (13º, férias, PLR) já está no aporte, mas a renda extraordinária
  // fica fora de `income.effective`: entra na base para a razão não inflar.
  const extraordinaria = Math.max(0, payroll.extraordinaryInvestment ?? 0);
  return {
    rate: Math.round((aportes + employer) / (effective + employer + extraordinaria) * 100),
    aportes, patrocinadora, fgts: payroll.fgts, employer, extraordinaria, base: effective,
  };
}

// Meta de taxa de poupança = (alvo de aporte de Investimentos + o da Reserva)
// sobre a receita-base do mês, arredondada para inteiro. Sai do relatório de
// fetchMonthlySpendingReport(), única fonte do alvo (maior entre o piso
// percentual e o agendado do mês) — a meta acompanha o mês, inclusive quando a
// agenda muda no meio da série.
// Sem receita não há "%" a afirmar: devolve null, e o gráfico omite a linha.
function computeSavingsRateTarget(report) {
  const effective = report?.income?.effective ?? 0;
  if (effective <= 0 || (report?.investimento?.reason === 'not_configured'
    && report?.reserva?.reason === 'not_configured')) return null;
  const committed = (report?.investimento?.budgeted ?? 0) + (report?.reserva?.budgeted ?? 0);
  return Math.round(committed / effective * 100);
}

// Distribui transações do mês entre incomeZone (despesas cobertas pela receita) e
// deficitZone (despesas além da receita efetiva). A fronteira é determinada
// cronologicamente: dias são processados em ordem ascendente; quando a soma
// cumulativa cruza `effective`, o dia de cruzamento é dividido
// proporcionalmente entre as duas zonas.
// txns: [{ date: YYYYMMDD, bucket: 'fixed'|'guiltFree', amount: cents }]
// effective: receita efetiva em centavos
function _computeAllocSplit(txns, effective) {
  if (txns.length === 0) return null;

  const result = {
    incomeZone:  { fixos: 0, guiltFree: 0 },
    deficitZone: { fixos: 0, guiltFree: 0 },
  };

  // Group txns by date
  const byDate = new Map();
  for (const t of txns) {
    if (!byDate.has(t.date)) byDate.set(t.date, []);
    byDate.get(t.date).push(t);
  }

  const sortedDates = [...byDate.keys()].sort((a, b) => a - b);
  const bucketKey = t => t.bucket === 'fixed' ? 'fixos' : 'guiltFree';
  let cumulative = 0;

  for (const date of sortedDates) {
    const dayTxns = byDate.get(date);
    const dayTotal = dayTxns.reduce((s, t) => s + t.amount, 0);

    if (cumulative >= effective) {
      // All of this day goes to deficitZone
      for (const t of dayTxns) result.deficitZone[bucketKey(t)] += t.amount;
    } else if (cumulative + dayTotal <= effective) {
      // All of this day goes to incomeZone
      for (const t of dayTxns) result.incomeZone[bucketKey(t)] += t.amount;
    } else {
      // Crossing day: split proportionally
      const ratio = (effective - cumulative) / dayTotal;
      for (const t of dayTxns) {
        const k = bucketKey(t);
        const incAmount = Math.round(t.amount * ratio);
        result.incomeZone[k]  += incAmount;
        result.deficitZone[k] += t.amount - incAmount;
      }
    }

    cumulative += dayTotal;
  }

  return result;
}

// Classifica uma linha de budgetedRows no bucket correto.
// Aceita match por group name OU por category name — assim o usuário pode
// configurar FIXED_CATEGORIES com qualquer dos dois.
function _bucketizeRow(row, fixedSet, guiltFreeSet) {
  if (fixedSet.has(row.grp) || fixedSet.has(row.cat)) return 'fixed';
  if (guiltFreeSet.has(row.grp) || guiltFreeSet.has(row.cat)) return 'guiltFree';
  return 'other';
}

// Sets de categorias fixas/gasto livre prontos para _bucketizeRow — fonte única
// da normalização, usada por insights, reports e budget, garantindo a mesma
// classificação em email e web.
//
// Resolve contra o orçamento VIVO: a configuração guarda `{id, rotulo, tipo}`, e
// `_bucketizeRow` compara com `g.name`/`c.name`. Ler a referência crua daqui
// montaria um Set de objetos que nunca casa — o mesmo silêncio da lista vazia,
// e o motivo de toda despesa ter caído em `other`. Um open de SQLite por
// relatório, sem cache: cache de nome é o que volta a errar depois de renomear.
function _bucketSets() {
  const { resolveCategoryNames } = require('./categories.js');
  const vivos = resolveCategoryNames(config.actualBudget);
  return {
    fixedSet:     new Set(vivos.fixedNames),
    guiltFreeSet: new Set(vivos.guiltFreeNames),
  };
}

// Busca transações de despesa do mês e distribui entre incomeZone e deficitZone
// usando _computeAllocSplit. Cada transação é classificada no bucket correto
// (fixed/guiltFree) via _bucketizeRow, igual ao fetchMonthlySpendingReport.
// month: "YYYY-MM"; effective: receita efetiva em centavos.
function fetchAllocSplit(month, effective) {
  const [year, mo] = month.split('-').map(Number);
  const startDate  = dates.abDateInt(new Date(year, mo - 1, 1));
  const endDate    = dates.abDateInt(new Date(year, mo, 1));

  const { fixedSet: fixedGroups, guiltFreeSet: guiltFreeGroups } = _bucketSets();

  const xferExcl = _transferExclusionSql('cg');

  return withDb(db => {
    const rows = db.prepare(`
      SELECT t.date, ABS(t.amount) AS amount, cg.name AS grp, c.name AS cat
      FROM transactions t
      JOIN accounts a ON a.id = t.acct
      JOIN categories c  ON t.category  = c.id
      JOIN category_groups cg ON c.cat_group = cg.id
      WHERE t.date >= ? AND t.date < ?
        AND ${_budgetTxnSql(db)}
        AND a.tombstone = 0
        AND a.offbudget = 0
        AND t.amount < 0
        AND ${xferExcl}
      ORDER BY t.date ASC, t.id ASC
    `).all(startDate, endDate);

    if (!rows.length) return null;

    const txns = rows
      .map(r => {
        const bucket = _bucketizeRow({ grp: r.grp, cat: r.cat }, fixedGroups, guiltFreeGroups);
        if (bucket === 'other') return null;
        return { date: r.date, bucket, amount: r.amount };
      })
      .filter(Boolean);

    return _computeAllocSplit(txns, effective);
  });
}

/**
 * Merge transaction rows into matching account objects.
 * @param {Array<{id:string, name:string, offbudget:number, balance:number}>} accounts
 * @param {Array<{id:string, amount:number, date:number, notes:string, imported_payee:string, category:string|null, account:string, transfer_id?:string|null, transfer_account?:string|null, sort_order?:number}>} txnRows
 * @param {Array<{id:string, cat:string, grp:string}>} budgetedRows
 * @returns {Array}
 */
function _mergeAccountTransactions(accounts, txnRows, budgetedRows) {
  const catMap = {};
  for (const r of budgetedRows) {
    if (r.id) catMap[r.id] = r.cat;
  }

  const byAccount = {};
  for (const t of txnRows) {
    if (!byAccount[t.account]) byAccount[t.account] = [];
    byAccount[t.account].push({
      id: t.id,
      date: dates.isoDate(dates.parseAbDate(t.date)),
      sort_order: t.sort_order ?? 0,
      description: t.notes || t.imported_payee || '',
      categoryName: t.category ? (catMap[t.category] || null) : null,
      amount: t.amount,
      transferAccount: t.transfer_account || null,
    });
  }

  return accounts.map(a => {
    const txns = byAccount[a.id] || [];
    for (const t of txns) t.accountName = a.name;
    txns.sort((a, b) => b.date.localeCompare(a.date) || b.sort_order - a.sort_order);
    return { ...a, transactions: txns };
  });
}

function _accountProjector(db) {
  const aporteCatIds = aporteCategoryIds(db);
  return (/** @type {StatementRow} */ row) => _projectAccountTransaction(row, aporteCatIds);
}

/**
 * @typedef {{id: string, account: string, amount: number, date: number, sort_order: number|null,
 *   notes: string|null, payee: string|null, imported: string|null, category_name: string|null,
 *   account_name: string, offbudget: number, group_name: string|null, is_income: number|null,
 *   transfer_account: string|null, transfer_account_id: string|null, transfer_offbudget: number|null,
 *   transfer_closed: number|null, category_id: string|null, starting_balance: number}} StatementRow
 */

/** Projeta uma linha SQLite no contrato canônico de movimentação do frontend.
 * @param {StatementRow} row @param {Set<string>} aporteCatIds */
function _projectAccountTransaction(row, aporteCatIds) {
  return {
    id: row.id,
    date: dates.isoDate(dates.parseAbDate(row.date)),
    sort_order: row.sort_order ?? 0,
    description: row.notes || row.payee || row.imported || '',
    categoryName: row.category_name || null,
    amount: row.amount,
    accountName: row.account_name,
    offBudget: !!row.offbudget,
    transferAccount: row.transfer_account || null,
    // Mesma regra de Transações (fonte única, `actual/fluxo.js`): o renderizador
    // compartilhado decide a cor do valor por aqui, e transferência não tem cor.
    flowKind: classifyTransaction({
      offBudget: !!row.offbudget,
      accountName: row.account_name,
      counterparty: row.transfer_account
        ? { id: row.transfer_account_id, offBudget: !!row.transfer_offbudget,
            closed: !!row.transfer_closed, name: row.transfer_account }
        : null,
      groupName: row.group_name || null,
      isIncome: row.is_income ?? null,
      categoryId: row.category_id ?? null,
      startingBalance: Boolean(row.starting_balance),
      aporteCatIds,
    }),
  };
}

/** Linhas do extrato por página (primeira página no payload e cada "carregar mais"). */
const STATEMENT_PAGE_SIZE = 20;
/** Teto de uma página pedida pelo cliente. */
const STATEMENT_MAX_PAGE = 200;

/** Colunas, junções e filtro do extrato de Contas, no mês `[start, end)`; o
 * chamador acrescenta o filtro de conta e a ordem/janela.
 * @returns {string} */
function _statementFromWhere() {
  return `
      FROM transactions t
      JOIN accounts a ON a.id = t.acct
      LEFT JOIN payees p ON p.id = t.description
      LEFT JOIN category_mapping cm ON cm.id = t.category
      LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, t.category)
      LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0
      LEFT JOIN transactions t2 ON t2.id = t.transferred_id
      LEFT JOIN accounts a2 ON a2.id = t2.acct
      WHERE t.tombstone = 0
        AND (t.isParent IS NULL OR t.isParent = 0)
        AND a.tombstone = 0
        AND a.closed = 0
        AND t.date >= @start
        AND t.date < @end`;
}

const _statementColumns = db => `
      t.id, t.amount, t.date, t.notes, t.sort_order, t.acct AS account,
      p.name AS payee, t.imported_description AS imported,
      c.name AS category_name, a.name AS account_name,
      a.offbudget,
      g.name AS group_name, g.is_income AS is_income,
      a2.name AS transfer_account, a2.id AS transfer_account_id,
      a2.offbudget AS transfer_offbudget, a2.closed AS transfer_closed,
      c.id AS category_id, ${aberturaSql(db)} AS starting_balance`;

/** Menor `sort_order` possível: o SQLite ordena NULL depois de tudo em `DESC`, e o
 * cursor compara `COALESCE(sort_order, piso)` para seguir a mesma ordem. */
const _SORT_FLOOR = -9e18;

/** Cursor da página seguinte: a tupla `(date, sort_order, id)` da última linha entregue.
 * @param {{date: number, sort_order: number|null, id: string}} row @returns {string} */
function _encodeStatementCursor(row) {
  return Buffer.from(JSON.stringify([row.date, row.sort_order ?? null, row.id])).toString('base64url');
}

/** @param {unknown} cursor @returns {{date: number, sort: number, id: string}|null} `null` se ausente ou inválido */
function _decodeStatementCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor || cursor.length > 512) return null;
  try {
    const [date, sort, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Number.isFinite(date) || typeof id !== 'string' || !(sort === null || Number.isFinite(sort))) return null;
    return { date, sort: sort ?? _SORT_FLOOR, id };
  } catch { return null; }
}

/** Filtro keyset: só o que vem DEPOIS da tupla do cursor na ordem `date, sort_order, id` decrescentes. */
const _STATEMENT_AFTER_CURSOR = `
        AND (t.date < @cDate
             OR (t.date = @cDate AND (COALESCE(t.sort_order, ${_SORT_FLOOR}) < @cSort
                  OR (COALESCE(t.sort_order, ${_SORT_FLOOR}) = @cSort AND t.id < @cId))))`;

/** Impressão digital do extrato: hash das linhas da conta no mês, na ordem do extrato,
 * com chave e campos exibidos. Qualquer inclusão, exclusão, troca de data/ordem/valor
 * ou texto muda a revisão, então ela prova que um cursor ainda aponta para o mesmo extrato.
 * @param {any[]} rows @param {any[]} transactions mesmas linhas com parcelas @returns {string} */
function _statementRevision(rows, transactions) {
  const hash = require('node:crypto').createHash('sha256');
  for (const [index, r] of rows.entries()) {
    hash.update(JSON.stringify([r.sort_order, transactions[index]]) + '\n');
  }
  return hash.digest('hex').slice(0, 32);
}

/** @type {string|null} */ let _statementStamp = null;
/** @type {Map<string, string>} */ const _statementRevisions = new Map();

/** @param {string} stamp @param {string} key @param {string} revision */
function _rememberStatementRevision(stamp, key, revision) {
  if (stamp !== _statementStamp || _statementRevisions.size >= 512) {
    _statementRevisions.clear();
    _statementStamp = stamp;
  }
  _statementRevisions.set(key, revision);
}

/** Roda `fn` dentro de UMA transação de leitura: a primeira consulta fixa o
 * snapshot e as seguintes o reaproveitam, mesmo que Actual/Pluggy comite uma
 * escrita no meio. Sem isso, duas leituras autocommit vizinhas podem enxergar
 * versões diferentes do banco e o payload sai inconsistente (extrato de um
 * snapshot com metadados de parcela de outro, e esse payload entra no cache de
 * `/api/contas`). Aninhada em outra transação, a chamada vira SAVEPOINT
 * (better-sqlite3), então é seguro chamar de qualquer contexto.
 * @template T @param {any} db @param {() => T} fn @returns {T} */
function _readSnapshot(db, fn) {
  return db.transaction(fn)();
}

/**
 * Conta on-budget aberta do orçamento — o mesmo critério com que a página Contas
 * mostra a estrela de favorita. Falha de leitura é "não elegível", nunca exceção.
 * @param {string} id
 */
function isOpenOnBudgetAccount(id) {
  if (typeof id !== 'string' || !id) return false;
  try {
    return withDb(db => !!db.prepare(
      'SELECT 1 FROM accounts WHERE id = ? AND tombstone = 0 AND closed = 0 AND offbudget = 0',
    ).get(id));
  } catch { return false; }
}

/** Relatório dedicado da página CONTAS. Mantém o saldo acumulado até o fim do
 * mês, mas restringe o drill-down às movimentações do próprio mês. Cartão de
 * crédito segue o mesmo corte contábil; dívida contratada tem painel próprio. */
function _buildAccountsReport(db, year, month, monthStr, referenceDate = new Date()) {
  // Antes de qualquer leitura: o índice de parcelas é reaproveitado enquanto esta marca não muda.
  const installmentsStamp = db.inTransaction ? null : installmentStamp(db);
  const startDate = dates.abDateInt(new Date(year, month - 1, 1));
  const endDate = dates.abDateInt(new Date(year, month, 1));
  const configuredIds = new Set((config.actualBudget.accounts || []).map(account => account.id));

  // Saldo on-budget concilia com Fluxo/Calendário: realizado até hoje no mês
  // corrente, ou razão até o fechamento no passado. Dívida futura e limite
  // não substituem o saldo contábil, inclusive nos cartões.
  const isCurrentMonth = monthStr === dates.monthKey(referenceDate);
  const balanceDate = isCurrentMonth ? referenceDate : new Date(year, month, 0);
  const balanceCut = dates.abDateInt(new Date(
    balanceDate.getFullYear(), balanceDate.getMonth(), balanceDate.getDate() + 1));
  const closing = monthStr < dates.monthKey(referenceDate) ? _closingBalances(monthStr) : null;
  const cardIds = (config.actualBudget.contas || [])
    .filter(conta => conta.papel === 'cartao' && configuredIds.has(conta.id))
    .map(conta => conta.id);
  const cardIdSet = new Set(cardIds);

  // A primeira página de cada conta (o painel pede as seguintes) e o enriquecimento de parcelas na MESMA transação de leitura: a
  // primeira consulta fixa o snapshot e o índice de parcelas é lido dele. Fora
  // dela, um sync do Actual/Pluggy comitado entre as duas leituras devolveria
  // linhas do snapshot antigo com metadados de parcela do novo.
  return _readSnapshot(db, () => {
    const openAccounts = readLedgerAccountBalances(db, balanceCut, endDate)
      .map(account => ({ ...account, balance: account.balance ?? 0 }));

    // Só a primeira página de cada conta viaja (com `nextCursor` e a `revision` do extrato
    // inteiro); o resto vem de `fetchAccountStatementPage`, na mesma ordem e no mesmo snapshot.
    const window = { start: startDate, end: endDate };
    /** @type {StatementRow[]} */
    const allRows = db.prepare(`
      SELECT ${_statementColumns(db)} ${_statementFromWhere()}
      ORDER BY t.acct, t.date DESC, t.sort_order DESC, t.id DESC
    `).all(window);
    /** @type {Map<string, StatementRow[]>} */
    const grouped = new Map();
    for (const row of allRows) {
      const rows = grouped.get(row.account);
      if (rows) rows.push(row);
      else grouped.set(row.account, [row]);
    }
    const stableStamp = installmentsStamp === installmentStamp(db) ? installmentsStamp : null;
    const enriched = withInstallments(db, allRows.map(_accountProjector(db)), stableStamp);
    /** @type {Map<string, string>} */
    const revisions = new Map();
    /** @type {Map<string, typeof enriched>} */
    const byAccount = new Map();
    let offset = 0;
    for (const [id, rows] of grouped) {
      const transactions = enriched.slice(offset, offset + rows.length);
      revisions.set(id, _statementRevision(rows, transactions));
      byAccount.set(id, transactions.slice(0, STATEMENT_PAGE_SIZE));
      offset += rows.length;
    }
    if (stableStamp && stableStamp === installmentStamp(db)) {
      for (const [id, revision] of revisions) _rememberStatementRevision(stableStamp, JSON.stringify([monthStr, id]), revision);
    }

    const configured = openAccounts
      .filter(account => !account.offbudget || configuredIds.has(account.id))
      .map(account => {
        const rows = grouped.get(account.id) ?? [];
        return {
          ...account,
          ...closingBalanceOf(account, closing),
          ...(!account.offbudget ? { balanceAsOf: dates.isoDate(balanceDate) } : {}),
          isCreditCard: cardIdSet.has(account.id),
          transactionCount: rows.length,
          transactions: byAccount.get(account.id) || [],
          ...(revisions.has(account.id) ? { revision: revisions.get(account.id) } : {}),
          ...(rows.length > STATEMENT_PAGE_SIZE
            ? { nextCursor: _encodeStatementCursor(rows[STATEMENT_PAGE_SIZE - 1]) } : {}),
        };
      });

    return {
      month: monthStr,
      accounts: {
        onBudget: configured.filter(account => !account.offbudget),
        offBudget: configured.filter(account => account.offbudget),
        illiquid: _illiquidView(db, configured, endDate, referenceDate),
      },
      payrollReference: require('./patrimonio-iliquido.js').payrollReference(require('./holerite.js').payslipStore.read()),
      scope: {
        source: 'on-budget-ledger+AB_ACCOUNTS',
        omittedOpenAccounts: openAccounts
          .filter(account => account.offbudget && !configuredIds.has(account.id))
          .map(account => account.name),
      },
    };
  });
}

/** Uma página do extrato do mês de UMA conta, na ordem do mês (data, ordem e id
 * decrescentes), a partir de `cursor` (a tupla da última linha já recebida; sem ele, do topo).
 * Linhas, parcelas e `revision` (a do extrato inteiro da conta no mês) saem do mesmo snapshot.
 * `nextCursor` só existe quando há mais linhas.
 * @param {string} monthStr `YYYY-MM` @param {string} accountId
 * @param {string} [cursor] @param {number} [limit] @param {any} [db]
 * @returns {{month: string, accountId: string, revision: string, nextCursor?: string, transactions: any[]}} */
function fetchAccountStatementPage(monthStr, accountId, cursor, limit = STATEMENT_PAGE_SIZE, db) {
  const [year, month] = monthStr.split('-').map(Number);
  const size = Math.min(STATEMENT_MAX_PAGE, Math.max(1, Math.trunc(Number(limit)) || STATEMENT_PAGE_SIZE));
  const after = _decodeStatementCursor(cursor);
  const window = {
    start: dates.abDateInt(new Date(year, month - 1, 1)),
    end: dates.abDateInt(new Date(year, month, 1)),
    account: String(accountId),
  };
  const read = handle => {
    // Marca tirada ANTES da transação: se um sync comitar na janela, o índice
    // lido do snapshot antigo não é guardado sob a marca nova.
    const before = handle.inTransaction ? null : installmentStamp(handle);
    return _readSnapshot(handle, () => {
      const rows = handle.prepare(`
        SELECT ${_statementColumns(handle)} ${_statementFromWhere()} AND t.acct = @account
        ${after ? _STATEMENT_AFTER_CURSOR : ''}
        ORDER BY t.date DESC, t.sort_order DESC, t.id DESC
        LIMIT @take
      `).all({ ...window, take: size + 1, ...(after ? { cDate: after.date, cSort: after.sort, cId: after.id } : {}) });
      // A consulta da página fixa o snapshot antes de consultar a marca em disco.
      const stamp = before === installmentStamp(handle) ? before : null;
      const key = JSON.stringify([monthStr, window.account]);
      const page = rows.slice(0, size);
      let revision = stamp && stamp === _statementStamp ? _statementRevisions.get(key) : undefined;
      let transactions = revision ? withInstallments(handle, page.map(_accountProjector(handle)), stamp) : [];
      if (!revision || stamp !== installmentStamp(handle)) {
        const all = handle.prepare(`
          SELECT ${_statementColumns(handle)} ${_statementFromWhere()} AND t.acct = @account
          ORDER BY t.date DESC, t.sort_order DESC, t.id DESC
        `).all(window);
        const enriched = withInstallments(handle, all.map(_accountProjector(handle)), stamp);
        revision = _statementRevision(all, enriched);
        const byId = new Map(enriched.map(row => [row.id, row]));
        transactions = page.map(row => byId.get(row.id));
        if (stamp && stamp === installmentStamp(handle)) _rememberStatementRevision(stamp, key, revision);
      }
      return {
        month: monthStr, accountId: window.account, revision,
        ...(rows.length > size ? { nextCursor: _encodeStatementCursor(page[size - 1]) } : {}),
        transactions,
      };
    });
  };
  return db ? read(db) : withDb(read);
}

/** Contas ilíquidas (patrimônio, FGTS, previdência) com a defasagem do saldo, até o fim do mês visto.
 * @param {any} db @param {Array<{id: string, name: string, balance: number}>} configured
 * @param {number} endDate AAAAMMDD exclusivo @param {Date} referenceDate */
function _illiquidView(db, configured, endDate, referenceDate) {
  const contas = config.actualBudget.contas || [];
  const { ILLIQUID_ROLES, illiquidAccounts } = require('./patrimonio-iliquido.js');
  if (!contas.some(c => ILLIQUID_ROLES.includes(c.papel))) return [];
  const monthEnd = dates.isoDate(dates.parseAbDate(endDate));
  const today = dates.isoDate(referenceDate);
  return illiquidAccounts({
    accounts: configured, contas, today: today < monthEnd ? today : monthEnd,
    ledgerOf: id => db.prepare(`SELECT date, amount, financial_id AS importedId FROM transactions
      WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date < ?`).all(id, endDate)
      .map((/** @type {any} */ r) => ({ ...r, date: dates.isoDate(dates.parseAbDate(r.date)) })),
    statementEmissionOf: id => require('./fgts-extrato-store.js').fgtsExtratoStore.emissionOf(id),
  });
}

/**
 * Saldos guardados no fechamento de um mês (`netWorthHistory[mês].balances`,
 * escrito a cada tick completo do mês — o último é o do fechamento), por
 * RÓTULO de conta. É a fonte do patrimônio do mês em Relatórios e no e-mail
 * Executivo; Contas em mês fechado lê o mesmo, senão o mesmo fim de mês teria
 * dois valores. Formato legado (número total) não traz conta: `null`.
 * @param {string} monthStr
 * @returns {Record<string, number>|null}
 */
function _closingBalances(monthStr) {
  const entry = loadState().netWorthHistory?.[monthStr];
  return entry && typeof entry === 'object' && entry.balances ? entry.balances : null;
}

/** Saldo contábil on-budget por data. Retratos só se aplicam às contas
 * off-budget: podem incluir dívida futura e não conciliam com o caixa diário.
 * @param {{id: string, balance: number, offbudget: number}} account
 * @param {Record<string, number>|null} closing
 * @returns {{balance: number, balanceSource: 'fechamento'|'razao'}}
 */
function closingBalanceOf(account, closing) {
  const label = (config.actualBudget.accounts || []).find(a => a.id === account.id)?.name;
  if (account.offbudget && closing && label != null && Number.isFinite(closing[label])) {
    return { balance: closing[label], balanceSource: 'fechamento' };
  }
  return { balance: account.balance, balanceSource: 'razao' };
}

/** @param {string} monthStr @param {object} [db] @returns {ReturnType<typeof _buildAccountsReport>} */
function fetchAccountsReport(monthStr, db) {
  const [year, month] = monthStr.split('-').map(Number);
  if (db) return _buildAccountsReport(db, year, month, monthStr);
  return withDb(handle => _buildAccountsReport(handle, year, month, monthStr));
}

/** Mês `YYYY-MM` válido, ou `null` — o resto do mês não é atribuição de ciclo.
 * @param {unknown} value @returns {string|null} */
function _forecastMonthOrNull(value) {
  const month = typeof value === 'string' ? value : '';
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : null;
}

/** Mês da fatura de uma linha, na ordem que corrige a previsão congelada: o
 * contexto atualizado (`installments.json` + `bills.json`, via
 * `loadInstallmentContext`) manda quando existe; depois o `billForecastDate`
 * importado; sem nenhum dos dois, `null` e a data decide. O importador do
 * Actual nunca regrava o payload, então o banco pode ter revisado a fatura
 * depois da primeira importação.
 * @param {{date: number, raw?: unknown}} row
 * @param {string|null} accountId @param {InstallmentContext|null} context
 * @returns {string|null} */
function _rowBillMonth(row, accountId, context) {
  return _rowBillMonthSource(row, accountId, context).month;
}

/** Fatura publicada ou parcela: mês que não passa pela conferência da previsão.
 * @param {any} raw @param {string} accountId @param {string} id @param {InstallmentContext} context */
function _isFirmBillMonth(raw, accountId, id, context) {
  const billId = context.details?.(accountId, id)?.billId;
  return Boolean(billId && context.dueDate?.(accountId, billId)) || purchaseInstallmentOf(raw) !== null;
}

/** Mesmo que `_rowBillMonth`, dizendo de onde veio o mês: `context` (fatura
 * publicada, revisada) ou `forecast` (`billForecastDate` congelado no import).
 * @param {{date: number, raw?: unknown}} row
 * @param {string|null} accountId @param {InstallmentContext|null} context
 * @returns {{month: string|null, source: 'context'|'forecast'|null}} */
function _rowBillMonthSource(row, accountId, context) {
  if (context && accountId) {
    const raw = parsePayload(row.raw);
    const id = raw?.id ?? raw?.transactionId;
    const current = typeof id === 'string' && id ? context.billMonth(accountId, id) : null;
    // Previsão de compra à vista continua previsão, só que atual: publicada é a fatura.
    if (current) return { month: current, source: _isFirmBillMonth(raw, accountId, id, context) ? 'context' : 'forecast' };
  }
  const forecast = billForecastMonthOf(row.raw);
  return { month: forecast, source: forecast ? 'forecast' : null };
}

/** Dias depois do fechamento em que o banco ainda pode pôr um lançamento na
 * fatura que acabou de fechar (juros/IOF do dia seguinte). */
const FORECAST_CLOSING_TOLERANCE_DAYS = 3;

/** Meses de `from` até `to` (`YYYY-MM`). @param {string} from @param {string} to */
function _monthDiff(from, to) {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

/** `YYYYMMDD` deslocado `months` meses no dia `anchorDay`, limitado ao fim do
 * mês. @param {number} dateInt @param {number} months @param {number} anchorDay */
function _shiftDateIntMonths(dateInt, months, anchorDay) {
  const y = Math.floor(dateInt / 10000);
  const m = Math.floor(dateInt / 100) % 100;
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total % 12 + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return ny * 10000 + nm * 100 + Math.min(anchorDay, last);
}

/** Fechamento da fatura que vence `monthsBack` meses antes de `target`: as
 * bordas reais da janela quando é ela (`toInt`) ou a anterior (`fromInt`);
 * mais longe, `toInt` deslocado no dia de fechamento original — o maior dia
 * das duas bordas, porque fevereiro limita uma delas (fecha 31 → 28/02).
 * @param {number} monthsBack @param {number} fromInt @param {number} toInt */
function _closingMonthsBack(monthsBack, fromInt, toInt) {
  if (monthsBack === 0) return toInt;
  if (monthsBack === 1) return fromInt;
  return _shiftDateIntMonths(toInt, -monthsBack, Math.max(fromInt % 100, toInt % 100));
}

/** True quando o `billForecastDate` aponta para uma fatura que já tinha
 * fechado antes da compra — impossível. Há emissor que manda ali o mês da
 * COMPRA, não o do vencimento (compra de 27/10 num cartão que fecha dia 15
 * chega com "2026-10" e é da fatura de novembro); confiar nele tirava a compra
 * das duas estimativas. O fechamento da fatura prevista é o da janela
 * (`fromInt`/`toInt`, vencimento em `target`) deslocado a diferença de meses. Previsão
 * de fatura que fecha depois da compra (parcela, compra do dia do fechamento)
 * nunca é descartada.
 * @param {string} forecast @param {string} target @param {number} fromInt
 * @param {number} toInt @param {number} rowDate */
function _forecastBillClosedBefore(forecast, target, fromInt, toInt, rowDate) {
  const closing = _closingMonthsBack(_monthDiff(forecast, target), fromInt, toInt);
  const iso = String(closing).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  const limit = dates.abDateInt(dates.parseIso(dates.addDays(iso, FORECAST_CLOSING_TOLERANCE_DAYS)));
  return rowDate > limit;
}

/** Predicado "este lançamento é deste ciclo". O mês da fatura vem de
 * `_rowBillMonth` (contexto revisado, previsão importada, data) e manda quando
 * existe: é o banco quem separa a fatura, e a data erra tanto a compra do dia
 * do fechamento quanto os juros do dia seguinte. Sem mês (SimpleFIN,
 * lançamento manual, dado antigo), vale a janela `from`/`to`, com `from`
 * exclusivo e `to` inclusivo. Fechada e aberta usam ESTE critério: é o que
 * garante que nenhum lançamento suma das duas estimativas nem conte nas duas.
 * Exceção: lançamento já ocorrido (até `todayInt`) cuja previsão importada
 * aponta para fatura fechada antes dele (`_forecastBillClosedBefore`) segue a
 * data. O lançamento futuro (parcela, agendado) mantém a previsão do banco.
 * @param {string|null} forecastMonth @param {number} fromInt @param {number} toInt
 * @param {string|null} [accountId] @param {InstallmentContext|null} [context]
 * @param {number|null} [todayInt]
 * @returns {(row: {date: number, raw?: unknown}) => boolean} */
function _cycleAttributor(forecastMonth, fromInt, toInt, accountId = null, context = null, todayInt = null) {
  const target = _forecastMonthOrNull(forecastMonth);
  return row => {
    const { month, source } = target ? _rowBillMonthSource(row, accountId, context)
      : { month: null, source: null };
    const trusted = month && !(source === 'forecast' && todayInt !== null && row.date <= todayInt
      && _forecastBillClosedBefore(month, /** @type {string} */ (target), fromInt, toInt, row.date));
    return trusted ? month === target : row.date > fromInt && row.date <= toInt;
  };
}

/** Linhas positivas/negativas do cartão no intervalo (fromInt, toInt], com o
 * texto e a categoria resolvida para classificar crédito x pagamento. As tabelas
 * de categoria podem faltar em bases sintéticas; o join é montado só quando
 * existem. Com `forecastMonth`, traz também lançamentos fora da janela cujo
 * `billForecastDate` é o do ciclo ou cujo contexto revisado
 * (`loadInstallmentContext`) aponta para ele: o banco pode pôr no ciclo uma
 * compra do dia do fechamento anterior (ou tirar dele os juros do dia seguinte),
 * e o vencimento publicado da parcela corrige a previsão congelada no payload.
 * @param {any} db @param {string} accountId
 * @param {number} fromInt @param {number} toInt @param {string|null} [forecastMonth]
 * @param {InstallmentContext|null} [context] */
function _cardLedgerRows(db, accountId, fromInt, toInt, forecastMonth = null, context = null) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    .map(row => row.name));
  const hasCategories = tables.has('categories');
  const hasMapping = tables.has('category_mapping');
  const hasGroups = hasCategories && tables.has('category_groups');
  const mappingJoin = hasMapping ? 'LEFT JOIN category_mapping cm ON cm.id = t.category' : '';
  const categoryId = hasMapping ? 'COALESCE(cm.transferId, t.category)' : 't.category';
  const categoryJoin = hasCategories ? `LEFT JOIN categories c ON c.id = ${categoryId}` : '';
  const groupJoin = hasGroups ? 'LEFT JOIN category_groups g ON g.id = c.cat_group' : '';
  const forecast = _forecastMonthOrNull(forecastMonth);
  const contextIds = forecast && context ? context.idsForMonth(accountId, forecast) : [];
  const forecastClause = forecast ? ' OR t.raw_synced_data LIKE ?' : '';
  const contextClause = contextIds.length
    ? ` OR (json_valid(t.raw_synced_data) AND json_extract(t.raw_synced_data, '$.id') IN (${contextIds.map(() => '?').join(', ')}))`
    : '';
  const params = [accountId, fromInt, toInt];
  if (forecast) params.push(`%billForecastDate%${forecast}%`);
  params.push(...contextIds);
  return db.prepare(`
    SELECT t.date, t.amount, t.transferred_id AS transferredId, t.raw_synced_data AS raw,
      COALESCE(NULLIF(t.notes, ''), t.imported_description, '') AS name,
      ${hasCategories ? 'c.name' : 'NULL'} AS categoryName,
      ${hasGroups ? 'g.name' : 'NULL'} AS groupName
    FROM transactions t
    ${mappingJoin}
    ${categoryJoin}
    ${groupJoin}
    WHERE t.acct = ? AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND (t.date > ? AND t.date <= ?${forecastClause}${contextClause})
    ORDER BY t.amount ASC, t.date
  `).all(...params);
}

/** A categoria é do grupo de transferência configurado (`transferGroupPatterns`,
 * default `xfer`)? Casa nome da categoria e nome do grupo; categoria isolada
 * não basta, porque um pagamento pode estar na categoria comum e um estorno na
 * categoria de transferência.
 * @param {{categoryName?: string|null, groupName?: string|null}} row */
function _isTransferCategory(row) {
  const patterns = config.actualBudget.transferGroupPatterns || [];
  if (!patterns.length) return false;
  const names = [row.categoryName, row.groupName].filter(Boolean).join(' ').toLowerCase();
  return Boolean(names) && patterns.some(pattern => names.includes(pattern));
}

/** @param {{transferredId?: string|null}} row */
function _hasTransferLink(row) {
  return row.transferredId != null && row.transferredId !== '';
}

/** Positivo SEM `transferred_id` é pagamento de fatura quando a descrição
 * (`notes`/`imported_description`, sem acento e minúscula) casa com os padrões
 * de pagamento (`isCardPaymentNotes`: pgto, pagto, pagamento, boleto, crédito
 * fatura, fatura) ou quando a categoria pertence ao grupo de transferência.
 * Senão é estorno/crédito, COM ou SEM categoria. A categoria não decide
 * sozinha: usuário e regra de importação categorizam pagamento, e estorno pode
 * chegar sem categoria. O `raw_synced_data` da Pluggy só guarda `type`
 * (direção, nunca pagamento x estorno) e `operationType` genérico (`PIX`,
 * `OUTROS`), que não separam os dois; por isso não entram na decisão.
 * @param {{name?: string|null, categoryName?: string|null, groupName?: string|null}} row */
function _isUnlinkedCardPayment(row) {
  return isCardPaymentNotes(row.name) || _isTransferCategory(row);
}

/** COMPRAS (amount < 0) e CRÉDITOS do cartão no ciclo da fatura, em centavos
 * POSITIVOS. A atribuição ao ciclo é a de `_cycleAttributor`: o
 * `billForecastDate` da Pluggy quando existe, senão a janela `(fromInt, toInt]`.
 * Crédito é estorno ou reembolso: `amount > 0`, sem `transferred_id` e que não
 * se classifica como pagamento pela regra de `_isUnlinkedCardPayment`
 * (descrição de pagamento ou categoria do grupo de transferência).
 * `posted` é o que já aconteceu (até `todayInt`), `future` os lançamentos com
 * data adiante; `credits` são os créditos até hoje e `futureCredits` os com data
 * futura — separados porque o limite pela dívida de hoje só pode usar os
 * primeiros. Pagamentos de fatura ficam fora: os vinculados têm
 * `transferred_id`; os sem vínculo são reconhecidos pela descrição/grupo. Mesmo
 * perímetro do saldo.
 * @param {string} accountId @param {number} fromInt @param {number} toInt
 * @param {number} todayInt @param {any} [db] @param {string|null} [forecastMonth] `YYYY-MM`
 * @returns {{total: number, posted: {count: number, amount: number},
 *   future: {count: number, amount: number}, credits: {count: number, amount: number},
 *   futureCredits: {count: number, amount: number}, largest: {name: string, amount: number}|null}}
 */
function fetchCardCyclePurchases(accountId, fromInt, toInt, todayInt, db, forecastMonth = null) {
  const run = handle => {
    const context = forecastMonth ? loadInstallmentContext() : null;
    const rows = _cardLedgerRows(handle, accountId, fromInt, toInt, forecastMonth, context);
    const inCycle = _cycleAttributor(forecastMonth, fromInt, toInt, accountId, context, todayInt);
    /** @param {Array<{value: number}>} list */
    const part = list => ({ count: list.length, amount: list.reduce((sum, row) => sum + row.value, 0) });
    const purchases = rows.filter(row => row.amount < 0 && inCycle(row))
      .map(row => ({ ...row, value: -row.amount }));
    const credits = rows.filter(row => row.amount > 0 && inCycle(row))
      .filter(row => !_hasTransferLink(row) && !_isUnlinkedCardPayment(row))
      .map(row => ({ ...row, value: row.amount }));
    const posted = part(purchases.filter(row => row.date <= todayInt));
    const future = part(purchases.filter(row => row.date > todayInt));
    const postedCredits = part(credits.filter(row => row.date <= todayInt));
    const futureCredits = part(credits.filter(row => row.date > todayInt));
    return {
      total: posted.amount + future.amount - postedCredits.amount - futureCredits.amount,
      posted, future, credits: postedCredits, futureCredits,
      largest: purchases.length ? { name: purchases[0].name, amount: purchases[0].value } : null,
    };
  };
  return db ? run(db) : withDb(run);
}

/** Compras e créditos do ciclo (soma e quantidade), e pagamentos posteriores ao
 * fechamento, até hoje. O positivo sem `transferred_id` é classificado por
 * `_isUnlinkedCardPayment`: com descrição de pagamento ou categoria do grupo de
 * transferência vai para `payments`; senão é estorno/crédito, COM ou SEM
 * categoria. O vinculado (`transferred_id`) é sempre pagamento. Pagamento
 * abate a fatura fechada; estorno abate o ciclo.
 *
 * A atribuição ao ciclo segue o `billForecastDate` da Pluggy quando ele existe
 * (compras e estornos), pelo mesmo `_cycleAttributor` do ciclo aberto: é o banco
 * quem decide em que fatura o lançamento entra. Sem o campo (SimpleFIN,
 * lançamento manual, dado antigo), a janela `from`/`to` continua valendo como
 * antes. Pagamento segue a data: é a saída do banco, não um lançamento do
 * cartão.
 * @param {string} accountId @param {string} from @param {string} to
 * @param {string} today @param {any} [db] @param {string|null} [forecastMonth] `YYYY-MM`
 * @returns {{purchases: number, purchaseCount: number, payments: number, cyclePayments: number,
 *   credits: number, creditCount: number}} `payments` é o pago depois do fechamento;
 *   `cyclePayments`, dentro do ciclo
 */
function fetchClosedBillTotals(accountId, from, to, today, db, forecastMonth = null) {
  const asInt = iso => Number(iso.replaceAll('-', ''));
  const run = handle => {
    const fromInt = asInt(from);
    const toInt = asInt(to);
    const todayInt = asInt(today);
    const context = forecastMonth ? loadInstallmentContext() : null;
    const rows = _cardLedgerRows(handle, accountId, fromInt, todayInt, forecastMonth, context);
    const inCycle = _cycleAttributor(forecastMonth, fromInt, toInt, accountId, context, todayInt);
    let purchases = 0;
    let purchaseCount = 0;
    let payments = 0;
    let cyclePayments = 0;
    let credits = 0;
    let creditCount = 0;
    for (const row of rows) {
      if (row.amount < 0) {
        if (inCycle(row)) {
          purchases += -row.amount;
          purchaseCount++;
        }
        continue;
      }
      const payment = _hasTransferLink(row) || _isUnlinkedCardPayment(row);
      if (payment) {
        if (row.date > toInt && row.date <= todayInt) payments += row.amount;
        else if (row.date > fromInt && row.date <= toInt) cyclePayments += row.amount;
      } else if (inCycle(row)) {
        credits += row.amount;
        creditCount++;
      }
    }
    return { purchases, purchaseCount, payments, cyclePayments, credits, creditCount };
  };
  return db ? run(db) : withDb(run);
}

// Relatório mensal semanticamente mode-aware: agrega a meta Tracking ou o
// financiamento Envelope (snapshot do Actual) e o gasto corrente do SQLite
// para cada categoria, agrupados pelos pilares do Plano Consciente.
// monthStr: "YYYY-MM" (mês corrente ou passado).
// db: optional pre-opened Database handle (avoids opening/closing per call).
// scheduledIncome: receita agendada pendente (sumScheduledIncome), só faz
// sentido para o mês corrente — caller decide quando passar (ver
// computeEffectiveIncome).
function fetchMonthlySpendingReport(monthStr, db, scheduledIncome = 0, options = {}) {
  const [year, month] = monthStr.split('-').map(Number);
  if (db) return _buildMonthlySpendingReport(db, year, month, monthStr, scheduledIncome, options);
  return withDb(db => _buildMonthlySpendingReport(db, year, month, monthStr, scheduledIncome, options));
}

/** @param {any} db @param {any} planConfig @param {Date} referenceDate */
function _hasPendingSalary(db, planConfig, referenceDate) {
  try {
    const { resolveSalaryCategoryIds, nextSalarySchedule } = require('./budget.js');
    const ids = resolveSalaryCategoryIds(db, planConfig);
    return ids.size > 0 && nextSalarySchedule(require('./cash-events.js').fetchPendingMonthSchedules(db, referenceDate), ids) != null;
  } catch (error) {
    warn(`⚠️  Salário pendente indisponível: ${errMsg(error)}`);
    return false;
  }
}

/**
 * Previdência do participante do `mensal` de `month` (competência) ainda não registrada nos aportes
 * da conta de Investimentos: a previsão do desconto em folha enquanto o holerite do mês não chega.
 * @param {{payslips: any, month: string, planConfig: any, recorded: number[], accountId: string|null}} input
 * @returns {number} centavos
 */
function _forecastPayrollInvestment({ payslips, month, planConfig, recorded, accountId }) {
  const latest = Object.values(payslips.holerites).find(p => p.tipo === 'mensal' && p.competencia === month);
  if (!latest) return 0;
  const payroll = buildPayrollMonth({
    payslips: [latest], month: payslipCreditMonth(latest),
    pensionLinks: payslips.naturezas, pensionAccounts: planConfig.contas || null,
  });
  return unrecordedPayrollInvestment(payroll.investmentGroups, recorded, accountId);
}

/** Categorias de cada pilar e da receita, no mesmo perímetro dos totais do relatório. */
function _pillarCategoryIds(rows, bucketById, aporteIds) {
  const bucket = name => [...bucketById].filter(([, value]) => value === name).map(([id]) => id);
  return { fixed: bucket('fixed'), guiltFree: bucket('guiltFree'), investment: aporteIds.investment, savings: aporteIds.savings,
    income: rows.filter(row => row.is_income && !isTransferGroup(row.grp)).map(row => row.id) };
}

/** Aplica só a parcela efetiva da folha regular e carrega a evidência para a ponte de Fixos. */
function _applyFixedPayroll(fixos, payroll, payslipsAvailable, future, activityEndDate) {
  const reason = future ? 'mes_futuro' : !payslipsAvailable ? 'folha_indisponivel'
    : !payroll.fixedDetails.hasRegular ? 'sem_folha_regular_ate_o_corte' : null;
  const cut = future ? null : dates.addDays(dates.isoDate(dates.parseAbDate(activityEndDate)), -1);
  fixos.budgetSpent = fixos.spent;
  fixos.payroll = payroll.fixed;
  fixos.spent += payroll.fixed.total;
  fixos.payrollCoverage = { ...payroll.fixedDetails, cut, reason, skippedCount: payroll.skippedLoanAccounts.length };
}

/** Candidatas omitidas do detalhe, com valores do mês e classificação do Plano. */
function _zerosOmitidosEnvelope(rows, bucketById, spentMap) {
  return rows.filter(row => bucketById.has(row.id) && row.allocated === 0 && row.carriedIn === 0
    && (spentMap.get(row.id) ?? 0) === 0).map(row => {
    const bucket = bucketById.get(row.id);
    return { id: row.id, grupoId: row.grpId, pilar: bucket === 'fixed' ? 'fixos' : bucket === 'guiltFree' ? 'gastoLivre' : null };
  });
}

function _buildMonthlySpendingReport(db, year, month, monthStr, scheduledIncome = 0, {
  includeAccounts = true,
  // Drill-down de transações por categoria: só o /api/plano o exibe. Os laços de
  // histórico (Evolução, mediana de renda) leem agregados e pulam a consulta.
  includeTransactions = true,
  categoriaEvidencias = /** @type {string|null} */ (null),
  incluirZerosOmitidos = false,
  planConfig = config.actualBudget,
  referenceDate = new Date(),
  budgetSnapshot = null,
  incomeExpectation = null,
  // Holerites: `undefined` lê o armazenamento; `null` desliga a folha (regra de antes).
  payslipDoc = undefined,
  // Contratos de dívida: `undefined` lê o armazenamento; `null` desliga a
  // separação principal × encargos do consignado.
  contractsDoc = undefined,
  conditionsDoc = undefined,
  // Bloco anual de renda extraordinária: só o mês visto o pede (os laços de histórico não).
  extraordinaryYear = false,
  extraordinaryDestination = 'reserve',
  // Há agendamento de salário pendente? `undefined` consulta os agendamentos do banco.
  salaryPending = undefined,
  // Leitor dos meses fechados da mediana, para quem já os monta (Evolução do Big4):
  // sem ele o mês parcial relê até seis relatórios.
  readClosedReport = undefined,
  annualFacts = false,
} = {}) {
  // Categoria também tem DOIS espaços de nome — o rótulo configurado e o nome
  // dentro do orçamento —, e até aqui só conta tinha o conserto. Renomear
  // "🏠 Moradia" no Actual tirava o grupo de Fixos, jogava a despesa em "outros"
  // e mudava o percentual do pilar, sem erro nenhum. `planConfig` passa a ser o
  // configurado COM os nomes vivos; string continua valendo como nome literal.
  //
  // `planConfigSource` é a configuração de ORIGEM: as leituras recursivas de
  // meses fechados (mediana, bloco anual) precisam dela. Repassar o config já
  // resolvido em nomes perderia os IDs e o homônimo voltaria nesses meses.
  const planConfigSource = planConfig;
  const refsOuNomes = (refs, nomes) => (Array.isArray(refs) && refs.length ? refs : nomes);
  const categoriasVivas = resolveCategories(db, {
    ...planConfig,
    fixedCategories:     refsOuNomes(planConfig.fixedRefs, planConfig.fixedCategories),
    guiltFreeCategories: refsOuNomes(planConfig.guiltFreeRefs, planConfig.guiltFreeCategories),
  });
  planConfig = {
    ...planConfig,
    fixedCategories:           categoriasVivas.fixedNames,
    guiltFreeCategories:       categoriasVivas.guiltFreeNames,
    recurringIncomeCategories: categoriasVivas.recurringIncomeNames,
    investmentCategoryName:    categoriasVivas.investmentName,
    savingsCategoryName:       categoriasVivas.savingsName,
    // Os NOMES acima servem à exibição e às consultas por texto; as referências
    // com ID são o que impede um homônimo de outro grupo de entrar no balde.
    fixedRefs:                 categoriasVivas.fixedRefs,
    guiltFreeRefs:             categoriasVivas.guiltFreeRefs,
  };

  const rbMonth   = year * 100 + month;                              // 202605
  const startDate = dates.abDateInt(new Date(year, month - 1, 1));  // 20260501
  const accountsReport = includeAccounts
    ? _buildAccountsReport(db, year, month, monthStr, referenceDate)
    : { accounts: { onBudget: [], offBudget: [] } };

  // Mês futuro segue o caminho do mês incompleto (receita agendada na base, sem
  // reconciliação com o retrato) e não tem realizado nenhum: o que já está
  // lançado nele é lançamento futuro, não gasto.
  const regime = monthRegime(monthStr, dates.monthKey(referenceDate));
  const future = regime === 'future';
  const partial = regime !== 'closed';
  // No mês corrente, "realizado" termina hoje. Lançamentos pós-datados já
  // existentes no Actual continuam disponíveis na lista de transações e na
  // projeção, mas não podem consumir orçamento antes de acontecerem. A janela
  // (mesma do MCP `resumo_mes`) vive em `monthWindow`, fonte única do corte.
  const activityEndDate = future ? startDate : monthWindow(monthStr, referenceDate).to;

  // Alocações vêm da fronteira mode-aware. Um snapshot explícito é a fonte
  // canônica; o caminho sem snapshot permanece para fixtures/exportações
  // antigas de Tracking. Um Envelope real falha fechado: nunca é permitido
  // transformar a ausência do snapshot em uma leitura de Tracking.
  const snapshotProvided = budgetSnapshot != null;
  const detectedBudgetMode = budgetSnapshot?.mode || readBudgetMode(db);
  const snapshotAvailable = budgetSnapshot?.available === true;
  const legacyTracking = !snapshotProvided
    && detectedBudgetMode === 'envelope'
    && isLegacyTrackingDatabase(db);
  // Old test exports have no preferences and only reflect_budgets. Keep their
  // historical Tracking contract until they are migrated to a real budget.
  const budgetMode = legacyTracking ? 'tracking' : detectedBudgetMode;
  const envelopeSnapshotMissing = budgetMode === 'envelope' && !snapshotAvailable;
  const canReadRawAllocations = (!snapshotProvided && !envelopeSnapshotMissing)
    || (snapshotProvided && !snapshotAvailable && budgetMode === 'tracking');
  const budgetByCategory = new Map(
    (canReadRawAllocations ? readRawAllocations(db, budgetMode, rbMonth) : [])
      .map(row => [row.category, row.amount]));
  const snapshotByCategory = new Map(
    (snapshotAvailable ? (budgetSnapshot?.groups || []) : []).flatMap(group => group.categories || [])
      .map(category => [category.id, category]));
  const budgetedRows = db.prepare(`
    SELECT c.id, c.name AS cat, g.id AS grpId, g.name AS grp, g.is_income, c.hidden AS cHidden, g.hidden AS gHidden
    FROM categories c
    JOIN category_groups g ON c.cat_group = g.id
    WHERE c.tombstone = 0 AND g.tombstone = 0
    ORDER BY g.sort_order, c.sort_order
  `).all().map(row => {
    const category = snapshotByCategory.get(row.id);
    // Receita TAMBÉM tem orçado no Tracking (o plano de receita do mês). Antes
    // era zerado aqui, e o "bônus só orçado" ficava invisível para a
    // expectativa (e para a base dos pilares). Envelope já entrega `null`.
    const allocated = category
      ? category.allocated
      : (budgetMode === 'envelope' ? null : budgetByCategory.get(row.id) ?? 0);
    return {
      ...row,
      budgeted: allocated ?? 0,
      allocated,
      netActivity: category?.netActivity ?? null,
      carriedIn: category?.carriedIn ?? null,
      capacity: category?.capacity ?? null,
      available: category?.balance ?? null,
      overspentAmount: category?.overspentAmount ?? 0,
      snapshotState: category?.state ?? null,
    };
  });

  const aporteCatIds = aporteCategoryIds(db);
  const visibleExpenseRows = budgetedRows.filter(row => !row.is_income && !row.cHidden
    && !row.gHidden && !isTransferGroup(row.grp) && !aporteCatIds.has(row.id));
  const classification = resolveClassification(
    visibleExpenseRows,
    planConfig.fixedRefs ?? planConfig.fixedCategories,
    planConfig.guiltFreeRefs ?? planConfig.guiltFreeCategories,
  );
  const bucketById = new Map(classification.rows.map(row => [row.id, row.bucket]));

    // Atividade por categoria no mês, da fonte única de receita e despesa
    // (`actual/fluxo.js`): mesmo perímetro de toda tela e e-mail. Chave = id da
    // categoria resolvido (`category_mapping`); `null` = sem categoria, que
    // agrega também categoria apagada. Valor com sinal, como o Actual guarda.
    const window = { from: startDate, to: activityEndDate };
    let lancamentosDoRealizado = null;
    const lerFluxo = () => fetchFlowRows(db, window);
    const flowRows = categoriaEvidencias && bucketById.has(categoriaEvidencias) && !future
      ? db.transaction(() => {
        const rows = lerFluxo();
        try {
          lancamentosDoRealizado = require('./desvios-lancamentos.js').lerLancamentosDoRealizado(db, {
            ...window, categoryId: categoriaEvidencias,
          });
        } catch { /* O realizado segue disponível se a evidência falhar. */ }
        return rows;
      })()
      : lerFluxo();
    /** @type {Map<string|null, number>} */
    const spentMap = new Map();
    /** @type {Map<string|null, number>} */
    const openingMap = new Map();
    for (const row of flowRows) {
      const target = row.kind === 'abertura' ? openingMap : spentMap;
      target.set(row.categoryId, (target.get(row.categoryId) || 0) + row.credit - row.debit);
    }

    // Transações on-budget do mês, agrupadas por categoria (para drill-down no frontend).
    // Mesmos filtros da spentRows; resolve o payee via FK description → payees.
    // category_mapping: mesmo motivo que spentRows — sem ele, transações com IDs
    // de categoria antigos não aparecem no drill-down de nenhuma categoria.
    const catTxnRows = !includeTransactions ? [] : db.prepare(`
      SELECT COALESCE(cm.transferId, t.category) AS cat_id, t.date, t.amount, t.notes,
             t.imported_description AS imp, p.name AS payee
      FROM transactions t
      JOIN accounts a ON a.id = t.acct
      LEFT JOIN category_mapping cm ON cm.id = t.category
      LEFT JOIN payees p ON t.description = p.id
      WHERE ${_budgetTxnSql(db)}
        AND a.tombstone = 0
        AND a.offbudget = 0
        AND ${_brlAccountSql('a')}
        AND NOT ${aberturaSql(db)}
        AND t.date >= ? AND t.date < ?
      ORDER BY t.date DESC, t.sort_order DESC, t.id DESC
    `).all(startDate, activityEndDate);

    const txnsByCategory = new Map();
    for (const r of catTxnRows) {
      if (!txnsByCategory.has(r.cat_id)) txnsByCategory.set(r.cat_id, []);
      txnsByCategory.get(r.cat_id).push({
        date:   dates.isoDate(dates.parseAbDate(r.date)),
        payee:  r.payee || r.notes || r.imp || '—',
        amount: r.amount,  // cents — preserva negativos (regra de domínio)
      });
    }

    // Fluxos das contas de Investimentos/Reserva. Apenas transferências cuja
    // contraparte é on-budget contam como aporte/resgate; rendimentos, tarifas
    // e rebalanceamentos ficam separados pelo helper canônico.
    // Resolve por ID (nome vivo no orçamento), com fallback para o rótulo
    // configurado: consultar pelo rótulo zeria os fluxos em silêncio ao
    // renomear a conta no Actual (já aconteceu).
    const resolvido = resolveAccounts(db, planConfig);
    const invName = resolvido.investmentName || (planConfig.investmentAccountName ?? 'Investimentos');
    const savName = resolvido.savingsName || (planConfig.savingsAccountName ?? 'Economias');

    const invAcct = db.prepare(
      'SELECT id, name, offbudget FROM accounts WHERE name=? AND tombstone=0'
    ).get(invName || null);

    const savAcct = db.prepare(
      'SELECT id, name, offbudget FROM accounts WHERE name=? AND tombstone=0'
    ).get(savName || null);

    // Aporte e resgate do lado do orçamento, da fonte única (`actual/fluxo.js`):
    // a mesma função do e-mail Executivo.
    const flowWindow = { from: startDate, to: activityEndDate };
    const investmentFlow = fetchAporteFlow(db, invAcct, flowWindow);
    const savingsFlow = fetchAporteFlow(db, savAcct, flowWindow);

    // Folha: o que o holerite mostra e a conta esconde (ver `buildPayrollMonth`). Mês futuro não tem
    // realizado, então não lê holerite.
    const payslips = future ? null : (payslipDoc === undefined ? _loadPayslipDoc() : payslipDoc);
    const loanContracts = future ? null
      : (contractsDoc === undefined ? _loadContractsDoc() : contractsDoc);
    const allPayslips = payslips ? Object.values(payslips.holerites) : [];
    // Mesmo corte das transações: holerite que só cai depois de `activityEndDate` ainda não é realizado.
    // Fica em `allPayslips` para a previsão do salário pendente.
    const payslipList = allPayslips.filter(p => !_creditsAfter(p, activityEndDate));
    const payroll = buildPayrollMonth({
      payslips: payslipList,
      month: monthStr,
      employer: payslips ? _employerOf(payslips, monthStr) : null,
      loanPayments: payslipList.length ? _readLoanPayments(db, flowWindow) : [],
      incomeCredits: payslipList.length ? _incomeCredits(db, startDate, activityEndDate) : [],
      // Destino de cada desconto de previdência: o vínculo por código e as contas configuradas com
      // papel `previdencia`. Só um aporte lançado NA MESMA conta pode ser o mesmo dinheiro da folha.
      pensionLinks: payslips ? payslips.naturezas : null,
      pensionAccounts: planConfig.contas || null,
      contractsDoc: loanContracts,
      correctionCharges: payslipList.length
        ? _loanCorrectionCharges(db, { from: startDate, to: activityEndDate }, conditionsDoc, loanContracts)
        : new Map(),
    });
    for (const [id, amount] of payroll.expenseOffsets) spentMap.set(id, (spentMap.get(id) ?? 0) + amount);
    // A previdência do participante só entra no pilar Investimentos se o aporte ainda não estiver
    // registrado como transferência NA CONTA comparada: lançar e somar a folha contava duas vezes,
    // mas um aporte de valor igual em outra conta não é o mesmo dinheiro. O pilar mede só a folha
    // regular (primeiro grupo); a das folhas extraordinárias fica em campo informativo.
    const payrollInvestmentGroups = payroll.investment > 0
      ? unrecordedPayrollInvestmentByGroup(payroll.investmentGroups,
        fetchAporteContributions(db, invAcct, flowWindow), invAcct?.id ?? null)
      : [];
    const payrollInvestment = payrollInvestmentGroups[0] ?? 0;
    const payrollInvestmentExtra = payrollInvestmentGroups.slice(1)
      .reduce((sum, value) => sum + value, 0);

    // Build result structure
    const income     = { budgeted: 0, received: 0, categories: [] };
    // Grupos por ID num Map: o nome vem do orçamento e, como chave de objeto,
    // `__proto__`/`constructor`/`toString` alterariam objetos do processo.
    const fixos      = { budgeted: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0, spent: 0, groups: new Map() };
    const guiltFree  = { budgeted: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0, spent: 0, groups: new Map() };
    const other      = { budgeted: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0, spent: 0, groups: new Map() };
    let hiddenExpenses = 0;
    const zeroBudgetCats = [];
    const overBudgetCats = [];
    const attention = [];
    const reconciliationWarnings = [];

    for (const row of budgetedRows) {
      const rawActivity = spentMap.get(row.id) || 0;
      // Realizado com sinal nos dois modos, como `actual/fluxo.js`: reembolso
      // maior que o gasto deixa a categoria negativa. Só a célula do envelope
      // (o gasto que a linha da categoria mostra) fica sem negativo — travar os
      // totais fazia pilares e despesa divergirem entre os modos.
      const realized = -rawActivity;
      const spent = budgetMode === 'envelope' ? Math.max(0, realized) : realized;
      const bgt   = row.budgeted;
      const transferGroup = isTransferGroup(row.grp);

      // Aporte é transferência em qualquer grupo: fora de receita, despesa e orçado.
      // Grupo técnico (Xfers) é transferência, não receita: mesmo que o grupo
      // esteja marcado `is_income=1` por engano, o orçado dele não pode entrar
      // em `income.budgeted`. A transferência identificada tem precedência
      // sobre a flag de receita, como em `actual/fluxo.js`.
      if (transferGroup || aporteCatIds.has(row.id)) continue;

      // Reconcile every category the report can expose from the Actual
      // snapshot, including hidden categories and income. Transfer groups are
      // intentionally excluded from this report's SQL activity, so comparing
      // them here would manufacture a warning for a deliberate omission.
      //
      // The current month is excluded for the same reason, not as a weakened
      // guard: the snapshot's netActivity covers the whole month while this
      // report's SQL now stops at `activityEndDate`. A post-dated card
      // instalment would raise a warning on every tick until its date arrives —
      // a difference the cut creates on purpose.
      if (snapshotAvailable && row.netActivity != null && !partial) {
        // O Actual soma o saldo inicial na atividade da categoria; o relatório, não.
        const ledger = rawActivity + (openingMap.get(row.id) || 0) - (payroll.expenseOffsets.get(row.id) ?? 0);
        const sqlNetActivity = row.is_income ? ledger : -ledger;
        if (Math.abs(row.netActivity - sqlNetActivity) > 1) {
          reconciliationWarnings.push({
            categoryId: row.id,
            category: row.cat,
            snapshot: row.netActivity,
            sqlite: sqlNetActivity,
            difference: row.netActivity - sqlNetActivity,
          });
        }
      }

      if (row.is_income) {
        // Realizado sai do SQL nos dois modos, com sinal: o estorno abate a
        // receita (DV2). O `netActivity` do snapshot só alimenta a reconciliação
        // acima — ler dele aqui dava à receita um perímetro diferente (conta USD).
        const received = spentMap.get(row.id) || 0;
        income.budgeted  += bgt;
        income.received  += received;
        if (bgt !== 0 || received !== 0)
          income.categories.push({ id: row.id, name: row.cat, budgeted: bgt, allocated: row.allocated, received });
        continue;
      }

      // Categoria/grupo oculto: mantido em validCategoryIds (não vira falso "sem
      // categoria") e fora do detalhamento. O valor continua no total agregado
      // de despesas para preservar a reconciliação financeira.
      if (row.cHidden || row.gHidden) {
        hiddenExpenses += realized;
        continue;
      }

      const allocated = row.allocated;
      const envelope = budgetMode === 'envelope' && snapshotAvailable;
      if (budgetMode === 'tracking' && bgt === 0 && spent > 0) {
        zeroBudgetCats.push({ name: row.cat, group: row.grp, spent });
      }

      if (budgetMode === 'tracking' && bgt > 0 && spent > bgt) {
        overBudgetCats.push({ name: row.cat, group: row.grp, budgeted: bgt, excess: spent - bgt });
      }
      // No Envelope o estouro é saldo NEGATIVO, não spent > allocated: gastar
      // além do alocado pode ser drawdown de saldo trazido, e isso não é falha.
      // O denominador é a capacidade (saldo trazido + alocado), como em
      // `computeEnvelopePredictiveAlerts` e `_categoryState`.
      if (envelope && row.overspentAmount > 0) {
        overBudgetCats.push({
          name: row.cat, group: row.grp,
          budgeted: row.capacity ?? 0,
          excess: row.overspentAmount,
        });
        attention.push({ type: 'overspent', name: row.cat, group: row.grp, amount: row.overspentAmount });
      } else if (envelope && row.snapshotState === 'drawdown') {
        // O consumo do saldo trazido é o gasto ACIMA do alocado — o restante
        // foi coberto pela alocação do mês. Emitir `spent` chamava o gasto
        // total de consumo do saldo e inflava linha e total do banner. Mesma
        // conta da decomposição da categoria (`_catRowHtml`).
        attention.push({
          type: 'drawdown', name: row.cat, group: row.grp,
          amount: spent - (allocated ?? 0),
        });
      } else if (budgetMode === 'tracking' && bgt === 0 && spent > 0) {
        attention.push({ type: 'no_plan', name: row.cat, group: row.grp, amount: spent });
      } else if (budgetMode === 'tracking' && bgt > 0 && spent > bgt) {
        attention.push({ type: 'above_plan', name: row.cat, group: row.grp, amount: spent - bgt });
      }
      const bucketName = bucketById.get(row.id) || 'other';
      const bucket = bucketName === 'fixed'     ? fixos
                   : bucketName === 'guiltFree' ? guiltFree
                   : other;

      if (!bucket.groups.has(row.grpId)) bucket.groups.set(row.grpId, {
        id: row.grpId, group: row.grp, budgeted: 0, allocated: 0, carriedIn: 0, capacity: 0,
        available: 0, overspentAmount: 0, spent: 0, categories: [],
      });
      const g = bucket.groups.get(row.grpId);

      bucket.budgeted += bgt;
      bucket.allocated += allocated ?? 0;
      bucket.carriedIn += row.carriedIn ?? 0;
      bucket.capacity += row.capacity ?? 0;
      bucket.available += row.available ?? 0;
      bucket.overspentAmount += row.overspentAmount;
      bucket.spent    += realized;
      g.budgeted      += bgt;
      g.allocated     += allocated ?? 0;
      g.carriedIn     += row.carriedIn ?? 0;
      g.capacity      += row.capacity ?? 0;
      g.available     += row.available ?? 0;
      g.overspentAmount += row.overspentAmount;
      g.spent         += realized;

      if (allocated !== 0 || row.carriedIn !== 0 || realized !== 0)
        g.categories.push({
          id: row.id, name: row.cat, realized, budgeted: bgt, allocated, carriedIn: row.carriedIn,
          capacity: row.capacity, available: row.available,
          overspentAmount: row.overspentAmount, state: row.snapshotState,
          spent, transactions: txnsByCategory.get(row.id) || [],
        });
    }

    // Uncategorized: transactions with no category. Covers three cases:
    //   1. category IS NULL
    //   2. category = '' (AB sometimes stores empty string)
    //   3. category is a non-UUID string not matching any real category
    //      (e.g. "Same person transfer" from Pluggy imports)
    // Count and total are computed independently: two transactions can net to
    // zero (e.g. a same-person transfer pair) yet both still need attention.
    const validCategoryIds = new Set(budgetedRows.map(r => r.id));
    const hasUnrecognized = [...spentMap.keys()]
      .some(k => k === null || k === '' || !validCategoryIds.has(k));

    const uncategorizedCount = hasUnrecognized
      ? (db.prepare(`
          SELECT COUNT(*) AS cnt FROM transactions t
          JOIN accounts a ON a.id = t.acct
          WHERE t.tombstone = 0
            AND a.tombstone = 0
            AND a.offbudget = 0
            AND ${_brlAccountSql('a')}
            AND (t.isParent IS NULL OR t.isParent = 0)
            AND (t.transferred_id IS NULL OR t.transferred_id = '')
            AND NOT ${aberturaSql(db)}
            AND (t.category IS NULL OR t.category = ''
                 OR t.category NOT IN (SELECT id FROM categories WHERE tombstone = 0))
            AND t.date >= ? AND t.date < ?
        `).get(startDate, activityEndDate)?.cnt ?? 0)
      : 0;

    const uncategorizedRaw = [...spentMap.entries()]
      .filter(([k]) => k === null || k === '' || !validCategoryIds.has(k))
      .reduce((sum, [, v]) => sum + v, 0);
    // Com sinal nos dois modos, como toda despesa: um crédito sem categoria
    // (reembolso) abate o total e o Resultado do mês. Só o gasto não planejado
    // do envelope, que não fica negativo, usa o piso (`unplannedUncategorized`).
    const uncategorizedTotal = 0 - uncategorizedRaw;
    const unplannedUncategorized = budgetMode === 'envelope' ? Math.max(0, uncategorizedTotal) : uncategorizedTotal;

    const zeroBudgetTotal = zeroBudgetCats.reduce((s, c) => s + c.spent, 0);
    zeroBudgetCats.sort((a, b) => b.spent - a.spent);

    const overBudgetTotal = overBudgetCats.reduce((s, c) => s + c.excess, 0);
    overBudgetCats.sort((a, b) => b.excess - a.excess);

    // Convert groups objects to sorted arrays
    const sortGroups = map => [...map.values()].sort((a, b) => b.spent - a.spent);

    // Renda-base pela folha: troca o líquido creditado por (bruto − impostos) da regular. No mês em
    // andamento, o salário ainda agendado usa o bruto − impostos do último `mensal` (onde o agendamento
    // traz o líquido previsto), mantendo a data do agendamento.
    const baseAdjustment = payroll.state === 'regular' ? payroll.baseAdjustment : 0;
    const rawReceived = income.received;
    // A diferença só entra com salário pendente: um aluguel ou freela agendado não traz o líquido do mensal.
    const forecastGap = partial && !future && scheduledIncome > 0
      && !_hasCredited(payslipList, monthStr, 'mensal') && payslips
      && (salaryPending ?? _hasPendingSalary(db, planConfig, referenceDate)) ? salaryBasisGap(payslips) : null;
    const forecastDelta = forecastGap?.delta ?? 0;
    // Previdência do último mensal, enquanto o holerite do mês não chega: previsão só da folga
    // (`dailyBudgetGoals`); o realizado dos pilares segue sem ela.
    const payrollForecast = forecastGap && payslips
      ? _forecastPayrollInvestment({ payslips, month: forecastGap.month, planConfig,
        recorded: fetchAporteContributions(db, invAcct, flowWindow), accountId: invAcct?.id ?? null })
      : 0;
    income.payroll = {
      state: payroll.state === 'regular' ? 'regular' : forecastDelta > 0 ? 'forecast' : 'none',
      baseAdjustment, forecastDelta,
      regularBasis: payroll.regularBasis, regularNet: payroll.regularNet,
      // Só a folha regular que casou com crédito explica a base; o total de
      // todos os holerites regulares continua acima, para os demais leitores.
      matchedRegularBasis: payroll.matchedRegularBasis, matchedRegularNet: payroll.matchedRegularNet,
      matchedRegularRetentions: payroll.matchedRegularRetentions, matchedRegularCompensation: payroll.matchedRegularCompensation,
      creditedNet: payroll.creditedNet,
      regularGap: payroll.state === 'regular' ? payroll.regularBasis - payroll.regularNet : 0,
      extraordinary: payroll.extraordinary, extraordinaryNet: payroll.extraordinaryNet,
      extraordinaryCreditedNet: payroll.extraordinaryCreditedNet,
      // Descontos que o holerite traz e os pilares não somam: o fecho dos descontos em folha os
      // mostra com nome próprio.
      holdbacksComplete: payroll.holdbacksComplete,
      regularLoanRecorded: payroll.regularLoanRecorded,
      regularPensionRecorded: payroll.regularInvestment - (payrollInvestmentGroups[0] ?? 0),
    };
    let expectation = incomeExpectation || buildIncomeExpectation({
      mode: budgetMode,
      budgeted: income.budgeted,
      received: income.received + baseAdjustment,
      scheduled: partial ? scheduledIncome + forecastDelta : 0,
      partial,
      categories: income.categories,
    });
    if (incomeExpectation && expectation.source !== 'tracking-budget' && (baseAdjustment || forecastDelta)) {
      const move = baseAdjustment + forecastDelta;
      expectation = { ...expectation, received: Math.max(0, expectation.received + baseAdjustment),
        expected: Math.max(0, expectation.expected + move) };
    }
    // When the caller already loaded the canonical expectation, it is the
    // source of truth for both modes. The generated expectation above is
    // equivalent to the historical Tracking calculation, so this preserves
    // the legacy result while allowing Envelope to avoid a budget denominator.
    // `received` é a base ajustada pela folha (a dos pilares); as entradas do banco ficam em `receivedRaw`.
    income.receivedRaw = rawReceived;
    income.received = expectation.received;
    // Receita do RESULTADO: tudo o que entrou (`receivedRaw`) mais o ajuste da folha REGULAR
    // conciliada. A base dos pilares (`received`) tira o extraordinário de propósito; o Resultado
    // não — esse dinheiro entrou no mês. Só a regular entra no ajuste: um extraordinário sem
    // crédito na receita não pode ser somado, porque não entrou.
    income.resultReceived = rawReceived
      + (payroll.state === 'regular' ? payroll.matchedRegularBasis - payroll.matchedRegularNet : 0);
    const incomeBasis = resolveIncomeBasis({ incomeExpectation: expectation });
    income.effective = incomeBasis.amount;
    income.expected = expectation.expected;
    income.remaining = expectation.remaining;
    income.scheduled = partial ? scheduledIncome : 0;
    income.basis = incomeBasis.kind;
    income.source = expectation.source;
    income.confidence = expectation.confidence;
    income.partial = expectation.partial;
    income.available = incomeBasis.available;

    // Mês em andamento: os PERCENTUAIS dos pilares usam a MAIOR base entre a
    // mediana dos meses fechados (piso estável) e a receita conhecida
    // (`income.effective` = max(orçado, recebido + agendado)). A mediana sozinha
    // ignorava reembolso/bônus assegurado: em 2026, abril daria 231% de Fixos
    // contra 68% do realizado; setembro daria 43% contra 36%. O A só sobe quando
    // uma receita não orçada cai — nunca desce abaixo da mediana.
    // Mês fechado mantém a receita realizada. O rótulo da página segue
    // `pillarBaseKind`.
    income.referenceBase = null;
    if (partial) {
      const priorReports = new Map();
      const readReport = priorMonth => {
        if (!priorReports.has(priorMonth)) priorReports.set(priorMonth, fetchMonthlySpendingReport(
          priorMonth, db, 0, { includeAccounts: false, includeTransactions: false, planConfig: planConfigSource, referenceDate,
            budgetSnapshot: null, payslipDoc },
        ));
        return priorReports.get(priorMonth);
      };
      try {
        const reference = referenceIncomeFor(db, planConfig, referenceDate, { income },
          readClosedReport ?? readReport);
        income.referenceBase = reference.source === 'median' ? reference.amount : null;
        income.referenceSource = reference.source;
        income.referenceMonths = reference.months;
        income.referenceSamples = reference.samples;
        income.referenceRecurring = reference.recurring;
      } catch (error) {
        warn(`⚠️  Receita-base indisponível em ${monthStr}: ${errMsg(error)}`);
        income.referenceSource = 'unavailable';
      }
    }
    // "Receita conhecida" só conta quando é previsão de verdade — orçado de
    // receita, recebido + agendado, orçado atingido ou holerite regular
    // creditado no mês. A regra é a de `isKnownIncomeBasis` (a mesma que o Big4
    // consumia à parte) para que as três telas nunca divirjam.
    const knownIncome = isKnownIncomeBasis(income) ? income.effective : 0;
    income.pillarBase = partial ? Math.max(income.referenceBase ?? 0, knownIncome) : income.effective;
    income.pillarBaseKind = !partial
      ? 'received'
      : (income.referenceBase != null && income.referenceBase >= income.pillarBase) ? 'median'
        : (income.pillarBase > 0 ? 'projected' : 'received');
    const pillarIncome = income.pillarBase;

    _applyFixedPayroll(fixos, payroll, Boolean(payslips), future, activityEndDate);

    const expenses = {
      fixed: fixos.spent,
      guiltFree: guiltFree.spent,
      categorizedOther: other.spent,
      hidden: hiddenExpenses,
      uncategorized: uncategorizedTotal,
      other: other.spent + hiddenExpenses + uncategorizedTotal,
      total: fixos.spent + guiltFree.spent + other.spent + hiddenExpenses + uncategorizedTotal,
    };
    const visibleTotal = fixos.spent + guiltFree.spent + other.spent;
    const classifiedTotal = fixos.spent + guiltFree.spent;
    const classificationPayload = {
      overlaps: classification.overlaps.map(row => ({ id: row.id, group: row.grp, category: row.cat })),
      unmatched: classification.unmatched,
      enabled: classification.enabled,
      configured: classification.configured,
      coverage: {
        classified: classifiedTotal,
        other: other.spent,
        pct: visibleTotal > 0 ? Math.round(classifiedTotal / visibleTotal * 100) : null,
      },
    };

    // Alvo de Investimentos/Reserva = o MAIOR entre o piso percentual da
    // receita-base e o aporte AGENDADO do mês (`aporteTargets`). `budgeted` é
    // esse alvo, e é dele que a folga diária reserva o aporte.
    const aportes = scheduledAportesForMonth(db, monthStr, planConfig);
    const alvos = aporteTargets(aportes, pillarIncome, {
      investment: planConfig.investmentRatioMin, savings: planConfig.savingsRatioMin,
    });
    // Mês futuro avalia o PLANO, porque realizado não existe: o orçado de Fixos e
    // Gasto livre contra o teto, e o aporte agendado contra o alvo.
    const flowZone = (flow, target, name) => {
      if (name === '') return {
        ...flow, reason: 'not_configured', scheduled: null, budgeted: null,
        netContribution: null, spent: null, netFlow: null, contribution: null, payroll: null,
        evaluation: { amount: null, target: null, targetAmount: null, targetKind: null,
          ok: null, pct: null, state: 'unavailable', reason: 'not_configured', partial },
      };
      const targetAmount = target.amount;
      const evaluation = evaluatePillar({
        amount: future ? target.scheduled : flow.netContribution + (target.payroll ?? 0),
        income: pillarIncome,
        ...(target.kind === 'ratio' ? { targetRatio: target.ratio } : { targetAmount }),
        mode: 'floor',
        configured: flow.available,
        unavailableReason: flow.reason || 'not_configured',
        partial,
      });
      const folha = target.payroll ?? 0;
      const netContribution = flow.netContribution + folha;
      return {
        ...flow,
        budgetNet: flow.netContribution,
        payroll: folha,
        netContribution,
        spent: netContribution,
        contribution: Math.max(0, netContribution),
        netFlow: netContribution,
        scheduled: target.scheduled,
        budgeted: targetAmount,
        evaluation,
      };
    };
    const investmentZone = { ...flowZone(investmentFlow,
      { ...alvos.investment, scheduled: aportes.investment, payroll: payrollInvestment }, invName),
      accountId: invAcct?.id ?? null,
      payrollExtraordinary: invName ? payrollInvestmentExtra : null, payrollForecast };
    const savingsZone = { ...flowZone(savingsFlow, { ...alvos.savings, scheduled: aportes.savings }, savName),
      accountId: savAcct?.id ?? null };
    const fixedEvaluation = evaluatePillar({
      amount: future ? fixos.budgeted : fixos.spent,
      income: pillarIncome,
      targetRatio: planConfig.fixedRatioMax ?? defaultFor('plano.fixedRatioMax'),
      mode: 'cap',
      configured: classification.configured.fixed,
      unavailableReason: 'categories_not_configured',
      partial,
    });
    const guiltFreeEvaluation = classification.enabled.guiltFree
      ? evaluatePillar({
          amount: future ? guiltFree.budgeted : guiltFree.spent,
          income: pillarIncome,
          targetRatio: planConfig.guiltFreeRatioMax ?? defaultFor('plano.guiltFreeRatioMax'),
          mode: 'cap',
          configured: classification.configured.guiltFree,
          unavailableReason: 'categories_not_found',
          partial,
        })
      : null;

    const budgetAvailable = snapshotProvided ? snapshotAvailable : budgetMode !== 'envelope';
    const budgetSemantics = {
      mode: budgetMode,
      available: budgetAvailable,
      reason: budgetAvailable ? null : (budgetSnapshot?.unavailableReason || 'snapshot_required'),
      referenceKind: budgetMode === 'envelope' ? 'funding' : 'target',
      toBudget: budgetMode === 'envelope' && snapshotAvailable
        ? budgetSnapshot.totals?.toBudget ?? null
        : null,
      allocated: budgetMode === 'envelope' && snapshotAvailable
        ? budgetSnapshot.totals?.allocated ?? null
        : null,
      reconciliation: snapshotAvailable ? reconciliationWarnings.length === 0 : null,
      warnings: reconciliationWarnings,
      ...(budgetMode === 'envelope' && snapshotAvailable && budgetSnapshot.beforeEnvelopeStart === true
        ? { beforeEnvelopeStart: true } : {}),
    };
    recordReconciliationMismatch(reconciliationWarnings.length);
    if (budgetMode === 'envelope' && snapshotAvailable && budgetSnapshot.totals?.toBudget < 0) {
      attention.push({ type: 'overallocated', amount: Math.abs(budgetSnapshot.totals.toBudget) });
    }
    const report = {
      month:      monthStr,
      regime,
      income,
      payrollRubrics: payrollRubrics(payroll, payrollInvestmentGroups),
      budgetSemantics,
      fixos:      { ...fixos,     groups: sortGroups(fixos.groups) },
      guiltFree:  { ...guiltFree, groups: sortGroups(guiltFree.groups) },
      other:      { ...other,     groups: sortGroups(other.groups) },
      hiddenExpenses,
      expenses,
      classification: classificationPayload,
      pillars: {
        fixed: fixedEvaluation,
        investment: investmentZone.evaluation,
        savings: savingsZone.evaluation,
        guiltFree: guiltFreeEvaluation,
      },
      unplanned: {
        total:         zeroBudgetTotal + unplannedUncategorized,
        zeroBudget:    zeroBudgetCats,
        uncategorized: { total: unplannedUncategorized, count: uncategorizedCount },
      },
      overBudget: {
        total:      overBudgetTotal,
        categories: overBudgetCats,
      },
      attention,
      accounts: accountsReport.accounts,
      fixedRatioMax:     planConfig.fixedRatioMax,
      guiltFreeRatioMax: planConfig.guiltFreeRatioMax,
      aporteCategoryIds: aportes.categoryIds,
      explicitBudget: explicitBudgets({ db, mode: budgetMode, month: rbMonth, unavailable: envelopeSnapshotMissing,
        rows: budgetedRows, ids: _pillarCategoryIds(budgetedRows, bucketById, aportes.categoryIds) }),
      investimento: investmentZone,
      reserva: savingsZone,
      // O empregador fica fora da base e dos pilares: aparece só como a linha "aportou".
      payroll: {
        state: income.payroll.state,
        employer: payroll.employer,
        employerParts: payroll.employerParts,
        employerTypes: payroll.employerTypes,
        employerNature: payroll.employerNature,
        fixed: payroll.fixed,
        investment: payroll.investment,
        regularInvestment: payroll.regularInvestment,
        extraordinaryInvestment: payroll.extraordinaryInvestment,
        investmentItems: payroll.investmentItems,
        ...(!invName && payroll.investment > 0 ? {
          pensionOutsidePillar: { regular: payrollInvestment, extraordinary: payrollInvestmentExtra },
        } : {}),
        skippedLoanAccounts: payroll.skippedLoanAccounts, loanPosted: payroll.loanPosted,
        ...(annualFacts ? { loanTransferOffsets: payroll.loanTransferOffsets } : {}),
        ...(payroll.expenseOffsets.size ? { expenseOffsets: _payrollExpenseOffsets(payroll.expenseOffsets, budgetedRows) } : {}),
      },
    };
    if (extraordinaryYear && payslips) {
      report.extraordinary = _buildExtraordinaryYear({
        db, report, year, payslipList, payslips, planConfig: planConfigSource, referenceDate, destination: extraordinaryDestination,
      });
    }
    return { ...report, ...(categoriaEvidencias ? { lancamentosDoRealizado } : {}),
      ...(annualFacts ? require('./resumo-anual-categorias.js').monthlyFacts({
        db, budgetedRows, spentMap, aporteCatIds, budgetSemantics, rbMonth, payroll,
      }) : {}),
      ...(incluirZerosOmitidos && budgetMode === 'envelope' && budgetAvailable
        && (!budgetSemantics.beforeEnvelopeStart || !partial)
        ? { zerosOmitidosEnvelope: _zerosOmitidosEnvelope(budgetedRows, bucketById, spentMap) } : {}) };
}

function _loadPayslipDoc() {
  try {
    return require('./holerite.js').payslipStore.read();
  } catch (error) {
    warn(`⚠️  holerites indisponíveis para o plano: ${errMsg(error)}`);
    return null;
  }
}

/** Contratos de dívida do extrato: separam principal de encargos no consignado. */
/** Juros da correção automática por conta no período; leitura que falha deixa sem composição. */
function _loanCorrectionCharges(db, window, conditionsDoc, contractsDoc) {
  try {
    return require('./consignado-composicao.js').correctionChargesByAccount(db, window, {
      conditionsDoc: conditionsDoc === undefined ? require('./condicoes-divida.js').conditionsStore.read() : conditionsDoc,
      contractsDoc,
    });
  } catch (error) {
    warn(`⚠️  correção de dívida indisponível para o plano: ${errMsg(error)}`);
    return new Map();
  }
}

function _loadContractsDoc() {
  try {
    return require('./contratos-divida.js').debtContractsStore.read();
  } catch (error) {
    warn(`⚠️  contratos de dívida indisponíveis para o plano: ${errMsg(error)}`);
    return null;
  }
}

/** Patrocinadora + FGTS do mês (competência), do mesmo cálculo da linha "poupança na folha". */
function _employerOf(doc, monthStr) {
  try {
    const { payrollSavingsFor, employerPayslipTypes } = require('./holerite.js');
    const savings = payrollSavingsFor(doc, monthStr);
    return savings && { ...savings, types: employerPayslipTypes(doc, monthStr) };
  } catch (error) {
    warn(`⚠️  aporte do empregador indisponível em ${monthStr}: ${errMsg(error)}`);
    return null;
  }
}

/** O crédito do holerite (disponibilidade) cai em ou depois do fim exclusivo da atividade (AAAAMMDD)?
 * Sem disponibilidade vale a competência, que não tem dia: nunca é futuro. */
function _creditsAfter(payslip, endDate) {
  return Boolean(payslip.disponibilidade) && Number(payslip.disponibilidade.replaceAll('-', '')) >= endDate;
}

function _hasCredited(payslipList, monthStr, tipo) {
  return payslipList.some(p => p.tipo === tipo && payslipCreditMonth(p) === monthStr);
}

/** Lançamentos disponíveis para a conciliação da parcela do holerite. */
function _readLoanPayments(db, window) {
  try {
    return loanPaymentCandidates(db, window);
  } catch (error) {
    warn(`⚠️ Lançamentos de consignado indisponíveis: ${errMsg(error)}`);
    return [];
  }
}

/** Créditos que entraram em categoria de RENDA no período, um por lançamento, no mesmo
 * perímetro de `income.received`. O ajuste da base casa o líquido do holerite com o crédito real: o
 * que caiu fora da receita (não importado, lançado em despesa) não pode encolher a base.
 *
 * Um depósito dividido no Actual vira um pai (`isParent=1`) e filhos com `parent_id`; o perímetro
 * exclui o pai e devolve cada filho. O casamento precisa do total do split — mas só dos filhos que
 * entraram em categoria de renda, COM os sinais, porque um estorno dentro do split abate o que
 * `income.received` mostra. O total negativo de um split não é crédito e fica fora. `parts` diz
 * quanto do crédito está em cada categoria, para a grade tirá-lo de onde ele entrou.
 * @param {import('better-sqlite3').Database} db @param {number} startDate @param {number} endDate */
function _incomeCredits(db, startDate, endDate) {
  const { joins, where } = flowPerimeterSql(db);
  let rows;
  try {
    rows = db.prepare(`
      SELECT COALESCE(NULLIF(t.parent_id, ''), t.id) AS id, c.id AS categoryId,
        c.name AS category, SUM(t.amount) AS amount, MIN(t.date) AS date
      FROM transactions t
      ${joins}
      WHERE ${where} AND g.is_income = 1
        AND t.date >= ? AND t.date < ?
      GROUP BY COALESCE(NULLIF(t.parent_id, ''), t.id), c.id
      ORDER BY 1, 2
    `).all(startDate, endDate);
  } catch {
    return [];
  }
  const credits = new Map();
  for (const { id, categoryId, category, amount, date } of rows) {
    const credit = credits.get(id) ?? { amount: 0, date, parts: [] };
    credit.amount += amount;
    credit.parts.push({ categoryId, category, amount });
    credits.set(id, credit);
  }
  return [...credits.values()].filter(credit => credit.amount > 0);
}

/** Bloco anual de renda extraordinária do ano do mês visto (ver `allocateExtraordinary`). */
function _buildExtraordinaryYear({ db, report, year, payslipList, payslips, planConfig, referenceDate, destination }) {
  const months = [...new Set(payslipList
    .filter(p => !REGULAR_PAYSLIP_TYPES.includes(p.tipo))
    .map(payslipCreditMonth).filter(m => m.startsWith(`${year}-`)))].sort();
  const rows = months.map(key => {
    const rep = key === report.month ? report : fetchMonthlySpendingReport(key, db, 0, {
      includeAccounts: false, includeTransactions: false, planConfig, referenceDate,
      budgetSnapshot: null, payslipDoc: payslips,
    });
    return {
      month: key,
      extraordinary: rep.income.payroll.extraordinary,
      fixedSpent: rep.fixos.spent,
      guiltFreeSpent: rep.guiltFree.spent,
      base: rep.income.pillarBase,
    };
  });
  const share = (value, path) => value ?? defaultFor(path);
  return allocateExtraordinary({
    months: rows,
    ceilings: {
      fixed: planConfig.fixedRatioMax ?? defaultFor('plano.fixedRatioMax'),
      guiltFree: planConfig.guiltFreeRatioMax ?? defaultFor('plano.guiltFreeRatioMax'),
    },
    split: {
      reserve: share(planConfig.extraordinarioReservaPct, 'plano.extraordinarioReservaPct'),
      investment: share(planConfig.extraordinarioInvestimentoPct, 'plano.extraordinarioInvestimentoPct'),
      guiltFree: share(planConfig.extraordinarioGastoLivrePct, 'plano.extraordinarioGastoLivrePct'),
    },
    destination,
  });
}

// P8: Classifica cada categoria orçada quanto a estouro de orçamento.
// `budgetMonth` é o retorno de `fetchBudgetMonth()` (getBudgetMonth do SDK).
// `now` é injetável para testes.
// `historyMap` é Map<categoryName, {avgMonthlyTotal, avgTxPerMonth, currentTxCount}> (ver
// fetchCategoryHistoryForPrediction). Sem histórico não há projeção — ver `kind` abaixo.
//
// Cada alerta sai com um `kind`, e é ele que decide o que pode ser AFIRMADO:
//
//   estourado  spent > budgeted. Fato consumado; o número é `realizedOverrun`.
//   emRitmo    ainda dentro do orçado, projeção estoura E o gasto está acima do
//              esperado para o dia. É a única classe que merece "no ritmo de
//              estourar" — e a única ainda evitável.
//   subOrcado  ainda dentro do orçado, projeção estoura, mas o gasto está ABAIXO
//              do esperado para o dia: quem estoura é o orçamento, curto demais
//              para a média histórica. Problema de orçamento, não de ritmo.
//
// A distinção nasceu de um resumo matinal que anunciou várias categorias "no
// ritmo de estourar": a maioria já tinha estourado (algumas sem transações
// restantes, isto é, com a "previsão" idêntica ao realizado) e outras usavam
// pouco do orçamento. Um só rótulo para três fatos diferentes.
//
// `overrun` é o número que importa para o kind — realizado quando estourado,
// projetado quando previsão. Consumidor imprime `overrun` e não escolhe.
const MIN_OVERRUN_CENTS = 5000;  // R$50 — piso absoluto
const MIN_OVERRUN_RATIO = 0.15;  // 15% do orçado — piso relativo

// Busca no DB: médias mensais históricas e contagem atual de transações por categoria.
// Retorna Map<categoryName, {avgMonthlyTotal, avgTxPerMonth, currentTxCount}>.
// Exige ao menos 2 meses de histórico; categorias com menos são omitidas (fallback linear).
function fetchCategoryHistoryForPrediction(monthsBack = config.limits.avgSpendingMonths, now = new Date()) {
  const histStart = dates.abDateInt(dates.monthsAgo(now, monthsBack));
  const histEnd   = dates.abDateInt(dates.startOfMonth(now));
  const currStart = histEnd;
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const currEnd   = dates.abDateInt(nextMonth);

  return withDb(db => {
    const histRows = db.prepare(`
      SELECT
        c.name,
        AVG(sub.monthly_total)    AS avg_monthly_total,
        AVG(sub.monthly_tx_count) AS avg_tx_per_month,
        COUNT(*)                  AS months_of_data
      FROM (
        SELECT
          t.category     AS cat_id,
          (t.date / 100) AS month,
          SUM(-t.amount) AS monthly_total,
          COUNT(*)       AS monthly_tx_count
        FROM transactions t
        JOIN categories c ON t.category = c.id
        JOIN category_groups g ON c.cat_group = g.id
        WHERE t.date >= ? AND t.date < ?
          AND ${SAFE_TXN}
          AND t.amount < 0
          AND g.is_income = 0
        GROUP BY t.category, (t.date / 100)
      ) sub
      JOIN categories c ON sub.cat_id = c.id
      GROUP BY sub.cat_id
      HAVING months_of_data >= 2
    `).all(histStart, histEnd);

    const currRows = db.prepare(`
      SELECT c.name, COUNT(*) AS tx_count
      FROM transactions t
      JOIN categories c ON t.category = c.id
      JOIN category_groups g ON c.cat_group = g.id
      WHERE t.date >= ? AND t.date < ?
        AND ${SAFE_TXN}
        AND t.amount < 0
        AND g.is_income = 0
      GROUP BY t.category
    `).all(currStart, currEnd);

    const txCountByName = new Map(currRows.map(r => [r.name, r.tx_count]));
    const map = new Map();
    for (const r of histRows) {
      map.set(r.name, {
        avgMonthlyTotal: r.avg_monthly_total,
        avgTxPerMonth:   r.avg_tx_per_month,
        currentTxCount:  txCountByName.get(r.name) ?? 0,
      });
    }
    return map;
  });
}

/** @returns {Array<any>} */
function computePredictiveAlerts(budgetMonth, now = new Date(), historyMap = null) {
  if (budgetMonth?.mode === 'envelope') {
    return computeEnvelopePredictiveAlerts(budgetMonth, now, historyMap);
  }
  const dayOfMonth  = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

  if (dayOfMonth < 5) return [];

  const results = [];
  for (const group of budgetMonth.categoryGroups || []) {
    if (group.is_income || group.hidden || isTransferGroup(group.name)) continue;
    for (const cat of group.categories || []) {
      if (cat.hidden || cat.budgeted <= 0) continue;
      const spent = -cat.spent; // convert to positive
      if (spent <= 0) continue;

      // Sem histórico não se projeta: um fato dispensa modelo, uma previsão não.
      // O ramo linear que morava aqui — (spent/dayOfMonth) × daysInMonth — caía
      // exatamente nas categorias sem histórico regular, que são as episódicas,
      // onde extrapolar é pior. No dia 10 ele multiplicava por 3,1: Viagem a
      // uma categoria com R$100,00 de estouro real saía com +R$900,00.
      let projectedMonthEnd = spent;
      let remainingTxCount  = null;
      let expectedByNow     = null;
      const hist = historyMap?.get(cat.name);
      if (hist && hist.avgTxPerMonth > 0) {
        remainingTxCount  = Math.max(0, Math.round(hist.avgTxPerMonth) - hist.currentTxCount);
        const avgPerTx    = hist.avgMonthlyTotal / hist.avgTxPerMonth;
        projectedMonthEnd = Math.round(spent + remainingTxCount * avgPerTx);
        expectedByNow     = hist.avgMonthlyTotal * (dayOfMonth / daysInMonth);
      }

      const realizedOverrun  = spent - cat.budgeted;
      const projectedOverrun = projectedMonthEnd - cat.budgeted;

      let kind, overrun;
      if (realizedOverrun > 0) {
        kind = 'estourado';
        overrun = realizedOverrun;
      } else if (projectedOverrun <= 0) {
        continue;
      } else {
        // Só se chega aqui com projeção: sem ela projectedMonthEnd === spent, e
        // então projectedOverrun === realizedOverrun ≤ 0 já teria saído acima.
        // Logo expectedByNow nunca é null neste ramo.
        kind = spent > expectedByNow ? 'emRitmo' : 'subOrcado';
        overrun = projectedOverrun;
      }

      // Dois pisos. O absoluto sozinho deixava um estouro pequeno em proporção
      // no mesmo balde que um de várias vezes o orçado.
      if (overrun < MIN_OVERRUN_CENTS) continue;
      if (overrun < cat.budgeted * MIN_OVERRUN_RATIO) continue;

      results.push({
        category:         cat.name,
        groupName:        group.name,
        kind,
        overrun,
        spent,
        budgeted:         cat.budgeted,
        projectedMonthEnd,
        projectedOverrun,
        realizedOverrun,
        pctUsed:          spent / cat.budgeted,
        remainingTxCount,
      });
    }
  }
  return results.sort((a, b) => b.overrun - a.overrun);
}

/**
 * Predictive alerts for the canonical Envelope snapshot. A monthly allocation
 * is context only; the denominator is the funded capacity, and a negative
 * Actual balance is the realized alert. Forecasting a future negative balance
 * never changes the stored snapshot or pretends that funding is spending.
 * @param {any} snapshot
 * @param {Date} now
 * @param {Map<string, any>|null} historyMap
 */
function computeEnvelopePredictiveAlerts(snapshot, now = new Date(), historyMap = null) {
  if (!snapshot?.available || now.getDate() < 5) return [];
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const results = [];
  for (const group of snapshot.groups || []) {
    if (group.isIncome || group.hidden || isTransferGroup(group.name)) continue;
    for (const cat of group.categories || []) {
      if (cat.hidden) continue;
      const spent = Math.max(0, cat.spent ?? 0);
      const capacity = Number.isFinite(cat.capacity) ? cat.capacity : 0;
      const balance = Number.isFinite(cat.balance) ? cat.balance : capacity - spent;
      const realizedOverrun = Math.max(0, -balance);
      let projectedMonthEnd = spent;
      let remainingTxCount = null;
      let expectedByNow = null;
      const hist = historyMap?.get(cat.name);
      if (hist && hist.avgTxPerMonth > 0) {
        remainingTxCount = Math.max(0, Math.round(hist.avgTxPerMonth) - hist.currentTxCount);
        projectedMonthEnd = Math.round(spent + remainingTxCount * (hist.avgMonthlyTotal / hist.avgTxPerMonth));
        expectedByNow = hist.avgMonthlyTotal * (now.getDate() / daysInMonth);
      }
      const projectedEndBalance = capacity - projectedMonthEnd;
      const projectedOverrun = Math.max(0, -projectedEndBalance);
      let kind;
      let overrun;
      if (realizedOverrun > 0) {
        kind = 'overspent';
        overrun = realizedOverrun;
      } else if (projectedOverrun > 0 && expectedByNow != null) {
        kind = spent > expectedByNow ? 'emRitmo' : 'subFinanciado';
        overrun = projectedOverrun;
      } else {
        continue;
      }
      if (overrun < MIN_OVERRUN_CENTS) continue;
      if (capacity > 0 && overrun < capacity * MIN_OVERRUN_RATIO) continue;
      results.push({
        category: cat.name,
        groupName: group.name,
        kind,
        overrun,
        spent,
        allocated: cat.allocated ?? null,
        carriedIn: cat.carriedIn ?? null,
        capacity,
        available: balance,
        budgeted: cat.allocated ?? null,
        projectedMonthEnd,
        projectedOverrun,
        realizedOverrun,
        projectedEndBalance,
        pctUsed: capacity > 0 ? spent / capacity : null,
        remainingTxCount,
      });
    }
  }
  return results.sort((a, b) => b.overrun - a.overrun);
}

// Por que a página Transações NÃO deixa trocar a categoria, o favorecido nem a
// descrição (nota) de uma linha — uma regra só, lida pela lista (`editable`) e
// pela revalidação da escrita (`fetchEditLock`). Fora do orçamento o Actual não
// usa categoria; numa transferência a categoria é o vínculo e o favorecido é a
// conta de destino; e num split o `updateTransaction` parcial RECONSTRÓI o
// filho (`makeChild`) e zera valor, categoria e notas. A descrição segue a
// categoria por decisão do usuário.
const EDIT_LOCK_SQL = `CASE
    WHEN a.closed = 1 THEN 'closed'
    WHEN a.offbudget = 1 THEN 'offbudget'
    WHEN t.is_parent = 1 OR t.is_child = 1 THEN 'split'
    WHEN t.transfer_id IS NOT NULL THEN 'transfer'
    ELSE NULL END`;

const EDIT_LOCK_REASONS = {
  missing:   'transação não encontrada',
  closed:    'conta encerrada: altere no Actual',
  offbudget: 'conta fora do orçamento: altere no Actual',
  split:     'transação dividida: altere no Actual',
  transfer:  'transferência: altere no Actual',
};

/**
 * Motivo pelo qual a categoria, o favorecido e a descrição da transação não
 * podem ser alterados pela página Transações, ou `null` quando podem.
 * @param {string} id
 * @returns {string|null}
 */
function fetchEditLock(id) {
  const code = fetchEditLockCode(id);
  return code ? EDIT_LOCK_REASONS[code] : null;
}

/** Mesma regra de `fetchEditLockCode`, em lote: uma conexão e uma consulta para N ids.
 * @param {string[]} ids @returns {Map<string, string|null>} */
function fetchEditLockCodes(ids) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const placeholders = unique.map(() => '?').join(', ');
  const rows = withDb(db => db.prepare(`
    SELECT t.id, ${EDIT_LOCK_SQL} AS editLock
    FROM v_transactions t
    JOIN accounts a ON a.id = t.account
    WHERE t.id IN (${placeholders}) AND t.tombstone = 0 AND a.tombstone = 0
  `).all(...unique));
  const found = new Map(rows.map(row => [row.id, row.editLock || null]));
  return new Map(unique.map(id => [id, found.has(id) ? found.get(id) : 'missing']));
}

/** Neutral refusal code from the same rule used by the transaction list.
 * @param {string} id @returns {string|null} */
function fetchEditLockCode(id) {
  return fetchEditLockCodes([id]).get(id) ?? null;
}

/**
 * Notas vigentes no banco local, lidas no momento da escrita. A rota de tags
 * nunca confia no texto que o cliente mandou: entre a lista e o Aplicar a nota
 * pode ter mudado (outro aparelho, bank sync). Uma conexão só para N ids.
 * @param {string[]} ids @returns {Map<string, string>}
 */
function readTransactionNotes(ids) {
  const unique = [...new Set(ids)].filter(id => typeof id === 'string' && id);
  if (!unique.length) return new Map();
  const placeholders = unique.map(() => '?').join(', ');
  const rows = withDb(db => db.prepare(`
    SELECT id, notes FROM transactions
    WHERE id IN (${placeholders}) AND tombstone = 0
  `).all(...unique));
  const found = new Map(rows.map(row => [row.id, row.notes || '']));
  return new Map(unique.map(id => [id, found.get(id) || '']));
}

/**
 * Linhas vivas com nota, de todo o histórico, para reescrever tags no cadastro.
 * O `editLock` é o mesmo da lista: linha que sumiu não entra na escrita. O split
 * vem nas colunas próprias porque o `editLock` testa a conta antes e poderia
 * esconder um split histórico numa conta encerrada ou fora do orçamento.
 * @returns {{id:string, notes:string, editLock:string|null,
 *   is_parent:number, is_child:number, parent_id:string|null}[]}
 */
function fetchNoteRows() {
  return withDb(db => db.prepare(`
    SELECT t.id, t.notes, ${EDIT_LOCK_SQL} AS editLock,
           t.is_parent, t.is_child, t.parent_id
    FROM v_transactions t
    JOIN accounts a ON a.id = t.account
    WHERE t.tombstone = 0 AND a.tombstone = 0 AND t.notes LIKE '%#%'
  `).all());
}

/**
 * Linha vigente de um lançamento com a mesma forma de `fetchNoteRows`, para a
 * revalidação logo antes da escrita das tags. `null` quando a linha sumiu.
 * @param {string} id
 * @returns {{id:string, notes:string, editLock:string|null,
 *   is_parent:number, is_child:number, parent_id:string|null}|null}
 */
function fetchNoteRow(id) {
  if (typeof id !== 'string' || !id) return null;
  const row = withDb(db => db.prepare(`
    SELECT t.id, t.notes, ${EDIT_LOCK_SQL} AS editLock,
           t.is_parent, t.is_child, t.parent_id
    FROM v_transactions t
    JOIN accounts a ON a.id = t.account
    WHERE t.id = ? AND t.tombstone = 0 AND a.tombstone = 0
  `).get(id));
  return row || null;
}

// Retorna as transações de um mês (ordenadas por data decrescente).
// monthStr: "YYYY-MM"; com `options.recent`, recorta antes de enriquecer:
// todas as do dia `today` e o complemento mais recente até `minimum` linhas.
// @param {string} monthStr — mês em formato 'YYYY-MM'
// @param {{recent?: boolean, today?: string, minimum?: number}} [options]
// @returns {Array<{id:string, date:string, amount:number, description:string, categoryId:?string, categoryName:?string, editable:boolean, accountName:string, transferAccount:?string, transferId:?string}>}
function fetchMonthTransactions(monthStr, options = {}) {
  const [year, month] = monthStr.split('-').map(Number);
  if (options.recent === true) {
    return withDb(db => _buildRecentMonthTransactions(db, year, month, monthStr,
      options.today, options.minimum ?? 5));
  }
  return withDb(db => _buildMonthTransactions(db, year, month));
}

/**
 * Agendamento vivo que cada lançamento quitou, só para a tela: o filho de split sem vínculo
 * próprio herda o do pai. `scheduleId` segue sendo o vínculo da própria linha, que o Pergunte
 * usa para classificar a origem. Orçamento sem a coluna ou sem a tabela: os dois nulos.
 * @param {any} db @param {Set<string>} viewCols */
function _scheduleLinkSql(db, viewCols) {
  const scheduleCols = new Set(db.prepare('PRAGMA table_info(schedules)').all().map(c => c.name));
  if (!viewCols.has('schedule') || !scheduleCols.size) {
    return { columns: 'NULL AS linkedScheduleId, NULL AS scheduleName', joins: '' };
  }
  const name = scheduleCols.has('name') ? 's.name' : 'NULL';
  return {
    columns: `s.id AS linkedScheduleId, ${name} AS scheduleName`,
    joins: `LEFT JOIN transactions sp ON sp.id = t.parent_id AND t.is_child = 1 AND sp.tombstone = 0
    LEFT JOIN schedules s ON s.id = COALESCE(NULLIF(t.schedule, ''), NULLIF(sp.schedule, ''))
      AND s.tombstone = 0`,
  };
}

/** SQL base da leitura de transações do mês (mesmos filtros e joins da página). */
function _monthTxnSelect(db) {
  // Colunas de origem/conciliação podem faltar em orçamentos antigos: degrada para NULL.
  const viewCols = new Set(db.prepare('PRAGMA table_info(v_transactions)').all().map(c => c.name));
  const opt = (col, alias) => (viewCols.has(col) ? `t.${col}` : 'NULL') + ` AS ${alias}`;
  const schedule = _scheduleLinkSql(db, viewCols);
  return `
    SELECT t.id, t.date, t.amount, t.notes, t.sort_order, t.transfer_id AS transferId,
           p.name AS payee, t.payee AS payeeId, t.imported_payee AS imported,
           ${opt('starting_balance_flag', 'startingBalance')},
           ${opt('imported_id', 'importedId')}, ${opt('schedule', 'scheduleId')}, ${opt('cleared', 'cleared')}, ${opt('reconciled', 'reconciled')},
           a.name AS accountName, a.id AS accountId, a.offbudget AS offBudget, a.closed AS accountClosed,
           c.id AS categoryId, c.name AS categoryName,
           ${EDIT_LOCK_SQL} AS editLock,
           g.id AS groupId, g.name AS groupName, g.is_income AS isIncome,
           a2.name AS transferAccount, a2.id AS transferAccountId, a2.offbudget AS transferOffBudget, a2.closed AS transferClosed,
           ${schedule.columns}
    FROM v_transactions t
    JOIN accounts a ON a.id = t.account
    LEFT JOIN payees p ON p.id = t.payee
    LEFT JOIN category_mapping cm ON cm.id = t.category
    LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, t.category) AND c.tombstone = 0
    LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0
    LEFT JOIN transactions t2 ON t2.id = t.transfer_id
    LEFT JOIN accounts a2 ON a2.id = t2.acct
    ${schedule.joins}
    WHERE t.tombstone = 0 AND t.is_parent = 0 AND a.tombstone = 0`;
}

function _shapeMonthRows(db, rows) {
  const aporteCatIds = aporteCategoryIds(db);
  return rows.map(row => _shapeMonthTransaction(row, aporteCatIds));
}

/** Converte a linha SQL na forma pública, com os mesmos campos da listagem. */
function _shapeMonthTransaction(r, aporteCatIds) {
  return {
    id: r.id,
    sortOrder: r.sort_order ?? 0,
    date: dates.isoDate(dates.parseAbDate(r.date)),
    amount: r.amount,
    description: r.notes || r.payee || r.imported || '',
    notes: r.notes || '',
    // Hashtags nativas: a lista mostra a descrição sem elas e os chips com
    // nome/cor; a edição digita o texto limpo e o servidor reacrescenta as tags.
    descriptionText: stripTags(r.notes) || r.payee || r.imported || '',
    tags: uniqueTags(r.notes),
    payeeName: r.payee || '',
    payeeId: r.payeeId || null,
    importedId: r.importedId || null,
    scheduleId: r.scheduleId || null,
    linkedScheduleId: r.linkedScheduleId || null,
    scheduleName: r.scheduleName || null,
    cleared: !!r.cleared,
    reconciled: !!r.reconciled,
    accountId: r.accountId,
    importedDescription: r.imported || '',
    categoryId: r.categoryId || null,
    categoryName: r.categoryName || null,
    groupId: r.groupId || null,
    groupName: r.groupName || null,
    editable: r.editLock === null,
    accountName: r.accountName,
    currency: isUSDAccount(r.accountName) ? 'USD' : 'BRL',
    offBudget: !!r.offBudget,
    accountClosed: !!r.accountClosed,
    transferAccount: r.transferAccount || null,
    transferAccountId: r.transferAccountId || null,
    transferId: r.transferId || null,
    // Receita, despesa, transferência (cruza o perímetro), interna ou fora — a
    // mesma regra da fonte única (`actual/fluxo.js`). A página soma entradas e
    // saídas por aqui, sem decidir sozinha o que é transferência (DV3/DV4).
    flowKind: classifyTransaction({
      offBudget: !!r.offBudget,
      accountClosed: !!r.accountClosed,
      accountName: r.accountName,
      counterparty: r.transferAccount
        ? { id: r.transferAccountId, offBudget: !!r.transferOffBudget,
            closed: !!r.transferClosed, name: r.transferAccount }
        : null,
      groupName: r.groupName || null,
      isIncome: r.isIncome ?? null,
      categoryId: r.categoryId || null,
      startingBalance: Boolean(r.startingBalance),
      aporteCatIds,
    }),
  };
}

function _buildMonthTransactions(db, year, month) {
  const installmentsStamp = installmentStamp(db);
  const startDate = dates.abDateInt(new Date(year, month - 1, 1));
  const endDate   = dates.abDateInt(new Date(year, month, 1));
  const rows = db.prepare(_monthTxnSelect(db) + `
      AND t.date >= ? AND t.date < ?
    ORDER BY t.date DESC, t.sort_order DESC, t.id DESC
  `).all(startDate, endDate);
  return withInstallments(db, _shapeMonthRows(db, rows), installmentsStamp);
}

/** Recorte do card "Últimas transações": o SQL só lê as de hoje e o
 * complemento até `minimum` antes de enriquecer com parcelas. A ordem é a
 * mesma da listagem completa (data DESC, sort_order DESC, id DESC).
 * @param {any} db @param {number} year @param {number} month @param {string} monthStr
 * @param {string|undefined} today @param {number} minimum */
function _buildRecentMonthTransactions(db, year, month, monthStr, today, minimum) {
  const installmentsStamp = installmentStamp(db);
  const startDate = dates.abDateInt(new Date(year, month - 1, 1));
  const lastDay = new Date(year, month, 0).getDate();
  const floor = `${monthStr}-${String(lastDay).padStart(2, '0')}`;
  const todayIso = typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today)
    && today >= `${monthStr}-01` && today <= floor ? today : floor;
  const todayInt = dates.abDateInt(dates.parseIso(todayIso));
  const sql = _monthTxnSelect(db);
  const order = ' ORDER BY t.date DESC, t.sort_order DESC, t.id DESC';
  const todayRows = db.prepare(sql + ' AND t.date = ?' + order).all(todayInt);
  const remaining = Math.max(0, minimum - todayRows.length);
  const olderRows = remaining && todayInt > startDate
    ? db.prepare(sql + ' AND t.date >= ? AND t.date < ?' + order + ' LIMIT ?')
      .all(startDate, todayInt, remaining)
    : [];
  const rows = todayRows.concat(olderRows);
  return withInstallments(db, _shapeMonthRows(db, rows), installmentsStamp);
}

module.exports = {
  countOccurrences,
  fetchDebtTimeline,
  detectCashFlowPivots,
  computeIncomeTarget,
  flattenTransactions,
  fetchTodayTransactions,
  fetchUncategorizedTransactions,
  fetchPayeeReviewContext,
  fetchCurrentMonthUncategorized,
  fetchCategoryCatalog,
  fetchPayeeCatalog,
  extractUncategorized,
  buildDaySummary,
  checkStaleAccounts,
  fetchCategorizationHistory,
  fetchAvgMonthlySpending,
  computeFixedRatio,
  computeGoalProgress,
  computeSavingsGoalProgress,
  computeReserveHealth,
  reserveHealthFrom,
  detectAchievements,
  buildNetWorthSnapshot,
  computeOneMonthAhead,
  fetchAccountsReport,
  fetchAccountStatementPage,
  isOpenOnBudgetAccount,
  fetchCardCyclePurchases, fetchClosedBillTotals,
  fetchMonthlySpendingReport,
  fetchMonthTransactions,
  fetchEditLock,
  fetchEditLockCode,
  fetchEditLockCodes,
  readTransactionNotes,
  fetchNoteRows,
  fetchNoteRow,
  _loanCorrectionCharges,
  computeEffectiveIncome,
  buildAllocationSummary,
  netContributions,
  computeSavingsRate,
  computeSavingsRateTarget,
  computeSavingsRateWithPayroll,
  _payrollSavingsFromReport,
  _bucketizeRow,
  _bucketSets,
  _computeAllocSplit,
  _buildAccountsReport,
  _mergeAccountTransactions,
  fetchAllocSplit,
  fetchCategoryHistoryForPrediction,
  computePredictiveAlerts,
  computeEnvelopePredictiveAlerts,
};
