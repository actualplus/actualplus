'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { getTheme, createRenderers } = require('../email/theme.js');
const { buildMorningBriefingHtml } = require('../email/morning.js');
const { buildPeriodEmailDocument } = require('../email/period.js');
const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildBig4ReportDocument } = require('../email/big4.js');
const fixtures = require('../tools/screenshots/fixtures.js');

const { PUBLIC_URL, responsiveReportDocuments } = require('./_email-report-documents.js');

function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(candidate => fs.existsSync(candidate));
  return system ? { headless: true, executablePath: system } : { headless: true };
}

function buildResponsiveFixture() {
  const theme = getTheme();
  const r = createRenderers(theme);
  return r.renderEmailWrapper({
    title: 'Resumo semanal',
    preheader: 'Tendência da semana, desvios e próximos ajustes.',
    blocks: [
      r.renderCompactHeader({ reportName: 'Resumo semanal', period: '20–26/07' }),
      r.renderKpiRow([
        { label: 'Receitas', value: 'R$ 8.500', color: theme.valPos },
        { label: 'Despesas', value: 'R$ 5.240', color: theme.valNeg },
        { label: 'Poupança', value: '28%', color: theme.seg.res },
        { label: 'Saldo', value: 'R$ 3.260', color: theme.accent.blue },
      ]),
      r.sectionCard({
        title: 'Maiores categorias',
        content: r.renderDataTable({
          columns: [
            { label: 'Categoria' },
            { label: 'Status' },
            { label: 'Valor', align: 'right', width: 100 },
          ],
          rows: [
            ['Moradia', 'Dentro da meta', 'R$ 2.400'],
            ['Alimentação', 'Atenção', 'R$ 1.180'],
          ],
          mobileColumns: [0, 2],
        }),
      }),
    ],
  });
}

test('shared email shell fits 390px and four KPIs reflow into multiple rows', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(buildResponsiveFixture());
  const metrics = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    shell: document.querySelector('.email-shell').getBoundingClientRect().width,
    kpiRows: [...document.querySelectorAll('.email-kpi-cell')]
      .map(node => node.getBoundingClientRect().top),
  }));

  assert.ok(metrics.scroll <= metrics.viewport);
  assert.ok(metrics.shell <= metrics.viewport);
  assert.ok(new Set(metrics.kpiRows).size >= 2);
});

test('morning overdue table fits 390px without horizontal overflow', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const html = buildMorningBriefingHtml({
    date: '2026-07-27',
    schedules: [{ name: 'Condomínio', amount: -185000, paid: false }],
    overdueSchedules: [
      { name: 'Internet', amount: -18900, dueDate: '2026-07-24', daysLate: 3 },
    ],
    onBudgetBalances: [{ name: 'Conta corrente', balance: 384250 }], accountBalances: [...[{ name: 'Conta corrente', balance: 384250 }].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
    creditCardBalances: [],
    overdraftInUse: [],
    dailyBudget: null,
    predictiveAlerts: [],
  }, getTheme());
  assert.ok(html.includes('Atrasados'));
  await page.setContent(html);

  const metrics = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));

  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
});

test('weekly compact Big 4 fits 390px without horizontal overflow', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const emailDocument = buildPeriodEmailDocument({
    data: {
      startDate: '2026-07-20',
      endDate: '2026-07-26',
      total: 286940,
      prevTotal: 181500,
      delta: 105440,
      pct: 58,
      byGroup: [{ name: 'Alimentação', total: 286940 }],
      byCategory: [{ grupo: 'Alimentação', categoria: 'Supermercado', total: 286940 }],
      buckets: { Alimentação: 'fixed' },
      topTransactions: [],
      prev: { byName: { Supermercado: 181500 } },
      overdraftInUse: [],
      onBudgetBalances: [], accountBalances: [...[].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
      creditCardBalances: [],
      big4Snapshot: {
        currentMonth: '2026-07',
        guiltFree: { pct: 34, target: 30, amount: 292400, ok: false },
        fixed: { pct: 48, target: 50, amount: 412800, ok: true },
        investment: { pct: 10, target: 10, amount: 86000, ok: true },
        // Piso sem aporte agendado: o rótulo neutro é o mais largo do card e
        // levou a folha a 460 px quando os pilares ficavam dois a dois.
        savings: { pct: 0, target: 0, amount: 0, ok: true, targetKind: 'amount', targetAmount: 0 },
        projectedIncome: 860000,
        incomeMtd: 815000,
      },
    },
    theme: getTheme(),
    variant: 'weekly',
  });
  assert.ok(emailDocument.html.includes('Plano Consciente'));
  await page.setContent(emailDocument.html);

  const metrics = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));

  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
});

test('monthly spending pillar rows fit 390px without overflow', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const emailDocument = buildMonthlySpendingDocument({
    month: '2026-07',
    income: {
      budgeted: 1000000,
      received: 1000000,
      effective: 1000000,
      categories: [],
    },
    fixos: { budgeted: 550000, spent: 540000, groups: [] },
    guiltFree: { budgeted: 200000, spent: 230000, groups: [] },
    other: { budgeted: 0, spent: 0, groups: [] },
    expenses: { fixed: 540000, guiltFree: 230000, categorizedOther: 0, hidden: 0, uncategorized: 0, other: 0, total: 770000 },
    accounts: { onBudget: [], offBudget: [] },
    fixedRatioMax: 0.55,
    guiltFreeRatioMax: 0.20,
    investmentRatioMin: 0.10,
    savingsRatioMin: 0.05,
    investimento: { spent: 100000 },
    reserva: { spent: 50000 },
  });
  await page.setContent(emailDocument.html);

  const metrics = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    rightmost: Math.max(...[...document.querySelectorAll('td')].map(node => node.getBoundingClientRect().right)),
  }));

  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
  assert.ok(metrics.rightmost <= metrics.viewport, `a cell ends at ${metrics.rightmost}px beyond ${metrics.viewport}px`);
});

test('executive pillar line fits 390px without overflow', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const emailDocument = buildExecutiveEmailDocument({
    month: 7,
    year: 2026,
    despesas: {
      operationalTotal: 615000,
      cashDrain: 615000,
      byGroup: [],
      byCategory: [],
      buckets: {},
    },
    receita: { total: 920000, sources: [{ name: 'Salário', total: 920000 }] },
    investimentos: { balance: 2480000, grossIn: 110000, grossOut: 0, net: 110000 },
    economias: { balance: 486000, grossIn: 65000, grossOut: 0, net: 65000 },
    categorizacao: { total: 82, categorized: 80, rate: 98 },
    big4: {
      fixed: { ok: true, pct: 47, amount: -431000, target: 55, detail: 'OK' },
      investment: { ok: true, pct: 12, amount: -110000, target: 10, detail: 'OK' },
      savings: { ok: false, pct: 7, amount: -65000, target: 10, detail: 'Abaixo' },
      guiltFree: {
        ok: false, pct: 30, amount: -276000, target: 25,
        detail: 'Acima', limit: 230000, overflow: 46000,
      },
      overrunCount: 2,
      prevMonth: '2026-06',
    },
    reserveHealth: null,
    fixedRatio: null,
    goalProgress: null,
    savingsGoalProgress: null,
    recurring: { monthlyTotal: 0, active: [], stopped: [] },
    achievements: [],
    netWorth: null,
    onBudgetBalances: [], accountBalances: [...[].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
    offBudgetBalances: [],
    creditCardBalances: [],
    loanBalances: [],
    overdraftInUse: [],
    topTransactions: [],
    prevMonth: { total: 578000, byCategory: [], byName: {} },
    retroactive: false,
  }, getTheme());
  await page.setContent(emailDocument.html);

  const metrics = await page.evaluate(() => {
    const big4Title = [...document.querySelectorAll('h2')]
      .find(node => node.textContent.includes('Plano Consciente'));
    // O cabeçalho de seção é uma tabela própria (traço + título + escopo); o
    // bloco da seção é o <td> que a contém. `closest('table')` sozinho pegava a
    // folha inteira e enxergava .email-stack de OUTRAS seções.
    const card = big4Title.closest('table').parentElement;
    const line = card.querySelector('p');
    return {
      viewport: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      text: line.textContent,
      right: line.getBoundingClientRect().right,
    };
  });

  // Os pilares viraram uma linha (o dono é o e-mail Plano Consciente).
  assert.match(metrics.text, /2\/4 pilares em dia — fora: Gasto livre, Reserva\./);
  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
  assert.ok(metrics.right <= metrics.viewport);
});

test('Big 4 comparison stacks and history reduces to month plus status at 390px', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const month = (number, overrides = {}) => ({
    month: number,
    year: 2026,
    partial: number === 7,
    income: 920000,
    receivedIncome: 920000,
    fixed: { ok: true, pct: 47, amount: -431000, target: 55 },
    investment: { ok: true, pct: 12, amount: -110000, target: 10 },
    savings: { ok: true, pct: 11, amount: -101000, target: 10 },
    guiltFree: { ok: true, pct: 22, amount: -202000, target: 25 },
    overrunCount: 0,
    prevMonth: `2026-${String(number - 1).padStart(2, '0')}`,
    ...overrides,
  });
  const emailDocument = buildBig4ReportDocument({
    history: [
      month(3, { partial: false }),
      month(4, { partial: false }),
      month(5, { partial: false }),
      month(6, { partial: false }),
      month(7, {
        fixed: { ok: false, pct: 59, amount: -543000, target: 55 },
        savings: { ok: false, pct: 7, amount: -65000, target: 10 },
        guiltFree: { ok: false, pct: 30, amount: -276000, target: 25 },
      }),
    ],
    hasGuiltFree: true,
    adherenceScore: 78,
    okCount: 15,
    maxOk: 20,
    avgIncome: 895000,
    avgFixed: { pct: 49, target: 55, okRate: 80 },
    avgInvestment: { pct: 12, target: 10, okRate: 100 },
    avgSavings: { pct: 10, target: 10, okRate: 60 },
    avgGuiltFree: { pct: 24, target: 25, okRate: 80 },
    reserveHealth: null,
  }, null, getTheme());
  await page.setContent(emailDocument.html);

  const metrics = await page.evaluate(() => {
    const historyTitle = [...document.querySelectorAll('h2')]
      .find(node => node.textContent.includes('Últimos 4 períodos'));
    // Ver nota acima: o bloco da seção é o <td> que contém a tabela do cabeçalho.
    const historyCard = historyTitle.closest('table').parentElement;
    const visibleTables = [...historyCard.querySelectorAll('table')]
      .filter(table => getComputedStyle(table).display !== 'none');
    const comparisonTitle = [...document.querySelectorAll('h2')]
      .find(node => node.textContent.includes('vs'));
    const comparisonCard = comparisonTitle.closest('table').parentElement;
    // Só os cards de pilar: dentro de cada card as colunas anterior/atual também
    // empilham, e não contam como comparativo.
    const cells = [...comparisonCard.querySelectorAll('.email-stack')]
      .filter(node => !node.parentElement?.closest('.email-stack'));
    return {
      viewport: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      stackTops: cells.map(node => node.getBoundingClientRect().top),
      visibleHeaders: visibleTables.flatMap(table =>
        [...table.querySelectorAll('th')].map(header => header.textContent.trim()),
      ),
    };
  });

  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
  assert.equal(new Set(metrics.stackTops).size, 4, 'os quatro comparativos ocupam linhas próprias');
  assert.deepEqual(metrics.visibleHeaders, ['Mês', 'Em dia']);
});

test('seven production email documents distinguish layout tables from data tables', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  let dataTableCount = 0;

  for (const [reportName, emailDocument] of responsiveReportDocuments()) {
    await t.test(reportName, async () => {
      await page.setContent(emailDocument.html);
      const semantics = await page.evaluate(() => {
        const tables = [...document.querySelectorAll('table')];
        const hasDirectColumnHeader = table =>
          [...table.rows].some(row => row.parentElement?.closest('table') === table
            && [...row.cells].some(cell => cell.tagName === 'TH'));
        const dataTables = tables.filter(hasDirectColumnHeader);
        const layoutTables = tables.filter(table => !hasDirectColumnHeader(table));
        return {
          dataTableCount: dataTables.length,
          dataTablesMarkedPresentation: dataTables
            .filter(table => table.getAttribute('role') === 'presentation').length,
          layoutTablesMissingPresentation: layoutTables
            .filter(table => table.getAttribute('role') !== 'presentation').length,
        };
      });
      dataTableCount += semantics.dataTableCount;

      assert.equal(
        semantics.dataTablesMarkedPresentation,
        0,
        `${reportName} keeps analytical tables exposed to assistive technology`,
      );
      assert.equal(
        semantics.layoutTablesMissingPresentation,
        0,
        `${reportName} marks every layout-only table as presentation`,
      );
    });
  }
  assert.ok(dataTableCount > 0, 'fixtures exercise real analytical tables as well as layout tables');
});

async function responsiveMetrics(page, html) {
  await page.setContent(html);
  return page.evaluate(() => {
    const visibility = selector => {
      const nodes = [...document.querySelectorAll(selector)];
      return {
        total: nodes.length,
        visible: nodes.filter(node => getComputedStyle(node).display !== 'none').length,
      };
    };
    const mobilePillarValues = [...document.querySelectorAll('.email-mobile-only')]
      .filter(table => [...table.querySelectorAll('th')]
        .some(header => header.textContent.trim() === 'Em dia'))
      .flatMap(table => [...table.querySelectorAll('tr')]
        .filter(row => row.querySelectorAll('td').length > 0)
        .map(row => row.lastElementChild?.textContent.trim()));
    return {
      viewport: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      shell: document.querySelector('.email-shell')?.getBoundingClientRect().width,
      h1Count: document.querySelectorAll('h1').length,
      h2Count: document.querySelectorAll('h2').length,
      linkLabels: [...document.querySelectorAll('a')].map(link => link.textContent.trim()),
      unscopedHeaderTables: [...document.querySelectorAll('table')]
        .filter(table => table.getAttribute('role') !== 'presentation')
        .filter(table => [...table.querySelectorAll('th')]
          .some(header => !header.hasAttribute('scope'))).length,
      emptyAltImages: [...document.querySelectorAll('img')]
        .filter(image => !image.getAttribute('alt')?.trim()).length,
      quoteSignature: /—\s+(Morgan Housel|Ramit Sethi)/.test(document.body.textContent),
      desktopOnly: visibility('.email-desktop-only'),
      mobileOnly: visibility('.email-mobile-only'),
      mobilePillarValues,
    };
  });
}

test('seven production email documents remain responsive and accessible at desktop and mobile widths', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const [reportName, document] of responsiveReportDocuments()) {
    for (const width of [608, 390]) {
      await t.test(`${reportName} at ${width}px`, async () => {
        const page = await browser.newPage();
        t.after(() => page.close());
        await page.setViewportSize({ width, height: 844 });
        const metrics = await responsiveMetrics(page, document.html);

        assert.ok(metrics.scroll <= metrics.viewport, `${reportName} overflows at ${width}px`);
        assert.ok(metrics.shell <= metrics.viewport, `${reportName} shell exceeds ${width}px`);
        assert.equal(metrics.h1Count, 1, `${reportName} has one page title`);
        assert.ok(metrics.h2Count >= 1, `${reportName} exposes section headings`);
        assert.deepEqual(
          metrics.linkLabels.filter(label => ['Detalhe no dashboard', 'Detalhe', 'Clique aqui'].includes(label)),
          [],
          `${reportName} uses descriptive link labels`,
        );
        assert.equal(metrics.unscopedHeaderTables, 0, `${reportName} scopes every data-table header`);
        assert.equal(metrics.emptyAltImages, 0, `${reportName} gives every image an alt`);
        assert.equal(metrics.quoteSignature, reportName === 'big4', `${reportName} has the expected quote signature`);

        if (metrics.desktopOnly.total + metrics.mobileOnly.total > 0) {
          assert.equal(metrics.desktopOnly.visible, width === 390 ? 0 : metrics.desktopOnly.total,
            `${reportName} applies desktop-only table visibility at ${width}px`);
          assert.equal(metrics.mobileOnly.visible, width === 390 ? metrics.mobileOnly.total : 0,
            `${reportName} applies mobile-only table visibility at ${width}px`);
        }
        if (reportName === 'big4' && width === 390) {
          assert.deepEqual(metrics.mobilePillarValues, ['✓ 4 de 4 em dia', '✓ 4 de 4 em dia', '! 3 de 4 em dia', 'Parcial'],
            'the mobile "Na meta" values are calculated from each closed period; the current one has no verdict');
        }
      });
    }
  }
});

// Semana 04–11/05/2026 em fixture sintético: com favorecido, nota e categoria reais, a tabela
// de quatro colunas pedia 354 px numa folha de 342 px e empurrava o e-mail
// inteiro para 402 px. No telefone a Categoria (metadado textual) sai; data,
// favorecido e valor ficam.
test('weekly "Maiores transações" com nomes reais cabe em 390px', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const emailDocument = buildPeriodEmailDocument({
    data: {
      startDate: '2026-05-04', endDate: '2026-05-11',
      total: 200000, prevTotal: 800000, delta: -600000, pct: -75,
      byGroup: [{ name: '🚗 Transporte', total: 80000 }],
      byCategory: [{ grupo: '🚗 Transporte', categoria: '🔧 Manutenção Veicular', total: 75000 }],
      buckets: { '🚗 Transporte': 'fixed' },
      topTransactions: [
        { date: '20260505', payee: 'OFICINA GAMA LTDA', notes: 'Troca de pneu e óleo', categoria: '🔧 Manutenção Veicular', valor: 75000 },
        { date: '20260510', payee: 'Pessoa Exemplo', notes: 'PIX ENVIADO Pessoa Exemplo', categoria: '📦 Gastos Diversos', valor: 35000 },
        { date: '20260508', payee: 'DELTA SUPERMERCADOS', notes: '', categoria: '🛒 Mercado', valor: 20000 },
      ],
      prev: { byName: {} },
      overdraftInUse: [], onBudgetBalances: [], accountBalances: [...[].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))], creditCardBalances: [], big4Snapshot: null,
    },
    theme: getTheme(),
    variant: 'weekly',
  });
  await page.setContent(emailDocument.html);
  const metrics = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    visibleHeaders: [...document.querySelectorAll('th')]
      .filter(th => th.closest('table') && getComputedStyle(th.closest('table')).display !== 'none')
      .map(th => th.textContent.trim()),
  }));
  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
  assert.deepEqual(metrics.visibleHeaders, ['Data', 'Favorecido', 'Valor']);
});

// Favorecido importado sem espaço nem hífen não tem onde quebrar: a célula
// passava a ter a largura do nome inteiro e levava o e-mail além dos 390 px —
// mensagem mais larga que a tela, que o leitor do iPhone desarruma.
// WebKit porque o e-mail é lido no iPhone; sem o binário, o teste se declara
// pulado (mesmo padrão de tests/plano-browser.test.js).
test('Resumo diário: nome sem ponto de quebra cabe em 390px no WebKit', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const semQuebra = 'MARKETPLACEEXEMPLO*LOJADEMONSTRACAOLTDA';
  const categoriaLonga = 'Categoria✱De✱Demonstração✱Sem✱Espaço✱Nenhum';
  const data = structuredClone(fixtures.daily);
  data.topTransactions[0] = { ...data.topTransactions[0], payee: semQuebra, notes: '' };
  data.byGroup[0] = { ...data.byGroup[0], name: categoriaLonga };
  const emailDocument = buildPeriodEmailDocument({
    data, theme: getTheme(), variant: 'daily', publicUrl: PUBLIC_URL,
  });
  await page.setContent(emailDocument.html);
  const metrics = await page.evaluate(nome => {
    const visivel = (/** @type {Element} */ el) =>
      /** @type {HTMLElement} */ (el).offsetParent !== null;
    const celula = [...document.querySelectorAll('td')]
      .find(td => visivel(td) && td.textContent.trim() === nome);
    const valor = /** @type {HTMLElement|undefined} */ (celula?.parentElement?.lastElementChild);
    return {
      viewport: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      achou: Boolean(celula),
      valorLinhas: (() => {
        if (!valor) return 0;
        const faixa = document.createRange();
        faixa.selectNodeContents(valor);
        return new Set([...faixa.getClientRects()].map(r => Math.round(r.top))).size;
      })(),
    };
  }, semQuebra);
  assert.ok(metrics.achou, 'o favorecido longo aparece na tabela visível');
  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
  assert.ok(metrics.valorLinhas <= 1, 'o valor em reais continua numa linha só');
});

// P5 no telefone: a comparação do Big 4 em duas colunas + seta levou a folha a
// 414 px com "Fora do alvo configurado" (fixture sintético, 15/09/2026). No telefone as colunas
// empilham e a seta some.
test('Big 4: comparação com badge longo cabe em 390px', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const base = fixtures.big4.history;
  const history = base.map(month => ({ ...month, partial: false,
    investment: { ...month.investment, ok: false, pct: -3 } }));
  const emailDocument = buildBig4ReportDocument({ ...fixtures.big4, history }, null, getTheme(), { publicUrl: PUBLIC_URL });
  assert.ok(emailDocument.html.includes('Fora do alvo configurado'));
  await page.setContent(emailDocument.html);
  const metrics = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  assert.ok(metrics.scroll <= metrics.viewport, `${metrics.scroll}px content exceeds ${metrics.viewport}px viewport`);
});
