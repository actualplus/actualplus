'use strict';
// @ts-check
// Redação de credenciais: os valores sintéticos são montados em tempo de
// execução para que o próprio teste não carregue literais com forma de segredo.

require('./_setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const { redigirSegredos } = require('../lib/segredos.js');

/** Mesmos formatos que chegam da fonte, sem nenhum literal de credencial. */
function valoresSinteticos() {
  const segredo = `sintetico-${'z'.repeat(40)}`;
  const uuid = [8, 4, 4, 4, 12].map(tamanho => 'a'.repeat(tamanho)).join('-');
  const jwt = [
    Buffer.from('{"alg":"HS256"}').toString('base64url'),
    Buffer.from('{"sub":"sintetico"}').toString('base64url'),
    'assinaturaSintetica',
  ].join('.');
  return { segredo, uuid, jwt };
}

test('redige cabeçalho, query string, JSON e tokens conhecidos', () => {
  const { segredo, uuid, jwt } = valoresSinteticos();
  const textos = [
    `falha Authorization: Bearer ${segredo} client_secret=${segredo} `
      + `url=https://api.exemplo.test/v2?token=${segredo}&item=abc`,
    `{"clientSecret":"${uuid}"}`,
    `{'apiKey':'${segredo}'}`,
    `{"data":{"accessToken":"${segredo}"}}`,
    `{"password":"${segredo}"}`,
    `{"consentId":"${uuid}"}`,
    `{"Authorization":"Bearer ${segredo}"}`,
    `Bearer ${jwt}`,
    `token=${jwt}`,
  ];

  for (const texto of textos) {
    const limpo = redigirSegredos(texto);
    for (const valor of [segredo, uuid, jwt]) {
      assert.equal(limpo.includes(valor), false, `vazou ${valor}`);
    }
    assert.match(limpo, /\[segredo\]/);
  }
});

test('redige a sequência longa sem rótulo e não trunca o restante do texto', () => {
  const { segredo } = valoresSinteticos();
  const limpo = redigirSegredos(`pedido recusado: ${segredo} (tente de novo)`);

  assert.equal(limpo.includes(segredo), false);
  assert.match(limpo, /^pedido recusado: \[segredo\] \(tente de novo\)$/);
});

test('redige valor entre aspas sem fechamento quando o corpo foi truncado', () => {
  // Valor curto de propósito: só a regra por chave sensível pode pegá-lo; as
  // regras de sequência longa/UUID/JWT não o reconheceriam.
  const valor = 'valorNaFresta';
  const truncados = [
    `Pluggy /items/abc → 400: {"clientSecret":"${valor}`,
    `Pluggy /items/abc → 400: {'apiKey':'${valor}`,
    `Pluggy /items/abc → 400: {"CLIENTSECRET":"${valor}`,
    `Pluggy /items/abc → 400: {"accessToken":"${valor}`,
    `falha Authorization: Bearer ${valor}`,
    `falha {"Authorization":"Bearer ${valor}`,
  ];

  for (const texto of truncados) {
    const limpo = redigirSegredos(texto);
    assert.equal(limpo.includes(valor), false, `vazou em: ${texto}`);
    assert.match(limpo, /\[segredo\]/);
  }
});

test('texto sem credencial continua legível', () => {
  assert.equal(redigirSegredos('Pluggy /items/abc → 400: serviço indisponível'),
    'Pluggy /items/abc → 400: serviço indisponível');
  assert.equal(redigirSegredos(null), '');
});
