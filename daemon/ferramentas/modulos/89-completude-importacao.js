'use strict';
// @ts-check
// Ferramenta MCP `completude_importacao`: leitura somente da trilha da coleta
// Open Finance (`execucoes_coleta`/`itens_coleta`, migrações 010/011), paginada
// pelo cursor assinado de `ferramentas/cursor.js`. Nada aqui grava, migra ou
// cria banco: a conexão do escopo MCP é somente leitura e a fonte aplica o
// orçamento da sessão em toda consulta.

const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const { GATILHOS, ESTADOS, DESFECHOS } = require('../../../actual/execucoes-coleta-store.js');
const C = require('../comum.js');

const NAME = 'completude_importacao';
const GATILHO_NAMES = [...GATILHOS];
const DESFECHO_NAMES = [...DESFECHOS];
const ESTADO_NAMES = [...ESTADOS];
const DESFECHO_CONTADOS = [...DESFECHO_NAMES, 'total'];
/** `iniciada_em` identifica a execução no tempo; `id` desempata e é único. */
/** @type {import('../cursor.js').Order} */
const ORDER = [['iniciadaEm', 'asc'], ['id', 'asc']];

/** Contadores zerados por desfecho. @returns {Record<string, number>} */
const contadoresDeDesfecho = () => Object.fromEntries(DESFECHO_CONTADOS.map(nome => [nome, 0]));

/** Cobertura publicada: `unavailable` com motivo, `partial` quando a janela começa antes. */
function coberturaDe(leitura) {
  const inicioCaptura = leitura?.inicioCaptura ?? null;
  if (leitura?.estado !== 'ok' || inicioCaptura === null) {
    return { fonte: 'coleta', estado: 'unavailable', motivo: leitura?.motivo ?? 'fonte_indisponivel',
      inicioCaptura };
  }
  return { fonte: 'coleta', estado: leitura.parcial ? 'partial' : 'ok', inicioCaptura };
}

/** Leitura da fonte; falha de conexão ou tabela ausente vira cobertura indisponível, nunca vazio. */
async function lerCompletude(sources, query) {
  try {
    return await sources.completudeImportacao(query);
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', inicioCaptura: null,
      parcial: false, execucoes: [] };
  }
}

/**
 * Resumo do conjunto filtrado (antes da página): por desfecho dos itens, por
 * conta e por estado das execuções. Coleta vazia (`empty`) e falha (`failed`)
 * têm contadores próprios: uma nunca vira a outra.
 * @param {{execucoes?: any[]}|null|undefined} leitura
 */
function resumoDe(leitura) {
  const porDesfecho = contadoresDeDesfecho();
  const execucoes = Object.fromEntries([...ESTADO_NAMES, 'total'].map(nome => [nome, 0]));
  /** @type {Map<string|null, Record<string, any>>} */
  const contas = new Map();
  for (const execucao of leitura?.execucoes ?? []) {
    execucoes[execucao.estado] = (execucoes[execucao.estado] ?? 0) + 1;
    execucoes.total += 1;
    for (const item of execucao.itens ?? []) {
      porDesfecho[item.desfecho] = (porDesfecho[item.desfecho] ?? 0) + 1;
      porDesfecho.total += 1;
      const contaId = item.contaId ?? null;
      const contagem = contas.get(contaId) ?? { contaId, ...contadoresDeDesfecho() };
      contagem[item.desfecho] += 1;
      contagem.total += 1;
      contas.set(contaId, contagem);
    }
  }
  const porConta = [...contas.values()].sort((a, b) =>
    String(a.contaId ?? '').localeCompare(String(b.contaId ?? '')));
  return { porDesfecho, porConta, execucoes };
}

/**
 * Executor da ferramenta. `paginate` e `size` entram por parâmetro para os testes
 * do cursor exercitarem prazo e página pequena sem outro caminho de produção.
 * @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options]
 */
function createExecutor({ paginate = createPager(), size } = {}) {
  return async function completudeImportacao(sources, args = {}) {
    const { de, ate } = C.validarPeriodo(args);
    const somenteProblemas = args.somenteProblemas === true;
    const filtros = { de: de ?? null, ate: ate ?? null, contaId: args.contaId ?? null,
      gatilho: args.gatilho ?? null, desfecho: args.desfecho ?? null, somenteProblemas };
    const leitura = await lerCompletude(sources, { ...C.limitesPeriodo({ de, ate }),
      contaId: args.contaId, gatilho: args.gatilho, desfecho: args.desfecho, somenteProblemas });
    const page = paginate({ rows: leitura.execucoes ?? [], order: ORDER, size,
      cursor: args.cursor,
      scope: { contract: NAME, budgetId: sources.budgetId(), filters: filtros } });
    return { cobertura: coberturaDe(leitura), resumo: resumoDe(leitura), ...page };
  };
}

const definicoes = [
  { name: NAME, title: 'Completude da importação',
    description: 'Execuções e itens da coleta Open Finance a partir do início da captura. Cada execução'
      + ' traz id, gatilho (tick, manual, conta ou extrato), iniciadaEm, terminadaEm, estado (running, ok,'
      + ' partial ou failed), itensNaoRegistrados, motivoIncompleto e os totais gravados (totalItens,'
      + ' totalOk, totalEmpty, totalPartial, totalFailed, totalSkipped, recebidos, importados, fundidos,'
      + ' ignorados). Cada item traz itemId, contaId, janelaDe, janelaAte, paginas, completo, recebidos,'
      + ' importados, fundidos, ignorados, desfecho (ok, empty, partial, failed ou skipped), erroCodigo,'
      + ' erroMensagem e criadoEm; erroMensagem já vem sanitizada e pode ser null. resumo conta os itens do'
      + ' conjunto filtrado por desfecho e por conta, e as execuções por estado; coleta vazia (empty) e'
      + ' falha (failed) ficam em contadores separados. de/ate (YYYY-MM-DD) delimitam a janela de'
      + ' iniciadaEm; contaId, gatilho e desfecho filtram, e somenteProblemas deixa só execuções partial ou'
      + ' failed. cobertura informa o início da captura da fonte coleta: unavailable quando nunca houve'
      + ' execução (motivo diz qual caso), partial quando a janela só começa antes dele, e ok quando está'
      + ' inteira. Pagina com nextCursor.',
    inputSchema: { type: 'object', properties: {
      de: { ...C.DATE, description: 'YYYY-MM-DD inicial da janela (inclusive)' },
      ate: { ...C.DATE, description: 'YYYY-MM-DD final da janela (inclusive)' },
      contaId: { type: 'string', maxLength: 64, description: 'id da conta coletada; padrão: todas' },
      gatilho: { type: 'string', enum: GATILHO_NAMES,
        description: 'tick, manual, conta ou extrato; padrão: todos' },
      desfecho: { type: 'string', enum: DESFECHO_NAMES,
        description: 'ok, empty, partial, failed ou skipped; padrão: todos' },
      somenteProblemas: { type: 'boolean',
        description: 'true deixa só execuções partial ou failed; padrão false' },
      cursor: SIGNED_CURSOR,
    }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({
      cobertura: { type: 'object', properties: { fonte: { type: 'string' },
        estado: { type: 'string' }, motivo: { type: 'string' },
        inicioCaptura: { type: ['string', 'null'] } } },
      resumo: { type: 'object', properties: {
        porDesfecho: { type: 'object' },
        porConta: { type: 'array', items: { type: 'object' } },
        execucoes: { type: 'object' } } },
      ...C.PAGED }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: {} },
  createExecutor,
};
