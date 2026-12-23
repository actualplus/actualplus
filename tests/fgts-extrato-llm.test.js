'use strict';
// Extração do extrato do FGTS em PDF pelo LLM: resposta simulada, sem PDF real.
// O LLM só transcreve; o validador aritmético é quem decide.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withLlm, reply } = require('./_llm-harness.js');
const { validateStatement } = require('../actual/fgts-extrato.js');
const { FGTS_STATEMENT_SCHEMA } = require('../integrations/llm/extract-statement.js');

const DOC = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'fgts', 'extrato-exemplo.json'), 'utf8'));
const PDF = Buffer.from('%PDF-1.4\ntexto sintético\n%%EOF');

test('FGTS: o PDF vai como documento, com o prompt e o esquema no texto', async () => {
  await withLlm({ respond: () => reply(JSON.stringify(DOC())) }, async (llm, sent) => {
    const doc = await llm.extractFgtsStatement(PDF);
    assert.deepEqual(doc, DOC());
    assert.deepEqual(validateStatement(doc), []);
    const block = sent[0].messages[0].content.find(b => b.type === 'document');
    assert.equal(Buffer.from(block.source.data, 'base64').equals(PDF), true);
    assert.match(sent[0].system[0].text, /FGTS/);
    assert.match(sent[0].system[0].text, /SALDO ANTERIOR/);
    assert.match(sent[0].system[0].text, /"rescisorio"/);
    assert.doesNotMatch(sent[0].system[0].text, /saldo devedor/i);
  });
});

test('FGTS: o esquema não tem PIS, CPF, carteira de trabalho nem número da conta', () => {
  const keys = JSON.stringify(FGTS_STATEMENT_SCHEMA).toLowerCase();
  for (const forbidden of ['pis', 'cpf', 'carteira', 'ctps', 'conta', 'empregador', 'salario']) {
    assert.equal(keys.includes(forbidden), false, forbidden);
  }
  assert.deepEqual(Object.keys(FGTS_STATEMENT_SCHEMA.properties), ['extratoEm', 'rescisorio', 'linhas']);
});

test('FGTS: documento que não é extrato do FGTS vira resposta vazia e o validador recusa', async () => {
  await withLlm({ respond: () => reply(JSON.stringify({ extratoEm: '2026-10-20', rescisorio: null, linhas: [] })) },
    async llm => {
      assert.ok(validateStatement(await llm.extractFgtsStatement(PDF)).length > 0);
    });
});

test('FGTS: o prompt ensina as descrições que quebram, os sinais e a não guardar dados pessoais', () => {
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'extrato-fgts.prompt'), 'utf8');
  for (const re of [/SAQUE DEP/, /SAQUE JAM/, /AC CRED DIST RESULTADO/, /CREDITO DE JAM/, /115-DEPOSITO/,
    /SALDO ANTERIOR/, /duas linhas|quebr/, /NEGATIV/i, /PIS|CPF/, /VALOR PARA FINS RESCISÓRIOS/]) {
    assert.match(prompt, re);
  }
});

test('FGTS: provedor sem leitura de PDF devolve pdfUnsupported', async () => {
  await withLlm({
    llm: { provider: 'deepseek', deepseek: { apiKey: 'k', model: 'm', fallbackModel: '' } },
    respond: () => { throw new Error('não deveria chamar'); },
  }, async llm => {
    await assert.rejects(llm.extractFgtsStatement(PDF), (/** @type {any} */ e) => e.code === 'pdfUnsupported');
  });
});
