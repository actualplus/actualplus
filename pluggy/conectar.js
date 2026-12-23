// pluggy/conectar.js — conexões Pluggy próprias do Actual+: conexão pelo widget Pluggy Connect,
// lista de itens, remoção da lista e vínculo das contas Pluggy às contas do orçamento.
// Tudo mora na configuração e no estado do Actual+ (`pluggy.itemIds`, `pluggy.vinculos`);
// nada aqui lê nem escreve a configuração Pluggy do servidor do Actual, e a sincronização
// de lançamentos continua com o Actual.

const api = require('./api.js');
const identity = require('./identity.js');
const { warn, loadState, saveState } = require('../lib/utils.js');
const { resolvePluggyItems } = require('./items.js');
const { agruparItens, apelidoDoGrupo, ehEspelho, instituicoesDasContas, nomeDeExibicao, validarApelido } = require('./conexoes.js');
const { gravarConexoes, nomeDaConexao } = require('./contas.js');
const { bancoPorCompe, compeGravado, bancoIdentidadeAtual } = require('./compe.js');
const { suggestLinks, findConflicts, normalizeVinculos } = require('../actual/pluggy-links.js');

const ITEM_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Falha com código estável para a rota traduzir em status e mensagem.
 * @param {string} code @param {number} status */
function _erro(code, status) {
  return Object.assign(new Error(code), { code, httpStatus: status });
}

/** Pontos de troca em testes. */
const _deps = {
  /** @returns {Promise<void>} */
  refreshHealth: async () => {
    await require('../orchestration/pipeline.js').doConsentHealthCheck({});
  },
  /** Contas abertas do orçamento (com o tipo) e os vínculos que o Actual já tem; null se a leitura falha.
   * Só a janela de vínculo usa: a lista de conexões não depende do Actual.
   * @returns {{budgetAccounts: Array<{id:string,name:string,kind:string}>, actualLinks: Array<{id:string,pluggyId:string}>}|null} */
  contasDoOrcamento: () => {
    try {
      const { withDb } = require('../actual/db.js');
      const { financialProfileStore } = require('../actual/financial-profile-store.js');
      const document = financialProfileStore.read();
      return withDb(db => {
        const linhas = db.prepare(`SELECT id, name, account_sync_source AS syncSource, account_id AS pluggyId
          FROM accounts WHERE tombstone = 0 AND closed = 0 ORDER BY name`).all();
        const kindOf = (/** @type {string} */ id) => {
          const kind = document?.accounts?.[id]?.profile?.kind;
          return kind === 'bank' || kind === 'credit-card' ? kind : 'unknown';
        };
        return {
          budgetAccounts: linhas.map((/** @type {any} */ l) => ({ id: l.id, name: l.name, kind: kindOf(l.id) })),
          actualLinks: linhas.filter((/** @type {any} */ l) => l.syncSource === 'pluggyai' && l.pluggyId)
            .map((/** @type {any} */ l) => ({ id: l.id, pluggyId: l.pluggyId })),
        };
      });
    } catch { return null; }
  },
  /** Descarta o status de consentimento de itens que saíram da lista. @param {Set<string>} liveIds */
  podarSaude: liveIds => {
    try { require('../actual/consent-health-store.js').consentHealthStore.pruneTo(liveIds); }
    catch { warn('⚠️  Saúde de consentimento de itens removidos não foi podada'); }
  },
};

function _exigirCredenciais() {
  const { pluggy } = require('../config/config.js');
  if (!pluggy.clientId || !pluggy.clientSecret) throw _erro('pluggyNotConfigured', 400);
}

/**
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function _viaPluggy(fn) {
  try { return await fn(); }
  catch (e) {
    if (/** @type {any} */ (e)?.code) throw e;
    throw Object.assign(_erro('pluggyUnavailable', 502), { cause: e });
  }
}

/**
 * Connect token para abrir o widget; com `itemId`, em modo de atualização de um
 * item que já está na lista.
 * @param {{itemId?:unknown}} body
 * @returns {Promise<string>}
 */
async function emitirConnectToken(body) {
  _exigirCredenciais();
  const itemId = body?.itemId;
  if (itemId === undefined) return _viaPluggy(() => api.criarConnectToken());
  if (typeof itemId !== 'string' || !resolvePluggyItems().some(item => item.id === itemId)) {
    throw _erro('unknownItem', 400);
  }
  return _viaPluggy(() => api.criarConnectToken({ itemId }));
}

/**
 * Instituição do espelho sem contas pela identidade do item, resolvida pelo
 * catálogo vigente. Entrada antiga só com nome (sem COMPE) recalcula uma vez e
 * grava o código; com o código em cache não há nova chamada à API. Falha ou
 * ausência seguem sem nome.
 * @param {string} itemId @param {number|null} connectorId @param {string} conector
 * @param {PluggyItemAccount[]} accounts @param {PluggyConexao|undefined} anterior
 * @returns {Promise<{bancoIdentidade?: string, bancoIdentidadeCompe?: string}>}
 */
async function _bancoIdentidadeDoEspelho(itemId, connectorId, conector, accounts, anterior) {
  const compeAnterior = compeGravado(anterior);
  const bancoAnterior = bancoIdentidadeAtual(anterior);
  const espelho = ehEspelho(/** @type {any} */ ({ connectorId, institutionName: conector }));
  const podeConsultar = !accounts.length && espelho;
  if (bancoAnterior && !(podeConsultar && !compeAnterior)) {
    return { bancoIdentidade: bancoAnterior,
      ...(compeAnterior ? { bancoIdentidadeCompe: compeAnterior } : {}) };
  }
  if (!podeConsultar) return {};
  const compe = await identity.compeDaIdentidadeDoItem(itemId);
  const banco = compe ? bancoPorCompe(compe) : null;
  if (compe && banco) return { bancoIdentidade: banco, bancoIdentidadeCompe: compe };
  return bancoAnterior ? { bancoIdentidade: bancoAnterior } : {};
}

/** @param {string} itemId @param {string} conector @param {PluggyItemAccount[]} accounts
 * @param {number|null} connectorId
 * @param {{bancoIdentidade?: string, bancoIdentidadeCompe?: string}} [banco] */
function _lembrarConexao(itemId, conector, accounts, connectorId, banco = {}) {
  const institutionName = nomeDaConexao(itemId, conector, accounts, connectorId);
  gravarConexoes({ [itemId]: { institutionName, accounts, connectorId,
    ...(banco.bancoIdentidade ? { bancoIdentidade: banco.bancoIdentidade } : {}),
    ...(banco.bancoIdentidadeCompe ? { bancoIdentidadeCompe: banco.bancoIdentidadeCompe } : {}) } });
}

/**
 * Valida o item na API (qualquer instituição) e o acrescenta a `pluggy.itemIds`
 * (idempotente); guarda as contas lidas para a lista e para a janela de vínculo.
 * @param {unknown} itemId
 * @param {any} context
 */
async function registrarItem(itemId, context) {
  if (typeof itemId !== 'string' || !ITEM_ID_RE.test(itemId)) throw _erro('invalidItemBody', 400);
  _exigirCredenciais();
  const item = await _viaPluggy(() => api.getItemStatus(itemId));
  if (!item) throw _erro('itemNotFound', 400);
  const conector = String(item.connector?.name ?? '');
  const contas = await _viaPluggy(() => api.listarContasDoItem(itemId, conector));

  const gravado = require('../config/config-editor.js').applyPluggyItem(itemId, context);
  if (!gravado.ok) throw _erro('operationFailed', 500);
  const connectorId = item.connector?.id ?? null;
  const anterior = loadState().pluggyConexoes?.[itemId];
  const bancoIdentidade = await _bancoIdentidadeDoEspelho(itemId, connectorId, conector, contas, anterior);
  _lembrarConexao(itemId, conector, contas, connectorId, bancoIdentidade);

  try { await _deps.refreshHealth(); }
  catch (e) { warn(`⚠️  Saúde de consentimento não atualizada após conectar item (${/** @type {Error} */ (e).message})`); }
  return { added: gravado.added, item: { id: itemId, status: String(item.status ?? ''), accounts: contas } };
}

/** Contas de todos os itens do grupo, sem repetir; `null` se o principal não foi lido.
 * @param {Array<{id:string}>} membros @param {Record<string, PluggyConexao>} cache */
function _contasDoGrupo(membros, cache) {
  const listas = membros.map(m => cache[m.id]?.accounts);
  if (!Array.isArray(listas[0])) return null;
  return [...new Map(listas.flatMap(l => l ?? []).map(c => [c.id, c])).values()];
}

/** Itens que "Remover da lista" tira de uma conexão: o próprio; agrupada, só os do Actual+
 * (`pluggy.itemIds`), nunca os do catálogo herdado.
 * @param {Array<{id:string}>} membros @returns {string[]} */
function _removiveis(membros) {
  if (membros.length === 1) return membros.map(m => m.id);
  const doActualPlus = new Set(require('../config/config.js').pluggy.itemIds ?? []);
  const herdados = new Set((loadState().pluggyItemsCatalog?.items ?? [])
    .map((/** @type {{id:string}} */ i) => i.id));
  return membros.map(m => m.id).filter(id => doActualPlus.has(id) && !herdados.has(id));
}

/**
 * Uma linha por conexão (itens com as mesmas contas vêm juntos), com a instituição, as contas
 * já lidas e o estado de consentimento quando conhecido. `renewItemId` é o item do MeuPluggy,
 * dono da autorização anual; `grouped` diz que "Remover da lista" deixa outro item na linha.
 * @param {ConsentStatus[]} consentHealth
 * @returns {Array<{itemId:string, renewItemId:string, grouped:boolean, removable:boolean,
 *   institutionName:string, alias:string|null, institutions:string[], accounts:PluggyItemAccount[]|null,
 *   state:string|null}>}
 */
function listarConexoes(consentHealth) {
  const cache = loadState().pluggyConexoes ?? {};
  const estados = new Map(consentHealth.map(c => [c.itemId, c.state]));
  const grupos = agruparItens(resolvePluggyItems(), cache);
  return grupos.map(({ principal, membros }) => {
    const accounts = _contasDoGrupo(membros, cache);
    const espelho = membros.filter(m => ehEspelho(cache[m.id])).at(-1);
    const removiveis = _removiveis(membros).length;
    const alias = apelidoDoGrupo({ principal, membros }, cache) || null;
    return {
      itemId: principal.id,
      renewItemId: espelho?.id ?? principal.id,
      grouped: removiveis > 0 && removiveis < membros.length,
      removable: removiveis > 0,
      institutionName: nomeDeExibicao(principal, grupos, cache),
      alias,
      institutions: instituicoesDasContas(accounts ?? [], ehEspelho(cache[principal.id])),
      accounts,
      state: estados.get(principal.id) ?? null,
    };
  });
}

/**
 * Apaga um item da lista e do estado local; o vínculo de conta que outro item ainda cobre fica.
 * @param {string} itemId @param {Set<string>} saindo @param {any} context
 */
function _removerUm(itemId, saindo, context) {
  const cache = loadState().pluggyConexoes ?? {};
  const cobertas = new Set(resolvePluggyItems().filter(i => !saindo.has(i.id))
    .flatMap(i => (cache[i.id]?.accounts ?? []).map(c => c.id)));
  const orfas = (cache[itemId]?.accounts ?? []).map(c => c.id).filter(id => !cobertas.has(id));
  const feito = require('../config/config-editor.js').removePluggyItem(itemId, orfas, context);
  if (!feito.ok) throw _erro('operationFailed', 500);
  const { [itemId]: _fora, ...resto } = cache;
  saveState({ pluggyConexoes: resto });
  const catalogo = loadState().pluggyItemsCatalog;
  if (Array.isArray(catalogo?.items)) {
    saveState({ pluggyItemsCatalog: { ...catalogo,
      items: catalogo.items.filter((/** @type {{id:string}} */ i) => i.id !== itemId) } });
  }
  return feito.removed;
}

/**
 * Tira a conexão da lista do Actual+ (não apaga o item na Pluggy). Repetir não falha.
 * @param {unknown} itemId
 * @param {any} context
 * @returns {{removed:boolean, itemIds:string[]}}
 */
function removerItem(itemId, context) {
  if (typeof itemId !== 'string' || !ITEM_ID_RE.test(itemId)) throw _erro('invalidItemBody', 400);
  const grupo = agruparItens(resolvePluggyItems(), loadState().pluggyConexoes ?? {})
    .find(g => g.membros.some(m => m.id === itemId));
  const itemIds = grupo ? _removiveis(grupo.membros) : [itemId];
  const saindo = new Set(itemIds);
  const removidos = itemIds.map(id => _removerUm(id, saindo, context));
  _deps.podarSaude(new Set(resolvePluggyItems().map(i => i.id)));
  return { removed: removidos.some(Boolean), itemIds };
}

/** Item que está na lista; falha com `unknownItem`. @param {unknown} itemId @returns {string} */
function _itemDaLista(itemId) {
  if (typeof itemId !== 'string' || !ITEM_ID_RE.test(itemId)) throw _erro('invalidItemBody', 400);
  if (!resolvePluggyItems().some(item => item.id === itemId)) throw _erro('unknownItem', 400);
  return itemId;
}

/** Contas do item lidas agora na Pluggy (e guardadas para a lista). @param {string} itemId */
async function _contasAtuais(itemId) {
  _exigirCredenciais();
  const antes = loadState().pluggyConexoes?.[itemId];
  const conector = String(antes?.institutionName ?? '');
  const contas = await _viaPluggy(() => api.listarContasDoItem(itemId, conector));
  const bancoIdentidade = await _bancoIdentidadeDoEspelho(
    itemId, antes?.connectorId ?? null, conector, contas, antes);
  _lembrarConexao(itemId, conector, contas, antes?.connectorId ?? null, bancoIdentidade);
  return contas;
}

/**
 * Dados da janela de vínculo: contas Pluggy do item com a sugestão (vínculo gravado, o do
 * Actual ou instituição + tipo + final) e as contas do orçamento para escolher.
 * @param {unknown} itemId
 */
async function janelaVinculo(itemId) {
  const id = _itemDaLista(itemId);
  const contas = await _contasAtuais(id);
  const orcamento = _deps.contasDoOrcamento();
  if (!orcamento) throw _erro('budgetUnavailable', 502);
  let investmentCount = 0;
  if (!contas.length) {
    const posicoes = await _viaPluggy(() => require('./investments.js')
      .fetchItemInvestments(id, { timeoutMs: 8_000, noRetry: true }));
    investmentCount = posicoes.length;
  }
  const vinculos = normalizeVinculos(require('../config/config.js').pluggy.vinculos);
  const sugestoes = suggestLinks({
    pluggyAccounts: contas, budgetAccounts: orcamento.budgetAccounts, vinculos, actualLinks: orcamento.actualLinks,
  });
  return {
    budgetAccounts: orcamento.budgetAccounts.map(({ id: budgetId, name }) => ({ id: budgetId, name })),
    accounts: contas.map(conta => ({ ...conta, suggestion: sugestoes[conta.id] ?? null })),
    investmentsOnly: !contas.length && investmentCount > 0,
    investmentCount,
  };
}

/**
 * Mapa recebido da janela: conta Pluggy do item → conta do orçamento, ou `null` para
 * "Não vincular". Valida pertencimento e existência antes de qualquer gravação.
 * @param {unknown} escolhas @param {Set<string>} contasDoItem @param {Set<string>} contasDoOrcamento
 * @returns {Record<string, string|null>}
 */
function _validarEscolhas(escolhas, contasDoItem, contasDoOrcamento) {
  if (!escolhas || typeof escolhas !== 'object' || Array.isArray(escolhas)) throw _erro('invalidLinks', 400);
  for (const [pluggyId, budgetId] of Object.entries(escolhas)) {
    const valido = contasDoItem.has(pluggyId)
      && (budgetId === null || (typeof budgetId === 'string' && contasDoOrcamento.has(budgetId)));
    if (!valido) throw _erro('invalidLinks', 400);
  }
  return /** @type {Record<string, string|null>} */ (escolhas);
}

/**
 * Grava no Actual+ os vínculos confirmados na janela. Conta do orçamento aceita no máximo
 * uma conta Pluggy: conflito (no envio ou com outro item) não grava nada.
 * @param {unknown} itemId @param {unknown} escolhas @param {any} context
 */
async function gravarVinculos(itemId, escolhas, context) {
  const id = _itemDaLista(itemId);
  const contas = await _contasAtuais(id);
  const orcamento = _deps.contasDoOrcamento();
  if (!orcamento) throw _erro('budgetUnavailable', 502);
  const validas = _validarEscolhas(escolhas, new Set(contas.map(c => c.id)), new Set(orcamento.budgetAccounts.map(b => b.id)));

  const mapa = { ...normalizeVinculos(require('../config/config.js').pluggy.vinculos) };
  for (const [pluggyId, budgetId] of Object.entries(validas)) {
    if (budgetId === null) delete mapa[pluggyId];
    else mapa[pluggyId] = budgetId;
  }
  const conflicts = findConflicts(mapa);
  if (conflicts.length) throw Object.assign(_erro('linkConflict', 409), { conflicts });
  const gravado = require('../config/config-editor.js').applyPluggyVinculos(mapa, context);
  if (!gravado.ok) throw _erro('operationFailed', 500);
  return { vinculos: mapa };
}

/**
 * Grava (ou limpa) o apelido da conexão no principal do grupo em
 * `pluggyConexoes[principal].alias`, removendo apelidos concorrentes dos membros.
 * @param {unknown} itemId @param {unknown} alias
 * @returns {{itemId:string, alias:string|null}}
 */
function gravarApelido(itemId, alias) {
  const id = _itemDaLista(itemId);
  const validado = validarApelido(alias);
  if (!validado.ok) throw _erro('invalidAlias', 400);
  const estado = loadState();
  const conexoes = { ...estado.pluggyConexoes };
  const itens = resolvePluggyItems({ state: estado });
  const grupo = agruparItens(itens, conexoes).find(g => g.membros.some(m => m.id === id));
  const principalId = grupo?.principal.id ?? id;
  const membros = grupo?.membros ?? [{ id }];
  const agora = new Date().toISOString();
  if (!conexoes[principalId]) {
    const item = itens.find(i => i.id === principalId);
    conexoes[principalId] = {
      institutionName: item?.institutionName ?? '',
      accounts: null,
      connectorId: null,
      updatedAt: agora,
    };
  }
  for (const membro of membros) {
    if (membro.id === principalId) continue;
    const entradaMembro = conexoes[membro.id];
    if (!entradaMembro || !('alias' in entradaMembro)) continue;
    const { alias: _fora, ...resto } = entradaMembro;
    conexoes[membro.id] = { ...resto, updatedAt: agora };
  }
  const entrada = { ...conexoes[principalId] };
  if (validado.alias) entrada.alias = validado.alias;
  else delete entrada.alias;
  entrada.updatedAt = agora;
  conexoes[principalId] = entrada;
  saveState({ pluggyConexoes: conexoes });
  return { itemId: principalId, alias: validado.alias };
}

module.exports = {
  ITEM_ID_RE, emitirConnectToken, registrarItem, listarConexoes, removerItem, janelaVinculo, gravarVinculos, gravarApelido, _deps,
};
