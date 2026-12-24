'use strict';
// @ts-check
// Preferências gravadas pela tela: contas favoritas, itens dispensados, tom dos
// textos e o aviso de versão nova.
//
// Documento PRÓPRIO no banco único (`lib/db.js`), separado do `state`: o que a
// tela grava não disputa o mesmo documento que o tick do daemon.

const path   = require('path');
const config = require('../config/config.js');
const { createDocumentStore, MANTER } = require('./document-store.js');

/** JSON legado, só para a importação única. */
const PREFERENCES_FILE = path.join(config.CACHE_DIR, 'preferences.json');

/** @typedef {'tars'|'desativado'} Sarcasm */
/** @typedef {{ favoriteAccounts: string[], dismissedNextSteps: string[], sarcasmo: Sarcasm, avisarVersaoNova: boolean }} Preferences */

const SARCASM_MODES = Object.freeze(['tars', 'desativado']);

/** @param {unknown} value @returns {Sarcasm} */
function normalizeSarcasm(value) {
  return value === 'tars' ? 'tars' : 'desativado';
}

/** @returns {Preferences} */
function _empty() {
  return {
    favoriteAccounts: [], dismissedNextSteps: [], sarcasmo: 'desativado', avisarVersaoNova: true,
  };
}

/** @param {any} parsed @returns {Preferences} */
function _normalize(parsed) {
  const favorites = Array.isArray(parsed?.favoriteAccounts) ? parsed.favoriteAccounts : [];
  const dismissed = Array.isArray(parsed?.dismissedNextSteps) ? parsed.dismissedNextSteps : [];
  return {
    favoriteAccounts: favorites.filter(id => typeof id === 'string' && id),
    dismissedNextSteps: dismissed.filter(id => typeof id === 'string' && id),
    sarcasmo: normalizeSarcasm(parsed?.sarcasmo),
    avisarVersaoNova: parsed?.avisarVersaoNova !== false,
  };
}

const PREFERENCES_DOCUMENT = {
  nome: 'preferences', versao: 1, padrao: _empty, migrar: _normalize,
};

const documents = createDocumentStore({ ...PREFERENCES_DOCUMENT, arquivoLegado: PREFERENCES_FILE });

/**
 * Documento ausente, ilegível ou editado à mão devolve preferências vazias em
 * vez de explodir: a página Contas continua servindo a lista completa, que é o
 * comportamento anterior a este módulo.
 * @returns {Preferences}
 */
function loadPreferences() {
  try { return documents.ler(); }
  catch { return _empty(); }
}

/**
 * Inclui ou retira um id de uma das listas, sob a trava de escrita. Só grava
 * quando a lista muda, e sempre o documento INTEIRO.
 * @param {'favoriteAccounts'|'dismissedNextSteps'} field
 * @param {string} id @param {boolean} present
 * @returns {string[]} a lista que ficou valendo
 */
function _toggle(field, id, present) {
  return documents.atualizar(/** @param {Preferences} doc */ doc => {
    const current = doc[field];
    if (current.includes(id) === present) return MANTER;
    const next = present ? [...current, id] : current.filter(existing => existing !== id);
    return { ...doc, [field]: next };
  })[field];
}

/**
 * A chave é o ID da conta, nunca o nome: renomear a conta no app do Actual não
 * pode apagar a marcação em silêncio (ver "Conta tem DOIS nomes" no CLAUDE.md).
 * @param {string} id
 */
function _isConfiguredAccount(id) {
  return (config.actualBudget.accounts || []).some(account => account.id === id);
}

/**
 * Marca ou desmarca uma conta como favorita.
 *
 * @param {string} id id da conta no Actual (o mesmo de AB_ACCOUNTS)
 * @param {boolean} favorite
 * @param {(id: string) => boolean} [isEligible] critério extra além da configuração — a página
 *   mostra a estrela em toda conta on-budget aberta do orçamento, e a API aceita as mesmas
 * @returns {string[]|null} lista nova, ou null quando o id não é elegível
 *   — o handler HTTP traduz null em 400, como faz com normalizeSubscription
 */
function setFavoriteAccount(id, favorite, isEligible = () => false) {
  if (typeof id !== 'string') return null;
  // Desmarcar o que já está salvo é sempre permitido (conta que saiu do orçamento).
  const alreadySaved = !favorite && loadPreferences().favoriteAccounts.includes(id);
  if (!alreadySaved && !_isConfiguredAccount(id) && !isEligible(id)) return null;

  return _toggle('favoriteAccounts', id, favorite);
}

/**
 * Dispensa (ou reativa) um item da lista consultiva "Próximos passos".
 *
 * A chave é o ID do item, sem fingerprint: dispensar é dizer "é de propósito",
 * e isso vale até o usuário reativar. ID de item já resolvido fica no arquivo
 * sem efeito.
 *
 * @param {string} id um de `NEXT_STEP_IDS` (`actual/proximos-passos.js`)
 * @param {boolean} dismissed
 * @returns {string[]|null} lista nova, ou null quando o id não é reconhecido
 *   — o handler HTTP traduz null em 400, como faz com `setFavoriteAccount`
 */
function setNextStepDismissed(id, dismissed) {
  const { NEXT_STEP_IDS } = require('../actual/proximos-passos.js');
  if (typeof id !== 'string' || !NEXT_STEP_IDS.includes(id)) return null;

  return _toggle('dismissedNextSteps', id, dismissed);
}

/**
 * Liga ou desliga a sobreposição de textos TARS. O valor inválido devolve null
 * (o handler responde 400) em vez de cair em "desativado" em silêncio: escrita
 * não é leitura, e aceitar qualquer coisa esconderia um cliente quebrado.
 * @param {unknown} value
 * @returns {Sarcasm|null}
 */
function setSarcasm(value) {
  if (!SARCASM_MODES.includes(/** @type {Sarcasm} */ (value))) return null;
  const sarcasmo = /** @type {Sarcasm} */ (value);
  documents.atualizar(/** @param {Preferences} doc */ doc => ({ ...doc, sarcasmo }));
  return sarcasmo;
}

/**
 * Liga ou desliga a consulta diária de versão nova. Só booleano: `null` em
 * qualquer outro caso, pelo mesmo motivo de `setSarcasm`.
 * @param {unknown} value
 * @returns {boolean|null}
 */
function setUpdateNotice(value) {
  if (typeof value !== 'boolean') return null;
  documents.atualizar(/** @param {Preferences} doc */ doc => ({ ...doc, avisarVersaoNova: value }));
  return value;
}

module.exports = {
  PREFERENCES_FILE, PREFERENCES_DOCUMENT, SARCASM_MODES,
  loadPreferences, setFavoriteAccount, setNextStepDismissed, setSarcasm,
  setUpdateNotice,
};
