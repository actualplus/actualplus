'use strict';
require('./_setup');

// QA visual dos e-mails: a CLI abre o Chromium e grava os PNGs de cada relatório.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('email QA CLI renders fourteen overflow-free PNGs (dark-only)', { timeout: 240_000 }, () => {
  const repoRoot = path.join(__dirname, '..');
  const qaRoot = path.join(repoRoot, '.qa-scratch');

  {
    const outDir = path.join(qaRoot, 'email-dark');
    fs.rmSync(outDir, { recursive: true, force: true });

    const result = spawnSync(process.execPath, [
      'scripts/email-qa.js',
      '--out', path.relative(repoRoot, outDir),
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 120_000,
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const pngs = fs.readdirSync(outDir).filter(name => name.endsWith('.png')).sort();
    assert.equal(pngs.length, 14);

    const outputLines = result.stdout.trim().split('\n');
    assert.ok(
      // Semanal e Executivo não têm mais PNG: Destino e Maiores categorias são
      // HTML. Só a Evolução anual do Big 4 continua rasterizada.
      outputLines.includes('CHART_PAYLOADS:{"big4":1}'),
      `QA deve confirmar payloads PNG reais nos documentos com gráficos:\n${result.stdout}`,
    );
    const summary = JSON.parse(outputLines.at(-1));
    assert.deepEqual(summary, {
      reports: 7,
      captures: 14,
      overflowFailures: 0,
      pageErrors: 0,
    });
  }
});
