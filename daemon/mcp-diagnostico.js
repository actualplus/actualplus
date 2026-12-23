'use strict';
// @ts-check
// Diagnóstico de lançamentos para o conector MCP (somente leitura): sugestão de categoria com o
// motivo de não haver, favorecidos parecidos e origem do lançamento. A sugestão é a regra
// da revisão de não categorizados (`categoriaDoHistorico`: favorecido exato, depois um único
// favorecido parecido; `diagnosticarCategoria` só explica o motivo de não haver); a
// sugestão por LLM da revisão manual não é chamada aqui (custo e resultado variável).

const { diagnosticarCategoria, categoriaDoHistorico, mesmoNome, normalizarNome } = require('../actual/captura.js');
const { janelaDoHistorico } = require('./captura.js');

const HISTORY_MONTHS = 12;
const { similarPayees } = require('../actual/payee-duplicates.js');

const REASONS = Object.freeze({
  'sem-favorecido': 'lançamento sem favorecido',
  'sem-historico': 'favorecido sem histórico nos últimos 12 meses',
  'sem-categoria-no-historico': 'favorecido com histórico, mas nenhum lançamento dele tem categoria',
  'ocorrencias-insuficientes': 'a categoria mais usada pelo favorecido aparece menos de 2 vezes',
  'sem-maioria': 'nenhuma categoria tem 60% dos lançamentos categorizados do favorecido',
  'favorecido-parecido-ambiguo': 'há mais de um favorecido parecido com histórico categorizado; sem sugestão',
  'favorecido-parecido-sem-maioria': 'o favorecido parecido não tem categoria com 60% e ao menos 2 lançamentos',
  'historico-indisponivel': 'histórico de lançamentos indisponível',
});

/** Meses (YYYY-MM) que cruzam a janela do histórico (a mesma da captura), do mais antigo ao de hoje. @param {string} today */
function historyMonths(today) {
  const { de } = janelaDoHistorico(today);
  const start = Number(de.slice(0, 4)) * 12 + Number(de.slice(5, 7)) - 1;
  const end = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1;
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const value = start + index;
    return `${Math.floor(value / 12)}-${String((value % 12) + 1).padStart(2, '0')}`;
  });
}

/**
 * Histórico na janela da captura: só lançamentos de despesa/receita comuns com favorecido, datados
 * entre o corte de um ano e a data de referência (futuro fica de fora).
 * @param {any[]} transactions @param {string} today
 */
function indexHistory(transactions, today) {
  const { de, ate } = janelaDoHistorico(today);
  return transactions.filter(row => !row.transferAccount && !row.offBudget && Number.isSafeInteger(row.amount)
    && typeof row.date === 'string' && row.date >= de && row.date <= ate && (row.payeeId || normalizarNome(row.payeeName)));
}

/** @param {any} item */
const payeeLabel = item => item.payeeName || item.payeeId || '';

/** Texto do motivo; o código fica estável para o modelo decidir. @param {string|null} code */
const reasonText = code => (code ? REASONS[/** @type {keyof typeof REASONS} */ (code)] || code : null);

/** Identidade do favorecido: o ID ou, sem ele, o nome normalizado (a mesma da revisão). @param {any} item */
const payeeIdentity = item => item.payeeId || normalizarNome(item.payeeName);

/**
 * Motivo de não haver sugestão: o do favorecido exato quando ele tem histórico; senão o do
 * favorecido parecido (ambíguo ou sem maioria); senão o do exato (sem histórico).
 * @param {string} name @param {any[]} own @param {any[]} categorized
 */
function whyNoSuggestion(name, own, categorized) {
  const exact = diagnosticarCategoria({ favorecido: name, historico: own.map(item => ({ favorecido: name, categoria: item.categoryId })) });
  if (exact.motivo === 'sem-favorecido' || own.length) return exact;
  const similar = categorized.filter(item => mesmoNome(payeeLabel(item), name));
  if (!similar.length) return exact;
  const motivo = new Set(similar.map(payeeIdentity)).size > 1 ? 'favorecido-parecido-ambiguo' : 'favorecido-parecido-sem-maioria';
  return { ...exact, motivo };
}

/**
 * Sugestão de categoria para um lançamento, pela mesma função da revisão (`categoriaDoHistorico`):
 * `{categoryId, category, source}` quando acha (`historico-do-favorecido` ou `favorecido-parecido`,
 * com `similarPayee`); senão `{categoryId: null, category: null, reason, message, history}`.
 * @param {{id?: string|null, date: string, amount: number, payeeId?: string|null, payeeName?: string}} row
 * @param {any[]} history lançamentos da janela (`indexHistory`)
 */
function suggestCategory(row, history) {
  const name = row.payeeName || '';
  const flow = row.amount < 0 ? -1 : 1;
  const sameFlow = history.filter(item => item.id !== row.id && Math.sign(item.amount) === flow);
  const categorized = sameFlow.filter(item => item.categoryId);
  const found = categoriaDoHistorico({ favorecido: name, payeeId: row.payeeId ?? null, historico: categorized.map(item => ({
    payeeId: item.payeeId, favorecido: payeeLabel(item), categoria: item.categoryId, categoriaNome: item.categoryName })) });
  const alvo = normalizarNome(name);
  const exactKey = (/** @type {any} */ item) => Boolean((row.payeeId && item.payeeId === row.payeeId)
    || (alvo && normalizarNome(item.payeeName) === alvo));
  const own = sameFlow.filter(exactKey);
  const stats = { transactions: own.length, categorized: own.filter(item => item.categoryId).length };
  if (found) {
    const parecido = found.origem === 'parecido';
    const similarName = parecido ? payeeLabel(categorized.find(item => item.categoryId === found.categoria && mesmoNome(payeeLabel(item), name))) : '';
    return { categoryId: found.categoria, category: found.categoriaNome, source: parecido ? 'favorecido-parecido' : 'historico-do-favorecido',
      ...(parecido ? { similarPayee: similarName } : {}), history: stats };
  }
  const why = whyNoSuggestion(name, own, categorized);
  return { categoryId: null, category: null, reason: why.motivo, message: reasonText(why.motivo), history: stats };
}

/** Sugestão indisponível (histórico não lido): nunca vira "sem sugestão" por falta de dado. */
const unavailableSuggestion = () => ({ categoryId: null, category: null, reason: 'historico-indisponivel', message: reasonText('historico-indisponivel'),
  history: null });

/** Captura de carteira = lançamento manual gravado pela captura. @param {string} origin @param {string|null} id @param {Set<string>|null} captured */
const refineOrigin = (origin, id, captured) => (origin === 'manual' && id && captured?.has(id) ? 'captura' : origin);

module.exports = { HISTORY_MONTHS, historyMonths, indexHistory, suggestCategory, unavailableSuggestion, similarPayees, refineOrigin, reasonText };
