'use strict';
// @ts-check
// Cifra de payload de Web Push: RFC 8291 (Message Encryption for Web Push)
// sobre o content-encoding `aes128gcm` da RFC 8188.
//
// Por que na mão em vez do pacote `web-push`: tudo que a RFC exige já existe
// no node:crypto desde o Node 16 (ECDH P-256, HKDF-SHA256, AES-128-GCM), e o
// pacote traria cinco dependências diretas num projeto que hoje tem cinco no
// total. A troca só se paga porque a RFC 8291 §5 publica um vetor de teste
// com chaves e salt fixos — `tests/webpush-crypto.test.js` compara o corpo
// cifrado byte a byte contra ele, então este arquivo é verificado, não confiado.

const crypto = require('crypto');

// Tamanho de registro da RFC 8188. Um único registro por mensagem (Web Push não
// usa streaming), então isto é também o teto do corpo cifrado.
const RECORD_SIZE = 4096;
// O registro carrega o plaintext + 1 byte de delimitador + 16 bytes de tag GCM.
const MAX_PLAINTEXT = RECORD_SIZE - 1 - 16;
// Ponto não-comprimido de P-256: 0x04 || X(32) || Y(32).
const P256_PUBLIC_LEN = 65;

/** @param {string} b64 @returns {Buffer} */
function fromBase64Url(b64) {
  return Buffer.from(b64, 'base64url');
}

/**
 * HKDF-SHA256. `crypto.hkdfSync` devolve ArrayBuffer — sempre reembrulhar em
 * Buffer, senão `Buffer.concat` e `createCipheriv` recebem o tipo errado.
 * @param {Buffer} ikm @param {Buffer} salt @param {Buffer} info @param {number} length
 * @returns {Buffer}
 */
function _hkdf(ikm, salt, info, length) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length));
}

/**
 * Info string terminada em NUL, como as RFCs 8188/8291 especificam.
 * @param {string} label @param {...Buffer} extra
 * @returns {Buffer}
 */
function _info(label, ...extra) {
  return Buffer.concat([Buffer.from(label, 'ascii'), Buffer.from([0]), ...extra]);
}

/**
 * Deriva CEK e nonce a partir do segredo ECDH e do auth secret (RFC 8291 §3.3
 * seguido de RFC 8188 §2.2).
 * @param {Buffer} ecdhSecret @param {Buffer} authSecret @param {Buffer} salt
 * @param {Buffer} uaPublic @param {Buffer} asPublic
 * @returns {{cek: Buffer, nonce: Buffer}}
 */
function _deriveKeys(ecdhSecret, authSecret, salt, uaPublic, asPublic) {
  // A ordem ua||as no auth_info é normativa e não é simétrica: inverter produz
  // uma chave válida que o aparelho não consegue reproduzir, e a falha aparece
  // só como notificação que nunca chega.
  const ikm = _hkdf(ecdhSecret, authSecret, _info('WebPush: info', uaPublic, asPublic), 32);
  return {
    cek:   _hkdf(ikm, salt, _info('Content-Encoding: aes128gcm'), 16),
    nonce: _hkdf(ikm, salt, _info('Content-Encoding: nonce'), 12),
  };
}

/**
 * Núcleo determinístico da cifra — salt e par de chaves efêmero entram prontos
 * para o vetor da RFC 8291 §5 poder ser reproduzido. Produção usa
 * `encryptPayload`, que sorteia ambos.
 * @param {Buffer} plaintext
 * @param {Buffer} uaPublic     chave pública do aparelho (`keys.p256dh`, 65 bytes)
 * @param {Buffer} authSecret   segredo de autenticação (`keys.auth`, 16 bytes)
 * @param {Buffer} salt         16 bytes
 * @param {crypto.ECDH} serverKeys par efêmero do servidor de aplicação
 * @returns {Buffer} corpo pronto para o POST (header aes128gcm + registro cifrado)
 */
function _encrypt(plaintext, uaPublic, authSecret, salt, serverKeys) {
  if (plaintext.length > MAX_PLAINTEXT) {
    throw new Error(
      `payload de Web Push tem ${plaintext.length} bytes; o teto é ${MAX_PLAINTEXT} ` +
      `(registro de ${RECORD_SIZE} menos delimitador e tag GCM)`
    );
  }
  if (uaPublic.length !== P256_PUBLIC_LEN) {
    throw new Error(`chave p256dh tem ${uaPublic.length} bytes; esperado ${P256_PUBLIC_LEN}`);
  }

  const asPublic    = serverKeys.getPublicKey();
  const ecdhSecret  = serverKeys.computeSecret(uaPublic);
  const { cek, nonce } = _deriveKeys(ecdhSecret, authSecret, salt, uaPublic, asPublic);

  // Registro único: o delimitador 0x02 marca "último registro" (RFC 8188 §2).
  // 0x01 aqui produziria um corpo que decifra e é descartado sem erro visível.
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body   = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);

  return Buffer.concat([header, asPublic, body]);
}

/**
 * Cifra um payload para uma subscription. Salt e par efêmero são sorteados a
 * cada chamada, como a RFC exige (reuso vazaria plaintext entre mensagens).
 * @param {string} payload  corpo em texto (JSON, no nosso caso)
 * @param {string} p256dh   `subscription.keys.p256dh`, base64url
 * @param {string} auth     `subscription.keys.auth`, base64url
 * @returns {Buffer}
 */
function encryptPayload(payload, p256dh, auth) {
  const serverKeys = crypto.createECDH('prime256v1');
  serverKeys.generateKeys();
  return _encrypt(
    Buffer.from(payload, 'utf8'),
    fromBase64Url(p256dh),
    fromBase64Url(auth),
    crypto.randomBytes(16),
    serverKeys,
  );
}

module.exports = {
  encryptPayload,
  MAX_PLAINTEXT, RECORD_SIZE,
  _encrypt, _deriveKeys, fromBase64Url,
};
