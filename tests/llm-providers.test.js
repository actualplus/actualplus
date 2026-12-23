'use strict';
require('./_setup');

// Principal e reserva: a ordem de uma chamada (modelo principal → modelo alternativo →
// provedor de reserva), o prazo, o backoff por provedor e o formato de cada provedor.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { baseParameters } = require('./_setup');
const { withLlm, reply } = require('./_llm-harness.js');
const { instantBackoff } = require('./_timers.js');

const GROUPS = [{ name: 'Casa', is_income: false, hidden: false, categories: [{ name: '🛒 Mercado' }] }];
const TXN = [{ id: 't1', account: 'Conta', date: '2026-09-20', amount: -1000, notes: 'LOJA', payee: '' }];
const ITENS = JSON.stringify({ itens: [{ n: 1, categoria: '🛒 Mercado', confianca: 'alta' }] });
/** Resposta de chat completions. @param {string} content */
const chat = content => ({ status: 200, body: { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } } });
const erro = (/** @type {number} */ status) => ({ status, body: { error: { message: 'x' } } });

const BACKUP_DEEPSEEK = {
  backupProvider: 'deepseek', deepseek: { apiKey: 'sk-ds', model: 'ds-chat', fallbackModel: '' },
};

/** @param {string} url */
const quem = url => url.includes('anthropic') ? 'anthropic' : url.includes('deepseek') ? 'deepseek'
  : url.includes('localhost') ? 'custom' : 'openai';

test('parameters.json antigo (sem reserva, sem deepseek/custom) segue funcionando no provedor anterior', async () => {
  const antigo = baseParameters().llm;
  delete antigo.backupProvider; delete antigo.deepseek; delete antigo.custom;
  const urls = [];
  await withLlm({ categoryGroups: GROUPS, urls, llm: { backupProvider: undefined, deepseek: undefined, custom: undefined },
    respond: () => reply(ITENS) }, async (llm) => {
    const r = await llm.suggestCategories(TXN);
    assert.equal(r[0].categoryName, '🛒 Mercado');
    assert.deepEqual(urls.map(quem), ['anthropic']);
    const config = require('../config/config.js');
    assert.equal(config.llm.backupProvider, '');
    assert.equal(config.llm.provider, 'anthropic');
  });
});

test('sem 429/5xx a reserva não é chamada; o provedor que respondeu vai ao log, sem o conteúdo do prompt', async () => {
  const urls = []; const logs = [];
  await withLlm({ categoryGroups: GROUPS, urls, logs, llm: BACKUP_DEEPSEEK, respond: () => reply(ITENS) }, async (llm) => {
    await llm.suggestCategories(TXN);
    assert.deepEqual(urls.map(quem), ['anthropic']);
    const linha = logs.find(l => l.includes('anthropic'));
    assert.ok(linha && /classify/.test(linha), `log do provedor: ${logs}`);
    assert.ok(!logs.some(l => l.includes('LOJA')), 'o conteúdo do prompt nunca vai ao log');
  });
});

test('429 no principal: modelo alternativo do principal ANTES da reserva; a reserva responde por último', async t => {
  const urls = []; const models = [];
  instantBackoff(t);
  {
    await withLlm({
      categoryGroups: GROUPS, urls, fallbackModel: 'claude-alt', llm: BACKUP_DEEPSEEK,
      respondUrl: (url, body) => { models.push(body.model); return quem(url) === 'deepseek' ? chat(ITENS) : erro(529); },
    }, async (llm) => {
      const r = await llm.suggestCategories(TXN);
      assert.equal(r[0].categoryName, '🛒 Mercado', 'a resposta da reserva é lida pelo adaptador DELA');
      assert.deepEqual(models.filter((_, i) => quem(urls[i]) !== 'deepseek').every(m => ['claude-opus-5-5', 'claude-alt'].includes(m)), true);
      const ordem = urls.map(quem);
      assert.equal(ordem.at(-1), 'deepseek');
      assert.ok(ordem.indexOf('anthropic') < ordem.indexOf('deepseek'));
      assert.equal(models.at(-1), 'ds-chat', 'a reserva usa o modelo dela');
      assert.ok(models.includes('claude-alt'), 'o alternativo foi tentado antes da reserva');
    });
  }
});

test('erro de rede e timeout do principal acionam a reserva', async () => {
  for (const code of ['ECONNREFUSED', 'ETIMEDOUT']) {
    const urls = [];
    await withLlm({ categoryGroups: GROUPS, urls, llm: BACKUP_DEEPSEEK,
      respondUrl: url => { if (quem(url) !== 'deepseek') throw Object.assign(new Error(code), { code }); return chat(ITENS); },
    }, async (llm) => {
      const r = await llm.suggestCategories(TXN);
      assert.equal(r[0].categoryName, '🛒 Mercado', code);
      assert.equal(quem(urls.at(-1)), 'deepseek');
    });
  }
});

test('erro de requisição (400, chave inválida) NÃO aciona a reserva e fica no aviso', async () => {
  for (const status of [400, 401]) {
    const urls = []; const warns = [];
    await withLlm({ categoryGroups: GROUPS, urls, warns, llm: BACKUP_DEEPSEEK, respond: () => erro(status) }, async (llm) => {
      const r = await llm.suggestCategories(TXN);
      assert.equal(r, null);
      assert.deepEqual(urls.map(quem), ['anthropic'], `HTTP ${status}: só o principal`);
      assert.ok(warns.some(w => w.includes(String(status))), 'o erro fica no aviso');
    });
  }
});

test('principal em backoff vai direto para a reserva; reserva em backoff também é pulada', async () => {
  const urls = [];
  await withLlm({ categoryGroups: GROUPS, urls, llm: BACKUP_DEEPSEEK, backoff: { down: new Set(['anthropic']) },
    respondUrl: () => chat(ITENS) }, async (llm) => {
    await llm.suggestCategories(TXN);
    assert.deepEqual(urls.map(quem), ['deepseek']);
  });
  const urls2 = []; const warns = [];
  await withLlm({ categoryGroups: GROUPS, urls: urls2, warns, llm: BACKUP_DEEPSEEK, backoff: { down: new Set(['anthropic', 'deepseek']) },
    respond: () => reply(ITENS) }, async (llm) => {
    assert.equal(await llm.suggestCategories(TXN), null);
    assert.deepEqual(urls2, [], 'os dois em backoff: nenhuma chamada');
    assert.ok(warns.some(w => /backoff/i.test(w)));
  });
});

test('429 persistente marca backoff só do provedor que o recebeu; sucesso da reserva marca o dela', async t => {
  const backoff = { down: new Set(), failures: [], successes: [] };
  instantBackoff(t);
  {
    await withLlm({ categoryGroups: GROUPS, backoff, llm: BACKUP_DEEPSEEK,
      respondUrl: url => (quem(url) === 'deepseek' ? chat(ITENS) : erro(429)) }, async (llm) => {
      await llm.suggestCategories(TXN);
      assert.deepEqual(backoff.failures, ['anthropic']);
      assert.deepEqual(backoff.successes, ['deepseek']);
    });
  }
});

test('prazo total: cada tentativa recebe o que sobra e a reserva não entra sem saldo (< 60 s)', async t => {
  instantBackoff(t);
  const urls = []; const opts = [];
  await withLlm({
    urls, requestOptions: opts, llm: BACKUP_DEEPSEEK, respondUrl: () => erro(529),
  }, async (llm) => {
    const res = await llm.llmRequest({ task: 'classify', system: 's', user: 'u', deadlineMs: 30_000 });
    assert.equal(res.status, 529);
    assert.deepEqual([...new Set(urls.map(quem))], ['anthropic'], 'sem saldo, a reserva não é tentada');
    assert.ok(opts.every(o => o.timeoutMs <= 30_000), 'o timeout de cada tentativa respeita o prazo');
  });
});

test('prazo total: com saldo, a reserva entra e o tempo gasto não passa do prazo', async t => {
  instantBackoff(t);
  const urls = []; const opts = [];
  await withLlm({
    urls, requestOptions: opts, llm: BACKUP_DEEPSEEK,
    respondUrl: url => (quem(url) === 'deepseek' ? chat(ITENS) : erro(500)),
  }, async (llm) => {
    const res = await llm.llmRequest({ task: 'classify', system: 's', user: 'u', deadlineMs: 120_000 });
    assert.equal(res.status, 200);
    assert.equal(res.provider, 'deepseek');
    assert.ok(opts.every(o => o.timeoutMs <= 120_000));
  });
});

test('Customizado: URL do usuário, sem Authorization sem chave, sem response_format, timeout próprio', async () => {
  const urls = []; const opts = []; const sent = [];
  await withLlm({
    categoryGroups: GROUPS, urls, requestOptions: opts,
    llm: { provider: 'custom', custom: { displayName: '', baseUrl: 'http://localhost:11434/v1', model: 'llama3', apiKey: '', format: 'openai', timeoutSec: 300 } },
    respondUrl: (_url, body) => { sent.push(body); return chat(ITENS); },
  }, async (llm) => {
    const r = await llm.suggestCategories(TXN);
    assert.equal(r[0].categoryName, '🛒 Mercado');
    assert.equal(urls[0], 'http://localhost:11434/v1/chat/completions');
    assert.equal(opts[0].headers.Authorization, undefined);
    assert.equal(opts[0].timeoutMs, 300_000);
    assert.equal(sent[0].model, 'llama3');
    assert.equal(sent[0].response_format, undefined, 'modelo local: sem modo JSON (padrão conservador)');
  });
});

test('DeepSeek como principal: URL oficial, chave própria, modo JSON, modelo escolhido', async () => {
  const urls = []; const opts = []; const sent = [];
  await withLlm({
    categoryGroups: GROUPS, urls, requestOptions: opts,
    llm: { provider: 'deepseek', deepseek: { apiKey: 'sk-ds', model: 'ds-chat', fallbackModel: '' } },
    respondUrl: (_url, body) => { sent.push(body); return chat(ITENS); },
  }, async (llm) => {
    await llm.suggestCategories(TXN);
    assert.equal(urls[0], 'https://api.deepseek.com/chat/completions');
    assert.equal(opts[0].headers.Authorization, 'Bearer sk-ds');
    assert.deepEqual(sent[0].response_format, { type: 'json_object' });
  });
});

test('PDF: provedor sem leitura de PDF (DeepSeek/Customizado) devolve pdfUnsupported em vez de quebrar', async () => {
  for (const provider of ['deepseek', 'custom']) {
    await withLlm({
      llm: { provider, deepseek: { apiKey: 'k', model: 'm', fallbackModel: '' },
        custom: { baseUrl: 'http://localhost:1/v1', model: 'm', apiKey: '', format: 'openai', timeoutSec: 120 } },
      respond: () => { throw new Error('não deveria chamar'); },
    }, async (llm) => {
      await assert.rejects(llm.extractDebtStatement(Buffer.from('%PDF')), (/** @type {any} */ e) => e.code === 'pdfUnsupported');
    });
  }
});

test('PDF: principal sem PDF e reserva Anthropic — a leitura segue pela reserva que lê PDF', async () => {
  const urls = [];
  await withLlm({
    urls,
    llm: { provider: 'deepseek', deepseek: { apiKey: 'k', model: 'm', fallbackModel: '' }, backupProvider: 'anthropic' },
    respond: () => reply('{"contrato":{},"prestacoes":[]}'),
  }, async (llm) => {
    await llm.extractDebtStatement(Buffer.from('%PDF'));
    assert.deepEqual(urls.map(quem), ['anthropic']);
  });
});
