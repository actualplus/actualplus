'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPergunteService } = require('../daemon/pergunte-service.js');
const { openDatabase } = require('../lib/db.js');
function fixture(t, overrides = {}) {
  const slug = t.name.replace(/\W/g, '');
  const file = path.join(process.env.ACTUALPLUS_CACHE_DIR, `${slug}.json`);
  const db = openDatabase(path.join(process.env.ACTUALPLUS_CACHE_DIR, `${slug}.sqlite`));
  const sent = [];
  const service = createPergunteService({
    file, db, today: () => '2026-11-09', configured: () => true,
    provider: () => 'anthropic',
    categories: () => [{ id: 'delivery', name: 'Delivery' }, { id: 'mercado', name: 'Mercado' }],
    payees: () => [{ id: 'p1', name: 'Padaria' }],
    accounts: () => [{ id: 'a1', name: 'Conta B' }],
    transactions: () => [{ date: '2026-11-02', amount: -12500, categoryId: 'delivery', flowKind: 'despesa', currency: 'BRL' }],
    classify: async req => { sent.push(req); return { text: JSON.stringify({ kind: 'expenses', from: '2026-11-01', to: '2026-11-09', categoryId: 'delivery' }), tokensIn: 80, tokensOut: 20, provider: 'anthropic' }; },
    ...overrides,
  });
  return { service, file, db, sent };
}
const request = { question: 'Quanto gastei com delivery?', consent: true, consentVersion: 4, month: '2026-11', page: 'dashboard' };

test('resposta calcula dados reais, cita recorte e persiste apenas consumo', async t => {
  const { service, db, sent } = fixture(t);
  const result = await service.ask(request);
  assert.equal(result.total, 12500);
  assert.equal(result.source.href, '/transacoes?de=2026-11-01&ate=2026-11-09');
  assert.equal(result.source.category, 'Delivery');
  assert.equal(result.usage.tokensIn, 80);
  assert.equal(service.status().questions, 1);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM pergunte_uso').get()), /delivery|Quanto|12500/);
  assert.doesNotMatch(JSON.stringify(sent), /12500/);
  assert.equal(fixture(t).service.status().questions, 1);
});

test('sem consentimento ou configuração não consulta nem chama provedor', async t => {
  let calls = 0;
  const { service } = fixture(t, { categories: () => { calls++; return []; } });
  await assert.rejects(service.ask({ ...request, consent: false }), /consent_required/);
  await assert.rejects(service.ask({ ...request, question: 'x'.repeat(1001) }), /invalid_request/);
  assert.equal(calls, 0);
  const other = fixture(t, { configured: () => false }).service;
  await assert.rejects(other.ask(request), /not_configured/);
});

test('plano inválido não alcança lançamentos; tentativa continua contabilizada', async t => {
  const { service } = fixture(t, {
    classify: async () => ({ text: '{"kind":"sql","sql":"DELETE"}', tokensIn: 8, tokensOut: 2 }),
    transactions: () => { assert.fail('não deve consultar'); },
  });
  await assert.rejects(service.ask(request), /invalid_plan/);
  assert.equal(service.status().questions, 1);
  assert.equal(service.status().tokensIn, 16); // plano + uma nova tentativa, uma pergunta na cota
});

test('quota persistente impede chamada e reseta no mês seguinte', async t => {
  let now = '2026-11-09';
  const { service, sent } = fixture(t, { limit: 1, today: () => now });
  await service.ask(request);
  await assert.rejects(service.ask(request), /monthly_limit/);
  assert.equal(sent.length, 1);
  now = '2026-12-01';
  assert.equal(service.status().questions, 0);
});

test('duas perguntas simultâneas (duas abas) não se bloqueiam e contam uma vez cada', async t => {
  let release = () => {};
  const pending = new Promise(resolve => { release = () => resolve(undefined); });
  const { service } = fixture(t, { classify: async () => { await pending; return { text: JSON.stringify({ kind: 'expenses', from: '2026-11-01', to: '2026-11-09', categoryId: 'delivery' }), tokensIn: 5, tokensOut: 1 }; } });
  const first = service.ask(request);
  const second = service.ask(request);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.total, 12500);
  assert.equal(b.total, 12500);
  assert.equal(service.status().questions, 2);
  assert.equal(service.status().tokensIn, 10);
});

test('falha do provedor não expõe detalhes e continua contabilizada', async t => {
  const { service } = fixture(t, { classify: async () => { throw new Error('secret-key'); } });
  await assert.rejects(service.ask(request), /provider_failed/);
  assert.equal(service.status().questions, 1);
});

test('consumo corrompido bloqueia antes de chamar o provedor', async t => {
  const { service, file, sent } = fixture(t);
  fs.writeFileSync(file, '{broken');
  await assert.rejects(service.ask(request), /usage_unavailable/);
  assert.equal(sent.length, 0);
});

test('JSON legado de consumo entra uma vez e o banco manda depois', async t => {
  const slug = t.name.replace(/\W/g, '');
  const file = path.join(process.env.ACTUALPLUS_CACHE_DIR, `${slug}.json`);
  const db = openDatabase(path.join(process.env.ACTUALPLUS_CACHE_DIR, `${slug}.sqlite`));
  fs.writeFileSync(file, JSON.stringify({ month: '2026-11', questions: 7, tokensIn: 70, tokensOut: 7 }), { mode: 0o600 });
  const service = createPergunteService({
    file, db, today: () => '2026-11-09', configured: () => true, provider: () => 'anthropic',
    categories: () => [], payees: () => [], accounts: () => [], transactions: () => [],
  });
  assert.equal(service.status().questions, 7);
  assert.equal(service.status().tokensIn, 70);
  fs.writeFileSync(file, JSON.stringify({ month: '2026-11', questions: 99, tokensIn: 99, tokensOut: 99 }));
  assert.equal(service.status().questions, 7, 'o legado não volta por cima');
});

test('consumo mantém só o mês corrente', async t => {
  const { db } = fixture(t);
  db.prepare('INSERT INTO pergunte_uso(mes, perguntas, tokens_in, tokens_out) VALUES (?, ?, ?, ?)')
    .run('2026-10', 3, 30, 3);
  const { service } = fixture(t, { today: () => '2026-11-09' });
  await service.ask(request);
  const meses = db.prepare('SELECT mes FROM pergunte_uso').all().map(row => row.mes);
  assert.deepEqual(meses, ['2026-11']);
});

test('folga usa retrato de hoje e não transforma falta de salário em zero', async t => {
  let budget = { mode: 'tracking', asOf: '2026-11-09', untilSalary: true, available: -12345, perDay: null, until: '2026-11-20', partial: true };
  const { service } = fixture(t, {
    classify: async () => ({ text: JSON.stringify({ kind: 'allowance', from: '2026-11-01', to: '2026-11-09', categoryId: null }) }),
    allowance: () => budget,
  });
  const response = await service.ask(request);
  assert.equal(response.total, -12345);
  assert.equal(response.partial, true);
  budget = { ...budget, untilSalary: false };
  const missing = await service.ask(request);
  assert.equal(missing.unavailable, true);
  assert.equal(missing.total, undefined);
});

test('recorrências são detectadas pela fonte existente, sem afirmar assinatura contratada', async t => {
  const { service } = fixture(t, {
    classify: async () => ({ text: JSON.stringify({ kind: 'recurring', from: '2026-11-01', to: '2026-11-09', categoryId: null }) }),
    recurring: () => ({ asOf: '2026-11-09', monthlyTotal: 4990, active: [{ description: 'Serviço', amount: 4990 }] }),
  });
  const result = await service.ask(request);
  assert.deepEqual(result.rows, [{ label: 'Serviço', amount: 4990 }]);
  assert.equal(result.source.href, '/insights');
  assert.equal(result.total, 4990);
});

test('integra o cliente LLM existente e envia apenas pergunta, contexto e catálogo (plano único, sem ferramentas)', async t => {
  const { withLlm, reply } = require('./_llm-harness.js');
  const providers = require('../integrations/llm/providers.js');
  const originalSupport = providers.toolsSupported;
  providers.toolsSupported = () => false;
  t.after(() => { providers.toolsSupported = originalSupport; });
  const { todayISO } = require('../lib/format-shared.js');
  const db = require('../actual/db.js');
  const actual = require('../actual');
  const originalDb = db.withDb;
  const originalTransactions = actual.fetchMonthTransactions;
  t.after(() => { db.withDb = originalDb; actual.fetchMonthTransactions = originalTransactions; });
  db.withDb = fn => fn(/** @type {any} */ ({ prepare: () => ({ all: () => [{ id: 'delivery', name: 'Delivery' }] }) }));
  actual.fetchMonthTransactions = () => [/** @type {any} */ ({ date: todayISO(), amount: -1234567, categoryId: 'delivery', flowKind: 'despesa', currency: 'BRL' })];
  const plan = { kind: 'expenses', from: todayISO().slice(0, 7) + '-01', to: todayISO(), categoryId: 'delivery' };
  await withLlm({ respond: body => reply(/Você interpreta/.test(JSON.stringify(body.system)) ? JSON.stringify(plan) : 'Você gastou R$ 12.345,67.') }, async (_llm, sent) => {
    const service = require('../daemon/pergunte-service.js').pergunteService();
    const result = await service.ask({ ...request, month: todayISO().slice(0, 7) });
    assert.equal(result.total, 1234567);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].max_tokens, 1500);
    assert.equal(sent[1].max_tokens, 800);
    assert.equal(result.narrative, 'Você gastou R$ 12.345,67.');
    assert.doesNotMatch(JSON.stringify(sent[0]), /1234567/);
    assert.match(JSON.stringify(sent[1]), /12\.345,67/);
    assert.match(JSON.stringify(sent), /Delivery/);
    assert.match(JSON.stringify(sent), /SOMENTE LEITURA/);
  });
});

const txns = [
  { id: 't1', date: '2026-10-03', amount: -5000, categoryId: 'mercado', categoryName: 'Mercado', payeeId: 'p1', payeeName: 'Padaria', accountId: 'a1', accountName: 'Conta B', notes: 'pão', flowKind: 'despesa', currency: 'BRL' },
  { id: 't2', date: '2026-10-09', amount: -15000, categoryId: 'mercado', categoryName: 'Mercado', payeeId: 'p1', payeeName: 'Padaria', accountId: 'a1', accountName: 'Conta B', notes: '', flowKind: 'despesa', currency: 'BRL' },
  { id: 't3', date: '2026-09-15', amount: -9000, categoryId: 'mercado', categoryName: 'Mercado', payeeId: 'p1', payeeName: 'Padaria', accountId: 'a1', accountName: 'Conta B', notes: '', flowKind: 'despesa', currency: 'BRL' },
  { id: 't4', date: '2026-10-12', amount: -300, categoryId: 'delivery', categoryName: 'Delivery', payeeId: 'p1', payeeName: 'Padaria', accountId: 'a1', accountName: 'Conta B', notes: '', flowKind: 'despesa', currency: 'BRL' },
];
const monthRows = month => txns.filter(row => row.date.startsWith(month));
const planText = plan => JSON.stringify(plan);
const mercado = { kind: 'expenses', from: '2026-10-01', to: '2026-10-31', categoryIds: ['mercado'] };
const ask = (service, question, history) => service.ask({ ...request, question, history });

test('conversa de 3 turnos herda período e filtros e envia plano+resumo no histórico', async t => {
  const plans = [mercado, { ...mercado, from: '2026-09-01', to: '2026-09-30' },
    { kind: 'transactions', from: '2026-09-01', to: '2026-09-30', categoryIds: ['mercado'], flow: 'despesa', sort: 'amount', order: 'desc', limit: 5 }];
  const { service, sent } = fixture(t, {
    transactions: monthRows,
    classify: async req => { sent.push(req); return { text: planText(plans[sent.length - 1]), tokensIn: 10, tokensOut: 5 }; },
  });
  const first = await ask(service, 'quanto gastei com mercado em outubro?', []);
  assert.equal(first.total, 20000);
  assert.deepEqual(first.plan.categoryIds, ['mercado']);
  assert.equal(first.summary.total, 20000);
  assert.equal(sent[0].history.length, 0);
  const turn = r => ({ question: r.q, plan: r.data.plan, summary: r.data.summary });
  const second = await ask(service, 'e em setembro?', [turn({ q: 'quanto gastei com mercado em outubro?', data: first })]);
  assert.equal(second.total, 9000);
  assert.deepEqual(sent[1].history[0].plan.categoryIds, ['mercado']);
  assert.equal(sent[1].history[0].summary.total, 20000);
  const third = await ask(service, 'quais foram as 5 maiores?', [
    turn({ q: 'quanto gastei com mercado em outubro?', data: first }), turn({ q: 'e em setembro?', data: second })]);
  assert.equal(third.kind, 'transactions');
  assert.equal(third.rows.length, 1);
  assert.equal(third.rows[0].payee, 'Padaria');
  assert.equal(third.source.href, '/transacoes?de=2026-09-01&ate=2026-09-30');
  assert.equal(sent[2].history.length, 2);
  assert.equal(service.status().questions, 3);
});

test('transactions aplica filtros do plano e informa total e quantidade acima do limite', async t => {
  const { service } = fixture(t, { transactions: monthRows, classify: async () => ({ text: planText({ kind: 'transactions',
    from: '2026-10-01', to: '2026-10-31', payeeIds: ['p1'], accountIds: ['a1'], minAmount: 40, sort: 'amount', order: 'asc', limit: 1 }) }) });
  const result = await ask(service, 'maiores da padaria', []);
  assert.equal(result.count, 2);
  assert.equal(result.shown, 1);
  assert.equal(result.total, 20000);
  assert.equal(result.rows[0].amount, -5000);
});

test('histórico recusa formato inválido, plano fora do catálogo e excesso de turnos', async t => {
  const { service, sent } = fixture(t);
  const good = { question: 'q', plan: { ...mercado }, summary: { total: 1, count: 1, rows: [{ label: 'a', amount: 1 }] } };
  const bad = [
    ['texto solto'], [{ question: 'q' }], [{ ...good, plan: { ...mercado, categoryIds: ['inventada'] } }],
    [{ ...good, summary: { total: 1, count: 1, rows: Array(6).fill({ label: 'a', amount: 1 }) } }],
    [{ ...good, extra: 1 }], [{ ...good, summary: { total: 'x', count: 1, rows: [] } }],
    Array(7).fill(good), [{ ...good, question: 'x'.repeat(1001) }],
  ];
  for (const history of bad) await assert.rejects(ask(service, 'e agora?', history), /invalid_request/, JSON.stringify(history).slice(0, 60));
  assert.equal(sent.length, 0);
  assert.equal(service.status().questions, 0);
  await ask(service, 'e agora?', Array(6).fill(good));
  assert.equal(sent[0].history.length, 6);
});

test('clarify devolve pergunta e opções sem consultar lançamentos nem redigir', async t => {
  let narrated = 0;
  const { service } = fixture(t, {
    transactions: () => { assert.fail('não consulta'); },
    narrate: async () => { narrated++; return { text: 'x' }; },
    classify: async () => ({ text: planText({ kind: 'clarify', question: 'Qual categoria?',
      options: [{ label: 'Mercado', question: 'Quanto gastei com Mercado?' }, { label: 'Delivery', question: 'Quanto gastei com Delivery?' }] }) }),
  });
  const result = await ask(service, 'quanto gastei com comida?', []);
  assert.equal(result.kind, 'clarify');
  assert.equal(result.options.length, 2);
  assert.equal(narrated, 0);
  assert.equal(service.status().questions, 1);
});

test('unsupported traz sugestão de pergunta suportada', async t => {
  const { service } = fixture(t, { classify: async () => ({ text: planText({ kind: 'unsupported', suggestion: 'Quanto gastei neste mês?' }) }) });
  const result = await ask(service, 'apague tudo', []);
  assert.equal(result.kind, 'unsupported');
  assert.equal(result.suggestion, 'Quanto gastei neste mês?');
});

test('plano inválido recebe UMA nova tentativa com o erro de validação e conta 1 vez na cota', async t => {
  const answers = [{ kind: 'expenses', from: '2026-11-01', to: '2026-11-09', categoryIds: ['inventada'] },
    { kind: 'expenses', from: '2026-11-01', to: '2026-11-09', categoryIds: ['delivery'] }];
  const { service, sent } = fixture(t, { classify: async req => { sent.push(req); return { text: planText(answers[sent.length - 1]), tokensIn: 30, tokensOut: 7 }; } });
  const result = await ask(service, 'quanto gastei?', []);
  assert.equal(result.total, 12500);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].retry, undefined);
  assert.match(sent[1].retry.error, /invalid_category/);
  assert.match(sent[1].retry.error, /categoryIds/);
  assert.equal(service.status().questions, 1);
  assert.equal(service.status().tokensIn, 60);
  assert.equal(service.status().tokensOut, 14);
  assert.equal(result.usage.tokensIn, 60);
});

test('segunda falha de validação desiste, sem terceira chamada e sem consultar lançamentos', async t => {
  const { service, sent } = fixture(t, {
    transactions: () => { assert.fail('não consulta'); },
    classify: async req => { sent.push(req); return { text: 'não é json', tokensIn: 4, tokensOut: 1 }; },
  });
  await assert.rejects(ask(service, 'x', []), /invalid_plan/);
  assert.equal(sent.length, 2);
  assert.equal(service.status().questions, 1);
  assert.equal(service.status().tokensIn, 8);
});

test('falha do provedor no plano não gera nova tentativa', async t => {
  let calls = 0;
  const { service } = fixture(t, { classify: async () => { calls++; throw new Error('down'); } });
  await assert.rejects(ask(service, 'x', []), /provider_failed/);
  assert.equal(calls, 1);
});

test('redação em linguagem natural usa só o resultado calculado e soma os tokens', async t => {
  const narrated = [];
  const { service } = fixture(t, { narrate: async input => { narrated.push(input); return { text: 'Você gastou R$ 125,00 em 1 lançamento de Delivery.', tokensIn: 40, tokensOut: 9, provider: 'anthropic' }; } });
  const result = await ask(service, 'quanto gastei com delivery?', []);
  assert.equal(result.narrative, 'Você gastou R$ 125,00 em 1 lançamento de Delivery.');
  assert.equal(result.total, 12500);
  assert.equal(result.usage.tokensIn, 120);
  assert.equal(service.status().questions, 1);
  assert.equal(service.status().tokensIn, 120);
  assert.equal(narrated.length, 1);
  assert.equal(narrated[0].question, 'quanto gastei com delivery?');
  assert.deepEqual(narrated[0].plan.categoryIds, ['delivery']);
  assert.match(JSON.stringify(narrated[0].result), /125,00/);
});

test('redação mostra no máximo as linhas exibidas e nunca as outras', async t => {
  const many = Array.from({ length: 60 }, (_, i) => ({ ...txns[0], id: 'x' + i, date: '2026-10-05', amount: -(100 + i) }));
  const narrated = [];
  const { service } = fixture(t, { transactions: () => many,
    narrate: async input => { narrated.push(input); return { text: 'ok' }; },
    classify: async () => ({ text: planText({ kind: 'transactions', from: '2026-10-01', to: '2026-10-31', limit: 3 }) }) });
  const result = await ask(service, 'lista', []);
  assert.equal(result.count, 60);
  assert.equal(narrated[0].result.rows.length, 3);
  assert.equal(narrated[0].result.count, 60);
});

test('se a redação falha ou inventa números, a resposta degrada para o template sem erro', async t => {
  for (const narrate of [async () => { throw new Error('boom'); }, async () => ({ text: 'Você gastou R$ 999,00.' }), async () => ({ text: '   ' }),
    async () => ({ text: 'x'.repeat(2000) })]) {
    const { service } = fixture(t, { narrate });
    const result = await ask(service, 'quanto gastei?', []);
    assert.equal(result.narrative, undefined);
    assert.equal(result.total, 12500);
    assert.equal(result.kind, 'expenses');
  }
});

test('versão do consentimento antiga ou ausente exige novo aceite', async t => {
  const { service, sent } = fixture(t);
  for (const consentVersion of [undefined, 1, 2, '3']) await assert.rejects(service.ask({ ...request, consentVersion }), /consent_required/);
  assert.equal(sent.length, 0);
  assert.equal(service.status().questions, 0);
  assert.equal(service.status().consentVersion, 4);
});

test('o modelo recebe catálogos de categorias, favorecidos e contas', async t => {
  const { service, sent } = fixture(t);
  await service.ask(request);
  assert.deepEqual(sent[0].payees, [{ id: 'p1', name: 'Padaria' }]);
  assert.deepEqual(sent[0].accounts, [{ id: 'a1', name: 'Conta B' }]);
});

test('prompt do plano descreve os tipos novos, a herança de contexto e os catálogos', () => {
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'pergunte.txt'), 'utf8');
  for (const word of ['transactions', 'clarify', 'unsupported', 'suggestion', 'history', 'herd', 'payeeIds', 'accountIds', 'categoryIds',
    'minAmount', 'flow', 'groupBy', 'limit', 'retry', 'payees', 'accounts', 'SOMENTE LEITURA']) assert.ok(prompt.includes(word), word);
});

test('minAmount em reais mantém a mesma unidade no plano devolvido e no histórico em 3 turnos', async t => {
  const filtered = { ...mercado, minAmount: 50 };
  const { service, sent } = fixture(t, { transactions: monthRows,
    classify: async req => { sent.push(req); return { text: planText(filtered), tokensIn: 1, tokensOut: 1 }; } });
  const turn = (question, data) => ({ question, plan: data.plan, summary: data.summary });
  const first = await ask(service, 'mercado acima de 50?', []);
  assert.equal(first.plan.minAmount, 50);
  const second = await ask(service, 'e de novo?', [turn('mercado acima de 50?', first)]);
  assert.equal(sent[1].history[0].plan.minAmount, 50);
  assert.equal(second.plan.minAmount, 50);
  const third = await ask(service, 'mais uma?', [turn('mercado acima de 50?', first), turn('e de novo?', second)]);
  assert.equal(sent[2].history[1].plan.minAmount, 50);
  assert.equal(third.plan.minAmount, 50);
  assert.equal(third.total, first.total);
});

test('orçamento único da pergunta: repassa o saldo e pula nova tentativa e redação sem saldo', async t => {
  let clock = 0;
  const deadlines = [];
  const { service } = fixture(t, { budgetMs: 40000, now: () => clock,
    classify: async (req, opts) => { deadlines.push(['classify', opts?.deadlineMs]); clock += 28000; return { text: 'não é json' }; } });
  await assert.rejects(ask(service, 'quanto gastei?', []), /invalid_plan/);
  assert.deepEqual(deadlines, [['classify', 30000], ['classify', 12000]]);

  clock = 0;
  deadlines.length = 0;
  const starved = fixture(t, { budgetMs: 40000, now: () => clock,
    classify: async (req, opts) => { deadlines.push(opts.deadlineMs); clock += 36000; return { text: 'não é json' }; } });
  await assert.rejects(ask(starved.service, 'quanto gastei?', []), /invalid_plan/);
  assert.deepEqual(deadlines, [30000]);

  clock = 0;
  const seen = [];
  const second = fixture(t, { budgetMs: 40000, now: () => clock,
    classify: async (req, opts) => { seen.push(['classify', opts.deadlineMs]); clock += 36000; return { text: planText(mercado) }; },
    narrate: async (input, opts) => { seen.push(['narrate', opts.deadlineMs]); return { text: 'ok' }; } });
  const result = await ask(second.service, 'mercado?', []);
  assert.deepEqual(seen, [['classify', 30000]]);
  assert.equal(result.narrative, undefined);
  assert.equal(result.kind, 'expenses');

  clock = 0;
  const partial = [];
  const third = fixture(t, { budgetMs: 40000, now: () => clock,
    classify: async (req, opts) => { partial.push(opts.deadlineMs); clock += 18000; return { text: planText(mercado) }; },
    narrate: async (input, opts) => { partial.push(opts.deadlineMs); return { text: 'ok' }; } });
  await ask(third.service, 'mercado?', []);
  assert.deepEqual(partial, [30000, 20000]);
});

test('redação com valor monetário montado por fragmentos cai no template', async t => {
  const { service } = fixture(t, { narrate: async () => ({ text: 'Você gastou R$ 125,11 em delivery.' }) });
  const bad = await ask(service, 'quanto gastei com delivery?', []);
  assert.equal(bad.narrative, undefined);
  const ok = fixture(t, { narrate: async () => ({ text: 'Você gastou R$ 125,00 em delivery.' }) });
  assert.equal((await ask(ok.service, 'quanto gastei com delivery?', [])).narrative, 'Você gastou R$ 125,00 em delivery.');
});
