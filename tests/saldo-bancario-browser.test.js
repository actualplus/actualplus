'use strict';
// @ts-check
require('./_setup');

/**
 * Saldo bancário por conta nos 60 dias da Projeção e o hero do Dashboard, no
 * shell real (servidor falso + CSS), em WebKit nas duas resoluções de
 * referência.
 *
 * O que este arquivo trava: a visão de caixa continua a padrão; a conta diz
 * quando fica negativa, o limite e a fatura sem conta pagadora; a soma leva a
 * fatura como linha, com o selo de estimada; receita atrasada não entra no
 * acumulado; o foco volta ao seletor recriado; o Dashboard mantém o saldo no
 * hero e não repete a linha no card Agendamentos, com e sem agendamentos; nada
 * vaza da largura; valor some no modo privacidade; axe sem violação.
 *
 * **Mobile roda em WebKit** (o app é usado só pelo iPhone). Sem o binário, o
 * caso se declara pulado em vez de falhar.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { AxeBuilder } = require('@axe-core/playwright');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const { assertNoOverflow } = require('./_web-harness.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { cashOutlook } = require('../web/liquidez-model.js');

const SCREENS = [
  { label: 'iPhone 14', viewport: IPHONE_VIEWPORT, mobile: true },
  { label: 'desktop', viewport: DESKTOP_VIEWPORT, mobile: false },
];
const NOW = new Date('2026-06-12T14:00:00');

// Conta Principal: 800 − 1.000 (aluguel, 15/06) = −200, antes do salário de 20/06.
// Soma das contas: 2.800 − 1.000 + 3.000 − 900 (fatura, 22/06) − 450 (22/07) = 3.450;
// o freelance atrasado (500) não entra.
const event = (id, name, date, amount, account, extra = {}) => ({
  id, kind: 'schedule', name, date, originalDueDate: date, amount, account, catId: null, category: null,
  group: null, scheduleId: id, overdue: false, transferAccount: null, peerId: null,
  sourceOffbudget: false, sourceClosed: false, sourceMissing: false, ...extra,
});
const ACCOUNT_CASH = {
  asOf: '2026-06-12', end: '2026-08-11',
  accounts: [
    { id: 'p1', name: 'Conta Principal', tipo: 'caixa', balance: 80000, limite: 50000 },
    { id: 'p2', name: 'Conta Secundária', tipo: 'caixa', balance: 200000, limite: null },
    { id: 'c1', name: 'Cartão Exemplo', tipo: 'cartao', balance: -90000, limite: null },
    { id: 'c2', name: 'Cartão Sem Fatura', tipo: 'cartao', balance: -10000, limite: null },
  ],
  events: [
    event('frila', 'Freelance', '2026-06-12', 50000, 'p2', { originalDueDate: '2026-06-05', overdue: true }),
    event('rent', 'Aluguel', '2026-06-15', -100000, 'p1', { category: 'Aluguel' }),
    event('sal', 'Salário', '2026-06-20', 300000, 'p1', { category: 'Salário' }),
  ],
  cardBills: [
    { cardId: 'c1', name: 'Cartão Exemplo', date: '2026-06-22', amount: 90000, estimated: false, cycle: 'closed',
      detail: null },
    // A conta da estimada: 100 já comprados, 150 em duas parcelas adiante, 200 de um agendamento.
    { cardId: 'c1', name: 'Cartão Exemplo', date: '2026-07-22', amount: 45000, estimated: true, cycle: 'open',
      detail: { state: 'open', start: '2026-06-13', end: '2026-07-12', posted: { count: 1, amount: 10000 },
        future: { count: 2, amount: 15000 }, scheduled: { count: 1, amount: 20000 },
        largest: { name: 'Assinatura Exemplo', amount: 20000 } } },
  ],
  // Ciclo aberto do cartão: a compra do cenário feita até 12/07 cai na fatura de 22/07.
  cardCycles: [{ cardId: 'c1', from: '2026-06-12', to: '2026-07-12', start: '2026-06-13', date: '2026-07-22' }],
  undatedCards: [{ id: 'c2', name: 'Cartão Sem Fatura' }],
  salary: { id: 'sal', name: 'Salário', date: '2026-06-20', overdue: false, originalDueDate: '2026-06-20' },
};
const FIXTURES = {
  ...fixtures,
  // Dívida PRICE sintética, sem agendamento identificado: o cenário dela é só o desembolso.
  forecast: { ...fixtures.forecast, accountCash: ACCOUNT_CASH, debts: [{ id: 'd1', name: 'Financiamento Exemplo',
    balance: 1000000, system: 'PRICE', monthlyRate: 0.01, installment: 88849, remaining: 12, indexed: false,
    payroll: false, scheduleId: null }] },
  horizonte: { ...fixtures.horizonte, cashOutlook: cashOutlook(ACCOUNT_CASH) },
};

/** @param {import('node:test').TestContext} t */
async function openBrowser(t) {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const server = createFakeServer(FIXTURES);
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  return { browser, port: /** @type {any} */ (server.address()).port };
}

/** Uma página nova por tela testada; o contexto é do chamador, que o fecha.
 * @param {import('playwright').BrowserContext} context @param {number} port
 * @param {string} path @param {string} ready */
async function openPage(context, port, path, ready) {
  const page = await context.newPage();
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: NOW });
  await page.goto(`http://127.0.0.1:${port}${path}`, { waitUntil: 'domcontentloaded' });
  await page.locator(ready).waitFor({ state: 'visible', timeout: 15000 });
  return { page, errors };
}

/** Texto sem NBSP, para comparar dinheiro sem depender do separador.
 * @param {import('playwright').Locator} locator */
const textOf = async locator => (await locator.innerText()).replace(/\s+/g, ' ');

/** Faixa vazia no pé do card Agendamentos: 0 quando o card fecha no último
 * conteúdo (descontados o padding, a borda e a margem própria do conteúdo). */
const trailingGap = page => page.locator('#dash-upcoming > .card').evaluate(card => {
  const style = getComputedStyle(card);
  const last = /** @type {Element} */ (card.lastElementChild);
  return Math.round(card.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom
    - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth)
    - parseFloat(getComputedStyle(last).marginBottom));
});

for (const screen of SCREENS) {
  test(`Saldo bancário: os 60 dias da Projeção e o hero do Dashboard (${screen.label})`, async t => {
    const opened = await openBrowser(t);
    if (!opened) return;
    const context = await opened.browser.newContext(
      { viewport: screen.viewport, hasTouch: screen.mobile, isMobile: screen.mobile });
    t.after(() => context.close());
    const { page, errors } = await openPage(context, opened.port, '/forecast', '#fc-cash-view');
    const section = page.locator('#fc-projecao');
    const control = page.locator('#fc-cash-view');

    // A seção abre no saldo bancário somado: é a visão que diz quando o dinheiro falta.
    assert.equal(await control.inputValue(), 'bancos');
    assert.equal(await section.locator('.rpt-title').textContent(), 'Saldo nos próximos 60 dias');
    const noteMeasure = await section.locator('.dtable-note').first().evaluate(el => {
      const parent = el.parentElement;
      const style = getComputedStyle(parent);
      return { width: el.getBoundingClientRect().width,
        available: parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
    });
    assert.ok(Math.abs(noteMeasure.width - noteMeasure.available) < 2,
      'a nota curta usa a largura do quadro, sem teto de prosa');
    // Select compacto: o que se lê é a opção escolhida, no tamanho do conteúdo; o
    // select nativo por cima mantém os 16px no telefone (abaixo disso o iOS dá zoom).
    const visao = async () => ({
      texto: await section.locator('.fc-prj-view .sel-text').innerText(),
      lido: await section.locator('.fc-prj-view .sel-text').evaluate(el => getComputedStyle(el).fontSize),
      campo: await control.evaluate(el => getComputedStyle(el).fontSize),
    });
    assert.deepEqual(await visao(), screen.mobile
      ? { texto: 'Saldo bancário · sem cartões', lido: '13px', campo: '16px' }
      : { texto: 'Saldo bancário · sem cartões', lido: '14px', campo: '14px' });
    assert.match(await textOf(section), /no mesmo dia, a receita entra antes da despesa/);
    assert.deepEqual(await control.locator('option').allInnerTexts(),
      ['Saldo bancário · sem cartões', 'Conta Principal', 'Conta Secundária', 'Caixa · com cartões']);

    // A visão de caixa diz o que soma e aponta para a que marca o limite.
    await control.selectOption('caixa');
    assert.equal((await visao()).texto, 'Caixa · com cartões');
    const caixa = await textOf(section);
    assert.match(caixa, /no mesmo dia, a receita entra antes da despesa/);
    assert.match(caixa, /Soma as contas do orçamento, com cartões: .* aparece na visão Saldo bancário\./);
    const explanation = section.locator('.text-prose');
    assert.equal(await explanation.count(), 1, 'a explicação longa da visão de caixa declara seu papel de prosa');
    assert.notEqual(await explanation.evaluate(el => getComputedStyle(el).maxWidth), 'none');

    await control.selectOption('p1');
    let text = await textOf(section);
    assert.match(text, /Fica negativo em 15\/06, com Aluguel\. Menor saldo: .R\$ 200,00 em 15\/06\./);
    assert.match(text, /Limite do cheque especial, fora do saldo: R\$ 500,00\./);
    assert.match(text, /Sem conta pagadora, fora desta conta: Fatura Cartão Exemplo · 22\/06 · R\$ 900,00; /);
    assert.match(text, /Fatura Cartão Exemplo · 22\/07 · R\$ 450,00 \(estimada\)/);
    assert.match(text, /Sem data de fatura conhecida, fora do saldo: Cartão Sem Fatura\./);
    assert.match(text, /Próximo salário em 20\/06\./);
    assert.equal(await section.locator('.dtable-row').count(), 2);
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'fc-cash-view',
      'o seletor é recriado a cada render e o foco volta para ele');

    await control.selectOption('p2');
    text = await textOf(section);
    assert.match(text, /Não fica negativo com os eventos conhecidos\. Menor saldo: \+R\$ 2\.000,00 hoje\./);
    const late = section.locator('.dtable-row.fc-prj-late');
    assert.equal(await late.count(), 1);
    assert.match(String(await late.getAttribute('data-tooltip')), /receita atrasada/);
    assert.match(await textOf(late), /\+R\$ 500,00.*\+R\$ 2\.000,00/s, 'o acumulado não soma a receita atrasada');
    const lateMoneyFonts = await late.locator('.num').evaluateAll(cells =>
      cells.map(cell => getComputedStyle(cell).fontSize));
    assert.equal(lateMoneyFonts[0], lateMoneyFonts[1],
      'o valor do crédito atrasado mantém o tamanho da coluna de acumulado');

    await control.selectOption('bancos');
    assert.equal((await visao()).texto, 'Saldo bancário · sem cartões', 'o texto à vista acompanha a escolha');
    text = await textOf(section);
    assert.match(text, /Não fica negativo com os eventos conhecidos\. Menor saldo: \+R\$ 1\.800,00 em 15\/06\./);
    assert.doesNotMatch(text, /Sem conta pagadora/);
    assert.equal(await section.locator('.dtable-row', { hasText: 'Fatura Cartão Exemplo' }).count(), 2);
    assert.equal(await section.locator('.fc-estimate-badge').count(), 1);
    // O selo explica o valor da linha em três blocos: a composição do ciclo
    // (as partes somam os R$ 450,00), o resultado (total e restante) e a nota
    // da maior compra.
    const estimateTip = async () => String(await section.locator('.fc-estimate-badge', { hasText: 'estimada' })
      .getAttribute('data-tooltip')).replace(/\u00a0/g, ' ');
    assert.deepEqual((await estimateTip()).split('\n\n'), [
      [
        'Ciclo de 13/06 a 12/07, ainda aberto',
        '1 compra até hoje: R$ 100,00',
        '2 lançamentos futuros: R$ 150,00',
        '1 agendamento no cartão: R$ 200,00',
      ].join('\n'),
      [
        'Fatura estimada: R$ 450,00',
        'Restante a pagar: R$ 450,00',
      ].join('\n'),
      'Maior: Assinatura Exemplo, R$ 200,00',
    ]);
    // A última linha fecha a conta do comentário: 3.450.
    assert.match(await textOf(section.locator('.dtable-row').last()), /\+R\$ 3\.450,00/);

    await assertNoOverflow(page, { label: `60 dias, ${screen.label}` });
    const box = await control.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= screen.viewport.width, 'seletor dentro da largura');
    if (screen.mobile) assert.ok(box && box.height >= 24, 'alvo de toque do seletor');

    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => document.body.classList.contains('privacy-mode'));
    assert.doesNotMatch(await textOf(section), /R\$ ?\d/, 'valor à vista com o modo privacidade ligado');
    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => !document.body.classList.contains('privacy-mode'));

    // Cenário: "Simular cenário" abre o painel, e cada mudança rege os 60 dias.
    const panel = page.locator('#fc-scenario');
    const cashView = page.locator('#fc-cash-view');
    assert.equal(await panel.isHidden(), true, 'sem cenário o painel não ocupa a página');
    await page.locator('#fc-cen-open').click();
    await panel.locator('[data-cen-form="event"]').click();
    const change = panel.locator('form[data-cen-type="event"]');
    await change.locator('select[name="event"]').selectOption('rent@2026-06-15');
    assert.deepEqual([await change.locator('input[name="date"]').inputValue(),
      await change.locator('input[name="amount"]').inputValue()], ['2026-06-15', '1000,00']);
    await change.locator('button[type="submit"]').click();
    assert.match(await textOf(change.locator('.fc-cen-error')), /Mude a data ou o valor/);
    await assertNoOverflow(page, { label: `painel do cenário, ${screen.label}` });
    const dateBox = await change.locator('input[name="date"]').boundingBox();
    const panelBox = await panel.boundingBox();
    assert.ok(dateBox && panelBox && dateBox.x >= panelBox.x && dateBox.x + dateBox.width <= panelBox.x + panelBox.width,
      'o campo de data cabe no painel');
    // O aluguel passa para depois do salário de 20/06: a Conta Principal deixa de ficar negativa.
    await change.locator('input[name="date"]').fill('2026-06-25');
    await change.locator('button[type="submit"]').click();
    assert.match(await textOf(panel), /Aluguel de 15\/06: passa para 25\/06/);
    await cashView.selectOption('p1');
    assert.match(await textOf(section), /Não fica negativo com os eventos conhecidos/);
    assert.equal(await section.locator('.fc-estimate-badge', { hasText: 'cenário' }).count(), 1);

    // Compra de R$ 1.000 em 3× no cartão: 333,34 entram na fatura de 22/07 (450 → 783,34).
    await panel.locator('[data-cen-form="extra"]').click();
    const purchase = panel.locator('form[data-cen-type="extra"]');
    await purchase.locator('button[type="submit"]').click();
    assert.match(await textOf(purchase.locator('.fc-cen-error')), /Dê um nome a esta compra/);
    await purchase.locator('input[name="name"]').fill('Geladeira');
    await purchase.locator('input[name="total"]').fill('1.000,00');
    await purchase.locator('input[name="date"]').fill('2026-06-20');
    await purchase.locator('input[name="count"]').fill('3');
    await purchase.locator('select[name="account"]').selectOption('c1');
    await purchase.locator('button[type="submit"]').click();
    text = await textOf(panel);
    assert.match(text, /Geladeira: R\$ 1\.000,00 em 3×, a primeira em 20\/06 · Cartão Exemplo/);
    assert.match(text, /1 parcela fica depois dos 60 dias · há fatura que vence depois dos 60 dias/);
    await cashView.selectOption('bancos');
    assert.match(await textOf(section.locator('.dtable-row', { hasText: 'Fatura Cartão Exemplo' }).last()),
      /R\$ 783,34/);
    // O que o cenário pôs na fatura aparece como parte própria, e a conta continua fechando.
    assert.match(await estimateTip(),
      /1 agendamento no cartão: R\$ 200,00\n\nFatura estimada: R\$ 783,34\nRestante a pagar: R\$ 783,34\n\nMaior: .*\nCenário: \+R\$ 333,34$/);
    assert.match(await textOf(page.locator('#fc-head')), /cenário/i);
    await assertNoOverflow(page, { label: `cenário ativo, ${screen.label}` });

    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => document.body.classList.contains('privacy-mode'));
    assert.doesNotMatch(await textOf(panel), /R\$ ?\d/, 'valor do cenário à vista com o modo privacidade ligado');
    await page.locator('#btn-privacy').click();
    await page.waitForFunction(() => !document.body.classList.contains('privacy-mode'));

    // Remover uma mudança devolve o foco ao painel; limpar restaura a base.
    await panel.locator('.fc-cen-x').first().click();
    assert.doesNotMatch(await textOf(panel), /Aluguel de 15\/06/);
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('#fc-scenario'))), true);
    const axeCen = await new AxeBuilder({ page }).include('#fc-scenario').include('.fc-toolbar')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    assert.deepEqual(axeCen.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' | ')}`), []);
    await page.locator('#fc-scenario-clear').click();
    assert.match(await textOf(section.locator('.dtable-row').last()), /\+R\$ 3\.450,00/);
    assert.doesNotMatch(await textOf(page.locator('#fc-head')), /cenário/i);

    // Amortizar R$ 2.000 em 13/06 pela Conta Principal: o saldo bancário (2.800) cai a 800 e
    // o aluguel de 15/06 o deixa negativo — conflito dito no painel, não recomendação.
    await panel.locator('[data-cen-form="debt"]').click();
    const debt = panel.locator('form[data-cen-type="debt"]');
    assert.equal(await debt.locator('[data-cen-only="payoff"]').isHidden(), true);
    await debt.locator('select[name="effect"]').selectOption('payoff');
    assert.equal(await debt.locator('[data-cen-only="payoff"]').isVisible(), true);
    await debt.locator('select[name="effect"]').selectOption('term');
    // O app não identificou a prestação desta dívida: o formulário deixa apontar o agendamento.
    assert.equal(await debt.locator('[data-cen-pick]').isVisible(), true);
    assert.deepEqual((await debt.locator('select[name="schedule"] option').allInnerTexts()).map(t => t.replace(/\u00a0/g, ' ')),
      // Um por agendamento de saída: o da visão de caixa (fixture geral) e o da visão por conta.
      ['Não está na lista (só o desembolso)', 'Aluguel · R$ 1.800,00', 'Aluguel · R$ 1.000,00']);
    await debt.locator('input[name="amount"]').fill('2.000,00');
    await debt.locator('input[name="date"]').fill('2026-06-13');
    await debt.locator('select[name="account"]').selectOption('p1');
    await debt.locator('button[type="submit"]').click();
    text = await textOf(panel);
    assert.match(text, /Financiamento Exemplo: amortização de R\$ 2\.000,00 em 13\/06, reduzindo o prazo · Conta Principal/);
    assert.match(text, /só o desembolso: o app não sabe qual agendamento é a prestação desta dívida, e nenhum foi apontado/);
    assert.match(text, /Com este cenário o saldo bancário fica negativo em 15\/06; sem ele, não fica/);
    assert.equal(await section.locator('.dtable-row', { hasText: 'Amortização · Financiamento Exemplo' }).count(), 1);
    await assertNoOverflow(page, { label: `amortização no cenário, ${screen.label}` });
    await page.locator('#fc-scenario-clear').click();

    const axe = await new AxeBuilder({ page }).include('#fc-projecao')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    assert.deepEqual(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' | ')}`), []);
    assert.deepEqual(errors, []);
    await page.close();

    // Dashboard: o saldo bancário até o salário vive na manchete da página; o
    // card Agendamentos não repete a linha. O horizonte que alimenta o hero e a
    // Projeção continua carregado.
    const dash = await openPage(context, opened.port, '/', '#dash-head .phead-val');
    await dash.page.locator('#dash-upcoming .sched-row').first().waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await dash.page.locator('#dash-cash-outlook, .sched-outlook').count(), 0,
      'Agendamentos não tem a linha secundária de saldo bancário');
    assert.doesNotMatch(await textOf(dash.page.locator('#dash-content')), /Menor saldo bancário/);
    const hero = await textOf(dash.page.locator('#dash-head'));
    assert.match(hero, /posso gastar hoje/i, 'a manchete de caixa continua na página');
    assert.match(hero, /R\$ 270,08/, 'a cota diária do hero é a mesma da folga até o salário');
    assert.match(hero, /até o salário · 20\/06/, 'o hero continua dizendo o horizonte do salário');
    assert.equal(await trailingGap(dash.page), 0, 'o card Agendamentos fecha no último conteúdo, sem faixa vazia');
    assert.deepEqual(dash.errors, []);

    // Sem agendamento nenhum o card cai no estado vazio — e também não sobra
    // encaixe nem lacuna para a linha removida.
    const emptyContext = await opened.browser.newContext(
      { viewport: screen.viewport, hasTouch: screen.mobile, isMobile: screen.mobile });
    t.after(() => emptyContext.close());
    const empty = await emptyContext.newPage();
    /** @type {string[]} */ const emptyErrors = [];
    empty.on('pageerror', error => emptyErrors.push(error.message));
    const emptyPayload = buildDashboardFixturePayload(fixtures.dashboard, {
      ...fixtures.dashboardExtras, upcoming: [], todaySchedules: [], overdueSchedules: [],
    }, { isCurrentMonth: true, currentMonth: '2026-06' });
    await empty.route('**/api/dashboard?*', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(emptyPayload),
    }));
    await empty.clock.install({ time: NOW });
    await empty.goto(`http://127.0.0.1:${opened.port}/`, { waitUntil: 'domcontentloaded' });
    await empty.locator('#dash-upcoming > .card').waitFor({ state: 'visible', timeout: 15000 });
    assert.match(await textOf(empty.locator('#dash-upcoming')), /Sem agendamentos pendentes neste mês\./);
    assert.equal(await empty.locator('#dash-upcoming .sched-row').count(), 0);
    assert.equal(await empty.locator('#dash-cash-outlook, .sched-outlook').count(), 0);
    assert.doesNotMatch(await textOf(empty.locator('#dash-content')), /Menor saldo bancário/);
    assert.match(await textOf(empty.locator('#dash-head')), /posso gastar hoje[\s\S]*até o salário · 20\/06/i,
      'o hero permanece com e sem agendamentos');
    assert.equal(await trailingGap(empty), 0, 'o estado vazio fecha no próprio conteúdo');
    assert.deepEqual(emptyErrors, []);
    await empty.close();

    // Checagem de atualização do service worker interrompida (servidor fora, navegação no
    // meio) não pode virar erro de página. O 1º pedido de /sw.js é o registro; o 2º, a checagem.
    const fresh = await opened.browser.newContext({ viewport: screen.viewport });
    t.after(() => fresh.close());
    let swRequests = 0;
    await fresh.route('**/sw.js', route => (++swRequests === 1 ? route.continue() : route.abort()));
    const reloaded = await openPage(fresh, opened.port, '/', '#dash-mes-resumo .dash-summary');
    for (let tries = 0; tries < 50 && swRequests < 2; tries++) await reloaded.page.waitForTimeout(100);
    await reloaded.page.waitForTimeout(300);
    assert.ok(swRequests >= 2, 'a checagem de atualização foi pedida e interrompida');
    assert.deepEqual(reloaded.errors, []);
  });
}
