'use strict';
// @ts-check
// Ferramenta MCP `recorrentes_evidencia`: séries mensais detectadas, com identidade, evidência e
// relação com os agendamentos, só para leitura. A detecção vem de `actual/recorrencias.js`;
// aqui só se relaciona, converte centavos e pagina.

const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const { RECURRING_RULES } = require('../../../actual/recorrencias.js');
const dates = require('../../../lib/dates.js');
const C = require('../comum.js');

/** @typedef {ReturnType<import('../../../actual/recorrencias.js').detectRecurringEvidence>} Detected */
/** @typedef {Detected['active'][number]} Series */
/** @typedef {ReturnType<typeof import('../../../actual/schedule-definitions.js')
 *   .fetchScheduleDefinitions>[number]} Definition */

const NAME = 'recorrentes_evidencia';
/** Linhas por página: cada uma leva até `CHARGE_LIMIT` lançamentos. */
const PAGE_SIZE = 20;
const CHARGE_LIMIT = 12;
const SCOPE = 'só despesa mensal em BRL, em conta do orçamento e sem transferência';
const UNMATCHED_NOTE = 'Fora do detector: receitas, transferências, USD, parcelas e não mensais. '
  + 'Não é sinal de obsoletos.';
/** @type {import('../cursor.js').Order} */
const ORDER = [['situation', 'asc'], ['seriesId', 'asc']];

/** Centavos de saída (positivos no detector) em reais com sinal. @param {number} cents */
const saida = cents => C.reais(-cents);

/** Mesma faixa de valor do detector, contra o último pago. Só agendamento de despesa.
 * @param {Definition['amount']} amount @param {number} last */
function compatible(amount, last) {
  if (!amount) return false;
  const slack = last * RECURRING_RULES.sameBand;
  const { range, cents } = amount;
  if (range) {
    const { num1, num2 } = range;
    if (num1 === null || num2 === null || num1 > 0 || num2 > 0) return false;
    return Math.min(-num1, -num2) <= last + slack && Math.max(-num1, -num2) >= last - slack;
  }
  return cents !== null && cents < 0 && Math.abs(-cents - last) <= slack;
}

/** Agendamento sem conta configurada não é candidato.
 * @param {Definition} definition @param {Series} series */
function isCandidate(definition, series) {
  return !definition.transferAccount
    && definition.payeeId !== null && series.payeeIds.includes(definition.payeeId)
    && definition.account !== null && series.accountIds.includes(definition.account.id)
    && compatible(definition.amount, series.amount);
}

/** @param {Definition} definition @param {number} linkedCharges */
const matchOut = (definition, linkedCharges) => ({
  scheduleId: definition.id, status: definition.status, linkedCharges,
  criteria: linkedCharges ? ['vinculo'] : ['favorecido', 'conta', 'valor'],
  configuredAmount: C.reais(definition.amount?.cents),
  configuredRange: definition.amount?.range && { num1: C.reais(definition.amount.range.num1),
    num2: C.reais(definition.amount.range.num2) } || null,
  currency: definition.account?.currency ?? null,
});

/** Lançamentos da série por agendamento vinculado. @param {Series} series */
function linkCounts(series) {
  const counts = new Map();
  for (const { scheduleId } of series.charges) {
    if (scheduleId) counts.set(scheduleId, (counts.get(scheduleId) ?? 0) + 1);
  }
  return counts;
}

/** Vínculos fora dos ativos: só registro, sem definir cobertura. Agendamento que não existe
 * mais é contado sem ID. @param {Map<string, number>} counts @param {Definition[]} definitions */
function pastLinks(counts, definitions) {
  const known = new Set(definitions.map(item => item.id));
  return {
    history: definitions.filter(item => item.status !== 'active' && counts.has(item.id))
      .map(item => ({ scheduleId: item.id, status: item.status,
        linkedCharges: counts.get(item.id) })),
    missingScheduleCharges: [...counts].filter(([id]) => !known.has(id))
      .reduce((sum, [, count]) => sum + count, 0),
  };
}

/** Só agendamentos ativos: vínculo observado vence; sem ele, os candidatos. Mais de um é
 * `ambiguo`, sem escolha. Com vínculo, os compatíveis não vinculados vão em `otherCandidates`.
 * @param {Series} series @param {Definition[]} definitions */
function relationOf(series, definitions) {
  const counts = linkCounts(series);
  const active = definitions.filter(item => item.status === 'active');
  const linked = active.filter(item => counts.has(item.id));
  const candidates = active.filter(item => isCandidate(item, series));
  const found = linked.length ? linked : candidates;
  const others = linked.length ? candidates.filter(item => !counts.has(item.id)) : [];
  const schedules = found.map(item => matchOut(item, counts.get(item.id) ?? 0));
  const single = schedules.length === 1 ? schedules[0] : null;
  const type = (!schedules.length && 'nenhum') || (!single && 'ambiguo')
    || (linked.length ? 'vinculado' : 'candidato');
  return { type, scheduleId: single?.scheduleId ?? null,
    linkedCharges: schedules.reduce((sum, item) => sum + item.linkedCharges, 0), schedules,
    otherCandidates: others.map(item => matchOut(item, 0)), ...pastLinks(counts, definitions) };
}

/** Valor fixo de agendamento ativo que se afasta do último pago. Split não se compara: a série
 * pode ver só uma parte. @param {Series} series @param {Definition|undefined} definition */
function amountPoint(series, definition) {
  const amount = definition?.amount;
  if (definition?.split !== false) return null;
  if (amount?.operator !== 'is' || amount.cents === null || amount.cents >= 0) return null;
  if (definition.account?.currency !== C.CURRENCY || series.charges.at(-1)?.split) return null;
  if (Math.abs(-amount.cents - series.amount) <= series.amount * RECURRING_RULES.changeMin) {
    return null;
  }
  return { code: 'valor-configurado-difere', scheduleId: definition.id,
    configuredAmount: C.reais(amount.cents), lastPaidAmount: saida(series.amount),
    currency: C.CURRENCY };
}

/** @param {Series} series @param {string} situation
 * @param {ReturnType<typeof relationOf>} relation @param {Definition[]} definitions */
function reviewPoints(series, situation, relation, definitions) {
  const { type, scheduleId, schedules, history } = relation;
  const points = [];
  // Vínculo com agendamento de situação desconhecida não prova que falta agendamento.
  const unknown = history.some(item => item.status === null);
  if (situation === 'ativa' && type === 'nenhum' && !unknown) {
    points.push({ code: 'sem-agendamento', lastDate: series.lastDate,
      lastAmount: saida(series.amount), currency: C.CURRENCY });
  }
  if (type === 'vinculado') {
    const point = amountPoint(series, definitions.find(item => item.id === scheduleId));
    if (point) points.push(point);
  }
  if (type === 'ambiguo') {
    points.push({ code: 'mais-de-um-agendamento',
      scheduleIds: schedules.map(item => item.scheduleId) });
  }
  if (situation === 'parada' && schedules.length) {
    points.push({ code: 'serie-parada-com-agendamento-ativo',
      scheduleIds: schedules.map(item => item.scheduleId), lastDate: series.lastDate });
  }
  return points;
}

/** @param {Series['change']} change */
const changeOut = change => change
  && { from: saida(change.from), to: saida(change.to), since: change.since, ratio: change.ratio };

/** IDs distintos só quando o campo varia dentro da série. @param {Series} series */
const variationOut = ({ varies, accountIds, categoryIds, payeeIds }) => ({
  varies,
  ...(varies.includes('conta') ? { accountIds } : {}),
  ...(varies.includes('categoria') ? { categoryIds } : {}),
  ...(varies.includes('favorecido') ? { payeeIds } : {}),
});

/** @param {Series} series @param {'ativa'|'parada'} situation
 * @param {Definition[]} definitions */
function rowOut(series, situation, definitions) {
  const relation = relationOf(series, definitions);
  const { amounts, intervals } = series;
  return {
    seriesId: series.seriesId, label: series.description, situation,
    payeeId: series.payeeId, accountId: series.accountId, categoryId: series.categoryId,
    ...variationOut(series),
    window: { from: series.since, to: series.lastDate },
    frequency: { type: 'mensal', intervalDays: intervals },
    // Com sinal, o mínimo é a cobrança de maior valor absoluto.
    amounts: { last: saida(series.amount), median: saida(amounts.median),
      min: saida(amounts.max), max: saida(amounts.min), currency: C.CURRENCY },
    priceChange: changeOut(series.change),
    chargeCount: series.charges.length,
    charges: series.charges.slice(-CHARGE_LIMIT)
      .map(({ id, date, amount }) => ({ id, date, amount: saida(amount) })),
    scheduleRelation: relation,
    reviewPoints: reviewPoints(series, situation, relation, definitions),
  };
}

/** Conta, em cada agendamento da linha, as outras séries que também o alcançam.
 * @param {ReturnType<typeof rowOut>[]} rows */
function shareSchedules(rows) {
  const seen = new Map();
  for (const { scheduleRelation } of rows) {
    const { schedules, otherCandidates } = scheduleRelation;
    for (const { scheduleId } of [...schedules, ...otherCandidates]) {
      seen.set(scheduleId, (seen.get(scheduleId) ?? 0) + 1);
    }
  }
  const shared = item => ({ ...item, otherSeries: seen.get(item.scheduleId) - 1 });
  for (const { scheduleRelation } of rows) {
    scheduleRelation.schedules = scheduleRelation.schedules.map(shared);
    scheduleRelation.otherCandidates = scheduleRelation.otherCandidates.map(shared);
  }
  return seen;
}

/**
 * Executor da ferramenta. `paginate` e `size` entram por parâmetro para os testes do cursor.
 * @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options]
 */
function createExecutor({ paginate = createPager(), size = PAGE_SIZE } = {}) {
  return async function recorrentesEvidencia(sources, args = {}) {
    const today = sources.today();
    const detected = await sources.seriesRecorrentes(dates.parseIso(today));
    const definitions = await sources.definicoesAgendamentos();
    const rows = [
      ...detected.active.map(item => rowOut(item, 'ativa', definitions)),
      ...detected.stopped.map(item => rowOut(item, 'parada', definitions)),
    ];
    const reached = shareSchedules(rows);
    const page = paginate({ rows, order: ORDER, cursor: args.cursor, size,
      scope: { contract: NAME, budgetId: sources.budgetId(), filters: {} } });
    const { windowDays, minCharges, gapMinDays, gapMaxDays } = RECURRING_RULES;
    return {
      currency: C.CURRENCY, cutoffDate: today,
      detector: { windowDays, windowStart: detected.windowStart, minCharges,
        intervalDays: { min: gapMinDays, max: gapMaxDays }, scope: SCOPE },
      total: { series: rows.length, ativa: detected.active.length,
        parada: detected.stopped.length },
      unmatchedActiveSchedules: { note: UNMATCHED_NOTE,
        count: definitions.filter(item => item.status === 'active' && !reached.has(item.id))
          .length },
      ...page,
    };
  };
}

const definicoes = [
  { name: NAME, title: 'Evidência dos pagamentos recorrentes',
    description: 'Uma linha por série mensal detectada, ativa ou parada, com os lançamentos e a'
      + ' relação com agendamentos ativos (scheduleRelation: vinculado, candidato, ambiguo ou nenhum).'
      + ' candidato é hipótese a revisar, não vínculo nem duplicidade confirmada. reviewPoints'
      + ' são pontos a revisar; série parada não significa cancelamento. O detector vê '
      + `${SCOPE}.${C.DATA_NOTE} Pagina com nextCursor.`,
    inputSchema: { type: 'object', properties: { cursor: SIGNED_CURSOR }, required: [],
      additionalProperties: false },
    outputSchema: C.objectOut({ cutoffDate: { type: 'string' }, detector: { type: 'object' },
      total: { type: 'object' }, unmatchedActiveSchedules: { type: 'object' }, ...C.PAGED }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: {} },
  createExecutor,
};
