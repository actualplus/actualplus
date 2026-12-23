'use strict';
// Pagamentos recorrentes sintéticos, passadas pelo detector REAL: a fixture
// descreve lançamentos com as formas do card — nomes do
// extrato, dois valores do mesmo favorecido, reajuste de telefonia, avulso
// dentro do mês, assinatura que trocou de cartão — e a saída é o que o card
// recebe em produção.
const dates = require('../../lib/dates.js');
const { detectRecurring } = require('../../actual/recorrencias.js');

function buildRecurringFixture(now = new Date('2026-06-12T14:00:00')) {
  const window = dates.rollingWindow(now, 400);
  const asOf = window.asOf;
  let seq = 0;
  const rows = [];
  const add = (description, category, account, charges) => {
    for (const [daysAgo, amount] of charges) {
      rows.push({ id: `r${++seq}`, date: dates.addDays(asOf, -daysAgo), amount, description, category, account });
    }
  };
  const monthly = (start, count, amount, step = 30) =>
    Array.from({ length: count }, (_, i) => [start + (count - 1 - i) * step, amount]);
  add('CAIXA ECONOMICA FEDERAL', '📅 Prestações', 'Conta Corrente A', monthly(18, 8, 150000));
  add('CLUBE ESPORTIVO DO BAIRRO', '🩺 Plano de saúde', 'Conta C', monthly(18, 7, 89000));
  add('OPERADORA CONECTA', '📱 Telefonia e Internet', 'Conta C',
    [...monthly(137, 4, 12000), ...monthly(17, 4, 13380)]);
  add('Aulas de natação', '🏊 Piscina', 'Conta C', [...monthly(18, 6, 25000), [42, 23800]]);
  add('SEGURADORA HORIZONTE', '🛡️ Seguro Pessoal', 'Conta C', monthly(17, 8, 3900));
  add('OpenAI', '☁️ Assinaturas Online', 'Cartão MC B', [...monthly(16, 3, 9990), ...monthly(16, 3, 349)]);
  add('APPLE.COM.BILL', '☁️ Assinaturas Online', 'Conta C', monthly(80, 4, 10990));
  return { ok: true, asOf, windowStart: window.start, nextRefreshAt: window.nextRefreshAt, ...detectRecurring(rows, asOf) };
}

module.exports = { buildRecurringFixture };
