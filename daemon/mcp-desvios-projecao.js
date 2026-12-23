'use strict';
// @ts-check

const { reais } = require('./ferramentas/comum.js');

const ZERO = Object.freeze({ agendamentosPendentes: 0, lancamentosFuturos: 0, estimativaRestante: 0 });
const UNKNOWN = Object.freeze({ agendamentosPendentes: null, lancamentosFuturos: null, estimativaRestante: null });

/** @param {any} row @param {any} context */
function componentes(row, { closed, source, motivoFonte }) {
  if (closed) return { ...ZERO, motivo: row.realizado === null ? 'realizado_indisponivel' : null };
  const entry = row.id && Object.hasOwn(source?.porCategoria ?? {}, row.id) ? source.porCategoria[row.id] : null;
  if (!entry) return { ...UNKNOWN, motivo: motivoFonte ?? (row.id ? 'categoria_sem_projecao' : 'categoria_sem_id') };
  const motivo = row.realizado === null ? 'realizado_indisponivel'
    : entry.realizadoNoCorte !== row.realizado ? 'realizado_diverge_do_plano' : entry.motivo;
  return { agendamentosPendentes: entry.agendamentosPendentes, lancamentosFuturos: entry.lancamentosFuturos,
    estimativaRestante: motivo ? null : entry.estimativaRestante, motivo, canonico: entry.projetadoCanonico };
}

/** @param {any} row @param {any} context */
function projetarLinha(row, context) {
  const { gravados, referencia, closed } = context;
  // O Plano normaliza orçamento ausente em zero. Só publica zero comprovado
  // como base da projeção, sem mudar a semântica dos campos legados.
  const orcado = row.orcado === 0 && !gravados?.has(row.id) ? null : row.orcado;
  const { agendamentosPendentes, lancamentosFuturos, estimativaRestante, motivo, canonico } = componentes(row, context);
  const projetado = row.realizado === null || agendamentosPendentes === null || lancamentosFuturos === null
    ? null : row.realizado + agendamentosPendentes + lancamentosFuturos + (estimativaRestante ?? 0);
  const motivoOrcado = row.motivo === 'snapshot_indisponivel' ? row.motivo
    : row.orcado === 0 && (!gravados || !row.id) ? 'orcamento_nao_verificavel' : 'orcamento_ausente';
  const cobertura = projetado === null ? 'indisponivel' : motivo || orcado === null ? 'parcial' : 'completa';
  return { orcado: reais(orcado), realizadoNoCorte: reais(row.realizado), agendamentosPendentes: reais(agendamentosPendentes),
    lancamentosFuturos: reais(lancamentosFuturos), estimativaRestante: reais(estimativaRestante), projetado: reais(projetado),
    desvioProjetado: projetado === null || orcado === null ? null : reais(projetado - orcado),
    ...(motivo && canonico != null && projetado !== null ? { residualCanonico: reais(canonico - projetado) } : {}),
    referencia, metodo: closed ? 'realizado_mes_fechado' : 'projecao_canonica', cobertura,
    motivo: motivo ?? (orcado === null ? motivoOrcado : null) };
}

/** @param {any} source @param {any[]} universe */
function foraDasLinhas(source, universe) {
  if (!source) return { valor: null, categorias: null };
  const ids = new Set(universe.map(row => row.id));
  const entries = Object.entries(source.porCategoria)
    .filter(([id, /** @type {any} */ entry]) => !ids.has(id) && entry.projetadoCanonico !== 0);
  const total = entries.reduce((sum, [, /** @type {any} */ entry]) => sum + entry.projetadoCanonico, 0);
  return { valor: reais(total), categorias: entries.length };
}

/** @param {() => any} read */
async function lerFonte(read) {
  try { return await read(); }
  catch { return null; }
}

/** @param {any} sources @param {any[]} universe @param {{mes: string, corte: string, modo: string|null}} scope @param {string} regime */
async function projetarDesvios(sources, universe, { mes, corte: referencia, modo }, regime) {
  const closed = regime === 'closed';
  const [raw, gravados] = await Promise.all([
    closed ? null : lerFonte(() => sources.projecaoDesvios()),
    modo && universe.some(row => row.orcado === 0 && row.id)
      ? lerFonte(() => sources.orcamentosGravados(mes, modo)) : null,
  ]);
  const source = raw?.referencia === referencia && raw?.porCategoria ? raw : null;
  const motivoFonte = closed || source ? null : raw ? 'referencia_da_projecao_incompativel' : 'fonte_da_projecao_indisponivel';
  const context = { closed, source, motivoFonte, gravados, referencia };
  const linhas = new Map(universe.map(row => [row.chave, projetarLinha(row, context)]));
  const incompletas = [...linhas.values()].filter(row => row.cobertura !== 'completa').length;
  const fora = closed ? { valor: 0, categorias: 0 } : foraDasLinhas(source, universe);
  const semCategoria = closed ? 0 : reais(source?.semCategoria);
  const semAtribuicao = Boolean(source?.temParcelaSemCategoria || semCategoria || fora.categorias);
  const cobertura = motivoFonte ? 'indisponivel' : incompletas || semAtribuicao ? 'parcial' : 'completa';
  const resumo = { referencia, metodo: closed ? 'realizado_mes_fechado' : 'projecao_canonica',
    cobertura, motivo: motivoFonte ?? (semAtribuicao ? 'parcelas_fora_das_linhas' : incompletas ? 'linhas_incompletas' : null),
    semCategoria, foraDasLinhas: fora, linhasIncompletas: incompletas };
  return { resumo, linhas, gravados };
}

module.exports = { projetarDesvios };
