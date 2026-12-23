'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../actual/captura.js');

const AGORA = new Date('2026-09-20T15:00:00.000Z'); // 12:00 em Brasília

test('valor em formato brasileiro vira centavos positivos, com ou sem símbolo e NBSP', () => {
  const casos = [
    ['R$ 1.234,56', 123456], ['R$1.234,56', 123456], ['R$\u00a01.234,56', 123456],
    ['R$\u202f1.234,56', 123456], ['1.234,56', 123456], ['1234,56', 123456],
    ['1.234', 123400], ['1234', 123400], ['0,01', 1], ['12,3', 1230], ['1.000.000,00', 100000000],
  ];
  for (const [texto, centavos] of casos) assert.equal(core.valorEmCentavos(texto), centavos, String(texto));
  assert.equal(core.valorEmCentavos(12.34), 1234);
});

test('valor inválido é recusado em vez de virar zero ou número torto', () => {
  for (const texto of ['', '   ', 'abc', '0', '0,00', '-1,00', '-R$ 10,00', '1,234', '1.23', '1,2,3', 'R$', null, undefined, {}, [], NaN, -3]) {
    assert.equal(core.valorEmCentavos(texto), null, String(texto));
  }
});

test('data ISO com fuso vira o dia do orçamento em Brasília', () => {
  assert.deepEqual(core.classificarData('2026-09-19T12:00:00-03:00', AGORA),
    { ok: true, dia: '2026-09-19', data: '2026-09-19T12:00:00-03:00' });
  // 02:30 UTC ainda é 23:30 do dia anterior em BRT.
  assert.equal(core.classificarData('2026-09-19T02:30:00Z', AGORA).dia, '2026-09-18');
  assert.equal(core.classificarData('2026-09-19T02:30:00.000Z', AGORA).dia, '2026-09-18');
});

test('data ausente, ilegível, futura ou com mais de 30 dias não recusa a compra', () => {
  assert.deepEqual(core.classificarData(undefined, AGORA), { ok: false, motivo: 'data-ausente' });
  assert.deepEqual(core.classificarData('2026-09-19', AGORA), { ok: false, motivo: 'data-invalida' });
  assert.deepEqual(core.classificarData('ontem', AGORA), { ok: false, motivo: 'data-invalida' });
  assert.deepEqual(core.classificarData('2026-09-21T12:00:00-03:00', AGORA), { ok: false, motivo: 'data-futura' });
  const antiga = core.classificarData('2026-08-20T12:00:00-03:00', AGORA);
  assert.equal(antiga.ok, false);
  assert.equal(antiga.motivo, 'data-antiga');
  assert.equal(antiga.dia, '2026-08-20', 'a compra antiga mantém o dia original para a classificação');
  assert.equal(antiga.data, '2026-08-20T12:00:00-03:00', 'o timestamp original não é descartado');
  assert.equal(core.classificarData('2026-08-21T12:00:00-03:00', AGORA).ok, true, '30 dias ainda vale');
  assert.equal(core.classificarData('2026-09-20T14:00:00.000Z', AGORA).ok, true, 'cinco minutos de relógio adiantado');
});

test('validação recusa só o que nunca pode virar lançamento', () => {
  const base = { origem: 'wallet', valor: 'R$ 12,34', estabelecimento: 'Padaria', cartao: 'Conta B', nome: 'Ana',
    data: '2026-09-19T12:00:00-03:00' };
  const opts = { valorMaxCents: 500000, agora: AGORA };
  const ok = core.validarCompra(base, opts);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.compra.valor, -1234, 'compra é despesa');
  assert.equal(ok.compra.dia, '2026-09-19');

  assert.equal(core.validarCompra({ ...base, origem: 'email' }, opts).motivo, 'origem-invalida');
  assert.equal(core.validarCompra({ ...base, valor: 'gratis' }, opts).motivo, 'valor-invalido');
  assert.equal(core.validarCompra({ ...base, valor: 'R$ 6.000,00' }, opts).motivo, 'valor-acima-do-teto');
  assert.equal(core.validarCompra({ ...base, estabelecimento: 'x'.repeat(121) }, opts).motivo, 'estabelecimento-invalido');
  assert.equal(core.validarCompra({ ...base, cartao: '' }, opts).motivo, 'cartao-invalido');
  assert.equal(core.validarCompra({ ...base, nome: 'x'.repeat(81) }, opts).motivo, 'nome-invalido');
  assert.equal(core.validarCompra({ ...base, id: 'x'.repeat(201) }, opts).motivo, 'id-invalido');
  assert.equal(core.validarCompra(null, opts).motivo, 'corpo-invalido');

  const feriada = core.validarCompra({ ...base, data: '2026-09-21T12:00:00-03:00' }, opts);
  assert.equal(feriada.status, 'classificar');
  assert.equal(feriada.motivo, 'data-futura');
  assert.equal(feriada.compra.valor, -1234, 'a classificação preserva o valor');

  const antiga = core.validarCompra({ ...base, data: '2026-08-20T12:00:00-03:00' }, opts);
  assert.equal(antiga.status, 'classificar');
  assert.equal(antiga.motivo, 'data-antiga');
  assert.equal(antiga.compra.data, '2026-08-20T12:00:00-03:00', 'a compra antiga guarda o horário do aparelho');
  assert.equal(antiga.compra.dia, '2026-08-20', 'a compra antiga guarda o dia original');
});

test('nome do cartão compara sem acento, caixa ou espaço repetido', () => {
  assert.equal(core.normalizarCartao('  Cartão   Conta B '), 'cartao conta b');
  assert.equal(core.normalizarCartao('CARTÃO CONTA B'), core.normalizarCartao('cartao conta b'));
  assert.equal(core.normalizarCartao(null), '');
});

test('chave de conteúdo é estável e muda quando o conteúdo muda', () => {
  const compra = { cartao: 'Cartão Roxo', valor: -1234, estabelecimento: 'Padaria do Bairro',
    data: '2026-09-19T12:00:00-03:00' };
  assert.equal(core.chaveDeConteudo('tok1', compra), core.chaveDeConteudo('tok1', { ...compra, cartao: 'cartao roxo' }));
  assert.notEqual(core.chaveDeConteudo('tok1', compra), core.chaveDeConteudo('tok1', { ...compra, valor: -1235 }));
  assert.notEqual(core.chaveDeConteudo('tok1', compra), core.chaveDeConteudo('tok2', compra));
});

test('chave estável é a do aparelho, ou a de conteúdo quando o instante está presente', () => {
  const compra = { cartao: 'Cartão Roxo', valor: -1234, estabelecimento: 'Padaria do Bairro',
    data: '2026-09-19T12:00:00-03:00' };
  assert.equal(core.chaveEstavel('tok1', { ...compra, id: 'iphone-a-1' }), 'iphone-a-1');
  assert.equal(core.chaveEstavel('tok1', compra), core.chaveDeConteudo('tok1', compra));
  assert.equal(core.chaveEstavel('tok1', { ...compra, data: null }), null, 'sem instante só vale a janela');
  assert.equal(core.chaveEstavel('tok1', { ...compra, data: 'ontem' }), null, 'data ilegível não é chave estável');
});

test('chave de conteúdo distingue o horário da compra, mesmo com mesmo cartão, valor e estabelecimento', () => {
  const compra = { cartao: 'Cartão Roxo', valor: -1234, estabelecimento: 'Padaria do Bairro',
    data: '2026-09-19T12:00:00-03:00' };
  const outroDia = { ...compra, data: '2026-09-18T12:00:00-03:00' };
  const mesmoInstante = { ...compra, data: '2026-09-19T15:00:00Z' };
  const outraHora = { ...compra, data: '2026-09-19T13:00:00-03:00' };
  assert.notEqual(core.chaveDeConteudo('tok1', compra), core.chaveDeConteudo('tok1', outroDia));
  assert.notEqual(core.chaveDeConteudo('tok1', compra), core.chaveDeConteudo('tok1', outraHora));
  assert.equal(core.chaveDeConteudo('tok1', compra), core.chaveDeConteudo('tok1', mesmoInstante));
});
