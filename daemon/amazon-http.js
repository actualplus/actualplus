// @ts-check
'use strict';
const PREFIX = '/api/integrations/amazon';
const METHODS = { '/status': 'GET', '/session': 'PUT', '/query': 'POST', '/disconnect': 'POST',
  '/proposals': 'GET', '/proposals/apply': 'POST', '/proposals/apply-batch': 'POST', '/proposals/dismiss': 'POST' };
const ERRORS = { AMAZON_CONFIG_INVALID: 400, AMAZON_SESSION_INCOMPLETE: 400, AMAZON_SESSION_REQUIRED: 409, AMAZON_SESSION_INVALID: 409,
  AMAZON_VERIFICATION_REQUIRED: 409, AMAZON_RATE_LIMITED: 429, AMAZON_NETWORK_ERROR: 502,
  AMAZON_TIMEOUT: 504, AMAZON_TOO_LARGE: 502, AMAZON_UNEXPECTED_PAGE: 502, AMAZON_REDIRECT_UNKNOWN: 502,
  AMAZON_UPSTREAM_ERROR: 502, AMAZON_STORAGE_ERROR: 500, AMAZON_REQUEST_INVALID: 400, AMAZON_PROPOSAL_NOT_FOUND: 404,
  AMAZON_TRANSACTION_ALREADY_APPLIED: 409, AMAZON_SPLIT_UNSUPPORTED: 409,
  AMAZON_PROPOSAL_CONFLICT: 409 };
let manager;

/** Sessão privada por instalação, sem credenciais no ambiente. */
function getManager() {
  manager ||= require('../integrations/amazon-settings').createAmazonManager(require('../config/config').CACHE_DIR);
  return manager;
}

/** Instante em que a sessão foi salva, lido do SQLite da conexão; sem sessão legível, nulo. */
function getSessionSavedAt() {
  try { return getManager().savedAt(); } catch { return null; }
}

let reconciler;
/** Propostas da Amazon no SQLite da conexão Amazon; lançamentos pelo SDK do orçamento. */
function getReconciler() {
  if (!reconciler) {
    const { createReconciler } = require('../integrations/mercado-livre-reconcile');
    const { createAmazonPurchaseService } = require('../integrations/amazon-purchases');
    const { createDefaultLancamentos } = require('../actual/meli-lancamentos');
    const { amazonStore, amazonCoverage, meliStore } = require('../integrations/proposal-sources');
    reconciler = createReconciler({ source: 'amazon', getService: () => createAmazonPurchaseService(getManager, console.log, { coverage: amazonCoverage() }),
      proposals: amazonStore(), others: [meliStore()],
      actual: createDefaultLancamentos({ payeeName: 'Amazon', splitError: 'AMAZON_SPLIT_UNSUPPORTED' }) });
  }
  return reconciler;
}

/** Erros viram só um código: a mensagem original pode conter trechos do corpo ou do cookie.
 * @param {any} error */
function errorCode(error) {
  if (error instanceof SyntaxError) return 'AMAZON_CONFIG_INVALID';
  return Object.hasOwn(ERRORS, error?.message) ? error.message : 'AMAZON_INTERNAL_ERROR';
}

/** @param {any} helpers @param {any} req */
async function emptyBody(helpers, req) {
  const body = await helpers.readJson(req);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new Error('AMAZON_CONFIG_INVALID');
}

/** @param {any} req @param {string} suffix @param {any} helpers @param {any} service */
async function respond(req, suffix, helpers, service) {
  if (suffix === '/status') return service.status();
  if (suffix === '/session') {
    const body = await helpers.readJson(req);
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.cookie !== 'string'
        || Object.keys(body).some(key => key !== 'cookie' && key !== 'userAgent')) throw new Error('AMAZON_CONFIG_INVALID');
    // O instante da sessão fica no SQLite da conexão; só o pipeline escreve `state.json`.
    return service.connect(body.cookie, body.userAgent);
  }
  await emptyBody(helpers, req);
  return suffix === '/query' ? service.query() : service.disconnect();
}

/** Handler chamado pelo daemon depois da proteção de origem e primeira senha.
 * @param {() => any} getService @param {() => any} [getProposals] */
function createAmazonHandler(getService, getProposals = getReconciler) {
  return async (req, res, url, helpers) => {
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const suffix = url.pathname.slice(PREFIX.length);
    if (!helpers.authed(req, res)) { helpers.json(res, 401, { ok: false, error: 'unauthorized' }); return true; }
    // Demonstração: a integração está desligada e nenhuma requisição sai daqui.
    if (require('../lib/demo.js').enabled()) { helpers.json(res, 503, { ok: false, error: 'demo_unavailable' }); return true; }
    if (!Object.hasOwn(METHODS, suffix)) { helpers.json(res, 404, { ok: false, error: 'not_found' }); return true; }
    if (METHODS[suffix] !== req.method) {
      res.setHeader('Allow', METHODS[suffix]);
      helpers.json(res, 405, { ok: false, error: 'method_not_allowed' });
      return true;
    }
    try {
      if (suffix.startsWith('/proposals')) {
        const { respondProposals } = require('./mercado-livre-http');
        await respondProposals(res, helpers, suffix, getProposals(), () => helpers.readJson(req), 'AMAZON_REQUEST_INVALID');
        return true;
      }
      helpers.json(res, 200, { ok: true, ...await respond(req, suffix, helpers, getService()) });
    } catch (error) {
      const code = errorCode(error);
      helpers.json(res, ERRORS[code] || 500, { ok: false, error: code });
    }
    return true;
  };
}

const handleAmazonRequest = createAmazonHandler(getManager);
module.exports = { handleAmazonRequest, createAmazonHandler, getReconciler, getSessionSavedAt };
