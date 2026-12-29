'use strict';
// Atualizar a dívida pelo extrato em PDF no app: pré-visualizar (LLM + validador) e
// aplicar (revalida, isola a pasta de dados e serializa com o sync).
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const { createDebtContractsStore } = require('../actual/contratos-divida.js');
const { createDividaExtrato, createWorkerRunner, reloadBudget } = require('../daemon/divida-extrato.js');
const { ExtractionError } = require('../integrations/llm/extract-statement.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');
const { baseParameters } = require('./_setup');

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'contratos', name), 'utf8'));
const CREDORA = () => fixture('credora-exemplo.json');
const BANCO = () => fixture('banco-exemplo.json');
const PDF = Buffer.from('%PDF-1.4\nsintético\n%%EOF');
const CONTA = { id: 'c1', rotulo: 'Empréstimo', papel: 'emprestimo' };

function tmpStore(record) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-divida-'));
  const filePath = path.join(dir, 'contratos-divida.json');
  if (record) fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, contas: { c1: record } }));
  return createDebtContractsStore(emBanco(filePath));
}

/** @param {any} [over] */
function make(over = {}) {
  const calls = { worker: [], reload: 0, changed: 0 };
  const svc = createDividaExtrato({
    findConta: id => (id === 'c1' ? CONTA : (id === 'poupanca' ? { id, rotulo: 'P', papel: 'poupanca' } : null)),
    extract: async () => CREDORA(),
    readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 0 }),
    store: tmpStore(),
    isTickInProgress: () => false,
    runWorker: async job => { calls.worker.push(job); return { ok: true, ledgerAfter: -180350000 }; },
    reload: async () => { calls.reload++; },
    dataChanged: async () => { calls.changed++; },
    ...over,
  });
  return { svc, calls };
}

// ─── pré-visualizar ──────────────────────────────────────────────────────────

test('previsualizar: credora ⇒ extrato, resumo com alvo/razão/lançamento e nada gravado', async () => {
  const store = tmpStore();
  const { svc, calls } = make({ store });
  const r = await svc.preview('c1', PDF);
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.deepEqual(r.body.statement, CREDORA());
  assert.equal(r.body.plan.target, -180350000);
  assert.equal(r.body.plan.ledger, -180000000);
  assert.equal(r.body.plan.amount, -350000);
  assert.equal(r.body.plan.action, 'post');
  assert.equal(r.body.canApply, true);
  assert.deepEqual(store.read().contas, {});
  assert.equal(calls.worker.length, 0);
});

test('previsualizar: prestação que não fecha ⇒ recusa com os erros e o JSON lido, nada gravado', async () => {
  const bad = CREDORA();
  bad.prestacoes[1].saldoApos += 1000;
  const store = tmpStore();
  const { svc } = make({ store, extract: async () => bad });
  const r = await svc.preview('c1', PDF);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'invalid');
  assert.match(r.body.errors[0], /saldo após não fecha/);
  assert.deepEqual(r.body.statement, bad);
  assert.deepEqual(store.read().contas, {});
});

test('prévia e aplicar recusam o saldo ausente da última prestação sem abrir o worker', async () => {
  const store = tmpStore(BANCO());
  const incoming = BANCO();
  const latest = incoming.prestacoes.find(p => p.vencimento === '2026-09-01');
  latest.saldoApos = null;
  const { svc, calls } = make({ store, extract: async () => incoming });
  for (const reply of [await svc.preview('c1', PDF), await svc.apply('c1', incoming)]) {
    assert.equal(reply.status, 422);
    assert.equal(reply.code, 'missingBalance');
    assert.deepEqual(reply.params, { date: '2026-09-01' });
  }
  assert.deepEqual(calls.worker, []);
  assert.deepEqual(store.read().contas.c1, BANCO());
});

test('previsualizar: contrato de outro número ⇒ recusa citando os dois números, sem registrar como anterior', async () => {
  const store = tmpStore(CREDORA());
  const { svc } = make({ store, extract: async () => BANCO() });
  const r = await svc.preview('c1', PDF);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'otherContract');
  assert.deepEqual(r.params, { found: BANCO().contrato.numero, expected: 'CONTRATO-TESTE-CREDORA' });
  assert.equal(store.read().contas.c1.anteriores, undefined);
});

test('previsualizar: provider sem PDF ⇒ erro claro; falha do LLM ⇒ 502', async () => {
  const unsupported = make({ extract: async () => { throw new ExtractionError('pdfUnsupported', 'x', 'openai'); } });
  const r = await unsupported.svc.preview('c1', PDF);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'pdfUnsupported');
  assert.deepEqual(r.params, { provider: 'openai' });
  const failed = make({ extract: async () => { throw new ExtractionError('llmFailed', 'x', 'anthropic'); } });
  assert.equal((await failed.svc.preview('c1', PDF)).status, 502);
});

test('previsualizar: readFailed registra código, HTTP e causa do provider, nunca o PDF', async () => {
  const logs = [];
  const cause = 'invalid_request_error: ' + 'y'.repeat(400);
  const pdf = Buffer.from('%PDF-1.4\nCONTEUDO-SECRETO-DO-EXTRATO\n%%EOF');
  const failing = make({ log: m => logs.push(m), extract: async () => {
    throw new ExtractionError('llmFailed', `HTTP 400 ${pdf.toString()}`, 'anthropic', { status: 400, detail: cause.slice(0, 300) });
  } });
  assert.equal((await failing.svc.preview('c1', pdf)).code, 'readFailed');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /code=llmFailed http=400 causa=invalid_request_error: y+/);
  assert.ok(!logs[0].includes('CONTEUDO-SECRETO') && !logs[0].includes('%PDF'));
  assert.ok(logs[0].length < 400);
  const bad = make({ log: m => logs.push(m), extract: async () => { throw new ExtractionError('badResponse', 'x', 'anthropic', { detail: 'resposta sem JSON válido' }); } });
  await bad.svc.preview('c1', pdf);
  assert.match(logs[1], /code=badResponse causa=resposta sem JSON válido/);
});

test('previsualizar: só conta papel emprestimo', async () => {
  const { svc } = make();
  assert.equal((await svc.preview('poupanca', PDF)).code, 'notDebtAccount');
  assert.equal((await svc.preview('nenhuma', PDF)).status, 404);
});

// ─── aplicar ─────────────────────────────────────────────────────────────────

test('aplicar: revalida o JSON recebido, não chama o LLM e recusa adulterado que não fecha', async () => {
  let llm = 0;
  const { svc, calls } = make({ extract: async () => { llm++; return CREDORA(); } });
  const tampered = CREDORA();
  tampered.prestacoes[1].saldoApos += 1000;
  const r = await svc.apply('c1', tampered);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'invalid');
  assert.equal(calls.worker.length, 0);
  assert.equal(llm, 0);
});

test('aplicar: JSON válido ⇒ worker recebe o extrato, relê o orçamento do daemon e recalcula as telas', async () => {
  const { svc, calls } = make();
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.plan.target, -180350000);
  assert.equal(calls.worker.length, 1);
  assert.deepEqual(calls.worker[0].incoming, CREDORA());
  assert.equal(calls.worker[0].contaId, 'c1');
  assert.equal(calls.reload, 1, 'lançou no razão ⇒ o daemon relê o orçamento');
  assert.equal(calls.changed, 1);
});

test('aplicar: nunca usa a pasta de dados do daemon, usa pasta própria e a apaga no fim', async () => {
  /** @type {{dir: string, existed: boolean}|null} */
  let seen = null;
  const { svc } = make({
    runWorker: async job => {
      seen = { dir: job.dataDir, existed: fs.existsSync(job.dataDir) };
      return { ok: true, ledgerAfter: -180350000 };
    },
  });
  await svc.apply('c1', CREDORA());
  assert.ok(seen);
  assert.equal(seen.existed, true);
  assert.notEqual(path.resolve(seen.dir), path.resolve(path.join(config.CACHE_DIR, 'actual-budget')));
  assert.notEqual(path.resolve(seen.dir), path.resolve(config.actualBudget.dataDir));
  assert.equal(fs.existsSync(seen.dir), false, 'pasta temporária apagada');
});

test('aplicar: pasta temporária apagada também quando o worker falha', async () => {
  let dir = '';
  const { svc } = make({ runWorker: async job => { dir = job.dataDir; throw new Error('quebrou'); } });
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 500);
  assert.equal(r.code, 'applyFailed');
  assert.equal(fs.existsSync(dir), false);
  const free = tryAcquireSdk();
  assert.ok(free, 'gate liberado depois da falha');
  free();
});

test('aplicar: falha ao apagar a pasta temporária não prende o gate', async () => {
  let dir = '';
  const { svc } = make({
    runWorker: async job => { dir = job.dataDir; return { ok: true, ledgerAfter: -180350000 }; },
  });
  const original = fs.rmSync;
  fs.rmSync = /** @type {any} */ (() => { throw new Error('disco ocupado'); });
  try {
    const r = await svc.apply('c1', CREDORA());
    assert.equal(r.status, 200);
  } finally {
    fs.rmSync = original;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  const free = tryAcquireSdk();
  assert.ok(free, 'gate liberado mesmo quando a limpeza falha');
  free();
});

test('aplicar: falha ao criar a pasta temporária não prende o gate', async () => {
  const { svc } = make();
  const original = fs.mkdtempSync;
  fs.mkdtempSync = /** @type {any} */ (() => { throw new Error('sem espaço'); });
  try {
    const r = await svc.apply('c1', CREDORA());
    assert.equal(r.status, 500);
    assert.equal(r.code, 'applyFailed');
  } finally {
    fs.mkdtempSync = original;
  }
  const free = tryAcquireSdk();
  assert.ok(free, 'gate liberado mesmo quando a pasta não nasce');
  free();
});

test('aplicar: segura o gate do SDK enquanto roda e não corre em paralelo com o sync', async () => {
  let heldDuring = null;
  let reloadHeld = null;
  const { svc } = make({
    runWorker: async () => { heldDuring = tryAcquireSdk() === null; return { ok: true, ledgerAfter: -180350000 }; },
    reload: async () => { reloadHeld = tryAcquireSdk() === null; },
  });
  await svc.apply('c1', CREDORA());
  assert.equal(heldDuring, true, 'gate ocupado durante o worker');
  assert.equal(reloadHeld, true, 'gate ocupado durante a releitura');
  const free = tryAcquireSdk();
  assert.ok(free, 'gate livre no fim');
  free();
});

test('aplicar: ciclo de sincronização em curso ⇒ 409 sem tocar no SDK', async () => {
  const tick = make({ isTickInProgress: () => true });
  const r1 = await tick.svc.apply('c1', CREDORA());
  assert.equal(r1.status, 409);
  assert.equal(r1.code, 'syncBusy');
  assert.equal(tick.calls.worker.length, 0);

  const release = tryAcquireSdk();
  assert.ok(release);
  try {
    const gate = make();
    const r2 = await gate.svc.apply('c1', CREDORA());
    assert.equal(r2.status, 409);
    assert.equal(gate.calls.worker.length, 0);
  } finally { release(); }
});

test('aplicar: dois aplicares simultâneos não rodam juntos', async () => {
  let running = 0;
  let max = 0;
  const { svc } = make({
    runWorker: async () => {
      running++; max = Math.max(max, running);
      await new Promise(r => setTimeout(r, 20));
      running--;
      return { ok: true, ledgerAfter: -180350000 };
    },
  });
  const [a, b] = await Promise.all([svc.apply('c1', CREDORA()), svc.apply('c1', CREDORA())]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(max, 1);
});

test('aplicar: razão bloqueado (lançamento depois da data) ⇒ recusa antes do worker', async () => {
  const { svc, calls } = make({ readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 2 }) });
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 422);
  assert.equal(r.code, 'blocked');
  assert.equal(calls.worker.length, 0);
});

// ─── upload ──────────────────────────────────────────────────────────────────

/** @returns {any} */
function fakeReq({ headers = {}, chunks = [] }) {
  const { Readable } = require('node:stream');
  const stream = Readable.from(chunks);
  return Object.assign(stream, { headers });
}

test('upload: aceita application/pdf dentro do limite e devolve os bytes', async () => {
  const { svc } = make();
  const r = await svc.readPdfUpload(fakeReq({ headers: { 'content-type': 'application/pdf', 'content-length': String(PDF.length) }, chunks: [PDF] }));
  assert.equal(r.pdf.equals(PDF), true);
});

test('upload: outro tipo ⇒ 415; acima de 5 MB ⇒ 413 (com e sem content-length); não-PDF disfarçado ⇒ 415', async () => {
  const { svc } = make();
  const type = await svc.readPdfUpload(fakeReq({ headers: { 'content-type': 'text/plain' }, chunks: [PDF] }));
  assert.equal(type.error.status, 415);
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1);
  const declared = await svc.readPdfUpload(fakeReq({ headers: { 'content-type': 'application/pdf', 'content-length': String(big.length) }, chunks: [big] }));
  assert.equal(declared.error.status, 413);
  const chunked = await svc.readPdfUpload(fakeReq({ headers: { 'content-type': 'application/pdf' }, chunks: [big.subarray(0, 3 * 1024 * 1024), big.subarray(3 * 1024 * 1024)] }));
  assert.equal(chunked.error.status, 413);
  const fake = await svc.readPdfUpload(fakeReq({ headers: { 'content-type': 'application/pdf' }, chunks: [Buffer.from('não sou pdf')] }));
  assert.equal(fake.error.status, 415);
});

test('upload: 413 e 408 chegam ao cliente com Connection: close e o socket fecha depois da resposta', async () => {
  const { svc } = make({ uploadTimeoutMs: 150 });
  const server = http.createServer(async (req, res) => {
    const up = await svc.readPdfUpload(req, res);
    res.writeHead(up.error.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(up.error.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {any} */ (server.address());
  /** @param {number} declared @param {Buffer} sent */
  const attempt = (declared, sent) => new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, method: 'POST', agent: false,
      headers: { 'content-type': 'application/pdf', 'content-length': String(declared) } }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, connection: res.headers.connection, body: data }));
    });
    r.on('error', reject);
    r.write(sent);
  });
  try {
    const big = await attempt(6 * 1024 * 1024, PDF);
    assert.equal(big.status, 413);
    assert.equal(big.connection, 'close');
    const slow = await attempt(PDF.length + 100, PDF);
    assert.equal(slow.status, 408);
    assert.equal(slow.connection, 'close');
    assert.equal(JSON.parse(slow.body).code, 'uploadTimeout');
  } finally {
    server.close();
  }
});

// ─── HTTP ────────────────────────────────────────────────────────────────────

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const { emBanco, documentoEm } = require('./_documentos.js');

/** @param {number} port @param {string} pathname @param {{type: string, body: any, cookie?: string}} options */
function post(port, pathname, { type, body, cookie }) {
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { 'content-type': type, ...(cookie ? { cookie } : {}) } }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    r.on('error', (/** @type {any} */ e) => (e.code === 'EPIPE' || e.code === 'ECONNRESET' ? resolve({ status: 413, body: '' }) : reject(e)));
    r.end(body);
  });
}

test('HTTP: sem sessão ⇒ 401; tipo errado ⇒ 415; 6 MB ⇒ 413; conta que não é dívida ⇒ 4xx', async () => {
  const server = await startTestServer();
  const prev = config.actualBudget.contas;
  config.actualBudget.contas = [{ id: 'c1', rotulo: 'Empréstimo', papel: 'emprestimo' }, { id: 'p1', rotulo: 'P', papel: 'poupanca' }];
  try {
    const url = '/api/divida-extrato/previsualizar?conta=c1';
    const cookie = makeSessionCookie(createSession());
    assert.equal((await post(server.port, url, { type: 'application/pdf', body: PDF })).status, 401);
    assert.equal((await post(server.port, url, { type: 'text/plain', body: PDF, cookie })).status, 415);
    assert.equal((await post(server.port, url, { type: 'application/pdf', body: Buffer.alloc(6 * 1024 * 1024, 1), cookie })).status, 413);
    assert.equal((await post(server.port, '/api/divida-extrato/previsualizar?conta=p1', { type: 'application/pdf', body: PDF, cookie })).status, 400);
    assert.equal((await post(server.port, '/api/divida-extrato/previsualizar?conta=zzz', { type: 'application/pdf', body: PDF, cookie })).status, 404);
    const bad = await post(server.port, '/api/divida-extrato/aplicar', { type: 'application/json', body: JSON.stringify({ conta: 'c1', statement: { x: 1 } }), cookie });
    assert.equal(bad.status, 422);
    assert.equal(JSON.parse(bad.body).code, 'invalid');
  } finally {
    config.actualBudget.contas = prev;
    await server.stop();
  }
  void req;
});

// ─── dividir pagamentos já feitos ────────────────────────────────────────────

const SPLIT = { transactionId: 't1', date: '2026-02-10', paid: 1000, interest: 300, principal: 700 };

test('dividir-pagos: sem confirmar só lista; com a confirmação grava e relê o orçamento', async () => {
  const { svc, calls } = make({ store: tmpStore(CREDORA()),
    runWorker: async job => { calls.worker.push(job); return { ok: true, splits: [SPLIT], warnings: [] }; } });
  const preview = await svc.splitPaid('c1');
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.splits, [SPLIT]);
  assert.equal(calls.worker[0].retro.confirm, null);
  assert.deepEqual([calls.reload, calls.changed], [0, 0]);

  const confirm = [{ transactionId: 't1', interest: 300 }];
  const applied = await svc.splitPaid('c1', confirm);
  assert.equal(applied.status, 200);
  assert.deepEqual(calls.worker[1].retro.confirm, confirm);
  assert.deepEqual([calls.reload, calls.changed], [1, 1]);
  const release = tryAcquireSdk();
  assert.ok(release, 'o gate do SDK foi liberado');
  release();
});

test('dividir-pagos: recusa sem extrato, confirmação malformada, sync em curso e falha do filho', async () => {
  assert.equal((await make().svc.splitPaid('c1')).code, 'noStatement');
  const store = tmpStore(CREDORA());
  assert.equal((await make({ store }).svc.splitPaid('c1', [{ transactionId: 't1' }])).code, 'badConfirm');
  assert.equal((await make({ store }).svc.splitPaid('zzz')).status, 404);
  assert.equal((await make({ store, isTickInProgress: () => true }).svc.splitPaid('c1')).code, 'syncBusy');
});

test('dividir-pagos: falha do filho depois de gravar relê o orçamento', async () => {
  const { svc, calls } = make({ store: tmpStore(CREDORA()),
    runWorker: async () => ({ ok: false, code: 'failed', message: 'queda', written: true }) });
  const r = await svc.splitPaid('c1', [{ transactionId: 't1', interest: 300 }]);
  assert.equal(r.code, 'splitFailed');
  assert.equal(calls.reload, 1);
});

// ─── worker real (SDK em memória) ────────────────────────────────────────────

test('worker: aplica num processo filho com pasta própria e recusa a pasta do daemon', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-worker-'));
  fs.writeFileSync(path.join(cacheDir, 'parameters.json'), JSON.stringify({ ...baseParameters(), contas: [CONTA] }));
  const stub = path.join(__dirname, '_divida-extrato-sdk-stub.js');
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, ACTUALPLUS_CACHE_DIR: cacheDir, DIVIDA_STUB_LEDGER: '-180000000' };
  delete env.AB_DATA_DIR;
  const run = createWorkerRunner({ execArgv: ['--require', stub], env });
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-worker-dados-'));
  const ok = await run({ dataDir: own, contaId: 'c1', incoming: CREDORA() });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.ledgerAfter, -180350000);
  assert.equal(documentoEm(cacheDir, 'contratos-divida').contas.c1.contrato.numero, 'CONTRATO-TESTE-CREDORA');

  // Divisão retroativa pelo mesmo filho: o SDK de teste não tem categorias, então só avisa.
  const listed = await run({ dataDir: own, contaId: 'c1', retro: { confirm: null } });
  assert.deepEqual([listed.ok, listed.splits], [true, []], JSON.stringify(listed));
  assert.match(listed.warnings[0], /separação adiada/);

  const refused = await run({ dataDir: path.join(cacheDir, 'actual-budget'), contaId: 'c1', incoming: CREDORA() });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /AB_DATA_DIR aponta para a pasta do daemon/);
});

// ─── falhas do processo filho e do reload ────────────────────────────────────

test('worker que sai antes de ler a entrada: rejeita com erro tratado (EPIPE não derruba o processo)', async () => {
  const run = createWorkerRunner({ execArgv: ['-e', 'process.exit(0)'] });
  const incoming = { ...CREDORA(), lixo: 'x'.repeat(8 * 1024 * 1024) };
  await assert.rejects(run({ dataDir: os.tmpdir(), contaId: 'c1', incoming }), /terminou sem resultado/);
});

test('aplicar: worker que morre imediatamente ⇒ 500 e o gate do SDK é liberado', async () => {
  const { svc } = make({ runWorker: createWorkerRunner({ execArgv: ['-e', 'process.exit(1)'] }) });
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 500);
  assert.equal(r.code, 'applyFailed');
  const release = tryAcquireSdk();
  assert.ok(release, 'gate preso');
  release();
});

test('aplicar: reload falha depois do lançamento gravado ⇒ sucesso com aviso, não 500', async () => {
  const { svc, calls } = make({ reload: async () => { throw new Error('servidor fora'); } });
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.reloadPending, true);
  assert.equal(r.body.ledgerAfter, -180350000);
  assert.equal(calls.changed, 1);
  const release = tryAcquireSdk();
  assert.ok(release, 'gate preso');
  release();
});

test('aplicar: worker devolve {ok:false} depois de gravar ⇒ reload, erro e gate liberado', async () => {
  const { svc, calls } = make({ runWorker: async () => ({ ok: false, code: 'ledgerMismatch', message: 'razão divergiu', written: true }) });
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 500);
  assert.equal(r.code, 'applyFailed');
  assert.equal(calls.reload, 1);
  const release = tryAcquireSdk();
  assert.ok(release, 'gate preso');
  release();
});

test('aplicar: recusa anterior à gravação ⇒ sem reload', async () => {
  for (const code of ['invalid', 'notClosing', 'blocked']) {
    const { svc, calls } = make({ runWorker: async () => ({ ok: false, code, message: 'recusado' }) });
    const r = await svc.apply('c1', CREDORA());
    assert.equal(r.status, 422, code);
    assert.equal(calls.reload, 0, code);
  }
});

test('aplicar: reload que lança depois de gravar com falha não derruba a rota', async () => {
  const { svc } = make({
    runWorker: async () => ({ ok: false, code: 'failed', message: 'x', written: true }),
    reload: async () => { throw new Error('reload falhou'); },
  });
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 500);
  assert.equal(r.body.detail, 'x');
  const release = tryAcquireSdk();
  assert.ok(release, 'gate preso');
  release();
});

test('aplicar: worker com erro/timeout ⇒ tenta o reload antes de responder o erro', async () => {
  let reloads = 0;
  const { svc } = make({
    runWorker: async () => { throw new Error('aplicar excedeu o tempo limite'); },
    reload: async () => { reloads++; },
  });
  const r = await svc.apply('c1', CREDORA());
  assert.equal(r.status, 500);
  assert.equal(r.code, 'applyFailed');
  assert.equal(reloads, 1);

  // reload que também falha não troca o erro original nem prende o gate
  const again = make({
    runWorker: async () => { throw new Error('morreu'); },
    reload: async () => { throw new Error('reload falhou'); },
  });
  const r2 = await again.svc.apply('c1', CREDORA());
  assert.equal(r2.status, 500);
  assert.equal(r2.body.detail, 'morreu');
  const release = tryAcquireSdk();
  assert.ok(release, 'gate preso');
  release();
});

// ─── reloadBudget: carimbo no menu Atualizar ─────────────────────────────────

/** @param {Record<string, any>} overrides @param {() => Promise<void>} fn */
async function withActual(overrides, fn) {
  const actual = require('../actual');
  const previous = {};
  for (const [name, value] of Object.entries(overrides)) {
    previous[name] = actual[name];
    actual[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(previous)) actual[name] = value;
  }
}

test('reloadBudget: reabre o orçamento e grava o horário do download', async () => {
  const state = require('../lib/state.js');
  state.saveState({
    lastBudgetDownload: null, budgetDownloadLastError: 'falha antiga',
    budgetDownloadLastErrorAt: '2026-11-03T22:10:00.000Z',
  });
  const events = [];
  await withActual({
    shutdown: async () => { events.push('shutdown'); },
    forgetResolvedBudget: () => { events.push('forget'); },
    clearBudgetCache: () => { events.push('clear'); },
    loadActualAPI: async () => { events.push('load'); },
  }, async () => {
    await reloadBudget();
  });
  assert.deepEqual(events, ['shutdown', 'forget', 'clear', 'load']);
  const st = state.loadState();
  assert.ok(Date.now() - new Date(st.lastBudgetDownload).getTime() < 10_000);
  assert.equal(st.budgetDownloadLastError, null);
  assert.equal(st.budgetDownloadLastErrorAt, null);
});

test('reloadBudget: falha no re-download grava o erro e propaga', async () => {
  const state = require('../lib/state.js');
  const ultimoSucesso = '2026-11-04T12:40:00.000Z';
  state.saveState({ lastBudgetDownload: ultimoSucesso, budgetDownloadLastError: null, budgetDownloadLastErrorAt: null });
  await withActual({
    shutdown: async () => {},
    forgetResolvedBudget: () => {},
    clearBudgetCache: () => {},
    loadActualAPI: async () => { throw new Error('servidor fora'); },
  }, async () => {
    await assert.rejects(() => reloadBudget(), /servidor fora/);
  });
  const st = state.loadState();
  assert.equal(st.lastBudgetDownload, ultimoSucesso, 'a falha não apaga o último sucesso');
  assert.equal(st.budgetDownloadLastError, 'servidor fora');
  assert.ok(Date.now() - new Date(st.budgetDownloadLastErrorAt).getTime() < 10_000);
});

test('prévia e aplicar dizem qual prestação teve a projeção do extrato antigo descartada', async () => {
  const incoming = BANCO();
  const last = incoming.prestacoes.at(-1);
  const stored = BANCO();
  Object.assign(stored.prestacoes.at(-1), { pagamento: '2026-10-01', juros: null, amortizacao: null,
    amortizacaoJuros: last.amortizacaoJuros + 50, prestacao: last.prestacao + 50 });
  stored.contrato.extratoEm = '2026-10-16';
  const store = tmpStore(stored);
  const { svc, calls } = make({ store, extract: async () => incoming,
    readLedger: () => ({ ledgerAtDate: -208900000, entriesAfter: 0 }),
    runWorker: async () => ({ ok: true, ledgerAfter: null }) });

  const preview = await svc.preview('c1', PDF);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.plan.discarded, ['2026-10-01']);
  const applied = await svc.apply('c1', incoming);
  assert.equal(applied.status, 200);
  assert.deepEqual(applied.body.plan.discarded, ['2026-10-01']);
  assert.equal(calls.reload, 0);
  assert.deepEqual(store.read().contas.c1, stored);
});
