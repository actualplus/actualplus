// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/config.js');
const {
  hashPassword, createSession, destroyAllSessions, makeSessionCookie,
} = require('./session.js');
const { writeCredentials } = require('../lib/frontend-credentials.js');
const { requestLocaleContext } = require('../lib/localization.js');
const { ICON_SPRITE } = require('./chrome.js');
const { localizeTemplate, escapeHtml } = require('../lib/localized-template.js');

const PAGE = '/primeira-senha';
let changing = false;

/**
 * @typedef {object} Helpers
 * @property {(req: any, res: any) => boolean} authed
 * @property {(res: any, status: number, body: any) => void} json
 * @property {(res: any, status: number, location: string) => void} redirect
 * @property {(req: any) => Promise<URLSearchParams>} readForm
 * @property {(res: any, html: string, status?: number) => void} send
 * @property {(req: any) => boolean} isSecure
 */

/**
 * Enquanto a troca é obrigatória, o login inicial só dá acesso a ela: APIs
 * respondem 403 e páginas redirecionam para /primeira-senha.
 * @param {any} req @param {any} res @param {URL} url @param {Helpers} helpers
 * @returns {Promise<boolean>} true quando a requisição foi respondida aqui
 */
async function handleFirstPassword(req, res, url, helpers) {
  if (!config.frontend.mustChangePassword) {
    if (url.pathname !== PAGE) return false;
    helpers.redirect(res, 302, '/login');
    return true;
  }
  if (url.pathname === '/api/ping' && req.method === 'GET') return false;
  if (url.pathname === '/api/health' && req.method === 'GET') {
    helpers.json(res, 200, { ok: true, setupNeeded: true, mustChangePassword: true });
    return true;
  }
  const isStatic = req.method === 'GET' && url.pathname.startsWith('/static/');
  if (url.pathname === '/login' || isStatic) return false;
  if (url.pathname !== PAGE) {
    if (url.pathname.startsWith('/api/')) helpers.json(res, 403, { error: 'password_change_required' });
    else helpers.redirect(res, 302, PAGE);
    return true;
  }
  const context = requestLocaleContext(config.localization, req.headers['accept-language'] || []);
  if (!helpers.authed(req, res)) helpers.redirect(res, 302, '/login');
  else if (req.method === 'GET') render(res, helpers, '', context);
  else if (req.method !== 'POST') helpers.json(res, 405, { error: 'method_not_allowed' });
  else await _changePassword(req, res, helpers, context);
  return true;
}

/**
 * Causa da rejeição, na ordem em que a pessoa a corrige.
 * @param {string} password @param {string} confirm
 * @returns {string} chave i18n, ou '' quando a senha é aceita
 */
function passwordError(password, confirm) {
  if (password.length < 12) return 'auth:createPassword.tooShort';
  if (password !== confirm) return 'auth:createPassword.mismatch';
  if (password.length > 256) return 'auth:createPassword.rules';
  return '';
}

/** @param {any} req @param {any} res @param {Helpers} helpers
 * @param {ReturnType<typeof requestLocaleContext>} context */
async function _changePassword(req, res, helpers, context) {
  if (changing) { render(res, helpers, 'auth:createPassword.inProgress', context, 409); return; }
  changing = true;
  try {
    const form = await helpers.readForm(req);
    const password = form.get('password') || '';
    const errorKey = passwordError(password, form.get('confirm') || '');
    if (errorKey) {
      render(res, helpers, errorKey, context);
      return;
    }
    const passwordHash = await hashPassword(password);
    writeCredentials(config.CACHE_DIR, { passwordHash, mustChangePassword: false });
    config.reloadParameters();
    destroyAllSessions();
    res.writeHead(302, {
      Location: '/setup', 'Cache-Control': 'no-store',
      'Set-Cookie': makeSessionCookie(createSession(), helpers.isSecure(req)),
    });
    res.end();
  } finally { changing = false; }
}

/** @param {any} res @param {Helpers} helpers @param {string} errorKey chave i18n ou ''
 * @param {ReturnType<typeof requestLocaleContext>} context
 * @param {number} [errorStatus] */
function render(res, helpers, errorKey, context, errorStatus = 400) {
  const localized = localizeTemplate(fs.readFileSync(path.join(__dirname, '../web/primeira-senha.html'), 'utf8'), context)
    .replace('<!--ICON_SPRITE-->', ICON_SPRITE)
    .replace('<!--ERROR-->', escapeHtml(errorKey ? context.t(errorKey) : ''));
  const html = errorKey
    ? localized.replace('<p class="error" role="alert"', `<p class="error" role="alert" data-locale-text="${errorKey}"`)
    : localized;
  helpers.send(res, html, errorKey ? errorStatus : 200);
}

module.exports = { handleFirstPassword };
