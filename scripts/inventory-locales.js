#!/usr/bin/env node
'use strict';
// @ts-check
// Inventário estático, sem carregar configuração/SDK nem ler dados da instância.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const SOURCE_DIRS = ['web', 'email', 'actual', 'integrations', 'config', 'lib', 'daemon', 'prompts', 'site'];
const ATTRS = /\b(?:aria-label|aria-description|title|placeholder|alt|data-tooltip|content)\s*=\s*"([^"]*)"/gi;

/** @param {string} directory @returns {string[]} */
function sourceFiles(directory) {
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && !['icons', 'fonts', 'assets', 'img'].includes(entry.name)) result.push(...sourceFiles(file));
    else if (entry.isFile() && /\.(js|html|prompt)$/.test(entry.name)) result.push(file);
  }
  return result;
}

/** Candidatos para revisão: seleção conservadora não declara cobertura completa.
 * @param {string} text */
function isMessage(text) {
  return /[\p{L}]/u.test(text) && (/[áàâãéêíóôõúç]/i.test(text) || /\p{L}{2,}\s+\p{L}{2,}/u.test(text));
}

/** @param {string} file @returns {Array<{line:number,kind:string,text:string}>} */
function candidates(file) {
  const source = fs.readFileSync(file, 'utf8');
  const messages = [];
  if (file.endsWith('.js')) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const visit = node => {
      if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        if (isMessage(node.text)) messages.push({ line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
          kind: /<\/?[a-z]/i.test(node.text) ? 'markup' : 'literal', text: node.text });
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  } else {
    source.replace(/<!--[\s\S]*?-->/g, comment => comment.replace(/[^\n]/g, ' ')).split('\n').forEach((line, i) => {
      const text = line.replace(/<[^>]*>/g, ' ').trim();
      if (isMessage(text)) messages.push({ line: i + 1, kind: file.endsWith('.prompt') ? 'prompt' : 'text', text });
      for (const attribute of line.matchAll(ATTRS)) {
        if (isMessage(attribute[1])) messages.push({ line: i + 1, kind: 'attribute', text: attribute[1] });
      }
    });
  }
  return messages;
}

function inventory() {
  const files = SOURCE_DIRS.flatMap(dir => sourceFiles(path.join(ROOT, dir))).sort();
  return files.map(file => ({ file: path.relative(ROOT, file), candidates: candidates(file) })).filter(row => row.candidates.length);
}

function main() {
  const rows = inventory();
  if (process.argv.includes('--messages')) {
    process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    return;
  }
  const report = { method: 'Static candidates requiring human classification; no instance data',
    files: rows.map(row => ({ file: row.file, candidates: row.candidates.length })),
    totalCandidates: rows.reduce((total, row) => total + row.candidates.length, 0) };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

if (require.main === module) main();
module.exports = { inventory };
