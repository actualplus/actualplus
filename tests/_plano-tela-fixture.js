// @ts-check
'use strict';
// Plano sintético para a tela: Fixos com holerite, categoria zerada, conta fixa em 100%,
// excesso em Gasto livre, abatimento e diferença não explicada.
const fixtures = require('../tools/screenshots/fixtures');

const LONG_NAME = 'Assinaturas e serviços digitais da casa';
const category = (name, spent, budgeted) => ({ name, spent, budgeted, transactions: [] });
const zone = categories => {
  const sum = key => categories.reduce((total, item) => total + item[key], 0);
  return { spent: sum('spent'), budgeted: sum('budgeted'),
    groups: [{ group: 'Grupo', spent: sum('spent'), budgeted: sum('budgeted'), categories }] };
};

/** @param {{fill?: 'vazio'|'meio'|'cheio', regime?: string, slip?: boolean,
 *   envelope?: boolean}} [options] */
function screenPayload({ fill = 'cheio', regime = 'current', slip = true, envelope = false } = {}) {
  const data = /** @type {any} */ (structuredClone(fixtures.plano));
  const scale = { vazio: 0, meio: 0.5, cheio: 1 }[fill];
  const cents = value => Math.round(value * scale);
  const fixed = zone([category(LONG_NAME, cents(90_000), cents(90_000)),
    category('Aluguel', cents(250_000), cents(240_000)), category('Sem uso', 0, 0)]);
  const free = zone([category('Restaurantes e delivery do fim de semana', cents(180_000), cents(100_000)),
    category('Passeios', cents(-5_000), 0), category('Presentes', 0, 0)]);
  const payroll = { total: cents(60_000), consignado: cents(30_000), contribuicao: cents(20_000),
    saude: cents(10_000), outro: 0, consignadoPrincipal: 0, consignadoSemComposicao: 0 };
  Object.assign(data, { regime, fixos: fixed, guiltFree: free,
    other: zone([category('Sem destino', 0, 0)]) });
  if (slip) {
    Object.assign(data.fixos, { budgetSpent: fixed.spent, spent: fixed.spent + payroll.total, payroll });
    data.investimento = { payroll: cents(40_000), budgetNet: cents(20_000),
      payrollExtraordinary: cents(7_000) };
    data.income.payroll = { state: 'regular', regularNet: 700_000, regularBasis: 900_000,
      matchedRegularNet: 700_000, matchedRegularBasis: 900_000,
      matchedRegularRetentions: 200_000, matchedRegularCompensation: 0,
      extraordinaryCreditedNet: 0 };
    data.payslipClosing = fill === 'vazio' ? null : { retained: 200_000, terms: [
      { key: 'fixed', amount: payroll.total }, { key: 'investment', amount: cents(40_000) },
      { key: 'amortization', amount: cents(50_000) },
      { key: 'unexplained', amount: 200_000 - payroll.total - cents(90_000) }] };
  } else {
    data.income.payroll = { state: 'none' };
    data.investimento = { payroll: 0, budgetNet: cents(20_000) };
    data.payslipClosing = null;
  }
  data.pillars.savings = { amount: 0, pct: 0, target: 0, targetAmount: 0, targetKind: 'amount',
    ok: true, state: 'ok' };
  if (envelope) {
    data.budgetSemantics = { mode: 'envelope', available: true };
    for (const part of [data.fixos, data.guiltFree, data.other]) {
      part.capacity = part.budgeted;
      for (const item of part.groups.flatMap(group => group.categories)) {
        Object.assign(item, { allocated: item.budgeted, carriedIn: 0, capacity: item.budgeted,
          available: item.budgeted - item.spent,
          state: item.spent > item.budgeted ? 'overspent' : 'funded' });
      }
    }
  }
  return data;
}

module.exports = { screenPayload, LONG_NAME };
