'use strict';
// Holerite no app: pré-visualizar (LLM + validador, não grava) e aplicar (revalida, não chama o LLM).
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHolerite } = require('../daemon/holerite.js');
const { createPayslipStore } = require('../actual/holerite.js');
const { ExtractionError } = require('../integrations/llm/extract-statement.js');
const { emBanco } = require('./_documentos.js');

const DOC = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const PDF = Buffer.from('%PDF-1.4\nsintético\n%%EOF');
const LOANS = [{ id: 'c1', rotulo: 'Consignado' }];

function make(over = {}) {
  const calls = { extract: 0, changed: 0, logs: [] };
  const store = createPayslipStore(emBanco(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-holerite-')), 'h.json')));
  const svc = createHolerite({
    extract: async () => { calls.extract++; return DOC(); },
    loans: () => LOANS,
    balanceOf: () => -2900000,
    store, dataChanged: () => { calls.changed++; }, log: m => calls.logs.push(m),
    ...over,
  });
  return { svc, calls, store };
}
const allChoices = () => Object.fromEntries(DOC().rubricas.map(r => [r.codigo, { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }]));

test('prévia: totais, rubricas com sugestão, poupança e divergência de saldo; nada é gravado', async () => {
  const { svc, store } = make();
  const r = await svc.preview(PDF);
  assert.equal(r.status, 200);
  assert.equal(r.body.preview.needsConfirmation, true);
  assert.equal(r.body.preview.savings.total, 122000);
  assert.equal(r.body.preview.balanceWarnings[0].diferenca, 100000);
  assert.equal(r.body.preview.rubricas.find(x => x.codigo === '4001').conta, 'c1', 'única conta elegível vem sugerida');
  assert.deepEqual(store.read().holerites, {});
});

test('prévia: holerite que não fecha é recusado com as linhas do validador e o JSON lido', async () => {
  const bad = DOC(); bad.liquido += 100;
  const { svc } = make({ extract: async () => bad });
  const r = await svc.preview(PDF);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'invalid');
  assert.match(r.body.errors[0], /líquido/);
  assert.ok(r.body.payslip);
});

test('prévia: falha do LLM vira 502 e PDF sem suporte vira 422; o log não leva o PDF', async () => {
  const boom = make({ extract: async () => { throw new ExtractionError('llmFailed', 'x', 'p', { status: 500, detail: 'falhou' }); } });
  assert.equal((await boom.svc.preview(PDF)).status, 502);
  assert.match(boom.calls.logs[0], /holerite/);
  const nopdf = make({ extract: async () => { throw new ExtractionError('pdfUnsupported', 'x', 'p'); } });
  assert.equal((await nopdf.svc.preview(PDF)).code, 'pdfUnsupported');
});

test('aplicar: revalida o JSON, grava sem chamar o LLM e avisa que os dados mudaram', async () => {
  const { svc, calls, store } = make();
  const r = await svc.apply(DOC(), allChoices());
  assert.equal(r.status, 200);
  assert.equal(calls.extract, 0);
  assert.equal(calls.changed, 1);
  assert.equal(store.read().holerites['2026-09:mensal'].liquido, 480000);
});

test('aplicar: JSON adulterado que não fecha é recusado e nada grava', async () => {
  const { svc, store, calls } = make();
  const bad = DOC(); bad.rubricas[0].valor += 1;
  const r = await svc.apply(bad, allChoices());
  assert.equal(r.status, 422);
  assert.equal(r.code, 'invalid');
  assert.deepEqual(store.read().holerites, {});
  assert.equal(calls.changed, 0);
});

test('aplicar: sem natureza confirmada em toda rubrica, 422 com os códigos pendentes', async () => {
  const { svc, store } = make();
  const choices = allChoices(); delete choices['2001'];
  const r = await svc.apply(DOC(), choices);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'needsConfirmation');
  assert.deepEqual(r.body.codes, ['2001']);
  assert.deepEqual(store.read().holerites, {});
});

test('recalcular: refaz a prévia com as escolhas atuais, sem LLM e sem gravar', async () => {
  const { svc, calls, store } = make();
  const choices = allChoices();
  choices['2001'] = { natureza: 'outro' };
  const r = await svc.recalculate(DOC(), choices);
  assert.equal(r.status, 200);
  assert.equal(calls.extract, 0);
  assert.equal(r.body.preview.savings.total, 72000, 'previdência reclassificada sai da poupança');
  assert.equal(r.body.preview.rubricas.find(x => x.codigo === '2001').natureza, 'outro');
  assert.equal(r.body.preview.balanceWarnings[0].conta, 'c1');
  assert.deepEqual(store.read().holerites, {});
});

test('recalcular: JSON adulterado é recusado como na prévia', async () => {
  const { svc } = make();
  const bad = DOC(); bad.rubricas[0].valor += 1;
  const r = await svc.recalculate(bad, allChoices());
  assert.equal(r.status, 422);
  assert.equal(r.code, 'invalid');
});

test('prévia e recalcular devolvem tipo e parcela; trocar o tipo no JSON reavalia a substituição', async () => {
  const { svc, store } = make();
  assert.equal((await svc.apply(DOC(), allChoices())).status, 200);
  const first = await svc.preview(PDF);
  assert.equal(first.body.preview.tipo, 'mensal');
  assert.equal(first.body.preview.replaces, true);
  const ferias = { ...DOC(), tipo: 'decimoTerceiro', parcela: 1 };
  const again = svc.recalculate(ferias, allChoices());
  assert.equal(again.body.preview.tipo, 'decimoTerceiro');
  assert.equal(again.body.preview.parcela, 1);
  assert.equal(again.body.preview.replaces, false, 'outro tipo da mesma competência não substitui o mensal');
  assert.equal((await svc.apply(ferias, allChoices())).status, 200);
  assert.deepEqual(Object.keys(store.read().holerites).sort(), ['2026-09:decimoTerceiro', '2026-09:mensal']);
  const bad = svc.recalculate({ ...DOC(), tipo: 'decimoTerceiro', parcela: null }, allChoices());
  assert.equal(bad.status, 422);
});

test('trocar natureza: reaplica aos holerites gravados, avisa o app e não chama a leitura por IA', async () => {
  const { svc, calls, store } = make();
  await svc.apply(DOC(), allChoices());
  calls.changed = 0;
  const r = svc.changeNature({ codigo: '3001', natureza: 'previdencia' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.ok, r.body.holerites], [true, 1]);
  assert.equal(calls.extract, 0);
  assert.equal(calls.changed, 1);
  assert.equal(store.read().holerites['2026-09:mensal'].rubricas.find(x => x.codigo === '3001').natureza, 'previdencia');
});

test('trocar natureza: pedido inválido é 422 e não grava nem avisa', async () => {
  const { svc, calls, store } = make();
  await svc.apply(DOC(), allChoices());
  calls.changed = 0;
  const before = JSON.stringify(store.read());
  for (const bad of [{ codigo: '9999', natureza: 'outro' }, { codigo: '3001', natureza: 'banana' }, { codigo: '3001', natureza: 'consignado' }]) {
    const r = svc.changeNature(bad);
    assert.equal(r.status, 422);
    assert.equal(r.code, 'invalid');
    assert.ok(r.body.errors.length);
  }
  assert.equal(JSON.stringify(store.read()), before);
  assert.equal(calls.changed, 0);
});

test('banco → conta: grava por banco, remove com conta vazia e recusa código inválido', async () => {
  const { svc, store } = make();
  assert.equal(svc.setBank({ banco: '033', conta: 'acc-a' }).status, 200);
  assert.equal(svc.setBank({ banco: '104', conta: 'acc-b' }).status, 200);
  assert.deepEqual(store.read().bancos, { '033': { conta: 'acc-a' }, '104': { conta: 'acc-b' } });
  svc.setBank({ banco: '033', conta: '' });
  assert.deepEqual(store.read().bancos, { '104': { conta: 'acc-b' } });
  assert.equal(svc.setBank({ banco: 'x', conta: 'a' }).status, 422);
});
