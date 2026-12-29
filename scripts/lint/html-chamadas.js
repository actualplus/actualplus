'use strict';
// @ts-check
// O que uma chamada devolve: escape, tradução, número, método de texto/lista ou
// função cujo corpo dá para seguir. Chamada desconhecida é texto cru.
const path = require('node:path');
const ts = require('typescript');
const { miolo, montaHtml, retornos } = require('./html-fontes.js');
const { numeroOuData, formatadorIntl, emBytes, escapaMarcacao } = require('./html-receptores.js');

const ESCAPE = /^(esc|_esc|escape|escapeHtml|escAttr|_escAttr|escapeAttr|_statementEsc|encodeURIComponent|encodeURI)$/;
const NUMERO = /^(Number|parseInt|parseFloat|Boolean)$/;
const METODO_SEGURO = /^(toFixed|toPrecision|toISOString|toLocaleDateString|toLocaleTimeString|getTime|getDate|getDay|getMonth|getFullYear|getHours|getMinutes|indexOf|findIndex|includes|startsWith|endsWith|test|localeCompare)$/;
const DO_TEXTO = /^(toString|valueOf|trim|trimStart|trimEnd|toUpperCase|toLowerCase|toLocaleUpperCase|toLocaleLowerCase|substring|substr|charAt|normalize|repeat)$/;
const MESMA_LISTA = /^(filter|slice|sort|toSorted|reverse|toReversed|splice)$/;
const UM_ELEMENTO = /^(find|findLast|at|pop|shift)$/;
const TRADUCAO = /^(t|tr|_t|tSafe|translate)$/;
const ESCAPE_NATIVO = /^(encodeURIComponent|encodeURI|escape)$/;
const PLATAFORMA = /^(json|text|blob|formData|arrayBuffer|get|getAttribute|getItem|item)$/;

/**
 * `t()` devolve texto sem escape. Só passa a tradução declarada no próprio
 * arquivo cujo corpo escapa (`const t = k => escapeHtml(context.t(k))`). Nas
 * demais, cada valor interpolado cru é acusado além da chamada: sem isso, um
 * nome novo numa tradução já herdada não mudaria a contagem.
 */
function traducao(api, call, amb) {
  const fn = funcaoDe(api, call.expression);
  if (fn && fn.getSourceFile() === call.getSourceFile()) {
    return api.devolvidos(fn, [], amb).map(() => null);
  }
  const valores = call.arguments.slice(1).flatMap(arg => api.valor(arg, ['[]'], amb));
  return [null, ...valores.filter(Boolean)];
}

/**
 * Escape de verdade, ou o texto do começo da cadeia mais o que cada `replace` põe:
 * parar no meio esconderia o texto escapado que um `replace` seguinte desfaz.
 */
function substituicao(api, call, caminho, amb) {
  if (escapaMarcacao(api, call, amb)) return [];
  const postos = [];
  let at = call;
  while (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)
    && /^replace(All)?$/.test(at.expression.name.text)) {
    const [, troca] = at.arguments;
    const fn = troca && (ts.isFunctionLike(troca) ? troca : funcaoDe(api, troca));
    if (fn) postos.push(...api.devolvidos(fn, caminho, amb));
    else if (troca) postos.push(...api.valor(troca, caminho, amb));
    at = miolo(at.expression.expression);
  }
  return [...api.valor(at, caminho, amb), ...postos];
}

/** Métodos de texto e de lista conhecidos; `undefined` quando o nome não é um deles. */
function metodo(api, call, nome, caminho, amb) {
  const alvo = call.expression.expression;
  const { valor, devolvidos } = api;
  const [primeiro] = call.arguments;
  if (METODO_SEGURO.test(nome)) return [];
  if (nome === 'toLocaleString') return numeroOuData(api, alvo) ? [] : valor(alvo, caminho, amb);
  if (nome === 'format') return formatadorIntl(api, alvo) ? [] : undefined;
  if (nome === 'toString' && primeiro && /^['"](base64|base64url|hex)['"]$/.test(primeiro.getText())
    && emBytes(alvo)) return [];
  if (DO_TEXTO.test(nome)) return valor(alvo, caminho, amb);
  if (nome === 'padStart' || nome === 'padEnd') return api.todos([alvo, ...call.arguments], caminho, amb);
  if (nome === 'split') return valor(alvo, caminho.slice(1), amb);
  if (nome === 'replace' || nome === 'replaceAll') return substituicao(api, call, caminho, amb);
  if (nome === 'join') {
    return [...valor(alvo, ['[]', ...caminho], amb), ...(primeiro ? valor(primeiro, [], amb) : [])];
  }
  if (MESMA_LISTA.test(nome)) return valor(alvo, caminho.length ? caminho : ['[]'], amb);
  if (UM_ELEMENTO.test(nome)) return valor(alvo, ['[]', ...caminho], amb);
  if (nome === 'concat') return api.todos([alvo, ...call.arguments], caminho, amb);
  if ((nome === 'map' || nome === 'flatMap') && primeiro) {
    const resto = nome === 'map' ? caminho.slice(1) : caminho;
    if (ts.isFunctionLike(primeiro)) return devolvidos(primeiro, resto, amb);
    if (NUMERO.test(primeiro.getText())) return [];
    const fn = funcaoDe(api, primeiro);
    if (fn) return devolvidos(fn, resto, amb);
    return ESCAPE_NATIVO.test(primeiro.getText()) ? [] : [null];
  }
  if (nome === 'get' && call.arguments.length === 1) return valor(alvo, ['[]', ...caminho], amb);
  return undefined;
}

/** Função declarada no projeto a que o nome aponta. */
function funcaoDe(api, node) {
  const nome = ts.isPropertyAccessExpression(node) ? node.name : node;
  const decl = api.simbolo(nome)?.valueDeclaration;
  const fn = decl && (ts.isVariableDeclaration(decl) || ts.isPropertyAssignment(decl))
    ? decl.initializer : decl;
  return fn && ts.isFunctionLike(fn) && /** @type {any} */ (fn).body ? fn : null;
}

/** `Object.keys/values/entries`, `Array.from`, `Math.*`, `JSON`, `String`. */
function global(api, call, texto, caminho, amb) {
  const [primeiro, segundo] = call.arguments;
  if (texto === 'String') return primeiro ? api.valor(primeiro, caminho, amb) : [];
  if (NUMERO.test(texto) || /^(Math|Date)\.\w+$/.test(texto) || texto === 'Object.is') return [];
  if (texto === 'Object.values') return api.valor(primeiro, ['[]', ...caminho.slice(1)], amb);
  if (texto === 'Object.keys') return api.valor(primeiro, ['{chaves}', ...caminho.slice(1)], amb);
  if (texto === 'Object.entries') {
    const [, qual, ...resto] = caminho;
    const chaves = qual === '1' ? [] : api.valor(primeiro, ['{chaves}', ...resto], amb);
    const valores = qual === '0' ? [] : api.valor(primeiro, ['[]', ...resto], amb);
    return [...chaves, ...valores];
  }
  if (texto === 'Object.freeze') return api.valor(primeiro, caminho, amb);
  // Não escapa `<`: só é seguro quando o que entra já é.
  if (texto === 'JSON.stringify') return api.valor(primeiro, caminho.length ? caminho : [], amb);
  if (texto === 'Array.from') {
    if (segundo && ts.isFunctionLike(segundo)) return api.devolvidos(segundo, caminho.slice(1), amb);
    return api.valor(primeiro, caminho.length ? caminho : ['[]'], amb);
  }
  return undefined;
}

/** Declarações que podem atender a chamada. */
function candidatas(api, call) {
  const alvo = call.expression;
  const direta = funcaoDe(api, alvo)
    || /** @type {any} */ (api.checker.getResolvedSignature(call)?.declaration);
  if (direta?.body && !direta.getSourceFile().isDeclarationFile) return [direta];
  const decl = ts.isIdentifier(alvo) && api.simbolo(alvo)?.valueDeclaration;
  const apelido = decl && ts.isVariableDeclaration(decl) && decl.initializer;
  const de = apelido && ts.isPropertyAccessExpression(apelido) ? apelido : alvo;
  const membro = ts.isPropertyAccessExpression(de);
  // `resposta.json()` é da plataforma: por método, só vale o que um módulo expõe.
  if (membro && PLATAFORMA.test(de.name.text)) return [];
  const achadas = api.porNome.get(membro ? de.name.text : de.getText())
    ?.filter(fn => !membro || /** @type {any} */ (fn).exposta);
  // Global só existe na mesma pasta de topo (web/ não chama função de email/).
  const pasta = node => path.relative(process.cwd(), node.getSourceFile().fileName).split(path.sep)[0];
  const daPasta = (achadas || []).filter(fn => pasta(fn) === pasta(call));
  // `lib/` é o código compartilhado com as telas e os e-mails.
  return daPasta.length ? daPasta : (achadas || []).filter(fn => pasta(fn) === 'lib');
}

/** Corpo da função chamada, com os parâmetros ligados aos argumentos. */
function corpo(api, call, caminho, amb) {
  const fns = candidatas(api, call);
  if (!fns.length) return null;
  // Ligar argumentos além de poucas chamadas encadeadas explode sem provar mais:
  // dali em diante os argumentos são lidos sem os ambientes de fora.
  const fundo = [...ambientesDe(amb)].length >= 3;
  const aqui = call.getSourceFile();
  return fns.flatMap(fn => {
    const id = `${call.pos}@${aqui.fileName}@${fn.pos}<${amb?.id ?? ''}`;
    const recursiva = [...ambientesDe(amb)].some(a => a.fn === fn);
    const dentro = recursiva ? amb : { fn, args: call.arguments, pai: fundo ? null : amb, id };
    const crus = api.devolvidos(fn, caminho, dentro);
    // Trecho cru dentro de quem monta HTML já é acusado no arquivo dele. Ler uma
    // propriedade do resultado é ler dado, e dado não é conferido lá.
    return crus.flatMap(item => {
      if (!item || item.getSourceFile() === aqui) return [item];
      if (caminho.length || !repassaHtml(api, fn)) return [null];
      api.repassados.add(item);
      return [];
    });
  });
}

/** Monta HTML ela mesma ou devolve o que outra função de HTML montou. */
function repassaHtml(api, fn, saltos = 2) {
  return montaHtml(fn) || (saltos > 0 && retornos(fn).some(expr => ts.isCallExpression(expr)
    && candidatas(api, expr).some(outra => repassaHtml(api, outra, saltos - 1))));
}

function* ambientesDe(amb) {
  for (let at = amb; at; at = at.pai) yield at;
}

function ehParametro(api, node) {
  const decl = ts.isIdentifier(node) && api.simbolo(node)?.valueDeclaration;
  return !!decl && ts.isParameter(decl);
}

/** Sem declaração no projeto, só vale o nome que a plataforma garante. */
function escapaPorNome(api, call, nome) {
  const fns = candidatas(api, call);
  if (!fns.length) return ESCAPE_NATIVO.test(nome);
  return fns.every(fn => retornos(fn).every(r => ts.isCallExpression(miolo(r))
    && escapaMarcacao(api, miolo(r), null)));
}

/** @returns {any[]} trechos crus do que `call` devolve */
function chamada(api, call, caminho, amb) {
  const alvo = call.expression;
  const nome = ts.isPropertyAccessExpression(alvo) ? alvo.name.text
    : ts.isIdentifier(alvo) ? alvo.text : '';
  // Escape declarado no projeto é conferido pelo corpo; o da plataforma vale pelo nome.
  // `CSS.escape` é de seletor: deixa `<` no texto.
  const escape = ESCAPE.test(nome) && !/^(CSS|RegExp)\./.test(alvo.getText());
  // Direto, sem gastar profundidade: esc() aparece no fim de cadeias longas.
  // Quem passa o parâmetro escolhe a função: o nome não prova que escapa.
  if (escape && ehParametro(api, alvo)) return [null];
  if (escape && escapaPorNome(api, call, nome)) return [];
  if (TRADUCAO.test(nome)) return traducao(api, call, amb);
  // Método declarado no projeto vale pelo que devolve, mesmo com nome de método nativo.
  const embutido = ts.isPropertyAccessExpression(alvo) && !funcaoDe(api, alvo);
  const conhecido = global(api, call, alvo.getText(), caminho, amb)
    ?? (embutido ? metodo(api, call, nome, caminho, amb) : undefined);
  if (conhecido !== undefined) return conhecido;
  const seguido = corpo(api, call, caminho, amb);
  if (seguido) return seguido;
  return [null];
}

module.exports = { chamada, funcaoDe };
