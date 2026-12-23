#!/usr/bin/env node
'use strict';
// @ts-check

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  auditMigration,
  applyMigration,
} = require('../pluggy/migrate-folders.js');

function main() {
  const args = process.argv.slice(2);
  const planIndex = args.indexOf('--plan');
  if (planIndex === -1 || !args[planIndex + 1]) {
    throw new Error(
      'uso: node scripts/migrate-pluggy-folders.js ' +
      '--plan <arquivo> [--apply]',
    );
  }

  const migrationPlan = JSON.parse(fs.readFileSync(
    path.resolve(args[planIndex + 1]),
    'utf8',
  ));
  const baseDir = path.resolve(__dirname, '..', 'openfinance');
  const apply = args.includes('--apply');
  const result = apply
    ? applyMigration({
        baseDir,
        migrationPlan,
        assertDaemonStopped: () =>
          spawnSync(
            'systemctl',
            ['is-active', '--quiet', 'actualplus'],
          ).status !== 0,
      })
    : auditMigration({ baseDir, migrationPlan });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.safeToApply) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
}
