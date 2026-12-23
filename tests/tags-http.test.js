'use strict';
// Rotas autenticadas da página de Tags: leitura do catálogo/resumo e o
// gerenciamento do cadastro. Nenhuma leitura pode chamar escrita.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { handleTagsRequest } = require('../daemon/tags-http.js');
const { definicoes } = require('../daemon/ferramentas/modulos/10-pergunte.js');

function fakeService() {
  const calls = [];
  const fail = code => {
    const error = new Error(code);
    /** @type {any} */ (error).code = code;
    throw error;
  };
  return {
    calls,
    catalogo: async input => { calls.push(['catalogo', input]); return { tags: [], coverage: { from: input.from, to: input.to } }; },
    resumo: async input => { calls.push(['resumo', input]); return { tag: { tag: input.tag }, net: 10 }; },
    criar: async input => { calls.push(['criar', input]); return { id: 'tag-nova', tag: input.tag }; },
    renomear: async input => { calls.push(['renomear', input]); return { id: input.id, tag: input.nome, alterados: 2 }; },
    contagem: async input => { calls.push(['contagem', input]); return { count: 7 }; },
    editar: async input => { calls.push(['editar', input]); return { id: input.id, tag: 'Viagem', ...input }; },
    excluir: async input => { calls.push(['excluir', input]); return { id: input.id, tag: 'Viagem' }; },
    fail,
  };
}

/**
 * @param {string} pathname
 * @param {{method?: string, auth?: boolean, body?: any, service?: any, gate?: any}} [options]
 */
async function call(pathname, { method = 'GET', auth = true, body = {}, service = fakeService(), gate = null } = {}) {
  /** @type {any} */ let answer;
  let gateCalls = 0;
  const req = /** @type {any} */ ({ method });
  const matched = await handleTagsRequest(req, /** @type {any} */ ({}), new URL(pathname, 'http://localhost'), {
    authed: () => auth,
    json: (_res, status, data) => { answer = { status, data }; },
    readJson: async () => body,
    service: () => service,
    withWriteGate: gate || (async (_res, operation) => { gateCalls++; return { ok: true, value: await operation() }; }),
  });
  return { matched, ...answer, gateCalls, service };
}

test('autenticação vem antes de qualquer serviço, inclusive nas escritas', async () => {
  const service = fakeService();
  for (const [method, pathname] of [['GET', '/api/tags'], ['GET', '/api/tags/resumo?tag=x'], ['POST', '/api/tags']]) {
    const result = await call(pathname, { method, auth: false, service });
    assert.equal(result.matched, true);
    assert.equal(result.status, 401);
  }
  assert.equal(service.calls.length, 0);
});

test('GET do catálogo repassa período, busca e ocultas, sem tocar em escrita', async () => {
  const result = await call('/api/tags?from=2025-07-01&to=2026-06-30&busca=viagem&ocultas=1');
  assert.equal(result.status, 200);
  assert.equal(result.data.ok, true);
  assert.deepEqual(result.service.calls, [['catalogo', {
    from: '2025-07-01', to: '2026-06-30', busca: 'viagem', incluirOcultas: true,
  }]]);
  assert.equal(result.gateCalls, 0);
});

test('GET do resumo exige a tag e nunca escreve', async () => {
  const missing = await call('/api/tags/resumo');
  assert.equal(missing.status, 400);
  assert.equal(missing.data.error, 'invalid_request');
  const result = await call('/api/tags/resumo?from=2026-06-01&to=2026-06-30&tag=viagem');
  assert.equal(result.status, 200);
  assert.deepEqual(result.service.calls, [['resumo', { from: '2026-06-01', to: '2026-06-30', tag: 'viagem' }]]);
  assert.equal(result.gateCalls, 0);
});

test('POST cria a tag dentro do gate de escrita e valida o corpo', async () => {
  const result = await call('/api/tags', { method: 'POST', body: { tag: 'Nova', color: '#abc' } });
  assert.equal(result.status, 200);
  assert.deepEqual(result.service.calls, [['criar', { tag: 'Nova', color: '#abc' }]]);
  assert.equal(result.gateCalls, 1);

  const extra = await call('/api/tags', { method: 'POST', body: { tag: 'Nova', notes: 'x' } });
  assert.equal(extra.status, 400);
  assert.equal(extra.gateCalls, 0);
});

test('gate ocupado responde 409 e não executa a escrita', async () => {
  const service = fakeService();
  const result = await call('/api/tags', {
    method: 'POST', body: { tag: 'Nova' }, service,
    gate: async (_res, _operation) => ({ ok: false, status: 409, error: 'sdk_busy' }),
  });
  assert.equal(result.status, 409);
  assert.equal(result.data.error, 'sdk_busy');
  assert.equal(service.calls.length, 0);
});

test('conta os lançamentos da tag para o diálogo de excluir, sem escrever', async () => {
  const result = await call('/api/tags/contagem?tag=Viagem');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { ok: true, count: 7 });
  assert.deepEqual(result.service.calls, [['contagem', { tag: 'Viagem' }]]);
  assert.equal(result.gateCalls, 0);
  const missing = await call('/api/tags/contagem');
  assert.equal(missing.status, 400);
  assert.equal(missing.data.error, 'invalid_request');
});

test('renomear exige só id e nome; excluir aceita a opção das transações', async () => {
  const renamed = await call('/api/tags/renomear', { method: 'POST', body: { id: 'tag-viagem', nome: 'Turismo' } });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.service.calls, [['renomear', { id: 'tag-viagem', nome: 'Turismo' }]]);
  assert.equal(renamed.gateCalls, 1);

  const extra = await call('/api/tags/renomear', { method: 'POST', body: { id: 'tag-viagem', nome: 'Turismo', color: '#fff' } });
  assert.equal(extra.status, 400);
  assert.equal(extra.gateCalls, 0);

  const removed = await call('/api/tags/excluir', {
    method: 'POST', body: { id: 'tag-viagem', tambemDasTransacoes: true },
  });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.service.calls, [['excluir', { id: 'tag-viagem', tambemDasTransacoes: true }]]);

  const invalid = await call('/api/tags/excluir', { method: 'POST', body: { id: 'tag-viagem', notes: 'x' } });
  assert.equal(invalid.status, 400);
});

test('escrita parcial informa quantos lançamentos mudaram e mantém o cadastro', async () => {
  const service = fakeService();
  service.excluir = async () => {
    const error = new Error('parcial');
    /** @type {any} */ (error).code = 'partial_write';
    /** @type {any} */ (error).alterados = 3;
    /** @type {any} */ (error).falhas = 1;
    /** @type {any} */ (error).restantes = 2;
    /** @type {any} */ (error).syncPending = true;
    throw error;
  };
  const result = await call('/api/tags/excluir', {
    method: 'POST', body: { id: 'tag-viagem', tambemDasTransacoes: true }, service,
  });
  assert.equal(result.status, 409);
  assert.deepEqual(result.data, {
    ok: false, error: 'partial_write', alterados: 3, falhas: 1, restantes: 2, syncPending: true,
  });
});

test('rename que mudou em outro aparelho responde 409 e não expõe detalhe interno', async () => {
  const service = fakeService();
  service.renomear = async () => {
    const error = new Error('a tag mudou no cadastro; tente de novo');
    /** @type {any} */ (error).code = 'tag_changed';
    throw error;
  };
  const result = await call('/api/tags/renomear', {
    method: 'POST', body: { id: 'tag-viagem', nome: 'Turismo' }, service,
  });
  assert.equal(result.status, 409);
  assert.deepEqual(result.data, { ok: false, error: 'tag_changed' });
});

test('gate ocupado no renomear responde 409 e não executa a escrita', async () => {
  const service = fakeService();
  const result = await call('/api/tags/renomear', {
    method: 'POST', body: { id: 'tag-viagem', nome: 'Turismo' }, service,
    gate: async () => ({ ok: false, status: 409, error: 'tick_in_progress' }),
  });
  assert.equal(result.status, 409);
  assert.deepEqual(result.data, { ok: false, error: 'tick_in_progress' });
  assert.equal(service.calls.length, 0);
});

test('edita cor/descrição/ocultação e exclui só o cadastro', async () => {
  const edited = await call('/api/tags/editar', { method: 'POST', body: { id: 'tag-viagem', hidden: true } });
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.service.calls, [['editar', { id: 'tag-viagem', hidden: true }]]);
  const removed = await call('/api/tags/excluir', { method: 'POST', body: { id: 'tag-viagem' } });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.service.calls, [['excluir', { id: 'tag-viagem' }]]);
});

test('erros do cadastro viram status fechados e sem detalhe interno', async () => {
  /** @type {Array<[string, any, string, number]>} */
  const cases = [
    ['/api/tags', { method: 'POST' }, 'invalid_tag', 400],
    ['/api/tags/editar', { method: 'POST', body: { id: 'x' } }, 'invalid_request', 400],
    ['/api/tags/excluir', { method: 'POST' }, 'invalid_request', 400],
  ];
  for (const [pathname, opts, code, status] of cases) {
    const service = fakeService();
    const name = pathname.endsWith('editar') ? 'editar' : pathname.endsWith('excluir') ? 'excluir' : 'criar';
    service[name] = async () => service.fail(code);
    const result = await call(pathname, { ...opts, service });
    assert.equal(result.status, status, pathname);
    assert.deepEqual(result.data, { ok: false, error: code });
  }
  const duplicate = fakeService();
  duplicate.criar = async () => duplicate.fail('duplicate_tag');
  const result = await call('/api/tags', { method: 'POST', body: { tag: 'Viagem' }, service: duplicate });
  assert.equal(result.status, 409);
  assert.deepEqual(result.data, { ok: false, error: 'duplicate_tag' });

  const invalid = fakeService();
  invalid.catalogo = async () => { throw new Error('invalid_range'); };
  const range = await call('/api/tags?from=2024-01-01&to=2026-06-30', { service: invalid });
  assert.equal(range.status, 422);
  assert.deepEqual(range.data, { ok: false, error: 'invalid_range' });
});

test('métodos e rotas vizinhas não são capturados', async () => {
  const method = await call('/api/tags', { method: 'DELETE' });
  assert.equal(method.status, 405);
  const other = await call('/api/tagsomething');
  assert.equal(other.matched, false);
  const resumoPost = await call('/api/tags/resumo', { method: 'POST', body: { tag: 'x' } });
  assert.equal(resumoPost.status, 405);
});

test('o gerenciamento de tags não é exposto pelo MCP', () => {
  assert.equal(definicoes.some(tool => ['criar_tag', 'editar_tag', 'excluir_tag', 'ocultar_tag', 'cadastrar_tag'].includes(tool.name)), false);
  assert.equal(definicoes.some(tool => tool.name === 'listar_tags'), true);
  const roots = ['daemon/mcp-server.js', 'daemon/pergunte-tools.js', 'daemon/ferramentas'];
  for (const root of roots) {
    const target = path.join(__dirname, '..', root);
    const files = fs.statSync(target).isDirectory()
      ? fs.readdirSync(target).filter(name => name.endsWith('.js')).map(name => path.join(target, name))
      : [target];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      assert.equal(/tags-(?:http|manage|service)/.test(source), false, file);
    }
  }
});

test('cadastro de transações lê somente tags registradas, sem consultar histórico', async () => {
  const { createTagsService } = require('../daemon/tags-service');
  const service = createTagsService({
    loadApi: async () => ({ getTags: async () => [{ id: 'via', tag: 'viagem' }] }),
    transactions: () => { throw new Error('histórico indisponível'); },
    notes: {},
  });
  const result = await call('/api/tags/cadastro', { service });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.tags.map(({ tag, registered }) => [tag, registered]), [['viagem', true]]);
});
