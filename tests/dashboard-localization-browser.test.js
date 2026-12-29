// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const { chromiumLaunchOptions } = require('./_web-harness');
const { createDashboardLocalizationServer, externalName } = require('./_dashboard-localization-server');
const { DESKTOP_VIEWPORT, IPHONE_VIEWPORT } = require('../tools/screenshots/viewports');

// Sábado no meio do mês: o domingo da semana (12/07) fica antes dos próximos
// (25/07 e 28/07) e antes do fim do mês. Sem o relógio fixo, a suíte herdava a
// data real: na última semana do mês o corte até domingo não deixa sobra para
// o expansor e a agenda também não lista o mês seguinte (#384).
const HOJE = '2026-07-11';

test('dashboard presenters localize safety and agenda on desktop and iPhone, with retry and neutral offline cache', async t => {
  const fixture = createDashboardLocalizationServer({ now: HOJE });
  const originalPayload = structuredClone(fixture.state.payload);
  const originalHorizonte = structuredClone(fixture.state.horizonte);
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port;
  try {
    for (const [name, engine, viewport] of /** @type {Array<[string, import('playwright').BrowserType, import('playwright').ViewportSize]>} */ ([
      ['desktop', chromium, DESKTOP_VIEWPORT], ['mobile', webkit, IPHONE_VIEWPORT],
    ])) {
      if (name === 'mobile' && !fs.existsSync(engine.executablePath())) {
        await t.test('mobile', mobile => mobile.skip('WebKit não instalado — aceite mobile requer o binário.')); continue;
      }
      const browser = await engine.launch(name === 'desktop' ? chromiumLaunchOptions() : { headless: true });
      try {
        for (const locale of ['en', 'pt-BR']) await t.test(name + '/' + locale, async () => {
          fixture.state.locale = locale; fixture.state.fail = true;
          fixture.state.payload = structuredClone(originalPayload);
          fixture.state.horizonte = structuredClone(originalHorizonte);
          const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
            isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
          try {
            const page = await context.newPage();
            page.setDefaultTimeout(10000);
            // A Agenda recorta por hoje; o fixture e o servidor usam o mesmo dia.
            await page.clock.setFixedTime(HOJE + 'T10:00:00');
            const errors = []; let offline = false;
            page.on('pageerror', error => {
              if (offline && error.message.includes(new URL(base).host + '/api/')
                && error.message.endsWith(' due to access control checks.')) return;
              errors.push(error.message);
            });
            await page.goto(base + '/dashboard');
            await page.locator('#dash-error').waitFor({ state: 'visible' });
            assert.ok((await page.locator('#dash-error').textContent()).includes(locale === 'en'
              ? 'Could not load dashboard data.' : 'Não foi possível carregar os dados do Dashboard.'));
            assert.equal(await page.evaluate(async () => /** @type {any} */ (window)._get('/api/dashboard?month=' + todayMonth())), null);
            fixture.state.fail = false;
            await page.locator('#dash-error [data-retry]').click();
            await page.locator('#dash-content').waitFor({ state: 'visible' });
            await page.locator('#alerts-panel .al-row').first().waitFor({ state: 'attached' });
            // `/api/horizonte` chega em paralelo ao `/api/dashboard`: a Segurança
            // só existe depois dele, então esperar o card evita ler a seção antes
            // da montagem (a falha intermitente era exatamente essa corrida).
            // No telefone o card próprio fica oculto (a leitura vive no Resumo),
            // mas o conteúdo precisa estar montado antes de ser lido.
            await page.locator('#dash-horizonte .dash-safety-card').waitFor({ state: 'attached' });
            assert.equal(await page.title(), 'Actual+ — Dashboard');
            assert.equal(await page.locator('html').getAttribute('lang'), locale);
            assert.equal(await page.locator('#dash-mes').getAttribute('aria-label'), locale === 'en' ? 'Financial overview' : 'Visão financeira');
            const section = page.locator('#dash-horizonte');
            const safety = await section.textContent();
            assert.ok(safety.includes(locale === 'en' ? 'Safety' : 'Segurança'));
            const tips = await section.locator('[data-tooltip]').evaluateAll(els => els.map(el => el.getAttribute('data-tooltip')).join(' | '));
            assert.ok(tips.includes(locale === 'en' ? 'Compares the money you had at the start of the month'
              : 'Compara o dinheiro que havia no começo do mês'));
            assert.doesNotMatch(tips, /1[.,]234|−50%|actual \+ scheduled|realizada \+ agendada/);
            assert.ok(safety.includes(locale === 'en' ? 'R$\u00a03,703.68' : 'R$\u00a03.703,68'));
            assert.doesNotMatch(tips, /frase antiga|mês antigo|&lt;Banco&gt;|Conta <Banco>/);
            if (locale === 'en') assert.doesNotMatch(safety + tips, /Crédito exige|Saldo da reserva|mediana|faltando/);
            const agenda = page.locator('#dash-upcoming');
            assert.ok((await agenda.textContent()).includes(externalName));
            assert.ok((await agenda.textContent()).includes(locale === 'en' ? 'Until payday' : 'Até o salário'));
            assert.equal(await agenda.locator('.dash-agenda-grid--split').count(), 0,
              'a agenda é uma lista única, sem divisória central');
            assert.equal(await agenda.locator('.dash-agenda-col').count(), 0);
            const agendaRows = await agenda.locator('.sched-row').count();
            assert.ok(agendaRows >= 3 && agendaRows <= 6,
              `a agenda compacta limita os próximos e mantém atrasados/hoje (${agendaRows})`);
            assert.equal(await agenda.locator('img').count(), 0);
            const text = await agenda.textContent();
            assert.ok(text.includes(locale === 'en' ? 'Scheduled balance' : 'Saldo dos agendamentos'));
            assert.ok(text.includes(locale === 'en' ? '+R$\u00a02,576.55' : '+R$\u00a02.576,55'));
            assert.equal(await page.locator('#dash-txns').count(), 0);
            await page.evaluate(async () => { await document.fonts.ready; });
            // O `.phead.reveal` anima opacity por 320 ms; o axe lê a cor
            // composta naquele instante e acusa o próprio fade (3,4:1 no
            // rótulo de 12px). Mede o estado de repouso, com teto para uma
            // animação infinita não segurar o teste.
            await page.evaluate(() => Promise.race([
              Promise.all(document.getAnimations()
                .filter(a => Number.isFinite(Number(a.effect && a.effect.getComputedTiming().endTime)))
                .map(a => a.finished.catch(() => undefined))),
              new Promise(resolve => setTimeout(resolve, 2000)),
            ]));
            assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.deepEqual(errors, []);
            if (locale === 'en') {
              await page.screenshot({ path: '/tmp/actualplus-i18n-dashboard-' + name + '-agenda.png', fullPage: true });
              await page.locator('#db-scroll').evaluate(el => { el.scrollTop = 0; });
              await page.screenshot({ path: '/tmp/actualplus-i18n-dashboard-' + name + '.png', fullPage: true });
            }
            // Month navigation precedes reconnect: going online remounts the
            // page, which correctly dismisses an open month picker.
            await page.locator('#dash-nav-mount .month-label').click();
            const previous = await page.evaluate(() => prevMonth(todayMonth()));
            await page.locator('.mp-cell[data-month="' + previous + '"]').click();
            await page.waitForFunction(() => document.querySelector('#dash-content')?.getAttribute('data-scope') === 'past');
            assert.equal(await section.isHidden(), true);
            assert.equal(await agenda.isHidden(), true);
            await page.locator('#dash-nav-mount .month-label').click();
            const current = await page.evaluate(() => todayMonth());
            await page.locator('.mp-cell[data-month="' + current + '"]').click();
            await page.locator('#dash-upcoming .sched-row').first().waitFor({ state: 'visible' });
            // Voltar ao mês corrente pinta o cache e revalida em seguida: a Agenda é
            // remontada quando a resposta chega. Esperar o expansor e a rede quieta
            // evita ler (e cortar a rede) no meio dessa remontagem.
            await page.locator('#dash-upcoming .glist-more').waitFor({ state: 'attached' });
            await page.waitForLoadState('networkidle');
            // Cached facts remain the same across language changes, including older text fields.
            offline = true; await context.setOffline(true);
            const cached = await page.evaluate(async () => (await cachedFetch(`/api/dashboard?month=${todayMonth()}`)).data);
            assert.ok(cached?.ok && 'revolvingCards' in cached);
            assert.deepEqual(cached.revolvingCards, fixture.state.payload.revolvingCards);
            await page.locator('#dash-upcoming .glist-more').waitFor({ state: 'attached' });
            assert.equal(await page.locator('#dash-upcoming .glist-more').count(), 1,
              'o que passa de domingo fica no expansor');
            // WebKit can report a blocked fetch after reconnect. The offline
            // scenario ends when a fresh page has rendered, including any
            // delayed network-only diagnostics from that same fixture host.
            await context.setOffline(false);
            fixture.state.payload.upcoming = []; fixture.state.payload.overdueSchedules = [];
            fixture.state.payload.todaySchedules = []; fixture.state.payload.recentTxns = [];
            fixture.state.payload.salary = null;
            fixture.state.payload.dailyBudget = { mode: 'envelope', available: false, reason: 'envelope_pool_not_configured' };
            fixture.state.horizonte.oneMonthAhead = null;
            fixture.state.horizonte.reserve = null;
            await page.reload();
            await page.locator('#dash-content').waitFor({ state: 'visible' });
            const vazio = locale === 'en' ? 'No pending schedules this month.' : 'Sem agendamentos pendentes neste mês.';
            await page.waitForFunction(t => document.getElementById('dash-upcoming')?.textContent.includes(t), vazio);
            assert.ok((await page.locator('#dash-upcoming').textContent()).includes(vazio));
            assert.equal(await page.locator('#dash-txns').count(), 0);
            const headTip = await page.locator('#dash-head .phead-val').getAttribute('data-tooltip');
            assert.ok(headTip.includes(locale === 'en' ? 'pool categories not configured' : 'categorias do pool não configuradas'));
            assert.doesNotMatch(headTip, /envelope_pool_not_configured|dashboard:/);
            offline = false;
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
        });
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => fixture.server.close(() => resolve(undefined))); }
});
