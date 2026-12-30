'use strict';
// Payload sintético de /api/forecast/ano (centavos), no formato de actual/ano-civil.js.

const RECEITA = 1000000;
const DESPESA = 700000;
const ORCADA = 600000;

/** @param {number|null} receita @param {number|null} despesa */
const leitura = (receita, despesa) => ({
  receita, despesa,
  resultado: receita === null || despesa === null ? null : receita - despesa,
});

/** @param {number} fechados @param {number} emCurso */
function meses(fechados, emCurso) {
  return Array.from({ length: 12 }, (_, i) => ({
    ym: 202701 + i,
    estado: i < fechados ? 'realizado' : i < fechados + emCurso ? 'em_curso' : 'projetado',
    orcado: { ...leitura(RECEITA, ORCADA), resultadoAcumulado: (i + 1) * (RECEITA - ORCADA) },
    projetado: { ...leitura(RECEITA, DESPESA), resultadoAcumulado: (i + 1) * (RECEITA - DESPESA) },
    motivos: { orcado: null, projetado: null },
  }));
}

const NOMES = ['Mercado', 'Aluguel', 'Combustível', 'Cinema', 'Presentes', 'Farmácia', 'Pet'];

/** Sete categorias acima do orçado e uma abaixo. @param {number} fechados */
function categorias(fechados) {
  const linha = (nome, i, diferenca) => {
    const orcado = 1200000;
    const gastoFechado = fechados * 100000;
    return {
      id: `c${i}`, categoria: nome, grupo: 'Dia a dia', tipo: 'categoria', orcado, gastoFechado,
      projetado: orcado + diferenca, diferenca,
      disponivelPorMes: Math.floor((orcado - gastoFechado) / (12 - fechados)),
      projetadoPorMes: Math.round((orcado + diferenca) / 12), excedente: 0,
    };
  };
  return [...NOMES.map((nome, i) => linha(nome, i, (i + 1) * 12000)),
    linha('Internet', 9, -5000)];
}

/** @param {{fechados?: number, emCurso?: number, temHolerite?: boolean}} [o] */
function anoPayload({ fechados = 0, emCurso = 0, temHolerite = false } = {}) {
  const orcado = leitura(12 * RECEITA, 12 * ORCADA);
  const projetado = leitura(12 * RECEITA, 12 * DESPESA);
  return {
    ok: true, ano: 2027, asOf: '2027-04-15', budgetMode: 'tracking',
    mesesRestantes: 12 - fechados, temHolerite,
    meses: meses(fechados, emCurso),
    totais: {
      orcado, projetado,
      diferenca: leitura(0, 12 * (DESPESA - ORCADA)),
      motivos: { orcado: null, projetado: null },
    },
    caixa: {
      fimDezembro: { projetado: 5000000, orcado: 6200000 },
      menorProjetado: { ym: 202711, valor: 900000 },
      motivos: { orcado: null, projetado: null, menorProjetado: null },
    },
    categorias: categorias(fechados),
  };
}

module.exports = { anoPayload };
