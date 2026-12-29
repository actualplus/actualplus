'use strict';
// @ts-check
// Método só é seguro quando o receptor ou o resultado prova: nome igual não basta.
const ts = require('typescript');
const { miolo, retornos } = require('./html-fontes.js');

/** O que abre marcação ou fecha um atributo, com qualquer uma das aspas. */
const PERIGOSOS = ['<', '"'];
const TAG_FIXA = /<\/?[a-z][\w-]*(\s+[\w-]+="[^"<>]*")*\s*\/?>/gi;
const NUMERICO = ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike;
const FORMATADOR_INTL = /^(NumberFormat|DateTimeFormat|RelativeTimeFormat)$/;

/** Todas as partes do tipo passam em `aceita`. */
function tipoE(api, node, aceita) {
  const tipo = api.checker.getTypeAtLocation(node);
  return (tipo.isUnion() ? tipo.types : [tipo]).every(aceita);
}

const nomeDoTipo = tipo => tipo.getSymbol()?.getName() ?? '';

/** `toLocaleString` num texto devolve o próprio texto: só vale para número ou data. */
function numeroOuData(api, node) {
  return tipoE(api, node, t => (t.flags & NUMERICO) !== 0 || nomeDoTipo(t) === 'Date');
}

/** `format` do `Intl`; o de um objeto qualquer (ou `ListFormat`) devolve o texto. */
function formatadorIntl(api, node) {
  return tipoE(api, node, t => FORMATADOR_INTL.test(nomeDoTipo(t)));
}

/** Bytes: o alfabeto de base64 e hexadecimal não abre marcação nem fecha atributo. */
function emBytes(node) {
  return /^(crypto\.)?(randomBytes|Buffer\.(from|alloc))\(/.test(miolo(node).getText());
}

/** Caracteres perigosos que este `replace` tira do texto em todas as ocorrências. */
function tirados(padrao, todas) {
  if (ts.isStringLiteralLike(padrao)) return todas ? PERIGOSOS.filter(c => c === padrao.text) : [];
  if (!ts.isRegularExpressionLiteral(padrao)) return [];
  const [, fonte, flags] = /^\/(.*)\/(\w*)$/s.exec(padrao.text) || [];
  if (!todas && !flags.includes('g')) return [];
  const re = new RegExp(fonte, `${flags.replace(/[gy]/g, '')}g`);
  return PERIGOSOS.filter(c => !`a${c}b ${c}${c}`.replace(re, '').includes(c));
}

/** Texto fixo posto depois do escape que devolve marcação montada com o texto. */
function desfaz(padrao, texto) {
  return PERIGOSOS.includes(texto) || texto.replace(TAG_FIXA, '').includes('<')
    || (padrao.getText().includes('&') && PERIGOSOS.some(c => texto.includes(c)));
}

/** O que o segundo argumento de um `replace` faz com o que já foi escapado. */
function troca(api, padrao, valor, amb) {
  if (ts.isStringLiteralLike(valor)) {
    return { limpa: !PERIGOSOS.some(c => valor.text.includes(c)), desfaz: desfaz(padrao, valor.text) };
  }
  const fn = ts.isFunctionLike(valor) ? valor : api.funcaoDe(valor);
  const crus = fn ? api.devolvidos(fn, [], amb) : api.valor(valor, [], amb);
  const solto = !!fn && retornos(fn).some(r => ts.isStringLiteralLike(r) && PERIGOSOS.includes(r.text));
  return { limpa: !!fn && !crus.length && !solto, desfaz: crus.length > 0 || solto };
}

/** A cadeia de `replace` troca `<` e as aspas por texto inofensivo e nada os devolve. */
function escapaMarcacao(api, call, amb) {
  const elos = /** @type {any[]} */ ([]);
  for (let at = call; ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression);
    at = miolo(at.expression.expression)) elos.unshift(at);
  const fora = new Set();
  for (const elo of elos) {
    const metodo = elo.expression.name.text;
    const [padrao, valor] = elo.arguments;
    if (!/^replace(All)?$/.test(metodo) || !valor) continue;
    const efeito = troca(api, padrao, valor, amb);
    if (efeito.limpa) tirados(padrao, metodo === 'replaceAll').forEach(c => fora.add(c));
    else if (efeito.desfaz) fora.clear();
  }
  return PERIGOSOS.every(c => fora.has(c));
}

module.exports = { numeroOuData, formatadorIntl, emBytes, escapaMarcacao };
