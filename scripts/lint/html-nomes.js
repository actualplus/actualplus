'use strict';
// @ts-check
// Origem de um nome: variável, desestruturação, laço, parâmetro (de quem chama, do
// método de lista que o alimenta ou do tema do e-mail) e tudo que é escrito nele.
const ts = require('typescript');

const METODOS_DE_LISTA = /^(map|flatMap|forEach|filter|find|findLast|some|every|sort|toSorted|reduce|findIndex)$/;

function identificador(api, node, caminho, amb) {
  if (node.text === 'undefined' || node.text === 'NaN') return [];
  const s = api.simbolo(node);
  const decl = s?.valueDeclaration;
  if (!decl) return [null];
  const origem = declaracao(api, decl, caminho, amb);
  const escritas = api.indice(decl.getSourceFile()).escritas.get(s) || [];
  return [...origem, ...escritas.flatMap(e => escrito(api, e, caminho, amb))];
}

function declaracao(api, decl, caminho, amb) {
  if (ts.isParameter(decl)) return parametro(api, decl, caminho, amb);
  if (ts.isBindingElement(decl)) return desmontado(api, decl, caminho, amb);
  if (ts.isShorthandPropertyAssignment(decl)) return [null];
  if (ts.isPropertyAssignment(decl)) return api.valor(decl.initializer, caminho, amb);
  if (!ts.isVariableDeclaration(decl)) return [null];
  const laco = decl.parent.parent;
  if (ts.isForOfStatement(laco)) return api.valor(laco.expression, ['[]', ...caminho], amb);
  if (ts.isForInStatement(laco)) return api.valor(laco.expression, ['{chaves}', ...caminho], amb);
  if (ts.isCatchClause(decl.parent)) return [null];
  return decl.initializer ? api.valor(decl.initializer, caminho, amb) : [];
}

function escrito(api, escrita, caminho, amb) {
  let resto = caminho;
  for (const passo of escrita.passos) {
    // Lista interpolada direto junta os elementos no texto.
    const serve = resto.length
      ? resto[0] === passo || passo === '[]' || resto[0] === '[]' : passo === '[]';
    if (!serve) return [];
    resto = resto.slice(1);
  }
  return escrita.valores.flatMap(v => api.valor(v, [...(escrita.le || []), ...resto], amb));
}

/** `const { a } = x` e `([k, v]) => …` leem um pedaço da origem. */
function desmontado(api, elemento, caminho, amb) {
  const padrao = elemento.parent;
  const nome = elemento.propertyName || elemento.name;
  const passo = ts.isArrayBindingPattern(padrao)
    ? String(padrao.elements.indexOf(elemento)) : nome.getText();
  const inicial = elemento.initializer ? api.valor(elemento.initializer, caminho, amb) : [];
  const resto = elemento.dotDotDotToken ? caminho : [passo, ...caminho];
  const dono = padrao.parent;
  return [...inicial, ...declaracao(api, dono, resto, amb)];
}

function parametro(api, decl, caminho, amb) {
  const fn = decl.parent;
  const posicao = fn.parameters.indexOf(decl);
  const padrao = decl.initializer ? api.valor(decl.initializer, caminho, amb) : [];
  for (let at = amb; at; at = at.pai) {
    if (at.fn !== fn) continue;
    return [...padrao, ...argumentos(api, decl, at.args, caminho, at.pai)];
  }
  const pai = fn.parent;
  if (ts.isCallExpression(pai) && pai.arguments.includes(fn)) {
    return [...padrao, ...retorno(api, pai, fn, posicao, caminho, amb)];
  }
  return [...padrao, ...(tema(api, decl, caminho) ?? pelosUsos(api, decl, caminho))];
}

/** O que os argumentos de uma chamada entregam ao parâmetro; `...p` junta o resto. */
function argumentos(api, decl, args, caminho, amb) {
  const posicao = decl.parent.parameters.indexOf(decl);
  if (decl.dotDotDotToken) {
    return args.slice(posicao).flatMap(arg => api.valor(arg, caminho.slice(1), amb));
  }
  return args[posicao] ? api.valor(args[posicao], caminho, amb) : [];
}

/**
 * Em `email/`, o parâmetro `t`/`theme` é o tema devolvido por `getTheme`: cada
 * propriedade lida vale o que o tema declara (cor fixa passa, `t.quote` não).
 */
function tema(api, decl, caminho) {
  const [dono] = api.porNome.get('getTheme') || [];
  if (!dono || !caminho.length || !/^(t|theme)$/.test(decl.name.getText())) return null;
  if (!/[\\/]email[\\/]/.test(decl.getSourceFile().fileName)) return null;
  // Parâmetro chamado `t` que não é o tema: a propriedade lida não está declarada nele.
  const assinatura = api.checker.getSignatureFromDeclaration(dono);
  const posta = [...api.indice(dono.getSourceFile()).escritas.values()].flat()
    .some(e => e.passos[0] === caminho[0]);
  const tipo = api.checker.getReturnTypeOfSignature(assinatura);
  if (!posta && !tipo.getProperty(caminho[0])) return null;
  return api.devolvidos(dono, caminho, null);
}

/** Parâmetro de função passada a `.map`, `.forEach`, `.reduce`, `Array.from`. */
function retorno(api, call, fn, posicao, caminho, amb) {
  const alvo = call.expression;
  if (alvo.getText() === 'Array.from') {
    return posicao === 0 ? api.valor(call.arguments[0], ['[]', ...caminho], amb) : [];
  }
  // O que `replace` entrega à função é pedaço do próprio texto.
  if (ts.isPropertyAccessExpression(alvo) && /^replace(All)?$/.test(alvo.name.text)) {
    return api.valor(alvo.expression, caminho, amb);
  }
  if (!ts.isPropertyAccessExpression(alvo) || !METODOS_DE_LISTA.test(alvo.name.text)) return [null];
  const elemento = () => api.valor(alvo.expression, ['[]', ...caminho], amb);
  if (alvo.name.text === 'reduce') {
    if (posicao === 1) return elemento();
    if (posicao !== 0) return posicao === 2 ? [] : [null];
    const inicial = call.arguments[1] ? api.valor(call.arguments[1], caminho, amb) : [];
    return [...inicial, ...api.devolvidos(fn, caminho, amb)];
  }
  if (/^(sort|toSorted)$/.test(alvo.name.text)) return elemento();
  if (posicao === 0) return elemento();
  // O segundo argumento é o índice numa lista, mas a chave num Map.
  const receptor = api.checker.getTypeAtLocation(alvo.expression).getSymbol()?.getName() ?? '';
  return posicao === 1 && !/(Map|Set|Headers|Params|FormData)$/.test(receptor) ? [] : [null];
}

/**
 * Parâmetro de função local: junta o que cada chamada do arquivo passa. Função
 * sem chamada visível, ou entregue como valor a quem não se enxerga, fica crua.
 */
function pelosUsos(api, decl, caminho) {
  const fn = decl.parent;
  const posicao = fn.parameters.indexOf(decl);
  const nome = fn.name || (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : null);
  const s = nome && ts.isIdentifier(nome) && api.simbolo(nome);
  if (!s) return [null];
  const usos = api.indice(fn.getSourceFile()).usos.get(s) || [];
  if (!usos.length) return [null];
  return usos.flatMap(uso => {
    const pai = uso.parent;
    if (ts.isCallExpression(pai) && pai.expression === uso) {
      return argumentos(api, decl, pai.arguments, caminho, null);
    }
    if (ts.isCallExpression(pai) && pai.arguments.includes(uso)) {
      return retorno(api, pai, fn, posicao, caminho, null);
    }
    return [null];
  });
}

module.exports = { identificador };
