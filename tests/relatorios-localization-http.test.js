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
require.cache[pagedataPath] = /** @type {any} */ ({ ...original, exports: { ...pagedata, _buildHistoricoData: build } });
const { ROUTES, dataChanged } = require('../daemon/http');
require.cache[pagedataPath] = original;
function response() {
  const result = { status: null, headers: {}, body: null };
  const res = { writeHead(status, headers) { result.status = status; result.headers = headers; },
    end(body) { result.body = body ? JSON.parse(body) : null; } };
  return { result, res };
}

test('Relatórios HTTP captura o idioma antes do await e devolve código estável', async () => {
  const previous = config.localization;
  try {
    for (const locale of /** @type {Array<'en'|'pt-BR'>} */ (['en', 'pt-BR'])) {
      config.localization = { locale, firstAccess: false }; dataChanged(); facts = null;
      const ready = new Promise(resolve => { started = resolve; });
      const { result, res } = response();
      const pending = ROUTES['GET /api/relatorios/historico'].handler(/** @type {any} */ ({ headers: {} }),
        /** @type {any} */ (res), new URL('http://localhost/api/relatorios/historico?month=2026-08'));
      await ready;
      config.localization = { locale: locale === 'en' ? 'pt-BR' : 'en', firstAccess: false };
      rejectBuild(new Error('private technical detail')); await pending;
      assert.equal(result.status, 500);
      assert.equal(result.body.code, 'dataFailed');
      assert.equal(result.body.error, locale === 'en' ? 'Could not load the history.' : 'Não foi possível carregar o histórico.');
      assert.doesNotMatch(JSON.stringify(result.body), /private technical detail/);
    }
  } finally { config.localization = previous; }
});

test('Relatórios HTTP usa o mesmo payload/ETag nos dois idiomas', async () => {
  const previous = config.localization;
  facts = { meses: [{ month: '2026-08', label: 'Ago/26', totalExpenses: 100 }], grade: { months: [] },
    saldos: [], reservaSaldos: [], xfers: [], netWorthHistory: {}, windowMonths: 1,
    fixedRatioMax: 0.7, warnMarginPp: 10, horizonteLongo: null, concentracao: null, tendencia: null,
    budgetSemantics: null };
  dataChanged();
  try {
    config.localization = { locale: 'en', firstAccess: false };
    const first = response();
    const url = new URL('http://localhost/api/relatorios/historico?month=2026-08');
    await ROUTES['GET /api/relatorios/historico'].handler(/** @type {any} */ ({ headers: {} }), /** @type {any} */ (first.res), url);
    assert.equal(first.result.status, 200);
    assert.equal(first.result.body.windowMonths, 1);
    config.localization = { locale: 'pt-BR', firstAccess: false };
    const second = response();
    await ROUTES['GET /api/relatorios/historico'].handler(/** @type {any} */ ({ headers: {} }), /** @type {any} */ (second.res), url);
    assert.deepEqual(second.result.body, first.result.body);
    assert.equal(second.result.headers.ETag, first.result.headers.ETag);
    const third = response();
    await ROUTES['GET /api/relatorios/historico'].handler(
      /** @type {any} */ ({ headers: { 'if-none-match': first.result.headers.ETag } }), /** @type {any} */ (third.res), url);
    assert.equal(third.result.status, 304);
    assert.equal(third.result.body, null);
  } finally { config.localization = previous; facts = null; dataChanged(); }
});
