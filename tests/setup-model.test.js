// tests/setup-model.test.js
'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const M = require('../web/setup-model.js');

const KEEP = '__actualplus_keep__';

test('setup localizado persiste sugestão só no primeiro acesso e preserva dados do orçamento', () => {
  for (const locale of ['en', 'pt-BR']) {
    const context = require('../lib/i18n.js').createLocaleContext(locale);
    const model = M.createForLocale(context);
    const payload = { localization: { locale, firstAccess: true }, values: {
      contas: [{ id: 'a1', rotulo: 'Economias', papel: 'reserva', chequeEspecial: 12345 }],
      plano: { fixedRatioMax: 0.655 },
    } };
    const state = { ...model.initialState(payload), serverUrl: 'https://demo.local',
      budgetName: 'Orçamento sintético', investimento: 'Investimentos', reserva: 'Economias' };
    const doc = model.buildDoc(payload, state, KEEP);
    assert.deepEqual(doc.localization, { locale });
    assert.equal(doc.plano.fixedRatioMax, 0.655);
    assert.equal(doc.contas[0].chequeEspecial, 12345);
    assert.equal(doc.contas[0].rotulo, 'Economias');
    assert.equal(model.summaryRows(state)[1].value, 'Orçamento sintético');
    assert.equal(model.summaryRows(state)[1].label, context.t('setup:summary.budget'));
    assert.deepEqual(model.contasSoft({ contas: [] }), [context.t('setup:missing.account')]);
    payload.localization.firstAccess = false;
    assert.equal(model.buildDoc(payload, state, KEEP).localization, undefined, 'recuperação sem idioma explícito mantém compatibilidade');
    payload.values.localization = { locale: 'pt-BR' };
    assert.deepEqual(model.buildDoc(payload, state, KEEP).localization, { locale: 'pt-BR' }, 'preferência explícita ganha da sugestão');
  }
});

test('initialState: arquivo ausente vira estado vazio', () => {
  const s = M.initialState({ values: {}, setupNeeded: true });
  assert.deepEqual(s, {
    serverUrl: '', publicUrl: '', password: '', apiKey: '', budgetId: '', budgetName: '',
    investimento: '', reserva: '', contas: [], locale: 'pt-BR', initialLocale: 'pt-BR',
  });
});

test('initialState: valores existentes vêm pré-preenchidos; senha nunca desce', () => {
  const s = M.initialState({ values: {
    actual: { serverUrl: 'https://t.local', password: 'secreta', budgetId: 'b1', budgetName: '' },
    categorias: { investimento: 'Inv', reserva: 'Eco' },
    contas: [{ id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' }],
  } });
  assert.equal(s.serverUrl, 'https://t.local');
  assert.equal(s.password, '');
  assert.equal(s.apiKey, '', 'a chave de API também nunca desce');
  assert.equal(s.budgetId, 'b1');
  assert.equal(s.investimento, 'Inv');
  assert.deepEqual(s.contas, [{ id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' }]);
});

test('initialState: contas não-array não quebra o wizard', () => {
  const s = M.initialState({ values: { contas: 'lixo' } });
  assert.deepEqual(s.contas, []);
});

test('initialState: entrada nula em contas é descartada e as linhas inválidas são indicadas', () => {
  const values = { contas: [null, { id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' }, 'lixo'] };
  const s = M.initialState({ values });
  assert.deepEqual(s.contas, [{ id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' }]);
  assert.deepEqual(M.invalidAccountRows(values), [1, 3]);
  assert.deepEqual(M.invalidAccountRows({ contas: [] }), []);
});

test('catalogContas preserva exclusões explícitas por ID ao recarregar o mesmo orçamento', () => {
  const catalog = { accounts: [{ id: 'a1', name: 'Conta Corrente A' }, { id: 'a2', name: 'Economias' }] };
  assert.deepEqual(M.catalogContas(catalog, [], new Set(['a1'])),
    [{ id: 'a2', rotulo: 'Economias', papel: 'corrente' }]);
  assert.deepEqual(M.catalogContas(catalog, [{ id: 'a2', rotulo: 'Histórico', papel: 'reserva' }], new Set(['a1'])),
    [{ id: 'a2', rotulo: 'Histórico', papel: 'reserva' }]);
});

test('externalErrors separa campos que o assistente não edita dos que ele grava', () => {
  const errors = [
    { path: '', code: 'unreadable', message: 'arquivo ilegível' },
    { path: 'email.smtpPort', message: 'porta inválida' },
    { path: 'actual.serverUrl', message: 'url inválida' },
    { path: 'contas[2].papel', message: 'papel inválido' },
    { path: 'contas', message: 'sem contas' },
    { path: 'contas[0]', message: 'conta inválida' },
    { path: 'localization.locale', message: 'idioma inválido' },
  ];
  assert.deepEqual(M.externalErrors(errors).map(e => e.path), ['email.smtpPort']);
});

test('buildDoc e catalogContas indexam por ID em vez de varrer a lista por linha', () => {
  const originalFind = Array.prototype.find;
  let chamadas = 0;
  Array.prototype.find = function (...args) {
    chamadas++;
    return originalFind.apply(this, args);
  };
  try {
    const contas = Array.from({ length: 40 }, (_, i) => ({
      id: `a${i}`, rotulo: `Conta ${i}`, papel: 'corrente',
    }));
    const payload = { values: { contas } };
    const state = { serverUrl: 'u', password: '', budgetId: 'b', budgetName: '',
      investimento: '', reserva: '', contas };
    M.buildDoc(payload, state, KEEP);
    M.catalogContas({ accounts: contas.map(c => ({ id: c.id, name: c.rotulo })) }, contas);
  } finally {
    Array.prototype.find = originalFind;
  }
  assert.equal(chamadas, 0, 'nenhuma operação pode varrer a lista inteira por ID');
});

test('language choice stays in the draft; recovery without an edit preserves absent or explicit preference', () => {
  const english = M.createForLocale(require('../lib/i18n.js').createLocaleContext('en'));
  for (const stored of [undefined, 'en', 'pt_BR']) {
    const values = stored ? { localization: { locale: stored, extra: 'keep' } } : {};
    const payload = { values, localization: { locale: 'en', firstAccess: false } };
    const state = english.initialState(payload);
    assert.equal(state.locale, stored === 'pt_BR' ? 'pt-BR' : 'en');
    assert.deepEqual(english.buildDoc(payload, state, KEEP).localization, values.localization);
    const initial = state.locale;
    state.locale = initial === 'en' ? 'pt-BR' : 'en';
    const doc = english.buildDoc(payload, state, KEEP);
    assert.equal(doc.localization.locale, state.locale);
    if (stored) assert.equal(doc.localization.extra, 'keep');
    assert.deepEqual(payload.values, values, 'the working choice never mutates the GET payload');
    assert.equal(english.summaryRows(state).at(-1).value, state.locale === 'en' ? 'English' : 'Português (Brasil)');
    state.locale = initial;
    assert.deepEqual(english.buildDoc(payload, state, KEEP).localization, values.localization);
  }
  const payload = { values: {}, localization: { locale: 'en', firstAccess: true } };
  const state = english.initialState(payload);
  state.locale = 'pt-BR';
  assert.equal(english.buildDoc(payload, state, KEEP).localization.locale, 'pt-BR');
});

test('buildDoc: mescla sobre o documento atual, manda sentinela para senha intocada', () => {
  const payload = { values: {
    actual: { serverUrl: 'https://velho.local', password: 'gravada', budgetId: 'b-antigo', budgetName: '' },
    categorias: { investimento: '', reserva: '' },
    pushover: { user: 'u', token: 't' },
  } };
  const state = { serverUrl: 'https://novo.local', password: '', budgetId: 'b-novo', budgetName: '',
    investimento: 'Investimentos', reserva: 'Economias', contas: [
      { id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' },
      { id: '', rotulo: '', papel: 'corrente' },
    ] };
  const doc = M.buildDoc(payload, state, KEEP);
  assert.equal(doc.actual.serverUrl, 'https://novo.local');
  assert.equal(doc.actual.password, KEEP);
  assert.equal(doc.actual.apiKey, '', 'servidor trocado: a chave guardada não é reaproveitada');
  assert.equal(doc.actual.budgetId, 'b-novo');
  assert.deepEqual(doc.categorias, { investimento: 'Investimentos', reserva: 'Economias' });
  assert.deepEqual(doc.contas, [{ id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' }]);
  assert.deepEqual(doc.pushover, { user: 'u', token: 't' }, 'o resto do documento sobrevive');
});

test('buildDoc: senha digitada sobe como valor', () => {
  const doc = M.buildDoc({ values: {} }, { serverUrl: 'u', password: 'senha-nova',
    budgetId: 'b', budgetName: '', investimento: '', reserva: '', contas: [] }, KEEP);
  assert.equal(doc.actual.password, 'senha-nova');
});

test('buildDoc: chave de API digitada sobe como valor, a senha segue intacta', () => {
  const doc = M.buildDoc({ values: {} }, { serverUrl: 'u', password: '', apiKey: 'actual_nova',
    budgetId: 'b', budgetName: '', investimento: '', reserva: '', contas: [] }, KEEP);
  assert.equal(doc.actual.apiKey, 'actual_nova');
  assert.equal(doc.actual.password, KEEP);
});

test('buildDoc: a chave guardada só continua com o mesmo servidor e nada digitado', () => {
  const payload = { values: { actual: { serverUrl: 'https://t.local' } } };
  const apiKeyFor = state => M.buildDoc(payload,
    { serverUrl: 'https://t.local', password: '', apiKey: '', contas: [], ...state }, KEEP).actual.apiKey;
  assert.equal(apiKeyFor({}), KEEP);
  assert.equal(apiKeyFor({ serverUrl: ' https://t.local ' }), KEEP);
  assert.equal(apiKeyFor({ apiKey: '   ' }), KEEP, 'só espaços é campo em branco');
  assert.equal(apiKeyFor({ password: 'digitada' }), '', 'senha testada remove a chave');
  assert.equal(apiKeyFor({ serverUrl: 'https://outro.local' }), '');
  assert.equal(apiKeyFor({ password: 'digitada', apiKey: 'actual_nova' }), 'actual_nova');
});

test('buildDoc: campos extras da conta existente sobrevivem à edição do wizard', () => {
  // chequeEspecial/pluggy não têm linha no wizard; o PUT é documento
  // inteiro, então mesclar por id é o que impede o save de apagá-los.
  const payload = { values: { contas: [
    { id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente', chequeEspecial: 500000, pluggy: true },
  ] } };
  const state = { serverUrl: 'u', password: '', budgetId: 'b', budgetName: '',
    investimento: '', reserva: '', contas: [{ id: 'a1', rotulo: 'Caixa', papel: 'reserva' }] };
  const doc = M.buildDoc(payload, state, KEEP);
  assert.equal(doc.contas[0].rotulo, 'Caixa');
  assert.equal(doc.contas[0].papel, 'reserva');
  assert.equal(doc.contas[0].chequeEspecial, 500000);
  assert.equal(doc.contas[0].pluggy, true);
});

test('buildDoc: linha nova sem id não herda campos de outra por posição', () => {
  // A linha 1 do payload (a2) tem pluggy; a linha 1 do estado é uma conta NOVA
  // sem id. O fallback por índice não pode colar os campos de a2 nela — só a
  // linha de MESMO id herda (a1 continua com chequeEspecial e pluggy).
  const payload = { values: { contas: [
    { id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente', chequeEspecial: 500000, pluggy: true },
    { id: 'a2', rotulo: 'Economias', papel: 'reserva', pluggy: true },
  ] } };
  const state = { serverUrl: 'u', password: '', budgetId: 'b', budgetName: '',
    investimento: '', reserva: '', contas: [
      { id: 'a1', rotulo: 'Caixa', papel: 'reserva' },
      { id: '', rotulo: 'Nova', papel: 'corrente' },
    ] };
  const doc = M.buildDoc(payload, state, KEEP);
  assert.equal(doc.contas.length, 2);
  assert.equal(doc.contas[0].rotulo, 'Caixa');
  assert.equal(doc.contas[0].papel, 'reserva');
  assert.equal(doc.contas[0].chequeEspecial, 500000);
  assert.equal(doc.contas[0].pluggy, true);
  assert.deepEqual(doc.contas[1], { id: '', rotulo: 'Nova', papel: 'corrente' });
});

test('catalogOptions: catálogo vira listas de nomes para datalist', () => {
  const opts = M.catalogOptions({
    accounts: [{ id: 'a1', name: 'Conta Corrente A' }],
    categories: [{ id: 'c1', name: 'Aluguel', group: 'Fixos' }],
    groups: [{ id: 'g1', name: 'Fixos', isIncome: false }],
  });
  assert.deepEqual(opts, { accounts: ['Conta Corrente A'], categories: ['Aluguel'] });
});

test('contasSoft lista o que falta para o validador passar', () => {
  assert.deepEqual(M.contasSoft({ contas: [] }),
    ['ao menos uma conta']);
  assert.deepEqual(M.contasSoft({ contas: [{ papel: 'reserva' }, { papel: 'investimento' }] }), []);
});

test('contasSoft recusa contas duplicadas de reserva e de investimento', () => {
  const duasReservas = M.contasProblemas({
    contas: [{ papel: 'reserva' }, { papel: 'reserva' }, { papel: 'investimento' }],
  });
  assert.deepEqual(duasReservas.faltam, []);
  assert.deepEqual(duasReservas.duplicadas, ['2 contas de reserva']);
  assert.deepEqual(M.contasSoft({
    contas: [{ papel: 'reserva' }, { papel: 'reserva' }, { papel: 'investimento' }],
  }), ['2 contas de reserva']);

  const doisInvestimentos = M.contasProblemas({
    contas: [{ papel: 'investimento' }, { papel: 'investimento' }, { papel: 'reserva' }],
  });
  assert.deepEqual(doisInvestimentos.faltam, []);
  assert.deepEqual(doisInvestimentos.duplicadas, ['2 contas de investimento']);
});

test('summaryRows resume o que será gravado', () => {
  const rows = M.summaryRows({ serverUrl: 'https://t.local', budgetName: 'Casa', budgetId: '',
    contas: [{ id: 'a', papel: 'investimento' }, { id: 'b', papel: 'reserva' }], investimento: 'Inv', reserva: 'Eco' });
  assert.deepEqual(rows.map(r => [r.label, r.value]), [
    ['Servidor', 'https://t.local'],
    ['Orçamento', 'Casa'],
    ['Contas', '2'],
    ['Investimento', 'Inv'],
    ['Reserva', 'Eco'],
  ]);
});


test('credenciais bastam para descobrir orçamento; senha salva é aceita', () => {
  assert.equal(M.credentialsFilled({ serverUrl: 'https://t.local', password: 'senha' }), true);
  assert.equal(M.credentialsFilled({ serverUrl: 'https://t.local', password: '' }), false);
  assert.equal(M.credentialsFilled({ serverUrl: 'https://t.local', password: '' }, true), true);
});

test('a chave de API, digitada ou salva, também basta para descobrir orçamento', () => {
  assert.equal(M.credentialsFilled({ serverUrl: 'https://t.local', password: '', apiKey: 'actual_x' }), true);
  assert.equal(M.credentialsFilled({ serverUrl: '', password: '', apiKey: 'actual_x' }), false);
  assert.equal(M.credentialsFilled({ serverUrl: 'https://t.local', password: '', apiKey: '' }), false);
});

test('contas obtidas por ID preservam rótulo histórico e distinguem nomes repetidos', () => {
  const existing = [{ id: 'a1', rotulo: 'Nome histórico', papel: 'reserva' }];
  const rows = M.catalogContas({ accounts: [
    { id: 'a1', name: 'Nome atual' }, { id: 'a2', name: 'Conta' }, { id: 'a3', name: 'Conta' },
  ] }, existing);
  assert.deepEqual(rows, [existing[0], { id: 'a2', rotulo: 'Conta', papel: 'corrente' }, { id: 'a3', rotulo: 'Conta (2)', papel: 'corrente' }]);
});

test('initialState/buildDoc: categoria como referência {id, rotulo, tipo} exibe o rótulo e é preservada', () => {
  const inv = { id: 'c-inv', rotulo: 'Investimentos', tipo: 'categoria' };
  const res = { id: 'g-res', rotulo: 'Reserva', tipo: 'grupo' };
  const payload = { values: { categorias: { investimento: inv, reserva: res },
    contas: [{ papel: 'investimento' }, { papel: 'reserva' }] } };
  const s = M.initialState(payload);
  assert.equal(s.investimento, 'Investimentos');
  assert.equal(s.reserva, 'Reserva');
  assert.equal(M.categoriesFilled(s), true);
  assert.deepEqual(M.buildDoc(payload, s, KEEP).categorias, { investimento: inv, reserva: res });
  const trocada = M.buildDoc(payload, { ...s, reserva: 'Outra' }, KEEP).categorias;
  assert.deepEqual(trocada, { investimento: inv, reserva: 'Outra' });
});

const CATALOGO = {
  categories: [{ id: 'c1', name: 'Investimentos' }, { id: 'c2', name: '🐷 Economias' }],
  groups: [{ id: 'g1', name: 'Fixos' }],
};

test('categoryProblem: nome fora do catálogo é recusado; nome ou referência viva passam', () => {
  assert.equal(M.categoryProblem('', 'Investimentos', CATALOGO), '');
  assert.equal(M.categoryProblem('', '  🐷 Economias ', CATALOGO), '');
  assert.equal(M.categoryProblem('', 'Investimentoz', CATALOGO), 'unknown');
  assert.equal(M.categoryProblem('', 'Fixos', CATALOGO), 'unknown', 'grupo digitado não é categoria');
  assert.equal(M.categoryProblem('', '', CATALOGO), '', 'vazio é tratado pelo gate de preenchimento');
  const renomeada = { id: 'c2', rotulo: 'Nome antigo', tipo: 'categoria' };
  assert.equal(M.categoryProblem(renomeada, 'Nome antigo', CATALOGO), '', 'o ID resolve');
  const grupo = { id: 'g1', rotulo: 'Fixos', tipo: 'grupo' };
  assert.equal(M.categoryProblem(grupo, 'Fixos', CATALOGO), '');
});

test('categoryProblem: referência salva que sumiu do orçamento é sinalizada', () => {
  const morta = { id: 'zz', rotulo: 'Aposentada', tipo: 'categoria' };
  assert.equal(M.categoryProblem(morta, 'Aposentada', CATALOGO), 'stale');
  assert.equal(M.categoryProblem('Aposentada', 'Aposentada', CATALOGO), 'stale');
  assert.equal(M.categoryProblem(morta, 'Outra', CATALOGO), 'unknown');
});

test('buildDoc: referência com ID morto cede ao nome vivo escolhido', () => {
  const morta = { id: 'zz', rotulo: 'Investimentos', tipo: 'categoria' };
  const payload = { values: { categorias: { investimento: morta, reserva: '' },
    contas: [{ papel: 'investimento' }] } };
  const state = M.initialState(payload);
  assert.equal(M.categoryProblem(morta, state.investimento, CATALOGO), '');
  assert.equal(M.buildDoc(payload, state, KEEP, CATALOGO).categorias.investimento, 'Investimentos');
  assert.deepEqual(M.buildDoc(payload, state, KEEP).categorias.investimento, morta,
    'sem catálogo não há como saber que o ID morreu');
});

for (const roles of [['reserva'], ['investimento'], []]) {
  test(`assistente com papéis opcionais: ${roles.join(', ') || 'só corrente e cartão'}`, () => {
    const state = M.initialState({ values: { actual: { serverUrl: 'http://actual:5006' } } });
    state.contas = ['corrente', 'cartao', ...roles].map(papel => ({ id: papel, rotulo: papel, papel }));
    state.password = 'senha';
    state.budgetId = 'casa';
    assert.equal(M.categoriesFilled(state), roles.length === 0);
    for (const role of roles) state[role] = role;
    assert.equal(M.categoriesFilled(state), true);
    const document = M.buildDoc({}, state, KEEP);
    assert.deepEqual(Object.keys(document.categorias), roles);
    assert.deepEqual(require('../config/config-schema.js').validateParameters(document), []);
  });
}

test('endereço de navegador recusa aliases internos e sugere endereço editável', () => {
  for (const host of ['actual', 'host.docker.internal']) {
    const server = `http://${host}:5006/`;
    assert.equal(M.browserUrl(server), '');
    assert.equal(M.browserUrlSuggestion(server, '192.168.1.10'), 'http://192.168.1.10:5006/');
  }
  assert.equal(M.browserUrl('javascript:alert(1)'), '');
  const publicUrl = 'https://orcamento.example.test/';
  const state = M.initialState({ values: { actual: { publicUrl } } });
  assert.equal(M.buildDoc({}, state, KEEP).actual.publicUrl, publicUrl);
});
