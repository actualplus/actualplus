'use strict';
require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const path   = require('path');
const tls    = require('tls');
const net    = require('net');

const {
  probeConnectivity, formatProbes, _probe, _actualTargetFromConfig,
} = require('../lib/netcheck.js');

// Endereço TEST-NET-3 (RFC 5737): reservado para documentação, nunca roteado.
// Um probe contra ele nunca completa handshake — é o "offline" determinístico
// destes testes, sem depender do estado da rede da máquina.
const BLACKHOLE = { name: 'blackhole', host: '203.0.113.1', port: 443 };
const FAST = 400;

// Cert self-signed CN=localhost (SAN localhost e 127.0.0.1), válido até 2126.
// Serve aos dois lados do gate de certificado: aceito quando o alvo confia nele
// por `ca` — a verificação continua ligada — e recusado sem essa confiança (é
// exatamente o que um portal cativo apresenta).
const KEY = fs.readFileSync(path.join(__dirname, 'fixtures', 'netcheck-key.pem'));
const CERT = fs.readFileSync(path.join(__dirname, 'fixtures', 'netcheck-cert.pem'));

function listen(server) {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function withTlsServer(fn) {
  const server = tls.createServer({ key: KEY, cert: CERT }, socket => socket.end());
  const port = await listen(server);
  try { return await fn(port); }
  finally { server.close(); }
}

async function withTcpServer(fn) {
  const server = net.createServer(socket => socket.end());
  const port = await listen(server);
  try { return await fn(port); }
  finally { server.close(); }
}

// ─── _probe ──────────────────────────────────────────────────────────────────

test('_probe: host inalcançável → ok:false dentro do timeout', async () => {
  const t0 = Date.now();
  const r  = await _probe(BLACKHOLE, FAST);
  assert.equal(r.ok, false);
  assert.equal(r.name, 'blackhole');
  assert.ok(r.error, 'deveria registrar a causa');
  assert.ok(Date.now() - t0 < FAST * 4, 'não pode passar muito do timeout pedido');
});

test('_probe: porta fechada → ok:false', async () => {
  // Sobe e derruba um servidor só para obter uma porta livre garantida.
  const port = await withTcpServer(async p => p);
  const r = await _probe({ name: 'fechada', host: '127.0.0.1', port }, FAST);
  assert.equal(r.ok, false);
});

test('_probe: handshake TLS completo → ok:true', async () => {
  await withTlsServer(async port => {
    const r = await _probe(
      { name: 'local', host: '127.0.0.1', port, ca: CERT },
      2000,
    );
    assert.equal(r.ok, true);
    assert.equal(typeof r.ms, 'number');
  });
});

// O caso do portal cativo: alguém termina a conexão e apresenta um cert que não
// valida. Sem esta asserção, o probe "funciona" atrás de um portal e o daemon
// segue achando que tem internet.
test('_probe: cert que não valida NÃO conta como online', async () => {
  await withTlsServer(async port => {
    const r = await _probe({ name: 'portal', host: '127.0.0.1', port }, 2000);
    assert.equal(r.ok, false);
    assert.match(String(r.error), /SELF_SIGNED|CERT|ALT_NAME|IP/i);
  });
});

test('_probe: alvo tls:false usa TCP puro (AB_SERVER_URL em http)', async () => {
  await withTcpServer(async port => {
    const r = await _probe({ name: 'ab-http', host: '127.0.0.1', port, tls: false }, 2000);
    assert.equal(r.ok, true);
  });
});

// ─── probeConnectivity ───────────────────────────────────────────────────────

test('probeConnectivity: todos os alvos públicos falhos → internet:false', async () => {
  const r = await probeConnectivity({
    timeoutMs:       FAST,
    internetTargets: [BLACKHOLE, { ...BLACKHOLE, name: 'blackhole2' }],
    actualTarget:    null,
  });
  assert.equal(r.internet, false);
  assert.equal(r.probes.length, 2);
});

// Viés deliberado: falso offline pula um tick que teria funcionado, então a
// queda de UM fornecedor não pode derrubar o veredito.
test('probeConnectivity: um alvo público de pé → internet:true', async () => {
  await withTlsServer(async port => {
    const r = await probeConnectivity({
      timeoutMs:       FAST,
      internetTargets: [
        BLACKHOLE,
        { name: 'ok', host: '127.0.0.1', port, ca: CERT },
      ],
      actualTarget: null,
    });
    assert.equal(r.internet, true);
  });
});

// O servidor do Actual pode estar na LAN e responder com a WAN fora do ar —
// alcançá-lo não é prova de internet, por isso o veredito é separado.
test('probeConnectivity: Actual alcançável não vira internet:true', async () => {
  await withTlsServer(async port => {
    const r = await probeConnectivity({
      timeoutMs:       FAST,
      internetTargets: [BLACKHOLE],
      actualTarget:    { name: 'actual', host: '127.0.0.1', port, ca: CERT },
    });
    assert.equal(r.internet, false);
    assert.equal(r.actualServer, true);
  });
});

test('probeConnectivity: internet de pé com Actual fora → actualServer:false', async () => {
  await withTlsServer(async port => {
    const r = await probeConnectivity({
      timeoutMs:       FAST,
      internetTargets: [{ name: 'ok', host: '127.0.0.1', port, ca: CERT }],
      actualTarget:    { ...BLACKHOLE, name: 'actual' },
    });
    assert.equal(r.internet, true);
    assert.equal(r.actualServer, false);
  });
});

// Fail-open: URL inválida não pode travar o bankSync aqui — que ele tente e
// falhe por conta própria, com a mensagem de erro real.
test('probeConnectivity: sem alvo do Actual → actualServer:true', async () => {
  const r = await probeConnectivity({
    timeoutMs:       FAST,
    internetTargets: [BLACKHOLE],
    actualTarget:    null,
  });
  assert.equal(r.actualServer, true);
});

test('_actualTargetFromConfig: deriva host e porta de AB_SERVER_URL', () => {
  const t = _actualTargetFromConfig();
  assert.ok(t, 'config de teste deve produzir um alvo');
  assert.equal(typeof t.host, 'string');
  assert.ok(t.port > 0);
  // Sem exceção para o servidor do Actual: o certificado dele é verificado.
  assert.equal(t.ca, undefined);
  assert.equal(Object.keys(t).some(k => /reject|insecure/i.test(k)), false);
});

test('formatProbes: resume alvo por alvo', () => {
  const s = formatProbes([
    { name: 'pushover', ok: true,  ms: 120 },
    { name: 'pluggy',   ok: false, ms: 4000, error: 'timeout 4000ms' },
  ]);
  assert.match(s, /pushover=ok 120ms/);
  assert.match(s, /pluggy=timeout 4000ms/);
});

// ─── GUARDIÃO: DNS NÃO É ORÁCULO DE CONECTIVIDADE ────────────────────────────
// Cache positivo do systemd-resolved, resolver da LAN respondendo offline e
// sequestro de NXDOMAIN fazem `dns.resolve` dizer "ok" com a WAN caída. O
// veredito tem que vir do handshake. Se alguém "simplificar" este módulo para
// uma consulta DNS, é aqui que o barulho aparece.
test('netcheck não usa o módulo dns', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'netcheck.js'), 'utf8');
  const code = src.replace(/^\/\/.*$/gm, '');
  assert.ok(!/require\(['"]dns/.test(code), 'netcheck.js não pode depender de dns');
  assert.ok(!/dns\.(resolve|lookup)/.test(code), 'netcheck.js não pode resolver nomes como veredito');
});
