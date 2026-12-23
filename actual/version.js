// @ts-check
'use strict';
// Check de compatibilidade @actual-app/api ↔ sync-server.
// O sync-server é npm global no servidor e sobe quando o usuário atualiza; se o
// SDK pinado ficar para trás, o próximo re-download do orçamento traz migrations
// desconhecidas e o bank sync quebra ('Database is out of sync with migrations').
// (Até 08/08/2026 este comentário dizia que o servidor "auto-atualiza (container)"
// — não há container: o pacote foi instalado à mão, `npm i -g`.)

const fs     = require('fs');
const path   = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('../config/config.js');
const { errMsg, warn } = require('../lib/utils.js');

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.join(__dirname, '..');

// @actual-app/api/package.json não é exportado em exports field, ler via fs.
// Lida a cada chamada, não uma vez só: depois de `repairSdkVersion` o arquivo em
// disco mudou, e é justamente a releitura que confirma se o install pegou.
function readInstalledApiVersion() {
  const apiEntry = require.resolve('@actual-app/api');
  const apiRoot = path.dirname(path.dirname(apiEntry));
  return JSON.parse(fs.readFileSync(path.join(apiRoot, 'package.json'), 'utf8')).version;
}

const API_VERSION = readInstalledApiVersion();

/**
 * Consulta GET {AB_SERVER_URL}/info e compara a versão do sync-server com a
 * do @actual-app/api instalado. Nunca lança — falha de rede/JSON retorna
 * `{ok: false}` com `mismatch: false` (check inconclusivo não é alerta).
 * @returns {Promise<{ok: boolean, apiVersion: string, serverVersion?: string,
 *                    mismatch: boolean, error?: string}>}
 */
async function checkServerCompat() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(new URL('/info', config.actualBudget.serverURL), { signal: ctrl.signal });
    if (!res.ok) return { ok: false, apiVersion: API_VERSION, mismatch: false, error: `HTTP ${res.status}` };
    // @ts-ignore
    const info = await res.json();
    // @ts-ignore
    const serverVersion = info?.build?.version;
    if (typeof serverVersion !== 'string' || !serverVersion) {
      return { ok: false, apiVersion: API_VERSION, mismatch: false, error: 'resposta de /info sem build.version' };
    }
    return { ok: true, apiVersion: API_VERSION, serverVersion, mismatch: serverVersion !== API_VERSION };
  } catch (e) {
    return { ok: false, apiVersion: API_VERSION, mismatch: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Confirma que a versão existe no npm antes de tentar instalá-la.
 * Falha **fechada**: erro de rede, timeout ou qualquer resposta que não seja 200
 * devolve `false`. Não instalo o que não consegui verificar — o servidor pode
 * estar numa nightly (`26.9.0-nightly.*`), que não tem SDK correspondente.
 * @param {string} version
 * @returns {Promise<boolean>}
 */
async function isApiVersionPublished(version) {
  if (!version) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(
      `https://registry.npmjs.org/@actual-app%2Fapi/${encodeURIComponent(version)}`,
      { signal: ctrl.signal },
    );
    return res.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Alinha o `@actual-app/api` instalado à versão do sync-server, **no servidor**,
 * para o daemon voltar a sincronizar sem esperar por um deploy.
 *
 * Correção deliberadamente temporária: `--no-save --no-package-lock` deixam
 * `package.json` e `package-lock.json` intocados, então o `npm ci --omit=dev` do
 * próximo deploy reverte para o pin do repositório. Os dois flags são
 * obrigatórios — sem eles o `package.json` do servidor divergiria do lock, e
 * `npm ci` **falha** nesse estado: o auto-reparo quebraria justamente o deploy
 * que ele pede.
 *
 * @param {string} targetVersion
 * @param {{cwd?: string, exec?: (cmd: string, args: string[], opts: object) => Promise<any>}} [opts]
 * @returns {Promise<{ok: boolean, installedVersion: string|null, error: string|null}>}
 */
async function repairSdkVersion(targetVersion, opts = {}) {
  const cwd  = opts.cwd  ?? REPO_ROOT;
  const exec = opts.exec ?? execFileAsync;
  // A versão vem do servidor Actual e vira argumento de `npm install`: só uma
  // versão estável X.Y.Z passa, nunca tag, intervalo, URL ou caminho.
  if (!/^\d+\.\d+\.\d+$/.test(String(targetVersion))) {
    return { ok: false, installedVersion: null, error: `versão fora do formato X.Y.Z: ${targetVersion}` };
  }
  try {
    fs.accessSync(path.join(cwd, 'node_modules'), fs.constants.W_OK);
  } catch {
    return { ok: false, installedVersion: null, error: 'node_modules sem permissão de escrita (imagem Docker?)' };
  }
  try {
    await exec('npm', ['install', `@actual-app/api@${targetVersion}`, '--no-save', '--no-package-lock'],
      { cwd, timeout: 180000 });
  } catch (e) {
    return { ok: false, installedVersion: null, error: errMsg(e) };
  }
  let installedVersion = null;
  try {
    installedVersion = readInstalledApiVersion();
  } catch (e) {
    return { ok: false, installedVersion: null, error: errMsg(e) };
  }
  if (installedVersion !== targetVersion) {
    return { ok: false, installedVersion, error: `instalado ${installedVersion}, esperado ${targetVersion}` };
  }
  return { ok: true, installedVersion, error: null };
}

const CONTAINER_TTL_MS = 60_000;
/** @type {{url: string, checkedAt: number, mismatch: {expected: string, found: string}|null}} */
let _container = { url: '', checkedAt: 0, mismatch: null };

/** Só a imagem Docker, depois da Configuração inicial: lá não há auto-reparo. */
function _checksContainerSdk() {
  return process.env.ACTUALPLUS_CONTAINER === '1' && !config.setupNeeded;
}

/**
 * Atualiza o veredito de versão do container. Consulta inconclusiva (servidor
 * fora do ar) mantém a última resposta conclusiva do mesmo servidor.
 * @param {typeof checkServerCompat} [check]
 */
async function refreshContainerSdk(check = checkServerCompat) {
  if (!_checksContainerSdk()) return;
  const url = config.actualBudget.serverURL;
  if (_container.url !== url) _container = { url, checkedAt: 0, mismatch: null };
  _container.checkedAt = Date.now();
  const compat = await check();
  if (!compat.ok || _container.url !== url) return;
  const found = compat.mismatch ? String(compat.serverVersion) : null;
  if (found && found !== _container.mismatch?.found) {
    warn(`❌ Versão incompatível do Actual Budget: esperada ${compat.apiVersion}, `
      + `encontrada ${found}. Use o servidor na versão esperada ou a imagem do Actual+ `
      + 'que corresponde ao seu servidor.');
  }
  _container.mismatch = found ? { expected: compat.apiVersion, found } : null;
}

/**
 * Última divergência confirmada, sem esperar a rede: o HEALTHCHECK tem 5 s.
 * Resposta velha dispara a atualização em segundo plano.
 * @param {typeof checkServerCompat} [check]
 * @returns {{expected: string, found: string}|null}
 */
function containerSdkMismatch(check) {
  if (!_checksContainerSdk()) return null;
  const stale = _container.url !== config.actualBudget.serverURL
    || Date.now() - _container.checkedAt >= CONTAINER_TTL_MS;
  if (stale) refreshContainerSdk(check).catch(e => warn(`version check error: ${errMsg(e)}`));
  return _container.url === config.actualBudget.serverURL ? _container.mismatch : null;
}

module.exports = {
  checkServerCompat, isApiVersionPublished, repairSdkVersion,
  refreshContainerSdk, containerSdkMismatch,
};
