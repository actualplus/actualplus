'use strict';
// @ts-check
// Captura da fotografia do mês anterior. Só o mês imediatamente anterior, a partir do dia
// 10 no fuso do app; nunca reconstrói mês mais antigo nem regrava fotografia.

const crypto = require('node:crypto');
const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { errMsg } = require('../lib/utils.js');
const { resolverOrcamento, identidadeDoOrcamento } = require('./orcamento-auditoria.js');
const { fechamentoStore } = require('./fechamento-mes-store.js');

/** Dia do mês corrente a partir do qual o mês anterior é fotografado. */
const DIA_CAPTURA = 10;
/** Sobe quando a forma da fotografia muda. */
const VERSAO_FORMATO = 2;

/** @typedef {import('./fechamento-mes-leitura.js').Linha} Linha
 * @typedef {import('./fechamento-mes-leitura.js').Categoria} Categoria */

/** @param {Date} agora @returns {{mes: string, origem: 'regular'|'tardia'}|null} */
function planejarCaptura(agora) {
  const [ano, mes, dia] = dates.isoDateBRT(agora).split('-').map(Number);
  if (dia < DIA_CAPTURA) return null;
  const anterior = mes === 1 ? [ano - 1, 12] : [ano, mes - 1];
  return { mes: `${anterior[0]}-${String(anterior[1]).padStart(2, '0')}`,
    origem: dia === DIA_CAPTURA ? 'regular' : 'tardia' };
}

/** Totais líquidos, positivos no caso comum: despesa é o negado da soma do razão.
 * @param {Linha[]} linhas */
function totaisDe(linhas) {
  const totais = { receita: 0, despesa: 0 };
  for (const linha of linhas) {
    if (linha.tipo === 'receita') totais.receita += linha.valor;
    else totais.despesa -= linha.valor;
  }
  return totais;
}

/** Depende só do conteúdo das linhas e da configuração, nunca da ordem nem do instante.
 * @param {Linha[]} linhas @param {Categoria[]} configuracao @returns {string} */
function impressaoDigital(linhas, configuracao) {
  const canonico = linhas.map(linha => JSON.stringify([linha.id, linha.data, linha.contaId,
    linha.categoriaOrigemId, linha.categoriaId, linha.grupoId, linha.tipo, linha.valor]))
    .sort();
  const categorias = configuracao.map(item => JSON.stringify([item.id, item.categoriaId,
    item.grupoId, item.receita, item.transferencia])).sort();
  return crypto.createHash('sha256')
    .update([VERSAO_FORMATO, ...canonico, 'categorias', ...categorias].join('\n'))
    .digest('hex');
}

/** @param {string} mes @returns {string} último dia do mês, YYYY-MM-DD */
function fimDoMes(mes) {
  const [ano, numero] = mes.split('-').map(Number);
  return dates.isoDate(new Date(ano, numero, 0));
}

/**
 * Fotografa o mês anterior, uma vez. Mês já gravado não relê o razão; leitura que falha não
 * grava nada e o ciclo seguinte tenta de novo.
 * @param {{agora: Date, orcamento: string,
 *   ler: (mes: string) => {linhas: Linha[], configuracao: Categoria[]},
 *   store?: ReturnType<import('./fechamento-mes-store.js')['createFechamentoStore']>}} input
 * @returns {{status: 'too_early'} | {status: 'kept'|'recorded', mes: string}
 *   | {status: 'failed', mes: string, motivo: string}}
 */
function capturarFechamento({ agora, orcamento, ler, store = fechamentoStore }) {
  const plano = planejarCaptura(agora);
  if (!plano) return { status: 'too_early' };
  const { mes, origem } = plano;
  if (store.consultar(orcamento, mes)) return { status: 'kept', mes };
  /** @type {ReturnType<typeof ler>} */
  let conteudo;
  try { conteudo = ler(mes); }
  catch (error) { return { status: 'failed', mes, motivo: errMsg(error) }; }
  const gravou = store.gravar({ orcamento, mes, versaoFormato: VERSAO_FORMATO,
    capturadoEm: agora.toISOString(), dataCorte: fimDoMes(mes), origem,
    ...totaisDe(conteudo.linhas),
    impressao: impressaoDigital(conteudo.linhas, conteudo.configuracao) }, conteudo);
  return { status: gravou ? 'recorded' : 'kept', mes };
}

/** A captura com o orçamento configurado e o banco local do Actual. */
function capturarFechamentoDoApp(agora = new Date()) {
  const { ambiguo } = resolverOrcamento(config.actualBudget);
  const plano = planejarCaptura(agora);
  if (ambiguo && plano) {
    return { status: /** @type {const} */ ('failed'), mes: plano.mes,
      motivo: 'há mais de um orçamento com o mesmo nome' };
  }
  return capturarFechamento({ agora, orcamento: identidadeDoOrcamento(config.actualBudget),
    ler: mes => require('./db.js').withDb(db =>
      require('./fechamento-mes-leitura.js').lerFotografia(db, mes)) });
}

module.exports = {
  DIA_CAPTURA, planejarCaptura, totaisDe, impressaoDigital, capturarFechamento,
  capturarFechamentoDoApp,
};
