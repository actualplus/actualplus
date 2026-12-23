'use strict';
// Cola do tick: nota do lançamento no idioma configurado e curto-circuito sem período vencido.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildNote, runCorrectionsTick } = require('../actual/correcao-divida-tick.js');
const { createLocaleContext } = require('../lib/i18n.js');

/** @type {any} */
const POSTING = {
  accountId: 'a1', name: 'Empréstimo Teste', amount: 2418, owed: 100000, from: '2026-11-07', to: '2026-12-07',
  terms: { taxa: { valor: 0.02, periodo: 'mensal' }, indice: { chave: 'inpc', percentualCdi: null } },
  index: { key: 'inpc', value: 0.0041 },
};

test('nota em pt-BR traz índice, taxa, saldo e o período', () => {
  assert.equal(buildNote(POSTING, createLocaleContext('pt-BR')).replace(/ /g, ' '),
    'Correção: INPC 0,41% + 2% a.m. sobre R$ 1.000,00, 07/11–07/12');
});

test('nota em inglês usa o idioma e a data no formato dele', () => {
  assert.equal(buildNote(POSTING, createLocaleContext('en')).replace(/ /g, ' '),
    'Interest: INPC 0.41% + 2% p.m. on R$ 1,000.00, 11/07–12/07');
});

test('nota de CDI mostra o % do CDI e a taxa anual', () => {
  const posting = { ...POSTING, terms: { taxa: { valor: 0.03, periodo: 'anual' }, indice: { chave: 'cdi', percentualCdi: 110 } },
    index: { key: 'cdi', value: 0.0095 } };
  assert.match(buildNote(posting, createLocaleContext('pt-BR')), /110% do CDI \(0,95%\) \+ 3% a\.a\./);
});

test('sem condições salvas o tick não abre o SDK nem lança nada', async () => {
  assert.deepEqual(await runCorrectionsTick({ today: '2026-12-07' }), { posted: [], waiting: [], warnings: [] });
});
