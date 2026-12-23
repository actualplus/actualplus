'use strict';
// Página /holerite: último importado, histórico, estado vazio e o diálogo de
// importação (PDF → prévia → aplicar). Adaptado da seção que vivia em CONTAS.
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

const PAYSLIP_DOC = { competencia: '2026-09', rubricas: [], marca: 'json-lido' };
const PAYSLIP_PREVIEW = {
  competencia: '2026-09', totalVencimentos: 900000, totalDescontos: 420000, liquido: 480000, fgtsRecolher: 72000,
  needsConfirmation: true, replaces: false, previous: null,
  savings: { previdencia: 50000, fgts: 72000, total: 122000 },
  loans: [{ id: 'credora', rotulo: 'Empréstimo B' }],
  balanceWarnings: [{ conta: 'credora', codigo: '4001', informado: 3000000, actual: 2900000, diferenca: 100000, data: '2026-09-30' }],
  rubricas: [
    { codigo: '0001', descricao: 'SALARIO BASE', referencia: '30,00', tipo: 'vencimento', valor: 900000, natureza: 'provento', needsConfirmation: false },
    { codigo: '2001', descricao: 'PREV COMPL FAMILIA', referencia: null, tipo: 'desconto', valor: 50000, natureza: 'previdencia', needsConfirmation: true },
    { codigo: '4001', descricao: 'EMPRESTIMO CONSIGNADO', referencia: '12/84', tipo: 'desconto', valor: 150000, natureza: 'consignado', conta: 'credora', needsConfirmation: true },
  ],
};

const PAGE_DATA = () => ({
  ok: true,
  latest: { month: '2026-09', savings: { previdencia: 50000, fgts: 72000, total: 122000 }, fgtsBalance: { month: '2026-05', valor: 3500000 } },
  history: [
    { month: '2026-09', type: 'mensal', parcel: null, net: 480000, savings: { previdencia: 50000, fgts: 72000, total: 122000 } },
    { month: '2026-08', type: 'mensal', parcel: null, net: 470000, savings: { previdencia: 50000, fgts: 70000, total: 120000 } },
  ],
});

async function renderHolerite(page, data = PAGE_DATA(), opts = {}) {
  const content = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'),
    createLocaleContext(opts.locale || 'pt-BR'));
  await page.setContent(content);
  if (opts.realCss) await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, opts.locale || 'pt-BR');
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async () => ({ data: payload, fromCache: false });
  }, data);
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

/** O histórico e o imposto de renda abrem recolhidos: estes testes olham o conteúdo, então abrem as seções. */
const openFolds = page => page.evaluate(() => document.querySelectorAll('details.hol-fold').forEach(d => { /** @type {HTMLDetailsElement} */ (d).open = true; }));
/** "Fora do holerite" agora abre pelo botão, com a contagem de campos preenchidos. */
const openManual = page => page.getByRole('button', { name: /Informar valores fora do holerite/ }).click();

async function stubStatementApi(page, responses) {
  await page.evaluate(map => {
    const w = /** @type {any} */ (window);
    w.__calls = [];
    w.fetch = async (url, init) => {
      const key = String(url).split('?')[0];
      w.__calls.push({ url: String(url), type: init.headers['Content-Type'], size: init.body && (init.body.size ?? init.body.length) });
      if (key.endsWith('/aplicar') || key.endsWith('/recalcular')) w.__calls.at(-1).json = JSON.parse(init.body);
      const found = map[key];
      return { status: found.status, json: async () => found.body };
    };
  }, responses);
}

const PDF_FILE = { name: 'holerite.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nsintético\n%%EOF') };

test('HOLERITE: mostra a competência mais recente e o histórico de todas as competências', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, PAGE_DATA(), { realCss: true });
  await openFolds(page);

  assert.equal(await page.locator('[data-payslip-card]').count(), 0, 'o cartão do mais recente saiu');
  assert.equal(await page.locator('#hol-head .month-label').innerText(), 'Setembro 2026');
  assert.match((await page.locator('#hol-head .phead-val').innerText()).replace(/\u00a0/g, ' '), /R\$ 4\.800,00/);
  assert.match((await page.locator('[data-savings]').innerText()).replace(/\u00a0/g, ' '), /R\$ 1\.220,00/);
  assert.match((await page.locator('[data-savings]').innerText()).replace(/\u00a0/g, ' '), /Contribuições de FGTS acumuladas, segundo o holerite de maio.*R\$ 35\.000,00/);
  assert.equal(await page.getByRole('button', { name: 'Importar holerite' }).count(), 1);

  const rows = page.locator('[data-payslip-history]');
  assert.equal(await rows.count(), 2, 'o histórico não se limita ao mês corrente');
  assert.equal(await page.locator('#hol-history-section').isVisible(), true);
  assert.match((await rows.nth(0).innerText()).replace(/\u00a0/g, ' '), /Setembro 2026 · Mensal[\s\S]*R\$ 4\.800,00[\s\S]*R\$ 1\.220,00/);
  assert.match((await rows.nth(1).innerText()).replace(/\u00a0/g, ' '), /Agosto 2026 · Mensal/);
});

test('HOLERITE: manchete e colunas do histórico dizem o que o líquido soma e o que fica fora', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, PAGE_DATA(), { realCss: true });
  await openFolds(page);

  const headTip = (await page.locator('#hol-head .phead-val').getAttribute('data-tooltip') || '').replace(/\u00a0/g, ' ');
  assert.match(headTip, /^Competência: Setembro 2026 · Mensal$/m);
  assert.match(headTip, /Líquido: R\$ 4\.800,00/);
  assert.match(headTip, /FGTS e patrocinadora ficam fora/);

  const net = page.locator('#hol-history-section th').nth(1);
  const savings = page.locator('#hol-history-section th').nth(2);
  assert.match((await net.getAttribute('data-tooltip') || '').replace(/\u00a0/g, ' '), /bruto menos os descontos/);
  assert.match((await savings.getAttribute('data-tooltip') || '').replace(/\u00a0/g, ' '), /Fica fora do líquido: não é dinheiro que caiu na conta/);
  assert.equal(await net.getAttribute('tabindex'), '0', 'o cabeçalho com tooltip é alcançável pelo teclado');
});

test('HOLERITE: sem nenhum importado, estado vazio com o botão de importar e sem histórico', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, { ok: true, latest: null, history: [] }, { realCss: true });

  assert.equal(await page.locator('[data-payslip-card]').count(), 0);
  const empty = page.locator('[data-payslip-empty]');
  assert.equal(await empty.count(), 1);
  assert.match(await empty.innerText(), /Nenhum holerite importado/);
  assert.equal(await page.locator('#hol-history-section').isVisible(), false);
  const head = page.locator('#hol-head');
  assert.equal((await head.locator('.phead-r').innerText()).trim(), '', 'sem holerite o cabeçalho direito fica vazio');
  assert.match(await head.locator('.phead-ctx').innerText(), /A poupança no holerite, o consignado e o histórico/, 'sem holerite o contexto é a descrição da página');
  await empty.getByRole('button', { name: 'Importar holerite' }).click();
  assert.equal(await page.locator('#payslip-title').count(), 1, 'o estado vazio abre o diálogo');
});

test('HOLERITE: prévia pede confirmação; aplicar leva o JSON lido e a natureza escolhida por código', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, { ok: true, latest: null, history: [] }, { realCss: true });
  await stubStatementApi(page, {
    '/api/holerite/previsualizar': { status: 200, body: { ok: true, payslip: PAYSLIP_DOC, preview: PAYSLIP_PREVIEW } },
    '/api/holerite/aplicar': { status: 200, body: { ok: true, competencia: '2026-09', savings: PAYSLIP_PREVIEW.savings } },
  });
  await page.getByRole('button', { name: 'Importar holerite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Holerite' });
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).count(), 0);
  await dialog.getByLabel('Holerite em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler holerite' }).click();
  await dialog.getByText('Líquido a receber').waitFor();
  const text = (await dialog.innerText()).replace(/\u00a0/g, ' ');
  assert.match(text, /Total de vencimentos.*9\.000,00/s);
  assert.match(text, /Previdência complementar \(poupança\)/);
  assert.match(text, /Saldo do empréstimo no holerite R\$ 30\.000,00 ≠ R\$ 29\.000,00/);
  assert.match(text, /itens sem tipo confirmado/);

  const confirm = dialog.getByRole('button', { name: 'Confirmar e gravar' });
  assert.equal(await confirm.isDisabled(), true, 'pendência bloqueia o aplicar até o usuário confirmar');
  await dialog.getByLabel('Tipo EMPRESTIMO CONSIGNADO').selectOption('outro');
  await dialog.getByLabel('Confirmo o tipo dos itens').check();
  assert.equal(await confirm.isDisabled(), false);

  // O botão sai de :disabled com `transition: opacity` (180ms): o axe mede o
  // contraste com a opacidade daquele instante (0.4) e acusa o próprio fade.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations()
      .filter(a => Number.isFinite(Number(a.effect && a.effect.getComputedTiming().endTime)))
      .map(a => a.finished.catch(() => undefined))),
    new Promise(resolve => setTimeout(resolve, 2000)),
  ]));
  const { AxeBuilder } = require('@axe-core/playwright');
  const { violations } = await new AxeBuilder({ page }).include('dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  assert.deepEqual(violations.map(v => v.id), []);

  await confirm.click();
  await dialog.waitFor({ state: 'detached' });
  const calls = await page.evaluate(() => /** @type {any} */ (window).__calls);
  assert.equal(calls[0].url, '/api/holerite/previsualizar');
  assert.equal(calls[0].type, 'application/pdf');
  assert.deepEqual(calls[1].json, { payslip: PAYSLIP_DOC, naturezas: {
    '0001': { natureza: 'provento' }, '2001': { natureza: 'previdencia' }, '4001': { natureza: 'outro' } } });
});

async function openPayslipPreview(t, stubs, preview = PAYSLIP_PREVIEW) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, { ok: true, latest: null, history: [] }, { realCss: true });
  await stubStatementApi(page, { '/api/holerite/previsualizar': { status: 200, body: { ok: true, payslip: PAYSLIP_DOC, preview } }, ...stubs });
  await page.getByRole('button', { name: 'Importar holerite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Holerite' });
  await dialog.getByLabel('Holerite em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler holerite' }).click();
  await dialog.getByText('Líquido a receber').waitFor();
  return { page, dialog };
}

test('HOLERITE: trocar a natureza recalcula a prévia (poupança e aviso) sem ler o PDF de novo', async t => {
  const recalculated = { ...PAYSLIP_PREVIEW, savings: { previdencia: 0, fgts: 72000, total: 72000 }, balanceWarnings: [],
    rubricas: PAYSLIP_PREVIEW.rubricas.map(r => r.codigo === '2001' ? { ...r, natureza: 'outro', needsConfirmation: false } : r) };
  const { page, dialog } = await openPayslipPreview(t, {
    '/api/holerite/recalcular': { status: 200, body: { ok: true, payslip: PAYSLIP_DOC, preview: recalculated } } });
  assert.match((await dialog.innerText()).replace(/\u00a0/g, ' '), /1\.220,00/);
  await dialog.getByLabel('Tipo PREV COMPL FAMILIA').selectOption('outro');
  await dialog.getByText('Saldo do empréstimo no holerite').waitFor({ state: 'detached' });
  const text = (await dialog.innerText()).replace(/\u00a0/g, ' ');
  assert.match(text, /720,00/);
  assert.doesNotMatch(text, /1\.220,00/);
  assert.equal(await dialog.getByLabel('Tipo PREV COMPL FAMILIA').inputValue(), 'outro');
  const calls = await page.evaluate(() => /** @type {any} */ (window).__calls);
  assert.deepEqual(calls.map(c => c.url), ['/api/holerite/previsualizar', '/api/holerite/recalcular']);
  assert.deepEqual(calls[1].json, { payslip: PAYSLIP_DOC, naturezas: {
    '0001': { natureza: 'provento' }, '2001': { natureza: 'outro' }, '4001': { natureza: 'consignado', conta: 'credora' } } });
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).isDisabled(), true, 'recalcular exige confirmar de novo');
});

test('HOLERITE: consignado sem conta bloqueia o aplicar; erro de confirmação mantém a prévia editável', async t => {
  const twoLoans = { ...PAYSLIP_PREVIEW, loans: [{ id: 'credora', rotulo: 'Empréstimo B' }, { id: 'outra', rotulo: 'Empréstimo C' }],
    rubricas: PAYSLIP_PREVIEW.rubricas.map(r => r.codigo === '4001' ? { ...r, conta: undefined } : r) };
  const chosen = { ...twoLoans, rubricas: PAYSLIP_PREVIEW.rubricas };
  const { dialog } = await openPayslipPreview(t, {
    '/api/holerite/recalcular': { status: 200, body: { ok: true, payslip: PAYSLIP_DOC, preview: chosen } },
    '/api/holerite/aplicar': { status: 422, body: { ok: false, code: 'needsConfirmation', error: 'rubricas sem natureza confirmada: 4001' } },
  }, twoLoans);
  const confirm = dialog.getByRole('button', { name: 'Confirmar e gravar' });
  await dialog.getByLabel('Confirmo o tipo dos itens').check();
  assert.equal(await confirm.isDisabled(), true, 'consignado sem conta não habilita o aplicar');
  await dialog.getByLabel('Conta da dívida EMPRESTIMO CONSIGNADO').selectOption('credora');
  await dialog.getByLabel('Confirmo o tipo dos itens').check();
  assert.equal(await confirm.isDisabled(), false);
  await confirm.click();
  await dialog.getByText('rubricas sem natureza confirmada: 4001').waitFor();
  assert.equal(await dialog.getByLabel('Tipo PREV COMPL FAMILIA').count(), 1, 'a prévia segue editável');
  assert.equal(await confirm.isVisible(), true);
});

test('HOLERITE: trocar o tipo reenvia o JSON com o tipo; saldo do rodapé ambíguo bloqueia o aplicar até escolher', async t => {
  const options = [{ indice: 0, descricao: 'SALDO EMPRESTIMO XPTO', valor: 700000 }, { indice: 1, descricao: 'SALDO EMPRESTIMO WXYZ', valor: 900000 }];
  const ambiguous = { ...PAYSLIP_PREVIEW, tipo: 'mensal', parcela: null, needsConfirmation: false,
    rubricas: PAYSLIP_PREVIEW.rubricas.map(r => ({ ...r, needsConfirmation: false, ...(r.codigo === '4001' ? { saldoOpcoes: options } : {}) })) };
  const resolved = { ...ambiguous, tipo: 'decimoTerceiro', parcela: 1,
    rubricas: ambiguous.rubricas.map(r => (r.codigo === '4001' ? { ...r, saldoDevedor: 900000, saldoEscolha: 1 } : r)) };
  const { page, dialog } = await openPayslipPreview(t, {
    '/api/holerite/recalcular': { status: 200, body: { ok: true, payslip: PAYSLIP_DOC, preview: resolved } } }, ambiguous);
  const confirm = dialog.getByRole('button', { name: 'Confirmar e gravar' });
  assert.equal(await dialog.getByLabel('Tipo de holerite').inputValue(), 'mensal');
  assert.equal(await dialog.getByLabel('Parcela').count(), 0);
  assert.equal(await confirm.isDisabled(), true, 'saldo do rodapé sem escolha bloqueia o aplicar');
  await dialog.getByLabel('Tipo de holerite').selectOption('decimoTerceiro');
  await dialog.getByLabel('Parcela').waitFor();
  const calls = await page.evaluate(() => /** @type {any} */ (window).__calls);
  assert.equal(calls[1].json.payslip.tipo, 'decimoTerceiro');
  assert.equal(calls[1].json.payslip.parcela, 1);
  assert.equal(await dialog.getByLabel('Saldo do rodapé EMPRESTIMO CONSIGNADO').inputValue(), '1');
  assert.equal(await confirm.isDisabled(), false);
});

test('HOLERITE: validação recusada mostra o erro e o JSON lido, sem confirmar', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, { ok: true, latest: null, history: [] }, { realCss: true });
  await stubStatementApi(page, {
    '/api/holerite/previsualizar': { status: 422, body: { ok: false, code: 'invalid', error: 'o holerite lido não passou na validação aritmética; nada foi gravado',
      errors: ['soma dos descontos R$ 1,00 ≠ total de descontos R$ 2,00'], payslip: PAYSLIP_DOC } },
  });
  await page.getByRole('button', { name: 'Importar holerite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Holerite' });
  await dialog.getByLabel('Holerite em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler holerite' }).click();
  await dialog.getByRole('heading', { name: 'Nada foi gravado' }).waitFor();
  assert.match(await dialog.innerText(), /soma dos descontos/);
  assert.match(await dialog.locator('.stmt-json').textContent() || '', /json-lido/);
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).count(), 0);
});

test('HOLERITE: erro de validação mascara as linhas (.prv) e esconde o JSON no modo privacidade', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, { ok: true, latest: null, history: [] }, { realCss: true });
  await stubStatementApi(page, {
    '/api/holerite/previsualizar': { status: 422, body: { ok: false, code: 'invalid', error: 'recusado',
      errors: ['soma dos descontos R$ 1,00 ≠ total de descontos R$ 2,00'], payslip: PAYSLIP_DOC } },
  });
  await page.getByRole('button', { name: 'Importar holerite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Holerite' });
  await dialog.getByLabel('Holerite em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler holerite' }).click();
  await dialog.getByRole('heading', { name: 'Nada foi gravado' }).waitFor();
  assert.equal(await dialog.locator('.stmt-error li.prv').count(), 1, 'a linha do validador é marcada para máscara');
  assert.equal(await dialog.locator('.stmt-json-wrap').isVisible(), true);
  await page.evaluate(() => document.body.classList.add('privacy-mode'));
  assert.equal(await dialog.locator('.stmt-json-wrap').isVisible(), false, 'o JSON bruto some no modo privacidade');
});

test('HOLERITE: compensações sugeridas aparecem em pares lado a lado e a natureza é editável', async t => {
  const rub = (codigo, descricao, tipo) => ({ codigo, descricao, referencia: null, tipo, valor: 300000, natureza: 'compensacao', needsConfirmation: true });
  const withPairs = { ...PAYSLIP_PREVIEW, rubricas: [...PAYSLIP_PREVIEW.rubricas,
    rub('0101', 'Gratif. Férias reav.', 'vencimento'), rub('2101', 'Desc. Gratif. Férias', 'desconto')],
  pares: [{ valor: 300000, vencimento: { codigo: '0101', descricao: 'Gratif. Férias reav.', valor: 300000 },
    desconto: { codigo: '2101', descricao: 'Desc. Gratif. Férias', valor: 300000 } }] };
  const { dialog } = await openPayslipPreview(t, {}, withPairs);
  const pair = dialog.locator('[data-payslip-pairs] li');
  assert.equal(await pair.count(), 1);
  assert.match((await pair.innerText()).replace(/\u00a0/g, ' '), /Gratif\. Férias reav\. · R\$ 3\.000,00[\s\S]*Desc\. Gratif\. Férias · R\$ 3\.000,00/);
  assert.equal(await dialog.getByLabel('Tipo Gratif. Férias reav.').inputValue(), 'compensacao');
});

const IRPF_DATA = (manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [0], dependentes: null }) => {
  const slip = month => ({ competencia: month, tipo: 'mensal', parcela: null, totalVencimentos: 1000000, totalDescontos: 248809, liquido: 751191,
    rubricas: [
      { codigo: '0001', descricao: 'SALARIO', referencia: null, tipo: 'vencimento', valor: 1000000, natureza: 'provento', saldoDevedor: null },
      { codigo: '1001', descricao: 'INSS', referencia: null, tipo: 'desconto', valor: 98809, natureza: 'imposto', saldoDevedor: null },
      { codigo: '2001', descricao: 'PREV COMPL', referencia: null, tipo: 'desconto', valor: 150000, natureza: 'previdencia', saldoDevedor: null },
    ], baseIrrf: null, dependentesIrrf: null });
  const holerites = Object.fromEntries(['2026-01', '2026-02', '2026-03'].map(m => [`${m}:mensal`, slip(m)]));
  const adjustment = require('../actual/irpf.js').annualAdjustment({ doc: /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites }), year: 2026, manual });
  return { ...PAGE_DATA(), irpf: { year: 2026, manual, adjustment } };
};

test('HOLERITE: seção do imposto de renda mostra estimativa, previdência acima de 12% e meses projetados', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, IRPF_DATA(), { realCss: true });
  await openFolds(page);
  await page.locator('details[data-irpf-calc] > summary').click();

  assert.equal(await page.locator('#irpf').isVisible(), true);
  assert.match(await page.locator('#hol-irpf-title').innerText(), /Imposto de renda de 2026/i);
  const text = (await page.locator('[data-irpf-card]').innerText()).replace(/ /g, ' ');
  assert.match(text, /Não substitui a declaração/);
  assert.match(text, /3 meses com holerite, 9 projetados/);
  assert.match(text, /Projetados: abril/);
  assert.equal(await page.locator('[data-irpf-excess]').count(), 1);
  assert.match((await page.locator('[data-irpf-row="income"]').innerText()).replace(/\u00a0/g, ' '), /R\$ 120\.000,00/);
  assert.equal(await page.locator('[data-irpf-exclusive="thirteenth"]').count(), 1);
});

test('HOLERITE: salvar os campos manuais envia centavos por ano e recarrega; valor inválido não envia', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, IRPF_DATA(), { realCss: true });
  await openFolds(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__calls = [];
    w.fetch = async (url, init) => { w.__calls.push({ url, method: init.method, body: JSON.parse(init.body) }); return { status: 200, ok: true, json: async () => ({ ok: true }) }; };
  });
  await openManual(page);
  await page.locator('input[name="despesasMedicas"]').fill('abc');
  await page.getByRole('button', { name: 'Salvar e recalcular' }).click();
  assert.equal(await page.locator('[data-irpf-error]').isVisible(), true);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__calls.length), 0);

  await page.locator('input[name="despesasMedicas"]').fill('1.234,56');
  await page.locator('input[name="dependentes"]').fill('2');
  await page.getByRole('button', { name: 'Salvar e recalcular' }).click();
  const call = await page.evaluate(() => /** @type {any} */ (window).__calls[0]);
  assert.equal(call.url, '/api/holerite/irpf');
  assert.equal(call.method, 'PUT');
  assert.deepEqual(call.body, { ano: 2026, campos: { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 123456, educacao: [0, 0, 0], dependentes: 2 } });
});

test('HOLERITE: instrução é um campo por beneficiário (titular e dependentes)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [100000, 200000], dependentes: 1 };
  await renderHolerite(page, IRPF_DATA(manual), { realCss: true });
  await openFolds(page);
  await openManual(page);
  assert.equal(await page.locator('input[name="educacaoTitular"]').inputValue(), '1000,00');
  assert.equal(await page.locator('input[name="educacaoDependente1"]').inputValue(), '2000,00');
});

test('HOLERITE: instrução recria os campos ao mudar dependentes e mantém os valores ao recarregar', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, IRPF_DATA(), { realCss: true });
  await openFolds(page);
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.__payload = payload;
    w.__calls = [];
    w.cachedFetch = async () => ({ data: w.__payload, fromCache: false });
    w.fetch = async (url, init) => {
      if (String(url) === '/api/holerite/irpf') {
        const body = JSON.parse(init.body);
        w.__calls.push(body);
        w.__payload = { ...w.__payload, irpf: { ...w.__payload.irpf, manual: body.campos,
          adjustment: { ...w.__payload.irpf.adjustment, dependents: body.campos.dependentes ?? 0 } } };
        return { status: 200, ok: true, json: async () => ({ ok: true }) };
      }
      return { status: 200, ok: true, json: async () => w.__payload };
    };
  }, IRPF_DATA());
  assert.equal(await page.locator('input[name^="educacao"]').count(), 1, 'sem dependentes, só o titular');
  await openManual(page);
  await page.locator('input[name="educacaoTitular"]').fill('100,00');
  await page.locator('input[name="dependentes"]').fill('2');
  await page.getByRole('button', { name: 'Salvar e recalcular' }).click();
  await page.waitForSelector('input[name="educacaoDependente2"]', { state: 'attached' });
  const firstCall = await page.evaluate(() => /** @type {any} */ (window).__calls[0]);
  assert.deepEqual(firstCall.campos.educacao, [10000, 0, 0]);
  await openManual(page);
  await page.locator('input[name="educacaoDependente1"]').fill('50,00');
  await page.locator('input[name="educacaoDependente2"]').fill('25,00');
  await page.getByRole('button', { name: 'Salvar e recalcular' }).click();
  await page.waitForFunction(() => /** @type {HTMLInputElement|null} */ (document.querySelector('input[name="educacaoDependente2"]'))?.value === '25,00');
  assert.deepEqual(await page.locator('input[name^="educacao"]').evaluateAll(els => els.map(e => {
    const input = /** @type {HTMLInputElement} */ (e);
    return [input.name, input.value];
  })), [['educacaoTitular', '100,00'], ['educacaoDependente1', '50,00'], ['educacaoDependente2', '25,00']]);
});

// ─── lançamentos nas contas FGTS e previdência ───────────────────────────────

const DEPOSITS_PLAN = {
  ok: true, canApply: false,
  plan: {
    month: '2026-09', hasTargets: true,
    items: [
      { kind: 'fgts', tipo: 'mensal', accountId: 'fg', rotulo: 'FGTS', date: '2026-09-30', amount: 72000, delta: 72000, action: 'add', importedId: 'a' },
      { kind: 'previdencia', tipo: 'mensal', codigo: '2001', descricao: 'PREV MINHA', accountId: 'p1', rotulo: 'Previdência minha', date: '2026-09-30', amount: 50000, delta: 50000, action: 'add', importedId: 'b' },
    ],
    pending: [{ competencia: '2026-09', tipo: 'mensal', codigo: '2002', descricao: 'PLANO FAMILIA', valor: 30000,
      options: [{ id: 'p1', rotulo: 'Previdência minha' }, { id: 'p2', rotulo: 'Plano filhos' }] }],
  },
};

test('HOLERITE: botão de lançamentos só com conta FGTS/previdência; prévia pede a conta da rubrica e aplicar leva a escolha', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, { ...PAGE_DATA(), depositTargets: true }, { realCss: true });
  const ready = { ...DEPOSITS_PLAN, canApply: true, plan: { ...DEPOSITS_PLAN.plan, pending: [] } };
  await stubStatementApi(page, {
    '/api/holerite/depositos/previsualizar': { status: 200, body: DEPOSITS_PLAN },
    '/api/holerite/depositos/aplicar': { status: 200, body: { ok: true, written: 3 } },
  });
  assert.equal(await page.locator('[data-deposits]').count(), 1, 'um botão só, na seção de poupança');
  await page.locator('[data-savings] [data-deposits]').click();
  const dialog = page.getByRole('dialog', { name: 'Lançamentos do holerite' });
  await dialog.getByText('FGTS a recolher').waitFor();
  const text = (await dialog.innerText()).replace(/ /g, ' ');
  assert.match(text, /Previdência · PREV MINHA/);
  assert.match(text, /R\$ 720,00/);
  const confirm = dialog.getByRole('button', { name: 'Lançar nas contas' });
  assert.equal(await confirm.isDisabled(), true, 'rubrica sem conta bloqueia');
  await page.evaluate(plan => {
    const w = /** @type {any} */ (window);
    const original = w.fetch;
    w.fetch = async (url, init) => (String(url).endsWith('/depositos/previsualizar')
      ? (w.__calls.push({ url: String(url), json: JSON.parse(init.body) }), { status: 200, json: async () => plan })
      : original(url, init));
  }, ready);
  await dialog.getByLabel('Conta de PLANO FAMILIA').selectOption('p2');
  await page.waitForFunction(() => !document.querySelector('dialog [data-deposit-confirm]:disabled'));
  await confirm.click();
  await dialog.waitFor({ state: 'detached' });
  const calls = await page.evaluate(() => /** @type {any} */ (window).__calls);
  assert.deepEqual(calls.at(-1).json, { competencia: '2026-09', vinculos: { 2002: 'p2' } });
  assert.match(calls.at(-1).url, /depositos\/aplicar/);
});

test('HOLERITE: sem conta FGTS/previdência configurada não há botão de lançamentos', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, PAGE_DATA(), { realCss: true });
  assert.equal(await page.locator('[data-deposits]').count(), 0);
});

const NATURES_DATA = () => ({
  ...PAGE_DATA(),
  loans: [{ id: 'credora', rotulo: 'Empréstimo consignado com nome longo' }],
  natures: [
    { codigo: '0001', descricao: 'SALARIO BASE DE REFERENCIA COMPLETA', natureza: 'provento', holerites: 12 },
    { codigo: '4001', descricao: 'EMPRESTIMO CONSIGNADO', natureza: 'consignado', conta: 'credora', holerites: 9,
      par: { codigo: '2101', descricao: 'Desc. Gratif. Férias' } },
  ],
});

test('HOLERITE: em 320/360/390 os dois cartões de natureza e todos os Aplicar ficam na largura útil', async t => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 800 }, { width: 390, height: 844 }]) {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport });
    await renderHolerite(page, NATURES_DATA(), { realCss: true });
    await openFolds(page);
    const medido = await page.evaluate(() => {
      const scroll = /** @type {HTMLElement} */ (document.getElementById('hol-scroll'));
      const scrollRect = scroll.getBoundingClientRect();
      const limite = scrollRect.left + scroll.clientWidth;
      const cards = [...document.querySelectorAll('#hol-natures .hol-nature')].map(card => {
        const cardRect = card.getBoundingClientRect();
        return {
          width: cardRect.width,
          left: cardRect.left,
          right: cardRect.right,
          selects: [...card.querySelectorAll('select')]
            .filter(el => /** @type {HTMLElement} */ (el).offsetParent !== null)
            .map(el => {
              const rect = el.getBoundingClientRect();
              return { width: rect.width, left: rect.left, right: rect.right };
            }),
          buttons: [...card.querySelectorAll('[data-nature-apply]')].map(el => {
            const rect = el.getBoundingClientRect();
            return { text: (el.textContent || '').trim(), left: rect.left, right: rect.right, width: rect.width };
          }),
        };
      });
      return {
        cards,
        limite,
        scrollClientWidth: scroll.clientWidth,
        scrollWidth: scroll.scrollWidth,
        innerWidth,
      };
    });

    assert.equal(medido.cards.length, 2, `${viewport.width}px: os dois cartões deveriam existir`);
    for (const [index, card] of medido.cards.entries()) {
      assert.ok(card.width <= medido.scrollClientWidth + 1,
        `${viewport.width}px: cartão ${index + 1} com ${card.width}px`);
      assert.ok(card.right <= medido.limite + 1,
        `${viewport.width}px: cartão ${index + 1} passa da largura útil`);
      for (const select of card.selects) {
        assert.ok(select.width > 0 && select.left >= card.left && select.right <= card.right + 1,
          `${viewport.width}px: select do cartão ${index + 1} fora do cartão`);
      }
      assert.equal(card.buttons.length, 1, `${viewport.width}px: cartão ${index + 1} sem Aplicar`);
      for (const button of card.buttons) {
        assert.equal(button.text, 'Aplicar');
        assert.ok(button.left >= card.left && button.right <= card.right + 1,
          `${viewport.width}px: Aplicar do cartão ${index + 1} fora do cartão`);
        assert.ok(button.right <= medido.limite + 1,
          `${viewport.width}px: Aplicar do cartão ${index + 1} fora da largura útil`);
      }
    }
    assert.ok(medido.scrollWidth <= medido.scrollClientWidth + 1,
      `${viewport.width}px: #hol-scroll rola ${medido.scrollWidth} contra ${medido.scrollClientWidth}`);
  }
});

test('HOLERITE: cabeçalho do histórico veste o token .dtable-hd e valores longos não quebram', async t => {
  const longHistory = {
    ...PAGE_DATA(),
    history: [
      { month: '2026-09', type: 'mensal', parcel: null, net: 123456789, savings: { previdencia: 98765432, fgts: 12345678, total: 111111110 } },
      { month: '2026-08', type: 'mensal', parcel: null, net: 98765432, savings: { previdencia: 87654321, fgts: 11234567, total: 98888888 } },
    ],
  };
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 800 }, { width: 390, height: 844 }, { width: 1440, height: 1000 }]) {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport });
    await renderHolerite(page, longHistory, { realCss: true });
    await openFolds(page);
    const medido = await page.evaluate(() => {
      const ths = [...document.querySelectorAll('.hol-hist thead th')];
      const muted = (() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--muted)';
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      })();
      const table = /** @type {HTMLElement} */ (document.querySelector('.hol-hist'));
      const scroll = /** @type {HTMLElement} */ (document.getElementById('hol-scroll'));
      return {
        muted,
        headers: ths.map(th => {
          const style = getComputedStyle(th);
          return {
            text: (th.textContent || '').trim(),
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            letterSpacing: style.letterSpacing,
            textTransform: style.textTransform,
            color: style.color,
            borderBottomWidth: style.borderBottomWidth,
            borderBottomStyle: style.borderBottomStyle,
            row: th.parentElement.getBoundingClientRect(),
            cell: th.getBoundingClientRect(),
          };
        }),
        cells: [...document.querySelectorAll('.hol-hist tbody td, .hol-hist tbody th')].map(el => ({
          text: (el.textContent || '').trim(),
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          whiteSpace: getComputedStyle(el).whiteSpace,
        })),
        tableRight: table.getBoundingClientRect().right,
        tableWidth: table.getBoundingClientRect().width,
        limite: scroll.getBoundingClientRect().left + scroll.clientWidth,
      };
    });

    assert.equal(medido.headers.length, 3, `${viewport.width}px: colunas do histórico`);
    for (const header of medido.headers) {
      assert.equal(header.fontSize, '12px', `${viewport.width}px: ${header.text} size`);
      assert.equal(header.fontWeight, '500', `${viewport.width}px: ${header.text} weight`);
      assert.equal(header.letterSpacing, '0.48px', `${viewport.width}px: ${header.text} tracking`);
      assert.equal(header.textTransform, 'uppercase', `${viewport.width}px: ${header.text} caixa`);
      assert.equal(header.color, medido.muted, `${viewport.width}px: ${header.text} cor`);
      assert.equal(header.borderBottomWidth, '1px', `${viewport.width}px: ${header.text} filete`);
      assert.equal(header.borderBottomStyle, 'solid', `${viewport.width}px: ${header.text} filete`);
      assert.ok(header.cell.left >= header.row.left - 0.5 && header.cell.right <= header.row.right + 0.5,
        `${viewport.width}px: ${header.text} fora da tabela`);
    }
    assert.ok(medido.tableRight <= medido.limite + 1,
      `${viewport.width}px: histórico passa da largura útil (${medido.tableWidth}px)`);
    for (const cell of medido.cells) {
      assert.ok(cell.scrollWidth <= cell.clientWidth + 1,
        `${viewport.width}px: célula «${cell.text}» cortada (${cell.scrollWidth}/${cell.clientWidth})`);
    }
  }
});
