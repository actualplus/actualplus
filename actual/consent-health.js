'use strict';
// @ts-check
// consent-health.js — domínio puro, sem I/O. Prioridade de estado documentada
// no spec P1: revogado > autorização vencida > expirado > erro de login >
// desatualizado > aguardando o usuário > expirando > autorização a vencer >
// atualizando (transitório, só informativo) > conectado.

const EXPIRY_WARNING_DAYS = 14;
/** Renovar a autorização exige entrar no painel da Pluggy: aviso mais longo. */
const AUTHORIZATION_WARNING_MS = 30 * 24 * 60 * 60 * 1000;
const EXPIRY_WARNING_MS = EXPIRY_WARNING_DAYS * 24 * 60 * 60 * 1000;

/** @param {any[]} consents @returns {string|null} */
function _mostRelevantExpiry(consents) {
  const datas = consents.map(c => Date.parse(c.expiresAt)).filter(Number.isFinite);
  if (!datas.length) return null;
  return new Date(Math.min(...datas)).toISOString();
}

/** @param {any[]} consents @returns {boolean} */
function _anyRevoked(consents) {
  return consents.some(c => typeof c.revokedAt === 'string' && c.revokedAt);
}

/**
 * @param {{itemId:string, institutionName:string,
 *   itemStatus: {status:string,executionStatus:string|null,staleProducts?:StaleProduct[]}|null,
 *   authorization?: ItemAuthorization|null,
 *   consents: Array<{id:string,products:string[],expiresAt:string|null,revokedAt:string|null}>, now: Date}} input
 * @returns {ConsentStatus}
 */
function normalizeConsentStatus({ itemId, institutionName, itemStatus, consents, now, authorization = null }) {
  const products = [...new Set(consents.flatMap(c => c.products))];
  const expiresAt = _mostRelevantExpiry(consents);
  const base = { itemId, institutionName, products, expiresAt, revokedAt: null, sourceUpdatedAt: now.toISOString(),
    authorizationExpiresAt: authorization?.expiresAt ?? null, staleProducts: itemStatus?.staleProducts ?? [] };

  // `GET /items/{id}` → 404: a aplicação não enxerga o item. Com o conector
  // MeuPluggy isso é conexão sem a autorização OAuth da aplicação — reconectar
  // no Passport cria conexão nova e reproduz o problema. Falha de rede não
  // chega aqui (vira `failures` no pipeline, e o último sucesso fica). O nome
  // gravado continua `error`: o store descarta o documento INTEIRO se uma
  // entrada tiver estado desconhecido, e renomear apagaria o histórico.
  if (!itemStatus) return { ...base, state: 'error' };
  if (_anyRevoked(consents)) {
    const revokedAt = consents.find(c => c.revokedAt)?.revokedAt ?? null;
    return { ...base, state: 'revoked', revokedAt };
  }
  const authorizationMs = authorization?.expiresAt ? Date.parse(authorization.expiresAt) - now.getTime() : null;
  if (authorization?.expired || (authorizationMs !== null && authorizationMs <= 0)) {
    return { ...base, state: 'authorization-expired' };
  }
  const expiredMs = expiresAt !== null ? Date.parse(expiresAt) - now.getTime() : null;
  if (expiredMs !== null && expiredMs <= 0) return { ...base, state: 'consent-expired' };
  if (itemStatus.status === 'LOGIN_ERROR') return { ...base, state: 'login-error' };
  if (itemStatus.status === 'OUTDATED') return { ...base, state: 'outdated' };
  if (itemStatus.status === 'WAITING_USER_INPUT') return { ...base, state: 'waiting-user-input' };
  if (!consents.length) return { ...base, state: 'no-consent' };
  if (expiredMs !== null && expiredMs <= EXPIRY_WARNING_MS) return { ...base, state: 'consent-expiring' };
  if (authorizationMs !== null && authorizationMs <= AUTHORIZATION_WARNING_MS) return { ...base, state: 'authorization-expiring' };
  if (itemStatus.status === 'UPDATING') return { ...base, state: 'updating' };
  return { ...base, state: 'connected' };
}

/**
 * Autorização a usar: a lida agora ou, sem leitura, a data conhecida. Depois de vencer
 * as listas voltam vazias e o espelho deixa de ser encontrado; sem a data guardada o
 * vencimento sumiria justo quando importa.
 * @param {ItemAuthorization|null} fetched @param {ConsentStatus|null|undefined} previous
 * @returns {ItemAuthorization|null}
 */
function carryAuthorization(fetched, previous) {
  if (fetched) return fetched;
  const expired = previous?.state === 'authorization-expired';
  const expiresAt = previous?.authorizationExpiresAt ?? null;
  return expired || expiresAt ? { expiresAt, expired } : null;
}

/** Estados em que a Pluggy responde 200 com lista vazia sem que o dado tenha acabado. */
const BLIND_STATES = new Set(['authorization-expired', 'consent-expired', 'revoked', 'login-error', 'error']);

/**
 * Lista vazia onde havia dado: `true` quando não serve de prova de que acabou. Fatura e
 * investimento guardam histórico (posição resgatada continua na resposta) e nunca
 * esvaziam de verdade; dívida quitada some, então só é suspeita com a conexão cega ou
 * o produto sem atualizar.
 * @param {{product:'bills'|'investments'|'loans', rawCount:number, previousCount:number,
 *   status?:ConsentStatus|null}} input
 * @returns {boolean}
 */
function isSuspectEmpty({ product, rawCount, previousCount, status = null }) {
  if (rawCount > 0 || previousCount === 0) return false;
  if (product !== 'loans') return true;
  return !!status && (BLIND_STATES.has(status.state)
    || (status.staleProducts ?? []).some(entry => entry.product === 'loans'));
}

/**
 * Descarta o status de item que a descoberta não vê mais. O store é
 * write-once-por-sucesso e nada o poda: reconectar uma instituição no
 * Passport cria um itemId NOVO, e o anterior fica ali para sempre — a
 * instituição pode acumular vários, todos publicados na página Configuração
 * como linhas "Indisponível" com botão "Reconectar" que não leva a lugar
 * nenhum. Filtrar na LEITURA, não podar o arquivo: o registro é o fato do que
 * foi observado; o que muda é só o que vale a pena mostrar.
 *
 * Catálogo vazio NÃO esconde nada (`state.json` novo, descoberta que ainda não
 * rodou): sem saber quais itens existem, esconder seria pior do que mostrar
 * demais. Por isso quem chama precisa passar o catálogo VIVO — nunca uma lista
 * de itens configurada à mão (a extinta `pluggy.itemIds`), que envelhecia em
 * silêncio a cada reconexão.
 * @param {ConsentStatus[]} statuses
 * @param {PluggyItemDescriptor[]} catalogItems
 * @returns {ConsentStatus[]}
 */
function filterLiveConsentStatuses(statuses, catalogItems) {
  if (!Array.isArray(catalogItems) || catalogItems.length === 0) return statuses;
  const vivos = new Set(catalogItems.map(item => item?.id).filter(Boolean));
  return statuses.filter(s => vivos.has(s.itemId));
}

/** Projeção pública (allowlist) para HTTP — mesmo papel de
 * `publicFinancialProfile` (actual/financial-profile.js): mesmo que
 * `consentHealthStore.read()` um dia devolva algo fora do shape normal (bug
 * futuro, leitura corrompida), esta função é quem decide o que sai no ar.
 * @param {ConsentStatus} status @returns {ConsentStatus} */
function publicConsentStatus(status) {
  return {
    itemId: status.itemId,
    institutionName: status.institutionName,
    state: status.state,
    products: status.products,
    expiresAt: status.expiresAt,
    revokedAt: status.revokedAt,
    sourceUpdatedAt: status.sourceUpdatedAt,
    authorizationExpiresAt: status.authorizationExpiresAt ?? null,
    staleProducts: (status.staleProducts ?? []).map(({ product, lastUpdatedAt }) => ({ product, lastUpdatedAt })),
  };
}

module.exports = { normalizeConsentStatus, carryAuthorization, isSuspectEmpty, EXPIRY_WARNING_DAYS, publicConsentStatus, filterLiveConsentStatuses };
