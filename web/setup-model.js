/* setup-model.js — regras puras do wizard de configuração inicial.
 *
 * Módulo UMD (require no Node, `globalThis.SetupModel` no browser), como
 * lib/format-shared.js e configuracao-model.js. Sem DOM: tudo aqui é função
 * pura, e por isso testável em `node:test` sem browser.
 */
(function (factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('../lib/i18n.js').createLocaleContext('pt-BR') : globalThis.Locale);
  if (isNode) module.exports = api;
  else /** @type {any} */ (globalThis).SetupModel = api;
}(function createModel(context) {
  'use strict';

  /** @param {string} value */
  function browserUrl(value) {
    const url = /^https?:\/\//i.test(value) && URL.canParse(value) ? new URL(value) : null;
    return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      && !['actual', 'host.docker.internal', 'gateway.docker.internal'].includes(url.hostname.replace(/\.$/, ''))
      ? value : '';
  }

  /** @param {string} server @param {string} hostname */
  function browserUrlSuggestion(server, hostname) {
    const url = URL.canParse(server) ? new URL(server) : null;
    if (!url || browserUrl(server) || !['http:', 'https:'].includes(url.protocol)) return '';
    url.hostname = hostname || 'localhost';
    url.username = '';
    url.password = '';
    return browserUrl(url.href);
  }

  /** @param {unknown} obj @param {string} path */
  function getPath(obj, path) {
    let cur = obj;
    for (const key of path.split('.')) {
      if (cur === null || typeof cur !== 'object') return undefined;
      cur = /** @type {Record<string, unknown>} */ (cur)[key];
    }
    return cur;
  }

  /**
   * Categoria gravada como string ou referência `{id, rotulo, tipo}` (editor de
   * Configuração): o campo de texto mostra sempre o nome.
   * @param {unknown} ref @returns {string}
   */
  function categoryLabel(ref) {
    if (typeof ref === 'string') return ref;
    if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
      const category = /** @type {{rotulo?: unknown, id?: unknown}} */ (ref);
      const label = typeof category.rotulo === 'string' ? category.rotulo : '';
      return label || (typeof category.id === 'string' ? category.id : '');
    }
    return '';
  }

  /** @param {{contas?: {papel?: string}[]}} state @param {string} role */
  function hasRole(state, role) {
    for (const account of state.contas || []) if (account?.papel === role) return true;
    return false;
  }

  /** @param {{contas?: {papel?: string}[], investimento?: string, reserva?: string}} state */
  function categoriesFilled(state) {
    return PAPEIS_UNICOS.every(role => !hasRole(state, role) || String(state[role] || '').trim());
  }

  /** O ID da referência ainda existe no orçamento? @param {any} ref @param {any} catalog */
  function refAlive(ref, catalog) {
    const lists = ref.tipo === 'grupo' ? [catalog?.groups]
      : ref.tipo === 'categoria' ? [catalog?.categories] : [catalog?.categories, catalog?.groups];
    return lists.some(list => (list || []).some(item => item.id === ref.id));
  }

  /** Referência original que o texto do campo ainda representa. @param {any} original @param {string} text */
  function keptRef(original, text) {
    return original && typeof original === 'object' && !Array.isArray(original)
      && text === categoryLabel(original).trim() ? original : null;
  }

  /**
   * O que há de errado com o campo contra o catálogo do orçamento: `unknown`
   * (nome que não existe), `stale` (o que estava salvo sumiu) ou ''.
   * @param {any} original @param {any} typed @param {any} catalog
   * @returns {''|'unknown'|'stale'}
   */
  function categoryProblem(original, typed, catalog) {
    const text = String(typed || '').trim();
    if (!text) return '';
    const kept = keptRef(original, text);
    if (kept?.id && refAlive(kept, catalog)) return '';
    if ((catalog?.categories || []).some(category => category.name === text)) return '';
    return text === categoryLabel(original).trim() ? 'stale' : 'unknown';
  }

  /**
   * Valor a gravar: a referência original é preservada enquanto o usuário não
   * trocou o texto e o ID dela existe; qualquer outro texto vira nome literal.
   * @param {any} original @param {any} typed @param {any} [catalog] @returns {any}
   */
  function categoryValue(original, typed, catalog) {
    const text = String(typed || '').trim();
    const kept = keptRef(original, text);
    if (kept && (!catalog || !kept.id || refAlive(kept, catalog))) return kept;
    return text;
  }

  /**
   * Estado do wizard a partir do payload do GET /api/config.
   *
   * Senha e chave de API NUNCA vêm preenchidas: segredo não desce ao browser. Vazia
   * significa "manter a atual" (sentinela no PUT); só o valor DIGITADO vira valor.
   * @param {any} payload
   * @returns {{serverUrl:string, publicUrl:string, password:string, apiKey:string, budgetId:string, budgetName:string,
   *            investimento:string, reserva:string, locale:string, initialLocale:string, contas:{id:string,rotulo:string,papel:string}[]}}
   */
  function initialState(payload) {
    const valores = payload?.values || {};
    const actual  = valores.actual && typeof valores.actual === 'object' ? valores.actual : {};
    const stored = getPath(valores, 'localization.locale');
    const locale = stored === 'pt_BR' ? 'pt-BR' : ['en', 'pt-BR'].includes(/** @type {string} */ (stored))
      ? stored : payload?.localization?.locale || context.locale;
    return {
      locale, initialLocale: locale,
      serverUrl:   typeof actual.serverUrl === 'string' ? actual.serverUrl : '',
      publicUrl:   typeof actual.publicUrl === 'string' ? actual.publicUrl : '',
      password:    '',
      apiKey:      '',
      budgetId:    typeof actual.budgetId === 'string' ? actual.budgetId : '',
      budgetName:  typeof actual.budgetName === 'string' ? actual.budgetName : '',
      investimento: categoryLabel(getPath(valores, 'categorias.investimento')),
      reserva:      categoryLabel(getPath(valores, 'categorias.reserva')),
      contas: validAccountRows(valores.contas).map(c => ({
        id:     c.id || '',
        rotulo: c.rotulo || '',
        papel:  c.papel || 'corrente',
      })),
    };
  }

  /** Linhas de conta que o formulário consegue ler. Entrada nula/escalar no
   * arquivo não pode derrubar o wizard que existe justamente para corrigir a
   * configuração — só entra no estado o que é objeto. @param {any} contas */
  function validAccountRows(contas) {
    return (Array.isArray(contas) ? contas : [])
      .filter(c => c && typeof c === 'object' && !Array.isArray(c));
  }

  /** Posições (1-based) das linhas descartadas, para o wizard dizer o que
   * corrigir em vez de ignorar em silêncio. @param {any} values @returns {number[]} */
  function invalidAccountRows(values) {
    const contas = values?.contas;
    if (!Array.isArray(contas)) return [];
    const linhas = [];
    contas.forEach((conta, i) => {
      if (!conta || typeof conta !== 'object' || Array.isArray(conta)) linhas.push(i + 1);
    });
    return linhas;
  }

  /**
   * A chave guardada só vale para o MESMO servidor e sem nada digitado: senha
   * digitada é testada e salva no lugar dela. O teste de conexão e o salvar
   * decidem por aqui, para que o testado seja o gravado.
   * @param {{password?: string, apiKey?: string}} typed @param {boolean} sameServer
   */
  function reusesSavedApiKey(typed, sameServer) {
    return sameServer && !typed.password && !String(typed.apiKey || '').trim();
  }

  /**
   * Valores para o PUT /api/setup/config: os lidos, sobrescritos pelos campos do
   * wizard. Linha de conta vazia é descartada.
   * @param {any} payload @param {any} state @param {string} keepSentinel
   * @param {any} [catalog] contas e categorias do orçamento escolhido
   * @returns {Record<string, any>}
   */
  function buildDoc(payload, state, keepSentinel, catalog) {
    const valores = JSON.parse(JSON.stringify(payload?.values || {}));
    const actual  = valores.actual && typeof valores.actual === 'object' ? valores.actual : {};
    const categorias = valores.categorias && typeof valores.categorias === 'object'
      ? valores.categorias : {};

    const serverUrl = String(state.serverUrl || '').trim();
    const sameServer = serverUrl === String(actual.serverUrl || '').trim();
    actual.serverUrl   = serverUrl;
    if (state.publicUrl || actual.publicUrl) actual.publicUrl = String(state.publicUrl || '').trim();
    actual.password    = state.password ? String(state.password) : keepSentinel;
    actual.apiKey      = String(state.apiKey || '').trim()
      || (reusesSavedApiKey(state, sameServer) ? keepSentinel : '');
    actual.budgetId    = String(state.budgetId || '').trim();
    actual.budgetName  = String(state.budgetName || '').trim();
    for (const role of PAPEIS_UNICOS) {
      if (hasRole(state, role) || (categorias[role] != null && !sameServer)) {
        categorias[role] = categoryValue(categorias[role], state[role], catalog);
      }
    }

    valores.actual     = actual;
    valores.categorias = categorias;
    // Primeiro acesso grava a sugestão ou escolha. Recuperação sem uma edição
    // explícita preserva ausência/preferência; abrir o seletor não é uma edição.
    if (payload?.localization?.firstAccess || (state.locale && state.locale !== state.initialLocale)) {
      valores.localization = { ...valores.localization, locale: state.locale || context.locale };
    }

    // `contas` vai inteira no PUT: cada linha do wizard precisa MESCLAR sobre a
    // linha existente de mesmo id (ou mesmo índice), senão chequeEspecial,
    // pluggy… somem do arquivo a cada save do wizard.
    const existentes = Array.isArray(valores.contas) ? valores.contas : [];
    const linhas = (state.contas || [])
      .map(c => ({
        id:     String(c.id || '').trim(),
        rotulo: String(c.rotulo || '').trim(),
        papel:  c.papel || 'corrente',
      }))
      .filter(c => c.id || c.rotulo);
    // Índice por ID: uma linha nova não pode custar uma varredura das existentes.
    const existentesPorId = new Map();
    existentes.forEach(e => {
      if (e && typeof e === 'object' && e.id) existentesPorId.set(e.id, e);
    });
    valores.contas = linhas.map((linha, i) => {
      // O fallback por índice só vale quando a linha existente naquela posição
      // NÃO tem id — do contrário, uma conta nova sentada no lugar de outra
      // herdaria chequeEspecial/pluggy de quem não é.
      const base = (linha.id && existentesPorId.get(linha.id))
        || (existentes[i] && typeof existentes[i] === 'object' && !existentes[i].id
          ? existentes[i] : null);
      return base && typeof base === 'object' ? { ...base, ...linha } : linha;
    });
    return valores;
  }

  /** Catálogo do probe → listas de nomes para os datalists. @param {any} catalog */
  function catalogOptions(catalog) {
    return {
      accounts:   (catalog?.accounts || []).map(a => a.name),
      categories: (catalog?.categories || []).map(c => c.name),
    };
  }

  /** Servidor e senha (ou chave de API) bastam para descobrir os orçamentos. */
  function credentialsFilled(state, savedCredential = false) {
    const hasServer = Boolean(String(state.serverUrl || '').trim());
    return hasServer && Boolean(state.password || String(state.apiKey || '').trim() || savedCredential);
  }

  /** Contas do catálogo: nomes visíveis, IDs internos, histórico existente preservado.
   * `excludedIds` são as contas marcadas como "Não incluir" — atualizar o catálogo
   * do MESMO orçamento não pode reincluí-las como correntes.
   * @param {any} catalog @param {any[]} [existing] @param {Set<string>} [excludedIds] */
  function catalogContas(catalog, existing = [], excludedIds = new Set()) {
    const used = new Set(validAccountRows(existing).map(c => c.rotulo));
    const anteriores = new Map(validAccountRows(existing).map(c => [c.id, c]));
    const rows = [];
    for (const account of (catalog?.accounts || [])) {
      const previous = anteriores.get(account.id);
      if (previous) { rows.push({ ...previous }); continue; }
      if (excludedIds.has(account.id)) continue;
      let rotulo = account.name;
      let suffix = 2;
      while (used.has(rotulo)) rotulo = `${account.name} (${suffix++})`;
      used.add(rotulo);
      rows.push({ id: account.id, rotulo, papel: 'corrente' });
    }
    return rows;
  }

  /** Papéis de pilar que o schema aceita em até uma conta.
   * @type {ReadonlyArray<'reserva'|'investimento'>} */
  const PAPEIS_UNICOS = ['reserva', 'investimento'];

  /**
   * Problemas do passo 2 que o validador do schema reprovaria, separados para
   * o passo poder dizer o que falta e o que está duplicado em frases próprias.
   * @param {any} state
   * @returns {{faltam: string[], duplicadas: string[]}}
   */
  function contasProblemas(state) {
    const contas = state.contas || [];
    const faltam = [];
    const duplicadas = [];
    if (!contas.length) faltam.push(context.t('setup:missing.account'));
    for (const papel of PAPEIS_UNICOS) {
      const chave = papel === 'reserva' ? 'savings' : 'investment';
      const quantas = contas.filter(c => c && c.papel === papel).length;
      if (quantas > 1) {
        duplicadas.push(context.t('setup:multiple.' + chave, { count: context.number(quantas) }));
      }
    }
    return { faltam, duplicadas };
  }

  /** O que falta no passo 2 para o validador do schema passar (o gate do
   * Continuar usa o tamanho desta lista, então duplicidade também conta).
   * @param {any} state @returns {string[]} */
  function contasSoft(state) {
    const { faltam, duplicadas } = contasProblemas(state);
    return [...faltam, ...duplicadas];
  }

  /** Campos que este assistente edita; o erro deles é corrigido aqui. */
  const CAMPOS_DO_ASSISTENTE = new Set([
    'actual.serverUrl', 'actual.publicUrl', 'actual.password', 'actual.apiKey', 'actual.budgetId', 'actual.budgetName',
    'categorias.investimento', 'categorias.reserva', 'localization.locale',
  ]);

  /** Erros do PUT/GET que NÃO têm campo no wizard (ex.: porta SMTP): a tela
   * inicial precisa mostrá-los com o caminho para a Configuração.
   * @param {any[]} errors */
  function externalErrors(errors) {
    return (Array.isArray(errors) ? errors : []).filter(e => {
      const path = typeof e?.path === 'string' ? e.path : '';
      if (!path) return false;   // arquivo ilegível: aviso próprio do passo 1
      if (path === 'contas' || path.startsWith('contas[') || path.startsWith('contas.')) return false;
      return !CAMPOS_DO_ASSISTENTE.has(path);
    });
  }

  /** @param {any} state @returns {{label: string, value: string}[]} */
  function summaryRows(state) {
    return [
      { label: context.t('setup:summary.server'), value: state.serverUrl || context.t('setup:empty') },
      ...(state.publicUrl ? [{ label: context.t('config:schema.fields.actual.publicUrl.label'), value: state.publicUrl }] : []),
      { label: context.t('setup:summary.budget'), value: state.budgetName || state.budgetId || context.t('setup:empty') },
      { label: context.t('setup:summary.accounts'), value: context.number((state.contas || []).length) },
      { label: context.t('setup:summary.investment'), value: hasRole(state, 'investimento') ? state.investimento : context.t('pillars.notConfigured') },
      { label: context.t('setup:summary.savings'), value: hasRole(state, 'reserva') ? state.reserva : context.t('pillars.notConfigured') },
      ...(state.locale ? [{ label: context.t('language.label'),
        value: context.t(state.locale === 'en' ? 'language.english' : 'language.portuguese') }] : []),
    ];
  }

  return {
    createForLocale: createModel, categoryProblem, browserUrl, browserUrlSuggestion,
    getPath, categoryLabel, categoriesFilled, initialState, buildDoc, catalogOptions, credentialsFilled,
    catalogContas, hasRole, contasProblemas, contasSoft, summaryRows, invalidAccountRows, externalErrors,
    reusesSavedApiKey,
  };
}));
