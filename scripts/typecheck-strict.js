#!/usr/bin/env node
'use strict';
// @ts-check
// Typecheck do servidor em modo estrito com catraca por arquivo (flags e regra
// em `typecheck-catraca.js`). Cobre os arquivos do `jsconfig.json`; os testes
// ficam fora da contagem e seguem só na checagem não estrita.

const path = require('node:path');
const { principal } = require('./typecheck-catraca.js');

principal({
  nome: 'estrito do servidor',
  baseline: path.join(__dirname, 'typecheck-strict-baseline.json'),
  tscArgs: ['-p', 'jsconfig.json', '--noEmit', '--strict'],
  contar: arquivo => !arquivo.startsWith('tests/'),
});
