'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const {
  addAppCss, ROOT, chromiumLaunchOptions, installLocale, installSharedFormatters,
  installDomStubs, loadWebScripts, assertNoOverflow,
} = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');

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
  await page.evaluate(({ payload, month, horizonte }) => {
    const w = /** @type {any} */ (window);
    w.getViewMonth = () => month || w.todayMonth();
    w.__planoPayload = payload;
    w.__horizontePayload = horizonte;
    w.cachedFetch = async (url, requestOpts = {}) => {
      if (url.startsWith('/api/plano')) {
        w.__pushPlanoUpdate = fresh => requestOpts.onUpdate?.({ ok: true, ...fresh });
        return { data: { ok: true, ...w.__planoPayload }, ok: true };
      }
      if (url.startsWith('/api/horizonte') && w.__horizontePayload) {
        return { data: { ok: true, ...w.__horizontePayload }, ok: true };
      }
      return { data: { ok: false }, ok: true };
    };
  }, { payload: data, month: opts.month, horizonte: opts.horizonte || null });
  await loadWebScripts(page, ['plano-model.js', 'charts.js', 'plano.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.plano.init(document.getElementById('root')));
  await page.locator('#pl-content').waitFor({ state: 'visible', timeout: 15000 });
}

const plain = text => text.replace(/\u00a0/g, ' ').replace(/\u2212/g, '−');

function basePayload() {
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.income = {
    ...data.income,
    pillarBase: 1200000,
    pillarBaseKind: 'received',
    received: 1200000,
    receivedRaw: 1200000,
    payroll: { state: 'regular', regularNet: 600000, baseAdjustment: 100000, regularBasis: 700000,
      matchedRegularNet: 600000, matchedRegularBasis: 700000 },
  };
  data.payroll = { state: 'regular', employer: 80000, employerParts: { patrocinadora: 20000, fgts: 60000 } };
  data.fixos = { ...data.fixos, budgetSpent: 500000, payroll: { total: 40000 } };
  data.fixos.spent = 540000;
  return data;
}

function withExtraordinary(data) {
  data.extraordinary = {
    months: [{ month: '2026-03', items: [{ tipo: 'plr', liquido: 300000 }], amount: 300000, excess: 40000, consumed: 40000, remaining: 260000 }],
    total: { extraordinary: 300000, consumed: 40000, remaining: 260000 },
    split: { reserve: 130000, investment: 78000, guiltFree: 52000 },
    shares: { reserve: 0.5, investment: 0.3, guiltFree: 0.2 },
    destination: 'reserve',
  };
  return data;
}

test('PLANO: a ordem é base, pilares, Atenção, categorias e evolução', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, withExtraordinary(basePayload()));

  const order = await page.evaluate(() => {
    const ids = ['pl-head', 'pl-base', 'pl-big4', 'pl-big4-hd', 'pl-alerts', 'pl-cats', 'pl-b4h-chart'];
    return ids.map(id => {
      const node = document.getElementById(id);
      return { id, top: node ? node.getBoundingClientRect().top : null };
    });
  });
  assert.ok(order.every((item, index) => index === 0 || item.top === null || item.top >= order[index - 1].top),
    JSON.stringify(order));
  assert.equal(await page.locator('#pl-big4 > #pl-big4-hd').count(), 1,
    'o título do mês vive dentro da superfície mensal');
  assert.equal(await page.locator('#pl-big4 > #pl-big4-body').count(), 1);
  await page.close();
});

test('PLANO: "Ver cálculo" abre a formação da base junto do cabeçalho, sem cartão repetido', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, basePayload());

  // O total do cabeçalho é a única manchete: o cálculo não o repete.
  assert.match(plain(await page.locator('#pl-head .phead-val').innerText()), /R\$ 12\.000,00/);
  assert.equal(await page.locator('.pl-base-total').count(), 0);
  assert.equal(await page.locator('.pl-base-row--total').count(), 0);

  const toggle = page.locator('.pl-base-toggle');
  assert.equal(plain(await toggle.innerText()), 'Ver cálculo');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  const panelId = await toggle.getAttribute('aria-controls');
  assert.equal(panelId, 'pl-base-body');
  assert.equal(await page.locator(`#${panelId}`).isHidden(), true);
  assert.equal(await page.locator('.pl-payroll-detail').isHidden(), true,
    'detalhe do empregador fica dentro da expansão da base');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator(`#${panelId}`).isVisible(), true);

  const body = plain(await page.locator('#pl-base-body').innerText());
  assert.match(body, /Como a base é formada/);
  assert.match(body, /Salário líquido creditado na conta[\s\S]*R\$ 6\.000,00/);
  assert.match(body, /Descontos já incluídos na base[\s\S]*\+\s?R\$ 1\.000,00/);
  assert.match(body, /Demais receitas[\s\S]*\+\s?R\$ 5\.000,00/);
  assert.equal(await page.locator('.pl-score .pl-payroll-employer').count(), 0,
    'empregador fica fora da tabela de pilares');
  assert.equal(await page.locator('.pl-payroll-detail').isVisible(), true,
    'FGTS e contrapartida aparecem na expansão da base');
  assert.match(plain(await page.locator('.pl-payroll-detail').innerText()), /FGTS R\$ 600,00/);
  assert.match(plain(await page.locator('.pl-payroll-detail').innerText()), /contrapartida R\$ 200,00/);

  // A expansão sobrevive à revalidação do MESMO mês e recolhe ao trocar de mês.
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__pushPlanoUpdate({ ...w.__planoPayload });
  });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await assertNoOverflow(page, { label: 'plano base formada' });
  await page.close();
});

test('PLANO: cálculo abre por teclado e persiste no refresh do mesmo mês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, basePayload());

  const toggle = page.locator('.pl-base-toggle');
  await toggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#pl-base-body').isVisible(), true);
  await page.keyboard.press(' ');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press(' ');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');

  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__pushPlanoUpdate({ ...w.__planoPayload });
  });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true',
    'revalidação do mesmo mês preserva o cálculo aberto');
  await page.close();
});

test('PLANO: composição do pilar fica junto do valor, com sinal explícito e sem invadir Situação', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = basePayload();
  data.investimento = { ...data.investimento, budgetNet: -28777, payroll: 593351, spent: 564574, netContribution: 564574 };
  data.pillars.investment = { ...data.pillars.investment, amount: 564574, pct: 47 };
  data.pillars.fixed = { ...data.pillars.fixed, ok: false, state: 'fail' };
  await renderPlano(page, data);

  const investment = page.locator('.pl-score-row').filter({ hasText: 'Investimentos' });
  const value = plain(await investment.locator('.pl-score-value').innerText());
  assert.match(value, /R\$ 5\.645,74/);
  await investment.locator('.pl-score-toggle').click();
  const parts = plain(await investment.locator('.pl-parts-panel').innerText());
  assert.match(parts, /R\$ 5\.933,51/);
  assert.match(parts, /−\s?R\$ 287,77/);
  assert.doesNotMatch(parts, /\+\s?R\$ 287,77/);

  const status = plain(await investment.locator('.pl-score-status').innerText());
  assert.doesNotMatch(status, /Previdência|Fluxo externo|da folha/,
    'Situação carrega só o veredito');
  const fixedRow = page.locator('.pl-score-row').filter({ hasText: 'Fixos' });
  assert.equal(await fixedRow.locator('button').count(), 0, 'Fixos não tem detalhe');
  const fixedStatus = plain(await page.locator('.pl-score-row').filter({ hasText: 'Fixos' })
    .locator('.pl-score-status').innerText());
  assert.match(fixedStatus, /R\$\s*[\d.]+,\d{2}\s+(acima|abaixo)/,
    'Situação fica no valor + direção, sem repetir a regra do teto');
  assert.doesNotMatch(fixedStatus, /teto do pilar|composição|Previdência/i,
    'o excesso do pilar não pode ser confundido com o da composição nem com o da categoria');
  await page.close();
});

test('PLANO: payload com receitas extraordinárias não cria cartão anual e mantém os demais blocos', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderPlano(page, withExtraordinary(basePayload()));

  assert.equal(await page.locator('#pl-extra, .pl-extra, [id^="pl-extra"]').count(), 0,
    'o cartão anual de extraordinárias não pode ser renderizado');
  const body = plain(await page.locator('#pl-content').innerText());
  assert.doesNotMatch(body, /Receita extraordinária|Total anual|Residual calculado|Ver detalhes/,
    'não pode sobrar título, total, residual ou controle do bloco removido');
  for (const id of ['pl-head', 'pl-base', 'pl-big4', 'pl-big4-body', 'pl-alerts', 'pl-cats', 'pl-b4h-chart']) {
    assert.equal(await page.locator(`#${id}`).count(), 1, `${id} sumiu com o payload de extraordinárias`);
  }
  await assertNoOverflow(page, { label: 'plano com extraordinárias no payload' });
  await page.close();
});

test('PLANO: configuração neutra vira linha discreta e configuração problemática continua visível', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = basePayload();
  data.overBudget = { total: 0, categories: [] };
  data.unplanned = { total: 0, zeroBudget: [], uncategorized: { count: 0, total: 0 } };
  data.classification = {
    ...data.classification,
    overlaps: [], unmatched: { fixed: [], guiltFree: [] },
    coverage: { ...data.classification.coverage, pct: 100 },
  };
  await renderPlano(page, data);

  const alerts = page.locator('#pl-alerts');
  assert.doesNotMatch(await alerts.innerText(), /O que ajustar/);
  assert.match(await alerts.innerText(), /100% classificado/);
  assert.equal(await alerts.locator('.pl-config-link').getAttribute('href'), '/configuracao#plano');
  assert.equal(await alerts.locator('.attn-list').count(), 0);

  // Configuração problemática NÃO desaparece com o bloco de alertas real.
  data.classification.configured = { ...data.classification.configured, fixed: false };
  await page.evaluate(fresh => {
    const w = /** @type {any} */ (window);
    w.__planoPayload = fresh;
    w.__pushPlanoUpdate({ ...fresh });
  }, data);
  assert.match(await alerts.innerText(), /O que ajustar/);
  assert.match(await alerts.innerText(), /Configuração do plano/);
  assert.equal(await alerts.locator('#configuration-banner').count(), 1);
  await page.close();
});

test('PLANO: categorias formam duas colunas no desktop e uma no telefone, com Outros separado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await renderPlano(desktop, basePayload(), { realCss: true });
  const structure = await desktop.evaluate(() => ({
    columns: document.querySelectorAll('.pl-cats-grid > .pl-cat-col').length,
    other: document.querySelectorAll('.pl-cats-other > .pl-cat-col').length,
    gridColumns: getComputedStyle(document.querySelector('.pl-cats-grid')).gridTemplateColumns.trim().split(/\s+/).length,
    surfaces: document.querySelectorAll('.pl-cat-col .cat-group-grid').length,
    groups: document.querySelectorAll('.pl-cats-grid .cat-group').length,
  }));
  // Seis grupos do orçamento mais o das despesas descontadas no holerite.
  assert.deepEqual(structure, { columns: 2, other: 1, gridColumns: 2, surfaces: 3, groups: 7 });
  await desktop.close();

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderPlano(mobile, basePayload(), { realCss: true });
  const oneColumn = await mobile.evaluate(() =>
    getComputedStyle(document.querySelector('.pl-cats-grid')).gridTemplateColumns.trim().split(/\s+/).length);
  assert.equal(oneColumn, 1);
  await assertNoOverflow(mobile, { label: 'plano categorias 390px' });
  await mobile.close();
});

test('PLANO: sem cartão de extraordinárias, a frase segue a evolução sem espaço órfão', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const { width, mobile } of [{ width: 1440, mobile: false }, { width: 390, mobile: true }]) {
    const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 1000 } });
    await renderPlano(page, withExtraordinary(basePayload()), { realCss: true });
    const m = await page.evaluate(() => {
      const chart = document.querySelector('#pl-b4h-chart');
      const quote = document.querySelector('#pl-quote-el');
      return {
        cards: document.querySelectorAll('#pl-extra, .pl-extra, .pl-extra-title').length,
        gap: quote.getBoundingClientRect().top - chart.getBoundingClientRect().bottom,
      };
    });
    assert.equal(m.cards, 0, 'nenhum resquício do cartão anual');
    const expected = mobile ? 24 : 32;
    assert.ok(Math.abs(m.gap - expected) <= 1,
      `a frase deve ficar a ${expected}px da evolução, não a ${Math.round(m.gap)}px`);
    await assertNoOverflow(page, { label: `plano sem extraordinárias ${width}px` });
    await page.close();
  }
});

test('PLANO: os quatro pilares mostram o valor no telefone, inclusive sem composição', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const data = basePayload();
  data.pillars.guiltFree = { ...data.pillars.guiltFree, amount: 230000, pct: 19 };
  data.pillars.savings = { ...data.pillars.savings, amount: -50000, pct: -4 };
  await renderPlano(page, data, { realCss: true });

  const amounts = await page.evaluate(() => [...document.querySelectorAll('.pl-score-row')].map(row => {
    const amount = row.querySelector('.pl-score-amount');
    const box = amount.getBoundingClientRect();
    return {
      pillar: row.getAttribute('data-pillar'),
      text: amount.textContent.trim(),
      width: box.width,
      height: box.height,
      visible: getComputedStyle(amount).display !== 'none',
    };
  }));
  assert.equal(amounts.length, 4);
  for (const item of amounts) {
    assert.ok(item.visible && item.width > 0 && item.height > 0,
      `${item.pillar} precisa mostrar o montante, não só o percentual`);
    assert.match(item.text, /R\$/);
  }
  assert.match(amounts.find(item => item.pillar === 'guiltFree').text, /2\.300,00/);
  assert.match(amounts.find(item => item.pillar === 'savings').text, /−\s?R\$\s?500,00/);
  await page.close();
});

test('PLANO: composição do pilar expande em largura suficiente e preserva a expansão', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const data = basePayload();
  data.investimento = { ...data.investimento, budgetNet: -28777, payroll: 593351, spent: 564574, netContribution: 564574 };
  data.pillars.investment = { ...data.pillars.investment, amount: 564574, pct: 47 };
  await renderPlano(page, data, { realCss: true });

  const row = page.locator('.pl-score-row').filter({ hasText: 'Investimentos' });
  const value = row.locator('.pl-score-value');
  assert.match(plain(await value.innerText()), /R\$ 5\.645,74/);
  assert.match(plain(await row.locator('.pl-score-status').innerText()), /Alvo (atingido|alcançado)|Atingiu/i);
  assert.doesNotMatch(plain(await row.locator('.pl-score-status').innerText()), /previdência|fluxo externo/i);
  assert.equal(await row.locator('.pl-parts-desktop').count(), 0,
    'composição não pode ser quatro linhas espremidas na coluna Valor');

  const panel = row.locator('.pl-parts-panel');
  assert.equal(await panel.isHidden(), true);
  const toggle = row.locator('.pl-score-toggle');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await panel.isVisible(), true);
  const widths = await page.evaluate(() => {
    const r = [...document.querySelectorAll('.pl-score-row')].find(el => el.getAttribute('data-pillar') === 'investment');
    return { panel: r.querySelector('.pl-parts-panel').getBoundingClientRect().width,
      value: r.querySelector('.pl-score-value').getBoundingClientRect().width };
  });
  assert.ok(widths.panel > widths.value, `painel ${widths.panel}px precisa de mais largura que a coluna ${widths.value}px`);
  assert.match(plain(await panel.innerText()), /R\$ 5\.933,51/);
  assert.match(plain(await panel.innerText()), /−\s?R\$ 287,77/);

  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__pushPlanoUpdate({ ...w.__planoPayload });
  });
  assert.equal(await row.locator('.pl-parts-panel').isVisible(), true,
    'revalidação do mesmo mês não fecha a composição aberta');
  await page.close();
});

test('PLANO: empregador mora na expansão da base e não afasta os pilares no telefone', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderPlano(page, basePayload(), { realCss: true });

  const height = await page.locator('#pl-base').evaluate(node => node.getBoundingClientRect().height);
  assert.equal(Math.round(height), 0, `painel recolhido não pode ocupar altura (${height}px)`);
  assert.equal(await page.locator('.pl-payroll-detail').isHidden(), true);
  await page.locator('.pl-base-toggle').click();
  assert.equal(await page.locator('.pl-payroll-detail').isVisible(), true);
  assert.match(plain(await page.locator('.pl-payroll-detail').innerText()), /Empregador|FGTS|contrapartida/i);
  await assertNoOverflow(page, { label: 'plano base móvel compacta' });
  await page.close();
});

test('PLANO: mês parcial sem orçado nem agendamento não promete "maior entre" nem projeção', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const data = basePayload();
  data.income = {
    ...data.income,
    source: 'received-only', confidence: 'observed',
    scheduled: 0, remaining: 0, pillarBaseKind: 'projected',
    budgeted: 0,
  };
  await renderPlano(page, data);

  const head = plain(await page.locator('#pl-head').innerText());
  assert.doesNotMatch(head, /projetada/i, 'base recebida não se anuncia como projeção');
  const headTip = await page.locator('#pl-head [data-tooltip]').first().getAttribute('data-tooltip');
  assert.doesNotMatch(headTip || '', /maior entre|recebida \+ agendada/i);
  assert.match(headTip || '', /caiu na conta|entra na conta/i);

  await page.locator('.pl-base-toggle').click();
  const body = plain(await page.locator('#pl-base-body').innerText());
  assert.doesNotMatch(body, /maior entre|projeção/i,
    'não existe projeção nem comparação com orçado neste recorte');
  assert.match(body, /creditado na conta/i);
  assert.match(body, /Demais receitas/);
  await page.close();
});

test('PLANO: mediana não coloca recebido inelegível na composição e explica a base canônica', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const data = basePayload();
  data.income = {
    ...data.income,
    effective: 1_200_000, pillarBase: 1_000_000, pillarBaseKind: 'median',
    referenceBase: 1_000_000, referenceMonths: 6,
    received: 1_200_000, receivedRaw: 1_200_000,
    source: 'received-only', budgeted: 0, scheduled: 0, remaining: 0,
    payroll: { state: 'none' },
  };
  data.payroll = { state: 'none', employer: 0 };
  await renderPlano(page, data, { realCss: true });

  assert.match(plain(await page.locator('#pl-head .phead-val').innerText()), /R\$ 10\.000,00/);
  await page.locator('.pl-base-toggle').click();
  const body = plain(await page.locator('#pl-base-body').innerText());
  assert.match(body, /Mediana dos últimos 6 meses fechados[\s\S]*R\$ 10\.000,00/);
  assert.doesNotMatch(body, /Receita conhecida deste mês/,
    'recebido sozinho não entra na composição da base');
  const note = plain(await page.locator('.pl-base-note').innerText());
  assert.match(note, /R\$ 12\.000,00/);
  assert.match(note, /fora da comparação/i);
  assert.doesNotMatch(note, /maior entre/i);
  const warning = plain(await page.locator('.pl-payroll-note--none').innerText());
  assert.match(warning, /^Sem holerite disponível neste mês\.$/,
    'o aviso só informa a ausência do holerite');
  assert.doesNotMatch(warning, /vale o que caiu/i,
    'o aviso não promete que vale a receita recebida');
  assert.equal(await page.locator('.pl-base-row').count(), 1);
  await assertNoOverflow(page, { label: 'plano mediana sem receita elegível' });
  await page.close();
});

test('PLANO: futuro não traz cartão de extraordinárias e base sem holerite não inventa parcelas', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const future = await browser.newPage();
  await renderPlano(future, JSON.parse(JSON.stringify(fixtures.futureMonths['2026-07'].plano)), { month: '2026-07' });
  assert.equal(await future.locator('#pl-extra').count(), 0);
  await future.locator('.pl-base-toggle').click();
  const futureBody = plain(await future.locator('#pl-base-body').innerText());
  assert.match(futureBody, /Receita orçada|orçado/i);
  assert.doesNotMatch(futureBody, /Salário líquido creditado na conta|Descontos já incluídos na base/);
  await future.close();

  const page = await browser.newPage();
  const data = JSON.parse(JSON.stringify(fixtures.plano));
  data.income = { ...data.income, pillarBase: data.income.effective, pillarBaseKind: 'received',
    payroll: { state: 'none' } };
  data.payroll = { state: 'none', employer: 0 };
  await renderPlano(page, data);
  await page.locator('.pl-base-toggle').click();
  const body = plain(await page.locator('#pl-base-body').innerText());
  assert.match(body, /Receita recebida|Recebido no mês/i);
  assert.doesNotMatch(body, /Salário líquido creditado na conta|Descontos já incluídos na base/);
  assert.match(body, /Sem holerite/i);
  assert.equal(await page.locator('.pl-payroll-employer').count(), 0);
  await page.close();
});

test('PLANO: a barra é secundária, sem rótulo interno, e o texto fica na legenda e no tooltip', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await renderPlano(page, basePayload(), { realCss: true });

  const bar = await page.evaluate(() => {
    const track = document.querySelector('.pl-composition-track');
    const segment = track?.querySelector('.pl-composition-segment');
    return {
      height: track ? track.getBoundingClientRect().height : null,
      labels: track ? track.querySelectorAll('.pl-composition-seg-label').length : -1,
      text: track ? track.textContent.trim() : null,
      shadow: segment ? getComputedStyle(segment).textShadow : null,
      accessible: segment?.getAttribute('aria-label') || '',
    };
  });
  assert.ok(bar.height >= 12 && bar.height <= 16, `faixa mede ${bar.height}px`);
  assert.equal(bar.labels, 0, 'a barra não tem rótulo interno');
  assert.equal(bar.text, '', 'a barra não imprime nome nem percentual');
  assert.equal(bar.shadow, 'none', 'a faixa não usa text-shadow');
  assert.match(bar.accessible, /%, /);
  // O detalhe textual continua fora da barra, num alvo legível.
  assert.match(plain(await page.locator('.pl-composition-summary-list').innerText()), /Outros/);
  await page.close();
});
