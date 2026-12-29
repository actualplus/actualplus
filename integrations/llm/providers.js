// @ts-check
'use strict';
// Registro dos provedores de LLM: qual adaptador fala com cada um e o que significa
// "configurado". O principal é `config.llm.provider`; a reserva, `config.llm.backupProvider`.
// A projeção em config/config.js resolve os campos de cada provedor (`config.llm.providers`).

const anthropic = require('./anthropic.js');
const openai = require('./openai.js');

/** Anthropic fala o Messages API; os demais, chat completions (a OpenAI com o adaptador dela). */
const ADAPTERS = { anthropic, openai: openai.official, deepseek: openai, custom: openai };

/** @param {string} id */
function adapterFor(id) {
  return /** @type {Record<string, any>} */ (ADAPTERS)[id] || anthropic;
}

/**
 * Um provedor está pronto para chamar? Nuvem: chave. Customizado: URL e modelo (a chave é
 * opcional — servidor local).
 * @param {{id?: string, apiKey?: string, baseUrl?: string, model?: string}|null|undefined} p
 */
function providerReady(p) {
  if (!p) return false;
  if (p.id === 'custom') return Boolean(p.baseUrl && p.model);
  return Boolean(p.apiKey);
}

/**
 * Alguma chamada ao LLM pode sair? Olha o principal. Aceita a projeção só com os campos
 * planos (`apiKey`…), como os testes antigos a montam.
 * @param {any} llm  `config.llm`
 */
function llmConfigured(llm) {
  return providerReady({ id: llm?.provider, apiKey: llm?.apiKey, baseUrl: llm?.baseUrl, model: llm?.model });
}

/**
 * Cadeia de provedores de uma chamada: principal e, se houver, a reserva (já configurada).
 * @param {any} llm  `config.llm`
 * @returns {Array<{id: string, role: 'primary'|'backup', cfg: any, adapter: any}>}
 */
function providerChain(llm) {
  const primary = llm.providers?.[llm.provider] || {
    id: llm.provider, apiKey: llm.apiKey, model: llm.model, fallbackModel: llm.fallbackModel,
    baseUrl: llm.baseUrl || llm.openaiBaseUrl,
  };
  /** @type {Array<{id: string, role: 'primary'|'backup', cfg: any, adapter: any}>} */
  const chain = [{ id: llm.provider, role: 'primary', cfg: primary, adapter: adapterFor(llm.provider) }];
  const backup = llm.backupProvider ? llm.providers?.[llm.backupProvider] : null;
  if (backup && backup.id !== llm.provider && providerReady(backup) && backup.model) {
    chain.push({ id: backup.id, role: 'backup', cfg: backup, adapter: adapterFor(backup.id) });
  }
  return chain;
}

/**
 * O `llm` do formulário sobre o que está salvo: campo ausente no rascunho vale o
 * salvo; campo mandado (mesmo vazio) vence. É o que o teste de conexão usa para
 * testar tanto os valores digitados quanto os já gravados.
 * @param {any} saved @param {any} draft
 */
function mergeLlmDraft(saved, draft) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const d = draft && typeof draft === 'object' ? draft : {};
  const out = { ...s, ...d };
  for (const id of ['anthropic', 'openai', 'deepseek', 'custom']) {
    const a = s[id] && typeof s[id] === 'object' ? s[id] : null;
    const b = d[id] && typeof d[id] === 'object' ? d[id] : null;
    if (a || b) out[id] = { ...a, ...b };
  }
  return out;
}

/** Todos os provedores da cadeia (principal e reserva) aceitam chamada de ferramentas. @param {any} llm */
function toolsSupported(llm) {
  return providerChain(llm).every(entry => entry.adapter.supportsTools === true);
}

module.exports = { adapterFor, providerReady, llmConfigured, providerChain, mergeLlmDraft, toolsSupported };
