'use strict';
const { writeParameters } = require('./_setup');

const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const RELOAD_MODULES = [
  '../config/config.js', '../actual/sdk.js', '../actual/db.js', '../actual/transfers.js',
  '../lib/utils.js', '../lib/state.js', '../lib/gates.js', '../lib/locks.js',
];

// A conta de investimento não participa de nenhum par: está aqui porque o
// validador exige uma, e com a configuração inválida o SDK não inicializa.
const CONTAS_PADRAO = [
  { id: 'acc1', rotulo: 'Corrente',  papel: 'corrente' },
  { id: 'acc2', rotulo: 'Economias', papel: 'reserva' },
  { id: 'acc9', rotulo: 'Corretora', papel: 'investimento' },
];

// Carrega actual/transfers.js com um mock de @actual-app/api e configuração
// isolada (contas e documentos por teste). Mesmo padrão de loadSdkWithMockApi
// em tests/actual-sdk.test.js.
//
// As contas e os documentos vêm do parameters.json em disco, não de env var: é
// de lá que a config passou a ler, e os RELOAD_MODULES abaixo derrubam config.js
// do require cache justamente para que a releitura pegue o arquivo novo.
// AB_DATA_DIR continua env var — é uma das 9 de bootstrap.
function loadTransfersWithMockApi(mockApi, paramOverrides = {}) {
  const tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-transfers-'));
  const dataDir = path.join(tmpDir, 'actual-budget');
  fs.mkdirSync(dataDir, { recursive: true });

  const prevEnv = { AB_DATA_DIR: process.env.AB_DATA_DIR };
  process.env.AB_DATA_DIR = dataDir;

  writeParameters({
    contas: paramOverrides.contas || CONTAS_PADRAO,
    autotransferencia: {
      documentos: paramOverrides.documentos ?? ['111.111.111-11'],
      modo: 'off',
    },
  });

  for (const mod of RELOAD_MODULES) { try { delete require.cache[require.resolve(mod)]; } catch {} }

  const apiPath = require.resolve('@actual-app/api');
  const base = {
    init: async () => {}, downloadBudget: async () => {},
    shutdown: async () => {}, getBudgets: async () => [],
  };
  /** @type {any} */
  const cacheEntry = { exports: { ...base, ...mockApi } };
  require.cache[apiPath] = cacheEntry;

  const transfers = require('../actual/transfers.js');
  return { transfers, apiPath, tmpDir, prevEnv };
}

function cleanup({ apiPath, tmpDir, prevEnv }) {
  try { delete require.cache[apiPath]; } catch {}
  for (const mod of RELOAD_MODULES) { try { delete require.cache[require.resolve(mod)]; } catch {} }
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  writeParameters();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// Payload da Pluggy no formato REAL: JSON achatado, com chaves pontuadas
// literais (`'paymentData.receiver.routingNumberISPB'`). Uma fixture aninhada
// passaria verde sobre um leitor que não funciona com o payload esperado.
function payload(extra = {}) {
  return JSON.stringify({
    category: 'Same person transfer',
    'paymentData.payer.documentNumber.value': '111.111.111-11',
    'paymentData.receiver.documentNumber.value': '111.111.111-11',
    ...extra,
  });
}

// Autotransferência sem informação de contraparte.
const SELF = payload();

// Saque em ATM. A Pluggy também chama de "mesma pessoa", e é — mas não é
// transferência entre duas contas do orçamento.
const CASH = JSON.stringify({ category: 'Same person transfer - CASH' });

function txnsByAccount(map) {
  return async acctId => map[acctId] || [];
}

// _applyPair agora lê getTransactions duas vezes por conta do débito: a
// descoberta de candidatos (_fetchCandidates) e a releitura pós-update que
// decide se o delete é seguro (_fetchTransferredId). Cada entrada do mapa é uma
// FILA de respostas por conta — a última é reusada se a fila acabar, então
// contas que só participam da descoberta (nunca relidas) podem ter um array de
// tamanho 1.
function txnsSequence(map) {
  const calls = {};
  return async acctId => {
    const queue = map[acctId] || [[]];
    const i = calls[acctId] ?? 0;
    calls[acctId] = Math.min(i + 1, queue.length - 1);
    return queue[i];
  };
}

function mockPayees() {
  return [
    { id: 'payee-acc1', name: 'Corrente',  transfer_acct: 'acc1' },
    { id: 'payee-acc2', name: 'Economias', transfer_acct: 'acc2' },
    { id: 'payee-acc3', name: 'Cartão',    transfer_acct: 'acc3' },
  ];
}

// --- gatilho: quem é candidato ---

test('linkSelfTransfers: sem contas configuradas → no-op sem carregar SDK', async () => {
  let called = false;
  const ctx = loadTransfersWithMockApi({
    getTransactions: async () => { called = true; return []; },
  }, { contas: [] });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.deepEqual(res, {
    linked: [], skipped: [], outOfPerimeter: [], duplicates: [], replaced: [], errors: [], dryRun: false,
  });
  assert.equal(called, false);
  cleanup(ctx);
});

// A lista de documentos deixou de ser o gatilho na troca para a categoria da
// Pluggy. Este teste trava que ela não voltou a mandar por uma porta lateral:
// sem documento nenhum configurado, o par legítimo continua sendo vinculado.
test('linkSelfTransfers: documentos vazios não impedem o vínculo — o gatilho é o payload', async () => {
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsSequence({
      acc1: [
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: 'nova-ponta' }],
      ],
      acc2: [[{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }]],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async () => ({}),
    deleteTransaction: async () => {},
    sync: async () => {},
  }, { documentos: [] });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 1);
  cleanup(ctx);
});

// Transação sem payload da Pluggy (lançamento manual, importação por arquivo)
// nunca é candidata. Antes o gatilho era o CPF no texto importado, que um
// lançamento manual pode ter; agora exige o payload do bank sync.
test('linkSelfTransfers: transação sem payload não é candidata', async () => {
  let getPayeesCalled = false;
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: null }],
      acc2: [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: null }],
    }),
    getPayees: async () => { getPayeesCalled = true; return mockPayees(); },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 0);
  assert.deepEqual(res.skipped, []);
  assert.equal(getPayeesCalled, false);
  cleanup(ctx);
});

// A armadilha do prefixo: 'Same person transfer - CASH' COMEÇA com
// 'Same person transfer'. Um `startsWith` no lugar da igualdade aceitaria o
// saque, e um saque casado com um débito de mesmo valor viraria par falso.
test('linkSelfTransfers: saque em ATM (- CASH) não é autotransferência', async () => {
  let getPayeesCalled = false;
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: CASH }],
      acc2: [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: CASH }],
    }),
    getPayees: async () => { getPayeesCalled = true; return mockPayees(); },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 0, 'saque nunca pode virar transferência entre contas');
  assert.deepEqual(res.skipped, []);
  assert.equal(getPayeesCalled, false);
  cleanup(ctx);
});

// --- fora do perímetro (Wise & cia) ---

// A contraparte tem ISPB, e ele não é de nenhuma conta do orçamento: o dinheiro
// saiu daqui. Distinto de "a contraparte ainda não importou", que continua em
// `skipped` — os dois estavam misturados, e 66 das 71 órfãs de jan–jul/2026
// eram deste caso.
test('linkSelfTransfers: sem par e com ISPB desconhecido → fora do perímetro, não skipped', async () => {
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{
        id: 'd1', amount: -1621297, date: '2026-07-10', transfer_id: null,
        raw_synced_data: payload({
          'paymentData.receiver.routingNumberISPB': '59588111',
          'paymentData.receiver.name': 'CAMBIO HORIZONTE',
        }),
      }],
      acc2: [],
    }),
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.deepEqual(res.skipped, [], 'não pode ficar no balde genérico');
  assert.deepEqual(res.outOfPerimeter, [{
    id: 'd1', account: 'Corrente', date: '2026-07-10', amount: 1621297,
    ispb: '59588111', counterpartyName: 'CAMBIO HORIZONTE',
  }]);
  cleanup(ctx);
});

// Sem ISPB não dá para afirmar que saiu do perímetro — pode ser só a
// contraparte que ainda não importou. O caso comum (301 das 552 sem ISPB) não
// pode ser reclassificado como fuga de dinheiro.
test('linkSelfTransfers: sem par e sem ISPB continua em skipped, não vira fora do perímetro', async () => {
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
      acc2: [],
    }),
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.deepEqual(res.outOfPerimeter, []);
  assert.deepEqual(res.skipped, [{ id: 'd1', reason: 'sem par encontrado na janela' }]);
  cleanup(ctx);
});

// --- normalização + pareamento: match único ---

test('linkSelfTransfers: match único vincula (update payee → delete duplicata → sync)', async () => {
  const updates = [];
  const deletes = [];
  let syncCalls = 0;

  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsSequence({
      acc1: [
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
        // Releitura pós-update: Actual criou ponta NOVA ('novo-santander'),
        // diferente de 'c1' — delete da duplicata é seguro.
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: 'novo-santander' }],
      ],
      acc2: [
        [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
      ],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); return { id, transfer_id: 'new1' }; },
    deleteTransaction: async id => { deletes.push(id); },
    sync: async () => { syncCalls++; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.deepEqual(res.linked, [{
    debitId: 'd1', creditId: 'c1', account: 'Corrente', transferAccount: 'Economias',
    amount: 50000, date: '2026-07-10',
  }]);
  assert.equal(res.errors.length, 0);
  assert.deepEqual(updates, [{ id: 'd1', fields: { payee: 'payee-acc2', notes: 'Transferência entre contas' } }]);
  assert.deepEqual(deletes, ['c1']);
  assert.equal(syncCalls, 1);
  cleanup(ctx);
});

// --- pareamento: zero matches ---

test('linkSelfTransfers: sem crédito correspondente → fica em skipped, nada é gravado', async () => {
  let getPayeesCalled = false;
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
      acc2: [],
    }),
    getPayees: async () => { getPayeesCalled = true; return mockPayees(); },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 0);
  assert.deepEqual(res.skipped, [{ id: 'd1', reason: 'sem par encontrado na janela' }]);
  assert.equal(getPayeesCalled, false, 'SDK de escrita não deve ser tocado sem par confirmado');
  cleanup(ctx);
});

// --- pareamento: múltiplos matches (ambíguo) ---

test('linkSelfTransfers: mais de um crédito compatível → ambíguo, nenhum vinculado', async () => {
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
      acc2: [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
      acc3: [{ id: 'c2', amount: 50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
    }),
  }, { contas: [...CONTAS_PADRAO, { id: 'acc3', rotulo: 'Cartão', papel: 'cartao' }] });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 0);
  assert.deepEqual(res.skipped, [{ id: 'd1', reason: '2 candidatos ambíguos, nenhum vinculado' }]);
  cleanup(ctx);
});

// --- borda da janela de ±2 dias ---

test('linkSelfTransfers: aceita 2 dias de diferença, rejeita 3', async () => {
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsSequence({
      acc1: [
        [
          { id: 'd1', amount: -1000, date: '2026-07-01', transfer_id: null, raw_synced_data: SELF },
          { id: 'd2', amount: -2000, date: '2026-07-01', transfer_id: null, raw_synced_data: SELF },
        ],
        // Releitura pós-update: só d1 forma par e chega a ser atualizado.
        [{ id: 'd1', amount: -1000, date: '2026-07-01', transfer_id: 'novo-c1' }],
      ],
      acc2: [
        [
          { id: 'c1', amount: 1000, date: '2026-07-03', transfer_id: null, raw_synced_data: SELF }, // +2 dias
          { id: 'c2', amount: 2000, date: '2026-07-04', transfer_id: null, raw_synced_data: SELF }, // +3 dias
        ],
      ],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async (id) => ({ id }),
    deleteTransaction: async () => {},
    sync: async () => {},
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 1);
  assert.equal(res.linked[0].debitId, 'd1');
  assert.ok(res.skipped.some(s => s.id === 'd2' && s.reason === 'sem par encontrado na janela'));
  cleanup(ctx);
});

// --- mesma conta não pareia ---

test('linkSelfTransfers: débito e crédito na mesma conta não pareiam', async () => {
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [
        { id: 'd1', amount: -1000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF },
        { id: 'c1', amount: 1000,  date: '2026-07-10', transfer_id: null, raw_synced_data: SELF },
      ],
      acc2: [],
    }),
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 0);
  assert.deepEqual(res.skipped, [{ id: 'd1', reason: 'sem par encontrado na janela' }]);
  cleanup(ctx);
});

// --- falha parcial: delete da duplicata falha ---

test('linkSelfTransfers: falha ao apagar duplicata vai para errors, mas linked e sync já aconteceram', async () => {
  let syncCalls = 0;
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsSequence({
      acc1: [
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: 'novo-c1' }],
      ],
      acc2: [
        [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
      ],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async id => ({ id, transfer_id: 'new1' }),
    deleteTransaction: async () => { throw new Error('boom'); },
    sync: async () => { syncCalls++; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 1);
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].msg, /duplicata original \(c1\) não removida/);
  assert.match(res.errors[0].msg, /boom/);
  assert.equal(syncCalls, 1, 'a ponta que deu certo ainda deve ser sincronizada');
  cleanup(ctx);
});

// --- falha no update: par inteiro é abortado, delete nunca é chamado ---

test('linkSelfTransfers: falha ao vincular payee → skipped, delete não é chamado, sem sync', async () => {
  let deleteCalls = 0;
  let syncCalls = 0;
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
      acc2: [{ id: 'c1', amount: 50000,  date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async () => { throw new Error('nope'); },
    deleteTransaction: async () => { deleteCalls++; },
    sync: async () => { syncCalls++; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 0);
  assert.equal(res.skipped.length, 1);
  assert.match(res.skipped[0].reason, /erro ao vincular.*nope/);
  assert.equal(deleteCalls, 0);
  assert.equal(syncCalls, 0);
  cleanup(ctx);
});

// --- Actual casa com o próprio candidato que a gente ia apagar ---
// Regressão observada em fixture sintético 05/08: o Actual, ao processar o updateTransaction com payee
// de transferência, às vezes casa internamente com uma transação já existente na
// conta destino em vez de criar uma ponta nova. Quando o candidato casado É a
// duplicata que _pairCandidates escolheu apagar, apagar destrói o par que acabou
// de se formar — a transferência de R$100 (Conta Corrente A→Conta C) ficou com o crédito
// apagado e o débito órfão. O fix: só apaga quando transferred_id aponta para
// algo DIFERENTE de credit.id.

test('linkSelfTransfers: Actual casa com o próprio credit.id → NÃO apaga (par já está completo)', async () => {
  const deletes = [];
  let syncCalls = 0;

  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsSequence({
      acc1: [
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
        // Releitura: Actual vinculou 'd1' diretamente a 'c1' — a MESMA
        // transação que a gente ia apagar como duplicata.
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: 'c1' }],
      ],
      acc2: [
        [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
      ],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async id => ({ id, transfer_id: 'c1' }),
    deleteTransaction: async id => { deletes.push(id); },
    sync: async () => { syncCalls++; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 1, 'o par é reportado como vinculado — é um sucesso, não uma falha');
  assert.equal(res.errors.length, 0);
  assert.deepEqual(deletes, [], 'credit.id NÃO pode ser apagado — já é a ponta do par');
  assert.equal(syncCalls, 1);
  cleanup(ctx);
});

// --- releitura não confirma vínculo nenhum ---

test('linkSelfTransfers: transferred_id vazio após update → NÃO apaga, registra em errors', async () => {
  const deletes = [];
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsSequence({
      acc1: [
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
        // Releitura: update "funcionou" (não lançou) mas nada foi vinculado.
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null }],
      ],
      acc2: [
        [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
      ],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async id => ({ id }),
    deleteTransaction: async id => { deletes.push(id); },
    sync: async () => {},
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 1);
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].msg, /não confirmado.*transferred_id vazio.*duplicata \(c1\) mantida/);
  assert.deepEqual(deletes, []);
  cleanup(ctx);
});

// Causa raiz medida em reprodução: `await updateTransaction`
// resolve ANTES de a mutação ser aplicada. Em ~20ms o orçamento ainda não
// mudou; o `transfer_id` só aparece ~230ms depois. A releitura única lia nesse
// intervalo, via vazio, mantinha a duplicata e alertava erro — e o vínculo se
// completava sozinho depois. A confirmação agora espera a condição.
test('linkSelfTransfers: transfer_id aparece só na releitura seguinte → confirma e apaga a duplicata no mesmo tick', async () => {
  const deletes = [];
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsSequence({
      acc1: [
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null }],
        [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: 'nova-ponta' }],
      ],
      acc2: [
        [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
      ],
    }),
    getPayees: async () => mockPayees(),
    updateTransaction: async () => ({}),
    deleteTransaction: async id => { deletes.push(id); },
    sync: async () => {},
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 1);
  assert.equal(res.errors.length, 0, 'a espera por condição evita o falso "não confirmado"');
  assert.deepEqual(deletes, ['c1'], 'a duplicata importada é apagada no MESMO tick');
  cleanup(ctx);
});

// --- releitura falha ---

test('linkSelfTransfers: releitura pós-update lança erro → NÃO apaga, registra em errors', async () => {
  const deletes = [];
  let calls = 0;
  const ctx = loadTransfersWithMockApi({
    getTransactions: async (acctId) => {
      if (acctId === 'acc1') {
        calls++;
        if (calls === 1) return [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }];
        throw new Error('timeout de rede');
      }
      if (acctId !== 'acc2') return [];
      return [{ id: 'c1', amount: 50000, date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }];
    },
    getPayees: async () => mockPayees(),
    updateTransaction: async id => ({ id }),
    deleteTransaction: async id => { deletes.push(id); },
    sync: async () => {},
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false });

  assert.equal(res.linked.length, 1);
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].msg, /não confirmado \(releitura falhou\).*duplicata \(c1\) mantida.*timeout de rede/);
  assert.deepEqual(deletes, []);
  cleanup(ctx);
});

// --- dry-run ---

test('linkSelfTransfers: dry-run não escreve nada, mas reporta o par que seria vinculado', async () => {
  let writeTouched = false;
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -50000, date: '2026-07-10', transfer_id: null, raw_synced_data: SELF }],
      acc2: [{ id: 'c1', amount: 50000,  date: '2026-07-11', transfer_id: null, raw_synced_data: SELF }],
    }),
    getPayees: async () => { writeTouched = true; return mockPayees(); },
    updateTransaction: async () => { writeTouched = true; return {}; },
    deleteTransaction: async () => { writeTouched = true; },
    sync: async () => { writeTouched = true; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true });

  assert.equal(res.dryRun, true);
  assert.deepEqual(res.linked, [{
    debitId: 'd1', creditId: 'c1', account: 'Corrente', transferAccount: 'Economias',
    amount: 50000, date: '2026-07-10',
  }]);
  assert.equal(writeTouched, false);
  cleanup(ctx);
});

// --- pagamento de fatura: conta corrente → cartão da mesma conexão ---

const CONTAS_FATURA = [
  ...CONTAS_PADRAO,
  { id: 'acc3', rotulo: 'Cartão',   papel: 'cartao' },
  { id: 'acc4', rotulo: 'Cartão B', papel: 'cartao' },
];
const CONEXOES = { acc1: 'item-a', acc3: 'item-a', acc4: 'item-b' };
const resolveConnection = async accountId => CONEXOES[accountId] ?? null;

const FATURA_DEBITO = JSON.stringify({
  description: 'Pagamento de fatura Cartão de crédito', category: 'Transfers',
  operationType: 'OPERACAO_CREDITO', type: 'DEBIT',
});
const FATURA_CREDITO = JSON.stringify({
  description: 'Pagamento recebido', category: 'Credit card payment',
  operationType: 'PAGAMENTO_FATURA', type: 'CREDIT',
});

function faturaDebito(extra = {}) {
  return { id: 'd1', amount: -123400, date: '2026-07-10', transfer_id: null, raw_synced_data: FATURA_DEBITO, ...extra };
}
function faturaCredito(extra = {}) {
  return { id: 'c1', amount: 123400, date: '2026-07-11', transfer_id: null, raw_synced_data: FATURA_CREDITO, ...extra };
}

function loadFatura(txns, extra = {}) {
  return loadTransfersWithMockApi({
    getTransactions: txnsSequence(txns),
    getPayees: async () => mockPayees(),
    updateTransaction: async () => ({}),
    deleteTransaction: async () => {},
    sync: async () => {},
    ...extra,
  }, { contas: CONTAS_FATURA });
}

test('fatura: cartão de outra instituição não é pareado', async () => {
  const ctx = loadFatura({
    acc1: [[faturaDebito()]],
    acc4: [[faturaCredito()]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.linked, []);
  assert.equal(res.skipped.length, 1);
  cleanup(ctx);
});

test('fatura: dois créditos de mesmo valor na janela → ambíguo, nada vinculado', async () => {
  const ctx = loadFatura({
    acc1: [[faturaDebito()]],
    acc3: [[faturaCredito(), faturaCredito({ id: 'c2', date: '2026-07-10' })]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });
  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });

  assert.deepEqual(res.linked, []);
  assert.deepEqual(listed.find(item => item.id === 'd1')?.reason, 'ambíguo');
  cleanup(ctx);
});

test('fatura: dois débitos de mesmo valor para um crédito → ambíguo, nada vinculado', async () => {
  const ctx = loadFatura({
    acc1: [[faturaDebito(), faturaDebito({ id: 'd2' })]],
    acc3: [[faturaCredito()]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.linked, []);
  cleanup(ctx);
});

test('fatura: débito sem crédito não cria contrapartida e aparece como pendência', async () => {
  let writes = 0;
  const ctx = loadFatura({ acc1: [[faturaDebito()]] }, {
    updateTransaction: async () => { writes++; return {}; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });
  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });

  assert.deepEqual(res.linked, []);
  assert.equal(writes, 0);
  assert.deepEqual(listed, [{
    id: 'd1', date: '2026-07-10', account: 'Corrente', amount: -123400,
    description: 'Pagamento de fatura Cartão de crédito', pluggyCategory: 'Transfers', reason: 'sem par',
  }]);
  cleanup(ctx);
});

test('fatura: conexão não identificada não vincula', async () => {
  const ctx = loadFatura({ acc1: [[faturaDebito()]], acc3: [[faturaCredito()]] });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection: async () => null });

  assert.deepEqual(res.linked, []);
  cleanup(ctx);
});

// --- lançamento já categorizado pelo usuário não é pendência ---

test('categorizada: autotransferência com categoria fica fora da lista e do vínculo', async () => {
  let getPayeesCalled = false;
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -200000, date: '2026-07-10', transfer_id: null, category: 'cat-remessa', raw_synced_data: SELF }],
    }),
    getPayees: async () => { getPayeesCalled = true; return mockPayees(); },
  });

  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection: async () => null });
  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true });

  assert.deepEqual(listed, []);
  assert.deepEqual(res.linked, []);
  assert.deepEqual(res.skipped, []);
  assert.equal(getPayeesCalled, false);
  cleanup(ctx);
});

test('categorizada: o mesmo lançamento sem categoria continua pendente', async () => {
  const ctx = loadTransfersWithMockApi({
    getTransactions: txnsByAccount({
      acc1: [{ id: 'd1', amount: -200000, date: '2026-07-10', transfer_id: null, category: null, raw_synced_data: SELF }],
    }),
    getPayees: async () => mockPayees(),
  });

  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection: async () => null });

  assert.deepEqual(listed.map(item => item.id), ['d1']);
  cleanup(ctx);
});

test('categorizada: débito e crédito de fatura com categoria não são candidatos', async () => {
  const ctx = loadFatura({
    acc1: [[faturaDebito({ category: 'cat-x' })]],
    acc3: [[faturaCredito({ category: 'cat-y' })]],
  });

  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });
  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(listed, []);
  assert.deepEqual(res.linked, []);
  cleanup(ctx);
});

// --- pagamento de fatura por boleto: conta corrente → cartão da mesma conexão ---
// Fixtures anonimizadas do dado cru da Pluggy (abr–nov/2026, corrente e cartão da mesma conexão).

const BOLETO_DEBITO = category => JSON.stringify({
  description: 'PAGAMENTO DE BOLETO', category, operationType: 'BOLETO', type: 'DEBIT', status: 'POSTED',
});
const BOLETO_PENDING = description => JSON.stringify({
  description, category: 'Transfer - Bank Slip', operationType: 'OUTROS', type: 'CREDIT', status: 'PENDING',
});
const RECEBIDO = JSON.stringify({
  description: 'Pagamento recebido', category: 'Credit card payment',
  operationType: 'PAGAMENTO_FATURA', type: 'CREDIT', status: 'POSTED',
});
const BOLETO_POSTED = JSON.stringify({
  description: 'PGTO.BOLETO REGISTRADO', category: 'Transfer - Bank Slip',
  operationType: 'PAGAMENTO', type: 'CREDIT', status: 'POSTED',
});

function deb(id, amount, date, category = 'Transfer - Bank Slip', extra = {}) {
  return { id, amount: -amount, date, transfer_id: null, raw_synced_data: BOLETO_DEBITO(category), ...extra };
}
function cred(id, amount, date, raw, extra = {}) {
  return { id, amount, date, transfer_id: null, raw_synced_data: raw, ...extra };
}

// Os 7 pagamentos reais: [cartão, valor em centavos, créditos no cartão, débito na corrente].
/** @type {Array<[string, number, string[], [string, string]]>} */
const PAGAMENTOS_BOLETO = [
  ['2026-04-24', 4679, [BOLETO_PENDING('PGTO.BOLETO'), RECEBIDO], ['2026-04-24', 'Investments']],
  ['2026-07-27', 290, [BOLETO_PENDING('AUT. PGTO.')], ['2026-07-27', 'Investments']],
  ['2026-08-20', 10339, [BOLETO_PENDING('PGTO.BOLETO'), BOLETO_PENDING('AUT. PGTO.'), RECEBIDO],
    ['2026-08-20', 'Transfer - Bank Slip']],
  ['2026-08-25', 10339, [BOLETO_PENDING('PGTO.BOLETO'), RECEBIDO, BOLETO_POSTED],
    ['2026-08-26', 'Transfer - Bank Slip']],
  ['2026-09-25', 5692, [BOLETO_PENDING('AUT. PGTO.'), BOLETO_PENDING('PGTO.BOLETO'), RECEBIDO],
    ['2026-09-25', 'Transfer - Bank Slip']],
  ['2026-10-22', 10339, [BOLETO_PENDING('AUT. PGTO.'), RECEBIDO], ['2026-10-23', 'Transfer - Bank Slip']],
  ['2026-11-25', 10339, [BOLETO_PENDING('AUT. PGTO.')], ['2026-11-25', 'Transfer - Bank Slip']],
];

/** @param {[string, number, string[], [string, string]]} pagamento */
function ledgerDoPagamento([cardDate, amount, raws, [debDate, debCategory]]) {
  return {
    acc1: [[deb('d', amount, debDate, debCategory)],
      [deb('d', amount, debDate, debCategory, { transfer_id: 'nova-ponta' })]],
    acc3: [raws.map((raw, i) => cred(`c${i}`, amount, cardDate, raw))],
  };
}

const temPosted = raws => raws.some(raw => raw === RECEBIDO || raw === BOLETO_POSTED);

for (const pagamento of PAGAMENTOS_BOLETO.filter(p => !temPosted(p[2]))) {
  test(`boleto: pagamento de ${pagamento[0]} só com PENDING — vínculo provisório, duplicata original apagada`, async () => {
    const deleted = [];
    const ctx = loadFatura(ledgerDoPagamento(pagamento), { deleteTransaction: async id => { deleted.push(id); } });

    const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

    assert.equal(res.linked.length, 1);
    assert.equal(res.linked[0].debitId, 'd');
    assert.equal(res.duplicates.length, pagamento[2].length - 1);
    const listed = res.duplicates.map(d => d.id);
    assert.ok(listed.every(id => !deleted.includes(id)), 'duplicata listada nunca é apagada');
    assert.deepEqual(deleted, [res.linked[0].creditId], 'só a ponta original do par some, como antes');
    cleanup(ctx);
  });
}

for (const pagamento of PAGAMENTOS_BOLETO.filter(p => temPosted(p[2]))) {
  test(`boleto: pagamento de ${pagamento[0]} com POSTED — liga ao POSTED importado e preserva o payload`, async () => {
    const [cardDate, amount, raws, [debDate, debCategory]] = pagamento;
    const ledger = realActual({
      acc1: [deb('d', amount, debDate, debCategory)],
      acc3: raws.map((raw, i) => cred(`c${i}`, amount, cardDate, raw)),
    });
    const ctx = loadFatura({}, ledger.sdk);

    const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

    assert.equal(res.linked.length, 1);
    const creditId = res.linked[0].creditId;
    assert.ok([RECEBIDO, BOLETO_POSTED].includes(ledger.rows.get(creditId).raw_synced_data));
    assert.equal(ledger.rows.get(creditId).transfer_id, 'd');
    assert.equal(ledger.rows.get('d').transfer_id, creditId);
    assert.deepEqual([ledger.log.updates, ledger.log.created], [[], []]);
    assert.equal(ledger.log.deletes.includes(creditId), false);
    const left = res.duplicates.map(d => d.id);
    const todos = raws.map((_, i) => `c${i}`).sort();
    assert.deepEqual([creditId, ...left, ...ledger.log.deletes].sort(), todos, 'cada crédito: ligado, removido ou listado');
    assert.deepEqual(res.errors, []);
    cleanup(ctx);
  });
}

test('boleto: o crédito POSTED continua; o PENDING é listado como duplicata', async () => {
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-10-23')]],
    acc3: [[cred('c2', 10339, '2026-10-22', RECEBIDO), cred('c1', 10339, '2026-10-22', BOLETO_PENDING('AUT. PGTO.'))]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.equal(res.linked[0].creditId, 'c2');
  assert.deepEqual(res.duplicates.map(d => d.id), ['c1']);
  cleanup(ctx);
});

test('boleto: 20/08 e 25/08 de mesmo valor — cada débito liga ao POSTED mais próximo e o PENDING dele é removido', async () => {
  const ledger = realActual({
    acc1: [deb('d1', 10339, '2026-08-21'), deb('d2', 10339, '2026-08-26')],
    acc3: [
      cred('a1', 10339, '2026-08-20', BOLETO_PENDING('PGTO.BOLETO')), cred('a2', 10339, '2026-08-20', RECEBIDO),
      cred('b1', 10339, '2026-08-25', BOLETO_PENDING('PGTO.BOLETO')), cred('b2', 10339, '2026-08-25', RECEBIDO),
    ],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]).sort(), [['d1', 'a2'], ['d2', 'b2']]);
  assert.deepEqual(ledger.log.deletes.sort(), ['a1', 'b1']);
  assert.deepEqual(res.duplicates, []);
  cleanup(ctx);
});
test('boleto: componente grande (8 débitos, 16 créditos) termina rápido e não lista duplicata', async () => {
  const debitos = Array.from({ length: 8 }, (_, i) => deb(`d${i}`, 10339, '2026-08-20'));
  const creditos = Array.from({ length: 16 }, (_, i) => cred(`c${i}`, 10339, '2026-08-20',
    i % 2 ? RECEBIDO : BOLETO_PENDING('PGTO.BOLETO')));
  const ctx = loadFatura({ acc1: [debitos], acc3: [creditos] });

  const inicio = performance.now();
  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.ok(performance.now() - inicio < 200, 'não pode bloquear o daemon');
  assert.deepEqual(res.duplicates, []);
  cleanup(ctx);
});

test('boleto: tantos débitos quantos créditos → nenhum crédito é listado', async () => {
  const ctx = loadFatura({
    acc1: [[deb('d1', 10339, '2026-08-20'), deb('d2', 10339, '2026-08-21')]],
    acc3: [[cred('c1', 10339, '2026-08-20', BOLETO_PENDING('PGTO.BOLETO')),
      cred('c2', 10339, '2026-08-21', BOLETO_PENDING('PGTO.BOLETO'))]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.duplicates, []);
  cleanup(ctx);
});

test('boleto: dois POSTED no mesmo pagamento — o PENDING e o POSTED sobrante só são listados, nada é apagado', async () => {
  const [cardDate, amount, raws, [debDate, debCategory]] = PAGAMENTOS_BOLETO[3];
  const ledger = realActual({
    acc1: [deb('d', amount, debDate, debCategory)],
    acc3: raws.map((raw, i) => cred(`c${i}`, amount, cardDate, raw)),
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.equal(res.linked.length, 1);
  assert.equal(res.duplicates.length, 2);
  assert.deepEqual([ledger.log.deletes, res.replaced], [[], []]);
  cleanup(ctx);
});
test('boleto: sem débito na corrente nenhum crédito é listado', async () => {
  const ctx = loadFatura({
    acc3: [[cred('c1', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.')),
      cred('c2', 10339, '2026-11-25', RECEBIDO)]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.duplicates, []);
  cleanup(ctx);
});

test('boleto: só o PENDING chegou, vincula o PENDING', async () => {
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25')]],
    acc3: [[cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'))]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d', 'p']]);
  assert.deepEqual(res.duplicates, []);
  cleanup(ctx);
});

test('boleto: PENDING e POSTED juntos — vincula o POSTED e lista o PENDING como duplicata', async () => {
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25')]],
    acc3: [[cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.')),
      cred('q', 10339, '2026-11-27', RECEBIDO)]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });
  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d', 'q']]);
  assert.deepEqual(res.duplicates.map(d => d.id), ['p']);
  assert.deepEqual(listed.filter(l => l.reason.startsWith('crédito duplicado')).map(l => l.id), ['p']);
  cleanup(ctx);
});

// Dublê do SDK que reproduz o `removeTransfer` do Actual: tirar o favorecido de transferência
// de um lado APAGA a outra ponta (a menos que seja filha de split) e vincular a um favorecido
// de transferência casa com a ponta sem vínculo de valor oposto.
function actualLedger(byAccount) {
  const rows = new Map();
  for (const [accountId, list] of Object.entries(byAccount)) {
    for (const row of list) rows.set(row.id, { ...row, accountId });
  }
  const log = { updates: [], deletes: [] };
  const sdk = {
    getTransactions: async accountId => [...rows.values()].filter(r => r.accountId === accountId),
    updateTransaction: async (id, fields) => {
      log.updates.push([id, fields]);
      const row = rows.get(id);
      if (fields.payee === null && row.transfer_id) {
        const other = rows.get(row.transfer_id);
        if (other?.is_child) Object.assign(other, { transfer_id: null, payee: null });
        else if (other) { rows.delete(other.id); log.deletes.push(other.id); }
        row.transfer_id = null;
      } else if (typeof fields.payee === 'string') {
        const acct = mockPayees().find(p => p.id === fields.payee).transfer_acct;
        const match = [...rows.values()].find(r => r.accountId === acct && !r.transfer_id
          && r.amount === -row.amount);
        if (match) Object.assign(match, { transfer_id: id });
        row.transfer_id = match?.id ?? null;
      }
      return {};
    },
    deleteTransaction: async id => { rows.delete(id); log.deletes.push(id); },
  };
  return { rows, log, sdk };
}

test('boleto: débito que mudou de vínculo antes da troca não é tocado', async () => {
  const ledger = actualLedger({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd' }),
      cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const seen = ledger.sdk.getTransactions;
  let reads = 0;
  ledger.sdk.getTransactions = async accountId => {
    const rows = (await seen(accountId)).map(r => ({ ...r }));
    if (accountId === 'acc1' && ++reads === 1) ledger.rows.get('d').transfer_id = 'outro';
    return rows;
  };
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([ledger.log.updates, ledger.log.deletes], [[], []]);
  assert.deepEqual(res.replaced, []);
  assert.match(res.skipped.at(-1).reason, /não está mais vinculado ao PENDING p/);
  cleanup(ctx);
});

test('boleto: falha ao gravar o lote da troca — nada é apagado e o débito segue vinculado', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd' }),
      cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  ledger.sdk.init = async () => ({ send: async () => { throw new Error('falhou'); } });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(ledger.log.deletes, []);
  assert.equal(ledger.rows.get('d').transfer_id, 'p');
  assert.equal(ledger.rows.has('p'), true);
  assert.deepEqual([res.linked, res.replaced], [[], []]);
  assert.match(res.skipped.at(-1).reason, /erro ao vincular: falhou/);
  cleanup(ctx);
});
test('boleto: PENDING filho de split — não troca o vínculo e não escreve', async () => {
  const ledger = actualLedger({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'),
      { transfer_id: 'd', is_child: true, parent_id: 'pai' }),
      cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(ledger.log.updates, []);
  assert.deepEqual(ledger.log.deletes, []);
  assert.equal(ledger.rows.get('d').transfer_id, 'p');
  assert.equal(ledger.rows.get('p').transfer_id, 'd');
  assert.equal(ledger.rows.get('q').transfer_id, null);
  assert.deepEqual([res.linked, res.replaced ?? []], [[], []]);
  cleanup(ctx);
});

test('boleto: PENDING filho de split por parent_id — o POSTED sobrante segue listado como duplicata', async () => {
  const ledger = actualLedger({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'),
      { transfer_id: 'd', parent_id: 'pai' }),
      cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(ledger.log.updates, []);
  assert.deepEqual(res.duplicates.map(d => d.id), ['q']);
  cleanup(ctx);
});

test('boleto: troca para o POSTED aparece no dry-run sem escrever', async () => {
  let writes = 0;
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })]],
    acc3: [[cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd' }),
      cred('q', 10339, '2026-11-26', RECEBIDO)]],
  }, { updateTransaction: async () => { writes++; return {}; } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d', 'q']]);
  assert.equal(writes, 0);
  cleanup(ctx);
});

test('boleto: dois POSTED candidatos — não troca o vínculo do PENDING', async () => {
  const updates = [];
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })]],
    acc3: [[cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd' }),
      cred('q1', 10339, '2026-11-26', RECEBIDO), cred('q2', 10339, '2026-11-24', RECEBIDO)]],
  }, { updateTransaction: async (id, fields) => { updates.push([id, fields]); return {}; } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([res.linked, updates], [[], []]);
  cleanup(ctx);
});

test('boleto: dois débitos de mesmo valor na janela do POSTED — não troca', async () => {
  const updates = [];
  const ctx = loadFatura({
    acc1: [[deb('d1', 10339, '2026-11-25', undefined, { transfer_id: 'p' }),
      deb('d2', 10339, '2026-11-26')]],
    acc3: [[cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd1' }),
      cred('q', 10339, '2026-11-26', RECEBIDO)]],
  }, { updateTransaction: async (id, fields) => { updates.push([id, fields]); return {}; } });

  await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.ok(!updates.some(([, fields]) => fields.payee === null), 'o vínculo do débito d1 não é desfeito');
  cleanup(ctx);
});

test('boleto: vínculo a PENDING sem POSTED na janela não é tocado', async () => {
  const updates = [];
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })]],
    acc3: [[cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd' }),
      cred('q', 10339, '2026-11-28', RECEBIDO)]],
  }, { updateTransaction: async (id, fields) => { updates.push([id, fields]); return {}; } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([res.linked, updates], [[], []]);
  cleanup(ctx);
});

test('boleto: vínculo já no POSTED não é trocado pelo PENDING', async () => {
  const updates = [];
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'q' })]],
    acc3: [[cred('q', 10339, '2026-11-26', RECEBIDO, { transfer_id: 'd' }),
      cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'))]],
  }, { updateTransaction: async (id, fields) => { updates.push([id, fields]); return {}; } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([res.linked, updates, res.duplicates.map(d => d.id)], [[], [], ['p']]);
  cleanup(ctx);
});

test('boleto: formato Mercado Pago vinculado não é trocado', async () => {
  const updates = [];
  const ctx = loadFatura({
    acc1: [[faturaDebito({ transfer_id: 'c1' })]],
    acc3: [[faturaCredito({ transfer_id: 'd1' }), faturaCredito({ id: 'c2', date: '2026-07-10' })]],
  }, { updateTransaction: async (id, fields) => { updates.push([id, fields]); return {}; } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([res.linked, updates], [[], []]);
  cleanup(ctx);
});

test('boleto: boleto comum de mesmo valor sem crédito no cartão não é candidato nem pendência', async () => {
  let writes = 0;
  const ctx = loadFatura({ acc1: [[deb('escola', 10339, '2026-11-25')]] }, {
    updateTransaction: async () => { writes++; return {}; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });
  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });

  assert.deepEqual([res.linked, res.skipped, listed, writes], [[], [], [], 0]);
  cleanup(ctx);
});

test('boleto: crédito de pagamento sem débito aparece como pendência "sem par"', async () => {
  const ctx = loadFatura({ acc3: [[cred('c1', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO. BOLETO REGISTRADO'))]] });

  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });

  assert.deepEqual(listed.map(l => [l.id, l.pluggyCategory, l.reason]), [['c1', 'Transfer - Bank Slip', 'sem par']]);
  cleanup(ctx);
});

test('boleto: crédito em outra conexão não habilita o débito em boleto', async () => {
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25')]],
    acc4: [[cred('c1', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'))]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.linked, []);
  assert.ok(!res.skipped.some(s => s.id === 'd'));
  cleanup(ctx);
});

test('boleto: crédito a 3 dias não habilita o débito em boleto', async () => {
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-28')]],
    acc3: [[cred('c1', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'))]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.linked, []);
  cleanup(ctx);
});

test('boleto: dois créditos de formato Mercado Pago seguem ambíguos (sem duplicata)', async () => {
  const ctx = loadFatura({
    acc1: [[faturaDebito()]],
    acc3: [[faturaCredito(), faturaCredito({ id: 'c2', date: '2026-07-10' })]],
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual([res.linked, res.duplicates], [[], []]);
  cleanup(ctx);
});

// --- correções da revisão do PR: perna vinculada, perna criada, janela ---

test('boleto: o Actual casa com o PENDING sobressalente — nada é apagado e ele não é listado', async () => {
  const deleted = [];
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25')], [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'b' })]],
    acc3: [[cred('a', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.')),
      cred('b', 10339, '2026-11-26', BOLETO_PENDING('PGTO.BOLETO'))]],
  }, { deleteTransaction: async id => { deleted.push(id); } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(deleted, []);
  assert.deepEqual(res.duplicates, []);
  assert.deepEqual(res.errors, []);
  cleanup(ctx);
});
test('boleto: perna criada sem payload ainda conta como pagamento já representado', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'nova' })],
    acc3: [{ id: 'nova', amount: 10339, date: '2026-11-25', transfer_id: 'd', raw_synced_data: undefined }],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([res.linked, res.duplicates, res.replaced], [[], [], []]);
  assert.deepEqual([ledger.log.deletes, ledger.log.batches, ledger.log.updates], [[], [], []]);
  cleanup(ctx);
});

test('boleto: créditos de 21, 23 e 25/11 com débito em 25/11 — mantém o de 25 e só lista o de 23', async () => {
  const deleted = [];
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25')]],
    acc3: [[cred('c21', 10339, '2026-11-21', BOLETO_PENDING('AUT. PGTO.')),
      cred('c23', 10339, '2026-11-23', BOLETO_PENDING('PGTO.BOLETO')),
      cred('c25', 10339, '2026-11-25', RECEBIDO)]],
  }, { deleteTransaction: async id => { deleted.push(id); } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.equal(res.linked[0].creditId, 'c25');
  assert.deepEqual(res.duplicates.map(d => d.id), ['c23']);
  assert.deepEqual(deleted, []);
  cleanup(ctx);
});

// --- 3ª rodada: pareamento máximo entre débitos e créditos ---

async function duplicatesOf(debits, credits) {
  const ctx = loadFatura({
    acc1: [debits.map(([id, date]) => deb(id, 10339, date))],
    acc3: [credits.map(([id, date, payload]) => cred(id, 10339, date, payload))],
  });
  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });
  cleanup(ctx);
  return res.duplicates.map(d => d.id).sort();
}

test('boleto: débitos 21 e 24 com créditos 19 e 22 — ambos os créditos são necessários, nada é listado', async () => {
  const dups = await duplicatesOf([['d21', '2026-11-21'], ['d24', '2026-11-24']],
    [['c19', '2026-11-19', BOLETO_PENDING('AUT. PGTO.')], ['c22', '2026-11-22', BOLETO_PENDING('PGTO.BOLETO')]]);

  assert.deepEqual(dups, []);
});

test('boleto: débitos 20 e 22 com créditos 19, 21 e 23 — sobra um e lista só ele', async () => {
  const dups = await duplicatesOf([['d20', '2026-11-20'], ['d22', '2026-11-22']],
    [['c19', '2026-11-19', BOLETO_PENDING('AUT. PGTO.')], ['c21', '2026-11-21', BOLETO_PENDING('PGTO.BOLETO')],
      ['c23', '2026-11-23', RECEBIDO]]);

  assert.equal(dups.length, 1);
});

test('boleto: débito sem crédito possível no componente impede qualquer listagem', async () => {
  const dups = await duplicatesOf([['d20', '2026-11-20'], ['d21', '2026-11-21'], ['d22', '2026-11-22']],
    [['c19', '2026-11-19', BOLETO_PENDING('AUT. PGTO.')], ['c20', '2026-11-20', BOLETO_PENDING('PGTO.BOLETO')]]);

  assert.deepEqual(dups, []);
});

// --- 4ª rodada: duplicata só é listada; pares já vinculados ficam fixos ---

test('boleto: débito 18 vinculado ao PENDING 19 troca para o POSTED 18 (19 não é listado); débito 21 pareia com 23', async () => {
  const deleted = [];
  const ctx = loadFatura({
    acc1: [[deb('d18', 10339, '2026-11-18', undefined, { transfer_id: 'c19' }), deb('d21', 10339, '2026-11-21')]],
    acc3: [[cred('c19', 10339, '2026-11-19', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd18' }),
      cred('c18', 10339, '2026-11-18', RECEBIDO), cred('c23', 10339, '2026-11-23', BOLETO_PENDING('PGTO.BOLETO'))]],
  }, { deleteTransaction: async id => { deleted.push(id); } });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });
  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });

  assert.deepEqual(res.duplicates, []);
  assert.deepEqual(res.replaced, [{ pendingId: 'c19', postedId: 'c18', debitId: 'd18' }]);
  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d18', 'c18'], ['d21', 'c23']]);
  assert.deepEqual(listed.filter(l => l.reason.startsWith('crédito duplicado')), []);
  assert.deepEqual(deleted, []);
  cleanup(ctx);
});

test('boleto: listUnlinkedTransfers lista o crédito duplicado com motivo próprio e não grava nada', async () => {
  let writes = 0;
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25')]],
    acc3: [[cred('c1', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.')), cred('c2', 10339, '2026-11-25', RECEBIDO)]],
  }, {
    updateTransaction: async () => { writes++; return {}; },
    deleteTransaction: async () => { writes++; },
  });

  const listed = await ctx.transfers.listUnlinkedTransfers({ resolveConnection });

  assert.deepEqual(listed.map(l => [l.id, l.reason]).sort(), [
    ['c1', 'crédito duplicado do pagamento de fatura'],
    ['c2', 'par encontrado, aguardando vínculo'],
    ['d', 'par encontrado, aguardando vínculo'],
  ].sort());
  assert.equal(writes, 0);
  cleanup(ctx);
});

test('boleto: POSTED de outro cartão da mesma conexão não toma o vínculo do PENDING', async () => {
  const updates = [];
  const mesmaConexao = async accountId => ({ ...CONEXOES, acc4: 'item-a' })[accountId] ?? null;
  const ctx = loadFatura({
    acc1: [[deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })]],
    acc3: [[cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd' })]],
    acc4: [[cred('q', 10339, '2026-11-26', RECEBIDO)]],
  }, {
    getPayees: async () => [...mockPayees(), { id: 'payee-acc4', name: 'Cartão B', transfer_acct: 'acc4' }],
    updateTransaction: async (id, fields) => { updates.push([id, fields]); return {}; },
  });

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection: mesmaConexao });

  assert.deepEqual([res.linked, res.replaced, updates], [[], [], []]);
  cleanup(ctx);
});

// --- vínculo direto ao crédito POSTED importado ---

// Dublê do Actual real: `addTransfer` (updateTransaction com favorecido de transferência) SEMPRE
// insere uma perna nova sem payload; `removeTransfer` (favorecido nulo) apaga a outra perna;
// `transactions-batch-update` com `runTransfers: false` só grava os campos e apaga o que for
// pedido, sem criar nem apagar perna alguma.
function realActual(byAccount) {
  const rows = new Map();
  for (const [accountId, list] of Object.entries(byAccount)) {
    for (const row of list) rows.set(row.id, { ...row, accountId });
  }
  const log = { updates: [], batches: [], deletes: [], created: [] };
  const accountOf = payeeId => mockPayees().find(p => p.id === payeeId).transfer_acct;
  const sdk = {
    getTransactions: async accountId => [...rows.values()].filter(r => r.accountId === accountId),
    updateTransaction: async (id, fields) => {
      log.updates.push([id, fields]);
      const row = rows.get(id);
      if (fields.payee === null && row.transfer_id) {
        const other = rows.get(row.transfer_id);
        if (other?.is_child) Object.assign(other, { transfer_id: null, payee: null });
        else if (other) { rows.delete(other.id); log.deletes.push(other.id); }
        row.transfer_id = null;
      } else if (typeof fields.payee === 'string') {
        const leg = { id: `gerada-${log.created.length + 1}`, accountId: accountOf(fields.payee),
          amount: -row.amount, date: row.date, transfer_id: id, raw_synced_data: null };
        rows.set(leg.id, leg);
        log.created.push(leg.id);
        row.transfer_id = leg.id;
      }
      return {};
    },
    deleteTransaction: async id => { rows.delete(id); log.deletes.push(id); },
    init: async () => ({
      send: async (name, body) => {
        assert.equal(name, 'transactions-batch-update');
        assert.equal(body.runTransfers, false);
        log.batches.push(body);
        for (const patch of body.updated ?? []) Object.assign(rows.get(patch.id), patch);
        for (const { id } of body.deleted ?? []) { rows.delete(id); log.deletes.push(id); }
      },
    }),
  };
  return { rows, log, sdk };
}

test('direto: POSTED já presente — débito vincula ao POSTED, nada é criado nem apagado', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25')],
    acc3: [cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d', 'q']]);
  assert.deepEqual(ledger.log.batches.map(b => b.updated), [[
    { id: 'd', payee: 'payee-acc3', transfer_id: 'q', category: null },
    { id: 'q', payee: 'payee-acc1', transfer_id: 'd', category: null },
  ]]);
  assert.deepEqual([ledger.log.updates, ledger.log.created, ledger.log.deletes], [[], [], []]);
  assert.equal(ledger.rows.get('q').raw_synced_data, RECEBIDO);
  assert.deepEqual([res.errors, res.duplicates], [[], []]);
  cleanup(ctx);
});

test('direto: Mercado Pago com POSTED — vínculo direto sem perna nova', async () => {
  const ledger = realActual({ acc1: [faturaDebito()], acc3: [faturaCredito()] });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d1', 'c1']]);
  assert.deepEqual([res.linked[0].account, res.linked[0].transferAccount], ['Corrente', 'Cartão']);
  assert.deepEqual([ledger.log.updates, ledger.log.created, ledger.log.deletes], [[], [], []]);
  assert.equal(ledger.rows.get('d1').transfer_id, 'c1');
  assert.equal(ledger.rows.get('c1').transfer_id, 'd1');
  cleanup(ctx);
});

test('direto: só PENDING disponível — mantém o vínculo provisório de antes', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25')],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'))],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d', 'p']]);
  assert.deepEqual(ledger.log.updates, [['d', { payee: 'payee-acc3', notes: 'Transferência entre contas' }]]);
  assert.deepEqual(ledger.log.batches, []);
  assert.deepEqual(res.errors, []);
  cleanup(ctx);
});

test('direto: PENDING vinculado e POSTED depois — remove o PENDING sem tocar o débito e liga ao POSTED', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'), { transfer_id: 'd' }),
      cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.replaced, [{ pendingId: 'p', postedId: 'q', debitId: 'd' }]);
  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d', 'q']]);
  assert.deepEqual([ledger.log.updates, ledger.log.created, ledger.log.deletes], [[], [], ['p']]);
  assert.equal(ledger.rows.has('p'), false);
  assert.equal(ledger.rows.get('d').transfer_id, 'q');
  assert.equal(ledger.rows.get('q').transfer_id, 'd');
  assert.equal(ledger.rows.get('q').raw_synced_data, RECEBIDO);
  assert.deepEqual([res.errors, res.duplicates], [[], []]);
  cleanup(ctx);
});

test('direto: perna gerada sem payload e POSTED depois — perna removida, débito ligado ao POSTED', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'g' })],
    acc3: [{ id: 'g', amount: 10339, date: '2026-11-25', transfer_id: 'd', raw_synced_data: null },
      cred('q', 10339, '2026-11-25', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.replaced, [{ pendingId: 'g', postedId: 'q', debitId: 'd' }]);
  assert.deepEqual([ledger.log.updates, ledger.log.created, ledger.log.deletes], [[], [], ['g']]);
  assert.equal(ledger.rows.get('d').transfer_id, 'q');
  assert.equal(ledger.rows.get('q').transfer_id, 'd');
  assert.deepEqual([res.errors, res.duplicates], [[], []]);
  cleanup(ctx);
});

test('direto: dois POSTED na janela — a troca não acontece', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'g' })],
    acc3: [{ id: 'g', amount: 10339, date: '2026-11-25', transfer_id: 'd', raw_synced_data: null },
      cred('q', 10339, '2026-11-25', RECEBIDO), cred('r', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([ledger.log.updates, ledger.log.batches, ledger.log.deletes], [[], [], []]);
  assert.equal(ledger.rows.get('d').transfer_id, 'g');
  cleanup(ctx);
});

test('direto: dois débitos na janela do POSTED — a troca não acontece', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'g' }), deb('e', 10339, '2026-11-26')],
    acc3: [{ id: 'g', amount: 10339, date: '2026-11-25', transfer_id: 'd', raw_synced_data: null },
      cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([ledger.log.deletes, res.replaced], [[], []]);
  assert.equal(ledger.rows.get('d').transfer_id, 'g');
  assert.equal(ledger.rows.has('g'), true);
  cleanup(ctx);
});

test('direto: perna gerada em outro cartão que o POSTED — a troca não acontece', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'g' })],
    acc3: [{ id: 'g', amount: 10339, date: '2026-11-25', transfer_id: 'd', raw_synced_data: null }],
    acc4: [cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const mesmaConexao = async accountId => ({ ...CONEXOES, acc4: 'item-a' })[accountId] ?? null;
  const ctx = loadFatura({}, ledger.sdk);

  await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection: mesmaConexao });

  assert.deepEqual([ledger.log.updates, ledger.log.batches, ledger.log.deletes], [[], [], []]);
  cleanup(ctx);
});

test('direto: PENDING filho de split vinculado — a troca não acontece', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'p' })],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.'),
      { transfer_id: 'd', is_child: true, parent_id: 'pai' }), cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual([ledger.log.updates, ledger.log.batches, ledger.log.deletes], [[], [], []]);
  assert.equal(ledger.rows.get('q').transfer_id, null);
  cleanup(ctx);
});

test('direto: releitura não confirma o vínculo cruzado — nada é apagado e o erro fica visível', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'g' })],
    acc3: [{ id: 'g', amount: 10339, date: '2026-11-25', transfer_id: 'd', raw_synced_data: null },
      cred('q', 10339, '2026-11-25', RECEBIDO)],
  });
  const send = (await ledger.sdk.init()).send;
  ledger.sdk.init = async () => ({ send: async (name, body) => {
    await send(name, { ...body, updated: body.updated.slice(0, 1) });
  } });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(ledger.log.deletes, []);
  assert.equal(ledger.rows.has('g'), true);
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].msg, /não confirmado/);
  assert.deepEqual(res.replaced, []);
  cleanup(ctx);
});

test('direto: depois do vínculo, os PENDING restantes do mesmo pagamento são removidos', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25')],
    acc3: [cred('p1', 10339, '2026-11-25', BOLETO_PENDING('PGTO.BOLETO')),
      cred('p2', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.')),
      cred('q', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.deepEqual(res.linked.map(l => [l.debitId, l.creditId]), [['d', 'q']]);
  assert.deepEqual(ledger.log.deletes.sort(), ['p1', 'p2']);
  assert.deepEqual(res.replaced.map(r => r.pendingId).sort(), ['p1', 'p2']);
  assert.deepEqual(res.duplicates, []);
  assert.equal(ledger.rows.get('q').transfer_id, 'd');
  assert.deepEqual([ledger.log.updates, ledger.log.created], [[], []]);
  cleanup(ctx);
});

test('direto: caso ambíguo (dois débitos iguais) — PENDING restante só é listado, nada é apagado', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25'), deb('e', 10339, '2026-11-26')],
    acc3: [cred('p', 10339, '2026-11-25', BOLETO_PENDING('AUT. PGTO.')),
      cred('q', 10339, '2026-11-26', RECEBIDO), cred('r', 10339, '2026-11-26', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  await ctx.transfers.linkSelfTransfers({ dryRun: false, resolveConnection });

  assert.equal(ledger.log.deletes.includes('p'), false);
  assert.equal(ledger.rows.has('p'), true);
  cleanup(ctx);
});

test('direto: dry-run não escreve e reporta troca', async () => {
  const ledger = realActual({
    acc1: [deb('d', 10339, '2026-11-25', undefined, { transfer_id: 'g' })],
    acc3: [{ id: 'g', amount: 10339, date: '2026-11-25', transfer_id: 'd', raw_synced_data: null },
      cred('q', 10339, '2026-11-25', RECEBIDO)],
  });
  const ctx = loadFatura({}, ledger.sdk);

  const res = await ctx.transfers.linkSelfTransfers({ dryRun: true, resolveConnection });

  assert.deepEqual(res.replaced, [{ pendingId: 'g', postedId: 'q', debitId: 'd' }]);
  assert.deepEqual([ledger.log.updates, ledger.log.batches, ledger.log.deletes], [[], [], []]);
  cleanup(ctx);
});
