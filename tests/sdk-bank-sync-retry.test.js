'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _withTimeout, _syncAccountWithRetry, shutdown } = require('../actual/sdk.js');

test('_withTimeout rejeita com timeout quando a operação não conclui a tempo', async () => {
  await assert.rejects(
    _withTimeout(() => new Promise(() => {}), 10),
    /timeout após 10ms/,
  );
});

test('_withTimeout devolve o resultado quando a operação conclui a tempo', async () => {
  const r = await _withTimeout(() => Promise.resolve('ok'), 1000);
  assert.equal(r, 'ok');
});

test('_syncAccountWithRetry repete conta que falha e devolve ok se uma tentativa passa', async () => {
  let chamadas = 0;
  const ab = { runBankSync: async () => { if (++chamadas < 3) throw new Error('rede'); } };
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 1000, [0, 0]);
  assert.deepEqual(r, { name: 'Conta B', ok: true });
  assert.equal(chamadas, 3);
});

test('_syncAccountWithRetry desiste após 2 tentativas extras e reporta a falha', async () => {
  let chamadas = 0;
  const ab = { runBankSync: async () => { chamadas++; throw new Error('rede caiu'); } };
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 1000, [0, 0]);
  assert.deepEqual(r, { name: 'Conta B', ok: false, error: 'rede caiu' });
  assert.equal(chamadas, 3);
});

test('_syncAccountWithRetry repassa o accountId ao runBankSync', async () => {
  /** @type {any} */
  let args;
  const ab = { runBankSync: async (/** @type {any} */ a) => { args = a; } };
  await _syncAccountWithRetry(ab, { id: 'a1', name: 'N' }, 1000, []);
  assert.equal(args.accountId, 'a1');
});

test('_syncAccountWithRetry não repete quando a chamada anterior liquida com sucesso', async () => {
  let chamadas = 0;
  let ativas = 0;
  let pico = 0;
  /** @type {() => void} */
  let liberar = () => {};
  const ab = {
    runBankSync: () => {
      chamadas++;
      ativas++;
      pico = Math.max(pico, ativas);
      // Primeira chamada estoura o timeout e só liquida bem depois, resolvendo:
      // o sync valeu, repetir a conta duplicaria o trabalho.
      return new Promise(resolve => { liberar = () => { ativas--; resolve(); }; });
    },
  };
  setTimeout(() => liberar(), 50);
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 10, [0], 1000);
  assert.deepEqual(r, { name: 'Conta B', ok: true });
  assert.equal(chamadas, 1);
  assert.equal(pico, 1, 'nunca pode haver duas chamadas simultâneas para a mesma conta');
});

test('_syncAccountWithRetry só repete depois que a chamada anterior rejeita', async () => {
  let chamadas = 0;
  let ativas = 0;
  let pico = 0;
  /** @type {() => void} */
  let liberar = () => {};
  const ab = {
    runBankSync: () => {
      chamadas++;
      ativas++;
      pico = Math.max(pico, ativas);
      if (chamadas === 1) {
        // Primeira chamada estoura o timeout e só rejeita bem depois.
        return new Promise((_, reject) => { liberar = () => { ativas--; reject(new Error('rede')); }; });
      }
      ativas--;
      return Promise.resolve();
    },
  };
  setTimeout(() => liberar(), 50);
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 10, [0], 1000);
  assert.deepEqual(r, { name: 'Conta B', ok: true });
  assert.equal(chamadas, 2);
  assert.equal(pico, 1, 'nunca pode haver duas chamadas simultâneas para a mesma conta');
});

test('_syncAccountWithRetry falha sem repetir quando a chamada não liquida dentro do teto', async () => {
  let chamadas = 0;
  /** @type {() => void} */
  let liberar = () => {};
  const ab = { runBankSync: () => { chamadas++; return new Promise(resolve => { liberar = () => resolve(); }); } };
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 10, [0, 0], 30);
  assert.deepEqual(r, { name: 'Conta B', ok: false, error: 'timeout após 10ms' });
  assert.equal(chamadas, 1);
  liberar(); // deixa o set de chamadas em voo limpar antes do próximo teste
});

test('_syncAccountWithRetry não retorna antes da última tentativa liquidar', async () => {
  let chamadas = 0;
  let liquidou = false;
  /** @type {() => void} */
  let liberar = () => {};
  const ab = {
    runBankSync: () => {
      chamadas++;
      if (chamadas === 3) {
        // A última tentativa estoura o timeout e só liquida bem depois: a conta
        // seguinte (que só começa quando esta função retorna) precisa esperar.
        return new Promise(resolve => { liberar = () => { liquidou = true; resolve(); }; });
      }
      return Promise.reject(new Error('rede'));
    },
  };
  setTimeout(() => liberar(), 80);
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 10, [0, 0], 1000);
  assert.equal(liquidou, true, 'a conta seguinte não pode começar com a chamada anterior viva');
  // Liquidou com sucesso depois do timeout: o sync valeu, não é falha.
  assert.deepEqual(r, { name: 'Conta B', ok: true });
  assert.equal(chamadas, 3);
});

test('_syncAccountWithRetry conta como falha a última tentativa que rejeita tarde', async () => {
  let chamadas = 0;
  let liquidou = false;
  /** @type {() => void} */
  let liberar = () => {};
  const ab = {
    runBankSync: () => {
      chamadas++;
      // Todas estouram o timeout; a última só rejeita bem depois.
      return new Promise((_, reject) => { liberar = () => { liquidou = true; reject(new Error('rede')); }; });
    },
  };
  setTimeout(() => liberar(), 80);
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 10, [], 1000);
  assert.equal(liquidou, true);
  assert.deepEqual(r, { name: 'Conta B', ok: false, error: 'timeout após 10ms' });
  assert.equal(chamadas, 1);
});

test('shutdown espera a chamada de bank sync pendente liquidar', async () => {
  /** @type {string[]} */
  const ordem = [];
  /** @type {() => void} */
  let liberar = () => {};
  const ab = {
    runBankSync: () => new Promise(resolve => { liberar = () => { ordem.push('liquidou'); resolve(); }; }),
  };
  const sync = _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 10, [], 1000);
  await new Promise(resolve => setTimeout(resolve, 0)); // a chamada já está no set em voo
  const desligamento = shutdown().then(() => { ordem.push('shutdown'); });
  setTimeout(() => liberar(), 50);
  await Promise.all([sync, desligamento]);
  assert.deepEqual(ordem, ['liquidou', 'shutdown']);
});

const SIMPLEFIN_TIMEOUT = () => Object.assign(new Error('network-failure'), { reason: 'network-failure' });

test('_syncAccountWithRetry (SimpleFIN) não repete a conta em timeout network-failure', async () => {
  let chamadas = 0;
  const ab = { runBankSync: async () => { chamadas++; throw SIMPLEFIN_TIMEOUT(); } };
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Cartão Dólar (USD)' }, 1000, [0, 0], 1000, { simplefin: true });
  assert.equal(chamadas, 1);
  assert.equal(r.ok, false);
  assert.equal(r.timeout, true);
  assert.match(String(r.error), /^SimpleFIN lento, tenta no próximo ciclo$/);
});

test('_syncAccountWithRetry (SimpleFIN) mantém as tentativas em falha comum', async () => {
  let chamadas = 0;
  const ab = { runBankSync: async () => { chamadas++; throw new Error('credencial inválida'); } };
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta em Dólar (USD)' }, 1000, [0, 0], 1000, { simplefin: true });
  assert.equal(chamadas, 3);
  assert.deepEqual(r, { name: 'Conta em Dólar (USD)', ok: false, error: 'credencial inválida' });
});

test('_syncAccountWithRetry (Pluggy) segue repetindo em network-failure', async () => {
  let chamadas = 0;
  const ab = { runBankSync: async () => { chamadas++; throw SIMPLEFIN_TIMEOUT(); } };
  const r = await _syncAccountWithRetry(ab, { id: 'a1', name: 'Conta B' }, 1000, [0, 0], 1000);
  assert.equal(chamadas, 3);
  assert.equal(r.ok, false);
});
