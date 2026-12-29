'use strict';
// Dublê do SDK do Actual: a lista de funções vem do pacote real, então função nova
// entra como escrita até alguém a reconhecer como leitura.
const api = require('@actual-app/api');

const LEITURA = /^(get[A-Z]|aqlQuery$|runQuery$)/;
const SESSAO = new Set(['init', 'shutdown', 'downloadBudget', 'loadBudget', 'sync']);
const PURAS = new Set(['q']);

/** @returns {string[]} registro, preenchido a cada escrita chamada */
function instalarDuble() {
  const escritas = [];
  for (const name of Object.keys(api)) {
    if (typeof api[name] !== 'function' || PURAS.has(name)) continue;
    if (name === 'getBudgets') api[name] = async () => [{ id: 'sintetico', name: 'My Finances', groupId: 'g1' }];
    else if (LEITURA.test(name)) api[name] = async () => [];
    else api[name] = async () => { if (!SESSAO.has(name)) escritas.push(name); };
  }
  return escritas;
}

const ehEscrita = name => !LEITURA.test(name) && !SESSAO.has(name) && !PURAS.has(name);
/** Toda função que grava ou fala com o servidor. */
const comEfeito = () => Object.keys(api).filter(name => typeof api[name] === 'function'
  && !LEITURA.test(name) && !PURAS.has(name));

module.exports = { instalarDuble, ehEscrita, comEfeito };
