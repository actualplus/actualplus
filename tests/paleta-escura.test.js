'use strict';
// @ts-check
require('./_setup');

/**
 * Paleta escura: foco opaco, papéis de cor (não alocado, receita variável,
 * saída cotidiana, patrimônio) e borda de controle. Estático: lê web/app.css e
 * os consumidores, e carrega Charts do módulo real num contexto de VM.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const css = read('web/app.css');

/** @type {any} */
const ctx = { window: {}, document: {} };
vm.runInNewContext(read('web/charts.js'), ctx);
const Charts = ctx.window.Charts;

/** @type {any} */
const ctx2 = {};
vm.runInNewContext(read('web/transacoes-model.js'), ctx2);

/** @param {string} name */
function token(name) {
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\b`).exec(css);
  assert.ok(m, `token ${name} ausente de web/app.css`);
  return m[1].toLowerCase();
}
/** Cor `fg` com alpha sobre `bg` (canais sRGB), em hex de 6 dígitos. */
function over(fg, a, bg) {
  const ch = (/** @type {string} */ h, /** @type {number} */ i) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2].map(i => Math.round(a * ch(fg, i) + (1 - a) * ch(bg, i)).toString(16).padStart(2, '0')).join('');
}
const SURFACES = () => ['--bg', '--surface', '--surface2', '--surface3'].map(token);

test('foco: o token é opaco e tem ≥3:1 contra todas as superfícies', () => {
  const ring = token('--focus-ring');
  for (const s of SURFACES()) assert.ok(Charts.contrast(ring, s) >= 3, `${ring} sobre ${s}`);
});

test('foco: toda regra :focus-visible com contorno usa o token opaco, sem halo translúcido como único sinal', () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(m => /:focus-visible/.test(m[1]) && !/^\s*@/.test(m[1]));
  assert.ok(rules.length > 30);
  const offenders = [];
  for (const [, sel, body] of rules) {
    const onlyText = !/box-shadow|outline/.test(body);
    if (onlyText) continue; // sublinhado/cor/fundo: sinal próprio, fora do escopo do anel
    const usesRing = /outline:\s*2px solid var\(--focus-ring\)/.test(body);
    if (!usesRing) offenders.push(sel.trim().split('\n').pop());
  }
  assert.deepEqual(offenders, []);
});

test('foco: o halo de hover do botão primário segue translúcido (token separado)', () => {
  assert.match(css, /\.btn--primary:hover:not\(:disabled\)\s*\{[^}]*var\(--accent-ring\)/);
});

test('não alocado e receita variável: marcas ≥3:1 sobre o card e a superfície elevada', () => {
  const surface2 = token('--surface2');
  const free = token('--seg-free-mark');
  // Não alocado é resto: fica entre --seg-free e o tom antigo (#56729c, 3,43:1),
  // no piso de 3:1 do card, para recuar diante de Fixos.
  assert.equal(free, '#4e6a94');
  assert.ok(Charts.contrast(free, surface2) >= 3);
  assert.ok(Charts.contrast(free, surface2) < Charts.contrast('#56729c', surface2));
  assert.ok(Charts.contrast(free, surface2) < 3.2, 'sem folga além do piso: o resto recua');
  // --seg-free segue como a tinta fraca de remanescente redundante.
  assert.equal(token('--seg-free'), '#3d567f');
  const income = token('--income-variable');
  assert.ok(Charts.contrast(over(income, 0.8, surface2), surface2) >= 3, 'receita variável a 80%');
});

test('não alocado e receita variável: os gráficos de comparação vestem as marcas novas', () => {
  assert.match(read('web/forecast.js'), /FC_B4_LIVRE_KEY = '--seg-free-mark'/);
  const rel = read('web/relatorios.js');
  assert.match(rel, /cssVar\('--income-variable'\)/);
  assert.doesNotMatch(rel, /cssVar\('--seg-free'\)/);
});

test('saída cotidiana: papel próprio ≥4,5:1, sem alterar --val-neg dos saldos e desvios', () => {
  const out = token('--val-out');
  for (const s of ['--surface2', '--surface3'].map(token)) assert.ok(Charts.contrast(out, s) >= 4.5);
  assert.match(css, /--val-neg:\s*var\(--red-h\)/);
  assert.match(css, /\.val-out\s*\{\s*color:\s*var\(--val-out\)/);
  // A cor do valor de UM lançamento é decidida só pela função única.
  const model = ctx2.TransacoesModel;
  assert.equal(model.flowValueClass(-10), 'val-out');
  assert.equal(model.flowValueClass(10), 'val-pos');
  assert.equal(model.flowValueClass(0), 'val-pos');
  assert.equal(model.flowValueClass(-10, { transfer: true }), '');
  assert.equal(model.rowValueClass({ amount: -10, flowKind: 'transferencia' }), '');
  assert.equal(model.rowValueClass({ amount: -10 }), 'val-out');
  assert.match(read('web/components.js'), /TrxModel\.rowValueClass\(t\)/);
  assert.match(read('web/transacoes.js'), /TrxModel\.rowValueClass\(t\)/);
  const telas = fs.readdirSync(path.join(__dirname, '..', 'web'))
    .filter((f) => f.endsWith('.js') && f !== 'transacoes-model.js');
  for (const f of telas) {
    assert.doesNotMatch(read(`web/${f}`), /amount\s*<\s*0\s*\?\s*'val-out'\s*:\s*'val-pos'/,
      `${f}: cor de lançamento decidida fora de rowValueClass/flowValueClass`);
  }
  // saldo negativo de Contas continua no vermelho forte
  assert.match(read('web/contas.js'), /neg \? ' val-neg'/);
});

test('pilar: a identidade veste a cor do pilar; warn e fail pintam o estado', () => {
  // O medidor por linha saiu do desenho aprovado (valor, % da base, teto/alvo e
  // situação já dizem o mesmo em texto). A intenção do guardião continua: a cor
  // da ENTIDADE identifica o pilar; o ESTADO (ok/warn/fail) tem cor própria e
  // nunca depende só da cor da série.
  const plano = read('web/plano.js');
  assert.doesNotMatch(plano, /_gaugeHtml|pl-score-gauge/, 'medidor redundante voltou à linha do pilar');
  assert.match(css, /\.pl-score-name::before\s*\{[^}]*background:\s*var\(--pl-pillar-color/);
  assert.match(css, /\.pl-score-atual\s*\{[^}]*color:\s*var\(--pl-pillar-color/);
  assert.match(css, /\.pl-state--ok\s*\{\s*color:\s*var\(--green-l\)/);
  assert.match(css, /\.pl-state--warn\s*\{\s*color:\s*var\(--amber-txt\)/);
  assert.match(css, /\.pl-state--bad\s*\{\s*color:\s*var\(--red-txt\)/);
  assert.match(css, /\.pl-score-row--warn\s*\{\s*box-shadow:\s*inset 2px 0 var\(--amber\)/);
  assert.match(css, /\.pl-score-row--bad\s*\{\s*box-shadow:\s*inset 2px 0 var\(--red\)/);
});

test('patrimônio: Charts.netWorthColors é índigo (positivo) e vermelho (negativo), e Projeção o usa', () => {
  const c = { blue: '#6f8bfa', red: '#f87171', green: '#4ade80' };
  assert.equal(Charts.netWorthColor(1, c), c.blue);
  assert.equal(Charts.netWorthColor(0, c), c.blue);
  assert.equal(Charts.netWorthColor(-1, c), c.red);
  const fc = read('web/forecast.js');
  const nw = fc.slice(fc.indexOf("label: t('chart.netWorth')") - 400, fc.indexOf("label: t('chart.netWorth')") + 900);
  assert.doesNotMatch(nw, /c\.green/);
  assert.match(nw, /Charts\.netWorthColor/);
});

test('controle: borda de campo ≥3:1 contra fundo, card e superfície elevada; cards seguem discretos', () => {
  const b = token('--ctrl-border');
  for (const s of SURFACES()) assert.ok(Charts.contrast(b, s) >= 3, `${b} sobre ${s}`);
  assert.match(css, /\.trx-search\s*\{[^}]*border:\s*1px solid var\(--ctrl-border\)/);
  assert.match(css, /select\.sel\s*\{[^}]*border:\s*1px solid var\(--ctrl-border\)/);
  assert.equal(token('--border'), '#1e293e');
});
