'use strict';
// @ts-check
// Decompõe a projeção canônica do mês corrente em centavos, com despesa positiva.

/** @param {any[]} events @param {string} referencia */
function fatosDoMes(events, referencia) {
  const month = referencia.slice(0, 7);
  /** @type {Map<string, {hoje: number, agenda: number, futuro: number}>} */
  const byCategory = new Map();
  for (const event of events) {
    if (!event.date.startsWith(month) || event.classe !== 'despesa' || !event.catId) continue;
    const facts = byCategory.get(event.catId) ?? { hoje: 0, agenda: 0, futuro: 0 };
    // kind separa ocorrências pendentes de lançamentos que já materializaram uma
    // ocorrência. scheduleId sozinho identifica o vínculo, não a natureza do fato.
    const part = event.kind === 'schedule' ? 'agenda' : event.date <= referencia ? 'hoje' : 'futuro';
    facts[part] -= event.amount;
    byCategory.set(event.catId, facts);
  }
  return byCategory;
}

/**
 * @param {{referencia: string, month: number, expCats: any[], catData: Record<string, any>,
 *   events: any[], schedAmt: Record<string, Record<number, number>>, knownAmt: Record<string, Record<number, number>>,
 *   isSynthetic: (category: any) => boolean}} input
 */
function decomporDesvios({ referencia, month, expCats, catData, events, schedAmt, knownAmt, isSynthetic }) {
  const facts = fatosDoMes(events, referencia);
  const porCategoria = Object.create(null);
  let semCategoria = 0;
  let temParcelaSemCategoria = false;
  for (const category of expCats) {
    const id = category.id;
    const cd = catData[id];
    const { hoje, agenda, futuro } = facts.get(id) ?? { hoje: 0, agenda: 0, futuro: 0 };
    const realizadoNoCorte = cd.curMoRealized + hoje;
    if (isSynthetic(category)) {
      // O sintético não tem estimador nem ID de categoria do orçamento.
      semCategoria += realizadoNoCorte + agenda + futuro;
      temParcelaSemCategoria ||= [realizadoNoCorte, agenda, futuro].some(value => value !== 0);
      continue;
    }
    const routedSchedules = schedAmt[id]?.[month] ?? 0;
    const routedKnown = knownAmt[id]?.[month] ?? 0;
    const projetadoCanonico = cd.fc[month];
    const remainder = projetadoCanonico - realizadoNoCorte - agenda - futuro;
    // O estimador pode não ter absorvido fatos roteados como agenda, ou a
    // composição do caixa pode incluir fluxos fora de despesa. Só atribuir
    // o resíduo quando os fatos da categoria reconciliam com a composição.
    const compatible = routedSchedules + routedKnown === hoje + agenda + futuro
      && (cd.isDriven ? remainder === 0 : routedSchedules === 0);
    porCategoria[id] = { realizadoNoCorte, agendamentosPendentes: agenda, lancamentosFuturos: futuro,
      estimativaRestante: compatible ? remainder : null, projetadoCanonico,
      motivo: compatible ? null : 'fatos_nao_conciliados_com_a_projecao' };
  }
  return { referencia, porCategoria, semCategoria, temParcelaSemCategoria };
}

module.exports = { decomporDesvios };
