'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { instantBackoff } = require('./_timers.js');
const { withLlm, reply } = require('./_llm-harness.js');

const TOOLS = [{
  name: 'buscar',
  description: 'Busca lançamentos',
  inputSchema: {
    type: 'object', properties: { termo: { type: 'string' } }, required: ['termo'], additionalProperties: false,
  },
}];
const START = [{ role: 'user', content: 'Quanto gastei no mercado?' }];

/** Resposta do Messages API pedindo ferramentas. @param {Array<[string, string, any]>} calls */
const usa = (...calls) => ({
  status: 200,
  body: {
    content: [{ type: 'text', text: 'Vou consultar.' },
      ...calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input }))],
    usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'tool_use',
  },
});
/** Resposta de chat completions pedindo ferramentas. @param {Array<[string, string, any]>} calls */
const chatUsa = (...calls) => ({
  status: 200,
  body: {
    choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: calls.map(([id, name, input]) => ({
      id, type: 'function', function: { name, arguments: JSON.stringify(input) },
    })) } }],
    usage: { prompt_tokens: 50, completion_tokens: 10 },
  },
});
const chatFim = (/** @type {string} */ content) => ({
  status: 200,
  body: { choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 60, completion_tokens: 8 } },
});
const erro = (/** @type {number} */ status) => ({ status, body: { error: { message: 'x' } } });
const quem = (/** @type {string} */ url) => url.includes('anthropic') ? 'anthropic' : 'deepseek';
const BACKUP_DEEPSEEK = {
  backupProvider: 'deepseek', deepseek: { apiKey: 'sk-ds', model: 'ds-chat', fallbackModel: '' },
};

/** @param {any} llm @param {any} extra */
const roda = (llm, extra) => llm.llmToolLoop({
  task: 'classify', system: 'sys', messages: START, tools: TOOLS, ...extra,
});

test('laço de 2 rodadas: executa a ferramenta, devolve o resultado ao modelo e soma tokens', async () => {
  const respostas = [usa(['t1', 'buscar', { termo: 'mercado' }]), reply('Gastou R$ 10.')];
  const chamadas = [];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const r = await roda(llm, { handlers: { buscar: async (/** @type {any} */ input) => { chamadas.push(input); return [{ valor: 10 }]; } } });
    assert.deepEqual(chamadas, [{ termo: 'mercado' }]);
    assert.equal(r.text, 'Gastou R$ 10.');
    assert.equal(r.rounds, 2);
    assert.equal(r.tokensIn, 1000);
    assert.equal(r.tokensOut, 100);
    assert.equal(r.provider, 'anthropic');
    assert.equal(r.model, 'claude-opus-5-5');
    assert.equal(r.toolTrace.length, 1);
    assert.deepEqual(
      { round: r.toolTrace[0].round, name: r.toolTrace[0].name, input: r.toolTrace[0].input, ok: r.toolTrace[0].ok },
      { round: 1, name: 'buscar', input: { termo: 'mercado' }, ok: true });
    assert.equal(sent[0].tools[0].name, 'buscar');
    const segunda = sent[1].messages;
    assert.equal(segunda.length, 3);
    assert.equal(segunda[1].content[1].type, 'tool_use');
    assert.deepEqual(segunda[2].content, [{ type: 'tool_result', tool_use_id: 't1', content: '[{"valor":10}]' }]);
  });
});

test('ferramenta desconhecida volta como erro ao modelo, sem lançar', async () => {
  const respostas = [usa(['t1', 'apagar', {}]), reply('Não consegui.')];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const r = await roda(llm, { handlers: { buscar: async () => [] } });
    assert.equal(r.text, 'Não consegui.');
    const resultado = sent[1].messages[2].content[0];
    assert.equal(resultado.is_error, true);
    assert.match(resultado.content, /desconhecida.*apagar/);
    assert.equal(r.toolTrace[0].ok, false);
  });
});

test('entrada inválida volta como erro e o handler não roda', async () => {
  const respostas = [usa(['t1', 'buscar', { termo: 5 }]), reply('ok')];
  let rodou = false;
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    await roda(llm, { handlers: { buscar: async () => { rodou = true; return []; } } });
    assert.equal(rodou, false);
    const resultado = sent[1].messages[2].content[0];
    assert.equal(resultado.is_error, true);
    assert.match(resultado.content, /termo.*string/);
  });
});

test('handler que lança vira resultado de erro', async () => {
  const respostas = [usa(['t1', 'buscar', { termo: 'x' }]), reply('ok')];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const r = await roda(llm, { handlers: { buscar: async () => { throw new Error('banco fora'); } } });
    const resultado = sent[1].messages[2].content[0];
    assert.equal(resultado.is_error, true);
    assert.match(resultado.content, /banco fora/);
    assert.equal(r.toolTrace[0].ok, false);
  });
});

test('maxRounds atingido: não executa mais ferramentas e sinaliza', async () => {
  let execucoes = 0;
  await withLlm({ respond: () => usa(['t', 'buscar', { termo: 'x' }]) }, async (llm, sent) => {
    const r = await roda(llm, { maxRounds: 2, handlers: { buscar: async () => { execucoes++; return 'x'; } } });
    assert.equal(r.rounds, 2);
    assert.equal(sent.length, 2);
    assert.equal(execucoes, 1, 'a ferramenta pedida na última rodada não roda');
    assert.equal(r.stopReason, 'max_rounds');
  });
});

test('resultado grande é truncado com aviso', async () => {
  const respostas = [usa(['t1', 'buscar', { termo: 'x' }]), reply('ok')];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    const r = await roda(llm, { maxToolResultChars: 50, handlers: { buscar: async () => 'a'.repeat(500) } });
    const conteudo = sent[1].messages[2].content[0].content;
    assert.ok(conteudo.startsWith('a'.repeat(50)));
    assert.match(conteudo, /truncado.*50.*500/);
    assert.equal(r.toolTrace[0].truncated, true);
  });
});

test('chamadas além do limite por rodada recebem erro, e todas têm resultado', async () => {
  const respostas = [usa(['a', 'buscar', { termo: '1' }], ['b', 'buscar', { termo: '2' }], ['c', 'buscar', { termo: '3' }]), reply('ok')];
  const vistos = [];
  await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
    await roda(llm, { maxCallsPerRound: 2, handlers: { buscar: async (/** @type {any} */ i) => { vistos.push(i.termo); return 'r'; } } });
    assert.deepEqual(vistos, ['1', '2']);
    const resultados = sent[1].messages[2].content;
    assert.deepEqual(resultados.map((/** @type {any} */ b) => b.tool_use_id), ['a', 'b', 'c']);
    assert.equal(resultados[2].is_error, true);
    assert.match(resultados[2].content, /limite/);
  });
});

test('teto de tokens somados: para antes da próxima rodada', async () => {
  await withLlm({ respond: () => usa(['t', 'buscar', { termo: 'x' }]) }, async (llm, sent) => {
    const r = await roda(llm, { maxTotalTokens: 100, handlers: { buscar: async () => 'x' } });
    assert.equal(sent.length, 1);
    assert.equal(r.stopReason, 'token_limit');
    assert.equal(r.tokensIn, 100);
  });
});

test('prazo total esgotado entre rodadas lança erro claro', async t => {
  const respostas = [usa(['t1', 'buscar', { termo: 'x' }]), reply('ok')];
  await withLlm({ respond: () => respostas.shift() }, async (llm) => {
    let agora = 1_000;
    t.mock.method(Date, 'now', () => agora);
    const handlers = { buscar: async () => { agora += 5_000; return 'x'; } };
    await assert.rejects(roda(llm, { deadlineMs: 4_000, handlers }), /prazo/i);
  });
});

test('handler que nunca resolve respeita deadlineMs: lança LLM_DEADLINE e aborta o sinal', async () => {
  const respostas = [usa(['t1', 'buscar', { termo: 'x' }]), reply('ok')];
  await withLlm({ respond: () => respostas.shift() }, async (llm) => {
    /** @type {AbortSignal|undefined} */
    let sinal;
    const handlers = { buscar: (/** @type {any} */ _input, /** @type {AbortSignal} */ signal) => { sinal = signal; return new Promise(() => {}); } };
    const vencida = Symbol('pendente');
    const r = await Promise.race([
      roda(llm, { deadlineMs: 50, handlers }).catch((/** @type {any} */ e) => e),
      new Promise(res => setTimeout(res, 1_000, vencida)),
    ]);
    assert.notEqual(r, vencida, 'o laço ficou pendente');
    assert.equal(r.code, 'LLM_DEADLINE');
    assert.match(r.message, /prazo/i);
    assert.equal(sinal?.aborted, true);
  });
});

test('prazo esgotado antes de um handler: ele não inicia', async t => {
  const respostas = [usa(['t1', 'buscar', { termo: 'a' }], ['t2', 'buscar', { termo: 'b' }]), reply('ok')];
  await withLlm({ respond: () => respostas.shift() }, async (llm) => {
    let agora = 1_000;
    t.mock.method(Date, 'now', () => agora);
    const termos = [];
    const handlers = { buscar: async (/** @type {any} */ input) => { termos.push(input.termo); agora += 5_000; return 'x'; } };
    await assert.rejects(roda(llm, { deadlineMs: 4_000, handlers }), { code: 'LLM_DEADLINE' });
    assert.deepEqual(termos, ['a']);
  });
});

for (const [motivo, extra] of [['max_tokens', {}], ['refusal', {}]]) {
  test(`${motivo} sem ferramentas preserva o stopReason em vez de end_turn`, async () => {
    await withLlm({ respond: () => reply('texto parcial', { stop_reason: motivo }) }, async (llm) => {
      const r = await roda(llm, { handlers: { buscar: async () => [] }, ...extra });
      assert.equal(r.stopReason, motivo);
      assert.equal(r.text, 'texto parcial');
    });
  });
}

test('o prazo restante é repassado a cada rodada', async t => {
  const respostas = [usa(['t1', 'buscar', { termo: 'x' }]), reply('ok')];
  const opcoes = [];
  await withLlm({ requestOptions: opcoes, respond: () => respostas.shift() }, async (llm) => {
    let agora = 1_000;
    t.mock.method(Date, 'now', () => agora);
    await roda(llm, { deadlineMs: 100_000, handlers: { buscar: async () => { agora += 30_000; return 'x'; } } });
    assert.ok(opcoes[0].timeoutMs <= 30_000 && opcoes[1].deadline - agora <= 70_000);
  });
});

test('reserva: falha do principal na 1ª rodada; a conversa segue entre provedores', async t => {
  instantBackoff(t);
  const urls = [];
  let anthropicCalls = 0;
  const respondUrl = (/** @type {string} */ url) => {
    if (quem(url) === 'anthropic') return ++anthropicCalls <= 3 ? erro(529) : reply('Gastou R$ 10.');
    return chatUsa(['call_1', 'buscar', { termo: 'mercado' }]);
  };
  await withLlm({ urls, llm: BACKUP_DEEPSEEK, respondUrl }, async (llm, sent) => {
    const r = await roda(llm, { handlers: { buscar: async () => 'R$ 10' } });
    assert.equal(r.text, 'Gastou R$ 10.');
    assert.equal(r.provider, 'anthropic');
    assert.equal(r.rounds, 2);
    const final = sent.at(-1);
    assert.equal(final.messages[1].content[0].id, 'call_1', 'a chamada da reserva é reenviada no formato do principal');
    assert.equal(final.messages[2].content[0].tool_use_id, 'call_1');
    assert.ok(urls.some(u => quem(u) === 'deepseek'));
  });
});

test('reserva fala chat completions com tools e mensagens role tool', async t => {
  instantBackoff(t);
  const corpos = [];
  const respondUrl = (/** @type {string} */ url, /** @type {any} */ body) => {
    if (quem(url) === 'anthropic') return erro(529);
    corpos.push(body);
    return corpos.length === 1 ? chatUsa(['call_1', 'buscar', { termo: 'x' }]) : chatFim('pronto');
  };
  await withLlm({ llm: BACKUP_DEEPSEEK, respondUrl }, async (llm) => {
    const r = await roda(llm, { handlers: { buscar: async () => 'R$ 10' } });
    assert.equal(r.text, 'pronto');
    assert.equal(r.provider, 'deepseek');
    assert.equal(corpos[0].tools[0].function.name, 'buscar');
    assert.deepEqual(corpos[1].messages.at(-1), { role: 'tool', tool_call_id: 'call_1', content: 'R$ 10' });
  });
});

test('resposta HTTP de erro sem reserva lança com o status', async () => {
  await withLlm({ respond: () => erro(400) }, async (llm) => {
    await assert.rejects(roda(llm, { handlers: {} }), /400/);
  });
});

test('llmRequest sem ferramentas segue igual: user vira uma mensagem e o corpo não leva tools', async () => {
  await withLlm({ respond: () => reply('oi') }, async (llm, sent) => {
    const res = await llm.llmRequest({ task: 'classify', system: 'sys', user: 'olá' });
    assert.equal(res.status, 200);
    assert.deepEqual(sent[0].messages, [{ role: 'user', content: 'olá' }]);
    assert.equal('tools' in sent[0], false);
  });
});

const THINKING = { type: 'thinking', thinking: 'Preciso buscar.', signature: 'EqQBCgIYAhIM-assinatura' };
const REDACTED = { type: 'redacted_thinking', data: 'EmwKAhgBEgy3-cifrado' };
/** Resposta do Messages API com raciocínio antes do tool_use. @param {any[]} blocos */
const usaComRaciocinio = (...blocos) => ({
  status: 200,
  body: {
    content: [...blocos, { type: 'text', text: 'Vou consultar.' },
      { type: 'tool_use', id: 't1', name: 'buscar', input: { termo: 'mercado' } }],
    usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'tool_use',
  },
});

for (const [nome, blocos] of [['thinking', [THINKING]], ['redacted_thinking', [REDACTED]], ['ambos, na ordem', [THINKING, REDACTED]]]) {
  test(`${nome}: a 2ª requisição reenvia os blocos inalterados antes do tool_use`, async () => {
    const respostas = [usaComRaciocinio(...blocos), reply('ok')];
    await withLlm({ respond: () => respostas.shift() }, async (llm, sent) => {
      await roda(llm, { handlers: { buscar: async () => 'R$ 10' } });
      const assistente = sent[1].messages[1];
      assert.equal(assistente.role, 'assistant');
      assert.deepEqual(assistente.content.slice(0, blocos.length), blocos);
      assert.equal(assistente.content.at(-1).type, 'tool_use');
      assert.equal(assistente.content.findIndex(/** @param {any} b */ b => b.type === 'tool_use') >= blocos.length, true);
    });
  });
}

test('troca para a reserva não leva blocos de raciocínio do Anthropic', async t => {
  instantBackoff(t);
  let anthropicCalls = 0;
  const corpos = [];
  const respondUrl = (/** @type {string} */ url, /** @type {any} */ body) => {
    if (quem(url) === 'anthropic') return ++anthropicCalls === 1 ? usaComRaciocinio(THINKING) : erro(529);
    corpos.push(body);
    return chatFim('pronto');
  };
  await withLlm({ llm: BACKUP_DEEPSEEK, respondUrl }, async (llm) => {
    const r = await roda(llm, { handlers: { buscar: async () => 'R$ 10' } });
    assert.equal(r.provider, 'deepseek');
    const texto = JSON.stringify(corpos[0]);
    assert.equal(texto.includes('signature'), false);
    assert.equal(texto.includes('thinking'), false);
    const assistente = corpos[0].messages.find(/** @param {any} m */ m => m.role === 'assistant');
    assert.equal(assistente.tool_calls[0].id, 't1');
  });
});

test('OpenAI: turno do assistente segue só com texto e tool_calls', async () => {
  const respostas = [chatUsa(['call_1', 'buscar', { termo: 'x' }]), chatFim('pronto')];
  const corpos = [];
  const respondUrl = (/** @type {string} */ _url, /** @type {any} */ body) => { corpos.push(body); return respostas.shift(); };
  await withLlm({ llm: { provider: 'openai', openai: { apiKey: 'sk-o', model: 'gpt-x', fallbackModel: '' } }, respondUrl }, async (llm) => {
    await roda(llm, { handlers: { buscar: async () => 'R$ 10' } });
    assert.deepEqual(corpos[1].messages.find(/** @param {any} m */ m => m.role === 'assistant'), {
      role: 'assistant', content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'buscar', arguments: '{"termo":"x"}' } }],
    });
  });
});
