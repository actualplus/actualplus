'use strict';
// @ts-check
// Espera do próximo tick com despertares de módulo no meio. O prazo do tick é
// calculado uma vez, antes dos módulos, e não muda: relógio, modo seguro e
// pedidos são relidos entre um módulo e outro.

/** Espera para reconferir um módulo que se diz vencido e não rodou. */
const RECHECK_MS = 60_000;

/** @typedef {{nextWakeAt: () => Date|null, runDue: (now?: Date) => Promise<boolean>}} ModuleHost */

/**
 * Volta quando o prazo vence ou quando há pedido a atender. Um módulo só começa
 * antes do prazo, então o tick atrasa no máximo o `onWake` em curso.
 * @param {{at: Date}} tick
 * @param {{host: () => ModuleHost, sleep: (untilMs: number) => Promise<boolean>,
 *   interrupted: () => boolean}} deps
 *   host: os módulos que podem rodar agora (nenhum em modo seguro).
 *   sleep: resolve `true` quando foi interrompido antes da hora.
 *   interrupted: há pedido que chegou enquanto um módulo rodava.
 * @returns {Promise<boolean>} `true` quando algum módulo rodou
 */
async function sleepServingModules(tick, { host, sleep, interrupted }) {
  const deadline = tick.at.getTime();
  let nowMs = Date.now();
  let ran = false;
  do {
    const modules = host();
    const due = modules.nextWakeAt()?.getTime() ?? Infinity;
    if (due <= nowMs && nowMs < deadline && await modules.runDue(new Date(Number(nowMs)))) {
      ran = true;
      if (interrupted()) break;
      nowMs = Date.now();
      continue;
    }
    const until = Math.min(deadline, due <= nowMs ? nowMs + RECHECK_MS : due);
    if (await sleep(until)) break;
    // O timer pode disparar 1 ms antes: o módulo que pediu a hora já está vencido.
    nowMs = Math.max(Date.now(), until);
  } while (nowMs < deadline);
  return ran;
}

module.exports = { sleepServingModules };
