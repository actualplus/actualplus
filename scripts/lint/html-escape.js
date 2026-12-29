'use strict';
// @ts-check
// Regra `html-sem-escape`: dentro de HTML, a interpolação é suspeita até provar que é
// segura (escape, tradução, número, booleano, união de literais, ou HTML montado por
// função/variável cuja origem também passa). Roda pela catraca de `lint-catraca.js`,
// com as mesmas exceções das outras regras próprias. Atributo com valor interpolado
// entre aspas simples reprova mesmo com escape.
const path = require('node:path');
const ts = require('typescript');
const { programa, funcoesPorNome, visitar, parcelas } = require('./html-fontes.js');
const { criarAnalise } = require('./html-origem.js');
const { gravacoes } = require('./html-gravacoes.js');

const REGRA = 'html-sem-escape';
const MENSAGEM = 'Texto sem escape no HTML: envolva em esc() (web/components.js), escapeHtml() '
  + '(lib/localized-template.js) ou traduza com tx(); número passa com Number(x).';
const MENSAGEM_ASPAS = 'Atributo com valor interpolado entre aspas simples: use aspas duplas '
  + '(attr="${...}"), mantendo o escape.';
// Depois do `<`: nome, `/`, `!` ou o marcador da interpolação (`<${tag}`).
const ABRE_TAG = /^[^\s\d=<]/;
const ANTES_DO_VALOR = /=\s*$/;
const NOME_DE_ATRIBUTO = /(^|\s)[\w:-]+\s*=\s*$/;
const HTML = /<\/?[a-z!]|(^|\s)(class|id|data-[\w-]+|aria-[\w-]+|title|href|src|value|style|alt|placeholder|role|type|name|for)=["']/i;

const textoFixo = node => (ts.isStringLiteralLike(node) ? node.text
  : ts.isTemplateExpression(node)
    ? [node.head.text, ...node.templateSpans.map(s => s.literal.text)].join('\u0000') : '');

function somaDeFora(node) {
  let at = node.parent;
  while (ts.isParenthesizedExpression(at)) at = at.parent;
  return ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.PlusToken;
}

/** Expressões que este nó coloca dentro de HTML. @returns {any[]} */
function entradas(node, checker) {
  if (ts.isTemplateExpression(node)) {
    return HTML.test(textoFixo(node)) ? node.templateSpans.map(s => s.expression) : [];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
    && !somaDeFora(node)) {
    const partes = parcelas(node);
    return partes.some(p => HTML.test(textoFixo(p)))
      ? partes.filter(p => !ts.isStringLiteralLike(p)) : [];
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === 'insertAdjacentHTML') return node.arguments.slice(1);
  return gravacoes(node, checker);
}

/** Texto fixo e interpolações, na ordem, de um template ou de uma soma. @returns {any[]} */
function pedacos(node) {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (!ts.isTemplateExpression(node)) return [node];
  return [node.head.text, ...node.templateSpans.flatMap(s => [s.expression, s.literal.text])];
}

/**
 * Avança a leitura do texto fixo em um caractere. `aspa` diz que o ponto está num valor;
 * fora dele, `tag` separa o interior da tag do texto, e `solto` guarda o que não tem aspas.
 */
function ler(estado, c, proximo) {
  if (estado.aspa) {
    if (c === estado.aspa) Object.assign(estado, { aspa: '', solto: '' });
  } else if (c === '<' && ABRE_TAG.test(proximo)) {
    Object.assign(estado, { tag: true, solto: '' });
  } else if (c === '>') {
    estado.tag = false;
  } else if (estado.tag && (c === '"' || c === "'") && ANTES_DO_VALOR.test(estado.solto)) {
    Object.assign(estado, { aspa: c, atributo: NOME_DE_ATRIBUTO.test(estado.solto) });
  } else {
    estado.solto += c;
  }
}

/** O texto termina dentro de um valor de atributo aberto com aspas simples. */
function emAspaSimples(antes) {
  // O fragmento sem tag (` data-nome=…`) vale como o interior de uma.
  const estado = { tag: true, aspa: '', atributo: false, solto: '' };
  for (let i = 0; i < antes.length; i += 1) ler(estado, antes[i], antes.charAt(i + 1));
  return estado.aspa === "'" && estado.atributo;
}

/** Interpolações deste nó postas em atributo entre aspas simples. @returns {any[]} */
function entreAspasSimples(node) {
  const soma = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
  // Parcela de soma já foi lida junto com ela, com a aspa que vinha aberta.
  if ((!soma && !ts.isTemplateExpression(node)) || somaDeFora(node)) return [];
  const partes = soma ? parcelas(node) : [node];
  if (!partes.some(p => HTML.test(textoFixo(p)))) return [];
  const achadas = [];
  let antes = '';
  for (const pedaco of partes.flatMap(pedacos)) {
    if (typeof pedaco === 'string') antes += pedaco;
    else {
      if (emAspaSimples(antes)) achadas.push(pedaco);
      antes += '\u0000';
    }
  }
  return achadas;
}

/** Trechos crus de cada arquivo, um por posição. @returns {Map<any, Map<number, any>>} */
function crusDe(analise, checker, fontes) {
  const achados = new Map(fontes.map(fonte => [fonte, new Map()]));
  const juntar = (fonte, cru) => achados.get(fonte)?.set(cru.getStart(), cru);
  for (const fonte of fontes) {
    visitar(fonte, node => {
      for (const entrada of entradas(node, checker)) {
        for (const cru of analise.valor(entrada)) {
          if (cru.getSourceFile() === fonte) juntar(fonte, cru);
        }
      }
    });
  }
  // Retorno cru deixado para o arquivo da função: é acusado lá mesmo sem tag em volta.
  for (const cru of analise.repassados) juntar(cru.getSourceFile(), cru);
  return achados;
}

/** Comentários `ap-lint-disable-*` desta regra, por linha. */
function diretivas(fonte) {
  return fonte.text.split('\n').flatMap((linha, i) => {
    const m = linha.match(/\/\/\s*ap-lint-disable-(next-line|line)\s+html-sem-escape\b\s*(.*)$/);
    return m ? [{ tipo: m[1], linha: i + 1, valida: /^--\s*\S/.test(m[2]), usada: false }] : [];
  });
}

/** Mensagem por posição; as aspas prevalecem sobre a falta de escape no mesmo trecho. */
function mensagensDe(fonte, crus) {
  const mensagens = new Map([...crus.keys()].map(pos => [pos, MENSAGEM]));
  visitar(fonte, node => {
    for (const expr of entreAspasSimples(node)) mensagens.set(expr.getStart(), MENSAGEM_ASPAS);
  });
  return mensagens;
}

/** Diagnósticos do arquivo no formato JSON do oxlint, já com as exceções aplicadas. */
function diagnosticos(mensagens, fonte, rel) {
  const excecoes = diretivas(fonte);
  const diag = (linha, coluna, message) => ({
    filename: rel, code: `ap(${REGRA})`, severity: 'warning', message,
    labels: [{ span: { line: linha, column: coluna } }],
  });
  const out = [...mensagens].sort(([a], [b]) => a - b).flatMap(([pos, mensagem]) => {
    const { line, character } = fonte.getLineAndCharacterOfPosition(pos);
    const d = excecoes.find(x => x.linha === (x.tipo === 'line' ? line + 1 : line));
    if (!d) return [diag(line + 1, character + 1, mensagem)];
    d.usada = true;
    return [];
  });
  for (const d of excecoes) {
    const forma = `// ap-lint-disable-${d.tipo} ${REGRA}`;
    if (!d.valida) out.push(diag(d.linha, 1, `Exceção sem motivo (linha ${d.linha}): use ${forma} -- motivo.`));
    else if (!d.usada) out.push(diag(d.linha, 1, `Exceção sem uso (linha ${d.linha}): ${forma} não cobriu violação.`));
  }
  return out;
}

/** @param {string} root */
function analisar(root) {
  const { checker, fontes } = programa(root);
  const analise = criarAnalise(checker, funcoesPorNome(fontes));
  const achados = crusDe(analise, checker, fontes);
  return [...achados].flatMap(([fonte, crus]) => diagnosticos(mensagensDe(fonte, crus), fonte,
    path.relative(root, fonte.fileName).replace(/\\/g, '/')));
}

module.exports = { analisar, MENSAGEM };

if (require.main === module) {
  for (const d of analisar(process.argv[2] ? path.resolve(process.argv[2]) : process.cwd())) {
    process.stdout.write(`${d.filename}:${d.labels[0].span.line}:${d.labels[0].span.column} ${d.message}\n`);
  }
}
