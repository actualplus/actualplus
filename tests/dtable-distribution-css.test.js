'use strict';
require('./_setup');

// Guardiões estáticos da distribuição de colunas de `.dtable` (D1, D7): leem o
// CSS e o JS de web/. Os renderizados (D2–D5) ficam em dtable-distribution.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('D1 — cada template --cols de .dtable tem no máximo um `1fr`', () => {
  const offenders = [];
  for (const file of ['relatorios.js', 'forecast.js', 'plano.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'web', file), 'utf8');
    // pega o valor de cada --cols / --cols-sm / --cols-lg dentro de style="..."
    for (const m of src.matchAll(/--cols(?:-sm|-lg)?\s*:\s*([^;"'`]+)/g)) {
      const tpl = m[1];
      const frs = (tpl.match(/\b[\d.]*fr\b/g) || []).length;
      if (frs > 1) offenders.push(`${file}: "${tpl.trim()}" tem ${frs} tracks fr`);
    }
  }
  assert.deepEqual(offenders, [],
    'template com mais de um `1fr` — a sobra tem de ir para UMA coluna só:\n' + offenders.join('\n'));
});

// ─── D7: .txn-row / .sched-row (Transações, Contas, Dashboard) ───────────────
test('D7 — .txn-row/.sched-row não usam track `auto` (largura por linha desalinha o valor)', () => {
  // `auto` num grid row-a-row dá largura POR LINHA: a coluna de valor variava
  // até 29px de linha para linha em /transacoes e os números não formavam
  // bloco. O papel MONEY é `minmax(<piso>, var(--dt-money))`; SECONDARY é
  // `minmax(<piso>, max-content)` (o `.txn-cat` tem `max-width` próprio).
  const css = fs.readFileSync(path.join(ROOT, 'web', 'app.css'), 'utf8');
  const offenders = [];
  const blocks = Array.from(
    css.matchAll(/([^{}]*\.(?:txn-row|sched-row)(?![\w-])[^{}]*)\{([^}]*grid-template-columns[^}]*)\}/g),
    (m) => ({ sel: m[1].trim().replace(/\s+/g, ' '), tpl: (m[2].match(/grid-template-columns:\s*([^;}]+)/) || [])[1] || '' }),
  );
  assert.ok(blocks.length >= 4, `esperava ≥4 blocos .txn-row/.sched-row com grid-template-columns, achei ${blocks.length}`);
  for (const b of blocks) {
    // `var(--cols, ...)` no default do .sched-row: olha só o fallback.
    const tpl = b.tpl.replace(/var\(--cols[a-z-]*,\s*/g, '').replace(/\)\s*$/, '');
    if (/(^|\s)auto(\s|$)/.test(tpl)) {
      offenders.push(`${b.sel}: "${b.tpl.trim()}" — track \`auto\` (largura por linha)`);
    }
  }
  assert.deepEqual(offenders, [],
    'D7 — .txn-row/.sched-row com track `auto`:\n' + offenders.join('\n'));
});
