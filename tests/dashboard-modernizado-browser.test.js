'use strict';
require('./_setup');

// Regressões do dashboard modernizado: alertas no sino da topbar,
// Segurança enxuta, agenda curta em duas colunas e remoção de blocos que não
// pertencem mais à página. Tudo com as fixtures sintéticas do repositório.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard, alertasPayload, abrirSino } = require('./_dashboard-harness.js');
const { semNbsp } = require('./_web-harness.js');
const { todayISO } = require('../lib/format-shared.js');

/** Payload com agenda cheia: atrasado (entrada e saída), hoje pago/pendente e
 * cinco próximos — mais que o limite compacto de três. */
const AGENDA_BASE = '2026-07-11'; // sábado; a semana termina em 12/07 (domingo)

function _agendaCheia(payload) {
  const base = AGENDA_BASE;
  const day = offset => {
    const d = new Date(base + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  payload.overdueSchedules = [
    { id: 'atrasado-saida', name: 'Conta atrasada', date: day(-5), amount: -12345, status: 'pending' },
    { id: 'atrasado-entrada', name: 'Reembolso atrasado', date: day(-3), amount: 67890, status: 'pending' },
  ];
  payload.todaySchedules = [
    { id: 'hoje-pago', name: 'Agendamento pago', date: base, amount: -11111, status: 'paid' },
    { id: 'hoje-pendente', name: 'Agendamento de hoje', date: base, amount: -22222, status: 'pending',
      accountName: 'Conta B', accountType: 'checking', group: '🏠 Moradia', category: '🏠 Aluguel' },
  ];
  payload.upcoming = [
    { id: 'prox-1', name: 'Próximo um', date: day(1), amount: -1000,
      accountName: 'Conta B', accountType: 'checking', group: '🏠 Moradia', category: '🏠 Aluguel' },
    { id: 'prox-2', name: 'Próximo dois', date: day(2), amount: -2000 },
    { id: 'prox-3', name: 'Próximo três', date: day(3), amount: -3000 },
    { id: 'prox-4', name: 'Próximo quatro', date: day(4), amount: -4000 },
    { id: 'prox-5', name: 'Próximo cinco', date: day(5), amount: -5000 },
  ];
  payload.salary = { id: 'salario', date: day(20) };
}

test('DASHBOARD modernizado: sem o bloco legado de transações e sem Patrimônio/Dívida na Segurança', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 });
  const texto = semNbsp(await page.locator('#dash-content').innerText());
  assert.doesNotMatch(texto, /Transações de hoje/);
  assert.equal(await page.locator('#dash-txns').count(), 0, 'o bloco legado de transações saiu do dashboard');
  assert.match(await page.locator('#dash-today .upc-hd').innerText(), /últimas transações/i,
    'o card de últimas transações continua no lugar');

  const seguranca = page.locator('#dash-horizonte');
  const textoSeg = semNbsp(await seguranca.innerText());
  assert.match(textoSeg, /Reserva/);
  assert.match(textoSeg, /Mês à frente/);
  assert.doesNotMatch(textoSeg, /Patrimônio/);
  assert.doesNotMatch(textoSeg, /Dívida na renda/);
  assert.equal(await seguranca.locator('.dash-safety-reserve').count(), 1);
  assert.equal(await seguranca.locator('.dash-safety-ahead').count(), 1);
  assert.equal(await page.locator('#dash-horizonte .dash-safety-alert').count(), 0,
    'avisos de crédito saíram do card de Segurança');
});

test('SINO: aviso de crédito mora no sino, uma vez, com destino; o Dashboard não tem faixa de alerta', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 }, undefined, {
    alertas: alertasPayload({ creditEnd: { date: '2026-11-06', exhausted: false, disponivel: 240030 } }),
  });
  await abrirSino(page);
  const alarme = page.locator('#alerts-panel a.al-row').first();
  await alarme.waitFor({ state: 'visible' });
  const text = semNbsp(await alarme.innerText());
  assert.match(text, /Crédito acaba em 06\/11/);
  assert.match(text, /Ver projeção/);
  assert.equal(await alarme.getAttribute('href'), '/forecast?conta=bancos#fc-projecao');
  assert.equal(await page.locator('#alerts-panel').getByText(/Crédito acaba em/).count(), 1,
    'o aviso aparece uma única vez');
  assert.equal(await page.locator('#dash-alertas').count(), 0);
  assert.equal(await page.locator('#dash-content .dash-alert-link, #dash-content .pend-row').count(), 0,
    'o Dashboard não mantém linha de alerta');
});

test('SINO: sem aviso nem pendência não há badge, e o painel diz que nada está pendente', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 }, undefined, { alertas: alertasPayload({}) });
  await page.locator('#alerts-panel .al-hd').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#alerts-badge').isHidden(), true, 'sem badge');
  await abrirSino(page);
  assert.equal(await page.locator('#alerts-panel .al-empty').innerText(), 'Nada pendente');
});

test('SINO: pendência real leva ao lugar onde se resolve', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 }, undefined, { alertas: alertasPayload({
    pendencias: { items: [{ source: 'consentimento', id: 'c1', name: 'Banco Exemplo', state: 'consent-expiring', date: todayISO() }], unchecked: [] },
  }) });
  await abrirSino(page);
  const row = page.locator('#alerts-panel a.al-row').first();
  await row.waitFor({ state: 'visible' });
  assert.match(semNbsp(await row.innerText()), /Banco Exemplo · Open Finance/);
  assert.equal(await row.getAttribute('href'), '/configuracao');
});

test('DASHBOARD modernizado: agenda em lista única no desktop, até domingo e com as colunas por extenso', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 1000 }, _agendaCheia,
    { now: `${AGENDA_BASE}T10:00:00` });
  await page.locator('#dash-upcoming .dash-agenda-card').waitFor({ state: 'visible' });
  const texto = semNbsp(await page.locator('#dash-upcoming').innerText());
  assert.match(texto, /Atrasados/);
  assert.match(texto, /Hoje/);
  assert.match(texto, /Próximos/);
  assert.doesNotMatch(texto, /Agendamento pago/, 'agendamento pago não aparece');
  assert.match(texto, /Conta atrasada/);
  assert.match(texto, /Reembolso atrasado/);
  assert.match(texto, /Agendamento de hoje/);
  assert.match(texto, /Próximo um/);
  assert.doesNotMatch(texto, /Próximos\s*\(/, 'não rotula o recorte como se fosse a lista inteira');
  assert.equal(await page.locator('#dash-upcoming a.upc-link').getAttribute('href'), '/agendamentos');
  assert.match(await page.locator('#dash-upcoming a.upc-link').innerText(), /Ver todos/);

  assert.deepEqual(await page.locator('#dash-upcoming .glist-sec').allTextContents(),
    ['Atrasados (2)', 'Hoje', 'Próximos']);
  assert.equal(await page.locator('#dash-upcoming .dash-agenda-col, #dash-upcoming .dash-agenda-grid--split').count(), 0,
    'sem grade de duas colunas e sem divisória');
  const visiveis = page.locator('#dash-upcoming .sched-row:visible');
  assert.equal(await visiveis.filter({ hasText: 'Próximo um' }).count(), 1, 'domingo entra');
  assert.equal(await visiveis.filter({ hasText: 'Próximo dois' }).count(), 0,
    'segunda já fica no expansor');
  assert.equal(await page.locator('#dash-upcoming .sched-row').count(), 8,
    'todas as linhas continuam acessíveis no card');

  const proximo = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Próximo um' });
  assert.equal(await proximo.locator('.sched-group').count(), 0, 'sem coluna Grupo');
  assert.match(await proximo.locator('.sched-ico').innerText(), /Aluguel/);
  assert.equal(await proximo.locator('.txn-acct-name').isVisible(), true);
  assert.equal(await proximo.locator('.txn-acct-name').innerText(), 'Conta B');
  assert.match(semNbsp(await page.locator('#dash-upcoming').innerText()), /\+R\$ 678,90/,
    'entrada atrasada preserva o sinal');
});

test('DASHBOARD modernizado: agenda mantém a lista contínua e o formato compacto no telefone', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, _agendaCheia,
    { touch: true, now: `${AGENDA_BASE}T10:00:00` });
  await page.locator('#dash-upcoming .dash-agenda-card').waitFor({ state: 'visible' });
  assert.deepEqual(await page.locator('#dash-upcoming .glist-sec').allTextContents(),
    ['Atrasados (2)', 'Hoje', 'Próximos']);
  assert.equal(await page.locator('#dash-upcoming .dash-agenda-col, #dash-upcoming .dash-agenda-grid--split').count(), 0);
  const proximo = page.locator('#dash-upcoming .sched-row').filter({ hasText: 'Próximo um' });
  assert.equal(await proximo.locator('.sched-group').count(), 0, 'sem coluna Grupo');
  assert.equal(await proximo.locator('.sched-meta .txn-acct-name').isVisible(), false, 'só o logo da conta no telefone');
  assert.equal(await proximo.locator('.sched-meta .ico-txt').isVisible(), false, 'só o emoji da categoria no telefone');
  assert.equal(await proximo.locator('.sched-date').innerText(), '12/07');
  assert.equal(semNbsp(await proximo.locator('.sched-val').innerText()), '−R$ 10,00');
});

test('DASHBOARD modernizado: agenda vazia não inventa grupo nem linha', async t => {
  const page = await _loadDashboard(t, { width: 1200, height: 900 }, payload => {
    payload.overdueSchedules = [];
    payload.todaySchedules = [];
    payload.upcoming = [];
  });
  const texto = semNbsp(await page.locator('#dash-upcoming').innerText());
  assert.match(texto, /Sem agendamentos pendentes/);
  assert.doesNotMatch(texto, /Atrasados|Hoje|Próximos/);
  assert.equal(await page.locator('#dash-upcoming .sched-row').count(), 0);
});
