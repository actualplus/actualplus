'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// M10: o rótulo do mês da última extração Open Finance saía no mês ANTERIOR
// para qualquer browser a leste de São Paulo. A causa era o construtor de
// data em fuso LOCAL — `new Date(y, m-1, 1)` — formatado depois em BRT: o
// dia 1 a 00:00 num fuso +14 é o dia anterior às 07:00 BRT, e o mês caía
// junto. O fix ancora em `Date.UTC(y, m-1, 15)`: o 15 não cruza mês em fuso
// nenhum, então o rótulo fica estável.
//
// O teste roda o CÓDIGO REAL (`fmtOpenFinance` de web/sobre-model.js) em subprocessos com TZs diferentes — um deles (Kiritimati,
// +14) é justamente o que quebrava a versão antiga. Sem o subprocesso, o teste
// passaria no fuso da máquina e a regressão voltaria em silêncio.

const TZS = ['UTC', 'America/Sao_Paulo', 'Pacific/Kiritimati'];

function _fmtDimEmFuso(tz) {
  const script = `
    const { fmtOpenFinance } = require('./web/sobre-model.js');
    process.stdout.write(JSON.stringify(fmtOpenFinance('2026-08')));
  `;
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, TZ: tz },
  });
  assert.equal(child.status, 0, `TZ=${tz} falhou: ${child.stderr}`);
  return JSON.parse(child.stdout);
}

for (const tz of TZS) {
  test(`fmtOpenFinance: '2026-08' rotula o mês "agosto de 2026" no título sob TZ=${tz}`, () => {
    const r = _fmtDimEmFuso(tz);
    assert.equal(r.title, 'agosto de 2026',
      `sob TZ=${tz} o mês saiu "${r.title}" — a âncora de data cruzou mês no fuso`);
  });
}
