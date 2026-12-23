'use strict';
// @ts-check
// Orçado atual contra o primeiro registro do mês (`actual/projecao-emitida-store.js`), para a
// ferramenta `analise_desvios_orcamentarios`. Leitura pura, em centavos. Só existem dois pontos, o
// registro e o orçado de agora; o que não se compara sai null com motivo, nunca zero.

const T = require('./ferramentas/comum.js');

const BASE = 'primeiro registro do mês';
const FORMATO = 1;
const ZERO_AMBIGUO = 'registrado_zero_ou_nao_gravado';
const AVISO_MEIO_DO_MES = 'Registro feito no meio do mês: revisões anteriores ao registro não aparecem.';
/** Categorias que a Projeção cria para o caixa sem categoria visível; não são do orçamento. */
const SINTETICAS = /^__forecast_/;
const CAMPOS_COMPARAVEIS = ['orcadoRegistrado', 'orcadoAtual', 'realizado', 'revisao', 'desvioAtual', 'desvioContraRegistrado'];
const CAMPOS_DA_LINHA = ['orcadoRegistrado', 'orcadoAtual', 'revisao', 'desvioContraRegistrado'];

/** Por que o registro inteiro não serve; null quando serve. @param {any} registro @param {number} ym @param {string|null} modo */
function motivoDoRegistro(registro, ym, modo) {
  if (!registro) return 'sem_registro';
  if (typeof registro.absent === 'string') return 'registro_de_ausencia';
  if (registro.formatVersion !== FORMATO) return 'versao_nao_suportada';
  if (!modo) return 'modo_indisponivel';
  if (registro.budgetMode !== modo) return 'modo_diferente';
  if (modo === 'envelope') return 'envelope_sem_orcado_no_registro';
  const indice = registro.months.indexOf(ym);
  if (indice < 0) return 'mes_fora_do_registro';
  return registro.categories.some((/** @type {any} */ c) => c.budget[indice] !== null)
    ? null : 'mes_sem_orcamento_no_registro';
}

/** Por que a linha não se compara por inteiro; null quando se compara. O zero registrado também é o
 * que sobra de orçamento não preenchido, então uma revisão a partir dele não é certa.
 * @param {any} row @param {number|null} registrado */
function motivoDaLinha(row, registrado) {
  if (!row.id) return 'categoria_sem_id';
  if (registrado === null) return 'categoria_ausente_no_registro';
  if (row.orcado === null) return row.estado === 'indisponivel' ? row.motivo : 'orcado_atual_ausente';
  if (registrado === 0 && row.orcado !== 0) return ZERO_AMBIGUO;
  return row.realizado === null ? 'realizado_indisponivel' : null;
}

/** Os campos de uma categoria; cada conta só existe com os dois lados conhecidos. @param {any} row @param {number|null} registrado @param {string|null} bloqueio */
function compararLinha(row, registrado, bloqueio) {
  const atual = row.orcado;
  const revisao = registrado === null || atual === null ? null : atual - registrado;
  const contra = registrado === null || row.realizado === null ? null : row.realizado - registrado;
  return { orcadoRegistrado: registrado, orcadoAtual: atual, revisao, desvioContraRegistrado: contra,
    motivoRevisao: bloqueio ?? motivoDaLinha(row, registrado) };
}

/** @param {any} registro */
function fonteDe(registro) {
  if (!registro) return null;
  return { emitidoEm: registro.emittedAt, asOf: registro.asOf, origem: registro.origin, versao: registro.formatVersion };
}

/** O que todo resumo declara sobre a base, com ou sem comparação. @param {any} registro */
function cabecalho(registro) {
  return { base: BASE, fonte: fonteDe(registro), aviso: registro?.origin === 'mid-month' ? AVISO_MEIO_DO_MES : null };
}

/** @param {string} motivo @param {any} [registro] */
function resumoIndisponivel(motivo, registro = null) {
  return { disponivel: false, motivo, ...cabecalho(registro), totais: null, contagens: null,
    cobertura: { parcial: true, motivo }, somenteNoRegistro: null };
}

/** Soma dos valores conhecidos; sem nenhum, null. @param {(number|null)[]} values */
function soma(values) {
  const conhecidos = values.filter(value => value !== null);
  return conhecidos.length ? conhecidos.reduce((total, value) => total + /** @type {number} */ (value), 0) : null;
}

/** Totais das categorias com os dois lados: neles a identidade fecha. `revisaoRegistradoZero` é a
 * parcela de `revisao` que parte de zero ambíguo. @param {any[]} comparaveis */
function totaisComparaveis(comparaveis) {
  return { ...Object.fromEntries(CAMPOS_COMPARAVEIS.map(campo => [campo, soma(comparaveis.map(item => item[campo]))])),
    revisaoRegistradoZero: soma(comparaveis.map(item => item.motivoRevisao === ZERO_AMBIGUO ? item.revisao : 0)) };
}

/** Categoria que o registro omite por estar toda zerada e segue sem orçado nem gasto.
 * @param {any} row @param {any} linha */
function dormente(row, linha) {
  return linha.motivoRevisao === 'categoria_ausente_no_registro' && row.orcado === 0 && row.realizado === 0;
}

/** Categorias de despesa do registro que já não têm linha no Plano. Registrado zero não tem valor a
 * perder. @param {any} registro @param {number} indice @param {any[]} rows */
function somenteNoRegistro(registro, indice, rows) {
  const atuais = new Set(rows.map(row => row.id));
  return registro.categories
    .filter((/** @type {any} */ c) => c.kind === 'expense' && !SINTETICAS.test(c.id) && !atuais.has(c.id) && c.budget[indice])
    .map((/** @type {any} */ c) => ({ id: c.id, orcadoRegistrado: c.budget[indice], motivo: 'categoria_fora_das_linhas_atuais' }));
}

/**
 * @param {{registro: any, mes: string, modo: string|null, rows: any[]}} input `rows` são as linhas de
 *   categoria do motor de desvios (centavos), antes dos filtros
 */
function compararComRegistro({ registro, mes, modo, rows }) {
  const ym = Number(mes.replace('-', ''));
  const bloqueio = motivoDoRegistro(registro, ym, modo);
  const indice = bloqueio ? -1 : registro.months.indexOf(ym);
  const gravados = new Map(bloqueio ? [] : registro.categories.map((/** @type {any} */ c) => [c.id, c.budget[indice]]));
  const linhas = new Map(rows.map(row => [row.chave, compararLinha(row, gravados.get(row.id) ?? null, bloqueio)]));
  if (bloqueio) return { ...resumoIndisponivel(bloqueio, registro), linhas };
  return { disponivel: true, motivo: null, ...cabecalho(registro), linhas,
    ...resumirComparacao(rows, linhas, somenteNoRegistro(registro, indice, rows)) };
}

/** Totais, contagens e cobertura do mês comparável.
 * @param {any[]} rows @param {Map<string, any>} linhas @param {any[]} sairam */
function resumirComparacao(rows, linhas, sairam) {
  const comparaveis = rows.map(row => ({ ...linhas.get(row.chave), realizado: row.realizado, desvioAtual: row.desvio }))
    .filter(item => CAMPOS_COMPARAVEIS.every(campo => /** @type {any} */ (item)[campo] !== null));
  const dormentes = rows.filter(row => dormente(row, linhas.get(row.chave))).length;
  const semComparacao = rows.length - comparaveis.length - dormentes;
  const ambiguas = [...linhas.values()].filter(linha => linha.motivoRevisao === ZERO_AMBIGUO).length;
  const motivo = semComparacao > 0 || sairam.length > 0 ? 'categorias_sem_comparacao'
    : ambiguas > 0 ? ZERO_AMBIGUO : null;
  return {
    totais: { orcadoRegistrado: soma([...[...linhas.values()].map(linha => linha.orcadoRegistrado),
      ...sairam.map((/** @type {any} */ c) => c.orcadoRegistrado)]), comparavel: totaisComparaveis(comparaveis) },
    contagens: { categorias: rows.length, comparaveis: comparaveis.length, semComparacao,
      registradoZeroOuNaoGravado: ambiguas, ausentesSemMovimento: dormentes, somenteNoRegistro: sairam.length },
    cobertura: { parcial: motivo !== null, motivo }, somenteNoRegistro: sairam };
}

/** Lê a fonte; falha vira motivo, sem o detalhe do erro. @param {any} sources @param {string} mes */
async function lerRegistro(sources, mes) {
  try {
    const leitura = await sources.primeiroRegistroDoMes(mes);
    return leitura.estado === 'ok' ? { registro: leitura.registro, falha: null } : { registro: null, falha: leitura.motivo };
  } catch {
    return { registro: null, falha: 'fonte_indisponivel' };
  }
}

/** @param {any} linha em centavos */
function publicarLinha(linha) {
  return { ...linha, ...Object.fromEntries(CAMPOS_DA_LINHA.map(campo => [campo, T.reais(linha[campo])])) };
}

/** @param {any} totais */
function publicarTotais(totais) {
  return { orcadoRegistrado: T.reais(totais.orcadoRegistrado),
    comparavel: Object.fromEntries(Object.entries(totais.comparavel).map(([campo, valor]) => [campo, T.reais(valor)])) };
}

/**
 * O bloco da ferramenta: campos por chave de linha e o resumo, em reais.
 * @param {any} sources @param {{mes: string, modo: string|null}} escopo @param {any[]} rows
 */
async function revisarOrcamento(sources, { mes, modo }, rows) {
  const { registro, falha } = await lerRegistro(sources, mes);
  const comparacao = compararComRegistro({ registro, mes, modo, rows });
  const { linhas, ...resumo } = falha
    ? { ...resumoIndisponivel(falha), linhas: new Map(rows.map(row => [row.chave, compararLinha(row, null, falha)])) }
    : comparacao;
  return { linhas: new Map([...linhas].map(([chave, linha]) => [chave, publicarLinha(linha)])),
    resumo: { ...resumo, totais: resumo.totais && publicarTotais(resumo.totais),
      somenteNoRegistro: resumo.somenteNoRegistro
        && resumo.somenteNoRegistro.map((/** @type {any} */ c) => ({ ...c, orcadoRegistrado: T.reais(c.orcadoRegistrado) })) } };
}

module.exports = { compararComRegistro, revisarOrcamento, resumoIndisponivel };
