'use strict';
// @ts-check
// Estado da captura pelo iPhone, documento `captura` do banco único: tokens por
// aparelho (só o hash), mapeamento cartão → conta, fila "a classificar" e a
// memória de idempotência/gravações.
//
// Fora do `parameters.json` de propósito: token e mapeamento nascem de ações da
// tela (criar/revogar/mapear), não de campos do formulário, e o hash não pode
// entrar no documento que o `GET /api/config` devolve.
//
// Leitura inválida é tratada como vazia com aviso — o daemon não pode cair por
// um documento corrompido, e a próxima escrita substitui o conteúdo.

const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../config/config.js');
const { createDocumentStore, MANTER } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'captura.json');
const MAX_TOKENS = 50;
const MAX_PENDENTES = 500;
const PROCESSADAS_LIMITE = 2000;
const PROCESSADAS_DIAS = 180;
const GRAVADAS_DIAS = 180;
const TOUCH_MS = 60 * 1000;

/** @param {string} token @returns {string} */
function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/** @param {unknown} value */
function isObj(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {any} t */
function isToken(t) {
  return isObj(t) && typeof t.id === 'string' && typeof t.label === 'string'
    && typeof t.hash === 'string' && /^[0-9a-f]{64}$/.test(t.hash)
    && typeof t.createdAt === 'string' && Number.isFinite(Date.parse(t.createdAt))
    && (t.lastUsedAt === null || (typeof t.lastUsedAt === 'string' && Number.isFinite(Date.parse(t.lastUsedAt))))
    && (t.revokedAt === null || (typeof t.revokedAt === 'string' && Number.isFinite(Date.parse(t.revokedAt))));
}

/** @param {any} c */
function isCartao(c) {
  return isObj(c) && typeof c.cartao === 'string' && typeof c.chave === 'string'
    && typeof c.contaId === 'string' && typeof c.contaNome === 'string'
    && typeof c.createdAt === 'string' && Number.isFinite(Date.parse(c.createdAt));
}

/** @param {any} p */
function isPendente(p) {
  return isObj(p) && typeof p.id === 'string' && typeof p.chave === 'string'
    && typeof p.estabelecimento === 'string' && typeof p.cartao === 'string'
    && typeof p.recebidoEm === 'string' && Number.isFinite(Date.parse(p.recebidoEm))
    && typeof p.motivo === 'string' && Number.isSafeInteger(p.valor);
}

/** @param {any} p */
function isProcessada(p) {
  return isObj(p) && typeof p.chave === 'string' && typeof p.em === 'string'
    && Number.isFinite(Date.parse(p.em)) && typeof p.status === 'string';
}

/** @param {any} g */
function isGravada(g) {
  return isObj(g) && typeof g.txId === 'string' && typeof g.contaId === 'string'
    && Number.isSafeInteger(g.valor) && typeof g.dia === 'string'
    && typeof g.gravadaEm === 'string' && Number.isFinite(Date.parse(g.gravadaEm));
}

/** @param {any} v */
function isVinculada(v) {
  return isObj(v) && typeof v.txId === 'string' && typeof v.em === 'string' && Number.isFinite(Date.parse(v.em));
}

/** @param {any} doc @returns {boolean} */
function vazio(doc) {
  return !isObj(doc) || doc.schemaVersion !== SCHEMA_VERSION
    || !Array.isArray(doc.tokens) || !doc.tokens.every(isToken)
    || !Array.isArray(doc.cartoes) || !doc.cartoes.every(isCartao)
    || !Array.isArray(doc.pendentes) || !doc.pendentes.every(isPendente)
    || !Array.isArray(doc.processadas) || !doc.processadas.every(isProcessada)
    || !Array.isArray(doc.gravadas) || !doc.gravadas.every(isGravada);
}

function novoDocumento() {
  return /** @type {any} */ ({ schemaVersion: SCHEMA_VERSION, tokens: [], cartoes: [], pendentes: [], processadas: [], gravadas: [], vinculadas: [] });
}

/** @param {string} em @param {Date} agora @param {number} dias @returns {boolean} */
function dentroDaJanela(em, agora, dias) {
  const instante = Date.parse(em);
  return Number.isFinite(instante) && agora.getTime() - instante <= dias * 24 * 60 * 60 * 1000;
}

/** @param {any} doc */
function migrar(doc) {
  if (vazio(doc)) throw new TypeError('documento inválido');
  doc.vinculadas = Array.isArray(doc.vinculadas) ? doc.vinculadas.filter(isVinculada) : [];
  return doc;
}

/**
 * Persistência do documento: leitura tolerante, alteração sob a trava de escrita
 * e poda. `change` recebe o documento para mutar; devolver `MANTER` não grava.
 * @param {string} filePath JSON legado
 * @param {(message: string) => void} onWarning
 * @param {import('better-sqlite3').Database} [db]
 */
function criarPersistencia(filePath, onWarning, db) {
  const documents = createDocumentStore({
    nome: 'captura', versao: SCHEMA_VERSION, padrao: novoDocumento, migrar, arquivoLegado: filePath, db,
    onWarning: () => onWarning('Cache da captura inválido; tratado como vazio'),
  });

  /** @returns {any} */
  function read() { return documents.ler(); }

  /** @param {(doc: any) => any} fn */
  function change(fn) {
    documents.atualizar(doc => (fn(doc) === MANTER ? MANTER : doc));
  }

  /** @param {any} doc @param {Date} agora */
  function prune(doc, agora) {
    doc.processadas = doc.processadas.filter(p => dentroDaJanela(p.em, agora, PROCESSADAS_DIAS)).slice(-PROCESSADAS_LIMITE);
    doc.gravadas = doc.gravadas.filter(g => dentroDaJanela(g.gravadaEm, agora, GRAVADAS_DIAS));
    doc.vinculadas = doc.vinculadas.filter((/** @type {any} */ v) => dentroDaJanela(v.em, agora, GRAVADAS_DIAS));
    // A fila "a classificar" não é podada: descartar a compra mais antiga
    // apagaria o registro de uma despesa que o aparelho já deu como recebida.
    // O teto é aplicado em `addPendente`, que recusa a entrada nova.
  }

  return { read, readStrict: documents.lerEstrito, change, prune };
}

/** Tokens por aparelho: o texto claro nunca entra no documento. */
function criarEstadoTokens({ read, change, gerarToken, gerarId, onWarning }) {
  /** @param {any} t */
  function publico(t) {
    return { id: t.id, label: t.label, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, revokedAt: t.revokedAt };
  }

  /** @param {string} label @param {Date} [agora] */
  function createToken(label, agora = new Date()) {
    const limpo = String(label ?? '').trim();
    if (!limpo || limpo.length > 60) throw new TypeError('label inválido');
    const token = gerarToken();
    const registro = { id: gerarId(), label: limpo, hash: hashToken(token), createdAt: agora.toISOString(), lastUsedAt: null, revokedAt: null };
    change(doc => {
      if (doc.tokens.filter((/** @type {any} */ t) => !t.revokedAt).length >= MAX_TOKENS) throw new TypeError('limite de tokens');
      doc.tokens.push(registro);
    });
    return { token, registro: publico(registro) };
  }

  /** Carimba o último uso; token revogado entretanto fica como está.
   * @param {any} achado @param {Date} agora */
  function carimbar(achado, agora) {
    achado.lastUsedAt = agora.toISOString();
    try {
      change(doc => {
        const atual = doc.tokens.find((/** @type {any} */ t) => t.id === achado.id && !t.revokedAt);
        if (!atual) return MANTER;
        atual.lastUsedAt = achado.lastUsedAt;
      });
    } catch { onWarning('Não foi possível carimbar o uso do token'); }
  }

  /**
   * Compara em tempo constante contra TODOS os hashes não revogados. O hash da
   * apresentação é calculado uma vez; cada comparação usa `timingSafeEqual`.
   * @param {unknown} token @param {Date} [agora]
   * @returns {any|null} registro (sem hash) do token válido
   */
  function authenticateToken(token, agora = new Date()) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null;
    const alvo = Buffer.from(hashToken(token), 'hex');
    const doc = read();
    let achado = null;
    for (const registro of doc.tokens) {
      if (registro.revokedAt) continue;
      const candidato = Buffer.from(registro.hash, 'hex');
      if (candidato.length === alvo.length && crypto.timingSafeEqual(candidato, alvo)) achado = registro;
    }
    if (!achado) return null;
    const anterior = achado.lastUsedAt ? Date.parse(achado.lastUsedAt) : 0;
    if (agora.getTime() - anterior > TOUCH_MS) carimbar(achado, agora);
    return publico(achado);
  }

  /** @param {string} id @param {Date} [agora] */
  function revokeToken(id, agora = new Date()) {
    let revogado = false;
    change(doc => {
      const registro = doc.tokens.find((/** @type {any} */ t) => t.id === id);
      if (!registro || registro.revokedAt) return MANTER;
      registro.revokedAt = agora.toISOString();
      revogado = true;
    });
    return revogado;
  }

  function listTokens() {
    return read().tokens.filter((/** @type {any} */ t) => !t.revokedAt).map(publico);
  }

  return { createToken, authenticateToken, revokeToken, listTokens };
}

/** Mapeamento cartão → conta e fila "a classificar". */
function criarEstadoCartoes({ read, change, prune, gerarId }) {
  /** @param {string} nome */
  function normalizar(nome) {
    return require('./captura.js').normalizarCartao(nome);
  }

  /** @param {string} cartao @param {string} contaId @param {string} contaNome @param {Date} [agora] */
  function setCartao(cartao, contaId, contaNome, agora = new Date()) {
    const chave = normalizar(cartao);
    change(doc => {
      doc.cartoes = doc.cartoes.filter((/** @type {any} */ c) => c.chave !== chave);
      if (contaId) doc.cartoes.push({ cartao: String(cartao).trim(), chave, contaId, contaNome, createdAt: agora.toISOString() });
    });
  }

  /** @param {string} cartao @returns {any|null} */
  function cartaoPara(cartao) {
    const chave = normalizar(cartao);
    return read().cartoes.find((/** @type {any} */ c) => c.chave === chave) ?? null;
  }

  function listCartoes() {
    return read().cartoes.map((/** @type {any} */ c) => ({ cartao: c.cartao, contaId: c.contaId, contaNome: c.contaNome, createdAt: c.createdAt }));
  }

  /** @param {any} item @param {Date} [agora] */
  function addPendente(item, agora = new Date()) {
    /** @type {any} */
    let saida;
    change(doc => {
      const existente = doc.pendentes.find((/** @type {any} */ p) => p.chave === item.chave);
      if (existente) {
        saida = { item: existente, novo: false };
        return MANTER;
      }
      if (doc.pendentes.length >= MAX_PENDENTES) {
        throw Object.assign(new Error('fila de pendentes cheia'), { code: 'fila-cheia' });
      }
      const registro = { id: gerarId(), recebidoEm: agora.toISOString(), ...item };
      doc.pendentes.push(registro);
      prune(doc, agora);
      saida = { item: registro, novo: true };
    });
    return saida;
  }

  /** @param {string} id @returns {any|null} */
  function pendente(id) {
    return read().pendentes.find((/** @type {any} */ p) => p.id === id) ?? null;
  }

  function listPendentes() {
    const doc = read();
    return doc.pendentes.map((/** @type {any} */ p) => ({ id: p.id, valor: p.valor, valorTexto: p.valorTexto ?? null,
      estabelecimento: p.estabelecimento, cartao: p.cartao, nome: p.nome ?? '', data: p.data ?? null,
      dia: p.dia ?? null, recebidoEm: p.recebidoEm, motivo: p.motivo }));
  }

  /** @param {string} id */
  function removePendente(id) {
    let removido = false;
    change(doc => {
      const antes = doc.pendentes.length;
      doc.pendentes = doc.pendentes.filter((/** @type {any} */ p) => p.id !== id);
      removido = doc.pendentes.length !== antes;
      return removido ? undefined : MANTER;
    });
    return removido;
  }

  return { setCartao, cartaoPara, listCartoes, addPendente, pendente, listPendentes, removePendente };
}

/** Memória de idempotência e das gravações, podada por idade. */
function criarEstadoHistorico({ read, change, prune }) {
  /**
   * @param {{chave: string, status: string, txId?: string|null, contaId?: string|null,
   *   motivo?: string|null}} resultado @param {Date} [agora]
   */
  function registrarProcessada(resultado, agora = new Date()) {
    change(doc => {
      doc.processadas = doc.processadas.filter((/** @type {any} */ p) => p.chave !== resultado.chave);
      doc.processadas.push({ chave: resultado.chave, em: agora.toISOString(), ...resultado });
      prune(doc, agora);
    });
  }

  /** @param {string} chave @param {Date} [agora] @returns {any|null} */
  function processada(chave, agora = new Date()) {
    return read().processadas.find((/** @type {any} */ p) => p.chave === chave && dentroDaJanela(p.em, agora, PROCESSADAS_DIAS)) ?? null;
  }

  /** Cópia dos desfechos para o reparo de txId, sem a janela de idempotência. */
  function listProcessadas() {
    return read().processadas.map((/** @type {any} */ p) => ({ chave: p.chave, em: p.em, status: p.status,
      motivo: p.motivo ?? null, pendenteId: p.pendenteId ?? null, txId: p.txId ?? null, contaId: p.contaId ?? null }));
  }

  /** Troca o txId de UMA gravação, identificada pelo registro inteiro: duas
   * compras podem ter dividido o mesmo id inválido e cada uma aponta para uma
   * transação diferente. @param {any} alvo @param {string} novo */
  function corrigirGravada(alvo, novo) {
    return trocarTxId(doc => doc.gravadas.find((/** @type {any} */ g) => g.txId === alvo.txId
      && g.contaId === alvo.contaId && g.valor === alvo.valor && g.dia === alvo.dia
      && g.gravadaEm === alvo.gravadaEm), novo);
  }

  /** Troca o txId de UMA processada, identificada pela chave e pelo instante
   * em que foi registrada. @param {any} alvo @param {string} novo */
  function corrigirProcessada(alvo, novo) {
    return trocarTxId(doc => doc.processadas.find((/** @type {any} */ p) => p.chave === alvo.chave && p.em === alvo.em), novo);
  }

  /** @param {(doc: any) => any} achar @param {string} novo @returns {boolean} */
  function trocarTxId(achar, novo) {
    let trocado = false;
    change(doc => {
      const registro = achar(doc);
      if (!registro || registro.txId === novo) return MANTER;
      registro.txId = novo;
      trocado = true;
    });
    return trocado;
  }

  /** @param {{txId: string, contaId: string, valor: number, dia: string,
   *   estabelecimento: string, cartao: string}} gravada @param {Date} [agora] */
  function registrarGravada(gravada, agora = new Date()) {
    change(doc => {
      doc.gravadas.push({ ...gravada, gravadaEm: agora.toISOString() });
      prune(doc, agora);
    });
  }

  function listGravadas() {
    return read().gravadas.map((/** @type {any} */ g) => ({ txId: g.txId, contaId: g.contaId, valor: g.valor,
      dia: g.dia, estabelecimento: g.estabelecimento, cartao: g.cartao, gravadaEm: g.gravadaEm }));
  }

  /** Reserva a transação importada para uma compra capturada: ela não casa com outra. */
  /** @param {string} txId @param {Date} [agora] */
  function registrarVinculo(txId, agora = new Date()) {
    change(doc => {
      if (doc.vinculadas.some((/** @type {any} */ v) => v.txId === txId)) return MANTER;
      doc.vinculadas.push({ txId, em: agora.toISOString() });
      prune(doc, agora);
    });
  }

  /** Transações que já pertencem a uma compra capturada: as vinculadas e as
   * que a própria captura gravou (o fuzzy match pode tê-las marcado como importadas).
   * @returns {Set<string>} */
  function txIdsReservados() {
    const doc = read();
    return new Set([...doc.vinculadas.map((/** @type {any} */ v) => v.txId), ...doc.gravadas.map((/** @type {any} */ g) => g.txId)]);
  }

  return { registrarProcessada, processada, listProcessadas, registrarGravada, listGravadas,
    corrigirGravada, corrigirProcessada, registrarVinculo, txIdsReservados };
}

/**
 * @param {{filePath?: string, db?: import('better-sqlite3').Database, onWarning?: (message: string) => void,
 *   gerarToken?: () => string, gerarId?: () => string}} [options] `filePath` é o JSON legado
 */
function createCapturaStore({ filePath = DEFAULT_FILE, db, onWarning = () => {},
  gerarToken = () => 'cp_' + crypto.randomBytes(32).toString('base64url'),
  gerarId = () => crypto.randomUUID() } = {}) {
  const { read, readStrict, change, prune } = criarPersistencia(filePath, onWarning, db);

  const tokens = criarEstadoTokens({ read, change, gerarToken, gerarId, onWarning });

  const cartoes = criarEstadoCartoes({ read, change, prune, gerarId });

  const historico = criarEstadoHistorico({ read, change, prune });

  return { filePath, read, readStrict, ...tokens, ...cartoes, ...historico };
}

/** Store compartilhado do processo (daemon e testes de HTTP). */
let _shared = null;
function capturaStore() {
  _shared ??= createCapturaStore();
  return _shared;
}

module.exports = { createCapturaStore, capturaStore, hashToken, SCHEMA_VERSION };
