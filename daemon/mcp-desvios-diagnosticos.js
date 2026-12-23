'use strict';
// @ts-check

const { reais } = require('./ferramentas/comum.js');
const { pct } = require('./mcp-desvios.js');

const CONDICOES = {
  excesso_observado: 'excesso > 0 com orçamento conhecido',
  orcamento_ausente: 'orçado ausente no Plano ou zero sem registro na fonte consultada',
  compromisso_futuro: 'agendamentos pendentes + lançamentos futuros > 0',
  estouro_projetado: 'projeção do mês em andamento com cobertura completa e desvioProjetado > 0',
  concentracao_gasto: 'realizado líquido positivo > 50% da soma dos realizados líquidos positivos do universo elegível',
  categoria_sem_pilar: 'pilar ausente no vínculo canônico da categoria',
  cobertura_insuficiente: 'base da condição parcial ou indisponível',
};

/** @typedef {keyof typeof CONDICOES} Codigo */

/** @param {any[]} universe */
function baseDaConcentracao(universe) {
  let baseCentavos = 0;
  let categoriasSemRealizado = 0;
  for (const row of universe) {
    if (row.realizado === null) categoriasSemRealizado++;
    else if (row.realizado > 0) baseCentavos += row.realizado;
  }
  return { baseCentavos, categoriasSemRealizado };
}

/** @param {Codigo} codigo @param {any} detalhe */
function diagnostico(codigo, detalhe) {
  return { codigo, condicao: CONDICOES[codigo], natureza: 'observada', cobertura: 'completa', valor: null,
    unidade: null, ...detalhe };
}

/** @param {string} fonte @param {string} cobertura @param {string} motivo @param {any} evidencia @param {any[]} referencias */
function lacuna(fonte, cobertura, motivo, evidencia, referencias) {
  return diagnostico('cobertura_insuficiente', { fonte, cobertura, motivo, evidencia, referencias });
}

/** @param {any} row @param {any} projecao @param {Set<string>|null} gravados */
function motivoDoOrcado(row, projecao, gravados) {
  if (row.orcado !== 0) return row.orcado === null ? row.motivo : null;
  if (projecao.orcado === 0) return null;
  return gravados && row.id ? 'orcamento_ausente' : 'orcamento_nao_verificavel';
}

/** @param {any} row @param {any} projecao @param {Set<string>|null} gravados @param {any} refs */
function diagnosticosDoPlano(row, projecao, gravados, refs) {
  const itens = [];
  const motivoOrcado = motivoDoOrcado(row, projecao, gravados);
  const fonteOrcado = row.orcado === 0 ? 'orcamento_gravado' : 'plano';
  const campos = ['rows[].orcado', 'rows[].realizado', 'rows[].excesso', 'rows[].motivo', 'rows[].participacaoExcessoPct'];
  const referenciaPlano = refs.linha(campos);
  const referencias = row.orcado === 0 ? [referenciaPlano, refs.projecao(['rows[].projecao.orcado'])] : [referenciaPlano];
  const evidencia = { orcadoCentavos: motivoOrcado ? null : row.orcado, realizadoCentavos: row.realizado };
  if (motivoOrcado === 'orcamento_ausente') {
    itens.push(diagnostico('orcamento_ausente', { fonte: fonteOrcado, motivo: motivoOrcado, evidencia, referencias }));
  }
  if (motivoOrcado || row.realizado === null) {
    const motivo = motivoOrcado ?? 'realizado_indisponivel';
    itens.push(lacuna(motivoOrcado ? fonteOrcado : 'plano', row.realizado === null ? 'indisponivel' : 'parcial',
      motivo, evidencia, referencias));
  } else if (row.excesso > 0) {
    itens.push(diagnostico('excesso_observado', { fonte: 'plano', motivo: 'realizado_acima_do_orcado',
      valor: reais(row.excesso), unidade: 'BRL', evidencia: { ...evidencia, excessoCentavos: row.excesso },
      referencias: [...referencias, ...refs.evidencias(['evidencias.rows', 'evidencias.reconciliacao'])] }));
  }
  if (row.pilar === null) {
    itens.push(diagnostico('categoria_sem_pilar', { fonte: row.vinculo.origem, motivo: row.vinculo.motivo,
      evidencia: { pilar: row.pilar }, referencias: [refs.linha(['rows[].pilar', 'rows[].vinculo'])] }));
  }
  return itens;
}

const centavos = (/** @type {number|null} */ valor) => valor === null ? null : Math.round(valor * 100);

/** @param {any} projecao @param {any} refs */
function diagnosticosDaProjecao(projecao, refs) {
  const itens = [];
  const { metodo, cobertura, motivo, desvioProjetado, agendamentosPendentes, lancamentosFuturos } = projecao;
  const evidencia = { realizadoCentavos: centavos(projecao.realizadoNoCorte), orcadoCentavos: centavos(projecao.orcado),
    projetadoCentavos: centavos(projecao.projetado), desvioProjetadoCentavos: centavos(desvioProjetado),
    residualCentavos: centavos(projecao.residualCanonico ?? null) };
  const referencias = [refs.projecao(['rows[].projecao'])];
  const futuro = { agendamentosPendentesCentavos: centavos(agendamentosPendentes),
    lancamentosFuturosCentavos: centavos(lancamentosFuturos) };
  if (futuro.agendamentosPendentesCentavos !== null && futuro.lancamentosFuturosCentavos !== null) {
    const compromisso = futuro.agendamentosPendentesCentavos + futuro.lancamentosFuturosCentavos;
    if (compromisso > 0) {
      itens.push(diagnostico('compromisso_futuro', { fonte: 'projecao', motivo: 'compromissos_liquidos_positivos',
        valor: reais(compromisso), unidade: 'BRL', evidencia: futuro, referencias }));
    }
  }
  if (cobertura !== 'completa') {
    itens.push(lacuna('projecao', cobertura, motivo, evidencia, referencias));
  } else if (metodo === 'projecao_canonica' && desvioProjetado > 0) {
    itens.push(diagnostico('estouro_projetado', { fonte: 'projecao', motivo: 'projetado_acima_do_orcado',
      natureza: 'projetada', valor: desvioProjetado, unidade: 'BRL', evidencia, referencias }));
  }
  return itens;
}

/** @param {any} row @param {ReturnType<typeof baseDaConcentracao>} base @param {any} refs */
function diagnosticosDaConcentracao(row, base, refs) {
  const valor = pct(row.realizado, base.baseCentavos);
  const evidencia = { ...base, realizadoCentavos: row.realizado, limiarPct: 50 };
  const referencias = [refs.universo(['rows[].realizado', 'nextCursor'])];
  const itens = [];
  if (base.categoriasSemRealizado) {
    itens.push(lacuna('realizado_das_categorias', base.baseCentavos > 0 ? 'parcial' : 'indisponivel',
      'categorias_sem_realizado', evidencia, referencias));
  }
  if (valor !== null && valor > evidencia.limiarPct) {
    itens.push(diagnostico('concentracao_gasto', { fonte: 'realizado_das_categorias', motivo: 'maioria_do_realizado_positivo',
      cobertura: base.categoriasSemRealizado ? 'parcial' : 'completa', valor, unidade: 'percentual', evidencia, referencias }));
  }
  return itens;
}

/** @param {string} ferramenta @param {any} row @param {string} mes */
function referenciasDaCategoria(ferramenta, row, mes) {
  const args = { mes, ...(row.id ? { categoria: row.id } : {}) };
  return {
    universo: (/** @type {string[]} */ campos) => ({ ferramenta, argumentos: { mes }, campos }),
    linha: (/** @type {string[]} */ campos) => ({ ferramenta, argumentos: args, campos }),
    projecao: (/** @type {string[]} */ campos) => ({ ferramenta, argumentos: { ...args, incluirProjecao: true }, campos }),
    evidencias: (/** @type {string[]} */ campos) => row.id
      ? [{ ferramenta, argumentos: { ...args, incluirEvidencias: true }, campos }] : [],
  };
}

/** @param {any} row @param {{ferramenta: string, mes: string, projecao: any, gravados: Set<string>|null,
 * base: ReturnType<typeof baseDaConcentracao>, evidencias: any}} contexto */
function diagnosticarLinha(row, { ferramenta, mes, projecao, gravados, base, evidencias }) {
  const refs = referenciasDaCategoria(ferramenta, row, mes);
  const itens = [
    ...diagnosticosDoPlano(row, projecao, gravados, refs),
    ...diagnosticosDaProjecao(projecao, refs),
    ...diagnosticosDaConcentracao(row, base, refs),
  ];
  if (evidencias && evidencias.categoriaId === row.id && evidencias.cobertura !== 'completa') {
    itens.push(lacuna('evidencias', evidencias.cobertura, evidencias.motivo, evidencias.reconciliacao,
      refs.evidencias(['evidencias.cobertura', 'evidencias.motivo', 'evidencias.reconciliacao'])));
  }
  return itens;
}

module.exports = { baseDaConcentracao, diagnosticarLinha, CODIGOS_DIAGNOSTICO: Object.keys(CONDICOES) };
