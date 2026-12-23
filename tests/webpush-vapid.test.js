'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const crypto   = require('crypto');

const {
  generateVapidKeys, buildVapidToken, buildVapidHeaders, isValidSubject,
  TOKEN_TTL_SEC, _privateKeyObject,
} = require('../integrations/webpush/vapid.js');

const KEYS     = generateVapidKeys();
const SUBJECT  = 'mailto:pessoa@example.com';
const ENDPOINT = 'https://web.push.apple.com/QK9sT2Lm/abc?token=xyz';
const VAPID    = { ...KEYS, subject: SUBJECT };

/** @param {string} jwt @param {number} part */
const decodePart = (jwt, part) =>
  JSON.parse(Buffer.from(jwt.split('.')[part], 'base64url').toString('utf8'));

// ─── GERAÇÃO DE CHAVES ───────────────────────────────────────────────────────

test('generateVapidKeys: pública é ponto P-256 não-comprimido de 65 bytes', () => {
  const pub = Buffer.from(KEYS.publicKey, 'base64url');
  assert.equal(pub.length, 65);
  assert.equal(pub[0], 0x04);
});

test('generateVapidKeys: privada é o escalar de 32 bytes', () => {
  assert.equal(Buffer.from(KEYS.privateKey, 'base64url').length, 32);
});

test('generateVapidKeys: pares sucessivos são distintos', () => {
  assert.notEqual(generateVapidKeys().publicKey, generateVapidKeys().publicKey);
});

test('a privada reconstruída corresponde à pública do par', () => {
  // Se a montagem do JWK trocasse x e y, isto passaria a divergir — e o sintoma
  // em produção seria só um 403 do push service.
  const derived = crypto.createPublicKey(_privateKeyObject(KEYS.publicKey, KEYS.privateKey))
    .export({ format: 'jwk' });
  const pub = Buffer.from(KEYS.publicKey, 'base64url');

  assert.equal(derived.x, pub.subarray(1, 33).toString('base64url'));
  assert.equal(derived.y, pub.subarray(33, 65).toString('base64url'));
});

// ─── JWT ─────────────────────────────────────────────────────────────────────

test('buildVapidToken: header declara ES256', () => {
  assert.deepEqual(decodePart(buildVapidToken(ENDPOINT, VAPID), 0), { typ: 'JWT', alg: 'ES256' });
});

test('buildVapidToken: aud é a ORIGEM do endpoint, sem path nem query', () => {
  // Mandar a URL completa faz o push service rejeitar o token.
  assert.equal(decodePart(buildVapidToken(ENDPOINT, VAPID), 1).aud, 'https://web.push.apple.com');
});

test('buildVapidToken: sub é o subject configurado', () => {
  assert.equal(decodePart(buildVapidToken(ENDPOINT, VAPID), 1).sub, SUBJECT);
});

test('buildVapidToken: exp fica exatamente TOKEN_TTL_SEC à frente', () => {
  const now = 1_700_000_000_000;
  const { exp } = decodePart(buildVapidToken(ENDPOINT, { ...VAPID, now }), 1);
  assert.equal(exp, Math.floor(now / 1000) + TOKEN_TTL_SEC);
});

test('buildVapidToken: exp respeita o teto de 24h da spec', () => {
  assert.ok(TOKEN_TTL_SEC <= 24 * 60 * 60);
});

test('buildVapidToken: assinatura tem 64 bytes crus (P1363), não DER', () => {
  // DER varia de tamanho e começa em 0x30. O push service rejeita.
  const sig = Buffer.from(buildVapidToken(ENDPOINT, VAPID).split('.')[2], 'base64url');
  assert.equal(sig.length, 64);
});

test('buildVapidToken: a assinatura verifica contra a chave pública do par', () => {
  const jwt = buildVapidToken(ENDPOINT, VAPID);
  const [header, claims, signature] = jwt.split('.');

  const pub = Buffer.from(KEYS.publicKey, 'base64url');
  const publicKey = crypto.createPublicKey({
    format: 'jwk',
    key: {
      kty: 'EC', crv: 'P-256',
      x: pub.subarray(1, 33).toString('base64url'),
      y: pub.subarray(33, 65).toString('base64url'),
    },
  });

  assert.ok(crypto.verify(
    'sha256',
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  ));
});

test('buildVapidToken: token de outro endpoint não serve (aud muda)', () => {
  const a = decodePart(buildVapidToken(ENDPOINT, VAPID), 1);
  const b = decodePart(buildVapidToken('https://fcm.googleapis.com/fcm/send/xyz', VAPID), 1);
  assert.notEqual(a.aud, b.aud);
});

test('chave pública malformada falha com instrução de como gerar outra', () => {
  assert.throws(
    () => buildVapidToken(ENDPOINT, { ...VAPID, publicKey: Buffer.alloc(64).toString('base64url') }),
    /--generate-vapid/,
  );
});

// ─── HEADERS ─────────────────────────────────────────────────────────────────

test('buildVapidHeaders: forma "vapid t=<jwt>, k=<pubkey>" da RFC 8292', () => {
  const { Authorization } = buildVapidHeaders(ENDPOINT, VAPID);
  const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(Authorization);

  assert.ok(m, `formato inesperado: ${Authorization}`);
  assert.equal(m[2], KEYS.publicKey);
});

// ─── SUBJECT ─────────────────────────────────────────────────────────────────

test('isValidSubject: aceita mailto e https', () => {
  assert.ok(isValidSubject('mailto:pessoa@example.com'));
  assert.ok(isValidSubject('https://actualpl.us'));
});

test('isValidSubject: recusa o que a Apple recusaria com 403 mudo', () => {
  for (const bad of ['', 'pessoa@example.com', 'http://actualpl.us', 'mailto:semarroba', 'actualpl.us'])
    assert.equal(isValidSubject(bad), false, `deveria recusar: ${JSON.stringify(bad)}`);
});
