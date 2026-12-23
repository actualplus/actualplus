'use strict';
// Payloads e abertura da página comuns aos testes de Transações no navegador
// (tests/transacoes-*browser.test.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, ROOT, chromiumLaunchOptions, installSharedFormatters, installDomStubs, loadWebScripts } = require('./_web-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

function mixedPayload() {
  return {
    transactions: [
      { id: 'income', date: '2026-07-29', amount: 100000, description: 'Salário', notes: '', payeeName: 'Empresa', importedDescription: '', categoryName: 'Receita', accountName: 'Conta Corrente A', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'receita' },
      { id: 'expense', date: '2026-07-29', amount: -25000, description: 'Compra', notes: 'café da manhã', payeeName: 'São Jorge', importedDescription: 'PADARIA 123', categoryName: 'Alimentação', accountName: 'Conta B', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa' },
      { id: 'transfer-out', date: '2026-07-28', amount: -50000, description: 'Transferência de saída', notes: '', payeeName: '', importedDescription: '', categoryName: null, accountName: 'Conta B', currency: 'BRL', offBudget: false, transferAccount: 'Conta destino', flowKind: 'interna' },
      { id: 'off', date: '2026-07-27', amount: -70000, description: 'Custódia', notes: '', payeeName: 'Corretora', importedDescription: '', categoryName: 'Investimentos', accountName: 'Corretora', currency: 'BRL', offBudget: true, transferAccount: null, flowKind: 'fora' },
      { id: 'usd', date: '2026-07-26', amount: -1999, description: 'Coffee', notes: '', payeeName: 'Coffee Shop', importedDescription: 'COFFEE SHOP', categoryName: 'Food', accountName: 'Conta em Dólar (USD)', currency: 'USD', offBudget: false, transferAccount: null, flowKind: 'fora' },
    ],
  };
}

function createDeferred() {
  /** @type {(value: any) => void} */
  let resolve = () => {};
  /** @type {(reason?: any) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function expectText(locator, pattern) {
  await locator.waitFor({ state: 'visible' });
  assert.match(await locator.innerText(), pattern);
}

function categoryReviewPayload(confidence = {}) {
  return {
    transactions: [
      { id: 'u1', accountName: 'Conta B', date: '2026-07-29', amount: -1000, currency: 'BRL', description: 'Padaria' },
      { id: 'u2', accountName: 'Conta B', date: '2026-07-29', amount: -2000, currency: 'BRL', description: 'Cinema' },
    ],
    categories: [
      { id: 'food', name: 'Alimentação', group: 'Essenciais' },
      { id: 'fun', name: 'Cinema', group: 'Lazer' },
    ],
    suggestions: {
      u1: { categoryName: 'Alimentação', confidence: confidence.high?.confidence || 'alta' },
      u2: { categoryName: 'Cinema', confidence: confidence.medium?.confidence || 'média' },
    },
  };
}

function payeeReviewPayload(items) {
  const suggestions = {};
  const transactions = items.map((item, index) => {
    suggestions[item.id] = {
      payeeName: item.payeeName,
      confidence: item.confidence,
    };
    return {
      id: item.id,
      accountName: 'Conta B',
      date: '2026-07-29',
      amount: item.amount ?? -(index + 1) * 1000,
      currency: 'BRL',
      description: `Compra ${index + 1}`,
      notes: `COMPRA ${index + 1}`,
    };
  });
  return { transactions, suggestions };
}

// D1 (revisão visual de 26/09/2026): as revisões nascem recolhidas numa faixa
// de uma linha. O teste abre a faixa como a pessoa abriria, antes de interagir.
async function openReviews(page, ...containers) {
  for (const container of containers) {
    const header = page.locator(`${container} button.trx-review-hdr`);
    await header.waitFor();
    if (await header.getAttribute('aria-expanded') !== 'true') await header.click();
  }
}

async function openTransactionsPage(payload, options = {}) {
  const browser = options.browserType
    ? await launchShared(options.browserType, { headless: true })
    : await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage({
    viewport: options.viewport || { width: 1440, height: 900 },
    ...options.contextOptions,
  });
  const posts = [];
  const meliPosts = [];
  const payloads = options.payloads || { '2026-07': payload };
  const categorySequence = options.categoryReviewSequence ||
    [options.reviewResponse || options.categoryReview || { transactions: [], categories: [], suggestions: {} }];
  const payeeSequence = options.payeeReviewSequence ||
    [options.payeeReview || { transactions: [], suggestions: {} }];
  const applyCategorySequence = options.applyCategorySequence ||
    [options.applyCategoryResult || { ok: true, applied: 1, skipped: 0 }];
  const applyPayeeSequence = options.applyPayeeSequence ||
    [options.applyPayeeResult || { ok: true, applied: 1, skipped: 0 }];
  const meliStatusSequence = options.meliStatusSequence ||
    [options.meliStatus || { connected: options.meliConnected === true }];
  const meliProposalsSequence = options.meliProposalsSequence ||
    [{ proposals: options.meliProposals || [] }];
  const meliApplySequence = options.meliApplySequence || [];
  const meliDismissSequence = options.meliDismissSequence || [];
  let categoryIndex = 0;
  let payeeIndex = 0;
  let applyCategoryIndex = 0;
  let applyPayeeIndex = 0;
  let importRuleStatusIndex = 0;
  let meliStatusIndex = 0;
  let meliProposalsIndex = 0;
  let meliApplyIndex = 0;
  let meliDismissIndex = 0;

  await page.route('http://actual.test/', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '' }));
  // O deep link do Resumo diário e do semanal chega como query na própria URL da
  // página, então o harness precisa abrir com ela — `?de=&ate=` é lido no boot.
  await page.route('http://actual.test/?*', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '' }));
  await page.route('http://actual.test/login', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<main>Login</main>' }));
  await page.goto('http://actual.test/' + (options.search || ''));

  async function fulfillApi(route, sequence, index, envelope) {
    let value = sequence[Math.min(index, sequence.length - 1)];
    try {
      if (value && typeof value.then === 'function') value = await value;
    } catch {
      await route.abort('failed');
      return;
    }
    if (value instanceof Error) {
      await route.abort('failed');
      return;
    }
    const configured = value && Object.hasOwn(value, 'status') && Object.hasOwn(value, 'body');
    const status = configured ? value.status : 200;
    const body = configured
      ? value.body
      : (envelope ? { ok: true, ...value } : value);
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  }

  await page.route('**/api/uncategorized-suggestions', route =>
    fulfillApi(route, categorySequence, categoryIndex++, true));
  await page.route('**/api/payee-suggestions', route =>
    fulfillApi(route, payeeSequence, payeeIndex++, true));
  await page.route('**/api/tags/cadastro', route => {
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, tags: (options.tagCatalog || []).map(tag => ({ registered: true, ...tag })) }),
    });
  });
  await page.route('**/api/import-rules/status', route =>
    fulfillApi(route, options.importRuleStatusSequence || [options.importRuleStatus || {
      proposalCounts: { new: 0, conflict: 0 },
      lastRun: null,
      lastSuccessfulRun: null,
    }], importRuleStatusIndex++, true));
  await page.route('**/api/apply-categorization', async route => {
    posts.push({ url: route.request().url(), body: route.request().postDataJSON() });
    await fulfillApi(route, applyCategorySequence, applyCategoryIndex++, false);
  });
  await page.route('**/api/apply-payee', async route => {
    posts.push({ url: route.request().url(), body: route.request().postDataJSON() });
    await fulfillApi(route, applyPayeeSequence, applyPayeeIndex++, false);
  });
  // Amazon: mesmas rotas de propostas; `amazonProposals` vazio e sem conexão por padrão.
  const AMAZON = '/api/integrations/amazon';
  const amazonCalls = { apply: 0 };
  await page.route(`**${AMAZON}/status`, route => fulfillApi(route, [{ connected: options.amazonConnected === true }], 0, true));
  await page.route(`**${AMAZON}/proposals`, route =>
    fulfillApi(route, options.amazonProposalsSequence || [{ proposals: options.amazonProposals || [] }],
      Math.min(amazonCalls.list = (amazonCalls.list ?? -1) + 1, (options.amazonProposalsSequence || [0]).length - 1), true));
  await page.route(`**${AMAZON}/proposals/apply{,-batch}`, async route => {
    const body = route.request().postDataJSON();
    meliPosts.push({ path: new URL(route.request().url()).pathname, body });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, applied: body.transactionIds || [], skipped: [], dryRun: false }) });
  });
  await page.route(`**${AMAZON}/proposals/dismiss`, async route => {
    meliPosts.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, dismissed: 1 }) });
  });
  const MELI = '/api/integrations/mercado-livre';
  await page.route(`**${MELI}/status`, route =>
    fulfillApi(route, meliStatusSequence, meliStatusIndex++, true));
  await page.route(`**${MELI}/proposals`, route =>
    fulfillApi(route, meliProposalsSequence, meliProposalsIndex++, true));
  await page.route(`**${MELI}/proposals/apply{,-batch}`, async route => {
    const body = route.request().postDataJSON();
    meliPosts.push({ path: new URL(route.request().url()).pathname, body });
    const entry = meliApplySequence[Math.min(meliApplyIndex++, Math.max(0, meliApplySequence.length - 1))];
    if (entry) return fulfillApi(route, [entry], 0, false);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, applied: body.transactionIds || [], skipped: [], dryRun: false,
    }) });
  });
  await page.route(`**${MELI}/proposals/dismiss`, async route => {
    const body = route.request().postDataJSON();
    meliPosts.push({ path: new URL(route.request().url()).pathname, body });
    const entry = meliDismissSequence[Math.min(meliDismissIndex++, Math.max(0, meliDismissSequence.length - 1))];
    if (entry) return fulfillApi(route, [entry], 0, false);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, dismissed: 1,
    }) });
  });

  const partial = localizeTemplate(
    fs.readFileSync(path.join(ROOT, 'web', 'partials', 'transacoes.html'), 'utf8'),
    createLocaleContext('pt-BR'));
  // Sem o meta viewport do app, o WebKit com `isMobile` desenha a página a 980px
  // e o teste de iPhone mediria um desktop estreito.
  await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1.0">'
    + `<base href="http://actual.test/">${partial}`);
  // Relógio fixo opcional: o total do mês em andamento corta em `todayISO()`,
  // então uma fixture com data no fim do mês passaria a valer 0 a partir do
  // dia seguinte. Só `Date` é congelado; timers e polling continuam reais.
  if (options.fixedNow) {
    await page.evaluate(fixed => {
      const RealDate = Date;
      const fixedMs = new RealDate(fixed).getTime();
      // Sem subclasse: o construtor de Date não é um rest tipado e o spread
      // das sobrecargas não passa no typecheck. `new` devolve um Date real.
      const FixedDate = function (...args) {
        if (new.target) return Reflect.construct(RealDate, args.length ? args : [fixedMs]);
        return new RealDate(fixedMs).toString();
      };
      FixedDate.now = () => fixedMs;
      FixedDate.parse = RealDate.parse;
      FixedDate.UTC = RealDate.UTC;
      FixedDate.prototype = RealDate.prototype;
      /** @type {any} */ (window).Date = FixedDate;
    }, options.fixedNow);
  }
  await addAppCss(page);
  await installSharedFormatters(page);
  await installDomStubs(page);
  await page.evaluate(({
    monthlyPayloads,
    currentMonth,
    confirmResults,
    deferConfirm,
    deferTransactionUpdate,
    transactionUpdatePayload,
    deferComplementMonths,
    failComplementMonths,
    deferHistoryMonths,
    historySequence,
    staleComplements,
  }) => {
    const w = /** @type {any} */ (window);
    w.Pages = {};
    w.__toasts = [];
    sessionStorage.setItem('__transactionToastLog', '[]');
    w.__confirmResults = confirmResults.slice();
    w.__confirmResolvers = [];
    w.__confirmSettled = 0;
    w.__pendingSettled = 0;
    w.__transactionLoads = 0;
    // Carga da lista = o mês pedido pela página. A sonda `/api/month-range`
    // do month-nav (aquecimento de vizinhos, web/lib/page.js) e a leitura de
    // histórico (`background`) não carregam a lista e não entram na conta —
    // sem isso, a sonda de 1s que roda sob carga inflava a contagem e os
    // testes comparavam 3 cargas com as 2 renderizações reais.
    w.__countTransactionLoad = (url, opts = {}) => {
      if (opts.background || !String(url).includes('/api/transacoes?')) return;
      w.__transactionLoads++;
    };
    w.__transactionUpdates = 0;
    w.__complementUpdateCallbacks = [];
    w.__resolveComplementUpdate = () => w.__complementUpdateCallbacks.shift()?.();
    w.__transactionUpdateCallbacks = [];
    /** @type {Record<string, Array<(payload: any) => void>>} */
    w.__complementResolvers = {};
    /** @type {Record<string, boolean>} */
    w.__complementFailures = {};
    for (const month of failComplementMonths) w.__complementFailures[month] = true;
    /** @type {Record<string, number>} */
    w.__complementDeferrals = {};
    for (const month of deferComplementMonths) w.__complementDeferrals[month] = (w.__complementDeferrals[month] || 0) + 1;
    w.__complementResolved = 0;
    /** @type {Record<string, Array<() => void>>} */
    w.__historyUpdateCallbacks = {};
    w.__historyUpdates = 0;
    /** @type {Record<string, number>} */
    w.__historyDeferrals = {};
    for (const month of deferHistoryMonths) w.__historyDeferrals[month] = (w.__historyDeferrals[month] || 0) + 1;
    /** @type {Record<string, number>} */
    w.__historyLoads = {};
    /** @type {Record<string, Array<(payload?: any) => void>>} */
    w.__historyResolvers = {};
    w.__fetchSettled = { category: 0, payee: 0, applyCategory: 0, applyPayee: 0 };
    w.__meliCalls = { status: 0, proposals: 0, apply: 0, dismiss: 0 };
    w.__meliSettled = { status: 0, proposals: 0, apply: 0, dismiss: 0 };
    w.todayMonth = () => currentMonth;
    w.getViewMonth = () => currentMonth;
    w.mountMonthNav = (_element, config) => {
      // Espelha o contrato real: mountMonthNav entrega o mês JÁ RESOLVIDO.
      // O teste continua navegando por direção; a resolução vive aqui, como
      // no componente.
      w.__trxRange = config.range;
      w.__trxNavigate = (direction, month) => {
        if (direction === 'set') return config.onMonth(month);
        if (direction === 'today') return config.onMonth(w.todayMonth());
        const base = w.__trxCurrentMonth || w.todayMonth();
        return config.onMonth(direction === 'prev' ? w.prevMonth(base) : w.nextMonth(base));
      };
      return { render() {}, destroy() {} };
    };
    w.initMonthSwipe = () => {};
    w.initPullToRefresh = (_element, callback) => { w.__trxRefresh = callback; };
    const payloadFor = month => ({ ok: true, ...(monthlyPayloads[month] || { transactions: [], reviewCounts: null }) });
    w.cachedFetch = async (url, opts = {}) => {
      const month = new URL(url, location.origin).searchParams.get('month');
      // Leitura auxiliar (histórico dos gráficos): não conta como carga da
      // página nem consome adiamento/falha pensados para o recorte de datas.
      if (opts.background) {
        w.__historyLoads[month] = (w.__historyLoads[month] || 0) + 1;
        // Leitura de histórico adiada: o teste decide a ordem em que os meses
        // chegam, para cobrir a troca de mês com requisições em voo.
        if ((w.__historyDeferrals[month] || 0) > 0) {
          w.__historyDeferrals[month]--;
          return await new Promise(resolve => {
            (w.__historyResolvers[month] ||= []).push(payload => resolve({
              data: payload === undefined ? payloadFor(month) : { ok: true, ...payload },
            }));
          });
        }
        // Mês com cache vencido: a leitura entrega o antigo e guarda o
        // callback de revalidação, como o `onUpdate` do cache real.
        const stale = historySequence[month];
        if (stale) {
          if (opts.onUpdate) {
            (w.__historyUpdateCallbacks[month] ||= []).push(() => {
              opts.onUpdate({ ok: true, ...stale.fresh });
              w.__historyUpdates++;
            });
          }
          return { data: { ok: true, ...stale.cached }, fromCache: true };
        }
        return { data: payloadFor(month) };
      }
      w.__countTransactionLoad(url, opts);
      // Complemento com cache vencido: entrega o antigo e guarda a revalidação.
      if (staleComplements[month]) {
        const stale = staleComplements[month];
        if (opts.onUpdate) w.__complementUpdateCallbacks.push(() => opts.onUpdate({ ok: true, ...stale.fresh }));
        return { data: { ok: true, ...stale.cached }, fromCache: true };
      }
      // `deferTransactionUpdate` simula cache servido primeiro e revalidado
      // depois: a resposta inicial não é fresca. Vale só para o mês aberto; o
      // complemento (que também passa `onUpdate`) segue falha/adiamento próprios.
      if (deferTransactionUpdate && opts.onUpdate && month === currentMonth) {
        w.__transactionUpdateCallbacks.push(() => {
          opts.onUpdate({ ok: true, ...transactionUpdatePayload });
          w.__transactionUpdates++;
        });
        return { data: payloadFor(month), fromCache: true };
      }
      if ((w.__complementDeferrals[month] || 0) > 0) {
        w.__complementDeferrals[month]--;
        return await new Promise(resolve => {
          (w.__complementResolvers[month] ||= []).push(payload => resolve({ data: payload === undefined ? payloadFor(month) : { ok: true, ...payload } }));
        });
      }
      if (w.__complementFailures[month]) throw new Error('complement failed');
      return { data: payloadFor(month), fromCache: false };
    };
    w.__resolveTransactionUpdate = () => {
      const update = w.__transactionUpdateCallbacks.shift();
      if (update) update();
    };
    w.__resolveHistoryUpdate = month => {
      const update = (w.__historyUpdateCallbacks[month] || []).shift();
      if (update) update();
    };
    w.__resolveHistory = month => {
      const resolve = (w.__historyResolvers[month] || []).shift();
      if (resolve) resolve();
      return Boolean(resolve);
    };
    w.__resolveComplement = (month, payload) => {
      const resolve = (w.__complementResolvers[month] || []).shift();
      if (!resolve) return;
      resolve(payload);
      w.__complementResolved++;
    };
    w.emptyState = message => `<div class="empty">${w.esc(message)}</div>`;
    w.offlineEmptyState = w.emptyState;
    w.serverReachable = () => true;
    w.mountErrorState = (element, message, retry) => {
      w.__transactionRetry = retry;
      element.innerHTML = `<span>${w.esc(message)}</span><button type="button">Tentar novamente</button>`;
      element.querySelector('button').addEventListener('click', retry);
    };
    w.mountHero = (element, hero) => {
      element.innerHTML = `<div class="hero-eyebrow">${w.esc(hero.eyebrow)}</div><div class="hero-value" data-tooltip="${w.esc(hero.tooltip || '')}">${w.esc(hero.value)}</div><div>${w.esc(hero.decompose)}</div>`;
    };
    w.renderGlassRowEl = (element, cards) => {
      element.innerHTML = cards.map(card => `<div class="glass-card" data-tooltip="${w.esc(card.tooltip || '')}"><span>${w.esc(card.label)}</span><span>${w.esc(card.value)}</span><span>${w.esc(card.sub || '')}</span></div>`).join('');
    };
    w.__tooltipInitialized = false;
    w.initTooltip = () => { w.__tooltipInitialized = true; };
    w.prepareTooltipTargets = root => {
      if (!w.__tooltipInitialized) return;
      root.querySelectorAll('[data-tooltip]').forEach(element => element.setAttribute('tabindex', '0'));
    };
    w.withPending = async (button, fn) => {
      if (button) {
        button.disabled = true;
        button.classList.add('waiting');
      }
      try { await fn(); } finally {
        if (button) {
          button.disabled = false;
          button.classList.remove('waiting');
        }
        w.__pendingSettled++;
      }
    };
    w.confirmDialog = async () => {
      if (deferConfirm) {
        const result = await new Promise(resolve => w.__confirmResolvers.push(resolve));
        w.__confirmSettled++;
        return result;
      }
      const result = w.__confirmResults.length ? w.__confirmResults.shift() : true;
      w.__confirmSettled++;
      return result;
    };
    w.__resolveConfirm = result => {
      const resolve = w.__confirmResolvers.shift();
      if (resolve) resolve(result);
    };
    w.showToast = (message, type = 'ok') => {
      w.__toasts.push({ message, type });
      sessionStorage.setItem('__transactionToastLog', JSON.stringify(w.__toasts));
    };
    const realFetch = w.fetch.bind(w);
    w.fetch = async (...args) => {
      const pathname = new URL(String(args[0]), location.origin).pathname;
      const kind = pathname === '/api/uncategorized-suggestions' ? 'category'
        : pathname === '/api/payee-suggestions' ? 'payee'
          : pathname === '/api/apply-categorization' ? 'applyCategory'
            : pathname === '/api/apply-payee' ? 'applyPayee'
              : '';
      const meli = pathname === '/api/integrations/mercado-livre/status' ? 'status'
        : pathname === '/api/integrations/mercado-livre/proposals' ? 'proposals'
          : ['/api/integrations/mercado-livre/proposals/apply', '/api/integrations/mercado-livre/proposals/apply-batch'].includes(pathname) ? 'apply'
            : pathname === '/api/integrations/mercado-livre/proposals/dismiss' ? 'dismiss'
              : '';
      if (meli) w.__meliCalls[meli]++;
      try {
        return await realFetch(...args);
      } finally {
        if (kind) w.__fetchSettled[kind]++;
        if (meli) w.__meliSettled[meli]++;
      }
    };
  }, {
    monthlyPayloads: payloads,
    currentMonth: options.currentMonth || '2026-07',
    confirmResults: options.confirmResults || [],
    deferConfirm: options.deferConfirm || false,
    deferTransactionUpdate: options.deferTransactionUpdate || false,
    transactionUpdatePayload: options.transactionUpdatePayload || payload,
    deferComplementMonths: options.deferComplementMonths || [],
    failComplementMonths: options.failComplementMonths || [],
    deferHistoryMonths: options.deferHistoryMonths || [],
    historySequence: options.historySequence || {},
    staleComplements: options.staleComplements || {},
  });
  await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'chart.umd.min.js') });
  await loadWebScripts(page, ['charts.js', 'transacoes.js']);
  // Teste de corrida precisa mexer na página com a carga em voo; os demais
  // esperam o init (e a carga) terminar como a página real faz.
  await page.evaluate(waitForInit => {
    const pending = /** @type {any} */ (window).Pages.transacoes.init(document.body);
    return waitForInit ? pending : undefined;
  }, options.waitForInit !== false);
  return { browser, page, posts, meliPosts };
}

module.exports = { mixedPayload, createDeferred, expectText, categoryReviewPayload, payeeReviewPayload, openReviews, openTransactionsPage };
