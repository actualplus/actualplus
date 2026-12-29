#!/usr/bin/env node
'use strict';
// nice -n 10 node tests/_calendario-auditar.js '^(dates|parcelas)\.test\.js$'
// Sem filtro, lista candidatos da suíte rápida que leem o relógio diretamente.
// Com filtro, executa somente os arquivos selecionados. Cada linha indica a
// primeira célula verde e a primeira vermelha, ou se a falha foi constante.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DAYS, HOURS, ZONES } = require('./_calendario-matriz.js');

const root = path.join(__dirname, '..');
const directClock = /\b(?:new\s+Date\(\s*\)|Date\(\s*\)|Date\.now\(\s*\))/;
const selection = spawnSync(process.execPath, ['scripts/test-subset.js', 'fast', '--listar'],
  { cwd: root, encoding: 'utf8' });
assert.equal(selection.status, 0, selection.stderr);
const fast = selection.stdout.trim().split('\n');
const filter = process.argv[2] && new RegExp(process.argv[2]);
const files = fast.filter(file => filter ? filter.test(path.basename(file))
  : directClock.test(fs.readFileSync(path.join(root, file), 'utf8')));
assert.ok(files.length > 0 && files.length < fast.length, 'Selecione um subconjunto de arquivos.');
if (!filter) {
  console.log(files.join('\n'));
} else {
  audit(files);
}

function readCell(files, zone, day, hour) {
  const result = spawnSync(process.execPath,
    ['--test', '--test-concurrency=2', '--test-reporter=./tests/_calendario-reporter.js', '--require', './tests/_setup.js',
      '--require', './tests/_calendario-relogio.js', ...files],
    {
      cwd: root, encoding: 'utf8', timeout: 90_000, maxBuffer: 12 * 1024 * 1024,
      env: { ...process.env, TZ: zone, CALENDARIO_TESTE_INSTANTE: `${day}T${hour}-03:00` },
    });
  assert.ok(result.status === 0 || result.status === 1, result.error?.message || result.stderr);
  const statuses = new Map(JSON.parse(result.stdout).map(([file, failures]) =>
    [path.relative(root, file), failures]));
  assert.equal(statuses.size, files.length, result.stderr);
  return statuses;
}

function audit(files) {
  const counts = new Map(files.map(file => [file, { falhas: new Map() }]));
  const hours = process.env.CALENDARIO_AUDITAR_HORAS?.split(',') || HOURS;
  const days = process.env.CALENDARIO_AUDITAR_DIAS?.split(',') || DAYS;
  for (const zone of ZONES) {
    for (const day of days) {
      for (const hour of hours) {
        for (const [file, failures] of readCell(files, zone, day, hour)) {
          const label = `${day} ${hour} BRT em ${zone}`;
          const summary = counts.get(file);
          if (failures.length === 0) summary.passou ??= label;
          for (const name of failures) summary.falhas.set(name, summary.falhas.get(name) ?? label);
        }
      }
    }
  }
  for (const [file, { passou, falhas }] of counts) {
    if (passou) console.log(`${file} passou em ${passou}.`);
    for (const [name, first] of falhas) console.log(`${file} falhou em ${first}: ${name}`);
  }
}
