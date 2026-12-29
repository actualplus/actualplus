'use strict';
// @ts-check
// De onde vem o valor: segue variável, parâmetro, propriedade, elemento de lista e
// retorno de função até provar que o texto é seguro ou achar o trecho cru.
//
// `valor(node, caminho, amb)` devolve os trechos crus. `caminho` é o que ainda falta
// ler do valor (`['[]', 'label']` = a propriedade `label` de cada elemento) e `null`
// na lista quer dizer "não dá para saber", atribuído à expressão que o consumiu.
const ts = require('typescript');
const { miolo, retornos, parcelas } = require('./html-fontes.js');
const { criarIndice } = require('./html-indice.js');
const { cru } = require('./html-expressoes.js');
const { funcaoDe } = require('./html-chamadas.js');

const SEGURO = ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike
  | ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void | ts.TypeFlags.Never
  | ts.TypeFlags.StringLiteral;
const PROFUNDIDADE = 40;

function seguroPeloTipo(checker, node) {
  const tipo = checker.getTypeAtLocation(node);
  const partes = tipo.isUnion() ? tipo.types : [tipo];
  return partes.every(parte => (parte.flags & SEGURO) !== 0);
}

/**
 * Cache por expressão, caminho e ambiente, com corte de ciclo e de profundidade.
 * @param {(expr: any, caminho: string[], amb: any) => any[]} calcular
 */
function memorizar(calcular) {
  /** @type {Map<string, number>} chave em avaliação → profundidade */
  const abertos = new Map();
  const prontos = new Map();
  let nivel = 0;
  /** Menor profundidade a que um ciclo voltou durante a avaliação corrente. */
  let volta = Infinity;
  return (/** @type {any} */ node, /** @type {string[]} */ caminho = [],
    /** @type {any} */ amb = null) => {
    const expr = miolo(node);
    const chave = `${expr.pos}:${expr.end}:${expr.getSourceFile().fileName}|${caminho.join('.')}|${amb?.id ?? ''}`;
    const pronto = prontos.get(chave);
    if (pronto) return pronto;
    const emAberto = abertos.get(chave);
    if (emAberto !== undefined) {
      volta = Math.min(volta, emAberto);
      return [];
    }
    if (nivel >= PROFUNDIDADE) return [caminho.length ? null : expr];
    const meu = nivel++;
    abertos.set(chave, meu);
    const antes = volta;
    volta = Infinity;
    try {
      const crus = calcular(expr, caminho, amb);
      const fim = [...new Set(caminho.length ? crus : crus.map(item => item ?? expr))];
      // Ciclo que volta a um nó acima deste deixa o resultado parcial: não vai ao cache.
      if (volta >= meu) prontos.set(chave, fim);
      return fim;
    } finally {
      volta = Math.min(antes, volta >= meu ? Infinity : volta);
      nivel--;
      abertos.delete(chave);
    }
  };
}

/** @param {any} checker @param {Map<string, any[]>} porNome */
function criarAnalise(checker, porNome) {
  const api = /** @type {any} */ ({
    checker, porNome, repassados: new Set(), ...criarIndice(checker),
  });
  api.funcaoDe = node => funcaoDe(api, node);
  // Soma de texto fixo é segura em qualquer profundidade: não pode cair no corte.
  const fixa = expr => parcelas(expr).every(p => ts.isStringLiteralLike(p));
  const calcular = memorizar((expr, caminho, amb) => (!caminho.length
    && seguroPeloTipo(checker, expr) ? [] : cru(api, expr, caminho, amb)));
  api.valor = (node, caminho = [], amb = null) => (!caminho.length && fixa(node)
    ? [] : calcular(node, caminho, amb));
  api.todos = (nodes, caminho, amb) => nodes.flatMap(node => api.valor(node, caminho, amb));
  // Gerador entrega pelo `yield`, que não é seguido.
  api.devolvidos = (fn, caminho, amb) => (fn.asteriskToken
    ? [null] : api.todos(retornos(fn), caminho, amb));
  return api;
}

module.exports = { criarAnalise };
