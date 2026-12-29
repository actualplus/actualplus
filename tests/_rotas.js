'use strict';
// @ts-check
/**
 * Descoberta das rotas HTTP a partir da fonte: a tabela `ROUTES` mais os caminhos
 * escritos nos arquivos do daemon (handlers por prefixo não têm tabela). Rota nova
 * entra sozinha nas travas.
 */
const fs = require('node:fs');
const path = require('node:path');

const DAEMON = path.join(__dirname, '..', 'daemon');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Caminhos `/api/...` de um fonte; `'/x'` relativo vale sob o `PREFIX` do arquivo.
 * @param {string} source */
function pathsIn(source) {
  const found = new Set(source.match(/(?<=['"`]|(?:GET|POST|PUT|PATCH|DELETE) )\/api\/[a-z0-9/_-]*[a-z0-9](?=['"`])/g) ?? []);
  const prefix = /const PREFIX = '(\/api\/[^']+)'/.exec(source)?.[1];
  if (prefix) {
    for (const match of source.matchAll(/['"](\/[a-z][a-z0-9/-]*)['"]/g)) {
      if (!match[1].startsWith('/api/')) found.add(prefix + match[1]);
    }
  }
  // Rotas com segmento variável, escritas como expressão regular.
  for (const match of source.matchAll(/\^\\\/api((?:\\\/(?:[a-z-]+|\(\[\^[^)]*\)))+)\$/g)) {
    found.add('/api' + match[1].replace(/\([^)]*\)/g, 'id-qualquer').replaceAll('\\', ''));
  }
  return found;
}

/** Todos os caminhos `/api/` conhecidos, com ou sem entrada em `ROUTES`. */
function apiPaths() {
  const { ROUTES } = require('../daemon/http.js');
  const found = new Set(Object.keys(ROUTES).map(route => route.split(' ')[1])
    .filter(pathname => pathname.startsWith('/api/')));
  for (const file of fs.readdirSync(DAEMON).filter(name => name.endsWith('.js'))) {
    for (const pathname of pathsIn(fs.readFileSync(path.join(DAEMON, file), 'utf8'))) found.add(pathname);
  }
  return [...found].sort();
}

/** Handlers por prefixo que conferem a sessão por conta própria: `handle*Request`/`Admin`. */
function prefixHandlers() {
  const handlers = [];
  for (const file of fs.readdirSync(DAEMON).filter(name => name.endsWith('-http.js')).sort()) {
    const source = fs.readFileSync(path.join(DAEMON, file), 'utf8');
    const exported = require(path.join(DAEMON, file));
    for (const [name, fn] of Object.entries(exported)) {
      if (/^handle\w*(Request|Admin)$/.test(name)) handlers.push({ file, name, fn, source });
    }
  }
  return handlers;
}

module.exports = { METHODS, apiPaths, pathsIn, prefixHandlers };
