'use strict';
require('./_setup');

// Dashboard no navegador: ação "Pular" nas linhas de Agendamentos.
const { test } = require('node:test');
const AxeBuilder = require('@axe-core/playwright').default;
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { _loadDashboard } = require('./_dashboard-harness.js');

const TODAY = '2026-07-06'; // segunda; a semana termina em 12/07 (domingo)
// Desktop e celular DEITADO: são as larguras em que o "Pular" aparece (no
// celular de pé ele sai do layout — ver o teste de portrait abaixo).
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 844, height: 390 }];
const PORTRAIT = { width: 390, height: 844 };
const TABLET = { width: 768, height: 1024 };

function seed(payload) {
  payload.overdueSchedules = [{ id: 'late', name: 'Atrasada', date: '2026-07-04', amount: -1000, daysLate: 2 }];
  payload.todaySchedules = [{ id: 'pago-hoje', name: 'Pago hoje', date: TODAY, amount: -900, status: 'paid' }];
  payload.upcoming = [
    { id: 'aluguel', name: 'Aluguel', date: '2026-07-12', amount: -150000 },
    { id: 'tx-futura', name: 'Compra futura', date: '2026-07-10', amount: -5000, kind: 'future-transaction' },
    { id: 'semanal', name: 'Semanal', date: '2026-07-07', amount: -2000 },
    { id: 'semanal', name: 'Semanal', date: '2026-07-14', amount: -2000 },
    { id: 'late', name: 'Atrasada', date: '2026-07-09', amount: -1000 },
    { id: 'sem-id', name: 'Projeção', date: '2026-07-08', amount: -700 },
  ];
  delete payload.upcoming.at(-1).id;
}

/** Cinco próximos distintos (sem atrasados nem hoje): a compacta mostra 3 e o
 * resto precisa continuar alcançável — com o mesmo "Pular" — no próprio card. */
function seedLongUpcoming(payload) {
  payload.overdueSchedules = [];
  payload.todaySchedules = [];
  payload.upcoming = ['Aluguel', 'Internet', 'Luz', 'Escola', 'Seguro'].map((name, i) => ({
    id: `s${i + 1}`, name,
    date: i < 3 ? `2026-07-0${7 + i}` : `2026-07-${13 + (i - 3)}`,
    amount: -1000 * (i + 1),
  }));
}

const ROW = '#dash-upcoming .sched-row';
const rowOf = (page, text) => page.locator(ROW, { hasText: text });
const pressed = (page, text) => rowOf(page, text).first().locator('button.sched-select').getAttribute('aria-pressed');
/** Seleciona a linha (clique) e devolve o botão Pular dela. */
async function select(page, text) {
  await rowOf(page, text).first().locator('.sched-name-text').click();
  return rowOf(page, text).first().locator('button.sched-skip');
}

/** Intercepta o POST; devolve o que o servidor recebeu e permite responder. */
async function stubSkip(page, payload, respond) {
  const posts = [];
  await page.route('**/api/schedule-skip', async route => {
    posts.push(JSON.parse(route.request().postData()));
    const { status, body } = respond(posts.at(-1));
    if (status === 200) payload.upcoming = payload.upcoming.filter(r => r.id !== posts.at(-1).id);
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  return posts;
}

test('DASHBOARD: "Pular" não aparece por padrão e só na linha selecionada, com rótulo próprio', async t => {
  for (const viewport of VIEWPORTS) {
    const page = await _loadDashboard(t, viewport, seed, { now: `${TODAY}T10:00:00` });
    await page.locator(ROW).first().waitFor();
    const visible = () => page.locator('#dash-upcoming button.sched-skip:visible').count();
    assert.equal(await visible(), 0, `${viewport.width}px: nenhum botão por padrão`);

    const button = await select(page, 'Aluguel');
    assert.equal(await visible(), 1, `${viewport.width}px: só o da linha selecionada`);
    assert.equal(await pressed(page, 'Aluguel'), 'true');
    assert.equal(await button.getAttribute('aria-label'), 'Pular agendamento Aluguel');
    assert.equal(await page.locator('#dash-upcoming [title]').count(), 0, 'sem title= nativo');
    const box = await button.boundingBox();
    assert.ok(box.width >= 24 && box.height >= 24, `${viewport.width}px: alvo de toque ≥ 24px`);
    const row = await rowOf(page, 'Aluguel').boundingBox();
    assert.ok(box.x >= row.x && box.x + box.width <= row.x + row.width + 1, `${viewport.width}px: botão dentro da linha`);
  }
});

test('DASHBOARD: "Pular" fora do layout no celular de pé e visível em landscape, tablet e desktop', async t => {
  const cases = [
    { viewport: PORTRAIT, visivel: false },
    { viewport: VIEWPORTS[1], visivel: true },
    { viewport: TABLET, visivel: true },
    { viewport: VIEWPORTS[0], visivel: true },
  ];
  for (const { viewport, visivel } of cases) {
    const at = `${viewport.width}x${viewport.height}`;
    const page = await _loadDashboard(t, viewport, seed, { now: `${TODAY}T10:00:00` });
    await page.locator(ROW).first().waitFor();
    const button = await select(page, 'Aluguel');
    assert.equal(await button.isVisible(), visivel, `${at}: visibilidade do Pular`);
    if (visivel) {
      const box = await button.boundingBox();
      assert.ok(box && box.width >= 24 && box.height >= 24, `${at}: alvo de toque ≥ 24px`);
      const row = await rowOf(page, 'Aluguel').boundingBox();
      assert.ok(box.x >= row.x && box.x + box.width <= row.x + row.width + 1, `${at}: botão dentro da linha`);
      continue;
    }
    // display:none não reserva espaço: a linha da atrasada (nome + selo de dias,
    // a mais apertada do card) continua no formato compacto de uma faixa, sem
    // uma linha extra reservada para o "Pular".
    const apertada = await rowOf(page, 'Atrasada').first().boundingBox();
    assert.ok(apertada.height <= 70, `${at}: linha com selo cabe na faixa compacta (${apertada.height}px)`);
    assert.equal(await button.boundingBox(), null, `${at}: sem caixa, nada de espaço reservado`);
    assert.equal(await page.locator('#dash-upcoming').evaluate(el => el.scrollWidth - el.clientWidth), 0, `${at}: sem overflow horizontal`);
  }
});

test('DASHBOARD: selecionar não muda a altura da linha (844px, deitado)', async t => {
  const page = await _loadDashboard(t, VIEWPORTS[1], seed, { now: `${TODAY}T10:00:00` });
  await page.locator(ROW).first().waitFor();
  const before = (await rowOf(page, 'Aluguel').boundingBox()).height;
  await select(page, 'Aluguel');
  const after = (await rowOf(page, 'Aluguel').boundingBox()).height;
  assert.ok(Math.abs(after - before) <= 2, `altura ${before} → ${after}`);
});

// A barra da seleção é um `box-shadow: inset 3px 0 0 var(--accent)` na borda
// esquerda da LINHA: sem calha ela nascia colada no primeiro pixel da data. A
// calha fica reservada em toda linha o tempo todo; se existisse só na
// selecionada, a data andaria 8px ao tocar.
test('DASHBOARD: a calha da barra de seleção separa a data e não a desloca', async t => {
  for (const viewport of VIEWPORTS) {
    const page = await _loadDashboard(t, viewport, seed, { now: `${TODAY}T10:00:00` });
    await page.locator(ROW).first().waitFor();
    const rows = page.locator(ROW);
    /** Calha de uma linha: x da data menos x da borda esquerda da linha.
     * @param {number} i @returns {Promise<number>} */
    const calha = i => rows.nth(i).evaluate(row =>
      Math.round((
        /** @type {Element} */(row.querySelector('.sched-date')).getBoundingClientRect().left
        - row.getBoundingClientRect().left
      ) * 10) / 10);

    const antes = [];
    for (let i = 0; i < await rows.count(); i++) antes.push(await calha(i));
    for (const gap of antes) {
      assert.ok(gap >= 6, `${viewport.width}px: data a ${gap}px da borda esquerda da linha (mínimo 6)`);
    }
    assert.equal(new Set(antes).size, 1,
      `${viewport.width}px: calha desigual entre as linhas: ${JSON.stringify(antes)}`);

    const dateBefore = await rowOf(page, 'Aluguel').first().locator('.sched-date').boundingBox();
    await select(page, 'Aluguel');
    assert.equal(await rowOf(page, 'Aluguel').first().locator('.sched-select').getAttribute('aria-pressed'), 'true');
    const dateAfter = await rowOf(page, 'Aluguel').first().locator('.sched-date').boundingBox();
    assert.ok(Math.abs(dateAfter.x - dateBefore.x) < 0.5 && Math.abs(dateAfter.width - dateBefore.width) < 0.5,
      `${viewport.width}px: a data andou ao selecionar (${dateBefore.x} → ${dateAfter.x})`);
    // A calha não empurra o conteúdo: data, título e rodapé seguem no mesmo x.
    const bordas = await page.evaluate(() => {
      /** @param {Element} el @returns {number} */
      const x = el => el.getBoundingClientRect().left;
      const q = /** @param {string} s @returns {Element} */ s => /** @type {Element} */ (document.querySelector(s));
      return {
        data: x(q('#dash-upcoming .sched-row .sched-date')),
        titulo: x(q('#dash-upcoming .upc-hd')),
        rodape: x(q('#dash-upcoming .sched-total')),
      };
    });
    assert.equal(new Set(Object.values(bordas).map(v => Math.round(v * 10) / 10)).size, 1,
      `${viewport.width}px: o texto do card saiu do lugar: ${JSON.stringify(bordas)}`);
    const selected = await rowOf(page, 'Aluguel').first().evaluate(row => getComputedStyle(row).boxShadow);
    assert.match(selected, /inset/, 'a barra continua sendo o inset da linha');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      `${viewport.width}px: a calha criou scroll horizontal`);
  }
});

test('DASHBOARD: selecionar outra linha, reclicar, Escape e clique fora desselecionam', async t => {
  for (const viewport of VIEWPORTS) {
    const page = await _loadDashboard(t, viewport, seed, { now: `${TODAY}T10:00:00` });
    await page.locator(ROW).first().waitFor();
    const visible = () => page.locator('#dash-upcoming button.sched-skip:visible').count();

    await select(page, 'Aluguel');
    await select(page, 'Atrasada');
    assert.equal(await visible(), 1, 'a anterior some');
    assert.equal(await pressed(page, 'Aluguel'), 'false');
    assert.equal(await pressed(page, 'Atrasada'), 'true');

    await rowOf(page, 'Atrasada').first().locator('.sched-name-text').click();
    assert.equal(await visible(), 0, 'reclique desseleciona');

    await select(page, 'Aluguel');
    await page.keyboard.press('Escape');
    assert.equal(await visible(), 0, 'Escape desseleciona');

    await select(page, 'Aluguel');
    await page.locator('h1, .page-title, body').first().click({ position: { x: 2, y: 2 } });
    assert.equal(await visible(), 0, 'clique fora desseleciona');
  }
});

test('DASHBOARD: seletor é um button focável com aria-pressed; Enter/Espaço/clique alternam; Pular não é aninhado', async t => {
  const page = await _loadDashboard(t, VIEWPORTS[0], seed, { now: `${TODAY}T10:00:00` });
  await page.locator(ROW).first().waitFor();
  const row = rowOf(page, 'Aluguel');
  const selector = row.locator('button.sched-select');
  assert.equal(await row.getAttribute('tabindex'), null, 'a linha não é focável');
  assert.equal(await page.locator(`${ROW}[tabindex], ${ROW}[aria-current], ${ROW}[role]`).count(), 0);
  assert.equal(await selector.getAttribute('aria-pressed'), 'false');
  assert.equal(await selector.locator('button, a, [tabindex]').count(), 0, 'sem controle aninhado no seletor');
  assert.equal(await selector.locator('xpath=following-sibling::button[contains(@class,"sched-skip")]').count(), 1, 'Pular é irmão');
  await selector.focus();
  await page.keyboard.press('Enter');
  assert.equal(await selector.getAttribute('aria-pressed'), 'true', 'Enter seleciona');
  assert.equal(await row.locator('button.sched-skip').isVisible(), true);
  await page.keyboard.press('Space');
  assert.equal(await selector.getAttribute('aria-pressed'), 'false', 'Espaço alterna');
  assert.equal(await row.locator('button.sched-skip').isVisible(), false);
  await selector.click();
  assert.equal(await selector.getAttribute('aria-pressed'), 'true', 'clique seleciona');
});

test('DASHBOARD: axe não reprova as linhas com o seletor', async t => {
  const page = await _loadDashboard(t, VIEWPORTS[0], seed, { now: `${TODAY}T10:00:00` });
  await page.locator(ROW).first().waitFor();
  await select(page, 'Aluguel');
  const { violations } = await new AxeBuilder({ page }).include('#dash-upcoming').analyze();
  assert.deepEqual(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`), []);
});

test('DASHBOARD: agenda esvaziada por um refresh limpa a seleção (não volta ao reaparecer)', async t => {
  let payload;
  const page = await _loadDashboard(t, VIEWPORTS[0], p => { seed(p); payload = p; }, { now: `${TODAY}T10:00:00` });
  const full = JSON.parse(JSON.stringify(payload));
  await page.locator(ROW).first().waitFor();
  await select(page, 'Aluguel');
  // O payload servido é este objeto: mutá-lo muda a resposta do próximo refresh
  // (o mesmo caminho do pull-to-refresh: recarrega o mês sem init da página).
  const refresh = async () => {
    const done = page.waitForResponse(r => r.url().includes('/api/dashboard?'));
    await page.evaluate(() => /** @type {any} */ (globalThis).eval('_visibleRefresh.onRefresh()'));
    await done;
  };
  Object.assign(payload, { upcoming: [], overdueSchedules: [], todaySchedules: [] });
  await refresh();
  await page.locator('#dash-upcoming .upc-card', { hasText: 'Sem agendamentos pendentes' }).waitFor();
  assert.equal(await page.locator(ROW).count(), 0, 'agenda vazia');
  Object.assign(payload, full);
  await refresh();
  await page.locator(ROW).first().waitFor();
  assert.equal(await page.locator('#dash-upcoming button.sched-select[aria-pressed="true"]').count(), 0, 'nenhuma selecionada');
  assert.equal(await page.locator('#dash-upcoming button.sched-skip:visible').count(), 0, 'nenhum Pular visível');
});

test('DASHBOARD: linha não elegível não ganha botão e limpa a seleção anterior', async t => {
  const page = await _loadDashboard(t, VIEWPORTS[0], seed, { now: `${TODAY}T10:00:00` });
  await page.locator(ROW).first().waitFor();
  await select(page, 'Aluguel');
  await rowOf(page, 'Compra futura').locator('.sched-name-text').click();
  assert.equal(await page.locator('#dash-upcoming button.sched-skip:visible').count(), 0);
  assert.equal(await rowOf(page, 'Compra futura').locator('button.sched-skip').count(), 0);
  assert.equal(await rowOf(page, 'Compra futura').locator('button').count(), 0, 'não elegível não é focável');
});

test('DASHBOARD: Pular só na próxima ocorrência pendente (não em posteriores nem em paga)', async t => {
  const page = await _loadDashboard(t, VIEWPORTS[0], seed, { now: `${TODAY}T10:00:00` });
  await page.locator('#dash-upcoming .sched-row').first().waitFor();
  const skipCount = (id, date) => page.locator(`#dash-upcoming button.sched-skip[data-skip-id="${id}"][data-skip-date="${date}"]`).count();
  assert.equal(await skipCount('semanal', '2026-07-07'), 1, 'a próxima pendente tem o botão');
  assert.equal(await skipCount('semanal', '2026-07-14'), 0, '2ª data do mesmo agendamento não tem');
  assert.equal(await skipCount('late', '2026-07-04'), 1, 'a atrasada é a próxima do agendamento');
  assert.equal(await skipCount('late', '2026-07-09'), 0, 'ocorrência posterior do atrasado não tem');
  assert.equal(await page.locator('#dash-upcoming .sched-row', { hasText: 'Pago hoje' }).count(), 0,
    'agendamento pago não é exibido, logo não tem Pular');
  assert.equal(await page.locator('#dash-upcoming button.sched-skip[data-skip-id="semanal"]').getAttribute('data-skip-date'), '2026-07-07');
});

test('DASHBOARD: "Próximos" expande no card e a 5ª ocorrência também pode ser pulada', async t => {
  for (const engine of [chromium, webkit]) for (const viewport of VIEWPORTS) {
    let payloadRef;
    const page = await _loadDashboard(t, viewport, p => { seedLongUpcoming(p); payloadRef = p; },
      { now: `${TODAY}T10:00:00`, engine });
    await page.locator(ROW).first().waitFor();
    const visibleRows = () => page.locator('#dash-upcoming .sched-row:visible').count();
    const more = page.locator('#dash-upcoming details.glist-more');

    // A visão compacta aprovada não muda: continuam só as 3 primeiras.
    assert.equal(await visibleRows(), 3, `${viewport.width}px: compacta com 3 próximos`);
    assert.equal(await rowOf(page, 'Escola').isVisible(), false, 'a 4ª fica fora da compacta');
    assert.equal(await rowOf(page, 'Seguro').isVisible(), false, 'a 5ª fica fora da compacta');
    await assert.doesNotReject(more.waitFor());
    assert.match(await more.locator('summary').innerText(), /mostrar mais 2/,
      `${viewport.width}px: o expansor anuncia o que falta`);

    // <details> nativo: abre pelo teclado, sem JS, e as linhas ganham o Pular.
    await more.locator('summary').focus();
    await page.keyboard.press('Enter');
    assert.equal(await visibleRows(), 5, `${viewport.width}px: expandida mostra todas`);
    assert.match(await more.locator('summary').innerText(), /mostrar menos/);
    assert.equal(await page.locator('#dash-upcoming').evaluate(el => el.scrollWidth - el.clientWidth), 0,
      `${viewport.width}px: sem overflow horizontal com a lista aberta`);

    const posts = await stubSkip(page, payloadRef,
      () => ({ status: 200, body: { ok: true, previousDate: '2026-07-14', nextDate: '2026-08-14' } }));
    const button = await select(page, 'Seguro');
    assert.equal(await button.isVisible(), true, `${viewport.width}px: Pular na ocorrência além das 3`);
    await button.click();
    await page.locator('.confirm-card [data-confirm="ok"]').click();
    await rowOf(page, 'Seguro').waitFor({ state: 'detached' });
    assert.deepEqual(posts, [{ id: 's5', date: '2026-07-14' }], `${viewport.width}px: pula a data exibida`);
    // Sobraram 4 e o expansor segue como o usuário deixou (aberto, lembrado por aparelho).
    assert.equal(await visibleRows(), 4, `${viewport.width}px: o re-render mantém a lista aberta`);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('actualplus.dobras') || '{}')['dashboard.agenda-proximos']),
      true, `${viewport.width}px: a escolha fica gravada`);
    await page.locator('#dash-upcoming details.glist-more summary').click();
    assert.equal(await visibleRows(), 3, `${viewport.width}px: fechada, a compacta esconde 1`);
    assert.match(await page.locator('#dash-upcoming details.glist-more summary').innerText(), /mostrar mais 1/);
  }
});

test('DASHBOARD: "Próximos" expandido não cria overflow de 320 a 1487px', async t => {
  for (const width of [320, 390, 768, 844, 1440, 1487]) {
    const page = await _loadDashboard(t, { width, height: width < 500 ? 740 : 900 },
      seedLongUpcoming, { now: `${TODAY}T10:00:00` });
    await page.locator(ROW).first().waitFor();
    await page.locator('#dash-upcoming details.glist-more summary').click();
    assert.equal(await page.locator('#dash-upcoming details.glist-more').getAttribute('open'), '',
      `${width}px: expandiu`);
    const overflow = await page.evaluate(() => ({
      card: /** @type {HTMLElement} */ (document.getElementById('dash-upcoming')).scrollWidth
        - /** @type {HTMLElement} */ (document.getElementById('dash-upcoming')).clientWidth,
      page: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.ok(overflow.card <= 1, `${width}px: card com overflow de ${overflow.card}px`);
    assert.ok(overflow.page <= 1, `${width}px: página com overflow de ${overflow.page}px`);
    await page.close();
  }
});

test('DASHBOARD: Pular pede confirmação, avisa que NÃO lança e atualiza a lista', async t => {
  for (const viewport of VIEWPORTS) {
    let payloadRef;
    const page = await _loadDashboard(t, viewport, p => { seed(p); payloadRef = p; }, { now: `${TODAY}T10:00:00` });
    const posts = await stubSkip(page, payloadRef, () => ({ status: 200, body: { ok: true, previousDate: '2026-07-12', nextDate: '2026-08-12' } }));
    const row = page.locator('#dash-upcoming .sched-row', { hasText: 'Aluguel' });
    await select(page, 'Aluguel');
    await row.locator('button.sched-skip').click();
    const dialog = page.locator('.confirm-card');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /não será lançado/);
    assert.equal(posts.length, 0, 'nada é enviado antes de confirmar');

    await dialog.locator('[data-confirm="cancel"]').click();
    assert.equal(posts.length, 0, 'cancelar não envia');
    assert.equal(await row.count(), 1);

    assert.equal(await pressed(page, 'Aluguel'), 'true', 'cancelar mantém a seleção');
    await row.locator('button.sched-skip').click();
    await page.locator('.confirm-card [data-confirm="ok"]').click();
    await page.locator('#dash-upcoming .sched-row', { hasText: 'Aluguel' }).waitFor({ state: 'detached' });
    assert.equal(await page.locator('#dash-upcoming [aria-pressed="true"]').count(), 0, 'após pular, nada selecionado');
    assert.deepEqual(posts, [{ id: 'aluguel', date: '2026-07-12' }], 'envia a data exibida');
    assert.match(await page.locator('.toast').first().innerText(), /Agendamento pulado/);
  }
});

test('DASHBOARD: Pular recarrega também o mês e a Segurança, que incluem a ocorrência pulada', async t => {
  let payloadRef;
  const page = await _loadDashboard(t, VIEWPORTS[0], p => { seed(p); payloadRef = p; }, { now: `${TODAY}T10:00:00` });
  await stubSkip(page, payloadRef, () => ({ status: 200, body: { ok: true, previousDate: '2026-07-12', nextDate: '2026-08-12' } }));
  // Deixa o aquecimento dos meses vizinhos (1 s) terminar antes de medir: o
  // teste quer os pedidos disparados PELO Pular, não os da abertura.
  await page.waitForTimeout(1200);
  const mes = page.waitForRequest(r => r.url().includes('/api/mes?month=2026-07'), { timeout: 3000 });
  const horizonte = page.waitForRequest(r => r.url().includes('/api/seguranca'), { timeout: 3000 });
  await (await select(page, 'Aluguel')).click();
  await page.locator('.confirm-card [data-confirm="ok"]').click();
  await Promise.all([mes, horizonte]);
});

test('DASHBOARD: Pular mostra o erro do servidor e mantém a linha, sem travar o botão', async t => {
  let payloadRef;
  const page = await _loadDashboard(t, VIEWPORTS[0], p => { seed(p); payloadRef = p; }, { now: `${TODAY}T10:00:00` });
  await stubSkip(page, payloadRef, () => ({ status: 409, body: { ok: false, code: 'noNextDate', error: 'Agendamento de data única: não há próxima data para onde pular.' } }));
  const button = await select(page, 'Aluguel');
  await button.click();
  await page.locator('.confirm-card [data-confirm="ok"]').click();
  await page.locator('.toast', { hasText: 'data única' }).waitFor();
  assert.equal(await page.locator('#dash-upcoming .sched-row', { hasText: 'Aluguel' }).count(), 1);
  assert.equal(await button.isDisabled(), false, 'o botão volta a funcionar');
});

test('DASHBOARD: Pular com sync pendente avisa e recarrega a lista (não é erro)', async t => {
  let payloadRef;
  const page = await _loadDashboard(t, VIEWPORTS[0], p => { seed(p); payloadRef = p; }, { now: `${TODAY}T10:00:00` });
  await stubSkip(page, payloadRef, () => ({ status: 200, body: { ok: true, previousDate: '2026-07-12', nextDate: '2026-08-12', syncPending: true } }));
  await (await select(page, 'Aluguel')).click();
  await page.locator('.confirm-card [data-confirm="ok"]').click();
  await page.locator('#dash-upcoming .sched-row', { hasText: 'Aluguel' }).waitFor({ state: 'detached' });
  const toasts = await page.locator('.toast').allInnerTexts();
  assert.ok(toasts.some(x => /sincroniza/i.test(x)), `aviso de sincronização pendente: ${toasts}`);
  assert.ok(!toasts.some(x => /Não foi possível pular/.test(x)), 'não é mostrado como erro');
});

// Mês não corrente zera os agendamentos (backend) e o card some: nada reconcilia
// a seleção na volta, então ela tem de cair ao trocar de mês.
async function monthApiNaoCorrente(page, payload) {
  await page.route('**/api/dashboard?*', route => {
    const corrente = route.request().url().includes('month=2026-07');
    const body = corrente ? payload : { ...payload, isCurrentMonth: false, upcoming: [], overdueSchedules: [], todaySchedules: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

/** Swipe horizontal em #db-scroll (dx > 0 = mês anterior, dx < 0 = próximo). */
async function swipe(page, dx) {
  await page.evaluate(delta => {
    const el = document.getElementById('db-scroll');
    // Event + touches definidos à mão: `Touch`/`TouchEvent` não existem no
    // WebKit do validador, e o handler do app só lê `touches[0].clientX/Y`.
    const mk = x => ({ identifier: 1, target: el, clientX: x, clientY: 300 });
    const fire = (type, x) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [mk(x)] });
      Object.defineProperty(ev, 'changedTouches', { value: [mk(x)] });
      el.dispatchEvent(ev);
    };
    fire('touchstart', 200); fire('touchmove', 200 + delta / 2); fire('touchmove', 200 + delta); fire('touchend', 200 + delta);
  }, dx);
}

for (const via of ['clique', 'swipe']) {
  test(`DASHBOARD: trocar de mês (${via}) e voltar não ressuscita a seleção nem o Pular`, async t => {
    let payload;
    const page = await _loadDashboard(t, VIEWPORTS[via === 'clique' ? 0 : 1], p => { seed(p); payload = p; }, { now: `${TODAY}T10:00:00`, touch: via === 'swipe' });
    await monthApiNaoCorrente(page, payload);
    await page.locator(ROW).first().waitFor();
    await select(page, 'Aluguel');
    assert.equal(await page.locator('#dash-upcoming button.sched-skip:visible').count(), 1);

    const prevLoad = page.waitForResponse(r => r.url().includes('month=2026-06'));
    if (via === 'clique') await page.locator('#dash-nav-mount .month-btn').first().click();
    else await swipe(page, 120);
    await prevLoad;
    // A resposta chega antes do render: o swipe de volta lê o mês e o teto do
    // month-nav, que só valem depois dele (senão o gesto é ignorado e o
    // aquecimento do vizinho, que busca o mesmo mês, satisfaz o backLoad).
    await page.locator(ROW).first().waitFor({ state: 'detached' });
    await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.querySelectorAll('#dash-nav-mount .month-btn')[1]).disabled);
    const backLoad = page.waitForResponse(r => r.url().includes('month=2026-07'));
    if (via === 'clique') await page.locator('#dash-nav-mount .month-btn').nth(1).click();
    else await swipe(page, -120);
    await backLoad;

    await page.locator(ROW).first().waitFor();
    assert.equal(await page.locator('#dash-upcoming button.sched-select[aria-pressed="true"]').count(), 0, 'nenhuma linha selecionada');
    assert.equal(await page.locator('#dash-upcoming button.sched-skip:visible').count(), 0, 'nenhum Pular visível');
  });
}
