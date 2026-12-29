// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const {
  ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs,
  loadWebScripts, assertNoOverflow,
} = require('./_web-harness.js');

const STATUS = {
  ok: true,
  job: null,
  lastSuccessfulRun: { status: 'completed', startedAt: '2026-08-21T12:00:00.000Z', completedAt: '2026-08-21T12:00:02.400Z', transactionCount: 18 },
  proposalCounts: { new: 2, conflict: 1 },
  proposalCountsByConfidence: { new: { high: 1, medium: 1, low: 0 }, conflict: { low: 1 } },
};
const PROPOSALS = [
  { id: 'pre-uber', kind: 'pre', confidence: 'high', status: 'new',
    metrics: { occurrences: 4, positiveCount: 4, contradictoryCount: 0, onBudgetMatches: 5, offBudgetExposure: 0 }, conflicts: [] },
  { id: 'regular-ifood', kind: 'regular', confidence: 'medium', status: 'new',
    metrics: { occurrences: 3, positiveCount: 2, aiPositiveCount: 2, contradictoryCount: 1, onBudgetMatches: 4, offBudgetExposure: 0 }, conflicts: [] },
];
const DETAILS = {
  'pre-uber': {
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        { field: 'payee', op: 'is', label: 'Uber' }],
      actions: [{ field: 'payee', op: 'set', label: 'Uber' }],
      facets: { accounts: ['Card'], categories: [], payees: ['Uber'] },
    },
    evidence: { positive: [{ id: 'tx-1', date: 20260820, account_name: 'Card', amount: -3200 }], contradictory: [] },
  },
  'regular-ifood': {
    presentation: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        { field: 'category', op: 'is', label: 'Sem categoria' },
        { field: 'payee', op: 'is', label: 'iFood' }],
      actions: [{ field: 'category', op: 'set', label: 'Restaurantes' }],
      facets: { accounts: ['Conta'], categories: ['Restaurantes'], payees: ['iFood'] },
    },
    evidence: { positive: [], contradictory: [] },
  },
};

async function render(page, locale, options = {}) {
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'automacao.html'), 'utf8');
  const { createLocaleContext } = require('../lib/i18n.js');
  const { localizeTemplate } = require('../lib/localized-template.js');
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><main class="db-main" id="root">${localizeTemplate(partial, createLocaleContext(locale))}</main>`);
  if (options.hash) await page.evaluate(hash => { window.location.hash = hash; }, options.hash);
  await addAppCss(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
  await installLocale(page, locale);
  await installSharedFormatters(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.Fmt = w.Locale.fmt;
    for (const name of ['fmtDateFull', 'fmtDayMonth', 'fmtSigned', 'fmtPercent']) w[name] = w.Locale.fmt[name];
  });
  await installDomStubs(page);
  await page.evaluate(({ status, proposals, details }) => {
    const w = /** @type {any} */ (window);
    w.showToast = () => {};
    w.confirmDialog = async () => true;
    const requestData = async url => {
      if (String(url).endsWith('/import-rules/status')) return status;
      if (String(url).endsWith('/import-integrity/status')) return { ok: true, status: 'ok', anomalies: [], inspected: 0, coverage: 'local' };
      if (String(url).endsWith('/proposals/queue')) {
        return { ok: true, snapshotRevision: 'fixture', status, skippedIds: [],
          proposals: proposals.filter(item => item.status === 'new').map(item => ({
            ...item, semanticKey: item.id, version: 1, presentation: details[item.id].presentation,
            conflictLabels: {}, hasSamples: Boolean(details[item.id].evidence.positive.length),
          })) };
      }
      if (String(url).includes('/samples?')) {
        return { ok: false, error: 'sdk_busy' };
      }
      if (String(url).includes('/proposals/details')) {
        const ids = (new URL(String(url), 'http://actual.test').searchParams.get('ids') || '').split(',');
        return { ok: true, details: ids.map(id => ({ id, ok: true, proposal: proposals.find(item => item.id === id), ...details[id] })) };
      }
      if (String(url).includes('/proposals')) {
        const parsed = new URL(String(url), 'http://actual.test');
        const confidence = parsed.searchParams.get('confidence');
        return { ok: true, proposals: proposals.filter(item => item.status === parsed.searchParams.get('status') && (!confidence || item.confidence === confidence)) };
      }
      if (String(url).includes('/applications')) return { ok: true, applications: [] };
      return { ok: true };
    };
    w.cachedFetch = async url => ({ data: await requestData(url), fromCache: false });
    w.fetch = async url => ({ ok: true, status: 200, json: async () => requestData(url) });
  }, { status: options.status || STATUS, proposals: options.proposals || PROPOSALS, details: options.details || DETAILS });
  await loadWebScripts(page, ['lib/page.js', 'import-rules-model.js', 'import-rules.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.automacao.init(document.getElementById('root')));
  await page.locator('#ir-content').waitFor({ state: 'visible', timeout: 15000 });
}

test('AUTOMAÇÃO: o hash do sino abre direto na aba de conflitos ou integridade', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await render(page, 'pt-BR', { hash: '#ir-tab-conflicts' });
  assert.equal(await page.locator('#ir-tab-conflicts').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#ir-tab-proposals').getAttribute('aria-selected'), 'false');
  assert.equal(await page.locator('#ir-panel').getAttribute('aria-labelledby'), 'ir-tab-conflicts');
});

test('AUTOMAÇÃO: inglês localiza resumo, abas, filtros e cartões sem perder os números', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await render(page, 'en');
  assert.equal((await page.locator('#ir-head .phead-month').innerText()).trim(), 'Import automation');
  assert.match(await page.locator('#ir-head').innerText(), /No rule is applied without your confirmation\./);
  assert.equal(await page.locator('#ir-analyze').innerText(), 'Analyze now');
  assert.deepEqual(await page.locator('#ir-tabs .ir-tab').evaluateAll(els => els.map(el => el.textContent.trim())),
    ['Proposals', 'Conflicts', 'History', 'Integrity', 'Duplicate payees']);
  const summary = await page.locator('#ir-summary').innerText();
  assert.match(summary, /Latest analysis/);
  assert.match(summary, /18 transactions in the budget/);
  assert.match(summary, /2\.4 s/);
  assert.match(summary, /2 new · 1 conflict/);
  const list = await page.locator('#ir-list').textContent();
  assert.match(list, /Payee/);
  assert.match(list, /Category/);
  assert.match(list, /Confidence High/);
  assert.match(list, /Confidence Medium/);
  assert.match(list, /4 positive/);
  assert.match(list, /2 positive · 2 from AI/);
  assert.match(list, /1 contradictory/);
  assert.doesNotMatch(list, /Favorecido|Categoria|Confiança|positivas|contraditórias/);
  assert.equal(await page.locator('#ir-selected-count').innerText(), '0 selected');
  assert.equal(await page.locator('#ir-reject').innerText(), 'Reject');
  assert.equal(await page.locator('#ir-apply').innerText(), 'Approve and apply');
  assert.equal(await page.locator('#ir-query').getAttribute('placeholder'), 'Payee, category or rule');
  const samples = page.locator('.ir-evidence').first();
  await samples.locator('summary').press('Enter');
  await samples.getByRole('button', { name: 'Try again' }).waitFor();
  assert.match(await samples.innerText(), /Could not load the samples/);
  await assertNoOverflow(page, { label: 'Automação en desktop' });
});

test('AUTOMAÇÃO: zero usa plural em inglês e pt-BR', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const zeroStatus = { ...STATUS, proposalCounts: { new: 1, conflict: 0 },
    proposalCountsByConfidence: { new: { high: 1, medium: 0, low: 0 }, conflict: { low: 0 } } };
  const zeroProposal = { ...PROPOSALS[0], metrics: { ...PROPOSALS[0].metrics, contradictoryCount: 0 } };
  const zeroDetails = { 'pre-uber': DETAILS['pre-uber'] };
  for (const locale of /** @type {Array<'en'|'pt-BR'>} */ (['en', 'pt-BR'])) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await render(page, locale, { status: zeroStatus, proposals: [zeroProposal], details: zeroDetails });
    const summary = await page.locator('#ir-summary').innerText();
    const list = await page.locator('#ir-list').textContent();
    if (locale === 'en') {
      assert.match(summary, /0 conflicts/);
      assert.doesNotMatch(summary, /0 conflict(?!s)/);
      assert.match(list, /0 contradictory/);
      assert.doesNotMatch(list, /0 contradictor(?!y)/);
    } else {
      assert.match(summary, /0 conflitos/);
      assert.doesNotMatch(summary, /0 conflito(?!s)/);
      assert.match(list, /0 contraditórias/);
      assert.doesNotMatch(list, /0 contraditória(?!s)/);
    }
    await page.close();
  }
});

test('AUTOMAÇÃO: pt-BR mantém os textos de hoje no iPhone', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await render(page, 'pt-BR');
  assert.equal((await page.locator('#ir-head .phead-month').innerText()).trim(), 'Automação');
  assert.match(await page.locator('#ir-summary').innerText(), /18 lançamentos no orçamento/);
  assert.match(await page.locator('#ir-list').innerText(), /Favorecido/);
  assert.equal(await page.locator('#ir-selected-count').innerText(), '0 selecionadas');
  await assertNoOverflow(page, { label: 'Automação pt-BR iPhone' });
});

