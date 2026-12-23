'use strict';
require('./_setup');
const { openDatabase } = require('../lib/db.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { withLlm, reply } = require('./_llm-harness.js');
const { instantBackoff } = require('./_timers.js');
const { createPergunteService } = require('../daemon/pergunte-service.js');

const row = (date, amount, extra = {}) => ({
  date, amount, categoryId: 'rest', categoryName: 'Restaurante', payeeId: 'p1', payeeName: 'iFood',
  accountId: 'a1', accountName: 'Conta B', notes: '', flowKind: 'despesa', currency: 'BRL', ...extra,
});
const ROWS = [row('2026-03-02', -4500), row('2026-06-10', -9000), row('2026-09-11', -2000, { payeeId: 'p2', payeeName: 'Padaria' })];
const usa = (...calls) => ({ status: 200, body: {
  content: calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input })),
  usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'tool_use' } });
const ask = { question: 'Quanto gastei no iFood em 2026 e qual foi o maior pedido?', consent: true, consentVersion: 4, month: '2026-11', page: 'dashboard' };
const COMPOSTA = () => [
  usa(['t1', 'agregar', { from: '2026-01-01', to: '2026-11-09', text: 'ifood', groupBy: 'category' }],
    ['t2', 'buscar_transacoes', { from: '2026-01-01', to: '2026-11-09', text: 'ifood', sort: 'amount', order: 'desc', limit: 1 }]),
  reply('Você gastou R$ 135,00 no iFood; o maior pedido foi de R$ 90,00.'),
];

async function rig(t, llm, overrides = {}) {
  const calls = { classify: 0 };
  const clock = { now: Date.parse('2026-11-09T12:00:00Z') };
  const service = createPergunteService({
    file: path.join(process.env.ACTUALPLUS_CACHE_DIR, `${t.name.replace(/\W/g, '')}.json`),
    db: openDatabase(path.join(process.env.ACTUALPLUS_CACHE_DIR, `${t.name.replace(/\W/g, '')}.sqlite`)),
    today: () => '2026-11-09', configured: () => true, provider: () => 'anthropic', now: () => clock.now,
    categories: () => [{ id: 'rest', name: 'Restaurante' }, { id: 'mercado', name: 'Mercado' }],
    payees: () => [{ id: 'p1', name: 'iFood' }, { id: 'p2', name: 'Padaria' }],
    accounts: () => [{ id: 'a1', name: 'Conta B' }],
    transactions: async month => ROWS.filter(r => r.date.startsWith(month)),
    recurring: async () => ({ active: [], monthlyTotal: 0, asOf: '2026-11-09' }),
    allowance: async () => null,
    supportsTools: () => true, toolLoop: req => llm.llmToolLoop(req),
    classify: async () => { calls.classify++; return { text: JSON.stringify({ kind: 'expenses', from: '2026-11-01', to: '2026-11-09' }), tokensIn: 5, tokensOut: 1 }; },
    ...overrides,
  });
  return { service, calls, clock };
}

test('pergunta composta em 2 rodadas: texto do modelo, 2 blocos de dados do servidor e cota contada 1×', async t => {
  const respostas = COMPOSTA();
  await withLlm({ respond: () => respostas.shift() }, async llm => {
    const { service, calls } = await rig(t, llm);
    const out = await service.ask(ask);
    assert.equal(out.mode, 'tools');
    assert.equal(out.narrative, 'Você gastou R$ 135,00 no iFood; o maior pedido foi de R$ 90,00.');
    assert.deepEqual(out.blocks.map(b => [b.tool, b.kind]), [['agregar', 'expenses'], ['buscar_transacoes', 'transactions']]);
    assert.equal(out.blocks[0].total, 13500);
    assert.equal(out.blocks[1].rows[0].amount, -9000);
    assert.equal(out.blocks[1].source.href, '/transacoes?de=2026-01-01&ate=2026-11-09');
    assert.deepEqual(out.toolTrace.map(x => [x.round, x.name, x.ok]), [[1, 'agregar', true], [1, 'buscar_transacoes', true]]);
    assert.equal(out.usage.rounds, 2);
    assert.equal(out.usage.tokensIn, 1000);
    assert.equal(out.usage.tokensOut, 100);
    assert.equal(service.status().questions, 1);
    assert.equal(service.status().tokensIn, 1000);
    assert.equal(calls.classify, 0);
    assert.match(out.conversationId, /^[0-9a-f-]{36}$/);
  });
});

test('ensaio de regras envia as três taxas ao modelo mesmo com o corte de fatos', async t => {
  const rule = { stage: null, conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'is', value: 'compra' }],
    actions: [{ field: 'category', op: 'set', value: 'mercado' }] };
  const rules = [
    { ...rule, id: 'suportada' },
    ...Array.from({ length: 51 }, (_, i) => ({
      ...rule, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      actions: [{ field: 'cleared', op: 'set', value: true }, { op: 'append-notes', value: 'x' }],
    })),
  ];
  const input = { de: '2026-06-01', ate: '2026-06-30', inputMode: 'current_state',
    candidate: { operation: 'disable', ruleId: rules[1].id } };
  const narrative = 'A cobertura foi de 1,9% nas regras originais, 2% nas candidatas e 50% nos lançamentos.';
  const responses = [usa(['t1', 'automacao_simular', input]), reply(narrative)];
  await withLlm({ respond: () => responses.shift() }, async (llm, sent) => {
    const { service } = await rig(t, llm, {
      rules: async () => rules,
      transactions: async month => month === '2026-06' ? [
        row('2026-06-10', -9000, { id: 'brl', notes: 'compra', transferId: null }),
        row('2026-06-11', -1000, { id: 'usd', currency: 'USD', transferId: null }),
      ] : [],
    });
    const out = await service.ask({ ...ask, question: 'Qual é a cobertura do ensaio de regras?' });
    const [{ content }] = sent[1].messages.at(-1).content;
    const [facts, notice] = content.split('\n');
    assert.equal(facts.length, 8000);
    assert.match(notice, /^\[resultado truncado: 8000 de \d+ caracteres\]$/);
    assert.match(facts, /"supportedRate":"1,9%"/);
    assert.match(facts, /"supportedRate":"2%"/);
    assert.match(facts, /"completeRate":"50%"/);
    assert.match(facts, /"unsupported_action_field","unsupported_action_operator"/);
    assert.equal(out.narrative, narrative);
  });
});

test('texto do modelo com número que nenhuma ferramenta devolveu é descartado; os blocos ficam', async t => {
  const respostas = [COMPOSTA()[0], reply('Você gastou R$ 999,00 no iFood.')];
  await withLlm({ respond: () => respostas.shift() }, async llm => {
    const out = await (await rig(t, llm)).service.ask(ask);
    assert.equal(out.narrative, undefined);
    assert.equal(out.blocks.length, 2);
  });
});

test('texto do modelo escreve gasto sem sinal nos dois períodos; com fluxo "ambos" o sinal do saldo é mantido', async t => {
  const comparar = flow => [usa(['t1', 'comparar_periodos', { from: '2026-11-01', to: '2026-11-09', flow }]),
    reply('Você gastou -R$ 20,00 em novembro; em outubro foram R$ 0,00.')];
  for (const [flow, esperado] of [['despesa', 'Você gastou R$ 20,00 em novembro; em outubro foram R$ 0,00.'], ['ambos', 'Você gastou -R$ 20,00 em novembro; em outubro foram R$ 0,00.']]) {
    const respostas = comparar(flow);
    await withLlm({ respond: () => respostas.shift() }, async llm => {
      const { service } = await rig(t, llm, { transactions: async month => (month === '2026-11' ? [row('2026-11-03', -2000)] : []) });
      const out = await service.ask(ask);
      assert.equal(out.narrative, flow === 'ambos' ? esperado : esperado.replace('-R$', 'R$'));
      assert.deepEqual(out.blocks[0].rows[0], { label: 'Restaurante', current: flow === 'ambos' ? -2000 : 2000, previous: 0, amount: flow === 'ambos' ? -2000 : 2000 });
    });
  }
});

test('folga negativa mantém o sinal no texto do modelo; gasto continua sem sinal', async t => {
  const folga = { mode: 'daily', untilSalary: true, available: -12500, perDay: -2500, until: '2026-11-14', asOf: '2026-11-09' };
  /** @type {[any, string, string][]} */
  const casos = [
    [usa(['t1', 'livre_ate_salario', {}]), 'Sua folga até o salário é -R$ 125,00.', 'Sua folga até o salário é -R$ 125,00.'],
    [usa(['t1', 'agregar', { from: '2026-11-01', to: '2026-11-09' }]), 'Você gastou -R$ 20,00 em novembro.', 'Você gastou R$ 20,00 em novembro.'],
  ];
  for (const [chamada, texto, esperado] of casos) {
    const respostas = [chamada, reply(texto)];
    await withLlm({ respond: () => respostas.shift() }, async llm => {
      const { service } = await rig(t, llm, { allowance: async () => folga, transactions: async month => (month === '2026-11' ? [row('2026-11-03', -2000)] : []) });
      assert.equal((await service.ask(ask)).narrative, esperado);
    });
  }
});

test('variação de comparar_periodos mantém o sinal; gasto simples e linhas de lançamento ficam sem sinal', async t => {
  const periodo = { from: '2026-11-01', to: '2026-11-09' };
  const mercado = { categoryId: 'mercado', categoryName: 'Mercado' };
  const mes = (atual, anterior) => async month => ({
    '2026-11': [row('2026-11-03', atual, mercado)], '2026-10': [row('2026-10-03', anterior, mercado)],
  })[month] || [];
  /** @type {[string, number[], string, string][]} */
  const casos = [
    ['queda', [-2000, -5000], 'A variação no gasto com Mercado foi de -R$ 30,00.', 'A variação no gasto com Mercado foi de -R$ 30,00.'],
    ['aumento', [-5000, -2000], 'A variação no gasto com Mercado foi de +R$ 30,00.', 'A variação no gasto com Mercado foi de +R$ 30,00.'],
    ['gasto atual', [-2000, -5000], 'Neste mês você gastou -R$ 20,00 com Mercado.', 'Neste mês você gastou R$ 20,00 com Mercado.'],
  ];
  for (const [nome, [atual, anterior], texto, esperado] of casos) {
    const respostas = [usa(['t1', 'comparar_periodos', periodo]), reply(texto)];
    await withLlm({ respond: () => respostas.shift() }, async llm => {
      const { service } = await rig(t, llm, { transactions: mes(atual, anterior) });
      assert.equal((await service.ask(ask)).narrative, esperado, nome);
    });
  }
  const lista = [usa(['t1', 'buscar_transacoes', { ...periodo, sort: 'amount' }]), reply('A compra foi de -R$ 20,00.')];
  await withLlm({ respond: () => lista.shift() }, async llm => {
    const { service } = await rig(t, llm, { transactions: mes(-2000, 0) });
    assert.equal((await service.ask(ask)).narrative, 'A compra foi de R$ 20,00.');
  });
});

test('continuação via conversationId: o servidor reenvia a pergunta anterior e um resumo, sem o resultado bruto', async t => {
  const respostas = [...COMPOSTA(), reply('Em setembro não houve gasto no iFood.')];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const { service } = await rig(t, llm);
    const first = await service.ask(ask);
    const second = await service.ask({ ...ask, question: 'e em setembro?', conversationId: first.conversationId });
    assert.equal(second.conversationId, first.conversationId);
    assert.equal(second.conversationExpired, undefined);
    const text = JSON.stringify(sent[2].messages);
    assert.match(text, /Quanto gastei no iFood em 2026/);
    assert.match(text, /R\$ 135,00/);
    assert.doesNotMatch(text, /Conta B|tool_result/, 'resultados antigos de ferramenta voltam resumidos');
    assert.match(text, /e em setembro\?/);
    assert.equal(service.status().questions, 2);
  });
});

test('histórico expira em ~30 min: pergunta nova começa do zero e avisa', async t => {
  const respostas = [...COMPOSTA(), reply('Sem dados.')];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const { service, clock } = await rig(t, llm);
    const first = await service.ask(ask);
    clock.now += 31 * 60 * 1000;
    const second = await service.ask({ ...ask, question: 'e em setembro?', conversationId: first.conversationId });
    assert.equal(second.conversationExpired, true);
    assert.notEqual(second.conversationId, first.conversationId);
    assert.doesNotMatch(JSON.stringify(sent[2].messages), /Quanto gastei no iFood em 2026/);
  });
});

test('conversationId malformado é recusado e o histórico fica limitado a 6 turnos em memória', async t => {
  const respostas = Array.from({ length: 8 }, () => reply('Ok.'));
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const { service } = await rig(t, llm);
    await assert.rejects(service.ask({ ...ask, conversationId: 42 }), /invalid_request/);
    await assert.rejects(service.ask({ ...ask, conversationId: 'x'.repeat(100) }), /invalid_request/);
    let id;
    for (let i = 0; i < 8; i++) id = (await service.ask({ ...ask, question: `pergunta ${i}`, conversationId: id })).conversationId;
    const last = sent.at(-1).messages;
    assert.ok(last.filter(m => m.role === 'user').length <= 7);
    assert.doesNotMatch(JSON.stringify(last), /pergunta 0\b/);
  });
});

test('entrada fora do catálogo volta como erro ao modelo; nenhum dado é calculado nem exibido', async t => {
  const respostas = [usa(['t1', 'agregar', { from: '2026-01-01', to: '2026-11-09', categoryIds: ['x; DROP'] }]), reply('Não encontrei essa categoria.')];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const { service } = await rig(t, llm, { transactions: async () => assert.fail('não deve consultar') });
    const out = await service.ask(ask);
    assert.deepEqual(out.blocks, []);
    assert.deepEqual(out.toolTrace.map(x => x.ok), [false]);
    assert.match(JSON.stringify(sent[1].messages), /invalid_category/);
    assert.equal(out.narrative, 'Não encontrei essa categoria.');
  });
});

test('provedor sem suporte a ferramentas cai no plano único, com a mesma cota', async t => {
  await withLlm({ respond: () => assert.fail('sem chamada de ferramentas') }, async llm => {
    const { service, calls } = await rig(t, llm, { supportsTools: () => false });
    const out = await service.ask(ask);
    assert.equal(out.kind, 'expenses');
    assert.equal(out.mode, undefined);
    assert.equal(calls.classify, 1);
    assert.equal(service.status().questions, 1);
  });
});

test('erro 4xx do provedor na 1ª rodada (ferramentas recusadas) cai no plano único sem nova cota', async t => {
  await withLlm({ respond: () => ({ status: 400, body: { error: { message: 'tools not supported' } } }) }, async llm => {
    const { service, calls } = await rig(t, llm);
    const out = await service.ask(ask);
    assert.equal(out.kind, 'expenses');
    assert.equal(calls.classify, 1);
    assert.equal(service.status().questions, 1);
  });
});

test('falha de rede/5xx não cai no plano único: erro do provedor e cota mantida', async t => {
  instantBackoff(t);
  await withLlm({ respond: () => ({ status: 500, body: {} }) }, async llm => {
    const { service, calls } = await rig(t, llm);
    await assert.rejects(service.ask(ask), /provider_failed/);
    assert.equal(calls.classify, 0);
    assert.equal(service.status().questions, 1);
  });
});

test('rodada 1 consome tokens e a rodada 2 falha: contadores mensais incluem a rodada 1 e a pergunta conta 1×', async t => {
  instantBackoff(t);
  const respostas = [usa(['t1', 'agregar', { from: '2026-01-01', to: '2026-11-09', text: 'ifood', groupBy: 'category' }]), { status: 500, body: {} }];
  await withLlm({ respond: () => respostas.shift() ?? { status: 500, body: {} } }, async llm => {
    const { service } = await rig(t, llm);
    await assert.rejects(service.ask(ask), /provider_failed/);
    assert.equal(service.status().questions, 1);
    assert.equal(service.status().tokensIn, 100);
    assert.equal(service.status().tokensOut, 20);
  });
});

const CONTAS = [{ id: 'a1', name: 'Conta B' }, { id: 'a2', name: 'Itaú' }];
const soCatalogo = texto => [usa(['t1', 'listar_contas', {}]), reply(texto)];

test('pergunta respondida só com catálogo: contagem de listar_contas vale como fato e nenhum bloco é exibido', async t => {
  const respostas = soCatalogo('Você tem 2 contas abertas.');
  await withLlm({ respond: () => respostas.shift() }, async llm => {
    const out = await (await rig(t, llm, { accounts: () => CONTAS })).service.ask({ ...ask, question: 'Quantas contas abertas tenho?' });
    assert.equal(out.narrative, 'Você tem 2 contas abertas.');
    assert.deepEqual(out.blocks, []);
  });
});

test('pergunta respondida só com catálogo: número inventado continua descartado', async t => {
  const respostas = soCatalogo('Você tem 3 contas abertas.');
  await withLlm({ respond: () => respostas.shift() }, async llm => {
    const out = await (await rig(t, llm, { accounts: () => CONTAS })).service.ask({ ...ask, question: 'Quantas contas abertas tenho?' });
    assert.equal(out.narrative, undefined);
    assert.deepEqual(out.blocks, []);
  });
});

test('ferramenta nova do catálogo: holerite vira bloco genérico e o texto conferido usa os mesmos valores', async t => {
  const { fakeSources } = require('./_mcp-fixture.js');
  const sources = fakeSources();
  const respostas = [usa(['t1', 'holerite', {}]), reply('Seu último líquido foi R$ 7.704,77.')];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const { service } = await rig(t, llm, { holerite: sources.holerite });
    const out = await service.ask({ ...ask, question: 'Qual foi o meu último holerite?' });
    assert.equal(out.mode, 'tools');
    assert.equal(out.narrative, 'Seu último líquido foi R$ 7.704,77.');
    assert.equal(out.blocks.length, 1);
    assert.equal(out.blocks[0].kind, 'generic');
    assert.equal(out.blocks[0].tool, 'holerite');
    assert.equal(out.blocks[0].linhas[1].valores[0].amount, 770477);
    assert.match(JSON.stringify(sent[1].messages), /R\$ 7\.704,77/);
    assert.deepEqual(out.toolTrace.map(x => [x.name, x.ok]), [['holerite', true]]);
  });
});

test('ferramenta nova do catálogo: texto com número que o bloco não devolveu é descartado', async t => {
  const { fakeSources } = require('./_mcp-fixture.js');
  const sources = fakeSources();
  const respostas = [usa(['t1', 'holerite', {}]), reply('Seu último líquido foi R$ 9.999,99.')];
  await withLlm({ respond: () => respostas.shift() }, async llm => {
    const { service } = await rig(t, llm, { holerite: sources.holerite });
    const out = await service.ask({ ...ask, question: 'Qual foi o meu último holerite?' });
    assert.equal(out.narrative, undefined);
    assert.equal(out.blocks[0].kind, 'generic');
  });
});
