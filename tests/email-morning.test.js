'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { buildMorningBriefingHtml, buildMorningBriefingDocument } = require('../email/morning.js');
const { getTheme, fmt } = require('../email/theme.js');

// Folga até o salário (Tracking): sem folga o número é o que falta, e não há teto diário.
const SEM_FOLGA = { mode: 'tracking', perDay: null, daysRemaining: 5, available: -15000,
  until: '2026-06-11', untilSalary: true, salaryOverdue: false };
const COM_FOLGA = { mode: 'tracking', perDay: 5000, daysRemaining: 24, available: 120000,
  until: '2026-06-30', untilSalary: true, salaryOverdue: false };

const baseData = () => ({
  date: '2026-06-06',
  schedules: [],
  overdueSchedules: [],
  onBudgetBalances: [{ name: 'CC', balance: 100000 }], accountBalances: [...[{ name: 'CC', balance: 100000 }].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
  creditCardBalances: [],
  loanBalances: [],
  overdraftInUse: [],
  dailyBudget: null,
  predictiveAlerts: [],
  overBudget: { total: 0, categories: [] },
});

// Cor do TRAÇO que abre uma seção. É ali que a severidade de um bloco em
// atenção vive — a moldura ficou reservada ao callout de ação, e o título
// ficou reservado ao texto: em 16px, um título vermelho rivalizaria com o
// callout. Marca veste estado, texto veste --text.
//
// O traço é o último emitido antes do <h2> do rótulo, então a busca é para
// trás a partir do título — assim a função continua valendo mesmo que outra
// seção em atenção apareça antes desta no documento.
function _sectionTickColor(html, label) {
  const at = html.indexOf(`>${label}</h2>`);
  if (at === -1) return null;
  const before = html.slice(0, at);
  const ticks = [...before.matchAll(/height:3px;background:(#[0-9a-fA-F]{3,8})/g)];
  const last = ticks[ticks.length - 1];
  return last ? last[1] : null;
}

// Isola o bloco do hero pelo eyebrow — precisa ser o <div> do próprio hero,
// não "tudo antes da 1ª seção": a folha que embrulha o e-mail tem bgcolor
// próprio e daria falso positivo em qualquer checagem de "sem caixa".
function _heroBlock(html) {
  const at = html.indexOf('A pagar hoje');
  if (at === -1) return '';
  return html.slice(html.lastIndexOf('<div', at), html.indexOf('</div>', at) + 6);
}

// Conteúdo de uma seção: do título dela até o título da próxima.
function _sectionBlock(html, label) {
  const at = html.indexOf(`>${label}</h2>`);
  if (at === -1) return '';
  const rest = html.slice(at);
  const next = rest.indexOf('<h2 ');
  return next === -1 ? rest : rest.slice(0, next);
}

test('buildMorningBriefingHtml: agenda header and hero make the day context scannable', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    schedules: [
      { name: 'Aluguel', amount: -200000, paid: false },
      { name: 'Salario', amount: 500000, paid: true },
      { name: 'Bônus', amount: 500000, paid: false },
    ],
    overdueSchedules: [
      { name: 'Internet', amount: -10000, dueDate: '2026-06-01', daysLate: 5 },
    ],
    onBudgetBalances: [{ name: 'Conta Corrente', balance: 150000 }], accountBalances: [...[{ name: 'Conta Corrente', balance: 150000 }].filter(a => !a.isCreditCard), ...[{ name: 'Conta B', balance: -30000 }].map(a => ({ ...a, isCreditCard: true }))],
    creditCardBalances: [{ name: 'Conta B', balance: -30000 }],
    dailyBudget: COM_FOLGA,
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('DOCTYPE html'));
  assert.ok(html.includes('Agenda do dia'), 'report name in compact header');
  assert.ok(html.includes('Sábado · 06/06/2026'), 'header keeps the current period');
  assert.ok(html.includes('A pagar hoje'), 'hero eyebrow');
  assert.ok(html.includes(fmt(200000)), 'hero has the total payable');
  assert.ok(html.includes(`+${fmt(500000)} a receber hoje`), 'hero context has the total receivable');
  assert.ok(html.includes('3 agendamentos'), 'hero context has commitment count');
  assert.ok(html.includes('1 atrasado'), 'hero context has overdue count');
  assert.ok(html.includes('Aluguel'));
  // renderBalancesSummary mostra só o total agregado ("Contas"), não a lista
  // de contas por nome (essa é a simplificação de F2 — ver renderBalancesSection).
  assert.ok(html.includes('Contas'));
  assert.ok(html.includes('> Vence hoje<') && html.includes(theme.pill.warn.text), 'badge âmbar para o que vence hoje');
  assert.ok(/aria-hidden="true">✓<\/span> (Pago|Recebido)</.test(html) && html.includes(theme.pill.mute.bg), 'pago/recebido neutro com ✓');
  assert.ok(html.includes('> 5 dias de atraso<') && html.includes(theme.pill.bad.text), 'badge de atraso vermelho');
  // KPI row de 4 cards não existe mais.
  assert.ok(!html.includes('Saldo on-budget'), 'KPI row removido');
});

test('buildMorningBriefingHtml: hero nunca ganha chrome, com ou sem atraso', () => {
  const theme = getTheme();
  const withOverdue = buildMorningBriefingHtml({
    ...baseData(),
    schedules: [{ name: 'Aluguel', amount: -200000, paid: false }],
    overdueSchedules: [{ name: 'Internet', amount: -10000, dueDate: '2026-06-01', daysLate: 5 }],
  }, theme);
  // Nada de trilho, caixa ou tint no hero — senão o maior elemento da página
  // trocaria de eixo conforme o dado do dia.
  const hero = _heroBlock(withOverdue);
  assert.ok(hero.includes('A pagar hoje'), 'hero presente');
  assert.ok(!hero.includes('border-left'), 'sem trilho no hero, mesmo com atraso');
  assert.ok(!hero.includes('border-top'), 'sem rail de topo');
  assert.ok(!hero.includes('bgcolor'), 'sem caixa no hero');
  assert.ok(!hero.includes('linear-gradient'), 'sem tint no hero');

  const noOverdue = _heroBlock(buildMorningBriefingHtml({
    ...baseData(),
    schedules: [{ name: 'Aluguel', amount: -200000, paid: false }],
  }, theme));
  // Prova direta de que o dado não mexe no chrome: normalizada a contagem de
  // atrasados, os dois heroes são byte a byte o mesmo markup.
  const normalize = h => h.replace(/\d+ atrasados?/, 'N atrasados').replace(/\s+/g, ' ');
  assert.equal(normalize(noOverdue), normalize(hero),
    'com ou sem atraso o hero é idêntico — a diferença vive só no texto de contexto');
});

// Cheque especial tem callout dedicado (renderOverdraftAlert) — não deve
// também sinalizar em outro lugar sem nenhum agendamento a pagar por trás
// (regressão observada: usuário viu o hero âmbar num dia sem agendamento, só por causa
// do cheque especial, e considerou redundante).
test('buildMorningBriefingHtml: cheque especial sinaliza só no próprio callout', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml({
    ...baseData(),
    onBudgetBalances: [{ name: 'Conta Corrente A', balance: -50000 }], accountBalances: [...[{ name: 'Conta Corrente A', balance: -50000 }].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
    overdraftInUse: [{ name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }],
  }, theme);
  assert.ok(html.includes('Cheque especial em uso na conta abaixo'), 'callout presente');
  // Sem atrasados, não existe seção "Atrasados" — e nenhum outro título do
  // e-mail pode ter herdado a cor de atenção.
  assert.equal(_sectionTickColor(html, 'Atrasados'), null, 'sem seção Atrasados neste cenário');
  assert.equal(_sectionTickColor(html, 'Saldos'), theme.text.muted, 'demais títulos seguem neutros');
});

// fetchOverdueSchedules() (actual/budget.js) não filtra por sinal — um
// agendamento de RECEITA (amount>0) atrasado também aparece em
// data.overdueSchedules. Isso não é uma pendência de pagamento do usuário
// (regressão observada de produção: "Plano de Saúde Exemplo — Beneficiário Exemplo" atrasado era a
// receber), então não deve escalar a seção para vermelho.
test('buildMorningBriefingHtml: atraso de receita mantém a seção âmbar, não vermelha', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml({
    ...baseData(),
    overdueSchedules: [{ name: 'Plano de Saúde Exemplo — Beneficiário Exemplo', amount: 60000, dueDate: '2026-06-01', daysLate: 30 }],
  }, theme);
  assert.equal(_sectionTickColor(html, 'Atrasados'), theme.attnBorder.warn,
    'âmbar — 30 dias de atraso DE RECEITA não é emergência de pagamento');
  // O item segue listado: a informação é útil, só não escala a severidade.
  assert.ok(html.includes('Plano de Saúde Exemplo — Beneficiário Exemplo'), 'segue aparecendo em Atrasados');
});

// Régua de severidade: até 7 dias de atraso A PAGAR é âmbar, acima vira
// vermelho. Antes essa régua existia duas vezes (uma sobre overduePayable pro
// hero, outra sobre todos os atrasados pra seção) e divergiam; hoje é uma só.
test('buildMorningBriefingHtml: seção Atrasados fica âmbar com atraso a pagar de até 7 dias', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml({
    ...baseData(),
    overdueSchedules: [{ name: 'Internet', amount: -10000, dueDate: '2026-06-01', daysLate: 7 }],
  }, theme);
  assert.equal(_sectionTickColor(html, 'Atrasados'), theme.attnBorder.warn, 'âmbar com 7 dias (limite)');
});

test('buildMorningBriefingHtml: seção Atrasados fica vermelha com atraso a pagar acima de 7 dias', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml({
    ...baseData(),
    overdueSchedules: [{ name: 'IPVA', amount: -42000, dueDate: '2026-06-01', daysLate: 8 }],
  }, theme);
  assert.equal(_sectionTickColor(html, 'Atrasados'), theme.attnBorder.danger, 'vermelho acima de 7 dias');
});

test('buildMorningBriefingHtml: severidade usa o PIOR atraso a pagar, ignorando receita', () => {
  const theme = getTheme();
  const pior = buildMorningBriefingHtml({
    ...baseData(),
    overdueSchedules: [
      { name: 'Internet', amount: -10000, dueDate: '2026-06-10', daysLate: 2 },
      { name: 'IPVA',     amount: -42000, dueDate: '2026-06-01', daysLate: 15 },
    ],
  }, theme);
  assert.equal(_sectionTickColor(pior, 'Atrasados'), theme.attnBorder.danger,
    'vermelho — reflete o item mais atrasado (15d), não o mais leve (2d)');

  const receitaNaoEscala = buildMorningBriefingHtml({
    ...baseData(),
    overdueSchedules: [
      { name: 'Internet', amount: -10000, dueDate: '2026-06-05', daysLate: 3 },
      { name: 'Plano de Saúde Exemplo — Beneficiário Exemplo', amount: 60000, dueDate: '2026-05-01', daysLate: 30 },
    ],
  }, theme);
  assert.equal(_sectionTickColor(receitaNaoEscala, 'Atrasados'), theme.attnBorder.warn,
    'âmbar — o pior atraso A PAGAR é de 3 dias; os 30 dias são de receita');
});

test('buildMorningBriefingHtml: zero pendente e zero a receber não quebra e renderiza hero neutro', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml(baseData(), theme);
  assert.ok(html.includes('DOCTYPE html'));
  assert.ok(html.includes('A pagar hoje'));
  const hero = _heroBlock(html);
  assert.ok(!hero.includes('border-left') && !hero.includes('bgcolor'), 'R$0 sem alerta não pinta nada');
});

test('buildMorningBriefingHtml: overdraft detail appears only in its dedicated card', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    onBudgetBalances: [{ name: 'Conta Corrente A', balance: -50000 }], accountBalances: [...[{ name: 'Conta Corrente A', balance: -50000 }].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
    overdraftInUse: [{ name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }],
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(!html.includes('Cheque especial em uso em <b>Conta Corrente A</b>'), 'overdraft signal is not repeated as a priority');
  assert.ok(html.includes('Cheque especial em uso na conta abaixo'), 'dedicated card is preserved');
});

test('buildMorningBriefingHtml: overdue detail appears only in its dedicated card', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    overdueSchedules: [
      { name: 'Internet', amount: -10000, dueDate: '2026-06-01', daysLate: 5 },
      { name: 'Água', amount: -5000, dueDate: '2026-06-02', daysLate: 4 },
    ],
  };
  const html = buildMorningBriefingHtml(data, theme);
  const overdueBlock = _sectionBlock(html, 'Atrasados');
  assert.ok(html.includes('Atrasados'), 'sectionCard título Atrasados');
  assert.equal(
    (html.match(/Internet/g) || []).length,
    (overdueBlock.match(/Internet/g) || []).length,
    'overdue item is not repeated outside its dedicated card',
  );
  assert.equal(
    (html.match(/Água/g) || []).length,
    (overdueBlock.match(/Água/g) || []).length,
    'each overdue item stays inside its dedicated card',
  );
});

const mkAlert = (category, kind, overrun = 80000) => ({
  category, groupName: 'Grupo', kind, overrun,
  spent: kind === 'estourado' ? 180000 : 90000, budgeted: 100000,
  projectedMonthEnd: 180000, projectedOverrun: 80000,
  realizedOverrun: kind === 'estourado' ? overrun : -10000, pctUsed: 0.9,
});

// O teto de 3 saiu: contar prioridades escondidas ("+2 outras", depois "3 de 5")
// dizia que faltava algo sem dizer o quê. Para `emRitmo` a regra continua sendo
// listar TODAS — é o conjunto ainda evitável, e é curto por construção.
test('buildMorningBriefingHtml: emRitmo vira bullet individual, todos listados', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    predictiveAlerts: ['A', 'B', 'C', 'D', 'E'].map(c => mkAlert(c, 'emRitmo')),
  };
  const html = buildMorningBriefingHtml(data, theme);
  for (const c of ['A', 'B', 'C', 'D', 'E'])
    assert.ok(html.includes(`${c} no ritmo de estourar`), `categoria ${c} vira bullet`);
  assert.ok(!html.includes('outras prioridades'), 'nada de resumo do que ficou de fora');
  assert.ok(!/\bde 5\b/.test(html), 'nem escopo de corte — não há corte');
  // A tabela antiga de alertas preditivos foi removida.
  assert.ok(!html.includes('Alertas preditivos'));
});

// O matinal é um documento sobre HOJE. Estouro consumado não é item de agenda:
// vira uma linha com o total e um link para onde o detalhe existe de verdade
// (as categorias estouradas do mês, na página Plano). A origem é `overBudget` —
// o MESMO conjunto do banner "Despesas excedidas" do Plano, SEM os pisos de
// ruído de `computePredictiveAlerts`. Isso NÃO é o teto de 3 de volta — #705
// recusou "3 de 5" porque não havia tela onde ver o que faltou.
test('buildMorningBriefingHtml: estourado vira UMA linha de resumo, não N bullets', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    overBudget: {
      total: 199432,
      categories: [
        { name: 'Restaurante', group: 'Alimentação', budgeted: 100000, excess: 145030 },
        { name: 'Mercado',     group: 'Alimentação', budgeted: 100000, excess: 21627 },
        { name: 'Água',        group: 'Moradia',     budgeted: 100000, excess: 32775 },
      ],
    },
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('3 categorias já estouraram o orçamento'), 'conta as categorias');
  assert.ok(html.includes(fmt(199432)), 'soma os estouros realizados');
  for (const c of ['Restaurante', 'Mercado', 'Água'])
    assert.ok(!html.includes(c), `${c} não vira bullet próprio`);
  assert.ok(!html.includes('no ritmo de estourar'), 'estouro consumado não é previsão');
});

// Regressão do matinal de 17/09/2026: o resumo lia `predictiveAlerts`, que passa
// por dois pisos (R$50 e 15% do orçado) e some com o estouro pequeno.
// Manutenção Residencial estourou R$11,96 sobre R$200 (5,98%) e não apareceu no
// e-mail, embora o Plano a mostre. O resumo tem que espelhar o Plano.
test('buildMorningBriefingHtml: resumo lê overBudget, não os alertas com piso', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    predictiveAlerts: [],
    overBudget: {
      total: 1196,
      categories: [
        { name: 'Manutenção Residencial', group: 'Moradia', budgeted: 20000, excess: 1196 },
      ],
    },
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('1 categoria já estourou o orçamento'), 'o estouro sub-piso aparece');
  assert.ok(html.includes(fmt(1196)), 'soma o estouro real do Plano');
});

test('buildMorningBriefingHtml: uma categoria estourada usa singular', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    overBudget: { total: 145030, categories: [{ name: 'Restaurante', group: 'Alimentação', budgeted: 100000, excess: 145030 }] },
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('1 categoria já estourou o orçamento'));
});

// subOrcado é problema de orçamento mensal ("orçado R$1.000 para uma categoria
// que gasta R$2.223/mês"), não item de agenda diária. Sai do matinal inteiro —
// aparecer com 20% do orçamento usado ao lado de "no ritmo de estourar" foi o
// bullet mais contraditório de 10/08/2026.
test('buildMorningBriefingHtml: subOrcado não aparece no matinal', () => {
  const theme = getTheme();
  const data = { ...baseData(), predictiveAlerts: [mkAlert('Apoio Familiar', 'subOrcado', 106760)] };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(!html.includes('Apoio Familiar'));
  assert.ok(!html.includes('Prioridades'), 'sem nenhum bullet, a seção nem existe');
});

test('buildMorningBriefingHtml: Envelope usa saldo negativo e não linguagem de orçamento', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml({
    ...baseData(),
    budgetMode: 'envelope',
    overBudget: { total: 12500, categories: [{ name: 'Mercado', group: 'Alimentação', budgeted: 50000, excess: 12500 }] },
    predictiveAlerts: [
      { category: 'Delivery', kind: 'subFinanciado', overrun: 80000, pctUsed: null },
    ],
  }, theme);
  assert.ok(html.includes('envelope já ficou negativo'));
  assert.ok(!html.includes('Mercado'), 'overspent continua resumido em uma linha');
  assert.ok(html.includes('sem cobertura'));
  // Capacidade zero ou negativa é conhecida: "indisponível" diria que falta dado.
  assert.ok(html.includes('sem capacidade'));
  assert.ok(!html.includes('capacidade indisponível'));
  assert.ok(!html.includes('já estourou o orçamento'));
});

// Ordenação por acionabilidade, não por tamanho do número: em 10/08/2026 o
// único item evitável (Delivery, +R$154) saiu em 11º de 12, atrás de oito
// fatos consumados ordenados por valor.
test('buildMorningBriefingHtml: caixa vem antes do evitável, que vem antes do consumado', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    dailyBudget: SEM_FOLGA,
    predictiveAlerts: [mkAlert('Delivery', 'emRitmo', 15432)],
    overBudget: { total: 145030, categories: [{ name: 'Restaurante', group: 'Alimentação', budgeted: 100000, excess: 145030 }] },
  };
  const html = buildMorningBriefingHtml(data, theme);
  const iCaixa   = html.indexOf('Sem folga até o salário');
  const iRitmo   = html.indexOf('Delivery no ritmo');
  const iResumo  = html.indexOf('já estourou o orçamento');
  assert.ok(iCaixa >= 0 && iRitmo > iCaixa && iResumo > iRitmo,
    `ordem esperada caixa < emRitmo < resumo, veio ${iCaixa}/${iRitmo}/${iResumo}`);
});

// O link tem que levar a uma tela que MOSTRE o que a linha resume. Ele apontava
// para /relatorios desde #707, quando o quadro preditivo morava numa página; o
// rearranjo de 11/09/2026 tirou esse quadro de todas as telas (só o Pushover
// sobrou) e o link ficou órfão, levando ao histórico de meses fechados, onde não
// há uma palavra sobre estouro. Quem mostra categoria estourada do mês é o Plano.
test('buildMorningBriefingHtml: resumo de estourados aponta para o Plano, não para /relatorios', () => {
  const theme = getTheme();
  const withBurst = buildMorningBriefingHtml(
    { ...baseData(), overBudget: { total: 145030, categories: [{ name: 'Restaurante', group: 'Alimentação', budgeted: 100000, excess: 145030 }] } },
    theme, { publicUrl: 'https://actual.example.com' },
  );
  assert.ok(withBurst.includes('https://actual.example.com/plano'), 'resumo tem destino');
  assert.ok(withBurst.includes('Ver categorias acima do orçado'), 'o rótulo diz o que se vai ver');
  assert.ok(!withBurst.includes('análise preditiva'), 'não promete uma tela que não existe');
  assert.ok(!withBurst.includes('/relatorios'), 'histórico de meses fechados não detalha o mês em andamento');

  // No Envelope a mesma tela nomeia o estouro de outro jeito, e o rótulo segue.
  const envelope = buildMorningBriefingHtml(
    { ...baseData(), budgetMode: 'envelope', overBudget: { total: 145030, categories: [{ name: 'Restaurante', group: 'Alimentação', budgeted: 100000, excess: 145030 }] } },
    theme, { publicUrl: 'https://actual.example.com' },
  );
  assert.ok(envelope.includes('Ver envelopes negativos'), 'rótulo do modo Envelope');

  const withoutBurst = buildMorningBriefingHtml(
    { ...baseData(), predictiveAlerts: [mkAlert('Delivery', 'emRitmo')] },
    theme, { publicUrl: 'https://actual.example.com' },
  );
  assert.ok(!withoutBurst.includes('/plano'), 'sem resumo, sem link');
});

test('buildMorningBriefingHtml: predictive alerts vazio não renderiza bullets nem card', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml(baseData(), theme);
  assert.ok(!html.includes('no ritmo de estourar'));
  assert.ok(!html.includes('Alertas preditivos'));
});

test('buildMorningBriefingHtml: sem folga até o salário vira bullet bad, com o que falta e o que não entra', () => {
  const theme = getTheme();
  const data = { ...baseData(), dailyBudget: SEM_FOLGA };
  const html = buildMorningBriefingHtml(data, theme);
  assert.match(html.replace(/\u00a0|&nbsp;/g, ' '),
    /Sem folga até o salário \(11\/06\): faltam R\$ 150,00, sem contar receita a receber nem cheque especial\./);
  // Sem salário na janela o texto diz a data do horizonte, não inventa salário.
  const semSalario = buildMorningBriefingHtml({ ...baseData(),
    dailyBudget: { ...SEM_FOLGA, untilSalary: false, until: '2026-08-04' } }, theme);
  assert.match(semSalario, /Sem folga até 04\/08:/);
  // Envelope mantém a frase do pool.
  const envelope = buildMorningBriefingHtml({ ...baseData(),
    dailyBudget: { mode: 'envelope', available: true, perDay: -3000, daysRemaining: 5, components: { available: -15000 } } }, theme);
  assert.ok(envelope.includes('Gasto livre negativo hoje'));
});

test('buildMorningBriefingHtml: gasto livre positivo não vira bullet', () => {
  const theme = getTheme();
  const data = { ...baseData(), dailyBudget: COM_FOLGA };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(!html.includes('Gasto livre negativo'));
});

test('buildMorningBriefingHtml: folga diária Envelope indisponível diz o que falta, sem código interno', () => {
  // Fails if the e-mail prints the internal reason code instead of what to do.
  const theme = getTheme();
  /** @type {Array<[string, RegExp]>} */
  const cases = [
    ['envelope_pool_not_configured', /escolha as categorias da folga diária na Configuração/],
    ['envelope_category_missing', /categoria da folga diária não existe mais/],
    ['envelope_overallocated', /A orçar está negativo/],
    ['mixed_currency_on_budget', /conta em dólar no orçamento/],
    ['snapshot_invalid', /orçamento do mês não pôde ser lido/],
  ];
  for (const [reason, expected] of cases) {
    const html = buildMorningBriefingHtml({
      ...baseData(), budgetMode: 'envelope',
      dailyBudget: { available: false, mode: 'envelope', reason, components: {} },
    }, theme);
    assert.match(html, /Folga diária indisponível: /);
    assert.match(html, expected, reason);
    assert.doesNotMatch(html, new RegExp(reason));
    assert.doesNotMatch(html, /R\$ 0,00\/dia/);
  }
});

test('buildMorningBriefingDocument: Envelope lista os 3 maiores sem cobertura e resume o resto com destino', () => {
  // Fails if every uncovered envelope becomes its own priority, or if the
  // summary hides the rest without a link to where they are listed.
  const theme = getTheme();
  /** @type {Array<[string, number]>} */
  const overruns = [['A', 10000], ['B', 50000], ['C', 20000], ['D', 40000], ['E', 30000]];
  const uncovered = overruns
    .map(([category, overrun]) => ({ ...mkAlert(category, 'subFinanciado', overrun), pctUsed: 0.5 }));
  const document = buildMorningBriefingDocument({
    ...baseData(), budgetMode: 'envelope',
    predictiveAlerts: [mkAlert('Delivery', 'emRitmo', 15432), ...uncovered],
  }, theme, { publicUrl: 'https://exemplo.test' });
  for (const shown of ['B sem cobertura', 'D sem cobertura', 'E sem cobertura', 'Delivery no ritmo de estourar'])
    assert.match(document.text, new RegExp(shown));
  assert.doesNotMatch(document.text, /\bA sem cobertura|\bC sem cobertura/);
  assert.match(document.text, /e mais 2 envelopes sem cobertura: −R\$\s300,00 de saldo projetado\./);
  assert.match(document.html, /https:\/\/exemplo\.test\/plano/);
  assert.equal(document.preheader, '5 prioridades e 0 agendamentos para hoje.');
});

// HTML e texto têm de listar o MESMO conjunto: eram dois cortes independentes
// (o modelo cortava em 3, a primitiva cortava de novo), e o preheader contava
// as prioridades pós-corte — três superfícies que podiam divergir.
test('buildMorningBriefingDocument: HTML, texto e preheader concordam sobre o conjunto', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    dailyBudget: SEM_FOLGA,
    predictiveAlerts: [
      ...['A', 'B', 'C', 'D', 'E'].map(c => mkAlert(c, 'emRitmo')),
      mkAlert('Apoio Familiar', 'subOrcado', 106760),
    ],
    overBudget: { total: 145030, categories: [{ name: 'Restaurante', group: 'Alimentação', budgeted: 100000, excess: 145030 }] },
  };

  const document = buildMorningBriefingDocument(data, theme);

  // 1 (gasto livre negativo) + 5 emRitmo + 1 resumo dos estourados.
  // O subOrcado não conta: não vira bullet.
  assert.equal(document.preheader, '7 prioridades e 0 agendamentos para hoje.');
  assert.match(document.html, /Sem folga até o salário/);
  for (const c of ['A', 'B', 'C', 'D', 'E']) {
    assert.match(document.html, new RegExp(`${c} no ritmo de estourar`), `HTML lista ${c}`);
    assert.match(document.text, new RegExp(`${c} no ritmo de estourar`), `texto lista ${c}`);
  }
  for (const surface of ['html', 'text']) {
    assert.match(document[surface], /1 categoria já estourou o orçamento/, `${surface} resume o consumado`);
    assert.ok(!document[surface].includes('Apoio Familiar'), `${surface} omite o subOrcado`);
  }
});

test('buildMorningBriefingHtml: saldos — renderBalancesSummary com Contas e Cartões', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    onBudgetBalances: [{ name: 'CC', balance: 150000 }], accountBalances: [...[{ name: 'CC', balance: 150000 }].filter(a => !a.isCreditCard), ...[{ name: 'Conta B', balance: -30000 }].map(a => ({ ...a, isCreditCard: true }))],
    creditCardBalances: [{ name: 'Conta B', balance: -30000 }],
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('Contas'));
  assert.ok(html.includes('Cartões'));
});

test('buildMorningBriefingHtml: cartão on-budget não é somado em Contas (sem duplo-cont)', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    onBudgetBalances: [
      { name: 'Conta Corrente', balance: 300000 },
      { name: 'Conta B', balance: -40000, isCreditCard: true },
    ], accountBalances: [...[
      { name: 'Conta Corrente', balance: 300000 },
      { name: 'Conta B', balance: -40000, isCreditCard: true },
    ].filter(a => !a.isCreditCard), ...[{ name: 'Conta B', balance: -40000 }].map(a => ({ ...a, isCreditCard: true }))],
    creditCardBalances: [{ name: 'Conta B', balance: -40000 }],
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes(fmt(300000)), 'Contas soma apenas contas não-cartão');
  assert.ok(!html.includes(fmt(260000)), 'cartão on-budget não entra no total de Contas');
});

test('buildMorningBriefingHtml: box de saldos tem título', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml(baseData(), theme);
  assert.ok(html.includes('Saldos'), 'box de saldos renderiza o título');
});

test('buildMorningBriefingHtml: contas favoritas — logo, nome e saldo assinado', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    favoriteBalances: [
      { id: 'a', name: 'Nubank Roxinho', balance: 250000 },
      { id: 'b', name: 'Conta Corrente A', balance: -85000 },
    ],
  };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('Contas favoritas'), 'seção renderiza o título');
  assert.ok(html.includes('Nubank Roxinho') && html.includes('Conta Corrente A'), 'lista cada conta favorita');
  assert.ok(html.includes('data:image/png;base64'), 'logo do banco embutido para nome conhecido');
  assert.ok(html.includes(`−${fmt(85000)}`), 'saldo negativo mantém o sinal');
  assert.ok(html.includes(theme.valNeg), 'saldo negativo veste --val-neg');
});

test('buildMorningBriefingHtml: favorita cartão exibe a bandeira Visa, não o badge "?"', () => {
  const theme = getTheme();
  const data = { ...baseData(), favoriteBalances: [{ id: 'c', name: 'Cartão Visa A', balance: -1543281, isCreditCard: true }] };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('Contas favoritas'));
  assert.ok(html.includes('Cartão Visa A'));
  assert.ok(html.includes('alt="Visa"'), 'logo da bandeira Visa embutido');
});

test('buildMorningBriefingHtml: favorita de banco desconhecido cai no badge de fallback', () => {
  const theme = getTheme();
  const data = { ...baseData(), favoriteBalances: [{ id: 'x', name: 'Investimentos XP', balance: 1000000 }] };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('Contas favoritas'));
  assert.ok(html.includes('Investimentos XP'));
  assert.ok(html.includes('I$'), 'badge de investimento no lugar do logo');
});

test('buildMorningBriefingHtml: favorita USD renderiza em dólar', () => {
  const theme = getTheme();
  const data = { ...baseData(), favoriteBalances: [{ id: 'u', name: 'Cartão Dólar USD', balance: -150000 }] };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('Cartão Dólar USD'));
  assert.ok(html.includes('−$1,500.00'), 'saldo USD com sinal e formatação en-US');
});

test('buildMorningBriefingHtml: sem favoritas, a seção não renderiza', () => {
  const theme = getTheme();
  assert.ok(!buildMorningBriefingHtml(baseData(), theme).includes('Contas favoritas'));
  assert.ok(!buildMorningBriefingHtml({ ...baseData(), favoriteBalances: [] }, theme).includes('Contas favoritas'));
});

test('buildMorningBriefingHtml: contas favoritas vêm antes do card Saldos', () => {
  const theme = getTheme();
  const data = { ...baseData(), favoriteBalances: [{ id: 'a', name: 'Conta B', balance: 1000 }] };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.indexOf('Contas favoritas') < html.indexOf('>Saldos</h2>'), 'ordem: favoritas, depois Saldos');
});

test('buildMorningBriefingDocument: texto lista as contas favoritas antes de Saldos', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    favoriteBalances: [
      { id: 'a', name: 'Conta B', balance: 250000 },
      { id: 'b', name: 'Conta Corrente A', balance: -85000 },
    ],
  };
  const { text } = buildMorningBriefingDocument(data, theme, { publicUrl: 'https://x.test' });
  assert.match(text, /Contas favoritas/);
  assert.match(text, /Conta B: \+/);
  assert.match(text, /Conta Corrente A: −/);
  assert.ok(text.indexOf('Contas favoritas') < text.indexOf('Saldos'), 'seção precede Saldos no texto');
});

test('buildMorningBriefingHtml: sem contas nem cartões, saldos não renderiza Cartões', () => {
  const theme = getTheme();
  const data = { ...baseData(), onBudgetBalances: [{ name: 'CC', balance: 150000 }], accountBalances: [...[{ name: 'CC', balance: 150000 }].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))], creditCardBalances: [] };
  const html = buildMorningBriefingHtml(data, theme);
  assert.ok(html.includes('Contas'));
  assert.ok(!html.includes('Cartões'));
});

test('buildMorningBriefingHtml: sem publicUrl, sem links de dashboard', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml(baseData(), theme);
  assert.ok(!html.includes('Detalhe no dashboard'));
});

test('buildMorningBriefingHtml: com publicUrl, agendamentos e saldos ganham CTAs contextuais', () => {
  const theme = getTheme();
  const html = buildMorningBriefingHtml(baseData(), theme, { publicUrl: 'https://x.ts.net:8765' });
  assert.ok(html.includes('href="https://x.ts.net:8765/agendamentos"'), 'link de agendamentos');
  assert.ok(html.includes('Ver agenda completa'), 'CTA de agendamentos descreve o destino');
  assert.ok(!html.includes('Ver agenda completa →'), 'CTA label stays explicit without decorative arrow');
  assert.ok(html.includes('href="https://x.ts.net:8765/contas"'), 'link de saldos');
  assert.ok(html.includes('Ver saldos e contas'), 'CTA de saldos descreve o destino');
  assert.ok(!html.includes('Ver saldos e contas →'), 'balance CTA stays explicit without decorative arrow');
});

test('buildMorningBriefingDocument: returns the complete document contract', () => {
  const theme = getTheme();
  const data = {
    ...baseData(),
    schedules: [
      { name: 'Aluguel', amount: -200000, paid: false },
      { name: 'Salário', amount: 500000, paid: false },
    ],
    overdueSchedules: [{ name: 'Internet', amount: -10000, dueDate: '2026-06-01', daysLate: 5 }],
    predictiveAlerts: [mkAlert('Mercado', 'emRitmo')],
  };

  const document = buildMorningBriefingDocument(data, theme, { publicUrl: 'https://actual.example.com' });

  assert.equal(document.subject, 'Agenda do dia — 06/06');
  assert.equal(document.preheader, '1 prioridade e 2 agendamentos para hoje.');
  assert.ok(document.html.includes('Agenda do dia'));
  assert.ok(document.html.includes(document.preheader), 'HTML exposes the preheader');
  assert.match(document.text, /Visão geral/);
  assert.match(document.text, /Prioridades/);
  assert.match(document.text, /Agendamentos/);
  assert.match(document.text, /Saldos/);
  assert.match(document.text, /Links/);
  assert.match(document.text, /Ver agenda completa: https:\/\/actual\.example\.com\/agendamentos/);
});

test('buildMorningBriefingDocument: text warns which account is using overdraft and preserves its negative balance', () => {
  const document = buildMorningBriefingDocument({
    ...baseData(),
    onBudgetBalances: [{ name: 'Conta Corrente A', balance: -50000 }], accountBalances: [...[{ name: 'Conta Corrente A', balance: -50000 }].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
    overdraftInUse: [
      { name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 },
    ],
  }, getTheme());

  assert.match(document.text, /Cheque especial em uso em Conta Corrente A — saldo −R\$ 500,00\./);
});

test('agenda: "Ver saldos e contas" aparece uma vez mesmo com favoritas e saldos', () => {
  const html = buildMorningBriefingHtml({
    date: '2026-09-15', schedules: [], overdueSchedules: [],
    onBudgetBalances: [{ name: 'Conta Corrente A', balance: -120000 }], accountBalances: [...[{ name: 'Conta Corrente A', balance: -120000 }].filter(a => !a.isCreditCard), ...[{ name: 'Cartão Visa A', balance: -200000 }].map(a => ({ ...a, isCreditCard: true }))],
    creditCardBalances: [{ name: 'Cartão Visa A', balance: -200000 }],
    favoriteBalances: [{ name: 'Conta Corrente A', balance: -120539 }],
    overdraftInUse: [], creditCardInUse: [], dailyBudget: null, predictiveAlerts: [],
  }, getTheme(), { publicUrl: 'https://a.example' });
  assert.equal((html.match(/Ver saldos e contas/g) || []).length, 1);
});

// Mesma ordem da seção "Hoje" da Agenda do Dashboard (`agendaTodayOrder`):
// receita recebida, pagamento feito, receita a receber, pagamento pendente.
test('agendamentos de hoje seguem a ordem do Dashboard, no HTML e no texto', () => {
  const data = baseData();
  data.schedules = [
    { name: 'Pendente débito', amount: -12000, paid: false },
    { name: 'Reembolso previsto', amount: 50000, paid: false },
    { name: 'Pago débito', amount: -9990, paid: true },
    { name: 'Recebida', amount: 1200000, paid: true },
  ];
  const ordem = ['Recebida', 'Pago débito', 'Reembolso previsto', 'Pendente débito'];
  const { html, text } = buildMorningBriefingDocument(data, getTheme());
  for (const [superficie, conteudo] of [['HTML', _sectionBlock(html, 'Agendamentos de hoje')], ['texto', text]]) {
    const posicoes = ordem.map(nome => conteudo.indexOf(nome));
    assert.ok(posicoes.every(p => p >= 0), `${superficie}: agendamento ausente`);
    assert.deepEqual([...posicoes].sort((a, b) => a - b), posicoes, `${superficie}: ${posicoes}`);
  }
});

// Saldo do livro decide o "em uso": a conta positiva chega na lista pelo
// histórico de 30 dias (dias negativos, faixa crítica) e não está em uso.
const usoHistorico = (name, balance) =>
  ({ name, balance, tier: 'critico', pct: 0, limit: 1000000, used: 0,
    usageLast30d: { daysNegative: 20, maxPct: 0.8 } });
const EM_USO = { name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 };

for (const [caso, balance] of /** @type {Array<[string, number]>} */ ([['positivo', 100000], ['zero', 0]])) {
  test(`agenda: saldo ${caso} com histórico crítico não aparece como cheque especial em uso`, () => {
    const document = buildMorningBriefingDocument(
      { ...baseData(), overdraftInUse: [usoHistorico('Banco Reserva', balance)] }, getTheme());

    for (const body of [document.html, document.text]) {
      assert.doesNotMatch(body, /Cheque especial/);
      assert.doesNotMatch(body, /Banco Reserva/);
    }
  });
}

test('agenda: com uma conta positiva e outra negativa, só a negativa aparece', () => {
  const document = buildMorningBriefingDocument(
    { ...baseData(), overdraftInUse: [usoHistorico('Banco Reserva', 100000), EM_USO] }, getTheme());

  assert.match(document.html, /Cheque especial em uso na conta abaixo/);
  assert.match(document.html, new RegExp(`−${fmt(50000).replace('$', '\\$')}`));
  assert.match(document.html, /50% do limite/);
  assert.match(document.text, /Cheque especial em uso em Conta Corrente A — saldo −R\$\s500,00\./);
  for (const body of [document.html, document.text]) assert.doesNotMatch(body, /Banco Reserva/);
});

test('agenda: o total do cheque especial soma só contas negativas', () => {
  const html = buildMorningBriefingHtml({ ...baseData(), overdraftInUse: [
    EM_USO, { ...EM_USO, name: 'Banco B', balance: -20000 }, usoHistorico('Banco Reserva', 100000),
  ] }, getTheme());

  assert.match(html, /em uso em 2 contas\. Total no negativo: <b>−R\$\s700,00<\/b>/);
});
