'use strict';
// @ts-check
// VAPID (RFC 8292): identifica este servidor perante o push service (Apple,
// Google) com um JWT ES256 assinado pela chave privada do par VAPID.
//
// As chaves andam no formato cru que o browser espera, não em PEM: pública é o
// ponto não-comprimido de 65 bytes (o mesmo que vai em `applicationServerKey`),
// privada é o escalar de 32 bytes. A conversão para KeyObject passa por JWK —
// é o que evita montar DER na mão (o `asn1.js` que o pacote `web-push` carrega
// existe só para isso).

const crypto = require('crypto');

// Teto de validade do JWT. A RFC 8292 §2 permite até 24h; a Apple rejeita acima
// de 24h e não documenta folga, então 12h dá margem sem exigir cache de token.
const TOKEN_TTL_SEC = 12 * 60 * 60;

/** @param {Buffer} buf @returns {string} */
const b64u = buf => buf.toString('base64url');

/**
 * A claim `sub` tem que ser `mailto:` ou `https:`. A Apple responde
 * 403 BadJwtToken sem dizer o motivo quando não é — validar na carga da config
 * troca isso por um erro que diz o que fazer.
 * @param {string} subject
 * @returns {boolean}
 */
function isValidSubject(subject) {
  return /^mailto:\S+@\S+\.\S+$/.test(subject) || /^https:\/\/\S+$/.test(subject);
}

/**
 * Gera um par VAPID novo. Saída pronta para colar no .env.
 * @returns {{publicKey: string, privateKey: string}}
 */
function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub  = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  return {
    publicKey: b64u(Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(/** @type {string} */ (pub.x), 'base64url'),
      Buffer.from(/** @type {string} */ (pub.y), 'base64url'),
    ])),
    privateKey: /** @type {string} */ (priv.d),
  };
}

/**
 * Reconstrói a chave privada de assinatura a partir do par cru.
 * @param {string} publicKey  65 bytes base64url
 * @param {string} privateKey 32 bytes base64url
 * @returns {crypto.KeyObject}
 */
function _privateKeyObject(publicKey, privateKey) {
  const pub = Buffer.from(publicKey, 'base64url');
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error(
      'WEBPUSH_VAPID_PUBLIC_KEY inválida: esperado ponto P-256 não-comprimido ' +
      `(65 bytes começando em 0x04), veio ${pub.length} bytes. Gere um par com ` +
      '`node sync.js --generate-vapid`.'
    );
  }
  return crypto.createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
      d: privateKey,
    },
  });
}

/**
 * JWT ES256 para um endpoint. O `aud` é a ORIGEM do endpoint, não a URL
 * inteira — mandar o path junto faz o push service rejeitar.
 * @param {string} endpoint
 * @param {{publicKey: string, privateKey: string, subject: string, now?: number}} vapid
 * @returns {string}
 */
function buildVapidToken(endpoint, { publicKey, privateKey, subject, now = Date.now() }) {
  const header  = { typ: 'JWT', alg: 'ES256' };
  const claims  = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + TOKEN_TTL_SEC,
    sub: subject,
  };
  const signingInput =
    b64u(Buffer.from(JSON.stringify(header))) + '.' + b64u(Buffer.from(JSON.stringify(claims)));

  // `ieee-p1363` produz os 64 bytes crus (r||s) que o JWS exige. O default do
  // Node é DER, que o push service rejeita como assinatura malformada.
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: _privateKeyObject(publicKey, privateKey),
    dsaEncoding: 'ieee-p1363',
  });

  return signingInput + '.' + b64u(signature);
}

/**
 * Headers de autorização VAPID para o POST ao push service.
 * @param {string} endpoint
 * @param {{publicKey: string, privateKey: string, subject: string, now?: number}} vapid
 * @returns {Record<string, string>}
 */
function buildVapidHeaders(endpoint, vapid) {
  return { Authorization: `vapid t=${buildVapidToken(endpoint, vapid)}, k=${vapid.publicKey}` };
}

module.exports = {
  generateVapidKeys, buildVapidToken, buildVapidHeaders, isValidSubject,
  TOKEN_TTL_SEC, _privateKeyObject,
};
