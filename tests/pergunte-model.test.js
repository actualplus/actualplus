'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../web/pergunte-model.js');
const { createLocaleContext } = require('../lib/i18n.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });
test('renderiza valores e fonte, escapando categorias e recusando links externos', () => {
  const html = model.answerHtml({ kind: 'expenses', total: 12500, count: 2,
    from: '2026-11-01', to: '2026-11-09', rows: [{ label: '<img src=x>', amount: 12500 }],
    source: { href: 'javascript:alert(1)', category: '<script>x</script>', type: 'transactions' },
    usage: { provider: 'anthropic', tokensIn: 80, tokensOut: 20 } });
  assert.match(html, /125,00/);
  assert.doesNotMatch(html, /<img|<script|href="javascript/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(model.answerHtml({ kind: 'unsupported' }), /Reformule/);
});
test('idioma segue contexto e folga indisponível não fabrica zero', () => {
  assert.match(model.forContext(createLocaleContext('en')).answerHtml({ kind: 'unsupported' }), /Rephrase/);
  const html = model.answerHtml({ kind: 'allowance', unavailable: true, source: { href: '/dashboard', type: 'allowance' } });
  assert.match(html, /não está disponível/);
  assert.doesNotMatch(html, /R\$.*0,00/);
});

test('tela de toque não foca o campo sozinho; com mouse o foco automático continua', () => {
  assert.equal(model.isTouchPointer({ coarse: true }), true);
  assert.equal(model.isTouchPointer({ coarse: false, platform: 'MacIntel', maxTouchPoints: 5 }), true, 'iPadOS se anuncia Mac');
  assert.equal(model.isTouchPointer({ coarse: false, platform: 'MacIntel', maxTouchPoints: 0 }), false, 'Mac de verdade');
  assert.equal(model.isTouchPointer({ coarse: false, platform: 'Linux x86_64', maxTouchPoints: 0 }), false);
  assert.equal(model.shouldAutoFocusField({ coarse: true }), false);
  assert.equal(model.shouldAutoFocusField({ coarse: false, platform: 'MacIntel', maxTouchPoints: 5 }), false);
  assert.equal(model.shouldAutoFocusField({ coarse: false }), true);
});

test('reduções de gasto e folga negativa preservam o sinal', () => {
  assert.match(model.answerHtml({ kind: 'allowance', total: -12500, until: '2026-11-20' }), /−R\$/);
  assert.match(model.answerHtml({ kind: 'compare', from: '2026-11-01', to: '2026-11-09', previousFrom: '2026-10-01', previousTo: '2026-10-09', rows: [{ label: 'Delivery', current: 0, previous: 12500, amount: -12500 }] }), /R\$\s125,00 abaixo/);
});

const listing = { kind: 'transactions', from: '2026-10-01', to: '2026-10-31', count: 60, shown: 2, total: 20000,
  plan: { kind: 'transactions', flow: 'despesa' },
  rows: [{ date: '2026-10-09', payee: '<b>Posto</b>', category: 'Mercado', account: 'Conta B', amount: -15000, notes: 'nota <i>x</i>' },
    { date: '2026-10-03', payee: 'Padaria', category: '', account: 'Conta B', amount: -5000, notes: '' }],
  source: { href: '/transacoes?de=2026-10-01&ate=2026-10-31', type: 'transactions', category: null } };

test('lista de transações mostra data, favorecido, categoria, conta, valor e notas, escapados', () => {
  const html = model.answerHtml(listing);
  assert.match(html, /09\/10/);
  assert.doesNotMatch(html, /2026-10-09/);
  assert.match(html, /&lt;b&gt;Posto/);
  assert.doesNotMatch(html, /<b>Posto|<i>x/);
  assert.match(html, /Conta B/);
  assert.match(html, /150,00/);
  assert.match(html, /nota &lt;i&gt;x/);
  assert.match(html, /2 de 60/);
  assert.match(html, /data-source href="\/transacoes\?de=2026-10-01&amp;ate=2026-10-31"/);
  assert.equal((html.match(/<li/g) || []).length, 2);
});

test('clarify vira botões com a pergunta desambiguada e unsupported oferece a sugestão', () => {
  const html = model.answerHtml({ kind: 'clarify', question: 'Qual <categoria>?', options: [
    { label: 'Mercado', question: 'Quanto gastei com "Mercado"?' }, { label: 'Delivery', question: 'Quanto gastei com Delivery?' }] });
  assert.match(html, /Qual &lt;categoria&gt;\?/);
  assert.equal((html.match(/data-option/g) || []).length, 2);
  assert.match(html, /data-question="Quanto gastei com &quot;Mercado&quot;\?"/);
  const unsupported = model.answerHtml({ kind: 'unsupported', suggestion: 'Quanto gastei neste mês?' });
  assert.match(unsupported, /Reformule/);
  assert.match(unsupported, /data-option data-question="Quanto gastei neste mês\?"/);
});

test('redação em linguagem natural aparece antes da tabela e é escapada; sem ela o template permanece', () => {
  const base = { kind: 'expenses', total: 12500, count: 1, from: '2026-11-01', to: '2026-11-09', rows: [{ label: '2026-11', amount: 12500 }] };
  const withText = model.answerHtml({ ...base, narrative: 'Você gastou <b>R$ 125,00</b>.' });
  assert.match(withText, /&lt;b&gt;R\$ 125,00/);
  assert.ok(withText.indexOf('pergunte-narrative') < withText.indexOf('pergunte-table'));
  assert.match(withText, /pergunte-total/);
  assert.doesNotMatch(model.answerHtml(base), /pergunte-narrative/);
  assert.match(model.answerHtml(base), /Despesa no período/);
});

test('consentimento e aviso declaram valores, favorecidos e notas; en tem as mesmas chaves', () => {
  const pt = ['lead', 'sent', 'query', 'kept', 'local'].map(key => model.t('disclosure.' + key, { provider: 'x' })).join(' ');
  for (const word of ['valores', 'favorecidos', 'notas', 'saldos', 'holerite']) assert.match(pt, new RegExp(word));
  assert.match(model.t('consent'), /valores, favorecidos, notas, saldos/);
  const en = model.forContext(createLocaleContext('en'));
  assert.match(['sent', 'query'].map(key => en.t('disclosure.' + key, { provider: 'x' })).join(' '), /amounts.*payees.*notes/s);
  assert.match(en.t('consent'), /amounts, payees, notes, balances/);
  assert.match(en.answerHtml(listing), /2 of 60/);
});

const composta = {
  mode: 'tools', conversationId: '11111111-1111-4111-8111-111111111111',
  narrative: 'Você gastou R$ 135,00 no iFood; o maior pedido foi de R$ 90,00.',
  blocks: [
    { tool: 'agregar', kind: 'expenses', from: '2026-01-01', to: '2026-11-09', total: 13500, count: 2, groupBy: 'category',
      plan: { kind: 'expenses', flow: 'despesa' }, rows: [{ label: 'Restaurante', amount: 13500 }],
      source: { href: '/transacoes?de=2026-01-01&ate=2026-11-09', type: 'transactions', category: null } },
    { tool: 'buscar_transacoes', kind: 'transactions', from: '2026-01-01', to: '2026-11-09', count: 2, shown: 1, total: 13500,
      rows: [{ date: '2026-06-10', payee: 'iFood', category: 'Restaurante', account: 'Conta B', amount: -9000, notes: '' }],
      source: { href: '/transacoes?de=2026-01-01&ate=2026-11-09', type: 'transactions', category: null } },
  ],
  usage: { provider: 'anthropic', tokensIn: 1000, tokensOut: 100, rounds: 2 },
};

test('resposta com ferramentas: texto do modelo e um bloco (tabela/lista + fonte) por consulta, números do servidor', () => {
  const html = model.answerHtml(composta);
  assert.match(html, /pergunte-narrative/);
  assert.equal((html.match(/data-block/g) || []).length, 2);
  assert.equal((html.match(/<table class="pergunte-table"/g) || []).length, 1);
  assert.equal((html.match(/<ul class="pergunte-txns"/g) || []).length, 1);
  assert.equal((html.match(/data-source href="\/transacoes\?de=2026-01-01&amp;ate=2026-11-09"/g) || []).length, 2);
  assert.match(html, /135,00/);
  assert.doesNotMatch(html, /tokens|anthropic/);
});

test('resposta com ferramentas sem blocos nem texto mostra estado vazio; resposta cortada avisa; escapa HTML', () => {
  assert.match(model.answerHtml({ mode: 'tools', blocks: [], toolTrace: [] }), /pergunte-empty-answer/);
  assert.match(model.answerHtml({ ...composta, narrative: undefined, stopReason: 'max_rounds' }), /interrompida/);
  assert.match(model.answerHtml({ ...composta, conversationExpired: true }), /expirou/);
  const hostile = model.answerHtml({ mode: 'tools', narrative: '<img src=x onerror=1>', blocks: [] });
  assert.doesNotMatch(hostile, /<img/);
});

const compare = { kind: 'compare', from: '2026-11-01', to: '2026-11-12', previousFrom: '2026-10-01', previousTo: '2026-10-12',
  rows: [{ label: 'Supermercado', current: 76593, previous: 109423, amount: -32830 },
    { label: 'Farmácia', current: 5000, previous: 2000, amount: 3000 }, { label: 'Padaria', current: 900, previous: 900, amount: 0 }] };

test('comparação mostra atual, anterior e variação rotulada, com datas dd/mm e sem ISO', () => {
  const html = model.answerHtml(compare);
  assert.match(html, /01\/11 a 12\/11, contra 01\/10 a 12\/10/);
  assert.doesNotMatch(html, /2026-1/);
  for (const head of ['Atual', 'Anterior', 'Variação']) assert.match(html, new RegExp(`<th scope="col">${head}</th>`));
  assert.match(html, /<td>R\$\s765,93<\/td><td>R\$\s1\.094,23<\/td><td>R\$\s328,30 abaixo<\/td>/);
  assert.match(html, /R\$\s30,00 acima/);
  assert.match(html, /<td>igual<\/td>/);
  assert.match(model.forContext(createLocaleContext('en')).answerHtml(compare), /328\.30 lower/);
});

test('rótulos de mês viram "Nov/26" e o rodapé técnico de tokens não aparece em nenhum modo', () => {
  const html = model.answerHtml({ kind: 'expenses', total: 1, count: 1, from: '2026-11-01', to: '2026-11-09',
    rows: [{ label: '2026-11', amount: 1 }], usage: { provider: 'anthropic', tokensIn: 16503, tokensOut: 585 } });
  assert.match(html, /Nov\/26/);
  assert.doesNotMatch(html, /tokens|16503|anthropic|pergunte-meta/);
  assert.doesNotMatch(model.answerHtml({ ...composta, usage: { provider: 'anthropic', tokensIn: 16503, tokensOut: 585 } }), /tokens|anthropic/);
  assert.equal(model.monthName('2026-11'), 'Nov/26');
});

test('dados parciais dizem quais insumos faltam quando a API informa; sem motivo, aviso genérico', () => {
  const base = { kind: 'allowance', total: 1000, until: '2026-11-20', partial: true };
  const html = model.answerHtml({ ...base, partialReasons: ['undatedCards', 'margin'] });
  assert.match(html, /faltam cartões sem data de vencimento, a margem de segurança/);
  assert.match(model.answerHtml(base), /Dados parciais: confira as ressalvas no Dashboard/);
  assert.match(model.answerHtml({ ...base, partialReasons: ['desconhecido'] }), /confira as ressalvas/);
});

test('textos do painel: cota em "perguntas", limite com {{limit}}, aviso em itens e sem rótulo inexistente', () => {
  assert.equal(model.t('monthly', { count: 34, limit: 100 }), 'Mês: 34 de 100 perguntas');
  assert.match(model.t('error.monthly_limit', { limit: 50 }), /limite de 50 perguntas/);
  assert.doesNotMatch(model.t('suggestions.4'), /Livre/);
  assert.match(model.t('suggestions.4'), /Folga até o salário/);
  assert.match(model.t('disclosure.sent', { provider: 'x' }), /\(x;/);
  assert.throws(() => model.t('footer'), /Missing translation/);
});

const generico = { mode: 'tools', blocks: [{ tool: 'holerite', kind: 'generic', currency: 'BRL', titleKey: 'holerite', colunas: ['liquido', 'poupanca'],
  linhas: [
    { label: '2026-06 · outro', detail: 'upcoming', valores: [{ amount: 1250000 }, { amount: 0 }] },
    { label: '2026-05 · mensal', detail: 'ok', valores: [{ amount: 770477 }, { amount: 82320 }] },
    { label: '2026-04 · mensal', valores: [{ amount: -1000 }, { amount: null }] },
    { label: '2026-03 · mensal', valores: [{ amount: -100, transfer: true }, { amount: null }] }],
  rodape: { labelKey: 'ultimo', valores: [{ amount: 770477 }, { amount: 82320 }] },
  source: { href: '/holerite', type: 'page', labelKey: 'holeriteSource' } }] };

test('bloco genérico: tabela com título, colunas traduzidas, valores na cor de lançamento e fonte da tela', () => {
  const html = model.answerHtml(generico);
  assert.match(html, /pergunte-generic/);
  assert.match(html, /Holerites/);
  assert.match(html, /Líquido/);
  assert.match(html, /Poupança/);
  assert.match(html, /<td class="val-pos">R\$\s7\.704,77<\/td>/);
  assert.match(html, /<td class="val-out">−R\$\s10,00<\/td>/, 'despesa usa val-out');
  assert.match(html, /<td>−R\$\s1,00<\/td>/, 'transferência fica sem cor');
  assert.match(html, /data-source href="\/holerite"/);
  assert.match(html, /<tfoot>/);
  const en = model.forContext(createLocaleContext('en'));
  assert.match(en.answerHtml(generico), /Payslips/);
  assert.match(en.answerHtml(generico), /Net/);
});

test('bloco genérico sem linhas mostra estado vazio, e o toolTrace não aparece', () => {
  const empty = { mode: 'tools', blocks: [{ tool: 'regras', kind: 'generic', currency: 'BRL', titleKey: 'regras', colunas: [], linhas: [], source: { href: '/automacao', type: 'page', labelKey: 'automacaoSource' } }] };
  assert.match(model.answerHtml(empty), /Nenhum dado/);
  assert.doesNotMatch(model.answerHtml({ ...generico, usage: { provider: 'x', tokensIn: 1, tokensOut: 1 } }), /tokens|provider/);
});
