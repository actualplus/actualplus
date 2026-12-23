'use strict';
// @ts-check
// =============================================================
//  MODO DEMONSTRAÇÃO
// =============================================================
//
// Uma instalação pública de demonstração com dados fictícios, redefinidos uma
// vez por dia (`tools/demo/semear.js`). Nada aqui é escolha do usuário: o modo
// só liga pela variável explícita `ACTUALPLUS_DEMO=1`, definida no
// `compose.demo.yaml`, e o resto do código pergunta por `demo.enabled()`.
//
// Três regras que o modo garante:
//   1. Nada sai para a internet: Open Finance, IA, e-mail, Web Push, Amazon e
//      Mercado Livre respondem "indisponível na demonstração" antes de qualquer
//      requisição (`assertAvailable`).
//   2. Login com senha fixa (`actualplus`), sem troca obrigatória, e o endereço
//      do Actual Budget não se edita pela Configuração.
//   3. Nada de tarefas agendadas: o daemon serve as telas e para por aí — sem
//      sync de banco, sem relatórios, sem notificações.

const DEMO_ENV = 'ACTUALPLUS_DEMO';
/** Senha fixa do demo (login do Actual+ e do servidor do Actual Budget). */
const DEMO_PASSWORD = 'actualplus';

/** true quando a instalação é a demonstração pública. */
function enabled() {
  return process.env[DEMO_ENV] === '1';
}

/**
 * Erro de função desligada no demo. `code` é o que os handlers HTTP traduzem em
 * 503 com a mensagem localizada — nunca a mensagem crua de uma API externa.
 * @param {string} feature
 */
function unavailable(feature) {
  const error = /** @type {Error & {code: string, feature: string}} */ (
    new Error(`indisponível na demonstração: ${feature}`));
  error.code = 'demo_unavailable';
  error.feature = feature;
  return error;
}

/** @param {string} feature */
function assertAvailable(feature) {
  if (enabled()) throw unavailable(feature);
}

/**
 * Caminhos da Configuração que o demo não deixa editar: a conexão com o
 * orçamento é a do compose e a senha é fixa.
 * @param {string} path
 */
function isLockedConfigPath(path) {
  return path === 'actual' || path.startsWith('actual.');
}

module.exports = { DEMO_ENV, DEMO_PASSWORD, enabled, unavailable, assertAvailable, isLockedConfigPath };
