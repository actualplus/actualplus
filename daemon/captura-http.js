'use strict';
// @ts-check
// Fronteira HTTP da captura pelo iPhone.
//
//   POST /api/captura                    → token Bearer do aparelho (sem cookie)
//   GET  /api/captura/config             → sessão (Configuração)
//   POST /api/captura/tokens             → cria token; o texto claro sai SÓ aqui
//   POST /api/captura/tokens/revoke      → revoga
//   POST /api/captura/cartoes            → mapeia cartão → conta
//   POST /api/captura/pendentes/lancar   → mapeia e lança um item "a classificar"
//
// A rota do aparelho é a única `/api/*` sem sessão além de `/api/health`, e
// ela NÃO aceita cookie: quem não manda Bearer válido recebe 401 sem detalhe.

const { createCaptura } = require('./captura.js');

const RL_JANELA_MS = 60 * 1000;
const RL_MAX = 30;
const RL_BLOQUEIO_MS = 60 * 1000;
const FILA_CHEIA_RETRY_S = 300;
const BEARER = /^Bearer\s+(\S{16,200})$/i;

/** @returns {{check: (id: string) => boolean, reset: () => void}} */
function createCapturaLimiter() {
  /** @type {Map<string, {count: number, inicio: number, bloqueadoAte: number}>} */
  const porToken = new Map();
  return {
    check(id) {
      const agora = Date.now();
      let entrada = porToken.get(id);
      if (!entrada) {
        entrada = { count: 0, inicio: agora, bloqueadoAte: 0 };
        porToken.set(id, entrada);
      }
      if (agora < entrada.bloqueadoAte) return false;
      if (agora - entrada.inicio > RL_JANELA_MS) { entrada.count = 0; entrada.inicio = agora; }
      entrada.count++;
      if (entrada.count > RL_MAX) { entrada.bloqueadoAte = agora + RL_BLOQUEIO_MS; return false; }
      return true;
    },
    reset() { porToken.clear(); },
  };
}

/** Estado do módulo; os testes trocam o serviço e zeram o limitador por aqui.
 * @type {{servico: ReturnType<typeof createCaptura>|null, limiter: ReturnType<typeof createCapturaLimiter>}} */
const estado = { servico: null, limiter: createCapturaLimiter() };

/** @returns {ReturnType<typeof createCaptura>} */
function capturaServico() {
  estado.servico ??= createCaptura();
  return estado.servico;
}

/** @param {import('node:http').ServerResponse} res @param {number} status @param {any} body */
function responder(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
  });
  res.end(data);
}

/**
 * Rota do aparelho. Sem cookie, sem sessão: o Bearer é a única credencial.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {URL} _url
 * @param {{json: Function, readJsonStrict: Function, warn: Function}} helpers
 */
async function handleCapturaRequest(req, res, _url, helpers) {
  const match = BEARER.exec(String(req.headers.authorization || '').trim());
  const token = match?.[1];
  const registro = token ? capturaServico().store.authenticateToken(token) : null;
  if (!registro) { responder(res, 401, { ok: false }); return; }
  if (!estado.limiter.check(registro.id)) {
    res.setHeader('Retry-After', String(Math.ceil(RL_BLOQUEIO_MS / 1000)));
    responder(res, 429, { ok: false, code: 'limite-de-requisicoes' });
    return;
  }
  let body;
  try { body = await helpers.readJsonStrict(req); }
  catch { responder(res, 400, { ok: false, code: 'json-invalido' }); return; }
  try {
    const result = await capturaServico().receber(body, registro);
    responder(res, result.status, result.body);
  } catch (error) {
    if (error?.code === 'sdk-busy') {
      responder(res, 409, { ok: false, code: 'sync-em-andamento' });
      return;
    }
    if (error?.code === 'fila-cheia') {
      res.setHeader('Retry-After', String(FILA_CHEIA_RETRY_S));
      responder(res, 503, { ok: false, code: 'fila-cheia' });
      return;
    }
    helpers.warn(`⚠️  Captura pelo iPhone falhou: ${error?.message || error}`);
    responder(res, 500, { ok: false, code: 'falha-ao-gravar' });
  }
}

/** @param {any} res @param {any} context @param {number} status @param {string} code */
function erro(res, context, status, code) {
  responder(res, status, { ok: false, code, error: context.t('config:captura.errors.' + code) });
}

/**
 * API da Configuração. Sempre autenticada por sessão e com corpo JSON estrito.
 * @param {'config'|'criar-token'|'revogar-token'|'mapear-cartao'|'lancar-pendente'} acao
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{readJsonStrict: Function, context: any, warn: Function}} helpers
 */
async function handleCapturaConfig(acao, req, res, helpers) {
  const servico = capturaServico();
  try {
    if (acao === 'config') { responder(res, 200, servico.configuracao()); return; }
    const body = await helpers.readJsonStrict(req);
    if (acao === 'criar-token') {
      if (typeof body?.label !== 'string') throw new TypeError('label inválido');
      const criado = servico.store.createToken(body.label);
      responder(res, 200, { ok: true, token: criado.token, registro: criado.registro });
      return;
    }
    if (acao === 'revogar-token') {
      if (!servico.store.revokeToken(String(body?.id || ''))) { erro(res, helpers.context, 404, 'token-nao-encontrado'); return; }
      responder(res, 200, { ok: true });
      return;
    }
    if (acao === 'mapear-cartao') {
      if (typeof body?.cartao !== 'string' || !body.cartao.trim()) { erro(res, helpers.context, 400, 'mapeamento-invalido'); return; }
      const contaId = typeof body?.contaId === 'string' ? body.contaId.trim() : null;
      if (contaId === '') { servico.store.setCartao(body.cartao, '', ''); responder(res, 200, { ok: true }); return; }
      const conta = servico.configuracao().contas.find((/** @type {any} */ c) => c.id === contaId);
      if (!conta) { erro(res, helpers.context, 400, 'mapeamento-invalido'); return; }
      servico.store.setCartao(body.cartao, conta.id, conta.rotulo);
      responder(res, 200, { ok: true });
      return;
    }
    const result = await servico.lancarPendente({ id: String(body?.id || ''), contaId: String(body?.contaId || ''), mapear: body?.mapear !== false });
    if (result.body.ok) { responder(res, result.status, result.body); return; }
    erro(res, helpers.context, result.status, result.body.code === 'pendente-nao-encontrado' ? 'pendente-nao-encontrado' : 'lancamento-invalido');
  } catch (error) {
    if (error?.code === 'sdk-busy') { erro(res, helpers.context, 409, 'sync-em-andamento'); return; }
    if (error instanceof TypeError || error instanceof SyntaxError || /too large/.test(String(error?.message))) {
      erro(res, helpers.context, 400, 'requisicao-invalida');
      return;
    }
    helpers.warn(`⚠️  Captura (Configuração) falhou: ${error?.message || error}`);
    erro(res, helpers.context, 500, 'falha');
  }
}

module.exports = {
  handleCapturaRequest, handleCapturaConfig, createCapturaLimiter,
  capturaServico, estado, RL_MAX, RL_JANELA_MS, BEARER,
};
