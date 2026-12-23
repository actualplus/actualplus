'use strict';
// MCP no transporte HTTP com dois orçamentos: a credencial de um não consulta o outro nem
// revela se ele existe; um erro com segredo não aparece na resposta nem nos logs.
require('./_setup');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { req } = require('./_http-helpers.js');

const SECRET = `segredo-sintetico-http-${process.pid}-${Date.now()}`;
const instances = {};

/** @param {string} label */
function start(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `mcp-orcamento-${label}-`));
  const child = fork(path.join(__dirname, '_mcp-instancia.js'), [label, SECRET], {
    env: { ...process.env, ACTUALPLUS_CACHE_DIR: root }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const instance = { child, root, label, log: '' };
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { instance.log += chunk; });
  return new Promise((resolve, reject) => {
    child.once('message', message => resolve(Object.assign(instance, message)));
    child.once('exit', code => reject(new Error(`instância ${label} saiu com ${code}: ${instance.log}`)));
  });
}

before(async () => { [instances.alfa, instances.beta] = await Promise.all([start('alfa'), start('beta')]); });

after(async () => {
  await Promise.all(Object.values(instances).map(({ child, root }) => new Promise(resolve => {
    child.once('exit', resolve);
    child.send('stop');
  }).then(() => fs.rmSync(root, { recursive: true, force: true }))));
});

function call(instance, token, name, args = {}) {
  return req(instance.port, '/mcp', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
}

const result = async (instance, name, args) => JSON.parse((await call(instance, instance.token, name, args)).body).result;

test('cada credencial consulta só o próprio orçamento', async () => {
  for (const [own, other] of [[instances.alfa, instances.beta], [instances.beta, instances.alfa]]) {
    const listed = await result(own, 'listar_contas');
    assert.deepEqual(listed.structuredContent.rows.map(row => row.id), [`conta-${own.label}`]);
    assert.equal(JSON.stringify(listed).includes(other.label), false);
  }
});

test('credencial do outro orçamento é recusada como um token qualquer', async () => {
  const { alfa, beta } = instances;
  const foreign = await call(beta, alfa.token, 'listar_contas');
  const random = await call(beta, 'token-que-nunca-existiu', 'listar_contas');
  assert.equal(foreign.status, 401);
  assert.equal(foreign.status, random.status);
  assert.equal(foreign.body, random.body);
  assert.equal(foreign.headers['www-authenticate'], random.headers['www-authenticate']);
  assert.equal(foreign.body.includes('alfa'), false);
});

test('ID do outro orçamento responde como ID inexistente', async () => {
  const { alfa } = instances;
  const probes = [
    { name: 'lancamento_origem', args: id => ({ id }), foreignId: 'lancamento-beta', missingId: 'lancamento-zulu' },
    { name: 'historico_saldo', args: id => ({ accountIds: [id] }), foreignId: 'conta-beta', missingId: 'conta-zulu' },
  ];
  for (const { name, args, foreignId, missingId } of probes) {
    const foreign = await result(alfa, name, args(foreignId));
    const missing = await result(alfa, name, args(missingId));
    assert.equal(foreign.isError, true, name);
    // A única diferença possível é o próprio ID que o cliente mandou.
    assert.equal(JSON.stringify(foreign).replaceAll(foreignId, missingId), JSON.stringify(missing), name);
  }
});

test('erro com segredo não aparece na resposta, no log do processo nem no registro de acessos', async () => {
  const { alfa } = instances;
  const response = await call(alfa, alfa.token, 'previsao_saldo');
  assert.equal(JSON.parse(response.body).result.isError, true);
  assert.equal(response.body.includes(SECRET), false);
  // O aviso sai antes da resposta, mas o pipe do filho pode chegar depois dela.
  for (let i = 0; i < 100 && !alfa.log.includes('MCP previsao_saldo'); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.match(alfa.log, /MCP previsao_saldo: Error/);
  assert.equal(alfa.log.includes(SECRET), false);
  const db = new Database(path.join(alfa.root, 'actualplus.sqlite'), { readonly: true });
  let access;
  try {
    access = db.prepare("SELECT cliente, ferramenta, ok FROM mcp_acessos WHERE ferramenta = 'previsao_saldo'").get();
  } finally { db.close(); }
  assert.equal(access.ok, 0);
  assert.equal(access.cliente.includes(SECRET), false);
});
