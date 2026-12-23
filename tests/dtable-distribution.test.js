'use strict';
require('./_setup');

/**
 * Guardiões da distribuição de colunas de `.dtable` (proposta aprovada).
 *
 * Gramática: ID (curto, cola no conteúdo) · PRIMARY (a ÚNICA `1fr`, absorve
 * toda a sobra) · SECONDARY (`fit-content` — hug, nunca hoarda espaço) ·
 * MONEY (`minmax(piso, var(--dt-money))`, largura igual entre si).
 *
 *   D1  estático: no máximo um `1fr` por template `--cols`
 *   D2  render: coluna de Data/Mês cola no conteúdo (folga ≤ 14px), salvo
 *       quando ela É a coluna flexível (tabela sem coluna descritiva)
 *   D3  render: colunas de dinheiro da mesma tabela têm largura igual (± 3px)
 *   D4  render: não há duas colunas de texto adjacentes ambas com folga
 *       grande (o "buraco no meio")
 *   D5  render: texto nunca alinha à direita numa `.dtable` (`.num` é a
 *       exceção; `.pl-score` fica fora — veredito à direita é decisão sua)
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { gotoQuiet } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(c => fs.existsSync(c));
  return system ? { headless: true, executablePath: system } : { headless: true };
}

// ─── D2–D5: renderizado ─────────────────────────────────────────────────────
const PROBE = () => {
  // Dinheiro com símbolo ou no formato das grades mês a mês, onde o "R$" mora
  // no cabeçalho e a célula é só o número ("82.950", "+10.940").
  const CUR = /(R\$|US\$)|^[+−-]?\d{1,3}(\.\d{3})*(,\d{2})?$/;
  const DATE = /^(\d{2}\/\d{2}|[A-Za-zçÇ]{3}\/\d{2})$/;
  const nat = (el) => {
    const c = el.cloneNode(true);
    c.style.cssText += ';position:absolute;left:-99999px;top:0;width:max-content;max-width:none;'
      + 'white-space:nowrap;overflow:visible;';
    el.parentElement.appendChild(c);
    const w = Math.round(c.getBoundingClientRect().width);
    c.remove();
    return w;
  };
  const tables = [];
  for (const tbl of document.querySelectorAll('.dtable')) {
    if (tbl.closest('.pl-score')) continue;              // scorecard fora de escopo
    // A primeira linha pode ser um mês anterior ao orçamento, toda em "—": as
    // células de dinheiro ficam minúsculas e inflam o `maxSlack`, fazendo a
    // coluna Mês parecer flutuante. Mede a primeira linha COM dinheiro — é onde
    // a distribuição de colunas realmente existe.
    const rows = [...tbl.querySelectorAll('.dtable-row')];
    const row = rows.find(r => [...r.children].some(c => CUR.test((c.textContent || '').trim())))
      || rows.find(r => r.getClientRects().length);
    if (!row || !row.getClientRects().length) continue;
    const hd = tbl.querySelector('.dtable-hd');
    const heads = hd ? [...hd.children].map(h => (h.textContent || '').trim()) : [];
    // Mede a CAIXA da célula, não o track — o `#fc-projecao` a ≤480 reflowa em
    // 2 linhas via grid-area e o track por índice de fonte não corresponde.
    const rowTop = row.getBoundingClientRect().top;
    const cells = [...row.children].map((c, i) => {
      const txt = (c.textContent || '').trim();
      const r = c.getBoundingClientRect();
      return {
        i, head: heads[i] || '', txt: txt.slice(0, 20),
        isNum: c.classList.contains('num'),
        isCurrency: c.classList.contains('num') && CUR.test(txt),
        isDate: DATE.test(txt),
        row2: r.top - rowTop > 4,          // caiu para a 2ª linha do reflow mobile
        track: Math.round(r.width),
        slack: Math.round(r.width - nat(c)),
        ta: getComputedStyle(c).textAlign,
      };
    });
    const maxSlack = Math.max(...cells.map(c => c.slack));
    const sec = (tbl.closest('section, .card')?.querySelector('.rpt-title, .rpt-hd, h2, h3')?.textContent
      || tbl.className).trim().slice(0, 30);
    // "É a coluna flexível" lida do template ATIVO (o mesmo degrau de
    // `.dtable-row` em app.css), não inferida da folga: com dinheiro curto, as
    // colunas de valor têm mais folga que o Mês e a inferência erra.
    const cs = getComputedStyle(tbl);
    const v = name => cs.getPropertyValue(name).trim();
    const tpl = (matchMedia('(min-width:1024px)').matches && v('--cols-lg'))
      || (matchMedia('(max-width:480px)').matches && v('--cols-sm')) || v('--cols');
    let depth = 0; let first = '';
    for (const ch of tpl) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (depth === 0 && /\s/.test(ch) && first) break;
      first += ch;
    }
    tables.push({ sec, cells, maxSlack, flex0: /\dfr\b/.test(first) });
  }
  return tables;
};

const WIDTHS = [390, 768, 1440];
const PAGES = [['/relatorios', '#rel-content'], ['/forecast', '#fc-content']];

test('D2–D5 — distribuição de colunas consistente nas tabelas de Relatórios e Projeção', async (t) => {
  const server = createFakeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const d2 = []; const d3 = []; const d5 = [];
  /** @type {Record<string, Record<number, {head:string,isNum:boolean,track:number}[]>>} */
  const byWidth = {};

  for (const width of WIDTHS) {
    const page = await browser.newPage({ viewport: { width, height: 1600 } });
    await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
    for (const [route, ready] of PAGES) {
      try {
        await gotoQuiet(page, `http://127.0.0.1:${port}${route}`, { timeout: 20000 });
      } catch { /* polling */ }
      await page.locator(ready).waitFor({ state: 'visible', timeout: 12000 });
      await page.waitForTimeout(800);
      const tables = await page.evaluate(PROBE);
      for (const tbl of tables) {
        const key = `${route} «${tbl.sec}»`;
        const at = `${key} @${width}`;
        (byWidth[key] ||= {})[width] = tbl.cells.map(c => ({ head: c.head, isNum: c.isNum, track: c.track }));

        // D2 — Data/Mês cola no conteúdo, salvo quando é a coluna flexível
        const c0 = tbl.cells[0];
        if (c0 && c0.isDate && c0.slack > 14 && !tbl.flex0 && c0.slack < tbl.maxSlack) {
          d2.push(`${at}: coluna "${c0.head}" (${c0.txt}) com ${c0.slack}px de folga — deveria colar no conteúdo`);
        }

        // D3 — colunas de dinheiro com largura igual
        const money = tbl.cells.filter(c => c.isCurrency).map(c => c.track);
        if (money.length > 1 && Math.max(...money) - Math.min(...money) > 3) {
          d3.push(`${at}: colunas de dinheiro em larguras diferentes ${JSON.stringify(money)}`);
        }

        // D5 — texto não alinha à direita
        for (const c of tbl.cells) {
          if (!c.isNum && c.ta === 'right') {
            d5.push(`${at}: coluna "${c.head}" com text-align:right`);
          }
        }
      }
    }
    await page.close();
  }

  // D4 — só UMA coluna de texto pode CRESCER com a viewport (a PRIMARY). Duas
  // colunas de texto adjacentes que ambas incham de 768→1440 é a "sobra
  // rachada" — o buraco no meio. Coluna fixa não cresce, então folga constante
  // não conta.
  const d4 = [];
  for (const [key, w] of Object.entries(byWidth)) {
    const a = w[768]; const b = w[1440];
    if (!a || !b) continue;
    for (let i = 0; i < Math.min(a.length, b.length) - 1; i++) {
      if (a[i].isNum || a[i + 1].isNum) continue;
      const g0 = b[i].track - a[i].track;
      const g1 = b[i + 1].track - a[i + 1].track;
      if (g0 > 60 && g1 > 60) {
        d4.push(`${key}: "${a[i].head}" (+${g0}px) e "${a[i + 1].head}" (+${g1}px) de 768→1440 — sobra rachada`);
      }
    }
  }

  assert.deepEqual(d2, [], 'D2 — coluna de Data/Mês flutuando:\n' + d2.join('\n'));
  assert.deepEqual(d3, [], 'D3 — colunas de dinheiro sem largura igual:\n' + d3.join('\n'));
  assert.deepEqual(d4, [], 'D4 — duas colunas de texto crescem juntas:\n' + d4.join('\n'));
  assert.deepEqual(d5, [], 'D5 — texto alinhado à direita numa .dtable:\n' + d5.join('\n'));
});
