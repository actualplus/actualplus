#!/usr/bin/env node
'use strict';
// @ts-check
// Verificação de paridade email × web — roda os dois caminhos de dados sobre o
// mesmo SQLite e compara as métricas que historicamente divergiram:
//
//   1. Big 4 do mês corrente: fetchCurrentMonthBig4Snapshot (email diário) vs
//      último mês de fetchBig4History includeCurrentMonth (web CSP).
//   2. Forecast: divergências por categoria do email (data.divergences) vs
//      payload da web (shapeForecastForWeb), mesma janela de 12 meses.
//
// Uso: node scripts/email-web-parity-check.js [--db /caminho/db.sqlite] [--mode tracking|envelope]
// Exit 0 = paridade total; exit 1 = alguma métrica divergiu.

const path = require('path');
const fs   = require('fs');

const args   = process.argv.slice(2);
const argVal = (/** @type {string} */ flag, /** @type {string} */ def) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const dbArg = argVal('--db', '');
const modeArg = argVal('--mode', '');
if (modeArg && !['tracking', 'envelope'].includes(modeArg)) {
  console.error(`--mode inválido: ${modeArg} (use tracking ou envelope)`);
  process.exit(2);
}
if (dbArg) process.env.AB_DIRECT_DB_PATH = path.resolve(dbArg);

// Stubs só quando não há .env (dev) — nunca mascaram configuração real.
if (!fs.existsSync(path.join(__dirname, '..', '.env'))) {
  for (const [k, v] of Object.entries({
    AB_SERVER_URL: 'http://parity.invalid',
    AB_PASSWORD:   'parity',
    AB_BUDGET_ID:  'parity',
    AB_ACCOUNTS:   'parity:Parity',
  })) {
    if (!process.env[k]) process.env[k] = v;
  }
}

const { big4Cfg } = require('../config/big4.js');

/** @type {Array<{name: string, ok: boolean, detail: string}>} */
const checks = [];

/**
 * @param {string} name
 * @param {*} emailSide
 * @param {*} webSide
 */
function compare(name, emailSide, webSide) {
  const ok = compareValues(emailSide, webSide);
  const a  = JSON.stringify(emailSide);
  const b  = JSON.stringify(webSide);
  checks.push({ name, ok, detail: ok ? '' : `\n  email: ${a}\n  web:   ${b}` });
}

/** Comparador puro reutilizado pelos guardiões de paridade em testes. */
function compareValues(emailSide, webSide) {
  return JSON.stringify(emailSide) === JSON.stringify(webSide);
}

async function main() {
  const { fetchCurrentMonthBig4Snapshot, fetchBig4History, fetchBudgetForecastData, loadBudgetContext } =
    require('../actual');
  const { shapeForecastForWeb } = require('../actual/forecast.js');
  const cfg = big4Cfg();
  const now = new Date();
  const reportMonths = Array.from({ length: 13 }, (_, index) =>
    `${new Date(now.getFullYear(), now.getMonth() - 12 + index, 1).getFullYear()}-${String(new Date(now.getFullYear(), now.getMonth() - 12 + index, 1).getMonth() + 1).padStart(2, '0')}`);
  const forecastOpts = require('../actual/forecast.js').PAGE_WINDOW;
  const forecastBase = fetchBudgetForecastData(forecastOpts);
  const forecastMonths = [...new Set(forecastBase.budgetContextMonths
    || [...(forecastBase.histMonths || []), ...(forecastBase.fcMonths || [])])]
    .map(ym => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`);
  const months = [...new Set([...reportMonths, ...forecastMonths])];
  let budgetContext = null;
  try { budgetContext = await loadBudgetContext(months); }
  catch (e) { console.warn(`Contexto de orçamento indisponível: ${e.message}`); }

  // ── 1. Big 4 do mês corrente: snapshot (email diário) vs histórico (web) ──
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  if (modeArg) {
    compare('budget.mode selecionado', budgetContext?.mode || null, modeArg);
  }
  const snapshot = fetchCurrentMonthBig4Snapshot(cfg, { budgetSnapshot: budgetContext?.snapshots.get(currentMonth) || null });
  const history  = await fetchBig4History(12, cfg, { includeCurrentMonth: true, budgetContextByMonth: budgetContext?.snapshots || null });
  const currWeb  = history.history[history.history.length - 1];
  const pillar   = (/** @type {*} */ p) =>
    p == null ? null : { pct: p.pct, amount: p.amount, ok: p.ok, target: p.target };
  for (const key of ['fixed', 'investment', 'savings', 'guiltFree']) {
    compare(`big4.${key} (snapshot email vs web mês corrente)`,
      pillar(snapshot[key]), pillar(currWeb[key]));
  }
  compare('big4.receita base (projetada/recebida)',
    { projected: snapshot.projectedIncome, received: snapshot.incomeMtd },
    { projected: currWeb.income, received: currWeb.receivedIncome });

  // ── 2. Forecast: divergências do email vs payload da web ──────────────────
  const forecastData = budgetContext
    ? fetchBudgetForecastData({
        ...forecastOpts,
        budgetMode: budgetContext.mode,
        budgetContextByMonth: budgetContext.snapshots,
      })
    : forecastBase;
  const webForecast  = shapeForecastForWeb(forecastData, cfg);
  // O payload da web manda a lista INTEIRA e com `id`; o corte do top-20 é do
  // cliente (`web/forecast.js`), porque o cenário what-if muda quem são as 20
  // maiores. O e-mail imprime top-20. Comparar top-20 do e-mail com a lista
  // inteira acusava divergência que não existe — os 20 primeiros batem.
  const emailDiv = (forecastData.divergences || []).slice(0, 20)
    .map(d => ({ cat: d.cat, fcTotal: d.fcTotal, bgtTotal: d.bgtTotal, delta: d.delta }));
  const webDiv = (webForecast.divergences || []).slice(0, 20)
    .map(d => ({ cat: d.cat, fcTotal: d.fcTotal, bgtTotal: d.bgtTotal, delta: d.delta }));
  compare('forecast.divergências top-20', emailDiv, webDiv);
  compare('forecast.divergLabel', forecastData.divergLabel, webForecast.divergLabel);
  if (forecastData.budgetMode === 'envelope') {
    const emailFunding = (forecastData.fcMonths || []).map(ym => ({
      ym,
      fundedExpenses: forecastData.fundedExpenses?.[ym] ?? null,
      fundingGap: forecastData.fundingGap?.[ym] ?? null,
      fundingAvailable: forecastData.fundingAvailable?.[ym] === true,
    }));
    const webFunding = (webForecast.months || []).map(month => ({
      ym: month.ym,
      fundedExpenses: month.fundedExpenses,
      fundingGap: month.fundingGap,
      fundingAvailable: month.fundingAvailable,
    }));
    compare('forecast.financiamento Envelope', emailFunding, webFunding);
  }

  for (const c of checks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail}`);
  }
  const failed = checks.filter(c => !c.ok).length;
  console.log(failed === 0
    ? `\n✅ Paridade total (${checks.length} checagens).`
    : `\n❌ ${failed}/${checks.length} checagens divergiram.`);
  if (failed > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(e => { console.error(`Parity check falhou: ${e.message}`); process.exit(1); });
}

module.exports = { compareValues };
