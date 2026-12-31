'use strict';
// @ts-check
// =============================================================
//  CONFIGURAÇÃO — projeta parameters.json na forma que o código consome
// =============================================================
//
// A fonte é `~/.cache/actualplus/parameters.json` (ver lib/parameters.js), não
// mais o `.env`. O que o `.env` ainda governa são 9 variáveis de bootstrap, e
// todas chegam aqui por `env()`.
//
// A FORMA EXPORTADA NÃO MUDOU na migração, de propósito: são ~338 pontos de
// leitura `config.x.y` espalhados pelo código, e trocar fonte e forma no mesmo
// passo tornaria impossível dizer qual dos dois quebrou algo.
//
// ─── A carga é FAIL-SOFT, e isso é o eixo do desenho ────────────────────────
//
// Este módulo já lançou no corpo do `require` quando faltava `AB_SERVER_URL`.
// Com a config vindo de um arquivo que a própria UI edita, isso vira armadilha
// de lockout: config inválida ⇒ processo não sobe ⇒ não há UI ⇒ só SSH
// conserta. Então:
//
//   • daemon + HTTP  → fail-soft. `setupNeeded` fica true, `configErrors` lista
//     o que falta, o servidor sobe e a página /configuracao abre com os erros.
//     É também o first-run: instalação nova cai aqui em vez de estourar.
//   • sync (tick e one-shot da CLI) → fail-fast, via `assertConfigured()`.
//     Um tick nunca roda com config pela metade.
//
// ─── Unidades ───────────────────────────────────────────────────────────────
//
// Todo dinheiro no parameters.json está em CENTAVOS, como no resto do código.
// O `.env` guardava reais e este arquivo multiplicava por 100; a conversão
// agora mora na página de configuração, que é onde o usuário digita reais.

const path = require('path');
const {
  CACHE_DIR, ENV_PATH, parametersFile,
  env, parseEnvFile, loadParameters,
} = require('../lib/parameters.js');

const { readCredentials } = require('../lib/frontend-credentials.js');
const { isReadOnlyDomain } = require('../lib/escopo-leitura.js');
const { credenciaisFaltantes } = require('../lib/segredos-config.js');

const { validateParameters, defaultFor, LLM_PROVIDERS, resolveLlmProvider, isMcpPublicUrl, effectiveMcpPublicUrl } = require('./config-schema.js');
const { configuredLocale, resolveInstallation } = require('../lib/localization.js');
const { normalizeVinculos } = require('../actual/pluggy-links.js');

/**
 * Default declarado no schema para um caminho do `parameters.json`.
 *
 * Este módulo repetia cada default como literal (`_num(plano.fixedRatioMax,
 * 0.70)`), e o schema repetia o mesmo número no `default:` que alimenta o
 * formulário e o PARAMETERS.md. Duas tabelas para a mesma pergunta, livres para
 * divergir — e que já haviam divergido em `categorias.transferencia` e
 * `categorias.receitaRecorrente`, os dois casos em que o formulário PROMETIA um
 * default (no placeholder) que a projeção não entregava.
 *
 * Agora há uma tabela só, e ela é a do schema. Um literal que sobreviva aqui é
 * um default sem `default:` declarado — e `tests/config-defaults.test.js` falha
 * sobre ele.
 * @param {string} caminho @returns {any}
 */
const d = defaultFor;

// ─── Leitores tolerantes ─────────────────────────────────────────────────────
// Um parameters.json editado à mão pode trazer o tipo errado. Nenhum destes
// lança: valor impróprio cai no default e o validador do schema (Fase 2) é quem
// avisa o usuário, num lugar onde ele pode ler a mensagem.

/** @param {any} v @param {string} fallback @returns {string} */
function _str(v, fallback) {
  return typeof v === 'string' && v ? v : fallback;
}

/**
 * String vazia NÃO é zero: `Number('')` devolve 0 e passa no `isFinite`, então
 * um `FRONTEND_PORT` ausente viraria porta 0 em vez de cair no default.
 * @param {any} v @param {number} fallback @returns {number}
 */
function _num(v, fallback) {
  if (typeof v === 'string' && !v.trim()) return fallback;
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

/** @param {any} v @param {boolean} fallback @returns {boolean} */
function _bool(v, fallback) {
  return typeof v === 'boolean' ? v : fallback;
}

/**
 * Lista de strings não-vazias, aparada.
 *
 * Ausente cai no default; `[]` GRAVADO é lista vazia de propósito — a mesma
 * distinção que `_hours` já fazia, e que aqui não existia. Ela importa porque
 * `categorias.transferencia` vazia faz o grupo Xfers contar como despesa
 * operacional no app inteiro: o usuário precisa poder desligar, mas nunca por
 * ter deixado um campo em branco.
 * @param {any} v @param {string[]} [fallback] @returns {string[]}
 */
function _list(v, fallback = []) {
  if (!Array.isArray(v)) return fallback.slice();
  return v.map(s => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
}

/**
 * Referência de CATEGORIA, preservada como está: string (nome literal) ou
 * `{id, rotulo, tipo}`. A projeção não resolve nada — quem casa o id contra o
 * orçamento vivo é `actual/categories.js`, e é justamente por isso que a
 * referência precisa chegar inteira até lá.
 *
 * `_list` passava tudo por `typeof s === 'string'` e `_str` devolvia `''` para
 * objeto, então quando o formulário promoveu a configuração de fixture sintético para
 * `{id, rotulo, tipo}` (`upgradeRefs`, 03/09/2026) os cinco campos de categoria
 * projetaram vazios: toda despesa caiu no balde `other` do relatório mensal, o
 * Big-4 ficou sem Fixos e sem Gasto livre, e o alvo de aporte foi a zero. Nada
 * disso emitiu erro — lista vazia casa zero linhas em silêncio, que é a mesma
 * armadilha do rótulo morto descrita em `actual/categories.js`.
 *
 * `tipo` fora do domínio é DESCARTADO em vez de recusar a referência: sem ele
 * `_resolveRef` procura nos dois catálogos, que é a degradação certa.
 * @param {any} v @returns {string | {id: string, rotulo: string, tipo?: string} | null}
 */
function _ref(v) {
  if (typeof v === 'string') return v.trim() || null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const id     = typeof v.id === 'string' ? v.id.trim() : '';
  const rotulo = typeof v.rotulo === 'string' ? v.rotulo.trim() : '';
  if (!id && !rotulo) return null;
  const ref = { id, rotulo };
  if (v.tipo === 'grupo' || v.tipo === 'categoria') ref.tipo = v.tipo;
  return ref;
}

/**
 * Lista de referências. Mesma distinção ausente/vazio de `_list`.
 * @param {any} v @param {any[]} [fallback]
 * @returns {Array<string | {id: string, rotulo: string, tipo?: string}>}
 */
function _refList(v, fallback = []) {
  if (!Array.isArray(v)) return fallback.slice();
  return v.map(_ref).filter(item => item != null);
}

/** @param {any} v @returns {{id:string,rotulo:string}[]} */
function _categoryPairs(v) {
  if (!Array.isArray(v)) return [];
  return v
    .filter(pair => pair && typeof pair === 'object')
    .map(pair => ({
      id: typeof pair.id === 'string' ? pair.id.trim() : '',
      rotulo: typeof pair.rotulo === 'string' ? pair.rotulo.trim() : '',
    }))
    .filter(pair => pair.id && pair.rotulo)
    .filter((pair, index, all) => all.findIndex(other => other.id === pair.id) === index);
}

/**
 * Horas 0–23, ordenadas e sem duplicata. Aceita a lista já expandida do JSON.
 * Fora da faixa é descartado — o schema é quem reclama.
 * @param {any} v @param {number[]} fallback @returns {number[]}
 */
function _hours(v, fallback) {
  if (!Array.isArray(v)) return fallback;
  const horas = v
    .map(h => (typeof h === 'string' ? parseInt(h, 10) : h))
    .filter(h => Number.isInteger(h) && h >= 0 && h <= 23);
  // Lista vazia é intencional (desligar), diferente de chave ausente.
  return [...new Set(horas)].sort((a, b) => a - b);
}

/**
 * A sincronização completa não se desliga: sem hora válida, vale o padrão.
 * @param {any} v @returns {number[]}
 */
function _fullSyncHours(v) {
  const padrao = d('daemon.syncWindows');
  const horas = _hours(v, padrao);
  return horas.length ? horas : padrao;
}

// ─── Projeção ────────────────────────────────────────────────────────────────

/** Objeto exportado. Mutado in place por `reloadParameters()`. */
const config = {
  CACHE_DIR,
  ENV_PATH,
  parametersFile,
  parseEnvFile,

  /** true quando a config não está utilizável — a UI abre em /configuracao. */
  setupNeeded: true,
  /** Demonstração pública (`ACTUALPLUS_DEMO=1`): senha fixa e integrações off. */
  demo: { enabled: false },
  /** Conector MCP: só liga com URL pública https e nunca no demo. */
  mcp: { enabled: false },
  /** @type {{path: string, message: string, code?: string | null, params?: Record<string, any>, messageCode?: string}[]} */
  configErrors: [],
  /** Credenciais que um backup restaurado não trouxe e ninguém preencheu. @type {string[]} */
  missingSecrets: [],

  actualBudget:  /** @type {any} */ ({}),
  pushover:      /** @type {any} */ ({}),
  llm:           /** @type {any} */ ({}),
  email:         /** @type {any} */ ({}),
  pluggy:        /** @type {any} */ ({}),
  notify:        /** @type {any} */ ({}),
  daemon:        /** @type {any} */ ({}),
  frontend:      /** @type {any} */ ({}),
  webpush:       /** @type {any} */ ({}),
  coingecko:     /** @type {any} */ ({}),
  captura:       /** @type {any} */ ({}),
  localization:  { locale: /** @type {'en'|'pt-BR'} */ ('pt-BR'), firstAccess: false },

  // Constantes de tuning interno — nunca precisaram de ajuste em produção, e
  // por isso não entraram no parameters.json (seriam 10 controles a mais numa
  // tela que ninguém usaria). Editar aqui caso um dia seja necessário.
  limits: {
    // ~2 anos: o razão deste orçamento começa em jan/2025, e o card Patrimônio
    // do Histórico é a referência visual da projeção de horizonte longo.
    netWorthHistoryMonths: 25,
    avgSpendingMonths:     3,
    staleAccountDays:      5,
    expenseFlowThresholdPct: 0.02,
    aheadOfPaceThreshold:  0.15,
    categorizeWindowDays:  30,
    bankQuietStart:        0,
    bankQuietEnd:          6,
    // Conferência do líquido do holerite contra o crédito no extrato.
    payslipNetToleranceCents: 100,
    payslipNetWindowDays:  3,
  },
};

/**
 * Deriva as listas de conta por nome a partir de `contas[]`.
 *
 * A lista é chaveada por ID (é ele que sobrevive a uma renomeação no app do
 * Actual), mas o código que consome ainda pergunta por nome — `Set.has(nome)`,
 * `WHERE name = ?`. As derivadas abaixo preservam esse contrato; a Fase 3 é que
 * troca os consumidores para resolverem por ID.

 *
 * @param {any[]} contas
 */
function _projectAccounts(contas) {
  const lista = Array.isArray(contas) ? contas.filter(c => c && typeof c === 'object') : [];

  /** @type {Record<string, number>} */
  const overdraftLimits = {};
  const overdraftAccounts = [];
  const creditCardAccounts = [];
  const loanAccounts = [];
  const pluggyAccounts = [];
  let investmentAccountName = '';
  let savingsAccountName = '';

  for (const conta of lista) {
    const rotulo = _str(conta.rotulo, '');
    if (!rotulo) continue;
    const papel = _str(conta.papel, d('contas[].papel'));

    if (papel === 'cartao')       creditCardAccounts.push(rotulo);
    if (papel === 'emprestimo')   loanAccounts.push(rotulo);
    if (papel === 'investimento') investmentAccountName = rotulo;
    if (papel === 'reserva')      savingsAccountName = rotulo;

    if (_bool(conta.pluggy, d('contas[].pluggy'))) pluggyAccounts.push(rotulo);

    // `chequeEspecial: 0` é conta com cheque especial SEM limite monitorado —
    // o mesmo que `OVERDRAFT_ACCOUNTS=Nome` sem `:limite`. Ausente/null é conta
    // sem cheque especial. Distinguir os dois importa: o primeiro reclassifica
    // saldo negativo para OVERDRAFT:, o segundo mantém BALANCE_NEGATIVE:.
    const limite = conta.chequeEspecial;
    if (typeof limite === 'number' && Number.isFinite(limite) && limite >= 0) {
      overdraftAccounts.push(rotulo);
      if (limite > 0) overdraftLimits[rotulo] = Math.round(limite);
    }
  }

  return {
    accounts: lista
      .filter(c => _str(c.id, '') && _str(c.rotulo, ''))
      .map(c => ({ id: _str(c.id, ''), name: _str(c.rotulo, '') })),
    // A lista normalizada, com o papel preservado. É por ela que
    // `actual/accounts.js` resolve rótulo configurado → nome vivo do orçamento;
    // as listas por nome abaixo são derivadas e sobrevivem só porque o código a
    // jusante ainda pergunta por nome.
    contas: lista
      .filter(c => _str(c.id, '') && _str(c.rotulo, ''))
      .map(c => {
        const papel = _str(c.papel, d('contas[].papel'));
        const limite = c.chequeEspecial;
        return {
          id:     _str(c.id, ''),
          rotulo: _str(c.rotulo, ''),
          papel,
          pluggy:  _bool(c.pluggy, d('contas[].pluggy')),
          extratoDiaUtil: _bool(c.extratoDiaUtil, d('contas[].extratoDiaUtil')),
          chequeEspecial: typeof limite === 'number' && Number.isFinite(limite) && limite >= 0
            ? Math.round(limite) : null,
          chequeEspecialModo: c.chequeEspecialModo === 'manual' ? 'manual' : d('contas[].chequeEspecialModo'),
          // Limite manual do cartão (na moeda da conta), usado só quando a
          // Pluggy não informa limite. Ausente/null = limite não informado.
          limiteCartao: typeof c.limiteCartao === 'number' && Number.isFinite(c.limiteCartao) && c.limiteCartao >= 0
            ? Math.round(c.limiteCartao) : null,
          // Contrapartida da patrocinadora (razão; 1 = 100%) e teto mensal em centavos.
          // Ausente/0 é sem contrapartida; teto ausente é sem limite.
          contrapartida: typeof c.contrapartida === 'number' && Number.isFinite(c.contrapartida) && c.contrapartida > 0
            ? c.contrapartida : 0,
          contrapartidaTeto: typeof c.contrapartidaTeto === 'number' && Number.isFinite(c.contrapartidaTeto) && c.contrapartidaTeto >= 0
            ? Math.round(c.contrapartidaTeto) : null,
          dividaId: typeof c.dividaId === 'string' && c.dividaId ? c.dividaId : null,
          investimentoItemIds: Array.isArray(c.investimentoItemIds)
            ? c.investimentoItemIds.filter(id => typeof id === 'string' && id) : [],
        };
      }),
    overdraftAccounts, overdraftLimits, creditCardAccounts, loanAccounts,
    pluggyAccounts, investmentAccountName, savingsAccountName,
  };
}

/**
 * Seção `llm`: o principal na projeção plana (`apiKey`, `model`…) e todos os provedores,
 * já resolvidos, em `providers` (a reserva sai daí).
 * @param {Record<string, any>} llm  `llm` do parameters.json
 */
function _projectLlm(llm) {
  const providerId = (/** @type {any} */ value, /** @type {string} */ fallback) =>
    LLM_PROVIDERS.includes(value) ? value : fallback;
  const provider = providerId(_str(llm.provider, d('llm.provider')), 'anthropic');
  // Reserva: nenhuma por padrão; a igual ao principal não é reserva de nada.
  const backupRaw = providerId(_str(llm.backupProvider, ''), '');
  const backupProvider = backupRaw === provider ? '' : backupRaw;

  // Tudo o que uma chamada precisa de UM provedor, já resolvido (o principal e a reserva
  // saem daqui; a projeção plana abaixo continua sendo a do principal).
  const providers = Object.fromEntries(LLM_PROVIDERS.map(id => [id, resolveLlmProvider(llm, id)]));
  const primary = providers[provider];

  const autoCategorize = _str(llm.autoCategorize, d('llm.autoCategorize')) === 'apply' ? 'apply' : 'off';
  const minConfidence  = _str(llm.autoCategorizeMinConfidence, d('llm.autoCategorizeMinConfidence')).toLowerCase();

  return {
    provider,
    backupProvider,
    providers,
    autoCategorize,
    autoCategorizeMinConfidence: ['alta', 'média', 'media', 'baixa'].includes(minConfidence)
      ? minConfidence : d('llm.autoCategorizeMinConfidence'),
    suggestPayees:        _bool(llm.suggestPayees, d('llm.suggestPayees')),
    apiKey:        primary.apiKey,
    model:         primary.model,
    fallbackModel: primary.fallbackModel,
    baseUrl:       primary.baseUrl,
    openaiBaseUrl: provider === 'openai' ? primary.baseUrl : '',
  };
}

/**
 * Projeção PURA: transforma o JSON na forma que o código consome, sem julgar.
 *
 * Quem julga é `validateParameters` (config/config-schema.js), e só ele — duas
 * implementações produziriam duas respostas para "esta configuração está boa?".
 * Aqui todo valor impróprio simplesmente cai no default, para que o objeto
 * exportado seja sempre utilizável mesmo enquanto `setupNeeded` é true; é o que
 * mantém o servidor HTTP de pé para servir a tela de conserto.
 *
 * @param {Record<string, any>} p  parameters.json (ou {} quando ausente)
 */
function _project(p) {
  const actual  = p.actual     && typeof p.actual     === 'object' ? p.actual     : {};
  const cats    = p.categorias && typeof p.categorias === 'object' ? p.categorias : {};
  const plano   = p.plano      && typeof p.plano      === 'object' ? p.plano      : {};
  const auto    = p.autotransferencia && typeof p.autotransferencia === 'object' ? p.autotransferencia : {};
  const fc      = p.forecast   && typeof p.forecast   === 'object' ? p.forecast   : {};
  const llm     = p.llm        && typeof p.llm        === 'object' ? p.llm        : {};
  const email   = p.email      && typeof p.email      === 'object' ? p.email      : {};
  const pluggy  = p.pluggy     && typeof p.pluggy     === 'object' ? p.pluggy     : {};
  const push    = p.pushover   && typeof p.pushover   === 'object' ? p.pushover   : {};
  const notify  = p.notify     && typeof p.notify     === 'object' ? p.notify     : {};
  const daemon  = p.daemon     && typeof p.daemon     === 'object' ? p.daemon     : {};
  const front   = p.frontend   && typeof p.frontend   === 'object' ? p.frontend   : {};
  const gecko   = p.coingecko  && typeof p.coingecko  === 'object' ? p.coingecko  : {};
  const webpush = p.webpush    && typeof p.webpush    === 'object' ? p.webpush    : {};
  const captura = p.captura    && typeof p.captura    === 'object' ? p.captura    : {};
  const mcp     = p.mcp        && typeof p.mcp        === 'object' ? p.mcp        : {};
  const contas = _projectAccounts(p.contas);

  // ── Actual Budget ──────────────────────────────────────────────────────────
  const selfTransferLinkRaw = _str(auto.modo, d('autotransferencia.modo'));

  const actualBudget = {
    serverURL: _str(actual.serverUrl, ''),
    password:   _str(actual.password, ''),
    apiKey:     _str(actual.apiKey, ''),
    budgetId:   _str(actual.budgetId, ''),
    budgetName: _str(actual.budgetName, ''),
    publicUrl:     _str(actual.publicUrl, ''),
    sdkAutoRepair: _bool(actual.sdkAutoRepair, d('actual.sdkAutoRepair')),
    envelopeStartMonth: _str(actual.envelopeDesde, d('actual.envelopeDesde')),
    // Caminhos de disco continuam no .env: variam por máquina.
    dataDir:      env('AB_DATA_DIR', path.join(CACHE_DIR, 'actual-budget')),
    directDbPath: env('AB_DIRECT_DB_PATH', ''),

    accounts:              contas.accounts,
    contas:                contas.contas,
    investmentAccountName: contas.investmentAccountName,
    savingsAccountName:    contas.savingsAccountName,

    // Categoria e conta são chaves INDEPENDENTES. No `.env` a categoria herdava
    // do nome da conta quando ausente, e mexer num mexia no outro por tabela —
    // armadilha registrada no CLAUDE.md. Aqui não há fallback cruzado.
    investmentCategoryName: _ref(cats.investimento) ?? '',
    savingsCategoryName:    _ref(cats.reserva) ?? '',
    travelAllowanceCategory: _ref(cats.diariasViagem),
    workTravelCategory:      _ref(cats.viagensTrabalho),

    investmentTarget: _num(plano.investmentTarget, d('plano.investmentTarget')),
    savingsTarget:    _num(plano.savingsTarget, d('plano.savingsTarget')),
    // Margem em centavos: null é não definida, diferente de zero escolhido.
    safetyMarginModo: plano.safetyMarginModo ?? d('plano.safetyMarginModo'),
    safetyMargin:     _num(plano.safetyMargin, d('plano.safetyMargin')),

    // Referências CRUAS: string ou `{id, rotulo, tipo}`. Quem resolve contra o
    // orçamento vivo é `actual/categories.js` — consumidor que compare com nome
    // precisa passar por `resolveCategories`/`resolveCategoryNames`, nunca ler
    // daqui direto. `transferencia` fica em `_list` de propósito: são substrings
    // comparadas em minúsculas contra nome de grupo, não referência a resolver.
    fixedCategories:           _refList(cats.fixos,      d('categorias.fixos')),
    guiltFreeCategories:       _refList(cats.gastoLivre,  d('categorias.gastoLivre')),
    recurringIncomeCategories: _refList(cats.receitaRecorrente, d('categorias.receitaRecorrente')),
    debtCategories:            _refList(cats.dividas,    d('categorias.dividas')),
    irpfHealthCategories:      _refList(cats.irpfSaude,       d('categorias.irpfSaude')),
    irpfEducationCategories:   _refList(cats.irpfInstrucao,   d('categorias.irpfInstrucao')),
    irpfPensionCategories:     _refList(cats.irpfPrevidencia, d('categorias.irpfPrevidencia')),
    transferGroupPatterns:     _list(cats.transferencia, d('categorias.transferencia'))
      .map(s => s.toLowerCase()),
    envelopeDailyCategories:   _categoryPairs(cats.envelopeDiario),

    fixedRatioMax:       _num(plano.fixedRatioMax,       d('plano.fixedRatioMax')),
    guiltFreeRatioMax:   _num(plano.guiltFreeRatioMax,   d('plano.guiltFreeRatioMax')),
    investmentRatioMin:  _num(plano.investmentRatioMin,  d('plano.investmentRatioMin')),
    savingsRatioMin:     _num(plano.savingsRatioMin,     d('plano.savingsRatioMin')),
    extraordinarioReservaPct:      _num(plano.extraordinarioReservaPct,      d('plano.extraordinarioReservaPct')),
    extraordinarioInvestimentoPct: _num(plano.extraordinarioInvestimentoPct, d('plano.extraordinarioInvestimentoPct')),
    extraordinarioGastoLivrePct:   _num(plano.extraordinarioGastoLivrePct,   d('plano.extraordinarioGastoLivrePct')),
    reserveTargetMonths: _num(plano.reserveTargetMonths, d('plano.reserveTargetMonths')),
    // Retorno real anual (decimal) da projeção de horizonte longo. 0 = acumulação
    // pura, sem precisão inventada.
    expectedRealReturn:  _num(plano.expectedRealReturn, d('plano.expectedRealReturn')),

    // Timeout por conta no bank sync. Constante: nunca precisou de ajuste em produção.
    bankSyncTimeoutMs:  30000,

    // Pares categoria→agendamento. Normalizado para o mesmo formato de antes.
    cadenceFollows: (Array.isArray(fc.cadenceFollows) ? fc.cadenceFollows : [])
      .filter(par => par && typeof par === 'object')
      .map(par => ({ category: _str(par.category, ''), schedule: _str(par.schedule, '') }))
      .filter(par => par.category && par.schedule),

    // CPF/CNPJ normalizados para dígitos — o match em actual/transfers.js
    // compara contra o imported_payee também normalizado.
    selfTransferDocuments: _list(auto.documentos, d('autotransferencia.documentos'))
      .map(s => s.replace(/\D/g, ''))
      .filter(Boolean),
    // Valor fora do domínio cai em 'off': projeção não julga, mas também não
    // pode inventar um modo de escrita que ninguém pediu.
    selfTransferLink: selfTransferLinkRaw === 'apply' ? 'apply' : 'off',

    overdraftAccounts:  contas.overdraftAccounts,
    overdraftLimits:    contas.overdraftLimits,
    creditCardAccounts: contas.creditCardAccounts,
    loanAccounts:       contas.loanAccounts,
  };

  // ── LLM ────────────────────────────────────────────────────────────────────
  const llmProjected = _projectLlm(llm);

  // ── Notificações ───────────────────────────────────────────────────────────
  // Canal inválido cai no default com WARN, e não em erro de configuração: o
  // sistema segue notificando por um canal razoável em vez de parar.
  // A lista de tipos, o canal padrão e as escolhas de cada um vêm do schema —
  // repeti-los aqui era a terceira cópia (schema, este objeto e o PARAMETERS.md).
  // Relatório não tem Pushover: valor que o pede fica só com o canal que o
  // relatório tem (`both` → `email`, `pushover` → `off`), que é o que o daemon
  // já entregava — cair no default passaria a mandar e-mail que nunca saía.
  /** @type {Record<string, string>} */
  const notifyProjected = {};
  for (const spec of require('./config-schema.js').allVars()) {
    if (!spec.path.startsWith('notify.')) continue;
    const tipo = spec.path.slice('notify.'.length);
    const def = d(spec.path);
    const valor = _str(notify[tipo], def);
    const semPushover = { both: 'email', pushover: 'off' }[valor];
    if (spec.choices.includes(valor)) {
      notifyProjected[tipo] = valor;
    } else if (semPushover && spec.choices.includes(semPushover)) {
      console.error(`[WARN] notify.${tipo}="${valor}": este relatório não sai por Pushover. `
        + `Usando "${semPushover}" — salve a Configuração para gravar.`);
      notifyProjected[tipo] = semPushover;
    } else {
      console.error(`[WARN] notify.${tipo}="${valor}" inválido. Usando padrão "${def}".`);
      notifyProjected[tipo] = def;
    }
  }

  // ── Web Push ───────────────────────────────────────────────────────────────
  // O par de chaves e o `subject` são validados na CARGA (pelo schema), não no
  // envio: um subject torto só apareceria como 403 BadJwtToken vindo da Apple,
  // dentro de um tick, sem dizer qual é o problema.
  const webpushDetail = _str(webpush.detail, d('webpush.detail'));

  const publicUrl = _str(front.publicUrl, d('frontend.publicUrl')).replace(/\/$/, '');

  return {
    actualBudget,
    pushover: {
      user:  _str(push.user, ''),
      token: _str(push.token, ''),
    },
    coingecko: {
      apiKey: _str(gecko.apiKey, '').trim(),
    },
    llm: llmProjected,
    email: {
      smtpHost: _str(email.smtpHost, ''),
      smtpPort: _num(email.smtpPort, d('email.smtpPort')),
      smtpUser: _str(email.smtpUser, ''),
      smtpPass: _str(email.smtpPass, ''),
      from:     _str(email.from, ''),
      to:       _str(email.to, ''),
      // Mesma base de `frontend.publicUrl` — os e-mails de relatório usam para
      // os links "Detalhe no dashboard".
      publicUrl,
    },
    pluggy: {
      // `null` e não '' porque é assim que o código a jusante testa presença.
      clientId:     _str(pluggy.clientId, '')     || null,
      clientSecret: _str(pluggy.clientSecret, '') || null,
      // ISO da geração do secret (vencimento = +180 dias); vazio = vencimento presumido.
      clientSecretCriadoEm: _str(pluggy.clientSecretCriadoEm, '') || null,
      // Contas do Actual marcadas em `contas[].pluggy`: separam o import
      // Pluggy do restante (SimpleFIN etc.) no bank sync. Vazio = todas as
      // contas vão pelo caminho Pluggy.
      accounts: contas.pluggyAccounts,
      // IDs das conexões originais na API oficial, copiados manualmente do
      // Dashboard/Passport (a API pessoal não lista itens). Complementam o
      // catálogo persistido; não substituem um catálogo válido.
      itemIds: _list(pluggy.itemIds, d('pluggy.itemIds')),
      // Vínculo próprio do Actual+: conta Pluggy → conta do orçamento. Nunca vai ao Actual.
      vinculos: normalizeVinculos(pluggy.vinculos),
    },
    notify: notifyProjected,
    daemon: {
      tickCapMinutes: 600,
      tickMinSeconds: 10,
      syncWindows:      _fullSyncHours(daemon.syncWindows),
      // Default é a faixa 8–18 INTEIRA, não lista vazia: vazia significa
      // "tick leve desligado", e uma chave ausente num arquivo editado à mão
      // não pode desligar em silêncio o que o CLAUDE.md descreve como o
      // caminho normal de notificação. Para desligar, grave `[]`.
      lightSyncWindows: _hours(daemon.lightSyncWindows, d('daemon.lightSyncWindows')),
    },
    frontend: {
      // As cinco do .env são o caminho de recuperação: servem a própria página
      // onde o resto se conserta. No JSON, um save ruim trancaria o usuário fora.
      enable:       env('FRONTEND_ENABLE', '0') === '1',
      host:         env('FRONTEND_HOST', '0.0.0.0'),
      port:         _num(env('FRONTEND_PORT', ''), 8765),
      passwordHash: env('FRONTEND_PASSWORD_HASH', ''),
      trustProxy:   env('FRONTEND_TRUST_PROXY', '0') === '1',
      sessionDays:  _num(front.sessionDays, d('frontend.sessionDays')),
      publicUrl,
    },
    // URL própria do conector (vazia = a do app); os e-mails seguem em `frontend.publicUrl`.
    mcp: { publicUrl: _str(mcp.publicUrl, d('mcp.publicUrl')) },
    captura: {
      // Teto por compra em centavos e janela do aviso de "sem par". A captura
      // não grava acima do teto: é o limite que impede um Atalho mal montado de
      // lançar um valor absurdo no orçamento.
      valorMax:   _num(captura.valorMax, d('captura.valorMax')),
      diasSemPar: _num(captura.diasSemPar, d('captura.diasSemPar')),
      // Link opcional do Atalho compartilhado. Fica no config para o painel
      // oferecer "Instalar Atalho pronto" sem embutir um endereço fixo no HTML.
      atalhoUrl:  _str(captura.atalhoUrl, d('captura.atalhoUrl')),
    },
    webpush: {
      enable:     _bool(webpush.enable, d('webpush.enable')),
      publicKey:  _str(webpush.publicKey, ''),
      privateKey: _str(webpush.privateKey, ''),
      subject:    _str(webpush.subject, ''),
      detail:     webpushDetail === 'discreet' ? 'discreet' : d('webpush.detail'),
    },
    localization: { locale: configuredLocale(p.localization?.locale) || d('localization.locale') },
  };
}

/**
 * Conector MCP ligado: pedido em `mcp.enabled`, com a URL pública EFETIVA
 * (`mcp.publicUrl`, ou `frontend.publicUrl` quando aquela está vazia) https sem
 * caminho — o emissor do OAuth é a origem — e fora do modo demonstração.
 * @param {Record<string, any>} p
 * @returns {boolean}
 */
function _projectMcpEnabled(p) {
  const pedido = _bool(p.mcp && typeof p.mcp === 'object' ? p.mcp.enabled : undefined, d('mcp.enabled'));
  return pedido && !config.demo.enabled && isMcpPublicUrl(effectiveMcpPublicUrl(p));
}

/**
 * Senha da interface: hash explícito no .env, senão a credencial do volume.
 * Credencial ilegível não derruba o daemon — desliga só a interface
 * (`credentialsError`) e as tarefas agendadas seguem; voltar à senha inicial
 * entregaria a instalação a quem chegasse primeiro.
 */
function _projectFrontendCredentials() {
  const explicitHash = env('FRONTEND_PASSWORD_HASH', '');
  let credentials = null;
  config.frontend.credentialsError = '';
  if (!explicitHash) {
    try { credentials = readCredentials(CACHE_DIR); }
    catch (e) { config.frontend.credentialsError = e instanceof Error ? e.message : String(e); }
  }
  config.frontend.passwordHash = explicitHash || credentials?.passwordHash || '';
  // No demo a senha é fixa (`actualplus`) e nunca há troca obrigatória: quem
  // abre a demonstração não é convidado a escolher senha.
  config.frontend.mustChangePassword = !config.demo.enabled && config.frontend.enable && !explicitHash
    && !config.frontend.credentialsError && (!credentials || credentials.mustChangePassword);
}

/**
 * Reprojeta a config a partir do disco, MUTANDO o objeto exportado in place.
 *
 * In place e não substituição porque módulos guardam referência ao namespace
 * (`const ab = config.actualBudget`): trocar o objeto deixaria essas cópias
 * apontando para a config velha. Nenhuma chave some entre projeções — a
 * projeção sempre devolve o conjunto completo — então `Object.assign` basta.
 *
 * Só três lugares no código leem config no load do módulo, e nenhum deles é
 * afetado: lib/state.js e lib/locks.js pegam CACHE_DIR (que vem do .env) e
 * integrations/llm/index.js escolhe o adapter por chamada.
 *
 * @returns {{setupNeeded: boolean, errors: {path: string, message: string, code?: string | null, params?: Record<string, any>}[]}}
 */
function reloadParameters() {
  const loaded = loadParameters();
  // Persiste a limpeza das credenciais legadas da Pluggy (GitHub/TOTP e
  // conexões do runner). Falha de escrita não impede a projeção: a leitura já
  // devolveu a cópia sem eles.
  if (loaded.migrated && loaded.data && !isReadOnlyDomain()) {
    try { require('../lib/parameters.js').saveParameters(loaded.data); }
    catch { /* somente leitura ou disco cheio: a projeção segue sem os campos */ }
  }
  Object.assign(config.localization, resolveInstallation(loaded, path.dirname(parametersFile()), Boolean(env('FRONTEND_PASSWORD_HASH', ''))));
  // Arquivo ilegível é UM erro, e não a enxurrada que a validação produziria
  // sobre um objeto vazio: "não consegui ler o arquivo" é acionável, "faltam 12
  // campos" num arquivo que nem existe, não.
  // `code` separa o arquivo que ainda não existe (a Configuração inicial o cria)
  // do arquivo ilegível, o único que a Configuração inicial precisa avisar.
  /** @type {{path: string, message: string, code?: string | null, params?: Record<string, any>, messageCode?: string}[]} */
  const errors = loaded.data === null
    ? [{ path: '', code: loaded.problem, params: loaded.issue?.params, messageCode: loaded.issue?.code,
      message: /** @type {string} */ (loaded.error) }]
    : validateParameters(loaded.data);

  const projected = _project(loaded.data || {});
  for (const [ns, valores] of Object.entries(projected)) {
    if (ns !== 'localization') Object.assign(/** @type {any} */ (config)[ns], valores);
  }

  config.demo.enabled = require('../lib/demo.js').enabled();
  config.mcp.enabled = _projectMcpEnabled(loaded.data || {});
  _projectFrontendCredentials();
  if (config.frontend.mustChangePassword) {
    errors.push({ path: '', code: 'config.validation.firstPassword', params: {},
      message: 'Escolha uma nova senha no primeiro acesso.' });
  }
  config.configErrors = errors;
  config.missingSecrets = credenciaisFaltantes(loaded.data);
  config.setupNeeded  = errors.length > 0;
  return { setupNeeded: config.setupNeeded, errors };
}

/**
 * Aborta quando a config não está utilizável. Chamado no topo do caminho de
 * sync — o tick e o one-shot da CLI —, nunca na subida do daemon/HTTP: lá o
 * processo precisa continuar de pé justamente para servir a tela de conserto.
 * @param {string} [contexto]
 */
function assertConfigured(contexto = 'Este comando') {
  if (!config.setupNeeded) return;
  const lista = config.configErrors
    .map(e => `  • ${e.path ? `${e.path}: ` : ''}${e.message}`)
    .join('\n');
  throw new Error(
    `${contexto} exige uma configuração válida, e ela tem ${config.configErrors.length} problema(s):\n${lista}\n\n` +
    `Corrija em /configuracao (frontend web) ou editando ${parametersFile()}.`
  );
}

reloadParameters();

// `_project` sai exportado para o guardião de default (tests/config-defaults.test.js)
// poder projetar um `{}` sem depender de haver ou não um parameters.json em
// disco. Nome com underscore: é superfície de teste, não API.
module.exports = Object.assign(config, { reloadParameters, assertConfigured, _project });
