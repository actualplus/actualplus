'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { normalizeConsentStatus, EXPIRY_WARNING_DAYS, publicConsentStatus, carryAuthorization, isSuspectEmpty, filterLiveConsentStatuses } = require('../actual/consent-health.js');

const NOW = new Date('2026-08-25T12:00:00.000Z');

test('revogado vence qualquer outro estado', () => {
  const status = normalizeConsentStatus({
    itemId: 'item-1', institutionName: 'CEF',
    itemStatus: { status: 'LOGIN_ERROR', executionStatus: 'INVALID_CREDENTIALS' },
    consents: [{ id: 'c1', products: ['ACCOUNTS'], expiresAt: '2026-12-01T00:00:00.000Z', revokedAt: '2026-08-20T00:00:00.000Z' }],
    now: NOW,
  });
  assert.equal(status.state, 'revoked');
});

test('sem nenhum consentimento é estado válido, não erro', () => {
  const status = normalizeConsentStatus({
    itemId: 'item-1', institutionName: 'CEF',
    itemStatus: { status: 'UPDATED', executionStatus: 'SUCCESS' },
    consents: [], now: NOW,
  });
  assert.equal(status.state, 'no-consent');
});

test('erro de login vence expiração distante', () => {
  const status = normalizeConsentStatus({
    itemId: 'item-1', institutionName: 'CEF',
    itemStatus: { status: 'LOGIN_ERROR', executionStatus: 'INVALID_CREDENTIALS' },
    consents: [{ id: 'c1', products: ['ACCOUNTS'], expiresAt: '2027-01-01T00:00:00.000Z', revokedAt: null }],
    now: NOW,
  });
  assert.equal(status.state, 'login-error');
});

test('expirando dentro da janela de 14 dias', () => {
  const status = normalizeConsentStatus({
    itemId: 'item-1', institutionName: 'CEF',
    itemStatus: { status: 'UPDATED', executionStatus: 'SUCCESS' },
    consents: [{ id: 'c1', products: ['ACCOUNTS'], expiresAt: '2026-09-05T00:00:00.000Z', revokedAt: null }],
    now: NOW,
  });
  assert.equal(status.state, 'consent-expiring');
  assert.equal(EXPIRY_WARNING_DAYS, 14);
});

test('conectado quando tudo está bem e a expiração está longe', () => {
  const status = normalizeConsentStatus({
    itemId: 'item-1', institutionName: 'CEF',
    itemStatus: { status: 'UPDATED', executionStatus: 'SUCCESS' },
    consents: [{ id: 'c1', products: ['ACCOUNTS'], expiresAt: '2027-06-01T00:00:00.000Z', revokedAt: null }],
    now: NOW,
  });
  assert.equal(status.state, 'connected');
  assert.deepEqual(status.products, ['ACCOUNTS']);
});

test('item inexistente vira estado error, sem inventar conectado', () => {
  const status = normalizeConsentStatus({ itemId: 'item-1', institutionName: 'CEF', itemStatus: null, consents: [], now: NOW });
  assert.equal(status.state, 'error');
});

// ─── publicConsentStatus — allowlist para o HTTP ───────────────────────────
// Mesmo papel de `publicFinancialProfile` (actual/financial-profile.js):
// projeta só os campos que o frontend precisa, mesmo que o objeto de entrada
// carregue algo a mais (leitura corrompida, bug futuro em normalizeConsentStatus).

test('publicConsentStatus projeta só os campos da allowlist', () => {
  /** @type {any} */
  const dirty = {
    itemId: 'item-1', institutionName: 'CEF', state: 'connected',
    products: ['ACCOUNTS'], expiresAt: null, revokedAt: null,
    sourceUpdatedAt: '2026-08-25T10:00:00.000Z',
    pluggyAccountUuid: 'uuid-pluggy-secreto', ownerTaxNumber: '00000000000',
  };
  const clean = publicConsentStatus(dirty);
  assert.deepEqual(clean, {
    itemId: 'item-1', institutionName: 'CEF', state: 'connected',
    products: ['ACCOUNTS'], expiresAt: null, revokedAt: null,
    sourceUpdatedAt: '2026-08-25T10:00:00.000Z', authorizationExpiresAt: null, staleProducts: [],
  });
  assert.equal('pluggyAccountUuid' in clean, false);
  assert.equal('ownerTaxNumber' in clean, false);
});

// ─── filterLiveConsentStatuses — item que a descoberta não vê mais ─────────
// Reconexão no meu.pluggy.ai troca o itemId, e o store não poda nada: em
// 08/09/2026 a Toro tinha TRÊS entradas, duas delas de itens que a API já
// respondia 404, todas publicadas como "Indisponível" + "Reconectar".

/** @param {string} itemId @param {string} institutionName @returns {any} */
function _status(itemId, institutionName) {
  return {
    itemId, institutionName, state: 'error', products: [],
    expiresAt: null, revokedAt: null, sourceUpdatedAt: NOW.toISOString(),
  };
}

test('esconde o item fora do catálogo e mantém o vivo', () => {
  const statuses = [
    _status('toro-velho', 'Toro Investimentos'),
    _status('toro-novo', 'Toro Investimentos'),
    _status('cef', 'Caixa Econômica Federal'),
  ];
  const vivos = filterLiveConsentStatuses(statuses, [
    { id: 'toro-novo', institutionName: 'Toro Investimentos' },
    { id: 'cef', institutionName: 'Caixa Econômica Federal' },
  ]);
  assert.deepEqual(vivos.map(s => s.itemId), ['toro-novo', 'cef']);
});

test('catálogo vazio não esconde nada — sem saber quem vive, mostrar demais é o menos pior', () => {
  const statuses = [_status('toro-velho', 'Toro Investimentos')];
  assert.deepEqual(filterLiveConsentStatuses(statuses, []), statuses);
  assert.deepEqual(filterLiveConsentStatuses(statuses, /** @type {any} */ (null)), statuses);
  assert.deepEqual(filterLiveConsentStatuses(statuses, /** @type {any} */ (undefined)), statuses);
});

test('catálogo sem interseção esconde tudo, sem inventar entrada', () => {
  const statuses = [_status('toro-velho', 'Toro Investimentos')];
  assert.deepEqual(filterLiveConsentStatuses(statuses, [{ id: 'outro', institutionName: 'Outro' }]), []);
});

test('descritor sem id no catálogo não vira curinga', () => {
  const statuses = [_status('toro-velho', 'Toro Investimentos'), _status('cef', 'Conta Corrente A')];
  const vivos = filterLiveConsentStatuses(statuses, /** @type {any} */ ([{ id: null }, { id: 'cef' }]));
  assert.deepEqual(vivos.map(s => s.itemId), ['cef']);
});

// ─── Autorização da aplicação (item-espelho) ───────────────────────────────

/** @param {any} authorization @param {any} [extra] */
function _comAutorizacao(authorization, extra = {}) {
  return normalizeConsentStatus({
    itemId: 'item-1', institutionName: 'CEF', itemStatus: { status: 'UPDATED', executionStatus: 'SUCCESS' },
    consents: [{ id: 'c1', products: ['ACCOUNTS'], expiresAt: null, revokedAt: null }], now: NOW, authorization, ...extra,
  });
}

test('autorização: longe fica conectado, a 30 dias avisa, vencida não fica conectada', () => {
  const em = dias => ({ expiresAt: new Date(NOW.getTime() + dias * 86_400_000).toISOString(), expired: false });
  assert.equal(_comAutorizacao(em(31)).state, 'connected');
  assert.equal(_comAutorizacao(em(30)).state, 'authorization-expiring');
  assert.equal(_comAutorizacao(em(0)).state, 'authorization-expired');
  assert.equal(_comAutorizacao({ expiresAt: null, expired: true }).state, 'authorization-expired');
  assert.equal(_comAutorizacao(null).state, 'connected');
});

test('autorização vencida vence a falta de consentimento, e o item sem acesso continua error', () => {
  const vencida = { expiresAt: '2026-08-01T00:00:00.000Z', expired: false };
  assert.equal(_comAutorizacao(vencida, { consents: [] }).state, 'authorization-expired');
  assert.equal(_comAutorizacao(vencida, { itemStatus: null }).state, 'error');
});

test('sem leitura do espelho vale a data guardada; leitura nova prevalece', () => {
  const anterior = _comAutorizacao({ expiresAt: '2026-08-01T00:00:00.000Z', expired: false });
  assert.equal(_comAutorizacao(carryAuthorization(null, anterior)).state, 'authorization-expired');
  const nova = { expiresAt: '2027-08-01T00:00:00.000Z', expired: false };
  assert.equal(_comAutorizacao(carryAuthorization(nova, anterior)).state, 'connected');
  assert.equal(carryAuthorization(null, undefined), null);
});

test('vazio suspeito: fatura e investimento sempre, dívida só com a conexão cega ou sem atualizar', () => {
  const ok = _comAutorizacao(null);
  const cega = _comAutorizacao({ expiresAt: null, expired: true });
  const parada = { ...ok, staleProducts: [{ product: 'loans', lastUpdatedAt: null }] };
  const vazio = (product, status, previousCount = 2) => isSuspectEmpty({ product, rawCount: 0, previousCount, status });
  assert.equal(vazio('bills', ok), true);
  assert.equal(vazio('investments', null), true);
  assert.equal(vazio('loans', ok), false);
  assert.equal(vazio('loans', cega), true);
  assert.equal(vazio('loans', parada), true);
  assert.equal(vazio('bills', cega, 0), false);
  assert.equal(isSuspectEmpty({ product: 'bills', rawCount: 1, previousCount: 2, status: cega }), false);
});

const statusFor = (itemStatus, consents, extra = {}) => normalizeConsentStatus({
  itemId: 'item-1', institutionName: 'CEF', itemStatus, consents, now: NOW, ...extra,
});
const consentIn = days => ({ id: 'c1', products: ['ACCOUNTS'], revokedAt: null,
  expiresAt: new Date(NOW.getTime() + days * 86_400_000).toISOString() });

test('item aguardando o usuário vira waiting-user-input, antes de conectado e dos avisos de expiração', () => {
  const item = { status: 'WAITING_USER_INPUT', executionStatus: 'WAITING_USER_INPUT' };
  assert.equal(statusFor(item, [consentIn(300)]).state, 'waiting-user-input');
  assert.equal(statusFor(item, [consentIn(3)]).state, 'waiting-user-input');
  assert.equal(statusFor(item, [consentIn(300)], { authorization: { expiresAt: '2026-09-05T00:00:00.000Z', expired: false } }).state, 'waiting-user-input');
});

test('item em atualização vira updating só quando nada mais grave se aplica', () => {
  const item = { status: 'UPDATING', executionStatus: 'CREATING' };
  assert.equal(statusFor(item, [consentIn(300)]).state, 'updating');
  assert.equal(statusFor(item, [consentIn(3)]).state, 'consent-expiring');
  assert.equal(statusFor(item, [consentIn(300)], { authorization: { expiresAt: '2026-09-05T00:00:00.000Z', expired: false } }).state, 'authorization-expiring');
  assert.equal(statusFor(item, []).state, 'no-consent');
});

test('consentimento vencido, revogado e autorização vencida vencem os novos estados', () => {
  const expired = { ...consentIn(-1) };
  const revoked = { ...consentIn(300), revokedAt: '2026-08-20T00:00:00.000Z' };
  for (const status of ['UPDATING', 'WAITING_USER_INPUT']) {
    const item = { status, executionStatus: null };
    assert.equal(statusFor(item, [expired]).state, 'consent-expired');
    assert.equal(statusFor(item, [revoked]).state, 'revoked');
    assert.equal(statusFor(item, [consentIn(300)], { authorization: { expiresAt: null, expired: true } }).state, 'authorization-expired');
  }
});

test('os novos estados chegam intactos à projeção pública', () => {
  const publico = statusFor({ status: 'WAITING_USER_INPUT', executionStatus: null }, [consentIn(300)]);
  assert.equal(publicConsentStatus(publico).state, 'waiting-user-input');
});
