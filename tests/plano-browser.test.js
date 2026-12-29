'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const {
  addAppCss,
  ROOT, chromiumLaunchOptions, installLocale, installSharedFormatters, installDomStubs, loadWebScripts,
  assertNoOverflow,
} = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { buildAllocationSummary } = require('../actual');

/**
 * Variante do fixture com `allocation` recalculada pelo MESMO código do backend.
 * Montar a allocation à mão no teste deixaria o payload divergir do de produção
 * — que é a classe de bug que esta página acabou de corrigir.
 * @param {{fixed?: number, guiltFree?: number, other?: number,
 *   investment?: number, savings?: number, income?: number,
 *   consignadoPrincipal?: number, extraordinary?: number}} parcels
 */
function planoWith(parcels = {}) {
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  const base = data.allocation.parcels;
  const income = parcels.income ?? data.allocation.incomeBasis;
  const fixed = parcels.fixed ?? base.fixed;
  const guiltFree = parcels.guiltFree ?? base.guiltFree;
  const other = parcels.other ?? base.other;
  const investment = parcels.investment ?? base.investment;
  const savings = parcels.savings ?? base.savings;
  const payroll = parcels.consignadoPrincipal == null
    ? null
    : { fixed: { consignadoPrincipal: parcels.consignadoPrincipal } };
  data.allocation = buildAllocationSummary({
    income: { budgeted: income, received: income, effective: income,
      ...(parcels.extraordinary
        ? { payroll: { extraordinaryCreditedNet: parcels.extraordinary } } : {}) },
    fixos: { budgeted: 0, spent: fixed },
    guiltFree: { budgeted: 0, spent: guiltFree },
    other: { budgeted: 0, spent: other },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: investment },
    reserva: { netFlow: savings },
    ...(payroll ? { payroll } : {}),
  }, { isCurrentMonth: false });
  data.income.effective = income;
  data.income.received = income;
  data.income.pillarBase = income;
  data.pillars.fixed.amount = fixed;
  data.pillars.investment.amount = investment;
  data.pillars.savings.amount = savings;
  if (data.pillars.guiltFree) data.pillars.guiltFree.amount = guiltFree;
  return data;
}

async function renderPlano(page, data, opts = {}) {
  const base = opts.realCss ? '<base href="http://actual.test/">' : '';
  if (opts.realCss) {
    await page.route('**/static/fonts/*.woff2', route => route.fulfill({
      path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)),
      contentType: 'font/woff2',
    }));
  }
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'plano.html'), 'utf8');
  await page.setContent(`${base}<main id="root">${partial}</main>`);
  if (opts.realCss) await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page);
  await installDomStubs(page);
  if (opts.realChart) await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'chart.umd.min.js') });
  await page.evaluate(({ payload, month, horizonte, horizonteFailures, horizonteIncomplete }) => {
    const w = /** @type {any} */ (window);
    w.getViewMonth = () => month || w.todayMonth();
    w.__planoPayload = payload;
    w.__horizontePayload = horizonte;
    w.__horizonteCalls = 0;
    w.__horizonteFailures = horizonteFailures || 0;
    w.__horizonteIncomplete = horizonteIncomplete || 0;
    w.cachedFetch = async (url, opts = {}) => {
      if (url.startsWith('/api/plano')) {
        w.__pushPlanoUpdate = fresh => opts.onUpdate?.({ ok: true, ...fresh });
        return { data: { ok: true, ...w.__planoPayload }, ok: true };
      }
      if (url.startsWith('/api/horizonte')) {
        w.__horizonteCalls++;
        w.__horizonteOpts = opts;
        w.__pushHorizonteUpdate = fresh => opts.onUpdate?.(fresh);
        if (w.__horizonteFailures > 0) {
          w.__horizonteFailures--;
          throw new Error('horizonte indisponível');
        }
        if (w.__horizonteIncomplete > 0) {
          w.__horizonteIncomplete--;
          return { data: { ok: true, incomplete: true, incompleteBlocks: ['big4'], big4: null }, ok: true };
        }
        if (w.__horizontePayload) return { data: { ok: true, ...w.__horizontePayload }, ok: true };
      }
      return { data: { ok: false }, ok: true };
    };
  }, {
    payload: data, month: opts.month, horizonte: opts.horizonte || null,
    horizonteFailures: opts.horizonteFailures,
    horizonteIncomplete: opts.horizonteIncomplete,
  });
  await loadWebScripts(page, ['plano-model.js', 'charts.js', 'plano.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.plano.init(document.getElementById('root')));
  await page.locator('#pl-content').waitFor({ state: 'visible', timeout: 15000 });
}

async function inspectScorecardLayout(page) {
  return page.evaluate(() => {
    const nodes = [
      document.documentElement,
      document.querySelector('.pl-plan'),
      ...document.querySelectorAll('.pl-score-row, .pl-score-row [role="cell"]'),
    ].filter(Boolean);
    const overflow = nodes.filter(node => {
      const style = getComputedStyle(node);
      return style.overflowX === 'visible' && node.scrollWidth > node.clientWidth + 1;
    }).map(node => ({
      node: node.className || node.nodeName,
      text: node.textContent.trim(),
      width: node.clientWidth,
      scrollWidth: node.scrollWidth,
    }));
    const firstRow = document.querySelector('.pl-score-row');
    const cells = [...firstRow.querySelectorAll('[role="cell"]')];
    const pillarName = firstRow.querySelector('.pl-score-name');
    const score = document.querySelector('.pl-score');
    const typographyOf = node => ({ fontSize: getComputedStyle(node).fontSize });
    const rect = index => {
      const { top, bottom, left, right } = cells[index].getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const header = document.querySelector('.pl-score .dtable-hd > *');
    const rootStyle = getComputedStyle(document.documentElement);
    const sizeOf = token => {
      const probe = document.createElement('span');
      probe.style.fontSize = rootStyle.getPropertyValue(token).trim();
      document.body.appendChild(probe);
      const fontSize = getComputedStyle(probe).fontSize;
      probe.remove();
      return { fontSize };
    };
    // Dinheiro nunca trunca: `.num` é nowrap + overflow:hidden, então cortar
    // aparece como scrollWidth maior que a caixa.
    const moneyTruncated = [...document.querySelectorAll('.pl-score-row .num')]
      .some(node => node.scrollWidth > node.clientWidth + 1);
    return {
      documentFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      overflow,
      gridColumns: getComputedStyle(firstRow).gridTemplateColumns.trim().split(/\s+/).filter(Boolean),
      textOverflow: [...document.querySelectorAll('.prv')].map(node => getComputedStyle(node).textOverflow),
      cells: cells.map((_, index) => rect(index)),
      // Uma faixa só = todas as células se sobrepõem verticalmente. Comparar o
      // `top` não serve: `align-items:center` centraliza, e a célula do pilar
      // tem duas linhas (nome + subtítulo), então nasce mais alto que as outras.
      sameRow: (() => {
        const boxes = cells.map(cell => cell.getBoundingClientRect());
        return boxes.every(box => box.top < boxes[0].bottom && box.bottom > boxes[0].top);
      })(),
      firstColWidth: Math.round(cells[0].getBoundingClientRect().width),
      legenda: document.querySelectorAll('.pl-composition-summary-list .pl-composition-item').length,
      linhas: document.querySelectorAll('.pl-score-row').length,
      colunas: getComputedStyle(firstRow).gridTemplateColumns.trim().split(/\s+/).length,
      // Faixas por SOBREPOSIÇÃO vertical, não por `top` distinto: com
      // `align-items:center` cada célula nasce num topo diferente dentro da
      // mesma faixa (a de Meta tem duas linhas), e contar tops dava 4 onde há
      // 2. `sameRow`, logo acima, já usava o critério certo.
      rowBands: (() => {
        const boxes = cells.map(cell => cell.getBoundingClientRect())
          .sort((a, b) => a.top - b.top);
        let bands = 0;
        let limit = -Infinity;
        for (const box of boxes) {
          if (box.top >= limit) { bands++; limit = box.bottom; }
          else limit = Math.max(limit, box.bottom);
        }
        return bands;
      })(),
      // Folga por célula de TEXTO: caixa menos o texto que ela contém. É o
      // número que esta mudança existe para derrubar — a 1440px sobravam
      // 185–259px por coluna, 693–849px de 1277px de linha.
      folgas: (() => {
        const range = document.createRange();
        const textCells = cells.filter(cell => !cell.classList.contains('pl-score-gauge'));
        return textCells.map(cell => {
          const leaves = [...cell.querySelectorAll('*')]
            .filter(node => !node.children.length && node.textContent.trim());
          const nodes = leaves.length ? leaves : [cell];
          const largura = Math.max(...nodes.map(node => {
            range.selectNodeContents(node);
            return range.getBoundingClientRect().width;
          }));
          return { cell: cell.className, folga: Math.round(cell.getBoundingClientRect().width - largura) };
        });
      })(),
      alturaLinha: Math.round(document.querySelector('.pl-score-row').getBoundingClientRect().height),
      cardHeight: Math.round(document.querySelector('#pl-big4').getBoundingClientRect().height),
      medidores: document.querySelectorAll('.pl-score-row .meter').length,
      // Visíveis ≠ existentes: no arranjo compacto a célula continua no DOM e
      // muda de faixa, nunca de existência.
      medidoresVisiveis: [...document.querySelectorAll('.pl-score-row .pl-score-gauge')]
        .filter(node => getComputedStyle(node).display !== 'none').length,
      // Nenhum elemento do bloco pode rolar na horizontal: spec §5,
      // "não há tabela rolável, clipping ou redução de valores financeiros".
      scrolls: [...document.querySelectorAll('#pl-big4 *')].some(node => {
        const cs = getComputedStyle(node);
        return (cs.overflowX === 'auto' || cs.overflowX === 'scroll')
          && node.scrollWidth > node.clientWidth + 1;
      }),
      moneyTruncated,
      tokens: {
        typeBody: sizeOf('--type-body'),
        typeSecondary: sizeOf('--type-secondary'),
      },
      typography: {
        pillarName: typographyOf(pillarName),
        header: typographyOf(header),
        // Por CLASSE, não por índice: com o medidor entrando como quarta
        // célula, `slice(1,5)` passaria a medir a célula errada.
        data: [...document.querySelectorAll(
          '.pl-score-row .pl-score-value, .pl-score-row .pl-score-atual,'
          + ' .pl-score-row .pl-cell-main')].slice(0, 4).map(typographyOf),
      },
      scoreHeight: Math.round(score.getBoundingClientRect().height),
    };
  });
}

test('PLANO: composição e scorecard emitem contrato visual e ARIA', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', error => errors.push(error.message));
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)));

  assert.equal(await page.locator('#pl-big4.card.pl-plan').count(), 1);
  assert.equal(await page.locator('.pl-composition-segment').count(), 6);
  // Mesma ordem de HISTORY_DEFS: as duas visualizações da página desenham as
  // mesmas seis entidades e as listavam em ordens diferentes.
  assert.deepEqual(
    await page.locator('.pl-composition-segment').evaluateAll(nodes =>
      nodes.map(node => (node.getAttribute('aria-label') || '').replace(/ [−<-]{0,2}\d.*$/, ''))),
    ['Fixos', 'Gasto livre', 'Reserva', 'Investimentos', 'Outros', 'Não alocado']);
  assert.equal(await page.locator('.pl-score-row[role="row"]').count(), 4);
  assert.deepEqual(await page.locator('.pl-score-row .pl-score-name').allTextContents(),
    ['Fixos', 'Gasto livre', 'Reserva', 'Investimentos']);
  // Cinco colunas: Pilar | Valor | % da base | Teto/alvo | Situação. A coluna
  // Progresso e as barras por linha saíram; a associação célula↔coluna no CSS
  // continua por classe, não por `nth-child`.
  assert.equal(await page.locator('.pl-score .dtable-hd [role="columnheader"]').count(), 5);
  const baseHeader = page.locator('.pl-score .dtable-hd [role="columnheader"]').nth(2);
  assert.equal(await baseHeader.innerText(), 'Da base');
  assert.match(await baseHeader.getAttribute('data-tooltip') || '', /De cada R\$ 100 da receita-base/,
    'a coluna "Da base" explica de que base é o percentual');
  assert.equal(await page.locator('.pl-score-row').first().locator('[role="cell"]').count(), 5);
  assert.equal(await page.locator('.pl-score-row .pl-score-gauge').count(), 0,
    'nenhuma barra de progresso por pilar');
  assert.equal(await page.locator('.pl-score-row--warn').count(), 1);
  assert.match(await page.locator('#pl-composition-summary').innerText(), /Receita-base.*R\$/);

  const fixed = page.locator('.pl-score-row').filter({ hasText: 'Fixos' });
  assert.match(await fixed.innerText(), /45%/);
  assert.match(await fixed.innerText(), /R\$\s*5\.400,00/);
  // Meta em duas linhas: regra em cima, dinheiro embaixo.
  assert.match(await fixed.innerText(), /≤ 70%[\s\S]*R\$\s*8\.400,00/);
  assert.match(await fixed.innerText(), /R\$\s*3\.000,00 abaixo/);
  const investment = page.locator('.pl-score-row').filter({ hasText: 'Investimentos' });
  assert.match(await investment.innerText(), /11%/);
  // Alvo de Investimentos/Reserva é um COMPROMISSO em reais (o aporte agendado
  // do mês), e é ele que manda na linha principal — o % vira contexto embaixo.
  // Inverter arredonda o compromisso: R$ 600 sobre R$ 12.000 dá 5%, e 5% de
  // volta dariam R$ 600 aqui, mas R$ 300 sobre R$ 20.000 no fixture viram 2% e
  // depois R$ 400, cobrando R$ 100 a mais do que o agendamento pede.
  assert.match(await investment.innerText(), /≥ R\$\s*600,00[\s\S]*5% da receita-base/);
  assert.doesNotMatch(await fixed.innerText(), /≥ R\$/, 'teto proporcional segue em %');
  assert.match(await investment.innerText(), /Alvo atingido/);
  assert.match(await page.locator('.pl-score-row').filter({ hasText: 'Gasto livre' }).innerText(), /R\$\s*100,00 abaixo/);
  const legenda = await page.locator('.pl-composition-summary-list').innerText();
  assert.match(legenda, /Outros[\s\S]*R\$\s*877,30/);
  assert.match(legenda, /Não alocado[\s\S]*R\$\s*1\.422,70/);
  assert.deepEqual(errors, []);
});

test('PLANO: receita extraordinária é fonte própria com cor, tooltip e sobra separada', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = planoWith({
    fixed: 1_600_000, guiltFree: 0, other: 0, investment: 0, savings: 0, income: 1_000_000,
  });
  data.allocation.extraordinaryIncome = 400_000;
  data.allocation.unallocated = -200_000;
  data.allocation.deficit = 200_000;
  data.pillars.fixed = { ...data.pillars.fixed, amount: 1_600_000, pct: 160 };
  data.income.payroll = { ...data.income.payroll, extraordinaryCreditedNet: 400_000 };
  await renderPlano(page, data, { realCss: true });

  const extra = page.locator('.pl-composition-segment--extraordinaryIncome');
  assert.equal(await extra.count(), 1);
  assert.equal(await extra.evaluate(node => node.classList.contains('pl-composition-segment--source')), true);
  const style = await extra.getAttribute('style');
  assert.match(style, /--sw:var\(--seg-extraordinario\)/);
  assert.doesNotMatch(style, /--seg-free/);
  const tip = await extra.getAttribute('data-tooltip');
  assert.match(tip, /13º, férias e PLR/);
  assert.doesNotMatch(tip, /R\$/);
  assert.match(await extra.getAttribute('aria-label') || '', /Receita extraordinária.*4\.000,00/);
  assert.match(await page.locator('#pl-composition-summary').innerText(),
    /Receita extraordinária \(fonte extraordinária\)/);
  assert.match(await page.locator('.pl-composition-summary-list').innerText(),
    /Receita extraordinária[\s\S]*R\$\s*4\.000,00/);
  const legend = page.locator('.pl-composition-item', { hasText: 'Receita extraordinária' });
  assert.equal(await legend.getAttribute('tabindex'), '0');
  assert.match(await legend.getAttribute('data-tooltip'), /13º, férias e PLR/);
  assert.equal(await page.locator('.pl-composition-note--extra').count(), 0,
    'sem sobra, a legenda já diz o valor extraordinário');
  assert.match(await page.locator('.pl-composition-note--deficit').innerText(),
    /R\$\s*2\.000,00/);
  assert.equal(await page.locator('.pl-composition-overflow').count(), 1);
  assert.deepEqual(await page.locator('.pl-composition-segment').evaluateAll(nodes => (
    nodes.reduce((result, node) => {
      const start = Number.parseFloat(node.style.left);
      const end = start + Number.parseFloat(node.style.width);
      return { start: Math.min(result.start, start), end: Math.max(result.end, end) };
    }, { start: Infinity, end: -Infinity })
  )).then(bounds => Math.abs(bounds.start) < 0.01 && Math.abs(bounds.end - 100) < 0.01), true);
  await page.close();
});

test('PLANO: receita extraordinária é o líquido creditado; Investimentos não cita a previdência extraordinária', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = planoWith({
    fixed: 900_000, guiltFree: 0, other: 0, investment: 80_000, savings: 0, income: 800_000,
  });
  data.allocation.extraordinaryIncome = 300_000;
  data.allocation.unallocated = 800_000 + 300_000 - 900_000 - 80_000;
  data.allocation.deficit = 0;
  data.income.payroll = { ...data.income.payroll, extraordinaryCreditedNet: 270_000 };
  data.investimento = { ...data.investimento, payroll: 80_000, payrollExtraordinary: 30_000,
    budgetNet: 0, spent: 80_000, netContribution: 80_000, netFlow: 80_000 };
  data.pillars.investment = { ...data.pillars.investment, amount: 80_000, pct: 10 };
  await renderPlano(page, data, { realCss: true });

  const extra = page.locator('.pl-composition-segment--extraordinaryIncome');
  const tip = (await extra.getAttribute('data-tooltip') || '').replace(/\u00a0/g, ' ');
  assert.doesNotMatch(tip, /R\$|Previdência/);

  const investment = page.locator('.pl-score-row').filter({ hasText: 'Investimentos' });
  const nameTip = (await investment.locator('.pl-score-name').getAttribute('data-tooltip') || '').replace(/\u00a0/g, ' ');
  assert.doesNotMatch(nameTip, /folha extraordinária/);
  await investment.locator('.pl-score-toggle').click();
  const panel = (await investment.locator('.pl-parts-panel').innerText()).replace(/\u00a0/g, ' ');
  assert.match(panel, /Previdência do 13º, férias ou PLR \(fora do pilar\)[\s\S]*R\$ 300,00/);
  assert.match(panel, /R\$ 800,00/);
  await page.close();
});

test('PLANO: contorno do déficit começa onde acabam as fontes (base + extraordinária)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const comExtra = ({ extraordinary, used }) => {
    const data = planoWith({
      fixed: used, guiltFree: 0, other: 0, investment: 0, savings: 0, income: 1_000_000,
    });
    data.allocation.extraordinaryIncome = extraordinary;
    data.allocation.unallocated = 1_000_000 + extraordinary - used;
    data.allocation.deficit = Math.max(0, used - 1_000_000 - extraordinary);
    data.income.payroll = { ...data.income.payroll, extraordinaryCreditedNet: extraordinary };
    data.pillars.fixed = { ...data.pillars.fixed, amount: used, pct: used / 10_000 };
    return data;
  };
  const medirContorno = page => page.evaluate(() => {
    const track = document.querySelector('.pl-composition-track').getBoundingClientRect();
    const overflow = document.querySelector('.pl-composition-overflow').getBoundingClientRect();
    const mark = /** @type {HTMLElement|null} */ (document.querySelector('.pl-composition-income'));
    return {
      widthPct: overflow.width / track.width * 100,
      leftPct: (overflow.left - track.left) / track.width * 100,
      incomeLeftPct: mark ? Number.parseFloat(mark.style.left) : null,
    };
  });

  await t.test('extraordinária parcial: contorno cobre só o déficit de R$ 2.000', async () => {
    const page = await browser.newPage();
    await renderPlano(page, comExtra({ extraordinary: 300_000, used: 1_500_000 }), { realCss: true });
    assert.match(await page.locator('.pl-composition-note--deficit').innerText(), /R\$\s*2\.000,00/);
    const dims = await medirContorno(page);
    // Base R$ 10.000 + extraordinária R$ 3.000 contra usos de R$ 15.000:
    // faixa de -3.000 a +15.000; o contorno começa em 16.000/18.000 e cobre
    // 2.000/18.000, não os 5.000 acima da receita-base.
    assert.ok(Math.abs(dims.leftPct - (16_000 / 18_000) * 100) < 0.5,
      `contorno começa em ${dims.leftPct}%`);
    assert.ok(Math.abs(dims.widthPct - (2_000 / 18_000) * 100) < 0.5,
      `contorno cobre ${dims.widthPct}%`);
    assert.ok(Math.abs(dims.incomeLeftPct - (13_000 / 18_000) * 100) < 0.01,
      'marco da receita-base continua separado no eixo');
    await page.close();
  });

  await t.test('extraordinária cobre todo o excedente: sem contorno nem nota de déficit', async () => {
    const page = await browser.newPage();
    await renderPlano(page, comExtra({ extraordinary: 500_000, used: 1_500_000 }), { realCss: true });
    assert.equal(await page.locator('.pl-composition-overflow').count(), 0);
    assert.equal(await page.locator('.pl-composition-note--deficit').count(), 0);
    await page.close();
  });

  await t.test('sem extraordinária: contorno segue começando no marco da receita-base', async () => {
    const page = await browser.newPage();
    await renderPlano(page, comExtra({ extraordinary: 0, used: 1_500_000 }), { realCss: true });
    const dims = await medirContorno(page);
    assert.ok(Math.abs(dims.leftPct - (10_000 / 15_000) * 100) < 0.5);
    assert.ok(Math.abs(dims.widthPct - (5_000 / 15_000) * 100) < 0.5);
    assert.ok(Math.abs(dims.incomeLeftPct - dims.leftPct) < 0.01);
    await page.close();
  });
});

test('PLANO: amortização do consignado ocupa a barra e explica o estouro de caixa', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  await t.test('o principal fecha a composição e entra na legenda e no resumo acessível', async () => {
    const page = await browser.newPage();
    // Receita R$ 1.000, despesa R$ 20, principal R$ 80. Antes o segmento não
    // existia e a barra somava R$ 920 de R$ 1.000.
    await renderPlano(page, planoWith({
      fixed: 2000, guiltFree: 0, other: 0, investment: 0, savings: 0,
      income: 100000, consignadoPrincipal: 8000,
    }));
    const amortization = page.locator('.pl-composition-segment--amortization');
    assert.equal(await amortization.count(), 1);
    assert.match(await amortization.getAttribute('data-tooltip'), /diminui a dívida/);
    assert.match(await amortization.getAttribute('aria-label'),
      /Amortização do consignado 8%, R\$\s*80,00/);
    assert.match(await page.locator('#pl-composition-summary').innerText(),
      /Amortização do consignado \(saída de caixa\) 8%, R\$\s*80,00/);
    assert.match(await page.locator('.pl-composition-summary-list').innerText(),
      /Amortização do consignado[\s\S]*R\$\s*80,00/);
    assert.equal(await page.locator('.pl-composition-overflow').count(), 0);
    const bounds = await page.locator('.pl-composition-segment').evaluateAll(nodes => (
      nodes.reduce((result, node) => {
        const start = Number.parseFloat(node.style.left);
        const end = start + Number.parseFloat(node.style.width);
        return { start: Math.min(result.start, start), end: Math.max(result.end, end) };
      }, { start: Infinity, end: -Infinity })
    ));
    assert.ok(Math.abs(bounds.start) < 0.01, `barra começa em ${bounds.start}%`);
    assert.ok(Math.abs(bounds.end - 100) < 0.01, `barra termina em ${bounds.end}%`);
    await page.close();
  });

  await t.test('consignado sem composição aparece na legenda com o tooltip do extrato ausente', async () => {
    const page = await browser.newPage();
    const data = planoWith({ fixed: 2000, guiltFree: 0, other: 0, investment: 0, savings: 0, income: 100000 });
    data.allocation.consignadoSemComposicao = 8000;
    data.allocation.unallocated = 90000;
    await renderPlano(page, data);
    const item = page.locator('.pl-composition-item', { hasText: 'composição desconhecida' });
    assert.match(await item.innerText(), /R\$\s*80,00/);
    assert.match(await item.getAttribute('data-tooltip'), /Falta o extrato do contrato/);
    assert.equal(await page.locator('.pl-composition-segment--unknownLoan').count(), 1);
    assert.equal(await page.locator('.pl-composition-segment--amortization').count(), 0);
    await page.close();
  });

  await t.test('despesa de R$ 950 + principal de R$ 80 mostra o estouro de R$ 30', async () => {
    const page = await browser.newPage();
    await renderPlano(page, planoWith({
      fixed: 95000, guiltFree: 0, other: 0, investment: 0, savings: 0,
      income: 100000, consignadoPrincipal: 8000,
    }));
    assert.equal(await page.locator('.pl-composition-segment--amortization').count(), 1);
    assert.equal(await page.locator('.pl-composition-overflow').count(), 1);
    assert.match(await page.locator('.pl-composition-note--deficit').innerText(),
      /Usos de R\$\s*1\.030,00 passam da receita-base em R\$\s*30,00/);
    assert.match(await page.locator('#pl-composition-summary').innerText(),
      /Usos de R\$\s*1\.030,00 passam da receita-base em R\$\s*30,00/);
    // Estouro de 3%: marco em 97,09% da faixa, colado na ponta, fica oculto.
    assert.equal(await page.locator('.pl-composition-mark').count(), 0);
    assert.equal(await page.locator('.pl-composition-axis').getAttribute('hidden'), '');
    await page.close();
  });
});

test('PLANO: Big 3, indisponibilidade, reconciliação e revalidação preservam a composição', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  await t.test('Big 3 omite Gasto livre da faixa, legenda e scorecard', async () => {
    const page = await browser.newPage();
    const data = planoWith({ guiltFree: 0 });
    data.classification.enabled.guiltFree = false;
    delete data.pillars.guiltFree;
    data.expenses.guiltFree = 0;
    await renderPlano(page, data);
    assert.equal(await page.locator('.pl-composition-segment').count(), 5);
    assert.equal(await page.locator('.pl-composition-segment').count(), 5);
    assert.equal(await page.locator('.pl-score-row').count(), 3);
    assert.equal((await page.locator('#pl-big4').innerText()).includes('Gasto livre'), false);
    await page.close();
  });

  await t.test('renda zero mantém scorecard e Situação diz indisponível', async () => {
    const page = await browser.newPage();
    const data = planoWith({ income: 0 });
    for (const pillar of Object.values(data.pillars)) pillar.pct = null;
    await renderPlano(page, data);
    assert.match(await page.locator('#pl-big4').innerText(), /Sem receita-base para calcular a composição/);
    assert.equal(await page.locator('.pl-composition-total').count(), 0);
    assert.equal(await page.locator('.pl-score-row').count(), 4);
    // Sem receita-base não há margem, e Situação precisa DIZER isso. A coluna
    // mostrava `Alvo atingido` nos pilares de mínimo e `Excedeu R$ 0,00` nos de
    // teto, porque `marginAmount` chega `null` e `null >= 0` é true em JS —
    // afirmação de meta cumprida sobre pilar que ninguém conseguiu avaliar.
    // Por CLASSE, não por `nth-child(5)`: o medidor entrou como quarta célula e
    // Situação virou a sexta — o índice apontaria para Meta e o guarda passaria
    // a medir a coluna errada, calado.
    const situacoes = await page.locator('.pl-score-row .pl-score-status')
      .allTextContents();
    assert.deepEqual(situacoes.map(t => t.trim()), Array(4).fill('Sem receita-base'));
    await page.close();
  });

  await t.test('resgate usa faixa reconciliada sem largura negativa', async () => {
    const page = await browser.newPage();
    const data = planoWith({ investment: -100000 });
    data.pillars.investment = { amount: -100000, pct: -10, target: 5, ok: false, state: 'fail', reason: null, partial: true };
    data.investimento = { ...data.investimento, contributed: 0, withdrawn: 100000, netContribution: -100000 };
    await renderPlano(page, data);
    // Resgate é FONTE: hachurado, à esquerda do zero, e a nota nomeia a região
    // — sem isso o bloco lê como um aporte espelhado.
    const investment = page.locator('.pl-composition-segment--source').first();
    assert.equal(await investment.count(), 1);
    assert.match(await page.locator('#pl-big4').innerText(), /Resgate líquido/);
    // A nota não cita mais "à esquerda de 0%": os marcos passaram a ser
    // nomeados ("Origem", "Receita-base") e a nota nomeia a NATUREZA do
    // dinheiro, que é o que ela sempre existiu para dizer — resgate é entrada,
    // não aporte.
    assert.match(await page.locator('.pl-composition-note--warn').innerText(),
      /resgatados financiaram o mês — entrada, não aporte/);
    // Resgate NÃO vira medidor: `amount < 0` sobre um alvo positivo só teria
    // fração com `Math.abs`, e aí a barra afirmaria progresso onde houve
    // saída. A linha continua dizendo "Resgate líquido" em texto.
    assert.equal(await page.locator('.pl-score-row').filter({ hasText: 'Investimentos' })
      .locator('.meter').count(), 0);
    assert.equal(await page.locator('.pl-composition-segment--source').count(), 1);
    assert.match(await page.locator('.pl-score-row').filter({ hasText: 'Investimentos' }).innerText(), /−R\$\s*1\.000,00/);
    assert.match(await investment.getAttribute('style'), /width:(?!-)/);
    // Fonte pinta por `--sw`; `background` inline zeraria o background-image da
    // hachura, e o segmento sairia liso como um aporte.
    assert.match(await investment.getAttribute('style'), /--sw:/);
    const bounds = await page.locator('.pl-composition-segment').evaluateAll(nodes => (
      nodes.reduce((result, node) => {
        const start = Number.parseFloat(node.style.left);
        const end = start + Number.parseFloat(node.style.width);
        return { start: Math.min(result.start, start), end: Math.max(result.end, end) };
      }, { start: Infinity, end: -Infinity })
    ));
    assert.ok(Math.abs(bounds.start) < 0.01, `barra começa em ${bounds.start}%`);
    assert.ok(Math.abs(bounds.end - 100) < 0.01, `barra termina em ${bounds.end}%`);
    await page.close();
  });

  await t.test('déficit mostra nota, segmento explícito e marco de 100%', async () => {
    const page = await browser.newPage();
    const data = planoWith({ fixed: 800000, investment: 500000 });
    data.pillars.fixed.pct = 80;
    data.pillars.investment.pct = 50;
    await renderPlano(page, data);
    // O rombo é a CAUDA além do marco de 100%, marcada por contorno. Havia
    // também um bloco cinza antes do 0%, pintando o mesmo valor duas vezes e do
    // lado que nesta barra significa resgate.
    assert.equal((await page.locator('#pl-big4').innerText()).includes('Déficit não alocado'), false);
    assert.equal(await page.locator('.pl-composition-overflow').count(), 1);
    assert.match(await page.locator('.pl-composition-note--deficit').innerText(),
      /passam da receita-base em/);
    assert.equal(await page.locator('.pl-composition-note--deficit .prv').count(), 2);
    assert.ok(await page.locator('#pl-composition-summary .prv').count() > 0);
    assert.equal(await page.locator('.pl-composition-income').count(), 1);
    const negatives = await page.locator('.pl-composition-segment').evaluateAll(nodes =>
      nodes.filter(node => Number.parseFloat(node.style.left) < 0
        || Number.parseFloat(node.style.width) < 0).length);
    assert.equal(negatives, 0);
    // O total percentual em destaque saiu do cabeçalho, e com ele o risco que
    // esta asserção media: nada mais pode afirmar "100%" enquanto a pilha passa
    // visivelmente do marco. Os marcos passaram a ser NOMEADOS, então o guarda
    // agora exige o nome e proíbe o número — se o percentual voltar ao marco, a
    // contradição volta junto.
    const marcos = await page.locator('.pl-composition-income, .pl-composition-zero')
      .allTextContents();
    assert.deepEqual(marcos.map(t => t.trim()), ['Receita-base']);
    assert.equal(await page.locator('.pl-composition-total').count(), 0);
    await page.close();
  });

  await t.test('Envelope com A orçar negativo desenha falta de alocação, não gasto excedente', async () => {
    const page = await browser.newPage();
    const data = JSON.parse(JSON.stringify(fixtures.plano));
    data.allocation = buildAllocationSummary({
      budgetSemantics: {
        mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget: -25000,
      },
      income: { received: 500000 },
      fixos: {
        spent: 420000, allocated: 525000, carriedIn: 0,
        capacity: 525000, available: 105000, overspentAmount: 0, groups: [],
      },
      guiltFree: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0, groups: [] },
      other: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0, groups: [] },
      hiddenExpenses: 0,
      unplanned: { uncategorized: { total: 0, count: 0 } },
      investimento: { netFlow: 0 },
      reserva: { netFlow: 0 },
    }, { isCurrentMonth: false });
    data.income = { ...data.income, effective: 500000, pillarBase: 500000, received: 500000 };
    await renderPlano(page, data);

    // Receita 5.000, gasto 4.200 e A orçar −250: o snapshot tem sobrealocação,
    // mas o gasto não passa da receita. Nada de cauda de estouro.
    assert.equal(await page.locator('.pl-composition-track .pl-composition-overflow').count(), 0);
    assert.equal(await page.locator('.pl-composition-track .pl-composition-shortfall-rule').count(), 1);
    const note = await page.locator('.pl-composition-note--deficit').innerText();
    assert.match(note, /Orçado além do disponível \(A orçar\): R\$\s*250,00/);
    assert.doesNotMatch(note, /acima da receita/i);
    assert.match(await page.locator('#pl-composition-summary').innerText(),
      /Orçado R\$\s*250,00 além do disponível \(A orçar\)/);
    assert.match(await page.locator('.pl-composition-mark.pl-composition-shortfall').innerText(),
      /A orçar negativo/);
    await page.close();
  });

  await t.test('margens de um centavo não contradizem o estado de falha', async () => {
    const page = await browser.newPage();
    const data = JSON.parse(JSON.stringify(fixtures.plano));
    data.income.effective = 100000;
    // Alvo em reais e unidade da meta vêm do backend, como no payload real:
    // 70% de R$ 1.000 são R$ 700,00, e o aporte agendado é R$ 50,00.
    data.pillars.fixed = { amount: 70001, pct: 70, target: 70, targetAmount: 70000, targetKind: 'ratio', ok: false, state: 'fail', reason: null, partial: true };
    data.pillars.investment = { amount: 4999, pct: 5, target: 5, targetAmount: 5000, targetKind: 'amount', ok: false, state: 'fail', reason: null, partial: true };
    await renderPlano(page, data);
    const fixed = await page.locator('.pl-score-row').filter({ hasText: 'Fixos' }).innerText();
    const investment = await page.locator('.pl-score-row').filter({ hasText: 'Investimentos' }).innerText();
    // Margem e Estado viraram a coluna Situação, e é ela que não pode arredondar
    // o centavo para dentro da regra: um centavo de excesso nunca vira
    // "No teto", e um centavo de falta nunca vira "Alvo atingido".
    assert.match(fixed, /R\$\s*0,01 acima/);
    assert.doesNotMatch(fixed, /No teto/);
    assert.match(investment, /Faltam R\$\s*0,01/);
    assert.doesNotMatch(investment, /Alvo atingido/);
    // Sem medidor por linha, o estado continua legível: o trilho da linha e a
    // Situação escrita dizem o mesmo, e a cor não é o único sinal.
    const row = page.locator('.pl-score-row').filter({ hasText: 'Fixos' });
    assert.equal(await row.locator('.meter').count(), 0);
    assert.match(await row.getAttribute('class'), /pl-score-row--bad/);
    await page.close();
  });

  await t.test('mês fechado usa a mesma Situação concisa, sem cauda temporal', async () => {
    const page = await browser.newPage();
    await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), { month: '2026-07' });
    const score = await page.locator('.pl-score').innerText();
    assert.doesNotMatch(score, /até agora|até o teto|teto do pilar/);
    assert.match(score, /abaixo/);
    const cats = await page.locator('#pl-cats').innerText();
    assert.doesNotMatch(cats, /\brestantes\b/);
    await page.close();
  });

  await t.test('cabeçalho diz o horizonte da despesa e do orçado no mês em andamento', async () => {
    const ctxDe = async month => {
      const page = await browser.newPage();
      await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), month ? { month } : {});
      const text = (await page.locator('#pl-head .phead-ctx').innerText()).replace(/\u00A0/g, ' ');
      await page.close();
      return text;
    };
    // Em andamento a despesa termina HOJE e o orçado é do mês inteiro.
    assert.match(await ctxDe(null),
      /^gasto até hoje, sem os descontos do holerite, R\$ [\d.,]+ · orçamento do mês inteiro R\$ [\d.,]+$/);
    // Fechado: os dois são do mês inteiro, sem qualificador.
    assert.match(await ctxDe('2026-07'),
      /^gasto no mês, sem os descontos do holerite, R\$ [\d.,]+ · orçamento R\$ [\d.,]+$/);
  });

  await t.test('mês corrente mantém a Situação concisa e a ressalva em aria', async () => {
    const page = await browser.newPage();
    await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)));
    const score = await page.locator('.pl-score').innerText();
    assert.doesNotMatch(score, /até o teto|até agora|teto do pilar/);
    assert.match(score, /abaixo/);
    assert.match(await page.locator('.pl-score-status').first().getAttribute('aria-label') || '', /Mês em andamento/i);
    await page.close();
  });

  await t.test('revalidação substitui o bloco sem duplicar composição ou linhas', async () => {
    const page = await browser.newPage();
    await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)));
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__pushPlanoUpdate({ ...w.__planoPayload, quote: { text: 'atualizado', author: 'Morgan Housel' } });
    });
    assert.equal(await page.locator('.pl-composition').count(), 1);
    assert.equal(await page.locator('.pl-score-row').count(), 4);
    await page.close();
  });
});

test('PLANO: configuração sem categorias válidas cita o caminho do schema, não a env var antiga', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.classification.configured.fixed = false;
  data.classification.configured.guiltFree = false;
  await renderPlano(page, data);
  const body = await page.locator('#configuration-body').innerHTML();
  assert.doesNotMatch(body, /FIXED_CATEGORIES/);
  assert.doesNotMatch(body, /GUILT_FREE_CATEGORIES/);
  assert.match(body, /categorias\.fixos/);
  assert.match(body, /categorias\.gastoLivre/);
  await page.close();
});

test('PLANO: scorecard mantém hierarquia e valores legíveis em desktop, tablet e mobile', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const measurements = new Map();
  for (const viewport of [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 1024, height: 900 },
    { width: 1023, height: 900 },
    { width: 768, height: 900 },
    { width: 767, height: 900 },
    { width: 390, height: 844 },
    { width: 360, height: 780 },
  ]) {
    const page = await browser.newPage({ viewport });
    await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), { realCss: true });
    // Guardião compartilhado, no lugar do check artesanal que vivia aqui: mede
    // a CÉLULA e pega conteúdo pintado por cima do vizinho em qualquer largura.
    await assertNoOverflow(page, { label: `plano ${viewport.width}px` });
    measurements.set(viewport.width, await inspectScorecardLayout(page));
    await page.close();
  }

  for (const [width, measurement] of measurements) {
    assert.equal(measurement.documentFits, true, `${width}px não pode criar rolagem horizontal da página`);
    assert.deepEqual(measurement.overflow, [], `${width}px não pode cortar linhas, células ou legenda`);
    // Tipografia lida dos TOKENS, nunca de px literal: a versão anterior travava
    // '13px'/'14px' no teste e passava verde sobre `font-size` cru no CSS.
    // A escala principal é a mesma no desktop e no celular; a ênfase de
    // Atual vem de peso e cor, sem criar outro tamanho de fonte.
    const body = measurement.tokens.typeBody;
    assert.deepEqual(measurement.typography.data.slice(1), Array(3).fill(body),
      `${width}px usa o corpo canônico de tabela densa`);
    assert.equal(measurement.typography.data[0].fontSize, body.fontSize,
      `${width}px: Atual segue a escala principal, com ênfase por peso e cor`);
    assert.equal(measurement.typography.pillarName.fontSize, body.fontSize,
      `${width}px mantém o nome do pilar no corpo da tabela`);
    assert.equal(measurement.typography.header.fontSize, measurement.tokens.typeSecondary.fontSize,
      `${width}px usa o header de tabela densa (--type-secondary)`);
    // As CINCO células existem em toda largura — o que muda é o arranjo, e
    // nenhum deles rola (spec §5: "não há tabela rolável").
    assert.equal(measurement.cells.length, 5, `${width}px mantém as cinco células`);
    assert.equal(measurement.scrolls, false, `${width}px não pode rolar`);
    assert.equal(measurement.linhas, 4,
      `${width}px: o scorecard é só dos quatro pilares (spec §3.2)`);
    assert.equal(measurement.legenda, 6,
      `${width}px: a legenda nomeia as seis parcelas desenhadas`);
    // ─── O GUARDIÃO DESTA MUDANÇA ────────────────────────────────────────
    // Coluna de texto não pode voltar a esticar sobre conteúdo de tamanho
    // fixo. 140px é folgado para respiro de tabela e apertado o bastante para
    // reprovar o `1fr` que produzia 259px. Quando falhar, a correção é pôr
    // TETO no track (`minmax(piso, teto)`), nunca afrouxar o número.
    const folga = [...measurement.folgas].sort((a, b) => b.folga - a.folga)[0];
    assert.ok(folga.folga <= 140,
      `${width}px: ${folga.cell} com ${folga.folga}px de folga — `
      + 'coluna esticando sobre conteúdo fixo (use minmax com teto)');
    assert.equal(measurement.medidores, 0,
      `${width}px: o scorecard não repete o progresso em barras por linha`);
  }

  // OS ARRANJOS DA SPEC §5.
  //
  // <768px — duas faixas: nome+situação e os três números embaixo. Três
  // colunas de grade (`auto auto 1fr`): os números da faixa de baixo precisam
  // de coluna própria, e a folga fica na última, para a meta encostar à
  // direita em vez de sobrar buraco no meio.
  // O teto por largura é MEDIDO, não redondo: a 360px a meta de mínimo
  // (`≥ R$ 600,00` + `5% da receita-base`) quebra em duas linhas e o pilar vai
  // a 128px. Um teto único obrigaria a afrouxar 390px para caber 360px, e o
  // guarda pararia de proteger a largura que importa.
  for (const [width, teto, cardTeto] of [[360, 135, 640], [390, 120, 620], [767, 120, 620]]) {
    const m = measurements.get(width);
    if (!m) continue;
    assert.equal(m.colunas, 3, `${width}px: bloco vertical de três colunas`);
    assert.equal(m.rowBands, 2, `${width}px: duas faixas por pilar`);
    // O NÚMERO QUE MOTIVOU A MUDANÇA. Cada pilar gastava 159–176px, e os
    // quatro somavam 655px num card de 811px — mais alto que a viewport de
    // 844px do iPhone, com o único pilar em alerta exigindo duas rolagens.
    assert.ok(m.alturaLinha <= teto,
      `${width}px: pilar com ${m.alturaLinha}px — o bloco volta a não caber na tela`);
    assert.ok(m.cardHeight <= cardTeto,
      `${width}px: card do mês com ${m.cardHeight}px não cabe na tela`);
  }
  // ≥768px sem sidebar, o card já passa dos 720px do limiar e recebe o arranjo
  // largo. Quem escolhe é a LARGURA DO CARD, não a da janela — o caso estreito
  // é exercido no teste seguinte, encolhendo o card de propósito.
  for (const width of [768, 1023, 1024, 1440, 1920]) {
    const m = measurements.get(width);
    if (!m) continue;
    assert.equal(m.colunas, 5, `${width}px: cinco colunas no card largo`);
    assert.equal(m.sameRow, true, `${width}px: a linha ocupa uma faixa só`);
  }
});

/** Plano com Reserva e/ou Investimentos sem aporte agendado e sem movimento. */
function planoSemCompromisso(keys) {
  const data = planoWith(Object.fromEntries(keys.map(key => [key, 0])));
  for (const key of keys) {
    data.pillars[key] = {
      amount: 0, pct: 0, target: 0, targetAmount: 0, targetKind: 'amount',
      ok: true, state: 'ok', reason: null, partial: true,
    };
  }
  return data;
}

test('PLANO: Reserva sem aporte nem alvo fica numa linha sem seta', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    await renderPlano(page, planoSemCompromisso(['savings']), { realCss: true });
    const row = page.locator('.pl-score-row').filter({ hasText: 'Reserva' });
    assert.equal(await row.locator('.pl-score-toggle, .chev-row').count(), 0);
    assert.equal(await row.locator('.pl-score-value').isVisible(), true);
    assert.match(await row.innerText(), /Sem aporte agendado/);
    await assertNoOverflow(page, { label: `plano sem aporte ${viewport.width}px` });
    await page.close();
  }
});

// O ARRANJO É ESCOLHIDO PELO CARD, NÃO PELA JANELA. A sidebar colapsa de 220px
// para 52px, então a mesma janela de 1023px dá 741px de card com ela aberta e
// 908px fechada: um breakpoint de viewport acerta numa e erra na outra, e foi
// exatamente assim que o arranjo compacto ficou valendo num card de 908px,
// deixando 189px de folga numa única célula de texto.
//
// Este teste encolhe o CARD com a janela grande — se a regra voltar a ser
// `@media`, o arranjo não muda e ele falha.
test('PLANO: o arranjo compacto é escolhido pela largura do CARD, não da janela', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), { realCss: true });

  const arranjo = async () => page.evaluate(() => {
    const row = document.querySelector('.pl-score-row');
    const cells = [...row.querySelectorAll('[role="cell"]')];
    const boxes = cells.map(cell => cell.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    let faixas = 0;
    let limit = -Infinity;
    for (const box of boxes) {
      if (box.top >= limit) { faixas++; limit = box.bottom; }
      else limit = Math.max(limit, box.bottom);
    }
    return {
      colunas: getComputedStyle(row).gridTemplateColumns.trim().split(/\s+/).length,
      template: getComputedStyle(row).gridTemplateColumns,
      faixas,
      cardW: Math.round(document.querySelector('#pl-big4').getBoundingClientRect().width),
    };
  });

  const largo = await arranjo();
  assert.equal(largo.colunas, 5, `card de ${largo.cardW}px usa as cinco colunas`);

  // 600px de card numa janela de 1440 — a largura que a banda do tablet tem em
  // produção com a sidebar aberta.
  await page.evaluate(() => {
    /** @type {HTMLElement} */ (document.querySelector('.db-inner')).style.maxWidth = '600px';
  });
  const estreito = await arranjo();
  assert.ok(estreito.cardW <= 720, `card encolhido para ${estreito.cardW}px`);
  assert.equal(estreito.colunas, 5,
    'card estreito mantém as cinco colunas de texto, com a janela ainda em 1440px');
  assert.notEqual(estreito.template, largo.template,
    'o card estreito usa a largura compacta, escolhida pelo container');
  assert.equal(estreito.faixas, 1, 'as cinco colunas continuam numa faixa legível');
  await assertNoOverflow(page, { label: 'plano card estreito' });
});

// NADA da composição pode existir só dentro de um alvo de toque de 25px, e toda cor desenhada na
// barra tem nome na legenda: sem ela o leitor adivinha qual pilar é cada cor.
test('PLANO: cada parcela da composição tem nome, cor e valor na legenda', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)));

  const resumo = await page.evaluate(() => (
    [...document.querySelectorAll('.pl-composition-summary-list .pl-composition-item')]
      .map(node => ({
        rotulo: node.querySelector('span:not(.rpt-dot)').textContent.trim(),
        valor: (node.querySelector('b') || {}).textContent || null,
        swatch: Boolean(node.querySelector('.rpt-dot')),
      }))
  ));
  const scorecard = await page.evaluate(() => (
    [...document.querySelectorAll('.pl-score-row .pl-score-name')].map(n => n.textContent.trim())
  ));
  const parcelas = await page.locator('.pl-composition-segment').evaluateAll(nodes =>
    nodes.map(node => (node.getAttribute('aria-label') || '').replace(/ [−<-]{0,2}\d.*$/, '')));

  assert.equal(scorecard.length, 4, 'scorecard só com os quatro pilares (§3.2)');
  assert.equal(resumo.every(item => item.swatch), true, 'todo item liga cor a nome');
  assert.equal(resumo.every(item => /R\$/.test(item.valor || '')), true,
    'todo item do resumo carrega o valor em reais');
  // O percentual continua fora: ele é a coluna `Atual` da tabela (#908).
  assert.equal(resumo.some(item => /%/.test(item.valor || '')), false,
    'percentual no resumo repete a coluna Atual');

  for (const parcela of parcelas) {
    assert.ok(resumo.some(item => item.rotulo === parcela),
      `"${parcela}" está na barra sem nome na legenda`);
  }

  // Tooltips continuam — complementares, nunca a única fonte (§6).
  const tips = await page.locator('.pl-composition-segment').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-tooltip')));
  assert.equal(tips.every(Boolean), true, 'todo segmento mantém tooltip');
  // O resumo para leitor de tela segue com as SEIS: repetição em texto
  // acessível atende outra consulta, e é permitida.
  const acessivel = await page.locator('#pl-composition-summary').innerText();
  for (const parcela of parcelas) {
    assert.ok(acessivel.includes(parcela), `resumo acessível sem "${parcela}"`);
  }
});

test('PLANO: composição e histórico tratam resgate do mesmo jeito', async t => {
  // As duas visualizações desenham as MESMAS seis entidades, uma embaixo da
  // outra. A hachura entrou na composição e não no histórico: a mesma entidade,
  // no mesmo mês, saía hachurada em cima e lisa embaixo — e no histórico um
  // resgate só se distinguia de um aporte pelo lado do zero.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = planoWith({ investment: -62025, savings: -38993 });
  const horizonte = JSON.parse(JSON.stringify(fixtures.horizonte));
  const ultimo = horizonte.big4.history[horizonte.big4.history.length - 1];
  ultimo.investment = { ...ultimo.investment, pct: -5, ok: false };
  ultimo.savings = { ...ultimo.savings, pct: -3, ok: false };
  // `realCss`: a hachura mora no CSS (`.rpt-dot--hatch`), então sem a folha
  // real o teste mediria `backgroundImage:none` e passaria verde sobre um
  // swatch que na tela sai liso.
  await renderPlano(page, data, { horizonte, realCss: true });

  const swatchKind = sel => page.evaluate(selector => (
    [...document.querySelectorAll(selector)].map(node => {
      const dot = node.querySelector('.rpt-dot');
      const label = (node.querySelector('.rpt-leg-lbl') || node).textContent.trim();
      if (!dot) return `${label}:sem-swatch`;
      return `${label}:${getComputedStyle(dot).backgroundImage === 'none' ? 'solido' : 'hachurado'}`;
    })
  ), sel);

  // Na composição quem carrega a hachura é o próprio SEGMENTO — a legenda em
  // bloco saiu, e o tooltip é que nomeia a cor.
  const composicao = await page.evaluate(() => (
    [...document.querySelectorAll('.pl-composition-segment')].map(node => {
      const label = (node.getAttribute('aria-label') || '').replace(/ [−<-]{0,2}\d.*$/, '');
      return label + ':'
        + (getComputedStyle(node).backgroundImage === 'none' ? 'solido' : 'hachurado');
    })
  ));
  assert.ok(composicao.includes('Investimentos:hachurado'), composicao.join(' | '));
  assert.ok(composicao.includes('Reserva:hachurado'), composicao.join(' | '));

  // A legenda do histórico é gerada por `legendHtml`, não escrita à mão no
  // partial — era por isso que ela não acompanhava a hachura.
  const historico = await swatchKind('#pl-b4h-legend .rpt-leg');
  assert.ok(historico.includes('Investimentos:hachurado'), historico.join(' | '));
  assert.ok(historico.includes('Reserva:hachurado'), historico.join(' | '));
  // Série sem mês de resgate no período fica sólida: swatch que não espelha
  // nenhum mark é ruído.
  assert.ok(historico.includes('Fixos:solido'), historico.join(' | '));
  assert.ok(historico.includes('* mês parcial (em andamento):sem-swatch'), historico.join(' | '));

  // E o MARK do histórico acompanha: `backgroundColor` scriptable devolve
  // padrão no valor negativo e cor sólida no positivo.
  const fill = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    const paint = w.Charts.signedFill('#219e68');
    return {
      negativo: typeof paint({ raw: -5 }) === 'object' ? 'padrao' : 'solido',
      positivo: typeof paint({ raw: 11 }) === 'object' ? 'padrao' : 'solido',
    };
  });
  assert.deepEqual(fill, { negativo: 'padrao', positivo: 'solido' });
});

// Constância e Suficiente saíram do card "Evolução do plano" (Suficiente em
// v2.197.0, Constância em 15/09/2026: a aderência contava pilar sem meta como
// acerto e a sequência nunca passou de zero em fixture sintético). Nem um payload com
// `streak`, `adherenceScore` ou `enough` pode trazê-las de volta; e sem série o
// card mostra o estado vazio em vez de sumir.
test('PLANO: Evolução do plano não tem Constância nem Suficiente, com ou sem série', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const horizonte = {
    ...JSON.parse(JSON.stringify(fixtures.horizonte)),
    enough: { coverageMonths: 320, targetMonths: 300, pct: 100, reached: true },
  };
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), { horizonte, realCss: true });
  const card = page.locator('#pl-b4h-chart');
  await card.locator('#pl-b4h-legend .rpt-leg').first().waitFor();
  const texto = await card.innerText();
  assert.doesNotMatch(texto, /constância|aderência|meses seguidos|suficiente/i);
  assert.equal(await page.locator('#pl-long-term, .pl-progress-item').count(), 0);
  await assertNoOverflow(page, { label: 'evolução do plano 390px' });
  await page.close();

  const vazio = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const semSerie = { ...JSON.parse(JSON.stringify(fixtures.horizonte)) };
  semSerie.big4 = { ...semSerie.big4, history: [] };
  await renderPlano(vazio, JSON.parse(JSON.stringify(fixtures.plano)), { horizonte: semSerie, realCss: true });
  await vazio.locator('#pl-b4h-summary').getByText('Sem histórico suficiente ainda.').waitFor();
  assert.equal(await vazio.locator('#pl-b4h-chart').isVisible(), true);
  assert.equal(await vazio.locator('#b4h-canvas').isVisible(), false);
  await vazio.close();
});

// O canvas do histórico é assíncrono (`ensureChartJs`) e vive fora do innerHTML.
// Sair da página sem destruir a instância deixa o Chart.js com listeners de
// resize e animação; e o desenho pendente da visita anterior, se sobreviver ao
// teardown, desenha no canvas da visita nova. Este teste segura a promessa para
// contar instâncias nas duas viradas.
test('PLANO: teardown destrói o gráfico e desenho pendente da visita anterior não vaza', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'plano.html'), 'utf8');
  await page.setContent(`<main id="root">${partial}</main>`);
  await installSharedFormatters(page);
  await installLocale(page);
  await installDomStubs(page);
  await page.evaluate(({ payload, horizonte }) => {
    const w = /** @type {any} */ (window);
    w.getViewMonth = () => w.todayMonth();
    w.__planoPayload = payload;
    w.__horizontePayload = horizonte;
    w.cachedFetch = async (url) => {
      if (url.startsWith('/api/plano')) return { data: { ok: true, ...w.__planoPayload }, ok: true };
      if (url.startsWith('/api/horizonte')) return { data: { ok: true, ...w.__horizontePayload }, ok: true };
      return { data: { ok: false }, ok: true };
    };
    // Chart.js mínimo: o que importa é quantas instâncias nascem e se a
    // instância que ocupa o canvas é destruída.
    const charts = [];
    class FakeChart {
      /** @param {HTMLCanvasElement} canvas */
      constructor(canvas) { this.canvas = canvas; this.destroyed = false; charts.push(this); }
      destroy() { this.destroyed = true; }
      /** @param {HTMLCanvasElement} canvas */
      static getChart(canvas) { return charts.find(c => c.canvas === canvas && !c.destroyed) || null; }
    }
    w.Chart = FakeChart;
    w.__charts = charts;
  }, {
    payload: JSON.parse(JSON.stringify(fixtures.plano)),
    horizonte: JSON.parse(JSON.stringify(fixtures.horizonte)),
  });
  await loadWebScripts(page, ['plano-model.js', 'charts.js', 'plano.js']);

  const result = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    /** @type {(value?: unknown) => void} */
    let openGate = () => {};
    const gate = new Promise(resolve => { openGate = resolve; });
    w.Charts.ensureChartJs = () => gate;

    const root = document.getElementById('root');
    await w.Pages.plano.init(root);
    w.Pages.plano.teardown();
    // A visita anterior saiu com o desenho pendente; a nova entra antes de ele
    // resolver, então as duas gerações chegam juntas ao canvas.
    await w.Pages.plano.init(root);
    const antes = w.__charts.length;
    openGate();
    await tick(); await tick();
    const canvasAtual = document.getElementById('b4h-canvas');
    const vivas = w.__charts.filter(c => !c.destroyed);
    const resultado = {
      antes,
      criadas: w.__charts.length,
      vivas: vivas.length,
      noCanvasAtual: vivas.filter(c => c.canvas === canvasAtual).length,
      destruidas: w.__charts.filter(c => c.destroyed).length,
    };
    w.Pages.plano.teardown();
    resultado.destruidasAoSair = w.__charts.every(c => c.destroyed);
    return resultado;
  });

  assert.equal(result.antes, 0, 'nenhum gráfico nasce antes de o Chart.js carregar');
  assert.equal(result.criadas, 1, 'só a geração atual desenha: o pending da visita anterior é descartado');
  assert.equal(result.vivas, 1);
  assert.equal(result.noCanvasAtual, 1, 'o gráfico vivo ocupa o canvas da visita atual');
  assert.equal(result.destruidas, 0, 'nada é destruído no meio do caminho');
  assert.equal(result.destruidasAoSair, true, 'teardown destrói a instância do canvas');
  await page.close();
});

// Um dos poucos testes do repo que rodam em WebKit (o motor do iPhone; T41 em
// tests/frontend-design-system.test.js é outro). Todos os demais usam
// Chromium, e foi essa lacuna que fez a investigação da rolagem no iPhone
// custar duas rodadas: uma diferença de motor não quebraria teste nenhum,
// apareceria só no aparelho. Exige `npx playwright install webkit` mais as
// libs de sistema (`sudo npx playwright install-deps`); sem elas, o teste se
// declara pulado em vez de falhar — CI sem WebKit não pode ficar vermelha.
test('PLANO: no WebKit o scorecard não rola em nenhuma das três faixas', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());

  // Cinco colunas no desktop e no tablet (Pilar | Valor | % da base |
  // Teto/alvo | Situação); três no telefone, onde os números descem para uma
  // segunda faixa. Eram seis até a coluna Progresso sair.
  for (const [largura, colunas] of [[390, 3], [1440, 5]]) {
    const page = await browser.newPage({ viewport: { width: largura, height: 950 }, hasTouch: true });
    await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), { realCss: true });
    const m = await page.evaluate(() => {
      const row = document.querySelector('.pl-score-row');
      return {
        rola: [...document.querySelectorAll('#pl-big4 *')].some(node => {
          const cs = getComputedStyle(node);
          return (cs.overflowX === 'auto' || cs.overflowX === 'scroll')
            && node.scrollWidth > node.clientWidth + 1;
        }),
        colunas: getComputedStyle(row).gridTemplateColumns.trim().split(/\s+/).length,
        pagina: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      };
    });
    assert.equal(m.rola, false, `WebKit ${largura}px: scorecard não pode rolar (spec §5)`);
    assert.equal(m.colunas, colunas, `WebKit ${largura}px: arranjo de ${colunas} colunas`);
    assert.equal(m.pagina, true, `WebKit ${largura}px: sem rolagem horizontal da página`);
    await page.close();
  }
});

test('PLANO: skeleton preserva quatro faixas em desktop e tablet', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'plano.html'), 'utf8');
    await page.setContent(`<main id="root">${partial}</main>`);
    await addAppCss(page);
    const rowTops = await page.locator('.pl-plan-skel-rows .skel').evaluateAll(nodes => (
      nodes.map(node => Math.round(node.getBoundingClientRect().top))
    ));
    assert.equal(new Set(rowTops).size, 4,
      `${viewport.width}px mantém os quatro placeholders em quatro faixas`);
    await page.close();
  }
});

test('PLANO: grupo e categoria preservam o sinal do abatimento e as linhas fecham o grupo', async t => {
  // Reembolso maior que o gasto deixa a categoria negativa no modelo
  // (`actual/insights.js`). A exibição usava fmtBRL, que imprime magnitude: o
  // grupo Saúde virava positivo e as linhas não
  // fechavam com ele. A mesma convenção do Dashboard é sinal canônico.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.fixos.spent = -120287;
  data.fixos.groups = [{
    group: 'Saúde', budgeted: 0, spent: -120287, categories: [
      { name: 'Farmácia', budgeted: 0, spent: 39713 },
      { name: 'Plano de saúde', budgeted: 0, spent: -160000 },
    ],
  }];
  await renderPlano(page, data);

  const group = page.locator('.cat-group').filter({ hasText: 'Saúde' }).first();
  assert.match(await group.locator('.cat-gtotal').innerText(), /^−R\$\s*1\.202,87$/);
  assert.deepEqual(
    (await group.locator('.cat-row .c-val').allTextContents())
      .map(text => text.trim().replace(/\u00A0/g, ' ')),
    ['R$ 397,13', '−R$ 1.600,00'],
  );
  const abatement = group.locator('.cat-row').filter({ hasText: 'Plano de saúde' });
  assert.match(await abatement.innerText(), /−R\$\s*1\.600,00/);
  assert.match(await abatement.innerText(), /entrou mais do que saiu/);

  // As linhas fecham o grupo: 397,13 − 1.600,00 = −1.202,87.
  assert.equal(
    (await group.locator('.cat-row .c-val').allTextContents())
      .map(text => Number(text.replace(/[^\d,−-]/g, '').replace('−', '-').replace(',', '.')))
      .reduce((sum, value) => sum + value, 0),
    -1202.87,
  );
});

test('PLANO: o estado da categoria é texto e os selos usam data-tooltip, nunca title', async t => {
  // O `title` nativo não abre por toque no mobile (regra de dataviz); o
  // floating tooltip global consome `data-tooltip` por delegação de documento,
  // então o re-render da seção não precisa de wiring novo.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)));

  const states = await page.locator('.cat-row .c-name .sr-only').allTextContents();
  assert.equal(await page.locator('.cat-row .c-dot, .meter-mark').count(), 0);
  for (const label of ['Sem orçamento', 'Acima do orçamento', 'Próximo do limite', 'Dentro do orçamento']) {
    assert.ok(states.includes(', ' + label), `leitor de tela sem o estado "${label}" no fixture`);
  }

  const pills = await page.locator('.cat-gpill').evaluateAll(els =>
    els.map(e => e.getAttribute('data-tooltip')));
  assert.ok(pills.some(p => /Categorias acima do orçado/.test(p || '')),
    'pill de estouro sem data-tooltip');
  assert.ok(pills.some(p => /sem orçamento neste grupo/.test(p || '')),
    'pill de sem-orçamento sem data-tooltip');

  assert.equal(await page.locator('#pl-cats [title]').count(), 0,
    'title= nativo no bloco de categorias (inacessível por toque no mobile)');
});

test('PLANO: o valor da categoria é neutro; o estado vive no subtexto, em token de texto', async t => {
  // Fase 6 da revisão de design: o valor vestia a cor do estado ao lado do
  // ponto, da barra e do subtexto — quatro codificações para um estado, e âmbar
  // em quase toda categoria. Agora o valor é --text e o subtexto carrega o
  // estado. I11 continua valendo no subtexto: texto é slot de texto (--*-txt),
  // nunca a cor-base escura. realCss: sem a folha o var() não resolve.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), { realCss: true });

  const tokens = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const rgb = name => {
      const v = root.getPropertyValue(name).trim();
      return 'rgb(' + [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16)).join(', ') + ')';
    };
    return { text: rgb('--text'), bad: rgb('--red-txt'), review: rgb('--accent-h') };
  });

  const view = await page.evaluate(() => ({
    values: [...new Set([...document.querySelectorAll('.cat-row .c-val, .cat-gtotal')]
      .map(el => getComputedStyle(el).color))],
    bad: getComputedStyle(document.querySelector('.c-sub-excess')).color,
    review: getComputedStyle(document.querySelector('.c-sub-review')).color,
  }));

  assert.deepEqual(view.values, [tokens.text], 'valor de categoria e total de grupo em --text');
  assert.equal(view.bad, tokens.bad, 'acima do orçamento: subtexto em --red-txt');
  assert.equal(view.review, tokens.review, 'sem orçamento pede revisão: subtexto em accent');
});

test('PLANO: chip de grupo no Tracking — excedido é grave, sem orçamento pede revisão', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)));

  const pills = await page.locator('.cat-gpill').evaluateAll(els =>
    els.map(e => ({ cls: e.className, tip: e.getAttribute('data-tooltip') || '', aria: e.getAttribute('aria-label') || '' })));
  const over = pills.filter(p => /acima do orçado neste grupo/.test(p.tip));
  const noBgt = pills.filter(p => /sem orçamento neste grupo/.test(p.tip));
  assert.ok(over.length && noBgt.length, 'fixture sem os dois chips — o teste não prova nada');
  assert.ok(over.every(p => /pill--bad/.test(p.cls)), 'excedido fora do tom grave');
  assert.ok(noBgt.every(p => /pill--action/.test(p.cls)), 'sem orçamento fora do tom de revisão');
  assert.ok(pills.every(p => /^\d+ categorias? /.test(p.aria)),
    'o símbolo do chip precisa de nome acessível — ⚠ 1 não diz nada sozinho');
});

// Anel de foco dentro do recorte real: a caixa do anel (contorno + afastamento)
// precisa caber no retângulo de todo ancestral que corta com overflow. Um
// controle rente a um contêiner com overflow:hidden perde o anel na borda.
test('PLANO: o anel de foco por teclado não é recortado pelo contêiner', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), { realCss: true });
    const clipped = await page.evaluate(() => {
      const found = [];
      const targets = [...document.querySelectorAll(
        '#pl-content .pl-composition-segment, #pl-content .collapse-banner-hdr')];
      for (const el of targets) {
        if (!el.getClientRects().length) continue;
        /** @type {HTMLElement} */ (el).focus(/** @type {any} */ ({ focusVisible: true }));
        const style = getComputedStyle(el);
        if (style.outlineStyle === 'none') { found.push(`${el.className}: sem anel`); continue; }
        const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        const box = el.getBoundingClientRect();
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const ps = getComputedStyle(p);
          if (ps.overflowX === 'visible' && ps.overflowY === 'visible') continue;
          const clip = p.getBoundingClientRect();
          if (box.left - reach < clip.left - 0.5 || box.right + reach > clip.right + 0.5
            || box.top - reach < clip.top - 0.5 || box.bottom + reach > clip.bottom + 0.5) {
            found.push(`${el.className}: anel passa de ${p.className || p.tagName}`);
          }
        }
      }
      return found;
    });
    assert.deepEqual(clipped, [], `${viewport.width}px: anel recortado`);
    await page.close();
  }
});

test('PLANO: Envelope mostra excedido, alocação excessiva e drawdown, não o vazio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.budgetSemantics = { mode: 'envelope', available: true, toBudget: -5000 };
  data.attention = [
    { type: 'overspent', name: 'iFood', group: 'Alimentação fora', amount: 15000 },
    { type: 'overallocated', amount: 5000 },
    { type: 'drawdown', name: 'Farmácia', group: 'Saúde', amount: 25000 },
  ];
  await renderPlano(page, data);

  const alerts = page.locator('#pl-alerts');
  const text = await alerts.innerText();
  assert.doesNotMatch(text, /Nenhum alerta este mês/);
  assert.match(text, /Alocação acima do disponível/);
  assert.match(text, /Saldo trazido utilizado/);
  assert.match(await alerts.locator('#drawdown-body').textContent(), /Farmácia/);
  const values = (await alerts.locator('.prv').allTextContents()).map(value => value.replace(/\u00A0/g, ' '));
  assert.ok(values.some(value => /R\$\s*50,00/.test(value)), `sem o valor da alocação: ${values.join(' | ')}`);
  assert.ok(values.some(value => /R\$\s*250,00/.test(value)), `sem o valor do drawdown: ${values.join(' | ')}`);
});

test('PLANO: Envelope com apenas sobrealocação não mostra banner de excedido vazio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.budgetSemantics = { mode: 'envelope', available: true, toBudget: -5000 };
  data.attention = [{ type: 'overallocated', amount: 5000 }];
  await renderPlano(page, data);

  const alerts = page.locator('#pl-alerts');
  assert.match(await alerts.innerText(), /Alocação acima do disponível/);
  assert.equal(await alerts.locator('#overallocated-banner').count(), 1);
  assert.equal(await alerts.locator('#exceeded-banner').count(), 0);
  assert.doesNotMatch(await alerts.innerText(), /R\$\s*0,00/);
});

test('PLANO: Envelope com categoria estourada mantém o banner de excedido', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.budgetSemantics = { mode: 'envelope', available: true, toBudget: -5000 };
  data.attention = [{ type: 'overspent', name: 'iFood', group: 'Alimentação fora', amount: 15000 }];
  data.overBudget = { total: 15000, categories: [{ name: 'iFood', group: 'Alimentação fora', budgeted: 10000, excess: 15000 }] };
  await renderPlano(page, data);

  const alerts = page.locator('#pl-alerts');
  assert.equal(await alerts.locator('#exceeded-banner').count(), 1);
  assert.match(await alerts.locator('#exceeded-body').textContent(), /iFood/);
  assert.ok((await alerts.locator('#exceeded-banner .prv').allTextContents()).some(value => /^R\$\s*150,00\s+acima$/.test(value.trim())));
});

test('PLANO: drawdown mostra o consumo do saldo trazido na linha e no total', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.budgetSemantics = { mode: 'envelope', available: true, toBudget: 0 };
  data.attention = [{ type: 'drawdown', name: 'Aluguel', group: 'Casa', amount: 30000 }];
  await renderPlano(page, data);

  const alerts = page.locator('#pl-alerts');
  assert.match(await alerts.locator('#drawdown-body').textContent(), /Aluguel/);
  assert.ok((await alerts.locator('#drawdown-body .prv').allTextContents()).some(value => /R\$\s*300,00/.test(value)));
  assert.match(await alerts.locator('#drawdown-banner .collapse-banner-total').textContent(), /R\$\s*300,00/);
});

test('PLANO: falha da Evolução mostra o erro e o botão refaz o pedido', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), {
    horizonte: JSON.parse(JSON.stringify(fixtures.horizonte)),
    horizonteFailures: 1,
    realChart: true,
  });

  const status = page.locator('#pl-b4h-status');
  await status.waitFor({ state: 'visible', timeout: 10000 });
  assert.match(await status.innerText(), /Não foi possível carregar a evolução/);
  const retry = status.locator('[data-b4h-retry]');
  assert.equal(await retry.count(), 1);
  assert.match(await retry.innerText(), /Tentar de novo/);

  await retry.click();
  await status.waitFor({ state: 'hidden', timeout: 15000 });
  await page.locator('#pl-b4h-legend .rpt-leg').first().waitFor();
  const calls = await page.evaluate(() => /** @type {any} */ (window).__horizonteCalls);
  assert.ok(calls >= 2, `o botão não refez o pedido (${calls} chamada[s])`);
});

test('PLANO: bloco big4 incompleto mostra erro acionável em vez do estado vazio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), {
    horizonte: JSON.parse(JSON.stringify(fixtures.horizonte)),
    horizonteIncomplete: 1,
    realChart: true,
  });

  const status = page.locator('#pl-b4h-status');
  await status.waitFor({ state: 'visible', timeout: 10000 });
  assert.match(await status.innerText(), /Não foi possível carregar a evolução/);
  assert.equal(await page.locator('#pl-b4h-summary').getByText('Sem histórico suficiente ainda.').count(), 0,
    'falha do big4 não é "sem histórico"');

  // A resposta com bloco incompleto não pode ser reutilizada do cache.
  const usable = await page.evaluate(() => {
    const validate = /** @type {any} */ (window).__horizonteOpts.usable;
    if (typeof validate !== 'function') return { isFunction: false };
    return {
      isFunction: true,
      incomplete: validate({ ok: true, incomplete: true, incompleteBlocks: ['big4'], big4: null }),
      otherBlock: validate({ ok: true, incomplete: true, incompleteBlocks: ['reserve'], reserve: null }),
      complete: validate({ ok: true, big4: { history: [] } }),
    };
  });
  assert.equal(usable.isFunction, true, 'o cache precisa validar a resposta');
  assert.equal(usable.incomplete, false, 'bloco big4 incompleto não serve de cache');
  assert.equal(usable.otherBlock, true, 'falha de outro bloco não invalida a Evolução');
  assert.equal(usable.complete, true);

  await status.locator('[data-b4h-retry]').click();
  await status.waitFor({ state: 'hidden', timeout: 15000 });
  await page.locator('#pl-b4h-legend .rpt-leg').first().waitFor();
});

test('PLANO: revalidação com big4 incompleto não troca a série pelo estado vazio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, JSON.parse(JSON.stringify(fixtures.plano)), {
    horizonte: JSON.parse(JSON.stringify(fixtures.horizonte)),
    realChart: true,
  });
  await page.locator('#pl-b4h-legend .rpt-leg').first().waitFor();

  await page.evaluate(() => /** @type {any} */ (window).__pushHorizonteUpdate(
    { ok: true, incomplete: true, incompleteBlocks: ['big4'], big4: null }));

  assert.equal(await page.locator('#pl-b4h-summary').getByText('Sem histórico suficiente ainda.').count(), 0);
  assert.equal(await page.locator('#pl-b4h-legend .rpt-leg').first().isVisible(), true);
  assert.equal(await page.locator('#pl-b4h-status').isHidden(), true);
});

test('PLANO: reembolso que zera o total de Outros mantém grupos, categorias e transações', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.other = {
    budgeted: 50000,
    spent: 0,
    groups: [
      { group: 'Saúde', budgeted: 50000, spent: 50000, categories: [
        { name: 'Farmácia', budgeted: 50000, spent: 50000,
          transactions: [{ date: '2026-05-02', payee: 'Farmácia', amount: -50000 }] },
      ] },
      { group: 'Reembolsos', budgeted: 0, spent: -50000, categories: [
        { name: 'Estorno do plano', budgeted: 0, spent: -50000,
          transactions: [{ date: '2026-05-03', payee: 'Estorno', amount: 50000 }] },
      ] },
    ],
  };
  await renderPlano(page, data);

  const cats = page.locator('#pl-cats');
  await cats.getByText('Saúde', { exact: true }).waitFor();
  await cats.getByText('Reembolsos', { exact: true }).waitFor();

  // A despesa compensada continua detalhável: abre e mostra a transação.
  const row = cats.locator('.cat-row--toggle').filter({ hasText: 'Farmácia' }).first();
  await row.focus();
  await row.press('Enter');
  await page.locator('.cat-txn').first().waitFor();
  assert.match(await page.locator('.cat-txn').first().innerText(), /Farmácia/);
});

test('PLANO: transações só entram no DOM ao expandir e sobrevivem à revalidação', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.fixos.groups[0].categories[0].transactions = [
    { date: '2026-05-02', payee: 'Aluguel <b>maio</b>', amount: -1234 },
    { date: '2026-05-03', payee: 'Salário', amount: 500000 },
    { date: '2026-05-04', payee: 'Aporte', amount: -30000, transfer: true },
  ];
  await renderPlano(page, data);

  assert.equal(await page.locator('.cat-txn').count(), 0, 'transações montadas antes de expandir');
  const row = page.locator('.cat-row--toggle').filter({ hasText: 'Aluguel' }).first();
  const key = await row.getAttribute('data-cat-key');
  assert.ok(key, 'linha de categoria sem chave estável');
  await row.focus();
  await row.press('Enter');
  await page.locator('.cat-txn').first().waitFor();
  assert.equal(await page.locator('.cat-txn').count(), 3);
  assert.match(await page.locator('.cat-txn').first().innerText(), /Aluguel <b>maio<\/b>/, 'o pagador perdeu o escape');
  // A cor e o sinal saem da regra única do fluxo: entrada com "+" e
  // `val-pos`, saída com "−" e `val-out`, transferência neutra.
  const values = await page.locator('.cat-txn .ct-val').evaluateAll(nodes => nodes.map(node => ({
    text: (node.textContent || '').replace(/\u00a0/g, ' ').trim(),
    cls: node.className,
  })));
  assert.deepEqual(values.map(value => value.text), ['−R$ 12,34', '+R$ 5.000,00', '−R$ 300,00']);
  assert.match(values[0].cls, /val-out/);
  assert.match(values[1].cls, /val-pos/);
  assert.doesNotMatch(values[2].cls, /val-(pos|out)/, 'transferência não tem cor de fluxo');

  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__pushPlanoUpdate({ ...w.__planoPayload });
  });
  await page.waitForFunction(expected => {
    const active = document.activeElement;
    const current = [...document.querySelectorAll('.cat-row--toggle')]
      .find(node => /** @type {HTMLElement} */ (node).dataset.catKey === expected);
    return !!current
      && current.classList.contains('open')
      && active === current
      && !!current.nextElementSibling
      && current.nextElementSibling.classList.contains('cat-txns');
  }, key, { timeout: 10000 });
  assert.equal(await page.locator('.cat-txn').count(), 3, 'linhas não recriadas após revalidar');
});

test('PLANO: marcos da barra de composição só aparecem quando se afastam da ponta', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const income = 100000;
  const cenarios = [
    { nome: 'resgate irrisório', parcels: { fixed: 50000, investment: -50 }, rotulos: [] },
    { nome: 'resgate grande', parcels: { fixed: 50000, investment: -18000 }, rotulos: ['0'] },
    { nome: 'déficit', parcels: { fixed: 112000, investment: 0 }, rotulos: ['Receita-base'] },
    { nome: 'sem resgate nem déficit', parcels: { fixed: 60000, investment: 0 }, rotulos: [] },
  ];
  for (const { nome, parcels, rotulos } of cenarios) {
    await t.test(nome, async () => {
      for (const width of [390, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await renderPlano(page, planoWith({ guiltFree: 0, other: 0, savings: 0, income, ...parcels }),
          { realCss: true });
        const marks = page.locator('.pl-composition-mark');
        assert.deepEqual(await marks.allInnerTexts(), rotulos);
        assert.equal(await page.locator('.pl-composition-tick').count(), rotulos.length);
        const axis = page.locator('.pl-composition-axis');
        assert.equal(await axis.evaluate(node => /** @type {HTMLElement} */ (node).hidden), rotulos.length === 0);
        const bar = await page.locator('.pl-composition-bar').boundingBox();
        for (const box of await marks.evaluateAll(nodes => nodes.map(node => {
          const { left, right, height } = node.getBoundingClientRect();
          return { left, right, height, line: Number.parseFloat(getComputedStyle(node).lineHeight) };
        }))) {
          assert.ok(box.left >= bar.x - 0.5 && box.right <= bar.x + bar.width + 0.5,
            `${nome} ${width}px: rótulo fora da barra`);
          assert.ok(box.height <= box.line * 1.5, `${nome} ${width}px: rótulo quebrou linha`);
        }
        await assertNoOverflow(page);
        await page.close();
      }
    });
  }
});

function futurePlanoEnvelope(available) {
  const data = JSON.parse(JSON.stringify(fixtures.futureMonths['2026-07'].plano));
  data.budgetSemantics = available
    ? { mode: 'envelope', available: true, toBudget: 0, reason: null }
    : { mode: 'envelope', available: false, reason: 'snapshot_required', toBudget: null };
  for (const zone of [data.fixos, data.guiltFree, data.other]) {
    for (const group of zone.groups || []) {
      for (const category of group.categories) category.allocated = available ? category.budgeted : 0;
    }
  }
  return data;
}

function nextMonthKey() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
}

test('PLANO: mês futuro em Envelope sem snapshot mostra indisponibilidade com nova tentativa', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const month = nextMonthKey();
    await renderPlano(page, futurePlanoEnvelope(false), { month, realCss: true });
    const cats = page.locator('#pl-cats');
    const text = await cats.innerText();
    assert.doesNotMatch(text, /Sem orçado neste mês/, `${width}px: indisponível não é "sem orçado"`);
    assert.match(text, /Orçamento do mês indisponível/);
    assert.doesNotMatch(await page.locator('#pl-head').innerText(), /alocado/i,
      `${width}px: o cabeçalho não anuncia R$ 0 alocado`);

    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__planoCalls = 0;
      const original = w.cachedFetch;
      w.cachedFetch = (url, opts) => {
        if (url.startsWith('/api/plano')) w.__planoCalls++;
        return original(url, opts);
      };
      w.__planoPayload = Object.assign({}, w.__planoPayload,
        { budgetSemantics: { mode: 'envelope', available: true, toBudget: 0, reason: null } });
    });
    await cats.getByRole('button', { name: 'Tentar de novo' }).click();
    await page.waitForFunction(() => /** @type {any} */ (window).__planoCalls === 1);
    await assertNoOverflow(page);
    await page.close();
  }
});

test('PLANO: mês futuro em Envelope com snapshot mostra o orçado por categoria', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, futurePlanoEnvelope(true), { month: nextMonthKey() });
  const text = await page.locator('#pl-cats').innerText();
  assert.doesNotMatch(text, /indisponível/);
  assert.equal(await page.locator('#pl-cats .cat-row--plan').count() > 0, true);
});

test('PLANO: revalidação devolve o foco ao "Expandir tudo" da mesma coluna', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  await renderPlano(page, data);
  const columns = await page.locator('#pl-cats .pl-cat-col').count();
  assert.ok(columns >= 2, 'fixture precisa de duas colunas para provar a chave');
  const target = page.locator('#pl-cats .pl-cat-col').nth(1);
  const key = await target.evaluate(node => node.className.match(/pl-cat-col--(\w+)/)[1]);
  await target.locator('.sec-expand-all').focus();
  await page.evaluate(fresh => /** @type {any} */ (window).__pushPlanoUpdate(fresh), data);
  const focused = await page.evaluate(() => {
    const active = document.activeElement;
    return {
      isExpandAll: !!active && active.classList.contains('sec-expand-all'),
      column: active?.closest('.pl-cat-col')?.className.match(/pl-cat-col--(\w+)/)?.[1] ?? null,
    };
  });
  assert.deepEqual(focused, { isExpandAll: true, column: key });
});

test('PLANO: crédito sem categoria não vira nota de resgate nem de sobra da receita', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const notes = () => page.locator('.pl-composition-note').allTextContents();

  await renderPlano(page, planoWith({ other: -50000, investment: 0, savings: 0 }));
  assert.ok(!(await notes()).join(' ').includes('resgatados'), (await notes()).join(' | '));

  await renderPlano(page, planoWith({ other: -50000, investment: 0, savings: -70000 }));
  const text = (await notes()).join(' ').replace(/\s+/g, ' ');
  assert.match(text, /R\$ ?700(,00)? resgatados/);
  assert.ok(!text.includes('sobraram da receita'), text);
});

test('PLANO: reembolso em gasto mostra o resgate sem a frase da sobra da receita', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();

  for (const parcels of [
    { fixed: -20000 }, { guiltFree: -20000 }, { guiltFree: -20000, extraordinary: 300000 },
  ]) {
    await renderPlano(page, planoWith({ other: 0, investment: 0, savings: -70000, ...parcels }));
    const text = (await page.locator('.pl-composition-note').allTextContents())
      .join(' ').replace(/\s+/g, ' ');
    assert.match(text, /R\$ ?700(,00)? resgatados/, JSON.stringify(parcels));
    assert.ok(!text.includes('sobraram da receita'), `${JSON.stringify(parcels)}: ${text}`);
  }
});

async function sinaisPage(t, data, opts = {}) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, data, opts);
  return page;
}

const sinaisData = () => JSON.parse(JSON.stringify(fixtures.plano));

test('PLANO: os selos de grupo têm legenda visível, só com os símbolos presentes', async t => {
  const page = await sinaisPage(t, sinaisData());
  const legend = await page.locator('.pl-cats-legend').innerText();
  assert.match(legend, /acima do orçado/);
  assert.match(legend, /sem orçamento/);
  assert.equal(await page.locator('.pl-cats-legend svg').count(), 2);

  const clean = sinaisData();
  for (const zone of ['fixos', 'guiltFree', 'other']) {
    for (const group of clean[zone]?.groups ?? []) {
      for (const category of group.categories) Object.assign(category, { spent: 0, budgeted: 100 });
    }
  }
  const quiet = await sinaisPage(t, clean);
  assert.equal(await quiet.locator('.pl-cats-legend').count(), 0);
});

test('PLANO: nem Fixos nem Gasto livre mostram o orçado no cabeçalho da coluna', async t => {
  const page = await sinaisPage(t, sinaisData());
  assert.equal(await page.locator('.pl-cat-col--fixed, .pl-cat-col--guiltFree').count(), 2);
  assert.doesNotMatch((await page.locator('.pl-cat-col-hd').allInnerTexts()).join(' '), /orçado/);
});

test('PLANO: toda parcela desenhada na barra está na legenda', async t => {
  const page = await sinaisPage(t, sinaisData());
  const segments = await page.locator('.pl-composition-segment').count();
  assert.ok(segments > 3, 'fixture sem parcelas suficientes');
  assert.equal(await page.locator('.pl-composition-item').count(), segments);
  assert.equal(await page.locator('.pl-composition-item--over').count(), 0);
});

test('PLANO: o contorno vermelho do déficit é explicado na legenda', async t => {
  const page = await sinaisPage(t, planoWith({ income: 100000, fixed: 90000, guiltFree: 40000,
    other: 0, investment: 0, savings: 0 }));
  const item = page.locator('.pl-composition-item--over');
  assert.match(await item.innerText(), /Além da receita-base\s*R\$\s*[\d.]+,\d\d/);
  assert.match(await item.getAttribute('data-tooltip'), /contorno vermelho/);
});

test('PLANO: Outros sem valor nem lançamento não oferece Expandir tudo', async t => {
  const data = sinaisData();
  data.other = { spent: 0, budgeted: 100, groups: [{ group: 'Diversos', spent: 0,
    categories: [{ name: 'Presentes', spent: 0, budgeted: 100, transactions: [] }] }] };
  const page = await sinaisPage(t, data);
  assert.equal(await page.locator('.pl-cat-col--other .cat-group').count(), 1);
  assert.equal(await page.locator('.pl-cat-col--other .sec-expand-all').count(), 0);
  assert.equal(await page.locator('.pl-cat-col--fixed .sec-expand-all').count(), 1);
});

test('PLANO: categoria de Fixos negativa explica o valor, no Tracking e no Envelope', async t => {
  for (const mode of ['tracking', 'envelope']) {
    const data = sinaisData();
    if (mode === 'envelope') data.budgetSemantics = { mode, available: true };
    data.fixos.groups[0].categories.push({ name: 'Reembolsada', spent: -160000, budgeted: 0,
      allocated: 0, carriedIn: 0, capacity: 0, available: 160000, transactions: [] });
    const page = await sinaisPage(t, data);
    const value = page.locator('.cat-row', { hasText: 'Reembolsada' }).locator('.c-val');
    assert.match(await value.getAttribute('data-tooltip'), /reembolso/i, mode);
    assert.equal(await page.locator('.cat-row .c-val[data-tooltip]').count(), 1, mode);
  }
});

test('PLANO: o cabeçalho diz em linguagem comum o que foi gasto e o que foi orçado', async t => {
  const ctx = async (data, opts) => {
    const page = await sinaisPage(t, data, opts);
    return (await page.locator('#pl-head .phead-ctx').innerText()).replace(/\u00A0/g, ' ');
  };
  const semFolha = sinaisData();
  delete semFolha.fixos.payroll;
  assert.match(await ctx(semFolha), /^gasto até hoje R\$ [\d.,]+ · orçamento do mês inteiro R\$ [\d.,]+$/);
  const comFolha = sinaisData();
  comFolha.fixos.payroll = { total: 100000, consignado: 100000 };
  assert.match(await ctx(comFolha),
    /^gasto até hoje, sem os descontos do holerite, R\$ [\d.,]+ · orçamento do mês inteiro R\$ [\d.,]+$/);
  assert.match(await ctx(comFolha, { month: '2026-07' }),
    /^gasto no mês, sem os descontos do holerite, R\$ [\d.,]+ · orçamento R\$ [\d.,]+$/);
});

test('PLANO: sem receita-base não há barra, e a legenda não cita contorno', async t => {
  const page = await sinaisPage(t, planoWith({ income: 0, fixed: 90000 }));
  assert.equal(await page.locator('.pl-composition-track').count(), 0);
  assert.equal(await page.locator('.pl-composition-item--over').count(), 0);
});

for (const width of [390, 1440]) {
  test(`PLANO em ${width}px: transação de outro ano não invade o favorecido`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.clock.setFixedTime(new Date('2026-12-29T12:00:00'));
    const data = JSON.parse(JSON.stringify(fixtures.plano));
    data.fixos.groups[0].categories[0].transactions = [
      { date: '2027-12-10', payee: 'Aluguel', amount: -1234 },
      { date: '2025-09-30', payee: 'Aluguel', amount: -1234 },
    ];
    await renderPlano(page, data, { realCss: true });
    await page.locator('.cat-row--toggle').filter({ hasText: 'Aluguel' }).first()
      .evaluate(row => {
        for (let el = row.parentElement; el; el = el.parentElement) {
          const toggle = el.querySelector(':scope > [aria-expanded="false"]');
          if (toggle && toggle !== row) /** @type {HTMLElement} */ (toggle).click();
        }
        /** @type {HTMLElement} */ (row).click();
      });
    await page.locator('.cat-txn').first().waitFor();
    const cells = await page.locator('.cat-txn .ct-date').evaluateAll(nodes => nodes.map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const text = range.getBoundingClientRect();
      return { texto: cell.textContent, tip: cell.getAttribute('data-tooltip'),
        livre: text.right <= cell.nextElementSibling.getBoundingClientRect().left + 0.5
          && text.right <= cell.getBoundingClientRect().right + 0.5 };
    }));
    assert.deepEqual(cells, [
      { texto: '10/12', tip: '10/12/2027', livre: true },
      { texto: '30/09', tip: '30/09/2025', livre: true },
    ]);
  });
}
