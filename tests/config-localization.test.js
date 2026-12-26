// @ts-check
'use strict';
const setup = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const config = require('../config/config.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { schemaForLocale, validateParameters, validateValue, validateHorasCompactas } = require('../config/config-schema.js');
const { readForEditor, applyEdit } = require('../config/config-editor.js');
const { setPath } = require('../config/config-editor.js');

const en = createLocaleContext('en');
const pt = createLocaleContext('pt-BR');
test.afterEach(() => setup.writeParameters());

/** Remove somente metadados apresentados; o restante é contrato de domínio. */
function contracts(value) {
  if (Array.isArray(value)) return value.map(contracts);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['label', 'hint', 'when', 'controlLabel', 'caption', 'section', 'question',
      'description', 'choiceLabels', 'validate', 'validateIssue'].includes(key))
    .map(([key, child]) => [key, contracts(child)]));
  return value;
}

test('all schema metadata is localized while defaults, enums, paths and controls stay identical', () => {
  const english = schemaForLocale(en);
  const portuguese = schemaForLocale(pt);
  assert.deepEqual(contracts(english), contracts(portuguese));
  const fields = english.schema.flatMap(s => s.vars);
  assert.deepEqual(english.tabs.map(tab => tab.label),
    ['Plan', 'Accounts and categories', 'Automation', 'Alerts', 'Connections', 'System']);
  assert.deepEqual(portuguese.tabs.map(tab => tab.label),
    ['Plano', 'Contas e categorias', 'Automação', 'Avisos', 'Conexões', 'Sistema']);
  assert.equal(english.schema.find(section => section.id === 'contas').question, 'Which accounts are included?');
  assert.equal(fields.find(v => v.path === 'plano.fixedRatioMax').controlLabel, 'Fixed costs');
  assert.equal(fields.find(v => v.path === 'notify.spending').label, 'Budgeted vs Actual');
  const roles = fields.find(v => v.path === 'contas').rowVars.find(v => v.path === 'papel');
  assert.equal(roles.choiceLabels.reserva, 'Emergency fund');
  const confidence = fields.find(v => v.path === 'llm.autoCategorizeMinConfidence');
  assert.deepEqual(confidence.choices, ['alta', 'média', 'baixa']);
  assert.equal(confidence.choiceLabels['média'], 'Medium');
  assert.deepEqual(fields.find(v => v.path === 'categorias.receitaRecorrente').default, ['💼 Salário Líquido']);
  assert.equal('disabledChoices' in fields.find(v => v.path === 'localization.locale'), false,
    'English is a released choice after F1–F5');
  assert.doesNotMatch(JSON.stringify([english, portuguese]), /schema\.(?:fields|sections|tabs|choices)\./);
  fields.find(v => v.path === 'categorias.receitaRecorrente').default.push('changed');
  confidence.choices.push('changed');
  assert.deepEqual(contracts(schemaForLocale(en)), contracts(portuguese), 'contexts do not share mutable defaults or choices');
});

/** @type {Array<[string, string, any]>} */
const fieldFailures = [
  ['required', 'actual.serverUrl', ''], ['text', 'actual.password', 42],
  ['url', 'actual.serverUrl', 'not a URL'], ['connectionUrl', 'actual.serverUrl', 'http://public.example.com'],
  ['enum', 'localization.locale', 'fr'], ['boolean', 'llm.suggestPayees', 'true'],
  ['number', 'email.smtpPort', '587'], ['minimum', 'email.smtpPort', 0], ['maximum', 'email.smtpPort', 65536],
  ['percentMinimum', 'plano.fixedRatioMax', -0.1], ['percentMaximum', 'plano.expectedRealReturn', 0.25],
  ['textList', 'pluggy.itemIds', [1]], ['referenceList', 'categorias.fixos', {}],
  ['reference', 'categorias.reserva', 42], ['referenceId', 'categorias.reserva', { rotulo: 'Original' }],
  ['referenceLabel', 'categorias.reserva', { id: 'x' }],
  ['referenceType', 'categorias.reserva', { id: 'x', rotulo: 'Original', tipo: 'category' }],
  ['referenceDuplicate', 'categorias.fixos', ['Original', 'Original']],
  ['categoryId', 'categorias.envelopeDiario', [{ id: 'x' }]],
  ['categoryDuplicate', 'categorias.envelopeDiario', [{ id: 'x', rotulo: 'Original' }, { id: 'x', rotulo: 'Original' }]],
  ['hours', 'daemon.syncWindows', '8-18'], ['hour', 'daemon.syncWindows', [24]],
  ['pairs', 'forecast.cadenceFollows', 'Original'], ['pairFields', 'forecast.cadenceFollows', [{}]],
  ['yearMonth', 'actual.envelopeDesde', '2027-13'], ['accounts', 'contas', []],
];

for (const [code, path, value] of fieldFailures) test('localized validation: ' + code, () => {
  const document = setup.baseParameters();
  setPath(document, path, value);
  const english = validateParameters(document, en);
  const portuguese = validateParameters(document, pt);
  assert.deepEqual(english.map(({ message: _message, ...data }) => data),
    portuguese.map(({ message: _message, ...data }) => data));
  assert.ok(english.some(error => error.code === 'config.validation.' + code), JSON.stringify(english));
  assert.doesNotMatch(JSON.stringify(english), /\{\{|config:validation/);
});

/** @type {Array<[string, (doc: any) => void]>} */
const groupFailures = [
  ['accountObject', p => { p.contas[0] = null; }],
  ['accountId', p => { delete p.contas[0].id; }], ['accountLabel', p => { delete p.contas[0].rotulo; }],
  ['accountRole', p => { p.contas[0].papel = 'checking'; }],
  ['overdraftMode', p => { p.contas[0].chequeEspecialModo = 'automatic'; }],
  ['overdraftLimit', p => { p.contas[0].chequeEspecialModo = 'manual'; p.contas[0].chequeEspecial = Infinity; }],
  ['debtId', p => { p.contas[0].dividaId = 42; }],
  ['debtRole', p => { p.contas[0].dividaId = 'debt-1'; }],
  ['debtDuplicate', p => { p.contas.push({ id: 'loan-1', rotulo: 'Loan 1', papel: 'emprestimo', dividaId: 'debt-1' },
    { id: 'loan-2', rotulo: 'Loan 2', papel: 'emprestimo', dividaId: 'debt-1' }); }],
  ['investmentIds', p => { p.contas[1].investimentoItemIds = [42]; }],
  ['investmentRole', p => { p.contas[0].investimentoItemIds = ['item-1']; }],
  ['investmentDuplicate', p => { p.contas[1].investimentoItemIds = ['item-1']; p.contas[2].investimentoItemIds = ['item-1']; }],
  ['accountIdDuplicate', p => { p.contas[1].id = p.contas[0].id; }],
  ['accountLabelDuplicate', p => { p.contas[1].rotulo = p.contas[0].rotulo; }],
  ['pillarAccountMissing', p => { p.contas.pop(); }],
  ['pillarAccountMultiple', p => { p.contas.push({ id: 'fund-2', rotulo: 'Fund 2', papel: 'reserva' }); }],
  ['budget', p => { p.actual.budgetId = ''; p.actual.budgetName = ''; }],
  ['vapidKeys', p => { p.webpush = { enable: true, subject: 'mailto:test@example.com' }; }],
  ['vapidSubject', p => { p.webpush = { enable: true, publicKey: 'synthetic', privateKey: 'synthetic', subject: 'invalid' }; }],
  ['pillarTotal', p => { p.plano.fixedRatioMax = 0.9055; }],
];

for (const [code, change] of groupFailures) test('localized account/cross-field validation: ' + code, () => {
  const document = setup.baseParameters();
  change(document);
  const english = validateParameters(document, en);
  const portuguese = validateParameters(document, pt);
  assert.deepEqual(english.map(({ message: _message, ...data }) => data),
    portuguese.map(({ message: _message, ...data }) => data));
  const error = english.find(error => error.code === 'config.validation.' + code);
  assert.ok(error, JSON.stringify(english));
  if (code === 'pillarTotal') {
    assert.deepEqual(error.params, { basisPoints: 11055 });
    assert.match(error.message, /110\.55%/);
    assert.match(portuguese.find(e => e.code === error.code).message, /110,55%/);
  }
  if (code === 'pillarAccountMissing') assert.match(error.message, /Emergency fund/);
});

test('legacy scalar/hour validators return strings and respect explicit contexts and serial units', () => {
  const spec = schemaForLocale(en).schema.flatMap(s => s.vars).find(v => v.path === 'actual.serverUrl');
  assert.match(spec.validate('http://public.example.com'), /Use https/);
  assert.equal(validateValue({ path: 'x', type: 'percent', max: 0.125 }, 0.3, en), 'Maximum 12.5% (0.125 in the file).');
  assert.equal(validateValue({ path: 'x', type: 'percent', max: 0.125 }, 0.3), 'Máximo 12,5% (0.125 no arquivo).');
  for (const value of ['8-99', '18-8', 'abc']) assert.doesNotMatch(validateHorasCompactas(value, en), /está fora|começa|não é/);
  assert.equal(validateHorasCompactas('8-18', en), null);
  assert.equal(validateValue({ path: 'x', type: 'text', validate: () => 'Custom detail' }, 'value', en), 'Custom detail');
});

test('editor context localizes GET and failed PUT, with secrets and previous preference preserved', () => {
  setup.writeParameters({ localization: { locale: 'pt-BR' } });
  const original = fs.readFileSync(setup.parametersFile(), 'utf8');
  const payload = readForEditor(en);
  assert.deepEqual(payload.tabs, schemaForLocale(en).tabs);
  assert.equal(payload.tabs[0].label, 'Plan');
  assert.equal(payload.values.actual.password, undefined);
  assert.equal(payload.secrets['actual.password'], true);
  /** @type {Record<string, any>} */
  const proposed = { ...payload.values, localization: { locale: 'en' } };
  proposed.actual.password = payload.keepSentinel;
  proposed.plano.expectedRealReturn = 0.25;
  const result = applyEdit(proposed, pt);
  assert.equal(result.ok, false);
  assert.match(result.errors.find(e => e.path === 'plano.expectedRealReturn').message, /Máximo 20%/);
  assert.equal(fs.readFileSync(setup.parametersFile(), 'utf8'), original);
  assert.equal(config.localization.locale, 'pt-BR');
  assert.match(applyEdit([], en).errors[0].message, /JSON object/);
});

test('file recovery localizes errors while retaining missing/invalid/unreadable codes and Portuguese logs', () => {
  const file = setup.parametersFile();
  const cases = /** @type {Array<[string|null, string, RegExp]>} */ ([[null, 'missing', /has not been created/], ['{', 'invalid', /not valid JSON/],
    ['[]', 'invalid', /JSON object at the top level/], ['directory', 'unreadable', /Could not read/]]);
  for (const [content, code, english] of cases) {
    if (fs.existsSync(file)) fs.rmSync(file, { recursive: true, force: true });
    if (content === 'directory') fs.mkdirSync(file);
    else if (content !== null) fs.writeFileSync(file, content);
    config.reloadParameters();
    const errors = readForEditor(en).errors;
    assert.equal(errors[0].code, code);
    assert.match(errors[0].message, english);
    assert.equal(errors.length, 1, 'unreadable file is one actionable error');
    assert.notEqual(errors[0].message, config.configErrors[0].message);
    if (content === 'directory') fs.rmdirSync(file);
  }
});

const ConfigModel = require('../web/configuracao-model.js');
test('configuration model contexts keep money, percentages, advice and search independent', () => {
  const english = ConfigModel.createForLocale(en);
  const portuguese = ConfigModel.createForLocale(pt);
  const decimal = { type: 'percent', default: 0.655 };
  assert.equal(english.sliderText(decimal, 0.655), '65.5%');
  assert.equal(portuguese.sliderText(decimal, 0.655), '65,5%');
  assert.equal(english.sliderText({ type: 'number', default: 6 }, 1), '1 month');
  assert.equal(english.sliderText({ type: 'number', default: 6 }, 6), '6 months');
  const englishSchema = schemaForLocale(en), portugueseSchema = schemaForLocale(pt);
  const values = { 'plano.fixedRatioMax': 0.505, 'plano.guiltFreeRatioMax': 0.3,
    'plano.savingsRatioMin': 0.1, 'plano.investmentRatioMin': 0.1 };
  const totalEn = english.pillarRatioSum(englishSchema.schema, p => values[p]);
  const totalPt = portuguese.pillarRatioSum(portugueseSchema.schema, p => values[p]);
  assert.equal(totalEn.pct, '100.5');
  assert.equal(totalPt.pct, '100,5');
  assert.deepEqual([totalEn.over, totalPt.over], [true, true]);
  assert.match(totalEn.text, /base income.*exceeds 100%/);
  assert.equal(english.describeValue({ type: 'money' }, -150050), en.fmt.fmtBRL(-150050));
  assert.equal(english.describeValue({ type: 'boolean' }, false), 'no');
  assert.equal(portuguese.describeValue({ type: 'boolean' }, false), 'não');
  const neutralSteps = { dismissed: [], items: [
    { id: 'fixos', facts: {} }, { id: 'aporte-reserva', facts: { categoryResolved: false } },
    { id: 'aporte-investimentos', facts: { categoryResolved: true } },
  ] };
  const nextEn = english.nextStepsView(neutralSteps, englishSchema.schema, false);
  const nextPt = portuguese.nextStepsView(neutralSteps, portugueseSchema.schema, false);
  assert.deepEqual(nextEn.pending.map(x => x.action), nextPt.pending.map(x => x.action));
  assert.match(nextEn.pending[1].title, /Emergency fund/);
  assert.match(nextEn.pending[2].consequence, /No scheduled contribution/);
  assert.match(nextPt.pending[1].title, /Reserva/);
  const searchEn = english.buildSearchIndex(englishSchema.schema, englishSchema.tabs);
  const searchPt = portuguese.buildSearchIndex(portugueseSchema.schema, portugueseSchema.tabs);
  assert.match(searchEn.find(x => x.path === 'plano.savingsTarget').where, /Advanced/);
  assert.match(searchPt.find(x => x.path === 'plano.savingsTarget').where, /Avançado/);
  assert.match(searchEn.find(x => x.path === 'plano.safetyMargin').where, /Daily spending allowance/);
  assert.match(searchPt.find(x => x.path === 'plano.safetyMargin').where, /Folga diária/);
  assert.equal(english.searchSettings(searchEn, 'overdraft')[0].target, 'contas');
  assert.equal(english.CONSENT_STATE_LABEL.revoked, 'Revoked');
  assert.equal(portuguese.CONSENT_STATE_LABEL.revoked, 'Revogado');
});

test('localized account changes name fields and counts without exposing secrets or changing ids', () => {
  const models = [ConfigModel.createForLocale(en), ConfigModel.createForLocale(pt)];
  const before = { contas: [{ id: 'account-a', rotulo: 'Conta <A>', papel: 'corrente' }] };
  const after = { contas: [{ id: 'account-a', rotulo: 'Conta <A>', papel: 'reserva' },
    { id: 'account-b', rotulo: 'Conta <B>', papel: 'investimento' }] };
  const schema = [{ vars: [{ path: 'contas', type: 'accounts', label: 'Accounts' }] }];
  const changes = models.map(m => m.collectChanges(schema, before, after));
  assert.match(changes[0][0].para, /2 accounts.*1 added.*role changed/);
  assert.match(changes[1][0].para, /2 contas.*1 adicionada.*papel alterado/);
  for (const change of changes) assert.doesNotMatch(JSON.stringify(change), /account-a|account-b|Conta <|object Object/);
  assert.equal(models[0].llmModelOptions(null, 'provider-model', { defaultModel: 'default-model' }).note,
    'Loading account models…');
  assert.match(models[0].llmModelOptions({ available: true, models: [] }, 'provider-model', { defaultModel: '' }).options[1].label,
    /unavailable for this account/);
});
