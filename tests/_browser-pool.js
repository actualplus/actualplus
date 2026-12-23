'use strict';
// @ts-check
/**
 * _browser-pool.js — um navegador por arquivo de teste, um contexto por teste.
 *
 * Cada teste abria e fechava o próprio Chromium: ~220ms por teste só de
 * processo, perto de 300 vezes por rodada. O isolamento que importa (cookies,
 * storage, service worker, cache HTTP) é o do CONTEXTO, não o do processo —
 * então o processo fica e cada teste recebe um "aluguel": o mesmo objeto
 * `Browser` de antes, cujo `close()` fecha só os contextos que ESTE teste abriu.
 * O processo real fecha no `after` do arquivo (cada arquivo roda em processo
 * próprio no `node --test`).
 */
const { after } = require('node:test');

/** @type {Map<string, Promise<import('playwright').Browser>>} */
const launched = new Map();

after(async () => {
  const browsers = await Promise.allSettled(launched.values());
  launched.clear();
  await Promise.all(browsers.map(result => result.status === 'fulfilled' ? result.value.close() : null));
});

/**
 * Mesmo contrato de `browserType.launch(options)`. Lançamento que falha (WebKit
 * ausente) não fica no cache: o próximo teste tenta de novo e pula do mesmo jeito.
 * @param {import('playwright').BrowserType} type
 * @param {import('playwright').LaunchOptions} [options]
 * @returns {Promise<import('playwright').Browser>}
 */
async function launchShared(type, options = {}) {
  const key = type.name() + JSON.stringify(options);
  if (!launched.has(key)) {
    const pending = type.launch(options);
    launched.set(key, pending);
    pending.catch(() => launched.delete(key));
  }
  return lease(await /** @type {Promise<import('playwright').Browser>} */ (launched.get(key)));
}

/**
 * @param {import('playwright').Browser} browser
 * @returns {import('playwright').Browser}
 */
function lease(browser) {
  /** @type {Set<import('playwright').BrowserContext>} */
  const contexts = new Set();
  /** @param {import('playwright').BrowserContextOptions} [options] */
  const newContext = async options => {
    const context = await browser.newContext(options);
    contexts.add(context);
    context.once('close', () => contexts.delete(context));
    return context;
  };
  return new Proxy(browser, {
    get(target, prop) {
      if (prop === 'newContext') return newContext;
      // Como no Playwright: a página de `browser.newPage()` é dona do contexto.
      if (prop === 'newPage') {
        return async (/** @type {any} */ options) => {
          const context = await newContext(options);
          const page = await context.newPage();
          page.once('close', () => { context.close().catch(() => {}); });
          return page;
        };
      }
      if (prop === 'contexts') return () => [...contexts];
      if (prop === 'close') {
        return async () => {
          await Promise.all([...contexts].map(context => context.close().catch(() => {})));
          contexts.clear();
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

module.exports = { launchShared };
