'use strict';
// @ts-check
// pluggy/api.js — Cliente de leitura da API oficial da Pluggy (api.pluggy.ai).
// Autentica com PLUGGY_CLIENT_ID/PLUGGY_CLIENT_SECRET via conector MeuPluggy
// (grátis para uso pessoal — dashboard.pluggy.ai), reaproveitando os mesmos
// itens já conectados no Passport/Meu Pluggy. Usado por pluggy/extract.js para ler
// contas, transações, investimentos e identidade.
//
// O Actual+ não força coleta: os itens do conector Meu Pluggy são atualizados
// pelo próprio Pluggy/Passport, e a coleta manual no banco é pedida no Passport
// quando necessário. PATCH /items/{id} retorna 400 "MeuPluggy item cant be
// updated" nesses espelhos.
//
// A API oficial é item-id-cêntrica: a conta pessoal não lista itens
// (GET /v2/items não está disponível). pluggy/extract.js e as leituras
// complementares operam sobre o catálogo preservado ou IDs registrados na
// configuração (`resolvePluggyItems`), um a um.

const config = require('../config/config.js');
const { request, loadState, saveState } = require('../lib/utils.js');
const { randomUUID } = require('node:crypto');
const { redigirSegredos } = require('../lib/segredos.js');
const { FALHA_POR_CODIGO } = require('./secret.js');
const { bancoDaConta } = require('./compe.js');

const PLUGGY_API_BASE   = 'https://api.pluggy.ai';
const API_KEY_TTL_MS    = 2 * 60 * 60 * 1000; // 2h — validade documentada da apiKey
const API_KEY_BUFFER_MS = 5 * 60 * 1000;      // renova 5min antes de expirar

let _apiKey          = null;
let _apiKeyExpiresAt = 0;
let _authEmVoo       = null;
/** Última falha tipada de /auth (código) ou null após sucesso; undefined = nada observado. */
let _falhaAuth       = undefined;

const MAX_TENTATIVAS   = 3;
const ESPERA_BASE_MS   = 500;
const ESPERA_JITTER_MS = 250;
const ESPERA_TETO_MS   = 60_000;

const _tempo = {
  dormir: ms => new Promise(r => setTimeout(r, ms)),
  agora:   () => Date.now(),
  sorteio: Math.random,
};

/**
 * Substitui espera, relógio e sorteio do backoff (uso em testes).
 * @param {{dormir?: (ms:number)=>Promise<void>, agora?: ()=>number, sorteio?: ()=>number}} sobras
 */
function _setTemporizacao(sobras) {
  Object.assign(_tempo, sobras);
}

/**
 * Corpo de erro para a mensagem de log/auditoria. A redação vem ANTES do
 * corte: truncar primeiro poderia deixar o prefixo de uma credencial entre
 * aspas sem a aspa de fechamento.
 * @param {unknown} body
 * @returns {string}
 */
function _corpoDoErro(body) {
  return redigirSegredos(JSON.stringify(body)).slice(0, 200);
}

/**
 * Sufixo com o x-request-id da resposta (identificador opaco de suporte).
 * @param {any} resp
 * @returns {string}
 */
function _sufixoRequestId(resp) {
  const id = resp?.headers?.['x-request-id'];
  return typeof id === 'string' && /^[\w.-]{1,100}$/.test(id) ? ` (x-request-id ${id})` : '';
}

/**
 * Reseta o cache da apiKey (uso em testes).
 */
function _resetApiKeyCache() {
  _apiKey = null;
  _apiKeyExpiresAt = 0;
  _authEmVoo = null;
  _falhaAuth = undefined;
}

/**
 * O que a /auth mostrou sobre as credenciais neste processo: `falha` é o código
 * tipado, `null` quando autenticou, `undefined` quando nada foi observado
 * (inclui erro genérico de rede ou 5xx, que não diz nada sobre o secret).
 * @returns {{falha: string|null|undefined}}
 */
function estadoDaAutenticacao() {
  return { falha: _falhaAuth };
}

async function _autenticar() {
  const { clientId, clientSecret } = config.pluggy;
  if (!clientId || !clientSecret)
    throw new Error('Credenciais da Pluggy ausentes — preencha Client ID e Client Secret em /configuracao → Pluggy.');

  let resp;
  try {
    resp = await request(`${PLUGGY_API_BASE}/auth`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      { clientId, clientSecret }
    );
  } catch (e) {
    throw Object.assign(new Error(`Pluggy /auth falhou: ${e.message}`), { apiOutage: true });
  }
  if (resp.status >= 400) {
    const descricao = resp.body?.codeDescription;
    const code = typeof descricao === 'string' && Object.hasOwn(FALHA_POR_CODIGO, descricao)
      ? FALHA_POR_CODIGO[descricao] : null;
    if (code) {
      _falhaAuth = code;
      throw Object.assign(new Error(`Pluggy /auth recusou as credenciais (${code})${_sufixoRequestId(resp)}`),
        { code, apiOutage: false });
    }
    throw Object.assign(
      new Error(`Pluggy /auth → ${resp.status}: ${_corpoDoErro(resp.body)}${_sufixoRequestId(resp)}`),
      { apiOutage: resp.status >= 500 },
    );
  }

  const apiKey = resp.body?.apiKey;
  if (!apiKey) throw new Error('Pluggy /auth não retornou apiKey.');

  _falhaAuth       = null;
  _apiKey          = apiKey;
  _apiKeyExpiresAt = _tempo.agora() + API_KEY_TTL_MS;
  return apiKey;
}

/**
 * Garante uma apiKey válida, renovando via POST /auth quando ausente ou perto
 * de expirar (buffer de 5min). Chamadas concorrentes com cache vazio dividem a
 * mesma requisição; a promessa é descartada ao terminar, com sucesso ou falha.
 * @returns {Promise<string>}
 */
async function _ensureApiKey() {
  // Demo: Open Finance nunca é chamado (sem credenciais e sem rede).
  require('../lib/demo.js').assertAvailable('pluggy');
  if (_apiKey && (_apiKeyExpiresAt - _tempo.agora()) > API_KEY_BUFFER_MS) return _apiKey;
  if (!_authEmVoo) {
    const emVoo = _autenticar().finally(() => { if (_authEmVoo === emVoo) _authEmVoo = null; });
    _authEmVoo = emVoo;
  }
  return _authEmVoo;
}

/**
 * Espera pedida pelo servidor (Retry-After ou RateLimit-Reset), em ms.
 * @param {Record<string, any>|undefined} headers
 * @returns {number|null} null quando não há cabeçalho utilizável
 */
function _esperaPedida(headers) {
  for (const nome of ['retry-after', 'ratelimit-reset']) {
    const valor = String(headers?.[nome] ?? '').trim();
    if (!valor) continue;
    if (/^\d+(\.\d+)?$/.test(valor)) return Math.round(Number(valor) * 1000);
    const data = Date.parse(valor);
    if (!Number.isNaN(data)) return Math.max(0, data - _tempo.agora());
  }
  return null;
}

/**
 * Backoff antes da nova tentativa; null quando a espera pedida passa do teto.
 * @param {any} resp
 * @param {number} tentativa 1 para a primeira falha
 * @returns {number|null}
 */
function _proximaEspera(resp, tentativa) {
  const pedida = _esperaPedida(resp.headers);
  if (pedida != null) return pedida > ESPERA_TETO_MS ? null : pedida;
  return ESPERA_BASE_MS * 2 ** (tentativa - 1) + Math.floor(_tempo.sorteio() * ESPERA_JITTER_MS);
}

function _transitorio(status) {
  return status === 429 || status >= 500;
}

async function _getComRetentativa(apiKey, endpoint, { timeoutMs, noRetry }) {
  for (let tentativa = 1; ; tentativa++) {
    const resp = await request(`${PLUGGY_API_BASE}${endpoint}`,
      { method: 'GET', headers: { 'X-API-KEY': apiKey }, timeoutMs, noRetry }
    );
    if (noRetry || !_transitorio(resp.status) || tentativa >= MAX_TENTATIVAS) return resp;
    const espera = _proximaEspera(resp, tentativa);
    if (espera == null) return resp;
    await _tempo.dormir(espera);
  }
}

/**
 * GET autenticado. Sob 401/403 descarta a chave em cache, renova por /auth e
 * repete UMA vez; 429 e 5xx repetem com backoff (até 3 tentativas).
 * @param {string} apiKey
 * @param {string} endpoint
 * @param {{timeoutMs?:number, noRetry?:boolean}} [options]
 */
async function _apiGet(apiKey, endpoint, { timeoutMs, noRetry } = {}) {
  let resp = await _getComRetentativa(apiKey, endpoint, { timeoutMs, noRetry });
  if (resp.status === 401 || resp.status === 403) {
    if (_apiKey === apiKey) { _apiKey = null; _apiKeyExpiresAt = 0; }
    const nova = await _ensureApiKey();
    resp = await _getComRetentativa(nova, endpoint, { timeoutMs, noRetry });
  }
  if (resp.status === 404) return null;
  if (resp.status >= 400)
    throw Object.assign(
      new Error(`Pluggy ${endpoint} → ${resp.status}: ${_corpoDoErro(resp.body)}${_sufixoRequestId(resp)}`),
      { status: resp.status },
    );
  return resp.body;
}

/**
 * Estado atual do item (status, executionStatus, lastUpdatedAt). Timeout curto
 * e sem nova tentativa: quem acompanha repete a cada rodada.
 * @param {string} itemId
 * @returns {Promise<any|null>} null quando o item não existe
 */
async function getItemStatus(itemId) {
  const apiKey = await _ensureApiKey();
  return _apiGet(apiKey, `/items/${encodeURIComponent(itemId)}`, { timeoutMs: 8_000, noRetry: true });
}

/**
 * Identificador estável desta instalação para a Pluggy (`options.clientUserId`):
 * gerado uma vez e guardado no estado, nunca derivado de dado pessoal.
 * @returns {string}
 */
function _clientUserId() {
  const gravado = loadState().pluggyClientUserId;
  if (typeof gravado === 'string' && gravado) return gravado;
  const novo = randomUUID();
  saveState({ pluggyClientUserId: novo });
  return novo;
}

/**
 * POST autenticado. Sob 401/403 renova a apiKey e repete uma vez. A mensagem de
 * erro traz só o status: o corpo pode conter o token recém-emitido.
 * @param {string} endpoint
 * @param {Record<string, any>} body
 * @returns {Promise<any>}
 */
async function _apiPost(endpoint, body) {
  const enviar = chave => request(`${PLUGGY_API_BASE}${endpoint}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-KEY': chave }, timeoutMs: 10_000, noRetry: true },
    body);
  const apiKey = await _ensureApiKey();
  let resp = await enviar(apiKey);
  if (resp.status === 401 || resp.status === 403) {
    if (_apiKey === apiKey) { _apiKey = null; _apiKeyExpiresAt = 0; }
    resp = await enviar(await _ensureApiKey());
  }
  if (resp.status >= 400) {
    throw Object.assign(new Error(`Pluggy ${endpoint} → ${resp.status}${_sufixoRequestId(resp)}`),
      { status: resp.status });
  }
  return resp.body;
}

/**
 * Connect token do widget (vale 30 min). Com `itemId` o widget abre em modo de
 * atualização daquele item. `clientUserId` só vale dentro de `options`: na raiz
 * a Pluggy o descarta sem erro.
 * @param {{itemId?:string}} [params]
 * @returns {Promise<string>}
 */
async function criarConnectToken({ itemId } = {}) {
  const corpo = { ...(itemId ? { itemId } : {}), options: { clientUserId: _clientUserId() } };
  const resposta = await _apiPost('/connect_token', corpo);
  const token = resposta?.accessToken;
  if (typeof token !== 'string' || !token) throw new Error('Pluggy /connect_token não retornou accessToken.');
  return token;
}

/**
 * Instituição de uma conta: a que a própria conta declara; sem isso, a do conector do item.
 * @param {any} conta @param {string} reserva @returns {string}
 */
function _instituicaoDaConta(conta, reserva) {
  const nome = conta?.institution?.name ?? conta?.marketingName;
  return typeof nome === 'string' && nome.trim() ? nome.trim() : reserva;
}

/**
 * Contas do item, reduzidas ao que a tela mostra. `last4` é o final do número; ausente
 * quando a Pluggy não o informa (nunca inventado).
 * @param {string} itemId
 * @param {string} [instituicaoDoItem] nome do conector, usado quando a conta não declara o seu
 * @returns {Promise<PluggyItemAccount[]>}
 */
async function listarContasDoItem(itemId, instituicaoDoItem = '') {
  const apiKey = await _ensureApiKey();
  const resp = await _apiGet(apiKey, `/accounts?itemId=${encodeURIComponent(itemId)}`, { timeoutMs: 8_000, noRetry: true });
  const lista = Array.isArray(resp?.results) ? resp.results : [];
  return lista.map(c => {
    const digitos = String(c.number ?? '').replace(/\D/g, '');
    return {
      id: String(c.id),
      name: String(c.name ?? ''),
      type: String(c.type ?? ''),
      institution: _instituicaoDaConta(c, instituicaoDoItem),
      bank: bancoDaConta(c),
      last4: digitos.length >= 4 ? digitos.slice(-4) : null,
      balance: typeof c.balance === 'number' && Number.isFinite(c.balance) ? c.balance : null,
      currency: typeof c.currencyCode === 'string' && c.currencyCode ? c.currencyCode : null,
    };
  });
}

module.exports = {
  PLUGGY_API_BASE,
  _ensureApiKey, _resetApiKeyCache, estadoDaAutenticacao, _setTemporizacao, _apiGet, getItemStatus, criarConnectToken, listarContasDoItem,
};
