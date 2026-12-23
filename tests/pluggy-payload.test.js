'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  parsePayload, isSelfTransferPayload, isCashWithdrawalPayload, counterpartyOf,
  isBoletoCreditPayload, isBoletoDebitPayload, isInvoicePaymentCreditPayload,
  billIdOfPayload, descriptionOf,
} = require('../pluggy/payload.js');

test('descriptionOf só prioriza descriptionRaw ao pedir o original', () => {
  const description = 'LOJA MODELO';
  const descriptionRaw = '  LOJA  MODELO  ';
  const raw = JSON.stringify({ description, descriptionRaw });
  assert.equal(descriptionOf(raw), description);
  assert.equal(descriptionOf(raw, { original: true }), descriptionRaw);
  for (const missing of [undefined, null, '']) {
    assert.equal(descriptionOf({ description, descriptionRaw: missing }, { original: true }), description);
  }
});

// Payload integralmente sintético com a forma achatada e pontuada entregue pela
// integração. Uma fixture aninhada não exercitaria esse contrato.
const DEBITO_CEF = JSON.stringify({
  description: 'PIX ENVIADO',
  category: 'Same person transfer',
  categoryId: '04000000',
  'paymentData.payer.documentNumber.type': 'CPF',
  'paymentData.payer.documentNumber.value': '111.111.111-11',
  'paymentData.paymentMethod': 'PIX',
  'paymentData.receiver.documentNumber.type': 'CPF',
  'paymentData.receiver.documentNumber.value': '111.111.111-11',
  'paymentData.receiver.routingNumberISPB': '90400888',
  'paymentData.receiver.accountNumber': '000000-0',
  'paymentData.receiver.branchNumber': '0001',
  type: 'DEBIT',
});

const CREDITO_SANTANDER = JSON.stringify({
  description: 'PIX RECEBIDO   PESSOA EXEMPLO',
  category: 'Same person transfer',
  'paymentData.payer.routingNumberISPB': '00360305',
  'paymentData.payer.accountNumber': '111111-1',
  'paymentData.payer.name': 'PESSOA EXEMPLO',
  type: 'CREDIT',
});

// --- parsePayload ---

test('parsePayload: string JSON, objeto já parseado e lixo', () => {
  assert.equal(parsePayload(DEBITO_CEF).category, 'Same person transfer');
  assert.equal(parsePayload({ category: 'x' }).category, 'x');

  // Campo vindo de terceiro: conteúdo ilegível é ausência, nunca exceção — um
  // JSON corrompido não pode derrubar o tick.
  assert.equal(parsePayload('{isso não é json'), null);
  assert.equal(parsePayload(null), null);
  assert.equal(parsePayload(undefined), null);
  assert.equal(parsePayload(''), null);
  assert.equal(parsePayload('[1,2]'), null, 'array não é payload');
  assert.equal(parsePayload('"texto"'), null);
});

// --- isSelfTransferPayload ---

test('isSelfTransferPayload: aceita a categoria da Pluggy', () => {
  assert.equal(isSelfTransferPayload(DEBITO_CEF), true);
  assert.equal(isSelfTransferPayload(CREDITO_SANTANDER), true);
});

test('isSelfTransferPayload: RECUSA o saque em ATM', () => {
  // A armadilha do prefixo: 'Same person transfer - CASH' começa com
  // 'Same person transfer'. Trocar a igualdade por `startsWith` faz o saque
  // entrar no pareamento, e um saque casado com um débito de mesmo valor vira
  // par falso — dinheiro vinculado à conta errada.
  const cash = JSON.stringify({ category: 'Same person transfer - CASH', description: 'SAQUE DINHEIRO ATM AG' });
  assert.equal(isSelfTransferPayload(cash), false);
  assert.equal(isCashWithdrawalPayload(cash), true);
  assert.equal(isCashWithdrawalPayload(DEBITO_CEF), false);
});

test('isSelfTransferPayload: outras categorias e ausência de payload', () => {
  // Remessa ao exterior sai como CNPJ e categoria de câmbio/investimento —
  // nunca "mesma pessoa". É por isso que o gatilho nunca dispara em Wise.
  assert.equal(isSelfTransferPayload(JSON.stringify({ category: 'Transfer - Foreign Exchange' })), false);
  assert.equal(isSelfTransferPayload(JSON.stringify({ category: 'Investments' })), false);
  assert.equal(isSelfTransferPayload(JSON.stringify({ category: 'Transfer - PIX' })), false,
    'transferência PIX comum, para terceiro, não é autotransferência');
  assert.equal(isSelfTransferPayload(JSON.stringify({})), false);
  assert.equal(isSelfTransferPayload(null), false);
});

// --- counterpartyOf ---

test('counterpartyOf: num DÉBITO a contraparte é o receiver', () => {
  const cp = counterpartyOf(DEBITO_CEF, -1100000);
  assert.equal(cp.ispb, '90400888');
  assert.equal(cp.accountNumber, '000000-0');
  assert.equal(cp.branchNumber, '0001');
  assert.equal(cp.document, '111.111.111-11');
});

test('counterpartyOf: num CRÉDITO a contraparte é o payer', () => {
  const cp = counterpartyOf(CREDITO_SANTANDER, 1100000);
  assert.equal(cp.ispb, '00360305');
  assert.equal(cp.accountNumber, '111111-1');
  assert.equal(cp.name, 'PESSOA EXEMPLO');
});

test('counterpartyOf: ler sempre o mesmo lado apontaria para a própria conta', () => {
  // Guarda direta contra a inversão: o débito NÃO tem dados de payer úteis para
  // destino, e o crédito NÃO tem de receiver. Se o lado for escolhido errado, o
  // ISPB vem nulo — e o desempate silenciosamente nunca funcionaria.
  assert.equal(counterpartyOf(DEBITO_CEF, 1100000).ispb, null,
    'lado invertido no débito devolve nulo, não o ISPB do destino');
  assert.equal(counterpartyOf(CREDITO_SANTANDER, -1100000).ispb, null);
});

test('counterpartyOf: ausência é nula, nunca string vazia ou zero', () => {
  const cp = counterpartyOf(JSON.stringify({ category: 'Same person transfer' }), -100);
  assert.deepEqual(cp, { ispb: null, accountNumber: null, branchNumber: null, document: null, name: null });

  // A integração pode omitir ISPB; por isso o campo é desempate, nunca chave.
  assert.deepEqual(counterpartyOf(null, -100).ispb, null);
  assert.deepEqual(counterpartyOf('{quebrado', -100).ispb, null);
});

// --- pagamento de fatura por boleto ---

const boleto = (description, extra = {}) => JSON.stringify({
  description, category: 'Transfer - Bank Slip', status: 'PENDING', ...extra,
});

test('crédito de boleto no cartão: descrições e pontuações reais, qualquer status', () => {
  for (const description of ['PGTO.BOLETO REGISTRADO', 'AUT. PGTO. BOLETO REGISTRADO',
    'PGTO.BOLETO', 'AUT. PGTO.', 'aut.  pgto.  boleto   registrado']) {
    assert.equal(isBoletoCreditPayload(boleto(description)), true, description);
    assert.equal(isBoletoCreditPayload(boleto(description, { status: 'POSTED' })), true, description);
    assert.equal(isInvoicePaymentCreditPayload(boleto(description)), true, description);
  }
});

test('crédito de boleto no cartão: outra categoria ou outra descrição não conta', () => {
  assert.equal(isBoletoCreditPayload(boleto('LOJA DO BAIRRO')), false);
  assert.equal(isBoletoCreditPayload(JSON.stringify({ description: 'PGTO.BOLETO', category: 'Shopping' })), false);
  assert.equal(isBoletoCreditPayload('não é json'), false);
  assert.equal(isInvoicePaymentCreditPayload(boleto('LOJA DO BAIRRO')), false);
});

test('débito em boleto: independe da category e exige DEBIT', () => {
  const debito = category => JSON.stringify({ operationType: 'BOLETO', type: 'DEBIT', category });
  assert.equal(isBoletoDebitPayload(debito('Investments')), true);
  assert.equal(isBoletoDebitPayload(debito('Transfer - Bank Slip')), true);
  assert.equal(isBoletoDebitPayload(JSON.stringify({ operationType: 'BOLETO', type: 'CREDIT' })), false);
  assert.equal(isBoletoDebitPayload(JSON.stringify({ operationType: 'PIX', type: 'DEBIT' })), false);
});

// ─── Valor na moeda da conta (`amountInAccountCurrency`) ─────────────────────

const { normalizeTransactionPayload } = require('../pluggy/payload.js');

test('normalizeTransactionPayload: resposta da API usa amountInAccountCurrency, arredondado', () => {
  const cambio = { id: 'x', amount: -10, amountInAccountCurrency: -52.346, currencyCode: 'USD' };
  assert.equal(normalizeTransactionPayload(cambio).amount, -52.35, 'conta corrente com câmbio');
  assert.equal(normalizeTransactionPayload(cambio, { type: 'CREDIT' }).amount, 52.35,
    'cartão com câmbio: a inversão vale');
  assert.equal(normalizeTransactionPayload({ id: 'y', amount: -10 }).amount, -10,
    'conta corrente sem câmbio');
  assert.equal(normalizeTransactionPayload({ id: 'y', amount: -10, amountInAccountCurrency: null }).amount, -10);
  assert.equal(normalizeTransactionPayload({ id: 'y', amount: 10 }, { type: 'CREDIT' }).amount, -10,
    'cartão sem câmbio');
});

test('normalizeTransactionPayload: amountInAccountCurrency não numérico cai em amount', () => {
  for (const ruim of ['abc', NaN, Infinity, {}, '']) {
    assert.equal(normalizeTransactionPayload({ id: 'z', amount: -7, amountInAccountCurrency: ruim }).amount, -7);
  }
});

test('normalizeTransactionPayload: raw_synced_data achatado já vem invertido e não inverte de novo', () => {
  const achatado = JSON.stringify({ id: 'x', amountInAccountCurrency: 52.346, 'a.b': 1 });
  assert.equal(normalizeTransactionPayload(achatado).amount, 52.35);
  assert.equal(normalizeTransactionPayload(achatado, { type: 'CREDIT' }).amount, 52.35,
    'cartão: o valor gravado já está no sinal do razão');
  assert.equal(normalizeTransactionPayload(JSON.stringify({ id: 'w', amount: 5 })).amount, 5);
});

// ─── ID explícito da fatura no payload (`creditCardMetadata.billId`) ─────────

test('billIdOfPayload: aceita o formato achatado e o aninhado, sem inventar ausência', () => {
  assert.equal(billIdOfPayload(JSON.stringify({ 'creditCardMetadata.billId': 'bill-jun' })), 'bill-jun');
  assert.equal(billIdOfPayload(JSON.stringify({ creditCardMetadata: { billId: 'bill-jun' } })), 'bill-jun');
  assert.equal(billIdOfPayload({ creditCardMetadata: { billId: 'bill-jun' } }), 'bill-jun',
    'objeto já parseado também vale');
  assert.equal(billIdOfPayload(JSON.stringify({ creditCardMetadata: { billId: '' } })), null);
  assert.equal(billIdOfPayload(JSON.stringify({ creditCardMetadata: { billId: 42 } })), null);
  assert.equal(billIdOfPayload(JSON.stringify({ creditCardMetadata: {} })), null);
  assert.equal(billIdOfPayload(JSON.stringify({ id: 'sem-cartao' })), null);
  assert.equal(billIdOfPayload('{quebrado'), null);
  assert.equal(billIdOfPayload(null), null);
});
