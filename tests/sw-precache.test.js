'use strict';
require('./_setup');

// O invariante do precache é CHAVE DE PRECACHE = CHAVE DE REQUISIÇÃO.
//
// `cacheFirst` (web/sw.js) resolve com `cache.match(request)`, que casa a URL
// INTEIRA — query inclusive. Se o precache pedir uma forma e o shell pedir
// outra, nenhuma entrada pré-cacheada é achada pelo caminho normal: cada asset
// é baixado de novo e guardado sob a outra chave, ~851 KB (só os JS/CSS) em
// dobro no Cache Storage a cada versão, com o offline sobrevivendo apenas pelo
// fallback `ignoreSearch` do `catch`.
//
// **A forma correta carrega `?v=<versão>`**, e o motivo de isso ser fácil de
// errar é que o token não está no fonte que monta o HTML: `daemon/chrome.js`
// emite `/static/app.css` limpo, e `_bustStaticUrls` acrescenta o token na saída
// de `_send` (`daemon/http.js`). Grepar só o chrome.js foi o que levou a v2.143.1
// a tirar os tokens do precache e quebrar o casamento — o teste da época derivava
// as URLs do `renderChrome` cru e concordou com o erro.
//
// Por isso os casos abaixo comparam CONJUNTOS, nos dois sentidos, usando a
// função de reescrita DO SERVIDOR. Assim nenhum dos dois lados pode andar
// sozinho, e o caso 2 ainda pega o erro que o CLAUDE.md avisa: script novo entra
// no `buildScripts` e esquecem do precache.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const swSource = fs.readFileSync(path.join(ROOT, 'web', 'sw.js'), 'utf8');

/**
 * URLs do precache já RESOLVIDAS, como o service worker as monta em runtime.
 *
 * Avalia o trecho em vez de casá-lo com regex porque as entradas são
 * concatenações (`'/static/app.js?v=' + VERSION`): um regex de literal devolveria
 * `/static/app.js?v=`, sem a versão, e a comparação de conjuntos passaria a
 * comparar duas coisas erradas entre si. `__VERSION__` é substituído aqui pelo
 * mesmo valor que `daemon/http.js` injeta ao servir o arquivo.
 */
function precachedUrls() {
  const { _assetToken } = require('../daemon/http.js');
  const fonte = swSource.replace('__VERSION__', _assetToken());
  const cacheName = (fonte.match(/var CACHE_NAME = '([^']+)';/) ?? [])[1];
  assert.ok(cacheName, 'CACHE_NAME não encontrado em web/sw.js');
  const VERSION = cacheName.replace('actualplus-', '');
  // O install separa o essencial do opcional, mas o precache inteiro é a soma:
  // a cobertura abaixo vale para as duas listas.
  const lista = (nome) => {
    const bloco = fonte.match(new RegExp(`var ${nome} = (\\[[\\s\\S]*?\\n\\]);`));
    assert.ok(bloco, `${nome} não encontrado em web/sw.js`);
    return new Function('VERSION', `return ${bloco[1]};`)(VERSION);
  };
  return [...lista('ESSENTIAL_URLS'), ...lista('OPTIONAL_URLS')];
}

/**
 * URLs `/static/...` que o shell REALMENTE pede, na forma em que chegam ao
 * browser.
 *
 * Duas etapas, e a segunda é a que importa: o `chrome.js` emite as URLs LIMPAS,
 * e `_bustStaticUrls` (`daemon/http.js`) acrescenta `?v=<versão>` na saída de
 * `_send`. Ler só o `renderChrome` mostra a forma sem token e leva à conclusão
 * errada de que o precache pede uma chave que ninguém requisita — foi
 * exatamente esse atalho que produziu a regressão da v2.143.1.
 *
 * Chamamos a função do servidor em vez de repetir a regex: teste que reimplementa
 * a transformação pode discordar dela sem ninguém notar.
 */
function requestedStaticUrls() {
  const chrome = require('../daemon/chrome.js');
  const { _bustStaticUrls, _assetToken } = require('../daemon/http.js');
  const html = _bustStaticUrls(chrome.renderChrome({
    pageKey: 'dashboard', title: 'x',
    scripts: [], content: '<div></div>',
  }), _assetToken());
  const urls = [...html.matchAll(/(?:src|href)="(\/static\/[^"]+)"/g)].map(m => m[1]);
  return [...new Set(urls)];
}

// `_bustStaticUrls` reescreve `/static/*.css|js` e SÓ isso — fonte, ícone e
// manifest chegam ao browser sem token. O precache tem que espelhar esse
// alcance exatamente: token a mais ou a menos é uma chave que ninguém pede.
//
// Não dá para exigir que toda entrada seja pedida pelo shell: `login.css` é do
// `/login`, `chart.umd.min.js` entra pelo `Charts.ensureChartJs()`, as fontes
// 500/800 vêm de `@font-face` e os ícones, do manifest. Nenhum passa pelo
// `renderChrome` — e todos são precache legítimo.
test('a forma do precache espelha o alcance do cache-bust do servidor', () => {
  const version = require('../daemon/http.js')._assetToken();
  const assets = precachedUrls().filter(u => u.startsWith('/static/'));

  const semToken = assets.filter(u => /\.(css|js)$/.test(u.replace(/\?.*$/, '')))
    .filter(u => !u.endsWith(`?v=${version}`));
  assert.deepEqual(semToken, [],
    'css/js pré-cacheado sem ?v=: o shell pede COM token (_bustStaticUrls) e o match falha');

  const comTokenIndevido = assets
    .filter(u => !/\.(css|js)$/.test(u.replace(/\?.*$/, '')))
    .filter(u => u.includes('?v='));
  assert.deepEqual(comTokenIndevido, [],
    'fonte/ícone pré-cacheado COM ?v=: o servidor não reescreve esses, o match falha');
});

test('todo asset que o shell pede está no precache', () => {
  const precache = new Set(precachedUrls());
  // Duas exclusões, ambas por o asset não passar pelo fetch do service worker:
  //
  // - **Fontes**: o servidor as manda `immutable` com um ano de validade
  //   (daemon/http.js), então o cache HTTP já as segura.
  // - **Splash do iOS**: `<link rel="apple-touch-startup-image">` é metadado que
  //   o sistema lê ao adicionar o app à tela de início, não requisição da
  //   página. Pré-cacheá-los custaria megabytes de imagem que o browser nunca
  //   pede. Ícone e manifest, que ele PEDE, seguem no precache — é essa a linha.
  const pedidos = requestedStaticUrls()
    .filter(u => !u.endsWith('.woff2'))
    .filter(u => !/\/icons\/splash-/.test(u));
  const faltando = pedidos.filter(u => !precache.has(u));
  assert.deepEqual(faltando, [],
    'asset pedido pelo shell e ausente do precache: offline quebra só nele, sem erro visível');
});

test('todo item do precache é servível — um 404 essencial rejeita o install', () => {
  const http = fs.readFileSync(path.join(ROOT, 'daemon', 'http.js'), 'utf8');
  const mapa = http.match(/_STATIC_MAP = \{([\s\S]*?)\n\};/);
  assert.ok(mapa, '_STATIC_MAP não encontrado em daemon/http.js');
  const servidos = new Set([...mapa[1].matchAll(/^\s*'([^']+)'\s*:/gm)].map(m => m[1]));
  // Os logos entram no mapa por `_bankLogoEntries()`, lidos das pastas — não são literais.
  for (const logo of logoUrls()) servidos.add(logo.slice('/static/'.length));

  // Rotas HTML do precache: atendidas pelo roteador de páginas, não pelo mapa.
  const rotasHtml = new Set(Object.keys(require('../daemon/chrome.js').PAGES)
    .map(k => '/' + k).concat(['/', '/login', '/primeira-senha']));

  const inservíveis = precachedUrls().filter(u => {
    if (rotasHtml.has(u)) return false;
    if (!u.startsWith('/static/')) return true;
    // A rota de estáticos resolve por `url.pathname` — a query do cache-bust não
    // participa da busca no _STATIC_MAP.
    return !servidos.has(u.slice('/static/'.length).replace(/\?.*$/, ''));
  });
  assert.deepEqual(inservíveis, [],
    'item do precache que 404 derruba o addAll inteiro e o app fica sem offline nenhum');
});

/** Logos que o daemon serve: todo PNG de assets/banks e assets/cards. */
function logoUrls() {
  return ['banks', 'cards'].flatMap(sub => fs.readdirSync(path.join(ROOT, 'assets', sub))
    .filter(f => f.endsWith('.png'))
    .map(f => `/static/${sub}/${f}`));
}

test('todo logo de banco e bandeira está no precache — sem servidor, a conta sairia sem logo', () => {
  const precache = new Set(precachedUrls());
  const logos = logoUrls();
  assert.ok(logos.length > 0, 'nenhum logo em assets/banks e assets/cards');
  assert.deepEqual(logos.filter(u => !precache.has(u)), [],
    'logo novo sem entrada no precache (web/sw.js)');
});

test('shell offline inclui a página e os scripts da automação supervisionada', () => {
  const version = require('../daemon/http.js')._assetToken();
  const precache = new Set(precachedUrls());
  assert.equal(precache.has('/automacao'), true);
  assert.equal(precache.has(`/static/import-rules-model.js?v=${version}`), true);
  assert.equal(precache.has(`/static/import-rules.js?v=${version}`), true);
});

test('download do Atalho da captura passa direto pelo service worker, sem cache', () => {
  assert.deepEqual(precachedUrls().filter(u => u.startsWith('/atalhos/')), [],
    'o arquivo é download para instalar no iPhone, não asset do shell');
  assert.match(swSource, /pathname\.startsWith\('\/atalhos\/'\)/,
    'sem o bypass, o cacheFirst guardaria o .shortcut no Cache Storage');
});

test('manifest dos dois idiomas e os assets da primeira senha entram no precache', () => {
  const precache = new Set(precachedUrls());
  assert.equal(precache.has('/static/manifest.json?locale=en'), true);
  assert.equal(precache.has('/static/manifest.json?locale=pt-BR'), true);
  assert.equal([...precache].some(u => u.startsWith('/static/primeira-senha.')), true,
    'script e estilo da troca de senha seguem no precache; o HTML vem sempre da rede');
});
