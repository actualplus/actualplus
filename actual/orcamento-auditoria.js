'use strict';
// @ts-check
// Identidade do orçamento na trilha de auditoria. O produtor (`actual/sdk.js`)
// e a leitura MCP precisam da MESMA chave: derivá-la só da configuração evita
// que o evento gravado antes da resolução do sync id fique num orçamento e a
// consulta procure em outro.
//
// Nenhum efeito no load: o módulo só lê `metadata.json` (sem SDK, rede ou
// escrita) quando a fonte MCP pede as chaves antigas de um orçamento por nome.

const fs = require('node:fs');
const path = require('node:path');

const CHAVE_SEM_CONFIG = 'local';

/** @param {unknown} value @returns {string} */
function texto(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Chave canônica, estável antes e depois de o SDK resolver o sync id.
 * @param {{budgetId?: string, budgetName?: string}} [actual]
 * @returns {string}
 */
function identidadeDoOrcamento(actual = {}) {
  return texto(actual.budgetId) || texto(actual.budgetName) || CHAVE_SEM_CONFIG;
}

/**
 * Orçamentos cujo nome é exatamente o procurado. É a mesma regra de seleção do
 * produtor (`_resolveSyncId`, que usa `find` nesta lista). A função é pura e
 * recebe a lista já carregada: nem SDK nem rede.
 * @param {Array<{name?: string, groupId?: string}>} budgets
 * @param {string} budgetName
 * @returns {Array<{name?: string, groupId?: string}>}
 */
function orcamentosComNome(budgets, budgetName) {
  const nome = texto(budgetName);
  if (!nome || !Array.isArray(budgets)) return [];
  return budgets.filter(budget => texto(budget?.name) === nome);
}

/**
 * Catálogo local dos orçamentos, no mesmo formato de `getBudgets()`
 * (`name`/`groupId`). Só lê `metadata.json`; não abre o SDK.
 * @param {{dataDir?: string}} [actual]
 * @returns {Array<{name: string, groupId: string}>}
 */
function orcamentosLocais(actual = {}) {
  const dataDir = texto(actual.dataDir);
  if (!dataDir) return [];
  /** @type {Array<{name: string, groupId: string}>} */
  const orcamentos = [];
  /** @type {fs.Dirent[]} */
  let entradas;
  try { entradas = fs.readdirSync(dataDir, { withFileTypes: true }); }
  catch { return []; }
  for (const entrada of entradas) {
    if (!entrada.isDirectory()) continue;
    try {
      const metadata = JSON.parse(
        fs.readFileSync(path.join(dataDir, entrada.name, 'metadata.json'), 'utf8'));
      const name = texto(metadata?.budgetName);
      const groupId = texto(metadata?.groupId);
      if (name && groupId) orcamentos.push({ name, groupId });
    } catch { /* orçamento sem metadata legível não contribui com chave antiga */ }
  }
  return orcamentos;
}

/**
 * Chaves de leitura do orçamento da sessão. Com `budgetId` explícito, só ele.
 * Por nome, a chave canônica mais o grupo do orçamento efetivamente escolhido;
 * se o mesmo nome aponta para grupos diferentes no catálogo local, não há
 * seleção segura: a consulta fica ambígua em vez de juntar históricos.
 * @param {{budgetId?: string, budgetName?: string, dataDir?: string}} [actual]
 * @returns {{chaves: string[], ambiguo: boolean}}
 */
function resolverOrcamento(actual = {}) {
  const identidade = identidadeDoOrcamento(actual);
  if (texto(actual.budgetId)) return { chaves: [identidade], ambiguo: false };
  const nome = texto(actual.budgetName);
  if (!nome) return { chaves: [identidade], ambiguo: false };
  const grupos = [...new Set(orcamentosComNome(orcamentosLocais(actual), nome)
    .map(budget => texto(budget.groupId))
    .filter(Boolean))];
  if (grupos.length > 1) return { chaves: [], ambiguo: true };
  return { chaves: grupos.length === 1 ? [identidade, grupos[0]] : [identidade], ambiguo: false };
}

module.exports = { CHAVE_SEM_CONFIG, identidadeDoOrcamento, orcamentosComNome, resolverOrcamento };
