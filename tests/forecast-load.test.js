// @ts-check
'use strict';
require('./_setup');

/**
 * Carga da página de Projeção: a espera do Chart.js acontece ANTES do fetch,
 * e é ela que decide se a página chega a buscar dados.
 *
 * Dois modos de falha que deixavam a tela num estado sem saída:
 * - Chart.js não carrega (CDN/rede): a rejeição subia para o router, que não
 *   tem catch, e a página ficava no skeleton — sem mensagem e sem retry;
 * - a página é desmontada durante a espera e a continuação iniciava o fetch
 *   de uma página que já saiu, criando uma geração posterior ao teardown.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadForecastFromContext, pageContext } = require('./_forecast-page.js');

// web/lib/page.js chega ao contexto do vm pelo require (funções do realm do
// Node): os helpers globais que a página lê na falha são os do processo, como
// web/app.js os reexpõe no navegador. O sink captura o retry de cada teste.
let errorSink = null;
globalThis.serverReachable = () => true;
globalThis.offlineEmptyState = () => 'offline';
globalThis.mountErrorState = (el, message, retry) => {
  el.innerHTML = message;
  if (errorSink) errorSink(retry);
};

/** Contexto com refs de loading/erro e o retry capturado do estado de erro. */
function loadPage() {
  const ctx = pageContext();
  const api = loadForecastFromContext(ctx);
  const refs = {
    loading: { hidden: false },
    error: { hidden: true, innerHTML: '' },
    content: { hidden: false },
    __retry: null,
  };
  errorSink = retry => { refs.__retry = retry; };
  api.setLoaderRefs(refs);
  return { ctx, api, refs };
}

test('falha ao carregar o Chart.js mostra o erro com retry, sem rejeitar para o router', async () => {
  const { ctx, api, refs } = loadPage();
  /** @type {any} */ (ctx.window.Charts).ensureChartJs = () => Promise.reject(new Error('chart fora'));
  let fetches = 0;
  globalThis.cachedFetch = async () => { fetches++; return { data: null, fromCache: false }; };

  await api.loadForecast();

  assert.equal(fetches, 0, 'sem Chart.js não há o que desenhar: o fetch não começa');
  assert.equal(refs.loading.hidden, true, 'o skeleton sai de cena');
  assert.equal(refs.error.hidden, false, 'o erro aparece no lugar do skeleton');
  assert.match(refs.error.innerHTML, /Chart|gráfico/i, 'a mensagem diz o que falhou');
  assert.equal(typeof refs.__retry, 'function', 'o erro oferece tentar de novo');
});

test('o retry do erro de gráficos tenta carregar o Chart.js outra vez', async () => {
  const { ctx, api, refs } = loadPage();
  let attempts = 0;
  /** @type {any} */ (ctx.window.Charts).ensureChartJs = () => {
    attempts++;
    return attempts === 1 ? Promise.reject(new Error('chart fora')) : Promise.resolve();
  };
  globalThis.cachedFetch = async () => ({ data: null, fromCache: false });

  await api.loadForecast();
  await refs.__retry();

  assert.equal(attempts, 2, 'o retry refaz a espera do Chart.js');
});

test('desmonte durante a espera do Chart.js não inicia o fetch da página que saiu', async () => {
  const { ctx, api } = loadPage();
  const page = /** @type {any} */ (ctx);
  /** @type {any} */ (ctx.window.Charts).ensureChartJs = () => new Promise(resolve => {
    page.__resolveChart = resolve;
  });
  let fetches = 0;
  globalThis.cachedFetch = async () => { fetches++; return { data: null, fromCache: false }; };

  const pending = api.loadForecast();
  api.teardownForecast();
  page.__resolveChart();

  await pending;
  assert.equal(fetches, 0, 'geração invalidada no teardown não busca dados');
});
