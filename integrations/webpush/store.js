'use strict';
// @ts-check
// Registro das subscriptions de Web Push, uma por aparelho.
//
// Documento `push-subscriptions` do banco único (`lib/db.js`, arquivo 0600): ele
// guarda as chaves que decifram os payloads deste servidor para aquele aparelho.

const path   = require('path');
const config = require('../../config/config.js');
const { createDocumentStore, MANTER } = require('../../lib/document-store.js');

/** JSON legado, só para a importação única. */
const SUBSCRIPTIONS_FILE = path.join(config.CACHE_DIR, 'push-subscriptions.json');

/**
 * @typedef {{ endpoint: string, keys: { p256dh: string, auth: string }, createdAt: number }} PushSubscription
 */

const SUBSCRIPTIONS_DOCUMENT = {
  nome: 'push-subscriptions', versao: 1, padrao: () => [],
  migrar: doc => (Array.isArray(doc) ? doc.filter(s => s && typeof s.endpoint === 'string') : []),
};

const documents = createDocumentStore({ ...SUBSCRIPTIONS_DOCUMENT, arquivoLegado: SUBSCRIPTIONS_FILE });

/**
 * Documento ausente ou ilegível devolve lista vazia em vez de explodir: o push
 * é acessório, e derrubar o tick por causa dele seria trocar uma notificação
 * perdida por um sync perdido.
 * @returns {PushSubscription[]}
 */
function loadSubscriptions() {
  try { return documents.ler(); }
  catch { return []; }
}

/** @param {PushSubscription[]} subscriptions */
function saveSubscriptions(subscriptions) {
  documents.gravar(subscriptions);
}

// O daemon faz POST no endpoint gravado: aceitar qualquer https deixaria uma
// sessão apontá-lo para a rede interna. Entram só os push services dos browsers
// (Chrome/FCM, Firefox, Safari e Edge/WNS).
const PUSH_HOSTS         = new Set(['fcm.googleapis.com']);
const PUSH_HOST_SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

/** @param {string} endpoint @returns {boolean} */
function isAllowedEndpoint(endpoint) {
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  return PUSH_HOSTS.has(url.hostname) || PUSH_HOST_SUFFIXES.some(s => url.hostname.endsWith(s));
}

/**
 * Valida o `PushSubscription.toJSON()` que o browser mandou. Retorna a forma
 * normalizada ou null — o endpoint vem de dentro do browser, mas chega por
 * HTTP, então é entrada não confiável como qualquer outra.
 * @param {any} raw
 * @returns {PushSubscription|null}
 */
function normalizeSubscription(raw) {
  if (!raw || typeof raw.endpoint !== 'string') return null;

  if (!isAllowedEndpoint(raw.endpoint)) return null;

  const p256dh = raw.keys?.p256dh;
  const auth   = raw.keys?.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  // 65 bytes e 16 bytes em base64url. Chave torta aqui vira erro de cifra
  // muito depois, num tick, longe do request que a introduziu.
  if (Buffer.from(p256dh, 'base64url').length !== 65) return null;
  if (Buffer.from(auth, 'base64url').length !== 16) return null;

  return { endpoint: raw.endpoint, keys: { p256dh, auth }, createdAt: Date.now() };
}

/**
 * Grava uma subscription. Endpoint é a identidade do aparelho: reinscrever o
 * mesmo aparelho substitui a entrada em vez de duplicar (senão cada abertura
 * do app somaria uma cópia e o aparelho receberia N notificações iguais).
 * @param {PushSubscription} subscription
 */
function addSubscription(subscription) {
  documents.atualizar(/** @param {PushSubscription[]} list */ list => [
    ...list.filter(s => s.endpoint !== subscription.endpoint), subscription,
  ]);
}

/**
 * @param {string} endpoint
 * @returns {boolean} true se havia o que remover
 */
function removeSubscription(endpoint) {
  let removed = false;
  documents.atualizar(/** @param {PushSubscription[]} list */ list => {
    const remaining = list.filter(s => s.endpoint !== endpoint);
    removed = remaining.length !== list.length;
    return removed ? remaining : MANTER;
  });
  return removed;
}

/**
 * Apaga todas as inscrições (aparelho perdido: encerrar as sessões não basta,
 * a inscrição continuaria recebendo push com dados financeiros).
 * @returns {number} quantas havia
 */
function clearSubscriptions() {
  let count = 0;
  // Grava mesmo com a leitura vazia: um JSON legado ilegível agora poderia ser
  // importado depois, com o aparelho perdido ainda dentro.
  documents.atualizar(/** @param {PushSubscription[]} list */ list => {
    count = list.length;
    return [];
  });
  return count;
}

/** @param {string} endpoint @returns {boolean} */
function hasSubscription(endpoint) {
  return loadSubscriptions().some(s => s.endpoint === endpoint);
}

module.exports = {
  SUBSCRIPTIONS_FILE, SUBSCRIPTIONS_DOCUMENT,
  loadSubscriptions, saveSubscriptions, normalizeSubscription, isAllowedEndpoint,
  addSubscription, removeSubscription, hasSubscription, clearSubscriptions,
};
