'use strict';
// Payload sintético da Projeção com contas fechadas à mão, para os testes dos
// totais da grade. A janela cruza o ano: "fim do ano" é o 2º mês, não o último.

function payload() {
  const cat = (id, values, valuesBgt) => ({ id, cat: id, values, valuesBgt });
  const bucket = (key, ...cats) => ({ key, groups: [{ grp: `grupo ${key}`, cats }] });
  const month = (ym, receita, transferencias) => ({
    ym, label: String(ym), receita, receitaOrcada: 900000, transferencias,
  });
  return {
    budgetCoverage: [true, true, true],
    aporteCatIds: ['reserva', 'acoes'],
    months: [month(202611, 1000000, 0), month(202612, 1000000, -200000), month(202701, 1200000, 0)],
    buckets: [
      bucket('fixos', cat('aluguel', [300000, 300000, 300000], [320000, 320000, 320000])),
      bucket('guilt', cat('cinema', [100000, 110000, 120000], [80000, 80000, 80000])),
      bucket('res', cat('reserva', [50000, 50000, 50000], [60000, 60000, 60000])),
      bucket('inv', cat('acoes', [40000, 40000, 40000], [30000, 30000, 30000])),
      bucket('outros', cat('tarifa', [10000, 0, 10000], [10000, 10000, 10000])),
    ],
    cumulative: [1000000, 1300000, 1980000],
    kpis: {
      saldoBase: 500000, saldoHoje: 500000, saldoFimAno: 1300000, saldo12m: 1980000,
      result12m: 1950000, despesaTotal: 1250000, receitaTotal: 3200000,
    },
  };
}

/** Corte de R$ 3.000 no cinema em dezembro e janeiro. */
const CORTE_CINEMA = {
  id: 'op-c', type: 'category', catId: 'cinema', name: 'cinema', mode: 'amount',
  value: -30000, fromYm: 202612, toYm: 202701,
};

module.exports = { payload, CORTE_CINEMA };
