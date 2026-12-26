'use strict';
// @ts-check
// Destino do aporte para `independencia_financeira`: separa, do mesmo aporte de `taxaDeAportes`,
// o que chega a conta do patrimônio elegível, o que vai para conta fora dele e o que não tem
// destino conhecido. Só o ID da conta decide.

const SEM_DESTINO = 'nenhum aporte da janela tem conta de destino conhecida; não dá para separar o que '
  + 'chega ao elegível';

const soma = (/** @type {any[]} */ itens) => itens.reduce((total, item) => total + item.valor, 0);

/** Previdência do holerite ainda não lançada, por conta de destino. A lançada já está no fluxo
 * da conta de Investimentos; só o desconto destinado a ela pode ter sido abatido.
 * @param {any} data plano do mês @returns {{conta: string|null, cents: number}[]} */
function previdenciaPorDestino(data) {
  const { payroll = 0, payrollExtraordinary = 0, accountId = null } = data.investimento ?? {};
  const total = payroll + payrollExtraordinary;
  const itens = data.payroll?.investmentItems ?? [];
  const fora = itens.filter((/** @type {any} */ i) => !accountId || i.conta !== accountId);
  const naCorretora = total - soma(fora);
  if (naCorretora < 0 || naCorretora > soma(itens) - soma(fora)) return [{ conta: null, cents: total }];
  return [...fora.map((/** @type {any} */ i) => ({ conta: i.conta, cents: i.valor })),
    { conta: accountId, cents: naCorretora }];
}

/** As parcelas do aporte do mês: transferências para Investimentos e Reserva e a previdência. */
function parcelasDoMes(/** @type {any} */ data) {
  const fluxo = (/** @type {any} */ zona) => ({ conta: zona?.accountId ?? null,
    cents: (zona?.netFlow ?? zona?.spent ?? 0) - (zona?.payroll ?? 0) });
  return [fluxo(data.investimento), fluxo(data.reserva), ...previdenciaPorDestino(data)]
    .filter(parcela => parcela.cents !== 0);
}

/** Soma a janela por motivo de exclusão; conta que não está na tela Contas é desconhecida.
 * @param {any[]} planos @param {Map<string, string|null>} motivos */
function somarDestinos(planos, motivos) {
  /** @type {Map<string, {cents: number, contas: Set<string>}>} */
  const fora = new Map();
  let desconhecido = 0;
  let temDesconhecido = false;
  let temConhecido = false;
  for (const { conta, cents } of planos.flatMap(parcelasDoMes)) {
    if (!conta || !motivos.has(conta)) {
      desconhecido += cents;
      temDesconhecido = true;
      continue;
    }
    temConhecido = true;
    const motivo = motivos.get(conta);
    if (!motivo) continue;
    const grupo = fora.get(motivo) ?? { cents: 0, contas: new Set() };
    fora.set(motivo, { cents: grupo.cents + cents, contas: grupo.contas.add(conta) });
  }
  return { fora, desconhecido, temDesconhecido, temConhecido };
}

function motivoParcial(/** @type {number} */ desconhecido) {
  const base = 'há aporte sem conta de destino conhecida, fora do aporte elegível';
  if (desconhecido > 0) return `${base}: o aporte elegível pode ser maior, e o prazo, menor`;
  if (desconhecido < 0) return `${base}: o aporte elegível pode ser menor, e o prazo, maior`;
  return `${base}: o sentido do erro não se sabe`;
}

/** Aporte anual separado por destino. As parcelas somam o aporte total ao centavo.
 * @param {{cents: number|null, motivo: string|null, cobertura: any}} total aporte anual
 * @param {any[]} planos plano de cada mês da janela
 * @param {Map<string, string|null>} motivos conta → por que está fora do elegível (null: dentro) */
function separarAporte(total, planos, motivos) {
  if (total.cents === null) {
    const ausente = { cents: null, motivo: total.motivo, cobertura: total.cobertura };
    return { elegivel: ausente, fora: { ...ausente, parcelas: null }, desconhecido: ausente };
  }
  const lido = somarDestinos(planos, motivos);
  const anual = (/** @type {number} */ cents) => Math.round((cents * 12) / planos.length);
  const parcelas = [...lido.fora].map(([motivo, grupo]) =>
    ({ cents: anual(grupo.cents), motivo, contas: [...grupo.contas].sort() }));
  const fora = parcelas.reduce((t, p) => t + p.cents, 0);
  const desconhecido = anual(lido.desconhecido);
  const completa = { motivo: null, cobertura: { status: 'completa' } };
  const semSeparar = lido.temDesconhecido && !lido.temConhecido;
  const incerta = !lido.temDesconhecido ? completa : semSeparar
    ? { motivo: SEM_DESTINO, cobertura: { status: 'indisponivel' } }
    : { motivo: motivoParcial(desconhecido), cobertura: { status: 'parcial' } };
  return {
    elegivel: { ...incerta, cents: semSeparar ? null : total.cents - fora - desconhecido },
    fora: { ...incerta, cents: semSeparar ? null : fora, parcelas: semSeparar ? null : parcelas },
    desconhecido: { ...completa, cents: desconhecido },
  };
}

module.exports = { separarAporte };
