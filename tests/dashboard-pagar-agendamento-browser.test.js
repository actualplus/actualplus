'use strict';
require('./_setup');

// Dashboard no navegador: "Pagar"/"Receber" nas linhas de Agendamentos.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const AxeBuilder = require('@axe-core/playwright').default;
const { _loadDashboard } = require('./_dashboard-harness.js');

const TODAY = '2026-07-06';
const DESKTOP = { width: 1440, height: 900 };
const VIEWPORTS = [DESKTOP, { width: 844, height: 390 }, { width: 768, height: 1024 }];
const NOW = { now: `${TODAY}T10:00:00` };
const ROW = '#dash-upcoming .sched-row';
const account = { accountName: 'Conta Exemplo', accountType: 'checking' };

function seed(payload) {
  payload.overdueSchedules = [
    { id: 'late', name: 'Condomínio', date: '2026-07-04', amount: -42000, daysLate: 2, ...account },
  ];
  payload.todaySchedules = [
    { id: 'semconta', name: 'Sem conta', date: TODAY, amount: -900, accountName: null },
  ];
  payload.upcoming = [
    { id: 'aluguel', name: 'Aluguel', date: '2026-07-10', amount: -150000, ...account },
    { id: 'salario', name: 'Salário', date: '2026-07-11', amount: 500000, ...account },
  ];
}

const rowOf = (page, text) => page.locator(ROW, { hasText: text }).first();
async function select(page, text) {
  await rowOf(page, text).locator('.sched-name-text').click();
  return rowOf(page, text).locator('button.sched-pay');
}

/** Rotas do "Pagar": registra os POSTs e responde como o servidor. */
async function stubPay(page, respond = () => ({ status: 200, body: { ok: true,
  amount: -151000, nextDate: '2026-08-10' } })) {
  const posts = [];
  await page.route('**/api/schedule-pay*', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      await route.fulfill({ json: { ok: true, name: 'Aluguel', amount: -151000, estimated: true,
        accountName: 'Conta Exemplo', today: TODAY, dueDate: '2026-07-10' } });
      return;
    }
    posts.push(JSON.parse(request.postData()));
    const { status, body } = respond();
    await route.fulfill({ status, json: body });
  });
  return posts;
}

async function open(t, viewport = DESKTOP, respond = undefined) {
  const page = await _loadDashboard(t, viewport, seed, NOW);
  await page.locator(ROW).first().waitFor();
  return { page, posts: await stubPay(page, respond) };
}

const dialog = page => page.getByRole('alertdialog');

test('"Pagar" só na linha selecionada, antes do "Pular", com rótulo e alvo iguais', async t => {
  for (const viewport of VIEWPORTS) {
    const { page } = await open(t, viewport);
    const visible = () => page.locator('#dash-upcoming button.sched-pay:visible').count();
    assert.equal(await visible(), 0);
    const pay = await select(page, 'Aluguel');
    assert.equal(await visible(), 1);
    assert.equal((await pay.textContent()).trim(), 'Pagar');
    assert.equal(await pay.getAttribute('aria-label'), 'Pagar agendamento Aluguel');
    const skip = rowOf(page, 'Aluguel').locator('button.sched-skip');
    const [a, b] = [await pay.boundingBox(), await skip.boundingBox()];
    assert.ok(a.x + a.width <= b.x, 'Pagar antes do Pular');
    assert.equal(a.height, b.height);
    const receive = await select(page, 'Salário');
    assert.equal((await receive.textContent()).trim(), 'Receber');
    assert.equal(await receive.getAttribute('aria-label'), 'Receber agendamento Salário');
    assert.equal(await rowOf(page, 'Sem conta').locator('button.sched-pay').count(), 0);
  }
});

test('celular em pé não mostra o botão', async t => {
  const { page } = await open(t, { width: 390, height: 844 });
  const pay = await select(page, 'Aluguel');
  assert.equal(await pay.isVisible(), false);
});

test('a linha atrasada não quebra o nome nem muda de altura ao selecionar', async t => {
  for (const viewport of VIEWPORTS) {
    const { page } = await open(t, viewport);
    const row = rowOf(page, 'Condomínio');
    const height = async () => (await row.boundingBox()).height;
    const before = await height();
    await select(page, 'Condomínio');
    assert.ok(Math.abs(await height() - before) <= 1, `${viewport.width}px: altura mudou`);
    const lines = await row.locator('.sched-name-text').evaluate(el => el.getClientRects().length
      && Math.round(el.getBoundingClientRect().height
        / parseFloat(getComputedStyle(el).lineHeight || '20')));
    assert.ok(lines <= 1, `${viewport.width}px: nome em ${lines} linhas`);
  }
});

test('confirmação mostra nome, valor, conta, datas e estimativa; cancelar não grava', async t => {
  const { page, posts } = await open(t);
  await (await select(page, 'Aluguel')).click();
  const text = await dialog(page).innerText();
  for (const part of ['Aluguel', '1.510,00', 'Conta Exemplo', '06/07', '10/07', 'Valor aproximado']) {
    assert.ok(text.includes(part), `falta "${part}" em: ${text}`);
  }
  const { violations } = await new AxeBuilder({ page }).include('.overlay-card').analyze();
  assert.deepEqual(violations.map(v => v.id), []);
  await dialog(page).getByRole('button', { name: 'Cancelar' }).click();
  assert.equal(posts.length, 0);
});

test('confirmar envia uma vez a data exibida, recarrega e avisa o que foi lançado', async t => {
  const { page, posts } = await open(t);
  await page.waitForLoadState('networkidle');
  const reloaded = new Set();
  page.on('request', r => reloaded.add(new URL(r.url()).pathname));
  await (await select(page, 'Aluguel')).dblclick();
  await dialog(page).waitFor();
  assert.equal(await dialog(page).count(), 1);
  await dialog(page).getByRole('button', { name: 'Pagar' }).click();
  const toast = page.locator('.toast', { hasText: 'Lançado' });
  await toast.waitFor();
  assert.match(await toast.innerText(), /Aluguel.*1\.510,00.*10\/08/s);
  assert.deepEqual(posts, [{ id: 'aluguel', date: '2026-07-10' }]);
  await page.waitForLoadState('networkidle');
  for (const path of ['/api/dashboard', '/api/mes', '/api/seguranca', '/api/transacoes']) {
    assert.ok(reloaded.has(path), `não recarregou ${path}: ${[...reloaded]}`);
  }
});

test('o lançamento novo aparece em "Últimas transações" sem recarregar a página', async t => {
  const transactions = [];
  const page = await _loadDashboard(t, DESKTOP, seed, { ...NOW, transactions });
  await page.locator(ROW).first().waitFor();
  await stubPay(page, () => {
    transactions.push({ id: 'novo', date: TODAY, amount: -151000, description: 'Lançamento Novo',
      accountName: 'Conta Exemplo', accountType: 'checking' });
    return { status: 200, body: { ok: true, amount: -151000, nextDate: '2026-08-10' } };
  });
  await page.waitForLoadState('networkidle');
  await (await select(page, 'Aluguel')).click();
  await dialog(page).getByRole('button', { name: 'Pagar' }).click();
  await page.getByText('Lançamento Novo').first().waitFor({ timeout: 8000 });
});

test('erro mostra o motivo e devolve o botão', async t => {
  const { page } = await open(t, DESKTOP,
    () => ({ status: 409, body: { ok: false, error: 'A próxima data mudou.' } }));
  const pay = await select(page, 'Aluguel');
  await pay.click();
  await dialog(page).getByRole('button', { name: 'Pagar' }).click();
  await page.locator('.toast', { hasText: 'A próxima data mudou.' }).waitFor();
  assert.equal(await pay.isDisabled(), false);
  assert.equal((await pay.textContent()).trim(), 'Pagar');
});

const OFFLINE = 'Nada foi lançado: é preciso conexão com o Actual Budget.';

test('sincronização recusada: diz que nada foi lançado e devolve o foco ao botão', async t => {
  const page = await _loadDashboard(t, DESKTOP, seed, NOW);
  await page.locator(ROW).first().waitFor();
  await page.route('**/api/schedule-pay*', route => route.fulfill(
    { status: 503, json: { ok: false, code: 'syncFailed', error: OFFLINE } }));
  const pay = await select(page, 'Aluguel');
  await pay.click();
  await page.locator('.toast', { hasText: OFFLINE }).waitFor();
  assert.equal(await dialog(page).count(), 0);
  assert.equal(await pay.isDisabled(), false);
  assert.equal(await pay.evaluate(el => el === document.activeElement), true);
  if (process.env.QA_SHOT) await page.screenshot({ path: process.env.QA_SHOT });
});

test('o aviso usa o valor lançado, não o da confirmação', async t => {
  const { page } = await open(t, DESKTOP,
    () => ({ status: 200, body: { ok: true, amount: -170000, nextDate: '2026-08-10' } }));
  await (await select(page, 'Aluguel')).click();
  await dialog(page).getByRole('button', { name: 'Pagar' }).click();
  const toast = page.locator('.toast', { hasText: 'Lançado' });
  await toast.waitFor();
  assert.match(await toast.innerText(), /1\.700,00/);
});

test('vencida deixada pendente tem "Pagar"; a outra divergência não', async t => {
  const divergent = (id, name, extra) => ({ id, name, date: '2026-06-04', amount: -42000,
    daysLate: 32, divergence: true, nextDate: '2026-08-04', ...account, ...extra });
  const page = await _loadDashboard(t, DESKTOP, payload => {
    seed(payload);
    payload.overdueSchedules = [divergent('deixada', 'Internet', { payable: true }),
      divergent('outra', 'Energia', {})];
    // A de sábado, vista no domingo: ainda em "Próximos".
    payload.upcoming.push(divergent('sabado', 'Academia',
      { payable: true, date: '2026-07-07', originalDueDate: '2026-07-04' }));
  }, NOW);
  await page.locator(ROW).first().waitFor();
  const pay = await select(page, 'Internet');
  assert.equal(await pay.isVisible(), true);
  assert.equal(await pay.getAttribute('data-pay-date'), '2026-06-04');
  assert.equal(await rowOf(page, 'Internet').locator('button.sched-skip').isVisible(), true);
  if (process.env.QA_SHOT_ROW) await page.screenshot({ path: process.env.QA_SHOT_ROW });
  const weekend = await select(page, 'Academia');
  assert.equal(await weekend.isVisible(), true);
  assert.equal(await weekend.getAttribute('data-pay-date'), '2026-07-04');
  await rowOf(page, 'Energia').locator('.sched-name-text').click();
  assert.equal(await rowOf(page, 'Energia').locator('button.sched-pay').count(), 0);
});

test('teclado: Enter seleciona, Tab chega no "Pagar", Escape cancela', async t => {
  const { page, posts } = await open(t);
  await rowOf(page, 'Aluguel').locator('button.sched-select').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Pagar');
  await page.keyboard.press('Enter');
  await dialog(page).waitFor();
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  assert.equal(posts.length, 0);
});

test('falha no lançamento, novo clique: conclui e diz que já tinha sido lançado', async t => {
  const page = await _loadDashboard(t, DESKTOP, seed, NOW);
  await page.locator(ROW).first().waitFor();
  const preview = { ok: true, name: 'Aluguel', amount: -151000, accountName: 'Conta Exemplo',
    today: TODAY, dueDate: '2026-07-10' };
  let posts = 0;
  await page.route('**/api/schedule-pay*', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: posts ? { ...preview, postedDate: TODAY } : preview });
      return;
    }
    posts += 1;
    await route.fulfill(posts === 1
      ? { status: 500, json: { ok: false, error: 'Tente novamente.' } }
      : { json: { ok: true, amount: -151000, nextDate: '2026-08-10', alreadyPosted: true } });
  });
  const pay = await select(page, 'Aluguel');
  await pay.click();
  await dialog(page).getByRole('button', { name: 'Pagar' }).click();
  await page.locator('.toast', { hasText: 'Pagamento não concluído: Tente novamente.' }).waitFor();
  await pay.click();
  assert.match(await dialog(page).innerText(), /já foi feito.*06\/07.*Nada novo será lançado/s);
  await dialog(page).getByRole('button', { name: 'Concluir' }).click();
  const toast = page.locator('.toast', { hasText: 'já tinha sido feito' });
  await toast.waitFor();
  assert.match(await toast.innerText(), /Aluguel.*1\.510,00.*10\/08/s);
  assert.equal(posts, 2);
});
