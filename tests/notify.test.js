'use strict';
require('./_setup');

const { mock, test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  mdToHtml, safeTruncateHtml,
  buildAlertNotification, buildAlertNotifications,
  _buildPushoverParams,
} = require('../integrations/notify.js');
const { createLocaleContext } = require('../lib/i18n.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

// ─── mdToHtml ────────────────────────────────────────────────────────────────

test('mdToHtml: bold', () => {
  assert.equal(mdToHtml('**negrito**'), '<b>negrito</b>');
});

test('mdToHtml: italic', () => {
  assert.equal(mdToHtml('*itálico*'), '<i>itálico</i>');
});

test('mdToHtml: inline code → bold', () => {
  assert.equal(mdToHtml('`code`'), '<b>code</b>');
});

test('mdToHtml: link', () => {
  assert.equal(mdToHtml('[texto](https://example.com)'), '<a href="https://example.com">texto</a>');
});

test('mdToHtml: bold não interfere em asterisco duplo de lista', () => {
  const out = mdToHtml('**a** e **b**');
  assert.equal(out, '<b>a</b> e <b>b</b>');
});

test('mdToHtml: texto sem marcadores fica intacto', () => {
  assert.equal(mdToHtml('texto normal'), 'texto normal');
});

test('mdToHtml: escapa & < > antes do markdown', () => {
  assert.equal(mdToHtml('Tom & Jerry'), 'Tom &amp; Jerry');
  assert.equal(mdToHtml('a < b > c'), 'a &lt; b &gt; c');
});

test('mdToHtml: payee com & dentro de bold é escapado', () => {
  assert.equal(mdToHtml('**Tom & Jerry**'), '<b>Tom &amp; Jerry</b>');
});

test('mdToHtml: preserva <b>/<i> que o Claude já emite (idempotente)', () => {
  assert.equal(mdToHtml('<b>negrito</b>'), '<b>negrito</b>');
  assert.equal(mdToHtml('<i>itálico</i>'), '<i>itálico</i>');
  assert.equal(
    mdToHtml('<b>⚠️ atraso</b>\nfolga <i>negativa</i>.'),
    '<b>⚠️ atraso</b>\nfolga <i>negativa</i>.',
  );
});

test('mdToHtml: < > soltos (não-tag) continuam escapados', () => {
  assert.equal(mdToHtml('a < b > c'), 'a &lt; b &gt; c');
  assert.equal(mdToHtml('5 < 10'), '5 &lt; 10');
});

test('mdToHtml: & em URL de link vira &amp; no href', () => {
  assert.equal(
    mdToHtml('[texto](https://example.com?a=1&b=2)'),
    '<a href="https://example.com?a=1&amp;b=2">texto</a>',
  );
});

// ─── safeTruncateHtml ────────────────────────────────────────────────────────

test('safeTruncateHtml: string curta não é alterada', () => {
  assert.equal(safeTruncateHtml('<b>ok</b>', 100), '<b>ok</b>');
});

test('safeTruncateHtml: fecha <b> aberto quando <i> posterior força o corte', () => {
  const pad  = 'a'.repeat(1005);
  const html = pad + '<b>texto' + '<i>nested' + 'padding text que ultrapassa o limite';
  const result = safeTruncateHtml(html, 1024);
  assert.ok(result.length <= 1024, 'resultado não deve ultrapassar o limite');
  assert.ok(result.includes('</b>'), 'deve fechar a tag <b> aberta');
});

test('safeTruncateHtml: <b>, <i> e <a> todos abertos perto do corte não ultrapassam o limite', () => {
  const html = '<b><i><a href="https://example.com/x">' + 'a'.repeat(2000);
  const result = safeTruncateHtml(html, 1024);
  assert.ok(result.length <= 1024, 'resultado não deve ultrapassar o limite mesmo com 3 tags abertas');
  assert.ok(result.includes('</a></i></b>'), 'deve fechar as 3 tags em ordem inversa');
});

test('safeTruncateHtml: fecha <b> aberto gerado por mdToHtml', () => {
  const html = mdToHtml('xxxxx' + '**' + 'a'.repeat(1012) + '**' + 'trailing text');
  const result = safeTruncateHtml(html, 1024);
  assert.ok(result.includes('</b>'), 'deve fechar a tag <b> gerada pelo mdToHtml');
});

test('safeTruncateHtml: texto sem tags — trunca normalmente', () => {
  const html   = 'a'.repeat(1030);
  const result = safeTruncateHtml(html, 1024);
  assert.ok(result.endsWith('…'), 'deve terminar com reticências');
  assert.ok(result.length <= 1024, 'comprimento deve respeitar o limite');
});

test('safeTruncateHtml: tag já fechada antes do corte não aparece no fechamento', () => {
  const pad  = 'a'.repeat(1010);
  const html = '<b>fechado</b>' + pad + 'fim';
  const result = safeTruncateHtml(html, 1024);
  const closeCount = (result.match(/<\/b>/g) || []).length;
  assert.equal(closeCount, 1, 'deve haver exatamente um </b> (o original)');
});

test('safeTruncateHtml: múltiplas tags abertas são fechadas em ordem inversa', () => {
  const pad  = 'a'.repeat(1020);
  const html = '<b><i>' + pad + 'fim';
  const result = safeTruncateHtml(html, 1024);
  assert.ok(result.includes('</i></b>'), 'deve fechar </i> antes de </b>');
});

test('safeTruncateHtml: <a> aberto é fechado', () => {
  const pad  = 'a'.repeat(1020);
  const html = '<a href="https://x.com">link ' + pad + 'texto';
  const result = safeTruncateHtml(html, 1024);
  assert.ok(result.includes('</a>'), 'deve fechar a tag <a>');
});

// ─── buildAlertNotification ──────────────────────────────────────────────────

test('buildAlertNotification: no alerts → empty body/title, default path', () => {
  const { title, body, path } = buildAlertNotification({});
  assert.equal(title, '🚨 0 alertas');
  assert.equal(body, '');
  assert.equal(path, '/');
});

test('buildAlertNotification: single alert — title is the type label, body is the case', () => {
  const { title, body, path } = buildAlertNotification({
    overdueSchedules: [{ name: 'Aluguel', daysLate: 3, amount: -120000 }],
  });
  assert.equal(title, '🔴 Conta atrasada');
  // O corpo não repete "atrasado": o título já disse a categoria.
  assert.equal(body, 'Aluguel — R$ 1.200,00 · 3d');
  // O atrasado é o alerta mais comum e é o único que dependia do fallback da
  // tabela. Continua indo para o Dashboard, onde a Agenda abre em Atrasados,
  // mas agora por entrada declarada — fallback é acidente, não roteamento.
  assert.equal(path, '/');
});

// Com vários alertas não há título de categoria, então cada linha precisa se
// apresentar sozinha — é por isso que `text` e `detail` são formas diferentes.
test('buildAlertNotification: com vários, cada linha do corpo é autoexplicativa', () => {
  const { body } = buildAlertNotification({
    overdueSchedules:  [{ name: 'Aluguel', daysLate: 3, amount: -120000 }],
    overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 0.85, balance: -1000000, limit: 1200000 }],
  });
  assert.ok(body.includes('Aluguel atrasado 3d'), `linha de atraso sem o termo: ${body}`);
  assert.ok(body.includes('cheque especial'), `linha de cheque especial sem o termo: ${body}`);
});

// A linha do cheque especial precisa carregar usado E limite: "87%" sozinho não
// diz se ainda dá para esperar o salário. O percentual sai: os dois valores já o
// dizem, e com ele a linha passava do teto.
test('buildAlertNotification: cheque especial mostra usado e limite', () => {
  const { body } = buildAlertNotification({
    overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 0.85, balance: -1000000, limit: 1200000 }],
  });
  assert.equal(body, 'Conta A: R$ 10.000,00 de R$ 12.000,00');
});

// Sem limite conhecido não se inventa um denominador.
test('buildAlertNotification: cheque especial sem limite mostra só o usado', () => {
  const { body } = buildAlertNotification({
    overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: null, balance: -1000000, limit: null }],
  });
  assert.equal(body, 'Conta A: R$ 10.000,00 usados');
});

const CRITICA = { name: 'Conta A', tier: 'critico', pct: 0.72, balance: -720000, used: 720000, limit: 1000000 };

test('buildAlertNotification: cheque especial crítico positivo hoje não gera alerta', () => {
  const { title, body } = buildAlertNotification({
    overdraftAccounts: [{
      ...CRITICA, balance: 50000, used: 0, pct: 0, usageLast30d: { daysNegative: 22, maxPct: 0.4 },
    }],
  });
  assert.equal(title, '🚨 0 alertas');
  assert.equal(body, '');
});

test('buildAlertNotification: crítico pelos dias diz o uso de hoje e os dias', () => {
  const { body } = buildAlertNotification({
    overdraftAccounts: [{ ...CRITICA, usageLast30d: { daysNegative: 22, maxPct: 0.72 } }],
  });
  assert.equal(body, 'Conta A: 72% · 22 de 30 dias');
});

test('buildAlertNotification: crítico pelo pico diz o pico', () => {
  const { body } = buildAlertNotification({
    overdraftAccounts: [{
      ...CRITICA, pct: 0.2, used: 200000, balance: -200000, usageLast30d: { daysNegative: 4, maxPct: 0.85 },
    }],
  });
  assert.equal(body, 'Conta A: 20% · pico 85%');
});

test('buildAlertNotification: en-US traduz o motivo', () => {
  const { body } = buildAlertNotification({
    overdraftAccounts: [{ ...CRITICA, usageLast30d: { daysNegative: 22, maxPct: 0.72 } }],
  }, createLocaleContext('en'));
  assert.equal(body, 'Conta A: 72% · 22 of 30 days');
});

test('buildAlertNotification: várias contas críticas mantêm o corpo em até 256 caracteres', () => {
  const contas = Array.from({ length: 30 }, (_, i) => ({
    ...CRITICA, name: `Conta de nome bem comprido ${i}`, usageLast30d: { daysNegative: 22, maxPct: 0.72 },
  }));
  const { body } = buildAlertNotification({ overdraftAccounts: contas });
  assert.ok([...body].length <= 256, `corpo com ${[...body].length} caracteres`);
});

test('buildAlertNotification: linha com nome longo cabe em 38 e mantém os números', () => {
  const { body } = buildAlertNotification({
    overdraftAccounts: [{
      ...CRITICA, name: 'Banco Internacional de Investimentos Muito Longo',
      usageLast30d: { daysNegative: 22, maxPct: 0.72 },
    }],
  });
  assert.ok([...body].length <= 38, `linha longa: ${body}`);
  assert.ok(body.endsWith(': 72% · 22 de 30 dias'), body);
});

// O iOS desenha título e corpo um embaixo do outro: se forem iguais, a mesma
// frase aparece duas vezes na tela de bloqueio. Era o comportamento até aqui.
test('buildAlertNotification: título nunca repete o corpo, em nenhum tipo de alerta', () => {
  const casos = [
    { overdueSchedules:  [{ name: 'Aluguel', daysLate: 3, amount: -120000 }] },
    { overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 0.85, balance: -1000000, limit: 1200000 }] },
    { negativeAccounts:  [{ name: 'Conta D', balance: -50000 }] },
    { atypicalTxns:      [{ id: 'tx-restaurantes', date: '2026-09-14', category: 'Restaurantes', group: 'g', categoryId: 'c', account: 'Banco', description: '', amount: 50000, median: 12000, ratio: 4.17 }] },
    { revolvingCards:    [ROTATIVO] },
  ];
  for (const ctx of casos) {
    const { title, body } = buildAlertNotification(ctx);
    assert.notEqual(title, body, `título e corpo iguais: ${title}`);
    assert.ok(!body.includes(title), `corpo contém o título inteiro: ${body}`);
  }
});

// O marcador é do tipo do alerta; repeti-lo no corpo o imprime duas vezes na
// mesma notificação, uma no título e outra na linha logo abaixo.
test('buildAlertNotification: com um alerta só, o emoji aparece no título e não no corpo', () => {
  const { title, body } = buildAlertNotification({
    negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
  });
  assert.ok(title.startsWith('🔴'), `título sem marcador: ${title}`);
  assert.ok(!/^(🔴|🚨|⚠️)/u.test(body), `corpo repete o marcador: ${body}`);
});

test('buildAlertNotification: multiple alerts — title is the count', () => {
  const { title, body } = buildAlertNotification({
    overdueSchedules: [{ name: 'Aluguel', daysLate: 3, amount: -120000 }],
    negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
  });
  assert.equal(title, '🚨 2 alertas');
  assert.ok(body.includes('Aluguel'), 'overdue line present in body');
  assert.ok(body.includes('Conta D'), 'negative account line present in body');
});

test('buildAlertNotification: overdraft crítico deep-links to /contas', () => {
  const { path, body } = buildAlertNotification({
    overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 0.85, balance: -1000000, limit: 1200000 }],
  });
  assert.equal(path, '/contas');
  assert.ok(body.includes('Conta A'));
  assert.ok(body.includes('de R$ 12.000,00'), `limite ausente: ${body}`);
});

test('buildAlertNotification: overdraft ok/atencao tiers are NOT alerts', () => {
  const { title, body } = buildAlertNotification({
    overdraftAccounts: [
      { name: 'Conta A', tier: 'ok',      pct: 0.2, balance: -100000, limit: 1200000 },
      { name: 'Conta D',  tier: 'atencao', pct: 0.5, balance: -600000, limit: 1200000 },
    ],
  });
  assert.equal(title, '🚨 0 alertas');
  assert.equal(body, '');
});

test('buildAlertNotification: negative account deep-links to /contas', () => {
  const { path, body } = buildAlertNotification({
    negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
  });
  assert.equal(path, '/contas');
  assert.ok(body.includes('Conta D'));
});

// O alerta e o card "Compras fora do padrão" são a MESMA regra
// (actual/fora-do-padrao.js). O alerta apontava para /transacoes, onde a compra
// aparece como uma linha igual às outras — nada ali diz que ela é fora do padrão,
// nem contra que mediana. Quem explica é o card, em /insights.
test('buildAlertNotification: atypical transaction deep-links to /insights, onde o card explica', () => {
  const { path, body, title } = buildAlertNotification({
    atypicalTxns: [{ id: 'tx-restaurantes', date: '2026-09-14', category: 'Restaurantes', group: 'g', categoryId: 'c', account: 'Banco', description: '', amount: 50000, median: 12000, ratio: 4.17 }],
  });
  assert.equal(path, '/insights');
  assert.equal(title, '⚠️ Compra fora do padrão');
  assert.ok(body.includes('Restaurantes'));
  // O valor da mediana saiu da linha: com ele o sufixo sozinho estoura o teto e o
  // nome da categoria sumia. A mediana continua no card de /insights.
  assert.match(body, /^Restaurantes: R\$.500,00 · 4,2× mediana$/);
});

// Rotativo: a fatura venceu (além da carência) com saldo. Leva a Contas, onde o
// painel do cartão separa "Fatura fechada a pagar" de "Rotativo".
const ROTATIVO = { id: 'visa', name: 'Cartão Visa A', amount: 777700, dueDate: '2026-09-04', billId: 'set' };

test('buildAlertNotification: fatura vencida não paga deep-links to /contas', () => {
  const { path, title, body } = buildAlertNotification({ revolvingCards: [ROTATIVO] });
  assert.equal(path, '/contas');
  assert.equal(title, '💳 Fatura atrasada não paga');
  // A linha cabe em 38: o número e a data sobrevivem, o nome pode truncar.
  assert.ok([...body].length <= 38, `linha com ${[...body].length}: ${body}`);
  assert.ok(body.startsWith('Cartão'), `nome do cartão perdido: ${body}`);
  assert.match(body, /R\$.7\.777,00 · venceu 04\/09$/);
});

test('buildAlertNotification: rotativo vem depois do cheque especial e antes do saldo negativo', () => {
  const { body } = buildAlertNotification({
    overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 0.85, balance: -1000000, limit: 1200000 }],
    revolvingCards: [ROTATIVO],
    negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
  });
  const lines = body.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /Conta A/);
  assert.match(lines[1], /^💳 Cartão Visa.*: atrasada · R\$.7\.777,00$/);
  assert.match(lines[2], /Conta D/);
});

// Dívida sem Pluggy com razão velho: leva a Contas, onde a linha da conta mostra o selo.
const CREDORA_VELHA = { id: 'credora', rotulo: 'Empréstimo B', lastEntryDate: '2026-07-25', daysSince: 53, stale: true };

test('buildAlertNotification: dívida desatualizada deep-links to /contas', () => {
  const { path, title, body } = buildAlertNotification({ staleDebts: [CREDORA_VELHA] });
  assert.equal(path, '/contas');
  assert.equal(title, '⏳ Dívida desatualizada');
  assert.ok([...body].length <= 38, `linha com ${[...body].length}: ${body}`);
  assert.match(body, /: sem lançamento há 53 dias$/);
});

test('buildAlertNotification: dívida sem lançamento nenhum e ordem depois das demais', () => {
  const { body } = buildAlertNotification({
    staleDebts: [{ ...CREDORA_VELHA, lastEntryDate: null, daysSince: null }],
    negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
  });
  const lines = body.split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Conta D/);
  assert.equal(lines[1], '⏳ Empréstimo B: sem nenhum lançamento');
});

const CREDITO_DIVERGENTE = { key: '2026-09:mensal:divergent:470000', month: '2026-09', tipo: 'mensal',
  status: 'divergent', expected: 480000, difference: -10000, credit: { id: 't1', amount: 470000 } };

test('buildAlertNotification: crédito do holerite diverge ou falta e leva à página Holerite', () => {
  const divergent = buildAlertNotification({ payslipCredits: [CREDITO_DIVERGENTE] });
  assert.equal(divergent.path, '/holerite');
  assert.equal(divergent.title, '🧾 Crédito do holerite');
  assert.ok([...divergent.body].length <= 38, `linha com ${[...divergent.body].length}: ${divergent.body}`);
  assert.match(divergent.body, /^Holerite Set\/26: difere [−-]R\$.100,00$/);
  const missing = buildAlertNotification({ payslipCredits: [{ ...CREDITO_DIVERGENTE, status: 'missing', credit: null, difference: null }] });
  assert.match(missing.body, /^Holerite Set\/26: crédito ausente$/);
});

test('buildAlertNotification: path follows dominant (first) alert type', () => {
  const { path } = buildAlertNotification({
    overdueSchedules: [{ name: 'Aluguel', daysLate: 3, amount: -120000 }],
    atypicalTxns:     [{ id: 'tx-restaurantes', date: '2026-09-14', category: 'Restaurantes', group: 'g', categoryId: 'c', account: 'Banco', description: '', amount: 50000, median: 12000, ratio: 4.17 }],
  });
  // overdue lines are built first — dominant alert stays / fallback
  // (overdue has no dedicated path entry)
  assert.equal(path, '/');
});

// ─── buildAlertNotifications (um push por tipo) ──────────────────────────────

test('buildAlertNotifications: um push por tipo, na ordem de urgência', () => {
  const out = buildAlertNotifications({
    negativeAccounts: [{ name: 'Conta A', balance: -50000 }],
    overdueSchedules: [{ name: 'Aluguel', daysLate: 3, amount: -120000 }],
  });
  assert.deepEqual(out.map(n => n.type), ['overdue', 'negative']);
  assert.equal(out[0].title, '🔴 Conta atrasada');
  assert.equal(out[0].path, '/');
  assert.equal(out[0].body, 'Aluguel — R$ 1.200,00 · 3d');
  assert.equal(out[1].title, '🔴 Saldo negativo');
  assert.equal(out[1].path, '/contas');
});

test('buildAlertNotifications: vários itens do mesmo tipo numa notificação só', () => {
  const out = buildAlertNotifications({
    overdueSchedules: [
      { name: 'Aluguel', daysLate: 3, amount: -120000 },
      { name: 'Escola',  daysLate: 1, amount: -500000 },
    ],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'overdue');
  assert.deepEqual(out[0].body.split('\n'),
    ['Aluguel — R$ 1.200,00 · 3d', 'Escola — R$ 5.000,00 · 1d']);
});

test('buildAlertNotifications: corpo não repete o emoji do título', () => {
  for (const n of buildAlertNotifications({
    overdueSchedules:  [{ name: 'Aluguel', daysLate: 3, amount: -120000 }],
    atypicalTxns:      [{ id: 't', category: 'Restaurantes', amount: 50000, median: 12000, ratio: 4.17 }],
  })) {
    assert.ok(!/🔴|⚠️/u.test(n.body), `corpo repete o emoji: ${n.body}`);
  }
});

test('buildAlertNotifications: sem alerta devolve lista vazia', () => {
  assert.deepEqual(buildAlertNotifications({}), []);
});

test('buildAlertNotifications inclui o tipo mercado com uma linha', () => {
  const out = buildAlertNotifications({ macroAlerts: [{ id: 'selic:13.75', text: 'Selic 13,75% a.a. (−0,50 p.p.)' }] });
  assert.deepEqual(out.map(n => n.type), ['mercado']);
  assert.equal(out[0].path, '/mercado');
  assert.match(out[0].title, /Indicadores do mercado/);
});

test('buildAlertNotification: body has no narrative, only imperative lines', () => {
  const { body } = buildAlertNotification({
    negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
    atypicalTxns:     [{ id: 'tx-mercado', date: '2026-09-14', category: 'Mercado', group: 'g', categoryId: 'c', account: 'Banco', description: '', amount: 80000, median: 15000, ratio: 5.33 }],
  });
  const lines = body.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines.every(l => /^(🔴|🚨|⚠️)/u.test(l)), `every line starts with an alert marker: ${body}`);
});

// ─── _buildPushoverParams ────────────────────────────────────────────────────

test('_buildPushoverParams: default priority 0, no url/sound', () => {
  const params = _buildPushoverParams('Título', 'Corpo');
  assert.equal(params.priority, 0);
  assert.equal(params.url, undefined);
  assert.equal(params.url_title, undefined);
  assert.equal(params.sound, undefined);
});

test('_buildPushoverParams: url + urlTitle set url_title', () => {
  const params = _buildPushoverParams('Título', 'Corpo', {
    url: 'https://host/dashboard', urlTitle: 'Abrir dashboard',
  });
  assert.equal(params.url, 'https://host/dashboard');
  assert.equal(params.url_title, 'Abrir dashboard');
});

test('_buildPushoverParams: url sem urlTitle omite url_title', () => {
  const params = _buildPushoverParams('Título', 'Corpo', { url: 'https://host/dashboard' });
  assert.equal(params.url, 'https://host/dashboard');
  assert.equal(params.url_title, undefined);
});

test('_buildPushoverParams: sem url (FRONTEND_PUBLIC_URL ausente) omite url/url_title', () => {
  const params = _buildPushoverParams('Título', 'Corpo', { urlTitle: 'ignorado sem url' });
  assert.equal(params.url, undefined);
  assert.equal(params.url_title, undefined);
});

test('_buildPushoverParams: sound presente é propagado', () => {
  const params = _buildPushoverParams('Título', 'Corpo', { sound: 'siren' });
  assert.equal(params.sound, 'siren');
});

test('_buildPushoverParams: priority propagada', () => {
  const params = _buildPushoverParams('Título', 'Corpo', { priority: 1 });
  assert.equal(params.priority, 1);
});
