'use strict';
// Nota do forecast contra o passado: reprojeta cada mês fechado usando só o que
// se sabia até o mês anterior e compara com o que aconteceu.
//
// Uso:
//   AB_DIRECT_DB_PATH=<db.sqlite> node tools/forecast-backtest.js [N_MESES]
//
// Copiar a base de produção primeiro:
//   scp deploy@example-host:/var/lib/actualplus/actual-budget/*/db.sqlite /tmp/budget.sqlite

const { backtestForecast, compararVariantes } = require('../actual/backtest.js');

const nMeses = Number(process.argv[2]) || 8;
const comparar = process.argv.includes('--variantes');

// Duas métricas, sempre juntas: uma configuração pode melhorar o erro mensal do
// total e piorar a inflação anual de categoria — foi o que aconteceu ao afrouxar
// o corte de regime regular (erro 23,7% → 21,3%, e 👚 Vestuário voltou a 4×).
if (comparar) {
  const r = compararVariantes([
    { nome: 'atual (4 meses / 50%)' },
    { nome: 'corte frouxo (3 / 40%)', config: { minJanelaRegular: 3, minDensidadeRegular: 0.4 } },
    { nome: 'corte rígido (6 / 70%)', config: { minJanelaRegular: 6, minDensidadeRegular: 0.7 } },
    { nome: 'só mediana', config: { minJanelaRegular: 1, minDensidadeRegular: 0 } },
    { nome: 'sem sazonalidade', config: { semSazonalidade: true } },
  ], { meses: nMeses });
  const pc = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`).padStart(9);
  console.log('\nConfiguração                       erro abs.      viés   cats infladas >2x');
  for (const x of r) {
    console.log(` ${x.nome.padEnd(32)} ${pc(x.erroTotalMediano)} ${pc(x.viesMediano)}   ${String(x.inflacao.n ?? '—').padStart(6)}`);
    for (const i of x.inflacao.piores.slice(0, 2)) {
      console.log(`   ↳ ${i.cat.padEnd(26).slice(0, 26)} ${i.fator.toFixed(1)}x`);
    }
  }
  console.log('\nNão adote uma variante só pelo erro absoluto: as duas métricas medem');
  console.log('defeitos diferentes, e a segunda é a queixa que originou a cadência.\n');
  process.exit(0);
}
const r = backtestForecast({ meses: nMeses });

if (!r.ok) {
  console.error(`Backtest indisponível: ${r.motivo}`);
  process.exitCode = 1;
} else {
  const pct = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(0)}%`).padStart(8);
  const brl = (v) => (v / 100).toFixed(0).padStart(10);

  console.log('\nErro do total de despesa — projeção de 1 mês à frente\n');
  console.log('Mês      hist   projetado   realizado      erro');
  for (const m of r.meses) {
    console.log(` ${m.alvo}  ${String(m.histMeses).padStart(4)}  ${brl(m.projetado)}  ${brl(m.realizado)}  ${pct(m.erroTotal)}`);
  }
  console.log(`\nerro absoluto mediano: ${pct(r.erroTotalMediano)}    viés mediano: ${pct(r.viesMediano)}`);
  console.log('  (viés positivo = superestima despesa; errar sempre para o mesmo lado');
  console.log('   é pior que errar muito para os dois)\n');

  console.log('Erro mediano por ramo do estimador\n');
  console.log('ramo            n    mediano      médio');
  for (const x of r.ramos) {
    console.log(` ${x.fonte.padEnd(12)} ${String(x.n).padStart(4)}  ${pct(x.erroMediano)}  ${pct(x.erroMedio)}`);
  }

  const ultimo = r.meses[r.meses.length - 1];
  if (ultimo && ultimo.piores.length) {
    console.log(`\nMaiores desvios em ${ultimo.alvo}\n`);
    console.log('categoria                     ramo        projetado   realizado');
    for (const l of ultimo.piores) {
      console.log(` ${l.cat.padEnd(28).slice(0, 28)} ${l.fonte.padEnd(10)} ${brl(l.proj)}  ${brl(l.realizado)}`);
    }
  }
  console.log('');
}
