'use strict';
// @ts-check
// Ferramenta MCP `indicadores_financeiros`: os indicadores financeiros mês a mês, cada um com
// valor, numerador, denominador, fórmula, escopo e natureza. Nada combina numerador de um
// escopo com denominador de outro e ausente é null com motivo, nunca zero.

const C = require('../comum.js');
const patrimonio = require('../../mcp-patrimonio.js');
const Economico = require('./35-caixa-orcado-previsto-realizado.js');

const LIMITE_FECHADOS = 12;
const MOTIVO_DENOMINADOR = 'denominador zero ou ausente: sem percentual; o numerador continua publicado';
const MOTIVO_DADO = 'dado ausente para o cálculo';
const MOTIVO_PLANO = 'mês sem plano calculado: sem receita, despesa ou fixos';
const MOTIVO_FOLHA = 'sem holerite do mês: sem poupança no holerite';
const MOTIVO_CAIXA = 'caixa realizado do mês indisponível';
const MOTIVO_DIVIDA = 'serviço da dívida indisponível: sem categoria de dívida configurada ou leitura falhou';
const MOTIVO_PATRIMONIO = 'patrimônio líquido indisponível no mês: sem snapshot';
const MOTIVO_COMPONENTES = 'sem fonte separada de valorização ou câmbio: null, sem estimar';

const INDICADORES = Object.freeze(['capacidadeAntesDeAportes', 'capacidadeDeCaixa', 'capacidadeEconomica',
  'taxaDeAportes', 'poupancaEconomica', 'pesoDosFixos', 'servicoDaDividaNaRenda', 'variacaoPatrimonial',
  'fluxoLivreDeCaixa', 'creditoCurtoPrazo']);

const FORMULAS = Object.freeze({
  capacidadeAntesDeAportes: 'receita de caixa + ajuste da folha regular (bruto − líquido) − despesa; legado, sem extraordinária',
  capacidadeDeCaixa: 'receita de caixa realizada − despesa de caixa realizada',
  capacidadeEconomica: 'receita de caixa + retenções elegíveis − (despesa de caixa + consumo da folha − parcela conciliada); principal fora',
  taxaDeAportes: '(aporte líquido + previdência de folha extraordinária) ÷ receita-base do mês (income.effective)',
  poupancaEconomica: '(aporte líquido + patrocinadora + FGTS) ÷ (receita-base do mês + previdência extraordinária + patrocinadora + FGTS)',
  pesoDosFixos: 'fixos ÷ receita-base dos pilares',
  servicoDaDividaNaRenda: 'serviço da dívida ÷ (mediana de 3 meses fechados + folha)',
  variacaoPatrimonial: 'patrimônio líquido no fechamento do mês − patrimônio líquido no fechamento do mês anterior',
  fluxoLivreDeCaixa: 'receita recebida − despesa de caixa − dívida (principal + juros) fora da despesa de caixa e da folha',
  creditoCurtoPrazo: 'bloco mensal de crédito de curto prazo: cheque especial (dias no negativo, uso médio e pico, juros + IOF e taxa implícita), cartão (uso no fechamento, fatura ÷ receita-base), parcelas futuras ÷ receita-base, fatura paga com cheque especial e uso combinado no pico',
});

const ESCOPOS = Object.freeze({
  capacidadeAntesDeAportes: 'legado: caixa + ajuste da folha REGULAR (bruto − líquido) − despesa; sem ela, ajuste 0; extraordinária fora',
  capacidadeDeCaixa: 'caixa realizado do mês (cashMonth), corte do razão com hoje incluído; mês em andamento até hoje; aportes e principal fora',
  capacidadeEconomica: 'receita de caixa + retenções elegíveis − despesa de caixa − consumo da folha + parcela conciliada; principal fora; sem composição, null',
  taxaDeAportes: 'aporte líquido + previdência extraordinária ainda não lançada como aporte ÷ income.effective, como a Taxa de aporte de Relatórios; no mês em andamento, a maior entre orçada e recebida + agendada',
  poupancaEconomica: 'receita-base do mês (income.effective) + previdência extraordinária da folha + patrocinadora + FGTS; a previdência regular do participante já está no aporte e a extraordinária entra uma vez, no aporte e na base',
  pesoDosFixos: 'fixos com os descontos da folha ÷ income.pillarBase, a mesma base dos percentuais dos pilares',
  servicoDaDividaNaRenda: 'serviço da dívida ÷ mediana da receita recebida de 3 meses fechados + folha; não usa income.effective',
  variacaoPatrimonial: 'patrimônio líquido dos snapshots mensais; valorização e câmbio ficam null sem fonte, sem estimar',
  fluxoLivreDeCaixa: 'receita e despesa do caixa realizado; serviço da dívida inclui principal e juros; aportes ficam fora',
  creditoCurtoPrazo: 'mês fechado ou em andamento (parcial); cheque especial e cartão em BRL no total; cartão em USD fica na moeda nativa e fora do uso combinado; cada célula traz numerador, denominador, natureza e motivo quando null',
});

const CELULA = {
  type: 'object',
  properties: {
    valor: C.money,
    unidade: { type: 'string', enum: ['reais', 'razao'] },
    numerador: C.money,
    denominador: C.money,
    formula: { type: 'string' },
    escopo: { type: 'string' },
    natureza: { type: 'string', enum: ['measured', 'estimated'] },
    motivo: { type: ['string', 'null'] },
    componentes: { type: ['object', 'null'], properties: {
      valorizacao: C.money, cambio: C.money, motivo: { type: ['string', 'null'] },
      receitaResultado: C.money, despesaResultado: C.money, ajusteFolhaRegular: C.money,
      caixaDoDashboard: C.money, aportes: C.money,
      receitaDeCaixa: C.money, despesaDeCaixa: C.money, retencoesElegiveis: C.money,
      rendaEconomica: C.money, despesaDaFolha: C.money, parcelaConciliada: C.money,
      principalConsignado: C.money, jurosEEncargosConsignado: C.money,
      composicaoDaDivida: { type: ['string', 'null'], enum: ['conhecida', 'desconhecida', 'sem_divida', null] },
      folhasExcluidas: { type: 'array', items: { type: 'string' } },
      parcial: { type: 'boolean' } } },
    composicao: { type: ['object', 'null'], properties: {
      aporteLiquido: C.money,
      patrocinadora: C.money,
      fgts: C.money,
      previdenciaExtraordinaria: C.money,
      ajusteBaseExtraordinaria: C.money,
      natureza: { type: ['object', 'null'], additionalProperties: true, properties: {
        patrocinadora: { type: ['string', 'null'] }, fgts: { type: ['string', 'null'] },
        previdenciaExtraordinaria: { type: ['string', 'null'] } } },
      motivo: { type: ['string', 'null'] } } },
  },
};

const MES = {
  type: 'object',
  properties: {
    mes: { type: 'string' },
    regime: { type: 'string', enum: ['fechado', 'em andamento'] },
    parcial: { type: 'boolean' },
    indicadores: { type: 'object', properties: { ...Object.fromEntries(INDICADORES.filter(nome => nome !== 'creditoCurtoPrazo').map(nome => [nome, CELULA])),
      creditoCurtoPrazo: { type: ['object', 'null'], additionalProperties: true, properties: {
        pagamentoFaturaChequeEspecial: { type: 'object', properties: {
          ocorreu: { type: ['boolean', 'null'] },
          natureza: { type: 'string', const: 'measured' },
          motivo: { type: ['string', 'null'] },
          ocorrencias: { type: 'array', items: { type: 'object', properties: {
            id: { type: 'string' },
            contaId: { type: 'string' },
            cartaoId: { type: ['string', 'null'] },
            data: { type: 'string' },
            valor: { type: 'number', description: 'Valor do pagamento em reais (BRL).' },
            saldoAntes: { type: ['number', 'null'], description: 'Saldo em reais (BRL) antes do pagamento, quando determinável.' },
            saldoDepois: { type: ['number', 'null'], description: 'Saldo em reais (BRL) depois do pagamento, quando determinável.' },
          } } },
        } },
      } } } },
  },
};

const definicoes = [
  { name: 'indicadores_financeiros', title: 'Indicadores financeiros por mês',
    description: 'Publica, mês a mês, os indicadores financeiros do orçamento com valor, numerador, denominador, fórmula, escopo e natureza (measured ou estimated): '
      + 'capacidade antes de aportes (legado do Resultado do mês, com o ajuste só da folha regular), capacidade de caixa, capacidade econômica, taxa de aporte, poupança econômica, peso dos Fixos, serviço da dívida na renda, variação patrimonial, fluxo livre de caixa e o bloco creditoCurtoPrazo (cheque especial e cartão: dias no negativo, uso/pico, encargos, taxa implícita, fatura ÷ receita-base, parcelas futuras ÷ receita-base, fatura paga com cheque especial e uso combinado). O sinal de fatura paga com cheque especial usa o saldo no momento do débito e é null com motivo quando indeterminado. As ocorrências publicam o valor e os saldos em reais (BRL). Parcelas futuras incluem só faturas posteriores à aberta, delimitada pelo fechamento informado pelo banco. Sem ciclo conhecido, valor e razão são null com motivo. '
      + 'Cada indicador preserva a própria fórmula e declara a base do denominador: a taxa usa a receita-base do mês (income.effective), os pilares usam a receita-base dos pilares (income.pillarBase), a dívida usa a mediana de 3 meses fechados + folha; '
      + 'nenhum indicador mistura numerador de um escopo com denominador de outro. Capacidade de caixa e econômica publicam componentes e a separação de principal e encargos do consignado; sem composição, o econômico é null com motivo. Denominador zero não vira percentual: valor null com motivo, e o numerador continua publicado. '
      + `A variação patrimonial separa valorização e câmbio só quando há fonte; sem ela, null com motivo, sem estimar. O fluxo livre de caixa é ${FORMULAS.fluxoLivreDeCaixa}, antes dos aportes. `
      + 'A janela vai até 12 meses fechados mais o mês em andamento, marcado parcial; ausente é null com motivo, nunca zero.',
    inputSchema: { type: 'object', properties: {
      de: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
        description: 'mês inicial YYYY-MM; padrão: 11 meses antes do mês em andamento (12 linhas com o corrente)' },
      ate: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
        description: 'mês final YYYY-MM, até o mês em andamento; padrão: mês em andamento' },
    }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({
      de: { type: 'string' },
      ate: { type: 'string' },
      indicadores: { type: 'array', items: { type: 'string' } },
      escopos: { type: 'object', additionalProperties: true },
      rows: { type: 'array', items: MES },
    }) },
];

/** Índice absoluto do mês: 2026-01 → 2026·12. */
const indiceMes = chave => Number(chave.slice(0, 4)) * 12 + Number(chave.slice(5, 7)) - 1;
/** Chave YYYY-MM de um índice absoluto. */
const chaveMes = indice => `${Math.floor(indice / 12)}-${String((indice % 12) + 1).padStart(2, '0')}`;
/** Mês deslocado em `delta` meses. */
const deslocarMes = (chave, delta) => chaveMes(indiceMes(chave) + delta);

/** "fechado" ou "em andamento" pelo mês de hoje; futuro não entra na janela. */
const regimeDoMes = (chave, atual) => (chave < atual ? 'fechado' : 'em andamento');

/** Janela inclusiva: até 12 meses fechados mais o mês em andamento. */
function janela(args, atual) {
  const de = args.de ?? deslocarMes(atual, -(LIMITE_FECHADOS - 1));
  const ate = args.ate ?? atual;
  if (indiceMes(ate) > indiceMes(atual)) throw C.toolError('invalid_range: o mês final não pode ser futuro');
  if (indiceMes(de) > indiceMes(ate)) throw C.toolError('invalid_range: de deve ser ≤ ate');
  if (indiceMes(de) < indiceMes(atual) - LIMITE_FECHADOS) {
    throw C.toolError(`invalid_range: a janela vai até ${LIMITE_FECHADOS} meses fechados antes do mês em andamento`);
  }
  const tamanho = indiceMes(ate) - indiceMes(de) + 1;
  return { de, ate, meses: Array.from({ length: tamanho }, (_, i) => chaveMes(indiceMes(de) + i)) };
}

/** Arredonda a razão decimal sem transformar ausência em zero. */
const arredondar = valor => Math.round(valor * 1e6) / 1e6;

/** Célula de razão decimal: numerador e denominador em centavos, valor em fração. */
function razao(chave, numerador, denominador, natureza, motivoAusente = MOTIVO_DADO, composicao = undefined) {
  const base = { valor: null, unidade: 'razao', numerador: C.reais(numerador), denominador: C.reais(denominador),
    formula: FORMULAS[chave], escopo: ESCOPOS[chave], natureza, motivo: null };
  if (!Number.isFinite(numerador) || !Number.isFinite(denominador)) {
    return composicao ? { ...base, motivo: motivoAusente, composicao } : { ...base, motivo: motivoAusente };
  }
  if (denominador <= 0) {
    return composicao ? { ...base, motivo: MOTIVO_DENOMINADOR, composicao } : { ...base, motivo: MOTIVO_DENOMINADOR };
  }
  return composicao ? { ...base, valor: arredondar(numerador / denominador), composicao }
    : { ...base, valor: arredondar(numerador / denominador) };
}

/** Célula em reais: o valor é o próprio numerador; denominador não se aplica. */
function dinheiro(chave, valor, natureza, motivoAusente = MOTIVO_DADO, componentes = undefined) {
  const base = { valor: null, unidade: 'reais', numerador: C.reais(valor), denominador: null,
    formula: FORMULAS[chave], escopo: ESCOPOS[chave], natureza, motivo: motivoAusente };
  const comValor = Number.isFinite(valor) ? { ...base, valor: C.reais(valor), motivo: null } : base;
  return componentes ? { ...comValor, componentes } : comValor;
}

/** Aportes líquidos de Investimentos e Reserva, com a disponibilidade das fontes. */
function aporteLiquido(data) {
  const fontes = [data?.investimento, data?.reserva];
  const indisponivel = fontes.find(item => item?.available === false);
  if (indisponivel) return { valor: null, motivo: indisponivel.reason ?? MOTIVO_DADO };
  const fluxo = item => (Number.isFinite(item?.netFlow) ? item.netFlow
    : Number.isFinite(item?.spent) ? item.spent : 0);
  return { valor: fontes.reduce((total, item) => total + fluxo(item), 0), motivo: null };
}

/** Poupança do empregador na folha, com a natureza de cada componente. `total` é o que entra no
 * numerador e no denominador da poupança econômica; `componentes` publica também a previdência
 * extraordinária do participante (fora de `income.effective`), que entra na base e no guardado. */
function poupancaDaFolha(data) {
  const parts = data?.payroll?.employerParts;
  if (!(parts && Number.isFinite(parts.patrocinadora) && Number.isFinite(parts.fgts))) return null;
  const patrocinadora = parts.patrocinadora;
  const fgts = parts.fgts;
  const extraRaw = data?.payroll?.extraordinaryInvestment;
  const extraordinaria = Number.isFinite(extraRaw) && extraRaw > 0 ? extraRaw : 0;
  const employer = patrocinadora + fgts;
  const declared = data?.payroll?.employerNature;
  const natureza = (declared === 'estimated' || declared === 'measured'
    ? declared === 'estimated' : employer > 0) ? 'estimated' : 'measured';
  const componentNature = (/** @type {number} */ value) => (value > 0 ? natureza : 'measured');
  return {
    total: employer,
    natureza,
    componentes: {
      patrocinadora: C.reais(patrocinadora),
      fgts: C.reais(fgts),
      previdenciaExtraordinaria: C.reais(extraordinaria),
      ajusteBaseExtraordinaria: C.reais(extraordinaria),
      natureza: {
        patrocinadora: componentNature(patrocinadora),
        fgts: componentNature(fgts),
        previdenciaExtraordinaria: 'measured',
      },
      motivo: null,
    },
  };
}

/** Natureza da base de receita: mês fechado é medido; mês em andamento com base projetada é estimado. */
const naturezaDaBase = (regime, income) => (regime === 'fechado' || income?.basis === 'received'
  || income?.pillarBaseKind === 'received' ? 'measured' : 'estimated');

/** Centavos a partir de reais já formatados pelo motor compartilhado. */
const centavos = valor => (Number.isFinite(valor) ? Math.round(valor * 100) : null);

/** Componentes do legado: o Resultado do mês e o ajuste que só a folha regular produz. */
function componentesDoLegado(data, resumo) {
  const receita = resumo?.income ?? data?.income?.resultReceived;
  const despesa = resumo?.expense ?? data?.expenses?.total;
  const recebido = data?.income?.receivedRaw;
  const ajuste = Number.isFinite(receita) && Number.isFinite(recebido) ? receita - recebido : null;
  return {
    receitaResultado: C.reais(receita),
    despesaResultado: C.reais(despesa),
    ajusteFolhaRegular: C.reais(ajuste),
    caixaDoDashboard: C.reais(resumo?.cash),
    aportes: C.reais(resumo?.aportes),
  };
}

/** Capacidade antes de aportes = Resultado do mês (legado): a mesma fonte do Dashboard. */
function capacidade(data) {
  const resumo = data?.allocation?.monthResult;
  const receita = resumo?.income ?? data?.income?.resultReceived;
  const despesa = resumo?.expense ?? data?.expenses?.total;
  const resultado = Number.isFinite(resumo?.result) ? resumo.result
    : Number.isFinite(receita) && Number.isFinite(despesa) ? receita - despesa : null;
  const componentes = componentesDoLegado(data, resumo);
  if (!Number.isFinite(resultado)) {
    return dinheiro('capacidadeAntesDeAportes', null, 'measured', MOTIVO_PLANO, componentes);
  }
  return dinheiro('capacidadeAntesDeAportes', resultado, 'measured', undefined, componentes);
}

/** Capacidade de caixa = receita de caixa realizada − despesa de caixa realizada. */
function capacidadeDeCaixa(regime, caixa) {
  const componentes = {
    receitaDeCaixa: C.reais(caixa?.receita),
    despesaDeCaixa: C.reais(caixa?.despesa),
    parcial: regime === 'em andamento',
  };
  if (!caixa || !Number.isFinite(caixa.receita) || !Number.isFinite(caixa.despesa)) {
    return dinheiro('capacidadeDeCaixa', null, 'measured', MOTIVO_CAIXA, { ...componentes, motivo: MOTIVO_CAIXA });
  }
  return dinheiro('capacidadeDeCaixa', caixa.receita - caixa.despesa, 'measured', undefined, componentes);
}

/** Componentes econômicos: caixa, retenções elegíveis, consumo da folha e dívida separada. */
function componentesEconomicos(eco, caixa, regime) {
  const efeitos = eco?.efeitos;
  const composicao = !efeitos ? null
    : efeitos.composicaoDesconhecida ? 'desconhecida'
      : (efeitos.principalConsignado > 0 || efeitos.jurosEEncargosConsignado > 0) ? 'conhecida' : 'sem_divida';
  return {
    receitaDeCaixa: C.reais(caixa?.receita),
    despesaDeCaixa: C.reais(caixa?.despesa),
    retencoesElegiveis: C.reais(efeitos?.retencoes),
    // A coluna econômica já devolve reais; os efeitos da folha, centavos.
    rendaEconomica: Number.isFinite(eco?.coluna?.renda?.valor) ? eco.coluna.renda.valor : null,
    despesaDaFolha: C.reais(efeitos?.despesa),
    parcelaConciliada: C.reais(eco?.parcelaConciliada),
    principalConsignado: C.reais(efeitos?.principalConsignado),
    jurosEEncargosConsignado: C.reais(efeitos?.jurosEEncargosConsignado),
    composicaoDaDivida: composicao,
    parcial: regime === 'em andamento',
    ...(eco?.conferencia?.excluidas?.length ? { folhasExcluidas: eco.conferencia.excluidas } : {}),
  };
}

/** Capacidade econômica = renda econômica reconhecida − despesa econômica, como na conciliação. */
function capacidadeEconomica(chave, regime, ctx) {
  const caixa = ctx.caixas.get(chave);
  if (!caixa || !Number.isFinite(caixa.receita) || !Number.isFinite(caixa.despesa)) {
    return dinheiro('capacidadeEconomica', null, 'measured', MOTIVO_CAIXA,
      { motivo: MOTIVO_CAIXA, parcial: regime === 'em andamento' });
  }
  const eco = Economico.economiaRealizadaDoMes({ caixa, folhas: ctx.folhas, mes: chave, regime });
  const componentes = componentesEconomicos(eco, caixa, regime);
  const resultado = centavos(eco.coluna?.resultado?.valor);
  if (!Number.isFinite(resultado)) {
    const motivo = eco.coluna?.resultado?.motivo ?? eco.motivo ?? MOTIVO_DADO;
    return dinheiro('capacidadeEconomica', null, 'measured', motivo, { ...componentes, motivo });
  }
  return dinheiro('capacidadeEconomica', resultado, 'measured', undefined, componentes);
}

/** O pilar não mede a previdência de folha extraordinária; as taxas de guardado a contam. */
const guardadoDoMes = (data, aporte) => aporte + (data?.investimento?.payrollExtraordinary ?? 0);

/** Taxa de aporte = (aporte líquido + previdência extraordinária) ÷ income.effective, a mesma
 * conta da Taxa de aporte de Relatórios. */
function taxaDeAportes(data, regime) {
  const aporte = aporteLiquido(data);
  if (aporte.valor === null) {
    return razao('taxaDeAportes', undefined, undefined, naturezaDaBase(regime, data?.income), aporte.motivo);
  }
  if (!data?.income) return razao('taxaDeAportes', undefined, undefined, 'measured', MOTIVO_PLANO);
  return razao('taxaDeAportes', guardadoDoMes(data, aporte.valor), data.income.effective, naturezaDaBase(regime, data.income));
}

/** Poupança econômica = (aporte líquido + folha) ÷ (receita-base do mês + previdência extraordinária + folha). */
function poupancaEconomica(data, regime) {
  const aporte = aporteLiquido(data);
  if (aporte.valor === null) {
    return razao('poupancaEconomica', undefined, undefined, naturezaDaBase(regime, data?.income), aporte.motivo);
  }
  if (!data?.income) return razao('poupancaEconomica', undefined, undefined, 'measured', MOTIVO_PLANO);
  const folha = poupancaDaFolha(data);
  if (!folha) return razao('poupancaEconomica', undefined, undefined, 'measured', MOTIVO_FOLHA);
  const extraRaw = data?.payroll?.extraordinaryInvestment;
  const ajusteBase = Number.isFinite(extraRaw) && extraRaw > 0 ? extraRaw : 0;
  const natureza = folha.natureza === 'estimated' ? 'estimated' : naturezaDaBase(regime, data.income);
  const guardado = guardadoDoMes(data, aporte.valor);
  const composicao = { ...folha.componentes, aporteLiquido: C.reais(guardado) };
  return razao('poupancaEconomica', guardado + folha.total,
    data.income.effective + folha.total + ajusteBase, natureza, undefined, composicao);
}

/** Peso dos Fixos = fixos ÷ receita-base dos pilares. */
function pesoDosFixos(data, regime) {
  const fixos = data?.fixos?.spent;
  if (!data?.income || !Number.isFinite(fixos)) return razao('pesoDosFixos', undefined, undefined, 'measured', MOTIVO_PLANO);
  return razao('pesoDosFixos', fixos, data.income.pillarBase, naturezaDaBase(regime, data.income));
}

/** Serviço da dívida na renda: a mesma razão do comprometimento, com o denominador declarado. */
function servicoDaDividaNaRenda(divida) {
  if (!divida || !Number.isFinite(divida.debtMonthly) || !Number.isFinite(divida.incomeMonthly)) {
    return razao('servicoDaDividaNaRenda', undefined, undefined, 'estimated', MOTIVO_DIVIDA);
  }
  return razao('servicoDaDividaNaRenda', divida.debtMonthly, divida.incomeMonthly, 'estimated');
}

/** Variação do patrimônio líquido: snapshot do mês contra o anterior; no mês em andamento, hoje contra o anterior. */
function variacaoPatrimonial(chave, atual, dados) {
  const componentes = { valorizacao: null, cambio: null, motivo: MOTIVO_COMPONENTES };
  if (!dados || dados.unavailable) return dinheiro('variacaoPatrimonial', null, 'measured', MOTIVO_PATRIMONIO, componentes);
  let valor = null;
  if (chave === atual) {
    valor = Number.isFinite(dados.changePreviousMonth?.change) ? Math.round(dados.changePreviousMonth.change * 100) : null;
  } else {
    const historico = new Map((dados.history || []).map(item => [item.month, item.value]));
    const doMes = historico.get(chave);
    const anterior = historico.get(deslocarMes(chave, -1));
    valor = Number.isFinite(doMes) && Number.isFinite(anterior) ? Math.round((doMes - anterior) * 100) : null;
  }
  if (!Number.isFinite(valor)) return dinheiro('variacaoPatrimonial', null, 'measured', MOTIVO_PATRIMONIO, componentes);
  return dinheiro('variacaoPatrimonial', valor, 'measured', MOTIVO_PATRIMONIO, componentes);
}

/** Fluxo livre de caixa antes dos aportes, com a dívida já na despesa deduzida uma vez. */
function fluxoLivreDeCaixa(caixa, divida) {
  if (!caixa || !Number.isFinite(caixa.receita) || !Number.isFinite(caixa.despesa)) {
    return dinheiro('fluxoLivreDeCaixa', null, 'estimated', MOTIVO_CAIXA);
  }
  if (!Number.isFinite(divida?.debtOutsideCashExpense)) {
    return dinheiro('fluxoLivreDeCaixa', null, 'estimated', MOTIVO_DIVIDA);
  }
  return dinheiro('fluxoLivreDeCaixa', caixa.receita - caixa.despesa - divida.debtOutsideCashExpense, 'estimated');
}

/** Crédito de curto prazo do mês: lê o bloco já calculado; falha da fonte vira null, nunca zero. */
function creditoDoMes(chave, regime, ctx) {
  if (ctx.creditos.has(chave)) return ctx.creditos.get(chave);
  const data = ctx.planos.get(chave);
  const income = data?.income;
  const valor = Number.isFinite(income?.effective) ? income.effective : null;
  const { computeCreditShortTermMonth } = require('../../../actual/credito-curto-prazo.js');
  return computeCreditShortTermMonth({
    mes: chave, parcial: regime === 'em andamento',
    receitaBase: { valor, natureza: naturezaDaBase(regime, income), motivo: data ? null : MOTIVO_PLANO },
    chequeEspecial: [], cartoes: [],
  });
}

/** Lê o crédito de curto prazo por mês; falha vira null e o bloco declara o motivo. */
async function lerCredito(sources, meses, planos, atual) {
  const out = new Map();
  if (typeof sources.creditShortTerm !== 'function') return out;
  await Promise.all(meses.map(async chave => {
    const regime = regimeDoMes(chave, atual);
    const income = planos.get(chave)?.income;
    const base = { valor: Number.isFinite(income?.effective) ? income.effective : null,
      natureza: regime === 'fechado' || income?.basis === 'received' || income?.pillarBaseKind === 'received' ? 'measured' : 'estimated',
      motivo: Number.isFinite(income?.effective) ? null : MOTIVO_PLANO };
    try { out.set(chave, await sources.creditShortTerm(chave, base)); }
    catch { out.set(chave, null); }
  }));
  return out;
}

/** Indicadores de um mês, cada um com a sua base e o seu motivo quando falta o dado. */
function indicadoresDoMes(chave, ctx) {
  const regime = regimeDoMes(chave, ctx.atual);
  const data = ctx.planos.get(chave);
  return {
    capacidadeAntesDeAportes: capacidade(data),
    capacidadeDeCaixa: capacidadeDeCaixa(regime, ctx.caixas.get(chave)),
    capacidadeEconomica: capacidadeEconomica(chave, regime, ctx),
    taxaDeAportes: taxaDeAportes(data, regime),
    poupancaEconomica: poupancaEconomica(data, regime),
    pesoDosFixos: pesoDosFixos(data, regime),
    servicoDaDividaNaRenda: servicoDaDividaNaRenda(ctx.dividas.get(chave)),
    variacaoPatrimonial: variacaoPatrimonial(chave, ctx.atual, ctx.patrimonio),
    fluxoLivreDeCaixa: fluxoLivreDeCaixa(ctx.caixas.get(chave), ctx.dividas.get(chave)),
    creditoCurtoPrazo: creditoDoMes(chave, regime, ctx),
  };
}

/** Meses de plano necessários: a janela e os três meses fechados que a mediana da dívida lê. */
function mesesDePlano(meses) {
  const todos = new Set(meses);
  for (const chave of meses) for (let delta = 1; delta <= 3; delta += 1) todos.add(deslocarMes(chave, -delta));
  return [...todos];
}

/** Lê uma fonte por mês; falha vira null, nunca derruba os outros indicadores. */
async function lerPorMes(fonte, meses) {
  const out = new Map();
  if (typeof fonte !== 'function') return out;
  await Promise.all(meses.map(async chave => {
    try { out.set(chave, await fonte(chave)); } catch { out.set(chave, null); }
  }));
  return out;
}

/** Receita recebida do mês já lida no plano, para a mediana da dívida não reler o relatório. */
function receitaDoPlano(planos) {
  return chave => {
    const income = planos.get(chave)?.income;
    if (Number.isFinite(income?.receivedRaw)) return income.receivedRaw;
    return Number.isFinite(income?.resultReceived) ? income.resultReceived : 0;
  };
}

/** As fontes de dívida por mês recebem a receita já lida no plano. */
async function lerDividas(sources, meses, planos) {
  const out = new Map();
  if (typeof sources.debtService !== 'function') return out;
  const incomeOf = receitaDoPlano(planos);
  await Promise.all(meses.map(async chave => {
    // Sem os três meses fechados da mediana, a razão não existe: ausência, não zero.
    const mesesDeRenda = [chave, deslocarMes(chave, -1), deslocarMes(chave, -2), deslocarMes(chave, -3)];
    const receitaConhecida = mes => {
      const income = planos.get(mes)?.income;
      return Number.isFinite(income?.receivedRaw) || Number.isFinite(income?.resultReceived);
    };
    if (!mesesDeRenda.every(receitaConhecida)) { out.set(chave, null); return; }
    try { out.set(chave, await sources.debtService(chave, incomeOf)); } catch { out.set(chave, null); }
  }));
  return out;
}

/** Patrimônio lido uma vez: a variação mensal usa os snapshots e a mudança do mês em andamento. */
async function lerPatrimonio(sources) {
  try { return await patrimonio.run(sources); } catch { return null; }
}

/** indicadores_financeiros: os indicadores financeiros no mesmo eixo mensal. */
async function indicadoresFinanceiros(sources, args) {
  const hoje = sources.today();
  const atual = hoje.slice(0, 7);
  const { de, ate, meses } = janela(args, atual);
  const planos = await lerPorMes(sources.plano, mesesDePlano(meses));
  const caixas = await lerPorMes(sources.cashMonth, meses);
  const dividas = await lerDividas(sources, meses, planos);
  const creditos = await lerCredito(sources, meses, planos, atual);
  const dadosPatrimonio = await lerPatrimonio(sources);
  // A conferência de crédito só existe para o mês em andamento; fora da janela,
  // o corte de hoje não muda o mês fechado.
  const caixaAtual = meses.includes(atual)
    ? { mes: atual, parcial: true, realizado: caixas.get(atual) } : undefined;
  const folhas = await Economico.lerFolhas(sources, meses, hoje, caixaAtual, { corteDoRazao: true });
  const ctx = { atual, planos, caixas, dividas, patrimonio: dadosPatrimonio, folhas, creditos };
  return {
    de, ate,
    indicadores: INDICADORES,
    escopos: ESCOPOS,
    rows: meses.map(chave => ({
      mes: chave,
      regime: regimeDoMes(chave, atual),
      parcial: chave === atual,
      indicadores: indicadoresDoMes(chave, ctx),
    })),
  };
}

module.exports = { definicoes, executores: { indicadores_financeiros: indicadoresFinanceiros },
  poupancaDaFolha, taxaDeAportes, lerPorMes, lerDividas, mesesDePlano, deslocarMes,
  argsDeTeste: { indicadores_financeiros: {} } };
