'use strict';
// @ts-check
// Como o Actual+ se autentica no servidor do Actual Budget.
//
// A chave de API por orçamento (Configurações → Segurança, Actual 26.12) é um
// token `actual_…` que o servidor aceita no cabeçalho X-ACTUAL-TOKEN, o mesmo
// canal do token de sessão. O SDK não tem campo próprio para ela: ela entra
// como `sessionToken`. Sem chave, vale a senha do servidor.

/**
 * Campos de autenticação do `api.init()`. A chave, quando existe, vence a senha.
 * @param {{apiKey?: string, password?: string}} credentials
 * @returns {{sessionToken: string} | {password: string}}
 */
function authFields({ apiKey, password }) {
  const key = String(apiKey ?? '').trim();
  if (key) return { sessionToken: key };
  return { password: String(password ?? '') };
}

/**
 * O servidor recusou o token (chave inexistente, revogada ou sem acesso ao orçamento)?
 * @param {any} error
 * @returns {boolean}
 */
function isApiKeyRejected(error) {
  if (!error) return false;
  return error.reason === 'token-expired'
    || String(error.message ?? '').includes('invalid or expired session token');
}

/**
 * Tira a chave de um texto de erro antes de ele ir para log ou resposta.
 * @param {string} text @param {string} [apiKey]
 * @returns {string}
 */
function redact(text, apiKey) {
  const key = String(apiKey ?? '').trim();
  return key ? text.split(key).join('[chave-api]') : text;
}

module.exports = { authFields, isApiKeyRejected, redact };
