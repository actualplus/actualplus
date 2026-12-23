// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config');
const pagedataPath = require.resolve('../daemon/pagedata');
const pagedata = require(pagedataPath);
let rejectBuild;
let started;
const failure = () => new Promise((_, reject) => { rejectBuild = reject; started(); });
const original = require.cache[pagedataPath];
// The expensive SDK boundary is replaced; routing, locale resolution and cache
// failures are exercised through the real daemon handlers.
require.cache[pagedataPath] = /** @type {any} */ ({ ...original,
  exports: { ...pagedata, _buildDashboardData: failure, _buildHorizonteData: failure,
    _buildSegurancaData: failure, _buildAlertasData: failure } });
const { ROUTES, dataChanged } = require('../daemon/http');
require.cache[pagedataPath] = original;

test('dashboard and safety failures capture the configured locale before awaiting data', async () => {
  const previous = config.localization;
  try {
    for (const path of ['/api/dashboard', '/api/horizonte', '/api/seguranca', '/api/alertas']) {
      for (const locale of /** @type {Array<'en'|'pt-BR'>} */ (['en', 'pt-BR'])) {
        config.localization = { locale, firstAccess: false };
        dataChanged();
        const ready = new Promise(resolve => { started = resolve; });
        let status;
        /** @type {any} */
        let body;
        const response = { writeHead(code) { status = code; }, end(value) { body = JSON.parse(value); } };
        const pending = ROUTES['GET ' + path].handler(/** @type {any} */ ({ headers: { 'accept-language': locale === 'en' ? 'pt-BR' : 'en-US' } }),
          /** @type {any} */ (response), new URL('http://localhost' + path + '?month=2026-10'));
        await ready;
        config.localization = { locale: locale === 'en' ? 'pt-BR' : 'en', firstAccess: false };
        rejectBuild(new Error('external technical detail'));
        await pending;
        assert.equal(status, 500);
        assert.equal(body.code, 'dataFailed');
        const want = {
          '/api/dashboard': locale === 'en' ? 'Could not load dashboard data.' : 'Não foi possível carregar os dados do Dashboard.',
          '/api/horizonte': locale === 'en' ? 'Could not load safety data.' : 'Não foi possível carregar os dados de Segurança.',
          '/api/seguranca': locale === 'en' ? 'Could not load safety data.' : 'Não foi possível carregar os dados de Segurança.',
          '/api/alertas': locale === 'en' ? 'Could not load alerts.' : 'Não foi possível carregar os alertas.',
        }[path];
        assert.equal(body.error, want);
        assert.doesNotMatch(JSON.stringify(body), /external technical detail/);
      }
    }
  } finally { config.localization = previous; }
});
