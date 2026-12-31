'use strict';
// Gera screenshots dos relatórios para o README e para o site (actualpl.us).
// Usa Playwright (Chromium) para renderizar HTML → PNG/JPEG.
// As imagens publicadas saem de public-fixtures.js: um livro de 12 meses de uma
// persona fictícia, lido pelas funções de produção. fixtures.js (sintético) é a
// base dos testes de navegador. Nenhum dado de usuário entra nas imagens.

require('../../tests/_setup.js'); // satisfaz config.js sem exigir .env real

const fs       = require('fs');
const path     = require('path');
const http     = require('http');
const { chromium } = require('playwright');

const chrome   = require('../../daemon/chrome.js');
const fixtures = require('./fixtures.js');
const { publicFixtures, READINGS } = require('./public-fixtures.js');
const { buildWeekendFixture } = require('./weekend-fixture.js');
const { buildMoneyCostFixture } = require('./money-cost-fixture.js');
const { buildRecurringFixture } = require('./recurring-fixture.js');
const { buildAgendamentosFixture } = require('./agendamentos-fixture.js');
const { buildOutliersFixture } = require('./outliers-fixture.js');
const { buildSpendFreeFixture } = require('./spend-free-fixture.js');
const { buildDebtReserveFixture } = require('./debt-reserve-fixture.js');
const { buildLogsFixture } = require('./logs-fixture.js');
const { buildTagsFixture } = require('./tags-fixture.js');
const { buildHoleriteFixture, VOLUMES: HOLERITE_VOLUMES } = require('./holerite-fixture.js');
const { getTheme } = require('../../email/theme.js');
const { buildMorningBriefingDocument } = require('../../email/morning.js');
const { buildPeriodEmailDocument }     = require('../../email/period.js');
const { buildExecutiveEmailDocument }  = require('../../email/executive.js');
const { buildBig4ReportDocument }      = require('../../email/big4.js');
const { buildMonthlySpendingDocument } = require('../../email/monthly-spending.js');
const { buildBudgetForecastDocument }  = require('../../email/budget-forecast.js');
const { generateBig4ChartImages } = require('../../email/charts.js');
const { _STATIC_MAP }         = require('../../daemon/http.js');
const { shapeForecastForWeb, computeNetWorthProjection } = require('../../actual/forecast.js');
const { buildDashboardFixturePayload } = require('./dashboard-fixture.js');
const { recentTransactions } = require('../../web/dashboard-model.js');
const { createLocaleContext } = require('../../lib/i18n.js');

// `--locale=en` gera o conjunto inglês usado pelo README.en.md e por site/en/.
// Sem a flag, o conjunto pt-BR continua idêntico ao histórico.
const LOCALE = process.argv.includes('--locale=en') ? 'en' : 'pt-BR';
// `--holerite=poucos|alguns|muitos` troca o volume de dados da captura do Holerite
// (início, meio e dia do pagamento) pelo cenário sintético de holerite-fixture.js,
// para conferência visual; sem a flag a captura usa os holerites do livro público.
const HOLERITE_FLAG = process.argv.find(a => a.startsWith('--holerite='));
const HOLERITE_ARG = (HOLERITE_FLAG || '--holerite=muitos').split('=')[1];
if (!(HOLERITE_ARG in HOLERITE_VOLUMES)) throw new Error(`--holerite inválido: ${HOLERITE_ARG}`);
const HOLERITE_VOLUME = /** @type {'poucos'|'alguns'|'muitos'} */ (HOLERITE_ARG);
const LOCALES = {
  'pt-BR': {
    outputDir: path.join(__dirname, '..', '..', 'assets', 'screenshots'),
    siteShotsDir: path.join(__dirname, '..', '..', 'site', 'assets', 'shots'),
    emailQaDir: path.join(__dirname, '..', '..', '.qa-scratch', 'email-dark'),
    siteIndex: path.join(__dirname, '..', '..', 'site', 'index.html'),
  },
  en: {
    outputDir: path.join(__dirname, '..', '..', 'assets', 'screenshots', 'en'),
    siteShotsDir: path.join(__dirname, '..', '..', 'site', 'assets', 'shots', 'en'),
    emailQaDir: path.join(__dirname, '..', '..', '.qa-scratch', 'email-dark-en'),
    siteIndex: path.join(__dirname, '..', '..', 'site', 'en', 'index.html'),
  },
};
const OUTPUT_DIR     = LOCALES[LOCALE].outputDir;
const SITE_SHOTS_DIR = LOCALES[LOCALE].siteShotsDir;
const EMAIL_QA_DIR   = LOCALES[LOCALE].emailQaDir;
const LOCALE_CONTEXT = createLocaleContext(LOCALE);
const FIXED_NOW  = new Date('2026-06-12T14:00:00');
// Mesmo instante que o clock falso das páginas web: sem isso o rodapé ("Gerado
// por Actual+ • DD/MM/AAAA, HH:MM:SS") e a nota de dados parciais do Big 4
// gravam a data real da rodada, e os seis screenshots de e-mail mudam a cada
// regeneração mesmo sem mudança de código.
const theme      = getTheme({
  generatedAt: FIXED_NOW,
  quote: LOCALE === 'en'
    ? {
      text: 'Getting rich and staying rich require different skills. The first takes risk; the second takes concern about losing what you have already built.',
      author: 'Morgan Housel',
    }
    : {
      text: 'Ficar rico e permanecer rico são duas habilidades diferentes. A primeira exige correr risco; a segunda, ter medo de perder o que já se conquistou.',
      author: 'Morgan Housel',
    },
});
// O `width` móvel também decide `isMobile` em `_openPage`.
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT, IPAD_PRO_11_VIEWPORT } = require('./viewports.js');
// iPad Pro 11" (M4) nas duas orientações: a paisagem é o retrato girado.
const IPAD_ORIENTATIONS = Object.freeze({
  retrato: IPAD_PRO_11_VIEWPORT,
  paisagem: Object.freeze({ width: IPAD_PRO_11_VIEWPORT.height, height: IPAD_PRO_11_VIEWPORT.width }),
});

// ─── Screenshot helpers ─────────────────────────────────────────────────────

const _written = { [OUTPUT_DIR]: new Set(), [SITE_SHOTS_DIR]: new Set() };

// O site só publica as capturas que a landing referencia — a página é a fonte
// da lista, então tirar uma imagem do HTML já a tira de site/assets/shots/.
// A página inglesa referencia assets/shots/en/*.jpg; o nome gravado é o basename.
const SITE_SHOTS_USED = new Set(
  [...fs.readFileSync(LOCALES[LOCALE].siteIndex, 'utf8').matchAll(/assets\/shots\/((?:en\/)?[\w.-]+\.jpg)/g)]
    .map(m => path.basename(m[1])),
);

async function _writeShot(buf, dir, filename) {
  if (dir === SITE_SHOTS_DIR && !SITE_SHOTS_USED.has(filename)) return;
  const out = path.join(dir, filename);
  fs.writeFileSync(out, buf);
  _written[dir].add(filename);
  console.log(`  ✅ ${path.basename(dir)}/${filename} (${(buf.length / 1024).toFixed(1)} KB)`);
}

/** Remove de `dir` qualquer arquivo não escrito nesta rodada — evita screenshots
 * órfãos (página renomeada/removida) acumulando no repo. Só roda após todas as
 * gerações terem sucesso (ver main()), nunca em caso de erro parcial. */
function _pruneStale(dir) {
  const keep = _written[dir];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const name = entry.name;
    if (!keep.has(name)) {
      fs.unlinkSync(path.join(dir, name));
      console.log(`  🗑️  ${path.basename(dir)}/${name} (não gerado nesta rodada — removido)`);
    }
  }
}

/** Captura o email inteiro (canvas transparente F1 + cards flutuantes, sem
 * elemento único de 608px fixo) via fullPage — PNG (README) + JPEG (site).
 * fullPage cresce além da viewport inicial para caber conteúdo mais alto, mas
 * nunca encolhe abaixo dela — por isso os `generate*` de cada relatório abrem
 * a página com `height: 100` (placeholder mínimo) em vez de um palpite grande,
 * senão sobra espaço em branco no rodapé do PNG. */
async function emailScreenshot(page, baseName) {
  await _writeShot(await page.screenshot({ type: 'png', fullPage: true }), OUTPUT_DIR, `${baseName}.png`);
  await _writeShot(await page.screenshot({ type: 'jpeg', quality: 85, fullPage: true }), SITE_SHOTS_DIR, `${baseName}.jpg`);
  await page.setViewportSize({ width: 390, height: 100 });
  const mobile = await page.screenshot({ type: 'png', fullPage: true });
  fs.writeFileSync(path.join(EMAIL_QA_DIR, `${baseName}-390.png`), mobile);
  console.log(`  🔎 email-dark/${baseName}-390.png (${(mobile.length / 1024).toFixed(1)} KB)`);
}

/** Captura a viewport atual em PNG (README) + JPEG (site). */
/** Captura só o elemento — Playwright rola até ele sozinho e recorta na caixa
 * real, então nenhuma calibragem de scroll ou de viewport pode envelhecer. */
async function elementScreenshot(page, selector, baseName) {
  const el = page.locator(selector);
  await el.waitFor({ state: 'visible', timeout: 8000 });
  await _writeShot(await el.screenshot({ type: 'png' }), OUTPUT_DIR, `${baseName}.png`);
  await _writeShot(await el.screenshot({ type: 'jpeg', quality: 85 }), SITE_SHOTS_DIR, `${baseName}.jpg`);
}

async function fullPageScreenshot(page, baseName) {
  await _writeShot(await page.screenshot({ type: 'png', fullPage: false }), OUTPUT_DIR, `${baseName}.png`);
  await _writeShot(await page.screenshot({ type: 'jpeg', quality: 85, fullPage: false }), SITE_SHOTS_DIR, `${baseName}.jpg`);
}

// ─── Fake server (serves all web pages + API for screenshots) ─────────────────

function _serveFile(res, filePath, contentType, generate) {
  try {
    const content = generate ? generate() : fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': content.length, 'Cache-Control': 'no-cache' });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end();
  }
}

function _json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body);
}

/**
 * Resposta pronta do conjunto público (`fixtureSet.routes`: rota → mês → payload),
 * como o daemon a montou. Mês fora do conjunto devolve a resposta sem mês.
 * @param {Record<string, Record<string, any>>} routes @param {string} rawUrl
 */
function _routeHit(routes, rawUrl) {
  const [pathname, query = ''] = rawUrl.split('?');
  const byMonth = routes[pathname];
  if (!byMonth) return null;
  const month = new URLSearchParams(query).get('month') || '';
  return byMonth[month] ?? byMonth[''];
}

/** Payloads que o servidor falso deriva das fixtures sintéticas (testes de navegador). */
function _fixturePayloads(fixtureSet) {
  const dashData = buildDashboardFixturePayload(
    fixtureSet.dashboard,
    fixtureSet.dashboardExtras,
    {
      isCurrentMonth: true,
      currentMonth: `${FIXED_NOW.getFullYear()}-${String(FIXED_NOW.getMonth() + 1).padStart(2, '0')}`,
    },
  );
  return { dashData };
}

// `fixtureSet` default = fixtures cruas (sintéticas): os testes de browser chamam
// `createFakeServer()` e comparam contra esses números. O gerador passa
// `publicFixtures`, cujas rotas (`routes`) já trazem a resposta de cada página.
/** @param {any} [fixtureSet] @param {(value: any) => any} [transform] @param {string} [locale] */
function createFakeServer(fixtureSet = fixtures, transform = v => v, locale = 'pt-BR') {
  const context = createLocaleContext(locale);
  const appVersion = require('../../package.json').version;
  const routes = fixtureSet.routes ?? null;
  const { dashData } = routes ? { dashData: null } : _fixturePayloads(fixtureSet);
  // Mesmo formato de GET /api/diagnostics (daemon/http.js): sem as janelas, a
  // página Sobre sairia com a agenda do dia vazia na captura.
  const healthData = {
    ok: true, uptime: 3600, version: appVersion, build: appVersion,
    nextWake: '2026-06-12T22:00:00.000Z',
    abServerUrl: 'https://actual.example.com',
    host: 'actualplus',
    actualProbe: { ok: true, ms: 184, at: '2026-06-12T16:02:00.000Z' },
    budgetName: 'Orçamento Exemplo', budgetMode: 'tracking',
    abApiVersion: '26.9.0', abServerVersion: '26.9.0', sdkCompat: true,
    syncWindows: [7, 13, 19, 22],
    lightSyncWindows: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18],
    lastOpenFinanceExtract: '2026-06',
    llmFailureCount: 0,
    lastPluggyImport: '2026-06-12T16:02:00.000Z',
    pluggyLastError: null,
    pluggyLastErrorAt: null,
    lastBudgetDownload: '2026-06-12T16:05:00.000Z',
    budgetDownloadLastError: null,
    budgetDownloadLastErrorAt: null,
    lastMorningBriefing: '2026-06-12T10:04:00.000Z',
    lastDailyEmail: '2026-06-12T01:02:00.000Z',
    lastWeeklyEmail: '2026-06-07T10:06:00.000Z',
    lastMonthlyEmail: '2026-06-01T10:08:00.000Z',
    lastBig4Email: '2026-06-01T10:10:00.000Z',
    lastMonthlySpending: '2026-06-01T10:12:00.000Z',
    lastBudgetForecastEmail: '2026-06-01T10:14:00.000Z',
  };
  // Teto de Transações = último mês com lançamento na fixture (parcelas futuras).
  const monthRangeData = { min: '2026-01', max: '2026-06', maxByPage: { transacoes: '2026-08', dashboard: '2026-08', plano: '2026-08' } };
  const forecastPayload = (/** @type {any} */ fixture) => {
    const shaped = shapeForecastForWeb(
      fixture, fixtureSet.forecastBig4Cfg, fixture.saldoBase, fixture.saldoHoje);
    return {
    ...shaped,
    kpis: { ...shaped.kpis, reservaHoje: fixture.reservaHoje },
    // Série calculada pela função real, e não fixada à mão: screenshot que
    // desenha uma aritmética diferente da de produção documenta um app que não
    // existe.
    netWorthProjection: computeNetWorthProjection(shaped, fixture, fixtureSet.forecastOffBudget),
    projecao: fixture.projecao,
    accountCash: fixture.accountCash,
    futureInstallments: fixture.futureInstallments,
    // Dívidas do cenário (amortizar, quitar): só os testes de navegador as trazem.
    debts: fixture.debts ?? [],
    liquidez: fixture.liquidez,
    asOf: fixture.asOf,
    projecaoFim: fixture.projecaoFim,
    assinaturas: null,
    };
  };
  // Parcial é o estado honesto/padrão. A clone integral só é selecionada pelo
  // harness de navegador para exercitar Orçado completo sem adulterar lacunas.
  const forecastWebData = routes ? null : forecastPayload(fixtureSet.forecast);
  const forecastWebDataFull = routes ? null : forecastPayload(fixtureSet.forecastFullCoverage);
  const forecastWebDataEnvelope = routes ? null : forecastPayload(fixtureSet.forecastEnvelope);
  const importRulesStatus = {
    ok: true,
    job: null,
    lastRun: {
      id: 'run-demo', status: 'completed', snapshotHash: '8a1f6d209d7e46ef',
      transactionCount: 1842, startedAt: '2026-06-12T13:59:56.800Z',
      completedAt: '2026-06-12T14:00:00.000Z', error: null,
    },
    lastSuccessfulRun: {
      id: 'run-demo', status: 'completed', snapshotHash: '8a1f6d209d7e46ef',
      transactionCount: 1842, startedAt: '2026-06-12T13:59:56.800Z',
      completedAt: '2026-06-12T14:00:00.000Z', error: null,
    },
    proposalCounts: { new: 3, conflict: 1 },
    proposalCountsByConfidence: { new: { high: 1, medium: 2, low: 0 }, conflict: { low: 1 } },
  };
  const importRuleProposals = [
    {
      id: 'proposal-pre-padaria', semanticKey: 'pre:padaria', version: 1,
      kind: 'pre', origin: 'detector', status: 'new', confidence: 'high',
      metrics: { positiveCount: 18, contradictoryCount: 0, onBudgetMatches: 18, offBudgetExposure: 0 },
      conflicts: [], firstSeenAt: '2026-06-12T14:00:00.000Z', lastSeenAt: '2026-06-12T14:00:00.000Z',
    },
    {
      id: 'proposal-regular-mercado', semanticKey: 'regular:mercado', version: 1,
      kind: 'regular', origin: 'detector', status: 'new', confidence: 'medium',
      metrics: { positiveCount: 11, contradictoryCount: 1, onBudgetMatches: 12, offBudgetExposure: 0 },
      conflicts: [], firstSeenAt: '2026-06-12T14:00:00.000Z', lastSeenAt: '2026-06-12T14:00:00.000Z',
    },
    {
      id: 'proposal-regular-streaming', semanticKey: 'regular:streaming', version: 1,
      kind: 'regular', origin: 'detector', status: 'new', confidence: 'medium',
      metrics: { positiveCount: 9, contradictoryCount: 0, onBudgetMatches: 9, offBudgetExposure: 0 },
      conflicts: [], firstSeenAt: '2026-06-12T14:00:00.000Z', lastSeenAt: '2026-06-12T14:00:00.000Z',
    },
  ];
  const importRuleDetails = new Map([
    ['proposal-pre-padaria', {
      proposal: importRuleProposals[0],
      rule: {
        stage: 'pre', conditionsOp: 'and',
        conditions: [
          { field: 'imported_payee', op: 'contains', value: 'PADARIA SAO JORGE' },
          { field: 'account', op: 'onBudget', value: '' },
        ],
        actions: [{ field: 'payee', op: 'set', value: 'payee-padaria-sao-jorge' }],
      },
      presentation: {
        conditions: [
          { field: 'imported_payee', op: 'contains', label: 'PADARIA SAO JORGE' },
          { field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        ],
        actions: [{ field: 'payee', op: 'set', valueId: 'payee-padaria-sao-jorge', label: 'Padaria São Jorge' }],
        facets: { accounts: ['Conta B'], categories: [], payees: ['Padaria São Jorge'] },
      },
      evidence: {
        positive: [{ id: 'tx-padaria-1', date: 20260610, account_name: 'Conta B', amount: -2840 }],
        contradictory: [],
      },
    }],
    ['proposal-regular-mercado', {
      proposal: importRuleProposals[1],
      rule: {
        stage: null, conditionsOp: 'and',
        conditions: [
          { field: 'category', op: 'is', value: null },
          { field: 'payee', op: 'is', value: 'payee-mercado-boa-compra' },
          { field: 'account', op: 'onBudget', value: '' },
        ],
        actions: [{ field: 'category', op: 'set', value: 'category-mercado' }],
      },
      presentation: {
        conditions: [
          { field: 'category', op: 'is', label: 'Sem categoria' },
          { field: 'payee', op: 'is', valueId: 'payee-mercado-boa-compra', label: 'Mercado Boa Compra' },
          { field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        ],
        actions: [{ field: 'category', op: 'set', valueId: 'category-mercado', label: 'Mercado' }],
        facets: { accounts: ['Itaú'], categories: ['Mercado'], payees: ['Mercado Boa Compra'] },
      },
      evidence: {
        positive: [{ id: 'tx-mercado-1', date: 20260608, account_name: 'Itaú', amount: -17890 }],
        contradictory: [{ id: 'tx-mercado-2', date: 20260520, account_name: 'Itaú', amount: -1200 }],
      },
    }],
    ['proposal-regular-streaming', {
      proposal: importRuleProposals[2],
      rule: {
        stage: null, conditionsOp: 'and',
        conditions: [
          { field: 'category', op: 'is', value: null },
          { field: 'payee', op: 'is', value: 'payee-stream-play' },
          { field: 'account', op: 'onBudget', value: '' },
        ],
        actions: [{ field: 'category', op: 'set', value: 'category-assinaturas' }],
      },
      presentation: {
        conditions: [
          { field: 'category', op: 'is', label: 'Sem categoria' },
          { field: 'payee', op: 'is', valueId: 'payee-stream-play', label: 'Stream Play' },
          { field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        ],
        actions: [{ field: 'category', op: 'set', valueId: 'category-assinaturas', label: 'Assinaturas' }],
        facets: { accounts: ['Conta B'], categories: ['Assinaturas'], payees: ['Stream Play'] },
      },
      evidence: {
        positive: [{ id: 'tx-streaming-1', date: 20260603, account_name: 'Conta B', amount: -3990 }],
        contradictory: [],
      },
    }],
  ]);

  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];

    // SW no-op: evita 404 no console (polui best-practices no Lighthouse) sem
    // ativar cache de service worker dentro do harness.
    if (url === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      return res.end('// no-op no harness\n');
    }

    // Prefetch de partials do router (web/lib/router.js) — espelha /api/page/<key>.
    if (url.startsWith('/api/page/')) {
      const key = url.split('/')[3];
      const p = chrome.PAGES[key];
      if (!p) return _json(res, 404, { ok: false, error: 'not found' });
      const template = chrome.readContent(key, healthData.abServerUrl);
      return _json(res, 200, {
        ok: true,
        build: appVersion,
        ...(req.headers['x-page-template'] === '1' ? {} : { html: template }),
        template,
        locale,
        meta: { title: p.title, pageTitle: p.pageTitle ?? null, syncTag: p.syncTag, navKey: key },
      });
    }

    // API endpoints
    const hit = routes && _routeHit(routes, req.url);
    if (hit) return _json(res, 200, hit);
    if (url === '/api/dashboard/preparacao') return _json(res, 200, { ok: true, preparing: false });
    if (url === '/api/dashboard') {
      const future = fixtureSet.futureMonths[new URLSearchParams(req.url.split('?')[1] || '').get('month')];
      return _json(res, 200, future ? future.dashboard : dashData);
    }
    if (url === '/api/horizonte')     return _json(res, 200, fixtureSet.horizonte);
    if (url === '/api/seguranca') {
      const h = fixtureSet.horizonte || {};
      return _json(res, 200, {
        ok: true,
        reserve: h.reserve ?? null, oneMonthAhead: h.oneMonthAhead ?? null,
        ...(h.incomplete ? { incomplete: true, incompleteBlocks: h.incompleteBlocks || [] } : {}),
      });
    }
    // Histórico do sino: vazio por padrão; os testes/capturas que precisam de
    // linhas interceptam a rota com page.route.
    if (url === '/api/notificacoes') {
      return _json(res, 200, { ok: true, items: [], nextCursor: null, unread: 0, total: 0 });
    }
    // Sino da topbar: os mesmos fatos que o servidor monta (DashboardModel.alertasFacts).
    if (url === '/api/alertas') {
      const dash = /** @type {any} */ (dashData);
      return _json(res, 200, {
        ok: true,
        ...require('../../web/dashboard-model.js').alertasFacts({
          creditEnd: fixtureSet.horizonte.creditEnd,
          accounts: dash.spending?.accounts,
          profiles: dash.financialProfiles,
          revolving: dash.revolvingCards,
          pendencias: fixtureSet.horizonte.pendencias,
          uncategorized: dash.spending?.unplanned?.uncategorized,
          month: `${FIXED_NOW.getFullYear()}-${String(FIXED_NOW.getMonth() + 1).padStart(2, '0')}`,
        }),
        generatedAt: FIXED_NOW.toISOString(),
      });
    }
    if (url === '/api/plano') {
      const future = fixtureSet.futureMonths[new URLSearchParams(req.url.split('?')[1] || '').get('month')];
      return _json(res, 200, future ? future.plano : { ok: true, ...fixtureSet.plano });
    }
    if (url === '/api/uncategorized-suggestions') return _json(res, 200, { ok: true, ...fixtureSet.uncategorizedReview });
    if (url === '/api/categories') {
      return _json(res, 200, { ok: true, categories: fixtureSet.uncategorizedReview.categories });
    }
    // Catálogo de tags para os chips/filtros: as fixtures sintéticas não têm
    // tags cadastradas; a tela segue com as observadas nas notas.
    if (url === '/api/tags') return _json(res, 200, { ok: true, tags: [] });
    if (url === '/api/mes') {
      const future = fixtureSet.futureMonths[new URLSearchParams(req.url.split('?')[1] || '').get('month')];
      return _json(res, 200, future ? future.mes : fixtureSet.relatorios);
    }
    if (url === '/api/relatorios/historico') return _json(res, 200, fixtureSet.relatoriosHistorico);
    if (url === '/api/tags/cadastro') {
      const tags = buildTagsFixture('cheio').catalogo.tags.filter(tag => tag.registered);
      return _json(res, 200, { ok: true, tags });
    }
    if (url === '/api/tags') return _json(res, 200, buildTagsFixture('cheio').catalogo);
    if (url === '/api/tags/resumo') {
      const tag = new URLSearchParams(req.url.split('?')[1] || '').get('tag') || '';
      return _json(res, 200, buildTagsFixture('cheio').resumo(tag));
    }
    if (url === '/api/insights/finais-de-semana') return _json(res, 200, transform(buildWeekendFixture(FIXED_NOW)));
    if (url === '/api/insights/custo-do-dinheiro') return _json(res, 200, transform(buildMoneyCostFixture(FIXED_NOW)));
    if (url === '/api/insights/recorrencias') return _json(res, 200, transform(buildRecurringFixture(FIXED_NOW)));
    if (url === '/api/insights/fora-do-padrao') return _json(res, 200, transform(buildOutliersFixture(FIXED_NOW)));
    if (url === '/api/insights/dias-sem-gasto') return _json(res, 200, transform(buildSpendFreeFixture(FIXED_NOW)));
    if (url === '/api/insights/divida-ou-reserva') return _json(res, 200, transform(buildDebtReserveFixture(FIXED_NOW)));
    if (url === '/api/mercado')      return _json(res, 200, fixtureSet.mercado);
    if (url === '/api/agendamentos') return _json(res, 200, transform(buildAgendamentosFixture(FIXED_NOW)));
    if (url === '/api/holerite') return _json(res, 200, { ok: true, ...transform(buildHoleriteFixture(HOLERITE_VOLUME)) });
    if (url === '/api/health')               return _json(res, 200, { ok: true, version: appVersion, db: true });
    // O lote do aparelho sai ao esconder a página; aceito e descartado, como o daemon faz ao gravar.
    if (url === '/api/telemetry' && req.method === 'POST') return _json(res, 200, { ok: true });
    if (url === '/api/bootstrap') {
      const { version, build, localization, sarcasmo } = healthData;
      return _json(res, 200, { version, build, localization, sarcasmo });
    }
    if (url === '/api/diagnostics')          return _json(res, 200, healthData);
    if (url.startsWith('/api/logs'))         return _json(res, 200, buildLogsFixture());
    if (url === '/api/month-range')          return _json(res, 200, { ok: true, ...monthRangeData });
    if (url === '/api/contas') {
      const qs = new URLSearchParams(req.url.split('?')[1] || '');
      const payload = qs.get('month') === '2026-05' ? fixtureSet.contasHistorico : fixtureSet.contas;
      return _json(res, 200, { ok: true, ...payload });
    }
    if (url === '/api/transacoes') {
      const qs = new URLSearchParams(req.url.split('?')[1] || '');
      const month = qs.get('month');
      const payload = fixtureSet.transacoesByMonth[month] || {
        transactions: [],
        reviewCounts: null,
      };
      if (qs.get('recent') === '1') {
        return _json(res, 200, { ok: true, currentMonth: month,
          transactions: recentTransactions(payload.transactions, month,
            FIXED_NOW.toISOString().slice(0, 10)) });
      }
      return _json(res, 200, { ok: true, ...payload });
    }
    if (url === '/api/payee-suggestions') return _json(res, 200, { ok: true, ...fixtureSet.payeeReview });
    if (url === '/api/import-rules/status') return _json(res, 200, importRulesStatus);
    // Transações consulta o estado da integração para decidir se mostra o aviso
    // de conciliação. No harness ela nasce desligada: sem aviso, sem 404.
    if (url === '/api/integrations/mercado-livre/status' || url === '/api/integrations/amazon/status') {
      return _json(res, 200, { ok: true, enabled: false, connected: false });
    }
    if (url === '/api/import-rules/applications') return _json(res, 200, { ok: true, applications: [], limit: 100, offset: 0 });
    if (url === '/api/import-rules/proposals/queue') {
      const proposals = importRuleProposals.map(row => {
        const { presentation, evidence } = importRuleDetails.get(row.id);
        return { ...row, presentation, conflictLabels: {}, hasSamples: Boolean(evidence.positive.length || evidence.contradictory.length) };
      });
      return _json(res, 200, { ok: true, snapshotRevision: 'demo', status: importRulesStatus, proposals, skippedIds: [] });
    }
    const sampleMatch = /^\/api\/import-rules\/proposals\/([^/]+)\/samples$/.exec(url);
    if (sampleMatch) {
      const id = decodeURIComponent(sampleMatch[1]);
      const detail = importRuleDetails.get(id);
      if (!detail) return _json(res, 404, { ok: false, error: 'not_found' });
      const version = Number(new URLSearchParams(req.url.split('?')[1]).get('version'));
      if (version !== detail.proposal.version) return _json(res, 409, { ok: false, error: 'proposal_stale' });
      return _json(res, 200, { ok: true, id, version, snapshotRevision: 'demo', evidence: detail.evidence });
    }
    if (url === '/api/import-rules/proposals') {
      const qs = new URLSearchParams(req.url.split('?')[1] || '');
      const rows = importRuleProposals.filter(proposal =>
        (!qs.get('status') || proposal.status === qs.get('status')) &&
        (!qs.get('confidence') || proposal.confidence === qs.get('confidence')));
      return _json(res, 200, { ok: true, proposals: rows, limit: 100, offset: Number(qs.get('offset') || 0) });
    }
    if (url === '/api/import-rules/proposals/details') {
      const qs = new URLSearchParams(req.url.split('?')[1] || '');
      const details = (qs.get('ids') || '').split(',').filter(Boolean).map(id => {
        const detail = importRuleDetails.get(id);
        return detail ? { id, ok: true, ...detail } : { id, ok: false, error: 'not_found' };
      });
      return _json(res, 200, { ok: true, details });
    }
    // Web Push: sem chave VAPID nem PushManager no Chromium headless, o card da
    // Sobre renderiza o estado "desligado no servidor" — determinístico para o
    // screenshot e sem pedir permissão de notificação.
    if (url.startsWith('/api/push/config'))
      return _json(res, 200, { ok: true, enabled: false, publicKey: '', subscribed: false });
    if (url === '/api/forecast') {
      const qs = new URLSearchParams(req.url.split('?')[1] || '');
      const payload = qs.get('mode') === 'envelope'
        ? forecastWebDataEnvelope
        : (qs.get('coverage') === 'full' ? forecastWebDataFull : forecastWebData);
      return _json(res, 200, { ok: true, ...payload });
    }

    // Static assets — mirrors daemon/http.js's /static/* lookup into _STATIC_MAP.
    if (url.startsWith('/static/')) {
      const name = url.slice('/static/'.length);
      const entry = _STATIC_MAP[name];
      if (!entry) { console.log(`  ⚠️  fake server 404: ${url}`); res.writeHead(404); res.end(); return; }
      return _serveFile(res, entry[1], entry[0], entry[2]);
    }

    // Pages — assembled via chrome builder (same as daemon/http.js _page).
    // O boot compara os metadados com /api/bootstrap, como na saída do daemon.
    const pageKey = url === '/' ? 'dashboard' : url.slice(1);
    if (chrome.PAGES[pageKey]) {
      const p = chrome.PAGES[pageKey];
      const html = chrome.renderChrome({
        ...p,
        pageKey,
        content: chrome.readContent(pageKey, healthData.abServerUrl),
        actualBudgetUrl: healthData.abServerUrl,
        context,
      })
        .replace('__APP_VERSION__', appVersion)
        .replace('__APP_BUILD__', appVersion);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    console.log(`  ⚠️  fake server 404: ${url}`);
    res.writeHead(404);
    res.end();
  });
}

// ─── 1. Morning Briefing ─────────────────────────────────────────────────────

async function generateMorning(browser) {
  console.log('📧 Morning briefing...');
  const page = await browser.newPage();
  await page.setViewportSize({ width: 700, height: 100 });

  const document = buildMorningBriefingDocument(publicFixtures.morning, theme, { context: LOCALE_CONTEXT });
  await page.setContent(document.html, { waitUntil: 'networkidle' });
  await emailScreenshot(page, 'morning');
  await page.close();
}

// ─── 2. Daily Report ─────────────────────────────────────────────────────────

async function generateDaily(browser) {
  console.log('📧 Daily report...');
  const page = await browser.newPage();
  await page.setViewportSize({ width: 700, height: 100 });

  const document = buildPeriodEmailDocument({
    data: publicFixtures.daily,
    theme,
    variant:   'daily',
    context:   LOCALE_CONTEXT,
  });

  await page.setContent(document.html, { waitUntil: 'networkidle' });
  await emailScreenshot(page, 'daily');
  await page.close();
}

// ─── 3. Weekly Report ────────────────────────────────────────────────────────

async function generateWeekly(browser) {
  console.log('📧 Weekly report...');
  const page = await browser.newPage();
  await page.setViewportSize({ width: 700, height: 100 });

  const document = buildPeriodEmailDocument({
    data: { ...publicFixtures.weekly, reading: READINGS[LOCALE].weekly },
    theme,
    variant:       'weekly',
    context:       LOCALE_CONTEXT,
  });

  await page.setContent(document.html, { waitUntil: 'networkidle' });
  await emailScreenshot(page, 'weekly');
  await page.close();
}

// ─── 4. Executive Report ─────────────────────────────────────────────────────

async function generateExecutive(browser) {
  console.log('📧 Executive report...');
  const page = await browser.newPage();
  await page.setViewportSize({ width: 700, height: 100 });

  const document = buildExecutiveEmailDocument(
    { ...publicFixtures.executive, reading: READINGS[LOCALE].executive },
    theme,
    { context: LOCALE_CONTEXT },
  );
  await page.setContent(document.html, { waitUntil: 'networkidle' });
  await emailScreenshot(page, 'executive');
  await page.close();
}

// ─── 5. Big 4 Report ─────────────────────────────────────────────────────────

async function generateBig4(browser) {
  console.log('📧 Big 4 report...');
  const page = await browser.newPage();
  await page.setViewportSize({ width: 700, height: 100 });

  const charts = await generateBig4ChartImages(publicFixtures.big4, theme, LOCALE_CONTEXT);

  const document = buildBig4ReportDocument(publicFixtures.big4, charts, theme, { context: LOCALE_CONTEXT });
  await page.setContent(document.html, { waitUntil: 'networkidle' });
  await emailScreenshot(page, 'big4');
  await page.close();
}

// ─── 6. Orçado vs Realizado (monthly-spending) ───────────────────────────────

async function generateMonthlySpending(browser) {
  console.log('📧 Orçado vs Realizado...');
  const page = await browser.newPage();
  await page.setViewportSize({ width: 700, height: 100 });

  const document = buildMonthlySpendingDocument(publicFixtures.dashboard, theme, { context: LOCALE_CONTEXT });
  await page.setContent(document.html, { waitUntil: 'networkidle' });
  await emailScreenshot(page, 'monthly-spending');
  await page.close();
}

// ─── 7. Orçamento e projeção ─────────────────────────────────────────────────

async function generateBudgetForecast(browser) {
  console.log('📧 Orçamento e projeção...');
  const page = await browser.newPage();
  await page.setViewportSize({ width: 700, height: 100 });

  const document = buildBudgetForecastDocument(publicFixtures.forecast, theme, { context: LOCALE_CONTEXT });
  await page.setContent(document.html, { waitUntil: 'networkidle' });
  await emailScreenshot(page, 'budget-forecast');
  await page.close();
}

// ─── Páginas web (desktop + mobile) ──────────────────────────────────────────

// UA de iPhone para as capturas mobile. Não é cosmético: a página Sobre só
// monta o card de notificações em celular (web/sobre.js `_isMobilePlatform`),
// então com o UA padrão do Chromium a captura "no iPhone" mostraria uma tela
// que o iPhone não tem.
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// O iPadOS 13+ se anuncia como Mac; o toque (`maxTouchPoints`) é o que o separa
// do desktop — mesma leitura de web/sobre.js. Com `hasTouch` a página vê
// `any-pointer: coarse`, e o retrato nasce com a sidebar recolhida (web/boot.js).
const IPAD_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/18.0 Safari/605.1.15';

/** @param {any} browser @param {{width:number,height:number}} viewport
 * @param {number} [deviceScaleFactor] @param {'ipad'} [device] */
async function _openPage(browser, viewport, deviceScaleFactor, device) {
  const isMobile = viewport.width === IPHONE_VIEWPORT.width;
  const touch = isMobile ? { userAgent: IPHONE_UA, hasTouch: true, isMobile: true }
    : device === 'ipad' ? { userAgent: IPAD_UA, hasTouch: true, isMobile: true }
    : {};
  const page = await browser.newPage({
    ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
    ...touch,
  });
  // Erros silenciosos do browser já produziram screenshot com gráfico vazio —
  // qualquer pageerror/console.error precisa aparecer no log do gerador.
  page.on('pageerror', (err) => console.log(`  ⚠️  pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(`  ⚠️  console.error: ${msg.text()}`);
  });
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: 'dark' });
  // install (não setFixedTime): fixa o instante inicial mas deixa Date/timers/
  // rAF seguirem correndo dali — setFixedTime congela Date.now() para sempre,
  // o que trava a animação dos gráficos Chart.js (usam Date.now() no easing).
  await page.clock.install({ time: FIXED_NOW });
  return page;
}

async function _loadPage(page, baseUrl, pagePath, waitSelector, waitMs, prepare) {
  await page.goto(`${baseUrl}${pagePath}`, { waitUntil: 'networkidle', timeout: 15000 });
  await page.waitForSelector(waitSelector, { state: 'visible', timeout: 8000 });
  await page.waitForTimeout(waitMs);
  if (prepare) {
    await prepare(page);
    await page.waitForTimeout(400);
  }
  // Chart criado enquanto o container ainda está `hidden` pode perder o passe
  // de resize sob clock fake e ficar 0×0 (visto no saldo acumulado do
  // forecast) — força resize explícito em qualquer chart colapsado.
  // A checagem é nas DUAS dimensões: o Patrimônio de Relatórios colapsava só na
  // largura (`style.width:0px`) enquanto o CSS mantinha `clientHeight` em 200,
  // então uma guarda só de altura saía cedo e o card ia vazio para o README.
  await page.evaluate(() => {
    if (!(/** @type {any} */ (window)).Chart) return;
    const h = window.innerWidth <= 480 ? 180 : 200;
    document.querySelectorAll('canvas').forEach((cv) => {
      const chart = (/** @type {any} */ (window)).Chart.getChart(cv);
      if (!chart || (cv.clientWidth > 8 && cv.clientHeight > 8)) return;
      const w = cv.parentElement.clientWidth || cv.parentElement.parentElement.clientWidth;
      chart.resize(w, cv.clientHeight > 8 ? cv.clientHeight : h);
    });
  });
  await page.waitForTimeout(250);
}

/** Página desktop: mesma viewport serve para PNG e JPEG, uma única navegação. */
async function generateDesktopPage(browser, baseUrl, { path: pagePath, waitSelector, waitMs = 1200, baseName, prepare = undefined, clipSelector = undefined }) {
  console.log(`🌐 ${baseName} web...`);
  const page = await _openPage(browser, DESKTOP_VIEWPORT);
  await _loadPage(page, baseUrl, pagePath, waitSelector, waitMs, prepare);
  // `clipSelector` captura o ELEMENTO, não o viewport. Quem quer um bloco
  // específico não pode depender de rolar a página até ele: quando o cabeçalho
  // substituiu o hero a página encurtou, o documento passou a acabar antes do
  // fim da rolagem e o alvo saiu com 60% de viewport vazio embaixo e uma linha
  // cortada em cima. Capturar o elemento é imune à altura da página.
  await (clipSelector ? elementScreenshot(page, clipSelector, baseName) : fullPageScreenshot(page, baseName));
  await page.close();
}

/** Página mobile: README mantém 3x; a cópia JPEG do site é recapturada a
 * 2x (arquivo menor) — navegação separada por causa do devicePixelRatio. */
async function generateMobilePage(browser, baseUrl, { path: pagePath, waitSelector, waitMs = 1200, baseName, prepare = undefined }) {
  console.log(`📱 ${baseName} mobile...`);
  const png = await _openPage(browser, IPHONE_VIEWPORT, 3);
  await _loadPage(png, baseUrl, pagePath, waitSelector, waitMs, prepare);
  await _writeShot(await png.screenshot({ type: 'png', fullPage: false }), OUTPUT_DIR, `mobile-${baseName}.png`);
  await png.close();

  const jpg = await _openPage(browser, IPHONE_VIEWPORT, 2);
  await _loadPage(jpg, baseUrl, pagePath, waitSelector, waitMs, prepare);
  await _writeShot(await jpg.screenshot({ type: 'jpeg', quality: 85, fullPage: false }), SITE_SHOTS_DIR, `mobile-${baseName}.jpg`);
  await jpg.close();
}

/** Página no iPad Pro 11" (M4): só a cópia JPEG do site, em pontos (1x) — a
 * moldura da landing mostra a tela com no máximo ~640px de largura, então
 * 1210px já é retina e o arquivo fica leve. O README não usa estas capturas. */
async function generateTabletPage(browser, baseUrl, { path: pagePath, waitSelector, waitMs = 1200, baseName, orientation }) {
  console.log(`📲 ${baseName} iPad ${orientation}...`);
  const page = await _openPage(browser, IPAD_ORIENTATIONS[orientation], 1, 'ipad');
  await _loadPage(page, baseUrl, pagePath, waitSelector, waitMs, undefined);
  await _writeShot(await page.screenshot({ type: 'jpeg', quality: 85, fullPage: false }), SITE_SHOTS_DIR, `ipad-${baseName}-${orientation}.jpg`);
  await page.close();
}

/** Recorte de um bloco só para o site, a 2x: a landing mostra o card em
 * destaque, maior que a fatia dele numa captura de tela inteira. O README não
 * usa estes recortes, então nada vai para `assets/screenshots/`. */
async function generateSiteClip(browser, baseUrl, { path: pagePath, waitSelector, waitMs = 1200, baseName, prepare, clipSelector }) {
  console.log(`✂️  ${baseName} recorte do site...`);
  const page = await _openPage(browser, DESKTOP_VIEWPORT, 2);
  await _loadPage(page, baseUrl, pagePath, waitSelector, waitMs, prepare);
  const el = page.locator(clipSelector);
  await el.waitFor({ state: 'visible', timeout: 8000 });
  await _writeShot(await el.screenshot({ type: 'jpeg', quality: 85 }), SITE_SHOTS_DIR, `${baseName}.jpg`);
  await page.close();
}

/** Alterna o card de Despesas para o modo Fluxo (Sankey do dinheiro). */
async function _showMoneyFlow(page) {
  await page.locator('.dash-dest-card .dash-dest-toggle').click();
  await page.locator('.dash-dest-card[data-dest-view="flow"]').waitFor();
}

/** Simula `navigator.onLine === false` + evento `offline` — o mesmo gatilho que
 * `initOfflineIndicator` (web/app.js) escuta para mostrar o banner âmbar. */
async function _goOffline(page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    window.dispatchEvent(new Event('offline'));
  });
}

const DESKTOP_TARGETS = [
  { path: '/dashboard',  waitSelector: '#dash-content', baseName: 'dashboard' },
  { path: '/relatorios', waitSelector: '#rel-content', waitMs: 1600, baseName: 'relatorios' },
  { path: '/insights',   waitSelector: '#ins-content', waitMs: 1600, baseName: 'insights' },
  { path: '/mercado',    waitSelector: '#mkt-content', waitMs: 1600, baseName: 'mercado' },
  { path: '/transacoes', waitSelector: '#trx-content', baseName: 'transacoes' },
  { path: '/automacao',  waitSelector: '#ir-content', baseName: 'automacao' },
  // Com favoritas marcadas a página já abre povoada (vista Favoritas).
  { path: '/contas',     waitSelector: '#cnt-content', baseName: 'contas' },
  { path: '/plano',      waitSelector: '#pl-content', waitMs: 1600, baseName: 'plano' },
  { path: '/agendamentos', waitSelector: '#ag-content', baseName: 'agendamentos' },
  { path: '/forecast',   waitSelector: '#fc-content', waitMs: 1600, baseName: 'forecast' },
  { path: '/holerite',   waitSelector: '#hol-content', waitMs: 1600, baseName: 'holerite' },
  // Dashboard já carregado + banner de offline (mesmo gatilho real do PWA).
  { path: '/dashboard',  waitSelector: '#dash-content', baseName: 'offline', prepare: _goOffline },
];

const MOBILE_TARGETS = [
  { path: '/dashboard',  waitSelector: '#dash-content', baseName: 'dashboard' },
  { path: '/relatorios', waitSelector: '#rel-content', waitMs: 1600, baseName: 'relatorios' },
  { path: '/transacoes', waitSelector: '#trx-content', baseName: 'transacoes' },
  { path: '/automacao',  waitSelector: '#ir-content', baseName: 'automacao' },
  { path: '/contas',     waitSelector: '#cnt-content', baseName: 'contas' },
  { path: '/holerite',   waitSelector: '#hol-content', waitMs: 1600, baseName: 'holerite' },
  { path: '/sobre',      waitSelector: '#sb-state', baseName: 'sobre' },
  { path: '/dashboard',  waitSelector: '#dash-content', baseName: 'offline', prepare: _goOffline },
];

// iPad: paisagem com a sidebar inteira (a landing mostra o iPad ao lado do iPhone).
const TABLET_TARGETS = [
  { path: '/dashboard', waitSelector: '#dash-content', baseName: 'dashboard', orientation: 'paisagem' },
];

// Recortes só do site: o Fluxo do dinheiro fica atrás do alternador Grupos | Fluxo.
const SITE_CLIP_TARGETS = [
  { path: '/dashboard', waitSelector: '#dash-content', baseName: 'fluxo-dinheiro', prepare: _showMoneyFlow, clipSelector: '.dash-dest-card' },
];

// ─── Main ─────────────────────────────────────────────────────────────────────

function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(candidate => fs.existsSync(candidate));
  return system ? { headless: true, executablePath: system } : { headless: true };
}

async function main() {
  for (const dir of [OUTPUT_DIR, SITE_SHOTS_DIR, EMAIL_QA_DIR]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  const browser = await chromium.launch(chromiumLaunchOptions());

  const fixtureSet = HOLERITE_FLAG
    ? { ...publicFixtures, routes: { ...publicFixtures.routes, '/api/holerite': { '': { ok: true, ...buildHoleriteFixture(HOLERITE_VOLUME) } } } }
    : publicFixtures;
  const server = createFakeServer(fixtureSet, undefined, LOCALE);
  await new Promise(r => /** @type {any} */ (server).listen(0, '127.0.0.1', r));
  const port = /** @type {any} */ (server.address()).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await generateMorning(browser);
    await generateDaily(browser);
    await generateWeekly(browser);
    await generateExecutive(browser);
    await generateBig4(browser);
    await generateMonthlySpending(browser);
    await generateBudgetForecast(browser);
    for (const target of DESKTOP_TARGETS) await generateDesktopPage(browser, baseUrl, target);
    for (const target of MOBILE_TARGETS)  await generateMobilePage(browser, baseUrl, target);
    for (const target of TABLET_TARGETS)  await generateTabletPage(browser, baseUrl, target);
    for (const target of SITE_CLIP_TARGETS) await generateSiteClip(browser, baseUrl, target);
    const missing = [...SITE_SHOTS_USED].filter(name => !_written[SITE_SHOTS_DIR].has(name));
    if (missing.length) {
      throw new Error(`${path.relative(process.cwd(), LOCALES[LOCALE].siteIndex)} referencia capturas que nenhum alvo gerou: ${missing.join(', ')}`);
    }
    _pruneStale(OUTPUT_DIR);
    _pruneStale(SITE_SHOTS_DIR);
    console.log(`\n✅ Todos os screenshots ${LOCALE} gerados em ${path.relative(process.cwd(), OUTPUT_DIR)}/ e ${path.relative(process.cwd(), SITE_SHOTS_DIR)}/`);
  } finally {
    server.close();
    await browser.close();
  }
}

module.exports = { createFakeServer };

if (require.main === module) main().catch(e => {
  console.error('Erro:', e);
  process.exit(1);
});
