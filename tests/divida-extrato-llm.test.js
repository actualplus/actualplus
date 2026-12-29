'use strict';
// Extração do extrato em PDF pelo LLM: resposta simulada (stub do `request`) com o JSON
// dos fixtures; nenhum PDF real. A validação (portão) é a de `actual/contratos-divida.js`.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withLlm, reply } = require('./_llm-harness.js');
const { instantBackoff } = require('./_timers.js');
const { createDebtContractsStore, validateContract } = require('../actual/contratos-divida.js');
const core = require('../actual/divida-extrato.js');
const { createExtractor, STATEMENT_SCHEMA } = require('../integrations/llm/extract-statement.js');
const { emBanco } = require('./_documentos.js');

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'contratos', name), 'utf8'));
const CREDORA = () => fixture('credora-exemplo.json');
const PDF = Buffer.from('%PDF-1.4\nconteúdo sintético\n%%EOF');
const noStore = () => createDebtContractsStore(emBanco(path.join(require('node:os').tmpdir(), `nao-existe-${process.pid}.json`)));
const ledger = () => ({ ledgerAtDate: -180000000, entriesAfter: 0 });

test('extração: stub devolvendo o JSON da credora ⇒ pré-visualização com alvo, razão e lançamento', async () => {
  await withLlm({ respond: () => reply(JSON.stringify(CREDORA())) }, async (llm, sent) => {
    const doc = await llm.extractDebtStatement(PDF);
    assert.deepEqual(doc, CREDORA());
    const { merged, plan } = core.previewStatement({ contaId: 'c1', incoming: doc, store: noStore(), readLedger: ledger });
    const summary = core.summarizePlan(merged, plan);
    assert.equal(summary.target, -180350000);
    assert.equal(summary.ledger, -180000000);
    assert.equal(summary.amount, -350000);
    assert.equal(summary.action, 'post');

    // O que vai à API: o PDF como documento, esquema estruturado, e nada de texto do PDF no log.
    assert.equal(sent.length, 1);
    const content = sent[0].messages[0].content;
    const block = content.find(b => b.type === 'document');
    assert.equal(block.source.media_type, 'application/pdf');
    assert.equal(Buffer.from(block.source.data, 'base64').equals(PDF), true);
    assert.equal(sent[0].output_config?.format, undefined, 'sem saída estruturada: o esquema vai só no texto');
    assert.match(sent[0].system[0].text, /saldo após a última prestação PAGA/);
  });
});

/** Parâmetros com união (tipo em lista ou anyOf), como a API de saída estruturada os conta. */
function countUnions(node) {
  if (Array.isArray(node)) return node.reduce((n, x) => n + countUnions(x), 0);
  if (!node || typeof node !== 'object') return 0;
  const own = Array.isArray(node.type) || node.anyOf ? 1 : 0;
  return own + Object.values(node).reduce((n, x) => n + countUnions(x), 0);
}

test('extração: o pedido real (modelo com saída estruturada) não leva esquema acima do limite de 16 uniões', async () => {
  assert.ok(countUnions(STATEMENT_SCHEMA) > 16, 'o esquema do prompt continua completo');
  await withLlm({ respond: () => reply(JSON.stringify(CREDORA())) }, async (llm, sent) => {
    await llm.extractDebtStatement(PDF);
    const format = sent[0].output_config?.format;
    assert.ok(countUnions(format?.schema) <= 16, `esquema enviado tem ${countUnions(format?.schema)} uniões (limite 16)`);
  });
});

test('extração: tempo limite próprio (leitura do PDF passa de 30 s calada); classificação e leitura seguem no padrão', async () => {
  const requestOptions = [];
  await withLlm({ requestOptions, categoryGroups: [{ name: 'Casa', is_income: false, hidden: false, categories: [{ name: 'Mercado' }] }],
    respond: () => reply(JSON.stringify(CREDORA())) }, async (llm) => {
    await llm.extractDebtStatement(PDF);
    assert.equal(requestOptions[0].timeoutMs, 180_000);
    assert.equal(requestOptions[0].method, 'POST');
  });
  const outras = [];
  await withLlm({ requestOptions: outras, categoryGroups: [{ name: 'Casa', is_income: false, hidden: false, categories: [{ name: 'Mercado' }] }],
    respond: () => reply(JSON.stringify({ itens: [{ n: 1, categoria: 'Mercado', confianca: 'alta' }] })) }, async (llm) => {
    await llm.suggestCategories([{ id: 't1', account: 'Conta', date: '2026-09-20', amount: -1000, notes: 'LOJA', payee: '' }]);
    assert.equal(outras[0].timeoutMs, undefined, 'classificação mantém o padrão de 30 s');
  });
});

test('extração: transcrição não precisa de raciocínio longo — esforço baixo', async () => {
  await withLlm({ respond: () => reply(JSON.stringify(CREDORA())) }, async (llm, sent) => {
    await llm.extractDebtStatement(PDF);
    assert.equal(sent[0].output_config.effort, 'low');
  });
});

test('extração: o JSON pode vir cercado por bloco ```json ou texto', async () => {
  const json = JSON.stringify(CREDORA());
  for (const text of [json, '```json\n' + json + '\n```', 'Segue:\n```\n' + json + '\n```\nFim.']) {
    await withLlm({ respond: () => reply(text) }, async llm => {
      assert.deepEqual(await llm.extractDebtStatement(PDF), CREDORA());
    });
  }
});

test('extração: HTTP de erro leva status e mensagem do provider (truncada) no erro, sem o PDF', async () => {
  const body = { error: { type: 'invalid_request_error', message: 'invalid value '.repeat(100) } };
  await withLlm({ respond: () => ({ status: 400, body }) }, async llm => {
    await assert.rejects(llm.extractDebtStatement(PDF), (/** @type {any} */ e) => {
      assert.equal(e.code, 'llmFailed');
      assert.equal(e.status, 400);
      assert.ok(e.detail.startsWith('invalid_request_error: invalid value'));
      assert.ok(e.detail.length <= 300);
      assert.equal(e.detail.includes(PDF.toString('base64').slice(0, 16)), false);
      assert.equal(e.detail.includes('PDF'), false);
      return true;
    });
  });
});

test('extração: o esquema pede só os campos que o validador conhece, centavos inteiros e null', () => {
  const sample = CREDORA();
  assert.deepEqual(Object.keys(STATEMENT_SCHEMA.properties.contrato.properties).sort(), Object.keys(sample.contrato).sort());
  assert.deepEqual(Object.keys(STATEMENT_SCHEMA.properties.prestacoes.items.properties).sort(), Object.keys(sample.prestacoes[0]).sort());
  assert.deepEqual(STATEMENT_SCHEMA.properties.prestacoes.items.properties.juros.type, ['integer', 'null']);
});

test('extração: prestação que não fecha por R$ 1,00 ⇒ o validador recusa e nada é gravado', async () => {
  const bad = CREDORA();
  bad.prestacoes[1].saldoApos += 100; // R$ 1,00: acima da tolerância
  await withLlm({ respond: () => reply(JSON.stringify(bad)) }, async llm => {
    const doc = await llm.extractDebtStatement(PDF);
    const store = noStore();
    assert.throws(() => core.previewStatement({ contaId: 'c1', incoming: doc, store, readLedger: ledger }),
      (/** @type {any} */ e) => e.code === 'invalid' && /saldo após não fecha/.test(e.errors[0]));
    assert.deepEqual(store.read().contas, {});
  });
});

test('extração: resposta que não é JSON ou cortada no teto vira erro claro', async () => {
  await withLlm({ respond: () => reply('não sei ler isto') }, async llm => {
    await assert.rejects(llm.extractDebtStatement(PDF), (/** @type {any} */ e) => e.code === 'badResponse');
  });
  await withLlm({ respond: () => reply('{"contrato"', { stop_reason: 'max_tokens' }) }, async llm => {
    await assert.rejects(llm.extractDebtStatement(PDF), (/** @type {any} */ e) => e.code === 'badResponse');
  });
  await withLlm({ respond: () => ({ status: 500, body: { error: 'x' } }) }, async llm => {
    await assert.rejects(llm.extractDebtStatement(PDF), (/** @type {any} */ e) => e.code === 'llmFailed');
  });
});

test('extração: provider sem suporte a PDF ⇒ erro claro, sem chamar o LLM', async () => {
  let calls = 0;
  const extract = createExtractor({
    request: async () => { calls++; return { status: 200, body: {} }; },
    adapter: require('../integrations/llm/openai.js'),
    provider: () => 'openai',
  });
  await assert.rejects(extract(PDF), (/** @type {any} */ e) => e.code === 'pdfUnsupported' && e.provider === 'openai'
    && e.message === 'extração de PDF indisponível com o provider openai');
  assert.equal(calls, 0);
});

test('o fixture usado nos stubs é válido (guarda do próprio teste)', () => {
  assert.deepEqual(validateContract(CREDORA()), []);
});

test('extração: sem saída estruturada, o prompt traz o esquema com os campos obrigatórios', async () => {
  const caps = { 'claude-opus-5-5': { effort: { supported: false }, structured_outputs: { supported: false } } };
  await withLlm({ caps, respond: () => reply(JSON.stringify(CREDORA())) }, async (llm, sent) => {
    await llm.extractDebtStatement(PDF);
    assert.equal(sent[0].output_config?.format, undefined);
    const system = sent[0].system[0].text;
    for (const key of [...STATEMENT_SCHEMA.required, ...STATEMENT_SCHEMA.properties.contrato.required,
      ...STATEMENT_SCHEMA.properties.prestacoes.items.required]) {
      assert.ok(system.includes(`"${key}"`), `campo ausente do prompt: ${key}`);
    }
    assert.match(system, /null/);
    assert.match(system, /centavos/);
  });
});

const timeoutError = () => Object.assign(new Error('HTTP request timeout'), { code: 'ETIMEDOUT' });

test('extração: timeout ⇒ uma única tentativa, sem novas tentativas de rede nem fallback, erro de leitura', async () => {
  const requestOptions = [];
  await withLlm({ fallbackModel: 'claude-haiku-5-5', requestOptions, respond: () => { throw timeoutError(); } }, async (llm, sent) => {
    await assert.rejects(llm.extractDebtStatement(PDF), (/** @type {any} */ e) => e.code === 'ETIMEDOUT');
    assert.equal(sent.length, 1, 'sem segundo modelo');
    assert.equal(requestOptions[0].noRetryTimeout, true, 'request() não repete o timeout');
    assert.equal(requestOptions[0].timeoutMs, 180_000);
  });
});

test('extração: 529 seguido de sucesso ainda lê o extrato', async t => {
  instantBackoff(t);
  let n = 0;
  await withLlm({ respond: () => (++n === 1 ? { status: 529, body: {} } : reply(JSON.stringify(CREDORA()))) }, async llm => {
    assert.deepEqual(await llm.extractDebtStatement(PDF), CREDORA());
    assert.equal(n, 2);
  });
});

test('extração: prazo total esgotado pelas tentativas ⇒ para de retentar e não cai no fallback', async t => {
  const delays = instantBackoff(t);
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  await withLlm({ fallbackModel: 'claude-haiku-5-5', respond: () => { now += 120_000; return { status: 529, body: {} }; } }, async (llm, sent) => {
    await assert.rejects(llm.extractDebtStatement(PDF), (/** @type {any} */ e) => e.code === 'llmFailed' && e.status === 529);
    assert.equal(sent.length, 2, 'inicial + 1 nova tentativa; estourou os 240 s, sem fallback');
    assert.deepEqual(delays, [10_000]);
  });
});

test('extração: 429 com espera maior que o saldo ⇒ erro 429 real, sem fallback com saldo mínimo', async t => {
  instantBackoff(t);
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  await withLlm({ fallbackModel: 'claude-haiku-5-5', respond: () => { now += 235_000; return { status: 429, body: {} }; } }, async (llm, sent) => {
    await assert.rejects(llm.extractDebtStatement(PDF), (/** @type {any} */ e) => e.code === 'llmFailed' && e.status === 429);
    assert.equal(sent.length, 1, 'sobram 5 s: sem fallback');
  });
});

test('classificação: timeout continua com as novas tentativas de rede padrão', async () => {
  const requestOptions = [];
  await withLlm({ requestOptions, categoryGroups: [], respond: () => reply('{"itens":[]}') }, async llm => {
    await llm.suggestCategories([]).catch(() => {});
  });
  assert.ok(requestOptions.every(o => !o.noRetryTimeout));
});
