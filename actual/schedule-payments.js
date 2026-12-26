'use strict';
// @ts-check
// Intenção de pagamento gravada ANTES do lançamento: os lançamentos que o
// agendamento já tinha. É o que permite à repetição (erro, resposta perdida)
// reconhecer a transação já criada e não lançar outra. `unconfirmed`: o envio
// voltou sem lançamento vinculado, e lançar de novo poderia duplicar.

const { createDocumentStore } = require('../lib/document-store.js');

/** `day`: o dia da tentativa, a data que o lançamento dela leva sem regra em contrário
 * (ausente em intenção gravada antes dele existir). `posted`: o lançamento observado.
 * @typedef {{before: string[], account: string, day?: string, posted?: string,
 *   unconfirmed?: boolean}} PaymentIntent */

const documents = createDocumentStore({
  nome: 'schedule-payments', versao: 1, padrao: () => ({}),
});

/** @param {string} scheduleId @param {string} dueDate */
const keyOf = (scheduleId, dueDate) => `${scheduleId}@${dueDate}`;

/** @param {string} scheduleId @param {string} dueDate @returns {PaymentIntent|null} */
function readIntent(scheduleId, dueDate) {
  return documents.ler()[keyOf(scheduleId, dueDate)] ?? null;
}

/** @param {string} scheduleId @param {string} dueDate @param {PaymentIntent|null} intent */
function writeIntent(scheduleId, dueDate, intent) {
  documents.atualizar(document => {
    if (intent) document[keyOf(scheduleId, dueDate)] = intent;
    else delete document[keyOf(scheduleId, dueDate)];
    return document;
  });
}

module.exports = { readIntent, writeIntent };
