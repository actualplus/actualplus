'use strict';
// @ts-check
// A página Plano e os e-mails listam os pilares numa ordem só: primeiro os tetos
// de gasto (Fixos, Gasto livre), depois os aportes, com a Reserva antes de
// Investimentos. Cada superfície tinha a sua lista escrita à mão, e a página
// chegou a usar duas ordens diferentes na mesma tela.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const fixtures = require('../tools/screenshots/fixtures.js');
const { getTheme } = require('../email/theme.js');
const { buildBig4ReportDocument } = require('../email/big4.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildPeriodEmailDocument } = require('../email/period.js');
const { pillarViews, compositionView, historyView } = require('../web/plano-model.js');

const ORDEM = ['Fixos', 'Gasto livre', 'Reserva', 'Investimentos'];
const theme = getTheme();

/**
 * Posição de cada pilar a partir da primeira menção a Fixos, cada uma buscada
 * depois da anterior. Um pilar fora de ordem só seria achado adiante, depois do
 * seu sucessor, e a sequência deixa de ser crescente.
 * @param {string} text @param {(label: string) => string} marker
 */
function assertOrdem(text, marker, rotulo) {
  let from = text.indexOf(marker(ORDEM[0]));
  assert.ok(from >= 0, `${rotulo}: sem ${ORDEM[0]}`);
  const posicoes = [from];
  for (const label of ORDEM.slice(1)) {
    const at = text.indexOf(marker(label), from + 1);
    assert.ok(at > from, `${rotulo}: ${label} fora de ordem ou ausente`);
    posicoes.push(at);
    from = at;
  }
  const proximoFixos = text.indexOf(marker(ORDEM[0]), posicoes[0] + 1);
  if (proximoFixos >= 0) {
    assert.ok(posicoes[3] < proximoFixos, `${rotulo}: pilar pulou para o bloco seguinte`);
  }
}

const linha = label => `\n${label}:`;
const htmlText = html => html.replace(/<[^>]+>/g, ' ');
const celula = label => ` ${label} `;

test('página Plano: scorecard, composição e histórico na mesma ordem', () => {
  assert.deepEqual(pillarViews(fixtures.plano, true).map(view => view.label), ORDEM);
  assert.deepEqual(compositionView(fixtures.plano).segments.map(s => s.label).slice(0, 4), ORDEM);
  assert.deepEqual(historyView(fixtures.horizonte.big4).series.map(s => s.key).slice(0, 4),
    ['fixed', 'guiltFree', 'savings', 'investment']);
});

test('e-mail Big 4: pilares na ordem da página, no HTML e no texto', () => {
  const doc = buildBig4ReportDocument(fixtures.big4, {}, theme);
  assertOrdem(doc.text, linha, 'Big 4 texto');
  assertOrdem(htmlText(doc.html), celula, 'Big 4 HTML');
});

// O Executivo resume os pilares numa linha (o dono é o e-mail Plano
// Consciente). Quando lista os que ficaram fora, a lista segue a mesma ordem.
test('e-mail Executivo: a lista de pilares fora segue a ordem da página', () => {
  const data = JSON.parse(JSON.stringify(fixtures.executive));
  for (const key of ['fixed', 'guiltFree', 'savings', 'investment']) data.big4[key].ok = false;
  const doc = buildExecutiveEmailDocument(data, theme);
  assert.match(doc.text, /0\/4 pilares em dia — fora: Fixos, Gasto livre, Reserva, Investimentos\./);
  // O bloco de saldos segue a mesma ordem: Reserva antes de Investimentos.
  assert.ok(doc.text.indexOf('\nReserva: saldo') < doc.text.indexOf('\nInvestimentos: saldo'));
});

test('e-mail Executivo sem Gasto livre: Fixos, Reserva, Investimentos', () => {
  const data = JSON.parse(JSON.stringify(fixtures.executive));
  delete data.big4.guiltFree;
  for (const key of ['fixed', 'savings', 'investment']) data.big4[key].ok = false;
  const doc = buildExecutiveEmailDocument(data, theme);
  assert.match(doc.text, /0\/3 pilares em dia — fora: Fixos, Reserva, Investimentos\./);
});

test('e-mail semanal: pilares na ordem da página, no HTML e no texto', () => {
  const doc = buildPeriodEmailDocument({ data: fixtures.weekly, theme, variant: 'weekly' });
  assertOrdem(doc.text, linha, 'semanal texto');
  assertOrdem(htmlText(doc.html), celula, 'semanal HTML');
});

// As grades mês a mês de Relatórios e da Projeção: os selos do cabeçalho vêm de
// um helper só, e o pivô do realizado ordena os buckets pela mesma lista.
test('grades mês a mês: selos e buckets na ordem da página', () => {
  const { gradeAllocHtml } = require('../web/components.js');
  const { BUCKET_ORDER } = require('../actual/grade-historica.js');
  const selos = gradeAllocHtml([100], {});
  assertOrdem(htmlText(selos), label => ` ${label} `, 'selos da grade');
  assert.deepEqual(BUCKET_ORDER.filter(key => key !== 'outros'), ['fixos', 'guilt', 'res', 'inv']);
});
