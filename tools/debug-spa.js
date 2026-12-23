#!/usr/bin/env node
'use strict';
/**
 * SPA navigation debugger — headless, logs in automatically, visits each page,
 * reports console errors and whether data loaded.
 * Usage: FRONTEND_PASSWORD=xxx node tools/debug-spa.js
 */
const { chromium } = require('playwright');

const BASE = process.env.DEBUG_URL || 'http://127.0.0.1:8765';
const PASSWORD = process.env.FRONTEND_PASSWORD || '';
const PAGES = ['dashboard', 'contas', 'plano', 'relatorios', 'sobre'];

if (!PASSWORD) {
  console.error('Usage: FRONTEND_PASSWORD=xxx node tools/debug-spa.js');
  process.exit(1);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  /** @type {Array<{type:string, text:string}>} */
  let pageErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      pageErrors.push({ type: msg.type(), text: msg.text() });
    }
  });
  page.on('pageerror', err => {
    pageErrors.push({ type: 'pageerror', text: err.message });
  });

  // Login
  await page.goto(`${BASE}/login`);
  await page.fill('input[name="password"]', PASSWORD);
  await Promise.all([
    page.waitForURL(url => !url.pathname.includes('login'), { timeout: 10000 }),
    page.click('button[type="submit"]'),
  ]);
  console.log(`Logged in — now at: ${page.url()}\n`);

  // Test each page via direct navigation
  for (const key of PAGES) {
    pageErrors = [];
    await page.goto(`${BASE}/${key}`, { waitUntil: 'networkidle', timeout: 15000 });
    await page.waitForTimeout(2500);

    const result = await page.evaluate((k) => {
      const loadingId = { dashboard:'dash-loading', contas:'cnt-loading', categorias:'cat-loading', relatorios:'rel-loading', csp:'csp-loading', sobre:null }[k];
      const contentId = { dashboard:'dash-content', contas:'cnt-content', categorias:'cat-content', relatorios:'rel-content', csp:'csp-content', sobre:'sb-wake' }[k];
      const loading = loadingId ? document.getElementById(loadingId) : null;
      const content = contentId ? document.getElementById(contentId) : null;
      return {
        url: location.href,
        pagesKeys: Object.keys(window.Pages || {}),
        currentPage: window._currentPage || null,
        loadingHidden: loading ? loading.hidden : null,
        contentHidden: content ? content.hidden : null,
        contentText: content ? content.textContent?.slice(0, 80).trim() : null,
      };
    }, key);

    const dataLoaded = result.contentHidden === false;
    const stillLoading = result.loadingHidden === false;
    console.log(`── ${key} ──`);
    console.log(`   URL:          ${result.url.replace(BASE, '')}`);
    console.log(`   Pages keys:   [${result.pagesKeys.join(', ')}]`);
    console.log(`   Data loaded:  ${dataLoaded}  (loading=${stillLoading})`);
    if (result.contentText) console.log(`   Content text: "${result.contentText}"`);
    if (pageErrors.length > 0) {
      console.log('   ERRORS:');
      pageErrors.forEach(e => console.log(`     [${e.type}] ${e.text}`));
    } else {
      console.log('   Errors: none');
    }
    console.log();
  }

  // Test SPA navigation: start on contas, click to each other page
  console.log('═══ SPA navigation test (from /contas) ═══\n');
  pageErrors = [];
  await page.goto(`${BASE}/contas`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);

  for (const target of PAGES) {
    pageErrors = [];
    await page.evaluate(k => {
      const a = document.querySelector(`a[href="/${k}"]`);
      if (a) { a.click(); return true; }
      return false;
    }, target);
    await page.waitForTimeout(2500);

    const result = await page.evaluate((k) => {
      const contentId = { dashboard:'dash-content', contas:'cnt-content', categorias:'cat-content', relatorios:'rel-content', csp:'csp-content', sobre:'sb-wake' }[k];
      const loadingId = { dashboard:'dash-loading', contas:'cnt-loading', categorias:'cat-loading', relatorios:'rel-loading', csp:'csp-loading', sobre:null }[k];
      const content = contentId ? document.getElementById(contentId) : null;
      const loading = loadingId ? document.getElementById(loadingId) : null;
      return {
        url: location.href,
        dataLoaded: content ? !content.hidden : null,
        stillLoading: loading ? !loading.hidden : null,
      };
    }, target);

    const status = result.dataLoaded ? '✓' : result.stillLoading ? 'LOADING…' : '✗ no data';
    console.log(`  → ${target.padEnd(12)} ${status}  (url=${result.url.replace(BASE,'')})${pageErrors.length ? '  ERRORS: ' + pageErrors.map(e=>e.text).join('; ') : ''}`);

    // Go back to contas for next iteration
    await page.goto(`${BASE}/contas`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
  }

  await browser.close();
}

main().catch(e => { console.error(e.message); process.exit(1); });
