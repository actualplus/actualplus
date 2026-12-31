'use strict';
// @ts-check
// =============================================================
//  BOOTSTRAP DA CONFIGURAÇÃO — o `.env` mínimo e o parameters.json
// =============================================================
//
// A configuração do Actual+ mora em `~/.cache/actualplus/parameters.json`,
// editável pela página /configuracao. O `.env` sobrou com 10 variáveis: 9 são
// **caminho de recuperação**: se o parameters.json sumir ou ficar
// inválido, a UI que conserta o arquivo precisa subir mesmo assim.
//
//   TZ, ACTUALPLUS_CACHE_DIR          — onde procurar, e em que fuso
//   FRONTEND_ENABLE/HOST/PORT/…HASH   — servem a própria página de conserto
//   FRONTEND_TRUST_PROXY              — o login precisa saber o IP antes de haver config
//   AB_DATA_DIR, AB_DIRECT_DB_PATH    — caminhos de disco, variam por máquina
//   ACTUALPLUS_MODULES_DIR            — opcional: módulos instalados fora do repositório
//
// Este módulo NÃO importa `config/config.js`: é `config.js` que importa daqui.
// Inverter criaria ciclo — quem lê o arquivo não pode depender de quem o
// projeta. Por isso o parse do `.env` e a resolução do CACHE_DIR moram aqui, e
// não lá: são as duas coisas de que a leitura precisa antes de existir config.
//
// Persistência espelha lib/preferences.js: escrita atômica (.tmp + rename) e
// modo 0600. O arquivo carrega segredos (senha do Actual, chaves de API, CPF),
// então o modo não é decorativo.

const fs   = require('fs');
const os   = require('os');
const path = require('path');

// Deve preceder qualquer `new Date()` do processo — Node lê process.env.TZ uma
// vez só. Guard: TZ já presente no ambiente tem precedência.
if (!process.env.TZ) process.env.TZ = 'America/Sao_Paulo';

/**
 * Carrega `.env` manualmente (sem dependência extra).
 * Suporta: comentários de linha e inline (#), prefixo `export`, valores entre
 * aspas simples/duplas (que preservam `#` literal). Valor que é só comentário
 * vira vazio; `#` dentro de aspas ou no meio do valor continua literal.
 * Puro — recebe path, devolve objeto.
 * @param {string} envPath
 * @returns {Record<string, string>}
 */
function parseEnvFile(envPath) {
  /** @type {Record<string, string>} */
  const result = {};
  if (!fs.existsSync(envPath)) return result;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('export ')) trimmed = trimmed.slice(7).trimStart();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (val.length >= 2 && (val[0] === '"' || val[0] === "'")) {
      const quote = val[0];
      const close = val.indexOf(quote, 1);
      if (close !== -1) val = val.slice(1, close);
      else val = val.slice(1);
    } else if (val.startsWith('#')) {
      // Valor só com comentário é o mesmo que variável vazia: `KEY=   # texto`.
      val = '';
    } else {
      // Comentário inline: corta no primeiro `#` precedido por espaço.
      const hashIdx = val.search(/\s#/);
      if (hashIdx !== -1) val = val.slice(0, hashIdx).trimEnd();
    }
    result[key] = val;
  }
  return result;
}

const ENV_PATH = path.join(__dirname, '..', '.env');

// Hidrata process.env (sem sobrescrever valores existentes — ambiente vence).
// Testes usam um ambiente mínimo e nunca devem herdar o .env pessoal.
if (process.env.ACTUALPLUS_TEST !== '1') {
  const parsed = parseEnvFile(ENV_PATH);
  for (const [key, val] of Object.entries(parsed)) {
    if (!(key in process.env)) process.env[key] = val;
  }
}

/**
 * Lê uma das vars de bootstrap. Vazio cai no fallback — mesma semântica do
 * `optional()` que governava as 78 vars antes da migração.
 * @param {string} name
 * @param {string} fallback
 * @returns {string}
 */
function env(name, fallback) {
  return process.env[name] || fallback;
}

/**
 * As 10 de bootstrap, declaradas — e não só descritas no comentário do topo.
 *
 * Existe porque `scripts/prune-env.js` precisa saber o que PRESERVAR ao podar o
 * `.env`, e uma segunda lista escrita lá seria a mesma armadilha que este
 * refactor está fechando em toda parte: duas tabelas para a mesma pergunta.
 * Variável de bootstrap nova entra AQUI, e a poda passa a respeitá-la sozinha.
 */
const BOOTSTRAP_VARS = Object.freeze([
  'TZ',
  'ACTUALPLUS_CACHE_DIR',
  'FRONTEND_ENABLE',
  'FRONTEND_HOST',
  'FRONTEND_PORT',
  'FRONTEND_PASSWORD_HASH',
  'FRONTEND_TRUST_PROXY',
  'AB_DATA_DIR',
  'AB_DIRECT_DB_PATH',
  'ACTUALPLUS_MODULES_DIR',
]);

const CACHE_DIR = process.env.ACTUALPLUS_CACHE_DIR
  || path.join(os.homedir(), '.cache', 'actualplus');

/**
 * Caminho do arquivo, resolvido A CADA CHAMADA e não capturado no load.
 *
 * `CACHE_DIR` acima é constante de load porque é assim que
 * `daemon/session.js` e `integrations/webpush/store.js` já o consomem, e mudar
 * isso mexeria em código que não é desta migração. Mas o parameters.json é
 * lido e ESCRITO em tempo de execução: um teste que troca
 * `ACTUALPLUS_CACHE_DIR` e recarrega a config gravaria num diretório e leria de
 * outro se o caminho fosse congelado aqui.
 *
 * @returns {string}
 */
function parametersFile() {
  const dir = process.env.ACTUALPLUS_CACHE_DIR || CACHE_DIR;
  return path.join(dir, 'parameters.json');
}

/**
 * Chaves da automação web do Meu Pluggy (login GitHub/TOTP e filtro de
 * conexões). A coleta forçada via navegador saiu; configs antigas guardam
 * esses campos, inclusive segredos. A migração os descarta da leitura para que
 * nunca voltem ao browser nem participem da validação.
 */
const LEGACY_PLUGGY_KEYS = Object.freeze([
  'githubUser', 'githubPassword', 'githubTotpSecret', 'connections',
]);

/**
 * Remove da cópia lida as chaves legadas da Pluggy. Não grava: quem carrega a
 * config persiste a limpeza quando o arquivo ainda as tem.
 * @param {Record<string, any>} data
 * @returns {boolean} houve migração
 */
function migrateLegacyPluggyConfig(data) {
  const pluggy = data?.pluggy;
  if (!pluggy || typeof pluggy !== 'object' || Array.isArray(pluggy)) return false;
  let changed = false;
  for (const key of LEGACY_PLUGGY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(pluggy, key)) {
      delete pluggy[key];
      changed = true;
    }
  }
  return changed;
}

/**
 * Arquivo já salvo com a sincronização completa vazia: a leitura omite a chave,
 * que assim vale o padrão sem a validação bloquear a configuração.
 * @param {Record<string, any>} data
 */
function dropEmptySyncWindows(data) {
  const windows = data.daemon?.syncWindows;
  if (Array.isArray(windows) && windows.length === 0) delete data.daemon.syncWindows;
}

/**
 * @typedef {object} LoadResult
 * @property {Record<string, any>|null} data  conteúdo do arquivo, ou null se inutilizável
 * @property {'missing'|'unreadable'|'invalid'|null} problem
 * @property {string|null} error  mensagem acionável quando `data` é null
 * @property {import('../config/config-messages.js').ValidationIssue} [issue] erro neutro para apresentação
 * @property {boolean} [migrated] a leitura descartou chaves legadas da Pluggy
 */

/**
 * Lê o parameters.json.
 *
 * Nunca lança: quem chama é `config/config.js`, no corpo do módulo, e uma
 * exceção ali derruba o processo inteiro — inclusive o servidor HTTP que serve
 * a página onde o usuário conserta o arquivo. Trocar lockout por uma tela que
 * diz o que falta é o ponto da coisa toda.
 *
 * `missing` e `invalid` são problemas DIFERENTES e a UI os trata diferente:
 * ausente é primeira execução (mostra o formulário vazio), inválido é um
 * arquivo editado à mão que precisa aparecer com o erro do parser.
 *
 * @returns {LoadResult}
 */
function loadParameters() {
  const file = parametersFile();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    const missing = /** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT';
    return {
      data: null,
      problem: missing ? 'missing' : 'unreadable',
      issue: { code: 'config.validation.' + (missing ? 'parametersMissing' : 'parametersUnreadable'),
        params: missing ? { file } : { file, detail: /** @type {Error} */ (e).message } },
      error: missing
        ? `Configuração ainda não criada (${file}). Abra o Actual+ no navegador e conclua a Configuração inicial.`
        : `Não consegui ler ${file}: ${/** @type {Error} */ (e).message}`,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return {
      data: null,
      problem: 'invalid',
      issue: { code: 'config.validation.parametersJson', params: { file, detail: /** @type {Error} */ (e).message } },
      error: `${file} não é JSON válido: ${/** @type {Error} */ (e).message}`,
    };
  }

  // Array e null passam pelo `typeof === 'object'`; nenhum dos dois é um objeto
  // de configuração, e deixar passar produziria `undefined` em cada leitura.
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      data: null,
      problem: 'invalid',
      issue: { code: 'config.validation.parametersObject', params: { file } },
      error: `${file} precisa conter um objeto JSON no topo.`,
    };
  }

  if (parsed.localization?.locale === 'pt_BR') parsed.localization.locale = 'pt-BR';
  dropEmptySyncWindows(parsed);
  const migrated = migrateLegacyPluggyConfig(parsed);
  return { data: parsed, problem: null, error: null, ...(migrated ? { migrated: true } : {}) };
}

/**
 * Grava o parameters.json de forma atômica.
 *
 * `.tmp` + rename porque o daemon pode estar lendo enquanto o HTTP grava: sem
 * isso existe uma janela em que o arquivo está pela metade e o load seguinte o
 * declara inválido. Modo 0600 no arquivo temporário — criar 0644 e só depois
 * ajustar deixaria os segredos legíveis nesse intervalo.
 *
 * @param {Record<string, any>} parameters
 */
function saveParameters(parameters) {
  const file = parametersFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  const canonical = parameters.localization?.locale === 'pt_BR'
    ? { ...parameters, localization: { ...parameters.localization, locale: 'pt-BR' } } : parameters;
  fs.writeFileSync(tmp, JSON.stringify(canonical, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = {
  BOOTSTRAP_VARS,
  CACHE_DIR,
  ENV_PATH,
  parametersFile,
  env,
  parseEnvFile,
  loadParameters,
  saveParameters,
  migrateLegacyPluggyConfig,
  LEGACY_PLUGGY_KEYS,
};
