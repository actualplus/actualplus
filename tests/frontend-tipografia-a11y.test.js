'use strict';
require('./_setup');

/**
 * Faixas C e D da auditoria de tipografia (PLAN.md §5 e §7) — guardiões
 * RENDERIZADOS. Diferente de tests/frontend-tipografia.test.js (fonte estática +
 * markup mínimo montado à mão), estes precisam de página populada de verdade:
 * sobem o `createFakeServer` de tools/screenshots e varrem as 7 páginas nos
 * breakpoints onde cada regra morde.
 *
 *   T5  (F3)  prosa nunca passa de ~90 caracteres por linha renderizados —
 *             os tetos `--measure`/`--measure-max` da Faixa A têm de segurar.
 *   T6  (F4)  nenhum texto visível renderiza em itálico/oblíqua — não há face
 *             itálica de Plus Jakarta Sans; a ênfase é por peso.
 *   T7  (F5)  o override de text-spacing do WCAG 2.2 SC 1.4.12 não rola o
 *             documento nem faz caixa NOVA cortar/transbordar. Corte dentro de
 *             `.trunc` é tolerado: é elipse de propósito (lei de tabela) e o
 *             texto continua no nó, legível por leitor de tela.
 *   T8  (F6)  todo `.trunc` renderizado tem texto real no próprio nó e não
 *             está sob `[aria-hidden="true"]` — a elipse é visual, a
 *             recuperação por AT depende do texto seguir no DOM.
 *   T9  (F10) SC 2.5.8 (Target Size Minimum) com a exceção de espaçamento da
 *             própria SC: nenhum controle real reprova o alvo de 24px.
 *   T10 (F11) `.mtab` entrega alvo de toque ≥ 44px a 390px.
 *
 * Calibração de "caractere por linha" (PLAN.md §3.4): em Plus Jakarta Sans o
 * caractere médio real ocupa ~0,49125·fontSize px — medido em `.ir-intro` a
 * 16px (7,86px / 16). O teto de 90 vem do benchmark clássico de medida de
 * leitura; `--measure-max` (61ch) foi calibrado para bater nele.
 *
 * Segue o padrão de tests/frontend-dinheiro.test.js: um servidor real, as
 * mesmas 7 páginas do §2, relógio fixo e tema dark. As medições nasceram dos
 * scripts de .qa-scratch/ (measure-audit, spacing-audit, target-audit); aqui
 * elas viram guardião — .qa-scratch/ é gitignored e já se perdeu uma vez.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const PAGES = [
  ['/dashboard', '#dash-content'],
  ['/relatorios', '#rel-content'],
  ['/insights', '#ins-content'],
  ['/transacoes', '#trx-content'],
  ['/automacao', '#ir-content'],
  ['/contas', '#cnt-content'],
  ['/plano', '#pl-content'],
  ['/forecast', '#fc-content'],
];
/** T5 quer 390/768/1440/1920; o override de text-spacing (T7/T9) roda só em
 *  390/1440 — o dobro de larguras não acha regressão nova e dobra o tempo. */
const WIDTHS_MEASURE = [390, 768, 1440, 1920];
const WIDTHS_OVERRIDE = [390, 1440];

const CHAR_PX_RATIO = 0.49125;        // px por caractere médio ÷ fontSize
const CHAR_LIMIT = 90;                // teto de caracteres por linha
const CHAR_TOLERANCE = 3;             // ruído de medição de line box

/** Override de text-spacing do SC 1.4.12 (os quatro valores da própria SC). */
const SPACING_OVERRIDE = `* { line-height: 1.5 !important; letter-spacing: .12em !important;
  word-spacing: .16em !important; }
p, li, dd, dt, blockquote { margin-bottom: 2em !important; }`;

/** Prosa segue o teto de leitura; notas operacionais declaram text-note e têm
 *  seu próprio contrato de largura fluida em T5b. Título/eyebrow/label de seção
 *  também ficam de fora da régua de leitura corrida. */
const PROSE_RE = /(^|\.)(ir-rule|account-scope-note|dtable-note|conc-lead|conc-sub|setup-sub|acct-limit-source)(\.|$)/;
const PROSE_TAGS = new Set(['P', 'BLOCKQUOTE', 'LI', 'DD']);

/** SC 2.5.8: controles de verdade, não elemento com tabindex decorativo. */
const TARGET_SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,'
  + '[role=button],[role=link],[role=tab],[role=switch],[role=checkbox]';

/** Roda NO BROWSER. Uma passada colhe tudo que os cinco guardiões precisam da
 *  página em repouso; o override entra depois, numa segunda chamada. */
const COLLECT_REST = (targetSel) => {
  const px = (v) => Math.round(parseFloat(v) * 100) / 100;
  const clsOf = (el) => (typeof el.className === 'string' && el.className.trim()
    ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '');

  // ── prosa: largura da linha mais larga, por nó de texto ──
  const prose = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  // eslint-disable-next-line no-cond-assign
  while ((node = walker.nextNode())) {
    const text = (node.textContent || '').trim();
    if (text.length < 25) continue;
    const el = node.parentElement;
    if (!el || el.closest('.sr-only')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 0);
    if (!rects.length) continue;
    prose.push({
      sel: el.tagName.toLowerCase() + clsOf(el),
      note: !!el.closest('.text-note') && !el.closest('.text-prose'),
      tag: el.tagName,
      fs: px(cs.fontSize),
      widest: Math.round(Math.max(...rects.map((r) => r.width))),
      chars: text.length,
      text: text.slice(0, 50),
    });
  }

  // ── .trunc: texto real no nó + não escondido de AT ──
  const trunc = [];
  for (const el of document.querySelectorAll('.trunc')) {
    if (!el.getClientRects().length) continue;
    trunc.push({
      sel: el.tagName.toLowerCase() + clsOf(el),
      textLen: (el.textContent || '').trim().length,
      ariaHidden: !!el.closest('[aria-hidden="true"]'),
      text: (el.textContent || '').trim().slice(0, 40),
    });
  }

  // ── itálico/oblíqua: não há face itálica de Plus Jakarta Sans, então
  //    font-style != normal vira romano inclinado por transformação ──
  const italic = [];
  const seenItalic = new Set();
  const iwalker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let inode;
  // eslint-disable-next-line no-cond-assign
  while ((inode = iwalker.nextNode())) {
    const raw = /** @type {any} */ (inode);
    if (!raw.textContent || !raw.textContent.trim()) continue;
    const el = raw.parentElement;
    if (!el || el.closest('.sr-only') || seenItalic.has(el)) continue;
    seenItalic.add(el);
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (cs.fontStyle && cs.fontStyle !== 'normal') {
      italic.push({
        sel: el.tagName.toLowerCase() + clsOf(el),
        fontStyle: cs.fontStyle,
        text: raw.textContent.trim().slice(0, 40),
      });
    }
  }

  // ── SC 2.5.8: alvo mínimo com a exceção de espaçamento ──
  const controls = Array.from(document.querySelectorAll(targetSel)).filter((el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (el.closest('.sr-only')) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  });
  const boxes = controls.map((el) => {
    const r = el.getBoundingClientRect();
    return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width, h: r.height };
  });
  const targets = [];
  controls.forEach((el, i) => {
    const b = boxes[i];
    if (b.w >= 24 && b.h >= 24) return;
    let crowded = false;
    for (let j = 0; j < boxes.length; j++) {
      if (j === i) continue;
      if (Math.hypot(b.cx - boxes[j].cx, b.cy - boxes[j].cy) < 24) { crowded = true; break; }
    }
    const parent = el.parentElement;
    const inline = el.tagName === 'A' && parent && /^(P|LI|SPAN|DD|DIV)$/.test(parent.tagName)
      && (parent.textContent || '').trim().length > (el.textContent || '').trim().length + 20
      && getComputedStyle(el).display.startsWith('inline');
    if (!crowded || inline) return;   // isento por espaçamento ou por link inline
    targets.push({
      sel: el.tagName.toLowerCase() + clsOf(el),
      w: Math.round(b.w), h: Math.round(b.h),
      text: (el.textContent || '').trim().slice(0, 26),
    });
  });

  // ── .mtab: altura do alvo de toque ──
  const mtab = document.querySelector('.mtab');
  const tabbar = mtab ? { h: Math.round(mtab.getBoundingClientRect().height) } : null;

  const notes = [...document.querySelectorAll('.text-note')].filter(el => el.getClientRects().length)
    .map(el => ({ cls: el.className, maxWidth: getComputedStyle(el).maxWidth,
      whiteSpace: getComputedStyle(el).whiteSpace }));
  return { prose, notes, trunc, italic, targets, tabbar };
};

/** Roda NO BROWSER, depois do override: mede quanto cada caixa passou a cortar
 *  ou transbordar e o scroll horizontal do documento. Espelha o SNAP do
 *  spacing-audit: só conta caixa que REALMENTE contém o excesso (overflow
 *  hidden/clip/ellipsis) — o resto vira scroll do documento. */
const SNAP_CLIP = () => {
  const clsOf = (el) => (typeof el.className === 'string' && el.className.trim()
    ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '');
  const map = {};
  let i = 0;
  for (const raw of document.querySelectorAll('body *')) {
    const el = /** @type {HTMLElement} */ (raw);
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (el.closest('.sr-only')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (!el.dataset.qaid) el.dataset.qaid = 'q' + (i++);
    const hidX = cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.textOverflow === 'ellipsis';
    const hidY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    // `.trunc` corta elipse de propósito; `.destino-hd` é a tira de dinheiro
    // (nowrap obrigatório — envolver o número feriria a lei de tabela); e
    // `.sched-name-text` é o nome do agendamento no card compacto, que também
    // trunca em uma linha. Nos três o texto continua no nó e o documento não
    // rola; o corte é tolerado. `.destino-leg-lbl` (nome do grupo na legenda da
    // rosca, uma linha com elipse e tooltip com o nome inteiro) idem.
    const tolerated = el.classList.contains('trunc')
      || el.classList.contains('destino-hd')
      || el.classList.contains('sched-name-text')
      || el.classList.contains('destino-leg-lbl');
    map[el.dataset.qaid] = {
      sel: el.tagName.toLowerCase() + clsOf(el),
      tolerated,
      ox: hidX ? el.scrollWidth - el.clientWidth : 0,
      oy: hidY ? el.scrollHeight - el.clientHeight : 0,
      text: (el.textContent || '').trim().slice(0, 30),
    };
  }
  return { map, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth };
};

/** Cache preenchido pelo before(); cada teste asserta contra ele. */
let DATA = null;
let server;
let browser;

before(async () => {
  server = createFakeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = /** @type {any} */ (server.address()).port;
  browser = await launchShared(chromium, chromiumLaunchOptions());
  // As larguras correm em paralelo, cada uma no seu contexto: o grosso do
  // tempo é espera (rede ociosa, assentamento), não CPU. DATA mantém a ordem
  // largura → página das mensagens de erro.
  const perWidth = await Promise.all(WIDTHS_MEASURE.map(width => collectWidth(width, port)));
  DATA = new Map(perWidth.flat());
});

/** Mede as 8 páginas numa largura. @param {number} width @param {number} port
 * @returns {Promise<Array<[string, any]>>} */
async function collectWidth(width, port) {
  /** @type {Array<[string, any]>} */
  const entries = [];
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: 'dark',
    ...(width <= 480 ? { hasTouch: true, isMobile: true } : {}),
  });
  const page = await context.newPage();
  await page.addInitScript((sel) => { /** @type {any} */ (window).__TARGET_SEL = sel; }, TARGET_SEL);
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });

  for (const [route, ready] of PAGES) {
    const key = `${width}|${route}`;
    // `load` + o seletor de pronto: `networkidle` só somava 500ms de rede
    // parada por página, e as medições saem idênticas sem ele.
    try {
      await page.goto(`http://127.0.0.1:${port}${route}`, { waitUntil: 'load', timeout: 25000 });
    } catch { /* colhe o que houver */ }
    try {
      await page.waitForSelector(ready, { state: 'visible', timeout: 12000 });
    } catch { /* colhe o que houver */ }
    await page.waitForTimeout(700);

    const rest = await page.evaluate(COLLECT_REST, TARGET_SEL);
    /** @type {any} */
    const entry = { rest };

    if (WIDTHS_OVERRIDE.includes(width)) {
      const base = await page.evaluate(SNAP_CLIP);
      const handle = await page.addStyleTag({ content: SPACING_OVERRIDE });
      await page.waitForTimeout(350);
      const over = await page.evaluate(SNAP_CLIP);
      await handle.evaluate((el) => /** @type {any} */ (el).remove());
      const regressions = [];
      for (const id of Object.keys(over.map)) {
        const a = base.map[id];
        const b = over.map[id];
        if (!a) continue;
        const dx = b.ox - a.ox;
        const dy = b.oy - a.oy;
        if (dx > 1 || dy > 1) {
          regressions.push({ sel: b.sel, tolerated: b.tolerated, dx, dy, baseOx: a.ox, text: b.text });
        }
      }
      entry.override = { docBase: base.doc, docOver: over.doc, regressions };
    }
    entries.push([key, entry]);
  }
  await context.close();
  return entries;
}

after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

test('T5 — prosa nunca passa de ~90 caracteres por linha (--measure/--measure-max seguram)', () => {
  const offenders = [];
  for (const [key, entry] of DATA) {
    for (const p of entry.rest.prose) {
      if (p.note) continue;
      if (!(PROSE_TAGS.has(p.tag) || PROSE_RE.test(p.sel))) continue;
      const approxChars = p.widest / (p.fs * CHAR_PX_RATIO);
      if (approxChars > CHAR_LIMIT + CHAR_TOLERANCE) {
        offenders.push(`${key}  ${p.sel}  ${p.widest}px @ ${p.fs}px ≈ ${approxChars.toFixed(0)} caracteres  « ${p.text} »`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    'linha de prosa acima de 90 caracteres — falta um teto de medida (--measure/--measure-max):\n'
    + offenders.join('\n'));
});

test('T5b — notas operacionais usam a largura disponível e permitem quebra natural', () => {
  const offenders = [];
  for (const [key, entry] of DATA) {
    for (const note of entry.rest.notes) {
      if (note.maxWidth !== 'none' || note.whiteSpace === 'nowrap') offenders.push(`${key}: ${note.cls}`);
    }
  }
  assert.deepEqual(offenders, [], 'nota curta recebeu limite de prosa ou não permite quebra');
});

test('T6 — nenhum texto visível renderiza em itálico/oblíqua (não há face itálica)', () => {
  // Plus Jakarta Sans é servida só em romano; `font-style: italic|oblique`
  // (declarado, ou herdado do UA em `<em>`) vira inclinação sintética. A
  // ênfase do app é por peso — `em { font-weight: var(--fw-semibold) }`.
  const offenders = [];
  for (const [key, entry] of DATA) {
    for (const it of entry.rest.italic) {
      offenders.push(`${key}  ${it.sel}  font-style:${it.fontStyle}  « ${it.text} »`);
    }
  }
  assert.deepEqual(offenders, [],
    'texto em itálico/oblíqua sintética — sem @font-face itálica isto é o romano inclinado '
    + 'por transformação:\n' + offenders.join('\n'));
});

test('T7 — SC 1.4.12: o override de text-spacing não rola o documento nem quebra caixa nova', () => {
  // O que a SC proíbe — e o que aqui falha — é o documento passar a rolar na
  // horizontal ou uma caixa NOVA começar a cortar/transbordar sob o override.
  // Duas famílias são toleradas: o texto continua no nó (T8 trava isso) e o
  // documento não rola.
  //   `.trunc`      — elipse de propósito (lei de tabela). Medido hoje:
  //                   /relatorios 390 span.trunc +29 / +34 / +9 · /forecast 390 +9
  //   `.destino-hd` — tira de dinheiro; nowrap é obrigatório (envolver o número
  //                   feriria a lei de tabela). Medido hoje: /relatorios 390 +41
  // Mesmo tolerado, o corte não pode explodir: teto de 60px (margem sobre os 41
  // medidos) pega uma regressão grossa nessas famílias também.
  const TOLERATED_CEIL = 60;
  const docScroll = [];
  const newClips = [];
  const runaway = [];
  for (const [key, entry] of DATA) {
    if (!entry.override) continue;
    const { docBase, docOver, regressions } = entry.override;
    if (docOver - docBase > 1) {
      docScroll.push(`${key}  documento passou a rolar ${docBase}px → ${docOver}px sob o override`);
    }
    for (const r of regressions) {
      const line = `${key}  ${r.sel}  +${r.dx}px/${r.dy}px (base ${r.baseOx}px)  « ${r.text} »`;
      if (!r.tolerated) newClips.push(line);
      // O resumo do painel de gráficos é uma linha elíptica de comprimento livre
      // (o texto inteiro vai no title e, aberto, nos cards): sem teto de corte.
      else if (Math.max(r.dx, r.dy) > TOLERATED_CEIL && !r.sel.includes('trx-charts-summary')) runaway.push(line);
    }
  }
  assert.deepEqual(docScroll, [], 'o override de text-spacing rolou o documento:\n' + docScroll.join('\n'));
  assert.deepEqual(newClips, [],
    'caixa que não é .trunc/.destino-hd/.sched-name-text passou a cortar/transbordar sob o override de text-spacing:\n'
    + newClips.join('\n'));
  assert.deepEqual(runaway, [],
    `corte tolerado passou de ${TOLERATED_CEIL}px sob o override — regressão grossa numa família `
    + 'que costuma ceder pouco:\n' + runaway.join('\n'));
});

test('T8 — todo .trunc renderizado tem texto real no nó e fora de aria-hidden', () => {
  const empty = [];
  const hidden = [];
  for (const [key, entry] of DATA) {
    for (const t of entry.rest.trunc) {
      if (t.textLen === 0) empty.push(`${key}  ${t.sel}`);
      if (t.ariaHidden) hidden.push(`${key}  ${t.sel}  « ${t.text} »`);
    }
  }
  assert.deepEqual(empty, [],
    '.trunc sem texto no próprio nó — a elipse é visual, mas o texto tem de estar no DOM '
    + 'para o leitor de tela recuperá-lo:\n' + empty.join('\n'));
  assert.deepEqual(hidden, [],
    '.trunc sob [aria-hidden="true"] — o texto some da árvore de acessibilidade e a elipse '
    + 'vira perda de conteúdo de verdade:\n' + hidden.join('\n'));
});

test('T9 — SC 2.5.8 (com a exceção de espaçamento): nenhum controle real reprova o alvo de 24px', () => {
  const fails = [];
  for (const [key, entry] of DATA) {
    for (const t of entry.rest.targets) {
      fails.push(`${key}  ${t.sel}  ${t.w}×${t.h}px  « ${t.text} »`);
    }
  }
  assert.deepEqual(fails, [],
    'controle abaixo de 24px e sem folga de 24px ao redor (SC 2.5.8 AA):\n' + fails.join('\n'));
});

test('T10 — .mtab entrega alvo de toque ≥ 44px a 390px', () => {
  const entry = DATA.get('390|/dashboard');
  assert.ok(entry && entry.rest.tabbar, 'a .mtab não foi encontrada no dashboard a 390px');
  assert.ok(entry.rest.tabbar.h >= 44,
    `.mtab tem só ${entry.rest.tabbar.h}px de altura a 390px — o alvo de toque precisa de ≥ 44px `
    + '(align-items: stretch na .mobile-tabbar)');
});
