'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext, resources } = require('../lib/i18n.js');
const { messages } = require('../scripts/check-locales.js');

const pt = createLocaleContext('pt-BR');
const en = createLocaleContext('en');

const catalogs = {
  'pt-BR': Object.fromEntries(Object.entries(resources['pt-BR']).map(([ns, catalog]) => [ns, messages(catalog)])),
  en: Object.fromEntries(Object.entries(resources.en).map(([ns, catalog]) => [ns, messages(catalog)])),
};

const pluralBases = [
  'automacao:summary.aiCount',
  'automacao:page.eligibleValue',
  'automacao:page.queueValue',
  'automacao:page.lowConfidence',
  'automacao:page.empty.applied',
  'automacao:page.empty.obsolete',
  'automacao:page.empty.rejected',
  'automacao:page.empty.conflict',
  'automacao:page.empty.newHigh',
  'automacao:page.empty.newMedium',
  'automacao:page.empty.newLow',
  'agendamentos:completed.heading',
  'big4:evolution.periods',
  'big4:footer.average',
  'common:grade.average',
  'config:validation.pillarAccountMultiple',
  'config:meli.sample',
  'contas:transactions.preview',
  'contas:debt.annualSample',
  'contas:attention.count',
  'contas:indicator.lagMany',
  'dashboard:agenda.moreOpen',
  'dashboard:today.more',
  'dashboard:agenda.totalRest',
  'emailForecast:divergence.summary',
  'emailForecast:divergence.summaryHtml',
  'executive:alerts.uncategorized',
  'forecast:whatIf.other',
  'forecast:whatIf.changeOther',
  'holerite:irpf.dependents',
  'holerite:rubrics.othersEarning',
  'holerite:rubrics.othersDeduction',
  'insights:spendfree.last90',
  'insights:spendfree.longest',
];

test('every count text has the plural categories each locale needs', () => {
  for (const entry of pluralBases) {
    const [namespace, key] = entry.split(':');
    for (const suffix of ['_zero', '_one', '_many', '_other']) {
      assert.equal(typeof catalogs['pt-BR'][namespace][key + suffix], 'string',
        `pt-BR/${namespace}: falta ${key + suffix}`);
    }
    for (const suffix of ['_zero', '_one', '_other']) {
      assert.equal(typeof catalogs.en[namespace][key + suffix], 'string',
        `en/${namespace}: falta ${key + suffix}`);
    }
  }
});

test('count texts agree in number at zero, one and many', () => {
  assert.equal(pt.t('automacao:page.empty.applied', { count: 0 }), '0 aplicadas');
  assert.equal(pt.t('automacao:page.empty.applied', { count: 1 }), '1 aplicada');
  assert.equal(pt.t('automacao:page.empty.applied', { count: 2 }), '2 aplicadas');
  assert.equal(en.t('automacao:page.empty.applied', { count: 1 }), '1 applied');
  assert.equal(en.t('automacao:page.empty.applied', { count: 2 }), '2 applied');
  assert.equal(pt.t('automacao:page.empty.newHigh', { count: 1 }), '1 nova de confiança alta');
  assert.equal(pt.t('agendamentos:completed.heading', { count: 1 }), 'Concluídos · 1');
  assert.equal(pt.t('big4:evolution.periods', { period: '2026', count: 1 }), '2026 · 1 período completo analisado.');
  assert.equal(pt.t('big4:footer.average', { amount: 'R$ 1', count: 1 }), 'Receita média meses completos: R$ 1/mês · 1 mês completo');
  assert.equal(pt.t('common:grade.average', { count: 1, amount: 'R$ 1' }), 'média de 1 mês: R$ 1');
  assert.equal(pt.t('config:validation.pillarAccountMultiple', { count: 1, role: 'Reserva' }),
    '1 conta com papel "Reserva"; só pode haver uma.');
  assert.equal(pt.t('contas:attention.count', { count: 1 }), '1 cartão exige atenção');
  assert.equal(pt.t('contas:transactions.preview', { shown: 1, count: 1 }), '1 de 1 lançamento no mês');
  assert.equal(pt.t('contas:transactions.preview', { shown: 2, count: 10 }), '2 de 10 lançamentos no mês');
  assert.equal(pt.t('emailForecast:divergence.summary', { count: 1, basis: 'acima do orçado', amount: 'R$ 1' }),
    '1 categoria projeta gastar acima do orçado: R$ 1 no total.');
  assert.equal(pt.t('forecast:whatIf.other', { count: 1 }), '1 categoria desligada');
  assert.equal(pt.t('forecast:whatIf.changeOther', { count: 1 }), '1 mudança');
  assert.equal(pt.t('holerite:rubrics.othersEarning', { count: 1 }), 'Outros vencimentos (1 item)');
  assert.equal(pt.t('holerite:rubrics.othersDeduction', { count: 1 }), 'Outros descontos (1 item)');
  assert.equal(pt.t('insights:spendfree.longest', { count: 1 }), 'Maior sequência em 1 dia');
  assert.equal(pt.t('insights:spendfree.last90', { count: 1 }), 'Último 1 dia');
});

test('old plural abbreviations are gone from the corrected keys', () => {
  const keys = [
    'config:save.fieldErrors',
    'contas:debt.overdueLegacy',
    'contas:investments.source',
    'holerite:natures.applied',
    'forecast:grade.transition',
    'emailForecast:transition.body',
    'notifications:errors.pluggyOutage.title',
  ];
  for (const entry of keys) {
    const [namespace, key] = entry.split(':');
    for (const [locale, catalog] of Object.entries(catalogs)) {
      for (const [name, text] of Object.entries(catalog[namespace])) {
        if (name !== key && !name.startsWith(key + '_')) continue;
        assert.doesNotMatch(text, /\((s|es)\)/, `${locale}/${namespace}: ${name} ainda usa (s)/(es)`);
      }
    }
  }
  assert.equal(pt.t('config:save.fieldErrors', { count: 1 }), '1 campo com problema.');
  assert.equal(pt.t('config:save.fieldErrors', { count: 2 }), '2 campos com problema.');
  assert.equal(pt.t('contas:debt.overdueLegacy', { count: 1 }), '1 parcela atrasada');
  assert.equal(pt.t('contas:investments.source', { count: 1, updated: '' }), 'Fonte: 1 posição');
  assert.equal(pt.t('holerite:natures.applied', { code: 'X', count: 1 }), 'Tipo do código X atualizado em 1 holerite.');
  assert.equal(pt.t('forecast:grade.transition', { count: 1, first: 'jan', last: 'fev' }),
    'Há 1 mês entre jan e fev; esses valores não financiam o Envelope e continuam disponíveis para rollback.');
  assert.match(pt.t('emailForecast:transition.body', { title: 'T', count: 1, months: 1, first: 'jan', last: 'fev' }),
    /^T Há 1 mês entre jan e fev\./);
  assert.equal(pt.t('emailForecast:oneoffs.months'), 'Meses');
  assert.equal(pt.t('notifications:errors.pluggyOutage.title', { count: 1 }), '⚠️ Pluggy fora do ar — 1 conexão');
  assert.equal(pt.t('notifications:errors.pluggyOutage.title', { count: 2 }), '⚠️ Pluggy fora do ar — 2 conexões');
  assert.equal(pt.t('contas:updated.day', { count: 1 }), 'atualizado há 1 dia');
});

test('glossary keeps one name per concept', () => {
  assert.equal(pt.t('navigation:tabs.dashboard'), 'Dashboard');
  assert.equal(en.t('navigation:tabs.dashboard'), 'Dashboard');
  assert.equal(pt.t('dashboard:salary.info'), 'Sobre a folga até o salário');
  assert.equal(pt.t('dashboard:salary.resultLine', { value: 'R$ 10' }), 'Folga até o salário R$ 10');
  assert.equal(en.t('dashboard:salary.resultLine', { value: 'R$ 10' }), 'Allowance until payday R$ 10');
  assert.equal(pt.t('pergunte:suggestions.3'), 'Quanto tenho de folga até o próximo salário?');
  assert.equal(pt.t('dashboard:recent.title'), 'Últimas transações');
  assert.equal(pt.t('dashboard:today.title'), 'Últimas transações');
  assert.equal(pt.t('dashboard:pending.uncategorized', { count: 2 }), '2 lançamentos sem categoria neste mês');
  assert.equal(pt.t('executive:alerts.uncategorized', { count: 2, rate: 0 }), '2 lançamentos sem categoria (0% categorizado)');
  assert.equal(pt.t('automacao:page.eligibleValue', { count: 2 }), '2 lançamentos no orçamento');
  assert.equal(pt.t('contas:transactions.count', { count: 2 }), '2 lançamentos no mês');
  assert.match(pt.t('config:schema.fields.llm.autoCategorize.hint'), /lançamentos sem categoria/);
  assert.doesNotMatch(pt.t('mes:flow.tooltip'), /movimentações contábeis/);
  assert.match(pt.t('mes:flow.tooltip'), /lançamentos/);
  assert.doesNotMatch(pt.t('mes:calendar.tooltip'), /movimentações contábeis/);
  assert.match(pt.t('mes:calendar.tooltip'), /lançamentos/);
  assert.match(pt.t('config:schema.fields.forecast.cadenceFollows.hint'), /Projeção/);
  assert.doesNotMatch(pt.t('config:schema.fields.forecast.cadenceFollows.hint'), /forecast/);
  assert.match(pt.t('forecast:diverg.fundingFactNegative'), /lacuna/);
  assert.match(pt.t('forecast:diverg.noFundingGaps'), /lacunas/);
  assert.equal(pt.t('contas:investments.reconciled'), 'Conciliado');
  assert.match(pt.t('relatorios:cards.xfers.info'), /^Fecha a diferença com o Caixa:/);
  assert.equal(pt.t('navigation:collapseSidebar'), 'Recolher barra lateral');
  assert.equal(pt.t('navigation:expandSidebar'), 'Expandir barra lateral');
  assert.match(pt.t('navigation:descriptions.insights'), /Pagamentos recorrentes/);
  assert.doesNotMatch(pt.t('navigation:descriptions.insights'), /recorrências/);
});

test('Relatórios e Agendamentos em pt-BR usam holerite, nunca folha', () => {
  for (const namespace of ['relatorios', 'agendamentos']) {
    for (const [name, text] of Object.entries(catalogs['pt-BR'][namespace])) {
      assert.doesNotMatch(text, /\bfolhas?\b/i, `pt-BR/${namespace}:${name} usa folha`);
    }
  }
});

test('tooltips are full sentences with capital letter and final period', () => {
  const targets = (namespace, name) => namespace === 'dashboard'
    ? /^pending\..*\.tooltip$|^future\.tooltip$|^salary\.tip_/.test(name)
    : namespace === 'relatorios' && name.startsWith('tips.');
  for (const [locale, namespaces] of Object.entries(catalogs)) {
    for (const [namespace, catalog] of Object.entries(namespaces)) {
      for (const [name, text] of Object.entries(catalog)) {
        if (!targets(namespace, name)) continue;
        assert.match(text, /^[A-ZÀ-ÖØ-ÝΔ0-9]/, `${locale}/${namespace}:${name} não começa em maiúscula`);
        assert.match(text, /\.$/, `${locale}/${namespace}:${name} não termina em ponto`);
      }
    }
  }
});
