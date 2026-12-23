'use strict';
// @ts-check

const { toolError } = require('./ferramentas/comum.js');
const { pct } = require('./mcp-desvios.js');

/** @type {import('./ferramentas/cursor.js').Order} */
const ORDER = [['data', 'desc'], ['lancamentoId', 'asc']];
const LIMITE_EVIDENCIAS = 25;

/** @param {any} args */
function categoriaDasEvidencias(args) {
  if (args.incluirEvidencias !== true) {
    if (args.limiteEvidencias != null || args.cursorEvidencias != null) {
      throw toolError('invalid_arguments: a paginação de evidências exige incluirEvidencias=true');
    }
    return null;
  }
  if (!args.categoria?.trim() || (args.agrupar ?? 'categoria') !== 'categoria') {
    throw toolError('invalid_arguments: evidências exigem o id em categoria e agrupamento por categoria');
  }
  return args.categoria;
}

/** @param {any} row @param {number|null} realizado */
function publicarLancamento(row, realizado) {
  const { lancamentoId, paiId, data, contaId, conta, contribuicaoCentavos } = row;
  const agenda = row.agenda ?? row.agendaPai;
  return { lancamentoId, paiId: paiId || null, data, contaId, conta, contribuicaoCentavos,
    participacaoGastoPct: pct(contribuicaoCentavos, realizado),
    favorecido: row.favorecidoId ? { id: row.favorecidoId, nome: row.favorecido || null } : null,
    origem: row.importado ? 'importado' : agenda ? 'vinculado_agendamento' : 'desconhecida',
    agendamento: agenda ? { id: agenda, lancamentoId: row.agenda ? lancamentoId : row.paiVerificadoId } : null };
}

/** @param {string} lancamentoId @param {() => any} consultar
 * @param {(leitura: any) => string|undefined} idDaReferencia */
async function lerReferencia(lancamentoId, consultar, idDaReferencia) {
  let leitura;
  try { leitura = await consultar(); } catch { /* Fonte opcional. */ }
  if (leitura?.estado !== 'ok') {
    return { cobertura: 'indisponivel', motivo: leitura?.motivo ?? 'fonte_indisponivel', referencia: null };
  }
  const id = idDaReferencia(leitura);
  return { cobertura: leitura.parcial ? 'parcial' : 'disponivel',
    motivo: leitura.motivo ?? (id ? null : 'sem_referencia_registrada'),
    referencia: id ? { id, lancamentoId } : null };
}

/** @param {any} sources @param {any} row @param {string|null} paiId @param {Map<string, Promise<any>>} cache */
async function enriquecer(sources, row, paiId, cache) {
  const ler = (/** @type {string} */ id) => {
    if (!cache.has(id)) {
      cache.set(id, Promise.all([
        lerReferencia(id, () => sources.alteracoesRazao({ lancamentoId: id, entidade: 'lancamento', estados: ['committed'] }),
          leitura => leitura.eventos?.findLast(evento => evento.entidadeId === id)?.id),
        lerReferencia(id, () => sources.automacaoTrace({ lancamentoId: id }),
          leitura => leitura.execucoes?.find(execucao => execucao.transactionId === id)?.id),
      ]));
    }
    return cache.get(id);
  };
  const [auditoria, automacao] = await ler(row.lancamentoId);
  if (!paiId || (auditoria.referencia && automacao.referencia)) return { ...row, auditoria, automacao };
  const [auditoriaPai, automacaoPai] = await ler(paiId);
  return { ...row, auditoria: auditoria.referencia || !auditoriaPai.referencia ? auditoria : auditoriaPai,
    automacao: automacao.referencia || !automacaoPai.referencia ? automacao : automacaoPai };
}

/** @param {any} sources @param {any} args @param {any} scope @param {any} category @param {any[]|null} lancamentos
 * @param {ReturnType<import('./ferramentas/cursor.js').createPager>} paginate */
async function detalharEvidencias(sources, args, scope, category, lancamentos, paginate) {
  const realizadoCentavos = category?.realizado ?? null;
  const motivo = !category ? 'categoria_fora_do_resultado' : realizadoCentavos === null ? 'realizado_indisponivel'
    : !lancamentos ? 'fonte_indisponivel' : null;
  const fatos = motivo ? [] : lancamentos;
  const somaCentavos = motivo ? null : fatos.reduce((total, row) => total + row.contribuicaoCentavos, 0);
  const residualCentavos = somaCentavos === null ? null : realizadoCentavos - somaCentavos;
  const motivoParcial = fatos.some(row => row.valorIndisponivel) ? 'valor_lancamento_indisponivel'
    : residualCentavos ? 'divergencia_com_realizado' : null;
  const pais = new Map(fatos.map(row => [row.lancamentoId, row.paiVerificadoId]));
  const size = args.limiteEvidencias ?? LIMITE_EVIDENCIAS;
  const page = paginate({ rows: fatos.map(row => publicarLancamento(row, realizadoCentavos)), size,
    order: ORDER, cursor: args.cursorEvidencias, scope: { contract: 'analise_desvios_orcamentarios:evidencias',
      budgetId: sources.budgetId(), filters: { ...scope, categoria: args.categoria, size } } });
  const cache = new Map();
  const rows = await Promise.all(page.rows.map(row => enriquecer(sources, row, pais.get(row.lancamentoId), cache)));
  return { ...page, rows, categoriaId: args.categoria, finalidade: 'composicao_do_realizado',
    cobertura: motivo ? 'indisponivel' : motivoParcial ? 'parcial' : 'completa',
    motivo: motivo ?? motivoParcial,
    totalLancamentos: motivo ? null : fatos.length,
    reconciliacao: { realizadoCentavos, somaCentavos, residualCentavos } };
}

module.exports = { categoriaDasEvidencias, detalharEvidencias, LIMITE_EVIDENCIAS };
