'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { executarCatraca } = require('../scripts/typecheck-catraca.js');

/** Saída de `tsc` simulada com `n` erros por arquivo. @param {Record<string, number>} contagem */
function saidaTsc(contagem) {
  const linhas = Object.entries(contagem).flatMap(([arquivo, n]) => Array.from({ length: n },
    (_, i) => `${arquivo}(${i + 1},1): error TS18047: 'x' is possibly 'null'.`));
  return { status: linhas.length ? 2 : 0, stdout: linhas.join('\n'), stderr: '' };
}

/**
 * @param {Record<string, number>} base
 * @param {{status: number|null, stdout: string, stderr: string}} resultado
 * @param {{argv?: string[], contar?: (arquivo: string) => boolean}} [opcoes]
 */
function rodar(base, resultado, { argv = [], contar } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catraca-'));
  const baseline = path.join(dir, 'baseline.json');
  fs.writeFileSync(baseline, JSON.stringify(base));
  const r = executarCatraca({ nome: 'teste', baseline, rodarTsc: () => resultado, contar, argv });
  return { ...r, gravado: JSON.parse(fs.readFileSync(baseline, 'utf8')) };
}

test('contagem igual ao baseline passa', () => {
  const r = rodar({ 'a.js': 2 }, saidaTsc({ 'a.js': 2 }));
  assert.equal(r.codigo, 0);
  assert.match(r.mensagem, /2 erro\(s\) herdado\(s\)/);
});

test('arquivo que piora reprova, mesmo com --update', () => {
  for (const argv of [[], ['--update']]) {
    const r = rodar({ 'a.js': 1 }, saidaTsc({ 'a.js': 2 }), { argv });
    assert.equal(r.codigo, 1);
    assert.match(r.mensagem, /a\.js: 1 → 2/);
    assert.deepEqual(r.gravado, { 'a.js': 1 });
  }
});

test('arquivo novo com erro reprova', () => {
  const r = rodar({}, saidaTsc({ 'novo.js': 1 }));
  assert.equal(r.codigo, 1);
  assert.match(r.mensagem, /novo\.js: 0 → 1/);
});

test('arquivo que melhora pede --update, que baixa o número', () => {
  const sem = rodar({ 'a.js': 2, 'b.js': 1 }, saidaTsc({ 'a.js': 1 }));
  assert.equal(sem.codigo, 1);
  assert.match(sem.mensagem, /--update/);
  assert.match(sem.mensagem, /b\.js: 1 → 0/);
  const com = rodar({ 'a.js': 2, 'b.js': 1 }, saidaTsc({ 'a.js': 1 }), { argv: ['--update'] });
  assert.equal(com.codigo, 0);
  assert.deepEqual(com.gravado, { 'a.js': 1 });
});

test('--init grava a contagem atual', () => {
  const r = rodar({}, saidaTsc({ 'b.js': 1, 'a.js': 2 }), { argv: ['--init'] });
  assert.equal(r.codigo, 0);
  assert.deepEqual(Object.entries(r.gravado), [['a.js', 2], ['b.js', 1]]);
});

test('arquivos fora do perímetro não são contados', () => {
  const r = rodar({}, saidaTsc({ 'tests/a.test.js': 3 }),
    { contar: arquivo => !arquivo.startsWith('tests/') });
  assert.equal(r.codigo, 0);
});

test('tsc que falha sem erros por arquivo, ou não termina, reprova e não grava', () => {
  const falhas = [
    { status: 1, stdout: 'error TS5023: Unknown compiler option.', stderr: '' },
    { status: 1, stdout: '', stderr: 'Cannot find module' },
    { status: null, stdout: saidaTsc({ 'a.js': 1 }).stdout, stderr: '' },
    { status: 2, stdout: `error TS2688: x\n${saidaTsc({ 'a.js': 1 }).stdout}`, stderr: '' },
  ];
  for (const falha of falhas) {
    for (const argv of [[], ['--update'], ['--init']]) {
      assert.throws(() => rodar({ 'a.js': 2 }, falha, { argv }), /tsc/);
    }
  }
});
