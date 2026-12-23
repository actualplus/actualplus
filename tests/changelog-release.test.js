'use strict';
// Fragmentos de CHANGELOG (`changelog.d/`) e o script que os junta na seção
// "Não lançado": cada PR acrescenta o seu arquivo, sem editar o CHANGELOG.md
// (que era o ponto de conflito entre PRs paralelos).
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { juntar } = require('../scripts/changelog-release.js');

function repo(fragmentos) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-changelog-'));
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), '# Changelog\n\n## [Não lançado]\n\n- item antigo\n\n## [1.2.0] - 2026-01-01\n\n- versão antiga\n');
  fs.mkdirSync(path.join(root, 'changelog.d'));
  fs.writeFileSync(path.join(root, 'changelog.d', 'README.md'), 'instruções\n');
  for (const [nome, texto] of Object.entries(fragmentos)) fs.writeFileSync(path.join(root, 'changelog.d', nome), texto);
  return root;
}

const ler = root => fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');

test('junta os fragmentos em ordem de nome no topo de "Não lançado" e apaga os arquivos', () => {
  const root = repo({
    '2026-11-21-depois.md': '- mudança de 21/11\n',
    '2026-11-20-antes.md': '- mudança de 20/11\n',
  });
  const resultado = juntar({ root });
  assert.deepEqual(resultado.nomes, ['2026-11-20-antes.md', '2026-11-21-depois.md']);
  const texto = ler(root);
  assert.ok(texto.indexOf('- mudança de 20/11') < texto.indexOf('- mudança de 21/11'));
  assert.ok(texto.indexOf('- mudança de 21/11') < texto.indexOf('- item antigo'));
  assert.ok(texto.includes('## [1.2.0] - 2026-01-01\n\n- versão antiga'));
  assert.deepEqual(fs.readdirSync(path.join(root, 'changelog.d')), ['README.md'], 'só o README fica');
  assert.equal(juntar({ root }).alterado, false, 'sem fragmentos, nada muda');
  assert.equal(ler(root), texto);
});

test('dry-run mostra o resultado e preserva os fragmentos', () => {
  const root = repo({ '2026-11-21-mcp.md': '- ferramenta nova\n' });
  const resultado = juntar({ root, dryRun: true });
  assert.equal(resultado.alterado, true);
  assert.match(resultado.texto, /- ferramenta nova/);
  assert.equal(ler(root).includes('- ferramenta nova'), false);
  assert.ok(fs.existsSync(path.join(root, 'changelog.d', '2026-11-21-mcp.md')));
});

test('sem a seção "Não lançado" o script recusa em vez de adivinhar', () => {
  const root = repo({ '2026-11-21-x.md': '- x\n' });
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0]\n');
  assert.throws(() => juntar({ root }), /Não lançado/);
});
