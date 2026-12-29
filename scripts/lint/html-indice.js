'use strict';
// @ts-check
// Nomes do projeto: a que declaração apontam, onde são escritos e onde são usados.
const ts = require('typescript');
const { visitar } = require('./html-fontes.js');

/** `x = v`, `x += v`, `x.p = v`, `x[k] = v`: nome alvo, caminho e valores. */
function atribuicao(node) {
  const op = node.operatorToken.kind;
  if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) return [];
  if (ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left)) {
    return alvosDoPadrao(node.left).map(alvo => ({ alvo, passos: [], valores: [node.right] }));
  }
  const passos = [];
  let alvo = node.left;
  while (ts.isPropertyAccessExpression(alvo) || ts.isElementAccessExpression(alvo)) {
    passos.unshift(ts.isPropertyAccessExpression(alvo) ? alvo.name.text : '[]');
    alvo = alvo.expression;
  }
  return ts.isIdentifier(alvo) ? [{ alvo, passos, valores: [node.right] }] : [];
}

/** Nomes gravados por `({ a, b: c } = v)` e `[d, ...e] = v`. */
function alvosDoPadrao(padrao) {
  const alvos = [];
  visitar(padrao, node => {
    if (!ts.isIdentifier(node)) return;
    const pai = node.parent;
    if (ts.isArrayLiteralExpression(pai) || ts.isSpreadElement(pai) || ts.isSpreadAssignment(pai)
      || (ts.isShorthandPropertyAssignment(pai) && pai.name === node)
      || (ts.isPropertyAssignment(pai) && pai.initializer === node)) alvos.push(node);
  });
  return alvos;
}

/** `x.push(v)` e os outros métodos que põem valor na coleção. */
function insercao(node) {
  if (!ts.isPropertyAccessExpression(node.expression)) return [];
  const { expression: alvo, name } = node.expression;
  if (!ts.isIdentifier(alvo) || !/^(push|unshift|set|add|splice|fill)$/.test(name.text)) return [];
  const de = { set: 1, splice: 2 }[name.text] ?? 0;
  const valores = name.text === 'fill' ? node.arguments.slice(0, 1) : node.arguments.slice(de);
  return [{ alvo, passos: ['[]'], valores }];
}

/** `for (x of lista)` com `x` declarado antes. */
function laco(node) {
  if (!ts.isIdentifier(node.initializer)) return [];
  const le = [ts.isForOfStatement(node) ? '[]' : '{chaves}'];
  return [{ alvo: node.initializer, passos: [], valores: [node.expression], le }];
}

function escritasDe(node) {
  if (ts.isBinaryExpression(node)) return atribuicao(node);
  if (ts.isCallExpression(node)) return insercao(node);
  return ts.isForOfStatement(node) || ts.isForInStatement(node) ? laco(node) : [];
}

/** @param {any} checker */
function criarIndice(checker) {
  /** @type {Map<any, {escritas: Map<any, any[]>, usos: Map<any, any[]>}>} */
  const indices = new Map();
  const simbolo = node => {
    const s = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    return s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  };

  /** Escritas (`x = v`, `x.p = v`, `x.push(v)`) e usos de cada nome do arquivo. */
  function indice(fonte) {
    let dados = indices.get(fonte);
    if (dados) return dados;
    dados = { escritas: new Map(), usos: new Map() };
    const juntar = (mapa, chave, item) => (mapa.get(chave) || mapa.set(chave, []).get(chave)).push(item);
    visitar(fonte, node => {
      if (ts.isIdentifier(node)) {
        const s = simbolo(node);
        if (s && s.valueDeclaration?.name !== node) juntar(dados.usos, s, node);
      }
      for (const escrita of escritasDe(node)) {
        const s = simbolo(escrita.alvo);
        if (s) juntar(dados.escritas, s, escrita);
      }
    });
    indices.set(fonte, dados);
    return dados;
  }

  return { simbolo, indice };
}

module.exports = { criarIndice };
