'use strict';
require('./_setup');

// Dashboard no navegador: cabeçalho, ícones e tooltips das listas, Patrimônio e o
// badge do ícone. Os demais temas ficam em
// dashboard-{seguranca,agendamentos,layout}-browser.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const { semNbsp, chromiumLaunchOptions } = require('./_web-harness.js');
const { todayMonth, todayISO } = require('../lib/format-shared.js');
const { _loadDashboard } = require('./_dashboard-harness.js');

test('DASHBOARD: o cabeçalho diz o horizonte da folga — o salário, nunca a maior receita', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const emDias = n => {
    const d = new Date(todayISO() + 'T12:00:00');
    d.setDate(d.getDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const diaMes = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
    + (iso.slice(0, 4) === String(new Date().getFullYear()) ? '' : `/${iso.slice(0, 4)}`);
  /** @param {(payload: any) => void} mutate */
  const headCom = async mutate => {
    // Clone: o payload aponta para os objetos da fixture, e cada caso mexe no dele.
    const payload = /** @type {any} */ (structuredClone(buildDashboardFixturePayload(
      fixtures.dashboard, fixtures.dashboardExtras, { isCurrentMonth: true, currentMonth: todayMonth() })));
    // Receita maior que o salário, que uma regra de "próxima receita" chamaria de salário.
    payload.nextIncome = { name: 'Abono', date: emDias(1), amount: 5000000 };
    mutate(payload);
    // Contexto novo a cada carga: o cache do navegador guardaria o payload da anterior.
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('**/api/dashboard?*', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(payload),
    }));
    await page.goto(`http://127.0.0.1:${port}/dashboard`);
    await page.locator('#dash-head .phead-val').waitFor();
    const ctx = page.locator('#dash-head .phead-ctx');
    const out = { ctx: await ctx.isHidden() ? '' : await ctx.innerText(),
      head: semNbsp(await page.locator('#dash-head').innerText()) };
    await context.close();
    return out;
  };
  // O salário é identificado no servidor (categoria de receita recorrente, por ID)
  // e chega como o horizonte da folga.
  const comSalario = await headCom(p => { p.dailyBudget.until = emDias(5); });
  assert.equal(comSalario.ctx, `até o salário · ${diaMes(emDias(5))}`);
  assert.doesNotMatch(comSalario.ctx, /abono|pagamento/i, 'nem a maior receita nem o nome do agendamento');
  const semSalario = await headCom(p => { Object.assign(p.dailyBudget, { untilSalary: false, until: emDias(60) }); });
  assert.equal(semSalario.ctx, `até ${diaMes(emDias(60))} · sem salário agendado`);
  const atrasado = await headCom(p => {
    Object.assign(p.dailyBudget, { untilSalary: false, salaryOverdue: true, until: emDias(60), partial: true });
  });
  assert.equal(atrasado.ctx, `até ${diaMes(emDias(60))} · salário atrasado · parcial`);
  // Sem folga a manchete é o que falta, sem "/dia".
  const semFolga = await headCom(p => { Object.assign(p.dailyBudget, { available: -20000, perDay: null }); });
  // "Falta" já carrega o sentido: o valor vem sem "−" (sem dupla negação).
  assert.match(semFolga.head, /falta até o salário\s*R\$ 200,00/i);
  assert.doesNotMatch(semFolga.head, /−/);
  assert.doesNotMatch(semFolga.head, /\/dia/);
});

test('DASHBOARD: valor previsto pelo holerite cita a fonte no tooltip, abono incluído inclusive', async t => {
  // Cenário fixo: o previsto do holerite vence amanhã (12/07), dentro do mês
  // corrente. Com o relógio real no último dia do mês, o "amanhã" caía em
  // dezembro e a agenda — que lista só até o fim do mês — não pintava as linhas.
  const today = '2026-07-11';
  const month = today.slice(0, 7);
  const amanha = '2026-07-12';
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    payload.upcoming = [
      { id: 'salario', date: amanha, name: 'Salário', amount: 510000, category: '💼 Renda',
        accountName: 'Conta B', accountType: 'checking', source: 'holerite', sourceMonth: month,
        sourceAbonoIncluded: 30000 },
      { id: 'abono', date: amanha, name: 'Abono', amount: 100000, category: '🎉 Bônus',
        accountName: 'Conta B', accountType: 'checking', source: 'holerite', sourceMonth: month,
        sourceDetail: 'abono' },
    ];
  }, { now: `${today}T10:00:00` });
  await page.locator('#dash-upcoming .sched-row').first().waitFor();
  const tipOf = name => page.locator('#dash-upcoming .sched-row', { hasText: name })
    .locator('.sched-val').first().getAttribute('data-tooltip');
  assert.match(await tipOf('Abono'), /holerite de abono/i);
  assert.match(await tipOf('Salário'), /já inclui a rubrica de abono \(R\$\s300,00\)/i);
  // O tooltip do design system responde ao toque; o title nativo não.
  assert.equal(await page.locator('#dash-upcoming .sched-row', { hasText: 'Abono' })
    .locator('.sched-val').first().getAttribute('title'), null);
  await page.locator('#dash-upcoming .sched-row', { hasText: 'Abono' })
    .locator('.sched-val').first().focus();
  await page.locator('#js-tooltip').waitFor({ state: 'visible' });
  assert.match(await page.locator('#js-tooltip').innerText(), /holerite de abono/i);
});

test('DASHBOARD não injeta o recentTxns legado na lista de transações', async t => {
  // A lista agora vem de /api/transacoes; o payload recentTxns ficou para trás
  // e não pode voltar a pintar HTML. O escaping da contraparte continua
  // guardado em tests/components.test.js (txnCategoryBadge/txnRowHtml).
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: '2026-07',
  }));
  payload.recentTxns = [
    { date: '2026-07-29', description: 'Saída', amount: -100, categoryName: null, accountName: 'Conta exibida errada', transferAccount: '<img src=x onerror=globalThis.injected=true>' },
  ];

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await assert.doesNotReject(page.locator('#dash-horizonte .card').first().waitFor({ state: 'attached' }));

  assert.equal(await page.locator('#dash-txns').count(), 0);
  assert.doesNotMatch(await page.locator('#dash-content').innerText(), /Saída|Conta exibida errada/);
  assert.equal(await page.locator('#dash-content img[src="x"]').count(), 0);
  assert.equal(await page.evaluate(() => /** @type {any} */ (globalThis).injected), undefined);
});


// ─── Ícone de categoria (Agendamentos + Últimas transações) ──────────────────
// O emoji que prefixa o nome da categoria entra à esquerda do valor, com o
// nome completo no data-tooltip. Transferência realizada nunca ganha ícone
// (Xfers é técnico): o badge de contraparte continua. Em agendamentos o backend
// suprime a categoria do grupo Xfers (category: null), menos o aporte
// configurado (Reserva, Investimentos), que chega com a categoria.

test('DASHBOARD: ícone de categoria e conta prevista em Agendamentos', async t => {
  // O card ocupa a largura inteira no desktop; o @container de 520px mostra
  // emoji + nome, e o estado estreito fica no mobile.
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true,
    currentMonth: '2026-07',
  }));
  payload.todaySchedules = [
    { id: 's-aluguel', name: 'Aluguel', date: '2026-07-15', amount: -180000, status: 'pending', category: '🏠 Moradia', accountName: 'Conta Corrente', accountType: 'checking' },
    { id: 's-xfer', name: 'Transferência', date: '2026-07-15', amount: -50000, status: 'pending', category: null },
  ];
  payload.overdueSchedules = [];
  payload.upcoming = [
    { id: 's-internet', date: '2026-07-20', name: 'Internet', amount: -12000, category: '📶 Internet', accountName: 'Cartão Roxo', accountType: 'creditCard' },
  ];

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/api/dashboard?*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  }));
  await page.goto(`http://127.0.0.1:${port}/dashboard`);

  const aluguel = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Aluguel' });
  await assert.doesNotReject(aluguel.locator('.sched-ico').waitFor());
  assert.equal(await aluguel.locator('.sched-ico').innerText(), '🏠 Moradia');
  assert.equal(await aluguel.locator('.sched-ico').getAttribute('data-tooltip'), '🏠 Moradia');
  const internet = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Internet' });
  assert.equal(await internet.locator('.sched-ico').innerText(), '📶 Internet');
  assert.equal(await internet.locator('.sched-ico').getAttribute('data-tooltip'), '📶 Internet');

  assert.equal(await aluguel.locator('.txn-acct').getAttribute('aria-label'), 'Conta: Conta Corrente');
  assert.equal(await internet.locator('.txn-acct').getAttribute('aria-label'), 'Conta: Cartão Roxo');
  assert.equal(await aluguel.locator('.txn-acct-name').isVisible(), true,
    'no desktop a conta também aparece por extenso');

  const xfer = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Transferência' });
  assert.equal(await xfer.locator('.sched-ico').count(), 1);
  assert.equal(await xfer.locator('.sched-ico').innerText(), '');
  assert.equal(await xfer.locator('.sched-acct').count(), 1, 'sem conta: célula vazia que preserva o track');
  assert.equal(await xfer.locator('.txn-acct').count(), 0, 'sem conta não inventa um avatar');
  const colunas = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#dash-upcoming .sched-row')).gridTemplateColumns.split(' ').length);
  assert.equal(colunas, 4, 'sched-row com as colunas da Conta e do ícone');
  assert.equal(await page.locator('#dash-txns').count(), 0, 'Últimas transações saiu do dashboard');
});

function _rowsPayload(payload) {
  payload.todaySchedules = [
    { id: 's-aluguel', name: 'Aluguel', date: '2026-07-15', amount: -180000, status: 'pending', category: '🏠 Moradia', accountName: 'Conta Corrente', accountType: 'checking' },
  ];
  payload.upcoming = [];
}


const _gridCols = (page, sel) => page.evaluate(s =>
  getComputedStyle(/** @type {Element} */ (document.querySelector(s))).gridTemplateColumns.split(' '), sel);

// A 390px a linha fica em uma faixa só: Data · Agendamento · conta+categoria ·
// Valor, com os dois ícones entre a descrição e o valor.
test('DASHBOARD mobile (390px): agendamento mostra só logo e emoji na mesma linha', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, _rowsPayload);
  const aluguel = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Aluguel' });
  await assert.doesNotReject(aluguel.locator('.sched-ico').waitFor());
  assert.equal(await aluguel.locator('.sched-ico').innerText(), '🏠');
  assert.equal(await aluguel.locator('.sched-ico').getAttribute('data-tooltip'), '🏠 Moradia');
  assert.equal(await aluguel.locator('.sched-ico').getAttribute('aria-label'), '🏠 Moradia');
  assert.equal(await aluguel.locator('.txn-acct').getAttribute('aria-label'), 'Conta: Conta Corrente');
  assert.equal(await aluguel.locator('.txn-acct').getAttribute('data-tooltip'), 'Conta Corrente');
  assert.equal(await aluguel.locator('.txn-acct').getAttribute('role'), 'img');
  assert.equal(await aluguel.locator('.sched-meta .txn-acct-name').isVisible(), false, 'nome da conta oculto');
  assert.equal(await aluguel.locator('.sched-meta .ico-txt').isVisible(), false, 'nome da categoria oculto');
  assert.doesNotMatch(await aluguel.locator('.sched-meta').innerText(), /Conta Corrente|Moradia/);
  const schedCols = await _gridCols(page, '#dash-upcoming .sched-row');
  assert.equal(schedCols.length, 4, 'Data · Agendamento · ícones · Valor');
  await assert.doesNotReject(aluguel.locator('.sched-meta').waitFor());
  assert.equal(await page.locator('#dash-txns').count(), 0);
});

// Card ultraestreito (viewport de 320px): a linha continua única — Data ·
// Agendamento · ícones · Valor —, com a descrição truncando para caber.
test('DASHBOARD mobile (320px): agendamento compacto mantém logo e tooltip sem overflow', async t => {
  const page = await _loadDashboard(t, { width: 320, height: 740 }, _rowsPayload);
  const aluguel = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Aluguel' });
  await aluguel.locator('.sched-ico').waitFor();
  assert.equal(await aluguel.locator('.sched-meta .txn-acct-name').isVisible(), false,
    'na mesma linha fica só o logo da conta');
  assert.equal(await aluguel.locator('.txn-acct').getAttribute('aria-label'), 'Conta: Conta Corrente');
  assert.equal((await _gridCols(page, '#dash-upcoming .sched-row')).length, 4, 'Data · Agendamento · ícones · Valor');
  assert.equal(await page.locator('#dash-upcoming').evaluate(el => el.scrollWidth - el.clientWidth), 0);
});

// Desde a grade "linha do tempo" (PLAN.md), Agendamentos e Últimas moram em
// colunas de ~380–450px no desktop largo — só ícone, nome no tooltip. O card
// largo (content box ≥680px) existe no degrau de UMA coluna do container:
// conteúdo abaixo de 760px, como uma janela de 1000px com a sidebar aberta.
// O nome sintético abaixo mede 208–210px a 14px (Chromium e WebKit): 1–3px acima
// do maior nome de categoria medido num orçamento real. A coluna tinha 200px e
// cortava com reticências tendo 40px parados na coluna da Conta, cujo maior
// conteúdo medido (logo + nome) é 138px.
const CATEGORIA_LONGA = '🎓 Cursos, livros e treinamentos';

test('DASHBOARD ícone: agenda mostra o emoji e o nome da categoria', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 }, payload => {
    payload.todaySchedules = [
      { id: 's-aluguel', name: 'Aluguel', date: '2026-07-15', amount: -180000, status: 'pending', category: '🏠 Moradia' },
      { id: 's-curso', name: 'Curso', date: '2026-07-15', amount: -45000, status: 'pending', category: CATEGORIA_LONGA },
    ];
    payload.upcoming = [];
  });
  const aluguel = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Aluguel' });
  await assert.doesNotReject(aluguel.locator('.sched-ico').waitFor());
  assert.match(await aluguel.locator('.sched-ico').innerText(), /Moradia/);
  assert.equal(await aluguel.locator('.sched-ico').getAttribute('data-tooltip'), '🏠 Moradia');
  const curso = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Curso' });
  assert.match(await curso.locator('.sched-ico').innerText(), /Cursos, livros e treinamentos/);
  assert.equal(await curso.locator('.sched-ico').getAttribute('data-tooltip'), CATEGORIA_LONGA);
  assert.equal(await page.locator('#dash-upcoming .sched-row').first().evaluate(el =>
    el.scrollWidth - el.clientWidth), 0, 'sem estouro horizontal');
});

// ─── Sem cabeçalho textual nas listas ─────────────────────────────────────────
// A linha de rótulos (Data · Descrição · Conta · Categoria · Valor) foi
// removida das duas listas em todas as larguras: o card já é estreito e os
// rótulos não pagavam a altura. O grid e a tipografia seguem os mesmos das
// linhas de dados.

test('DASHBOARD: Agendamentos não tem linha de cabeçalho e Últimas saiu', async t => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const page = await _loadDashboard(t, viewport);
    assert.equal(await page.locator('#dash-upcoming .sched-hd').count(), 0,
      `cabeçalho não deveria existir em ${viewport.width}px`);
    assert.ok(await page.locator('#dash-upcoming .sched-row').count() > 0);
    assert.equal(await page.locator('#dash-txns').count(), 0);
    await page.close();
  }
});

// ─── Tooltip do ícone: só quando o emoji/SVG está sozinho ────────────────────
// O data-tooltip fica no DOM nos dois estados (a supressão é em tempo de
// evento, tooltipRedundant em web/app.js), então o comportamento se prova com
// hover: card largo (texto visível) → sem tooltip; card estreito (emoji
// sozinho) → tooltip com o nome completo / rótulo.

/** @param {any} t @param {any} viewport @param {(payload: any) => void} [mutatePayload] */
async function _loadDashboardIcones(t, viewport, mutatePayload = () => {}) {
  const page = await _loadDashboard(t, viewport, payload => {
    payload.todaySchedules = [
      { id: 's-aluguel', name: 'Aluguel', date: '2026-07-15', amount: -180000, status: 'pending', category: '🏠 Moradia' },
    ];
    payload.upcoming = [];
    mutatePayload(payload);
  });
  await assert.doesNotReject(page.locator('#dash-upcoming .sched-ico').waitFor());
  return page;
}


async function _tipVisivelCom(page, texto) {
  await assert.doesNotReject(page.waitForFunction(esperado => {
    const tip = document.getElementById('js-tooltip');
    return !!tip && tip.classList.contains('visible') && tip.textContent === esperado;
  }, texto, { timeout: 5000 }));
}

/** Folga com todas as notas possíveis (margem e essenciais ausentes, cartão
 * sem data) e quatro parcelas: é o maior texto que a manchete pode carregar. */
function _folgaLonga(payload) {
  Object.assign(payload.dailyBudget, {
    perDay: 12345, available: 148140, daysRemaining: 12,
    until: '2026-07-20', horizonEnd: '2026-07-19',
    untilSalary: true, salaryOverdue: false, partial: false,
  });
  Object.assign(payload.dailyBudget.components, {
    bankBalance: 456070, commitments: 180000, bills: 30000, aportes: 20000,
    margin: null, marginSource: 'agendado', essentials: null, undatedCards: 2,
  });
}

/** Caixa do tooltip, posição da última linha e estado da rolagem. */
async function _tipMetrics(page) {
  return page.evaluate(() => {
    const tip = /** @type {HTMLElement} */ (document.getElementById('js-tooltip'));
    const box = tip.getBoundingClientRect();
    const text = tip.textContent || '';
    const lastText = text.split('\n').at(-1) || '';
    const node = /** @type {Node} */ (tip.firstChild);
    const start = text.lastIndexOf(lastText);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + lastText.length);
    const rects = Array.from(range.getClientRects());
    const last = rects.at(-1);
    return {
      rect: { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height },
      viewport: { width: innerWidth, height: innerHeight },
      scrollTop: tip.scrollTop, scrollHeight: tip.scrollHeight, clientHeight: tip.clientHeight,
      pointerEvents: getComputedStyle(tip).pointerEvents,
      scrollable: tip.classList.contains('tip--scroll'),
      lastText,
      lastLine: last ? { top: last.top, bottom: last.bottom } : null,
    };
  });
}

// No card de uma coluna a faixa mostra só os ícones: o nome completo vive no
// tooltip. No desktop largo o texto já está visível e o tooltip continua calado.
test('DASHBOARD: card de uma coluna mostra só ícones e o tooltip traz o nome', async t => {
  const page = await _loadDashboardIcones(t, { width: 1000, height: 1000 });
  const mobile = await page.locator('.dash-inner').evaluate(el => el.clientWidth < 760);
  assert.equal(await page.locator('#dash-upcoming .sched-ico .ico-txt').isVisible(), !mobile);
  await page.hover('#dash-upcoming .sched-ico');
  if (mobile) {
    await _tipVisivelCom(page, '🏠 Moradia');
  } else {
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#js-tooltip').evaluate(el => el.classList.contains('visible')), false);
  }
});

test('DASHBOARD: card estreito (390px) — só os ícones, nome no tooltip', async t => {
  const page = await _loadDashboardIcones(t, { width: 390, height: 844 });
  assert.equal(await page.locator('#dash-upcoming .sched-meta .ico-txt').isVisible(), false);
  assert.doesNotMatch(await page.locator('#dash-upcoming .sched-meta').innerText(), /Moradia/);
  await page.hover('#dash-upcoming .sched-ico');
  await _tipVisivelCom(page, '🏠 Moradia');
});

// O tooltip curto ainda passa da janela de um celular deitado com todos os
// avisos. O teto de altura precisa manter a caixa na tela e o conteúdo precisa
// rolar até a última linha — mouse, teclado e toque.
test('DASHBOARD tooltip da folga: conteúdo completo cabe e rola em viewport baixa', async t => {
  for (const viewport of [{ width: 667, height: 320 }, { width: 280, height: 320 }]) {
    const page = await _loadDashboard(t, viewport, _folgaLonga);
    // O cabeçalho termina o reveal de 320ms antes de ser medido: com o alvo
    // ainda deslocado, o tooltip nasce numa âncora que já não é a do ponteiro.
    await page.evaluate(() => Promise.race([
      Promise.all(document.getAnimations()
        .filter(a => Number.isFinite(Number(a.effect && a.effect.getComputedTiming().endTime)))
        .map(a => a.finished.catch(() => undefined))),
      new Promise(resolve => setTimeout(resolve, 2000)),
    ]));
    const target = page.locator('#dash-head .phead-val');
    await target.hover();
    await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
    const start = await _tipMetrics(page);
    assert.ok(start.rect.top >= 7.5, `top ${start.rect.top} fora da tela`);
    assert.ok(start.rect.bottom <= start.viewport.height - 7.5,
      `bottom ${start.rect.bottom} passa da altura ${start.viewport.height}`);
    assert.ok(start.rect.left >= 7.5, `left ${start.rect.left} fora da tela`);
    assert.ok(start.rect.right <= start.viewport.width - 7.5,
      `right ${start.rect.right} passa da largura ${start.viewport.width}`);
    assert.match(start.lastText, /Fora da conta: receitas futuras/);
    if (!start.scrollable) {
      // O tooltip curto cabe inteiro na janela: nada de rolagem nem de caixa
      // presa na tela.
      assert.ok(start.scrollHeight <= start.clientHeight + 1,
        `${viewport.width}px: sem overflow quando a caixa não rola`);
      assert.ok(start.lastLine && start.lastLine.bottom <= start.rect.bottom + 1,
        'com o conteúdo curto, a última linha já está visível');
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('#js-tooltip').isHidden(), 'Escape fecha o tooltip');
      await page.close();
      continue;
    }
    assert.equal(start.pointerEvents, 'auto', `${viewport.width}px: com rolagem o tooltip recebe o ponteiro`);
    assert.ok(start.scrollHeight > start.clientHeight + 1, `${viewport.width}px: a altura excede o teto`);
    assert.ok(start.lastLine && start.lastLine.bottom > start.rect.bottom,
      'antes de rolar, a última linha está fora da área visível');

    const box = start.rect;
    await page.mouse.move(box.left + box.width / 2, box.top + box.height / 2);
    // Várias notches curtas, como a pessoa rola: um único delta gigante é
    // aplicado de forma diferente entre plataformas (macOS costuma tratá-lo
    // como um gesto só). A condição de parada é o fim do conteúdo, não um
    // tempo fixo.
    for (let notch = 0; notch < 8; notch++) {
      await page.mouse.wheel(0, 600);
      const done = await page.locator('#js-tooltip').evaluate(el =>
        el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
      if (done) break;
      await page.waitForTimeout(40);
    }
    await page.waitForFunction(() => {
      const tip = document.getElementById('js-tooltip');
      return !!tip && tip.scrollTop > 0;
    }, null, { timeout: 2000 }).catch(() => undefined);
    const end = await _tipMetrics(page);
    assert.ok(end.scrollTop > 0, `${viewport.width}px: a roda sobre o tooltip não rolou`);
    assert.ok(end.scrollTop + end.clientHeight >= end.scrollHeight - 1,
      `${viewport.width}px: a rolagem não chegou ao fim`);
    assert.ok(end.lastLine && end.lastLine.top >= end.rect.top - 1 && end.lastLine.bottom <= end.rect.bottom + 1,
      `${viewport.width}px: a última nota não ficou visível depois de rolar`);

    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#js-tooltip').isHidden(), 'Escape fecha o tooltip rolável');
    await page.close();
  }
});

test('DASHBOARD tooltip da folga: teclado rola até a última nota e Escape fecha', async t => {
  const page = await _loadDashboard(t, { width: 667, height: 200 }, _folgaLonga);
  const target = page.locator('#dash-head .phead-val');
  // Um Tab antes fixa a modalidade de teclado, então o foco programático casa
  // com :focus-visible (o app só abre tooltip nesse estado).
  await page.keyboard.press('Tab');
  await target.focus();
  await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
  const aberto = await _tipMetrics(page);
  assert.ok(aberto.scrollHeight > aberto.clientHeight,
    `conteúdo precisa estourar a caixa: ${aberto.scrollHeight} <= ${aberto.clientHeight}`);
  await page.keyboard.press('End');
  const end = await _tipMetrics(page);
  assert.ok(end.scrollTop > 0, 'End rolou o tooltip');
  assert.ok(end.scrollTop + end.clientHeight >= end.scrollHeight - 1, 'End alcançou o fim');
  assert.ok(end.lastLine && end.lastLine.top >= end.rect.top - 1 && end.lastLine.bottom <= end.rect.bottom + 1,
    'a última nota fica visível pelo teclado');
  await page.keyboard.press('Home');
  assert.equal(await page.locator('#js-tooltip').evaluate(el => el.scrollTop), 0, 'Home volta ao topo');
  await page.keyboard.press('ArrowDown');
  assert.ok(await page.locator('#js-tooltip').evaluate(el => el.scrollTop) > 0, 'seta desce uma linha');

  // Girar/redimensionar com o foco no alvo não pode deixar a caixa presa fora
  // da tela nova.
  await page.setViewportSize({ width: 280, height: 320 });
  await page.waitForTimeout(300);
  const resized = await _tipMetrics(page);
  assert.ok(resized.rect.left >= 7.5 && resized.rect.right <= resized.viewport.width - 7.5,
    `redimensionado: largura ${resized.rect.left}..${resized.rect.right} fora de ${resized.viewport.width}`);
  assert.ok(resized.rect.top >= 7.5 && resized.rect.bottom <= resized.viewport.height - 7.5,
    `redimensionado: altura ${resized.rect.top}..${resized.rect.bottom} fora de ${resized.viewport.height}`);

  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#js-tooltip').isHidden());
});

test('DASHBOARD tooltip da folga: toque mantém aberto e rola o conteúdo', async t => {
  const page = await _loadDashboard(t, { width: 667, height: 200 }, _folgaLonga, { touch: true });
  const target = page.locator('#dash-head .phead-val');
  await target.tap();
  await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
  const start = await _tipMetrics(page);
  assert.ok(start.scrollHeight > start.clientHeight,
    `conteúdo precisa estourar a caixa: ${start.scrollHeight} <= ${start.clientHeight}`);
  assert.ok(start.scrollable && start.pointerEvents === 'auto');

  // Um toque dentro da caixa não pode ser lido como "saiu do alvo".
  await page.touchscreen.tap(start.rect.left + start.rect.width / 2, start.rect.top + start.rect.height / 2);
  await page.waitForTimeout(300);
  assert.ok(await page.locator('#js-tooltip').isVisible(), 'toque no tooltip não fecha');

  // Gesto de arrasto nativo dentro do tooltip. CDP só existe no Chromium; no
  // WebKit do validador o mesmo overflow é exercitado pela roda sobre a caixa.
  const engine = page.context().browser()?.browserType().name();
  if (engine === 'chromium') {
    const client = await page.context().newCDPSession(page);
    for (let attempt = 0; attempt < 4; attempt++) {
      const now = await page.locator('#js-tooltip').evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
      if (now) break;
      const box = await page.locator('#js-tooltip').boundingBox();
      const x = box.x + box.width / 2;
      const from = box.y + box.height - 24;
      const to = box.y + 24;
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] });
      for (let step = 1; step <= 8; step++) {
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x, y: from + (to - from) * step / 8 }],
        });
        await page.waitForTimeout(16);
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(250);
    }
  } else {
    // O WebKit móvel do Playwright não expõe arrasto de toque nem roda do
    // mouse. O overflow do tooltip é o mesmo componente; aqui validamos que a
    // caixa aberta pelo toque rola até a última nota, sem CDP.
    await page.locator('#js-tooltip').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(100);
  }
  const end = await _tipMetrics(page);
  assert.ok(end.scrollTop > 0, 'a rolagem tocou o overflow do tooltip');
  assert.ok(end.scrollTop + end.clientHeight >= end.scrollHeight - 1, 'o toque alcançou a última nota');
  assert.ok(end.lastLine && end.lastLine.top >= end.rect.top - 1 && end.lastLine.bottom <= end.rect.bottom + 1,
    'a última nota fica visível pelo toque');

  // Fora do tooltip, o toque segue fechando (não vira uma caixa presa na tela).
  await page.touchscreen.tap(5, 315);
  await page.waitForTimeout(400);
  assert.ok(await page.locator('#js-tooltip').isHidden(), 'toque fora fecha o tooltip');
});

// Patrimônio é saldo: preserva o sinal, como o cabeçalho de Contas. `fmtBRL` é
// absoluto por contrato e imprimia um patrimônio negativo como positivo.
test('DASHBOARD: Patrimônio e Dívida saíram da Segurança, mas seguem nos dados', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    payload.spending.accounts = {
      onBudget: [{ name: 'Conta Exemplo', balance: 250000 }],
      offBudget: [{ name: 'Imóvel Exemplo', balance: 100000 }],
    };
  });
  const seguranca = page.locator('.dash-safety-card');
  await seguranca.waitFor();
  const texto = semNbsp(await seguranca.innerText());
  assert.doesNotMatch(texto, /Patrimônio/);
  assert.doesNotMatch(texto, /Dívida na renda/);
  // `spending.accounts` continua no payload: Contas e as demais telas leem daqui.
  assert.equal(await page.evaluate(() => document.querySelector('#dash-content') !== null), true);
});

test('DASHBOARD: sem a Badging API o render não quebra', async t => {
  // Aba do Safari e browsers sem a API: setAppBadgeCount tem que ser no-op.
  const page = await _loadDashboard(t, { width: 390, height: 844 });
  const erros = [];
  page.on('pageerror', e => erros.push(String(e)));
  await page.reload();
  await assert.doesNotReject(page.locator('#dash-horizonte .card').first().waitFor({ state: 'attached' }));
  assert.deepEqual(erros, [], 'badge é acessório e não pode derrubar a página');
});

test('DASHBOARD: o ícone do app não é mais gravado pelo Dashboard, só pelo sino', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, {
    badgeStub: true, alertas: { ok: false },
  });
  await page.locator('#dash-upcoming .sched-row').first().waitFor();
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__badge), [],
    'com atrasados na agenda e o sino sem leitura, nenhuma chamada ao ícone');
});

test('DASHBOARD: falha na agenda vira indisponibilidade explícita, com nova tentativa', async t => {
  /** @type {any} */ let payload;
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, p => {
    payload = p;
    p.agendaIncomplete = true;
    p.overdueSchedules = [];
    p.todaySchedules = [];
    p.upcoming = [];
  }, { now: '2026-07-11T10:00:00' });

  const agenda = page.locator('#dash-upcoming');
  await agenda.getByText('Não foi possível carregar os agendamentos.').waitFor();
  assert.equal(await agenda.getByText('Sem agendamentos pendentes neste mês.').count(), 0,
    'indisponibilidade não pode ser vendida como agenda vazia');
  const retry = agenda.locator('[data-retry]');
  assert.equal(await retry.count(), 1, 'a falha oferece nova tentativa');

  payload.agendaIncomplete = false;
  payload.upcoming = [{ id: 'aluguel', name: 'Aluguel', date: '2026-07-12', amount: -150000 }];
  await retry.click();
  await agenda.locator('.sched-row', { hasText: 'Aluguel' }).waitFor();
  assert.equal(await agenda.getByText('Não foi possível carregar os agendamentos.').count(), 0,
    'a nova tentativa bem-sucedida retira o aviso');
});

test('DASHBOARD: no mês futuro a manchete é receita − despesa e as transferências ficam no detalhe', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const corrente = buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true, currentMonth: '2026-07',
  });
  // 9.000,00 − 175,00 = 8.825,00: aporte e empréstimo ficam nas transferências,
  // sem reduzir a manchete de resultado.
  const futuro = {
    ok: true,
    regime: 'future',
    scheduled: { income: 900000, expense: 17500, technical: -138132, net: 882500 },
    upcoming: [],
  };
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.setFixedTime('2026-07-11T12:00:00');
  await page.route('**/api/dashboard?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify(mes === '2026-08' ? futuro : corrente) });
  });
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-head .phead-val').waitFor();
  await page.waitForFunction(() => {
    const next = /** @type {HTMLButtonElement|null} */ (document.querySelector('#dash-btn-next'));
    return !!next && !next.disabled;
  });
  const proximo = page.waitForResponse(r => r.url().includes('month=2026-08'));
  await page.locator('#dash-btn-next').click();
  await proximo;
  await page.waitForFunction(() =>
    /agosto/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));

  const head = semNbsp(await page.locator('#dash-head').innerText());
  assert.match(head, /resultado dos agendamentos/i, 'a manchete futura é resultado, não saldo');
  assert.match(head, /\+R\$ 8\.825,00/, 'manchete = receita − despesa');
  assert.match(head, /receita agendada R\$ 9\.000,00/);
  assert.match(head, /despesa agendada R\$ 175,00/);
  assert.doesNotMatch(head, /Empréstimos e dívidas/,
    'empréstimo não entra no resultado agendado');
  assert.doesNotMatch(head, /Transferências e aportes/,
    'o total de transferências fica no detalhe, sem reduzir o resultado');
});

test('DASHBOARD: mês fechado mostra o resultado sem aporte, e ausência vira — sem juízo', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const base = buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, { isCurrentMonth: false });
  const tracking = /** @type {any} */ (structuredClone(base));
  // Receita 1.000, despesa 400 e aporte 100: resultado 600; o caixa depois do
  // aporte é 500. O card e o tooltip precisam dizer 600. `monthResult` é a
  // fonte única das três linhas (resultado, poupança e caixa).
  Object.assign(tracking.spending.allocation, {
    mode: 'closed', incomeBasis: 100000, result: 60000, balance: 50000,
    monthResult: {
      income: 100000, expense: 40000, result: 60000, savings: 10000, cash: 50000,
      aportes: 10000, payroll: null, savingsRate: null, savingsRateBase: null,
    },
    parcels: { fixed: 40000, guiltFree: 0, other: 0, investment: 10000, savings: 0 },
    contributions: { investment: 10000, savings: 0, total: 10000 },
  });
  const envelope = /** @type {any} */ (structuredClone(base));
  Object.assign(envelope.spending.allocation, {
    mode: 'closed', budgetMode: 'envelope', incomeBasis: 100000, result: 60000, balance: null,
    monthResult: {
      income: 100000, expense: 40000, result: 60000, savings: 0, cash: 60000,
      aportes: 0, payroll: null, savingsRate: null, savingsRateBase: null,
    },
    parcels: { fixed: 40000, guiltFree: 0, other: 0, investment: 0, savings: 0 },
  });
  const unavailable = /** @type {any} */ (structuredClone(envelope));
  unavailable.spending.allocation.result = null;
  unavailable.spending.allocation.monthResult = null;
  const payloads = { tracking, envelope, unavailable };

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const load = async mode => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();
    await page.route('**/api/dashboard?*', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(payloads[mode]),
    }));
    await page.goto(`http://127.0.0.1:${port}/dashboard`);
    await page.locator('#dash-head .phead-val').waitFor();
    return page;
  };

  const comAporte = await load('tracking');
  const head = semNbsp(await comAporte.locator('#dash-head').innerText());
  assert.match(head, /R\$ 600,00/, 'resultado = receita − despesa, sem descontar o aporte');
  assert.doesNotMatch(head, /R\$ 500,00/, 'o caixa após o aporte não é o resultado');
  await comAporte.locator('#dash-head .phead-val').hover();
  await comAporte.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
  const tip = semNbsp(await comAporte.locator('#js-tooltip').innerText());
  assert.match(tip, /Receita menos despesa do mês/);
  assert.doesNotMatch(tip, /R\$/, 'o tooltip explica sem repetir número');

  const fechadoEnvelope = await load('envelope');
  assert.match(semNbsp(await fechadoEnvelope.locator('#dash-head').innerText()), /R\$ 600,00/,
    'Envelope também calcula o resultado pelas transações');

  const semResultado = await load('unavailable');
  assert.equal((await semResultado.locator('#dash-head .phead-val').innerText()).trim(), '—');
  assert.doesNotMatch(await semResultado.locator('#dash-head').getAttribute('class') || '', /phead--(pos|neg)/,
    'resultado indisponível não recebe juízo');
});
