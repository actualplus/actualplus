'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const { launchShared } = require('./_browser-pool.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { _loadDashboard } = require('./_dashboard-harness');

// No UTC já é dia 12; o calendário local ainda é dia 11.
const NOW = '2026-07-12T01:30:00Z';
const transactions = [
  ...Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, date: '2026-07-11',
    description: `Compra <${i}>`, accountName: i === 1 ? 'Sem emoji' : i === 2 ? 'Nubank Roxinho' : '🏦 Conta & teste', groupName: 'Essenciais',
    categoryName: i === 1 ? 'Sem ícone' : '🛒 Mercado', amount: -12345, currency: 'BRL' })),
  { id: 'yesterday', date: '2026-07-10', description: 'Ontem', amount: -100 },
  { id: 'tomorrow', date: '2026-07-12', description: 'Amanhã', amount: -100 },
];

for (const engine of [chromium, webkit]) {
  test(`hoje e agenda: slots alinhados entre linhas e cards (${engine.name()})`, async t => {
    const rows = [
      { description: 'Compra', accountName: 'Nubank Roxinho', categoryName: '🛒 Mercado', amount: -100 },
      { description: 'Descrição longa para testar larguras diferentes', accountName: 'Sem emoji', categoryName: '🚗 Transporte', amount: 1234567 },
      { description: 'Sem categoria', accountName: '🏦 Conta & teste', amount: -98765 },
      { description: 'Sem ícones', amount: 2500 },
    ].map((row, i) => ({ ...row, id: `aligned-${i}`, date: '2026-07-11' }));
    for (const width of [320, 390, 430, 1440]) {
      const page = await _loadDashboard(t, { width, height: 900 }, payload => {
        payload.overdueSchedules = [];
        payload.upcoming = [];
        payload.todaySchedules = rows.map(row => ({ ...row, name: row.description,
          category: row.categoryName, status: 'pending' }));
      }, { now: NOW, transactions: rows, engine });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.locator('#dash-today .dash-today-row').first().waitFor();
      await page.locator('#dash-upcoming .sched-row').first().waitFor();
      const desktop = width === 1440;
      assert.equal(await page.locator('#dash-today .txn-acct-name').first().isVisible(), desktop,
        'nome da conta só no desktop; no telefone fica só o logo');
      const measures = await page.evaluate(() => {
        const box = el => {
          const r = el.getBoundingClientRect();
          return { x: r.x, center: r.x + r.width / 2, right: r.right, width: r.width };
        };
        return [...document.querySelectorAll('#dash-today .dash-today-row, #dash-upcoming .sched-row')].map(row => {
          const today = row.classList.contains('dash-today-row');
          const account = row.querySelector('.txn-acct, .sched-acct');
          const category = row.querySelector('.dash-today-category, .sched-ico');
          const logo = account && account.querySelector('.acct-logo');
          const icon = category && (category.matches('[role="img"]') ? category : category.querySelector('[role="img"]'));
          const glyph = document.createRange();
          if (icon) glyph.selectNode(icon.firstChild);
          const date = row.querySelector(today ? '.dash-today-date' : '.sched-date');
          const text = row.querySelector(today ? '.dash-today-text' : '.sched-name');
          const meta = row.querySelector(today ? '.dash-today-meta' : '.sched-meta');
          const amount = today ? row.querySelector(':scope > .prv') : row.querySelector('.sched-val');
          return { account: account ? box(account) : null, category: category ? box(category) : null,
            logo: logo ? box(logo) : null, glyph: icon ? box(glyph) : null,
            date: box(date), text: box(text), meta: box(meta), amount: box(amount),
            overflow: row.scrollWidth - row.clientWidth };
        });
      });
      assert.equal(measures.length, 8);
      if (desktop) {
        const reference = measures[0];
        for (const m of measures) {
          for (const slot of ['account', 'category']) {
            // Conta ausente deixa a coluna vazia; as demais linhas têm de alinhar.
            if (!m[slot]) continue;
            assert.ok(Math.abs(m[slot].x - reference[slot].x) <= 1,
              `${width}px: ${slot} fora da coluna de Últimas transações`);
          }
          assert.ok(Math.abs(m.amount.right - reference.amount.right) <= 1,
            `${width}px: valor fora da coluna de Últimas transações`);
        }
      }
      if (!desktop) {
        // Telefone: uma faixa só — Data · Descrição · conta+categoria · Valor.
        // A descrição alinha entre os dois cards; os ícones ficam entre ela e o
        // valor (o card da agenda é 8px mais largo por causa do trilho de
        // seleção, então a coluna dos ícones acompanha a largura de cada lista).
        const reference = measures[0];
        for (const m of measures) {
          for (const slot of ['date', 'text']) {
            assert.ok(Math.abs(m[slot].x - reference[slot].x) <= 1,
              `${width}px: ${slot} desalinhado: ${m[slot].x} / ${reference[slot].x}`);
          }
          if (m.meta.width > 0) {
            assert.ok(m.meta.x >= m.text.right - 1,
              `${width}px: ícones imediatamente após a descrição`);
            assert.ok(m.meta.right <= m.amount.x + 1,
              `${width}px: ícones antes do valor, sem sobreposição`);
          }
          assert.ok(Math.abs(m.amount.right - reference.amount.right) <= 1, 'valores alinhados à direita');
          assert.ok(m.overflow <= 1, 'linha sem overflow');
        }
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const agenda = page.locator('#dash-upcoming .sched-row').first();
      await agenda.locator('.sched-select').click();
      assert.equal(await agenda.locator('.sched-select').getAttribute('aria-pressed'), 'true');
      assert.equal(await agenda.locator('.sched-skip').isVisible(), desktop);
      if (process.env.DASHBOARD_QA_DIR) {
        await page.locator('#dash-today').scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.DASHBOARD_QA_DIR}/slots-${engine.name()}-${width}.png`, fullPage: true });
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  });

  test(`hoje: linha USD fora do orçamento mostra bandeira, favorecido e selo (${engine.name()})`, async t => {
    const usd = { id: 'usd-off', date: '2026-07-11', description: '', payeeName: 'Wise',
      accountName: 'Wise USD', currency: 'USD', offBudget: true, amount: -2500 };
    for (const width of [390, 1440]) {
      const page = await _loadDashboard(t, { width, height: 900 }, p => { p.recentTxns = []; },
        { now: NOW, transactions: [usd], engine });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const row = page.locator('#dash-today .dash-today-row').first();
      await row.waitFor();
      assert.equal(await row.locator('.dash-today-text').textContent(), 'Wise');
      const flag = row.locator('.dash-today-category [role="img"]');
      assert.equal(await flag.textContent(), '🇺🇸');
      assert.equal(await flag.getAttribute('data-tooltip'), 'Conta em dólar (USD)');
      assert.match(await row.locator('.prv').textContent(), /US\$|\$/);
      const scope = row.locator('.trx-scope--off');
      assert.equal(await scope.count(), 1);
      assert.equal(await scope.isVisible(), width === 1440);
      assert.equal(await row.locator('.trx-scope', { hasText: 'USD' }).count(), 0);
      if (process.env.DASHBOARD_QA_DIR) {
        await page.locator('#dash-today').scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.DASHBOARD_QA_DIR}/usd-${engine.name()}-${width}.png`, fullPage: true });
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  });

  test(`hoje: origem completa, calendário local e expansão acessível (${engine.name()})`, async t => {
    for (const locale of ['pt-BR', 'en']) for (const width of [320, 390, 768, 844, 1440, 1487]) {
      const page = await _loadDashboard(t, { width, height: 900 }, p => { p.recentTxns = []; },
        { now: NOW, transactions, engine, locale });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const card = page.locator('#dash-today');
      await card.getByRole('heading', { name: locale === 'en' ? 'Recent transactions' : 'Últimas transações' }).waitFor();
      await card.locator('.dash-today-row').first().waitFor();
      assert.equal(await card.locator('.dash-today-row:visible').count(), 25,
        'todas as de hoje, sem limite');
      assert.doesNotMatch(await card.innerText(), /Ontem|Amanhã/);
      assert.equal(await card.locator('a.upc-link').getAttribute('href'), '/transacoes');
      const first = card.locator('.dash-today-row').first();
      const desktop = await page.locator('.dash-inner').evaluate(el => el.clientWidth >= 760);
      // Desktop: colunas próprias. Telefone: conta + categoria na mesma linha da descrição.
      const accountOf = (/** @type {any} */ row) => row.locator('.dash-today-meta .txn-acct');
      assert.equal(await first.locator('.dash-today-group').count(), 0, 'sem coluna Grupo');
      assert.equal(await first.locator('.ico-txt').first().isVisible(), desktop);
      assert.equal(await card.locator('.dash-today-columns').count(), 0,
        'o card não tem mais a linha de rótulos das colunas');
      assert.equal(await first.locator('.dash-today-meta-cat').count(), 0,
        'a faixa não guarda mais o texto da categoria');
      const firstAccount = accountOf(first);
      assert.equal(await firstAccount.getAttribute('data-tooltip'), '🏦 Conta & teste');
      if (desktop) {
        assert.equal(await first.locator('.dash-today-meta .txn-acct').innerText(), '🏦 Conta & teste');
        assert.equal(await first.locator('.dash-today-category').innerText(), '🛒 Mercado');
        assert.equal(await first.getByRole('img', { name: '🛒 Mercado' }).count(), 1);
      } else {
        assert.equal(await firstAccount.locator('.txn-acct-name').isVisible(), false);
        assert.equal(await first.locator('.dash-today-category .ico-txt').isVisible(), false);
        assert.equal(await first.getByRole('img', { name: '🛒 Mercado' }).count(), 1,
          'categoria vira emoji com o nome no nome acessível');
        assert.doesNotMatch(await first.locator('.dash-today-meta').innerText(), /Conta & teste|Mercado/,
          'a faixa do telefone não mostra nome de conta nem de categoria');
        assert.match(await first.locator('.dash-today-meta').innerText(), /🛒/);
      }
      const plain = card.locator('.dash-today-row').nth(1);
      const account = accountOf(plain);
      assert.equal(await account.locator('.acct-logo svg').isVisible(), true, 'fallback local sem emoji');
      assert.equal(await account.locator('.txn-acct-name').isVisible(), desktop);
      assert.equal(await account.getAttribute('data-tooltip'), 'Sem emoji');
      // Categoria sem emoji: no desktop o nome por extenso; no telefone o badge
      // inteiro some, sem deixar a inicial solta ao lado do logo.
      assert.equal(await plain.locator('.cat-initial-glyph').isVisible(), false,
        'a inicial nunca aparece sozinha');
      assert.equal(await plain.locator('.cat-initial').isVisible(), desktop,
        'o badge só ocupa espaço quando mostra o nome por extenso');
      assert.equal(await plain.locator('.dash-today-category [role="img"]').getAttribute('aria-label'), 'Sem ícone');
      if (desktop) {
        assert.equal(await plain.locator('.dash-today-category').innerText(), 'Sem ícone');
      } else {
        assert.equal(await plain.locator('.dash-today-category .ico-txt').isVisible(), false);
        assert.equal((await plain.locator('.dash-today-meta').innerText()).trim(), '');
      }
      const bank = accountOf(card.locator('.dash-today-row').nth(2));
      assert.equal(await bank.locator('.acct-logo img').isVisible(), true, 'logo bancário sem emoji');
      // `loading="lazy"`: a imagem pode aparecer antes de terminar o fetch. Espera
      // limitada (5 s) só pelo carregamento — o logo continua sendo exigido.
      await bank.locator('img').evaluate(async img => {
        if (!(img instanceof HTMLImageElement)) return;
        for (let i = 0; i < 50 && !img.complete; i++) await new Promise(resolve => setTimeout(resolve, 100));
      });
      assert.equal(await bank.locator('img').evaluate(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0), true, 'logo bancário carregado');
      assert.equal(await bank.locator('.txn-acct-name').isVisible(), desktop);
      assert.equal(await bank.innerText(), desktop ? 'Nubank Roxinho' : '');
      assert.equal(await bank.getAttribute('data-tooltip'), 'Nubank Roxinho');
      assert.equal(await first.locator('.dash-today-text').innerText(), 'Compra <0>');
      assert.match(await first.locator('.dash-today-date').innerText(), /^(\d{2}\/\d{2}|[A-Z][a-z]{2} \d{1,2})$/, 'a linha mostra a data');
      const order = await page.evaluate(() => {
        const today = document.getElementById('dash-today');
        const agenda = document.getElementById('dash-upcoming');
        return { last: agenda === agenda.parentElement.lastElementChild,
          dom: !!(today.compareDocumentPosition(agenda) & Node.DOCUMENT_POSITION_FOLLOWING),
          visual: today.getBoundingClientRect().bottom <= agenda.getBoundingClientRect().top };
      });
      assert.deepEqual(order, { last: true, dom: true, visual: true });
      if (process.env.DASHBOARD_QA_DIR && locale === 'pt-BR' && [390, 1440].includes(width)) {
        await card.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.DASHBOARD_QA_DIR}/${engine.name()}-${width}.png`, fullPage: true });
      }
      // Sem limite para hoje: não há "mostrar mais" no mês em andamento.
      assert.equal(await card.locator('summary').count(), 0, 'sem expansor no mês em andamento');
      assert.equal(await card.locator('.dash-today-row:visible').count(), 25,
        'todas as de hoje, sem limite');
      assert.equal(await card.locator('img').count(), 1, 'somente o logo bancário, sem HTML injetado');
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (width === 390) {
        const { violations } = await new AxeBuilder({ page }).include('#dash-today').analyze();
        assert.deepEqual(violations.map(v => v.id), []);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  });

  test(`recentes: 8 transações hoje aparecem todas, sem dias anteriores (${engine.name()})`, async t => {
    const oito = [
      ...Array.from({ length: 8 }, (_, i) => ({ id: `h${i}`, date: '2026-07-11', description: `Hoje ${i + 1}`, amount: -100 })),
      { id: 'a1', date: '2026-07-10', description: 'Ontem 1', amount: -400 },
    ];
    for (const width of [390, 1440]) {
      const page = await _loadDashboard(t, { width, height: 900 }, () => {},
        { now: NOW, engine, transactions: oito });
      const card = page.locator('#dash-today');
      await card.locator('.dash-today-row').first().waitFor();
      assert.equal(await card.locator('.dash-today-row:visible').count(), 8);
      assert.doesNotMatch(await card.innerText(), /Ontem/);
      await page.close();
    }
  });

  test(`recentes: todas as de hoje e complemento de dias anteriores até 5 (${engine.name()})`, async t => {
    const recentes = [
      { id: 'h1', date: '2026-07-11', description: 'Hoje 1', amount: -100 },
      { id: 'h2', date: '2026-07-11', description: 'Hoje 2', amount: -200 },
      { id: 'h3', date: '2026-07-11', description: 'Hoje 3', amount: -300 },
      { id: 'a1', date: '2026-07-10', description: 'Ontem 1', amount: -400 },
      { id: 'a2', date: '2026-07-10', description: 'Ontem 2', amount: -500 },
      { id: 'a3', date: '2026-07-10', description: 'Ontem 3', amount: -600 },
      { id: 'f1', date: '2026-07-12', description: 'Amanhã', amount: -700 },
    ];
    const page = await _loadDashboard(t, { width: 390, height: 900 }, () => {},
      { now: NOW, engine, transactions: recentes });
    const card = page.locator('#dash-today');
    await card.locator('.dash-today-row').first().waitFor();
    const descricoes = await card.locator('.dash-today-text').allInnerTexts();
    assert.deepEqual(descricoes, ['Hoje 1', 'Hoje 2', 'Hoje 3', 'Ontem 1', 'Ontem 2'],
      'lista as 5 mais recentes por data, sem repetir e sem lançamento futuro');
    assert.equal(await card.locator('.dash-today-row:visible').count(), 5);
    assert.equal(await card.locator('summary').count(), 0, 'o recorte de 5 não tem "mostrar mais"');
    assert.equal(await card.locator('a.upc-link').getAttribute('href'), '/transacoes');
    await page.close();
  });

  test(`início do mês: recorte só do próprio mês, sem completar com o anterior (${engine.name()})`, async t => {
    // Junho cheio não pode preencher o card de julho: o recorte é o mês exibido.
    const anterior = Array.from({ length: 8 }, (_, i) => ({
      id: `jun-${i}`, date: '2026-06-28', description: `Junho ${i + 1}`, amount: -100,
    }));
    const zero = await _loadDashboard(t, { width: 390, height: 900 }, () => {},
      { now: '2026-07-01T12:00:00', engine, transactionsByMonth: { '2026-06': anterior } });
    const zeroCard = zero.locator('#dash-today');
    await zeroCard.getByText('Nenhuma transação neste mês.').waitFor();
    assert.equal(await zeroCard.locator('.dash-today-row').count(), 0,
      'sem transação no mês, mostra o vazio — nunca o mês anterior');
    await zero.close();

    const duas = [
      { id: 'jul-1', date: '2026-07-01', description: 'Aluguel', amount: -1000 },
      { id: 'jul-2', date: '2026-07-01', description: 'Café', amount: -500 },
    ];
    const page = await _loadDashboard(t, { width: 390, height: 900 }, () => {},
      { now: '2026-07-01T12:00:00', engine,
        transactionsByMonth: { '2026-06': anterior, '2026-07': duas } });
    const card = page.locator('#dash-today');
    await card.locator('.dash-today-row').first().waitFor();
    assert.deepEqual(await card.locator('.dash-today-text').allInnerTexts(), ['Aluguel', 'Café'],
      'com menos de cinco, mostra só as do mês, sem completar com junho');
    assert.equal(await card.locator('.dash-today-row').count(), 2);
    assert.equal(await card.locator('summary').count(), 0, 'sem expansor no recorte do mês');
    await page.close();
  });

  test(`hoje: vazio, transferências, splits e outro mês (${engine.name()})`, async t => {
    const empty = await _loadDashboard(t, { width: 390, height: 844 }, () => {},
      { now: NOW, transactions: [], engine });
    await empty.locator('#dash-today').getByText('Nenhuma transação neste mês.').waitFor();
    assert.equal(await empty.locator('#dash-today summary').count(), 0);
    assert.equal(await empty.locator('#dash-today a.upc-link').getAttribute('href'), '/transacoes');
    const page = await _loadDashboard(t, { width: 1440, height: 900 }, () => {}, { now: NOW, engine,
      transactions: [
        { id: 'transfer', date: '2026-07-11', description: 'Entre contas', accountName: 'Conta',
          transferAccount: 'Reserva', flowKind: 'interna', amount: -50000 },
        { id: 'child1', date: '2026-07-11', description: 'Split alimentação', accountName: 'Conta', amount: -2000 },
        { id: 'child2', date: '2026-07-11', description: 'Split transporte', accountName: 'Conta', amount: -3000 },
        { id: 'usd', date: '2026-07-11', description: 'Dólar', accountName: 'USD', amount: 12345, currency: 'USD' },
      ] });
    const card = page.locator('#dash-today');
    await card.locator('.dash-today-row').first().waitFor();
    assert.equal(await card.locator('.dash-today-row').count(), 4, 'preserva filhos retornados pela origem sem duplicar pai');
    const transfer = card.locator('.dash-today-row').filter({ hasText: 'Entre contas' });
    assert.match(await transfer.locator('.dash-today-category').innerText(), /^para Reserva$/);
    assert.equal(await transfer.locator('.dash-today-text').innerText(), 'Entre contas');
    assert.equal(await transfer.locator('.val-out, .val-pos').count(), 0);
    assert.match(await card.innerText(), /−R\$\s*500,00/);
    assert.match(await card.innerText(), /\+US\$\s*123,45/);
    await page.locator('#dash-nav-mount .month-btn').first().click();
    await page.waitForFunction(() => document.querySelector('#dash-content').getAttribute('data-scope') === 'past');
    // Mês encerrado: o card passa a listar os lançamentos DO MÊS (aqui, nenhum).
    await card.getByText('Nenhum lançamento neste mês.').waitFor();
    assert.match(await card.locator('h2').innerText(), /lançamentos de/i);
    await page.locator('#dash-nav-mount .month-btn').nth(1).click();
    await card.waitFor({ state: 'visible' });
    await card.locator('.dash-today-row').first().waitFor();
    assert.equal(await card.locator('.dash-today-row').count(), 4);
  });
}

test('hoje: transferência mostra ícone e "de/para <conta>" na categoria, sem coluna Grupo', async t => {
  const rows = [
    { id: 'tr-out', date: '2026-07-11', description: 'Aporte', accountName: 'Nubank Roxinho', transferAccount: 'Poupança',
      amount: -50000, currency: 'BRL', groupName: 'Essenciais' },
    { id: 'tr-in', date: '2026-07-11', description: 'Resgate', accountName: 'Poupança', transferAccount: 'Nubank Roxinho',
      amount: 50000, currency: 'BRL', groupName: 'Essenciais' },
    { id: 'plain', date: '2026-07-11', description: 'Compra', accountName: 'Nubank Roxinho', categoryName: '🛒 Mercado',
      amount: -1000, currency: 'BRL', groupName: 'Essenciais' },
  ];
  for (const width of [390, 1440]) {
    const page = await _loadDashboard(t, { width, height: 900 }, p => { p.recentTxns = []; },
      { now: NOW, transactions: rows });
    const card = page.locator('#dash-today');
    await card.locator('.dash-today-row').first().waitFor();
    const desktop = width === 1440;
    assert.equal(await card.locator('.dash-today-group').count(), 0);
    assert.equal(await card.locator('.dash-list-head-group').count(), 0);
    const saida = card.locator('.dash-today-row').filter({ hasText: 'Aporte' });
    const entrada = card.locator('.dash-today-row').filter({ hasText: 'Resgate' });
    assert.equal(await saida.locator('.dash-today-category .txn-transfer svg').count(), 1);
    assert.equal(await saida.locator('.dash-today-category .ico-txt').innerText(), 'para Poupança');
    assert.equal(await entrada.locator('.dash-today-category .ico-txt').innerText(), 'de Nubank Roxinho');
    assert.equal(await saida.locator('.dash-today-category .ico-txt').isVisible(), desktop);
    assert.equal(await saida.locator('.dash-today-category .txn-transfer').getAttribute('data-tooltip'), 'para Poupança');
    assert.equal(await saida.locator('.dash-today-category .txn-transfer').isVisible(), true);
    await saida.locator('.dash-today-category .txn-transfer').hover();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#js-tooltip').isVisible(), !desktop, `${width}: tooltip só quando o rótulo não está inteiro visível`);
    assert.equal(await card.locator('.dash-today-row').filter({ hasText: 'Compra' })
      .locator('.txn-transfer').count(), 0);
    await page.close();
  }
});

test('hoje: transferência com nome de conta longo fica contida na coluna Categoria', async t => {
  const longName = 'Conta de Investimentos Muito Longa';
  const rows = [{ id: 'tr-long', date: '2026-07-11', description: 'Aporte', accountName: 'Nubank Roxinho',
    transferAccount: longName, amount: -50000, currency: 'BRL' }];
  for (const width of [390, 1440]) {
    const page = await _loadDashboard(t, { width, height: 900 }, p => { p.recentTxns = []; },
      { now: NOW, transactions: rows });
    const row = page.locator('#dash-today .dash-today-row').first();
    await row.waitFor();
    const m = await row.evaluate(el => {
      const rect = sel => el.querySelector(sel).getBoundingClientRect();
      const text = el.querySelector('.dash-today-category .ico-txt');
      return { cell: rect('.dash-today-category'), badge: rect('.txn-transfer'), amount: rect(':scope > .prv'),
        clipped: text.scrollWidth > text.clientWidth, overflow: getComputedStyle(text).textOverflow };
    });
    assert.ok(m.badge.right <= m.cell.right + 0.5, `${width}: badge contido na célula da categoria`);
    assert.ok(m.badge.right <= m.amount.left, `${width}: badge não sobrepõe o valor`);
    if (width === 1440) {
      assert.equal(m.clipped, true, 'texto truncado no desktop');
      assert.equal(m.overflow, 'ellipsis');
    }
    assert.equal(await row.locator('.txn-transfer').getAttribute('data-tooltip'), `para ${longName}`);
    await row.locator('.txn-transfer').hover();
    const tip = page.locator('#js-tooltip');
    if (width === 1440) {
      await tip.waitFor({ state: 'visible' });
      assert.equal((await tip.innerText()).trim(), `para ${longName}`, 'tooltip revela o rótulo cortado');
    }
    await page.close();
  }
});

// O servidor recorta "Últimas transações" pelo relógio DELE e devolve a data
// usada. O cliente não pode refazer o corte com o relógio do navegador: quando
// os dois estão em dias diferentes do mesmo mês, isso descartaria lançamentos
// que o servidor manteve.
test('hoje: recorte usa a data de referência do servidor, não o relógio do navegador', async t => {
  const serverToday = '2026-07-12';
  const serverMonth = serverToday.slice(0, 7);
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: serverMonth,
  }));
  payload.today = serverToday;
  payload.recentTxns = [];
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Sao_Paulo' });
  // O navegador ainda está em 11/07; o servidor já recortou por 12/07.
  await page.clock.setFixedTime('2026-07-11T12:00:00-03:00');
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));
  const row = (id, date, description) => ({
    id, date, description, amount: -100, currency: 'BRL', accountName: 'Conta',
  });
  await page.route('**/api/transacoes?*', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      ok: true, currentMonth: serverMonth, today: serverToday,
      transactions: [
        row('servidor', serverToday, 'Do dia do servidor'),
        row('anterior', '2026-07-10', 'Do dia anterior'),
      ],
    }),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-today .dash-today-row').first().waitFor();
  assert.match(await page.locator('#dash-today').innerText(), /Do dia do servidor/,
    'o lançamento do dia do servidor não pode sumir pelo relógio do navegador');
  assert.match(await page.locator('#dash-today').innerText(), /Do dia anterior/);
});
