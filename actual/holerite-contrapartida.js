'use strict';
// @ts-check
//
// Contrapartida da patrocinadora da previdência: regra ÚNICA usada pelo planejamento dos depósitos
// (`holerite-depositos.js`) e pela poupança na folha (`holerite.js`), para que os dois nunca
// divirjam.
//
// O teto é POR CONTA + HOLERITE (competência + tipo): a contrapartida da conta é o percentual da
// SOMA das rubricas daquela conta no holerite, limitado ao teto uma única vez. Repartir o total
// entre as rubricas garante que duas rubricas na mesma conta não recebam, cada uma, o teto inteiro.
// A repartição é proporcional ao valor da rubrica e o resto de arredondamento fica na última em
// ordem de código, então a soma das partes é exatamente o total da conta.

/** Conta de previdência de uma rubrica: o vínculo salvo, a conta gravada na rubrica e, com uma só
 * conta configurada, ela — a mesma resolução dos depósitos. @param {string} codigo @param {string|undefined} conta
 * @param {Array<{id: string, papel?: string, contrapartida?: number, contrapartidaTeto?: number|null}>} contas
 * @param {Record<string, {conta?: string}|undefined>|null} naturezas */
function pensionAccountOf(codigo, conta, contas, naturezas) {
  const pensions = contas.filter(c => c.papel === 'previdencia');
  const id = naturezas?.[codigo]?.conta || conta;
  return pensions.find(c => c.id === id) ?? (pensions.length === 1 ? pensions[0] : null);
}

/** Contrapartida em centavos de uma base: percentual (razão 0–2), limitado ao teto da conta.
 * Arredonda ao centavo, meio para cima. @param {number} base @param {any} conta */
function counterpartAmount(base, conta) {
  const percentual = conta?.contrapartida;
  if (typeof percentual !== 'number' || !Number.isFinite(percentual) || percentual <= 0) return 0;
  let amount = Math.round(base * percentual);
  const teto = conta?.contrapartidaTeto;
  if (typeof teto === 'number' && Number.isFinite(teto) && teto >= 0) amount = Math.min(amount, teto);
  return Math.max(0, amount);
}

/** Reparte `total` proporcional ao valor de cada rubrica; a última em ordem de código fica com o
 * resto do arredondamento. Soma das partes = `total`, sempre. @param {number} total
 * @param {Array<{codigo: string, valor: number}>} entries @returns {Map<string, number>} */
function splitCounterpart(total, entries) {
  const ordered = [...entries].sort((a, b) => (a.codigo < b.codigo ? -1 : a.codigo > b.codigo ? 1 : 0));
  /** @type {Map<string, number>} */ const parts = new Map();
  if (!ordered.length) return parts;
  const base = ordered.reduce((sum, e) => sum + e.valor, 0);
  if (base <= 0) {
    for (const e of ordered) parts.set(e.codigo, 0);
    return parts;
  }
  let used = 0;
  ordered.forEach((e, i) => {
    const amount = i === ordered.length - 1 ? total - used : Math.floor((total * e.valor) / base);
    used += amount;
    parts.set(e.codigo, amount);
  });
  return parts;
}

/** Contrapartida por código de rubrica numa conta + holerite: o teto vale para a soma das rubricas
 * da conta e o total é repartido entre elas. @param {Array<{codigo: string, valor: number}>} entries
 * @param {any} conta @returns {Map<string, number>} */
function counterpartByCode(entries, conta) {
  const base = entries.reduce((sum, e) => sum + e.valor, 0);
  return splitCounterpart(counterpartAmount(base, conta), entries);
}

module.exports = { pensionAccountOf, counterpartAmount, splitCounterpart, counterpartByCode };
