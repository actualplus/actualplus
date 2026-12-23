'use strict';
// @ts-check

/**
 * `window.Charts` do módulo REAL (web/charts.js), carregado num contexto de VM
 * sem DOM. Os harnesses de página trocam só o que precisa de canvas/Chart.js;
 * as funções puras (tinta por contraste, área até o zero) vêm daqui, nunca de
 * uma cópia no stub.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const chartsPath = path.join(__dirname, '..', 'web', 'charts.js');

/** @returns {any} */
function realCharts() {
  const body = { classList: { contains: () => false } };
  /** @type {any} */
  const ctx = { window: {}, document: { body } };
  vm.runInNewContext(fs.readFileSync(chartsPath, 'utf8'), ctx, { filename: chartsPath });
  return ctx.window.Charts;
}

module.exports = { realCharts };
