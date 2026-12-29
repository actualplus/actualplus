'use strict';
// @ts-check
/**
 * _ui-sweep-server.js — servidor falso da varredura de interface: as fixtures das
 * capturas, deformadas por cenário na saída JSON. A deformação é por nome de
 * campo, então rota ou payload novo entra no cenário sem mexer aqui.
 */
const { createLocaleContext } = require('../lib/i18n.js');
const { readForEditor } = require('../config/config-editor.js');
const { readForSetup } = require('../config/setup-editor.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { version } = require('../package.json');

const now = new Date('2026-06-12T14:00:00');
const longName = 'Estabelecimento de materiais, ferramentas e equipamentos profissionais';
// Descrição de banco sem espaço: só quebra onde a tela manda quebrar.
const longToken = 'PAGAMENTOELETRONICOCOBRANCAREGISTRADA0123456789';
const NAME_KEYS = /^(name|description|payee|payeeName|category|categoryName|title|label)$/;
const RECORD_KEYS = ['id', 'name', 'payee', 'payeeName', 'description'];
const MONEY_KEYS = /(amount|value|balance|saldo|spent|budgeted|valor|principal|divida|debt)$|^total$/i;

/** Nome longo (um em cada dois sem espaço), dinheiro de 8 dígitos e listas vazias.
 * @param {any} value @param {string} scenario
 * @param {{names: number, texts: Set<string>}} seen @returns {any} */
function deform(value, scenario, seen) {
  if (Array.isArray(value)) {
    // Vazio é lista de registros sem registro; série fixa (meses) continua.
    if (scenario === 'empty' && typeof value[0] === 'object' && value[0] && RECORD_KEYS.some(key => key in value[0])) return [];
    const items = value.map(item => deform(item, scenario, seen));
    // Lista longa: o bastante para aparecer paginação e "ver mais".
    if (scenario !== 'long' || !items[0]?.id || items.length > 30) return items;
    return Array.from({ length: Math.min(items.length * 8, 40) }, (_, index) => ({
      ...items[index % items.length],
      id: index < items.length ? items[index].id : items[index % items.length].id + '-' + index,
    }));
  }
  if (typeof value === 'string') seen.texts.add(value);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    seen.texts.add(key);
    if (scenario === 'extreme' && typeof item === 'string' && item.includes(' ')
      && NAME_KEYS.test(key)) return [key, seen.names++ % 2 ? longToken : longName];
    if (scenario === 'extreme' && typeof item === 'number' && Math.abs(item) >= 100
      && MONEY_KEYS.test(key)) return [key, Math.sign(item) * 98765432.1];
    return [key, deform(item, scenario, seen)];
  }));
}

/** Reescreve o corpo JSON de uma resposta antes de ela sair.
 * @param {import('node:http').ServerResponse} res @param {(body: any) => any} rewrite */
function rewriteJson(res, rewrite) {
  const end = res.end.bind(res);
  const writeHead = res.writeHead.bind(res);
  let head = /** @type {any[]} */ ([200]);
  res.writeHead = /** @type {any} */ ((/** @type {any[]} */ ...args) => { head = args; return res; });
  res.end = /** @type {any} */ ((/** @type {any} */ chunk) => {
    let body = chunk;
    const headers = head.at(-1);
    const type = String(headers?.['Content-Type'] ?? res.getHeader('content-type') ?? '');
    if (body && type.includes('json')) body = JSON.stringify(rewrite(JSON.parse(String(body))));
    if (headers && typeof headers === 'object') delete headers['Content-Length'];
    res.removeHeader('content-length');
    writeHead(.../** @type {[number]} */ (head));
    return end(body);
  });
}

/** @param {string} locale */
function editorPayloads(locale) {
  const context = createLocaleContext(locale);
  const sources = {
    available: true, accounts: [{ id: 'abc123', name: 'Test Account' }], categories: [], groups: [],
  };
  return new Map(Object.entries({
    '/api/config': { ok: true, ...readForEditor(context) },
    '/api/config/sources': { ok: true, ...sources },
    '/api/setup/config': { ok: true, ...readForSetup(context), setupNeeded: true },
    '/api/bootstrap': {
      version, build: version, localization: { locale, firstAccess: false }, sarcasmo: 'desativado',
    },
  }));
}

/**
 * @param {import('node:test').TestContext} t
 * @param {string} locale
 * @param {string} scenario full, extreme, empty ou error
 */
async function startSweepServer(t, locale, scenario) {
  const server = createFakeServer(undefined, value => value, locale);
  const fake = /** @type {import('node:http').RequestListener} */ (server.listeners('request')[0]);
  server.removeListener('request', fake);
  const endpoints = editorPayloads(locale);
  const state = { revision: 0, origin: '', texts: /** @type {Set<string>} */ (new Set()) };
  server.on('request', (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    const isData = pathname.startsWith('/api/') && pathname !== '/api/bootstrap';
    if (scenario === 'error' && isData && pathname !== '/api/health') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end('{"ok":false}');
    }
    // Cabeçalhos chegam, corpo não termina: só o prazo da página encerra.
    if (req.headers['x-sweep-stall']) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.write('{"ok":true,');
    }
    // Revisão nova a cada pedido de atualização: obriga a página a redesenhar.
    if (isData && req.method === 'GET') {
      const seen = { names: 0, texts: state.texts };
      rewriteJson(res, body => {
        const shaped = endpoints.has(pathname) ? body : deform(body, scenario, seen);
        return state.revision && !Array.isArray(shaped)
          ? { ...shaped, sweepRevision: state.revision } : shaped;
      });
    }
    const payload = endpoints.get(pathname);
    if (!payload || req.method !== 'GET') return fake(req, res);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(payload));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  state.origin = 'http://127.0.0.1:' + address.port;
  return state;
}

module.exports = { now, longName, longToken, startSweepServer };
