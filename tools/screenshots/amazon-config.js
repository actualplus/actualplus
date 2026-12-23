'use strict';
// Capturas da integração Amazon em Configuração → Integrações, com fixtures sintéticas.
// Uso: node tools/screenshots/amazon-config.js [pasta-de-saída]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { renderConfig } = require('../../tests/_configuracao-harness');
const { FULL_RESULT, fixture } = require('../../tests/_amazon-ui-fixtures');

const WIDTHS = [360, 390, 412, 440, 1440];
const COVERAGE = FULL_RESULT.coverage;
const SCENARIOS = [
  { name: 'vazio', options: { state: 'none' } },
  { name: 'meio-conectado', options: { state: 'active' } },
  { name: 'meio-parcial', options: { state: 'active' }, query: true },
  { name: 'cheio', options: { state: 'active', query: { ok: true, ...FULL_RESULT, coverage: { ...COVERAGE, complete: true, stopReason: 'no_next_page', error: undefined } } }, query: true },
  { name: 'sessao-invalida', options: { state: 'active', query: { ok: false, error: 'AMAZON_SESSION_INVALID' } }, query: true },
  { name: 'sessao-incompleta', options: { state: 'none', sessionError: 'AMAZON_SESSION_INCOMPLETE' }, save: 'session-id=SEM-LOGIN' },
];

async function main() {
  const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-shots-'));
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const width of WIDTHS) {
      for (const scenario of SCENARIOS) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await renderConfig(page);
        await fixture(page, scenario.options);
        if (scenario.query) {
          await page.click('[data-amz="query"]');
          await page.waitForFunction(() => document.getElementById('amz-feedback').textContent
            || document.getElementById('amz-results').textContent);
        }
        if (scenario.save) {
          await page.fill('#amz-cookie', scenario.save);
          await page.click('[data-amz="save"]');
          await page.waitForFunction(() => document.getElementById('amz-feedback').textContent.length > 0);
        }
        await page.locator('.cfg-amz').screenshot({ path: path.join(out, `amazon-${scenario.name}-${width}.png`) });
        await page.close();
      }
    }
  } finally { await browser.close(); }
  process.stdout.write(`${out}\n`);
}

main().catch(error => { process.stderr.write(`${error.message}\n`); process.exit(1); });
