'use strict';
// @ts-check
// Ferramenta MCP `alteracoes_lancamentos`: leitura somente da trilha de auditoria do razão
// (`eventos_razao`/`cobertura_captura`, migração 009), paginada pelo cursor assinado de
// `ferramentas/cursor.js`. Nada aqui grava, migra ou cria banco: a conexão do escopo MCP é
// somente leitura e o store aplica o orçamento da sessão em toda consulta.

const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const { OPERACOES, ATORES } = require('../../../actual/eventos-razao-store.js');
const C = require('../comum.js');

const NAME = 'alteracoes_lancamentos';
const ENTIDADE = 'lancamento';
const OPERATION_NAMES = [...OPERACOES];
const ACTOR_NAMES = [...ATORES];
const ESTADOS_NAO_CONFIRMADOS = ['committed', 'intent', 'failed'];
/** `seq` é único por banco: a ordem não depende do relógio nem do id. */
/** @type {import('../cursor.js').Order} */
const ORDER = [['seq', 'asc']];

/** Dinheiro no razão está em centavos; `amount` vira reais em qualquer profundidade. */
function emReais(value, key = '') {
  if (Array.isArray(value)) return value.map(item => emReais(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([campo, item]) => [campo, emReais(item, campo)]));
  }
  return key === 'amount' && typeof value === 'number' ? C.reais(value) : value;
}

/** Linha publicada: campo ausente no antes/depois continua ausente; null continua null. */
function item(evento) {
  return {
    seq: evento.seq, id: evento.id, operacao: evento.operacao, estado: evento.estado,
    lancamentoId: evento.entidadeId ?? null, contaId: evento.contaId ?? null,
    camposAlterados: evento.camposAlterados, antes: emReais(evento.antes), depois: emReais(evento.depois),
    antesDesconhecido: evento.antesDesconhecido === true, ator: evento.ator,
    proveniencia: evento.proveniencia ?? null, criadoEm: evento.criadoEm,
    confirmadoEm: evento.confirmadoEm ?? null,
  };
}

/** Cobertura publicada: motivo próprio quando a janela antecede a retenção. */
function coberturaDe(leitura) {
  const inicioCaptura = leitura?.inicioCaptura ?? null;
  const retencaoInicio = leitura?.retencaoInicio ?? null;
  if (leitura?.estado !== 'ok' || inicioCaptura === null) {
    return { fonte: 'razao', estado: 'unavailable', motivo: leitura?.motivo ?? 'fonte_indisponivel',
      inicioCaptura, retencaoInicio };
  }
  return {
    fonte: 'razao', estado: leitura.parcial ? 'partial' : 'ok', inicioCaptura, retencaoInicio,
    ...(leitura.parcial && leitura.motivo ? { motivo: leitura.motivo } : {}),
  };
}

/** Leitura da fonte; falha de conexão ou tabela ausente vira cobertura indisponível, nunca vazio. */
async function lerTrilha(sources, query) {
  try {
    return await sources.alteracoesRazao(query);
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', inicioCaptura: null,
      retencaoInicio: null, parcial: false, eventos: [] };
  }
}

/**
 * Executor da ferramenta. `paginate` e `size` entram por parâmetro para os testes do cursor
 * exercitarem prazo e página pequena sem outro caminho de produção.
 * @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options]
 */
function createExecutor({ paginate = createPager(), size } = {}) {
  return async function alteracoesLancamentos(sources, args = {}) {
    const { de, ate } = C.validarPeriodo(args);
    const incluirNaoConfirmados = args.incluirNaoConfirmados === true;
    const filtros = { de: de ?? null, ate: ate ?? null, lancamentoId: args.lancamentoId ?? null,
      contaId: args.contaId ?? null, operacao: args.operacao ?? null, ator: args.ator ?? null,
      incluirNaoConfirmados };
    const leitura = await lerTrilha(sources, { entidade: ENTIDADE, ...C.limitesPeriodo({ de, ate }),
      lancamentoId: args.lancamentoId, contaId: args.contaId, operacao: args.operacao, ator: args.ator,
      estados: incluirNaoConfirmados ? ESTADOS_NAO_CONFIRMADOS : ['committed'] });
    const page = paginate({ rows: (leitura.eventos ?? []).map(item),
      order: ORDER, size, cursor: args.cursor,
      scope: { contract: NAME, budgetId: sources.budgetId(), filters: filtros } });
    return { cobertura: coberturaDe(leitura), ...page };
  };
}

const definicoes = [
  { name: NAME, title: 'Alterações de lançamentos',
    description: 'Alterações do razão registradas a partir do início da captura. Cada linha traz seq,'
      + ' operacao (create, update, delete ou import), estado (committed, intent ou failed), lancamentoId,'
      + ' contaId, camposAlterados, antes e depois (campo ausente continua ausente; null não vira zero),'
      + ' antesDesconhecido, ator, proveniencia, criadoEm e confirmadoEm. de/ate (YYYY-MM-DD) delimitam a'
      + ' janela; lancamentoId, contaId, operacao e ator filtram. Sem incluirNaoConfirmados, só alterações'
      + ' committed; com true, inclui intent e failed. No-op (skipped) nunca aparece. cobertura informa o'
      + ' início da captura e da retenção da fonte razao: unavailable quando a janela pedida é anterior ao'
      + ' início da captura ou ao piso retido (motivo diz qual caso, inclusive fora_da_retencao), partial'
      + ' quando a janela só começa antes, e ok quando está inteira. antes/depois trazem'
      + ' valores do razão (dinheiro em reais) e antesDesconhecido marca o antes que uma importação não pôde'
      + ' copiar. Pagina com nextCursor.',
    inputSchema: { type: 'object', properties: {
      de: { ...C.DATE, description: 'YYYY-MM-DD inicial da janela (inclusive)' },
      ate: { ...C.DATE, description: 'YYYY-MM-DD final da janela (inclusive)' },
      lancamentoId: { type: 'string', maxLength: 64, description: 'id do lançamento; padrão: todos' },
      contaId: { type: 'string', maxLength: 64, description: 'id da conta de destino; padrão: todas' },
      operacao: { type: 'string', enum: OPERATION_NAMES,
        description: 'create, update, delete ou import; padrão: todas' },
      ator: { type: 'string', enum: ACTOR_NAMES,
        description: 'system, import, rule, ai, user ou unknown; padrão: todos' },
      incluirNaoConfirmados: { type: 'boolean',
        description: 'true inclui intent e failed no resultado; padrão false (só committed)' },
      cursor: SIGNED_CURSOR },
    required: [], additionalProperties: false },
    outputSchema: C.objectOut({
      cobertura: { type: 'object', properties: { fonte: { type: 'string' },
        estado: { type: 'string' }, motivo: { type: 'string' },
        inicioCaptura: { type: ['string', 'null'] },
        retencaoInicio: { type: ['string', 'null'] } } },
      ...C.PAGED }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: {} },
  createExecutor,
};
