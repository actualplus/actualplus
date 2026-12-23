'use strict';
// @ts-check
// O envio só aceita os push services reais, em https. Para exercitar a cadeia
// inteira sem rede, o transporte https é desviado para um servidor local.

const http = require('http');
const https = require('https');
const { mock } = require('node:test');

/**
 * @param {number} port servidor local que faz o papel do push service
 * O caminho `/off` simula aparelho inalcançável (conexão recusada).
 */
function routePushToLocal(port) {
  return mock.method(https, 'request', (/** @type {any} */ options, /** @type {any} */ callback) =>
    http.request({ ...options, hostname: '127.0.0.1', port: options.path === '/off' ? 1 : port }, callback));
}

module.exports = { routePushToLocal };
