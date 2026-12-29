'use strict';
require('./_setup');

// Trava: leitura não escreve. Toda rota GET é chamada duas vezes; a segunda não pode
// pedir a trava de escrita, rodar SQL de escrita, mudar banco ou arquivo, nem chamar
// escrita do SDK. A primeira só pode gravar o que está listado aqui.
// As ferramentas MCP têm a trava própria em mcp-fontes-somente-leitura.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { instalarDuble } = require('./_sdk-duble.js');
const escritasSdk = instalarDuble();
const sql = [];
const ESCRITA = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b(?:\s+OR\s+\w+)?(?:\s+INTO|\s+FROM)?\s+(\w+)/i;

const { prepare, transaction } = Database.prototype;
Database.prototype.prepare = function preparar(texto) {
  const statement = prepare.call(this, texto);
  const tabela = ESCRITA.exec(texto)?.[2];
  if (tabela && !TELEMETRIA.test(tabela)) {
    const run = statement.run.bind(statement);
    statement.run = (...args) => { sql.push(tabela); return run(...args); };
  }
  return statement;
};
Database.prototype.transaction = function transacao(fn) {
  const tx = transaction.call(this, fn);
  const envolta = (...args) => tx(...args);
  envolta.deferred = tx.deferred;
  envolta.exclusive = tx.exclusive;
  envolta.immediate = (...args) => {
    // A descarga da telemetria roda por temporizador, fora do pedido.
    if (!/telemetry\.js/.test(new Error().stack)) sql.push('BEGIN IMMEDIATE');
    return tx.immediate(...args);
  };
  return envolta;
};

const { TELEMETRIA, retrato, mudancas } = require('./_retrato.js');
const { semear } = require('./_semente.js');
const budgetDb = semear();
const { startTestServer, req, login } = require('./_http-helpers.js');
const { apiPaths } = require('./_rotas.js');
const { ROUTES } = require('../daemon/http.js');

/** Gravações aceitas na primeira leitura. A lista só diminui. */
const PRIMEIRA_LEITURA = new Set([
  'BEGIN IMMEDIATE',
  'importacoes_legado', // marca a importação única do JSON legado
  'documentos', // /api/agendamentos registra as ocorrências que acabou de calcular
  'notificacoes', // /api/alertas concilia o histórico com os alertas vigentes
]);

test('toda rota GET: repetir a leitura não grava nada, nem chama escrita do SDK', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const conta = new Database(budgetDb, { readonly: true });
    const { id } = conta.prepare('SELECT id FROM accounts ORDER BY sort_order LIMIT 1').get();
    conta.close();
    const query = `?month=2026-06&id=${id}&account=${id}&accountId=${id}`;
    const gets = [...new Set([...apiPaths(), ...Object.keys(ROUTES)
      .filter(route => route.startsWith('GET ')).map(route => route.slice(4))])];
    const pedir = pathname => req(port, pathname + query, { headers: { Cookie: cookie } });

    sql.length = 0;
    let respondidas = 0;
    for (const pathname of gets) if ((await pedir(pathname)).status === 200) respondidas++;
    assert.ok(respondidas > 50, `poucas rotas leram de verdade: ${respondidas}`);
    assert.deepEqual([...new Set(sql)].filter(t => !PRIMEIRA_LEITURA.has(t)), [], 'primeira leitura');

    const falhas = [];
    for (const pathname of gets) {
      const antes = retrato();
      sql.length = 0;
      escritasSdk.length = 0;
      await pedir(pathname);
      const depois = retrato();
      const mudou = mudancas(antes, depois);
      const efeitos = [...new Set([...sql, ...escritasSdk.map(n => `sdk.${n}`), ...mudou])];
      if (efeitos.length) falhas.push(`GET ${pathname}: ${efeitos.join(', ')}`);
    }
    assert.deepEqual(falhas, []);
  } finally { await stop(); }
});
