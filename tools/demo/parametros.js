'use strict';
// @ts-check
// parameters.json do modo demonstração: a Configuração inicial já concluída,
// apontando para o Actual Budget do compose, com TODA integração externa
// desligada e sem chave. Os valores saem do schema (`config/config-schema.js`)
// e do livro das capturas — nada de números ou listas duplicadas aqui.

const { defaultPaths, defaultFor } = require('../../config/config-schema.js');
const { ACCOUNTS, CATEGORIES, PILLARS } = require('../screenshots/demo/catalog.js');
const { INVESTMENT_ITEMS } = require('../screenshots/demo/stores.js');
const { buildLedger } = require('../screenshots/demo/ledger.js');

/** @param {any} root @param {string} path @param {any} value */
function setPath(root, path, value) {
  const parts = path.split('.');
  let cur = root;
  for (const key of parts.slice(0, -1)) {
    if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

/**
 * Objeto completo a partir dos defaults declarados no schema. Caminhos de linha
 * de lista (`contas[].x`) ficam de fora: eles são defaults de linha nova, não
 * campos do arquivo.
 * @returns {Record<string, any>}
 */
function schemaDefaults() {
  /** @type {Record<string, any>} */
  const out = {};
  for (const path of defaultPaths()) {
    if (path.includes('[]')) continue;
    setPath(out, path, defaultFor(path));
  }
  return out;
}

/**
 * Parâmetros do demo.
 * @param {{serverUrl: string, password: string, budgetId: string, budgetName: string,
 *   accountIds: Record<string, string>, locale?: 'pt-BR'|'en'}} input
 * @returns {Record<string, any>}
 */
function demoParameters({ serverUrl, password, budgetId, budgetName, accountIds, locale = 'pt-BR' }) {
  const parameters = schemaDefaults();

  setPath(parameters, 'actual.serverUrl', serverUrl);
  setPath(parameters, 'actual.password', password);
  setPath(parameters, 'actual.budgetId', budgetId);
  setPath(parameters, 'actual.budgetName', budgetName);

  // As contas do orçamento criado pelo semeador: o id real que o servidor
  // gerou, com o papel e o limite que as páginas das capturas usam.
  setPath(parameters, 'contas', ACCOUNTS.map(([id, rotulo, , papel, , limite]) => ({
    id: accountIds[String(id)] ?? String(id),
    rotulo: String(rotulo),
    papel: String(papel),
    ...(limite ? { chequeEspecial: Number(limite) } : {}),
    investimentoItemIds: INVESTMENT_ITEMS.filter(item => item.account === id).map(item => item.id),
  })));

  setPath(parameters, 'categorias', {
    investimento: 'Investimentos',
    reserva: 'Economias',
    fixos: PILLARS.fixos,
    gastoLivre: PILLARS.gastoLivre,
    receitaRecorrente: ['💼 Salário'],
    transferencia: ['xfer'],
    envelopeDiario: [],
    dividas: ['💳 Crédito pessoal'],
  });

  setPath(parameters, 'plano', {
    fixedRatioMax: 0.70, guiltFreeRatioMax: 0.20, reserveTargetMonths: 6,
    investmentTarget: 0, savingsTarget: 0, investmentRatioMin: 0.05, savingsRatioMin: 0.03,
  });

  // Integrações externas: tudo desligado e sem chave. O modo demo também barra
  // as chamadas no código (lib/demo.js); aqui é a segunda barreira.
  setPath(parameters, 'llm.anthropic.apiKey', '');
  setPath(parameters, 'llm.openai.apiKey', '');
  setPath(parameters, 'llm.deepseek.apiKey', '');
  setPath(parameters, 'llm.custom.apiKey', '');
  setPath(parameters, 'llm.provider', 'anthropic');
  setPath(parameters, 'llm.backupProvider', '');
  setPath(parameters, 'llm.autoCategorize', 'off');
  setPath(parameters, 'llm.suggestPayees', false);
  setPath(parameters, 'email', { smtpHost: '', smtpPort: 587, smtpUser: '', smtpPass: '', from: '', to: '' });
  setPath(parameters, 'pluggy', { clientId: '', clientSecret: '', itemIds: [] });
  setPath(parameters, 'pushover', { user: '', token: '' });
  setPath(parameters, 'webpush', { enable: false, publicKey: '', privateKey: '', subject: '', detail: 'full' });
  setPath(parameters, 'coingecko.apiKey', '');
  // O demo não agenda sincronização (`runDemoDaemon` não liga o agendador): os
  // horários completos ficam no default do schema, que não aceita lista vazia.
  setPath(parameters, 'daemon.lightSyncWindows', []);
  setPath(parameters, 'autotransferencia', { documentos: [], modo: 'off' });
  setPath(parameters, 'localization.locale', locale);
  return parameters;
}

/**
 * Nomes de categorias de despesa que o livro usa (para conferir o catálogo
 * semeado contra a configuração).
 * @returns {string[]}
 */
function categoryNames() {
  return CATEGORIES.map(([, name]) => String(name));
}

/**
 * Favorecidos do livro, para o relatório do semeador (não vai para o
 * parameters.json).
 * @returns {string[]}
 */
function bookPayeeNames() {
  const { SCHEDULES } = require('../screenshots/demo/agenda.js');
  const names = new Set(buildLedger().map(e => e.payee).filter(Boolean));
  for (const s of SCHEDULES) if (s[6]?.payee) names.add(s[6].payee);
  return [...names].sort();
}

module.exports = { demoParameters, schemaDefaults, setPath, categoryNames, bookPayeeNames };
