'use strict';
// @ts-check
// =============================================================
//  EDITOR — o que a página /configuracao lê e o que ela grava
// =============================================================
//
// A camada entre o `parameters.json` e o HTTP. Mora aqui, e não em
// `daemon/http.js`, pela mesma regra que vale para o pipeline: o servidor HTTP
// faz roteamento, não regra de negócio. As três regras que ela guarda:
//
//   1. **Segredo nunca volta ao browser.** O GET manda `{set: true|false}` no
//      lugar do valor. Sem isso a página vazaria a senha do Actual, as chaves de
//      API e o CPF para o cliente — e o cliente é um browser num aparelho que
//      pode estar em qualquer lugar.
//   2. **Sentinela para "manter o atual".** Como o campo de segredo chega vazio
//      no formulário, um PUT ingênuo apagaria toda credencial a cada save. O
//      valor `KEEP` diz "não mexa"; string vazia continua significando "apague".
//   3. **Validar ANTES de gravar.** Um parameters.json inválido em disco põe o
//      daemon em `setupNeeded` e para os ticks; recusar no PUT é mais barato do
//      que consertar depois.

const {
  schemaForLocale, allVars, secretPaths, getPath, validateParameters,
} = require('./config-schema.js');
const { defaultContext, issue, presentIssue } = require('./config-messages.js');
const config = require('./config.js');
const { loadParameters, saveParameters } = require('../lib/parameters.js');
const { MARCA, credenciaisFaltantes } = require('../lib/segredos-config.js');
const { ultimoBackupSemConfiguracao } = require('../lib/backup-estado.js');

/**
 * Sentinela de "mantenha o valor que já está gravado".
 *
 * Uma string improvável, e não `null`/`undefined`: esses dois são valores
 * legítimos de "campo vazio" e viajam em JSON o tempo todo, então usá-los
 * tornaria impossível distinguir "não mexa" de "apague".
 */
const KEEP = '__actualplus_keep__';

/** @param {any} obj @param {string} path @param {any} valor */
function setPath(obj, path, valor) {
  const partes = path.split('.');
  let cur = obj;
  for (const key of partes.slice(0, -1)) {
    if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[partes[partes.length - 1]] = valor;
}

/** @param {any} obj @param {string} path */
function deletePath(obj, path) {
  const partes = path.split('.');
  let cur = obj;
  for (const key of partes.slice(0, -1)) {
    if (cur === null || typeof cur !== 'object') return;
    cur = cur[key];
  }
  if (cur && typeof cur === 'object') delete cur[partes[partes.length - 1]];
}

/**
 * Valores em texto dos segredos guardados (senhas, tokens, chaves), para
 * redigir saídas que não passam pelo formulário — o journal, por exemplo.
 * @returns {string[]}
 */
function secretValues() {
  const bruto = loadParameters().data || {};
  const valores = [];
  for (const path of secretPaths()) {
    // `autotransferencia.documentos` é lista: cada documento é um segredo, com e
    // sem pontuação (o payload da Pluggy traz o CPF só com dígitos).
    for (const valor of [getPath(bruto, path)].flat()) {
      if (typeof valor !== 'string' || !valor) continue;
      valores.push(valor);
      const digitos = valor.replace(/\D/g, '');
      if (path === 'autotransferencia.documentos' && digitos !== valor) valores.push(digitos);
    }
  }
  return valores;
}

/**
 * A imagem completa traz o Actual Budget junto e informa o endereço dele em
 * `ACTUALPLUS_ACTUAL_URL`. Só preenche o campo vazio; nada é gravado até salvar.
 * @param {Record<string, any>} values
 */
function suggestServerUrl(values) {
  const url = process.env.ACTUALPLUS_ACTUAL_URL;
  if (url && !getPath(values, 'actual.serverUrl')) setPath(values, 'actual.serverUrl', url);
}

/**
 * Nome e lugar na tela de cada campo que um backup restaurado não trouxe.
 * @param {string[]} paths @param {ReturnType<typeof schemaForLocale>} localized
 */
function describeSecrets(paths, { schema, tabs }) {
  return paths.map(path => {
    const generico = path.replace(/\[[^\]]*\]/g, '[]');
    for (const secao of schema) {
      for (const v of secao.vars) {
        const campo = v.path === generico ? v
          : (v.rowVars || []).find(row => `${v.path}[].${row.path}` === generico);
        if (!campo) continue;
        const tab = tabs.find(item => item.id === secao.tab)?.label ?? secao.tab;
        return { path, label: campo.label ?? path, section: secao.section ?? secao.id, tab };
      }
    }
    return { path, label: path, section: '', tab: '' };
  });
}

/**
 * Descrição do formulário: o schema serializável (sem as funções `validate`,
 * que não atravessam JSON) mais os valores atuais, com os segredos ocultos.
 *
 * @param {ReturnType<typeof defaultContext>} [context]
 * @param {{cacheDir?: string}} [opcoes] onde estão os backups
 * @returns {{schema: any[], tabs: {id: string, label: string}[], values: Record<string, any>,
 *            secrets: Record<string, boolean>, setupNeeded: boolean,
 *            backupWithoutConfig: {reason: string}|null,
 *            removedSecrets: {path: string, label: string, section: string, tab: string}[],
 *            errors: {path:string,message:string,code?:string|null,params?:Record<string,any>,messageCode?:string}[], keepSentinel: string}}
 */
function readForEditor(context = defaultContext(), { cacheDir = config.CACHE_DIR } = {}) {
  const semConfig = ultimoBackupSemConfiguracao(cacheDir);
  const carregado = loadParameters();
  const bruto = carregado.data || {};
  const segredos = secretPaths();

  // Cópia profunda antes de censurar — mexer no objeto carregado seria mexer no
  // que a próxima leitura devolve.
  const values = JSON.parse(JSON.stringify(bruto));
  /** @type {Record<string, boolean>} */
  const secrets = {};
  for (const path of segredos) {
    if (path.includes('[]')) continue;   // segredo dentro de linha de tabela: nenhum hoje
    const valor = getPath(bruto, path);
    secrets[path] = !(valor === undefined || valor === null || valor === ''
      || (Array.isArray(valor) && valor.length === 0));
    deletePath(values, path);
  }
  suggestServerUrl(values);

  const localized = schemaForLocale(context);
  const schema = localized.schema.map(secao => ({
    ...secao,
    vars: secao.vars.map(v => {
      const { validate, validateIssue: _validator, ...resto } = v;
      return {
        ...resto,
        // `hasValidator` não é decoração: diz ao formulário que o servidor tem
        // uma regra que ele não consegue rodar, e portanto que o veredito final
        // vem do PUT.
        hasValidator: Boolean(validate),
        rowVars: (v.rowVars || []).map(({ validate: _rv, validateIssue: _ri, ...row }) => row),
      };
    }),
  }));

  return {
    schema,
    tabs: localized.tabs,
    values,
    secrets,
    backupWithoutConfig: semConfig && { reason: semConfig.motivo },
    removedSecrets: describeSecrets(credenciaisFaltantes(bruto), localized),
    setupNeeded: config.setupNeeded,
    errors: config.configErrors.map(error => {
      const code = error.messageCode || error.code;
      return code?.startsWith('config.validation.') ? { ...error,
        message: presentIssue({ code, params: error.params || {} }, context).message } : error;
    }),
    keepSentinel: KEEP,
  };
}

/**
 * Mescla o que o formulário mandou sobre o que está gravado.
 *
 * O corpo do PUT é o documento INTEIRO, não um patch: o formulário conhece
 * todos os campos, e um patch obrigaria a inventar uma convenção para "apague
 * esta chave". A única exceção é o segredo com {@link KEEP}, que é copiado do
 * arquivo atual.
 *
 * @param {Record<string, any>} enviado
 * @param {Record<string, any>} atual
 * @returns {Record<string, any>}
 */
function mergeSecrets(enviado, atual) {
  const resultado = JSON.parse(JSON.stringify(enviado));
  for (const path of secretPaths()) {
    if (path.includes('[]')) continue;
    const valor = getPath(resultado, path);
    // Ausente também significa "manter": o formulário pode simplesmente não
    // enviar um campo de segredo que o usuário não tocou.
    if (valor === KEEP || valor === undefined) {
      const guardado = getPath(atual, path);
      if (guardado === undefined) deletePath(resultado, path);
      else setPath(resultado, path, guardado);
    }
  }
  return resultado;
}

/**
 * A marca vem do arquivo, não do formulário, e perde o que acabou de ser preenchido.
 * @param {Record<string, any>} proposto @param {Record<string, any>} atual
 */
function keepRemovedMark(proposto, atual) {
  proposto[MARCA] = atual[MARCA];
  proposto[MARCA] = credenciaisFaltantes(proposto);
  if (!proposto[MARCA].length) delete proposto[MARCA];
}

/**
 * Secret da Pluggy novo ou trocado: a data de geração vira hoje, a menos que o
 * usuário a tenha corrigido na mesma gravação. Sem secret, a data não faz sentido.
 * @param {Record<string, any>} proposto @param {Record<string, any>} atual
 */
function stampPluggySecretDate(proposto, atual) {
  const pluggy = proposto.pluggy;
  if (!pluggy || typeof pluggy !== 'object') return;
  if (!pluggy.clientSecret) { delete pluggy.clientSecretCriadoEm; return; }
  const trocou = pluggy.clientSecret !== atual.pluggy?.clientSecret;
  const dataIntacta = (pluggy.clientSecretCriadoEm ?? '') === (atual.pluggy?.clientSecretCriadoEm ?? '');
  if (trocou && dataIntacta) pluggy.clientSecretCriadoEm = require('../lib/dates.js').isoDate();
}

/**
 * Campos cujo valor novo só passa a valer depois de reiniciar o processo.
 *
 * A recarga muta `config` in place e quase tudo é lido por chamada, então o
 * normal é aplicar na hora. As exceções são lidas UMA vez, no load do módulo —
 * `integrations/llm/index.js` escolhe o adapter ali — e por isso precisam de um
 * processo novo. Mentir sobre isso é pior do que pedir o restart: o usuário
 * salvaria, veria "aplicado" e continuaria com o comportamento antigo.
 *
 * @param {Record<string, any>} antes @param {Record<string, any>} depois
 * @returns {string[]} rótulos dos campos que exigem restart
 */
function restartNeededFor(antes, depois) {
  const mudou = [];
  for (const v of allVars()) {
    if (!v.requiresRestart) continue;
    if (JSON.stringify(getPath(antes, v.path)) !== JSON.stringify(getPath(depois, v.path))) {
      mudou.push(v.label || v.path);
    }
  }
  return mudou;
}

/**
 * Valida, grava e recarrega.
 *
 * Grava só depois de validar: o arquivo em disco é a fonte, e um arquivo
 * inválido põe o daemon em `setupNeeded` — pararia os ticks por causa de um
 * formulário mal preenchido.
 *
 * @param {Record<string, any>} enviado corpo do PUT (documento inteiro)
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, errors: {path:string,message:string}[], restartNeeded: string[]}}
 */
function applyEdit(enviado, context = defaultContext()) {
  if (!enviado || typeof enviado !== 'object' || Array.isArray(enviado)) {
    return { ok: false, errors: [{ path: '', ...presentIssue(issue('bodyObject'), context) }], restartNeeded: [] };
  }

  const atual = loadParameters().data || {};
  // Demo: a conexão com o orçamento é a do compose e a senha é fixa. A recusa
  // é explícita (mensagem curta) em vez de gravar em silêncio um valor que a
  // próxima subida do container sobrescreveria.
  if (require('../lib/demo.js').enabled() && _actualChanged(enviado.actual, atual.actual)) {
    return { ok: false, errors: [{ path: 'actual', message: context.t('demo:configLocked') }], restartNeeded: [] };
  }
  const proposto = mergeSecrets(enviado, atual);
  stampPluggySecretDate(proposto, atual);
  keepRemovedMark(proposto, atual);

  const errors = validateParameters(proposto, context);
  if (errors.length) return { ok: false, errors, restartNeeded: [] };

  const restartNeeded = restartNeededFor(atual, proposto);
  // Uma edição da configuração pode desligar e religar o canal entre dois syncs.
  const { initPeriodicEmails } = require('../lib/gates.js');
  if (!config.setupNeeded) initPeriodicEmails();
  saveParameters(proposto);
  config.reloadParameters();
  if (!config.setupNeeded) initPeriodicEmails();

  return { ok: true, errors: [], restartNeeded };
}

/**
 * O bloco `actual` submetido difere do gravado? O sentinela de segredo conta
 * como "não mexeu", e campos ausentes (formulário antigo) também.
 * @param {any} enviado @param {any} atual
 */
function _actualChanged(enviado, atual) {
  if (!enviado || typeof enviado !== 'object') return false;
  const antes = atual || {};
  for (const key of ['serverUrl', 'password', 'apiKey', 'budgetId', 'budgetName']) {
    const valor = enviado[key];
    if (valor === undefined || valor === KEEP) continue;
    if (String(valor ?? '') !== String(antes[key] ?? '')) return true;
  }
  return false;
}

/**
 * Escrita pequena e dedicada — não passa pelo `applyEdit` genérico (que
 * espera o documento inteiro e a censura de segredo, que não se aplica
 * aqui). Mesmo padrão de `POST /api/account-favorite`, mas gravando em
 * `contas[]` via `lib/parameters.js` porque `dividaId` é campo de schema,
 * não preferência de UI.
 *
 * @param {string} actualAccountId
 * @param {string|null} dividaId
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, errors: {path:string,message:string}[], restartNeeded: string[]}}
 */
function applyDebtLink(actualAccountId, dividaId, context = defaultContext()) {
  const atual = loadParameters().data || {};
  const contas = Array.isArray(atual.contas) ? atual.contas : [];
  const idx = contas.findIndex(c => c && c.id === actualAccountId);
  if (idx === -1) {
    return { ok: false, errors: [{ path: 'contas', ...presentIssue(issue('unknownAccount', { id: actualAccountId }), context) }], restartNeeded: [] };
  }

  const proposto = { ...atual, contas: contas.map((c, i) => (i === idx ? { ...c, dividaId } : c)) };
  const errors = validateParameters(proposto, context);
  if (errors.length) return { ok: false, errors, restartNeeded: [] };

  saveParameters(proposto);
  config.reloadParameters();
  return { ok: true, errors: [], restartNeeded: [] };
}

/**
 * Vínculo/desvínculo de item Pluggy a uma conta investimento/reserva — mesmo
 * raciocínio de `applyDebtLink`, mas em array (`investimentoItemIds`), não em
 * campo escalar, porque uma conta pode agregar posições de vários itens.
 * `link` é idempotente (item já presente não duplica); `unlink` remove se
 * presente, no-op se ausente.
 * @param {string} actualAccountId
 * @param {string} itemId
 * @param {'link'|'unlink'} action
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, errors: {path:string,message:string}[], restartNeeded: string[]}}
 */
function applyInvestmentLink(actualAccountId, itemId, action, context = defaultContext()) {
  const atual = loadParameters().data || {};
  const contas = Array.isArray(atual.contas) ? atual.contas : [];
  const idx = contas.findIndex(c => c && c.id === actualAccountId);
  if (idx === -1) {
    return { ok: false, errors: [{ path: 'contas', ...presentIssue(issue('unknownAccount', { id: actualAccountId }), context) }], restartNeeded: [] };
  }

  const atuais = Array.isArray(contas[idx].investimentoItemIds) ? contas[idx].investimentoItemIds : [];
  const novos = action === 'link'
    ? (atuais.includes(itemId) ? atuais : [...atuais, itemId])
    : atuais.filter(id => id !== itemId);

  const proposto = { ...atual, contas: contas.map((c, i) => (i === idx ? { ...c, investimentoItemIds: novos } : c)) };
  const errors = validateParameters(proposto, context);
  if (errors.length) return { ok: false, errors, restartNeeded: [] };

  saveParameters(proposto);
  config.reloadParameters();
  return { ok: true, errors: [], restartNeeded: [] };
}

/**
 * Acrescenta um item Pluggy a `pluggy.itemIds` sem apagar os existentes. Mesmo
 * caminho de gravação da Configuração (validação + `saveParameters`); idempotente.
 * @param {string} itemId
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, added: boolean, errors: {path:string,message:string}[], restartNeeded: string[]}}
 */
function applyPluggyItem(itemId, context = defaultContext()) {
  const atual = loadParameters().data || {};
  const existentes = Array.isArray(atual.pluggy?.itemIds) ? atual.pluggy.itemIds : [];
  if (existentes.includes(itemId)) return { ok: true, added: false, errors: [], restartNeeded: [] };

  const proposto = { ...atual, pluggy: { ...atual.pluggy, itemIds: [...existentes, itemId] } };
  const errors = validateParameters(proposto, context);
  if (errors.length) return { ok: false, added: false, errors, restartNeeded: [] };

  saveParameters(proposto);
  config.reloadParameters();
  return { ok: true, added: true, errors: [], restartNeeded: [] };
}

/**
 * Tira o item da lista do Actual+ (`pluggy.itemIds` e os vínculos de investimento que o
 * citam) e os vínculos das contas dele. Não toca na Pluggy nem no Actual.
 * @param {string} itemId
 * @param {string[]} pluggyAccountIds contas do item cujo vínculo sai junto
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, removed: boolean, errors: {path:string,message:string}[], restartNeeded: string[]}}
 */
function removePluggyItem(itemId, pluggyAccountIds, context = defaultContext()) {
  const atual = loadParameters().data || {};
  const itemIds = Array.isArray(atual.pluggy?.itemIds) ? atual.pluggy.itemIds : [];
  const contas = Array.isArray(atual.contas) ? atual.contas : [];
  const nosInvestimentos = contas.some(c => (c?.investimentoItemIds || []).includes(itemId));
  const vinculos = { ...atual.pluggy?.vinculos };
  const orfaos = pluggyAccountIds.filter(id => id in vinculos);
  if (!itemIds.includes(itemId) && !nosInvestimentos && orfaos.length === 0) {
    return { ok: true, removed: false, errors: [], restartNeeded: [] };
  }
  for (const id of orfaos) delete vinculos[id];
  const proposto = {
    ...atual,
    pluggy: { ...atual.pluggy, itemIds: itemIds.filter((/** @type {string} */ id) => id !== itemId), vinculos },
    ...(nosInvestimentos ? { contas: contas.map((/** @type {any} */ c) => (
      c?.investimentoItemIds?.includes(itemId)
        ? { ...c, investimentoItemIds: c.investimentoItemIds.filter((/** @type {string} */ id) => id !== itemId) } : c)) } : {}),
  };
  const errors = validateParameters(proposto, context);
  if (errors.length) return { ok: false, removed: false, errors, restartNeeded: [] };
  saveParameters(proposto);
  config.reloadParameters();
  return { ok: true, removed: true, errors: [], restartNeeded: [] };
}

/**
 * Grava o mapa de vínculos conta Pluggy → conta do orçamento no Actual+. Só
 * `pluggy.vinculos`; nada vai ao Actual.
 * @param {Record<string, string>} vinculos
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, errors: {path:string,message:string}[], restartNeeded: string[]}}
 */
function applyPluggyVinculos(vinculos, context = defaultContext()) {
  const atual = loadParameters().data || {};
  const proposto = { ...atual, pluggy: { ...atual.pluggy, vinculos } };
  const errors = validateParameters(proposto, context);
  if (errors.length) return { ok: false, errors, restartNeeded: [] };
  saveParameters(proposto);
  config.reloadParameters();
  return { ok: true, errors: [], restartNeeded: [] };
}

/**
 * Confirmação de candidato de identidade: escrita pequena e dedicada, mesmo
 * raciocínio de `applyDebtLink` — mas em `autotransferencia.documentos`
 * (array, não campo de contas[]). Recebe só os DÍGITOS reais (o `id` opaco
 * já foi resolvido pelo chamador em daemon/http.js); esta função nunca vê
 * nem valida o hash. Dedup: documento já presente é no-op bem-sucedido, não
 * erro — o chamador pode confirmar duas vezes sem se preocupar com estado.
 * @param {string} digits
 * @param {ReturnType<typeof defaultContext>} [context]
 * @returns {{ok: boolean, errors: {path:string,message:string}[], restartNeeded: string[]}}
 */
function applyIdentityDocumentConfirm(digits, context = defaultContext()) {
  const atual = loadParameters().data || {};
  const documentos = Array.isArray(atual.autotransferencia?.documentos) ? atual.autotransferencia.documentos : [];
  if (documentos.includes(digits)) return { ok: true, errors: [], restartNeeded: [] };

  const proposto = {
    ...atual,
    autotransferencia: { ...atual.autotransferencia, documentos: [...documentos, digits] },
  };
  const errors = validateParameters(proposto, context);
  if (errors.length) return { ok: false, errors, restartNeeded: [] };

  saveParameters(proposto);
  config.reloadParameters();
  return { ok: true, errors: [], restartNeeded: [] };
}

module.exports = {
  KEEP, readForEditor, secretValues, applyEdit, applyDebtLink, applyInvestmentLink, applyPluggyItem, removePluggyItem, applyPluggyVinculos, applyIdentityDocumentConfirm, mergeSecrets,
  restartNeededFor, setPath, deletePath,
};
