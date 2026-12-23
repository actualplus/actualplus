'use strict';
// Payload, carregamento e medidas comuns aos testes do Dashboard no navegador
// (tests/dashboard-*browser.test.js).
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { todayMonth } = require('../lib/format-shared.js');
const { alertasFacts } = require('../web/dashboard-model.js');

const ehMesCorrente = url => url.includes(`month=${todayMonth()}`);

// ─── F5: ordem visual das seções do corpo ────────────────────────────────────
// No telefone vale ação primeiro: Resumo · Transações · Agenda ·
// Despesas · Fluxo · Segurança (áreas da grade, sem mover o DOM — a tabulação
// segue o markup). No desktop: Resumo · Despesas | Fluxo · Segurança · listas,
// com as duas listas em largura total a partir de 760px de conteúdo.

/** @param {any} t @param {any} viewport @param {(payload: any) => void} [mutatePayload]
 * @param {{sidebarCollapsed?: boolean, horizonte?: any}} [opts] `sidebarCollapsed` recolhe a
 *   sidebar (220→52px) antes do load, pela mesma chave que o app lê; `horizonte`
 *   substitui o payload de /api/horizonte; `alertas`, o de /api/alertas (sino da topbar). */
/**
 * @param {any} t @param {{width: number, height: number}} viewport
 * @param {(payload: any) => void} [mutatePayload]
 * @param {{sidebarCollapsed?: boolean, horizonte?: any, alertas?: any, history?: any, historyReads?: any[], localEvents?: any[], badgeStub?: boolean, failMes?: boolean, now?: string, clockInstall?: boolean, touch?: boolean, locale?: string, engine?: import('playwright').BrowserType, transactions?: any[], transactionsByMonth?: Record<string, any[]>, transactionsDelayMs?: number}} [opts]
 *   `now` fixa o relógio da página (ISO local) — a Agenda recorta por hoje;
 *   `clockInstall` usa `page.clock.install` + `runFor` (timers e Chart.js reais)
 *   em vez de `setFixedTime`; `touch` abre a página com toque, como no telefone;
 *   `transactionsByMonth` serve transações diferentes por mês (o `month` da URL).
 */
async function _loadDashboard(t, viewport, mutatePayload = () => {}, opts = {}) {
  const server = createFakeServer(undefined, undefined, opts.locale || 'pt-BR');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  // Como o servidor: só o mês corrente (o do relógio da página) é `isCurrentMonth`.
  const currentMonth = opts.now ? opts.now.slice(0, 7) : todayMonth();
  const payload = buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth,
  });
  mutatePayload(payload);

  const browser = await launchShared(opts.engine || chromium, opts.engine && opts.engine.name() === 'webkit' ? { headless: true } : chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, timezoneId: 'America/Sao_Paulo', ...(opts.touch ? { hasTouch: true, isMobile: true } : {}) });
  if (opts.badgeStub) {
    // O Chromium headless não expõe a Badging API; o stub entra ANTES de qualquer
    // script da página e registra cada chamada em `window.__badge`.
    await page.addInitScript(() => {
      /** @type {any} */ (window).__badge = [];
      /** @type {any} */ (navigator).setAppBadge = n => {
        /** @type {any} */ (window).__badge.push(n); return Promise.resolve();
      };
      /** @type {any} */ (navigator).clearAppBadge = () => {
        /** @type {any} */ (window).__badge.push('clear'); return Promise.resolve();
      };
    });
  }
  await page.route('**/api/dashboard?*', route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...payload, isCurrentMonth: !month || month === currentMonth }),
    });
  });
  if (opts.transactionsByMonth) {
    await page.route('**/api/transacoes?*', route => {
      const month = new URL(route.request().url()).searchParams.get('month') || '';
      route.fulfill({ json: { ok: true, transactions: opts.transactionsByMonth[month] || [] } });
    });
  } else if (opts.transactions) {
    await page.route('**/api/transacoes?*', async route => {
      // `transactionsDelayMs` faz /api/transacoes chegar depois do reveal do painel.
      if (opts.transactionsDelayMs) await new Promise(resolve => setTimeout(resolve, opts.transactionsDelayMs));
      await route.fulfill({ json: { ok: true, transactions: opts.transactions } }).catch(() => {});
    });
  }
  if (opts.now && !opts.clockInstall) await page.clock.setFixedTime(opts.now);
  if (opts.sidebarCollapsed) {
    await page.addInitScript(() => localStorage.setItem('actualplus-sidebar-collapsed', '1'));
  }
  if (opts.horizonte) {
    for (const routePattern of ['**/api/seguranca', '**/api/horizonte']) {
      await page.route(routePattern, route => route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify(opts.horizonte),
      }));
    }
  }
  // Histórico do sino: vazio por padrão. `opts.history` fornece as linhas;
  // `opts.historyReads`/`opts.localEvents` registram as chamadas de escrita.
  const historyReply = opts.history ?? { ok: true, items: [], nextCursor: null, unread: 0, total: 0 };
  /** Última página servida: a leitura devolve a contagem restante a partir dela. */
  let ultimoHistorico = typeof historyReply === 'function' ? null : historyReply;
  await page.route(/\/api\/notificacoes(\?.*)?$/, route => {
    const reply = typeof historyReply === 'function' ? historyReply(route.request()) : historyReply;
    if (typeof historyReply !== 'function') ultimoHistorico = reply;
    return route.fulfill({ json: reply });
  });
  await page.route('**/api/notificacoes/ler', route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (opts.historyReads) opts.historyReads.push(body);
    const restante = body.all ? 0 : Math.max(0, (ultimoHistorico?.unread ?? 0) - (body.ids?.length ?? 0));
    return route.fulfill({ json: { ok: true, unread: restante } });
  });
  await page.route('**/api/notificacoes/ui', route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (opts.localEvents) opts.localEvents.push(...(body.events ?? []));
    return route.fulfill({ json: { ok: true, recorded: body.events?.length ?? 0 } });
  });
  if (opts.alertas) {
    // Função responde `{ status, json }` por chamada: serve para simular falha
    // na primeira leitura e sucesso na seguinte (retentativa ao abrir o sino).
    const responder = typeof opts.alertas === 'function' ? opts.alertas : () => ({ json: opts.alertas });
    // A leitura sem `generatedAt` nasce no relógio que a página usa (`now`, ou o
    // real): um carimbo fixo fora dele deixaria o sino sempre "vencido".
    const lidaAgora = opts.now ? new Date(opts.now) : null;
    await page.route('**/api/alertas', route => {
      const reply = responder();
      const json = reply.json && reply.json.ok === true && !reply.json.generatedAt
        ? { ...reply.json, generatedAt: (lidaAgora ?? new Date()).toISOString() } : reply.json;
      return route.fulfill({ ...reply, json });
    });
  }
  if (opts.failMes) {
    await page.route('**/api/mes?*', route => route.fulfill({
      status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false }),
    }));
  }
  if (opts.now && opts.clockInstall) await page.clock.install({ time: opts.now });
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  if (opts.now && opts.clockInstall) await page.clock.runFor(6000);
  await assert.doesNotReject(page.locator('#dash-horizonte .card').first().waitFor({ state: 'attached' }));
  return page;
}

/** Corpo de /api/alertas a partir dos fatos de origem (a decisão mora em
 * `DashboardModel.alertasFacts`, a mesma que o servidor usa). Sem `generatedAt`:
 * o harness carimba com o relógio da página ao responder.
 * @param {Parameters<typeof alertasFacts>[0]} src */
const alertasPayload = src => ({ ok: true, ...alertasFacts(src) });

/** Abre o painel do sino e espera as linhas. @param {import('playwright').Page} page */
async function abrirSino(page) {
  await page.locator('#btn-alerts').click();
  await page.locator('#alerts-panel').waitFor({ state: 'visible' });
}

module.exports = { ehMesCorrente, _loadDashboard, alertasPayload, abrirSino };
