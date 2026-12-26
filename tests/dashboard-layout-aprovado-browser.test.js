// @ts-check
'use strict';
require('./_setup');
// Layout aprovado do Dashboard: Resumo | Segurança · rosca por grupo | Fluxo ·
// Transações · Agendamentos, com fixtures sintéticas (nada de dado pessoal).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const F = require('./_dashboard-aprovado-fixtures.js');

const CURRENT = '2026-07';
const VIEWPORTS = [[1280, 900], [1440, 900], [1920, 1080], [390, 844], [320, 740]];

/** Cenários do mês corrente: início (hoje = dia 1, nada), meio e fim do mês. */
const CURRENT_SCENARIOS = {
  inicio: { today: 1, events: /** @type {const} */ ('none'), groups: 0, txns: 0, hybrid: true },
  meio: { today: 12, events: /** @type {const} */ ('some'), groups: 3, txns: 3, hybrid: true },
  fim: { today: 29, events: /** @type {const} */ ('many'), groups: 11, txns: 30, hybrid: true },
};

/**
 * @param {any} t
 * @param {{width: number, height: number, month?: string, scenario?: any, closed?: any, now?: string,
 *   storage?: Record<string, string>, mutate?: (payload: any) => void,
 *   mesMutate?: (payload: any) => void}} o
 *   `storage` simula o mesmo navegador voltando noutro mês: as preferências já
 *   gravadas (cor por grupo) entram antes de a aplicação carregar. `mutate` e
 *   `mesMutate` ajustam os payloads sintéticos de /api/dashboard e /api/mes.
 *   `month` troca o mês corrente da página (o padrão é julho/2026, com 5
 *   semanas no calendário); agosto/2026 serve para o caso de 6 semanas.
 */
async function open(t, o) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: o.width, height: o.height }, timezoneId: 'America/Sao_Paulo' });
  if (o.storage) {
    await page.addInitScript((entries) => {
      for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
    }, o.storage);
  }
  const errors = /** @type {string[]} */ ([]);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const sc = o.scenario || CURRENT_SCENARIOS.meio;
  const closed = o.closed || { groups: 11, txns: 12, refund: true };
  const mesCorrente = o.month || CURRENT;
  /** Dias civis do mês `YYYY-MM` (o calendário precisa dos 31 de agosto). */
  const diasNoMes = month => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  await page.route('**/api/dashboard?*', route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    const current = month === mesCorrente;
    const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras,
      { isCurrentMonth: current, currentMonth: mesCorrente }));
    if (!current) {
      payload.upcoming = []; payload.recentTxns = []; payload.overdueSchedules = []; payload.todaySchedules = [];
    }
    if (current && o.mutate) o.mutate(payload);
    route.fulfill({ json: payload });
  });
  await page.route('**/api/mes?*', route => {
    const month = /** @type {string} */ (new URL(route.request().url()).searchParams.get('month'));
    const current = month === mesCorrente;
    const timeline = current
      ? F.buildTimeline({ month: mesCorrente, days: diasNoMes(mesCorrente), today: sc.today, events: sc.events, hybrid: sc.hybrid })
      : F.buildTimeline({ month, days: diasNoMes(month), today: null, events: 'many' });
    const mes = {
      ok: true, timeline,
      expenseFlow: F.buildExpenseFlow(current ? sc.groups : closed.groups, { refund: current ? sc.groups === 11 : closed.refund }),
    };
    if (current && o.mesMutate) o.mesMutate(mes);
    route.fulfill({ json: mes });
  });
  await page.route('**/api/transacoes?*', route => {
    const month = /** @type {string} */ (new URL(route.request().url()).searchParams.get('month'));
    const current = month === mesCorrente;
    const day = `${mesCorrente}-${String(sc.today).padStart(2, '0')}`;
    route.fulfill({ json: { ok: true, transactions: current
      ? F.buildTransactions(mesCorrente, sc.txns, { todayOnly: day })
      : F.buildTransactions(month, closed.txns) } });
  });
  await page.clock.setFixedTime(o.now || `${mesCorrente}-${String(sc.today).padStart(2, '0')}T12:00:00`);
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'attached' });
  return { page, errors };
}

/** Altura do card do Fluxo e do plot do gráfico (arredondadas). @param {any} page */
const flowHeightsDesktop = page => page.evaluate(() => ({
  card: Math.round(/** @type {Element} */ (document.querySelector('#dash-mes-timeline > .card')).getBoundingClientRect().height),
  plot: Math.round(/** @type {Element} */ (document.querySelector('#dash-mes-timeline .tl-plot')).getBoundingClientRect().height),
}));

/** Sem estouro horizontal e sem sobreposição entre as seções empilhadas. @param {any} page @param {string} label */
async function assertSemEstouro(page, label) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${label}: overflow horizontal`);
  const caixas = await page.evaluate(() => ['#dash-mes-resumo', '#dash-today', '#dash-upcoming',
    '#dash-mes-destino', '#dash-mes-timeline', '#dash-horizonte']
    .map(sel => document.querySelector(sel)).filter(el => el && !(/** @type {HTMLElement} */ (el)).hidden && el.getBoundingClientRect().height > 0)
    .map(el => { const r = /** @type {Element} */ (el).getBoundingClientRect();
      return { sel: `${el.tagName.toLowerCase()}#${el.id}`, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }));
  for (let i = 0; i < caixas.length; i++) {
    for (let j = i + 1; j < caixas.length; j++) {
      const a = caixas[i]; const b = caixas[j];
      const vertical = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const horizontal = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      assert.ok(!(vertical > 1 && horizontal > 1), `${label}: ${a.sel} e ${b.sel} se sobrepõem`);
    }
  }
  const filhos = await page.evaluate(() => [...document.querySelectorAll('#dash-content .card')]
    .filter(el => el.getBoundingClientRect().right > innerWidth + 1).map(el => el.className));
  assert.deepEqual(filhos, [], `${label}: card fora da tela`);
}

for (const [name, sc] of Object.entries(CURRENT_SCENARIOS)) {
  test(`layout aprovado · mês atual (${name}): grade, sem overflow e sem erros em todas as larguras`, async t => {
    for (const [width, height] of VIEWPORTS) {
      const { page, errors } = await open(t, { width, height, scenario: sc });
      await page.locator('#dash-mes-resumo .destino-hd').waitFor();
      await assertSemEstouro(page, `${name} ${width}px`);
      const box = async sel => /** @type {any} */ (await page.locator(sel).first().boundingBox());
      const resumo = await box('#dash-mes-resumo');
      // Telefone: Despesas e Fluxo são UM card (`#dash-hub`), uma vista por vez.
      if (await page.locator('#dash-hub-tabs').isVisible()) {
        const hub = await box('#dash-hub');
        assert.ok(hub.y >= resumo.y + resumo.height - 1, `${width}px: o card integrado vem abaixo do resumo`);
        assert.equal(await page.locator('#dash-mes-destino').isVisible(), true, 'abre em Despesas');
        assert.deepEqual(errors, [], `${name} ${width}px: erros de console`);
        await page.close();
        continue;
      }
      const fluxo = await box('#dash-mes-timeline');
      const rail = await box('#dash-mes-destino');
      assert.ok(fluxo.y >= resumo.y + resumo.height - 1, 'o Fluxo vem abaixo do resumo');
      if (width >= 1280) {
        assert.ok(fluxo.x >= rail.x + rail.width - 1, `${width}px: Fluxo à direita da rosca`);
        const razao = rail.width / fluxo.width;
        assert.ok(razao > 1.05 && razao < 1.4, `${width}px: Despesas ~1,2fr (${razao.toFixed(2)})`);
        assert.ok(Math.abs(rail.y - fluxo.y) < 2, `${width}px: Despesas e Fluxo na mesma linha`);
      } else {
        assert.ok(rail.y + rail.height <= fluxo.y + 1, `${width}px: rosca acima do Fluxo`);
      }
      assert.deepEqual(errors, [], `${name} ${width}px: erros de console`);
      await page.close();
    }
  });
}

test('layout aprovado · sem expansor: a altura de Despesas e Fluxo não muda por interação', async t => {
  for (const [width, height] of VIEWPORTS) {
    const { page } = await open(t, { width, height, scenario: CURRENT_SCENARIOS.fim });
    await page.locator('.destino-leg').first().waitFor();
    assert.equal(await page.locator('.destino-expand, .destino-more, .destino-details, #destino-drill').count(), 0);
    // Telefone: um card só; o que não pode mudar com a interação é a altura dele.
    const movel = await page.locator('#dash-hub-tabs').isVisible();
    const flowHeights = movel
      ? p => p.evaluate(() => { const h = Math.round(document.querySelector('#dash-hub').getBoundingClientRect().height); return { card: h, plot: h }; })
      : flowHeightsDesktop;
    const antes = await flowHeights(page);
    for (const leg of await page.locator('.destino-leg:visible').all()) {
      await leg.hover();
      await leg.focus();
      const meio = await flowHeights(page);
      assert.ok(Math.abs(meio.card - antes.card) <= 1 && Math.abs(meio.plot - antes.plot) <= 1,
        `${width}px: o Fluxo mudou de altura (${antes.card} → ${meio.card})`);
    }
    if (!movel && width >= 1280) {
      const despesas = await page.evaluate(() => Math.round(/** @type {Element} */ (document.querySelector('#dash-mes-destino > .card')).getBoundingClientRect().height));
      assert.ok(Math.abs(antes.card - despesas) <= 1, `${width}px: Fluxo (${antes.card}) e Despesas (${despesas}) com alturas diferentes`);
    }
    await page.close();
  }
});

/** Medidas do card de Despesas: altura, sobra, rosca, rótulos e estado vazio.
 * @param {any} page */
const despesasMetrics = page => page.evaluate(() => {
  const card = /** @type {HTMLElement} */ (document.querySelector('#dash-mes-destino > .card'));
  const flow = /** @type {HTMLElement} */ (document.querySelector('#dash-mes-timeline > .card'));
  const box = (/** @type {Element} */ el) => el.getBoundingClientRect();
  const cs = getComputedStyle(card);
  const contentTop = box(card).top + parseFloat(cs.paddingTop);
  const contentBottom = box(card).bottom - parseFloat(cs.paddingBottom);
  const filhos = [...card.children].filter(el => !(/** @type {HTMLElement} */ (el)).hidden && box(el).height > 0);
  const ultimo = filhos[filhos.length - 1];
  const wrap = card.querySelector('.destino-donut-wrap');
  const vazio = card.querySelector('.destino-none, .empty');
  const layout = card.querySelector('.destino-donut-layout');
  const bridge = card.querySelector('.destino-bridge');
  return {
    cardH: box(card).height,
    flowH: box(flow).height,
    sobra: contentBottom - box(ultimo).bottom,
    donut: wrap ? box(wrap).width : null,
    donutH: wrap ? box(wrap).height : null,
    trunc: [...card.querySelectorAll('.destino-leg-lbl')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent),
    rotulos: [...card.querySelectorAll('.destino-leg-lbl')].map(el => (el.textContent || '').trim()),
    trilhas: [...card.querySelectorAll('.destino-leg-track')].map(el => box(el).width),
    vazioDelta: vazio ? (contentTop + contentBottom) / 2 - (box(vazio).top + box(vazio).height / 2) : null,
    colunas: layout ? getComputedStyle(layout).gridTemplateColumns : null,
    display: cs.display,
    bridgeMt: bridge ? getComputedStyle(bridge).marginTop : null,
    overflow: document.documentElement.scrollWidth - innerWidth,
  };
});

test('layout aprovado · card de Despesas ocupa a altura do Fluxo no desktop', async t => {
  /** O payload de /api/dashboard nasce com o resultado do mês cheio (11 grupos);
   * no cenário com menos grupos, alinhar receita e despesa ao fluxo evita que o
   * card invente uma fatia de ajuste da folha só para explicar a diferença —
   * o cenário passa a representar os grupos que anuncia.
   * @param {number} grupos */
  const resultadoDoCenario = grupos => (payload) => {
    const mr = payload.spending?.allocation?.monthResult;
    if (!mr) return;
    const flow = F.buildExpenseFlow(grupos);
    mr.income = flow.totals.income;
    mr.expense = flow.totals.expense;
    mr.result = mr.income - mr.expense;
  };
  /** @type {[string, any, {mutate?: (payload: any) => void, mesMutate?: (payload: any) => void}][]} */
  const cenarios = [
    // Sem despesa (só receita): o aviso divide o miolo do card em vez de ficar no topo.
    ['sem despesas (só receita)', { today: 2, events: 'none', groups: 0, txns: 1, hybrid: true }, {
      mutate: payload => {
        const mr = payload.spending?.allocation?.monthResult;
        if (mr) { mr.payroll = null; mr.income = 900000; mr.expense = 0; mr.result = 900000; }
      },
      mesMutate: mes => { mes.expenseFlow = { income: [{ group: 'Receitas', category: 'Salário', value: 900000 }],
        spending: [], category: [], buckets: {}, totals: { income: 900000, expense: 0 } }; },
    }],
    ['1 grupo', { today: 3, events: 'few', groups: 1, txns: 1, hybrid: true }, { mutate: resultadoDoCenario(1) }],
    ['2 grupos', { today: 5, events: 'few', groups: 2, txns: 2, hybrid: true }, { mutate: resultadoDoCenario(2) }],
    ['3 grupos', { today: 12, events: 'some', groups: 3, txns: 3, hybrid: true }, { mutate: resultadoDoCenario(3) }],
    ['5 grupos + Outros', CURRENT_SCENARIOS.fim, {}],
    // Sem nenhum dado: o card vazio também fica centralizado.
    ['sem dados', { today: 1, events: 'none', groups: 0, txns: 0, hybrid: true }, {
      mesMutate: mes => { mes.expenseFlow = null; },
    }],
  ];
  for (const [nome, sc, extra] of cenarios) {
    for (const [width, height] of /** @type {const} */ ([[1280, 900], [1366, 900], [1440, 900], [1920, 1080]])) {
      const { page, errors } = await open(t, { width, height, scenario: sc, ...extra });
      await page.locator('#dash-mes-destino > .card').waitFor();
      const m = await despesasMetrics(page);
      assert.ok(Math.abs(m.cardH - m.flowH) <= 1, `${nome} ${width}px: Despesas ${m.cardH} × Fluxo ${m.flowH}`);
      assert.ok(Math.abs(m.cardH - 405) <= 4, `${nome} ${width}px: card com ${m.cardH}px (o bloco media 405px)`);
      assert.equal(m.overflow, 0, `${nome} ${width}px: overflow horizontal`);
      assert.deepEqual(errors, [], `${nome} ${width}px: erros de console`);
      if (nome === 'sem despesas (só receita)') {
        assert.ok(m.vazioDelta !== null && Math.abs(m.vazioDelta) <= 4,
          `${nome} ${width}px: aviso fora do centro (${m.vazioDelta})`);
      } else if (nome === 'sem dados') {
        assert.ok(m.vazioDelta !== null && Math.abs(m.vazioDelta) <= 40,
          `${nome} ${width}px: estado vazio colado ao topo (${m.vazioDelta})`);
      } else {
        assert.ok(m.sobra <= 4, `${nome} ${width}px: sobra inferior de ${m.sobra}px`);
        assert.ok(m.donut !== null && m.donut > 220, `${nome} ${width}px: rosca não cresceu (${m.donut}px)`);
        assert.ok(m.donut !== null && m.donut <= 290.5, `${nome} ${width}px: rosca maior que o teto (${m.donut}px)`);
        assert.deepEqual(m.trunc, [], `${nome} ${width}px: rótulo truncado`);
        // A trilha da legenda precisa ser legível, não um fio: ≥36px a 1280 e ≥56px a 1440.
        const minTrilha = width >= 1440 ? 56 : 36;
        assert.ok(m.trilhas.length > 0 && m.trilhas.every(w => w >= minTrilha),
          `${nome} ${width}px: trilha estreita (${m.trilhas.map(w => w.toFixed(1)).join(' / ')}; mín. ${minTrilha}px)`);
        if (nome === '5 grupos + Outros') {
          assert.ok(m.rotulos.includes('🍽️ Alimentação'), `${nome} ${width}px: «🍽️ Alimentação» fora da legenda`);
        }
      }
      await page.close();
    }
  }
});

test('layout aprovado · telefone mantém a rosca e as alturas do card de Despesas', async t => {
  for (const [width, height] of /** @type {const} */ ([[360, 780], [390, 844], [412, 915], [440, 956]])) {
    const { page, errors } = await open(t, { width, height, scenario: CURRENT_SCENARIOS.meio });
    await page.locator('#dash-mes-destino .destino-canvas').waitFor();
    const m = await despesasMetrics(page);
    const esperado = await page.evaluate(() => {
      const card = /** @type {HTMLElement} */ (document.querySelector('#dash-mes-destino > .card'));
      const cs = getComputedStyle(card);
      const largura = card.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return Math.min(220, Math.max(160, largura * 0.6));
    });
    assert.equal(m.display, 'block', `${width}px: regras de desktop não podem valer no telefone`);
    assert.ok(m.donut !== null && Math.abs(m.donut - esperado) <= 1.5, `${width}px: rosca ${m.donut} × ${esperado}`);
    assert.ok(m.donutH !== null && Math.abs(m.donutH - m.donut) <= 1, `${width}px: rosca ${m.donut} × ${m.donutH} fora do quadrado`);
    assert.equal(m.bridgeMt, '8px', `${width}px: ponte no fluxo normal, sem margin-top:auto`);
    assert.equal((m.colunas || '').trim().split(/\s+/).length, 1, `${width}px: rosca e legenda empilhadas`);
    assert.ok(m.sobra <= 4, `${width}px: sobra inferior de ${m.sobra}px`);
    assert.equal(m.overflow, 0, `${width}px: overflow horizontal`);
    assert.deepEqual(errors, [], `${width}px: erros de console`);
    await page.close();
  }
});

test('layout aprovado · rosca por grupo: 0, 3 e 11 grupos, cores estáveis e links para as Transações', async t => {
  /** @type {Record<string, string>} */
  const cores = {};
  /** Preferências do "mesmo navegador" levadas de um mês para o outro. */
  let storage = /** @type {Record<string, string>|undefined} */ (undefined);
  for (const [name, sc, fatias] of /** @type {const} */ ([['inicio', CURRENT_SCENARIOS.inicio, 0],
    ['meio', CURRENT_SCENARIOS.meio, 4], ['fim', CURRENT_SCENARIOS.fim, 6]])) {
    const { page } = await open(t, { width: 1440, height: 900, scenario: sc, storage });
    const dados = await page.evaluate(() => {
      const canvas = document.querySelector('.destino-canvas');
      const chart = canvas && /** @type {any} */ (window).Chart.getChart(canvas);
      return chart ? { n: chart.data.datasets[0].data.length, colors: chart.data.datasets[0].backgroundColor, labels: chart.data.labels } : null;
    });
    if (fatias === 0) {
      assert.equal(dados, null, 'sem despesa não há rosca');
      assert.match(await page.locator('#dash-mes-destino').innerText(), /Sem despesas/);
      assert.match(await page.locator('#dash-mes-resumo').innerText(), /Receita com o holerite/, 'o resumo continua à vista sem lançamentos');
      await page.close();
      continue;
    }
    assert.equal(dados.n, fatias, `${name}: fatias da rosca`);
    const legendas = page.locator('.destino-seg:visible');
    const rows = await legendas.count();
    assert.equal(rows, fatias, `${name}: uma linha de legenda por fatia`);
    assert.equal(new Set(dados.colors).size, dados.colors.length, `${name}: cores distintas por fatia`);
    dados.labels.forEach((label, i) => {
      if (label.startsWith('Outros')) return;
      if (cores[label]) assert.equal(cores[label], dados.colors[i], `cor de «${label}» muda entre cenários`);
      cores[label] = dados.colors[i];
    });
    // Cada linha é um link para as Transações (o filtro por grupo é coberto em mes-rendering; a fixture não traz groupId).
    const hrefs = await legendas.evaluateAll(links => links.map(link => link.getAttribute('href')));
    assert.ok(hrefs.every(href => (href || '').startsWith('/transacoes')), `${name}: ${hrefs}`);
    if (fatias === 6) {
      assert.equal(await page.locator('.destino-leg:visible').count(), 6, 'no máximo 5 grupos + Outros');
      assert.match(await page.locator('#dash-mes-destino').innerText(), /\(\+R\$\s*120,00\)/, 'o reembolso continua na nota');
    }
    // Mesmo navegador no mês seguinte: as cores gravadas seguem valendo.
    storage = await page.evaluate(() => {
      const out = /** @type {Record<string, string>} */ ({});
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) out[key] = /** @type {string} */ (localStorage.getItem(key));
      }
      return out;
    });
    await page.close();
  }
});

test('layout aprovado · a rosca não tem corte por pilar e o resumo mantém as bases do produto', async t => {
  const { page } = await open(t, { width: 1440, height: 900, scenario: CURRENT_SCENARIOS.fim });
  assert.equal(await page.locator('[data-view], .destino-chips, .chip-tog').count(), 0);
  assert.doesNotMatch(await page.locator('#dash-mes-destino').innerText(), /pilar/i);
  const payload = await page.evaluate(async () => (await fetch('/api/dashboard?month=2026-07')).json());
  const resultado = payload.spending.allocation.monthResult;
  const texto = (await page.locator('#dash-mes-resumo').innerText()).replace(/[\s ]+/g, ' ');
  const brl = (/** @type {number} */ cents) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ');
  assert.ok(texto.includes('Receita com o holerite') && texto.includes('Despesa com o holerite'), texto);
  assert.ok(texto.includes(brl(resultado.income)), `receita ${brl(resultado.income)} em «${texto}»`);
  assert.ok(texto.includes(brl(resultado.expense)), `despesa ${brl(resultado.expense)} em «${texto}»`);
  // Rosca: a soma das fatias fecha com a despesa do banco mais os descontos da folha.
  const soma = await page.evaluate(() => {
    const chart = /** @type {any} */ (window).Chart.getChart(document.querySelector('.destino-canvas'));
    return chart.data.datasets[0].data.reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0);
  });
  const grupos = F.buildExpenseFlow(11, { refund: true }).spending.filter(r => r.value > 0).reduce((s, r) => s + r.value, 0);
  const folha = Number.isFinite(resultado.expense) ? resultado.expense - F.buildExpenseFlow(11, { refund: true }).totals.expense : 0;
  assert.equal(soma, grupos + (folha > 0 ? folha : 0));
});

test('layout aprovado · Fluxo e Calendário alternam no mesmo card; mês atual sempre projeta até o último dia', async t => {
  // Telefone: as vistas são abas do card integrado (dashboard-celular-abas-alertas-browser).
  for (const [width, height] of [[1440, 900]]) {
    const { page, errors } = await open(t, { width, height, scenario: CURRENT_SCENARIOS.meio });
    assert.equal(await page.locator('[data-projection], .chip-tog[aria-pressed]').count(), 0, 'sem botão de projeção');
    assert.doesNotMatch(await page.locator('#dash-mes').innerText(), /somente realizado|só realizado|projeção opcional/i);
    const tabs = page.locator('#dash-mes-timeline .flow-tab');
    assert.equal(await tabs.count(), 2);
    assert.equal(await tabs.nth(0).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#dash-mes-calendario').isVisible(), false);
    const grafico = await page.evaluate(() => {
      const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('tl-canvas'));
      const [real, proj] = chart.data.datasets;
      const last = proj.data.length - 1;
      return { dias: chart.data.labels.length, ultimoProjetado: proj.data[last], borda: proj.borderDash,
        realizadoAteHoje: real.data.filter((/** @type {any} */ v) => v !== null).length,
        sinal: [real.segment.borderColor({ p1: { parsed: { y: 5 } } }), real.segment.borderColor({ p1: { parsed: { y: -5 } } })],
        verde: getComputedStyle(document.documentElement).getPropertyValue('--green-l').trim(),
        vermelho: getComputedStyle(document.documentElement).getPropertyValue('--red-h').trim() };
    });
    assert.equal(grafico.dias, 31, 'o gráfico vai até o último dia do mês');
    assert.equal(grafico.realizadoAteHoje, 12);
    assert.notEqual(grafico.ultimoProjetado, null, 'a projeção chega ao último dia');
    assert.ok(grafico.borda.length > 0, 'o futuro é tracejado');
    assert.notEqual(grafico.sinal[0], grafico.sinal[1], 'verde para saldo positivo e vermelho para negativo');
    await tabs.nth(1).click();
    assert.equal(await page.locator('#dash-mes-calendario').isVisible(), true);
    assert.equal(await page.locator('#dash-mes-timeline').isVisible(), false);
    assert.equal(await page.locator('#dash-mes-calendario .rcal-c:not(.rcal-e)').count(), 31, 'o calendário também vai até o fim');
    assert.ok(await page.locator('#dash-mes-calendario .rcal-f').count() > 0, 'o calendário marca os dias agendados');
    assert.equal(await page.locator('#dash-mes-calendario .flow-tab[aria-pressed="true"]').innerText(), 'Calendário');
    await page.locator('#dash-mes-calendario .flow-tab').first().click();
    assert.equal(await page.locator('#dash-mes-timeline').isVisible(), true);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('layout aprovado · alternar Fluxo e Calendário não muda a altura do card nem da rosca', async t => {
  /** Alturas do slot das duas vistas e do card vizinho (rosca), em CSS px. */
  const alturas = page => page.evaluate(() => {
    const alt = sel => {
      const el = document.querySelector(sel);
      return el ? Math.round(el.getBoundingClientRect().height) : null;
    };
    const card = document.querySelector('#dash-mes-calendario > .card');
    const rcal = document.querySelector('#dash-mes-calendario .rcal');
    const sobra = card && rcal
      ? Math.round(card.getBoundingClientRect().bottom - rcal.getBoundingClientRect().bottom) : null;
    const flow = /** @type {HTMLElement|null} */ (document.querySelector('.dash-flow'));
    return {
      slot: alt('.dash-flow'),
      timeline: alt('#dash-mes-timeline > .card'),
      calendario: alt('#dash-mes-calendario > .card'),
      rosca: alt('#dash-mes-destino > .card'),
      sobraCalendario: sobra,
      scrollInterno: flow ? flow.scrollHeight - flow.clientHeight : null,
    };
  });

  // Julho/2026 tem 5 semanas no calendário; agosto/2026, 6. A altura não pode
  // depender de qual vista está à mostra em nenhum dos dois, nem do volume de
  // dados (mês vazio, meio do mês e dia do salário/fim).
  const volumes = [['inicio', CURRENT_SCENARIOS.inicio], ['meio', CURRENT_SCENARIOS.meio], ['salario', CURRENT_SCENARIOS.fim]];
  for (const [month, semanas] of /** @type {const} */ ([['2026-07', '5 semanas'], ['2026-08', '6 semanas']])) {
    for (const [volume, scenario] of volumes) {
      // No telefone a altura varia entre as abas (aceito): só o desktop mantém o slot fixo.
      for (const [width, height] of /** @type {const} */ ([[1440, 900]])) {
        const { page, errors } = await open(t, { width, height, month, scenario });
        await page.locator('#dash-mes-destino > .card').waitFor();
        const grafico = await alturas(page);
        await page.locator('#dash-mes-timeline .flow-tab').nth(1).click();
        assert.equal(await page.locator('#dash-mes-calendario').isVisible(), true);
        const calendario = await alturas(page);
        const label = `${month}/${semanas}/${volume} ${width}px`;
        assert.equal(calendario.slot, grafico.slot,
          `${label}: Fluxo/Calendário mudou de altura ao abrir a outra vista (${grafico.slot} → ${calendario.slot})`);
        assert.equal(calendario.rosca, grafico.rosca,
          `${label}: a rosca vizinha mudou de altura (${grafico.rosca} → ${calendario.rosca})`);
        assert.ok(Math.abs((calendario.calendario ?? 0) - (calendario.slot ?? 0)) <= 1,
          `${label}: o card do calendário (${calendario.calendario}) não ocupa o slot (${calendario.slot})`);
        assert.ok(Math.abs((calendario.timeline ?? 0) - (calendario.slot ?? 0)) <= 1,
          `${label}: a vista inativa não conserva a área (${calendario.timeline} × ${calendario.slot})`);
        assert.ok((calendario.sobraCalendario ?? -1) >= 0,
          `${label}: o calendário vaza o card (${calendario.sobraCalendario}px)`);
        assert.ok((calendario.scrollInterno ?? 1) <= 1,
          `${label}: rolagem interna de ${calendario.scrollInterno}px no card`);
        if (width >= 1280) {
          assert.ok(Math.abs((calendario.timeline ?? 0) - (calendario.rosca ?? 0)) <= 1,
            `${label}: Fluxo (${calendario.timeline}) e rosca (${calendario.rosca}) com alturas diferentes`);
        }
        await page.locator('#dash-mes-calendario .flow-tab').first().click();
        const volta = await alturas(page);
        assert.equal(volta.slot, grafico.slot, `${label}: a altura mudou ao voltar ao gráfico`);
        assert.equal(volta.rosca, grafico.rosca, `${label}: a rosca mudou ao voltar ao gráfico`);
        assert.deepEqual(errors, [], `${label}: erros de console`);
        await page.close();
      }
    }
  }
});

test('layout aprovado · saldo realizado até hoje não soma a previsão do dia híbrido', async t => {
  const { page } = await open(t, { width: 1440, height: 900, scenario: CURRENT_SCENARIOS.meio });
  const dados = await page.evaluate(async () => {
    const mes = await (await fetch('/api/mes?month=2026-07')).json();
    const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('tl-canvas'));
    return { tl: mes.timeline, real: chart.data.datasets[0].data, proj: chart.data.datasets[1].data };
  });
  const hoje = dados.tl.todayIndex;
  const realizado = dados.tl.saldoInicial + dados.tl.days.slice(0, hoje + 1)
    .reduce((/** @type {number} */ s, /** @type {any} */ d) => s + d.actual.income - d.actual.expense, 0);
  assert.equal(dados.tl.days[hoje].isHybrid, true);
  assert.equal(Math.round(dados.real[hoje] * 100), realizado, 'o realizado de hoje não inclui o agendado do dia');
  assert.equal(Math.round(dados.proj[hoje] * 100), realizado - dados.tl.days[hoje].forecast.expense,
    'a projeção parte do realizado e soma o agendado de hoje');
  const topo = (await page.locator('#dash-mes-timeline .tl-balance').first().innerText()).replace(/[\s ]+/g, ' ');
  assert.match(topo, /Saldo realizado até/);
});

test('layout aprovado · listas empilhadas na mesma grade, logos nas duas e sem "Hoje/Próximo" nas linhas', async t => {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const { page } = await open(t, { width, height, scenario: CURRENT_SCENARIOS.fim, mutate: payload => {
      payload.overdueSchedules = [{ id: 'a1', name: 'Atrasado Um', date: '2026-07-01', amount: -30000, status: 'pending',
        daysLate: 28, accountName: 'Conta Corrente A', accountType: 'checking', group: '🏠 Moradia', category: '🏠 Aluguel' }];
      payload.todaySchedules = [{ id: 'h1', name: 'Vence Hoje', date: '2026-07-29', amount: -12000, status: 'pending',
        accountName: 'Cartão Visa Exemplo', accountType: 'creditCard', group: '🧾 Contas', category: '🧾 Luz' }];
      payload.upcoming = Array.from({ length: 14 }, (_, i) => ({ id: 'u' + i, name: 'Próxima ' + i,
        date: `2026-07-${String(30 + (i > 1 ? 0 : 0)).padStart(2, '0')}`, amount: -1000 * (i + 1), status: 'pending',
        accountName: 'Conta Sem Marca', accountType: 'checking', group: '🏠 Moradia', category: '🏠 Aluguel' }));
    } });
    const desktop = width >= 760;
    await page.locator('#dash-today .dash-today-row').first().waitFor();
    // Cabeçalhos das seções ficam; o texto "Hoje"/"Próximo" sai das linhas.
    const secoes = await page.locator('#dash-upcoming .glist-sec').allInnerTexts();
    assert.deepEqual(secoes.map(s => s.replace(/\s*\(\d+\)/, '')), ['Atrasados', 'Hoje', 'Próximos']);
    assert.equal(await page.locator('#dash-upcoming .sched-label').count(), 1, 'só o selo "Atrasado" resta nas linhas');
    assert.match(await page.locator('#dash-upcoming .sched-label').innerText(), /Atrasado|dias/);
    assert.equal(await page.locator('#dash-upcoming .sched-row', { hasText: 'Vence Hoje' }).count(), 1, 'hoje nunca fica oculto');
    assert.equal(await page.locator('#dash-upcoming .sched-row', { hasText: 'Atrasado Um' }).isVisible(), true);
    // Cabeçalho existe nas duas larguras: 4 colunas no desktop, 3 no telefone.
    for (const sel of ['#dash-today .dash-list-head', '#dash-upcoming .dash-list-head']) {
      assert.equal(await page.locator(sel).isVisible(), true, `${sel} no ${width}px`);
      const cols = await page.locator(sel).evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(cols, desktop ? 4 : 3, `${sel}: colunas no ${width}px`);
    }
    if (desktop) {
      const colunas = await page.evaluate(() => {
        const x = (/** @type {string} */ sel) => Math.round(/** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect().left);
        return { hoje: [x('#dash-today .dash-today-meta > .txn-acct'), x('#dash-today .dash-today-category')],
          agenda: [x('#dash-upcoming .sched-row--week .txn-acct, #dash-upcoming .sched-row--week .sched-acct'),
            x('#dash-upcoming .sched-row--week .sched-ico')] };
      });
      assert.deepEqual(colunas.hoje, colunas.agenda, 'Conta · Categoria alinhadas entre as listas');
      assert.equal(await page.locator('#dash-today .dash-today-meta-cat:visible').count(), 0, 'sem metadados duplicados no desktop');
    } else {
      // Telefone: a faixa acompanha a descrição com DOIS ícones (conta e
      // categoria); nome da conta, nome da categoria e grupo ficam ocultos.
      const meta = page.locator('#dash-today .dash-today-row').first().locator('.dash-today-meta');
      assert.equal(await meta.isVisible(), true);
      assert.equal(await meta.locator('[role="img"]:visible').count(), 2, 'logo + emoji na faixa');
      assert.equal(await meta.locator('.txn-acct-name').isVisible(), false);
      assert.equal(await meta.locator('.ico-txt').isVisible(), false);
      const agMeta = page.locator('#dash-upcoming .sched-row--week .sched-meta').first();
      assert.equal(await agMeta.isVisible(), true);
      assert.equal(await agMeta.locator('[role="img"]:visible').count(), 2, 'logo + emoji na agenda');
      assert.equal(await agMeta.locator('.txn-acct-name').isVisible(), false);
      assert.equal(await agMeta.locator('.ico-txt').isVisible(), false);
    }
    // Logo da conta junto ao nome nas DUAS listas; conta ausente não inventa banco.
    assert.ok(await page.locator('#dash-today .acct-logo').count() > 0, 'logo nas transações');
    assert.ok(await page.locator('#dash-upcoming .acct-logo').count() > 0, 'logo nos agendamentos');
    const semConta = page.locator('#dash-today .dash-today-row').filter({ hasText: 'Lançamento sintético 5' });
    assert.equal(await semConta.locator('.dash-today-meta img').count(), 0, 'conta ausente não inventa logo de banco');
    // Moedas: o lançamento em USD mantém o símbolo, sem somar com BRL.
    assert.match(await page.locator('#dash-today').innerText(), /US\$/);
    await assertSemEstouro(page, `listas ${width}px`);
    await page.close();
  }
});

test('layout aprovado · mês encerrado: lançamentos do mês, aportes e detalhes; sem Segurança nem agenda', async t => {
  const { page, errors } = await open(t, { width: 1440, height: 900 });
  await page.click('#dash-btn-prev');
  await page.waitForFunction(() => document.getElementById('dash-content')?.dataset.scope === 'past');
  await page.locator('#dash-mes-timeline canvas').waitFor();
  for (const sel of ['#dash-horizonte', '#dash-upcoming']) assert.equal(await page.locator(sel).isVisible(), false);
  const card = page.locator('#dash-today');
  await card.locator('.dash-today-row').first().waitFor();
  assert.match(await card.locator('h2').innerText(), /lançamentos de/i);
  assert.equal(await card.locator('.dash-today-row:visible').count(), 8, 'oito linhas à vista, o resto na expansão');
  await card.locator('summary').click();
  // O histórico é montado sob demanda no evento toggle (assíncrono): espera as linhas entrarem.
  await page.waitForFunction(() => document.querySelectorAll('#dash-today .dash-today-row').length >= 12);
  assert.equal(await card.locator('.dash-today-row:visible').count(), 12);
  assert.equal(await card.locator('a.upc-link').getAttribute('href'), '/transacoes');
  assert.match(await card.innerText(), /US\$/);
  // Fluxo encerrado: saldo no início e no fechamento, sem projeção.
  assert.match(await page.locator('#dash-mes-timeline .tl-balances').innerText(), /início do mês[\s\S]*fechamento/);
  assert.match(await page.locator('#dash-mes-resumo').innerText(), /Receita com o holerite/);
  assert.match(await page.locator('#dash-mes-destino').innerText(), /Além das despesas|Investimentos/);
  // Sem Segurança, o Resumo ocupa a linha inteira (a largura de Despesas + Fluxo), sem buraco.
  const caixas = await page.evaluate(() => Object.fromEntries(['dash-mes-resumo', 'dash-mes-destino', 'dash-mes-timeline']
    .map(id => { const r = /** @type {Element} */ (document.getElementById(id)).getBoundingClientRect();
      return [id, { x: r.left, right: r.right }]; })));
  assert.ok(Math.abs(caixas['dash-mes-resumo'].x - caixas['dash-mes-destino'].x) <= 2, 'Resumo começa na borda de Despesas');
  assert.ok(Math.abs(caixas['dash-mes-resumo'].right - caixas['dash-mes-timeline'].right) <= 2, 'Resumo termina na borda do Fluxo');
  await assertSemEstouro(page, 'mês encerrado');
  assert.deepEqual(errors, []);
});

test('layout aprovado · Resumo | Segurança na mesma linha, alinhados a Despesas | Fluxo', async t => {
  for (const [width, height] of VIEWPORTS.filter(([w]) => w >= 1280)) {
    for (const sc of Object.values(CURRENT_SCENARIOS)) {
      const { page, errors } = await open(t, { width, height, scenario: sc });
      await page.locator('#dash-horizonte .dash-safety-card').waitFor();
      await page.locator('#dash-mes-resumo .destino-hd').waitFor();
      await assertSemEstouro(page, `${width}px`);
      const b = await page.evaluate(() => Object.fromEntries(['dash-mes-resumo', 'dash-horizonte', 'dash-mes-destino', 'dash-mes-timeline']
        .map(id => { const r = /** @type {Element} */ (document.getElementById(id)).getBoundingClientRect();
          return [id, { x: r.left, right: r.right, y: r.top, bottom: r.bottom }]; })));
      const [r, s, d, f] = [b['dash-mes-resumo'], b['dash-horizonte'], b['dash-mes-destino'], b['dash-mes-timeline']];
      assert.ok(Math.abs(r.y - s.y) <= 1 && Math.abs(r.bottom - s.bottom) <= 1, `${width}px: Resumo e Segurança com a mesma altura`);
      assert.ok(Math.abs(r.x - d.x) <= 2 && Math.abs(r.right - d.right) <= 2, `${width}px: Resumo alinhado a Despesas`);
      assert.ok(Math.abs(s.x - f.x) <= 2 && Math.abs(s.right - f.right) <= 2, `${width}px: Segurança alinhada ao Fluxo`);
      assert.ok(r.bottom <= d.y && s.bottom <= f.y, `${width}px: Resumo | Segurança acima de Despesas | Fluxo`);
      // Os valores de Reserva e Mês à frente têm o tamanho e o peso dos valores do Resumo.
      const fonte = await page.evaluate(() => ['#dash-mes-resumo .destino-hd-val', '.dash-safety-value', '.dash-safety-amount']
        .map(sel => { const cs = getComputedStyle(/** @type {Element} */ (document.querySelector(sel)));
          return `${cs.fontSize}/${cs.fontWeight}`; }));
      assert.equal(new Set(fonte).size, 1, `${width}px: escala de valores igual ao Resumo (${fonte})`);
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
});

test('layout aprovado · abaixo de 760px o Resumo (com Segurança) abre a coluna e o Agendamentos a fecha', async t => {
  const { page } = await open(t, { width: 390, height: 844 });
  await page.locator('#dash-mes-resumo .dash-sum-tabs').waitFor();
  const y = await page.evaluate(() => ['dash-mes-resumo', 'dash-hub', 'dash-today', 'dash-upcoming']
    .map(id => /** @type {Element} */ (document.getElementById(id)).getBoundingClientRect().top));
  assert.ok(y.every((v, i) => i === 0 || y[i - 1] < v), `ordem Resumo · card integrado · Transações · Agenda (${y})`);
  assert.equal(await page.locator('#dash-horizonte').isVisible(), false);
  await assertSemEstouro(page, 'telefone');
});
