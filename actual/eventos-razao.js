'use strict';
// @ts-check
// Produtor mínimo da trilha de auditoria do razão. Envolve os métodos mutáveis
// do SDK do Actual (`updateTransaction`, `deleteTransaction`, `addTransactions`
// e `importTransactions`) num único ponto: lê o "antes" quando há lançamento,
// grava a intenção idempotente, chama o SDK e confirma (ou marca falha).
//
// Regra de ouro: auditoria NUNCA altera a mutação do razão. Qualquer erro do
// store é logado de forma sanitizada e o SDK segue exatamente como antes.
//
// Identidade da ocorrência: cada chamada é uma operação nova (id sorteado por
// chamada). A mesma transição repetida (A→B, B→A, A→B) gera eventos distintos
// porque o conteúdo igual não prova retry. Quem quiser reaproveitar o evento de
// uma tentativa anterior passa o MESMO id via `operacaoId`.

const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { warn } = require('../lib/utils.js');
const { eventosRazaoStore } = require('./eventos-razao-store.js');

const INSTRUMENTADO = Symbol.for('actualplus.eventos-razao.instrumentado');
const ENTIDADE = 'lancamento';
const AVISO = '⚠️  Auditoria do razão indisponível nesta alteração; a mutação seguiu normalmente.';

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** JSON determinístico: chaves ordenadas e `undefined` ausente (como JSON.stringify). */
function normalizar(value) {
  if (Array.isArray(value)) return value.map(normalizar);
  if (!isRecord(value)) return value;
  /** @type {Record<string, any>} */
  const ordenado = {};
  for (const chave of Object.keys(value).sort()) {
    if (value[chave] !== undefined) ordenado[chave] = normalizar(value[chave]);
  }
  return ordenado;
}

/** @param {unknown} value @returns {string} */
function hashDe(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('hex');
}

/**
 * Chave determinística da ocorrência. Sem id explícito ela inclui o "antes" e
 * o "depois" (junto do id sorteado por chamada); com `operacaoId` explícito a
 * identidade vem só de dados estáveis da operação — orçamento, operação,
 * entidade e o id —, nunca do estado mutado. Assim um retry depois do sucesso
 * (quando reler o lançamento devolve outro "antes") cai no mesmo evento.
 * `orcamento` entra para os eventos não se misturarem entre orçamentos.
 * @param {{orcamento: string, operacao: string, entidadeId: string|null,
 *   antes: unknown, depois: unknown, execucaoId: string,
 *   identidadeExplicita: boolean}} evento
 */
function chaveDoEvento({ orcamento, operacao, entidadeId, antes, depois, execucaoId, identidadeExplicita }) {
  if (identidadeExplicita) {
    return hashDe([orcamento, operacao, entidadeId ?? null, execucaoId]);
  }
  return hashDe([
    orcamento, operacao, entidadeId ?? null, normalizar(antes ?? null),
    normalizar(depois ?? null), execucaoId,
  ]);
}

/** @param {unknown} item @returns {string|null} */
function idDeImportacao(item) {
  if (!isRecord(item)) return null;
  for (const campo of ['imported_id', 'financial_id']) {
    if (typeof item[campo] === 'string' && item[campo]) return item[campo];
  }
  return null;
}

/**
 * Identidade de um item do lote: conta de destino + operação + id da operação +
 * índice e, sem id explícito, também o id de importação (ou o conteúdo). Com
 * `operacaoId` explícito a chave usa só dados estáveis da operação — repetir o
 * lote depois do sucesso cai no mesmo evento, mesmo que o item tenha sido
 * relido do razão. A conta entra para o mesmo item em duas contas virar dois
 * lançamentos e dois eventos; o índice separa dois itens iguais do mesmo lote.
 * Sem id explícito cada chamada é uma ocorrência nova (id sorteado).
 * @param {{orcamento: string, conta: string|null, operacao: string,
 *   execucaoId: string, item: unknown, indice: number,
 *   identidadeExplicita: boolean}} args
 */
function chaveDoItemLote({ orcamento, conta, operacao, execucaoId, item, indice, identidadeExplicita }) {
  const partes = [orcamento, conta ?? null, operacao, execucaoId, indice];
  if (!identidadeExplicita) {
    partes.push(idDeImportacao(item) ?? hashDe(normalizar(item)));
  }
  return hashDe(partes);
}

/** Campos presentes no patch que mudaram em relação ao antes (presença conta). */
function camposAlterados(antes, depois) {
  if (!isRecord(depois)) return [];
  return Object.keys(depois).filter(campo => {
    if (!isRecord(antes) || !Object.hasOwn(antes, campo)) return true;
    return !isDeepStrictEqual(antes[campo], depois[campo]);
  });
}

/** Id de uma entrada de `added`/`updated`: string no SDK 26.12, objeto por compatibilidade. */
function idDoResultado(entrada) {
  if (typeof entrada === 'string' && entrada) return entrada;
  if (isRecord(entrada) && typeof entrada.id === 'string' && entrada.id) return entrada.id;
  return null;
}

/**
 * O resultado veio no formato da reconciliação (`added`/`updated` como listas de
 * ids)? Listas ausentes ou com entrada sem id não permitem saber o desfecho.
 */
function resultadoInterpretavel(resultado) {
  if (!isRecord(resultado) || !Array.isArray(resultado.added) || !Array.isArray(resultado.updated)) {
    return false;
  }
  return [...resultado.added, ...resultado.updated].every(entrada => idDoResultado(entrada) !== null);
}

/** @param {any} resultado */
function candidatosDaImportacao(resultado) {
  return [
    ...resultado.added.map(entrada => ({
      id: idDoResultado(entrada), operacao: 'create', antesDesconhecido: false, depois: null,
    })),
    ...resultado.updated.map(entrada => ({
      id: idDoResultado(entrada), operacao: 'update', antesDesconhecido: true, depois: null,
    })),
  ];
}

/** @param {any} candidato @param {any} depois @param {unknown} item */
function desfechoDaTransacao(candidato, depois, item) {
  return {
    id: candidato.id, operacao: candidato.operacao,
    antesDesconhecido: candidato.antesDesconhecido, depois,
    camposAlterados: isRecord(item) ? Object.keys(item) : [],
  };
}

/**
 * Alinha o resultado do SDK com os itens enviados. Lê cada lançamento do razão
 * para o "depois" e casa com o item pelo id de importação; sem ele, cai na
 * ordem apenas quando sobra exatamente um desfecho para cada item e nenhum item
 * restante tem id de importação. Item que o resultado válido não citou é no-op
 * (`skipped`). Só um resultado ilegível deixa todos como desconhecido.
 * @param {any} resultado @param {unknown[]} itens
 * @param {(id: string) => any} [lerLancamento]
 * @returns {(null|{id?: string, operacao: string, antesDesconhecido?: boolean,
 *   camposAlterados?: string[], depois?: any})[]}
 */
function desfechosDaImportacao(resultado, itens, lerLancamento) {
  /** @type {(null|any)[]} */
  const desfechos = itens.map(() => null);
  if (!resultadoInterpretavel(resultado)) return desfechos;

  const pendentes = itens.map((item, indice) => ({ item, indice }));
  /** @type {any[]} */
  const restantes = [];
  for (const candidato of candidatosDaImportacao(resultado)) {
    const depois = typeof lerLancamento === 'function' ? lerLancamento(candidato.id) : null;
    const importado = idDeImportacao(depois);
    const posicao = importado
      ? pendentes.findIndex(({ item }) => idDeImportacao(item) === importado)
      : -1;
    if (posicao < 0) { restantes.push({ ...candidato, depois }); continue; }
    const [{ item, indice }] = pendentes.splice(posicao, 1);
    desfechos[indice] = desfechoDaTransacao(candidato, depois, item);
  }

  const porOrdem = restantes.length > 0 && restantes.length === pendentes.length
    && pendentes.every(({ item }) => idDeImportacao(item) === null);
  if (porOrdem) {
    restantes.forEach((candidato, i) => {
      const { item, indice } = pendentes[i];
      desfechos[indice] = desfechoDaTransacao(candidato, candidato.depois, item);
    });
    pendentes.length = 0;
  }

  // O SDK casou e não mutou (linha inalterada ou já conciliada): no-op.
  for (const { indice } of pendentes) desfechos[indice] = { operacao: 'skipped' };
  return desfechos;
}

/**
 * Ids das criações devolvidos pelo SDK, alinhados por índice com os itens
 * enviados. Só casa quando o retorno é uma lista de ids com o mesmo tamanho do
 * lote: um item com subtransações vira pai + filhos e o índice deixa de
 * identificar o item. Fora disso cada posição fica `null` — a criação segue
 * commitada sem vínculo com o lançamento gerado, nunca com um id inventado.
 * @param {unknown} resultado @param {unknown[]} itens
 * @returns {(string|null)[]}
 */
function idsDaCriacao(resultado, itens) {
  if (Array.isArray(resultado) && resultado.length === itens.length
      && resultado.every(id => typeof id === 'string' && id !== '')) {
    return resultado;
  }
  return itens.map(() => null);
}

/**
 * A chamada pediu prévia (não altera o razão)? `dryRun` é a opção pública do
 * SDK; `isPreview` é o nome que ele usa ao encaminhar a importação.
 * @param {unknown} opcoes
 */
function ehPreviaDeImportacao(opcoes) {
  return isRecord(opcoes) && (opcoes.dryRun === true || opcoes.isPreview === true);
}

/** Loga uma única vez por operação sem ecoar conteúdo do lançamento. */
function avisarFalha() { warn(AVISO); }

/**
 * @typedef {{store: any, orcamentoDe: () => string, estaSeco: () => boolean,
 *   proximaOperacao: () => {id: string, explicita: boolean},
 *   lerLancamento: (id: string) => any,
 *   ator: string, proveniencia: string|null}} ContextoAuditoria
 */

/**
 * @param {ContextoAuditoria} ctx @param {any} evento
 * @param {(evento: any, orcamento: string) => string} calcularChave
 * @returns {string|null}
 */
function registrar(ctx, evento, calcularChave) {
  try {
    const orcamentoAtual = ctx.orcamentoDe();
    const chaveIdempotencia = calcularChave(evento, orcamentoAtual);
    ctx.store.registrarIntencao({
      ...evento, orcamento: orcamentoAtual, entidade: ENTIDADE, ator: ctx.ator,
      proveniencia: ctx.proveniencia, chaveIdempotencia,
    });
    return chaveIdempotencia;
  } catch { avisarFalha(); return null; }
}

/** @param {ContextoAuditoria} ctx @param {string|null} chave @param {string|null} [entidadeId] */
function confirmar(ctx, chave, entidadeId = null) {
  if (!chave) return;
  try { ctx.store.confirmar(chave, undefined, entidadeId); } catch { avisarFalha(); }
}

/** @param {ContextoAuditoria} ctx @param {string|null} chave */
function falhar(ctx, chave) {
  if (!chave) return;
  try { ctx.store.marcarFalha(chave); } catch { avisarFalha(); }
}

/**
 * @param {ContextoAuditoria} ctx
 * @param {{operacao: string, entidadeId: string|null, contaId?: string|null,
 *   antes: any, depois: any, chamada: () => Promise<any>}} operacao
 */
async function auditar(ctx, { operacao, entidadeId, contaId = null, antes, depois, chamada }) {
  if (ctx.estaSeco()) return chamada();
  const { id: execucaoId, explicita } = ctx.proximaOperacao();
  const chave = registrar(ctx, {
    entidadeId, contaId, operacao, antes, depois,
    camposAlterados: operacao === 'create' ? Object.keys(depois ?? {}) : camposAlterados(antes, depois),
    execucaoId,
  }, (evento, orcamentoAtual) => chaveDoEvento({
    ...evento, orcamento: orcamentoAtual, identidadeExplicita: explicita,
  }));
  try {
    const resultado = await chamada();
    confirmar(ctx, chave);
    return resultado;
  } catch (erro) {
    falhar(ctx, chave);
    throw erro;
  }
}

/**
 * Fecha o item importado com o desfecho do SDK. `skipped` vira no-op (não é
 * alteração); sem desfecho a intenção é confirmada como está: operação `import`
 * commitada significa "aconteceu, mas o SDK não disse se criou ou fundiu".
 * @param {ContextoAuditoria} ctx @param {string|null} chave
 * @param {null|{id?: string, operacao: string, antesDesconhecido?: boolean,
 *   camposAlterados?: string[], depois?: any}} desfecho
 */
function finalizarImportacao(ctx, chave, desfecho) {
  if (!chave) return;
  try {
    if (!desfecho) { ctx.store.confirmar(chave); return; }
    if (desfecho.operacao === 'skipped') { ctx.store.ignorar(chave); return; }
    const depois = desfecho.depois ?? null;
    ctx.store.finalizar(chave, {
      operacao: desfecho.operacao,
      entidadeId: desfecho.id,
      camposAlterados: desfecho.operacao === 'create' && isRecord(depois)
        ? Object.keys(depois) : (desfecho.camposAlterados ?? []),
      depois,
      antesDesconhecido: desfecho.antesDesconhecido === true,
    });
  } catch { avisarFalha(); }
}

/**
 * @param {ContextoAuditoria} ctx @param {string} operacao
 * @param {(...args: any[]) => Promise<any>} original
 */
function envolverUnico(ctx, operacao, original) {
  return async function instrumentado(/** @type {any[]} */ ...args) {
    if (ctx.estaSeco()) return original.apply(this, args);
    const antes = operacao === 'delete' || operacao === 'update'
      ? ctx.lerLancamento(args[0]) : null;
    return auditar(ctx, {
      operacao, entidadeId: args[0] ?? null,
      contaId: isRecord(antes) && typeof antes.acct === 'string' ? antes.acct : null,
      antes,
      depois: operacao === 'update' ? (args[1] ?? {}) : null,
      chamada: () => original.apply(this, args),
    });
  };
}

/**
 * @param {ContextoAuditoria} ctx @param {(...args: any[]) => Promise<any>} original
 * @param {string} operacao `create` em addTransactions, `import` em importTransactions
 */
function envolverLote(ctx, original, operacao) {
  return async function instrumentado(/** @type {any[]} */ ...args) {
    const conta = typeof args[0] === 'string' && args[0] ? args[0] : null;
    const transacoes = Array.isArray(args[1]) ? args[1] : [];
    // Prévia de importação (`{ dryRun: true }`) não altera o razão: não grava
    // evento nem abre a cobertura da fonte.
    if (ctx.estaSeco() || transacoes.length === 0
        || (operacao === 'import' && ehPreviaDeImportacao(args[2]))) {
      return original.apply(this, args);
    }
    const { id: execucaoId, explicita } = ctx.proximaOperacao();
    const chaves = transacoes.map((item, indice) => registrar(ctx, {
      contaId: conta,
      entidadeId: isRecord(item) && typeof item.id === 'string' && item.id ? item.id : null,
      operacao, antes: null, depois: isRecord(item) ? item : {},
      camposAlterados: isRecord(item) ? Object.keys(item) : [],
      execucaoId,
    }, (_evento, orcamentoAtual) => chaveDoItemLote({
      orcamento: orcamentoAtual, conta, operacao, execucaoId, item, indice,
      identidadeExplicita: explicita,
    })));
    try {
      const resultado = await original.apply(this, args);
      if (operacao === 'import' && Array.isArray(resultado?.errors) && resultado.errors.length > 0) {
        // O SDK captura TransactionError e resolve com `errors`: para o lote
        // inteiro não houve mutação, então o desfecho é failed.
        for (const chave of chaves) falhar(ctx, chave);
      } else if (operacao === 'import') {
        const desfechos = desfechosDaImportacao(resultado, transacoes, ctx.lerLancamento);
        chaves.forEach((chave, indice) => finalizarImportacao(ctx, chave, desfechos[indice]));
      } else {
        // O SDK devolve os ids criados na ordem dos itens; a criação passa a
        // apontar para o lançamento gerado, e não para um id de entrada ausente.
        const ids = idsDaCriacao(resultado, transacoes);
        chaves.forEach((chave, indice) => confirmar(ctx, chave, ids[indice]));
      }
      return resultado;
    } catch (erro) {
      for (const chave of chaves) falhar(ctx, chave);
      throw erro;
    }
  };
}

/**
 * @param {any} ab objeto devolvido pelo SDK (carga normal ou do cache)
 * @param {{orcamento: string | (() => string), store?: typeof eventosRazaoStore,
 *   dryRun?: boolean | (() => boolean), lerAntes?: (id: string) => any,
 *   ator?: string, proveniencia?: string | null,
 *   operacaoId?: string | (() => string)}} [opcoes]
 */
function instrumentarApi(ab, opcoes = /** @type {any} */ ({})) {
  if (!ab || typeof ab !== 'object' || ab[INSTRUMENTADO]) return ab;
  const {
    orcamento, store = eventosRazaoStore, dryRun = false, lerAntes, ator = 'system',
    proveniencia = null, operacaoId,
  } = opcoes;
  if (typeof orcamento !== 'string' && typeof orcamento !== 'function') {
    throw new TypeError('orçamento da auditoria inválido');
  }
  if (typeof orcamento === 'string' && !orcamento) throw new TypeError('orçamento da auditoria inválido');

  /** @type {ContextoAuditoria} */
  const ctx = {
    store,
    // Função resolve a cada operação: trocar o orçamento em memória (reinit,
    // forgetResolvedBudget) passa a valer sem reinstrumentar o objeto do SDK.
    orcamentoDe: typeof orcamento === 'function' ? orcamento : () => orcamento,
    estaSeco: typeof dryRun === 'function' ? dryRun : () => Boolean(dryRun),
    proximaOperacao: () => {
      const explicito = typeof operacaoId === 'function' ? operacaoId() : operacaoId;
      const explicita = typeof explicito === 'string' && explicito !== '';
      return { id: explicita ? explicito : crypto.randomUUID(), explicita };
    },
    lerLancamento: id => {
      if (typeof lerAntes !== 'function') return null;
      try { return lerAntes(id) ?? null; } catch { avisarFalha(); return null; }
    },
    ator,
    proveniencia,
  };

  for (const metodo of ['updateTransaction', 'deleteTransaction', 'addTransactions', 'importTransactions']) {
    const original = ab[metodo];
    if (typeof original !== 'function') continue;
    if (metodo === 'updateTransaction' || metodo === 'deleteTransaction') {
      ab[metodo] = envolverUnico(ctx, metodo === 'updateTransaction' ? 'update' : 'delete', original);
    } else {
      ab[metodo] = envolverLote(ctx, original, metodo === 'importTransactions' ? 'import' : 'create');
    }
  }
  Object.defineProperty(ab, INSTRUMENTADO, { value: true, configurable: true });
  return ab;
}

module.exports = { instrumentarApi, camposAlterados, INSTRUMENTADO, ENTIDADE };
