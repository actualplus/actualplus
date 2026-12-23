'use strict';
// @ts-check
// Ferramenta MCP `auditoria_fechamento` (somente leitura): a fotografia do mês fechado contra
// o razão atual, pelo mesmo perímetro. Mês sem fotografia, aberto ou com fonte indisponível
// responde `unavailable`, nunca zero. Centavos até a borda.

const T = require('./ferramentas/comum.js');
const { createPager, SIGNED_CURSOR } = require('./ferramentas/cursor.js');
const { comparar, diferencaDe, porCategoria } = require('../actual/fechamento-mes-comparacao.js');
const { totaisDe, impressaoDigital } = require('../actual/fechamento-mes.js');

const NAME = 'auditoria_fechamento';
/** @type {import('./ferramentas/cursor.js').Order} */
const ORDER = [['lancamentoId', 'asc']];

const INPUT = { type: 'object', additionalProperties: false, required: ['mes'], properties: {
  mes: { ...T.MONTH, description: 'YYYY-MM do mês fechado' },
  incluirAlteracoes: { type: 'boolean',
    description: 'true devolve também os lançamentos alterados, paginados; padrão false' },
  cursor: SIGNED_CURSOR,
} };

const indisponivel = (mes, motivo) =>
  ({ mes, status: 'unavailable', motivo, excludes: [...T.TRANSACTION_EXCLUDES] });

const reaisDe = totais => Object.fromEntries(
  Object.entries(totais).map(([nome, valor]) => [nome, T.reais(valor)]));

const subtrair = (a, b) => ({ receita: a.receita - b.receita, despesa: a.despesa - b.despesa,
  saldo: a.saldo - b.saldo });

/** Lançamento de um dos lados; o valor sai com o sinal do seu tipo (despesa positiva). */
function lado(linha) {
  if (!linha) return null;
  const tipo = linha.tipo ?? null;
  const data = String(linha.data);
  return { data: `${data.slice(0, 4)}-${data.slice(4, 6)}-${data.slice(6)}`,
    contaId: linha.contaId, categoriaId: linha.categoriaId, grupoId: linha.grupoId, tipo,
    valor: T.reais(tipo === 'despesa' ? -linha.valor : linha.valor) };
}

/** Fora do perímetro não há tipo: o valor mantém o do lado fotografado. */
const ladoAtual = item => lado(item.depois && (item.noAtual
  ?? { ...item.depois, tipo: item.antes?.tipo }));

const linhaPublicada = item => ({
  lancamentoId: item.id, tipos: item.tipos, atribuida: item.atribuida,
  antes: lado(item.antes), depois: ladoAtual(item),
  eventos: item.eventos.map(({ id, seq, operacao, ator, criadoEm }) =>
    ({ id, seq, operacao, ator, criadoEm })),
});

/** Trilha confirmada desde a captura; falha de leitura vira cobertura indisponível. */
async function lerTrilha(sources, capturadoEm) {
  try {
    return await sources.alteracoesRazao(
      { entidade: 'lancamento', desde: capturadoEm, estados: ['committed'] });
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', eventos: [] };
  }
}

const coberturaDaTrilha = leitura => ({
  estado: leitura.estado !== 'ok' ? 'unavailable' : leitura.parcial ? 'partial' : 'ok',
  ...(leitura.motivo ? { motivo: leitura.motivo } : {}),
  inicioCaptura: leitura.inicioCaptura ?? null,
});

/** @param {boolean} coberta @param {any[]} alteracoes */
function veredito(coberta, alteracoes) {
  if (alteracoes.some(item => !item.atribuida)) {
    return { status: 'partial', motivo: 'diferenca_sem_evento' };
  }
  if (!coberta) return { status: 'partial', motivo: 'trilha_incompleta' };
  return { status: alteracoes.length ? 'changed' : 'unchanged', motivo: null };
}

/** O corpo da comparação, sem a página de lançamentos. */
function relatorio({ foto, razao, alteracoes, trilha }) {
  const { cabecalho } = foto;
  const { linhas: atuais, configuracao, categorias: nomes } = razao;
  const total = diferencaDe(alteracoes);
  const atribuida = diferencaDe(alteracoes.filter(item => item.atribuida));
  const coberturaTrilha = coberturaDaTrilha(trilha);
  return {
    ...veredito(coberturaTrilha.estado === 'ok', alteracoes),
    fotografia: { capturadaEm: cabecalho.capturadoEm, dataCorte: cabecalho.dataCorte,
      origem: cabecalho.origem, versaoFormato: cabecalho.versaoFormato,
      impressaoDigital: cabecalho.impressao,
      totais: reaisDe({ receita: cabecalho.receita, despesa: cabecalho.despesa }) },
    atual: { impressaoDigital: impressaoDigital(atuais, configuracao), totais: reaisDe(totaisDe(atuais)) },
    diferenca: reaisDe(total),
    porCategoria: porCategoria(alteracoes).map(item => ({ categoriaId: item.categoriaId,
      categoria: nomes.get(item.categoriaId) ?? null, grupoId: item.grupoId,
      receita: T.reais(item.receita), despesa: T.reais(item.despesa) })),
    atribuida: reaisDe(atribuida),
    naoAtribuida: reaisDe(subtrair(total, atribuida)),
    coberturaAtribuicao: { trilha: coberturaTrilha, lancamentos: { alterados: alteracoes.length,
      explicados: alteracoes.filter(item => item.atribuida).length } },
    excludes: [...T.TRANSACTION_EXCLUDES],
  };
}

/** Fotografia e razão atual; o motivo quando um deles não pode ser lido. */
async function lerFontes(sources, mes) {
  try {
    const leitura = await sources.fechamentoFoto(mes);
    if (leitura.estado !== 'ok') return { motivo: leitura.motivo };
    if (!leitura.foto) return { motivo: 'sem_fotografia' };
    const { foto } = leitura;
    return { foto, razao: await sources.fechamentoRazao(mes, foto.linhas.map(l => l.id)) };
  } catch (error) {
    T.keepFailureCode(error);
    return { motivo: 'fonte_indisponivel' };
  }
}

/** `paginate` e `size` entram por parâmetro para os testes do cursor.
 * @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options] */
function createExecutor({ paginate = createPager(), size } = {}) {
  return async function auditoriaFechamento(/** @type {any} */ sources, /** @type {any} */ args) {
    const { mes } = args;
    if (mes >= sources.today().slice(0, 7)) return indisponivel(mes, 'mes_nao_fechado');
    const { motivo, foto, razao } = await lerFontes(sources, mes);
    if (!foto) return indisponivel(mes, motivo);
    const trilha = await lerTrilha(sources, foto.cabecalho.capturadoEm);
    const alteracoes = comparar({ mes, fotografadas: foto.linhas, atuais: razao.linhas,
      estados: razao.estados, favorecidos: razao.favorecidos, eventos: trilha.eventos ?? [],
      configuracao: { foto: foto.configuracao, atual: razao.configuracao } });
    const corpo = { mes, ...relatorio({ foto, razao, alteracoes, trilha }) };
    if (args.incluirAlteracoes !== true) return corpo;
    const page = paginate({ rows: alteracoes.map(linhaPublicada), order: ORDER, size,
      cursor: args.cursor, scope: { contract: NAME, budgetId: sources.budgetId(),
        filters: { mes, fotografia: foto.cabecalho.impressao } } });
    return { ...corpo, ...page };
  };
}

module.exports = { createExecutor, INPUT, NAME };
