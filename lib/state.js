'use strict';
// @ts-check
// Estado persistente, fingerprinting e relatórios.
// Extraído de lib/utils.js (refactor: code-quality-test-coverage).

const fs     = require('fs');
const path   = require('path');
const config = require('../config/config.js');
const dates  = require('./dates.js');
const { WARN_MARGIN_PP } = require('../actual/plano.js');
const { ALERT_TYPE_KEYS, overdraftAlertAccounts, billOverdraftEpisodeKey } = require('./alert-types.js');
const { createDocumentStore } = require('./document-store.js');

const CACHE_DIR = config.CACHE_DIR;
fs.mkdirSync(CACHE_DIR, { recursive: true });

/** JSON legado, só para a importação única. */
const RUN_STATE_FILE = path.join(CACHE_DIR, 'state.json');

/** Sem `state.json` legível vale o espelho `.bak` que versões antigas gravavam. */
function _legacyMirror() {
  try { return JSON.parse(fs.readFileSync(`${RUN_STATE_FILE}.bak`, 'utf8')); }
  catch { return {}; }
}

const LEGACY_PLUGGY_BROWSER_KEYS = Object.freeze([
  'pluggyRefresh', 'pluggyCriticalRetry', 'pluggyLastFailed',
  'pluggyNextRetry', 'pluggyFailureCount', 'pluggyLastError', 'pluggyLastErrorAt',
]);

/**
 * Migração do estado anterior à remoção da coleta forçada via navegador:
 * apaga pedidos, backoff e falhas do runner, e tira a origem `sync` da queda
 * persistida (mantém falhas reais de importação/Open Finance). O catálogo
 * válido de itens e `lastPluggySync` (legado, só de coleta) ficam como estão.
 * Idempotente: o código novo grava falhas em `pluggyImportError*`, nunca nas
 * chaves removidas aqui, então reler não apaga nada novo.
 * @param {Record<string, any>} doc
 */
function migrateLegacyPluggyState(doc) {
  for (const key of LEGACY_PLUGGY_BROWSER_KEYS) delete doc[key];
  const outage = doc.pluggyOutage;
  if (outage && typeof outage === 'object' && outage.failures && typeof outage.failures === 'object') {
    delete outage.failures.sync;
    const remaining = ['accounts', 'openFinance']
      .some(source => Array.isArray(outage.failures[source]) && outage.failures[source].length > 0);
    if (!remaining) doc.pluggyOutage = null;
  }
  return doc;
}

/** Remove a sessão do portal Meu Pluggy (cookies do runner extinto). Idempotente.
 * Não é migração de esquema: uma versão de esquema nova impediria o rollback só
 * de código, porque a versão anterior recusa abrir um banco mais novo. */
function purgeLegacyPluggySession() {
  require('./db.js').getDb().prepare("DELETE FROM documentos WHERE nome = 'pluggy-state'").run();
}

/** Spec do documento, sem o caminho do legado: o backup a reusa para importar
 * num banco copiado sem depender do cache do processo. */
const STATE_DOCUMENT = {
  nome: 'state', versao: 1, padrao: _legacyMirror,
  migrar: doc => {
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new TypeError('state inválido');
    migrateLegacyPluggyState(doc);
    return doc;
  },
};

const documents = createDocumentStore({ ...STATE_DOCUMENT, arquivoLegado: RUN_STATE_FILE });

/** @returns {Record<string, any>} */
function loadState() { return documents.ler(); }

/** Mescla as chaves de topo sob a trava de escrita: o daemon e o `sync.js` filho
 * gravam sem apagar um ao outro.
 * @param {Record<string, any>} updates */
function saveState(updates) {
  documents.atualizar(state => ({ ...state, ...updates }));
}

// ─── OPEN FINANCE EXTRACT ────────────────────────────────────────────────────

/** Os `n` meses FECHADOS anteriores a `now`, do mais antigo para o mais novo. */
function _closedMonthsBack(n, now) {
  const curYear  = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  const months = [];
  for (let i = 1; i <= n; i++) {
    let m = curMonth - i;
    let y = curYear;
    while (m <= 0) { m += 12; y--; }
    months.unshift({ key: `${y}-${String(m).padStart(2, '0')}`, lastDayMs: new Date(y, m, 0).getTime() });
  }
  return months;
}

/**
 * Retorna array de YYYY-MM (ordem cronológica) de meses completos dentro dos
 * últimos 90 dias.
 *
 * Esta é a janela do TICK, e ela é curta de propósito: o extrator roda 4×/dia e
 * não tem por que reconferir um ano de arquivo em cada janela. Histórico fundo é
 * trabalho de `openFinanceBackfillMonths`, que só roda quando alguém pede.
 *
 * @param {object} _state
 * @param {Date} [now]
 * @returns {string[]}
 */
function openFinanceMonthsToExtract(_state, now = new Date()) {
  const cutoffMs = now.getTime() - 90 * 24 * 60 * 60 * 1000;
  const months = [];
  // Do mais recente para trás: o primeiro mês que cai fora da janela encerra —
  // os anteriores são todos mais velhos ainda.
  for (const mes of _closedMonthsBack(4, now).slice().reverse()) {
    if (mes.lastDayMs < cutoffMs) break;
    months.unshift(mes.key);
  }
  return months;
}

/**
 * Os `monthsBack` meses fechados anteriores a `now`, sem o corte de 90 dias.
 *
 * A janela de 90 dias do tick nunca foi um limite da Pluggy — ela guarda bem
 * mais (as transações vão bem antes do começo do arquivo). O corte é nosso, e este é o caminho que
 * abre mão dele para preencher o passado.
 *
 * **`monthsBack` é um TETO de varredura, não uma afirmação sobre o histórico.**
 * Cravar a profundidade real erraria nas duas direções — há conta com poucos meses de
 * dados e conta com mais de um ano. Quem descobre o piso é o
 * dado: mês sem movimento nenhum custa uma requisição e não vira pasta.
 *
 * @param {number} [monthsBack]
 * @param {Date} [now]
 * @returns {string[]}
 */
function openFinanceBackfillMonths(monthsBack = 24, now = new Date()) {
  const n = Math.max(0, Math.floor(monthsBack));
  return _closedMonthsBack(n, now).map(mes => mes.key);
}

// ─── FINGERPRINTING ──────────────────────────────────────────────────────────

function buildSyncFingerprint(onBudgetBalances, offBudgetBalances, daySummary, scheduleInfo, abFailed, negativeAccounts, monthlyExtras = null, overdueSchedules = [], pluggyFailed = [], budgetState = null) {
  const balances = {};
  for (const a of [...Object.values(onBudgetBalances), ...Object.values(offBudgetBalances)]) {
    if (a.balance !== null) balances[a.name] = a.balance;
  }
  const b4 = monthlyExtras?.big4;
  const monthlySig = monthlyExtras ? {
    big4Ok:          [b4?.fixed?.ok, b4?.investment?.ok, b4?.savings?.ok, b4?.guiltFree?.ok],
    reserveComplete: monthlyExtras.reserveHealth?.complete ?? null,
    fixedRatioTier:  monthlyExtras.fixedRatio ? Math.floor(monthlyExtras.fixedRatio.ratio * 10) : null,
  } : null;
  const snapshot = budgetState?.snapshot;
  const dailyBudget = budgetState?.dailyBudget;
  const budgetSig = budgetState ? {
    mode: budgetState.mode ?? snapshot?.mode ?? null,
    snapshotAvailable: snapshot?.available ?? null,
    snapshotReason: snapshot?.unavailableReason ?? null,
    toBudget: snapshot?.totals?.toBudget ?? null,
    allocated: snapshot?.totals?.allocated ?? null,
    overspent: snapshot?.groups
      ?.flatMap(group => group.categories || [])
      .reduce((sum, category) => sum + (category.overspentAmount || 0), 0) ?? null,
    dailyBudget: dailyBudget ? {
      available: dailyBudget.available ?? null,
      reason: dailyBudget.reason ?? null,
      perDay: typeof dailyBudget.perDay === 'number' ? dailyBudget.perDay : null,
      daysRemaining: dailyBudget.daysRemaining ?? null,
    } : null,
  } : null;
  return {
    balances,
    txnCount:         daySummary?.txnCount ?? 0,
    pendingSchedules: (scheduleInfo?.schedules.filter(s => !s.paid).map(s => s.name) ?? []).sort(),
    negativeAccounts: negativeAccounts.map(a => a.name).sort(),
    abFailed:         abFailed.map(f => f.name).sort(),
    overdueIds:       overdueSchedules.map(s => s.occurrenceId ?? s.id ?? s.name).sort(),
    monthlySig,
    pluggyFailed:     pluggyFailed.map(f => f.name).sort(),
    budgetSig,
  };
}

function _canonical(obj) {
  if (Array.isArray(obj)) return obj.map(_canonical);
  if (obj && typeof obj === 'object')
    return Object.keys(obj).sort().reduce((r, k) => { r[k] = _canonical(obj[k]); return r; }, {});
  return obj;
}

function fingerprintChanged(prev, curr) {
  return JSON.stringify(_canonical(prev)) !== JSON.stringify(_canonical(curr));
}

function fingerprintDiff(prev, curr) {
  if (!prev || !curr) return null;
  const changed = [];
  for (const key of Object.keys(curr)) {
    const a = JSON.stringify(_canonical(prev[key]));
    const b = JSON.stringify(_canonical(curr[key]));
    if (a !== b) {
      if (key === 'balances') {
        const pa = prev[key] || {}, ca = curr[key] || {};
        const names = new Set([...Object.keys(pa), ...Object.keys(ca)]);
        const diffs = [];
        for (const n of names) {
          if (pa[n] !== ca[n]) diffs.push(`${n}: ${pa[n] ?? 'n/a'} → ${ca[n] ?? 'n/a'}`);
        }
        changed.push(`balances(${diffs.join(', ')})`);
      } else {
        changed.push(`${key}: ${a} → ${b}`);
      }
    }
  }
  return changed.length ? changed.join(' | ') : null;
}

// ─── RELATÓRIO MENSAL ────────────────────────────────────────────────────────
// Dependências leves de formatação/output são importadas de lib/utils.js.
// Importação circular resolvida: utils.js define exports antes de require('./state.js').

const { formatAmount, isUSDAccount, historicalTotalNetWorth, out, log } = require('./utils.js');
const { usdToBRL } = require('./format-shared.js');
const { pillarLabel } = require('./format-shared.js');

function _emitNetWorth(total, prevNW, prevMonthStr) {
  if (prevNW === null) {
    log(`\n💎 Patrimônio: ${formatAmount(total)} (sem histórico do mês anterior)`);
    return null;
  }
  const delta    = total - prevNW;
  const pct      = prevNW !== 0 ? Math.round(delta / Math.abs(prevNW) * 100) : 0;
  const deltaStr = (delta >= 0 ? '+' : '') + formatAmount(delta);
  const pctStr   = (pct   >= 0 ? '+' : '') + pct + '%';
  log(`\n💎 Patrimônio: ${formatAmount(total)} (${deltaStr}, ${pctStr} vs ${prevMonthStr})`);
  out(`NET_WORTH:${formatAmount(total)}:delta ${deltaStr} (${pctStr})`);
  return { current: total, prev: prevNW, delta, pct, prevMonth: prevMonthStr };
}

function _emitReserveHealth(reserveHealth) {
  if (!reserveHealth) return;
  const { currentMonths: cm, targetMonths: tm, complete, gapAmount, gapMonths, currentBalance, targetAmount } = reserveHealth;
  // Saldo que cobre o alvo sem liquidez confirmada continua `incompleta` na
  // linha de status: é o que a regra de não escalar Investimentos lê.
  const status = complete
    ? '✅ pronta'
    : reserveHealth.coveredByBalance
      ? `🟡 saldo cobre o alvo — liquidez por confirmar (${reserveHealth.liquidity?.reason ?? 'sem leitura'})`
      : `⏳ em construção — falta ${formatAmount(gapAmount)} (${gapMonths.toFixed(1)} meses)`;
  log(`🏦 Reserva de emergência: ${cm.toFixed(1)}m / ${tm}m (${formatAmount(currentBalance)} / ${formatAmount(targetAmount)}) ${status}`);
  out(`RESERVE:${cm.toFixed(1)}m/${tm}m:${formatAmount(currentBalance)}/${formatAmount(targetAmount)}:${complete ? 'ok' : 'incompleta'}`);
}

function _emitBig4(big4) {
  if (!big4) return;
  log(`\n🎯 Plano Consciente — ${big4.prevMonth}:`);
  const items = [
    ['FIXED',      pillarLabel('fixed'),       big4.fixed],
    ['INVESTMENT', pillarLabel('investment'), big4.investment],
    ['SAVINGS',    pillarLabel('savings'),     big4.savings],
    ['GUILT_FREE', pillarLabel('guiltFree'),   big4.guiltFree],
  ].filter(([, , item]) => item != null);
  for (const [tag, label, res] of items) {
    const icon = res.ok ? '✅' : '❌';
    log(`  ${icon} ${label}: ${res.detail}`);
    out(`BIG4_${tag}:${res.ok ? 'OK' : 'FAIL'}:${(res.pct ?? 0)}%/${(res.target ?? '?')}% (${formatAmount(res.amount ?? 0)})`);
  }
}

function _emitFixedRatio(fixedRatio) {
  if (!fixedRatio) return;
  const pct    = Math.round(fixedRatio.ratio * 100);
  const target = fixedRatio.targetPct ?? Math.round(config.actualBudget.fixedRatioMax * 100);
  const status = pct > target + WARN_MARGIN_PP ? '🚨 crítico'
    : pct > target ? '⚠️ atenção' : '✅ saudável';
  log(`📐 Razão fixos/receita: ${pct}% (${formatAmount(fixedRatio.fixedMonthly)}/mês em fixos, ${formatAmount(fixedRatio.incomeMonthly)}/mês de receita) — alvo ≤${target}% ${status}`);
  out(`FIXED_RATIO:${pct}%:${status}`);
}

function _emitGoalProgress(goalProgress) {
  if (!goalProgress) return;
  const filled = Math.round(goalProgress.pct / 5);
  const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
  log(`🎯 Meta ${goalProgress.name}: ${formatAmount(goalProgress.current)} / ${formatAmount(goalProgress.target)} (${goalProgress.pct}%) [${bar}]`);
  out(`GOAL:${goalProgress.pct}%:${formatAmount(goalProgress.current)}/${formatAmount(goalProgress.target)}`);
}

function _emitSavingsGoalProgress(savingsGoalProgress) {
  if (!savingsGoalProgress) return;
  const filled = Math.round(savingsGoalProgress.pct / 5);
  const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
  log(`🐷 Meta ${savingsGoalProgress.name}: ${formatAmount(savingsGoalProgress.current)} / ${formatAmount(savingsGoalProgress.target)} (${savingsGoalProgress.pct}%) [${bar}]`);
  out(`GOAL_SAVINGS:${savingsGoalProgress.pct}%:${formatAmount(savingsGoalProgress.current)}/${formatAmount(savingsGoalProgress.target)}`);
}

function _emitSubscriptions(subscriptions) {
  if (!subscriptions || subscriptions.length === 0) return;
  const total = subscriptions.reduce((sum, s) => sum + Math.abs(s.avgAmount), 0);
  log(`\n🔁 ${subscriptions.length} pagamento(s) recorrente(s) — total ${formatAmount(total)}/mês:`);
  for (const s of subscriptions) log(`  • ${s.payee}: ${formatAmount(Math.abs(s.avgAmount))}`);
  out(`SUBSCRIPTIONS:${subscriptions.length}:${formatAmount(total)}/mês`);
}

function _emitAchievements(achievements) {
  if (!achievements || achievements.length === 0) return;
  const labels = achievements.map(a => a.label);
  log(`\n🎉 Conquistas: ${labels.join(', ')}`);
  out(`ACHIEVEMENTS:${labels.join(', ')}`);
}

// isFirstCalendarDayOfMonth está em dates.js (função pura, sem deps de estado).
// Mantê-la fora de gates.js evita dependência circular state ↔ gates.
const { isFirstCalendarDayOfMonth } = dates;

function buildMonthlyReport(onBudgetBalances, offBudgetBalances, extras = null, _now = new Date(), { ptax = null } = {}) {
  // Guarda o mapa de saldos por conta (só BRL — exclusão estrutural, moedas diferentes
  // não somam), não um total já reduzido — histórico passado permanece recalculável
  // mesmo que a regra de leitura mude no futuro.
  const balances = Object.fromEntries(
    Object.values({ ...onBudgetBalances, ...offBudgetBalances })
      .filter(a => a.balance !== null && !isUSDAccount(a.name))
      .map(a => [a.name, a.balance]),
  );
  // Contas USD: saldo somado, saldo por ID de conta e a PTAX usada ficam gravados (`usd`), só quando há
  // cotação válida. Sem ela a entrada fica como antes e o total não soma USD.
  const usdAccounts = Object.entries({ ...onBudgetBalances, ...offBudgetBalances })
    .filter(([, a]) => a.balance !== null && isUSDAccount(a.name));
  const usd = usdAccounts.length && usdToBRL(1, ptax) != null
    ? {
      balance: usdAccounts.reduce((sum, [, a]) => sum + a.balance, 0),
      ptax,
      byId: Object.fromEntries(usdAccounts.map(([id, a]) => [id, a.balance])),
    }
    : null;
  const entry = usd ? { balances, usd } : { balances };
  const totalNW = historicalTotalNetWorth(entry);

  // Mês LOCAL (America/Sao_Paulo), não UTC: toISOString().slice(0,7) gravava o
  // fechamento das 22h do último dia do mês sob a chave do mês seguinte.
  const curMonthStr = dates.monthKey(_now);
  const state = loadState();
  const netWorthHistory = { ...state.netWorthHistory, [curMonthStr]: entry };
  const months = Object.keys(netWorthHistory).sort();
  if (months.length > config.limits.netWorthHistoryMonths) delete netWorthHistory[months[0]];

  if (!isFirstCalendarDayOfMonth(_now) || !extras) return { netWorthHistory, report: null };

  const [y, m]       = curMonthStr.split('-').map(Number);
  const prevYear     = m === 1 ? y - 1 : y;
  const prevMon      = m === 1 ? 12 : m - 1;
  const prevMonthStr = prevYear + '-' + String(prevMon).padStart(2, '0');
  const prevNW       = historicalTotalNetWorth(state.netWorthHistory?.[prevMonthStr]);

  const netWorth  = _emitNetWorth(totalNW, prevNW, prevMonthStr);
  const { reserveHealth, big4, fixedRatio, goalProgress, savingsGoalProgress, subscriptions, achievements } = extras;
  _emitReserveHealth(reserveHealth);
  _emitBig4(big4);
  _emitFixedRatio(fixedRatio);
  _emitGoalProgress(goalProgress);
  _emitSavingsGoalProgress(savingsGoalProgress);
  _emitSubscriptions(subscriptions);
  _emitAchievements(achievements);

  return { netWorthHistory, report: { netWorth, reserveHealth, big4, fixedRatio, goalProgress, savingsGoalProgress, subscriptions, achievements } };
}

function buildWeeklyReport(weekly) {
  if (!weekly) return null;
  const { totalSpent, delta, pct, byCategory, startDate, endDate } = weekly;
  const deltaStr = pct !== null
    ? `${delta >= 0 ? '+' : ''}${pct}% vs semana anterior`
    : 'sem base de comparação';
  log(`\n📆 Semana ${startDate} → ${endDate}: ${formatAmount(totalSpent)} (${deltaStr})`);
  const top3 = byCategory.slice(0, 3);
  if (top3.length > 0) {
    log('  Top categorias:');
    for (const c of top3) log(`    • ${c.category}: ${formatAmount(c.spent)}`);
  }
  out(`WEEKLY_TOTAL:${formatAmount(totalSpent)} (${deltaStr})`);
  for (const c of top3) out(`WEEKLY_CAT:${c.category}:${formatAmount(c.spent)}`);
  return weekly;
}

// ─── ALERT FINGERPRINT (push acionável) ──────────────────────────────────────
// Conjunto canônico dos alertas que disparam o push separado de alta prioridade
// (agendamentos atrasados, cheque especial crítico, saldo negativo real,
// transação atípica, rotativo, dívida desatualizada, indicador macro). `alertTypesChanged` sinaliza
// POR TIPO quando o conjunto muda para um estado novo/mais severo — não a cada
// sync com o mesmo alerta persistente (mesmo padrão de `fingerprintChanged`).

function buildAlertFingerprint(ctx) {
  return {
    overdueIds:        (ctx.overdueSchedules ?? []).map(s => s.occurrenceId ?? s.id ?? s.name).sort(),
    overdraftCritical: overdraftAlertAccounts(ctx.overdraftAccounts).map(a => a.name).sort(),
    negativeNames:     (ctx.negativeAccounts ?? []).map(a => a.name).sort(),
    // Id da transação: o mesmo lançamento não realerta, e dois lançamentos
    // iguais no mesmo dia são dois alertas.
    atypicalIds:       (ctx.atypicalTxns ?? []).map(a => a.id).sort(),
    // Fatura + centavos: realerta com pagamento parcial novo ou fatura seguinte
    // vencida, nunca a cada tick com o mesmo saldo nem por renomear a conta.
    closedBills:       (ctx.closedBillCards ?? []).map(r => `${r.id}:${r.to}`).sort(),
    revolvingBills:    (ctx.revolvingCards ?? []).map(r => `${r.billId}:${r.amount}`).sort(),
    billPaidOverdraft: [...new Set((ctx.billPaidOverdraft ?? []).map(billOverdraftEpisodeKey))].sort(),
    billInstallmentInterest: (ctx.billInstallmentInterest ?? []).map(r => typeof r === 'string' ? r : `${r.id ?? r.accountId ?? ''}:${r.date ?? ''}`).sort(),
    // Conta + último lançamento: avisa uma vez por episódio, e de novo só se um
    // lançamento novo não bastar para sair do estado. Nunca pelo rótulo.
    staleDebts:        (ctx.staleDebts ?? []).map(d => `${d.id}:${d.lastEntryDate ?? ''}`).sort(),
    // Episódio do crédito do holerite (competência, tipo, estado e valor creditado): o mesmo problema
    // não realerta a cada tick; outro valor creditado é estado novo.
    payslipCredits:    (ctx.payslipCredits ?? []).map(a => a.key).sort(),
    // Evento macro (id embute valor/data): não realerta a cada tick.
    macroAlerts:       (ctx.macroAlerts ?? []).map(a => a.id).sort(),
  };
}

/**
 * Em `bill-overdraft` e `negative` só item novo é estado novo: a saída de um
 * item (conta que deixou de estar negativa) não reavisa os que ficaram.
 * @param {string} type @param {string[]} before @param {string[]} now
 */
function _alertSetChanged(type, before, now) {
  if (type === 'bill-overdraft' || type === 'negative') return now.some(item => !before.includes(item));
  return JSON.stringify(before) !== JSON.stringify(now);
}

/**
 * Tipos cujo conjunto de alertas mudou para um estado novo. Tipo sem alerta não
 * entra (limpar não é alertar); reaparecer depois de limpar entra. `prev` é o
 * fingerprint gravado; chave ausente é lista vazia (estado de antes do tipo),
 * senão o deploy realertaria o que já tinha saído.
 * @param {object|null} prev @param {object} curr
 * @returns {string[]} na ordem de urgência
 */
function alertTypesChanged(prev, curr) {
  const changed = [];
  for (const [type, key] of Object.entries(ALERT_TYPE_KEYS)) {
    const now = curr[key] ?? [];
    if (now.length === 0) continue;
    const before = (prev && prev[key]) ?? [];
    if (_alertSetChanged(type, before, now)) changed.push(type);
  }
  return changed;
}

/**
 * Avança o fingerprint somente para tipos cuja entrega foi confirmada. Tipos
 * que desapareceram são sempre limpos, para que reaparecer gere novo alerta.
 * @param {object|null} prev @param {object} curr @param {string[]} deliveredTypes
 */
function alertFingerprintAfterDelivery(prev, curr, deliveredTypes) {
  const delivered = new Set(deliveredTypes);
  const next = { ...curr };
  for (const [type, key] of Object.entries(ALERT_TYPE_KEYS)) {
    const now = curr[key] ?? [];
    const before = (prev && prev[key]) ?? [];
    const changed = now.length > 0 && (type === 'negative'
      ? _alertSetChanged(type, before, now)
      : JSON.stringify(before) !== JSON.stringify(now));
    if (changed && !delivered.has(type)) next[key] = before;
  }
  return next;
}

// Usa Object.assign no exports existente (não substitui) para que módulos que
// importaram state.js durante carregamento circular vejam as funções assim que
// forem definidas — evitando warning "non-existent property inside circular dep".
Object.assign(module.exports, {
  CACHE_DIR, RUN_STATE_FILE, STATE_DOCUMENT, migrateLegacyPluggyState, purgeLegacyPluggySession,
  loadState, saveState,
  buildSyncFingerprint, fingerprintChanged, fingerprintDiff,
  buildMonthlyReport, buildWeeklyReport,
  openFinanceMonthsToExtract,
  openFinanceBackfillMonths,
  buildAlertFingerprint, alertTypesChanged, alertFingerprintAfterDelivery, ALERT_TYPE_KEYS,
});
