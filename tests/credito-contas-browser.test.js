'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const {
  addAppCss, ROOT, chromiumLaunchOptions, installLocale, installSharedFormatters, installDomStubs,
  loadWebScripts, assertNoOverflow, semNbsp,
} = require('./_web-harness.js');

function basePayload() {
  return {
    ok: true, month: '2026-05', isCurrentMonth: true,
    accounts: {
      onBudget: [], offBudget: [],
    },
    scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    overdraftAsOf: 'current',
    netWorthHistory: {},
    favorites: [],
    debts: { cards: [], unlinked: [] },
    investments: [],
    indicadores: { updatedAt: null, series: {} },
    creditShortTerm: null,
  };
}

const emptyProfile = {
  kind: 'bank', currency: 'BRL', sourceState: 'unavailable', sourceUpdatedAt: null,
  overdraft: null, creditCard: null,
};

function overdraftAccount() {
  return {
    id: 'conta', name: 'Conta Corrente', accountType: 'checking', balance: 50000,
    transactions: [], transactionCount: 0,
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: '2026-05-30T10:00:00Z',
      creditCard: null,
      overdraft: {
        contracted: 150000, used: 0, available: 150000, unarranged: 0, pct: 0, tier: 'critico',
        usageLast30d: { daysNegative: 18, maxPct: 0.5 }, usageEstimated: false, origin: 'pluggy-current',
      },
    },
    creditMonth: {
      encargos: { valor: 120.5, formula: 'juros + IOF debitados no mês', escopo: 'lançamentos da conta no mês', motivo: null },
      taxaImplicita: { valor: 0.08, motivo: null },
    },
  };
}

function cardAccount({ totalLimit = 100000, usedLimit = 75000, availableLimit = 25000, peakPct = null, tier = 'critico', symbolic = false } = {}) {
  return {
    id: 'cartao', name: 'Cartão Visa', accountType: 'creditCard', balance: -75000,
    transactions: [], transactionCount: 0,
    financialProfile: {
      kind: 'credit-card', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: '2026-05-30T10:00:00Z',
      overdraft: null,
      creditCard: {
        totalLimit, usedLimit, availableLimit, flexible: false, customizedLimit: null, lines: [],
        pct: totalLimit ? usedLimit / totalLimit : null, tier, symbolic,
        usageLast30d: { daysNegative: null, maxPct: peakPct ?? (totalLimit ? usedLimit / totalLimit : null) },
        origin: totalLimit ? 'pluggy-current' : 'unknown',
      },
    },
    creditMonth: {
      parcelasFuturas: null,
      faturaSobreReceita: { valor: 0.3, formula: 'fatura fechada ÷ receita-base do mês (income.effective)', escopo: 'faturas com fechamento no mês', motivo: null },
    },
  };
}

function overdraftInUseAccount() {
  return {
    id: 'conta-uso', name: 'Conta em uso', accountType: 'checking', balance: 50000,
    transactions: [], transactionCount: 0,
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: '2026-05-30T10:00:00Z',
      creditCard: null,
      overdraft: {
        contracted: 100000, used: 40000, available: 60000, unarranged: 0, pct: 0.4, tier: 'critico',
        usageLast30d: { daysNegative: 22, maxPct: 0.4 }, usageEstimated: false, origin: 'pluggy-current',
      },
    },
  };
}

function futureInstallments(valor, razao, motivo = null) {
  return {
    valorParcelas: { valor, motivo },
    razao: { valor: razao, motivo, formula: 'parcelas futuras ÷ receita-base (income.effective)',
      escopo: 'faturas posteriores à fatura aberta; BRL' },
  };
}

function scenarioPayload(name) {
  const payload = basePayload();
  if (name === 'cheio') {
    payload.accounts.onBudget = [overdraftAccount(), cardAccount()];
    payload.accounts.onBudget[1].creditMonth.parcelasFuturas = futureInstallments(250, 0.125);
  } else if (name === 'ciclo-desconhecido') {
    const card = cardAccount();
    card.creditMonth.parcelasFuturas = futureInstallments(null, null, 'ciclo do cartão desconhecido');
    payload.accounts.onBudget = [card];
  } else if (name === 'credito-uso') {
    payload.accounts.onBudget = [
      cardAccount({ usedLimit: 77800, availableLimit: 22200, peakPct: 0.892 }),
      overdraftInUseAccount(),
      overdraftAccount(),
    ];
  } else if (name === 'vazio') {
    payload.accounts.onBudget = [{
      id: 'conta', name: 'Conta Corrente', accountType: 'checking', balance: 50000,
      transactions: [], transactionCount: 0, financialProfile: emptyProfile,
      creditMonth: null,
    }];
  } else if (name === 'cartao-sem-limite') {
    payload.accounts.onBudget = [cardAccount({ totalLimit: null, usedLimit: null, availableLimit: null, tier: 'unknown' })];
  } else if (name === 'cartao-simbolico') {
    payload.accounts.onBudget = [cardAccount({ totalLimit: 20000, usedLimit: 15000, availableLimit: 5000, tier: 'simbolico', symbolic: true })];
  }
  return payload;
}

async function renderContas(page, payload) {
  await page.route('**/static/fonts/*.woff2', route => route.fulfill({
    path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)),
    contentType: 'font/woff2',
  }));
  await page.setContent(`<base href="http://actual.test/">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <style>
      .cat-body, .txn-list { display: none; }
      .cat-group.open > .cat-body, .acct-row.open + .txn-list { display: block; }
    </style>
    <div id="cnt-loading"></div>
    <div id="cnt-error" hidden></div>
    <div id="cnt-content" hidden>
      <div id="cnt-nav-mount"></div>
      <header id="cnt-head" class="phead">
        <div class="phead-top"><div id="cnt-nav-mount-inner" class="phead-month"></div><div class="phead-r"></div></div>
        <div class="phead-ctx" hidden></div>
      </header>
      <div id="cnt-attention"></div>
      <div id="cnt-accounts"></div>
      <div id="cnt-fgts"></div>
      <div id="cnt-debts"></div>
      <div id="cnt-investments"></div>
    </div>`);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page);
  await installDomStubs(page);
  await page.evaluate(data => {
    const w = /** @type {any} */ (window);
    w.__contasPayload = data;
    w.todayMonth = () => data.month;
    w.getViewMonth = () => data.month;
    w.cachedFetch = async () => ({ data: w.__contasPayload });
    w.mountMonthNav = () => ({ render() {}, destroy() {} });
  }, payload);
  await loadWebScripts(page, ['contas-model.js', 'contas.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.contas.init(document.body));
  // Abre a visão Todas e as dobras para o painel de condições ficar visível na captura.
  if (await page.locator('.viewtab[data-view="all"]').count()) await page.locator('.viewtab[data-view="all"]').click();
  await page.locator('.cat-hdr').first().click();
  for (const toggle of await page.locator('.acct-toggle').all()) {
    await toggle.click();
  }
  await page.waitForTimeout(50);
}

const VIEWPORTS = /** @type {Array<[string, {width: number, height: number}]>} */ ([['390', { ...IPHONE_VIEWPORT }], ['1440', { width: 1440, height: 900 }]]);
const SCENARIOS = ['cheio', 'ciclo-desconhecido', 'credito-uso', 'vazio', 'cartao-sem-limite', 'cartao-simbolico'];

for (const [label, viewport] of VIEWPORTS) {
  test(`contas: crédito de curto prazo — capturas e tooltips (${label}px)`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const shots = process.env.CAPTURAS_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'credito-contas-'));
    fs.mkdirSync(shots, { recursive: true });
    for (const scenario of SCENARIOS) {
      const page = await browser.newPage({ viewport });
      await renderContas(page, scenarioPayload(scenario));
      if (scenario === 'cheio') {
        const rows = await page.locator('.acct-credit-row').allTextContents();
        const text = rows.map(semNbsp).join(' | ');
        assert.match(text, /Encargos do mês\s*R\$ 120,50/);
        assert.match(text, /Fatura ÷ receita\s*30%/);
        assert.match(text, /Parcelas futuras\s*R\$ 250,00/);
        // Todo percentual novo tem tooltip com fórmula e base.
        for (const span of await page.locator('.acct-credit-row span').all()) {
          const tip = await span.getAttribute('data-tooltip');
          assert.match(tip || '', /Fórmula:/);
          assert.match(tip || '', /Base:/);
        }
        const badges = (await page.locator('.acct-flag').allTextContents()).map(semNbsp);
        assert.ok(badges.some(b => /Negativo 18 dos últimos 30 dias · hoje sem uso/.test(b)), badges.join(' | '));
        assert.ok(badges.some(b => /75% do limite do cartão/.test(b)), badges.join(' | '));
        assert.equal(await page.locator('.acct-credit-row strong.prv').count(), 3, 'valores das linhas novas são mascarados');
      }
      if (scenario === 'ciclo-desconhecido') {
        const row = page.locator('.acct-credit-row').filter({ hasText: 'Parcelas futuras' });
        assert.match(await row.innerText(), /Não informado/);
        assert.match(await row.locator('span').getAttribute('data-tooltip'), /ciclo do cartão desconhecido/i);
      }
      if (scenario === 'credito-uso') {
        const badges = (await page.locator('.acct-flag').allTextContents()).map(semNbsp);
        assert.ok(badges.some(b => /78% do limite · chegou a 89% em 30 dias/.test(b)), badges.join(' | '));
        assert.ok(badges.some(b => /40% usado · negativo 22 dos últimos 30 dias/.test(b)), badges.join(' | '));
        assert.ok(badges.some(b => /Negativo 18 dos últimos 30 dias · hoje sem uso/.test(b)), badges.join(' | '));
        for (const badge of await page.locator('.acct-flag').all()) {
          const lines = await badge.evaluate(el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getClientRects().length;
          });
          assert.equal(lines, 1, 'selo em uma única linha: ' + await badge.innerText());
          const box = await badge.boundingBox();
          const row = await badge.locator('xpath=ancestor::*[contains(@class,"acct-row")]').boundingBox();
          assert.ok(box && row && box.x >= row.x && box.x + box.width <= row.x + row.width,
            'selo inteiro dentro da linha: ' + await badge.innerText());
          assert.equal(await badge.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true,
            'número não cortado no selo: ' + await badge.innerText());
        }
      }
      if (scenario === 'cartao-sem-limite') {
        const badges = (await page.locator('.acct-flag').allTextContents()).map(semNbsp);
        assert.ok(badges.some(b => /limite não informado/.test(b)), badges.join(' | '));
        assert.equal(await page.locator('.acct-status .meter').count(), 0, 'sem limite não há percentual nem medidor');
      }
      if (scenario === 'cartao-simbolico') {
        const badges = (await page.locator('.acct-flag').allTextContents()).map(semNbsp);
        assert.ok(badges.some(b => /limite simbólico/.test(b)), badges.join(' | '));
      }
      await assertNoOverflow(page, { label: `${scenario} ${label}px` });
      await page.screenshot({ path: path.join(shots, `${scenario}-${label}.png`), fullPage: true });
      await page.close();
    }
  });
}

test('contas: selo de crédito sem corte em telefone de 360px (WebKit)', async t => {
  let browser;
  try { browser = await launchShared(webkit, { headless: true }); }
  catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
  await renderContas(page, scenarioPayload('credito-uso'));
  const casos = /** @type {Array<[string, RegExp]>} */ ([
    ['cartao', /78% do limite · chegou a 89% em 30 dias/],
    ['conta-uso', /40% usado · negativo 22 dos últimos 30 dias/],
    ['conta', /Negativo 18 dos últimos 30 dias · hoje sem uso/],
  ]);
  for (const [id, esperado] of casos) {
    const row = page.locator(`.acct-row[data-account-id="${id}"]`);
    const badge = row.locator('.acct-flag');
    await badge.waitFor();
    const texto = semNbsp(await badge.innerText());
    assert.match(texto, esperado, `selo de ${id}`);
    const medida = await row.evaluate(el => {
      const selo = /** @type {HTMLElement} */ (el.querySelector('.acct-flag'));
      const status = /** @type {HTMLElement} */ (el.querySelector('.acct-status'));
      const cartao = /** @type {HTMLElement} */ (el.closest('.acct-card'));
      const caixaSelo = selo.getBoundingClientRect();
      const caixaCartao = cartao.getBoundingClientRect();
      return {
        selo: { scroll: selo.scrollWidth, client: selo.clientWidth },
        status: { scroll: status.scrollWidth, client: status.clientWidth },
        cartao: { scroll: cartao.scrollWidth, client: cartao.clientWidth },
        dentro: caixaSelo.left >= caixaCartao.left - 0.5
          && caixaSelo.right <= caixaCartao.right + 0.5
          && caixaSelo.top >= caixaCartao.top - 0.5
          && caixaSelo.bottom <= caixaCartao.bottom + 0.5,
      };
    });
    assert.ok(medida.selo.scroll <= medida.selo.client, `selo cortado em ${id}: ${JSON.stringify(medida.selo)}`);
    assert.ok(medida.status.scroll <= medida.status.client, `faixa de estado transbordou em ${id}: ${JSON.stringify(medida.status)}`);
    assert.ok(medida.cartao.scroll <= medida.cartao.client, `cartão cortado em ${id}: ${JSON.stringify(medida.cartao)}`);
    assert.equal(medida.dentro, true, `selo de ${id} fora do cartão`);
  }
  await assertNoOverflow(page, { label: 'credito-uso 360px' });
});

test('contas: realce de linha só sob ponteiro e preenche a linha no desktop', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const mobileContext = await browser.newContext({ viewport: { ...IPHONE_VIEWPORT }, isMobile: true, hasTouch: true });
  t.after(() => mobileContext.close());
  const mobile = await mobileContext.newPage();
  await renderContas(mobile, scenarioPayload('credito-uso'));
  const rowSelector = '.acct-row[data-account-id="conta-uso"]';
  await mobile.locator(rowSelector).tap();
  await mobile.waitForTimeout(150);
  const mobileBg = await mobile.locator(rowSelector).evaluate(el => getComputedStyle(el).backgroundColor);
  assert.equal(mobileBg, 'rgba(0, 0, 0, 0)', 'o toque no telefone não pode prender o realce de hover');

  const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
  t.after(() => desktopContext.close());
  const desktop = await desktopContext.newPage();
  await renderContas(desktop, scenarioPayload('credito-uso'));
  const desktopCtx = await desktop.evaluate(() => ({
    hover: matchMedia('(hover: hover)').matches,
    coarse: matchMedia('(pointer: coarse)').matches,
    touchPoints: navigator.maxTouchPoints,
  }));
  assert.deepEqual(desktopCtx, { hover: true, coarse: false, touchPoints: 0 }, 'contexto desktop sem toque');
  const row = desktop.locator(rowSelector);
  const box = await row.boundingBox();
  assert.ok(box, 'linha visível para receber o ponteiro');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await desktop.mouse.move(cx, cy);
  assert.equal(await row.evaluate((el, [x, y]) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit));
  }, [cx, cy]), true, 'ponteiro sobre o centro da linha');
  await desktop.waitForFunction(({ selector, x, y }) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit))) return false;
    return getComputedStyle(el).backgroundColor === 'rgba(255, 255, 255, 0.05)';
  }, { selector: rowSelector, x: cx, y: cy }, { timeout: 3000 });
  const hover = await row.evaluate(el => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, clip: cs.backgroundClip };
  });
  assert.equal(hover.bg, 'rgba(255, 255, 255, 0.05)');
  assert.equal(hover.clip, 'border-box', 'o realce preenche a área da linha dentro do cartão');
});
