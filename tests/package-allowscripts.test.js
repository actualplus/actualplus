'use strict';
// O npm 11 só roda o script de instalação de dependência aprovada em
// `allowScripts` (hoje avisa; com `strict-allow-scripts` pula calado). O do
// better-sqlite3 baixa o binário da ABI do Node em uso: pulado, uma troca de
// major do Node deixa o SQLite ilegível. A aprovação é fixada por versão, então
// um bump sem aprovar a versão nova reprova aqui, e não em produção.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pkg = require('../package.json');
/** @type {{packages: Record<string, {version: string, hasInstallScript?: boolean}>}} */
const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8'));

function installScriptPackages() {
  const found = [];
  for (const [where, entry] of Object.entries(lock.packages)) {
    if (!entry.hasInstallScript) continue;
    const name = where.slice(where.lastIndexOf('node_modules/') + 'node_modules/'.length);
    found.push(`${name}@${entry.version}`);
  }
  return found;
}

test('todo script de instalação do lock está aprovado na versão do lock', () => {
  const approved = pkg.allowScripts || {};
  const packages = installScriptPackages();
  assert.ok(packages.includes(`better-sqlite3@${pkg.dependencies['better-sqlite3']}`));
  for (const spec of packages) {
    assert.equal(approved[spec], true, `aprove com: npm install-scripts approve ${spec}`);
  }
});

// Pacote com `binding.gyp` e sem script de instalação ganha um `node-gyp rebuild`
// implícito no npm 11.19, mesmo com `"gypfile": false` — e o lock não marca
// `hasInstallScript`. O better-sqlite3 13 do SDK é assim: traz os binários
// prontos, e o build implícito derrubou o `npm ci` no servidor, que não tem
// compilador. Todo pacote desses precisa de decisão explícita em allowScripts.
test('pacote com binding.gyp tem decisão explícita em allowScripts', () => {
  const approved = pkg.allowScripts || {};
  for (const [where, entry] of Object.entries(lock.packages)) {
    if (!where || !fs.existsSync(path.join(__dirname, '..', where, 'binding.gyp'))) continue;
    const name = where.slice(where.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const spec = `${name}@${entry.version}`;
    assert.ok(spec in approved,
      `${spec} tem binding.gyp: aprove (true) ou negue (false) o build em allowScripts`);
  }
});

test('allowScripts não guarda decisão de versão que saiu do lock', () => {
  const inLock = new Set();
  for (const [where, entry] of Object.entries(lock.packages)) {
    if (!where) continue;
    inLock.add(`${where.slice(where.lastIndexOf('node_modules/') + 'node_modules/'.length)}@${entry.version}`);
  }
  for (const spec of Object.keys(pkg.allowScripts || {})) {
    assert.ok(inLock.has(spec), `${spec} não está no lock: npm install-scripts prune`);
  }
});
