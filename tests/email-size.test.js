'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { responsiveReportDocuments } = require('./_email-report-documents.js');

// Gmail corta a mensagem acima de ~102 KB de HTML. As imagens saem como anexo
// CID (attachDataUrls), mas a fonte embutida fica no HTML: ~32 KB por e-mail.
// Teto de 90 KB por documento, medido sem os data URIs de imagem.
test('sete e-mails ficam abaixo de 90 KB de HTML com a fonte embutida', () => {
  for (const [reportName, document] of responsiveReportDocuments()) {
    const html = document.html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, 'cid:x');
    const kb = Buffer.byteLength(html) / 1024;
    assert.ok(kb <= 90, `${reportName}: ${kb.toFixed(1)} KB de HTML`);
  }
});

test('Revisão anual cheia tem teto próprio de 200 KB com a fonte e todas as categorias', () => {
  const { buildAnnualReviewDocument } = require('../email/annual-review.js');
  const { annualReviewFixture } = require('./_annual-review-fixture.js');
  const summary = annualReviewFixture({ workTrips: true });
  const { html, text } = buildAnnualReviewDocument(summary, undefined, { publicUrl: 'https://actual.example.test' });
  for (const [format, body] of Object.entries({ html, text })) {
    const bytes = Buffer.byteLength(body);
    assert.ok(bytes <= 200 * 1024, `Revisão anual (${format}): ${bytes} bytes`);
  }
  assert.match(html, /@font-face/);
  const maxAmount = /R\$\u00a09\.999\.999,99/;
  assert.match(html, maxAmount);
  assert.match(text, maxAmount);
  for (const group of summary.expenses.groups) {
    for (const row of group.categories) {
      assert.ok(html.includes(row.name), row.name);
      assert.ok(text.includes(row.name), row.name);
    }
  }
});
