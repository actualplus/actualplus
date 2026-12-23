'use strict';
// @ts-check

const { loadState, saveState } = require('../lib/utils.js');
const { nomearEspelhos } = require('./conexoes.js');

/**
 * Valida uma descoberta completa e deduplica IDs sem alterar a ordem.
 * Qualquer descritor inválido invalida a resposta inteira para impedir que
 * uma resposta parcial substitua o último catálogo confiável.
 *
 * @param {unknown} value
 * @returns {Array<{id:string, institutionName:string}>}
 */
function normalizeDiscoveredItems(value) {
  if (!Array.isArray(value) || value.length === 0) return [];
  /** @type {Array<{id:string, institutionName:string}>} */
  const normalized = [];
  const seen = new Set();
  for (const raw of value) {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    const institutionName = typeof raw?.institutionName === 'string'
      ? raw.institutionName.trim()
      : '';
    if (!id || !institutionName) return [];
    if (!seen.has(id)) {
      seen.add(id);
      normalized.push({ id, institutionName });
    }
  }
  return normalized;
}

/**
 * IDs cadastrados manualmente pelo fluxo oficial (Dashboard → aplicação →
 * Demo → Itens Conectados, ou o guia do Passport): a API pessoal não lista
 * itens (`GET /v2/items` não está disponível), então o operador copia o ID
 * de cada conexão. Aceita strings e descritores para reaproveitar configuração
 * existente; o nome é opcional e cai num rótulo neutro.
 * @param {unknown} value
 * @returns {Array<{id:string, institutionName:string}>}
 */
function configuredItemDescriptors(value) {
  if (!Array.isArray(value)) return [];
  /** @type {Array<{id:string, institutionName:string}>} */
  const result = [];
  const seen = new Set();
  for (const raw of value) {
    const item = typeof raw === 'string'
      ? { id: raw.trim(), institutionName: '' }
      : raw && typeof raw === 'object'
        ? { id: String(raw.id ?? '').trim(), institutionName: String(raw.institutionName ?? '').trim() }
        : null;
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push({ id: item.id, institutionName: item.institutionName || `Item ${item.id.slice(0, 8)}` });
  }
  return result;
}

/**
 * @param {unknown} value
 * @param {{
 *   now?:Date,
 *   saveState?:(updates:Record<string,any>)=>void,
 * }} [deps]
 * @returns {PluggyItemsCatalog|null}
 */
function persistDiscoveredItems(value, {
  now = new Date(),
  saveState: writeState = saveState,
} = {}) {
  const items = normalizeDiscoveredItems(value);
  if (items.length === 0) return null;
  const catalog = { items, discoveredAt: now.toISOString() };
  writeState({ pluggyItemsCatalog: catalog });
  return catalog;
}

/**
 * Os itens Pluggy ativos: os descobertos agora (`currentItems`), senão o último
 * catálogo persistido, completado pelos IDs registrados na configuração.
 * Catálogo inválido nunca vira lista parcial; a ausência é lista vazia — só os
 * recursos adicionais da API dependem dele, nunca o bank sync do Actual.
 * @param {{currentItems?:unknown, state?:Record<string,any>, configuredItemIds?:unknown}} [options]
 * @returns {PluggyItemDescriptor[]}
 */
function resolvePluggyItems(options = {}) {
  const {
    currentItems = [],
    state = loadState(),
  } = options;
  const names = state?.pluggyConexoes ?? {};
  const current = normalizeDiscoveredItems(currentItems);
  if (current.length > 0) return nomearEspelhos(current, names);
  const catalog = normalizeDiscoveredItems(state?.pluggyItemsCatalog?.items);
  // Configuração existente é reaproveitada com segurança: IDs oficiais
  // registrados em pluggy.itemIds e vínculos de investimento já gravados nas
  // contas (contas[].investimentoItemIds). Nunca derivamos IDs de
  // /accounts/{id}, que pode ser o item agregador.
  const config = require('../config/config.js');
  const configuredIds = 'configuredItemIds' in options
    ? options.configuredItemIds
    : config.pluggy?.itemIds ?? [];
  const investmentIds = 'configuredItemIds' in options
    ? []
    : (config.actualBudget?.contas || []).flatMap(conta => conta.investimentoItemIds || []);
  const configured = configuredItemDescriptors([...(configuredIds || []), ...investmentIds]).map(item => {
    const known = typeof names[item.id]?.institutionName === 'string' ? names[item.id].institutionName : '';
    return known && item.institutionName === `Item ${item.id.slice(0, 8)}` ? { ...item, institutionName: known } : item;
  });
  if (catalog.length === 0) return nomearEspelhos(configured, names);
  const seen = new Set(catalog.map(item => item.id));
  return nomearEspelhos([...catalog, ...configured.filter(item => !seen.has(item.id))], names);
}

module.exports = {
  normalizeDiscoveredItems,
  configuredItemDescriptors,
  persistDiscoveredItems,
  resolvePluggyItems,
};
