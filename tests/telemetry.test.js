'use strict';
// @ts-check
require('./_setup');

/**
 * Telemetria do app (daemon/telemetry.js + web/lib/telemetry.js + o cartão
 * Desempenho do Sobre): histograma, allowlist do lote do aparelho, guarda de 7
 * dias e as rotas HTTP.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../daemon/telemetry.js');
const webTelemetry = require('../web/lib/telemetry.js');
const SobreModel = require('../web/sobre-model.js');
const { startTestServer, req } = require('./_http-helpers.js');
const { spawn } = require('node:child_process');

/** @param {number[]} samples */
function hist(samples) {
  const h = T.emptyHist();
  for (const ms of samples) T.addSample(h, ms);
  return h;
}

/** Lote válido mínimo, como o aparelho manda. */
function batch(overrides = {}) {
  return {
    device: 'iphone',
    client: {
      '/api/dashboard': {
        total: hist([300, 320]), net: hist([250, 260]), newConn: 1, reused: 1, protocols: { h2: 2 },
      },
    },
    cache: { '/api/dashboard': { hit: 3, miss: 1 } },
    paint: { '/dashboard': { cache: hist([20]), net: hist([900]) } },
    reach: { outages: 1, outageMs: 120000, maxOutageMs: 120000 },
    probe: { newConn: 1, reused: 3, connect: hist([520]) },
    ...overrides,
  };
}

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-'));
  return path.join(dir, 'telemetry.json');
}

const dbPathOf = filePath => `${filePath}.sqlite`;

// ─── HISTOGRAMA E CHAVES ─────────────────────────────────────────────────────

test('percentil interpola dentro da faixa e nunca passa do máximo', () => {
  assert.equal(T.percentile(T.emptyHist(), 0.5), null);
  const h = hist([240, 250, 260, 270]);
  const p50 = /** @type {number} */ (T.percentile(h, 0.5));
  assert.ok(p50 > 200 && p50 <= 270, `p50 ${p50}`);
  assert.equal(T.percentile(hist([9000]), 0.95), 9000, 'faixa aberta usa o máximo');
  assert.ok(/** @type {number} */ (T.percentile(hist([10, 10, 10, 4000]), 0.5)) <= 25);
});

test('rota: só o mês e o recorte conhecido do Horizonte distinguem a chave', () => {
  const key = (path, query = '') => T.routeKey(path, new URLSearchParams(query), '2026-10');
  assert.equal(key('/api/dashboard', 'month=2026-10'), '/api/dashboard');
  assert.equal(key('/api/dashboard', 'month=2026-09'), '/api/dashboard · outro mês');
  assert.equal(key('/api/forecast'), '/api/forecast');
  assert.equal(key('/api/horizonte'), '/api/horizonte');
  assert.equal(key('/api/horizonte', 'recorte=evolucao'), '/api/horizonte?recorte=evolucao');
  assert.equal(key('/api/horizonte', 'recorte=seguranca'), '/api/horizonte?recorte=seguranca');
  assert.equal(key('/api/horizonte', 'recorte=segredo'), '/api/horizonte');
  assert.equal(key('/api/dashboard', 'recorte=evolucao'), '/api/dashboard');
});

test('aparelho monta a mesma chave que o servidor', t => {
  const g = /** @type {any} */ (globalThis);
  g.location = { origin: 'http://app.test' };
  g.todayMonth = () => '2026-10';
  t.after(() => { delete g.location; delete g.todayMonth; });
  for (const url of ['/api/horizonte', '/api/horizonte?recorte=evolucao',
    '/api/horizonte?recorte=seguranca', '/api/horizonte?recorte=segredo',
    '/api/dashboard?recorte=evolucao', '/api/dashboard?month=2026-09']) {
    const u = new URL(url, g.location.origin);
    assert.equal(webTelemetry.telemetryRoute(url),
      T.routeKey(u.pathname, u.searchParams, '2026-10'), url);
  }
});

test('lote aceita a chave do recorte conhecido e recusa outra query', () => {
  const com = key => batch({ cache: { [key]: { hit: 1, miss: 0 } } });
  for (const key of ['/api/horizonte?recorte=evolucao', '/api/horizonte?recorte=seguranca']) {
    assert.ok(T.parseBatch(com(key)).cache[key], key);
  }
  for (const key of ['/api/horizonte?recorte=segredo', '/api/dashboard?recorte=evolucao',
    '/api/horizonte?recorte=evolucao&x=1']) {
    assert.throws(() => T.parseBatch(com(key)), TypeError, key);
  }
});

test('Desempenho: o recorte do Horizonte tem linha com rótulo próprio', () => {
  const M = SobreModel.createForLocale(require('../lib/i18n.js').createLocaleContext('pt-BR'));
  assert.equal(M.routeLabel('/api/horizonte?recorte=evolucao'), 'Plano · evolução');
  assert.equal(M.routeLabel('/api/horizonte?recorte=seguranca'), 'Dashboard · segurança');
});

test('sonda, logs, polls e a própria telemetria não são medidos', () => {
  for (const p of ['/api/health', '/api/logs', '/api/telemetry', '/api/trigger-status']) {
    assert.equal(T.isTimed('GET', p), false, p);
  }
  assert.equal(T.isTimed('GET', '/api/dashboard'), true);
  assert.equal(T.isTimed('POST', '/api/dashboard'), false);
  assert.equal(T.isTimed('GET', '/dashboard'), false);
});

test('aparelho e servidor usam as mesmas faixas e as mesmas rotas fora da medida', () => {
  assert.deepEqual(webTelemetry.TELEMETRY_BUCKETS_MS, T.BUCKETS_MS);
  for (const p of webTelemetry.TELEMETRY_UNTIMED) assert.equal(T.isTimed('GET', p), false, p);
});

// ─── ALLOWLIST ───────────────────────────────────────────────────────────────

test('lote válido passa inteiro', () => {
  const parsed = T.parseBatch(batch());
  assert.equal(parsed.device, 'iphone');
  assert.equal(parsed.client['/api/dashboard'].total.n, 2);
});

test('qualquer coisa fora da allowlist é rejeitada', () => {
  const casos = {
    'campo a mais no lote': batch({ nota: 'x' }),
    'aparelho desconhecido': batch({ device: 'android' }),
    'rota com query': batch({ cache: { '/api/dashboard?month=2026-09': { hit: 1, miss: 0 } } }),
    'rota fora de /api': batch({ cache: { '/dashboard': { hit: 1, miss: 0 } } }),
    'texto livre na rota': batch({ cache: { '/api/Mercado Pago': { hit: 1, miss: 0 } } }),
    'campo a mais na rota': batch({ client: { '/api/x': {
      total: hist([1]), net: hist([1]), newConn: 0, reused: 1, protocols: {}, descricao: 'Padaria',
    } } }),
    'contagem negativa': batch({ cache: { '/api/x': { hit: -1, miss: 0 } } }),
    'contagem fracionária': batch({ cache: { '/api/x': { hit: 1.5, miss: 0 } } }),
    'histograma que não fecha': batch({ paint: { '/dashboard': {
      cache: { ...hist([20]), n: 5 }, net: hist([1]),
    } } }),
    'faixas a menos': batch({ paint: { '/dashboard': {
      cache: { ...hist([20]), hist: [1] }, net: hist([1]),
    } } }),
    'protocolos demais': batch({ client: { '/api/x': {
      total: hist([1]), net: hist([1]), newConn: 0, reused: 1,
      protocols: { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1 },
    } } }),
    'alcance com texto': batch({ reach: { outages: 1, outageMs: 1, maxOutageMs: 1, onde: 'casa' } }),
    'sonda com campo a mais': batch({ probe: {
      newConn: 1, reused: 0, connect: hist([520]), rede: 'Wi-Fi de casa',
    } }),
    'sonda com contagem negativa': batch({ probe: { newConn: -1, reused: 0, connect: hist([]) } }),
    'sonda cujo handshake não fecha com as novas': batch({ probe: {
      newConn: 2, reused: 0, connect: hist([520]),
    } }),
    'não é objeto': [],
  };
  for (const [nome, corpo] of Object.entries(casos)) {
    assert.throws(() => T.parseBatch(corpo), TypeError, nome);
  }
});

test('lote sem sonda (JS anterior no cache do aparelho) continua aceito', () => {
  const { probe, ...semSonda } = batch();
  assert.ok(probe);
  const parsed = T.parseBatch(semSonda);
  assert.deepEqual(parsed.probe, { newConn: 0, reused: 0, connect: T.emptyHist() });
});

// ─── STORE ───────────────────────────────────────────────────────────────────

test('grava só números, em 0600, e resume servidor e aparelho', () => {
  const filePath = tmpFile();
  const t = T.createTelemetry({ filePath, today: () => '2026-10-01' });
  t.recordServer('/api/dashboard', 160, 50_000);
  t.recordServer('/api/dashboard', 170, 52_000);
  t.ingest(batch());
  t.flush();
  assert.equal(fs.statSync(dbPathOf(filePath)).mode & 0o777, 0o600);
  const raw = fs.readFileSync(dbPathOf(filePath)).toString('latin1');
  assert.doesNotMatch(raw, /month=|Padaria|R\$/);

  const s = T.createTelemetry({ filePath, today: () => '2026-10-01' }).summary();
  assert.deepEqual(s.days, ['2026-10-01']);
  assert.equal(s.server[0].route, '/api/dashboard');
  assert.equal(s.server[0].n, 2);
  assert.equal(s.server[0].avgBytes, 51_000);
  const dev = s.devices.iphone;
  assert.equal(dev.batches, 1);
  assert.equal(dev.routes[0].cacheHitPct, 75);
  assert.equal(dev.newConnPct, 50);
  assert.deepEqual(dev.protocols, { h2: 2 });
  assert.equal(dev.reach.outages, 1);
  assert.equal(dev.paint.net.n, 1);
  assert.equal(dev.probe.n, 4);
  assert.equal(dev.probe.newConnPct, 25);
  assert.equal(dev.probe.connect.n, 1);
});

test('dia gravado antes da sonda soma com lote que a traz', () => {
  const filePath = tmpFile();
  const { probe, device, ...semSonda } = batch();
  assert.ok(probe && device);
  const doc = { schemaVersion: 1, days: { '2026-10-01': {
    server: {}, devices: { iphone: { batches: 1, ...semSonda } },
  } } };
  fs.writeFileSync(filePath, JSON.stringify(doc), { mode: 0o600 });
  const antes = T.createTelemetry({ filePath, today: () => '2026-10-01' });
  assert.equal(antes.summary().devices.iphone.probe.n, 0, 'sem sonda gravada, resumo vazio');
  antes.ingest(batch());
  const dev = antes.summary().devices.iphone;
  assert.equal(dev.batches, 2);
  assert.equal(dev.probe.n, 4);
});

test('lotes do mesmo dia e de dias diferentes somam; guarda só 7 dias', () => {
  const filePath = tmpFile();
  let hoje = '2026-09-20';
  const t = T.createTelemetry({ filePath, today: () => hoje });
  for (let d = 20; d <= 30; d++) {
    hoje = `2026-09-${d}`;
    t.ingest(batch());
    t.ingest(batch());
  }
  t.flush();
  const s = T.createTelemetry({ filePath }).summary();
  assert.equal(s.days.length, T.RETENTION_DAYS);
  assert.equal(s.days[0], '2026-09-24');
  assert.equal(s.devices.iphone.batches, 2 * T.RETENTION_DAYS);
  assert.equal(s.devices.iphone.reach.outages, 2 * T.RETENTION_DAYS);
});

test('arquivo ilegível avisa e recomeça vazio, sem derrubar', () => {
  const filePath = tmpFile();
  fs.writeFileSync(filePath, '{"lixo":', { mode: 0o600 });
  /** @type {string[]} */
  const avisos = [];
  const t = T.createTelemetry({ filePath, onWarning: m => avisos.push(m) });
  assert.deepEqual(t.summary().server, []);
  assert.equal(avisos.length, 1);
});

test('JSON legado entra uma vez; depois o banco manda', () => {
  const filePath = tmpFile();
  const h = T.emptyHist();
  T.addSample(h, 120);
  const doc = { schemaVersion: 1, days: { '2026-10-01': {
    server: { '/api/legado': { ...h, bytes: 42 } }, devices: {},
  } } };
  fs.writeFileSync(filePath, JSON.stringify(doc), { mode: 0o600 });
  const t = T.createTelemetry({ filePath, today: () => '2026-10-01' });
  assert.equal(t.summary().server[0].route, '/api/legado');
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, days: {} }), { mode: 0o600 });
  const outra = T.createTelemetry({ filePath, today: () => '2026-10-01' });
  assert.equal(outra.summary().server[0].n, 1, 'o JSON antigo não volta por cima');
});

test('dois processos somam amostras no mesmo banco', async () => {
  const filePath = tmpFile();
  const root = path.resolve(__dirname, '..');
  const script = `
    const T = require(process.argv[1] + '/daemon/telemetry.js');
    const t = T.createTelemetry({ filePath: process.argv[2], today: () => '2026-10-01' });
    for (let i = 0; i < 20; i++) t.recordServer('/api/soma', 10, 1);
    t.flush();
  `;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script, root, filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', chunk => { err += String(chunk); });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve(undefined) : reject(new Error(err)));
  });
  await Promise.all([run(), run()]);
  const s = T.createTelemetry({ filePath, today: () => '2026-10-01' }).summary();
  const rota = s.server.find(item => item.route === '/api/soma');
  assert.ok(rota);
  assert.equal(rota.n, 40);
  assert.equal(rota.avgMs, 10);
});

test('durações fracionárias gravam sem desfazer as outras medições', () => {
  const filePath = tmpFile();
  const avisos = [];
  const t = T.createTelemetry({
    filePath, today: () => '2026-10-01', onWarning: m => avisos.push(m),
  });
  t.recordServer('/api/dashboard', 160, 10);
  t.ingest(batch({ reach: { outages: 1, outageMs: 12.5, maxOutageMs: 12.5 } }));
  t.flush();
  assert.deepEqual(avisos, []);
  const s = T.createTelemetry({ filePath, today: () => '2026-10-01' }).summary();
  assert.equal(s.server[0].n, 1, 'a medição do servidor não foi desfeita');
  assert.equal(s.devices.iphone.reach.outageMs, 12.5);
  assert.equal(s.devices.iphone.reach.maxOutageMs, 12.5);
});

test('duas instâncias guardam o maior tempo fora de alcance, não a soma', () => {
  const filePath = tmpFile();
  const primeira = T.createTelemetry({ filePath, today: () => '2026-10-01' });
  const segunda = T.createTelemetry({ filePath, today: () => '2026-10-01' });
  primeira.ingest(batch({ reach: { outages: 1, outageMs: 100, maxOutageMs: 100 } }));
  segunda.ingest(batch({ reach: { outages: 1, outageMs: 200, maxOutageMs: 200 } }));
  primeira.flush();
  segunda.flush();
  const s = T.createTelemetry({ filePath, today: () => '2026-10-01' }).summary();
  assert.equal(s.devices.iphone.reach.maxOutageMs, 200);
});

// ─── CARTÃO DESEMPENHO (sobre-model) ─────────────────────────────────────────

test('Desempenho: linhas por tela com servidor, aparelho e cache; fatos do aparelho', () => {
  const filePath = tmpFile();
  const t = T.createTelemetry({ filePath, today: () => '2026-10-01' });
  t.recordServer('/api/dashboard', 160, 1);
  t.recordServer('/api/forecast', 260, 1);
  t.ingest(batch());
  const v = SobreModel.performanceView(t.summary(), 'iphone');
  assert.equal(v.hasData, true);
  assert.equal(v.period, 'de hoje');
  assert.equal(v.deviceLabel, 'iPhone');
  assert.equal(v.rows[0].label, 'Dashboard', 'a tela mais usada no aparelho vem primeiro');
  assert.equal(v.rows[0].cache, '75%');
  const projecao = v.rows.find(r => r.label === 'Projeção');
  assert.ok(projecao);
  assert.equal(projecao.device, '—', 'o aparelho não abriu a Projeção');
  const alcance = v.facts.find(f => f.label === 'Servidor fora de alcance');
  assert.equal(alcance?.value, '1 vez · 2 min no total · maior 2 min');
  const sonda = v.facts.find(f => f.label === 'Sonda com conexão nova');
  assert.match(String(sonda?.value), /^25% de 4 · TCP \+ TLS \d+ ms$/);

  const outro = SobreModel.performanceView(t.summary(), 'desktop');
  assert.deepEqual(outro.facts, [], 'computador sem lote não herda os fatos do iPhone');
  assert.equal(SobreModel.performanceView({ days: [], server: [], devices: {} }, 'iphone').hasData, false);
});

test('Desempenho: rótulos de rota', () => {
  assert.equal(SobreModel.routeLabel('/api/transacoes · outro mês'), 'Transações (outros meses)');
  assert.equal(SobreModel.routeLabel('/api/page/insights'), 'Estrutura · insights');
  assert.equal(SobreModel.routeLabel('/api/desconhecida'), '/api/desconhecida');
  assert.equal(SobreModel.protocolLine({ h2: 3, h3: 1 }), 'h2 75% · h3 25%');
  assert.equal(SobreModel.reachLine({ outages: 0, outageMs: 0, maxOutageMs: 0 }), 'nenhuma vez');
  assert.equal(SobreModel.probeLine(undefined), '—', 'resumo de servidor anterior à sonda');
  assert.equal(SobreModel.probeLine({ n: 0, newConnPct: null, connect: { p50Ms: null } }), '—');
  assert.equal(SobreModel.probeLine({ n: 5, newConnPct: 0, connect: { p50Ms: null } }), '0% de 5',
    'nenhuma conexão nova: sem tempo de handshake');
});

// ─── HTTP ────────────────────────────────────────────────────────────────────

test('POST e GET /api/telemetry: sessão, allowlist, tamanho e resumo', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const json = { 'content-type': 'application/json' };
    const semSessao = await req(port, '/api/telemetry', {
      method: 'POST', headers: json, body: JSON.stringify(batch()),
    });
    assert.equal(semSessao.status, 401);

    const cookie = makeSessionCookie(createSession());
    const post = (/** @type {string} */ body) => req(port, '/api/telemetry', {
      method: 'POST', headers: { ...json, cookie }, body,
    });
    assert.equal((await post('{')).status, 400, 'JSON malformado');
    assert.equal((await post(JSON.stringify(batch({ nota: 'x' })))).status, 400, 'fora da allowlist');
    assert.equal((await post(JSON.stringify({ x: 'y'.repeat(300 * 1024) }))).status, 413, 'grande demais');
    assert.equal((await post(JSON.stringify(batch()))).status, 200);

    const r = await req(port, '/api/telemetry', { headers: { cookie } });
    assert.equal(r.status, 200);
    const s = JSON.parse(r.body);
    assert.equal(s.ok, true);
    assert.equal(s.retentionDays, 7);
    assert.ok(s.devices.iphone.batches >= 1);
  } finally { await stop(); }
});

test('rota de dados manda Server-Timing; a sonda de alcance não', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const dados = await req(port, '/api/month-range', { headers: { cookie } });
    assert.match(String(dados.headers['server-timing']), /^app;dur=\d+(\.\d)?$/);
    const health = await req(port, '/api/health');
    assert.equal(health.headers['server-timing'], undefined);
  } finally { await stop(); }
});

test('rota de dados grava na telemetria os bytes que mandou', async () => {
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  const { port, stop } = await startTestServer();
  try {
    const cookie = makeSessionCookie(createSession());
    const dados = await req(port, '/api/push/config', { headers: { cookie } });
    assert.equal(dados.status, 200);
    const enviados = Number(dados.headers['content-length']);
    assert.ok(enviados > 0);
    const resumo = JSON.parse((await req(port, '/api/telemetry', { headers: { cookie } })).body);
    const rota = resumo.server.find((/** @type {any} */ r) => r.route === '/api/push/config');
    assert.ok(rota, 'a rota entrou na telemetria');
    assert.equal(rota.avgBytes, enviados);
  } finally { await stop(); }
});
