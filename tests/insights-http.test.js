'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, req, login, dadosMudaram } = require('./_http-helpers.js');
const actual = require('../actual');
const { buildWeekendFixture } = require('../tools/screenshots/weekend-fixture.js');
const { buildMoneyCostFixture } = require('../tools/screenshots/money-cost-fixture.js');
const { buildRecurringFixture } = require('../tools/screenshots/recurring-fixture.js');
const { buildOutliersFixture } = require('../tools/screenshots/outliers-fixture.js');
const { buildSpendFreeFixture } = require('../tools/screenshots/spend-free-fixture.js');
const { buildDebtReserveFixture } = require('../tools/screenshots/debt-reserve-fixture.js');

test('relatório semanal exige autenticação, ignora mês e propaga falha como erro', async t => {
  const original = actual.fetchWeekendSpending;
  t.after(() => { actual.fetchWeekendSpending = original; });
  const server = await startTestServer();
  t.after(server.stop);
  let calls = 0;
  actual.fetchWeekendSpending = () => { calls++; return buildWeekendFixture(); };
  assert.equal((await req(server.port, '/api/insights/finais-de-semana')).status, 401);
  assert.equal(calls, 0);
  const cookie = await login(server.port);
  const response = await req(server.port, '/api/insights/finais-de-semana?month=1999-01', { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).weekends.length, 9);
  assert.equal(calls, 1);
  actual.fetchWeekendSpending = () => { throw new Error('db privado'); };

  dadosMudaram();
  const failed = await req(server.port, '/api/insights/finais-de-semana', { headers: { cookie } });
  assert.equal(failed.status, 500);
  assert.equal(JSON.parse(failed.body).ok, false);
  assert.doesNotMatch(failed.body, /db privado/);
});

test('custo do dinheiro usa a mesma porta: autenticação, sem mês e erro sem vazar detalhe', async t => {
  const original = actual.fetchMoneyCost;
  t.after(() => { actual.fetchMoneyCost = original; });
  const server = await startTestServer();
  t.after(server.stop);
  let calls = 0;
  actual.fetchMoneyCost = () => {
    calls++;
    const fixture = buildMoneyCostFixture();
    return { ...fixture, transactions: fixture.transactions.map(row => ({
      ...row, competencia: row.competencia ?? null, origem: row.origem ?? null,
    })) };
  };
  assert.equal((await req(server.port, '/api/insights/custo-do-dinheiro')).status, 401);
  assert.equal(calls, 0);
  const cookie = await login(server.port);
  const response = await req(server.port, '/api/insights/custo-do-dinheiro?month=1999-01', { headers: { cookie } });
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.components.length, 6);
  assert.equal(calls, 1);
  actual.fetchMoneyCost = () => { throw new Error('db privado'); };

  dadosMudaram();
  const failed = await req(server.port, '/api/insights/custo-do-dinheiro', { headers: { cookie } });
  assert.equal(failed.status, 500);
  assert.equal(JSON.parse(failed.body).error, 'Não foi possível carregar o custo do dinheiro.');
  assert.doesNotMatch(failed.body, /db privado/);
});

test('pagamentos recorrentes: autenticação e erro sem vazar detalhe', async t => {
  const original = actual.fetchRecurring;
  t.after(() => { actual.fetchRecurring = original; });
  const server = await startTestServer();
  t.after(server.stop);
  actual.fetchRecurring = () => buildRecurringFixture();
  assert.equal((await req(server.port, '/api/insights/recorrencias')).status, 401);
  const cookie = await login(server.port);
  const response = await req(server.port, '/api/insights/recorrencias', { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.ok(JSON.parse(response.body).active.length > 0);
  actual.fetchRecurring = () => { throw new Error('db privado'); };

  dadosMudaram();
  const failed = await req(server.port, '/api/insights/recorrencias', { headers: { cookie } });
  assert.equal(failed.status, 500);
  assert.equal(JSON.parse(failed.body).error, 'Não foi possível carregar os pagamentos recorrentes.');
  assert.doesNotMatch(failed.body, /db privado/);
});

test('compras fora do padrão: autenticação e erro sem vazar detalhe', async t => {
  const original = actual.fetchOutliers;
  t.after(() => { actual.fetchOutliers = original; });
  const server = await startTestServer();
  t.after(server.stop);
  actual.fetchOutliers = () => buildOutliersFixture();
  assert.equal((await req(server.port, '/api/insights/fora-do-padrao')).status, 401);
  const cookie = await login(server.port);
  const response = await req(server.port, '/api/insights/fora-do-padrao', { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).items.length, 6);
  actual.fetchOutliers = () => { throw new Error('db privado'); };

  dadosMudaram();
  const failed = await req(server.port, '/api/insights/fora-do-padrao', { headers: { cookie } });
  assert.equal(failed.status, 500);
  assert.equal(JSON.parse(failed.body).error, 'Não foi possível carregar as compras fora do padrão.');
  assert.doesNotMatch(failed.body, /db privado/);
});

test('dias sem gasto livre: autenticação e erro sem vazar detalhe', async t => {
  const original = actual.fetchSpendFreeDays;
  t.after(() => { actual.fetchSpendFreeDays = original; });
  const server = await startTestServer();
  t.after(server.stop);
  actual.fetchSpendFreeDays = () => buildSpendFreeFixture();
  assert.equal((await req(server.port, '/api/insights/dias-sem-gasto')).status, 401);
  const cookie = await login(server.port);
  const response = await req(server.port, '/api/insights/dias-sem-gasto', { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).last90.days, 90);
  actual.fetchSpendFreeDays = () => { throw new Error('db privado'); };

  dadosMudaram();
  const failed = await req(server.port, '/api/insights/dias-sem-gasto', { headers: { cookie } });
  assert.equal(failed.status, 500);
  assert.equal(JSON.parse(failed.body).error, 'Não foi possível carregar os dias sem gasto livre.');
  assert.doesNotMatch(failed.body, /db privado/);
});

test('dívida ou Reserva: autenticação, builder assíncrono e erro sem vazar detalhe', async t => {
  const original = actual.fetchDebtOrReserve;
  t.after(() => { actual.fetchDebtOrReserve = original; });
  const server = await startTestServer();
  t.after(server.stop);
  actual.fetchDebtOrReserve = async () => buildDebtReserveFixture();
  assert.equal((await req(server.port, '/api/insights/divida-ou-reserva')).status, 401);
  const cookie = await login(server.port);
  const response = await req(server.port, '/api/insights/divida-ou-reserva', { headers: { cookie } });
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.steps[0].id, 'rotativo');
  actual.fetchDebtOrReserve = async () => { throw new Error('db privado'); };

  dadosMudaram();
  const failed = await req(server.port, '/api/insights/divida-ou-reserva', { headers: { cookie } });
  assert.equal(failed.status, 500);
  assert.equal(JSON.parse(failed.body).error, 'Não foi possível carregar a ordem entre dívida e Reserva.');
  assert.doesNotMatch(failed.body, /db privado/);
});
