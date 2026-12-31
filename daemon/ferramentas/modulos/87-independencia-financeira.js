'use strict';
// @ts-check
// Ferramenta MCP `independencia_financeira`: custo de vida, patrimônio elegível e aporte
// medidos no orçamento, e a simulação com as premissas que a pessoa informar. O cálculo
// mora em `actual/independencia-financeira.js`.

const C = require('../comum.js');
const I = require('./95-indicadores-financeiros.js');
const { lerPatrimonio } = require('../../mcp-independencia-patrimonio.js');
const { separarAporte } = require('../../mcp-independencia-aporte.js');
const { METODOLOGIA, FORMULAS, simular } = require('../../../actual/independencia-financeira.js');

const JANELA_PADRAO = 12;
const MOTIVO_MES = 'há mês sem leitura na janela; nada é completado com zero ou média';
const AVISOS = Object.freeze([
  'Meta, progresso, retirada e prazo são simulação com as premissas informadas, não promessa de resultado.',
  'O prazo supõe retorno constante todos os anos e não considera o risco de sequência dos retornos.',
  'O prazo usa aporteElegivelAnual: aporte para conta fora do elegível não entra.',
  'Valores em poder de compra atual; retornoReal já desconta a inflação.',
]);

const CONTAS = { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 100 } };

const definicoes = [{
  name: 'independencia_financeira', title: 'Independência financeira',
  description: 'Mede no orçamento o custo de vida anual (despesa de caixa dos últimos meses fechados), o aporte anual, '
    + 'a parte dele que chega ao patrimônio elegível (a única usada no prazo), a taxa de aporte e o patrimônio líquido total, financeiro e elegível, com cada conta excluída e o motivo. '
    + 'taxaRetirada e retornoReal são premissas da pessoa, sem padrão: com elas, simula meta, progresso, retirada '
    + 'mensal potencial e prazo. Não escolha premissas por ela. Sem a taxa, a simulação vem null; sem o retorno, só '
    + 'o prazo. Cada campo declara natureza (measured, estimated ou simulated), fórmula, fontes, corte e cobertura. O '
    + 'prazo supõe retorno constante, sem considerar o risco de sequência dos retornos. ' + C.READ_ONLY + C.DATA_NOTE,
  inputSchema: { type: 'object', properties: {
    taxaRetirada: { type: 'number', minimum: 0.001, maximum: 1,
      description: 'premissa da pessoa: fração anual do patrimônio retirada (0.04 = 4%); sem padrão' },
    retornoReal: { type: 'number', minimum: -0.5, maximum: 0.5,
      description: 'premissa da pessoa: retorno anual acima da inflação, líquido (0.05 = 5%); sem padrão' },
    janelaMeses: { type: 'integer', minimum: 3, maximum: 12,
      description: 'meses fechados medidos e anualizados; padrão: 12' },
    incluirContas: { ...CONTAS, description: 'IDs de conta a somar no elegível só nesta chamada' },
    excluirContas: { ...CONTAS, description: 'IDs de conta a tirar do elegível só nesta chamada' },
  }, required: [], additionalProperties: false },
  outputSchema: C.objectOut({
    metodologia: { type: 'string' }, corte: { type: 'string' },
    janela: { type: 'object' }, premissas: { type: 'object' },
    custoDeVidaAnual: { type: 'object' }, aporteAnual: { type: 'object' }, taxaDeAportes: { type: 'object' },
    aporteElegivelAnual: { type: 'object' }, aporteForaDoElegivel: { type: 'object' },
    aporteDestinoDesconhecido: { type: 'object' },
    foraDoCustoDeVida: { type: 'object' }, patrimonio: { type: 'object' }, simulacao: { type: 'object' },
  }),
}];

/** Campo publicado: valor com natureza, fórmula, fontes, corte e cobertura.
 * @param {any} valor @param {{natureza: string, formula: string, fontes: string[], corte: string,
 *   unidade?: string, cobertura?: any, motivo?: string|null}} meta */
function campo(valor, { natureza, formula, fontes, corte, unidade = 'reais', cobertura, motivo = null }) {
  return { valor, unidade, natureza, formula, fontes, corte,
    cobertura: cobertura ?? { status: valor === null ? 'indisponivel' : 'completa' }, motivo };
}

/** Anualiza a série mensal em centavos; um mês sem valor anula o total e é listado. */
function anualizar(meses, ler) {
  const valores = meses.map(mes => ({ mes, cents: ler(mes) }));
  const ausentes = valores.filter(v => !Number.isFinite(v.cents)).map(v => v.mes);
  if (ausentes.length) {
    return { cents: null, motivo: MOTIVO_MES,
      cobertura: { status: 'indisponivel', mesesAusentes: ausentes } };
  }
  const soma = valores.reduce((total, v) => total + Number(v.cents), 0);
  return { cents: Math.round((soma * 12) / meses.length), motivo: null, cobertura: { status: 'completa' } };
}

const centavos = valor => (Number.isFinite(valor) ? Math.round(valor * 100) : null);

/** Mês sem receita nem despesa no razão não é custo de vida zero: é mês sem leitura. */
const semMovimento = caixa => caixa?.receita === 0 && caixa?.despesa === 0;

const extraordinaria = (/** @type {any} */ plano) => plano?.investimento?.payrollExtraordinary ?? 0;

/** Lê a janela pelas mesmas fontes e contas de `indicadores_financeiros`. */
async function medirFluxos(sources, meses) {
  const planos = await I.lerPorMes(sources.plano, I.mesesDePlano(meses));
  const caixas = await I.lerPorMes(sources.cashMonth, meses);
  const dividas = await I.lerDividas(sources, meses, planos);
  const taxas = new Map(meses.map(mes => {
    const celula = I.taxaDeAportes(planos.get(mes), 'fechado');
    const vazio = semMovimento(caixas.get(mes)) && celula.numerador === 0
      && extraordinaria(planos.get(mes)) === 0;
    return [mes, vazio ? { numerador: null, denominador: null } : celula];
  }));
  const despesa = anualizar(meses, mes => (semMovimento(caixas.get(mes)) ? null : caixas.get(mes)?.despesa));
  const liquido = anualizar(meses, mes => centavos(taxas.get(mes)?.numerador));
  // O aporte que faz o patrimônio inclui a previdência de folha extraordinária; a taxa, não.
  const aporte = anualizar(meses, mes => {
    const cents = centavos(taxas.get(mes)?.numerador);
    return cents === null ? null : cents + extraordinaria(planos.get(mes));
  });
  const receita = anualizar(meses, mes => centavos(taxas.get(mes)?.denominador));
  const divida = anualizar(meses, mes => (semMovimento(caixas.get(mes))
    ? null : dividas.get(mes)?.debtOutsideCashExpense));
  return { despesa, aporte, liquido, receita, divida, planos: meses.map(mes => planos.get(mes)) };
}

function taxaDoPeriodo({ liquido: aporte, receita }, meta) {
  const valida = aporte.cents !== null && receita.cents !== null && receita.cents > 0;
  return campo(valida ? Math.round((aporte.cents / receita.cents) * 1e6) / 1e6 : null, { ...meta,
    unidade: 'razao', formula: 'soma dos aportes líquidos ÷ soma da receita-base (income.effective) da janela',
    fontes: ['indicadores_financeiros.taxaDeAportes'],
    motivo: valida ? null : 'falta aporte ou receita-base na janela, ou a receita-base é zero' });
}

/** O aporte que chega ao elegível e, ao lado, o que não chega; as três parcelas somam o total. */
function camposDeDestino(aporte, corte, meses) {
  const meta = (item, formula) => ({ natureza: meses.length === 12 ? 'measured' : 'estimated', corte,
    formula, fontes: ['aporteAnual', 'patrimonio.contasExcluidas', 'holerite'],
    cobertura: item.cobertura, motivo: item.motivo });
  const de = (item, formula) => campo(C.reais(item.cents), meta(item, formula));
  const { fora } = aporte;
  return {
    aporteElegivelAnual: de(aporte.elegivel,
      'aporteAnual − aporteForaDoElegivel − aporteDestinoDesconhecido'),
    aporteForaDoElegivel: { ...de(fora, 'aporte para conta fora do patrimônio elegível × 12 ÷ meses'),
      parcelas: fora.parcelas?.map(p =>
        ({ valor: C.reais(p.cents), motivo: p.motivo, contas: p.contas })) ?? null },
    aporteDestinoDesconhecido: de(aporte.desconhecido,
      'aporte sem conta de destino identificada × 12 ÷ meses'),
  };
}

/** Custo de vida, aporte, taxa e o que fica fora do custo de vida. */
function camposDeFluxo(fluxos, corte, meses) {
  const natureza = meses.length === 12 ? 'measured' : 'estimated';
  const anual = (serie, formula, fontes, extra = {}) => campo(C.reais(serie.cents), { natureza, corte, formula,
    fontes, cobertura: serie.cobertura, motivo: serie.motivo, ...extra });
  return {
    custoDeVidaAnual: anual(fluxos.despesa, 'despesa de caixa da janela × 12 ÷ meses; inclui parcela lançada como despesa',
      ['indicadores_financeiros.capacidadeDeCaixa']),
    aporteAnual: anual(fluxos.aporte, '(aporte líquido + previdência extraordinária) × 12 ÷ meses; sem FGTS e patrocinadora',
      ['indicadores_financeiros.taxaDeAportes']),
    taxaDeAportes: taxaDoPeriodo(fluxos, { natureza, corte }),
    foraDoCustoDeVida: {
      servicoDaDivida: anual(fluxos.divida, 'principal + juros fora da despesa de caixa e do holerite × 12 ÷ meses',
        ['comprometimento'], { natureza: 'estimated' }),
      aportes: anual(fluxos.aporte, 'aportes são transferência para guardar, não despesa',
        ['indicadores_financeiros.taxaDeAportes']),
      transferencias: campo(null, { natureza: 'measured', corte, fontes: ['razão'],
        formula: 'transferências entre contas próprias não são despesa',
        motivo: 'fora do custo de vida por definição; o total não é medido por esta ferramenta' }),
    },
  };
}

function camposDePatrimonio(lido, corte) {
  const saldo = (recorte, formula) => campo(C.reais(recorte.cents), { natureza: 'measured', corte, formula,
    fontes: ['patrimonio'], cobertura: recorte.cobertura, motivo: recorte.motivo });
  return {
    liquidoTotal: saldo(lido.liquidoTotal, 'ativos − passivos de todas as contas, como em patrimonio'),
    financeiro: saldo(lido.financeiro, 'líquido total sem imóvel e outros bens e sem empréstimos'),
    elegivel: saldo(lido.elegivel, 'corrente + poupança + investimentos − saldo negativo − cartão, com os ajustes por ID'),
    dividaNaoAbatida: saldo(lido.dividaNaoAbatida, 'saldo devedor de empréstimos e financiamentos fora do elegível'),
    contasConsideradas: lido.contasConsideradas,
    contasExcluidas: lido.contasExcluidas,
  };
}

/** Conclusão tirada de um elegível parcial sai parcial, com as contas sem valor. O `motivo` diz que
 * ela depende do que falta; `cobertura.motivos` guarda cada razão inteira, pois a saída corta texto
 * longo. */
function incertezaDoPatrimonio(item, depende, elegivel) {
  if (!depende || elegivel.cobertura.status !== 'parcial') return { motivo: item.motivo };
  const ressalva = `${elegivel.motivo}; a conclusão depende do saldo que falta`;
  return { motivo: ressalva,
    cobertura: { ...elegivel.cobertura, motivos: [item.motivo, ressalva].filter(Boolean) } };
}

/** O prazo depende também do aporte: parcial nele é parcial no prazo, com o sentido do erro. */
function incertezaDoAporte(estado, atual, aporte) {
  const depende = !['meta_atingida', 'indisponivel'].includes(estado);
  if (!depende || aporte.cobertura.status !== 'parcial') return atual;
  const motivos = atual.cobertura?.motivos;
  if (motivos) {
    return { ...atual, cobertura: { ...atual.cobertura, motivos: [...motivos, aporte.motivo] } };
  }
  return { cobertura: { status: 'parcial' },
    motivo: [atual.motivo, aporte.motivo].filter(Boolean).join('; ') };
}

/** Meta, progresso, retirada e prazo; a cobertura parcial do elegível acompanha o que depende dele,
 * com ou sem valor. Campo sem valor por falta de premissa fica só com o motivo da premissa. */
function camposDeSimulacao(entrada, lido, aporte, corte) {
  const r = simular(entrada);
  const base = (formula, usaPatrimonio) => ({ natureza: 'simulated', corte, formula,
    fontes: ['premissas informadas', 'custoDeVidaAnual', ...(usaPatrimonio ? ['patrimonio.elegivel'] : [])] });
  const doElegivel = (item, depende) => incertezaDoPatrimonio(item, depende, lido.elegivel);
  const de = (item, formula, depende, valor, extra = {}) => campo(valor,
    { ...base(formula, depende !== null), ...doElegivel(item, depende === true), ...extra });
  const doPrazo = incertezaDoAporte(r.prazo.estado,
    doElegivel(r.prazo, r.prazo.estado !== 'indisponivel'), aporte);
  const { valor: _valor, unidade: _unidade, ...prazo } = campo(r.prazo.anos, { ...base(FORMULAS.prazo, true),
    fontes: [...base(FORMULAS.prazo, true).fontes, 'aporteElegivelAnual'], ...doPrazo });
  const temMeta = r.meta.valor !== null;
  const temTaxa = entrada.taxaRetirada !== null;
  return {
    meta: de(r.meta, FORMULAS.meta, null, C.reais(r.meta.valor)),
    progresso: de(r.progresso, FORMULAS.progresso, temMeta, r.progresso.valor, { unidade: 'razao' }),
    retiradaMensalPotencial: de(r.retiradaMensal, FORMULAS.retiradaMensal, temTaxa,
      C.reais(r.retiradaMensal.valor)),
    prazo: { anos: r.prazo.anos, unidade: 'anos', estado: r.prazo.estado, ...prazo },
    avisos: AVISOS,
  };
}

/** independencia_financeira: medidas do orçamento e simulação com as premissas informadas. */
async function independenciaFinanceira(sources, args) {
  const corte = sources.today();
  const atual = corte.slice(0, 7);
  const tamanho = args.janelaMeses ?? JANELA_PADRAO;
  const meses = Array.from({ length: tamanho }, (_, i) => I.deslocarMes(atual, i - tamanho));
  const lido = await lerPatrimonio(sources, args);
  const fluxos = await medirFluxos(sources, meses);
  const aporte = separarAporte(fluxos.aporte, fluxos.planos, lido.destinos);
  const premissas = { taxaRetirada: args.taxaRetirada ?? null, retornoReal: args.retornoReal ?? null };
  return {
    metodologia: METODOLOGIA, corte,
    janela: { meses: tamanho, de: meses[0], ate: meses.at(-1) },
    premissas,
    ...camposDeFluxo(fluxos, corte, meses),
    ...camposDeDestino(aporte, corte, meses),
    patrimonio: camposDePatrimonio(lido, corte),
    simulacao: camposDeSimulacao({ despesaAnual: fluxos.despesa.cents, patrimonioElegivel: lido.elegivel.cents,
      aporteAnual: aporte.elegivel.cents, ...premissas }, lido, aporte.elegivel, corte),
  };
}

module.exports = { definicoes, executores: { independencia_financeira: independenciaFinanceira },
  argsDeTeste: { independencia_financeira: {} } };
