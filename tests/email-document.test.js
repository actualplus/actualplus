'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { createTransport } = require('nodemailer');

const {
  createEmailDocument,
  renderTextDocument,
} = require('../email/document.js');
const { _buildMailOptions } = require('../email/transport.js');

const emailConfig = {
  from: 'actual@example.com',
  to: 'owner@example.com',
};

test('createEmailDocument: returns an immutable document with required fields', () => {
  const document = createEmailDocument({
    subject: 'Resumo diário — 27/07',
    preheader: 'Gastos acima de ontem; veja os principais fatores.',
    html: '<!doctype html><html><body>Resumo</body></html>',
    text: 'Resumo diário — 27/07\n\nGastos acima de ontem.',
  });

  assert.equal(Object.isFrozen(document), true);
  assert.deepEqual(document, {
    subject: 'Resumo diário — 27/07',
    preheader: 'Gastos acima de ontem; veja os principais fatores.',
    html: '<!doctype html><html><body>Resumo</body></html>',
    text: 'Resumo diário — 27/07\n\nGastos acima de ontem.',
  });
});

test('createEmailDocument: rejects blank required fields', () => {
  assert.throws(
    () => createEmailDocument({ subject: '', preheader: 'x', html: 'x', text: 'x' }),
    /EmailDocument\.subject must be a non-empty string/,
  );
});

test('renderTextDocument: uses blank-line-separated sections and explicit URLs', () => {
  const text = renderTextDocument({
    title: 'Resumo diário — 27/07',
    preheader: 'Gastos acima de ontem.',
    sections: [
      { heading: 'O que importa', lines: ['Mercado: R$ 120,00', 'Transporte: R$ 40,00'] },
      { heading: 'Sem linhas', lines: [] },
    ],
    links: [{ label: 'Abrir Actual', url: 'https://actual.example.com/budget' }],
  });

  assert.equal(text, [
    'Resumo diário — 27/07',
    'Gastos acima de ontem.',
    'O que importa\nMercado: R$ 120,00\nTransporte: R$ 40,00',
    'Links\nAbrir Actual: https://actual.example.com/budget',
  ].join('\n\n'));
});

test('_buildMailOptions: provides text, HTML, and embeds data URI images', async () => {
  const document = createEmailDocument({
    subject: 'Resumo diário',
    preheader: 'Veja os principais fatores.',
    html: '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9J7E4AAAAASUVORK5CYII=">',
    text: 'Resumo diário\n\nVeja os principais fatores.',
  });

  const mailOptions = _buildMailOptions(emailConfig, document);
  assert.deepEqual(mailOptions, {
    from: 'actual@example.com',
    to: 'owner@example.com',
    subject: document.subject,
    text: document.text,
    html: document.html,
    attachDataUrls: true,
  });

  const transporter = createTransport({ streamTransport: true, buffer: true });
  const info = await transporter.sendMail(mailOptions);
  const mime = info.message.toString();

  assert.match(mime, /multipart\/alternative/i);
  assert.match(mime, /Content-Type: text\/plain/i);
  assert.match(mime, /Content-Type: text\/html/i);
  assert.match(mime, /Content-ID:/i);
  assert.doesNotMatch(mime, /src=3D"data:image\/png/i);
});

test('_buildMailOptions: rejects incomplete legacy subject and HTML payloads', () => {
  assert.throws(
    () => _buildMailOptions(emailConfig, {
      subject: 'Relatório existente',
      html: '<p>Conteúdo legado</p>',
    }),
    /EmailDocument\.preheader must be a non-empty string/,
  );
});
