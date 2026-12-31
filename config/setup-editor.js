'use strict';
// @ts-check
// A fatia da configuração que o assistente inicial lê e grava.
//
// Ele edita poucos campos, então não manda o documento inteiro: o PUT leva só
// esses campos, junto da versão que a leitura devolveu. Se algum deles mudou no
// arquivo desde então (outra aba, outro aparelho), o salvamento é recusado em
// vez de sobrescrever; o resto do arquivo fica como está.

const crypto = require('node:crypto');
const { readForEditor, applyEdit } = require('./config-editor.js');
const { defaultContext, issue, presentIssue } = require('./config-messages.js');
const { loadParameters } = require('../lib/parameters.js');

const ACTUAL_KEYS = ['serverUrl', 'publicUrl', 'password', 'apiKey', 'budgetId', 'budgetName'];
const CATEGORY_KEYS = ['investimento', 'reserva'];
// A versão cobre a senha salva e vai ao browser: com chave por processo, ela não
// serve para testar senhas fora do servidor.
const VERSION_KEY = crypto.randomBytes(32);

/** @param {any} value @returns {value is Record<string, any>} */
function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** @param {any} source @param {string[]} keys */
function pick(source, keys) {
  const entries = isObject(source) ? keys.filter(key => source[key] !== undefined) : [];
  return Object.fromEntries(entries.map(key => [key, source[key]]));
}

/** Só os campos do assistente. @param {any} document */
function wizardFields(document) {
  const locale = document?.localization?.locale;
  return {
    actual: pick(document?.actual, ACTUAL_KEYS),
    categorias: pick(document?.categorias, CATEGORY_KEYS),
    ...(document?.contas === undefined ? {} : { contas: document.contas }),
    ...(locale === undefined ? {} : { localization: { locale } }),
  };
}

/** Ordem de chave não é mudança: outro editor pode reescrever a mesma linha. */
function sortedKeys(_key, value) {
  return isObject(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
}

/** @param {any} document @returns {string} */
function versionOf(document) {
  return crypto.createHmac('sha256', VERSION_KEY)
    .update(JSON.stringify(wizardFields(document), sortedKeys)).digest('hex');
}

/** @param {ReturnType<typeof defaultContext>} [context] */
function readForSetup(context = defaultContext()) {
  const { schema, values, secrets, setupNeeded, errors, keepSentinel } = readForEditor(context);
  return {
    schema,
    values: wizardFields(values),
    secrets: pick(secrets, ['actual.password', 'actual.apiKey']),
    setupNeeded,
    errors,
    keepSentinel,
    version: versionOf(loadParameters().data || {}),
  };
}

/** @param {Record<string, any>} atual @param {Record<string, any>} enviado */
function overlay(atual, enviado) {
  const { actual, categorias, localization, ...rest } = wizardFields(enviado);
  const result = { ...atual, ...rest };
  for (const [key, patch] of Object.entries({ actual, categorias, localization })) {
    if (patch && Object.keys(patch).length) result[key] = { ...atual[key], ...patch };
  }
  return result;
}

/**
 * Sem `await` entre a conferência da versão e a gravação: nenhum outro PUT
 * deste processo entra no meio.
 *
 * @param {any} body `{version, values}`
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, conflict?: boolean, errors: {path:string,message:string}[],
 *   restartNeeded: string[]}}
 */
function applySetupEdit(body, context = defaultContext()) {
  if (!isObject(body?.values)) {
    const error = { path: '', ...presentIssue(issue('bodyObject'), context) };
    return { ok: false, errors: [error], restartNeeded: [] };
  }
  const atual = loadParameters().data || {};
  if (body.version !== versionOf(atual)) {
    return { ok: false, conflict: true, errors: [], restartNeeded: [] };
  }
  return applyEdit(overlay(atual, body.values), context);
}

module.exports = { readForSetup, applySetupEdit };
