'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const crypto   = require('crypto');

const {
  encryptPayload, _encrypt, _deriveKeys, fromBase64Url, MAX_PLAINTEXT,
} = require('../integrations/webpush/crypto.js');

// ─── VETOR DA RFC 8291 §5 ────────────────────────────────────────────────────
// "Push Message Encryption Example". Escrever a cifra na mão só é defensável
// porque este vetor existe: com chaves, salt e chave efêmera fixos, o corpo
// cifrado é determinístico e conferido byte a byte contra o valor publicado.
// Se esta asserção falhar, nada mais no módulo importa.

const RFC = {
  plaintext:  'When I grow up, I want to be a watermelon',
  salt:       'DGv6ra1nlYgDCS1FRnbzlw',
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  uaPublic:   'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate:  'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  asPublic:   'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate:  'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  cek:        'oIhVW04MRdy2XN9CiKLxTg',
  nonce:      '4h_95klXJ5E_qnoN',
  body:       'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLoc' +
              'InmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLV' +
              'WGNWQexSgSxsj_Qulcy4a-fN',
};

/** Par ECDH do servidor de aplicação com a chave privada fixa do vetor. */
function rfcServerKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(fromBase64Url(RFC.asPrivate));
  return ecdh;
}

test('RFC 8291 §5: a chave privada do vetor deriva a chave pública do vetor', () => {
  // Guarda de sanidade: se isto falhar, o vetor foi transcrito errado e as
  // asserções abaixo estariam medindo o teste, não o código.
  assert.deepEqual(rfcServerKeys().getPublicKey(), fromBase64Url(RFC.asPublic));
});

test('RFC 8291 §5: CEK e nonce derivados batem com o vetor', () => {
  const server     = rfcServerKeys();
  const ecdhSecret = server.computeSecret(fromBase64Url(RFC.uaPublic));

  const { cek, nonce } = _deriveKeys(
    ecdhSecret,
    fromBase64Url(RFC.authSecret),
    fromBase64Url(RFC.salt),
    fromBase64Url(RFC.uaPublic),
    fromBase64Url(RFC.asPublic),
  );

  assert.equal(cek.toString('base64url'),   RFC.cek);
  assert.equal(nonce.toString('base64url'), RFC.nonce);
});

test('RFC 8291 §5: o corpo cifrado bate byte a byte com o vetor', () => {
  const body = _encrypt(
    Buffer.from(RFC.plaintext, 'utf8'),
    fromBase64Url(RFC.uaPublic),
    fromBase64Url(RFC.authSecret),
    fromBase64Url(RFC.salt),
    rfcServerKeys(),
  );

  assert.equal(body.toString('base64url'), RFC.body);
});

test('RFC 8291 §5: o header carrega salt, rs=4096 e a chave pública do servidor', () => {
  const body = fromBase64Url(RFC.body);

  assert.deepEqual(body.subarray(0, 16), fromBase64Url(RFC.salt));
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(body.readUInt8(20), 65);
  assert.deepEqual(body.subarray(21, 86), fromBase64Url(RFC.asPublic));
});

// ─── ROUND-TRIP ──────────────────────────────────────────────────────────────
// O vetor prova que ciframos como a RFC manda. Decifrar com a chave do
// "aparelho" prova que o payload volta íntegro — é o que o service worker faz.

/** Decifra um corpo aes128gcm com a chave privada do receptor. */
function decrypt(body, uaPrivateB64, authSecretB64) {
  const salt     = body.subarray(0, 16);
  const idlen    = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const payload  = body.subarray(21 + idlen);

  const ua = crypto.createECDH('prime256v1');
  ua.setPrivateKey(fromBase64Url(uaPrivateB64));

  const { cek, nonce } = _deriveKeys(
    ua.computeSecret(asPublic),
    fromBase64Url(authSecretB64),
    salt,
    ua.getPublicKey(),
    asPublic,
  );

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(payload.subarray(payload.length - 16));
  const record = Buffer.concat([
    decipher.update(payload.subarray(0, payload.length - 16)),
    decipher.final(),
  ]);

  assert.equal(record[record.length - 1], 0x02, 'delimitador de último registro');
  return record.subarray(0, record.length - 1).toString('utf8');
}

test('round-trip: o aparelho decifra o que encryptPayload produziu', () => {
  const json = JSON.stringify({ title: '3 novas transações', body: 'Uber R$ 32,90' });
  const body = encryptPayload(json, RFC.uaPublic, RFC.authSecret);

  assert.equal(decrypt(body, RFC.uaPrivate, RFC.authSecret), json);
});

test('round-trip: acentos e emoji sobrevivem (o corpo é UTF-8, não ASCII)', () => {
  const json = JSON.stringify({ title: '💰 Transação nova', body: 'Padaria São João · R$ 18,50' });
  const body = encryptPayload(json, RFC.uaPublic, RFC.authSecret);

  assert.equal(decrypt(body, RFC.uaPrivate, RFC.authSecret), json);
});

test('cada chamada sorteia salt e chave efêmera — dois corpos nunca coincidem', () => {
  // Reuso de salt/par efêmero vazaria plaintext entre mensagens. Os primeiros
  // 86 bytes (salt + header + chave pública do servidor) têm que divergir.
  const a = encryptPayload('mesma coisa', RFC.uaPublic, RFC.authSecret);
  const b = encryptPayload('mesma coisa', RFC.uaPublic, RFC.authSecret);

  assert.notDeepEqual(a.subarray(0, 86), b.subarray(0, 86));
  assert.notDeepEqual(a, b);
});

// ─── LIMITES E ERROS ─────────────────────────────────────────────────────────

test('payload no teto exato ainda cifra', () => {
  const body = encryptPayload('a'.repeat(MAX_PLAINTEXT), RFC.uaPublic, RFC.authSecret);
  assert.equal(decrypt(body, RFC.uaPrivate, RFC.authSecret).length, MAX_PLAINTEXT);
});

test('payload acima do teto falha com mensagem que diz o tamanho e o limite', () => {
  assert.throws(
    () => encryptPayload('a'.repeat(MAX_PLAINTEXT + 1), RFC.uaPublic, RFC.authSecret),
    /4080 bytes.*teto é 4079/s,
  );
});

test('chave p256dh de tamanho errado falha antes de cifrar', () => {
  assert.throws(
    () => encryptPayload('oi', Buffer.alloc(32).toString('base64url'), RFC.authSecret),
    /32 bytes.*esperado 65/s,
  );
});
