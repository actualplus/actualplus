'use strict';
// @ts-check
//
// Previsão do salário pelo holerite: o líquido do último `mensal`. A data de cada
// ocorrência continua sendo a que o mecanismo de agendamentos calculou (com os
// ajustes de fim de semana/feriado que ele já aplica). Sem holerite, quem chama
// mantém o comportamento anterior (agendamento / mediana).
//
// Abono: quando o empregador paga o abono em um demonstrativo separado (tipo
// `outro`), o líquido dele substitui a ocorrência PENDENTE que corresponde ao
// abono, uma única vez, no mês do crédito. O abono não é renda recorrente: não
// se propaga para os meses seguintes como o salário. Se o mensal da mesma
// competência já traz a rubrica de abono, o líquido do mensal já a inclui —
// aplicar o demonstrativo separado contaria duas vezes.
//
// Conciliação: o Actual só dá a ocorrência por paga com transação VINCULADA
// (FK `schedule`), pela vinculação manual na tela de Agendamentos ou pelo
// `posts_transaction` do agendamento; valor e data sozinhos não vinculam. Um
// crédito importado que já caiu e não foi vinculado entra no realizado/futuro e
// é descontado do abono projetado pela categoria do mês, mas nenhum vínculo é
// criado aqui — a conciliação e a vinculação manual seguem como no Actual.

/** @typedef {{amount: number, month: string, creditMonth?: string, source: 'holerite',
 *   abonoIncluded?: number, recurringAmount?: number}} SalaryForecast */
/** @typedef {{amount: number, month: string, creditMonth: string, source: 'holerite'}} AbonoForecast */

/** Rubrica de vencimento que identifica o abono; compensação é par contábil e não soma. */
const ABONO_RE = /\babono\b/i;

/** Nome de agendamento que identifica o abono, a mesma regra usada na rubrica. @param {string|undefined} name */
const isAbonoName = name => ABONO_RE.test(name || '');

/** Rubricas de abono efetivas de um holerite. @param {import('./holerite.js').Payslip} payslip */
function abonoRubrics(payslip) {
  return payslip.rubricas.filter(r =>
    r.tipo === 'vencimento' && r.natureza !== 'compensacao' && ABONO_RE.test(r.descricao || ''));
}

/** @param {import('./holerite.js').Payslip} payslip */
const hasAbonoRubric = payslip => abonoRubrics(payslip).length > 0;

/** Previsão do valor do salário pelo `mensal` mais recente que traz a disponibilidade; `null` sem ele.
 * A data não sai daqui: cada ocorrência mantém a que o agendamento calculou. Quando a folha mensal
 * já inclui a rubrica de abono, `abonoIncluded` diz quanto é detalhe informativo — não há valor a
 * somar, o líquido do mensal já o contém. `creditMonth` é o mês em que o líquido cai (disponibilidade):
 * só nele o abono faz parte do valor; nos meses seguintes vale a renda recorrente. `recurringAmount`
 * é o líquido do `mensal` anterior SEM abono — referência de líquido, não a rubrica bruta. Sem um
 * mensal limpo anterior, não se estima o recorrente pela rubrica (os descontos do abono não são do
 * salário); quem aplica mantém o líquido do próprio mensal.
 * @param {import('./holerite.js').PayslipDocument} doc @returns {SalaryForecast|null} */
function salaryForecast(doc) {
  const monthlies = Object.values(doc.holerites)
    .filter(p => p.tipo === 'mensal' && p.disponibilidade)
    .sort((a, b) => a.competencia.localeCompare(b.competencia));
  const latest = monthlies.at(-1);
  if (!latest?.disponibilidade) return null;
  const abonoIncluded = abonoRubrics(latest).reduce((sum, r) => sum + r.valor, 0);
  const recurring = abonoIncluded > 0
    ? monthlies.slice(0, -1).filter(p => !hasAbonoRubric(p)).at(-1)
    : null;
  return { amount: latest.liquido, month: latest.competencia,
    creditMonth: latest.disponibilidade.slice(0, 7), source: 'holerite',
    ...(abonoIncluded > 0 ? { abonoIncluded } : {}),
    ...(recurring ? { recurringAmount: recurring.liquido } : {}) };
}

/** Diferença entre a renda-base do Plano (bruto − impostos) e o líquido do `mensal` mais recente que traz a
 * disponibilidade: quanto a folha esconde antes do crédito. A previsão do SALÁRIO (`salaryForecast`) segue no
 * líquido, porque o fluxo de caixa projeta o que cai na conta; só a renda esperada do Plano usa esta.
 * `null` sem holerite. @param {import('./holerite.js').PayslipDocument} doc
 * @returns {{delta: number, month: string}|null} */
function salaryBasisGap(doc) {
  const latest = Object.values(doc.holerites).filter(p => p.tipo === 'mensal' && p.disponibilidade)
    .sort((a, b) => a.competencia.localeCompare(b.competencia)).at(-1);
  if (!latest) return null;
  const gross = latest.rubricas.filter(r => r.tipo === 'vencimento' && r.natureza !== 'compensacao').reduce((s, r) => s + r.valor, 0);
  const taxes = latest.rubricas.filter(r => r.tipo === 'desconto' && r.natureza === 'imposto').reduce((s, r) => s + r.valor, 0);
  return { delta: Math.max(0, gross - taxes - latest.liquido), month: latest.competencia };
}

/** Meses cujo `mensal` já traz rubrica de abono no líquido: o abono não vira uma segunda previsão.
 * `month` é o mês do crédito (disponibilidade), o mesmo do evento; sem ela, a competência.
 * `amount` é a soma das rubricas, só para detalhe informativo. @param {import('./holerite.js').PayslipDocument} doc
 * @returns {Array<{month: string, amount: number}>} */
function includedAbonoMonths(doc) {
  return Object.values(doc.holerites)
    .filter(p => p.tipo === 'mensal' && hasAbonoRubric(p))
    .map(p => ({ month: (p.disponibilidade || p.competencia).slice(0, 7),
      amount: abonoRubrics(p).reduce((sum, r) => sum + r.valor, 0) }));
}

/** Holerites separados de abono (tipo `outro`) com data de crédito e rubrica de abono efetiva. Um
 * `outro` sem abono (rescisão, prêmio avulso) fica de fora. Quando o mensal da mesma competência já
 * traz o abono, o demonstrativo separado não vira previsão: o líquido do mensal já o inclui.
 * `creditMonth` é o mês em que o dinheiro cai (disponibilidade), não necessariamente a competência.
 * @param {import('./holerite.js').PayslipDocument} doc @returns {AbonoForecast[]} */
function abonoForecasts(doc) {
  const payslips = Object.values(doc.holerites);
  const monthlyWithAbono = new Set(includedAbonoMonths(doc).map(item => item.month));
  return payslips
    .filter(p => p.tipo === 'outro' && p.disponibilidade && hasAbonoRubric(p)
      && !monthlyWithAbono.has(p.disponibilidade.slice(0, 7)))
    .sort((a, b) => a.competencia.localeCompare(b.competencia))
    .map(p => ({ amount: p.liquido, month: p.competencia,
      creditMonth: /** @type {string} */ (p.disponibilidade).slice(0, 7), source: 'holerite' }));
}

/** Índices dos agendamentos de salário PENDENTES do mês (categoria de salário, crédito, não atrasado).
 * @param {{kind: string, date: string, amount: number, categoryId?: string|null, overdue?: boolean}[]} events
 * @param {{salaryCategoryIds: Set<string>, month: string}} rules @returns {number[]} */
function salaryEventIndexes(events, { salaryCategoryIds, month }) {
  return events.flatMap((event, index) => event.kind === 'schedule' && event.amount > 0 && !event.overdue
    && event.categoryId != null && salaryCategoryIds.has(event.categoryId) && event.date.startsWith(month)
    ? [index] : []);
}

/** Rateia o líquido entre as ocorrências do mês proporcionalmente ao valor de cada uma, mantendo as
 * datas; a última absorve o resto do arredondamento para o mês fechar exatamente no líquido.
 * @param {{amount: number}[]} events @param {number[]} indexes @param {number} amount @returns {Map<number, number>} */
function splitNet(events, indexes, amount) {
  const total = indexes.reduce((sum, index) => sum + events[index].amount, 0);
  const amounts = new Map();
  let remaining = amount;
  indexes.forEach((index, position) => {
    const share = position === indexes.length - 1 ? remaining : Math.round(events[index].amount * amount / total);
    amounts.set(index, share);
    remaining -= share;
  });
  return amounts;
}

/** Aplica a previsão ao conjunto de agendamentos de salário PENDENTES do mês (categoria de salário,
 * crédito, não atrasado): o líquido substitui o TOTAL do mês, não cada ocorrência, e os eventos levam
 * `source`/`sourceMonth` para o tooltip citar a fonte. O que já foi lançado no mês (`alreadyPosted`,
 * créditos de salário no extrato) já está no saldo e sai do líquido: os pendentes recebem só o resto,
 * nunca negativo; lançado igual ou acima do líquido tira os pendentes da projeção. O valor vem do
 * holerite, mas a data de cada ocorrência é sempre a do agendamento (inclusive o ajuste de fim de
 * semana/feriado que ele já fez); com vários, o resto é rateado proporcionalmente. O abono incluído
 * no líquido vale só no mês do crédito: nos meses seguintes o valor é a renda recorrente, tirada de
 * um `mensal` anterior sem abono (`recurringAmount`) — nunca a rubrica bruta subtraída do líquido.
 * Sem essa base limpa, o mês seguinte mantém o líquido do mensal, em vez de inventar um recorrente.
 * Os demais eventos ficam como estão.
 * @template {{kind: string, date: string, amount: number, categoryId?: string|null, overdue?: boolean}} E
 * @param {E[]} events @param {{salaryCategoryIds: Set<string>, forecast: SalaryForecast|null, month: string, alreadyPosted?: number}} input */
function applyPayslipSalary(events, { salaryCategoryIds, forecast, month, alreadyPosted = 0 }) {
  if (!forecast) return events;
  const indexes = salaryEventIndexes(events, { salaryCategoryIds, month });
  if (!indexes.length) return events;
  const abonoIncluded = forecast.abonoIncluded || 0;
  const isAbonoMonth = month === (forecast.creditMonth || forecast.month);
  const recurringAmount = forecast.recurringAmount;
  const base = isAbonoMonth ? forecast.amount
    : (abonoIncluded > 0 && recurringAmount != null ? recurringAmount : forecast.amount);
  const amount = Math.max(0, base - alreadyPosted);
  if (amount === 0) return events.filter((_, position) => !indexes.includes(position));
  const detail = isAbonoMonth && abonoIncluded ? { sourceAbonoIncluded: abonoIncluded } : {};
  if (indexes.length === 1) {
    const [index] = indexes;
    return events.map((event, position) => position === index
      ? { ...event, amount, source: forecast.source, sourceMonth: forecast.month, ...detail }
      : event);
  }
  const amounts = splitNet(events, indexes, amount);
  return events.map((event, position) => amounts.has(position)
    ? { ...event, amount: /** @type {number} */ (amounts.get(position)), source: forecast.source, sourceMonth: forecast.month, ...detail }
    : event);
}

/** Aplica o líquido do holerite separado de abono à ocorrência pendente correspondente. Exige
 * associação inequívoca: um único holerite de abono no mês do crédito e uma única ocorrência
 * candidata — agendamento de crédito, não atrasado, no mês do crédito, fora da categoria de salário
 * e com o nome identificando o abono. Havendo dúvida (nenhum candidato, dois ou mais, dois holerites
 * no mesmo mês), os eventos ficam como estão. A data continua a do agendamento; o valor passa a citar
 * o holerite (`source`/`sourceMonth`) e a origem (`sourceDetail: 'abono'`). O abono não é reaplicado
 * nos meses seguintes porque cada previsão só olha o próprio mês de crédito.
 *
 * Quando o mensal do mês já inclui o abono (`included`), a ocorrência separada só sai da projeção se
 * o líquido desse mensal já estiver representado — `representedMonths` é o conjunto que quem chama
 * verificou no caixa (crédito de salário já lançado) ou na previsão (ocorrência de salário recebendo
 * o líquido do holerite). Sem essa representação, remover a ocorrência separada esconderia dinheiro:
 * ela fica como o agendamento a trouxe. A rubrica segue visível no detalhe do salário
 * (`sourceAbonoIncluded`, vindo de `salaryForecast`).
 * @template {{kind: string, date: string, amount: number, categoryId?: string|null, overdue?: boolean}} E
 * @param {E[]} events @param {{forecasts: AbonoForecast[], included?: Array<{month: string, amount: number}>,
 *   representedMonths?: Set<string>, names: Map<string, string>, salaryCategoryIds?: Set<string>,
 *   postedCredits?: (categoryId: string|null|undefined, month: string, amount: number) => number}} input @returns {E[]} */
function applyPayslipAbono(events, { forecasts, included = [], representedMonths = new Set(), names,
  salaryCategoryIds = new Set(), postedCredits }) {
  /** @type {Map<string, AbonoForecast[]>} */
  const byMonth = new Map();
  for (const forecast of forecasts) {
    const list = byMonth.get(forecast.creditMonth) || [];
    list.push(forecast);
    byMonth.set(forecast.creditMonth, list);
  }
  /** Candidatos de abono no mês: crédito pendente, fora da categoria de salário e com o nome
   * identificando o abono. */
  const candidateIndexes = (list, month) => list.flatMap((event, index) => event.kind === 'schedule'
    && event.amount > 0 && !event.overdue && event.date.startsWith(month)
    && !(event.categoryId != null && salaryCategoryIds.has(event.categoryId))
    && ABONO_RE.test(names.get(event.id) || '')
    ? [index] : []);
  let result = events;
  const includedByMonth = new Map(included.map(item => [item.month, item]));
  for (const month of includedByMonth.keys()) {
    if (!representedMonths.has(month)) continue;
    const indexes = candidateIndexes(result, month);
    if (indexes.length === 1) {
      const [index] = indexes;
      result = result.filter((_, position) => position !== index);
    }
  }
  for (const [month, list] of byMonth) {
    if (list.length !== 1) continue;
    const [forecast] = list;
    const indexes = candidateIndexes(result, month);
    if (indexes.length !== 1) continue;
    const [index] = indexes;
    // O crédito já lançado no mês (mesmo sem vínculo com o agendamento) já está no
    // saldo: sai do líquido, como o `alreadyPosted` do salário, para não contar duas vezes.
    // Casa pelo valor do líquido para não confundir outro crédito da mesma categoria.
    const posted = postedCredits ? postedCredits(result[index].categoryId, month, forecast.amount) : 0;
    const amount = Math.max(0, forecast.amount - posted);
    if (amount === 0) {
      result = result.filter((_, position) => position !== index);
      continue;
    }
    result = result.map((event, position) => position === index
      ? { ...event, amount, source: forecast.source,
        sourceMonth: forecast.month, sourceDetail: 'abono' }
      : event);
  }
  return result;
}

module.exports = { salaryForecast, salaryBasisGap, abonoForecasts, includedAbonoMonths,
  applyPayslipSalary, applyPayslipAbono, isAbonoName };
