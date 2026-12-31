'use strict';
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../web/import-rules-model.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

function proposal(overrides = {}) {
  return {
    id: 'pre-uber', kind: 'pre', confidence: 'high', status: 'new',
    metrics: { occurrences: 4, positiveCount: 4, contradictoryCount: 0, onBudgetMatches: 5, offBudgetExposure: 0 },
    conflicts: [],
    detail: {
      rule: {
        stage: 'pre', conditionsOp: 'and',
        conditions: [
          { field: 'account', op: 'onBudget', value: true },
          { field: 'notes', op: 'contains', value: 'DL*UBER' },
        ],
        actions: [{ field: 'payee', op: 'set', value: 'p-uber' }],
      },
      evidence: { positive: [], contradictory: [] },
    },
    presentation: {
      conditions: [
        { field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        { field: 'notes', op: 'contains', label: 'DL*UBER' },
      ],
      actions: [{ field: 'payee', op: 'set', valueId: 'p-uber', label: 'Uber' }],
      facets: { accounts: ['Cartão'], categories: [], payees: ['Uber'] },
    },
    ...overrides,
  };
}

/** @param {any} drift */
function driftProposal(drift) {
  return proposal({
    id: 'drift-1', kind: drift.managedKind, origin: 'drift', status: 'conflict',
    presentation: { conditions: [], actions: [], facets: { accounts: [], categories: [], payees: [] }, drift },
  });
}

const BEFORE_PRE = {
  conditions: [
    { field: 'account', op: 'onBudget', label: 'No orçamento' },
    { field: 'imported_payee', op: 'contains' },
    { field: 'payee', op: 'oneOf', labels: ['Favorecido indisponível', 'Antigo'] },
  ],
  actions: [{ field: 'payee', op: 'set', valueId: 'p-new', label: 'Mercado' }],
};

test('regra vigiada apagada diz qual era e o que fazer', () => {
  // Falha se o aviso voltar a ser só "não existe mais", sem a regra e sem a ação.
  const item = driftProposal({ managedKind: 'pre', structuralState: 'missing', before: BEFORE_PRE, current: null });
  assert.equal(model.describeRule(item), 'Regra de favorecido apagada no Actual.');
  assert.deepEqual(model.detailLines(item), [
    { label: 'Era', text: 'Quando favorecido importado tiver um texto do banco e favorecido for um de “Favorecido indisponível”, “Antigo” e a conta estiver no orçamento, definir favorecido como “Mercado”.' },
    { label: 'O que fazer', text: 'se foi você que apagou, dispense este aviso. Se não, recrie a regra no Actual.' },
  ]);
  assert.doesNotMatch(model.detailLines(item).map(line => line.text).join(' '), /undefined|null/);
});

test('regra vigiada sem formato guardado declara isso, e a editada mostra a versão atual', () => {
  const unknown = model.detailLines(driftProposal({ managedKind: 'regular', structuralState: 'missing', before: null, current: null }));
  assert.equal(unknown[0].label, 'Era');
  assert.match(unknown[0].text, /não ficou guardado/);
  const edited = driftProposal({
    managedKind: 'regular', structuralState: 'valid', before: null,
    current: {
      conditions: [{ field: 'account', op: 'onBudget', label: 'No orçamento' }, { field: 'category', op: 'is', label: 'Sem categoria' }, { field: 'payee', op: 'is', label: 'Mercado' }],
      actions: [{ field: 'category', op: 'set', label: 'Alimentação' }],
    },
  });
  assert.equal(model.describeRule(edited), 'Regra de categoria editada no Actual.');
  const lines = model.detailLines(edited);
  assert.deepEqual(lines.map(line => line.label), ['Era', 'Agora', 'O que fazer']);
  assert.match(lines[1].text, /favorecido for “Mercado”.*definir categoria como “Alimentação”/);
  assert.equal(lines[2].text, 'se a edição foi sua, dispense este aviso.');
  assert.match(model.describeRule(driftProposal({ managedKind: 'pre', structuralState: 'invalid', before: null, current: null })),
    /formato que a Automação não acompanha/);
  assert.deepEqual(model.detailLines(proposal()), [], 'proposta comum não tem aviso de regra vigiada');
});

test('describeRule traduz PRE sem esconder condições e ação', () => {
  const text = model.describeRule(proposal());
  assert.match(text, /conta estiver no orçamento/);
  assert.match(text, /Quando notes contiver “DL\*UBER”/);
  assert.match(text, /definir favorecido como “Uber”/);
});
test('describeRule traduz REGULAR com categoria vazia e favorecido', () => {
  const text = model.describeRule(proposal({
    kind: 'regular', id: 'regular-ifood',
    detail: { rule: {
      stage: null, conditionsOp: 'and',
      conditions: [
        { field: 'account', op: 'onBudget', value: true },
        { field: 'category', op: 'is', value: null },
        { field: 'payee', op: 'is', value: 'p1' },
      ],
      actions: [{ field: 'category', op: 'set', value: 'c-food' }],
    } }, presentation: {
      conditions: [
        { field: 'account', op: 'onBudget', label: 'ON BUDGET' },
        { field: 'category', op: 'is', label: 'Sem categoria' },
        { field: 'payee', op: 'is', valueId: 'p1', label: 'iFood' },
      ],
      actions: [{ field: 'category', op: 'set', valueId: 'c-food', label: 'Restaurantes' }],
      facets: { accounts: ['Conta B', 'Itaú'], categories: ['Restaurantes'], payees: ['iFood'] },
    },
  }));
  assert.match(text, /categoria estiver vazia/);
  assert.match(text, /favorecido for “iFood”/);
  assert.match(text, /definir categoria como “Restaurantes”/);
});

test('filterProposals combina tipo, confiança e texto sem incluir baixa por padrão', () => {
  const fixtures = [
    proposal(),
    proposal({ id: 'regular-ifood', kind: 'regular', confidence: 'high', searchText: 'iFood Restaurantes' }),
    proposal({ id: 'regular-low', kind: 'regular', confidence: 'low', searchText: 'iFood Analytics' }),
  ];
  const result = model.filterProposals(fixtures, { kind: 'regular', confidence: 'high', query: 'ifood' });
  assert.deepEqual(result.map(item => item.id), ['regular-ifood']);
  assert.deepEqual(model.filterProposals(fixtures, {}).map(item => item.id), ['pre-uber', 'regular-ifood']);
  assert.deepEqual(model.filterProposals(fixtures, { confidence: 'analytics' }).map(item => item.id), ['regular-low']);
});

test('facets e filtros explícitos usam conta, categoria e favorecido materializados', () => {
  const fixtures = [
    proposal({
      id: 'regular-ifood', kind: 'regular', confidence: 'medium',
      detail: { rule: {
        conditions: [{ field: 'payee', op: 'is', value: 'p1' }],
        actions: [{ field: 'category', op: 'set', value: 'c-food' }],
      }, evidence: { positive: [{ account_name: 'Conta amostrada', payee: 'Nome amostrado' }], contradictory: [] } },
      presentation: {
        conditions: [{ field: 'payee', op: 'is', valueId: 'p1', label: 'iFood' }],
        actions: [{ field: 'category', op: 'set', valueId: 'c-food', label: 'Restaurantes' }],
        facets: { accounts: ['Conta B'], categories: ['Restaurantes'], payees: ['iFood'] },
      },
    }),
    proposal({
      id: 'regular-market', kind: 'regular', confidence: 'high',
      detail: { rule: {
        conditions: [{ field: 'payee', op: 'is', value: 'p-market' }],
        actions: [{ field: 'category', op: 'set', value: 'c-market' }],
      }, evidence: { positive: [{ account_name: 'Outra amostra', payee: 'Outro nome' }], contradictory: [] } },
      presentation: {
        conditions: [{ field: 'payee', op: 'is', valueId: 'p-market', label: 'Mercado' }],
        actions: [{ field: 'category', op: 'set', valueId: 'c-market', label: 'Supermercado' }],
        facets: { accounts: ['Itaú'], categories: ['Supermercado'], payees: ['Mercado'] },
      },
    }),
  ];
  assert.deepEqual(model.collectFacets(fixtures), {
    accounts: ['Conta B', 'Itaú'], categories: ['Restaurantes', 'Supermercado'], payees: ['iFood', 'Mercado'],
  });
  assert.deepEqual(model.filterProposals(fixtures, {
    confidence: 'medium', account: 'Conta B', category: 'Restaurantes', payee: 'iFood', includeLow: true,
  }).map(item => item.id), ['regular-ifood']);
});

test('descrição e facets nunca inferem rótulos da regra operacional ou evidência', () => {
  const item = proposal({
    detail: { rule: {
      conditions: [{ field: 'payee', op: 'is', value: 'payee-uuid-123' }],
      actions: [{ field: 'category', op: 'set', value: 'category-uuid-456' }],
    }, evidence: { positive: [{ account_name: 'Amostra parcial', payee: 'Nome conflitante' }], contradictory: [] } },
    presentation: {
      conditions: [{ field: 'payee', op: 'is', valueId: 'payee-uuid-123', label: 'iFood' }],
      actions: [{ field: 'category', op: 'set', valueId: 'category-uuid-456', label: 'Restaurantes' }],
      facets: { accounts: ['Conta B', 'Itaú'], categories: ['Restaurantes'], payees: ['iFood'] },
    },
  });
  const description = model.describeRule(item);
  assert.match(description, /iFood/);
  assert.match(description, /Restaurantes/);
  assert.doesNotMatch(description, /uuid|Nome conflitante/);
  assert.deepEqual(model.collectFacets([item]), {
    accounts: ['Conta B', 'Itaú'], categories: ['Restaurantes'], payees: ['iFood'],
  });
});

test('selectionSummary conta e descreve a seleção por tipo de regra', () => {
  const selected = [proposal(), proposal({ id: 'regular-ifood', kind: 'regular' })];
  assert.deepEqual(model.selectionSummary(selected), {
    total: 2, pre: 1, regular: 1, payee: 0, text: '1 regra de categoria e 1 regra de favorecido',
  });
  assert.equal(model.selectionSummary([proposal(), proposal({ id: 'pre-2' })]).text, '2 regras de favorecido');
  assert.equal(model.selectionSummary([proposal({ id: 'payee-1', kind: 'payee' })]).text, '1 favorecido vazio');
});

test('cartão de favorecido vazio explica nome, destino, impacto e escopo', () => {
  const suggestion = {
    id: 'payee-1', kind: 'payee', origin: 'payee', status: 'new', confidence: 'low',
    presentation: {
      conditions: [
        { field: 'account', op: 'onBudget', label: 'No orçamento' },
        { field: 'payee', op: 'is', value: null, label: 'Sem favorecido' },
        { field: 'notes', op: 'is', label: 'nota-a' },
      ],
      actions: [{ field: 'payee', op: 'set', label: 'Nota A' }],
      facets: { accounts: ['Conta'], categories: ['Mercado'], payees: ['Nota A'] },
      suggestion: { payeeName: 'Nota A', existing: false, count: 5, targetPayeeId: null, description: 'NOTA-A' },
    },
  };
  assert.match(model.describeRule(suggestion), /não houver favorecido/);
  assert.deepEqual(model.detailLines(suggestion).map(line => line.label), ['Nome proposto', 'Descrição do banco', 'Destino', 'Impacto', 'Escopo']);
  assert.match(model.detailLines(suggestion)[3].text, /5 lançamentos/);
  assert.equal(model.kindLabel('payee'), 'Favorecido vazio');
});

test('proposalBreakdown lê os estados reais do status, sem prometer cobertura', () => {
  const breakdown = model.proposalBreakdown({
    proposalCounts: { applied: 7, obsolete: 3, rejected: 2, conflict: 1 },
    proposalCountsByConfidence: { new: { high: 2, medium: 1, low: 4 } },
  });
  assert.deepEqual(breakdown, {
    applied: 7, obsolete: 3, rejected: 2, conflict: 1,
    newHigh: 2, newMedium: 1, newLow: 4, total: 20,
  });
});

test('applicationChanges também relata favorecidos criados e transações preenchidas', () => {
  assert.equal(model.applicationChanges({ ruleCounts: { pre: 1, payeesCreated: 1, transactionsFilled: 6 } }),
    '1 regra de favorecido criada · 1 favorecido criado · 6 lançamentos preenchidos');
});

test('conflictText descreve o conflito sem ID e nomeia o agendamento resolvido', () => {
  assert.equal(model.conflictText({ code: 'overlap', entityId: 'rule-7' }), 'outra regra do Actual age sobre as mesmas transações');
  assert.equal(model.conflictText({ code: 'schedule', entityId: 's-1' }, { 's-1': 'Aluguel' }),
    'um agendamento deste favorecido usa outra categoria (“Aluguel”)');
  assert.equal(model.conflictText({ code: 'desconhecido' }), 'a regra conflita com o orçamento');
});

test('applicationChanges descreve o que a aplicação criou, editou e apagou', () => {
  assert.equal(model.applicationChanges({ ruleCounts: { pre: 0, regular: 3 } }), '3 regras de categoria criadas');
  assert.equal(model.applicationChanges({ ruleCounts: { pre: 1, regular: 0, updated: 1, removed: 3 } }),
    '1 regra de favorecido criada · 1 regra editada · 3 regras apagadas');
  assert.equal(model.applicationChanges({ ruleCounts: { updated: 2, removed: 1 } }), '2 regras editadas · 1 regra apagada');
  assert.equal(model.applicationChanges({}), 'Nenhuma regra registrada.');
});

test('amostras explicam o destino diferente sem inferir categoria pelo valor', () => {
  const p = { kind: 'regular', presentation: { actions: [{ field: 'category', label: 'Restaurantes' }] } };
  assert.equal(model.evidenceExplanation(p, { category: 'Transporte', amount: -4500 }, 'contradictory'),
    'Categoria atual: “Transporte”. Difere do destino proposto: “Restaurantes”.');
  assert.equal(model.evidenceExplanation(p, { category: 'Restaurantes' }, 'positive'),
    'Categoria atual: “Restaurantes”. Coincide com o destino proposto: “Restaurantes”.');
  assert.equal(model.evidenceExplanation(p, { amount: -4500 }, 'contradictory'),
    'Categoria atual indisponível. Consulte a transação no Actual para conferir.');
  assert.match(model.evidenceExplanation({ kind: 'pre', presentation: { actions: [{ field: 'payee', label: 'Uber' }] } }, { payee: 'Táxi' }, 'contradictory'), /Favorecido atual: “Táxi”\. Difere.*“Uber”/);
});

test('bloqueio de agendamento informa categoria resolvida e orientação', () => {
  assert.equal(model.conflictText({ code: 'schedule', entityId: 's1', relatedEntityId: 'c1' }, { s1: 'Aluguel', c1: 'Moradia' }),
    'um agendamento deste favorecido usa outra categoria (“Aluguel”). Categoria do agendamento: “Moradia”. Revise esse agendamento no Actual antes de aprovar a proposta.');
});

test('juntar regras diz qual fica, quais saem e o que acontece no Actual', () => {
  // Falha se o cartão de consolidação não nomear as regras nem as alternativas que a regra única recebe.
  const rule = (label, alternatives) => ({
    conditions: [{ field: 'account', op: 'onBudget', label: 'No orçamento' },
      alternatives.length > 1 ? { field: 'notes', op: 'matches', labels: alternatives } : { field: 'notes', op: 'contains', label: alternatives[0] }],
    actions: [{ field: 'payee', op: 'set', label }],
  });
  const item = proposal({
    kind: 'pre', origin: 'consolidation', status: 'new',
    presentation: { conditions: [], actions: [], facets: { accounts: [], categories: [], payees: [] }, consolidation: {
      before: rule('Mercado', ['mercado bom']), after: rule('Mercado', ['mercado bom', 'mercadobom']),
      removed: [{ ...rule('Mercado', ['mercadobom']), reason: 'merged' }, { ...rule('Mercado', ['Mercado Bom']), reason: 'covered' }],
    } },
  });
  assert.equal(model.describeRule(item), 'Uma regra só para “Mercado”.');
  const lines = model.detailLines(item);
  assert.deepEqual(lines.map(line => line.label), ['Fica', 'Sai', 'Sai', 'Ao aplicar']);
  assert.match(lines[0].text, /notes contiver “mercado bom” ou “mercadobom”/);
  assert.match(lines[2].text, /A que fica já faz isso\.$/);
  assert.match(lines[3].text, /recebe as alternativas das outras.*Dá para reverter no Histórico\./);
  assert.equal(model.isRuleMaintenance(item), true);
});

test('proposta que entra numa regra existente mostra a regra antes e depois', () => {
  const item = proposal({ presentation: { ...proposal().presentation, extends: {
    before: { conditions: [{ field: 'imported_payee', op: 'is', label: 'LOJA A' }], actions: [{ field: 'payee', op: 'set', label: 'Loja' }] },
    after: { conditions: [{ field: 'imported_payee', op: 'oneOf', labels: ['LOJA A', 'LOJA B'] }], actions: [{ field: 'payee', op: 'set', label: 'Loja' }] },
  } } });
  assert.deepEqual(model.detailLines(item).map(line => line.label), ['Entra na regra', 'Que fica']);
  assert.match(model.detailLines(item)[1].text, /for um de “LOJA A”, “LOJA B”/);
  assert.equal(model.isRuleMaintenance(item), false, 'proposta comum mantém as métricas de evidência');
});

test('formatStatus resume a última análise sem expor erro cru', () => {
  const summary = model.formatStatus({
    lastSuccessfulRun: {
      status: 'completed', startedAt: '2026-08-21T12:00:00.000Z', completedAt: '2026-08-21T12:00:02.400Z',
      snapshotHash: 'abcdef0123456789', transactionCount: 321,
    },
    job: { status: 'failed', error: { message: 'Falha operacional.' } },
    proposalCounts: { new: 3, conflict: 1 },
  });
  assert.equal(summary.transactions, 321);
  assert.equal(summary.duration, '2,4 s');
  assert.equal('snapshot' in summary, false, 'hash do snapshot não é informação para o usuário');
  assert.equal(summary.jobLabel, 'Falha operacional.');
});

test('queueBreakdown separa propostas revisáveis das mantidas em Analytics', () => {
  assert.deepEqual(model.queueBreakdown({
    proposalCounts: { new: 3 }, proposalCountsByConfidence: { new: { high: 1, medium: 1, low: 1 } },
  }, 0), {
    newCount: 3, reviewCount: 2, analyticsCount: 1,
  });
  assert.deepEqual(model.queueBreakdown({ proposalCounts: { new: 3 } }, 0), {
    newCount: 3, reviewCount: 0, analyticsCount: 3,
  });
  assert.deepEqual(model.queueBreakdown({ proposalCounts: { new: 3 } }, 2), {
    newCount: 3, reviewCount: 2, analyticsCount: 1,
  });
  assert.deepEqual(model.queueBreakdown({ proposalCounts: { new: 1 } }, 8), {
    newCount: 1, reviewCount: 1, analyticsCount: 0,
  });
});

test('aiPositivesNote conta as positivas da IA só quando há alguma', () => {
  // Fails if the card hides AI votes or prints "0 da IA" on every proposal.
  assert.equal(model.aiPositivesNote({ positiveCount: 7, aiPositiveCount: 5 }), '5 da IA');
  assert.equal(model.aiPositivesNote({ positiveCount: 7 }), '');
  assert.equal(model.aiPositivesNote({ aiPositiveCount: 0 }), '');
  assert.equal(model.aiPositivesNote(undefined), '');
});

test('activeFilterCount conta só os filtros do painel fora do repouso — a busca não entra', () => {
  assert.equal(model.activeFilterCount({ kind: 'all', confidence: 'all', account: 'all', category: 'all', payee: 'all' }), 0);
  assert.equal(model.activeFilterCount({ kind: 'pre', confidence: 'all', account: 'Conta B', category: 'all', payee: 'all' }), 2);
  assert.equal(model.activeFilterCount({ kind: 'regular', confidence: 'analytics', account: 'A', category: 'B', payee: 'C', query: 'x' }), 5);
  assert.equal(model.activeFilterCount({}), 0);
});

test('cardArtifactLine: achado de cartão vira dia · valor — nome (descrição); os outros tipos, null', () => {
  const copia = { type: 'payment-copy', label: 'cópia do pagamento da fatura', localDate: 20260820,
    localAmount: 8000, description: 'Pagamento recebido' };
  assert.equal(model.cardArtifactLine(copia),
    '20/08 · R$\u00a080,00 — cópia do pagamento da fatura (“Pagamento recebido”)');
  assert.equal(model.cardArtifactLine({ ...copia, description: null, localAmount: -8000 }),
    '20/08 · −R$\u00a080,00 — cópia do pagamento da fatura');
  assert.equal(model.cardArtifactLine({ type: 'misdated-import', localDate: '20260825' }), null);
});

test('cardArtifactNotes: manda apagar e, só onde ainda reimporta, desligar antes', () => {
  assert.deepEqual(model.cardArtifactNotes([{ type: 'misdated-import' }]), []);
  const achado = (accountName, reimportDeleted) => ({ label: 'cópia do pagamento da fatura', accountName, reimportDeleted });
  assert.deepEqual(model.cardArtifactNotes([achado('Cartão A', false)]), ['Apague no Actual as linhas de fatura listadas.']);
  assert.deepEqual(model.cardArtifactNotes([achado('Cartão A', true), achado('Cartão A', true), achado('Cartão B', false)]), [
    'Apague no Actual as linhas de fatura listadas.',
    'Antes, desligue a reimportação de transações apagadas em: Cartão A — senão a próxima sincronização recria as linhas.',
  ]);
});
