'use strict';
// Análise histórica + forecast mensal do orçamento Actual Budget
//
// Uso:
//   AB_DIRECT_DB_PATH=<db.sqlite> node tools/budget_analysis.js [YYYY-MM] [N] [FC-YYYY-MM]
//
//   [YYYY-MM]     Mês final do histórico, inclusivo (default: mês atual)
//   [N]           Quantos meses de histórico (default: 6)
//   [FC-YYYY-MM]  Mês final do forecast (default: Dez do ano do mês histórico)
//
// Exemplos:
//   AB_DIRECT_DB_PATH=/tmp/budget.sqlite node tools/budget_analysis.js
//   AB_DIRECT_DB_PATH=/tmp/budget.sqlite node tools/budget_analysis.js 2026-06 6
//   AB_DIRECT_DB_PATH=/tmp/budget.sqlite node tools/budget_analysis.js 2025-12 12 2026-12
//
// Copiar DB de produção:
//   scp deploy@example-host:/var/lib/actualplus/actual-budget/Example-Budget/db.sqlite /tmp/budget.sqlite
//   AB_DIRECT_DB_PATH=/tmp/budget.sqlite node tools/budget_analysis.js
//
// Saídas:
//   §1  Histórico por grupo   — Média / Mediana / Orçado / Min / Max / % receita
//   §2  Sugestão de orçamento — Mediana | Orçado | Sugestão (R$50 acima da mediana)
//   §3  Forecast Jul–Dez      — Grupo × mês (híbrido: agendado ou mediana)
//   §4  Resumo H2 p/ categoria — Forecast H2 | Run-rate H1 | Orçado H2 | Δ
//
// Flag adicional:
//   --send-email   Envia o relatório por email (requer config SMTP no .env)

process.chdir(require('path').join(__dirname, '..'));
require('../config/config.js'); // carrega TZ + config

const { fetchBudgetForecastData, median, MONTH_ABR } = require('../actual/forecast.js');

// ── CLI ───────────────────────────────────────────────────────────────────────
const sendEmail   = process.argv.includes('--send-email');
const _args       = process.argv.slice(2).filter(a => !a.startsWith('--'));
const endMonthArg = _args[0];
const nMonthsArg  = parseInt(_args[1] || '6', 10);
const fcEndArg    = _args[2];

const data = fetchBudgetForecastData({
  endMonth: endMonthArg,
  nMonths:  nMonthsArg,
  fcEnd:    fcEndArg,
});

const {
  nMonths, histMonths, fcMonths, histLabel, fcLabel,
  avgInc, medInc, avgIncBgt,
  totalAvgExp, totalMedExp, totalAvgBgtExp,
  expGrps, expCats, catData,
  grpHistActual, grpHistBgt,
  grpFcHybrid, grpFcBgt: _grpFcBgt, grpFcSched: _grpFcSched,
  incFcHybrid, incFcBgt, incFcSched,
  totExpFcHybrid, totExpFcBgt, totExpFcSched,
  catSummary, catById,
  schedRows: _schedRows, oneoffs,
  totFcH2, totBgtH2, incFcH2, incBgtH2,
} = data;

// ── Formatting ────────────────────────────────────────────────────────────────
const moLabel = (ym) => MONTH_ABR[ym % 100] || String(ym);
const R     = (c) => Math.round(c / 100).toLocaleString('pt-BR');
const fmtR  = (c, w = 11) => ('R$' + R(c)).padStart(w);
const fmtN  = (c, w = 11) => { const v = Math.round(c / 100); return ((v >= 0 ? '+' : '') + v.toLocaleString('pt-BR')).padStart(w); };
const LINE  = '─'.repeat(128);
const LINE2 = '═'.repeat(128);

// ── §1: HISTÓRICO POR GRUPO ───────────────────────────────────────────────────
console.log('\n' + LINE2);
console.log(`  §1  HISTÓRICO POR GRUPO — ${histLabel} (${nMonths} meses)`);
console.log(LINE2 + '\n');

const COL = { name: 32, val: 12 };
const hdr = `${'Grupo'.padEnd(COL.name)} ${'Média/mês'.padStart(COL.val)} ${'Mediana/mês'.padStart(COL.val)} ${'Orçado/mês'.padStart(COL.val)} ${'Min'.padStart(COL.val)} ${'Max'.padStart(COL.val)} ${'% receita'.padStart(8)}`;
console.log(hdr);
console.log(LINE);

// Income row
const incHistActual = data.incHistActual;
const incMos = histMonths.map(mo => incHistActual[mo] || 0);
const incMin = Math.min(...incMos), incMax = Math.max(...incMos);
console.log(
  '💰 RECEITAS'.padEnd(COL.name),
  fmtR(avgInc, COL.val), fmtR(medInc, COL.val), fmtR(avgIncBgt, COL.val),
  fmtR(incMin, COL.val), fmtR(incMax, COL.val),
  '  100%',
);
console.log(LINE);

for (const { grp } of expGrps) {
  const moVals = histMonths.map(mo => grpHistActual[grp][mo] || 0);
  const moVBgt = histMonths.map(mo => grpHistBgt[grp][mo]    || 0);
  const avg    = Math.round(moVals.reduce((s, v) => s + v, 0) / nMonths);
  const med    = median(moVals);
  const avgBgt = Math.round(moVBgt.reduce((s, v) => s + v, 0) / nMonths);
  const mn     = Math.min(...moVals), mx = Math.max(...moVals);
  const pct    = avgInc > 0 ? Math.round(avg / avgInc * 100) : 0;
  console.log(
    grp.padEnd(COL.name),
    fmtR(avg, COL.val), fmtR(med, COL.val), fmtR(avgBgt, COL.val),
    fmtR(mn, COL.val), fmtR(mx, COL.val),
    (pct + '%').padStart(8),
  );
}
console.log(LINE);
console.log(
  'TOTAL DESPESAS'.padEnd(COL.name),
  fmtR(totalAvgExp, COL.val), fmtR(totalMedExp, COL.val), fmtR(totalAvgBgtExp, COL.val),
);
console.log(
  'MARGEM (receita − despesas)'.padEnd(COL.name),
  fmtN(avgInc - totalAvgExp, COL.val),
  fmtN(medInc - totalMedExp, COL.val),
  fmtN(avgIncBgt - totalAvgBgtExp, COL.val),
);

// ── §2: SUGESTÃO DE ORÇAMENTO ─────────────────────────────────────────────────
console.log('\n' + LINE2);
console.log('  §2  SUGESTÃO DE ORÇAMENTO (mediana histórica, arredondada em R$50)');
console.log(LINE2 + '\n');

const hdr2 = `${'Grupo'.padEnd(COL.name)} ${'Mediana/mês'.padStart(COL.val)} ${'Orçado atual'.padStart(COL.val)} ${'Sugestão'.padStart(COL.val)} ${'% receita'.padStart(8)}`;
console.log(hdr2);
console.log(LINE);
for (const { grp } of expGrps) {
  const moVals  = histMonths.map(mo => grpHistActual[grp][mo] || 0);
  const moVBgt  = histMonths.map(mo => grpHistBgt[grp][mo]    || 0);
  const med     = median(moVals);
  const avgBgt  = Math.round(moVBgt.reduce((s, v) => s + v, 0) / nMonths);
  const sug     = Math.ceil(med / 5000) * 5000;
  const pct     = avgInc > 0 ? Math.round(sug / avgInc * 100) : 0;
  console.log(
    grp.padEnd(COL.name),
    fmtR(med, COL.val), fmtR(avgBgt, COL.val), fmtR(sug, COL.val),
    (pct + '%').padStart(8),
  );
}
console.log(LINE);

console.log('\n  Detalhe por categoria:');
for (const { grp } of expGrps) {
  const cats   = expCats.filter(c => c.grp === grp);
  const grpMed = median(histMonths.map(mo => grpHistActual[grp][mo] || 0));
  if (grpMed === 0 && cats.every(c => catData[c.id].med === 0)) continue;
  console.log(`\n  ${grp}  (mediana ${fmtR(grpMed).trim()}/mês)`);
  for (const c of cats) {
    const { med, avg, avgBgt } = catData[c.id];
    if (med === 0 && avg === 0 && avgBgt === 0) continue;
    const sug  = Math.ceil(med / 5000) * 5000;
    const pct  = grpMed > 0 ? Math.round(med / grpMed * 100) : 0;
    const mark = catData[c.id].isDriven ? ' ⏰' : '';
    console.log(
      `     ${(c.cat + mark).padEnd(37)}`,
      fmtR(med, COL.val), fmtR(avgBgt, COL.val), fmtR(sug, COL.val),
      (pct + '%').padStart(6),
    );
  }
}
console.log('\n  ⏰ = categoria coberta por agendamento (forecast usará o valor agendado)');

// ── §3: FORECAST MÊS A MÊS ───────────────────────────────────────────────────
if (fcMonths.length === 0) {
  console.log('\n(sem meses de forecast para o período selecionado)');
  process.exit(0);
}

console.log('\n' + LINE2);
console.log(`  §3  FORECAST ${fcLabel} — MÉTODO HÍBRIDO (agendado ou mediana)`);
console.log(LINE2 + '\n');

const FC = 10;
const GW = 32;
const fcHdr = `${'Grupo'.padEnd(GW)} ${fcMonths.map(mo => moLabel(mo).padStart(FC)).join(' ')}`;
console.log(fcHdr);
console.log(LINE);

process.stdout.write('💰 RECEITA'.padEnd(GW));
for (const mo of fcMonths) process.stdout.write(' ' + fmtR(incFcHybrid[mo] || 0, FC));
console.log();
console.log(LINE);

for (const { grp } of expGrps) {
  const hasAny = fcMonths.some(mo => (grpFcHybrid[grp][mo] || 0) > 0);
  if (!hasAny) continue;
  process.stdout.write(grp.padEnd(GW));
  for (const mo of fcMonths) process.stdout.write(' ' + fmtR(grpFcHybrid[grp][mo] || 0, FC));
  console.log();
}
console.log(LINE);

process.stdout.write('DESPESA TOTAL'.padEnd(GW));
for (const mo of fcMonths) process.stdout.write(' ' + fmtR(totExpFcHybrid[mo] || 0, FC));
console.log();

process.stdout.write('RECEITA PREVISTA'.padEnd(GW));
for (const mo of fcMonths) process.stdout.write(' ' + fmtR(incFcHybrid[mo] || 0, FC));
console.log();

console.log(LINE);
process.stdout.write('SALDO DO MÊS (híbrido)'.padEnd(GW));
for (const mo of fcMonths) process.stdout.write(' ' + fmtN((incFcHybrid[mo] || 0) - (totExpFcHybrid[mo] || 0), FC));
console.log();

let cumSaldo = 0;
process.stdout.write('SALDO ACUMULADO (híbrido)'.padEnd(GW));
for (const mo of fcMonths) {
  cumSaldo += (incFcHybrid[mo] || 0) - (totExpFcHybrid[mo] || 0);
  process.stdout.write(' ' + fmtN(cumSaldo, FC));
}
console.log();

console.log(LINE);
process.stdout.write('  saldo (orçado)'.padEnd(GW));
for (const mo of fcMonths) process.stdout.write(' ' + fmtN((incFcBgt[mo] || 0) - (totExpFcBgt[mo] || 0), FC));
console.log();

process.stdout.write('  saldo (agendado)'.padEnd(GW));
for (const mo of fcMonths) process.stdout.write(' ' + fmtN((incFcSched[mo] || 0) - (totExpFcSched[mo] || 0), FC));
console.log();

// One-offs (already filtered to non-monthly with occ.length > 0 by fetchBudgetForecastData)
console.log('\n  One-offs agendados H2:');
for (const { name, occ, amt, catId } of oneoffs) {
  const cat  = catById[catId];
  const lbl  = cat ? `${cat.cat} (${cat.grp})` : '(sem cat — adicionar categoria no Actual)';
  const sign = amt >= 0 ? '+' : '-';
  console.log(`     ${(name || '?').padEnd(32)} ${occ.map(mo => moLabel(mo)).join(', ')}   ${sign}R$${R(Math.abs(amt))}  — ${lbl}`);
}

// ── §4: RESUMO H2 POR CATEGORIA ──────────────────────────────────────────────
console.log('\n' + LINE2);
console.log('  §4  RESUMO H2 POR CATEGORIA — Forecast vs Orçado (por divergência)');
console.log(LINE2 + '\n');

const hdr4 = `${'Categoria'.padEnd(37)} ${'Grupo'.padEnd(28)} ${'FC H2'.padStart(10)} ${'Run-rate H1'.padStart(12)} ${'Orçado H2'.padStart(10)} ${'Δ FC-Orç'.padStart(10)} ${'Driv'.padStart(5)}`;
console.log(hdr4);
console.log(LINE);

for (const c of catSummary) {
  const mark = catData[c.id].isDriven ? '  ⏰' : '';
  console.log(
    (c.cat + mark).padEnd(37),
    c.grp.padEnd(28),
    fmtR(c.fcTotal, 10),
    fmtR(c.runRate, 12),
    fmtR(c.bgtTotal, 10),
    fmtN(c.delta, 10),
    (catData[c.id].isDriven ? 'sim' : '   ').padStart(5),
  );
}
console.log(LINE);

const totRunH2 = catSummary.reduce((s, c) => s + c.runRate, 0);
const totDelH2 = totFcH2 - totBgtH2;
console.log(
  'TOTAL DESPESAS H2'.padEnd(37),
  ' '.repeat(28),
  fmtR(totFcH2, 10),
  fmtR(totRunH2, 12),
  fmtR(totBgtH2, 10),
  fmtN(totDelH2, 10),
);
console.log(
  'RECEITA H2 (forecast)'.padEnd(37),
  ' '.repeat(28),
  fmtR(incFcH2, 10),
  ' '.repeat(12),
  fmtR(incBgtH2, 10),
);
console.log(
  'MARGEM H2'.padEnd(37),
  ' '.repeat(28),
  fmtN(incFcH2 - totFcH2, 10),
  ' '.repeat(12),
  fmtN(incBgtH2 - totBgtH2, 10),
);
console.log('\n  ⏰ = schedule-driven   Δ positivo = forecast > orçado (risco de estouro)\n');

// ── EMAIL ─────────────────────────────────────────────────────────────────────
if (sendEmail) {
  const config = require('../config/config.js');
  const { sendBudgetForecastReport } = require('../email/budget-forecast.js');
  console.log(`\n📧 Enviando email → ${config.email.to}`);
  sendBudgetForecastReport(config.email, data).catch(e => {
    console.error('❌ Erro ao enviar email:', e.message);
    process.exitCode = 1;
  });
}
