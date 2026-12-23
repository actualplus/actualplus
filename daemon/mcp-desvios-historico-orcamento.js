'use strict';
// @ts-check
// Mudanças observadas do orçamento no mês (`actual/orcamento-historico-store.js`), para a ferramenta
// `analise_desvios_orcamentarios`. Leitura pura, em centavos; reais só na saída. O que não se sabe
// sai null com motivo, nunca zero.

const T = require('./ferramentas/comum.js');
const { isoDateBRT } = require('../lib/dates.js');

const LIMITE_REVISOES = 10;
const LIMITE_SEM_LINHA = 20;
const AVISO = 'O primeiro valor observado não é o orçamento original nem o aprovado. A data é a da '
  + 'observação, não a da edição, e mudanças entre duas observações aparecem como uma.';

/** Valores observados em ordem. Série cuja primeira gravação é uma alteração começou ausente.
 * @param {any[]} registros */
function observacoes(registros) {
  return registros[0].origem === 'inicial' ? registros : [{ valor: null }, ...registros];
}

/** Mudanças de valor; de ausente para zero não muda o valor. @param {any[]} pontos */
function mudancasDe(pontos) {
  return pontos.slice(1).map((ponto, i) => {
    const anterior = pontos[i].valor;
    const diferenca = anterior === null || ponto.valor === null ? null : ponto.valor - anterior;
    return { observadoEm: ponto.observadoEm, valorAnterior: anterior, valorNovo: ponto.valor,
      diferenca, motivoDiferenca: diferenca === null ? 'valor_ausente' : null };
  }).filter(m => !(m.valorAnterior === null && m.valorNovo === 0));
}

/** Só há divergência entre dois valores; o 0 do Plano não distingue a ausência.
 * @param {any} row @param {number|null} registrado */
function divergenciaDe(row, registrado) {
  if (row.orcado === registrado) return null;
  if (row.orcado === null) return 'orcado_atual_indisponivel';
  return registrado === null && row.orcado === 0
    ? 'registrado_ausente_no_plano_zero' : 'valor_registrado_difere_do_atual';
}

/** A categoria sem série: nada se afirma. @param {any} row @param {string} motivo */
function semHistorico(row, motivo) {
  return { primeiroValor: null, valorRegistrado: null, orcadoAtual: row.orcado, mudancas: null,
    revisoes: [], revisoesOmitidas: null, motivo, motivoDivergencia: null };
}

/** @param {any} row @param {any[]|undefined} registros */
function historicoDaLinha(row, registros) {
  if (!row.id) return semHistorico(row, 'categoria_sem_id');
  if (!registros) return semHistorico(row, 'sem_registro_da_categoria');
  const pontos = observacoes(registros);
  const mudancas = mudancasDe(pontos);
  const registrado = pontos[pontos.length - 1].valor;
  return { primeiroValor: pontos[0].valor, valorRegistrado: registrado, orcadoAtual: row.orcado,
    mudancas: mudancas.length, revisoes: mudancas.slice(-LIMITE_REVISOES),
    revisoesOmitidas: Math.max(0, mudancas.length - LIMITE_REVISOES), motivo: null,
    motivoDivergencia: divergenciaDe(row, registrado) };
}

/** @param {any} linha */
const comparavel = linha => linha.primeiroValor !== null && linha.valorRegistrado !== null;

/** Categorias visíveis que o Plano omite do Envelope por estarem zeradas e que têm série.
 * @param {any} data @param {Map<string, any[]>} series */
function zeradasOmitidas(data, series) {
  return (data.zerosOmitidosEnvelope ?? [])
    .filter((/** @type {any} */ row) => series.has(row.id))
    .map((/** @type {any} */ row) => ({ id: row.id, orcado: 0 }));
}

/** Despesa da série, com valor, que o Plano não lista nem omite por zero: excluídas e, fora das
 * somas, as ocultas e demais. Receita não é desta ferramenta; sem cadastro, o tipo é desconhecido.
 * @param {any} leitura @param {Set<string>} noPlano */
function foraDoPlano(leitura, noPlano) {
  const cadastro = new Map(leitura.cadastro.map((/** @type {any} */ c) => [c.id, c]));
  let excluidas = 0;
  const fora = [];
  for (const { categoriaId, revisoes } of leitura.categorias) {
    if (noPlano.has(categoriaId) || !revisoes.some((/** @type {any} */ r) => r.valor)) continue;
    const categoria = cadastro.get(categoriaId);
    if (categoria?.receita) continue;
    if (!categoria || categoria.excluida) excluidas++;
    else fora.push(historicoDaLinha({ id: categoriaId, orcado: null }, revisoes));
  }
  const mudaram = fora.filter(linha => linha.mudancas > 0);
  const comparaveis = mudaram.filter(comparavel);
  return { soma: somaDasDiferencas(comparaveis), contagens: { excluidas, foraDasLinhas: fora.length,
    foraDasLinhasComMudanca: mudaram.length,
    foraDasLinhasSemComparacao: mudaram.length - comparaveis.length } };
}

/** As que mudaram e não têm linha, em reais. @param {any[]} omitidas @param {any[]} linhas */
function semLinhaQueMudaram(omitidas, linhas) {
  const mudaram = linhas.flatMap((linha, i) => linha.mudancas > 0
    ? [{ categoriaId: omitidas[i].id, primeiroValor: T.reais(linha.primeiroValor),
      valorRegistrado: T.reais(linha.valorRegistrado), mudancas: linha.mudancas }] : []);
  return { mudaramSemLinha: mudaram.slice(0, LIMITE_SEM_LINHA),
    mudaramSemLinhaOmitidas: Math.max(0, mudaram.length - LIMITE_SEM_LINHA) };
}

/** @param {any[]} linhas @param {Record<string, number>} fora */
function contar(linhas, fora) {
  const comRegistro = linhas.filter(linha => linha.motivo === null);
  const comparaveis = comRegistro.filter(comparavel);
  const com = (/** @type {string} */ motivo) =>
    linhas.filter(linha => linha.motivoDivergencia === motivo).length;
  return { comparaveis, contagens: { categorias: linhas.length,
    comMudanca: comRegistro.filter(linha => linha.mudancas > 0).length,
    comparaveis: comparaveis.length, semComparacao: comRegistro.length - comparaveis.length,
    semRegistro: linhas.length - comRegistro.length,
    divergentes: com('valor_registrado_difere_do_atual'),
    orcadoAtualIndisponivel: com('orcado_atual_indisponivel'), ...fora } };
}

/** @param {string} inicio @param {string} mes @param {any} contagens */
function coberturaDe(inicio, mes, contagens) {
  const motivos = [
    isoDateBRT(new Date(inicio)) > `${mes}-01` && 'captura_apos_inicio_do_mes',
    contagens.semRegistro > 0 && 'categorias_sem_registro',
    contagens.semComparacao > 0 && 'categorias_sem_comparacao',
    contagens.foraDasLinhas > 0 && 'categorias_fora_das_linhas',
  ].filter(Boolean);
  return { parcial: motivos.length > 0, motivo: motivos[0] ?? null, motivos };
}

/** @param {string} motivo @param {string|null} modo @param {string|null} [inicioCaptura] */
function resumoSemHistorico(motivo, modo, inicioCaptura = null) {
  return { disponivel: false, motivo, inicioCaptura, modo, moeda: 'BRL', aviso: AVISO,
    contagens: null, somaDasDiferencas: null, somaDasDiferencasForaDasLinhas: null,
    mudaramSemLinha: null, mudaramSemLinhaOmitidas: null,
    cobertura: { parcial: true, motivo, motivos: [motivo] } };
}

/** Lê a fonte; falha vira motivo, sem o detalhe do erro.
 * @param {any} sources @param {string} mes @param {string|null} modo */
async function lerHistorico(sources, mes, modo) {
  if (!modo) return { estado: 'unavailable', motivo: 'modo_indisponivel' };
  try {
    return await sources.historicoDoOrcamento(mes, modo);
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel' };
  }
}

/** @param {any} leitura @returns {string|null} por que o mês não tem histórico */
function bloqueioDe(leitura) {
  if (leitura.estado !== 'ok') return leitura.motivo;
  if (!leitura.primeiraCaptura) return 'sem_captura';
  return leitura.categorias.length ? null : 'mes_sem_registro';
}

/** @param {any} linha em centavos */
function publicarLinha(linha) {
  return { ...linha, primeiroValor: T.reais(linha.primeiroValor),
    valorRegistrado: T.reais(linha.valorRegistrado), orcadoAtual: T.reais(linha.orcadoAtual),
    revisoes: linha.revisoes.map((/** @type {any} */ r) => ({ ...r,
      valorAnterior: T.reais(r.valorAnterior), valorNovo: T.reais(r.valorNovo),
      diferenca: T.reais(r.diferenca) })) };
}

/** @param {any[]} comparaveis @returns {number|null} em centavos */
function somaDasDiferencas(comparaveis) {
  return comparaveis.length
    ? comparaveis.reduce((total, l) => total + l.valorRegistrado - l.primeiroValor, 0) : null;
}

/** O resumo de um mês com série, sobre as linhas do Plano e as zeradas que ele omite.
 * @param {any} leitura @param {any} data @param {{mes: string, modo: string|null}} escopo
 * @param {{rows: any[], linhas: any[], series: Map<string, any[]>}} universo */
function resumoDoMes(leitura, data, { mes, modo }, { rows, linhas, series }) {
  const omitidas = zeradasOmitidas(data, series);
  const semLinha = omitidas.map((/** @type {any} */ row) =>
    historicoDaLinha(row, series.get(row.id)));
  const fora = foraDoPlano(leitura, new Set([...rows, ...omitidas].map(row => row.id)));
  const { comparaveis, contagens } = contar([...linhas, ...semLinha], fora.contagens);
  return { disponivel: true, motivo: null, inicioCaptura: leitura.primeiraCaptura, modo,
    moeda: 'BRL', aviso: AVISO, contagens,
    somaDasDiferencas: T.reais(somaDasDiferencas(comparaveis)),
    somaDasDiferencasForaDasLinhas: T.reais(fora.soma),
    ...semLinhaQueMudaram(omitidas, semLinha),
    cobertura: coberturaDe(leitura.primeiraCaptura, mes, contagens) };
}

/**
 * O bloco da ferramenta: o histórico por chave de linha e o resumo, em reais. Antes do início do
 * Envelope o Plano lê sem alocação e a série guarda o valor gravado: não se comparam.
 * @param {any} sources @param {{mes: string, modo: string|null}} escopo @param {any} data o Plano
 * @param {any[]} rows linhas de categoria do motor de desvios (centavos), antes dos filtros
 */
async function historicoDoMes(sources, escopo, data, rows) {
  const { mes, modo } = escopo;
  const leitura = data.budgetSemantics?.beforeEnvelopeStart === true
    ? { estado: 'unavailable', motivo: 'mes_anterior_ao_envelope' }
    : await lerHistorico(sources, mes, modo);
  const bloqueio = bloqueioDe(leitura);
  const series = new Map(bloqueio ? []
    : leitura.categorias.map((/** @type {any} */ c) => [c.categoriaId, c.revisoes]));
  const linhas = rows.map(row => bloqueio
    ? semHistorico(row, bloqueio) : historicoDaLinha(row, series.get(row.id)));
  const porChave = new Map(rows.map((row, i) => [row.chave, publicarLinha(linhas[i])]));
  return { linhas: porChave, resumo: bloqueio
    ? resumoSemHistorico(bloqueio, modo, leitura.primeiraCaptura ?? null)
    : resumoDoMes(leitura, data, escopo, { rows, linhas, series }) };
}

const MONEY = { type: ['number', 'null'] };
const TEXTO = { type: ['string', 'null'] };
const COUNT = { type: ['integer', 'null'] };
const INTEIRO = { type: 'integer' };
const CONTAGENS = ['categorias', 'comMudanca', 'comparaveis', 'semComparacao', 'semRegistro',
  'divergentes', 'orcadoAtualIndisponivel', 'excluidas', 'foraDasLinhas', 'foraDasLinhasComMudanca',
  'foraDasLinhasSemComparacao'];

const SCHEMA_LINHA = { type: 'object', properties: {
  primeiroValor: MONEY, valorRegistrado: MONEY, orcadoAtual: MONEY, mudancas: COUNT,
  revisoes: { type: 'array', items: { type: 'object', properties: {
    observadoEm: { type: 'string' }, valorAnterior: MONEY, valorNovo: MONEY, diferenca: MONEY,
    motivoDiferenca: TEXTO } } },
  revisoesOmitidas: COUNT, motivo: TEXTO, motivoDivergencia: TEXTO } };

const SCHEMA_RESUMO = { type: 'object', properties: {
  disponivel: { type: 'boolean' }, motivo: TEXTO, inicioCaptura: TEXTO, modo: TEXTO,
  moeda: { const: 'BRL' }, aviso: { type: 'string' }, somaDasDiferencas: MONEY,
  contagens: { type: ['object', 'null'],
    properties: Object.fromEntries(CONTAGENS.map(nome => [nome, INTEIRO])) },
  somaDasDiferencasForaDasLinhas: MONEY, mudaramSemLinhaOmitidas: COUNT,
  mudaramSemLinha: { type: ['array', 'null'], items: { type: 'object', properties: {
    categoriaId: { type: 'string' }, primeiroValor: MONEY, valorRegistrado: MONEY,
    mudancas: INTEIRO } } },
  cobertura: { type: 'object', properties: { parcial: { type: 'boolean' }, motivo: TEXTO,
    motivos: { type: 'array', items: { type: 'string' } } } } } };

module.exports = { historicoDoMes, resumoSemHistorico, SCHEMA_LINHA, SCHEMA_RESUMO };
