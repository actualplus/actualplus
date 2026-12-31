'use strict';
// @ts-check
// Próximos passos — checklist CONSULTIVO do que falta configurar, avaliado
// contra o orçamento vivo. Existe porque campo opcional (ou coisa que só mora
// no próprio Actual) muda um número de manchete em silêncio: `receitaRecorrente`
// aceita string e nunca cai em `missing`, então um nome sem par no orçamento
// resolve para ele mesmo — a mediana de receita vira R$ 0 sem erro nenhum. É o
// mesmo caso, generalizado, de aporte sem agendamento, Fixos/Gasto livre vazios
// e folga diária sem pool no modo Envelope.
//
// Puro fato: `detectNextSteps` não sabe nada de texto, cor ou aba — isso vive em
// `web/configuracao-model.js`, do mesmo jeito que uma página não formata.

const config = require('../config/config.js');
const { resolveCategories } = require('./categories.js');
const { resolveAporteCategoryIds, aporteSchedulesPresent } = require('./aportes.js');
const { readBudgetMode } = require('./budget-semantics.js');

/** Ordem fechada de ids, a mesma do Plano Consciente (Fixos, Gasto livre, Reserva, Investimentos). */
const NEXT_STEP_IDS = Object.freeze([
  'receita-recorrente', 'fixos', 'gasto-livre',
  'aporte-reserva', 'aporte-investimentos', 'folga-envelope',
]);

/**
 * Nomes vivos (categoria E grupo) de fato marcados como receita no orçamento.
 * @param {import('better-sqlite3').Database} db
 * @returns {Set<string>}
 */
function _liveIncomeNames(db) {
  const names = new Set();
  const categoryRows = db.prepare(`
    SELECT c.name AS name FROM categories c
    JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0 AND g.tombstone = 0 AND g.is_income = 1
  `).all();
  for (const row of categoryRows) if (row.name) names.add(row.name);
  const groupRows = db.prepare(
    'SELECT name FROM category_groups WHERE tombstone = 0 AND is_income = 1'
  ).all();
  for (const row of groupRows) if (row.name) names.add(row.name);
  return names;
}

/**
 * @param {string[]} categoryIds
 * @param {boolean} schedulePresent
 * @param {number|undefined} ratioMin  piso percentual do pilar (razão)
 * @returns {boolean}
 */
function _aporteGap(categoryIds, schedulePresent, ratioMin) {
  if (!categoryIds.length) return true;
  // Piso percentual já dá alvo ao pilar; a agenda deixa de ser obrigatória.
  return !schedulePresent && !(ratioMin > 0);
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {any} ab
 * @returns {{id: string, facts: object}[]}
 */
function _detect(db, ab) {
  /** @type {{id: string, facts: object}[]} */
  const items = [];
  const resolved = resolveCategories(db, ab);

  if (resolved.recurringIncomeNames.length > 0) {
    const liveIncomeNames = _liveIncomeNames(db);
    const matches = resolved.recurringIncomeNames.some(name => liveIncomeNames.has(name));
    if (!matches) {
      items.push({
        id: 'receita-recorrente',
        facts: {
          configuredNames: resolved.recurringIncomeNames,
          liveIncomeNames: [...liveIncomeNames],
        },
      });
    }
  }

  if (resolved.fixedNames.length === 0) items.push({ id: 'fixos', facts: {} });
  if (resolved.guiltFreeNames.length === 0) items.push({ id: 'gasto-livre', facts: {} });

  const categoryIds = resolveAporteCategoryIds(db, ab);
  const present = aporteSchedulesPresent(db, ab);
  if (ab.savingsAccountName !== '' && _aporteGap(categoryIds.savings, present.savings, ab.savingsRatioMin)) {
    items.push({
      id: 'aporte-reserva',
      facts: { categoryResolved: categoryIds.savings.length > 0, schedulePresent: present.savings },
    });
  }
  if (ab.investmentAccountName !== '' && _aporteGap(categoryIds.investment, present.investment, ab.investmentRatioMin)) {
    items.push({
      id: 'aporte-investimentos',
      facts: { categoryResolved: categoryIds.investment.length > 0, schedulePresent: present.investment },
    });
  }

  const mode = readBudgetMode(db);
  const envelopeDailyCategories = Array.isArray(ab.envelopeDailyCategories) ? ab.envelopeDailyCategories : [];
  if (mode === 'envelope' && envelopeDailyCategories.length === 0) {
    items.push({ id: 'folga-envelope', facts: {} });
  }

  return items;
}

/**
 * Avalia a config GRAVADA (`ab`) contra a cópia local do SQLite (`db`).
 *
 * `db` ilegível/orçamento não baixado devolve `[]`, nunca lança — quem chama
 * (rota HTTP) decide o que `null` × `[]` significa nesse ponto; aqui o
 * contrato é só "não derrube o tick por causa de uma lista consultiva".
 *
 * @param {import('better-sqlite3').Database} db
 * @param {any} [ab] config.actualBudget
 * @returns {{id: string, facts: object}[]}
 */
function detectNextSteps(db, ab = config.actualBudget) {
  try {
    return _detect(db, ab);
  } catch {
    return [];
  }
}

module.exports = { NEXT_STEP_IDS, detectNextSteps };
