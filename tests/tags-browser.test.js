'use strict';
require('./_setup');
// Página Tags no Chromium: catálogo, detalhe, vazio, cadastro e telefone.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');

const COVERAGE = { from: '2025-07-01', to: '2026-06-30' };

function catalogo(extra = {}) {
  return {
    ok: true,
    coverage: COVERAGE,
    tags: [
      { id: 'tag-viagem', tag: 'Viagem', color: '#6f8bfa', description: 'Férias', registered: true, hidden: false,
        transactionCount: 5, firstTransactionDate: '2026-01-02', lastTransactionDate: '2026-06-13', net: 19000 },
      { id: 'tag-trabalho', tag: 'trabalho', color: null, description: null, registered: true, hidden: false,
        transactionCount: 2, firstTransactionDate: '2026-02-02', lastTransactionDate: '2026-03-03', net: 24000 },
      { id: null, tag: 'férias-2026', color: null, description: null, registered: false, hidden: false,
        transactionCount: 1, firstTransactionDate: '2026-04-02', lastTransactionDate: '2026-04-02', net: 1000 },
      { id: 'tag-oculta', tag: 'oculta', color: '#000000', description: null, registered: true, hidden: true,
        transactionCount: 0, firstTransactionDate: null, lastTransactionDate: null, net: 0 },
    ],
    unregisteredCount: 1,
    untaggedCount: 2,
    overlapping: true,
    excluded: { count: 2, groups: [{ reason: 'transferencias', currency: 'BRL', count: 1, total: -900 },
      { reason: 'usd', currency: 'USD', count: 1, total: -1100 }] },
    ...extra,
  };
}

const SALARIO = {
  id: 'tag-salario', tag: 'salario', color: '#22c55e', description: null, registered: true, hidden: false,
  transactionCount: 1, firstTransactionDate: '2026-06-01', lastTransactionDate: '2026-06-01', net: -780000,
};

function resumo(tag, extraTags = [], baseTags = catalogo().tags) {
  const row = [...baseTags, ...extraTags].find(item => item.tag === tag);
  const net = (row && row.net) || 0;
  return {
    ok: true,
    coverage: COVERAGE,
    tag: row,
    net,
    expenses: net > 0 ? net : 0,
    income: net < 0 ? -net : 0,
    otherTags: { count: 1, tags: [{ tag: 'trabalho', count: 1 }] },
    byCategory: [{ label: 'Lazer', amount: 19000 }],
    byMonth: [
      { label: '2026-01', amount: 5000 }, { label: '2026-02', amount: 4000 }, { label: '2026-03', amount: 3000 },
      { label: '2026-04', amount: 2000 }, { label: '2026-05', amount: 1000 }, { label: '2026-06', amount: 4000 },
    ],
    excluded: { count: 0, groups: [] },
  };
}

async function setup(t, { empty = false, extraTags = [], emptyOnlyFirstPeriod = false,
  tagDoPeriodo = false, holdFirstCatalogo = false, countZero = false, now = null } = {}) {
  const server = createFakeServer();
  await new Promise(resolve => { server.listen(0, () => resolve(undefined)); });
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  if (now) await page.clock.setFixedTime(now);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  let created = false;
  let renamed = null;
  let firstFrom = null;
  const posts = [];
  let holdResumo = false;
  const held = [];
  let holdWrite = false;
  const heldWrites = [];
  let catalogoPreso = false;
  const heldCatalogo = [];
  t.after(() => page.close());
  await page.route('**/api/tags**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (holdResumo && url.pathname === '/api/tags/resumo') {
      await new Promise(resolve => { held.push(resolve); });
    }
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      posts.push({ url: url.pathname, body });
      if (url.pathname === '/api/tags') created = true;
      if (url.pathname === '/api/tags/renomear') renamed = body.nome;
      if (holdWrite) await new Promise(resolve => { heldWrites.push(resolve); });
      const answer = url.pathname === '/api/tags/renomear'
        ? { ok: true, id: body.id, tag: body.nome, alterados: 2 }
        : url.pathname === '/api/tags/excluir'
          ? { ok: true, id: body.id, tag: 'Viagem', alterados: body.tambemDasTransacoes ? 5 : 0 }
          : { ok: true, id: 'tag-nova', tag: 'nova' };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
      return;
    }
    if (url.pathname === '/api/tags/contagem') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, count: countZero ? 0 : 5 }) });
      return;
    }
    const from = url.searchParams.get('from');
    if (firstFrom === null && url.pathname === '/api/tags') firstFrom = from;
    if (holdFirstCatalogo && url.pathname === '/api/tags' && !catalogoPreso) {
      catalogoPreso = true;
      await new Promise(resolve => { heldCatalogo.push(resolve); });
    }
    const firstPeriodEmpty = emptyOnlyFirstPeriod && from === firstFrom;
    const periodoTag = {
      id: 'tag-' + from, tag: 'periodo-' + from, color: null, description: null, registered: true,
      hidden: false, transactionCount: 1, firstTransactionDate: from, lastTransactionDate: from, net: 1000,
    };
    const baseTags = catalogo().tags.map(row => (renamed && row.tag === 'Viagem' ? { ...row, tag: renamed } : row));
    const body = url.pathname === '/api/tags/resumo'
      ? resumo(url.searchParams.get('tag') || '', tagDoPeriodo ? [periodoTag] : extraTags, baseTags)
      : tagDoPeriodo
        ? catalogo({ coverage: { from: from || '', to: url.searchParams.get('to') || '' }, tags: [periodoTag],
          unregisteredCount: 0, untaggedCount: 0 })
        : (empty || firstPeriodEmpty ? catalogo({ tags: [], unregisteredCount: 0, untaggedCount: 0 }) : catalogo({
          tags: [...baseTags, ...extraTags, ...(created ? [{ id: 'tag-nova', tag: 'nova', color: null, description: null, registered: true, hidden: false,
            transactionCount: 0, firstTransactionDate: null, lastTransactionDate: null, net: 0 }] : [])],
        }));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  return {
    page,
    port,
    errors,
    posts,
    holdResumo: () => { holdResumo = true; },
    releaseResumo: () => { held.splice(0).forEach(resolve => resolve(undefined)); },
    holdWrite: () => { holdWrite = true; },
    releaseWrites: () => { heldWrites.splice(0).forEach(resolve => resolve(undefined)); },
    releaseCatalogo: () => { heldCatalogo.splice(0).forEach(resolve => resolve(undefined)); },
  };
}

test('página Tags mostra o catálogo, o detalhe da tag e o aviso de sobreposição', async t => {
  const { page, port, errors } = await setup(t);
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.getByText('Viagem', { exact: true }).first().waitFor();
  assert.equal(await page.locator('.tags-row').count(), 3, 'oculta fica fora por padrão');
  assert.equal(await page.locator('#tags-title').textContent(), 'Tags em 12 meses (Jul/25 a Jun/26)');
  assert.match(await page.locator('#tags-detail .tags-kpi-val').textContent(), /190,00/);
  assert.equal(await page.locator('#tags-detail .tags-card').count(), 3,
    'sem receita, Despesas não repete o Custo líquido');
  assert.equal(await page.locator('#tags-detail .tags-card-label').allTextContents().then(list => list.includes('Despesas')), false);
  assert.equal(await page.getByText('Um lançamento pode ter várias tags', { exact: false }).isVisible(), true);
  assert.equal(await page.getByText('Fora do relatório', { exact: false }).isVisible(), true);
  assert.equal(await page.getByText('1 lançamento também em trabalho', { exact: false }).isVisible(), true);

  await page.locator('.tags-row[data-tag="trabalho"]').click();
  await page.waitForFunction(() => document.querySelector('#tags-detail .tags-chip-name')?.textContent === 'trabalho');
  assert.equal(await page.locator('.tags-row[aria-current="true"]').getAttribute('data-tag'), 'trabalho');
  const viewLink = page.locator('#tags-detail a[data-action="view"]');
  const link = await viewLink.getAttribute('href');
  assert.match(link, /\/transacoes\?mes=\d{4}-\d{2}&q=%23trabalho/);
  assert.equal(await viewLink.evaluate(el => getComputedStyle(el).textDecorationLine), 'none',
    'Ver transações é botão como os vizinhos, não link sublinhado');

  await page.locator('#tags-hidden').check();
  assert.equal(await page.locator('.tags-row').count(), 4, 'mostrar ocultas libera a tag');
  assert.deepEqual(errors, []);

  // Link "Ver transações": mês + busca textual (paliativo até o filtro exato).
  await page.goto(`http://127.0.0.1:${port}/transacoes?mes=2026-06&q=%23viagem`);
  await page.locator('#trx-content').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#f-search').inputValue(), '#viagem');
});

test('período sem tags não deixar o layout escondido ao voltar a ter tags', async t => {
  const { page, port } = await setup(t, { emptyOnlyFirstPeriod: true });
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.getByText('Nenhuma tag ainda', { exact: true }).waitFor();
  assert.equal(await page.locator('#tags-layout').isVisible(), false, 'sem tags o layout some');

  await page.locator('#tags-btn-prev').click();
  await page.locator('.tags-row').first().waitFor();
  await page.waitForFunction(() => document.getElementById('tags-empty')?.hidden === true);
  assert.equal(await page.locator('#tags-layout').isVisible(), true, 'com tags o layout volta');
  assert.equal(await page.locator('#tags-empty').isVisible(), false, 'o vazio anterior é limpo');
});

test('resposta atrasada de uma visita não sobrescreve o catálogo da visita nova', async t => {
  const { page, port, releaseCatalogo } = await setup(t, { tagDoPeriodo: true, holdFirstCatalogo: true });
  const mes = (base, delta) => {
    const date = new Date(base.slice(0, 7) + '-01T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + delta);
    return date.toISOString().slice(0, 7);
  };
  const pedidoInicial = page.waitForRequest(req => req.method() === 'GET' && new URL(req.url()).pathname === '/api/tags');
  await page.goto(`http://127.0.0.1:${port}/tags`);
  const inicial = await pedidoInicial;
  const fromInicial = new URL(inicial.url()).searchParams.get('from') || '';
  // A primeira visita pediu os 12 meses que terminam no mês exibido.
  const mesAnterior = mes(fromInicial, 10);
  const fromNovo = mes(fromInicial, -1) + '-01';

  // O catálogo da primeira visita fica pendente; sai da página com ele em voo,
  // já no mês anterior (a página que recebe a saída lembra o mês escolhido).
  await page.evaluate(mes => {
    const link = document.createElement('a');
    link.href = '/transacoes?mes=' + mes;
    document.body.appendChild(link);
    link.click();
  }, mesAnterior);
  await page.locator('#trx-content').waitFor({ state: 'visible' });
  await page.waitForFunction(mes => document.querySelector('#trx-nav-mount .month-label')?.getAttribute('data-view-month') === mes, mesAnterior);

  // Volta pela navegação: a visita nova abre no mês anterior e pinta o catálogo.
  await page.locator('.sb-nav a[href="/tags"]').click();
  await page.locator('.tags-row[data-tag="periodo-' + fromNovo + '"]').waitFor();
  await page.waitForFunction(mes => document.querySelector('#tags-nav-mount .month-label')?.getAttribute('data-view-month') === mes, mesAnterior);
  const tagNova = await page.locator('.tags-row').first().getAttribute('data-tag');
  const periodoNovo = await page.locator('#tags-title').textContent();

  // A resposta antiga chega depois: o redesenho do seletor marca o fim da carga
  // antiga — se o catálogo dela tivesse pintado, já teria pintado até aqui.
  const cargaAntiga = page.evaluate(() => new Promise(resolve => {
    const mount = /** @type {Element} */ (document.getElementById('tags-nav-mount'));
    const observer = new MutationObserver(() => { observer.disconnect(); resolve(undefined); });
    observer.observe(mount, { childList: true, subtree: true });
  }));
  const respostaAntiga = page.waitForResponse(res => res.request().method() === 'GET'
    && new URL(res.url()).pathname === '/api/tags'
    && new URL(res.url()).searchParams.get('from') === fromInicial);
  releaseCatalogo();
  await Promise.all([respostaAntiga, cargaAntiga]);

  assert.equal(await page.locator('.tags-row').first().getAttribute('data-tag'), tagNova);
  assert.equal(await page.locator('#tags-title').textContent(), periodoNovo);
});

test('vazio sem tags explica a hashtag e permite criar', async t => {
  const { page, port } = await setup(t, { empty: true });
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.getByText('Nenhuma tag ainda', { exact: true }).waitFor();
  assert.match(await page.locator('#tags-empty').textContent(), /#viagem/);
  await page.locator('#tags-new').click();
  await page.locator('#tags-form-name').waitFor();
  assert.equal(await page.locator('#tags-layout').isVisible(), true);
});

test('criar tag envia o cadastro e recarrega o catálogo', async t => {
  const { page, port, posts } = await setup(t);
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.locator('#tags-new').click();
  await page.locator('#tags-form-name').fill('nova');
  await page.locator('#tags-form-desc').fill('Teste');
  await page.locator('#tags-form-save').click();
  await page.waitForFunction(() => document.querySelectorAll('.tags-row').length === 4);
  assert.deepEqual(posts, [{ url: '/api/tags', body: { tag: 'nova', color: null, description: 'Teste' } }]);
});

test('renomear reescreve as notas pela rota e mantém a seleção no nome novo', async t => {
  const { page, port, posts } = await setup(t);
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.locator('.tags-row[data-tag="Viagem"]').click();
  await page.waitForFunction(() => document.querySelector('#tags-detail .tags-chip-name')?.textContent === 'Viagem');

  await page.locator('#tags-detail [data-action="rename"]').click();
  await page.locator('#tags-form-name').waitFor();
  assert.equal(await page.locator('#tags-form-name').inputValue(), 'Viagem', 'o formulário abre com o nome atual');
  await page.locator('#tags-form-name').fill('Turismo');
  await page.locator('#tags-form-save').click();

  await page.locator('.tags-row[data-tag="Turismo"]').waitFor();
  assert.deepEqual(posts, [{ url: '/api/tags/renomear', body: { id: 'tag-viagem', nome: 'Turismo' } }]);
  await page.waitForFunction(() => document.querySelector('#tags-detail .tags-chip-name')?.textContent === 'Turismo');
});

test('excluir mostra quantas transações têm a tag e permite tirá-la das notas', async t => {
  const { page, port, posts } = await setup(t);
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.locator('.tags-row[data-tag="Viagem"]').click();
  await page.waitForFunction(() => document.querySelector('#tags-detail .tags-chip-name')?.textContent === 'Viagem');

  await page.locator('#tags-detail [data-action="delete"]').click();
  await page.locator('.overlay .confirm-card').waitFor();
  assert.match(await page.locator('.tags-delete-extra').textContent(), /Excluir também das 5 transações/);
  assert.equal(await page.locator('#tags-delete-notes').isChecked(), false, 'a remoção das notas é opcional');
  await page.locator('[data-confirm="cancel"]').click();
  await page.locator('.overlay').waitFor({ state: 'detached' });
  assert.equal(posts.length, 0, 'cancelar não escreve');

  await page.locator('#tags-detail [data-action="delete"]').click();
  await page.locator('.tags-delete-extra').waitFor();
  await page.locator('#tags-delete-notes').check();
  await page.locator('[data-confirm="ok"]').click();
  await page.locator('.toast', { hasText: 'Tag excluída' }).first().waitFor();
  assert.deepEqual(posts, [{ url: '/api/tags/excluir', body: { id: 'tag-viagem', tambemDasTransacoes: true } }]);
});

test('contagem local zero mantém a opção de limpar as notas', async t => {
  const { page, port, posts } = await setup(t, { countZero: true });
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.locator('.tags-row[data-tag="Viagem"]').click();
  await page.waitForFunction(() => document.querySelector('#tags-detail .tags-chip-name')?.textContent === 'Viagem');

  await page.locator('#tags-detail [data-action="delete"]').click();
  await page.locator('.overlay .confirm-card').waitFor();
  assert.equal(await page.locator('.tags-delete-extra').textContent(), 'Excluir também das notas (nenhuma ocorrência local)');
  assert.equal(await page.locator('#tags-delete-notes').isChecked(), false, 'a limpeza continua opcional');
  await page.locator('#tags-delete-notes').check();
  await page.locator('[data-confirm="ok"]').click();
  await page.locator('.toast', { hasText: 'Tag excluída' }).first().waitFor();
  assert.deepEqual(posts, [{ url: '/api/tags/excluir', body: { id: 'tag-viagem', tambemDasTransacoes: true } }],
    'com zero local a opção ainda remove a tag pendente no sync');
});

test('detalhe pendente que chega com o formulário aberto respeita o que foi digitado', async t => {
  const { page, port, holdResumo, releaseResumo } = await setup(t);
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.locator('#tags-detail .tags-kpi-val').waitFor();

  holdResumo();
  await page.locator('.tags-row[data-tag="trabalho"]').click();
  await page.locator('#tags-new').click();
  await page.locator('#tags-form-name').fill('nova');
  await page.locator('#tags-form-desc').fill('Teste');

  releaseResumo();
  await page.waitForFunction(() => !document.getElementById('tags-detail').classList.contains('is-loading'));
  assert.equal(await page.locator('#tags-form-name').inputValue(), 'nova');
  assert.equal(await page.locator('#tags-form-desc').inputValue(), 'Teste');
});

test('trocar o período mantém o formulário aberto e preenchido', async t => {
  const { page, port } = await setup(t);
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.locator('#tags-detail .tags-kpi-val').waitFor();

  await page.locator('#tags-new').click();
  await page.locator('#tags-form-name').fill('nova');
  await page.locator('#tags-form-desc').fill('Teste');

  const catalogoResponse = page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname === '/api/tags');
  const resumoResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tags/resumo');
  await page.locator('#tags-btn-prev').click();
  await Promise.all([catalogoResponse, resumoResponse]);

  assert.equal(await page.locator('#tags-form').count(), 1, 'o formulário continua na tela');
  assert.equal(await page.locator('#tags-form-name').inputValue(), 'nova');
  assert.equal(await page.locator('#tags-form-desc').inputValue(), 'Teste');
  assert.equal(await page.locator('#tags-detail .skel-card').count(), 0, 'sem esqueleto por baixo do formulário');
});

test('salvar atualiza o catálogo mesmo se o formulário fechar durante o envio', async t => {
  const { page, port, errors, holdWrite, releaseWrites } = await setup(t);
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  await page.locator('#tags-new').click();
  await page.locator('#tags-form-name').fill('nova');

  holdWrite();
  const request = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/api/tags');
  await page.locator('#tags-form-save').click();
  await request;

  await page.locator('#tags-form [data-action="back"]').click();
  assert.equal(await page.locator('#tags-form').count(), 0, 'o formulário fecha durante o envio');

  releaseWrites();
  await page.locator('.tags-row[data-tag="nova"]').waitFor({ timeout: 5000 });
  await page.locator('.toast', { hasText: 'Tag criada' }).first().waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('receita líquida sai com "+" e val-pos na lista e no custo líquido; despesa sem sinal', async t => {
  const { page, port } = await setup(t, { extraTags: [SALARIO] });
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  const salario = page.locator('.tags-row[data-tag="salario"]');
  await salario.waitFor();
  const receita = salario.locator('.tags-row-val');
  assert.match(await receita.textContent(), /^\+R\$/);
  assert.equal(await receita.evaluate(el => el.classList.contains('val-pos')), true);

  const despesa = page.locator('.tags-row[data-tag="Viagem"] .tags-row-val');
  assert.match(await despesa.textContent(), /^R\$/);
  assert.equal(await despesa.evaluate(el => el.classList.contains('val-out')), true);

  const tip = await page.locator('.tags-list-head span[data-tooltip]').getAttribute('data-tooltip');
  assert.match(tip, /despesas menos receitas/i);
  assert.match(tip, /Sem sinal é custo; com \+, entrou mais do que saiu/);

  await salario.click();
  await page.waitForFunction(() => document.querySelector('#tags-detail .tags-chip-name')?.textContent === 'salario');
  const kpi = page.locator('#tags-detail .tags-kpi-val');
  assert.match(await kpi.textContent(), /^\+R\$/);
  assert.equal(await kpi.evaluate(el => el.classList.contains('val-pos')), true);
});

test('título mostra o período somado no seletor em junho e em janeiro, não o ano civil', async t => {
  const { page, port } = await setup(t, { tagDoPeriodo: true, now: '2026-06-12T12:00:00' });
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('.tags-row').first().waitFor();
  assert.equal(await page.locator('#tags-title').textContent(), 'Tags em 12 meses (Jul/25 a Jun/26)');

  await page.locator('#tags-nav-mount .month-label').click();
  await page.locator('.mp-cell[data-month="2026-01"]').click();
  await page.waitForFunction(() => document.querySelector('#tags-nav-mount .month-label')?.getAttribute('data-view-month') === '2026-01');
  await page.waitForFunction(() => document.querySelector('#tags-title')?.textContent === 'Tags em 12 meses (Fev/25 a Jan/26)');
  assert.equal(await page.locator('#tags-title').textContent(), 'Tags em 12 meses (Fev/25 a Jan/26)');
});

test('no telefone a lista e o detalhe são telas empilhadas com Voltar', async t => {
  const { page, port } = await setup(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://127.0.0.1:${port}/tags`);
  await page.locator('#tags-content:not([hidden])').waitFor();
  assert.equal(await page.locator('#tags-detail').isVisible(), false);
  await page.locator('.tags-row[data-tag="férias-2026"]').click();
  await page.waitForFunction(() => document.querySelector('#tags-detail .tags-chip-name')?.textContent === 'férias-2026');
  assert.equal(await page.locator('#tags-detail').isVisible(), true);
  assert.equal(await page.locator('#tags-list').isVisible(), false);
  await page.locator('#tags-detail [data-action="back"]').first().click();
  assert.equal(await page.locator('#tags-list').isVisible(), true);
});
