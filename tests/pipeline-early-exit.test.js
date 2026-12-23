'use strict';
// @ts-check
// Os caminhos de saída antecipada (`--force-monthly-spending`, `--force-big4-email`,
// `--monthly-email-of`, sync só da Pluggy…) rodam como processo filho do daemon.
// Se abrem o SDK e não o fecham, o processo fica vivo depois do trabalho feito e
// o trigger nunca é marcado como concluído — o que travou o Orçado vs Realizado.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'orchestration', 'pipeline.js'), 'utf8');

/** Corpo de cada `async function runX(` de nível superior, até o `}` da coluna 0. */
function runners() {
  const out = [];
  for (const match of SOURCE.matchAll(/^async function (run[A-Z]\w*)\(/gm)) {
    const end = SOURCE.indexOf('\n}\n', match.index);
    out.push({ name: match[1], body: SOURCE.slice(match.index, end) });
  }
  return out;
}

test('todo caminho de saída antecipada fecha o SDK num finally', () => {
  const early = runners().filter(r => r.name !== 'runPhases');
  assert.ok(early.length >= 8, `achou ${early.length} runners`);
  for (const runner of early) {
    assert.match(runner.body, /finally\s*\{[\s\S]*await shutdown\(\)/, `${runner.name} sem shutdown() no finally`);
  }
});
