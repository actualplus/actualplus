'use strict';
// @ts-check
// Ferramenta MCP `diagnostico_agendamentos`: definição atual, diagnóstico de quitação e
// histórico de ocorrências por agendamento, só para leitura. O pareamento e as estatísticas
// vêm de `actual/`; aqui só se filtra, converte centavos e pagina.

const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const { diagnoseSchedule, isFuturePayment } = require('../../../actual/schedule-diagnostics.js');
const dates = require('../../../lib/dates.js');
const C = require('../comum.js');

/** @typedef {import('../../../actual/schedule-history.js').ScheduleHistory} ScheduleHistory */
/** @typedef {import('../../../actual/schedule-history.js').HistoryOccurrence} Occurrence */
/** @typedef {typeof import('../../../actual/schedule-definitions.js')} Definitions */
/** @typedef {ReturnType<Definitions['fetchScheduleDefinitions']>[number]} Definition */

const NAME = 'diagnostico_agendamentos';
const DEFAULT_MONTHS = 12;
const MAX_MONTHS = 24;
/** Linhas por página de `resumo`: cada uma passa de 1 KB; 25 ficam abaixo de 50 KB. */
const SUMMARY_PAGE_SIZE = 25;
const NO_CALENDAR = 'calendario-indisponivel';
const CALENDAR_WARNING = Object.freeze({ code: NO_CALENDAR,
  message: 'Sem calendário: as contagens não descrevem o agendamento; a mesma consulta pode'
    + ' responder com o orçamento aberto no servidor.' });
const DEFINITION_NOTE = 'currentDefinition é a configuração atual do agendamento; '
  + 'não prova o passado';
/** @type {Record<'resumo'|'ocorrencias', import('../cursor.js').Order>} */
const ORDERS = {
  resumo: [['scheduleId', 'asc']],
  ocorrencias: [['dueDate', 'asc'], ['key', 'asc']],
};

/** Mesmo dia `months` meses depois (ou antes); dia que não existe vira o último do mês.
 * @param {string} iso @param {number} months */
function shiftMonths(iso, months) {
  const [year, month, day] = iso.split('-').map(Number);
  const last = new Date(year, month - 1 + months + 1, 0);
  const clamped = Math.min(day, last.getDate());
  return dates.isoDate(new Date(last.getFullYear(), last.getMonth(), clamped));
}

/** @param {{from?: string, to?: string}} args @param {string} today */
function parseRange(args, today) {
  const to = args.to ?? today;
  if (!C.isRealDate(to) || (args.from != null && !C.isRealDate(args.from))) {
    throw C.toolError('invalid_arguments: from/to devem ser datas reais YYYY-MM-DD');
  }
  const from = args.from ?? shiftMonths(to, -DEFAULT_MONTHS);
  if (to < from) throw C.toolError('invalid_arguments: to não pode ser anterior a from');
  if (to > shiftMonths(from, MAX_MONTHS)) {
    throw C.toolError(`invalid_arguments: o período passa de ${MAX_MONTHS} meses; `
      + 'use from/to mais próximos');
  }
  return { from, to };
}

/** Recusa o ID que não existe ou está oculto, em vez de devolver lista vazia.
 * @param {Definition[]} definitions @param {any} args */
function selectDefinitions(definitions, { scheduleId, includeCompleted }) {
  const visible = item => includeCompleted === true || item.status !== 'completed';
  if (scheduleId == null) return definitions.filter(visible);
  const found = definitions.find(item => item.id === scheduleId);
  if (!found) throw C.toolError('invalid_arguments: scheduleId não encontrado neste orçamento');
  if (!visible(found)) {
    throw C.toolError('invalid_arguments: agendamento concluído; use includeCompleted=true');
  }
  return [found];
}

/** @param {Definition['calendar']} calendar */
function periodicity({ rule, startDate, endDate, weekendAdjustment }) {
  if (!rule && !startDate) return null;
  return {
    frequency: rule ? rule.frequency ?? null : 'once',
    interval: rule?.interval ?? null,
    patterns: rule?.patterns ?? [],
    startDate, endDate,
    endMode: rule?.endMode ?? null,
    endOccurrences: rule?.endMode === 'after_n_occurrences' ? rule.endOccurrences ?? null : null,
    weekendAdjustment,
  };
}

/** @param {Definition['account']} account */
const accountOut = account => account
  && { id: account.id, name: account.name, currency: account.currency };

/** Valor da regra, na moeda da conta; sem valor, `value` null com o motivo.
 * @param {Definition} definition */
function configuredAmount({ amount, account }) {
  if (!amount) return null;
  const { kind, operator, cents, range } = amount;
  return {
    kind, operator, value: C.reais(cents),
    range: range && { num1: C.reais(range.num1), num2: C.reais(range.num2) },
    currency: account?.currency ?? null,
    reason: (cents === null && !range && 'valor-ausente')
      || (!account?.currency && 'moeda-desconhecida') || null,
  };
}

/** @param {Definition} definition */
function definitionOut(definition) {
  return {
    name: definition.name, status: definition.status,
    periodicity: periodicity(definition.calendar), nextDate: definition.calendar.nextDate,
    account: accountOut(definition.account),
    transferAccount: accountOut(definition.transferAccount),
    categoryId: definition.categoryId, category: definition.categoryName,
    split: definition.split, amount: configuredAmount(definition),
  };
}

/** @param {ReturnType<typeof diagnoseSchedule>} diagnostics */
function diagnosticsOut({ scheduleId: _id, name: _name, completed: _completed, ...rest }) {
  const stats = ([currency, { sample, median, min, max }]) => [currency,
    { currency, sample, median: C.reais(median), min: C.reais(min), max: C.reais(max) }];
  return {
    ...rest,
    paidAmounts: {
      excluded: rest.paidAmounts.excluded,
      byCurrency: Object.fromEntries(Object.entries(rest.paidAmounts.byCurrency).map(stats)),
    },
  };
}

/** @param {Occurrence} item @param {string} cutoff */
function occurrenceOut(item, cutoff) {
  return {
    key: item.key, nominalDate: item.nominalDate, dueDate: item.dueDate, status: item.status,
    evidence: item.evidence, reason: item.reason, effectiveDate: item.effectiveDate,
    paidAmount: C.reais(item.paidAmount), currency: item.currency,
    paymentReason: item.paymentReason, delayDays: item.delayDays,
    futurePayment: isFuturePayment(item, cutoff),
    transactions: item.transactions.map(({ id, date, amount, currency }) =>
      ({ id, date, amount: C.reais(amount), currency })),
  };
}

/** Fonte das datas e, sem calendário, o aviso sobre as contagens.
 * @param {ScheduleHistory} history */
const calendarOut = ({ dateSource, coverage }) => ({
  dateSource,
  ...(coverage.reasons.includes(NO_CALENDAR) ? { calendarWarning: CALENDAR_WARNING } : {}),
});

/** Linhas da visão pedida e, em `ocorrencias`, o que vale para o agendamento inteiro.
 * @param {Definition[]} definitions @param {ScheduleHistory[]} histories
 * @param {{view: 'resumo'|'ocorrencias', today: string}} ctx */
function viewOf(definitions, histories, { view, today }) {
  const byId = new Map(histories.map(history => [history.scheduleId, history]));
  const historyOf = id => {
    const history = byId.get(id);
    if (!history) throw C.toolError('dados_alterados: os agendamentos mudaram; refaça a consulta');
    return history;
  };
  const listed = definitions.map(definition => [definition, historyOf(definition.id)]);
  // A fonte de todos os listados, não só dos da página: se mudar, o cursor é recusado.
  const calendar = listed.map(([, history]) => [history.scheduleId, history.dateSource]).sort();
  if (view === 'ocorrencias') {
    const [[, history]] = listed;
    const { coverage, unassignedTransactionIds, occurrences } = history;
    return { calendar, extra: { ...calendarOut(history), coverage, unassignedTransactionIds },
      rows: occurrences.map(item => occurrenceOut(item, today)) };
  }
  return { calendar, extra: { definitionNote: DEFINITION_NOTE },
    rows: listed.map(([definition, history]) => ({
      scheduleId: definition.id,
      ...calendarOut(history),
      currentDefinition: definitionOut(definition),
      diagnostics: diagnosticsOut(diagnoseSchedule(history, today)),
    })) };
}

/**
 * Executor da ferramenta. `paginate` e `size` entram por parâmetro para os testes do cursor
 * exercitarem página pequena sem outro caminho de produção.
 * @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options]
 */
function createExecutor({ paginate = createPager(), size } = {}) {
  return async function diagnosticoAgendamentos(sources, args = {}) {
    const view = args.view ?? 'resumo';
    if (view === 'ocorrencias' && args.scheduleId == null) {
      throw C.toolError('invalid_arguments: a visão ocorrencias exige scheduleId');
    }
    if (args.includeCompleted != null && typeof args.includeCompleted !== 'boolean') {
      throw C.toolError('invalid_arguments: includeCompleted deve ser true ou false');
    }
    const today = sources.today();
    const range = parseRange(args, today);
    const definitions = selectDefinitions(await sources.definicoesAgendamentos(), args);
    const histories = await sources.historicoAgendamentos(range, dates.parseIso(today));
    const { rows, extra, calendar } = viewOf(definitions, histories, { view, today });
    const filters = { ...range, view, scheduleId: args.scheduleId ?? null,
      includeCompleted: args.includeCompleted === true };
    const page = paginate({ rows, order: ORDERS[view], cursor: args.cursor,
      size: size ?? (view === 'resumo' ? SUMMARY_PAGE_SIZE : undefined),
      scope: { contract: NAME, budgetId: sources.budgetId(), filters, calendar } });
    return { ...range, view, cutoffDate: today, ...extra, ...page };
  };
}

const definicoes = [
  { name: NAME, title: 'Diagnóstico de quitação dos agendamentos',
    description: 'Quitação observada por agendamento, para revisar agendamentos recorrentes.'
      + ' view=resumo (padrão): currentDefinition (configuração atual, não prova o passado) e'
      + ' diagnostics. view=ocorrencias (exige scheduleId): um vencimento por linha, com os'
      + ' lançamentos vinculados. desconhecida não é falta de pagamento; rate só vale junto de'
      + ' eligible, excluded e coverage; não dê um agendamento como cancelado só por falta de'
      + ' movimento. futurePayment é lançamento com data futura: ainda não pago. Dinheiro tem a'
      + ' moeda ao lado; não some BRL e USD. from/to: até 24 meses (padrão: 12 até hoje).'
      + ' dateSource diz de onde vieram as datas (sdk, local, data-unica ou null); com'
      + ' calendarWarning as contagens não descrevem o agendamento e a mesma consulta pode'
      + ' responder com o orçamento aberto.'
      + ` Pagina com nextCursor (resumo: ${SUMMARY_PAGE_SIZE} por página).`,
    inputSchema: { type: 'object', properties: {
      from: C.DATE, to: C.DATE,
      scheduleId: { type: 'string', maxLength: 64, description: 'id do agendamento' },
      includeCompleted: { type: 'boolean', description: 'inclui concluídos; padrão false' },
      view: { type: 'string', enum: ['resumo', 'ocorrencias'], description: 'padrão: resumo' },
      cursor: SIGNED_CURSOR }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ from: { type: 'string' }, to: { type: 'string' },
      view: { type: 'string' }, cutoffDate: { type: 'string' },
      definitionNote: { type: 'string' }, coverage: { type: 'object' },
      dateSource: { type: ['string', 'null'] }, calendarWarning: { type: 'object' },
      unassignedTransactionIds: { type: 'array', items: { type: 'string' } }, ...C.PAGED }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: {} },
  createExecutor,
};
