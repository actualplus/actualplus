// @ts-check
'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/mercado-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

test('Mercado: grupos, indicadores e unidades seguem o idioma', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  assert.deepEqual(en.GROUPS.map(group => group.label), ['Interest & credit', 'Inflation', 'Exchange rate', 'Cryptocurrencies']);
  assert.deepEqual(pt.GROUPS.map(group => group.label), ['Juros e crédito', 'Inflação', 'Câmbio', 'Criptomoedas']);

  const serie = { value: 14, prevValue: 14.25, refDate: '2026-09-28', nextEvent: '2026-11-04' };
  const enView = en.presentIndicator('selic', serie, { label: 'Selic (meta)', unit: 'a.a.' });
  assert.equal(enView.label, 'Selic (target)');
  assert.equal(enView.unit, 'p.a.');
  assert.equal(enView.delta.text, '▼0.25 p.p.');
  assert.equal(enView.ref.long, 'Reference Sep 28');
  assert.equal(enView.next, 'Next Copom Nov 4');

  const ptView = pt.presentIndicator('selic', serie, { label: 'Selic (meta)', unit: 'a.a.' });
  assert.equal(ptView.label, 'Selic (meta)');
  assert.equal(ptView.unit, 'a.a.');
  assert.equal(ptView.delta.text, '▼0,25 p.p.');
  assert.equal(ptView.ref.long, 'Referência 28/09');
  assert.equal(ptView.next, 'Próximo Copom 04/11');

  const since = en.presentIndicator('selic', { ...serie, since: '2026-09-17' }, {});
  assert.equal(since.delta.text, 'stable');
  assert.equal(since.ref.long, 'Effective since Sep 17');
  assert.equal(pt.presentIndicator('selic', { ...serie, since: '2026-09-17' }, {}).ref.long, 'Vigente desde 17/09');
  assert.equal(en.presentIndicator('cdi', { ...serie, since: '2026-09-17' }, {}).ref.long, 'Reference Sep 28');
});

test('Mercado: cotação invertida usa o separador decimal do idioma', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const meta = { label: 'Guarani PTAX', money: true, lote: 1000, unit: 'per thousand guaranis',
    inverso: 'guaranis per real', cadencia: 'diaria' };
  const flipped = en.inverse({
    value: 0.000879, prevValue: 0.0008732, refDate: '2026-10-09', history: [],
  }, meta);
  const view = en.presentIndicator('guarani', flipped.serie, flipped.meta);
  assert.equal(view.valueWithUnit.replace(/\s/g, ' '), '1,138 guaranis per real');
});

test('Mercado: competência, referência e variação estável no idioma', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const monthly = en.presentIndicator('ipca', { value: 0.24, prevValue: 0.26, refDate: '2026-08-01' });
  assert.equal(monthly.ref.long, 'Reference month Aug/26');
  assert.equal(monthly.delta.text, '▼0.02 p.p.');
  const monthlyPt = pt.presentIndicator('ipca', { value: 0.24, prevValue: 0.26, refDate: '2026-08-01' });
  assert.equal(monthlyPt.ref.long, 'Competência Ago/26');

  const stable = en.presentIndicator('dolar', { value: 5.2, prevValue: 5.2, refDate: '2026-10-09' }, { money: true });
  assert.equal(stable.delta.text, 'stable');
  assert.equal(stable.ref.long, 'Reference Oct 9');
  assert.equal(pt.presentIndicator('dolar', { value: 5.2, prevValue: 5.2, refDate: '2026-10-09' }, { money: true }).delta.text, 'estável');
});

test('Mercado: série mensal fora do dia da leitura fica estável no idioma', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const serie = { value: 4.58, prevValue: 4.22, refDate: '2026-09-01', firstSeen: '2026-10-09' };
  const meta = { label: 'IPCA · 12 meses', unit: '', cadencia: 'mensal' };
  assert.equal(en.presentIndicator('ipca12', serie, meta, { today: '2026-10-13' }).delta.text, 'stable');
  assert.equal(pt.presentIndicator('ipca12', serie, meta, { today: '2026-10-13' }).delta.text, 'estável');
  assert.equal(en.presentIndicator('ipca12', serie, meta, { today: '2026-10-13' }).unit, 'over 12 months');
  assert.equal(pt.presentIndicator('ipca12', serie, meta, { today: '2026-10-13' }).unit, 'em 12 meses');
  const cdi = pt.presentIndicator('cdi', { ...serie, since: '2026-09-17' }, {});
  assert.equal(cdi.ref.long, 'Referência 01/09', 'CDI não usa "Vigente desde"');
  const day = pt.presentIndicator('tr', { value: 0.1, prevValue: 0.09, refDate: '2026-10-09' }, { unit: 'no mês', cadencia: 'diaria' });
  assert.equal(day.deltaPeriod, 'no dia');
});

test('Mercado: janela e tooltip da sparkline no idioma', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const months = ['2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
    '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
  const history = months.map((month, index) => ({ refDate: month + '-01', value: index }));
  assert.equal(en.sparkPeriod(history).text, '12 months, from July 2025 to June 2026');
  assert.equal(pt.sparkPeriod(history).text, '12 meses, de julho de 2025 a junho de 2026');
  assert.equal(en.sparkMarks('ipca', history.slice(0, 2), { unit: 'monthly' }).marks[0].text,
    'Jul 1, 2025 · 0.00% monthly');
  assert.equal(en.sparkMarks('ipca', history.slice(0, 2), { unit: 'no mês' }).marks[0].text,
    'Jul 1, 2025 · 0.00% monthly');
  assert.equal(pt.sparkMarks('ipca', history.slice(0, 2), { unit: 'no mês' }).marks[0].text,
    '01/07/2025 · 0,00% no mês');
  assert.equal(en.sparkMarks('selic', history.slice(0, 2), { unit: 'a.a.' }).marks[0].text,
    'Jul 1, 2025 · 0.00% p.a.');
  assert.equal(pt.sparkMarks('selic', history.slice(0, 2), { unit: 'a.a.' }).marks[0].text,
    '01/07/2025 · 0,00% a.a.');
  assert.equal(en.sparkMarks('dolar', history.slice(0, 2), { money: true }).marks[0].text.replace(/\s/g, ' '),
    'Jul 1, 2025 · R$ 0.00');
});

test('Mercado: exportação sem contexto continua em pt-BR', () => {
  assert.equal(model.GROUPS[0].label, 'Juros e crédito');
  assert.equal(model.presentIndicator('selic', { value: 14, prevValue: 14, refDate: '2026-09-28' }).delta.text, 'estável');
  assert.equal(model.sparkPeriod([{ refDate: '2026-01-01', value: 1 }, { refDate: '2026-02-01', value: 2 }]).text,
    '2 meses, de janeiro de 2026 a fevereiro de 2026');
});
