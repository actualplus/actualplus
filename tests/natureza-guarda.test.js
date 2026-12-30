'use strict';
// Guardião da natureza única (docs/PRODUCT.md, "Natureza do dinheiro"): só
// `actual/classificacao.js` decide se um valor é receita, despesa, transferência
// ou abertura. Aqui estão contados os critérios próprios que ainda existem fora
// dele. A lista SÓ DIMINUI: critério novo não entra, pergunta-se a `naturezaDe`;
// ao migrar um arquivo, abaixe o número dele.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const PASTAS = ['actual', 'daemon', 'lib', 'orchestration', 'email', 'web'];
const CENTRAL = 'actual/classificacao.js';
const CRITERIO = new RegExp([
  /\b(?:is_income|isIncome)\s*(?:===?|!==?|=\s*[01]\b)/,
  /(?<!function )\bisTransferGroup\(/,
  /(?<!function )\b_transferExclusionSql\(/,
  /\bstarting_balance_flag\s*(?:=|IS\b|,\s*0\))/,
  /(?<!function )\b(?:isTransferLike|_isTransferCategory|categoriaDeTransferencia)\(/,
].map(pattern => pattern.source).join('|'), 'g');

const EXCECOES = {
  'actual/backtest.js': 3,
  'actual/budget-semantics.js': 1,
  'actual/budget.js': 3,
  'actual/cash-events.js': 6,
  'actual/conciliacao.js': 1,
  'actual/db.js': 4,
  'actual/fechamento-mes-leitura.js': 2,
  'actual/fluxo.js': 3,
  'actual/forecast.js': 3,
  'actual/historico.js': 8,
  'actual/holerite-conferencia.js': 2,
  'actual/holerite-efeitos.js': 2,
  'actual/import-rules/detect-pre.js': 1,
  'actual/import-rules/detect-regular.js': 2,
  'actual/import-rules/evaluate-payee.js': 1,
  'actual/import-rules/evaluate.js': 3,
  'actual/import-rules/payee-name.js': 2,
  'actual/import-rules/presentation.js': 1,
  'actual/import-rules/recovery.js': 2,
  'actual/income-reference.js': 1,
  'actual/insights.js': 15,
  'actual/irpf-deducoes.js': 1,
  'actual/parcela-divida.js': 1,
  'actual/pergunte.js': 1,
  'actual/proximos-passos.js': 2,
  'actual/recorrencias.js': 2,
  'actual/reports.js': 3,
  'actual/weekend-spending.js': 1,
  'daemon/ferramentas/modulos/20-resumo-mes.js': 2,
  'lib/utils.js': 1,
};

function arquivos(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
    const name = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'vendor' ? [] : arquivos(name);
    return entry.name.endsWith('.js') ? [name] : [];
  });
}

const semComentarios = source => source.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`\\])\/\/.*$/gm, '');

function contar() {
  return Object.fromEntries(PASTAS.flatMap(arquivos).sort()
    .filter(file => file !== CENTRAL)
    .map(file => [file,
      (semComentarios(fs.readFileSync(path.join(ROOT, file), 'utf8')).match(CRITERIO) || []).length])
    .filter(([, total]) => total > 0));
}

test('nenhum critério de natureza novo fora do módulo central', () => {
  assert.deepEqual(contar(), EXCECOES);
});

test('o guardião reconhece as formas de critério', () => {
  for (const trecho of ['row.isIncome === 1', 'g.is_income = 0', 'isTransferGroup(name)',
    "_transferExclusionSql('g')", 't.starting_balance_flag = 0']) {
    assert.equal((trecho.match(CRITERIO) || []).length, 1, trecho);
  }
});
