'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { refreshBudgetData } = require('../daemon/budget-refresh.js');

/** Dependências falsas que registram a ordem das chamadas. */
function makeDeps(overrides = {}) {
  const events = [];
  const deps = {
    events,
    listPluggyAccounts: () => [{ id: 'a1', name: 'Conta 1' }, { id: 'a2', name: 'Conta 2' }],
    recordImport: txs => { events.push('audit:' + txs.length); },
    syncAccount: async id => { events.push('bank:' + id); return { failed: [], newTransactions: [{ id: 't-' + id }] }; },
    syncToServer: async () => { events.push('server-sync'); return { syncPending: false }; },
    redownload: async () => { events.push('download'); },
    ...overrides,
  };
  return deps;
}

test('ordem: bank sync de cada conta Pluggy, sync ao servidor, só então o download', async () => {
  const deps = makeDeps();
  const result = await refreshBudgetData(deps);
  assert.deepEqual(deps.events, ['bank:a1', 'bank:a2', 'audit:2', 'server-sync', 'download']);
  assert.equal(result.status, 'ok');
  assert.equal(result.downloaded, true);
  assert.deepEqual(result.failedAccounts, []);
});

test('sem conta Pluggy: apenas download, sem bank sync nem sync ao servidor', async () => {
  const deps = makeDeps({ listPluggyAccounts: () => [] });
  const result = await refreshBudgetData(deps);
  assert.deepEqual(deps.events, ['download']);
  assert.equal(result.status, 'ok');
  assert.equal(result.imported, false);
});

test('gravação pendente no servidor: não baixa por cima dos dados locais', async () => {
  const deps = makeDeps({ syncToServer: async () => ({ syncPending: true }) });
  const result = await refreshBudgetData(deps);
  assert.ok(!deps.events.includes('download'));
  assert.equal(result.status, 'syncPending');
  assert.equal(result.downloaded, false);
});

test('falha parcial por conta: segue, grava, baixa e informa cada conta que falhou', async () => {
  const deps = makeDeps({
    syncAccount: async id => {
      deps.events.push('bank:' + id);
      return {
        failed: id === 'a1' ? [{ name: 'Conta 1', error: 'timeout' }] : [],
        newTransactions: [{ id: 't-' + id }],
      };
    },
  });
  const result = await refreshBudgetData(deps);
  assert.deepEqual(deps.events, ['bank:a1', 'bank:a2', 'audit:2', 'server-sync', 'download']);
  assert.equal(result.status, 'partial');
  assert.equal(result.downloaded, true);
  assert.deepEqual(result.failedAccounts, [{ id: 'a1', name: 'Conta 1' }]);
});

test('exceção de uma conta conta como falha dela e não impede as demais', async () => {
  const deps = makeDeps({
    syncAccount: async id => {
      deps.events.push('bank:' + id);
      if (id === 'a1') throw new Error('conta fora da configuração');
      return { failed: [] };
    },
  });
  const result = await refreshBudgetData(deps);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.failedAccounts, [{ id: 'a1', name: 'Conta 1' }]);
  assert.ok(deps.events.includes('bank:a2'));
});

test('todas as contas falham: nada foi gravado, mas o download da cópia do servidor segue', async () => {
  const deps = makeDeps({ syncAccount: async () => ({ failed: [{ name: 'x', error: 'e' }] }) });
  const result = await refreshBudgetData(deps);
  assert.equal(result.status, 'partial');
  assert.equal(result.failedAccounts.length, 2);
  assert.ok(deps.events.includes('download'));
});

test('orçamento ilegível ao listar contas: falha sem baixar nem sincronizar', async () => {
  const deps = makeDeps({ listPluggyAccounts: () => { throw new Error('db ilegível'); } });
  await assert.rejects(refreshBudgetData(deps), /db ilegível/);
  assert.deepEqual(deps.events, []);
});

test('nenhum download explícito antes do bank sync nem do sync ao servidor', async () => {
  const deps = makeDeps();
  await refreshBudgetData(deps);
  assert.equal(deps.events.indexOf('download'), deps.events.length - 1);
  assert.ok(deps.events.indexOf('download') > deps.events.indexOf('server-sync'));
  assert.equal(deps.events.filter(e => e === 'download').length, 1);
});

test('gravação pendente: audita o que entrou, não baixa e informa a contagem', async () => {
  const deps = makeDeps({ syncToServer: async () => ({ syncPending: true }) });
  const result = await refreshBudgetData(deps);
  assert.deepEqual(deps.events, ['bank:a1', 'bank:a2', 'audit:2']);
  assert.equal(result.importedCount, 2);
});

test('êxito parcial: audita só as transações realmente importadas, uma vez', async () => {
  const deps = makeDeps({
    syncAccount: async id => {
      deps.events.push('bank:' + id);
      if (id === 'a1') throw new Error('timeout');
      return { failed: [], newTransactions: [{ id: 'x' }, { id: 'y' }, { id: 'z' }] };
    },
  });
  const result = await refreshBudgetData(deps);
  assert.deepEqual(deps.events, ['bank:a1', 'bank:a2', 'audit:3', 'server-sync', 'download']);
  assert.equal(result.status, 'partial');
  assert.equal(result.importedCount, 3);
});

test('conta com falha que ainda importou linhas: as linhas são auditadas', async () => {
  const deps = makeDeps({
    listPluggyAccounts: () => [{ id: 'a1', name: 'Conta 1' }],
    syncAccount: async () => ({ failed: [{ name: 'Conta 1' }], newTransactions: [{ id: 'x' }] }),
  });
  const result = await refreshBudgetData(deps);
  assert.ok(deps.events.includes('audit:1'));
  assert.equal(result.status, 'partial');
});

test('nada importado: não registra auditoria vazia', async () => {
  const deps = makeDeps({ syncAccount: async () => ({ failed: [], newTransactions: [] }) });
  const result = await refreshBudgetData(deps);
  assert.ok(!deps.events.some(e => e.startsWith('audit')));
  assert.equal(result.importedCount, 0);
});

test('falha no download depois de importar: propaga o erro e marca o que foi importado', async () => {
  const deps = makeDeps({ redownload: async () => { throw new Error('validação'); } });
  await assert.rejects(refreshBudgetData(deps), (/** @type {any} */ err) => {
    assert.ok(deps.events.includes('audit:2'), 'auditoria já feita antes da falha do download');
    assert.match(err.message, /validação/);
    assert.equal(err.imported, true);
    return true;
  });
});
