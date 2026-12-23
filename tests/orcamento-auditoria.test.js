'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CHAVE_SEM_CONFIG, identidadeDoOrcamento, orcamentosComNome, resolverOrcamento } =
  require('../actual/orcamento-auditoria.js');

test('identidade deriva só da configuração e não muda com a resolução do sync id', () => {
  assert.equal(identidadeDoOrcamento({ budgetId: 'grupo-1', budgetName: 'Casa' }), 'grupo-1');
  assert.equal(identidadeDoOrcamento({ budgetId: '', budgetName: 'Casa' }), 'Casa');
  assert.equal(identidadeDoOrcamento({ budgetId: '  ', budgetName: '  Casa  ' }), 'Casa');
  assert.equal(identidadeDoOrcamento({}), CHAVE_SEM_CONFIG);
});

test('seleção por nome usa exatamente o nome e escolhe um único orçamento', () => {
  const budgets = [
    { name: 'Casa', groupId: 'grupo-casa' },
    { name: 'Casa Envelope', groupId: 'grupo-outro' },
  ];
  assert.deepEqual(orcamentosComNome(budgets, 'Casa'), [budgets[0]]);
  assert.deepEqual(orcamentosComNome(budgets, ' Casa '), [budgets[0]]);
  assert.deepEqual(orcamentosComNome(budgets, 'Outra'), []);
  assert.deepEqual(orcamentosComNome(budgets, ''), []);
});

test('chaves antigas do nome vêm do metadata local; id explícito não aceita alias', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orcamento-auditoria-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'local-casa'));
  fs.writeFileSync(path.join(dir, 'local-casa', 'metadata.json'),
    JSON.stringify({ budgetName: 'Casa', groupId: 'grupo-casa' }));
  // Duas pastas locais do mesmo orçamento (mesmo grupo) continuam sendo um só.
  fs.mkdirSync(path.join(dir, 'local-casa-copia'));
  fs.writeFileSync(path.join(dir, 'local-casa-copia', 'metadata.json'),
    JSON.stringify({ budgetName: 'Casa', groupId: 'grupo-casa' }));
  fs.mkdirSync(path.join(dir, 'local-outra'));
  fs.writeFileSync(path.join(dir, 'local-outra', 'metadata.json'),
    JSON.stringify({ budgetName: 'Outra', groupId: 'grupo-outra' }));
  const porNome = { budgetId: '', budgetName: 'Casa', dataDir: dir };
  assert.deepEqual(resolverOrcamento(porNome),
    { chaves: ['Casa', 'grupo-casa'], ambiguo: false });
  assert.deepEqual(resolverOrcamento({ ...porNome, budgetId: 'grupo-casa' }),
    { chaves: ['grupo-casa'], ambiguo: false },
    'com id explícito o produtor nunca gravou o nome nem aceita alias de outro orçamento');
  assert.deepEqual(resolverOrcamento({ ...porNome, dataDir: path.join(dir, 'nao-existe') }),
    { chaves: ['Casa'], ambiguo: false });
});

test('mesmo nome em grupos diferentes é ambíguo e não vira alias', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orcamento-auditoria-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [pasta, grupo] of [['local-casa-a', 'grupo-a'], ['local-casa-b', 'grupo-b']]) {
    fs.mkdirSync(path.join(dir, pasta));
    fs.writeFileSync(path.join(dir, pasta, 'metadata.json'),
      JSON.stringify({ budgetName: 'Casa', groupId: grupo }));
  }
  const porNome = { budgetId: '', budgetName: 'Casa', dataDir: dir };
  assert.deepEqual(resolverOrcamento(porNome), { chaves: [], ambiguo: true });
  assert.deepEqual(resolverOrcamento({ ...porNome, budgetId: 'grupo-a' }),
    { chaves: ['grupo-a'], ambiguo: false },
    'a seleção explícita desempata e pega só o grupo escolhido');
});
