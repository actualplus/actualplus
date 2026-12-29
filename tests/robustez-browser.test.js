'use strict';
// @ts-check
require('./_setup');

/**
 * Perturbações em todas as páginas de `PAGES` e em todas as rotas que cada uma
 * chama (descobertas na carga, sem lista à mão). Página ou rota nova entra
 * sozinha. `ROBUSTEZ_PAGES=a,b` restringe a rodada ao depurar.
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { PAGES } = require('../daemon/chrome.js');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const invariants = require('./_robustez-invariantes.js');
const h = require('./_robustez.js');
const known = require('./_robustez-conhecidas.js');

const PARALLEL = Math.min(6, require('node:os').availableParallelism());

test('falha, atraso e troca de página em todas as telas', { timeout: 600000 }, async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const origin = (await h.server.startSweepServer(t, 'pt-BR', 'full')).origin;
  /** @type {Set<string>} */
  const issues = new Set();
  const only = process.env.ROBUSTEZ_PAGES?.split(',');
  const queue = Object.keys(PAGES).filter(key => !only || only.includes(key))
    .flatMap(key => invariants.all.map(check => ({ key, check })));
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { key, check } = job;
      const report = (/** @type {string} */ text) => issues.add(`/${key} | ${check.name} | ${text}`);
      const sweeps = [];
      const open = async options => {
        const sweep = await h.openSweep(browser, origin, options);
        sweeps.push(sweep);
        return sweep;
      };
      const started = Date.now();
      try {
        await check({ key, open, report });
      } catch (error) {
        if (process.env.ROBUSTEZ_TEMPOS) console.log(key, check.name, error);
        report('a varredura não terminou: ' + String(error).split('\n')[0]);
      }
      if (process.env.ROBUSTEZ_TEMPOS) console.log(key, check.name, Date.now() - started);
      await Promise.all(sweeps.map(sweep => sweep.context.close().catch(() => {})));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  const fresh = [...issues].filter(line => !known.has(line)).sort();
  assert.ok(!fresh.length, fresh.join('\n'));
  if (only) return;
  assert.deepEqual([...known.keys()].filter(line => !issues.has(line)), [],
    'exceção que já não ocorre: apague de _robustez-conhecidas.js');
});
