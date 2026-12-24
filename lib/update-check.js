'use strict';
// @ts-check
// Aviso de versão nova: consulta a release mais recente publicada no GitHub, no
// máximo uma vez por dia, e deixa UM aviso no sino por versão. Roda só em
// temporizador próprio do daemon, fora de qualquer requisição; toda falha vira
// log e a próxima tentativa é no dia seguinte.

const demo = require('./demo.js');
const { loadPreferences } = require('./preferences.js');
const { appVersion } = require('./server-build.js');
const { loadState, saveState } = require('./state.js');

const RELEASES_PAGE = 'https://github.com/actualplus/actualplus/releases/';
const LATEST_URL = 'https://api.github.com/repos/actualplus/actualplus/releases/latest';
const DAY_MS = 24 * 60 * 60 * 1000;
const TICK_MS = 60 * 60 * 1000;
const FIRST_DELAY_MS = 60 * 1000;
const TIMEOUT_MS = 5000;

/** Ajuste da Configuração, lido a cada chamada: vale sem reiniciar.
 * A demonstração não faz chamada externa. */
function updateCheckEnabled() {
  return loadPreferences().avisarVersaoNova && !demo.enabled();
}

/** @param {unknown} version @returns {number[]|null} `null` fora do formato publicado */
function parseVersion(version) {
  const match = /^v?(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\.(\d+))?$/.exec(String(version ?? ''));
  return match ? match.slice(1).map(part => Number(part ?? 0)) : null;
}

/** @param {unknown} a @param {unknown} b
 * @returns {number|null} sinal de `a - b`; `null` quando não dá para comparar */
function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  }
  return 0;
}

/** @param {typeof fetch} fetchImpl @returns {Promise<{latest: string, url: string}>} */
async function fetchLatestRelease(fetchImpl) {
  const response = await fetchImpl(LATEST_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'actualplus' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub respondeu ${response.status}`);
  const release = /** @type {any} */ (await response.json());
  const tag = release?.tag_name;
  if (typeof tag !== 'string' || !parseVersion(tag)) throw new Error('release sem tag reconhecida');
  const url = String(release.html_url ?? '');
  return {
    latest: tag.replace(/^v/, ''),
    url: url.startsWith(RELEASES_PAGE) ? url : `${RELEASES_PAGE}tag/${tag}`,
  };
}

/** @param {any} saved @param {Date} now */
function _attemptedToday(saved, now) {
  const elapsed = now.getTime() - Date.parse(saved?.attemptedAt);
  return elapsed >= 0 && elapsed < DAY_MS;
}

/** A tentativa é gravada antes da chamada: reinício e falha não repetem no dia.
 * @param {Date} now @param {typeof fetch} fetchImpl */
async function _refresh(now, fetchImpl) {
  const saved = loadState().updateCheck ?? {};
  if (_attemptedToday(saved, now)) return;
  const attempt = { ...saved, attemptedAt: now.toISOString() };
  saveState({ updateCheck: attempt });
  const release = await fetchLatestRelease(fetchImpl);
  saveState({ updateCheck: { ...attempt, ...release, checkedAt: now.toISOString() } });
}

/** Leva o último resultado conhecido ao sino. `notified` só é marcado com o
 * aviso gravado, então falha de gravação é repetida no próximo ciclo.
 * @param {string} current
 * @param {ReturnType<typeof import('./notification-history.js').createNotificationHistory>} history */
function _publish(current, history) {
  const saved = loadState().updateCheck;
  const order = compareVersions(saved?.latest, current);
  if (order === null) return;
  const events = require('./notification-events.js');
  if (order <= 0) {
    if (saved.notified) history.retireUnread(events.UPDATE_KEY_PREFIX);
    return;
  }
  if (saved.notified === saved.latest) return;
  const config = require('../config/config.js');
  const { createLocaleContext } = require('./i18n.js');
  const context = createLocaleContext(config.localization.locale);
  const event = events.updateAvailableEvent({ context, version: saved.latest });
  if (history.recordSuperseding(event, events.UPDATE_KEY_PREFIX)) {
    saveState({ updateCheck: { ...saved, notified: saved.latest } });
  }
}

/** Um ciclo: consulta se já passou um dia e atualiza o sino. Nunca lança.
 * @param {{now?: Date, fetchImpl?: typeof fetch, current?: string, history?: any,
 *   onWarning?: (msg: string) => void}} [options] */
async function checkForUpdate(options = {}) {
  if (!updateCheckEnabled()) return;
  const warn = options.onWarning ?? (msg => require('./utils.js').warn(msg));
  try {
    await _refresh(options.now ?? new Date(), options.fetchImpl ?? fetch);
  } catch (e) {
    warn(`⚠️  Consulta de versão nova falhou: ${/** @type {Error} */ (e).message}`);
  }
  try {
    _publish(options.current ?? appVersion(),
      options.history ?? require('./notification-history.js'));
  } catch (e) {
    warn(`⚠️  Aviso de versão nova não gravado: ${/** @type {Error} */ (e).message}`);
  }
}

/** Dado da página Sobre. `null` é "não sabemos", nunca "está atualizado".
 * @param {string} [current] */
function updateStatus(current = appVersion()) {
  const enabled = updateCheckEnabled();
  const saved = enabled ? loadState().updateCheck : null;
  const order = compareVersions(saved?.latest, current);
  return {
    enabled,
    current,
    latest: saved?.latest ?? null,
    url: saved?.url ?? null,
    checkedAt: saved?.checkedAt ?? null,
    available: order === null ? null : order > 0,
  };
}

/** Temporizadores sem `ref`: não seguram o processo na saída. O ciclo é horário,
 * mas a consulta em si respeita o intervalo diário gravado no estado. */
function startUpdateChecks() {
  const run = () => { checkForUpdate(); };
  setTimeout(run, FIRST_DELAY_MS).unref();
  setInterval(run, TICK_MS).unref();
}

module.exports = {
  updateCheckEnabled,
  compareVersions,
  checkForUpdate,
  updateStatus,
  startUpdateChecks,
};
