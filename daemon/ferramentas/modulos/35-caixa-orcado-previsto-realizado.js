'use strict';
// @ts-check
// Ferramenta MCP `comparar_orcado_previsto_realizado`: a mesma janela de caixa
// vista pelas três colunas — orçado, projetado e realizado — sem substituir uma
// pela outra. Orçado e projetado saem do modelo de totais da tela Projeção
// (`web/forecast-totais-model.js`); o realizado de mês fechado vem do razão e
// dos aportes (fonte `cashMonth`). Ausente é null com motivo, nunca zero.

const C = require('../comum.js');
const Totais = require('../../../web/forecast-totais-model.js');
const { effectsOfMonth } = require('../../../actual/holerite-efeitos.js');
const { payslipCreditMonth, REGULAR_PAYSLIP_TYPES } = require('../../../actual/plano.js');
const { addDays } = require('../../../lib/dates.js');

const LIMITE_MESES = 12;
const MOTIVO_JANELA = 'mês fora da janela da Projeção: orçado e projetado só existem do mês em andamento em diante';
const MOTIVO_ENVELOPE = 'Envelope: não há plano orçado futuro por mês; a comparação fica parcial';
const MOTIVO_SEM_PLANO = 'mês sem plano orçado: ausente é null, nunca zero';
const MOTIVO_FUTURO = 'mês futuro: ainda não há realizado';
const MOTIVO_CAIXA = 'realizado do mês indisponível: sem leitura do caixa';
const MOTIVO_APORTE = 'aporte do mês indisponível';
const MOTIVO_PENDENTE = 'mês em andamento: apenas o realizado até hoje';
const MOTIVO_PARCIAL = 'mês em andamento: realizado até hoje e pendente do restante do mês';
const MOTIVO_SEM_FOLHA = 'sem holerite no mês: visão econômica indisponível';
const SEM_MENSAL_DE_REFERENCIA = 'sem holerite mensal de referência';
const MOTIVO_SEM_REFERENCIA = `${SEM_MENSAL_DE_REFERENCIA}: visão econômica indisponível`;
const MOTIVO_SEM_CREDITO = 'sem crédito líquido confirmado no caixa realizado do mês';
const MOTIVO_SEM_CONFERENCIA = 'conferência indisponível';
const MOTIVO_COMPOSICAO = 'consignado com composição desconhecida: encargos indisponíveis';
const MOTIVO_CONCILIACAO = 'pagamento do consignado no caixa sem conciliação com o holerite';

const ESCOPO_ECONOMICO = Object.freeze({
  renda: 'receita de caixa mais retenções elegíveis da folha: todo desconto exceto impostos e compensação; a receita fica líquida de IRRF/INSS',
  despesa: 'despesa de caixa mais descontos da folha que são consumo e os encargos do consignado; o principal da dívida não é consumo',
  savingsContribution: 'poupança na folha: previdência do participante, contrapartida da patrocinadora e FGTS, por tipo de folha',
  resultado: 'receita econômica menos despesa econômica: capacidade antes de aportes e do principal da dívida',
  estimativa: 'mês sem holerite usa o último mês com folha como referência (regular quando houver) e sai estimated',
});

const ESCOPO = Object.freeze({
  orcado: 'orçamento atual (current_budget) do mês; mês sem linha de orçamento é null, nunca zero',
  projetado: 'Projeção da tela: agendamento mais mediana/run rate; mês em andamento = realizado + pendente',
  realizado: 'razão das contas no orçamento até hoje no mês em andamento; aportes pela conta de Investimentos/Reserva',
});

const COLUNA = {
  type: ['object', 'null'],
  properties: {
    receita: C.money, despesa: C.money, aportes: C.money, resultado: C.money,
    motivo: { type: ['string', 'null'] },
  },
};

const NATUREZA = { type: ['string', 'null'], enum: ['measured', 'estimated', null] };

const VALOR_ECONOMICO = {
  type: ['object', 'null'],
  properties: {
    valor: C.money,
    natureza: NATUREZA,
    motivo: { type: ['string', 'null'] },
  },
};

const POUPANCA_FOLHA = {
  type: ['object', 'null'],
  properties: {
    valor: C.money, previdencia: C.money, patronal: C.money, fgts: C.money,
    natureza: NATUREZA, motivo: { type: ['string', 'null'] },
    porTipoFolha: { type: 'array', items: { type: 'object', properties: {
      tipoFolha: { type: 'string' }, valor: C.money, previdencia: C.money, patronal: C.money, fgts: C.money,
      natureza: NATUREZA } } },
  },
};

const COLUNA_ECONOMICA = {
  type: ['object', 'null'],
  properties: {
    renda: VALOR_ECONOMICO, despesa: VALOR_ECONOMICO,
    savingsContribution: POUPANCA_FOLHA, resultado: VALOR_ECONOMICO,
  },
};

const MES_COMPARADO = {
  type: 'object',
  properties: {
    mes: { type: 'string' },
    regime: { type: 'string', enum: ['fechado', 'em andamento', 'futuro'] },
    orcado: COLUNA, previsto: COLUNA, realizado: COLUNA,
    motivos: { type: 'object', properties: {
      orcado: { type: ['string', 'null'] }, previsto: { type: ['string', 'null'] },
      realizado: { type: ['string', 'null'] } } },
    parcial: { type: ['object', 'null'], properties: {
      realizado: COLUNA, pendente: COLUNA, motivo: { type: 'string' } } },
    comparavel: { type: 'object', properties: {
      comparavel: { type: 'boolean' }, motivo: { type: ['string', 'null'] } } },
    economica: { type: 'object', properties: {
      orcado: COLUNA_ECONOMICA, previsto: COLUNA_ECONOMICA,
      realizado: { ...COLUNA_ECONOMICA, properties: {
        ...COLUNA_ECONOMICA.properties, parcial: { type: 'boolean' } } },
      motivos: { type: 'object', properties: {
        orcado: { type: ['string', 'null'] }, previsto: { type: ['string', 'null'] },
        realizado: { type: ['string', 'null'] },
        folhasExcluidas: { type: 'array', items: { type: 'string' } } } },
      comparavel: { type: 'object', properties: {
        comparavel: { type: 'boolean' }, motivo: { type: ['string', 'null'] } } } } },
  },
};

const definicoes = [
  { name: 'comparar_orcado_previsto_realizado', title: 'Orçado, projetado e realizado de caixa e econômico',
    description: 'Compara, mês a mês em até 12 meses, o orçado, o projetado e o realizado de caixa (receita, despesa, aportes e resultado) sem substituir um pelo outro. O orçado é o orçamento atual (current_budget), não um retrato; o projetado vem da tela Projeção e o realizado do razão, com os aportes pela conta de Investimentos/Reserva. Mês sem plano orçado, fora da janela da Projeção ou futuro sai null com motivo, nunca zero. No mês em andamento, parcial separa o realizado até hoje do pendente. comparavel diz quando as três colunas podem ser lidas lado a lado; em Envelope a comparação é parcial. Com visao economica ou ambas, acrescenta por mês o bloco economica: receita de caixa mais retenções elegíveis da folha (líquida de IRRF/INSS), despesa de caixa mais o consumo da folha e os encargos do consignado — o principal da dívida não é consumo —, poupança na folha (previdência, contrapartida e FGTS, por tipo de folha) e resultado antes de aportes. Orçado e projetado econômicos são sempre estimated. Sem folha mensal, os efeitos regulares ausentes vêm do último mês de crédito com folha mensal até o mês em andamento. As folhas próprias do mês entram uma vez. Uma estimativa limitada às próprias folhas informa quando falta referência. Consignado com composição desconhecida deixa a despesa e o resultado econômicos null com motivo. No mês em andamento, o realizado econômico aplica apenas os efeitos das folhas com crédito confirmado no caixa. Se excluir alguma folha por crédito divergente ou não confirmado, o realizado com folhas confirmadas sai com parcial: true e o motivo identifica as folhas excluídas por tipo e competência.',
    inputSchema: { type: 'object', properties: {
      de: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', description: 'mês inicial YYYY-MM; padrão: mês em andamento' },
      ate: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', description: 'mês final YYYY-MM; padrão: 11 meses depois de de (a janela tem no máximo 12 meses)' },
      visao: { type: 'string', enum: ['caixa', 'economica', 'ambas'], description: 'caixa (padrão): só a visão de caixa; economica: só o bloco econômico; ambas: as duas' },
    }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({
      de: { type: 'string' }, ate: { type: 'string' },
      fonteOrcamento: { type: 'string', enum: ['current_budget'] },
      modoOrcamento: { type: ['string', 'null'] },
      orcadoDisponivel: { type: 'boolean' },
      comparacaoParcial: { type: 'boolean' },
      comparacaoMotivo: { type: ['string', 'null'] },
      escopo: { type: 'object', properties: {
        orcado: { type: 'string' }, projetado: { type: 'string' }, realizado: { type: 'string' },
        economica: { type: 'object', properties: {
          renda: { type: 'string' }, despesa: { type: 'string' }, savingsContribution: { type: 'string' },
          resultado: { type: 'string' }, estimativa: { type: 'string' } } } } },
      rows: { type: 'array', items: MES_COMPARADO },
    }) },
];

/** Índice absoluto do mês: 2026-01 → 2026·12. */
const indiceMes = chave => Number(chave.slice(0, 4)) * 12 + Number(chave.slice(5, 7)) - 1;
/** Chave YYYY-MM de um índice absoluto. */
const chaveMes = indice => `${Math.floor(indice / 12)}-${String((indice % 12) + 1).padStart(2, '0')}`;

/** "fechado", "em andamento" ou "futuro" pelo mês em andamento do servidor. */
function regimeDoMes(chave, atual) {
  return chave < atual ? 'fechado' : chave === atual ? 'em andamento' : 'futuro';
}

/** Janela inclusiva de até 12 meses, validada antes de qualquer leitura. */
function janela(args, atual) {
  const de = args.de ?? atual;
  const ate = args.ate ?? chaveMes(indiceMes(de) + LIMITE_MESES - 1);
  const tamanho = indiceMes(ate) - indiceMes(de) + 1;
  if (tamanho < 1 || tamanho > LIMITE_MESES) {
    throw C.toolError(`invalid_range: a janela deve ter de 1 a ${LIMITE_MESES} meses, com de ≤ ate`);
  }
  return { de, ate, meses: Array.from({ length: tamanho }, (_, i) => chaveMes(indiceMes(de) + i)) };
}

/** Todos os meses da Projeção por chave inteira (202601) → posição e payload do mês. */
function indexarProjecao(forecast) {
  const totais = Totais.porBase(forecast);
  const index = new Map();
  (forecast.months || []).forEach((month, i) => index.set(Number(month.ym), { month, i }));
  return { forecast, totais, index, coverage: Totais.budgetCoverage(forecast), envelope: Totais.isEnvelope(forecast) };
}

/** Coluna em reais a partir de valores em centavos; `null` é ausência, não zero. */
function coluna(receita, despesa, aportes) {
  const resultado = Number.isFinite(receita) && Number.isFinite(despesa) ? receita - despesa : null;
  return {
    receita: C.reais(receita), despesa: C.reais(despesa), aportes: C.reais(aportes),
    resultado: C.reais(resultado),
    motivo: Number.isFinite(aportes) ? null : MOTIVO_APORTE,
  };
}

/** Realizado/pendente do mês em andamento já vêm em centavos do motor da Projeção. */
const colunaDoSplit = split => coluna(split?.receita, split?.despesa, split?.aportes);

/** O parcial do mês em andamento: o que aconteceu até hoje e o que falta do mês. */
function parcialDoMes(month) {
  const pendente = month.pendente;
  const temPendente = Number.isFinite(pendente?.receita) && Number.isFinite(pendente?.despesa);
  return {
    realizado: colunaDoSplit(month.realizado),
    pendente: temPendente ? colunaDoSplit(pendente) : null,
    motivo: temPendente ? MOTIVO_PARCIAL : MOTIVO_PENDENTE,
  };
}

/** Realizado de um mês fechado a partir da fonte de caixa; sem leitura, null. */
function realizadoDoCaixa(caixa) {
  if (!caixa || !Number.isFinite(caixa.receita) || !Number.isFinite(caixa.despesa)) return null;
  const valores = coluna(caixa.receita, caixa.despesa, caixa.aportes);
  if (valores.motivo) valores.motivo = caixa.motivo || MOTIVO_APORTE;
  return valores;
}

/** As três colunas só são comparáveis quando existem e têm o mesmo regime de leitura. */
function comparabilidade({ regimeAtual, orcado, previsto, realizado, motivos, envelope }) {
  if (envelope) return { comparavel: false, motivo: MOTIVO_ENVELOPE };
  if (!previsto) return { comparavel: false, motivo: MOTIVO_JANELA };
  if (!orcado) return { comparavel: false, motivo: motivos.orcado || MOTIVO_SEM_PLANO };
  if (!realizado) return { comparavel: false, motivo: regimeAtual === 'futuro' ? MOTIVO_FUTURO : (motivos.realizado || MOTIVO_CAIXA) };
  if (regimeAtual === 'em andamento') {
    return { comparavel: false, motivo: 'mês em andamento: o realizado cobre até hoje e o orçado/projetado, o mês inteiro' };
  }
  return { comparavel: true, motivo: null };
}

/** Colunas orçada e projetada do mês a partir das grades da Projeção. */
function colunasDaProjecao(entrada, ctx) {
  if (!entrada) return { orcado: null, previsto: null, motivoOrcado: MOTIVO_JANELA, motivoPrevisto: MOTIVO_JANELA };
  const grade = ctx.totais.proj.grade;
  const i = entrada.i;
  const previsto = coluna(grade.receita[i], grade.despesa[i], grade.aportes[i]);
  if (ctx.envelope) return { orcado: null, previsto, motivoOrcado: MOTIVO_ENVELOPE, motivoPrevisto: null };
  if (!ctx.coverage[i]) return { orcado: null, previsto, motivoOrcado: MOTIVO_SEM_PLANO, motivoPrevisto: null };
  const orc = ctx.totais.orc.grade;
  return { orcado: coluna(orc.receita[i], orc.despesa[i], orc.aportes[i]), previsto, motivoOrcado: null, motivoPrevisto: null };
}

/** Realizado do mês: split da Projeção no mês em andamento, fonte de caixa nos fechados. */
function realizadoDoMes(chave, regimeAtual, entrada, caixa) {
  if (regimeAtual === 'futuro') return { realizado: null, parcial: null, motivo: MOTIVO_FUTURO };
  if (regimeAtual === 'em andamento' && entrada?.month?.realizado) {
    return { realizado: colunaDoSplit(entrada.month.realizado), parcial: parcialDoMes(entrada.month), motivo: null };
  }
  const realizado = realizadoDoCaixa(caixa.get(chave));
  return { realizado, parcial: null, motivo: realizado ? null : MOTIVO_CAIXA };
}

/** Uma linha: regime, três colunas, motivos do que faltou e o veredito de comparabilidade. */
function linhaDoMes(chave, ctx) {
  const regimeAtual = regimeDoMes(chave, ctx.atual);
  const entrada = ctx.index.get(Number(chave.replace('-', '')));
  const colunas = colunasDaProjecao(entrada, ctx);
  const caixa = realizadoDoMes(chave, regimeAtual, entrada, ctx.caixa);
  const motivos = { orcado: colunas.motivoOrcado, previsto: colunas.motivoPrevisto, realizado: caixa.motivo };
  return {
    mes: chave, regime: regimeAtual,
    orcado: colunas.orcado, previsto: colunas.previsto, realizado: caixa.realizado,
    motivos, parcial: caixa.parcial,
    comparavel: comparabilidade({ regimeAtual, orcado: colunas.orcado, previsto: colunas.previsto,
      realizado: caixa.realizado, motivos, envelope: ctx.envelope }),
  };
}

/** Meses que precisam da fonte de caixa: fechados e o mês em andamento sem split. */
function mesesDeCaixa(meses, atual, index) {
  return meses.filter(chave => {
    const regimeAtual = regimeDoMes(chave, atual);
    if (regimeAtual === 'futuro') return false;
    if (regimeAtual === 'em andamento' && index.get(Number(chave.replace('-', '')))?.month?.realizado) return false;
    return true;
  });
}

/** Lê o caixa uma vez por mês; falha de leitura vira ausência com motivo, não erro geral. */
async function lerCaixas(sources, meses, atual, index) {
  const caixa = new Map();
  if (typeof sources.cashMonth !== 'function') return caixa;
  await Promise.all(mesesDeCaixa(meses, atual, index).map(async chave => {
    try { caixa.set(chave, await sources.cashMonth(chave)); } catch { caixa.set(chave, null); }
  }));
  return caixa;
}

/** A referência é o último mês de crédito com folha mensal até o mês em andamento. */
function mesDeReferencia(payslips, atual) {
  return payslips.filter(slip => slip.tipo === 'mensal').map(payslipCreditMonth)
    .filter(mes => mes && mes <= atual).sort().pop() ?? null;
}

/** Lê holerites e a evidência uma vez; leitura indisponível vira `null`, nunca folha vazia.
 * `corteDoRazao` repete o corte do caixa realizado (`monthWindow`): hoje incluído e contas
 * fechadas consideradas; sem ele, o corte segue o recorte parcial da Projeção. */
async function lerFolhas(sources, meses, hoje, caixaAtual, { corteDoRazao = false } = {}) {
  if (typeof sources.payslips !== 'function') return null;
  let doc;
  try { doc = await sources.payslips(); } catch { return null; }
  if (!doc) return null;
  const payslips = Object.values(doc.holerites || {});
  const referencia = mesDeReferencia(payslips, hoje.slice(0, 7));
  const comFolha = new Set(payslips.map(payslipCreditMonth).filter(mes => meses.includes(mes)));
  if (referencia) comFolha.add(referencia);
  // A Projeção põe hoje no pendente; o razão inclui hoje e não descarta conta fechada.
  const split = !corteDoRazao && Boolean(caixaAtual?.parcial);
  const ate = split ? hoje : addDays(hoje, 1);
  const corte = { month: hoje.slice(0, 7), to: ate, openAccountsOnly: split };
  let evidence = null;
  if (typeof sources.payrollEvidence === 'function') {
    try { evidence = await sources.payrollEvidence([...comFolha], corte); } catch { evidence = null; }
  }
  const fallback = { contas: [], contractsDoc: null, months: null, fgtsStatement: null };
  const conferencia = caixaAtual?.realizado && comFolha.has(caixaAtual.mes)
    ? await lerCreditosRealizados(sources, doc, hoje, corte) : null;
  return { doc, payslips, referencia, evidence: evidence ?? fallback, conferencia, cache: new Map() };
}

/** Usa o mesmo corte do caixa. */
async function lerCreditosRealizados(sources, doc, hoje, { month, to: ate, openAccountsOnly }) {
  if (typeof sources.realizedPayslipCredits !== 'function') return { ate, estados: null };
  try {
    const conferencias = await sources.realizedPayslipCredits({ doc, today: hoje, from: `${month}-01`,
      to: ate, openAccountsOnly });
    return { ate, estados: new Map(conferencias.map(item => [item.key, item.status])) };
  } catch { return { ate, estados: null }; }
}

/** Descontos da folha que são consumo: os demais descontos são imposto, poupança ou principal. */
function despesaDaRubrica(row) {
  if (row.tipo !== 'desconto') return 0;
  if (row.economic === 'economicExpense' && row.classe !== 'imposto') return row.valor;
  if (row.economic !== 'debtService') return 0;
  if (!row.composicao || row.composicao === 'desconhecida') return null;
  return (row.composicao.juros ?? 0) + (row.composicao.outrosEncargos ?? 0);
}

/** Soma a poupança na folha por tipo, sem deixar a estimativa virar observação. */
function somarPoupanca(soma, savings) {
  soma.previdencia += savings.previdencia;
  soma.patronal += savings.patronal;
  soma.fgts += savings.fgts;
  if (savings.natureza === 'estimated') soma.estimado = true;
  const atual = soma.porTipoFolha.get(savings.tipoFolha) ?? { tipoFolha: savings.tipoFolha,
    valor: 0, previdencia: 0, patronal: 0, fgts: 0, estimado: false };
  atual.valor += savings.total;
  atual.previdencia += savings.previdencia;
  atual.patronal += savings.patronal;
  atual.fgts += savings.fgts;
  atual.estimado = atual.estimado || savings.natureza === 'estimated';
  soma.porTipoFolha.set(savings.tipoFolha, atual);
}

/** Agrega os efeitos das folhas selecionadas. */
function agregarEfeitos(porFolha, mes) {
  const soma = { retencoes: 0, despesa: 0, previdencia: 0, patronal: 0, fgts: 0, estimado: false,
    principalConsignado: 0, jurosEEncargosConsignado: 0, composicaoDesconhecida: false,
    porTipoFolha: new Map(), consignados: new Map() };
  for (const [slip, efeito] of porFolha ?? []) {
    soma.retencoes += efeito.ponte.retencoes;
    const propria = payslipCreditMonth(slip) === mes;
    efeito.rubricas.forEach((row, i) => {
      const despesa = despesaDaRubrica(row);
      soma.despesa = soma.despesa === null || despesa === null ? null : soma.despesa + despesa;
      // Principal e encargos do consignado são o mesmo serviço da dívida: o principal é
      // transferência e os encargos são consumo. Sem composição, o total fica `desconhecida`.
      if (row.economic === 'debtService') {
        if (!row.composicao || row.composicao === 'desconhecida') soma.composicaoDesconhecida = true;
        else {
          soma.principalConsignado += row.composicao.principal ?? 0;
          soma.jurosEEncargosConsignado += (row.composicao.juros ?? 0) + (row.composicao.outrosEncargos ?? 0);
        }
      }
      // As rubricas impressas preservam a ordem da folha. As linhas do empregador vêm depois.
      const conta = slip.rubricas[i]?.conta;
      if (propria && conta && row.economic === 'debtService') {
        const anterior = soma.consignados.get(conta);
        soma.consignados.set(conta, { valor: (anterior?.valor ?? 0) + row.valor,
          reconhecido: anterior?.reconhecido || row.reconhecidoEm === 'consignadoOrcado' });
      }
    });
    somarPoupanca(soma, efeito.savingsContribution);
  }
  if (!soma.porTipoFolha.size) return null;
  return { ...soma, porTipoFolha: [...soma.porTipoFolha.values()] };
}

/** Aplica a conferência às folhas do mês e identifica as excluídas no corte do caixa. */
function efeitosConferidos(porFolha, conferencia, mes) {
  const confirmadas = new Map();
  const excluidas = [];
  for (const [slip, efeito] of porFolha ?? []) {
    const estado = conferencia.estados?.get(`${slip.competencia}:${slip.tipo}`);
    if (estado === 'ok') confirmadas.set(slip, efeito);
    else if (estado === 'divergent' || !slip.disponibilidade || slip.disponibilidade < conferencia.ate) {
      excluidas.push(`${slip.tipo} (${slip.competencia})`);
    }
  }
  const causa = !conferencia.estados ? MOTIVO_SEM_CONFERENCIA
    : excluidas.length ? 'holerites excluídos por crédito divergente ou não confirmado' : null;
  const motivo = excluidas.length ? `${causa}: ${excluidas.join(', ')}` : causa;
  return { efeitos: agregarEfeitos(confirmadas, mes), excluidas, motivo };
}

/** Calcula os efeitos por folha uma vez, com a composição e a evidência do mês inteiro. */
function efeitosPorFolha(folhas, mes) {
  if (!folhas || !mes) return null;
  if (folhas.cache.has(mes)) return folhas.cache.get(mes);
  let efeitos = null;
  try {
    efeitos = effectsOfMonth({ payslips: folhas.payslips, month: mes,
      naturezas: folhas.doc.naturezas ?? {}, evidence: folhas.evidence });
  } catch { efeitos = null; }
  folhas.cache.set(mes, efeitos);
  return efeitos;
}

/** Completa o plano com os tipos regulares ausentes, preservando as folhas próprias. */
function efeitosDosPlanos(folhas, porFolha, efeitos, mes) {
  const tipos = new Set(Array.from(porFolha?.keys() ?? [], slip => slip.tipo));
  if (tipos.has('mensal')) return { efeitos, motivo: null };
  const referencia = efeitosPorFolha(folhas, folhas?.referencia);
  if (!referencia?.size) {
    return { efeitos, motivo: efeitos
      ? `${SEM_MENSAL_DE_REFERENCIA}: estimativa limitada aos holerites do mês`
      : MOTIVO_SEM_REFERENCIA };
  }
  const regulares = [...referencia].filter(([slip]) =>
    REGULAR_PAYSLIP_TYPES.includes(slip.tipo) && !tipos.has(slip.tipo));
  const motivo = `mês sem holerite mensal: efeitos regulares calculados com a referência de ${folhas.referencia}`;
  return { efeitos: agregarEfeitos([...regulares, ...(porFolha ?? [])], mes), motivo };
}

/** Valor econômico em centavos; ausente é `null` com motivo, nunca zero. */
function valorEconomico(centavos, natureza, motivo = null) {
  return { valor: C.reais(centavos), natureza: Number.isFinite(centavos) ? natureza : null,
    motivo: Number.isFinite(centavos) ? null : motivo };
}

/** Poupança na folha em centavos, com o tipo de folha e a natureza de cada parcela. */
function poupancaEconomica(efeitos, natureza, motivo) {
  if (!efeitos) return { valor: null, previdencia: null, patronal: null, fgts: null,
    natureza: null, motivo, porTipoFolha: [] };
  const total = efeitos.previdencia + efeitos.patronal + efeitos.fgts;
  return {
    valor: C.reais(total), previdencia: C.reais(efeitos.previdencia),
    patronal: C.reais(efeitos.patronal), fgts: C.reais(efeitos.fgts),
    natureza: efeitos.estimado ? 'estimated' : natureza, motivo: null,
    porTipoFolha: efeitos.porTipoFolha.map(item => ({
      tipoFolha: item.tipoFolha, valor: C.reais(item.valor), previdencia: C.reais(item.previdencia),
      patronal: C.reais(item.patronal), fgts: C.reais(item.fgts),
      natureza: item.estimado ? 'estimated' : natureza,
    })),
  };
}

/** Retira a prestação duplicada. Os encargos apurados na folha ficam uma vez na despesa. */
function pagamentosConciliados(consignados, pagamentos) {
  let total = 0;
  for (const [conta, { valor, reconhecido }] of consignados) {
    if (!pagamentos && reconhecido) return null;
    const pago = pagamentos?.get(conta) ?? 0;
    if (pago === 0) continue;
    if (pago !== valor) return null;
    total += pago;
  }
  return total;
}

/** Coluna econômica a partir da coluna de caixa (reais) e dos efeitos da folha (centavos).
 * @param {any} caixa @param {any} efeitos @param {string} natureza
 * @param {Map<string, number>|null} [pagamentos] */
function colunaEconomica(caixa, efeitos, natureza, pagamentos = undefined) {
  if (!caixa || !efeitos || !Number.isFinite(caixa.receita) || !Number.isFinite(caixa.despesa)) return null;
  const renda = Math.round(caixa.receita * 100) + efeitos.retencoes;
  const duplicado = pagamentos === undefined ? 0 : pagamentosConciliados(efeitos.consignados, pagamentos);
  const motivo = efeitos.despesa === null ? MOTIVO_COMPOSICAO : duplicado === null ? MOTIVO_CONCILIACAO : null;
  const despesa = motivo ? null : Math.round(caixa.despesa * 100) + efeitos.despesa - duplicado;
  return {
    renda: valorEconomico(renda, natureza),
    despesa: valorEconomico(despesa, natureza, motivo),
    savingsContribution: poupancaEconomica(efeitos, natureza),
    resultado: valorEconomico(despesa === null ? null : renda - despesa, natureza, motivo),
  };
}

/** As colunas econômicas só são comparáveis quando existem nos três escopos. */
function comparabilidadeEconomica({ regimeAtual, orcado, previsto, realizado, motivos, envelope }) {
  if (envelope) return { comparavel: false, motivo: MOTIVO_ENVELOPE };
  if (!previsto) return { comparavel: false, motivo: motivos.previsto || MOTIVO_JANELA };
  if (!orcado) return { comparavel: false, motivo: motivos.orcado || MOTIVO_SEM_PLANO };
  if (!realizado) {
    return { comparavel: false,
      motivo: regimeAtual === 'futuro' ? MOTIVO_FUTURO : (motivos.realizado || MOTIVO_SEM_FOLHA) };
  }
  if (regimeAtual === 'em andamento') {
    return { comparavel: false, motivo: 'mês em andamento: o realizado cobre até hoje e o orçado/projetado, o mês inteiro' };
  }
  const motivoDespesa = orcado.despesa.motivo ?? previsto.despesa.motivo ?? realizado.despesa.motivo;
  if (motivoDespesa) return { comparavel: false, motivo: motivoDespesa };
  return { comparavel: true, motivo: null };
}

/** Composição realizada do mês: todas as folhas creditadas; no mês em andamento, só as conferidas. */
function composicaoRealizada(folhas, chave, regime) {
  const porFolha = efeitosPorFolha(folhas, chave);
  const efeitos = agregarEfeitos(porFolha, chave);
  const emAndamento = regime === 'em andamento';
  const conferencia = emAndamento && folhas?.conferencia ? efeitosConferidos(porFolha, folhas.conferencia, chave) : null;
  return { porFolha, efeitos, conferencia, doRealizado: emAndamento ? conferencia?.efeitos : efeitos };
}

/** Coluna econômica realizada de um mês, a mesma dos indicadores: receita de caixa +
 * retenções elegíveis − despesa de caixa − consumo da folha; principal da dívida fica fora. */
function economiaRealizadaDoMes({ caixa, folhas, mes, regime }) {
  const { efeitos, conferencia, doRealizado } = composicaoRealizada(folhas, mes, regime);
  const pagamentos = folhas?.evidence?.months?.[mes]?.cashLoanPayments ?? null;
  const caixaReais = caixa && Number.isFinite(caixa.receita) && Number.isFinite(caixa.despesa)
    ? { receita: Math.round(caixa.receita) / 100, despesa: Math.round(caixa.despesa) / 100 } : null;
  const coluna = colunaEconomica(caixaReais, doRealizado, 'measured', pagamentos);
  const parcelaConciliada = !doRealizado ? null
    : pagamentos === undefined ? 0 : pagamentosConciliados(doRealizado.consignados, pagamentos);
  const motivo = coluna ? null
    : (regime === 'em andamento' && efeitos ? (conferencia?.motivo ?? MOTIVO_SEM_CREDITO) : MOTIVO_SEM_FOLHA);
  return { caixa: caixaReais, efeitos: doRealizado, todosEfeitos: efeitos, conferencia, coluna, motivo,
    parcelaConciliada };
}

/** Bloco econômico do mês, com efeitos de referência nos planos quando falta a mensal. */
function economicaDoMes(chave, ctx, cashRow, folhas) {
  const { porFolha, efeitos, conferencia, doRealizado } = composicaoRealizada(folhas, chave, cashRow.regime);
  const planos = efeitosDosPlanos(folhas, porFolha, efeitos, chave);
  const emAndamento = cashRow.regime === 'em andamento';
  const pagamentos = folhas?.evidence.months?.[chave]?.cashLoanPayments ?? null;
  const orcado = cashRow.orcado ? colunaEconomica(cashRow.orcado, planos.efeitos, 'estimated') : null;
  const previsto = colunaEconomica(cashRow.previsto, planos.efeitos, 'estimated', cashRow.parcial ? pagamentos : undefined);
  const realizado = colunaEconomica(cashRow.realizado, doRealizado, 'measured', pagamentos);
  const excluidas = conferencia?.excluidas ?? [];
  const motivos = {
    orcado: cashRow.motivos.orcado ?? planos.motivo ?? (orcado ? null : MOTIVO_SEM_REFERENCIA),
    previsto: cashRow.motivos.previsto ?? planos.motivo ?? (previsto ? null : MOTIVO_SEM_REFERENCIA),
    realizado: cashRow.motivos.realizado ?? conferencia?.motivo
      ?? (realizado ? null : emAndamento && efeitos ? MOTIVO_SEM_CREDITO : MOTIVO_SEM_FOLHA),
    ...(excluidas.length ? { folhasExcluidas: excluidas } : {}),
  };
  return { orcado, previsto, realizado: realizado && excluidas.length ? { ...realizado, parcial: true } : realizado, motivos,
    comparavel: comparabilidadeEconomica({ regimeAtual: cashRow.regime, orcado, previsto, realizado,
      motivos, envelope: ctx.envelope }) };
}

/** A linha no recorte pedido: caixa, econômica ou as duas. */
function comVisao(row, chave, ctx, folhas, visao) {
  const economica = economicaDoMes(chave, ctx, row, folhas);
  if (visao === 'economica') return { mes: row.mes, regime: row.regime, economica };
  return { ...row, economica };
}

/** Resposta comum: mesmos campos de topo; `escopo` muda só quando há visão econômica. */
function resposta(de, ate, forecast, ctx, rows, escopo) {
  return {
    de, ate,
    fonteOrcamento: 'current_budget',
    modoOrcamento: forecast.budgetMode ?? null,
    orcadoDisponivel: ctx.totais.orcadoDisponivel,
    comparacaoParcial: ctx.envelope,
    comparacaoMotivo: ctx.envelope ? MOTIVO_ENVELOPE : null,
    escopo,
    rows,
  };
}

/** comparar_orcado_previsto_realizado: as três leituras do caixa no mesmo eixo. */
async function compararCaixa(sources, args) {
  const hoje = sources.today();
  const atual = hoje.slice(0, 7);
  const { de, ate, meses } = janela(args, atual);
  const forecast = await sources.forecast();
  const ctx = /** @type {any} */ ({ ...indexarProjecao(forecast), atual });
  ctx.caixa = await lerCaixas(sources, meses, atual, ctx.index);
  const rows = meses.map(chave => linhaDoMes(chave, ctx));
  const visao = args.visao ?? 'caixa';
  if (visao === 'caixa') return resposta(de, ate, forecast, ctx, rows, ESCOPO);
  const folhas = await lerFolhas(sources, meses, hoje, rows.find(row => row.mes === atual));
  const economicas = meses.map((chave, i) => comVisao(rows[i], chave, ctx, folhas, visao));
  return resposta(de, ate, forecast, ctx, economicas, { ...ESCOPO, economica: ESCOPO_ECONOMICO });
}

module.exports = { definicoes, executores: { comparar_orcado_previsto_realizado: compararCaixa },
  argsDeTeste: { comparar_orcado_previsto_realizado: { visao: 'ambas' } },
  // Composição econômica compartilhada com os indicadores financeiros: a mesma
  // leitura de folha/caixa e a mesma classificação de principal × encargos.
  lerFolhas, economiaRealizadaDoMes };
