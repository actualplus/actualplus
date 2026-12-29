'use strict';
require('./_setup');

// Trava: escrita não fica pela metade. Arquivo novo entra sozinho; as exceções só diminuem.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const analise = require('./_gravacao-analise.js');
const { ehEscrita } = require('./_sdk-duble.js');

const arquivos = analise.fontes();

/** @param {string[]} achados @param {Record<string, string>} excecoes achado → motivo */
function conferir(achados, excecoes, regra) {
  assert.deepEqual(achados.filter(a => !Object.hasOwn(excecoes, a)), [], regra);
  assert.deepEqual(Object.keys(excecoes).filter(a => !achados.includes(a)), [], 'exceção que já não vale');
}

test('duas gravações no SQLite ficam numa transação', () => {
  assert.ok(arquivos.length > 200, `descoberta curta: ${arquivos.length}`);
  conferir(arquivos.flatMap(analise.escritasSemTransacao), {
    'actual/automacao-trace-store.js expurgarAutomacaoNoBanco':
      'roda dentro da transação de actual/retencao-auditoria.js',
    'daemon/mcp-log.js prune': 'poda por idade e por teto: repetir completa o que faltou',
    'lib/backup.js _redact': 'cópia temporária; só é publicada por rename depois de pronta',
  }, 'use db.transaction(...)');
});

test('arquivo de estado é trocado por rename, nunca escrito no destino', () => {
  conferir(arquivos.flatMap(analise.arquivosSemTroca), {
    'email/charts.js generateBig4ChartImages': 'HTML temporário, lido só pelo próprio processo',
    'lib/backup-estado.js marcarSemConfiguracao': 'grava na pasta ainda não publicada do backup',
    'pluggy/extract.js runOpenFinanceExtract': '.gitattributes fixo e marca .complete, o último passo',
  }, 'grave num temporário e use rename');
});

test('toda rota que escreve pelo SDK segura a trava do SDK', () => {
  const escritores = analise.escritoresDoSdk(arquivos, ehEscrita);
  for (const nome of ['setTransactionCategories', 'setTransactionNotes', 'criarTag', 'applyApprovedProposals']) {
    assert.ok(escritores.has(nome), `descoberta perdeu ${nome}`);
  }
  assert.deepEqual(analise.sdkSemTrava(arquivos, escritores), []);
});

test('a regra acusa o que deve e aceita o que deve', () => {
  const ts = require('typescript');
  const fonte = texto => ({ rel: 'x.js', ast: ts.createSourceFile('x.js', texto, ts.ScriptTarget.Latest, true) });
  const duas = "db.prepare('DELETE FROM a').run(); db.prepare('DELETE FROM b').run();";
  assert.equal(analise.escritasSemTransacao(fonte(`function f(db) { ${duas} }`)).length, 1);
  assert.equal(analise.escritasSemTransacao(fonte(`function f(db) { db.transaction(() => { ${duas} })(); }`)).length, 0);
  assert.equal(analise.escritasSemTransacao(fonte(
    "function f(db, ids) { const q = db.prepare('UPDATE a SET b = 1'); for (const id of ids) q.run(id); }")).length, 1);
  assert.equal(analise.arquivosSemTroca(fonte("function f(a, d) { fs.writeFileSync(a, d); }")).length, 1);
  assert.equal(analise.arquivosSemTroca(fonte(
    'function f(a, d) { fs.writeFileSync(t, d); fs.renameSync(t, a); }')).length, 0);
});
