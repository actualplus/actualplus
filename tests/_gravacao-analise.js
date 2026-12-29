'use strict';
// @ts-check
// Análise da fonte para a trava de gravação (árvore do TypeScript): quem grava mais de
// uma vez sem transação, quem troca arquivo sem `rename` e quem escreve no SDK sem a trava.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const DIRS = ['actual', 'config', 'daemon', 'email', 'integrations', 'lib', 'openfinance', 'orchestration', 'pluggy'];
const ESCRITA_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;
const ITERA = /^(forEach|map|flatMap|reduce)$/;

/** @returns {{rel: string, ast: any}[]} */
function fontes() {
  return DIRS.filter(dir => fs.existsSync(path.join(ROOT, dir))).flatMap(dir => fs
    .readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter(name => name.endsWith('.js') && !name.includes('node_modules'))
    .map(name => ({ rel: `${dir}/${name}`, ast: ts.createSourceFile(name,
      fs.readFileSync(path.join(ROOT, dir, name), 'utf8'), ts.ScriptTarget.Latest, true) })));
}

function visitar(node, fn) {
  fn(node);
  node.forEachChild(child => visitar(child, fn));
}

const chamado = node => (ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text
  : ts.isIdentifier(node.expression) ? node.expression.text : '');
const ehIteracao = fn => ts.isCallExpression(fn.parent) && ITERA.test(chamado(fn.parent));

/** Função dona do nó: callback de iteração conta como o laço da função de fora. */
function dona(node) {
  let laco = false;
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isForStatement(at) || ts.isForOfStatement(at) || ts.isForInStatement(at) || ts.isWhileStatement(at)) laco = true;
    if (ts.isFunctionLike(at)) {
      if (!ehIteracao(at)) return { fn: at, laco };
      laco = true;
    }
  }
  return { fn: null, laco };
}

function nomeDe(fn) {
  if (fn.name) return fn.name.getText();
  const pai = fn.parent;
  return ts.isVariableDeclaration(pai) || ts.isPropertyAssignment(pai) ? pai.name.getText() : '';
}

const textoSql = node => (node && (ts.isStringLiteralLike(node) ? node.text
  : ts.isTemplateExpression(node) ? node.head.text : '')) || '';
const prepara = node => ts.isCallExpression(node) && chamado(node) === 'prepare'
  && ESCRITA_SQL.test(textoSql(node.arguments[0]));

/** Funções que rodam um parâmetro dentro de `.transaction(...)`. */
function involucrosDeTransacao(ast) {
  const nomes = new Set();
  visitar(ast, node => {
    if (!ts.isCallExpression(node) || chamado(node) !== 'transaction') return;
    let externa = /** @type {any} */ (node.parent);
    while (externa && !ts.isFunctionDeclaration(externa)) externa = externa.parent;
    if (!externa?.name) return;
    const params = new Set(externa.parameters.map(p => p.name.getText()));
    for (const arg of node.arguments) {
      visitar(arg, inner => {
        if (ts.isCallExpression(inner) && params.has(chamado(inner))) nomes.add(externa.name.text);
      });
    }
  });
  return nomes;
}

/** Ramo que sai da função (`return`): só um deles roda por chamada. */
function ramoQueSai(node, fn) {
  for (let at = node; at && at !== fn && at !== fn?.body; at = at.parent) {
    if (ts.isReturnStatement(at)) return at;
    if (ts.isBlock(at) && at.statements.some(ts.isReturnStatement)) return at;
  }
  return null;
}

/** `fn` roda dentro de `.transaction(...)`: é o callback, ou só é chamada de quem roda. */
function transacionais(ast) {
  const funcoes = [];
  const chamadas = [];
  const dentro = new Set();
  const passadas = new Set();
  const involucros = involucrosDeTransacao(ast);
  visitar(ast, node => {
    if (ts.isFunctionLike(node)) funcoes.push(node);
    if (!ts.isCallExpression(node)) return;
    chamadas.push(node);
    if (involucros.has(chamado(node))) for (const arg of node.arguments) if (ts.isFunctionLike(arg)) dentro.add(arg);
    if (chamado(node) !== 'transaction') return;
    for (const arg of node.arguments) {
      if (ts.isFunctionLike(arg)) dentro.add(arg);
      if (ts.isIdentifier(arg)) passadas.add(arg.text);
    }
  });
  for (const fn of funcoes) if (passadas.has(nomeDe(fn))) dentro.add(fn);
  const coberta = node => {
    for (let at = node; at; at = at.parent) if (dentro.has(at)) return true;
    return false;
  };
  for (let mudou = true; mudou;) {
    mudou = false;
    for (const fn of funcoes) {
      const usos = nomeDe(fn) ? chamadas.filter(c => chamado(c) === nomeDe(fn)) : [];
      if (!coberta(fn) && usos.length && usos.every(coberta)) { dentro.add(fn); mudou = true; }
    }
  }
  return coberta;
}

/** Funções que gravam duas vezes (ou em laço) no SQLite fora de uma transação. */
function escritasSemTransacao({ rel, ast }) {
  const preparados = new Set();
  visitar(ast, node => {
    if (ts.isVariableDeclaration(node) && node.initializer && prepara(node.initializer)) preparados.add(node.name.getText());
  });
  const porFuncao = new Map();
  visitar(ast, node => {
    if (!ts.isCallExpression(node) || chamado(node) !== 'run') return;
    const alvo = /** @type {any} */ (node.expression).expression;
    if (!alvo || !(prepara(alvo) || preparados.has(alvo.getText()))) return;
    const { fn, laco } = dona(node);
    const conta = porFuncao.get(fn) ?? { corpo: 0, ramos: new Map() };
    const ramo = ramoQueSai(node, fn);
    const peso = laco ? 2 : 1;
    if (ramo) conta.ramos.set(ramo, (conta.ramos.get(ramo) ?? 0) + peso);
    else conta.corpo += peso;
    porFuncao.set(fn, conta);
  });
  const coberta = transacionais(ast);
  return [...porFuncao]
    .filter(([fn, c]) => c.corpo + Math.max(0, ...c.ramos.values()) >= 2 && !(fn && coberta(fn)))
    .map(([fn]) => `${rel} ${fn ? nomeDe(fn) || '(anônima)' : '(módulo)'}`);
}

/** `writeFileSync` direto no destino: nem `rename` do mesmo caminho, nem criação exclusiva. */
function arquivosSemTroca({ rel, ast }) {
  const achados = [];
  visitar(ast, node => {
    if (!ts.isCallExpression(node) || !['writeFileSync', 'writeFile'].includes(chamado(node))) return;
    const [destino, , opcoes] = node.arguments;
    if (opcoes && /flag:\s*'wx'/.test(opcoes.getText())) return;
    const { fn } = dona(node);
    let trocado = false;
    visitar(fn ?? ast, other => {
      if (ts.isCallExpression(other) && ['renameSync', 'rename'].includes(chamado(other))
          && other.arguments[0]?.getText() === destino.getText()) trocado = true;
    });
    if (!trocado) achados.push(`${rel} ${fn ? nomeDe(fn) || '(anônima)' : '(módulo)'}`);
  });
  return achados;
}

/** Fábrica devolve um objeto de métodos: quem escreve é o método, não a fábrica. */
function ehFabrica(fn) {
  return Boolean(fn.body?.statements?.some(st => ts.isReturnStatement(st) && st.expression
    && ts.isObjectLiteralExpression(st.expression)
    && st.expression.properties.some(p => ts.isMethodDeclaration(p)
      || (ts.isPropertyAssignment(p) && ts.isFunctionLike(p.initializer)))));
}

/** A função nomeada mais externa em volta do nó que não seja fábrica. */
function autora(node) {
  const nomes = [];
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isFunctionLike(at) && nomeDe(at) && !ehFabrica(at)) nomes.push(nomeDe(at));
  }
  return nomes.at(-1);
}

/** Nomes de função que acabam numa escrita do SDK, seguindo as chamadas entre arquivos. */
function escritoresDoSdk(arquivos, ehEscrita) {
  const sdk = new Set(Object.keys(require('@actual-app/api')).filter(ehEscrita));
  const chamadas = new Map();
  const escritores = new Set();
  for (const { rel, ast } of arquivos) {
    if (!/^(actual|integrations)\/|^daemon\/[\w-]*service\.js$/.test(rel)) continue;
    visitar(ast, node => {
      if (!ts.isCallExpression(node)) return;
      const nome = autora(node);
      if (!nome) return;
      if (ts.isPropertyAccessExpression(node.expression) && sdk.has(chamado(node))) escritores.add(nome);
      else if (ts.isIdentifier(node.expression)) chamadas.set(nome, (chamadas.get(nome) ?? new Set()).add(chamado(node)));
    });
  }
  for (let mudou = true; mudou;) {
    mudou = false;
    for (const [nome, usa] of chamadas) {
      if (!escritores.has(nome) && [...usa].some(n => escritores.has(n))) { escritores.add(nome); mudou = true; }
    }
  }
  return escritores;
}

const TRAVAS = ['tryAcquireSdk', 'acquireSdk', 'withSdkGate'];

/** A trava e, no arquivo, toda função que a pega ou repassa (`withWriteGate` e afins). */
function travasDe(ast) {
  const nomes = new Set([...TRAVAS, 'withWriteGate']);
  for (let mudou = true; mudou;) {
    mudou = false;
    visitar(ast, node => {
      if (!ts.isFunctionDeclaration(node) || !node.name || nomes.has(node.name.text)) return;
      let pega = false;
      visitar(node, inner => { if (ts.isCallExpression(inner) && nomes.has(chamado(inner))) pega = true; });
      if (pega) { nomes.add(node.name.text); mudou = true; }
    });
  }
  return nomes;
}

function chama(fn, nomes) {
  let achou = false;
  visitar(fn, node => { if (ts.isCallExpression(node) && nomes.has(chamado(node))) achou = true; });
  return achou;
}

/** Chamadas a um escritor do SDK, nas rotas HTTP, fora de função que pega a trava. */
function sdkSemTrava(arquivos, escritores) {
  const achados = [];
  const rotas = arquivos.filter(({ rel }) => /^daemon\/([\w-]*-)?http\.js$/.test(rel));
  for (const { rel, ast } of rotas) {
    const travas = travasDe(ast);
    const sobTrava = node => {
      for (let at = node.parent; at; at = at.parent) {
        if (ts.isFunctionLike(at) && chama(at, travas)) return true;
      }
      return false;
    };
    // Função auxiliar cujos chamadores, todos, seguram a trava.
    const usos = new Map();
    visitar(ast, node => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        usos.set(chamado(node), [...usos.get(chamado(node)) ?? [], node]);
      }
    });
    const coberta = node => {
      for (let at = node.parent; at; at = at.parent) {
        if (!ts.isFunctionDeclaration(at) || !at.name) continue;
        const chamadores = usos.get(at.name.text) ?? [];
        return chamadores.length > 0 && chamadores.every(sobTrava);
      }
      return false;
    };
    visitar(ast, node => {
      if (!ts.isCallExpression(node) || !escritores.has(chamado(node))) return;
      if (!sobTrava(node) && !coberta(node)) achados.push(`${rel} ${chamado(node)}`);
    });
  }
  return achados;
}

module.exports = { fontes, escritasSemTransacao, arquivosSemTroca, escritoresDoSdk, sdkSemTrava };
