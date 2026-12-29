#!/usr/bin/env node
'use strict';
// @ts-check
// Typecheck do frontend (`web/`) com catraca por arquivo (flags e regra em
// `typecheck-catraca.js`).
//
// O web/ entrou no typecheck com erros herdados — quase todos narrowing de DOM
// (`Element` onde o código usa `.value`) e overloads do Chart.js. Consertar tudo
// de uma vez mexeria em toda página. A catraca trava o que existe: arquivo novo
// entra limpo, e arquivo que melhora obriga a baixar o número.

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { principal } = require('./typecheck-catraca.js');

principal({
  nome: 'do web/',
  baseline: path.join(__dirname, 'typecheck-web-baseline.json'),
  contar: arquivo => arquivo.startsWith('web/'),
  tscArgs: ['-p', 'jsconfig.web.json', '--noEmit'],
});

if (!process.exitCode) {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'typecheck-boundary.js')], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}
