'use strict';
// @ts-check
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/**
 * web/insights.js num contexto de VM, com o mapa das tabelas paginadas exposto:
 * o vazamento do teardown não tem efeito visível, só memória retida.
 * @returns {{tableRows: Map<string, any>, teardown: () => void}}
 */
function load() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'insights.js'), 'utf8')
    .replace(/}\(\)\);\s*$/, `
      globalThis.__insightsTest = { tableRows: _tableRows, teardown: teardownInsights };
    }());`);
  const window = {
    Charts: { destroyChart() {} },
    InsightsModel: { createForLocale: () => ({}) },
    Locale: { t: key => key, number: value => String(value) },
    Pages: {},
  };
  const sandbox = /** @type {any} */ ({
    window,
    document: { getElementById: () => null, addEventListener() {}, removeEventListener() {} },
    clearTimeout() {},
    console,
  });
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.__insightsTest;
}

test('teardown de Insights descarta as linhas das tabelas desmontadas', () => {
  const page = load();
  page.tableRows.set('ins-table-1', { rows: [{}, {}], withDate: true });
  page.tableRows.set('ins-table-2', { rows: [{}], withDate: false });
  page.teardown();
  assert.equal(page.tableRows.size, 0, 'as linhas completas das tabelas não ficam retidas');
});
