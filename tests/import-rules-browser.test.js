'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const {
  addAppCss,
  ROOT, chromiumLaunchOptions, installSharedFormatters, installDomStubs, loadWebScripts, assertNoOverflow, installLocale,
} = require('./_web-harness.js');

const STATUS = {
  ok: true,
  job: null,
  lastRun: { status: 'completed', startedAt: '2026-08-21T12:00:00.000Z', completedAt: '2026-08-21T12:00:02.400Z', transactionCount: 18, snapshotHash: '0123456789abcdef' },
  lastSuccessfulRun: { status: 'completed', startedAt: '2026-08-21T12:00:00.000Z', completedAt: '2026-08-21T12:00:02.400Z', transactionCount: 18, snapshotHash: '0123456789abcdef' },
  proposalCounts: { new: 3, conflict: 1 },
  proposalCountsByConfidence: { new: { high: 1, medium: 1, low: 1 }, conflict: { low: 1 } },
};

const LOW_ONLY_STATUS = {
  ...STATUS,
  proposalCountsByConfidence: { new: { high: 0, medium: 0, low: 3 }, conflict: { low: 1 } },
};

const PROPOSALS = [
  {
    id: 'pre-uber', kind: 'pre', confidence: 'high', status: 'new',
    metrics: { occurrences: 4, positiveCount: 4, contradictoryCount: 0, onBudgetMatches: 5, offBudgetExposure: 0, scheduleMatches: 0 },
    conflicts: [],
  },
  {
    id: 'regular-ifood', kind: 'regular', confidence: 'medium', status: 'new',
    metrics: { occurrences: 3, positiveCount: 2, aiPositiveCount: 2, contradictoryCount: 1, onBudgetMatches: 4, offBudgetExposure: 0, scheduleMatches: 0 },
    conflicts: [],
  },
  {
    id: 'regular-low', kind: 'regular', confidence: 'low', status: 'new',
    metrics: { occurrences: 1, positiveCount: 1, contradictoryCount: 0, onBudgetMatches: 1, offBudgetExposure: 0, scheduleMatches: 0 },
    conflicts: [],
  },
  {
    id: 'conflict-1', kind: 'regular', confidence: 'low', status: 'conflict',
    metrics: { occurrences: 3, positiveCount: 2, contradictoryCount: 1, onBudgetMatches: 3, offBudgetExposure: 0, hasBlockingConflict: true },
    conflicts: [{ code: 'overlap', entityId: 'rule-7', blocking: true }],
  },
];

const DETAILS = {
  'pre-uber': {
    rule: { stage: 'pre', conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: true },
      { field: 'notes', op: 'contains', value: 'DL*UBER <script>alert(1)</script>' },
    ], actions: [{ field: 'payee', op: 'set', value: 'p-uber' }] },
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' }, { field: 'notes', op: 'contains', label: 'DL*UBER <script>alert(1)</script>' }],
      actions: [{ field: 'payee', op: 'set', valueId: 'p-uber', label: 'Uber' }],
      facets: { accounts: ['Cartão', 'Conta secundária'], categories: [], payees: ['Uber'] },
    },
    evidence: { positive: [{ id: 'tx-1', date: 20260820, account_name: 'Cartão', amount: -3200 }], contradictory: [] },
  },
  'regular-ifood': {
    rule: { stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: true },
      { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'p1' },
    ], actions: [{ field: 'category', op: 'set', value: 'c-food' }] },
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' }, { field: 'category', op: 'is', label: 'Sem categoria' }, { field: 'payee', op: 'is', valueId: 'p1', label: 'iFood' }],
      actions: [{ field: 'category', op: 'set', valueId: 'c-food', label: 'Restaurantes' }],
      facets: { accounts: ['Conta', 'Poupança'], categories: ['Restaurantes'], payees: ['iFood'] },
    },
    evidence: { positive: [{ id: 'tx-2', date: 20260819, account_name: 'Conta', amount: -4500, category: 'Restaurantes' }], contradictory: [{ id: 'tx-3', date: 20260818, account_name: 'Conta', amount: -1800, category: 'Transporte', importedPayee: 'Pedido <script>alert(1)</script>' }] },
  },
  'regular-low': {
    rule: { stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: true }, { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'p-market' },
    ], actions: [{ field: 'category', op: 'set', value: 'c-market' }] },
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' }, { field: 'category', op: 'is', label: 'Sem categoria' }, { field: 'payee', op: 'is', valueId: 'p-market', label: 'Mercado raro' }],
      actions: [{ field: 'category', op: 'set', valueId: 'c-market', label: 'Mercado' }],
      facets: { accounts: ['Conta'], categories: ['Mercado'], payees: ['Mercado raro'] },
    },
    evidence: { positive: [], contradictory: [] },
  },
  'conflict-1': {
    rule: { stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: true }, { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'p-conflict' },
    ], actions: [{ field: 'category', op: 'set', value: 'c-other' }] },
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' }, { field: 'category', op: 'is', label: 'Sem categoria' }, { field: 'payee', op: 'is', valueId: 'p-conflict', label: 'Conflito' }],
      actions: [{ field: 'category', op: 'set', valueId: 'c-other', label: 'Outra' }],
      facets: { accounts: ['Conta'], categories: ['Outra'], payees: ['Conflito'] },
    },
    evidence: { positive: [], contradictory: [] },
  },
};

const LOW_ONLY_PROPOSALS = Array.from({ length: 3 }, (_, index) => ({
  ...PROPOSALS.find(item => item.id === 'regular-low'), id: `regular-low-${index + 1}`,
}));

test('conflito de agendamento preserva os rótulos dos detalhes até o cartão', async () => {
  const proposal = { ...PROPOSALS.find(item => item.id === 'conflict-1'),
    conflicts: [{ code: 'schedule', entityId: 's-1', relatedEntityId: 'c-1', blocking: true }] };
  await withPage(async page => {
    await page.click('#ir-tab-conflicts');
    const warning = page.locator('.ir-conflicts');
    await warning.waitFor();
    const text = await warning.innerText();
    assert.match(text, /Renegociação Cartão/);
    assert.match(text, /Categoria do agendamento: “Prestações”/);
    assert.match(text, /Revise esse agendamento no Actual/);
  }, { proposals: [proposal], details: { 'conflict-1': {
    ...DETAILS['conflict-1'], conflictLabels: { 's-1': 'Renegociação Cartão', 'c-1': 'Prestações' },
  } } });
});
const LOW_ONLY_DETAILS = Object.fromEntries(LOW_ONLY_PROPOSALS.map(item => [item.id, DETAILS['regular-low']]));

const APPLICATIONS = [
  { id: 'app-completed', status: 'completed', rollbackable: true, proposalIds: ['pre-uber', 'regular-ifood'], ruleCounts: { pre: 1, regular: 1 }, backupSha256: 'a'.repeat(64), manifestAvailable: true, startedAt: '2026-08-21T13:00:00.000Z', completedAt: '2026-08-21T13:01:00.000Z', error: null },
  { id: 'app-failed', status: 'failed', proposalIds: ['regular-low'], backupSha256: 'b'.repeat(64), manifestAvailable: false, startedAt: '2026-08-21T12:00:00.000Z', completedAt: '2026-08-21T12:01:00.000Z', error: { code: 'operation_failed', message: 'Falha operacional.' } },
  { id: 'app-rolled', status: 'rolled_back', proposalIds: ['pre-old'], backupSha256: 'c'.repeat(64), manifestAvailable: true, startedAt: '2026-08-20T12:00:00.000Z', completedAt: '2026-08-20T12:01:00.000Z', error: null },
  { id: 'app-rollback-failed', status: 'rollback_failed', proposalIds: ['regular-old'], backupSha256: 'd'.repeat(64), manifestAvailable: true, startedAt: '2026-08-19T12:00:00.000Z', completedAt: '2026-08-19T12:01:00.000Z', error: { code: 'operation_failed', message: 'Falha operacional.' } },
];

async function render(page, options = {}) {
  await page.route('**/static/fonts/*.woff2', route => route.fulfill({
    path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)), contentType: 'font/woff2',
  }));
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'automacao.html'), 'utf8');
  const { localizeTemplate } = require('../lib/localized-template.js');
  const { createLocaleContext } = require('../lib/i18n.js');
  const html = localizeTemplate(partial, createLocaleContext('pt-BR'));
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><base href="http://actual.test/"><main class="db-main" id="root">${html}</main>`);
  await addAppCss(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
  await installLocale(page, 'pt-BR');
  await installSharedFormatters(page);
  await installDomStubs(page);
  await page.evaluate(({ status, integrity, proposals, details, applications, fail, failHistory, failDetailIds, applyConflict, detailsBusy, repairPreview, repairPost }) => {
    const w = /** @type {any} */ (window);
    w.__requests = [];
    w.initPullToRefresh = (_root, callback) => { w.__refresh = callback; };
    w.__failHistory = failHistory;
    w.__repairPreview = repairPreview;
    w.__repairPost = repairPost;
    w.__detailsBusy = detailsBusy;
    w.__loadFailures = {};
    w.__queueOverride = null;
    w.__revision = 'snapshot-1';
    w.__sampleReplies = [];
    w.__sampleAborts = 0;
    w.__sampleReleases = [];
    w.__status = status;
    w.__confirmations = [];
    w.__confirmResults = [true, true];
    w.__toasts = [];
    w.__applications = applications;
    w.__proposals = proposals;
    w.__holdNames = [];
    w.__releases = {};
    w.__failDetailIds = failDetailIds || [];
    const maybeHold = (name, signal) => {
      if (!w.__holdNames.includes(name)) return Promise.resolve();
      return new Promise(resolve => {
        const finish = () => { delete w.__releases[name]; resolve(); };
        w.__releases[name] = finish;
        signal?.addEventListener('abort', finish, { once: true });
      });
    };
    w.__release = name => w.__releases[name]?.();
    w.showToast = (message, type) => w.__toasts.push({ message, type });
    w.confirmDialog = async options => {
      w.__confirmations.push(options);
      await maybeHold('confirm');
      return w.__confirmResults.shift() !== false;
    };
    const requestData = async (url, init = {}, transport = 'unknown') => {
      w.__requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, transport, cache: init.cache || null });
      if (fail) throw new Error('indisponível');
      if (w.__failHistory && String(url).includes('/applications') && (init.method || 'GET') !== 'POST') throw new Error('history_down');
      if ((init.method || 'GET') === 'POST') await maybeHold('post', init.signal);
      if (String(url).includes('/proposals/') && !String(url).endsWith('/proposals')) await maybeHold('detail', init.signal);
      const parsedUrl = new URL(String(url), 'http://actual.test');
      const tab = parsedUrl.pathname.endsWith('/queue') ? 'proposals'
        : parsedUrl.pathname.endsWith('/import-integrity/status') ? 'integrity'
        : parsedUrl.pathname.endsWith('/applications') ? 'history'
        : parsedUrl.searchParams.get('status') === 'conflict' ? 'conflicts' : null;
      if (tab === 'proposals') await maybeHold('queue', init.signal);
      if (tab && w.__loadFailures[tab]) return { ok: false, error: w.__loadFailures[tab] };
      if (tab === 'proposals') {
        if (w.__detailsBusy) return { ok: false, error: 'sdk_busy' };
        if (w.__queueOverride) return w.__queueOverride;
        const counts = { high: 0, medium: 0, low: 0 };
        const rows = w.__proposals.filter(row => row.status === 'new');
        const proposals = [];
        const skippedIds = [];
        for (const row of rows) {
          counts[row.confidence]++;
          if (w.__failDetailIds.includes(row.id)) { skippedIds.push(row.id); continue; }
          const detail = details[row.id] || {};
          proposals.push({
            semanticKey: row.id, version: 1, ...row,
            presentation: detail.presentation || { conditions: [], actions: [], facets: { accounts: [], categories: [], payees: [] } },
            conflictLabels: detail.conflictLabels || {},
            hasSamples: Boolean(detail.evidence?.positive.length || detail.evidence?.contradictory.length),
          });
        }
        return {
          ok: true, snapshotRevision: w.__revision, proposals, skippedIds,
          status: { ...w.__status, proposalCounts: { ...w.__status.proposalCounts, new: rows.length },
            proposalCountsByConfidence: { ...w.__status.proposalCountsByConfidence, new: counts } },
        };
      }
      if (parsedUrl.pathname.endsWith('/samples')) {
        const id = decodeURIComponent(parsedUrl.pathname.split('/').at(-2));
        const response = { ok: true, id, version: Number(parsedUrl.searchParams.get('version')),
          snapshotRevision: w.__revision, evidence: details[id]?.evidence || { positive: [], contradictory: [] } };
        const reply = w.__sampleReplies.shift();
        if (!reply?.hold) return { ...response, ...reply };
        return new Promise(resolve => {
          init.signal?.addEventListener('abort', () => { w.__sampleAborts++; }, { once: true });
          w.__sampleReleases.push(overrides => resolve({ ...response, ...overrides }));
        });
      }
      if (tab === 'integrity') return integrity || { ok: true, status: 'ok', anomalies: [] };
      if (String(url).includes('/import-integrity/incidents/') && String(url).endsWith('/repair')) {
        return w.__repairPost || { ok: false, status: 'failed', code: 'repair_failed' };
      }
      if (String(url).includes('/import-integrity/incidents/')) {
        return w.__repairPreview || { ok: true, fingerprint: 'fp', checks: [], preview: null };
      }
      if (String(url).endsWith('/status')) return w.__status;
      if (/\/(apply|reject)$/.test(String(url)) && (init.method || 'GET') === 'POST') {
        const action = String(url).split('/').pop();
        const ids = JSON.parse(init.body).proposalIds;
        w.__proposals = w.__proposals.map(item => ids.includes(item.id) ? { ...item, status: action === 'apply' ? 'applied' : 'rejected' } : item);
        return { ok: true, proposals: [] };
      }
      if (String(url).includes('/applications') && (init.method || 'GET') === 'POST') {
        const id = decodeURIComponent(String(url).split('/').at(-2));
        w.__applications = w.__applications.map(item => item.id === id ? { ...item, status: 'rolled_back', rollbackable: false } : item);
        return { ok: true, application: { id, status: 'rolled_back' } };
      }
      if (String(url).includes('/applications')) {
        await maybeHold('history', init.signal);
        const parsed = new URL(String(url), 'http://actual.test');
        const offset = Number(parsed.searchParams.get('offset') || 0);
        const limit = Number(parsed.searchParams.get('limit') || 100);
        return { ok: true, applications: w.__applications.slice(offset, offset + limit) };
      }
      if (String(url).includes('/proposals/details')) {
        const ids = (new URL(String(url), 'http://actual.test').searchParams.get('ids') || '').split(',');
        return { ok: true, details: ids.map(id => (w.__failDetailIds.includes(id)
          ? { id, ok: false, error: 'proposal_stale' }
          : { id, ok: true, proposal: w.__proposals.find(item => item.id === id), ...details[id] })) };
      }
      if (String(url).includes('/proposals')) {
        const parsed = new URL(String(url), 'http://actual.test');
        const statusFilter = parsed.searchParams.get('status');
        const confidence = parsed.searchParams.get('confidence');
        const offset = Number(parsed.searchParams.get('offset') || 0);
        const limit = Number(parsed.searchParams.get('limit') || 100);
        const filtered = w.__proposals.filter(item => (!statusFilter || item.status === statusFilter) && (!confidence || item.confidence === confidence));
        return { ok: true, proposals: filtered.slice(offset, offset + limit) };
      }
      return { ok: true, application: { id: 'app-1', status: 'completed' } };
    };
    w.cachedFetch = async (url, init = {}) => ({ data: await requestData(url, init, 'cachedFetch'), fromCache: false });
    w.fetch = async (url, init = {}) => {
      if (applyConflict && String(url).endsWith('/apply') && (init.method || 'GET') === 'POST') {
        return {
          ok: false, status: 409, json: async () => ({
            ok: false, error: 'conflict', code: 'APPLICATION_CONFLICT',
            applicationId: applyConflict, applicationStatus: 'rollback_failed',
          }),
        };
      }
      const data = await requestData(url, init, 'fetch');
      return { ok: true, status: 200, json: async () => data };
    };
  }, {
    status: options.status || STATUS, integrity: options.integrity || null, proposals: options.proposals || PROPOSALS,
    details: options.details || DETAILS, applications: options.applications || APPLICATIONS,
    fail: options.fail || false, failHistory: options.failHistory || false,
    failDetailIds: options.failDetailIds || [],
    applyConflict: options.applyConflict || null, detailsBusy: options.detailsBusy || false,
    repairPreview: options.repairPreview || null, repairPost: options.repairPost || null,
  });
  // alerts-refresh.js é o ponto central que avisa o sino depois de uma escrita;
  // sem ele a Automação não teria como disparar `app:alerts-refresh`.
  await loadWebScripts(page, ['lib/alerts-refresh.js', 'lib/page.js', 'import-rules-model.js', 'import-rules.js']);
  if (options.afterRender) await options.afterRender(page);
  await page.evaluate(() => /** @type {any} */ (window).Pages.automacao.init(document.getElementById('root')));
  if (!options.hold) await page.locator(options.fail ? '#ir-tab-error' : '#ir-content').waitFor({ state: 'visible' });
}

/** Digita na busca e espera o debounce (200 ms) refiltrar a lista. */
async function search(page, text) {
  await page.fill('#ir-query', text);
  // Timer da própria página, agendado depois do debounce: dispara sempre depois dele.
  await page.evaluate(() => new Promise(resolve => { setTimeout(resolve, 300); }));
}

/** @param {(page: import('playwright').Page) => Promise<void>} fn @param {any} [options] */
async function withPage(fn, options) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: options?.viewport || { width: 1280, height: 900 } });
    if (options?.clock) await page.clock.install();
    if (options?.now) await page.clock.setFixedTime(options.now);
    await render(page, options);
    await fn(page);
  } finally { await browser.close(); }
}

test('renderiza resumo, fila padrão sem baixa confiança e texto escapado', async () => {
  await withPage(async page => {
    assert.match(await page.locator('#ir-summary').textContent(), /18 lançamentos no orçamento/);
    assert.match(await page.locator('#ir-summary').textContent(), /2,4 s/);
    assert.match(await page.locator('#ir-summary').textContent(), /2 novas · 1 de baixa confiança/);
    assert.match(await page.locator('#ir-summary').textContent(), /· 1 conflito$/);
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 2);
    assert.equal(await page.locator('#ir-list script').count(), 0, 'texto de regra virou HTML executável');
    assert.match(await page.locator('#ir-list').textContent(), /Favorecido/);
    assert.match(await page.locator('#ir-list').textContent(), /Categoria/);
    assert.doesNotMatch(await page.locator('#ir-list').textContent(), /\bPRE\b|REGULAR|Analytics/, 'jargão de implementação na tela');
    assert.match(await page.locator('#ir-list').textContent(), /4 positivas/);
    assert.match(await page.locator('#ir-list').textContent(), /2 positivas · 2 da IA/);
    assert.equal(await page.getByText('da IA').count(), 1, 'só a proposta com voto da IA diz a origem');
    assert.doesNotMatch(await page.locator('#ir-list').textContent(), /p-uber|\bp1\b|c-food/, 'IDs operacionais não viram rótulos');
    const detailRequests = await page.evaluate(() => /** @type {any} */ (window).__requests
      .filter(request => request.url.includes('/proposals/')));
    assert.ok(detailRequests.length > 0);
    assert.ok(detailRequests.every(request => request.transport === 'fetch' && request.cache === 'no-store'),
      'detalhes com notes/evidências não podem ser persistidos no cache genérico');
    const queueRequests = await page.evaluate(() => /** @type {any} */ (window).__requests
      .filter(request => request.url.includes('/status') || request.url.includes('/proposals?')));
    assert.ok(queueRequests.every(request => request.transport === 'fetch' && request.cache === 'no-store'),
      'status e fila acionável sempre precisam ser frescos');
  });
});

test('explica fila apenas em Analytics e CTA exibe as propostas de baixa confiança', async () => {
  await withPage(async page => {
    assert.match(await page.locator('#ir-summary').textContent(), /0 novas · 3 de baixa confiança/);
    assert.equal(await page.locator('#ir-batch').isVisible(), false, 'fila vazia não mostra a barra de lote');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 0);
    assert.match(await page.locator('#ir-empty').textContent(), /3 novas de baixa confiança/);
    assert.equal(await page.locator('#ir-show-analytics').textContent(), 'Ver propostas de baixa confiança');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__requests
      .filter(request => request.url.includes('confidence=low')).length), 0);

    await page.click('#ir-show-analytics');
    await page.waitForFunction(() => document.querySelectorAll('#ir-list .ir-proposal').length === 3);

    assert.equal(await page.locator('#ir-confidence').inputValue(), 'analytics');
    assert.deepEqual(await requestUrls(page), ['/api/import-rules/proposals/queue']);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'ir-confidence');
  }, { status: LOW_ONLY_STATUS, proposals: LOW_ONLY_PROPOSALS, details: LOW_ONLY_DETAILS });
});

test('voltar a Propostas mantém Analytics selecionado na nova fila', async () => {
  await withPage(async page => {
    await page.selectOption('#ir-confidence', 'analytics');
    await page.waitForFunction(() => document.querySelectorAll('#ir-list .ir-proposal').length === 1);

    await page.click('[data-ir-tab="history"]');
    await page.locator('.ir-application').first().waitFor();
    await page.click('[data-ir-tab="proposals"]');
    await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false'
      && document.querySelectorAll('#ir-list .ir-proposal').length === 1);

    assert.equal(await page.locator('#ir-confidence').inputValue(), 'analytics');
    assert.match(await page.locator('#ir-list').textContent(), /Mercado raro/);
    assert.equal(await page.locator('#ir-empty').isVisible(), false, 'fila de baixa confiança não pode parecer vazia');
    const lowRequests = await page.evaluate(() => /** @type {any} */ (window).__requests
      .filter(request => request.url.includes('confidence=low')).length);
    assert.equal(lowRequests, 0, 'o filtro usa a mesma fila completa');
  });
});

test('filtros combinam tipo, confiança Analytics e busca', async () => {
  await withPage(async page => {
    await page.selectOption('#ir-kind', 'regular');
    await search(page, 'ifood');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
    await page.selectOption('#ir-confidence', 'analytics');
    await search(page, 'mercado');
    await page.locator('#ir-list .ir-proposal').waitFor();
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
    assert.match(await page.locator('#ir-list').textContent(), /Mercado raro/);
  });
});

test('filtros explícitos usam facets materializadas e confiança também filtra conflitos', async () => {
  await withPage(async page => {
    assert.ok((await page.locator('#ir-account option').allTextContents()).includes('Poupança'),
      'facet inclui conta afetada fora da evidência compactada');
    await page.selectOption('#ir-account', 'Conta');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
    await page.selectOption('#ir-category', 'Restaurantes');
    await page.selectOption('#ir-payee', 'iFood');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
    assert.match(await page.locator('#ir-list').textContent(), /iFood/);

    await page.click('[data-ir-tab="conflicts"]');
    await page.waitForFunction(() => document.getElementById('ir-list').getAttribute('aria-busy') === 'false'
      && (/** @type {any} */ (window)).__requests.some(request => request.url.includes('/proposals/details') && decodeURIComponent(request.url).includes('conflict-1')));
    await page.selectOption('#ir-confidence', 'high');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 0);
    await page.selectOption('#ir-confidence', 'analytics');
    await page.locator('#ir-list .ir-proposal').waitFor();
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
  });
});

test('fila completa em um pedido permite buscar, filtrar e selecionar além dos primeiros 100', async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: `regular-${index}`, kind: 'regular', confidence: 'high', status: 'new', metrics: { occurrences: 1 }, conflicts: [],
  }));
  const details = Object.fromEntries(rows.map(row => [row.id, {
    rule: { conditions: [{ field: 'account', op: 'onBudget', value: true }, { field: 'payee', op: 'is', value: `p-${row.id}` }], actions: [{ field: 'category', op: 'set', value: 'c-test' }] },
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' }, { field: 'payee', op: 'is', valueId: `p-${row.id}`, label: row.id }],
      actions: [{ field: 'category', op: 'set', valueId: 'c-test', label: 'Teste' }],
      facets: { accounts: ['Conta'], categories: ['Teste'], payees: [row.id === 'regular-100' ? 'João' : row.id] },
    },
    evidence: { positive: [], contradictory: [] },
  }]));
  await withPage(async page => {
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 101);
    assert.deepEqual(await requestUrls(page), ['/api/import-rules/proposals/queue']);
    await search(page, 'joao');
    assert.equal(await page.locator('.ir-proposal').count(), 1);
    await page.selectOption('#ir-payee', 'João');
    await page.check('[data-proposal-id="regular-100"]');
    assert.match(await page.locator('#ir-selected-count').innerText(), /1 selecionada/);
  }, { proposals: rows, details });
});

test('seleção limita o lote a 100 e informa o limite antes da confirmação', async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: `regular-${index}`, kind: 'regular', confidence: 'high', status: 'new', metrics: { occurrences: 1 }, conflicts: [],
  }));
  const details = Object.fromEntries(rows.map(row => [row.id, {
    rule: { conditions: [{ field: 'account', op: 'onBudget', value: true }, { field: 'payee', op: 'is', value: `p-${row.id}` }], actions: [{ field: 'category', op: 'set', value: 'c-test' }] },
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' }, { field: 'payee', op: 'is', valueId: `p-${row.id}`, label: row.id }],
      actions: [{ field: 'category', op: 'set', valueId: 'c-test', label: 'Teste' }],
      facets: { accounts: ['Conta'], categories: ['Teste'], payees: [row.id] },
    },
    evidence: { positive: [], contradictory: [] },
  }]));
  await withPage(async page => {
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 101);
    await page.evaluate(() => {
      const boxes = /** @type {HTMLInputElement[]} */ (Array.from(document.querySelectorAll('#ir-list input[data-proposal-id]')));
      boxes.slice(0, 100).forEach(box => box.click());
    });
    assert.match(await page.locator('#ir-selected-count').textContent(), /100 selecionadas/);
    assert.match(await page.locator('#ir-selected-count').textContent(), /Limite de 100 propostas por lote/);

    await page.evaluate(() => /** @type {HTMLInputElement} */ (document.querySelectorAll('#ir-list input[data-proposal-id]')[100]).click());
    assert.equal(await page.evaluate(() => document.querySelectorAll('#ir-list input[data-proposal-id]:checked').length), 100);
    assert.equal(await page.evaluate(() => (/** @type {any} */ (window)).__toasts
      .some(toast => /No máximo 100 propostas por lote/.test(toast.message))), true);

    await page.click('#ir-apply');
    await page.waitForFunction(() => (/** @type {any} */ (window)).__requests.some(request => request.url.endsWith('/apply')));
    const result = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { confirmations: w.__confirmations, request: w.__requests.find(request => request.url.endsWith('/apply')) };
    });
    assert.match(result.confirmations[0].body, /até 100 propostas por vez/);
    assert.equal(result.request.body.proposalIds.length, 100);
  }, { proposals: rows, details });
});

test('aba Conflitos mostra bloqueio com rótulo textual', async () => {
  await withPage(async page => {
    await page.click('[data-ir-tab="conflicts"]');
    await page.waitForFunction(() => document.getElementById('ir-list').getAttribute('aria-busy') === 'false'
      && (/** @type {any} */ (window)).__requests.some(request => request.url.includes('/proposals/details') && decodeURIComponent(request.url).includes('conflict-1')));
    await page.selectOption('#ir-confidence', 'analytics');
    await page.locator('#ir-list .ir-proposal').waitFor();
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
    assert.match(await page.locator('#ir-list').textContent(), /Conflito bloqueador/);
    assert.match(await page.locator('#ir-list').textContent(), /outra regra do Actual age sobre as mesmas transações/);
    assert.doesNotMatch(await page.locator('#ir-list').textContent(), /rule-7/, 'ID de regra não é rótulo');
  });
});

test('aba Conflitos mostra conflito de baixa confiança e permite só dispensar', async () => {
  // Fails while a conflict is hidden by the Analytics filter or has no decision that removes it.
  await withPage(async page => {
    await page.click('[data-ir-tab="conflicts"]');
    await page.waitForFunction(() => document.getElementById('ir-list').getAttribute('aria-busy') === 'false'
      && (/** @type {any} */ (window)).__requests.some(request => request.url.includes('/proposals/details') && decodeURIComponent(request.url).includes('conflict-1')));
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1, 'conflito de confiança baixa aparece sem trocar o filtro');
    assert.equal(await page.locator('#ir-apply').isVisible(), false);
    assert.equal(await page.locator('#ir-reject').textContent(), 'Dispensar');

    await page.check('[data-proposal-id="conflict-1"]');
    await page.click('#ir-reject');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(r => r.url.endsWith('/reject')));
    const result = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { request: w.__requests.find(r => r.url.endsWith('/reject')), confirmation: w.__confirmations.at(-1) };
    });
    assert.deepEqual(result.request.body, { proposalIds: ['conflict-1'] });
    assert.equal(result.confirmation.title, 'Dispensar conflitos?');
    await page.locator('#ir-empty').waitFor({ state: 'visible' });
  });
});

test('aba Conflitos tolera item cujo detalhe falha e continua renderizando os demais', async () => {
  const conflictDrift = {
    id: 'conflict-drift', kind: 'regular', confidence: 'medium', status: 'conflict',
    origin: 'drift', metrics: { hasBlockingConflict: true },
    conflicts: [{ code: 'drift', entityId: 'rule-1', blocking: true }],
  };
  const conflictStale = {
    id: 'conflict-stale', kind: 'regular', confidence: 'medium', status: 'conflict',
    metrics: { hasBlockingConflict: true },
    conflicts: [{ code: 'overlap', entityId: 'rule-9', blocking: true }],
  };
  await withPage(async page => {
    await page.click('[data-ir-tab="conflicts"]');
    await page.waitForFunction(() => document.getElementById('ir-list').getAttribute('aria-busy') === 'false'
      && (/** @type {any} */ (window)).__requests.some(request => request.url.includes('/proposals/details') && decodeURIComponent(request.url).includes('conflict-drift')));
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
    const card = await page.locator('#ir-list').textContent();
    assert.match(card, /Regra de categoria apagada no Actual\./);
    assert.match(card, /EraQuando a categoria estiver vazia e favorecido for “Mercado” e a conta estiver no orçamento, definir categoria como “Alimentação”\./);
    assert.match(card, /O que fazerse foi você que apagou, dispense este aviso\. Se não, recrie a regra no Actual\./);
    assert.equal(await page.locator('#ir-list .ir-conflicts, #ir-list .ir-evidence-metrics').count(), 0,
      'o aviso não repete o título como conflito nem mostra métricas zeradas');
    assert.doesNotMatch(card, /rule-9|rule-1/);
    assert.match(await page.locator('#ir-skipped').textContent(), /1 proposta não pôde ser carregada/);
    assert.equal(await page.locator('#ir-tab-error').isVisible(), false, 'falha pontual não derruba a aba inteira');
  }, { proposals: [conflictStale, conflictDrift], details: {
    'conflict-drift': {
      rule: null,
      presentation: { conditions: [], actions: [], facets: { accounts: [], categories: ['Alimentação'], payees: ['Mercado'] }, drift: {
        managedKind: 'regular', structuralState: 'missing', current: null, before: {
          conditions: [
            { field: 'account', op: 'onBudget', label: 'No orçamento' },
            { field: 'category', op: 'is', label: 'Sem categoria' },
            { field: 'payee', op: 'is', valueId: 'p-mercado', label: 'Mercado' },
          ],
          actions: [{ field: 'category', op: 'set', valueId: 'c-alimentacao', label: 'Alimentação' }],
        },
      } },
      evidence: { positive: [], contradictory: [] },
    },
  }, failDetailIds: ['conflict-stale'] });
});

test('Histórico audita quatro estados e rollback envia somente confirmação antes de recarregar', async () => {
  await withPage(async page => {
    await page.click('[data-ir-tab="history"]');
    await page.locator('.ir-application').first().waitFor();
    assert.equal(await page.locator('.ir-application').count(), 4);
    const text = await page.locator('#ir-list').textContent();
    assert.match(text, /Concluída/); assert.match(text, /Falhou/); assert.match(text, /Revertida/); assert.match(text, /Falha ao reverter/);
    assert.match(text, /a{64}/); assert.match(text, /ManifestoDisponível/);
    assert.match(text, /1 regra de categoria e 1 regra de favorecido/);
    assert.doesNotMatch(text, /pre-uber/, 'ID de proposta não é descrição do que mudou');
    assert.equal(await page.locator('[data-ir-rollback]').count(), 1, 'rollback só existe para aplicação revertível');
    const listBefore = await page.evaluate(() => /** @type {any} */ (window).__requests.filter(r => r.url.includes('/applications?')).length);
    await page.click('[data-ir-rollback="app-completed"]');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.filter(r => r.url.includes('/applications?')).length >= 2);
    const result = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { request: w.__requests.find(r => r.url.endsWith('/applications/app-completed/rollback')), lists: w.__requests.filter(r => r.url.includes('/applications?')).length };
    });
    assert.deepEqual(result.request.body, { confirm: true });
    assert.equal(result.lists, listBefore + 1);
    assert.equal(await page.locator('[data-ir-rollback="app-completed"]').count(), 0);
  });
});

test('resumo preserva a divisão de Analytics ao recarregar fora de Propostas', async () => {
  await withPage(async page => {
    await page.click('[data-ir-tab="history"]');
    await page.locator('.ir-application').first().waitFor();
    await page.click('#ir-analyze');
    await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false'
      && (/** @type {any} */ (window)).__requests.some(request => request.url.endsWith('/analyze')));
    assert.match(await page.locator('#ir-summary').textContent(), /2 novas · 1 de baixa confiança/);

    await page.click('[data-ir-tab="proposals"]');
    await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false');
    assert.match(await page.locator('#ir-summary').textContent(), /2 novas · 1 de baixa confiança/);
  });
});

test('seleção aplica somente IDs após uma confirmação de contagens', async () => {
  await withPage(async page => {
    await page.check('[data-proposal-id="pre-uber"]');
    await page.check('[data-proposal-id="regular-ifood"]');
    assert.match(await page.locator('#ir-selected-count').textContent(), /2 selecionadas/);
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(r => r.url.endsWith('/apply')));
    const result = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { confirmations: w.__confirmations, request: w.__requests.find(r => r.url.endsWith('/apply')) };
    });
    assert.equal(result.confirmations.length, 1);
    assert.match(result.confirmations[0].body, /1 regra de categoria e 1 regra de favorecido/);
    assert.deepEqual(result.request.body, { proposalIds: ['pre-uber', 'regular-ifood'] });
    assert.equal('rule' in result.request.body, false);
    await page.locator('#ir-empty').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 0, 'reload fresco não reapresenta IDs já aplicados');
  });
});

test('mutação da Automação recarrega o sino', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__alertsRefreshes = 0;
      w.addEventListener('app:alerts-refresh', () => { w.__alertsRefreshes++; });
    });
    await page.check('[data-proposal-id="pre-uber"]');
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__alertsRefreshes === 1);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__alertsRefreshes), 1);
  });
});

test('sem o shell a fila carrega igual', async () => {
  await withPage(async page => {
    assert.equal(await page.evaluate(() => 'AppActions' in window), false);
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 2);
  });
});

test('rejeitar envia somente a seleção e a tela não oferece adiar', async () => {
  await withPage(async page => {
    await page.check('[data-proposal-id="regular-ifood"]');
    await page.click('#ir-reject');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(r => r.url.endsWith('/reject')));
    const reject = await page.evaluate(() => /** @type {any} */ (window).__requests.find(r => r.url.endsWith('/reject')));
    assert.deepEqual(reject.body, { proposalIds: ['regular-ifood'] });
    assert.equal(await page.locator('#ir-snooze').count(), 0);
  });
});

test('operação de escrita bloqueia filtros até o reload fresco terminar', async () => {
  await withPage(async page => {
    await page.evaluate(() => { /** @type {any} */ (window).__holdNames = ['post', 'detail']; });
    await page.check('[data-proposal-id="regular-ifood"]');
    await page.click('#ir-reject');
    await page.waitForFunction(() => Boolean((/** @type {any} */ (window)).__releases.post));

    assert.equal(await page.locator('#ir-confidence').isDisabled(), true);
    assert.equal(await page.locator('#ir-query').isDisabled(), true);

    await page.evaluate(() => /** @type {any} */ (window).__release('post'));
    await page.waitForFunction(() => Boolean((/** @type {any} */ (window)).__releases.detail));
    assert.equal(await page.locator('#root').getAttribute('aria-busy'), 'true');
    assert.equal(await page.locator('#ir-confidence').isDisabled(), true);

    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__holdNames = [];
      w.__release('detail');
    });
    await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#ir-confidence').isEnabled(), true);
    assert.equal(await page.locator('#ir-confidence').inputValue(), 'all');
  });
});

test('Analisar agora enfileira sem travar e estados erro/vazio são explícitos', async () => {
  await withPage(async page => {
    await page.click('#ir-analyze');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(r => r.url.endsWith('/analyze')));
    const request = await page.evaluate(() => /** @type {any} */ (window).__requests.find(r => r.url.endsWith('/analyze')));
    assert.deepEqual(request.body, {});
  });
  await withPage(async page => {
    assert.equal(await page.locator('#ir-tab-error').isVisible(), true);
    assert.match(await page.locator('#ir-tab-error').textContent(), /Não foi possível carregar/);
  }, { fail: true });
  await withPage(async page => {
    assert.equal(await page.locator('#ir-empty').isVisible(), true);
    assert.match(await page.locator('#ir-empty').textContent(), /Nenhuma proposta/);
  }, { proposals: [], status: {
    ...STATUS, proposalCounts: { new: 0, conflict: 1 },
    proposalCountsByConfidence: { new: {}, conflict: { low: 1 } },
  } });
});

test('fila vazia não é confundida com zero resultados de filtro', async () => {
  // Sem filtro ativo a fila simplesmente não tem propostas; dizer que nada
  // "corresponde aos filtros" mandava procurar um filtro que ninguém ligou.
  await withPage(async page => {
    assert.match(await page.locator('#ir-empty').textContent(), /Nenhuma proposta na fila/);
    await search(page, 'uber');
    assert.match(await page.locator('#ir-empty').textContent(), /Nenhuma proposta corresponde aos filtros/);
  }, { proposals: [], status: {
    ...STATUS, proposalCounts: { new: 0, conflict: 1 },
    proposalCountsByConfidence: { new: {}, conflict: { low: 1 } },
  } });
});

test('Histórico explica por que uma aplicação antiga não pode mais ser desfeita', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__applications = [{ ...w.__applications[0], rollbackable: false, rollbackExpired: true, manifestAvailable: false }];
    });
    await page.click('[data-ir-tab="history"]');
    const card = page.locator('.ir-application').first();
    await card.waitFor();
    assert.match(await card.innerText(), /Não dá mais para reverter: o backup é guardado por 30 dias\./);
    assert.equal(await page.locator('[data-ir-rollback]').count(), 0);
  });
});

test('Histórico recolhe hash e manifesto em Detalhes e mostra data, estado e alterações primeiro', async () => {
  await withPage(async page => {
    await page.click('[data-ir-tab="history"]');
    await page.locator('.ir-application').first().waitFor();
    const card = page.locator('.ir-application').first();
    const visible = await card.innerText();
    assert.match(visible, /Concluída/);
    assert.match(visible, /Iniciada[\s\S]*Alterações[\s\S]*Detalhes/,
      'data, estado e alterações vêm antes do recolhido');
    assert.doesNotMatch(visible, /a{64}/, 'hash não ocupa o histórico fechado');
    const details = card.locator('details.ir-application-details');
    assert.equal(await details.count(), 1);
    assert.equal((await details.locator('summary').innerText()).trim(), 'Detalhes');
    assert.equal(await details.getAttribute('open'), null);
    await details.locator('summary').click();
    assert.match(await details.innerText(), /a{64}/);
    assert.match(await details.innerText(), /Manifesto/);
  });
});

test('Integridade: linha de fatura do cartão diz dia, valor e descrição, e o que fazer', async () => {
  const integrity = {
    ok: true, status: 'divergent', inspected: 40, coverage: 'local', fingerprint: 'fp',
    anomalies: [
      { type: 'payment-copy', label: 'cópia do pagamento da fatura', accountId: 'cc1', accountName: 'Cartão A',
        transactionId: 't2', externalId: 'ext-2', localDate: 20260820, externalDate: null, localAmount: 8000,
        description: 'Pagamento recebido', reimportDeleted: true },
      { type: 'misdated-import', accountId: 'cef', accountName: 'Conta B', transactionId: 't3',
        externalId: 'ext-3', localDate: '20260825', externalDate: '2026-09-01', driftDays: 7, isChild: false },
    ],
  };
  await withPage(async page => {
    await page.locator('#ir-tab-integrity').click();
    const itens = page.locator('.ir-integrity-list li');
    await itens.first().waitFor();
    assert.equal(await itens.nth(0).innerText(),
      'Cartão A · 20/08 · R$\u00a080,00 — cópia do pagamento da fatura (“Pagamento recebido”)');
    assert.match(await itens.nth(1).innerText(), /Conta B · misdated-import/, 'a fusão segue como estava');
    const painel = await page.locator('#ir-integrity-panel').innerText();
    assert.match(painel, /Apague no Actual as linhas de fatura listadas\./);
    assert.match(painel, /Antes, desligue a reimportação de transações apagadas em: Cartão A/);
  }, { integrity, now: '2026-08-25T12:00:00' });
});

test('Integridade: reparo só anuncia sucesso quando o servidor conclui', async () => {
  const integrity = {
    ok: true, status: 'divergent', inspected: 2, coverage: 'local', fingerprint: 'fp',
    anomalies: [{
      type: 'misdated-import', accountId: 'a1', transactionId: 't1', externalId: 'e1',
      localDate: '20260825', externalDate: '2026-09-01', driftDays: 7, isChild: true,
    }],
  };
  const repairPreview = {
    ok: true, incidentId: 'a1:t1', fingerprint: 'fp',
    checks: [{ name: 'uniqueExternalId', ok: true }, { name: 'amountMatches', ok: true }],
    preview: { child: 't1', parent: 'par1', externalId: 'e1', localDate: '2026-08-25', externalDate: '2026-09-01', amount: 1234 },
  };
  const done = 'Correção aplicada e revalidada.';
  const failed = 'A correção não foi concluída; o estado permaneceu protegido.';

  await withPage(async page => {
    await page.locator('#ir-tab-integrity').click();
    await page.locator('.ir-repair').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
    const toasts = await page.evaluate(() => /** @type {any} */ (window).__toasts);
    assert.deepEqual(toasts, [{ message: failed, type: 'error' }]);
    const posts = await page.evaluate(() => /** @type {any} */ (window).__requests.filter(request => request.method === 'POST'));
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { expectedFingerprint: 'fp', confirm: true });
  }, { integrity, repairPreview, repairPost: { ok: true, status: 'failed' } });

  await withPage(async page => {
    await page.locator('#ir-tab-integrity').click();
    await page.locator('.ir-repair').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
    const toasts = await page.evaluate(() => /** @type {any} */ (window).__toasts);
    assert.deepEqual(toasts, [{ message: done, type: 'ok' }]);
  }, { integrity, repairPreview, repairPost: { ok: true, status: 'completed' } });
});

test('amostras abertas explicam contradição, mostram data curta e escapam descrição', async () => {
  for (const width of [320, 1280]) {
    await withPage(async page => {
      const sample = page.locator('.ir-proposal').filter({ hasText: 'iFood' });
      await sample.locator('summary').click();
      await sample.locator('.ir-evidence-grid').waitFor();
      const content = await sample.innerText();
      assert.match(content, /18\/08/);
      assert.match(content, /Categoria atual: “Transporte”\. Difere do destino proposto: “Restaurantes”\./);
      assert.match(content, /só preenche categorias vazias/);
      assert.equal(await sample.locator('script').count(), 0);
      assert.match(content, /Pedido <script>alert\(1\)<\/script>/);
      await assertNoOverflow(page, { label: `Amostras explicadas ${width}px` });
    }, { viewport: { width, height: 844 } });
  }
});

test('voltar de Integridade restaura as listas de conflitos, histórico e propostas', async () => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await withPage(async page => {
      for (const [tab, selector, count] of [
        ['conflicts', '.ir-proposal', 1], ['history', '.ir-application', APPLICATIONS.length], ['proposals', '.ir-proposal', 2],
      ]) {
        await page.locator('#ir-tab-integrity').click();
        await page.locator('#ir-integrity-panel').waitFor({ state: 'visible' });
        await page.locator('#ir-tab-' + tab).click();
        await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false');
        assert.equal(await page.locator('#ir-list').isVisible(), true, `${tab} deve reaparecer em ${viewport.width}px`);
        assert.equal(await page.locator('#ir-list ' + selector).count(), count);
        assert.equal(await page.locator('#ir-list ' + selector).first().isVisible(), true);
        assert.equal(await page.locator('#ir-integrity-panel').isVisible(), false);
      }
    }, { viewport, integrity: { ok: true, status: 'ok', inspected: 18, coverage: 'local', anomalies: [] } });
  }
});

test('WebKit mobile: controles de toque, detalhes e retorno de Integridade a 320, 390 e 430px', async t => {
  let browser;
  try { browser = await launchShared(webkit, { headless: true }); }
  catch { t.skip('WebKit indisponível'); return; }
  try {
    for (const width of [320, 390, 430]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
      await render(page, { integrity: { ok: true, status: 'ok', inspected: 18, coverage: 'local', anomalies: [] } });
      await page.locator('#ir-tab-integrity').click();
      await page.locator('#ir-integrity-panel').waitFor({ state: 'visible' });
      await page.locator('#ir-tab-conflicts').click();
      await page.locator('#ir-list .ir-proposal').waitFor({ state: 'visible' });
      await page.locator('#ir-tab-proposals').click();
      await page.locator('.ir-evidence summary').first().click();
      assert.equal(await page.locator('.ir-evidence').first().getAttribute('open'), '');
      const heights = await page.locator('#ir-tabs button, #ir-ftoggle, #ir-analyze, .ir-select, .ir-evidence summary').evaluateAll(nodes => nodes.map(e => e.getBoundingClientRect().height));
      assert.ok(heights.every(height => height >= 44), `${width}px: alvos de toque ${heights.join(', ')}`);
      await assertNoOverflow(page, { label: `Automação WebKit ${width}px` });
      await page.close();
    }
  } finally { await browser.close(); }
});

test('abas e seleção têm semântica acessível, foco visível e 390px sem overflow', async () => {
  await withPage(async page => {
    assert.equal(await page.locator('#ir-tabs').getAttribute('role'), 'tablist');
    assert.equal(await page.locator('#ir-panel').getAttribute('role'), 'tabpanel');
    assert.equal(await page.locator('#ir-tab-proposals').getAttribute('aria-controls'), 'ir-panel');
    assert.equal(await page.locator('#ir-panel').getAttribute('aria-labelledby'), 'ir-tab-proposals');
    assert.equal(await page.locator('[data-ir-tab][tabindex="0"]').count(), 1);
    assert.equal(await page.locator('[data-proposal-id="pre-uber"]').getAttribute('aria-label'), 'Selecionar proposta de favorecido');
    await page.locator('#ir-tab-proposals').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ir-tab-conflicts');
    assert.equal(await page.locator('#ir-tab-conflicts').getAttribute('aria-selected'), 'false');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('ir-tab-conflicts').getAttribute('aria-selected') === 'true');
    assert.equal(await page.locator('#ir-panel').getAttribute('aria-labelledby'), 'ir-tab-conflicts');
    // `End` vai ao ÚLTIMO tab. Integridade vivia fora do `role="tablist"` — numa
    // linha própria centralizada, sem role/aria-selected/tabindex e fora da
    // navegação por setas, que consulta `#ir-tabs [data-ir-tab]`. Hoje Favorecidos
    // duplicados é a última aba, e é ela que `End` alcança.
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ir-tab-duplicates');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ir-tab-proposals');
    await assertNoOverflow(page, { label: 'automação 390px' });
  }, { viewport: { width: 390, height: 844 } });
});

test('D6 — 390px: busca à vista, filtros recolhidos com selo; desktop largo numa linha', async () => {
  await withPage(async page => {
    const toggle = page.locator('#ir-ftoggle');
    assert.equal(await page.locator('#ir-query').isVisible(), true, 'a busca nunca recolhe');
    assert.equal(await toggle.isVisible(), true);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#ir-kind').isVisible(), false, 'o painel nasce fechado');
    // A primeira proposta sobe: busca + botão numa faixa só, antes da barra de seleção.
    const geo = await page.evaluate(() => ({
      filters: document.getElementById('ir-filters').getBoundingClientRect().height,
    }));
    assert.ok(geo.filters < 90, `filtros recolhidos ainda ocupam ${geo.filters}px`);

    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await page.selectOption('#ir-kind', 'regular');
    assert.equal(await page.locator('#ir-fbadge').innerText(), '1');
    assert.equal(await toggle.getAttribute('aria-label'), 'Filtros, 1 ativo');
    // Recolher não desfaz o filtro: o selo continua dizendo que a lista está filtrada.
    await toggle.click();
    assert.equal(await page.locator('#ir-kind').isVisible(), false);
    assert.equal(await page.locator('#ir-fbadge').isVisible(), true);
    assert.equal(await page.locator('#ir-kind').inputValue(), 'regular');
    await assertNoOverflow(page, { label: 'automação 390px filtros' });
  }, { viewport: { width: 390, height: 844 } });

  await withPage(async page => {
    assert.equal(await page.locator('#ir-ftoggle').isVisible(), false, 'no desktop não há o que recolher');
    const tops = await page.locator('#ir-filters .ir-field').evaluateAll(fields =>
      fields.map(field => Math.round(field.getBoundingClientRect().top)));
    assert.equal(tops.length, 6);
    assert.equal(new Set(tops).size, 1, `seis filtros numa linha a 1920px: ${tops.join(', ')}`);
  }, { viewport: { width: 1920, height: 1080 } });
});

test('390px: sem seleção a barra mostra só a contagem; selecionar traz as ações', async () => {
  await withPage(async page => {
    assert.equal(await page.locator('#ir-selected-count').isVisible(), true);
    assert.equal(await page.locator('#ir-apply').isVisible(), false,
      'três botões desabilitados de largura cheia não aparecem antes da seleção');
    await page.locator('[data-proposal-id="pre-uber"]').check();
    assert.equal(await page.locator('#ir-apply').isVisible(), true);
    assert.equal(await page.locator('#ir-apply').isEnabled(), true);
  }, { viewport: { width: 390, height: 844 } });
});

test('remontar a SPA abre Analytics com os dados da fila já carregada', async () => {
  await withPage(async page => {
    await page.evaluate(async () => {
      const w = /** @type {any} */ (window);
      w.Pages.automacao.teardown();
      await w.Pages.automacao.init(document.getElementById('root'));
      w.__requests = [];
    });
    await page.selectOption('#ir-confidence', 'analytics');
    await page.locator('#ir-list .ir-proposal').waitFor();
    assert.deepEqual(await requestUrls(page), []);
    assert.equal(await page.locator('[data-proposal-id="regular-low"]').isVisible(), true);
  });
});

test('teardown invalida detalhe, confirmação e POST pendentes sem tocar o mount novo', async () => {
  for (const phase of ['detail', 'confirm', 'post']) {
    await withPage(async page => {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.evaluate(name => { /** @type {any} */ (window).__holdNames = [name]; }, phase);
      if (phase === 'detail') await page.click('[data-ir-tab="conflicts"]');
      if (phase === 'confirm' || phase === 'post') {
        await page.check('[data-proposal-id="regular-ifood"]');
        await page.click(phase === 'confirm' ? '#ir-apply' : '#ir-reject');
      }
      await page.waitForFunction(name => Boolean((/** @type {any} */ (window)).__releases[name]), phase);
      const freshHtml = await page.evaluate(async phaseName => {
        const w = /** @type {any} */ (window);
        w.__holdNames = [];
        w.Pages.automacao.teardown();
        await w.Pages.automacao.init(document.getElementById('root'));
        const html = document.getElementById('root').innerHTML;
        w.__release(phaseName);
        return html;
      }, phase);
      await page.waitForTimeout(30);
      assert.equal(await page.locator('#root').evaluate(node => node.innerHTML), freshHtml, phase + ' alterou DOM do mount novo');
      assert.deepEqual(errors, [], phase + ' gerou pageerror pós-teardown');
    });
  }
});

const PAYEE_STATUS = {
  ...STATUS,
  proposalCounts: { new: 1, conflict: 0 },
  proposalCountsByConfidence: { new: { high: 1, medium: 0, low: 0 } },
};
const PAYEE_PROPOSAL = {
  id: 'payee-nota', kind: 'payee', origin: 'payee', confidence: 'high', status: 'new',
  metrics: { occurrences: 5, positiveCount: 5, contradictoryCount: 0, onBudgetMatches: 5, offBudgetExposure: 0, scheduleMatches: 0 },
  conflicts: [],
};
const PAYEE_DETAIL = {
  'payee-nota': {
    rule: null,
    presentation: {
      conditions: [
        { field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        { field: 'payee', op: 'is', value: null, label: 'Sem favorecido' },
        { field: 'notes', op: 'is', label: 'nota-a' },
      ],
      actions: [{ field: 'payee', op: 'set', label: 'Nota A' }],
      facets: { accounts: ['Conta'], categories: ['Mercado'], payees: ['Nota A'] },
      suggestion: { payeeName: 'Nota A', existing: false, count: 5, targetPayeeId: null },
    },
    evidence: { positive: [{ id: 'tx-9', date: 20260820, account_name: 'Conta', amount: -1200, notes: 'NOTA-A' }], contradictory: [] },
  },
};

test('favorecido vazio mostra nome editável, impacto e envia o nome ajustado antes de aplicar', async () => {
  await withPage(async page => {
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoOverflow(page);
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.waitFor();
    assert.equal(await input.inputValue(), 'Nota A');
    assert.match(await page.locator('#ir-list').textContent(), /5 lançamentos vazios no histórico serão preenchidos/);
    assert.match(await page.locator('#ir-list').textContent(), /só age quando o favorecido estiver vazio/);
    await input.fill('Mercado Novo');
    await page.locator('[data-proposal-id="payee-nota"]').check();
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(request => request.url.endsWith('/apply')));
    const body = await page.evaluate(() => /** @type {any} */ (window).__requests.find(request => request.url.endsWith('/apply')).body);
    assert.deepEqual(body.payeeNames, { 'payee-nota': 'Mercado Novo' });
    const confirmation = await page.evaluate(() => /** @type {any} */ (window).__confirmations.at(-1).body);
    assert.match(confirmation, /favorecidos/);
  }, { status: PAYEE_STATUS, proposals: [PAYEE_PROPOSAL], details: PAYEE_DETAIL });
});

test('rejeitar favorecido com nome editado em seleção mista não envia payeeNames', async () => {
  // Falha se a decisão de rejeição carregar o nome editado: o endpoint recusa o
  // campo e a proposta com nome preenchido nunca sairia da fila.
  const regular = PROPOSALS.find(item => item.id === 'regular-ifood');
  await withPage(async page => {
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.waitFor();
    await input.fill('Mercado Novo');
    await page.check('[data-proposal-id="payee-nota"]');
    await page.check('[data-proposal-id="regular-ifood"]');
    await page.click('#ir-reject');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(request => request.url.endsWith('/reject')));
    const reject = await page.evaluate(() => /** @type {any} */ (window).__requests.find(request => request.url.endsWith('/reject')));
    assert.deepEqual(reject.body, { proposalIds: ['payee-nota', 'regular-ifood'] });
    assert.equal('payeeNames' in reject.body, false);
  }, {
    status: { ...PAYEE_STATUS, proposalCounts: { new: 2, conflict: 0 } },
    proposals: [PAYEE_PROPOSAL, regular],
    details: { ...PAYEE_DETAIL, 'regular-ifood': DETAILS['regular-ifood'] },
  });
});

test('edição do favorecido sobrevive a busca e troca de filtro, inclusive Analytics', async () => {
  // Falha se o re-render recriar o input com o nome sugerido: a edição some ao
  // filtrar e o payload de aplicação volta a mandar o nome antigo.
  await withPage(async page => {
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.waitFor();
    await input.fill('Mercado Novo');
    await search(page, 'sem-correspondencia');
    assert.equal(await page.locator('[data-payee-name="payee-nota"]').count(), 0);
    await search(page, '');
    await input.waitFor();
    assert.equal(await input.inputValue(), 'Mercado Novo', 'busca descartou a edição');

    await page.selectOption('#ir-confidence', 'analytics');
    assert.equal(await page.locator('[data-payee-name="payee-nota"]').count(), 0, 'Analytics mostra só a baixa confiança');
    await page.selectOption('#ir-confidence', 'all');
    await input.waitFor();
    assert.equal(await input.inputValue(), 'Mercado Novo', 'carregar Analytics descartou a edição');

    await page.check('[data-proposal-id="payee-nota"]');
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(request => request.url.endsWith('/apply')));
    const body = await page.evaluate(() => /** @type {any} */ (window).__requests.find(request => request.url.endsWith('/apply')).body);
    assert.deepEqual(body.payeeNames, { 'payee-nota': 'Mercado Novo' });
  }, { status: PAYEE_STATUS, proposals: [PAYEE_PROPOSAL], details: PAYEE_DETAIL });
});

test('aplicar seleção escondida usa o nome editado em vez do campo ausente', async () => {
  // Falha se o payload depender do input montado: com a proposta filtrada, o
  // cartão não existe, mas a seleção e a edição continuam valendo.
  await withPage(async page => {
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.waitFor();
    await input.fill('Mercado Novo');
    await page.check('[data-proposal-id="payee-nota"]');
    await search(page, 'sem-correspondencia');
    assert.equal(await page.locator('[data-payee-name="payee-nota"]').count(), 0);
    assert.equal(await page.locator('#ir-apply').isEnabled(), true);
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(request => request.url.endsWith('/apply')));
    const body = await page.evaluate(() => /** @type {any} */ (window).__requests.find(request => request.url.endsWith('/apply')).body);
    assert.deepEqual(body.payeeNames, { 'payee-nota': 'Mercado Novo' });
  }, { status: PAYEE_STATUS, proposals: [PAYEE_PROPOSAL], details: PAYEE_DETAIL });
});

test('erro ao aplicar mantém a edição do favorecido para a nova tentativa', async () => {
  // Falha se o retry voltar ao nome sugerido: o erro re-renderiza a lista e a
  // edição precisa sobreviver para o usuário tentar de novo.
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const real = w.fetch;
      w.__applyAttempts = 0;
      w.fetch = async (url, init = {}) => {
        if (String(url).endsWith('/apply') && init.method === 'POST' && ++w.__applyAttempts === 1) throw new Error('falha temporária');
        return real(url, init);
      };
    });
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.waitFor();
    await input.fill('Mercado Novo');
    await page.check('[data-proposal-id="payee-nota"]');
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.some(toast => /não foi concluída/.test(toast.message)));
    assert.equal(await input.inputValue(), 'Mercado Novo', 'erro descartou a edição');

    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(request => request.url.endsWith('/apply')));
    const body = await page.evaluate(() => /** @type {any} */ (window).__requests.find(request => request.url.endsWith('/apply')).body);
    assert.deepEqual(body.payeeNames, { 'payee-nota': 'Mercado Novo' });
  }, { status: PAYEE_STATUS, proposals: [PAYEE_PROPOSAL], details: PAYEE_DETAIL });
});

test('409 de aplicação pendente mostra o motivo específico, não o toast genérico', async () => {
  // Falha se APPLICATION_CONFLICT continuar caindo no "operação não concluída":
  // o usuário precisa saber que há uma aplicação anterior presa.
  await withPage(async page => {
    await page.check('[data-proposal-id="pre-uber"]');
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
    const toast = await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1));
    assert.deepEqual(toast, {
      message: 'Há uma aplicação anterior pendente de recuperação.', type: 'error',
    });
  }, { applyConflict: 'app-pendente' });
});

test('edição vazia proposital é enviada para validação do servidor', async () => {
  // Falha se o estado tratar string vazia como "sem edição" e mandar o nome
  // sugerido; o servidor precisa receber o vazio digitado para recusar.
  await withPage(async page => {
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.waitFor();
    await input.fill('');
    await page.check('[data-proposal-id="payee-nota"]');
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(request => request.url.endsWith('/apply')));
    const body = await page.evaluate(() => /** @type {any} */ (window).__requests.find(request => request.url.endsWith('/apply')).body);
    assert.deepEqual(body.payeeNames, { 'payee-nota': '' });
  }, { status: PAYEE_STATUS, proposals: [PAYEE_PROPOSAL], details: PAYEE_DETAIL });
});

test('edição fica por proposta e não vaza para outro cartão nem para um mount novo', async () => {
  // Falha se o estado de edição for global ou indexado por posição: cada
  // proposta mantém o próprio nome e um remount volta às sugestões do servidor.
  const second = {
    ...PAYEE_PROPOSAL, id: 'payee-outro',
    metrics: { ...PAYEE_PROPOSAL.metrics, occurrences: 3, positiveCount: 3, onBudgetMatches: 3 },
  };
  const secondDetail = {
    ...PAYEE_DETAIL['payee-nota'],
    presentation: {
      ...PAYEE_DETAIL['payee-nota'].presentation,
      actions: [{ field: 'payee', op: 'set', label: 'Padaria Nova' }],
      facets: { accounts: ['Conta'], categories: ['Mercado'], payees: ['Padaria Nova'] },
      suggestion: { payeeName: 'Padaria Nova', existing: false, count: 3, targetPayeeId: null },
    },
  };
  const status = {
    ...PAYEE_STATUS,
    proposalCounts: { new: 2, conflict: 0 },
    proposalCountsByConfidence: { new: { high: 2, medium: 0, low: 0 } },
  };
  await withPage(async page => {
    const first = page.locator('[data-payee-name="payee-nota"]');
    const other = page.locator('[data-payee-name="payee-outro"]');
    await first.waitFor(); await other.waitFor();
    await first.fill('Mercado Novo');
    await other.fill('Padaria da Esquina');
    await search(page, 'sem-correspondencia');
    await search(page, '');
    await first.waitFor();
    assert.equal(await first.inputValue(), 'Mercado Novo');
    assert.equal(await other.inputValue(), 'Padaria da Esquina', 'edição de uma proposta vazou para a outra');

    await page.evaluate(async () => {
      const w = /** @type {any} */ (window);
      w.Pages.automacao.teardown();
      await w.Pages.automacao.init(document.getElementById('root'));
    });
    await page.locator('[data-payee-name="payee-nota"]').waitFor();
    assert.equal(await page.locator('[data-payee-name="payee-nota"]').inputValue(), 'Nota A');
    assert.equal(await page.locator('[data-payee-name="payee-outro"]').inputValue(), 'Padaria Nova',
      'mount novo ressuscitou edição do mount anterior');
  }, { status, proposals: [PAYEE_PROPOSAL, second], details: { ...PAYEE_DETAIL, 'payee-outro': secondDetail } });
});

test('atalho de favorecidos exibe sugestões de baixa confiança carregadas', async () => {
  // Falha se o atalho carregar a proposta de baixa confiança e o filtro padrão
  // continuar escondendo justamente o que ele foi buscar.
  const low = { ...PAYEE_PROPOSAL, id: 'payee-low', confidence: 'low' };
  const status = {
    ...STATUS,
    proposalCounts: { new: 0, conflict: 0 },
    proposalCountsByConfidence: { new: { high: 0, medium: 0, low: 1 }, conflict: { low: 0 } },
  };
  await withPage(async page => {
    await page.locator('#ir-empty').waitFor({ state: 'visible' });
    await page.click('#ir-show-payees');
    const card = page.locator('[data-proposal-id="payee-low"]');
    await card.waitFor();
    assert.equal(await card.count(), 1);
    assert.equal(await page.locator('#ir-kind').inputValue(), 'payee');
  }, { status, proposals: [low], details: { 'payee-low': PAYEE_DETAIL['payee-nota'] } });
});

test('favorecido de baixa confiança aparece para revisão e fica fora do lote de aplicação', async () => {
  // Falha se o atalho carregar a baixa e o lote deixar aplicá-la como se fosse
  // uma proposta de confiança normal.
  const low = { ...PAYEE_PROPOSAL, id: 'payee-low', confidence: 'low' };
  const status = {
    ...STATUS,
    proposalCounts: { new: 0, conflict: 0 },
    proposalCountsByConfidence: { new: { high: 0, medium: 0, low: 1 }, conflict: { low: 0 } },
  };
  await withPage(async page => {
    await page.locator('#ir-empty').waitFor({ state: 'visible' });
    await page.click('#ir-show-payees');
    const card = page.locator('[data-proposal-id="payee-low"]');
    await card.waitFor();
    assert.match(await page.locator('#ir-list').textContent(), /Confiança baixa/i);
    assert.match(await page.locator('#ir-list').textContent(), /não entram em Aprovar e aplicar/);
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoOverflow(page, { label: 'favorecido de baixa 390px' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await assertNoOverflow(page, { label: 'favorecido de baixa 1440px' });
    await card.check();
    assert.match(await page.locator('#ir-selected-count').textContent(), /baixa confiança/);
    assert.equal(await page.locator('#ir-apply').isEnabled(), false, 'baixa não pode ir no lote');
    assert.equal(await page.locator('#ir-reject').isEnabled(), true, 'dispensar continua possível');
    await page.click('#ir-reject');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(r => r.url.endsWith('/reject')));
    const requests = await page.evaluate(() => /** @type {any} */ (window).__requests);
    assert.equal(requests.some(request => request.url.endsWith('/apply')), false);
  }, { status, proposals: [low], details: { 'payee-low': PAYEE_DETAIL['payee-nota'] } });
});

test('atalho misto aplica só a confiança alta e avisa que a baixa ficou de fora', async () => {
  // Falha se a mistura alta/baixa levar a baixa no payload ou esconder a alta
  // por causa de um filtro de confiança anterior.
  const low = { ...PAYEE_PROPOSAL, id: 'payee-low', confidence: 'low' };
  const status = {
    ...STATUS,
    proposalCounts: { new: 1, conflict: 0 },
    proposalCountsByConfidence: { new: { high: 1, medium: 0, low: 1 }, conflict: { low: 0 } },
  };
  await withPage(async page => {
    await page.selectOption('#ir-kind', 'regular');
    await page.selectOption('#ir-confidence', 'high');
    await page.locator('#ir-empty').waitFor({ state: 'visible' });
    await page.click('#ir-show-payees');
    await page.locator('[data-proposal-id="payee-nota"]').waitFor();
    const lowCard = page.locator('[data-proposal-id="payee-low"]');
    await lowCard.waitFor();
    assert.equal(await page.locator('#ir-confidence').inputValue(), 'all', 'o atalho repõe o filtro que esconderia a baixa');
    await page.check('[data-proposal-id="payee-nota"]');
    await lowCard.check();
    assert.match(await page.locator('#ir-selected-count').textContent(), /baixa confiança/);
    assert.equal(await page.locator('#ir-apply').isEnabled(), true);
    await page.click('#ir-apply');
    await page.waitForFunction(() => /** @type {any} */ (window).__requests.some(r => r.url.endsWith('/apply')));
    const result = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { body: w.__requests.find(r => r.url.endsWith('/apply')).body, confirmation: w.__confirmations.at(-1).body };
    });
    assert.deepEqual(result.body.proposalIds, ['payee-nota']);
    assert.match(result.confirmation, /baixa confiança/);
  }, { status, proposals: [PAYEE_PROPOSAL, low], details: {
    'payee-nota': PAYEE_DETAIL['payee-nota'], 'payee-low': PAYEE_DETAIL['payee-nota'],
  } });
});

test('atalho de favorecidos respeita filtros e volta a esconder a baixa fora dele', async () => {
  // Falha se a baixa ficar visível em qualquer filtro ou se o atalho não a
  // trouxer de volta ao retornar para favorecidos vazios.
  const low = { ...PAYEE_PROPOSAL, id: 'payee-low', confidence: 'low' };
  const status = {
    ...STATUS,
    proposalCounts: { new: 1, conflict: 0 },
    proposalCountsByConfidence: { new: { high: 1, medium: 0, low: 1 }, conflict: { low: 0 } },
  };
  await withPage(async page => {
    await page.selectOption('#ir-kind', 'regular');
    await page.locator('#ir-empty').waitFor({ state: 'visible' });
    await page.click('#ir-show-payees');
    await page.locator('[data-proposal-id="payee-low"]').waitFor();
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 2);

    await page.selectOption('#ir-confidence', 'high');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
    assert.equal(await page.locator('[data-proposal-id="payee-low"]').count(), 0);

    await page.selectOption('#ir-confidence', 'all');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 2);

    await page.selectOption('#ir-kind', 'all');
    assert.equal(await page.locator('[data-proposal-id="payee-low"]').count(), 0, 'fora do atalho a baixa continua fora da fila');
    assert.equal(await page.locator('[data-proposal-id="payee-nota"]').count(), 1);

    await page.selectOption('#ir-kind', 'payee');
    assert.equal(await page.locator('[data-proposal-id="payee-low"]').count(), 1);
  }, { status, proposals: [PAYEE_PROPOSAL, low], details: {
    'payee-nota': PAYEE_DETAIL['payee-nota'], 'payee-low': PAYEE_DETAIL['payee-nota'],
  } });
});

test('estado vazio explica contagens reais e abre o caminho dos favorecidos vazios', async () => {
  const status = {
    ...STATUS,
    proposalCounts: { applied: 7, obsolete: 3, rejected: 2, conflict: 1 },
    proposalCountsByConfidence: { new: { high: 0, medium: 0, low: 0 }, conflict: { low: 1 } },
  };
  await withPage(async page => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await assertNoOverflow(page);
    const empty = page.locator('#ir-empty');
    assert.match(await empty.textContent(), /7 aplicadas/);
    assert.match(await empty.textContent(), /3 obsoletas/);
    assert.match(await empty.textContent(), /2 rejeitadas/);
    assert.match(await empty.textContent(), /1 com conflito/);
    assert.match(await empty.textContent(), /não prova cobertura total/);
    assert.equal(await page.locator('#ir-batch').isVisible(), false, 'fila vazia no desktop sem barra de lote');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('#ir-batch').isVisible(), false, 'fila vazia no telefone sem barra de lote');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('#ir-show-payees');
    assert.equal(await page.locator('#ir-kind').inputValue(), 'payee');
  }, { status, proposals: [] });
});

test('seletor de tipo não corta "Favorecido e categoria" em 1440 nem em 1024', async () => {
  await withPage(async page => {
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await page.selectOption('#ir-kind', 'all');
      const fit = await page.locator('#ir-kind').evaluate(el => {
        const s = /** @type {HTMLSelectElement} */ (el);
        const cs = getComputedStyle(s);
        const canvas = document.createElement('canvas').getContext('2d');
        if (canvas) canvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const text = s.options[s.selectedIndex].text;
        const textWidth = canvas ? canvas.measureText(text).width : 0;
        const available = s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        return { text, textWidth, available };
      });
      assert.equal(fit.text, 'Favorecido e categoria');
      assert.ok(fit.textWidth <= fit.available + 1,
        `${width}px: "${fit.text}" cortado (${fit.textWidth.toFixed(1)} > ${fit.available.toFixed(1)})`);
    }
  });
});

const RUNNING_STATUS = { ...STATUS, job: { id: 'job-1', status: 'running' } };
const statusRequests = page => page.evaluate(() => /** @type {any} */ (window).__requests
  .filter(request => request.url.endsWith('/import-rules/status')).length);

test('análise assíncrona é acompanhada até concluir e recarrega o resumo', async () => {
  await withPage(async page => {
    assert.match(await page.locator('#ir-analyze').textContent(), /Análise agendada/);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__proposals = Array.from({ length: 7 }, (_, index) => ({ ...w.__proposals[0], id: 'analyzed-' + index }));
      w.__status = { ...w.__status, job: { id: 'job-1', status: 'completed' }, proposalCounts: { new: 7, conflict: 0 },
        proposalCountsByConfidence: { new: { high: 7, medium: 0, low: 0 } } };
    });
    await page.clock.runFor(5000);
    await page.waitForFunction(() => /7 novas/.test(document.getElementById('ir-summary').textContent));
    assert.doesNotMatch(await page.locator('#ir-analyze').textContent(), /Análise agendada/);
    const settled = await statusRequests(page);
    await page.clock.runFor(60_000);
    assert.equal(await statusRequests(page), settled, 'o acompanhamento continuou depois de concluir');
  }, { status: RUNNING_STATUS, clock: true });
});

test('acompanhamento da análise para no teto de tempo', async () => {
  await withPage(async page => {
    await page.clock.runFor(10 * 60_000);
    const atCap = await statusRequests(page);
    assert.ok(atCap > 2 && atCap < 200, `consultas: ${atCap}`);
    await page.clock.runFor(10 * 60_000);
    assert.equal(await statusRequests(page), atCap);
  }, { status: RUNNING_STATUS, clock: true });
});

test('teardown cancela o acompanhamento da análise', async () => {
  await withPage(async page => {
    await page.clock.runFor(5000);
    await page.evaluate(() => /** @type {any} */ (window).Pages.automacao.teardown());
    const before = await statusRequests(page);
    await page.clock.runFor(60_000);
    assert.equal(await statusRequests(page), before);
  }, { status: RUNNING_STATUS, clock: true });
});

test('busca agrupa as teclas e não recria as facetas nem a lista a cada tecla', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__mutations = { facets: 0, list: 0 };
      new MutationObserver(records => { w.__mutations.facets += records.length; })
        .observe(document.getElementById('ir-category'), { childList: true });
      new MutationObserver(records => { w.__mutations.list += records.length; })
        .observe(document.getElementById('ir-list'), { childList: true });
    });
    await page.locator('#ir-query').pressSequentially('ube', { delay: 0 });
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__mutations.list), 0, 'lista renderizou antes do debounce');
    await page.clock.runFor(250);
    await page.waitForFunction(() => /** @type {any} */ (window).__mutations.list > 0);
    const counts = await page.evaluate(() => /** @type {any} */ (window).__mutations);
    assert.equal(counts.facets, 0, 'facetas recriadas pela busca');
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 1);
  }, { clock: true });
});

const COMPLETED_STATUS = { ...STATUS, job: { id: 'job-1', status: 'completed' } };

test('conclusão da análise durante troca de aba espera a operação e não deixa a página ocupada', async () => {
  await withPage(async page => {
    await page.evaluate(() => { /** @type {any} */ (window).__holdNames = ['detail']; });
    await page.click('#ir-tab-conflicts');
    await page.waitForFunction(() => document.querySelector('[aria-busy="true"]'));
    await page.evaluate(done => { /** @type {any} */ (window).__status = done; }, COMPLETED_STATUS);
    await page.clock.runFor(5000);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[aria-busy="true"]'))), true);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__holdNames = [];
      w.__release('detail');
    });
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
    await page.clock.runFor(5000);
    await page.click('#ir-tab-proposals');
    await page.waitForFunction(() => document.querySelector('#ir-tab-proposals[aria-selected="true"]'));
  }, { status: RUNNING_STATUS, clock: true });
});

test('fila ocupada com análise ativa mostra erro e acompanha a análise', async () => {
  await withPage(async page => {
    await page.locator('#ir-tab-error').waitFor();
    await page.waitForFunction(() => /Análise agendada/.test(document.getElementById('ir-analyze').textContent));
    await page.evaluate(done => {
      const w = /** @type {any} */ (window);
      w.__detailsBusy = false;
      w.__status = done;
    }, COMPLETED_STATUS);
    await page.clock.runFor(5000);
    await page.locator('.ir-proposal').first().waitFor();
    assert.equal(await page.locator('#ir-tab-error').isHidden(), true);
  }, { status: RUNNING_STATUS, clock: true, hold: true, detailsBusy: true });
});

test('aba em erro mostra carregamento próprio e tenta de novo ao clicar nela', async () => {
  await withPage(async page => {
    await page.click('#ir-tab-history');
    await page.locator('#ir-tab-error').waitFor({ state: 'visible' });
    assert.match(await page.locator('#ir-tab-error').innerText(), /Não foi possível carregar esta aba/);
    assert.match(await page.locator('#ir-tab-retry').innerText(), /Tentar novamente/);
    assert.equal(await page.locator('#ir-list').isVisible(), false, 'o conteúdo da aba anterior não fica no lugar');
    assert.equal(await page.locator('#ir-list .ir-proposal').isVisible().catch(() => false), false);

    await page.evaluate(() => { /** @type {any} */ (window).__failHistory = false; });
    await page.click('#ir-tab-history');
    await page.locator('#ir-tab-error').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#ir-list').isVisible(), true);
    assert.equal(await page.locator('#ir-list .ir-proposal').count(), 0, 'Histórico não mistura a fila de propostas');
  }, { failHistory: true });
});

test('botão tentar novamente recarrega a aba ativa e mostra o carregamento', async () => {
  await withPage(async page => {
    await page.click('#ir-tab-history');
    await page.locator('#ir-tab-error').waitFor({ state: 'visible' });
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__failHistory = false;
      w.__holdNames.push('history');
    });
    await page.click('#ir-tab-retry');
    await page.locator('#ir-tab-loading-text').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#ir-list').isVisible(), false);
    await page.waitForFunction(() => Boolean(/** @type {any} */ (window).__releases.history));
    await page.evaluate(() => /** @type {any} */ (window).__release('history'));
    await page.locator('#ir-tab-loading-text').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#ir-list').isVisible(), true);
  }, { failHistory: true });
});

test('(d) busca pendente não apaga o erro da aba para onde o usuário trocou', async () => {
  await withPage(async page => {
    // Digita e troca de aba no mesmo instante, antes do debounce de 200 ms:
    // o refiltro pendente não pode apagar o erro da aba que falhou.
    await page.evaluate(() => {
      const input = /** @type {HTMLInputElement} */ (document.getElementById('ir-query'));
      input.value = 'Loja';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      /** @type {HTMLElement} */ (document.querySelector('[data-ir-tab="history"]')).click();
    });
    await page.locator('#ir-tab-error').waitFor({ state: 'visible' });
    await page.evaluate(() => new Promise(resolve => { setTimeout(resolve, 350); }));
    assert.equal(await page.locator('#ir-tab-error').isVisible(), true, 'a busca da aba anterior não pode apagar o erro da aba atual');
    assert.match(await page.locator('#ir-tab-error').innerText(), /Não foi possível carregar esta aba/);
    assert.equal(await page.locator('#ir-tab-retry').isVisible(), true, 'o botão de nova tentativa continua à vista');
    assert.equal(await page.locator('#ir-list').isVisible(), false, 'conteúdo vazio/antigo não substitui o erro');

    await page.evaluate(() => { /** @type {any} */ (window).__failHistory = false; });
    await page.click('#ir-tab-retry');
    await page.locator('#ir-tab-error').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('root').getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#ir-list').isVisible(), true, 'a aba ainda pode ser carregada pela nova tentativa');
  }, { failHistory: true });
});

const requestUrls = page => page.evaluate(() => /** @type {any} */ (window).__requests.map(request => request.url));
const sampleCount = async page => (await requestUrls(page)).filter(url => url.includes('/samples?')).length;
const refresh = page => page.evaluate(() => /** @type {any} */ (window).__refresh());
const uberSamples = page => page.locator('.ir-proposal').filter({ has: page.locator('[data-proposal-id="pre-uber"]') }).locator('.ir-evidence');

test('(a) rejeita fila incompleta e mantém a busca integral após falha de amostra', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__queueOverride = { ok: true, snapshotRevision: 'snapshot-2', proposals: [], skippedIds: [], status: w.__status };
    });
    await refresh(page);
    assert.equal(await page.locator('#ir-tab-error').isVisible(), true);
    assert.equal(await page.locator('#ir-list').isVisible(), false);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__queueOverride = null;
      w.__sampleReplies.push({ ok: false, error: 'sdk_busy' });
    });
    await page.click('#ir-tab-retry');
    await uberSamples(page).locator('summary').click();
    await uberSamples(page).getByRole('button', { name: 'Tentar novamente' }).waitFor();
    await search(page, 'ifood');
    assert.equal(await page.locator('.ir-proposal').count(), 1);
    assert.equal(await page.locator('[data-proposal-id="regular-ifood"]').isVisible(), true);
    assert.equal(await sampleCount(page), 1);
  });
});

test('(b) falha de amostra sobrevive a render, toggle e troca de aba até retry explícito', async () => {
  await withPage(async page => {
    const panel = uberSamples(page);
    const summary = panel.locator('summary');
    await page.evaluate(() => /** @type {any} */ (window).__sampleReplies.push({ ok: false, error: 'sdk_busy' }));
    await panel.evaluate(node => { /** @type {HTMLDetailsElement} */ (node).open = true; });
    await page.waitForTimeout(30);
    assert.equal(await sampleCount(page), 0);
    await panel.evaluate(node => { /** @type {HTMLDetailsElement} */ (node).open = false; });
    await summary.press('Enter');
    await panel.getByRole('button', { name: 'Tentar novamente' }).waitFor();
    await search(page, 'uber');
    await page.click('#ir-tab-history');
    await page.click('#ir-tab-proposals');
    await summary.click();
    await summary.press('Space');
    assert.equal(await sampleCount(page), 1);
    const retry = panel.getByRole('button', { name: 'Tentar novamente' });
    await retry.press('Enter');
    await panel.locator('.ir-evidence-grid').waitFor();
    assert.equal(await sampleCount(page), 2);
    assert.equal(await summary.evaluate(node => document.activeElement === node), true);
  });
});

async function holdSamples(page, count) {
  await page.evaluate(amount => {
    const w = /** @type {any} */ (window);
    for (let index = 0; index < amount; index++) w.__sampleReplies.push({ hold: true });
  }, count);
}

async function releaseSample(page, index, description) {
  await page.waitForFunction(i => Boolean(/** @type {any} */ (window).__sampleReleases[i]), index);
  await page.evaluate(({ index, description }) => {
    /** @type {any} */ (window).__sampleReleases[index]({
      evidence: { positive: [{ date: 20260820, importedPayee: description }], contradictory: [] },
    });
  }, { index, description });
}

test('(c) amostra tardia da outra aba não altera o painel atual', async () => {
  await withPage(async page => {
    await holdSamples(page, 2);
    await uberSamples(page).locator('summary').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__sampleReleases.length === 1);
    await page.click('#ir-tab-history');
    await page.locator('.ir-application').first().waitFor();
    await page.click('#ir-tab-proposals');
    await releaseSample(page, 1, 'Resposta atual');
    await uberSamples(page).getByText('Resposta atual').waitFor();
    await releaseSample(page, 0, 'Resposta antiga');
    await page.waitForTimeout(30);
    assert.doesNotMatch(await uberSamples(page).innerText(), /Resposta antiga/);
    assert.equal(await sampleCount(page), 2);
  });
});

test('(e) fila completa com item pulado e falha de refresh preservam a edição vazia fora do filtro e da aba', async () => {
  await withPage(async page => {
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.fill('');
    await search(page, 'não corresponde');
    await page.click('#ir-tab-history');
    await page.evaluate(() => /** @type {any} */ (window).__failDetailIds = ['payee-nota']);
    await page.click('#ir-tab-proposals');
    await page.locator('#ir-skipped').waitFor();
    assert.match(await page.locator('#ir-summary').innerText(), /1 nova/);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__failDetailIds = [];
      w.__loadFailures.proposals = 'queue_down';
    });
    await refresh(page);
    await page.locator('#ir-tab-error').waitFor();
    await page.evaluate(() => delete /** @type {any} */ (window).__loadFailures.proposals);
    await page.click('#ir-tab-retry');
    await search(page, '');
    assert.equal(await input.inputValue(), '');
  }, { proposals: [PAYEE_PROPOSAL], details: PAYEE_DETAIL });
});

test('(f) refresh cancela amostra pendente e reconcilia apenas uma nova carga', async () => {
  await withPage(async page => {
    await holdSamples(page, 2);
    await uberSamples(page).locator('summary').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__sampleReleases.length === 1);
    await refresh(page);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__sampleAborts), 1);
    await releaseSample(page, 0, 'Resposta cancelada');
    assert.equal(await uberSamples(page).getByText('Resposta cancelada').count(), 0);
    await releaseSample(page, 1, 'Resposta do refresh');
    await uberSamples(page).getByText('Resposta do refresh').waitFor();
    await search(page, 'uber');
    assert.equal(await sampleCount(page), 2);
  });
});

test('expansão salva em Dobras é reconciliada na primeira carga', async () => {
  await withPage(async page => {
    await uberSamples(page).locator('.ir-evidence-grid').waitFor();
    assert.equal(await sampleCount(page), 1);
    await search(page, 'ifood');
    await search(page, '');
    assert.equal(await uberSamples(page).locator('.ir-evidence-grid').isVisible(), true);
    assert.equal(await sampleCount(page), 1);
  }, { afterRender: page => page.evaluate(() => {
    /** @type {any} */ (window).Dobras = { get: key => key === 'import-regras.proposta.pre-uber.amostras', set: () => {} };
  }) });
});

for (const tab of ['proposals', 'conflicts', 'history', 'integrity']) {
  test(`aba ${tab} anuncia falha e oferece retry pelo teclado`, async () => {
    await withPage(async page => {
      await page.evaluate(tab => /** @type {any} */ (window).__loadFailures[tab] = 'offline', tab);
      if (tab === 'proposals') await refresh(page);
      else await page.click('#ir-tab-' + tab);
      await page.locator('#ir-tab-error').waitFor();
      assert.equal(await page.locator('#ir-tabs').isVisible(), true);
      await page.evaluate(tab => delete /** @type {any} */ (window).__loadFailures[tab], tab);
      await page.locator('#ir-tab-retry').press('Enter');
      await page.locator('#ir-tab-error').waitFor({ state: 'hidden' });
      const selector = { proposals: '.ir-proposal', conflicts: '.ir-proposal', history: '.ir-application', integrity: '#ir-integrity-panel' }[tab];
      await page.locator(selector).first().waitFor();
      assert.equal(await page.locator('#ir-panel').evaluate(node => document.activeElement === node), true);
    });
  });
}

test('valida a versão da amostra e aceita vazio com uma revisão mais recente', async () => {
  await withPage(async page => {
    const panel = uberSamples(page);
    await page.evaluate(() => {
      /** @type {any} */ (window).__sampleReplies.push(
        { version: 2 },
        { snapshotRevision: 'snapshot-2', evidence: { positive: [], contradictory: [] } },
      );
    });
    await panel.locator('summary').click();
    await panel.getByRole('button', { name: 'Tentar novamente' }).click();
    await panel.getByText('Nenhuma amostra disponível.').waitFor();
    await panel.locator('summary').click();
    await panel.locator('summary').click();
    assert.equal(await sampleCount(page), 2);
  });
});

test('amostra obsoleta oferece atualizar a fila', async () => {
  await withPage(async page => {
    const panel = uberSamples(page);
    await page.evaluate(() => /** @type {any} */ (window).__sampleReplies.push({ ok: false, error: 'proposal_stale' }));
    await panel.locator('summary').click();
    await page.evaluate(() => { /** @type {any} */ (window).__revision = 'snapshot-2'; });
    await panel.getByRole('button', { name: 'Atualizar fila' }).click();
    await panel.locator('.ir-evidence-grid').waitFor();
    assert.deepEqual(await requestUrls(page), [
      '/api/import-rules/proposals/queue', '/api/import-rules/proposals/pre-uber/samples?version=1',
      '/api/import-rules/proposals/queue', '/api/import-rules/proposals/pre-uber/samples?version=1',
    ]);
  });
});

test('releitura em segundo plano: o nome em edição segue à mão e fica, com o foco', async () => {
  await withPage(async page => {
    const input = page.locator('[data-payee-name="payee-nota"]');
    await input.fill('Mercado');
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__holdNames = ['queue'];
      w.__refresh();
    });
    await page.waitForFunction(() => Boolean(/** @type {any} */ (window).__releases.queue));
    await input.fill('Mercado Novo', { timeout: 1000 });
    await input.evaluate(el => { el.dataset.antes = '1'; });
    await page.evaluate(() => /** @type {any} */ (window).__release('queue'));
    await page.waitForFunction(() => !document.querySelector('[data-payee-name][data-antes]'));
    assert.equal(await input.inputValue(), 'Mercado Novo');
    assert.equal(await input.evaluate(el => el === document.activeElement), true);
  }, { status: PAYEE_STATUS, proposals: [PAYEE_PROPOSAL], details: PAYEE_DETAIL });
});
