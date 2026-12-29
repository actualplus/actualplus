'use strict';
// @ts-check
// Ferramenta MCP `previsao_saldo`: projeção da tela Projeção (mês em curso
// e os 12 meses completos seguintes). Sem o saldo
// inicial, o que depende da âncora vem null — nunca um número calculado sobre zero.
// A decomposição por mês e por base usa o mesmo modelo da tela
// (`web/forecast-totais-model.js`), para que o MCP não recalcule por outra regra.

const C = require('../comum.js');
const Totais = require('../../../web/forecast-totais-model.js');

const PERIMETRO = Object.freeze({
  caixa: 'contas no orçamento, em reais, líquidas do saldo dos cartões no orçamento',
  saldoBancario: 'saldo bancário somado, como segunda visão',
});

const MES_DECOMPOSTO = {
  type: 'object',
  properties: {
    mes: { type: 'string' }, abertura: C.money, receita: C.money, despesa: C.money,
    aportes: C.money, transferencias: C.money, variacao: C.money, fechamento: C.money,
    residual: C.money, motivo: { type: ['string', 'null'] },
    realizado: { type: ['object', 'null'] }, pendente: { type: ['object', 'null'] },
  },
};

const BASE_DECOMPOSTA = {
  type: 'object',
  properties: {
    rotulo: { type: 'string' }, disponivel: { type: 'boolean' },
    motivo: { type: ['string', 'null'] },
    meses: { type: ['array', 'null'], items: MES_DECOMPOSTO },
  },
};

const VALOR_POR_BASE = {
  type: 'object',
  properties: {
    valor: C.money, disponivel: { type: 'boolean' }, motivo: { type: ['string', 'null'] },
  },
};

const TOTAIS_POR_BASE = {
  type: 'object',
  properties: {
    [Totais.BASE_PROJ]: VALOR_POR_BASE,
    [Totais.BASE_ORC]: VALOR_POR_BASE,
  },
};

const definicoes = [
  { name: 'previsao_saldo', title: 'Projeção de saldo (mês em curso e 12 meses)', description: 'Saldo projetado para o mês em curso e os 12 meses completos seguintes, 13 meses (receita, despesa, resultado e acumulado por mês), como na tela Projeção. A decomposição traz abertura, receita, despesa, aportes, transferências, variação, fechamento e residual por mês nas bases Projetado e Orçado. baseDaTela é só a preferência visual da tela: saldoFimAno é o caixa no fim de dezembro (em dezembro, o do ano seguinte) e saldo12m o do último mês da janela; os campos legados saldoFimAno e saldo12m são SEMPRE da base Projetado (baseDosCamposLegados=proj), e saldoFimAnoPorBase/saldo12mPorBase trazem as duas bases calculadas sobre a decomposicao; base sem plano sai null com motivo. Sem o saldo inicial (saldoBaseDisponivel=false) o acumulado e os saldos finais vêm null; saldoAoVivoDisponivel=false deixa saldoHoje null.',
    inputSchema: { type: 'object', properties: { cursor: C.CURSOR }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ saldoHoje: C.money, saldoFimAno: C.money, saldo12m: C.money, saldoBaseDisponivel: { type: 'boolean' },
      saldoBaseMotivo: { type: 'string' }, saldoAoVivoDisponivel: { type: 'boolean' },
      baseDaTela: { type: 'string', enum: [Totais.BASE_PROJ, Totais.BASE_ORC] },
      baseDaTelaRotulo: { type: 'string' },
      baseDosCamposLegados: { type: 'string', enum: [Totais.BASE_PROJ] },
      saldoFimAnoPorBase: TOTAIS_POR_BASE,
      saldo12mPorBase: TOTAIS_POR_BASE,
      decomposicao: { type: 'object', properties: {
        perimetro: { type: 'object', properties: { caixa: { type: 'string' }, saldoBancario: { type: 'string' } } },
        projetado: BASE_DECOMPOSTA, orcado: BASE_DECOMPOSTA } },
      ...C.PAGED }) },
];

const rotulo = base => (base === Totais.BASE_ORC ? 'Orçado' : 'Projetado');

/** O total de transferências do mês e o que os itens classificados dele somam.
 * Sem a composição, o total é o único número conhecido. @param {any} month */
function transferenciasDoMes(month) {
  const total = Number(month.transferencias) || 0;
  const itens = month.transferenciasItens;
  if (!Array.isArray(itens)) return { total, classificadas: total, temItens: false };
  return { total, classificadas: itens.reduce((soma, item) => soma + (Number(item.amount) || 0), 0), temItens: true };
}

/** Por que a variação do mês não fecha com os itens. Zero fecha por construção. */
function motivoResidual({ residual, atual, temItens }) {
  if (!Number.isFinite(residual) || residual === 0) return null;
  if (atual && temItens) return 'transferências do mês em andamento: o total é o caixa medido menos o classificado, e a diferença não tem item';
  if (atual) return 'transferências do mês em andamento sem composição: só o total do caixa medido';
  if (!temItens) return 'composição de transferências indisponível; o total não tem itens para reconciliar';
  return 'itens do mês não fecham com a variação de caixa';
}

/** @param {{receita: number, despesa: number, aportes: number}|undefined} split */
function splitReais(split) {
  if (!split) return null;
  return { receita: C.reais(split.receita), despesa: C.reais(split.despesa), aportes: C.reais(split.aportes) };
}

/** Linha decomposta de um mês numa base. @param {any} args */
function mesDecomposto({ month, grade, i, abertura, fechamento, projetado, atual }) {
  const receita = grade.receita[i];
  const despesa = grade.despesa[i];
  const aportes = grade.aportes[i];
  const transf = transferenciasDoMes(month);
  const variacao = grade.naoAlocado[i] == null ? null : grade.naoAlocado[i] + transf.total;
  const somaItens = [receita, despesa, aportes].every(Number.isFinite)
    ? receita - despesa - aportes + transf.classificadas : null;
  const residual = variacao == null || somaItens == null ? null : variacao - somaItens;
  return {
    mes: `${String(month.ym).slice(0, 4)}-${String(month.ym).slice(4, 6)}`,
    abertura: C.reais(abertura),
    receita: C.reais(receita), despesa: C.reais(despesa), aportes: C.reais(aportes),
    transferencias: C.reais(transf.classificadas),
    variacao: C.reais(variacao),
    fechamento: C.reais(fechamento),
    residual: C.reais(residual),
    motivo: motivoResidual({ residual, atual, temItens: transf.temItens }),
    realizado: atual && projetado ? splitReais(month.realizado) : null,
    pendente: atual && projetado ? splitReais(month.pendente) : null,
  };
}

/** Meses de uma base. A abertura do mês é o fechamento do anterior; o primeiro
 * parte do saldo inicial, e sem âncora os dois ficam null. */
function decomporBase(totais, data, { anchored, saldoBase, projetado }) {
  const grade = totais.grade;
  let abertura = anchored ? saldoBase : null;
  const meses = (data.months || []).map((month, i) => {
    const fechamento = anchored ? grade.acumulado[i] : null;
    const atual = data.currentMo === month.ym;
    const linha = mesDecomposto({ month, grade, i, abertura, fechamento, projetado, atual });
    abertura = fechamento;
    return linha;
  });
  return { rotulo: rotulo(projetado ? Totais.BASE_PROJ : Totais.BASE_ORC), disponivel: true, motivo: null, meses };
}

/** A base Orçado não existe em Envelope nem sem nenhum mês orçado: null com
 * motivo, nunca uma série de zeros. */
function baseOrcado(totais, data, contexto) {
  const base = totais.orcadoDisponivel;
  if (base) return decomporBase(totais.orc, data, contexto);
  const motivo = Totais.isEnvelope(data)
    ? 'Envelope: não há plano orçado futuro por mês'
    : 'nenhum mês da janela tem orçamento cadastrado';
  return { rotulo: 'Orçado', disponivel: false, motivo, meses: null };
}

/** Dezembro do ano do primeiro mês somado; sem dezembro na janela, o último mês.
 * @param {any[]} meses @param {number} inicio */
function mesFimAno(meses, inicio) {
  const ano = Number(String((meses[inicio] || meses[0]).mes).slice(0, 4));
  return meses.find(mes => mes.mes === `${ano}-12`) || meses[meses.length - 1];
}

/** Um total da decomposição. Base ausente ou fechamento sem âncora é null com
 * motivo, nunca zero. */
function totalDaDecomposicao(base, seletor) {
  if (!base || !base.disponivel || !Array.isArray(base.meses) || !base.meses.length) {
    return { valor: null, disponivel: false, motivo: base?.motivo || 'base indisponível' };
  }
  const valor = seletor(base.meses).fechamento;
  return Number.isFinite(valor)
    ? { valor, disponivel: true, motivo: null }
    : { valor: null, disponivel: false,
      motivo: 'fechamento indisponível: saldo inicial ausente ou mês sem plano orçado' };
}

/** O mesmo total nas duas bases, cada um com o seu motivo. */
function totaisPorBase(decomposicao, seletor) {
  return {
    [Totais.BASE_PROJ]: totalDaDecomposicao(decomposicao.projetado, seletor),
    [Totais.BASE_ORC]: totalDaDecomposicao(decomposicao.orcado, seletor),
  };
}

/** previsao_saldo: sem o saldo inicial, tudo que depende da âncora sai null, nunca um número calculado sobre zero. */
async function balanceForecast(sources, args) {
  const offset = C.decodeCursor(args.cursor);
  const data = await sources.forecast();
  const kpis = data.kpis || {};
  const anchored = Number.isFinite(kpis.saldoBase);
  const anchor = value => (anchored ? C.reais(value) : null);
  const ym = value => `${String(value).slice(0, 4)}-${String(value).slice(4, 6)}`;
  const rows = (data.months || []).map(month => ({ month: ym(month.ym), receita: C.reais(month.receita),
    despesa: C.reais(month.despesa), saldo: C.reais(month.saldo), acumulado: anchor(month.acumulado) }));
  const availability = anchored ? { saldoBaseDisponivel: true }
    : { saldoBaseDisponivel: false, saldoBaseMotivo: 'saldo inicial do mês indisponível: saldos projetados não calculados' };
  const live = kpis.saldoHojeIndisponivel !== true;
  const totais = Totais.porBase({ ...data, kpis });
  const contexto = { anchored, saldoBase: kpis.saldoBase };
  const decomposicao = { perimetro: PERIMETRO,
    projetado: decomporBase(totais.proj, data, { ...contexto, projetado: true }),
    orcado: baseOrcado(totais, data, { ...contexto, projetado: false }) };
  return { saldoHoje: live ? C.reais(kpis.saldoHoje) : null, saldoFimAno: anchor(kpis.saldoFimAno), saldo12m: anchor(kpis.saldo12m),
    ...availability, saldoAoVivoDisponivel: live, baseDaTela: totais.baseInicial,
    baseDaTelaRotulo: rotulo(totais.baseInicial), baseDosCamposLegados: Totais.BASE_PROJ,
    saldoFimAnoPorBase: totaisPorBase(decomposicao,
      meses => mesFimAno(meses, Totais.inicioTotais(data))),
    saldo12mPorBase: totaisPorBase(decomposicao, meses => meses[meses.length - 1]),
    decomposicao, ...C.page(rows, offset) };
}

module.exports = { definicoes, executores: { previsao_saldo: balanceForecast }, argsDeTeste: { previsao_saldo: {} } };
