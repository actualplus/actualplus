'use strict';
// @ts-check
const { createFormatters } = require('./theme.js');
const { makeT } = require('./localize.js');

/** @param {any} period @param {any} [context] */
function big4ReferenceNote(period, context = null) {
  const t = makeT(context, 'email');
  const f = createFormatters(context);
  const fmtValue = value => f.fmt(value);
  const received = period.receivedIncome ?? period.incomeMtd ?? 0;
  const amount = period.income ?? period.projectedIncome ?? 0;
  const reference = period.incomeReference;
  if (reference?.source === 'unavailable') {
    return t('big4Reference.unavailable',
      'Entradas até agora: {{received}}. Histórico insuficiente e sem receita-base projetada — percentuais indisponíveis.',
      { received: fmtValue(received) });
  }
  if (reference?.source === 'median' && reference.amount >= amount) {
    return t('big4Reference.medianLow',
      'Entradas até agora: {{received}}. Receita-base mensal: {{amount}}. Base: mediana da receita {{kind}} de {{months}} meses fechados na janela dos últimos 6 meses. {{percentages}} Margem estimada não representa saldo disponível.', {
      received: fmtValue(received), amount: fmtValue(amount),
      kind: reference.recurring ? t('big4Reference.recurring', 'recorrente') : t('big4Reference.total', 'total'),
      months: reference.months,
      percentages: amount > 0
        ? t('big4Reference.provisional', 'Percentuais provisórios.')
        : t('big4Reference.medianZero', 'Mediana zero — percentuais indisponíveis.'),
    });
  }
  if (reference?.source === 'median') {
    return t('big4Reference.medianHigh',
      'Entradas até agora: {{received}}. Receita-base mensal: {{amount}} (recebida + agendada, acima da mediana de {{median}}). Percentuais provisórios. Margem estimada não representa saldo disponível.', {
      received: fmtValue(received), amount: fmtValue(amount), median: fmtValue(reference.amount),
    });
  }
  return t('big4Reference.projected',
    'Entradas até agora: {{received}}. Percentuais provisórios sobre receita-base mensal projetada de {{amount}}{{insufficient}}.', {
    received: fmtValue(received), amount: fmtValue(amount),
    insufficient: reference ? t('big4Reference.insufficient', ' (histórico insuficiente para a mediana)') : '',
  });
}

module.exports = { big4ReferenceNote };
