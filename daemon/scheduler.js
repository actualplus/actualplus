'use strict';
// @ts-check
// daemon-scheduler.js — função pura `computeNextWake(state, now, options)` que
// decide quando o daemon deve acordar para reavaliar gates temporais.
//
// Janelas fixas diárias de sincronização completa (`daemon.syncWindows`):
//   07h — Agenda do dia
//   13h — sincronização intermediária
//   19h — sincronização intermediária
//   22h — Resumo diário; no primeiro dia útil após o fechamento, também o
//         Resumo semanal e os quatro relatórios mensais, conforme o período.
//         Edições pendentes voltam na próxima sincronização completa.
//
// Janelas leves (`daemon.lightSyncWindows`, padrão 8h–18h): só bank sync,
// vínculo de transferências e Web Push; sem e-mail nem IA. Horário presente nas
// duas listas roda a sincronização completa.
//
// Jitter de 1–9 minutos aplicado sobre o horário base da janela para evitar
// sincronia exata com outros processos. Configurável via opts.jitterMinutes (0 = sem jitter).
//
// Não toca disco, não tem estado próprio — recebe `state` (objeto cru do
// state.json) e `now` (Date).

const { isoDate, addDays, parseIso } = require('../lib/dates.js');

const DEFAULT_CAP_MINUTES = 600;
const DEFAULT_MIN_SECONDS = 10;

// ─── HELPERS DE TEMPO ────────────────────────────────────────────────────────

function _at(d, hours, minutes = 0) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hours, minutes, 0, 0);
}

function _addDaysDate(d, n) {
  return parseIso(addDays(isoDate(d), n));
}

// ─── JANELA FIXA ─────────────────────────────────────────────────────────────

const DEFAULT_WINDOWS = [7, 13, 19, 22];

// Retorna a próxima janela de sync sem jitter.
// windows: array ordenado de horas (0–23), vem de config.daemon.syncWindows.
// Pure — sem efeitos colaterais, sem Math.random.
function _nextWindow(now, windows = DEFAULT_WINDOWS) {
  for (const h of windows) {
    if (now.getHours() < h) return _at(now, h);
  }
  return _at(_addDaysDate(now, 1), windows[0]);
}

// ─── ESCADA DE RETRY OFFLINE ─────────────────────────────────────────────────
// Um tick sem rede não produz nada. A escada cresce para não martelar durante um
// apagão longo, e o teto de 15min garante que o daemon reencontre a rede em
// ≤15min em vez de dormir até a próxima janela — foi assim que o apagão de
// 05–06/08 abriu um buraco de 3h40 depois que a rede já tinha voltado.
const OFFLINE_RETRY_LADDER_MIN = [2, 5, 10, 15];

/**
 * @param {number} streak ticks offline consecutivos (1 = o primeiro)
 * @returns {number} atraso em ms até o próximo probe
 */
function offlineRetryDelayMs(streak) {
  const idx = Math.min(Math.max(streak, 1), OFFLINE_RETRY_LADDER_MIN.length) - 1;
  return OFFLINE_RETRY_LADDER_MIN[idx] * 60 * 1000;
}

// ─── ANTECIPAÇÃO POR RETRY ───────────────────────────────────────────────────

// `offlineRetryAt` só ANTECIPA: um retry marcado para depois da janela seguinte
// é ignorado, para que a escada de backoff nunca empurre o daemon para além de
// um horário em que ele já ia acordar de qualquer jeito.
/**
 * @param {Date} target
 * @param {Date|null|undefined} retryAt
 * @param {number} nowMs
 */
function _earlierRetry(target, retryAt, nowMs) {
  if (!retryAt) return target;
  const ms = retryAt.getTime();
  if (ms <= nowMs || ms >= target.getTime()) return target;
  return retryAt;
}

// ─── API PÚBLICA ─────────────────────────────────────────────────────────────

/**
 * Próximo wake E o tipo de tick que ele pede.
 *
 * O tipo NÃO pode ser deduzido da hora do relógio no momento em que o daemon
 * acorda, e é por isso que ele sai daqui junto com o horário: os retries
 * offline acordam o daemon em horários arbitrários, então um apagão às 7h que
 * faz o daemon acordar às 8h15 cairia dentro da faixa leve
 * e viraria um tick leve — adiando para as 13h o e-mail da manhã que o
 * `isLateSend` recuperaria no mesmo dia. Wake de retry é SEMPRE completo.
 *
 * @param {Date} [now]
 * @param {{capMinutes?:number, minSeconds?:number, jitterMinutes?:number, windows?:number[],
 *   lightWindows?:number[], offlineRetryAt?:Date|null}} [opts]
 *   jitterMinutes: override do jitter (0 = sem jitter, útil em testes)
 *   windows: janelas de sync (horas 0–23), default [7,13,19,22]. Usa config.daemon.syncWindows.
 *   lightWindows: horas do bank sync leve (só Actual, sem e-mail/LLM).
 *     Vazio desliga o recurso.
 *   offlineRetryAt: rede fora do ar no último tick — acorda cedo para reavaliar.
 *     Só vale quando é mais cedo que a janela.
 * @returns {{at: Date, light: boolean}} wake (sempre > now, respeitando cap e min)
 */
function planNextWake(now = new Date(), opts = {}) {
  const capMinutes = opts.capMinutes ?? DEFAULT_CAP_MINUTES;
  const minSeconds = opts.minSeconds ?? DEFAULT_MIN_SECONDS;
  const windows    = opts.windows    ?? DEFAULT_WINDOWS;
  const lightHours = opts.lightWindows ?? [];
  // opts.jitterMinutes=0 desliga o jitter; undefined usa o padrão aleatório (1–9 min).
  const jitterMs = opts.jitterMinutes !== undefined
    ? opts.jitterMinutes * 60 * 1000
    : (1 + Math.floor(Math.random() * 9)) * 60 * 1000;

  // O jitter entra DEPOIS da escolha, e não em cada candidato: com dois jitters
  // aleatórios independentes a comparação decidiria pelo sorteio, não pela hora.
  const mainBase  = _nextWindow(now, windows);
  const lightBase = lightHours.length ? _nextWindow(now, lightHours) : null;
  // Empate ⇒ completo. É o que faz uma hora presente nas duas listas (13h está
  // dentro de 8–18) rodar o tick completo, sem precisar excluí-la na config.
  const useLight  = lightBase !== null && lightBase.getTime() < mainBase.getTime();

  const nowMs    = now.getTime();
  const agendado = new Date((useLight ? lightBase : mainBase).getTime() + jitterMs);
  const target   = _earlierRetry(agendado, opts.offlineRetryAt, nowMs);
  // Se o retry venceu, quem manda é a recuperação — e ela é sempre completa.
  const light    = useLight && target === agendado;

  const delayMs = target.getTime() - nowMs;
  const capMs   = capMinutes * 60 * 1000;
  const minMs   = minSeconds * 1000;

  if (delayMs < minMs) return { at: new Date(nowMs + minMs), light };
  if (delayMs > capMs) return { at: new Date(nowMs + capMs), light: false };
  return { at: target, light };
}

/**
 * Só o horário do próximo wake. Mantido porque a maioria dos chamadores (e o
 * frontend, via /api/diagnostics) só quer isso.
 * @param {Date} [now]
 * @param {object} [opts] mesmos de planNextWake
 * @returns {Date}
 */
function computeNextWake(now = new Date(), opts = {}) {
  return planNextWake(now, opts).at;
}

module.exports = {
  planNextWake,
  computeNextWake,
  offlineRetryDelayMs,
  OFFLINE_RETRY_LADDER_MIN,
  _nextWindow,
  _earlierRetry,
};
