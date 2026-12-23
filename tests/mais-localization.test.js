// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const { localizeTemplate } = require('../lib/localized-template');
const { readContent } = require('../daemon/chrome');

test('Mais: navegação e descrições em inglês', () => {
  const context = createLocaleContext('en');
  const html = localizeTemplate(readContent('mais'), context);
  assert.match(html, /<h1 class="phead-month"[^>]*>More<\/h1>/);
  assert.match(html, /All areas beyond the four tabs in the bar\./);
  assert.match(html, /aria-label="Other Actual\+ areas"/);
  assert.match(html, />Day to day</);
  assert.match(html, />Planning</);
  assert.match(html, />Analysis</);
  assert.match(html, />System</);
  assert.match(html, />Automation</);
  assert.match(html, />Schedules</);
  assert.match(html, />Forecast</);
  assert.match(html, />Reports</);
  assert.match(html, />Settings</);
  assert.match(html, />About</);
  assert.match(html, /Rule proposals, conflicts and import integrity/);
  assert.match(html, /Everything scheduled in Actual and its monthly cost/);
  assert.match(html, /Cash for the coming months, budgeted or projected/);
  assert.match(html, /Closed months, month by month/);
  assert.match(html, /Unusual purchases, recurring payments and the cost of money/);
  assert.match(html, /Brazilian indicators next to the data they affect/);
  assert.match(html, /My money, notifications and connections/);
  assert.match(html, /Service status, sent emails and technical details/);
  assert.doesNotMatch(html, /\{\{/);
  assert.doesNotMatch(html, /Dia a dia|Planejamento|Análise|Sistema|Configuração|Agendamentos/);
});

test('Mais: pt-BR continua com os textos de hoje', () => {
  const context = createLocaleContext('pt-BR');
  const html = localizeTemplate(readContent('mais'), context);
  assert.match(html, />Mais</);
  assert.match(html, />Dia a dia</);
  assert.match(html, />Planejamento</);
  assert.match(html, />Análise</);
  assert.match(html, />Sistema</);
  assert.match(html, /Propostas de regra, conflitos e integridade das importações/);
  assert.doesNotMatch(html, /\{\{/);
});
