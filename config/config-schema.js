// @ts-check
'use strict';
const net = require('net');
const { defaultContext, issue, presentIssue } = require('./config-messages.js');
// =============================================================
//  SCHEMA — fonte única de validação, documentação e formulário
// =============================================================
//
// Descreve cada chave do `parameters.json` por CAMINHO (`plano.fixedRatioMax`),
// e não mais por nome de variável de ambiente. Três consumidores, um arquivo:
//
//   1. `validateParameters()` — chamado na carga (config/config.js) e no
//      `PUT /api/config`. É o ÚNICO validador: `config.js` virou projeção pura,
//      sem regra de validação própria, para não haver duas respostas para
//      "esta configuração está boa?".
//   2. A página /configuracao, que monta o formulário a partir daqui —
//      `label`, `hint`, `type`, `choices`, `dataSource`, e a arrumação da
//      página: `tab`, `question`, `tier` e `control`.
//   3. `scripts/generate-parameters-doc.js`, que gera o PARAMETERS.md.
//
// Os `hint` carregam a documentação que morava nos comentários do
// `.env.example`. Foi de propósito: comentário de arquivo de exemplo não chega
// a quem edita pela web, e duas cópias da mesma explicação divergem.
//
// DINHEIRO ESTÁ SEMPRE EM CENTAVOS no arquivo. `unit: 'BRL'` diz ao formulário
// para exibir e aceitar reais; a conversão mora na página, num lugar só.

/**
 * @typedef {'text'|'url'|'email'|'password'|'number'|'money'|'percent'|'hours'
 *   |'list'|'enum'|'boolean'|'accounts'|'pairs'|'categoryPairs'
 *   |'refList'|'ref'} VarType
 *
 * `refList`/`ref` referenciam grupo ou categoria do orçamento. Aceitam as DUAS
 * formas para sempre: string (o nome literal, que é o que se digita ao editar o
 * arquivo à mão) e `{id, rotulo, tipo}` (que sobrevive a uma renomeação no app
 * do Actual). Ver actual/categories.js.
 *
 * `choices` fecha o domínio e o validador recusa o que estiver fora. ID de
 * modelo de LLM NUNCA é `choices`: em 13/08/2026 o schema saiu com um enum de
 * modelos Claude 4.x, uma instalação usava um modelo fora da lista, e o daemon
 * subiu com os ticks pausados anunciando "configuração incompleta" sobre uma
 * config que estava certa. O provedor lança modelo novo o tempo todo. Por isso
 * o campo de modelo é `dataSource: 'llmModels'`: a TELA oferece só a lista viva
 * da conta (`GET /api/config/llm-models`), e o validador continua aceitando
 * qualquer texto — a lista pode estar indisponível na hora do save.
 *
 * @typedef {object} SchemaVar
 * @property {string} path            caminho no JSON, em notação de ponto
 * @property {VarType} type
 * @property {boolean} [required]
 * @property {boolean} [nonEmpty]    lista: ausente vale o default, `[]` é recusada
 * @property {boolean} [secret]       nunca volta ao browser em GET /api/config
 * @property {any} [default]
 * @property {string} [hint]
 * @property {(v:any, p?:any)=>string|null} [validate]
 * @property {(v:any)=>import('./config-messages.js').ValidationIssue|null} [validateIssue]
 * @property {string[]} [choices]   domínio FECHADO: valor fora dele é erro
 * @property {Record<string, string>} [choiceLabels] como a tela diz cada valor do enum
 * @property {number} [min]
 * @property {number} [max]
 * @property {string} [label]
 * @property {{path: string, equals?: any, notEquals?: any, default?: any}|Array<{path: string, equals?: any, notEquals?: any, default?: any}>} [showWhen]
 *   condição visual; preserva o valor oculto. Lista = basta uma valer;
 *   `default` vale quando o campo da condição ainda não tem valor
 * @property {string} [group]          provedor de LLM dono do campo (a tela agrupa sob o nome dele)
 * @property {string} [when]          quando a notificação dispara
 * @property {string} [dataSource]    lista que alimenta o campo (do orçamento, ou `llmModels`)
 * @property {'income'|'expense'} [categoryKind] seletor de uma categoria por ID
 * @property {'anthropic'|'openai'|'deepseek'|'custom'} [llmProvider] de qual provedor vem a lista `llmModels`
 * @property {'BRL'|'percent'} [unit]
 * @property {SchemaTier} [tier]     onde o campo aparece; obrigatório fora de `rowVars`
 * @property {'slider'|'switch'|'chip'|'chipList'} [control] controle que substitui o campo de texto
 *   (`chip`: categoria escolhida num seletor em forma de chip; `chipList`: lista de categorias em chips)
 * @property {'fixos'|'guilt'|'inv'|'res'} [entity] cor do slider, a da entidade (`--seg-*`)
 * @property {number} [sliderMax]     fim do slider quando o validador não tem `max`
 * @property {string} [controlLabel]  rótulo curto na linha do controle (o cartão já diz o assunto)
 * @property {string} [caption]       uma linha sob o rótulo do interruptor: o que ele faz
 * @property {boolean} [requiresRestart]
 * @property {string[]} [pairedWith] obrigatório em `secret`: destino ou par público da
 *   credencial (`[]` se não tem). Restaurar um backup nunca mistura os dois lados do par
 * @property {SchemaVar[]} [rowVars]  colunas, quando type === 'accounts'
 *
 * `tier` é a triagem da página: `core` fica à vista, `connection` aparece
 * atrás do "Editar" do cartão de conexão, `advanced` só pelo menu ⋯ ou pela
 * busca. Não muda validação nem default — só onde o campo mora na tela.
 *
 * @typedef {'core'|'connection'|'advanced'} SchemaTier
 * @typedef {'plano'|'contas'|'automacao'|'avisos'|'conexoes'|'sistema'} SchemaTab
 *
 * @typedef {object} SchemaSection
 * @property {string} id              chave estável do cartão na página
 * @property {string} section         nome do assunto (PARAMETERS.md, busca)
 * @property {SchemaTab} tab
 * @property {string} question        título do cartão, escrito como pergunta
 * @property {string} description
 * @property {SchemaVar[]} vars
 * @property {'pillarBoard'|'channelMatrix'|'capturaPanel'|'mcpPanel'} [control] o cartão inteiro é um controle só
 */

const CANAIS = ['pushover', 'email', 'both', 'off'];
/** Relatório é HTML com gráfico: só o e-mail entrega. O Pushover corta em 1024 caracteres. */
const CANAIS_RELATORIO = ['email', 'off'];
/** Como a tela diz cada canal (a matriz, a busca e o diálogo de salvar). */
const CANAL_LABELS = { pushover: "schema.choices.channels.pushover", email: "schema.choices.channels.email", both: "schema.choices.channels.both", off: "schema.choices.channels.off" };
/** Enum liga/desliga que o arquivo escreve como off/apply. */
const APPLY_LABELS = { off: "schema.choices.toggle.off", apply: "schema.choices.toggle.apply" };

/** Papéis de conta. `patrimonio`, `fgts` e `previdencia` são os ilíquidos: entram no patrimônio, fora da
 * reserva e do "posso gastar". `fgts` e `previdencia` são contas off-budget alimentadas pelo holerite
 * (`previdencia` pode estar em várias contas). */
const PAPEIS = ['corrente', 'cartao', 'emprestimo', 'reserva', 'investimento', 'patrimonio', 'fgts', 'previdencia'];
const PAPEL_LABELS = {
  corrente: "schema.choices.roles.corrente", cartao: "schema.choices.roles.cartao", emprestimo: "schema.choices.roles.emprestimo",
  reserva: "schema.choices.roles.reserva", investimento: "schema.choices.roles.investimento", patrimonio: "schema.choices.roles.patrimonio",
  fgts: "schema.choices.roles.fgts", previdencia: "schema.choices.roles.previdencia",
};

/** Faixas IPv4 que não saem da rede local/interna: loopback, privadas, link-local e CGNAT (Tailscale). */
function _isInternalIPv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Host em que `http://` é aceitável: não sai da máquina nem da rede local/interna.
 * Loopback, IPv4 privado, link-local, CGNAT/Tailscale (100.64/10), IPv6 ULA
 * (`fc00::/7`, inclusive o `fd7a:` do Tailscale) e link-local (`fe80::/10`),
 * `localhost`/`*.localhost`, nome sem ponto (serviço do Docker: `actual`) e
 * `host.docker.internal` (o host do Docker visto de dentro do container).
 * @param {string} hostname  como `new URL().hostname` devolve (IPv6 entre colchetes)
 * @returns {boolean}
 */
function _isInternalHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(host)) return _isInternalIPv4(host);
  if (net.isIPv6(host)) {
    if (host === '::1') return true;
    const mapped = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mapped) {
      const [hi, lo] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)];
      return _isInternalIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const first = host.startsWith('::') ? 0 : parseInt(host.split(':')[0], 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return host === 'localhost' || host.endsWith('.localhost') || !host.includes('.')
    || host === 'host.docker.internal';
}

/** Provedores de LLM. O principal é `llm.provider`; a reserva, `llm.backupProvider`. */
const LLM_PROVIDERS = ['anthropic', 'openai', 'deepseek', 'custom'];
/** Plataforma oficial da DeepSeek (API compatível com a da OpenAI). Fixa: não é campo da tela. */
const LLM_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

/** Campos de um provedor só aparecem se ele é o principal OU a reserva.
 * @param {string} id @returns {Array<{path: string, equals: string, default: string}>} */
function llmShownFor(id) {
  return [{ path: 'llm.provider', equals: id, default: 'anthropic' }, { path: 'llm.backupProvider', equals: id, default: '' }];
}

/**
 * URL do LLM customizado: só http:// ou https://, em qualquer host — o servidor local
 * (Ollama, LM Studio, llama.cpp, vLLM) vive em `localhost`, IP da rede local ou nome interno.
 * @param {string} valor  URL já validada como URL
 * @returns {import('./config-messages.js').ValidationIssue|null}
 */
function customUrlIssue(valor) {
  const url = new URL(valor);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return issue('llmUrlScheme');
  return url.hostname ? null : issue('url', { value: valor });
}

/**
 * Um provedor de LLM já resolvido, a partir do `llm` CRU do parameters.json (ou do
 * formulário): URL base, chave, modelos e, no Customizado, o tempo limite em ms.
 * O principal e a reserva passam por aqui; é a mesma projeção que a chamada usa.
 * @param {any} llm  `llm` cru
 * @param {string} id
 * @returns {Record<string, any>}
 */
function resolveLlmProvider(llm, id) {
  const raw = llm && typeof llm === 'object' && llm[id] && typeof llm[id] === 'object' ? llm[id] : {};
  const str = (/** @type {any} */ value, /** @type {string} */ fallback) =>
    typeof value === 'string' ? value : fallback;
  const timeoutSec = typeof raw.timeoutSec === 'number' && Number.isFinite(raw.timeoutSec)
    ? raw.timeoutSec : defaultFor('llm.custom.timeoutSec');
  return {
    id,
    apiKey:        str(raw.apiKey, ''),
    model:         str(raw.model, defaultFor(`llm.${id}.model`) || ''),
    fallbackModel: id === 'custom' ? '' : str(raw.fallbackModel, defaultFor(`llm.${id}.fallbackModel`) || ''),
    baseUrl:       id === 'openai' ? str(raw.baseUrl, defaultFor('llm.openai.baseUrl'))
      : id === 'deepseek' ? LLM_DEEPSEEK_BASE_URL
        : id === 'custom' ? str(raw.baseUrl, '') : '',
    ...(id === 'custom' ? { timeoutMs: Math.round(timeoutSec * 1000), displayName: str(raw.displayName, '') } : {}),
  };
}

/**
 * Conexão que o SISTEMA abre (servidor do Actual, API de LLM) — não link que o
 * navegador segue. `https://` sempre; `http://` só dentro da rede local/interna,
 * onde o tráfego não cruza a internet (no Docker, `http://actual:5006`).
 * @param {string} valor  URL já validada como URL
 * @returns {import('./config-messages.js').ValidationIssue|null}
 */
function connectionUrlIssue(valor) {
  const url = new URL(valor);
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && _isInternalHost(url.hostname)) return null;
  return issue('connectionUrl');
}

/** Link de compartilhamento do Atalhos: só o host do iCloud e a pasta
 * `shortcuts`. O formato é validado aqui porque o painel transforma o valor em
 * botão "Instalar Atalho pronto"; qualquer outra URL viraria um link arbitrário
 * na tela de configuração.
 * @param {string} valor
 * @returns {import('./config-messages.js').ValidationIssue|null}
 */
function shortcutShareIssue(valor) {
  if (typeof valor !== 'string' || !/^https:\/\/www\.icloud\.com\/shortcuts\/[A-Za-z0-9_-]+\/?$/.test(valor.trim())) {
    return issue('shortcutUrl', { value: valor });
  }
  return null;
}

/**
 * Valida uma lista de horas no formato COMPACTO (`"8-18"`, `"7,13"`, `"off"`).
 *
 * O arquivo guarda a lista já expandida, mas o formulário aceita a forma
 * compacta — 11 horas seguidas digitadas uma a uma convidam a erro que ninguém
 * percebe (hora faltando não quebra nada, só deixa de sincronizar). Este
 * validador governa essa entrada, e precisa aceitar exatamente o que
 * `parseSyncWindows` (scripts/migrate-env-to-parameters.js) entende: um
 * validador mais estrito faria o formulário recusar um valor que o daemon
 * aceita, e o usuário não teria como saber quem está certo.
 * @param {string} v
 * @returns {import('./config-messages.js').ValidationIssue|null}
 */
function compactHoursIssue(v) {
  if (!v) return null;
  if (String(v).trim().toLowerCase() === 'off') return null;
  const partes = String(v).split(',').map(p => p.trim()).filter(Boolean);
  for (const parte of partes) {
    const faixa = parte.match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (faixa) {
      const ini = Number(faixa[1]), fim = Number(faixa[2]);
      if (ini < 0 || fim > 23) return issue('hourRange', { value: parte });
      if (ini > fim) return issue('hourOrder', { value: parte });
      continue;
    }
    const n = Number(parte);
    if (!Number.isInteger(n) || n < 0 || n > 23) return issue('hourCompact', { value: parte });
  }
  return null;
}

/**
 * As abas da página, pela INTENÇÃO de quem abre — não pela arquitetura. Eram
 * Conexão, Comportamento, Integrações e Sistema, e a primeira coisa que a página
 * mostrava era a URL do servidor. Aqui também manda o `PARAMETERS.md`.
 * @type {{id: SchemaTab, label: string}[]}
 */
const TAB_KEYS = [
  { id: 'plano', label: "schema.tabs.plano.label" },
  { id: 'contas', label: "schema.tabs.contas.label" },
  { id: 'automacao', label: "schema.tabs.automacao.label" },
  { id: 'avisos', label: "schema.tabs.avisos.label" },
  { id: 'conexoes', label: "schema.tabs.conexoes.label" },
  { id: 'sistema', label: "schema.tabs.sistema.label" },
];

/** @type {SchemaSection[]} */
const SCHEMA_KEYS = [
  {
    id: 'plano',
    section: "schema.sections.plano.section",
    tab: 'plano',
    question: "schema.sections.plano.question",
    description: "schema.sections.plano.description",
    vars: [
      {
        path: 'plano.fixedRatioMax', type: 'percent', default: 0.70, min: 0, max: 1,
        tier: 'core', control: 'slider', entity: 'fixos',
        label: "schema.fields.plano.fixedRatioMax.label", controlLabel: "schema.fields.plano.fixedRatioMax.controlLabel",
        hint: "schema.fields.plano.fixedRatioMax.hint",
      },
      {
        path: 'plano.guiltFreeRatioMax', type: 'percent', default: 0.20, min: 0, max: 1,
        tier: 'core', control: 'slider', entity: 'guilt',
        label: "schema.fields.plano.guiltFreeRatioMax.label", controlLabel: "schema.fields.plano.guiltFreeRatioMax.controlLabel",
        hint: "schema.fields.plano.guiltFreeRatioMax.hint",
      },
      {
        path: 'plano.savingsRatioMin', type: 'percent', default: 0, min: 0, max: 1,
        tier: 'core', control: 'slider', entity: 'res',
        label: "schema.fields.plano.savingsRatioMin.label", controlLabel: "schema.fields.plano.savingsRatioMin.controlLabel",
        hint: "schema.fields.plano.savingsRatioMin.hint",
      },
      {
        path: 'plano.investmentRatioMin', type: 'percent', default: 0, min: 0, max: 1,
        tier: 'core', control: 'slider', entity: 'inv',
        label: "schema.fields.plano.investmentRatioMin.label", controlLabel: "schema.fields.plano.investmentRatioMin.controlLabel",
        hint: "schema.fields.plano.investmentRatioMin.hint",
      },
      {
        path: 'plano.extraordinarioReservaPct', type: 'percent', default: 0.5, min: 0, max: 1,
        tier: 'advanced',
        label: "schema.fields.plano.extraordinarioReservaPct.label", controlLabel: "schema.fields.plano.extraordinarioReservaPct.controlLabel",
        hint: "schema.fields.plano.extraordinarioReservaPct.hint",
      },
      {
        path: 'plano.extraordinarioInvestimentoPct', type: 'percent', default: 0.3, min: 0, max: 1,
        tier: 'advanced',
        label: "schema.fields.plano.extraordinarioInvestimentoPct.label", controlLabel: "schema.fields.plano.extraordinarioInvestimentoPct.controlLabel",
        hint: "schema.fields.plano.extraordinarioInvestimentoPct.hint",
      },
      {
        path: 'plano.extraordinarioGastoLivrePct', type: 'percent', default: 0.2, min: 0, max: 1,
        tier: 'advanced',
        label: "schema.fields.plano.extraordinarioGastoLivrePct.label", controlLabel: "schema.fields.plano.extraordinarioGastoLivrePct.controlLabel",
        hint: "schema.fields.plano.extraordinarioGastoLivrePct.hint",
      },
    ],
  },

  {
    id: 'reserva',
    section: "schema.sections.reserva.section",
    tab: 'plano',
    question: "schema.sections.reserva.question",
    description: "schema.sections.reserva.description",
    vars: [
      {
        path: 'plano.reserveTargetMonths', type: 'number', default: 6, min: 1,
        tier: 'core', control: 'slider', entity: 'res', sliderMax: 24,
        label: "schema.fields.plano.reserveTargetMonths.label", controlLabel: "schema.fields.plano.reserveTargetMonths.controlLabel",
        hint: "schema.fields.plano.reserveTargetMonths.hint",
      },
      {
        path: 'plano.savingsTarget', type: 'money', default: 0, min: 0, unit: 'BRL', tier: 'advanced',
        label: "schema.fields.plano.savingsTarget.label",
        hint: "schema.fields.plano.savingsTarget.hint",
      },
      {
        path: 'plano.investmentTarget', type: 'money', default: 0, min: 0, unit: 'BRL', tier: 'advanced',
        label: "schema.fields.plano.investmentTarget.label",
        hint: "schema.fields.plano.investmentTarget.hint",
      },
    ],
  },

  {
    id: 'folga',
    section: "schema.sections.folga.section",
    tab: 'plano',
    question: "schema.sections.folga.question",
    description: "schema.sections.folga.description",
    vars: [
      {
        path: 'plano.safetyMarginModo', type: 'enum', choices: ['manual', 'agendado', 'media'], default: 'manual', tier: 'core',
        choiceLabels: { manual: 'schema.fields.plano.safetyMarginModo.choices.manual',
          agendado: 'schema.fields.plano.safetyMarginModo.choices.agendado', media: 'schema.fields.plano.safetyMarginModo.choices.media' },
        label: 'schema.fields.plano.safetyMarginModo.label',
        hint: 'schema.fields.plano.safetyMarginModo.hint',
      },
      {
        // `null` declarado: sem valor é "margem não definida", nunca zero presumido.
        path: 'plano.safetyMargin', type: 'money', default: null, min: 0, unit: 'BRL', tier: 'core',
        label: "schema.fields.plano.safetyMargin.label",
        hint: "schema.fields.plano.safetyMargin.hint",
      },
    ],
  },

  {
    id: 'projecao',
    section: "schema.sections.projecao.section",
    tab: 'plano',
    question: "schema.sections.projecao.question",
    description: "schema.sections.projecao.description",
    vars: [
      {
        path: 'plano.expectedRealReturn', type: 'percent', default: 0, min: 0, max: 0.2, tier: 'advanced',
        label: "schema.fields.plano.expectedRealReturn.label",
        hint: "schema.fields.plano.expectedRealReturn.hint",
      },
      {
        path: 'forecast.cadenceFollows', type: 'pairs', default: [], tier: 'advanced',
        label: "schema.fields.forecast.cadenceFollows.label",
        hint: "schema.fields.forecast.cadenceFollows.hint",
      },
    ],
  },

  {
    id: 'contas',
    section: "schema.sections.contas.section",
    tab: 'contas',
    question: "schema.sections.contas.question",
    description: "schema.sections.contas.description",
    vars: [
      {
        path: 'contas', type: 'accounts', required: true, tier: 'core',
        label: "schema.fields.contas.label",
        dataSource: 'accountPairs',
        hint: "schema.fields.contas.hint",
        rowVars: [
          { path: 'id', type: 'text', required: true, label: "schema.fields.contas.rows.id.label" },
          { path: 'rotulo', type: 'text', required: true, label: "schema.fields.contas.rows.rotulo.label" },
          {
            path: 'papel', type: 'enum', choices: PAPEIS, choiceLabels: PAPEL_LABELS, default: 'corrente', label: "schema.fields.contas.rows.papel.label",
            hint: "schema.fields.contas.rows.papel.hint",
          },
          {
            path: 'chequeEspecial', type: 'money', min: 0, unit: 'BRL', label: "schema.fields.contas.rows.chequeEspecial.label",
            hint: "schema.fields.contas.rows.chequeEspecial.hint",
          },
          {
            path: 'chequeEspecialModo', type: 'enum', choices: ['auto', 'manual'], default: 'auto',
            choiceLabels: { auto: "schema.fields.contas.rows.chequeEspecialModo.choices.auto", manual: "schema.fields.contas.rows.chequeEspecialModo.choices.manual" },
            label: "schema.fields.contas.rows.chequeEspecialModo.label",
            hint: "schema.fields.contas.rows.chequeEspecialModo.hint",
          },
          {
            path: 'limiteCartao', type: 'money', min: 0,
            label: "schema.fields.contas.rows.limiteCartao.label",
            hint: "schema.fields.contas.rows.limiteCartao.hint",
          },
          {
            path: 'contrapartida', type: 'percent', min: 0, max: 2, default: 0,
            label: "schema.fields.contas.rows.contrapartida.label",
            hint: "schema.fields.contas.rows.contrapartida.hint",
          },
          {
            path: 'contrapartidaTeto', type: 'money', min: 0, unit: 'BRL',
            label: "schema.fields.contas.rows.contrapartidaTeto.label",
            hint: "schema.fields.contas.rows.contrapartidaTeto.hint",
          },
          {
            path: 'pluggy', type: 'boolean', default: false, label: "schema.fields.contas.rows.pluggy.label",
            hint: "schema.fields.contas.rows.pluggy.hint",
          },
          {
            path: 'extratoDiaUtil', type: 'boolean', default: false, label: "schema.fields.contas.rows.extratoDiaUtil.label",
            hint: "schema.fields.contas.rows.extratoDiaUtil.hint",
          },
          {
            path: 'dividaId', type: 'text', label: "schema.fields.contas.rows.dividaId.label",
            hint: "schema.fields.contas.rows.dividaId.hint",
          },
          {
            path: 'investimentoItemIds', type: 'list', default: [], label: "schema.fields.contas.rows.investimentoItemIds.label",
            hint: "schema.fields.contas.rows.investimentoItemIds.hint",
          },
        ],
      },
    ],
  },

  {
    id: 'pilares',
    section: "schema.sections.pilares.section",
    tab: 'contas',
    question: "schema.sections.pilares.question",
    control: 'pillarBoard',
    description: "schema.sections.pilares.description",
    vars: [
      {
        path: 'categorias.fixos', type: 'refList', default: [], tier: 'core',
        label: "schema.fields.categorias.fixos.label",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.fixos.hint",
      },
      {
        path: 'categorias.gastoLivre', type: 'refList', default: [], tier: 'core',
        label: "schema.fields.categorias.gastoLivre.label",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.gastoLivre.hint",
      },
    ],
  },

  {
    id: 'receita',
    section: "schema.sections.receita.section",
    tab: 'contas',
    question: "schema.sections.receita.question",
    description: "schema.sections.receita.description",
    vars: [
      {
        path: 'categorias.receitaRecorrente', type: 'refList', default: ['💼 Salário Líquido'],
        tier: 'core', control: 'chipList',
        label: "schema.fields.categorias.receitaRecorrente.label",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.receitaRecorrente.hint",
      },
    ],
  },

  {
    id: 'aporte',
    section: "schema.sections.aporte.section",
    tab: 'contas',
    question: "schema.sections.aporte.question",
    description: "schema.sections.aporte.description",
    vars: [
      {
        path: 'categorias.reserva', type: 'ref', tier: 'core', control: 'chip',
        label: "schema.fields.categorias.reserva.label", controlLabel: "schema.fields.categorias.reserva.controlLabel",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.reserva.hint",
      },
      {
        path: 'categorias.investimento', type: 'ref', tier: 'core', control: 'chip',
        label: "schema.fields.categorias.investimento.label", controlLabel: "schema.fields.categorias.investimento.controlLabel",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.investimento.hint",
      },
    ],
  },

  {
    id: 'viagens-trabalho',
    section: "schema.sections.workTrips.section",
    tab: 'contas',
    question: "schema.sections.workTrips.question",
    description: "schema.sections.workTrips.description",
    vars: [
      {
        path: 'categorias.diariasViagem', type: 'ref', tier: 'core', control: 'chip',
        dataSource: 'categoryList', categoryKind: 'income',
        label: "schema.fields.categorias.diariasViagem.label",
        hint: "schema.fields.categorias.diariasViagem.hint",
      },
      {
        path: 'categorias.viagensTrabalho', type: 'ref', tier: 'core', control: 'chip',
        dataSource: 'categoryList', categoryKind: 'expense',
        label: "schema.fields.categorias.viagensTrabalho.label",
        hint: "schema.fields.categorias.viagensTrabalho.hint",
      },
    ],
  },

  {
    id: 'categorias-tecnicas',
    section: "schema.sections.categorias-tecnicas.section",
    tab: 'contas',
    question: "schema.sections.categorias-tecnicas.question",
    description: "schema.sections.categorias-tecnicas.description",
    vars: [
      {
        path: 'categorias.transferencia', type: 'list', default: ['xfer'], tier: 'advanced',
        label: "schema.fields.categorias.transferencia.label",
        dataSource: 'groupList',
        hint: "schema.fields.categorias.transferencia.hint",
      },
      {
        path: 'categorias.dividas', type: 'refList', default: [], tier: 'advanced',
        label: "schema.fields.categorias.dividas.label",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.dividas.hint",
      },
      {
        path: 'categorias.irpfSaude', type: 'refList', default: [], tier: 'advanced',
        label: "schema.fields.categorias.irpfSaude.label",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.irpfSaude.hint",
      },
      {
        path: 'categorias.irpfInstrucao', type: 'refList', default: [], tier: 'advanced',
        label: "schema.fields.categorias.irpfInstrucao.label",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.irpfInstrucao.hint",
      },
      {
        path: 'categorias.irpfPrevidencia', type: 'refList', default: [], tier: 'advanced',
        label: "schema.fields.categorias.irpfPrevidencia.label",
        dataSource: 'categoryList',
        hint: "schema.fields.categorias.irpfPrevidencia.hint",
      },
    ],
  },

  {
    id: 'envelope',
    section: "schema.sections.envelope.section",
    tab: 'contas',
    question: "schema.sections.envelope.question",
    description: "schema.sections.envelope.description",
    vars: [
      {
        path: 'categorias.envelopeDiario', type: 'categoryPairs', default: [], tier: 'advanced',
        label: "schema.fields.categorias.envelopeDiario.label",
        dataSource: 'categoryPairs',
        hint: "schema.fields.categorias.envelopeDiario.hint",
      },
      {
        path: 'actual.envelopeDesde', type: 'text', default: '', tier: 'advanced',
        label: "schema.fields.actual.envelopeDesde.label",
        validateIssue: valor => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(valor))
          ? null : issue('yearMonth')),
        hint: "schema.fields.actual.envelopeDesde.hint",
      },
    ],
  },

  {
    id: 'daemon',
    section: "schema.sections.daemon.section",
    tab: 'automacao',
    question: "schema.sections.daemon.question",
    description: "schema.sections.daemon.description",
    vars: [
      {
        path: 'daemon.syncWindows', type: 'hours', default: [7, 13, 19, 22], tier: 'core',
        nonEmpty: true,
        label: "schema.fields.daemon.syncWindows.label",
        validateIssue: compactHoursIssue,
        hint: "schema.fields.daemon.syncWindows.hint",
      },
      {
        path: 'daemon.lightSyncWindows', type: 'hours', tier: 'core',
        default: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18],
        label: "schema.fields.daemon.lightSyncWindows.label",
        validateIssue: compactHoursIssue,
        hint: "schema.fields.daemon.lightSyncWindows.hint",
      },
    ],
  },

  {
    id: 'automacao',
    section: "schema.sections.automacao.section",
    tab: 'automacao',
    question: "schema.sections.automacao.question",
    description: "schema.sections.automacao.description",
    vars: [
      {
        path: 'autotransferencia.modo', type: 'enum', default: 'off', choices: ['off', 'apply'], choiceLabels: APPLY_LABELS,
        tier: 'core', control: 'switch',
        label: "schema.fields.autotransferencia.modo.label", caption: "schema.fields.autotransferencia.modo.caption",
        hint: "schema.fields.autotransferencia.modo.hint",
      },
      {
        path: 'autotransferencia.documentos', showWhen: { path: 'autotransferencia.modo', equals: 'apply' }, type: 'list', default: [], secret: true, pairedWith: [], tier: 'advanced',
        label: "schema.fields.autotransferencia.documentos.label",
        hint: "schema.fields.autotransferencia.documentos.hint",
      },
      {
        path: 'llm.autoCategorize', type: 'enum', default: 'off', choices: ['off', 'apply'], choiceLabels: APPLY_LABELS,
        tier: 'core', control: 'switch',
        label: "schema.fields.llm.autoCategorize.label", caption: "schema.fields.llm.autoCategorize.caption",
        hint: "schema.fields.llm.autoCategorize.hint",
      },
      {
        path: 'llm.autoCategorizeMinConfidence', showWhen: { path: 'llm.autoCategorize', equals: 'apply' }, type: 'enum', default: 'alta', tier: 'advanced',
        choices: ['alta', 'média', 'baixa'],
        choiceLabels: { alta: 'schema.fields.llm.autoCategorizeMinConfidence.choices.alta',
          média: 'schema.fields.llm.autoCategorizeMinConfidence.choices.média',
          baixa: 'schema.fields.llm.autoCategorizeMinConfidence.choices.baixa' },
        label: "schema.fields.llm.autoCategorizeMinConfidence.label", hint: "schema.fields.llm.autoCategorizeMinConfidence.hint",
      },
      {
        path: 'llm.suggestPayees', type: 'boolean', default: false, tier: 'core', control: 'switch',
        label: "schema.fields.llm.suggestPayees.label", caption: "schema.fields.llm.suggestPayees.caption",
        hint: "schema.fields.llm.suggestPayees.hint",
      },
    ],
  },

  {
    id: 'captura',
    section: "schema.sections.captura.section",
    tab: 'automacao',
    question: "schema.sections.captura.question",
    description: "schema.sections.captura.description",
    control: 'capturaPanel',
    vars: [
      {
        path: 'captura.valorMax', type: 'money', default: 5000000, min: 100, max: 100000000, unit: 'BRL', tier: 'core',
        label: "schema.fields.captura.valorMax.label",
        hint: "schema.fields.captura.valorMax.hint",
      },
      {
        path: 'captura.diasSemPar', type: 'number', default: 5, min: 1, max: 60, tier: 'core',
        label: "schema.fields.captura.diasSemPar.label",
        hint: "schema.fields.captura.diasSemPar.hint",
      },
      {
        path: 'captura.atalhoUrl', type: 'url', default: '', tier: 'core',
        label: "schema.fields.captura.atalhoUrl.label",
        hint: "schema.fields.captura.atalhoUrl.hint",
        validateIssue: shortcutShareIssue,
      },
    ],
  },

  {
    id: 'canais',
    section: "schema.sections.canais.section",
    tab: 'avisos',
    question: "schema.sections.canais.question",
    control: 'channelMatrix',
    description: "schema.sections.canais.description",
    vars: [
      { path: 'notify.morning',  type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.morning.label", when: "schema.fields.notify.morning.when", hint: "schema.fields.notify.morning.hint" },
      { path: 'notify.daily',    type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.daily.label", when: "schema.fields.notify.daily.when", hint: "schema.fields.notify.daily.hint" },
      { path: 'notify.weekly',   type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.weekly.label", when: "schema.fields.notify.weekly.when", hint: "schema.fields.notify.weekly.hint" },
      { path: 'notify.monthly',  type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.monthly.label", when: "schema.fields.notify.monthly.when", hint: "schema.fields.notify.monthly.hint" },
      { path: 'notify.big4',     type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.big4.label",       when: "schema.fields.notify.big4.when", hint: "schema.fields.notify.big4.hint" },
      { path: 'notify.spending', type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.spending.label", when: "schema.fields.notify.spending.when", hint: "schema.fields.notify.spending.hint" },
      { path: 'notify.budget',   type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.budget.label", when: "schema.fields.notify.budget.when", hint: "schema.fields.notify.budget.hint" },
      { path: 'notify.annual',   type: 'enum', default: 'email',    choices: CANAIS_RELATORIO, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.annual.label", when: "schema.fields.notify.annual.when", hint: "schema.fields.notify.annual.hint" },
      { path: 'notify.errors',   type: 'enum', default: 'pushover', choices: CANAIS, choiceLabels: CANAL_LABELS, tier: 'core', label: "schema.fields.notify.errors.label",      when: "schema.fields.notify.errors.when", hint: "schema.fields.notify.errors.hint" },
    ],
  },

  {
    id: 'email',
    section: "schema.sections.email.section",
    tab: 'avisos',
    question: "schema.sections.email.question",
    description: "schema.sections.email.description",
    vars: [
      { path: 'email.smtpHost', type: 'text', tier: 'connection', label: "schema.fields.email.smtpHost.label", hint: "schema.fields.email.smtpHost.hint" },
      { path: 'email.smtpPort', type: 'number', default: 587, min: 1, max: 65535, tier: 'connection', label: "schema.fields.email.smtpPort.label", hint: "schema.fields.email.smtpPort.hint" },
      { path: 'email.smtpUser', type: 'email', tier: 'connection', label: "schema.fields.email.smtpUser.label", hint: "schema.fields.email.smtpUser.hint" },
      { path: 'email.smtpPass', type: 'password', secret: true, pairedWith: ['email.smtpHost', 'email.smtpPort', 'email.smtpUser'], tier: 'connection', label: "schema.fields.email.smtpPass.label", hint: "schema.fields.email.smtpPass.hint" },
      { path: 'email.to', type: 'email', tier: 'connection', label: "schema.fields.email.to.label", hint: "schema.fields.email.to.hint" },
      { path: 'email.from', type: 'text', tier: 'advanced', label: "schema.fields.email.from.label", hint: "schema.fields.email.from.hint" },
    ],
  },

  {
    id: 'pushover',
    section: "schema.sections.pushover.section",
    tab: 'avisos',
    question: "schema.sections.pushover.question",
    description: "schema.sections.pushover.description",
    vars: [
      { path: 'pushover.user',  type: 'password', secret: true, pairedWith: [], tier: 'connection', label: "schema.fields.pushover.user.label",  hint: "schema.fields.pushover.user.hint" },
      { path: 'pushover.token', type: 'password', secret: true, pairedWith: [], tier: 'connection', label: "schema.fields.pushover.token.label", hint: "schema.fields.pushover.token.hint" },
    ],
  },

  {
    id: 'webpush',
    section: "schema.sections.webpush.section",
    tab: 'avisos',
    question: "schema.sections.webpush.question",
    description: "schema.sections.webpush.description",
    vars: [
      {
        path: 'webpush.enable', type: 'boolean', default: false, tier: 'core', control: 'switch',
        label: "schema.fields.webpush.enable.label", caption: "schema.fields.webpush.enable.caption",
        hint: "schema.fields.webpush.enable.hint",
      },
      {
        path: 'webpush.detail', showWhen: { path: 'webpush.enable', equals: true }, type: 'enum', default: 'full', choices: ['full', 'discreet'], tier: 'core',
        choiceLabels: { full: "schema.fields.webpush.detail.choices.full", discreet: "schema.fields.webpush.detail.choices.discreet" },
        label: "schema.fields.webpush.detail.label",
        hint: "schema.fields.webpush.detail.hint",
      },
      {
        path: 'webpush.publicKey', type: 'text', tier: 'advanced', label: "schema.fields.webpush.publicKey.label",
        hint: "schema.fields.webpush.publicKey.hint",
      },
      { path: 'webpush.privateKey', type: 'password', secret: true, pairedWith: ['webpush.publicKey'], tier: 'advanced', label: "schema.fields.webpush.privateKey.label", hint: "schema.fields.webpush.privateKey.hint" },
      {
        path: 'webpush.subject', type: 'text', tier: 'advanced', label: "schema.fields.webpush.subject.label",
        hint: "schema.fields.webpush.subject.hint",
      },
    ],
  },

  {
    id: 'actual',
    section: "schema.sections.actual.section",
    tab: 'conexoes',
    question: "schema.sections.actual.question",
    description: "schema.sections.actual.description",
    vars: [
      {
        path: 'actual.serverUrl', type: 'url', required: true, tier: 'connection',
        label: "schema.fields.actual.serverUrl.label",
        hint: "schema.fields.actual.serverUrl.hint",
        validateIssue: connectionUrlIssue,
      },
      {
        path: 'actual.password', type: 'password', secret: true, pairedWith: ['actual.serverUrl', 'actual.budgetName', 'actual.budgetId'], tier: 'connection',
        label: "schema.fields.actual.password.label",
        hint: "schema.fields.actual.password.hint",
      },
      {
        path: 'actual.apiKey', type: 'password', secret: true, pairedWith: ['actual.serverUrl', 'actual.budgetName', 'actual.budgetId'], tier: 'connection',
        label: "schema.fields.actual.apiKey.label",
        hint: "schema.fields.actual.apiKey.hint",
      },
      {
        path: 'actual.budgetName', type: 'text', requiresRestart: true, tier: 'connection',
        label: "schema.fields.actual.budgetName.label",
        hint: "schema.fields.actual.budgetName.hint",
      },
      {
        path: 'actual.budgetId', type: 'text', secret: true, pairedWith: ['actual.serverUrl', 'actual.budgetName'], requiresRestart: true, tier: 'advanced',
        label: "schema.fields.actual.budgetId.label",
        hint: "schema.fields.actual.budgetId.hint",
      },
      {
        path: 'actual.publicUrl', type: 'url', default: '', tier: 'advanced',
        label: "schema.fields.actual.publicUrl.label",
        hint: "schema.fields.actual.publicUrl.hint",
      },
      {
        path: 'actual.sdkAutoRepair', type: 'boolean', default: false, tier: 'advanced',
        label: "schema.fields.actual.sdkAutoRepair.label",
        hint: "schema.fields.actual.sdkAutoRepair.hint",
      },
    ],
  },

  {
    id: 'pluggy',
    section: "schema.sections.pluggy.section",
    tab: 'conexoes',
    question: "schema.sections.pluggy.question",
    description: "schema.sections.pluggy.description",
    vars: [
      {
        path: 'pluggy.clientId', type: 'text', tier: 'connection', label: "schema.fields.pluggy.clientId.label",
        hint: "schema.fields.pluggy.clientId.hint",
      },
      { path: 'pluggy.clientSecret', type: 'password', secret: true, pairedWith: ['pluggy.clientId'], tier: 'connection', label: "schema.fields.pluggy.clientSecret.label", hint: "schema.fields.pluggy.clientSecret.hint" },
      {
        path: 'pluggy.clientSecretCriadoEm', type: 'text', tier: 'connection',
        label: "schema.fields.pluggy.clientSecretCriadoEm.label",
        validateIssue: valor => (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(valor))
          && !Number.isNaN(Date.parse(String(valor))) ? null : issue('isoDate')),
        hint: "schema.fields.pluggy.clientSecretCriadoEm.hint",
      },
      {
        path: 'pluggy.itemIds', type: 'list', default: [], tier: 'advanced', label: "schema.fields.pluggy.itemIds.label",
        hint: "schema.fields.pluggy.itemIds.hint",
      },
    ],
  },

  {
    id: 'llm',
    section: "schema.sections.llm.section",
    tab: 'conexoes',
    question: "schema.sections.llm.question",
    description: "schema.sections.llm.description",
    vars: [
      {
        path: 'llm.provider', type: 'enum', default: 'anthropic', choices: LLM_PROVIDERS,
        choiceLabels: Object.fromEntries(LLM_PROVIDERS.map(id => [id, `schema.fields.llm.provider.choices.${id}`])),
        tier: 'connection', label: "schema.fields.llm.provider.label",
        hint: "schema.fields.llm.provider.hint",
      },
      {
        path: 'llm.backupProvider', type: 'enum', default: '', choices: ['', ...LLM_PROVIDERS],
        choiceLabels: { '': "schema.fields.llm.backupProvider.choices.none",
          ...Object.fromEntries(LLM_PROVIDERS.map(id => [id, `schema.fields.llm.provider.choices.${id}`])) },
        tier: 'connection', label: "schema.fields.llm.backupProvider.label",
        hint: "schema.fields.llm.backupProvider.hint",
      },
      { path: 'llm.anthropic.apiKey', group: 'anthropic', showWhen: llmShownFor('anthropic'), type: 'password', secret: true, pairedWith: [], tier: 'connection', label: "schema.fields.llm.anthropic.apiKey.label", hint: "schema.fields.llm.anthropic.apiKey.hint" },
      {
        path: 'llm.anthropic.model', group: 'anthropic', showWhen: llmShownFor('anthropic'), type: 'text', default: 'claude-opus-5-5', tier: 'connection',
        dataSource: 'llmModels', llmProvider: 'anthropic',
        label: "schema.fields.llm.anthropic.model.label",
        hint: "schema.fields.llm.anthropic.model.hint",
      },
      {
        path: 'llm.anthropic.fallbackModel', group: 'anthropic', showWhen: llmShownFor('anthropic'), type: 'text', default: '', tier: 'advanced',
        dataSource: 'llmModels', llmProvider: 'anthropic',
        label: "schema.fields.llm.anthropic.fallbackModel.label", hint: "schema.fields.llm.anthropic.fallbackModel.hint",
      },
      { path: 'llm.openai.apiKey', group: 'openai', showWhen: llmShownFor('openai'), type: 'password', secret: true, pairedWith: ['llm.openai.baseUrl'], tier: 'connection', label: "schema.fields.llm.openai.apiKey.label", hint: "schema.fields.llm.openai.apiKey.hint" },
      {
        path: 'llm.openai.model', group: 'openai', showWhen: llmShownFor('openai'), type: 'text', default: '', tier: 'connection',
        dataSource: 'llmModels', llmProvider: 'openai',
        label: "schema.fields.llm.openai.model.label",
        hint: "schema.fields.llm.openai.model.hint",
      },
      {
        path: 'llm.openai.fallbackModel', group: 'openai', showWhen: llmShownFor('openai'), type: 'text', default: '', tier: 'advanced',
        dataSource: 'llmModels', llmProvider: 'openai',
        label: "schema.fields.llm.openai.fallbackModel.label", hint: "schema.fields.llm.openai.fallbackModel.hint",
      },
      {
        path: 'llm.openai.baseUrl', group: 'openai', showWhen: llmShownFor('openai'), type: 'url', default: 'https://api.openai.com/v1', tier: 'advanced',
        label: "schema.fields.llm.openai.baseUrl.label", hint: "schema.fields.llm.openai.baseUrl.hint",
        validateIssue: connectionUrlIssue,
      },
      { path: 'llm.deepseek.apiKey', group: 'deepseek', showWhen: llmShownFor('deepseek'), type: 'password', secret: true, pairedWith: [], tier: 'connection', label: "schema.fields.llm.deepseek.apiKey.label", hint: "schema.fields.llm.deepseek.apiKey.hint" },
      {
        path: 'llm.deepseek.model', group: 'deepseek', showWhen: llmShownFor('deepseek'), type: 'text', default: '', tier: 'connection',
        dataSource: 'llmModels', llmProvider: 'deepseek',
        label: "schema.fields.llm.deepseek.model.label", hint: "schema.fields.llm.deepseek.model.hint",
      },
      {
        path: 'llm.deepseek.fallbackModel', group: 'deepseek', showWhen: llmShownFor('deepseek'), type: 'text', default: '', tier: 'advanced',
        dataSource: 'llmModels', llmProvider: 'deepseek',
        label: "schema.fields.llm.deepseek.fallbackModel.label", hint: "schema.fields.llm.deepseek.fallbackModel.hint",
      },
      {
        path: 'llm.custom.displayName', group: 'custom', showWhen: llmShownFor('custom'), type: 'text', default: '', tier: 'connection',
        label: "schema.fields.llm.custom.displayName.label", hint: "schema.fields.llm.custom.displayName.hint",
      },
      {
        path: 'llm.custom.baseUrl', group: 'custom', showWhen: llmShownFor('custom'), type: 'url', default: '', tier: 'connection',
        label: "schema.fields.llm.custom.baseUrl.label", hint: "schema.fields.llm.custom.baseUrl.hint",
        validateIssue: customUrlIssue,
      },
      {
        path: 'llm.custom.model', group: 'custom', showWhen: llmShownFor('custom'), type: 'text', default: '', tier: 'connection',
        dataSource: 'llmModels', llmProvider: 'custom',
        label: "schema.fields.llm.custom.model.label", hint: "schema.fields.llm.custom.model.hint",
      },
      { path: 'llm.custom.apiKey', group: 'custom', showWhen: llmShownFor('custom'), type: 'password', secret: true, pairedWith: ['llm.custom.baseUrl'], tier: 'connection', label: "schema.fields.llm.custom.apiKey.label", hint: "schema.fields.llm.custom.apiKey.hint" },
      {
        path: 'llm.custom.format', group: 'custom', showWhen: llmShownFor('custom'), type: 'enum', default: 'openai', choices: ['openai'],
        choiceLabels: { openai: "schema.fields.llm.custom.format.choices.openai" }, tier: 'advanced',
        label: "schema.fields.llm.custom.format.label", hint: "schema.fields.llm.custom.format.hint",
      },
      {
        path: 'llm.custom.timeoutSec', group: 'custom', showWhen: llmShownFor('custom'), type: 'number', default: 120, min: 5, max: 1800, tier: 'advanced',
        label: "schema.fields.llm.custom.timeoutSec.label", hint: "schema.fields.llm.custom.timeoutSec.hint",
      },
    ],
  },

  {
    id: 'coingecko',
    section: "schema.sections.coingecko.section",
    tab: 'conexoes',
    question: "schema.sections.coingecko.question",
    description: "schema.sections.coingecko.description",
    vars: [
      {
        path: 'coingecko.apiKey', type: 'password', secret: true, pairedWith: [], tier: 'connection',
        label: "schema.fields.coingecko.apiKey.label",
        hint: "schema.fields.coingecko.apiKey.hint",
      },
    ],
  },

  {
    id: 'aparencia',
    section: "schema.sections.aparencia.section",
    tab: 'sistema',
    question: "schema.sections.aparencia.question",
    description: "schema.sections.aparencia.description",
    vars: [
      {
        path: 'localization.locale', type: 'enum', default: 'pt-BR', tier: 'core',
        choices: ['en', 'pt-BR'], choiceLabels: { en: "schema.fields.localization.locale.choices.en", 'pt-BR': "schema.fields.localization.locale.choices.pt-BR" },
        label: "schema.fields.localization.locale.label",
        hint: "schema.fields.localization.locale.hint",
      },
    ],
  },

  {
    id: 'frontend',
    section: "schema.sections.frontend.section",
    tab: 'sistema',
    question: "schema.sections.frontend.question",
    description: "schema.sections.frontend.description",
    vars: [
      {
        path: 'frontend.publicUrl', type: 'url', default: '', tier: 'core',
        label: "schema.fields.frontend.publicUrl.label",
        hint: "schema.fields.frontend.publicUrl.hint",
      },
      {
        path: 'frontend.sessionDays', type: 'number', default: 7, min: 1, tier: 'core',
        label: "schema.fields.frontend.sessionDays.label",
        hint: "schema.fields.frontend.sessionDays.hint",
      },
    ],
  },

  {
    id: 'mcp',
    section: "schema.sections.mcp.section",
    tab: 'sistema',
    question: "schema.sections.mcp.question",
    description: "schema.sections.mcp.description",
    control: 'mcpPanel',
    vars: [
      {
        path: 'mcp.enabled', type: 'boolean', default: false, tier: 'core', control: 'switch',
        label: "schema.fields.mcp.enabled.label", caption: "schema.fields.mcp.enabled.caption",
        hint: "schema.fields.mcp.enabled.hint",
      },
      {
        path: 'mcp.publicUrl', type: 'url', default: '', tier: 'core',
        label: "schema.fields.mcp.publicUrl.label",
        hint: "schema.fields.mcp.publicUrl.hint",
      },
    ],
  },
];

/** Traduz apenas propriedades de apresentação, nunca defaults ou caminhos.
 * @template {SchemaVar|SchemaSection} T
 * @param {T} spec @param {ReturnType<typeof defaultContext>} context @returns {T} */
function localizeSpec(spec, context) {
  const result = { ...spec };
  for (const property of ['label', 'hint', 'when', 'controlLabel', 'caption', 'section', 'question', 'description']) {
    if (typeof spec[property] === 'string') result[property] = context.t('config:' + spec[property]);
  }
  if ('vars' in spec) Object.assign(result, { vars: spec.vars.map(v => localizeSpec(v, context)) });
  if ('rowVars' in spec) Object.assign(result, { rowVars: spec.rowVars.map(v => localizeSpec(v, context)) });
  if ('choices' in spec) Object.assign(result, { choices: spec.choices.slice() });
  if ('default' in spec) Object.assign(result, { default: structuredClone(spec.default) });
  if ('choiceLabels' in spec) Object.assign(result, { choiceLabels: Object.fromEntries(Object.entries(spec.choiceLabels)
    .map(([value, key]) => [value, context.t('config:' + key)])) });
  if ('validateIssue' in spec) Object.assign(result, { validate: value => {
    const problem = spec.validateIssue(value);
    return problem ? presentIssue(problem, context).message : null;
  } });
  return result;
}

/** @param {ReturnType<typeof defaultContext>} [context] */
function schemaForLocale(context = defaultContext()) {
  return { schema: SCHEMA_KEYS.map(spec => localizeSpec(spec, context)),
    tabs: TAB_KEYS.map(tab => ({ ...tab, label: context.t('config:' + tab.label) })) };
}

// Compatibilidade para documentação, logs/CLI e consumidores ainda não migrados.
const { schema: SCHEMA, tabs: TABS } = schemaForLocale();

/** @param {SchemaVar} spec @param {any} value
 * @param {ReturnType<typeof defaultContext>} [context] @returns {string|null} */
function validateValue(spec, value, context = defaultContext()) {
  const problem = validateValueIssue(spec, value);
  return problem ? presentIssue(problem, context).message : null;
}

/** @param {string} value @param {ReturnType<typeof defaultContext>} [context] */
function validateHorasCompactas(value, context = defaultContext()) {
  const problem = compactHoursIssue(value);
  return problem ? presentIssue(problem, context).message : null;
}

// ─── Validação ───────────────────────────────────────────────────────────────

/** @param {any} obj @param {string} path */
function getPath(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Campo "vazio" — ausente, nulo, string em branco ou lista sem itens. @param {any} v */
function isEmpty(v) {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}


/** `nonEmpty`: ausente vale o padrão, mas a lista sem itens não desliga nada.
 * @param {SchemaVar} spec @param {any} valor */
function emptyIssue(spec, valor) {
  if (spec.nonEmpty && Array.isArray(valor)) return issue('hoursRequired');
  return spec.required ? issue('required') : null;
}

/**
 * Valida um campo escalar contra a sua declaração.
 * @param {SchemaVar} spec @param {any} valor
 * @returns {import('./config-messages.js').ValidationIssue|null}
 */
function validateValueIssue(spec, valor) {
  if (spec.path === 'localization.locale' && valor === 'pt_BR') valor = 'pt-BR';
  if (isEmpty(valor)) return emptyIssue(spec, valor);

  switch (spec.type) {
    case 'url':
      if (typeof valor !== 'string') return issue('text');
      try { new URL(valor); } catch { return issue('url', { value: valor }); }
      break;
    case 'email':
    case 'text':
    case 'password':
      if (typeof valor !== 'string') return issue('text');
      break;
    case 'enum':
      if (!(spec.choices || []).includes(valor)) {
        return issue('enum', { choices: (spec.choices || []).filter(Boolean).join(', '), value: JSON.stringify(valor) });
      }
      break;
    case 'boolean':
      if (typeof valor !== 'boolean') return issue('boolean');
      break;
    case 'number':
    case 'money':
      if (typeof valor !== 'number' || !Number.isFinite(valor)) return issue('number');
      if (spec.min !== undefined && valor < spec.min) return issue('minimum', { limit: spec.min });
      if (spec.max !== undefined && valor > spec.max) return issue('maximum', { limit: spec.max });
      break;
    case 'percent':
      // Guardado como razão (0.7), mas a página edita percentual ("70"): o
      // limite sai na unidade que a pessoa digitou, com a razão entre parênteses
      // para quem edita o arquivo.
      if (typeof valor !== 'number' || !Number.isFinite(valor)) return issue('number');
      if (spec.min !== undefined && valor < spec.min) return issue('percentMinimum', { limit: spec.min });
      if (spec.max !== undefined && valor > spec.max) return issue('percentMaximum', { limit: spec.max });
      break;
    case 'list':
      if (!Array.isArray(valor) || valor.some(s => typeof s !== 'string')) {
        return issue('textList');
      }
      break;
    case 'ref':
    case 'refList': {
      const refs = spec.type === 'ref' ? [valor] : valor;
      if (spec.type === 'refList' && !Array.isArray(valor)) {
        return issue('referenceList');
      }
      for (const ref of refs) {
        if (typeof ref === 'string') continue;   // nome literal: sempre aceito
        if (!ref || typeof ref !== 'object') return issue('reference');
        if (typeof ref.id !== 'string' || !ref.id.trim()) return issue('referenceId');
        if (typeof ref.rotulo !== 'string' || !ref.rotulo.trim()) return issue('referenceLabel');
        if (ref.tipo !== undefined && ref.tipo !== 'grupo' && ref.tipo !== 'categoria') {
          return issue('referenceType');
        }
      }
      if (spec.type === 'refList') {
        const chaves = refs.map(ref => (typeof ref === 'string' ? ref : ref.id));
        if (new Set(chaves).size !== chaves.length) return issue('referenceDuplicate');
      }
      break;
    }
    case 'categoryPairs':
      if (!Array.isArray(valor) || valor.some(pair => !pair || typeof pair !== 'object'
        || typeof pair.id !== 'string' || !pair.id.trim()
        || typeof pair.rotulo !== 'string' || !pair.rotulo.trim())) {
        return issue('categoryId');
      }
      {
        const ids = valor.map(pair => pair.id.trim());
        if (new Set(ids).size !== ids.length) return issue('categoryDuplicate');
      }
      break;
    case 'hours':
      if (!Array.isArray(valor)) return issue('hours');
      for (const h of valor) {
        if (!Number.isInteger(h) || h < 0 || h > 23) return issue('hour', { value: h });
      }
      break;
    case 'pairs':
      if (!Array.isArray(valor)) return issue('pairs');
      for (const par of valor) {
        if (!par || typeof par !== 'object' || !par.category || !par.schedule) {
          return issue('pairFields');
        }
      }
      break;
    default:
      break;
  }

  if (spec.validateIssue) return spec.validateIssue(valor);
  if (spec.validate) {
    const detail = spec.validate(valor);
    return detail ? issue('custom', { detail }) : null;
  }
  return null;
}

/**
 * Regras do conjunto do LLM: reserva diferente do principal, o Customizado (principal ou
 * reserva) só vale com URL, e o provedor EM USO precisa de modelo — o padrão do schema
 * vale quando existe (Anthropic), e a chave de um provedor fora de uso pode ser salva.
 * @param {any} p
 * @returns {Array<import('./config-messages.js').ValidationIssue & {path: string}>}
 */
function validateLlmProviders(p) {
  const erros = [];
  const provider = getPath(p, 'llm.provider');
  const backup = getPath(p, 'llm.backupProvider');
  if (!isEmpty(backup) && backup === provider) {
    erros.push({ path: 'llm.backupProvider', ...issue('llmBackupSame') });
  }
  if (provider === 'custom' || backup === 'custom') {
    if (isEmpty(getPath(p, 'llm.custom.baseUrl'))) erros.push({ path: 'llm.custom.baseUrl', ...issue('required') });
  }
  /** @type {Record<string, string>} */
  const NOME = { anthropic: 'Anthropic', openai: 'OpenAI', deepseek: 'DeepSeek', custom: 'Customizado' };
  for (const id of LLM_PROVIDERS) {
    if (id !== provider && id !== backup) continue;
    const path = `llm.${id}.model`;
    const valor = getPath(p, path);
    // Ausente/vazio vale o default do schema: só a Anthropic tem um modelo padrão.
    const efetivo = isEmpty(valor) ? defaultFor(path) : valor;
    if (!isEmpty(efetivo)) continue;
    erros.push({ path, ...(id === 'custom'
      ? issue('llmModelRequired')
      : issue('llmChooseModel', { provider: NOME[id] })) });
  }
  return erros;
}

/**
 * Valida a lista de contas. As regras aqui não são de campo, são de CONJUNTO —
 * é por isso que não cabem numa declaração por caminho.
 * @param {any} contas
 * @returns {Array<import('./config-messages.js').ValidationIssue & {path: string}>}
 */
/** @param {any} conta @param {number} i @param {any[]} erros */
function validateCardLimit(conta, i, erros) {
  if (conta.limiteCartao !== undefined && conta.limiteCartao !== null
    && (typeof conta.limiteCartao !== 'number' || !Number.isFinite(conta.limiteCartao) || conta.limiteCartao < 0)) {
    erros.push({ path: `contas[${i}].limiteCartao`, ...issue('cardLimit') });
  }
}

function validateContas(contas) {
  const erros = [];
  if (!Array.isArray(contas) || contas.length === 0) {
    return [{ path: 'contas', ...issue('accounts') }];
  }

  const idsVistos = new Set();
  const rotulosVistos = new Set();
  const dividaIdsVistos = new Set();
  const investmentItemIdsVistos = new Set();
  contas.forEach((conta, i) => {
    if (!conta || typeof conta !== 'object') {
      erros.push({ path: `contas[${i}]`, ...issue('accountObject') });
      return;
    }
    if (isEmpty(conta.id)) erros.push({ path: `contas[${i}].id`, ...issue('accountId') });
    if (isEmpty(conta.rotulo)) erros.push({ path: `contas[${i}].rotulo`, ...issue('accountLabel') });
    if (conta.papel !== undefined && !PAPEIS.includes(conta.papel)) {
      erros.push({ path: `contas[${i}].papel`, ...issue('accountRole', { value: conta.papel, choices: PAPEIS.join(', ') }) });
    }
    if (conta.chequeEspecialModo !== undefined && !['auto', 'manual'].includes(conta.chequeEspecialModo)) {
      erros.push({ path: `contas[${i}].chequeEspecialModo`, ...issue('overdraftMode') });
    }
    if (conta.chequeEspecialModo === 'manual'
      && (typeof conta.chequeEspecial !== 'number' || !Number.isFinite(conta.chequeEspecial) || conta.chequeEspecial < 0)) {
      erros.push({ path: `contas[${i}].chequeEspecial`, ...issue('overdraftLimit') });
    }
    validateCardLimit(conta, i, erros);

    // Contrapartida e teto só fazem sentido na conta de previdência que recebe a rubrica.
    // Ausente equivale a 0 (sem contrapartida); o teto ausente é sem limite.
    const temContrapartida = conta.contrapartida !== undefined || conta.contrapartidaTeto !== undefined;
    if (temContrapartida && conta.papel !== 'previdencia') {
      erros.push({ path: `contas[${i}].contrapartida`, ...issue('contrapartidaRole') });
    }
    if (conta.contrapartida !== undefined
      && (typeof conta.contrapartida !== 'number' || !Number.isFinite(conta.contrapartida)
        || conta.contrapartida < 0 || conta.contrapartida > 2)) {
      erros.push({ path: `contas[${i}].contrapartida`, ...issue('contrapartidaRange') });
    }
    if (conta.contrapartidaTeto !== undefined && conta.contrapartidaTeto !== null
      && (typeof conta.contrapartidaTeto !== 'number' || !Number.isFinite(conta.contrapartidaTeto) || conta.contrapartidaTeto < 0)) {
      erros.push({ path: `contas[${i}].contrapartidaTeto`, ...issue('contrapartidaTeto') });
    }

    if (conta.dividaId !== undefined && conta.dividaId !== null) {
      if (typeof conta.dividaId !== 'string' || !conta.dividaId) {
        erros.push({ path: `contas[${i}].dividaId`, ...issue('debtId') });
      } else if (conta.papel !== 'emprestimo') {
        erros.push({ path: `contas[${i}].dividaId`, ...issue('debtRole') });
      } else {
        if (dividaIdsVistos.has(conta.dividaId)) {
          erros.push({ path: `contas[${i}].dividaId`, ...issue('debtDuplicate', { value: conta.dividaId }) });
        }
        dividaIdsVistos.add(conta.dividaId);
      }
    }

    if (conta.investimentoItemIds !== undefined) {
      if (!Array.isArray(conta.investimentoItemIds) || !conta.investimentoItemIds.every(id => typeof id === 'string' && id)) {
        erros.push({ path: `contas[${i}].investimentoItemIds`, ...issue('investmentIds') });
      } else if (conta.investimentoItemIds.length && conta.papel !== 'investimento' && conta.papel !== 'reserva') {
        erros.push({ path: `contas[${i}].investimentoItemIds`, ...issue('investmentRole') });
      } else {
        for (const itemId of conta.investimentoItemIds) {
          if (investmentItemIdsVistos.has(itemId)) {
            erros.push({ path: `contas[${i}].investimentoItemIds`, ...issue('investmentDuplicate', { value: itemId }) });
          }
          investmentItemIdsVistos.add(itemId);
        }
      }
    }

    // ID duplicado silenciaria uma conta inteira; rótulo duplicado colidiria no
    // netWorthHistory do state.json, que é chaveado por rótulo.
    if (conta.id) {
      if (idsVistos.has(conta.id)) erros.push({ path: `contas[${i}].id`, ...issue('accountIdDuplicate', { value: conta.id }) });
      idsVistos.add(conta.id);
    }
    if (conta.rotulo) {
      if (rotulosVistos.has(conta.rotulo)) erros.push({ path: `contas[${i}].rotulo`, ...issue('accountLabelDuplicate', { value: conta.rotulo }) });
      rotulosVistos.add(conta.rotulo);
    }
  });

  for (const papel of ['investimento', 'reserva']) {
    const quantas = contas.filter(c => c && c.papel === papel).length;
    if (quantas > 1) {
      erros.push({ path: 'contas', ...issue('pillarAccountMultiple', { count: quantas, role: papel }) });
    }
  }

  return erros;
}

/** Os quatro pilares do Plano Consciente, na ordem canônica. */
const PILLAR_RATIO_PATHS = [
  'plano.fixedRatioMax', 'plano.guiltFreeRatioMax',
  'plano.savingsRatioMin', 'plano.investmentRatioMin',
];

/** Divisão padrão da renda extraordinária: três percentuais que fecham 100%. */
const EXTRAORDINARY_SPLIT_PATHS = [
  'plano.extraordinarioReservaPct', 'plano.extraordinarioInvestimentoPct', 'plano.extraordinarioGastoLivrePct',
];

/** Soma da divisão extraordinária em pontos-base; `null` com valor inválido (o erro do campo já saiu).
 * @param {any} p @returns {number|null} */
function _extraordinarySplitBp(p) {
  let soma = 0;
  for (const path of EXTRAORDINARY_SPLIT_PATHS) {
    const gravado = getPath(p, path);
    const valor = isEmpty(gravado) ? defaultFor(path) : gravado;
    if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0 || valor > 1) return null;
    soma += Math.round(valor * 10000);
  }
  return soma;
}

/**
 * Soma dos tetos e pisos dos pilares em PONTOS-BASE inteiros (10000 = 100%). Em
 * float, 0.5 + 0.32 + 0.07 + 0.11 dá 1.0000000000000002 e reprovaria um plano
 * que fecha em 100%. Chave ausente soma o default. Valor inválido devolve `null`: o
 * erro daquele campo já foi dado, e somar lixo só repetiria a mensagem.
 * @param {any} p
 * @returns {number|null}
 */
function _pillarRatioSumBp(p) {
  let soma = 0;
  for (const path of PILLAR_RATIO_PATHS) {
    const gravado = getPath(p, path);
    const valor = isEmpty(gravado) ? defaultFor(path) : gravado;
    if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0 || valor > 1) return null;
    soma += Math.round(valor * 10000);
  }
  return soma;
}


/**
 * URL pública que serve de emissor OAuth do conector MCP: https e só a origem
 * (sem caminho, consulta ou fragmento), porque os metadados moram em
 * `/.well-known/` na raiz do domínio.
 * @param {unknown} value
 * @returns {boolean}
 */
function isMcpPublicUrl(value) {
  if (typeof value !== 'string') return false;
  let url;
  try { url = new URL(value.trim()); } catch { return false; }
  return url.protocol === 'https:' && !!url.hostname && ['', '/'].includes(url.pathname) && !url.search && !url.hash
    && !url.username && !url.password;
}

/**
 * URL pública efetiva do conector: `mcp.publicUrl` quando preenchida, senão
 * `frontend.publicUrl`. O campo próprio existe para quem publica só os caminhos
 * do MCP (túnel/proxy com lista fechada): trocar a URL do app quebraria os
 * links dos e-mails de relatório.
 * @param {any} p parameters.json
 * @returns {unknown}
 */
function effectiveMcpPublicUrl(p) {
  const own = getPath(p, 'mcp.publicUrl');
  return isEmpty(own) ? getPath(p, 'frontend.publicUrl') : own;
}

/**
 * Regras que envolvem MAIS DE UM campo. Uma declaração por caminho não as
 * expressa, e espalhá-las pelo código as tornaria invisíveis para o formulário.
 * @param {any} p
 * @returns {Array<import('./config-messages.js').ValidationIssue & {path: string}>}
 */
const IRPF_LISTS = ['categorias.irpfSaude', 'categorias.irpfInstrucao', 'categorias.irpfPrevidencia'];

/** Uma categoria (por ID ou por nome) só pode estar em uma das listas fiscais.
 * @param {any} p @returns {Array<import('./config-messages.js').ValidationIssue & {path: string}>} */
function validateIrpfLists(p) {
  const seen = new Set();
  for (const path of IRPF_LISTS) {
    const refs = getPath(p, path);
    const keys = (Array.isArray(refs) ? refs : []).map(ref => (typeof ref === 'string'
      ? [`nome:${ref}`] : [`id:${ref?.id}`, `rotulo:${ref?.rotulo}`]));
    const clash = keys.some(([main, label]) => seen.has(main)
      || (main.startsWith('nome:') && seen.has(main.replace('nome:', 'rotulo:')))
      || (label && seen.has(label.replace('rotulo:', 'nome:'))));
    if (clash) return [{ path, ...issue('irpfCategoryOverlap') }];
    for (const key of keys.flat()) seen.add(key);
  }
  return [];
}

function validateCrossField(p) {
  const erros = [];

  if (isEmpty(getPath(p, 'actual.budgetId')) && isEmpty(getPath(p, 'actual.budgetName'))) {
    erros.push({ path: 'actual.budgetId', ...issue('budget') });
  }

  if (getPath(p, 'webpush.enable') === true) {
    if (isEmpty(getPath(p, 'webpush.publicKey')) || isEmpty(getPath(p, 'webpush.privateKey'))) {
      erros.push({ path: 'webpush.publicKey', ...issue('vapidKeys') });
    }
    const { isValidSubject } = require('../integrations/webpush/vapid.js');
    if (!isValidSubject(getPath(p, 'webpush.subject'))) {
      erros.push({ path: 'webpush.subject', ...issue('vapidSubject') });
    }
  }

  if (getPath(p, 'mcp.enabled') === true) {
    const own = getPath(p, 'mcp.publicUrl');
    if (isEmpty(own)) {
      if (!isMcpPublicUrl(getPath(p, 'frontend.publicUrl'))) {
        erros.push({ path: 'mcp.enabled', ...issue('mcpPublicUrl') });
      }
    } else if (!isMcpPublicUrl(own)) {
      erros.push({ path: 'mcp.publicUrl', ...issue('mcpPublicUrl') });
    }
  }

  if (isEmpty(getPath(p, 'actual.password')) && isEmpty(getPath(p, 'actual.apiKey'))) {
    erros.push({ path: 'actual.password', ...issue('actualCredential') });
  }

  erros.push(...validateLlmProviders(p), ...validateIrpfLists(p));

  const soma = _pillarRatioSumBp(p);
  if (soma != null && soma > 10000) {
    erros.push({
      path: 'plano.fixedRatioMax',
      ...issue('pillarTotal', { basisPoints: soma }),
    });
  }

  const divisao = _extraordinarySplitBp(p);
  if (divisao != null && divisao !== 10000) {
    erros.push({
      path: EXTRAORDINARY_SPLIT_PATHS[0],
      ...issue('extraordinarySplitTotal', { basisPoints: divisao }),
    });
  }

  // `modo: apply` EXIGIA ao menos um documento configurado. Deixou de exigir
  // quando o gatilho passou a ser a classificação da Pluggy: manter a regra
  // recusaria uma configuração que funciona perfeitamente, e o usuário não teria
  // como descobrir que o campo virou opcional.

  return erros;
}

/**
 * Valida o parameters.json inteiro.
 *
 * Único validador do projeto: `config/config.js` é projeção pura e chama esta
 * função; o `PUT /api/config` chama a mesma. Duas implementações produziriam
 * duas respostas para "esta configuração está boa?", e o usuário não teria como
 * saber qual vale.
 *
 * `notify.*` é a exceção deliberada: canal inválido NÃO é erro de configuração,
 * cai no padrão com aviso no log (ver config/config.js). Parar de notificar por
 * causa de um typo é pior do que notificar pelo canal errado.
 *
 * @param {Record<string, any>} parameters
 * @param {ReturnType<typeof defaultContext>} [context]
 */
function validateParameters(parameters, context = defaultContext()) {
  const erros = [];
  const p = parameters && typeof parameters === 'object' ? parameters : {};

  for (const secao of SCHEMA_KEYS) {
    for (const spec of secao.vars) {
      if (spec.path.startsWith('notify.')) continue;
      if (spec.type === 'accounts') {
        erros.push(...validateContas(getPath(p, spec.path)));
        continue;
      }
      const papel = spec.path === 'categorias.reserva' ? 'reserva'
        : spec.path === 'categorias.investimento' ? 'investimento' : null;
      const required = papel && Array.isArray(p.contas) && p.contas.some(c => c?.papel === papel);
      const problema = validateValueIssue(required ? { ...spec, required: true } : spec, getPath(p, spec.path));
      if (problema) erros.push({ path: spec.path, ...problema });
    }
  }

  erros.push(...validateCrossField(p));
  return erros.map(problem => ({ ...problem, ...presentIssue(problem, context) }));
}

/**
 * Índice caminho → `default`, construído UMA vez.
 *
 * Existe porque o default deste projeto morava em duas tabelas: aqui e nos
 * literais de `config/config.js` (`_num(plano.fixedRatioMax, 0.70)`). As duas
 * coincidiam por disciplina, não por construção — e já haviam divergido em
 * `categorias.transferencia` (aqui `['xfer']`, lá `[]`), que é o parâmetro cuja
 * lista vazia faz o grupo Xfers entrar em despesa operacional no app inteiro.
 *
 * `config.js` agora lê daqui. Um caminho sem `default` declarado não entra no
 * índice: `defaultFor` devolve `undefined`, que é diferente de `null` e de
 * lista vazia — a distinção que `chequeEspecial` depende para separar "não tem
 * cheque especial" de "tem, sem limite".
 * @type {Map<string, any>|null}
 */
let _defaults = null;

function _defaultsIndex() {
  if (_defaults) return _defaults;
  _defaults = new Map();
  for (const spec of allVars()) {
    if ('default' in spec) _defaults.set(spec.path, spec.default);
    for (const row of spec.rowVars || []) {
      if ('default' in row) _defaults.set(`${spec.path}[].${row.path}`, row.default);
    }
  }
  return _defaults;
}

/**
 * Default declarado para um caminho, ou `undefined` se o schema não declara um.
 *
 * Devolve uma CÓPIA de valor composto: o default de lista é um literal do
 * módulo, e entregar a referência deixaria um consumidor mutá-lo para todos os
 * outros — inclusive para a próxima projeção.
 * @param {string} path @returns {any}
 */
function defaultFor(path) {
  const valor = _defaultsIndex().get(path);
  return Array.isArray(valor) ? valor.slice() : valor;
}

/** Todo caminho que declara default. @returns {string[]} */
function defaultPaths() {
  return [..._defaultsIndex().keys()];
}

/** Toda declaração, achatada. Usado pelo formulário e pelo gerador de doc. */
function allVars() {
  return SCHEMA.flatMap(s => s.vars);
}

/** Caminhos marcados como segredo — nunca voltam ao browser. @returns {Set<string>} */
function secretPaths() {
  const set = new Set();
  for (const spec of allVars()) {
    if (spec.secret) set.add(spec.path);
    for (const row of spec.rowVars || []) if (row.secret) set.add(`${spec.path}[].${row.path}`);
  }
  return set;
}

// Objeto, e não `module.exports = SCHEMA` com funções penduradas no array: o
// híbrido tipava mal (o tsc via só o array) e escondia que este módulo faz duas
// coisas — descrever e validar.
module.exports = {
  isMcpPublicUrl,
  effectiveMcpPublicUrl,
  LLM_PROVIDERS,
  LLM_DEEPSEEK_BASE_URL,
  resolveLlmProvider,
  SCHEMA,
  TABS,
  schemaForLocale,
  PAPEIS,
  allVars,
  defaultFor,
  defaultPaths,
  secretPaths,
  getPath,
  validateValue,
  validateParameters,
  validateHorasCompactas,
};
