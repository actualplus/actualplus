'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { creditAttentionView, alertasFacts, alertasView, alertBadgeCount } = require('../web/dashboard-model.js');

const ACCOUNTS = { onBudget: [{ id: 'cc', name: 'Cartão A' }, { id: 'chk', name: 'Conta' }], offBudget: [] };

/** Plano saudável: nada excedido, nada fora do plano e classificação completa. */
const PLANO_SAUDAVEL = {
  budgetSemantics: { mode: 'tracking', available: true },
  unplanned: { total: 0, zeroBudget: [], uncategorized: { count: 0, total: 0 } },
  overBudget: { total: 0, categories: [] },
  classification: {
    enabled: { fixed: true, guiltFree: true }, configured: { fixed: true, guiltFree: true },
    unmatched: { fixed: [], guiltFree: [] }, overlaps: [], coverage: { pct: 100 },
  },
};

test('alertasFacts: reduz crédito a fatos e é a mesma leitura de creditAttentionView', () => {
  const profiles = { chk: { actualAccountId: 'chk', sourceState: 'stale', overdraft: { tier: 'estouro' } } };
  const revolving = { cc: { amount: 777700, dueDate: '2026-09-04' } };
  const facts = alertasFacts({ accounts: ACCOUNTS, profiles, revolving });
  assert.equal(facts.credit.count, 2);
  assert.equal(facts.credit.critical, true);
  assert.equal(facts.credit.stale, true);
  const direto = creditAttentionView({ accounts: ACCOUNTS, profiles, revolving });
  const painel = alertasView(facts);
  const linha = painel.items.find(i => i.kind === 'credit');
  assert.equal(linha.text, direto.text);
  assert.equal(linha.tooltip, direto.tooltip);
  assert.equal(linha.tone, 'bad');
  assert.equal(linha.href, '/contas');
});

test('alertasFacts: descarta fim de crédito sem data e sem esgotamento', () => {
  assert.equal(alertasFacts({ creditEnd: { date: null, exhausted: false, disponivel: 9 } }).creditEnd, null);
  assert.deepEqual(alertasFacts({ creditEnd: { date: '2026-11-12', exhausted: false, disponivel: 9 } }).creditEnd,
    { date: '2026-11-12', exhausted: false, disponivel: 9 });
});

test('alertasView: sem alertas não há badge nem linhas', () => {
  const v = alertasView(alertasFacts({}));
  assert.equal(v.total, 0);
  assert.equal(v.badge, null);
  assert.deepEqual(v.items, []);
});

test('alertasView: só avisos dão badge âmbar com a contagem', () => {
  const v = alertasView(alertasFacts({
    creditEnd: { date: '2026-11-12', exhausted: false, disponivel: 100 },
    uncategorized: { count: 3, total: 4500 },
  }));
  assert.equal(v.total, 2);
  assert.equal(v.critical, 0);
  assert.equal(v.warnings, 2);
  assert.deepEqual(v.badge, { label: '2', tone: 'warn' });
});

test('alertasView: qualquer crítico deixa o badge vermelho; críticos primeiro, ordem de origem no grupo', () => {
  const v = alertasView(alertasFacts({
    creditEnd: { date: '2026-11-12', exhausted: false, disponivel: 100 },
    pendencias: { items: [
      { source: 'divida', id: 'divida:a', name: 'Dívida A', date: '2026-10-01' },
      { source: 'saldo', id: 'saldo:b', name: 'Conta B', amount: 1200, date: '2026-11-03' },
      { source: 'saldo', id: 'saldo:c', name: 'Conta C', amount: -50, date: '2026-11-03' },
    ], unchecked: ['fatura'] },
    uncategorized: { count: 1, total: 10 },
  }));
  assert.equal(v.critical, 2);
  assert.equal(v.warnings, 3);
  assert.equal(v.badge.tone, 'bad');
  assert.equal(v.badge.label, '5');
  assert.deepEqual(v.items.map(i => i.tone), ['bad', 'bad', 'warn', 'warn', 'warn']);
  assert.deepEqual(v.items.map(i => i.kind === 'pending' ? i.id : i.kind),
    ['saldo:b', 'saldo:c', 'credit-end', 'divida:a', 'categoria:mes']);
  assert.match(v.unchecked, /não conferido|Não conferido/i);
});

test('alertasView: "sem categoria" abre o mês corrente, não o mês que estava na tela', () => {
  const v = alertasView(alertasFacts({ month: '2026-11', uncategorized: { count: 3, total: 4500 } }));
  const linha = v.items.find(i => i.id === 'categoria:mes');
  assert.equal(linha.href, '/transacoes?mes=2026-11');
});

test('alertasView: contagem acima de 99 vira 99+', () => {
  const items = Array.from({ length: 120 }, (_, i) => ({ source: 'divida', id: 'd' + i, name: 'D' + i }));
  assert.equal(alertasView(alertasFacts({ pendencias: { items, unchecked: [] } })).badge.label, '99+');
});

test('alertasView: só o "não conferido" não conta no badge, mas aparece', () => {
  const v = alertasView(alertasFacts({ pendencias: { items: [], unchecked: ['saldo'] } }));
  assert.equal(v.total, 0);
  assert.equal(v.badge, null);
  assert.ok(v.unchecked);
});

// ─── Fontes migradas da página para o sino ──────────────────────────────────

test('alertasFacts/View: automação traz propostas novas, conflitos e integridade só quando existem', () => {
  const v = alertasView(alertasFacts({
    automation: { newProposals: 3, conflicts: 2, integrity: true },
  }));
  const rows = v.items.filter(i => i.kind === 'automation');
  assert.deepEqual(rows.map(r => [r.id, r.tone, r.href]), [
    ['automacao:integridade', 'bad', '/automacao#ir-tab-integrity'],
    ['automacao:conflitos', 'bad', '/automacao#ir-tab-conflicts'],
    ['automacao:propostas', 'warn', '/automacao#ir-tab-proposals'],
  ]);
  assert.match(rows.find(r => r.id === 'automacao:propostas').text, /3 propostas de alta confiança/);
  assert.match(rows.find(r => r.id === 'automacao:conflitos').text, /2 conflitos de alta confiança/);
  assert.ok(rows.every(r => r.tooltip.length > 20), 'contagem ambígua sempre tem tooltip');

  const vazio = alertasView(alertasFacts({ automation: { newProposals: 0, conflicts: 0, integrity: false } }));
  assert.equal(vazio.total, 0);
  assert.equal(vazio.unchecked, null);
});

test('alertasFacts/View: automação que falhou vira não conferido, nunca silêncio', () => {
  const v = alertasView(alertasFacts({
    automation: { newProposals: null, conflicts: null, integrity: null },
  }));
  assert.equal(v.total, 0);
  assert.match(v.unchecked, /automação/);
  assert.match(v.unchecked, /integridade da importação/);
});

test('alertasFacts/View: configuração pausada é alerta crítico com o número de bloqueios', () => {
  const v = alertasView(alertasFacts({ configuration: { blocked: 2 } }));
  const row = v.items.find(i => i.kind === 'configuration');
  assert.equal(row.tone, 'bad');
  assert.equal(row.href, '/configuracao');
  assert.match(row.text, /Configuração pausada/);
  assert.match(row.text, /2 problemas/);
  assert.equal(alertasView(alertasFacts({ configuration: { blocked: 0 } })).total, 0);
  assert.match(alertasView(alertasFacts({ configuration: { blocked: null } })).unchecked, /configuração/);
});

test('alertasFacts/View: erro de sincronização só vira alerta se for mais novo que o último sucesso', () => {
  const atrasado = {
    pluggyLastError: 'timeout', pluggyLastErrorAt: '2026-11-06T10:00:00Z', lastPluggyImport: '2026-11-05T10:00:00Z',
    budgetDownloadLastError: 'boom', budgetDownloadLastErrorAt: '2026-11-06T11:00:00Z', lastBudgetDownload: '2026-11-01T10:00:00Z',
  };
  const v = alertasView(alertasFacts({ sync: atrasado }));
  const rows = v.items.filter(i => i.kind === 'sync');
  assert.deepEqual(rows.map(r => r.id), ['sync:pluggy', 'sync:budget']);
  assert.match(rows.find(r => r.id === 'sync:pluggy').text, /extratos/);
  assert.equal(rows.find(r => r.id === 'sync:pluggy').tone, 'bad');

  const resolvido = alertasView(alertasFacts({ sync: {
    pluggyLastError: 'timeout', pluggyLastErrorAt: '2026-11-04T10:00:00Z', lastPluggyImport: '2026-11-05T10:00:00Z',
    budgetDownloadLastError: 'boom', budgetDownloadLastErrorAt: '2026-11-01T10:00:00Z', lastBudgetDownload: '2026-11-05T10:00:00Z',
  } }));
  assert.equal(resolvido.total, 0, 'a sincronização seguinte que deu certo apaga o alerta');
  assert.match(alertasView(alertasFacts({ sync: null })).unchecked, /sincronização/);
});

test('alertasFacts/View: plano do mês em andamento vira uma linha por tipo, reusando attentionView', () => {
  const tracking = {
    ...PLANO_SAUDAVEL,
    unplanned: { total: 5000, zeroBudget: [{ name: 'Mercado', spent: 2000 }], uncategorized: { count: 2, total: 3000 } },
    overBudget: { total: 1200, categories: [{ name: 'Lazer', excess: 1200, budgeted: 5000 }] },
    classification: {
      ...PLANO_SAUDAVEL.classification,
      unmatched: { fixed: ['Cinema'], guiltFree: [] },
    },
  };
  const v = alertasView(alertasFacts({ plan: tracking }));
  const rows = v.items.filter(i => i.kind === 'plan');
  assert.deepEqual(rows.map(r => r.id), ['plano:excedido', 'plano:nao-planejado', 'plano:configuracao']);
  assert.match(rows[0].text, /1 categoria excedida/);
  assert.match(rows[1].text, /1 categoria sem orçamento/);
  assert.doesNotMatch(rows[1].text, /lançamentos/);
  assert.equal(rows[0].tone, 'bad');
  assert.ok(rows.every(r => /^\/plano\?month=\d{4}-\d{2}$/.test(r.href)), 'o link abre o mês em andamento');
  assert.ok(rows.every(r => r.tooltip.length > 20));

  const envelope = {
    budgetSemantics: { mode: 'envelope', available: true },
    attention: [
      { type: 'overspent', name: 'Lazer', amount: 1200 },
      { type: 'overspent', name: 'Casa', amount: 300 },
      { type: 'overallocated', amount: 700 },
      { type: 'drawdown', name: 'Viagem', amount: 400 },
    ],
  };
  const env = alertasView(alertasFacts({ plan: envelope }));
  const envRows = env.items.filter(i => i.kind === 'plan');
  assert.deepEqual(envRows.map(r => r.id), ['plano:excedido', 'plano:sobrealocado', 'plano:saque']);
  assert.match(envRows[0].text, /2 categorias excedidas/);
  assert.match(envRows[1].text, /1 grupo/);
  assert.match(envRows[2].text, /1 saque de envelope/);

  assert.equal(alertasView(alertasFacts({ plan: PLANO_SAUDAVEL })).total, 0);
  const quaseTudo = { ...PLANO_SAUDAVEL, classification: {
    ...PLANO_SAUDAVEL.classification, coverage: { pct: 98, other: 500 },
    overlaps: [], unmatched: { fixed: [], guiltFree: [] },
  }, unplanned: { total: 0, zeroBudget: [], uncategorized: { count: 0, total: 0 } } };
  assert.equal(alertasView(alertasFacts({ plan: quaseTudo })).total, 0,
    'classificação ≥ 95% sem pendência não vira alerta');
  assert.match(alertasView(alertasFacts({ plan: null })).unchecked, /plano/);
});

test('alertasFacts/View: categoria sem orçamento e transação sem categoria contam em unidades separadas', () => {
  const plan = {
    ...PLANO_SAUDAVEL,
    unplanned: {
      total: 12000,
      zeroBudget: [{ name: 'Mercado', spent: 10000 }],
      uncategorized: { count: 2, total: 2000 },
    },
  };
  const v = alertasView(alertasFacts({ plan, uncategorized: { count: 2, total: 2000 } }));
  const plano = v.items.find(i => i.id === 'plano:nao-planejado');
  assert.equal(plano.text, '1 categoria sem orçamento');
  assert.equal(plano.detail, 'R$\u00a0100,00 no mês', 'o valor é só o da categoria sem orçamento');
  const semCategoria = v.items.find(i => i.id === 'categoria:mes');
  assert.match(semCategoria.text, /2 lançamentos sem categoria/);
  assert.equal(v.items.some(i => /\b3 lançamentos\b|\b12 lançamentos\b/.test(i.text)), false);
});

test('alertasFacts: atrasados viram contagem e soma; sem atraso, contagem zero', () => {
  const overdue = [{ amount: -12000 }, { amount: -3050 }, { amount: 500 }];
  assert.deepEqual(alertasFacts({ overdue }).overdue, { count: 3, amount: -14550, failed: false });
  assert.deepEqual(alertasFacts({ overdue: [] }).overdue, { count: 0, amount: 0, failed: false });
  assert.equal(alertasFacts({}).overdue, null);
});

test('alertasView: atrasados são UMA linha crítica agregada com link para a Agenda do mês corrente', () => {
  const v = alertasView(alertasFacts({ overdue: [{ amount: -12000 }, { amount: -3050 }] }));
  const rows = v.items.filter(i => i.id === 'agenda:atrasados');
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.tone, 'bad');
  assert.equal(row.text, '2 agendamentos atrasados');
  assert.equal(row.amount, -15050);
  assert.equal(row.amountCls, 'val-out');
  assert.match(row.href, /^\/\?mes=\d{4}-\d{2}#dash-upcoming$/);
  assert.equal(v.critical, 1);
});

test('alertasView: singular e ausência de atraso', () => {
  const um = alertasView(alertasFacts({ overdue: [{ amount: -100 }] }));
  assert.equal(um.items.find(i => i.id === 'agenda:atrasados').text, '1 agendamento atrasado');
  const nenhum = alertasView(alertasFacts({ overdue: [] }));
  assert.equal(nenhum.items.some(i => i.id === 'agenda:atrasados'), false);
});

test('alertasView: atrasados não conferidos entram em "não conferido", sem linha', () => {
  const v = alertasView(alertasFacts({ overdue: null }));
  assert.equal(v.items.length, 0);
  assert.match(v.unchecked, /agendamentos/);
});

test('alertBadgeCount: ícone = só linhas críticas; avisos não contam', () => {
  const soAvisos = alertasFacts({
    creditEnd: { date: '2026-11-12', exhausted: false, disponivel: 100 },
    uncategorized: { count: 3, total: 4500 }, overdue: [],
  });
  assert.equal(alertasView(soAvisos).total, 2);
  assert.equal(alertBadgeCount(soAvisos), 0);
  const comAtraso = alertasFacts({ overdue: [{ amount: -100 }, { amount: -200 }],
    uncategorized: { count: 3, total: 4500 } });
  assert.equal(alertBadgeCount(comAtraso), 1);
  assert.equal(alertBadgeCount(comAtraso), alertasView(comAtraso).critical);
});
