'use strict';
// @ts-check
// Leitura de auditoria de fatura de cartão: total fechado PUBLICADO no cache da
// Pluggy × ciclo reconstruído no razão. Reaproveita as regras de sinal, crédito
// (estorno), pagamento, abertura de fatura e saldo anterior do resto do domínio,
// mas não escolhe vencedor: publica componentes e a projeção para a ferramenta de
// auditoria decidir o que pode ser confirmado.
//
// Nada aqui lê arquivo, banco ou rede: recebe as faturas e as linhas já lidas.

const dates = require('../lib/dates.js');

/** Diferença tolerada, em centavos, para ruído de arredondamento do emissor. */
const TOLERANCE_CENTS = 1;

/** Dia YYYY-MM-DD real, ou `null`. @param {unknown} value */
function diaReal(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = dates.parseIso(value);
  return Number.isFinite(parsed.getTime()) && dates.isoDate(parsed) === value ? value : null;
}

/** Fechamento da fatura, ou `null` quando a fatura não informa a data. @param {any} bill */
function fechamentoDaFatura(bill) {
  return diaReal(bill?.closingDate);
}

/** Mês de vencimento (`YYYY-MM`) usado pela atribuição de ciclo da Pluggy. @param {unknown} dueDate */
function mesDaFatura(dueDate) {
  const dia = diaReal(typeof dueDate === 'string' ? dueDate.slice(0, 10) : null);
  return dia === null ? null : dia.slice(0, 7);
}

/** Faturas fechadas cujo fechamento cai no recorte da consulta. @param {any[]} bills
 * @param {string} de @param {string} ate */
function faturasDoPeriodo(bills, de, ate) {
  return (bills ?? [])
    .filter(bill => {
      const close = fechamentoDaFatura(bill);
      return close !== null && close >= de && close <= ate;
    })
    .sort((a, b) => fechamentoDaFatura(a).localeCompare(fechamentoDaFatura(b)));
}

/** Fatura publicada imediatamente anterior (maior fechamento menor que o da fatura). */
function faturaAnterior(bills, bill) {
  const close = fechamentoDaFatura(bill);
  if (close === null) return null;
  let anterior = null;
  for (const candidata of bills ?? []) {
    const candidato = fechamentoDaFatura(candidata);
    if (candidato === null || candidato >= close) continue;
    if (anterior === null || candidato > fechamentoDaFatura(anterior)) anterior = candidata;
  }
  return anterior;
}

/** Ciclo da fatura: do fechamento anterior (exclusivo) até o fechamento dela
 * (inclusivo). Sem fatura anterior, recua um mês pelo dia do fechamento. */
function cicloDaFatura(bills, bill) {
  const close = fechamentoDaFatura(bill);
  if (close === null) return null;
  const anterior = faturaAnterior(bills, bill);
  return {
    from: anterior ? fechamentoDaFatura(anterior) : dates.addMonths(close, -1),
    to: close,
  };
}

/** Janela de leitura do razão: cobre os ciclos inteiros das faturas selecionadas,
 * inclusive os movimentos anteriores ao `de` da consulta. */
function intervaloDeLeitura(bills, de, ate) {
  const selecionadas = faturasDoPeriodo(bills, de, ate);
  const ciclos = selecionadas.map(bill => cicloDaFatura(bills, bill)).filter(Boolean);
  if (ciclos.length === 0) return null;
  return {
    from: ciclos.reduce((minimo, ciclo) => (ciclo.from < minimo ? ciclo.from : minimo), ciclos[0].from),
    to: ciclos.reduce((maximo, ciclo) => (ciclo.to > maximo ? ciclo.to : maximo), ciclos[0].to),
    months: [...new Set(selecionadas.map(bill => mesDaFatura(bill.dueDate)).filter(Boolean))],
    billIds: [...new Set(selecionadas.map(bill => bill.id).filter(Boolean))],
  };
}

/** O mês previsto da linha já fechou antes da data dela? A previsão congela no
 * dia da compra e envelhece: se a fatura daquele mês fechou antes do
 * lançamento, ela não pode mais carregá-lo. Sem a fatura do mês no cache não há
 * prova, e a dúvida permanece. */
function previsaoEnvelhecida(bills, mes, data) {
  if (!mes) return false;
  const doMes = (bills ?? []).filter(bill => mesDaFatura(bill?.dueDate) === mes);
  if (doMes.length === 0) return false;
  return doMes.every(bill => {
    const close = fechamentoDaFatura(bill);
    return close !== null && close < data;
  });
}

/** Ciclo publicado de OUTRA fatura que contém a data; `null` quando nenhum. */
function cicloQueContem(bills, data, exceto) {
  for (const candidata of bills ?? []) {
    if (candidata === exceto) continue;
    const ciclo = cicloDaFatura(bills, candidata);
    if (ciclo && data > ciclo.from && data <= ciclo.to) return candidata;
  }
  return null;
}

/** Atribuição da linha à fatura: `pertence`, `nao` ou `ambigua`. O id de fatura
 * explícito (revisado ou do payload) manda; a abertura no fechamento
 * compartilhado fica com a fatura NOVA; a previsão só decide quando a data não
 * a desmente. Previsão comprovadamente vencida nunca reabre a fatura antiga;
 * quando data e previsão ainda apontam para ciclos plausíveis distintos, as
 * duas faturas ficam em dúvida — inclusive na consulta de um ciclo só. */
function atribuicaoDaFatura(row, bill, ciclo, bills) {
  if (row.billId) return row.billId === bill.id ? 'pertence' : 'nao';
  if (row.isOpening) {
    // A abertura carrega o saldo ANTERIOR: abre a fatura que começa no dia dela.
    // No fechamento compartilhado ela pertence à fatura nova, nunca à que fechou.
    if (row.date === ciclo.from) return 'pertence';
    if (row.date === ciclo.to) return 'nao';
  }
  const mes = mesDaFatura(bill?.dueDate);
  const noCiclo = row.date > ciclo.from && row.date <= ciclo.to;
  if (!row.billMonth) return noCiclo ? 'pertence' : 'nao';
  if (row.billMonth === mes) {
    if (noCiclo) return 'pertence';
    // A fatura prevista já fechou antes do lançamento: a previsão venceu e não
    // pode reabrir esta fatura. A data (outro ciclo) é a única prova restante.
    if (previsaoEnvelhecida(bills, row.billMonth, row.date)) return 'nao';
    // A data cai no ciclo de outra fatura e a previsão ainda é plausível: sem
    // prova, nenhuma das duas pode confirmar divergência.
    return cicloQueContem(bills, row.date, bill) ? 'ambigua' : 'pertence';
  }
  if (!noCiclo) return 'nao';
  // Data e previsão apontam para faturas diferentes. A data vence quando prova
  // que a previsão envelheceu; senão, as duas faturas ficam em dúvida.
  return previsaoEnvelhecida(bills, row.billMonth, row.date) ? 'pertence' : 'ambigua';
}

/** A linha pertence à fatura? Booleano para quem só publica; a reconstrução usa
 * a atribuição completa. */
function pertenceAFatura(row, bill, ciclo, bills = []) {
  return atribuicaoDaFatura(row, bill, ciclo, bills) === 'pertence';
}

/** Pagamento por data: o dia do fechamento anterior abre o ciclo seguinte; o
 * dia do fechamento desta fatura abre o próximo, para cada movimento ser
 * contado uma única vez entre ciclos adjacentes. O id explícito ainda manda,
 * mas o total fechado só aceita o que foi datado até o fechamento. */
function pertenceAoPagamento(row, bill, ciclo) {
  if (row.billId) return row.billId === bill.id;
  return row.date >= ciclo.from && row.date < ciclo.to;
}

/** O pagamento tem alguma identidade própria (vínculo, referência financeira ou
 * id externo do payload)? Sem ela, dois registros iguais não provam que são
 * dois pagamentos. */
function identidadeComprovada(row) {
  return Boolean(row.transferredId || row.financialId || row.externalId);
}

/** Cópia do mesmo pagamento: referência estável comum (vínculo, financeiro ou
 * id externo) ou ligação explícita entre os registros. Valor, dia e conta
 * iguais NÃO bastam: dois pagamentos legítimos podem coincidir. */
function mesmaCopiaDePagamento(a, b) {
  if (a.transferredId && a.transferredId === b.transferredId) return true;
  if (a.financialId && a.financialId === b.financialId) return true;
  if (a.externalId && a.externalId === b.externalId) return true;
  return Boolean((a.transferredId && a.transferredId === b.id)
    || (b.transferredId && b.transferredId === a.id));
}

/** Grupos de cópias pelo vínculo transitivo das identidades comprovadas. */
function gruposDePagamento(pagamentos) {
  const pai = pagamentos.map((_, indice) => indice);
  const raiz = (indice) => {
    let atual = indice;
    while (pai[atual] !== atual) atual = pai[atual];
    return atual;
  };
  pagamentos.forEach((pagamento, i) => {
    pagamentos.forEach((outro, j) => {
      if (j <= i || !mesmaCopiaDePagamento(pagamento, outro)) return;
      pai[raiz(j)] = raiz(i);
    });
  });
  const grupos = new Map();
  pagamentos.forEach((pagamento, indice) => {
    const chave = raiz(indice);
    grupos.set(chave, [...(grupos.get(chave) ?? []), pagamento]);
  });
  return [...grupos.values()];
}

/** Um pagamento por grupo de cópia; o alvo de uma ligação explícita ou o
 * vinculado representa o evento creditado. */
function representanteDoPagamento(grupo) {
  const alvos = new Set(grupo.map(row => row.transferredId).filter(Boolean));
  return grupo.find(row => alvos.has(row.id))
    ?? grupo.find(row => row.transferredId)
    ?? grupo.find(row => row.financialId || row.externalId) ?? grupo[0];
}

/** Pagamentos iguais no mesmo dia/conta sem identidade própria suficiente: a
 * escolha entre contar um ou todos pode mudar o total reconstruído. */
function duvidasDeIdentidade(representantes) {
  const iguais = new Map();
  for (const row of representantes) {
    const chave = `${row.date}|${row.amount}`;
    iguais.set(chave, [...(iguais.get(chave) ?? []), row]);
  }
  return [...iguais.values()].filter(grupo => grupo.length > 1
    && grupo.some(row => !identidadeComprovada(row)));
}

/** Pagamentos do fechamento: um por evento comprovado e a quantidade que a
 * igualdade sem identidade ainda deixa em dúvida. */
function pagamentosDoFechamento(rows, bill, ciclo, corte) {
  const candidatos = (rows ?? []).filter(row => row.amount > 0 && row.isPayment
    && row.date <= corte && pertenceAoPagamento(row, bill, ciclo));
  const representantes = gruposDePagamento(candidatos).map(representanteDoPagamento);
  return { pagamentos: representantes, duvidas: duvidasDeIdentidade(representantes) };
}

/** Parte publicada (contagem e soma em centavos positivos). */
function parte(lista, valor) {
  return { count: lista.length, amount: lista.reduce((soma, row) => soma + valor(row), 0) };
}

/** A fatura tem id textual único no cache da conta? Sem isso não há como provar
 * qual fatura publicada está sendo conferida. */
function faturaComIdUnico(bill, bills) {
  const id = bill?.id;
  return typeof id === 'string' && id !== ''
    && (bills ?? []).filter(outra => outra?.id === id).length === 1;
}

/** Saldo de partida observável: abertura de fatura ou total da fatura anterior,
 * uma vez só. Sem os dois, o saldo é desconhecido e não vira zero. */
function saldoDePartida(doCiclo, anterior) {
  const aberturas = doCiclo.filter(row => row.isOpening && row.amount < 0);
  if (aberturas.length > 0) {
    return { previousBalance: aberturas.reduce((soma, row) => soma - row.amount, 0),
      previousSource: 'abertura', aberturas };
  }
  if (anterior && Number.isFinite(anterior.totalAmount)) {
    return { previousBalance: anterior.totalAmount, previousSource: 'fatura_anterior', aberturas };
  }
  return { previousBalance: null, previousSource: null, aberturas };
}

/** Uma fatura: total publicado, componentes do ciclo e projeção no fechamento.
 * `paidAmount`/`remaining` ficam nulos nesta entrega: a liquidação histórica
 * não é auditada e o cache pode ter parado antes do corte. */
function reconstruirFatura({ bill, bills, rows, asOf, toleranceCents = TOLERANCE_CENTS }) {
  const ciclo = cicloDaFatura(bills, bill);
  const total = Number.isFinite(bill?.totalAmount) ? bill.totalAmount : null;
  const base = {
    billId: bill?.id ?? null,
    closingDate: fechamentoDaFatura(bill),
    dueDate: diaReal(bill?.dueDate),
    month: mesDaFatura(bill?.dueDate),
    cycle: ciclo,
    closedTotal: total,
    paidAmount: null,
    remaining: null,
    projection: null,
    difference: null,
    previousBalance: null,
    previousSource: null,
    components: { purchases: parte([], () => 0), credits: parte([], () => 0),
      payments: parte([], () => 0), opening: parte([], () => 0) },
    ledgerIds: [],
    status: 'incomplete',
    reasons: [],
  };
  if (total === null) return { ...base, reasons: ['total_ausente'] };
  if (ciclo === null) return { ...base, reasons: ['fechamento_invalido'] };
  if (!faturaComIdUnico(bill, bills)) {
    return { ...base, reasons: ['identidade_da_fatura_ambigua'] };
  }
  // O total fechado é reconstruído NO fechamento: movimentos posteriores (mesmo
  // com id explícito da fatura) liquidam a dívida, mas não alteram o histórico.
  const corte = asOf < ciclo.to ? asOf : ciclo.to;
  const atribuidas = (rows ?? []).filter(row => row.date <= corte)
    .map(row => ({ row, atribuicao: atribuicaoDaFatura(row, bill, ciclo, bills) }));
  const doCiclo = atribuidas.filter(item => item.atribuicao === 'pertence')
    .map(item => item.row);
  const ambiguas = atribuidas.filter(item => item.atribuicao === 'ambigua'
    && !item.row.isPayment && item.row.amount !== 0);
  const { previousBalance, previousSource, aberturas } = saldoDePartida(
    doCiclo, faturaAnterior(bills, bill));
  const compras = doCiclo.filter(row => !row.isOpening && row.amount < 0);
  const creditos = doCiclo.filter(row => row.amount > 0 && !row.isPayment);
  const { pagamentos, duvidas } = pagamentosDoFechamento(rows, bill, ciclo, corte);
  const purchases = parte(compras, row => -row.amount);
  const credits = parte(creditos, row => row.amount);
  const payments = parte(pagamentos, row => row.amount);
  const opening = parte(aberturas, row => -row.amount);
  const ledgerIds = [...aberturas, ...compras, ...creditos, ...pagamentos]
    .map(row => row.id).filter(Boolean);
  const components = { purchases, credits, payments, opening };
  const projection = previousBalance === null ? null
    : previousBalance + purchases.amount - credits.amount - payments.amount;
  const razoes = [];
  if (ambiguas.length > 0) razoes.push('atribuicao_ambigua');
  if (previousBalance === null) razoes.push('saldo_inicial_desconhecido');
  // Sem identidade comprovada, contar um ou todos os iguais permite totais
  // distintos: a diferença e a projeção deixam de ser publicáveis mesmo quando
  // todos os extremos divergem, porque uma combinação intermediária pode fechar.
  if (duvidas.length > 0) razoes.push('identidade_de_pagamento_ambigua');
  if (razoes.length > 0) {
    return {
      ...base,
      components,
      ledgerIds: [...new Set(ledgerIds)].sort(),
      status: 'incomplete',
      reasons: razoes,
    };
  }
  const difference = total - projection;
  const conferida = Math.abs(difference) <= toleranceCents;
  return {
    ...base,
    projection,
    difference,
    previousBalance,
    previousSource,
    components,
    ledgerIds: [...new Set(ledgerIds)].sort(),
    status: conferida ? 'ok' : 'divergent',
    reasons: conferida ? ['fatura_conferida'] : ['valor_divergente'],
  };
}

module.exports = {
  TOLERANCE_CENTS,
  mesDaFatura,
  fechamentoDaFatura,
  faturasDoPeriodo,
  faturaAnterior,
  cicloDaFatura,
  intervaloDeLeitura,
  pertenceAFatura,
  reconstruirFatura,
};
