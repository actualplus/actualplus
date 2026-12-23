'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createLocaleContext } = require('../lib/i18n.js');
const { validateReading } = require('../integrations/llm/validate-reading.js');
const { weeklyReadingFacts } = require('../email/period.js');
const { executiveReadingFacts } = require('../email/executive.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { withLlm, reply } = require('./_llm-harness.js');

const EN = createLocaleContext('en');
const PT = createLocaleContext('pt-BR');
const ROOT = path.join(__dirname, '..');

const EN_FACTS = [
  'Week: Sep 13 to Sep 19',
  'Weekly spending: R$ 1,324.00',
  'Change: +11% vs previous week (+R$ 135.00)',
  'Groceries: R$ 395.00 (+R$ 45.00 vs previous week)',
  'Sep 17 — Mercado Azul: R$ 234.00 (Groceries)',
  'Guilt-free spending: 18.5% (target 20%) — R$ 2,130.00; R$ 270.00 left before the cap',
].join('\n');

const GROUPS = [
  { name: 'Casa', is_income: false, hidden: false, categories: [{ name: '🛒 Mercado' }, { name: '⛽ Combustível' }] },
  { name: 'Salário', is_income: true, hidden: false, categories: [{ name: '💼 Salário' }] },
  { name: 'Investimentos', is_income: false, hidden: false, categories: [{ name: 'Investimentos' }, { name: 'Economias' }] },
];
const uncat = n => Array.from({ length: n }, (_, i) => ({
  id: `t${i + 1}`, account: 'Conta', date: '2026-09-20', amount: -1000 - i, notes: `LOJA ${i + 1}`, payee: '',
}));
const itens = (...pares) => JSON.stringify({ itens: pares.map(([n, categoria]) => ({ n, categoria, confianca: 'alta' })) });

/** @param {any} body */
function systemText(body) {
  return Array.isArray(body.system) ? body.system.map(/** @type {any} */ b => b.text).join('') : String(body.system || '');
}

test('as três famílias de prompt existem nos dois idiomas', () => {
  for (const file of ['weekly.prompt', 'monthly.prompt', 'regras-dominio.prompt']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'prompts', file)), `falta prompts/${file}`);
    assert.ok(fs.existsSync(path.join(ROOT, 'prompts', 'en', file)), `falta prompts/en/${file}`);
  }
});

test('leitura semanal em inglês usa prompt, fatos e validador do idioma', async () => {
  const reading = 'The week reached R$ 1,324.00, 11% above the previous one, driven by Groceries and the Sep 17 purchase.';
  await withLlm({ respond: () => reply(reading) }, async (llm, sent) => {
    const result = await llm.generateReading('weekly', EN_FACTS, EN);
    assert.deepEqual(result, { reading, tokensIn: 900, tokensOut: 80 });
    const system = systemText(sent[0]);
    assert.match(system, /Respond in English/);
    assert.doesNotMatch(system, /Responda em português/);
    assert.match(system, /Do not suggest anticipating income/);
    assert.match(system, /Guilt-free spending/);
    assert.doesNotMatch(system, /\{\{\w+\}\}/);
    assert.match(sent[0].messages[0].content, /^FACTS:/);
  });
});

test('leitura mensal em inglês usa o prompt próprio, não o semanal', async () => {
  await withLlm({ respond: () => reply('The month closed at R$ 1,324.00.') }, async (llm, sent) => {
    const result = await llm.generateReading('monthly', EN_FACTS, EN);
    assert.equal(result.reading, 'The month closed at R$ 1,324.00.');
    const system = systemText(sent[0]);
    assert.match(system, /Monthly reading/);
    assert.doesNotMatch(system, /Weekly reading/);
    assert.match(system, /The month has closed/);
    assert.match(system, /Do not suggest anticipating income/);
    assert.doesNotMatch(system, /\{\{\w+\}\}/);
  });
});

test('leitura em inglês continua recusando número fora dos fatos', async () => {
  await withLlm({ respond: () => reply('The week reached R$ 1,400.00.') }, async llm => {
    assert.equal((await llm.generateReading('weekly', EN_FACTS, EN)).reading, null);
  });
});

test('saída humana não é reaproveitada de outro idioma', async () => {
  const responses = [reply('Semana tranquila.'), reply('Quiet week.')];
  await withLlm({ respond: () => responses.shift() }, async (llm, sent) => {
    assert.equal((await llm.generateReading('weekly', 'Resultado:\n- nada', PT)).reading, 'Semana tranquila.');
    assert.equal((await llm.generateReading('weekly', 'Result:\n- nothing', EN)).reading, 'Quiet week.');
    assert.equal(sent.length, 2, 'cada idioma pede a própria leitura');
    assert.match(systemText(sent[1]), /Respond in English/);
  });
});

test('classificação em inglês traduz o prompt sem tocar no catálogo nem nos enums', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    const result = await llm.suggestCategories(uncat(1), EN);
    assert.equal(result[0].categoryName, '🛒 Mercado');
    const body = sent[0];
    const system = systemText(body);
    assert.match(system, /Categorize financial transactions/);
    assert.match(system, /Expense categories:/);
    assert.match(system, /Income categories \(positive amounts only\):/);
    assert.match(system, /emergency fund contribution/);
    assert.doesNotMatch(system, /Categorias de despesa/);
    const item = body.output_config.format.schema.properties.itens.items;
    assert.deepEqual(item.properties.confianca.enum, ['alta', 'media', 'baixa'],
      'valores de confiança do JSON continuam os mesmos');
    assert.ok(item.properties.categoria.anyOf[0].enum.includes('🛒 Mercado'),
      'categorias vêm do orçamento, não do catálogo de tradução');
    assert.deepEqual(Object.keys(item.properties).sort(), ['categoria', 'confianca', 'n']);
  });
});

test('classificação em inglês localiza a explicação de transação sem descrição', async () => {
  const semTexto = [{ id: 'x', account: 'Conta', date: '2026-09-20', amount: -500, notes: '', payee: '' }];
  /** @type {any} */
  let item;
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) }, async llm => {
    [item] = llm._parseCategorySuggestions(itens([1, '🛒 Mercado']), semTexto, null, null, EN);
  });
  assert.equal(item.description, 'no description');
  assert.equal(item.categoryName, '🛒 Mercado');
});

test('cache estruturado de categoria continua válido ao trocar de idioma', async () => {
  await withLlm({ categoryGroups: GROUPS, respond: () => reply(itens([1, '🛒 Mercado'])) }, async (llm, sent) => {
    const [t1] = uncat(1);
    assert.equal((await llm.suggestCategories([t1], PT))[0].categoryName, '🛒 Mercado');
    const afterPt = sent.length;
    assert.equal((await llm.suggestCategories([t1], EN))[0].categoryName, '🛒 Mercado');
    assert.equal(sent.length, afterPt, 'a troca de idioma não descarta a sugestão já respondida');
  });
});

test('favorecidos em inglês: prompt traduzido, nome do orçamento preservado e "unknown" descartado', async () => {
  await withLlm({
    categoryGroups: GROUPS,
    respond: () => reply(JSON.stringify({ itens: [{ n: 1, favorecido: 'Amazon', confianca: 'high' }] })),
  }, async (llm, sent) => {
    const candidates = [{ id: 't1', account: 'Cartão', date: '2026-09-20', amount: -1000, notes: 'AMAZON' }];
    const [item] = await llm.suggestPayees(candidates, EN);
    assert.equal(item.payeeName, 'Amazon');
    assert.equal(item.confidence, 'alta', 'confiança em inglês é normalizada para o enum interno');
    const system = systemText(sent[0]);
    assert.match(system, /Identify the payee/);
    assert.match(system, /Existing payees:/);
    assert.match(system, /answer "unknown"/);
  });
  await withLlm({
    categoryGroups: GROUPS,
    respond: () => reply(JSON.stringify({ itens: [{ n: 1, favorecido: 'unknown', confianca: 'low' }] })),
  }, async llm => {
    const candidates = [{ id: 't1', account: 'Cartão', date: '2026-09-20', amount: -1000, notes: 'nota pessoal' }];
    assert.equal(await llm.suggestPayees(candidates, EN), null);
  });
});

test('confiança aceita os rótulos ingleses sem mudar os valores canônicos', () => {
  const llm = require('../integrations/llm');
  assert.equal(llm._normalizeConfidence('high'), 'alta');
  assert.equal(llm._normalizeConfidence('medium'), 'média');
  assert.equal(llm._normalizeConfidence('low'), 'baixa');
});

test('validador aceita leitura inglesa sobre os fatos reais do semanal', () => {
  const { reading: _reading, ...data } = fixtures.weekly;
  const facts = weeklyReadingFacts(data, EN);
  const text = 'The week reached R$ 1,324.00, 11% above the previous one, with the largest rise in '
    + 'Padaria and the Jun 3 purchase at Pão de Açúcar.';
  assert.deepEqual(validateReading(text, facts, { locale: 'en' }), { ok: true, text });
  assert.equal(validateReading(text.replace('1,324.00', '1,400.00'), facts, { locale: 'en' }).ok, false);
});

test('validador aceita leitura inglesa sobre os fatos reais do Executivo', () => {
  const { reading: _reading, ...data } = fixtures.executive;
  const facts = executiveReadingFacts(data, undefined, EN);
  const text = 'May closed with R$ 3,550.00, and net worth rose R$ 3,120.70 in the month.';
  assert.deepEqual(validateReading(text, facts, { locale: 'en' }), { ok: true, text });
  assert.equal(validateReading(text.replace('3,120.70', '3,220.70'), facts, { locale: 'en' }).ok, false);
});
