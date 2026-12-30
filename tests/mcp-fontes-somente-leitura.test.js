'use strict';
// MCP: nenhuma ferramenta, pelo caminho padrão, cria ou altera arquivo (inclusive os
// sidecars `-wal`/`-shm`), abre rede ou processo, dispara sync/importação ou chama IA.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TOOLS } = require('../daemon/mcp-tools.js');

function coldStart(scenario, ...extra) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `mcp-cold-${scenario}-`));
  try {
    const child = spawnSync(process.execPath, [path.join(__dirname, '_mcp-cold-start.js'), scenario, ...extra], {
      env: { ...process.env, ACTUALPLUS_CACHE_DIR: root }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000,
    });
    assert.equal(child.status, 0, child.stderr);
    return { ...JSON.parse(child.stdout), log: child.stderr };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

for (const scenario of ['sem-banco', 'legado', 'inicializado']) {
  test(`cold start (${scenario}): ${TOOLS.length} ferramentas respondem sem nenhum efeito`, () => {
    const { before, after, calls, results, auditoria } = coldStart(scenario);
    assert.equal(Object.keys(results).length, TOOLS.length);
    assert.deepEqual(auditoria.depois, { execucoes: 0, itens: 0 },
      'cold start do MCP não escreve a auditoria da coleta');
    for (const [name, result] of Object.entries(results)) {
      // Orçado × realizado só existe com o orçamento aberto: fechado, indisponível em vez de conectar.
      if (name === 'resumo_mes') assert.match(result.erro, /não está aberto/);
      else assert.equal(result.erro, undefined, `${name}: ${result.erro}`);
    }
    // Leu dados de verdade: um diretório intocado por falha de tudo não provaria nada.
    assert.ok(results.listar_contas.rows.length > 0);
    assert.equal(results.listar_contas.balancesAvailable, true);
    assert.ok(results.buscar_transacoes.rows.length > 0);
    assert.ok(results.holerite.latest);
    assert.ok(results.resumo_anual.result.income > 0);
    assert.ok(results.conciliacao_remuneracao.rows.length > 0);
    // O leitor real dos efeitos alcançou o orçamento: aporte e consignado orçado são conhecidos.
    for (const row of results.conciliacao_remuneracao.rows) assert.equal(row.efeitos.reconhecimentoDisponivel, true, row.id);
    // Trilha do razão no cold start: sem captura a resposta é indisponível, nunca vazia sem aviso.
    assert.deepEqual(results.alteracoes_lancamentos.rows, []);
    assert.equal(results.alteracoes_lancamentos.cobertura.estado, 'unavailable');
    const card = results.dividas.rows.find(row => row.accountId === 'cartao');
    if (scenario === 'sem-banco') assert.equal(card.closedBill, null, 'sem fatura lida: indisponível, não zero');
    else assert.ok(card.closedBill.total > 0, 'fatura lida do legado ou do banco já inicializado');
    // Sem o orçamento aberto nem caminho direto, o que depende do SDK sai indisponível, nunca vazio.
    const pending = results.pendencias;
    if (scenario === 'inicializado') assert.ok(pending.transferenciasPendentes.count >= 2);
    else {
      assert.equal(pending.transferenciasPendentes, null);
      assert.ok(pending.indisponiveis.includes('transferenciasPendentes'));
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(after, before);
  });
}

/** Caminhos em que um número ou lista com conteúdo virou zero ou vazio: falha disfarçada de dado. */
function zeroed(before, after, at = '') {
  if (typeof after === 'number') return after === 0 && typeof before === 'number' && before !== 0 ? [at] : [];
  if (Array.isArray(after)) {
    if (after.length === 0) return Array.isArray(before) && before.length > 0 ? [at] : [];
    return after.flatMap((item, i) => zeroed(before?.[i], item, `${at}.${i}`));
  }
  if (!after || typeof after !== 'object') return [];
  return Object.entries(after).flatMap(([key, value]) => zeroed(before?.[key], value, `${at}.${key}`));
}

test('falha em cada fonte padrão: sem efeito, sem zero no lugar do dado e sem vazar o erro', () => {
  const secret = `segredo-sintetico-${process.pid}-${Date.now()}`;
  const { before, after, calls, results, log } = coldStart('falhas', secret);
  const { faults, available } = results;
  const exercised = new Set(faults.map(fault => fault.source));
  assert.deepEqual(available.filter(source => !exercised.has(source)), [], 'toda fonte padrão é derrubada ao menos uma vez');
  for (const { tool, source, baseline, faulted } of faults) {
    const where = `${tool} sem ${source}`;
    assert.equal(JSON.stringify(faulted).includes(secret), false, `${where}: erro vazou na resposta`);
    if (faulted.isError) continue;
    assert.deepEqual(zeroed(baseline.structuredContent, faulted.structuredContent), [], where);
  }
  assert.equal(JSON.stringify(results.deep).includes(secret), false, 'erro profundo vazou na resposta');
  assert.equal(log.includes(secret), false, 'erro vazou no log');
  assert.match(log, /contexto de orçamento indisponível/, 'o aviso do leitor compartilhado segue, sem o detalhe');
  assert.match(log, /MCP resumo_mes: /, 'a falha segue registrada, sem a mensagem');
  assert.deepEqual(calls, []);
  assert.deepEqual(after, before);
});
