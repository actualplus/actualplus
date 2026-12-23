'use strict';
// @ts-check
const { fold } = require('../lib/text.js');

// pluggy/payload.js — leitura do payload bruto que o bank sync da Pluggy grava
// em `transactions.raw_synced_data`. É a ÚNICA porta para esses campos: o
// gatilho de autotransferência (`actual/transfers.js`) e o desempate de destino
// leem daqui, e não de `JSON.parse` espalhado.
//
// Duas propriedades documentadas do formato da integração:
//
// 1. O JSON é SEMPRE ACHATADO, com chaves pontuadas literais
//    (`'paymentData.payer.routingNumberISPB'`). Zero payloads aninhados. Por
//    isso o acesso aqui é por chave literal — `d.paymentData?.payer` devolveria
//    `undefined`, e calado.
// 2. Nem toda transação tem `paymentData` (por exemplo, compra de cartão e
//    rendimento). Ausência é ausência, nunca zero.

// Categoria que a própria Pluggy atribui quando pagador e recebedor são a mesma
// pessoa. Substituiu a lista de CPF configurada à mão: os dois sinais
// selecionam o mesmo conjunto, e o CPF do titular não aparece em nenhuma outra
// categoria.
const SAME_PERSON = 'Same person transfer';

// Saque em caixa eletrônico. A Pluggy classifica como "mesma pessoa" — e é,
// literalmente: o dinheiro vai do banco para o seu bolso. Mas NÃO é
// transferência entre duas contas do orçamento, e admiti-la no pareamento
// produziria par falso. 39 no orçamento, contra 772 do caso legítimo.
const SAME_PERSON_CASH = 'Same person transfer - CASH';

/**
 * Faz o parse defensivo do `raw_synced_data`. Conteúdo ilegível é tratado como
 * ausência de payload, nunca como exceção: o campo vem de terceiro e um JSON
 * corrompido não pode derrubar o tick.
 * @param {unknown} raw
 * @returns {Record<string, any>|null}
 */
function parsePayload(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return /** @type {Record<string, any>} */ (raw);
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const d = JSON.parse(raw);
    return (d && typeof d === 'object' && !Array.isArray(d)) ? d : null;
  } catch { return null; }
}

/** Dia `YYYY-MM-DD` real, aceitando o instante ISO que a Pluggy devolve.
 * @param {unknown} value @returns {string|null} */
function isoDay(value) {
  const day = typeof value === 'string' ? value.slice(0, 10) : null;
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(day + 'T12:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

/** @param {unknown} value @returns {string|null} */
function isoMonth(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : null;
}

/**
 * Campos de parcelamento que o `raw_synced_data` não guarda de forma confiável.
 * O importador do Actual 26.10.0 descarta `purchaseDate` (o pluggy-sdk o revive
 * como `Date` e o achatamento percorre o objeto vazio) e nunca regrava o
 * payload depois da primeira importação, então fatura e status congelam. Esta
 * leitura vem da consulta direta `/v2/transactions?ids=`, com o JSON intacto.
 * @param {unknown} transaction transação da API, formato aninhado
 * @returns {InstallmentDetails|null}
 */
function installmentDetailsOf(transaction) {
  const d = parsePayload(transaction);
  const metadata = d?.creditCardMetadata;
  if (!metadata || typeof metadata !== 'object') return null;
  return {
    purchaseDate: isoDay(metadata.purchaseDate),
    billId: typeof metadata.billId === 'string' && metadata.billId ? metadata.billId : null,
    billForecastDate: isoMonth(metadata.billForecastDate),
  };
}

/** ID explícito da fatura no payload (`creditCardMetadata.billId`), no formato
 * achatado (chave pontuada) ou aninhado. É a atribuição do emissor e, quando
 * existe, prevalece sobre o mês previsto e a data do lançamento; ausência é
 * `null` — SimpleFIN, lançamento manual e dado antigo não têm.
 * @param {unknown} raw @returns {string|null} */
function billIdOfPayload(raw) {
  const d = parsePayload(raw);
  if (!d) return null;
  const billId = d['creditCardMetadata.billId'] ?? d.creditCardMetadata?.billId;
  return typeof billId === 'string' && billId ? billId : null;
}

/** Mês (`YYYY-MM`) da fatura em que a Pluggy colocou o lançamento, do
 * `creditCardMetadata.billForecastDate` do payload. É a atribuição do banco:
 * vale mais que a data do lançamento para separar ciclos, e a fatura publicada
 * continua mandando no total. Payload achatado (chave pontuada) ou aninhado;
 * ausência é `null` — SimpleFIN, lançamento manual e dado antigo não têm.
 * @param {unknown} raw @returns {string|null} */
function billForecastMonthOf(raw) {
  const d = parsePayload(raw);
  if (!d) return null;
  return isoMonth(d['creditCardMetadata.billForecastDate'] ?? d.creditCardMetadata?.billForecastDate);
}

// Crédito contratado (parcelamento da FATURA, empréstimo, rotativo) e tarifa
// também podem chegar numerados em parcelas; nenhum deles é compra parcelada.
// Só o tipo nomeado exclui: há banco que manda `OTHER` nos dois campos em
// TODA compra, inclusive com `paymentType: INSTALLMENT` — `OTHER` não diz nada.
const CONTRACTED_CREDIT = new Set(['REVOLVING_CREDIT', 'BILL_INSTALLMENT', 'LOAN']);
const NAMED_FEE = new Set(['ANNUAL_FEE', 'ATM_WITHDRAWAL_DOMESTIC', 'ATM_WITHDRAWAL_INTERNATIONAL',
  'EMERGENCY_CREDIT_EVALUATION', 'CARD_REISSUE', 'BILL_PAYMENT_FEE', 'SMS']);

/** Metadados da compra; número da parcela nunca é deduzido da nota editável.
 * `current` é a leitura direta da Pluggy e prevalece sobre o payload congelado.
 * @param {unknown} raw @param {InstallmentDetails|null} [current]
 * @returns {ImportedInstallment|null} */
function purchaseInstallmentOf(raw, current = null) {
  const d = parsePayload(raw);
  if (!d) return null;
  const get = key => d['creditCardMetadata.' + key] ?? d.creditCardMetadata?.[key];
  if (CONTRACTED_CREDIT.has(get('otherCreditsType')) || NAMED_FEE.has(get('feeType'))) return null;
  const reportedTotal = Number(get('totalInstallments'));
  const total = Number.isSafeInteger(reportedTotal) && reportedTotal >= 2 && reportedTotal <= 999 ? reportedTotal : null;
  const index = Number(get('installmentNumber'));
  const validIndex = Number.isSafeInteger(index) && index >= 1 && index <= (total || 999);
  if (!total && !(validIndex && index > 1) && get('paymentType') !== 'INSTALLMENT') return null;
  // Sem a leitura direta, `originalDate` é o `date` da Pluggy: a data da compra
  // na maioria dos bancos, mas a Pluggy pode ajustá-lo por parcela.
  const reliableDate = current?.purchaseDate || isoDay(get('purchaseDate'));
  const purchaseDate = reliableDate || isoDay(d.originalDate);
  const amount = get('totalAmount');
  const cents = Math.round(Number(amount) * 100);
  const billId = current?.billId ?? get('billId');
  return {
    number: validIndex ? index : null,
    total,
    purchaseDate,
    purchaseDateReliable: Boolean(reliableDate),
    totalAmount: (typeof amount === 'number' || (typeof amount === 'string' && amount.trim() !== ''))
      && Number.isSafeInteger(cents) && cents > 0 ? cents : null,
    billMonth: current?.billForecastDate || isoMonth(get('billForecastDate')),
    billId: typeof billId === 'string' && billId ? billId : null,
  };
}

/**
 * Normaliza a parte de identidade financeira usada pela integridade de
 * importações. O formato devolvido pelo Pluggy varia entre endpoints e entre
 * conectores; ausência continua sendo null e nunca é convertida em zero.
 *
 * ⚠️ **`opts.type` é o tipo da CONTA (`BANK`/`CREDIT`), nunca o `type` do
 * payload.** São dois campos diferentes com o mesmo nome, e confundi-los custou
 * a v2.166.1: o `type` de dentro do payload é a **direção da transação**
 * (`DEBIT`/`CREDIT`), e um fallback `opts.type || d.type` fazia todo CRÉDITO de
 * conta corrente ter o sinal invertido. Cada crédito virava uma anomalia de
 * inversão exata de sinal — a feature inteira virou ruído, e as
 * fixtures não pegaram porque nenhuma carregava `type` dentro do payload.
 *
 * Por isso **não há fallback**: quem chama declara o tipo da conta ou não recebe
 * inversão nenhuma. Conta corrente (`BANK`) não inverte; cartão inverte porque a
 * Pluggy reporta fatura com sinal oposto ao do razão.
 *
 * @param {unknown} raw
 * @param {{type?: string, credit?: boolean}} [opts] `type` = tipo da CONTA
 * @returns {{source:string, externalId:string|null, accountId:string|null,
 * effectiveDate:string|null, originalDate:string|null, amount:number|null,
 * status:string|null, installments:number|null}|null}
 */
function normalizeTransactionPayload(raw, opts = {}) {
  const d = parsePayload(raw);
  if (!d) return null;
  const pick = (...keys) => {
    for (const key of keys) {
      const value = d[key];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return null;
  };
  const inAccountCurrency = d.amountInAccountCurrency;
  const useAccountCurrency = typeof inAccountCurrency === 'number' && Number.isFinite(inAccountCurrency);
  const number = useAccountCurrency ? inAccountCurrency : pick('amount', 'value', 'transactionAmount');
  const parsed = typeof number === 'number' && Number.isFinite(number)
    ? number
    : (typeof number === 'string' && number.trim() !== '' && Number.isFinite(Number(number))
      ? Number(number) : null);
  // Mesmo arredondamento do importador (2 casas) para a comparação com o razão.
  const amount = useAccountCurrency && parsed != null ? Math.round(parsed * 100) / 100 : parsed;
  // O `raw_synced_data` achatado não tem `amount` e já traz o valor na moeda da
  // conta com o sinal do razão: inverter de novo o desfaria.
  const ledgerSigned = useAccountCurrency && d.amount == null;
  const date = pick('date', 'postedDate', 'transactionDate');
  const originalDate = pick('originalDate', 'operationDate');
  // Só `opts` decide inversão — ver o aviso no cabeçalho. `d.type` é direção da
  // transação e NÃO pode entrar aqui.
  const accountType = String(opts.type || '').toUpperCase();
  const credit = opts.credit === true || accountType === 'CREDIT_CARD' || accountType === 'CREDIT';
  return {
    source: String(d.source || 'pluggy'),
    externalId: pick('id', 'transactionId', 'financialId') == null ? null : String(pick('id', 'transactionId', 'financialId')),
    accountId: pick('accountId', 'account_id') == null ? null : String(pick('accountId', 'account_id')),
    effectiveDate: date == null ? null : String(date).slice(0, 10),
    originalDate: originalDate == null ? null : String(originalDate).slice(0, 10),
    amount: amount == null ? null : (credit && !ledgerSigned ? -amount : amount),
    status: pick('status', 'transactionStatus') == null ? null : String(pick('status', 'transactionStatus')),
    // Compra parcelada no cartão: o `date` do payload é a data da COMPRA, igual
    // nas N parcelas, enquanto o razão avança os meses de cada parcela. A
    // divergência é legítima e permanente — quem compara data precisa saber
    // disso. Chave achatada, como todo o payload da Pluggy.
    installments: Number(d['creditCardMetadata.totalInstallments']) > 1
      ? Number(d['creditCardMetadata.totalInstallments']) : null,
  };
}

/**
 * A Pluggy classificou esta transação como movimento entre contas do MESMO
 * titular? Saque (`- CASH`) é excluído de propósito — ver SAME_PERSON_CASH.
 *
 * A comparação é exata, não `startsWith`: `'Same person transfer - CASH'`
 * começa com `'Same person transfer'`, então um prefixo aceitaria justamente o
 * caso que esta função existe para recusar.
 * @param {unknown} raw  conteúdo de `transactions.raw_synced_data`
 * @returns {boolean}
 */
function isSelfTransferPayload(raw) {
  const d = parsePayload(raw);
  if (!d) return false;
  return String(d.category || '') === SAME_PERSON;
}

/**
 * Saque em ATM segundo a Pluggy. Exposto porque é um estado distinto de "não é
 * autotransferência" — quem loga o motivo de um candidato ter sido recusado
 * precisa dizer qual dos dois foi.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isCashWithdrawalPayload(raw) {
  const d = parsePayload(raw);
  if (!d) return false;
  return String(d.category || '') === SAME_PERSON_CASH;
}

/** Minúsculas e sem acento, para comparar descrições de bancos diferentes.
 * @param {unknown} value @returns {string} */
function plainText(value) {
  return fold(value);
}

/**
 * Débito na CONTA CORRENTE que quita (ou antecipa) a fatura do cartão da mesma
 * instituição. Nada no payload aponta para o cartão (`receiver` vem nulo):
 * os sinais são o tipo da operação, o sentido e a descrição.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isInvoicePaymentDebitPayload(raw) {
  const d = parsePayload(raw);
  if (!d) return false;
  return d.operationType === 'OPERACAO_CREDITO' && d.type === 'DEBIT'
    && plainText(d.description).includes('pagamento de fatura');
}

/**
 * Crédito "Pagamento recebido" na CONTA DO CARTÃO: o outro lado do pagamento de
 * fatura feito a partir da conta corrente.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isInvoicePaymentCreditPayload(raw) {
  const d = parsePayload(raw);
  if (!d) return false;
  return d.operationType === 'PAGAMENTO_FATURA' || d.category === 'Credit card payment'
    || isBoletoCreditPayload(raw);
}

/**
 * Crédito no cartão de uma fatura paga por BOLETO: categoria `Transfer - Bank
 * Slip` e descrição "[AUT.] PGTO.[BOLETO REGISTRADO]" (a Pluggy a trunca). Aceita
 * qualquer `status`: o PENDING nunca é confirmado, a confirmação vem como outro
 * registro. A pontuação e o espaçamento da descrição variam entre lançamentos.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isBoletoCreditPayload(raw) {
  const d = parsePayload(raw);
  if (!d || d.category !== 'Transfer - Bank Slip') return false;
  const words = plainText(d.description).replace(/[^a-z0-9]+/g, ' ');
  return /(^| )pgto( |$)/.test(words);
}

/**
 * Débito em boleto na CONTA CORRENTE. Sozinho não identifica pagamento de
 * fatura (escola, moradia e financiamento têm a mesma forma): só vale com o
 * crédito correspondente no cartão. A `category` da Pluggy oscila e não conta.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isBoletoDebitPayload(raw) {
  const d = parsePayload(raw);
  if (!d) return false;
  return d.operationType === 'BOLETO' && d.type === 'DEBIT';
}

/** Descrição de exibição ou, com `original`, o texto usado na nota do importador.
 * @param {unknown} raw @param {{original?: boolean}} [options] @returns {string|null} */
function descriptionOf(raw, { original = false } = {}) {
  const d = parsePayload(raw);
  const description = original ? d?.descriptionRaw || d?.description : d?.description;
  return typeof description === 'string' && description !== '' ? description : null;
}

/** Rótulo com que a Pluggy marca a linha que ABRE a fatura do cartão. */
const INVOICE_OPENING = 'SALDO INICIAL';

/**
 * Linha de abertura de fatura: a Pluggy começa cada fatura com um débito que
 * repete o total da anterior (`description` "TOTAL DA FATURA ANTERIOR"). Num
 * extrato de fatura ela fecha a soma; num razão de saldo corrente conta de novo
 * compras já lançadas uma a uma.
 *
 * O gatilho é o campo semântico `creditCardMetadata.feeTypeAdditionalInfo`, não a
 * `description`, que é texto de exibição e varia por emissor.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isInvoiceOpeningPayload(raw) {
  const d = parsePayload(raw);
  if (!d) return false;
  return String(d['creditCardMetadata.feeTypeAdditionalInfo'] || '') === INVOICE_OPENING;
}

/**
 * Categoria que a Pluggy atribuiu à transação, crua (`'Interests charged'`), ou
 * `null` sem payload ou sem categoria. Quem decide o que ela significa é o
 * consumidor, sempre por igualdade EXATA — a taxonomia tem prefixos que
 * enganam (`Same person transfer - CASH`) e categorias largas que misturam
 * coisas diferentes (`Taxes` cobre IPTU, IR e parcela de financiamento).
 * @param {unknown} raw
 * @returns {string|null}
 */
function pluggyCategoryOf(raw) {
  const d = parsePayload(raw);
  if (!d || typeof d.category !== 'string' || d.category === '') return null;
  return d.category;
}

/**
 * Dados da CONTRAPARTE da transação — quem está do outro lado do Pix/TED.
 *
 * Qual lado do payload responder depende do SINAL da transação, e é o detalhe
 * fácil de errar: num crédito a contraparte é o `payer` (o dinheiro veio de
 * lá); num débito é o `receiver`. Ler sempre o mesmo lado apontaria para a
 * própria conta em metade dos casos.
 *
 * A cobertura é parcial (ISPB na minoria das autotransferências, número de
 * conta um pouco mais). Portanto isto é DESEMPATE, nunca chave
 * primária — ausência é o caso comum, não a exceção.
 *
 * @param {unknown} raw
 * @param {number} amount  sinal da transação no razão (negativo = débito)
 * @returns {{ispb: string|null, accountNumber: string|null, branchNumber: string|null,
 *            document: string|null, name: string|null}}
 */
function counterpartyOf(raw, amount) {
  const d = parsePayload(raw);
  const none = { ispb: null, accountNumber: null, branchNumber: null, document: null, name: null };
  if (!d) return none;

  const side = amount > 0 ? 'payer' : 'receiver';
  const get = (/** @type {string} */ field) => {
    const v = d[`paymentData.${side}.${field}`];
    return (v === undefined || v === null || v === '') ? null : String(v);
  };

  return {
    ispb: get('routingNumberISPB'),
    accountNumber: get('accountNumber'),
    branchNumber: get('branchNumber'),
    document: get('documentNumber.value'),
    name: get('name'),
  };
}

/** Operação de cartão no débito de conta bancária do Open Finance.
 * @param {unknown} raw @returns {boolean} */
function isCardDebitPayload(raw) {
  const d = parsePayload(raw);
  return d?.operationType === 'CARTAO' && d.type === 'DEBIT';
}

module.exports = {
  isCardDebitPayload,
  SAME_PERSON,
  SAME_PERSON_CASH,
  parsePayload,
  normalizeTransactionPayload,
  purchaseInstallmentOf,
  installmentDetailsOf,
  billForecastMonthOf,
  billIdOfPayload,
  isSelfTransferPayload,
  isCashWithdrawalPayload,
  isInvoiceOpeningPayload,
  isInvoicePaymentDebitPayload,
  isInvoicePaymentCreditPayload, isBoletoCreditPayload, isBoletoDebitPayload,
  descriptionOf,
  pluggyCategoryOf,
  counterpartyOf,
};
