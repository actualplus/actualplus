'use strict';
// @ts-check
// Análise estática de um arquivo de teste para a seleção (`test-selection.js`):
// argumentos de `require(...)`. Quando algo não se resolve estaticamente o resultado diz isso,
// e quem chama trata a falta de informação como "depende de tudo".

const ASPAS = new Set(["'", '"', '`']);

/**
 * Pula string, template (com `${}` aninhado) ou comentário que começa em `i`.
 * @param {string} texto
 * @param {number} i
 * @returns {number} índice logo após o trecho, ou `i` se nada começa ali
 */
function pular(texto, i) {
  const c = texto[i];
  if (c === '/' && texto[i + 1] === '*') {
    const fim = texto.indexOf('*/', i + 2);
    return fim < 0 ? texto.length : fim + 2;
  }
  if (c === '/' && texto[i + 1] === '/') {
    const fim = texto.indexOf('\n', i);
    return fim < 0 ? texto.length : fim;
  }
  if (!ASPAS.has(c)) return i;
  let j = i + 1;
  while (j < texto.length && texto[j] !== c) {
    if (texto[j] === '\\') j += 1;
    else if (c === '`' && texto[j] === '$' && texto[j + 1] === '{') j = pularChaves(texto, j + 1) - 1;
    j += 1;
  }
  return j + 1;
}

/**
 * `abertura` aponta para `{`; devolve o índice logo após a `}` correspondente.
 * @param {string} texto
 * @param {number} abertura
 * @returns {number}
 */
function pularChaves(texto, abertura) {
  let nivel = 0;
  let i = abertura;
  while (i < texto.length) {
    const depois = pular(texto, i);
    if (depois !== i) {
      i = depois;
      continue;
    }
    if (texto[i] === '{') nivel += 1;
    if (texto[i] === '}') nivel -= 1;
    i += 1;
    if (nivel === 0) return i;
  }
  return texto.length;
}

/**
 * Argumentos (texto cru, sem comentários nas pontas) da chamada cujo `(` está em `abertura`.
 * @param {string} texto
 * @param {number} abertura
 * @returns {string[]}
 */
function argumentos(texto, abertura) {
  /** @type {string[]} */
  const args = [];
  let nivel = 0;
  let inicio = abertura + 1;
  let i = abertura;
  while (i < texto.length) {
    const depois = pular(texto, i);
    if (depois !== i) {
      i = depois;
      continue;
    }
    const c = texto[i];
    if ('([{'.includes(c)) nivel += 1;
    if (')]}'.includes(c)) nivel -= 1;
    if (nivel === 0 || (nivel === 1 && c === ',')) {
      args.push(texto.slice(inicio, i).trim());
      inicio = i + 1;
    }
    if (nivel === 0) break;
    i += 1;
  }
  return args.filter(a => a !== '');
}

/** Chamadas `nome(`: função (1º grupo da regex, se houver) e argumentos de cada ocorrência. */
function chamadas(/** @type {string} */ texto, /** @type {RegExp} */ nome) {
  return [...texto.matchAll(nome)].map(m => ({
    funcao: m[1] ?? '',
    args: argumentos(texto, /** @type {number} */ (m.index) + m[0].length - 1),
  }));
}

const LITERAL = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|` + '`[^`$\\\\]*`)';
const SO_LITERAIS = new RegExp(`^${LITERAL}(?:\\s*\\+\\s*${LITERAL})*$`);

/**
 * Valor de uma expressão feita só de literais de texto e `+` (parênteses e comentários
 * permitidos). Variável, chamada ou `${}` → null.
 * @param {string} expr
 * @returns {string | null}
 */
function valorLiteral(expr) {
  let sem = expr.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  while (sem.startsWith('(') && sem.endsWith(')')) sem = sem.slice(1, -1).trim();
  if (!SO_LITERAIS.test(sem)) return null;
  let valor = '';
  for (const m of sem.matchAll(new RegExp(LITERAL, 'g'))) valor += m[0].slice(1, -1);
  return valor;
}

/** `require(`: o lookbehind exclui `require.resolve(` e métodos de outros objetos. */
const CHAMADA_REQUIRE = /(?<![\w.$])require\s*\(/g;

/**
 * Especificadores relativos resolvidos e os `require` cujo argumento não se resolve.
 * @param {string} texto
 * @returns {{ relativos: string[], naoResolvidos: string[] }}
 */
function lerRequires(texto) {
  /** @type {string[]} */
  const relativos = [];
  /** @type {string[]} */
  const naoResolvidos = [];
  for (const { args } of chamadas(texto, CHAMADA_REQUIRE)) {
    if (args.length === 0) continue;
    const valor = valorLiteral(args[0]);
    if (valor === null) naoResolvidos.push(args[0]);
    else if (valor.startsWith('.')) relativos.push(valor);
  }
  return { relativos, naoResolvidos };
}

module.exports = { argumentos, valorLiteral, lerRequires };
