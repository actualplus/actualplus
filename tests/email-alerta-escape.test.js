'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');

const enviados = [];
nodemailer.createTransport = /** @type {any} */ (() => ({
  sendMail: async mensagem => { enviados.push(mensagem); },
}));
const { sendPlainEmail } = require('../email/transport.js');

test('alerta por e-mail mostra a mensagem de erro como texto, sem virar marcação', async () => {
  const body = 'Falha em <Conta & Cia>\n    at <anonymous>';
  await sendPlainEmail({ from: 'a@example.com', to: 'b@example.com' }, { subject: 'Erro', body });

  const [{ html, text }] = enviados;
  assert.ok(html.includes('Falha em &lt;Conta &amp; Cia&gt;'));
  assert.ok(html.includes('at &lt;anonymous&gt;'));
  assert.equal(html.includes('<anonymous>'), false);
  assert.equal(text, body);
});
