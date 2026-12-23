'use strict';
// @ts-check
// Ferramenta MCP `resumo_mes`: orçado × realizado do mês, como a tela Plano. No mês em
// andamento o realizado vai até hoje, com a mesma fonte e o mesmo corte da tela.

const { isTransferGroup } = require('../../../lib/utils.js');
const C = require('../comum.js');

const MONTHS_BACK = 24;

const definicoes = [
  { name: 'resumo_mes', title: 'Resumo do mês', description: 'Orçado × realizado do mês por categoria (orçado, gasto ou recebido, saldo) e os totais do mês. Os totais (orçado, recebido, gasto e saldo) não somam o grupo de transferência, como agregar; as linhas por categoria dele continuam. No mês em andamento o realizado (gasto, recebido, totais e saldo) vai até hoje, como na tela Plano: lançamento pós-datado não entra; meses fechados trazem o mês inteiro. inProgress=true: mês em andamento (valores parciais). budgetMode é o modo do orçamento (envelope ou tracking). Sem o orçamento aberto no servidor, responde erro budget_not_open (nunca zeros).',
    inputSchema: { type: 'object', properties: { mes: C.MONTH, cursor: C.CURSOR }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ month: { type: 'string' }, inProgress: { type: 'boolean' }, budgetMode: { type: ['string', 'null'] }, totals: { type: 'object' }, ...C.PAGED }) },
];

/** @param {string} month @param {string} today */
function checkMonth(month, today) {
  const index = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
  const distance = index(today) - index(month);
  if (distance < 0 || distance > MONTHS_BACK) throw C.toolError(`invalid_range: mes deve estar entre os últimos ${MONTHS_BACK} meses e o mês em andamento`);
}

/**
 * Tira o grupo de transferência dos quatro totais do Actual, como `fetchFlowRows`
 * faz com o realizado. As linhas por categoria ficam. No envelope, o Actual guarda
 * `totalBudgeted` com o sinal invertido. Valor ausente deixa o total desconhecido.
 * @param {any} raw
 */
function withoutTransferGroups(raw) {
  const groups = (raw.categoryGroups || []).filter(group => isTransferGroup(group.name));
  const sum = (/** @type {boolean} */ income, /** @type {string} */ field) => groups
    .filter(group => !!group.is_income === income)
    .flatMap(group => group.categories || [])
    .reduce((total, category) => total + (category[field] ?? NaN), 0);
  const sign = raw.budgetMode === 'envelope' ? -1 : 1;
  // Total nulo ou ausente continua como veio: subtrair transformaria null em 0.
  const minus = (/** @type {any} */ total, /** @type {number} */ part) =>
    (Number.isFinite(total) ? total - part : total);
  return { ...raw,
    totalBudgeted: minus(raw.totalBudgeted, sign * sum(false, 'budgeted')),
    totalIncome: minus(raw.totalIncome, sum(true, 'received')),
    totalSpent: minus(raw.totalSpent, sum(false, 'spent')),
    totalBalance: minus(raw.totalBalance, sum(false, 'balance')) };
}

/**
 * Aplica o realizado até hoje sobre o snapshot do mês inteiro: gasto/recebido
 * de cada categoria, saldo (orçado − realizado + saldo trazido) e totais. O
 * realizado vem de `sources.monthActivity`, a mesma fonte e o mesmo corte da
 * tela Plano. Mês fechado não passa por aqui.
 * @param {any} raw @param {{income: number, spent: number, byCategory?: Map<string, number>}} activity
 */
function cutMonthAtToday(raw, activity) {
  const categoryGroups = (raw.categoryGroups || []).map(group => ({
    ...group,
    categories: (group.categories || []).map(category => {
      const realized = activity.byCategory?.get(category.id) ?? 0;
      if (!Number.isFinite(category.balance)) {
        return group.is_income ? { ...category, received: realized } : { ...category, spent: realized };
      }
      // Receita: saldo = orçado − recebido. Despesa: saldo = trazido + orçado + gasto
      // (gasto negativo), como o Actual guarda. Em ambos, o saldo apenas acompanha
      // a diferença entre o realizado do mês inteiro e o realizado até hoje.
      const full = group.is_income ? category.received ?? 0 : category.spent ?? 0;
      const delta = group.is_income ? full - realized : realized - full;
      return group.is_income
        ? { ...category, received: realized, balance: category.balance + delta }
        : { ...category, spent: realized, balance: category.balance + delta };
    }),
  }));
  const totalBalance = Number.isFinite(raw.totalBalance)
    ? raw.totalBalance + activity.spent - raw.totalSpent : raw.totalBalance;
  return { ...raw, categoryGroups, totalIncome: activity.income, totalSpent: activity.spent, totalBalance };
}

async function monthSummary(sources, args) {
  const today = sources.today();
  const month = args.mes ?? today.slice(0, 7);
  checkMonth(month, today);
  const offset = C.decodeCursor(args.cursor);
  const raw = await sources.budgetMonth(month);
  const inProgress = month === today.slice(0, 7);
  const operational = withoutTransferGroups(raw);
  const summary = inProgress && sources.monthActivity
    ? cutMonthAtToday(operational, await sources.monthActivity(month)) : operational;
  const rows = (summary.categoryGroups || []).filter(group => !group.hidden).flatMap(group => (group.categories || [])
    .filter(category => !category.hidden)
    .map(category => ({ group: group.name, category: category.name, income: !!group.is_income,
      budgeted: C.reais(category.budgeted), spent: C.reais(group.is_income ? category.received : category.spent),
      balance: C.reais(category.balance) })));
  const totals = { budgeted: C.reais(summary.totalBudgeted), income: C.reais(summary.totalIncome), spent: C.reais(summary.totalSpent), balance: C.reais(summary.totalBalance) };
  return { month, inProgress, budgetMode: raw.budgetMode ?? null, totals, ...C.page(rows, offset) };
}

module.exports = { definicoes, executores: { resumo_mes: monthSummary }, argsDeTeste: { resumo_mes: { mes: '2026-06' } } };
