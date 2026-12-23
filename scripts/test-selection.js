'use strict';
// @ts-check
// Regras puras da seleção de testes de navegador pelo diff (`test-subset.js changed`)
// e da quarentena de testes instáveis. Não dispara o `node --test`: recebe a lista
// de arquivos alterados, os arquivos de navegador e o grafo de `require`, e devolve
// quais arquivos de navegador rodar.
//
// Navegador: só mudança de backend é selecionada, pelo grafo de `require`. Em `web/`,
// `web/<pagina>.js` e `web/<pagina>-model.js` selecionam os testes daquela página
// (nome do teste, citação do arquivo nos helpers que ele importa ou a rota do
// roteador que o teste abre); módulo sem rota própria (ex.: `mes.js`, carregado pelo
// Dashboard) resolve para as páginas que leem os globais que ele publica, e sem essa
// resolução roda a suíte completa. O namespace de tradução usa o mesmo grafo: o
// namespace de um módulo sem rota (ex.: `mes.json`) soma os testes das páginas que
// carregam o módulo; sem resolução segura, também completa. O shell compartilhado
// (`app.js`, `app.css`, `components`, `lib/`, partials…) roda tudo; arquivo apagado
// ou renomeado roda a suíte completa (os imports dele não resolvem mais no disco).
//
// Regra de ouro: aresta que não se consegue ler vale como "depende de tudo", nunca
// como "sem dependência". `require` não resolvido num teste/helper → selecionado por
// qualquer mudança de backend.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { lerRequires } = require('./test-selection-analise.js');

/** Sempre rodam quando algum navegador roda: todas as páginas sem erro de JS e a11y. */
const FUMACA = ['frontend-pages-smoke.test.js', 'a11y-axe-browser.test.js'];

/** Mudança nestes caminhos pode afetar qualquer página: suíte completa. */
const GATILHOS_GLOBAIS = [
  /^(lib|config|vendor)\//,
  /^(package\.json|package-lock\.json|types\.d\.ts|jsconfig[^/]*\.json)$/,
  /^scripts\/(test-subset|test-selection|test-selection-analise|test-fatia|test-duracoes)\.js$/,
  /^tests\/quarentena\.txt$/,
];

/** Sem efeito na parte de navegador. */
const SEM_EFEITO = [/\.md$/, /^(qa|site|docs)\//, /^assets\/screenshots\//, /^\.github\//];

const BACKEND = /^((actual|daemon|integrations|email|orchestration|pluggy|openfinance|tools|scripts)\/.+\.js|sync\.js)$/;
const TESTE = /^tests\/([^/]+\.test\.js)$/;
/** Helper de teste: quem o importa (grafo de `require`) é que manda; sem importador, roda tudo. */
const AJUDANTE = /^tests\/_[^/]+\.js$/;
/** JSON de tradução; `locales/*.md` continua desconhecido (roda tudo). */
const LOCALE = /^locales\/.+\.json$/;
/** Namespace de tradução, com ou sem o sufixo `-tars` (`locales/en-tars/plano.json`). */
const NAMESPACE_LOCALE = /^locales\/[^/]+\/([^/]+)\.json$/;
/** Namespace usado por várias telas: mudança nele roda tudo. */
const NAMESPACES_COMPARTILHADOS = new Set([
  'auth', 'automacao', 'big4', 'charts', 'common', 'demo', 'email', 'emailForecast',
  'executive', 'installments', 'llm', 'morning', 'navigation', 'notifications',
  'period', 'quotes', 'spending',
]);
/** Namespace cujo nome não é o da página que o consome. */
const PAGINA_DO_NAMESPACE = new Map([['config', 'configuracao']]);
/** Página de navegador: `web/<pagina>.js` ou `web/<pagina>-model.js`. */
const WEB_PAGINA = /^web\/([^/]+?)(-model)?\.js$/;
/** Carregado por quase toda página: mudança aqui alcança qualquer teste. */
const WEB_COMPARTILHADO = new Set(['app', 'boot', 'charts', 'components', 'locale', 'sw']);
/** Sempre rodam quando só muda texto de tradução. */
const LOCALIZACAO = /localization.*-browser\.test\.js$/;

const IGNORAR_NA_VARREDURA = new Set(['node_modules', '.git', 'coverage']);
const EMAIL_QA = /scripts\/email-qa\.js/;

/** @typedef {{ grafo: Map<string, Set<string>>, dinamicos: Map<string, string>,
 *   rotas: Map<string, string[]> | null, consumidores: Map<string, Set<string>> }} Analise */

const ROTA_PAGINA = /^\s*'GET (\/[^']*)':/;
const PAGINA_DA_ROTA = /_pageRoute\('([^']+)'\)/;
const PAGINA_SERVIDA = /_page\(res,\s*'([^']+)'/;

/** Raiz de onde um módulo de `web/` publica um global (`window.X`, `(globalThis).X`, `(root).X`). */
const RAIZ_GLOBAL = String.raw`(?:\(\s*(?:window|globalThis|self|root)\s*\)|window|globalThis|self|root)`;
/** Global citado por um módulo de `web/` (leitura ou atribuição). */
const GLOBAL_CITADO = new RegExp(
  String.raw`${RAIZ_GLOBAL}\s*(?:\.([A-Z][A-Za-z0-9_]*)|\[\s*['"]([A-Za-z0-9_]+)['"]\s*\])`, 'g',
);
/** Só a atribuição: é o que o módulo efetivamente publica para os consumidores. */
const GLOBAL_ATRIBUIDO = new RegExp(
  String.raw`${RAIZ_GLOBAL}\s*(?:\.([A-Z][A-Za-z0-9_]*)|\[\s*['"]([A-Za-z0-9_]+)['"]\s*\])`
    + String.raw`\s*=(?!=)`, 'g',
);

/** Globais citados no texto, pelo grupo que casou. @param {RegExp} re @param {string} texto */
function globaisDe(re, texto) {
  return new Set([...texto.matchAll(re)].map(m => m[1] ?? m[2]).filter(Boolean));
}

/**
 * Rotas de página declaradas no roteador (`daemon/http.js`): página → rotas. Só
 * `GET` de página; `/api/...` e arquivos estáticos ficam de fora. A página vem de
 * `_pageRoute('x')`, do `_page(res, 'x')` da rota, ou do último segmento do
 * caminho (`GET /dashboard` → `dashboard`). A raiz `/` vem da própria rota (no
 * Dashboard, o `_page(res, 'dashboard')` dela); como `/` casaria com qualquer
 * fonte, só a navegação de `goto` para a raiz a cita (ver `abreRaiz`). `null`
 * quando o roteador não pode ser lido — aí a rota é desconhecida e a seleção
 * completa.
 * @param {string} root
 * @returns {Map<string, string[]> | null}
 */
function lerRotas(root) {
  let texto;
  try {
    texto = fs.readFileSync(path.join(root, 'daemon/http.js'), 'utf8');
  } catch {
    return null;
  }
  /** @type {Map<string, Set<string>>} */
  const rotas = new Map();
  const adicionar = (/** @type {string} */ pagina, /** @type {string} */ rota) => {
    if (rota.startsWith('/api/') || rota === '/sw.js') return;
    const set = rotas.get(pagina) ?? new Set();
    set.add(rota);
    rotas.set(pagina, set);
  };
  /** @type {string | null} */
  let rota = null;
  let raizDeclarada = false;
  for (const linha of texto.split('\n')) {
    const cabecalho = ROTA_PAGINA.exec(linha);
    if (cabecalho) {
      rota = cabecalho[1];
      if (rota === '/') raizDeclarada = true;
      const pageRoute = PAGINA_DA_ROTA.exec(linha);
      const servida = PAGINA_SERVIDA.exec(linha);
      const segmento = /^\/([a-z0-9-]+)$/.exec(rota)?.[1];
      const pagina = pageRoute?.[1] ?? servida?.[1] ?? segmento;
      if (rota && pagina) adicionar(pagina, rota);
      continue;
    }
    if (rota) {
      if (linha.startsWith('};')) {
        rota = null;
        continue;
      }
      const servida = PAGINA_SERVIDA.exec(linha);
      if (servida) adicionar(servida[1], rota);
    }
  }
  // Nenhuma rota de página reconhecida (ou raiz declarada sem página derivável):
  // o roteador pode ter mudado de forma. Rota desconhecida vale "completa",
  // nunca "sem rota".
  if (rotas.size === 0) return null;
  if (raizDeclarada && ![...rotas.values()].some(lista => lista.has('/'))) return null;
  return new Map([...rotas].map(([pagina, lista]) => [pagina, [...lista]]));
}

/**
 * Lê o repositório: grafo de importadores (arquivo → quem o requer, por caminho
 * relativo, com a ligação textual dos testes que usam `scripts/email-qa.js`), os
 * arquivos de `tests/` com `require` que não se resolve estaticamente (arquivo → o
 * argumento) e as rotas de página do roteador.
 * @param {string} root
 * @returns {Analise}
 */
function lerGrafo(root) {
  /** @type {Analise} */
  const analise = {
    grafo: new Map(), dinamicos: new Map(), rotas: lerRotas(root), consumidores: new Map(),
  };
  /** Módulos de `web/` que publicam globais e os que os leem: base do mapa de consumidores. */
  const publicados = new Map();
  const lidos = new Map();
  const ligar = (/** @type {string} */ alvo, /** @type {string} */ quem) => {
    const set = analise.grafo.get(alvo) ?? new Set();
    set.add(quem);
    analise.grafo.set(alvo, set);
  };
  const existe = (/** @type {string} */ rel) => {
    const abs = path.join(root, rel);
    return fs.existsSync(abs) && fs.statSync(abs).isFile();
  };
  const resolver = (/** @type {string} */ de, /** @type {string} */ spec) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(de), spec));
    const candidatos = [base, `${base}.js`, `${base}.json`, `${base}/index.js`];
    return candidatos.find(existe);
  };
  const lerArquivo = (/** @type {string} */ rel) => {
    const texto = fs.readFileSync(path.join(root, rel), 'utf8');
    const { relativos, naoResolvidos } = lerRequires(texto);
    for (const spec of relativos) {
      const alvo = resolver(rel, spec);
      if (alvo) ligar(alvo, rel);
    }
    // Só módulos de `web/`: um global publicado por um deles é lido pelo módulo
    // consumidor (ex.: `web/mes.js` publica `MesView`, `web/dashboard.js` o lê).
    if (rel.startsWith('web/') && rel.endsWith('.js')) {
      const modulo = rel.slice(0, -'.js'.length);
      const publica = globaisDe(GLOBAL_ATRIBUIDO, texto);
      if (publica.size > 0) publicados.set(modulo, publica);
      const le = globaisDe(GLOBAL_CITADO, texto);
      if (le.size > 0) lidos.set(modulo, le);
    }
    if (!rel.startsWith('tests/')) return;
    if (EMAIL_QA.test(texto)) ligar('scripts/email-qa.js', rel);
    if (naoResolvidos.length > 0) analise.dinamicos.set(rel, naoResolvidos[0]);
  };
  const varrer = (/** @type {string} */ dir) => {
    for (const entrada of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (IGNORAR_NA_VARREDURA.has(entrada.name)) continue;
      const rel = dir ? `${dir}/${entrada.name}` : entrada.name;
      if (entrada.isDirectory()) varrer(rel);
      else if (entrada.name.endsWith('.js')) lerArquivo(rel);
    }
  };
  varrer('');
  for (const [nome, publica] of publicados) {
    const consumidores = new Set();
    for (const [outro, le] of lidos) {
      if (outro === nome) continue;
      if ([...publica].some(global => le.has(global))) consumidores.add(outro);
    }
    if (consumidores.size > 0) analise.consumidores.set(nome, consumidores);
  }
  return analise;
}

/**
 * Tudo que depende, direta ou transitivamente, dos arquivos dados (até `niveis` arestas; sem
 * limite por padrão).
 * @param {Map<string, Set<string>>} grafo
 * @param {string[]} inicio
 * @param {number} [niveis]
 * @returns {Set<string>}
 */
function dependentes(grafo, inicio, niveis = Infinity) {
  const visto = new Set(inicio);
  let fronteira = [...inicio];
  for (let nivel = 0; nivel < niveis && fronteira.length > 0; nivel++) {
    const proxima = [];
    for (const atual of fronteira) {
      for (const quem of grafo.get(atual) ?? []) {
        if (visto.has(quem)) continue;
        visto.add(quem);
        proxima.push(quem);
      }
    }
    fronteira = proxima;
  }
  return visto;
}

/**
 * Quem cada arquivo requer (inverso do grafo de importadores).
 * @param {Map<string, Set<string>>} grafo
 * @returns {Map<string, Set<string>>}
 */
function inverter(grafo) {
  /** @type {Map<string, Set<string>>} */
  const dependencias = new Map();
  for (const [alvo, importadores] of grafo) {
    for (const quem of importadores) {
      const set = dependencias.get(quem) ?? new Set();
      set.add(alvo);
      dependencias.set(quem, set);
    }
  }
  return dependencias;
}

/**
 * Por arquivo de navegador, o primeiro arquivo com `require` não resolvido entre ele e os
 * helpers `tests/_*.js` que importa (transitivo).
 * @param {string[]} navegador
 * @param {Map<string, Set<string>>} grafo
 * @param {Map<string, string>} dinamicos
 * @returns {Map<string, string>}
 */
function requiresNaoResolvidos(navegador, grafo, dinamicos) {
  const dependencias = inverter(grafo);
  /** @type {Map<string, string>} */
  const achados = new Map();
  for (const nome of navegador) {
    const inicio = `tests/${nome}`;
    const visto = new Set([inicio]);
    const fila = [inicio];
    while (fila.length > 0) {
      const arquivo = /** @type {string} */ (fila.pop());
      if (dinamicos.has(arquivo) && !achados.has(nome)) achados.set(nome, arquivo);
      for (const dep of dependencias.get(arquivo) ?? []) {
        if (!dep.startsWith('tests/_') || visto.has(dep)) continue;
        visto.add(dep);
        fila.push(dep);
      }
    }
  }
  return achados;
}

const completa = (/** @type {string} */ motivo) => ({ completa: true, motivo, selecionados: [], motivos: [] });

/**
 * Saída de `git diff --name-status`: os caminhos (nos renomeados, os dois lados) e os
 * arquivos apagados (`D`) ou renomeados (`R`), onde `arquivo` é o caminho antigo.
 * @param {string} saida
 * @returns {{ arquivos: string[], removidos: { status: string, arquivo: string }[] }}
 */
function lerMudancas(saida) {
  /** @type {string[]} */
  const arquivos = [];
  /** @type {{ status: string, arquivo: string }[]} */
  const removidos = [];
  for (const linha of saida.split('\n')) {
    const [codigo, ...caminhos] = linha.split('\t');
    if (!codigo || caminhos.length === 0) continue;
    arquivos.push(...caminhos);
    const status = codigo[0];
    if (status === 'D' || status === 'R') removidos.push({ status, arquivo: caminhos[0] });
  }
  return { arquivos, removidos };
}

/**
 * Leitor da versão de cada arquivo na base comum do diff `<base>...HEAD`.
 * O ancestral comum é resolvido uma única vez, como no `git diff` de três
 * pontos: a ponta da base pode ter avançado desde a divergência e trazer o
 * texto de outro branch. Sem ancestral comum confiável, devolve `null` (e a
 * seleção roda tudo).
 * @param {string} root
 * @param {string} base
 * @returns {((rel: string) => string | null) | null}
 */
function leitorDaBase(root, base) {
  const comum = spawnSync('git', ['merge-base', base, 'HEAD'], { cwd: root, encoding: 'utf8' });
  const revisao = comum.status === 0 ? comum.stdout.trim() : '';
  if (!revisao) return null;
  return rel => {
    const r = spawnSync('git', ['show', `${revisao}:${rel}`], { cwd: root, encoding: 'utf8' });
    return r.status === 0 ? r.stdout : null;
  };
}

const SEPARADOR = '\u0000';

/**
 * Folhas de um JSON de tradução: caminho → texto. Objeto aninhado vale; lista,
 * número ou qualquer valor que não seja string invalida a comparação (null).
 * @param {unknown} valor
 * @param {string} [prefixo]
 * @param {Map<string, string>} [folhas]
 * @returns {Map<string, string> | null}
 */
function folhasDeTraducao(valor, prefixo = '', folhas = new Map()) {
  if (typeof valor === 'string') {
    folhas.set(prefixo, valor);
    return folhas;
  }
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return null;
  for (const [chave, filho] of Object.entries(valor)) {
    const caminho = prefixo ? `${prefixo}${SEPARADOR}${chave}` : chave;
    if (folhasDeTraducao(filho, caminho, folhas) === null) return null;
  }
  return folhas;
}

/** Placeholders `{{...}}` e pontuação que separam pedaços afirmáveis de um texto. */
const SEPARA_FRAGMENTO = /\{\{[^{}]*\}\}|[.:;,!?()"'“”‘’«»…\r\n]/;

/**
 * Pedaços do texto antigo que um teste consegue afirmar sozinho: quebra em
 * placeholders `{{...}}` e pontuação de frase, e vale o pedaço com 2+ palavras
 * ou 6+ caracteres. Teste que afirma só um trecho (`assert.match`) ou o texto já
 * interpolado deixa de escapar da seleção.
 * @param {string} valor
 * @returns {string[]}
 */
function fragmentosDoTexto(valor) {
  return valor.split(SEPARA_FRAGMENTO)
    .map(fragmento => fragmento.trim())
    .filter(fragmento => fragmento.length >= 6 || fragmento.split(/\s+/).length >= 2);
}

/**
 * Compara cada JSON de tradução do diff com a versão da base. Só devolve algo
 * quando todo arquivo em `locales/**` tem exatamente o mesmo conjunto de folhas
 * e só valores de texto mudaram. Chave nova/removida, JSON ilegível, valor
 * não textual ou valor antigo sem pedaço afirmável (só placeholder ou palavra
 * curta) → null, e a seleção segue a regra atual (na dúvida, roda tudo).
 * @param {{ arquivos: string[], lerAntes: (rel: string) => string | null,
 *   lerDepois: (rel: string) => string }} entrada
 * @returns {{ arquivos: string[], fragmentos: string[] } | null}
 */
function traducoesSoTexto({ arquivos, lerAntes, lerDepois }) {
  const locais = arquivos.filter(arquivo => LOCALE.test(arquivo));
  if (locais.length === 0) return null;
  /** @type {Set<string>} */
  const fragmentos = new Set();
  for (const arquivo of locais) {
    let antes;
    let depois;
    try {
      const textoAntes = lerAntes(arquivo);
      if (textoAntes === null) return null;
      antes = folhasDeTraducao(JSON.parse(textoAntes));
      depois = folhasDeTraducao(JSON.parse(lerDepois(arquivo)));
    } catch {
      return null;
    }
    if (!antes || !depois || antes.size !== depois.size) return null;
    for (const [chave, valor] of antes) {
      const novo = depois.get(chave);
      if (novo === undefined) return null;
      if (novo === valor) continue;
      const pedacos = fragmentosDoTexto(valor);
      if (pedacos.length === 0) return null; // nada que um teste consiga afirmar
      for (const pedaco of pedacos) fragmentos.add(pedaco);
    }
  }
  return { arquivos: locais, fragmentos: [...fragmentos] };
}

/**
 * Testes de navegador que afirmam algum pedaço do texto antigo removido, mais os
 * de localização, que sempre rodam nesse caso.
 * @param {string[]} navegador
 * @param {string[]} fragmentos
 * @param {(rel: string) => string} lerDepois
 * @returns {string[]}
 */
function testesDoTextoAntigo(navegador, fragmentos, lerDepois) {
  return navegador.filter(nome => {
    if (LOCALIZACAO.test(nome)) return true;
    let fonte;
    try {
      fonte = lerDepois(`tests/${nome}`);
    } catch {
      return true; // sem fonte legível, na dúvida roda
    }
    return fragmentos.some(fragmento => fonte.includes(fragmento));
  });
}

/** @param {string} texto */
function escaparRegex(texto) {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `goto` direto na raiz: `goto('/')`. */
const GOTO_RAIZ_LITERAL = /\.goto\s*\(\s*(['"])\/\1\s*[,)]/;
/** `goto` na raiz somando a barra: `goto(base + '/')`. */
const GOTO_RAIZ_SOMA = /\.goto\s*\(\s*[A-Za-z_$][\w$]*(?:\.[\w$]+)*\s*\+\s*(['"])\/\1\s*[,)]/;
/** Argumento de `goto` em template: `${base}/`, `http://host:${port}/`. */
const GOTO_TEMPLATE = /\.goto\s*\(\s*`([^`]*)`\s*[,)]/g;

/** Depois da base/URL, o template aponta para a raiz (`/`, `/?x`). */
function sufixoNaRaiz(/** @type {string} */ sufixo) {
  return sufixo === '/' || /^\/[?#]/.test(sufixo);
}

/**
 * Conteúdo de template de `goto` que navega para a raiz: `/`, URL absoluta sem
 * caminho ou uma única interpolação da base/porta seguida de `/`. `/pa${x}/` e
 * `http://host/base/${x}/` não contam (a interpolação faz parte do caminho).
 * @param {string} conteudo
 * @returns {boolean}
 */
function templateNaRaiz(conteudo) {
  const abre = conteudo.lastIndexOf('${');
  if (abre === -1) {
    return /^https?:\/\/[^/]+\/(?:[?#].*)?$/.test(conteudo) || sufixoNaRaiz(conteudo);
  }
  const fecha = conteudo.lastIndexOf('}');
  if (conteudo.indexOf('${') !== abre || fecha < abre) return false;
  if (!sufixoNaRaiz(conteudo.slice(fecha + 1))) return false;
  const antes = conteudo.slice(0, abre);
  return antes === '' || /^https?:\/\/[^/]+$/.test(antes);
}

/**
 * A fonte navega para a raiz `/`: `goto('/')`, `goto(base + '/')` ou template
 * com o caminho raiz (`` `${base}/` ``, `` `http://host:${port}/` ``). Citação
 * solta de `/` (URL de API, separador, regex) não conta.
 * @param {string} texto
 * @returns {boolean}
 */
function abreRaiz(texto) {
  if (GOTO_RAIZ_LITERAL.test(texto) || GOTO_RAIZ_SOMA.test(texto)) return true;
  for (const [, conteudo] of texto.matchAll(GOTO_TEMPLATE)) {
    if (templateNaRaiz(conteudo)) return true;
  }
  return false;
}

/** A fonte cita a rota: a raiz só pela navegação de `goto`, o resto por substring. */
function citaRota(/** @type {string} */ texto, /** @type {string} */ rota) {
  return rota === '/' ? abreRaiz(texto) : texto.includes(rota);
}

/**
 * Fonte de cada teste de navegador mais a dos helpers `tests/_*.js` que ele importa
 * (transitivo): é onde aparece o nome de uma página ou de um namespace.
 * @param {Map<string, Set<string>>} grafo
 * @param {((rel: string) => string) | undefined} lerDepois
 * @returns {(nome: string) => string}
 */
function leitorDeFontes(grafo, lerDepois) {
  const dependencias = inverter(grafo);
  /** @type {Map<string, string>} */
  const cache = new Map();
  return nome => {
    const salvo = cache.get(nome);
    if (salvo !== undefined) return salvo;
    let texto = '';
    const visto = new Set([`tests/${nome}`]);
    const fila = [`tests/${nome}`];
    while (fila.length > 0) {
      const arquivo = /** @type {string} */ (fila.pop());
      if (lerDepois) {
        try {
          texto += `\n${lerDepois(arquivo)}`;
        } catch {
          // sem fonte legível: só o nome do teste pode mapear
        }
      }
      for (const dep of dependencias.get(arquivo) ?? []) {
        if (!dep.startsWith('tests/_') || visto.has(dep)) continue;
        visto.add(dep);
        fila.push(dep);
      }
    }
    cache.set(nome, texto);
    return texto;
  };
}

/**
 * Nome do teste que carrega a página pelo nome, citação do arquivo da página ou
 * da rota que o roteador serve para ela.
 */
function testesDaPagina(
  /** @type {string} */ pagina,
  /** @type {string[]} */ navegador,
  /** @type {(nome: string) => string} */ fonte,
  /** @type {string[]} */ rotas = [],
) {
  const arquivo = new RegExp(`(^|[/'"\`\\s])${escaparRegex(pagina)}(-model)?\\.js\\b`);
  return navegador.filter(nome => {
    const texto = fonte(nome);
    return nome.startsWith(`${pagina}-`) || arquivo.test(texto)
      || rotas.some(rota => citaRota(texto, rota));
  });
}

/** Testes da página do namespace, ou que citam o JSON do namespace, mais os que abrem a página pela rota. */
function testesDaPaginaDoNamespace(
  /** @type {string} */ ns,
  /** @type {string[]} */ navegador,
  /** @type {(nome: string) => string} */ fonte,
  /** @type {string[]} */ rotas = [],
) {
  const pagina = PAGINA_DO_NAMESPACE.get(ns) ?? ns;
  const citacao = new RegExp(`(^|[/'"\`\\s])${escaparRegex(ns)}\\.json\\b`
    + `|(^|[/'"\`\\s])${escaparRegex(pagina)}(-model)?\\.(js|json)\\b`);
  return navegador.filter(nome => {
    const texto = fonte(nome);
    return nome.startsWith(`${pagina}-`) || citacao.test(texto)
      || rotas.some(rota => citaRota(texto, rota));
  });
}

/**
 * Testes do namespace: a página dele (nome, citação do JSON e rota) mais, quando o
 * namespace é um módulo de `web/` sem rota própria, as páginas que o carregam pelo
 * grafo de consumidores (ex.: `mes` → Dashboard). `null` quando a rota é conhecida
 * mas o módulo não resolve com segurança (suíte completa).
 * @param {string} ns
 * @param {string[]} navegador
 * @param {(nome: string) => string} fonte
 * @param {Map<string, string[]> | null} rotas página → rotas do roteador
 * @param {Map<string, Set<string>>} consumidores módulo de `web/` → quem lê seus globais
 * @returns {string[] | null}
 */
function testesDoNamespace(ns, navegador, fonte, rotas, consumidores) {
  const pagina = PAGINA_DO_NAMESPACE.get(ns) ?? ns;
  /** @type {Set<string>} */
  const nomes = new Set(testesDaPaginaDoNamespace(
    ns, navegador, fonte, rotas?.get(pagina) ?? [],
  ));
  // Rota desconhecida (roteador ilegível): mantém o casamento por nome/citação;
  // não há grafo confiável para resolver um módulo sem rota.
  if (rotas === null || rotas.has(pagina)) return [...nomes];
  const consumidoras = paginasConsumidoras(`web/${pagina}`, consumidores, rotas);
  if (consumidoras === null) return null;
  for (const consumidora of consumidoras) {
    for (const nome of testesDaPagina(consumidora, navegador, fonte, rotas.get(consumidora))) {
      nomes.add(nome);
    }
  }
  return [...nomes];
}

/**
 * Páginas que carregam um módulo de `web/` sem rota própria, pelo grafo de globais:
 * `mes` publica `MesView`, que `dashboard.js` lê. `null` quando não dá para resolver
 * com segurança (módulo sem global, consumidor que não é página, ciclo sem página).
 * @param {string} modulo chave do grafo de consumidores (ex.: `web/mes`)
 * @param {Map<string, Set<string>>} consumidores
 * @param {Map<string, string[]>} rotas
 * @returns {Set<string> | null}
 */
function paginasConsumidoras(modulo, consumidores, rotas) {
  /** @type {Set<string>} */
  const paginas = new Set();
  const visto = new Set([modulo]);
  const fila = [modulo];
  while (fila.length > 0) {
    const atual = /** @type {string} */ (fila.pop());
    for (const consumidor of consumidores.get(atual) ?? []) {
      if (visto.has(consumidor)) continue;
      visto.add(consumidor);
      const pagina = WEB_PAGINA.exec(`${consumidor}.js`)?.[1];
      if (!pagina) return null;
      // Shell carregado por toda página: o módulo alcança qualquer teste.
      if (WEB_COMPARTILHADO.has(pagina)) return null;
      const rotasDaPagina = rotas.get(pagina);
      if (rotasDaPagina) {
        paginas.add(pagina);
        continue;
      }
      fila.push(consumidor);
    }
  }
  return paginas.size > 0 ? paginas : null;
}

/**
 * Testes de navegador de cada arquivo de `web/` no diff. Página com rota usa nome,
 * citação e rota; módulo sem rota própria soma as páginas que leem o que ele
 * publica. `semResolucao` é o arquivo que não deu para mapear (suíte completa).
 * @param {string[]} diff
 * @param {string[]} navegador
 * @param {(nome: string) => string} fonte
 * @param {Map<string, string[]> | null} rotas
 * @param {Map<string, Set<string>>} consumidores
 * @returns {{ paginas: Map<string, string[]>, semResolucao: string | null }}
 */
function testesDasPaginasWeb(diff, navegador, fonte, rotas, consumidores) {
  /** @type {Map<string, string[]>} */
  const paginas = new Map();
  for (const arquivo of diff) {
    const pagina = WEB_PAGINA.exec(arquivo);
    if (!pagina || WEB_COMPARTILHADO.has(pagina[1])) continue;
    // Rota desconhecida (roteador ilegível): não mapeia a página e cai no "completa".
    if (rotas === null) continue;
    const nome = pagina[1];
    if (rotas.has(nome)) {
      paginas.set(arquivo, testesDaPagina(nome, navegador, fonte, rotas.get(nome)));
      continue;
    }
    // Módulo de apoio (sem rota): os testes do próprio módulo mais os das páginas
    // que o carregam, pelo global que ele publica. Sem resolver, completa.
    const consumidoras = paginasConsumidoras(arquivo.slice(0, -'.js'.length), consumidores, rotas);
    if (consumidoras === null) return { paginas, semResolucao: arquivo };
    const nomes = new Set(testesDaPagina(nome, navegador, fonte));
    for (const consumidora of consumidoras) {
      for (const teste of testesDaPagina(consumidora, navegador, fonte, rotas.get(consumidora))) {
        nomes.add(teste);
      }
    }
    paginas.set(arquivo, [...nomes]);
  }
  return { paginas, semResolucao: null };
}

/**
 * Decide quais testes de navegador rodar para um diff.
 * @param {{ diff: string[] | null, navegador: string[], grafo: Map<string, Set<string>>,
 *   dinamicos?: Map<string, string>, removidos?: { status: string, arquivo: string }[],
 *   rotas?: Map<string, string[]> | null, consumidores?: Map<string, Set<string>>,
 *   lerAntes?: (rel: string) => string | null, lerDepois?: (rel: string) => string }} entrada
 *   `diff` null = o `git diff` falhou; `navegador` = nomes dos arquivos `*.test.js` de navegador;
 *   `dinamicos` = de `lerGrafo`; `removidos` = de `lerMudancas` (apagados e renomeados);
 *   `lerAntes`/`lerDepois` leem a versão da base (ex.: `git show`) e do disco. Sem eles,
 *   `locales/` continua sendo gatilho global. `rotas` = página → rotas do roteador
 *   (de `lerGrafo`); `null`/ausente = rota desconhecida, e página de `web/` completa.
 *   `consumidores` = módulo de `web/` → módulos que leem os globais que ele publica
 *   (de `lerGrafo`): resolve módulo sem rota própria para as páginas que o carregam.
 * @returns {{ completa: boolean, motivo: string, selecionados: string[], motivos: string[] }}
 */
function selecionar({ diff, navegador, grafo, dinamicos = new Map(), removidos = [],
  rotas = null, consumidores = new Map(), lerAntes, lerDepois }) {
  if (diff === null) return completa('git diff falhou ou base inexistente');
  if (diff.length === 0) return completa('diff vazio');
  const removido = removidos[0];
  if (removido) return completa(`${removido.status === 'D' ? 'apagado' : 'renomeado'}: ${removido.arquivo}`);
  const leitores = lerAntes && lerDepois ? { lerAntes, lerDepois } : null;
  const traducao = leitores ? traducoesSoTexto({ arquivos: diff, ...leitores }) : null;
  const somenteTexto = new Set(traducao?.arquivos ?? []);
  const locais = diff.filter(arquivo => LOCALE.test(arquivo));
  // Sem a versão da base não dá para comparar/mapear tradução: na dúvida, completa.
  if (locais.length > 0 && !leitores) return completa(locais[0]);
  const fonte = leitorDeFontes(grafo, lerDepois);
  const { paginas, semResolucao } = testesDasPaginasWeb(diff, navegador, fonte, rotas, consumidores);
  if (semResolucao) return completa(semResolucao);
  const global = diff.find(f => !somenteTexto.has(f) && !paginas.has(f)
    && GATILHOS_GLOBAIS.some(re => re.test(f)));
  if (global) return completa(global);

  const naoResolvidos = requiresNaoResolvidos(navegador, grafo, dinamicos);
  /** @type {Set<string>} */
  const escolhidos = new Set();
  /** @type {Set<string>} */
  const motivos = new Set();
  const marcar = (/** @type {string} */ arquivo, /** @type {string[]} */ nomes, /** @type {string} */ regra) => {
    for (const nome of nomes) escolhidos.add(nome);
    if (nomes.length > 0) motivos.add(`${arquivo} [${regra}]`);
  };
  if (traducao && leitores) {
    motivos.add(`só texto de tradução: ${traducao.arquivos.length} arquivos`);
    for (const nome of navegador.filter(n => FUMACA.includes(n))) escolhidos.add(nome);
    for (const nome of testesDoTextoAntigo(navegador, traducao.fragmentos, leitores.lerDepois)) {
      escolhidos.add(nome);
    }
    // Além de quem afirma o texto, os testes da página do namespace (quando o
    // namespace não é compartilhado).
    for (const arquivo of traducao.arquivos) {
      const ns = NAMESPACE_LOCALE.exec(arquivo)?.[1];
      if (!ns || NAMESPACES_COMPARTILHADOS.has(ns)) continue;
      const nomes = testesDoNamespace(ns, navegador, fonte, rotas, consumidores);
      if (nomes === null) return completa(arquivo);
      marcar(arquivo, nomes, `namespace ${ns}`);
      marcar(arquivo, navegador.filter(n => LOCALIZACAO.test(n)), 'localização');
    }
  }
  for (const arquivo of diff) {
    if (somenteTexto.has(arquivo)) continue;
    if (SEM_EFEITO.some(re => re.test(arquivo))) continue;
    if (LOCALE.test(arquivo)) {
      const ns = NAMESPACE_LOCALE.exec(arquivo)?.[1];
      if (!ns || NAMESPACES_COMPARTILHADOS.has(ns)) return completa(arquivo);
      const nomes = testesDoNamespace(ns, navegador, fonte, rotas, consumidores);
      if (nomes === null || nomes.length === 0) return completa(arquivo);
      marcar(arquivo, nomes, `namespace ${ns}`);
      marcar(arquivo, navegador.filter(n => LOCALIZACAO.test(n)), 'localização');
      continue;
    }
    const teste = TESTE.exec(arquivo);
    if (teste) {
      marcar(arquivo, navegador.filter(n => n === teste[1]), 'teste no diff');
    } else if (AJUDANTE.test(arquivo)) {
      const afetados = dependentes(grafo, [arquivo]);
      // Helper que ninguém importa (ou só ele mesmo no grafo) não tem aresta
      // confiável: na dúvida, tudo.
      if (afetados.size <= 1) return completa(arquivo);
      marcar(arquivo, navegador.filter(n => afetados.has(`tests/${n}`)), 'grafo');
    } else if (paginas.has(arquivo)) {
      const nomes = paginas.get(arquivo) ?? [];
      if (nomes.length === 0) return completa(arquivo); // página sem teste próprio
      marcar(arquivo, nomes, 'página');
    } else if (BACKEND.test(arquivo)) {
      const afetados = dependentes(grafo, [arquivo]);
      marcar(arquivo, navegador.filter(n => afetados.has(`tests/${n}`)), 'grafo');
      for (const [n, dinamico] of naoResolvidos) {
        marcar(arquivo, [n], `require não resolvido em ${dinamico}: ${dinamicos.get(dinamico)}`);
      }
    } else {
      return completa(arquivo);
    }
  }
  if (escolhidos.size > 0) marcar('fumaça', navegador.filter(n => FUMACA.includes(n)), 'fixo');
  const selecionados = navegador.filter(n => escolhidos.has(n));
  return { completa: false, motivo: '', selecionados, motivos: [...motivos] };
}

/** Mudança nestes caminhos não cabe na seleção de PR pequeno: suíte completa. */
const GATILHOS_PEQUENO = GATILHOS_GLOBAIS.filter(re => !re.test('web/x.js') && !re.test('lib/x.js'));
const PAGINA = /^(web|lib)\/(?:.*\/)?([^/.]+)[^/]*$/;

/**
 * Seleção de PR pequeno: além do navegador, também a parte rápida sai do diff. Roda o teste
 * alterado, os testes que requerem o arquivo direto ou por um intermediário (grafo de `require`
 * com profundidade 2: o fecho completo passa pelo servidor e pega quase tudo) e, em
 * mudança de `web/`/`lib/`, os testes de navegador da página (nome do arquivo de teste começa
 * pelo nome do arquivo, sem `-model` etc.) mais a fumaça; sem teste de navegador com esse nome,
 * todo o navegador. Na dúvida, roda tudo (mesmos gatilhos globais, fora `web/` e `lib/`). Ao
 * contrário de `selecionar`, `require` não resolvido não puxa o teste: o risco aceito (e o do
 * fecho cortado) fica com a suíte completa da rodada da `main`.
 * @param {{ diff: string[] | null, testes: string[], navegador: string[],
 *   grafo: Map<string, Set<string>>, removidos?: { status: string, arquivo: string }[] }} entrada
 * @returns {{ completa: boolean, motivo: string, selecionados: string[], motivos: string[] }}
 */
function selecionarPequeno({ diff, testes, navegador, grafo, removidos = [] }) {
  if (diff === null) return completa('git diff falhou ou base inexistente');
  if (diff.length === 0) return completa('diff vazio');
  const removido = removidos[0];
  if (removido) return completa(`${removido.status === 'D' ? 'apagado' : 'renomeado'}: ${removido.arquivo}`);
  const global = diff.find(f => GATILHOS_PEQUENO.some(re => re.test(f)));
  if (global) return completa(global);
  /** @type {Set<string>} */
  const escolhidos = new Set();
  /** @type {Set<string>} */
  const motivos = new Set();
  const marcar = (/** @type {string} */ arquivo, /** @type {string[]} */ nomes, /** @type {string} */ regra) => {
    for (const nome of nomes) escolhidos.add(nome);
    if (nomes.length > 0) motivos.add(`${arquivo} [${regra}]`);
  };
  for (const arquivo of diff) {
    if (SEM_EFEITO.some(re => re.test(arquivo))) continue;
    const teste = TESTE.exec(arquivo);
    const pagina = PAGINA.exec(arquivo);
    if (teste) {
      marcar(arquivo, testes.filter(n => n === teste[1]), 'teste no diff');
      continue;
    }
    if (!BACKEND.test(arquivo) && !pagina) return completa(arquivo);
    if (arquivo.endsWith('.js')) {
      const afetados = dependentes(grafo, [arquivo], 2);
      marcar(arquivo, testes.filter(n => afetados.has(`tests/${n}`)), 'grafo');
    }
    if (pagina) {
      const nome = pagina[2].replace(/-(model|core|view)$/, '');
      const daPagina = navegador.filter(n => n.startsWith(`${nome}-`) || n.startsWith(`${nome}.`));
      marcar(arquivo, daPagina.length ? daPagina : navegador, daPagina.length ? 'página' : 'página sem teste próprio');
    }
  }
  if (navegador.some(n => escolhidos.has(n))) marcar('fumaça', navegador.filter(n => FUMACA.includes(n)), 'fixo');
  return { completa: false, motivo: '', selecionados: testes.filter(n => escolhidos.has(n)), motivos: [...motivos] };
}

/**
 * Texto de `tests/quarentena.txt`: um arquivo por linha, `# comentário` permitido.
 * @param {string} texto
 * @returns {string[]}
 */
function lerQuarentena(texto) {
  return texto.split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
}

/**
 * Tira da rodada os arquivos em quarentena, exceto os que estão no próprio diff.
 * `diff` null (git falhou): não exclui nada, na dúvida roda.
 * @param {{ arquivos: string[], quarentena: string[], diff: string[] | null }} entrada
 * @returns {{ executar: string[], excluidos: string[] }}
 */
function aplicarQuarentena({ arquivos, quarentena, diff }) {
  if (diff === null) return { executar: [...arquivos], excluidos: [] };
  const noDiff = new Set(diff);
  const executar = [];
  const excluidos = [];
  for (const nome of arquivos) {
    const excluir = quarentena.includes(nome) && !noDiff.has(`tests/${nome}`);
    (excluir ? excluidos : executar).push(nome);
  }
  return { executar, excluidos };
}

module.exports = {
  FUMACA, selecionar, selecionarPequeno, lerGrafo, lerMudancas, lerQuarentena, aplicarQuarentena, leitorDaBase,
};
