'use strict';
// Regressões da revisão do catálogo único: moeda nativa (USD) nos blocos e fatos, todos os
// campos monetários do IRPF e Insights sem configuração/indisponível longe do zero observado.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { blocoGenerico, fatosReais } = require('../daemon/pergunte-blocos.js');
const { checkedNarrative } = require('../daemon/pergunte-facts.js');
const { createToolbox } = require('../daemon/pergunte-tools.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const model = require('../web/pergunte-model.js');
const { fakeSources, CONTAS_DIVIDAS } = require('./_mcp-fixture.js');

const PTAX = { value: 5, refDate: '2026-06-11' };
const CATALOGO = [{ id: 'a1', name: 'Banco Aurora' }, { id: 'a2', name: 'Conta Global (USD)' }];
const SALDOS = [
  { id: 'a1', balance: 100000, clearedBalance: 80000, unclearedBalance: 20000, lastTransactionDate: '2026-06-10', offBudget: false },
  { id: 'a2', balance: 12345, clearedBalance: 12000, unclearedBalance: 345, lastTransactionDate: '2026-06-09', offBudget: false },
];

function contasSources() {
  return { ...fakeSources(), accounts: () => CATALOGO, accountBalances: async () => SALDOS, ptax: async () => PTAX };
}

function box(sources) {
  return createToolbox({ catalogs: { categories: [], payees: [], accounts: CATALOGO },
    today: sources.today(), transactions: sources.transactions, recurring: sources.recurring, allowance: sources.allowance, sources });
}

test('bloco de indicadores mantém as 30 linhas mais recentes da janela padrão', async () => {
  const result = await runTool(fakeSources(), 'indicadores_financeiros', {});
  const block = blocoGenerico('indicadores_financeiros', result);
  assert.equal(result.rows.length, 12);
  assert.equal(block.truncado, 108);
  const expectedMonths = result.rows.flatMap(row => Array(9).fill(row.mes)).slice(-30);
  assert.deepEqual(block.linhas.map(row => row.label.split(' · ')[0]), expectedMonths);
});

/** Dívidas da tela Contas com um cartão em USD (saldo e limite na moeda nativa). */
function dividasUsd() {
  const data = structuredClone(CONTAS_DIVIDAS);
  data.accounts.onBudget.push({ id: 'cc2', name: 'Cartão Global (USD)', balance: -12345, isCreditCard: true,
    financialProfile: { kind: 'credit-card', currency: 'USD', sourceState: 'fresh', sourceUpdatedAt: '2026-06-12T08:00:00Z',
      creditCard: { totalLimit: 100000, availableLimit: 87655, usedLimit: 12345 }, overdraft: null },
    bills: { latest: null, openEstimate: null } });
  return data;
}

test('moeda nativa: dívida em USD fica em US$ no bloco, nos fatos e na conferência', async () => {
  const sources = { ...fakeSources(), debts: async () => dividasUsd() };
  const result = await runTool(sources, 'dividas', {});
  const row = result.rows.find(item => item.name === 'Cartão Global (USD)');
  assert.equal(row.balance, -123.45);
  assert.equal(row.limit.total, 1000);

  const block = blocoGenerico('dividas', result);
  const linha = block.linhas.find(item => item.label === 'Cartão Global (USD)');
  assert.deepEqual(linha.valores[0], { amount: -12345, currency: 'USD' });
  assert.deepEqual(linha.valores[1], { amount: 100000, currency: 'USD' });

  const facts = [fatosReais(result, 'dividas')];
  const fato = facts[0].rows.find(item => item.name === 'Cartão Global (USD)');
  assert.equal(fato.balance, '-US$ 123,45');
  assert.equal(fato.limit.total, 'US$ 1.000,00');
  assert.doesNotMatch(JSON.stringify(fato), /R\$/, 'linha em USD não pode ser rotulada em reais');
  assert.equal(checkedNarrative('O cartão deve US$ 123,45.', facts, 'Quanto devo?', { ignoreSign: true }), 'O cartão deve US$ 123,45.');
  assert.equal(checkedNarrative('O cartão deve R$ 123,45.', facts, 'Quanto devo?', { ignoreSign: true }), null,
    'o mesmo valor em R$ é recusado');
});

test('moeda nativa: listar_contas mantém saldo, compensado e total USD em dólar', async () => {
  const mcp = await runTool(contasSources(), 'listar_contas', {});
  assert.equal(mcp.rows.find(item => item.id === 'a2').balance, 123.45);
  assert.equal(mcp.rows.find(item => item.id === 'a2').clearedBalance, 120);
  assert.equal(mcp.usd.total, 123.45);
  const facts = [fatosReais(mcp, 'listar_contas')];
  const conta = facts[0].rows.find(item => item.id === 'a2');
  assert.equal(conta.balance, 'US$ 123,45');
  assert.equal(conta.clearedBalance, 'US$ 120,00');
  assert.equal(facts[0].usd.total, 'US$ 123,45');
  assert.equal(facts[0].usd.convertedBrl, 'R$ 617,25');
  assert.equal(facts[0].balanceTotalBrl, 'R$ 1.000,00');
  assert.equal(facts[0].total, 2, 'total de contas é contagem, não dinheiro');
  assert.equal(checkedNarrative('A conta tem US$ 123,45.', facts, 'Saldo da conta?'), 'A conta tem US$ 123,45.');
  assert.equal(checkedNarrative('A conta tem R$ 123,45.', facts, 'Saldo da conta?'), null);

  const pergunte = await box(contasSources()).handlers.listar_contas({});
  assert.deepEqual(Object.keys(pergunte).sort(), Object.keys(mcp).sort());
  assert.deepEqual(pergunte.rows.find(item => item.id === 'a2'), mcp.rows.find(item => item.id === 'a2'));
});

test('moeda nativa: o painel formata a célula USD com US$, nunca com R$', () => {
  const block = blocoGenerico('dividas', { rows: [{ name: 'Cartão Global (USD)', currency: 'USD', kind: 'cartao',
    balance: -123.45, limit: { total: 1000 }, installment: null }] });
  const html = model.answerHtml({ mode: 'tools', blocks: [block] });
  assert.match(html, /−US\$\u00a0123,45/);
  assert.match(html, /US\$\u00a01\.000,00/);
  assert.doesNotMatch(html, /R\$\u00a0123,45/);
});

test('IRPF: simulação e campos manuais formatados nos fatos e mostrados no bloco', async () => {
  const sources = fakeSources();
  sources.irpfManual = async () => ({ outrasRendas: 100000, irrfOutrasRendas: 10000, despesasMedicas: 20000, educacao: [30000], dependentes: 1 });
  const tools = box(sources);
  const facts = await tools.handlers.irpf({ ano: '2026', simularBruto: 10000 });

  const simulacao = facts.dados.simulacao;
  assert.equal(simulacao.liquidoEstimado, 'R$ 7.442,36');
  for (const [key, value] of Object.entries(simulacao)) {
    if (['mes'].includes(key)) continue;
    assert.match(value, /^R\$ /, `${key}: campo monetário da simulação precisa estar formatado`);
  }
  assert.deepEqual(facts.dados.camposManuais, { outrasRendas: 'R$ 1.000,00', irrfOutrasRendas: 'R$ 100,00',
    despesasMedicas: 'R$ 200,00', educacao: ['R$ 300,00'], dependentes: 1 });

  const [block] = tools.blocks([{ ok: true, name: 'irpf' }]);
  const linha = block.linhas.find(item => item.labelKey === 'liquidoEstimado');
  assert.deepEqual(linha.valores, [{ amount: 744236 }]);
  for (const key of ['bruto', 'inss', 'previdencia', 'baseIrrf', 'impostoTabela', 'redutor', 'irrf']) {
    assert.ok(block.linhas.some(item => item.labelKey === key), `${key}: simulação precisa aparecer no bloco`);
  }

  const allFacts = [facts.dados];
  assert.equal(checkedNarrative('O líquido estimado é R$ 7.442,36.', allFacts, 'E se eu ganhar R$ 10.000,00?'),
    'O líquido estimado é R$ 7.442,36.');
  assert.equal(checkedNarrative('O líquido estimado é R$ 9.442,36.', allFacts, 'E se eu ganhar R$ 10.000,00?'), null);
});

const INSIGHTS_VAZIO = {
  foraDaCurva: { unavailable: true },
  custoDoDinheiro: { unavailable: true },
  diasSemGasto: { asOf: '2026-06-12', configured: false, state: 'unconfigured', categoryIssues: [],
    last30: null, last90: null, longest: null, current: null, lastSpend: null },
  fimDeSemana: { asOf: '2026-06-12', configured: false, state: 'unconfigured', categoryIssues: [],
    average: null, completeCount: null, weekendsCount: null, truncated: null, weekends: null },
};

test('Insights: seção não configurada ou indisponível aparece como tal, nunca como zero', () => {
  const block = blocoGenerico('insights', INSIGHTS_VAZIO);
  const porChave = Object.fromEntries(block.linhas.filter(item => item.labelKey).map(item => [item.labelKey, item]));
  assert.deepEqual(porChave.foraDaCurva, { labelKey: 'foraDaCurva', detailKey: 'unavailable', valores: [] });
  assert.deepEqual(porChave.custoDoDinheiro, { labelKey: 'custoDoDinheiro', detailKey: 'unavailable', valores: [] });
  assert.deepEqual(porChave.fimDeSemana, { labelKey: 'fimDeSemana', detailKey: 'unconfigured', valores: [] });
  assert.deepEqual(porChave.diasSemGasto, { labelKey: 'diasSemGasto', detailKey: 'unconfigured', valores: [] });
  assert.doesNotMatch(JSON.stringify(block.linhas), /"amount":0\b/, 'indisponível não vira zero');
  assert.doesNotMatch(JSON.stringify(block.linhas), /0 fins de semana|0 de 0 dias/);

  const facts = fatosReais(INSIGHTS_VAZIO, 'insights');
  assert.equal(facts.fimDeSemana.completeCount, null);
  assert.equal(facts.diasSemGasto.last30, null);
  assert.equal(facts.fimDeSemana.state, 'unconfigured');
  assert.equal(fatosReais({ diasSemGasto: { current: 0 } }, 'insights').diasSemGasto.current, 0, 'dias sem gasto não são reais');

  const html = model.answerHtml({ mode: 'tools', blocks: [block] });
  assert.match(html, /Não configurado/);
  assert.match(html, /Indisponível/);
  assert.doesNotMatch(html, /0 fins de semana|0 de 0 dias/);
});

const PATRIMONIO = {
  month: '2026-06', netWorth: 153000, assets: 160000, liabilities: 7000,
  history: [{ month: '2026-05', value: 120000 }, { month: '2026-04', value: null }],
  changePreviousMonth: { month: '2026-05', value: 120000, change: 3000 },
  change12Months: { month: '2025-06', value: null, change: null },
};

test('patrimônio: histórico e variações viram dinheiro nos fatos e o bloco mostra mês e 12 meses', () => {
  const facts = fatosReais(PATRIMONIO, 'patrimonio');
  assert.equal(facts.netWorth, 'R$ 153.000,00');
  assert.equal(facts.history[0].value, 'R$ 120.000,00');
  assert.equal(facts.history[1].value, null, 'mês sem snapshot continua null, nunca R$ 0,00');
  assert.equal(facts.changePreviousMonth.value, 'R$ 120.000,00');
  assert.equal(facts.changePreviousMonth.change, 'R$ 3.000,00');
  assert.equal(facts.change12Months.value, null);
  assert.equal(facts.change12Months.change, null);

  assert.equal(checkedNarrative('O patrimônio aumentou R$ 3.000,00.', [facts], 'Como variou o patrimônio?'),
    'O patrimônio aumentou R$ 3.000,00.');
  assert.equal(checkedNarrative('O patrimônio aumentou R$ 3.100,00.', [facts], 'Como variou o patrimônio?'), null);

  const block = blocoGenerico('patrimonio', PATRIMONIO);
  const porChave = Object.fromEntries(block.linhas.filter(item => item.labelKey).map(item => [item.labelKey, item]));
  assert.deepEqual(porChave.variacaoMes.valores, [{ amount: 300000 }]);
  assert.deepEqual(porChave.variacao12Meses.valores, [{ amount: null }]);
});

/** `C.money` no schema de saída: número ou null, sem filhos. */
const ehDinheiro = spec => {
  const tipos = [].concat(spec?.type || []);
  return tipos.includes('number') && tipos.includes('null') && !spec.properties && !spec.items;
};

/** Confere, no resultado real de cada ferramenta, toda propriedade que o schema marca como dinheiro. */
function conferirDinheiro(tool, original, formatado, schema, path = '') {
  if (!schema || original === null || original === undefined || typeof original !== 'object') return;
  if (Array.isArray(original)) {
    original.forEach((item, index) => conferirDinheiro(tool, item, formatado?.[index], schema.items, `${path}[${index}]`));
    return;
  }
  for (const [name, spec] of Object.entries(schema.properties || {})) {
    if (!(name in original)) continue;
    const next = path ? `${path}.${name}` : name;
    if (ehDinheiro(spec)) {
      assert.ok(original[name] === null ? formatado[name] === null : typeof formatado[name] === 'string',
        `${tool}.${next}: chave monetária do schema ficou sem formatação`);
    } else {
      conferirDinheiro(tool, original[name], formatado?.[name], spec, next);
    }
  }
}

test('toda chave monetária de qualquer schema de saída é formatada nos fatos', async () => {
  const sources = fakeSources();
  const args = { listar_favorecidos: { busca: 'pa' }, holerite_detalhe: { mes: '2026-05' }, irpf: { ano: '2026' }, irpf_deducoes: { ano: '2026' },
    resumo_anual: { ano: '2026' },
    auditoria_fechamento: { mes: '2026-05', incluirAlteracoes: true },
    irpf_simular: { ano: '2026', scenarios: [{ id: 'a', label: 'Atual', filingMethod: 'compare' }] },
    lancamento_origem: { id: 't1' }, automacao_trace: { transactionId: 't1' },
    automacao_metricas: { de: '2026-06-01', ate: '2026-06-30' },
    automacao_ia: { de: '2026-06-01', ate: '2026-06-30' },
    automacao_simular: { de: '2026-06-01', ate: '2026-06-30', inputMode: 'current_state',
      candidate: { operation: 'add', definition: { conditionsOp: 'and',
        conditions: [{ field: 'notes', op: 'contains', value: 'nota' }],
        actions: [{ field: 'category', op: 'set', value: 'c1' }] } } },
    conciliacao_remuneracao: { from: '2026-01', to: '2026-06' } };
  for (const tool of TOOLS) {
    const result = await runTool(sources, tool.name, args[tool.name] || {});
    conferirDinheiro(tool.name, result, fatosReais(result, tool.name), tool.outputSchema);
  }
});

const REGRA_COBERTURA = id => ({ id, stage: null, conditionsOp: 'and',
  conditions: [{ field: 'imported_payee', op: 'contains', value: 'padaria' }],
  actions: [{ field: 'category', op: 'set', value: 'c2' }] });
const TRANSACOES_COBERTURA = [
  { id: 't1', date: '2026-06-10', amount: -150000, notes: 'compra', payeeName: 'Padaria',
    payeeId: 'p1', importedDescription: 'DL*PADARIA 123', accountId: 'a1', accountName: 'Banco Aurora',
    categoryId: null, categoryName: null, currency: 'BRL', offBudget: 0, transferId: null, cleared: 0 },
  { id: 't2', date: '2026-06-11', amount: -2500, notes: 'cafe', payeeName: 'Padaria',
    payeeId: 'p1', importedDescription: 'DL*PADARIA 123', accountId: 'a1', accountName: 'Banco Aurora',
    categoryId: null, categoryName: null, currency: 'BRL', offBudget: 0, transferId: null, cleared: 0 },
  { id: 't3', date: '2026-06-12', amount: -9900, notes: 'mercado', payeeName: 'Mercado Central',
    payeeId: 'p2', importedDescription: 'MERCADO CENTRAL', accountId: 'a1', accountName: 'Banco Aurora',
    categoryId: null, categoryName: null, currency: 'BRL', offBudget: 0, transferId: null, cleared: 0 },
];

function fontesCobertura({ regras, transacoes }) {
  const base = fakeSources();
  return { ...base, rules: async () => structuredClone(regras),
    transactions: async month => (month === '2026-06' ? structuredClone(transacoes) : []) };
}

const simularCobertura = (sources, candidate) => runTool(sources, 'automacao_simular',
  { de: '2026-06-01', ate: '2026-06-30', inputMode: 'current_state', sampleLimit: 1, candidate });

test('automacao_simular: taxas de cobertura viram percentual nos fatos e seguem decimais no MCP', async () => {
  const unsupported = { ...REGRA_COBERTURA('unsupported'),
    actions: [{ field: 'cleared', op: 'set', value: true }] };
  const multiple = { ...REGRA_COBERTURA('multiple'),
    actions: [{ field: 'cleared', op: 'set', value: true }, { op: 'append-notes', value: 'x' }] };
  const regras = [...Array.from({ length: 8 }, (_, i) => REGRA_COBERTURA(`r${i}`)), unsupported, multiple];
  const out = await simularCobertura(fontesCobertura({ regras, transacoes: TRANSACOES_COBERTURA }),
    { operation: 'disable', ruleId: 'multiple' });
  assert.equal(out.meta.coverage.rules.baseline.supportedRate, 0.8);
  assert.equal(out.meta.coverage.rules.candidate.supportedRate, 8 / 9);
  assert.equal(out.meta.coverage.transactions.completeRate, 1 / 3);
  const facts = fatosReais(out, 'automacao_simular');
  assert.equal(facts.meta.coverage.rules.baseline.supportedRate, '80%');
  assert.equal(facts.meta.coverage.rules.candidate.supportedRate, '88,9%');
  assert.equal(facts.meta.coverage.rules.baseline.nonSchedule.supportedRate, '80%');
  assert.equal(facts.meta.coverage.rules.candidate.nonSchedule.supportedRate, '88,9%');
  assert.equal(facts.meta.coverage.transactions.completeRate, '33,3%');
});

test('automacao_simular: cobertura preserva zero e null nos fatos e no MCP', async () => {
  const unsupported = { ...REGRA_COBERTURA('unsupported'),
    actions: [{ field: 'cleared', op: 'set', value: true }] };
  const umLancamento = [TRANSACOES_COBERTURA[0]];
  const zeroBaseline = await simularCobertura(
    fontesCobertura({ regras: [unsupported], transacoes: umLancamento }),
    { operation: 'add', definition: { conditionsOp: 'and',
      conditions: [{ field: 'notes', op: 'contains', value: 'x' }],
      actions: [{ field: 'category', op: 'set', value: 'c2' }] } });
  assert.equal(zeroBaseline.meta.coverage.rules.baseline.supportedRate, 0);
  assert.equal(zeroBaseline.meta.coverage.transactions.completeRate, 0);
  const fatosZero = fatosReais(zeroBaseline, 'automacao_simular');
  assert.equal(fatosZero.meta.coverage.rules.baseline.supportedRate, '0%');
  assert.equal(fatosZero.meta.coverage.rules.candidate.supportedRate, '50%');
  assert.equal(fatosZero.meta.coverage.transactions.completeRate, '0%');

  const zeroCandidata = await simularCobertura(
    fontesCobertura({ regras: [REGRA_COBERTURA('r1'), unsupported], transacoes: umLancamento }),
    { operation: 'disable', ruleId: 'r1' });
  assert.equal(zeroCandidata.meta.coverage.rules.candidate.supportedRate, 0);
  assert.equal(fatosReais(zeroCandidata, 'automacao_simular').meta.coverage.rules.candidate.supportedRate, '0%');

  const nulo = await simularCobertura(
    fontesCobertura({ regras: [REGRA_COBERTURA('r1')], transacoes: [] }),
    { operation: 'disable', ruleId: 'r1' });
  assert.equal(nulo.meta.coverage.rules.candidate.supportedRate, null);
  assert.equal(nulo.meta.coverage.transactions.completeRate, null);
  const fatosNulo = fatosReais(nulo, 'automacao_simular');
  assert.equal(fatosNulo.meta.coverage.rules.candidate.supportedRate, null);
  assert.equal(fatosNulo.meta.coverage.transactions.completeRate, null);
});

test('IRPF: dependentes da dedução é dinheiro, mas a contagem de dependentes não', () => {
  const facts = fatosReais({ ajusteAnual: { dependentes: 1, deducoes: { dependentes: 189.59, total: 189.59 } } }, 'irpf');
  assert.equal(facts.ajusteAnual.dependentes, 1);
  assert.equal(facts.ajusteAnual.deducoes.dependentes, 'R$ 189,59');
  assert.equal(facts.ajusteAnual.deducoes.total, 'R$ 189,59');
});

test('pendências: só conexão do Open Finance com problema não vira bloco vazio', async () => {
  const sources = { ...fakeSources(), uncategorized: async () => [], unlinkedTransfers: async () => false, unlinkedTransferList: async () => [],
    consents: async () => [
      { institutionName: 'Banco Coral', state: 'login-error', sourceUpdatedAt: '2026-06-10T08:00:00Z', expiresAt: null },
      { institutionName: 'Banco Duna', state: 'connected', sourceUpdatedAt: '2026-06-01T08:00:00Z', expiresAt: null },
    ] };
  const result = await runTool(sources, 'pendencias', {});
  assert.equal(result.semCategoria.rows.length, 0);
  assert.equal(result.transferenciasPendentes.rows.length, 0);
  const block = blocoGenerico('pendencias', result);
  assert.equal(block.linhas.length, 2);
  assert.deepEqual(block.linhas.map(item => item.label), ['Banco Coral', 'Banco Duna']);
  assert.match(block.linhas[0].detail, /login-error/);
  assert.match(block.linhas[1].detail, /sincronização atrasada/i);

  const html = model.answerHtml({ mode: 'tools', blocks: [block] });
  assert.match(html, /Banco Coral/);
  assert.match(html, /Banco Duna/);
  assert.doesNotMatch(html, /Nenhum dado/);
});

test('moeda do lançamento: conta em USD mantém US$ no bloco de origem e nos fatos da conferência', async () => {
  const sources = fakeSources();
  const raw = sources.rawTransaction;
  sources.rawTransaction = async id => (id === 't1' ? { ...(await raw(id)), accountName: 'Conta Global (USD)', amount: -12345 } : null);
  const mcp = await runTool(sources, 'lancamento_origem', { id: 't1' });
  assert.equal(mcp.banco.currency, 'USD');
  assert.equal(mcp.banco.valor, -123.45);

  const block = blocoGenerico('lancamento_origem', mcp);
  const banco = block.linhas.find(item => item.labelKey === 'banco');
  assert.deepEqual(banco.valores[0], { amount: -12345, currency: 'USD' });
  const html = model.answerHtml({ mode: 'tools', blocks: [block] });
  assert.match(html, /−US\$\u00a0123,45/);
  assert.doesNotMatch(html, /R\$\u00a0123,45/);

  const facts = await box(sources).handlers.lancamento_origem({ id: 't1' });
  assert.equal(facts.dados.banco.valor, '-US$ 123,45');
  assert.equal(checkedNarrative('O lançamento foi de US$ 123,45.', [facts], 'Qual a origem?', { ignoreSign: true }),
    'O lançamento foi de US$ 123,45.');
  assert.equal(checkedNarrative('O lançamento foi de R$ 123,45.', [facts], 'Qual a origem?', { ignoreSign: true }), null,
    'o mesmo valor em R$ é recusado');

  const brlBlock = blocoGenerico('lancamento_origem', { banco: { valor: -123.45, currency: 'BRL', conta: 'Banco Aurora' } });
  assert.deepEqual(brlBlock.linhas[0].valores[0], { amount: -12345 });
});

test('historico_saldo e fluxo_caixa_diario: paridade MCP × Pergunte e moeda de cada linha no bloco', async () => {
  const sources = { ...fakeSources(), accounts: () => CATALOGO,
    accountBalances: async () => [{ id: 'a1', balance: 100000, offBudget: false }, { id: 'a2', balance: 12345, offBudget: false }] };
  const mcp = await runTool(sources, 'historico_saldo', { data: '2026-06-10' });
  const facts = await box(sources).handlers.historico_saldo({ data: '2026-06-10' });
  // O MCP acrescenta `currency` no topo; o Pergunte entrega o mesmo resultado sem o campo do canal.
  assert.deepEqual(Object.keys(facts.dados).sort(), Object.keys(mcp).filter(key => key !== 'currency').sort());
  assert.deepEqual(facts.dados.rows.map(row => [row.account, row.currency]),
    mcp.rows.map(row => [row.account, row.currency]));

  const usd = mcp.rows.find(row => row.account === 'Conta Global (USD)');
  assert.equal(usd.saldo, 123.45);
  const block = blocoGenerico('historico_saldo', mcp);
  const linhaUsd = block.linhas.find(item => item.label.endsWith('Conta Global (USD)'));
  assert.deepEqual(linhaUsd.valores[2], { amount: 12345, currency: 'USD' });
  const html = model.answerHtml({ mode: 'tools', blocks: [block] });
  assert.match(html, /US\$\u00a0123,45/);
  const fatoUsd = facts.dados.rows.find(row => row.account === 'Conta Global (USD)');
  assert.equal(fatoUsd.saldo, 'US$ 123,45');
  assert.equal(fatoUsd.entradas, 'US$ 0,00');

  const fluxoMcp = await runTool(sources, 'fluxo_caixa_diario', { to: '2026-06-30' });
  const fluxoFacts = await box(sources).handlers.fluxo_caixa_diario({ to: '2026-06-30' });
  assert.deepEqual(Object.keys(fluxoFacts.dados).sort(), Object.keys(fluxoMcp).filter(key => key !== 'currency').sort());
  assert.equal(fluxoFacts.dados.saldoAoVivo, 'R$ 1.000,00');
  const fluxoBlock = blocoGenerico('fluxo_caixa_diario', fluxoMcp);
  assert.equal(fluxoBlock.linhas.length, fluxoMcp.rows.length);
  assert.deepEqual(fluxoBlock.linhas[0].valores, [
    { amount: Math.round(fluxoMcp.rows[0].entradas * 100) },
    { amount: Math.round(fluxoMcp.rows[0].saidas * 100) },
    { amount: Math.round(fluxoMcp.rows[0].saldo * 100) },
  ]);
  assert.doesNotMatch(JSON.stringify(fluxoFacts.dados), /US\$/);
});
