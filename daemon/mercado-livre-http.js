// @ts-check
'use strict';
const { tryAcquireSdk } = require('./sdk-gate.js');
const { createSettingsManager } = require('../integrations/mercado-livre-settings');
const PREFIX = '/api/integrations/mercado-livre';
const METHODS = { '/status': 'GET', '/authorize': 'POST', '/callback': 'GET', '/probe': 'POST', '/disconnect': 'POST', '/settings': 'GET, PUT', '/order': 'POST', '/reset': 'POST',
  '/proposals': 'GET', '/proposals/apply': 'POST', '/proposals/apply-batch': 'POST', '/proposals/dismiss': 'POST' };
const ERRORS = { MELI_STATE_INVALID: 400, MELI_CONSENT_DENIED: 400, MELI_AUTH_REQUIRED: 409,
  MELI_ACCESS_DENIED: 403, MELI_RATE_LIMITED: 429, MELI_UPSTREAM_ERROR: 502, MELI_UPSTREAM_INVALID: 502,
  MELI_OFFLINE_ACCESS_REQUIRED: 409, MELI_REQUEST_INVALID: 400, MELI_PROPOSAL_NOT_FOUND: 404, MELI_STORAGE_ERROR: 500,
  MELI_CONFIG_INVALID: 503, MELI_BODY_INVALID: 400, MELI_DISABLED: 503, MELI_BUSY: 429,
  MELI_SPLIT_UNSUPPORTED: 409, MELI_TRANSACTION_ALREADY_APPLIED: 409,
  MELI_PROPOSAL_CONFLICT: 409 };
let manager;
/** Configuração privada por instalação, sem credenciais no ambiente. */
function getManager() {
  manager ||= createSettingsManager(require('../config/config').CACHE_DIR);
  return manager;
}
function getConfiguredService() { return getManager().service(); }

let reconciler;
/** Propostas de conciliação no banco único; lançamentos pelo SDK do orçamento. */
function getReconciler() {
  if (!reconciler) {
    const { createReconciler } = require('../integrations/mercado-livre-reconcile');
    const { createDefaultLancamentos } = require('../actual/meli-lancamentos');
    const { amazonStore, meliStore } = require('../integrations/proposal-sources');
    reconciler = createReconciler({ getService: getConfiguredService, actual: createDefaultLancamentos(), others: [amazonStore()],
      proposals: meliStore() });
  }
  return reconciler;
}

/** @param {any} req @param {any} helpers */
function ownerSession(req, helpers) {
  if (helpers.sessionId) return helpers.sessionId(req);
  const { sessionKey, parseSessionCookie } = require('./session');
  const token = parseSessionCookie(req.headers.cookie);
  return token ? sessionKey(token) : '';
}

/** @param {string} publicUrl */
function suggestedRedirectUri(publicUrl) {
  const base = String(publicUrl || '').replace(/\/+$/, '');
  return base ? `${base}${PREFIX}/callback` : '';
}

/** Handler chamado pelo daemon depois da proteção de origem e primeira senha.
 * @param {() => any} getService @param {{read: () => any, save: (body: any) => Promise<any>, reset?: () => Promise<any>}} [settings]
 * @param {() => string} [getPublicUrl] URL base configurada em `frontend.publicUrl`
 * @param {() => any} [getProposals] */
function createMercadoLivreHandler(getService, settings, getPublicUrl = () => '', getProposals = getReconciler) {
  return async (req, res, url, helpers) => {
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const suffix = url.pathname.slice(PREFIX.length);
    if (!helpers.authed(req, res)) {
      if (suffix === '/callback' && req.method === 'GET') { res.writeHead(303, { Location: '/login' }); res.end(); }
      else helpers.json(res, 401, { ok: false, error: 'unauthorized' });
      return true;
    }
    // Demonstração: a integração está desligada e nenhuma requisição sai daqui.
    if (require('../lib/demo.js').enabled()) { helpers.json(res, 503, { ok: false, error: 'demo_unavailable' }); return true; }
    if (!Object.hasOwn(METHODS, suffix)) { helpers.json(res, 404, { ok: false, error: 'not_found' }); return true; }
    if (!METHODS[suffix].split(', ').includes(req.method)) {
      res.setHeader('Allow', METHODS[suffix]);
      helpers.json(res, 405, { ok: false, error: 'method_not_allowed' });
      return true;
    }
    const readBody = () => readJsonSafe(helpers, req);
    try {
      if (suffix === '/reset' && settings?.reset) {
        const body = await readBody();
        if (!body || body.confirm !== true || Object.keys(body).length !== 1) throw new Error('MELI_CONFIG_INVALID');
        helpers.json(res, 200, { ok: true, ...await settings.reset(), suggestedRedirectUri: suggestedRedirectUri(getPublicUrl()) });
      } else if (suffix === '/settings' && settings) {
        const value = req.method === 'GET' ? settings.read() : await settings.save(await readBody());
        helpers.json(res, 200, { ok: true, ...value, suggestedRedirectUri: suggestedRedirectUri(getPublicUrl()) });
      } else await respond(req, res, url, helpers, suffix, { service: getService(), getProposals, readBody });
    } catch (error) {
      const code = Object.hasOwn(ERRORS, error?.message) ? error.message : 'MELI_INTERNAL_ERROR';
      logFailure(suffix, code, error);
      if (suffix === '/callback') {
        res.writeHead(303, { Location: `/configuracao?meli_error=${encodeURIComponent(code)}#conexoes` });
        res.end();
      } else helpers.json(res, ERRORS[code] || 500, { ok: false, error: code });
    }
    return true;
  };
}

/** Erro de leitura/parse do corpo vira código próprio: a mensagem do JSON.parse cita trechos do corpo.
 * @param {any} helpers @param {any} req */
async function readJsonSafe(helpers, req) {
  try { return await helpers.readJson(req); } catch { throw new Error('MELI_BODY_INVALID'); }
}

/** Uma linha por falha, sem tokens, Secret, code, state, code_verifier nem corpo da resposta.
 * @param {string} route @param {string} code @param {any} error */
function logFailure(route, code, error) {
  const parts = [`route=${route}`, `code=${code}`];
  if (Number.isInteger(error?.httpStatus)) parts.push(`status=${error.httpStatus}`);
  if (/^[A-Za-z0-9_.-]{1,64}$/.test(error?.upstreamError || '')) parts.push(`upstream=${error.upstreamError}`);
  if (code === 'MELI_INTERNAL_ERROR') {
    const name = String(error?.name || typeof error).replace(/[^\w.-]/g, '').slice(0, 64);
    parts.push(`name=${name}`);
  }
  console.error(`[mercado-livre] falha ${parts.join(' ')}`);
}

/** @param {any} req @param {any} res @param {URL} url @param {any} helpers
 * @param {string} suffix @param {{service: any, getProposals: () => any, readBody: () => Promise<any>}} deps */
async function respond(req, res, url, helpers, suffix, { service, getProposals, readBody }) {
  if (suffix === '/status') {
    helpers.json(res, 200, { ok: true, enabled: Boolean(service), ...(service?.status() || { connected: false }) });
    return;
  }
  if (!service) throw new Error('MELI_DISABLED');
  if (suffix.startsWith('/proposals')) {
    await respondProposals(res, helpers, suffix, getProposals(), readBody);
  } else if (suffix === '/authorize') {
    helpers.json(res, 200, { ok: true, authorizationUrl: service.start(ownerSession(req, helpers)) });
  } else if (suffix === '/callback') {
    await service.complete(ownerSession(req, helpers), url.searchParams);
    res.writeHead(303, { Location: '/configuracao?meli=ok#conexoes' });
    res.end();
  } else if (suffix === '/probe') {
    helpers.json(res, 200, { ok: true, ...await service.probe() });
  } else if (suffix === '/order') {
    const body = await readBody();
    if (!body || typeof body.id !== 'string' || Object.keys(body).length !== 1) throw new Error('MELI_CONFIG_INVALID');
    helpers.json(res, 200, { ok: true, ...await service.orderDetails(body.id) });
  } else if (suffix === '/disconnect') {
    helpers.json(res, 200, { ok: true, ...await service.disconnect() });
  }
}

/** @param {any} res @param {any} helpers @param {string} suffix @param {any} proposals
 * @param {() => Promise<any>} readBody @param {string} [invalid] código de corpo inválido da fonte */
async function respondProposals(res, helpers, suffix, proposals, readBody, invalid = 'MELI_REQUEST_INVALID') {
  if (suffix === '/proposals') {
    helpers.json(res, 200, { ok: true, proposals: proposals.list() });
    return;
  }
  const body = await readBody();
  const writes = suffix === '/proposals/apply' || suffix === '/proposals/apply-batch';
  const keys = writes ? ['orderId', 'transactionIds'] : ['orderId'];
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.orderId !== 'string'
      || Object.keys(body).length !== keys.length || Object.keys(body).some(key => !keys.includes(key))
      || (keys.length === 2 && !Array.isArray(body.transactionIds))) {
    throw new Error(invalid);
  }
  if (writes) {
    const release = tryAcquireSdk();
    if (!release) {
      helpers.json(res, 409, { ok: false, error: 'sdk_busy' });
      return;
    }
    const operation = suffix === '/proposals/apply-batch' ? proposals.applyBatch : proposals.apply;
    try { helpers.json(res, 200, { ok: true, ...await operation.call(proposals, body) }); } finally { release(); }
    return;
  }
  helpers.json(res, 200, { ok: true, ...await proposals.dismiss(body) });
}

const handleMercadoLivreRequest = createMercadoLivreHandler(getConfiguredService, {
  read: () => getManager().readPublic(), save: body => getManager().save(body), reset: () => getReconciler().exclusive(() => getManager().reset()),
}, () => require('../config/config').frontend.publicUrl);
module.exports = { handleMercadoLivreRequest, createMercadoLivreHandler, getConfiguredService, getReconciler, respondProposals };
