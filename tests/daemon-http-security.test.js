'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `http-security-test-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req, login } = require('./_http-helpers.js');
const config = require('../config/config.js');
const {
  ROUTES, _allowedOrigin, _clientIp, createLoginLimiter,
} = require('../daemon/http.js');

/** @param {Record<string, string>} headers @param {string} [method] */
function fakeReq(headers, method = 'POST', remoteAddress = '10.0.0.1') {
  return /** @type {any} */ ({ method, headers, socket: { remoteAddress } });
}

async function withTrustProxy(value, fn) {
  const previous = config.frontend.trustProxy;
  config.frontend.trustProxy = value;
  try { return await fn(); } finally { config.frontend.trustProxy = previous; }
}

// ─── AUTH POR CONSTRUÇÃO ─────────────────────────────────────────────────────

test('toda rota /api/* da tabela exige sessão, exceto health, ping e a captura do aparelho', () => {
  // `POST /api/captura` é a única entrada externa por Bearer (Atalhos do
  // iPhone); ela valida o token no próprio handler e ignora cookie. Nenhuma
  // outra rota /api/* pode abrir por causa disso.
  const abertas = Object.entries(ROUTES)
    .filter(([route, entry]) => route.split(' ')[1].startsWith('/api/') && !entry.auth)
    .map(([route]) => route).sort();
  assert.deepEqual(abertas, ['GET /api/health', 'GET /api/ping', 'POST /api/captura']);
});

test('sem cookie, toda rota /api/* autenticada responde 401 sem executar nada', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const [route, entry] of Object.entries(ROUTES)) {
      const [method, pathname] = route.split(' ');
      if (!pathname.startsWith('/api/') || !entry.auth) continue;
      const r = await req(port, pathname, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
      assert.equal(r.status, 401, route);
    }
  } finally { await stop(); }
});

// ─── LOGOUT ──────────────────────────────────────────────────────────────────

test('POST /logout encerra a sessão, apaga o cookie e pede limpeza do site', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const before = await req(port, '/api/diagnostics', { headers: { Cookie: cookie } });
    assert.equal(before.status, 200);

    const out = await req(port, '/logout', { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(out.status, 303);
    assert.equal(out.headers.location, '/login');
    assert.match(String(out.headers['set-cookie']), /session=;.*Max-Age=0/);
    assert.equal(out.headers['clear-site-data'], '"cache", "storage"');

    const after = await req(port, '/api/diagnostics', { headers: { Cookie: cookie } });
    assert.equal(after.status, 401, 'o mesmo cookie não vale mais');
  } finally { await stop(); }
});

test('POST /api/sessions/revoke-all derruba as sessões de todos os aparelhos', async () => {
  const { port, stop } = await startTestServer();
  try {
    const iphone = await login(port);
    const desktop = await login(port);
    const r = await req(port, '/api/sessions/revoke-all', { method: 'POST', headers: { Cookie: desktop } });
    assert.equal(r.status, 200);
    assert.equal(r.headers['clear-site-data'], '"cache", "storage"');
    for (const cookie of [iphone, desktop]) {
      const check = await req(port, '/api/diagnostics', { headers: { Cookie: cookie } });
      assert.equal(check.status, 401);
    }
  } finally { await stop(); }
});

// ─── CSRF ────────────────────────────────────────────────────────────────────

test('_allowedOrigin: método seguro passa sempre', () => {
  assert.equal(_allowedOrigin(fakeReq({ 'sec-fetch-site': 'cross-site' }, 'GET')), true);
});

test('_allowedOrigin: Sec-Fetch-Site decide quando presente', () => {
  assert.equal(_allowedOrigin(fakeReq({ 'sec-fetch-site': 'same-origin' })), true);
  assert.equal(_allowedOrigin(fakeReq({ 'sec-fetch-site': 'none' })), true);
  assert.equal(_allowedOrigin(fakeReq({ 'sec-fetch-site': 'same-site' })), false, 'subdomínio irmão');
  assert.equal(_allowedOrigin(fakeReq({ 'sec-fetch-site': 'cross-site' })), false);
});

test('_allowedOrigin: sem Sec-Fetch-Site, o Origin tem que ser este host', () => {
  assert.equal(_allowedOrigin(fakeReq({ host: 'a.test:8765' })), true, 'sem Origin: cliente não-browser');
  assert.equal(_allowedOrigin(fakeReq({ host: 'a.test:8765', origin: 'http://a.test:8765' })), true);
  assert.equal(_allowedOrigin(fakeReq({ host: 'a.test:8765', origin: 'https://evil.test' })), false);
  assert.equal(_allowedOrigin(fakeReq({ host: 'a.test:8765', origin: 'null' })), false);
});

test('_allowedOrigin: X-Forwarded-Host só vale com proxy confiável', async () => {
  const headers = { host: 'actualplus:8765', 'x-forwarded-host': 'app.exemplo.com', origin: 'https://app.exemplo.com' };
  await withTrustProxy(false, () => assert.equal(_allowedOrigin(fakeReq(headers)), false));
  await withTrustProxy(true, () => assert.equal(_allowedOrigin(fakeReq(headers)), true));
});

test('POST cross-site é recusado com 403 antes do handler, inclusive o login', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await req(port, '/api/force-sync', {
      method: 'POST', headers: { Cookie: cookie, 'Sec-Fetch-Site': 'same-site' },
    });
    assert.equal(r.status, 403);
    const body = 'password=testpass';
    const l = await req(port, '/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.test',
      },
      body,
    });
    assert.equal(l.status, 403);
    assert.equal(l.headers['set-cookie'], undefined);
  } finally { await stop(); }
});

// ─── PROXY CONFIÁVEL ─────────────────────────────────────────────────────────

test('_clientIp: X-Forwarded-For só com proxy confiável, e o último salto', async () => {
  const r = fakeReq({ 'x-forwarded-for': '6.6.6.6, 192.168.1.20' }, 'POST', '172.18.0.1');
  await withTrustProxy(false, () => assert.equal(_clientIp(r), '172.18.0.1'));
  await withTrustProxy(true, () => assert.equal(_clientIp(r), '192.168.1.20'));
  await withTrustProxy(true, () => assert.equal(_clientIp(fakeReq({}, 'POST', '172.18.0.1')), '172.18.0.1'));
});

test('cookie só ganha Secure por X-Forwarded-Proto com proxy confiável', async () => {
  const { port, stop } = await startTestServer();
  const body = 'password=testpass';
  const post = () => req(port, '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'https' },
    body,
  });
  try {
    await withTrustProxy(false, async () => {
      assert.doesNotMatch(String((await post()).headers['set-cookie']), /Secure/);
    });
    await withTrustProxy(true, async () => {
      assert.match(String((await post()).headers['set-cookie']), /Secure/);
    });
  } finally { await stop(); }
});

// ─── LIMITE DE TENTATIVAS ────────────────────────────────────────────────────

test('teto global: IPs forjados não multiplicam as tentativas', () => {
  const limiter = createLoginLimiter();
  let aceitas = 0;
  for (let i = 0; i < 100; i++) if (limiter.check(`10.9.${i}.1`)) aceitas++;
  assert.equal(aceitas, 30);
});

test('login certo devolve a tentativa ao teto global', () => {
  const limiter = createLoginLimiter();
  for (let i = 0; i < 29; i++) limiter.check(`10.8.${i}.1`);
  assert.equal(limiter.check('10.8.99.1'), true);
  limiter.reset('10.8.99.1');
  assert.equal(limiter.check('10.8.100.1'), true, 'a vaga liberada pelo login certo');
  assert.equal(limiter.check('10.8.101.1'), false);
});

// ─── CORPO DO FORMULÁRIO ─────────────────────────────────────────────────────

test('POST /login com corpo acima do limite não trava o servidor', async () => {
  const { port, stop } = await startTestServer();
  try {
    const big = 'password=' + 'x'.repeat(300 * 1024);
    await req(port, '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: big,
    }).catch(() => null);
    const health = await req(port, '/login');
    assert.equal(health.status, 200, 'o servidor segue respondendo');
  } finally { await stop(); }
});

// ─── CSP ─────────────────────────────────────────────────────────────────────

test('CSP não aceita script inline, e nenhum HTML do app depende disso', async () => {
  const { port, stop } = await startTestServer();
  try {
    const r = await req(port, '/login');
    const csp = String(r.headers['content-security-policy']);
    const scriptSrc = csp.split(';').map(s => s.trim()).find(s => s.startsWith('script-src'));
    assert.equal(scriptSrc, "script-src 'self'");
    for (const diretiva of ["object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"]) {
      assert.ok(csp.includes(diretiva), diretiva);
    }
    assert.doesNotMatch(r.body, /<script>|<script\s+(?!src=)/, 'login.html sem script inline');
  } finally { await stop(); }
  const chrome = require('../daemon/chrome.js');
  const html = chrome.renderChrome({ ...chrome.PAGES.sobre, pageKey: 'sobre', content: chrome.readContent('sobre') });
  assert.doesNotMatch(html, /<script>|<script\s+(?!src=)|\son[a-z]+=/i, 'shell do app sem script inline nem on*=');
});

test('HSTS só em conexão HTTPS', async () => {
  const { port, stop } = await startTestServer();
  try {
    const http = await req(port, '/login');
    assert.equal(http.headers['strict-transport-security'], undefined);
    await withTrustProxy(true, async () => {
      const https = await req(port, '/login', { headers: { 'X-Forwarded-Proto': 'https' } });
      assert.match(String(https.headers['strict-transport-security']), /max-age=\d+/);
    });
  } finally { await stop(); }
});

// ─── ASSETS ESTÁTICOS ────────────────────────────────────────────────────────

test('asset versionado é imutável e vai comprimido; sem versão revalida por ETag', async () => {
  const { port, stop } = await startTestServer();
  const zlib = require('zlib');
  const version = require('../daemon/http.js')._assetToken();
  const original = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'));
  try {
    const versioned = await new Promise((resolve, reject) => {
      require('http').get({ port, path: `/static/app.js?v=${version}`, headers: { 'Accept-Encoding': 'gzip' } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.match(String(versioned.headers['cache-control']), /immutable/);
    assert.equal(versioned.headers['content-encoding'], 'gzip');
    assert.ok(versioned.body.length < original.length / 2, 'comprimido de fato');
    assert.deepEqual(zlib.gunzipSync(versioned.body), original, 'conteúdo íntegro');

    const plain = await req(port, '/static/app.js');
    assert.equal(plain.headers['cache-control'], 'no-cache');
    assert.equal(plain.headers['content-encoding'], undefined, 'sem Accept-Encoding, sem gzip');
    const etag = String(plain.headers.etag);
    assert.match(etag, /^".+"$/);
    const again = await req(port, '/static/app.js', { headers: { 'If-None-Match': etag } });
    assert.equal(again.status, 304);
    assert.equal(again.body, '');

    const stale = await req(port, '/static/app.js?v=0.0.0-velha');
    assert.equal(stale.headers['cache-control'], 'no-cache', 'versão antiga não fica imutável');
    const soVersao = await req(port, `/static/app.js?v=${require('../package.json').version}`);
    assert.equal(soVersao.headers['cache-control'], 'no-cache',
      'a versão sozinha não basta: deploy sem bump reusaria o mesmo token');
  } finally { await stop(); }
});

test('token de assets muda quando o conteúdo muda, mesmo sem bump de versão', () => {
  const { _computeAssetToken } = require('../daemon/http.js');
  /** @type {Array<[string, string]>} */
  const files = [['app.js', 'a'], ['app.css', 'b']];
  const disco = { a: 'console.log(1)', b: 'body{}' };
  const antes = _computeAssetToken('1.0.0', files, f => disco[f]);
  assert.match(antes, /^1\.0\.0-[0-9a-f]{10}$/);
  assert.equal(_computeAssetToken('1.0.0', files, f => disco[f]), antes, 'determinístico');
  disco.a = 'console.log(2)';
  assert.notEqual(_computeAssetToken('1.0.0', files, f => disco[f]), antes, 'conteúdo novo, token novo');
  const semArquivo = _computeAssetToken('1.0.0', files, () => { throw new Error('ENOENT'); });
  assert.match(semArquivo, /^1\.0\.0-[0-9a-f]{10}$/, 'arquivo ausente não derruba o servidor');
});

test('página e diagnóstico expõem o mesmo build; o boot.js recarrega quando ele muda', async () => {
  const { port, stop } = await startTestServer();
  const { writeParameters } = require('./_setup');
  writeParameters();
  try {
    const cookie = await login(port);
    const token = require('../daemon/http.js')._assetToken();
    const page = await req(port, '/sobre', { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(`<meta name="app-build" content="${token}">`));
    assert.ok(page.body.includes(`/static/app.js?v=${token}`));
    const diag = JSON.parse((await req(port, '/api/diagnostics', { headers: { Cookie: cookie } })).body);
    assert.equal(diag.build, token);
  } finally { await stop(); }
  const boot = fs.readFileSync(path.join(__dirname, '..', 'web', 'boot.js'), 'utf8');
  assert.match(boot, /d\.build !== b/);
});
