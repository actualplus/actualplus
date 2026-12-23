'use strict';
// @ts-check
// pluggy/secret.js — Validade do clientSecret da Pluggy. A API não informa a
// validade: ela vem da data de geração (180 dias), exceto os secrets gerados antes
// do corte de 24/11/2026, que vencem todos em 24/11/2027 (com ou sem data). Sem I/O.

const dates = require('../lib/dates.js');

const DIA_MS = 86_400_000;
const VIDA_DIAS = 180;
/** Dias antes do vencimento em que o aviso começa. */
const AVISO_DIAS = 14;
/** Secrets gerados antes desta data seguem a regra antiga (regra da Pluggy). */
const CORTE_REGRA_ANTIGA_MS = Date.UTC(2026, 10, 24);
/** Data em que vencem juntos os secrets gerados antes do corte. */
const VENCIMENTO_REGRA_ANTIGA_MS = Date.UTC(2027, 10, 24);

/** Códigos tipados de falha de /auth que a Pluggy devolve em `codeDescription`. */
const FALHA_POR_CODIGO = Object.freeze({
  CLIENT_SECRET_EXPIRED: 'pluggy-secret-expired',
  CLIENT_KEYS_UNAUTHORIZED: 'pluggy-keys-unauthorized',
  CLIENT_DISABLED: 'pluggy-client-disabled',
});
/** @type {Set<string>} */
const CODIGOS_DE_FALHA = new Set(Object.values(FALHA_POR_CODIGO));

/**
 * @param {unknown} criadoEm ISO (YYYY-MM-DD ou completo)
 * @returns {{expiraEm: string, presumido: boolean}}
 */
function vencimentoDoSecret(criadoEm) {
  const criado = typeof criadoEm === 'string' && criadoEm.trim() ? Date.parse(criadoEm.trim()) : NaN;
  const regraAntiga = new Date(VENCIMENTO_REGRA_ANTIGA_MS).toISOString();
  if (Number.isNaN(criado)) return { expiraEm: regraAntiga, presumido: true };
  if (criado < CORTE_REGRA_ANTIGA_MS) return { expiraEm: regraAntiga, presumido: false };
  return { expiraEm: new Date(criado + VIDA_DIAS * DIA_MS).toISOString(), presumido: false };
}

/**
 * Situação do secret: `daysLeft` conta dias de calendário (BRT) até a data exibida em `expiresOn`;
 * falha observada na /auth vence o calendário.
 * @param {{criadoEm?: unknown, agora: Date, falha?: string|null}} entrada
 * @returns {{state: string, daysLeft: number, expiresOn: string, presumido: boolean}}
 */
function statusDoSecret({ criadoEm, agora, falha }) {
  const { expiraEm, presumido } = vencimentoDoSecret(criadoEm);
  const restante = Date.parse(expiraEm) - agora.getTime();
  const expiresOn = expiraEm.slice(0, 10);
  const daysLeft = dates.daysBetween(dates.isoDateBRT(agora), expiresOn);
  let state = 'ok';
  if (falha && CODIGOS_DE_FALHA.has(falha)) state = falha;
  else if (restante <= 0) state = 'expired';
  else if (daysLeft <= AVISO_DIAS) state = 'expiring';
  return { state, daysLeft, expiresOn, presumido };
}

module.exports = {
  VIDA_DIAS, AVISO_DIAS, FALHA_POR_CODIGO, CODIGOS_DE_FALHA, vencimentoDoSecret, statusDoSecret,
};
