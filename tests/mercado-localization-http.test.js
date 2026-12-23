// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config');
const pagedataPath = require.resolve('../daemon/pagedata');
const pagedata = require(pagedataPath);
let build = () => ({ series: {}, catalog: [], businessDay: true, updatedAt: null });
const original = require.cache[pagedataPath];
require.cache[pagedataPath] = /** @type {any} */ ({ ...original, exports: { ...pagedata, _buildMercadoData: () => build() } });
const { ROUTES } = require('../daemon/http');
require.cache[pagedataPath] = original;

function response() {
  const result = { status: null, headers: {}, body: null };
  const res = { writeHead(status, headers) { result.status = status; result.headers = headers; },
    end(body) { result.body = body ? JSON.parse(body) : null; } };
  return { result, res };
}

test('Mercado HTTP captura o idioma antes do await e devolve código estável', async () => {
  const previous = config.localization;
  try {
    for (const locale of /** @type {Array<'en'|'pt-BR'>} */ (['en', 'pt-BR'])) {
      config.localization = { locale, firstAccess: false };
      build = () => { throw new Error('private technical detail'); };
      const { result, res } = response();
      await ROUTES['GET /api/mercado'].handler(/** @type {any} */ ({ headers: {} }),
        /** @type {any} */ (res), new URL('http://localhost/api/mercado'));
      assert.equal(result.status, 500);
      assert.equal(result.body.code, 'dataFailed');
      assert.equal(result.body.errorKey, 'mercado:http.dataFailed');
      assert.equal(result.body.error, locale === 'en' ? 'Could not load the indicators.' : 'Não foi possível carregar os indicadores.');
      assert.doesNotMatch(JSON.stringify(result.body), /private technical detail/);
    }
  } finally {
    config.localization = previous;
    build = () => ({ series: {}, catalog: [], businessDay: true, updatedAt: null });
  }
});
