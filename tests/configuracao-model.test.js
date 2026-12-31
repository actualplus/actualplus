'use strict';
require('./_setup');

/**
 * Conversões arquivo ↔ campo da página de Configuração.
 *
 * As duas representações divergem de propósito em três lugares, e cada um é uma
 * armadilha de ida e volta:
 *
 *   • dinheiro — centavos no arquivo, reais no campo;
 *   • horas — lista expandida no arquivo, forma compacta ("8-18") no campo;
 *   • listas — array no arquivo, uma linha por item no campo.
 *
 * O que este arquivo mais exercita é o ROUND-TRIP: ler do arquivo, mostrar no
 * campo e gravar de volta sem o valor mudar. Uma conversão que só funciona numa
 * direção corrompe a configuração no primeiro save de um campo que o usuário
 * nem tocou.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const M = require('../web/configuracao-model.js');
const { SCHEMA, TABS, allVars, defaultFor } = require('../config/config-schema.js');
const { baseParameters } = require('./_setup');

// ─── Horas ───────────────────────────────────────────────────────────────────

test('a forma compacta expande como o parser do servidor', () => {
  assert.deepEqual(M.expandHoras('8-18'), [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual(M.expandHoras('7,13,19,22'), [7, 13, 19, 22]);
  assert.deepEqual(M.expandHoras('8-10,9,14'), [8, 9, 10, 14], 'dedupe e ordena');
  assert.deepEqual(M.expandHoras('off'), []);
  assert.deepEqual(M.expandHoras(''), []);
});

test('hora fora do relógio e faixa invertida são descartadas, não aceitas', () => {
  assert.deepEqual(M.expandHoras('18-8,20'), [20]);
  assert.deepEqual(M.expandHoras('8-99,10'), [10]);
  assert.deepEqual(M.expandHoras('abc,11'), [11]);
});

test('a lista expandida volta compacta e legível', () => {
  assert.equal(M.compactarHoras([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]), '8-18');
  assert.equal(M.compactarHoras([7, 13, 19, 22]), '7,13,19,22');
  assert.equal(M.compactarHoras([1, 2, 3, 7, 8, 9, 15]), '1-3,7-9,15');
  // Faixa só a partir de três: "8-9" não é mais curto que "8,9" e lê pior.
  assert.equal(M.compactarHoras([8, 9]), '8,9');
});

test('lista vazia vira "off", e não string vazia', () => {
  // Vazio cai no DEFAULT no servidor; quem quer desligar precisa da palavra.
  // Devolver '' aqui religaria o tick leve no save seguinte.
  assert.equal(M.compactarHoras([]), 'off');
  assert.deepEqual(M.expandHoras(M.compactarHoras([])), []);
});

test('horas fazem round-trip', () => {
  for (const lista of [[7, 13, 19, 22], [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], [0], [], [0, 23]]) {
    assert.deepEqual(M.expandHoras(M.compactarHoras(lista)), lista, JSON.stringify(lista));
  }
});

// ─── Dinheiro ────────────────────────────────────────────────────────────────

test('reais no campo viram centavos no arquivo', () => {
  assert.equal(M.fromField({ type: 'money' }, '10000'), 1000000);
  assert.equal(M.fromField({ type: 'money' }, '150,50'), 15050);
  assert.equal(M.fromField({ type: 'money' }, '1.234,56'), 123456);
  // Ponto flutuante: 0.07 * 100 dá 7.000000000000001 sem o arredondamento.
  assert.equal(M.fromField({ type: 'money' }, '0,07'), 7);
});

test('dinheiro vazio é null, e null NÃO é zero', () => {
  // Em `chequeEspecial`, 0 significa "tem cheque especial sem limite" e vazio
  // significa "não tem cheque especial" — o primeiro reclassifica saldo
  // negativo para informativo, o segundo mantém o alerta crítico.
  assert.equal(M.fromField({ type: 'money' }, ''), null);
  assert.equal(M.fromField({ type: 'money' }, '0'), 0);
  assert.equal(M.toField({ type: 'money' }, null), '');
  assert.equal(M.toField({ type: 'money' }, 0), '0,00');
  assert.equal(M.toField({ type: 'money' }, 5000000), '50.000,00', 'separador de milhar no campo em R$');
  assert.equal(M.toField({ type: 'money' }, 100000000), '1.000.000,00');
});

test('dinheiro faz round-trip', () => {
  for (const centavos of [0, 700, 15050, 1000000, 5000000, 100000000]) {
    assert.equal(M.fromField({ type: 'money' }, M.toField({ type: 'money' }, centavos)), centavos);
  }
});

// ─── Listas e pares ──────────────────────────────────────────────────────────

test('lista vai e volta por linha, aparando o que sobra', () => {
  assert.equal(M.toField({ type: 'list' }, ['🏠 Moradia', '🩺 Saúde']), '🏠 Moradia\n🩺 Saúde');
  assert.deepEqual(M.fromField({ type: 'list' }, '🏠 Moradia\n  🩺 Saúde  \n\n'), ['🏠 Moradia', '🩺 Saúde']);
});

test('lista em branco é AUSENTE, e a palavra "off" é o que esvazia', () => {
  // Antes, branco gravava `[]` explícito. Em `categorias.transferencia` isso
  // desligava a exclusão do grupo Xfers no app inteiro — e o campo não dava
  // pista nenhuma de que havia um default (`['xfer']`) a respeitar.
  const comDefault = { type: 'list', default: ['xfer'] };
  assert.equal(M.fromField(comDefault, ''), undefined);
  assert.equal(M.fromField(comDefault, '   \n\n  '), undefined);
  // Onde o default é vazio, branco e `[]` já significam a mesma coisa, e
  // trocar um pelo outro faria a página abrir acusando "1 alteração" em cada
  // lista vazia do arquivo — alteração fantasma, sem ninguém ter tocado nada.
  assert.deepEqual(M.fromField({ type: 'list', default: [] }, ''), []);
  assert.deepEqual(M.fromField({ type: 'list' }, ''), []);

  assert.deepEqual(M.fromField(comDefault, 'off'), []);
  assert.deepEqual(M.fromField(comDefault, 'OFF'), []);
  // E volta como a palavra que a produz: se voltasse em branco, o save seguinte
  // a leria como ausente e o default silenciosamente ressuscitaria.
  assert.equal(M.toField(comDefault, []), 'off');
  // "off" só é palavra reservada onde há default a desligar; com default vazio,
  // branco e `[]` significam a mesma coisa e o campo não inventa vocabulário.
  assert.equal(M.toField({ type: 'list', default: [] }, []), '');
  // E nunca engole uma categoria que por acaso se chame assim.
  assert.deepEqual(M.fromField(comDefault, 'off\nxfer'), ['off', 'xfer']);
});

test('refList com default não-vazio trata branco como ausente, igual ao list', () => {
  // `categorias.receitaRecorrente` é o único `refList` com default não-vazio
  // (💼 Salário Líquido). Antes desta regra, deixar o campo em branco sem
  // tocar gravava `[]` explícito no primeiro save — desligando de fato o
  // default enquanto o diálogo de confirmação mostrava "(vazio) → (vazio)",
  // sem revelar que algo realmente mudou (achado no teste de integração
  // Docker, 2026-09-23).
  const comDefault = { type: 'refList', default: ['💼 Salário Líquido'] };
  assert.equal(M.fromField(comDefault, ''), undefined);
  assert.equal(M.fromField(comDefault, '   \n\n  '), undefined);
  assert.deepEqual(M.fromField({ type: 'refList', default: [] }, ''), []);
  assert.deepEqual(M.fromField({ type: 'refList' }, ''), []);

  assert.deepEqual(M.fromField(comDefault, 'off'), []);
  assert.equal(M.toField(comDefault, []), 'off');
  assert.equal(M.toField({ type: 'refList', default: [] }, []), '');
  // Referência já promovida a objeto extrai o rótulo, igual ao `ref` singular.
  assert.equal(M.toField(comDefault, [{ id: 'c1', rotulo: '💼 Salário Líquido', tipo: 'categoria' }]),
    '💼 Salário Líquido');
  // AUSENTE (`undefined`, chave nunca gravada em disco) tem que voltar em
  // BRANCO, nunca "off" — "off" é só para `[]` GRAVADO de propósito. Regressão
  // achada ao vivo (23/09/2026): `toField` colapsava as duas checagens numa
  // só e o campo abria com "off" já escrito mesmo sem
  // `categorias.receitaRecorrente` existir no `parameters.json`.
  assert.equal(M.toField(comDefault, undefined), '');
});

test('horários nunca gravados mostram o padrão; apagar aparece como mudança a partir dele', () => {
  const vars = SCHEMA.flatMap(secao => secao.vars);
  const leve = vars.find(v => v.path === 'daemon.lightSyncWindows');
  assert.equal(M.toField(leve, undefined), '8-18');
  const [mudanca] = M.collectChanges(SCHEMA, {}, { daemon: { lightSyncWindows: [] } })
    .filter(item => item.path === leve.path);
  assert.deepEqual([mudanca.de, mudanca.para], ['8-18', 'off']);
});

test('par categoria:agendamento parte no ÚLTIMO ":"', () => {
  // O nome da categoria pode conter ':'. Partir no primeiro quebraria
  // "Viagem: Férias:Férias" no lugar errado, em silêncio.
  assert.deepEqual(M.fromField({ type: 'pairs' }, '✈️ Viagem:Férias'),
    [{ category: '✈️ Viagem', schedule: 'Férias' }]);
  assert.deepEqual(M.fromField({ type: 'pairs' }, '✈️ Viagem: Férias'),
    [{ category: '✈️ Viagem', schedule: 'Férias' }]);
  assert.equal(M.toField({ type: 'pairs' },
    [{ category: '✈️ Viagem', schedule: 'Férias' }, { category: 'Casa', schedule: 'Reforma' }]),
  '✈️ Viagem: Férias\nCasa: Reforma', 'espaço depois dos dois-pontos no campo');
  assert.deepEqual(M.fromField({ type: 'pairs' }, M.toField({ type: 'pairs' },
    [{ category: '✈️ Viagem', schedule: 'Férias' }])), [{ category: '✈️ Viagem', schedule: 'Férias' }]);
  assert.deepEqual(M.fromField({ type: 'pairs' }, 'Casa: Reforma:Obra'),
    [{ category: 'Casa: Reforma', schedule: 'Obra' }]);
  // Linha sem ':' não vira par pela metade — some.
  assert.deepEqual(M.fromField({ type: 'pairs' }, 'sem separador'), []);
});

// ─── Numéricos e booleanos ───────────────────────────────────────────────────

test('numérico em branco é undefined — deixa o default do schema valer', () => {
  // `null` seria gravado e o validador o recusaria como tipo errado; undefined
  // faz a página apagar a chave, e o servidor aplica o default declarado.
  assert.equal(M.fromField({ type: 'number' }, ''), undefined);
  assert.equal(M.fromField({ type: 'percent' }, '  '), undefined);
  assert.equal(M.fromField({ type: 'number' }, '6'), 6);
  assert.equal(M.fromField({ type: 'percent' }, '70'), 0.7);
});

// O arquivo guarda RAZÃO (0.7); a página mostra e lê PERCENTUAL ("70"). Misturar
// as unidades dá 7000% ou 0,7% — o teste de ida e volta é o que prende as duas.
test('percentual: o campo mostra percentual pt-BR e grava a mesma razão de volta', () => {
  const spec = { type: 'percent' };
  const casos = [[0, '0'], [0.005, '0,5'], [0.07, '7'], [0.2, '20'], [0.7, '70'], [0.3333, '33,33'], [1, '100']];
  for (const [razao, texto] of casos) {
    assert.equal(M.toField(spec, razao), texto, `${razao} no campo`);
    assert.equal(M.fromField(spec, texto), razao, `"${texto}" de volta`);
  }
  assert.equal(M.toField(spec, undefined), '');
  assert.equal(M.toField(spec, null), '');
  assert.equal(M.fromField(spec, ''), undefined, 'vazio deixa o default valer');
  assert.equal(M.fromField(spec, '70%'), 0.7, 'o símbolo digitado não atrapalha');
  assert.equal(M.fromField(spec, ' 12,5 '), 0.125);
  assert.equal(M.fromField(spec, 'abc'), undefined);
});

test('percentual: o limite do validador sai na unidade que a pessoa digitou', () => {
  const { validateValue } = require('../config/config-schema.js');
  assert.equal(validateValue({ path: 'x', type: 'percent', min: 0, max: 1 }, 1.5),
    'Máximo 100% (1 no arquivo).');
  assert.equal(validateValue({ path: 'x', type: 'percent', min: 0, max: 0.2 }, 0.25),
    'Máximo 20% (0.2 no arquivo).');
});

test('booleano é booleano de verdade, não string', () => {
  assert.equal(M.fromField({ type: 'boolean' }, true), true);
  assert.equal(M.toField({ type: 'boolean' }, undefined), false);
});

// ─── Round-trip sobre o schema real ──────────────────────────────────────────

test('a configuração de referência sobrevive a um ciclo completo campo a campo', () => {
  // Este é o teste que pega uma conversão só-de-ida: simula abrir a página e
  // salvar sem tocar em nada, e exige que cada valor volte idêntico.
  const p = baseParameters();
  for (const spec of allVars()) {
    if (spec.type === 'accounts') continue;   // tabela própria, testada abaixo
    const original = M.getPath(p, spec.path);
    if (original === undefined) continue;
    const volta = M.fromField(spec, M.toField(spec, original));
    // Segredo e texto vazio voltam como '' — a página trata isso pela sentinela.
    if (original === '' && volta === '') continue;
    // O que precisa sobreviver é o valor EFETIVO, não a chave literal: campo em
    // branco agora omite a chave, e omitir significa exatamente o default do
    // schema. Comparar sem resolver reprovaria uma omissão que não muda nada —
    // e, mais importante, deixaria passar uma que muda.
    const efetivo = volta === undefined ? defaultFor(spec.path) : volta;
    assert.deepEqual(efetivo, original, `${spec.path} não sobreviveu ao ciclo`);
  }
});

// ─── Formulário ──────────────────────────────────────────────────────────────

test('buildForm agrupa pelas abas, na ordem declarada, sem perder seção', () => {
  const abas = M.buildForm(SCHEMA, TABS);
  assert.deepEqual(abas.map(a => a.label), ['Plano', 'Contas e categorias', 'Automação', 'Avisos', 'Conexões', 'Sistema']);
  const total = abas.reduce((n, a) => n + a.secoes.length, 0);
  assert.equal(total, SCHEMA.length, 'alguma seção ficou fora de uma aba');
});

test('fieldLocation diz aba, cartão e nível — e null para caminho desconhecido', () => {
  assert.deepEqual(M.fieldLocation(SCHEMA, 'daemon.syncWindows'),
    { tab: 'automacao', section: 'daemon', tier: 'core' });
  assert.deepEqual(M.fieldLocation(SCHEMA, 'categorias.fixos'),
    { tab: 'contas', section: 'pilares', tier: 'core' });
  // A reserva em meses tem cartão próprio: no cartão dos pilares ela se perdia
  // entre os quatro sliders de percentual.
  assert.deepEqual(M.fieldLocation(SCHEMA, 'plano.reserveTargetMonths'),
    { tab: 'plano', section: 'reserva', tier: 'core' });
  assert.equal(M.fieldLocation(SCHEMA, 'nao.existe'), null);
});

test('o resumo do que mudou nomeia o campo e traduz o valor', () => {
  const antes = baseParameters();
  const depois = baseParameters();
  depois.plano.reserveTargetMonths = 9;
  depois.notify.daily = 'off';

  const mudancas = M.collectChanges(SCHEMA, antes, depois);
  assert.equal(mudancas.length, 2);
  const reserva = mudancas.find(m => m.path === 'plano.reserveTargetMonths');
  assert.equal(reserva.label, 'Reserva de emergência (meses)');
  assert.equal(reserva.de, '6');
  assert.equal(reserva.para, '9');
});

test('diff de contas resume quantidade e campos sem object Object', () => {
  const before = baseParameters();
  before.contas = [{ id: 'a', rotulo: 'A', papel: 'corrente' }];
  const after = structuredClone(before);
  after.contas[0].rotulo = 'Conta A';
  const change = M.collectChanges(SCHEMA, before, after).find(item => item.path === 'contas');
  assert.equal(change.de, '1 conta');
  assert.match(change.para, /1 conta.*rótulo alterado/);
  assert.doesNotMatch(JSON.stringify(change), /\[object Object\]/);
});

test('diff de referência de categoria promovida a objeto mostra o rótulo, não object Object', () => {
  // `upgradeRefs` promove o nome digitado a `{id, rotulo, tipo}` assim que o
  // catálogo vivo do orçamento permite decidir sem ambiguidade — é a migração
  // pretendida, documentada em `upgradeRefs`. O diálogo "Salvar configuração?"
  // mostrava "[object Object]" nesse caminho, que é o mais comum de todos: o
  // PRIMEIRO save de qualquer instalação nova contra um orçamento real, com
  // os nomes de categoria batendo (achado no teste de integração Docker,
  // 2026-09-23).
  const antes = baseParameters();
  const depois = structuredClone(antes);
  depois.categorias.investimento = { id: 'cat-inv', rotulo: 'Investimentos', tipo: 'categoria' };
  depois.categorias.reserva = { id: 'cat-res', rotulo: 'Economias', tipo: 'categoria' };

  const mudancas = M.collectChanges(SCHEMA, antes, depois);
  assert.doesNotMatch(JSON.stringify(mudancas), /\[object Object\]/);
  // A representação no arquivo muda de string para objeto — é uma alteração
  // real (a promoção em si). O que o bug quebrava era só o TEXTO exibido.
  const investimento = mudancas.find(m => m.path === 'categorias.investimento');
  const reserva = mudancas.find(m => m.path === 'categorias.reserva');
  assert.equal(investimento.para, 'Investimentos');
  assert.equal(reserva.para, 'Economias');
});

test('o resumo NUNCA imprime o valor de um segredo', () => {
  // Ele vai para a tela do diálogo de confirmação.
  const antes = baseParameters();
  const depois = baseParameters();
  depois.actual.password = 'senha-nova-secreta';
  depois.pushover = { user: '', token: 'token-secreto' };

  const mudancas = M.collectChanges(SCHEMA, antes, depois);
  const serializado = JSON.stringify(mudancas);
  assert.equal(serializado.includes('senha-nova-secreta'), false);
  assert.equal(serializado.includes('token-secreto'), false);
  assert.ok(mudancas.every(m => m.para === '•••' || !m.path.includes('password')));
});

test('percentual e dinheiro aparecem legíveis no resumo', () => {
  const antes = baseParameters();
  const depois = baseParameters();
  depois.plano.fixedRatioMax = 0.55;
  depois.plano.investmentTarget = 5000000;

  const mudancas = M.collectChanges(SCHEMA, antes, depois);
  assert.equal(mudancas.find(m => m.path === 'plano.fixedRatioMax').para, '55%');
  assert.equal(mudancas.find(m => m.path === 'plano.investmentTarget').para, 'R$ 50000,00');
});

test('sem mudança, nenhuma mudança', () => {
  assert.deepEqual(M.collectChanges(SCHEMA, baseParameters(), baseParameters()), []);
});

test('ordem de chave não é mudança', () => {
  // `JSON.stringify` é sensível à ordem, e o formulário monta o objeto de conta
  // numa ordem diferente da gravada (`chequeEspecial` depois de `pluggy`,
  // porque é a ordem em que as células são lidas). Com o stringify cru, a
  // página abria com "1 alteração não salva" sem ninguém ter tocado em nada.
  const antes = baseParameters();
  antes.contas = [{ id: 'a', rotulo: 'A', papel: 'corrente', chequeEspecial: 100, pluggy: true }];
  const depois = baseParameters();
  depois.contas = [{ id: 'a', rotulo: 'A', papel: 'corrente', pluggy: true, chequeEspecial: 100 }];

  assert.equal(M.stableStringify(antes.contas), M.stableStringify(depois.contas));
  assert.deepEqual(M.collectChanges(SCHEMA, antes, depois), []);
});

test('stableStringify continua distinguindo valores de verdade', () => {
  // Ordenar chave não pode virar "tudo é igual".
  assert.notEqual(M.stableStringify({ a: 1 }), M.stableStringify({ a: 2 }));
  assert.notEqual(M.stableStringify({ a: 1 }), M.stableStringify({ a: 1, b: 1 }));
  assert.notEqual(M.stableStringify([1, 2]), M.stableStringify([2, 1]), 'ordem de ARRAY é significativa');
  assert.equal(M.stableStringify(null), 'null');
  assert.equal(M.stableStringify(undefined), 'null');
});

test('segredo com a sentinela não conta como alteração', () => {
  // A sentinela significa "não toquei". Sem esta regra, todo campo de segredo
  // apareceria como mudança já na carga — o GET não traz o valor.
  const antes = baseParameters();
  const depois = baseParameters();
  depois.actual.password = '__actualplus_keep__';
  assert.deepEqual(M.collectChanges(SCHEMA, antes, depois, '__actualplus_keep__'), []);
  // Sem informar a sentinela, ela é só mais um valor — e aí muda.
  assert.equal(M.collectChanges(SCHEMA, antes, depois).length, 1);
});

test('erro de linha de tabela é anexado ao campo pai, que é quem tem caixa', () => {
  const mapa = M.errorsByPath([
    { path: 'contas[2].id', message: 'ID repetido' },
    { path: 'contas', message: 'Nenhuma conta com papel "reserva"' },
    { path: 'actual.serverUrl', message: 'URL inválida' },
  ]);
  assert.deepEqual(mapa.get('contas'), ['ID repetido', 'Nenhuma conta com papel "reserva"']);
  assert.deepEqual(mapa.get('actual.serverUrl'), ['URL inválida']);
});

test('rowErrors separa o erro de cada linha da tabela do erro da tabela inteira', () => {
  const r = M.rowErrors([
    { path: 'contas[2].dividaId', message: 'dividaId só vale em empréstimo' },
    { path: 'contas[2].id', message: 'ID repetido' },
    { path: 'contas[0].rotulo', message: 'Rótulo vazio' },
    { path: 'contas', message: 'Nenhuma conta com papel "reserva"' },
    { path: 'contasExtra[1].x', message: 'outro campo' },
    { path: 'actual.serverUrl', message: 'URL inválida' },
  ], 'contas');
  assert.deepEqual([...r.rows.entries()], [
    [2, ['dividaId só vale em empréstimo', 'ID repetido']],
    [0, ['Rótulo vazio']],
  ]);
  assert.deepEqual(r.rest, ['Nenhuma conta com papel "reserva"']);
  assert.deepEqual(M.rowErrors(undefined, 'contas'), { rows: new Map(), rest: [] });
});

test('mergeAccountEdits preserva metadados não editáveis da conta', () => {
  const original = [{
    id: 'loan-account', rotulo: 'Empréstimo', papel: 'emprestimo',
    dividaId: 'loan-123', futureMetadata: { source: 'open-finance' },
  }];
  const edits = [{
    originId: 'loan-account',
    value: { id: 'loan-account', rotulo: 'Empréstimo pessoal', papel: 'emprestimo' },
  }];

  assert.deepEqual(M.mergeAccountEdits(original, edits), [{
    id: 'loan-account', rotulo: 'Empréstimo pessoal', papel: 'emprestimo',
    dividaId: 'loan-123', futureMetadata: { source: 'open-finance' },
  }]);
});

test('mergeAccountEdits remove somente opcionais editáveis ausentes', () => {
  const original = [{
    id: 'a', rotulo: 'A', papel: 'corrente', pluggy: true, extratoDiaUtil: true,
    chequeEspecial: 10000, chequeEspecialModo: 'manual',
    contrapartida: 3, contrapartidaTeto: 50000,
    dividaId: 'debt-a',
  }];
  const edits = [{ originId: 'a', value: { id: 'a', rotulo: 'A', papel: 'corrente' } }];
  assert.deepEqual(M.mergeAccountEdits(original, edits), [{
    id: 'a', rotulo: 'A', papel: 'corrente', dividaId: 'debt-a',
  }], 'contrapartida e teto zerados/apagados não podem sobreviver ao merge');
});

test('mergeAccountEdits preserva a contrapartida preenchida da previdência', () => {
  const original = [{ id: 'p', rotulo: 'Previdência', papel: 'previdencia' }];
  const edits = [{
    originId: 'p',
    value: { id: 'p', rotulo: 'Previdência', papel: 'previdencia', contrapartida: 5, contrapartidaTeto: 120000 },
  }];
  assert.deepEqual(M.mergeAccountEdits(original, edits), [{
    id: 'p', rotulo: 'Previdência', papel: 'previdencia', contrapartida: 5, contrapartidaTeto: 120000,
  }]);
});

test('mergeAccountEdits diferencia remoção e linha nova', () => {
  const original = [
    { id: 'a', rotulo: 'A', papel: 'corrente', dividaId: 'debt-a' },
    { id: 'b', rotulo: 'B', papel: 'corrente', dividaId: 'debt-b' },
  ];
  const edits = [
    { originId: 'b', value: { id: 'b', rotulo: 'B', papel: 'corrente' } },
    { originId: '', value: { id: 'c', rotulo: 'C', papel: 'corrente' } },
  ];
  assert.deepEqual(M.mergeAccountEdits(original, edits), [
    { id: 'b', rotulo: 'B', papel: 'corrente', dividaId: 'debt-b' },
    { id: 'c', rotulo: 'C', papel: 'corrente' },
  ]);
});

// ─── Caminhos ────────────────────────────────────────────────────────────────

test('setPath cria o caminho intermediário que faltar', () => {
  const obj = {};
  M.setPath(obj, 'llm.anthropic.apiKey', 'sk-x');
  assert.deepEqual(obj, { llm: { anthropic: { apiKey: 'sk-x' } } });
});

test('getPath atravessa sem lançar quando o meio não existe', () => {
  assert.equal(M.getPath({}, 'a.b.c'), undefined);
  assert.equal(M.getPath({ a: 'texto' }, 'a.b'), undefined);
});

// ─── Texto auxiliar: três destinos ───────────────────────────────────────────

test('hint comum vira tooltip, e nada fica inline', () => {
  const d = M.hintDestinos({ path: 'actual.serverUrl', hint: 'URL do servidor self-hosted.' });
  assert.equal(d.tooltip, 'URL do servidor self-hosted.');
  assert.deepEqual(d.inline, []);
});

test('o hint de um segredo é explicação, e também vai para o tooltip', () => {
  const d = M.hintDestinos({ path: 'actual.password', hint: 'Senha do Actual Budget.', secret: true });
  assert.equal(d.tooltip, 'Senha do Actual Budget.');
});

test('segredo JÁ GRAVADO ganha a nota inline de manter, neutra (não é aviso)', () => {
  const d = M.hintDestinos(
    { path: 'actual.password', hint: 'Senha do Actual Budget.', secret: true },
    { secretSet: true },
  );
  assert.deepEqual(d.inline, [{ texto: 'Em branco mantém a atual.', warn: false }]);
});

test('segredo AINDA NÃO GRAVADO não promete manter nada', () => {
  const d = M.hintDestinos(
    { path: 'pushover.token', hint: 'App token do Pushover.', secret: true },
    { secretSet: false },
  );
  assert.deepEqual(d.inline, []);
});

test('requiresRestart é status real: fica inline mesmo sem ser segredo, e marcado como warn', () => {
  const d = M.hintDestinos({ path: 'llm.provider', hint: 'Provedor do LLM.', requiresRestart: true });
  assert.equal(d.tooltip, 'Provedor do LLM.');
  assert.deepEqual(d.inline, [{ texto: 'Só passa a valer depois de reiniciar o Actual+.', warn: true }]);
});

test('segredo gravado que também exige restart acumula as duas notas, manter primeiro — só a de restart é warn', () => {
  const d = M.hintDestinos(
    { path: 'x.y', hint: 'h', secret: true, requiresRestart: true },
    { secretSet: true },
  );
  assert.deepEqual(d.inline, [
    { texto: 'Em branco mantém a atual.', warn: false },
    { texto: 'Só passa a valer depois de reiniciar o Actual+.', warn: true },
  ]);
});

test('campo sem hint não inventa tooltip', () => {
  const d = M.hintDestinos({ path: 'x.y' });
  assert.equal(d.tooltip, '');
  assert.deepEqual(d.inline, []);
});

test('todo campo do schema real tem hint, e todo hint vira tooltip', () => {
  const { SCHEMA } = require('../config/config-schema.js');
  for (const secao of SCHEMA) {
    for (const v of secao.vars) {
      const d = M.hintDestinos(v, { secretSet: false });
      assert.equal(d.tooltip, v.hint, `${v.path} perdeu a explicação`);
    }
  }
});

test('todo campo secret do schema real, uma vez gravado, recebe a nota de manter', () => {
  const { SCHEMA } = require('../config/config-schema.js');
  const secrets = SCHEMA.flatMap(s => s.vars).filter(v => v.secret);
  assert.equal(secrets.length, 14, 'mudou o número de segredos — revise a spec');
  for (const v of secrets) {
    const d = M.hintDestinos(v, { secretSet: true });
    assert.ok(d.inline.some(n => n.texto === 'Em branco mantém a atual.' && n.warn === false),
      `${v.path} sem a nota de manter (neutra)`);
  }
});

// ─── Próximos passos ─────────────────────────────────────────────────────────

const NEXT_STEPS_SCHEMA = [
  {
    id: 'categorias', section: 'Categorias', tab: 'dinheiro',
    vars: [
      { path: 'categorias.receitaRecorrente', type: 'refList', tier: 'core' },
      { path: 'categorias.fixos', type: 'refList', tier: 'core' },
      { path: 'categorias.gastoLivre', type: 'refList', tier: 'core' },
      { path: 'categorias.reserva', type: 'ref', tier: 'core' },
      { path: 'categorias.investimento', type: 'ref', tier: 'core' },
      { path: 'categorias.envelopeDiario', type: 'categoryPairs', tier: 'advanced' },
    ],
  },
];
const EM_CATEGORIAS = { tab: 'dinheiro', section: 'categorias', tier: 'core' };

test('nextStepsView: null com setupNeeded, mesmo com itens pendentes', () => {
  const nextSteps = { items: [{ id: 'fixos', facts: {} }], dismissed: [], actualUrl: 'https://x' };
  assert.equal(M.nextStepsView(nextSteps, NEXT_STEPS_SCHEMA, true), null);
});

test('nextStepsView: null com orçamento ilegível (nextSteps null)', () => {
  assert.equal(M.nextStepsView(null, NEXT_STEPS_SCHEMA, false), null);
});

test('nextStepsView: sem itens, listas vazias e não null', () => {
  const view = M.nextStepsView({ items: [], dismissed: [], actualUrl: 'https://x' }, NEXT_STEPS_SCHEMA, false);
  assert.deepEqual(view, { pending: [], dismissed: [] });
});

test('nextStepsView: item de campo aponta para o path e a aba certos', () => {
  const nextSteps = { items: [{ id: 'fixos', facts: {} }], dismissed: [], actualUrl: 'https://x' };
  const view = M.nextStepsView(nextSteps, NEXT_STEPS_SCHEMA, false);
  assert.equal(view.pending.length, 1);
  assert.deepEqual(view.pending[0].action, { kind: 'field', path: 'categorias.fixos', ...EM_CATEGORIAS });
  assert.ok(view.pending[0].title);
  assert.ok(view.pending[0].consequence);
});

test('nextStepsView: aporte com categoria não resolvida aponta para o campo', () => {
  const nextSteps = {
    items: [{ id: 'aporte-reserva', facts: { categoryResolved: false, schedulePresent: false } }],
    dismissed: [], actualUrl: 'https://x',
  };
  const view = M.nextStepsView(nextSteps, NEXT_STEPS_SCHEMA, false);
  assert.deepEqual(view.pending[0].action, { kind: 'field', path: 'categorias.reserva', ...EM_CATEGORIAS });
});

test('nextStepsView: aporte com categoria resolvida e sem agendamento aponta para o Actual', () => {
  const nextSteps = {
    items: [{ id: 'aporte-investimentos', facts: { categoryResolved: true, schedulePresent: false } }],
    dismissed: [], actualUrl: 'https://x',
  };
  const view = M.nextStepsView(nextSteps, NEXT_STEPS_SCHEMA, false);
  assert.deepEqual(view.pending[0].action, { kind: 'actual' });
});

test('nextStepsView: cada um dos seis ids tem título e consequência', () => {
  const items = [
    'receita-recorrente', 'fixos', 'gasto-livre', 'folga-envelope',
  ].map(id => ({ id, facts: {} })).concat([
    { id: 'aporte-reserva', facts: { categoryResolved: true, schedulePresent: false } },
    { id: 'aporte-investimentos', facts: { categoryResolved: false, schedulePresent: false } },
  ]);
  const view = M.nextStepsView({ items, dismissed: [], actualUrl: 'https://x' }, NEXT_STEPS_SCHEMA, false);
  assert.equal(view.pending.length, 6);
  for (const item of view.pending) {
    assert.ok(item.title, `${item.id} sem título`);
    assert.ok(item.consequence, `${item.id} sem consequência`);
  }
});

test('nextStepsView: dispensado sai de pending e entra em dismissed', () => {
  const nextSteps = {
    items: [{ id: 'fixos', facts: {} }, { id: 'gasto-livre', facts: {} }],
    dismissed: ['fixos'], actualUrl: 'https://x',
  };
  const view = M.nextStepsView(nextSteps, NEXT_STEPS_SCHEMA, false);
  assert.deepEqual(view.pending.map(i => i.id), ['gasto-livre']);
  assert.deepEqual(view.dismissed.map(i => i.id), ['fixos']);
});

// Chave nova no schema chega AUSENTE no parameters.json de quem já configurou.
// Ausente vale o default; comparar `undefined` com o `[]` que o campo em branco
// produz fazia a página abrir com "1 alteração não salva" sem ninguém tocar em
// nada (medido ao criar `categorias.dividas`, v2.199.0).
test('collectChanges: chave ausente igual ao default do schema não é alteração', () => {
  const schema = [{ vars: [
    { path: 'categorias.dividas', type: 'refList', default: [], label: 'Categorias de dívida' },
    { path: 'plano.meses', type: 'number', default: 6, label: 'Meses' },
  ] }];
  const antes = { categorias: {}, plano: {} };
  assert.deepEqual(M.collectChanges(schema, antes, { categorias: { dividas: [] }, plano: { meses: 6 } }), []);
  const mudou = M.collectChanges(schema, antes, { categorias: { dividas: ['💳 Dívidas'] }, plano: {} });
  assert.deepEqual(mudou.map(m => m.path), ['categorias.dividas']);
});

test('collectChanges: texto vazio ausente/nulo no arquivo igual ao vazio do campo', () => {
  const antes = baseParameters();
  antes.pluggy = { clientId: 'id', clientSecret: 'segredo' };
  const depois = structuredClone(antes);
  depois.pluggy.clientSecretCriadoEm = '';
  assert.deepEqual(M.collectChanges(SCHEMA, antes, depois), []);

  const comNulo = structuredClone(antes);
  comNulo.pluggy.clientSecretCriadoEm = null;
  const depoisNulo = structuredClone(comNulo);
  depoisNulo.pluggy.clientSecretCriadoEm = '';
  assert.deepEqual(M.collectChanges(SCHEMA, comNulo, depoisNulo), []);

  const digitou = structuredClone(antes);
  digitou.pluggy.clientSecretCriadoEm = '2026-12-15';
  assert.deepEqual(M.collectChanges(SCHEMA, antes, digitou).map(m => m.path),
    ['pluggy.clientSecretCriadoEm']);
});

// ─── Seletor de modelo de LLM ────────────────────────────────────────────────

const LISTA = {
  available: true,
  models: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
    { id: 'gpt-5', label: 'gpt-5' },
  ],
};

test('modelo: lista viva com o salvo marcado, vazio como padrão, sem aviso', () => {
  const v = M.llmModelOptions(LISTA, 'claude-sonnet-5', { defaultModel: 'claude-opus-5-5' });
  assert.deepEqual(v.options.map(o => [o.value, o.label, o.selected]), [
    ['', 'Padrão — claude-opus-5-5', false],
    ['claude-opus-5-5', 'Claude Opus 5.5 · claude-opus-5-5', false],
    ['claude-sonnet-5', 'Claude Sonnet 5 · claude-sonnet-5', true],
    ['gpt-5', 'gpt-5', false],
  ], 'quando o nome já é o id, não repete');
  assert.deepEqual([v.note, v.warn], [null, false]);
});

test('modelo: vazio sem default vira "(nenhum)" — fallback desligado', () => {
  const v = M.llmModelOptions(LISTA, '', { defaultModel: '' });
  assert.deepEqual(v.options[0], { value: '', label: '(nenhum)', selected: true });
  assert.equal(v.options.filter(o => o.selected).length, 1);
});

test('modelo salvo fora da lista aparece marcado e avisa — nunca some nem é trocado', () => {
  const v = M.llmModelOptions(LISTA, 'claude-opus-latest', { defaultModel: 'claude-opus-5-5' });
  assert.deepEqual(v.options[1], {
    value: 'claude-opus-latest', label: 'claude-opus-latest — não disponível na conta', selected: true,
  });
  assert.equal(v.warn, true);
  assert.match(v.note, /não está na lista/);
});

test('lista carregando ou indisponível: só o valor salvo, com a nota do motivo', () => {
  const carregando = M.llmModelOptions(null, 'claude-sonnet-5', { defaultModel: 'claude-opus-5-5' });
  assert.deepEqual(carregando.options.map(o => [o.value, o.selected]), [['', false], ['claude-sonnet-5', true]]);
  assert.match(carregando.note, /Carregando/);
  assert.equal(carregando.warn, false);

  const fora = M.llmModelOptions({ available: false, models: [], error: 'Salve a chave de API para listar os modelos.' },
    'claude-sonnet-5', { defaultModel: 'claude-opus-5-5' });
  assert.equal(fora.options[1].label, 'claude-sonnet-5', 'sem lista não dá para afirmar que o modelo não existe');
  assert.equal(fora.note, 'Salve a chave de API para listar os modelos.');
  assert.equal(fora.warn, false);
});

// ─── Cartões e vistas ────────────────────────────────────────────────────────

test('cardsFor: normais e avançados separados por seção, erro abre o grupo', () => {
  const cards = M.cardsFor(SCHEMA, 'plano', new Map());
  assert.ok(cards.some(c => c.secao.id === 'projecao'));
  assert.ok(cards.every(c => c.vars.every(v => v.tier !== 'advanced')));
  for (const card of cards) {
    assert.equal(card.advanced.count, card.advanced.vars.length);
    assert.equal(card.advanced.open, false);
  }
  const actual = M.cardsFor(SCHEMA, 'conexoes', new Map([['actual.budgetId', ['erro']]]))
    .find(c => c.secao.id === 'actual');
  assert.equal(actual.advanced.open, true);
  assert.ok(actual.advanced.vars.some(v => v.path === 'actual.budgetId'));
});

// ─── Estado das conexões ─────────────────────────────────────────────────────

/** @param {any} [over] */
function statusCtx(over = {}) {
  return {
    values: {
      actual: { serverUrl: 'https://actual.exemplo.lan:5006', budgetName: 'Casa' },
      llm: { provider: 'anthropic', anthropic: { model: 'claude-opus-5-5' } },
      email: { smtpHost: 'smtp.exemplo.com', smtpUser: 'eu@exemplo.com', to: 'eu@exemplo.com' },
      pluggy: { clientId: 'id', itemIds: [] },
      notify: {},
    },
    secrets: {
      'actual.password': true, 'llm.anthropic.apiKey': true, 'email.smtpPass': true,
      'pluggy.clientSecret': true, 'pushover.user': true, 'pushover.token': true,
    },
    sourcesAvailable: true,
    consentHealth: [{ state: 'connected' }, { state: 'connected' }],
    llmModels: { anthropic: { available: true, models: [] } },
    notifySpecs: M.notifySpecs(SCHEMA),
    ...over,
  };
}
/** @param {any[]} lista @param {string} id */
const svc = (lista, id) => lista.find(s => s.id === id);

// A fonte das criptomoedas funciona sem chave: o cartão diz se há chave, e ela
// fica fora de `serviceStatuses` — sem chave não é conexão pedindo atenção.
test('cryptoSourceStatus: sem chave é desligado e oferece configurar; com chave, configurado', () => {
  assert.deepEqual(M.cryptoSourceStatus({}),
    { id: 'coingecko', label: 'CoinGecko', configured: false, state: 'off', text: 'Sem chave' });
  assert.deepEqual(M.cryptoSourceStatus({ 'coingecko.apiKey': true }),
    { id: 'coingecko', label: 'CoinGecko', configured: true, state: 'ok', text: 'Chave gravada' });
  assert.deepEqual(M.cryptoSourceStatus(undefined).state, 'off');
  assert.equal(svc(M.serviceStatuses(statusCtx({ secrets: { 'coingecko.apiKey': true } })), 'coingecko'), undefined);
});

test('serviceStatuses: o Actual fica pronto com a chave de API no lugar da senha', () => {
  const comChave = statusCtx({ secrets: { 'actual.apiKey': true } });
  assert.equal(svc(M.serviceStatuses(comChave), 'actual').state, 'ok');
  const semNada = statusCtx({ secrets: {} });
  assert.equal(svc(M.serviceStatuses(semNada), 'actual').state, 'warn');
});

test('serviceStatuses: tudo configurado e provado dá ok, com o resumo de cada um', () => {
  const lista = M.serviceStatuses(statusCtx());
  assert.deepEqual(lista.map(s => s.id), ['actual', 'pluggy', 'llm', 'email', 'pushover']);
  assert.ok(lista.every(s => s.state === 'ok'), JSON.stringify(lista));
  assert.equal(svc(lista, 'actual').text, 'actual.exemplo.lan · Casa');
  assert.equal(svc(lista, 'pluggy').text, '2 conexões em dia');
  // A lista viva não traz o modelo gravado: sobra o ID.
  assert.equal(svc(lista, 'llm').text, 'Anthropic · claude-opus-5-5');
  assert.equal(svc(lista, 'email').text, 'smtp.exemplo.com → eu@exemplo.com');
});

test('serviceStatuses: a IA diz o nome do modelo da lista viva, não o ID', () => {
  const lista = M.serviceStatuses(statusCtx({
    llmModels: { anthropic: { available: true, models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] } },
  }));
  assert.equal(svc(lista, 'llm').text, 'Anthropic · Claude Opus 5.5');
});

test('serviceStatuses: sem prova, o verde não aparece', () => {
  const semOrcamento = M.serviceStatuses(statusCtx({ sourcesAvailable: false }));
  assert.equal(svc(semOrcamento, 'actual').state, 'warn');

  const reconectar = M.serviceStatuses(statusCtx({ consentHealth: [{ state: 'login-error' }, { state: 'connected' }] }));
  assert.deepEqual(svc(reconectar, 'pluggy'), {
    id: 'pluggy', label: 'Pluggy', configured: true, state: 'warn', text: '1 conexão precisa de reconexão',
  });

  const carregando = M.serviceStatuses(statusCtx({ llmModels: { anthropic: null } }));
  assert.equal(svc(carregando, 'llm').state, 'wait');
  const chaveRuim = M.serviceStatuses(statusCtx({ llmModels: { anthropic: { available: false, error: 'HTTP 401' } } }));
  assert.deepEqual([svc(chaveRuim, 'llm').state, svc(chaveRuim, 'llm').text], ['warn', 'Anthropic · HTTP 401']);
});

test('serviceStatuses: item que a aplicação não enxerga pede atenção na Pluggy', () => {
  const lista = M.serviceStatuses(statusCtx({ consentHealth: [{ state: 'error' }, { state: 'connected' }] }));
  assert.deepEqual([svc(lista, 'pluggy').state, svc(lista, 'pluggy').text], ['warn', '1 conexão sem acesso da aplicação']);
  const os2 = M.serviceStatuses(statusCtx({ consentHealth: [{ state: 'error' }, { state: 'outdated' }] }));
  assert.equal(svc(os2, 'pluggy').text, '1 conexão precisa de reconexão · 1 conexão sem acesso da aplicação');
  assert.equal(M.CONSENT_STATE_LABEL['error'], 'Sem acesso da aplicação');
});

test('estados novos: aguardando ação reconecta no Passport; em atualização é só informativo', () => {
  assert.equal(M.CONSENT_STATE_LABEL['waiting-user-input'], 'Aguardando você');
  assert.equal(M.CONSENT_STATE_LABEL['updating'], 'Atualizando');
  assert.ok(M.RECONNECT_STATES.includes('waiting-user-input'));
  for (const list of [M.RECONNECT_STATES, M.AUTHORIZE_STATES]) assert.ok(!list.includes('updating'));
  const espera = M.serviceStatuses(statusCtx({ consentHealth: [{ state: 'waiting-user-input' }] }));
  assert.deepEqual([svc(espera, 'pluggy').state, svc(espera, 'pluggy').text], ['warn', '1 conexão precisa de reconexão']);
  const atualizando = M.serviceStatuses(statusCtx({ consentHealth: [{ state: 'updating' }, { state: 'connected' }] }));
  assert.equal(svc(atualizando, 'pluggy').state, 'ok');
});

test('serviceStatuses: canal desligado só pede atenção se algum relatório sai por ele', () => {
  const ctx = statusCtx();
  ctx.secrets = { ...ctx.secrets, 'pushover.user': false };
  // notify.errors sai pelo Pushover por padrão.
  assert.equal(svc(M.serviceStatuses(ctx), 'pushover').state, 'warn');
  ctx.values.notify = { errors: 'email' };
  assert.equal(svc(M.serviceStatuses(ctx), 'pushover').state, 'off');
  ctx.values.notify = { errors: 'both' };
  assert.equal(svc(M.serviceStatuses(ctx), 'pushover').state, 'warn');
  // Relatório não sai por Pushover: gravado assim, não conta como uso.
  ctx.values.notify = { errors: 'email', daily: 'pushover', weekly: 'both' };
  assert.equal(svc(M.serviceStatuses(ctx), 'pushover').state, 'off');
});

test('serviceStatuses: Actual sem senha ou sem orçamento pede atenção; o resto sem nada fica desligado', () => {
  const lista = M.serviceStatuses({ values: {}, secrets: {}, sourcesAvailable: false, consentHealth: [], llmModels: {} });
  assert.equal(svc(lista, 'actual').state, 'warn');
  assert.equal(svc(lista, 'pluggy').state, 'off');
  assert.equal(svc(lista, 'llm').state, 'off');
  assert.ok(lista.every(sv => sv.configured === false));
});

// ─── Matriz de canais, interruptor e slider ──────────────────────────────────

const NOTIFY_DAILY = allVars().find(v => v.path === 'notify.daily');
const NOTIFY_ERRORS = allVars().find(v => v.path === 'notify.errors');

test('matriz de canais: só Falhas oferece Pushover', () => {
  const notify = allVars().filter(v => v.path.startsWith('notify.'));
  assert.deepEqual(notify.filter(M.offersPushover).map(v => v.path), ['notify.errors']);
});

test('matriz de canais: relatório gravado com Pushover mostra só o e-mail que ele entrega', () => {
  assert.deepEqual(M.channelChecks(NOTIFY_DAILY, 'both'), { email: true, pushover: false });
  assert.deepEqual(M.channelChecks(NOTIFY_DAILY, 'pushover'), { email: false, pushover: false });
  assert.deepEqual(M.channelChecks(NOTIFY_DAILY, 'off'), { email: false, pushover: false });
});

test('matriz de canais: ida e volta dos quatro valores', () => {
  const casos = {
    email: { email: true, pushover: false },
    pushover: { email: false, pushover: true },
    both: { email: true, pushover: true },
    off: { email: false, pushover: false },
  };
  for (const [valor, caixas] of Object.entries(casos)) {
    assert.deepEqual(M.channelChecks(NOTIFY_ERRORS, valor), caixas, valor);
    assert.equal(M.channelFromChecks(caixas), valor);
  }
});

test('matriz de canais: ausente ou inválido mostra o default, que é o que o daemon usa', () => {
  assert.deepEqual(M.channelChecks(NOTIFY_DAILY, undefined), { email: true, pushover: false });
  assert.deepEqual(M.channelChecks(NOTIFY_DAILY, 'sms'), { email: true, pushover: false });
});

test('interruptor: enum off|apply e booleano, com ausente valendo o default', () => {
  const modo = allVars().find(v => v.path === 'autotransferencia.modo');
  assert.equal(M.switchOn(modo, 'apply'), true);
  assert.equal(M.switchOn(modo, 'off'), false);
  assert.equal(M.switchOn(modo, undefined), false);
  assert.equal(M.switchValue(modo, true), 'apply');
  assert.equal(M.switchValue(modo, false), 'off');
  const payees = allVars().find(v => v.path === 'llm.suggestPayees');
  assert.equal(M.switchOn(payees, true), true);
  assert.equal(M.switchValue(payees, false), false);
});

test('slider: faixa na unidade da tela e texto do valor do arquivo, sem arredondar', () => {
  const fixos = allVars().find(v => v.path === 'plano.fixedRatioMax');
  const reserva = allVars().find(v => v.path === 'plano.reserveTargetMonths');
  assert.deepEqual(M.sliderRange(fixos), { min: 0, max: 100, step: 1 });
  assert.deepEqual(M.sliderRange(reserva), { min: 1, max: 24, step: 1 });
  // Fora do passo: o texto mostra o que está gravado, não o que o cursor alcança.
  assert.equal(M.sliderText(fixos, 0.655), '65,5%');
  assert.equal(M.sliderText(fixos, undefined), '70%');
  assert.equal(M.sliderText(reserva, 6), '6 meses');
  assert.equal(M.sliderText(reserva, 1), '1 mês');
});

// Total dos quatro pilares no cartão "Quanto cabe em cada pilar?": a MESMA conta
// do validador do servidor (pontos-base inteiros, ausente = default), para a tela
// não dizer 100% e o salvar recusar 100,0000001%.
test('pilares: total ao vivo soma tetos e pisos e acusa o que passa de 100%', () => {
  const valores = { 'plano.fixedRatioMax': 0.7, 'plano.guiltFreeRatioMax': 0.2,
    'plano.investmentRatioMin': 0.05, 'plano.savingsRatioMin': 0.05 };
  const cheio = M.pillarRatioSum(SCHEMA, path => valores[path]);
  assert.deepEqual(cheio, { pct: '100', over: false, text: 'Total: 100% da receita-base' });

  const acima = M.pillarRatioSum(SCHEMA, path => ({ ...valores, 'plano.investmentRatioMin': 0.105 })[path]);
  assert.equal(acima.over, true);
  assert.equal(acima.pct, '105,5');
  assert.equal(acima.text, 'Total: 105,5% da receita-base — passa de 100%');

  // Em float, 50 + 32 + 7 + 11 passaria de 100%.
  const fecha = { 'plano.fixedRatioMax': 0.5, 'plano.guiltFreeRatioMax': 0.32,
    'plano.savingsRatioMin': 0.07, 'plano.investmentRatioMin': 0.11 };
  assert.equal(M.pillarRatioSum(SCHEMA, path => fecha[path]).over, false);

  // Ausente vale o default do schema (70 + 20 + 0 + 0).
  assert.equal(M.pillarRatioSum(SCHEMA, () => undefined).pct, '90');
});

// ─── Quadro de pilares ───────────────────────────────────────────────────────

const CATALOGO = {
  groups: [
    { id: 'g-casa', name: '🏠 Casa', isIncome: false },
    { id: 'g-lazer', name: '🎉 Lazer', isIncome: false },
    { id: 'g-xfer', name: '🔄 Xfers', isIncome: false },
    { id: 'g-rec', name: '💰 Receitas', isIncome: true },
  ],
  categories: [
    { id: 'c-aluguel', name: 'Aluguel', group: '🏠 Casa' },
    { id: 'c-luz', name: 'Luz', group: '🏠 Casa' },
    { id: 'c-rest', name: 'Restaurantes', group: '🎉 Lazer' },
    { id: 'c-viagem', name: 'Viagem', group: '🎉 Lazer' },
    { id: 'c-inv', name: 'Investimentos', group: '🔄 Xfers' },
    { id: 'c-sal', name: 'Salário', group: '💰 Receitas' },
  ],
};
/** @param {any} board */
const pilares = board => Object.fromEntries(board.groups.flatMap(g => g.cats.map(c => [c.name, c.pillar])));

test('quadro: receita e transferência ficam fora; grupo e categoria resolvem como o Plano', () => {
  const board = M.buildPillarBoard(CATALOGO, {
    fixos: ['🏠 Casa'], gastoLivre: [{ id: 'c-rest', rotulo: 'Restaurantes', tipo: 'categoria' }], transferencia: ['xfer'],
  });
  assert.deepEqual(board.groups.map(g => g.name), ['🏠 Casa', '🎉 Lazer']);
  assert.deepEqual(pilares(board), { Aluguel: 'fixos', Luz: 'fixos', Restaurantes: 'gastoLivre', Viagem: null });
});

test('quadro: categoria nas duas listas é Fixos, como em resolveClassification', () => {
  const board = M.buildPillarBoard(CATALOGO, { fixos: ['Luz'], gastoLivre: ['🏠 Casa'], transferencia: ['xfer'] });
  assert.deepEqual(pilares(board), { Aluguel: 'gastoLivre', Luz: 'fixos', Restaurantes: null, Viagem: null });
});

test('quadro: o clique cicla Fixos → Gasto livre → Outros, e o grupo aplica a todos', () => {
  let board = M.buildPillarBoard(CATALOGO, { fixos: [], gastoLivre: [], transferencia: ['xfer'] });
  board = M.clickPillar(board, { catId: 'c-luz' });
  assert.equal(pilares(board).Luz, 'fixos');
  board = M.clickPillar(board, { catId: 'c-luz' });
  assert.equal(pilares(board).Luz, 'gastoLivre');
  board = M.clickPillar(board, { catId: 'c-luz' });
  assert.equal(pilares(board).Luz, null);
  // Grupo dividido vai inteiro para Fixos; uniforme avança o ciclo.
  board = M.clickPillar(M.clickPillar(board, { catId: 'c-luz' }), { groupId: 'g-casa' });
  assert.deepEqual([pilares(board).Aluguel, pilares(board).Luz], ['fixos', 'fixos']);
  board = M.clickPillar(board, { groupId: 'g-casa' });
  assert.deepEqual([pilares(board).Aluguel, pilares(board).Luz], ['gastoLivre', 'gastoLivre']);
});

test('sliderFill: fração do trilho na unidade da tela, presa às pontas', () => {
  const teto = { type: 'percent', min: 0, max: 1 };
  const reserva = { type: 'number', min: 1, sliderMax: 24 };
  assert.equal(M.sliderFill(teto, 70), 70);
  assert.equal(M.sliderFill(teto, '65.5'), 65.5);
  assert.equal(M.sliderFill(reserva, 1), 0);
  assert.equal(M.sliderFill(reserva, 24), 100);
  assert.equal(M.sliderFill(reserva, 6), 21.7);
  assert.equal(M.sliderFill(reserva, 40), 100);
  assert.equal(M.sliderFill(teto, 'x'), 0);
});

test('stateAction: a faixa resolve o primeiro serviço que pede atenção', () => {
  const ok = { id: 'actual', state: 'ok', configured: true };
  const pluggy = { id: 'pluggy', state: 'warn', configured: true };
  const email = { id: 'email', state: 'warn', configured: false };
  assert.equal(M.stateAction([ok], []), null);
  assert.deepEqual(M.stateAction([ok, pluggy, email], [{ state: 'connected' }, { state: 'login-error' }]),
    { kind: 'link', label: 'Reconectar', href: 'https://passport.pluggy.ai' });
  assert.deepEqual(M.stateAction([pluggy], [{ state: 'error' }]),
    { kind: 'link', label: 'Autorizar', href: 'https://dashboard.pluggy.ai' });
  assert.deepEqual(M.stateAction([ok, email], []), { kind: 'open', label: 'Configurar', svc: 'email' });
  assert.deepEqual(M.stateAction([{ id: 'actual', state: 'warn', configured: true }], []),
    { kind: 'open', label: 'Abrir', svc: 'actual' });
});

test('lista em chips: default, off e ida e volta com o texto da textarea', () => {
  const spec = { type: 'refList', default: ['💼 Salário Líquido'] };
  assert.deepEqual(M.chipListState(spec, ''), { items: ['💼 Salário Líquido'], isDefault: true, off: false });
  assert.deepEqual(M.chipListState(spec, 'off'), { items: [], isDefault: false, off: true });
  assert.deepEqual(M.chipListState(spec, 'A\nB'), { items: ['A', 'B'], isDefault: false, off: false });
  // Partindo do default, acrescentar mantém o default.
  assert.equal(M.chipListAdd(spec, '', '🎉 Bônus'), '💼 Salário Líquido\n🎉 Bônus');
  assert.equal(M.chipListAdd(spec, 'A', 'A'), 'A', 'nome repetido entra uma vez');
  assert.equal(M.chipListAdd(spec, 'off', 'A'), 'A');
  // Tirar o último onde há default grava off — em branco o default voltaria.
  assert.equal(M.chipListRemove(spec, 'A', 'A'), 'off');
  assert.equal(M.chipListRemove(spec, '', '💼 Salário Líquido'), 'off');
  assert.equal(M.chipListRemove(spec, 'A\nB', 'A'), 'B');
  // Sem default, vazio é vazio.
  assert.equal(M.chipListRemove({ type: 'refList' }, 'A', 'A'), '');
  // O texto volta ao arquivo pelo mesmo fromField da textarea.
  assert.deepEqual(M.fromField(spec, M.chipListRemove(spec, 'A', 'A')), []);
  assert.equal(M.fromField(spec, ''), undefined);
});

test('quadro por pilar: Fixos, Gasto livre e Outros, cada um com os grupos que tem nele', () => {
  const board = M.buildPillarBoard(CATALOGO, {
    fixos: ['🏠 Casa'], gastoLivre: [{ id: 'c-rest', rotulo: 'Restaurantes', tipo: 'categoria' }], transferencia: ['xfer'],
  });
  const secoes = M.pillarSections(board);
  assert.deepEqual(secoes.map(x => [x.pillar, x.count]), [['fixos', 2], ['gastoLivre', 1], [null, 1]]);
  // Casa inteira em Fixos; Lazer dividido aparece nos dois pilares, só com a sua parte.
  assert.deepEqual(secoes[0].groups.map(g => [g.name, g.whole, g.cats.map(c => c.name)]), [['🏠 Casa', true, ['Aluguel', 'Luz']]]);
  assert.deepEqual(secoes[1].groups.map(g => [g.name, g.whole, g.cats.map(c => c.name)]), [['🎉 Lazer', false, ['Restaurantes']]]);
  assert.deepEqual(secoes[2].groups.map(g => [g.name, g.whole, g.cats.map(c => c.name)]), [['🎉 Lazer', false, ['Viagem']]]);
  // Pilar vazio continua na tela, com zero: é para onde se leva a categoria.
  const vazio = M.pillarSections(M.buildPillarBoard(CATALOGO, { fixos: [], gastoLivre: [], transferencia: ['xfer'] }));
  assert.deepEqual(vazio.map(x => x.count), [0, 0, 4]);
});

test('quadro → arquivo: grupo inteiro grava o grupo; grupo dividido grava as categorias', () => {
  let board = M.buildPillarBoard(CATALOGO, { fixos: [], gastoLivre: [], transferencia: ['xfer'] });
  board = M.clickPillar(board, { groupId: 'g-casa' });
  board = M.clickPillar(board, { catId: 'c-rest' });
  board = M.clickPillar(board, { catId: 'c-rest' });
  const refs = M.pillarBoardToRefs(board, { fixos: [], gastoLivre: [] });
  assert.deepEqual(refs, {
    fixos: [{ id: 'g-casa', rotulo: '🏠 Casa', tipo: 'grupo' }],
    gastoLivre: [{ id: 'c-rest', rotulo: 'Restaurantes', tipo: 'categoria' }],
  });
  // Nenhuma sobreposição possível: cada categoria cai em uma lista só.
  const volta = M.buildPillarBoard(CATALOGO, { ...refs, transferencia: ['xfer'] });
  assert.deepEqual(pilares(volta), pilares(board));
});

test('quadro → arquivo: tirar uma categoria de um grupo marcado converte o grupo em categorias', () => {
  let board = M.buildPillarBoard(CATALOGO, { fixos: ['🏠 Casa'], gastoLivre: [], transferencia: ['xfer'] });
  board = M.clickPillar(board, { catId: 'c-luz' });
  const refs = M.pillarBoardToRefs(board, { fixos: ['🏠 Casa'], gastoLivre: [] });
  assert.deepEqual(refs.fixos, [{ id: 'c-aluguel', rotulo: 'Aluguel', tipo: 'categoria' }]);
  assert.deepEqual(refs.gastoLivre, [{ id: 'c-luz', rotulo: 'Luz', tipo: 'categoria' }]);
});

test('quadro → arquivo: sem mudança, as referências gravadas voltam verbatim', () => {
  const anterior = { fixos: ['🏠 Casa'], gastoLivre: [{ id: 'c-rest', rotulo: 'Nome antigo', tipo: 'categoria' }] };
  const board = M.buildPillarBoard(CATALOGO, { ...anterior, transferencia: ['xfer'] });
  assert.deepEqual(M.pillarBoardToRefs(board, anterior), anterior);
});

test('quadro → arquivo: referência fora do quadro não some no save', () => {
  const anterior = { fixos: ['Categoria apagada', '💰 Receitas'], gastoLivre: [{ id: 'sumiu', rotulo: 'X' }] };
  let board = M.buildPillarBoard(CATALOGO, { ...anterior, transferencia: ['xfer'] });
  assert.deepEqual(board.outside, { fixos: ['Categoria apagada', '💰 Receitas'], gastoLivre: [{ id: 'sumiu', rotulo: 'X' }] });
  board = M.clickPillar(board, { catId: 'c-viagem' });
  const refs = M.pillarBoardToRefs(board, anterior);
  assert.deepEqual(refs.fixos.slice(0, 2), ['Categoria apagada', '💰 Receitas']);
  assert.deepEqual(refs.gastoLivre, [{ id: 'sumiu', rotulo: 'X' }]);
});


// ─── Busca ⌘K ────────────────────────────────────────────────────────────────

test('busca acha por rótulo, sem acento e sem caixa, com o trecho marcado', () => {
  const ix = M.buildSearchIndex(SCHEMA, TABS);
  const [primeiro, segundo] = M.searchSettings(ix, 'HORÁRIO');
  assert.equal(primeiro.path, 'daemon.syncWindows');
  assert.equal(segundo.path, 'daemon.lightSyncWindows');
  assert.deepEqual(primeiro.marca, { antes: '', trecho: 'Horário', depois: 's da sincronização completa' });
  assert.equal(primeiro.where, 'Automação · Sincronização');
  assert.equal(M.searchSettings(ix, 'sincronizacao')[0].path, 'daemon.syncWindows', 'acento não pode importar');
});

test('busca: achado só pela explicação sai quando algum rótulo ou caminho casa', () => {
  const ix = M.buildSearchIndex(SCHEMA, TABS);
  assert.deepEqual(M.searchSettings(ix, 'horário').map(r => r.path), ['daemon.syncWindows', 'daemon.lightSyncWindows']);
  // Sem rótulo nem caminho casando, a explicação continua achando.
  assert.ok(M.searchSettings(ix, 'conexão segura').some(r => r.path === 'email.smtpPort'));
});

test('describeValue fala a língua da tela nos enums com rótulo', () => {
  const spec = (p) => SCHEMA.flatMap(x => x.vars).find(v => v.path === p);
  assert.equal(M.describeValue(spec('autotransferencia.modo'), 'off'), 'Desligado');
  assert.equal(M.describeValue(spec('notify.daily'), 'both'), 'E-mail e Pushover');
  assert.equal(M.describeValue(spec('webpush.detail'), 'full'), 'Completo: favorecido, valor e conta');
  // Valor fora dos rótulos (arquivo editado à mão) aparece como está.
  assert.equal(M.describeValue(spec('webpush.detail'), 'xyz'), 'xyz');
});

test('busca acha pelo caminho do parameters.json e pela explicação, inclusive avançados', () => {
  const ix = M.buildSearchIndex(SCHEMA, TABS);
  assert.equal(M.searchSettings(ix, 'daemon.light')[0].path, 'daemon.lightSyncWindows');
  assert.ok(M.searchSettings(ix, 'conexão segura').some(r => r.path === 'email.smtpPort'));
  // Todas as palavras precisam aparecer.
  assert.equal(M.searchSettings(ix, 'teto fixos')[0].path, 'plano.fixedRatioMax');
  assert.deepEqual(M.searchSettings(ix, 'teto zzz'), []);
  assert.deepEqual(M.searchSettings(ix, '   '), []);
});

test('busca: coluna de conta leva à tabela de contas; menu entra no índice', () => {
  const ix = M.buildSearchIndex(SCHEMA, TABS);
  const cheque = M.searchSettings(ix, 'cheque especial')[0];
  assert.deepEqual([cheque.path, cheque.target], ['contas[].chequeEspecial', 'contas']);
  assert.equal(ix.some(entry => entry.id === 'avancado'), false);
  assert.match(ix.find(entry => entry.path === 'plano.savingsTarget').where, /Plano · .* · Avançado/);
  assert.doesNotMatch(ix.find(entry => entry.path === 'plano.safetyMargin').where, /Avançado/);
  assert.equal(M.searchSettings(ix, 'reiniciar')[0].id, 'restart');
  // Todos os campos estão no índice.
  assert.equal(ix.filter(e => e.kind === 'field' && e.path === e.target).length, 96);
});

const PURPOSE_CARDS = {
  plano: ['plano', 'reserva', 'folga', 'projecao'],
  contas: ['contas', 'pilares', 'receita', 'aporte', 'viagens-trabalho', 'categorias-tecnicas', 'envelope'],
  automacao: ['daemon', 'automacao', 'captura'],
  avisos: ['canais', 'email', 'pushover', 'webpush'],
  conexoes: ['actual', 'pluggy', 'llm', 'coingecko'],
  sistema: ['aparencia', 'frontend', 'mcp'],
};
test('abas por propósito preservam todos os caminhos, sem duplicar campos', () => {
  assert.deepEqual(TABS.map(t => t.id), Object.keys(PURPOSE_CARDS));
  for (const [tab, cards] of Object.entries(PURPOSE_CARDS)) {
    assert.deepEqual(M.buildForm(SCHEMA, TABS).find(t => t.id === tab).secoes.map(s => s.id), cards);
  }
  assert.deepEqual(allVars().map(v => v.path).sort(), require('./fixtures/configuracao-paths.json'));
  const expected = {
    'plano.investmentTarget': ['plano', 'reserva', 'advanced'],
    'plano.savingsTarget': ['plano', 'reserva', 'advanced'],
    'plano.safetyMarginModo': ['plano', 'folga', 'core'],
    'plano.safetyMargin': ['plano', 'folga', 'core'],
    'plano.expectedRealReturn': ['plano', 'projecao', 'advanced'],
    'forecast.cadenceFollows': ['plano', 'projecao', 'advanced'],
    'actual.envelopeDesde': ['contas', 'envelope', 'advanced'],
    'categorias.envelopeDiario': ['contas', 'envelope', 'advanced'],
    'localization.locale': ['sistema', 'aparencia', 'core'],
    'frontend.publicUrl': ['sistema', 'frontend', 'core'],
    'frontend.sessionDays': ['sistema', 'frontend', 'core'],
    'daemon.lightSyncWindows': ['automacao', 'daemon', 'core'],
    'email.smtpHost': ['avisos', 'email', 'connection'],
    'pushover.user': ['avisos', 'pushover', 'connection'],
  };
  for (const [path, [tab, section, tier]] of Object.entries(expected)) {
    assert.deepEqual(M.fieldLocation(SCHEMA, path), { tab, section, tier }, path);
  }
});

test('cartão da folga diária não nasce vazio: seus campos ficam fora do Avançado', () => {
  const folga = M.cardsFor(SCHEMA, 'plano', new Map()).find(c => c.secao.id === 'folga');
  assert.deepEqual(folga.vars.map(v => v.path), ['plano.safetyMarginModo', 'plano.safetyMargin']);
  assert.equal(folga.advanced.count, 0);
});

test('Mais opções agrupa avançados e abre por erro; condição usa valor atual', () => {
  const schema = [{ id: 'a', tab: 'plano', vars: [
    { path: 'normal', tier: 'core' },
    { path: 'extra', tier: 'advanced', showWhen: { path: 'on', equals: true } },
  ] }];
  assert.equal(M.cardsFor(schema, 'plano', new Map(), { on: false })[0].advanced.count, 0);
  const card = M.cardsFor(schema, 'plano', new Map([['extra', ['erro']]]), { on: false })[0];
  assert.equal(card.advanced.count, 1);
  assert.equal(card.advanced.open, true);
  assert.equal(M.cardsFor(schema, 'plano', new Map(), { on: true })[0].advanced.count, 1);
  assert.equal(M.fieldVisible({ showWhen: { path: 'on', notEquals: false } }, { on: true }), true);
});


test('showWhen declara condições reais e ocultos não entram no resumo de alterações', () => {
  const spec = path => SCHEMA.flatMap(section => section.vars).find(field => field.path === path);
  assert.deepEqual(spec('autotransferencia.documentos').showWhen, { path: 'autotransferencia.modo', equals: 'apply' });
  assert.deepEqual(spec('llm.autoCategorizeMinConfidence').showWhen, { path: 'llm.autoCategorize', equals: 'apply' });
  assert.deepEqual(spec('webpush.detail').showWhen, { path: 'webpush.enable', equals: true });
  const before = { webpush: { enable: false, detail: 'full' } };
  const after = { webpush: { enable: false, detail: 'discreet' } };
  assert.equal(M.collectChanges(SCHEMA, before, after).some(c => c.path === 'webpush.detail'), false);
  const errors = new Map([['webpush.detail', ['erro']]]);
  assert.equal(M.collectChanges(SCHEMA, before, after, undefined, errors).some(c => c.path === 'webpush.detail'), true);
  assert.equal(M.fieldVisible({ path: 'x', showWhen: { path: 'on', notEquals: false } }, { on: false }), false);
});

test('canais contam dependentes e credenciais da cópia não salva', () => {
  const specs = M.notifySpecs(SCHEMA);
  const values = { notify: Object.fromEntries(specs.map(s => [s.path.split('.')[1], 'off'])) };
  /** @type {Record<string, boolean>} */
  const secrets = {};
  assert.equal(M.notificationChannels(specs, values, secrets).email.count, 0);
  for (const spec of specs.slice(0, 3)) M.setPath(values, spec.path, 'email');
  assert.equal(M.notificationChannels(specs, values, secrets).email.count, 3);
  values.email = { smtpHost: 'smtp.test', smtpUser: 'user', smtpPass: 'new', to: 'a@test' };
  assert.equal(M.notificationChannels(specs, values, secrets).email.configured, true);
  values.email.smtpHost = ' ';
  assert.equal(M.notificationChannels(specs, values, secrets).email.configured, false);
  values.pushover = { user: 'new', token: 'new' };
  assert.equal(M.notificationChannels(specs, values, secrets).pushover.configured, true);
  const ctx = { values, secrets, notifySpecs: specs, llmModels: {}, consentHealth: [], sourcesAvailable: false };
  for (const id of ['email', 'pushover']) assert.equal(M.notificationChannels(specs, values, secrets)[id].configured,
    M.serviceStatuses({ ...ctx, secrets: { 'pushover.user': true, 'pushover.token': true } }).find(s => s.id === id).configured);
});


test('canais: defaults, restrições e segredos preservados seguem a faixa de estado', () => {
  const specs = M.notifySpecs(SCHEMA);
  const values = { notify: { morning: 'both', errors: 'both' }, email: {
    smtpHost: 'smtp.test', smtpUser: 'user', to: 'to@test', smtpPass: '__KEEP__',
  }, pushover: { user: '__KEEP__', token: '__KEEP__' } };
  const secrets = { 'email.smtpPass': true, 'pushover.user': true, 'pushover.token': true };
  const channels = M.notificationChannels(specs, values, secrets, '__KEEP__');
  assert.equal(channels.email.count, specs.length);
  assert.equal(channels.pushover.count, 1, 'relatórios exclusivos de e-mail não contam como Pushover');
  assert.equal(channels.email.configured, true);
  assert.equal(channels.pushover.configured, true);
  assert.equal(M.notificationChannels(specs, values, /** @type {Record<string, boolean>} */ ({}), '__KEEP__').email.configured, false);
  for (const service of M.serviceStatuses({ values, secrets, notifySpecs: specs, llmModels: {}, consentHealth: [], sourcesAvailable: false })) {
    if (channels[service.id]) assert.equal(channels[service.id].configured, service.configured);
  }
  values.notify.errors = 'off';
  assert.equal(M.notificationChannels(specs, values, secrets, '__KEEP__').pushover.count, 0);
});

test('canais exigem todas as credenciais e não contam segredos preservados como novos', () => {
  const specs = M.notifySpecs(SCHEMA);
  const values = { email: { smtpHost: 'smtp.test', smtpUser: 'user', to: 'to@test' } };
  const secrets = { 'email.smtpPass': true, 'pushover.user': true, 'pushover.token': true };
  assert.equal(M.notificationChannels(specs, values, secrets, '__KEEP__').email.configured, true);
  assert.equal(M.notificationChannels(specs, values, secrets, '__KEEP__').pushover.configured, true);
  for (const path of ['email.smtpHost', 'email.smtpUser', 'email.to']) {
    const draft = structuredClone(values);
    M.setPath(draft, path, ' ');
    assert.equal(M.notificationChannels(specs, draft, secrets, '__KEEP__').email.configured, false, path);
  }
  for (const path of Object.keys(secrets)) {
    const draft = structuredClone(values);
    M.setPath(draft, path, '__KEEP__');
    const channel = path.startsWith('email.') ? 'email' : 'pushover';
    const absent = { ...secrets, [path]: false };
    assert.equal(M.notificationChannels(specs, draft, absent, '__KEEP__')[channel].configured, false, path);
    M.setPath(draft, path, 'new-secret');
    assert.equal(M.notificationChannels(specs, draft, absent, '__KEEP__')[channel].configured, true, path);
  }
});

test('serviceStatuses: o sentinela de segredo não alterado vale o segredo salvo, como nos canais', () => {
  const specs = M.notifySpecs(SCHEMA);
  const base = { notifySpecs: specs, llmModels: {}, consentHealth: [], sourcesAvailable: false, keepSentinel: '__KEEP__' };
  const status = (/** @type {any} */ values, /** @type {Record<string, boolean>} */ secrets, id) =>
    M.serviceStatuses({ ...base, values, secrets }).find(s => s.id === id);
  const pushover = { pushover: { user: '__KEEP__', token: '__KEEP__' } };
  assert.equal(status(pushover, {}, 'pushover').configured, false, 'sentinela sem segredo salvo não é credencial');
  assert.notEqual(status(pushover, {}, 'pushover').state, 'ok');
  assert.equal(status(pushover, { 'pushover.user': true, 'pushover.token': true }, 'pushover').configured, true);
  assert.equal(status({ pushover: { user: 'novo', token: 'novo' } }, {}, 'pushover').configured, true, 'valor digitado vale');
  const smtp = { email: { smtpHost: 'smtp.test', smtpUser: 'user', to: 'to@test', smtpPass: '__KEEP__' } };
  assert.equal(status(smtp, {}, 'email').configured, false, 'SMTP com senha ausente');
  assert.notEqual(status(smtp, {}, 'email').state, 'ok');
  assert.equal(status(smtp, { 'email.smtpPass': true }, 'email').configured, true);
});

// ─── Provedores de LLM: grupos, validação e principal + reserva ──────────────

test('fieldGroups: campos agrupados sob o provedor, na ordem do schema', () => {
  const vars = allVars().filter(v => v.group);
  const grupos = M.fieldGroups(vars, { anthropic: 'Anthropic', deepseek: 'DeepSeek' });
  assert.deepEqual(grupos.map(g => g.id), ['anthropic', 'openai', 'deepseek', 'custom']);
  assert.equal(grupos[0].label, 'Anthropic');
  for (const grupo of grupos) {
    assert.ok(grupo.vars.length > 0, grupo.id);
    assert.ok(grupo.vars.every(v => v.group === grupo.id));
  }
  assert.deepEqual(M.fieldGroups(vars.filter(v => v.path.startsWith('llm.deepseek')), {}).map(g => g.label),
    ['deepseek'], 'sem rótulo, o id serve de nome');
});

test('fieldGroups: campos sem grupo ficam de fora (o provedor e a reserva)', () => {
  const vars = allVars().filter(v => ['llm.provider', 'llm.backupProvider', 'llm.anthropic.model'].includes(v.path));
  assert.deepEqual(M.fieldGroups(vars, {}).map(g => g.id), ['anthropic']);
  assert.deepEqual(M.fieldGroups([], {}), []);
});

test('serviceStatuses: IA mostra o principal e a reserva, cada um com seu estado', () => {
  const ctx = statusCtx({
    values: { ...statusCtx().values, llm: { provider: 'anthropic', backupProvider: 'deepseek',
      anthropic: { model: 'claude-opus-5-5' }, deepseek: { model: 'ds-chat' } } },
    secrets: { ...statusCtx().secrets, 'llm.deepseek.apiKey': false },
    llmModels: {
      anthropic: { available: true, models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] },
      deepseek: { available: false, models: [], error: 'Salve a chave de API para listar os modelos.' },
    },
  });
  const ia = svc(M.serviceStatuses(ctx), 'llm');
  assert.equal(ia.state, 'warn', 'reserva escolhida e sem chave pede atenção');
  assert.equal(ia.text, 'Anthropic · Claude Opus 5.5 · reserva DeepSeek: Não configurado');

  const pronto = statusCtx({
    values: { ...statusCtx().values, llm: { provider: 'anthropic', backupProvider: 'deepseek',
      anthropic: { model: 'claude-opus-5-5' }, deepseek: { model: 'ds-chat' } } },
    secrets: { ...statusCtx().secrets, 'llm.deepseek.apiKey': true },
    llmModels: {
      anthropic: { available: true, models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] },
      deepseek: { available: true, models: [{ id: 'ds-chat', label: 'deepseek-chat' }] },
    },
  });
  const ok = svc(M.serviceStatuses(pronto), 'llm');
  assert.deepEqual([ok.state, ok.text], ['ok', 'Anthropic · Claude Opus 5.5 · reserva DeepSeek: deepseek-chat']);
});

test('serviceStatuses: o teste de conexão atualiza o estado do principal e da reserva', () => {
  const ctx = statusCtx({
    values: { ...statusCtx().values, llm: { provider: 'anthropic', backupProvider: 'deepseek',
      anthropic: { model: 'claude-opus-5-5' }, deepseek: { model: 'ds-chat' } } },
    secrets: { ...statusCtx().secrets, 'llm.deepseek.apiKey': true },
    llmModels: {
      anthropic: { available: true, models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] },
      deepseek: { available: true, models: [{ id: 'ds-chat', label: 'deepseek-chat' }] },
    },
    llmProbe: {
      anthropic: { ok: true, model: 'claude-opus-5-5' },
      deepseek: { ok: false, error: 'Chave inválida para DeepSeek (HTTP 401).' },
    },
  });
  const ia = svc(M.serviceStatuses(ctx), 'llm');
  assert.equal(ia.state, 'warn', 'a reserva com erro pede atenção');
  assert.equal(ia.text, 'Anthropic · Claude Opus 5.5 · reserva DeepSeek: Chave inválida para DeepSeek (HTTP 401).');
});

test('serviceStatuses: Customizado usa a URL e o modelo, não a chave; nome de exibição aparece', () => {
  const ctx = statusCtx({
    values: { ...statusCtx().values, llm: { provider: 'custom',
      custom: { baseUrl: 'http://localhost:11434/v1', model: 'llama3', displayName: 'Ollama da sala' } } },
    secrets: {},
    llmModels: { custom: { available: true, models: [{ id: 'llama3', label: 'llama3' }] } },
  });
  const ia = svc(M.serviceStatuses(ctx), 'llm');
  assert.deepEqual([ia.state, ia.configured], ['ok', true]);
  assert.equal(ia.text, 'Ollama da sala · llama3');

  const semModelo = statusCtx({
    values: { ...statusCtx().values, llm: { provider: 'custom',
      custom: { baseUrl: 'http://localhost:11434/v1', model: '', displayName: '' } } },
    secrets: {}, llmModels: { custom: null },
  });
  assert.equal(svc(M.serviceStatuses(semModelo), 'llm').state, 'off');
});

test('llmIssues: URL, modelo, tempo limite e reserva igual ao principal, com mensagem clara', () => {
  const valido = {
    llm: { provider: 'custom', backupProvider: '', custom: {
      baseUrl: 'http://localhost:11434/v1', model: 'llama3', timeoutSec: 120 } },
  };
  assert.deepEqual(M.llmIssues(valido), []);

  /** @type {Array<[any, string, RegExp]>} */
  const casos = [
    [{ ...valido.llm, custom: { ...valido.llm.custom, baseUrl: 'ftp://x/v1' } }, 'llm.custom.baseUrl', /http:\/\/ ou https:\/\//],
    [{ ...valido.llm, custom: { ...valido.llm.custom, baseUrl: 'localhost:11434' } }, 'llm.custom.baseUrl', /http:\/\/ ou https:\/\//],
    [{ ...valido.llm, custom: { ...valido.llm.custom, model: ' ' } }, 'llm.custom.model', /modelo/i],
    [{ ...valido.llm, custom: { ...valido.llm.custom, timeoutSec: 1 } }, 'llm.custom.timeoutSec', /5 a 1800/],
    [{ ...valido.llm, backupProvider: 'custom' }, 'llm.backupProvider', /diferente do provedor principal/],
  ];
  for (const [llm, path, regex] of casos) {
    const erros = M.llmIssues({ llm });
    const erro = erros.find(e => e.path === path);
    assert.ok(erro, `${path}: ${JSON.stringify(erros)}`);
    assert.match(erro.message, regex);
  }
});

test('llmIssues: Customizado sem tempo limite vale o padrão do schema e salva', () => {
  const custom = { baseUrl: 'http://localhost:11434/v1', model: 'llama3' };
  const base = { provider: 'custom', backupProvider: '' };
  assert.deepEqual(M.llmIssues({ llm: { ...base, custom } }, allVars()), []);
  // Campo numérico em branco é apagado do formulário; nulo e vazio têm o mesmo sentido.
  for (const vazio of [undefined, null, '']) {
    const erros = M.llmIssues({ llm: { ...base, custom: { ...custom, timeoutSec: vazio } } }, allVars());
    assert.deepEqual(erros, [], String(vazio));
  }
});

test('llmIssues: tempo limite informado fora da faixa ou não numérico continua recusado', () => {
  const custom = { baseUrl: 'http://localhost:11434/v1', model: 'llama3' };
  for (const valor of [3, 2000, 'abc']) {
    const erros = M.llmIssues({ llm: { provider: 'custom', backupProvider: '',
      custom: { ...custom, timeoutSec: valor } } }, allVars());
    const erro = erros.find(e => e.path === 'llm.custom.timeoutSec');
    assert.ok(erro, `${valor}: ${JSON.stringify(erros)}`);
    assert.match(erro.message, /5 a 1800/);
  }
});

test('llmIssues: provedor remoto não exige os campos do Customizado', () => {
  assert.deepEqual(M.llmIssues({ llm: { provider: 'openai', backupProvider: '',
    openai: { model: 'gpt-5' }, custom: { baseUrl: '', model: '', timeoutSec: 0 } } }), []);
});

test('llmIssues: salvar só a chave funciona quando o provedor não é o principal nem a reserva', () => {
  for (const id of ['anthropic', 'openai', 'deepseek', 'custom']) {
    assert.deepEqual(M.llmIssues({ llm: {
      provider: 'anthropic', backupProvider: '',
      anthropic: { model: 'claude-opus-5-5' },
      [id]: { apiKey: 'k', model: '', baseUrl: id === 'custom' ? 'http://localhost:11434/v1' : '' },
    } }), [], id);
  }
});

test('llmIssues: modelo é obrigatório para o principal e para a reserva, nos quatro provedores', () => {
  for (const id of ['openai', 'deepseek', 'custom']) {
    const base = {
      provider: id, backupProvider: '',
      anthropic: { model: 'claude-opus-5-5' },
      openai: { model: 'gpt-5' },
      deepseek: { model: 'ds-chat' },
      custom: { baseUrl: 'http://localhost:11434/v1', model: 'llama3', timeoutSec: 120 },
    };
    const semModelo = { ...base, [id]: { ...base[id], model: '' } };
    const principal = M.llmIssues({ llm: semModelo });
    const erro = principal.find(e => e.path === `llm.${id}.model`);
    assert.ok(erro, `${id} principal: ${JSON.stringify(principal)}`);
    assert.match(erro.message, /modelo/i, id);

    const reserva = M.llmIssues({ llm: { ...base, provider: 'anthropic', backupProvider: id,
      [id]: { ...base[id], model: '' } } });
    assert.ok(reserva.some(e => e.path === `llm.${id}.model`), `${id} reserva: ${JSON.stringify(reserva)}`);
  }
  // A Anthropic tem modelo padrão no schema: o campo vazio vale o padrão.
  assert.deepEqual(M.llmIssues({ llm: { provider: 'anthropic', backupProvider: '',
    anthropic: { model: '' } } }), []);
});

test('llmIssues: DeepSeek sem modelo escolhido pede a escolha ao usar como principal', () => {
  const erros = M.llmIssues({ llm: { provider: 'deepseek', backupProvider: '',
    deepseek: { apiKey: 'k', model: '' } } });
  assert.deepEqual(erros.map(e => e.path), ['llm.deepseek.model']);
  assert.match(erros[0].message, /Escolha o modelo de DeepSeek/);
  assert.deepEqual(M.llmIssues({ llm: { provider: 'deepseek', backupProvider: '',
    deepseek: { apiKey: 'k', model: 'ds-chat' } } }), []);
});

test('consentAction: autorização vencendo, vencida e aguardando você abrem o widget em modo de atualização', () => {
  for (const state of ['authorization-expiring', 'authorization-expired', 'waiting-user-input']) {
    const acao = /** @type {any} */ (M.consentAction({ itemId: 'it-1', state }));
    assert.equal(acao.kind, 'update-widget', state);
    assert.equal(acao.itemId, 'it-1');
    assert.match(acao.alt.href, /^https:\/\/(passport|dashboard)\.pluggy\.ai$/, 'o link continua como alternativa');
  }
  assert.equal(/** @type {any} */ (M.consentAction({ itemId: 'it-1', state: 'waiting-user-input' })).alt.href, 'https://passport.pluggy.ai');
  assert.equal(/** @type {any} */ (M.consentAction({ itemId: 'it-1', state: 'authorization-expired' })).alt.href, 'https://dashboard.pluggy.ai');
});

test('consentAction: login-error, desatualizado, revogado e expirado seguem para o Passport; sem acesso, para o dashboard', () => {
  for (const state of ['login-error', 'outdated', 'revoked', 'consent-expired']) {
    assert.deepEqual(M.consentAction({ itemId: 'x', state }),
      { kind: 'link', label: 'Reconectar', href: 'https://passport.pluggy.ai' }, state);
  }
  assert.deepEqual(M.consentAction({ itemId: 'x', state: 'error' }),
    { kind: 'link', label: 'Autorizar', href: 'https://dashboard.pluggy.ai' });
  for (const state of ['connected', 'updating', 'consent-expiring', 'no-consent']) {
    assert.equal(M.consentAction({ itemId: 'x', state }), null, state);
  }
});

test('connectionRows: conexão agrupada aponta a ação para o principal em waiting-user-input e para o MeuPluggy na autorização vencendo', () => {
  const conexoes = [{ itemId: 'principal', renewItemId: 'espelho', institutionName: 'Caixa',
    institutions: ['Caixa'], accounts: [], grouped: true }];
  const acaoDe = state => {
    const [linha] = M.connectionRows(conexoes, [{ itemId: 'principal', state }]);
    return /** @type {any} */ (M.consentAction(linha.consent)).itemId;
  };
  assert.equal(acaoDe('waiting-user-input'), 'principal');
  assert.equal(acaoDe('authorization-expiring'), 'espelho');
  assert.equal(acaoDe('authorization-expired'), 'espelho');
  for (const state of ['login-error', 'revoked', 'error', 'connected']) {
    const [linha] = M.connectionRows(conexoes, [{ itemId: 'principal', state }]);
    assert.equal(linha.consent.itemId, 'principal', state);
  }
});

test('connectionRows: sem apelido e sem contas o MeuPluggy vira "só investimentos" (pt e en)', () => {
  const conexoes = [{ itemId: 'item-1', institutionName: 'MeuPluggy', institutions: [], accounts: [], alias: null }];
  const [pt] = M.connectionRows(conexoes, []);
  assert.equal(pt.name, 'MeuPluggy · só investimentos');
  const en = require('../web/configuracao-model.js').createForLocale(require('../lib/i18n.js').createLocaleContext('en'));
  const [linhaEn] = en.connectionRows(conexoes, []);
  assert.equal(linhaEn.name, 'MeuPluggy · investments only');
});

test('connectionRows: apelido prevalece sobre o nome derivado e não recebe o sufixo', () => {
  const conexoes = [{ itemId: 'item-1', institutionName: 'MeuPluggy', institutions: [], accounts: [], alias: 'Minha corretora' }];
  const [linha] = M.connectionRows(conexoes, []);
  assert.equal(linha.name, 'Minha corretora');
  assert.equal(linha.alias, 'Minha corretora');
});

test('stateAction: autorização a renovar abre o cartão da Pluggy em vez de mandar ao dashboard', () => {
  const pluggy = { id: 'pluggy', state: 'warn', configured: true };
  assert.deepEqual(M.stateAction([pluggy], [{ state: 'authorization-expired' }]),
    { kind: 'open', label: 'Renovar', svc: 'pluggy' });
  assert.deepEqual(M.stateAction([pluggy], [{ state: 'waiting-user-input' }]),
    { kind: 'open', label: 'Renovar', svc: 'pluggy' });
  assert.deepEqual(M.stateAction([pluggy], [{ state: 'authorization-expired' }, { state: 'login-error' }]),
    { kind: 'link', label: 'Reconectar', href: 'https://passport.pluggy.ai' });
});

test('connectErrorKey: classifica cancelamento, limite de 5 conexões e erro genérico', () => {
  assert.equal(M.connectErrorKey({ message: 'Connection limit reached (5)', code: 'LIMIT' }), 'connect.errorLimit');
  assert.equal(M.connectErrorKey({ message: 'MeuPluggy supports up to 5 connections' }), 'connect.errorLimit');
  assert.equal(M.connectErrorKey({ message: 'qualquer coisa' }), 'connect.errorGeneric');
  assert.equal(M.connectErrorKey(null), 'connect.errorGeneric');
});

test('secret da Pluggy: linha "vence em" com tom, data e explicação da regra', () => {
  const M = require('../web/configuracao-model.js');
  const info = over => ({ state: 'ok', daysLeft: 120, expiresOn: '2027-05-30', presumido: false, ...over });
  const ok = M.pluggySecretLine(info());
  assert.equal(ok.text, 'vence em 30/05/2027');
  assert.equal(ok.tone, 'ok');
  assert.match(ok.tooltip, /180 dias/);
  assert.doesNotMatch(ok.tooltip, /presumido/i);
  const presumido = M.pluggySecretLine(info({ presumido: true, expiresOn: '2027-11-24' }));
  assert.equal(presumido.text, 'vence em 24/11/2027 (presumido)');
  assert.match(presumido.tooltip, /presumido/i);
  assert.equal(M.pluggySecretLine(info({ state: 'expiring', daysLeft: 5 })).tone, 'warn');
  assert.equal(M.pluggySecretLine(info({ state: 'expired', daysLeft: -2 })).text, 'expirou em 30/05/2027');
  assert.equal(M.pluggySecretLine(info({ state: 'pluggy-client-disabled' })).text, 'aplicação desativada na Pluggy');
  assert.equal(M.pluggySecretLine(info({ state: 'pluggy-keys-unauthorized' })).tone, 'bad');
  assert.equal(M.pluggySecretLine(null), null, 'sem credenciais não há vencimento');
});

// ─── Categoria única de viagens: nome gravado ↔ referência ────────────────────

const { categoryKindMatch } = M;
const CATS_VIAGEM = {
  available: true,
  groups: [
    { id: 'g-rec', name: '💰 Receitas', isIncome: true },
    { id: 'g-casa', name: '🏠 Casa', isIncome: false },
    { id: 'g-outro', name: 'Outro', isIncome: false },
  ],
  categories: [
    { id: 'c-sal', name: 'Salário', group: '💰 Receitas' },
    { id: 'c-diaria-a', name: 'Diária', group: '💰 Receitas' },
    { id: 'c-diaria-b', name: 'Diária', group: '💰 Receitas' },
    { id: 'c-viagem', name: 'Hospedagem', group: '🏠 Casa' },
    { id: 'c-homonima', name: 'Aluguel', group: 'Outro' },
    { id: 'c-aluguel', name: 'Aluguel', group: '🏠 Casa' },
  ],
};

test('categoryKindMatch promove o nome único da natureza do campo', () => {
  assert.deepEqual(categoryKindMatch({ categoryKind: 'income' }, CATS_VIAGEM, 'Salário'),
    { id: 'c-sal', name: 'Salário' });
  assert.deepEqual(categoryKindMatch({ categoryKind: 'expense' }, CATS_VIAGEM, 'Hospedagem'),
    { id: 'c-viagem', name: 'Hospedagem' });
  assert.deepEqual(categoryKindMatch({ categoryKind: 'income' }, CATS_VIAGEM, { id: '', rotulo: 'Salário' }),
    { id: 'c-sal', name: 'Salário' });
});

test('categoryKindMatch não promove nome desconhecido, ambíguo ou de natureza trocada', () => {
  assert.equal(categoryKindMatch({ categoryKind: 'income' }, CATS_VIAGEM, 'Futura'), null);
  assert.equal(categoryKindMatch({ categoryKind: 'income' }, CATS_VIAGEM, 'Diária'), null);
  assert.equal(categoryKindMatch({ categoryKind: 'expense' }, CATS_VIAGEM, 'Aluguel'), null);
  assert.equal(categoryKindMatch({ categoryKind: 'expense' }, CATS_VIAGEM, 'Salário'), null);
  assert.equal(categoryKindMatch({ categoryKind: 'income' }, CATS_VIAGEM, { id: 'c-sal', rotulo: 'Salário' }), null);
});

test('categoryKindMatch sem catálogo não promove nada', () => {
  assert.equal(categoryKindMatch({ categoryKind: 'income' }, { available: false, groups: [], categories: [] }, 'Salário'), null);
  assert.equal(categoryKindMatch({ categoryKind: 'income' }, {}, 'Salário'), null);
});

test('confirmação de salvar ignora metas patrimoniais em branco e lista a edição', () => {
  const before = baseParameters();
  const after = structuredClone(before);
  after.plano.savingsTarget = null;
  after.plano.investmentTarget = '';
  after.plano.fixedRatioMax = 0.49;
  assert.deepEqual(M.collectChanges(SCHEMA, before, after).map(change => change.path),
    ['plano.fixedRatioMax']);
  after.plano.investmentTarget = 120001;
  assert.ok(M.collectChanges(SCHEMA, before, after).some(change => change.path === 'plano.investmentTarget'));
});
