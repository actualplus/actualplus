'use strict';
// @ts-check
const { pergunteService } = require('./pergunte-service.js');
const ERRORS = {
  invalid_request: 400, consent_required: 400, invalid_plan: 422, invalid_range: 422,
  invalid_category: 422, invalid_filter: 422, not_configured: 503, monthly_limit: 429,
  provider_failed: 502, usage_unavailable: 503, catalog_unavailable: 503,
};

/** Called behind the server's same-origin check. Never exposes raw upstream errors. */
async function handlePergunteRequest(req, res, url, helpers) {
  if (!['/api/pergunte', '/api/pergunte/status'].includes(url.pathname)) return false;
  res.setHeader?.('Cache-Control', 'no-store');
  if (!helpers.authed(req, res)) { helpers.json(res, 401, { ok: false, error: 'unauthorized' }); return true; }
  const status = url.pathname.endsWith('/status');
  if (req.method !== (status ? 'GET' : 'POST')) {
    helpers.json(res, 405, { ok: false, error: 'method_not_allowed' }); return true;
  }
  try {
    const service = (helpers.service || pergunteService)();
    let result;
    if (status) result = service.status();
    else {
      let body;
      try { body = await helpers.readJson(req); }
      catch { helpers.json(res, 400, { ok: false, error: 'invalid_request' }); return true; }
      result = await service.ask(body);
    }
    helpers.json(res, 200, { ok: true, ...result });
  } catch (error) {
    const code = Object.hasOwn(ERRORS, error.message) ? error.message : 'unavailable';
    helpers.json(res, ERRORS[code] || 503, { ok: false, error: code });
  }
  return true;
}
module.exports = { handlePergunteRequest };
