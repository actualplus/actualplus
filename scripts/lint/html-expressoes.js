'use strict';
// @ts-check
// Trechos crus de cada forma de expressão: literal, template, soma, ternário,
// objeto, lista, acesso, nome e chamada.
const ts = require('typescript');
const { parcelas } = require('./html-fontes.js');
const { chamada } = require('./html-chamadas.js');
const { identificador } = require('./html-nomes.js');
const { nomeDe } = require('./html-gravacoes.js');

function cru(api, node, caminho, amb) {
  if (ts.isLiteralExpression(node) || node.kind === ts.SyntaxKind.TrueKeyword
    || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return [];
  if (ts.isTemplateExpression(node)) return api.todos(node.templateSpans.map(s => s.expression), [], amb);
  if (ts.isConditionalExpression(node)) return api.todos([node.whenTrue, node.whenFalse], caminho, amb);
  if (ts.isBinaryExpression(node)) return binaria(api, node, caminho, amb);
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)
    || ts.isTypeOfExpression(node) || ts.isVoidExpression(node)) return [];
  if (ts.isObjectLiteralExpression(node)) return objeto(api, node, caminho, amb);
  if (ts.isArrayLiteralExpression(node)) return lista(api, node, caminho, amb);
  if (ts.isIdentifier(node)) return identificador(api, node, caminho, amb);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    return acesso(api, node, caminho, amb);
  }
  if (ts.isCallExpression(node)) return chamada(api, node, caminho, amb);
  if (ts.isNewExpression(node) && /^(Set|Map)$/.test(node.expression.getText())) {
    return api.todos(node.arguments || [], caminho, amb);
  }
  return [null];
}

function binaria(api, node, caminho, amb) {
  const op = node.operatorToken.kind;
  const K = ts.SyntaxKind;
  // Soma longa é uma árvore funda à esquerda: achatada, não gasta profundidade.
  if (op === K.PlusToken) return api.todos(parcelas(node), caminho, amb);
  if ([K.BarBarToken, K.QuestionQuestionToken, K.BarBarEqualsToken, K.QuestionQuestionEqualsToken,
    K.AmpersandAmpersandEqualsToken, K.PlusEqualsToken].includes(op)) {
    return api.todos([node.left, node.right], caminho, amb);
  }
  if ([K.AmpersandAmpersandToken, K.EqualsToken, K.CommaToken].includes(op)) {
    return api.valor(node.right, caminho, amb);
  }
  // O que sobra (comparação e aritmética) devolve número ou booleano.
  return [];
}

function objeto(api, node, caminho, amb) {
  const [passo, ...resto] = caminho;
  if (passo === undefined) return [null];
  if (passo === '{chaves}') {
    return node.properties.flatMap(p => {
      if (ts.isSpreadAssignment(p)) return api.valor(p.expression, caminho, amb);
      return ts.isComputedPropertyName(p.name) ? api.valor(p.name.expression, resto, amb) : [];
    });
  }
  return node.properties.flatMap(p => {
    if (ts.isSpreadAssignment(p)) return api.valor(p.expression, caminho, amb);
    // Chave que só se sabe em execução pode ser a procurada.
    const nome = nomeDe(p.name);
    if (passo !== '[]' && nome && nome !== passo) return [];
    return membro(api, p, resto, amb);
  });
}

function membro(api, p, resto, amb) {
  if (ts.isPropertyAssignment(p)) return api.valor(p.initializer, resto, amb);
  if (ts.isShorthandPropertyAssignment(p)) return api.valor(p.name, resto, amb);
  if (ts.isGetAccessorDeclaration(p)) return api.devolvidos(p, resto, amb);
  // Só com `set`, a leitura é `undefined`; método lido sem chamar não é texto provado.
  return ts.isSetAccessorDeclaration(p) ? [] : [null];
}

function lista(api, node, caminho, amb) {
  const [passo, ...resto] = caminho;
  return node.elements.flatMap((item, i) => {
    if (ts.isSpreadElement(item)) return api.valor(item.expression, caminho.length ? caminho : ['[]'], amb);
    if (ts.isOmittedExpression(item)) return [];
    if (/^\d+$/.test(passo) && Number(passo) !== i) return [];
    return api.valor(item, resto, amb);
  });
}

function acesso(api, node, caminho, amb) {
  if (ts.isElementAccessExpression(node)) {
    const k = node.argumentExpression;
    const passo = ts.isStringLiteralLike(k) || ts.isNumericLiteral(k) ? k.text : '[]';
    return api.valor(node.expression, [passo, ...caminho], amb);
  }
  // `size` de Set e Map já é número pelo tipo; o de dado desconhecido pode ser texto.
  if (node.name.text === 'length') return [];
  const crus = api.valor(node.expression, [node.name.text, ...caminho], amb);
  // `x.tituloHtml` é HTML pronto: quem o grava é conferido onde grava.
  return !caminho.length && node.name.text.endsWith('Html') ? crus.filter(Boolean) : crus;
}

module.exports = { cru };
