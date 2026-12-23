'use strict';
// @ts-check
// Operações de `simular_cenario`: a entrada da ferramenta (reais, IDs das listagens) vira a
// operação que o `CenarioModel` aplica, com as mesmas recusas do formulário da Projeção, e o
// resultado dele vira `aplicada`, `motivo` e observações.

const C = require('./ferramentas/comum.js');
const Cenario = require('../web/cenario-model.js');
const dates = require('../lib/dates.js');

const MAX_OPERACOES = 10;
const MAX_PARCELAS = 48;
const EFEITOS = Object.freeze({ reduzir_prazo: 'term', reduzir_parcela: 'installment', quitar: 'payoff' });

/** Campos de cada tipo: obrigatórios e opcionais. Fonte única do schema publicado. */
const CAMPOS = Object.freeze({
  agendamento: [['agendamentoId', 'vencimento'], ['novaData', 'novoValor', 'pular', 'dataBase', 'valorBase']],
  categoria: [['categoriaId', 'valor'], ['modo', 'de', 'ate']],
  avulso: [['direcao', 'nome', 'valor', 'data', 'categoriaId'], ['parcelas', 'contaId']],
  divida: [['dividaId', 'efeito', 'valor', 'data'], ['contaId', 'agendamentoId', 'novaParcela', 'validaAte']],
});

/** Obrigatoriedade por variante: complementa `CAMPOS` sem repetir os campos-base.
 * `quando` é [campo, valor]; `false` também casa quando o campo foi omitido. */
const VARIANTES = Object.freeze({
  agendamento: Object.freeze([
    Object.freeze({ nome: 'pulo', quando: ['pular', true], proibe: ['novaData', 'novoValor'],
      descricao: 'pular: a ocorrência não acontece; exige pular=true e não aceita novaData nem novoValor' }),
    Object.freeze({ nome: 'alteração', quando: ['pular', false], exigeUmDe: ['novaData', 'novoValor'],
      descricao: 'alteração: exige novaData ou novoValor (e não aceita pular=true)' }),
  ]),
  categoria: Object.freeze([]),
  avulso: Object.freeze([]),
  divida: Object.freeze([
    Object.freeze({ nome: 'quitação', quando: ['efeito', 'quitar'], exige: ['validaAte'], proibe: ['novaParcela'],
      descricao: 'quitar: exige validaAte e não aceita novaParcela' }),
    Object.freeze({ nome: 'redução de parcela', quando: ['efeito', 'reduzir_parcela'], proibe: ['validaAte'],
      descricao: 'reduzir_parcela: aceita novaParcela e não aceita validaAte' }),
    Object.freeze({ nome: 'redução de prazo', quando: ['efeito', 'reduzir_prazo'], proibe: ['novaParcela', 'validaAte'],
      descricao: 'reduzir_prazo: não aceita novaParcela nem validaAte' }),
  ]),
});

const texto = (description, maxLength = 64) => ({ type: 'string', maxLength, description });
const data = description => ({ ...C.DATE, description: `${description} (YYYY-MM-DD)` });
const mes = description => ({ ...C.MONTH, description });
const numero = description => ({ type: 'number', description });

/** `if` de uma variante: igualdade, ou "não é true" quando o valor é false. */
function quandoIf([campo, valor]) {
  if (valor === false) return { not: { properties: { [campo]: { const: true } }, required: [campo] } };
  return { properties: { [campo]: { const: valor } }, required: [campo] };
}

/** `then` de uma variante: obrigatórios, proibidos e ao menos um dos campos. */
function quandoThen({ exige, proibe, exigeUmDe }) {
  const then = {};
  if (exige) then.required = [...exige];
  if (exigeUmDe) then.anyOf = exigeUmDe.map(campo => ({ required: [campo] }));
  if (proibe) then.not = { anyOf: proibe.map(campo => ({ required: [campo] })) };
  return then;
}

/** Regras do tipo: obrigatórios de `CAMPOS` mais o que muda em cada variante. */
function regrasDoTipo(tipo) {
  const [obrigatorios] = CAMPOS[tipo];
  const variantes = (VARIANTES[tipo] || []).map(variante => {
    const condicao = { description: variante.descricao, if: quandoIf(variante.quando) };
    // `then` é a palavra do JSON Schema; não é um objeto "thenable".
    // oxlint-disable-next-line unicorn/no-thenable
    condicao.then = quandoThen(variante);
    return condicao;
  });
  if (tipo === 'categoria') {
    variantes.push({ description: 'percentual: o corte não passa de 100 por cento',
      if: { properties: { modo: { const: 'percentual' } }, required: ['modo'] },
      // oxlint-disable-next-line unicorn/no-thenable
      then: { properties: { valor: { minimum: -100 } } } });
  }
  return variantes.length ? { required: [...obrigatorios], allOf: variantes } : { required: [...obrigatorios] };
}

/** Um exemplo válido por variante, publicado junto com o schema. */
const EXEMPLOS = Object.freeze([
  Object.freeze({ tipo: 'agendamento', agendamentoId: 'a1', vencimento: '2026-10-20', novoValor: 1500 }),
  Object.freeze({ tipo: 'agendamento', agendamentoId: 'a1', vencimento: '2026-10-20', pular: true }),
  Object.freeze({ tipo: 'categoria', categoriaId: 'c1', valor: -200 }),
  Object.freeze({ tipo: 'avulso', direcao: 'compra', nome: 'Compra de exemplo', valor: 1200,
    data: '2026-11-05', categoriaId: 'c1', contaId: 'b1' }),
  Object.freeze({ tipo: 'avulso', direcao: 'entrada', nome: 'Entrada de exemplo', valor: 800,
    data: '2026-11-05', categoriaId: 'r1' }),
  Object.freeze({ tipo: 'divida', dividaId: 'd1', efeito: 'reduzir_prazo', valor: 1000, data: '2026-10-20' }),
  Object.freeze({ tipo: 'divida', dividaId: 'd1', efeito: 'reduzir_parcela', valor: 1000,
    data: '2026-10-20', novaParcela: 350 }),
  Object.freeze({ tipo: 'divida', dividaId: 'd1', efeito: 'quitar', valor: 5000,
    data: '2026-10-20', validaAte: '2026-10-31' }),
]);

const OPERACAO = {
  type: 'object',
  properties: {
    tipo: { type: 'string', enum: Object.keys(CAMPOS), description: 'agendamento: mudar uma ocorrência (agendamentoId, vencimento e novaData ou novoValor) ou pular (agendamentoId, vencimento e pular=true); categoria: ajustar uma categoria sem agendamento (categoriaId e valor); avulso: compra ou entrada (direcao, nome, valor, data e categoriaId); divida: amortizar ou quitar (dividaId, efeito, valor e data; validaAte ao quitar, novaParcela só com reduzir_parcela)' },
    agendamentoId: texto('agendamento: id de `agendamentos`; divida: prestação da dívida quando o app não a identificou'),
    vencimento: data('agendamento: dueDate da ocorrência em `agendamentos`'),
    novaData: data('agendamento: nova data; ao menos uma entre novaData, novoValor e pular'),
    novoValor: numero('agendamento: novo valor em reais, positivo; o sentido (receita ou despesa) não muda'),
    pular: { type: 'boolean', description: 'agendamento: true = a ocorrência não acontece; não combina com novaData nem novoValor' },
    dataBase: data('agendamento: date lida antes; se mudou, a operação volta para rever'),
    valorBase: numero('agendamento: amount lido antes, com sinal; se mudou, a operação volta para rever'),
    categoriaId: texto('categoria e avulso: id de `listar_categorias`; obrigatório nos dois (compra usa despesa, entrada usa receita)'),
    modo: { type: 'string', enum: ['valor', 'percentual'], description: 'categoria: valor em reais por mês (padrão) ou percentual' },
    valor: numero('categoria: ajuste por mês, negativo corta (percentual não passa de -100); avulso: total positivo; divida: valor pago, positivo'),
    de: mes('categoria: mês inicial YYYY-MM; padrão: mês em andamento'),
    ate: mes('categoria: mês final YYYY-MM; padrão: último mês da Projeção'),
    direcao: { type: 'string', enum: ['compra', 'entrada'], description: 'avulso: saída ou entrada de dinheiro' },
    nome: texto('avulso: descrição', 60),
    parcelas: { type: 'integer', minimum: 1, maximum: MAX_PARCELAS, description: 'avulso: número de parcelas mensais; padrão 1' },
    data: data('avulso: primeira cobrança; divida: pagamento'),
    contaId: texto('avulso: banco ou cartão de `listar_contas` (entrada só em banco); divida: banco que paga'),
    dividaId: texto('divida: accountId de `dividas`'),
    efeito: { type: 'string', enum: Object.keys(EFEITOS), description: 'divida: amortizar reduzindo prazo ou parcela, ou quitar' },
    novaParcela: numero('divida com reduzir_parcela: parcela informada pelo credor, em reais; não vale nos outros efeitos'),
    validaAte: data('divida com quitar: validade da cotação; obrigatória ao quitar e não vale nos outros efeitos'),
  },
  required: ['tipo'],
  additionalProperties: false,
  allOf: Object.keys(CAMPOS).map(tipo => {
    // `then` é a palavra do JSON Schema; não é um objeto "thenable".
    // oxlint-disable-next-line unicorn/no-thenable
    return { if: { properties: { tipo: { const: tipo } }, required: ['tipo'] }, then: regrasDoTipo(tipo) };
  }),
  examples: EXEMPLOS,
};

const recusa = (rotulo, mensagem) => C.toolError(`invalid_arguments: ${rotulo}: ${mensagem}`);
const semAlvo = (rotulo, mensagem) => C.toolError(`invalid_target: ${rotulo}: ${mensagem}`);
const indisponivel = (rotulo, mensagem) => C.toolError(`unavailable: ${rotulo}: ${mensagem}`);
const ymDe = iso => Number(iso.slice(0, 4)) * 100 + Number(iso.slice(5, 7));

/** Reais positivos → centavos. @param {number} valor @param {string} campo @param {string} rotulo */
function centavos(valor, campo, rotulo) {
  const cents = Math.round(valor * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) throw recusa(rotulo, `${campo} deve ser um valor positivo em reais`);
  return cents;
}

/** Data que existe no calendário. @param {string} iso @param {string} campo @param {string} rotulo */
function dataReal(iso, campo, rotulo) {
  if (dates.isoDate(dates.parseIso(iso)) !== iso) throw recusa(rotulo, `${campo} deve ser uma data real`);
  return iso;
}

/** @param {string} iso @param {string} campo @param {{rotulo: string, hoje: string}} ctx */
function dataFutura(iso, campo, ctx) {
  if (dataReal(iso, campo, ctx.rotulo) < ctx.hoje) throw recusa(ctx.rotulo, `${campo} não pode ser anterior a hoje`);
  return iso;
}

/** Banco (ou cartão) da leitura por conta. @param {any} entrada @param {any} ctx @param {boolean} aceitaCartao */
function conta(entrada, ctx, aceitaCartao) {
  if (entrada.contaId === undefined) return null;
  const cash = ctx.projecao.accountCash;
  if (!cash) throw indisponivel(ctx.rotulo, 'leitura por conta indisponível; repita sem contaId');
  const found = cash.accounts.find(item => item.id === entrada.contaId
    && (item.tipo === 'caixa' || (aceitaCartao && item.tipo === 'cartao')));
  if (!found) throw semAlvo(ctx.rotulo, `contaId não é ${aceitaCartao ? 'banco nem cartão' : 'banco'} da Projeção; use listar_contas`);
  return found.id;
}

/** A ocorrência dos próximos 60 dias que a operação muda. @param {any} entrada @param {any} ctx */
function ocorrencia(entrada, ctx) {
  const chave = `${entrada.agendamentoId}@${entrada.vencimento}`;
  const alvo = Cenario.schedulableEvents(ctx.projecao).find(item => Cenario.eventKey(item) === chave);
  if (alvo) return alvo;
  if (ctx.projecao.projecaoIndisponivel) throw indisponivel(ctx.rotulo, 'agendamentos dos próximos 60 dias não puderam ser lidos');
  throw semAlvo(ctx.rotulo, 'ocorrência não encontrada nos próximos 60 dias da Projeção; use id e dueDate de agendamentos');
}

/** Data e valor novos da ocorrência. @param {any} entrada @param {any} alvo @param {any} ctx */
function mudanca(entrada, alvo, ctx) {
  const mexe = entrada.novaData !== undefined || entrada.novoValor !== undefined;
  if (entrada.pular) {
    if (mexe) throw recusa(ctx.rotulo, 'pular não combina com novaData ou novoValor');
    return { skip: true };
  }
  if (!mexe) throw recusa(ctx.rotulo, 'informe novaData, novoValor ou pular');
  const date = entrada.novaData === undefined ? alvo.date : dataFutura(entrada.novaData, 'novaData', ctx);
  const cents = entrada.novoValor === undefined ? Math.abs(alvo.amount) : centavos(entrada.novoValor, 'novoValor', ctx.rotulo);
  const amount = alvo.amount < 0 ? -cents : cents;
  if (date === alvo.date && amount === alvo.amount) throw recusa(ctx.rotulo, 'a ocorrência já tem essa data e esse valor');
  return { date, amount };
}

function opAgendamento(entrada, ctx) {
  const alvo = ocorrencia(entrada, ctx);
  return { type: 'event', scheduleId: alvo.id, originalDueDate: alvo.originalDueDate || alvo.date, name: alvo.name,
    baseDate: entrada.dataBase ?? alvo.date,
    baseAmount: entrada.valorBase === undefined ? alvo.amount : Math.round(entrada.valorBase * 100),
    ...mudanca(entrada, alvo, ctx) };
}

function opCategoria(entrada, ctx) {
  const categorias = (ctx.projecao.buckets || []).flatMap(bucket => bucket.groups).flatMap(group => group.cats);
  const alvo = categorias.find(item => item.id === entrada.categoriaId);
  if (!alvo) throw semAlvo(ctx.rotulo, 'categoriaId não está entre as despesas da Projeção; use listar_categorias');
  const percentual = entrada.modo === 'percentual';
  const value = percentual ? entrada.valor : Math.round(entrada.valor * 100);
  if (!value) throw recusa(ctx.rotulo, 'valor não pode ser zero');
  if (percentual && value < -100) throw recusa(ctx.rotulo, 'o corte não passa de 100 por cento');
  const meses = (ctx.projecao.months || []).map(month => month.ym);
  const fromYm = entrada.de ? ymDe(entrada.de) : meses[0];
  const toYm = entrada.ate ? ymDe(entrada.ate) : meses[meses.length - 1];
  if (toYm < fromYm) throw recusa(ctx.rotulo, 'ate não pode ser anterior a de');
  return { type: 'category', catId: alvo.id, name: alvo.cat, mode: percentual ? 'percent' : 'amount', value, fromYm, toYm };
}

function opAvulso(entrada, ctx) {
  const entradaDeDinheiro = entrada.direcao === 'entrada';
  const aceitas = entradaDeDinheiro ? ctx.projecao.incomeSources || [] : Cenario.expenseCategories(ctx.projecao);
  if (!aceitas.some(item => item.id === entrada.categoriaId)) {
    throw semAlvo(ctx.rotulo, `categoriaId não é categoria de ${entradaDeDinheiro ? 'receita' : 'despesa'} da Projeção; use listar_categorias`);
  }
  const name = entrada.nome.trim();
  if (!name) throw recusa(ctx.rotulo, 'nome não pode ser vazio');
  const total = centavos(entrada.valor, 'valor', ctx.rotulo);
  const count = entrada.parcelas ?? 1;
  if (count > total) throw recusa(ctx.rotulo, 'parcelas demais para o valor: cada uma precisa de ao menos um centavo');
  return { type: 'extra', name, total, direction: entradaDeDinheiro ? 'in' : 'out', count,
    date: dataFutura(entrada.data, 'data', ctx), catId: entrada.categoriaId,
    accountId: conta(entrada, ctx, !entradaDeDinheiro) };
}

/** A prestação apontada à mão só vale quando o app não identificou a da dívida. */
function prestacaoApontada(entrada, divida, ctx) {
  if (entrada.agendamentoId === undefined) return {};
  if (divida.scheduleId || divida.payroll) throw recusa(ctx.rotulo, 'agendamentoId só vale para dívida sem prestação identificada e fora do holerite');
  const saidas = Cenario.schedulableEvents(ctx.projecao).filter(item => item.amount < 0);
  if (!saidas.some(item => item.id === entrada.agendamentoId)) {
    throw semAlvo(ctx.rotulo, 'agendamentoId não é uma saída agendada dos próximos 60 dias; use agendamentos');
  }
  return { scheduleId: entrada.agendamentoId };
}

/** Parcela do credor e validade da cotação, cada uma no efeito dela. */
function condicoes(entrada, ctx) {
  if (entrada.novaParcela !== undefined && entrada.efeito !== 'reduzir_parcela') throw recusa(ctx.rotulo, 'novaParcela só vale com reduzir_parcela');
  if (entrada.efeito !== 'quitar') {
    if (entrada.validaAte !== undefined) throw recusa(ctx.rotulo, 'validaAte só vale com quitar');
    return entrada.novaParcela === undefined ? {} : { installment: centavos(entrada.novaParcela, 'novaParcela', ctx.rotulo) };
  }
  if (entrada.validaAte === undefined) throw recusa(ctx.rotulo, 'validaAte é obrigatório para quitar');
  return { validUntil: dataReal(entrada.validaAte, 'validaAte', ctx.rotulo) };
}

function opDivida(entrada, ctx) {
  if (!ctx.projecao.debts) throw indisponivel(ctx.rotulo, 'as dívidas não puderam ser lidas');
  const divida = ctx.projecao.debts.find(item => item.id === entrada.dividaId);
  if (!divida) throw semAlvo(ctx.rotulo, 'dividaId não é uma dívida aberta; use o accountId de dividas');
  const amount = centavos(entrada.valor, 'valor', ctx.rotulo);
  if (entrada.efeito !== 'quitar' && amount >= divida.balance) throw recusa(ctx.rotulo, 'o valor cobre o saldo devedor; use efeito quitar');
  return { type: 'debt', debtId: divida.id, name: divida.name, amount, effect: EFEITOS[entrada.efeito],
    date: dataFutura(entrada.data, 'data', ctx), accountId: conta(entrada, ctx, false),
    ...prestacaoApontada(entrada, divida, ctx), ...condicoes(entrada, ctx) };
}

const TRADUTORES = { agendamento: opAgendamento, categoria: opCategoria, avulso: opAvulso, divida: opDivida };

/** Campos do tipo conferidos; `null` conta como omitido. */
function camposDoTipo(bruta, rotulo) {
  const entrada = Object.fromEntries(Object.entries(bruta).filter(([, value]) => value !== null));
  const [obrigatorios, opcionais] = CAMPOS[entrada.tipo];
  const estranho = Object.keys(entrada).find(key => key !== 'tipo' && !obrigatorios.includes(key) && !opcionais.includes(key));
  if (estranho) throw recusa(rotulo, `${estranho} não vale para o tipo ${entrada.tipo}`);
  const falta = obrigatorios.find(key => entrada[key] === undefined);
  if (falta) throw recusa(rotulo, `${falta} é obrigatório`);
  return entrada;
}

/** Uma mudança por ocorrência e uma operação por dívida, como no painel da Projeção. */
function semRepeticao(ops) {
  const vistas = new Set();
  ops.forEach((op, i) => {
    const alvo = op.type === 'event' ? `${op.scheduleId}@${op.originalDueDate}` : op.type === 'debt' ? op.debtId : null;
    if (!alvo) return;
    const chave = `${op.type}:${alvo}`;
    if (vistas.has(chave)) throw recusa(`operacoes[${i}]`, 'só uma operação por ocorrência ou dívida');
    vistas.add(chave);
  });
}

/** Operações da ferramenta → operações do `CenarioModel`, na mesma ordem.
 * @param {any[]} entradas @param {any} projecao payload da Projeção @param {string} hoje */
function traduzir(entradas, projecao, hoje) {
  const ops = entradas.map((bruta, i) => {
    const rotulo = `operacoes[${i}]`;
    const entrada = camposDoTipo(bruta, rotulo);
    return { id: `sim${i + 1}`, ...TRADUTORES[entrada.tipo](entrada, { projecao, hoje, rotulo }) };
  });
  semRepeticao(ops);
  return ops;
}

/** Tipo do `CenarioModel` → tipo publicado. */
const TIPOS = Object.freeze({ event: 'agendamento', category: 'categoria', extra: 'avulso', debt: 'divida' });

const REVER = Object.freeze({
  event: 'rever: a ocorrência mudou desde a consulta; leia agendamentos de novo',
  category: 'a categoria vem de agendamento ou é aporte e não se ajusta: mude o agendamento',
  extra: 'rever: o alvo mudou desde a consulta',
  debt: 'rever: o alvo mudou desde a consulta',
});

const PARCIAL = Object.freeze({
  payroll: 'consignado: só o desembolso é simulado; a parcela segue pelo holerite',
  'no-schedule': 'prestação não identificada: só o desembolso é simulado (informe agendamentoId)',
  'no-occurrence': 'sem ocorrência da prestação depois do pagamento: só o desembolso é simulado',
  'not-computable': 'contrato incompleto: só o desembolso é simulado',
  'edited-before': 'prestação anterior ao pagamento mudada nesta simulação: só o desembolso é simulado',
});

/** Compra, entrada ou pagamento que cai inteiro depois do que a Projeção mostra. */
function alemDoHorizonte(op, projecao) {
  if (op.type !== 'extra' && op.type !== 'debt') return false;
  const months = projecao.months || [];
  const ultimo = months.length ? months[months.length - 1].ym : 0;
  return ymDe(op.date) > ultimo && op.date > (projecao.projecaoFim || '9999-12-31');
}

/** Por que a operação não entrou, ou `null` quando entrou. */
function naoAplicada(result, projecao) {
  const { op } = result;
  if (result.stale) return REVER[op.type];
  if (result.expired) return 'a cotação de quitação vence antes da data do pagamento';
  if (op.type === 'category' && !result.months) return 'nenhum mês do intervalo está no horizonte da Projeção';
  return alemDoHorizonte(op, projecao) ? 'a data é posterior ao horizonte da Projeção' : null;
}

/** @type {Array<[(result: any) => any, string]>} */
const OBSERVACOES = [
  [result => result.outsideWindow, 'efeito fora dos 60 dias não aparece na janela diária'],
  [result => result.billUndated, 'cartão sem data de fatura conhecida: não entra na janela de 60 dias'],
  [result => result.billOutside, 'a fatura do ciclo vence depois dos 60 dias'],
  [result => result.beyondMonths, 'parte do efeito cai depois do horizonte mensal'],
  [result => result.internal, 'dívida em conta do orçamento: pagar é transferência interna e não muda o caixa'],
  [result => result.indexed && result.plan, 'contrato com correção monetária: parcelas e juros são estimativa sem a correção'],
];

/** O plano das prestações de uma amortização, em reais; `null` quando não há. */
function plano(result) {
  if (!result.plan || result.partial) return null;
  const { base, next, interestSaved } = result.plan;
  return { prazoAntes: base.length, prazoDepois: next.length, parcelaAntes: C.reais(base[0]),
    parcelaDepois: C.reais(next[0]), jurosEconomizados: C.reais(interestSaved) };
}

/** Quanto a operação de categoria moveu na base pedida. */
function ajusteDaCategoria(result, base) {
  if (base === 'orcado') return { valorAplicado: C.reais(result.appliedBudget) };
  return { valorPedido: C.reais(result.requested), valorAplicado: C.reais(result.applied) };
}

/** Resultado do `CenarioModel` na linha pública da operação.
 * @param {any} result @param {number} i @param {{projecao: any, base: string}} ctx */
function relatar(result, i, { projecao, base }) {
  const { op } = result;
  const fora = naoAplicada(result, projecao);
  const linha = { operacao: i + 1, tipo: TIPOS[op.type],
    aplicada: !fora, motivo: fora ?? (PARCIAL[result.partial] || null), observacoes: [] };
  if (fora) return linha;
  linha.observacoes = OBSERVACOES.filter(([vale]) => vale(result)).map(([, frase]) => frase);
  if (op.type === 'debt') return { ...linha, desembolso: C.reais(op.amount), plano: plano(result) };
  if (op.type !== 'category') return linha;
  if (base === 'projetado' && result.applied !== result.requested) linha.observacoes.push('o corte parou no que já é fato');
  return { ...linha, ...ajusteDaCategoria(result, base) };
}

module.exports = { MAX_OPERACOES, CAMPOS, VARIANTES, OPERACAO, traduzir, relatar };
