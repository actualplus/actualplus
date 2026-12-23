'use strict';
// @ts-check
// Histórico das conversas do Pergunte: só em memória, por conversationId, com TTL deslizante e tetos.
// Guarda a pergunta, o texto exibido e um resumo curto das consultas (nunca os resultados brutos).
const crypto = require('node:crypto');

const TTL_MS = 30 * 60 * 1000;
const MAX_TURNS = 6;
const MAX_CHARS = 12000;
const MAX_CONVERSATIONS = 200;
const ID_FORMAT = /^[0-9a-f-]{36}$/i;

/** Turno armazenado → turnos neutros do laço de ferramentas. */
function turnMessages(turn) {
  return [{ role: 'user', content: turn.question }, { role: 'assistant', text: turn.answer }];
}

const sizeOf = turn => turn.question.length + turn.answer.length;

function createConversations({ now = Date.now, ttlMs = TTL_MS, maxTurns = MAX_TURNS, maxChars = MAX_CHARS, maxConversations = MAX_CONVERSATIONS } = {}) {
  /** @type {Map<string, {turns: any[], touched: number}>} */
  const store = new Map();
  const sweep = () => { for (const [id, item] of store) if (now() - item.touched > ttlMs) store.delete(id); };

  /** Conversa viva do id (renova o prazo) ou uma nova; `expired` indica id que já não existe. */
  function open(id) {
    sweep();
    const live = id ? store.get(id) : undefined;
    if (live) { live.touched = now(); return { id, expired: false, messages: live.turns.flatMap(turnMessages) }; }
    return { id: crypto.randomUUID(), expired: !!id, messages: [] };
  }

  function record(id, turn) {
    const item = store.get(id) || { turns: [], touched: now() };
    item.turns.push(turn);
    while (item.turns.length > maxTurns || (item.turns.length > 1 && item.turns.reduce((sum, t) => sum + sizeOf(t), 0) > maxChars)) item.turns.shift();
    item.touched = now();
    store.delete(id);
    store.set(id, item);
    while (store.size > maxConversations) store.delete(/** @type {string} */ (store.keys().next().value));
  }

  return { open, record, size: () => store.size };
}

module.exports = { createConversations, ID_FORMAT, TTL_MS, MAX_TURNS };
