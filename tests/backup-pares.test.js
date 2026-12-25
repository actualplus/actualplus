'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const { spawnSync } = require('child_process');
const { allVars } = require('../config/config-schema.js');
const { MARCA, removerSegredos, restaurarSegredos } = require('../lib/segredos-config.js');

test('todo segredo do schema declara o seu par, ou que não tem', () => {
  const caminhos = new Set(allVars().map(v => v.path));
  const declaracoes = allVars().flatMap(v => [v, ...(v.rowVars || [])]).filter(v => v.secret);
  assert.ok(declaracoes.length >= 10);
  for (const spec of declaracoes) {
    assert.ok(Array.isArray(spec.pairedWith), `${spec.path} sem pairedWith`);
    for (const par of spec.pairedWith) assert.ok(caminhos.has(par), `${spec.path}: ${par}`);
  }
});

const ler = (doc, caminho) => caminho.split('.').reduce((no, parte) => no?.[parte], doc);
function por(doc, caminho, valor) {
  const partes = caminho.split('.');
  let no = doc;
  for (const parte of partes.slice(0, -1)) no = (no[parte] ??= {});
  if (valor === undefined) delete no[partes.at(-1)];
  else no[partes.at(-1)] = valor;
  return doc;
}

const PARES = [
  ['webpush.privateKey', 'webpush.publicKey'],
  ['llm.custom.apiKey', 'llm.custom.baseUrl'],
  ['llm.openai.apiKey', 'llm.openai.baseUrl'],
  ['email.smtpPass', 'email.smtpHost'],
  ['email.smtpPass', 'email.smtpUser'],
  ['pluggy.clientSecret', 'pluggy.clientId'],
  ['actual.password', 'actual.serverUrl'],
  ['actual.apiKey', 'actual.serverUrl'],
  ['actual.password', 'actual.budgetName'],
];

/** Cópia (sem segredo) com um destino e arquivo vivo com outro e a credencial atual. */
function cenario(segredo, campo, naCopia, noVivo) {
  const antigo = por(por({}, campo, naCopia), segredo, 'segredo-antigo');
  return {
    copia: removerSegredos(antigo),
    vivo: por(por({}, campo, noVivo), segredo, 'segredo-atual'),
  };
}

for (const [segredo, campo] of PARES) {
  test(`${segredo} com ${campo} igual: mantém a credencial atual sem perguntar`, () => {
    const { copia, vivo } = cenario(segredo, campo, 'https://a.test', 'https://a.test');
    const r = restaurarSegredos(copia, vivo);
    assert.deepEqual(r.conflitos, []);
    assert.equal(ler(r.documento, segredo), 'segredo-atual');
  });

  for (const [caso, naCopia, noVivo] of [
    ['divergente', 'https://a.test', 'https://b.test'],
    ['ausente no vivo', 'https://a.test', undefined],
    ['ausente na cópia', undefined, 'https://b.test'],
  ]) {
    test(`${segredo} com ${campo} ${caso}: recusa, e cada escolha leva um par só`, () => {
      const { copia, vivo } = cenario(segredo, campo, naCopia, noVivo);
      const recusa = restaurarSegredos(copia, vivo);
      assert.equal(recusa.documento, null);
      assert.ok(recusa.conflitos[0].campos.includes(campo));
      assert.ok(recusa.conflitos[0].credenciais.includes(segredo));
      assert.doesNotMatch(JSON.stringify(recusa), /segredo-|[ab]\.test/);

      const atual = restaurarSegredos(copia, vivo, { escolha: 'atual' });
      assert.equal(ler(atual.documento, campo), noVivo);
      assert.equal(ler(atual.documento, segredo), 'segredo-atual');
      assert.deepEqual(atual.faltantes, []);

      const daCopia = restaurarSegredos(copia, vivo, { escolha: 'copia' });
      assert.equal(ler(daCopia.documento, campo), naCopia);
      assert.equal(ler(daCopia.documento, segredo), undefined);
      assert.deepEqual(daCopia.faltantes, [segredo]);
      assert.deepEqual(daCopia.documento[MARCA], [segredo]);
    });
  }
}

test('destino igual ao padrão do schema não diverge do campo ausente', () => {
  const copia = removerSegredos({ llm: { openai: { apiKey: 'x' } }, email: { smtpPass: 'y' } });
  const vivo = {
    llm: { openai: { apiKey: 'k', baseUrl: 'https://api.openai.com/v1' } },
    email: { smtpPass: 's', smtpPort: 587 },
  };
  assert.deepEqual(restaurarSegredos(copia, vivo).conflitos, []);
});

const orcamento = extra => ({ actual: { serverUrl: 'https://a.test', budgetName: 'Casa', ...extra } });

test('budgetId: a cópia não guarda o valor, então não há como provar que é o mesmo', () => {
  const copia = removerSegredos(orcamento({ budgetId: 'id-antigo', password: 'p' }));
  const vivo = orcamento({ budgetId: 'id-atual', password: 'atual' });
  const recusa = restaurarSegredos(copia, vivo);
  assert.equal(recusa.documento, null);
  assert.deepEqual(recusa.conflitos[0].campos, ['actual.budgetId']);

  const atual = restaurarSegredos(copia, vivo, { escolha: 'atual' });
  assert.deepEqual(atual.documento.actual, vivo.actual);

  const daCopia = restaurarSegredos(copia, vivo, { escolha: 'copia' });
  assert.deepEqual(daCopia.documento.actual, { serverUrl: 'https://a.test', budgetName: 'Casa' });
  assert.deepEqual(daCopia.faltantes, ['actual.budgetId', 'actual.password']);
});

test('budgetId só de um lado diverge; ausente nos dois não', () => {
  const senha = removerSegredos(orcamento({ password: 'p' }));
  assert.equal(restaurarSegredos(senha, orcamento({ password: 'q', budgetId: 'i' })).documento, null);
  const comId = removerSegredos(orcamento({ password: 'p', budgetId: 'i' }));
  assert.equal(restaurarSegredos(comId, orcamento({ password: 'q' })).documento, null);
  assert.deepEqual(restaurarSegredos(senha, orcamento({ password: 'q' })).conflitos, []);
});

test('cópia antiga, ainda com o budgetId, compara o valor', () => {
  const copia = orcamento({ budgetId: 'i', password: 'p' });
  assert.deepEqual(restaurarSegredos(copia, orcamento({ budgetId: 'i', password: 'q' })).conflitos, []);
  const outro = restaurarSegredos(copia, orcamento({ budgetId: 'j', password: 'q' }),
    { escolha: 'atual' });
  assert.equal(outro.documento.actual.budgetId, 'j');
});

test('sem credencial no arquivo vivo não há o que juntar: vale o destino da cópia', () => {
  const copia = removerSegredos({ llm: { custom: { baseUrl: 'https://a.test', apiKey: 'x' } } });
  const r = restaurarSegredos(copia, { llm: { custom: { baseUrl: 'https://b.test' } } });
  assert.equal(r.documento.llm.custom.baseUrl, 'https://a.test');
  assert.deepEqual(r.faltantes, ['llm.custom.apiKey']);
});

test('a data do secret da Pluggy acompanha o secret mantido', () => {
  const pluggy = (clientSecret, data) => ({
    pluggy: { clientId: 'c', clientSecret, clientSecretCriadoEm: data },
  });
  const copia = removerSegredos(pluggy('velho', '2026-01-01'));
  const r = restaurarSegredos(copia, pluggy('novo', '2026-12-01'));
  assert.equal(r.documento.pluggy.clientSecretCriadoEm, '2026-12-01');
});

const SCRIPT = path.join(__dirname, '..', 'scripts', 'restaurar-parametros.js');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'backup-par-'));

function prepararScript() {
  const dir = tmpDir();
  const copia = path.join(tmpDir(), 'parameters.json');
  const { copia: doc, vivo } = cenario('llm.custom.apiKey', 'llm.custom.baseUrl',
    'https://antigo.test', 'https://atual.test');
  fs.writeFileSync(copia, JSON.stringify(doc));
  const original = JSON.stringify(vivo);
  fs.writeFileSync(path.join(dir, 'parameters.json'), original);
  const rodar = (...opcoes) => spawnSync(process.execPath, [SCRIPT, copia, ...opcoes],
    { env: { ...process.env, ACTUALPLUS_CACHE_DIR: dir }, encoding: 'utf8' });
  const gravado = () => fs.readFileSync(path.join(dir, 'parameters.json'), 'utf8');
  return { dir, original, rodar, gravado };
}

test('script: par divergente não grava nada e lista os campos e as opções, sem valores', () => {
  const { dir, original, rodar, gravado } = prepararScript();
  const r = rodar();
  assert.equal(r.status, 1);
  assert.equal(gravado(), original);
  assert.deepEqual(fs.readdirSync(dir), ['parameters.json']);
  assert.match(r.stderr, /llm\.custom\.baseUrl/);
  assert.match(r.stderr, /llm\.custom\.apiKey/);
  assert.match(r.stderr, /--par=atual/);
  assert.match(r.stderr, /--par=copia/);
  assert.doesNotMatch(r.stdout + r.stderr, /segredo-|\.test\b/);
});

test('script: a escolha explícita grava um par inteiro', () => {
  for (const [opcao, url, chave] of [
    ['--par=atual', 'https://atual.test', 'segredo-atual'],
    ['--par=copia', 'https://antigo.test', undefined],
  ]) {
    const { rodar, gravado } = prepararScript();
    const r = rodar(opcao);
    assert.equal(r.status, 0, r.stderr);
    const { custom } = JSON.parse(gravado()).llm;
    assert.equal(custom.baseUrl, url);
    assert.equal(custom.apiKey, chave);
    assert.doesNotMatch(r.stdout, /segredo-|\.test\b/);
  }
});

test('script: opção desconhecida não grava', () => {
  const { original, rodar, gravado } = prepararScript();
  assert.equal(rodar('--par=outra').status, 1);
  assert.equal(rodar('--forcar').status, 1);
  assert.equal(gravado(), original);
});
