'use strict';
// Página /holerite: abre só com o essencial (cartão do mês e cascata), seções recolhíveis com o estado lembrado,
// raio-x como alternância da cascata, conta do crédito na conferência, bruto/descontos/líquido separados e
// rubrica sem código na linha. Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs, installMonthNav, loadWebScripts } = require('./_web-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

const R = (codigo, descricao, tipo, block, valor, extra = {}) =>
  ({ codigo, descricao, referencia: null, tipo, natureza: block, block, valor, ...extra });
const section = (tipo, rubricas, gross, net) => ({
  tipo, parcela: null, gross, net, grossItems: [], grossChanges: [], changes: [], rubricas,
  blocks: [{ key: 'imposto', value: 612000, pct: 612000 / gross, items: [{ codigo: '2010', descricao: 'IRRF', valor: 612000 }], changes: [] }],
});
const OCTOBER = () => section('mensal', [
  R('0001', 'Salário base', 'vencimento', 'provento', 2200000, { referencia: '30,00' }),
  R('0310', 'Gratificação de função', 'vencimento', 'provento', 480000),
  R('MC20', 'Reav. adiantamento', 'vencimento', 'compensacao', 150000),
  R('2010', 'IRRF', 'desconto', 'imposto', 612000),
  R('2600', 'Previdência complementar', 'desconto', 'previdencia', 242400),
  R('3100', 'Empréstimo consignado', 'desconto', 'consignado', 315000),
  R('MC22', 'Adiantamento de férias', 'desconto', 'compensacao', 150000),
], 2680000, 1510600);
const PLR = () => section('plr', [
  R('0900', 'Participação nos resultados', 'vencimento', 'provento', 1000000),
  R('1900', 'IRRF s/ PR', 'desconto', 'imposto', 150000),
], 1000000, 850000);
const SEPTEMBER = () => section('mensal', [
  R('0001', 'Salário base', 'vencimento', 'provento', 2000000),
  R('2010', 'IRRF', 'desconto', 'imposto', 500000),
], 2000000, 1500000);
// Duas rubricas do mesmo holerite com a mesma descrição: o código desempata.
const REPEATED = () => section('mensal', [
  R('0001', 'Salário base', 'vencimento', 'provento', 2000000),
  R('MC03', 'Férias', 'vencimento', 'provento', 300000),
  R('0500', 'Férias', 'vencimento', 'provento', 200000),
  R('2010', 'IRRF', 'desconto', 'imposto', 500000),
], 2500000, 2000000);

const credit = (accountId, amount) => ({ id: `t-${accountId}`, amount, accountId, date: '2026-10-30', categoryId: null });
const CONFERENCE = status => ({ items: [
  { key: '2026-10:mensal', month: '2026-10', tipo: 'mensal', parcela: null, expected: 1510600, date: '2026-10-30', banco: '033', status,
    credit: status === 'missing' ? null : credit('acc-a', status === 'divergent' ? 1500000 : 1510600),
    difference: status === 'missing' ? null : status === 'divergent' ? -10600 : 0 },
  { key: '2026-09:mensal', month: '2026-09', tipo: 'mensal', parcela: null, expected: 1500000, date: '2026-09-30', banco: '033', status: 'ok',
    credit: credit('acc-b', 1500000), difference: 0 },
] });

const IRPF = () => {
  const slip = month => ({ competencia: month, tipo: 'mensal', parcela: null, totalVencimentos: 1000000, totalDescontos: 248809, liquido: 751191,
    rubricas: [
      { codigo: '0001', descricao: 'SALARIO', referencia: null, tipo: 'vencimento', valor: 1000000, natureza: 'provento', saldoDevedor: null },
      { codigo: '1001', descricao: 'INSS', referencia: null, tipo: 'desconto', valor: 98809, natureza: 'imposto', saldoDevedor: null },
      { codigo: '2001', descricao: 'PREV COMPL', referencia: null, tipo: 'desconto', valor: 150000, natureza: 'previdencia', saldoDevedor: null },
    ], baseIrrf: null, dependentesIrrf: null });
  const holerites = Object.fromEntries(['2026-08', '2026-09', '2026-10'].map(m => [`${m}:mensal`, slip(m)]));
  const manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [0], dependentes: null };
  const adjustment = require('../actual/irpf.js').annualAdjustment({ doc: /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites }), year: 2026, manual });
  return { year: 2026, manual, adjustment };
};

const PAGE_DATA = (status = 'ok') => ({
  ok: true,
  latest: { month: '2026-10', savings: { previdencia: 242400, fgts: 72000, total: 314400 }, fgtsBalance: null },
  history: [
    { month: '2026-10', type: 'mensal', parcel: null, net: 1510600, savings: { previdencia: 242400, fgts: 72000, total: 314400 } },
    { month: '2026-09', type: 'mensal', parcel: null, net: 1500000, savings: { previdencia: 240000, fgts: 70000, total: 310000 } },
  ],
  months: ['2026-10', '2026-09'],
  xray: {
    '2026-10': { month: '2026-10', previousMonth: '2026-09', types: ['mensal', 'plr'], sections: [OCTOBER(), PLR()] },
    '2026-09': { month: '2026-09', previousMonth: null, types: ['mensal'], sections: [SEPTEMBER()] },
  },
  conference: CONFERENCE(status),
  natures: [{ codigo: '3001', descricao: 'CONTRIB ASSOCIACAO', natureza: 'contribuicao', conta: null, holerites: 2, par: null }],
  loans: [{ id: 'c1', rotulo: 'Consignado' }],
  banks: [{ banco: '033', conta: 'acc-a' }, { banco: '104', conta: null }],
  accounts: [{ id: 'acc-a', name: 'Conta C' }, { id: 'acc-b', name: 'Conta B' }],
  irpf: IRPF(),
});

const URL = 'http://holerite.test/holerite';

/** Monta a página numa origem de verdade (para o localStorage valer entre recargas). */
async function mount(page, data = PAGE_DATA(), locale = 'pt-BR') {
  const html = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'), createLocaleContext(locale));
  await page.route(URL, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${html}</body></html>` }));
  await page.goto(URL);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, locale);
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async (_url, opts) => { w.__onUpdate = opts?.onUpdate; return { data: payload, fromCache: false }; };
    w.invalidateFinancialCache = async () => {};
    w.__posts = [];
    w.fetch = async (url, init) => {
      w.__posts.push({ url: String(url), body: JSON.parse(init.body) });
      return { status: 200, json: async () => ({ ok: true, holerites: 2 }) };
    };
  }, data);
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

const text = async locator => (await locator.innerText()).replace(/ /g, ' ');
const folds = page => page.locator('details.hol-fold').evaluateAll(list => Object.fromEntries(
  list.map(d => [/** @type {HTMLElement} */ (d).dataset.fold, /** @type {HTMLDetailsElement} */ (d).open])));

async function newPage(t, options = {}) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  return browser.newPage(options);
}

test('HOLERITE layout: ao carregar o cabeçalho, a cascata e a poupança estão abertos, as demais seções recolhidas com resumo', async t => {
  const page = await newPage(t);
  await mount(page);
  assert.equal(await page.locator('#hol-savings-section').isVisible(), true);
  assert.equal(await page.locator('[data-rubrics-chart]').isVisible(), true);
  assert.deepEqual(await folds(page), { conference: false, irpf: false, history: false, adjust: false });
  for (const hidden of ['[data-conference-row]', '[data-irpf-card]', '[data-payslip-history]', '[data-nature-row]', '[data-bank-row]']) {
    assert.equal(await page.locator(hidden).first().isVisible(), false, `${hidden} recolhido`);
  }
  const summary = name => text(page.locator(`details[data-fold="${name}"] > summary`));
  assert.match(await summary('conference'), /Conferência do líquido\s*Out\/26 · Confere/i);
  assert.match(await summary('irpf'), /Imposto de renda de 2026\s*(A pagar|A restituir)/i);
  assert.match(await summary('history'), /Histórico\s*2 holerites · set–out\/26/i);
  assert.match(await summary('adjust'), /Ajustes do holerite\s*1 código · 2 bancos/i);
  // o <summary> é o controle: teclado abre e fecha
  await page.locator('details[data-fold="history"] > summary').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-payslip-history]').first().isVisible(), true);
});

test('HOLERITE layout: Ajustes do holerite é o último bloco da página e junta naturezas e bancos', async t => {
  const page = await newPage(t);
  await mount(page);
  const order = await page.locator('#hol-content > *').evaluateAll(list => list.map(el => el.id).filter(Boolean));
  assert.equal(order.at(-1), 'hol-adjust-section');
  await page.locator('details[data-fold="adjust"] > summary').click();
  const adjust = page.locator('#hol-adjust-section');
  assert.deepEqual(await adjust.locator('h3').allInnerTexts(), ['Tipo de cada item', 'Bancos do crédito']);
  assert.equal(await adjust.locator('[data-nature-row]').count(), 1);
  assert.equal(await adjust.locator('[data-bank-row]').count(), 2);
});

test('HOLERITE layout: Aplicar da natureza e a troca da conta do banco continuam funcionando dentro de Ajustes', async t => {
  const page = await newPage(t);
  await mount(page);
  await page.locator('details[data-fold="adjust"] > summary').click();
  const row = page.locator('[data-nature-row="3001"]');
  await row.locator('[data-nature-select]').selectOption('previdencia');
  await row.getByRole('button', { name: 'Aplicar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar' }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__posts.length === 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__posts[0]),
    { url: '/api/holerite/natureza', body: { codigo: '3001', natureza: 'previdencia' } });
  await page.locator('details[data-fold="adjust"]').waitFor();
  assert.equal(await page.locator('details[data-fold="adjust"]').evaluate(d => /** @type {HTMLDetailsElement} */ (d).open), true, 'recarregar não fecha a seção');
  await page.locator('[data-bank-row="104"] select').selectOption('acc-b');
  await page.waitForFunction(() => /** @type {any} */ (window).__posts.length === 2);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__posts[1]),
    { url: '/api/holerite/banco', body: { banco: '104', conta: 'acc-b' } });
});

for (const status of ['divergent', 'missing']) {
  test(`HOLERITE layout: a conferência abre sozinha quando o mais recente está ${status}, mesmo com o estado salvo recolhido`, async t => {
    const page = await newPage(t);
    await mount(page);
    // abre e fecha: o estado salvo é "recolhido"
    await page.locator('details[data-fold="conference"] > summary').click();
    await page.locator('details[data-fold="conference"] > summary').click();
    await mount(page, PAGE_DATA(status));
    assert.equal((await folds(page)).conference, true);
    assert.equal(await page.locator('[data-conference-row]').first().isVisible(), true);
    assert.deepEqual({ ...(await folds(page)), conference: false }, { conference: false, irpf: false, history: false, adjust: false });
  });
}

test('HOLERITE layout: conferência com o mais recente em ordem não abre sozinha, ainda que o mais antigo divirja', async t => {
  const page = await newPage(t);
  const data = PAGE_DATA('ok');
  data.conference.items[1].status = 'divergent';
  await mount(page, data);
  assert.equal((await folds(page)).conference, false);
});

const revalidate = (page, data) => page.evaluate(payload => /** @type {any} */ (window).__onUpdate(payload), data);
const settle = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50))); // o evento toggle é assíncrono

test('HOLERITE layout: cache sem problema e revalidação com divergência abre a conferência', async t => {
  const page = await newPage(t);
  await mount(page);
  assert.equal((await folds(page)).conference, false);
  await revalidate(page, PAGE_DATA('divergent'));
  await settle(page);
  assert.equal((await folds(page)).conference, true);
  // a abertura feita pelo código não vira escolha salva
  await mount(page);
  assert.equal((await folds(page)).conference, false);
});

test('HOLERITE layout: conferência fechada pelo usuário continua fechada na revalidação com o mesmo problema', async t => {
  const page = await newPage(t);
  await mount(page);
  await revalidate(page, PAGE_DATA('divergent'));
  await settle(page);
  await page.locator('details[data-fold="conference"] > summary').click();
  await settle(page);
  assert.equal((await folds(page)).conference, false);
  await revalidate(page, PAGE_DATA('divergent'));
  await settle(page);
  assert.equal((await folds(page)).conference, false);
  // outro problema (outro holerite/estado) volta a abrir
  await revalidate(page, PAGE_DATA('missing'));
  await settle(page);
  assert.equal((await folds(page)).conference, true);
});

test('HOLERITE layout: recarregar sem problema segue o estado salvo depois de uma abertura automática', async t => {
  const page = await newPage(t);
  await mount(page);
  await page.locator('details[data-fold="conference"] > summary').click();
  await settle(page);
  await mount(page);
  await revalidate(page, PAGE_DATA('divergent'));
  assert.equal((await folds(page)).conference, true);
  await mount(page);
  assert.equal((await folds(page)).conference, true, 'o salvo era aberto');
  await page.locator('details[data-fold="conference"] > summary').click();
  await settle(page);
  await mount(page);
  assert.equal((await folds(page)).conference, false);
});

test('HOLERITE layout: o estado aberto/fechado de cada seção é lembrado ao recarregar', async t => {
  const page = await newPage(t);
  await mount(page);
  await page.locator('details[data-fold="history"] > summary').click();
  await page.locator('details[data-fold="irpf"] > summary').click();
  await page.locator('details[data-fold="irpf"] > summary').click();
  await page.locator('details[data-fold="adjust"] > summary').click();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50))); // o evento toggle é assíncrono
  await mount(page);
  assert.deepEqual(await folds(page), { conference: false, irpf: false, history: true, adjust: true });
});

test('HOLERITE layout: sem armazenamento tudo abre recolhido e a página funciona', async t => {
  const page = await newPage(t);
  await page.addInitScript(() => {
    const fail = () => { throw new Error('sem storage'); };
    Object.defineProperty(window, 'localStorage', { get: fail });
  });
  await mount(page);
  assert.deepEqual(await folds(page), { conference: false, irpf: false, history: false, adjust: false });
  await page.locator('details[data-fold="history"] > summary').click();
  assert.equal((await folds(page)).history, true);
});

test('HOLERITE layout: #irpf na URL abre o imposto de renda', async t => {
  const page = await newPage(t);
  await page.addInitScript(() => { history.replaceState(null, '', '#irpf'); });
  await mount(page);
  assert.equal((await folds(page)).irpf, true);
});

test('HOLERITE layout: alternância Item por item / Raio-X troca o gráfico, e o cabeçalho é o único seletor', async t => {
  const page = await newPage(t);
  await mount(page);
  const rubric = page.getByRole('button', { name: 'Item por item' });
  const nature = page.getByRole('button', { name: 'Detalhe do salário' });
  assert.equal(await rubric.getAttribute('aria-pressed'), 'true');
  assert.equal(await nature.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#hol-xray-section').count(), 0, 'raio-x deixou de ser seção própria');
  assert.equal(await page.locator('[data-rubrics-chart]').isVisible(), true);
  assert.equal(await page.locator('[data-xray-section]').count(), 0);
  assert.equal(await page.locator('[data-rubrics-month]').count(), 0, 'a cascata não tem seletor de mês');
  assert.equal(await page.locator('[data-rubrics-type]').count(), 0, 'a cascata não tem seletor de tipo');

  await nature.click();
  assert.equal(await nature.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-rubrics-chart]').count(), 0);
  assert.equal(await page.locator('[data-xray-section]').count(), 1, 'um holerite por vez, o do cabeçalho');
  assert.match(await text(page.locator('[data-xray-section]')), /Mensal[\s\S]*Impostos/);

  await page.locator('[data-head-type="plr"]').click();
  assert.match(await text(page.locator('[data-xray-section]')), /PLR/);
  await page.locator('#hol-btn-prev').click();
  assert.match(await text(page.locator('[data-xray-section]')), /Mensal/);
  assert.equal(await nature.getAttribute('aria-pressed'), 'true', 'trocar a competência mantém a vista');

  await rubric.click();
  assert.equal(await page.locator('[data-rubrics-chart]').isVisible(), true);
  assert.equal(await page.locator('#hol-head .month-label').innerText(), 'Setembro 2026');
});

test('HOLERITE layout: a linha da cascata mostra só a descrição; o código fica na dica e no texto para leitor de tela', async t => {
  const page = await newPage(t);
  await mount(page);
  const row = page.locator('[data-rubric-row="0001"]');
  assert.equal(await text(row.locator('.hol-wf-label')), 'Salário base');
  assert.equal(await page.locator('.hol-wf-code').count(), 0);
  const track = row.locator('.hol-wf-track');
  assert.match((await track.getAttribute('data-tooltip')).replace(/ /g, ' '), /0001 · Salário base/);
  assert.match(await track.getAttribute('aria-label'), /Salário base.*0001/);
});

test('HOLERITE layout: descrição repetida no mesmo holerite ganha o código como sufixo discreto, só nelas', async t => {
  const page = await newPage(t);
  const data = PAGE_DATA();
  data.xray['2026-10'].sections = [REPEATED()];
  await mount(page, data);
  const label = key => text(page.locator(`[data-rubric-row="${key}"] .hol-wf-label`));
  assert.equal(await label('MC03'), 'Férias · MC03');
  assert.equal(await label('0500'), 'Férias · 0500');
  assert.equal(await label('0001'), 'Salário base');
  assert.equal(await page.locator('[data-rubric-row="MC03"] .hol-wf-code').count(), 1);
  const [plain, suffix] = await Promise.all([
    page.locator('[data-rubric-row="MC03"] .hol-wf-code').evaluate(el => getComputedStyle(el).color),
    page.locator('[data-rubric-row="MC03"] .hol-wf-label').evaluate(el => getComputedStyle(el).color),
  ]);
  assert.notEqual(plain, suffix, 'sufixo mais discreto que o rótulo');
});

test('HOLERITE layout: cascata em blocos — Vencimentos, Bruto, Descontos, Total de descontos e Líquido em destaque', async t => {
  const page = await newPage(t);
  await mount(page);
  const sequence = await page.locator('.hol-wf-rows > li').evaluateAll(list => list.map(li => {
    const el = /** @type {HTMLElement} */ (li);
    return el.dataset.rubricBlock ? `#${el.dataset.rubricBlock}` : el.dataset.rubricRow;
  }));
  assert.deepEqual(sequence, ['#earnings', '0001', '0310', 'gross', '#deductions', '2010', '2600', '3100', 'deductions', 'compensation', 'net']);
  assert.equal(await page.locator('[data-rubric-block="earnings"]').textContent(), 'Vencimentos');
  assert.equal(await page.locator('[data-rubric-block="deductions"]').textContent(), 'Descontos');
  assert.match(await text(page.locator('[data-rubric-row="gross"]')), /Bruto\s*R\$ 26\.800,00/);
  assert.match(await text(page.locator('[data-rubric-row="deductions"]')), /Total de descontos\s*−R\$ 11\.694,00/);
  assert.match(await text(page.locator('[data-rubric-row="net"]')), /Líquido\s*R\$ 15\.106,00/);
  // descontos em vermelho; Bruto e Total de descontos com o mesmo estilo de subtotal; Líquido diferente dos dois
  const style = key => page.locator(`[data-rubric-row="${key}"]`).evaluate(el => {
    const s = getComputedStyle(el);
    const v = getComputedStyle(el.querySelector('.hol-wf-value'));
    return { weight: s.fontWeight, size: s.fontSize, border: s.borderTopColor, background: s.backgroundColor, valueColor: v.color };
  });
  const [gross, total, net, item] = await Promise.all([style('gross'), style('deductions'), style('net'), style('2010')]);
  assert.equal(gross.weight, total.weight);
  assert.equal(gross.size, total.size);
  assert.equal(gross.border, total.border);
  assert.equal(gross.background, total.background);
  assert.notEqual(net.background, gross.background, 'Líquido tem fundo próprio');
  assert.ok(parseFloat(net.size) > parseFloat(gross.size), 'fonte maior no Líquido');
  const red = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--red-txt)';
    document.body.append(probe);
    return getComputedStyle(probe).color;
  });
  assert.equal(item.valueColor, red, 'valor do desconto em vermelho');
  const space = await page.evaluate(() => {
    const top = key => /** @type {HTMLElement} */ (document.querySelector(`[data-rubric-block="${key}"]`)).getBoundingClientRect().top;
    const prev = key => /** @type {HTMLElement} */ (document.querySelector(`[data-rubric-row="${key}"]`)).getBoundingClientRect().bottom;
    return top('deductions') - prev('gross');
  });
  assert.ok(space >= 12, `respiro antes do bloco de descontos (${space}px)`);
});

test('HOLERITE layout: o cabeçalho mostra o líquido do último holerite e a linha de contexto', async t => {
  const page = await newPage(t);
  await page.clock.setFixedTime('2026-10-30T12:00:00');
  await mount(page);
  const head = page.locator('#hol-head');
  assert.match(await text(head.locator('.phead-lbl')), /Líquido · Outubro 2026/i);
  assert.match(await text(head.locator('.phead-val')), /R\$ 15\.106,00/);
  const ctx = head.locator('.phead-ctx');
  assert.match(await text(ctx),
    /\+R\$ 106,00 vs Set\/26 · crédito: Confere \(Conta C, 30\/10\)/);
  assert.doesNotMatch(await text(ctx), /Poupança no holerite/, 'a poupança tem seção própria');
  assert.equal(await ctx.locator('b.prv').count(), 1, 'só a variação é dinheiro');
});

test('HOLERITE layout: a conferência mostra a conta do Actual onde o crédito caiu', async t => {
  const page = await newPage(t);
  await mount(page);
  await page.locator('details[data-fold="conference"] > summary').click();
  const rows = page.locator('[data-conference-row]');
  assert.match(await text(rows.nth(0)), /Creditado em Conta C\s*R\$ 15\.106,00/);
  assert.match(await text(rows.nth(1)), /Creditado em Conta B/);
  const missing = PAGE_DATA('missing');
  await mount(page, missing);
  assert.match(await text(page.locator('[data-conference-row]').first()), /Creditado\s*—/);
});

test('HOLERITE layout: em 390px não há rolagem horizontal, nem com tudo aberto, e o líquido da manchete cabe', async t => {
  const page = await newPage(t, { viewport: { width: 390, height: 844 } });
  await mount(page);
  for (const name of ['conference', 'irpf', 'history', 'adjust']) {
    const summary = page.locator(`details[data-fold="${name}"] > summary`);
    if (!(await page.locator(`details[data-fold="${name}"]`).evaluate(d => /** @type {HTMLDetailsElement} */ (d).open))) await summary.click();
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(overflow, 0);
  const net = await page.locator('#hol-head .phead-val').boundingBox();
  assert.ok(net.x >= 0 && net.x + net.width <= 390, 'líquido da manchete dentro da tela');
  const label = await page.locator('[data-rubric-row="2600"] .hol-wf-label').evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }));
  assert.ok(label.client >= 96, `coluna do rótulo alargada no celular (${label.client}px)`);
  const value = await page.locator('[data-rubric-row="net"] .hol-wf-value').boundingBox();
  assert.ok(value.x >= 0 && value.x + value.width <= 390, 'valor do líquido dentro da tela');
});

test('HOLERITE layout: em 390px o Importar mantém o texto e acompanha as abas de tipo', async t => {
  const page = await newPage(t, { viewport: { width: 390, height: 844 } });
  await mount(page);
  const botao = page.locator('#hol-head .hol-import');
  assert.equal(await botao.isVisible(), true);
  const rotulo = botao.locator('.hol-import-label');
  assert.equal(await rotulo.isVisible(), true, 'o rótulo "Importar" não pode virar só um "+"');
  assert.equal((await rotulo.innerText()).trim(), 'Importar');
  const acoes = page.locator('#hol-head .hol-head-actions');
  assert.equal(await acoes.locator('.hol-import').count(), 1);
  const tipos = await page.locator('#hol-head .hol-head-types').boundingBox();
  const caixa = await botao.boundingBox();
  assert.ok(tipos && caixa, 'abas de tipo e Importar renderizados');
  assert.ok(Math.abs(caixa.y - tipos.y) <= 10,
    `Importar em linha própria (botão y=${caixa.y}, abas y=${tipos.y})`);
  assert.ok(caixa.x >= tipos.x && caixa.x <= tipos.x + tipos.width + 240,
    'Importar fora do grupo das abas de tipo');
});

test('HOLERITE layout: a 390px cada quantia do histórico fica inteira numa linha', async t => {
  const page = await newPage(t, { viewport: { width: 390, height: 844 } });
  await mount(page);
  await page.locator('details[data-fold="history"] > summary').click();
  const linhas = page.locator('[data-payslip-history]');
  await linhas.first().waitFor();
  const celulas = await linhas.evaluateAll(rows => rows.flatMap(row => {
    const tds = [.../** @type {HTMLElement} */ (row).querySelectorAll('td')];
    return tds.map(td => {
      const cs = getComputedStyle(td);
      // Altura do TEXTO (sem o padding da célula): uma linha de verdade mede
      // ~18px; 34px significa que a quantia quebrou nos centavos.
      const range = document.createRange();
      range.selectNodeContents(td);
      const texto = range.getBoundingClientRect();
      return {
        texto: /** @type {HTMLElement} */ (td).innerText.trim(),
        nowrap: cs.whiteSpace === 'nowrap',
        altura: texto.height,
        largura: td.getBoundingClientRect().width,
        direita: td.getBoundingClientRect().right,
        linha: parseFloat(cs.lineHeight) || 16,
      };
    });
  }));
  const quantias = celulas.filter(c => c.texto.startsWith('R$'));
  assert.ok(quantias.length >= 2, 'o histórico precisa ter valores');
  for (const q of quantias) {
    assert.equal(q.nowrap, true, `"${q.texto}" pode quebrar nos centavos`);
    assert.ok(q.altura <= q.linha * 1.5, `"${q.texto}" ocupou ${Math.round(q.altura)}px (quebrou)`);
  }
  const larguraTabela = await page.locator('.hol-hist').evaluate(el => el.getBoundingClientRect().right);
  for (const c of celulas) assert.ok(c.direita <= larguraTabela + 1, `"${c.texto}" vazou da tabela`);
  // Competência (com o tipo) fica com a coluna larga; os valores, com o mínimo.
  const primeira = await linhas.first().locator('td').first().evaluate(el => el.getBoundingClientRect().width);
  for (const c of quantias) assert.ok(primeira > c.largura,
    `competência com ${Math.round(primeira)}px não é mais larga que a quantia de ${Math.round(c.largura)}px`);
});

test('HOLERITE layout: em inglês os resumos e rótulos novos existem', async t => {
  const page = await newPage(t);
  await mount(page, PAGE_DATA(), 'en');
  assert.match(await text(page.locator('details[data-fold="conference"] > summary')), /Net pay check\s*Oct\/26 · Matches/i);
  assert.match(await text(page.locator('details[data-fold="adjust"] > summary')), /Payslip settings/i);
  assert.equal(await page.getByRole('button', { name: 'By item' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Salary detail' }).count(), 1);
  assert.equal(await page.locator('[data-rubric-block="deductions"]').textContent(), 'Deductions');
  assert.match(await text(page.locator('#hol-savings-section')), /payroll saving[\s\S]*R\$ 3,144\.00/i);
});
