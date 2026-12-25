'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * O bootstrap de teste não pode herdar a configuração pessoal de quem roda a
 * suíte — foi por isso que ele existe. Depois da migração para o
 * parameters.json há DUAS defesas a exercitar, e elas são independentes:
 *
 *   1. `ACTUALPLUS_TEST=1` faz `lib/parameters.js` pular o parse do `.env`, que
 *      hoje só carrega as 8 vars de bootstrap (aqui: AB_DIRECT_DB_PATH).
 *   2. As outras 72 vars simplesmente não são mais lidas do ambiente. Exportar
 *      FIXED_CATEGORIES no shell não tem como chegar à config, venha de onde vier.
 *
 * O teste roda numa cópia da árvore para que o `ENV_PATH` do módulo aponte para
 * um `.env` fabricado, e não para o do desenvolvedor.
 */
test('bootstrap de testes ignora opções pessoais do ambiente e do .env', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-config-isolation-'));
  const tmpConfigDir = path.join(tmpRoot, 'config');
  const tmpTestsDir = path.join(tmpRoot, 'tests');
  const tmpLibDir = path.join(tmpRoot, 'lib');
  fs.mkdirSync(tmpConfigDir);
  fs.mkdirSync(tmpTestsDir);
  fs.mkdirSync(tmpLibDir);

  const tempConfig = path.join(tmpConfigDir, 'config.js');
  const tempSetup = path.join(tmpTestsDir, '_setup.js');
  // config.js carrega o parameters.json por aqui: sem esta cópia o require da
  // árvore temporária não resolve.
  const tempParameters = path.join(tmpLibDir, 'parameters.js');
  // config.js delega a validação ao schema, então ele vem junto.
  const tempSchema = path.join(tmpConfigDir, 'config-schema.js');
  fs.copyFileSync(path.join(__dirname, '..', 'config', 'config.js'), tempConfig);
  fs.copyFileSync(path.join(__dirname, '..', 'config', 'config-schema.js'), tempSchema);
  fs.copyFileSync(path.join(__dirname, '..', 'config', 'config-messages.js'), path.join(tmpConfigDir, 'config-messages.js'));
  for (const name of ['i18n.js', 'i18n-shared.js', 'format-shared.js']) {
    fs.copyFileSync(path.join(__dirname, '..', 'lib', name), path.join(tmpLibDir, name));
  }
  for (const locale of ['en', 'pt-BR']) {
    fs.cpSync(path.join(__dirname, '..', 'locales', locale), path.join(tmpRoot, 'locales', locale), { recursive: true });
  }
  fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(tmpRoot, 'node_modules'), 'dir');
  fs.copyFileSync(path.join(__dirname, '_setup.js'), tempSetup);
  fs.copyFileSync(path.join(__dirname, '..', 'lib', 'parameters.js'), tempParameters);
  fs.copyFileSync(path.join(__dirname, '..', 'lib', 'frontend-credentials.js'), path.join(tmpLibDir, 'frontend-credentials.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'lib', 'localization.js'), path.join(tmpLibDir, 'localization.js'));
  // config.js lista as credenciais que um backup restaurado não trouxe.
  fs.copyFileSync(path.join(__dirname, '..', 'lib', 'segredos-config.js'), path.join(tmpLibDir, 'segredos-config.js'));
  // O registro de instalação mora no banco único.
  for (const name of ['db.js', 'document-store.js', 'escopo-leitura.js', 'sqlite-leitura.js']) {
    fs.copyFileSync(path.join(__dirname, '..', 'lib', name), path.join(tmpLibDir, name));
  }
  fs.cpSync(path.join(__dirname, '..', 'db'), path.join(tmpRoot, 'db'), { recursive: true });
  // config.js consulta o modo demonstração (`lib/demo.js`) na projeção.
  fs.copyFileSync(path.join(__dirname, '..', 'lib', 'demo.js'), path.join(tmpLibDir, 'demo.js'));
  // config.js normaliza `pluggy.vinculos` com o domínio puro dos vínculos.
  fs.mkdirSync(path.join(tmpRoot, 'actual'));
  fs.copyFileSync(path.join(__dirname, '..', 'actual', 'pluggy-links.js'), path.join(tmpRoot, 'actual', 'pluggy-links.js'));
  fs.writeFileSync(path.join(tmpRoot, '.env'), [
    'AB_DIRECT_DB_PATH=/tmp/from-file.sqlite',
    'FIXED_CATEGORIES=Arquivo pessoal',
    'INVESTMENT_TARGET=7777',
  ].join('\n'));

  const previous = { ...process.env };
  Object.assign(process.env, {
    AB_DIRECT_DB_PATH: '/tmp/personal.sqlite',
    FIXED_CATEGORIES: 'Pessoal',
    GUILT_FREE_CATEGORIES: 'Privado',
    INVESTMENT_TARGET: '9999',
    SAVINGS_TARGET: '8888',
    AB_ACCOUNTS: 'private:Conta privada',
  });
  delete require.cache[tempSetup];
  delete require.cache[tempConfig];
  delete require.cache[tempParameters];
  delete require.cache[tempSchema];

  try {
    require(tempSetup);
    const actualBudget = require(tempConfig).actualBudget;
    assert.deepEqual({
      directDbPath: actualBudget.directDbPath,
      fixedCategories: actualBudget.fixedCategories,
      guiltFreeCategories: actualBudget.guiltFreeCategories,
      investmentTarget: actualBudget.investmentTarget,
      savingsTarget: actualBudget.savingsTarget,
      accounts: actualBudget.accounts.map(a => a.name),
    }, {
      directDbPath: '',
      fixedCategories: [],
      guiltFreeCategories: [],
      investmentTarget: 0,
      savingsTarget: 0,
      accounts: ['Test Account', 'Investimentos', 'Economias'],
    });
  } finally {
    delete require.cache[tempSetup];
    delete require.cache[tempConfig];
    delete require.cache[tempParameters];
    delete require.cache[tempSchema];
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
