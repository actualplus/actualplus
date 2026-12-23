'use strict';
// @ts-check
// Ferramenta MCP `simular_cenario`: o antes e o depois das operações do cenário da Projeção.
// Quem aplica é o `CenarioModel` da tela (vista, sem alterar o payload), os totais mensais
// saem de `web/forecast-totais-model.js` e os 60 dias, de `web/liquidez-model.js`. Nada é
// gravado, e a base pedida nunca é trocada por outra.

const C = require('../comum.js');
const Cenario = require('../../../web/cenario-model.js');
const Totais = require('../../../web/forecast-totais-model.js');
const Liquidez = require('../../../web/liquidez-model.js');
const { MAX_OPERACOES, OPERACAO, traduzir, relatar } = require('../../mcp-cenario-operacoes.js');

const BASES = Object.freeze({
  projetado: { chave: Totais.BASE_PROJ, rotulo: 'Projetado' },
  orcado: { chave: Totais.BASE_ORC, rotulo: 'Orçado' },
});

const ESCOPO = Object.freeze({
  meses: 'caixa das contas no orçamento no horizonte da Projeção; despesa sem aportes; fechamento é o caixa acumulado ao fim do mês; mês em andamento = realizado + pendente',
  janela60Dias: 'soma das contas bancárias nos próximos 60 dias, com faturas de cartão e limite do cheque especial; eventos conhecidos, iguais nas duas bases',
});

const MOTIVO_SEM_PLANO = 'mês sem plano orçado: ausente é null, nunca zero';
const MOTIVO_SEM_ANCORA = 'saldo inicial do mês indisponível: fechamento não calculado';
const MOTIVO_ACUMULADO = 'um mês anterior não tem plano orçado: o acumulado não continua';
const CAMPOS_MES = ['receita', 'despesa', 'aportes', 'fechamento'];

const VALORES = { type: 'object', properties: Object.fromEntries(CAMPOS_MES.map(campo => [campo, C.money])) };
const JANELA = { type: ['object', 'null'], properties: {
  menorSaldo: C.money, menorSaldoEm: { type: 'string' },
  creditoAcabaEm: { type: ['string', 'null'], description: 'nome legado de primeiraDataEsgotamento' },
  creditoEsgotado: { type: 'boolean', description: 'nome legado de creditoEsgotadoHoje; false quando o limite é desconhecido' },
  creditoEsgotadoHoje: { type: ['boolean', 'null'], description: 'saldo de hoje no limite do cheque especial ou abaixo; null sem limite conhecido' },
  creditoEsgotaNaJanela: { type: ['boolean', 'null'], description: 'há uma data futura na janela em que o saldo chega ao limite; null sem limite conhecido' },
  primeiraDataEsgotamento: { type: ['string', 'null'], description: 'primeira data futura na janela em que o saldo chega ao limite; null se já esgotado hoje ou sem limite conhecido' },
  limiteConsiderado: C.money,
  disponivel: C.money,
  motivo: { type: ['string', 'null'], description: 'por que o veredito de crédito não pôde ser dado' },
  cobertura: { type: ['string', 'null'], description: 'completa quando o limite de todas as contas é conhecido; indisponivel quando falta limite' } } };
const texto = { type: 'string' };
const textoOuNulo = { type: ['string', 'null'] };

const INPUT = { type: 'object', properties: {
  base: { type: 'string', enum: Object.keys(BASES), description: 'projetado (padrão) ou orcado' },
  operacoes: { type: 'array', maxItems: MAX_OPERACOES, items: OPERACAO, description: `até ${MAX_OPERACOES} operações aplicadas juntas; sem operação devolve só a situação atual` },
}, required: [], additionalProperties: false };

const definicoes = [
  { name: 'simular_cenario', title: 'Simular cenário da Projeção',
    description: 'Simula mudanças sobre a Projeção e devolve o antes, o depois e a diferença. Nada é gravado: nenhum agendamento, orçamento, lançamento ou cenário muda. Operações: mudar ou pular uma ocorrência agendada dos próximos 60 dias, ajustar por mês uma categoria sem agendamento, acrescentar compra ou entrada à vista ou parcelada, e amortizar ou quitar uma dívida. Use os IDs de agendamentos, listar_categorias, listar_contas e dividas. base declara a leitura: projetado (Projetado: agendamento mais a mediana histórica das categorias sem agendamento; padrão) ou orcado (o orçamento atual); a ferramenta nunca troca de base, e base ou mês sem plano sai null com motivo. meses traz receita, despesa, aportes e fechamento; no mês em andamento, o total é o realizado mais o pendente. janela60Dias traz o menor saldo bancário e quando o crédito acaba: saldo exatamente no limite já conta como esgotado, e sem limite conhecido o veredito sai null com motivo (creditoAcabaEm e creditoEsgotado são os nomes legados de primeiraDataEsgotamento e creditoEsgotadoHoje). Cada operação volta com aplicada e motivo: quando a base mudou, rever; em consignado ou contrato incompleto, só o desembolso é simulado.',
    inputSchema: INPUT,
    outputSchema: C.objectOut({
      base: { type: 'string', enum: Object.keys(BASES) }, baseRotulo: texto, baseDisponivel: { type: 'boolean' },
      motivo: textoOuNulo,
      escopo: { type: 'object', properties: { meses: texto, janela60Dias: texto } },
      operacoes: { type: 'array', items: { type: 'object', properties: {
        operacao: { type: 'integer' }, tipo: texto, aplicada: { type: 'boolean' }, motivo: textoOuNulo,
        observacoes: { type: 'array', items: texto }, valorPedido: C.money, valorAplicado: C.money, desembolso: C.money,
        plano: { type: ['object', 'null'], properties: {
          prazoAntes: { type: 'integer' }, prazoDepois: { type: 'integer' }, parcelaAntes: C.money,
          parcelaDepois: C.money, jurosEconomizados: C.money } } } } },
      meses: { type: ['array', 'null'], items: { type: 'object', properties: {
        mes: texto, emAndamento: { type: 'boolean' }, antes: VALORES, depois: VALORES, diferenca: VALORES,
        motivo: textoOuNulo } } },
      janela60Dias: { type: 'object', properties: {
        disponivel: { type: 'boolean' }, motivo: textoOuNulo, ate: textoOuNulo, parcial: { type: ['boolean', 'null'] },
        antes: JANELA, depois: JANELA, diferencaMenorSaldo: C.money } },
    }) },
];

/** Centavos do mês numa grade; sem o saldo inicial não há fechamento. */
function valoresDoMes(grade, i, anchored) {
  return { receita: grade.receita[i], despesa: grade.despesa[i], aportes: grade.aportes[i],
    fechamento: anchored ? grade.acumulado[i] : null };
}

const emReais = valores => Object.fromEntries(CAMPOS_MES.map(campo => [campo, C.reais(valores[campo])]));

/** Depois menos antes; ausente em um dos lados é `null`, nunca zero. */
function diferenca(antes, depois) {
  return Object.fromEntries(CAMPOS_MES.map(campo => [campo,
    Number.isFinite(antes[campo]) && Number.isFinite(depois[campo]) ? C.reais(depois[campo] - antes[campo]) : null]));
}

function motivoDoMes({ coberto, anchored, fechamento }) {
  if (!coberto) return MOTIVO_SEM_PLANO;
  if (!anchored) return MOTIVO_SEM_ANCORA;
  return Number.isFinite(fechamento) ? null : MOTIVO_ACUMULADO;
}

/** Os meses antes e depois na base pedida, pelos totais da grade da Projeção. */
function mesesDaBase(projecao, vista, chave) {
  const antes = Totais.porBase(projecao)[chave].grade;
  const depois = Totais.porBase(vista)[chave].grade;
  const coverage = Totais.budgetCoverage(projecao);
  const anchored = Number.isFinite(projecao.kpis?.saldoBase);
  return (projecao.months || []).map((month, i) => {
    const era = valoresDoMes(antes, i, anchored);
    const fica = valoresDoMes(depois, i, anchored);
    return { mes: `${String(month.ym).slice(0, 4)}-${String(month.ym).slice(4, 6)}`,
      emAndamento: projecao.currentMo === month.ym,
      antes: emReais(era), depois: emReais(fica), diferenca: diferenca(era, fica),
      motivo: motivoDoMes({ coberto: chave === Totais.BASE_PROJ || coverage[i], anchored, fechamento: fica.fechamento }) };
  });
}

/** Por que a base Orçado não existe nesta Projeção, ou `null` quando existe. */
function semBase(projecao, chave) {
  if (chave === Totais.BASE_PROJ || Totais.temOrcado(projecao)) return null;
  return Totais.isEnvelope(projecao)
    ? 'Envelope: não há plano orçado futuro por mês'
    : 'nenhum mês da janela tem orçamento cadastrado';
}

/** Menor saldo bancário e "crédito acaba em" de uma leitura por conta. */
function ladoDosDias(cash) {
  const { bank } = Liquidez.accountCash(cash);
  if (!bank.own) return null;
  const fim = Liquidez.creditEnd(bank);
  return { minimum: bank.own.minimum, publico: { menorSaldo: C.reais(bank.own.minimum),
    menorSaldoEm: bank.own.minimumEvent?.date ?? cash.asOf,
    creditoAcabaEm: fim.date, creditoEsgotado: fim.exhausted,
    creditoEsgotadoHoje: fim.creditoEsgotadoHoje,
    creditoEsgotaNaJanela: fim.creditoEsgotaNaJanela,
    primeiraDataEsgotamento: fim.primeiraDataEsgotamento,
    limiteConsiderado: C.reais(fim.limiteConsiderado),
    disponivel: C.reais(fim.disponivel),
    motivo: fim.motivo, cobertura: fim.cobertura } };
}

const semJanela = motivo => ({ disponivel: false, motivo, ate: null, parcial: null, antes: null, depois: null,
  diferencaMenorSaldo: null });

function janelaDe60Dias(projecao, vista) {
  const cash = projecao.accountCash;
  if (!cash) return semJanela('leitura por conta indisponível');
  const antes = ladoDosDias(cash);
  const depois = ladoDosDias(vista.accountCash);
  if (!antes || !depois) return semJanela('saldo de alguma conta bancária indisponível na leitura por conta');
  return { disponivel: true, motivo: null, ate: cash.end, parcial: cash.undatedCards.length > 0,
    antes: antes.publico, depois: depois.publico, diferencaMenorSaldo: C.reais(depois.minimum - antes.minimum) };
}

/** simular_cenario: lê a Projeção uma vez e compara o payload com a vista do cenário. */
async function simularCenario(sources, args) {
  // O Pergunte chama o executor sem passar pelo `runTool`: a entrada é conferida aqui também.
  C.validateArgs(INPUT, args);
  const base = args.base ?? 'projetado';
  const { chave, rotulo } = BASES[base];
  const payload = await sources.forecast();
  const ops = traduzir(args.operacoes ?? [], payload, payload.asOf || sources.today());
  const { baseline: projecao, alternatives: [{ data: vista, results }] } =
    Cenario.compare(payload, [{ id: 'simulacao', ops }]);
  const motivo = semBase(projecao, chave);
  return { base, baseRotulo: rotulo, baseDisponivel: !motivo, motivo, escopo: ESCOPO,
    operacoes: results.map((result, i) => relatar(result, i, { projecao, base })),
    meses: motivo ? null : mesesDaBase(projecao, vista, chave),
    janela60Dias: janelaDe60Dias(projecao, vista) };
}

module.exports = { definicoes, executores: { simular_cenario: simularCenario },
  argsDeTeste: { simular_cenario: {} } };
