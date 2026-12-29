'use strict';
// @ts-check
// Pontos que gravam uma propriedade HTML (`html`, `…Html`, `innerHTML`, `outerHTML`):
// objeto (inclusive abreviada, método e `get`), campo de classe, atribuição e
// desestruturação. Quem lê `x.tituloHtml` depende de todos eles.
const ts = require('typescript');
const { miolo, retornos, visitar } = require('./html-fontes.js');

const NOME_HTML = /^(html|innerHTML|outerHTML)$|Html$/;

/** Nome da propriedade escrita ou lida; vazio quando só se sabe em execução. */
function nomeDe(node) {
  if (!node) return '';
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const chave = ts.isElementAccessExpression(node) ? node.argumentExpression
    : ts.isComputedPropertyName(node) ? node.expression : null;
  if (chave) return ts.isStringLiteralLike(chave) ? chave.text : '';
  return node.text ?? '';
}

const acessoHtml = node => (ts.isPropertyAccessExpression(node)
  || ts.isElementAccessExpression(node)) && NOME_HTML.test(nomeDe(node));

/** `({ html } = row)` e `[x.aHtml] = v`: o literal à esquerda não monta objeto. */
function emPadrao(node) {
  let at = node;
  while (ts.isObjectLiteralExpression(at) || ts.isArrayLiteralExpression(at)
    || ts.isPropertyAssignment(at) || ts.isShorthandPropertyAssignment(at)
    || ts.isSpreadElement(at) || ts.isSpreadAssignment(at)) {
    const pai = at.parent;
    if (ts.isForOfStatement(pai)) return pai.initializer === at;
    if (ts.isBinaryExpression(pai) && pai.left === at
      && pai.operatorToken.kind === ts.SyntaxKind.EqualsToken) return true;
    at = pai;
  }
  return false;
}

/** Valor posto por uma propriedade de objeto ou campo de classe. */
function declarada(node, checker) {
  if (!NOME_HTML.test(nomeDe(node.name))) return [];
  if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)) return retornos(node);
  const valor = ts.isShorthandPropertyAssignment(node) ? node.name : node.initializer;
  if (!valor) return [];
  const escrito = miolo(valor);
  if (ts.isArrowFunction(escrito) || ts.isFunctionExpression(escrito)) return retornos(escrito);
  return dado(valor, checker);
}

/** `{ legendHtml }` e `window.xHtml = fn` expõem a função, não gravam HTML: vale o tipo. */
const dado = (valor, checker) => (checker.getTypeAtLocation(valor).getCallSignatures().length
  ? [] : [valor]);

function atribuida(node, checker) {
  const op = node.operatorToken.kind;
  if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) return [];
  if (acessoHtml(node.left)) return dado(node.right, checker);
  const { left } = node;
  if (!ts.isObjectLiteralExpression(left) && !ts.isArrayLiteralExpression(left)) return [];
  let grava = false;
  visitar(node.left, alvo => { grava ||= acessoHtml(alvo); });
  return grava ? [node.right] : [];
}

/** Expressões que este nó grava numa propriedade HTML. @returns {any[]} */
function gravacoes(node, checker) {
  if (ts.isBinaryExpression(node)) return atribuida(node, checker);
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
    return emPadrao(node) ? [] : declarada(node, checker);
  }
  if (ts.isPropertyDeclaration(node) || ts.isMethodDeclaration(node)
    || ts.isGetAccessorDeclaration(node)) return declarada(node, checker);
  return [];
}

module.exports = { gravacoes, nomeDe };
