'use strict';
// @ts-check
// Fixtures sintéticas da página de Tags. Os números saem do mesmo relatório de
// produção (`catalogReport`/`tagDetail`), não de constantes copiadas à mão.
const { catalogReport, tagDetail } = require('../../actual/tags-report.js');

const COVERAGE = { from: '2025-07-01', to: '2026-06-30' };

/** @param {string} id @param {string} date @param {number|null} amount @param {string} notes @param {string} category @param {any} [extra] */
const row = (id, date, amount, notes, category, extra = {}) => ({
  id, date, amount, notes, payeeName: 'Loja', payeeId: 'p1', categoryId: 'c-' + category, categoryName: category,
  accountId: 'a1', accountName: 'Conta B', flowKind: amount === null ? 'despesa' : amount < 0 ? 'despesa' : 'receita',
  currency: 'BRL', offBudget: false, transferAccount: null, ...extra,
});

const REGISTERED = [
  { id: 'tag-viagem', tag: 'Viagem', color: '#6f8bfa', description: 'Férias e fins de semana fora', hidden: false },
  { id: 'tag-trabalho', tag: 'trabalho', color: '#f59e0b', description: 'Cursos e ferramentas', hidden: false },
  { id: 'tag-casa', tag: 'casa', color: '#22c55e', description: null, hidden: false },
  { id: 'tag-saude', tag: 'saúde', color: '#ef4444', description: null, hidden: false },
  { id: 'tag-presentes', tag: 'presentes', color: null, description: null, hidden: false },
  { id: 'tag-assinaturas', tag: 'assinaturas', color: '#a78bfa', description: null, hidden: false },
  { id: 'tag-arquivada', tag: 'arquivada', color: '#64748b', description: null, hidden: true },
];

const MEDIO = [
  row('m1', '2026-02-03', -48000, '#viagem passagem', 'Lazer'),
  row('m2', '2026-03-10', -32000, '#viagem hotel', 'Lazer'),
  row('m3', '2026-04-12', 12000, '#viagem reembolso', 'Lazer'),
  row('m4', '2026-05-02', -18000, '#trabalho curso', 'Educação'),
  row('m5', '2026-06-08', -9000, '#férias-2026 camping', 'Lazer'),
  row('m6', '2026-06-09', -7000, 'sem tag', 'Mercado'),
];

const CHEIO = [
  row('c1', '2025-07-04', -62000, '#viagem férias de julho', 'Lazer'),
  row('c2', '2025-07-18', -15000, '#viagem jantar', 'Restaurantes'),
  row('c3', '2025-08-02', -28000, '#casa sofá', 'Casa'),
  row('c4', '2025-08-22', -9000, '#assinaturas streaming', 'Assinaturas'),
  row('c5', '2025-09-05', -36000, '#saúde dentista', 'Saúde'),
  row('c6', '2025-09-19', -21000, '#trabalho notebook', 'Educação'),
  row('c7', '2025-10-01', 780000, '#salario outubro', 'Salário'),
  row('c8', '2025-10-12', -54000, '#viagem passagem', 'Lazer'),
  row('c9', '2025-11-08', -12000, '#presentes aniversário', 'Presentes'),
  row('c10', '2025-11-23', -16000, '#casa manutenção', 'Casa'),
  row('c11', '2025-12-02', -44000, '#viagem réveillon', 'Lazer'),
  row('c12', '2025-12-18', -25000, '#presentes natal', 'Presentes'),
  row('c13', '2026-01-06', -31000, '#saúde exames', 'Saúde'),
  row('c14', '2026-01-20', -11000, '#assinaturas música', 'Assinaturas'),
  row('c15', '2026-02-03', -48000, '#viagem carnaval', 'Lazer'),
  row('c16', '2026-02-14', -19000, '#casa faxina', 'Casa'),
  row('c17', '2026-03-09', -26000, '#trabalho curso', 'Educação'),
  row('c18', '2026-03-21', -8000, '#férias-2026 camping', 'Lazer'),
  row('c19', '2026-04-02', 9000, '#viagem reembolso', 'Lazer'),
  row('c20', '2026-04-17', -33000, '#saúde academia', 'Saúde'),
  row('c21', '2026-05-05', -13000, '#viagem hotel', 'Lazer'),
  row('c22', '2026-05-25', -7500, '#assinaturas nuvem', 'Assinaturas'),
  row('c23', '2026-06-01', -52000, '#viagem passagem', 'Lazer'),
  row('c24', '2026-06-07', -14000, '#viagem jantar', 'Restaurantes'),
  row('c25', '2026-06-10', null, '#viagem transfer não lançado', 'Lazer'),
  row('c26', '2026-06-10', -900, '#viagem', 'Lazer', { flowKind: 'transferencia', transferAccount: 'Poupança' }),
  row('c27', '2026-06-11', -1100, '#viagem', 'Lazer', { currency: 'USD', accountName: 'Conta Global (USD)' }),
  row('c28', '2026-06-11', -1500, '#viagem', 'Lazer', { offBudget: true }),
  row('c29', '2026-06-09', -4200, 'sem tag', 'Mercado'),
  row('c30', '2026-06-12', -3800, '#trabalho café', 'Restaurantes'),
  row('c31', '2026-06-12', -2200, '#saúde farmácia', 'Saúde'),
];

/** @param {'vazio'|'medio'|'cheio'} kind */
function buildTagsFixture(kind) {
  const rows = kind === 'vazio' ? [] : kind === 'medio' ? MEDIO : CHEIO;
  const registered = kind === 'vazio' ? [] : REGISTERED;
  const incluirOcultas = true;
  const catalogo = catalogReport(rows, registered, { ...COVERAGE, incluirOcultas });
  return {
    catalogo: { ok: true, ...catalogo },
    resumo: tag => {
      const detail = tagDetail(rows, registered, { ...COVERAGE, tag });
      return detail ? { ok: true, ...detail } : { ok: false, error: 'not_found' };
    },
  };
}

module.exports = { buildTagsFixture, COVERAGE };
