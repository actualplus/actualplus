'use strict';
// @ts-check
// Compromisso mensal de aporte: "quanto eu me comprometi a levar para
// Investimentos e para a Reserva neste mês".
//
// O alvo é o MAIOR entre o piso percentual da receita-base
// (`plano.investmentRatioMin`/`savingsRatioMin`, `aporteTargets`) e o aporte
// AGENDADO no Actual — os agendamentos que carregam a categoria de
// investimento/reserva (`scheduledAportesForMonth`). O agendado sozinho deixava
// o pilar sem alvo em todo mês em que a agenda não caía (aporte semestral,
// agenda que começa meses à frente); o piso garante o mínimo, e agenda maior
// que ele continua mandando.
//
// Este módulo é a fonte única dos DOIS usos do compromisso: o alvo dos pilares
// Investimentos/Reserva (Plano, Big-4, Big-4 projetado, horizonte longo) e a
// parcela reservada da folga diária ("posso gastar hoje"). Consumidor novo lê
// daqui.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { scheduleParts } = require('./schedule-split.js');
const { expandSchedule } = require('./cash-events.js');

/**
 * Ids das categorias que marcam um agendamento como aporte.
 * Resolve por NOME de categoria (não por conta): a mesma chave que
 * `INVESTMENT_CATEGORY_NAME`/`SAVINGS_CATEGORY_NAME` já declaram, e a única que
 * funciona para um agendamento — ele não tem conta de destino quando o aporte
 * não é uma transferência nativa do Actual.
 *
 * @param {any} db
 * @param {any} [planConfig]
 * @returns {{investment: string|null, savings: string|null}}
 */
function resolveAporteCategoryIds(db, planConfig = config.actualBudget) {
  // A configuração guarda `{id, rotulo, tipo}`; `byName` casa por nome. Resolver
  // contra o orçamento vivo é o que mantém o alvo de pilar de pé depois de uma
  // renomeação — e o que impede a referência de virar `null` calado, que zerava
  // o compromisso do mês inteiro. String continua valendo como nome literal.
  const { resolveCategories } = require('./categories.js');
  const vivos = resolveCategories(db, planConfig);
  const byName = name => {
    if (!name) return null;
    const row = db.prepare('SELECT id FROM categories WHERE name = ? AND tombstone = 0').get(name);
    return row ? row.id : null;
  };
  return {
    investment: byName(vivos.investmentName),
    savings: byName(vivos.savingsName),
  };
}

/**
 * Ocorrências deste agendamento dentro do mês pedido.
 *
 * A âncora é `rule.start`, NÃO `next_date`. Assim que o aporte do mês dispara, o
 * Actual empurra `next_date` para o mês seguinte — expandir a partir dele
 * apagaria o compromisso do mês corrente justamente depois de ele ter sido
 * cumprido, e o alvo do pilar cairia a zero no dia do aporte. Regra de ocorrência
 * única (o Actual grava uma data ISO crua em vez de JSON) não tem `start`: aí
 * `next_date` é a própria âncora.
 *
 * @param {{_date: string|null, next_date: number|null}} row
 * @param {Date} monthEnd  Último dia do mês (limite superior da expansão)
 * @param {Set<number>} monthSet  Conjunto de um mês só, no formato YYYYMM
 * @returns {number}
 */
function _occurrencesInMonth(row, monthEnd, monthSet) {
  let anchor = Number(row.next_date) || 0;
  if (typeof row._date === 'string' && row._date.startsWith('{')) {
    try {
      const rule = JSON.parse(row._date);
      if (typeof rule.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rule.start)) {
        anchor = Number(rule.start.replace(/-/g, ''));
      }
    } catch { /* regra ilegível: `next_date` continua valendo como âncora */ }
  }
  if (!anchor) return 0;
  return expandSchedule(row._date, anchor, monthEnd, monthSet).length;
}

/**
 * Aporte de SAÍDA de uma linha de `v_schedules` em cada zona, em centavos positivos. Só saída é
 * compromisso: agendamento POSITIVO na mesma categoria é resgate previsto —
 * somá-lo abateria o compromisso, e o pilar passaria a exigir menos justamente
 * no mês em que se planeja tirar dinheiro de lá. Agendamento dividido conta só
 * a parte de cada zona.
 *
 * @param {{_amount: any, _actions: string|null}} row
 * @param {{investment: string|null, savings: string|null}} categoryIds
 * @returns {{investment: number, savings: number}}
 */
function _aporteByZone(row, categoryIds) {
  const zones = { investment: 0, savings: 0 };
  if (!row._actions) return zones;
  for (const { amount, categoryId } of scheduleParts(row._actions, Number(row._amount) || 0)) {
    if (!categoryId || amount >= 0) continue;
    if (categoryId === categoryIds.investment) zones.investment -= amount;
    else if (categoryId === categoryIds.savings) zones.savings -= amount;
  }
  return zones;
}

/**
 * Compromisso de aporte do mês, em centavos, por zona.
 *
 * Mês sem ocorrência de agendamento devolve 0 — é o alvo de um mês em que não
 * havia compromisso, e não um erro. Como o pilar é de piso (`floor`), qualquer
 * aporte cumpre um alvo zero: o que entrou naquele mês foi bônus.
 *
 * @param {any} db
 * @param {string} monthStr  'YYYY-MM'
 * @param {any} [planConfig]
 * @returns {{investment: number, savings: number,
 *            categoryIds: {investment: string|null, savings: string|null}}}
 */
function scheduledAportesForMonth(db, monthStr, planConfig = config.actualBudget) {
  const categoryIds = resolveAporteCategoryIds(db, planConfig);
  const totals = { investment: 0, savings: 0, categoryIds };
  if (!categoryIds.investment && !categoryIds.savings) return totals;

  const [year, month] = monthStr.split('-').map(Number);
  const monthEnd = dates.endOfMonth(new Date(year, month - 1, 1));
  const monthSet = new Set([year * 100 + month]);

  const rows = db.prepare(
    'SELECT _amount, _actions, _date, next_date FROM v_schedules WHERE tombstone = 0 AND completed = 0'
  ).all();

  for (const row of rows) {
    const zones = _aporteByZone(row, categoryIds);
    if (!zones.investment && !zones.savings) continue;
    const occurrences = _occurrencesInMonth(row, monthEnd, monthSet);
    totals.investment += zones.investment * occurrences;
    totals.savings += zones.savings * occurrences;
  }
  return totals;
}

/**
 * Alvo de UMA zona: o maior entre o piso percentual e o agendado.
 * @param {number} scheduled  centavos
 * @param {number} income     receita-base do pilar, em centavos
 * @param {number} ratio      piso, razão de 0 a 1
 * @returns {{amount: number, kind: 'amount'|'ratio', ratio: number|null}}
 */
function _zoneTarget(scheduled, income, ratio) {
  const floor = income > 0 && ratio > 0 ? Math.round(income * ratio) : 0;
  if (floor > scheduled) return { amount: floor, kind: 'ratio', ratio };
  return { amount: scheduled, kind: 'amount', ratio: null };
}

/**
 * Alvo dos pilares de aporte: o MAIOR entre o piso percentual da receita-base
 * (`plano.investmentRatioMin`/`savingsRatioMin`) e o aporte agendado do mês.
 *
 * Só o agendamento deixava o pilar sem alvo em todo mês em que a agenda não cai
 * (aporte semestral, agenda que começa daqui a meses) — o Plano lia "Sem aporte
 * agendado" e não acompanhava nada. O piso garante o mínimo; a agenda maior que
 * ele continua mandando. Empate fica com a agenda, que é o compromisso real.
 *
 * `kind` diz qual unidade venceu, e é ela que a tela imprime: `ratio` vira
 * `targetRatio` em `evaluatePillar`, `amount` vira `targetAmount`. Fonte única —
 * Plano, folga diária (via `budgeted`), Big-4, Projeção e horizonte longo leem
 * daqui.
 *
 * @param {{investment: number, savings: number}} scheduled  agendado do mês, centavos
 * @param {number} income  receita-base do pilar, centavos
 * @param {{investment?: number, savings?: number}} ratios  pisos, razão de 0 a 1
 */
function aporteTargets(scheduled, income, ratios) {
  return {
    investment: _zoneTarget(scheduled.investment || 0, income, ratios.investment || 0),
    savings: _zoneTarget(scheduled.savings || 0, income, ratios.savings || 0),
  };
}

/**
 * Existe pelo menos um agendamento ATIVO de aporte (saída) em cada zona? É
 * presença, não ocorrência no mês — um aporte anual não acende isto mesmo
 * fora do seu mês, ao contrário de `scheduledAportesForMonth`. MESMO
 * perímetro (`tombstone=0 AND completed=0`), sem a expansão de data.
 *
 * @param {any} db
 * @param {any} [ab]
 * @returns {{investment: boolean, savings: boolean}}
 */
function aporteSchedulesPresent(db, ab = config.actualBudget) {
  const categoryIds = resolveAporteCategoryIds(db, ab);
  const present = { investment: false, savings: false };
  if (!categoryIds.investment && !categoryIds.savings) return present;

  const rows = db.prepare(
    'SELECT _amount, _actions FROM v_schedules WHERE tombstone = 0 AND completed = 0'
  ).all();
  for (const row of rows) {
    const zones = _aporteByZone(row, categoryIds);
    if (zones.investment) present.investment = true;
    if (zones.savings) present.savings = true;
  }
  return present;
}

module.exports = {
  resolveAporteCategoryIds,
  scheduledAportesForMonth,
  aporteTargets,
  aporteSchedulesPresent,
  _occurrencesInMonth,
};
