'use strict';
// @ts-check
require('./_setup');

/**
 * Revalidação com versão (web/lib/cache.js), de ponta a ponta no WebKit: a
 * premissa — `fetch` com `If-None-Match` posto à mão devolve o 304 ao
 * JavaScript em vez de servir do cache HTTP — é do motor. A política (versão
 * guardada, 200 com versão nova, `ensureCached`) é testada sem navegador em
 * cache-etag.test.js.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');

const ROTA = '/api/mercado';
const CACHE_JS = fs.readFileSync(path.join(__dirname, '..', 'web', 'lib', 'cache.js'), 'utf8');
/** Globais que o cache.js chama (web/app.js), com o servidor sempre ao alcance. */
const PAGINA = `<!doctype html><meta charset="utf-8"><script>
  window.serverReachable = () => true;
  window.noteServerResponse = () => {};
  window.probeServer = () => Promise.resolve('online');
</script><script src="/cache.js"></script>`;

/** "Servidor" da rota: versiona o corpo e responde 304 a quem já tem a versão. */
const servidor = { versao: '"v1"', corpo: { ok: true, valor: 1 }, recebidos: /** @type {(string|null)[]} */ ([]) };

let server;
let base;
let webkitAvailable = true;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(PAGINA); return; }
    if (req.url === '/cache.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(CACHE_JS); return; }
    const inm = req.headers['if-none-match'] ?? null;
    servidor.recebidos.push(inm);
    const headers = { ETag: servidor.versao, 'Cache-Control': 'no-store' };
    if (inm === servidor.versao) { res.writeHead(304, headers); res.end(); return; }
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(servidor.corpo));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    webkitAvailable = false;
  }
});

after(() => { server.close(); });

/** @returns {Promise<import('playwright').Page|null>} */
async function abre(t) {
  if (!webkitAvailable) {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  servidor.versao = '"v1"';
  servidor.corpo = { ok: true, valor: 1 };
  servidor.recebidos.length = 0;
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(base);
  await page.waitForFunction(() => typeof cachedFetch === 'function');
  return page;
}

/**
 * cachedFetch com onUpdate; devolve o que a tela recebeu e as atualizações.
 * @param {import('playwright').Page} page
 */
function busca(page) {
  return page.evaluate(async (/** @type {typeof ROTA} */ rota) => {
    /** @type {any[]} */
    const atualizacoes = [];
    const r = await cachedFetch(rota, { onUpdate: (d) => atualizacoes.push(d) });
    await new Promise((resolve) => setTimeout(resolve, 400));
    return { data: r.data, fromCache: r.fromCache, atualizacoes };
  }, ROTA);
}

test('dado igual no servidor: a revalidação manda a versão e recebe 304, sem redesenho', async (t) => {
  const page = await abre(t);
  if (!page) return;
  await page.evaluate(() => localStorage.removeItem('actualplus-last-sync'));
  await busca(page);
  servidor.recebidos.length = 0;
  await page.evaluate(() => localStorage.removeItem('actualplus-last-sync'));
  const segunda = await busca(page);
  assert.equal(segunda.fromCache, true);
  assert.deepEqual(servidor.recebidos, ['"v1"']);
  assert.deepEqual(segunda.atualizacoes, []);
  const sync = await page.evaluate(() => localStorage.getItem('actualplus-last-sync'));
  assert.ok(sync, '304 conta como confirmação de que o dado está atual');
});
