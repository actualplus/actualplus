#!/usr/bin/env node
'use strict';
// @ts-check
/**
 * backfill-networth-account.js — insere retroativamente uma conta no
 * netWorthHistory do state.json.
 *
 * Cenário: a conta existia no orçamento (com razão próprio) mas só entrou no
 * `contas[]` do parameters.json depois. O netWorthHistory é gravado a cada tick
 * a partir dos saldos das contas CONFIGURADAS, então os meses anteriores ao
 * cadastro não a têm — e a série patrimonial ganha um degrau artificial no mês
 * em que ela aparece. Cenário de regressão: Empréstimo B, razão desde 2025-12 e
 * configurada em 08/2026 — o patrimônio "caiu" o saldo inteiro da conta de um mês para o outro sem
 * que nada tivesse acontecido.
 *
 * O saldo histórico é reconstruído do RAZÃO (SUM(amount) até o fim de cada
 * mês), nunca de fonte externa: no Actual não existe campo de saldo — saldo É
 * a soma das transações. Mesmo filtro da guarda de saldo
 * (`actual/balance-check.js`): tombstone = 0 e isParent = 0, senão o split
 * conta em dobro com os filhos.
 *
 * Dois formatos de entrada convivem no histórico, e os dois são tratados:
 * número puro (legado, jan–jun/2026) recebe o saldo SOMADO ao total; {balances}
 * recebe a conta como chave nova, pelo RÓTULO configurado — é por rótulo que
 * `_resolveNetWorthHistory` e `_splitPoupancaBalances` leem.
 *
 * A idempotência vem de `state.netWorthBackfills` (meses já gravados por
 * conta): numa entrada legada não há como saber a posteriori se o saldo já
 * foi somado, então a segunda rodada consulta a marca em vez de adivinhar.
 *
 * Uso:
 *   node scripts/backfill-networth-account.js --account-id <uuid>           # dry-run
 *   node scripts/backfill-networth-account.js --account-id <uuid> --apply   # grava
 *
 * --apply exige o daemon parado: o tick regrava `netWorthHistory` inteiro sem
 * lock, e uma escrita concorrente perderia o backfill (ou o tick).
 */

const { spawnSync } = require('node:child_process');

/**
 * @typedef {object} BackfillMonthPlan
 * @property {string} month              chave 'YYYY-MM'
 * @property {'legacy-total'|'balances'} kind
 * @property {number} saldo              saldo da conta no fim do mês, centavos
 * @property {number|null} antes         total do mês antes (null se ilegível)
 * @property {number|null} depois        total do mês depois (null se ilegível)
 */

/**
 * Saldos de fim de mês da conta, reconstruídos do razão.
 *
 * Mês sem nenhuma transação da conta ATÉ o seu fim não entra no mapa — a conta
 * ainda não existia, e gravar zero seria afirmar um fato falso. Mês com
 * transações e saldo zero entra: a conta existia e estava zerada.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} accountId
 * @param {string[]} monthKeys chaves 'YYYY-MM' presentes no histórico
 * @returns {Map<string, number>}
 */
function accountMonthlyBalances(db, accountId, monthKeys) {
  const rows = db.prepare(`
    SELECT CAST(date / 100 AS INTEGER) AS ym, SUM(amount) AS s
    FROM transactions
    WHERE acct = ? AND tombstone = 0 AND (isParent IS NULL OR isParent = 0)
    GROUP BY ym ORDER BY ym
  `).all(accountId);

  const out = new Map();
  let acumulado = 0;
  let i = 0;
  for (const mk of [...monthKeys].sort()) {
    const ymInt = Number(mk.replace('-', ''));
    while (i < rows.length && rows[i].ym <= ymInt) { acumulado += rows[i].s; i++; }
    if (i > 0) out.set(mk, acumulado);
  }
  return out;
}

/**
 * O plano legível, mês a mês. Função pura — toda a decisão fica aqui, e o
 * apply é a aplicação mecânica dele.
 *
 * @param {object} opts
 * @param {Record<string, number|{balances: Record<string, number>}>} opts.history
 * @param {Map<string, number>} opts.balances  saída de accountMonthlyBalances
 * @param {string} opts.rotulo                 rótulo configurado (chave gravada)
 * @param {string} opts.currentMonth           mês corrente — nunca tocado
 * @param {string[]} [opts.appliedMonths]      meses já backfilled desta conta
 * @param {(entry: any) => number|null} opts.totalOf  historicalTotalNetWorth
 * @returns {{months: BackfillMonthPlan[], skipped: {month: string, motivo: string}[]}}
 */
function planBackfill({ history, balances, rotulo, currentMonth, appliedMonths = [], totalOf }) {
  const applied = new Set(appliedMonths);
  /** @type {BackfillMonthPlan[]} */
  const months = [];
  const skipped = [];
  for (const [month, entry] of Object.entries(history).sort()) {
    if (month >= currentMonth) {
      skipped.push({ month, motivo: 'mês corrente — recomputado a vivo a cada tick' });
      continue;
    }
    if (applied.has(month)) {
      skipped.push({ month, motivo: 'já gravado (state.netWorthBackfills)' });
      continue;
    }
    if (!balances.has(month)) {
      skipped.push({ month, motivo: 'conta ainda não existia neste mês' });
      continue;
    }
    const saldo = /** @type {number} */ (balances.get(month));
    if (typeof entry === 'number') {
      months.push({ month, kind: 'legacy-total', saldo, antes: entry, depois: entry + saldo });
    } else if (entry && typeof entry === 'object' && entry.balances) {
      if (entry.balances[rotulo] === saldo) {
        skipped.push({ month, motivo: 'já contém a conta com este saldo' });
        continue;
      }
      months.push({
        month, kind: 'balances', saldo,
        antes: totalOf(entry),
        depois: totalOf({ balances: { ...entry.balances, [rotulo]: saldo } }),
      });
    } else {
      skipped.push({ month, motivo: `formato desconhecido (${typeof entry})` });
    }
  }
  return { months, skipped };
}

/**
 * Aplicação mecânica do plano. Não decide nada — quem decide é planBackfill.
 *
 * @param {Record<string, any>} history
 * @param {BackfillMonthPlan[]} months
 * @param {string} rotulo
 * @returns {Record<string, any>} histórico novo (o original não é mutado)
 */
function applyPlan(history, months, rotulo) {
  const out = { ...history };
  for (const p of months) {
    const entry = out[p.month];
    if (p.kind === 'legacy-total') {
      out[p.month] = entry + p.saldo;
    } else {
      out[p.month] = { ...entry, balances: { ...entry.balances, [rotulo]: p.saldo } };
    }
  }
  return out;
}

/**
 * Impressão idêntica em dry-run e --apply: o que se confere é o que se executa.
 * @param {{rotulo: string, accountName: string, months: BackfillMonthPlan[],
 *   skipped: {month: string, motivo: string}[]}} args
 * @param {(cents: number) => string} brl
 * @returns {string}
 */
function formatPlan({ rotulo, accountName, months, skipped }, brl) {
  const linhas = [];
  linhas.push(`Conta: ${rotulo} (${accountName})`);
  linhas.push('');
  linhas.push('mês      formato          saldo da conta      total antes     total depois');
  for (const p of months) {
    linhas.push('  ' + p.month.padEnd(9)
      + p.kind.padEnd(17)
      + brl(p.saldo).padStart(16)
      + (p.antes === null ? '(ilegível)' : brl(p.antes)).padStart(17)
      + (p.depois === null ? '(ilegível)' : brl(p.depois)).padStart(17));
  }
  if (skipped.length) {
    linhas.push('');
    linhas.push('pulados:');
    for (const s of skipped) linhas.push(`  ${s.month} — ${s.motivo}`);
  }
  return linhas.join('\n');
}

function _assertDaemonParado() {
  // spawnSync sem systemctl (dev box) devolve status null — tratado como
  // "não ativo", porque o daemon de verdade só vive no servidor, onde o
  // systemctl existe.
  const r = spawnSync('systemctl', ['is-active', '--quiet', 'actualplus']);
  if (r.status === 0) {
    throw new Error('o daemon actualplus está ATIVO — pare com '
      + '`systemctl stop actualplus` antes de aplicar (o tick regrava o '
      + 'histórico de patrimônio inteiro e perderia o backfill)');
  }
}

function main() {
  const args = process.argv.slice(2);
  const idIdx = args.indexOf('--account-id');
  if (idIdx === -1 || !args[idIdx + 1]) {
    throw new Error('uso: node scripts/backfill-networth-account.js '
      + '--account-id <uuid> [--apply]');
  }
  const accountId = args[idIdx + 1];
  const apply = args.includes('--apply');

  const { loadParameters } = require('../lib/parameters.js');
  const { data: parameters, error: paramError } = loadParameters();
  if (!parameters) throw new Error(/** @type {string} */ (paramError));
  const conta = (parameters.contas || []).find(
    /** @param {{id: string}} c */ c => c.id === accountId);
  if (!conta) {
    throw new Error(`conta ${accountId} não está em contas[] do parameters.json`
      + ' — a âncora é o id, e o rótulo gravado sai da config');
  }
  const rotulo = conta.rotulo;

  const dates = require('../lib/dates.js');
  const { loadState, saveState } = require('../lib/state.js');
  const { historicalTotalNetWorth, formatAmount: brl } = require('../lib/utils.js');
  const state = loadState();
  const history = state.netWorthHistory || {};
  const currentMonth = dates.monthKey();

  const Database = require('better-sqlite3');
  const { findBudgetDbPath } = require('../actual/db.js');
  const db = new Database(findBudgetDbPath(), { readonly: true });
  /** @type {Map<string, number>} */
  let balances;
  let accountName;
  try {
    const acc = db.prepare('SELECT name FROM accounts WHERE id = ? AND tombstone = 0')
      .get(accountId);
    if (!acc) throw new Error(`conta ${accountId} não existe no orçamento`);
    accountName = acc.name;
    balances = accountMonthlyBalances(db, accountId, Object.keys(history));
  } finally { db.close(); }

  const backfills = state.netWorthBackfills || {};
  const appliedMonths = backfills[accountId]?.months || [];
  const plan = planBackfill({
    history, balances, rotulo, currentMonth, appliedMonths,
    totalOf: historicalTotalNetWorth,
  });

  process.stdout.write(formatPlan({ rotulo, accountName, ...plan }, brl) + '\n\n');
  if (plan.months.length === 0) {
    process.stdout.write('nada a fazer.\n');
    return;
  }
  if (!apply) {
    process.stdout.write('dry-run — nada foi escrito. Use --apply para gravar.\n');
    return;
  }

  _assertDaemonParado();
  const { backupStateFile } = require('./one-off-safety.js');
  const backup = backupStateFile(`pre-backfill-${rotulo.toLowerCase().replace(/\s+/g, '-')}`);
  process.stdout.write(`backup: ${backup}\n`);

  const newHistory = applyPlan(history, plan.months, rotulo);
  const gravados = plan.months.map(m => m.month);
  saveState({
    netWorthHistory: newHistory,
    netWorthBackfills: {
      ...backfills,
      [accountId]: {
        rotulo,
        months: [...new Set([...appliedMonths, ...gravados])].sort(),
        at: dates.isoDate(),
      },
    },
  });
  process.stdout.write(`✓ ${gravados.length} mês(es) recompostos: ${gravados.join(', ')}\n`);
}

module.exports = { accountMonthlyBalances, planBackfill, applyPlan, formatPlan };

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}
