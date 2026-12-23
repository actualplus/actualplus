'use strict';
// @ts-check
// Ferramenta MCP `agendamentos`: ocorrências futuras e atrasadas do caixa projetado, as
// mesmas da Projeção e da Agenda, com a origem holerite quando o valor vem do holerite.

const C = require('../comum.js');

const definicoes = [
  { name: 'agendamentos', title: 'Agendamentos futuros e atrasados', description: 'Ocorrências de agendamento futuras e atrasadas, as mesmas da Projeção e da Agenda, para explicar de onde vem cada receita e despesa projetada. Cada linha traz data, dueDate (vencimento original; difere de date quando overdue), payee, category e categoryId, account e accountId, amount com sinal (receita positiva), overdue e, quando o valor vem do holerite, source=holerite e sourceMonth (competência do holerite). Agendamento que divide o pagamento é uma linha só com o total, category e categoryId nulos e parts (category, categoryId, amount, transfer) somando o amount; some por categoria pelas parts. Divergência: quando o Actual avançou o agendamento sem pagamento registrado para uma ocorrência, a linha inferida vem com overdue=true e divergence=true (dueDate é a ocorrência perdida). Só o holerite mensal substitui o valor do agendamento: holerite fora do mensal não entra na projeção (abono, PLR, 13º) e não aparece aqui; um extra da projeção é um agendamento comum. Período from/to de até 12 meses (padrão: de hoje até 12 meses depois); atrasadas vêm sempre, inclusive antes de from. flow filtra receita, despesa ou ambos (padrão). Pagina com nextCursor.',
    inputSchema: { type: 'object', properties: { from: C.DATE, to: C.DATE, flow: { type: 'string', enum: ['receita', 'despesa', 'ambos'], description: 'direção do fluxo: receita, despesa ou ambos (padrão: ambos)' }, cursor: C.CURSOR }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ from: { type: 'string' }, to: { type: 'string' }, ...C.PAGED }) },
];

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Data ISO que existe no calendário (o esquema só confere o formato). @param {string} value */
function isRealDate(value) {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Mesmo dia um ano depois; 29/02 vira 28/02 se o ano seguinte não for bissexto. @param {string} from */
function oneYearAfter(from) {
  const [year, month, day] = from.split('-').map(Number);
  const next = new Date(Date.UTC(year + 1, month - 1, day));
  return next.getUTCMonth() === month - 1 ? next.toISOString().slice(0, 10) : `${year + 1}-${String(month).padStart(2, '0')}-28`;
}

/** Período de `agendamentos`: padrão de hoje a 12 meses; no máximo 12 meses, sem inversão. @param {any} args @param {string} today */
function scheduleRange(args, today) {
  const from = args.from ?? today;
  const to = args.to ?? oneYearAfter(from);
  if (!isRealDate(from) || !isRealDate(to)) throw C.toolError('invalid_arguments: from/to devem ser datas reais YYYY-MM-DD');
  if (to < from) throw C.toolError('invalid_arguments: to não pode ser anterior a from');
  if (to > oneYearAfter(from)) throw C.toolError('invalid_arguments: o período passa de 12 meses; use from/to mais próximos');
  return { from, to };
}

/** agendamentos: ocorrências futuras e atrasadas do caixa projetado, com a origem holerite quando há. */
async function schedules(sources, args) {
  const offset = C.decodeCursor(args.cursor);
  const { from, to } = scheduleRange(args, sources.today());
  const flow = args.flow ?? 'ambos';
  const wanted = amount => flow === 'ambos' || (flow === 'receita' ? amount > 0 : amount < 0);
  const accounts = new Map((await sources.accounts()).map(item => [item.id, item.name]));
  const events = await sources.scheduleOccurrences(to);
  const rows = events
    .filter(event => (event.overdue || (event.date >= from && event.date <= to)) && wanted(event.amount))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .map(event => ({ id: event.id, date: event.date, dueDate: event.originalDueDate, payee: event.name || null,
      category: event.category ?? null, categoryId: event.categoryId ?? null, account: accounts.get(event.account) ?? null,
      accountId: event.account ?? null, amount: C.reais(event.amount), overdue: event.overdue === true,
      ...(event.parts ? { parts: event.parts.map(part => ({ category: part.category ?? null,
        categoryId: part.categoryId ?? null, amount: C.reais(part.amount), transfer: part.transfer === true })) } : {}),
      ...(event.divergence ? { divergence: true } : {}),
      ...(event.source ? { source: event.source, sourceMonth: event.sourceMonth } : {}) }));
  return { from, to, ...C.page(rows, offset) };
}

module.exports = { definicoes, executores: { agendamentos: schedules }, argsDeTeste: { agendamentos: {} } };
