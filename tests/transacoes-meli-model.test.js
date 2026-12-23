'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const Model = require('../web/transacoes-model');

function candidate(transactionId, suggested = false, extra = {}) {
  return { transactionId, date: '2026-10-05', amountCents: 15990, label: 'MERCADOLIVRE*COMPRA',
    accountName: 'Conta B', suggested, ...extra };
}

function order(overrides = {}) {
  return {
    orderId: '1', title: 'Fone de ouvido', description: 'Fone de ouvido',
    orderDate: '2026-10-03T21:15:00.000-03:00', status: 'unico',
    slots: [{ slot: '0', expectedCents: 15990, candidates: [candidate('t1', true)] }],
    ...overrides,
  };
}

test('pré-seleciona só a sugestão única de cada vaga e só libera com todas escolhidas', () => {
  const single = order();
  assert.deepEqual(Model.meliInitialSelection(single), { 0: 't1' });
  assert.equal(Model.meliOrderReady(single, { 0: 't1' }), true);

  const ambiguous = order({
    status: 'ambiguo',
    slots: [
      { slot: '0.1', expectedCents: 5000, candidates: [candidate('p1'), candidate('p2')] },
      { slot: '0.2', expectedCents: 5000, candidates: [candidate('p3', true)] },
    ],
  });
  assert.deepEqual(Model.meliInitialSelection(ambiguous), { '0.2': 'p3' });
  assert.equal(Model.meliOrderReady(ambiguous, { '0.2': 'p3' }), false);
  assert.equal(Model.meliOrderReady(ambiguous, { '0.1': 'p1', '0.2': 'p3' }), true);
  assert.equal(Model.meliOrderReady(ambiguous, { '0.1': 'p1', '0.2': 'p1' }), false,
    'o mesmo lançamento não resolve duas vagas');
});

test('lote: só pedidos que o servidor marca como elegíveis e sem escolha manual', () => {
  const unique = order({ orderId: '1', batchEligible: true });
  const ambiguous = order({ orderId: '2', status: 'ambiguo', batchEligible: false,
    slots: [{ slot: '0', expectedCents: 100, candidates: [candidate('a'), candidate('b')] }] });
  const staleFlag = order({ orderId: '3', status: 'unico', batchEligible: false,
    slots: [{ slot: '0', expectedCents: 100, candidates: [candidate('c', true, { contested: true })] }] });
  const manual = order({ orderId: '4', batchEligible: true });
  assert.deepEqual(Model.meliUniqueOrders([unique, ambiguous, staleFlag, manual], { 4: { 0: 't1' } }).map(item => item.orderId), ['1']);
  assert.deepEqual(Model.meliApplyIds(unique, { 0: 't1' }), ['t1']);
});

test('a escolha manual é lembrada; a automática perdida com a sugestão desaparece', () => {
  const suggested = order({ orderId: '1', batchEligible: true });
  assert.deepEqual(Model.meliReconcileSelections([suggested], {}), { 1: { 0: 't1' } });
  const disputed = order({ orderId: '1', status: 'ambiguo', batchEligible: false,
    slots: [{ slot: '0', expectedCents: 15990, candidates: [candidate('t1', false, { contested: true }), candidate('t2')] }] });
  assert.deepEqual(Model.meliReconcileSelections([disputed], {}), { 1: {} }, 'seleção automática antiga não sobrevive');
  assert.deepEqual(Model.meliReconcileSelections([disputed], { 1: { 0: 't2' } }), { 1: { 0: 't2' } });
});

test('escolha manual que saiu da proposta é esquecida, e o pedido removido também', () => {
  const first = order({ orderId: '1', status: 'ambiguo',
    slots: [{ slot: '0', expectedCents: 100, candidates: [candidate('a'), candidate('b')] }] });
  const second = order({ orderId: '2' });
  const manual = { 1: { 0: 'b' }, 9: { 0: 'x' } };
  assert.deepEqual(Model.meliKeepManual([first, second], manual), { 1: { 0: 'b' } });
  const refreshed = order({ orderId: '1', status: 'ambiguo',
    slots: [{ slot: '0', expectedCents: 100, candidates: [candidate('a'), candidate('c')] }] });
  assert.deepEqual(Model.meliKeepManual([refreshed], { 1: { 0: 'b' } }), {});
  assert.deepEqual(Model.meliReconcileSelections([refreshed], { 1: { 0: 'b' } }), { 1: {} });
});

test('escolha com lançamento disputado exige confirmação individual', () => {
  const disputed = order({ orderId: '1', status: 'ambiguo', batchEligible: false,
    slots: [{ slot: '0', expectedCents: 100, candidates: [candidate('a', false, { contested: true }), candidate('b')] }] });
  assert.equal(Model.meliSelectionDisputed(disputed, { 0: 'a' }), true);
  assert.equal(Model.meliSelectionDisputed(disputed, { 0: 'b' }), false);
});

test('rotula parcela e pagamento sem depender do texto do servidor', () => {
  const installments = order({ slots: [
    { slot: '0.1', installments: 2, expectedCents: 5000, candidates: [] },
    { slot: '0.2', installments: 2, expectedCents: 5000, candidates: [] },
  ] });
  assert.equal(Model.meliSlotLabel(installments.slots, installments.slots[0]), 'Parcela 1 de 2');
  assert.equal(Model.meliSlotLabel(installments.slots, installments.slots[1]), 'Parcela 2 de 2');
  const payments = order({ slots: [
    { slot: '0', expectedCents: 5000, candidates: [] },
    { slot: '1', expectedCents: 5000, candidates: [] },
  ] });
  assert.equal(Model.meliSlotLabel(payments.slots, payments.slots[0]), 'Pagamento 1');
  assert.equal(Model.meliSlotLabel(payments.slots, payments.slots[1]), 'Pagamento 2');
});

test('soma o valor do pedido pelas vagas e nunca mostra código cru de erro', () => {
  assert.equal(Model.meliOrderTotalCents(order({ slots: [
    { slot: '0.1', expectedCents: 3333, candidates: [] },
    { slot: '0.2', expectedCents: 3334, candidates: [] },
  ] })), 6667);
  const pt = Model.createForLocale(createLocaleContext('pt-BR'));
  const en = Model.createForLocale(createLocaleContext('en'));
  for (const code of ['MELI_TRANSACTION_ALREADY_APPLIED', 'MELI_PROPOSAL_NOT_FOUND',
    'MELI_REQUEST_INVALID', 'MELI_AUTH_REQUIRED', 'MELI_RATE_LIMITED', 'MELI_SPLIT_UNSUPPORTED', 'sdk_busy']) {
    const message = pt.meliError(code);
    assert.match(message, /[A-Za-zÀ-ÿ]/);
    assert.doesNotMatch(message, new RegExp(code));
  }
  assert.match(en.meliError('MELI_TRANSACTION_ALREADY_APPLIED'), /already reconciled/i);
  assert.equal(pt.meliError('SERVIDOR_CRU'), pt.meliError('MELI_INTERNAL_ERROR'));
  assert.doesNotMatch(pt.meliError('<script>alert(1)</script>'), /script|alert/i);
});

test('painel tem texto próprio nos dois idiomas', () => {
  const pt = createLocaleContext('pt-BR');
  const en = createLocaleContext('en');
  assert.equal(pt.t('transacoes:meli.slotInstallment', { number: 2, total: 10 }), 'Parcela 2 de 10');
  assert.equal(en.t('transacoes:meli.slotInstallment', { number: 2, total: 10 }), 'Installment 2 of 10');
});

test('rótulo usa o total real de parcelas e cai para "Parcela X" sem o dado', () => {
  const first = order({ slots: [{ slot: '0.1', installments: 10, expectedCents: 5000, candidates: [] }] });
  assert.equal(Model.meliSlotLabel(first.slots, first.slots[0]), 'Parcela 1 de 10');
  const second = order({ slots: [{ slot: '0.2', installments: 10, expectedCents: 5000, candidates: [] }] });
  assert.equal(Model.meliSlotLabel(second.slots, second.slots[0]), 'Parcela 2 de 10');
  const unknown = order({ slots: [{ slot: '0.2', expectedCents: 5000, candidates: [] }] });
  assert.equal(Model.meliSlotLabel(unknown.slots, unknown.slots[0]), 'Parcela 2');
});

test('classifica o resultado do aplicar: só applied sem skipped é sucesso', () => {
  assert.equal(Model.meliApplyOutcome({ applied: ['a'], skipped: [], dryRun: false }), 'ok');
  assert.equal(Model.meliApplyOutcome({ applied: ['a'], skipped: [{ id: 'b' }], dryRun: false }), 'partial');
  assert.equal(Model.meliApplyOutcome({ applied: [], skipped: [{ id: 'a' }], dryRun: false }), 'failed');
  assert.equal(Model.meliApplyOutcome({ applied: [], skipped: [], dryRun: false }), 'failed');
  assert.equal(Model.meliApplyOutcome({ applied: [], skipped: [], dryRun: true }), 'dryRun');
});

const pt = Model.createForLocale(createLocaleContext('pt-BR'));
const en = Model.createForLocale(createLocaleContext('en'));

test('fonte da proposta: rótulo "Amazon" ou "Mercado Livre"; desconhecida cai em Mercado Livre', () => {
  assert.equal(pt.meliSourceLabel('amazon'), 'Amazon');
  assert.equal(pt.meliSourceLabel('mercado-livre'), 'Mercado Livre');
  assert.equal(pt.meliSourceLabel('qualquer'), 'Mercado Livre');
  assert.equal(en.meliSourceLabel('amazon'), 'Amazon');
});

test('meio de pagamento e reembolso são legíveis na proposta', () => {
  const refund = order({ refund: true, orderId: '7#reembolso', description: 'Reembolso: Fone de ouvido',
    slots: [{ slot: '0', expectedCents: 4499, credit: true, refund: true, method: 'Pix',
      candidates: [candidate('c1', true, { amountCents: 4499 })] }] });
  assert.equal(pt.meliSlotLabel(refund.slots, refund.slots[0]), 'Reembolso');
  assert.equal(pt.meliMethodLabel(refund.slots[0]), 'Pix');
  assert.equal(pt.meliSigned(4499, true).replace(/ /g, ' '), '+R$ 44,99');
  assert.equal(pt.meliSigned(4499, false).replace(/ /g, ' '), 'R$ 44,99');
  assert.equal(pt.meliOrderTotalCents(refund), 4499);
  assert.equal(en.meliSlotLabel(refund.slots, refund.slots[0]), 'Refund');
});

test('pedido da Amazon com 2 cobranças mostra "Pagamento 1/2" e o reembolso do pedido não vira NaN', () => {
  const charges = order({ orderId: '702-0000000-0000001', slots: [
    { slot: '0', expectedCents: 5000, method: 'Visa final 1234', candidates: [candidate('d1', true)] },
    { slot: '1', expectedCents: 990, method: 'Pix', candidates: [candidate('d2', true)] }] });
  const labels = charges.slots.map(slot => pt.meliSlotLabel(charges.slots, slot));
  assert.deepEqual(labels, ['Pagamento 1', 'Pagamento 2']);
  assert.ok(labels.every(label => !label.includes('NaN')));
  assert.deepEqual(charges.slots.map(slot => en.meliSlotLabel(charges.slots, slot)), ['Payment 1', 'Payment 2']);
  const refund = order({ refund: true, orderId: '702-0000000-0000001#reembolso',
    slots: [{ slot: '0', expectedCents: 4499, refund: true, candidates: [candidate('c1', true)] }] });
  assert.equal(pt.meliSlotLabel(refund.slots, refund.slots[0]), 'Reembolso');
});

test('fontes presentes: ordem estável, sem repetição, e proposta sem fonte conta como Mercado Livre', () => {
  assert.deepEqual(Model.meliSources([{ source: 'amazon' }, { source: 'mercado-livre' }, { source: 'amazon' }]), ['amazon', 'mercado-livre']);
  assert.deepEqual(Model.meliSources([{}, { source: 'amazon' }]), ['amazon', 'mercado-livre']);
  assert.deepEqual(Model.meliSources([]), []);
});

test('falha de uma fonte mantém as propostas anteriores dela e marca a lista como desatualizada', () => {
  const ml = order({ orderId: 'ML-1' });
  const amazon = order({ orderId: '111-1111111-1111111', source: 'amazon' });
  const previous = [ml, amazon];
  const merged = Model.meliMergeProposals(previous, [
    { source: 'mercado-livre', failed: true },
    { source: 'amazon', proposals: [] },
  ]);
  assert.deepEqual(merged.proposals, [ml]);
  assert.deepEqual(merged.stale, ['mercado-livre']);
  assert.deepEqual(Model.meliMergeProposals(previous, [
    { source: 'mercado-livre', proposals: [order({ orderId: 'ML-2' })] },
    { source: 'amazon', failed: true },
  ]).proposals.map(item => item.orderId), ['ML-2', '111-1111111-1111111']);
});

test('título do painel acompanha as fontes', () => {
  assert.equal(pt.meliPanelTitle([{ source: 'mercado-livre' }]), 'Compras do Mercado Livre');
  assert.equal(pt.meliPanelTitle([{ source: 'amazon' }]), 'Compras da Amazon');
  assert.equal(pt.meliPanelTitle([{ source: 'amazon' }, { source: 'mercado-livre' }]), 'Compras para conciliar');
});

test('dica de valor ambíguo: parcela × total só quando o débito difere da parcela esperada', () => {
  const installment = { slot: '0.1', installments: 3, expectedCents: 5330, candidates: [] };
  assert.equal(pt.meliAmountHint(installment, candidate('t', true, { amountCents: 5330 })), '');
  assert.equal(pt.meliAmountHint(installment, candidate('t', true, { amountCents: 5331 })), '');
  const hint = pt.meliAmountHint(installment, candidate('t', false, { amountCents: 15990 }));
  assert.match(hint.replace(/ /g, ' '), /R\$ 53,30/);
  assert.match(hint.replace(/ /g, ' '), /R\$ 159,90/);
  assert.match(hint, /total do pedido/);
  assert.equal(pt.meliAmountHint({ slot: '0', installments: 1, expectedCents: 5330 }, candidate('t', true, { amountCents: 15990 })), '');
  assert.equal(pt.meliAmountHint({ slot: '0.1', expectedCents: 5330 }, candidate('t', true, { amountCents: 15990 })), '');
  assert.match(en.meliAmountHint(installment, candidate('t', false, { amountCents: 15990 })), /order total/);
});

test('dica do valor do pedido: só aparece em pedido parcelado, porque é a soma das parcelas', () => {
  assert.equal(pt.meliOrderValueHint(order()), '');
  const parcelado = order({ slots: [{ slot: '0.1', installments: 3, expectedCents: 5330, candidates: [] }] });
  assert.match(pt.meliOrderValueHint(parcelado), /soma das parcelas/i);
  assert.match(en.meliOrderValueHint(parcelado), /sum of the installments/i);
});

test('códigos de erro da Amazon nas propostas têm mensagem própria nos dois idiomas', () => {
  for (const code of ['AMAZON_TRANSACTION_ALREADY_APPLIED', 'AMAZON_PROPOSAL_NOT_FOUND', 'AMAZON_REQUEST_INVALID', 'AMAZON_SPLIT_UNSUPPORTED', 'AMAZON_INTERNAL_ERROR', 'AMAZON_PROPOSAL_CONFLICT', 'MELI_PROPOSAL_CONFLICT']) {
    for (const model of [pt, en]) {
      const message = model.meliError(code);
      assert.match(message, /[A-Za-z]/);
      assert.doesNotMatch(message, new RegExp(code));
      assert.notEqual(message, model.meliError('SERVIDOR_CRU'), code);
    }
  }
});

test('dica do estado vazio acompanha a fonte: Amazon, Mercado Livre ou mista', () => {
  assert.equal(pt.meliEmptyHint(['amazon']), 'Os lançamentos da Amazon já estão atualizados.');
  assert.equal(pt.meliEmptyHint(['mercado-livre']), 'Os lançamentos do Mercado Livre já estão atualizados.');
  assert.equal(pt.meliEmptyHint(['amazon', 'mercado-livre']), 'Os lançamentos da Amazon e do Mercado Livre já estão atualizados.');
  assert.equal(pt.meliEmptyHint([]), 'Os lançamentos já estão atualizados.');
  assert.equal(en.meliEmptyHint(['amazon']), 'Amazon transactions are already up to date.');
  assert.equal(en.meliEmptyHint(['amazon', 'mercado-livre']), 'Amazon and Mercado Livre transactions are already up to date.');
  assert.equal(en.meliEmptyHint(['mercado-livre']), 'Mercado Livre transactions are already up to date.');
});

test('link do sino: abre o painel só quando a fonte pedida tem proposta pendente', () => {
  const proposals = [{ source: 'amazon' }, { source: 'amazon' }];
  assert.equal(Model.meliAutoOpen('amazon', proposals), true);
  assert.equal(Model.meliAutoOpen('mercado-livre', proposals), false, 'fonte sem proposta: só a página');
  assert.equal(Model.meliAutoOpen('amazon', []), false);
  assert.equal(Model.meliAutoOpen('outra', proposals), false);
  assert.equal(Model.meliAutoOpen(null, proposals), false);
});

test('valor repetido aparece uma vez: só o débito que difere do esperado é destacado', () => {
  const single = order();
  const [slot] = single.slots;
  assert.equal(Model.meliShowSlotValue(single, slot), false, 'vaga única repete o total do pedido');
  assert.equal(Model.meliCandidateDiffers(slot, candidate('t1')), false);
  assert.equal(Model.meliCandidateDiffers(slot, candidate('t2', false, { amountCents: 15991 })), false, 'tolera 1 centavo');
  assert.equal(Model.meliCandidateDiffers(slot, candidate('t3', false, { amountCents: 20000 })), true);
  const split = order({ slots: [
    { slot: '0.1', expectedCents: 5000, candidates: [candidate('p1')] },
    { slot: '0.2', expectedCents: 5000, candidates: [candidate('p2')] },
  ] });
  assert.equal(Model.meliShowSlotValue(split, split.slots[0]), true);
});

test('vaga com 2+ débitos e nenhum escolhido pede a escolha', () => {
  const slot = { slot: '0', expectedCents: 15990, candidates: [candidate('a'), candidate('b')] };
  assert.equal(Model.meliNeedsChoice(slot, {}), true);
  assert.equal(Model.meliNeedsChoice(slot, { 0: 'a' }), false);
  assert.equal(Model.meliNeedsChoice(order().slots[0], {}), false, 'um candidato só não é dúvida');
});

test('subtítulo do banner diz a fonte quando há mais de uma e o valor total quando há uma', () => {
  const amazon = order({ source: 'amazon' });
  const ml = order({ orderId: '2', source: 'mercado-livre' });
  assert.equal(Model.meliBannerSub([amazon, ml]), 'Amazon · Mercado Livre');
  assert.match(Model.meliBannerSub([ml, order({ orderId: '3', source: 'mercado-livre' })]).replace(/\s/g, ' '),
    /^R\$ 319,80 em parcelas a conciliar$/);
});

test('erros da Amazon: sessão expirada tem mensagem própria e o erro interno cita a loja', () => {
  assert.match(Model.meliError('AMAZON_SESSION_INVALID'), /sessão da Amazon expirou/);
  assert.match(Model.meliError('AMAZON_SESSION_REQUIRED'), /Conecte a Amazon/);
  assert.match(Model.meliError('MELI_INTERNAL_ERROR'), /com o Mercado Livre/);
  assert.match(Model.meliError('AMAZON_INTERNAL_ERROR'), /com a Amazon/);
});

test('textos de conciliação usam o verbo conciliar, sem "únicas"', () => {
  const pt = createLocaleContext('pt-BR');
  assert.equal(pt.t('transacoes:meli.applyUnique', { count: 3 }), 'Conciliar 3 sem conflito');
  assert.equal(pt.t('transacoes:meli.applyUniqueHint'),
    'Compras com um só débito compatível e que nenhuma outra compra disputa. As demais pedem a sua escolha.');
  assert.equal(pt.t('transacoes:meli.apply'), 'Conciliar');
  const en = createLocaleContext('en');
  assert.equal(en.t('transacoes:meli.applyUnique', { count: 1 }), 'Reconcile 1 without conflicts');
  assert.equal(en.t('transacoes:meli.applyUnique', { count: 3 }), 'Reconcile 3 without conflicts');
  assert.equal(en.t('transacoes:meli.applyUniqueHint'),
    'Purchases with a single matching debit that no other purchase claims. The others need your choice.');
  assert.match(pt.t('transacoes:meli.bulkProgress', { done: 1, total: 3 }), /^Conciliando 1 de 3/);
  assert.match(pt.t('transacoes:meli.dismissHint'), /sugestão atual.*parcela futura/);
  assert.match(pt.t('dashboard:pending.conciliacao.tooltip'), /O Actual\+ já encontrou o débito do extrato/);
});
