// @ts-check
'use strict';
require('./_setup');

/**
 * Guardião de tipografia, parte estática: lê o CSS, o JS e o HTML de e-mail
 * reais, sem navegador. As medições no Chromium ficam em
 * frontend-tipografia.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const SITE = path.join(ROOT, 'site');
const HAS_SITE = fs.existsSync(SITE);
const SEM_SITE = 'site ausente nesta cópia';

const appCss = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
const siteCss = HAS_SITE ? fs.readFileSync(path.join(SITE, 'site.css'), 'utf8') : null;

// ─── CSS ESTÁTICO: sem cópia nova do reset ─────────────────────────────────

/**
 * Conta declarações de font-family/font fora dos pontos permitidos. Trava a
 * contagem em vez de só checar presença — impede tanto a volta de uma cópia
 * ad hoc quanto a duplicação do próprio reset.
 * @param {string} cssText
 */
function fontDeclarationCounts(cssText) {
  const rules = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  return {
    family: (rules.match(/font-family:\s*[^;]+;/g) || []).length,
    // Lookbehind negativo em "-" exclui a declaração da custom property
    // --font: ..., que também casaria em \bfont:.
    shorthand: rules.match(/(?<!-)\bfont:\s*[^;]+;/g) || [],
  };
}

test('web/app.css declara font-family/font só nos pontos permitidos', () => {
  const counts = fontDeclarationCounts(appCss);
  assert.equal(counts.family, 6,
    `esperado 6 (5 @font-face + body), achei ${counts.family} — controle novo sem fonte? ` +
    'use o reset compartilhado (button,input,optgroup,select,textarea{font:inherit}), não uma cópia');
  assert.deepEqual(counts.shorthand, ['font: inherit;'],
    'deveria haver só o reset único de controle — nova cópia de font:inherit voltou a aparecer');
});

test('site/site.css declara font-family/font só nos pontos permitidos', (t) => {
  if (!siteCss) { t.skip(SEM_SITE); return; }
  const counts = fontDeclarationCounts(siteCss);
  assert.equal(counts.family, 6,
    `esperado 6 (5 @font-face + body), achei ${counts.family}`);
  assert.deepEqual(counts.shorthand, ['font: inherit;'],
    'deveria haver só o reset único de controle');
});

test('--font de web/app.css é textualmente idêntico a Fmt.FONT_STACK', () => {
  const Fmt = require('../lib/format-shared.js');
  const extract = cssText => {
    const m = cssText.match(/--font:\s*([^;]+);/);
    assert.ok(m, '--font não encontrado');
    return m[1].trim();
  };
  const appFont = extract(appCss);
  assert.equal(Fmt.FONT_STACK, appFont, 'lib/format-shared.js FONT_STACK diverge de --font — as duas stacks completas devem ser a mesma string');
});

test('--font de site/site.css é textualmente idêntico a web/app.css', (t) => {
  if (!siteCss) { t.skip(SEM_SITE); return; }
  const extract = cssText => {
    const m = cssText.match(/--font:\s*([^;]+);/);
    assert.ok(m, '--font não encontrado');
    return m[1].trim();
  };
  const appFont = extract(appCss);
  const siteFont = extract(siteCss);
  assert.equal(siteFont, appFont, 'site/site.css diverge de web/app.css em --font');
});

// ─── E-MAIL: Outlook não herda font-family em <table> a partir do <body> ───

test('email: o <style> do head declara font-family para td/th/div/p/span/a/li', () => {
  require('./_setup');
  const { buildMorningBriefingHtml } = require('../email/morning.js');
  const { getTheme } = require('../email/theme.js');
  const html = buildMorningBriefingHtml({
    date: '2026-08-10', schedules: [], overdueSchedules: [],
    onBudgetBalances: [{ name: 'CC', balance: 100000 }],
    creditCardBalances: [], loanBalances: [], overdraftInUse: [],
    dailyBudget: null, predictiveAlerts: [],
  }, getTheme(), {});
  const styleBlock = html.slice(html.indexOf('<style>'), html.indexOf('</style>') + 8);
  assert.match(styleBlock, /td,\s*th,\s*div,\s*p,\s*span,\s*a,\s*li\s*\{\s*font-family:\s*[^;]+;\s*\}/,
    'o <style> do head não declara font-family para o conteúdo table-based — Outlook cai em Times New Roman');
});

test('email/typography.js não exporta mais FONT_MONO (código morto, nenhum template consumia)', () => {
  const typography = require('../email/typography.js');
  assert.ok(!('FONT_MONO' in typography), 'FONT_MONO voltou a ser exportado — confirme que algum template passou a consumi-lo antes de reintroduzir');
});

// ─── FAIXA A: os tokens que faltavam e a lei do token para lh/ls ───────────
//
// A auditoria de 10/09/2026 (PLAN.md) achou uma SEGUNDA escala tipográfica
// invisível — os aliases --fs-* — que não respondia ao breakpoint de 480px, e
// papéis que o contrato --type-* não modelava: controle interativo (não
// reescala, o alvo de toque depende do tamanho) e prosa sem teto de medida.
// T2/T3/T4 abaixo travam a fundação; a migração dos 47 call sites dos aliases
// é a Faixa B, com o guardião T1 (nenhum var(--fs- em web/**).

/** Bloco `:root { … }` de topo (primeira ocorrência, fecha em `\n}`). */
function topLevelRoot(css) {
  const m = css.match(/:root \{\n([\s\S]*?)\n\}/);
  assert.ok(m, ':root de topo não encontrado em app.css');
  return m[1];
}

test('T2 — todo token --type-* reescala no mobile OU declara NÃO REESCALA', () => {
  const root = topLevelRoot(appCss);
  const mobile = appCss.match(/@media \(max-width: 480px\) \{\s*:root \{([\s\S]*?)\}\s*\}/);
  assert.ok(mobile, 'bloco @media (max-width: 480px) { :root { … } } não encontrado');
  const mobileBlock = mobile[1];

  const offenders = [];
  for (const line of root.split('\n')) {
    const decl = line.match(/^\s*(--type-[\w-]+)\s*:/);
    if (!decl) continue;
    const token = decl[1];
    const rescales = new RegExp(`(^|\\s)${token}\\s*:`, 'm').test(mobileBlock);
    const opted = /NÃO REESCALA/.test(line);
    if (!rescales && !opted) offenders.push(token);
  }
  assert.deepEqual(offenders, [],
    'token(s) --type-* sem override em @media(max-width:480px) e sem comentário '
    + '"NÃO REESCALA" na declaração:\n' + offenders.join('\n'));
});

test('T3 — nenhum line-height/letter-spacing literal fora de :root', () => {
  // A lei "nenhum font-size em px literal fora de :root" não tinha análoga
  // para entrelinha/entreletra e as duas vazavam (9 line-heights, ~20
  // letter-spacings literais). Só `0` e as palavras-chave escapam — o resto
  // vem de um token (--lh-*, --ls-*, --eyebrow-ls, --th-ls).
  const allowed = new Set(['0', 'inherit', 'normal', 'unset', 'initial']);
  const offenders = [];
  const re = /(?<![-\w])(line-height|letter-spacing)\s*:\s*([^;}\n]+)/g;
  let m;
  while ((m = re.exec(appCss)) !== null) {
    const value = m[2].trim();
    if (allowed.has(value) || value.startsWith('var(')) continue;
    const line = appCss.slice(0, m.index).split('\n').length;
    offenders.push(`app.css:${line}  ${m[1]}: ${value}`);
  }
  assert.deepEqual(offenders, [],
    'line-height/letter-spacing literal fora de :root (use um token):\n'
    + offenders.join('\n'));
});

test('T4 — todo seletor de prosa (--type-reading) tem max-width', () => {
  // 1ch ≈ 1,47 caractere em Plus Jakarta Sans: 70ch renderiza 103 caracteres,
  // acima do teto de 90. Prosa sem teto (ir-rule, pl-quote-text,
  // account-scope-note) chegava a 131. Todo bloco que veste --type-reading
  // precisa de um max-width (--measure ≈75 char, --measure-max ≈90).
  // `.pl-quote-text` é isento: frase de destaque num card full-width, não prosa
  // corrida — a largura natural (~100 caracteres) já a segura sem teto de
  // medida (decisão do usuário, exceção ao F3).
  // Concentração é um resumo numérico curto, com o papel explícito text-note.
  const EXEMPT = /\.(pl-quote-text|conc-lead)\b/;
  const offenders = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(appCss)) !== null) {
    const body = m[2];
    if (!body.includes('var(--type-reading)')) continue;
    if (EXEMPT.test(m[1])) continue;
    if (!/max-width\s*:/.test(body)) offenders.push(m[1].trim());
  }
  assert.deepEqual(offenders, [],
    'seletor com --type-reading e sem max-width:\n' + offenders.join('\n'));
});

test('T2b — --type-control e --type-control-sm existem e não reescalam', () => {
  const root = topLevelRoot(appCss);
  for (const token of ['--type-control', '--type-control-sm', '--type-control-lg', '--measure', '--measure-max']) {
    assert.ok(new RegExp(`^\\s*${token}\\s*:`, 'm').test(root), `${token} não definido no :root de topo`);
  }
  const mobile = appCss.match(/@media \(max-width: 480px\) \{\s*:root \{([\s\S]*?)\}\s*\}/)[1];
  assert.ok(!/--type-control\s*:/.test(mobile) && !/--type-control-sm\s*:/.test(mobile),
    '--type-control/--type-control-sm não podem reescalar no mobile: o alvo de toque depende do tamanho');
  assert.ok(/--type-control-lg\s*:/.test(mobile),
    '--type-control-lg é o único --type-control* que reescala (herdou o comportamento de --type-section)');
});

test('T1 — nenhum var(--fs-*) sobrevive em web/** (CSS e JS)', () => {
  // Faixa B encerrou a migração: os aliases --fs-* saíram do :root. O guardião
  // da revisão anterior cobria só app.css e teria deixado 9 usos vivos em JS
  // (o banner de offline, o botão "Hoje", o ● de marcador) apontando para
  // variável inexistente, em silêncio. Este varre a árvore inteira.
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(css|js|html)$/.test(entry.name)) continue;
      const src = fs.readFileSync(full, 'utf8');
      src.split('\n').forEach((line, i) => {
        if (/var\(\s*--fs-/.test(line)) offenders.push(`${path.relative(ROOT, full)}:${i + 1}  ${line.trim()}`);
      });
    }
  };
  walk(WEB);
  assert.deepEqual(offenders, [],
    'var(--fs-*) ainda referenciado em web/** (os aliases não existem mais — '
    + 'use --type-*):\n' + offenders.join('\n'));
});

test('T1b — o :root de topo não define mais nenhum --fs-*', () => {
  assert.ok(!/--fs-[\w-]+\s*:/.test(topLevelRoot(appCss)),
    'o bloco LEGACY TYPE ALIASES voltou ao :root de app.css');
});
