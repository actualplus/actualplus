'use strict';
// @ts-check
// Programa do TypeScript e consultas à árvore usadas pela regra `html-sem-escape`.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const DIRS = ['web', 'daemon', 'actual', 'lib', 'email', 'orchestration', 'pluggy', 'integrations'];

/** @param {string} root @returns {string[]} caminhos absolutos do código de produto */
function arquivos(root) {
  const soltos = fs.readdirSync(root).filter(nome => nome.endsWith('.js'));
  const emPastas = DIRS.filter(dir => fs.existsSync(path.join(root, dir))).flatMap(dir => fs
    .readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })
    .filter(nome => /\.[cm]?js$/.test(nome) && !/(^|\/)(node_modules|vendor)\//.test(nome))
    .map(nome => `${dir}/${nome}`));
  return [...soltos, ...emPastas].map(rel => path.join(root, rel));
}

/** @param {string} root */
function programa(root) {
  const nomes = arquivos(root);
  const program = ts.createProgram(nomes, {
    allowJs: true, checkJs: true, noEmit: true, strict: true, skipLibCheck: true,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [],
  });
  const fontes = nomes.map(nome => program.getSourceFile(nome)).filter(Boolean);
  return { checker: program.getTypeChecker(), fontes: /** @type {any[]} */ (fontes) };
}

/** @param {any} node @param {(n: any) => void} fn */
function visitar(node, fn) {
  fn(node);
  node.forEachChild(filho => visitar(filho, fn));
}

/** Tira parênteses, asserções e `await`. @param {any} node */
function miolo(node) {
  let at = node;
  while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isNonNullExpression(at)
    || ts.isSatisfiesExpression(at) || ts.isAwaitExpression(at)) at = at.expression;
  return at;
}

/** Expressões devolvidas pela função. @param {any} fn @returns {any[]} */
function retornos(fn) {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const out = [];
  const andar = node => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
    node.forEachChild(andar);
  };
  fn.body.forEachChild(andar);
  return out;
}

/** Nomes que o arquivo entrega num objeto (`{ pill }`, `{ card: _card }`). */
function expostas(fonte) {
  const nomes = new Set();
  visitar(fonte, node => {
    if (ts.isShorthandPropertyAssignment(node)) nomes.add(node.name.text);
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer)) nomes.add(node.initializer.text);
  });
  return nomes;
}

/**
 * Funções por nome no projeto: os módulos do web/ se expõem por global
 * (`ActualUI.chartCard`), que o verificador de tipos não liga à declaração.
 * @param {any[]} fontes @returns {Map<string, any[]>}
 */
function funcoesPorNome(fontes) {
  const porNome = new Map();
  for (const fonte of fontes) {
    const expostos = expostas(fonte);
    visitar(fonte, node => {
      const fn = (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node))
        ? node.initializer : ts.isFunctionDeclaration(node) ? node : null;
      if (!fn || !ts.isFunctionLike(fn) || !(/** @type {any} */ (fn).body)) return;
      const nome = /** @type {any} */ (node).name?.getText();
      if (!nome) return;
      if (ts.isPropertyAssignment(node) || expostos.has(nome)) /** @type {any} */ (fn).exposta = true;
      porNome.set(nome, [...(porNome.get(nome) || []), fn]);
    });
  }
  return porNome;
}

/** Partes de uma soma `a + b + c`. @param {any} node @returns {any[]} */
function parcelas(node) {
  const expr = miolo(node);
  return ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken
    ? [...parcelas(expr.left), ...parcelas(expr.right)] : [expr];
}

/** Função que monta HTML: o interior dela é conferido no próprio arquivo. @param {any} fn */
function montaHtml(fn) {
  return retornos(fn).some(expr => {
    let achou = false;
    visitar(expr, node => {
      const texto = ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) ? node.text : '';
      achou ||= /<\/?[a-z]/i.test(texto);
    });
    return achou;
  });
}

module.exports = { arquivos, programa, funcoesPorNome, visitar, miolo, retornos, parcelas, montaHtml };
