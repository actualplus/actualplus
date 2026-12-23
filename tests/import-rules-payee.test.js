'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ON_BUDGET, semanticHash, classifyConfidence } = require('../actual/import-rules/domain.js');
const { extractPayeeSignature, extractPayeeProposal, safePayeeName, payeeNameKey } = require('../actual/import-rules/payee-name.js');
const { detectPayeeCandidates, analyzePayeeGroups } = require('../actual/import-rules/detect-payee.js');
const { evaluatePayeeCandidates } = require('../actual/import-rules/evaluate-payee.js');
const { ruleMatchesRow } = require('../actual/import-rules/coverage.js');
const { buildPayeePresentation } = require('../actual/import-rules/presentation.js');

function row(id, overrides = {}) {
  return {
    id, date: 20240110, amount: -1200, account_id: 'a1', account_name: 'Conta',
    offbudget: 0, closed: 0, payee_id: null, payee_name: null,
    imported_payee: '', notes: '', category_id: 'c-food', category_name: 'Mercado',
    category_group: 'Saídas', is_income: 0, group_hidden: 0, category_hidden: 0,
    schedule_id: null, transferred_id: null, is_parent: 0, is_child: 0, eligible: true,
    ...overrides,
  };
}

function snapshot(transactions, payees = []) {
  return {
    readAt: '2026-11-04T12:00:00.000Z', transactions,
    payees: payees.map(payee => ({
      id: payee.id, name: payee.name, tombstone: Boolean(payee.tombstone),
      transfer_acct: payee.transfer_acct ?? null,
    })),
    categories: [], rules: [], schedules: [],
  };
}

test('propõe favorecido para uma compra única em conta configurada como cartão', () => {
  const transactions = [row('t1', { notes: 'LOJA MODELO', bank_description: 'LOJA MODELO' })];
  const history = { ...snapshot(transactions), creditCardIds: ['a1'] };
  const candidates = detectPayeeCandidates(history);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].signature, {
    field: 'notes', op: 'is', value: 'loja modelo', name: 'Loja Modelo',
  });
  const [proposal] = evaluatePayeeCandidates(candidates, history);
  assert.equal(proposal.status, 'new');
  assert.equal(proposal.confidence, 'low');
});

test('exige descrição bancária, saída e ID de cartão para propor um favorecido único', () => {
  for (const { overrides, creditCardIds } of [
    { overrides: { bank_description: null, notes: 'presente para a tia' }, creditCardIds: ['a1'] },
    { overrides: { account_name: 'Cartão de crédito' }, creditCardIds: ['outro-id'] },
    { overrides: { amount: 1200 }, creditCardIds: ['a1'] },
    { overrides: { amount: 0 }, creditCardIds: ['a1'] },
    { overrides: {}, creditCardIds: undefined },
  ]) {
    const transaction = row('t1', { bank_description: 'LOJA MODELO', ...overrides });
    assert.deepEqual(detectPayeeCandidates({ ...snapshot([transaction]), creditCardIds }), [], JSON.stringify(overrides));
  }
});

test('agrupa o mesmo lojista sob dois intermediários em uma regra contains', () => {
  const transactions = ['IFD*LOJA EXEMPLO', 'MP*LOJA EXEMPLO'].map((bank_description, index) =>
    row(`t${index}`, { bank_description }));
  const history = snapshot(transactions);
  const candidates = detectPayeeCandidates(history);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].predicateRef.extractor, 'merchantToken');
  assert.deepEqual(candidates[0].signature, {
    field: 'notes', op: 'contains', value: 'loja exemplo', name: 'Loja Exemplo',
  });
  const [proposal] = evaluatePayeeCandidates(candidates, history);
  assert.equal(proposal.metrics.occurrences, 2);
  assert.deepEqual(proposal.evidence.map(item => item.transactionId), ['t0', 't1']);
});

test('descarta descrições isoladas de operações, parcelas, datas ou códigos', () => {
  for (const bank_description of [
    'Compra no débito', 'Compra no crédito', 'Pagamento efetuado', 'Pagamento recebido',
    'Anuidade cartão', 'Seguro cartão', 'Recarga de celular', 'Saque 24 horas', 'Débito automático',
    'LOJA MODELO 01/03', 'Multa por atraso', 'Encargos de atraso',
    'Mensalidade do cartão', 'Avaliação emergencial de crédito', 'Crédito rotativo',
    'LOJA MODELO PARC 1', 'PARCELA 2', 'PARC 01 03', 'LOJA MODELO PARC. 1/3',
    'LOJA MODELO 1 de 3', 'LOJA MODELO 48213377', 'LOJA MODELO 123',
    'PIX*LOJA MODELO',
  ]) {
    const history = { ...snapshot([row('t1', { bank_description })]), creditCardIds: ['a1'] };
    assert.deepEqual(detectPayeeCandidates(history), [], bank_description);
  }
});

test('mantém proposta para descrições com parcela quando há ocorrências concordantes', () => {
  const bank_description = 'LOJA MODELO 01/03';
  const transactions = ['t1', 't2'].map(id => row(id, { bank_description }));
  assert.equal(detectPayeeCandidates(snapshot(transactions)).length, 1);
});

test('extrai nome legível de nota e não copia documento nem ruído genérico', () => {
  // Falha se CPF/CNPJ, sequência longa ou texto de operação bancária virar nome.
  assert.equal(extractPayeeSignature(row('t1', { imported_payee: '123.456.789-01' })), null);
  assert.equal(extractPayeeSignature(row('t2', { imported_payee: '12.345.678/0001-90' })), null);
  assert.equal(extractPayeeSignature(row('t3', { notes: 'PIX JOAO SILVA' })), null);
  assert.equal(extractPayeeSignature(row('t4', { notes: 'REMUNERACAO APLICACAO' })), null);
  assert.equal(extractPayeeSignature(row('t5', { notes: '' })), null);
  assert.equal(extractPayeeSignature(row('t6', { notes: 'PAGAMENTO 123.456.789-01 *MERCADO' })), null);
  assert.equal(extractPayeeSignature(row('t8', { notes: 'UBER * PENDING' })), null);
  assert.equal(extractPayeeSignature(row('t9', { notes: 'PAGAMENTO DE BOLETO' })), null);

  const withDocument = extractPayeeSignature(row('t7', { notes: 'LOJA MODELO 12.345.678/0001-90' }));
  assert.equal(withDocument.name, 'Loja Modelo');
  assert.ok(!/\d/.test(withDocument.name));
  assert.ok(safePayeeName(withDocument.name));
});

test('extrai favorecido de imported_payee com prefixo de adquirente', () => {
  // Falha se o nome proposto manter o prefixo "DL*" ou o texto bruto do banco.
  const signature = extractPayeeSignature(row('t1', { imported_payee: 'DL*PADARIA CENTRAL' }));
  assert.equal(signature.field, 'imported_payee');
  assert.equal(signature.op, 'is');
  assert.equal(signature.value, 'dl*padaria central');
  assert.equal(signature.name, 'Padaria Central');
  assert.equal(signature.extractor, 'exact');

  const mixed = [row('m1', { imported_payee: 'LOJA X' }), row('m2', { imported_payee: 'loja x' })];
  assert.equal(detectPayeeCandidates(snapshot(mixed)).length, 1);
});

test('extrai token de notes sem confundir nota pessoal com comerciante', () => {
  // Falha se a nota inteira virar nome sem normalização conservadora.
  const signature = extractPayeeSignature(row('t1', { notes: 'COMPRA MERCADO CENTRAL 12345' }));
  assert.equal(signature.field, 'notes');
  assert.equal(signature.op, 'contains');
  assert.equal(signature.value, 'mercado central');
  assert.equal(signature.name, 'Mercado Central');
  assert.equal(signature.extractor, 'normalizedNotes');

  const exact = extractPayeeSignature(row('t2', { notes: 'NOTA-A' }));
  assert.equal(exact.op, 'is');
  assert.equal(exact.value, 'nota-a');
  assert.equal(exact.name, 'Nota A');
});

test('materializa o mesmo nome apenas quando o predicado continua intacto', () => {
  // Falha se o preview/aplicação puder usar texto que mudou depois da análise.
  const transaction = row('t1', { notes: 'COMPRA MERCADO CENTRAL 12345' });
  const signature = extractPayeeSignature(transaction);
  const reference = {
    transactionId: 't1', field: signature.field, extractor: signature.extractor,
    valueHash: semanticHash(signature.value),
  };
  assert.deepEqual(extractPayeeProposal(transaction, reference), {
    value: 'mercado central', name: 'Mercado Central', valueHash: semanticHash('mercado central'),
  });
  assert.equal(extractPayeeProposal(transaction, { ...reference, valueHash: semanticHash('outro') }), null);
  assert.equal(extractPayeeProposal(row('t1', { notes: 'COMPRA PADARIA 999' }), reference), null);
});

test('detecta favorecido vazio categorizado e antigo, sem exigir data ou categoria vazia', () => {
  // Falha se o detector mantiver o recorte de hoje/sem categoria ou exigir payee_id.
  const transactions = [1, 2, 3, 4, 5].map(n => row(`t${n}`, {
    date: 20190110, notes: 'COMPRA MERCADO CENTRAL', category_id: 'c-food',
  }));
  const [candidate] = detectPayeeCandidates(snapshot(transactions));
  assert.equal(candidate.kind, 'payee');
  assert.equal(candidate.origin, 'payee');
  assert.equal(candidate.ruleTemplate.type, 'payeeSuggestion');
  assert.equal(candidate.ruleTemplate.targetPayeeId, null);
  assert.equal(candidate.predicateRef.transactionId, 't1');
  assert.equal(candidate.predicateRef.field, 'notes');
  assert.equal(candidate.predicateRef.extractor, 'normalizedNotes');
  assert.equal(candidate.semanticKey, semanticHash({
    namespace: 'actualplus:payee-suggestion:v1', field: 'notes', op: 'contains',
    valueHash: semanticHash('mercado central'), nameKey: 'mercado central',
  }));
});

test('não propõe nota genérica, documento isolado ou favorecido já preenchido', () => {
  // Falha se ruído, identidade pessoal ou uma transação já preenchida virarem sugestão.
  const noise = [1, 2, 3, 4, 5].map(n => row(`n${n}`, { notes: 'PIX JOAO SILVA' }));
  const document = [1, 2, 3, 4, 5].map(n => row(`d${n}`, { imported_payee: '123.456.789-01' }));
  const filled = [1, 2, 3, 4, 5].map(n => row(`f${n}`, { notes: 'NOTA-A', payee_id: 'p-x', payee_name: 'X' }));
  assert.deepEqual(detectPayeeCandidates(snapshot([...noise, ...document, ...filled])), []);
});

test('reutiliza favorecido existente por nome equivalente e não escolhe entre homônimos', () => {
  // Falha se um homônimo for escolhido ao acaso ou se um nome equivalente não for reutilizado.
  const rows = [1, 2, 3, 4, 5].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const [candidate] = detectPayeeCandidates(snapshot(rows, [{ id: 'p-nota', name: 'NOTA A' }]));
  assert.equal(candidate.ruleTemplate.targetPayeeId, 'p-nota');

  const homonyms = detectPayeeCandidates(snapshot(rows, [
    { id: 'p-1', name: 'Nota A' }, { id: 'p-2', name: 'NOTA-A' },
  ]));
  assert.deepEqual(homonyms, []);
  const ambiguous = analyzePayeeGroups(snapshot(rows, [
    { id: 'p-1', name: 'Nota A' }, { id: 'p-2', name: 'NOTA-A' },
  ]));
  assert.equal(ambiguous.ambiguous.length, 1);
});

test('favorecido de transferência da conta não vira destino sugerido', () => {
  // Falha se o nome da conta (favorecido de transferência com transfer_acct)
  // for reutilizado como destino comum: aplicá-lo cria uma contrapartida e
  // muda o inventário de transações.
  const rows = [1, 2, 3, 4, 5].map(n => row(`t${n}`, { notes: 'CONTA CORRENTE' }));
  const snap = snapshot(rows, [{ id: 'p-transfer', name: 'Conta Corrente', transfer_acct: 'a1' }]);
  const [candidate] = detectPayeeCandidates(snap);
  assert.equal(candidate.ruleTemplate.targetPayeeId, null);
  const [evaluated] = evaluatePayeeCandidates([candidate], snap);
  assert.equal(evaluated.targetPayeeId, null);
  assert.equal(evaluated.status, 'new');
});

test('preserva exclusões de transferência, split e conta inelegível', () => {
  // Falha se uma linha que nunca recebe regra puder gerar sugestão de favorecido.
  const rows = [
    ...([1, 2, 3].map(n => row(`x${n}`, { notes: 'NOTA-A', transferred_id: 'other' }))),
    ...([1, 2, 3].map(n => row(`y${n}`, { notes: 'NOTA-B', is_child: 1 }))),
    ...([1, 2, 3].map(n => row(`z${n}`, { notes: 'NOTA-C', eligible: false }))),
  ];
  assert.deepEqual(detectPayeeCandidates(snapshot(rows)), []);
});

test('classificação trata 2–4 concordâncias como baixa mesmo com consistência total', () => {
  // Falha se o piso menor promover automaticamente um grupo de 2–4 para alta/média.
  assert.equal(classifyConfidence({ occurrences: 4, positiveCount: 4, consistency: 1, recentOccurrences: 4, conflicts: [] }), 'low');
  assert.equal(classifyConfidence({ occurrences: 2, positiveCount: 2, consistency: 1, recentOccurrences: 2, conflicts: [] }), 'low');
  assert.equal(classifyConfidence({ occurrences: 5, positiveCount: 5, consistency: 1, recentOccurrences: 5, conflicts: [] }), 'high');
  assert.equal(classifyConfidence({ occurrences: 5, positiveCount: 4, consistency: 0.8, recentOccurrences: 5, conflicts: [] }), 'medium');
});

test('avalia 2–4 como baixa com impacto histórico e 5+ pelos demais critérios', () => {
  // Falha se a confiança ignorar o piso de evidência ou o impacto dos vazios.
  const lowRows = [1, 2, 3].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const lowCandidate = detectPayeeCandidates(snapshot(lowRows))[0];
  const [low] = evaluatePayeeCandidates([lowCandidate], snapshot(lowRows));
  assert.equal(low.confidence, 'low');
  assert.equal(low.status, 'new');
  assert.equal(low.potentialImpactMatches, 3);

  const highRows = [1, 2, 3, 4, 5].map(n => row(`h${n}`, { notes: 'NOTA-A', date: 20260110 }));
  const highCandidate = detectPayeeCandidates(snapshot(highRows))[0];
  const [high] = evaluatePayeeCandidates([highCandidate], snapshot(highRows));
  assert.equal(high.confidence, 'high');
});

test('cobertura e conflito vêm de regras vivas, nunca de palpite', () => {
  // Falha se uma regra existente equivalente não tornar a proposta obsoleta ou se
  // um destino divergente não bloquear a aplicação.
  const rows = [1, 2, 3, 4, 5].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const covering = snapshot(rows, [{ id: 'p-nota', name: 'Nota A' }]);
  covering.rules = [{
    id: 'r1', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota-a' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-nota' }],
  }];
  const coveredCandidate = detectPayeeCandidates(snapshot(rows, [{ id: 'p-nota', name: 'Nota A' }]))[0];
  const [covered] = evaluatePayeeCandidates([coveredCandidate], covering);
  assert.equal(covered.status, 'obsolete');
  assert.equal(covered.coverage, 'covered');

  const conflicting = snapshot(rows, [{ id: 'p-outra', name: 'Outra' }]);
  conflicting.rules = [{
    id: 'r2', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota-a' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [conflict] = evaluatePayeeCandidates([candidate], conflicting);
  assert.equal(conflict.status, 'conflict');
  assert.ok(conflict.conflicts.some(item => item.code === 'overlap' && item.blocking));

  const named = snapshot(rows, []);
  named.rules = [{
    id: 'r3', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'contains', value: 'nota-a' }],
    actions: [{ field: 'payee_name', op: 'set', value: 'Nota A' }],
  }];
  const [namedCovered] = evaluatePayeeCandidates([candidate], named);
  assert.equal(namedCovered.status, 'obsolete');
});

test('exposição fora do orçamento bloqueia a sugestão', () => {
  // Falha se a mesma nota em conta off-budget puder ser ignorada na avaliação.
  const rows = [1, 2, 3, 4, 5].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const off = row('off', { notes: 'NOTA-A', offbudget: 1 });
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const [evaluated] = evaluatePayeeCandidates([candidate], snapshot([...rows, off]));
  assert.equal(evaluated.status, 'conflict');
  assert.ok(evaluated.conflicts.some(item => item.code === 'off_budget' && item.blocking));
});

test('regra viva de outro texto não bloqueia sugestão só porque casa outra transação', () => {
  // Falha se qualquer regra de favorecido que case algum histórico for tratada
  // como sobreposição, mesmo quando nenhuma linha satisfaz também a assinatura.
  const suggestionRows = [1, 2, 3, 4, 5].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const unrelated = row('other', { notes: 'OTHER SHOP' });
  const candidate = detectPayeeCandidates(snapshot(suggestionRows))[0];
  const live = snapshot([...suggestionRows, unrelated], [{ id: 'p-outra', name: 'Outra' }]);
  live.rules = [{
    id: 'r-other', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'other shop' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.hasBlockingConflict, false);
});

test('regra viva com atribuição de favorecido fora da primeira ação ainda conflita', () => {
  // Falha se só actions[0] for inspectada e uma regra [categoria, favorecido]
  // deixar de bloquear a sugestão que disputa o mesmo texto.
  const rows = [1, 2, 3, 4, 5].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const live = snapshot(rows, [{ id: 'p-outra', name: 'Outra' }]);
  live.rules = [{
    id: 'r-multi', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota-a' }],
    actions: [
      { field: 'category', op: 'set', value: 'c-other' },
      { field: 'payee', op: 'set', value: 'p-outra' },
    ],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'conflict');
  assert.ok(evaluated.conflicts.some(item => item.code === 'overlap' && item.blocking));
});

test('regra viva com múltiplas ações para o mesmo destino não vira falso conflito', () => {
  // Falha se uma ação extra (categoria) fizer a atribuição equivalente de
  // payee_name ser lida como destino divergente.
  const rows = [1, 2, 3, 4, 5].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const live = snapshot(rows, []);
  live.rules = [{
    id: 'r-multi-same', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota-a' }],
    actions: [
      { field: 'category', op: 'set', value: 'c-other' },
      { field: 'payee_name', op: 'set', value: 'Nota A' },
    ],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.hasBlockingConflict, false);
});

test('regra viva com guarda de favorecido preenchido não conflita com sugestão de vazio', () => {
  // Falha se a sobreposição estrutural ignorar a guarda `payee is null` da
  // sugestão e bloquear uma regra que só casa transações já preenchidas.
  const rows = [1, 2].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const live = snapshot(rows, [{ id: 'p-outra', name: 'Outra' }]);
  live.rules = [{
    id: 'r-filled', stage: 'pre', conditionsOp: 'and',
    conditions: [
      { ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota-a' },
      { field: 'payee', op: 'is', value: 'p-outra' },
    ],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.hasBlockingConflict, false);
});

test('regra viva restrita a conta fora do orçamento não conflita com sugestão on-budget', () => {
  // Falha se a guarda de conta da regra viva for ignorada e uma conta inteira
  // fora do orçamento bloquear a sugestão que só age em contas on-budget.
  const onBudget = [1, 2].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const offBudget = row('off', { notes: 'OUTRA', account_id: 'a-off', offbudget: 1 });
  const candidate = detectPayeeCandidates(snapshot(onBudget))[0];
  const live = snapshot([...onBudget, offBudget], [{ id: 'p-outra', name: 'Outra' }]);
  live.rules = [{
    id: 'r-off', stage: 'pre', conditionsOp: 'and',
    conditions: [
      { field: 'account', op: 'is', value: 'a-off' },
      { field: 'notes', op: 'is', value: 'nota-a' },
    ],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.hasBlockingConflict, false);
});

test('predicado exato preserva espaços internos e limita o escopo nativo', () => {
  // Falha se a normalização transformar "LOJA  MODELO" em "loja modelo": a regra
  // nativa não casaria o texto original e o histórico seria preenchido à toa.
  const exact = row('t1', { imported_payee: 'LOJA  MODELO' });
  const signature = extractPayeeSignature(exact);
  assert.equal(signature.field, 'imported_payee');
  assert.equal(signature.op, 'is');
  assert.equal(signature.value, 'loja  modelo');
  const reference = {
    transactionId: 't1', field: signature.field, extractor: signature.extractor,
    valueHash: semanticHash(signature.value),
  };
  assert.equal(extractPayeeProposal(exact, reference).value, 'loja  modelo');
  assert.equal(extractPayeeProposal(row('t2', { imported_payee: 'LOJA MODELO' }), reference), null);

  const exactRows = [1, 2].map(n => row(`e${n}`, { imported_payee: 'LOJA  MODELO' }));
  const variantRows = [3, 4].map(n => row(`v${n}`, { imported_payee: 'LOJA MODELO' }));
  const [candidate] = detectPayeeCandidates(snapshot(exactRows));
  const [evaluated] = evaluatePayeeCandidates([candidate], snapshot([...exactRows, ...variantRows]));
  assert.equal(evaluated.metrics.occurrences, 2);
});

test('regra viva com espaços diferentes não sobrepõe assinatura nativa', () => {
  // Falha se a prova estrutural normalizar espaços: `notes is "nota  a"` não
  // casa a linha "NOTA-A", então não pode bloquear a sugestão.
  const suggestionRows = [1, 2, 3].map(n => row(`t${n}`, { notes: 'NOTA A' }));
  const other = row('other', { notes: 'NOTA  A' });
  const candidate = detectPayeeCandidates(snapshot(suggestionRows))[0];
  const live = snapshot([...suggestionRows, other], [{ id: 'p-outra', name: 'Outra' }]);
  live.rules = [{
    id: 'r-spaced', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota  a' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.metrics.hasBlockingConflict, false);
});

test('regra viva mais ampla e padrão literal continuam provando conflito real', () => {
  // Falha se a correção do falso conflito perder sobreposições verdadeiras.
  const rows = [1, 2, 3].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const contains = snapshot(rows, [{ id: 'p-outra', name: 'Outra' }]);
  contains.rules = [{
    id: 'r-contains', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'contains', value: 'nota' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [broader] = evaluatePayeeCandidates([candidate], contains);
  assert.equal(broader.status, 'conflict');

  const pattern = snapshot(rows, [{ id: 'p-outra', name: 'Outra' }]);
  pattern.rules = [{
    id: 'r-pattern', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'matches', value: 'nota-a|outra' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [matched] = evaluatePayeeCandidates([candidate], pattern);
  assert.equal(matched.status, 'conflict');
});

test('regra em OR conflita quando uma alternativa casa a assinatura', () => {
  // Falha se a prova estrutural só olhar regras em AND e perder a alternativa
  // que disputa o mesmo texto em uma regra nativa com "ou".
  const rows = [1, 2, 3].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const live = snapshot(rows, [{ id: 'p-outra', name: 'Outra' }]);
  live.rules = [{
    id: 'r-or', stage: 'pre', conditionsOp: 'or',
    conditions: [
      { field: 'payee', op: 'is', value: 'p-outra' },
      { field: 'notes', op: 'is', value: 'nota-a' },
    ],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'conflict');
  assert.ok(evaluated.conflicts.some(item => item.code === 'overlap' && item.blocking));
});

test('condições contraditórias na mesma regra não inventam sobreposição', () => {
  // Falha se apenas a primeira condição do campo for considerada: uma regra
  // `notes is "nota-a" AND notes contains "zzz"` nunca dispara.
  const rows = [1, 2, 3].map(n => row(`t${n}`, { notes: 'NOTA-A' }));
  const candidate = detectPayeeCandidates(snapshot(rows))[0];
  const live = snapshot(rows, [{ id: 'p-outra', name: 'Outra' }]);
  live.rules = [{
    id: 'r-impossible', stage: 'pre', conditionsOp: 'and',
    conditions: [
      { ...ON_BUDGET }, { field: 'notes', op: 'is', value: 'nota-a' },
      { field: 'notes', op: 'contains', value: 'zzz' },
    ],
    actions: [{ field: 'payee', op: 'set', value: 'p-outra' }],
  }];
  const [evaluated] = evaluatePayeeCandidates([candidate], live);
  assert.equal(evaluated.status, 'new');
});

test('notas com espaço repetido preservam o literal do predicado', () => {
  // Falha se o comentário normalizar "LOJA  MODELO": a regra nativa não casaria
  // a nota importada e o histórico seria preenchido sem alcance real.
  const signature = extractPayeeSignature(row('t1', { notes: 'COMPRA LOJA  MODELO 12345' }));
  assert.equal(signature.field, 'notes');
  assert.equal(signature.op, 'contains');
  assert.equal(signature.value, 'loja  modelo');
  assert.equal(signature.name, 'Loja Modelo');
  const reference = {
    transactionId: 't1', field: signature.field, extractor: signature.extractor,
    valueHash: semanticHash(signature.value),
  };
  assert.equal(extractPayeeProposal(row('t1', { notes: 'COMPRA LOJA  MODELO 12345' }), reference).value, 'loja  modelo');
  assert.equal(extractPayeeProposal(row('t2', { notes: 'COMPRA LOJA MODELO 99999' }), reference), null);

  const exactRows = [1, 2].map(n => row(`e${n}`, { notes: 'COMPRA LOJA  MODELO 12345' }));
  const variantRows = [3, 4].map(n => row(`v${n}`, { notes: 'COMPRA LOJA MODELO 99999' }));
  assert.equal(detectPayeeCandidates(snapshot([...exactRows, ...variantRows])).length, 2);
  const candidate = detectPayeeCandidates(snapshot(exactRows))[0];
  const mixed = snapshot([...exactRows, ...variantRows]);
  const [evaluated] = evaluatePayeeCandidates([candidate], mixed);
  assert.equal(evaluated.metrics.occurrences, 2);
  assert.equal(buildPayeePresentation(mixed, candidate).suggestion.count, 2,
    'o preview precisa ter o mesmo alcance nativo da regra');
});

test('espaços nas pontas viram contains nativo e alcançam a nota sem pontas', () => {
  // Falha se o valor for aparado mantendo `is`: a regra não casaria a nota com
  // espaços que o banco enviou e o preenchimento histórico ficaria vazio.
  const signature = extractPayeeSignature(row('t1', { notes: '  NOTA-A  ' }));
  assert.equal(signature.field, 'notes');
  assert.equal(signature.op, 'contains');
  assert.equal(signature.value, 'nota-a');
  const reference = {
    transactionId: 't1', field: signature.field, extractor: signature.extractor,
    valueHash: semanticHash(signature.value),
  };
  assert.equal(extractPayeeProposal(row('t1', { notes: '  NOTA-A  ' }), reference).value, 'nota-a');
  assert.equal(extractPayeeProposal(row('t2', { notes: 'NOTA-A' }), reference).value, 'nota-a');
});

test('NFKC não altera o texto literal do predicado', () => {
  // Falha se a descrição em largura total virar ASCII no valor da regra: o
  // Actual compara o texto cru e a regra não casaria a importação.
  const fullWidth = 'ＬＯＪＡ ＭＯＤＥＬＯ';
  const signature = extractPayeeSignature(row('t1', { imported_payee: fullWidth }));
  assert.equal(signature.field, 'imported_payee');
  assert.equal(signature.op, 'is');
  assert.equal(signature.value, 'ｌｏｊａ ｍｏｄｅｌｏ');
  assert.equal(signature.name, 'Loja Modelo');

  const wideRows = [1, 2].map(n => row(`w${n}`, { imported_payee: fullWidth }));
  const asciiRows = [3, 4].map(n => row(`a${n}`, { imported_payee: 'LOJA MODELO' }));
  const candidates = detectPayeeCandidates(snapshot([...wideRows, ...asciiRows]));
  assert.equal(candidates.length, 2, 'variantes unicode não podem dividir o mesmo grupo');
  assert.equal(new Set(candidates.map(candidate => candidate.signature.value)).size, 2);
});

test('nome editável é rejeitado quando traz documento, controle ou ruído', () => {
  // Falha se a edição humana puder gravar CPF/CNPJ ou texto de operação como favorecido.
  assert.equal(safePayeeName('Mercado Central'), true);
  assert.equal(safePayeeName('Açaí da Praça'), true);
  assert.equal(safePayeeName('123.456.789-01'), false);
  assert.equal(safePayeeName('PIX'), false);
  assert.equal(safePayeeName('Pagamento'), false);
  assert.equal(safePayeeName('a\nb'), false);
  assert.equal(payeeNameKey('Nota A'), payeeNameKey('NOTA-A'));
});

test('a guarda de favorecido vazio só casa linhas sem favorecido', () => {
  // Falha se a regra de sugestão puder sobrescrever um favorecido já preenchido.
  const guard = { stage: 'pre', conditions: [{ field: 'payee', op: 'is', value: null }], actions: [{ field: 'payee', op: 'set', value: 'p1' }] };
  assert.equal(ruleMatchesRow(row('t1', { payee_id: null }), guard), true);
  assert.equal(ruleMatchesRow(row('t2', { payee_id: 'p-old', payee_name: 'Antigo' }), guard), false);
});
