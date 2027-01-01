'use strict';
require('./_setup');

// Sino de alertas da topbar (web/alertas.js): badge, painel, interação e largura
// da topbar. Fixtures sintéticas; o Dashboard só serve de página-hospedeira.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { _loadDashboard, alertasPayload, abrirSino } = require('./_dashboard-harness.js');

const dividas = n => Array.from({ length: n }, (_, i) => ({ source: 'divida', id: 'divida:d' + i, name: 'Dívida ' + (i + 1), date: '2026-06-01' }));
const SO_AVISOS = alertasPayload({ uncategorized: { count: 3, total: 4500 }, creditEnd: { date: '2026-07-20', exhausted: false, disponivel: 1000 } });
const COM_CRITICO = alertasPayload({
  creditEnd: { date: '2026-07-20', exhausted: false, disponivel: 1000 },
  pendencias: { unchecked: [], items: [
    { source: 'saldo', id: 'saldo:a', name: 'Conta Exemplo', amount: -150000, date: '2026-07-10' },
    ...dividas(9),
  ] },
  uncategorized: { count: 14, total: 98000 },
});

/** Espera a transição de entrada do painel terminar: medido no meio dela, o
 * `translateY(-2px)` do keyframe inicial tira o painel de baixo da topbar.
 * @param {import('playwright').Locator} painel */
const assentado = painel => painel.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => null))));

test('SINO sem alertas: sem badge, rótulo simples e estado vazio; Esc devolve o foco ao sino', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: alertasPayload({}) });
  const bell = page.locator('#btn-alerts');
  await page.locator('#alerts-panel .al-hd').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#alerts-badge').isHidden(), true);
  assert.equal(await bell.getAttribute('aria-label'), 'Alertas');
  assert.equal(await bell.getAttribute('aria-expanded'), 'false');
  assert.equal(await bell.getAttribute('aria-controls'), 'alerts-panel');
  // Primeiro ícone de .tb-right, antes do olho da privacidade.
  assert.equal(await page.locator('.tb-right > :first-child #btn-alerts').count(), 1);
  assert.equal(await page.locator('#actual-dot').count(), 0, 'o ponto do botão do Actual saiu');

  await abrirSino(page);
  assert.equal(await bell.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'alerts-panel', 'o foco vai para o painel');
  assert.equal(await page.locator('#alerts-panel .al-empty').innerText(), 'Nada pendente');
  await page.keyboard.press('Escape');
  assert.equal(await bell.getAttribute('aria-expanded'), 'false');
  await page.locator('#alerts-panel').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'btn-alerts', 'o foco volta ao sino');
});

test('SINO só com avisos: badge âmbar com a contagem total no rótulo', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: SO_AVISOS });
  const badge = page.locator('#alerts-badge');
  await badge.waitFor({ state: 'visible' });
  assert.equal(await badge.innerText(), '2');
  assert.match(await badge.getAttribute('class'), /alerts-badge--warn/);
  assert.equal(await page.locator('#btn-alerts').getAttribute('aria-label'), 'Alertas: 2 pendentes');
  await abrirSino(page);
  assert.equal(await page.locator('#alerts-panel .al-sev--bad').count(), 0);
  assert.equal(await page.locator('#alerts-panel .al-grp-title').allTextContents().then(x => x.join()), 'Avisos');
});

test('SINO: automação, configuração, sincronização e plano aparecem com link para a aba certa', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    alertas: alertasPayload({
      automation: { newProposals: 3, conflicts: 2, integrity: true },
      configuration: { blocked: 2 },
      sync: {
        pluggyLastError: 'timeout', pluggyLastErrorAt: '2026-07-12T10:00:00Z', lastPluggyImport: '2026-07-11T10:00:00Z',
        budgetDownloadLastError: 'boom', budgetDownloadLastErrorAt: '2026-07-10T10:00:00Z', lastBudgetDownload: '2026-07-11T10:00:00Z',
      },
      plan: {
        budgetSemantics: { mode: 'tracking', available: true },
        unplanned: { total: 5000, zeroBudget: [{ name: 'Mercado', spent: 2000 }], uncategorized: { count: 2, total: 3000 } },
        overBudget: { total: 1200, categories: [{ name: 'Lazer', excess: 1200, budgeted: 5000 }] },
        classification: {
          enabled: { fixed: true, guiltFree: true }, configured: { fixed: true, guiltFree: true },
          unmatched: { fixed: [], guiltFree: [] }, overlaps: [], coverage: { pct: 100 },
        },
      },
    }),
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#alerts-badge').innerText(), '7');
  await abrirSino(page);
  const rows = page.locator('#alerts-panel .al-row');
  const hrefs = await rows.evaluateAll(els => els.map(el => el.getAttribute('href')));
  assert.ok(hrefs.includes('/configuracao'));
  assert.ok(hrefs.includes('/automacao#ir-tab-proposals'));
  assert.ok(hrefs.includes('/automacao#ir-tab-conflicts'));
  assert.ok(hrefs.includes('/automacao#ir-tab-integrity'));
  assert.ok(hrefs.includes('/sobre'));
  assert.ok(hrefs.filter(href => /^\/plano\?month=\d{4}-\d{2}$/.test(href)).length === 2);
  assert.equal(await page.locator('#alerts-panel .al-sev--bad').innerText(), '5');
  assert.equal(await page.locator('#alerts-panel .al-sev--warn').innerText(), '2');
  const textos = await rows.allInnerTexts();
  assert.ok(textos.some(texto => /Configuração pausada/.test(texto)));
  assert.ok(textos.some(texto => /sincronização dos extratos/.test(texto)));
  assert.ok(textos.some(texto => /3 propostas de alta confiança/.test(texto)));
  assert.ok(textos.some(texto => /2 conflitos de alta confiança/.test(texto)));
  assert.ok(textos.some(texto => /integridade na importação/.test(texto)));
  assert.ok(textos.some(texto => /1 categoria excedida/.test(texto)));
  assert.ok(textos.some(texto => /1 categoria sem orçamento/.test(texto)));
});

test('SINO: fonte migrada que falhou aparece como não conferida', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    alertas: alertasPayload({
      automation: { newProposals: null, conflicts: null, integrity: null },
      configuration: { blocked: null },
      sync: null,
      plan: null,
    }),
  });
  await page.locator('#alerts-panel .al-hd').waitFor({ state: 'attached' });
  await abrirSino(page);
  const aviso = await page.locator('#alerts-panel .al-unchecked').innerText();
  assert.match(aviso, /automação/);
  assert.match(aviso, /integridade da importação/);
  assert.match(aviso, /configuração/);
  assert.match(aviso, /sincronização/);
  assert.match(aviso, /plano/);
  assert.equal(await page.locator('#alerts-badge').isHidden(), true, 'não conferido não conta no badge');
});

test('SINO com crítico: badge vermelho, grupos Críticos e Avisos e painel que rola', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 520 }, undefined, { alertas: COM_CRITICO });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  assert.match(await page.locator('#alerts-badge').getAttribute('class'), /alerts-badge--bad/);
  assert.equal(await page.locator('#alerts-badge').innerText(), '12');
  await abrirSino(page);
  assert.deepEqual(await page.locator('#alerts-panel .al-grp-title').allTextContents(), ['Críticos', 'Avisos']);
  assert.equal(await page.locator('#alerts-panel .al-sev--bad').innerText(), '1');
  assert.equal(await page.locator('#alerts-panel .al-sev--warn').innerText(), '11');
  const rolagem = await page.locator('#alerts-panel .al-body').evaluate(el => ({ rola: el.scrollHeight > el.clientHeight + 1, overflow: getComputedStyle(el).overflowY }));
  assert.deepEqual(rolagem, { rola: true, overflow: 'auto' }, 'sem "mostrar mais": o painel tem altura máxima e rola');
  const caixa = await page.locator('#alerts-panel').boundingBox();
  assert.ok(caixa && caixa.y + caixa.height <= 520, 'o painel cabe na janela');
  assert.equal(await page.locator('#alerts-panel .al-row--bad .al-amt').innerText().then(x => x.includes('1.500,00')), true, 'o valor aparece no nível 4');
  const tamanho = await page.locator('#alerts-panel .al-amt').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(tamanho >= 12 && tamanho <= 14, `valor entre 12 e 14 px no desktop (${tamanho})`);
});

test('SINO no desktop: popover ancorado com setinha; clicar fora e no sino fecham', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: COM_CRITICO });
  await abrirSino(page);
  await page.waitForTimeout(300); // fim da transição de entrada
  const { painel, sino, seta } = await page.evaluate(() => {
    const p = /** @type {HTMLElement} */ (document.getElementById('alerts-panel'));
    return { painel: p.getBoundingClientRect().toJSON(), sino: /** @type {HTMLElement} */ (document.getElementById('btn-alerts')).getBoundingClientRect().toJSON(),
      seta: getComputedStyle(p, '::before').content };
  });
  assert.ok(painel.top >= sino.bottom, 'o painel abre sob o sino');
  assert.ok(painel.right >= sino.right - 1 && painel.left < sino.left, 'ancorado ao sino');
  assert.equal(seta, '""', 'tem setinha');
  await page.mouse.click(700, 25); // vão da topbar, longe de qualquer link
  assert.equal(await page.locator('#btn-alerts').getAttribute('aria-expanded'), 'false', 'clicar fora fecha');
  await abrirSino(page);
  await page.locator('#btn-alerts').click();
  await page.locator('#alerts-panel').waitFor({ state: 'hidden' });
});

test('SINO no telefone: painel de largura total sob a topbar, fundo escurecido e linhas de 48 px', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, undefined, { alertas: COM_CRITICO, touch: true });
  await abrirSino(page);
  await assentado(page.locator('#alerts-panel'));
  const m = await page.evaluate(() => {
    const p = /** @type {HTMLElement} */ (document.getElementById('alerts-panel')).getBoundingClientRect();
    const top = /** @type {HTMLElement} */ (document.querySelector('.db-topbar')).getBoundingClientRect();
    const scrim = getComputedStyle(/** @type {HTMLElement} */ (document.getElementById('alerts-scrim')));
    const row = /** @type {HTMLElement} */ (document.querySelector('.al-row')).getBoundingClientRect();
    const amt = parseFloat(getComputedStyle(/** @type {HTMLElement} */ (document.querySelector('.al-amt'))).fontSize);
    return { left: p.left, right: p.right, top: p.top, topbarBottom: top.bottom, scrim: scrim.visibility, row: row.height, amt };
  });
  assert.equal(m.left, 0); assert.equal(m.right, 390);
  assert.ok(Math.abs(m.top - m.topbarBottom) <= 1, 'logo abaixo da topbar');
  assert.equal(m.scrim, 'visible');
  // WebKit reporta 47.99999237060547 para uma linha CSS de 48 px (arredondamento
  // do CSSOM); a tolerância de 0.01 px absorve só essa imprecisão, sem aceitar
  // uma linha realmente menor que o alvo.
  assert.ok(m.row >= 48 - 0.01, `linhas de 48 px (${m.row})`);
  assert.ok(m.amt >= 11 && m.amt <= 13, `valor entre 11 e 13 px no telefone (${m.amt})`);
  await page.mouse.click(195, 820);
  assert.equal(await page.locator('#btn-alerts').getAttribute('aria-expanded'), 'false', 'tocar fora fecha');
  await abrirSino(page);
  await page.locator('#btn-alerts').click();
  await page.locator('#alerts-panel').waitFor({ state: 'hidden' });
});

test('SINO: a topbar cabe a 360 px com o badge de dois dígitos, sem cortar marca nem ícones', async t => {
  const page = await _loadDashboard(t, { width: 360, height: 780 }, undefined, { alertas: COM_CRITICO, touch: true });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  const m = await page.evaluate(() => {
    const top = /** @type {HTMLElement} */ (document.querySelector('.db-topbar'));
    const caixas = [...top.querySelectorAll('.tb-brand, .tb-right .tb-icon-btn')].map(e => e.getBoundingClientRect());
    const brand = /** @type {HTMLElement} */ (top.querySelector('.tb-brand')).getBoundingClientRect();
    const sino = /** @type {HTMLElement} */ (document.getElementById('btn-alerts')).getBoundingClientRect();
    const badge = /** @type {HTMLElement} */ (document.getElementById('alerts-badge')).getBoundingClientRect();
    return { scroll: top.scrollWidth > top.clientWidth, min: Math.min(...caixas.map(c => c.left)), max: Math.max(...caixas.map(c => c.right)),
      brandRight: brand.right, sinoLeft: sino.left, badgeRight: badge.right, n: caixas.length, largura: sino.width };
  });
  assert.equal(m.n, 5, 'marca + sino + Pergunte + olho + Dados do orçamento');
  assert.equal(m.scroll, false);
  assert.ok(m.min >= 0 && m.max <= 360, `tudo dentro da tela (${m.min}..${m.max})`);
  assert.ok(m.brandRight <= m.sinoLeft, 'a marca não encosta no sino');
  assert.ok(m.badgeRight <= 360, 'o badge não é cortado');
  assert.ok(m.largura >= 44);
});

test('SINO persiste entre páginas e recarrega depois de sincronizar e de pular uma ocorrência', async t => {
  let atual = COM_CRITICO;
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: COM_CRITICO });
  await page.route('**/api/alertas', route => route.fulfill({ json: atual }));
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  await page.evaluate(() => { /** @type {any} */ (document.getElementById('btn-alerts')).__marca = 1; });
  await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('a[href="/contas"]')).click());
  await page.waitForURL('**/contas');
  assert.equal(await page.evaluate(() => /** @type {any} */ (document.getElementById('btn-alerts')).__marca), 1, 'o chrome não é remontado');
  assert.equal(await page.locator('#alerts-badge').innerText(), '12');

  atual = SO_AVISOS;
  await page.evaluate(async () => { await /** @type {any} */ (window).invalidateFinancialCache(); window.dispatchEvent(new CustomEvent('app:sync-complete')); });
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.textContent === '2');
  atual = alertasPayload({});
  await page.evaluate(async () => { await /** @type {any} */ (window).invalidateFinancialCache(); window.dispatchEvent(new CustomEvent('app:alerts-refresh')); });
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.hidden === true);
});

test('SINO: edição que invalida o cache financeiro recarrega /api/alertas sozinha', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: COM_CRITICO });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#alerts-badge').innerText(), '12');
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: SO_AVISOS }); });
  // Categorizar uma transação invalida o cache sem emitir evento próprio: o
  // sino precisa recarregar por conta da invalidação.
  await page.evaluate(async () => { await /** @type {any} */ (window).invalidateFinancialCache(); });
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.textContent === '2');
  assert.equal(pedidos, 1, 'uma rajada de invalidações pede os alertas uma vez só');
});

test('SINO: salvar a Configuração (PUT /api/config) recarrega o sino', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: COM_CRITICO });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#alerts-badge').innerText(), '12');
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: SO_AVISOS }); });
  await page.route('**/api/config', route => route.fulfill({ json: { ok: true } }));
  // O mesmo PUT que `_onSave` (web/configuracao.js) faz depois de gravar.
  await page.evaluate(() => fetch('/api/config', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
  }));
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.textContent === '2');
  assert.equal(pedidos, 1, 'a gravação da Configuração pede a recarga do sino');
});

test('SINO: várias gravações seguidas pedem os alertas uma vez só', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: COM_CRITICO });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: SO_AVISOS }); });
  await page.route('**/api/config', route => route.fulfill({ json: { ok: true } }));
  await page.evaluate(() => Promise.all([
    fetch('/api/config', { method: 'POST' }),
    fetch('/api/config', { method: 'PATCH' }),
    fetch('/api/config', { method: 'DELETE' }),
  ]));
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.textContent === '2');
  // Passado o debounce, uma segunda recarga apareceria como outro pedido.
  await page.waitForTimeout(700);
  assert.equal(pedidos, 1, 'a rajada de gravações recarrega o sino uma vez');
});

test('SINO: trocar de página com a visão velha recarrega os alertas', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: COM_CRITICO,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: SO_AVISOS }); });
  // A visão foi lida há mais de 30 s; o router não remonta o sino.
  await page.clock.setFixedTime('2026-07-12T12:00:31-03:00');
  await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('a[href="/contas"]')).click());
  await page.waitForURL('**/contas');
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.textContent === '2');
  assert.ok(pedidos >= 1, 'a troca de página relê o sino vencido');
});

test('SINO: trocar de página com a visão fresca não repete a leitura', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: COM_CRITICO,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: SO_AVISOS }); });
  await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('a[href="/contas"]')).click());
  await page.waitForURL('**/contas');
  await page.waitForTimeout(700);
  assert.equal(pedidos, 0, 'a visão de menos de 30 s serve');
});

test('SINO: leitura GET não dispara a recarga', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: COM_CRITICO });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  await page.route('**/api/config', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/alertas', route => route.fulfill({ json: SO_AVISOS }));
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__recargas = 0;
    w.addEventListener('app:alerts-refresh', () => { w.__recargas++; });
  });
  await page.evaluate(async () => {
    await fetch('/api/config');
    await fetch('/api/alertas');
  });
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__recargas), 0, 'só escritas recarregam');
});

test('SINO: resposta sem ok na primeira leitura mostra falha, e abrir tenta de novo', async t => {
  const falha = { status: 500, json: { ok: false, code: 'dataFailed' } };
  let leituras = 0;
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    alertas: () => { leituras++; return leituras === 1 ? falha : { json: COM_CRITICO }; },
  });
  await page.waitForFunction(() => document.querySelector('#alerts-panel .al-empty')?.textContent === 'Não foi possível ler os alertas');
  assert.equal(await page.locator('#alerts-badge').isHidden(), true, 'sem leitura não há badge');
  await abrirSino(page);
  await page.waitForFunction(() => document.querySelectorAll('#alerts-panel .al-row').length > 0);
  assert.equal(await page.locator('#alerts-badge').innerText(), '12');
  assert.ok(leituras >= 2, 'abrir o sino em falha refaz a leitura');
});

test('SINO: resposta sem ok com leitura anterior mantém as linhas na tela', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: SO_AVISOS });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  await abrirSino(page);
  assert.equal(await page.locator('#alerts-panel .al-row').count(), 2);
  await page.route('**/api/alertas', route => route.fulfill({ status: 500, json: { ok: false, code: 'dataFailed' } }));
  await page.evaluate(async () => {
    await /** @type {any} */ (window).invalidateFinancialCache();
    window.dispatchEvent(new CustomEvent('app:alerts-refresh'));
  });
  await page.waitForTimeout(700); // debounce da recarga + resposta
  assert.equal(await page.locator('#alerts-badge').innerText(), '2');
  assert.equal(await page.locator('#alerts-panel .al-row').count(), 2, 'as linhas da última leitura ficam');
  assert.equal(await page.locator('#alerts-panel .al-empty').count(), 0, 'não troca as linhas pelo aviso de falha');
});

const LEITURA = { ...SO_AVISOS, generatedAt: '2026-07-12T15:00:00.000Z' };

/** Esconde a página, avança o relógio e mostra de novo, como o iOS faz. */
function simulaSuspensao() {
  let avanço = 0;
  const agoraReal = Date.now.bind(Date);
  Date.now = () => agoraReal() + avanço;
  let estado = 'visible';
  Object.defineProperty(Document.prototype, 'visibilityState', {
    configurable: true, get() { return estado; },
  });
  Object.defineProperty(Document.prototype, 'hidden', {
    configurable: true, get() { return estado !== 'visible'; },
  });
  /** @param {number} ms */
  // @ts-ignore -- gancho só deste teste
  window.__ausencia = (ms) => {
    estado = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    avanço += ms;
    estado = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  };
}

test('SINO: a retomada da suspensão recarrega /api/alertas', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:04:00-03:00', alertas: LEITURA,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#alerts-badge').innerText(), '2');
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: COM_CRITICO }); });
  await page.evaluate(simulaSuspensao);
  // @ts-ignore -- instalado por simulaSuspensao
  await page.evaluate(() => window.__ausencia(86_400_000));
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.textContent === '12');
  assert.ok(pedidos >= 1, 'a volta lê os alertas do dia');
});

test('SINO: abrir com leitura fresca não recarrega /api/alertas', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:04:00-03:00', alertas: LEITURA,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: COM_CRITICO }); });
  await abrirSino(page);
  await page.waitForTimeout(300);
  assert.equal(pedidos, 0, 'leitura de menos de 5 min serve');
  assert.match(await page.locator('#alerts-panel .al-time').innerText(), /hoje, 12:00/);
});

test('SINO: abrir com leitura vencida recarrega /api/alertas', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:06:00-03:00', alertas: LEITURA,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  let pedidos = 0;
  await page.route('**/api/alertas', route => { pedidos++; return route.fulfill({ json: COM_CRITICO }); });
  await abrirSino(page);
  await page.waitForFunction(() => document.getElementById('alerts-badge')?.textContent === '12');
  assert.ok(pedidos >= 1, 'mais de 5 min refaz a leitura');
});

test('SINO: leitura de outro dia mostra a data em vez de "hoje"', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-13T09:00:00-03:00', alertas: LEITURA,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  await abrirSino(page);
  const rotulo = await page.locator('#alerts-panel .al-time').innerText();
  assert.match(rotulo, /12\/07, 12:00/);
  assert.doesNotMatch(rotulo, /hoje/i);
});

test('SINO: o alerta de sem categoria abre o mês atual e mostra a revisão', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00',
    alertas: alertasPayload({ month: '2026-07', uncategorized: { count: 3, total: 4500 } }),
  });
  await page.route('**/api/transacoes?*', route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    return route.fulfill({ json: {
      ok: true, transactions: [],
      reviewCounts: month === '2026-07' ? { category: 3, payee: 0 } : null,
    } });
  });
  // Outro mês no seletor: é o que a página de Transações abriria sem o deep link.
  await page.locator('#dash-btn-prev').click();
  await page.waitForFunction(() => /junho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await abrirSino(page);
  const alerta = page.locator('#alerts-panel a.al-row[href^="/transacoes"]');
  assert.equal(await alerta.getAttribute('href'), '/transacoes?mes=2026-07');
  await alerta.click();
  await page.waitForURL(/\/transacoes\?mes=2026-07$/);
  await page.waitForFunction(() => /julho/i.test(document.querySelector('#trx-nav-mount .month-label')?.textContent || ''));
  const review = page.locator('#trx-uncat button.trx-review-hdr');
  await review.waitFor({ state: 'visible' });
  if (await review.getAttribute('aria-expanded') !== 'true') await review.click();
  await page.locator('#trx-uncat .uncat-row').first().waitFor();
  assert.equal(await page.locator('#trx-uncat .uncat-row').count(), 3);
});

test('SINO: revalidar a leitura vencida com o mesmo conteúdo mantém as linhas no DOM', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:06:00-03:00', alertas: LEITURA,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  await abrirSino(page);
  await page.locator('#alerts-panel .al-row').first().waitFor({ state: 'visible' });
  await page.evaluate(() => { /** @type {any} */ (document.querySelector('#alerts-panel .al-row')).dataset.marca = '1'; });
  // A revalidação roda depois que `load()` resolve; o gancho marca a resposta
  // só depois que o app consumiu o corpo e os callbacks dele rodaram.
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    /** @type {any} */ (window).__alertasRespostaProcessada = false;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (!String(args[0]).startsWith('/api/alertas')) return response;
      const json = response.json.bind(response);
      response.json = () => json().then(data => {
        setTimeout(() => { /** @type {any} */ (window).__alertasRespostaProcessada = true; }, 0);
        return data;
      });
      return response;
    };
  });
  let pedidos = 0;
  /** @type {() => void} */
  let avisaPedido = () => {};
  const pedidoSaiu = new Promise(resolve => { avisaPedido = () => resolve(undefined); });
  await page.route('**/api/alertas', route => { pedidos++; avisaPedido(); return route.fulfill({ json: LEITURA }); });
  await page.evaluate(() => /** @type {any} */ (globalThis).Alertas.load());
  await pedidoSaiu;
  assert.ok(pedidos >= 1, 'a revalidação foi ao servidor');
  await page.waitForFunction(() => /** @type {any} */ (window).__alertasRespostaProcessada === true);
  assert.equal(await page.locator('#alerts-panel .al-row[data-marca="1"]').count(), 1, 'mesma linha, sem re-render');
});

const ATRASADOS = [{ amount: -120000 }, { amount: -30500 }, { amount: -9990 }];
const chamadasDoIcone = page => page.evaluate(() => /** @type {any} */ (window).__badge);

test('SINO: atrasados são uma linha crítica com total em R$ na cor de despesa, e o ícone mostra os críticos', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    badgeStub: true, alertas: alertasPayload({ overdue: ATRASADOS }),
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  assert.deepEqual(await chamadasDoIcone(page), [1], 'um crítico (a linha agregada), não três atrasados');
  await abrirSino(page);
  const linha = page.locator('#alerts-panel a.al-row--bad');
  assert.equal(await linha.count(), 1);
  assert.match(await linha.locator('.al-main').innerText(), /^3 agendamentos atrasados$/);
  const valor = linha.locator('.al-amt');
  assert.match((await valor.innerText()).replace(/\s/g, ' '), /^−R\$ 1\.604,90$/);
  assert.match(await valor.getAttribute('class'), /val-out/);
  assert.match(await linha.getAttribute('href'), /^\/\?mes=\d{4}-\d{2}#dash-upcoming$/);
});

test('SINO: sem atraso a linha some e, só com avisos, o ícone é limpo', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    badgeStub: true, alertas: alertasPayload({ overdue: [], uncategorized: { count: 3, total: 4500 } }),
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  assert.deepEqual(await chamadasDoIcone(page), ['clear'], 'avisos não contam: clearAppBadge, nunca setAppBadge(0)');
  await abrirSino(page);
  assert.equal(await page.locator('#alerts-panel a[href*="dash-upcoming"]').count(), 0);
});

test('SINO: com outro mês aberto no Dashboard o atraso continua no sino e o ícone não muda', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', badgeStub: true, alertas: alertasPayload({ overdue: ATRASADOS }),
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  const antes = await chamadasDoIcone(page);
  await page.locator('#dash-btn-prev').click();
  await page.waitForFunction(() => /junho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await abrirSino(page);
  assert.equal(await page.locator('#alerts-panel a[href*="dash-upcoming"]').count(), 1);
  assert.deepEqual(await chamadasDoIcone(page), antes);
});

test('SINO: o link de atrasados reabre o mês corrente no Dashboard', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: alertasPayload({ overdue: ATRASADOS }),
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  await page.locator('#dash-btn-prev').click();
  await page.waitForFunction(() => /junho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await abrirSino(page);
  await page.locator('#alerts-panel a[href*="dash-upcoming"]').click();
  await page.waitForFunction(() => /julho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
});

// ─── HISTÓRICO ───────────────────────────────────────────────────────────────

/** @param {number} n @param {Partial<any>} [extra] */
const historico = (n, extra = {}) => ({
  ok: true,
  unread: extra.unread ?? 0,
  total: extra.total ?? n,
  nextCursor: extra.nextCursor ?? null,
  items: Array.from({ length: n }, (_, i) => ({
    id: String((extra.idStart ?? 0) + i + 1).padStart(20, '0'),
    key: 'evt:' + i,
    kind: i % 2 ? 'report' : 'alert',
    tone: i % 2 ? 'ok' : 'bad',
    title: i % 2 ? 'Resumo diário' : 'Conta atrasada',
    detail: '',
    href: i % 2 ? '/relatorios' : '/contas',
    channels: i % 2 ? ['email'] : ['bell', 'push'],
    createdAt: '2026-07-12T' + String(11 - i).padStart(2, '0') + ':00:00.000Z',
    updatedAt: '2026-07-12T12:00:00.000Z',
    lastSeenAt: '2026-07-12T12:00:00.000Z',
    resolvedAt: i === 2 ? '2026-07-12T12:00:00.000Z' : null,
    readAt: extra.readAt === 'all' || i >= (extra.unread ?? 0) ? '2026-07-12T12:00:00.000Z' : null,
    ...extra.item,
  })),
});

test('SINO histórico vazio: seção própria recolhida, sem linha e sem "marcar todas"', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', touch: true, alertas: alertasPayload({}),
  });
  await abrirSino(page);
  await page.locator('#alerts-panel .al-hist').waitFor();
  const toggle = page.locator('#alerts-panel [data-notif-hist]');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#alerts-panel .al-hist-body').isVisible(), false);
  await toggle.click();
  assert.equal(await page.locator('#alerts-panel .al-hist-body').isVisible(), true);
  assert.equal(await page.locator('#alerts-panel .al-hist-empty').innerText(), 'Nenhuma notificação no histórico');
  assert.equal(await page.locator('#alerts-panel .al-hist-row').count(), 0);
  assert.equal(await page.locator('#alerts-panel [data-notif-read-all]').isDisabled(), true);
  assert.equal(await page.locator('#alerts-panel .al-empty').innerText(), 'Nada pendente');
});

test('SINO histórico sem não lidas: recolhido por padrão e expande no clique e no teclado', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: alertasPayload({}),
    history: historico(3, { unread: 0 }),
  });
  await abrirSino(page);
  const toggle = page.locator('#alerts-panel [data-notif-hist]');
  await page.locator('#alerts-panel .al-hist-row').first().waitFor({ state: 'attached' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#alerts-panel .al-hist-body').isVisible(), false);
  assert.equal(await page.locator('#alerts-panel .al-hist-row').first().isVisible(), false);

  // Mouse: o cabeçalho inteiro é o botão de expandir.
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('#alerts-panel .al-hist-row').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#alerts-panel .al-hist-row').count(), 3);

  // Revalidar com o painel aberto mantém a escolha manual.
  await page.evaluate(() => /** @type {any} */ (globalThis).Alertas.loadHistory());
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#alerts-panel .al-hist-row').count(), 3);

  // Teclado: Space recolhe e Enter expande, sem perder o foco.
  await toggle.focus();
  await page.keyboard.press('Space');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#alerts-panel .al-hist-row').first().isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-notif-hist')), true, 'o foco fica no botão');
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('#alerts-panel .al-hist-row').first().waitFor({ state: 'visible' });
});

test('SINO histórico com não lidas: expandido por padrão; recolher manual fica na revalidação e reabrir reavalia', async t => {
  let leituras = 0;
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: alertasPayload({}),
    history: () => { leituras++; return historico(3, { unread: 2 }); },
  });
  await abrirSino(page);
  const toggle = page.locator('#alerts-panel [data-notif-hist]');
  await page.locator('#alerts-panel .al-hist-row').first().waitFor({ state: 'visible' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');

  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  const antes = leituras;
  await page.evaluate(() => /** @type {any} */ (globalThis).Alertas.loadHistory());
  assert.ok(leituras > antes, 'a revalidação foi ao servidor');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'o recolhimento manual sobrevive à revalidação');
  assert.equal(await page.locator('#alerts-panel .al-hist-row').first().isVisible(), false);

  // Fechar e abrir de novo é outra abertura: a contagem global decide de novo.
  await page.keyboard.press('Escape');
  await abrirSino(page);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('#alerts-panel .al-hist-row').first().waitFor({ state: 'visible' });
});

test('SINO histórico: lê sem resolver o alerta ativo e mantém o contador de críticos', async t => {
  /** @type {any[]} */ const leituras = [];
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: COM_CRITICO,
    history: historico(3, { unread: 2 }), historyReads: leituras,
  });
  await page.locator('#alerts-badge').waitFor({ state: 'visible' });
  const criticosAntes = await page.locator('#alerts-panel .al-sev--bad').count();
  await abrirSino(page);
  await page.locator('#alerts-panel .al-hist-row').first().waitFor();
  assert.equal(await page.locator('#alerts-panel .al-hist-row').count(), 3);
  assert.equal(await page.locator('#alerts-panel .al-hist-unread').innerText(), '2 não lidas');
  assert.equal(await page.locator('#alerts-panel .al-hist-row.is-read').count(), 1);
  assert.match(await page.locator('#alerts-panel .al-hist-row.is-resolved').innerText(), /Resolvido/);

  await page.locator('#alerts-panel [data-notif-read]').first().click();
  await page.waitForFunction(() => document.querySelector('#alerts-panel .al-hist-unread')?.textContent === '1 não lida');
  assert.deepEqual(leituras, [{ ids: ['00000000000000000001'] }]);
  assert.equal(await page.locator('#alerts-badge').innerText(), '12', 'ler o histórico não mexe nos alertas ativos');
  assert.equal(await page.locator('#alerts-panel .al-sev--bad').count(), criticosAntes);
});

test('SINO histórico: carregar mais pagina e some quando acaba', async t => {
  const primeira = historico(6, { unread: 0, total: 8, nextCursor: '00000000000000000006' });
  const segunda = historico(2, { unread: 0, total: 8, nextCursor: null, idStart: 6 });
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: alertasPayload({}),
    history: request => request.url().includes('cursor=') ? segunda : primeira,
  });
  await abrirSino(page);
  await page.locator('#alerts-panel [data-notif-hist]').click();
  await page.locator('#alerts-panel .al-hist-row').first().waitFor();
  assert.equal(await page.locator('#alerts-panel .al-hist-row').count(), 6);
  const mais = page.locator('#alerts-panel [data-notif-more]');
  await mais.click();
  await page.waitForFunction(() => document.querySelectorAll('#alerts-panel .al-hist-row').length === 8);
  assert.equal(await page.locator('#alerts-panel [data-notif-more]').count(), 0, 'sem cursor, sem botão');
});

test('SINO histórico: marcar todas como lidas zera o selo e mantém as linhas', async t => {
  /** @type {any[]} */ const leituras = [];
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: alertasPayload({}),
    history: historico(4, { unread: 3 }), historyReads: leituras,
  });
  await abrirSino(page);
  assert.equal(await page.locator('#alerts-panel .al-hist-unread').innerText(), '3 não lidas');
  await page.locator('#alerts-panel [data-notif-read-all]').click();
  await page.waitForFunction(() => !document.querySelector('#alerts-panel .al-hist-unread'));
  assert.deepEqual(leituras, [{ all: true }]);
  assert.equal(await page.locator('#alerts-panel .al-hist-row').count(), 4);
  assert.equal(await page.locator('#alerts-panel .al-hist-row.is-read').count(), 4);
  assert.equal(await page.locator('#alerts-panel [data-notif-read]').count(), 0);
});

test('SINO histórico: marcar todas recolhe a seção e mantém a central aberta para reabrir', async t => {
  /** @type {any[]} */ const leituras = [];
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: alertasPayload({}),
    history: historico(4, { unread: 3 }), historyReads: leituras,
  });
  await abrirSino(page);
  const toggle = page.locator('#alerts-panel [data-notif-hist]');
  await page.locator('#alerts-panel .al-hist-row').first().waitFor({ state: 'visible' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'com não lidas, abre expandido');

  await page.locator('#alerts-panel [data-notif-read-all]').click();
  // O otimismo local some antes da resposta: espera o render de sucesso recolher.
  await page.waitForFunction(() => {
    const hist = document.querySelector('#alerts-panel [data-notif-hist]');
    return !document.querySelector('#alerts-panel .al-hist-unread')
      && hist?.getAttribute('aria-expanded') === 'false';
  });
  assert.deepEqual(leituras, [{ all: true }]);
  assert.equal(await page.locator('#alerts-panel .al-hist-body').isVisible(), false);
  assert.equal(await page.locator('#btn-alerts').getAttribute('aria-expanded'), 'true', 'a central continua aberta');
  assert.equal(await page.locator('#alerts-panel').isVisible(), true);

  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('#alerts-panel .al-hist-row').first().waitFor({ state: 'visible' });
});

test('SINO histórico: teclado alcança o botão de leitura e conserva o foco no painel', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', alertas: alertasPayload({}),
    history: historico(2, { unread: 1 }),
  });
  await abrirSino(page);
  const botao = page.locator('#alerts-panel [data-notif-read]').first();
  await botao.focus();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-notif-read')), '00000000000000000001');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('#alerts-panel [data-notif-read]').length === 0);
  assert.equal(await page.evaluate(() => document.getElementById('alerts-panel')?.contains(document.activeElement)), true,
    'o foco não cai no body quando o botão some');
});

test('SINO histórico: feedback local continua imediato e a mesma mensagem não duplica', async t => {
  /** @type {any[]} */ const eventos = [];
  const page = await _loadDashboard(t, { width: 390, height: 844 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', touch: true, alertas: alertasPayload({}), localEvents: eventos,
  });
  let recargas = 0;
  await page.route('**/api/alertas', route => { recargas++; return route.fulfill({ json: COM_CRITICO }); });
  await page.evaluate(() => {
    /** @type {any} */ (globalThis).showToast('Configuração salva.', 'ok');
    /** @type {any} */ (globalThis).showToast('Configuração salva.', 'ok');
    /** @type {any} */ (globalThis).showToast('Erro ao salvar a importação.', 'error');
  });
  assert.equal(await page.locator('#toast').isVisible(), true, 'o feedback não espera o histórico');
  await page.waitForTimeout(900);
  assert.deepEqual(eventos.map(e => e.text), ['Configuração salva.', 'Erro ao salvar a importação.']);
  assert.equal(eventos[0].tone, 'ok');
  assert.equal(eventos[1].tone, 'error');
  assert.equal(recargas, 0, 'registrar aviso local não recarrega o sino');
});

test('SINO histórico cheio a 360 px em WebKit: sem overflow horizontal e alvos de toque suficientes', async t => {
  const page = await _loadDashboard(t, { width: 360, height: 780 }, undefined, {
    now: '2026-07-12T12:00:00-03:00', touch: true, engine: webkit, alertas: COM_CRITICO,
    history: historico(8, { unread: 6, total: 8 }),
  });
  await abrirSino(page);
  await page.locator('#alerts-panel .al-hist-row').first().waitFor();
  const m = await page.evaluate(() => {
    const painel = /** @type {HTMLElement} */ (document.getElementById('alerts-panel'));
    const corpo = /** @type {HTMLElement} */ (painel.querySelector('.al-body'));
    const linhas = [...painel.querySelectorAll('.al-hist-row')].map(el => el.getBoundingClientRect());
    const botoes = [...painel.querySelectorAll('.al-hist-read, .al-hist-all, .al-hist-more')].map(el => el.getBoundingClientRect());
    return {
      painelScroll: painel.scrollWidth > painel.clientWidth,
      corpoScroll: corpo.scrollWidth > corpo.clientWidth,
      fora: linhas.filter(r => r.left < 0 || r.right > 360 + 0.5).length,
      botoes: botoes.map(b => ({ w: b.width, h: b.height })),
      alturaLinha: linhas[0]?.height ?? 0,
      painelAltura: painel.getBoundingClientRect().height,
      janela: innerHeight,
    };
  });
  assert.equal(m.painelScroll, false);
  assert.equal(m.corpoScroll, false);
  assert.equal(m.fora, 0);
  assert.ok(m.alturaLinha >= 44);
  assert.ok(m.painelAltura <= m.janela, 'o painel cabe na janela e rola por dentro');
  for (const botao of m.botoes) assert.ok(botao.h >= 28 && botao.w >= 28, JSON.stringify(botao));
});

for (const [width, touch] of /** @type {const} */ ([[1440, false], [390, true]])) {
  test(`SINO (${width}px): o tooltip devolve o texto cortado e não repete o inteiro`, async t => {
    const page = await _loadDashboard(t, { width, height: 900 }, undefined,
      { alertas: COM_CRITICO, touch });
    await abrirSino(page);
    const row = page.locator('#alerts-panel .al-row').first();
    const base = await row.getAttribute('data-tooltip');
    const longo = 'Nome de aviso bem comprido '.repeat(8).trim();
    const passar = () => row.dispatchEvent('pointerover');

    await passar();
    assert.equal(await row.getAttribute('data-tooltip'), base);

    await row.locator('.al-main').evaluate((el, text) => { el.textContent = text; }, longo);
    await passar();
    await passar();
    assert.equal(await row.getAttribute('data-tooltip'), `${longo}\n${base}`);

    await row.locator('.al-main').evaluate(el => { el.textContent = 'Curto'; });
    await passar();
    assert.equal(await row.getAttribute('data-tooltip'), base);
  });
}
