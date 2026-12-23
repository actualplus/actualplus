'use strict';
require('./_setup');

/**
 * Hierarquia e cor (fase 3 da revisão de design de 09/2026), medidas na página
 * renderizada do fake server de tools/screenshots (fixtures cruas):
 *
 * - T4: caixa-alta só no eyebrow de card/seção e no cabeçalho de tabela. A
 *   varredura lê o estilo COMPUTADO, então pega também a herança (o popover do
 *   Fluxo morava dentro do `.tl-title` e saía em versal).
 * - T7: todo `<summary>` veste o chevron canônico, não o triângulo nativo.
 * - Gravidade: revisão pendente é ação (accent), não falha (vermelho); no
 *   "Atenção" do Plano, excedido vem antes do que só pede revisão, e a cor fica
 *   no ícone. Reserva incompleta é âmbar. Chip de TIPO não veste verde.
 * - Contas: todo cartão de dívida tem o mesmo título, e os cartões de uma
 *   linha têm a mesma altura com o rodapé embaixo.
 *
 * Chromium a 1920×1080 (nada aqui depende do motor do iPhone), mais o
 * marcador de disclosure no WebKit.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');

/** Onde a caixa-alta é permitida: eyebrow de card/seção/navegação/cabeçalho de
 *  página e cabeçalho de tabela. Todo o resto (rótulo de KPI, subtítulo de
 *  lista, filtro, badge, cabeçalho de dia, grupo da grade) é caixa normal. */
const CAPS_ALLOWED = [
  '.sb-sec', '.phead-lbl', '.rpt-title', '.sec-title', '.tl-title', '.upc-hd',
  '.sec-label', '.cfg-group-title', '.dtable-hd', '.grade-row--hdr', '.trx-colhead', '.dash-list-head',
].join(',');

const PAGES = [
  ['/dashboard', '.destino-seg'],
  ['/contas', '.acct-debt'],
  ['/transacoes', '.trx-day-lbl'],
  ['/plano', '.attn-list'],
  ['/relatorios', '.grade-th'],
  ['/insights', '.ins-disc summary'],
  ['/mercado', '#mkt-head'],
  ['/forecast', '.grade-th'],
  ['/automacao', '.ir-kind'],
  ['/sobre', '#sb-logout'],
];

let server;
let base;
let browser;

before(async () => {
  server = createFakeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  browser = await launchShared(chromium, chromiumLaunchOptions());
});

after(async () => {
  await browser?.close();
  server.close();
});

/** Abre `route` a 1920×1080 no relógio das fixtures e espera `ready`. */
async function openDesktop(t, route, ready, engine = browser) {
  const page = await engine.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: 'dark' });
  t.after(() => page.close());
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  await gotoQuiet(page, `${base}${route}`, { timeout: 25000 }).catch(() => {});
  await page.waitForSelector(ready, { state: 'attached', timeout: 12000 });
  await page.waitForTimeout(300);
  return page;
}

/** Roda NO BROWSER: texto em caixa-alta fora dos eyebrows e cabeçalhos. */
function capsOutsideEyebrows(allowed) {
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!el || !walker.currentNode.textContent.trim()) continue;
    if (el.getBoundingClientRect().width === 0) continue;
    if (getComputedStyle(el).textTransform !== 'uppercase') continue;
    if (el.closest(allowed)) continue;
    out.push(`${el.tagName.toLowerCase()}.${String(el.className).trim().replace(/\s+/g, '.')} «${walker.currentNode.textContent.trim().slice(0, 30)}»`);
  }
  return [...new Set(out)];
}

/** Roda NO BROWSER: rgb() computado de uma variável do :root. */
function tokenRgb(name) {
  const probe = document.createElement('span');
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).color;
  probe.remove();
  return rgb;
}

for (const [route, ready] of PAGES) {
  test(`T4 · ${route}: caixa-alta só em eyebrow e cabeçalho de tabela`, async (t) => {
    const page = await openDesktop(t, route, ready);
    assert.deepEqual(await page.evaluate(capsOutsideEyebrows, CAPS_ALLOWED), [],
      'texto de nível 2 (rótulo, subtítulo, filtro, badge) em caixa-alta');
  });
}

test('T45 · Plano reutiliza os dois títulos canônicos de Agendamentos', async (t) => {
  const ag = await openDesktop(t, '/agendamentos', '#ag-groups .rpt-title');
  const agStyles = await ag.evaluate(() => {
    /** @param {Element} el */
    const style = (el) => {
      const s = getComputedStyle(el);
      return {
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        letterSpacing: s.letterSpacing,
        textTransform: s.textTransform,
        color: s.color,
      };
    };
    return {
      external: style(/** @type {Element} */ (document.querySelector('#ag-content > .sec-title'))),
      internal: style(/** @type {Element} */ (document.querySelector('#ag-groups .rpt-title'))),
    };
  });

  const plano = await openDesktop(t, '/plano', '#pl-cats .pl-cat-col-title');
  const view = await plano.evaluate(() => {
    /** @param {Element} el */
    const style = (el) => {
      const s = getComputedStyle(el);
      const after = getComputedStyle(el, '::after');
      const before = getComputedStyle(el, '::before');
      return {
        text: (el.textContent || '').trim(),
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        letterSpacing: s.letterSpacing,
        textTransform: s.textTransform,
        color: s.color,
        afterContent: after.content,
        afterHeight: after.height,
        afterFlexGrow: after.flexGrow,
        dotWidth: before.width,
        dotHeight: before.height,
        dotColor: before.backgroundColor,
      };
    };
    return {
      leftovers: document.querySelectorAll('.pl-section-title').length,
      external: [...document.querySelectorAll('#pl-alerts > .sec-title, #pl-cats > .sec-title')].map(style),
      internal: [...document.querySelectorAll('#pl-big4-hd .rpt-title, #pl-b4h-chart .rpt-title')].map(style),
      groups: [...document.querySelectorAll('.pl-cat-col .pl-cat-col-title')].map(style),
      controls: [...document.querySelectorAll('.pl-plan-hd .pill, .sec-expand-all, .c-name')]
        .slice(0, 8).map((el) => getComputedStyle(el).textTransform),
      groupTotals: document.querySelectorAll('.pl-cat-col-total').length,
      groupActions: document.querySelectorAll('.pl-cat-col .sec-expand-all').length,
    };
  });

  const typography = (/** @type {any} */ title) => ({
    text: title.text,
    fontFamily: title.fontFamily,
    fontSize: title.fontSize,
    fontWeight: title.fontWeight,
    letterSpacing: title.letterSpacing,
    textTransform: title.textTransform,
    color: title.color,
  });

  assert.equal(view.leftovers, 0, 'Plano ainda tem a classe local de título');
  assert.equal(view.external.length, 2, 'faltam os dois títulos externos do Plano');
  assert.equal(view.internal.length, 2, 'faltam os dois títulos internos do Plano');
  assert.equal(view.groups.length, 3, 'faltam os três cabeçalhos de grupo do Plano');

  for (const title of view.external) {
    assert.deepEqual(typography(title), { ...agStyles.external, text: title.text },
      `título externo «${title.text}» divergiu de Agendamentos`);
    assert.notEqual(title.afterContent, 'none', `título externo «${title.text}» sem filete`);
    assert.equal(title.afterHeight, '1px', `filete de «${title.text}» fora do padrão`);
    assert.equal(title.afterFlexGrow, '1', `filete de «${title.text}» não é flexível`);
  }

  for (const title of view.internal) {
    assert.deepEqual(typography(title), { ...agStyles.internal, text: title.text },
      `título interno «${title.text}» divergiu de Agendamentos`);
    assert.equal(title.afterContent, 'none', `título interno «${title.text}» ganhou filete`);
    assert.equal(title.afterHeight, 'auto', `título interno «${title.text}» ganhou altura de filete`);
    assert.equal(title.afterFlexGrow, '0', `título interno «${title.text}» ganhou filete flexível`);
  }

  for (const group of view.groups) {
    assert.deepEqual(typography(group), { ...agStyles.internal, text: group.text },
      `cabeçalho de grupo «${group.text}» fora da família eyebrow`);
    assert.equal(group.afterContent, 'none', `cabeçalho de grupo «${group.text}» ganhou filete`);
    assert.equal(group.afterHeight, 'auto', `cabeçalho de grupo «${group.text}» ganhou altura de filete`);
    assert.equal(group.afterFlexGrow, '0', `cabeçalho de grupo «${group.text}» ganhou filete flexível`);
    assert.deepEqual([group.dotWidth, group.dotHeight], ['7px', '7px'], `grupo «${group.text}» sem o ponto canônico`);
    assert.notEqual(group.dotColor, 'rgba(0, 0, 0, 0)', `grupo «${group.text}» sem cor no ponto`);
  }

  assert.equal(view.groupTotals, 3, 'cabeçalho de grupo sem o total à direita');
  assert.equal(view.groupActions, 3, 'cabeçalho de grupo sem Expandir tudo');
  assert.ok(view.controls.length > 0, 'teste sem controles para medir');
  assert.deepEqual(view.controls, Array(view.controls.length).fill('none'),
    'badge, ação ou categoria individual herdou caixa alta');
});

test('T7 · todo <summary> tem o chevron, sem o triângulo nativo, e gira ao abrir', async (t) => {
  for (const [route, ready] of [['/insights', '.ins-disc summary'], ['/contas', '.acct-debt summary']]) {
    const page = await openDesktop(t, route, ready);
    const marks = await page.evaluate(() => [...document.querySelectorAll('summary')].map((s) => ({
      text: s.textContent.trim().slice(0, 30),
      list: getComputedStyle(s).listStyleType,
      mask: getComputedStyle(s, '::before').webkitMaskImage || getComputedStyle(s, '::before').maskImage,
    })));
    assert.ok(marks.length > 0, `${route} sem <summary> — o teste não prova nada`);
    for (const m of marks) {
      assert.equal(m.list, 'none', `${route} «${m.text}»: marcador nativo visível`);
      assert.match(m.mask, /svg/, `${route} «${m.text}»: sem o chevron canônico`);
    }
    // Dívidas nasce recolhida (padrão por aparelho): abre a seção para o summary ficar clicável.
    const section = page.locator('.acct-sec-hd[data-dobra="contas.dividas"]');
    if (route === '/contas') await section.click();
    const summary = page.locator(ready).first();
    await summary.click();
    const transform = await summary.evaluate((s) => getComputedStyle(s, '::before').transform);
    assert.notEqual(transform, 'none', `${route}: o chevron não girou com o <details> aberto`);
  }
});

test('T7 · WebKit: o texto do <summary> começa logo depois do chevron', async (t) => {
  let wk;
  try {
    wk = await launchShared(webkit, { headless: true });
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  t.after(() => wk.close());
  const page = await openDesktop(t, '/insights', '.ins-disc summary', wk);
  // O marcador do WebKit ocupa largura antes do texto: sem ele, o texto do
  // summary começa exatamente depois do chevron (largura + `margin-right`).
  const m = await page.locator('.ins-disc summary').first().evaluate((s) => {
    const range = document.createRange();
    range.selectNodeContents(s);
    const chev = getComputedStyle(s, '::before');
    return {
      offset: range.getClientRects()[0].left - s.getBoundingClientRect().left,
      chevron: parseFloat(chev.width) + parseFloat(chev.marginRight),
      mask: chev.webkitMaskImage || chev.maskImage,
    };
  });
  assert.match(m.mask, /svg/, 'WebKit sem o chevron canônico');
  assert.ok(Math.abs(m.offset - m.chevron) <= 1,
    `texto do summary a ${m.offset}px, chevron ocupa ${m.chevron}px — sobrou o marcador nativo`);
});

test('gravidade · revisão de Transações: nome neutro em --text e ícone em accent', async (t) => {
  const page = await openDesktop(t, '/transacoes', '#trx-uncat .trx-rev-name');
  const text = await page.evaluate(tokenRgb, '--text');
  const accent = await page.evaluate(tokenRgb, '--accent-h');
  const names = await page.locator('.trx-rev-name').evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
  const icons = await page.locator('.trx-rev-ico').evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
  assert.ok(names.length > 0);
  for (const c of names) assert.equal(c, text, 'nome da revisão fora do --text');
  for (const c of icons) assert.equal(c, accent, 'ícone de revisão fora do tom de ação');
});

test('gravidade · "Atenção" do Plano: um card, excedido primeiro, cor só no ícone', async (t) => {
  const page = await openDesktop(t, '/plano', '.attn-list .collapse-banner');
  const view = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#pl-alerts .collapse-banner')];
    return {
      cards: document.querySelectorAll('#pl-alerts .attn-list').length,
      insideCard: rows.every((r) => r.parentElement?.classList.contains('attn-list')),
      ids: rows.map((r) => r.id),
      icons: rows.map((r) => String(r.querySelector('.banner-icon')?.getAttribute('class'))),
      backgrounds: rows.map((r) => getComputedStyle(r).backgroundColor),
      titleColor: getComputedStyle(/** @type {Element} */ (document.querySelector('#pl-alerts .sec-title'))).color,
    };
  });
  assert.equal(view.cards, 1);
  assert.ok(view.insideCard, 'pendência fora do card único');
  assert.deepEqual(view.ids.slice(0, 2), ['exceeded-banner', 'unplanned-banner'], 'excedido vem antes da revisão');
  assert.match(view.icons[0], /banner-icon--bad/);
  assert.match(view.icons[1], /banner-icon--action/);
  for (const bg of view.backgrounds) assert.equal(bg, 'rgba(0, 0, 0, 0)', 'faixa tingida voltou');
  assert.equal(view.titleColor, await page.evaluate(tokenRgb, '--eyebrow-color'), 'o título tingiu');
});

test('T10 · Reserva incompleta é âmbar; chip de tipo e citação sem verde', async (t) => {
  const dash = await openDesktop(t, '/dashboard', '#dash-horizonte .dash-safety-reserve');
  const reserve = dash.locator('#dash-horizonte .dash-safety-reserve');
  assert.match(await reserve.innerText(), /Reserva/);
  assert.match(await reserve.locator('.dash-sum-meta').innerText(), /cobre 4,2 de 6 meses/);
  assert.equal(await reserve.locator('.dash-sum-seg').count(), 6, 'a Reserva mostra progresso na barra segmentada');
  assert.equal(await reserve.locator('.dash-safety-liquidity').count(), 0,
    'liquidez confirmada não ganha pílula de alerta');

  const auto = await openDesktop(t, '/automacao', '.ir-kind--regular');
  const green = await auto.evaluate(tokenRgb, '--green-txt');
  assert.notEqual(await auto.locator('.ir-kind--regular').first().evaluate((el) => getComputedStyle(el).color), green,
    'REGULAR é tipo, não status');

  const plano = await openDesktop(t, '/plano', '.pl-quote');
  const border2 = await plano.evaluate(tokenRgb, '--border2');
  assert.equal(await plano.locator('.pl-quote').evaluate((el) => getComputedStyle(el).borderLeftColor), border2);
});

test('Contas · todo cartão de dívida tem o título canônico; a linha tem uma altura só e a ação acompanha o conteúdo', async (t) => {
  const page = await openDesktop(t, '/contas', '.acct-debt');
  const cards = await page.locator('.acct-debt').evaluateAll((els) => els.map((el) => {
    const title = el.querySelector('.acct-bill-hd > .acct-card-title');
    const box = el.getBoundingClientRect();
    const source = el.querySelector('.acct-limit-source');
    const action = el.querySelector('.acct-debt-suggest');
    const sourceBox = source ? source.getBoundingClientRect() : null;
    const actionBox = action ? action.getBoundingClientRect() : null;
    return {
      name: el.getAttribute('aria-label'),
      weight: title ? getComputedStyle(title).fontWeight : null,
      top: Math.round(box.top),
      height: Math.round(box.height),
      actionGap: sourceBox && actionBox ? Math.round(actionBox.top - sourceBox.bottom) : null,
    };
  }));
  assert.ok(cards.length >= 4, 'fixture sem as variantes de cartão de dívida');
  for (const c of cards) assert.equal(c.weight, '600', `cartão «${c.name}» sem o título canônico`);
  // O rodapé não é mais empurrado para o fim do cartão: um vão de dezenas de
  // pixels entre "Extrato de …" e o botão lia como conteúdo faltando.
  for (const c of cards.filter(c => c.actionGap != null)) {
    assert.ok(Math.abs(c.actionGap) <= 16, `«${c.name}»: vão de ${c.actionGap}px antes da ação`);
  }
  const rows = new Map();
  for (const c of cards) rows.set(c.top, [...(rows.get(c.top) || []), c]);
  for (const [top, row] of rows) {
    assert.equal(new Set(row.map((c) => c.height)).size, 1, `linha em ${top}px com alturas diferentes`);
  }
});

test('Sobre · "Sair deste aparelho" tem cara de botão, como o vizinho', async (t) => {
  const page = await openDesktop(t, '/sobre', '#sb-logout');
  const borders = await page.evaluate(() => ['#sb-logout', '#sb-revoke-all'].map((sel) => {
    const cs = getComputedStyle(/** @type {Element} */ (document.querySelector(sel)));
    return `${cs.borderTopStyle} ${cs.borderTopWidth}`;
  }));
  assert.notEqual(borders[0], 'none 0px', 'o botão principal lê como rótulo');
  assert.equal(borders[0], borders[1]);
});
