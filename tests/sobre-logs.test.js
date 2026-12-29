'use strict';
// @ts-check
require('./_setup');

/**
 * Registros do sistema na página Sobre (web/sobre.js) sem navegador: carga,
 * paginação por cursor, filtros, atualização a cada 5 s, pausa, privacidade e
 * teardown. Relógio falso: o tempo só anda por `tick`.
 * Ficam no navegador (sobre-logs-browser.test.js) o que depende de layout — a
 * leitura que não se desloca quando chega linha nova acima — e o menu do
 * telefone, que esconde "Registros do sistema" por CSS.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./_page-vm-harness.js');

const DESKTOP_MQ = '(min-width: 1024px)';

/** @param {number} n @param {Record<string, unknown>} [over] */
const entry = (n, over = {}) => ({
  cursor: 'c' + n, at: '2026-06-12T10:00:00-03:00', day: '2026-06-12',
  time: '10:00:' + String(60 - n).padStart(2, '0'), level: 'info', source: 'actualplus',
  message: 'linha ' + n, ...over,
});
/** @param {any[]} entries */
const page1 = (entries, hasMore = false) => ({ status: 200, body: { ok: true, available: true, entries, hasMore } });

/** Texto visível de um trecho de HTML: sem tags, entidades resolvidas. @param {string} html */
const texto = (html) => html.replace(/<[^>]+>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/**
 * Sobre montada com a janela larga (os registros só existem nela). As respostas
 * de /api/logs saem da fila, na ordem; o que sobra responde página vazia. Uma
 * resposta com `gate` fica presa até `soltar()`.
 * @param {import('node:test').TestContext} t @param {any[]} respostas
 * @param {{desktop?: boolean, details?: boolean}} [o]
 */
async function monta(t, respostas, { desktop = true, details = true } = {}) {
  const page = loadPage(t, {
    shared: true,
    html: 'web/partials/sobre.html',
    scripts: ['web/sobre-model.js', 'web/sobre.js'],
    now: '2026-08-01T12:00:00-03:00',
    globals: { initPullToRefresh: () => {} },
    matchMedia: (media) => desktop && media === DESKTOP_MQ,
  });
  const fila = [...respostas];
  /** @type {(() => void) | null} */
  let solta = null;
  page.route(async (req) => {
    if (!req.url.startsWith('/api/logs')) {
      return { status: 200, body: { ok: true, version: '2.0.0', uptime: 60, syncWindows: [7, 13, 19, 22] } };
    }
    const next = fila.shift() || page1([]);
    if (next.gate) await new Promise((resolve) => { solta = () => resolve(undefined); });
    return { status: next.status, body: next.body };
  });
  page.window.Pages.sobre.init(page.document.body);
  const sobre = {
    page,
    /** Pedidos a /api/logs, na ordem. */
    logs: () => page.requests.filter(r => r.url.startsWith('/api/logs')).map(r => r.url),
    /** Texto de cada linha da lista, de cima para baixo. */
    linhas: () => [...page.el('sb-logs-list').innerHTML.matchAll(/<div class="dtable-row sb-logs-row">([\s\S]*?)<\/div>/g)]
      .map(m => texto(m[1])),
    /** Abre os Detalhes técnicos pelo item do menu ⋯. @param {'detalhes'|'registros'} [menu] */
    abre: async (menu = 'detalhes') => {
      const item = page.document.createElement('button');
      item.dataset.menu = menu;
      page.el('sb-menu').dispatch('click', { target: item });
      await page.settle();
    },
    /** @param {string} id */
    clica: async (id) => { page.el(id).dispatch('click'); await page.settle(); },
    soltar: async () => { if (solta) solta(); await page.settle(); },
    /** @param {string} id */
    status: (id = 'sb-logs-status') => texto(page.el(id).innerHTML),
  };
  if (details) await sobre.abre();
  await page.settle();
  return sobre;
}

/** Conta quantas vezes o HTML do elemento foi reescrito. @param {any} el */
function contaEscritas(el) {
  const prop = /** @type {PropertyDescriptor} */ (Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'innerHTML'));
  const conta = { n: 0 };
  Object.defineProperty(el, 'innerHTML', {
    get() { return prop.get?.call(el); },
    set(v) { conta.n++; prop.set?.call(el, v); },
  });
  return conta;
}

test('registros do sistema no desktop', async (t) => {
  await t.test('agrupa por dia, escapa a mensagem e marca systemd', async (st) => {
    const s = await monta(st, [page1([
      entry(1, { message: '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>' }),
      entry(2, { source: 'systemd', level: 'aviso', message: 'Started.' }),
      entry(3, { day: '2026-06-11', level: 'erro' }),
    ])]);
    const html = s.page.el('sb-logs-list').innerHTML;
    assert.equal(s.linhas().length, 3);
    assert.deepEqual([...html.matchAll(/class="sb-logs-day"[^>]*>([^<]*)</g)].map(m => m[1]), ['sex 12/06', 'qui 11/06']);
    assert.ok(!/<(img|script)\b/i.test(html), 'a mensagem entra como texto, nunca como tag');
    assert.match(s.linhas()[0], /<img src=x/);
    assert.match(s.linhas()[1], /aviso systemd Started\./);
    assert.equal(s.page.el('sb-logs-sec').hidden, false);
  });

  await t.test('trocar nível e buscar (debounce) recarregam do zero', async (st) => {
    const s = await monta(st, [page1([entry(1)])]);
    s.page.el('sb-logs-level').value = 'avisos';
    s.page.el('sb-logs-level').dispatch('change');
    await s.page.settle();
    assert.ok(s.logs().some(u => u.includes('level=avisos')));
    s.page.el('sb-logs-q').value = 'pluggy';
    s.page.el('sb-logs-q').dispatch('input');
    await s.page.tick(100);
    assert.ok(!s.logs().some(u => u.includes('q=pluggy')), 'debounce não esperou');
    await s.page.tick(300);
    const last = /** @type {string} */ (s.logs().at(-1));
    assert.match(last, /level=avisos/);
    assert.match(last, /q=pluggy/);
    assert.ok(!/before=|after=/.test(last));
  });

  await t.test('carregar anteriores usa before e acrescenta; atualizar usa after e insere no topo', async (st) => {
    const s = await monta(st, [page1([entry(1), entry(2)], true), page1([entry(3)], false), page1([entry(0)], false)]);
    assert.equal(s.page.el('sb-logs-more').hidden, false, 'Carregar anteriores à vista');
    await s.clica('sb-logs-older');
    assert.equal(s.linhas().length, 3);
    assert.match(/** @type {string} */ (s.logs().at(-1)), /before=c2/);
    assert.equal(s.page.el('sb-logs-more').hidden, true);
    await s.clica('sb-logs-refresh');
    assert.equal(s.linhas().length, 4);
    assert.match(/** @type {string} */ (s.logs().at(-1)), /after=c1/);
    assert.match(s.linhas()[0], /linha 0/);
    assert.match(/** @type {string} */ (s.linhas().at(-1)), /linha 3/);
  });

  await t.test('after com hasMore descarta a lista e recarrega a 1a página', async (st) => {
    const s = await monta(st, [page1([entry(5)]), page1([entry(9)], true), page1([entry(9), entry(8)])]);
    await s.clica('sb-logs-refresh');
    assert.equal(s.linhas().length, 2);
    const calls = s.logs();
    assert.match(/** @type {string} */ (calls.at(-2)), /after=c5/);
    assert.ok(!/before=|after=/.test(/** @type {string} */ (calls.at(-1))));
    assert.ok(!s.linhas().some(l => /linha 5/.test(l)));
  });

  await t.test('available:false mostra o motivo; 502 mostra o erro e o resto segue', async (st) => {
    const off = await monta(st, [{ status: 200, body: { ok: true, available: false, reason: 'Sem journal aqui.' } }]);
    assert.match(off.status(), /Sem journal aqui\./);

    const bad = await monta(st, [{ status: 502, body: { ok: false, error: 'journalctl falhou' } }]);
    assert.match(bad.status(), /journalctl falhou/);
    assert.equal(bad.page.el('sb-h-version').textContent, 'v2.0.0');
  });

  await t.test('lista vazia mostra a mensagem do filtro', async (st) => {
    const s = await monta(st, [page1([])]);
    assert.match(s.status(), /Nenhum registro para este filtro/);
  });

  await t.test('resposta atrasada depois do teardown não é aplicada', async (st) => {
    const s = await monta(st, [{ ...page1([entry(1)]), gate: true }]);
    s.page.window.Pages.sobre.teardown();
    await s.soltar();
    assert.equal(s.linhas().length, 0);
  });

  await t.test('modo privacidade desabilita "Tudo, com dados" e volta para Informações', async (st) => {
    const s = await monta(st, [page1([entry(1)]), page1([entry(2)])]);
    s.page.el('sb-logs-level').value = 'tudo';
    s.page.el('sb-logs-level').dispatch('change');
    await s.page.settle();
    assert.ok(s.logs().some(u => u.includes('level=tudo')));
    s.page.document.body.classList.add('privacy-mode');
    await s.page.settle();
    assert.equal(s.page.el('sb-logs-level').value, 'info');
    assert.equal(s.page.el('sb-logs-opt-tudo').disabled, true);
    assert.match(/** @type {string} */ (s.logs().at(-1)), /level=info/);
    s.page.document.body.classList.remove('privacy-mode');
    await s.page.settle();
    assert.equal(s.page.el('sb-logs-opt-tudo').disabled, false);
  });

  await t.test('trocar o filtro suspende anteriores e atualizar até a primeira página chegar', async (st) => {
    const s = await monta(st, [page1([entry(1), entry(2)], true)]);
    /** @type {(() => void) | null} */
    let solta = null;
    s.page.route(async (req) => {
      if (!req.url.startsWith('/api/logs')) {
        return { status: 200, body: { ok: true, version: '2.0.0', uptime: 60, syncWindows: [7, 13, 19, 22] } };
      }
      await new Promise((resolve) => { solta = () => resolve(undefined); });
      return page1([entry(9, { level: 'aviso' })]);
    });
    s.page.el('sb-logs-level').value = 'avisos';
    s.page.el('sb-logs-level').dispatch('change');
    await s.page.settle();

    // O filtro novo ainda não chegou: os cursores na tela são do filtro antigo.
    await s.clica('sb-logs-older');
    await s.clica('sb-logs-refresh');
    const pendentes = s.logs().filter(u => /before=|after=/.test(u) && u.includes('level=avisos'));
    assert.deepEqual(pendentes, [], 'paginação aplicou o filtro novo aos cursores antigos');

    solta();
    await s.page.settle();
    assert.match(s.linhas()[0], /linha 9/);
    assert.equal(s.linhas().length, 1, 'a primeira página do filtro novo substituiu a antiga');

    s.page.route(async (req) => {
      if (!req.url.startsWith('/api/logs')) {
        return { status: 200, body: { ok: true, version: '2.0.0', uptime: 60, syncWindows: [7, 13, 19, 22] } };
      }
      return page1([entry(8, { level: 'aviso' })]);
    });
    await s.clica('sb-logs-older');
    const ultimo = /** @type {string} */ (s.logs().at(-1));
    assert.match(ultimo, /level=avisos/);
    assert.match(ultimo, /before=c9/, 'o cursor vem da lista do filtro novo');
    assert.equal(s.linhas().length, 2);
  });

  await t.test('ligar a privacidade limpa o nível "Tudo" da tela antes da resposta', async (st) => {
    const s = await monta(st, [page1([entry(1)]), page1([entry(2, { message: 'saldo R$ 1.234,56' })])]);
    s.page.el('sb-logs-level').value = 'tudo';
    s.page.el('sb-logs-level').dispatch('change');
    await s.page.settle();
    assert.equal(s.linhas().length, 1, 'a página confidencial está na tela');

    /** @type {(() => void) | null} */
    let solta = null;
    s.page.route(async (req) => {
      if (!req.url.startsWith('/api/logs')) {
        return { status: 200, body: { ok: true, version: '2.0.0', uptime: 60, syncWindows: [7, 13, 19, 22] } };
      }
      await new Promise((resolve) => { solta = () => resolve(undefined); });
      return page1([entry(3)]);
    });
    s.page.document.body.classList.add('privacy-mode');
    await s.page.settle();
    assert.equal(s.linhas().length, 0, 'o valor sem R$ não pode esperar a rede para sair da tela');
    solta();
    await s.page.settle();
    assert.match(s.linhas()[0], /linha 3/);
    assert.equal(s.page.el('sb-logs-level').value, 'info');
  });

  await t.test('trocar de Tudo para Info e ligar privacidade com a busca pendente limpa a lista', async (st) => {
    const s = await monta(st, [page1([]), page1([entry(1, { message: 'saldo R$ 1.234,56' })])]);
    s.page.el('sb-logs-level').value = 'tudo';
    s.page.el('sb-logs-level').dispatch('change');
    await s.page.settle();
    assert.equal(s.linhas().length, 1, 'a página confidencial está na tela');

    /** @type {(() => void)[]} */
    const pendentes = [];
    s.page.route(async (req) => {
      if (!req.url.startsWith('/api/logs')) {
        return { status: 200, body: { ok: true, version: '2.0.0', uptime: 60, syncWindows: [7, 13, 19, 22] } };
      }
      await new Promise((resolve) => { pendentes.push(() => resolve(undefined)); });
      return page1([entry(2, { message: 'linha 2' })]);
    });
    s.page.el('sb-logs-level').value = 'info';
    s.page.el('sb-logs-level').dispatch('change');
    await s.page.settle();
    assert.equal(s.linhas().length, 1, 'a lista de Tudo segue enquanto Info não chega');

    s.page.document.body.classList.add('privacy-mode');
    await s.page.settle();
    assert.equal(s.linhas().length, 0, 'a lista de Tudo sai da tela mesmo com Info pendente');
    assert.ok(pendentes.length >= 1, 'a busca de Info continuou pendente');

    for (const solta of pendentes) solta();
    await s.page.settle();
    assert.equal(s.linhas().length, 1);
    assert.match(s.linhas()[0], /linha 2/);
    assert.ok(!s.linhas().some(l => /R\$/.test(l)), 'nenhum valor confidencial sobrou na lista');
  });

  await t.test('remontar com privacidade ligada não devolve a lista confidencial guardada', async (st) => {
    const s = await monta(st, [page1([entry(1)]), page1([entry(2, { message: 'saldo R$ 9.999,00' })])]);
    s.page.el('sb-logs-level').value = 'tudo';
    s.page.el('sb-logs-level').dispatch('change');
    await s.page.settle();
    assert.equal(s.linhas().length, 1);

    // Estreitar esconde a seção (a lista fica guardada); a privacidade é ligada
    // com a seção desmontada, então o observador dela não vê a mudança.
    s.page.setMedia(DESKTOP_MQ, false);
    await s.page.settle();
    s.page.document.body.classList.add('privacy-mode');
    /** @type {(() => void) | null} */
    let solta = null;
    s.page.route(async (req) => {
      if (!req.url.startsWith('/api/logs')) {
        return { status: 200, body: { ok: true, version: '2.0.0', uptime: 60, syncWindows: [7, 13, 19, 22] } };
      }
      await new Promise((resolve) => { solta = () => resolve(undefined); });
      return page1([entry(3)]);
    });
    s.page.setMedia(DESKTOP_MQ, true);
    await s.page.settle();
    assert.equal(s.linhas().length, 0, 'a lista guardada reapareceu com dados privados');
    solta();
    await s.page.settle();
    assert.equal(s.linhas().length, 1);
  });

  await t.test('a cada 5 s busca as novas por after; sem novidade não redesenha', async (st) => {
    const s = await monta(st, [page1([entry(1)]), page1([]), page1([entry(0)])]);
    assert.equal(s.page.el('sb-logs-live').textContent, 'Atualiza a cada 5 s');
    const escritas = contaEscritas(s.page.el('sb-logs-list'));
    await s.page.tick(4900);
    assert.equal(s.logs().length, 1, 'tick antes dos 5 s');
    await s.page.tick(100);
    assert.equal(s.logs().length, 2);
    assert.match(/** @type {string} */ (s.logs().at(-1)), /after=c1/);
    assert.equal(escritas.n, 0, 'a lista foi redesenhada');
    await s.page.tick(5000);
    assert.equal(s.linhas().length, 2);
    assert.match(s.linhas()[0], /linha 0/);
  });

  await t.test('Pausar para o ciclo; Retomar busca na hora e volta a ciclar', async (st) => {
    const s = await monta(st, [page1([entry(1)])]);
    await s.clica('sb-logs-pause');
    assert.equal(s.page.el('sb-logs-pause').textContent, 'Retomar');
    assert.equal(s.page.el('sb-logs-live').textContent, 'Atualização pausada');
    await s.page.tick(15000);
    assert.equal(s.logs().length, 1);
    await s.clica('sb-logs-refresh');
    assert.equal(s.logs().length, 2);
    await s.page.tick(15000);
    assert.equal(s.logs().length, 2, 'Atualizar com a pausa não religa o ciclo');
    await s.clica('sb-logs-pause');
    assert.equal(s.page.el('sb-logs-pause').textContent, 'Pausar');
    assert.equal(s.logs().length, 3);
    assert.match(/** @type {string} */ (s.logs().at(-1)), /after=c1/);
    await s.page.tick(5000);
    assert.equal(s.logs().length, 4);
  });

  await t.test('aba escondida e texto selecionado na lista passam a vez', async (st) => {
    const s = await monta(st, [page1([entry(1)])]);
    s.page.setVisibility('hidden');
    await s.page.tick(10000);
    assert.equal(s.logs().length, 1);
    s.page.setVisibility('visible');
    s.page.setSelection({ isCollapsed: false, anchorNode: s.page.el('sb-logs-list') });
    await s.page.tick(10000);
    assert.equal(s.logs().length, 1);
    s.page.setSelection({});
    await s.page.tick(5000);
    assert.equal(s.logs().length, 2);
  });

  await t.test('teardown e available:false encerram o ciclo', async (st) => {
    const s = await monta(st, [page1([entry(1)])]);
    s.page.window.Pages.sobre.teardown();
    await s.page.tick(15000);
    assert.equal(s.logs().length, 1);

    const off = await monta(st, [{ status: 200, body: { ok: true, available: false, reason: 'Sem journal.' } }]);
    assert.match(off.status(), /Sem journal\./);
    await off.page.tick(15000);
    assert.equal(off.logs().length, 1);
  });

  await t.test('a vista inicial não chama a API; abrir os Detalhes monta os registros', async (st) => {
    const s = await monta(st, [page1([entry(1)])], { details: false });
    assert.deepEqual(s.logs(), []);
    assert.equal(s.page.el('sb-logs-sec').hidden, true);
    await s.abre();
    assert.equal(s.linhas().length, 1);
    assert.equal(s.page.el('sb-logs-sec').hidden, false);
    await s.clica('sb-back');
    assert.equal(s.page.el('sb-logs-sec').hidden, true);
    assert.equal(s.page.el('sb-home').hidden, false);
  });

  await t.test('o item "Registros do sistema" do menu abre os Detalhes nos registros', async (st) => {
    const s = await monta(st, [page1([entry(1)])], { details: false });
    await s.clica('sb-more');
    assert.equal(s.page.el('sb-menu').hidden, false);
    await s.abre('registros');
    assert.equal(s.linhas().length, 1);
    assert.equal(s.page.el('sb-menu').hidden, true);
  });

  await t.test('estreitar a janela esconde a seção e alargar volta a montar', async (st) => {
    const s = await monta(st, [page1([entry(1)]), page1([entry(1)])]);
    s.page.setMedia(DESKTOP_MQ, false);
    await s.page.settle();
    assert.equal(s.page.el('sb-logs-sec').hidden, true);
    const before = s.logs().length;
    s.page.setMedia(DESKTOP_MQ, true);
    await s.page.settle();
    assert.equal(s.page.el('sb-logs-sec').hidden, false);
    assert.ok(s.logs().length > before);
  });
});

test('registros do sistema: lista limitada a 500 entradas', async (t) => {
  const lote = (de, n) => Array.from({ length: n }, (_, i) => entry(de + i, { cursor: 'c' + (de + i) }));

  await t.test('paginação para no limite e esconde "Carregar anteriores"', async (st) => {
    const s = await monta(st, [page1(lote(1000, 200), true), page1(lote(2000, 200), true), page1(lote(3000, 200), true)]);
    await s.clica('sb-logs-older');
    await s.clica('sb-logs-older');
    assert.equal(s.linhas().length, 500);
    assert.equal(s.page.el('sb-logs-more').hidden, true, 'no limite não há mais o que carregar');
  });

  await t.test('atualização automática descarta as mais antigas e volta a oferecer anteriores', async (st) => {
    const s = await monta(st, [page1(lote(1000, 200), true), page1(lote(2000, 200), true), page1(lote(3000, 100), false), page1(lote(1, 5), false)]);
    await s.clica('sb-logs-older');
    await s.clica('sb-logs-older');
    assert.equal(s.linhas().length, 500);
    await s.page.tick(5000);
    assert.equal(s.linhas().length, 500, 'as 5 novas entram, as 5 mais antigas saem');
    assert.match(s.linhas()[0], /linha 1$/);
    assert.ok(!s.linhas().some(l => l.endsWith('linha 3099')), 'a mais antiga foi descartada');
    assert.equal(s.page.el('sb-logs-more').hidden, false, 'há anteriores no servidor');
  });
});

test('janela estreita (telefone): os Detalhes abrem sem registros e sem chamar a API', async (t) => {
  const s = await monta(t, [page1([entry(1)])], { desktop: false, details: false });
  await s.abre();
  assert.equal(s.page.el('sb-adv').hidden, false, 'os Detalhes técnicos abriram');
  assert.equal(s.page.el('sb-logs-sec').hidden, true);
  assert.deepEqual(s.logs(), []);
});
