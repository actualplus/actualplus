'use strict';
// @ts-check

const { addMonths } = require('../lib/dates.js');
const { eligibleRows, cutDate } = require('./mcp-desvios.js');

/** @param {() => any} read */
async function ler(read) {
  try { return await read(); }
  catch { return null; }
}

/** @param {any} sources @param {string} mes @param {string|null} modo @param {any[]} rows */
async function gravadosNoMes(sources, mes, modo, rows) {
  if (!modo || !rows.some(row => row.id)) return null;
  return ler(() => sources.valoresOrcamentosGravados(mes, modo));
}

/** @param {Map<string, number|null>|null} gravados @param {string} id @param {number|null} orcado */
function motivoDoOrcamento(gravados, id, orcado) {
  const valor = gravados?.get(id);
  if (valor === null) return 'orcamento_inconsistente';
  if (orcado !== 0) return null;
  if (!gravados) return 'orcamento_nao_verificavel';
  if (valor === undefined) return 'orcamento_ausente';
  return valor === 0 ? null : 'orcamento_inconsistente';
}

/** @param {any} row @param {Map<string, number|null>|null} gravados @param {string|null} [motivo] */
function valores(row, gravados, motivo = null) {
  if (motivo || !row) return { orcado: null, realizado: motivo === 'snapshot_indisponivel' ? row?.realizado ?? null : null,
    desvio: null, motivo: motivo ?? 'categoria_ausente' };
  const { orcado, realizado, desvio, id } = row;
  const motivoOrcamento = motivoDoOrcamento(gravados, id, orcado);
  if (motivoOrcamento) return { orcado: null, realizado, desvio: null, motivo: motivoOrcamento };
  return { orcado, realizado, desvio, motivo: desvio === null ? row.motivo : null };
}

/** @param {any} sources @param {string} mes @param {string} hoje @param {string|null} modo */
async function lerMes(sources, mes, hoje, modo) {
  const data = await ler(() => sources.plano(mes, { incluirZerosOmitidos: true }));
  const corte = cutDate(mes, data?.regime, hoje);
  const modoLido = data?.budgetSemantics?.mode ?? data?.allocation?.budgetMode ?? null;
  const motivo = !data ? 'fonte_historica_indisponivel'
    : !data.expenses ? 'mes_sem_plano_calculado'
    : data.regime !== 'closed' ? 'mes_historico_nao_fechado'
    : !modo || !modoLido ? 'modo_indisponivel'
    : modoLido !== modo ? 'modo_incompativel' : null;
  const rows = motivo ? [] : eligibleRows(data);
  const snapshotIndisponivel = data?.budgetSemantics?.beforeEnvelopeStart === true;
  const omitidas = !motivo && modoLido === 'envelope' && data.budgetSemantics?.available === true
    ? (data.zerosOmitidosEnvelope ?? []).map(row => ({ ...row, orcado: 0, realizado: 0, desvio: 0 })) : [];
  const gravados = snapshotIndisponivel ? null : await gravadosNoMes(sources, mes, modo, [...rows, ...omitidas]);
  const categorias = new Map(rows.filter(row => row.id).map(row => [row.id, row]));
  for (const row of omitidas) {
    if (row.id && !categorias.has(row.id)) categorias.set(row.id, row);
  }
  return { mes, corte, modo: modoLido, motivo, snapshotIndisponivel, gravados, categorias };
}

/** @param {any} linha @param {any} filtros @param {Awaited<ReturnType<typeof lerMes>>} leitura */
function referencia(linha, filtros, { mes, corte, modo, motivo, snapshotIndisponivel, gravados, categorias }) {
  const row = categorias.get(linha.id);
  const foraDoEscopo = row && ((filtros.grupo !== undefined && row.grupoId !== filtros.grupo)
    || (filtros.pilar !== undefined && (row.pilar ?? 'sem_pilar') !== filtros.pilar));
  const falta = motivo ?? (!linha.id ? 'categoria_sem_id' : foraDoEscopo ? 'categoria_fora_do_escopo'
    : snapshotIndisponivel ? 'snapshot_indisponivel' : null);
  return { mes, corte, modo, ...valores(row, gravados, falta) };
}

const emReais = (/** @type {number|null} */ centavos) => centavos === null ? null : centavos / 100;

/** @param {ReturnType<typeof referencia>} ref */
function publicarReferencia(ref) {
  return { ...ref, orcado: emReais(ref.orcado), realizado: emReais(ref.realizado), desvio: emReais(ref.desvio) };
}

/** @param {any} atual @param {number|null} desvio @param {string|null} motivo */
function diferenca(atual, desvio, motivo) {
  const motivoDiferenca = motivo ?? atual.motivo;
  return { diferenca: motivoDiferenca ? null : emReais(atual.desvio - desvio), motivoDiferenca };
}

/** @param {ReturnType<typeof referencia>[]} refs @param {any} atual */
function resumirTrimestre(refs, atual) {
  const amostra = refs.filter(ref => ref.desvio !== null);
  const desvios = amostra.map(ref => ref.desvio).sort((a, b) => a - b);
  const motivo = desvios.length === refs.length ? null : 'amostra_incompleta';
  const soma = desvios.reduce((total, desvio) => total + desvio, 0);
  const mediana = motivo ? null : desvios[1];
  const deltaMedia = diferenca(atual, soma / 3, motivo);
  const deltaMediana = diferenca(atual, mediana, motivo);
  return { amostra: amostra.map(ref => ref.mes), meses: refs.map(publicarReferencia), motivo,
    media: motivo ? null : soma / 300, mediana: emReais(mediana),
    diferencaMedia: deltaMedia.diferenca, diferencaMediana: deltaMediana.diferenca, motivoDiferenca: deltaMedia.motivoDiferenca };
}

/** @param {any} sources @param {any} data @param {any} escopo @param {string} hoje @param {any[]} rows */
async function compararHistorico(sources, data, escopo, hoje, rows) {
  const { mes, modo, corte, filtros } = escopo;
  const [anterior, segundo, terceiro, anoAnterior] = [1, 2, 3, 12].map(n => addMonths(`${mes}-01`, -n).slice(0, 7));
  const resumo = { fonte: 'plano', moeda: escopo.moeda, corte, janela: { inicio: terceiro, fim: anterior } };
  const linhas = new Map();
  if (!rows.length) return { resumo, linhas };
  const [m1, m2, m3, ano, gravados] = await Promise.all([
    lerMes(sources, anterior, hoje, modo), lerMes(sources, segundo, hoje, modo),
    lerMes(sources, terceiro, hoje, modo), lerMes(sources, anoAnterior, hoje, modo),
    gravadosNoMes(sources, mes, modo, rows),
  ]);
  for (const row of rows) {
    const bloqueio = data.regime !== 'closed' ? 'dias_equivalentes_indisponiveis'
      : data.budgetSemantics?.beforeEnvelopeStart ? 'snapshot_indisponivel' : null;
    const atual = valores(row, gravados, bloqueio);
    const refs = [m1, m2, m3, ano].map(leitura => referencia(row, filtros, leitura));
    const comparar = (/** @type {ReturnType<typeof referencia>} */ ref) => ({
      ...publicarReferencia(ref), ...diferenca(atual, ref.desvio, ref.motivo),
    });
    linhas.set(row.chave, { mesAnterior: comparar(refs[0]), anoAnterior: comparar(refs[3]),
      trimestre: resumirTrimestre(refs.slice(0, 3), atual) });
  }
  return { resumo, linhas };
}

module.exports = { compararHistorico };
