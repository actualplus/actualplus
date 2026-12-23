// @ts-check
'use strict';
require('./_setup');

/**
 * Carga da página de Relatórios: o Chart.js é esperado antes do fetch, e essa
 * espera é justamente onde dois estados ficavam sem saída:
 * - a rejeição subia para o router (sem catch) e o skeleton ficava na tela,
 *   sem mensagem e sem como tentar de novo;
 * - a geração era capturada só DEPOIS da espera: sair da página no meio dela
 *   ainda disparava a API e tentava pintar com as referências destruídas.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadRelatorios } = require('./_relatorios-harness.js');

/** Elementos de carga/erro/conteúdo, no formato que a página lê. */
function pageRefs() {
  return {
    loading: { hidden: false },
    error: { hidden: true, innerHTML: '' },
    retry: { hidden: true, innerHTML: '' },
    content: { hidden: false },
    head: { innerHTML: '' },
  };
}

test('falha ao carregar o Chart.js mostra erro com retry, sem rejeitar para o router', async () => {
  const refs = pageRefs();
  const mounted = [];
  let fetches = 0;
  const { api } = loadRelatorios({
    ensureChartJs: () => Promise.reject(new Error('chart fora')),
    cachedFetch: async () => { fetches++; return { data: { ok: false } }; },
    onMountErrorState: (el, message, retry) => {
      if (el) el.innerHTML = message;
      mounted.push({ el, message, retry });
    },
  });
  api.setPageRefs(refs);

  await api.loadRelatorios('2026-08');

  assert.equal(fetches, 0, 'sem Chart.js não há o que desenhar: o fetch não começa');
  assert.equal(refs.loading.hidden, true, 'o skeleton sai de cena');
  assert.equal(refs.error.hidden, false, 'o erro aparece no lugar do skeleton');
  assert.match(refs.error.innerHTML, /gr[áa]fico/i, 'a mensagem diz o que falhou');
  assert.equal(mounted.length, 1, 'o estado de erro foi montado uma vez');
  assert.equal(typeof mounted[0].retry, 'function', 'o erro oferece tentar de novo');
});

test('o retry do erro de gráficos tenta carregar o Chart.js outra vez', async () => {
  const refs = pageRefs();
  const mounted = [];
  let attempts = 0;
  let fetches = 0;
  const { api } = loadRelatorios({
    ensureChartJs: () => {
      attempts++;
      return attempts === 1 ? Promise.reject(new Error('chart fora')) : Promise.resolve();
    },
    cachedFetch: async () => { fetches++; return { data: { ok: false } }; },
    onMountErrorState: (el, message, retry) => { mounted.push({ el, message, retry }); },
  });
  api.setPageRefs(refs);

  await api.loadRelatorios('2026-08');
  await mounted[0].retry();

  assert.equal(attempts, 2, 'o retry refaz a espera do Chart.js');
  assert.equal(fetches, 1, 'com o Chart.js carregado a segunda tentativa busca o histórico');
});

test('desmonte durante a espera do Chart.js não inicia o fetch da página que saiu', async () => {
  const refs = pageRefs();
  /** @type {() => void} */ let resolveChart = () => {};
  let fetches = 0;
  const { api } = loadRelatorios({
    ensureChartJs: () => new Promise(resolve => { resolveChart = resolve; }),
    cachedFetch: async () => { fetches++; return { data: null }; },
  });
  api.setPageRefs(refs);

  const pending = api.loadRelatorios('2026-08');
  api.teardownRelatorios();
  resolveChart();
  await pending;

  assert.equal(fetches, 0, 'geração invalidada no teardown não busca dados');
});

test('Chart.js que falha depois do desmonte não pinta erro na página que saiu', async () => {
  const refs = pageRefs();
  const mounted = [];
  /** @type {(error: Error) => void} */ let rejectChart = () => {};
  const { api } = loadRelatorios({
    ensureChartJs: () => new Promise((_, reject) => { rejectChart = reject; }),
    onMountErrorState: (el, message, retry) => { mounted.push({ el, message, retry }); },
  });
  api.setPageRefs(refs);

  const pending = api.loadRelatorios('2026-08');
  api.teardownRelatorios();
  rejectChart(new Error('chart fora'));

  await pending;
  assert.equal(mounted.length, 0, 'a rejeição de uma geração antiga não monta estado de erro');
  assert.equal(refs.error.hidden, true, 'o erro não aparece numa página já desmontada');
});

test('falha ao trocar de mês depois da primeira carga oferece retry junto ao seletor', async () => {
  // O histórico não pode sumir da tela depois que já carregou uma vez: a troca
  // de mês que falha mostra o erro nos cards, mas o usuário precisa de um
  // caminho de volta sem recarregar a página — e o mês escolhido é preservado.
  const refs = pageRefs();
  const mounted = [];
  const urls = [];
  const { api } = loadRelatorios({
    cachedFetch: async url => {
      urls.push(url);
      throw new Error('rede fora');
    },
    onMountErrorState: (el, message, retry) => {
      el.innerHTML = message;
      mounted.push({ el, message, retry });
    },
  });
  api.setPageRefs(refs);
  api.setHistoricoShown(true);

  // Mês fechado: a URL canônica do histórico é a do próprio mês, então o retry
  // reconsulta exatamente o que foi escolhido.
  await api.loadRelatorios('2026-06');
  assert.equal(refs.retry.hidden, false, 'o retry aparece junto ao seletor');
  assert.equal(refs.error.hidden, true, 'a tela de erro cheia é só da primeira carga');
  const retryMount = mounted.find(call => call.el === refs.retry);
  assert.ok(retryMount, 'o retry foi montado no elemento junto ao seletor');
  assert.equal(typeof retryMount.retry, 'function', 'o retry dispara uma nova consulta');

  const pending = retryMount.retry();
  assert.equal(refs.retry.hidden, true, 'a nova consulta esconde o retry enquanto busca');
  await pending;
  assert.match(urls.at(-1), /month=2026-06/, 'o retry mantém o mês escolhido');
});
