// daemon/setup.js
'use strict';
// @ts-check
// Probe de conexão do wizard de configuração inicial.
//
// Não toca no SDK singleton do daemon (actual/sdk.js) nem em config.actualBudget:
// cria uma instância PRÓPRIA do @actual-app/api com dataDir isolado, baixa o
// orçamento e lê o catálogo — tudo com os valores DIGITADOS no formulário, sem
// gravar nada em parameters.json/state.json. Durante setupNeeded o SDK do daemon
// recusa inicializar (`_initApi`, actual/sdk.js), então não há disputa pelo módulo.

const fs   = require('fs');
const path = require('path');
const config = require('../config/config.js');
const { allVars, validateValue } = require('../config/config-schema.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { authFields, isApiKeyRejected, redact } = require('../lib/actual-auth.js');
const { tryAcquireSdk } = require('./sdk-gate.js');

const PROBE_DIR = path.join(config.CACHE_DIR, 'setup-probe');
const PROBE_TIMEOUT_MS = 20_000;
// A MESMA regra do campo salvo (config-schema): antes de qualquer chamada ao
// SDK, a URL digitada passa pela política do schema. Sem isto o probe levaria a
// senha por http:// a um host público que o salvamento depois recusaria.
const SERVER_URL_SPEC = allVars().find(v => v.path === 'actual.serverUrl');

// O probe usa o singleton do @actual-app/api, o mesmo do daemon (actual/sdk.js).
// Ele segura o gate de SDK do daemon (sdk-gate.js) do início até a liberação:
// outro probe recebe `busy`, e ticks/applyEdit esperam em vez de inicializar o
// SDK por cima de uma chamada abandonada. Também protege o PROBE_DIR compartilhado.
const ABANDONED_MAX_MS = PROBE_TIMEOUT_MS * 3;

/**
 * Encerra o SDK do probe, apaga o dataDir e devolve o gate.
 * @param {any} api
 * @param {() => void} releaseGate
 */
async function _release(api, releaseGate) {
  // shutdown pode lançar após init falhar; o erro original é o que importa.
  try { await api.shutdown(); } catch {}
  try { _cleanupProbeDir(); } catch {}
  releaseGate();
}

/**
 * `_withTimeout` só abandona a espera: a chamada do SDK segue pendente. O gate
 * fica preso até ela assentar ou até ABANDONED_MAX_MS, o que vier primeiro;
 * assim o shutdown nunca ocorre depois que o daemon reassumiu o SDK, e uma
 * chamada que nunca assenta não prende o gate sem reiniciar o daemon.
 * @param {any} api
 * @param {Promise<unknown>[]} calls
 * @param {() => void} releaseGate
 */
function _releaseWhenSettled(api, calls, releaseGate) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const limite = new Promise(resolve => { timer = setTimeout(resolve, ABANDONED_MAX_MS); });
  timer?.unref();
  void Promise.race([Promise.allSettled(calls), limite])
    .finally(() => clearTimeout(timer))
    .then(() => _release(api, releaseGate));
}

function _cleanupProbeDir() {
  fs.rmSync(PROBE_DIR, { recursive: true, force: true });
}

/**
 * Corrida contra o relógio: servidor inalcançável não pode pendurar o request.
 * @template T
 * @param {Promise<T>} promise
 * @returns {Promise<T>}
 */
function _withTimeout(promise, context = createLocaleContext('pt-BR')) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() =>
      reject(Object.assign(new Error(context.t('setup:probe.timeout', { seconds: PROBE_TIMEOUT_MS / 1000 })), { code: 'timeout' })),
      PROBE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {{serverUrl?: string, password?: string, apiKey?: string, budgetId?: string, budgetName?: string}} params
 * @param {any} [apiRef] instância do @actual-app/api (injetável em teste)
 * @param {ReturnType<typeof createLocaleContext>} [context]
 * @returns {Promise<{ok: boolean, error?: string, code?: string, budgets?: {id:string,name:string}[],
 *   catalog?: {accounts: {id:string,name:string,offbudget:boolean}[],
 *              categories: {id:string,name:string,group:string}[],
 *              groups: {id:string,name:string,isIncome:boolean}[]}}>}
 */
async function probeConnection(params = {}, apiRef, context = createLocaleContext('pt-BR')) {
  const serverUrl  = String(params.serverUrl || '').trim();
  const password   = String(params.password || '');
  const apiKey     = String(params.apiKey || '').trim();
  const budgetId   = String(params.budgetId || '').trim();
  const budgetName = String(params.budgetName || '').trim();

  if (!serverUrl || !(password || apiKey)) {
    return { ok: false, code: 'required', error: context.t('setup:probe.required') };
  }
  // Política de URL do schema ANTES do SDK: http:// só vale na rede local.
  const urlError = validateValue(SERVER_URL_SPEC, serverUrl, context);
  if (urlError) return { ok: false, code: 'invalidUrl', error: urlError };
  const releaseGate = tryAcquireSdk();
  if (!releaseGate) {
    return { ok: false, code: 'busy', error: context.t('setup:probe.busy') };
  }

  try { _cleanupProbeDir(); } catch {}
  let api = apiRef;
  /** @type {Promise<unknown>[]} */
  const calls = [];
  let timedOut = false;
  /** @template T @param {Promise<T>} promise @returns {Promise<T>} */
  const guard = (promise) => {
    calls.push(promise);
    return _withTimeout(promise, context);
  };
  try {
    // O getBudgets() do SDK lê o dataDir antes de falar com o servidor.
    fs.mkdirSync(PROBE_DIR, { recursive: true, mode: 0o700 });
    api = api || require('@actual-app/api');
    await guard(api.init({
      serverURL: serverUrl, ...authFields({ apiKey, password }), dataDir: PROBE_DIR, verbose: false,
    }));

    if (!budgetId && !budgetName) {
      const budgets = await guard(api.getBudgets());
      return { ok: true, budgets: budgets.filter(b => b.groupId).map(b => ({
        id: String(b.groupId), name: String(b.name),
      })) };
    }

    let resolvedId = budgetId;
    if (!resolvedId) {
      const budgets = await guard(api.getBudgets());
      const match = budgets.find(b => b.name === budgetName);
      if (!match) {
        const names = budgets.map(b => `"${b.name}"`).join(', ') || context.t('setup:probe.none');
        return { ok: false, code: 'budgetMissing', error: context.t('setup:probe.budgetMissing', { budget: budgetName, names }) };
      }
      resolvedId = match.groupId;
    }

    await guard(api.downloadBudget(resolvedId));
    const contas = await guard(api.getAccounts());
    const grupos = await guard(api.getCategoryGroups());
    const categorias = [];
    for (const g of grupos) {
      for (const c of (g.categories || [])) categorias.push({ id: c.id, name: c.name, group: g.name });
    }
    return {
      ok: true,
      catalog: {
        accounts:   contas.map(a => ({ id: a.id, name: a.name, offbudget: Boolean(a.offbudget) })),
        categories: categorias,
        groups:     grupos.map(g => ({ id: g.id, name: g.name, isIncome: Boolean(g.is_income) })),
      },
    };
  } catch (e) {
    if (apiKey && isApiKeyRejected(e)) {
      return { ok: false, code: 'apiKeyRejected', error: context.t('setup:probe.apiKeyRejected') };
    }
    const detail = redact(e && e.message ? e.message : String(e), apiKey);
    timedOut = e?.code === 'timeout';
    return e?.code === 'timeout' ? { ok: false, code: 'timeout', error: detail }
      : { ok: false, code: 'providerError', error: context.t('setup:probe.providerError', { detail }) };
  } finally {
    if (timedOut) {
      // Responde `timeout` já; libera quando a chamada abandonada assentar.
      _releaseWhenSettled(api, calls, releaseGate);
    } else {
      await _release(api, releaseGate);
    }
  }
}

module.exports = { probeConnection, _withTimeout, _cleanupProbeDir, PROBE_DIR, PROBE_TIMEOUT_MS };
