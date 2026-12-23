'use strict';
// @ts-check
// Envio de Web Push. Fachada sobre crypto.js (cifra), vapid.js (identidade) e
// store.js (registro de aparelhos).
//
// O daemon nunca fala com o aparelho: ele posta o corpo cifrado na URL do push
// service (Apple/Google) que veio na subscription, e o serviço entrega pela
// conexão persistente que o sistema operacional já mantém. Por isso a
// notificação chega com o app fechado — quem acorda é o service worker.

const config = require('../../config/config.js');
const { request, log, warn, errMsg } = require('../../lib/utils.js');
const { encryptPayload } = require('./crypto.js');
const { buildVapidHeaders } = require('./vapid.js');
const {
  loadSubscriptions, removeSubscription, clearSubscriptions, isAllowedEndpoint,
} = require('./store.js');

// Quanto o push service guarda a mensagem se o aparelho estiver offline. Uma
// janela de sync (4h) é o horizonte em que este alerta ainda é notícia; passou
// disso, o próximo tick já conta uma história mais atual.
const TTL_SECONDS = 4 * 60 * 60;

// Subscription morta é permanente por spec (RFC 8030 §7.3): o aparelho
// desinstalou o PWA ou o serviço rotacionou o endpoint. Mantê-la no arquivo
// faria todo tick tentar e falhar para sempre.
const GONE_STATUSES = new Set([404, 410]);

// Teto do CORPO de todo push: o iOS mostra no máximo 256 caracteres e corta o
// resto calado, no meio da linha e sem reticência (medido em 26/09/2026: oito
// atrasados somavam 259 e a última linha terminou em "R$ 350,00 ·"). Conta em
// unidades UTF-16, que é o que o iOS conta — um emoji vale dois.
const PUSH_BODY_MAX = 256;

/**
 * Corta o corpo para `PUSH_BODY_MAX`. Com várias linhas, só entram linhas
 * inteiras e o que não coube vira "e mais N", que avisa que a lista continua no
 * app. Uma linha só, longa demais, termina em reticência.
 * @param {string} body
 * @param {(count: number) => string} [more] rótulo localizado para o que sobrou
 * @returns {string}
 */
function fitPushBody(body, more = count => `e mais ${count}`) {
  if (body.length <= PUSH_BODY_MAX) return body;
  const lines = body.split('\n');
  for (let shown = lines.length - 1; shown > 0; shown--) {
    const fitted = [...lines.slice(0, shown), more(lines.length - shown)].join('\n');
    if (fitted.length <= PUSH_BODY_MAX) return fitted;
  }
  let out = '';
  for (const ch of body) {
    if (out.length + ch.length > PUSH_BODY_MAX - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** @returns {boolean} */
function isConfigured() {
  const { enable, publicKey, privateKey, subject } = config.webpush;
  return Boolean(enable && publicKey && privateKey && subject);
}

/**
 * Envelope do Declarative Web Push (WebKit, iOS 18.4+).
 *
 * O ganho não é cosmético: `navigate` é resolvido PELO BROWSER, sem JavaScript.
 * Não passa por `clients.openWindow()` — que o iOS ignora com o PWA encerrado,
 * abrindo no `start_url` (WebKit 263687) — nem depende de `postMessage`
 * sobreviver ao resume (WebKit 268797). Os dois bugs que o destino pendente da
 * v2.120.1 contorna deixam de estar no caminho.
 *
 * E remove um risco: hoje, se o service worker falhar em mostrar a notificação,
 * o iOS pode cobrar a subscription (`userVisibleOnly`). No formato declarativo a
 * própria mensagem é o fallback, então não há penalidade por falha do JS.
 *
 * `8030` é o valor mágico que opta a mensagem pelo parsing declarativo — é
 * homenagem à RFC 8030, e precisa ser número.
 *
 * **O espelho legado (title/body/path/tag/badge no topo) é transitório.** Um
 * aparelho com o service worker ANTIGO recebe este payload novo; sem os campos
 * que ele conhece, mostraria a notificação genérica — e essa genérica VENCE a
 * proposta declarativa do browser. Pode sair quando não houver mais SW antigo
 * em campo.
 *
 * @param {{title: string, body?: string, path?: string, tag?: string, badge?: number}} notification
 * @param {{publicUrl?: string, more?: (count: number) => string}} [opts]  injetável para teste
 * @returns {object} envelope declarativo, ou só o formato legado sem URL pública
 */
function buildPushPayload(notification, opts = {}) {
  const publicUrl = (opts.publicUrl ?? config.frontend.publicUrl ?? '').replace(/\/$/, '');
  const path = notification.path || '/';
  // Todo push passa por aqui: é o único lugar que precisa conhecer o teto.
  const body = typeof notification.body === 'string' ? fitPushBody(notification.body, opts.more) : notification.body;
  const legacy = {
    title: notification.title,
    body,
    path,
    tag: notification.tag,
    badge: notification.badge,
  };
  // Sem URL pública não há `navigate` absoluto, e `navigate` é obrigatório: um
  // envelope declarativo sem ele é inválido. Melhor o formato antigo, que
  // funciona, do que um declarativo quebrado.
  if (!publicUrl) return legacy;

  const declared = {
    title: notification.title,
    body,
    navigate: `${publicUrl}${path}`,
    tag: notification.tag,
  };
  // `app_badge` ausente deixa o ícone como está; zero o limpa. São afirmações
  // diferentes, e é por isso que o push de transações novas não manda badge.
  if (typeof notification.badge === 'number') declared.app_badge = notification.badge;

  return { web_push: 8030, notification: declared, ...legacy };
}

/**
 * Envia para um aparelho.
 * @param {import('./store.js').PushSubscription} subscription
 * @param {object} payload  serializado como JSON e cifrado
 * @returns {Promise<{ok: boolean, status: number, gone: boolean, blocked?: boolean}>}
 *   `blocked`: destino fora dos push services; nada foi enviado.
 */
async function sendWebPush(subscription, payload) {
  // Demo: Web Push desligado — a barreira fica antes de cifrar/enviar.
  require('../../lib/demo.js').assertAvailable('webpush');
  const { endpoint, keys } = subscription;
  // Inscrições gravadas antes da lista também passam por ela.
  if (!isAllowedEndpoint(endpoint)) return { ok: false, status: 0, gone: true, blocked: true };
  const body = encryptPayload(JSON.stringify(payload), keys.p256dh, keys.auth);

  const res = await request(endpoint, {
    method: 'POST',
    headers: {
      ...buildVapidHeaders(endpoint, config.webpush),
      'Content-Type':     'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL:                String(TTL_SECONDS),
    },
  }, body);

  const status = res.status ?? 0;
  return { ok: status >= 200 && status < 300, status, gone: GONE_STATUSES.has(status) };
}

/**
 * Envia para os aparelhos inscritos, podando os que responderem 404/410 e os de
 * destino não suportado. Nunca lança: push é acessório e não pode custar o tick.
 * @param {{title: string, body?: string, path?: string, tag?: string, badge?: number}} notification
 * @param {{more?: (count: number) => string, endpoint?: string}} [opts]
 *   `endpoint`: só a inscrição gravada com ele (nenhuma, se não houver).
 * @returns {Promise<{sent: number, failed: number, pruned: number}>}
 */
async function broadcastWebPush(notification, opts = {}) {
  if (require('../../lib/demo.js').enabled()) return { sent: 0, failed: 0, pruned: 0 };
  const payload = buildPushPayload(notification, opts);
  const subscriptions = loadSubscriptions()
    .filter(s => opts.endpoint === undefined || s.endpoint === opts.endpoint);
  const result = { sent: 0, failed: 0, pruned: 0 };
  if (subscriptions.length === 0) return result;

  for (const subscription of subscriptions) {
    const host = _endpointHost(subscription.endpoint);
    try {
      const { ok, status, gone, blocked } = await sendWebPush(subscription, payload);
      if (ok) {
        result.sent++;
      } else if (gone) {
        removeSubscription(subscription.endpoint);
        result.pruned++;
        log(blocked
          ? `  🧹 Subscription de destino não suportado removida (${host})`
          : `  🧹 Subscription expirada removida (${host}, HTTP ${status})`);
      } else {
        result.failed++;
        warn(`  ⚠️  Web Push falhou (${host}): HTTP ${status}`);
      }
    } catch (e) {
      result.failed++;
      warn(`  ⚠️  Web Push falhou (${host}): ${errMsg(e)}`);
    }
  }
  return result;
}

/** Hostname para log — o endpoint inteiro é um segredo de aparelho. */
function _endpointHost(endpoint) {
  try { return new URL(endpoint).hostname; } catch { return 'endpoint inválido'; }
}

module.exports = {
  sendWebPush, broadcastWebPush, buildPushPayload, fitPushBody, isConfigured, TTL_SECONDS,
  PUSH_BODY_MAX, _endpointHost, clearSubscriptions,
};
