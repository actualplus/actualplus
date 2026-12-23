'use strict';
// Exclusão mútua process-wide para operações que possuem o SDK single-writer.
// HTTP usa tryAcquireSdk() para rejeitar imediatamente; o daemon usa
// withSdkGate() para aguardar o owner atual sem criar uma race check/await.

let locked = false;
/** @type {Array<(release: () => void) => void>} */
const waiters = [];

function _releaseFactory() {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = waiters.shift();
    if (next) next(_releaseFactory());
    else locked = false;
  };
}

/**
 * Tenta adquirir o gate atomicamente, sem espera.
 * @returns {(() => void) | null}
 */
function tryAcquireSdk() {
  if (locked) return null;
  locked = true;
  return _releaseFactory();
}

/**
 * Adquire o gate, aguardando o owner atual quando necessário.
 * @returns {Promise<() => void>}
 */
function acquireSdk() {
  const release = tryAcquireSdk();
  if (release) return Promise.resolve(release);
  return new Promise(resolve => waiters.push(resolve));
}

/**
 * Executa fn como owner exclusivo e sempre libera o gate.
 * @template T
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
async function withSdkGate(fn) {
  const release = await acquireSdk();
  try {
    return await fn();
  } finally {
    release();
  }
}

module.exports = { tryAcquireSdk, acquireSdk, withSdkGate };
