'use strict';
// Extrato do FGTS no app: pré-visualizar (LLM + validador), recalcular sem LLM e aplicar
// (revalida, isola a pasta de dados, segura o gate e grava pelo processo filho).
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const { createFgtsExtrato } = require('../daemon/fgts-extrato.js');
const { ExtractionError } = require('../integrations/llm/extract-statement.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

const DOC = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'fgts', 'extrato-exemplo.json'), 'utf8'));
const PDF = Buffer.from('%PDF-1.4\nsintético\n%%EOF');
const HOJE = '2026-10-29';
const CONTAS = [
  { id: 'fg', rotulo: 'FGTS', papel: 'fgts' },
  { id: 'cc', rotulo: 'Corrente', papel: 'corrente' },
  { id: 'fin', rotulo: 'Dívida Imóvel', papel: 'emprestimo' },
];
const CONTRACTS = {
  schemaVersion: 1,
  contas: {
    fin: {
      contrato: { instituicao: 'Banco Exemplo', numero: '0001', amortizacao: 'SAC', indexador: 'TR',
        juros: null, prestacao: 101000, prazoRemanescente: 10, desconto: 'conta', extratoEm: '2026-09-21' },
      prestacoes: [{ vencimento: '2026-09-08', pagamento: '2026-09-08', saldoAnterior: 5000000, juros: 1000,
        correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0, amortizacao: 100000, amortizacaoJuros: 101000,
        fgts: 1000000, prestacao: 101000, saldoApos: 4900000 }],
    },
  },
};

/** @param {any} [over] */
function make(over = {}) {
  const calls = { worker: [], reload: 0, changed: 0, extract: 0, logs: [], recorded: [] };
  const emissions = new Map();
  const svc = createFgtsExtrato({
    findConta: id => CONTAS.find(c => c.id === id) ?? null,
    extract: async () => { calls.extract++; return DOC(); },
    readLedger: () => [],
    contas: () => CONTAS,
    contracts: () => CONTRACTS,
    today: () => HOJE,
    isTickInProgress: () => false,
    statementEmission: id => emissions.get(id) ?? null,
    recordStatement: (id, emission) => { emissions.set(id, emission); calls.recorded.push([id, emission]); },
    runWorker: async job => { calls.worker.push(job); return { ok: true, summary: { written: 8 }, ledgerAfter: 306600 }; },
    reload: async () => { calls.reload++; },
    dataChanged: async () => { calls.changed++; },
    log: m => calls.logs.push(m),
    ...over,
  });
  return { svc, calls };
}

// ─── pré-visualizar ──────────────────────────────────────────────────────────

test('previsualizar: lê o PDF, valida e devolve a planilha sem gravar nada', async () => {
  const { svc, calls } = make();
  const r = await svc.preview('fg', PDF);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.statement, DOC());
  assert.equal(r.body.plan.statementBalance, 306600);
  assert.equal(r.body.plan.accountBalance, 0);
  assert.equal(r.body.plan.projectedBalance, 306600);
  assert.equal(r.body.plan.entries.length, 7);
  assert.equal(r.body.canApply, true);
  assert.equal(calls.worker.length, 0);
  assert.equal(calls.extract, 1);
});

test('previsualizar: só conta papel fgts; conta desconhecida e papel errado são recusados', async () => {
  const { svc } = make();
  assert.equal((await svc.preview('cc', PDF)).status, 400);
  assert.equal((await svc.preview('cc', PDF)).code, 'notFgtsAccount');
  assert.equal((await svc.preview('nada', PDF)).status, 404);
  assert.equal((await svc.preview('nada', PDF)).code, 'unknownAccount');
});

test('previsualizar: extrato que não fecha ⇒ 422 com as linhas do validador e o JSON lido', async () => {
  const bad = DOC();
  bad.linhas[4].total += 1;
  const { svc } = make({ extract: async () => bad });
  const r = await svc.preview('fg', PDF);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'invalid');
  assert.match(r.body.errors[0], /linha 5/);
  assert.deepEqual(r.body.statement, bad);
});

test('previsualizar: falha de leitura vira readFailed com a causa no log, nunca o PDF', async () => {
  const pdf = Buffer.from('%PDF-1.4\nCONTEUDO-SECRETO\n%%EOF');
  const { svc, calls } = make({
    extract: async () => { throw new ExtractionError('llmFailed', `HTTP 400 ${pdf}`, 'anthropic', { status: 400, detail: 'entrada inválida' }); },
  });
  const r = await svc.preview('fg', pdf);
  assert.equal(r.status, 502);
  assert.equal(r.code, 'readFailed');
  assert.equal(calls.logs.length, 1);
  assert.match(calls.logs[0], /FGTS/);
  assert.match(calls.logs[0], /http=400/);
  assert.ok(!calls.logs[0].includes('CONTEUDO-SECRETO') && !calls.logs[0].includes('%PDF'));
});

test('previsualizar: provider sem PDF ⇒ pdfUnsupported com o provider', async () => {
  const { svc } = make({ extract: async () => { throw new ExtractionError('pdfUnsupported', 'x', 'openai'); } });
  const r = await svc.preview('fg', PDF);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'pdfUnsupported');
  assert.deepEqual(r.params, { provider: 'openai' });
});

// ─── recalcular e opções ─────────────────────────────────────────────────────

test('recalcular: planeja de novo com a data de abertura e o saldo do app, sem chamar o LLM', async () => {
  const { svc, calls } = make();
  const r = await svc.recalculate('fg', DOC(), { abertura: '2026-03-01', saldoApp: 0 });
  assert.equal(r.status, 200);
  assert.equal(r.body.plan.opening.date, '2026-03-01');
  assert.equal(r.body.plan.appDifference, -306600);
  assert.equal(r.body.plan.projectedBalance, 0);
  assert.equal(calls.extract, 0);
  assert.equal(calls.worker.length, 0);
});

test('recalcular: JSON adulterado é revalidado e nada é gravado', async () => {
  const { svc, calls } = make();
  const bad = DOC();
  bad.linhas[1].total += 1;
  const r = await svc.recalculate('fg', bad);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'invalid');
  assert.equal(calls.worker.length, 0);
});

test('opções: data inválida ou saldo do app fora de centavos ⇒ 400 badOptions', async () => {
  const { svc, calls } = make();
  assert.equal((await svc.recalculate('fg', DOC(), { abertura: '01/01/2026' })).code, 'badOptions');
  assert.equal((await svc.recalculate('fg', DOC(), { saldoApp: 12.5 })).code, 'badOptions');
  assert.equal((await svc.recalculate('fg', DOC(), { transfers: { x: 'sim' } })).code, 'badOptions');
  assert.equal(calls.worker.length, 0);
});

// ─── aplicar ─────────────────────────────────────────────────────────────────

test('aplicar: revalida o JSON, manda o extrato e as opções ao worker e relê o orçamento', async () => {
  const { svc, calls } = make();
  const preview = await svc.recalculate('fg', DOC(), { abertura: '2026-01-01', saldoApp: 0, transfers: { x: true } });
  const r = await svc.apply('fg', preview.body.previewId);
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(calls.worker.length, 1);
  assert.deepEqual(calls.worker[0].doc, DOC());
  assert.equal(calls.worker[0].contaId, 'fg');
  assert.equal(calls.worker[0].abertura, '2026-01-01');
  assert.equal(calls.worker[0].saldoApp, 0);
  assert.deepEqual(calls.worker[0].transfers, { x: true });
  assert.equal(calls.reload, 1);
  assert.equal(calls.changed, 1);
  assert.deepEqual(calls.recorded, [['fg', '2026-10-20']], 'a emissão conciliada fica registrada');
});

test('aplicar: extrato novo sem movimento registra a emissão e pode ser confirmado', async () => {
  // Primeira importação já aplicada: o razão tem abertura e todas as linhas do extrato.
  const first = await make().svc.preview('fg', PDF);
  const p = first.body.plan;
  const ledger = [];
  if (p.opening) ledger.push({ id: 'a', date: p.opening.date, amount: p.opening.amount, importedId: p.opening.importedId });
  for (const [i, e] of p.entries.entries()) ledger.push({ id: `e${i}`, date: e.date, amount: e.amount, importedId: e.importedId });
  const { svc, calls } = make({ readLedger: () => ledger });

  const again = await svc.recalculate('fg', DOC());
  assert.equal(again.status, 200);
  assert.equal(again.body.canApply, true, 'emissão nova ainda não registrada');
  assert.equal(again.body.plan.canApply, true);

  const reviewed = await svc.recalculate('fg', DOC());
  const r = await svc.apply('fg', reviewed.body.previewId);
  assert.equal(r.status, 200);
  assert.equal(r.body.written, 0);
  assert.equal(calls.worker.length, 0, 'sem lançamento não abre o SDK');
  assert.equal(calls.reload, 0);
  assert.equal(calls.changed, 1, 'o cartão precisa reler a defasagem');
  assert.deepEqual(calls.recorded, [['fg', '2026-10-20']]);

  assert.equal((await svc.recalculate('fg', DOC())).body.canApply, false, 'confirmado uma vez, não pede de novo');
});

test('aplicar: não chama o LLM, e o JSON adulterado não chega ao worker', async () => {
  const { svc, calls } = make();
  const bad = DOC();
  bad.linhas[7].total += 100;
  const r = await svc.apply('fg', JSON.stringify(bad));
  assert.equal(r.status, 409);
  assert.equal(r.code, 'previewChanged');
  assert.equal(calls.worker.length, 0);
  assert.equal(calls.extract, 0);
});

test('aplicar: sem nada a lançar não abre o SDK e responde 200', async () => {
  // Primeira importação já aplicada: a conta tem abertura, linhas e as marcas.
  const first = make();
  const preview = await first.svc.preview('fg', PDF);
  const ledger = [];
  // Constrói o razão a partir do plano público da prévia (dados fictícios).
  const p = preview.body.plan;
  if (p.opening) ledger.push({ id: 'a', date: p.opening.date, amount: p.opening.amount, importedId: p.opening.importedId });
  for (const [i, e] of p.entries.entries()) ledger.push({ id: `e${i}`, date: e.date, amount: e.amount, importedId: e.importedId, notes: e.notes });
  const { svc, calls } = make({ readLedger: () => ledger });
  const reviewed = await svc.recalculate('fg', DOC());
  const r = await svc.apply('fg', reviewed.body.previewId);
  assert.equal(r.status, 200);
  assert.equal(r.body.written, 0);
  assert.equal(calls.worker.length, 0);
  assert.equal(calls.reload, 0);
});

test('aplicar: sync em andamento ou gate ocupado ⇒ 409 e nada é gravado', async () => {
  const busy = make({ isTickInProgress: () => true });
  assert.equal((await busy.svc.apply('fg', (await busy.svc.recalculate('fg', DOC())).body.previewId)).code, 'syncBusy');
  const release = tryAcquireSdk();
  try {
    const held = make();
    assert.equal((await held.svc.apply('fg', (await held.svc.recalculate('fg', DOC())).body.previewId)).code, 'syncBusy');
    assert.equal(held.calls.worker.length, 0);
  } finally { release(); }
});

test('aplicar: pasta temporária própria é apagada no fim, inclusive na falha do worker', async () => {
  let dir = '';
  const { svc } = make({ runWorker: async job => { dir = job.dataDir; throw new Error('morreu'); } });
  const reviewed = await svc.recalculate('fg', DOC());
  const r = await svc.apply('fg', reviewed.body.previewId);
  assert.equal(r.status, 500);
  assert.equal(r.code, 'applyFailed');
  assert.notEqual(path.resolve(dir), path.resolve(config.actualBudget.dataDir));
  assert.equal(fs.existsSync(dir), false);
  const free = tryAcquireSdk();
  assert.ok(free, 'gate liberado');
  free();
});

test('aplicar: lançamento antigo alterado ⇒ recusa com a diferença em reais e não grava a emissão', async () => {
  // Primeira importação já aplicada; depois um lançamento antigo do extrato é alterado.
  const first = await make().svc.preview('fg', PDF);
  const p = first.body.plan;
  /** @type {any[]} */ const ledger = [];
  if (p.opening) ledger.push({ id: 'a', date: p.opening.date, amount: p.opening.amount, importedId: p.opening.importedId });
  for (const [i, e] of p.entries.entries()) ledger.push({ id: `e${i}`, date: e.date, amount: e.amount, importedId: e.importedId });
  const old = ledger.find(r => r.importedId === 'fgts-extrato:linha:2026-10-20:2026-01-10:jam:2500:1');
  assert.ok(old, 'o lançamento antigo do extrato está no razão');
  old.amount += 100;

  const doc = DOC();
  doc.extratoEm = '2026-11-20';
  doc.linhas.push({ data: '2026-11-07', descricao: '115-DEPOSITO OUTUBRO 2026', valor: 100000, total: 406600 });
  const { svc, calls } = make({ readLedger: () => ledger });

  const preview = await svc.recalculate('fg', doc);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.canApply, false, 'a prévia não deixa confirmar enquanto o razão não fecha');
  assert.deepEqual(preview.body.plan.unreconciled, { difference: 100 });

  const r = await svc.apply('fg', preview.body.previewId);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'ledgerMismatch');
  assert.match(r.body.detail, /1,00/);
  assert.equal(calls.worker.length, 0, 'nada é gravado no SDK');
  assert.deepEqual(calls.recorded, [], 'a emissão não é registrada como conciliada');
});

test('aplicar: worker válido devolve o resumo dele e relê o orçamento', async () => {
  let dir = '';
  const { svc, calls } = make({ runWorker: async job => {
    dir = job.dataDir;
    return { ok: true, summary: { written: 8, statementBalance: 306600 }, ledgerAfter: 306600 };
  } });
  const reviewed = await svc.recalculate('fg', DOC());
  const r = await svc.apply('fg', reviewed.body.previewId);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.plan, { written: 8, statementBalance: 306600 });
  assert.equal(r.body.ledgerAfter, 306600);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(calls.reload, 1);
});

test('aplicar: pasta temporária apagada também quando o worker falha', async () => {
  let dir = '';
  const { svc } = make({ runWorker: async job => { dir = job.dataDir; throw new Error('morreu'); } });
  const reviewed = await svc.recalculate('fg', DOC());
  const r = await svc.apply('fg', reviewed.body.previewId);
  assert.equal(r.status, 500);
  assert.equal(r.code, 'applyFailed');
  assert.equal(fs.existsSync(dir), false);
  const free = tryAcquireSdk();
  assert.ok(free, 'gate liberado depois da falha');
  free();
});

// ─── HTTP ────────────────────────────────────────────────────────────────────

const http = require('node:http');
const { startTestServer } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');

/** @param {number} port @param {string} pathname @param {{type: string, body: any, cookie?: string}} options */
function post(port, pathname, { type, body, cookie }) {
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { 'content-type': type, ...(cookie ? { cookie } : {}) } }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    r.on('error', /** @param {any} e */ e => (e.code === 'EPIPE' || e.code === 'ECONNRESET' ? resolve({ status: 413, body: '' }) : reject(e)));
    r.end(body);
  });
}

test('HTTP FGTS: sem sessão ⇒ 401; tipo errado ⇒ 415; 6 MB ⇒ 413; papel errado ⇒ 400; body inválido ⇒ 400', async () => {
  const server = await startTestServer();
  const prev = config.actualBudget.contas;
  config.actualBudget.contas = [{ id: 'fg', rotulo: 'FGTS', papel: 'fgts' }, { id: 'cc', rotulo: 'Corrente', papel: 'corrente' }];
  try {
    const url = '/api/fgts-extrato/previsualizar?conta=fg';
    const cookie = makeSessionCookie(createSession());
    assert.equal((await post(server.port, url, { type: 'application/pdf', body: PDF })).status, 401);
    assert.equal((await post(server.port, url, { type: 'text/plain', body: PDF, cookie })).status, 415);
    assert.equal((await post(server.port, url, { type: 'application/pdf', body: Buffer.alloc(6 * 1024 * 1024, 1), cookie })).status, 413);
    assert.equal((await post(server.port, '/api/fgts-extrato/previsualizar?conta=cc', { type: 'application/pdf', body: PDF, cookie })).status, 400);
    assert.equal((await post(server.port, '/api/fgts-extrato/previsualizar?conta=zzz', { type: 'application/pdf', body: PDF, cookie })).status, 404);
    const bad = await post(server.port, '/api/fgts-extrato/aplicar', { type: 'application/json', body: JSON.stringify({ conta: 'fg' }), cookie });
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.body).code, 'badBody');
    const badOptions = await post(server.port, '/api/fgts-extrato/recalcular', { type: 'application/json',
      body: JSON.stringify({ conta: 'fg', statement: DOC(), abertura: 'ontem' }), cookie });
    assert.equal(badOptions.status, 400);
    assert.equal(JSON.parse(badOptions.body).code, 'badOptions');
  } finally {
    config.actualBudget.contas = prev;
    await server.stop();
  }
});

test('aplicar rejeita a prévia substituída ou com razão alterado antes de qualquer escrita', async () => {
  const ledger = [];
  const { svc, calls } = make({ readLedger: () => ledger });
  const older = await svc.preview('fg', PDF);
  const latest = await svc.recalculate('fg', DOC(), { saldoApp: 0 });
  assert.equal((await svc.apply('fg', older.body.previewId)).code, 'previewChanged');
  ledger.push({ id: 'novo', date: HOJE, amount: 100 });
  assert.equal((await svc.apply('fg', latest.body.previewId)).code, 'previewChanged');
  assert.deepEqual(calls.worker, []);
  assert.deepEqual(calls.recorded, []);
});
