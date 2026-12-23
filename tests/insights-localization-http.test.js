// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config');
const pagedataPath = require.resolve('../daemon/pagedata');
const pagedata = require(pagedataPath);

const BUILDERS = /** @type {Record<string, string>} */ ({
  'finais-de-semana': '_buildWeekendSpendingData',
  'custo-do-dinheiro': '_buildMoneyCostData',
  'recorrencias': '_buildRecurringData',
  'fora-do-padrao': '_buildOutliersData',
  'dias-sem-gasto': '_buildSpendFreeDaysData',
  'divida-ou-reserva': '_buildDebtOrReserveData',
});
const original = require.cache[pagedataPath];
require.cache[pagedataPath] = /** @type {any} */ ({ ...original, exports: { ...pagedata } });
require('../daemon/http');
require.cache[pagedataPath] = original;

function response() {
  const result = { status: null, headers: {}, body: null };
  const res = { writeHead(status, headers) { result.status = status; result.headers = headers; },
    end(body) { result.body = body ? JSON.parse(body) : null; } };
  return { result, res };
}

const ROUTES_AND_KEYS = [
  ['GET /api/insights/finais-de-semana', 'Não foi possível carregar os finais de semana.', 'Could not load the weekends.'],
  ['GET /api/insights/custo-do-dinheiro', 'Não foi possível carregar o custo do dinheiro.', 'Could not load the cost of money.'],
  ['GET /api/insights/recorrencias', 'Não foi possível carregar os pagamentos recorrentes.', 'Could not load recurring payments.'],
  ['GET /api/insights/fora-do-padrao', 'Não foi possível carregar as compras fora do padrão.', 'Could not load atypical purchases.'],
  ['GET /api/insights/dias-sem-gasto', 'Não foi possível carregar os dias sem gasto livre.', 'Could not load guilt-free spending days.'],
  ['GET /api/insights/divida-ou-reserva', 'Não foi possível carregar a ordem entre dívida e Reserva.', 'Could not load the debt versus emergency fund order.'],
];

test('Insights HTTP captura o idioma antes do await e devolve código estável', async () => {
  const previous = config.localization;
  try {
    for (const locale of /** @type {Array<'en'|'pt-BR'>} */ (['en', 'pt-BR'])) {
      config.localization = { locale, firstAccess: false };
      for (const [route, pt, en] of ROUTES_AND_KEYS) {
        config.localization = { locale, firstAccess: false };
        const name = String(route.split('/').at(-1));
        const builder = BUILDERS[name];
        // O builder muda a preferência ANTES de lançar: se a rota capturasse o
        // contexto dentro do catch, responderia no idioma novo.
        const replacement = () => {
          config.localization = { locale: locale === 'en' ? 'pt-BR' : 'en', firstAccess: false };
          throw new Error('private technical detail');
        };
        require.cache[pagedataPath] = /** @type {any} */ ({ ...original,
          exports: { ...pagedata, [builder]: replacement } });
        delete require.cache[require.resolve('../daemon/http')];
        const routes = require('../daemon/http').ROUTES;
        require.cache[pagedataPath] = original;
        const { result, res } = response();
        await routes[route].handler(/** @type {any} */ ({ headers: {} }),
          /** @type {any} */ (res), new URL('http://localhost' + route.replace('GET ', '')));
        assert.equal(result.status, 500, route);
        assert.equal(result.body.code, 'dataFailed', route);
        assert.equal(result.body.error, locale === 'en' ? en : pt, route);
        assert.doesNotMatch(JSON.stringify(result.body), /private technical detail/, route);
      }
    }
  } finally {
    config.localization = previous;
    require.cache[pagedataPath] = original;
    delete require.cache[require.resolve('../daemon/http')];
  }
});
