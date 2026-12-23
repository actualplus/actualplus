'use strict';
// @ts-check
// Registro das mudanças observadas no orçamento. O orçamento também é editado fora do Actual+,
// então a captura compara o que leu com o último registrado em vez de interceptar a escrita.
// Leitura que falha não vira mudança: nada é gravado e o ciclo seguinte tenta de novo.

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/config.js');
const { errMsg } = require('../lib/utils.js');
const { readBudgetMode, budgetTableForMode } = require('./budget-semantics.js');
const { resolverOrcamento, identidadeDoOrcamento } = require('./orcamento-auditoria.js');
const { corteFiscal } = require('./retencao-auditoria.js');
const { historicoStore } = require('./orcamento-historico-store.js');

/** @typedef {import('./orcamento-historico-store.js').Par} Par
 * @typedef {import('./orcamento-historico-store.js').Revisao} Revisao
 * @typedef {import('./orcamento-historico-store.js').Estado} Estado
 * @typedef {{month: unknown, category: string, amount: unknown}} Linha
 * @typedef {{pares: Map<string, Par>, ambiguos: Set<string>}} Leitura */

/** @param {string} mes @param {string} categoriaId */
const chave = (mes, categoriaId) => JSON.stringify([mes, categoriaId]);

/** @param {Linha} row
 * @returns {Par} mês em YYYY-MM e valor em centavos, com `null` ainda ausente */
function parDe({ month, category, amount }) {
  const onde = `(mês ${String(month)}, categoria ${category})`;
  const partes = /^(\d{4})(0[1-9]|1[0-2])$/.exec(String(month));
  if (!partes) throw new TypeError(`mês de orçamento inválido ${onde}`);
  if (amount !== null && !Number.isSafeInteger(amount)) {
    throw new TypeError(`valor de orçamento não é inteiro ${onde}`);
  }
  return { mes: `${partes[1]}-${partes[2]}`, categoriaId: category,
    valor: /** @type {number|null} */ (amount) };
}

/**
 * Lê a tabela do modo, todos os meses. Linha sem mês ou categoria é ignorada, como no motor do
 * Actual. O motor não ordena linhas repetidas do mesmo par: valores iguais valem um, valores
 * diferentes não têm vencedor e o par fica de fora.
 * @param {import('better-sqlite3').Database} db
 * @param {import('./orcamento-historico-store.js').Modo} modo
 * @returns {Leitura}
 */
function lerOrcamento(db, modo) {
  const rows = /** @type {{month: unknown, category: string|null, amount: unknown}[]} */ (
    db.prepare(`SELECT month, category, amount FROM ${budgetTableForMode(modo)}`).all());
  /** @type {Leitura} */
  const leitura = { pares: new Map(), ambiguos: new Set() };
  for (const row of rows) {
    if (!row.month || !row.category) continue;
    const par = parDe(/** @type {Linha} */ (row));
    const id = chave(par.mes, par.categoriaId);
    const anterior = leitura.pares.get(id);
    if (anterior && anterior.valor !== par.valor) leitura.ambiguos.add(id);
    leitura.pares.set(id, par);
  }
  for (const id of leitura.ambiguos) leitura.pares.delete(id);
  return leitura;
}

/** Par sem registro: inicial na primeira captura da série; depois, mudança a partir de nulo.
 * @param {Par} par @param {Par|undefined} anterior @param {boolean} iniciada
 * @returns {Revisao[]} */
function revisaoDoPar(par, anterior, iniciada) {
  if (!anterior && !iniciada) return [{ ...par, origem: 'inicial' }];
  const antes = anterior ? anterior.valor : null;
  return antes === par.valor ? [] : [{ ...par, origem: 'alteracao' }];
}

/**
 * Mês com prazo fiscal vencido fica fora, para o expurgo não ser desfeito pela captura.
 * @param {Leitura} leitura @param {Estado} estado @param {string} mesMinimo
 * @returns {Revisao[]}
 */
function compararOrcamento({ pares, ambiguos }, { iniciada, ultimos }, mesMinimo) {
  const anteriores = new Map(ultimos.map(par => [chave(par.mes, par.categoriaId), par]));
  const presentes = [...pares].flatMap(([id, par]) =>
    revisaoDoPar(par, anteriores.get(id), iniciada));
  const sumidos = [...anteriores]
    .filter(([id, par]) => par.valor !== null && !pares.has(id) && !ambiguos.has(id))
    .map(([, par]) => /** @type {Revisao} */ ({ ...par, valor: null, origem: 'alteracao' }));
  return [...presentes, ...sumidos].filter(revisao => revisao.mes >= mesMinimo)
    .sort((a, b) => a.mes.localeCompare(b.mes) || a.categoriaId.localeCompare(b.categoriaId));
}

/**
 * Observa o orçamento uma vez e grava o que mudou.
 * @param {{agora: Date, orcamento: string, db: import('better-sqlite3').Database,
 *   store?: ReturnType<import('./orcamento-historico-store.js')['createHistoricoStore']>}} input
 * @returns {{status: 'recorded', gravadas: number, ambiguos: number}
 *   | {status: 'failed', motivo: string}}
 */
function capturarHistorico({ agora, orcamento, db, store = historicoStore }) {
  /** @type {import('./orcamento-historico-store.js').Modo} */
  let modo;
  /** @type {Leitura} */
  let leitura;
  try {
    modo = readBudgetMode(db);
    leitura = lerOrcamento(db, modo);
  } catch (error) { return { status: 'failed', motivo: errMsg(error) }; }
  const vazia = leitura.pares.size === 0 && leitura.ambiguos.size === 0;
  const mesMinimo = corteFiscal(agora).slice(0, 7);
  const gravadas = store.registrar({ orcamento, modo, observadoEm: agora.toISOString() },
    estado => (vazia && estado.ultimos.length > 0
      ? null : compararOrcamento(leitura, estado, mesMinimo)));
  if (gravadas === null) {
    return { status: 'failed', motivo: 'tabela de orçamento vazia, mas já havia registros' };
  }
  return { status: 'recorded', gravadas, ambiguos: leitura.ambiguos.size };
}

/** @param {string} arquivo db.sqlite aberto, que pode ser um link simbólico
 * @returns {{groupId?: unknown, budgetName?: unknown}|null} o `metadata.json` do arquivo real */
function metadataDe(arquivo) {
  try {
    return JSON.parse(fs.readFileSync(
      path.join(path.dirname(fs.realpathSync(arquivo)), 'metadata.json'), 'utf8'));
  } catch { return null; }
}

/**
 * Confere, pelo `metadata.json`, se o arquivo aberto é o orçamento configurado (`budgetId` contra
 * `groupId`, ou o nome contra `budgetName`) e dá a chave da série: o `groupId` lido, porque um
 * orçamento recriado mantém o nome. A série só recebe inserções e a primeira captura não se
 * repete, então ler outro orçamento a estragaria para sempre.
 * @param {{budgetId?: string, budgetName?: string}} actual
 * @param {string} arquivo db.sqlite aberto
 * @returns {{orcamento: string}|{motivo: string}} chave da série ou motivo para não gravar
 */
function orcamentoLido(actual, arquivo) {
  const id = String(actual.budgetId ?? '').trim();
  const nome = String(actual.budgetName ?? '').trim();
  if (!id && !nome) return { orcamento: identidadeDoOrcamento(actual) };
  const metadata = metadataDe(arquivo);
  if (!metadata) {
    return { motivo: 'o orçamento lido está sem metadata.json legível para conferência' };
  }
  const grupo = String(metadata.groupId ?? '').trim();
  const lido = id ? grupo : String(metadata.budgetName ?? '').trim();
  if (lido !== (id || nome)) {
    return { motivo: 'o orçamento lido não é o configurado; baixe o orçamento de novo' };
  }
  if (!grupo) return { motivo: 'o orçamento lido está sem groupId; baixe o orçamento de novo' };
  return { orcamento: grupo };
}

/** A captura com o orçamento configurado e o banco local do Actual.
 * @returns {ReturnType<typeof capturarHistorico>} */
function capturarHistoricoDoApp(agora = new Date()) {
  if (resolverOrcamento(config.actualBudget).ambiguo) {
    return { status: 'failed', motivo: 'há mais de um orçamento com o mesmo nome' };
  }
  try {
    return require('./db.js').withDb(db => {
      const lido = orcamentoLido(config.actualBudget, db.name);
      if ('motivo' in lido) return { status: /** @type {const} */ ('failed'), ...lido };
      return capturarHistorico({ agora, db, orcamento: lido.orcamento });
    });
  } catch (error) { return { status: 'failed', motivo: errMsg(error) }; }
}

module.exports = { capturarHistorico, capturarHistoricoDoApp };
