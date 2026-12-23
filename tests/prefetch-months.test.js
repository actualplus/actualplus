'use strict';
// @ts-check

/**
 * Aquecimento dos meses de uma página (web/lib/page.js).
 * `prefetchMonths`: o mês em andamento e o anterior sempre; o seguinte só
 * quando a página navega até ele, pelo teto de `/api/month-range`.
 * `mountMonthChrome` com `urlsFor`: os vizinhos do mês EXIBIDO, dentro da faixa
 * navegável, só o que ainda não está no aparelho (`ensureCached`) e só depois
 * de o usuário parar no mês — os pedidos da tela saem na frente.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { todayMonth, prevMonth, nextMonth, monthNavCeiling } = require('../lib/format-shared.js');

const PAGE_JS = fs.readFileSync(path.join(__dirname, '..', 'web', 'lib', 'page.js'), 'utf8');
const ATUAL = todayMonth();
const ANTERIOR = prevMonth(ATUAL);
const SEGUINTE = nextMonth(ATUAL);

/** @param {string} month */
const urlsFor = (month) => ['/api/plano?month=' + month];

/**
 * `web/lib/page.js` real, com um `cachedFetch` que anota as URLs pedidas e
 * responde a `/api/month-range` com `range` (função ⇒ o que ela devolver), e um
 * `ensureCached` que anota o que foi garantido no aparelho.
 * @param {unknown} range
 */
function carregar(range) {
  /** @type {string[]} */
  const pedidos = [];
  /** @type {string[]} */
  const garantidos = [];
  /** Temporizadores pendentes do chrome: o teste decide quando o tempo passa.
   * @type {Map<number, {fn: () => void, ms: number}>} */
  const timers = new Map();
  let nextTimer = 1;
  const sandbox = {
    module: { exports: /** @type {any} */ ({}) },
    todayMonth, prevMonth, nextMonth, monthNavCeiling,
    /** @param {string} url */
    cachedFetch: async (url) => {
      pedidos.push(url);
      if (url !== '/api/month-range') return { data: { ok: true }, fromCache: false };
      return typeof range === 'function' ? range() : { data: range, fromCache: false };
    },
    /** @param {string} url */
    ensureCached: async (url) => { garantidos.push(url); },
    mountMonthNav: () => ({ render() {}, destroy() {}, canNext: () => false }),
    setViewMonth: () => {},
    /** @param {() => void} fn @param {number} ms */
    setTimeout: (fn, ms) => { timers.set(nextTimer, { fn, ms }); return nextTimer++; },
    /** @param {number} id */
    clearTimeout: (id) => { timers.delete(id); },
  };
  vm.runInNewContext(PAGE_JS, sandbox, { filename: 'web/lib/page.js' });
  /** Chrome de mês sem scroller (sem gestos), com as URLs de `urlsFor`. */
  const chrome = (/** @type {Record<string, unknown>} */ extra = {}) => sandbox.module.exports
    .mountMonthChrome({ mountEl: {}, scrollEl: null, month: ATUAL, onMonth() {}, onRefresh() {}, ...extra });
  /** O usuário parou no mês: os temporizadores pendentes disparam e as promessas assentam. */
  const parar = async () => {
    const pendentes = [...timers.values()];
    timers.clear();
    for (const timer of pendentes) timer.fn();
    await new Promise(resolve => setImmediate(resolve));
  };
  return {
    prefetchMonths: sandbox.module.exports.prefetchMonths, chrome, pedidos, garantidos, parar, timers,
  };
}

/** @param {string[]} pedidos */
const meses = (pedidos) => pedidos.filter(url => url !== '/api/month-range').sort();

test('sem página declarada: mês em andamento e anterior, sem consultar o teto', async () => {
  const { prefetchMonths, pedidos } = carregar({ maxByPage: { plano: SEGUINTE } });
  await prefetchMonths(urlsFor);
  assert.deepEqual(pedidos.sort(), urlsFor(ANTERIOR).concat(urlsFor(ATUAL)));
});

test('página com faixa do servidor em outro mês: o aquecimento segue range.max', async () => {
  // Navegador em ATUAL, servidor já em SEGUINTE (range.max é o mês corrente dele).
  const { prefetchMonths, pedidos } = carregar({ min: ANTERIOR, max: SEGUINTE, maxByPage: { plano: SEGUINTE } });
  await prefetchMonths(urlsFor, 'plano');
  assert.deepEqual(meses(pedidos), [ATUAL, SEGUINTE].flatMap(urlsFor));
});

test('página que navega até o mês seguinte: ele entra no aquecimento', async () => {
  const { prefetchMonths, pedidos } = carregar({ maxByPage: { plano: SEGUINTE } });
  await prefetchMonths(urlsFor, 'plano');
  assert.deepEqual(meses(pedidos), [ANTERIOR, ATUAL, SEGUINTE].flatMap(urlsFor));
});

test('teto da página além do mês seguinte: só o seguinte entra', async () => {
  const { prefetchMonths, pedidos } = carregar({ maxByPage: { plano: nextMonth(SEGUINTE) } });
  await prefetchMonths(urlsFor, 'plano');
  assert.deepEqual(meses(pedidos), [ANTERIOR, ATUAL, SEGUINTE].flatMap(urlsFor));
});

test('teto da página no mês em andamento: o seguinte fica de fora', async () => {
  const { prefetchMonths, pedidos } = carregar({ maxByPage: { plano: ATUAL, dashboard: SEGUINTE } });
  await prefetchMonths(urlsFor, 'plano');
  assert.deepEqual(meses(pedidos), [ANTERIOR, ATUAL].flatMap(urlsFor));
});

test('resposta sem teto por página (sessão vencida): o seguinte fica de fora', async () => {
  for (const range of [null, { min: ANTERIOR, max: ATUAL }]) {
    const { prefetchMonths, pedidos } = carregar(range);
    await prefetchMonths(urlsFor, 'plano');
    assert.deepEqual(meses(pedidos), [ANTERIOR, ATUAL].flatMap(urlsFor));
  }
});

test('teto indisponível: o aquecimento falha, mas os dois meses já foram pedidos', async () => {
  const { prefetchMonths, pedidos } = carregar(() => { throw new Error('OFFLINE_NO_CACHE'); });
  await assert.rejects(prefetchMonths(urlsFor, 'plano'), /OFFLINE_NO_CACHE/);
  assert.deepEqual(meses(pedidos), [ANTERIOR, ATUAL].flatMap(urlsFor));
});

// ─── Vizinhos do mês exibido ─────────────────────────────────────────────────

const MINIMO = '2020-01';
/** Faixa em que só o Plano navega até o mês seguinte. */
const FAIXA = { ok: true, min: MINIMO, max: ATUAL, maxByPage: { plano: SEGUINTE } };

test('mês exibido no meio da faixa: garante o anterior e o seguinte no aparelho', async () => {
  const { chrome, garantidos, parar } = carregar(FAIXA);
  chrome({ urlsFor }).render('2024-06');
  await parar();
  assert.deepEqual(garantidos.sort(), ['2024-05', '2024-07'].flatMap(urlsFor));
});

test('mês exibido é o mais antigo com dado: só o seguinte', async () => {
  const { chrome, garantidos, parar } = carregar(FAIXA);
  chrome({ urlsFor }).render(MINIMO);
  await parar();
  assert.deepEqual(garantidos, urlsFor(nextMonth(MINIMO)));
});

test('mês exibido é o teto da página: só o anterior', async () => {
  const { chrome, garantidos, parar } = carregar(FAIXA);
  chrome({ urlsFor, page: 'plano' }).render(SEGUINTE);
  await parar();
  assert.deepEqual(garantidos, urlsFor(ATUAL));
});

test('página sem mês futuro, no mês em andamento: só o anterior', async () => {
  const { chrome, garantidos, parar } = carregar(FAIXA);
  chrome({ urlsFor }).render(ATUAL);
  await parar();
  assert.deepEqual(garantidos, urlsFor(ANTERIOR));
});

test('página com mês futuro, no mês em andamento: o seguinte entra', async () => {
  const { chrome, garantidos, parar } = carregar(FAIXA);
  chrome({ urlsFor, page: 'plano' }).render(ATUAL);
  await parar();
  assert.deepEqual(garantidos.sort(), [ANTERIOR, SEGUINTE].flatMap(urlsFor));
});

test('chrome sem `urlsFor`: nada é aquecido nem a faixa é consultada', async () => {
  const { chrome, garantidos, pedidos, parar } = carregar(FAIXA);
  chrome().render('2024-06');
  await parar();
  assert.deepEqual(garantidos, []);
  assert.deepEqual(pedidos, []);
});

test('a faixa é lida uma vez por montagem, não a cada mês navegado', async () => {
  const { chrome, pedidos, parar } = carregar(FAIXA);
  const nav = chrome({ urlsFor });
  for (const month of ['2024-06', '2024-05', '2024-04']) { nav.render(month); await parar(); }
  assert.deepEqual(pedidos, ['/api/month-range']);
});

test('faixa sem resposta útil (sessão vencida): nada é aquecido', async () => {
  const { chrome, garantidos, parar } = carregar(null);
  chrome({ urlsFor }).render('2024-06');
  await parar();
  assert.deepEqual(garantidos, []);
});

test('faixa indisponível: o render não falha e a navegação seguinte tenta de novo', async () => {
  let falhar = true;
  const { chrome, garantidos, pedidos, parar } = carregar(() => {
    if (falhar) throw new Error('OFFLINE_NO_CACHE');
    return { data: FAIXA, fromCache: false };
  });
  const nav = chrome({ urlsFor });
  nav.render('2024-06');
  await parar();
  assert.deepEqual(garantidos, []);
  falhar = false;
  nav.render('2024-05');
  await parar();
  assert.deepEqual(garantidos.sort(), ['2024-04', '2024-06'].flatMap(urlsFor));
  assert.equal(pedidos.length, 2, 'a faixa que falhou não fica guardada');
});

test('o aquecimento espera 1 s depois do desenho: os pedidos da tela saem na frente', async () => {
  const { chrome, garantidos, pedidos, timers } = carregar(FAIXA);
  chrome({ urlsFor }).render('2024-06');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([garantidos, pedidos], [[], []], 'nada sai junto com o desenho');
  assert.deepEqual([...timers.values()].map(timer => timer.ms), [1000]);
});

test('troca rápida de mês: só o mês em que o usuário parou aquece os vizinhos', async () => {
  const { chrome, garantidos, parar } = carregar(FAIXA);
  const nav = chrome({ urlsFor });
  for (const month of ['2024-06', '2024-05', '2024-04']) nav.render(month);
  await parar();
  assert.deepEqual(garantidos.sort(), ['2024-03', '2024-05'].flatMap(urlsFor));
});

test('página desmontada antes do prazo: nada é aquecido', async () => {
  const { chrome, garantidos, parar } = carregar(FAIXA);
  const nav = chrome({ urlsFor });
  nav.render('2024-06');
  nav.destroy();
  await parar();
  assert.deepEqual(garantidos, []);
});

// ─── Ligação nas páginas ─────────────────────────────────────────────────────

test('toda página de mês entrega ao chrome as mesmas URLs que aquece', () => {
  const WEB = path.join(__dirname, '..', 'web');
  for (const file of ['dashboard.js', 'plano.js', 'transacoes.js', 'contas.js', 'relatorios.js']) {
    const source = fs.readFileSync(path.join(WEB, file), 'utf8');
    const chrome = /mountMonthChrome\(\{[\s\S]*?\n {2}\}\);/.exec(source);
    assert.ok(chrome, `${file}: mountMonthChrome não encontrado`);
    const urlsFor = /\burlsFor: (\w+),/.exec(chrome[0]);
    assert.ok(urlsFor, `${file}: o chrome de mês não recebe urlsFor — os vizinhos não aquecem`);
    assert.match(source, new RegExp(`prefetchMonths\\(${urlsFor[1]}[,)]`),
      `${file}: prefetch e chrome precisam da MESMA função de URLs (${urlsFor[1]})`);
  }
});
