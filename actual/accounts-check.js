'use strict';
// @ts-check
/**
 * accounts-check.js — integridade entre a configuração de contas e o orçamento.
 *
 * Este projeto tem DOIS espaços de nome para a mesma conta, e eles só coincidem
 * por convenção:
 *
 *   1. o rótulo do `AB_ACCOUNTS` (`id:Nome`), com que `fetchBalances`
 *      (`actual/sdk.js`) etiqueta os saldos — e é essa chave que
 *      `netWorthHistory` grava e que `_resolveNetWorthHistory` lê;
 *   2. o nome da conta dentro do orçamento, que `_buildAccountsReport`,
 *      `_getAccountType` e as buscas por `SAVINGS_ACCOUNT_NAME` /
 *      `INVESTMENT_ACCOUNT_NAME` usam (`SELECT ... WHERE name = ?`).
 *
 * Renomear uma conta no app do Actual quebra o segundo sem tocar no primeiro, e
 * a falha é MUDA: a query devolve `undefined`, o fluxo da conta sai zerado e o
 * número aparece na tela como se fosse o valor real. Acontece quando uma conta é
 * renomeada: o cabeçalho de Relatórios passa a anunciar um resgate menor do que o
 * real. `computeReserveHealth` ao menos logava um `warn`; o
 * cabeçalho não avisava nada, e o pilar Reserva do Big-4 ficou sem veredito.
 *
 * Daí esta verificação: uma query por tick que compara os dois espaços de nome e
 * devolve o que diverge. Não conserta nada — só torna o silêncio audível.
 */
const config = require('../config/config.js');
const { withDb } = require('./db.js');

/**
 * @typedef {object} AccountConfigCheck
 * @property {boolean} ok            nada divergente
 * @property {boolean} available     a checagem conseguiu ler o orçamento
 * @property {{id: string, label: string, actual: string}[]} renamed
 * @property {{id: string, label: string}[]} missing
 * @property {{varName: string, name: string}[]} unresolved
 * @property {string|null} fingerprint  identidade do conjunto de problemas
 */

/** Nome da var de ambiente por trás de cada nome de conta configurado. */
const NAMED_ACCOUNT_VARS = [
  ['SAVINGS_ACCOUNT_NAME', 'savingsAccountName'],
  ['INVESTMENT_ACCOUNT_NAME', 'investmentAccountName'],
];

/**
 * @param {import('better-sqlite3').Database} db
 * @param {object} [ab] config.actualBudget (injetável para teste)
 * @returns {AccountConfigCheck}
 */
function _check(db, ab = config.actualBudget) {
  const linhas = db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0').all();
  const porId = new Map(linhas.map(l => [l.id, l.name]));
  const nomesVivos = new Set(linhas.map(l => l.name));

  const renamed = [];
  const missing = [];
  for (const conta of (ab.accounts || [])) {
    const nomeReal = porId.get(conta.id);
    if (nomeReal === undefined) missing.push({ id: conta.id, label: conta.name });
    else if (nomeReal !== conta.name) renamed.push({ id: conta.id, label: conta.name, actual: nomeReal });
  }

  // Contas nomeadas por var própria: aqui não há id para ancorar, então o único
  // teste possível é "existe alguém com esse nome?".
  const unresolved = [];
  for (const [varName, chave] of NAMED_ACCOUNT_VARS) {
    const nome = ab[chave];
    if (nome && !nomesVivos.has(nome)) unresolved.push({ varName, name: nome });
  }

  const ok = renamed.length === 0 && missing.length === 0 && unresolved.length === 0;
  return {
    ok,
    available: true,
    renamed,
    missing,
    unresolved,
    // Ordenado porque a ordem natural aqui é a de `AB_ACCOUNTS`, e reordenar
    // essa lista no .env é uma edição inócua que mudaria o fingerprint e
    // dispararia um alerta idêntico ao anterior. O gate compara strings: um
    // alerta por CONJUNTO de problemas depende de a mesma divergência gerar
    // sempre a mesma chave.
    fingerprint: ok ? null : [
      ...renamed.map(r => `renamed:${r.id}:${r.label}→${r.actual}`),
      ...missing.map(m => `missing:${m.id}:${m.label}`),
      ...unresolved.map(u => `unresolved:${u.varName}:${u.name}`),
    ].sort().join('|'),
  };
}

/**
 * Compara `AB_ACCOUNTS` (e os nomes de conta configurados) com o orçamento.
 *
 * Falha ao abrir o banco devolve `available:false` em vez de estourar: esta é
 * uma verificação de higiene, e derrubar o tick por causa dela trocaria um
 * número errado por nenhum número.
 *
 * @param {import('better-sqlite3').Database} [db] handle já aberto
 * @param {object} [ab] config.actualBudget — injetável pelo mesmo motivo do
 *   `planConfig` de `_buildMonthlySpendingReport`: deixa o teste exercitar
 *   combinações de config sem tocar no .env do processo.
 * @returns {AccountConfigCheck}
 */
function checkAccountConfig(db, ab = config.actualBudget) {
  const vazio = {
    ok: true, available: false, renamed: [], missing: [], unresolved: [], fingerprint: null,
  };
  try {
    return db ? _check(db, ab) : withDb(handle => _check(handle, ab));
  } catch {
    return vazio;
  }
}

/**
 * Linhas de log/alerta legíveis. Vive aqui e não no pipeline porque o texto
 * nomeia o modo de falha — é conhecimento de domínio, não orquestração.
 * @param {AccountConfigCheck} check
 * @returns {string[]}
 */
function describeAccountConfig(check) {
  const linhas = [];
  for (const r of check.renamed) {
    linhas.push(`conta "${r.label}" (AB_ACCOUNTS) chama-se "${r.actual}" no orçamento`
      + ' — saldos e histórico ficam sob o rótulo antigo e buscas por nome falham em silêncio');
  }
  for (const m of check.missing) {
    linhas.push(`conta "${m.label}" (${m.id}) não existe mais no orçamento — remova de AB_ACCOUNTS`);
  }
  for (const u of check.unresolved) {
    linhas.push(`${u.varName}="${u.name}" não corresponde a nenhuma conta`
      + ' — o fluxo dessa conta sai ZERADO, sem erro');
  }
  return linhas;
}

module.exports = { checkAccountConfig, describeAccountConfig };
