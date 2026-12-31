'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const { createLocaleContext, normalizeLocale, detectLocale, browserResources, browserTarsResources,
  mergeResources, resources, tarsResources, catalogFiles, TARS_BLOCKED_NAMESPACES } = require('../lib/i18n.js');
const { checkLocales, checkUsedKeys, messages } = require('../scripts/check-locales.js');
const legacy = require('../lib/format-shared.js');
const ConfigModel = require('../web/configuracao-model.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

test('language normalization and first-access detection do not accept unknown locales', () => {
  assert.equal(normalizeLocale('pt_BR'), 'pt-BR');
  assert.equal(normalizeLocale('en-GB'), 'en');
  assert.equal(normalizeLocale(' EN_us '), 'en');
  assert.equal(normalizeLocale('fr'), null);
  assert.equal(normalizeLocale('../en'), null);
  assert.equal(normalizeLocale(null), null);
  assert.equal(detectLocale(['fr-FR', 'pt-BR', 'en']), 'pt-BR');
  assert.equal(detectLocale('en-US,en;q=0.9'), 'en');
  assert.equal(detectLocale(['fr']), 'en');
  assert.equal(detectLocale(['pt-PT']), 'pt-BR');
  assert.equal(detectLocale('en;q=0,pt-BR;q=1'), 'pt-BR');
  assert.equal(detectLocale('en;q=0.2,pt-BR;q=0.8'), 'pt-BR');
  assert.throws(() => createLocaleContext('fr'), /Unsupported locale/);
});

test('independent contexts retain language, interpolation, plurals and fallback', () => {
  const en = createLocaleContext('en'), pt = createLocaleContext('pt-BR');
  assert.equal(en.t('pillars.fixed'), 'Fixed costs');
  assert.equal(pt.t('pillars.fixed'), 'Fixos');
  assert.equal(en.t('months', { count: 0, value: '0.0' }), '0.0 months');
  assert.equal(en.t('months', { count: 1, value: '1.0' }), '1.0 month');
  assert.equal(pt.t('months', { count: 2, value: '2,0' }), '2,0 meses');
  assert.equal(pt.t('months', { count: 1000000, value: '1.000.000,0' }), '1.000.000,0 meses');
  assert.equal(en.t('pillars.belowTargetCurrent', { amount: 'R$ 1,234.50' }), 'R$ 1,234.50 left to reach the target');
  const fallback = require('../lib/i18n-shared.js').createLocaleContext('pt-BR', { en: { common: { fallback: 'Available' } }, 'pt-BR': { common: {} } });
  assert.equal(fallback.t('fallback'), 'Available');
  assert.throws(() => en.t('missing'), /Missing translation/);
  assert.equal(en.tSafe('missing'), 'missing', 'tSafe devolve a chave em vez de derrubar a tela');
  assert.equal(en.tSafe('pillars.fixed'), 'Fixed costs');
  assert.equal(pt.tSafe('pillars.fixed'), 'Fixos');
  assert.throws(() => en.t('pillars.belowTargetCurrent'), /Missing interpolation/);
  assert.equal(pt.t('pillars.fixed'), 'Fixos');
  assert.ok(Object.isFrozen(en));
});

test('money, signs, percentages and civil dates change presentation only', () => {
  const en = createLocaleContext('en').fmt, pt = createLocaleContext('pt-BR').fmt;
  assert.equal(en.fmtBRL(123450), 'R$\u00a01,234.50');
  assert.equal(en.fmtSigned(-123450), '−R$\u00a01,234.50');
  assert.equal(en.fmtUSD(123450), 'US$\u00a01,234.50');
  assert.equal(pt.fmtUSD(123450), 'US$\u00a01.234,50');
  assert.equal(en.fmtPercent(0.8241), '82.4%');
  assert.equal(en.fmtDateFull('2026-01-01'), 'Jan 1, 2026');
  assert.equal(en.fmtDayHeader('2026-01-01'), 'Thu, Jan 1');
  assert.equal(en.monthLabel('2026-10', 'long'), 'October 2026');
  assert.equal(en.formatBRLCompact(1234567), 'R$\u00a01.23\u00a0M');
  for (const cents of [0, 15050, -15050, 123456789]) {
    assert.equal(pt.fmtBRL(cents), legacy.fmtBRL(cents));
    assert.equal(pt.fmtSigned(cents), legacy.fmtSigned(cents));
  }
  assert.equal(pt.fmtDateFull('2026-01-01'), legacy.fmtDateFull('2026-01-01'));
  assert.equal(en.liveNetWorth({ onBudget: [{ name: 'Demo', balance: -1200 }, { name: 'Demo USD', balance: 5000 }] }), -1200);
  // Número de meses sem a unidade: a frase da cobertura traz "meses" uma vez
  // só, no fim, e a meta inteira não ganha ",0".
  assert.equal(en.fmtMonthsNumber(2.6), '2.6');
  assert.equal(en.fmtMonthsNumber(6, { trimZero: true }), '6');
  assert.equal(pt.fmtMonthsNumber(2.6), '2,6');
  assert.equal(pt.fmtMonthsNumber(6, { trimZero: true }), '6');
  // A meta inteira também perde o ",0" quando a unidade vem do formatador.
  assert.equal(en.fmtMonths(6, { trimZero: true }), '6 months');
  assert.equal(pt.fmtMonths(6, { trimZero: true }), '6 meses');
  assert.equal(pt.fmtMonths(4.5, { trimZero: true }), '4,5 meses');
});

test('reserve coverage reads the unit once, at the end, in both languages', () => {
  const en = createLocaleContext('en'), pt = createLocaleContext('pt-BR');
  const cov = (ctx, key, current, target) =>
    ctx.t(`dashboard:safety.${key}`, { current, target, count: Number(target.replace(',', '.')) });
  assert.equal(cov(en, 'reserveCoverage', '2.6', '6'), 'covers 2.6 of 6 months');
  assert.equal(cov(pt, 'reserveCoverage', '2,6', '6'), 'cobre 2,6 de 6 meses');
  assert.equal(cov(en, 'reserveCoverage', '0.0', '1'), 'covers 0.0 of 1 month');
  assert.equal(cov(pt, 'reserveCoverage', '0,0', '1'), 'cobre 0,0 de 1 mês');
  assert.equal(cov(en, 'reserveCoverageShort', '0.0', '1'), '0.0 of 1 month');
  assert.equal(cov(pt, 'reserveCoverageShort', '0,0', '1'), '0,0 de 1 mês');
  assert.equal(cov(pt, 'reserveCoverageShort', '2,6', '6'), '2,6 de 6 meses');
  assert.equal(cov(en, 'reserveCoverageShort', '2.6', '6'), '2.6 of 6 months');
  assert.equal(en.t('dashboard:safety.reserveGoalMet', { target: '6', count: 6 }), 'target of 6 months reached');
  assert.equal(pt.t('dashboard:safety.reserveGoalMet', { target: '6', count: 6 }), 'alvo de 6 meses atingido');
  assert.equal(pt.t('dashboard:safety.reserveGoalMet', { target: '1', count: 1 }), 'alvo de 1 mês atingido');
});

test('money input round-trips exactly and rejects malformed or foreign separators', () => {
  const en = createLocaleContext('en'), pt = createLocaleContext('pt-BR');
  for (const ctx of [en, pt]) {
    for (const value of [0, 0.07, 150.5, 1234.56, -1234.56]) {
      const text = ctx.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      assert.deepEqual(ctx.parseNumber(text, { maxDecimals: 2 }), { ok: true, value });
    }
    assert.deepEqual(ctx.parseNumber(''), { ok: true, value: null });
    assert.deepEqual(ctx.parseNumber('1e3'), { ok: false, value: null });
    assert.deepEqual(ctx.parseNumber('Infinity'), { ok: false, value: null });
    assert.deepEqual(ctx.parseNumber('-1', { signed: false }), { ok: false, value: null });
  }
  for (const text of ['150.50', '1,234.56', '1.23', '1,234']) assert.equal(pt.parseNumber(text, { maxDecimals: 2 }).ok, false, text);
  for (const text of ['150,50', '1.234,56', '1,23', '1.234']) assert.equal(en.parseNumber(text, { maxDecimals: 2 }).ok, false, text);
  assert.equal(en.parseNumber('1,234.56', { grouping: false }).ok, false);
});

test('localized pillar status preserves numeric margin and financial verdict', () => {
  const en = createLocaleContext('en').fmt, pt = createLocaleContext('pt-BR').fmt;
  const pillar = { amount: 5000, pct: 0.5, target: 0.7, targetAmount: 7000, ok: true, state: 'ok' };
  const options = { mode: 'cap', isCurrent: true, income: 10000 };
  const a = en.pillarStatus(pillar, options), b = pt.pillarStatus(pillar, options);
  assert.equal(a.text, 'R$\u00a020.00 left before the cap');
  assert.equal(b.text, legacy.pillarStatus(pillar, options).text);
  assert.equal(a.margin, b.margin);
  assert.equal(a.tone, b.tone);
});

test('real UMD browser modules and Node use identical catalogs and formats', () => {
  const browser = vm.createContext({});
  for (const file of ['vendor/i18next.min.js', 'lib/i18n-shared.js', 'lib/format-shared.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), browser);
  }
  vm.runInContext(browserResources(), browser);
  for (const locale of ['en', 'pt-BR']) {
    const node = createLocaleContext(locale);
    const actual = vm.runInContext(`(() => {
      const ctx = ActualI18n.createLocaleContext(${JSON.stringify(locale)}, ActualLocaleResources);
      const fmt = Fmt.createForLocale(ctx);
      return [ctx.t('pillars.fixed'), fmt.fmtBRL(123450), fmt.fmtDateFull('2026-10-09'), fmt.fmtMonths(2)];
    })()`, browser);
    assert.equal(JSON.stringify(actual), JSON.stringify([node.t('pillars.fixed'), node.fmt.fmtBRL(123450), node.fmt.fmtDateFull('2026-10-09'), node.fmt.fmtMonths(2)]));
  }
});

test('catalogs have matching namespaces, keys and interpolation parameters', () => {
  assert.deepEqual(checkLocales(), []);
  assert.ok(Object.keys(resources.en).length > 0);
});

test('every translation key written in a screen source exists in the catalogs', t => {
  assert.deepEqual(checkUsedKeys(), []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-keys-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'page.js');
  fs.writeFileSync(file, [
    "context.t('navigation:openActual_x');",
    "const tr = (key, params) => context.t('sobre:' + key, params);",
    "tr('push.httpError_x'); tr('push.httpError'); tr('push.' + kind);",
    '<span data-locale-text="navigation:nada">',
    'const label = "navigation:tambem.nada";',
  ].join('\n'));
  assert.deepEqual(checkUsedKeys([file]), [
    'page.js: unknown key navigation:openActual_x',
    'page.js: unknown key navigation:nada',
    'page.js: unknown key navigation:tambem.nada',
    'page.js: unknown key sobre:push.httpError_x',
  ]);
});

// ─── Sarcasmo (TARS) ─────────────────────────────────────────────────────────

test('TARS overlay changes only rewritten keys and falls back per key', () => {
  const enBase = createLocaleContext('en'), ptBase = createLocaleContext('pt-BR');
  const enTars = createLocaleContext('en', 'tars'), ptTars = createLocaleContext('pt-BR', 'tars');

  assert.equal(enTars.sarcasmo, 'tars');
  assert.equal(ptTars.sarcasmo, 'tars');
  assert.equal(enBase.sarcasmo, 'desativado');
  assert.notEqual(enTars.t('dashboard:agenda.empty'), enBase.t('dashboard:agenda.empty'));
  assert.notEqual(ptTars.t('dashboard:agenda.empty'), ptBase.t('dashboard:agenda.empty'));
  assert.notEqual(enTars.t('sobre:state.allGood'), enBase.t('sobre:state.allGood'));
  assert.notEqual(ptTars.t('sobre:state.allGood'), ptBase.t('sobre:state.allGood'));
  // Chave sem sobreposição continua no catálogo normal, nos dois idiomas.
  assert.equal(enTars.t('pillars.fixed'), enBase.t('pillars.fixed'));
  assert.equal(ptTars.t('pillars.fixed'), ptBase.t('pillars.fixed'));
  // Chave desconhecida continua falhando: ausente não vira chave crua.
  assert.throws(() => enTars.t('missing.tarsKey'), /Missing translation/);
});

test('mergeResources merges nested objects by leaf, replaces arrays and never mutates catalogs', () => {
  const base = { en: { contas: { a: { x: 'base x', y: 'base y', list: ['base'] }, keep: 'base' } } };
  const overlay = { en: { contas: { a: { x: 'tars x', list: ['tars'] } } } };
  const baseSnapshot = JSON.stringify(base);
  const overlaySnapshot = JSON.stringify(overlay);

  const merged = mergeResources(base, overlay);
  assert.equal(merged.en.contas.a.x, 'tars x');
  assert.equal(merged.en.contas.a.y, 'base y', 'irmã não sobreposta continua no catálogo normal');
  assert.deepEqual(merged.en.contas.a.list, ['tars'], 'array substitui, não concatena');
  assert.equal(merged.en.contas.keep, 'base');
  assert.equal(JSON.stringify(base), baseSnapshot, 'o catálogo base não pode ser mutado');
  assert.equal(JSON.stringify(overlay), overlaySnapshot, 'o catálogo de sobreposição também não muda');
});

test('nested TARS overlay overrides only rewritten leaves', () => {
  const enBase = createLocaleContext('en'), ptBase = createLocaleContext('pt-BR');
  const enTars = createLocaleContext('en', 'tars'), ptTars = createLocaleContext('pt-BR', 'tars');
  assert.equal(enTars.t('contas:syncMessages.busy'), enBase.t('contas:syncMessages.busy'));
  assert.notEqual(enTars.t('contas:syncMessages.done', { name: 'Conta B' }), enBase.t('contas:syncMessages.done', { name: 'Conta B' }));
  const failure = { name: 'Conta B', detail: 'timeout' };
  assert.equal(enTars.t('contas:syncMessages.error', failure), enBase.t('contas:syncMessages.error', failure));
  assert.notEqual(ptTars.t('contas:syncMessages.queued', { name: 'Conta B' }), ptBase.t('contas:syncMessages.queued', { name: 'Conta B' }));
  assert.equal(ptTars.t('contas:syncMessages.failed', failure), ptBase.t('contas:syncMessages.failed', failure));
  const named = { name: 'Mercado' };
  assert.notEqual(enTars.t('transacoes:edit.categoryDone', named), enBase.t('transacoes:edit.categoryDone', named));
  assert.equal(enTars.t('transacoes:edit.empty'), enBase.t('transacoes:edit.empty'));
  assert.notEqual(ptTars.t('transacoes:edit.descriptionDone'), ptBase.t('transacoes:edit.descriptionDone'));
});

test('TARS catalogs only carry values that differ from the original', () => {
  for (const locale of ['en', 'pt-BR']) {
    for (const namespace of Object.keys(tarsResources[locale] || {})) {
      const base = messages(resources[locale][namespace]);
      const overlay = messages(tarsResources[locale][namespace]);
      for (const [key, text] of Object.entries(overlay)) {
        assert.ok(Object.hasOwn(base, key), `${locale}/${namespace}: chave TARS sem original: ${key}`);
        assert.notEqual(text, base[key], `${locale}/${namespace}: ${key} repete o texto original`);
      }
    }
  }
});

test('TARS preserves financial explanations, errors and recovery instructions', () => {
  const critical = {
    dashboard: ['head.available', 'agenda.noteMethod', 'agenda.noteToday', 'credit.endsTip',
      'credit.exhaustedTip', 'credit.attentionTip', 'future.note', 'pending.checkedOn', 'pending.unchecked', 'salary.noteCut'],
    config: ['field.keepSecret', 'field.orphanReference', 'field.restartRequired', 'models.missingNote',
      'models.saveKey', 'save.restart', 'search.prompt', 'sarcasm.hint', 'sarcasm.question'],
    automacao: ['page.context', 'page.toast.operationFailed', 'page.toast.viewFailed', 'page.error.load'],
    contas: ['historicalLimits', 'transactions.loadedAll'],
    insights: ['card.money.tooltip', 'card.outliers.tooltip', 'card.recurring.tooltip'],
    relatorios: ['cards.cash.info', 'cards.grade.info', 'cards.rd.info', 'grade.missingBudget'],
    sobre: ['actual.noResponse', 'system.pluggyNever', 'system.noExtraction', 'push.unsupported'],
  };
  for (const locale of ['en', 'pt-BR']) {
    for (const [namespace, keys] of Object.entries(critical)) {
      const base = messages(resources[locale][namespace]);
      const active = messages(mergeResources(resources, tarsResources)[locale][namespace]);
      for (const key of keys) {
        assert.equal(typeof base[key], 'string', `${namespace}:${key} must exist`);
        assert.equal(active[key], base[key], `${locale}/${namespace}:${key} must remain factual`);
      }
    }
  }
});

test('automacao personality texts join the TARS overlay within the size limit', () => {
  const base = createLocaleContext('en'), tars = createLocaleContext('en', 'tars');
  assert.notEqual(tars.t('automacao:page.toast.applied'), base.t('automacao:page.toast.applied'));
  assert.notEqual(tars.t('automacao:page.empty.history'), base.t('automacao:page.empty.history'));
  const leaves = messages(tarsResources.en.automacao);
  assert.ok(Object.keys(leaves).length > 0 && Object.keys(leaves).length <= 20,
    `automacao tem ${Object.keys(leaves).length} chaves TARS; o limite é 20`);
});

test('TARS and normal catalogs keep identical interpolation parameters', () => {
  for (const locale of ['en', 'pt-BR']) {
    for (const namespace of Object.keys(tarsResources[locale] || {})) {
      const base = messages(resources[locale][namespace]);
      const overlay = messages(tarsResources[locale][namespace]);
      for (const [key, text] of Object.entries(overlay)) {
        assert.ok(Object.hasOwn(base, key), `${locale}/${namespace}: chave TARS sem original: ${key}`);
        const parameters = value => [...new Set([...value.matchAll(/{{\s*([a-zA-Z][\w]*)\s*}}/g)]
          .map(match => match[1]))].sort();
        assert.deepEqual(parameters(text), parameters(base[key]), `${locale}/${namespace}: parâmetros diferem em ${key}`);
      }
    }
  }
});

test('blocked namespaces never receive a TARS catalog file', () => {
  for (const locale of ['en', 'pt-BR']) {
    for (const namespace of TARS_BLOCKED_NAMESPACES) {
      assert.equal(resources[locale][namespace] && tarsResources[locale]?.[namespace], undefined,
        `${locale}/${namespace} não pode ter sobreposição TARS`);
      assert.equal(fs.existsSync(path.join(__dirname, '..', 'locales', locale + '-tars', namespace + '.json')), false,
        `${locale}-tars/${namespace}.json existe em namespace bloqueado`);
    }
  }
});

test('TARS catalogs stay out of the normal browser asset and have their own payload', () => {
  const browser = vm.createContext({ document: { documentElement: { lang: 'pt-BR' } } });
  vm.runInContext(browserResources(), browser);
  assert.equal(vm.runInContext('typeof ActualLocaleTarsResources', browser), 'undefined');
  vm.runInContext(browserTarsResources(), browser);
  assert.equal(vm.runInContext('typeof ActualLocaleTarsResources', browser), 'object');
  for (const file of ['vendor/i18next.min.js', 'lib/i18n-shared.js', 'lib/format-shared.js', 'web/locale.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), browser);
  }
  assert.notEqual(vm.runInContext("Locale.t('dashboard:agenda.empty')", browser),
    vm.runInContext("ActualLocaleResources['pt-BR'].dashboard['agenda.empty']", browser));
  assert.equal(vm.runInContext("Locale.t('pillars.fixed')", browser),
    vm.runInContext("ActualLocaleResources['pt-BR'].common.pillars.fixed", browser));
});

test('server request context follows the persisted sarcasm preference', () => {
  const { requestLocaleContext } = require('../lib/localization.js');
  const { setSarcasm, loadPreferences } = require('../lib/preferences.js');
  const installation = { locale: 'pt-BR', firstAccess: false };
  const baseText = createLocaleContext('pt-BR').t('dashboard:agenda.empty');
  require('./_documentos').forget('preferences');

  assert.equal(loadPreferences().sarcasmo, 'desativado');
  assert.equal(requestLocaleContext(installation).t('dashboard:agenda.empty'), baseText);
  setSarcasm('tars');
  const tars = requestLocaleContext(installation);
  assert.equal(tars.sarcasmo, 'tars');
  assert.notEqual(tars.t('dashboard:agenda.empty'), baseText);
  assert.equal(tars.t('pillars.fixed'), createLocaleContext('pt-BR').t('pillars.fixed'));
});

test('the shell loads the TARS asset only when the mode is on', () => {
  const { renderChrome } = require('../daemon/chrome.js');
  const { _STATIC_MAP } = require('../daemon/http.js');
  const page = context => renderChrome({
    pageKey: 'dashboard', title: 'Dashboard', scripts: [], content: '<p>{{dashboard:agenda.empty}}</p>', context,
  });
  const off = page(createLocaleContext('pt-BR'));
  const on = page(createLocaleContext('pt-BR', 'tars'));
  assert.doesNotMatch(off, /locale-tars-resources\.js/);
  assert.match(on, /src="\/static\/locale-tars-resources\.js"/);
  assert.ok(on.includes(messages(tarsResources['pt-BR'].dashboard)['agenda.empty']), 'shell TARS sem o texto do overlay');
  assert.ok('locale-tars-resources.js' in _STATIC_MAP);
});

test('catalogFiles includes TARS files so their edit invalidates the asset token', () => {
  const files = catalogFiles().map(([name]) => name);
  assert.ok(files.includes('pt-BR-tars/dashboard.json'));
  assert.ok(files.includes('en-tars/sobre.json'));
});

test('catalog guard rejects missing Portuguese plural, missing key and wrong interpolation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-locales-test-'));
  try {
    for (const locale of ['en', 'pt-BR']) fs.mkdirSync(path.join(root, locale));
    const original = { pending_one: '{{count}} payment', pending_other: '{{count}} payments', title: 'Schedule' };
    const translated = { pending_one: '{{count}} pagamento', pending_other: '{{total}} pagamentos' };
    fs.writeFileSync(path.join(root, 'en/common.json'), JSON.stringify(original));
    fs.writeFileSync(path.join(root, 'pt-BR/common.json'), JSON.stringify(translated));
    const errors = checkLocales(root);
    assert.ok(errors.some(error => error.includes('missing plural pending_many')));
    assert.ok(errors.some(error => error.includes('missing key title')));
    assert.ok(errors.some(error => error.includes('parameters differ in pending_other')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('interpolation remains plain text for one escape at the HTML renderer', () => {
  const en = createLocaleContext('en');
  const untrusted = '<img src=x onerror=alert(1)> & category';
  assert.equal(en.t('pillars.belowTargetCurrent', { amount: untrusted }), untrusted + ' left to reach the target');
});

test('standalone chart formatters accept locale without a captured module variable', () => {
  const money = vm.runInNewContext('(' + legacy.formatBRL.toString() + ')');
  const compact = vm.runInNewContext('(' + legacy.formatBRLCompact.toString() + ')');
  const en = createLocaleContext('en').fmt;
  for (const value of [0, 150.50, -1200, 1234567]) {
    assert.equal(money(value, { locale: 'en-US' }), en.formatBRL(value));
    assert.equal(compact(value, { locale: 'en-US' }), en.formatBRLCompact(value));
  }
});

test('localized configuration fields retain cents, ratios, zero and absence', () => {
  for (const locale of ['en', 'pt-BR']) {
    const model = ConfigModel.createForLocale(createLocaleContext(locale));
    for (const cents of [0, 7, 15050, 123456, -123456]) {
      assert.equal(model.fromField({ type: 'money' }, model.toField({ type: 'money' }, cents)), cents);
    }
    for (const ratio of [0, 0.005, 0.07, 0.125, 0.7]) {
      assert.equal(model.fromField({ type: 'percent' }, model.toField({ type: 'percent' }, ratio)), ratio);
    }
    assert.equal(model.toField({ type: 'money' }, null), '');
    assert.equal(model.fromField({ type: 'money' }, ''), null);
    assert.equal(model.fromField({ type: 'percent' }, ''), undefined);
    assert.equal(model.fromControl({ type: 'percent' }, '0.5'), 0.005);
    assert.equal(model.fromControl({ type: 'number' }, '6'), 6);
    assert.throws(() => model.fromField({ type: 'money' }, 'invalid'), RangeError);
    assert.throws(() => model.fromField({ type: 'money' }, '999999999999999999999'), RangeError);
    assert.throws(() => model.fromControl({ type: 'money' }, '1.234'), RangeError);
  }
  assert.throws(() => ConfigModel.createForLocale(createLocaleContext('pt-BR')).fromField({ type: 'money' }, '150.50'), RangeError);
  assert.throws(() => ConfigModel.createForLocale(createLocaleContext('en')).fromField({ type: 'money' }, '150,50'), RangeError);
});

test('the application shell supplies both catalogs and initializes a context without changing legacy helpers', () => {
  const { renderChrome } = require('../daemon/chrome.js');
  const html = renderChrome({ pageKey: 'dashboard', title: 'x', scripts: [], content: '' });
  assert.match(html, /src="\/static\/locale-resources.js"/);
  const browser = vm.createContext({ document: { documentElement: { lang: 'pt-BR' } } });
  vm.runInContext(browserResources(), browser);
  for (const file of ['vendor/i18next.min.js', 'lib/i18n-shared.js', 'lib/format-shared.js', 'web/locale.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), browser);
  }
  assert.equal(vm.runInContext("Locale.t('pillars.fixed')", browser), 'Fixos');
  assert.equal(vm.runInContext('Locale.fmt.fmtBRL(15050)', browser), legacy.fmtBRL(15050));
  assert.equal(vm.runInContext('Fmt.fmtUSD(15050)', browser), legacy.fmtUSD(15050));
  assert.equal(vm.runInContext('ActualLocaleResources.en.common.pillars.fixed', browser), 'Fixed costs');
});

test('a catalog edit changes the asset token used by immutable assets and PWA precache', () => {
  const { _computeAssetToken } = require('../daemon/http.js');
  const files = catalogFiles();
  const a = _computeAssetToken('test', files, fs.readFileSync);
  const b = _computeAssetToken('test', files, file => fs.readFileSync(file, 'utf8') + (file === files[0][1] ? ' ' : ''));
  assert.notEqual(a, b);
});

test('English shell translates navigation, accessibility and titles while preserving routes and active state', () => {
  const { renderChrome, render404, PAGES } = require('../daemon/chrome.js');
  const context = createLocaleContext('en');
  const html = renderChrome({ ...PAGES.configuracao, pageKey: 'configuracao', content: '', context });
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>Actual\+ — Settings<\/title>/);
  assert.match(html, /<h1 class="db-page-title">Settings<\/h1>/);
  assert.match(html, /href="\/configuracao" class="sb-item active" aria-current="page" title="Settings — My money, notifications and connections"/);
  assert.match(html, /href="\/plano"[^>]*title="Conscious Spending Plan — The four pillars against their caps and targets"/);
  assert.match(html, /aria-label="Hide amounts"/);
  assert.match(html, /aria-label="Main navigation"/);
  assert.match(html, /href="\/mais" class="mtab active" aria-current="true"/);
  assert.doesNotMatch(html, /Navegação principal|Recolher barra lateral|<script>|<script\s+(?!src=)/);
  assert.match(render404(context), /Page not found/);
  assert.match(render404(), /Página não encontrada/);
});

test('dataFailed error key selects the page message, not the Transactions namespace', () => {
  const { dataErrorMessage } = require('../web/lib/page.js');
  const ctx = createLocaleContext('en');
  assert.equal(dataErrorMessage({ code: 'dataFailed', errorKey: 'mercado:http.dataFailed' }, ctx),
    'Could not load the indicators.');
  assert.equal(dataErrorMessage({ code: 'dataFailed' }, ctx), 'Could not load data.');
});

test('the cached More-page template stays locale-neutral', () => {
  const { readContent } = require('../daemon/chrome.js');
  const { localizeTemplate } = require('../lib/localized-template.js');
  const template = readContent('mais');
  assert.match(template, /\{\{navigation:pages\.agendamentos\}\}/);
  assert.doesNotMatch(template, />Agendamentos</);
  const enHtml = localizeTemplate(template, createLocaleContext('en'));
  assert.match(enHtml, />Schedules</);
  assert.match(enHtml, />Everything scheduled in Actual and its monthly cost</);
});
