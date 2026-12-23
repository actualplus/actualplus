'use strict';
// @ts-check
/**
 * accounts.js — resolve a configuração de contas contra o orçamento VIVO.
 *
 * Este projeto teve por muito tempo dois espaços de nome para a mesma conta:
 * o rótulo do `AB_ACCOUNTS` (casado por **id**) e o nome dentro do orçamento
 * (casado por **nome**, em `SELECT ... WHERE name = ?`). Renomear a conta no
 * app do Actual quebrava o segundo sem tocar no primeiro, e a falha era MUDA —
 * a query devolvia `undefined`, o fluxo saía zerado e o número aparecia na tela
 * como se fosse real. Caso típico: uma conta renomeada no app fazia o cabeçalho
 * de Relatórios anunciar um valor diferente do movimentado.
 *
 * `actual/accounts-check.js` DENUNCIA essa divergência; este módulo a torna
 * inofensiva. A configuração é chaveada por id (`config.actualBudget.contas`),
 * e aqui o id vira o nome que a conta tem no orçamento AGORA. O código a
 * jusante segue perguntando por nome — o que muda é de onde o nome vem.
 *
 * Os dois módulos continuam existindo porque respondem perguntas diferentes:
 * resolver por id conserta a renomeação, mas não a conta APAGADA no app do
 * Actual, que é o que a checagem por tick reporta.
 */

const config = require('../config/config.js');

/**
 * @typedef {object} ResolvedAccounts
 * @property {string[]} creditCardNames
 * @property {string[]} loanNames
 * @property {string[]} overdraftNames
 * @property {Record<string, number>} overdraftLimits  nome vivo → centavos (só com limite > 0)
 * @property {string[]} pluggyNames
 * @property {string} investmentName   '' quando a conta não existe mais
 * @property {string} savingsName
 * @property {Map<string, string>} nameById      id → nome vivo
 * @property {Map<string, string>} rotuloByName  nome vivo → rótulo configurado
 */

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{contas?: any[]}} [ab] `config.actualBudget` (injetável para teste)
 * @returns {ResolvedAccounts}
 */
function resolveAccounts(db, ab = config.actualBudget) {
  const linhas = db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0').all();
  const nameById = new Map(linhas.map(l => [l.id, l.name]));

  const creditCardNames = [];
  const loanNames = [];
  const overdraftNames = [];
  const pluggyNames = [];
  /** @type {Record<string, number>} */
  const overdraftLimits = {};
  const rotuloByName = new Map();
  let investmentName = '';
  let savingsName = '';

  for (const conta of (ab.contas || [])) {
    // Conta configurada que sumiu do orçamento não entra em lista nenhuma: uma
    // query `WHERE name IN (…)` com o rótulo morto casaria zero linhas de
    // qualquer jeito, e `accounts-check` já alerta sobre o sumiço.
    const nome = nameById.get(conta.id);
    if (!nome) continue;

    rotuloByName.set(nome, conta.rotulo);

    if (conta.papel === 'cartao')       creditCardNames.push(nome);
    if (conta.papel === 'emprestimo')   loanNames.push(nome);
    if (conta.papel === 'investimento') investmentName = nome;
    if (conta.papel === 'reserva')      savingsName = nome;
    if (conta.pluggy)                   pluggyNames.push(nome);

    if (conta.chequeEspecial !== null && conta.chequeEspecial !== undefined) {
      overdraftNames.push(nome);
      if (conta.chequeEspecial > 0) overdraftLimits[nome] = conta.chequeEspecial;
    }
  }

  return {
    creditCardNames, loanNames, overdraftNames, overdraftLimits,
    pluggyNames, investmentName, savingsName, nameById, rotuloByName,
  };
}

/**
 * Nome vivo de uma conta pelo PAPEL. Atalho para os consumidores que só querem
 * a conta de reserva ou a de investimento.
 * @param {import('better-sqlite3').Database} db
 * @param {'investimento'|'reserva'} papel
 * @returns {string} '' quando não há conta com esse papel, ou ela sumiu
 */
function accountNameByRole(db, papel) {
  const resolvido = resolveAccounts(db);
  return papel === 'investimento' ? resolvido.investmentName : resolvido.savingsName;
}

/**
 * Nomes VIVOS das contas de aporte, para os consumidores que recebem o nome
 * pronto e fazem `WHERE name = ?` lá dentro (`_computeAccountGoal`,
 * `computeReserveHealth`, `_buildMonthlySpendingReport`, `big4Cfg`).
 *
 * Abre o banco por conta própria porque esses call sites estão fora de um
 * `withDb` — é um open de SQLite a mais por relatório, desprezível perto do que
 * eles já consultam, e não vale um cache: cache de nome de conta é exatamente o
 * que voltaria a errar depois de uma renomeação.
 *
 * A distinção dos dois fracassos é deliberada:
 *
 *   • banco ILEGÍVEL (ainda não baixado, ABI quebrada) ⇒ devolve o rótulo
 *     configurado. Não sabemos nada; manter o comportamento anterior é o menos
 *     pior, e quem falhar depois falha com o erro de verdade.
 *   • conta AUSENTE do orçamento ⇒ devolve ''. Aqui sabemos que sumiu, e o ''
 *     faz os consumidores devolverem `null` em vez de um número inventado.
 *     `accounts-check.js` é quem avisa o usuário.
 *
 * @returns {{investmentName: string, savingsName: string}}
 */
function aporteAccountNames() {
  const ab = config.actualBudget;
  try {
    const { withDb } = require('./db.js');
    const resolvido = withDb(db => resolveAccounts(db));
    return { investmentName: resolvido.investmentName, savingsName: resolvido.savingsName };
  } catch {
    return {
      investmentName: ab.investmentAccountName,
      savingsName:    ab.savingsAccountName,
    };
  }
}

/**
 * Catálogo do orçamento para os `dataSource` do formulário de configuração:
 * contas, categorias e grupos, para o usuário ESCOLHER em vez de digitar.
 *
 * Digitar era a origem de metade dos problemas que esta migração ataca — nome
 * com emoji, espaço a mais, acento trocado, e a lista simplesmente não casava,
 * em silêncio.
 *
 * Diferente de `fetchCategoryCatalog` (actual/insights.js), que serve aos
 * `<select>` da revisão manual e por isso exclui grupos de receita e ocultos:
 * aqui NADA é filtrado. `categorias.receitaRecorrente` aponta justamente para
 * categorias de receita, e `categorias.transferencia` para o grupo Xfers — os
 * dois sumiriam do formulário sob aquele filtro.
 *
 * @returns {Promise<{accounts: {id: string, name: string, offbudget: boolean}[],
 *                    categories: {id: string, name: string, group: string}[],
 *                    groups: {id: string, name: string, isIncome: boolean}[]}>}
 */
async function fetchBudgetCatalog() {
  if (config.actualBudget.directDbPath) {
    const { withDb } = require('./db.js');
    return withDb(db => ({
      accounts: db.prepare(
        'SELECT id, name, offbudget FROM accounts WHERE tombstone = 0 ORDER BY sort_order, name'
      ).all().map(r => ({ id: r.id, name: r.name, offbudget: !!r.offbudget })),
      categories: db.prepare(`
        SELECT c.id AS id, c.name AS name, g.name AS grp
        FROM categories c JOIN category_groups g ON c.cat_group = g.id
        WHERE c.tombstone = 0 AND g.tombstone = 0
        ORDER BY g.sort_order, c.sort_order
      `).all().map(r => ({ id: r.id, name: r.name, group: r.grp })),
      groups: db.prepare(
        'SELECT id, name, is_income FROM category_groups WHERE tombstone = 0 ORDER BY sort_order, name'
      ).all().map(r => ({ id: r.id, name: r.name, isIncome: !!r.is_income })),
    }));
  }

  const { loadActualAPI } = require('./sdk.js');
  const ab = await loadActualAPI();
  const contas = await ab.getAccounts();
  const grupos = await ab.getCategoryGroups();
  const categorias = [];
  for (const g of grupos) {
    for (const c of (g.categories || [])) categorias.push({ id: c.id, name: c.name, group: g.name });
  }
  return {
    accounts: contas.map(a => ({ id: a.id, name: a.name, offbudget: Boolean(a.offbudget) })),
    categories: categorias,
    groups: grupos.map(g => ({ id: g.id, name: g.name, isIncome: Boolean(g.is_income) })),
  };
}

/**
 * Contas de cheque especial e o limite de cada uma, por nome vivo. A conta é de
 * cheque especial quando o perfil Open Finance tem limite contratado OU a
 * configuração marca `chequeEspecial`; o limite é o contratado, senão o da
 * configuração, senão `null`. Regra única dos fatos das leituras e da posição
 * financeira — um critério que só olhasse a configuração deixava de fora a
 * conta cujo limite vem da Pluggy.
 * @param {ResolvedAccounts} resolved  `resolveAccounts(db)`
 * @param {Map<string, any>} financialProfiles  perfis resolvidos, por id de conta
 * @returns {Map<string, number|null>}  nome vivo → limite em centavos
 */
function overdraftLimitsByName(resolved, financialProfiles) {
  /** @type {Map<string, number|null>} */
  const limits = new Map();
  for (const name of resolved.overdraftNames) limits.set(name, resolved.overdraftLimits[name] ?? null);
  for (const [id, profile] of financialProfiles) {
    const contracted = profile?.overdraft?.contracted;
    const name = resolved.nameById.get(id);
    if (contracted != null && name) limits.set(name, contracted);
  }
  return limits;
}

module.exports = { resolveAccounts, overdraftLimitsByName, accountNameByRole, aporteAccountNames, fetchBudgetCatalog };
