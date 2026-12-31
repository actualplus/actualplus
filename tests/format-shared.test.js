'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const vm       = require('node:vm');

const {
  FONT_FAMILY, formatBRL, formatBRLCompact,
  isUSDAccount, accountCurrency, fmtBRL, fmtUSD, fmtSigned, fmtMoneyReais,
  MONTH_PT, todayMonth, prevMonth, nextMonth, monthLabel, fmtDayMonth, fmtDayHeader, fmtDateFull, fmtDateRange, fmtDateTime, fmtMonths, fmtMonthsNumber,
  fmtPercent, liveNetWorth, isNoCommitmentPillar, countPillarsOnTrack, pillarStatus, signedValue,
} = require('../lib/format-shared.js');

// ─── FONT_FAMILY ───────────────────────────────────────────────────────────────

test('FONT_FAMILY: é a constante esperada', () => {
  assert.equal(FONT_FAMILY, "'Plus Jakarta Sans'");
});

// ─── formatBRL — casos básicos ──────────────────────────────────────────────────

test('formatBRL: valor inteiro, decimals default (2)', () => {
  assert.equal(formatBRL(1000), 'R$ 1.000,00');
});

test('formatBRL: valor com fração', () => {
  assert.equal(formatBRL(1234.5), 'R$ 1.234,50');
});

test('formatBRL: zero', () => {
  assert.equal(formatBRL(0), 'R$ 0,00');
});

test('formatBRL: negativo preserva sinal (não faz abs)', () => {
  assert.equal(formatBRL(-500), 'R$ -500,00');
});

test('formatBRL: milhares com separador de milhar pt-BR', () => {
  assert.equal(formatBRL(1234567.89), 'R$ 1.234.567,89');
});

// ─── formatBRL — opts.decimals ──────────────────────────────────────────────────

test('formatBRL: decimals:0 arredonda para inteiro (sem casas decimais)', () => {
  assert.equal(formatBRL(1234.5, { decimals: 0 }), 'R$ 1.235');
  assert.equal(formatBRL(1234.4, { decimals: 0 }), 'R$ 1.234');
});

test('formatBRL: decimals:0 em valor já inteiro', () => {
  assert.equal(formatBRL(41374, { decimals: 0 }), 'R$ 41.374');
});

// ─── formatBRL — opts.sep ───────────────────────────────────────────────────────

test('formatBRL: sep customizado (ex: &nbsp; do email)', () => {
  assert.equal(formatBRL(500, { sep: '&nbsp;' }), 'R$&nbsp;500,00');
});

test('formatBRL: sep com nbsp literal U+00A0 (ex: rótulos de valor nos gráficos de email)', () => {
  assert.equal(formatBRL(500, { sep: ' ' }), 'R$ 500,00');
});

// P4 (revisão 18/08/2026): "R$ 24,4 mil" quebrava entre o símbolo e o valor, e
// entre o valor e o sufixo "mil"/"mi"/"bi", em qualquer coluna apertada. O
// default de ambos os separadores passou de espaço comum (U+0020) para NBSP
// (U+00A0) — este teste é o que teria pegado uma regressão de volta ao espaço
// comum, que os testes acima (com valor esperado literal) não deixam óbvio.
test('formatBRL/formatBRLCompact: separador default é NBSP, nunca espaço comum (P4)', () => {
  assert.ok(formatBRL(1000).includes(' '), 'formatBRL sem NBSP no default');
  assert.ok(!formatBRL(1000).includes(' '), 'formatBRL: espaço comum sobrevive no default');
  assert.ok(formatBRLCompact(24400).includes(' mil'),
    'formatBRLCompact: espaço antes do sufixo "mil" não é NBSP');
  assert.ok(!formatBRLCompact(24400).includes(' '),
    'formatBRLCompact: espaço comum sobrevive no default (símbolo ou sufixo)');
});

// ─── formatBRL — equivalência Node vs. .toString() injetado (Tier 2 do email) ───
// email/charts.js injeta Fmt.formatBRL.toString() num <script> renderizado via
// Playwright. Precisa produzir EXATAMENTE a mesma saída que a função Node — senão
// os PNGs de gráfico divergem silenciosamente do que o resto do app mostra.

test('formatBRL: .toString() é standalone e produz saída idêntica à versão Node', () => {
  const injected = vm.runInNewContext(`(${formatBRL.toString()})`);
  /** @type {Array<[number, {decimals?: number, sep?: string}|undefined]>} */
  const cases = [
    [0, undefined],
    [-500, undefined],
    [1234.5, undefined],
    [1234567.89, undefined],
    [1234.5, { decimals: 0 }],
    [500, { sep: '&nbsp;' }],
    [500, { sep: ' ' }],
  ];
  for (const [val, opts] of cases) {
    assert.equal(injected(val, opts), formatBRL(val, opts),
      `divergência para formatBRL(${val}, ${JSON.stringify(opts)})`);
  }
});

// ─── formatBRLCompact — abaixo do limiar (valor completo) ───────────────────────

test('formatBRLCompact: abaixo de 1000 retorna valor completo', () => {
  assert.equal(formatBRLCompact(999.99), 'R$ 999,99');
  assert.equal(formatBRLCompact(0), 'R$ 0,00');
});

test('formatBRLCompact: negativo abaixo de 1000 usa sinal U+2212 (auto-contida, não delega a formatBRL)', () => {
  assert.equal(formatBRLCompact(-500), '−R$ 500,00');
});

// ─── formatBRLCompact — escala "mil" ─────────────────────────────────────────────

test('formatBRLCompact: 1000 exato', () => {
  assert.equal(formatBRLCompact(1000), 'R$ 1 mil');
});

test('formatBRLCompact: 1234.56 → 2 casas (valor escalado < 10)', () => {
  assert.equal(formatBRLCompact(1234.56), 'R$ 1,23 mil');
});

test('formatBRLCompact: 12345 → 1 casa (valor escalado < 100)', () => {
  assert.equal(formatBRLCompact(12345), 'R$ 12,3 mil');
});

test('formatBRLCompact: 123456 → 0 casas (valor escalado ≥ 100)', () => {
  assert.equal(formatBRLCompact(123456), 'R$ 123 mil');
});

// ─── formatBRLCompact — escala "mi" ──────────────────────────────────────────────

test('formatBRLCompact: 1234567.89 → mi', () => {
  assert.equal(formatBRLCompact(1234567.89), 'R$ 1,23 mi');
});

// ─── formatBRLCompact — escala "bi" ──────────────────────────────────────────────

test('formatBRLCompact: 3.4e9 → bi', () => {
  assert.equal(formatBRLCompact(3.4e9), 'R$ 3,4 bi');
});

// ─── formatBRLCompact — sinal e sep ──────────────────────────────────────────────

test('formatBRLCompact: negativo usa sinal U+2212', () => {
  assert.equal(formatBRLCompact(-1234567.89), '−R$ 1,23 mi');
});

test('formatBRLCompact: sep customizado', () => {
  assert.equal(formatBRLCompact(1234567.89, { sep: '&nbsp;' }), 'R$&nbsp;1,23 mi');
});

// ─── formatBRLCompact — opts.symbol (contas em USD) ─────────────────────────────

test('formatBRLCompact: symbol customizado, sep vazio (padrão de contas USD)', () => {
  assert.equal(formatBRLCompact(1234567.89, { symbol: '$', sep: '' }), '$1,23 mi');
});

test('formatBRLCompact: symbol customizado, escala mil', () => {
  assert.equal(formatBRLCompact(12345, { symbol: '$', sep: '' }), '$12,3 mil');
});

test('formatBRLCompact: symbol customizado, negativo', () => {
  assert.equal(formatBRLCompact(-1234567.89, { symbol: '$', sep: '' }), '−$1,23 mi');
});

test('formatBRLCompact: symbol customizado, abaixo de 1000', () => {
  assert.equal(formatBRLCompact(500, { symbol: '$', sep: '' }), '$500,00');
});

// ─── formatBRLCompact — equivalência Node vs. .toString() injetado ──────────────
// email/charts.js injeta formatBRLCompact.toString() no <script> renderizado via
// Playwright. Precisa ser standalone (sem depender de formatBRL no escopo).

test('formatBRLCompact: .toString() é standalone e produz saída idêntica à versão Node', () => {
  const injected = vm.runInNewContext(`(${formatBRLCompact.toString()})`);
  /** @type {Array<[number, {symbol?: string, sep?: string}|undefined]>} */
  const cases = [
    [999.99, undefined],
    [1234.56, undefined],
    [1234567.89, undefined],
    [3.4e9, undefined],
    [-1234567.89, undefined],
    [1234567.89, { sep: '&nbsp;' }],
    [1234567.89, { symbol: '$', sep: '' }],
  ];
  for (const [val, opts] of cases) {
    assert.equal(injected(val, opts), formatBRLCompact(val, opts),
      `divergência para formatBRLCompact(${val}, ${JSON.stringify(opts)})`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// CARACTERIZAÇÃO — os valores abaixo foram capturados executando as implementações
// ANTERIORES (web/app.js, web/contas.js, web/plano.js, web/dashboard-model.js …)
// antes da unificação. Servem de rede: se um refactor mudar qualquer número que o
// app imprime, um destes falha. Só mude um valor esperado aqui junto de uma
// decisão consciente de produto — nunca "para o teste passar".
// ═══════════════════════════════════════════════════════════════════════════════

// ─── isUSDAccount ──────────────────────────────────────────────────────────────

test('isUSDAccount: reconhece os dois sufixos convencionais, case-insensitive', () => {
  for (const name of ['Cartão Dólar USD', 'amex usd', 'Conta (USD)', 'Conta (usd)', '  Cartão Dólar USD  ']) {
    assert.equal(isUSDAccount(name), true, `${name} deveria ser USD`);
  }
});

test('isUSDAccount: não casa nome que apenas contém USD', () => {
  for (const name of ['Conta B', 'USD Conta', 'Conta USDX', 'FUNDO USD CAMBIAL', '']) {
    assert.equal(isUSDAccount(name), false, `${name} não deveria ser USD`);
  }
});

test('isUSDAccount: entrada não-string é falsa, nunca lança', () => {
  for (const value of [null, undefined, 0, {}, []]) {
    assert.equal(isUSDAccount(/** @type {any} */ (value)), false);
  }
});

test('isUSDAccount: idêntica à regra que lib/utils.js expõe ao backend', () => {
  const utils = require('../lib/utils.js');
  for (const name of ['Cartão Dólar USD', 'Conta (USD)', 'Conta B', 'USD Conta', '', 'x usd']) {
    assert.equal(utils.isUSDAccount(name), isUSDAccount(name), `divergiu para ${name}`);
  }
});

test('accountCurrency: deriva a moeda da mesma regra', () => {
  assert.equal(accountCurrency('Cartão Dólar USD'), 'USD');
  assert.equal(accountCurrency('Conta B'), 'BRL');
});

// ─── fmtBRL / fmtUSD (centavos) ────────────────────────────────────────────────

test('fmtBRL: converte centavos e nunca imprime sinal', () => {
  assert.equal(fmtBRL(0), 'R$ 0,00');
  assert.equal(fmtBRL(1), 'R$ 0,01');
  assert.equal(fmtBRL(99), 'R$ 0,99');
  assert.equal(fmtBRL(100), 'R$ 1,00');
  assert.equal(fmtBRL(123456), 'R$ 1.234,56');
  assert.equal(fmtBRL(-123456), 'R$ 1.234,56');
  assert.equal(fmtBRL(-1), 'R$ 0,01');
  assert.equal(fmtBRL(100000000), 'R$ 1.000.000,00');
});

test('fmtUSD: locale en-US, símbolo US$, sem sinal', () => {
  assert.equal(fmtUSD(0), 'US$ 0.00');
  assert.equal(fmtUSD(123456), 'US$ 1,234.56');
  assert.equal(fmtUSD(-123456), 'US$ 1,234.56');
});

// ─── fmtSigned ─────────────────────────────────────────────────────────────────

test('fmtSigned: minus é U+2212, e "+" só com plus:true', () => {
  assert.equal(fmtSigned(123456), 'R$ 1.234,56');
  assert.equal(fmtSigned(-123456), '−R$ 1.234,56');
  assert.equal(fmtSigned(0), 'R$ 0,00');
  assert.equal(fmtSigned(123456, { plus: true }), '+R$ 1.234,56');
  assert.equal(fmtSigned(-123456, { plus: true }), '−R$ 1.234,56');
  assert.equal(fmtSigned(0, { plus: true }), 'R$ 0,00', 'zero nunca ganha "+"');
  assert.equal(fmtSigned(-123456, { fmt: fmtUSD }), '−US$ 1,234.56');
});

test('fmtSigned: o sinal é o typográfico U+2212, não o hífen ASCII', () => {
  assert.ok(fmtSigned(-1).startsWith('−'));
  assert.ok(!fmtSigned(-1).startsWith('-'));
});

// ─── fmtMoneyReais — a ponte para o Chart.js ──────────────────────────────────

test('fmtMoneyReais: mesma saída de fmtSigned para o mesmo valor', () => {
  for (const cents of [0, 100, -100, 123456, -123456, 4833333]) {
    assert.equal(fmtMoneyReais(cents / 100), fmtSigned(cents), `divergiu em ${cents}`);
  }
});

test('fmtMoneyReais: média com dízima imprime 2 casas, não 3', () => {
  // Regressão: os callbacks de tooltip usavam toLocaleString sem
  // maximumFractionDigits, cujo default é 3. Onde o valor é uma média
  // (baseline de "receita recorrente", relatorios.js) o gráfico imprimia
  // "R$ 4.833,333" enquanto o resto do app imprimia "R$ 4.833,33".
  assert.equal(fmtMoneyReais(4833.333333), 'R$ 4.833,33');
  assert.equal(fmtMoneyReais(-4833.333333), '−R$ 4.833,33');
  assert.equal(fmtMoneyReais(4833.333333, { plus: true }), '+R$ 4.833,33');
});

// ─── meses ─────────────────────────────────────────────────────────────────────

test('MONTH_PT: 12 meses capitalizados em pt-BR', () => {
  assert.equal(MONTH_PT.length, 12);
  assert.equal(MONTH_PT[0], 'Janeiro');
  assert.equal(MONTH_PT[2], 'Março');
  assert.equal(MONTH_PT[11], 'Dezembro');
});

test('prevMonth / nextMonth: viram o ano corretamente', () => {
  assert.equal(prevMonth('2026-01'), '2025-12');
  assert.equal(nextMonth('2026-12'), '2027-01');
  assert.equal(prevMonth('2026-08'), '2026-07');
  assert.equal(nextMonth('2026-08'), '2026-09');
  assert.equal(prevMonth('2026-12'), '2026-11');
  assert.equal(nextMonth('2026-01'), '2026-02');
});

test('todayMonth: YYYY-MM zero-padded do mês corrente', () => {
  assert.match(todayMonth(), /^\d{4}-\d{2}$/);
  const now = new Date();
  assert.equal(todayMonth(), `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
});

test('monthRegime: fechado, em andamento e futuro contra o mês de referência', () => {
  const { monthRegime } = require('../lib/format-shared.js');
  assert.equal(monthRegime('2026-09', '2026-10'), 'closed');
  assert.equal(monthRegime('2026-10', '2026-10'), 'current');
  assert.equal(monthRegime('2026-11', '2026-10'), 'future');
  // A virada do ano não confunde a comparação de texto.
  assert.equal(monthRegime('2027-01', '2026-12'), 'future');
  assert.equal(monthRegime('2025-12', '2026-01'), 'closed');
  // Sem referência, o mês em andamento é o do relógio.
  assert.equal(monthRegime(todayMonth()), 'current');
  assert.equal(monthRegime(nextMonth(todayMonth())), 'future');
  assert.equal(monthRegime(prevMonth(todayMonth())), 'closed');
});

test('monthLabel: os três estilos que o produto usa', () => {
  assert.equal(monthLabel('2026-08'), 'Agosto 2026');
  assert.equal(monthLabel('2026-08', 'title'), 'Agosto 2026');
  assert.equal(monthLabel('2026-08', 'short'), 'Ago/26');
  assert.equal(monthLabel('2026-08', 'long'), 'agosto de 2026');
  assert.equal(monthLabel('2026-03', 'long'), 'março de 2026');
  assert.equal(monthLabel('2026-01', 'short'), 'Jan/26');
  assert.equal(monthLabel('2026-08', 'abbr'), 'Ago');
  assert.equal(monthLabel('2026-13', 'abbr'), '2026-13', 'mês inválido cai no próprio ym, como nos outros estilos');
});

test('monthLabel: falsy devolve string vazia; mês inválido devolve a entrada', () => {
  assert.equal(monthLabel(''), '');
  assert.equal(monthLabel(/** @type {any} */ (null)), '');
  assert.equal(monthLabel('2026-13', 'long'), '2026-13');
  assert.equal(monthLabel('2026-00'), '2026-00');
});

const YEAR = new Date().getFullYear();
const OTHER = YEAR + 1;

test('fmtDayMonth: ano só quando difere do atual, sempre com quatro dígitos', () => {
  assert.equal(fmtDayMonth(`${OTHER}-05-22`), `22/05/${OTHER}`);
  assert.equal(fmtDayMonth(`${YEAR - 1}-11-13`), `13/11/${YEAR - 1}`);
});

test('fmtDayMonth: dentro de um grupo cujo cabeçalho já traz o ano, o ano não se repete', () => {
  assert.equal(fmtDayMonth(`${YEAR - 1}-12-30`, { omitYear: true }), '30/12');
  assert.equal(fmtDayMonth(`${YEAR}-12-30`, { omitYear: true }), '30/12');
});

test('fmtDayHeader: dia da semana abreviado + data com a mesma regra de ano', () => {
  assert.match(fmtDayHeader(`${YEAR}-11-12`), /^[a-zá]{3} 12\/11$/);
  assert.match(fmtDayHeader(`${OTHER}-05-22`), new RegExp(`^[a-zá]{3} 22/05/${OTHER}$`));
  assert.equal(fmtDayHeader(''), '--');
});

test('fmtDateRange: dd/MM a dd/MM; ano nas duas pontas se qualquer uma é de outro ano', () => {
  assert.equal(fmtDateRange(`${YEAR}-11-06`, `${YEAR}-11-08`), '06/11 a 08/11');
  assert.equal(fmtDateRange(`${YEAR - 1}-11-13`, `${YEAR}-11-12`), `13/11/${YEAR - 1} a 12/11/${YEAR}`);
  assert.equal(fmtDateRange(`${YEAR}-11-06`, `${YEAR}-11-06`), '06/11');
  assert.equal(fmtDateRange('', `${YEAR}-11-06`), '--');
});

test('fmtDateFull continua com o ano completo mesmo no ano corrente', () => {
  assert.equal(fmtDateFull(`${YEAR}-11-06`), `06/11/${YEAR}`);
});

test('monthLabel: "Nov/26" curto e "Novembro 2026" no seletor', () => {
  assert.equal(monthLabel('2026-11', 'short'), 'Nov/26');
  assert.equal(monthLabel('2026-11'), 'Novembro 2026');
});

test('fmtDayMonth: dd/MM, e ausência vira "--" em vez de "undefined/undefined"', () => {
  assert.equal(fmtDayMonth(`${YEAR}-08-02`), '02/08');
  assert.equal(fmtDayMonth(`${YEAR}-12-31`), '31/12');
  assert.equal(fmtDayMonth(''), '--');
  assert.equal(fmtDayMonth(/** @type {any} */ (null)), '--');
  assert.equal(fmtDayMonth(/** @type {any} */ (undefined)), '--');
});

// ─── fmtDateTime ───────────────────────────────────────────────────────────────

test('fmtDateTime: data e hora curtas em pt-BR, ano só quando difere, ISO inválido devolve vazio', () => {
  assert.equal(fmtDateTime(`${YEAR}-08-22T13:00:00.000Z`), '22/08, 10:00');
  assert.equal(fmtDateTime(`${OTHER}-08-22T13:00:00.000Z`), `22/08/${OTHER}, 10:00`);
  assert.equal(fmtDateTime('ontem'), '');
  assert.equal(fmtDateTime(null), '');
  assert.equal(fmtDateTime(undefined), '');
});

test('fmtDateTime: converte para o fuso do leitor — fatiar a string erraria o dia', () => {
  // 02:00 UTC do dia 24 são 23:00 do dia 23 em São Paulo. `slice` diria 24/08.
  assert.equal(fmtDateTime(`${YEAR}-08-24T02:00:00.000Z`), '23/08, 23:00');
});

// ─── fmtPercent ────────────────────────────────────────────────────────────────
// Fonte única do "% do limite". Ele saía em três precisões na mesma versão:
// uma casa à mão no cheque especial do Dashboard, inteiro na linha do cartão
// logo abaixo e duas casas em Contas.

test('fmtPercent: uma casa por padrão, com vírgula pt-BR', () => {
  assert.equal(fmtPercent(0.8241), '82,4%');
  assert.equal(fmtPercent(2.9969), '299,7%');
});

test('fmtPercent: casas decimais são TETO, não piso — 80% não vira "80,0%"', () => {
  assert.equal(fmtPercent(0.8), '80%');
  assert.equal(fmtPercent(0.95), '95%');
});

test('fmtPercent: aceita outra precisão sem virar uma segunda regra de formato', () => {
  assert.equal(fmtPercent(0.29411, 2), '29,41%');
  assert.equal(fmtPercent(0.29411, 0), '29%');
});

// ─── fmtMonths ─────────────────────────────────────────────────────────────────
// Fonte única do "X,Y meses" da Reserva (Dashboard) — antes formatado inline
// em web/dashboard.js.

test('fmtMonths: uma casa decimal, vírgula, sufixo " meses"', () => {
  assert.equal(fmtMonths(4.2), '4,2 meses');
  assert.equal(fmtMonths(2.1), '2,1 meses');
});

test('fmtMonths: zero', () => {
  assert.equal(fmtMonths(0), '0,0 meses');
});

test('fmtMonths: inteiro ganha ",0" — nunca singular "mês"', () => {
  assert.equal(fmtMonths(1), '1,0 meses');
  assert.equal(fmtMonths(3), '3,0 meses');
});

test('fmtMonths: trimZero tira o ",0" de meta inteira e mantém a fração', () => {
  assert.equal(fmtMonths(6, { trimZero: true }), '6 meses');
  assert.equal(fmtMonths(4.5, { trimZero: true }), '4,5 meses');
  assert.equal(fmtMonths(0, { trimZero: true }), '0 meses');
  assert.equal(fmtMonths(4.25, { trimZero: true }), '4,3 meses');
});

test('fmtMonths: arredonda para a casa decimal mais próxima', () => {
  assert.equal(fmtMonths(4.249), '4,2 meses');
  assert.equal(fmtMonths(4.25), '4,3 meses');
  assert.equal(fmtMonths(4.951), '5,0 meses');
});

test('fmtMonths: negativo não lança (fora do domínio esperado, mas não deve quebrar o render)', () => {
  assert.equal(fmtMonths(-1.2), '-1,2 meses');
});

// ─── fmtMonthsNumber ──────────────────────────────────────────────────────────
// Só o número, para a frase que traz a unidade uma vez no fim ("cobre 2,6 de 6
// meses"). A meta inteira perde o ",0"; a fracionária mantém a casa.
test('fmtMonthsNumber: sem sufixo e com uma casa, e a meta inteira sem ",0"', () => {
  assert.equal(fmtMonthsNumber(2.6), '2,6');
  assert.equal(fmtMonthsNumber(4), '4,0');
  assert.equal(fmtMonthsNumber(4.249), '4,2');
  assert.equal(fmtMonthsNumber(4.25), '4,3');
  assert.equal(fmtMonthsNumber(4.5, { trimZero: true }), '4,5');
  assert.equal(fmtMonthsNumber(6, { trimZero: true }), '6');
  assert.equal(fmtMonthsNumber(0, { trimZero: true }), '0');
});

// ─── liveNetWorth ──────────────────────────────────────────────────────────────

test('liveNetWorth: soma on+off orçamento e exclui contas USD', () => {
  const accounts = {
    onBudget: [
      { name: 'Conta B', balance: 100000 },
      { name: 'Cartão Dólar USD', balance: 5000 },
      { name: 'Conta (USD)', balance: 7000 },
    ],
    offBudget: [{ name: 'Imóvel', balance: -2500 }],
  };
  assert.equal(liveNetWorth(accounts), 97500);
});

test('liveNetWorth: preserva saldo negativo (cheque especial, fatura)', () => {
  assert.equal(liveNetWorth({ onBudget: [{ name: 'Conta Corrente A', balance: -50000 }], offBudget: [] }), -50000);
});

test('liveNetWorth: saldo ausente conta como 0 — nunca NaN', () => {
  // Regressão: web/app.js somava `a.balance` cru e web/dashboard-model.js somava
  // `a.balance ?? 0`. Com o campo ausente, o hero de Contas exibia "R$ NaN" e o
  // tile do Dashboard exibia um número, para o mesmo patrimônio.
  for (const account of [{ name: 'A' }, { name: 'A', balance: undefined }, { name: 'A', balance: null }]) {
    const total = liveNetWorth({ onBudget: [/** @type {any} */ (account)], offBudget: [] });
    assert.equal(total, 0, `${JSON.stringify(account)} deveria somar 0`);
    assert.ok(!Number.isNaN(total));
  }
});

test('liveNetWorth: entrada ausente/parcial devolve 0 sem lançar', () => {
  assert.equal(liveNetWorth(undefined), 0);
  assert.equal(liveNetWorth({}), 0);
  assert.equal(liveNetWorth({ onBudget: [] }), 0);
  assert.equal(liveNetWorth({ offBudget: [{ name: 'X', balance: 10 }] }), 10);
});

// ─── pct ───────────────────────────────────────────────────────────────────────

test('pct: exibição arredonda para inteiro; largura de barra usa casas decimais', () => {
  const { pct } = require('../lib/format-shared.js');
  assert.equal(pct(1, 3), 33);
  assert.equal(pct(2, 3), 67);
  assert.equal(pct(1, 3, 2), 33.33);
  assert.equal(pct(2, 3, 2), 66.67);
  assert.equal(pct(-1, 3), -33, 'numerador negativo preserva o sinal');
});

test('pct: denominador não-positivo devolve 0 — não existe percentual de nada', () => {
  const { pct } = require('../lib/format-shared.js');
  assert.equal(pct(5, 0), 0);
  assert.equal(pct(5, -10), 0);
  assert.equal(pct(0, 0), 0);
  assert.equal(pct(5, 0, 2), 0);
});

test('pct: segmentos com 2 casas somam 100 — inteiro não somaria', () => {
  const { pct } = require('../lib/format-shared.js');
  const partes = [1, 1, 1];
  const total = 3;
  const soma2 = partes.reduce((s, v) => s + pct(v, total, 2), 0);
  assert.ok(Math.abs(soma2 - 100) < 0.02, `larguras somaram ${soma2}%`);
  assert.equal(partes.reduce((s, v) => s + pct(v, total), 0), 99,
    'a versão inteira some 1% — por isso barra e rótulo têm arredondamentos diferentes');
});

// ─── isNoCommitmentPillar ─────────────────────────────────────────────────────
// Mês sem aporte agendado tem alvo R$ 0 e isso é `ok` (modo floor) — mas "OK"
// num pilar de 0% contra 0% afirma uma meta que não existiu. O rótulo é
// "Sem aporte agendado", neutro (CLAUDE.md, "Mês em andamento não é mês fechado").
test('isNoCommitmentPillar: só piso, alvo em reais zero e nada aportado', () => {
  const zero = { targetKind: 'amount', targetAmount: 0, amount: 0, pct: 0, target: 0, ok: true };
  assert.equal(isNoCommitmentPillar(zero, 'floor'), true);
  assert.equal(isNoCommitmentPillar(zero, 'cap'), false, 'teto nunca é "sem aporte"');
  assert.equal(isNoCommitmentPillar({ ...zero, amount: -20000 }, 'floor'), false, 'resgate sem alvo é resgate');
  assert.equal(isNoCommitmentPillar({ ...zero, targetAmount: 90000 }, 'floor'), false, 'alvo agendado');
  assert.equal(isNoCommitmentPillar({ ...zero, targetKind: 'ratio' }, 'floor'), false, 'alvo percentual');
  assert.equal(isNoCommitmentPillar({ targetAmount: 0, amount: 0 }, 'floor'), true, 'sem targetKind, targetAmount decide');
  assert.equal(isNoCommitmentPillar(null, 'floor'), false);
});

// ─── countPillarsOnTrack ─────────────────────────────────────────────────────
test('countPillarsOnTrack: total em dia inclui aporte e resgate e exclui Reserva sem compromisso', () => {
  for (const { amount, targetAmount, ok, label } of [
    { amount: 0, targetAmount: 0, ok: true, label: '1 de 3' },
    { amount: 10000, targetAmount: 10000, ok: true, label: '2 de 4' },
    { amount: -10000, targetAmount: 0, ok: false, label: '1 de 4' },
  ]) {
    const pillars = {
      fixed: { ok: false },
      guiltFree: { ok: false },
      investment: { ok: true },
      savings: { amount, targetAmount, targetKind: 'amount', ok },
    };
    const count = countPillarsOnTrack(pillars);
    assert.equal(`${count.ok} de ${count.total} pilares em dia`, label + ' pilares em dia');
  }
});

// ─── pillarStatus ─────────────────────────────────────────────────────────────
// A frase e o tom do pilar, fonte única da página Plano e dos e-mails. Mês
// corrente fala no prospectivo; mês fechado dá veredito assentado.
const cap = (amount, targetAmount, extra = {}) => ({ amount, targetAmount, pct: 38, target: 70, ok: amount <= targetAmount, state: amount <= targetAmount ? 'ok' : 'bad', ...extra });
const floor = (amount, targetAmount, extra = {}) => ({ amount, targetAmount, targetKind: 'amount', pct: 5, target: 5, ok: amount >= targetAmount, state: amount >= targetAmount ? 'ok' : 'bad', ...extra });

test('pillarStatus: teto — folga, limite e estouro nos dois regimes', () => {
  const base = { mode: 'cap', income: 1956387 };
  assert.deepEqual(pillarStatus(cap(737577, 1369471), { ...base, isCurrent: true }), { text: `${fmtBRL(631894)} até o teto`, tone: 'ok', margin: 631894 });
  assert.match(pillarStatus(cap(737577, 1369471), { ...base, isCurrent: false }).text, /^R\$\s6\.318,94 abaixo do teto$/);
  assert.equal(pillarStatus(cap(1000, 1000), { ...base, isCurrent: true }).text, 'No teto até agora');
  assert.equal(pillarStatus(cap(1000, 1000), { ...base, isCurrent: false }).text, 'No teto');
  const over = pillarStatus(cap(1500000, 1369471), { ...base, isCurrent: true });
  assert.match(over.text, /^Excedeu R\$\s1\.305,29 até agora$/);
  assert.equal(over.tone, 'bad');
  assert.match(pillarStatus(cap(1500000, 1369471), { ...base, isCurrent: false }).text, /^Excedeu R\$\s1\.305,29$/);
  assert.equal(pillarStatus(cap(1200000, 1369471, { state: 'warn' }), { ...base, isCurrent: true }).tone, 'warn', 'perto do teto é âmbar');
});

test('pillarStatus: piso — meta, falta, resgate e sem aporte agendado', () => {
  const base = { mode: 'floor', income: 2000000 };
  assert.deepEqual(pillarStatus(floor(100000, 100000), { ...base, isCurrent: true }), { text: 'Alvo atingido até agora', tone: 'ok', margin: 0 });
  assert.equal(pillarStatus(floor(100000, 100000), { ...base, isCurrent: false }).text, 'Alvo atingido');
  assert.match(pillarStatus(floor(80000, 100000), { ...base, isCurrent: true }).text, /^Faltam R\$\s200,00 para o alvo$/);
  assert.match(pillarStatus(floor(80000, 100000), { ...base, isCurrent: false }).text, /^R\$\s200,00 abaixo do alvo$/);
  assert.deepEqual(pillarStatus(floor(-20000, 0), { ...base, isCurrent: false }), { text: 'Resgate líquido', tone: 'bad', margin: null });
  assert.deepEqual(pillarStatus(floor(0, 0, { pct: 0, target: 0 }), { ...base, isCurrent: true }), { text: 'Sem aporte agendado', tone: 'mute', margin: null });
});

// Mês futuro: `amount` é o orçado (ou o aporte agendado) e a frase fala do
// plano. Dois tons só — cabe ou não cabe —, sem o âmbar de aproximação.
test('pillarStatus: plano de mês futuro compara o orçado com o teto e o agendado com o alvo', () => {
  const capOpts = { mode: 'cap', income: 1956387, isCurrent: false, plan: true };
  assert.deepEqual(pillarStatus(cap(737577, 1369471), capOpts),
    { text: `Cabe no teto, folga de ${fmtBRL(631894)}`, tone: 'ok', margin: 631894 });
  assert.equal(pillarStatus(cap(1200000, 1369471, { state: 'warn' }), capOpts).tone, 'ok',
    'orçar perto do teto é planejar, não aviso');
  assert.equal(pillarStatus(cap(1000, 1000), capOpts).text, 'Orçado no teto');
  const over = pillarStatus(cap(1500000, 1369471), capOpts);
  assert.equal(over.text, `Orçado ${fmtBRL(130529)} acima do teto`);
  assert.equal(over.tone, 'bad');
  assert.deepEqual(pillarStatus(cap(0, 1369471, { state: 'zero' }), capOpts),
    { text: 'Sem orçado neste mês', tone: 'mute', margin: null });

  const floorOpts = { mode: 'floor', income: 2000000, isCurrent: false, plan: true };
  assert.deepEqual(pillarStatus(floor(100000, 100000), floorOpts), { text: 'Agendado cobre o alvo', tone: 'ok', margin: 0 });
  const short = pillarStatus(floor(80000, 100000), floorOpts);
  assert.equal(short.text, `Agendado fica ${fmtBRL(20000)} abaixo do alvo`);
  assert.equal(short.tone, 'bad');
  assert.equal(pillarStatus(floor(0, 0, { pct: 0, target: 0 }), floorOpts).text, 'Sem aporte agendado');
  // Nenhuma frase de plano usa o vocabulário do que já aconteceu.
  for (const pillar of [cap(737577, 1369471), cap(1500000, 1369471), cap(1000, 1000)]) {
    assert.doesNotMatch(pillarStatus(pillar, capOpts).text, /Excedeu|até agora|abaixo do teto|até o teto/);
  }
});

test('pillarStatus: sem base não inventa margem nem veredito', () => {
  assert.deepEqual(pillarStatus({ ok: null, reason: 'categories_not_found' }, { mode: 'cap', income: 100, isCurrent: true }),
    { text: 'Categorias não encontradas', tone: 'mute', margin: null });
  assert.deepEqual(pillarStatus(cap(5000, 7000), { mode: 'cap', income: 0, isCurrent: true }),
    { text: 'Sem receita-base', tone: 'mute', margin: null });
  assert.deepEqual(pillarStatus(cap(5000, null), { mode: 'cap', income: 1000, isCurrent: false }),
    { text: 'Não configurado', tone: 'mute', margin: null });
});

test('fmtReaisInteiros: reais inteiros sem símbolo, magnitude, milhar com ponto', () => {
  const { fmtReaisInteiros } = require('../lib/format-shared.js');
  assert.equal(fmtReaisInteiros(1185000), '11.850');
  assert.equal(fmtReaisInteiros(74200), '742');
  assert.equal(fmtReaisInteiros(-105000), '1.050', 'magnitude: o sinal é de quem chama');
  assert.equal(fmtReaisInteiros(149), '1', 'arredonda, não trunca');
  assert.equal(fmtReaisInteiros(30), '0');
  assert.equal(fmtReaisInteiros(123456789), '1.234.568');
});

// ─── USD no patrimônio (PTAX) ──────────────────────────────────────────────────

const { fmtSignedUSD, usdToBRL, netWorthParts } = require('../lib/format-shared.js');

test('fmtSignedUSD: saldo negativo mostra o sinal; fmtUSD segue absoluto', () => {
  assert.equal(fmtSignedUSD(-312075), '−US$\u00A03,120.75');
  assert.equal(fmtSignedUSD(312075), 'US$ 3,120.75');
  assert.equal(fmtSignedUSD(312075, { plus: true }), '+US$ 3,120.75');
  assert.equal(require('../lib/format-shared.js').fmtUSD(-312075), 'US$ 3,120.75');
});

test('usdToBRL: converte com o sinal do saldo; sem cotação válida devolve null', () => {
  assert.equal(usdToBRL(10000, 5), 50000);
  assert.equal(usdToBRL(-10000, 5.5), -55000);
  for (const bad of [null, undefined, 0, -1, NaN, Infinity, '5']) {
    assert.equal(usdToBRL(10000, /** @type {any} */ (bad)), null);
  }
});

test('liveNetWorth: USD positivo e negativo entram convertidos pela PTAX', () => {
  const base = { onBudget: [{ name: 'CC', balance: 100000 }], offBudget: [] };
  const pos = { ...base, offBudget: [{ name: 'Wise USD', balance: 20000 }] };
  const neg = { ...base, offBudget: [{ name: 'Cartão (USD)', balance: -20000 }] };
  assert.equal(liveNetWorth(pos, 5), 100000 + 100000);
  assert.equal(liveNetWorth(neg, 5), 100000 - 100000);
});

test('liveNetWorth: sem cotação (ou inválida) mantém o comportamento antigo, sem NaN', () => {
  const acc = { onBudget: [{ name: 'CC', balance: 100000 }, { name: 'Wise USD', balance: -20000 }], offBudget: [] };
  for (const ptax of [undefined, null, 0, NaN]) {
    assert.equal(liveNetWorth(acc, /** @type {any} */ (ptax)), 100000);
  }
  assert.equal(netWorthParts(acc, null).usdBRL, null);
  assert.equal(netWorthParts(acc, 5).usdBRL, -100000);
});

test('netWorthParts: retrato USD agregado vale mesmo sem conta USD aberta', () => {
  const acc = { onBudget: [{ name: 'CC', balance: 100000 }], offBudget: [], usdSnapshotTotal: 20000 };
  const parts = netWorthParts(acc, 5);
  assert.equal(parts.usd, 20000);
  assert.equal(parts.usdCount, 1);
  assert.equal(parts.usdBRL, 100000);
  assert.equal(parts.total, 200000);
});

// ─── signedValue: regra única de sinal e cor ───────────────────────────────────
const nb = (/** @type {string} */ text) => text.replace(/\u00A0/g, ' ');
const rule = (/** @type {any} */ kind, /** @type {number} */ cents, /** @type {any} */ opts) => {
  const v = signedValue(kind, cents, opts);
  return [nb(v.text), v.cls, v.dir];
};

test('signedValue flow: receita verde com "+", despesa de despesa com "−"', () => {
  assert.deepEqual(rule('flow', 60000), ['+R$ 600,00', 'val-pos', 'over']);
  assert.deepEqual(rule('flow', -35000), ['−R$ 350,00', 'val-out', 'under']);
});

test('signedValue flow: transferência fica neutra e só leva o sinal do sentido', () => {
  assert.deepEqual(rule('flow', 20000, { transfer: true }), ['+R$ 200,00', '', 'over']);
  assert.deepEqual(rule('flow', -20000, { transfer: true }), ['−R$ 200,00', '', 'under']);
});

test('signedValue balance: resultado negativo sai com "−" e cor pelo sinal, nunca vermelho sem "−"', () => {
  assert.deepEqual(rule('balance', -1352471), ['−R$ 13.524,71', 'val-neg', 'under']);
  assert.deepEqual(rule('balance', 1352471), ['R$ 13.524,71', 'val-pos', 'over']);
  assert.deepEqual(rule('balance', 0), ['R$ 0,00', '', 'even']);
  for (const cents of [-1, -99999, 5, 99999]) {
    const v = signedValue('balance', cents);
    assert.equal(v.tone === 'neg', v.text.startsWith('−'), 'vermelho ⇔ "−": ' + v.text);
  }
});

test('signedValue magnitude: despesa realizada sem sinal e sem cor, igual em toda tela', () => {
  assert.deepEqual(rule('magnitude', 1355782), ['R$ 13.557,82', '', 'over']);
  assert.equal(signedValue('magnitude', -500).text.startsWith('−'), false);
});

test('signedValue delta: acima do orçado vermelho, abaixo verde, sentido em `dir`, sem "+"/"−"', () => {
  assert.deepEqual(rule('delta', 1758400), ['R$ 17.584,00', 'val-neg', 'over']);
  assert.deepEqual(rule('delta', -106638), ['R$ 1.066,38', 'val-pos', 'under']);
  assert.deepEqual(rule('delta', 0), ['R$ 0,00', '', 'even']);
});

test('signedValue short: "Falta"/"Faltam" nunca leva sinal negativo', () => {
  assert.deepEqual(rule('short', -2453475), ['R$ 24.534,75', 'val-neg', 'under']);
  assert.deepEqual(rule('short', 414170), ['R$ 4.141,70', 'val-neg', 'over']);
});

// ─── Contas de mês (UTC) ──────────────────────────────────────────────────────

test('daysInMonth: meses curtos, longos e bissexto, de AAAA-MM ou de data completa', () => {
  const { daysInMonth } = require('../lib/format-shared.js');
  assert.equal(daysInMonth('2026-01'), 31);
  assert.equal(daysInMonth('2026-02'), 28);
  assert.equal(daysInMonth('2028-02'), 29);
  assert.equal(daysInMonth('2026-04-15'), 30);
  assert.equal(daysInMonth('2026-12'), 31);
});

test('addMonths: prende ao último dia do mês curto, vira o ano e aceita negativo', () => {
  const { addMonths } = require('../lib/format-shared.js');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-11-15', 3), '2027-02-15');
  assert.equal(addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(addMonths('2026-01-10', -2), '2025-11-10');
  assert.equal(addMonths('2026-05-31', 0), '2026-05-31');
});

test('addMonths e daysInMonth: o resultado não muda com o fuso do processo', () => {
  const { execFileSync } = require('node:child_process');
  const code = "const f=require('./lib/format-shared.js');console.log(f.addMonths('2026-01-31',1),f.daysInMonth('2026-02'))";
  for (const tz of ['UTC', 'America/Sao_Paulo', 'Pacific/Kiritimati']) {
    const out = execFileSync(process.execPath, ['-e', code], { cwd: require('node:path').join(__dirname, '..'), env: { ...process.env, TZ: tz } }).toString().trim();
    assert.equal(out, '2026-02-28 28', tz);
  }
});

test('monthRange: um mês, mesmo ano, anos diferentes, repetidos e fora de ordem', () => {
  const { monthRange } = require('../lib/format-shared.js');
  assert.equal(monthRange(['2026-10']), 'out/26');
  assert.equal(monthRange(['2026-10', '2026-01', '2026-10']), 'jan–out/26');
  assert.equal(monthRange(['2026-10', '2025-11']), 'nov/25–out/26');
});

test('lib/dates reexporta addMonths e daysInMonth da fonte única', () => {
  const dates = require('../lib/dates.js');
  const fmt = require('../lib/format-shared.js');
  assert.equal(dates.addMonths, fmt.addMonths);
  assert.equal(dates.daysInMonth, fmt.daysInMonth);
});

// ─── monthLabel com { lower }, fmtBRLCompact ──────────────────────────────────

test('monthLabel {lower:true}: minúscula em pt, mês só com nome no estilo month', () => {
  assert.equal(monthLabel('2026-03', 'short', { lower: true }), 'mar/26');
  assert.equal(monthLabel('2026-03', 'abbr', { lower: true }), 'mar');
  assert.equal(monthLabel('2026-03', 'month', { lower: true }), 'março');
  assert.equal(monthLabel('2026-03', 'month'), 'Março');
  assert.equal(monthLabel('2026-03', 'short'), 'Mar/26');
  assert.equal(monthLabel('', 'short', { lower: true }), '');
  assert.equal(monthLabel('2026-13', 'short', { lower: true }), '2026-13');
});

test('monthLabel {lower:true}: em inglês o mês continua capitalizado', () => {
  const en = require('../lib/format-shared.js').createForLocale({ formatLocale: 'en-US', t: (/** @type {string} */ key) => key });
  assert.equal(en.monthLabel('2026-03', 'short', { lower: true }), 'Mar/26');
  assert.equal(en.monthLabel('2026-03', 'abbr', { lower: true }), 'Mar');
});

test('fmtBRLCompact: centavos em reais compactos, com sinal e sem compactar o pequeno', () => {
  const { fmtBRLCompact } = require('../lib/format-shared.js');
  assert.match(fmtBRLCompact(12345678900), /^R\$\s?123,5\s?mi/);
  assert.match(fmtBRLCompact(-150000000), /^-R\$\s?1,5\s?mi/);
  assert.match(fmtBRLCompact(15000), /^R\$\s?150$/);
});
