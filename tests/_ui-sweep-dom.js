'use strict';
// @ts-check
/**
 * _ui-sweep-dom.js — invariantes de uma tela parada. Cada função roda dentro da
 * página (serializada pelo Playwright): não pode depender de nada de fora, salvo
 * `window.__sweep`, instalado por `installHelpers`.
 */

/** Utilitários comuns às medições, instalados antes dos scripts da página. */
function installHelpers() {
  const w = /** @type {any} */ (window);
  const styles = () => w.__sweep.cache;
  const css = (/** @type {Element} */ el) => {
    let style = styles().get(el);
    if (!style) styles().set(el, style = getComputedStyle(el));
    return style;
  };
  const shown = (/** @type {Element} */ el) => {
    if (!el.getClientRects().length || css(el).visibility !== 'visible') return false;
    // Conteúdo de <details> fechado tem caixa em alguns motores.
    if (el.checkVisibility && !el.checkVisibility()) return false;
    if (el.closest('.sr-only, [inert]')) return false;
    for (let node = /** @type {Element|null} */ (el); node; node = node.parentElement) {
      if (css(node).opacity === '0') return false;
    }
    return true;
  };
  const own = (/** @type {Element} */ el) => el.tagName.toLowerCase()
    + [...el.classList].slice(0, 2).map(c => '.' + c).join('');
  const name = (/** @type {Element} */ el) => {
    if (el.id) return '#' + el.id;
    const ancestor = el.parentElement?.closest('[id]');
    return ancestor ? '#' + ancestor.id + ' ' + own(el) : own(el);
  };
  // Pedidos em voo: a tela só está parada quando a resposta já foi desenhada.
  let inflight = 0;
  const fetchNow = w.fetch.bind(w);
  w.fetch = (/** @type {any[]} */ ...args) => {
    inflight++;
    return fetchNow(...args).finally(() => w.setTimeout(() => inflight--, 30));
  };
  // Espera o DOM parar de mudar, sem pedido em voo, e encerra as animações.
  const stable = (quiet = 80, limit = 1000) => new Promise(resolve => {
    let timer = 0;
    let last = performance.now();
    const started = last;
    const observer = new MutationObserver(() => { last = performance.now(); });
    observer.observe(document.documentElement, { subtree: true, childList: true });
    const poll = () => {
      for (const animation of document.getAnimations()) {
        try { animation.finish(); } catch { /* animação sem fim */ }
      }
      const elapsed = performance.now() - started;
      if (elapsed < limit && (inflight > 0 || performance.now() - last < quiet)) {
        timer = w.setTimeout(poll, 20);
        return;
      }
      w.clearTimeout(timer);
      observer.disconnect();
      resolve(undefined);
    };
    timer = w.setTimeout(poll, quiet);
  });
  w.__sweep = { cache: new WeakMap(), css, shown, name, stable };
}

/** Texto visível com as caixas de cada linha, já recortado pelos ancestrais. */
function textIssues({ scenario }) {
  const { css, shown, name } = /** @type {any} */ (window).__sweep;
  /** @type {any} */ (window).__sweep.cache = new WeakMap();
  const issues = new Set();
  const boxes = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const layerOf = (/** @type {Element} */ el) => {
    for (let node = /** @type {Element|null} */ (el); node; node = node.parentElement) {
      if (['fixed', 'sticky'].includes(css(node).position)) return node;
    }
    return null;
  };
  // Recorta a caixa pelos ancestrais; devolve quem cortou sem deixar rolar.
  const clip = (/** @type {Element} */ el, /** @type {DOMRect} */ rect) => {
    const box = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    let cutter = null;
    // Depois de um rolador, o que passa da borda naquele eixo é alcançável.
    const scrolls = { x: false, y: false };
    for (let node = /** @type {Element|null} */ (el); node && node !== document.body;
      node = node.parentElement) {
      const style = css(node);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const edge = node.getBoundingClientRect();
      scrolls.x ||= /auto|scroll/.test(style.overflowX);
      scrolls.y ||= /auto|scroll/.test(style.overflowY);
      const cutX = !scrolls.x && (rect.right > edge.right + 1.5 || rect.left < edge.left - 1.5);
      const cutY = !scrolls.y && rect.bottom > edge.bottom + 4;
      if (cutX || cutY) cutter = cutter || node;
      box.left = Math.max(box.left, edge.left);
      box.right = Math.min(box.right, edge.right);
      box.top = Math.max(box.top, edge.top);
      box.bottom = Math.min(box.bottom, edge.bottom);
    }
    return { box, cutter };
  };
  while (walker.nextNode()) {
    const node = /** @type {Text} */ (walker.currentNode);
    const el = node.parentElement;
    const value = node.data.trim();
    if (!el || !value || el.closest('script, style, option') || !shown(el)) continue;
    const inSvg = Boolean(el.closest('svg'));
    for (const match of node.data.matchAll(/\p{L}{3,}/gu)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const tops = [...range.getClientRects()].map(rect => Math.round(rect.top));
      // Sequência sem espaço maior que qualquer palavra tem de quebrar em algum ponto.
      if (!inSvg && match[0].length <= 30 && tops.some(top => Math.abs(top - tops[0]) > 3)) {
        issues.add('quebra dentro da palavra | ' + name(el) + ' | ' + match[0]);
      }
    }
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width < 2 || rect.height < 2) continue;
      const { box, cutter } = clip(el, rect);
      const owner = el.closest('svg')?.getBoundingClientRect();
      if (owner && (rect.left < owner.left - 1.5 || rect.right > owner.right + 1.5)) {
        issues.add('rótulo fora do gráfico | ' + name(el) + ' | ' + value.slice(0, 40));
      }
      const alternative = el.closest('[data-tooltip], [title], [aria-label]');
      // Texto pode truncar (DESIGN.md) quando o dado é extremo; número, nunca.
      const allowed = scenario === 'extreme' && el.closest('.trunc') && !el.closest('.num');
      if (cutter && !alternative && !allowed && box.right > box.left) {
        issues.add('texto cortado sem alternativa | ' + name(el) + ' | ' + value.slice(0, 40)
          + (/** @type {any} */ (window).__sweepDebug ? ' | por ' + name(cutter) : ''));
      }
      if (box.right - box.left > 2 && box.bottom - box.top > 2) {
        boxes.push({ ...box, el, layer: layerOf(el), value });
      }
    }
  }
  boxes.sort((a, b) => a.top - b.top);
  for (const [index, a] of boxes.entries()) {
    for (let j = index + 1; j < boxes.length && boxes[j].top < a.bottom; j++) {
      const b = boxes[j];
      if (a.el === b.el || a.layer !== b.layer || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const tall = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (wide > 3 && tall > 0.4 * Math.min(a.bottom - a.top, b.bottom - b.top)) {
        issues.add('textos sobrepostos | ' + name(a.el) + ' × ' + name(b.el)
          + ' | ' + a.value.slice(0, 20) + ' / ' + b.value.slice(0, 20));
      }
    }
  }
  return [...issues];
}

/** Rolagem, estruturas acessíveis, gráficos e estado inicial da casca. */
function structureIssues({ scenario, touch, initial }) {
  const { css, shown, name } = /** @type {any} */ (window).__sweep;
  const issues = new Set();
  const mark = (/** @type {string} */ rule, /** @type {Element} */ el, detail = '') =>
    issues.add(rule + ' | ' + name(el) + (detail ? ' | ' + detail : ''));
  const all = [...document.body.querySelectorAll('*')].filter(el => !el.closest('svg'));
  const root = /** @type {Element} */ (document.scrollingElement);
  if (root.scrollWidth > root.clientWidth) mark('rolagem horizontal', root);
  for (const el of all) {
    const style = css(el);
    const scrolls = /auto|scroll/.test(style.overflowX);
    const row = el.matches('.dtable-hd, .dtable-row, .glist-row, .glist-head, [role=row], '
      + '[class$="-grid"], [class$="-rows"], [class$="-wrap"]');
    if (!(scrolls || row) || el.matches('.tscroll, [role=tablist], input, textarea, select')) continue;
    if (el.scrollWidth > el.clientWidth + 1 && !el.closest('.tscroll') && shown(el)) {
      mark('caixa transborda na horizontal', el);
    }
  }
  const page = /** @type {HTMLElement} */ (document.querySelector('#page-content'));
  if (!page?.innerText.trim()) mark('página sem conteúdo', document.body);
  if (scenario !== 'error') {
    for (const el of document.querySelectorAll('#page-content :is(.db-error, .setup-error)')) {
      if (shown(el) && el.textContent?.trim()) mark('estado de erro', el, el.textContent.trim().slice(0, 90));
    }
  }
  const toggle = document.querySelector('#btn-sidebar-toggle');
  // Só vale na largura em que a página carregou: depois a casca não reavalia.
  // O botão só aparece sob o ponteiro: não dá para exigir que esteja visível.
  if (initial && toggle && matchMedia('(min-width: 769px)').matches) {
    const stored = localStorage.getItem('actualplus-sidebar-collapsed');
    const expected = stored === null ? innerWidth < 1200 : stored === '1';
    if (document.documentElement.classList.contains('sidebar-collapsed') !== expected) {
      mark('estado inicial da lateral', toggle);
    }
  }
  if (touch) {
    for (const el of document.querySelectorAll('select, textarea, input:not([type=checkbox])'
      + ':not([type=radio]):not([type=range]):not([type=hidden]):not([type=file])')) {
      if (shown(el) && parseFloat(css(el).fontSize) < 16) mark('campo abaixo de 16px', el);
    }
  }
  for (const el of document.querySelectorAll('canvas[role=img]')) {
    const box = el.getBoundingClientRect();
    if (shown(el) && (box.width < 40 || box.height < 40)) mark('gráfico sem área', el);
  }
  return [...issues];
}

/** Semântica: foco, tooltip, nome acessível e estrutura de tabela. */
function semanticIssues() {
  const { shown, name } = /** @type {any} */ (window).__sweep;
  const issues = new Set();
  const mark = (/** @type {string} */ rule, /** @type {Element} */ el) =>
    issues.add(rule + ' | ' + name(el));
  const focusable = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
  for (const el of document.querySelectorAll('[data-tooltip]')) {
    if (!shown(el) || el.closest('[aria-hidden=true], [data-tooltip-scrub]')) continue;
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue;
    if (!el.closest(focusable)) mark('tooltip fora da tabulação', el);
  }
  for (const el of document.querySelectorAll(focusable)) {
    if (!shown(el)) continue;
    if (el.parentElement?.closest('a[href], button, summary, [role=button]')) {
      mark('parada de foco aninhada', el);
    }
    if (el.closest('[aria-hidden=true]')) mark('foco em conteúdo escondido do leitor', el);
    const labelled = el.textContent?.trim() || el.getAttribute('aria-label')
      || el.getAttribute('title') || el.getAttribute('aria-labelledby')
      || /** @type {any} */ (el).labels?.length || el.getAttribute('placeholder')
      || el.querySelector('img[alt]:not([alt=""]), svg[aria-label]');
    if (!labelled) mark('controle sem nome acessível', el);
  }
  const composite = '[role=tablist], [role=grid], [role=treegrid], [role=menu], [role=listbox], '
    + '[role=radiogroup], .grade';
  for (const el of document.querySelectorAll('#page-content :is(button, a[href])[tabindex="-1"]')) {
    if (shown(el) && !el.closest(composite)) mark('controle fora da tabulação', el);
  }
  for (const el of document.querySelectorAll('#page-content [role=row]')) {
    if (shown(el) && !el.closest('table, [role=table], [role=grid], [role=treegrid]')) {
      mark('linha fora de tabela acessível', el);
    }
  }
  for (const el of document.querySelectorAll('#page-content .grade:has(.grade-row)')) {
    if (shown(el) && !el.matches('[role=table], [role=grid]')) mark('grade sem semântica de tabela', el);
  }
  return [...issues];
}

/** Colunas numéricas de uma mesma tabela terminam na mesma borda. */
function alignmentIssues() {
  const issues = new Set();
  for (const table of document.querySelectorAll('#page-content .dtable')) {
    const edges = new Map();
    for (const row of table.querySelectorAll(':scope > .dtable-row')) {
      if (!row.getClientRects().length) continue;
      for (const [index, cell] of Array.from(row.children).entries()) {
        if (!cell.matches('.num') || !cell.getClientRects().length
          || !/^[-+−\d]/.test(cell.textContent?.trim() ?? '')) continue;
        const edge = cell.getBoundingClientRect().right;
        const key = row.children.length + '|' + index;
        if (!edges.has(key)) edges.set(key, edge);
        else if (Math.abs(edges.get(key) - edge) > 1) {
          issues.add('coluna numérica desalinhada | ' + (table.closest('[id]')?.id || '.dtable')
            + ' | ' + (index + 1));
        }
      }
    }
  }
  return [...issues];
}

/**
 * Controle que não há como tocar: coberto por outro elemento com a rolagem no
 * fim, ou centralizado na tela. No toque, mede também a área que responde.
 */
function reachIssues({ touch }) {
  const { shown, name } = /** @type {any} */ (window).__sweep;
  const issues = new Set();
  const controls = [...document.querySelectorAll(
    'button, a[href], summary, input, select, textarea, [role=button], [data-tooltip]')]
    .filter(el => shown(el) && !el.matches(':disabled') && !el.closest('[aria-hidden=true]'));
  const scroller = document.querySelector('#db-scroll, .db-scroll');
  const start = scroller?.scrollTop ?? 0;
  const hitsSelf = (/** @type {Element} */ el, /** @type {number} */ x, /** @type {number} */ y) => {
    const hit = document.elementFromPoint(x, y);
    if (!hit || el.contains(hit) || hit.contains(el)) return true;
    const label = hit.closest('label');
    return Boolean(label && /** @type {any} */ (label).control === el);
  };
  const check = (/** @type {Element} */ el) => {
    const box = el.getClientRects()[0];
    if (!box || box.width < 2 || box.height < 2) return;
    const y = box.top + box.height / 2;
    const xs = [0.25, 0.5, 0.75].map(f => box.left + box.width * f);
    if (y < 0 || y > innerHeight || xs[0] < 0 || xs[2] > innerWidth) return;
    if (xs.every(x => !hitsSelf(el, x, y))) issues.add('controle coberto | ' + name(el));
    const inline = getComputedStyle(el).display === 'inline';
    if (!touch || inline || el.matches('[data-tooltip]:not(button, a)')) return;
    const x = box.left + box.width / 2;
    const reach = (/** @type {number} */ dx, /** @type {number} */ dy) =>
      document.elementFromPoint(x + dx, y + dy);
    const small = (box.height < 43.5 && ![-21, 21].every(dy => el.contains(reach(0, dy))))
      || (box.width < 43.5 && ![-21, 21].every(dx => el.contains(reach(dx, 0))));
    if (small && y > 22 && y < innerHeight - 22) issues.add('alvo de toque abaixo de 44px | ' + name(el));
  };
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
  const atEnd = controls.filter(el => el.getBoundingClientRect().top > innerHeight / 2);
  for (const el of atEnd) check(el);
  for (const el of controls) {
    if (atEnd.includes(el)) continue;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    check(el);
  }
  if (scroller) scroller.scrollTop = start;
  return [...issues];
}

module.exports = {
  installHelpers, textIssues, structureIssues, semanticIssues, alignmentIssues, reachIssues,
};
