'use strict';
// @ts-check

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const baseline = path.join(root, 'qa', 'typecheck-boundary-baseline.json');

/**
 * Enumera os `any` que um consumidor pode ler no JSON. Preserva o caminho
 * para que remover um `any` de um campo não libere o uso em outro.
 * @param {ts.TypeChecker} checker @param {ts.Type} type @param {string} key
 * @param {Set<string>} found @param {Set<ts.Type>} [ancestors]
 */
function inspectPayload(checker, type, key, found, ancestors = new Set()) {
  if (type.flags & ts.TypeFlags.Any) { found.add(key); return; }
  if (ancestors.has(type)) return;
  const visiting = new Set(ancestors).add(type);
  if (type.isUnionOrIntersection()) {
    for (const member of type.types) inspectPayload(checker, member, key, found, visiting);
    return;
  }
  if (!(type.flags & ts.TypeFlags.Object) || type.getCallSignatures().length) return;
  for (const info of checker.getIndexInfosOfType(type)) {
    inspectPayload(checker, info.type, key + '[]', found, visiting);
  }
  if (checker.isArrayType(type)) return;
  for (const field of checker.getPropertiesOfType(type)) {
    inspectPayload(checker, checker.getTypeOfSymbol(field), key + '.' + field.name, found, visiting);
  }
}

/** @param {ts.TypeChecker} checker @param {ts.SourceFile} source */
function countAnnotations(checker, source) {
  const positions = new Set();
  /** @param {ts.Node} node @returns {boolean} */
  function visit(node) {
    let nested = false;
    // getChildren inclui o JSDoc que forEachChild omite.
    for (const child of node.getChildren(source)) {
      if (visit(child)) nested = true;
    }
    const isType = ts.isTypeNode(node) || ts.isJSDocAllType(node) || ts.isJSDocUnknownType(node);
    if (!nested && isType && checker.getTypeFromTypeNode(node) === checker.getAnyType()) {
      // Um cast JSDoc pode aparecer na expressão e na instrução que a contém.
      positions.add(node.getStart(source));
      return true;
    }
    return nested;
  }
  visit(source);
  return positions.size;
}

/**
 * @param {ts.TypeChecker} checker @param {ts.SourceFile} source @param {Set<string>} found
 */
function inspectGlobals(checker, source, found) {
  for (const statement of source.statements) {
    if (!ts.isInterfaceDeclaration(statement) || statement.name.text !== 'Window') continue;
    for (const member of statement.members) {
      if (!member.name || !(checker.getTypeAtLocation(member).flags & ts.TypeFlags.Any)) continue;
      found.add('Window.' + member.name.getText(source));
    }
  }
}

/** @returns {{payloads: string[], annotations: Record<string, number>}} */
function collect() {
  const config = ts.readConfigFile(path.join(root, 'jsconfig.web.json'), ts.sys.readFile);
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(options.fileNames, options.options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(path.join(root, 'web', 'data-contract.d.ts'));
  const symbol = source && checker.getSymbolAtLocation(source);
  const routes = symbol && checker.getExportsOfModule(symbol).find(entry => entry.name === 'DataRoutes');
  if (!routes) throw new Error('Tabela de contratos de dados ausente.');
  const routeTable = checker.getDeclaredTypeOfSymbol(routes);
  const fields = checker.getPropertiesOfType(routeTable);
  if (!fields.length) throw new Error('Tabela de contratos de dados vazia.');
  /** @type {Set<string>} */
  const found = new Set();
  for (const field of fields) inspectPayload(checker, checker.getTypeOfSymbol(field), field.name, found);
  for (const info of checker.getIndexInfosOfType(routeTable)) {
    inspectPayload(checker, info.type, checker.typeToString(info.keyType), found);
  }
  const globals = program.getSourceFile(path.join(root, 'web', 'globals.d.ts'));
  if (globals) inspectGlobals(checker, globals, found);
  /** @type {Record<string, number>} */
  const annotations = {};
  for (const file of program.getSourceFiles()) {
    const relative = path.relative(root, file.fileName).split(path.sep).join('/');
    if (!relative.startsWith('web/')) continue;
    const count = countAnnotations(checker, file);
    if (count) annotations[relative] = count;
  }
  return { payloads: [...found].sort(), annotations: Object.fromEntries(Object.entries(annotations).sort()) };
}

const current = collect();
const init = process.argv.includes('--init');
const update = init || process.argv.includes('--update');
const serialized = JSON.stringify(current, null, 2) + '\n';
if (init && !fs.existsSync(baseline)) {
  fs.writeFileSync(baseline, serialized, { flag: 'wx' });
} else {
  /** @type {ReturnType<typeof collect>} */
  const previous = JSON.parse(fs.readFileSync(baseline, 'utf8'));
  const missing = new Set(previous.payloads);
  const worse = current.payloads.filter(key => !missing.delete(key)).map(key => 'any novo: ' + key);
  const better = [...missing].map(key => 'Remova do baseline: ' + key);
  for (const file of new Set([...Object.keys(current.annotations), ...Object.keys(previous.annotations)])) {
    const count = current.annotations[file] ?? 0;
    const before = previous.annotations[file] ?? 0;
    const message = `${file}: any explícito ${before} → ${count}`;
    if (count > before) worse.push(message);
    if (count < before) better.push(message);
  }
  const changes = update ? worse : [...worse, ...better];
  if (changes.length) {
    process.stderr.write(changes.join('\n') + '\n');
    process.exitCode = 1;
  } else if (update) {
    fs.writeFileSync(baseline, serialized);
  } else {
    process.stdout.write('Fronteira de dados: nenhum any novo.\n');
  }
}
