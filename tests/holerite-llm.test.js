'use strict';
// Extração do holerite em PDF pelo LLM: resposta simulada (stub do `request`); nenhum PDF real.
// O mecanismo é o do extrato da dívida, só com outro prompt e outro esquema.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withLlm, reply } = require('./_llm-harness.js');
const { validatePayslip } = require('../actual/holerite.js');
const { PAYSLIP_SCHEMA } = require('../integrations/llm/extract-statement.js');

const DOC = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const PDF = Buffer.from('%PDF-1.4\nconteúdo sintético\n%%EOF');

test('holerite: o PDF vai como documento, com o prompt do holerite e o esquema no texto', async () => {
  await withLlm({ respond: () => reply(JSON.stringify(DOC())) }, async (llm, sent) => {
    const doc = await llm.extractPayslip(PDF);
    assert.deepEqual(doc, DOC());
    assert.deepEqual(validatePayslip(doc), []);
    const block = sent[0].messages[0].content.find(b => b.type === 'document');
    assert.equal(Buffer.from(block.source.data, 'base64').equals(PDF), true);
    assert.match(sent[0].system[0].text, /holerite/i);
    assert.match(sent[0].system[0].text, /"fgtsRecolher"/);
    assert.doesNotMatch(sent[0].system[0].text, /saldo após a última prestação PAGA/);
  });
});

test('holerite: o esquema não tem campo de dado pessoal', () => {
  const keys = Object.keys(PAYSLIP_SCHEMA.properties).join(' ').toLowerCase();
  for (const forbidden of ['nome', 'matricula', 'cpf', 'agencia', 'cargo', 'conta']) assert.equal(keys.includes(forbidden), false, forbidden);
});

test('holerite: documento que não é holerite vira resposta vazia e o validador recusa', async () => {
  const empty = { competencia: '', rubricas: [], totalVencimentos: 0, totalDescontos: 0, liquido: 0 };
  await withLlm({ respond: () => reply(JSON.stringify(empty)) }, async llm => {
    assert.ok(validatePayslip(await llm.extractPayslip(PDF)).length > 0);
  });
});

test('holerite: o esquema pede tipo de folha, parcela, base do IRRF das férias e saldos do rodapé', () => {
  const { properties, required } = PAYSLIP_SCHEMA;
  assert.deepEqual(properties.tipo.enum, ['mensal', 'ferias', 'decimoTerceiro', 'adiantamento', 'plr', 'rescisao', 'outro']);
  for (const f of ['tipo', 'parcela', 'baseIrrfFerias', 'saldosRodape']) assert.ok(required.includes(f), f);
  assert.deepEqual(Object.keys(properties.saldosRodape.items.properties), ['descricao', 'valor']);
});

test('holerite: o prompt ensina o tipo de folha e o saldo do rodapé', () => {
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'holerite.prompt'), 'utf8');
  for (const word of ['decimoTerceiro', 'plr', 'rescisao', 'parcela', 'saldosRodape', 'RODAPÉ', 'baseIrrfFerias']) assert.match(prompt, new RegExp(word));
});

test('holerite: o esquema aceita compensacao e pede períodos de férias; o prompt ensina os dois', () => {
  const { properties, required } = PAYSLIP_SCHEMA;
  assert.ok(properties.rubricas.items.properties.natureza.enum.includes('compensacao'));
  for (const f of ['periodoAquisitivo', 'periodoFruicao', 'dataRetorno']) assert.ok(required.includes(f), f);
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'holerite.prompt'), 'utf8');
  assert.match(prompt, /compensacao/);
  assert.match(prompt, /DEMONSTRATIVO DE PAGAMENTO DE FÉRIAS/);
  assert.match(prompt, /periodoAquisitivo/);
});

test('holerite: esquema pede o banco do crédito; o prompt ensina PLR, 13º, sinal negativo e rodapé ausente', () => {
  const { properties, required } = PAYSLIP_SCHEMA;
  assert.ok(required.includes('bancoCredito'));
  assert.deepEqual(properties.bancoCredito.type, ['string', 'null']);
  assert.deepEqual(properties.saldosRodape.items.properties.valor.type, ['integer', 'null']);
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'holerite.prompt'), 'utf8');
  for (const re of [/Participação Resultados/, /IRRF s\/ PR/, /Pr Desconto Fci/, /1ª parcela 13ºsalário/, /INSS s\/ 13º/,
    /Desconto 1º parc\. 13º pg/, /SINAL NEGATIVO/, /VALOR ABSOLUTO/, /bancoCredito/, /AUSENTE/, /MESMO título/]) assert.match(prompt, re);
});

test('holerite: provedor sem leitura de PDF (DeepSeek/Customizado) devolve pdfUnsupported em vez de quebrar', async () => {
  for (const provider of ['deepseek', 'custom']) {
    await withLlm({
      llm: { provider, deepseek: { apiKey: 'k', model: 'm', fallbackModel: '' },
        custom: { baseUrl: 'http://localhost:1/v1', model: 'm', apiKey: '', format: 'openai', timeoutSec: 120 } },
      respond: () => { throw new Error('não deveria chamar'); },
    }, async (llm) => {
      await assert.rejects(llm.extractPayslip(PDF), (/** @type {any} */ e) => e.code === 'pdfUnsupported');
    });
  }
});

test('holerite: principal sem PDF e reserva Anthropic — a leitura segue pela reserva que lê PDF', async () => {
  const urls = [];
  await withLlm({
    urls,
    llm: { provider: 'deepseek', deepseek: { apiKey: 'k', model: 'm', fallbackModel: '' }, backupProvider: 'anthropic' },
    respond: () => reply(JSON.stringify(DOC())),
  }, async (llm) => {
    assert.deepEqual(await llm.extractPayslip(PDF), DOC());
    assert.deepEqual(urls, ['https://api.anthropic.com/v1/messages']);
  });
});
