// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config');
const pagedataPath = require.resolve('../daemon/pagedata');
const pagedata = require(pagedataPath);
let rejectBuild; let started; let facts = null;
const build = () => facts ? Promise.resolve(facts) : new Promise((_, reject) => { rejectBuild = reject; started(); });
const original = require.cache[pagedataPath];
require.cache[pagedataPath] = /** @type {any} */ ({ ...original, exports: { ...pagedata, _buildPlanoData: build } });
const { ROUTES, dataChanged } = require('../daemon/http');
require.cache[pagedataPath] = original;
function response() {
  const result = { status: null, headers: {}, body: null };
  const res = { writeHead(status, headers) { result.status = status; result.headers = headers; },
    end(body) { result.body = body ? JSON.parse(body) : null; } };
  return { result, res };
}
test('Plano HTTP failures capture instance locale before awaiting and expose stable code', async () => {
  const previous = config.localization;
  try {
    for (const locale of /** @type {Array<'en'|'pt-BR'>} */ (['en', 'pt-BR'])) {
      config.localization = { locale, firstAccess: false }; dataChanged(); facts = null;
      const ready = new Promise(resolve => { started = resolve; });
      const { result, res } = response();
      const pending = ROUTES['GET /api/plano'].handler(/** @type {any} */ ({ headers: {} }), /** @type {any} */ (res),
        new URL('http://localhost/api/plano?month=2026-10'));
      await ready;
      config.localization = { locale: locale === 'en' ? 'pt-BR' : 'en', firstAccess: false };
      rejectBuild(new Error('private technical detail')); await pending;
      assert.equal(result.status, 500);
      assert.equal(result.body.code, 'dataFailed');
      assert.equal(result.body.error, locale === 'en' ? 'Could not load plan data.' : 'Não foi possível carregar os dados do plano.');
      assert.doesNotMatch(JSON.stringify(result.body), /private technical detail/);
    }
  } finally { config.localization = previous; }
});
test('Plano HTTP uses one financial payload/ETag across languages and honours conditional requests', async () => {
  const previous = config.localization;
  facts = { expenseFlow: { totals: { income: 0, expense: -123456 }, spending: [{ group: null, groupKind: 'other', value: -123456 }] } };
  dataChanged();
  try {
    config.localization = { locale: 'en', firstAccess: false };
    const first = response();
    const url = new URL('http://localhost/api/plano?month=2026-10');
    await ROUTES['GET /api/plano'].handler(/** @type {any} */ ({ headers: {} }), /** @type {any} */ (first.res), url);
    assert.equal(first.result.status, 200);
    assert.equal(first.result.body.expenseFlow.totals.expense, -123456);
    config.localization = { locale: 'pt-BR', firstAccess: false };
    const second = response();
    await ROUTES['GET /api/plano'].handler(/** @type {any} */ ({ headers: {} }), /** @type {any} */ (second.res), url);
    assert.deepEqual(second.result.body, first.result.body);
    assert.equal(second.result.headers.ETag, first.result.headers.ETag);
    const third = response();
    await ROUTES['GET /api/plano'].handler(/** @type {any} */ ({ headers: { 'if-none-match': first.result.headers.ETag } }), /** @type {any} */ (third.res), url);
    assert.equal(third.result.status, 304);
    assert.equal(third.result.body, null);
  } finally { config.localization = previous; facts = null; dataChanged(); }
});
